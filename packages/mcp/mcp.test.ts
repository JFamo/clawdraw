import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {spawn} from 'node:child_process';
import {DrawingStore} from '../storage/src/index.ts';
import {McpServer,runMcp,sourceFromEnvironment,tools} from './src/index.ts';
import {mcpConfiguration} from './src/config.ts';
import {startServer} from '../server/src/index.ts';

async function fixture(t:{after(fn:()=>Promise<void>):void}){const root=await mkdtemp(join(tmpdir(),'clawdraw-mcp-'));t.after(()=>rm(root,{recursive:true,force:true}));const store=new DrawingStore(root);await store.init();return{root,store};}
const result=(value:Awaited<ReturnType<McpServer['callTool']>>)=>{assert.ok(!('isError'in value),JSON.stringify(value));return value.structuredContent.result as any;};

test('four compact tools create, read and edit logical diagrams',async t=>{
  const{root,store}=await fixture(t),server=new McpServer(store,{selection:async()=>['selected-shape']},sourceFromEnvironment({CODEX_THREAD_ID:'thread-a'}));
  assert.deepEqual(tools.map(tool=>tool.name),['list_drawings','read_drawing','create_drawing','edit_drawing']);assert.ok(JSON.stringify(tools).length<7000);assert.doesNotMatch(JSON.stringify(tools),/add_shape|update_element|clientMutationId/);
  const created=result(await server.callTool('create_drawing',{title:'Architecture',layout:'horizontal',nodes:[{id:'web',label:'Web',color:'blue'},{id:'api',label:'API',shape:'ellipse',color:'green'}],edges:[{id:'request',from:'web',to:'api',label:'HTTP'}]}));
  assert.equal(created.nodes.length,2);assert.deepEqual(created.edges[0],{id:'request',from:'web',to:'api',label:'HTTP',type:'arrow'});assert.deepEqual(created.selection,['selected-shape']);assert.equal(result(await server.callTool('list_drawings',{}))[0].id,created.drawing.id);
  const raw=await store.get(created.drawing.id);assert.equal(raw.scene.elements.filter(element=>!element.isDeleted).length,6);assert.ok(raw.scene.elements.some(element=>(element.startBinding as any)?.elementId));
  const updated=result(await server.callTool('edit_drawing',{drawingId:created.drawing.id,revision:created.drawing.revision,nodes:[{id:'api',label:'Service',color:'purple'}],delete:['request']}));
  assert.equal(updated.nodes.find((node:any)=>node.id==='api').label,'Service');assert.equal(updated.edges.length,0);assert.notEqual(updated.drawing.revision,created.drawing.revision);
  const stale=await server.callTool('edit_drawing',{drawingId:created.drawing.id,revision:created.drawing.revision,nodes:[{id:'api',label:'Stale'}]});assert.ok('isError'in stale);assert.equal(JSON.parse(stale.content[0]!.text).conflict.code,'revision_conflict');
  assert.equal((await server.readResource(`clawdraw://drawings/${created.drawing.id}/preview.svg`)).contents[0]!.mimeType,'image/svg+xml');assert.equal(JSON.parse((await server.readResource(`clawdraw://drawings/${created.drawing.id}/summary`)).contents[0]!.text).nodes.length,2);
  const events=(await readFile(join(root,'.clawdraw/events/drawings.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));assert.equal(events.length,2);assert.ok(events.every(event=>event.provider==='codex'&&event.providerSessionId==='thread-a'));
});

test('newline stdio framing exposes only compact tools and resources',async t=>{
  const{store}=await fixture(t),input=new PassThrough(),output=new PassThrough();let data='';output.on('data',chunk=>data+=chunk);const running=runMcp(store,input,output);input.write('{"jsonrpc":"2.0","id":1,"method":"init');input.write('ialize","params":{"protocolVersion":"2024-11-05"}}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n');input.end('{bad}\n{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n{"jsonrpc":"2.0","id":3,"method":"resources/templates/list"}\n{"jsonrpc":"2.0","id":4,"method":"missing"}\n');await running;
  const replies=data.trim().split('\n').map(line=>JSON.parse(line));assert.equal(replies.length,5);assert.equal(replies.find(reply=>reply.id===1).result.serverInfo.version,'1.0.0');assert.equal(replies.find(reply=>reply.id===2).result.tools.length,4);assert.equal(replies.find(reply=>reply.id===3).result.resourceTemplates.length,3);assert.equal(replies.find(reply=>reply.id===4).error.code,-32601);assert.ok(replies.some(reply=>reply.error?.code===-32700));
});

test('CLI MCP subprocess follows a live daemon and writes protocol JSON only',async t=>{
  const{root}=await fixture(t),child=spawn(process.execPath,['--import','tsx','apps/cli/src/index.ts','mcp','--workspace',root],{cwd:process.cwd(),env:{...process.env,CODEX_THREAD_ID:'thread-live'}});let output='',stderr='';child.stdout.on('data',chunk=>output+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:0,method:'ping'})+'\n');await new Promise<void>(done=>child.stdout.once('data',()=>done()));output='';const daemon=await startServer(root);t.after(()=>new Promise<void>(done=>daemon.server.close(()=>done())));child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'create_drawing',arguments:{title:'From MCP',nodes:[{id:'one',label:'One'}]}}})+'\n');const exit=await new Promise(done=>child.on('exit',done));assert.equal(exit,0,stderr);const response=JSON.parse(output);assert.equal(response.result.structuredContent.result.drawing.title,'From MCP');assert.equal((await daemon.store.list()).length,1);
});

test('configuration is portable and environment attribution is provider neutral',()=>{
  const args=['/repo/start.sh','mcp'];assert.deepEqual(JSON.parse(mcpConfiguration('json','/bin/bash',args)).mcpServers.clawdraw.args,args);assert.deepEqual(JSON.parse(mcpConfiguration('claude','/bin/bash',args)).mcpServers.clawdraw.args,args);assert.match(mcpConfiguration('codex','/bin/bash',args),/^\[mcp_servers.clawdraw\]/);assert.equal(sourceFromEnvironment({}).sourceSessionId,'external-agent');assert.deepEqual(sourceFromEnvironment({CODEX_THREAD_ID:'thread'}),{source:'session',sourceSessionId:'thread',provider:'codex',providerSessionId:'thread'});
});
