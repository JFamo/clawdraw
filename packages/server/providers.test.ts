import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {startServer} from './src/index.ts';
import {FakeAdapter,type ProviderAvailability} from '../sessions/src/index.ts';
import {ClaudeAdapter} from '../adapters/claude/src/index.ts';
import {providerLabel,canStartProvider} from '../../apps/web/src/Sessions.tsx';

test('authenticated provider metadata drives real, fake and unavailable UI semantics',async()=>{
  const root=await mkdtemp(join(tmpdir(),'clawdraw-providers-'));
  const app=await startServer(root,0,undefined,[new ClaudeAdapter({auth:async()=>({loggedIn:true,authMethod:'oauth',apiProvider:'firstParty',subscriptionType:'max'}),load:async()=>{throw new Error('SDK unavailable');}})]);
  try{
    assert.equal((await fetch(`${app.origin}/api/providers`)).status,403);
    const response=await fetch(`${app.origin}/api/providers`,{headers:{authorization:`Bearer ${app.token}`}});
    assert.equal(response.status,200);const providers=await response.json() as ProviderAvailability[];
    assert.equal(providers.length,2);assert.equal(providerLabel(providers[0]),'Claude · OAuth only · real · unavailable');assert.equal(providerLabel(providers[1]),'Codex · OAuth only · unavailable');
    assert.equal(canStartProvider(providers,'claude'),false);assert.equal(canStartProvider(providers,'codex'),false);assert.equal(canStartProvider([],'claude'),false);
    assert.equal(providers[0].capabilities?.approvals,true);assert.equal(providers[1].capabilities,null);assert.ok(providers.every(p=>p.reason));
    const fake=await startServer(root,0,undefined,[new FakeAdapter('claude'),new FakeAdapter('codex')]);
    try{const r=await fetch(`${fake.origin}/api/providers`,{headers:{authorization:`Bearer ${fake.token}`}}),data=await r.json() as ProviderAvailability[];assert.deepEqual(data.map(providerLabel),['Claude · fake','Codex · fake']);assert.ok(canStartProvider(data,'claude'));assert.ok(canStartProvider(data,'codex'));}
    finally{await new Promise<void>(r=>fake.server.close(()=>r()));}
  }finally{await new Promise<void>(r=>app.server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});
