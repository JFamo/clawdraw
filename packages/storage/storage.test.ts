import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DrawingStore } from './src/index.ts';
import { emptyScene } from '../core/src/index.ts';
import type { DrawingEvent } from '../protocol/src/index.ts';

test('two writers rebase disjoint elements but return compact conflicts for shared elements and properties',async () => {
  const store = new DrawingStore(await mkdtemp(join(tmpdir(),'clawdraw-rebase-'))); await store.init();
  const initial = await store.create('Shared');
  const d = await store.apply({drawingId:initial.record.id,baseRevision:initial.record.revision,clientMutationId:'setup',operations:['a','b'].map((id,x) => ({type:'add_shape',id,shape:'rectangle',x:x*200,y:0,width:100,height:100}))});
  const events: DrawingEvent[] = []; store.subscribe(e => events.push(e));
  const mutation = (id:string,clientMutationId:string) => ({drawingId:d.record.id,baseRevision:d.record.revision,clientMutationId,source:'session',sourceSessionId:clientMutationId,provider:'example',providerSessionId:'opaque',operations:[{type:'move_elements',ids:[id],dx:10,dy:20}]});
  const writers = await Promise.all([store.apply(mutation('a','writer-a')),store.apply(mutation('b','writer-b'))]);
  assert.deepEqual(writers.map(d => d.record.revisionSequence).sort(),[3,4]); const b = await store.get(d.record.id); assert.equal(b.scene.elements[0]!.x,10); assert.equal(b.scene.elements[1]!.x,210);
  await assert.rejects(store.apply(mutation('a','writer-c')),(error: any) => { assert.equal(error.status,409); assert.deepEqual(error.details.conflictingElementIds,['a']); assert.equal(error.details.currentRevision,b.record.revision); return true; });
  assert.equal(events.length,2); assert.deepEqual(events.find(e => e.sourceSessionId === 'writer-b')!.changes.updated,['b']);
  const changes = await store.changes(d.record.id,d.record.revision); assert.deepEqual(changes.updated,['a','b']);
  const property = {drawingId:d.record.id,baseRevision:b.record.revision,clientMutationId:'property',operations:[{type:'set_drawing_properties',properties:{viewBackgroundColor:'#123'}}]};
  await store.apply(property); await assert.rejects(store.apply({...property,operations:[{type:'set_drawing_properties',properties:{viewBackgroundColor:'#456'}}]}),(error:any) => error.details.conflictingProperties.includes('viewBackgroundColor'));
  const log = (await readFile(join(store.root,'.clawdraw/events/drawings.jsonl'),'utf8')).trim().split('\n').map(s => JSON.parse(s)); assert.equal(log.filter(e => e.sourceSessionId === 'writer-b').length,1);
});

test('portable scenes, optimistic writes, history and corruption recovery survive restart', async () => {
  const root = await mkdtemp(join(tmpdir(),'clawdraw-')); const store = new DrawingStore(root); await store.init();
  const scene = emptyScene(); scene.elements = [{id:'box',type:'rectangle',boundElements:[{id:'text',type:'text'}]},{id:'text',type:'text',text:'Hello',containerId:'box'},{id:'image',type:'image',fileId:'asset'}]; scene.files = {asset:{id:'asset',mimeType:'image/png',dataURL:'data:image/png;base64,aGVsbG8=',created:1}};
  const first = await store.create('Architecture',scene); assert.equal(first.record.revisionSequence,1);
  const restart = new DrawingStore(root); assert.deepEqual((await restart.get(first.record.id)).scene,scene);
  const nextScene = {...scene,appState:{viewBackgroundColor:'#eeeeee'}}; const second = await store.save(first.record.id,first.record.revision,nextScene);
  await assert.rejects(store.save(first.record.id,first.record.revision,scene),/changed/);
  assert.equal(second.record.revisionSequence,2); assert.equal((await store.history(first.record.id)).length,2);
  await writeFile(join(root,second.record.canonicalPath),'broken');
  assert.deepEqual((await restart.get(first.record.id)).scene,nextScene); assert.equal((await readdir(join(root,'.clawdraw/quarantine'))).length,1);
  const restored = await store.restore(first.record.id,second.record.revision,first.record.revision); assert.equal(restored.record.revisionSequence,3);
  assert.equal(JSON.parse(await readFile(join(root,restored.record.canonicalPath),'utf8')).type,'excalidraw');
  await store.rename(first.record.id,'Renamed'); const copy = await store.duplicate(first.record.id); assert.equal(copy.record.title,'Renamed copy'); await store.delete(first.record.id); assert.equal((await store.list()).length,1);
});
test('invalid scenes cannot modify canonical drawing', async () => { const store = new DrawingStore(await mkdtemp(join(tmpdir(),'clawdraw-'))); await store.init(); const d = await store.create('Safe'); await assert.rejects(store.save(d.record.id,d.record.revision,{elements:[]}),/Invalid/); assert.equal((await store.get(d.record.id)).record.revision,d.record.revision); });
test('independent stores cannot accept two writes against the same revision',async () => { const root = await mkdtemp(join(tmpdir(),'clawdraw-lock-')); const first = new DrawingStore(root); await first.init(); const second = new DrawingStore(root); const d = await first.create('Shared'); const results = await Promise.allSettled([first.save(d.record.id,d.record.revision,{...d.scene,appState:{viewBackgroundColor:'#111'}}),second.save(d.record.id,d.record.revision,{...d.scene,appState:{viewBackgroundColor:'#222'}})]); assert.equal(results.filter(r => r.status === 'fulfilled').length,1); assert.equal((await first.get(d.record.id)).record.revisionSequence,2); });
