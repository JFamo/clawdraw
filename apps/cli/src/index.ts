#!/usr/bin/env -S node --import tsx
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startServer } from '../../../packages/server/src/index.ts';
import { DrawingStore } from '../../../packages/storage/src/index.ts';
import { DrawingError, semanticScene, type Drawing } from '../../../packages/core/src/index.ts';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { runMcp, type DrawingService } from '../../../packages/mcp/src/index.ts';
import { mcpConfiguration } from '../../../packages/mcp/src/config.ts';
import { SessionManager } from '../../../packages/sessions/src/index.ts';

const args = process.argv.slice(2); const rootAt = args.indexOf('--workspace');
const root = rootAt >= 0 ? args.splice(rootAt,2)[1]! : process.cwd();
const command = args.shift() ?? 'open';
try {
  if (command === 'adapter' && args[0] === 'configure') {
    console.log(mcpConfiguration(args[1]!,process.execPath,['--import',fileURLToPath(import.meta.resolve('tsx')),fileURLToPath(import.meta.url),'mcp','--workspace',resolve(root)]));
  } else {
  const store = new DrawingStore(root); await store.init();
  type Connection = {origin:string;token:string};
  async function discoverDaemon() {
    try { const candidate = JSON.parse(await readFile(join(root,'.clawdraw/daemon.json'),'utf8')); const parsed = new URL(candidate.origin); if (parsed.hostname === '127.0.0.1' && parsed.protocol === 'http:' && typeof candidate.token === 'string') { const response = await fetch(`${candidate.origin}/api/drawings`,{headers:{authorization:`Bearer ${candidate.token}`},signal:AbortSignal.timeout(1000)}); if (response.ok) return candidate as Connection; } } catch {}
    return undefined;
  }
  const existing = await discoverDaemon();
  async function remote<T>(path = '',method = 'GET',body?: unknown, connection = existing): Promise<T> {
    const response = await fetch(`${connection!.origin}/api/drawings${path}`,{method,headers:{authorization:`Bearer ${connection!.token}`,'content-type':'application/json'},body:body === undefined ? undefined : JSON.stringify(body)});
    const result = await response.json(); if (!response.ok) throw new DrawingError(result.error,response.status,result.conflict); return result;
  }
  if (command === 'mcp') {
    const initialDaemon=await discoverDaemon(),codexThreadId=process.env.CODEX_THREAD_ID;
    if(initialDaemon&&codexThreadId&&!process.env.CLAWDRAW_SESSION_ID){
      try{const response=await fetch(`${initialDaemon.origin}/api/sessions`,{headers:{authorization:`Bearer ${initialDaemon.token}`}}),sessions=await response.json() as {id:string;provider:string;providerSessionId:string|null}[];const session=sessions.find(value=>value.provider==='codex'&&value.providerSessionId===codexThreadId);if(session)process.env.CLAWDRAW_SESSION_ID=session.id;}catch{}
      process.env.CLAWDRAW_PROVIDER='codex';process.env.CLAWDRAW_PROVIDER_SESSION_ID=codexThreadId;
    }
    // MCP processes outlive daemon launches and restarts; rediscover before each call.
    const service: DrawingService = {
      list:async () => { const daemon = await discoverDaemon(); return daemon ? remote('','GET',undefined,daemon) : store.list(); },
      get:async id => { const daemon = await discoverDaemon(); return daemon ? remote(`/${encodeURIComponent(id)}`,'GET',undefined,daemon) : store.get(id); },
      create:async (title,scene,attribution) => { const daemon = await discoverDaemon(); return daemon ? remote('','POST',{title,scene,attribution},daemon) : store.create(title,scene,attribution); },
      apply:async mutation => { const daemon = await discoverDaemon(); return daemon ? remote(`/${encodeURIComponent((mutation as {drawingId:string}).drawingId)}/operations`,'POST',mutation,daemon) : store.apply(mutation); },
      changes:async (id,from,to) => { const daemon = await discoverDaemon(); return daemon ? remote(`/${encodeURIComponent(id)}/changes?from=${encodeURIComponent(from)}${to ? `&to=${encodeURIComponent(to)}` : ''}`,'GET',undefined,daemon) : store.changes(id,from,to); },
    };
    await runMcp(service,process.stdin,process.stdout,{
      assertCanWrite:async(sessionId,drawingId)=>{if(await discoverDaemon())return;const registry=new SessionManager(store);await registry.init();registry.assertCanWrite(sessionId,drawingId);},
      listAttached:async drawingId=>{const daemon=await discoverDaemon();if(daemon){const path=drawingId?`/api/drawings/${encodeURIComponent(drawingId)}/sessions`:'/api/sessions';const r=await fetch(daemon.origin+path,{headers:{authorization:`Bearer ${daemon.token}`}});if(!r.ok)throw new Error('Cannot query sessions');return r.json();}try{const data=JSON.parse(await readFile(join(root,'.clawdraw/sessions.json'),'utf8'));return data.attachments.filter((a:{drawingId:string})=>!drawingId||a.drawingId===drawingId).map((a:{sessionId:string})=>({...data.sessions.find((s:{id:string})=>s.id===a.sessionId),attachment:a}));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return [];throw e;}},
      selection:async drawingId=>{const daemon=await discoverDaemon();if(!daemon)return [];const r=await fetch(`${daemon.origin}/api/drawings/${encodeURIComponent(drawingId)}/selection`,{headers:{authorization:`Bearer ${daemon.token}`}});if(!r.ok)throw new Error('Cannot query selection');return r.json();}
    });
  } else if(command==='sessions') {
    const daemon=existing??await startServer(root);const connection={origin:daemon.origin,token:daemon.token};
    const action=args.shift()??'list',id=args.shift();
    const option=(name:string)=>{const i=args.indexOf(name);return i<0?undefined:args[i+1];};
    let path='/api/sessions',method='GET',payload:unknown;
    if(action==='discover'){if(id!=='claude'&&id!=='codex')throw new Error('Usage: sessions discover claude|codex');path=`/api/providers/${id}/sessions${option('--cwd')?`?cwd=${encodeURIComponent(option('--cwd')!)}`:''}`;}
    else if(action==='start'){method='POST';const all=[...(id?[id]:[]),...args];const get=(name:string)=>{const i=all.indexOf(name);return i<0?undefined:all[i+1];};payload={provider:get('--provider')??'claude',title:get('--title'),workspaceMode:get('--workspace-mode')??'shared',cwd:get('--cwd'),providerSessionId:get('--provider-session-id')};}
    else if(action!=='list'){if(!id)throw new Error('Session ID required');path+=`/${encodeURIComponent(id)}`;method='POST';payload={};if(action==='send'||action==='steer'){path+=action==='send'?'/messages':'/steer';payload={text:args.join(' ')};}else if(action==='attach'){path+='/drawings';payload={drawingId:args[0],access:args.includes('--read-only')?'read':'write',role:option('--role')??'primary'};}else if(action==='auto-send'){path+=`/drawings/${encodeURIComponent(args[0]??'')}`;method='PATCH';payload={autoSendAfterIdle:!args.includes('--off')};}else if(action==='detach'){path+=`/drawings/${encodeURIComponent(args[0]??'')}`;method='DELETE';payload=undefined;}else if(action==='inspect'){method='GET';payload=undefined;}else if(action==='rename'){method='PATCH';payload={title:args.join(' ')};}else if(action==='forget'){method='DELETE';payload=undefined;}else if(action==='approve'||action==='deny'){path+=`/approvals/${encodeURIComponent(args[0]??'')}`;payload={approved:action==='approve'};}else if(['connect','interrupt','fork','archive','close','cleanup-worktree'].includes(action))path+=`/${action}`;else throw new Error('Unknown session command');}
    const response=await fetch(connection.origin+path,{method,headers:{authorization:`Bearer ${connection.token}`,'content-type':'application/json'},body:payload===undefined?undefined:JSON.stringify(payload)});const value=await response.json();if(!response.ok)throw new Error(value.error);console.log(JSON.stringify(value,null,2));
    if(!existing){console.log(`Session daemon: ${connection.origin}/#token=${connection.token}`);for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{(daemon as Awaited<ReturnType<typeof startServer>>).server.close(()=>process.exit(0));});}
  } else if (command === 'open') {
    const noBrowser = args.includes('--no-browser');
    const selected = args.find(arg => !arg.startsWith('--'));
    const drawing = selected ? (await store.get(selected)).record : (await store.list())[0] ?? (await store.create('Untitled')).record;
    const daemon = existing ? undefined : await startServer(root); const base = existing ? `${existing.origin}/#token=${existing.token}` : daemon!.url; const url = `${base}&drawing=${drawing.id}`;
    console.log(url);
    if (!noBrowser) {
      const launcher = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
      const child = spawn(launcher,process.platform === 'win32' ? ['/c','start','',url] : [url],{ stdio:'ignore', detached:true }); child.on('error',() => console.log('Open the URL above in your browser.')); child.unref();
    }
    if (daemon) for (const signal of ['SIGINT','SIGTERM'] as const) process.once(signal,() => daemon.server.close(() => process.exit(0)));
  } else if (command === 'drawings') {
    const action = args.shift(); const id = args.shift();
    if (action === 'list') console.log(JSON.stringify(existing ? await remote() : await store.list(),null,2));
    else if (action === 'create' && id) console.log(JSON.stringify(existing ? await remote('','POST',{title:id}) : await store.create(id),null,2));
    else if (action === 'rename' && id && args[0]) console.log(existing ? await remote(`/${id}`,'PATCH',{title:args[0]}) : await store.rename(id,args[0]));
    else if (action === 'duplicate' && id) console.log(existing ? await remote(`/${id}/duplicate`,'POST',{title:args[0]}) : (await store.duplicate(id,args[0])).record);
    else if (action === 'delete' && id) { if (existing) await remote(`/${id}`,'DELETE'); else await store.delete(id); }
    else if (action === 'get' && id) { const drawing = existing ? await remote<Drawing>(`/${id}`) : await store.get(id); console.log(JSON.stringify(args.includes('--semantic') ? {...drawing,scene:semanticScene(drawing.scene)} : drawing,null,2)); }
    else if (action === 'changes' && id && args[0]) console.log(JSON.stringify(existing ? await remote(`/${id}/changes?from=${encodeURIComponent(args[0])}${args[1] ? `&to=${encodeURIComponent(args[1])}` : ''}`) : await store.changes(id,args[0],args[1]),null,2));
    else if (action === 'apply' && id && args[0]) {
      let data = ''; if (args[0] === '-') { for await (const chunk of process.stdin) data += chunk; } else data = await readFile(args[0],'utf8');
      const input = JSON.parse(data); const mutation = {...input,drawingId:id,clientMutationId:input.clientMutationId ?? randomUUID(),source:input.source ?? (input.sourceSessionId ? 'session' : 'cli')};
      console.log(JSON.stringify(existing ? await remote(`/${id}/operations`,'POST',mutation) : await store.apply(mutation),null,2));
    }
    else if (action === 'export' && id) { const data = JSON.stringify((existing ? await remote<Drawing>(`/${id}`) : await store.get(id)).scene,null,2); if (args[0]) await writeFile(args[0],data,{ flag:'wx' }); else console.log(data); }
    else if (action === 'import' && id) { const title = args[0] ?? 'Imported', scene = JSON.parse(await readFile(id,'utf8')); console.log(existing ? await remote('','POST',{title,scene}) : (await store.create(title,scene)).record); }
    else throw new Error('Usage: clawdraw drawings list|create <title>|get <id> [--semantic]|changes <id> <from> [to]|apply <id> <mutation.json|->|rename <id> <title>|duplicate <id>|delete <id>|import <file> [title]|export <id> [file]');
  } else throw new Error('Usage: clawdraw open [drawing] [--workspace path] [--no-browser] | drawings … | mcp | adapter configure claude|codex');
  }
} catch (error) { console.error(error instanceof DrawingError && error.details ? JSON.stringify({error:error.message,conflict:error.details}) : error instanceof Error ? error.message : error); process.exitCode = 1; }
