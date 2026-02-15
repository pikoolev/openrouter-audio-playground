import { ref, onUnmounted } from 'vue';

/**
 * Streaming voice call composable.
 * Opens a WebSocket to the backend, streams user audio,
 * receives PCM16 audio chunks and plays them in real-time.
 * Supports interruption: if user speaks while AI is playing,
 * the current response is aborted and a new one starts.
 */
export function useStreamingCall() {
    // ── State ──
    const isInCall = ref(false);
    const isAiSpeaking = ref(false);
    const isUserSpeaking = ref(false);
    const liveTranscript = ref('');
    const callStatus = ref('idle'); // idle | connecting | listening | ai_speaking | error

    // ── Internals ──
    let ws = null;
    let mediaStream = null;
    let audioContext = null;
    let mediaStreamSource = null;
    let workletNode = null;
    let audioChunks = [];

    // Playback
    let playbackCtx = null;
    let isPlaying = false;
    let nextPlayTime = 0;
    let activeSources = [];    // track scheduled BufferSources for instant stop
    let responseGen = 0;       // generation counter — ignore stale audio_chunk messages

    // Recording gate — don't record mic while AI speaks (prevents echo loop)
    let recordingEnabled = true;

    // Cooldown — after AI stops, briefly ignore VAD to avoid echo tail triggering
    let vadCooldownUntil = 0;

    // VAD
    let vadAnalyser = null;
    let vadInterval = null;
    const VAD_THRESHOLD = 0.02;      // amplitude threshold for voice detection
    const VAD_INTERRUPT_THRESHOLD = 0.06; // higher threshold during AI speech (ignore speaker bleed)
    const VAD_CONSECUTIVE = 3;       // consecutive frames above threshold to trigger
    let vadAboveCount = 0;
    const TARGET_SAMPLE_RATE = 16000; // downsample to 16kHz for faster transfer

    // ── Start Call ──
    const startCall = (config) => {
        return new Promise((resolve, reject) => {
            callStatus.value = 'connecting';

            ws = new WebSocket(`ws://localhost:3009/ws/stream`);

            ws.onopen = () => {
                console.log('📞 WS connected');
                ws.send(JSON.stringify({
                    type: 'start_session',
                    config: {
                        model: config.model,
                        voice: config.voice,
                        system_prompt: config.system_prompt,
                        temperature: config.temperature,
                        max_tokens: config.max_tokens,
                    }
                }));
            };

            ws.onmessage = (event) => {
                const msg = JSON.parse(event.data);
                handleWSMessage(msg, resolve);
            };

            ws.onerror = (err) => {
                console.error('📞 WS error:', err);
                callStatus.value = 'error';
                reject(err);
            };

            ws.onclose = () => {
                console.log('📞 WS closed');
                cleanupCall();
            };
        });
    };

    // ── Handle WS messages ──
    const handleWSMessage = (msg, resolveStart) => {
        switch (msg.type) {

            case 'session_started':
                console.log('📞 Session started');
                isInCall.value = true;
                callStatus.value = 'listening';
                startMicCapture();
                if (resolveStart) resolveStart();
                break;

            case 'ai_start':
                responseGen++;            // new generation — stale chunks from old gen will be ignored
                isAiSpeaking.value = true;
                callStatus.value = 'ai_speaking';
                liveTranscript.value = '';
                recordingEnabled = false; // STOP recording mic (prevents echo loop)
                audioChunks = [];         // clear any accumulated noise
                initPlayback();
                console.log(`📞 AI start (gen=${responseGen})`);
                break;

            case 'audio_chunk': {
                // Only play chunks from the CURRENT generation (ignore stale after interrupt)
                if (!isAiSpeaking.value) {
                    // console.log('📞 Ignoring stale audio_chunk (AI not speaking)');
                    break;
                }
                enqueueAudioChunk(msg.data);
                break;
            }

            case 'transcript':
                liveTranscript.value = msg.text;
                break;

            case 'ai_done':
                liveTranscript.value = msg.transcript || liveTranscript.value;
                // Wait for queue to drain, then switch back to listening
                waitForPlaybackDone().then(() => {
                    isAiSpeaking.value = false;
                    callStatus.value = 'listening';
                    // Enable recording after a short cooldown (let speaker echo decay)
                    vadCooldownUntil = performance.now() + 500;
                    audioChunks = [];
                    recordingEnabled = true;
                    console.log('📞 AI done, cooldown 500ms before listening');
                });
                break;

            case 'interrupted':
                // Backend confirmed interrupt — mostly a no-op since we already
                // stopped client-side, but serves as safety net
                console.log('📞 Backend confirmed interrupt');
                break;

            case 'error':
                console.error('📞 Server error:', msg.message);
                callStatus.value = 'error';
                break;
        }
    };

    // ── PCM16 Real-time Playback ──
    const initPlayback = () => {
        if (!playbackCtx || playbackCtx.state === 'closed') {
            playbackCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
        }
        activeSources = [];
        isPlaying = false;
        nextPlayTime = playbackCtx.currentTime;
    };

    const enqueueAudioChunk = (base64Data) => {
        if (!playbackCtx || playbackCtx.state === 'closed') return; // context was killed by interrupt

        // Decode base64 → Int16 → Float32
        const raw = atob(base64Data);
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);

        const int16 = new Int16Array(bytes.buffer);
        const float32 = new Float32Array(int16.length);
        for (let i = 0; i < int16.length; i++) {
            float32[i] = int16[i] / 32768;
        }

        // Create AudioBuffer and schedule it
        const audioBuffer = playbackCtx.createBuffer(1, float32.length, 24000);
        audioBuffer.getChannelData(0).set(float32);

        const source = playbackCtx.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(playbackCtx.destination);

        // Track source for instant interrupt
        activeSources.push(source);
        source.onended = () => {
            const idx = activeSources.indexOf(source);
            if (idx >= 0) activeSources.splice(idx, 1);
        };

        const now = playbackCtx.currentTime;
        if (nextPlayTime < now) {
            nextPlayTime = now;
        }
        source.start(nextPlayTime);
        nextPlayTime += audioBuffer.duration;
        isPlaying = true;
    };

    const waitForPlaybackDone = () => {
        return new Promise((resolve) => {
            const check = () => {
                if (!playbackCtx || playbackCtx.state === 'closed') { resolve(); return; }
                if (playbackCtx.currentTime >= nextPlayTime - 0.05) {
                    isPlaying = false;
                    resolve();
                } else {
                    setTimeout(check, 100);
                }
            };
            check();
        });
    };

    const stopPlayback = () => {
        // Stop all scheduled audio sources immediately (synchronous — instant silence)
        for (const src of activeSources) {
            try { src.stop(); } catch (e) { /* already stopped */ }
        }
        activeSources = [];

        if (playbackCtx && playbackCtx.state !== 'closed') {
            playbackCtx.close().catch(() => { });
            playbackCtx = null;
        }
        isPlaying = false;
        nextPlayTime = 0;
    };

    // ── Mic Capture ──
    const startMicCapture = async () => {
        try {
            // Enable echo cancellation to reduce speaker→mic bleed
            mediaStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                }
            });
            audioContext = new (window.AudioContext || window.webkitAudioContext)();

            // AudioWorklet for recording
            await audioContext.audioWorklet.addModule(
                URL.createObjectURL(new Blob([`
                    class AudioProcessor extends AudioWorkletProcessor {
                        process(inputs, outputs, parameters) {
                            const input = inputs[0];
                            if (input.length > 0) {
                                const channelData = input[0];
                                this.port.postMessage(channelData);
                            }
                            return true;
                        }
                    }
                    registerProcessor('stream-audio-processor', AudioProcessor);
                `], { type: 'application/javascript' }))
            );

            mediaStreamSource = audioContext.createMediaStreamSource(mediaStream);
            workletNode = new AudioWorkletNode(audioContext, 'stream-audio-processor');

            audioChunks = [];
            workletNode.port.onmessage = (event) => {
                // GATE: only record when recording is enabled (not during AI speech)
                if (recordingEnabled) {
                    audioChunks.push(event.data);
                }
            };

            mediaStreamSource.connect(workletNode);

            // VAD: AnalyserNode to detect voice
            vadAnalyser = audioContext.createAnalyser();
            vadAnalyser.fftSize = 512;
            mediaStreamSource.connect(vadAnalyser);

            startVAD();

        } catch (err) {
            console.error('📞 Mic error:', err);
            callStatus.value = 'error';
        }
    };

    // ── Voice Activity Detection ──
    const startVAD = () => {
        const dataArray = new Float32Array(vadAnalyser.fftSize);
        let silenceFrames = 0;
        const SILENCE_THRESHOLD = 8; // ~400ms of silence after speaking to auto-send
        let wasSpeaking = false;

        vadInterval = setInterval(() => {
            vadAnalyser.getFloatTimeDomainData(dataArray);

            // RMS amplitude
            let sum = 0;
            for (let i = 0; i < dataArray.length; i++) {
                sum += dataArray[i] * dataArray[i];
            }
            const rms = Math.sqrt(sum / dataArray.length);

            // Cooldown check — after AI stops, ignore VAD briefly to let echo decay
            const now = performance.now();
            if (now < vadCooldownUntil) {
                vadAboveCount = 0;
                return;
            }

            // Use higher threshold during AI speech to avoid echo-triggered interrupts
            const activeThreshold = isAiSpeaking.value ? VAD_INTERRUPT_THRESHOLD : VAD_THRESHOLD;

            if (rms > activeThreshold) {
                vadAboveCount++;
                silenceFrames = 0;

                if (vadAboveCount >= VAD_CONSECUTIVE && !isUserSpeaking.value) {
                    isUserSpeaking.value = true;
                    wasSpeaking = true;

                    // If AI is speaking, interrupt it IMMEDIATELY
                    if (isAiSpeaking.value) {
                        console.log(`📞 INTERRUPT — user spoke (rms=${rms.toFixed(3)}, threshold=${activeThreshold})`);
                        stopPlayback();              // stop audio instantly (synchronous)
                        isAiSpeaking.value = false;
                        callStatus.value = 'listening';
                        audioChunks = [];            // discard any stale audio
                        recordingEnabled = true;     // start recording user's speech NOW

                        // Tell backend to abort the OpenRouter stream
                        if (ws && ws.readyState === 1) {
                            ws.send(JSON.stringify({ type: 'interrupt' }));
                        }
                    }
                }
            } else {
                vadAboveCount = 0;
                if (isUserSpeaking.value) {
                    silenceFrames++;
                    if (silenceFrames >= SILENCE_THRESHOLD) {
                        // User stopped speaking → send audio
                        isUserSpeaking.value = false;
                        if (wasSpeaking && audioChunks.length > 0) {
                            sendRecordedAudio();
                            wasSpeaking = false;
                        }
                    }
                }
            }
        }, 50);
    };

    // ── Downsample helper ──
    const downsample = (buffer, fromRate, toRate) => {
        if (fromRate === toRate || fromRate <= toRate) return buffer;
        const ratio = fromRate / toRate;
        const newLength = Math.round(buffer.length / ratio);
        const result = new Float32Array(newLength);
        for (let i = 0; i < newLength; i++) {
            result[i] = buffer[Math.round(i * ratio)];
        }
        return result;
    };

    // ── Send recorded audio to backend ──
    const sendRecordedAudio = () => {
        if (audioChunks.length === 0 || !ws || ws.readyState !== 1) return;
        const t0 = performance.now();

        // Flatten Float32Array chunks
        let totalLength = 0;
        for (const chunk of audioChunks) totalLength += chunk.length;

        const pcmBuffer = new Float32Array(totalLength);
        let offset = 0;
        for (const chunk of audioChunks) {
            pcmBuffer.set(chunk, offset);
            offset += chunk.length;
        }

        // Downsample from mic rate to 16kHz
        const srcRate = audioContext ? audioContext.sampleRate : 44100;
        const downsampled = downsample(pcmBuffer, srcRate, TARGET_SAMPLE_RATE);
        const outRate = srcRate > TARGET_SAMPLE_RATE ? TARGET_SAMPLE_RATE : srcRate;
        const t1 = performance.now();

        // Convert Float32 → Int16 PCM
        const int16 = new Int16Array(downsampled.length);
        for (let i = 0; i < downsampled.length; i++) {
            const s = Math.max(-1, Math.min(1, downsampled[i]));
            int16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
        }

        // Create WAV
        const wavBuffer = new ArrayBuffer(44 + int16.length * 2);
        const view = new DataView(wavBuffer);

        // RIFF header
        writeString(view, 0, 'RIFF');
        view.setUint32(4, 36 + int16.length * 2, true);
        writeString(view, 8, 'WAVE');
        writeString(view, 12, 'fmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, outRate, true);
        view.setUint32(28, outRate * 2, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        writeString(view, 36, 'data');
        view.setUint32(40, int16.length * 2, true);

        // Write PCM samples
        const dataOffset = 44;
        for (let i = 0; i < int16.length; i++) {
            view.setInt16(dataOffset + i * 2, int16[i], true);
        }
        const t2 = performance.now();

        // Convert to base64 (fast path)
        const wavBytes = new Uint8Array(wavBuffer);
        let binary = '';
        const chunkSize = 32768;
        for (let i = 0; i < wavBytes.length; i += chunkSize) {
            binary += String.fromCharCode.apply(null, wavBytes.subarray(i, i + chunkSize));
        }
        const base64 = btoa(binary);
        const t3 = performance.now();

        // Send to backend
        ws.send(JSON.stringify({ type: 'audio', data: base64 }));

        // Clear recorded chunks for next utterance
        audioChunks = [];

        console.log(`📞 Audio sent: ${(base64.length / 1024).toFixed(0)}KB | ${srcRate}→${outRate}Hz | ` +
            `flatten+downsample: ${(t1 - t0).toFixed(0)}ms, encode: ${(t2 - t1).toFixed(0)}ms, base64: ${(t3 - t2).toFixed(0)}ms, total: ${(t3 - t0).toFixed(0)}ms`);
    };

    const writeString = (view, offset, string) => {
        for (let i = 0; i < string.length; i++) {
            view.setUint8(offset + i, string.charCodeAt(i));
        }
    };

    // ── End Call ──
    const endCall = () => {
        callStatus.value = 'idle';
        isInCall.value = false;
        isAiSpeaking.value = false;
        isUserSpeaking.value = false;
        liveTranscript.value = '';
        recordingEnabled = false;

        if (vadInterval) {
            clearInterval(vadInterval);
            vadInterval = null;
        }

        if (mediaStream) {
            mediaStream.getTracks().forEach(t => t.stop());
            mediaStream = null;
        }

        if (workletNode) {
            workletNode.disconnect();
            workletNode = null;
        }

        if (mediaStreamSource) {
            mediaStreamSource.disconnect();
            mediaStreamSource = null;
        }

        if (audioContext && audioContext.state !== 'closed') {
            audioContext.close().catch(() => { });
            audioContext = null;
        }

        stopPlayback();

        if (ws && ws.readyState === 1) {
            ws.close();
        }
        ws = null;
    };

    // Alias for ws.onclose cleanup (same as endCall but without ws.close)
    const cleanupCall = () => {
        callStatus.value = 'idle';
        isInCall.value = false;
        isAiSpeaking.value = false;
        isUserSpeaking.value = false;
    };

    // Cleanup on unmount
    onUnmounted(() => {
        if (isInCall.value) endCall();
    });

    // ── Manual send (for text in stream mode) ──
    const sendText = (text) => {
        if (ws && ws.readyState === 1 && text.trim()) {
            ws.send(JSON.stringify({ type: 'text', content: text }));
        }
    };

    return {
        isInCall,
        isAiSpeaking,
        isUserSpeaking,
        liveTranscript,
        callStatus,
        startCall,
        endCall,
        sendText,
    };
}
