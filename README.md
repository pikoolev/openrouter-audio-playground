# OpenRouter Audio Playground

A local "playground" environment designed to test and experiment with **OpenRouter's audio capabilities** (specifically models like `gpt-4o-audio-preview` and `gpt-audio`). This application provides a rich interface for sending both text and audio prompts, supporting real-time streaming and various audio configuration options.

![Audio Playground](https://placehold.co/600x400?text=Audio+Playground+Interface)

## 🎯 Goal

To provide developers and prompt engineers with a robust tool to:
*   Test how different models handle audio inputs and outputs.
*   Experiment with voice settings (Alloy, Echo, Shimmer, etc.).
*   Debug streaming audio responses without building a full app from scratch.
*   Verify latency and response quality.

## 🚀 Features

*   **Dual Modes**:
    *   **Chat Mode**: Standard request-response cycle, perfect for debugging full payloads.
    *   **Real-time Stream**: WebSocket-based streaming for "phone call" style interactions with low latency.
*   **Audio Recording**: Built-in microphone recording with visualization.
*   **Configurable Settings**:
    *   **Models**: Switch between `openai/gpt-audio-mini`, `openai/gpt-4o-audio-preview`, etc.
    *   **Voices**: Full support for OpenAI voices (alloy, ash, ballad, coral, echo, fable, nova, onyx, sage, shimmer, verse).
    *   **Formats**: Output audio in `wav`, `mp3`, `opus`, `flac`, `pcm`, or `aac`.
    *   **Parameters**: Fine-tune `temperature` and `max_tokens`.
*   **System Prompts**: Define custom personas for the AI.
*   **Conversation History**: Maintains context for coherent multi-turn conversations.

## 🛠️ Setup & Installation

### Prerequisites
*   Node.js (v18+ recommended)
*   An [OpenRouter](https://openrouter.ai/) API Key

### 1. Clone the repository
```bash
git clone https://github.com/your-username/openrouter-audio-playground.git
cd openrouter-audio-playground
```

### 2. Backend Setup
The backend acts as a secure proxy to OpenRouter.

```bash
cd backend
npm install
```

Create a `.env` file in the `backend` directory:
```env
OPENROUTER_API_KEY=sk-or-v1-your-key-here
PORT=3009
```

Start the server:
```bash
node server.js
```
*Backend runs on port **3009***

### 3. Frontend Setup
The frontend is a Vue 3 application.

```bash
# Open a new terminal
cd frontend
npm install
npm run dev
```
*Frontend runs on port **3008** (usually)*

## 📖 Usage

1.  Open your browser to `http://localhost:3008`.
2.  **Settings (Sidebar)**:
    *   Enter a **System Prompt** (e.g., "You are a sarcastic robot").
    *   Select your **Model** and **Voice**.
    *   *Tip: Use `wav` format for best compatibility.*
3.  **Chat**:
    *   Type a message and press Enter.
    *   Or click **Record**, speak, and click Stop to send voice.
4.  **Streaming Call**:
    *   Toggle "Real-time Mode" in the sidebar.
    *   Click **Start Call**.
    *   Speak freely; the AI will respond in real-time.

## 🛡️ Privacy & Security

*   **API Keys**: Your OpenRouter API key is stored only in the backend `.env` file and is never exposed to the client.
*   **Local Execution**: All logic runs locally on your machine.

## 📄 License

MIT
