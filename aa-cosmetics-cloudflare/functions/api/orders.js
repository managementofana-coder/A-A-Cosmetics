import { json, config, validSession, originIsSame } from './_auth.js';
const MAX_BODY=32*1024, MAX_ITEMS=30, MAX_AMOUNT=100000000;
const clean=(v,n)=>typeof v==='string'?v.trim().slice(0,n):'';
const money=v=>Number.isSafeInteger(v)&&v>=0&&v<=MAX_AMOUNT;
function optionPrice(options,label){
  if(!label) return 0;
  const found=(Array.isArray(options)?options:[]).find(x=>x && x.l===label);
  if(!found) return null;
  return found.d;
}
async function getSettings(DB){
 const row=await DB.prepare('SELECT settings_json FROM store_settings WHERE id=1').first();
 if(!row) return null; try{return JSON.parse(row.settings_json)}catch{return null}
}

async function orderRateLimit(DB, request, secret) {
 if(typeof secret!=='string'||secret.length<32) return {error:true};
 const ip=request.headers.get('CF-Connecting-IP')||'unknown-client';
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const digest=new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(`order-submit:${ip}`)));
 const fingerprint=[...digest].map(x=>x.toString(16).padStart(2,'0')).join('');
 const now=Math.floor(Date.now()/1000),windowSeconds=600,maxAttempts=10;
 const existing=await DB.prepare('SELECT attempts,window_started_at,blocked_until FROM admin_login_attempts WHERE ip_hash=?').bind('order:'+fingerprint).first();
 if(existing?.blocked_until&&existing.blocked_until>now) return {limited:true,retryAfter:existing.blocked_until-now};
 await DB.prepare(`INSERT INTO admin_login_attempts (ip_hash,attempts,window_started_at,blocked_until)
  VALUES (?,1,?,NULL)
  ON CONFLICT(ip_hash) DO UPDATE SET
   attempts=CASE WHEN excluded.window_started_at-admin_login_attempts.window_started_at>=600 THEN 1 ELSE admin_login_attempts.attempts+1 END,
   window_started_at=CASE WHEN excluded.window_started_at-admin_login_attempts.window_started_at>=600 THEN excluded.window_started_at ELSE admin_login_attempts.window_started_at END,
   blocked_until=CASE WHEN (CASE WHEN excluded.window_started_at-admin_login_attempts.window_started_at>=600 THEN 1 ELSE admin_login_attempts.attempts+1 END)>=10 THEN excluded.window_started_at+600 ELSE NULL END`)
  .bind('order:'+fingerprint,now).run();
 const updated=await DB.prepare('SELECT blocked_until FROM admin_login_attempts WHERE ip_hash=?').bind('order:'+fingerprint).first();
 if(updated?.blocked_until&&updated.blocked_until>now) return {limited:true,retryAfter:updated.blocked_until-now};
 return {limited:false};
}
export async function onRequestGet({request,env}){
 const cfg=config(env); if(!cfg||!env.DB)return json({error:'Order storage is not configured.'},503);
 if(!await validSession(request,cfg.secret))return json({error:'Authentication required.'},401);
 const result=await env.DB.prepare(`SELECT id,created_at,customer_name,phone,address,payment_method,status,subtotal,discount,delivery_fee,total,items_json FROM orders ORDER BY created_at DESC LIMIT 250`).all();
 const itemResult=await env.DB.prepare(`SELECT order_id,product_id,name,brand,variant,qty,unit_price,unit_cost,unit_refund_price,unit_cost_known,image FROM order_items WHERE order_id IN (SELECT id FROM orders ORDER BY created_at DESC LIMIT 250)`).all();
 const adjustmentResult=await env.DB.prepare(`SELECT id,order_id,product_id,variant,kind,qty,refund_amount,cost_loss,created_at,note FROM order_item_adjustments WHERE order_id IN (SELECT id FROM orders ORDER BY created_at DESC LIMIT 250) ORDER BY created_at DESC`).all();
 const adjustmentsByItem=new Map();
 for(const a of adjustmentResult.results||[]){const key=[a.order_id,a.product_id,a.variant].join('|');const list=adjustmentsByItem.get(key)||[];list.push(a);adjustmentsByItem.set(key,list);}
 const orderRowsById=new Map((result.results||[]).map(r=>[r.id,r]));
 const itemsByOrder=new Map();
 for(const i of itemResult.results||[]){const key=[i.order_id,i.product_id,i.variant].join('|');const adjustments=adjustmentsByItem.get(key)||[];const returnedQty=adjustments.filter(a=>a.kind==='return').reduce((n,a)=>n+a.qty,0);const damagedQty=adjustments.filter(a=>a.kind==='damage').reduce((n,a)=>n+a.qty,0);const list=itemsByOrder.get(i.order_id)||[];list.push({productId:i.product_id,name:i.name,brand:i.brand,variant:i.variant,qty:i.qty,price:i.unit_price,cost:i.unit_cost||0,costKnown:!!i.unit_cost_known,refundPrice:i.unit_refund_price||Math.round(i.unit_price*((Number(orderRowsById.get(i.order_id)?.subtotal)||0)>0?(Number(orderRowsById.get(i.order_id).subtotal)-Number(orderRowsById.get(i.order_id).discount||0))/Number(orderRowsById.get(i.order_id).subtotal):1)),image:i.image,returnedQty,damagedQty,remainingQty:Math.max(0,i.qty-returnedQty-damagedQty),adjustments});itemsByOrder.set(i.order_id,list);}
 const orders=(result.results||[]).map(r=>({id:r.id,date:new Date(r.created_at).toLocaleString('en-GB',{timeZone:'Asia/Colombo'}),name:r.customer_name,phone:r.phone,address:r.address,pay:r.payment_method,status:r.status,subtotal:r.subtotal,discount:r.discount,deliveryFee:r.delivery_fee,total:r.total,items:itemsByOrder.get(r.id)||[],adjustments:(adjustmentResult.results||[]).filter(a=>a.order_id===r.id)}));
 return json({orders});
}
export async function onRequestPost({request,env}){
 if(!originIsSame(request))return json({error:'Request origin rejected.'},403);
 if(!env.DB)return json({error:'Order storage is not configured.'},503);
 const rate=await orderRateLimit(env.DB,request,env.ADMIN_SESSION_SECRET||'');
 if(rate.error)return json({error:'Order protection is not configured.'},503);
 if(rate.limited)return json({error:'Too many order attempts. Please wait before trying again.'},429,{'Retry-After':String(rate.retryAfter)});
 const length=Number(request.headers.get('Content-Length')||0);if(length>MAX_BODY)return json({error:'Order is too large.'},413);
 let body;try{const raw=await request.text();if(raw.length>MAX_BODY)return json({error:'Order is too large.'},413);body=JSON.parse(raw)}catch{return json({error:'Invalid order request.'},400)}
 const name=clean(body?.name,120),phone=clean(body?.phone,32),address=clean(body?.address,500),payment=clean(body?.payment,80),notes=clean(body?.notes,1000),itemsIn=Array.isArray(body?.items)?body.items:[];
 if(!name||!phone||!address||!payment||itemsIn.length<1||itemsIn.length>MAX_ITEMS)return json({error:'Please check the customer and order details.'},400);
 const digits=phone.replace(/\D/g,'');if(digits.length<9||digits.length>12)return json({error:'Please enter a valid phone number.'},400);
 const settings=await getSettings(env.DB);if(!settings)return json({error:'The store catalogue is not ready.'},503);
 const delivery=(settings.delivery||[]).find(d=>d.id===body.deliveryId&&d.on);if(!delivery)return json({error:'That delivery option is no longer available. Please refresh your cart.'},409);
 if(delivery.id==='express'&&!/\bcolombo\b/i.test(address))return json({error:'Express Colombo delivery is only available for Colombo addresses. Please choose Standard Delivery.'},400);
 const pay=(settings.payment||[]).find(p=>p.on&&p.label===payment);if(!pay)return json({error:'That payment method is no longer available. Please refresh your cart.'},409);
 const promoCode=clean(body.promoCode,40).toUpperCase();let promoPct=0;
 if(promoCode){if(!settings.promo?.on||String(settings.promo.code||'').toUpperCase()!==promoCode)return json({error:'That promotional code is invalid or expired.'},400);promoPct=Math.min(100,Math.max(0,Number(settings.promo.pct)||0));}
 const built=[];let subtotal=0;
 for(const item of itemsIn){
  const id=clean(item?.productId,80),qty=item?.qty;
  if(!/^[A-Za-z0-9_-]{1,80}$/.test(id)||!Number.isSafeInteger(qty)||qty<1||qty>100)return json({error:'One or more cart items are invalid.'},400);
  const row=await env.DB.prepare('SELECT data_json,stock_qty,is_active,cost_price FROM catalog_products WHERE id=?').bind(id).first();
  if(!row||!row.is_active||row.stock_qty<qty)return json({error:'A product in your cart is no longer available in the requested quantity. Please refresh your cart.'},409);
  let p;try{p=JSON.parse(row.data_json)}catch{return json({error:'A product record is invalid.'},503)};
  const vd=optionPrice(p.vols,item.volumeLabel||'');const fd=optionPrice(p.flavs,item.flavourLabel||'');
  if(vd===null||fd===null)return json({error:'A selected product option is no longer available. Please refresh your cart.'},409);
  const base=Number(p.price)+vd+fd;if(!Number.isSafeInteger(base)||base<0)return json({error:'A product price is invalid.'},503);
  const unitPrice=Math.round(base*(1-(Number(p.disc)||0)/100));
  subtotal+=unitPrice*qty;if(!Number.isSafeInteger(subtotal)||subtotal>MAX_AMOUNT)return json({error:'Order total is too large.'},400);
  const variant=[item.volumeLabel,item.flavourLabel].filter(Boolean).join(' / ')||'Standard';
  const unitCost=row.cost_price===null||row.cost_price===undefined?0:Number(row.cost_price);
  const unitCostKnown=row.cost_price!==null&&row.cost_price!==undefined;
  built.push({productId:id,name:clean(p.name,160),brand:clean(p.brand,100),variant,qty,price:unitPrice,cost:unitCost,costKnown:unitCostKnown,image:clean(p.img,2048)});
 }
 const discount=Math.round(subtotal*promoPct/100),deliveryFee=Number(delivery.fee)||0,total=subtotal-discount+deliveryFee;
 if(![discount,deliveryFee,total].every(money))return json({error:'The order total is invalid.'},400);
 const id=`AA-${crypto.randomUUID().replace(/-/g,'').slice(0,12).toUpperCase()}`,createdAt=new Date().toISOString();
 const itemsForOrder=built.map(({productId,...x})=>({...x,productId}));
 const stmts=[env.DB.prepare(`INSERT INTO orders (id,created_at,customer_name,phone,address,payment_method,delivery_method,notes,subtotal,discount,delivery_fee,total,status,items_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'pending',?)`).bind(id,createdAt,name,phone,address,payment,delivery.label,notes,subtotal,discount,deliveryFee,total,JSON.stringify(itemsForOrder))];
 for(const item of built){const refundUnit=subtotal>0?Math.round(item.price*(subtotal-discount)/subtotal):item.price;stmts.push(env.DB.prepare(`INSERT INTO order_items (order_id,product_id,name,brand,variant,qty,unit_price,image,unit_cost,unit_refund_price,unit_cost_known) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(id,item.productId,item.name,item.brand,item.variant,item.qty,item.price,item.image,item.cost,refundUnit,item.costKnown?1:0));}
 try{await env.DB.batch(stmts)}catch(e){const m=String(e?.message||'');if(m.includes('INSUFFICIENT_STOCK')||m.includes('PRODUCT_UNAVAILABLE'))return json({error:'Stock changed while you were checking out. Please refresh the cart and try again.'},409);return json({error:'Your order could not be saved. Please try again.'},500)}
 return json({order:{id,createdAt,status:'pending',subtotal,discount,deliveryFee,total,delivery:delivery.label,items:itemsForOrder}},201);
}
