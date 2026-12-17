const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;

const API_BASE = 'https://caidat.xyz/api/v1';
const API_KEY = process.env.LOCKET_API_KEY || '';
const ADMIN_PASS = process.env.ADMIN_PASS || '123456'; // Nhớ đổi trong Render Environment Variables

const PINS_FILE = path.join(__dirname, 'pins.json');

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Đọc / lưu danh sách mã PIN của từng username
function loadPins() {
  try {
    if (!fs.existsSync(PINS_FILE)) return {};
    return JSON.parse(fs.readFileSync(PINS_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function savePins(pins) {
  fs.writeFileSync(PINS_FILE, JSON.stringify(pins, null, 2), 'utf8');
}

function normalizeUser(u) {
  return String(u || '')
    .trim()
    .replace(/^@/, '')
    .replace(/^https?:\/\/locket\.cam\//i, '')
    .split(/[/?#]/)[0]
    .toLowerCase();
}

function isAdmin(req) {
  const pass = req.headers['x-admin-pass'] || '';
  return Boolean(ADMIN_PASS) && pass === ADMIN_PASS;
}

function requireAdmin(req, res, next) {
  if (!isAdmin(req)) {
    return res.status(401).json({ error: 'Sai hoặc thiếu mật khẩu Admin' });
  }
  next();
}

function requirePinOrAdmin(req, res, next) {
  if (isAdmin(req)) return next();

  const u = normalizeUser(req.params.u || req.query.input || req.body?.username);
  const pin = String(req.headers['x-user-pin'] || req.query.pin || '').trim();
  const pins = loadPins();

  if (!u || !pins[u]) {
    return res.status(403).json({
      error: 'Tài khoản này chưa được cấp mã PIN. Vui lòng nhắn Zalo cho shop để nhận mã PIN!'
    });
  }

  if (pins[u] !== pin) {
    return res.status(403).json({ error: 'Mã PIN không đúng!' });
  }

  next();
}

async function callShopApi(endpoint, options = {}) {
  if (!API_KEY) {
    return { status: 500, data: { error: 'Chưa cấu hình LOCKET_API_KEY' } };
  }

  const headers = {
    'Authorization': `Bearer ${API_KEY}`,
    ...(options.headers || {})
  };

  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${API_BASE}${endpoint}`, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined
  });

  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }

  return { status: res.status, data };
}

// ===== ADMIN API (Bảo vệ bằng ADMIN_PASS) =====
app.get('/api/admin/me', requireAdmin, async (req, res) => {
  const r = await callShopApi('/me');
  res.status(r.status).json(r.data);
});

app.get('/api/admin/pins', requireAdmin, (req, res) => {
  res.json(loadPins());
});

app.post('/api/admin/pins', requireAdmin, (req, res) => {
  const u = normalizeUser(req.body.username);
  const pin = String(req.body.pin || '').trim();
  if (!u || !pin) {
    return res.status(400).json({ error: 'Cần nhập đủ username và mã PIN' });
  }
  const pins = loadPins();
  pins[u] = pin;
  savePins(pins);
  res.json({ ok: true, username: u, pin });
});

app.delete('/api/admin/pins/:u', requireAdmin, (req, res) => {
  const u = normalizeUser(req.params.u);
  const pins = loadPins();
  delete pins[u];
  savePins(pins);
  res.json({ ok: true, deleted: u });
});

// Dùng thử & Mua gói -> KHÓA BẰNG ADMIN để không bị bấm trừ tiền ví
app.post('/api/trials', requireAdmin, async (req, res) => {
  const r = await callShopApi('/trials', {
    method: 'POST',
    body: { username: req.body.username }
  });
  res.status(r.status).json(r.data);
});

app.post('/api/orders', requireAdmin, async (req, res) => {
  const idemKey = `ord-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const r = await callShopApi('/orders', {
    method: 'POST',
    headers: { 'Idempotency-Key': idemKey },
    body: {
      username: req.body.username,
      plan_id: req.body.plan_id
    }
  });
  res.status(r.status).json(r.data);
});

// ===== KHÁCH HÀNG (Phải có PIN hoặc là Admin) =====
app.get('/api/lookup', requirePinOrAdmin, async (req, res) => {
  const input = encodeURIComponent(req.query.input || '');
  const r = await callShopApi(`/lookup?input=${input}`);
  res.status(r.status).json(r.data);
});

app.get('/api/accounts/:u/dns', requirePinOrAdmin, async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}/dns?include_mobileconfig=1`);
  res.status(r.status).json(r.data);
});

app.post('/api/accounts/:u/dns/rotate', requirePinOrAdmin, async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}/dns/rotate`, { method: 'POST' });
  res.status(r.status).json(r.data);
});

app.post('/api/accounts/:u/pinned-note', requirePinOrAdmin, async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}/pinned-note`, {
    method: 'POST',
    body: {
      text: req.body.text,
      theme: req.body.theme || 'random',
      snow: Boolean(req.body.snow)
    }
  });
  res.status(r.status).json(r.data);
});

app.post('/api/accounts/:u/notes', requirePinOrAdmin, async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}/notes`, {
    method: 'POST',
    body: req.body
  });
  res.status(r.status).json(r.data);
});

app.get('/api/accounts/:u/bonus-apps', requirePinOrAdmin, async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}/bonus-apps`);
  res.status(r.status).json(r.data);
});

app.put('/api/accounts/:u/bonus-apps/:app', requirePinOrAdmin, async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const appName = encodeURIComponent(req.params.app);
  const r = await callShopApi(`/accounts/${u}/bonus-apps/${appName}`, {
    method: 'PUT',
    body: { enabled: Boolean(req.body.enabled) }
  });
  res.status(r.status).json(r.data);
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
