import { json, originIsSame } from './_auth.js';

const cleanPhone = value => String(value || '').replace(/\\D/g, '').slice(-12);

export async function onRequestPost({ request, env }) {
  if (!originIsSame(request)) return json({ error: 'Request origin rejected.' }, 403);
  if (!env.DB) return json({ error: 'Order storage is unavailable.' }, 503);
  let body;
  try { const raw = await request.text(); if (raw.length > 8192) return json({ error: 'Invalid request.' }, 400); body = JSON.parse(raw); }
  catch { return json({ error: 'Invalid request.' }, 400); }
  const phone = cleanPhone(body?.phone);
  const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.filter(x => typeof x === 'string' && /^AA-[A-Z0-9]{8,20}$/.test(x)).slice(0, 20))] : [];
  if (phone.length < 9 || !ids.length) return json({ orders: [] });
  const marks = ids.map(() => '?').join(',');
  const result = await env.DB.prepare(`SELECT id, created_at, customer_name, phone, status, total, items_json FROM orders WHERE id IN (${marks}) ORDER BY created_at DESC`).bind(...ids).all();
  const orders = (result.results || []).filter(o => cleanPhone(o.phone) === phone).map(o => ({
    id: o.id, date: o.created_at, status: o.status, total: o.total,
    items: (() => { try { return JSON.parse(o.items_json).map(i => ({ name: i.name, variant: i.variant, qty: i.qty, image: i.image })); } catch { return []; } })()
  }));
  return json({ orders });
}
