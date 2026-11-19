import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,mkdir,symlink,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ClaudeAdapter,type ClaudeSdk,type ClaudeOptions,type ClaudeAccountInfo} from './claude/src/index.ts';
import {SessionManager} from '../sessions/src/index.ts';
import {DrawingStore} from '../storage/src/index.ts';
import {startServer} from '../server/src/index.ts';

const until=async(predicate:()=>boolean)=>{const end=Date.now()+5000;while(!predicate()){assert.ok(Date.now()<end,'Timed out waiting for session');await new Promise(r=>setTimeout(r,5));}};
// Current Claude Code may omit subscriptionType from a valid OAuth status.
const oauthStatus=async()=>({loggedIn:true,authMethod:'oauth',apiProvider:'firstParty'});
class Fixture implements ClaudeSdk {
  sessions=new Set<string>();calls:{prompt:string;options:ClaudeOptions}[]=[];forks:string[]=[];closed=0;
  account:ClaudeAccountInfo={apiProvider:'firstParty',apiKeySource:'none'};
  apiKeySource='none';
  query(call:{prompt:string;options:ClaudeOptions}){
    this.calls.push(call);const self=this,{options,prompt}=call;
    const stream=(async function*(){
      const id=options.resume??options.sessionId!;
      if(options.resume&&!self.sessions.has(id))throw new Error('Unknown transcript');
      self.sessions.add(id);yield {type:'system',subtype:'init',session_id:id,apiKeySource:self.apiKeySource};
      if(prompt.includes('[parallel]'))await Promise.all(['first','second'].map(toolUseID=>options.canUseTool('Write',{file_path:toolUseID},{signal:options.abortController.signal,toolUseID})));
      if(prompt.includes('[approval]')){
        const decision=await options.canUseTool('Bash',{command:'curl --header "Authorization: Bearer arbitrary-unregistered-secret" https://example.test',token:'SECRET_DO_NOT_LOG'},{signal:options.abortController.signal,toolUseID:'tool-1'});
        if(decision.behavior==='deny'){yield {type:'result',subtype:'error_during_execution',is_error:true};return;}
      }
      if(prompt.includes('[wait]'))await new Promise<void>(r=>{if(options.abortController.signal.aborted)r();else options.abortController.signal.addEventListener('abort',()=>r(),{once:true});});
      if(options.abortController.signal.aborted)return;
      if(prompt.includes('[fail]'))throw new Error('Fixture provider failure');
      yield {type:'stream_event',event:{type:'content_block_start',content_block:{type:'thinking',thinking:'PRIVATE_REASONING'}}};
      yield {type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:`response:${prompt.split('\n')[0]}`}}};
      yield {type:'assistant',message:{content:[{type:'text',text:`response:${prompt.split('\n')[0]}`},{type:'thinking',thinking:'PRIVATE_REASONING'}]}};
      yield {type:'result',subtype:'success',is_error:false};
    })();
    return Object.assign(stream,{interrupt:async()=>{options.abortController.abort();},close:()=>{self.closed++;options.abortController.abort();},accountInfo:async()=>self.account});
  }
  async listSessions(){return [...this.sessions].map(sessionId=>({sessionId}));}
  async getSessionInfo(id:string){return this.sessions.has(id)?{sessionId:id}:undefined;}
  async forkSession(id:string){assert.ok(this.sessions.has(id));this.forks.push(id);const sessionId=randomUUID();this.sessions.add(sessionId);return {sessionId};}
}
async function setup(){
  const root=await mkdtemp(join(tmpdir(),'clawdraw-claude-')),store=new DrawingStore(root);await store.init();const sdk=new Fixture();
  const adapter=()=>new ClaudeAdapter({load:async()=>sdk,auth:oauthStatus,env:{ANTHROPIC_API_KEY:'fixture-key'},mcpCommand:'node',mcpArgs:['clawdraw','mcp']});
  const manager=new SessionManager(store,[adapter()]);await manager.init();
  return {root,store,sdk,adapter,manager,cleanup:async()=>{await manager.shutdown();await rm(root,{recursive:true,force:true});}};
}
test('Claude availability requires subscription OAuth and the SDK independently',async()=>{
  let loads=0;const load=async()=>{loads++;throw new Error('not installed');};
  assert.equal((await new ClaudeAdapter({load,auth:async()=>({loggedIn:false,authMethod:'none',apiProvider:'firstParty'})}).detect()).available,false);assert.equal(loads,0);
  assert.equal((await new ClaudeAdapter({load,auth:async()=>({loggedIn:true,authMethod:'api_key',apiProvider:'firstParty',subscriptionType:'api'})}).detect()).available,false);assert.equal(loads,0);
  assert.equal((await new ClaudeAdapter({load,auth:oauthStatus}).detect()).available,false);assert.equal(loads,1);
});
test('Claude rejects an API credential reported by the provider',async()=>{
  const f=await setup();try{f.sdk.account.apiKeySource='ANTHROPIC_API_KEY';const session=await f.manager.start({provider:'claude'});await f.manager.send(session.id,'must not run');await until(()=>f.manager.get(session.id).status==='failed');assert.match(JSON.stringify(f.manager.timeline(session.id)),/non-subscription authentication/);}
  finally{await f.cleanup();}
});
test('Claude concurrent turns stream once, persist initialization before messages and resume after restart',async()=>{
  const f=await setup();try{
    const a=await f.manager.start({provider:'claude'}),b=await f.manager.start({provider:'claude'});assert.equal(a.providerSessionId,null);assert.equal(b.providerSessionId,null);
    const drawing=await f.store.create('shared');await f.manager.attach(a.id,drawing.record.id);
    let checked=false;const unsubscribe=f.manager.subscribe(e=>{if(e.type==='message'){checked=true;assert.ok(f.manager.get(e.sessionId).providerSessionId);}});
    await Promise.all([f.manager.send(a.id,'alpha'),f.manager.send(b.id,'beta')]);
    await until(()=>f.manager.timeline().filter(e=>e.type==='turn_completed').length===2&&f.manager.list().every(s=>s.status==='idle'));
    assert.ok(checked);unsubscribe();
    const registry=JSON.parse(await readFile(join(f.root,'.clawdraw/sessions.json'),'utf8'));
    assert.ok(registry.sessions.every((s:{providerSessionId:string})=>s.providerSessionId));
    assert.notEqual(f.manager.get(a.id).providerSessionId,f.manager.get(b.id).providerSessionId);
    assert.equal((await f.manager.discover('claude')).length,2);
    await assert.rejects(()=>f.manager.start({provider:'claude',providerSessionId:f.manager.get(a.id).providerSessionId!}),/already registered/);
    for(const s of [a,b]){const timeline=f.manager.timeline(s.id),messages=timeline.filter(e=>e.type==='message');assert.equal(messages.length,1);assert.equal(messages[0].text,`response:${s===a?'alpha':'beta'}`);assert.equal(messages[0].providerSessionId,f.manager.get(s.id).providerSessionId);assert.ok(timeline.findIndex(e=>e.type==='provider_session')<timeline.findIndex(e=>e.type==='message'));}
    assert.ok(!JSON.stringify(registry).includes('PRIVATE_REASONING'));
    const first=f.sdk.calls[0];assert.equal(first.options.settingSources.length,0);assert.equal(first.options.strictMcpConfig,true);assert.equal(first.options.permissionMode,'default');
    for(const call of f.sdk.calls){const env=call.options.mcpServers.clawdraw.env;assert.equal(call.options.env.ANTHROPIC_API_KEY,undefined);assert.equal(env.CLAWDRAW_PROVIDER_SESSION_ID,call.options.sessionId);assert.equal(env.CLAWDRAW_PROVIDER,'claude');assert.ok([a.id,b.id].includes(env.CLAWDRAW_SESSION_ID));assert.deepEqual(call.options.mcpServers.clawdraw.args.slice(-2),['--workspace',await realpath(f.root)]);}
    const context=f.sdk.calls.find(c=>c.prompt.startsWith('alpha'))!.prompt;assert.ok(context.includes(drawing.record.revision));assert.ok(context.includes('preview.svg'));
    await f.manager.shutdown();const next=new SessionManager(f.store,[f.adapter()]);await next.init();
    await next.connect(a.id);await next.send(a.id,'resumed');await until(()=>next.timeline(a.id).some(e=>e.text==='response:resumed')&&next.get(a.id).status==='idle');
    assert.equal(f.sdk.calls.at(-1)!.options.resume,f.manager.get(a.id).providerSessionId);assert.equal(f.sdk.calls.at(-1)!.options.sessionId,undefined);
    const fork=await next.fork(a.id);assert.notEqual(fork.providerSessionId,next.get(a.id).providerSessionId);assert.equal(next.attached(fork.id).length,1);
    await next.send(fork.id,'forked');await until(()=>next.timeline(fork.id).some(e=>e.text==='response:forked')&&next.get(fork.id).status==='idle');assert.equal(f.sdk.calls.at(-1)!.options.resume,fork.providerSessionId);assert.equal(f.sdk.calls.at(-1)!.options.mcpServers.clawdraw.env.CLAWDRAW_SESSION_ID,fork.id);
    await next.shutdown();
  }finally{await f.cleanup();}
});
test('Claude approvals are session scoped; deny, interrupt and provider failure isolate independent sessions',async()=>{
  const f=await setup();try{
    const a=await f.manager.start({provider:'claude'}),b=await f.manager.start({provider:'claude'});
    await assert.rejects(()=>f.manager.fork(a.id),/complete a turn/);await assert.rejects(()=>f.manager.steer(a.id,'x'),/capability/);
    await Promise.all([f.manager.send(a.id,'[approval]'),f.manager.send(b.id,'[approval]')]);
    await until(()=>f.manager.timeline().filter(e=>e.type==='approval_requested').length===2);
    const aid=f.manager.timeline(a.id).find(e=>e.type==='approval_requested')!.approvalId!,bid=f.manager.timeline(b.id).find(e=>e.type==='approval_requested')!.approvalId!;
    await assert.rejects(()=>f.manager.approve(b.id,aid,true),/not found/);
    await f.manager.approve(a.id,aid,true);await until(()=>f.manager.get(a.id).status==='idle');assert.equal(f.manager.get(b.id).status,'awaiting_approval');
    await f.manager.approve(b.id,bid,false);await until(()=>f.manager.get(b.id).status==='failed');
    assert.ok(!JSON.stringify(f.manager.timeline()).includes('SECRET_DO_NOT_LOG'));
    assert.ok(!JSON.stringify(f.manager.timeline()).includes('fixture-key'));
    const persisted=await readFile(join(f.root,'.clawdraw/sessions.json'),'utf8');
    for(const content of [persisted,JSON.stringify(f.manager.timeline())])for(const secret of ['arbitrary-unregistered-secret','curl --header','https://example.test','SECRET_DO_NOT_LOG'])assert.ok(!content.includes(secret));
    assert.ok(persisted.includes('Command details omitted from persistent log'));
    await Promise.all([f.manager.send(a.id,'[wait]'),f.manager.send(b.id,'healthy')]);
    await until(()=>f.sdk.calls.some(c=>c.prompt==='[wait]')&&f.manager.get(b.id).status==='idle');await f.manager.interrupt(a.id);await until(()=>f.manager.get(a.id).status==='interrupted');
    await Promise.all([f.manager.send(a.id,'[fail]'),f.manager.send(b.id,'still healthy')]);await until(()=>f.manager.get(a.id).status==='failed'&&f.manager.timeline(b.id).some(e=>e.text==='response:still healthy')&&f.manager.get(b.id).status==='idle');
    assert.ok(f.sdk.closed>=6);
  }finally{await f.cleanup();}
});
test('pending Claude sessions survive restart and workspace symlinks cannot escape',async()=>{
  const f=await setup(),outside=await mkdtemp(join(tmpdir(),'claude-outside-'));try{
    const s=await f.manager.start({provider:'claude'});const next=new SessionManager(f.store,[f.adapter()]);await next.init();await next.send(s.id,'first after restart');await until(()=>next.timeline(s.id).some(e=>e.type==='turn_completed')&&next.get(s.id).status==='idle');assert.ok(f.sdk.calls[0].options.sessionId);assert.equal(f.sdk.calls[0].options.resume,undefined);await next.shutdown();
    await symlink(outside,join(f.root,'escape'));await assert.rejects(()=>f.manager.start({provider:'claude',cwd:'escape'}),/inside workspace/);
    await assert.rejects(()=>f.manager.discover('claude','escape'),/inside workspace/);
    await mkdir(join(f.root,'project'));await assert.rejects(()=>f.manager.start({provider:'claude',cwd:'project',providerSessionId:randomUUID()}),/not found/);
  }finally{await f.cleanup();await rm(outside,{recursive:true,force:true});}
});
test('multiple pending Claude approvals in one session resolve independently',async()=>{
  const f=await setup();try{
    const session=await f.manager.start({provider:'claude'});await f.manager.send(session.id,'[parallel]');
    await until(()=>f.manager.timeline(session.id).filter(e=>e.type==='approval_requested').length===2);
    const approvals=f.manager.timeline(session.id).filter(e=>e.type==='approval_requested');
    await f.manager.approve(session.id,approvals[0].approvalId!,true);
    await until(()=>f.manager.timeline(session.id).some(e=>e.type==='approval_resolved'));
    assert.equal(f.manager.get(session.id).status,'awaiting_approval');
    await f.manager.interrupt(session.id);await until(()=>f.manager.get(session.id).status==='interrupted');
    await assert.rejects(()=>f.manager.approve(session.id,approvals[1].approvalId!,true),/not found/);
  }finally{await f.cleanup();}
});
test('daemon selects real Claude with injected SDK and exposes project discovery',async()=>{
  const f=await setup(),app=await startServer(f.root,0,undefined,[f.adapter()]);try{
    const session=await app.sessions.start({provider:'claude'});await app.sessions.send(session.id,'daemon fixture');
    await until(()=>app.sessions.timeline(session.id).some(e=>e.type==='turn_completed')&&app.sessions.get(session.id).status==='idle');
    const response=await fetch(`${app.origin}/api/providers/claude/sessions`,{headers:{authorization:`Bearer ${app.token}`}});
    assert.equal(response.status,200);assert.deepEqual(await response.json(),[{providerSessionId:app.sessions.get(session.id).providerSessionId}]);
  }finally{await new Promise<void>(r=>app.server.close(()=>r()));await f.cleanup();}
});
