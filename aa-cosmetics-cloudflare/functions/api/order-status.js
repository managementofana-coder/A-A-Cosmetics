import { json, config, validSession, originIsSame } from './_auth.js';

export async function onRequestPost({ request, env }) {
  if (!originIsSame(request)) return json({ error: 'Request origin rejected.' }, 403);
  const cfg = config(env);
  if (!cfg || !env.DB) return json({ error: 'Order storage is not configured.' }, 503);
  if (!await validSession(request, cfg.secret)) return json({ error: 'Authentication required.' }, 401);
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 4096) return json({ error: 'Invalid request.' }, 400);
    body = JSON.parse(raw);
  } catch { return json({ error: 'Invalid request.' }, 400); }
  const id = typeof body?.id === 'string' ? body.id.slice(0, 40) : '';
  const status = body?.status;
  if (!id || !['pending', 'delivered', 'cancelled'].includes(status)) return json({ error: 'Invalid order update.' }, 400);
  const result = await env.DB.prepare('UPDATE orders SET status = ? WHERE id = ?').bind(status, id).run();
  if (!result.meta?.changes) return json({ error: 'Order not found.' }, 404);
  return json({ updated: true });
}
