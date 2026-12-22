// Local storefront: validation, quotations, coupon accounting, and manual Telegram orders.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const IMAGE_RE=/^\/images\/(?:rank-(?:elytrum|sponsor|divine|legend|platinum|ultra|deluxe|chorus)\.svg|elytrum-(?:hero|village|cavern|forest|harbor|peaks|garden|ruins)\.jpg)$/;
const ID_RE=/^[a-z0-9][a-z0-9_-]{1,39}$/;
const clean=(v,max=300)=>String(v??'').replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max);
const money=v=>Math.round((+v||0)*100);
function createShopStore(dataDir){
 const paths={catalog:path.join(dataDir,'shop.json'),promos:path.join(dataDir,'shop_promos.json'),orders:path.join(dataDir,'shop_orders.json')};
 const read=(file,fallback)=>{try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return fallback}};
 const write=(file,value)=>{const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(value,null,2));fs.renameSync(tmp,file)};
 let catalog=read(paths.catalog,{currency:{name:'Элитрики',basePriceKopecks:100,newYearEnabled:true,newYearPriceKopecks:50},products:[]});
 let promos=read(paths.promos,[]),orders=read(paths.orders,[]);
 const persist=()=>{write(paths.catalog,catalog);write(paths.promos,promos);write(paths.orders,orders)};
 const getPublic=()=>({products:catalog.products.filter(x=>x.enabled).sort((a,b)=>a.order-b.order).map(x=>({...x})),currency:{name:catalog.currency.name,basePriceKopecks:catalog.currency.basePriceKopecks,newYearEnabled:catalog.currency.newYearEnabled,newYearPriceKopecks:catalog.currency.newYearPriceKopecks}});
 function resolve(kind,id,amount){
  if(kind==='rank'){
   const product=catalog.products.find(x=>x.id===id&&x.enabled);if(!product)throw Object.assign(new Error('Привилегия временно недоступна'),{code:404});
   return{kind,id:product.id,name:product.name,qty:1,unitKopecks:product.priceKopecks,baseKopecks:product.priceKopecks};
  }
  if(kind==='elytrik'){
   const qty=Number(amount);if(!Number.isSafeInteger(qty)||qty<1||qty>100000)throw Object.assign(new Error('Количество Элитриков: от 1 до 100 000'),{code:400});
   const unit=catalog.currency.newYearEnabled?catalog.currency.newYearPriceKopecks:catalog.currency.basePriceKopecks;
   return{kind,id:'elytrik',name:catalog.currency.name,qty,unitKopecks:unit,baseKopecks:unit*qty,regularKopecks:catalog.currency.basePriceKopecks*qty};
  }
  throw Object.assign(new Error('Неизвестный тип товара'),{code:400});
 }
 function quote({kind,id,amount,code,player:playerValue}){
  const item=resolve(kind,id,amount),codeNorm=clean(code,32).toUpperCase();let promo=null,discountKopecks=0;
  if(codeNorm){
   const p=promos.find(x=>x.code===codeNorm);const now=Date.now();
   const start=p&&p.startsAt?Date.parse(p.startsAt):0,end=p&&p.endsAt?Date.parse(p.endsAt):0;
   const used=p?orders.filter(o=>o.promoCode===p.code&&o.status!=='cancelled').length:0;
   const player=clean(playerValue,16).toLowerCase();
   const already=player&&orders.some(o=>o.promoCode===codeNorm&&o.player.toLowerCase()===player&&o.status!=='cancelled');
   if(!p||!p.enabled)throw Object.assign(new Error('Промокод не найден или отключён'),{code:400});
   if(start&&(!Number.isFinite(start)||now<start))throw Object.assign(new Error('Промокод ещё не начал действовать'),{code:400});
   if(end&&(!Number.isFinite(end)||now>end))throw Object.assign(new Error('Срок действия промокода закончился'),{code:400});
   if(p.maxUses>0&&used>=p.maxUses)throw Object.assign(new Error('Лимит применений промокода исчерпан'),{code:400});
   if(p.onePerPlayer&&already)throw Object.assign(new Error('Этот промокод уже использован для указанного ника'),{code:400});
   if(p.scope!=='both'&&p.scope!==(kind==='rank'?'rank':'elytrik'))throw Object.assign(new Error('Промокод не подходит для этого товара'),{code:400});
   if(p.minKopecks&&item.baseKopecks<p.minKopecks)throw Object.assign(new Error('Не достигнута минимальная сумма для промокода'),{code:400});
   discountKopecks=p.kind==='percent'?Math.floor(item.baseKopecks*Math.min(100,p.value)/100):Math.min(item.baseKopecks,money(p.value));
   promo={code:p.code,kind:p.kind,value:p.value};
  }
  return{...item,code:codeNorm,unitPriceKopecks:item.unitKopecks,subtotalKopecks:item.baseKopecks,discountKopecks,totalKopecks:Math.max(0,item.baseKopecks-discountKopecks),promo};
 }
 function adminData(){
  const products=catalog.products.map(x=>({...x}));
  const coupons=promos.map(p=>({...p,used:orders.filter(o=>o.promoCode===p.code&&o.status!=='cancelled').length}));
  return{products,coupons,orders:orders.slice().sort((a,b)=>b.createdAt-a.createdAt).slice(0,300),currency:{...catalog.currency},metrics:{orders:orders.length,pending:orders.filter(o=>o.status==='pending').length,revenueKopecks:orders.filter(o=>['paid','fulfilled'].includes(o.status)).reduce((s,o)=>s+o.totalKopecks,0),products:products.length,coupons:coupons.length}};
 }
 function saveProduct(b){
  const id=clean(b.id,40).toLowerCase(),name=clean(b.name,40),description=clean(b.description,240),image=clean(b.image,100),priceKopecks=Number(b.priceKopecks),order=Math.max(0,Math.min(999,Math.floor(+b.order||0)));
  if(!ID_RE.test(id))throw Object.assign(new Error('ID: латиница, цифры, дефис или подчёркивание'),{code:400});
  if(name.length<2||!Number.isSafeInteger(priceKopecks)||priceKopecks<0||priceKopecks>100000000)throw Object.assign(new Error('Укажите название и цену от 0 до 1 000 000 ₽'),{code:400});
  if(!IMAGE_RE.test(image))throw Object.assign(new Error('Выберите изображение из галереи ElytrumMC'),{code:400});
  const rec={id,name,description:description||'Уточните состав привилегии у продавца перед оплатой.',image,priceKopecks,enabled:b.enabled!==false,order};
  const i=catalog.products.findIndex(x=>x.id===id);if(i<0&&catalog.products.length>=100)throw Object.assign(new Error('Каталог ограничен 100 позициями'),{code:400});
  if(i<0)catalog.products.push(rec);else catalog.products[i]=rec;write(paths.catalog,catalog);return rec;
 }
 function deleteProduct(id){const i=catalog.products.findIndex(x=>x.id===id);if(i<0)throw Object.assign(new Error('Товар не найден'),{code:404});catalog.products.splice(i,1);write(paths.catalog,catalog);return{ok:true}}
 function savePromo(b){
  const code=clean(b.code,32).toUpperCase(),kind=b.kind==='fixed'?'fixed':'percent',scope=['rank','elytrik','both'].includes(b.scope)?b.scope:'both',value=Number(b.value),maxUses=Math.max(0,Math.min(100000,Math.floor(+b.maxUses||0))),minKopecks=Math.max(0,Math.min(100000000,money(b.minPrice||0))),startsAt=clean(b.startsAt,30),endsAt=clean(b.endsAt,30);
  if(!/^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(code))throw Object.assign(new Error('Код: 3–32 символа, латиница, цифры, _ или -'),{code:400});
  if(!Number.isFinite(value)||value<=0||(kind==='percent'&&value>100)||(kind==='fixed'&&value>1000000))throw Object.assign(new Error(kind==='percent'?'Скидка должна быть от 1 до 100%':'Сумма скидки должна быть больше 0'),{code:400});
  for(const d of [startsAt,endsAt])if(d&&(!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d)?$/.test(d)||!Number.isFinite(Date.parse(d))))throw Object.assign(new Error('Некорректная дата действия'),{code:400});
  if(startsAt&&endsAt&&Date.parse(startsAt)>Date.parse(endsAt))throw Object.assign(new Error('Начало действия позже окончания'),{code:400});
  const old=promos.find(x=>x.code===code),rec={code,kind,value:kind==='percent'?Math.round(value*100)/100:Math.round(value*100)/100,scope,enabled:b.enabled===true,maxUses,used:0,minKopecks,onePerPlayer:b.onePerPlayer===true,startsAt,endsAt,note:clean(b.note,100)};
  if(old)rec.used=orders.filter(o=>o.promoCode===code&&o.status!=='cancelled').length;
  if(!old&&promos.length>=500)throw Object.assign(new Error('Лимит промокодов — 500'),{code:400});
  promos=promos.filter(x=>x.code!==code).concat(rec).sort((a,b)=>a.code.localeCompare(b.code));write(paths.promos,promos);return rec;
 }
 function deletePromo(code){const i=promos.findIndex(x=>x.code===clean(code,32).toUpperCase());if(i<0)throw Object.assign(new Error('Промокод не найден'),{code:404});promos.splice(i,1);write(paths.promos,promos);return{ok:true}}
 function updateCurrency(b){
  const base=Number(b.basePriceKopecks),sale=Number(b.newYearPriceKopecks);
  if(!Number.isSafeInteger(base)||base<1||base>100000||!Number.isSafeInteger(sale)||sale<1||sale>base)throw Object.assign(new Error('Цена Элитрика должна быть от 0,01 ₽, цена акции — не выше обычной'),{code:400});
  catalog.currency={name:'Элитрики',basePriceKopecks:base,newYearEnabled:b.newYearEnabled===true,newYearPriceKopecks:sale};write(paths.catalog,catalog);return{...catalog.currency};
 }
 function createOrder(b){
  const player=clean(b.player,16);if(!/^[A-Za-z0-9_]{3,16}$/.test(player))throw Object.assign(new Error('Введите игровой ник (3–16 символов)'),{code:400});
  const q=quote({...b,player});const id='EMC-'+new Date().toISOString().slice(2,10).replace(/-/g,'')+'-'+crypto.randomBytes(3).toString('hex').toUpperCase();
  const row={id,createdAt:Date.now(),updatedAt:Date.now(),player,kind:q.kind,productId:q.id,productName:q.name,quantity:q.qty,unitPriceKopecks:q.unitPriceKopecks,subtotalKopecks:q.subtotalKopecks,discountKopecks:q.discountKopecks,totalKopecks:q.totalKopecks,promoCode:q.code||'',status:'pending',note:''};
  orders.push(row);if(orders.length>10000)orders=orders.slice(-9000);write(paths.orders,orders);return{order:{...row},quote:q};
 }
 function setOrderStatus(b,actor){
  const row=orders.find(o=>o.id===b.id);if(!row)throw Object.assign(new Error('Заказ не найден'),{code:404});
  if(!['pending','paid','fulfilled','cancelled'].includes(b.status))throw Object.assign(new Error('Неизвестный статус заказа'),{code:400});
  row.status=b.status;row.updatedAt=Date.now();row.updatedBy=clean(actor,24);row.note=clean(b.note,160);write(paths.orders,orders);return{...row};
 }
 return{getPublic,quote,createOrder,adminData,saveProduct,deleteProduct,savePromo,deletePromo,updateCurrency,setOrderStatus};
}
module.exports={createShopStore};
