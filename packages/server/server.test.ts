import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from './src/index.ts';
test('daemon authenticates API, rejects cross-origin writes and persists drawings',async () => { const daemon = await startServer(await mkdtemp(join(tmpdir(),'clawdraw-server-'))); try { const endpoint = `${daemon.origin}/api/drawings`; assert.equal((await fetch(endpoint)).status,403); const headers = {authorization:`Bearer ${daemon.token}`,'content-type':'application/json'}; assert.equal((await fetch(endpoint,{method:'POST',headers:{...headers,origin:'https://evil.test'},body:'{}'})).status,403); const response = await fetch(endpoint,{method:'POST',headers,body:JSON.stringify({title:'API drawing'})}); assert.equal(response.status,201); const drawing = await response.json(); assert.equal((await fetch(`${endpoint}/${drawing.record.id}`,{headers})).status,200); } finally { await new Promise<void>((resolve,reject) => daemon.server.close(e => e ? reject(e) : resolve())); } });
