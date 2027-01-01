// whatsapp.js
// Wraps the whatsapp-web.js client. Exposes a small event emitter
// ('qr', 'ready', 'disconnected', 'message_logged') so server.js can push
// live updates to the dashboard over Socket.io, without this file needing
// to know anything about Express/Socket.io itself.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { Client, LocalAuth } = require("whatsapp-web.js");
const QRCode = require("qrcode");
const EventEmitter = require("events");
const { getSetting, logMessage } = require("./src/db/db");

const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_MODEL = "llama-3.3-70b-versatile";

const bus = new EventEmitter();

// Track last 429 time globally so we can add a cooldown for all chats
// when the free-tier quota is exhausted.
let last429Time = 0;
const COOLDOWN_MS = 60000; // 1 minute cooldown after a 429

// Short in-memory conversation context per chat (last few turns), so
// replies stay coherent. Not persisted — the DB log is the durable record.
const conversationHistory = new Map();
const MAX_HISTORY_MESSAGES = 4;
const MAX_TRACKED_CHATS = 100;
const HISTORY_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

function recordHistory(chatId, role, content) {
  const now = Date.now();
  const existing = conversationHistory.get(chatId) || {
    updatedAt: now,
    messages: [],
  };
  existing.updatedAt = now;
  existing.messages.push({ role, content });
  existing.messages = existing.messages.slice(-MAX_HISTORY_MESSAGES * 2);
  conversationHistory.set(chatId, existing);

  // Evict expired or excess entries to bound memory on 512 MB instances.
  for (const [key, entry] of conversationHistory.entries()) {
    if (now - entry.updatedAt > HISTORY_TTL_MS) {
      conversationHistory.delete(key);
    }
  }
  while (conversationHistory.size > MAX_TRACKED_CHATS) {
    const oldestKey = conversationHistory.keys().next().value;
    if (!oldestKey) break;
    conversationHistory.delete(oldestKey);
  }
}

function findChromeExecutable() {
  if (
    process.env.PUPPETEER_EXECUTABLE_PATH &&
    fs.existsSync(process.env.PUPPETEER_EXECUTABLE_PATH)
  ) {
    return process.env.PUPPETEER_EXECUTABLE_PATH;
  }

  const roots = [
    "/opt/render/project/.cache/puppeteer",
    "/opt/render/.cache/puppeteer",
    path.join(process.cwd(), ".cache", "puppeteer"),
    path.join(__dirname, ".cache", "puppeteer"),
    path.join(__dirname, "..", ".cache", "puppeteer"),
  ];

  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const stack = [root];
    while (stack.length) {
      const current = stack.pop();
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const fullPath = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(fullPath);
        } else if (entry.name === "chrome" || entry.name === "headless-shell") {
          return fullPath;
        }
      }
    }
  }

  return undefined;
}

const chromePath = findChromeExecutable();
console.log(
  `[${new Date().toISOString()}] Resolved Chrome path: ${chromePath || "(none - using Puppeteer default)"}`,
);

const puppeteerArgs = [
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--no-zygote",
  "--disable-extensions",
  "--disable-background-networking",
  "--disable-default-apps",
  "--disable-sync",
  "--disable-translate",
  "--hide-scrollbars",
  "--metrics-recording-only",
  "--mute-audio",
  "--no-first-run",
  "--safebrowsing-disable-auto-download",
];

const authDataPath = process.env.WWEBJS_AUTH_PATH || "./session";

const client = new Client({
  authStrategy: new LocalAuth({ dataPath: authDataPath }),
  puppeteer: {
    headless: true,
    executablePath: chromePath,
    args: puppeteerArgs,
    timeout: 60000,
  },
});

const ts = () => new Date().toISOString();

// Session folder used by LocalAuth (relative to this file).
const SESSION_DIR = path.join(__dirname, authDataPath, "session");

// ---------- stale session lock cleanup ----------
function cleanupStaleSession() {
  if (!fs.existsSync(SESSION_DIR)) return;
  const stale = [
    "lockfile",
    "DevToolsActivePort",
    "SingletonLock",
    "SingletonCookie",
    "SingletonSocket",
  ];
  for (const name of stale) {
    const p = path.join(SESSION_DIR, name);
    try {
      if (fs.existsSync(p)) {
        fs.rmSync(p, { force: true });
        console.log(`[${ts()}] Removed stale session file: ${name}`);
      }
    } catch (err) {
      console.warn(
        `[${ts()}] Could not remove stale session file ${name}: ${err.message}`,
      );
    }
  }
}

// ---------- orphaned Chrome cleanup (Windows) ----------
function killOrphanedChrome() {
  if (process.platform !== "win32") return;
  try {
    const wmic = execFileSync(
      "wmic",
      [
        "process",
        "where",
        "name='chrome.exe'",
        "get",
        "ProcessId,CommandLine",
        "/format:csv",
      ],
      { encoding: "utf8", windowsHide: true },
    );
    const lines = wmic.split(/\r?\n/).filter((l) => l.includes("chrome"));
    const botProfilePath = SESSION_DIR.replace(/\\/g, "\\\\");
    const killed = [];
    for (const line of lines) {
      if (!line.includes("--user-data-dir") || !line.includes(botProfilePath))
        continue;
      const pidMatch = line.match(/,"(\d+)",/);
      const pid = pidMatch ? pidMatch[1] : null;
      if (!pid) continue;
      try {
        execFileSync("taskkill", ["/PID", pid, "/F", "/T"], {
          windowsHide: true,
        });
        killed.push(pid);
      } catch (e) {
        // process may already be gone
      }
    }
    if (killed.length) {
      console.log(
        `[${ts()}] Killed orphaned Chrome process(es) holding the bot session: ${killed.join(", ")}`,
      );
    }
  } catch (err) {
    console.warn(`[${ts()}] Orphaned Chrome cleanup skipped: ${err.message}`);
  }
}

// Clean up any leftovers before each initialize() attempt.
function prepareSession() {
  killOrphanedChrome();
  cleanupStaleSession();
}

client.on("qr", async (qr) => {
  try {
    const qrDataUrl = await QRCode.toDataURL(qr);
    bus.emit("qr", qrDataUrl);
  } catch (err) {
    console.error(`[${ts()}] Failed to generate QR code: ${err.message}`);
  }
});

client.on("ready", () => {
  bus.emit("ready");
});

client.on("disconnected", (reason) => {
  bus.emit("disconnected", reason);
});

client.on("auth_failure", (msg) => {
  console.error(`[${ts()}] auth_failure: ${msg}`);
});

client.on("change_state", (state) => {
  console.log(`[${ts()}] connection state: ${state}`);
});

client.on("message", async (msg) => {
  try {
    const body = (msg.body || "").trim();
    console.log(
      `[${ts()}] incoming message received from ${msg.from}: ${String(body).slice(0, 60)}`,
    );

    if (msg.type !== "chat" || !body) return;

    const senderNumber = msg.from.split("@")[0];
    const isLid = msg.from.endsWith("@lid");
    const isGroup =
      msg.from.endsWith("@g.us") || msg.from.endsWith("@newsletter");

    const chatName =
      (msg._data && (msg._data.notifyName || msg._data.pushName)) ||
      senderNumber;

    logMessage(msg.from, chatName, "incoming", body);
    bus.emit("message_logged", {
      chat_id: msg.from,
      chat_name: chatName,
      direction: "incoming",
      body,
    });
    console.log(`[${ts()}] logged incoming from ${chatName}`);

    if (getSetting("bot_enabled") !== "true") return;

    const replyInGroups = getSetting("reply_in_groups") === "true";
    if (isGroup && !replyInGroups) return;

    const ignoreList = (getSetting("ignore_numbers") || "")
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean);
    if (ignoreList.includes(senderNumber)) return;

    const reply = await getAIReply(msg.from, body);

    await new Promise((r) => setTimeout(r, 800 + Math.random() * 800));

    let sendTarget = msg.from;
    let sendChat = msg.from;
    if (isLid && typeof client.getContactLidAndPhone === "function") {
      try {
        const mapped = await client.getContactLidAndPhone([msg.from]);
        const pn = mapped && mapped[0] && mapped[0].pn;
        if (pn) {
          sendTarget = pn;
          sendChat = pn;
        }
      } catch (lidErr) {
        console.warn(
          `[${ts()}] LID phone resolution failed for ${msg.from}: ${lidErr.message}`,
        );
      }
    }

    await client.sendMessage(sendTarget, reply, {
      quotedMessageId: msg.id._serialized,
      sendSeen: true,
    });

    logMessage(sendChat, chatName, "outgoing", reply);
    bus.emit("message_logged", {
      chat_id: sendChat,
      chat_name: chatName,
      direction: "outgoing",
      body: reply,
    });
  } catch (err) {
    console.error(
      `[${ts()}] Error handling WhatsApp message from ${msg && msg.from ? msg.from : "unknown"}:`,
      err.message,
    );
    if (err.stack) console.error(err.stack.split("\n").slice(0, 4).join("\n"));
  }
});

// ---------- Groq AI reply with retry + fallback ----------

async function getAIReply(chatId, userMessage) {
  const systemPrompt = getSetting("system_prompt");
  const entry = conversationHistory.get(chatId);
  const history = entry ? entry.messages : [];

  const messages = [
    {
      role: "system",
      content:
        `${systemPrompt}\n\n` +
        "You are replying as a real person on WhatsApp. Be natural, casual and brief — " +
        "like a normal text message. Never mention that you are an AI, a bot, or an assistant.",
    },
  ];

  for (const item of history) {
    messages.push({ role: item.role, content: item.content });
  }
  messages.push({ role: "user", content: userMessage });

  let lastError = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const elapsed = Date.now() - last429Time;
      if (last429Time > 0 && elapsed < COOLDOWN_MS) {
        const wait = COOLDOWN_MS - elapsed;
        console.warn(
          `[${ts()}] Global 429 cooldown active — waiting ${Math.ceil(wait / 1000)}s before retrying...`,
        );
        await new Promise((r) => setTimeout(r, wait));
      }

      const resp = await fetch(GROQ_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${GROQ_API_KEY}`,
        },
        body: JSON.stringify({
          model: GROQ_MODEL,
          messages,
          max_tokens: 300,
          temperature: 0.8,
        }),
      });

      if (!resp.ok) {
        const errText = await resp.text();
        const err = new Error(`Groq HTTP ${resp.status}: ${errText}`);
        err.status = resp.status;
        throw err;
      }

      const data = await resp.json();
      const reply = (
        (data.choices && data.choices[0] && data.choices[0].message.content) ||
        ""
      ).trim();

      if (!reply) {
        throw new Error("Groq returned an empty reply");
      }

      recordHistory(chatId, "user", userMessage);
      recordHistory(chatId, "assistant", reply);

      return reply;
    } catch (err) {
      lastError = err;
      const msg = (err.message || "").toLowerCase();
      if (
        err.status === 429 ||
        msg.includes("429") ||
        msg.includes("too many requests") ||
        msg.includes("rate limit")
      ) {
        last429Time = Date.now();
        const wait = 5000;
        console.warn(
          `[${ts()}] Groq 429 (attempt ${attempt + 1}) — retrying in ${wait / 1000}s...`,
        );
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      console.warn(
        `[${ts()}] Groq error (attempt ${attempt + 1}): ${err.message.slice(0, 120)}`,
      );
      break;
    }
  }

  console.error(
    `[${ts()}] All Groq attempts failed. Last error: ${lastError ? lastError.message : "unknown"}`,
  );
  return "Hey, got your message! I'll get back to you in a bit.";
}

// ---------- start with lock recovery ----------
const MAX_INIT_ATTEMPTS = 3;
const INIT_RETRY_DELAY_MS = 5000;
let isInitializing = false;
let isShuttingDown = false;

function start() {
  if (!GROQ_API_KEY) {
    console.error(
      "Missing GROQ_API_KEY in .env — set it before starting the bot.",
    );
    process.exit(1);
  }
  initializeWithRetry(1);
}

function initializeWithRetry(attempt) {
  if (isInitializing || isShuttingDown) return;
  isInitializing = true;

  prepareSession();
  console.log(
    `[${ts()}] Initializing WhatsApp client (attempt ${attempt}/${MAX_INIT_ATTEMPTS})...`,
  );

  client
    .initialize()
    .then(() => {
      isInitializing = false;
    })
    .catch(async (err) => {
      isInitializing = false;
      const reason = (err && err.message) || String(err);
      console.error(
        `[${ts()}] WhatsApp client failed to initialize: ${reason}`,
      );
      if (err && err.stack) {
        console.error(err.stack.split("\n").slice(0, 6).join("\n"));
      }

      // Close any half-open browser before retrying so RAM does not pile up.
      try {
        if (client.pupBrowser) {
          await client.pupBrowser.close();
        }
      } catch (_) {}

      const isLockError =
        reason.toLowerCase().includes("browser is already running") ||
        reason.toLowerCase().includes("lockfile") ||
        reason.toLowerCase().includes("singleton") ||
        reason.toLowerCase().includes("devtoolsactiveport") ||
        reason.toLowerCase().includes("processsingleton");

      if (isLockError && attempt < MAX_INIT_ATTEMPTS && !isShuttingDown) {
        console.log(
          `[${ts()}] Session lock detected — cleaning up and retrying in ${INIT_RETRY_DELAY_MS / 1000}s...`,
        );
        setTimeout(() => initializeWithRetry(attempt + 1), INIT_RETRY_DELAY_MS);
        return;
      }

      bus.emit("disconnected", `init failed: ${reason}`);
    });
}

// ---------- graceful shutdown ----------
async function shutdown() {
  isShuttingDown = true;
  try {
    if (client.pupBrowser) {
      await client.pupBrowser.close();
      console.log(`[${ts()}] Chrome browser closed cleanly.`);
    }
    if (
      client.authStrategy &&
      typeof client.authStrategy.destroy === "function"
    ) {
      await client.authStrategy.destroy();
    }
  } catch (err) {
    console.warn(`[${ts()}] Shutdown cleanup warning: ${err.message}`);
  }
}

module.exports = { start, shutdown, bus };
