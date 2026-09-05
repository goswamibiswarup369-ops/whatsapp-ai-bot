// Diagnostic: try to initialize a whatsapp-web.js client with a fresh session
// and capture every event/error so we can see why the real server stays "starting".
process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err && err.message, err && err.stack);
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err && err.message, err && err.stack);
});

const { Client, LocalAuth } = require('whatsapp-web.js');

const client = new Client({
  authStrategy: new LocalAuth({ dataPath: './diag-session' }),
  puppeteer: {
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  },
});

const timer = setTimeout(() => {
  console.error('[TIMEOUT] 45s elapsed — client never reached ready or qr');
  process.exit(2);
}, 45000);

client.on('qr', () => {
  console.log('[event] qr emitted — a QR was generated');
});

client.on('ready', () => {
  console.log('[event] ready emitted — session is valid');
  clearTimeout(timer);
  process.exit(0);
});

client.on('auth_failure', (msg) => {
  console.error('[event] auth_failure:', msg);
});

client.on('disconnected', (reason) => {
  console.error('[event] disconnected:', reason);
});

client.on('change_state', (state) => {
  console.log('[event] change_state:', state);
});

client.initialize().catch((err) => {
  console.error('[initialize ERROR]', err && err.message);
  console.error(err && err.stack);
  clearTimeout(timer);
  process.exit(1);
});

