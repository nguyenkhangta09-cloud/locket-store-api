const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

const API_BASE = 'https://caidat.xyz/api/v1';
const API_KEY = process.env.LOCKET_API_KEY || '';

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

async function callShopApi(endpoint, options = {}) {
  if (!API_KEY) {
    return { status: 500, data: { error: 'Chưa cấu hình biến môi trường LOCKET_API_KEY' } };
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

// Tra cứu & tài khoản
app.get('/api/lookup', async (req, res) => {
  const input = encodeURIComponent(req.query.input || '');
  const r = await callShopApi(`/lookup?input=${input}`);
  res.status(r.status).json(r.data);
});

app.get('/api/accounts/:u', async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}`);
  res.status(r.status).json(r.data);
});

// DNS
app.get('/api/accounts/:u/dns', async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}/dns?include_mobileconfig=1`);
  res.status(r.status).json(r.data);
});

app.post('/api/accounts/:u/dns/rotate', async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}/dns/rotate`, { method: 'POST' });
  res.status(r.status).json(r.data);
});

// Dùng thử & Mua gói
app.post('/api/trials', async (req, res) => {
  const r = await callShopApi('/trials', {
    method: 'POST',
    body: { username: req.body.username }
  });
  res.status(r.status).json(r.data);
});

app.post('/api/orders', async (req, res) => {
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

// Ghi chú ghim & Ghi chú riêng
app.post('/api/accounts/:u/pinned-note', async (req, res) => {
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

app.get('/api/accounts/:u/notes', async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}/notes`);
  res.status(r.status).json(r.data);
});

app.post('/api/accounts/:u/notes', async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}/notes`, {
    method: 'POST',
    body: req.body
  });
  res.status(r.status).json(r.data);
});

// 5 App tặng kèm
app.get('/api/accounts/:u/bonus-apps', async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}/bonus-apps`);
  res.status(r.status).json(r.data);
});

app.put('/api/accounts/:u/bonus-apps/:app', async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const appName = encodeURIComponent(req.params.app);
  const r = await callShopApi(`/accounts/${u}/bonus-apps/${appName}`, {
    method: 'PUT',
    body: { enabled: Boolean(req.body.enabled) }
  });
  res.status(r.status).json(r.data);
});

// Cá nhân hóa, AI Key & Chẩn đoán lỗi
app.put('/api/accounts/:u/preferences', async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}/preferences`, {
    method: 'PUT',
    body: req.body
  });
  res.status(r.status).json(r.data);
});

app.get('/api/accounts/:u/preferences/preview', async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}/preferences/preview`);
  res.status(r.status).json(r.data);
});

app.post('/api/accounts/:u/ai-key', async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}/ai-key`, {
    method: 'POST',
    body: req.body
  });
  res.status(r.status).json(r.data);
});

app.get('/api/accounts/:u/diagnose', async (req, res) => {
  const u = encodeURIComponent(req.params.u);
  const r = await callShopApi(`/accounts/${u}/diagnose`);
  res.status(r.status).json(r.data);
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
