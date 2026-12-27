import { json, config, validSession, originIsSame } from './_auth.js';

function maskEmail(email) {
  const [username, domain] = String(email || '').split('@');
  if (!username || !domain) return '';
  return username.charAt(0) + '•••@' + domain;
}

async function ensureTable(DB) {
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS customer_feedback (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      feedback TEXT NOT NULL,
      created_at TEXT NOT NULL,
      approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0,1))
    )
  `).run();
  await DB.prepare('CREATE INDEX IF NOT EXISTS idx_customer_feedback_rating_date ON customer_feedback(rating DESC, created_at DESC)').run();
}

export async function onRequestGet({ request, env }) {
  if (!env.DB) return json({ error: 'Feedback storage is not configured.' }, 503);
  try {
    await ensureTable(env.DB);
    const cfg = config(env);
    const isAdmin = !!cfg && await validSession(request, cfg.secret);
    const rows = await env.DB.prepare(
      isAdmin
        ? 'SELECT id,email,rating,feedback,created_at,approved FROM customer_feedback ORDER BY created_at DESC LIMIT 300'
        : 'SELECT id,email,rating,feedback,created_at,approved FROM customer_feedback WHERE approved=1 ORDER BY rating DESC, created_at DESC LIMIT 40'
    ).all();
    const feedback = rows.results || [];
    // Always include the masked address for the public card renderer. Admins additionally
    // receive the full email address for support follow-up in the Admin panel.
    return json({ feedback: isAdmin
      ? feedback.map(({ id, email, rating, feedback, created_at, approved }) => ({ id, email, emailMasked: maskEmail(email), rating, feedback, created_at, approved: Number(approved) === 1 }))
      : feedback.map(({ email, rating, feedback, created_at }) => ({ emailMasked: maskEmail(email), rating, feedback, created_at })) });
  } catch {
    return json({ error: 'Could not load customer feedback.' }, 503);
  }
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ error: 'Feedback storage is not configured.' }, 503);
  if (!originIsSame(request)) return json({ error: 'Request origin rejected.' }, 403);
  const length = Number(request.headers.get('Content-Length') || 0);
  if (length > 6000) return json({ error: 'Feedback is too long.' }, 413);
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 6000) return json({ error: 'Feedback is too long.' }, 413);
    body = JSON.parse(raw);
  } catch { return json({ error: 'Please check your feedback details.' }, 400); }
  // Honeypot field: bots that fill hidden fields are silently rejected.
  if (typeof body.website === 'string' && body.website.trim()) return json({ submitted: true });
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const feedback = typeof body.feedback === 'string' ? body.feedback.trim() : '';
  const rating = Number(body.rating);
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: 'Please enter a valid email address.' }, 400);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return json({ error: 'Please choose a star rating from 1 to 5.' }, 400);
  if (feedback.length < 8 || feedback.length > 1200) return json({ error: 'Please write between 8 and 1,200 characters.' }, 400);
  try {
    await ensureTable(env.DB);
    const recent = await env.DB.prepare(
      "SELECT id FROM customer_feedback WHERE email=? AND created_at >= ? LIMIT 1"
    ).bind(email, new Date(Date.now() - 60 * 60 * 1000).toISOString()).first();
    if (recent) return json({ error: 'You have already shared feedback recently. Please try again later.' }, 429);
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    await env.DB.prepare(
      'INSERT INTO customer_feedback (id,email,rating,feedback,created_at) VALUES (?,?,?,?,?)'
    ).bind(id, email, rating, feedback, createdAt).run();
    return json({ submitted: true, message: 'Thank you! Your feedback has been received and will appear after our team reviews it.' }, 201);
  } catch {
    return json({ error: 'Your feedback could not be saved. Please try again.' }, 503);
  }
}

export async function onRequestPatch({ request, env }) {
  const cfg = config(env);
  if (!cfg || !env.DB) return json({ error: 'Feedback management is not configured.' }, 503);
  if (!originIsSame(request)) return json({ error: 'Request origin rejected.' }, 403);
  if (!await validSession(request, cfg.secret)) return json({ error: 'Authentication required.' }, 401);
  const url = new URL(request.url);
  const id = url.searchParams.get('id') || '';
  const approved = url.searchParams.get('approved');
  if (!/^[0-9a-f-]{36}$/i.test(id) || !['0', '1'].includes(approved)) return json({ error: 'Choose a valid feedback entry and publication status.' }, 400);
  try {
    await ensureTable(env.DB);
    const result = await env.DB.prepare('UPDATE customer_feedback SET approved=? WHERE id=?').bind(Number(approved), id).run();
    if (!(result.meta?.changes > 0)) return json({ error: 'This feedback entry was not found.' }, 404);
    return json({ updated: true, approved: approved === '1' });
  } catch {
    return json({ error: 'Could not update this feedback entry.' }, 503);
  }
}

export async function onRequestDelete({ request, env }) {
  const cfg = config(env);
  if (!cfg || !env.DB) return json({ error: 'Feedback management is not configured.' }, 503);
  if (!originIsSame(request)) return json({ error: 'Request origin rejected.' }, 403);
  if (!await validSession(request, cfg.secret)) return json({ error: 'Authentication required.' }, 401);
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'Choose a valid feedback entry.' }, 400);
  try {
    await ensureTable(env.DB);
    const result = await env.DB.prepare('DELETE FROM customer_feedback WHERE id=?').bind(id).run();
    if (!(result.meta?.changes > 0)) return json({ error: 'This feedback entry was not found.' }, 404);
    return json({ deleted: true });
  } catch {
    return json({ error: 'Could not delete this feedback entry.' }, 503);
  }
}
