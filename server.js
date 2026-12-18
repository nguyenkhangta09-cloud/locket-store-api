import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
const ADMIN_PASS = process.env.ADMIN_PASS || 'admin123';
const GUIDE_VIDEO_URL = process.env.GUIDE_VIDEO_URL || '';
const UPSTREAM_API_BASE = (process.env.UPSTREAM_API_BASE || '').replace(/\/+$/, '');
const UPSTREAM_API_KEY = process.env.UPSTREAM_API_KEY || '';

const BANK_CONFIG = {
  bank_id: process.env.BANK_ID || 'MB',
  bank_account: process.env.BANK_ACCOUNT || '0000000000',
  bank_owner: process.env.BANK_OWNER || 'LOCKET GOLD STUDIO'
};

const PLANS = {
  '1y': { id: '1y', name: 'Locket Gold 1 Năm', amount: 39000 },
  vv: { id: 'vv', name: 'Locket Gold Vĩnh Viễn', amount: 79000 }
};

const BONUS_APP_KEYS = ['youtube', 'spotify', 'soundcloud', 'wink', 'duolingo'];

const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(STORE_FILE)) {
    const initial = {
      pins: {},
      pending: {},
      orders: {},
      accounts: {}
    };
    fs.writeFileSync(STORE_FILE, JSON.stringify(initial, null, 2), 'utf8');
  }
}

function readStore() {
  ensureStore();
  try {
    const raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    return {
      pins: raw.pins || {},
      pending: raw.pending || {},
      orders: raw.orders || {},
      accounts: raw.accounts || {}
    };
  } catch {
    return { pins: {}, pending: {}, orders: {}, accounts: {} };
  }
}

function writeStore(data) {
  ensureStore();
  fs.writeFileSync(STORE_FILE, JSON.stringify(data, null, 2), 'utf8');
}

function normalizeUser(raw) {
  return String(raw || '')
    .trim()
    .replace(/^https?:\/\/(www\.)?locket\.cam\//i, '')
    .replace(/^@+/, '')
    .split(/[/?#]/)[0]
    .toLowerCase();
}

function ensureAccount(store, username) {
  const key = normalizeUser(username);
  if (!store.accounts[key]) {
    const defaultApps = {};
    for (const k of BONUS_APP_KEYS) defaultApps[k] = { enabled: true };
    store.accounts[key] = {
      username: key,
      pinnedNote: null,
      notes: [],
      bonusApps: defaultApps,
      dnsToken: crypto.randomBytes(6).toString('hex')
    };
  }
  return store.accounts[key];
}

function isAdminRequest(req) {
  const pass = req.headers['x-admin-pass'];
  return Boolean(pass && pass === ADMIN_PASS);
}

function authorizeAccount(req, res, username) {
  if (isAdminRequest(req)) return true;
  const key = normalizeUser(username);
  const store = readStore();
  const expectedPin = store.pins[key];
  const providedPin = String(req.headers['x-user-pin'] || '').trim();
  if (!expectedPin) {
    // Cho phép mở nếu chưa đặt PIN trên local, hoặc đổi sang strict nếu dùng upstream
    if (UPSTREAM_API_BASE) {
      res.status(401).json({ error: 'Tài khoản chưa có mã PIN hoặc sai mã PIN.' });
      return false;
    }
    return true;
  }
  if (!providedPin || providedPin !== String(expectedPin)) {
    res.status(401).json({ error: 'Mã PIN không đúng.' });
    return false;
  }
  return true;
}

async function callUpstream(pathname, options = {}) {
  if (!UPSTREAM_API_BASE) return null;
  const headers = {
    'Content-Type': 'application/json',
    ...(UPSTREAM_API_KEY ? { Authorization: `Bearer ${UPSTREAM_API_KEY}` } : {}),
    ...(options.headers || {})
  };
  const resp = await fetch(`${UPSTREAM_API_BASE}${pathname}`, { ...options, headers });
  const text = await resp.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { ok: resp.ok, status: resp.status, data: json };
}

function buildDnsPayload(req, acc) {
  const baseUrl = `${req.protocol}://${req.get('host')}`;
  return {
    token: acc.dnsToken,
    mobileconfig_url: `${baseUrl}/api/dns/${encodeURIComponent(acc.username)}/${acc.dnsToken}.mobileconfig`
  };
}

// Config
app.get('/api/config', (req, res) => {
  res.json({ guide_video_url: GUIDE_VIDEO_URL });
});

// Lookup
app.get('/api/lookup', async (req, res) => {
  const key = normalizeUser(req.query.input);
  if (!key) return res.status(400).json({ error: 'Thiếu username hoặc link Locket.' });
  const store = readStore();
  const acc = ensureAccount(store, key);
  writeStore(store);
  res.json({ ok: true, username: acc.username, pin_required: Boolean(store.pins[key]) });
});

// Trial & QR Checkout
app.post('/api/trial/activate', (req, res) => {
  const key = normalizeUser(req.body?.username);
  if (!key) return res.status(400).json({ error: 'Thiếu username.' });
  const store = readStore();
  const acc = ensureAccount(store, key);
  const pin = store.pins[key] || String(Math.floor(1000 + Math.random() * 9000));
  store.pins[key] = pin;
  const orderCode = `TRIAL-${crypto.randomInt(100000, 999999)}`;
  store.orders[orderCode] = { order_code: orderCode, username: key, plan_id: 'trial', pin, created_at: Date.now() };
  writeStore(store);
  res.json({
    ok: true,
    order_code: orderCode,
    username: key,
    pin,
    guide_video_url: GUIDE_VIDEO_URL,
    dns: buildDnsPayload(req, acc)
  });
});

app.post('/api/checkout/qr', (req, res) => {
  const key = normalizeUser(req.body?.username);
  const plan = PLANS[req.body?.plan_id];
  if (!key || !plan) return res.status(400).json({ error: 'Username hoặc gói không hợp lệ.' });
  const sessionId = `QR_${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const memo = `LCK ${key.slice(0, 12)} ${sessionId.slice(-4)}`;
  const qrUrl = `https://img.vietqr.io/image/${encodeURIComponent(BANK_CONFIG.bank_id)}-${encodeURIComponent(BANK_CONFIG.bank_account)}-compact2.png?amount=${plan.amount}&addInfo=${encodeURIComponent(memo)}&accountName=${encodeURIComponent(BANK_CONFIG.bank_owner)}`;
  const store = readStore();
  store.pending[sessionId] = {
    session_id: sessionId,
    username: key,
    plan_id: plan.id,
    plan_name: plan.name,
    amount: plan.amount,
    memo,
    status: 'pending',
    created_at: Date.now()
  };
  writeStore(store);
  res.json({
    session_id: sessionId,
    qr_url: qrUrl,
    ...BANK_CONFIG,
    amount: plan.amount,
    memo
  });
});

app.post('/api/checkout/paid', (req, res) => {
  const sessionId = String(req.body?.session_id || '');
  const store = readStore();
  const sess = store.pending[sessionId];
  if (!sess) return res.status(404).json({ error: 'Không tìm thấy phiên thanh toán.' });
  if (sess.status !== 'approved') {
    return res.status(202).json({
      paid: false,
      message: 'Hệ thống đang kiểm tra đơn hàng, vui lòng liên hệ Admin để nhận hỗ trợ.'
    });
  }
  const acc = ensureAccount(store, sess.username);
  const pin = store.pins[sess.username] || String(Math.floor(1000 + Math.random() * 9000));
  store.pins[sess.username] = pin;
  writeStore(store);
  res.json({
    paid: true,
    order_code: sess.order_code,
    username: sess.username,
    pin,
    guide_video_url: GUIDE_VIDEO_URL,
    dns: buildDnsPayload(req, acc)
  });
});

// DNS profile download
app.get('/api/dns/:username/:token.mobileconfig', (req, res) => {
  const key = normalizeUser(req.params.username);
  const store = readStore();
  const acc = store.accounts[key];
  if (!acc || acc.dnsToken !== req.params.token) {
    return res.status(404).send('DNS profile not found');
  }
  const uuid1 = crypto.randomUUID().toUpperCase();
  const uuid2 = crypto.randomUUID().toUpperCase();
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>DNSSettings</key>
      <dict>
        <key>DNSProtocol</key>
        <string>HTTPS</string>
        <key>ServerURL</key>
        <string>https://dns.quad9.net/dns-query</string>
      </dict>
      <key>PayloadDescription</key>
      <string>Locket Gold DNS for ${acc.username}</string>
      <key>PayloadDisplayName</key>
      <string>Locket Gold DNS (${acc.username})</string>
      <key>PayloadIdentifier</key>
      <string>com.locketgold.dns.${acc.username}</string>
      <key>PayloadType</key>
      <string>com.apple.dnsSettings.managed</string>
      <key>PayloadUUID</key>
      <string>${uuid2}</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
    </dict>
  </array>
  <key>PayloadDisplayName</key>
  <string>Locket Gold DNS - ${acc.username}</string>
  <key>PayloadIdentifier</key>
  <string>com.locketgold.profile.${acc.username}</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>${uuid1}</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>`;
  res.setHeader('Content-Type', 'application/x-apple-aspen-config');
  res.setHeader('Content-Disposition', `attachment; filename="${acc.username}-dns.mobileconfig"`);
  res.send(xml);
});

app.get('/api/accounts/:username/dns', (req, res) => {
  const key = normalizeUser(req.params.username);
  if (!authorizeAccount(req, res, key)) return;
  const store = readStore();
  const acc = ensureAccount(store, key);
  writeStore(store);
  res.json(buildDnsPayload(req, acc));
});

app.post('/api/accounts/:username/dns/rotate', (req, res) => {
  const key = normalizeUser(req.params.username);
  if (!authorizeAccount(req, res, key)) return;
  const store = readStore();
  const acc = ensureAccount(store, key);
  acc.dnsToken = crypto.randomBytes(6).toString('hex');
  writeStore(store);
  res.json(buildDnsPayload(req, acc));
});

// Pinned Note
app.post('/api/accounts/:username/pinned-note', async (req, res) => {
  const key = normalizeUser(req.params.username);
  if (!authorizeAccount(req, res, key)) return;
  const text = String(req.body?.text || '').trim().slice(0, 46);
  if (!text) return res.status(400).json({ error: 'Nội dung ghi chú trống.' });
  const theme = String(req.body?.theme || 'random');
  const snow = Boolean(req.body?.snow);

  if (UPSTREAM_API_BASE) {
    const up = await callUpstream(`/api/accounts/${encodeURIComponent(key)}/pinned-note`, {
      method: 'POST',
      body: JSON.stringify({ text, theme, snow })
    });
    if (up && !up.ok) return res.status(up.status).json(up.data || { error: 'Lỗi upstream' });
  }

  const store = readStore();
  const acc = ensureAccount(store, key);
  acc.pinnedNote = { text, theme, snow, updated_at: Date.now() };
  writeStore(store);
  res.json({ ok: true, pinned_note: acc.pinnedNote });
});

// Notes Vault (GET / POST / DELETE)
app.get('/api/accounts/:username/notes', async (req, res) => {
  const key = normalizeUser(req.params.username);
  if (!authorizeAccount(req, res, key)) return;

  const store = readStore();
  const acc = ensureAccount(store, key);
  writeStore(store);

  if (UPSTREAM_API_BASE) {
    const up = await callUpstream(`/api/accounts/${encodeURIComponent(key)}/notes`);
    if (up && up.ok) {
      const list = Array.isArray(up.data) ? up.data : (up.data?.notes || up.data?.items || []);
      if (Array.isArray(list) && list.length > 0) {
        return res.json({ notes: list.slice(0, 20) });
      }
    }
  }

  res.json({ notes: acc.notes.slice(0, 20) });
});

app.post('/api/accounts/:username/notes', async (req, res) => {
  const key = normalizeUser(req.params.username);
  if (!authorizeAccount(req, res, key)) return;
  const text = String(req.body?.text || '').trim().slice(0, 46);
  if (!text) return res.status(400).json({ error: 'Nội dung note trống.' });

  const store = readStore();
  const acc = ensureAccount(store, key);
  if (acc.notes.length >= 20) {
    return res.status(400).json({ error: 'Kho Note riêng đã đạt tối đa 20 note.' });
  }

  const item = {
    id: crypto.randomBytes(6).toString('hex'),
    text,
    theme: String(req.body?.theme || 'random'),
    themeName: String(req.body?.themeName || req.body?.theme || 'Random'),
    snow: Boolean(req.body?.snow),
    created_at: Date.now()
  };

  if (UPSTREAM_API_BASE) {
    await callUpstream(`/api/accounts/${encodeURIComponent(key)}/notes`, {
      method: 'POST',
      body: JSON.stringify(item)
    });
  }

  acc.notes.unshift(item);
  acc.notes = acc.notes.slice(0, 20);
  writeStore(store);
  res.status(201).json({ ok: true, note: item, notes: acc.notes });
});

app.delete('/api/accounts/:username/notes/:noteId', async (req, res) => {
  const key = normalizeUser(req.params.username);
  if (!authorizeAccount(req, res, key)) return;
  const noteId = String(req.params.noteId || '');

  const store = readStore();
  const acc = ensureAccount(store, key);
  acc.notes = acc.notes.filter((n) => n.id !== noteId);
  writeStore(store);

  if (UPSTREAM_API_BASE) {
    await callUpstream(`/api/accounts/${encodeURIComponent(key)}/notes/${encodeURIComponent(noteId)}`, {
      method: 'DELETE'
    });
  }

  res.json({ ok: true, notes: acc.notes });
});

// Bonus Apps
app.get('/api/accounts/:username/bonus-apps', (req, res) => {
  const key = normalizeUser(req.params.username);
  if (!authorizeAccount(req, res, key)) return;
  const store = readStore();
  const acc = ensureAccount(store, key);
  writeStore(store);
  res.json({ apps: acc.bonusApps });
});

app.put('/api/accounts/:username/bonus-apps/:app', (req, res) => {
  const key = normalizeUser(req.params.username);
  if (!authorizeAccount(req, res, key)) return;
  const appKey = String(req.params.app || '').toLowerCase();
  if (!BONUS_APP_KEYS.includes(appKey)) {
    return res.status(400).json({ error: 'App không hợp lệ.' });
  }
  const enabled = Boolean(req.body?.enabled);
  const store = readStore();
  const acc = ensureAccount(store, key);
  acc.bonusApps[appKey] = { enabled };
  writeStore(store);
  res.json({ ok: true, app: appKey, enabled, apps: acc.bonusApps });
});

// Admin endpoints
app.use('/api/admin', (req, res, next) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' });
  next();
});

app.get('/api/admin/me', (req, res) => {
  const store = readStore();
  res.json({
    mode: UPSTREAM_API_BASE ? 'upstream+local' : 'local',
    total_pins: Object.keys(store.pins).length,
    total_pending: Object.keys(store.pending).length,
    total_orders: Object.keys(store.orders).length
  });
});

app.get('/api/admin/pending', (req, res) => {
  const store = readStore();
  res.json(store.pending);
});

app.post('/api/admin/pending/:sessionId/approve', (req, res) => {
  const sessionId = String(req.params.sessionId || '');
  const store = readStore();
  const sess = store.pending[sessionId];
  if (!sess) return res.status(404).json({ error: 'Không tìm thấy phiên.' });
  const pin = store.pins[sess.username] || String(Math.floor(1000 + Math.random() * 9000));
  const orderCode = `ORD-${crypto.randomInt(100000, 999999)}`;
  store.pins[sess.username] = pin;
  sess.status = 'approved';
  sess.order_code = orderCode;
  sess.pin = pin;
  store.orders[orderCode] = { order_code: orderCode, username: sess.username, plan_id: sess.plan_id, pin, created_at: Date.now() };
  ensureAccount(store, sess.username);
  writeStore(store);
  res.json({ ok: true, order_code: orderCode, pin });
});

app.post('/api/trials', (req, res) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' });
  const key = normalizeUser(req.body?.username);
  if (!key) return res.status(400).json({ error: 'Thiếu username.' });
  const store = readStore();
  const pin = store.pins[key] || String(Math.floor(1000 + Math.random() * 9000));
  store.pins[key] = pin;
  ensureAccount(store, key);
  writeStore(store);
  res.json({ ok: true, username: key, pin });
});

app.post('/api/orders', (req, res) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'Unauthorized' });
  const key = normalizeUser(req.body?.username);
  if (!key) return res.status(400).json({ error: 'Thiếu username.' });
  const store = readStore();
  const pin = store.pins[key] || String(Math.floor(1000 + Math.random() * 9000));
  store.pins[key] = pin;
  const orderCode = `ORD-${crypto.randomInt(100000, 999999)}`;
  store.orders[orderCode] = { order_code: orderCode, username: key, plan_id: req.body?.plan_id || '1y', pin, created_at: Date.now() };
  ensureAccount(store, key);
  writeStore(store);
  res.json({ ok: true, order_code: orderCode, username: key, pin });
});

app.get('/api/admin/pins', (req, res) => {
  const store = readStore();
  res.json(store.pins);
});

app.post('/api/admin/pins', (req, res) => {
  const key = normalizeUser(req.body?.username);
  const pin = String(req.body?.pin || '').trim();
  if (!key || !pin) return res.status(400).json({ error: 'Thiếu username hoặc PIN.' });
  const store = readStore();
  store.pins[key] = pin;
  ensureAccount(store, key);
  writeStore(store);
  res.json({ ok: true, username: key, pin });
});

app.delete('/api/admin/pins/:username', (req, res) => {
  const key = normalizeUser(req.params.username);
  const store = readStore();
  delete store.pins[key];
  writeStore(store);
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
