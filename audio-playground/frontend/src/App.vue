<script setup>
import { ref, reactive, nextTick, computed, watch } from 'vue';
import axios from 'axios';
import { useAudioRecorder } from './composables/useAudioRecorder';
import { useStreamingCall } from './composables/useStreamingCall';

// --- Configuration Data ---
const models = [
  { name: 'GPT Audio', value: 'openai/gpt-audio' },
  { name: 'GPT Audio Mini', value: 'openai/gpt-audio-mini' },
  { name: 'GPT-4o Audio Preview', value: 'openai/gpt-4o-audio-preview' }
];

const voices = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse'];
const formats = ['wav', 'mp3', 'opus', 'aac', 'flac', 'pcm'];

// --- localStorage helpers ---
const STORAGE_KEY = 'audio-playground-config';

const loadConfig = () => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return null;
};

const defaultConfig = {
  model: 'openai/gpt-audio-mini',
  voice: 'alloy',
  output_format: 'wav',
  system_prompt: 'You are a helpful assistant.',
  temperature: 0.7,
  max_tokens: 512,
  stream: false,
};

const saved = loadConfig();
const config = reactive({ ...defaultConfig, ...saved });

// Auto-save config to localStorage on any change
watch(config, (val) => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(val));
}, { deep: true });

// --- State ---
const messages = ref([]);
const userInput = ref('');
const isProcessing = ref(false);
const chatScroll = ref(null);
const isConnected = ref(false);

const { isRecording, startRecording: startMic, stopRecording: stopMic } = useAudioRecorder();
const {
  isInCall, isAiSpeaking, isUserSpeaking, liveTranscript, callStatus,
  startCall, endCall, sendText: sendStreamText
} = useStreamingCall();

// --- Computed ---
const statusText = computed(() => {
  if (isInCall.value) {
    if (callStatus.value === 'ai_speaking') return 'AI SPEAKING';
    if (isUserSpeaking.value) return 'LISTENING';
    return 'IN CALL';
  }
  if (isProcessing.value) return 'PROCESSING';
  return isConnected.value ? 'CONNECTED' : 'READY';
});

const statusClass = computed(() => {
  if (isInCall.value) return 'in-call';
  if (isProcessing.value) return 'processing';
  return isConnected.value ? 'connected' : 'connected';
});

// --- Health Check ---
const checkHealth = async () => {
  try {
    await axios.get('http://localhost:3009/api/health');
    isConnected.value = true;
  } catch {
    isConnected.value = false;
  }
};
checkHealth();
setInterval(checkHealth, 15000);

// --- Actions ---
const scrollToBottom = async () => {
  await nextTick();
  if (chatScroll.value) {
    chatScroll.value.scrollTop = chatScroll.value.scrollHeight;
  }
};

const handleStartRecording = async () => {
  try {
    await startMic();
  } catch (err) {
    alert('Microphone access denied: ' + err.message);
  }
};

const handleStopRecording = async () => {
  const wavBlob = await stopMic();
  if (wavBlob) {
    const reader = new FileReader();
    reader.readAsDataURL(wavBlob);
    reader.onloadend = () => {
      const base64Audio = reader.result.split(',')[1];
      sendAudioMessage(base64Audio);
    };
  }
};

const sendTextMessage = () => {
  if (!userInput.value.trim() || isProcessing.value) return;
  const text = userInput.value;
  userInput.value = '';

  messages.value.push({ role: 'user', content: text, apiContent: text });
  processChat();
  scrollToBottom();
};

const sendAudioMessage = (base64Audio) => {
  const apiContent = [
    { type: "input_audio", input_audio: { data: base64Audio, format: "wav" } },
  ];
  messages.value.push({
    role: 'user',
    content: '[Audio Message]',
    isAudio: true,
    audioPreview: `data:audio/wav;base64,${base64Audio}`,
    apiContent
  });
  processChat();
  scrollToBottom();
};

const processChat = async () => {
  if (isProcessing.value) return;
  isProcessing.value = true;

  // Build full conversation history for the LLM
  const chatHistory = messages.value
    .filter(m => !m.isError)
    .map(m => ({
      role: m.role,
      content: m.apiContent || m.content
    }));

  // Build payload with validated types
  const payload = {
    model: config.model,
    voice: config.voice,
    output_format: config.output_format,
    system_prompt: config.system_prompt,
    temperature: Number(config.temperature),
    max_tokens: Number(config.max_tokens),
    messages: chatHistory
  };

  console.log('📤 Sending to backend:', JSON.stringify(payload, null, 2));

  try {
    const res = await axios.post('http://localhost:3009/api/chat', payload, {
      timeout: 120000  // 120 seconds — streaming aggregation can take a while
    });

    const choice = res.data.choices[0].message;
    const aiMsg = {
      role: 'assistant',
      content: choice.content || '',
      apiContent: choice.content || '',
      audio: choice.audio?.data ? `data:audio/wav;base64,${choice.audio.data}` : null
    };

    messages.value.push(aiMsg);
    isConnected.value = true;
    scrollToBottom();
  } catch (err) {
    console.error('API Error:', err);
    const errDetail = err.response?.data?.details || err.response?.data?.error || err.message;
    messages.value.push({
      role: 'assistant',
      content: `Error: ${errDetail}`,
      isError: true
    });
  } finally {
    isProcessing.value = false;
  }
};

const clearChat = () => {
  messages.value = [];
};

const handleKeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendTextMessage();
  }
};

// --- Streaming Call Actions ---
const handleStartCall = async () => {
  try {
    await startCall(config);
  } catch (err) {
    console.error('Failed to start call:', err);
    alert('Failed to start voice call');
  }
};

const handleEndCall = () => {
  endCall();
};
</script>

<template>
  <div class="app-layout">

    <!-- ═══ SIDEBAR ═══ -->
    <aside class="sidebar">
      <div class="sidebar-header">
        <div class="sidebar-logo">
          <span class="material-symbols-rounded" style="font-size:20px; color:#000">graphic_eq</span>
        </div>
        <span class="sidebar-title">Audio Playground</span>
      </div>

      <div class="sidebar-scroll">

        <!-- System Prompt -->
        <div class="settings-card">
          <div class="settings-card-title">
            <span class="material-symbols-rounded">psychology</span>
            System Prompt
          </div>
          <textarea
            v-model="config.system_prompt"
            class="md-textfield mono"
            rows="4"
            placeholder="Define the AI persona..."
          ></textarea>
        </div>

        <!-- Generation Settings -->
        <div class="settings-card">
          <div class="settings-card-title">
            <span class="material-symbols-rounded">tune</span>
            Generation
          </div>

          <div class="field-group">
            <label class="field-label">Model</label>
            <div class="md-select-wrap">
              <select v-model="config.model" class="md-select">
                <option v-for="m in models" :key="m.value" :value="m.value">{{ m.name }}</option>
              </select>
            </div>
          </div>

          <div class="field-group">
            <div class="md-slider-group">
              <div class="md-slider-header">
                <label class="field-label" style="margin-bottom:0">Temperature</label>
                <span class="md-slider-value">{{ config.temperature }}</span>
              </div>
              <input
                type="range"
                class="md-slider"
                v-model.number="config.temperature"
                min="0" max="2" step="0.1"
              />
            </div>
          </div>

          <div class="field-group">
            <label class="field-label">Max Tokens</label>
            <input
              type="number"
              class="md-number"
              v-model.number="config.max_tokens"
              min="64" max="4096" step="64"
            />
          </div>
        </div>

        <!-- Audio Output -->
        <div class="settings-card">
          <div class="settings-card-title">
            <span class="material-symbols-rounded">headphones</span>
            Audio Output
          </div>
          <div class="two-col">
            <div class="field-group">
              <label class="field-label">Voice</label>
              <div class="md-select-wrap">
                <select v-model="config.voice" class="md-select">
                  <option v-for="v in voices" :key="v" :value="v">{{ v.toUpperCase() }}</option>
                </select>
              </div>
            </div>
            <div class="field-group">
              <label class="field-label">Format</label>
              <div class="md-select-wrap">
                <select v-model="config.output_format" class="md-select" :disabled="config.stream">
                  <option v-for="f in formats" :key="f" :value="f">{{ f.toUpperCase() }}</option>
                </select>
              </div>
            </div>
          </div>
        </div>

        <!-- Stream Mode Toggle -->
        <div class="settings-card">
          <div class="settings-card-title">
            <span class="material-symbols-rounded">call</span>
            Voice Stream
          </div>
          <div class="stream-toggle-row">
            <div class="stream-toggle-info">
              <span class="stream-toggle-label">Real-time Mode</span>
              <span class="stream-toggle-hint">{{ config.stream ? 'Phone-call style continuous voice chat' : 'Generate complete audio file per message' }}</span>
            </div>
            <label class="stream-toggle">
              <input type="checkbox" v-model="config.stream" :disabled="isInCall" />
              <span class="stream-toggle-track">
                <span class="stream-toggle-thumb"></span>
              </span>
            </label>
          </div>
        </div>

      </div>

      <!-- Footer Status -->
      <div class="sidebar-footer">
        <div :class="['status-badge', statusClass]">
          <span class="status-dot"></span>
          OPENROUTER :: {{ statusText }}
        </div>
      </div>
    </aside>


    <!-- ═══ MAIN AREA ═══ -->
    <main class="main-area">

      <!-- Top Bar -->
      <header class="top-bar">
        <div class="top-bar-left">
          <span class="material-symbols-rounded">forum</span>
          Session
        </div>
        <button class="md-text-btn" @click="clearChat" :disabled="isInCall">
          <span class="material-symbols-rounded">delete_sweep</span>
          Clear
        </button>
      </header>

      <!-- ═══ STREAM MODE: Call Overlay ═══ -->
      <div v-if="config.stream" class="call-area">

        <!-- Not in call: show start button -->
        <div v-if="!isInCall" class="call-idle">
          <div class="call-idle-icon">
            <span class="material-symbols-rounded">call</span>
          </div>
          <p class="call-idle-text">Voice Stream Ready</p>
          <p class="call-idle-hint">Real-time voice conversation with AI</p>
          <button class="call-btn start" @click="handleStartCall">
            <span class="material-symbols-rounded">call</span>
            Start Call
          </button>
        </div>

        <!-- In call: show active UI -->
        <div v-else class="call-active">

          <!-- Waveform visualization -->
          <div class="call-visualizer">
            <div :class="['call-ring', { speaking: isAiSpeaking || isUserSpeaking }]">
              <div class="call-ring-inner">
                <span class="material-symbols-rounded call-ring-icon">
                  {{ isAiSpeaking ? 'graphic_eq' : (isUserSpeaking ? 'mic' : 'hearing') }}
                </span>
              </div>
            </div>

            <!-- Animated bars -->
            <div :class="['call-bars', { active: isAiSpeaking || isUserSpeaking }]">
              <span class="call-bar"></span>
              <span class="call-bar"></span>
              <span class="call-bar"></span>
              <span class="call-bar"></span>
              <span class="call-bar"></span>
              <span class="call-bar"></span>
              <span class="call-bar"></span>
            </div>
          </div>

          <!-- Status -->
          <div class="call-status-text">
            <span v-if="callStatus === 'connecting'">Connecting...</span>
            <span v-else-if="isAiSpeaking" class="ai-speaking">AI is speaking</span>
            <span v-else-if="isUserSpeaking" class="user-speaking">Listening to you...</span>
            <span v-else>Listening...</span>
          </div>

          <!-- Live Transcript -->
          <div v-if="liveTranscript" class="call-transcript">
            <div class="call-transcript-label">
              <span class="material-symbols-rounded">subtitles</span>
              Transcript
            </div>
            <p class="call-transcript-text">{{ liveTranscript }}</p>
          </div>

          <!-- End call button -->
          <button class="call-btn end" @click="handleEndCall">
            <span class="material-symbols-rounded">call_end</span>
            End Call
          </button>
        </div>
      </div>

      <!-- ═══ NORMAL MODE: Chat Messages ═══ -->
      <template v-else>
        <div ref="chatScroll" class="chat-scroll">

          <!-- Empty State -->
          <div v-if="messages.length === 0" class="chat-empty">
            <div class="chat-empty-icon">
              <span class="material-symbols-rounded">graphic_eq</span>
            </div>
            <p class="chat-empty-text">Ready to generate</p>
          </div>

          <!-- Messages -->
          <div v-else class="chat-messages">
            <div v-for="(msg, index) in messages" :key="index" class="message-row">
              <div :class="['message-avatar', msg.role === 'user' ? 'user' : 'ai']">
                {{ msg.role === 'user' ? 'U' : 'AI' }}
              </div>
              <div class="message-content">
                <div v-if="msg.content && !msg.isAudio && !msg.isError" class="message-text">{{ msg.content }}</div>

                <div v-if="msg.isError" class="message-text error">{{ msg.content }}</div>

                <div v-if="msg.audio || msg.audioPreview" class="audio-card">
                  <div class="audio-card-header">
                    <span class="material-symbols-rounded">volume_up</span>
                    <span class="audio-card-label">{{ config.output_format }} audio</span>
                  </div>
                  <audio controls :src="msg.audio || msg.audioPreview" class="audio-player"></audio>
                </div>
              </div>
            </div>

            <!-- Loading -->
            <div v-if="isProcessing" class="loading-row">
              <div class="message-avatar ai" style="opacity:0.5">AI</div>
              <div class="message-content" style="display:flex;flex-direction:column;gap:8px;padding-top:8px">
                <div class="skeleton-block" style="width:140px"></div>
                <div class="skeleton-block" style="width:260px"></div>
              </div>
            </div>
          </div>
        </div>

        <!-- Input Area -->
        <div class="input-area">
          <div class="input-container">
            <div class="input-box">
              <textarea
                v-model="userInput"
                class="input-textarea"
                placeholder="Type your message..."
                @keydown="handleKeydown"
                rows="1"
              ></textarea>
              <div class="input-actions">
                <button
                  :class="['btn-record', { recording: isRecording }]"
                  @click="isRecording ? handleStopRecording() : handleStartRecording()"
                >
                  <span class="material-symbols-rounded">{{ isRecording ? 'stop_circle' : 'mic' }}</span>
                  {{ isRecording ? 'Stop' : 'Record' }}
                </button>
                <button class="btn-send" @click="sendTextMessage">
                  <span class="material-symbols-rounded">arrow_upward</span>
                </button>
              </div>
            </div>
            <div class="input-hint">ENTER TO SEND · SHIFT+ENTER FOR NEW LINE · OPENROUTER</div>
          </div>
        </div>
      </template>

    </main>
  </div>
</template>

<style src="./style.css"></style>
