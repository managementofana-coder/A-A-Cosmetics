import { json, originIsSame } from './_auth.js';

const digits = value => String(value || '').replace(/\D/g, '');

export async function onRequestPost({ request, env }) {
  if (!originIsSame(request)) return json({ error: 'Request origin rejected.' }, 403);
  if (!env.DB) return json({ error: 'Order storage is not configured.' }, 503);
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 4096) return json({ error: 'Invalid request.' }, 400);
    body = JSON.parse(raw);
  } catch { return json({ error: 'Invalid request.' }, 400); }

  const id = typeof body?.orderId === 'string' ? body.orderId.trim().slice(0, 40) : '';
  const phone = digits(body?.phone);
  if (!/^AA-[A-F0-9]{12}$/i.test(id) || phone.length < 9 || phone.length > 12) {
    return json({ error: 'Enter the order reference and the phone number used at checkout.' }, 400);
  }

  const order = await env.DB.prepare('SELECT id, phone, status FROM orders WHERE id = ?').bind(id).first();
  if (!order || digits(order.phone) !== phone) {
    return json({ error: 'We could not find an order matching those details. Check the order reference and checkout phone number.' }, 404);
  }
  if (order.status !== 'pending') {
    return json({ error: order.status === 'cancelled' ? 'This order has already been cancelled.' : 'This order can no longer be cancelled online because it is no longer pending. Please contact our team.' }, 409);
  }

  // The database cancellation trigger restores reserved stock for eligible order items.
  const result = await env.DB.prepare(
    "UPDATE orders SET status = 'cancelled' WHERE id = ? AND phone = ? AND status = 'pending'"
  ).bind(id, order.phone).run();

  if (!result.meta?.changes) {
    const latest = await env.DB.prepare('SELECT status FROM orders WHERE id = ?').bind(id).first();
    return json({ error: latest?.status === 'cancelled' ? 'This order has already been cancelled.' : 'The order status changed. Please refresh and try again.' }, 409);
  }
  return json({ cancelled: true, orderId: id, status: 'cancelled', message: 'Your order has been cancelled successfully.' });
}
