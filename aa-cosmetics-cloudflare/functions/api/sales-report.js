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
  if ((start && !DAY.test(start)) || (end && !DAY.test(end)) || (start && end && start > end)) {
    return json({ error: 'Choose a valid date range.' }, 400);
  }

  // Date inputs are Sri Lanka calendar dates (UTC+05:30), not UTC dates.
  const createdClauses = [], deliveredClauses = [], createdParams = [], deliveredParams = [];
  if (start) {
    const boundary = new Date(`${start}T00:00:00+05:30`).toISOString();
    createdClauses.push('created_at >= ?'); createdParams.push(boundary);
    deliveredClauses.push('COALESCE(delivered_at, created_at) >= ?'); deliveredParams.push(boundary);
  }
  if (end) {
    const boundary = new Date(`${end}T23:59:59.999+05:30`).toISOString();
    createdClauses.push('created_at <= ?'); createdParams.push(boundary);
    deliveredClauses.push('COALESCE(delivered_at, created_at) <= ?'); deliveredParams.push(boundary);
  }
  const createdFilter = createdClauses.join(' AND ');
  const deliveredFilter = deliveredClauses.join(' AND ');
  // Delivered sales are grouped by delivery date; open/cancelled orders by creation date.
  const orderWhere = createdClauses.length
    ? `WHERE ((status = 'delivered' AND ${deliveredFilter}) OR (status <> 'delivered' AND ${createdFilter}))`
    : '';
  const orderParams = [...deliveredParams, ...createdParams];
  const orderResult = await env.DB.prepare(
    `SELECT id,created_at,delivered_at,status,subtotal,discount,delivery_fee,total FROM orders ${orderWhere} ORDER BY COALESCE(delivered_at,created_at) ASC`
  ).bind(...orderParams).all();
  const orders = orderResult.results || [];

  const summary = {
    orderCount: orders.length, deliveredOrders: 0, pendingOrders: 0, dispatchedOrders: 0,
    processingOrders: 0, cancelledOrders: 0, grossProductSales: 0, allocatedDiscounts: 0,
    refunds: 0, netProductSales: 0, deliveryFees: 0, deliveredOrderValue: 0,
    outstandingCommitment: 0, cogs: 0, damageLoss: 0, grossProfit: 0,
    knownCostNetSales: 0, unknownCostUnits: 0
  };
  const statusMap = new Map();
  for (const o of orders) {
    const x = statusMap.get(o.status) || { status: o.status, orders: 0, orderValue: 0 };
    x.orders++; x.orderValue += n(o.total); statusMap.set(o.status, x);
    if (o.status === 'delivered') {
      summary.deliveredOrders++; summary.deliveredOrderValue += n(o.total);
      summary.deliveryFees += n(o.delivery_fee);
    } else if (o.status === 'pending') {
      summary.pendingOrders++; summary.outstandingCommitment += n(o.total);
    } else if (o.status === 'dispatched') {
      summary.dispatchedOrders++; summary.outstandingCommitment += n(o.total);
    } else if (o.status === 'processing') {
      summary.processingOrders++; summary.outstandingCommitment += n(o.total);
    } else if (o.status === 'cancelled') summary.cancelledOrders++;
  }

  const deliveredItemWhere = deliveredClauses.length
    ? 'WHERE ' + deliveredClauses.map(x => x.replace(/COALESCE\(delivered_at, created_at\)/g, 'COALESCE(o.delivered_at, o.created_at)')).join(' AND ')
    : '';
  const [ir, ar, sr] = await Promise.all([
    env.DB.prepare(`SELECT oi.order_id,oi.product_id,oi.name,oi.brand,oi.variant,oi.qty,
      oi.unit_price,oi.unit_cost,oi.unit_cost_known,oi.unit_refund_price,o.status,o.delivered_at
      FROM order_items oi JOIN orders o ON o.id=oi.order_id ${deliveredItemWhere}`).bind(...deliveredParams).all(),
    env.DB.prepare(`SELECT a.id,a.order_id,a.product_id,a.variant,a.kind,a.qty,a.refund_amount,
      a.cost_loss,a.created_at,a.note,oi.name,oi.brand,o.created_at AS order_created_at,o.delivered_at
      FROM order_item_adjustments a
      JOIN orders o ON o.id=a.order_id
      JOIN order_items oi ON oi.order_id=a.order_id AND oi.product_id=a.product_id AND oi.variant=a.variant
      ${deliveredItemWhere}
      ORDER BY a.created_at ASC`).bind(...deliveredParams).all(),
    env.DB.prepare('SELECT id,data_json,stock_qty,is_active,cost_price FROM catalog_products WHERE is_archived = 0 ORDER BY id').all()
  ]);

  const adjustmentRows = ar.results || [];
  const adjustmentMap = new Map();
  for (const a of adjustmentRows) {
    const key = [a.order_id, a.product_id, a.variant].join('|');
    const list = adjustmentMap.get(key) || [];
    list.push(a); adjustmentMap.set(key, list);
  }

  const productMap = new Map();
  for (const i of ir.results || []) {
    if (i.status !== 'delivered') continue;
    const key = [i.order_id, i.product_id, i.variant].join('|');
    const adj = adjustmentMap.get(key) || [];
    const returnedQty = adj.filter(a => a.kind === 'return').reduce((s, a) => s + n(a.qty), 0);
    const damagedQty = adj.filter(a => a.kind === 'damage').reduce((s, a) => s + n(a.qty), 0);
    const gross = n(i.unit_price) * n(i.qty);
    const discount = Math.max(0, (n(i.unit_price) - n(i.unit_refund_price)) * n(i.qty));
    const refunds = adj.reduce((s, a) => s + n(a.refund_amount), 0);
    const cogs = i.unit_cost_known ? n(i.unit_cost) * Math.max(0, n(i.qty) - returnedQty - damagedQty) : 0;
    const damageLoss = adj.filter(a => a.kind === 'damage').reduce((s, a) => s + n(a.cost_loss), 0);
    const row = productMap.get(i.product_id) || {
      productId: i.product_id, name: i.name, brand: i.brand || 'Unbranded',
      qtySold: 0, returnedQty: 0, damagedQty: 0, sellableQty: 0,
      grossProductSales: 0, allocatedDiscounts: 0, refunds: 0, netProductSales: 0,
      cogs: 0, damageLoss: 0, grossProfit: 0, knownCostNetSales: 0, unknownCostUnits: 0
    };
    row.qtySold += n(i.qty); row.returnedQty += returnedQty; row.damagedQty += damagedQty;
    row.sellableQty += Math.max(0, n(i.qty) - returnedQty - damagedQty);
    row.grossProductSales += gross; row.allocatedDiscounts += discount; row.refunds += refunds;
    row.netProductSales += gross - discount - refunds; row.cogs += cogs; row.damageLoss += damageLoss;
    if (i.unit_cost_known) {
      row.knownCostNetSales += gross - discount - refunds;
      row.grossProfit += gross - discount - refunds - cogs - damageLoss;
    }
    if (!i.unit_cost_known) row.unknownCostUnits += Math.max(0, n(i.qty) - returnedQty - damagedQty);
    productMap.set(i.product_id, row);
  }

  const products = [...productMap.values()].sort((a, b) => a.name.localeCompare(b.name));
  const brandMap = new Map();
  for (const p of products) {
    for (const k of ['grossProductSales','allocatedDiscounts','refunds','netProductSales','cogs','damageLoss','grossProfit','knownCostNetSales','unknownCostUnits']) summary[k] += p[k];
    const b = brandMap.get(p.brand) || {
      brand: p.brand, productCount: 0, qtySold: 0, returnedQty: 0, damagedQty: 0,
      sellableQty: 0, grossProductSales: 0, allocatedDiscounts: 0, refunds: 0,
      netProductSales: 0, cogs: 0, damageLoss: 0, grossProfit: 0,
      knownCostNetSales: 0, unknownCostUnits: 0
    };
    b.productCount++; 
    for (const k of ['qtySold','returnedQty','damagedQty','sellableQty','grossProductSales','allocatedDiscounts','refunds','netProductSales','cogs','damageLoss','grossProfit','knownCostNetSales','unknownCostUnits']) b[k] += p[k];
    brandMap.set(p.brand, b);
  }

  const stock = (sr.results || []).map(row => {
    let p = {};
    try { p = JSON.parse(row.data_json || '{}'); } catch {}
    return {
      productId: row.id, name: p.name || row.id, brand: p.brand || 'Unbranded',
      category: p.cat || p.category || '', price: n(p.price), stockQty: n(row.stock_qty),
      costPrice: row.cost_price === null || row.cost_price === undefined ? '' : n(row.cost_price),
      status: row.is_active && n(row.stock_qty) > 0 ? 'In stock' : row.is_active ? 'Out of stock' : 'Inactive'
    };
  });

  const orderRows = orders.map(o => ({
    orderId: o.id, date: o.created_at, deliveredAt: o.delivered_at || null, status: o.status, subtotal: n(o.subtotal),
    discounts: n(o.discount), deliveryFees: n(o.delivery_fee), orderTotal: n(o.total)
  }));
  return json({
    period: { start: start || null, end: end || null },
    summary, products,
    brands: [...brandMap.values()].sort((a, b) => a.brand.localeCompare(b.brand)),
    statuses: [...statusMap.values()].sort((a, b) => a.status.localeCompare(b.status)),
    orders: orderRows,
    adjustments: adjustmentRows.map(a => ({
      id: a.id, orderId: a.order_id, productId: a.product_id, product: a.name,
      brand: a.brand || 'Unbranded', variant: a.variant, kind: a.kind, qty: a.qty,
      reason: a.note || '', refund: n(a.refund_amount), damageCost: n(a.cost_loss),
      date: a.created_at
    })),
    stock
  });
}
