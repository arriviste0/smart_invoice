const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'no-store' }
});

function isValidDeviceId(value) {
  return typeof value === 'string' && /^[a-z]+-[A-Za-z0-9_-]{16,160}$/.test(value);
}

function clean(value, limit) {
  return typeof value === 'string' ? value.replace(/[\x00-\x1f<>]/g, '').slice(0, limit) : '';
}

function authorized(request, env) {
  const token = request.headers.get('authorization') || '';
  return env.ADMIN_TOKEN && token.length === env.ADMIN_TOKEN.length + 7 && token === `Bearer ${env.ADMIN_TOKEN}`;
}

function graceUntil(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString();
}

let roleColumnReady = false;
async function ensureRoleColumn(db) {
  if (roleColumnReady) return;
  try {
    await db.prepare('SELECT role FROM devices LIMIT 1').first();
  } catch (_) {
    try {
      await db.prepare("ALTER TABLE devices ADD COLUMN role TEXT NOT NULL DEFAULT 'user'").run();
    } catch (_) {}
  }
  roleColumnReady = true;
}

async function clientRequest(request, env) {
  let body;
  try { body = await request.json(); } catch (_) { return json({ error: 'Invalid JSON.' }, 400); }
  if (!isValidDeviceId(body.deviceId)) return json({ error: 'Invalid device code.' }, 400);
  await ensureRoleColumn(env.DB);
  const now = new Date().toISOString();
  const deviceId = body.deviceId;
  const platform = clean(body.platform, 40);
  const version = clean(body.appVersion, 30);
  let record = await env.DB.prepare('SELECT device_id, status, role FROM devices WHERE device_id = ?').bind(deviceId).first();
  if (!record) {
    await env.DB.prepare("INSERT INTO devices (device_id, status, role, platform, app_version, first_seen, last_seen) VALUES (?, ?, 'user', ?, ?, ?, ?)")
      .bind(deviceId, 'pending', platform, version, now, now).run();
    record = { device_id: deviceId, status: 'pending', role: 'user' };
  } else {
    await env.DB.prepare('UPDATE devices SET last_seen = ?, platform = ?, app_version = ? WHERE device_id = ?')
      .bind(now, platform, version, deviceId).run();
  }
  const result = { status: record.status, role: record.role === 'developer' ? 'developer' : 'user' };
  if (record.status === 'active') result.offlineUntil = graceUntil(Math.max(1, Math.min(90, Number(env.OFFLINE_GRACE_DAYS || 30))));
  return json(result);
}

async function adminRequest(request, env, path) {
  if (!authorized(request, env)) return json({ error: 'Unauthorized.' }, 401);
  await ensureRoleColumn(env.DB);
  if (request.method === 'GET' && path === '/v1/admin/devices') {
    const { results } = await env.DB.prepare("SELECT device_id AS deviceId, status, COALESCE(role, 'user') AS role, platform, app_version AS appVersion, first_seen AS firstSeen, last_seen AS lastSeen, approved_at AS approvedAt, revoked_at AS revokedAt FROM devices ORDER BY last_seen DESC").all();
    return json({ devices: results || [] });
  }
  const match = path.match(/^\/v1\/admin\/devices\/([A-Za-z0-9_-]+)\/(approve|revoke)$/);
  if (match && request.method === 'POST') {
    const deviceId = decodeURIComponent(match[1]);
    if (!isValidDeviceId(deviceId)) return json({ error: 'Invalid device code.' }, 400);
    const status = match[2] === 'approve' ? 'active' : 'revoked';
    const now = new Date().toISOString();
    const column = status === 'active' ? 'approved_at' : 'revoked_at';
    const changed = await env.DB.prepare(`UPDATE devices SET status = ?, ${column} = ? WHERE device_id = ?`).bind(status, now, deviceId).run();
    if (!changed.meta.changes) return json({ error: 'Device not found.' }, 404);
    return json({ status });
  }
  const roleMatch = path.match(/^\/v1\/admin\/devices\/([A-Za-z0-9_-]+)\/(developer|user)$/);
  if (roleMatch && request.method === 'POST') {
    const deviceId = decodeURIComponent(roleMatch[1]);
    if (!isValidDeviceId(deviceId)) return json({ error: 'Invalid device code.' }, 400);
    const role = roleMatch[2] === 'developer' ? 'developer' : 'user';
    const changed = await env.DB.prepare('UPDATE devices SET role = ? WHERE device_id = ?').bind(role, deviceId).run();
    if (!changed.meta.changes) return json({ error: 'Device not found.' }, 404);
    return json({ role });
  }
  const remove = path.match(/^\/v1\/admin\/devices\/([A-Za-z0-9_-]+)$/);
  if (remove && request.method === 'DELETE') {
    const deviceId = decodeURIComponent(remove[1]);
    if (!isValidDeviceId(deviceId)) return json({ error: 'Invalid device code.' }, 400);
    const changed = await env.DB.prepare('DELETE FROM devices WHERE device_id = ?').bind(deviceId).run();
    if (!changed.meta.changes) return json({ error: 'Device not found.' }, 404);
    return json({ removed: true });
  }
  return json({ error: 'Not found.' }, 404);
}

async function ocrGroqProxy(request, env) {
  if (!env.GROQ_API_KEY) return json({ error: 'GROQ_API_KEY is not configured on the Worker.' }, 503);
  let body;
  try { body = await request.json(); } catch (_) { return json({ error: 'Invalid JSON.' }, 400); }
  if (!isValidDeviceId(body.deviceId)) return json({ error: 'Invalid device code.' }, 400);

  const record = await env.DB.prepare('SELECT status FROM devices WHERE device_id = ?').bind(body.deviceId).first();
  if (!record || record.status !== 'active') return json({ error: 'Device is not approved for API scanning.' }, 403);

  const model = clean(body.model, 120) || env.GROQ_MODEL || 'qwen/qwen3.8-27b';
  if (!Array.isArray(body.messages) || !body.messages.length) return json({ error: 'Missing messages.' }, 400);

  const groqResp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'authorization': `Bearer ${env.GROQ_API_KEY}`
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: body.messages
    })
  });
  const data = await groqResp.json().catch(() => ({}));
  return json(data, groqResp.status);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS', 'access-control-allow-headers': 'authorization, content-type' } });
    const path = new URL(request.url).pathname;
    if (request.method === 'POST' && path === '/v1/activation/request') return clientRequest(request, env);
    if (request.method === 'POST' && path === '/v1/ocr/groq') return ocrGroqProxy(request, env);
    if (path.startsWith('/v1/admin/')) return adminRequest(request, env, path);
    return json({ error: 'Not found.' }, 404);
  }
};
