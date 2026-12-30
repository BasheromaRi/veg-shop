// DOM-independent test of the existing admin page's real inline selection logic.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
test('town selection sends only eligible visible orders, excluding old and assigned orders',async()=>{
  const rows=[
    {id:1,country:'حيفا',status:'new',assignedToCourier:0},
    {id:2,country:'حيفا',status:'contacted',assignedToCourier:0},
    {id:3,country:'حيفا',status:'done',assignedToCourier:1},
    {id:4,country:'الناصرة',status:'new',assignedToCourier:0},
    {id:5,country:'حيفا',status:'cancelled',assignedToCourier:0},
    {id:6,country:'حيفا',status:'out_for_delivery',assignedToCourier:1}
  ].map(o=>({...o,name:'test',phone:'0501111111',items:[{name:'test',price:25,qty:8}],deliveryFee:40,deliveryRegion:o.country}));
  const elements=new Map(),calls=[];
  const node=()=>({value:'',textContent:'',innerHTML:'',disabled:false,addEventListener(){},querySelectorAll(){return []},replaceChildren(...opts){this.options=opts;this.value=opts[0].value},classList:{add(){},remove(){},toggle(){}}});
  const document={getElementById(id){if(!elements.has(id))elements.set(id,node());return elements.get(id);},querySelectorAll(){return []}};
  const context=vm.createContext({document,console,URLSearchParams,Option:function(text,value){this.text=text;this.value=value;},location:{search:'?town='+encodeURIComponent('حيفا')},confirm:()=>true,alert:()=>{},fetch:async(url,options={})=>{
    if(url.includes('/bulk-assign')){
      const ids=JSON.parse(options.body).ids;calls.push(ids);
      for(const o of rows)if(ids.includes(o.id)){o.assignedToCourier=1;o.status='out_for_delivery';}
      return {ok:true,json:async()=>({changes:ids.length})};
    }
    return {ok:true,json:async()=>url.includes('/api/products')?[]:rows};
  }});
  context.window=context;
  vm.runInContext(fs.readFileSync('public/shop-policy.js','utf8'),context);
  const html=fs.readFileSync('public/admin/orders.html','utf8');
  const script=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
  vm.runInContext(script,context);
  await new Promise(r=>setImmediate(r));
  assert.equal(document.getElementById('townFilter').value,'حيفا');
  document.getElementById('selectVisible').onclick();
  assert.equal(document.getElementById('selectedCount').textContent,'2 طلب محدد');
  assert.match(document.getElementById('selectedMoney').textContent,/480/);
  assert.equal(document.getElementById('sendBulk').disabled,false);
  await document.getElementById('sendBulk').onclick();
  assert.deepEqual(calls[0],[1,2].sort((a,b)=>b-a));
  assert.equal(rows[3].status,'new');
  assert.equal(rows[4].status,'cancelled');
  assert.match(document.getElementById('bulkMessage').textContent,/2 طلب/);
});
