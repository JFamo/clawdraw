import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { DrawingStore } from '../storage/src/index.ts';
import { McpServer, runMcp, sourceFromEnvironment } from './src/index.ts';
import { mcpConfiguration } from './src/config.ts';
import { startServer } from '../server/src/index.ts';

async function fixture(t: {after(fn: () => Promise<void>):void}) {
  const root = await mkdtemp(join(tmpdir(),'clawdraw-mcp-')); t.after(() => rm(root,{recursive:true,force:true}));
  const store = new DrawingStore(root); await store.init(); return {root,store};
}
const result = (r: Awaited<ReturnType<McpServer['callTool']>>) => { assert.ok(!('isError' in r)); return JSON.parse(r.content[0]!.text); };
test('MCP tools share validated mutations, attribution, conflicts, resources and exports',async t => {
  const {root,store} = await fixture(t); const server = new McpServer(store,undefined,sourceFromEnvironment({CLAWDRAW_SESSION_ID:'agent-a',CLAWDRAW_PROVIDER:'codex',CLAWDRAW_PROVIDER_SESSION_ID:'thread-a'}));
  const d = result(await server.callTool('create_drawing',{title:'Architecture'})); const id = d.record.id;
  assert.equal(result(await server.callTool('list_drawings',{}))[0].id,id);
  const op = {type:'add_text',id:'label',text:'<script>alert(1)</script>',x:10,y:10};
  const updated = result(await server.callTool('apply_operations',{drawingId:id,baseRevision:d.record.revision,clientMutationId:'m1',operations:[op]}));
  assert.equal(result(await server.callTool('get_drawing',{drawingId:id,format:'semantic'})).scene.elements[0].text,op.text);
  assert.deepEqual(result(await server.callTool('get_drawing_changes',{drawingId:id,fromRevision:d.record.revision})).added,['label']);
  const conflict = await server.callTool('apply_operations',{drawingId:id,baseRevision:d.record.revision,clientMutationId:'m2',operations:[op]});
  assert.ok('isError' in conflict); assert.equal(JSON.parse(conflict.content[0]!.text).conflict.code,'revision_conflict');
  const canonical = await readFile(join(root,updated.record.canonicalPath),'utf8');
  const svg = result(await server.callTool('export_drawing',{drawingId:id,format:'svg'})); assert.match(svg.data,/&lt;script&gt;/); assert.doesNotMatch(svg.data,/<script>/);
  assert.equal((await server.readResource(`clawdraw://drawings/${id}/preview.svg`)).contents[0]!.mimeType,'image/svg+xml');
  assert.equal(JSON.parse((await server.readResource(`clawdraw://drawings/${id}/scene`)).contents[0]!.text).type,'excalidraw');
  assert.equal(JSON.parse((await server.readResource(`clawdraw://drawings/${id}/summary`)).contents[0]!.text).record.id,id);
  assert.deepEqual(JSON.parse((await server.readResource(`clawdraw://drawings/${id}/changes?from=${d.record.revision}`)).contents[0]!.text).added,['label']);
  assert.equal(await readFile(join(root,updated.record.canonicalPath),'utf8'),canonical);
  assert.equal(JSON.parse(result(await server.callTool('export_drawing',{drawingId:id,format:'excalidraw'})).data).elements[0].id,'label');
  assert.deepEqual(result(await server.callTool('list_attached_sessions',{drawingId:id})),[]);
  assert.deepEqual(result(await server.callTool('get_selection',{drawingId:id})).elementIds,[]);
  assert.equal(result(await server.callTool('wait_for_revision',{drawingId:id,afterRevision:updated.record.revision,timeoutMs:0})).changed,false);
  assert.equal(result(await server.callTool('wait_for_revision',{drawingId:id,afterRevision:d.record.revision,timeoutMs:0})).changed,true);
  for (const invalid of [{drawingId:id,baseRevision:updated.record.revision,clientMutationId:'bad',operations:[{type:'replace_scene',scene:d.scene}]},{drawingId:id,baseRevision:updated.record.revision,clientMutationId:'bad',operations:[{type:'delete_element',id:'missing'}],sourceSessionId:'spoof'}]) assert.ok('isError' in await server.callTool('apply_operations',invalid));
  const events = (await readFile(join(root,'.clawdraw/events/drawings.jsonl'),'utf8')).trim().split('\n').map(s => JSON.parse(s));
  assert.equal(events.length,2); for (const event of events) {assert.equal(event.sourceSessionId,'agent-a');assert.equal(event.providerSessionId,'thread-a');}
});
test('newline stdio framing handles fragments, notifications, dispatch and errors',async t => {
  const {store} = await fixture(t); const input = new PassThrough(), output = new PassThrough(); let data = ''; output.on('data',chunk => data += chunk);
  const running = runMcp(store,input,output);
  input.write('{"jsonrpc":"2.0","id":1,"method":"init');
  input.write('ialize","params":{"protocolVersion":"2024-11-05"}}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  input.end('{bad}\n{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n{"jsonrpc":"2.0","id":3,"method":"resources/templates/list"}\n{"jsonrpc":"2.0","id":4,"method":"missing"}\n'); await running;
  const replies = data.trim().split('\n').map(line => JSON.parse(line)); assert.equal(replies.length,5);
  assert.equal(replies.find(r => r.id === 1).result.serverInfo.name,'clawdraw');
  assert.equal(replies.find(r => r.id === 2).result.tools.length,9);
  assert.equal(replies.find(r => r.id === 2).result.tools.find((t: {name:string}) => t.name === 'apply_operations').inputSchema.properties.operations.items.oneOf.length,8);
  assert.equal(replies.find(r => r.id === 2).result.tools.find((t: {name:string}) => t.name === 'list_drawings').annotations.readOnlyHint,true);
  assert.equal(replies.find(r => r.id === 2).result.tools.find((t: {name:string}) => t.name === 'apply_operations').annotations.destructiveHint,true);
  assert.equal(replies.find(r => r.id === 3).result.resourceTemplates.length,4);
  assert.equal(replies.find(r => r.id === 4).error.code,-32601); assert.ok(replies.some(r => r.error?.code === -32700));
});
test('CLI MCP subprocess uses daemon and outputs only protocol JSON',async t => {
  const {root} = await fixture(t);
  const child = spawn(process.execPath,['--import','tsx','apps/cli/src/index.ts','mcp','--workspace',root],{cwd:process.cwd(),env:{...process.env,CLAWDRAW_SESSION_ID:'external-test'}});
  let output = '', stderr = ''; child.stdout.on('data',c => output += c); child.stderr.on('data',c => stderr += c);
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:0,method:'ping'})+'\n');
  await new Promise<void>(resolve => child.stdout.once('data',() => resolve())); output = '';
  const daemon = await startServer(root); t.after(() => new Promise<void>(resolve => daemon.server.close(() => resolve())));
  let events = 0; const off = daemon.store.subscribe(() => events++); t.after(off);
  child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'create_drawing',arguments:{title:'From MCP'}}})+'\n');
  const exit = await new Promise(resolve => child.on('exit',resolve)); assert.equal(exit,0,stderr); const response = JSON.parse(output); assert.equal(response.result.structuredContent.result.record.title,'From MCP'); assert.equal(events,1);
  assert.equal(JSON.parse((await readFile(join(root,'.clawdraw/events/drawings.jsonl'),'utf8')).trim()).sourceSessionId,'external-test');
});
test('configuration contains only explicit launch arguments; anonymous sources are stable',() => {
  const args = ['--import','/repo/node_modules/tsx/dist/loader.mjs','/repo/apps/cli/src/index.ts','mcp','--workspace','/workspace'];
  assert.deepEqual(JSON.parse(mcpConfiguration('claude','/node',args)).mcpServers.clawdraw.args,args);
  assert.match(mcpConfiguration('codex','/node',args),/^\[mcp_servers.clawdraw\]/);
  assert.equal(sourceFromEnvironment({}).sourceSessionId,'external-anonymous');
  assert.deepEqual(sourceFromEnvironment({CODEX_THREAD_ID:'thread-from-codex'}),{source:'session',sourceSessionId:'external-anonymous',provider:'codex',providerSessionId:'thread-from-codex'});
});
