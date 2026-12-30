'use strict';
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const money=n=>'₪'+Math.round(Number(n)||0).toLocaleString('en-US');
const fmt=n=>Number(Number(n||0).toFixed(2));
const date=x=>x?new Date(x).toLocaleString('ar-IL',{timeZone:'Asia/Jerusalem',dateStyle:'short',timeStyle:'short'}):'—';
const monthOf=x=>x?new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jerusalem',year:'numeric',month:'2-digit'}).format(new Date(x)):'';
const day=x=>x?new Date(x).toLocaleDateString('en-CA',{timeZone:'Asia/Jerusalem'}):'';
const names={new:'جديد',contacted:'تم التواصل',out_for_delivery:'قيد التوصيل',done:'تم التسليم',cancelled:'ملغي'};
const actions={bulk_assign:'إرسال للشليح',unassigned:'إزالة من الشليح',packed:'تم التجهيز',unpacked:'إلغاء التجهيز',manual_order:'طلب يدوي',web_order:'طلب من الموقع',cash_received:'تسجيل دفع',cash_reversed:'إلغاء تسجيل الدفع',settings_changed:'تغيير الإعدادات',product_cost_stock:'تعديل جرد وتكلفة',edited:'تعديل طلب',deleted:'حذف طلب',delivered:'تم التسليم',courier_cancelled:'إلغاء من الشليح'};
let orders=[],products=[],activity=[],active='overview',busy=false,manualSignature='',manualToken='';
const empty=text=>'<div class="empty">'+esc(text)+'</div>';
const total=o=>Shop.orderTotal(o).total;
const open=o=>!['done','cancelled'].includes(o.status);
const eligible=o=>['new','contacted'].includes(o.status||'new')&&!Number(o.assignedToCourier);
const unit=i=>i.unitType==='bag'?'كيس':'كغم';
const sum=(data,fn)=>data.reduce((n,x)=>n+fn(x),0);
function msg(text,error=false){$('msg').className='msg'+(error?' error':'');$('msg').textContent=text;}
function selectOptions(el,values,label){const previous=el.value;el.replaceChildren(new Option(label,''),...values.map(v=>new Option(v,v)));if(values.includes(previous))el.value=previous;}
const unique=(key)=>[...new Set(orders.map(o=>String(o[key]||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ar'));
function metric(label,value,extra='',cls=''){return '<div class="metric '+cls+'"><span>'+esc(label)+'</span><strong>'+esc(value)+'</strong><small>'+esc(extra)+'</small></div>';}
function openTab(key){
  active=key;document.querySelectorAll('.tab-panel').forEach(el=>el.hidden=el.id!==key);
  document.querySelectorAll('.tab').forEach(b=>b.classList.toggle('active',b.dataset.tab===key));
  if(key==='packing')renderPacking();
  if(key==='customers')renderCustomers();
  if(key==='money')renderMoney();
  if(key==='stock')renderStock();
  if(key==='log')renderLog();
}
document.querySelectorAll('.tab').forEach(b=>b.onclick=()=>{msg('');openTab(b.dataset.tab);});
async function load(){
  if(busy)return;busy=true;$('refresh').disabled=true;
  try{
    const [os,ps,log,policy]=await Promise.all([Shop.api('/api/orders'),Shop.api('/api/products'),Shop.api('/api/operations/log'),Shop.load()]);
    orders=os;products=ps;activity=log;
    selectOptions($('packTown'),unique('country'),'كل البلدان');selectOptions($('packRegion'),unique('deliveryRegion'),'كل المناطق');
    for(const k of ['minOrder','deliveryFee','freeFrom'])$('settingsForm').elements[k].value=policy[k];
    $('settingsForm').elements.accepting.checked=policy.accepting;
    if(!$('manualItems').children.length)addManualRow();
    renderOverview();openTab(active);manualTotal();
  }catch(e){if(e.status===401){location.href='/login.html';return;}msg(e.message,true);}
  finally{busy=false;$('refresh').disabled=false;}
}
$('refresh').onclick=()=>{msg('');load();};
function renderOverview(){
  const pending=orders.filter(eligible);
  const delivery=orders.filter(o=>o.status==='out_for_delivery');
  const paidToday=orders.filter(o=>o.paidAt&&day(o.paidAt)===day(Date.now()));
  const newToday=orders.filter(o=>day(o.createdAt)===day(Date.now())&&o.status!=='cancelled');
  $('metrics').innerHTML=metric('طلبات اليوم',newToday.length)+metric('بانتظار الشليح',pending.length)+metric('قيد التوصيل',delivery.length,money(sum(delivery,total))+' متوقعة')+metric('تحصيل اليوم',money(sum(paidToday,o=>Number(o.paidAmount||0))),'دفعات مسجّلة','cash');
  const towns=new Map();pending.forEach(o=>{const key=o.country||'بدون بلد';const a=towns.get(key)||[];a.push(o);towns.set(key,a);});
  $('towns').innerHTML=[...towns].sort((a,b)=>b[1].length-a[1].length).map(([name,os])=>'<a class="town-card" href="/admin/orders?town='+encodeURIComponent(name)+'"><b>'+esc(name)+'</b><small>'+os.length+' طلب · '+money(sum(os,total))+'</small><div style="font-size:13px;color:#26744a;margin-top:7px">اختيار الطلبات ←</div></a>').join('')||empty('لا توجد طلبات بانتظار الإرسال.');
  $('recent').innerHTML=orders.filter(o=>o.status==='new').slice(0,6).map(o=>'<div class="row"><div><strong>#'+o.id+' · '+esc(o.name)+'</strong><small>'+esc(o.country)+' · '+date(o.createdAt)+'</small></div><span class="amt">'+money(total(o))+'</span></div>').join('')||empty('لا توجد طلبات جديدة.');
  const groups=new Map();orders.filter(open).forEach(o=>{if(!o.phone)return;const k=Shop.normalize(o.phone).replace(/\D/g,'');groups.set(k,(groups.get(k)||0)+1);});
  const repeated=[...groups.values()].filter(n=>n>1).length;
  $('alerts').innerHTML=[
    ['غير مجهّزة',orders.filter(o=>open(o)&&!o.packedAt).length,'packing'],
    ['سلّمت ولم يُسجّل الدفع',orders.filter(o=>o.status==='done'&&!o.paidAt).length,'money'],
    ['أرقام لها أكثر من طلب مفتوح',repeated,'customers']
  ].map(([l,n,k])=>'<div class="row"><div><strong>'+esc(l)+'</strong><small>'+n+' للمراجعة</small></div><button class="btn soft" data-go="'+k+'">عرض</button></div>').join('');
}
$('alerts').onclick=e=>{const b=e.target.closest('[data-go]');if(b)openTab(b.dataset.go);};
for(const key of ['packTown','packRegion','packStatus','packDone'])$(key).onchange=renderPacking;
function renderPacking(){
  const data=orders.filter(o=>open(o)&&(!$('packTown').value||o.country===$('packTown').value)&&(!$('packRegion').value||o.deliveryRegion===$('packRegion').value)&&($('packStatus').value==='all'||o.status===$('packStatus').value)&&($('packDone').value==='all'||($('packDone').value==='packed'?!!o.packedAt:!o.packedAt)));
  $('packTitle').textContent=data.length+' طلب · '+money(sum(data,total))+' · '+($('packTown').value||'كل البلدان');
  const map=new Map();for(const o of data)for(const i of o.items){const key=i.name+'|'+unit(i);const item=map.get(key)||{name:i.name,unit:unit(i),qty:0};item.qty+=Number(i.qty)||0;map.set(key,item);}
  $('packTotals').innerHTML=[...map.values()].sort((a,b)=>a.name.localeCompare(b.name,'ar')).map(i=>'<div class="row"><strong>'+esc(i.name)+'</strong><span class="amt">'+fmt(i.qty)+' '+esc(i.unit)+'</span></div>').join('')||empty('لا توجد كميات للتجهيز.');
  $('packOrders').innerHTML=data.map(o=>'<div class="row"><div><strong>#'+o.id+' · '+esc(o.name)+'</strong><small>'+esc(o.country)+' · '+esc(o.deliveryRegion||'')+'</small><small>'+o.items.map(i=>esc(i.name)+' '+fmt(i.qty)+' '+unit(i)).join('، ')+'</small></div><button class="btn '+(o.packedAt?'soft':'primary')+' no-print" data-pack="'+o.id+'" data-packed="'+(!o.packedAt)+'">'+(o.packedAt?'✓ مجهّز':'تم التجهيز')+'</button></div>').join('')||empty('لا توجد طلبات بهذه الفلترة.');
}
$('packOrders').onclick=async e=>{const b=e.target.closest('[data-pack]');if(!b)return;b.disabled=true;try{await Shop.api('/api/orders/'+b.dataset.pack+'/packed','PUT',{packed:b.dataset.packed==='true'});msg('تم حفظ حالة التجهيز.');await load();}catch(e){msg(e.message,true);b.disabled=false;}};
function addManualRow(){
  const row=document.createElement('div');row.className='line manual-row';
  const select=document.createElement('select');select.setAttribute('aria-label','المنتج');
  select.append(new Option('اختر منتجًا',''),...products.filter(p=>p.available).map(p=>new Option(p.name+' — '+money(p.price)+' / '+unit(p),p.id)));
  const qty=document.createElement('input');qty.type='number';qty.min='1';qty.max='9999';qty.step='1';qty.value='1';qty.setAttribute('aria-label','الكمية');
  const remove=document.createElement('button');remove.type='button';remove.className='btn danger';remove.textContent='حذف';
  select.onchange=()=>{const product=products.find(p=>p.id===Number(select.value));qty.step=qty.min=String(product?.qtyStep||1);qty.value=qty.min;manualTotal();};
  qty.oninput=manualTotal;remove.onclick=()=>{row.remove();manualTotal();};row.append(select,qty,remove);$('manualItems').append(row);
}
$('addManual').onclick=addManualRow;
function manualItems(){
  return [...$('manualItems').querySelectorAll('.manual-row')].map(row=>{
    const p=products.find(p=>p.id===Number(row.querySelector('select').value));return p?{id:p.id,price:p.price,qty:Number(row.querySelector('input').value)}:null;
  }).filter(Boolean);
}
function manualTotal(){const sub=Shop.money(manualItems());const fee=sub>=Shop.policy.freeFrom?0:Shop.policy.deliveryFee;$('manualSum').textContent='البضاعة '+money(sub)+' + التوصيل '+money(fee)+' = '+money(sub+fee);}
$('manualForm').onsubmit=async e=>{
  e.preventDefault();const b=$('saveManual');if(b.disabled)return;
  const body=Object.fromEntries(new FormData(e.currentTarget));body.whatsappConsent=e.currentTarget.elements.whatsappConsent.checked;body.items=manualItems();
  if(!body.items.length||new Set(body.items.map(i=>i.id)).size!==body.items.length){msg('اختر منتجات مختلفة وأدخل الكميات.',true);return;}
  const signature=JSON.stringify(body);if(signature!==manualSignature){manualSignature=signature;manualToken=Shop.id();}body.requestId=manualToken;
  b.disabled=true;try{const result=await Shop.api('/api/orders/manual','POST',body);e.target.reset();$('manualItems').replaceChildren();addManualRow();manualSignature='';manualTotal();msg('✓ تم تسجيل الطلب رقم #'+result.orderId);await load();}catch(e){msg(e.message,true);}finally{b.disabled=false;}
};
$('customerSearch').oninput=renderCustomers;
function renderCustomers(){
  const q=Shop.normalize($('customerSearch').value);const map=new Map();
  for(const o of orders){if(!o.phone)continue;const key=Shop.normalize(o.phone).replace(/\D/g,'');if(!key)continue;const arr=map.get(key)||[];arr.push(o);map.set(key,arr);}
  const groups=[...map.values()].filter(g=>Shop.normalize(g[0].name+' '+g[0].phone+' '+g[0].country).includes(q));
  $('customerList').innerHTML=groups.map(g=>{const o=g[0];const count=g.filter(open).length;return '<details class="row" style="display:block"><summary style="cursor:pointer"><strong>'+esc(o.name)+'</strong> · '+esc(o.country)+' <span class="tag">'+g.length+' طلب</span> '+(count>1?'<span class="tag warn">'+count+' طلب مفتوح</span>':'')+'<small dir="ltr">'+esc(o.phone)+'</small></summary><div class="list" style="margin-top:12px">'+g.map(x=>'<div class="row"><div><strong>#'+x.id+' · '+esc(names[x.status]||x.status)+'</strong><small>'+date(x.createdAt)+'</small></div><span class="amt">'+money(total(x))+'</span></div>').join('')+'</div><button class="btn soft" data-customer="'+o.id+'" style="margin-top:10px">طلب جديد لنفس الزبون</button></details>';}).join('')||empty('لا توجد نتائج.');
}
$('customerList').onclick=e=>{const b=e.target.closest('[data-customer]');if(!b)return;const o=orders.find(x=>x.id===Number(b.dataset.customer));if(!o)return;for(const key of ['name','phone','phone2','country','address','deliveryRegion'])$('manualForm').elements[key].value=o[key]||'';openTab('manual');};
$('month').value=monthOf(Date.now());$('month').onchange=renderMoney;$('allMonths').onclick=()=>{$('month').value='';renderMoney();};
function renderMoney(){
  const m=$('month').value;const inMonth=(x)=>!m||monthOf(x)===m;
  const sales=orders.filter(o=>o.status!=='cancelled'&&inMonth(o.createdAt));
  const paid=orders.filter(o=>o.paidAt&&inMonth(o.paidAt));
  const unpaid=sales.filter(o=>o.status==='done'&&!o.paidAt);
  const goods=sales.filter(o=>o.status==='done').flatMap(o=>o.items);
  const covered=goods.filter(i=>i.cost!=null&&Number.isFinite(Number(i.cost)));
  const margin=sum(covered,i=>(Number(i.price)-Number(i.cost))*Number(i.qty));
  $('moneyStats').innerHTML=metric('قيمة الطلبات',money(sum(sales,total)),sales.length+' طلب')+metric('التوصيل',money(sum(sales,o=>Shop.orderTotal(o).delivery)))+metric('تحصيل مسجّل',money(sum(paid,o=>Number(o.paidAmount||0))),paid.length+' دفعة','cash')+metric('هامش البضاعة المسلّمة',money(margin),'للمنتجات ذات التكلفة المسجلة فقط');
  $('costNote').textContent='التكلفة محفوظة في '+covered.length+' من '+goods.length+' بنود مسلّمة. '+(goods.length!==covered.length?'الهامش جزئي، وليس صافي الربح.':'الهامش قبل المصاريف.');
  $('unpaid').innerHTML=unpaid.map(o=>'<div class="row"><div><strong>#'+o.id+' · '+esc(o.name)+'</strong><small>'+esc(o.country)+' · '+money(total(o))+'</small></div><button class="btn primary" data-paid="'+o.id+'">تسجيل المبلغ</button></div>').join('')||empty('لا توجد طلبات مسلّمة بلا تسجيل دفع ضمن الفترة.');
  $('paidList').innerHTML=paid.map(o=>'<div class="row"><div><strong>#'+o.id+' · '+esc(o.name)+'</strong><small>'+date(o.paidAt)+' · '+money(o.paidAmount)+'</small></div><button class="btn danger" data-unpaid="'+o.id+'">إلغاء التسجيل</button></div>').join('')||empty('لا توجد دفعات في الفترة.');
}
async function paymentAction(e,undo){
  const b=e.target.closest(undo?'[data-unpaid]':'[data-paid]');if(!b)return;
  const id=Number(undo?b.dataset.unpaid:b.dataset.paid),o=orders.find(x=>x.id===id);
  if(!confirm(undo?'هل تريد إلغاء تسجيل الدفعة؟':'تأكيد استلام '+money(total(o))+' نقدًا بالفعل؟'))return;
  b.disabled=true;try{await Shop.api('/api/orders/'+id+'/'+(undo?'unpaid':'paid'),'PUT',{});msg('تم تحديث سجل الدفع.');await load();}catch(e){msg(e.message,true);b.disabled=false;}
}
$('unpaid').onclick=e=>paymentAction(e,false);$('paidList').onclick=e=>paymentAction(e,true);
$('stockSearch').oninput=renderStock;
function renderStock(){
  const q=Shop.normalize($('stockSearch').value);
  $('stockList').innerHTML=products.filter(p=>Shop.normalize(p.name).includes(q)).map(p=>'<div class="stock-row" data-id="'+p.id+'"><strong>'+esc(p.name)+'<small class="muted" style="display:block">'+money(p.price)+' / '+unit(p)+'</small></strong><label class="field">التكلفة للوحدة ₪<input type="number" min="0" step=".01" data-cost value="'+esc(p.cost??'')+'"></label><label class="field">الجرد ('+unit(p)+')<input type="number" min="0" step=".01" data-stock value="'+esc(p.stockQty??'')+'"></label><button type="button" class="btn primary" data-stock-save>حفظ</button></div>').join('')||empty('لا توجد منتجات.');
}
$('stockList').onclick=async e=>{
  const b=e.target.closest('[data-stock-save]');if(!b)return;const row=b.closest('[data-id]');const value=key=>{const i=row.querySelector(key);return i.value===''?null:Number(i.value);};
  b.disabled=true;try{await Shop.api('/api/products/'+row.dataset.id+'/business','PUT',{cost:value('[data-cost]'),stockQty:value('[data-stock]')});msg('تم حفظ الجرد والتكلفة.');const p=products.find(x=>x.id===Number(row.dataset.id));if(p){p.cost=value('[data-cost]');p.stockQty=value('[data-stock]');}}catch(e){msg(e.message,true);}finally{b.disabled=false;}
};
$('settingsForm').onsubmit=async e=>{e.preventDefault();const f=e.currentTarget;const b=f.querySelector('button');b.disabled=true;try{const settings={minOrder:Number(f.elements.minOrder.value),deliveryFee:Number(f.elements.deliveryFee.value),freeFrom:Number(f.elements.freeFrom.value),accepting:f.elements.accepting.checked};Shop.policy=await Shop.api('/api/shop-settings','PUT',settings);msg('✓ تم حفظ الإعدادات.');manualTotal();}catch(e){msg(e.message,true);}finally{b.disabled=false;}};
function renderLog(){
  $('activityList').innerHTML=activity.map(x=>'<div class="row"><div><strong>'+esc(actions[x.action]||(x.action.startsWith('status_')?'تغيير الحالة: '+(names[x.action.slice(7)]||x.action):x.action))+'</strong><small>'+date(x.createdAt)+' · '+esc(x.orderIds||'')+'</small></div></div>').join('')||empty('لا توجد عمليات مسجّلة بعد.');
}
load();
