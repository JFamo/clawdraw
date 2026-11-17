import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DrawingStore} from '../storage/src/index.ts';
import {SessionManager,FakeAdapter} from '../sessions/src/index.ts';
async function setup(limit=4){
  const root=await mkdtemp(join(tmpdir(),'clawdraw-sessions-'));const store=new DrawingStore(root);await store.init();
  const manager=new SessionManager(store,[new FakeAdapter('claude',10),new FakeAdapter('codex',10)],{global:limit,perProvider:{claude:2,codex:2}});await manager.init();
  return {root,store,manager,cleanup:async()=>{await manager.shutdown();await rm(root,{recursive:true,force:true});}};
}
async function until(fn:()=>boolean){const deadline=Date.now()+5000;while(!fn()){if(Date.now()>deadline)throw new Error('Timed out');await new Promise(r=>setTimeout(r,5));}}
test('concurrent sessions preserve event attribution, attachments, failure and interruption isolation',async()=>{
  const f=await setup();try{
    const a=await f.manager.start({provider:'claude'}),b=await f.manager.start({provider:'codex',workspaceMode:'worktree'}),c=await f.manager.start({provider:'claude'});
    const drawing=await f.store.create('Shared');await f.manager.attach(a.id,drawing.record.id);await f.manager.attach(b.id,drawing.record.id,{access:'read',role:'reference'});
    await Promise.all([f.manager.send(a.id,'[approve]'),f.manager.send(b.id,'hello'),f.manager.send(c.id,'[fail]')]);await until(()=>f.manager.timeline(a.id).some(e=>e.type==='approval_requested'));await f.manager.interrupt(a.id);
    await until(()=>f.manager.get(b.id).status==='idle'&&f.manager.get(c.id).status==='failed'&&f.manager.get(a.id).status==='interrupted');
    assert.equal(f.manager.attached(b.id)[0].lastSentRevision,drawing.record.revision);for(const s of [a,b,c])assert.ok(f.manager.timeline(s.id).every(e=>e.sessionId===s.id&&e.providerSessionId===s.providerSessionId));assert.equal(f.manager.get(b.id).workspaceMode,'worktree');
  }finally{await f.cleanup();}
});
test('limits queue work, approvals are scoped, persistence reconnects and forks attachments',async()=>{
  const f=await setup(1);try{
    const a=await f.manager.start({provider:'claude'}),b=await f.manager.start({provider:'codex'});const d=await f.store.create('Private');await f.manager.attach(a.id,d.record.id,{role:'scratch'});
    await f.manager.send(a.id,'[approve]');await f.manager.send(b.id,'queued');await until(()=>f.manager.timeline(a.id).some(e=>e.type==='approval_requested'));
    assert.equal(f.manager.get(b.id).status,'idle');const approval=f.manager.timeline(a.id).find(e=>e.type==='approval_requested')!;await assert.rejects(()=>f.manager.approve(b.id,approval.approvalId!,true));await f.manager.approve(a.id,approval.approvalId!,true);
    await until(()=>f.manager.timeline(b.id).some(e=>e.type==='message')&&f.manager.get(b.id).status==='idle');await f.manager.shutdown();
    const fork=await f.manager.fork(a.id);assert.equal(f.manager.attached(fork.id)[0].drawingId,d.record.id);
    const next=new SessionManager(f.store);await next.init();assert.equal(next.list().length,3);assert.equal(next.attached(a.id)[0].lastSentRevision,d.record.revision);await next.connect(a.id);await next.send(a.id,'resumed');await until(()=>next.timeline(a.id).some(e=>e.type==='message'&&e.text?.includes('resumed'))&&next.get(a.id).status==='idle');await next.shutdown();
  }finally{await f.cleanup();}
});
