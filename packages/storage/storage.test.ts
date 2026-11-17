import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DrawingStore } from './src/index.ts';
import { emptyScene } from '../core/src/index.ts';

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
