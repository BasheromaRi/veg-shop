'use strict';
const crypto = require('node:crypto');
const DEFAULTS = Object.freeze({ minOrder: 200, deliveryFee: 40, freeFrom: 300, accepting: true });
const STATUSES = ['new','contacted','out_for_delivery','done','cancelled'];
function fail(message, status=400){ const e = new Error(message); e.status=status; throw e; }
function safeItems(value){ try{ const a = Array.isArray(value) ? value : JSON.parse(value || '[]'); return Array.isArray(a) ? a : []; }catch{return [];} }
function money(value){ return Math.round(Number(value)||0); }
function subtotal(items){ return money(safeItems(items).reduce((n,i)=>n+Number(i?.price||0)*Number(i?.qty||0),0)); }
function totals(order){
  const itemsTotal=subtotal(order.items);
  const fee=order.deliveryFee != null ? Number(order.deliveryFee) : (itemsTotal >= 300 ? 0 : 40);
  return {subtotal:itemsTotal, delivery:fee, total:itemsTotal+fee, estimated:order.deliveryFee==null};
}
function clean(s,limit=200){ return String(s??'').trim().slice(0,limit); }
function normalizeRegion(s){ const v=clean(s); return /^(الجولان|الجولان\s*\/\s*الهضب[هة])$/.test(v) ? 'الجولان / الهضبة' : v; }
function validateSettings(body){
  const out={ accepting:body.accepting===true };
  for(const key of ['minOrder','deliveryFee','freeFrom']){
    const n=body[key]; if(typeof n!=='number'||!Number.isInteger(n)||n<0||n>100000) fail('أدخل مبالغ صحيحة وغير سالبة');
    out[key]=n;
  }
  if(out.minOrder<1||out.freeFrom<out.minOrder) fail('الحد المجاني يجب أن يكون مساويًا للحد الأدنى أو أكبر منه');
  return out;
}
function makeCore(db){
  const all=(sql,args=[])=>new Promise((resolve,reject)=>db.all(sql,args,(err,rows)=>err?reject(err):resolve(rows)));
  const run=(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,function(err){err?reject(err):resolve({changes:this.changes,lastID:this.lastID});}));
  const get=async(sql,args=[]) => (await all(sql,args))[0];
  async function migrate(){
    await run('CREATE TABLE IF NOT EXISTS shop_settings (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)');
    await run('INSERT OR IGNORE INTO shop_settings VALUES (1,?)',[JSON.stringify(DEFAULTS)]);
    const orderColumns = {
      phone2:"TEXT DEFAULT ''", notes:"TEXT DEFAULT ''", assignedToCourier:'INTEGER DEFAULT 0', cancelReason:"TEXT DEFAULT ''", deliveryRegion:"TEXT DEFAULT ''",
      deliveryFee:'REAL', feeRule:'REAL', freeRule:'REAL', locationLat:'REAL', locationLng:'REAL', whatsappConsent:'INTEGER DEFAULT 0',
      requestId:'TEXT', requestHash:'TEXT', packedAt:'TEXT', paidAt:'TEXT', paidAmount:'REAL', createdSource:"TEXT DEFAULT 'web'"
    };
    const productColumns={onCampaign:'INTEGER DEFAULT 0',qtyStep:'INTEGER DEFAULT 1',cost:'REAL',stockQty:'REAL'};
    for(const [table,columns] of [['orders',orderColumns],['products',productColumns],['campaigns',{createdAt:'TEXT',updatedAt:'TEXT'}]]){
      const names=new Set((await all('PRAGMA table_info('+table+')')).map(c=>c.name));
      for(const [key,type] of Object.entries(columns)) if(!names.has(key)) await run('ALTER TABLE '+table+' ADD COLUMN '+key+' '+type);
    }
    await run('CREATE UNIQUE INDEX IF NOT EXISTS order_request_unique ON orders(requestId) WHERE requestId IS NOT NULL');
    await run('CREATE INDEX IF NOT EXISTS orders_courier_status ON orders(assignedToCourier,status)');
    await run('CREATE TABLE IF NOT EXISTS operations_log (id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, orderIds TEXT, createdAt TEXT NOT NULL)');
  }
  async function settings(){ const row=await get('SELECT value FROM shop_settings WHERE id=1'); return {...DEFAULTS,...JSON.parse(row.value)}; }
  async function log(action,ids=[]){ try{await run('INSERT INTO operations_log(action,orderIds,createdAt) VALUES (?,?,?)',[action,JSON.stringify(ids),new Date().toISOString()]);}catch(e){console.error('Operations log failed:',e.message);} }
  function orderView(row,{courier=false}={}){
    const {requestId,requestHash, ...rest}=row;
    const items=safeItems(rest.items).map(item=>{ if(courier){const {cost,...visible}=item;return visible;}return item; });
    return {...rest,items,deliveryRegion:normalizeRegion(rest.deliveryRegion),...totals(rest)};
  }
  async function prepareOrder(body, manual=false){
    const name=clean(body.name,120), phone=clean(body.phone,25), phone2=clean(body.phone2,25);
    const country=clean(body.country,120), address=clean(body.address,300), deliveryRegion=normalizeRegion(body.deliveryRegion), notes=clean(body.notes,1000);
    if(!name||!country||!address||!deliveryRegion||!/^0\d{9}$/.test(phone)|| (phone2&&!/^0\d{9}$/.test(phone2))) fail('تأكد من الاسم والبلد والمنطقة والعنوان وأرقام الهاتف');
    const incoming=body.items;
    if(!Array.isArray(incoming)||incoming.length<1||incoming.length>200) fail('السلة فارغة أو غير صالحة');
    const ids=incoming.map(i=>Number(i?.id)); 
    if(ids.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(ids).size!==ids.length) fail('حدّث السلة من المتجر قبل تأكيد الطلب');
    const rows=await all('SELECT * FROM products WHERE id IN ('+ids.map(()=>'?').join(',')+')',ids);
    const map=new Map(rows.map(p=>[p.id,p]));
    const items=incoming.map(i=>{
      const p=map.get(Number(i.id)), qty=Number(i.qty);
      if(!p||!p.available) fail('أحد المنتجات لم يعد متوفرًا. حدّث سلتك.');
      const step=Number(p.qtyStep)||1;
      if(!Number.isSafeInteger(qty)||qty<1||qty>9999||Math.abs(qty/step-Math.round(qty/step))>1e-8) fail('الكمية غير صحيحة لمنتج '+p.name);
      const price=Number(p.price);
      if(!Number.isFinite(price)||price<0) fail('سعر المنتج غير متاح');
      if(i.price!=null&&Number(i.price)!==price) fail('تغيّر سعر '+p.name+'، ارجع للمتجر لتحديث السلة.');
      return {id:p.id,name:p.name,price,qty,unitType:p.unitType==='bag'?'bag':'kg',qtyStep:step,...(p.cost!=null?{cost:Number(p.cost)}:{})};
    });
    const policy=await settings(), sub=subtotal(items);
    if(!manual&&!policy.accepting) fail('الطلبات مغلقة مؤقتًا. تواصل معنا لمزيد من التفاصيل.',409);
    if(!manual&&sub<policy.minOrder) fail('الحد الأدنى للطلب ₪'+policy.minOrder+'، باقي عليك ₪'+(policy.minOrder-sub)+' لإتمام الطلب.');
    // Protect against outdated checkout prices or delivery policy.
    const fee=sub>=policy.freeFrom?0:policy.deliveryFee;
    if(!manual && body.expectedTotal!=null && Number(body.expectedTotal)!==sub+fee) fail('تغيّرت قيمة الطلب أو رسوم التوصيل. حدّث صفحة المراجعة قبل الإرسال.',409);
    let lat=null,lng=null;
    if(body.locationLat!=null||body.locationLng!=null){
      lat=Number(body.locationLat);lng=Number(body.locationLng);
      if(body.locationLat==null||body.locationLng==null||!Number.isFinite(lat)||Math.abs(lat)>90||!Number.isFinite(lng)||Math.abs(lng)>180) fail('الموقع غير صالح');
    }
    return {name,phone,phone2,country,address,deliveryRegion,notes,items,sub,fee,total:sub+fee,policy,lat,lng,consent:body.whatsappConsent===true};
  }
  async function createOrder(body,manual){
    const requestId=clean(body.requestId,80)||null;
    if(requestId && !/^[a-zA-Z0-9-]{20,80}$/.test(requestId)) fail('رمز الطلب غير صالح');
    const hash=crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
    async function existing(){
      if(!requestId)return null;
      const row=await get('SELECT id,requestHash FROM orders WHERE requestId=?',[requestId]);
      if(!row)return null;
      if(row.requestHash!==hash) fail('تغيرت بيانات الطلب بعد الإرسال؛ راجع سجل الطلبات قبل المحاولة.',409);
      return {orderId:row.id,repeated:true};
    }
    const prior=await existing(); if(prior)return prior;
    const o=await prepareOrder(body,manual);
    try{
      const r=await run(`INSERT INTO orders (name,phone,phone2,country,address,notes,deliveryRegion,items,status,createdAt,deliveryFee,feeRule,freeRule,locationLat,locationLng,whatsappConsent,requestId,requestHash,createdSource)
        VALUES (?,?,?,?,?,?,?,?,'new',?,?,?,?,?,?,?,?,?,?)`,
        [o.name,o.phone,o.phone2,o.country,o.address,o.notes,o.deliveryRegion,JSON.stringify(o.items),new Date().toISOString(),o.fee,o.policy.deliveryFee,o.policy.freeFrom,o.lat,o.lng,o.consent?1:0,requestId,hash,manual?'manual':'web']);
      await log(manual?'manual_order':'web_order',[r.lastID]);
      return {orderId:r.lastID,o,repeated:false};
    }catch(e){if(e.code==='SQLITE_CONSTRAINT'&&requestId){const x=await existing();if(x)return x;}throw e;}
  }
  async function bulkAssign(ids){
    if(!Array.isArray(ids)||ids.length<1||ids.length>500||ids.some(i=>!Number.isSafeInteger(i)||i<=0)||new Set(ids).size!==ids.length) fail('اختار من طلب واحد إلى 500 طلب');
    const placeholders=ids.map(()=>'?').join(',');
    const result=await run(`WITH eligible AS MATERIALIZED (
      SELECT id FROM orders WHERE id IN (${placeholders}) AND COALESCE(assignedToCourier,0)=0 AND COALESCE(status,'new') IN ('new','contacted')
    ) UPDATE orders SET assignedToCourier=1,status='out_for_delivery' WHERE id IN (SELECT id FROM eligible) AND (SELECT COUNT(*) FROM eligible)=?`,[...ids,ids.length]);
    if(result.changes!==ids.length) fail('تغيّرت حالة أحد الطلبات. لم يتم إرسال أي طلب؛ حدّث القائمة.',409);
    await log('bulk_assign',ids);
    return result.changes;
  }
  async function markPaid(id,courier){
    const row=await get('SELECT * FROM orders WHERE id=?',[id]);
    if(!row||row.status!=='done'||(courier&&!row.assignedToCourier)) fail('سجّل التسليم أولًا',409);
    const result=await run(`UPDATE orders SET paidAt=?,paidAmount=? WHERE id=? AND status='done' AND paidAt IS NULL AND items IS ? AND deliveryFee IS ? ${courier?'AND assignedToCourier=1':''}`,[new Date().toISOString(),totals(row).total,id,row.items,row.deliveryFee]);
    if(!result.changes) fail('تم تسجيل الدفع مسبقًا أو تغيّرت حالة الطلب',409);
    await log('cash_received',[id]); return result;
  }
  return {all,get,run,migrate,settings,log,orderView,createOrder,bulkAssign,markPaid};
}
module.exports={makeCore,DEFAULTS,STATUSES,fail,safeItems,subtotal,totals,normalizeRegion,validateSettings,clean};
