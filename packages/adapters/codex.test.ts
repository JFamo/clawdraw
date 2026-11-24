import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { CodexAdapter } from './codex/src/index.ts';
import { SessionManager, FakeAdapter } from '../sessions/src/index.ts';
import { DrawingStore } from '../storage/src/index.ts';
import type { AdapterEvent, SessionConnection } from '../sessions/src/index.ts';
const cwd=process.cwd(),fixture=fileURLToPath(new URL('./fixtures/codex-app-server.mjs',import.meta.url));
const adapter=(env:NodeJS.ProcessEnv={})=>new CodexAdapter({command:process.execPath,args:[fixture],env:{...process.env,...env},timeoutMs:1000});
const context=(sessionId:string)=>({cwd,workspaceRoot:cwd,sessionId});
const request=(text:string)=>({text,drawings:[],signal:new AbortController().signal});
const collect=async(a:CodexAdapter,c:SessionConnection,text:string)=>{const out:AdapterEvent[]=[];for await(const e of a.send(c,request(text)))out.push(e);return out;};
const messageText=(events:AdapterEvent[])=>events.filter(event=>event.type==='message').map(event=>event.text).join('');
test('Codex handshake, OAuth and paginated discovery perform no inference',async()=>{const a=adapter();assert.equal((await a.detect()).available,true);assert.equal((await adapter({FIXTURE_NO_AUTH:'1'}).detect()).available,false);assert.equal((await adapter({FIXTURE_API_AUTH:'1'}).detect()).available,false);assert.equal((await adapter({FIXTURE_REJECT_API_ENV:'1',OPENAI_API_KEY:'must-be-stripped'}).detect()).available,true);await assert.rejects(adapter({FIXTURE_API_AUTH:'1'}).start(context('api-rejected')),/ChatGPT OAuth/);assert.deepEqual(await a.listExistingSessions({cwd}),[{providerSessionId:'stored-1'},{providerSessionId:'stored-2'}]);assert.equal((await adapter({FIXTURE_TIMEOUT:'1'}).detect()).available,false);});
test('new Codex threads retain their creating RPC, inherit trust, and report rejected methods',async()=>{
 const root=await mkdtemp(join(tmpdir(),'clawdraw-codex-start-')),log=join(root,'processes'),a=adapter({FIXTURE_PROCESS_LOG:log,FIXTURE_REQUIRE_START_CONFIG:'lifecycle',FIXTURE_REQUIRE_INHERITED_TRUST:'1'});
 try{const c=await a.start(context('lifecycle'));let providerId:string;try{assert.equal((await readFile(log,'utf8')).trim().split('\n').length,1);await collect(a,c,'persist');providerId=c.providerSessionId!;}finally{await a.close(c);}const resumed=await a.connect(providerId!,context('lifecycle'));await a.close(resumed);await assert.rejects(adapter({FIXTURE_REJECT_START:'1'}).start(context('rejected')),/Codex thread\/start rejected: fixture start rejected/);}
 finally{await rm(root,{recursive:true,force:true});}
});
test('Codex availability coalesces parallel probes and caches success and failure until TTL',async()=>{
 const root=await mkdtemp(join(tmpdir(),'clawdraw-probes-'));
 try{for(const unavailable of [false,true]){const log=join(root,unavailable?'failure':'success'),a=new CodexAdapter({command:process.execPath,args:[fixture],env:{...process.env,FIXTURE_PROCESS_LOG:log,...(unavailable?{FIXTURE_NO_AUTH:'1'}:{})},availabilityTtlMs:100});
 const results=await Promise.all(Array.from({length:12},()=>a.detect()));assert.ok(results.every(r=>r.available===!unavailable));
 await a.detect();await a.detect();assert.equal((await readFile(log,'utf8')).trim().split('\n').length,1);
 await new Promise(r=>setTimeout(r,110));await Promise.all([a.detect(),a.detect()]);assert.equal((await readFile(log,'utf8')).trim().split('\n').length,2);
 }}finally{await rm(root,{recursive:true,force:true});}
});
test('Codex termination reaps children that exit after SIGTERM or require SIGKILL, including protocol failures',async()=>{
 const root=await mkdtemp(join(tmpdir(),'clawdraw-termination-'));
 try{for(const mode of ['normal','ignore']){for(const failure of [false,true]){const log=join(root,`${mode}-${failure}`),a=adapter({FIXTURE_PROCESS_LOG:log,FIXTURE_HOLD_OPEN:mode}),c=await a.start(context('termination'));
 const child=(c as SessionConnection&{rpc:{child:ChildProcess}}).rpc.child,kill=child.kill.bind(child),signals:(NodeJS.Signals|number|undefined)[]=[];
 child.kill=signal=>{signals.push(signal);return kill(signal);};
 if(failure){await assert.rejects(collect(a,c,'[malformed]'));await new Promise(r=>setTimeout(r,600));for(const pid of (await readFile(log,'utf8')).trim().split('\n').map(Number))assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});}
 await Promise.all([a.close(c),a.close(c)]);
 if(mode==='normal')await new Promise(r=>setTimeout(r,300));
 assert.deepEqual(signals,mode==='normal'?['SIGTERM']:['SIGTERM','SIGKILL']);
 for(const pid of (await readFile(log,'utf8')).trim().split('\n').map(Number))assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
 }}}finally{await rm(root,{recursive:true,force:true});}
});
test('isolated Codex sessions stream safe events, resume and fork',async()=>{const a=adapter(),one=await a.start(context('one')),two=await a.start(context('two'));try{const [x,y]=await Promise.all([collect(a,one,'hello'),collect(a,two,'hello')]);assert.equal(messageText(x),'one: reply');assert.doesNotMatch(JSON.stringify(x),/two: reply|HIDDEN|SECRET/);assert.equal(messageText(y),'two: reply');const fork=await a.fork(one,context('fork'));try{assert.notEqual(fork.providerSessionId,one.providerSessionId);assert.equal(messageText(await collect(a,fork,'hello')),'fork: reply');}finally{await a.close(fork);}const providerId=one.providerSessionId!;await a.close(one);const resumed=await adapter().connect(providerId,context('one'));try{assert.equal(resumed.providerSessionId,providerId);await collect(a,resumed,'resumed');}finally{await a.close(resumed);}}finally{await a.close(one);await a.close(two);}});
test('Codex scopes command/file approvals, steering and interruption',async()=>{const a=adapter(),one=await a.start(context('one')),two=await a.start(context('two'));try{for(const kind of ['','[file]']){for await(const event of a.send(one,request('[approve]'+kind))){if(event.type==='approval_requested'){await assert.rejects(a.respondToApproval(two,{approvalId:event.approvalId!,approved:true}));await a.respondToApproval(one,{approvalId:event.approvalId!,approved:true});}}}let steered=false;for await(const event of a.send(one,request('[hold]'))){if(event.type==='message'&&!steered){steered=true;await a.steer(one,'new direction');}}assert.equal(steered,true);for await(const event of a.send(two,request('[hold]'))){if(event.type==='message')await a.interrupt(two);}}finally{await a.close(one);await a.close(two);}});
test('Codex malformed streams, oversized lines and crashes isolate siblings',async()=>{const a=adapter(),sibling=await a.start(context('sibling'));try{for(const trigger of ['[malformed]','[oversized]','[crash]']){const broken=await a.start(context('broken'));try{await assert.rejects(collect(a,broken,trigger));assert.equal(messageText(await collect(a,sibling,'still alive')),'sibling: reply');}finally{await a.close(broken);}}}finally{await a.close(sibling);}});
test('manager persists Codex mappings, revision context and mixed-provider sessions across restart',async()=>{
 const root=await mkdtemp(join(tmpdir(),'clawdraw-codex-')),store=new DrawingStore(root);await store.init();
 const a=adapter();let closes=0;const originalClose=a.close.bind(a);a.close=async c=>{closes++;await originalClose(c);};
 const manager=new SessionManager(store,[a,new FakeAdapter('claude',1)]);await manager.init();
 const until=async(fn:()=>boolean)=>{const end=Date.now()+3000;while(!fn()){if(Date.now()>end)throw new Error('Timed out');await new Promise(r=>setTimeout(r,5));}};
 try{const one=await manager.start({provider:'codex'}),two=await manager.start({provider:'codex'}),claude=await manager.start({provider:'claude'}),drawing=await store.create('Shared');
 await manager.attach(one.id,drawing.record.id);await manager.attach(two.id,drawing.record.id,{access:'read'});
 await Promise.all([manager.send(one.id,'hello'),manager.send(two.id,'hello'),manager.send(claude.id,'hello')]);
 await until(()=>[one,two,claude].every(s=>manager.timeline(s.id).some(e=>e.type==='message')&&manager.get(s.id).status==='idle'));
 assert.equal(manager.timeline(one.id).filter(e=>e.type==='message').length,1);assert.equal(manager.timeline(one.id).find(e=>e.type==='message')?.text,one.id+': reply');
 assert.equal(manager.attached(one.id)[0].lastSentRevision,drawing.record.revision);
 await manager.shutdown();assert.equal(closes,2);await manager.shutdown();assert.equal(closes,2);
 const next=new SessionManager(store,[adapter(),new FakeAdapter('claude')]);await next.init();try{assert.equal(next.get(one.id).providerSessionId,one.providerSessionId);await next.connect(one.id);await next.send(one.id,'resumed');await until(()=>next.timeline(one.id).some(e=>e.type==='message'&&e.text===one.id+': reply')&&next.get(one.id).status==='idle');assert.equal(next.attached(one.id)[0].drawingId,drawing.record.id);}finally{await next.shutdown();}
 }finally{await manager.shutdown();await rm(root,{recursive:true,force:true});}
});
