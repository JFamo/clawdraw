import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DrawingStore} from '../storage/src/index.ts';
import {SessionManager,FakeAdapter} from './src/index.ts';
import {McpServer} from '../mcp/src/index.ts';
import {startServer} from '../server/src/index.ts';
test('REST and MCP enforce managed attachment access while external callers remain usable',async()=>{
 const root=await mkdtemp(join(tmpdir(),'sessions-access-'));const app=await startServer(root,0,undefined,[new FakeAdapter('claude'),new FakeAdapter('codex')]);try{
 const d=await app.store.create('shared'),s=await app.sessions.start({provider:'claude'});
 const mutation={drawingId:d.record.id,baseRevision:d.record.revision,clientMutationId:'access-test',operations:[{type:'add_text',id:'text',x:0,y:0,text:'hello'}]};
 const rest=()=>fetch(`${app.origin}/api/drawings/${d.record.id}/operations`,{method:'POST',headers:{authorization:`Bearer ${app.token}`,'content-type':'application/json'},body:JSON.stringify({...mutation,sourceSessionId:s.id})});
 const mcp=new McpServer(app.store,{listAttached:async()=>[],selection:async()=>[],assertCanWrite:(id,drawing)=>app.sessions.assertCanWrite(id,drawing)},{source:'session',sourceSessionId:s.id});
 for(const access of [undefined,'read'] as const){if(access)await app.sessions.attach(s.id,d.record.id,{access});const r=await rest();assert.equal(r.status,403);assert.equal((await r.json()).conflict.code,'DRAWING_ACCESS_DENIED');assert.equal((await mcp.callTool('apply_operations',mutation)).isError,true);}
 await app.sessions.attach(s.id,d.record.id,{access:'write'});assert.equal((await rest()).status,200);app.sessions.assertCanWrite('external-anonymous',d.record.id);app.sessions.assertCanWrite(undefined,d.record.id);
 }finally{await new Promise<void>(r=>app.server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});
test('steering changes subsequent fake output and server close persists interruption',async()=>{
 const root=await mkdtemp(join(tmpdir(),'sessions-steer-'));const app=await startServer(root,0,undefined,[new FakeAdapter('claude'),new FakeAdapter('codex')]);try{
 const manager=new SessionManager(app.store,[new FakeAdapter('claude',40)]);const s=await manager.start({provider:'claude'});await manager.send(s.id,'original');
 const deadline=Date.now()+5000;while(!manager.timeline(s.id).some(e=>e.type==='message')){assert.ok(Date.now()<deadline);await new Promise(r=>setTimeout(r,5));}await manager.steer(s.id,'redirected');
 while(!manager.timeline(s.id).some(e=>e.type==='message'&&e.text?.includes('redirected'))){assert.ok(Date.now()<deadline);await new Promise(r=>setTimeout(r,5));}await manager.shutdown();
 // Reload after the isolated manager has completed before using the daemon registry.
 await app.sessions.init();const waiting=await app.sessions.start({provider:'codex'});await app.sessions.send(waiting.id,'[approve]');await new Promise<void>(r=>app.server.close(()=>r()));
 const data=JSON.parse(await readFile(join(root,'.clawdraw/sessions.json'),'utf8'));assert.equal(data.sessions.find((s:any)=>s.id===waiting.id).status,'interrupted');
 }finally{if(app.server.listening)await new Promise<void>(r=>app.server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});
