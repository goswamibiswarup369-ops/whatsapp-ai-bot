// server.js
// Serves the dashboard, exposes a small REST API for settings/logs/stats,
// and relays live events (QR code, connection status, new messages) from
// the WhatsApp bot to the browser via Socket.io.

require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const db = require('./src/db/db');
const wa = require('./whatsapp');

const PORT = process.env.PORT || 3000;

const ts = () => new Date().toISOString();

// ---------- global crash guards ----------
// Never let a stray promise rejection / exception take the dashboard offline.
// This is what happened today: whatsapp-web.js rejected with "auth timeout"
// and Node killed the whole process, so the live log went blank.
process.on('unhandledRejection', (reason) => {
  console.error(`[${ts()}] [unhandledRejection]`, reason && reason.message ? reason.message : reason);
});
process.on('uncaughtException', (err) => {
  console.error(`[${ts()}] [uncaughtException]`, err && err.message ? err.message : err);
});

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'frontend')));

let connectionStatus = 'starting'; // 'starting' | 'qr' | 'ready' | 'disconnected'
let lastQr = null;

// ---------- single-instance guard ----------
// If port 3000 is already taken, another copy of this bot is already running.
// Exit immediately instead of letting two instances fight over the same
// WhatsApp session (which caused the recurring "browser is already running"
// Chrome lock error in pm2-error.log).
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[${ts()}] Port ${PORT} is already in use - another instance of the bot is already running.`);
    console.error(`[${ts()}] Stop the other instance first (Ctrl+C in its terminal, or close the Task Scheduler/PM2 copy), then run: node server.js`);
    process.exit(1);
  }
  throw err;
});

// ---------- REST API ----------

app.get('/api/status', (req, res) => {
  res.json({ status: connectionStatus, qr: connectionStatus === 'qr' ? lastQr : null });
});

app.get('/api/settings', (req, res) => {
  res.json(db.getAllSettings());
});

app.post('/api/settings', (req, res) => {
  const allowedKeys = ['bot_enabled', 'reply_in_groups', 'system_prompt', 'ignore_numbers'];
  for (const [key, value] of Object.entries(req.body || {})) {
    if (allowedKeys.includes(key)) db.setSetting(key, value);
  }
  io.emit('settings:updated', db.getAllSettings());
  res.json(db.getAllSettings());
});

app.get('/api/messages', (req, res) => {
  res.json(db.getRecentMessages(100));
});

app.get('/api/stats', (req, res) => {
  res.json(db.getStats());
});

// ---------- wire up whatsapp bot events -> socket.io ----------

wa.bus.on('qr', (qrDataUrl) => {
  console.log(`[${ts()}] status -> qr (waiting for scan)`);
  connectionStatus = 'qr';
  lastQr = qrDataUrl;
  io.emit('status', { status: connectionStatus, qr: qrDataUrl });
});

wa.bus.on('ready', () => {
  console.log(`[${ts()}] status -> ready (WhatsApp connected)`);
  connectionStatus = 'ready';
  lastQr = null;
  io.emit('status', { status: connectionStatus, qr: null });
});

wa.bus.on('disconnected', (reason) => {
  console.log(`[${ts()}] status -> disconnected (${reason})`);
  connectionStatus = 'disconnected';
  io.emit('status', { status: connectionStatus, qr: null });
});

wa.bus.on('message_logged', (entry) => {
  console.log(`[${ts()}] ${entry.direction} message from ${entry.chat_name}: ${String(entry.body).slice(0, 60)}`);
  io.emit('message:new', entry);
  io.emit('stats:updated', db.getStats());
});

io.on('connection', (socket) => {
  socket.emit('status', { status: connectionStatus, qr: connectionStatus === 'qr' ? lastQr : null });
});

server.listen(PORT, () => {
  console.log(`[${ts()}] Dashboard running at http://localhost:${PORT}`);
  console.log(`[${ts()}] Starting WhatsApp bot...`);
  wa.start();
});

// ---------- graceful shutdown ----------
// Close the Chrome browser cleanly when the bot is stopped, so we never leave
// an orphaned Chrome process holding the session folder (the root cause of
// the "browser is already running" lock error on the next start).
function gracefulShutdown(signal) {
  console.log(`[${ts()}] ${signal} received - shutting down...`);
  wa.shutdown().finally(() => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

