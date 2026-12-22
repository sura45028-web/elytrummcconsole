/* Public storefront controller. Purchases are saved as pending and confirmed manually in Telegram. */
(()=>{
 const host=document.querySelector('#shop'),root=host&&host.shadowRoot;if(!root)return;
 const $=s=>root.querySelector(s),grid=$('#grid'),status=$('#shopPromoStatus'),note=$('#shopOrderNote');
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const money=k=>(Math.max(0,+k||0)/100).toLocaleString('ru-RU',{minimumFractionDigits:k%100?2:0,maximumFractionDigits:2})+' ₽';
 let products=[],currency={basePriceKopecks:100,newYearEnabled:true,newYearPriceKopecks:50},couponChecked=false,productPreviewId=0,currencyPreviewId=0;
 const api=async(path,data)=>{const r=await fetch('/api/shop/'+path,{method:data?'POST':'GET',headers:data?{'Content-Type':'application/json'}:{},body:data?JSON.stringify(data):undefined});let j={};try{j=await r.json()}catch{}if(!r.ok)throw new Error(j.error||'Ошибка запроса');return j};
 function nick(){const v=$('#nick').value.trim();if(!/^[A-Za-z0-9_]{3,16}$/.test(v)){status.textContent='Сначала укажите корректный игровой ник выше.';status.className='bad';$('#nick').focus();return''}return v}
 function coupon(){return $('#shopPromo').value.trim().toUpperCase()}
 const palette=['#d084ff','#5fe0a8','#72e984','#ffd84a','#ffae3d','#ff4fa8','#3df0c8','#c4b5d6','#73b8ff','#fb8c6a'];
 function colorFor(p,i){const m={elytrum:'#d084ff',sponsor:'#5fe0a8',divine:'#72e984',legend:'#ffd84a',platinum:'#ffae3d',ultra:'#ff4fa8',deluxe:'#3df0c8',chorus:'#c4b5d6'};return m[p.id]||palette[i%palette.length]}
 function render(){
  const q=$('#shopSearch').value.trim().toLowerCase(),sort=$('#shopSort').value;
  let shown=products.filter(p=>(p.name+' '+p.description).toLowerCase().includes(q));
  if(sort==='price-up')shown.sort((a,b)=>a.priceKopecks-b.priceKopecks);else if(sort==='price-down')shown.sort((a,b)=>b.priceKopecks-a.priceKopecks);else if(sort==='name')shown.sort((a,b)=>a.name.localeCompare(b.name,'ru'));else shown.sort((a,b)=>a.order-b.order);
  $('#shopCount').textContent=shown.length+' из '+products.length+' привилегий';
  grid.innerHTML=shown.length?shown.map((p,i)=>'<article class="store-rank-card" style="--rank-color:'+colorFor(p,i)+'"><div class="store-rank-art"><img src="'+esc(p.image)+'" alt="Арт привилегии '+esc(p.name)+'" loading="lazy" decoding="async"><span>НАВСЕГДА</span></div><div class="store-rank-info"><h3>'+esc(p.name)+'</h3><p>'+esc(p.description)+'</p><div class="store-price-row"><div><strong data-store-price="'+esc(p.id)+'">'+money(p.priceKopecks)+'</strong><small data-store-discount="'+esc(p.id)+'"></small></div><small>разовая оплата</small></div><a class="buy" href="#" data-shop-product="'+esc(p.id)+'">Заказать через Telegram <span>→</span></a></div></article>').join(''):'<div class="store-empty">По вашему запросу ничего не найдено. Измените поиск или проверьте позже.</div>';
  applyPromoPreview();
 }
 async function applyPromoPreview(){
  const code=coupon(),player=$('#nick').value.trim(),n=++productPreviewId;
  if(!code){grid.querySelectorAll('[data-store-price]').forEach(el=>{const p=products.find(x=>x.id===el.dataset.storePrice);if(p)el.textContent=money(p.priceKopecks)});grid.querySelectorAll('[data-store-discount]').forEach(el=>el.textContent='');updateCurrencyTotal();return}
  grid.querySelectorAll('[data-store-price]').forEach(el=>{const p=products.find(x=>x.id===el.dataset.storePrice);if(p)el.textContent=money(p.priceKopecks)});grid.querySelectorAll('[data-store-discount]').forEach(el=>el.textContent='');
  await Promise.all(products.map(async p=>{try{const r=await api('quote',{kind:'rank',id:p.id,player,code}),q=r.quote;if(n!==productPreviewId)return;const el=grid.querySelector('[data-store-price="'+CSS.escape(p.id)+'"]'),disc=grid.querySelector('[data-store-discount="'+CSS.escape(p.id)+'"]');if(el)el.textContent=money(q.totalKopecks);if(disc)disc.textContent=q.discountKopecks?'− '+money(q.discountKopecks):''}catch{}}));
  if(n===productPreviewId)updateCurrencyTotal();
 }
 async function updateCurrencyTotal(){const qty=Math.max(1,Math.min(100000,Math.floor(+$('#elytrikAmount').value||1))),unit=currency.newYearEnabled?currency.newYearPriceKopecks:currency.basePriceKopecks,base=unit*qty;$('#elytrikTotal').textContent=money(base);const code=coupon(),player=$('#nick').value.trim(),seq=++currencyPreviewId;$('#elytrikPriceNote').textContent=currency.newYearEnabled?'Акционная цена '+money(unit)+' / Элитрик · обычная цена '+money(currency.basePriceKopecks)+' / шт. Заказ подтверждается вручную в Telegram.':'Цена '+money(unit)+' за Элитрик. Заказ подтверждается вручную в Telegram.';$('#elytrikSaleCopy').textContent=currency.newYearEnabled?'Новогодняя акция: '+money(unit)+' за Элитрик вместо обычных '+money(currency.basePriceKopecks)+'. Выдача вручную после подтверждения оплаты.':'Цена валюты: '+money(unit)+' за Элитрик. Выдача вручную после подтверждения оплаты.';if(code){try{const r=await api('quote',{kind:'elytrik',amount:qty,player,code});if(seq===currencyPreviewId)$('#elytrikTotal').textContent=money(r.quote.totalKopecks)}catch{}}}
 async function place(kind,id,amount,button){
  const player=nick();if(!player)return;const code=coupon(),old=button.textContent;button.disabled=true;button.textContent='Создаём заказ…';let popup=null;
  try{popup=window.open('about:blank','_blank');const j=await api('order',{kind,id,amount,player,code});const o=j.order;note.hidden=false;note.innerHTML='Заказ <b>'+esc(o.id)+'</b> создан · '+esc(o.productName)+(kind==='elytrik'?' × '+amount:'')+' · '+money(o.totalKopecks)+'. Статус: ожидает согласования. <a href="'+esc(j.telegramUrl)+'" target="_blank" rel="noopener">Открыть Telegram</a>. Оплата и выдача выполняются вручную.';note.scrollIntoView({behavior:'smooth',block:'center'});if(popup)popup.location.href=j.telegramUrl;else window.location.href=j.telegramUrl}
  catch(e){if(popup)popup.close();status.textContent=e.message;status.className='bad';note.hidden=false;note.textContent=e.message}
  finally{button.disabled=false;button.textContent=old}
 }
 async function checkCoupon(){
  const c=coupon();if(!c){status.textContent='Введите промокод.';status.className='bad';return}
  if(!products.length){status.textContent='Каталог ещё загружается.';return}
  status.textContent='Проверяем совместимость…';status.className='';let ok=null,last='Промокод не подходит к доступным товарам.';
  const candidates=[...products.sort((a,b)=>b.priceKopecks-a.priceKopecks).map(p=>({kind:'rank',id:p.id})),{kind:'elytrik',amount:Math.max(1,+$('#elytrikAmount').value||1)}];
  for(const x of candidates){try{const r=await api('quote',{...x,player:$('#nick').value.trim(),code:c});ok=r.quote;break}catch(e){last=e.message}}
  if(ok){couponChecked=true;status.textContent='Код принят: скидка применится к подходящему заказу. Пример: − '+money(ok.discountKopecks)+'; цена '+money(ok.totalKopecks)+'.';status.className='good';applyPromoPreview()}
  else{couponChecked=false;status.textContent=last;status.className='bad'}
 }
 grid.addEventListener('click',e=>{const a=e.target.closest('[data-shop-product]');if(!a)return;e.preventDefault();e.stopImmediatePropagation();const p=products.find(x=>x.id===a.dataset.shopProduct);if(p)place('rank',p.id,1,a)},true);
 $('#shopSearch').addEventListener('input',render);$('#shopSort').addEventListener('change',render);
 $('#shopPromoCheck').addEventListener('click',checkCoupon);$('#shopPromo').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();checkCoupon()}});
 $('#shopPromo').addEventListener('input',()=>{couponChecked=false;status.textContent='';status.className='';applyPromoPreview()});$('#nick').addEventListener('input',()=>{if(coupon())applyPromoPreview()});
 $('#elytrikAmount').addEventListener('input',()=>{updateCurrencyTotal();if(coupon())applyPromoPreview()});
 $('#elytrikBuy').addEventListener('click',e=>place('elytrik','elytrik',Math.max(1,Math.min(100000,Math.floor(+$('#elytrikAmount').value||1))),e.currentTarget));
 (async()=>{try{const data=await api('catalog');products=Array.isArray(data.products)?data.products:[];currency=data.currency||currency;render();updateCurrencyTotal()}catch(e){grid.innerHTML='<div class="store-empty">Не удалось загрузить каталог: '+esc(e.message)+'</div>';$('#shopCount').textContent='Ошибка загрузки'}})();
})();
