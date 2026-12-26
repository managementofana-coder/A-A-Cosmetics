import { json, config, validSession } from './_auth.js';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const n = value => Number(value || 0);
export async function onRequestGet({ request, env }) {
 const cfg=config(env); if(!cfg||!env.DB)return json({error:'Report storage is not configured.'},503);
 if(!await validSession(request,cfg.secret))return json({error:'Authentication required.'},401);
 const url=new URL(request.url),start=url.searchParams.get('start')||'',end=url.searchParams.get('end')||'';
 if((start&&!DAY.test(start))||(end&&!DAY.test(end))||(start&&end&&start>end))return json({error:'Choose a valid date range.'},400);
 const clauses=[],params=[];if(start){clauses.push('created_at >= ?');params.push(start+'T00:00:00.000Z')}if(end){clauses.push('created_at <= ?');params.push(end+'T23:59:59.999Z')}
 const where=clauses.length?'WHERE '+clauses.join(' AND '):'';
 const orderResult=await env.DB.prepare(`SELECT id,created_at,status,subtotal,discount,delivery_fee,total FROM orders ${where} ORDER BY created_at ASC`).bind(...params).all();
 const orders=orderResult.results||[];
 const summary={orderCount:orders.length,deliveredOrders:0,pendingOrders:0,dispatchedOrders:0,processingOrders:0,cancelledOrders:0,grossProductSales:0,allocatedDiscounts:0,refunds:0,netProductSales:0,deliveryFees:0,deliveredOrderValue:0,outstandingCommitment:0,cogs:0,damageLoss:0,grossProfit:0,knownCostNetSales:0,unknownCostUnits:0};
 const statusMap=new Map();for(const o of orders){const x=statusMap.get(o.status)||{status:o.status,orders:0,orderValue:0};x.orders++;x.orderValue+=n(o.total);statusMap.set(o.status,x);
  if(o.status==='delivered'){summary.deliveredOrders++;summary.deliveredOrderValue+=n(o.total);summary.deliveryFees+=n(o.delivery_fee)}
  else if(o.status==='pending'){summary.pendingOrders++;summary.outstandingCommitment+=n(o.total)}
  else if(o.status==='dispatched'){summary.dispatchedOrders++;summary.outstandingCommitment+=n(o.total)}
  else if(o.status==='processing'){summary.processingOrders++;summary.outstandingCommitment+=n(o.total)}
  else if(o.status==='cancelled')summary.cancelledOrders++;
 }
 if(!orders.length)return json({period:{start:start||null,end:end||null},summary,products:[],statuses:[]});
 const itemWhere=clauses.length?'WHERE '+clauses.map(x=>x.replace(/created_at/g,'o.created_at')).join(' AND '):'';
 const [ir,ar]=await Promise.all([
  env.DB.prepare(`SELECT oi.order_id,oi.product_id,oi.name,oi.brand,oi.variant,oi.qty,oi.unit_price,oi.unit_cost,oi.unit_cost_known,oi.unit_refund_price,o.status FROM order_items oi JOIN orders o ON o.id=oi.order_id ${itemWhere}`).bind(...params).all(),
  env.DB.prepare(`SELECT a.order_id,a.product_id,a.variant,a.kind,a.qty,a.refund_amount,a.cost_loss FROM order_item_adjustments a JOIN orders o ON o.id=a.order_id ${itemWhere}`).bind(...params).all()
 ]);
 const am=new Map();for(const a of ar.results||[]){const k=[a.order_id,a.product_id,a.variant].join('|'),v=am.get(k)||[];v.push(a);am.set(k,v)}
 const pm=new Map();for(const i of ir.results||[]){if(i.status!=='delivered')continue;const k=[i.order_id,i.product_id,i.variant].join('|'),adj=am.get(k)||[],ret=adj.filter(a=>a.kind==='return'),dam=adj.filter(a=>a.kind==='damage');
  const rq=ret.reduce((s,a)=>s+n(a.qty),0),dq=dam.reduce((s,a)=>s+n(a.qty),0),gross=n(i.unit_price)*n(i.qty),discount=Math.max(0,(n(i.unit_price)-n(i.unit_refund_price))*n(i.qty)),refund=adj.reduce((s,a)=>s+n(a.refund_amount),0),cogs=i.unit_cost_known?n(i.unit_cost)*Math.max(0,n(i.qty)-rq-dq):0,loss=dam.reduce((s,a)=>s+n(a.cost_loss),0);
  const row=pm.get(i.product_id)||{productId:i.product_id,name:i.name,brand:i.brand,qtySold:0,returnedQty:0,damagedQty:0,sellableQty:0,grossProductSales:0,allocatedDiscounts:0,refunds:0,netProductSales:0,cogs:0,damageLoss:0,grossProfit:0,knownCostNetSales:0,unknownCostUnits:0};
  row.qtySold+=n(i.qty);row.returnedQty+=rq;row.damagedQty+=dq;row.sellableQty+=Math.max(0,n(i.qty)-rq-dq);row.grossProductSales+=gross;row.allocatedDiscounts+=discount;row.refunds+=refund;row.netProductSales+=gross-discount-refund;row.cogs+=cogs;row.damageLoss+=loss;if(i.unit_cost_known){row.knownCostNetSales+=gross-discount-refund;row.grossProfit+=gross-discount-refund-cogs-loss;}if(!i.unit_cost_known)row.unknownCostUnits+=Math.max(0,n(i.qty)-rq-dq);pm.set(i.product_id,row);
 }
 const products=[...pm.values()].sort((a,b)=>a.name.localeCompare(b.name));for(const p of products)for(const k of ['grossProductSales','allocatedDiscounts','refunds','netProductSales','cogs','damageLoss','grossProfit','knownCostNetSales','unknownCostUnits'])summary[k]+=p[k];
 return json({period:{start:start||null,end:end||null},summary,products,statuses:[...statusMap.values()].sort((a,b)=>a.status.localeCompare(b.status))});
}