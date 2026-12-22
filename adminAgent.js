// Rule-based ElytrumMC moderator. No LLMs or third-party dependencies.
'use strict';
const fs=require('fs'),path=require('path'),https=require('https');

function loadDotEnv(file){
  try{for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){const m=/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);if(!m||Object.prototype.hasOwnProperty.call(process.env,m[1]))continue;let v=m[2];if((v[0]==='"'&&v.at(-1)==='"')||(v[0]==="'"&&v.at(-1)==="'"))v=v.slice(1,-1);process.env[m[1]]=v}}catch(e){}
}
const clone=x=>JSON.parse(JSON.stringify(x));
const DEFAULT_CONFIG={enabled:false,admins:[],logPath:'logs/latest.log',maxMessages:5,windowSeconds:3,autoReplies:true,autoSanctions:true,anomalyActions:false,telegramChatId:'',reportOnline:true};
const CHAT=/^(?:\[[^\]]+\]\s*){0,2}(?:<([A-Za-z0-9_]{2,16})>|([A-Za-z0-9_]{2,16})\s*:\s*)(.*)$/;
const PLAYER=/^[A-Za-z0-9_]{2,16}$/;
const SAFE_COMMAND=/^[^\r\n\0]{1,300}$/;
const MAX_LOG=1000,MAX_ANOMALIES=500;
const ANOMALY_PATTERNS=[
  {key:'dupe',code:'2.3',reason:'В логе обнаружен сигнал о возможном дюпе',re:/\b(?:dupe|duping|duplication)\b|дюп(?:ать|нул(?:и)?|ает|ер)?/i},
  {key:'xray',code:'2.8',reason:'В логе обнаружен сигнал о возможном X-Ray',re:/\b(?:x[ -]?ray|xray|ore.?finder)\b|икс.?рей/i},
  {key:'lag-machine',code:'2.7',reason:'В логе обнаружен сигнал о лаг-машине или перегрузке',re:/\b(?:lag machine|lag.?machine|chunk.?ban|server overload)\b|лаг.?машин|перегрузк.{0,12}серв/i},
  {key:'spawnkill',code:'2.9',reason:'В логе обнаружен сигнал о возможном спавнкилле',re:/\bspawn.?kill\b|спавнкилл|убийств.{0,18}спавн/i}
];
function safeRegex(s,caseSensitive=false){
  s=String(s||'');if(!s||s.length>160||/\\[1-9]|\(\?<[=!]|\(\?=/.test(s)||/\([^)]*[+*][^)]*\)[+*{]/.test(s)||/\([^)]*\|[^)]*\)[+*{]/.test(s))return null;
  try{return new RegExp(s,caseSensitive?'':'i')}catch(e){return null}
}
function patternMatches(pattern,text){
  const p=typeof pattern==='string'?{kind:'keyword',value:pattern}:pattern;
  if(!p||typeof p!=='object'||typeof p.value!=='string'||p.value.length>200)return false;
  if(p.kind==='regex'){const r=safeRegex(p.value,p.caseSensitive===true);return !!r&&r.test(text)}
  return text.toLocaleLowerCase().includes(p.value.toLocaleLowerCase());
}
function cleanActionMap(map){const clean={};if(!map||typeof map!=='object'||Array.isArray(map))return clean;for(const [kind,a]of Object.entries(map)){if(!ANOMALY_PATTERNS.some(x=>x.key===kind)||!a||!['kick','ban'].includes(a.type))continue;const time=String(a.time||'');if(a.type==='ban'&&time&&!/^(?:\d{1,4}(?:s|m|h|d|w|mo|y))+$/i.test(time))continue;clean[kind]={type:a.type,time,reason:String(a.reason||'Автоматическое действие по аномалии').replace(/[\r\n\0-\x1f\x7f]/g,' ').slice(0,100)}}return clean}
function validatePatterns(patterns){if(!Array.isArray(patterns))return false;for(const item of patterns){if(typeof item==='string'){if(!item.trim()||item.length>200)return false;continue}if(!item||typeof item!=='object'||typeof item.value!=='string'||!item.value.trim()||item.value.length>200||!['keyword','regex'].includes(item.kind||'keyword')||item.caseSensitive!==undefined&&typeof item.caseSensitive!=='boolean')return false;if(item.kind==='regex'&&!safeRegex(item.value))return false}return true}
function validateRules(next){if(!Array.isArray(next)||next.length>500)throw new Error('rules.json должен содержать массив до 500 правил');const seen=new Set();for(const r of next){if(!r||typeof r!=='object'||!/^\d+(?:\.\d+)?$/.test(String(r.code||''))||seen.has(String(r.code))||!['mute','ban','kick','warn'].includes(r.type)||typeof r.reason!=='string'||r.reason.length>240||typeof r.time!=='string'||!Array.isArray(r.patterns)||!Array.isArray(r.exceptions)||!validatePatterns(r.patterns)||!validatePatterns(r.exceptions))throw new Error('Некорректное правило '+String(r&&r.code||''));if(r.time&&!/^(?:\d{1,4}(?:mo|s|m|h|d|w|y))+$/i.test(r.time))throw new Error('Некорректный срок правила '+r.code);seen.add(String(r.code))}return next}
function validLogPath(base,raw){
  const s=String(raw||'logs/latest.log').replace(/\\/g,'/');
  if(s.length>180||s.startsWith('/')||s.split('/').some(x=>!x||x==='.'||x==='..')||path.basename(s)!=='latest.log')return null;
  const abs=path.resolve(base,s),prefix=path.resolve(base)+path.sep;
  return abs.startsWith(prefix)?abs:null;
}
function createAdminAgent(options={}){
  const dataDir=path.resolve(options.dataDir||path.join(process.cwd(),'data'));
  const baseDir=path.resolve(options.baseDir||path.dirname(dataDir));
  fs.mkdirSync(dataDir,{recursive:true});loadDotEnv(path.join(baseDir,'.env'));
  const file=n=>path.join(dataDir,n);
  const read=(n,d)=>{try{return JSON.parse(fs.readFileSync(file(n),'utf8'))}catch(e){return clone(d)}};
  const write=(n,v)=>{const tmp=file(n+'.tmp');fs.writeFileSync(tmp,JSON.stringify(v,null,1)+'\n',{mode:0o600});fs.renameSync(tmp,file(n))};
  let config={...DEFAULT_CONFIG,...read('admin_config.json',DEFAULT_CONFIG)};
  config.enabled=config.enabled===true;config.autoReplies=config.autoReplies!==false;config.autoSanctions=config.autoSanctions!==false;config.anomalyActions=config.anomalyActions===true;config.reportOnline=config.reportOnline!==false;
  if(!validLogPath(baseDir,config.logPath))config.logPath=DEFAULT_CONFIG.logPath;
  config.anomalyActionsMap=cleanActionMap(config.anomalyActionsMap);
  config.admins=Array.isArray(config.admins)?config.admins.filter(x=>typeof x==='string'&&PLAYER.test(x)).slice(0,100):[];
  config.maxMessages=Math.max(3,Math.min(20,+config.maxMessages||5));config.windowSeconds=Math.max(1,Math.min(10,+config.windowSeconds||3));
  let rules=read('rules.json',[]).filter(x=>x&&typeof x==='object');
  let replies=read('autoreplies.json',[]).filter(x=>x&&typeof x==='object');
  let events=read('events.json',[]).filter(x=>x&&typeof x==='object');
  let log=read('admin_log.json',[]).filter(x=>x&&typeof x==='object').slice(-MAX_LOG);
  let anomalies=read('admin_anomalies.json',[]).filter(x=>x&&typeof x==='object').slice(-MAX_ANOMALIES);
  let cursor=null,partial='',poller=null,statusTimer=null,everConnected=!!options.isConnected?.(),wasConnected=everConnected,serverDown=false,lastReport=Date.now(),logError='';
  const flood=new Map(),floodAt=new Map(),replyAt=new Map(),penaltyAt=new Map(),anomalyAt=new Map();
  let tailBusy=false;
  const now=()=>Date.now();
  function persist(){try{write('admin_config.json',config)}catch(e){logError='Не удалось сохранить настройки агента: '+e.message}}
  function entry(item){const row={id:cryptoId(),at:now(),...item};log.push(row);if(log.length>MAX_LOG)log=log.slice(-MAX_LOG);try{write('admin_log.json',log)}catch(e){logError='Не удалось записать журнал агента: '+e.message}return row}
  function cryptoId(){return now().toString(36)+'-'+Math.random().toString(36).slice(2,9)}
  function telegramToken(){return process.env.TELEGRAM_BOT_TOKEN||process.env.TG_BOT_TOKEN||''}
  function sendTelegram(text){
    const token=telegramToken(),chat=String(config.telegramChatId||process.env.TELEGRAM_CHAT_ID||'').trim();
    if(!token||!chat)return Promise.resolve(false);
    return new Promise(resolve=>{
      const payload=Buffer.from(JSON.stringify({chat_id:chat,text:String(text).slice(0,3900),disable_web_page_preview:true}));
      const req=https.request({hostname:'api.telegram.org',path:'/bot'+token+'/sendMessage',method:'POST',headers:{'Content-Type':'application/json','Content-Length':payload.length},timeout:6000},res=>{res.resume();resolve(res.statusCode>=200&&res.statusCode<300)});
      req.on('timeout',()=>req.destroy());req.on('error',()=>resolve(false));req.end(payload);
    });
  }
  function notify(text){sendTelegram(text).catch(()=>false)}
  function admin(name){const n=String(name||'').toLowerCase();return config.admins.some(x=>x.toLowerCase()===n)||(options.isAdminName&&options.isAdminName(name))}
  function getRule(code){return rules.filter(r=>String(r.code)===String(code)).sort((a,b)=>(+b.priority||0)-(+a.priority||0))[0]||null}
  function orderedRules(){return rules.slice().sort((a,b)=>(+b.priority||0)-(+a.priority||0))}
  function linePlayer(text){const clean=String(text).replace(/^\s*\[[^\]]+\]\s*:?\s*/,'').trim();const m=CHAT.exec(clean);if(m)return{player:m[1]||m[2],message:m[3]};return null}
  function handleRuleMatch(player,message,rule,pattern,source='chat'){
    const n=now(),key=player.toLowerCase()+'|'+rule.code;if((penaltyAt.get(key)||0)>n)return;
    const canAuto=config.autoSanctions&&pattern&&pattern.auto===true&&['mute','ban'].includes(rule.type)&&PLAYER.test(player);
    const reason=String(rule.reason||'Нарушение правила').replace(/[\r\n\0-\x1f\x7f]/g,' ').slice(0,120);
    if(!canAuto){penaltyAt.set(key,n+60000);entry({kind:'review',player,code:String(rule.code),reason:'Совпадение правила требует проверки: '+reason,source,action:'alert'});notify('[ALERT] '+player+' — '+rule.code+' — требуется проверка: '+reason);return}
    if(!options.runCmd||!(options.isConnected&&options.isConnected())){penaltyAt.set(key,n+60000);entry({kind:'alert',player,code:String(rule.code),reason:'Совпадение найдено, но RCON/консоль недоступна',source,action:'not-connected'});notify('[ALERT] '+player+' — '+rule.code+' — совпадение, сервер не подключён');return}
    const time=String(rule.time||'').trim();
    if(time&&!/^(?:\d{1,4}(?:s|m|h|d|w|mo|y))+$/i.test(time)){entry({kind:'alert',player,code:String(rule.code),reason:'Некорректный срок в rules.json; наказание пропущено',source,action:'invalid-rule'});notify('[ALERT] '+player+' — '+rule.code+' — неверный срок, наказание пропущено');return}
    const command=[rule.type,player,time,'п.'+rule.code+' - '+reason].filter(Boolean).join(' ');
    penaltyAt.set(key,n+600000);entry({kind:'moderation',player,code:String(rule.code),reason,source,action:rule.type+(time?' '+time:'')});notify('[MOD] '+player+' — '+rule.code+' — '+(time||'навсегда'));
    Promise.resolve(options.runCmd(command)).catch(e=>{entry({kind:'error',player,code:String(rule.code),reason:'RCON-команда не выполнена: '+String(e&&e.message||e).slice(0,180),source,action:'failed'});notify('[ALERT] '+player+' — '+rule.code+' — RCON-команда не выполнена')});
  }
  async function ingestChat(player,message,meta={}){
    if(!config.enabled||!PLAYER.test(String(player||'')))return{ignored:true};
    const nick=String(player),text=String(message||'').replace(/[\0\r\n]/g,' ').trim();if(!text||text.startsWith('/'))return{ignored:true};
    if(admin(nick))return{ignored:true,admin:true};
    if(!config.admins.length)return{ignored:true,reason:'Сначала укажите игровые ники администрации'};
    const t=now(),key=nick.toLowerCase(),windowMs=config.windowSeconds*1000,arr=(flood.get(key)||[]).filter(x=>t-x<=windowMs);arr.push(t);flood.set(key,arr);
    const floodDetected=arr.length>config.maxMessages,candidates=[];
    for(const rule of orderedRules()){
      const patterns=Array.isArray(rule.patterns)?rule.patterns:[];let matched=null;
      for(const p of patterns){if(!patternMatches(p,text))continue;const exceptions=Array.isArray(rule.exceptions)?rule.exceptions:[];if(exceptions.some(x=>patternMatches(x,text)))continue;matched=p;break}
      if(matched)candidates.push({rule,pattern:matched,source:meta.source||'chat',flood:false});
    }
    const floodRule=getRule('1.1'),floodCandidate=floodDetected&&floodRule&&(floodAt.get(key)||0)<=t;
    if(floodCandidate){floodAt.set(key,t+30000);for(let i=candidates.length-1;i>=0;i--)if(String(candidates[i].rule.code)==='1.1')candidates.splice(i,1);candidates.push({rule:floodRule,pattern:{auto:true},source:meta.source||'flood',flood:true})}
    candidates.sort((a,b)=>(+b.rule.priority||0)-(+a.rule.priority||0));
    if(candidates.length){const winner=candidates[0];handleRuleMatch(nick,text,winner.rule,winner.pattern,winner.source);if(floodDetected)entry({kind:'flood',player:nick,code:'1.1',reason:arr.length+' сообщений за '+config.windowSeconds+' сек.',source:meta.source||'chat',action:winner.flood?'threshold':'priority-match'});return{matched:true,code:String(winner.rule.code),flood:floodDetected,count:arr.length}}
    if(floodDetected)return{flood:true,cooldown:true,count:arr.length,code:'1.1'};
    const lower=text.toLocaleLowerCase();
    if(config.autoReplies){for(const item of replies){const triggers=Array.isArray(item.triggers)?item.triggers:[];const trigger=triggers.find(x=>typeof x==='string'&&x.trim()&&lower.includes(x.trim().toLocaleLowerCase()));if(!trigger)continue;
      const cooldown=Math.max(0,Math.min(86400,+item.cooldown||0)),replyKey=trigger.toLocaleLowerCase(),last=replyAt.get(replyKey)||0;if(t-last<cooldown*1000)continue;
      let response=String(item.response||'').replace(/[\r\n\0-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim().slice(0,240);response=response.replace(/\{player\}/gi,nick);if(!response)break;
      replyAt.set(replyKey,t);const command='msg '+nick+' '+response;entry({kind:'autoreply',player:nick,reason:'Триггер: '+trigger.slice(0,60),source:meta.source||'chat',action:'msg'});
      if(options.runCmd&&options.isConnected&&options.isConnected())Promise.resolve(options.runCmd(command)).catch(e=>entry({kind:'error',player:nick,reason:'Автоответ не отправлен: '+String(e&&e.message||e).slice(0,120),source:'autoreply',action:'failed'}));
      break;
    }}
    return{ok:true};
  }
  function recordAnomaly(kind,player,reason,line,allowAction=true){
    const key=kind+'|'+String(player||'').toLowerCase(),t=now();if((anomalyAt.get(key)||0)>t)return null;anomalyAt.set(key,t+60000);
    const item={id:cryptoId(),at:t,kind,player:PLAYER.test(String(player||''))?player:'',code:kind==='server-health'?'SYS':kind==='dupe'?'2.3':kind==='xray'?'2.8':kind==='lag-machine'?'2.7':'2.9',reason,source:'latest.log',excerpt:String(line||'').replace(/[\r\n\0]/g,' ').slice(0,180)};
    anomalies.push(item);if(anomalies.length>MAX_ANOMALIES)anomalies=anomalies.slice(-MAX_ANOMALIES);try{write('admin_anomalies.json',anomalies)}catch(e){logError='Не удалось сохранить аномалии: '+e.message}
    entry({kind:'anomaly',player:item.player,code:item.code,reason,source:item.source,action:'alert'});
    notify('[ALERT] '+(item.player||'сервер')+' — '+item.code+' — '+reason);
    const a=config.anomalyActionsMap&&config.anomalyActionsMap[kind],r=getRule(item.code);
    if(allowAction&&config.anomalyActions&&a&&r&&['kick','ban'].includes(a.type)&&PLAYER.test(item.player)&&options.isConnected&&options.isConnected()&&options.runCmd){const why=String(a.reason||reason).replace(/[\r\n\0-\x1f\x7f]/g,' ').slice(0,100);const duration=String(a.time||r.time||'').trim();const command=a.type==='kick'?'kick '+item.player+' '+why:['ban',item.player,duration,'п.'+r.code+' - '+why].filter(Boolean).join(' ');entry({kind:'anomaly-action',player:item.player,code:item.code,reason:why,source:'latest.log',action:a.type});Promise.resolve(options.runCmd(command)).catch(e=>entry({kind:'error',player:item.player,code:item.code,reason:'Действие по аномалии не выполнено: '+String(e&&e.message||e).slice(0,120),source:'latest.log',action:'failed'}))}
    return item;
  }
  function ingestLogLine(line){
    if(!config.enabled)return;
    const raw=String(line||'').replace(/[\0\r]/g,'').slice(0,1200);if(!raw)return;
    const chat=linePlayer(raw);
    const anomaly=ANOMALY_PATTERNS.filter(p=>p.re.test(raw)).sort((a,b)=>(+getRule(b.code)?.priority||0)-(+getRule(a.code)?.priority||0))[0];if(anomaly){const m=raw.match(/\b([A-Za-z0-9_]{2,16})\b(?=.{0,80}(?:dupe|dup|x.?ray|lag|spawn.?kill|дюп|спавн))/i),nick=chat?chat.player:(m&&PLAYER.test(m[1])?m[1]:'');recordAnomaly(anomaly.key,nick,anomaly.reason,raw,!chat)}
    if(chat)void ingestChat(chat.player,chat.message,{source:'latest.log'});
    if(/\[(?:Server thread\/)?(?:INFO|WARN|ERROR)\].*(?:stopped responding|timed out|crashed|watchdog)/i.test(raw))recordAnomaly('server-health','', 'Сервер сообщил о зависании или сбое',raw,false);
  }
  async function pollLog(){
    if(!config.enabled||options.isConsoleStream&&options.isConsoleStream()||tailBusy)return;tailBusy=true;
    try{
      const logPath=validLogPath(baseDir,config.logPath);if(!logPath){logError='Путь лога должен быть относительным и оканчиваться на logs/latest.log';return}
      const st=fs.statSync(logPath);if(!st.isFile())throw new Error('Не обычный файл');
      const identity=String(st.dev)+':'+String(st.ino);if(!cursor){cursor={identity,offset:st.size};partial='';return}if(cursor.identity!==identity||st.size<cursor.offset){cursor={identity,offset:0};partial=''}
      if(st.size===cursor.offset)return;
      const length=Math.min(st.size-cursor.offset,512*1024),buf=Buffer.alloc(length),fd=fs.openSync(logPath,'r');try{fs.readSync(fd,buf,0,length,cursor.offset)}finally{fs.closeSync(fd)}cursor.offset+=length;
      const text=partial+buf.toString('utf8'),lines=text.split(/\n/);partial=lines.pop()||'';for(const line of lines)ingestLogLine(line);
      logError='';
    }catch(e){if(e.code==='ENOENT')logError='Лог не найден: '+config.logPath;else logError='Ошибка чтения лога: '+String(e.message||e).slice(0,120)}finally{tailBusy=false}
  }
  function start(){if(poller)return;cursor=null;partial='';logError='';if(!(options.isConsoleStream&&options.isConsoleStream())){try{const lp=validLogPath(baseDir,config.logPath),st=lp&&fs.statSync(lp);if(st&&st.isFile())cursor={identity:String(st.dev)+':'+String(st.ino),offset:st.size}}catch(e){cursor={identity:null,offset:0}}}poller=setInterval(pollLog,750);statusTimer=setInterval(checkConnection,5000);pollLog()}
  function stop(){if(poller)clearInterval(poller);if(statusTimer)clearInterval(statusTimer);poller=statusTimer=null;}
  function checkConnection(){
    const connected=!!(options.isConnected&&options.isConnected()),hadConnection=everConnected;if(connected)everConnected=true;
    if(wasConnected&&!connected&&hadConnection){entry({kind:'server-down',reason:'Соединение RCON/консоли потеряно',source:'connection',action:'alert'});notify('[ALERT] сервер — соединение с консолью потеряно')}
    if(!wasConnected&&connected&&hadConnection){entry({kind:'server-up',reason:'Соединение с сервером восстановлено',source:'connection',action:'info'});notify('[INFO] соединение с Elytrum MC восстановлено')}
    wasConnected=connected;
    if(config.reportOnline&&connected&&now()-lastReport>=3600000){lastReport=now();const names=typeof options.getPlayers==='function'?options.getPlayers():[];const online=Array.isArray(names)?names.length:0;notify('[ONLINE] Elytrum MC — '+online+' игроков онлайн'+(online&&online<=40?': '+names.join(', '):''));entry({kind:'online-report',reason:online+' игроков онлайн',source:'timer',action:'telegram'})}
  }
  function serverStatus(state){if(!config.enabled)return;const down=!['running','starting'].includes(String(state||'').toLowerCase());if(down&&!serverDown){serverDown=true;recordAnomaly('server-health','','Состояние игрового сервера: '+String(state||'остановлен'),String(state||''))}else if(!down&&serverDown){serverDown=false;entry({kind:'server-up',reason:'Игровой сервер снова запущен',source:'connection',action:'info'});notify('[INFO] Elytrum MC — сервер снова запущен')}}
  function status(includeOwner=false){return{enabled:!!config.enabled,connected:!!(options.isConnected&&options.isConnected()),watching:!!(poller||options.isConsoleStream&&options.isConsoleStream()&&config.enabled),source:options.isConsoleStream&&options.isConsoleStream()?'консоль хостинга':String(config.logPath||'logs/latest.log'),logError,rules:rules.length,autoReplies:replies.length,events:events.map(x=>({id:String(x.id||''),name:String(x.name||'').slice(0,80),description:String(x.description||'').slice(0,140)})),config:{admins:config.admins,logPath:config.logPath,maxMessages:config.maxMessages,windowSeconds:config.windowSeconds,autoReplies:!!config.autoReplies,autoSanctions:!!config.autoSanctions,anomalyActions:!!config.anomalyActions,reportOnline:!!config.reportOnline,telegramChatId:config.telegramChatId||'',telegramConfigured:!!(telegramToken()&&(config.telegramChatId||process.env.TELEGRAM_CHAT_ID)),...(includeOwner?{anomalyActionsMap:config.anomalyActionsMap}:{})},recent:log.slice(-1)[0]||null}}
  function getLog(limit=100){const n=Math.max(1,Math.min(300,+limit||100));return log.slice(-n).reverse()}
  function getAnomalies(limit=100){const n=Math.max(1,Math.min(300,+limit||100));return anomalies.slice(-n).reverse()}
  function getRules(){return orderedRules().map(r=>({code:String(r.code||''),type:String(r.type||''),time:String(r.time||''),priority:+r.priority||0,reason:String(r.reason||''),patterns:Array.isArray(r.patterns)?r.patterns:[],exceptions:Array.isArray(r.exceptions)?r.exceptions:[]}))}
  function getReplies(){return replies.map(r=>({id:String(r.id||''),triggers:Array.isArray(r.triggers)?r.triggers:[],response:String(r.response||''),cooldown:+r.cooldown||0}))}
  function getEvents(){return events.map(e=>({id:String(e.id||''),name:String(e.name||''),description:String(e.description||''),commands:Array.isArray(e.commands)?e.commands:[],announcement:String(e.announcement||'')}))}
  function reloadRules(){const next=validateRules(read('rules.json',[]));rules=next;entry({kind:'rules-reload',reason:'Перечитано правил: '+rules.length,source:'panel',action:'reload'});return{count:rules.length}}
  function setEnabled(enabled,actor){config.enabled=!!enabled;persist();if(config.enabled)start();else stop();entry({kind:'toggle',actor:String(actor||''),reason:'Автоадмин '+(config.enabled?'включён':'выключен'),source:'panel',action:config.enabled?'on':'off'});return status()}
  function updateConfig(input={}){
    const next={...config};if(Array.isArray(input.admins)){if(input.admins.length>100||input.admins.some(x=>!PLAYER.test(String(x))))throw new Error('Список администраторов: до 100 корректных игровых ников');next.admins=[...new Set(input.admins.map(x=>String(x)))];}
    if(input.logPath!==undefined){if(!validLogPath(baseDir,input.logPath))throw new Error('Безопасный относительный путь должен оканчиваться на latest.log');next.logPath=String(input.logPath)}
    for(const key of ['autoReplies','autoSanctions','anomalyActions','reportOnline'])if(input[key]!==undefined)next[key]=!!input[key];
    if(input.maxMessages!==undefined)next.maxMessages=Math.max(3,Math.min(20,Math.round(+input.maxMessages||5)));
    if(input.windowSeconds!==undefined)next.windowSeconds=Math.max(1,Math.min(10,+input.windowSeconds||3));
    if(input.telegramChatId!==undefined){const chat=String(input.telegramChatId||'').trim();if(chat.length>100||chat&&!/^(?:-?\d{4,20}|@[A-Za-z0-9_]{5,32})$/.test(chat))throw new Error('Некорректный Telegram chat ID');next.telegramChatId=chat}
    if(input.anomalyActionsMap!==undefined){const map=input.anomalyActionsMap;if(!map||typeof map!=='object'||Array.isArray(map))throw new Error('Некорректные действия по аномалиям');for(const [kind,a]of Object.entries(map)){if(!ANOMALY_PATTERNS.some(x=>x.key===kind)||!a||!['kick','ban'].includes(a.type))throw new Error('Недопустимое действие по аномалии');const time=String(a.time||'');if(a.type==='ban'&&time&&!/^(?:\d{1,4}(?:s|m|h|d|w|mo|y))+$/i.test(time))throw new Error('Некорректный срок действия')}next.anomalyActionsMap=cleanActionMap(map)}
    const restart=!!poller;config=next;persist();if(restart){stop();start()}else if(config.enabled)start();entry({kind:'config',reason:'Настройки автоадмина обновлены',source:'panel',action:'save'});return status();
  }
  function runEvent(id,actor){
    const e=events.find(x=>String(x.id)===String(id));if(!e)throw new Error('Ивент не найден');const commands=Array.isArray(e.commands)?e.commands:[];const announcement=String(e.announcement||'').replace(/[\r\n\0-\x1f\x7f]/g,' ').trim().slice(0,220);
    if(commands.length>20||commands.some(c=>typeof c!=='string'||!SAFE_COMMAND.test(c.trim())||c.length>300))throw new Error('В ивенте некорректная команда');
    if(!options.isConnected||!options.isConnected())throw new Error('RCON/консоль не подключена');
    entry({kind:'event',actor:String(actor||''),reason:'Запуск ивента: '+String(e.name||e.id),source:'panel',action:'start'});
    let chain=Promise.resolve();for(const c of commands)chain=chain.then(()=>options.runCmd(c.trim()));
    if(announcement)chain=chain.then(()=>options.runCmd('say '+announcement));
    if(announcement)chain=chain.then(()=>sendTelegram('[EVENT] '+String(e.name||e.id)+' — '+announcement));
    return chain.then(()=>({ok:true,name:String(e.name||e.id)}));
  }
  const api={status,getLog,getAnomalies,getRules,getReplies,getEvents,reloadRules,setEnabled,updateConfig,runEvent,ingestLogLine,ingestChat,recordAnomaly,serverStatus,sendTelegram,start,stop};
  if(config.enabled)start();
  return api;
}
module.exports={createAdminAgent,ANOMALY_PATTERNS,patternMatches,validLogPath};
