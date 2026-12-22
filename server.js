// Elytrum MC panel: сервер панели + RCON-клиент. Только встроенные модули Node.js.
const os=require('os'),net=require('net'),http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process'),rl=require('readline');
const DIR=__dirname,DATA=path.join(DIR,'data'),PORT=+process.env.PORT||8080;
let adminAgent=null;
fs.mkdirSync(DATA,{recursive:true});
const {createShopStore}=require('./shopStore');
const shopStore=createShopStore(DATA);
const shopRates=new Map();
const J=(f,d)=>{try{return JSON.parse(fs.readFileSync(path.join(DATA,f),'utf8'))}catch(e){return d}};
const W=(f,v)=>fs.writeFileSync(path.join(DATA,f),JSON.stringify(v,null,1));
let users=J('users.json',[]),cfg=J('rcon.json',{host:'',port:0,password:''}),pub='';
cfg.mode=cfg.mode||'rcon';
/* ---- правила наказаний (LiteBans): код → причина, срок, тип ---- */
let RULES=J('rules.json',[]);
const RTYPES=['ban','mute','kick','warn'],DUR_RE=/^(\d{1,4}(mo|[smhdwy]))+$/;
const RVERB=/^(ban|mute|kick|warn|tempban|tempmute)\s+([A-Za-z0-9_.]{2,16})\s+(\d+(?:[.,]\d+)*)$/i;
function ruleFind(code){
  code=String(code||'').trim().replace(',','.');
  let r=RULES.filter(x=>x.code===code);if(r.length===1)return r[0];
  const d=code.replace(/\./g,'');r=RULES.filter(x=>x.code.replace(/\./g,'')===d);
  if(r.length===1)return r[0];if(r.length>1)return 'amb';return null;
}
function ruleCmd(r,player){
  const clean=String(r.reason).replace(/[\r\n]+/g,' ').trim();
  const t=(r.type==='ban'||r.type==='mute')&&r.time?' '+r.time:'';
  return r.type+' '+player+t+' п.'+r.code+' - '+clean;
}

let NG=J('ngrok.json',{domain:'',token:''}),ngErr='',CF=J('cloudflare.json',{domain:'',token:''}),cfErr='';
const hash=(p,s=crypto.randomBytes(16).toString('hex'))=>({salt:s,hash:crypto.scryptSync(p,s,32).toString('hex')});
const check=(u,p)=>{const a=crypto.scryptSync(p,u.salt,32),b=Buffer.from(u.hash,'hex');return a.length===b.length&&crypto.timingSafeEqual(a,b)};
/* ---- Новогодняя ёлка: эксклюзивная тема тем, кто украсил ёлку до 1 января 00:00 (по времени сервера) ---- */
const NY_END=new Date(2027,0,1,0,0,0).getTime(),NY_MIN=5,NY_KINDS=['ball','star','heart','bell','candy'];
let NY=J('ny.json',{});
function nyClean(t){
  t=t&&typeof t==='object'?t:{};
  const num=(v,a,b)=>{v=+v;return Number.isFinite(v)?Math.round(Math.min(b,Math.max(a,v))*10)/10:a};
  const pick=(v,l,d)=>l.includes(v)?v:d;
  const toys=(Array.isArray(t.toys)?t.toys:[]).slice(0,40).map(o=>o&&typeof o==='object'?{x:num(o.x,0,200),y:num(o.y,0,260),c:Math.min(7,Math.max(0,o.c|0)),k:pick(o.k,NY_KINDS,'ball')}:null).filter(Boolean);
  return{top:pick(t.top,['gold','red','blue','snow','none'],'gold'),lights:pick(t.lights,['warm','multi','blue','off'],'warm'),tinsel:t.tinsel===undefined?1:Math.min(7,Math.max(-1,t.tinsel|0)),toys};
}
const nyInfo=u=>{const r=NY[u.name],t=Date.now();return{end:NY_END,now:t,open:t<NY_END,min:NY_MIN,owned:!!(r&&r.claimed),since:r&&r.claimed||0,tree:r&&r.tree||null}};
const NAME=/^[A-Za-z0-9_.-]{3,24}$/,ROLES=['owner','admin','viewer'];
const noColor=t=>String(t).replace(/§./g,'').replace(/\x1b\[[0-9;]*m/g,'');

/* ---- журнал терминала ---- */
const EV=[];let seq=0;
const ev=(type,text,user)=>{EV.push({id:++seq,type,text,user,t:Date.now()});if(EV.length>500)EV.shift()};

/* ---- RCON ---- */
const PT={ws:null,connected:false,since:0,error:''};
const R={sock:null,connected:false,since:0,error:'',buf:Buffer.alloc(0),auth:null,cur:null,id:10,timer:null};
const P={names:[],max:0,lat:[],lastPollAt:0};
let SERVER_STATE='unknown',TPS={one:0,five:0,fifteen:0,updatedAt:0},RESOURCE={memoryBytes:null,cpuAbsolute:null,uptime:null,diskBytes:null,updatedAt:0};
let PUBLIC_EVENTS=J('public_events.json',[]),PUBLIC_CONTENT=J('public_content.json',{server:{build:'',summary:'',features:[]},news:[]}),SCHEDULE=J('scheduler.json',[]);
let publicSeenAt=0,publicPollAt=0,lastTpsQuery=0;
function publicEvent(type,player,text){PUBLIC_EVENTS.push({id:Date.now()+'-'+Math.random().toString(36).slice(2,7),time:Date.now(),type,player:String(player||'').slice(0,16),text:String(text||'').slice(0,120)});if(PUBLIC_EVENTS.length>250)PUBLIC_EVENTS=PUBLIC_EVENTS.slice(-250);try{W('public_events.json',PUBLIC_EVENTS)}catch(e){}}
function kpJoin(n){kpSeen(n);const k=Object.keys(KP).find(x=>x.toLowerCase()===n.toLowerCase())||n;KP[k].joins=(KP[k].joins||0)+1;kpDirty=true;KV++;publicEvent('join',k,k+' зашёл на сервер')}
function captureTps(text){const m=String(text).match(/TPS(?:\s+(?:from\s+last\s+1m,\s*5m,\s*15m|\(1m,\s*5m,\s*15m\)))?\s*:?\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);if(m)TPS={one:+m[1],five:+m[2],fifteen:+m[3],updatedAt:Date.now()}}
const pkt=(id,type,body)=>{const b=Buffer.from(body,'utf8'),o=Buffer.alloc(14+b.length);o.writeInt32LE(10+b.length,0);o.writeInt32LE(id,4);o.writeInt32LE(type,8);b.copy(o,12);return o};
function rconClose(err){
  const s=R.sock;R.sock=null;if(s)s.destroy();
  R.connected=false;R.since=0;R.buf=Buffer.alloc(0);R.auth=null;if(cfg.mode!=='ptero')SERVER_STATE=err?'offline':'unknown';
  if(err!==undefined)R.error=err;
  if(R.cur){const c=R.cur;R.cur=null;clearTimeout(c.t);c.rej(new Error(R.error||'Соединение закрыто'))}
  P.names=[];P.max=0;P.lat=[];P.lastPollAt=0;
}
function onData(d){
  R.buf=Buffer.concat([R.buf,d]);
  while(R.buf.length>=4){
    const n=R.buf.readInt32LE(0);if(n<10||n>8192){rconClose('Некорректный ответ сервера');return}
    if(R.buf.length<4+n)break;
    const id=R.buf.readInt32LE(4),type=R.buf.readInt32LE(8),body=R.buf.toString('utf8',12,4+n-2);
    R.buf=R.buf.subarray(4+n);
    if(R.auth){if(type===2){const a=R.auth;R.auth=null;id===-1?a.rej(new Error('Неверный пароль RCON')):a.res()}continue}
    const c=R.cur;if(!c)continue;
    if(id===c.sid){R.cur=null;clearTimeout(c.t);c.res(c.parts.join(''))}else if(id===c.id)c.parts.push(body);
  }
}
const configured=()=>cfg.mode==='ptero'?!!(cfg.panel&&cfg.sid&&cfg.key):!!(cfg.host&&cfg.port&&cfg.password);
let backoff=0,waitMs=0;
function schedule(){
  clearTimeout(R.timer);if(!configured())return;
  /* при ошибках (особенно 429) пауза растёт: 10с, 20с, 40с ... до 5 минут; Retry-After от панели учитывается */
  backoff=Math.min(backoff+1,6);
  const d=Math.max(waitMs,Math.min(10000*2**(backoff-1),300000));waitMs=0;
  R.timer=setTimeout(connect,d);
}
function connect(){clearTimeout(R.timer);rconClose('');ptClose('');return cfg.mode==='ptero'?ptConnect():rconConnect()}
function rconConnect(){
  clearTimeout(R.timer);rconClose('');
  if(!(cfg.host&&cfg.port&&cfg.password))return Promise.resolve();
  return new Promise(done=>{
    const s=net.connect({host:cfg.host,port:cfg.port});R.sock=s;s.setTimeout(8000);
    R.auth={res:()=>{R.connected=true;R.since=Date.now();R.error='';SERVER_STATE='running';s.setTimeout(0);done();poll(true)},rej:e=>{rconClose(e.message);done()}};
    s.on('connect',()=>s.write(pkt(1,3,cfg.password)));
    s.on('data',onData);
    s.on('timeout',()=>s.destroy(new Error('Таймаут: порт недоступен снаружи')));
    s.on('error',e=>{R.error=e.code==='ECONNREFUSED'?'Порт закрыт или RCON выключен':e.code==='ENOTFOUND'?'Адрес не найден':e.message});
    s.on('close',()=>{if(R.sock!==s)return done();const was=R.connected;rconClose(was?'Соединение потеряно':undefined);done();schedule()});
  });
}
let chain=Promise.resolve();
function rcon(cmd){
  const run=()=>new Promise((res,rej)=>{
    if(!R.connected)return rej(new Error('RCON не подключён'));
    const id=R.id+=2,sid=id+1,parts=[];
    const t=setTimeout(()=>{R.cur=null;if(parts.length)return res(parts.join(''));rej(new Error('Сервер не ответил'));rconClose('Нет ответа от сервера');schedule()},15000);
    R.cur={id,sid,parts,res,rej,t};
    R.sock.write(Buffer.concat([pkt(id,2,cmd),pkt(sid,100,'')]));
  });
  const p=chain.then(run);chain=p.catch(()=>{});return p;
}
/* ---- список игроков: minecraft:list обходит чужие плагины, подменяющие /list ---- */
let listCmd='minecraft:list',pollUntil=0,pollT0=0,lastSeen=0;
/* все, кто когда-либо заходил: data/players.json {ник:{first,last}} */
let KP=J('players.json',{}),KV=1,kpDirty=false;
function kpSeen(n){
  const k=Object.keys(KP).find(x=>x.toLowerCase()===n.toLowerCase())||n,t=Date.now();
  if(!KP[k]){KP[k]={first:t,last:t};KV++;kpDirty=true}else if(t-KP[k].last>60000){KP[k].last=t;kpDirty=true}
}
const kpLeft=n=>{const k=Object.keys(KP).find(x=>x.toLowerCase()===n.toLowerCase());if(k){KP[k].last=Date.now();kpDirty=true;KV++;publicEvent('leave',k,k+' вышел с сервера')}};
const isOn=n=>P.names.some(x=>x.toLowerCase()===n.toLowerCase());
setInterval(()=>{if(kpDirty){kpDirty=false;try{W('players.json',KP)}catch(e){}}},15000);
function parseList(t){
  const m=t.match(/(\d+)\s*(?:of a max(?: of)?|\/)\s*(\d+)\s*players online/i);if(m)P.max=+m[2];
  const n=t.match(/players online:\s*(.*)$/i),prev=P.names.slice();P.names=n?n[1].split(',').map(x=>x.trim()).filter(Boolean):[];P.lastPollAt=Date.now();
  P.names.filter(x=>!prev.some(y=>y.toLowerCase()===x.toLowerCase())).forEach(kpJoin);P.names.forEach(kpSeen);prev.filter(x=>!isOn(x)).forEach(kpLeft);
}
async function poll(force){
  if(!force&&Date.now()-lastSeen>45000)return;/* никто не смотрит в панель: команду list не шлём */
  if(cfg.mode==='ptero'){
    if(!PT.connected)return;pollUntil=Date.now()+4000;pollT0=Date.now();
    try{PT.ws.send(JSON.stringify({event:'send command',args:[listCmd]}))}catch(e){}return;
  }
  if(!R.connected)return;
  const t0=Date.now();
  try{
    const out=noColor(await rcon(listCmd));
    if(/unknown/i.test(out)&&!/players online/i.test(out)){listCmd='list';return}
    P.lat.push(Date.now()-t0);if(P.lat.length>30)P.lat.shift();parseList(out);
  }catch(e){}
}

/* ---- API панели Pterodactyl: команды через websocket консоли, без порта RCON ---- */
const cap={until:0,max:0,got:false,stamp:0};
function ptClose(err){
  const w=PT.ws;PT.ws=null;if(w)try{w.close()}catch(e){}
  PT.connected=false;PT.since=0;if(err!==undefined)PT.error=err;
  if(cfg.mode==='ptero'){P.names=[];P.max=0;P.lat=[];P.lastPollAt=0}
}
async function ptGet(p){
  let r;
  try{r=await fetch(cfg.panel+'/api/client/servers/'+cfg.sid+p,{headers:{Authorization:'Bearer '+cfg.key,Accept:'Application/vnd.pterodactyl.v1+json'},signal:AbortSignal.timeout(12000)})}
  catch(e){throw new Error(e.name==='TimeoutError'?'Панель хостинга не отвечает':'Не удалось связаться с панелью: проверьте адрес')}
  if(r.status===401||r.status===403)throw new Error('Ключ API не подошёл или доступ запрещён. Проверьте ключ и ограничение по IP.');
  if(r.status===404)throw new Error('Сервер не найден: проверьте адрес панели и ID сервера');
  if(r.status===429){
    const ra=parseInt(r.headers.get('retry-after'),10);waitMs=(ra>0?ra:60)*1000+2000;
    throw new Error('Панель хостинга временно ограничила запросы (429). Подождите минуту: подключение повторится само.');
  }
  if(!r.ok)throw new Error('Панель ответила ошибкой '+r.status);
  return r.json();
}
/* ---- файлы сервера через API панели ---- */
const MAXF=2*1024*1024;
function cleanPath(p,allowRoot){
  p=String(p||'/').replace(/\\/g,'/').replace(/\/+/g,'/');if(!p.startsWith('/'))p='/'+p;
  if(p.split('/').some(x=>x==='..'||x==='.'))throw E(400,'Недопустимый путь');
  if(p.length>1&&p.endsWith('/'))p=p.slice(0,-1);
  if(!allowRoot&&p==='/')throw E(400,'Не указан файл');
  return p;
}
const cleanName=n=>{n=String(n||'').trim();if(!n||/[\/\\\0]/.test(n)||n==='.'||n==='..'||n.length>200)throw E(400,'Недопустимое имя');return n};
const fj=(r,n)=>(r==='/'?'':r)+'/'+n;
/* владелец правит всё; администратор — только внутри папки /plugins; наблюдатель ничего */
function canW(u,p){
  if(u.role==='owner')return;
  if(u.role==='admin'&&p.startsWith('/plugins/'))return;
  throw E(403,u.role==='admin'?'Администратор может изменять файлы только внутри папки plugins':'Нет прав на изменение файлов');
}
async function ptCall(method,p,body){
  if(cfg.mode!=='ptero'||!configured())throw E(400,'Файлы доступны в режиме «API панели хостинга». Настройте его на вкладке «Подключение».');
  let r;
  try{r=await fetch(cfg.panel+'/api/client/servers/'+cfg.sid+p,{method,headers:{Authorization:'Bearer '+cfg.key,Accept:'Application/vnd.pterodactyl.v1+json',...(body!==undefined?{'Content-Type':typeof body==='string'?'text/plain':'application/json'}:{})},body:body===undefined?undefined:(typeof body==='string'?body:JSON.stringify(body)),signal:AbortSignal.timeout(30000)})}
  catch(e){throw E(502,e.name==='TimeoutError'?'Панель хостинга не отвечает':'Не удалось связаться с панелью хостинга')}
  if(r.status===429){const ra=parseInt(r.headers.get('retry-after'),10);throw E(429,'Хостинг ограничил запросы. Подождите '+(ra>0?ra:30)+' с и повторите.')}
  if(r.status===401||r.status===403)throw E(502,'У API-ключа нет доступа к файлам этого сервера');
  if(r.status===404)throw E(404,'Файл или папка не найдены');
  if(!r.ok){let m='Панель ответила ошибкой '+r.status;try{const j=await r.json();if(j.errors&&j.errors[0]&&j.errors[0].detail)m=j.errors[0].detail}catch(e){}throw E(502,m)}
  return r;
}
function ptLine(raw){
  const t=noColor(raw).replace(/\r/g,'').replace(/^>+\s*/,'').replace(/^\[\d\d:\d\d:\d\d[^\]]*\]:?\s*/,'').trim();
  if(!t)return;const now=Date.now();captureTps(t);
  if(adminAgent)adminAgent.ingestLogLine(t);
  if(COL&&now<COL.until)COL.lines.push(t);
  const jl=t.match(/(?:^|[\s\]:])([A-Za-z0-9_.]{2,16}) (joined|left) the game$/);
  if(jl){const nm=jl[1];if(jl[2]==='joined'){if(!isOn(nm)){kpJoin(nm);P.names.push(nm)}}else{P.names=P.names.filter(x=>x.toLowerCase()!==nm.toLowerCase());kpLeft(nm)}}
  if(/players online/i.test(t)){
    parseList(t);
    if(pollT0&&now<pollUntil){P.lat.push(now-pollT0);if(P.lat.length>30)P.lat.shift();pollT0=0;return}
  }else if(now<pollUntil&&/unknown (or incomplete )?command/i.test(t)){listCmd='list';return}
  if(now<cap.until){cap.got=true;cap.until=Math.min(cap.max,Math.max(cap.until,now+800));ev('out',t)}
}
async function ptRefresh(){try{const j=await ptGet('/websocket');if(PT.ws&&PT.connected)PT.ws.send(JSON.stringify({event:'auth',args:[j.data.token]}))}catch(e){}}
function ptEvent(d,onAuth){
  const a=d.args||[];
  if(d.event==='auth success'){backoff=0;waitMs=0;PT.connected=true;PT.since=Date.now();PT.error='';onAuth();if(Date.now()-syncAt>600000){syncAt=Date.now();poll(true)}}
  else if(d.event==='console output')ptLine(String(a[0]||''));
  else if(d.event==='token expiring'||d.event==='token expired')ptRefresh();
  else if(d.event==='status'){SERVER_STATE=String(a[0]||'unknown');if(a[0]!=='running'&&a[0]!=='starting')P.names=[];if(adminAgent)adminAgent.serverStatus(a[0])}
  else if(d.event==='jwt error')PT.error='Ошибка доступа к консоли: '+a[0];
}
async function ptConnect(){
  if(typeof WebSocket==='undefined'){PT.error='Для этого способа нужен Node.js 22 или новее';return}
  if(!configured())return;
  try{
    const j=await ptGet('/websocket');
    await new Promise((res,rej)=>{
      let host='';try{host=new URL(j.data.socket).host}catch(e){}
      let ws;try{ws=new WebSocket(j.data.socket,{headers:{Origin:cfg.panel}})}catch(e){ws=new WebSocket(j.data.socket)}
      PT.ws=ws;let ok=false,why='';
      const to=setTimeout(()=>{rej(new Error('Таймаут подключения к консоли сервера'));try{ws.close()}catch(e){}},12000);
      ws.onopen=()=>ws.send(JSON.stringify({event:'auth',args:[j.data.token]}));
      ws.onmessage=m=>{let d;try{d=JSON.parse(m.data)}catch(e){return}ptEvent(d,()=>{ok=true;clearTimeout(to);res()})};
      ws.onerror=ev=>{if(!ok){clearTimeout(to);const m=String((ev&&(ev.message||(ev.error&&(ev.error.cause&&ev.error.cause.code||ev.error.message))))||'');console.log('WS error',host,ev&&ev.message,ev&&ev.error);rej(new Error('Не удалось открыть консоль сервера ('+host+')'+(m?': '+m:'')))}};
      ws.onclose=()=>{clearTimeout(to);if(!ok)rej(new Error('Консоль закрыла соединение'));else if(PT.ws===ws){ptClose('Соединение потеряно');schedule()}};
    });
  }catch(e){ptClose(e.message);schedule()}
}
async function runCmd(c){
  if(cfg.mode!=='ptero'){const o=noColor(await rcon(c)).trim();ev('out',o||'(выполнено, ответа нет)');return}
  if(!PT.connected)throw new Error('Консоль сервера не подключена');
  const n=Date.now();cap.until=n+2500;cap.max=n+8000;cap.got=false;cap.stamp=n;
  PT.ws.send(JSON.stringify({event:'send command',args:[c]}));
  setTimeout(()=>{if(!cap.got&&cap.stamp===n)ev('out','(выполнено, ответа нет)')},3000);
}
const {createAdminAgent}=require('./adminAgent');
adminAgent=createAdminAgent({dataDir:DATA,baseDir:DIR,runCmd,isConnected:()=>cfg.mode==='ptero'?PT.connected:R.connected,getPlayers:()=>P.names,isConsoleStream:()=>cfg.mode==='ptero'});
function scheduleSave(b){
  const id=String(b.id||'').trim(),name=String(b.name||'').replace(/[\r\n\x00-\x1f]/g,' ').trim().slice(0,48),time=String(b.time||'').trim(),action=String(b.action||''),message=String(b.message||'').replace(/[\r\n\x00-\x1f]/g,' ').trim().slice(0,160);
  if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))throw E(400,'Время укажите как ЧЧ:ММ');
  if(!['save','announcement','restart'].includes(action))throw E(400,'Неизвестный тип задачи');
  if(action==='announcement'&&!message)throw E(400,'Введите текст объявления');
  if(action==='restart'&&cfg.mode!=='ptero')throw E(400,'Автоперезапуск доступен только при подключении через API панели хостинга');
  let old=SCHEDULE.find(x=>x.id===id);const rec={id:id||crypto.randomBytes(6).toString('hex'),name:name||({save:'Автосохранение',announcement:'Объявление',restart:'Перезапуск сервера'}[action]),time,action,message:action==='announcement'?message:'',enabled:b.enabled===true,lastRunDay:old&&old.lastRunDay||''};
  if(!old&&SCHEDULE.length>=50)throw E(400,'Лимит расписания — 50 задач');SCHEDULE=SCHEDULE.filter(x=>x.id!==rec.id).concat(rec).sort((a,b)=>a.time.localeCompare(b.time));W('scheduler.json',SCHEDULE);return rec;
}
async function runScheduled(job){
  if(job.action==='restart'){await ptCall('POST','/power',{signal:'restart'});return}
  if(job.action==='save')return runCmd('save-all');
  return runCmd('say [ElytrumMC] '+job.message);
}
setInterval(async()=>{
  const now=new Date(),day=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0')+'-'+String(now.getDate()).padStart(2,'0'),minute=now.toTimeString().slice(0,5);
  for(const job of SCHEDULE){if(!job.enabled||job.time!==minute||job.lastRunDay===day)continue;if(cfg.mode==='ptero'?!PT.connected:!R.connected)continue;
    job.lastRunDay=day;W('scheduler.json',SCHEDULE);audit({name:'scheduler'},'задача: '+job.name+' ('+job.action+')',null);
    try{await runScheduled(job);publicEvent('scheduled','',job.name+' выполнена')}catch(e){ev('err','Задача «'+job.name+'»: '+e.message,'scheduler')}
  }
},15000);
/* Раньше list уходил каждые 5 секунд и засорял консоль хостинга. Теперь: в режиме хостинга состав игроков ведётся
   по строкам «зашёл/вышел» из консоли, а list нужен только для редкой сверки; в режиме RCON — раз в 15 секунд, пока панель открыта. */
let syncAt=0,refAt=0;
setInterval(()=>{
  if(cfg.mode==='ptero'){if(Date.now()-syncAt>1800000&&Date.now()-lastSeen<45000){syncAt=Date.now();poll(true)}}
  else poll();
},cfg.mode==='ptero'?5000:30000);
/* отклик панели хостинга без команд в консоль */
setInterval(async()=>{
  if(cfg.mode!=='ptero'||!PT.connected||Date.now()-Math.max(lastSeen,publicSeenAt)>45000)return;
  const t0=Date.now();try{const j=await ptGet('/resources'),a=j.attributes||{},r=a.resources||{};SERVER_STATE=a.current_state||SERVER_STATE;RESOURCE={memoryBytes:r.memory_bytes!==null&&r.memory_bytes!==undefined&&Number.isFinite(Number(r.memory_bytes))?Number(r.memory_bytes):null,cpuAbsolute:r.cpu_absolute!==null&&r.cpu_absolute!==undefined&&Number.isFinite(Number(r.cpu_absolute))?Number(r.cpu_absolute):null,uptime:r.uptime!==null&&r.uptime!==undefined&&Number.isFinite(Number(r.uptime))?Number(r.uptime):null,diskBytes:r.disk_bytes!==null&&r.disk_bytes!==undefined&&Number.isFinite(Number(r.disk_bytes))?Number(r.disk_bytes):null,updatedAt:Date.now()};P.lat.push(Date.now()-t0);if(P.lat.length>30)P.lat.shift()}catch(e){}
},10000);
setInterval(()=>{if(cfg.mode==='rcon'&&R.connected&&Date.now()-publicSeenAt<45000&&Date.now()-publicPollAt>15000){publicPollAt=Date.now();poll(true)}},5000);

/* ---- сессии ---- */
const sess=new Map(),fails=new Map(),TTL=12*3600e3;
setInterval(()=>{const n=Date.now();for(const[k,v]of sess)if(v.exp<n)sess.delete(k)},600e3);
const ipOf=req=>{const a=String(req.socket.remoteAddress);return /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(a)?String(req.headers['cf-connecting-ip']||a):a};

/* ---- API ---- */
const E=(code,msg)=>Object.assign(new Error(msg),{code});
const state=(u,since,kv)=>{
  const reset=since>seq,own=u.role==='owner';
  return{reset,events:EV.filter(e=>e.id>(reset?0:since)),last:seq,role:u.role,me:u.name,
    rcon:(()=>{const K=cfg.mode==='ptero'?PT:R;return{mode:cfg.mode,connected:K.connected,since:K.since,host:own?cfg.host:'',port:own?cfg.port:0,panel:own?(cfg.panel||''):'',sid:own?(cfg.sid||''):'',error:own?K.error:(K.error?'Нет связи с сервером':''),configured:configured()}})(),
    ny:nyInfo(u),kv:KV,known:kv===KV?undefined:Object.entries(KP).map(([n,v])=>[n,v.last]),
    players:P.names,maxP:P.max,lat:P.lat,publicUrl:own?pub:'',
    ngrok:own?{domain:NG.domain,configured:!!(NG.domain&&NG.token),active:!!pub&&pub==='https://'+NG.domain,error:ngErr}:null,
    cloudflare:own?{domain:CF.domain,configured:!!(CF.domain&&(CF.token||CF.name)),active:!!pub&&pub==='https://'+CF.domain,error:cfErr}:null};
};

/* ---- журнал действий, ограничения, защита от массового копирования ---- */
const AUD=[];
function audit(u,t,req){
  const e={t:Date.now(),u:u&&u.name||'-',x:t,ip:req?ipOf(req):''};AUD.push(e);if(AUD.length>300)AUD.shift();
  try{fs.appendFileSync(path.join(DATA,'audit.log'),new Date(e.t).toISOString()+' '+e.u+' '+(e.ip?e.ip+' ':'')+t+'\n')}catch(x){}
}
function canR(u,p){
  if(u.role==='owner')return;
  if(u.role==='admin'&&p.startsWith('/plugins/'))return;
  throw E(403,u.role==='admin'?'Администратор может открывать файлы только внутри папки plugins':'Нет прав на чтение файлов');
}
const RQ=new Map(),RLm=new Map();
function qCount(u){if(u.role==='owner')return;const t=Date.now();let q=RQ.get(u.name);if(!q||t-q.t>600000)q={t,n:0,b:0};q.n++;RQ.set(u.name,q);if(q.n>80)throw E(429,'Слишком много файлов за короткое время. Подождите несколько минут.')}
function qBytes(u,n){if(u.role==='owner')return;const q=RQ.get(u.name);if(q){q.b+=n;if(q.b>8e6)throw E(429,'Слишком много данных за короткое время. Подождите несколько минут.')}}
setInterval(()=>{const t=Date.now();for(const[k,v]of RLm)if(t-v.t>120000)RLm.delete(k);for(const[k,v]of RQ)if(t-v.t>600000)RQ.delete(k);for(const[k,v]of DL)if(v.exp<t)DL.delete(k)},60000);
const DL=new Map();


/* ---- помощник привилегий и анимаций: запись в plugins/TAB/animations.yml между маркерами ---- */
const AN_FILE='/plugins/TAB/animations.yml';
const AN_SEC={
  regular:{b:'#начало_обычных_привилегий',e:'#конец_обычных_привилегий',head:['#обычные_привилегии','#обозначение - anim"привилегия"','#"привилегия" - например chorus или elytrum']},
  private:{b:'#начало_приватных_привилегий',e:'#конец_приватных_привилегий',head:['#приватные_привилегии','#обозначение - privat"номер"','#"номер" - например one или two']},
  staff:{b:'#начало_привилегий_персонала',e:'#конец_привилегий_персонала',head:['#персонал','#обозначение - pers"значение"','#"значение" - например admin или owner']},
  exp:{b:'#начало_эксперементальных_анимаций',e:'#конец_эксперементальных_анимаций',head:['#эксперемнтальные_анимации']},
};
async function anRead(){
  let r;try{r=await ptCall('GET','/files/contents?file='+encodeURIComponent(AN_FILE))}
  catch(e){if(e.code===404)throw E(404,'Файл plugins/TAB/animations.yml не найден. Установлен ли плагин TAB?');throw e}
  const buf=Buffer.from(await r.arrayBuffer());if(buf.length>MAXF)throw E(400,'animations.yml больше 2 МБ');
  return buf.toString('utf8');
}
function anScan(text){
  const out=[];let cur='';
  text.split(/\r?\n/).forEach((l,i)=>{
    const t=l.trim();for(const[k,v]of Object.entries(AN_SEC)){if(t===v.b)cur=k;if(t===v.e)cur=''}
    const m=l.match(/^([A-Za-z0-9_\-]+):\s*$/);if(m)out.push({name:m[1],sec:cur,line:i});
  });
  return out;
}
const anQ=x=>'"'+String(x).replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"';

/* ---- вывод команды (для чтения групп плагинов) ---- */
let COL=null;
async function cmdOut(c,ms=2200){
  if(cfg.mode!=='ptero')return noColor(await rcon(c)).split('\n').map(x=>x.trim()).filter(Boolean);
  if(!PT.connected)throw new Error('Консоль сервера не подключена');
  COL={lines:[],until:Date.now()+ms};PT.ws.send(JSON.stringify({event:'send command',args:[c]}));
  await new Promise(r=>setTimeout(r,ms));const l=COL.lines;COL=null;return l;
}

/* ---- каталог выдачи: сервер читает плагины и находит привилегии, валюты и кейсы ---- */
const ID_RE=/^[A-Za-z0-9_.\-]{1,40}$/;
let CAT={at:0,data:null},CC=J('catalog.json',{custom:[]});
async function lsDir(d){try{const j=await(await ptCall('GET','/files/list?directory='+encodeURIComponent(d))).json();return(j.data||[]).map(x=>x.attributes)}catch(e){return[]}}
const baseId=n=>n.replace(/\.(ya?ml|json)$/i,'');
async function scanCatalog(){
  const items=[],found=[];
  const add=(type,id,label,plugin,tpl,tplTemp)=>{if(ID_RE.test(id)&&!items.some(x=>x.type===type&&x.id===id&&x.plugin===plugin))items.push({type,id,label,plugin,tpl,tplTemp})};
  const files=cfg.mode==='ptero'&&configured();
  const pl=files?await lsDir('/plugins'):[],names=pl.map(a=>a.name.toLowerCase()),has=re=>names.some(n=>re.test(n));
  const idsIn=async d=>(await lsDir(d)).filter(a=>a.is_file&&/\.(ya?ml|json)$/i.test(a.name)&&!/^[_.]/.test(a.name)).map(a=>baseId(a.name));
  /* привилегии: группы LuckPerms */
  if(has(/^luckperms/)||!files){
    let g=new Set();
    try{for(const raw of await cmdOut('lp listgroups',2500)){
      const l=raw.replace(/^\[[^\]]*\]\s*/,'').trim();let m=l.match(/^[>\-*•]\s*([A-Za-z0-9_.\-]+)/);
      if(m){g.add(m[1]);continue}m=l.match(/groups?:\s*(.+)$/i);
      if(m)m[1].split(/[,\s]+/).forEach(x=>{if(ID_RE.test(x)&&!/^groups?$/i.test(x))g.add(x)})}}catch(e){}
    if(!g.size&&files)for(const d of['/plugins/LuckPerms/yaml-storage/groups','/plugins/LuckPerms/json-storage/groups','/plugins/LuckPerms/hocon-storage/groups'])(await idsIn(d)).forEach(x=>g.add(x));
    if(g.size){found.push('LuckPerms');g.forEach(x=>add('priv',x,x,'LuckPerms','lp user {player} parent add {id}','lp user {player} parent addtemp {id} {duration}'))}
  }
  /* валюты */
  if(has(/^playerpoints/)){found.push('PlayerPoints');add('cur','points','Очки PlayerPoints','PlayerPoints','points give {player} {amount}')}
  if(has(/^essentials/)){found.push('EssentialsX');add('cur','money','Деньги (Essentials)','EssentialsX','eco give {player} {amount}')}
  if(has(/^cmi/)){found.push('CMI');add('cur','cmi-money','Деньги (CMI)','CMI','cmi money give {player} {amount}')}
  if(has(/^tokenmanager/)){found.push('TokenManager');add('cur','tokens','Токены','TokenManager','tm give {player} {amount}')}
  if(has(/^coinsengine/)){found.push('CoinsEngine');for(const id of await idsIn('/plugins/CoinsEngine/currencies'))add('cur',id,'Валюта '+id,'CoinsEngine','coins give {player} {id} {amount}')}
  /* кейсы и ключи */
  if(has(/^crazycrates/)){found.push('CrazyCrates');for(const id of await idsIn('/plugins/CrazyCrates/crates'))add('case',id,'Кейс '+id,'CrazyCrates','crates give virtual {id} {amount} {player}')}
  if(has(/^excellentcrates/)){found.push('ExcellentCrates');for(const id of await idsIn('/plugins/ExcellentCrates/keys'))add('case',id,'Ключ '+id,'ExcellentCrates','crates key give {player} {id} {amount}')}
  const other=pl.filter(a=>/\.jar$/i.test(a.name)).map(a=>a.name.replace(/\.jar$/i,'').replace(/[-_ ]?v?\d[\w.\-+]*$/,'')).slice(0,80);
  return{items,found,plugins:other,files};
}
const allItems=()=>((CAT.data&&CAT.data.items)||[]).concat((CC.custom||[]).map(x=>({...x,plugin:'свой',custom:true})));

/* ---- игроки из usercache.json (кто заходил раньше, чем панель начала следить) ---- */
let impAt=0;
async function kpImport(){
  if(cfg.mode!=='ptero'||!PT.connected)return;
  try{
    const arr=JSON.parse(Buffer.from(await(await ptCall('GET','/files/contents?file=/usercache.json')).arrayBuffer()).toString('utf8'));let ch=false;
    for(const e of Array.isArray(arr)?arr:[]){
      if(!e||!/^[A-Za-z0-9_.]{2,16}$/.test(e.name||''))continue;
      if(Object.keys(KP).some(x=>x.toLowerCase()===e.name.toLowerCase()))continue;
      const exp=Date.parse(String(e.expiresOn||'').replace(' ','T').replace(' ','').replace(/([+-]\d\d)(\d\d)$/,'$1:$2'))||0,last=exp?exp-30*864e5:Date.now();
      KP[e.name]={first:last,last};ch=true}
    if(ch){KV++;kpDirty=true}
  }catch(e){}
}
setInterval(()=>{if(Date.now()-lastSeen<45000&&Date.now()-impAt>1200000){impAt=Date.now();kpImport()}},30000);
const api={
  async login(b,req){
    const ip=ipOf(req),f=fails.get(ip);
    if(f&&f.n>=5&&f.until>Date.now())throw E(429,'Слишком много попыток. Подождите минуту.');
    const u=users.find(x=>x.name.toLowerCase()===String(b.login||'').trim().toLowerCase());
    if(!u||!check(u,String(b.password||''))){
      const n=(f&&f.until>Date.now()?f.n:0)+1;fails.set(ip,{n,until:Date.now()+60e3});
      audit(null,'неудачный вход: '+String(b.login||'').slice(0,30),req);throw E(401,'Неверный логин или пароль');
    }
    fails.delete(ip);audit(u,'вход',req);
    const token=crypto.randomBytes(24).toString('hex');
    sess.set(token,{name:u.name,exp:Date.now()+TTL});
    return{token,user:u.name,role:u.role};
  },
  auth:{
    logout(b){sess.delete(b.token);return{ok:true}},
    state(b,req,u){return state(u,+b.since||0,+b.kv||0)},
    'ny/save'(b,req,u){
      const r=NY[u.name];if(Date.now()>=NY_END&&!(r&&r.claimed))throw E(403,'Приём украшенных ёлок закончился 1 января в 00:00');
      NY[u.name]=Object.assign(r||{},{tree:nyClean(b.tree)});W('ny.json',NY);return nyInfo(u);
    },
    'ny/claim'(b,req,u){
      const r=NY[u.name]||{};if(Date.now()>=NY_END&&!r.claimed)throw E(403,'Приём украшенных ёлок закончился 1 января в 00:00');
      const tree=nyClean(b.tree);if(tree.toys.length<NY_MIN)throw E(400,'Повесьте на ёлку хотя бы '+NY_MIN+' украшений');
      if(!r.claimed)r.claimed=Date.now();r.tree=tree;NY[u.name]=r;W('ny.json',NY);return nyInfo(u);
    },
    'players/refresh'(b,req,u){
      if(Date.now()-refAt<20000)throw E(429,'Список игроков можно обновлять раз в 20 секунд');
      refAt=Date.now();poll(true);return{ok:true};
    },
    async 'anim/list'(b,req,u){
      if(u.role==='viewer')throw E(403,'Наблюдателю недоступно');canW(u,AN_FILE);
      const text=await anRead(),has={};
      for(const[k,v]of Object.entries(AN_SEC))has[k]=text.split(/\r?\n/).some(l=>l.trim()===v.b)&&text.split(/\r?\n/).some(l=>l.trim()===v.e);
      return{names:anScan(text).map(x=>({name:x.name,sec:x.sec})),markers:has};
    },
    async 'anim/add'(b,req,u){
      if(u.role==='viewer')throw E(403,'Наблюдателю недоступно');canW(u,AN_FILE);
      const sec=AN_SEC[b.category];if(!sec)throw E(400,'Выберите категорию');
      const name=String(b.name||'').trim();if(!/^[A-Za-z0-9_]{1,32}$/.test(name))throw E(400,'Имя анимации: латиница, цифры и _, до 32 знаков');
      const interval=Math.min(10000,Math.max(20,Math.round(+b.interval||150)));
      const frames=Array.isArray(b.frames)?b.frames:[];
      if(frames.length<1||frames.length>150)throw E(400,'Нужно от 1 до 150 кадров');
      for(const f of frames)if(typeof f!=='string'||!f||f.length>700||/[\r\n]/.test(f))throw E(400,'Некорректный кадр анимации');
      const text=await anRead(),eol=text.includes('\r\n')?'\r\n':'\n',lines=text.split(/\r?\n/);
      const block=[name+':','  change-interval: '+interval,'  texts:',...frames.map(f=>'  - '+anQ(f))];
      const ex=anScan(text).find(x=>x.name===name);let created=false;
      if(ex){
        if(!b.replace)throw E(409,'Анимация «'+name+'» уже есть в файле. Включите «Заменить» или выберите другое имя.');
        let end=ex.line+1;while(end<lines.length&&!/^\S/.test(lines[end]))end++;
        while(end>ex.line+1&&lines[end-1].trim()==='')end--;
        lines.splice(ex.line,end-ex.line,...block);
      }else{
        let bi=lines.findIndex(l=>l.trim()===sec.b),ei=bi<0?lines.findIndex(l=>l.trim()===sec.e):lines.findIndex((l,i)=>i>bi&&l.trim()===sec.e);
        if((bi>=0)!==(ei>=0))throw E(400,'В файле найден только один из маркеров раздела ('+sec.b+' / '+sec.e+'). Проверьте файл.');
        if(bi<0){
          while(lines.length&&lines[lines.length-1].trim()==='')lines.pop();
          lines.push('',...sec.head,sec.b,sec.e,'');created=true;
          bi=lines.findIndex(l=>l.trim()===sec.b);ei=lines.findIndex((l,i)=>i>bi&&l.trim()===sec.e);
        }
        let at=ei;while(at>bi+1&&lines[at-1].trim()==='')at--;
        lines.splice(at,0,...block);
      }
      const out=lines.join(eol);if(Buffer.byteLength(out)>MAXF)throw E(400,'Файл получится больше 2 МБ');
      try{await ptCall('POST','/files/write?file='+encodeURIComponent(AN_FILE+'.bak'),text)}catch(e){}
      await ptCall('POST','/files/write?file='+encodeURIComponent(AN_FILE),out);
      audit(u,'анимация TAB: '+name+(ex?' (заменена)':''),req);ev('info','Анимация TAB '+(ex?'заменена: ':'добавлена: ')+name,u.name);
      const res={ok:true,name,replaced:!!ex,created,reloaded:false,lp:[]};
      const lp=b.lp&&b.lp.on?b.lp:null;
      if(lp){
        const g=String(lp.group||'');if(!ID_RE.test(g))throw E(400,'Некорректное имя группы LuckPerms');
        const w=Math.min(9999,Math.max(1,Math.round(+lp.weight||100))),sfx=String(lp.suffix||'').replace(/["\r\n]/g,'').slice(0,80);
        const cmds=['lp group '+g+' meta setprefix '+w+' "%animation:'+name+'%"'];
        if(sfx)cmds.push('lp group '+g+' meta setsuffix '+w+' "'+sfx+'"');
        for(const c of cmds){ev('cmd',c,u.name);audit(u,'LuckPerms: '+c,req);try{await runCmd(c);res.lp.push(c)}catch(e){res.warn='Анимация добавлена, но команда LuckPerms не выполнилась: '+e.message;break}await new Promise(r=>setTimeout(r,500))}
      }
      if(b.reload){try{ev('cmd','tab reload',u.name);await runCmd('tab reload');res.reloaded=true}catch(e){res.warn=(res.warn?res.warn+' ':'')+'Анимация добавлена, но «tab reload» не выполнился: '+e.message}}
      return res;
    },
    'rules/list'(b,req,u){
      if(u.role==='viewer')throw E(403,'Наблюдателю недоступно');
      return{rules:RULES};
    },
    'rules/save'(b,req,u){
      if(u.role==='viewer')throw E(403,'Наблюдателю недоступно');
      const code=String(b.code||'').trim().replace(',','.'),reason=String(b.reason||'').replace(/[\r\n]+/g,' ').trim(),time=String(b.time||'').trim().toLowerCase(),type=String(b.type||'ban');
      if(!/^\d{1,3}(\.\d{1,3}){0,2}$/.test(code))throw E(400,'Код правила: цифры и точки, например 2.2');
      if(reason.length<2||reason.length>120)throw E(400,'Причина: от 2 до 120 символов');
      if(!RTYPES.includes(type))throw E(400,'Неверный тип наказания');
      if(time&&!DUR_RE.test(time))throw E(400,'Срок указывайте так: 30m, 12h, 7d, 2w, 1mo. Пусто = навсегда');
      const old=b.old?String(b.old).trim():code,i=RULES.findIndex(x=>x.code===old),j=RULES.findIndex(x=>x.code===code);
      if(j>=0&&j!==i)throw E(400,'Правило '+code+' уже есть');
      const rec={code,reason,time:(type==='ban'||type==='mute')?time:'',type};
      if(i>=0)RULES[i]=rec;else RULES.push(rec);
      RULES.sort((x,y)=>x.code.localeCompare(y.code,'en',{numeric:true}));
      W('rules.json',RULES);audit(u,'правило '+code+': '+type+' '+(time||'навсегда')+' '+reason,req);return{ok:true,rules:RULES};
    },
    'rules/del'(b,req,u){
      if(u.role==='viewer')throw E(403,'Наблюдателю недоступно');
      const code=String(b.code||''),i=RULES.findIndex(x=>x.code===code);if(i<0)throw E(404,'Нет такого правила');
      RULES.splice(i,1);W('rules.json',RULES);audit(u,'удалено правило '+code,req);return{ok:true,rules:RULES};
    },
    async 'rules/apply'(b,req,u){
      if(u.role==='viewer')throw E(403,'Наблюдатель не может отправлять команды');
      const player=String(b.player||'').trim();if(!/^[A-Za-z0-9_.]{2,16}$/.test(player))throw E(400,'Некорректный ник');
      const r=ruleFind(b.code);if(r==='amb')throw E(400,'Код подходит к нескольким правилам: впишите его с точкой');if(!r)throw E(404,'Правила с таким кодом нет');
      const cmd=ruleCmd(r,player);ev('cmd',cmd,u.name);audit(u,'правило '+r.code+': '+cmd,req);
      try{await runCmd(cmd)}catch(e){throw E(502,e.message)}
      return{ok:true,cmd};
    },
    async cmd(b,req,u){
      if(u.role==='viewer')throw E(403,'Наблюдатель не может отправлять команды');
      let c=String(b.cmd||'').trim().replace(/^\/+/,'');
      {const m=RVERB.exec(c);if(m){const r=ruleFind(m[3]);if(r==='amb')throw E(400,'Код '+m[3]+' подходит к нескольким правилам: впишите с точкой, например 2.2');if(r){c=ruleCmd(r,m[2]);audit(u,'правило '+r.code+': '+c,req)}}}
      if(!c||c.length>1400)throw E(400,'Пустая или слишком длинная команда');
      if(u.role!=='owner'){
        const w=c.split(/\s+/)[0].toLowerCase().replace(/^minecraft:/,'');
        if(['stop','op','deop'].includes(w)||/\brun\s+(minecraft:)?(stop|op|deop)\b/i.test(c))throw E(403,'Эта команда доступна только владельцу');
      }
      ev('cmd',c,u.name);
      try{await runCmd(c)}
      catch(e){throw E(502,e.message)}
      if(cfg.mode!=='ptero'&&/^(op|deop|kick|ban|pardon|whitelist)\b/i.test(c))setTimeout(()=>poll(true),500);
      return{ok:true};
    },
    async catalog(b,req,u){
      if(u.role==='viewer')throw E(403,'Наблюдателю выдача недоступна');
      if(!CAT.data||b.refresh||Date.now()-CAT.at>1800000)CAT={at:Date.now(),data:await scanCatalog()};
      return{items:allItems(),found:CAT.data.found,plugins:CAT.data.plugins,files:CAT.data.files,at:CAT.at,own:u.role==='owner'};
    },
    async give(b,req,u){
      if(u.role==='viewer')throw E(403,'Наблюдателю выдача недоступна');
      const player=String(b.player||'').trim();if(!/^[A-Za-z0-9_.]{2,16}$/.test(player))throw E(400,'Некорректный ник');
      const it=allItems().find(x=>x.type===b.type&&x.id===b.id);if(!it)throw E(400,'Такого пункта нет в каталоге: обновите список');
      let amount=Math.floor(+b.amount||1),dur=String(b.duration||'').trim().toLowerCase(),tpl=it.tpl;
      if(it.type==='priv'){amount=1;if(dur){if(!/^(\d{1,4}(mo|[smhdwy]))+$/.test(dur))throw E(400,'Срок указывайте так: 30d, 12h, 2w, 1mo');if(!it.tplTemp)throw E(400,'Для этой привилегии срок не поддерживается');tpl=it.tplTemp}}
      else{const max=it.type==='case'?1000:1e9;if(!(amount>=1&&amount<=max))throw E(400,'Количество: от 1 до '+max)}
      const cmd=tpl.replace(/\{player\}/g,player).replace(/\{id\}/g,it.id).replace(/\{amount\}/g,String(amount)).replace(/\{duration\}/g,dur);
      ev('cmd',cmd,u.name);audit(u,'выдача: '+cmd,req);
      try{await runCmd(cmd)}catch(e){throw E(502,e.message)}
      return{ok:true,cmd};
    },
    async fls(b,req,u){
      if(u.role==='viewer')throw E(403,'Наблюдателю файлы недоступны');
      const dir=cleanPath(b.dir,true);
      const j=await(await ptCall('GET','/files/list?directory='+encodeURIComponent(dir))).json();
      const items=(j.data||[]).map(x=>x.attributes).map(a=>({name:a.name,dir:!a.is_file,size:a.size||0,mod:a.modified_at||''}))
        .sort((x,y)=>(y.dir-x.dir)||x.name.localeCompare(y.name));
      return{dir,items};
    },
    async fread(b,req,u){
      if(u.role==='viewer')throw E(403,'Наблюдателю файлы недоступны');
      const file=cleanPath(b.file);canR(u,file);qCount(u);
      const buf=Buffer.from(await(await ptCall('GET','/files/contents?file='+encodeURIComponent(file))).arrayBuffer());qBytes(u,buf.length);audit(u,'чтение '+file,req);
      if(buf.length>MAXF)throw E(400,'Файл больше 2 МБ: откройте его в панели хостинга');
      if(buf.includes(0))throw E(400,'Это бинарный файл, его нельзя редактировать как текст');
      return{file,text:buf.toString('utf8')};
    },
    async fwrite(b,req,u){
        const file=cleanPath(b.file),text=String(b.text??'');canW(u,file);
        if(Buffer.byteLength(text)>MAXF)throw E(400,'Файл больше 2 МБ');
        await ptCall('POST','/files/write?file='+encodeURIComponent(file),text);
        ev('info','Файл сохранён: '+file,u.name);audit(u,'запись '+file,req);return{ok:true};
      },
      async fmkdir(b,req,u){
        const root=cleanPath(b.dir,true),name=cleanName(b.name);canW(u,fj(root,name));
        await ptCall('POST','/files/create-folder',{root,name});ev('info','Создана папка: '+(root==='/'?'':root)+'/'+name,u.name);return{ok:true};
      },
      async frename(b,req,u){
        const root=cleanPath(b.dir,true),from=cleanName(b.from),to=cleanName(b.to);canW(u,fj(root,from));canW(u,fj(root,to));
        await ptCall('PUT','/files/rename',{root,files:[{from,to}]});ev('info','Переименовано: '+from+' → '+to,u.name);return{ok:true};
      },
      async fdelete(b,req,u){
        const root=cleanPath(b.dir,true),name=cleanName(b.name);canW(u,fj(root,name));
        await ptCall('POST','/files/delete',{root,files:[name]});ev('info','Удалено: '+(root==='/'?'':root)+'/'+name,u.name);audit(u,'удаление '+fj(root,name),req);return{ok:true};
      },
    own:{
      async farchive(b,req,u){
        const j=await(await ptCall('GET','/files/list?directory=/')).json();
        const names=(j.data||[]).map(x=>x.attributes.name).filter(n=>!/^archive-.*\.(tar\.gz|zip|tar)$/i.test(n));
        if(!names.length)throw E(400,'Нечего архивировать');
        let r;
        try{r=await fetch(cfg.panel+'/api/client/servers/'+cfg.sid+'/files/compress',{method:'POST',headers:{Authorization:'Bearer '+cfg.key,Accept:'Application/vnd.pterodactyl.v1+json','Content-Type':'application/json'},body:JSON.stringify({root:'/',files:names}),signal:AbortSignal.timeout(900000)})}
        catch(e){throw E(502,'Хостинг не успел создать архив. Если сервер большой, архив мог создаться: нажмите «Готовые архивы».')}
        if(!r.ok){let m='Хостинг не смог создать архив (ошибка '+r.status+'). Если сервер большой, нажмите «Готовые архивы»: архив мог создаться.';try{const e=await r.json();if(e.errors&&e.errors[0]&&e.errors[0].detail)m=e.errors[0].detail}catch(x){}throw E(502,m)}
        const a=(await r.json()).attributes||{};audit(u,'архив: '+a.name,req);ev('info','Создан архив сервера: '+a.name,u.name);
        return{name:a.name,size:a.size||0};
      },
      async farchives(b,req,u){
        const j=await(await ptCall('GET','/files/list?directory=/')).json();
        return{items:(j.data||[]).map(x=>x.attributes).filter(a=>a.is_file&&/^archive-.*\.(tar\.gz|zip|tar)$/i.test(a.name)).map(a=>({name:a.name,size:a.size||0,mod:a.modified_at||''}))};
      },
      async fdl(b,req,u){
        const name=cleanName(b.name);if(!/^archive-[\w.\-]+\.(tar\.gz|zip|tar)$/i.test(name))throw E(400,'Скачать можно только созданный архив');
        const j=await(await ptCall('GET','/files/download?file='+encodeURIComponent('/'+name))).json();
        const url=j.attributes&&j.attributes.url;if(!url)throw E(502,'Хостинг не выдал ссылку для скачивания');
        const t=crypto.randomBytes(18).toString('hex');DL.set(t,{url,name,u:u.name,exp:Date.now()+60000});audit(u,'скачивание архива '+name,req);
        return{path:'/dl/'+t};
      },
      audit(b,req,u){return{items:AUD.slice(-100).reverse()}},
      'catalog/add'(b,req,u){
        const type=['priv','cur','case'].includes(b.type)?b.type:'',id=String(b.id||'').trim(),label=String(b.label||'').trim().slice(0,40),tpl=String(b.tpl||'').trim();
        if(!type||!ID_RE.test(id)||!label)throw E(400,'Заполните тип, имя (латиницей) и название');
        if(tpl.length>200||/[\r\n]/.test(tpl)||!tpl.includes('{player}'))throw E(400,'Команда должна содержать {player} и быть в одну строку');
        CC.custom=(CC.custom||[]).filter(x=>!(x.type===type&&x.id===id)).concat({type,id,label,tpl,tplTemp:type==='priv'&&tpl.includes('{duration}')?tpl:undefined});
        if(CC.custom.length>100)CC.custom.shift();W('catalog.json',CC);return{ok:true};
      },
      'catalog/del'(b,req,u){CC.custom=(CC.custom||[]).filter(x=>!(x.type===b.type&&x.id===b.id));W('catalog.json',CC);return{ok:true}},
      ngrok(b,req,u){
        let d=String(b.domain||'').trim().toLowerCase().replace(/^https?:\/\//,'').replace(/[\/?#].*$/,'');
        const t=b.ntoken?String(b.ntoken).trim():NG.token;
        if(!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9-]+)+$/.test(d))throw E(400,'Домен ngrok, например: name-name-name.ngrok-free.dev');
        if(!/^[A-Za-z0-9_]{20,120}$/.test(t||''))throw E(400,'Нужен authtoken из панели ngrok (длинная строка из букв, цифр и _)');
        NG={domain:d,token:t};W('ngrok.json',NG);restartTunnel();return{...state(u,0),reset:true};
      },
      cloudflare(b,req,u){
        let d=String(b.domain||'').trim().toLowerCase().replace(/^https?:\/\//,'').replace(/[\/?#].*$/,'');
        let t=b.ctoken?String(b.ctoken).trim():CF.token;
        const m=(t||'').match(/(?:service install\s+|--token\s+)?(eyJ[A-Za-z0-9_\-=+\/]{40,})\s*$/);if(m)t=m[1];
        if(!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9-]+)+$/.test(d))throw E(400,'Укажите домен, например: panel.example.com');
        if(!/^eyJ[A-Za-z0-9_\-=+\/]{40,}$/.test(t||''))throw E(400,'Нужен токен туннеля Cloudflare (длинная строка, начинается с eyJ)');
        CF={domain:d,token:t};W('cloudflare.json',CF);restartTunnel();return{...state(u,0),reset:true};
      },
      'cloudflare/off'(b,req,u){CF={domain:'',token:''};W('cloudflare.json',CF);restartTunnel();return{...state(u,0),reset:true}},
      'ngrok/off'(b,req,u){NG={domain:'',token:''};W('ngrok.json',NG);restartTunnel();return{...state(u,0),reset:true}},
      async rcon(b,req,u){
        if(b.mode==='ptero'){
          let origin;try{const x=new URL(String(b.panel||'').trim());if(!/^https?:$/.test(x.protocol))throw 0;origin=x.origin}catch(e){throw E(400,'Укажите адрес панели хостинга, например https://panel.example.com')}
          const sid=String(b.sid||'').trim(),key=b.key?String(b.key).trim():(cfg.mode==='ptero'?cfg.key:'');
          if(!/^[A-Za-z0-9-]{6,40}$/.test(sid))throw E(400,'ID сервера: буквы и цифры из адреса вида /server/xxxxxxxx');
          if(!key||!/^ptlc_[A-Za-z0-9]+$/.test(key))throw E(400,'Нужен клиентский API-ключ, он начинается с ptlc_');
          cfg={mode:'ptero',panel:origin,sid,key,host:'',port:0,password:''};
        }else{
          const host=String(b.host||'').trim(),port=+b.port,pass=b.password?String(b.password):(cfg.mode==='rcon'?cfg.password:'');
          if(host.includes(':'))throw E(400,'В поле IP укажите только адрес, без двоеточия и порта. Порт RCON вводится отдельно.');
          if(!/^[\w.\-]{1,100}$/.test(host)||!(port>0&&port<65536))throw E(400,'Укажите адрес и порт RCON');
          if(!pass)throw E(400,'Укажите пароль RCON');
          cfg={mode:'rcon',host,port,password:pass};
        }
        W('rcon.json',cfg);backoff=0;waitMs=0;
        await connect();return{...state(u,0),reset:true};
      },
      'rcon/off'(b,req,u){cfg={mode:'rcon',host:'',port:0,password:''};W('rcon.json',cfg);clearTimeout(R.timer);rconClose('');ptClose('');return{...state(u,0),reset:true}},
      users(){return{users:users.map(x=>({name:x.name,role:x.role}))}},
      'users/add'(b){
        const name=String(b.name||'').trim(),pw=String(b.password||''),role=b.role;
        if(!NAME.test(name))throw E(400,'Логин: 3–24 символа, латиница, цифры, _ . -');
        if(pw.length<6||pw.length>100)throw E(400,'Пароль: минимум 6 символов');
        if(!ROLES.includes(role))throw E(400,'Неверная роль');
        if(users.some(x=>x.name.toLowerCase()===name.toLowerCase()))throw E(400,'Такой логин уже есть');
        if(users.filter(x=>x.role===role).length>=3)throw E(400,'В этой роли уже 3 пользователя');
        users.push({name,role,...hash(pw)});W('users.json',users);return{ok:true};
      },
      'users/del'(b,req,u){
        const x=users.find(y=>y.name===b.name);if(!x)throw E(404,'Нет такого пользователя');
        if(x.name===u.name)throw E(400,'Нельзя удалить себя');
        users=users.filter(y=>y!==x);W('users.json',users);
        for(const[k,v]of sess)if(v.name===x.name)sess.delete(k);return{ok:true};
      },
      'users/pass'(b){
        const x=users.find(y=>y.name===b.name),pw=String(b.password||'');
        if(!x)throw E(404,'Нет такого пользователя');if(pw.length<6||pw.length>100)throw E(400,'Пароль: минимум 6 символов');
        Object.assign(x,hash(pw));W('users.json',users);
        for(const[k,v]of sess)if(v.name===x.name)sess.delete(k);return{ok:true};
      },
    },
  },
};
async function route(name,b,req){
  if(name==='ping')return{ok:true};
  if(name==='login')return api.login(b,req);
  const fn=Object.hasOwn(api.auth,name)?api.auth[name]:0,own=Object.hasOwn(api.auth.own,name)?api.auth.own[name]:0,h=fn||own;
  if(!h||typeof h!=='function')throw E(404,'Нет такого метода');
  const s=sess.get(b.token);
  if(!s||s.exp<Date.now())throw E(401,'Сессия истекла. Войдите снова.');
  const u=users.find(x=>x.name===s.name);if(!u){sess.delete(b.token);throw E(401,'Учётная запись удалена')}
  if(own&&u.role!=='owner')throw E(403,'Только для владельца');
  {const t=Date.now();let r=RLm.get(b.token);if(!r||t-r.t>60000)r={t,n:0};r.n++;RLm.set(b.token,r);if(r.n>600)throw E(429,'Слишком много запросов. Подождите минуту.')}
  s.exp=Date.now()+TTL;lastSeen=Date.now();return h(b,req,u);
}

function adminSession(req,b){
  const auth=String(req.headers.authorization||'').match(/^Bearer\s+([a-f0-9]{32,80})$/i),token=auth?auth[1]:String(b&&b.token||'');
  const s=sess.get(token);if(!s||s.exp<Date.now())throw E(401,'Сессия истекла. Войдите снова.');
  const u=users.find(x=>x.name===s.name);if(!u){sess.delete(token);throw E(401,'Учётная запись удалена')}
  if(u.role==='viewer')throw E(403,'Автоадмин доступен владельцу и администраторам');
  const t=Date.now();let r=RLm.get(token);if(!r||t-r.t>60000)r={t,n:0};r.n++;RLm.set(token,r);if(r.n>600)throw E(429,'Слишком много запросов. Подождите минуту.');
  s.exp=Date.now()+TTL;lastSeen=t;return u;
}
function serverStatusValue(){const state=String(SERVER_STATE||'unknown').toLowerCase(),resourceFresh=RESOURCE.updatedAt&&Date.now()-RESOURCE.updatedAt<30000;if(cfg.mode==='rcon')return R.connected?'online':'unknown';if(!PT.connected&&!resourceFresh)return'unknown';if(state==='running')return'online';if(['offline','stopped','stopping','crashed'].includes(state))return'offline';return'unknown'}
async function serverOverview(){
  if(Date.now()-lastTpsQuery>60000&&(cfg.mode==='ptero'?PT.connected:R.connected)){lastTpsQuery=Date.now();if(cfg.mode==='ptero')runCmd('tps').catch(()=>{});else try{captureTps(noColor(await rcon('tps')))}catch(e){}}
  let rootBytes=null,rootFiles=null,logBytes=null;
  if(cfg.mode==='ptero'&&configured()&&PT.connected){
    try{const j=await(await ptCall('GET','/files/list?directory=%2F')).json(),root=(j.data||[]).map(x=>x.attributes);rootBytes=0;rootFiles=0;let sizesKnown=true;for(const f of root)if(f&&f.is_file){rootFiles++;if(f.size!==null&&f.size!==undefined&&Number.isFinite(Number(f.size)))rootBytes+=Number(f.size);else sizesKnown=false}if(!sizesKnown)rootBytes=null}catch(e){}
    try{const j=await(await ptCall('GET','/files/list?directory=%2Flogs')).json(),logs=(j.data||[]).map(x=>x.attributes),log=logs.find(x=>x.name==='latest.log');if(log&&log.size!==null&&log.size!==undefined&&Number.isFinite(Number(log.size)))logBytes=Number(log.size)}catch(e){}
  }else if(cfg.mode==='rcon'){try{const rel=adminAgent.status(true).config.logPath,abs=rel&&path.resolve(DIR,rel);if(abs&&abs!==DIR&&!abs.startsWith(DIR+path.sep))throw new Error('path');if(abs)logBytes=fs.statSync(abs).size}catch(e){}}
  const resourceFresh=RESOURCE.updatedAt&&Date.now()-RESOURCE.updatedAt<30000,serverConnected=cfg.mode==='ptero'?PT.connected:R.connected;
  return{status:serverStatusValue(),serverState:SERVER_STATE,players:P.names.slice(),onlineCount:serverConnected&&P.lastPollAt?P.names.length:null,maxPlayers:P.max||null,lastPlayerUpdate:P.lastPollAt||0,latency:P.lat.length?Math.round(P.lat.reduce((a,b)=>a+b,0)/P.lat.length):null,tps:TPS.updatedAt&&Date.now()-TPS.updatedAt<180000?TPS:null,resources:cfg.mode==='ptero'&&resourceFresh?RESOURCE:null,uptime:cfg.mode==='ptero'&&resourceFresh?RESOURCE.uptime:null,rootBytes,rootFiles,logBytes,schedule:SCHEDULE.map(x=>({...x})),canRestart:cfg.mode==='ptero',mode:cfg.mode};
}
async function serverFileList(dir){const r=await ptCall('GET','/files/list?directory='+encodeURIComponent(dir)),j=await r.json();return(j.data||[]).map(x=>x.attributes).filter(Boolean)}
async function serverPlugins(){
  if(cfg.mode!=='ptero'||!configured())return{supported:false,items:[],note:'Список файлов доступен только после настройки API панели хостинга.'};
  let files;try{files=await serverFileList('/plugins')}catch(e){return{supported:false,items:[],note:'Не удалось получить список файлов: '+String(e.message||e).slice(0,120)}}
  const items=files.filter(x=>x.is_file&&/\.jar$/i.test(x.name)).map(x=>{const m=x.name.match(/(?:[-_])([0-9]+(?:\.[0-9A-Za-z-]+)+)(?=\.jar$)/i);return{name:x.name,version:m?m[1]:'—',size:x.size!==null&&x.size!==undefined&&Number.isFinite(Number(x.size))?Number(x.size):null,modified:x.modified_at||'',state:'Файл найден · активность не проверялась'}}).sort((a,b)=>a.name.localeCompare(b.name));
  return{supported:true,items,note:'Версия берётся из имени JAR, а наличие файла не гарантирует, что плагин успешно загрузился.'};
}
async function serverWorlds(){
  if(cfg.mode!=='ptero'||!configured())return{supported:false,items:[],note:'Список папок миров доступен только после настройки API панели хостинга.'};
  let rows;try{rows=await serverFileList('/')}catch(e){return{supported:false,items:[],note:'Не удалось получить список папок: '+String(e.message||e).slice(0,120)}}
  const known=new Set(['plugins','logs','config','mods','libraries','versions','crash-reports','cache','resourcepacks','datapacks']);
  const items=rows.filter(x=>!x.is_file&&(/^(world|world_[a-z0-9_-]+)$/i.test(x.name)||!known.has(x.name.toLowerCase())&&/world/i.test(x.name))).map(x=>({name:x.name,size:null,modified:x.modified_at||'',info:/nether/i.test(x.name)?'Папка мира · вероятно Нижний мир':/end/i.test(x.name)?'Папка мира · вероятно Край':'Папка мира'}));
  return{supported:true,items,note:'Показаны папки из корня; общий размер папок и список загруженных миров API не сообщает.'};
}
async function serverLogs(level='all'){
  let text='',file='logs/latest.log';
  try{
    if(cfg.mode==='ptero'){const r=await ptCall('GET','/files/contents?file='+encodeURIComponent('/'+file)),buf=Buffer.from(await r.arrayBuffer());text=buf.subarray(Math.max(0,buf.length-1024*1024)).toString('utf8')}
    else{const rel=adminAgent.status(true).config.logPath||file,abs=path.resolve(DIR,rel);if(abs!==DIR&&!abs.startsWith(DIR+path.sep))throw E(400,'Путь к логу выходит за папку проекта');file=rel;const st=fs.statSync(abs);text=fs.readFileSync(abs,'utf8').slice(-1024*1024)}
  }catch(e){return{file,items:[],note:'Не удалось прочитать latest.log: '+String(e.message||e).slice(0,140)}}
  const re={error:/\b(ERROR|SEVERE|FATAL|Exception|Caused by:)\b/i,warn:/\b(WARN|WARNING)\b/i,info:/\b(INFO|joined the game|left the game)\b/i};let items=text.split(/\r?\n/).filter(Boolean);if(re[level])items=items.filter(x=>re[level].test(x));return{file,items:items.slice(-250).reverse(),note:''};
}
async function adminRoute(name,b,req){
  if(!adminAgent)throw E(503,'Модуль автоадмина не загружен');
  const u=adminSession(req,b||{}),owner=u.role==='owner',method=req.method;
  const requireOwner=()=>{if(!owner)throw E(403,'Управлять автоадмином может только владелец')};
  try{
    if(method==='GET'){
      if(name==='status')return adminAgent.status(owner);
      if(name==='log')return{items:adminAgent.getLog(+(new URL(req.url,'http://localhost').searchParams.get('limit')||100))};
      if(name==='anomalies')return{items:adminAgent.getAnomalies(+(new URL(req.url,'http://localhost').searchParams.get('limit')||100))};
      if(name==='rules')return{items:adminAgent.getRules()};
      if(name==='autoreplies')return{items:adminAgent.getReplies()};
      if(name==='events')return{items:adminAgent.getEvents()};
      if(name==='dashboard')return{status:adminAgent.status(owner),log:adminAgent.getLog(80),anomalies:adminAgent.getAnomalies(60),rules:adminAgent.getRules(),autoreplies:adminAgent.getReplies(),events:adminAgent.getEvents()};
      if(name==='server/overview')return await serverOverview();
      if(name==='server/plugins')return await serverPlugins();
      if(name==='server/worlds')return await serverWorlds();
      if(name==='server/logs')return await serverLogs(new URL(req.url,'http://localhost').searchParams.get('level')||'all');
      if(name==='site/content')return{content:PUBLIC_CONTENT,events:PUBLIC_EVENTS.slice(-100).reverse()};
      throw E(404,'Нет такого маршрута автоадмина');
    }
    if(method!=='POST')throw E(405,'Метод не поддерживается');
    if(name==='toggle'){requireOwner();if(typeof b.enabled!=='boolean')throw E(400,'Поле enabled должно быть true или false');const s=adminAgent.setEnabled(b.enabled,u.name);audit(u,'автоадмин '+(b.enabled?'включён':'выключен'),req);return s}
    if(name==='rules/reload'){requireOwner();const r=adminAgent.reloadRules();audit(u,'автоадмин: перечитаны правила ('+r.count+')',req);return r}
    if(name==='event'){requireOwner();const r=await adminAgent.runEvent(b.id,u.name);audit(u,'автоадмин: ивент '+String(b.id||''),req);return r}
    if(name==='config'){requireOwner();const r=adminAgent.updateConfig(b);audit(u,'автоадмин: настройки обновлены',req);return r}
    if(name==='server/schedule/save'){requireOwner();const job=scheduleSave(b);audit(u,'расписание: '+job.name+' '+job.time+' ('+job.action+')',req);return{job,items:SCHEDULE}}
    if(name==='server/schedule/delete'){requireOwner();SCHEDULE=SCHEDULE.filter(x=>x.id!==String(b.id||''));W('scheduler.json',SCHEDULE);audit(u,'расписание: задача удалена '+String(b.id||''),req);return{items:SCHEDULE}}
    if(name==='site/content/save'){requireOwner();const server=b.server&&typeof b.server==='object'?b.server:{};PUBLIC_CONTENT.server={build:String(server.build||'').replace(/[\r\n\x00-\x1f]/g,' ').trim().slice(0,80),summary:String(server.summary||'').replace(/[\r\n\x00-\x1f]/g,' ').trim().slice(0,500),features:(Array.isArray(server.features)?server.features:[]).map(x=>String(x).replace(/[\r\n\x00-\x1f]/g,' ').trim().slice(0,100)).filter(Boolean).slice(0,30)};W('public_content.json',PUBLIC_CONTENT);audit(u,'сайт: данные сборки обновлены',req);return{content:PUBLIC_CONTENT}}
    if(name==='site/news/save'){requireOwner();const id=String(b.id||'').trim(),title=String(b.title||'').replace(/[\r\n\x00-\x1f]/g,' ').trim().slice(0,100),text=String(b.text||'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').trim().slice(0,1000),type=['news','event'].includes(b.type)?b.type:'news',date=String(b.date||'').trim().slice(0,30);if(title.length<2||text.length<2)throw E(400,'Заполните заголовок и описание новости');if(date&&(!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))))throw E(400,'Некорректная дата');const rec={id:id||crypto.randomBytes(6).toString('hex'),title,text,type,date,enabled:b.enabled===true,updatedAt:Date.now()};const old=PUBLIC_CONTENT.news.find(x=>x.id===id);if(!old&&PUBLIC_CONTENT.news.length>=100)throw E(400,'Лимит публикаций — 100');PUBLIC_CONTENT.news=PUBLIC_CONTENT.news.filter(x=>x.id!==rec.id).concat(rec).sort((a,b)=>(b.date||'').localeCompare(a.date||''));W('public_content.json',PUBLIC_CONTENT);audit(u,'сайт: '+type+' «'+title+'» обновлена',req);return{items:PUBLIC_CONTENT.news}}
    if(name==='site/news/delete'){requireOwner();PUBLIC_CONTENT.news=PUBLIC_CONTENT.news.filter(x=>x.id!==String(b.id||''));W('public_content.json',PUBLIC_CONTENT);audit(u,'сайт: публикация удалена '+String(b.id||''),req);return{items:PUBLIC_CONTENT.news}}
    throw E(404,'Нет такого маршрута автоадмина');
  }catch(e){if(e.code)throw e;throw E(400,String(e.message||e).slice(0,240))}
}
function publicDashboard(){
  const status=serverStatusValue(),resourceFresh=RESOURCE.updatedAt&&Date.now()-RESOURCE.updatedAt<30000,serverConnected=cfg.mode==='ptero'?PT.connected:R.connected;
  const leaderboard=Object.entries(KP).map(([name,v])=>({name,firstSeen:+v.first||0,lastSeen:+v.last||0,joins:Math.max(0,+v.joins||0)})).sort((a,b)=>b.joins-a.joins||a.firstSeen-b.firstSeen).slice(0,10);
  const news=(PUBLIC_CONTENT.news||[]).filter(x=>x.enabled).slice().sort((a,b)=>(b.date||'').localeCompare(a.date||'')).slice(0,12);
  return{server:{status,mode:cfg.mode,online:serverConnected&&P.lastPollAt?P.names.length:null,max:P.max||null,players:P.names.slice().sort((a,b)=>a.localeCompare(b)),lastUpdated:P.lastPollAt||PT.since||R.since||0,latency:P.lat.length?Math.round(P.lat.reduce((a,b)=>a+b,0)/P.lat.length):null,tps:TPS.updatedAt&&Date.now()-TPS.updatedAt<180000?TPS.one:null,cpu:cfg.mode==='ptero'&&resourceFresh?RESOURCE.cpuAbsolute:null,ramBytes:cfg.mode==='ptero'&&resourceFresh?RESOURCE.memoryBytes:null,uptime:cfg.mode==='ptero'&&resourceFresh?RESOURCE.uptime:null},leaderboard,news,events:PUBLIC_EVENTS.slice(-30).reverse(),build:PUBLIC_CONTENT.server||{build:'',summary:'',features:[]},playerCount:Object.keys(KP).length};
}
function publicRoute(name,b,req){
  if(req.method==='GET'&&name==='dashboard'){shopRate(req,'public-dashboard',120);publicSeenAt=Date.now();const connected=cfg.mode==='ptero'?PT.connected:R.connected;if(connected&&Date.now()-lastTpsQuery>60000){lastTpsQuery=Date.now();if(cfg.mode==='ptero')runCmd('tps').catch(()=>{});else rcon('tps').then(x=>captureTps(noColor(x))).catch(()=>{})}if(cfg.mode==='rcon'&&R.connected&&Date.now()-publicPollAt>15000){publicPollAt=Date.now();poll(true)}return publicDashboard()}
  if(req.method==='POST'&&name==='player'){shopRate(req,'public-profile',60);const player=String(b.player||'').trim();if(!/^[A-Za-z0-9_]{3,16}$/.test(player))throw E(400,'Некорректный ник');const key=Object.keys(KP).find(x=>x.toLowerCase()===player.toLowerCase());if(!key)throw E(404,'Профиль пока не найден: игрок должен зайти на сервер');const v=KP[key];return{player:key,online:isOn(key),firstSeen:+v.first||0,lastSeen:+v.last||0,joins:Math.max(0,+v.joins||0),recentEvents:PUBLIC_EVENTS.filter(x=>x.player.toLowerCase()===key.toLowerCase()).slice(-20).reverse()}}
  throw E(404,'Нет такого маршрута сайта');
}
function shopViewer(req,b){

  const auth=String(req.headers.authorization||'').match(/^Bearer\s+([a-f0-9]{32,80})$/i),token=auth?auth[1]:String(b&&b.token||'');
  const s=sess.get(token);if(!s||s.exp<Date.now())throw E(401,'Сессия истекла. Войдите снова.');
  const u=users.find(x=>x.name===s.name);if(!u){sess.delete(token);throw E(401,'Учётная запись удалена')}
  if(u.role!=='owner')throw E(403,'Магазином и заказами управляет только владелец');
  s.exp=Date.now()+TTL;lastSeen=Date.now();return u;
}
function shopRate(req,key,limit=40){
  const ip=ipOf(req),now=Date.now(),slot=ip+'|'+key;let r=shopRates.get(slot);
  if(!r||now-r.t>60000)r={t:now,n:0};r.n++;shopRates.set(slot,r);
  if(r.n>limit)throw E(429,'Слишком много запросов магазина. Подождите минуту.');
  if(shopRates.size>5000)for(const[k,v]of shopRates)if(now-v.t>120000)shopRates.delete(k);
}
function rubles(kopecks){return kopecks%100===0?String(kopecks/100):(kopecks/100).toFixed(2)}
function shopRoute(name,b,req){
  try{
    if(req.method==='GET'){
      if(name==='catalog')return shopStore.getPublic();
      if(name==='admin'){
        shopViewer(req,b);
        return shopStore.adminData();
      }
      throw E(404,'Нет такого маршрута магазина');
    }
    if(req.method!=='POST')throw E(405,'Метод не поддерживается');
    if(name==='quote'){
      shopRate(req,'quote',60);
      const q=shopStore.quote({...b,player:b.player});return{quote:q};
    }
    if(name==='order'){
      shopRate(req,'order',8);
      const user=String(process.env.SHOP_TELEGRAM||'MrShuryamba').replace(/^@/,'');
      if(!/^[A-Za-z0-9_]{5,32}$/.test(user))throw E(503,'Telegram продавца не настроен');
      const made=shopStore.createOrder(b);
      const q=made.quote,amount=rubles(q.totalKopecks),discount=q.discountKopecks?'; скидка '+rubles(q.discountKopecks)+' ₽':'',text='Заказ '+made.order.id+' · '+q.name+(q.kind==='elytrik'?' × '+q.qty:'')+' · ник '+made.order.player+' · итого '+amount+' ₽'+discount+(q.code?' · промокод '+q.code:'');
      return{order:made.order,telegramUrl:'https://t.me/'+user+'?text='+encodeURIComponent(text)};
    }
    if(name.startsWith('admin/')){
      const u=shopViewer(req,b),owner=u.role==='owner',action=name.slice(6),requireOwner=()=>{if(!owner)throw E(403,'Изменять магазин может только владелец')};
      if(action==='product/save'){requireOwner();const r=shopStore.saveProduct(b);audit(u,'магазин: товар '+r.name+' сохранён',req);return{product:r}}
      if(action==='product/delete'){requireOwner();const r=shopStore.deleteProduct(String(b.id||''));audit(u,'магазин: товар удалён '+String(b.id||''),req);return r}
      if(action==='promo/save'){requireOwner();const r=shopStore.savePromo(b);audit(u,'магазин: промокод '+r.code+' сохранён',req);return{promo:r}}
      if(action==='promo/delete'){requireOwner();const r=shopStore.deletePromo(String(b.code||''));audit(u,'магазин: промокод '+String(b.code||'')+' удалён',req);return r}
      if(action==='currency/save'){requireOwner();const r=shopStore.updateCurrency(b);audit(u,'магазин: цены Элитриков обновлены',req);return{currency:r}}
      if(action==='order/status'){requireOwner();const r=shopStore.setOrderStatus(b,u.name);audit(u,'магазин: заказ '+r.id+' → '+r.status,req);return{order:r}}
      throw E(404,'Нет такого действия магазина');
    }
    throw E(404,'Нет такого маршрута магазина');
  }catch(e){if(e.code)throw e;throw E(400,String(e.message||e).slice(0,240))}
}

/* ---- HTTP ---- */
const files={'/':['index.html','text/html; charset=utf-8'],'/panel':['index.html','text/html; charset=utf-8'],'/panel/':['index.html','text/html; charset=utf-8'],'/index.html':['index.html','text/html; charset=utf-8'],'/icon.png':['icon.png','image/png'],'/images/elytrum-hero.jpg':['public/images/elytrum-hero.jpg','image/jpeg'],'/images/elytrum-village.jpg':['public/images/elytrum-village.jpg','image/jpeg'],'/images/elytrum-cavern.jpg':['public/images/elytrum-cavern.jpg','image/jpeg'],'/images/elytrum-forest.jpg':['public/images/elytrum-forest.jpg','image/jpeg'],'/images/elytrum-harbor.jpg':['public/images/elytrum-harbor.jpg','image/jpeg'],'/images/elytrum-peaks.jpg':['public/images/elytrum-peaks.jpg','image/jpeg'],'/images/elytrum-garden.jpg':['public/images/elytrum-garden.jpg','image/jpeg'],'/images/elytrum-ruins.jpg':['public/images/elytrum-ruins.jpg','image/jpeg'],'/images/rank-elytrum.svg':['public/images/rank-elytrum.svg','image/svg+xml; charset=utf-8'],'/images/rank-sponsor.svg':['public/images/rank-sponsor.svg','image/svg+xml; charset=utf-8'],'/images/rank-divine.svg':['public/images/rank-divine.svg','image/svg+xml; charset=utf-8'],'/images/rank-legend.svg':['public/images/rank-legend.svg','image/svg+xml; charset=utf-8'],'/images/rank-platinum.svg':['public/images/rank-platinum.svg','image/svg+xml; charset=utf-8'],'/images/rank-ultra.svg':['public/images/rank-ultra.svg','image/svg+xml; charset=utf-8'],'/images/rank-deluxe.svg':['public/images/rank-deluxe.svg','image/svg+xml; charset=utf-8'],'/images/rank-chorus.svg':['public/images/rank-chorus.svg','image/svg+xml; charset=utf-8'],'/images/rank-elytrik.svg':['public/images/rank-elytrik.svg','image/svg+xml; charset=utf-8'],'/shop.js':['public/shop.js','text/javascript; charset=utf-8']};
const hdr={'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cache-Control':'no-store','X-Frame-Options':'DENY','X-Robots-Tag':'noindex, nofollow','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=()','Cross-Origin-Resource-Policy':'same-origin',
  'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"};
http.createServer((req,res)=>{
  const url=req.url.split('?')[0];
  if(url.startsWith('/api/')){
    const isAdmin=url.startsWith('/api/admin/'),isShop=url.startsWith('/api/shop/'),isPublic=url.startsWith('/api/public/');
    const respond=async(p,b)=>{try{const j=isAdmin?await adminRoute(url.slice('/api/admin/'.length),b,req):isShop?await shopRoute(url.slice('/api/shop/'.length),b,req):isPublic?await publicRoute(url.slice('/api/public/'.length),b,req):await route(p,b,req);res.writeHead(200,{...hdr,'Cache-Control':'no-store','Content-Type':'application/json'});res.end(JSON.stringify(j))}catch(e){if(!res.headersSent){res.writeHead(e.code||500,{...hdr,'Cache-Control':'no-store','Content-Type':'application/json'});res.end(JSON.stringify({error:e.code?e.message:'Внутренняя ошибка'}))}if(!e.code)console.error(e)}};
    if((isAdmin||isShop||isPublic)&&req.method==='GET'){respond('',{});return}
    if(req.method!=='POST'){res.writeHead(405,{...hdr,'Allow':(isAdmin||isShop||isPublic)?'GET, POST':'POST'});return res.end(JSON.stringify({error:'Метод не поддерживается'}))}
    let raw='',big=false;const LIM=url==='/api/fwrite'?2.2e6:20000;req.setEncoding('utf8');
    req.on('data',d=>{raw+=d;if(raw.length>LIM){big=true;req.destroy()}});
    req.on('end',async()=>{
      if(big)return;
      let b={};try{b=raw?JSON.parse(raw):{}}catch(e){res.writeHead(400,{...hdr,'Content-Type':'application/json'});return res.end(JSON.stringify({error:'Некорректный JSON'}))}
      await respond(url.slice(5),b);
    });return;
  }
  if(url.startsWith('/dl/')){
    const k=url.slice(4),d=DL.get(k);DL.delete(k);
    if(!d||d.exp<Date.now()){res.writeHead(404,hdr);return res.end('Ссылка устарела. Создайте новую в панели.')}
    (async()=>{try{
      const r=await fetch(d.url,{signal:AbortSignal.timeout(6*3600e3)});if(!r.ok||!r.body)throw new Error('http');
      res.writeHead(200,{...hdr,'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+d.name+'"',...(r.headers.get('content-length')?{'Content-Length':r.headers.get('content-length')}:{})});
      const rs=require('stream').Readable.fromWeb(r.body);rs.on('error',()=>res.destroy());rs.pipe(res);
      res.on('finish',()=>{ptCall('POST','/files/delete',{root:'/',files:[d.name]}).catch(()=>{})});
    }catch(e){if(!res.headersSent){res.writeHead(502,hdr);res.end('Не удалось скачать архив с хостинга')}else res.destroy()}})();
    return;
  }
  if(url==='/music.mp3'){
    const fp=path.join(DIR,'music.mp3');
    fs.stat(fp,(e,st)=>{
      if(e||!st.isFile()){res.writeHead(404,hdr);return res.end()}
      let a=0,z=st.size-1,code=200;const m=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range||'');
      if(m&&(m[1]||m[2])){if(m[1]===''){a=Math.max(0,st.size-(+m[2]));}else{a=+m[1];if(m[2])z=Math.min(z,+m[2])}code=206;if(a>z||a>=st.size){res.writeHead(416,{...hdr,'Content-Range':'bytes */'+st.size});return res.end()}}
      const h={...hdr,'Content-Type':'audio/mpeg','Accept-Ranges':'bytes','Content-Length':z-a+1,'Cache-Control':'private, max-age=3600'};if(code===206)h['Content-Range']='bytes '+a+'-'+z+'/'+st.size;
      res.writeHead(code,h);if(req.method==='HEAD')return res.end();
      fs.createReadStream(fp,{start:a,end:z}).on('error',()=>res.destroy()).pipe(res);
    });return;
  }
  const f=files[url];if(!f){res.writeHead(404,hdr);return res.end('Not found')}
  fs.readFile(path.join(DIR,f[0]),(err,d)=>{if(err){res.writeHead(500,hdr);return res.end('Нет файла '+f[0])}res.writeHead(200,{...hdr,...(f[0]==='index.html'?{'X-Robots-Tag':'all'}:{}),...(f[1].startsWith('image/')?{'Cache-Control':'public, max-age=86400'}:{}),'Content-Type':f[1]});res.end(d)});
}).listen(PORT,process.env.HOST||'0.0.0.0');


/* ---- UPnP: панель сама открывает порт на роутере ---- */
const dgram=require('dgram');
const UP={ok:false,ip:'',ports:[],error:'',lan:''};
const lanIp=()=>{for(const l of Object.values(os.networkInterfaces()))for(const a of l||[])if(a.family==='IPv4'&&!a.internal&&/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address))return a.address;return ''};
function ssdp(){return new Promise(res=>{
  const s=dgram.createSocket('udp4');let done=false;const fin=v=>{if(done)return;done=true;try{s.close()}catch(e){}res(v)};
  s.on('message',m=>{const l=/^location:\s*(\S+)/im.exec(String(m));if(l)fin(l[1])});s.on('error',()=>fin(null));
  s.bind(0,()=>{for(const st of ['urn:schemas-upnp-org:device:InternetGatewayDevice:1','urn:schemas-upnp-org:service:WANIPConnection:1','upnp:rootdevice'])
    try{s.send(Buffer.from('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: '+st+'\r\n\r\n'),1900,'239.255.255.250')}catch(e){fin(null)}});
  setTimeout(()=>fin(null),5000)})}
async function soap(ctl,type,act,args){
  const body='<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:'+act+' xmlns:u="'+type+'">'+args+'</u:'+act+'></s:Body></s:Envelope>';
  const r=await fetch(ctl,{method:'POST',headers:{'Content-Type':'text/xml; charset="utf-8"',SOAPAction:'"'+type+'#'+act+'"'},body,signal:AbortSignal.timeout(7000)});
  const t=await r.text();if(!r.ok)throw new Error((/<errorDescription>(.*?)</.exec(t)||[])[1]||'HTTP '+r.status);return t}
async function upnpRun(){
  if(process.env.NO_UPNP||fs.existsSync(path.join(DATA,'upnp-off.txt')))return;
  try{
    const lan=lanIp();if(!lan)throw new Error('не найден адрес компьютера в домашней сети');UP.lan=lan;
    const loc=await ssdp();if(!loc)throw new Error('роутер не отвечает на UPnP (включите UPnP в настройках роутера)');
    const xml=await (await fetch(loc,{signal:AbortSignal.timeout(7000)})).text(),base=new URL(loc);
    let svc=null;for(const m of xml.matchAll(/<service>([\s\S]*?)<\/service>/g)){const t=/<serviceType>(urn:[^<]*WAN(?:IP|PPP)Connection:\d)<\/serviceType>/.exec(m[1]),c=/<controlURL>([^<]+)<\/controlURL>/.exec(m[1]);if(t&&c){svc={type:t[1],ctl:new URL(c[1],base).href};break}}
    if(!svc)throw new Error('на роутере не найдена служба проброса портов');
    let ip='';try{ip=(/<NewExternalIPAddress>([^<]*)</.exec(await soap(svc.ctl,svc.type,'GetExternalIPAddress',''))||[])[1]||''}catch(e){}
    const ports=[];
    for(const ext of [...new Set([PORT,80])]){
      const mk=lease=>soap(svc.ctl,svc.type,'AddPortMapping','<NewRemoteHost></NewRemoteHost><NewExternalPort>'+ext+'</NewExternalPort><NewProtocol>TCP</NewProtocol><NewInternalPort>'+PORT+'</NewInternalPort><NewInternalClient>'+lan+'</NewInternalClient><NewEnabled>1</NewEnabled><NewPortMappingDescription>Elytrum panel</NewPortMappingDescription><NewLeaseDuration>'+lease+'</NewLeaseDuration>');
      try{await mk(0)}catch(e){try{await mk(3600)}catch(e2){continue}}
      ports.push(ext)}
    if(!ports.length)throw new Error('роутер отклонил открытие порта');
    UP.ok=true;UP.ip=ip;UP.ports=ports;UP.error='';
    const cg=/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip);
    console.log('\nUPnP: порт '+ports.join(', ')+' открыт на роутере.');
    if(ip&&!cg){console.log('Ссылка из интернета: http://'+ip+(ports.includes(80)?'':':'+ports[0])+'  (запасная: http://'+ip+':'+PORT+')')}
    else{UP.error='у провайдера «серый» IP ('+(ip||'не определён')+'), из интернета напрямую не зайти';console.log('Внимание: '+UP.error+'. Используйте Cloudflare-ссылку.')}
  }catch(e){UP.ok=false;UP.error=e.message;console.log('UPnP: не удалось открыть порт: '+e.message+'. Используйте Cloudflare-ссылку или откройте порт '+PORT+' на роутере вручную.')}
  try{W('upnp.json',UP)}catch(e){}
}
setTimeout(upnpRun,1500);setInterval(upnpRun,30*60*1000);

/* ---- публичная ссылка без проброса портов: localhost.run через ssh, запасной вариант cloudflared ---- */
const URL_RE=/https:\/\/(?!admin\.|api\.)(?:[a-z0-9-]+\.)+(?:lhr\.life|localhost\.run|trycloudflare\.com)/;
const exeCf=path.join(DIR,process.platform==='win32'?'cloudflared.exe':'cloudflared');
const PROV=[
  {name:'localhost.run',cmd:'ssh',args:['-o','BatchMode=yes','-o','ConnectTimeout=15','-o','StrictHostKeyChecking=accept-new','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3','-o','TCPKeepAlive=yes','-o','ExitOnForwardFailure=yes','-R','80:127.0.0.1:'+PORT,'nokey@localhost.run']},
  {name:'cloudflared',cmd:exeCf,args:['tunnel','--url','http://127.0.0.1:'+PORT,'--no-autoupdate','--protocol','http2'],need:exeCf},
];
/* если cloudflared.exe не скачался батником — докачиваем сами */
async function ensureCf(){
  if(fs.existsSync(exeCf)||process.platform!=='win32')return;
  try{console.log('Скачиваю cloudflared для публичной ссылки...');
    const r=await fetch('https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe',{redirect:'follow',signal:AbortSignal.timeout(120000)});
    if(!r.ok)throw new Error('HTTP '+r.status);
    fs.writeFileSync(exeCf,Buffer.from(await r.arrayBuffer()));
  }catch(e){console.log('Не удалось скачать cloudflared: '+e.message)}
}
let pi=0,tries=0,curTun=null,wdFail=0,tunTimer=null;
const exeNg=path.join(DIR,process.platform==='win32'?'ngrok.exe':'ngrok');
/* ngrok со своим постоянным доменом: запускается первым, если домен и токен заданы */
function ngrokProv(){
  if(!(NG.domain&&NG.token))return null;
  return{name:'ngrok',perm:true,domain:NG.domain,ready:/started tunnel|obj=tunnels[^\n]*url=/i,setErr:v=>{ngErr=v},
    errOf:t=>{const e=t.match(/ERR_NGROK_\d+/)||t.match(/err="([^"]+)"/);return e&&(e[1]||e[0])},
    noExe:'Программа ngrok не найдена. Установите её (winget install ngrok -s msstore) или положите ngrok.exe рядом с server.js',cmd:fs.existsSync(exeNg)?exeNg:'ngrok',
    args:['http','127.0.0.1:'+PORT,'--url','https://'+NG.domain,'--log','stdout','--log-format','logfmt'],
    env:{...process.env,NGROK_AUTHTOKEN:NG.token}};
}
/* Cloudflare Tunnel со своим доменом (именованный туннель, ссылка не меняется) */
function cfProv(){
  if(!(CF.domain&&(CF.token||CF.name)))return null;
  const loc=!CF.token;/* туннель создан батником (cloudflared tunnel login): запуск по имени */
  return{name:'cloudflare',perm:true,domain:CF.domain,
    ready:/Registered tunnel connection|Connection [0-9a-f-]+ registered/i,
    setErr:v=>{cfErr=v},
    errOf:t=>{const e=t.match(/(Unauthorized[^\n]*|Invalid tunnel secret[^\n]*|failed to (?:unmarshal|parse)[^\n]*|Provided Tunnel token is not valid[^\n]*)/i);return e&&e[1]},
    noExe:'Программа cloudflared не найдена. Скачайте её (winget install Cloudflare.cloudflared) или положите cloudflared.exe рядом с server.js',
    cmd:fs.existsSync(exeCf)?exeCf:'cloudflared',
    args:loc?['tunnel','--no-autoupdate','--protocol','http2','run','--url','http://127.0.0.1:'+PORT,String(CF.name)]:['tunnel','--no-autoupdate','--protocol','http2','run'],
    env:loc?process.env:{...process.env,TUNNEL_TOKEN:CF.token}};
}
function restartTunnel(){
  if(process.env.NO_TUNNEL)return;
  clearTimeout(tunTimer);pi=0;tries=0;ngErr='';cfErr='';wdFail=0;pub='';
  const old=curTun;curTun=null;
  if(old){old.__stop=true;try{old.kill()}catch(e){}}
  setTimeout(tunnel,old?800:0);
}
/* сторожок: если ссылка перестала отвечать («no tunnel»), перезапускаем туннель */
setInterval(async()=>{
  if(!pub||!curTun)return;
  try{const r=await fetch(pub+'/api/ping',{cache:'no-store',headers:{'ngrok-skip-browser-warning':'1'},signal:AbortSignal.timeout(10000)});const j=await r.json();if(!j.ok)throw 0;wdFail=0}
  catch(e){if(++wdFail>=2){wdFail=0;console.log('Публичная ссылка перестала отвечать, перезапускаю туннель...');try{curTun.kill()}catch(x){}}}
},45000);
function tunnel(){
  if(curTun&&curTun.exitCode===null&&!curTun.__stop)return;
  const ng=ngrokProv(),cf=cfProv();
  const list=(cf?[cf]:[]).concat(ng?[ng]:[]).concat(PROV.filter(p=>!p.need||fs.existsSync(p.need)));
  if(!list.length)return console.log('Нет программ для публичной ссылки. Панель доступна по IP.');
  const p=list[pi%list.length];let got=false,done=false,log='';
  const wait=setTimeout(()=>{if(!got){console.log(p.name+': ссылка не появилась за 40 с, пробую другой способ.'+(log?'\n'+log.slice(-300):''));if(p.perm&&!p.err)p.setErr(p.name+' не ответил за 40 секунд');try{c.kill()}catch(e){}}},40000);
  console.log('Публичная ссылка: пробую '+p.name+'...');
  const c=cp.spawn(p.cmd,p.args,{windowsHide:true,env:p.env||process.env});curTun=c;wdFail=0;
  const announce=()=>console.log('\n=============================================\n Ссылка для входа с любого устройства:\n '+pub+'\n=============================================\n');
  const scan=d=>{const t=String(d);log+=t;
    if(p.perm){
      const e=p.errOf(t);if(e&&!got){p.err=1;p.setErr(e.slice(0,160))}
      if(!got&&p.ready.test(t)){pub='https://'+p.domain;got=true;tries=0;p.setErr('');announce()}
      return}
    const m=t.match(URL_RE);if(m&&m[0]!==pub){pub=m[0];got=true;tries=0;announce()}};
  c.stdout.on('data',scan);c.stderr.on('data',scan);
  const end=why=>{if(done)return;done=true;clearTimeout(wait);if(c.__stop)return;pub='';
    if(!got){pi++;if(++tries>=list.length*2){console.log('Публичную ссылку получить не удалось ('+why+'). Панель доступна по IP, адреса указаны выше.');return}}
    const d=got?3000:10000;console.log('Публичная ссылка пропала ('+why+'), новая попытка через '+d/1000+' с... Старая ссылка больше не работает, возьмите новую.');tunTimer=setTimeout(tunnel,d)};
  c.on('error',e=>{if(p.perm)p.setErr(e.code==='ENOENT'?p.noExe:String(e.message));end(p.name+': '+e.code)});
  c.on('exit',code=>{if(!got&&log)console.log(p.name+' вывод: '+log.trim().slice(-400));end(p.name+' остановился, код '+code)});
  process.once('exit',()=>c.kill());
}

/* ---- старт ---- */
async function ensureOwner(){
  if(users.some(u=>u.role==='owner'))return;
  let n=process.env.OWNER_LOGIN,p=process.env.OWNER_PASS;
  if(!(n&&p)){
    const q=rl.createInterface({input:process.stdin,output:process.stdout}),ask=t=>new Promise(r=>q.question(t,r));
    console.log('\nПервый запуск: создайте учётную запись владельца.');
    for(;;){n=(await ask('Логин (латиница/цифры, 3-24): ')).trim();if(NAME.test(n))break;console.log('Неверный логин')}
    for(;;){p=await ask('Пароль (минимум 6 символов): ');if(p.length>=6)break;console.log('Слишком короткий')}
    q.close();
  }
  users.push({name:n,role:'owner',...hash(p)});W('users.json',users);console.log('Владелец создан.\n');
}
(async()=>{
  await ensureOwner();
  console.log('Панель запущена. Адреса для входа:\n  на этом ПК:   http://127.0.0.1:'+PORT);
  Object.values(os.networkInterfaces()).flat().filter(i=>i&&i.family==='IPv4'&&!i.internal).forEach(i=>console.log('  в вашей сети: http://'+i.address+':'+PORT));
  if(!process.env.NO_TUNNEL)ensureCf().then(tunnel);
  if(configured())connect();
})();
