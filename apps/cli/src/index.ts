#!/usr/bin/env -S node --import tsx
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { startServer } from '../../../packages/server/src/index.ts';
import { DrawingStore } from '../../../packages/storage/src/index.ts';
import { DrawingError, semanticScene, type Drawing } from '../../../packages/core/src/index.ts';
import { runMcp, type DrawingService } from '../../../packages/mcp/src/index.ts';
import { mcpConfiguration } from '../../../packages/mcp/src/config.ts';

const args=process.argv.slice(2),rootAt=args.indexOf('--workspace'),root=resolve(rootAt>=0?args.splice(rootAt,2)[1]!:process.cwd()),command=args.shift()??'open';
type Connection={origin:string;token:string};
try{
  if(command==='config'){
    const provider=args[0]??'json',launcher=fileURLToPath(new URL('../../../start.sh',import.meta.url));console.log(mcpConfiguration(provider,launcher,['mcp']));
  }else{
    const store=new DrawingStore(root);await store.init();
    async function discoverDaemon(){try{const candidate=JSON.parse(await readFile(join(root,'.clawdraw/daemon.json'),'utf8')) as Connection,parsed=new URL(candidate.origin);if(parsed.hostname==='127.0.0.1'&&parsed.protocol==='http:'&&typeof candidate.token==='string'){const response=await fetch(`${candidate.origin}/api/drawings`,{headers:{authorization:`Bearer ${candidate.token}`},signal:AbortSignal.timeout(1000)});if(response.ok)return candidate;}}catch{}return undefined;}
    const existing=await discoverDaemon();
    async function remote<T>(path='',method='GET',body?:unknown,connection=existing){const response=await fetch(`${connection!.origin}/api/drawings${path}`,{method,headers:{authorization:`Bearer ${connection!.token}`,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}),result=await response.json();if(!response.ok)throw new DrawingError(result.error,response.status,result.conflict);return result as T;}
    if(command==='mcp'){
      const service:DrawingService={
        list:async()=>{const daemon=await discoverDaemon();return daemon?remote('','GET',undefined,daemon):store.list();},
        get:async id=>{const daemon=await discoverDaemon();return daemon?remote(`/${encodeURIComponent(id)}`,'GET',undefined,daemon):store.get(id);},
        create:async(title,scene,attribution)=>{const daemon=await discoverDaemon();return daemon?remote('','POST',{title,scene,attribution},daemon):store.create(title,scene,attribution);},
        apply:async mutation=>{const daemon=await discoverDaemon();return daemon?remote(`/${encodeURIComponent((mutation as{drawingId:string}).drawingId)}/operations`,'POST',mutation,daemon):store.apply(mutation);},
      };
      await runMcp(service,process.stdin,process.stdout,{selection:async drawingId=>{const daemon=await discoverDaemon();if(!daemon)return[];const response=await fetch(`${daemon.origin}/api/drawings/${encodeURIComponent(drawingId)}/selection`,{headers:{authorization:`Bearer ${daemon.token}`}});if(!response.ok)throw new Error('Cannot query browser selection');return response.json();}});
    }else if(command==='open'){
      const noBrowser=args.includes('--no-browser'),selected=args.find(arg=>!arg.startsWith('--')),drawing=selected?(await store.get(selected)).record:(await store.list())[0]??(await store.create('Untitled')).record,daemon=existing?undefined:await startServer(root),base=existing?`${existing.origin}/#token=${existing.token}`:daemon!.url,url=`${base}&drawing=${drawing.id}`;console.log(url);
      if(!noBrowser){const launcher=process.platform==='darwin'?'open':process.platform==='win32'?'cmd':'xdg-open',child=spawn(launcher,process.platform==='win32'?['/c','start','',url]:[url],{stdio:'ignore',detached:true});child.on('error',()=>console.error('Open the URL above in your browser.'));child.unref();}
      if(daemon)for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>daemon.server.close(()=>process.exit(0)));
    }else if(command==='drawings'){
      const action=args.shift(),id=args.shift();
      if(action==='list')console.log(JSON.stringify(existing?await remote():await store.list(),null,2));
      else if(action==='create'&&id)console.log(JSON.stringify(existing?await remote('','POST',{title:id}):await store.create(id),null,2));
      else if(action==='rename'&&id&&args[0])console.log(JSON.stringify(existing?await remote(`/${id}`,'PATCH',{title:args[0]}):await store.rename(id,args[0]),null,2));
      else if(action==='duplicate'&&id)console.log(JSON.stringify(existing?await remote(`/${id}/duplicate`,'POST',{title:args[0]}):(await store.duplicate(id,args[0])).record,null,2));
      else if(action==='delete'&&id){if(existing)await remote(`/${id}`,'DELETE');else await store.delete(id);}
      else if(action==='get'&&id){const drawing=existing?await remote<Drawing>(`/${id}`):await store.get(id);console.log(JSON.stringify(args.includes('--semantic')?{...drawing,scene:semanticScene(drawing.scene)}:drawing,null,2));}
      else if(action==='changes'&&id&&args[0])console.log(JSON.stringify(existing?await remote(`/${id}/changes?from=${encodeURIComponent(args[0])}${args[1]?`&to=${encodeURIComponent(args[1])}`:''}`):await store.changes(id,args[0],args[1]),null,2));
      else if(action==='apply'&&id&&args[0]){let data='';if(args[0]==='-')for await(const chunk of process.stdin)data+=chunk;else data=await readFile(args[0],'utf8');const input=JSON.parse(data),mutation={...input,drawingId:id,clientMutationId:input.clientMutationId??randomUUID(),source:input.source??'cli'};console.log(JSON.stringify(existing?await remote(`/${id}/operations`,'POST',mutation):await store.apply(mutation),null,2));}
      else if(action==='export'&&id){const data=JSON.stringify((existing?await remote<Drawing>(`/${id}`):await store.get(id)).scene,null,2);if(args[0])await writeFile(args[0],data,{flag:'wx'});else console.log(data);}
      else if(action==='import'&&id){const title=args[0]??'Imported',scene=JSON.parse(await readFile(id,'utf8'));console.log(JSON.stringify(existing?await remote('','POST',{title,scene}):(await store.create(title,scene)).record,null,2));}
      else throw new Error('Usage: drawings list|create|get|changes|apply|rename|duplicate|delete|import|export');
    }else throw new Error('Usage: clawdraw open [drawing] [--workspace path] [--no-browser] | mcp | config [json|claude|codex] | drawings …');
  }
}catch(error){console.error(error instanceof DrawingError&&error.details?JSON.stringify({error:error.message,conflict:error.details}):error instanceof Error?error.message:error);process.exitCode=1;}
