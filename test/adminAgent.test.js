'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createAdminAgent,validLogPath,patternMatches}=require('../adminAgent');

function fixture(t,extra={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'elytrum-agent-')),data=path.join(root,'data');fs.mkdirSync(data);
  fs.writeFileSync(path.join(data,'admin_config.json'),JSON.stringify({enabled:false,admins:['ModHelper'],maxMessages:5,windowSeconds:3,autoReplies:true,autoSanctions:true,anomalyActions:false,telegramChatId:'',reportOnline:false}));
  fs.writeFileSync(path.join(data,'rules.json'),JSON.stringify([
    {code:'1.1',type:'mute',time:'1h',priority:25,reason:'Спам / флуд',patterns:[],exceptions:[]},
    {code:'2.3',type:'ban',time:'1d',priority:42,reason:'Дюп',patterns:[{kind:'keyword',value:'dupe',auto:false}],exceptions:[]},
    {code:'2.8',type:'ban',time:'30d',priority:48,reason:'X-Ray',patterns:[{kind:'keyword',value:'dupe',auto:false}],exceptions:[]}
  ]));
  fs.writeFileSync(path.join(data,'autoreplies.json'),JSON.stringify([{id:'help',triggers:['как подключиться'],response:'Инструкция для Elytrum',cooldown:30}]));
  fs.writeFileSync(path.join(data,'events.json'),JSON.stringify([{id:'hello',name:'Сбор',commands:['say test'],announcement:'Старт!'}]));
  const commands=[];const agent=createAdminAgent({dataDir:data,baseDir:root,runCmd:async c=>commands.push(c),isConnected:()=>true,getPlayers:()=>['Alex'],...extra});
  t.after(()=>{agent.stop();fs.rmSync(root,{recursive:true,force:true})});
  return{agent,commands,data,root};
}

test('regex rules default case-insensitive but allow explicit case sensitivity',()=>{
  assert.equal(patternMatches({kind:'regex',value:'HELLO'},'hello'),true);
  assert.equal(patternMatches({kind:'regex',value:'[A-Z]{4}',caseSensitive:true},'LOUD'),true);
  assert.equal(patternMatches({kind:'regex',value:'[A-Z]{4}',caseSensitive:true},'loud'),false);
});

test('six messages in a three-second window cause exactly one code 1.1 mute',async t=>{
  const{agent,commands}=fixture(t);agent.setEnabled(true,'owner');
  for(let i=0;i<6;i++)await agent.ingestChat('Alex','hello '+i);
  assert.equal(commands.length,1);assert.match(commands[0],/^mute Alex 1h .*1\.1/);
  assert.equal(agent.getLog().filter(x=>x.kind==='flood').length,1);
});

test('autoreplies are case-insensitive, respect commands/admins, and use private messages',async t=>{
  const{agent,commands}=fixture(t);agent.setEnabled(true,'owner');
  await agent.ingestChat('Alex','КАК ПОДКЛЮЧИТЬСЯ?');
  await agent.ingestChat('Alex','/как подключиться');
  await agent.ingestChat('ModHelper','как подключиться');
  assert.deepEqual(commands,['msg Alex Инструкция для Elytrum']);
});

test('chat actions remain disabled until a game-admin allowlist is configured',async t=>{
  const{agent,commands}=fixture(t);agent.updateConfig({admins:[]});agent.setEnabled(true,'owner');
  for(let i=0;i<8;i++)await agent.ingestChat('Alex','message '+i);
  assert.deepEqual(commands,[]);assert.equal(agent.getLog().filter(x=>x.player==='Alex').length,0);
});

test('log parser recognizes a real timestamped chat line for an autoreply',t=>{
  const{agent,commands}=fixture(t);agent.setEnabled(true,'owner');
  agent.ingestLogLine('[12:00:00 INFO]: <Alex> как подключиться?');
  assert.deepEqual(commands,['msg Alex Инструкция для Elytrum']);
});

test('local latest.log is tailed from the end and new lines are processed',async t=>{
  const{agent,commands,root}=fixture(t);const logs=path.join(root,'logs');fs.mkdirSync(logs);fs.writeFileSync(path.join(logs,'latest.log'),'[11:59:59 INFO]: <Alex> old startup line\n');
  agent.setEnabled(true,'owner');fs.appendFileSync(path.join(logs,'latest.log'),'[12:00:00 INFO]: <Alex> как подключиться?\n');
  await new Promise(resolve=>setTimeout(resolve,900));assert.deepEqual(commands,['msg Alex Инструкция для Elytrum']);
});

test('anomaly signals are logged and alerted without automatic punishment by default',t=>{
  const{agent,commands}=fixture(t);agent.setEnabled(true,'owner');
  agent.ingestLogLine('[12:00:00 INFO]: <Alex> found a dupe glitch');
  assert.equal(agent.getAnomalies()[0].code,'2.3');
  assert.equal(agent.getAnomalies()[0].player,'Alex');
  assert.deepEqual(commands,[]);
});

test('higher-priority matches win and are review-only unless explicitly marked auto',async t=>{
  const{agent,commands}=fixture(t);agent.setEnabled(true,'owner');
  await agent.ingestChat('Alex','dupe');
  const match=agent.getLog().find(x=>x.kind==='review');
  assert.equal(match.code,'2.8');assert.deepEqual(commands,[]);
});

test('anomaly actions are opt-in and only run from an explicit owner map',t=>{
  const{agent,commands}=fixture(t);agent.updateConfig({anomalyActions:true,anomalyActionsMap:{xray:{type:'kick',reason:'Review by owner'}}});agent.setEnabled(true,'owner');
  agent.recordAnomaly('xray','Alex','Possible X-Ray','plugin log: Alex detected xray');
  assert.deepEqual(commands,['kick Alex Review by owner']);
});

test('owner-triggered events run their configured commands and announcement',async t=>{
  const{agent,commands}=fixture(t);await agent.runEvent('hello','owner');
  assert.deepEqual(commands,['say test','say Старт!']);
});

test('rules reload validates pattern syntax before replacing the live rule set',t=>{
  const{agent,data}=fixture(t);assert.equal(agent.reloadRules().count,3);
  const rules=JSON.parse(fs.readFileSync(path.join(data,'rules.json'),'utf8'));rules[0].patterns=[{kind:'regex',value:'(a|aa)+'}];fs.writeFileSync(path.join(data,'rules.json'),JSON.stringify(rules));
  assert.throws(()=>agent.reloadRules(),/Некорректное правило/);
});

test('log paths cannot escape the project directory',t=>{
  const{root}=fixture(t);assert.equal(validLogPath(root,'../../users.json'),null);assert.equal(validLogPath(root,'logs/latest.log'),path.join(root,'logs/latest.log'));
});
