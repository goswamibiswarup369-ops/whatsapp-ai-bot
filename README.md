# WhatsApp AI Bot

A self-hosted WhatsApp bot powered by Groq's `llama-3.3-70b-versatile` model and `whatsapp-web.js`, with a live web dashboard for monitoring connection status, viewing message logs, and scanning the QR code.

- **Live Demo / Dashboard:** https://whatsapp-ai-bot-1-5gds.onrender.com
- **Author:** [Biswarup Goswami](https://github.com/goswamibiswarup369-ops)
- **Repository:** [chat-Bot](https://github.com/goswamibiswarup369-ops/chat-Bot)

## Overview

`whatsapp-ai-bot` connects a personal WhatsApp account via Puppeteer/Chromium (`whatsapp-web.js`) and generates natural, conversational replies using the Groq API. It includes a Socket.IO-backed web dashboard, SQLite message and settings persistence, automatic initialization retries with stale lockfile cleanup, and Docker/PM2 deployment support.

## Features

- **AI-Powered Auto-Replies:** Responds to incoming WhatsApp text messages using Groq (`llama-3.3-70b-versatile`) with per-chat short-term conversation context, rate-limit (429) cooldown handling, and group/ignore-number controls.
- **Live Status Dashboard:** Displays real-time QR codes, connection status, and incoming/outgoing message logs over Socket.IO.
- **Persistent WhatsApp Session & Lock Recovery:** Uses `LocalAuth` and cleans up stale Chromium lockfiles (`lockfile`, `Singleton*`, `DevToolsActivePort`) before retrying initialization.
- **SQLite Database:** Stores bot settings and message history locally via `better-sqlite3`.
- **Deployment Ready:** Includes a Docker setup (with Chromium and `better-sqlite3` build dependencies for Render) as well as local Node.js, Windows launcher, and PM2 support.

## Tech Stack

- **Runtime:** Node.js (v22 in Docker)
- **WhatsApp Client:** `whatsapp-web.js` + Puppeteer / Chromium
- **AI Model:** Groq API (`llama-3.3-70b-versatile`)
- **Database:** SQLite (`better-sqlite3`)
- **Frontend:** HTML, CSS, JavaScript (Socket.IO)
- **Process Management:** Docker, PM2 (`ecosystem.config.js`), Windows batch launcher

## Project Structure

```text
chat-Bot/
└── Backend/
    ├── Dockerfile
    ├── .dockerignore
    ├── server.js
    ├── whatsapp.js
    ├── ecosystem.config.js
    ├── start-bot.cmd
    ├── diag-init.js
    ├── src/
    │   └── db/
    │       └── db.js
    └── frontend/
        ├── index.html
        ├── app.js
        └── style.css
Setup & Run
Clone the repository

Bash
git clone [https://github.com/goswamibiswarup369-ops/chat-Bot.git](https://github.com/goswamibiswarup369-ops/chat-Bot.git)
cd chat-Bot/Backend
Install dependencies

Bash
npm install
Configure environment variables
Create a .env file inside Backend/ (or set them in your hosting provider):

Code snippet
GROQ_API_KEY=your_groq_api_key_here
PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
WWEBJS_AUTH_PATH=./session
Start the bot

Command line: node server.js

Windows (one-click): Run start-bot.cmd

PM2: Use ecosystem.config.js

Connect WhatsApp
Open https://whatsapp-ai-bot-1-5gds.onrender.com (when deployed) or your local dashboard URL, then scan the QR code under WhatsApp → Settings → Linked Devices → Link a Device.

Notes & Limitations
This project automates WhatsApp Web rather than using the official WhatsApp Business API.

On ephemeral free-tier hosts (such as Render's 512 MB RAM tier), restarts or redeploys can clear local session files and require re-scanning the QR code, and memory limits can cause restarts under heavy load.

Keep .env, SQLite files, and session/cache directories (session/, .wwebjs_cache*) out of version control.

License
All rights reserved by the author unless a license file is added to the repository.
