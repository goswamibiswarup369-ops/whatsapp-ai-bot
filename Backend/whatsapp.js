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
const MAX_HISTORY_MESSAGES = 10;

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

const client = new Client({
  authStrategy: new LocalAuth({ dataPath: "./session" }),
  puppeteer: {
    headless: true,
    executablePath: chromePath,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--no-zygote",
      "--single-process",
    ],
  },
});

const ts = () => new Date().toISOString();

// Session folder used by LocalAuth (relative to this file).
const SESSION_DIR = path.join(__dirname, "session", "session");

// ---------- stale session lock cleanup ----------
// Chrome/Puppeteer writes `lockfile`/`Singleton*`/`DevToolsActivePort` into the
// profile folder while it is running. If the bot is killed hard (Task Scheduler
// kill, blue screen, forced close), those files can be left behind and the next
// start fails with:
//   Error: The browser is already running for ...\session\session.
// We remove the leftover lock files before every launch so a stale lock never
// blocks a fresh start. Only removes lock/singleton files - never the auth data.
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
// If a previous bot run died without closing Chrome, an orphaned chrome.exe may
// still be holding the session folder (which also causes "browser is already
// running"). We kill ONLY chrome processes whose command line references the
// bot's session folder - never the user's own browsing browser.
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
  const qrDataUrl = await QRCode.toDataURL(qr);
  bus.emit("qr", qrDataUrl);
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

    // Non-text messages (media, reactions, location, etc.) are not handled.
    // Also skip empty messages (common from @lid linked-device pings).
    if (msg.type !== "chat" || !body) return;

    const senderNumber = msg.from.split("@")[0];
    const isLid = msg.from.endsWith("@lid");
    const isGroup =
      msg.from.endsWith("@g.us") || msg.from.endsWith("@newsletter");

    // getChat() can throw for @lid contacts / unavailable chats; don't let it
    // kill message logging. Fall back to senderNumber when it fails.
    let chat = null;
    try {
      chat = await msg.getChat();
    } catch (e) {
      console.warn(`[${ts()}] getChat() failed for ${msg.from}: ${e.message}`);
    }

    const chatName = (chat && (chat.name || chat.contactName)) || senderNumber;

    // Always log incoming text messages so the dashboard shows live messages,
    // regardless of whether the bot is enabled or allowed to reply in groups.
    logMessage(msg.from, chatName, "incoming", body);
    bus.emit("message_logged", {
      chat_id: msg.from,
      chat_name: chatName,
      direction: "incoming",
      body,
    });
    console.log(`[${ts()}] logged incoming from ${chatName}`);

    // ---------- AI reply logic (separate from logging) ----------
    if (getSetting("bot_enabled") !== "true") return;

    const replyInGroups = getSetting("reply_in_groups") === "true";
    if (isGroup && !replyInGroups) return;

    const ignoreList = (getSetting("ignore_numbers") || "")
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean);
    if (ignoreList.includes(senderNumber)) return;

    const reply = await getAIReply(msg.from, body);

    // Try to show typing indicator — safe even if chat is null (@lid contacts)
    if (chat && typeof chat.sendStateTyping === "function") {
      try {
        await chat.sendStateTyping();
      } catch (_) {}
    }
    await new Promise((r) => setTimeout(r, 800 + Math.random() * 800));

    // ----- send the reply -----
    // @lid contacts: sending directly to the lid id throws a minified page error
    // ("r") with no text — that is the "Error handling WhatsApp message: r" seen
    // in the logs. WhatsApp's own helper resolves the real phone number for a lid
    // id, and sending to that number works reliably. Fall back to the original id
    // (with the quote) if resolution fails.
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
  const history = conversationHistory.get(chatId) || [];

  // Build the messages array for the OpenAI-compatible Groq API.
  // Groq's hosted models are heavily system-prompt driven, so we put the
  // personality + the conversation history into the system message.
  const messages = [
    {
      role: "system",
      content:
        `${systemPrompt}\n\n` +
        "You are replying as a real person on WhatsApp. Be natural, casual and brief — " +
        "like a normal text message. Never mention that you are an AI, a bot, or an assistant.",
    },
  ];

  // Include the last few turns of conversation for context/coherence.
  for (const entry of history) {
    messages.push({ role: entry.role, content: entry.content });
  }
  messages.push({ role: "user", content: userMessage });

  let lastError = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // If we've hit a 429 recently, wait out the cooldown first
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

      history.push({ role: "user", content: userMessage });
      history.push({ role: "assistant", content: reply });
      conversationHistory.set(chatId, history.slice(-MAX_HISTORY_MESSAGES * 2));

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
      // Non-rate-limit error — bail out
      console.warn(
        `[${ts()}] Groq error (attempt ${attempt + 1}): ${err.message.slice(0, 120)}`,
      );
      break;
    }
  }

  // All attempts exhausted — return a polite, human-sounding fallback
  console.error(
    `[${ts()}] All Groq attempts failed. Last error: ${lastError ? lastError.message : "unknown"}`,
  );
  return "Hey, got your message! I'll get back to you in a bit.";
}

// ---------- start with lock recovery ----------
// Attempt initialize() up to MAX_INIT_ATTEMPTS times. The most common failure is
// the Puppeteer "browser is already running" lock error, which we recover from
// by cleaning stale session files / orphaned Chrome and retrying after a pause.
const MAX_INIT_ATTEMPTS = 5;
const INIT_RETRY_DELAY_MS = 3000;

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
  prepareSession();
  console.log(
    `[${ts()}] Initializing WhatsApp client (attempt ${attempt}/${MAX_INIT_ATTEMPTS})...`,
  );

  client.initialize().catch((err) => {
    // NEVER let a client.init failure crash the whole server (that's what
    // killed today's dashboard with an "auth timeout" unhandled rejection).
    const reason = (err && err.message) || String(err);
    console.error(`[${ts()}] WhatsApp client failed to initialize: ${reason}`);

    // The "browser is already running" error means the session folder is still
    // locked (another instance or an orphaned Chrome). Retry after cleanup.
    const isLockError =
      reason.toLowerCase().includes("browser is already running") ||
      reason.toLowerCase().includes("lockfile") ||
      reason.toLowerCase().includes("singleton") ||
      reason.toLowerCase().includes("devtoolsactiveport") ||
      reason.toLowerCase().includes("processsingleton");

    if (isLockError && attempt < MAX_INIT_ATTEMPTS) {
      console.log(
        `[${ts()}] Session lock detected — cleaning up and retrying in ${INIT_RETRY_DELAY_MS / 1000}s...`,
      );
      setTimeout(() => initializeWithRetry(attempt + 1), INIT_RETRY_DELAY_MS);
      return;
    }

    bus.emit("disconnected", `init failed: ${reason}`);

    if (
      reason.toLowerCase().includes("auth") ||
      reason.toLowerCase().includes("timeout")
    ) {
      // Invalid/expired session — schedule a clean restart so a fresh QR is
      // generated instead of the process dying silently.
      console.log(
        `[${ts()}] Session likely invalid — restarting client in 5s to regenerate QR...`,
      );
      setTimeout(() => {
        prepareSession();
        client.initialize().catch((e2) => {
          console.error(`[${ts()}] Retry initialize failed: ${e2.message}`);
          bus.emit("disconnected", `retry failed: ${e2.message}`);
        });
      }, 5000);
    }
  });
}

// ---------- graceful shutdown ----------
// Close the Chrome browser cleanly so we don't leave an orphaned Chrome process
// holding the session folder (root cause of the next "browser is already
// running" error). Called from server.js on SIGINT/SIGTERM.
async function shutdown() {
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
