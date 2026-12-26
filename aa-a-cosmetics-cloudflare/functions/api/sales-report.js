import { json, config, validSession } from './_auth.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const n = value => Number(value || 0);

export async function onRequestGet({ request, env }) {
  const cfg = config(env);
  if (!cfg || !env.DB) return json({ error: 'Report storage is not configured.' }, 503);
  if (!await validSession(request, cfg.secret)) return json({ error: 'Authentication required.' }, 401);

  const url = new URL(request.url);
  const start = url.searchParams.get('start') || '';
  const end = url.searchParams.get('end') || '';
  if ((start && !DAY.test(start)) || (end && !DAY.test(end)) ||
      (start && end && start > end)) {
    return json({ error: 'Choose a valid date range.' }, 400);
  }
  const clauses = [];
  const params = [];
  if (start) { clauses.push('created_at >= ?'); params.push(start + 'T00:00:00.000Z'); }
  if (end) { clauses.push('created_at <= ?'); params.push(end + 'T23:59:59.999Z'); }
  const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';

  const ordersResult = await env.DB.prepare(`
    SELECT id, created_at, status, subtotal, discount, delivery_fee, total
    FROM orders ${where} ORDER BY created_at ASC
  `).bind(...params).all();
  const orders = ordersResult.results || [];
  const ids = orders.map(o => o.id);
  if (!ids.length) return json({
    period: { start: start || null, end: end || null },
    summary: { orderCount: 0, deliveredOrders: 0, pendingOrders: 0, dispatchedOrders: 0, processingOrders: 0, cancelledOrders: 0, grossProductSales: 0, allocatedDiscounts: 0, refunds: 0, netProductSales: 0, deliveryFees: 0, deliveredOrderValue: 0, outstandingCommitment: 0, cogs: 0, damageLoss: 0, grossProfit: 0 },
    products: [], statuses: []
  });

  const placeholders = ids.map(() => '?').join(',');
  const [itemsResult, adjustmentsResult] = await Promise.all([
    env.DB.prepare(`
      SELECT oi.order_id, oi.product_id, oi.name, oi.brand, oi.variant, oi.qty,
             oi.unit_price, oi.unit_cost, oi.unit_cost_known, oi.unit_refund_price,
             o.status
      FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE oi.order_id IN (${placeholders})
    `).bind(...ids).all(),
    env.DB.prepare(`
      SELECT order_id, product_id, variant, kind, qty, refund_amount, cost_loss
      FROM order_item_adjustments
      WHERE order_id IN (${placeholders})
    `).bind(...ids).all()
  ]);

  const adjustmentMap = new Map();
  for (const a of adjustmentsResult.results || []) {
    const key = [a.order_id, a.product_id, a.variant].join('|');
    const list = adjustmentMap.get(key) || [];
    list.push(a);
    adjustmentMap.set(key, list);
  }
  const products = new Map();
  const statusMap = new Map();
  for (const order of orders) {
    const s = statusMap.get(order.status) || { status: order.status, orders: 0, orderValue: 0 };
    s.orders += 1; s.orderValue += n(order.total); statusMap.set(order.status, s);
  }

  const summary = {
    orderCount: orders.length,
    deliveredOrders: 0, pendingOrders: 0, dispatchedOrders: 0, processingOrders: 0, cancelledOrders: 0,
    grossProductSales: 0, allocatedDiscounts: 0, refunds: 0, netProductSales: 0,
    deliveryFees: 0, deliveredOrderValue: 0, outstandingCommitment: 0,
    cogs: 0, damageLoss: 0, grossProfit: 0, unknownCostUnits: 0
  };
  for (const order of orders) {
    if (order.status === 'delivered') {
      summary.deliveredOrders += 1;
      summary.deliveredOrderValue += n(order.total);
      summary.deliveryFees += n(order.delivery_fee);
    } else if (order.status === 'pending') {
      summary.pendingOrders += 1; summary.outstandingCommitment += n(order.total);
    } else if (order.status === 'dispatched') {
      summary.dispatchedOrders += 1; summary.outstandingCommitment += n(order.total);
    } else if (order.status === 'processing') {
      summary.processingOrders += 1; summary.outstandingCommitment += n(order.total);
    } else if (order.status === 'cancelled') summary.cancelledOrders += 1;
  }

  for (const item of itemsResult.results || []) {
    if (item.status !== 'delivered') continue;
    const key = [item.order_id, item.product_id, item.variant].join('|');
    const adjustments = adjustmentMap.get(key) || [];
    const returned = adjustments.filter(a => a.kind === 'return');
    const damaged = adjustments.filter(a => a.kind === 'damage');
    const returnedQty = returned.reduce((sum, a) => sum + n(a.qty), 0);
    const damagedQty = damaged.reduce((sum, a) => sum + n(a.qty), 0);
    const gross = n(item.unit_price) * n(item.qty);
    const discount = Math.max(0, (n(item.unit_price) - n(item.unit_refund_price)) * n(item.qty));
    const refunds = adjustments.reduce((sum, a) => sum + n(a.refund_amount), 0);
    const cogs = item.unit_cost_known ? n(item.unit_cost) * Math.max(0, n(item.qty) - returnedQty - damagedQty) : 0;
    const damageLoss = damaged.reduce((sum, a) => sum + n(a.cost_loss), 0);
    const row = products.get(item.product_id) || {
      productId: item.product_id, name: item.name, brand: item.brand,
      qtySold: 0, returnedQty: 0, damagedQty: 0, sellableQty: 0,
      grossProductSales: 0, allocatedDiscounts: 0, refunds: 0,
      netProductSales: 0, cogs: 0, damageLoss: 0, grossProfit: 0,
      unknownCostUnits: 0
    };
    row.qtySold += n(item.qty); row.returnedQty += returnedQty; row.damagedQty += damagedQty;
    row.sellableQty += Math.max(0, n(item.qty) - returnedQty - damagedQty);
    row.grossProductSales += gross; row.allocatedDiscounts += discount; row.refunds += refunds;
    row.netProductSales += gross - discount - refunds; row.cogs += cogs; row.damageLoss += damageLoss;
    row.grossProfit += gross - discount - refunds - cogs - damageLoss;
    if (!item.unit_cost_known) row.unknownCostUnits += Math.max(0, n(item.qty) - returnedQty - damagedQty);
    products.set(item.product_id, row);
  }

  const productRows = [...products.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const row of productRows) {
    summary.grossProductSales += row.grossProductSales;
    summary.allocatedDiscounts += row.allocatedDiscounts;
    summary.refunds += row.refunds;
    summary.netProductSales += row.netProductSales;
    summary.cogs += row.cogs;
    summary.damageLoss += row.damageLoss;
    summary.grossProfit += row.grossProfit;
    summary.unknownCostUnits += row.unknownCostUnits;
  }
  return json({
    period: { start: start || null, end: end || null },
    summary, products: productRows,
    statuses: [...statusMap.values()].sort((a, b) => a.status.localeCompare(b.status))
  });
}
