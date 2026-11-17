import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DrawingStore} from '../storage/src/index.ts';
import {SessionManager,FakeAdapter} from './src/index.ts';
async function until(fn:()=>boolean){const end=Date.now()+5000;while(!fn()){assert.ok(Date.now()<end);await new Promise(r=>setTimeout(r,10));}}
test('two Claude and two Codex sessions share designs, keep private scratch, isolate failure/interruption, and resume after restart',async()=>{
 const root=await mkdtemp(join(tmpdir(),'clawdraw-four-'));const store=new DrawingStore(root);await store.init();let m=new SessionManager(store);await m.init();
 try{const shared=await store.create('Design');const sessions=await Promise.all(['claude','claude','codex','codex'].map(provider=>m.start({provider:provider as 'claude'|'codex'})));for(const s of sessions){await m.attach(s.id,shared.record.id);const scratch=await store.create(`${s.id} private`);await m.attach(s.id,scratch.record.id,{role:'scratch'});}
 await Promise.all(sessions.map((s,i)=>m.send(s.id,i===0?'[approve]':i===1?'[fail]':'[approve]')));await until(()=>sessions.filter((_,i)=>i!==1).every(s=>m.get(s.id).status==='awaiting_approval')&&m.get(sessions[1]!.id).status==='failed');assert.equal(sessions.length,4);await m.interrupt(sessions[0]!.id);await until(()=>m.get(sessions[0]!.id).status==='interrupted');for(const s of sessions.slice(2)){assert.equal(m.get(s.id).status,'awaiting_approval');const approval=m.timeline(s.id).find(e=>e.type==='approval_requested')!;await m.approve(s.id,approval.approvalId!,true);}await until(()=>sessions.slice(2).every(s=>m.get(s.id).status==='idle'));
 for(const s of sessions){assert.equal(m.attached(s.id).length,2);const turn=m.timeline(s.id).find(e=>e.type==='turn_started')!;assert.equal((turn.drawings as any[]).length,2);assert.ok(m.timeline(s.id).every(e=>e.sessionId===s.id&&e.provider===s.provider));}
 await m.shutdown();m=new SessionManager(store,[new FakeAdapter('claude'),new FakeAdapter('codex')]);await m.init();await Promise.all(sessions.map(s=>m.connect(s.id)));await Promise.all(sessions.map(s=>m.send(s.id,'resumed')));await until(()=>sessions.every(s=>m.timeline(s.id).some(e=>e.type==='message'&&e.text?.includes('resumed'))&&m.get(s.id).status==='idle'));assert.equal(new Set(m.attached().filter(a=>a.role==='scratch').map(a=>a.drawingId)).size,4);
 }finally{await m.shutdown();await rm(root,{recursive:true,force:true});}
});
test('workspace upgrades and malicious revision metadata fail without rewriting files',async()=>{
 const root=await mkdtemp(join(tmpdir(),'clawdraw-upgrade-'));try{const store=new DrawingStore(root);await store.init();const config=join(root,'clawdraw.json');await writeFile(config,'{"version":99}');await assert.rejects(()=>store.init(),/Unsupported workspace version/);assert.equal(await readFile(config,'utf8'),'{"version":99}');await writeFile(config,'{"version":1}');const d=await store.create('Safe');const path=join(root,'drawings',`${d.record.slug}.clawdraw.json`),raw=JSON.stringify({...d.record,revision:'../../outside'});await writeFile(path,raw);await assert.rejects(()=>store.get(d.record.id),/Invalid drawing metadata/);assert.equal(await readFile(path,'utf8'),raw);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('corrupt recovery history cannot replace a damaged canonical drawing',async()=>{
 const root=await mkdtemp(join(tmpdir(),'clawdraw-history-corrupt-'));try{const store=new DrawingStore(root);await store.init();const d=await store.create('History');await writeFile(join(root,d.record.canonicalPath),'damaged original');await writeFile(join(root,'.clawdraw/history',d.record.id,`${d.record.revision}.excalidraw`),JSON.stringify({...d.scene,appState:{viewBackgroundColor:'#bad'}}));await assert.rejects(()=>store.get(d.record.id),/Recovery snapshot is corrupt/);assert.equal(await readFile(join(root,d.record.canonicalPath),'utf8'),'damaged original');}finally{await rm(root,{recursive:true,force:true});}
});
