// app.js — dashboard logic: fetches initial state via REST, then stays
// live-updated via Socket.io (status, new messages, stats).

const $ = (sel) => document.querySelector(sel);
const socket = io();

// ---------- status / QR ----------

function renderStatus(status) {
  const badge = $('#statusBadge');
  badge.className = `status-badge status-${status}`;
  const labels = {
    starting: 'Starting…',
    qr: 'Waiting for QR scan',
    ready: 'Connected ✓',
    disconnected: 'Disconnected',
  };
  badge.textContent = labels[status] || status;

  $('#qrSection').classList.toggle('hidden', status !== 'qr');
  $('#dashboard').classList.toggle('hidden', status !== 'ready');
}

socket.on('status', ({ status, qr }) => {
  renderStatus(status);
  if (status === 'qr' && qr) $('#qrImage').src = qr;
  if (status === 'ready') {
    loadSettings();
    loadStats();
    loadMessages();
  }
});

// ---------- settings ----------

async function loadSettings() {
  const res = await fetch('/api/settings');
  const settings = await res.json();
  applySettingsToForm(settings);
}

function applySettingsToForm(settings) {
  $('#botEnabled').checked = settings.bot_enabled === 'true';
  $('#replyInGroups').checked = settings.reply_in_groups === 'true';
  $('#systemPrompt').value = settings.system_prompt || '';
  $('#ignoreNumbers').value = settings.ignore_numbers || '';
}

$('#saveSettingsBtn').addEventListener('click', async () => {
  const body = {
    bot_enabled: $('#botEnabled').checked ? 'true' : 'false',
    reply_in_groups: $('#replyInGroups').checked ? 'true' : 'false',
    system_prompt: $('#systemPrompt').value,
    ignore_numbers: $('#ignoreNumbers').value,
  };
  await fetch('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const confirm = $('#saveConfirm');
  confirm.classList.remove('hidden');
  setTimeout(() => confirm.classList.add('hidden'), 1500);
});

socket.on('settings:updated', (settings) => applySettingsToForm(settings));

// ---------- stats ----------

async function loadStats() {
  const res = await fetch('/api/stats');
  renderStats(await res.json());
}

function renderStats(stats) {
  $('#statTotal').textContent = stats.total;
  $('#statToday').textContent = stats.today;
  $('#statChats').textContent = stats.chats;
  $('#statOutgoing').textContent = stats.outgoing;
}

socket.on('stats:updated', renderStats);

// ---------- message log ----------

async function loadMessages() {
  const res = await fetch('/api/messages');
  const messages = await res.json();
  const log = $('#messageLog');
  log.innerHTML = '';
  messages.forEach(appendLogItem);
  log.scrollTop = log.scrollHeight;
}

socket.on('message:new', (entry) => {
  appendLogItem(entry);
  const log = $('#messageLog');
  log.scrollTop = log.scrollHeight;
});

function appendLogItem(entry) {
  const li = document.createElement('li');
  li.className = `log-item ${entry.direction}`;
  const time = entry.created_at
    ? new Date(entry.created_at.replace(' ', 'T') + 'Z').toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  li.innerHTML = `
    <div class="log-meta">
      <span class="log-tag ${entry.direction}">${entry.direction === 'incoming' ? '📩 ' + escapeHtml(entry.chat_name || entry.chat_id) : '🤖 AI reply'}</span>
      <span>${time}</span>
    </div>
    <div>${escapeHtml(entry.body)}</div>
  `;
  $('#messageLog').appendChild(li);
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// ---------- boot: get current status immediately on page load ----------

fetch('/api/status')
  .then((r) => r.json())
  .then(({ status, qr }) => {
    renderStatus(status);
    if (status === 'qr' && qr) $('#qrImage').src = qr;
    if (status === 'ready') {
      loadSettings();
      loadStats();
      loadMessages();
    }
  });