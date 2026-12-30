// Shared storefront policy and historic-order totals.
window.Shop = {
  policy:{minOrder:200,deliveryFee:40,freeFrom:300,accepting:true},
  async load(){
    const response=await fetch('/api/shop-settings',{cache:'no-store'});
    if(!response.ok)throw new Error('تعذّر تحميل سياسة التوصيل');
    this.policy=await response.json();return this.policy;
  },
  money(items){return Math.round((Array.isArray(items)?items:[]).reduce((n,i)=>n+(Number(i.price)||0)*(Number(i.qty)||0),0));},
  orderTotal(order){
    const subtotal=this.money(order.items);
    const delivery=order.deliveryFee!=null?Number(order.deliveryFee):(subtotal>=300?0:40);
    return {subtotal,delivery,total:subtotal+delivery};
  },
  normalize(value){return String(value??'').normalize('NFKC').toLowerCase().replace(/[\u064b-\u065f\u0670\u0640]/g,'').replace(/[أإآٱ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه').replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).trim();},
  mapLink(order){
    const query=order.locationLat!=null&&order.locationLng!=null?order.locationLat+','+order.locationLng:(order.address||'')+', '+(order.country||'')+', Israel';
    return 'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(query);
  },
  id(){return globalThis.crypto?.randomUUID?.()||Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');},
  async api(url,method='GET',body){
    const res=await fetch(url,{method,credentials:'same-origin',cache:'no-store',...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
    const data=await res.json().catch(()=>({}));
    if(!res.ok){const e=new Error(data.error||'تعذّر تنفيذ العملية');e.status=res.status;throw e;}
    return data;
  }
};
