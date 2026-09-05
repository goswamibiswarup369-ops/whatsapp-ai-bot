// db.js
// SQLite database for the bot: stores every message (in/out) and a small
// key-value settings table (system prompt, on/off switch, etc.) so
// everything survives restarts instead of living only in memory.

const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'bot.db'));
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  chat_name TEXT,
  direction TEXT NOT NULL, -- 'incoming' | 'outgoing'
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// ---------- default settings (only inserted the first time) ----------

const defaults = {
  bot_enabled: 'true',
  reply_in_groups: 'false',
  system_prompt:
    'You are a helpful, friendly assistant replying to WhatsApp messages on behalf of the user. Keep replies short and conversational, like a real text message.',
  ignore_numbers: '', // comma-separated
};

const insertDefault = db.prepare(
  'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
);
for (const [key, value] of Object.entries(defaults)) {
  insertDefault.run(key, value);
}

// ---------- helpers ----------

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

function getAllSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

function logMessage(chatId, chatName, direction, body) {
  return db
    .prepare(
      'INSERT INTO messages (chat_id, chat_name, direction, body) VALUES (?, ?, ?, ?)'
    )
    .run(chatId, chatName, direction, body);
}

function getRecentMessages(limit = 50) {
  return db
    .prepare('SELECT * FROM messages ORDER BY id DESC LIMIT ?')
    .all(limit)
    .reverse();
}

function getStats() {
  const total = db.prepare('SELECT COUNT(*) as c FROM messages').get().c;
  const incoming = db
    .prepare("SELECT COUNT(*) as c FROM messages WHERE direction = 'incoming'")
    .get().c;
  const outgoing = db
    .prepare("SELECT COUNT(*) as c FROM messages WHERE direction = 'outgoing'")
    .get().c;
  const today = db
    .prepare(
      "SELECT COUNT(*) as c FROM messages WHERE date(created_at) = date('now')"
    )
    .get().c;
  const chats = db
    .prepare('SELECT COUNT(DISTINCT chat_id) as c FROM messages')
    .get().c;
  return { total, incoming, outgoing, today, chats };
}

module.exports = {
  db,
  getSetting,
  setSetting,
  getAllSettings,
  logMessage,
  getRecentMessages,
  getStats,
};