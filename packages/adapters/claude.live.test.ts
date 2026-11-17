import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ClaudeAdapter} from './claude/src/index.ts';
import {SessionManager} from '../sessions/src/index.ts';
import {DrawingStore} from '../storage/src/index.ts';

test('opt-in Claude live start, MCP, resume and fork smoke',{
  skip:process.env.CLAWDRAW_LIVE_CLAUDE!=='1'||!process.env.ANTHROPIC_API_KEY,
  timeout:180_000,
},async()=>{
  const root=await mkdtemp(join(tmpdir(),'clawdraw-claude-live-')),store=new DrawingStore(root);await store.init();
  const adapter=new ClaudeAdapter();assert.equal((await adapter.detect()).available,true);
  let manager=new SessionManager(store,[adapter]);await manager.init();
  const wait=async(id:string)=>{const end=Date.now()+150_000;while(!['idle','failed','interrupted'].includes(manager.get(id).status)||!manager.timeline(id).some(e=>e.type==='turn_completed'||e.type==='session_error')){assert.ok(Date.now()<end,'Claude timed out');await new Promise(r=>setTimeout(r,100));}assert.equal(manager.get(id).status,'idle',JSON.stringify(manager.timeline(id).filter(e=>e.type==='session_error')));};
  try{
    const drawing=await store.create('Smoke drawing'),s=await manager.start({provider:'claude'});await manager.attach(s.id,drawing.record.id,{access:'read'});
    const unsubscribe=manager.subscribe(e=>{if(e.type==='approval_requested')void manager.approve(e.sessionId,e.approvalId!,e.tool==='mcp__clawdraw__list_drawings'||e.tool==='mcp__clawdraw__get_drawing');});
    await manager.send(s.id,'Use the Clawdraw MCP list_drawings tool and report the drawing title. Do not use any other tool.');await wait(s.id);unsubscribe();
    assert.ok(manager.get(s.id).providerSessionId);assert.ok(manager.timeline(s.id).some(e=>e.type==='message'));
    await manager.shutdown();manager=new SessionManager(store,[new ClaudeAdapter()]);await manager.init();await manager.connect(s.id);
    const fork=await manager.fork(s.id);assert.notEqual(fork.providerSessionId,manager.get(s.id).providerSessionId);
    await manager.send(fork.id,'Reply with one short sentence identifying the drawing from our previous conversation. Use no tools.');await wait(fork.id);
  }finally{await manager.shutdown();await rm(root,{recursive:true,force:true});}
});
