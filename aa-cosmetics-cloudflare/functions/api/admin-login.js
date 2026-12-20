import { json, config, originIsSame, cookie, createSession } from './_auth.js';

const WINDOW_SECONDS = 15 * 60;
const MAX_FAILURES = 5;

async function ipFingerprint(request, secret) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown-client';
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`admin-login:${ip}`)));
  return [...digest].map(x => x.toString(16).padStart(2, '0')).join('');
}

export async function onRequestPost({ request, env }) {
  if (!originIsSame(request)) return json({ error: 'Request origin rejected' }, 403);
  const cfg = config(env);
  if (!cfg) return json({ error: 'Admin security is not configured.' }, 503);
  if (!env.DB) return json({ error: 'Login protection database is not configured.' }, 503);

  const fingerprint = await ipFingerprint(request, cfg.secret);
  const now = Math.floor(Date.now() / 1000);
  const record = await env.DB.prepare('SELECT attempts, window_started_at, blocked_until FROM admin_login_attempts WHERE ip_hash = ?').bind(fingerprint).first();
  if (record?.blocked_until && record.blocked_until > now) {
    return json({ error: 'Too many failed login attempts. Please wait before trying again.' }, 429, { 'Retry-After': String(record.blocked_until - now) });
  }

  let body;
  try {
    const raw = await request.text();
    if (raw.length > 4096) return json({ error: 'Invalid request' }, 400);
    body = JSON.parse(raw);
  } catch { return json({ error: 'Invalid request' }, 400); }
  const password = typeof body?.password === 'string' ? body.password.slice(0, 256) : '';
  if (!password) return json({ error: 'Invalid credentials' }, 401);

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(cfg.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const [provided, expected] = await Promise.all([
    crypto.subtle.sign('HMAC', key, encoder.encode(password)),
    crypto.subtle.sign('HMAC', key, encoder.encode(cfg.password)),
  ]);
  const a = new Uint8Array(provided), b = new Uint8Array(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) diff |= a[i] ^ b[i];

  if (diff !== 0) {
    const activeWindow = record && now - record.window_started_at < WINDOW_SECONDS;
    const attempts = activeWindow ? record.attempts + 1 : 1;
    const windowStarted = activeWindow ? record.window_started_at : now;
    const blockedUntil = attempts >= MAX_FAILURES ? now + WINDOW_SECONDS : null;
    await env.DB.prepare(`INSERT INTO admin_login_attempts (ip_hash, attempts, window_started_at, blocked_until)
      VALUES (?, ?, ?, ?) ON CONFLICT(ip_hash) DO UPDATE SET
      attempts = excluded.attempts, window_started_at = excluded.window_started_at, blocked_until = excluded.blocked_until`)
      .bind(fingerprint, attempts, windowStarted, blockedUntil).run();
    return json({ error: 'Invalid credentials' }, 401);
  }

  await env.DB.prepare('DELETE FROM admin_login_attempts WHERE ip_hash = ?').bind(fingerprint).run();
  const token = await createSession(cfg.secret);
  return json({ authenticated: true }, 200, { 'Set-Cookie': cookie(token, 8 * 60 * 60) });
}
