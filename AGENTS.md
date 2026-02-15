# AGENTS.md — Audio Playground

## Overview

Audio Playground — локальная IDE для тестирования аудио-моделей OpenRouter (GPT Audio / GPT-4o Audio Preview). Позволяет отправлять текстовые и голосовые сообщения, выбирать модель, голос, формат, настраивать temperature и max_tokens.

## Tech Stack

| Layer    | Technology                  | Notes                          |
|----------|-----------------------------|--------------------------------|
| Frontend | Vue 3 + Vite                | SFC, Composition API           |
| Styling  | Vanilla CSS (Material Design 3) | CSS custom properties, без фреймворков |
| Icons    | Material Symbols Rounded    | Google Fonts CDN               |
| Font     | Inter                       | Google Fonts CDN               |
| Backend  | Node.js + Express           | Прокси к OpenRouter API        |
| API      | OpenRouter `/v1/chat/completions` | Streaming → агрегация   |
| Audio    | Web Audio API (AudioWorklet) | Запись с микрофона → WAV      |

## Ports

| Service  | Port  |
|----------|-------|
| Backend  | 3009  |
| Frontend | 3008  |

## Quick Start

```bash
# Backend
cd audio-playground/backend
npm install
node server.js

# Frontend (в новом терминале)
cd audio-playground/frontend
npm install
npm run dev
```

Open `http://localhost:3008`

## Environment Variables

Backend `.env` файл (`audio-playground/backend/.env`):

```env
OPENROUTER_API_KEY=sk-or-v1-...
PORT=3009
```

> **⚠️ API ключ НЕ должен быть в коде.** Только в `.env`.

## API Endpoints

### `POST /api/chat`

Прокси-запрос к OpenRouter. Параметры:

| Field           | Type     | Required | Default |
|-----------------|----------|----------|---------|
| `model`         | string   | ✅       | —       |
| `messages`      | array    | ✅       | —       |
| `voice`         | string   | ❌       | `alloy` |
| `output_format` | string   | ❌       | `wav`   |
| `system_prompt` | string   | ❌       | —       |
| `temperature`   | number   | ❌       | `0.7`   |
| `max_tokens`    | number   | ❌       | `512`   |

### `GET /api/health`

Health check. Возвращает `{ status: 'ok', timestamp }`.

## Project Structure

```
OR_Audio_Output/
├── AGENTS.md
├── audio-playground/
│   ├── backend/
│   │   ├── .env              # API key
│   │   ├── server.js         # Express proxy
│   │   └── package.json
│   └── frontend/
│       ├── index.html
│       ├── vite.config.js
│       └── src/
│           ├── App.vue        # Main component
│           ├── main.js        # Vue entry
│           ├── style.css      # M3 design system
│           └── composables/
│               └── useAudioRecorder.js
```
