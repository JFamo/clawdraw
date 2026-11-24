import { createServer, type IncomingMessage } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, stat, rm } from 'node:fs/promises';
import { join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { DrawingStore, atomicWrite } from '../../storage/src/index.ts';
import { DrawingError, semanticScene } from '../../core/src/index.ts';
import { SessionManager, FakeAdapter, type CodingAgentAdapter } from '../../sessions/src/index.ts';
import { ClaudeAdapter } from '../../adapters/claude/src/index.ts';
import { CodexAdapter } from '../../adapters/codex/src/index.ts';

const systemOpen=async(url:string)=>new Promise<void>((resolve,reject)=>{const command=process.platform==='darwin'?'open':process.platform==='win32'?'cmd':'xdg-open',args=process.platform==='win32'?['/c','start','',url]:[url],child=spawn(command,args,{stdio:'ignore',detached:true,shell:false});child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});});

export async function startServer(root: string, port = 0, limits?: ConstructorParameters<typeof SessionManager>[2], adapters?:CodingAgentAdapter[], openExternal:(url:string)=>Promise<void>=systemOpen) {
  const store = new DrawingStore(root); await store.init();
  const selected=adapters??(process.env.CLAWDRAW_ADAPTERS==='fake'?[new FakeAdapter('claude'),new FakeAdapter('codex')]:[new ClaudeAdapter(),new CodexAdapter()]);
  const sessions = new SessionManager(store,selected,limits); await sessions.init();
  const selections = new Map<string,string[]>();
  const token = randomBytes(32).toString('hex');
  const sockets = new WebSocketServer({noServer:true,handleProtocols:() => 'clawdraw',maxPayload:1024});
  const unsubscribe = store.subscribe(event => { const data = JSON.stringify(event); for (const socket of sockets.clients) if (socket.readyState === WebSocket.OPEN) { if (socket.bufferedAmount > 1_000_000) socket.close(1013,'Client is behind; fetch latest drawing'); else socket.send(data); } });
  const unsubscribeSessions = sessions.subscribe(event => { for(const socket of sockets.clients) if(socket.readyState===WebSocket.OPEN) socket.send(JSON.stringify(event)); });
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
        if(parts[1]==='providers'&&!id&&req.method==='GET')return send(200,await sessions.providers());
        if(parts[1]==='providers'&&action==='sessions'&&req.method==='GET'){
          if(id!=='claude'&&id!=='codex')throw new DrawingError('Invalid provider');
          return send(200,await sessions.discover(id,url.searchParams.get('cwd')??undefined));
        }
        if(parts[1]==='activity'&&req.method==='GET')return send(200,sessions.timeline());
        if(parts[1]==='sessions') {
          if(!id&&req.method==='GET')return send(200,sessions.list());
          if(!id&&req.method==='POST')return send(201,await sessions.start(await body(req)));
          if(!id)throw new DrawingError('Not found',404);
          if(req.method==='GET')return send(200,action==='events'?sessions.timeline(id):action==='drawings'?sessions.attached(id):{...sessions.get(id),attachments:sessions.attached(id),events:sessions.timeline(id)});
          if(req.method==='DELETE'&&action==='drawings'){await sessions.detach(id,parts[4]!);return send(200,{ok:true});}
          if(req.method==='DELETE'&&!action){await sessions.forget(id);return send(200,{ok:true});}
          const b=await body(req);
          if(action==='open-codex'&&req.method==='POST'){const session=sessions.get(id);if(session.provider!=='codex'||!session.providerSessionId||session.providerSessionId.startsWith('fake-'))throw new DrawingError('A real Codex thread is required',409);const providerUrl=`codex://threads/${encodeURIComponent(session.providerSessionId)}`;await openExternal(providerUrl);return send(200,{ok:true,url:providerUrl});}
          if(action==='cleanup-worktree'&&req.method==='POST')return send(200,await sessions.cleanupWorktree(id));
          if(action==='drawings'&&parts[4]&&req.method==='PATCH')return send(200,await sessions.setAutoSend(id,parts[4],b.autoSendAfterIdle));
          if(req.method==='PATCH')return send(200,await sessions.rename(id,b.title));
          if(action==='connect')return send(200,await sessions.connect(id));
          if(action==='messages')return send(202,await sessions.send(id,b.text));
          if(action==='drawings')return send(200,await sessions.attach(id,b.drawingId,b));
          if(action==='fork')return send(201,await sessions.fork(id));
          if(action==='interrupt'){await sessions.interrupt(id);return send(200,{ok:true});}
          if(action==='steer'){await sessions.steer(id,b.text);return send(200,{ok:true});}
          if(action==='approvals'){await sessions.approve(id,parts[4]!,b.approved===true);return send(200,{ok:true});}
          if(action==='archive'){await sessions.archive(id);return send(200,{ok:true});}
          if(action==='close'){await sessions.close(id);return send(200,{ok:true});}
          throw new DrawingError('Not found',404);
        }
        if (parts[1] !== 'drawings') throw new DrawingError('Not found',404);
        if (!id && req.method === 'GET') return send(200,await store.list());
        if (!id && req.method === 'POST') { const b = await body(req); return send(201,await store.create(b.title,b.scene,b.attribution)); }
        if (!id) throw new DrawingError('Not found',404);
        if(action==='sessions'&&req.method==='GET')return send(200,sessions.attached().filter(a=>a.drawingId===id).map(a=>({...sessions.get(a.sessionId),attachment:a})));
        if(action==='selection'&&req.method==='GET')return send(200,selections.get(id)??[]);
        if(action==='selection'&&req.method==='PUT'){await store.get(id);const b=await body(req);if(!Array.isArray(b.elementIds)||b.elementIds.some((v:unknown)=>typeof v!=='string'))throw new DrawingError('Invalid selection');selections.set(id,b.elementIds);return send(200,{ok:true});}
        if (req.method === 'GET' && action === 'history') return send(200,await store.history(id));
        if (req.method === 'GET' && action === 'changes') { const from = url.searchParams.get('from'); if (!from) throw new DrawingError('from revision required'); return send(200,await store.changes(id,from,url.searchParams.get('to') ?? undefined)); }
        if (req.method === 'GET' && !action) { const drawing = await store.get(id); return send(200,url.searchParams.get('format') === 'semantic' ? {record:drawing.record,scene:semanticScene(drawing.scene)} : drawing); }
        if (req.method === 'DELETE') { await store.delete(id); return send(200,{ ok:true }); }
        const b = await body(req);
        if (req.method === 'POST' && action === 'operations') { if (b.drawingId && b.drawingId !== id) throw new DrawingError('Drawing ID does not match route');const drawing=await store.get(id);sessions.assertCanWrite(b.sourceSessionId,drawing.record.id);return send(200,await store.apply({...b,drawingId:id})); }
        if (req.method === 'PATCH') return send(200,await store.rename(id,b.title));
        if (req.method === 'POST' && action === 'duplicate') return send(201,await store.duplicate(id,b.title));
        if (req.method === 'POST' && action === 'restore') return send(200,await store.restore(id,b.baseRevision,b.revision));
        if (req.method === 'PUT' && !action) return send(200,await store.save(id,b.baseRevision,b.scene,{source:'human',clientMutationId:b.clientMutationId}));
        throw new DrawingError('Not found',404);
      }
      const publicRoot = fileURLToPath(new URL('../../../apps/web/dist/',import.meta.url));
      const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      let path = resolve(publicRoot,relative || 'index.html');
      if (!path.startsWith(resolve(publicRoot) + '/') && path !== resolve(publicRoot,'index.html')) throw new DrawingError('Forbidden',403);
      try { if (!(await stat(path)).isFile()) throw new Error(); } catch { path = join(publicRoot,'index.html'); }
      const mime: Record<string,string> = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.woff2':'font/woff2', '.svg':'image/svg+xml', '.png':'image/png' };
      res.writeHead(200,{ 'content-type':mime[extname(path)] ?? 'application/octet-stream', 'x-content-type-options':'nosniff', 'referrer-policy':'no-referrer', 'cache-control':'no-store' }); res.end(await readFile(path));
    } catch (error) { send(error instanceof DrawingError ? error.status : 500,{ error: error instanceof Error ? error.message : 'Unexpected error',...(error instanceof DrawingError && error.details ? {conflict:error.details} : {}) }); }
  });
  server.on('upgrade',(req,socket,head) => {
    const protocols = req.headers['sec-websocket-protocol']?.split(',').map(s => s.trim()) ?? [];
    if (req.url !== '/api/events' || req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin) || !protocols.includes('clawdraw') || !protocols.includes(token)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
    sockets.handleUpgrade(req,socket,head,ws => { ws.on('error',() => {}); sockets.emit('connection',ws,req); });
  });
  const shutdown = () => { unsubscribe(); unsubscribeSessions(); void sessions.shutdown(); for (const socket of sockets.clients) socket.terminate(); sockets.close(); };
  // Node's HTTP close waits for upgraded sockets; terminate them before closing.
  const close = server.close.bind(server);
  server.close = ((callback?: (error?: Error) => void) => { void sessions.shutdown().then(()=>{shutdown();close(callback);},error=>{shutdown();close(()=>callback?.(error));});return server; }) as typeof server.close;
  await new Promise<void>((resolve,reject) => { server.once('error',reject); server.listen(port,'127.0.0.1',resolve); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No server address');
  origin = `http://127.0.0.1:${address.port}`;
  const discovery = join(store.root,'.clawdraw','daemon.json');
  await atomicWrite(discovery,JSON.stringify({origin,token,pid:process.pid}));
  server.on('close',() => { void readFile(discovery,'utf8').then(data => { if (JSON.parse(data).token === token) return rm(discovery,{force:true}); }).catch(() => {}); });
  return { server, store, sessions, origin, token, url: `${origin}/#token=${token}` };
}
