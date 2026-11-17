import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DrawingStore} from '../storage/src/index.ts';
import {SessionManager,FakeAdapter,type SendMessageRequest,type SessionConnection} from './src/index.ts';
async function until(fn:()=>boolean){const end=Date.now()+7000;while(!fn()){assert.ok(Date.now()<end,'timed out');await new Promise(r=>setTimeout(r,10));}}
const turns=(m:SessionManager,id:string)=>m.timeline(id).filter(e=>e.type==='turn_started');
test('idle delivery is opt-in, persisted, debounced to exact latest revision, and waits for busy sessions',async()=>{
 const root=await mkdtemp(join(tmpdir(),'clawdraw-idle-'));const store=new DrawingStore(root);await store.init();const m=new SessionManager(store);await m.init();
 try{const d=await store.create('Exact drawing'),a=await m.start({provider:'claude'}),b=await m.start({provider:'codex'});await m.attach(a.id,d.record.id);await m.attach(b.id,d.record.id);await m.setAutoSend(a.id,d.record.id,true);await m.send(a.id,'[approve] manual');await until(()=>m.get(a.id).status==='awaiting_approval');let latest=d;
 for(let i=0;i<3;i++)latest=await store.save(d.record.id,latest.record.revision,{...d.scene,appState:{viewBackgroundColor:`#${i}${i}${i}`}});
 await new Promise(r=>setTimeout(r,650));assert.equal(turns(m,a.id).length,1);const approval=m.timeline(a.id).find(e=>e.type==='approval_requested')!;await m.approve(a.id,approval.approvalId!,true);await until(()=>turns(m,a.id).length===2&&m.get(a.id).status==='idle');assert.match(turns(m,a.id)[1]!.text!,new RegExp(latest.record.revision));assert.match(turns(m,a.id)[1]!.text!,/Exact drawing/);assert.match(turns(m,a.id)[0]!.text!,/manual/);assert.equal(turns(m,b.id).length,0);
 await m.shutdown();const next=new SessionManager(store);await next.init();assert.equal(next.attached(a.id)[0]!.autoSendAfterIdle,true);await next.shutdown();
 }finally{await m.shutdown();await rm(root,{recursive:true,force:true});}
});
test('automatic review waves propagate shared edits to peers once and terminate',async()=>{
 const root=await mkdtemp(join(tmpdir(),'clawdraw-wave-'));const store=new DrawingStore(root);await store.init();let m:SessionManager;
 class DrawingAdapter extends FakeAdapter{override async *send(c:SessionConnection,r:SendMessageRequest){const context=r.drawings[0] as any;const d=await store.get(context.drawing.record.id);await store.apply({drawingId:d.record.id,baseRevision:d.record.revision,source:'session',sourceSessionId:context.attachment.sessionId,clientMutationId:crypto.randomUUID(),operations:[{type:'add_text',id:crypto.randomUUID(),x:0,y:0,text:'review'}]});yield* super.send(c,r);}}
 m=new SessionManager(store,[new DrawingAdapter('claude'),new DrawingAdapter('codex')]);await m.init();try{const d=await store.create('Shared wave');const [a,b,c]=await Promise.all(['claude','codex','claude'].map(provider=>m.start({provider:provider as 'claude'|'codex'})));for(const s of [a!,b!,c!]){await m.attach(s.id,d.record.id);await m.setAutoSend(s.id,d.record.id,true);}await m.send(a!.id,'manual source');await until(()=>turns(m,b!.id).length===1&&turns(m,c!.id).length===1&&m.list().every(s=>s.status==='idle'));await new Promise(r=>setTimeout(r,1100));assert.equal(turns(m,a!.id).length,1);assert.equal(turns(m,b!.id).length,1);assert.equal(turns(m,c!.id).length,1);
 }finally{await m.shutdown();await rm(root,{recursive:true,force:true});}
});
