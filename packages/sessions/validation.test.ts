import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DrawingStore} from '../storage/src/index.ts';
import {SessionManager} from './src/index.ts';
test('corrupt registries are quarantined with typed errors and never overwritten',async()=>{
 const root=await mkdtemp(join(tmpdir(),'sessions-validation-'));try{const store=new DrawingStore(root);await store.init();const manager=new SessionManager(store);await manager.init();await manager.start({provider:'claude'});const path=join(root,'.clawdraw/sessions.json'),valid=JSON.parse(await readFile(path,'utf8'));
 for(const alter of [(d:any)=>{d.version=2;},(d:any)=>{d.sessions[0].status='bogus';},(d:any)=>{d.sessions.push(d.sessions[0]);},(d:any)=>{d.attachments=[{sessionId:'missing'}];},(d:any)=>{d.sessions[0].capabilities={};},(d:any)=>{d.events[0].provider='codex';}]){const data=structuredClone(valid);alter(data);const raw=JSON.stringify(data);await writeFile(path,raw);await assert.rejects(()=>new SessionManager(store).init(),(e:any)=>e.details.code==='INVALID_SESSION_REGISTRY');const names=await readdir(join(root,'.clawdraw/quarantine'));assert.ok((await Promise.all(names.map(n=>readFile(join(root,'.clawdraw/quarantine',n),'utf8')))).includes(raw));}
 await writeFile(path,'{');await assert.rejects(()=>new SessionManager(store).init(),/quarantined/);await new SessionManager(store).init();
 }finally{await rm(root,{recursive:true,force:true});}
});
test('working directories reject sibling and traversal paths and accept descendants',async()=>{
 const root=await mkdtemp(join(tmpdir(),'sessions-path-'));try{const store=new DrawingStore(root);await store.init();const m=new SessionManager(store);for(const cwd of [root+'-sibling','../outside',join(root,'child','..','..','outside')])await assert.rejects(()=>m.start({provider:'claude',cwd}),/inside workspace/);assert.equal((await m.start({provider:'claude',cwd:'child'})).cwd,join(root,'child'));}finally{await rm(root,{recursive:true,force:true});}
});
