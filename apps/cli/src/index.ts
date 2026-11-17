#!/usr/bin/env -S node --import tsx
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startServer } from '../../../packages/server/src/index.ts';
import { DrawingStore } from '../../../packages/storage/src/index.ts';

const args = process.argv.slice(2); const rootAt = args.indexOf('--workspace');
const root = rootAt >= 0 ? args.splice(rootAt,2)[1]! : process.cwd();
const command = args.shift() ?? 'open';
try {
  const store = new DrawingStore(root); await store.init();
  if (command === 'open') {
    const noBrowser = args.includes('--no-browser');
    const selected = args.find(arg => !arg.startsWith('--'));
    const drawing = selected ? (await store.get(selected)).record : (await store.list())[0] ?? (await store.create('Untitled')).record;
    let existing: {origin:string;token:string} | undefined;
    try { const candidate = JSON.parse(await readFile(join(root,'.clawdraw/daemon.json'),'utf8')); const parsed = new URL(candidate.origin); if (parsed.hostname === '127.0.0.1' && parsed.protocol === 'http:' && typeof candidate.token === 'string') { const response = await fetch(`${candidate.origin}/api/drawings`,{headers:{authorization:`Bearer ${candidate.token}`},signal:AbortSignal.timeout(1000)}); if (response.ok) existing = candidate; } } catch {}
    const daemon = existing ? undefined : await startServer(root); const base = existing ? `${existing.origin}/#token=${existing.token}` : daemon!.url; const url = `${base}&drawing=${drawing.id}`;
    console.log(url);
    if (!noBrowser) {
      const launcher = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
      const child = spawn(launcher,process.platform === 'win32' ? ['/c','start','',url] : [url],{ stdio:'ignore', detached:true }); child.on('error',() => console.log('Open the URL above in your browser.')); child.unref();
    }
    if (daemon) for (const signal of ['SIGINT','SIGTERM'] as const) process.once(signal,() => daemon.server.close(() => process.exit(0)));
  } else if (command === 'drawings') {
    const action = args.shift(); const id = args.shift();
    if (action === 'list') console.log(JSON.stringify(await store.list(),null,2));
    else if (action === 'create' && id) console.log(JSON.stringify(await store.create(id),null,2));
    else if (action === 'rename' && id && args[0]) console.log(await store.rename(id,args[0]));
    else if (action === 'duplicate' && id) console.log((await store.duplicate(id,args[0])).record);
    else if (action === 'delete' && id) await store.delete(id);
    else if (action === 'export' && id) { const data = JSON.stringify((await store.get(id)).scene,null,2); if (args[0]) await writeFile(args[0],data,{ flag:'wx' }); else console.log(data); }
    else if (action === 'import' && id) console.log((await store.create(args[0] ?? 'Imported',JSON.parse(await readFile(id,'utf8')))).record);
    else throw new Error('Usage: clawdraw drawings list|create <title>|rename <id> <title>|duplicate <id>|delete <id>|import <file> [title]|export <id> [file]');
  } else throw new Error('Usage: clawdraw open [drawing] [--workspace path] [--no-browser] | drawings …');
} catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
