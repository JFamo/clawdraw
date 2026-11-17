import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from './src/index.ts';
const exec = promisify(execFile);
test('headless CLI gets semantic scenes, applies through live daemon, and returns revision changes',async () => {
  const root = await mkdtemp(join(tmpdir(),'clawdraw-cli-')); const daemon = await startServer(root);
  try {
    const d = await daemon.store.create('CLI');
    const input = join(root,'mutation.json'); await writeFile(input,JSON.stringify({baseRevision:d.record.revision,clientMutationId:'cli-test',operations:[{type:'add_text',id:'cli-text',x:10,y:20,text:'From CLI'}]}));
    const cli = async (...args:string[]) => JSON.parse((await exec(process.execPath,['--import','tsx','apps/cli/src/index.ts','--workspace',root,'drawings',...args])).stdout);
    const events: string[] = []; daemon.store.subscribe(event => events.push(event.clientMutationId));
    const applied = await cli('apply',d.record.id,input); assert.equal(applied.record.revisionSequence,2); assert.deepEqual(events,['cli-test']);
    const semantic = await cli('get',d.record.id,'--semantic'); assert.equal(semantic.scene.elements[0].text,'From CLI');
    const diff = await cli('changes',d.record.id,d.record.revision); assert.deepEqual(diff.added,['cli-text']);
    const mutation = {baseRevision:d.record.revision,operations:[{type:'update_element',id:'cli-text',patch:{text:'Stale'}}]}; await writeFile(input,JSON.stringify(mutation)); await assert.rejects(cli('apply',d.record.id,input));
  } finally { await new Promise<void>(resolve => daemon.server.close(() => resolve())); }
});
