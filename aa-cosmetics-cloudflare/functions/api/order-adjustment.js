import { json, config, validSession, originIsSame } from './_auth.js';

const MAX_BODY = 4096;
const MAX_AMOUNT = 100000000;
const clean = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';

export async function onRequestPost({ request, env }) {
  if (!originIsSame(request)) return json({ error: 'Request origin rejected.' }, 403);
  const cfg = config(env);
  if (!cfg || !env.DB) return json({ error: 'Order storage is not configured.' }, 503);
  if (!await validSession(request, cfg.secret)) return json({ error: 'Authentication required.' }, 401);

  let body;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY) return json({ error: 'Invalid request.' }, 400);
    body = JSON.parse(raw);
  } catch { return json({ error: 'Invalid request.' }, 400); }

  const orderId = clean(body?.orderId, 40);
  const productId = clean(body?.productId, 80);
  const variant = clean(body?.variant, 240);
  const kind = body?.kind;
  const qty = body?.qty;
  const note = clean(body?.note, 500);
  const suppliedCost = body?.costPerUnit;

  if (!orderId || !/^[A-Za-z0-9_-]{1,80}$/.test(productId) ||
      !['return', 'damage'].includes(kind) || !Number.isSafeInteger(qty) || qty < 1 ||
      !note ||
      (suppliedCost !== undefined && (!Number.isSafeInteger(suppliedCost) || suppliedCost < 0 || suppliedCost > MAX_AMOUNT))) {
    return json({ error: 'Please check the selected product, quantity, and supplier cost.' }, 400);
  }

  const order = await env.DB.prepare('SELECT id, status, subtotal, discount, delivered_at FROM orders WHERE id = ?').bind(orderId).first();
  if (!order) return json({ error: 'Order not found.' }, 404);
  if (order.status !== 'delivered') return json({ error: 'Returns and damage can only be recorded for delivered orders.' }, 409);
  const item = await env.DB.prepare(`
    SELECT qty, unit_price, unit_cost, unit_cost_known, unit_refund_price
    FROM order_items WHERE order_id = ? AND product_id = ? AND variant = ?
  `).bind(orderId, productId, variant).first();
  if (!item) return json({ error: 'The selected product was not found in this order.' }, 404);

  const prior = await env.DB.prepare(`
    SELECT COALESCE(SUM(qty), 0) AS adjusted_qty
    FROM order_item_adjustments WHERE order_id = ? AND product_id = ? AND variant = ?
  `).bind(orderId, productId, variant).first();
  const remaining = item.qty - Number(prior?.adjusted_qty || 0);
  if (qty > remaining) return json({ error: `Only ${remaining} unprocessed unit(s) remain for this product.` }, 409);

  const refundUnit = Number(item.unit_refund_price) > 0
    ? Number(item.unit_refund_price)
    : Math.round(Number(item.unit_price) * (Number(order.subtotal) > 0
        ? (Number(order.subtotal) - Number(order.discount)) / Number(order.subtotal) : 1));
  const refundAmount = refundUnit * qty;
  if (!Number.isSafeInteger(refundAmount) || refundAmount > MAX_AMOUNT) return json({ error: 'Refund amount is invalid.' }, 400);

  let unitCost = Number(item.unit_cost || 0);
  // Keep an existing order-item supplier cost authoritative. Older UI clients may still
  // send a cost value when their displayed cost-known flag is stale; ignore that value
  // rather than rejecting the entire return/damage adjustment.
  if (suppliedCost !== undefined && !item.unit_cost_known) unitCost = suppliedCost;
  if (kind === 'damage' && suppliedCost === undefined && !item.unit_cost_known) {
    return json({ error: 'Supplier cost is not recorded for this item. Enter its cost per unit before recording the damage.' }, 400);
  }
  const costLoss = kind === 'damage' ? unitCost * qty : 0;
  if (!Number.isSafeInteger(costLoss) || costLoss > MAX_AMOUNT) return json({ error: 'Damage cost is invalid.' }, 400);

  const id = `ADJ-${crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
  try {
    const statements = [env.DB.prepare(`
      INSERT INTO order_item_adjustments
        (id, order_id, product_id, variant, kind, qty, refund_amount, cost_loss, created_at, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(id, orderId, productId, variant, kind, qty, refundAmount, costLoss, new Date().toISOString(), note)];
    if (suppliedCost !== undefined && !item.unit_cost_known) {
      statements.push(env.DB.prepare(`
        UPDATE order_items SET unit_cost = ?, unit_cost_known = 1
        WHERE order_id = ? AND product_id = ? AND variant = ? AND unit_cost_known = 0
      `).bind(unitCost, orderId, productId, variant));
    }
    await env.DB.batch(statements);
    const saved = await env.DB.prepare(
      'SELECT id, kind, qty, refund_amount, cost_loss, note FROM order_item_adjustments WHERE id = ?'
    ).bind(id).first();
    if (!saved) return json({ error: 'The adjustment was not confirmed in the database. Please refresh and try again.' }, 500);
  } catch (error) {
    const message = String(error?.message || '');
    if (message.includes('ADJUSTMENT_QTY_EXCEEDED')) return json({ error: 'That quantity has already been returned or marked damaged.' }, 409);
    if (message.includes('ORDER_NOT_DELIVERED')) return json({ error: 'Only delivered orders can be adjusted.' }, 409);
    return json({ error: 'The return or damage record could not be saved. Please refresh and try again.' }, 500);
  }

  return json({ saved: true, id, kind, qty, refundAmount, costLoss });
}
