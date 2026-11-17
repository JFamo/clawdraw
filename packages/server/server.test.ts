import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from './src/index.ts';
test('operations publish browser WebSocket events with attribution and expose semantic changes',async () => {
  const daemon = await startServer(await mkdtemp(join(tmpdir(),'clawdraw-events-')));
  try {
    const headers = {authorization:`Bearer ${daemon.token}`,'content-type':'application/json'};
    const drawing = await (await fetch(`${daemon.origin}/api/drawings`,{method:'POST',headers,body:JSON.stringify({title:'Live'})})).json();
    const socket = new WebSocket(`${daemon.origin.replace('http:','ws:')}/api/events`,['clawdraw',daemon.token]);
    await new Promise<void>((resolve,reject) => { socket.onopen = () => resolve(); socket.onerror = reject; });
    const received = new Promise<any>((resolve,reject) => { const timer = setTimeout(() => reject(new Error('No drawing event')),3000); socket.onmessage = e => { clearTimeout(timer); resolve(JSON.parse(String(e.data))); }; });
    const response = await fetch(`${daemon.origin}/api/drawings/${drawing.record.id}/operations`,{method:'POST',headers,body:JSON.stringify({baseRevision:drawing.record.revision,clientMutationId:'agent-edit',source:'session',sourceSessionId:'session-1',operations:[{type:'add_text',id:'label',x:20,y:20,text:'Live update'}]})});
    assert.equal(response.status,200); const accepted = await response.json(); const event = await received;
    assert.equal(event.type,'drawing.saved'); assert.equal(event.clientMutationId,'agent-edit'); assert.equal(event.sourceSessionId,'session-1'); assert.equal(event.revision,accepted.record.revision); assert.equal(event.parentRevision,drawing.record.revision); assert.deepEqual(event.changes.added,['label']); assert.ok(event.eventId); assert.ok(event.timestamp);
    const semantic = await (await fetch(`${daemon.origin}/api/drawings/${drawing.record.id}?format=semantic`,{headers})).json(); assert.equal(semantic.scene.elements[0].text,'Live update');
    const diff = await (await fetch(`${daemon.origin}/api/drawings/${drawing.record.id}/changes?from=${drawing.record.revision}`,{headers})).json(); assert.deepEqual(diff.added,['label']);
    const conflict = await fetch(`${daemon.origin}/api/drawings/${drawing.record.id}`,{method:'PUT',headers,body:JSON.stringify({baseRevision:drawing.record.revision,scene:drawing.scene})}); assert.equal(conflict.status,409); assert.equal((await conflict.json()).conflict.currentRevision,event.revision);
    socket.close();
  } finally { await new Promise<void>(resolve => daemon.server.close(() => resolve())); }
});
test('daemon authenticates API, rejects cross-origin writes and persists drawings',async () => { const daemon = await startServer(await mkdtemp(join(tmpdir(),'clawdraw-server-'))); try { const endpoint = `${daemon.origin}/api/drawings`; assert.equal((await fetch(endpoint)).status,403); const headers = {authorization:`Bearer ${daemon.token}`,'content-type':'application/json'}; assert.equal((await fetch(endpoint,{method:'POST',headers:{...headers,origin:'https://evil.test'},body:'{}'})).status,403); const response = await fetch(endpoint,{method:'POST',headers,body:JSON.stringify({title:'API drawing'})}); assert.equal(response.status,201); const drawing = await response.json(); assert.equal((await fetch(`${endpoint}/${drawing.record.id}`,{headers})).status,200); } finally { await new Promise<void>((resolve,reject) => daemon.server.close(e => e ? reject(e) : resolve())); } });
