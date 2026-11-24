import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WebSocket} from 'ws';
import {startServer} from './src/index.ts';
import {McpServer} from '../mcp/src/index.ts';
import {FakeAdapter} from '../sessions/src/index.ts';
class OpenableCodex extends FakeAdapter {constructor(){super('codex');}override async start(){return {providerSessionId:'01a20b69-0000-7000-8000-000000000001'};}}
test('REST lifecycle, per-session websocket events and drawing MCP queries survive reconnect',async()=>{
  const root=await mkdtemp(join(tmpdir(),'clawdraw-session-http-')),opened:string[]=[];let app=await startServer(root,0,undefined,[new FakeAdapter('claude'),new OpenableCodex()],async url=>{opened.push(url);});
  const call=async(path:string,method='GET',body?:unknown)=>{const r=await fetch(`${app.origin}/api/${path}`,{method,headers:{authorization:`Bearer ${app.token}`,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});assert.ok(r.ok,await r.clone().text());return r.json();};
  const socket=new WebSocket(app.origin.replace('http:','ws:')+'/api/events',['clawdraw',app.token]);const events:any[]=[];socket.on('message',data=>events.push(JSON.parse(data.toString())));await new Promise<void>(r=>socket.once('open',r));
  try{
    const d=await call('drawings','POST',{title:'Shared'}),a=await call('sessions','POST',{provider:'claude'}),b=await call('sessions','POST',{provider:'codex',workspaceMode:'shared'});
    await call(`sessions/${b.id}/open-codex`,'POST',{});assert.deepEqual(opened,[`codex://threads/${b.providerSessionId}`]);
    await call(`sessions/${a.id}/drawings`,'POST',{drawingId:d.record.id,access:'write',role:'primary'});await call(`sessions/${b.id}/drawings`,'POST',{drawingId:d.record.id,access:'read',role:'reference'});
    await call(`drawings/${d.record.id}/selection`,'PUT',{elementIds:['selected']});
    const mcp=new McpServer(app.store,{listAttached:async id=>app.sessions.attached().filter(a=>!id||a.drawingId===id).map(a=>({...app.sessions.get(a.sessionId),attachment:a})),selection:async id=>call(`drawings/${id}/selection`)});
    assert.equal((await mcp.callTool('list_attached_sessions',{drawingId:d.record.id})).structuredContent?.result instanceof Array,true);
    assert.deepEqual((await mcp.callTool('get_selection',{drawingId:d.record.id})).structuredContent?.result,{drawingId:d.record.id,elementIds:['selected']});
    await Promise.all([call(`sessions/${a.id}/messages`,'POST',{text:'[approve]'}),call(`sessions/${b.id}/messages`,'POST',{text:'independent'})]);
    const deadline=Date.now()+5000;while(!events.some(e=>e.sessionId===b.id&&e.status==='idle')){assert.ok(Date.now()<deadline);await new Promise(r=>setTimeout(r,10));}
    assert.equal(app.sessions.get(a.id).status,'awaiting_approval');assert.ok(events.filter(e=>e.sessionId===b.id).every(e=>e.providerSessionId===b.providerSessionId));
    const approval=events.find(e=>e.sessionId===a.id&&e.type==='approval_requested');assert.ok(approval);await call(`sessions/${a.id}/approvals/${approval.approvalId}`,'POST',{approved:true});
    await app.sessions.shutdown();socket.close();await new Promise<void>(r=>app.server.close(()=>r()));app=await startServer(root,0,undefined,[new FakeAdapter('claude'),new FakeAdapter('codex')]);
    assert.equal((await call('sessions')).length,2);assert.equal((await call(`sessions/${a.id}/drawings`))[0].lastSentRevision,d.record.revision);await call(`sessions/${a.id}/connect`,'POST',{});
  }finally{socket.terminate();await app.sessions.shutdown();await new Promise<void>(r=>app.server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});
