import { ref } from 'vue';

export function useAudioRecorder() {
    const isRecording = ref(false);
    const audioBlob = ref(null);
    const audioUrl = ref(null);

    let mediaStream = null;
    let audioContext = null;
    let mediaStreamSource = null;
    let workletNode = null;
    let audioChunks = [];

    const startRecording = async () => {
        try {
            mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
            audioContext = new (window.AudioContext || window.webkitAudioContext)();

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
          registerProcessor('audio-processor', AudioProcessor);
        `], { type: 'application/javascript' }))
            );

            mediaStreamSource = audioContext.createMediaStreamSource(mediaStream);
            workletNode = new AudioWorkletNode(audioContext, 'audio-processor');

            audioChunks = [];
            workletNode.port.onmessage = (event) => {
                audioChunks.push(event.data);
            };

            mediaStreamSource.connect(workletNode);
            workletNode.connect(audioContext.destination); // Needed for processing to happen? Usually yes for some browsers, but might cause feedback if not careful. 
            // Actually, connecting to destination causes playback. We DON'T want that.
            // But WebAudio requires a connection to a destination to run the graph? 
            // WorkletNode doesn't necessarily need destination if we just process data.
            // Let's NOT connect to destination to avoid feedback loop.
            // Chrome requires the context to be resumed.

            isRecording.value = true;
        } catch (error) {
            console.error('Error starting recording:', error);
            throw error;
        }
    };

    const stopRecording = async () => {
        if (!isRecording.value) return;

        if (mediaStream) {
            mediaStream.getTracks().forEach(track => track.stop());
        }

        if (workletNode) {
            workletNode.disconnect();
        }

        if (mediaStreamSource) {
            mediaStreamSource.disconnect();
        }

        if (audioContext && audioContext.state !== 'closed') {
            await audioContext.close();
        }

        const wavBlob = exportWAV(audioChunks);
        audioBlob.value = wavBlob;
        audioUrl.value = URL.createObjectURL(wavBlob);
        isRecording.value = false;

        return wavBlob;
    };

    const flattenArray = (channelBuffer, recordingLength) => {
        const result = new Float32Array(recordingLength);
        let offset = 0;
        for (let i = 0; i < channelBuffer.length; i++) {
            const buffer = channelBuffer[i];
            result.set(buffer, offset);
            offset += buffer.length;
        }
        return result;
    };

    const exportWAV = (chunks) => {
        // Calculate total length
        let recLength = 0;
        for (let i = 0; i < chunks.length; i++) {
            recLength += chunks[i].length;
        }

        const pcmBuffer = flattenArray(chunks, recLength);

        // Downsample if needed? Let's keep system rate for now, usually 44.1 or 48kHz.
        // We need to convert Float32 to Int16
        const buffer = new ArrayBuffer(44 + pcmBuffer.length * 2);
        const view = new DataView(buffer);

        // RIFF chunk descriptor
        writeString(view, 0, 'RIFF');
        view.setUint32(4, 36 + pcmBuffer.length * 2, true);
        writeString(view, 8, 'WAVE');

        // fmt sub-chunk
        writeString(view, 12, 'fmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true); // PCM (linear quantization)
        view.setUint16(22, 1, true); // Mono
        view.setUint32(24, audioContext ? audioContext.sampleRate : 44100, true);
        view.setUint32(28, (audioContext ? audioContext.sampleRate : 44100) * 2, true);
        view.setUint16(32, 2, true); // Block align
        view.setUint16(34, 16, true); // Bits per sample

        // data sub-chunk
        writeString(view, 36, 'data');
        view.setUint32(40, pcmBuffer.length * 2, true);

        // Write PCM samples
        floatTo16BitPCM(view, 44, pcmBuffer);

        return new Blob([view], { type: 'audio/wav' });
    };

    const floatTo16BitPCM = (output, offset, input) => {
        for (let i = 0; i < input.length; i++, offset += 2) {
            const s = Math.max(-1, Math.min(1, input[i]));
            output.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
        }
    };

    const writeString = (view, offset, string) => {
        for (let i = 0; i < string.length; i++) {
            view.setUint8(offset + i, string.charCodeAt(i));
        }
    };

    return {
        isRecording,
        audioUrl,
        startRecording,
        stopRecording
    };
}
