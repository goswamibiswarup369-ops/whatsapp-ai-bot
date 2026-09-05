# WhatsApp AI Bot

### A private, self-hosted WhatsApp bot powered by AI

Built by [Biswarup Goswami](https://github.com/goswamibiswarup369-ops)

Repo: [chat-Bot](https://github.com/goswamibiswarup369-ops/chat-Bot)

---

## 🌟 About

This is a personal WhatsApp bot that connects to your WhatsApp account (via [whatsapp-web.js](https://wwebjs.dev/)) and automatically replies to incoming messages using an AI language model — currently powered by **Groq's `llama-3.3-70b-versatile`** model for fast, natural-sounding responses.

It comes with a simple local **web dashboard** to monitor the bot's connection status in real time.

---

## ✨ Features

- 🤖 **AI-powered auto-replies** — incoming WhatsApp messages are answered using Groq's LLM, with a system prompt tuned to sound natural and human rather than robotic.
- 📊 **Live status dashboard** — a lightweight web UI (served on `localhost:3000`) showing whether the bot is starting up, connected, or disconnected.
- 🔐 **Persistent WhatsApp session** — logs in once via QR code scan; the session is cached locally so you don't need to re-scan on every restart.
- 🗄️ **Local SQLite database** — stores bot state/logs via `db/bot.db`.
- 🔁 **Automatic reconnect handling** — retries WhatsApp client initialization if the browser session fails or a lockfile is stale.
- ⚙️ **Process management ready** — includes a PM2 `ecosystem.config` for running the bot as a background/managed process.

---

## 🛠️ Tech Stack

- **Backend**: Node.js, [whatsapp-web.js](https://wwebjs.dev/) (Puppeteer-based WhatsApp Web client)
- **AI**: Groq API (`llama-3.3-70b-versatile`)
- **Database**: SQLite
- **Frontend**: Plain HTML, CSS, JavaScript (served statically by the Node backend)
- **Process management**: PM2 (optional, via `ecosystem.config`)

---

## 📂 Project Structure

```
chat-Bot/
└── Backend/
    ├── server.js              # Starts the dashboard + WhatsApp bot
    ├── whatsapp.js            # Core WhatsApp client logic & AI reply handling
    ├── db/
    │   ├── db.js              # Database connection/setup
    │   └── bot.db             # SQLite database file
    ├── src/                   # (additional backend modules, if any)
    ├── frontend/
    │   ├── index.html         # Dashboard UI
    │   ├── app.js             # Dashboard client-side logic (Socket.IO status updates)
    │   └── style.css          # Dashboard styling
    ├── ecosystem.config.js    # PM2 process configuration
    ├── start-bot.cmd          # Windows one-click launcher
    ├── diag-init.js           # Diagnostic/debugging script
    ├── .env                   # Environment variables (GROQ_API_KEY, etc.) — not committed
    └── .gitignore
```

---

## ⚡ Setup & Run

### 1. Clone the repository
```bash
git clone https://github.com/goswamibiswarup369-ops/chat-Bot.git
cd chat-Bot/Backend
```

### 2. Install dependencies
```bash
npm install
```

### 3. Configure environment variables
Create a `.env` file in the `Backend` folder with:
```
GROQ_API_KEY=your_groq_api_key_here
```

### 4. Start the bot
**Windows (one-click):**
Double-click `start-bot.cmd`

**Command line:**
```bash
node server.js
```

### 5. Connect WhatsApp
Open `http://localhost:3000` in your browser and scan the QR code with WhatsApp on your phone:
**WhatsApp → Settings → Linked Devices → Link a Device**

---

## ⚠️ Notes

- This bot uses your **personal WhatsApp account** via WhatsApp Web — it is not an official WhatsApp Business API integration. Use responsibly and in accordance with WhatsApp's Terms of Service.
- Session and cache data (`session/`, `.wwebjs_cache*`) are excluded from version control via `.gitignore` and regenerate automatically on first run.
- Requires a valid Groq API key to generate AI replies.

---

## 📄 License

This project is currently unlicensed / all rights reserved by the author. Feel free to reach out via GitHub with questions or feedback.
