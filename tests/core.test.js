const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {makeCore,validateSettings,totals}=require('../shop-core');
function dbFixture(){
 const db=new DatabaseSync(':memory:');
 db.exec("CREATE TABLE orders(id INTEGER PRIMARY KEY,name TEXT,phone TEXT,country TEXT,address TEXT,items TEXT,status TEXT DEFAULT 'new',createdAt TEXT);CREATE TABLE campaigns(id INTEGER PRIMARY KEY);CREATE TABLE products(id INTEGER PRIMARY KEY,name TEXT,price REAL,description TEXT,available INTEGER DEFAULT 1,unitType TEXT DEFAULT 'kg');");
 const adapter={
   all(sql,args,cb){try{const r=db.prepare(sql).all(...args);queueMicrotask(()=>cb(null,r))}catch(e){queueMicrotask(()=>cb(e));}},
   run(sql,args,cb){try{const r=db.prepare(sql).run(...args);queueMicrotask(()=>cb.call({changes:Number(r.changes),lastID:Number(r.lastInsertRowid)},null))}catch(e){if(String(e.message).includes('UNIQUE constraint'))e.code='SQLITE_CONSTRAINT';queueMicrotask(()=>cb(e));}}
 };
 return {db,core:makeCore(adapter)};
}
test('old DB migrations preserve rows and can run twice',async()=>{
 const {db,core}=dbFixture();
 db.exec("INSERT INTO orders(id,name,items,status) VALUES (17,'Old','[]','done')");
 await core.migrate();await core.migrate();
 assert.equal((await core.get('SELECT * FROM orders WHERE id=17')).name,'Old');
 assert.equal((await core.settings()).deliveryFee,40);
 assert.equal((await core.get('SELECT deliveryFee FROM orders WHERE id=17')).deliveryFee,null);
});
test('canonical pricing, minimum, availability, idempotency, fee snapshot, consent',async()=>{
 const {db,core}=dbFixture();await core.migrate();
 db.exec("INSERT INTO products(id,name,price,available,unitType,qtyStep,cost) VALUES (1,'Product',25,1,'kg',2,12),(2,'Missing',100,0,'kg',1,5)");
 const body={name:'Test',phone:'0501234567',phone2:'',country:'Haifa',address:'Test 1',deliveryRegion:'حيفا',items:[{id:1,price:25,qty:8}],requestId:'12345678-1234-1234-1234-123456789012',expectedTotal:240,whatsappConsent:true};
 await assert.rejects(core.createOrder({...body,items:[{id:1,price:10,qty:8}]},false),/تغيّر سعر/);
 await assert.rejects(core.createOrder({...body,items:[{id:1,price:25,qty:6}]},false),/الحد الأدنى/);
 await assert.rejects(core.createOrder({...body,items:[{id:1,price:25,qty:9}]},false),/الكمية/);
 await assert.rejects(core.createOrder({...body,items:[{id:2,price:100,qty:3}]},false),/لم يعد/);
 const r=await core.createOrder(body,false);assert.equal(r.o.total,240);
 assert.equal((await core.createOrder(body,false)).orderId,r.orderId);
 assert.equal((await core.all('SELECT * FROM orders')).length,1);
 const row=await core.get('SELECT * FROM orders WHERE id=?',[r.orderId]);assert.equal(row.whatsappConsent,1);assert.equal(row.deliveryFee,40);assert.equal(JSON.parse(row.items)[0].cost,12);
 assert.equal(core.orderView(row,{courier:true}).items[0].cost,undefined);
 await core.run('UPDATE shop_settings SET value=?',[JSON.stringify({minOrder:200,deliveryFee:60,freeFrom:350,accepting:false})]);
 assert.equal(totals(row).total,240);
 await assert.rejects(core.createOrder({...body,requestId:'12345678-1234-1234-1234-123456789013'},false),/مغلقة/);
 const manual=await core.createOrder({...body,requestId:'12345678-1234-1234-1234-123456789014',items:[{id:1,price:25,qty:2}]},true);assert.equal(manual.o.total,110);
});
test('atomic bulk assignment never changes ineligible orders; cash only after delivery',async()=>{
 const {db,core}=dbFixture();await core.migrate();
 db.exec("INSERT INTO orders(id,status,items,deliveryFee) VALUES (1,'new','[{\"price\":25,\"qty\":8}]',40),(2,'contacted','[]',0),(3,'done','[]',0),(4,'cancelled','[]',0)");
 await assert.rejects(core.bulkAssign([1,3]),/تغيّرت/);
 assert.equal((await core.get('SELECT status FROM orders WHERE id=1')).status,'new');
 assert.equal(await core.bulkAssign([1,2]),2);
 assert.equal((await core.get('SELECT status FROM orders WHERE id=1')).status,'out_for_delivery');
 await assert.rejects(core.bulkAssign([1,4]),/تغيّرت/);
 await assert.rejects(core.markPaid(1,true),/التسليم/);
 await core.run("UPDATE orders SET status='done' WHERE id=1");
 await core.markPaid(1,true);assert.equal((await core.get('SELECT paidAmount FROM orders WHERE id=1')).paidAmount,240);
 await assert.rejects(core.markPaid(1,true),/مسبقًا/);
 await assert.rejects(core.markPaid(3,true),/التسليم/);
});
test('settings validation',()=>{assert.throws(()=>validateSettings({minOrder:200,freeFrom:199,deliveryFee:40,accepting:true}));assert.throws(()=>validateSettings({minOrder:200,freeFrom:300,deliveryFee:-1,accepting:true}));assert.equal(validateSettings({minOrder:200,freeFrom:300,deliveryFee:40,accepting:true}).accepting,true);});
