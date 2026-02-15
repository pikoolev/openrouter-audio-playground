const express = require('express');
const cors = require('cors');
const http = require('http');
const { WebSocketServer } = require('ws');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3009;
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;

if (!OPENROUTER_API_KEY) {
    console.error('❌ OPENROUTER_API_KEY not set in .env file!');
    process.exit(1);
}

app.use(cors());
app.use(express.json({ limit: '50mb' }));

// ── WAV Header Helper ──────────────────────────────────────────────
// OpenRouter returns raw PCM16 (24kHz, mono, 16-bit LE).
// Browsers need a valid RIFF/WAV header to play the audio.
function createWavBuffer(pcmBuffer, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) {
    const byteRate = sampleRate * numChannels * bitsPerSample / 8;
    const blockAlign = numChannels * bitsPerSample / 8;
    const dataSize = pcmBuffer.length;
    const headerSize = 44;
    const totalSize = headerSize + dataSize;

    const wav = Buffer.alloc(totalSize);

    // RIFF header
    wav.write('RIFF', 0);
    wav.writeUInt32LE(totalSize - 8, 4);
    wav.write('WAVE', 8);

    // fmt  sub-chunk
    wav.write('fmt ', 12);
    wav.writeUInt32LE(16, 16);          // Sub-chunk size
    wav.writeUInt16LE(1, 20);           // PCM format
    wav.writeUInt16LE(numChannels, 22);
    wav.writeUInt32LE(sampleRate, 24);
    wav.writeUInt32LE(byteRate, 28);
    wav.writeUInt16LE(blockAlign, 32);
    wav.writeUInt16LE(bitsPerSample, 34);

    // data sub-chunk
    wav.write('data', 36);
    wav.writeUInt32LE(dataSize, 40);
    pcmBuffer.copy(wav, 44);

    return wav;
}

// ── Health check ────────────────────────────────────────────────────
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ── Chat endpoint (stream=OFF mode) ─────────────────────────────────
app.post('/api/chat', async (req, res) => {
    const { model, voice, output_format, messages, system_prompt, temperature, max_tokens } = req.body;

    // Validate required parameters
    if (!model || !messages || !Array.isArray(messages)) {
        return res.status(400).json({ error: 'Missing required parameters: model, messages' });
    }

    const safeTemperature = Number(temperature) || 0.7;
    const safeMaxTokens = Number(max_tokens) || 512;
    const safeVoice = voice || 'alloy';
    const safeFormat = output_format || 'wav';

    console.log('─────────────────────────────────');
    console.log('📥 Incoming request:');
    console.log(`   model:         ${model}`);
    console.log(`   voice:         ${safeVoice}`);
    console.log(`   output_format: ${safeFormat}`);
    console.log(`   temperature:   ${safeTemperature}`);
    console.log(`   max_tokens:    ${safeMaxTokens}`);
    console.log(`   system_prompt: ${system_prompt ? system_prompt.substring(0, 60) + '...' : '(none)'}`);
    console.log(`   messages:      ${messages.length} message(s)`);

    const fullMessages = [];
    if (system_prompt) {
        fullMessages.push({ role: 'system', content: system_prompt });
    }
    fullMessages.push(...messages);

    const openRouterPayload = {
        model,
        messages: fullMessages,
        modalities: ["text", "audio"],
        audio: {
            voice: safeVoice,
            format: "pcm16"
        },
        temperature: safeTemperature,
        max_tokens: safeMaxTokens,
        stream: true
    };

    console.log('📤 OpenRouter payload:', JSON.stringify(openRouterPayload, null, 2).substring(0, 500));

    try {
        const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${OPENROUTER_API_KEY}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(openRouterPayload)
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('❌ OpenRouter Error:', response.status, errorText);
            return res.status(response.status).json({
                error: `OpenRouter API error (${response.status})`,
                details: errorText
            });
        }

        // Aggregate streaming response
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let aggregatedContent = '';
        let aggregatedTranscript = '';
        let audioChunks = [];
        let buffer = '';

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            let lines = buffer.split('\n');
            buffer = lines.pop(); // Keep partial line

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed || trimmed === 'data: [DONE]') continue;
                if (trimmed.startsWith(': ')) continue; // SSE comment (keep-alive)
                if (trimmed.startsWith('data: ')) {
                    try {
                        const json = JSON.parse(trimmed.slice(6));
                        if (json.choices && json.choices[0].delta) {
                            const delta = json.choices[0].delta;
                            if (delta.content) aggregatedContent += delta.content;
                            if (delta.audio) {
                                if (delta.audio.data) {
                                    audioChunks.push(Buffer.from(delta.audio.data, 'base64'));
                                }
                                if (delta.audio.transcript) {
                                    aggregatedTranscript += delta.audio.transcript;
                                }
                            }
                        }
                    } catch (e) {
                        // Ignore parse errors for partial chunks
                    }
                }
            }
        }

        // Wrap raw PCM16 into a valid WAV so the browser can play it
        let finalAudioBase64 = null;
        if (audioChunks.length > 0) {
            const pcmBuffer = Buffer.concat(audioChunks);
            const wavBuffer = createWavBuffer(pcmBuffer);
            finalAudioBase64 = wavBuffer.toString('base64');
            console.log(`   PCM chunks: ${audioChunks.length}, PCM size: ${pcmBuffer.length}, WAV size: ${wavBuffer.length}`);
        }

        const transcript = aggregatedTranscript || aggregatedContent;

        const finalResponse = {
            choices: [{
                message: {
                    role: 'assistant',
                    content: transcript,
                    audio: finalAudioBase64 ? { data: finalAudioBase64, format: 'wav' } : null
                }
            }]
        };

        console.log(`✅ Response: ${transcript.length} chars text, ${finalAudioBase64 ? 'with audio (' + Math.round(finalAudioBase64.length / 1024) + 'KB b64)' : 'no audio'}`);
        res.json(finalResponse);

    } catch (error) {
        console.error('❌ Server Error:', error.message);
        res.status(500).json({ error: 'Internal Server Error', details: error.message });
    }
});

// ═══════════════════════════════════════════════════════════════════
//  WebSocket Server — Streaming Voice Mode (stream=ON)
// ═══════════════════════════════════════════════════════════════════

const server = http.createServer(app);

const wss = new WebSocketServer({ server, path: '/ws/stream' });

wss.on('connection', (ws) => {
    console.log('🔌 WS: Client connected');

    // Per-connection state
    const state = {
        config: null,
        conversationHistory: [],
        abortController: null,
        isProcessing: false,
    };

    const sendJSON = (obj) => {
        if (ws.readyState === 1) { // OPEN
            ws.send(JSON.stringify(obj));
        }
    };

    // ── Handle incoming messages ─────────────────────────────────
    ws.on('message', async (raw) => {
        let msg;
        try {
            msg = JSON.parse(raw.toString());
        } catch {
            sendJSON({ type: 'error', message: 'Invalid JSON' });
            return;
        }

        switch (msg.type) {

            // ── Session init ─────────────────────────────────────
            case 'start_session': {
                state.config = {
                    model: msg.config?.model || 'openai/gpt-audio-mini',
                    voice: msg.config?.voice || 'alloy',
                    system_prompt: msg.config?.system_prompt || '',
                    temperature: Number(msg.config?.temperature) || 0.7,
                    max_tokens: Number(msg.config?.max_tokens) || 512,
                };
                state.conversationHistory = [];
                console.log('🔌 WS: Session started', state.config.model, state.config.voice);
                sendJSON({ type: 'session_started' });
                break;
            }

            // ── User sends audio ─────────────────────────────────
            case 'audio': {
                if (!state.config) {
                    sendJSON({ type: 'error', message: 'No session. Send start_session first.' });
                    return;
                }

                const userContent = [
                    { type: "input_audio", input_audio: { data: msg.data, format: "wav" } },
                ];
                state.conversationHistory.push({ role: 'user', content: userContent });
                await streamOpenRouterResponse(state, ws, sendJSON);
                break;
            }

            // ── User sends text ──────────────────────────────────
            case 'text': {
                if (!state.config) {
                    sendJSON({ type: 'error', message: 'No session. Send start_session first.' });
                    return;
                }

                state.conversationHistory.push({ role: 'user', content: msg.content });
                await streamOpenRouterResponse(state, ws, sendJSON);
                break;
            }

            // ── Interrupt current response ───────────────────────
            case 'interrupt': {
                if (state.abortController && state.isProcessing) {
                    console.log('🔌 WS: Interrupting current response');
                    state.abortController.abort();
                    state.isProcessing = false;
                    sendJSON({ type: 'interrupted' });
                }
                break;
            }

            default:
                sendJSON({ type: 'error', message: `Unknown message type: ${msg.type}` });
        }
    });

    ws.on('close', () => {
        console.log('🔌 WS: Client disconnected');
        if (state.abortController) {
            state.abortController.abort();
        }
    });

    ws.on('error', (err) => {
        console.error('🔌 WS Error:', err.message);
    });
});


// ── Stream OpenRouter response and forward audio chunks ─────────
async function streamOpenRouterResponse(state, ws, sendJSON) {
    if (state.isProcessing) {
        // Abort previous request before starting new one
        if (state.abortController) {
            state.abortController.abort();
        }
    }

    state.isProcessing = true;
    state.abortController = new AbortController();
    const { signal } = state.abortController;

    const fullMessages = [];
    if (state.config.system_prompt) {
        fullMessages.push({ role: 'system', content: state.config.system_prompt });
    }
    // Limit history to last 10 messages to reduce payload/latency
    const recentHistory = state.conversationHistory.length > 10
        ? state.conversationHistory.slice(-10)
        : state.conversationHistory;
    fullMessages.push(...recentHistory);

    const openRouterPayload = {
        model: state.config.model,
        messages: fullMessages,
        modalities: ["text", "audio"],
        audio: {
            voice: state.config.voice,
            format: "pcm16"
        },
        temperature: state.config.temperature,
        max_tokens: state.config.max_tokens,
        stream: true
    };

    const t0 = Date.now();
    console.log(`🔌 WS: Sending to OpenRouter (${recentHistory.length}/${state.conversationHistory.length} msgs)`);
    sendJSON({ type: 'ai_start' });

    try {
        const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${OPENROUTER_API_KEY}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(openRouterPayload),
            signal,
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('❌ WS OpenRouter Error:', response.status, errorText);
            sendJSON({ type: 'error', message: `OpenRouter API error (${response.status})`, details: errorText });
            state.isProcessing = false;
            return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let aggregatedTranscript = '';
        let aggregatedContent = '';
        let chunkCount = 0;
        let ttfbLogged = false;

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            let lines = buffer.split('\n');
            buffer = lines.pop();

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed || trimmed === 'data: [DONE]') continue;
                if (trimmed.startsWith(': ')) continue; // SSE comment

                if (trimmed.startsWith('data: ')) {
                    try {
                        const json = JSON.parse(trimmed.slice(6));

                        // Check for mid-stream error
                        if (json.error) {
                            sendJSON({ type: 'error', message: json.error.message || 'Stream error' });
                            break;
                        }

                        if (json.choices && json.choices[0].delta) {
                            const delta = json.choices[0].delta;
                            if (delta.content) {
                                aggregatedContent += delta.content;
                            }
                            if (delta.audio) {
                                if (delta.audio.data) {
                                    chunkCount++;
                                    if (!ttfbLogged) {
                                        console.log(`🔌 WS: TTFB (first audio chunk): ${Date.now() - t0}ms`);
                                        ttfbLogged = true;
                                    }
                                    // Forward audio chunk immediately to client
                                    sendJSON({
                                        type: 'audio_chunk',
                                        data: delta.audio.data,
                                    });
                                }
                                if (delta.audio.transcript) {
                                    aggregatedTranscript += delta.audio.transcript;
                                    // Send transcript update
                                    sendJSON({
                                        type: 'transcript',
                                        text: aggregatedTranscript,
                                    });
                                }
                            }
                        }
                    } catch (e) {
                        // Ignore parse errors
                    }
                }
            }
        }

        const transcript = aggregatedTranscript || aggregatedContent;

        // Add assistant response to conversation history
        state.conversationHistory.push({
            role: 'assistant',
            content: transcript
        });

        console.log(`🔌 WS: Done — ${chunkCount} audio chunks, ${transcript.length} chars, total: ${Date.now() - t0}ms`);
        sendJSON({ type: 'ai_done', transcript });

    } catch (error) {
        if (error.name === 'AbortError') {
            console.log('🔌 WS: Request aborted (interrupt)');
            // Don't add partial response to history — it was interrupted
        } else {
            console.error('🔌 WS Error:', error.message);
            sendJSON({ type: 'error', message: error.message });
        }
    } finally {
        state.isProcessing = false;
    }
}


// ── Start server ────────────────────────────────────────────────────
server.listen(PORT, () => {
    console.log(`\n🎵 Audio Playground Backend`);
    console.log(`   Port: ${PORT}`);
    console.log(`   REST: http://localhost:${PORT}/api/chat`);
    console.log(`   WS:   ws://localhost:${PORT}/ws/stream`);
    console.log(`   API Key: ${OPENROUTER_API_KEY.substring(0, 12)}...`);
    console.log(`   Ready!\n`);
});
