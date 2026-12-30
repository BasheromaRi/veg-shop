console.log('SERVER FILE LOADED');

const express = require('express');
const path = require('path');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const fs = require('fs');
const multer = require('multer');
const sharp = require('sharp');
const sqlite3 = require('sqlite3').verbose();

const {makeCore, STATUSES, fail, safeItems: parseItems, subtotal, totals: orderTotals, normalizeRegion, validateSettings, clean} = require('./shop-core');
const app = express();
const PORT = process.env.PORT || 3000;

/* ================== PATHS ================== */
const DATA_DIR = process.env.DATA_DIR || '/var/data';
const UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(DATA_DIR, 'uploads');

const ADMIN_DIR = path.join(__dirname, 'public', 'admin');
const COURIER_DIR = path.join(__dirname, 'public', 'courier');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(path.join(UPLOADS_DIR, 'products'), { recursive: true });

/* ================== DB ================== */
const dbPath = path.join(DATA_DIR, 'data.db');
const db = new sqlite3.Database(dbPath, (err) => {
  if (err) console.error('DB error', err);
  else console.log('Connected to SQLite DB:', dbPath);
});

const core = makeCore(db);
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    price REAL NOT NULL,
    description TEXT DEFAULT '',
    available INTEGER DEFAULT 1,
    unitType TEXT DEFAULT 'kg',
    onCampaign INTEGER DEFAULT 0,
    qtyStep INTEGER DEFAULT 1
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS product_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    image TEXT NOT NULL
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    phone TEXT,
    phone2 TEXT DEFAULT '',
    country TEXT,
    address TEXT,
    notes TEXT DEFAULT '',
    items TEXT,
    status TEXT DEFAULT 'new',
    assignedToCourier INTEGER DEFAULT 0,
    cancelReason TEXT DEFAULT '',
    deliveryRegion TEXT DEFAULT '',
    createdAt TEXT
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS campaigns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    discountPercent REAL,
    minTotal REAL,
    active INTEGER DEFAULT 1,
    createdAt TEXT,
    updatedAt TEXT
  )`);


});

/* ================== USERS ================== */
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS;
const COURIER_PIN = process.env.COURIER_PIN;

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || '795056938';



/* ================== WHATSAPP CLOUD API ================== */
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;
const WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID;
const WHATSAPP_TEMPLATE_NAME = process.env.WHATSAPP_TEMPLATE_NAME || 'order_received';
const WHATSAPP_TEMPLATE_LANG = process.env.WHATSAPP_TEMPLATE_LANG || 'ar';
const WHATSAPP_GRAPH_VERSION = process.env.WHATSAPP_GRAPH_VERSION || 'v23.0';

/* ================== MIDDLEWARE ================== */
// All storefront and dashboard calls are same-origin; do not expose credentialed APIs cross-origin.
app.use(express.json());
app.set('trust proxy', 1);

app.use(
  session({
    name: 'vegshop.sid',
    store: new SQLiteStore({
      dir: DATA_DIR,
      db: 'sessions.sqlite',
      table: 'sessions',
    }),
    secret: process.env.SESSION_SECRET || require('node:crypto').randomBytes(32).toString('hex'),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      maxAge: 1000 * 60 * 60 * 6,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
    },
  })
);

function noCache(req, res, next) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
}

/* ================== STATIC ================== */


app.use('/uploads', express.static(UPLOADS_DIR, {
  maxAge: '30d',
  etag: true,
  lastModified: true
}));

/* ================== AUTH ADMIN ================== */
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;

  if (ADMIN_PASS && username === ADMIN_USER && password === ADMIN_PASS) {
    req.session.isAdmin = true;
    return res.json({ success: true });
  }

  res.status(401).json({ error: 'بيانات خاطئة' });
});

app.post('/api/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('vegshop.sid');
    res.json({ success: true });
  });
});

app.get('/api/me', (req, res) => {
  res.json({
    isAdmin: !!req.session.isAdmin,
    isCourier: !!req.session.isCourier
  });
});

/* ================== AUTH COURIER ================== */
app.post('/api/courier/login', (req, res) => {
  const { pin } = req.body;

  if (COURIER_PIN && String(pin || '').trim() === String(COURIER_PIN)) {
    req.session.isCourier = true;
    return res.json({ success: true });
  }

  res.status(401).json({ error: 'كود الشليح غلط' });
});

app.post('/api/courier/logout', (req, res) => {
  req.session.isCourier = false;
  req.session.save(() => res.json({ success: true }));
});

/* ================== GUARDS ================== */
function requireAdmin(req, res, next) {
  if (req.session?.isAdmin) return next();
  return res.redirect('/login.html');
}

function requireCourier(req, res, next) {
  if (req.session?.isCourier) return next();
  return res.redirect('/courier-login');
}

/* ================== ADMIN PAGES ================== */
app.use('/admin', noCache, requireAdmin);

app.get('/admin/secret-admin-9347', (req, res) => {
  res.sendFile(path.join(ADMIN_DIR, 'secret-admin-9347.html'));
});

app.get('/admin/manage-products', (req, res) => {
  res.sendFile(path.join(ADMIN_DIR, 'manage-products.html'));
});

app.get('/admin/orders', (req, res) => {
  res.sendFile(path.join(ADMIN_DIR, 'orders.html'));
});

app.get('/admin/campaigns', (req, res) => {
  res.sendFile(path.join(ADMIN_DIR, 'campaigns.html'));
});

app.get('/admin/operations', (req,res)=>res.sendFile(path.join(ADMIN_DIR,'operations.html')));

app.get('/admin/product-totals', (req, res) => {
  res.sendFile(path.join(ADMIN_DIR, 'product-totals.html'));
});

/* ================== COURIER PAGES ================== */
app.get('/courier-login', noCache, (req, res) => {
  res.sendFile(path.join(COURIER_DIR, 'courier-login.html'));
});

app.get('/courier', noCache, requireCourier, (req, res) => {
  res.sendFile(path.join(COURIER_DIR, 'courier.html'));
});

/* ================== API GUARD ================== */
function apiGuard(req, res, next) {
  if (req.path.startsWith('/uploads')) return next();

  if (req.method === 'GET' && ['/products','/shop-settings'].includes(req.path)) return next();
  if (req.method === 'POST' && req.path === '/orders') return next();
  if (req.method === 'GET' && req.path === '/campaigns/active') return next();

  if (req.method === 'POST' && req.path === '/login') return next();
  if (req.method === 'POST' && req.path === '/logout') return next();
  if (req.method === 'GET' && req.path === '/me') return next();

  if (req.method === 'POST' && req.path === '/courier/login') return next();
  if (req.method === 'POST' && req.path === '/courier/logout') return next();

  if (req.session?.isAdmin) return next();
  if (req.session?.isCourier && req.path.startsWith('/courier/')) return next();

  return res.status(401).json({ error: 'غير مصرح' });
}

app.use('/api', apiGuard);
app.use('/courier/courier.html', noCache, requireCourier);
app.use(express.static(path.join(__dirname, 'public')));

/* ================== MULTER ================== */
const storage = multer.memoryStorage();

const upload = multer({
  storage,
  limits: {
    fileSize: 8 * 1024 * 1024
  },
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) {
      return cb(new Error('الملف لازم يكون صورة'));
    }
    cb(null, true);
  }
});

/* ================== PRODUCTS ================== */
app.get('/api/products', (req, res) => {
  db.all('SELECT * FROM products ORDER BY id DESC', [], (err, products) => {
    if (err) return res.status(500).json({ error: 'DB error' });

    db.all('SELECT * FROM product_images', [], (err2, images) => {
      if (err2) return res.status(500).json({ error: 'DB error' });

      const map = {};

      images.forEach((img) => {
        if (!map[img.product_id]) map[img.product_id] = [];
        map[img.product_id].push(`/uploads/products/${img.product_id}/${img.image}`);
      });

      res.json(products.map((p) => ({
        ...((req.session?.isAdmin) ? p : (({cost,stockQty,...publicFields})=>publicFields)(p)),
        images: map[p.id] || []
      })));
    });
  });
});

app.post('/api/products', (req, res) => {
  const { name, price, description, available, unitType, onCampaign, qtyStep } = req.body;

  db.run(
    `INSERT INTO products (name, price, description, available, unitType, onCampaign, qtyStep)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      name,
      Number(price) || 0,
      description || '',
      available ? 1 : 0,
      unitType || 'kg',
      onCampaign ? 1 : 0,
      Number(qtyStep) || 1
    ],
    function (err) {
      if (err) return res.status(500).json({ error: 'DB error' });
      res.json({ success: true, productId: this.lastID });
    }
  );
});

app.put('/api/products/:id', (req, res) => {
  const { name, price, description, available, unitType, onCampaign, qtyStep } = req.body;

  db.run(
    `UPDATE products
     SET name = ?, price = ?, description = ?, available = ?, unitType = ?, onCampaign = ?, qtyStep = ?
     WHERE id = ?`,
    [
      name,
      Number(price) || 0,
      description || '',
      available ? 1 : 0,
      unitType || 'kg',
      onCampaign ? 1 : 0,
      Number(qtyStep) || 1,
      req.params.id
    ],
    function (err) {
      if (err) return res.status(500).json({ error: 'DB error' });
      res.json({ success: true, changes: this.changes });
    }
  );
});

app.delete('/api/products/:id', (req, res) => {
  const id = req.params.id;

  db.all('SELECT image FROM product_images WHERE product_id = ?', [id], (err, rows) => {
    if (!err && rows?.length) {
      rows.forEach((r) => {
        const filePath = path.join(UPLOADS_DIR, 'products', id, r.image);
        try {
          fs.existsSync(filePath) && fs.unlinkSync(filePath);
        } catch (e) {}
      });
    }

    db.run('DELETE FROM product_images WHERE product_id = ?', [id], (err2) => {
      if (err2) return res.status(500).json({ error: 'DB error' });

      db.run('DELETE FROM products WHERE id = ?', [id], function (err3) {
        if (err3) return res.status(500).json({ error: 'DB error' });

        const dir = path.join(UPLOADS_DIR, 'products', id);

        try {
          fs.existsSync(dir) && fs.rmSync(dir, { recursive: true, force: true });
        } catch (e) {}

        res.json({ success: true, changes: this.changes });
      });
    });
  });
});

app.post('/api/products/:id/images', upload.array('images', 10), async (req, res) => {
  try {
    if (!req.files?.length) {
      return res.status(400).json({ error: 'لا توجد صور' });
    }

    const dir = path.join(UPLOADS_DIR, 'products', req.params.id);
    fs.mkdirSync(dir, { recursive: true });

    const stmt = db.prepare('INSERT INTO product_images (product_id, image) VALUES (?, ?)');

    for (const file of req.files) {
      const filename = `${Date.now()}-${Math.round(Math.random() * 1e9)}.webp`;
      const filePath = path.join(dir, filename);

      await sharp(file.buffer)
        .rotate()
        .resize({
          width: 900,
          height: 700,
          fit: 'inside',
          withoutEnlargement: true
        })
        .webp({
          quality: 75
        })
        .toFile(filePath);

      stmt.run(req.params.id, filename);
    }

    stmt.finalize();

    res.json({ success: true, files: req.files.length });
  } catch (err) {
    console.error('Image upload error:', err);
    res.status(500).json({ error: 'خطأ برفع الصور' });
  }
});

app.delete('/api/products/:id/images', (req, res) => {
  try {
    const productId = req.params.id;
    const imagePath = decodeURIComponent(req.query.image || '');

    if (!imagePath) {
      return res.status(400).json({ error: 'الصورة غير موجودة' });
    }

    const filename = path.basename(imagePath);

    db.run(
      'DELETE FROM product_images WHERE product_id = ? AND image = ?',
      [productId, filename],
      (err) => {
        if (err) return res.status(500).json({ error: 'DB error' });

        const filePath = path.join(UPLOADS_DIR, 'products', productId, filename);

        try {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch (e) {
          console.error('Delete image file error:', e);
        }

        res.json({ success: true });
      }
    );
  } catch (err) {
    console.error('Delete image error:', err);
    res.status(500).json({ error: 'خطأ بحذف الصورة' });
  }
});

/* ================== TELEGRAM ================== */
async function sendTelegramMessage(text) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.log('Telegram not configured');
    return;
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
        text
      })
    });

    if (!res.ok) {
      const data = await res.text();
      console.error('Telegram send failed:', res.status);
    }
  } catch (err) {
    console.error('Telegram error:', err);
  }
}

/* ================== WHATSAPP ================== */
function normalizeWhatsappPhone(phone) {
  let digits = String(phone || '').replace(/\D/g, '');

  if (!digits) return '';

  if (digits.startsWith('972')) {
    return digits;
  }

  if (digits.startsWith('0')) {
    return '972' + digits.slice(1);
  }

  if (digits.startsWith('5')) {
    return '972' + digits;
  }

  return digits;
}

async function sendWhatsAppOrderConfirmation({ phone, name, orderId, total }) {
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) {
    console.log('WhatsApp not configured');
    return;
  }

  const to = normalizeWhatsappPhone(phone);

  if (!to) {
    console.log('WhatsApp phone missing');
    return;
  }

  try {
    const url = `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`;

    const payload = {
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: WHATSAPP_TEMPLATE_NAME,
        language: {
          code: WHATSAPP_TEMPLATE_LANG
        },
        components: [
          {
            type: 'body',
            parameters: [
              {
                type: 'text',
                text: String(name || 'زبوننا العزيز')
              },
              {
                type: 'text',
                text: String(`#${orderId}`)
              },
              {
                type: 'text',
                text: String(`₪${total}`)
              }
            ]
          }
        ]
      }
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    const data = await res.text();

    if (!res.ok) {
      console.error('WhatsApp send failed:', res.status);
      return;
    }

    console.log('WhatsApp confirmation accepted');
  } catch (err) {
    console.error('WhatsApp error:', err);
  }
}

/* ================== ORDERS ================== */
app.get('/api/orders', async (req,res)=> {
  try {res.json((await core.all('SELECT * FROM orders ORDER BY id DESC')).map(o=>core.orderView(o)));}
  catch(e){ apiError(res,e); }
});
function apiError(res,e){
  if(!e.status) console.error('API error:',e.message);
  return res.status(e.status||500).json({error:e.status?e.message:'حدث خطأ بالسيرفر'});
}
app.get('/api/shop-settings', async (req,res)=>{
  try{noCache(req,res,()=>{});res.json(await core.settings());}catch(e){apiError(res,e);}
});
app.put('/api/shop-settings', async(req,res)=>{
  try{
    const settings=validateSettings(req.body);
    await core.run('UPDATE shop_settings SET value=? WHERE id=1',[JSON.stringify(settings)]);
    await core.log('settings_changed'); res.json(settings);
  }catch(e){apiError(res,e);}
});
async function submitOrder(req,res,manual=false){
  try{
    const result=await core.createOrder(req.body||{},manual);
    if(!result.repeated){
      const {o,orderId}=result;
      const itemsText=o.items.map(i=>`• ${i.name} — ${i.qty} ${i.unitType==='bag'?'كيس':'كغم'} — ₪${Math.round(i.price*i.qty)}`).join('\n');
      const location=o.lat!=null?`\n📍 موقع التسليم: https://www.google.com/maps/search/?api=1&query=${o.lat},${o.lng}`:'';
      sendTelegramMessage(`🆕 طلب جديد #${orderId}\n👤 ${o.name}\n📞 ${o.phone} / ${o.phone2||'-'}\n📍 ${o.country} — ${o.deliveryRegion}\n🏠 ${o.address}${location}\n📝 ${o.notes||'-'}\n\n🛒 المنتجات:\n${itemsText}\n\nالمجموع قبل التوصيل: ₪${o.sub}\nالتوصيل: ₪${o.fee}\nالمجموع الكلي: ₪${o.total}`);
      if(o.consent) sendWhatsAppOrderConfirmation({phone:o.phone,name:o.name,orderId,total:o.total});
    }
    res.json({success:true,orderId:result.orderId,repeated:result.repeated});
  }catch(e){apiError(res,e);}
}
app.post('/api/orders', (req,res)=>submitOrder(req,res));
app.post('/api/orders/manual', (req,res)=>submitOrder(req,res,true));
app.put('/api/orders/bulk-assign', async(req,res)=>{
  try{res.json({success:true,changes:await core.bulkAssign(req.body.ids)});}catch(e){apiError(res,e);}
});
app.put('/api/orders/:id/packed', async(req,res)=>{
  try{
    const r=await core.run("UPDATE orders SET packedAt=? WHERE id=? AND status NOT IN ('done','cancelled')",[req.body.packed===true?new Date().toISOString():null,req.params.id]);
    if(!r.changes)fail('الطلب غير متاح للتجهيز',409);
    await core.log(req.body.packed===true?'packed':'unpacked',[Number(req.params.id)]);res.json({success:true});
  }catch(e){apiError(res,e);}
});
app.put('/api/orders/:id/paid', async(req,res)=>{
  try{await core.markPaid(req.params.id,false);res.json({success:true});}catch(e){apiError(res,e);}
});
app.put('/api/orders/:id/unpaid', async(req,res)=>{
  try{await core.run('UPDATE orders SET paidAt=NULL,paidAmount=NULL WHERE id=?',[req.params.id]);await core.log('cash_reversed',[Number(req.params.id)]);res.json({success:true});}catch(e){apiError(res,e);}
});
app.get('/api/operations/log', async(req,res)=>{
  try{res.json(await core.all('SELECT * FROM operations_log ORDER BY id DESC LIMIT 100'));}catch(e){apiError(res,e);}
});
app.get('/api/operations/backup', async(req,res)=>{
  try{
    const snapshot={version:1,exportedAt:new Date().toISOString(),settings:await core.settings()};
    for(const table of ['products','product_images','orders','campaigns','operations_log'])snapshot[table]=await core.all('SELECT * FROM '+table);
    snapshot.orders=snapshot.orders.map(({requestId,requestHash,...o})=>o);
    noCache(req,res,()=>{});res.attachment('sandala-backup-'+new Date().toISOString().slice(0,10)+'.json').json(snapshot);
  }catch(e){apiError(res,e);}
});
app.put('/api/products/:id/business',async(req,res)=>{
  try{
    const {cost,stockQty}=req.body;
    if([cost,stockQty].some(n=>n!==null&&(typeof n!=='number'||!Number.isFinite(n)||n<0)))fail('قيمة المخزون أو التكلفة غير صحيحة');
    await core.run('UPDATE products SET cost=?,stockQty=? WHERE id=?',[cost,stockQty,req.params.id]);await core.log('product_cost_stock');res.json({success:true});
  }catch(e){apiError(res,e);}
});

app.put('/api/orders/:id/status',async(req,res)=>{
  try{
    const {status,cancelReason}=req.body;
    if(!STATUSES.includes(status))fail('الحالة غير صالحة');
    if(status==='cancelled'&&!clean(cancelReason))fail('اكتب سبب الإلغاء');
    const r=await core.run("UPDATE orders SET status=?,cancelReason=? WHERE id=? AND (paidAt IS NULL OR ?='done')",[status,status==='cancelled'?clean(cancelReason,500):'',req.params.id,status]);
    if(!r.changes)fail('الطلب غير موجود أو دُفع؛ ألغِ تسجيل الدفعة أولًا',409);
    await core.log('status_'+status,[Number(req.params.id)]);res.json({success:true});
  }catch(e){apiError(res,e);}
});
app.put('/api/orders/:id/region',async(req,res)=>{
  try{await core.run('UPDATE orders SET deliveryRegion=? WHERE id=?',[normalizeRegion(req.body.deliveryRegion),req.params.id]);res.json({success:true});}catch(e){apiError(res,e);}
});
app.put('/api/orders/:id/edit',async(req,res)=>{
  try{
    const old=await core.get('SELECT * FROM orders WHERE id=?',[req.params.id]);
    if(!old||old.paidAt)fail('لا يمكن تعديل طلب مدفوع. ألغِ تسجيل الدفع أولًا.',409);
    const {name,phone,phone2,country,address,notes,deliveryRegion,items}=req.body;
    if(!Array.isArray(items)||!items.length||items.some(i=>!clean(i?.name)||!Number.isFinite(Number(i.qty))||Number(i.qty)<=0||!Number.isFinite(Number(i.price))||Number(i.price)<0))fail('راجع المنتجات والكميات والأسعار');
    const previous=parseItems(old.items);
    const safe=items.map(i=>{
      const known=previous.find(x=>x.name===i.name&&x.unitType===i.unitType);
      return {name:clean(i.name),qty:Number(i.qty),price:Number(i.price),unitType:i.unitType==='bag'?'bag':'kg',...(known?.cost!=null?{cost:known.cost}:{})};
    });
    const fee=subtotal(safe)>=(old.freeRule??300)?0:(old.feeRule??40);
    const r=await core.run('UPDATE orders SET name=?,phone=?,phone2=?,country=?,address=?,notes=?,deliveryRegion=?,items=?,deliveryFee=?,packedAt=NULL WHERE id=? AND paidAt IS NULL',
      [clean(name),clean(phone),clean(phone2),clean(country),clean(address,300),clean(notes,1000),normalizeRegion(deliveryRegion),JSON.stringify(safe),fee,req.params.id]);
    if(!r.changes)fail('تغيرت حالة الطلب',409);
    await core.log('edited',[Number(req.params.id)]);res.json({success:true,changes:r.changes});
  }catch(e){apiError(res,e);}
});
app.delete('/api/orders/:id',async(req,res)=>{
  try{
    const r=await core.run('DELETE FROM orders WHERE id=? AND paidAt IS NULL',[req.params.id]);if(!r.changes)fail('الطلب غير موجود أو مدفوع',409);
    await core.log('deleted',[Number(req.params.id)]);res.json({success:true});
  }catch(e){apiError(res,e);}
});
app.put('/api/orders/:id/assign',async(req,res)=>{
  try{
    if(req.body.assigned===true){await core.bulkAssign([Number(req.params.id)]);}
    else{
      const r=await core.run("UPDATE orders SET assignedToCourier=0,status=CASE WHEN status='out_for_delivery' THEN 'contacted' ELSE status END WHERE id=? AND paidAt IS NULL",[req.params.id]);
      if(!r.changes)fail('لا يمكن إزالة هذا الطلب من الشليح',409);
      await core.log('unassigned',[Number(req.params.id)]);
    }
    res.json({success:true,changes:1});
  }catch(e){apiError(res,e);}
});

/* ================== REPORTS ================== */
app.get('/api/reports/totals', (req, res) => {
  const status = String(req.query.status || 'all').trim();
  const region = String(req.query.region || 'all').trim();

  let sql = 'SELECT status, deliveryRegion, items, deliveryFee FROM orders';
  const params = [];
  const where = [];

  if (status !== 'all') {
    where.push('status = ?');
    params.push(status);
  }

  if (region !== 'all') {
    const regions = region.split(',').map(normalizeRegion).filter(Boolean);
    if(regions.includes('الجولان / الهضبة')) regions.push('الجولان / الهضبه','الجولان');

    if (regions.length === 1) {
      where.push('deliveryRegion = ?');
      params.push(regions[0]);
    } else if (regions.length > 1) {
      where.push(`deliveryRegion IN (${regions.map(() => '?').join(',')})`);
      params.push(...regions);
    }
  }

  if (where.length) {
    sql += ' WHERE ' + where.join(' AND ');
  }

  db.all(sql, params, (err, rows) => {
    if (err) {
      console.error('reports/totals db error:', err);
      return res.status(500).json({ error: 'DB error' });
    }

    const map = new Map();

    for (const r of (rows || [])) {
      const items = parseItems(r.items);

      for (const it of items) {
        const name = String(it.name || '').trim();
        const unitType = (it.unitType === 'bag') ? 'bag' : 'kg';
        const qty = Number(it.qty || 0);

        if (!name || !Number.isFinite(qty) || qty<=0) continue;

        const key = JSON.stringify([name,unitType]);
        map.set(key, (map.get(key) || 0) + qty);
      }
    }

    const totals = Array.from(map.entries()).map(([key, totalQty]) => {
      const [name, unitType] = JSON.parse(key);
      return { name, unitType, totalQty };
    }).sort((a, b) => a.name.localeCompare(b.name, 'ar'));

    res.json({ totals, orderCount:rows.length, grandTotal:rows.reduce((sum,r)=>sum + (r.status==='cancelled'?0:orderTotals(r).total),0) });
  });
});

/* ================== CAMPAIGNS ================== */
app.get('/api/campaigns/active', (req, res) => {
  db.all(
    `SELECT id, title, description, discountPercent, minTotal
     FROM campaigns
     WHERE active = 1
     ORDER BY id DESC`,
    [],
    (err, rows) => {
      if (err) return res.status(500).json({ success: false, error: 'DB error' });
      res.json(rows || []);
    }
  );
});

app.get('/api/campaigns', (req, res) => {
  db.all('SELECT * FROM campaigns ORDER BY id DESC', [], (err, rows) => {
    if (err) return res.status(500).json({ success: false, error: 'DB error' });
    res.json(rows || []);
  });
});

app.post('/api/campaigns', (req, res) => {
  const { title, description, discountPercent, minTotal, active } = req.body;

  if (!title || !String(title).trim()) {
    return res.status(400).json({ success: false, error: 'العنوان مطلوب' });
  }

  const now = new Date().toISOString();

  db.run(
    `INSERT INTO campaigns (title, description, discountPercent, minTotal, active, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      String(title).trim(),
      String(description || ''),
      (discountPercent === '' || discountPercent == null) ? null : Number(discountPercent),
      (minTotal === '' || minTotal == null) ? null : Number(minTotal),
      active ? 1 : 0,
      now,
      now,
    ],
    function (err) {
      if (err) return res.status(500).json({ success: false, error: 'DB error' });
      res.json({ success: true, id: this.lastID });
    }
  );
});

app.put('/api/campaigns/:id', (req, res) => {
  const id = req.params.id;
  const { title, description, discountPercent, minTotal, active } = req.body;

  if (!title || !String(title).trim()) {
    return res.status(400).json({ success: false, error: 'العنوان مطلوب' });
  }

  const now = new Date().toISOString();

  db.run(
    `UPDATE campaigns
     SET title = ?, description = ?, discountPercent = ?, minTotal = ?, active = ?, updatedAt = ?
     WHERE id = ?`,
    [
      String(title).trim(),
      String(description || ''),
      (discountPercent === '' || discountPercent == null) ? null : Number(discountPercent),
      (minTotal === '' || minTotal == null) ? null : Number(minTotal),
      active ? 1 : 0,
      now,
      id,
    ],
    function (err) {
      if (err) return res.status(500).json({ success: false, error: 'DB error' });
      res.json({ success: true, changes: this.changes });
    }
  );
});

app.delete('/api/campaigns/:id', (req, res) => {
  const id = req.params.id;

  db.run('DELETE FROM campaigns WHERE id = ?', [id], function (err) {
    if (err) return res.status(500).json({ success: false, error: 'DB error' });
    res.json({ success: true, changes: this.changes });
  });
});

/* ================== COURIER APIs ================== */
app.get('/api/courier/orders', async(req,res)=>{
  try{
    const status=req.query.status;
    const args=[];let where='WHERE assignedToCourier=1';
    if(status&&status!=='all'){where+=' AND status=?';args.push(status);}
    res.json((await core.all('SELECT * FROM orders '+where+' ORDER BY id DESC',args)).map(o=>core.orderView(o,{courier:true})));
  }catch(e){apiError(res,e);}
});
app.put('/api/courier/orders/:id/delivered',async(req,res)=>{
  try{
    const r=await core.run("UPDATE orders SET status='done',cancelReason='' WHERE id=? AND assignedToCourier=1 AND status='out_for_delivery'",[req.params.id]);
    if(!r.changes)fail('تغيرت حالة الطلب، حدّث القائمة',409);
    await core.log('delivered',[Number(req.params.id)]);res.json({success:true});
  }catch(e){apiError(res,e);}
});
app.put('/api/courier/orders/:id/cancel',async(req,res)=>{
  try{
    const reason=clean(req.body.reason,500);if(!reason)fail('اكتب سبب الإلغاء');
    const r=await core.run("UPDATE orders SET status='cancelled',cancelReason=? WHERE id=? AND assignedToCourier=1 AND status='out_for_delivery' AND paidAt IS NULL",[reason,req.params.id]);
    if(!r.changes)fail('لا يمكن إلغاء الطلب بهذه الحالة',409);
    await core.log('courier_cancelled',[Number(req.params.id)]);res.json({success:true});
  }catch(e){apiError(res,e);}
});
app.put('/api/courier/orders/:id/paid',async(req,res)=>{
  try{await core.markPaid(req.params.id,true);res.json({success:true});}catch(e){apiError(res,e);}
});

/* ================== START ================== */
core.migrate().then(()=>{
  if(!ADMIN_PASS || !COURIER_PIN || !process.env.SESSION_SECRET) console.warn('Set ADMIN_PASS, COURIER_PIN and SESSION_SECRET in the environment before deployment.');
  app.listen(PORT, '0.0.0.0', () => console.log(`Server running on port ${PORT}`));
}).catch(e=>{console.error('Database migration failed:',e.message);process.exit(1);});
