import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
if(process.env.FIXTURE_PROCESS_LOG)appendFileSync(process.env.FIXTURE_PROCESS_LOG,`${process.pid}\n`);
if(process.env.FIXTURE_REJECT_API_ENV&&process.env.OPENAI_API_KEY)process.exit(81);
if(process.env.FIXTURE_HOLD_OPEN){setInterval(()=>{},1000);process.on('SIGTERM',()=>{if(process.env.FIXTURE_HOLD_OPEN==='normal')process.exit(0);});}
let initialized=false,ready=false,thread,turn,pending;
const send=m=>process.stdout.write(JSON.stringify(m)+'\n');
const notice=(method,params)=>send({method,params:{threadId:thread,...params}});
const complete=status=>notice('turn/completed',{turn:{id:turn,status}});
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.jsonrpc)process.exit(70);
 if(m.method==='initialize'){if(initialized)process.exit(71);initialized=true;if(process.env.FIXTURE_TIMEOUT)return;send({id:m.id,result:{userAgent:'fixture'}});return;}
 if(m.method==='initialized'){if(!initialized)process.exit(72);ready=true;return;}
 if(!ready)process.exit(73);
 if(!m.method){if(pending!==m.id)process.exit(74);pending=undefined;complete(m.result.decision==='accept'?'completed':'interrupted');return;}
 const p=m.params??{};let result={};
 if(process.env.FIXTURE_REQUIRE_INHERITED_TRUST&&(m.method==='thread/start'||m.method==='thread/resume')&&('approvalPolicy'in p||'sandbox'in p||'permissions'in p))process.exit(83);
 if(m.method==='thread/start'&&process.env.FIXTURE_REJECT_START){send({id:m.id,error:{code:-32000,message:'fixture start rejected'}});return;}
 if((m.method==='turn/start'||m.method==='turn/steer')&&p.input.some(item=>Object.keys(item).some(key=>!['type','text'].includes(key))))process.exit(80);
 if(m.method==='account/read')result={account:process.env.FIXTURE_NO_AUTH?null:{type:process.env.FIXTURE_API_AUTH?'apiKey':'chatgpt'}};
 if(m.method==='thread/start'||m.method==='thread/fork'){thread='thr_'+randomUUID();if(m.method==='thread/start'&&process.env.FIXTURE_REQUIRE_START_CONFIG){const config=p.config?.['mcp_servers.clawdraw'];if(config?.env?.CLAWDRAW_SESSION_ID!==process.env.FIXTURE_REQUIRE_START_CONFIG||config.env.CLAWDRAW_PROVIDER_SESSION_ID)process.exit(82);}result={thread:{id:thread}};}
 if(m.method==='thread/resume'){thread=p.threadId;if(process.env.CLAWDRAW_PROVIDER_SESSION_ID!==thread||p.config['mcp_servers.clawdraw'].env.CLAWDRAW_PROVIDER_SESSION_ID!==thread)process.exit(75);result={thread:{id:thread}};}
 if(m.method==='thread/list')result=p.cursor?{data:[{id:'stored-2'}],nextCursor:null}:{data:[{id:'stored-1'}],nextCursor:'page2'};
 if(m.method==='turn/start'){
  turn='turn_'+randomUUID();result={turn:{id:turn}};send({id:m.id,result});notice('turn/started',{turn:{id:turn}});
  const text=p.input[0].text;
  const context=text.match(/<clawdraw_context>(.*?)<\/clawdraw_context>/s);
  if(context)for(const drawing of JSON.parse(context[1]))if(!drawing.record?.revision||!drawing.summary||!drawing.preview)process.exit(79);
  if(text.includes('[crash]'))process.exit(76);
  if(text.includes('[malformed]')){process.stdout.write('{bad\n');return;}
  if(text.includes('[oversized]')){process.stdout.write('x'.repeat(1048577));return;}
  notice('item/reasoning/textDelta',{turnId:turn,delta:'HIDDEN SECRET'});
  notice('item/started',{turnId:turn,item:{type:'commandExecution',command:'SECRET COMMAND'}});
  for(const delta of [process.env.CLAWDRAW_SESSION_ID,': ','reply'])notice('item/agentMessage/delta',{turnId:turn,itemId:'message-1',delta});
  if(text.includes('[approve]')){pending=999;send({id:pending,method:text.includes('[file]')?'item/fileChange/requestApproval':'item/commandExecution/requestApproval',params:{threadId:thread,turnId:turn,command:'SECRET COMMAND'}});}
  else if(!text.includes('[hold]'))complete('completed');return;
 }
 if(m.method==='turn/steer'){if(p.expectedTurnId!==turn)process.exit(77);notice('item/agentMessage/delta',{turnId:turn,itemId:'message-2',delta:'steered'});complete('completed');}
 if(m.method==='turn/interrupt'){if(p.turnId!==turn)process.exit(78);complete('interrupted');}
 send({id:m.id,result});
});
