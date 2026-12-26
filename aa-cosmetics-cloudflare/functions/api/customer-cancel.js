import { json, originIsSame } from './_auth.js';
const cleanPhone = value => String(value || '').replace(/\\D/g, '').slice(-12);

export async function onRequestPost({ request, env }) {
  if (!originIsSame(request)) return json({ error: 'Request origin rejected.' }, 403);
  if (!env.DB) return json({ error: 'Order storage is unavailable.' }, 503);
  let body;
  try { const raw = await request.text(); if (raw.length > 2048) return json({ error: 'Invalid request.' }, 400); body = JSON.parse(raw); }
  catch { return json({ error: 'Invalid request.' }, 400); }
  const id = typeof body?.id === 'string' && /^AA-[A-Z0-9]{8,20}$/.test(body.id) ? body.id : '';
  const phone = cleanPhone(body?.phone);
  if (!id || phone.length < 9) return json({ error: 'Please check the order details.' }, 400);
  const result = await env.DB.prepare(`UPDATE orders SET status='cancelled' WHERE id=? AND phone=? AND status='pending'`).bind(id, body.phone.trim()).run();
  if (!result.meta?.changes) {
    const order = await env.DB.prepare('SELECT status FROM orders WHERE id=? AND phone=?').bind(id, body.phone.trim()).first();
    if (!order) return json({ error: 'We could not verify this order. Please check the order reference and phone number.' }, 404);
    return json({ error: order.status === 'dispatched' || order.status === 'delivered' ? 'This order has already been dispatched and can no longer be cancelled.' : 'Only pending orders can be cancelled.' }, 409);
  }
  return json({ cancelled: true, id });
}
