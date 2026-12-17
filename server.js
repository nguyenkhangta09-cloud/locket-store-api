const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;

const API_BASE = 'https://caidat.xyz/api/v1';
const API_KEY = process.env.LOCKET_API_KEY || '';
const ADMIN_PASS = process.env.ADMIN_PASS || '123456';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';
const GUIDE_VIDEO_URL = process.env.GUIDE_VIDEO_URL || '';

const BANK_ID = process.env.BANK_ID || 'MB';
const BANK_ACCOUNT = process.env.BANK_ACCOUNT || '0000000000';
const BANK_OWNER = process.env.BANK_OWNER || 'LOCKET STORE';

const PLANS = {
  '1y': { id: '1y', name: 'Locket Gold 1 Năm', price: 39000 },
  'vv': { id: 'vv', name: 'Locket Gold Vĩnh Viễn', price: 79000 }
};

const PINS_FILE = path.join(__dirname, 'pins.json');
const PENDING_FILE = path.join(__dirname, 'pending_checkouts.json');
const COMPLETED_FILE = path.join(__dirname, 'completed_orders.json');

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function loadJson(filePath, fallback = {}) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function saveJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function normalizeUser(u) {
  return String(u || '')
    .trim()
    .replace(/^@/, '')
    .replace(/^https?:\/\/locket\.cam\//i, '')
    .split(/[/?#]/)[0]
    .toLowerCase();
}

function genPin() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function genOrderCode() {
  return 'LG' + Math.floor(100000 + Math.random() * 900000);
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
  const pins = loadJson(PINS_FILE, {});

  if (!u || !pins[u]) {
    return res.status(403).json({
      error: 'Tài khoản này chưa có mã PIN. Vui lòng liên hệ Admin để nhận hỗ trợ.'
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

// Cấu hình công khai cho client (link video hướng dẫn)
app.get('/api/config', (req, res) => {
  res.json({ guide_video_url: GUIDE_VIDEO_URL });
});

async function finalizePaidCheckout(checkout) {
  const orderCode = genOrderCode();
  const idemKey = `ord-${orderCode}`;

  const orderRes = await callShopApi('/orders', {
    method: 'POST',
    headers: { 'Idempotency-Key': idemKey },
    body: { username: checkout.rawUsername, plan_id: checkout.plan_id }
  });

  if (orderRes.status < 200 || orderRes.status >= 300) {
    return { ok: false, status: orderRes.status, errorData: orderRes.data };
  }

  const pins = loadJson(PINS_FILE, {});
  const pin = pins[checkout.username] || genPin();
  pins[checkout.username] = pin;
  saveJson(PINS_FILE, pins);

  const dnsRes = await callShopApi(`/accounts/${encodeURIComponent(checkout.username)}/dns?include_mobileconfig=1`);

  const completedRecord = {
    order_code: orderCode,
    username: checkout.username,
    plan_id: checkout.plan_id,
    plan_name: checkout.plan_name,
    amount: checkout.amount,
    pin,
    dns: dnsRes.data,
    guide_video_url: GUIDE_VIDEO_URL,
    completed_at: new Date().toISOString()
  };

  const completed = loadJson(COMPLETED_FILE, {});
  completed[checkout.session_id] = completedRecord;
  completed[orderCode] = completedRecord;
  saveJson(COMPLETED_FILE, completed);

  const pending = loadJson(PENDING_FILE, {});
  delete pending[checkout.session_id];
  saveJson(PENDING_FILE, pending);

  return { ok: true, record: completedRecord };
}

// 1. Tạo QR thanh toán (chưa sinh mã đơn)
app.post('/api/checkout/qr', (req, res) => {
  const rawUsername = String(req.body.username || '').trim();
  const u = normalizeUser(rawUsername);
  const plan = PLANS[req.body.plan_id];

  if (!u) return res.status(400).json({ error: 'Vui lòng nhập @username hoặc link Locket hợp lệ' });
  if (!plan) return res.status(400).json({ error: 'Gói cước không hợp lệ' });

  const sessionId = 'CHK' + Date.now().toString().slice(-7) + Math.floor(10 + Math.random() * 89);
  const memo = `LCK ${u} ${plan.id}`.slice(0, 40);
  const qrUrl =
    `https://img.vietqr.io/image/${encodeURIComponent(BANK_ID)}-${encodeURIComponent(BANK_ACCOUNT)}-compact2.png` +
    `?amount=${plan.price}&addInfo=${encodeURIComponent(memo)}&accountName=${encodeURIComponent(BANK_OWNER)}`;

  const pending = loadJson(PENDING_FILE, {});
  pending[sessionId] = {
    session_id: sessionId,
    rawUsername,
    username: u,
    plan_id: plan.id,
    plan_name: plan.name,
    amount: plan.price,
    memo,
    received: false,
    created_at: new Date().toISOString()
  };
  saveJson(PENDING_FILE, pending);

  res.json({
    ok: true,
    session_id: sessionId,
    username: u,
    plan_id: plan.id,
    plan_name: plan.name,
    amount: plan.price,
    memo,
    bank_id: BANK_ID,
    bank_account: BANK_ACCOUNT,
    bank_owner: BANK_OWNER,
    qr_url: qrUrl
  });
});

// 2. Webhook báo biến động số dư (khớp nội dung LCK <username> <plan> và số tiền)
app.post('/api/payment/webhook', (req, res) => {
  if (WEBHOOK_SECRET) {
    const auth = req.headers['authorization'] || req.headers['x-webhook-secret'] || '';
    if (!String(auth).includes(WEBHOOK_SECRET)) {
      return res.status(401).json({ ok: false, error: 'Unauthorized webhook' });
    }
  }

  const content = String(req.body?.content || req.body?.description || req.body?.transferContent || '').toUpperCase();
  const amount = Number(req.body?.transferAmount || req.body?.amount || 0);

  const pending = loadJson(PENDING_FILE, {});
  const matched = Object.values(pending).find(
    (p) => !p.received && content.includes(p.memo.toUpperCase()) && amount >= Number(p.amount)
  );

  if (!matched) {
    return res.json({ ok: true, matched: false });
  }

  matched.received = true;
  matched.received_at = new Date().toISOString();
  pending[matched.session_id] = matched;
  saveJson(PENDING_FILE, pending);

  res.json({ ok: true, matched: true, session_id: matched.session_id });
});

// 3. Khách bấm "Tôi đã thanh toán" -> chỉ xuất mã đơn khi đã thấy biến động số dư
app.post('/api/checkout/paid', async (req, res) => {
  const sessionId = String(req.body.session_id || '').trim();
  if (!sessionId) return res.status(400).json({ error: 'Thiếu phiên thanh toán' });

  const completed = loadJson(COMPLETED_FILE, {});
  if (completed[sessionId]) {
    return res.json({ paid: true, ...completed[sessionId] });
  }

  const pending = loadJson(PENDING_FILE, {});
  const checkout = pending[sessionId];
  if (!checkout) {
    return res.status(404).json({ error: 'Phiên thanh toán không tồn tại hoặc đã xử lý.' });
  }

  if (!checkout.received) {
    return res.status(202).json({
      paid: false,
      message: 'Hệ thống đang kiểm tra đơn hàng, vui lòng liên hệ Admin để nhận hỗ trợ.'
    });
  }

  const done = await finalizePaidCheckout(checkout);
  if (!done.ok) {
    return res.status(done.status || 500).json({
      paid: true,
      error: 'Đã ghi nhận thanh toán nhưng kích hoạt gói lỗi, vui lòng liên hệ Admin để nhận hỗ trợ.'
    });
  }

  res.json({ paid: true, ...done.record });
});

// 4. Kích hoạt dùng thử trực tiếp theo username (không qua QR thanh toán)
app.post('/api/trial/activate', async (req, res) => {
  const rawUsername = String(req.body.username || '').trim();
  const u = normalizeUser(rawUsername);

  if (!u) {
    return res.status(400).json({ error: 'Vui lòng nhập @username hoặc link Locket hợp lệ' });
  }

  const trialRes = await callShopApi('/trials', {
    method: 'POST',
    body: { username: rawUsername }
  });

  if (trialRes.status < 200 || trialRes.status >= 300) {
    return res.status(trialRes.status).json({
      error: trialRes.data?.error || trialRes.data?.message || 'Không thể kích hoạt dùng thử cho tài khoản này'
    });
  }

  const pins = loadJson(PINS_FILE, {});
  const pin = pins[u] || genPin();
  pins[u] = pin;
  saveJson(PINS_FILE, pins);

  const dnsRes = await callShopApi(`/accounts/${encodeURIComponent(u)}/dns?include_mobileconfig=1`);
  const orderCode = trialRes.data?.code || trialRes.data?.id || ('TRL' + Math.floor(100000 + Math.random() * 900000));

  const record = {
    order_code: orderCode,
    username: u,
    plan_id: 'trial',
    plan_name: 'Dùng thử 24 giờ',
    amount: 0,
    pin,
    dns: dnsRes.data,
    guide_video_url: GUIDE_VIDEO_URL,
    completed_at: new Date().toISOString()
  };

  const completed = loadJson(COMPLETED_FILE, {});
  completed[orderCode] = record;
  saveJson(COMPLETED_FILE, completed);

  res.json({ ok: true, ...record });
});

// ===== ADMIN API =====
app.get('/api/admin/me', requireAdmin, async (req, res) => {
  const r = await callShopApi('/me');
  res.status(r.status).json(r.data);
});

app.get('/api/admin/pending', requireAdmin, (req, res) => {
  res.json(loadJson(PENDING_FILE, {}));
});

// Admin xác nhận đã thấy biến động -> sinh mã đơn, cấp PIN, mở khóa & trả kết quả
app.post('/api/admin/pending/:sessionId/approve', requireAdmin, async (req, res) => {
  const sessionId = String(req.params.sessionId || '').trim();
  const pending = loadJson(PENDING_FILE, {});
  const checkout = pending[sessionId];
  if (!checkout) return res.status(404).json({ error: 'Không tìm thấy yêu cầu chờ duyệt' });

  const done = await finalizePaidCheckout(checkout);
  if (!done.ok) {
    return res.status(done.status || 500).json(done.errorData);
  }

  res.json({ ok: true, ...done.record });
});

app.get('/api/admin/pins', requireAdmin, (req, res) => {
  res.json(loadJson(PINS_FILE, {}));
});

app.post('/api/admin/pins', requireAdmin, (req, res) => {
  const u = normalizeUser(req.body.username);
  const pin = String(req.body.pin || '').trim();
  if (!u || !pin) return res.status(400).json({ error: 'Cần nhập đủ username và mã PIN' });
  const pins = loadJson(PINS_FILE, {});
  pins[u] = pin;
  saveJson(PINS_FILE, pins);
  res.json({ ok: true, username: u, pin });
});

app.delete('/api/admin/pins/:u', requireAdmin, (req, res) => {
  const u = normalizeUser(req.params.u);
  const pins = loadJson(PINS_FILE, {});
  delete pins[u];
  saveJson(PINS_FILE, pins);
  res.json({ ok: true, deleted: u });
});

app.post('/api/trials', requireAdmin, async (req, res) => {
  const u = normalizeUser(req.body.username);
  const r = await callShopApi('/trials', {
    method: 'POST',
    body: { username: req.body.username }
  });
  if (r.status >= 200 && r.status < 300 && u) {
    const pins = loadJson(PINS_FILE, {});
    const pin = pins[u] || genPin();
    pins[u] = pin;
    saveJson(PINS_FILE, pins);
    return res.status(r.status).json({ ...r.data, pin });
  }
  res.status(r.status).json(r.data);
});

app.post('/api/orders', requireAdmin, async (req, res) => {
  const u = normalizeUser(req.body.username);
  const idemKey = `ord-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const r = await callShopApi('/orders', {
    method: 'POST',
    headers: { 'Idempotency-Key': idemKey },
    body: { username: req.body.username, plan_id: req.body.plan_id }
  });
  if (r.status >= 200 && r.status < 300 && u) {
    const pins = loadJson(PINS_FILE, {});
    const pin = pins[u] || genPin();
    pins[u] = pin;
    saveJson(PINS_FILE, pins);
    return res.status(r.status).json({ ...r.data, pin });
  }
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
