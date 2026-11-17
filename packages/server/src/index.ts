import { createServer, type IncomingMessage } from 'node:http';
import { readFile, stat, rm } from 'node:fs/promises';
import { join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { DrawingStore, atomicWrite } from '../../storage/src/index.ts';
import { DrawingError } from '../../core/src/index.ts';

export async function startServer(root: string, port = 0) {
  const store = new DrawingStore(root); await store.init();
  const token = randomBytes(32).toString('hex');
  let origin = '';
  async function body(req: IncomingMessage) { let data = ''; for await (const chunk of req) { data += chunk; if (Buffer.byteLength(data) > 30_000_000) throw new DrawingError('Scene exceeds 30 MB',413); } try { return JSON.parse(data); } catch { throw new DrawingError('Invalid JSON'); } }
  const server = createServer(async (req,res) => {
    const send = (status: number, value: unknown) => { res.writeHead(status, { 'content-type':'application/json', 'cache-control':'no-store' }); res.end(JSON.stringify(value)); };
    try {
      if (req.headers.host !== new URL(origin).host) throw new DrawingError('Invalid host',403);
      if (req.headers.origin && req.headers.origin !== origin) throw new DrawingError('Invalid origin',403);
      const url = new URL(req.url ?? '/',origin);
      if (url.pathname.startsWith('/api/')) {
        if (req.headers.authorization !== `Bearer ${token}`) throw new DrawingError('Invalid connection token',403);
        const parts = url.pathname.split('/').filter(Boolean); const id = parts[2]; const action = parts[3];
        if (!id && req.method === 'GET') return send(200,await store.list());
        if (!id && req.method === 'POST') { const b = await body(req); return send(201,await store.create(b.title,b.scene)); }
        if (!id) throw new DrawingError('Not found',404);
        if (req.method === 'GET' && action === 'history') return send(200,await store.history(id));
        if (req.method === 'GET') return send(200,await store.get(id));
        if (req.method === 'DELETE') { await store.delete(id); return send(200,{ ok:true }); }
        const b = await body(req);
        if (req.method === 'PATCH') return send(200,await store.rename(id,b.title));
        if (req.method === 'POST' && action === 'duplicate') return send(201,await store.duplicate(id,b.title));
        if (req.method === 'POST' && action === 'restore') return send(200,await store.restore(id,b.baseRevision,b.revision));
        if (req.method === 'PUT') return send(200,await store.save(id,b.baseRevision,b.scene));
        throw new DrawingError('Not found',404);
      }
      const publicRoot = fileURLToPath(new URL('../../../apps/web/dist/',import.meta.url));
      const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      let path = resolve(publicRoot,relative || 'index.html');
      if (!path.startsWith(resolve(publicRoot) + '/') && path !== resolve(publicRoot,'index.html')) throw new DrawingError('Forbidden',403);
      try { if (!(await stat(path)).isFile()) throw new Error(); } catch { path = join(publicRoot,'index.html'); }
      const mime: Record<string,string> = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.woff2':'font/woff2', '.svg':'image/svg+xml', '.png':'image/png' };
      res.writeHead(200,{ 'content-type':mime[extname(path)] ?? 'application/octet-stream', 'x-content-type-options':'nosniff', 'referrer-policy':'no-referrer', 'cache-control':'no-store' }); res.end(await readFile(path));
    } catch (error) { send(error instanceof DrawingError ? error.status : 500,{ error: error instanceof Error ? error.message : 'Unexpected error' }); }
  });
  await new Promise<void>((resolve,reject) => { server.once('error',reject); server.listen(port,'127.0.0.1',resolve); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No server address');
  origin = `http://127.0.0.1:${address.port}`;
  const discovery = join(store.root,'.clawdraw','daemon.json');
  await atomicWrite(discovery,JSON.stringify({origin,token,pid:process.pid}));
  server.on('close',() => { void readFile(discovery,'utf8').then(data => { if (JSON.parse(data).token === token) return rm(discovery,{force:true}); }).catch(() => {}); });
  return { server, store, origin, token, url: `${origin}/#token=${token}` };
}
