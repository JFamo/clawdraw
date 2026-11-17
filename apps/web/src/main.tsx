import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Excalidraw, restore, serializeAsJSON, CaptureUpdateAction } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { Drawing, DrawingRecord, Scene } from '../../../packages/core/src/index.ts';
import type { DrawingEvent } from '../../../packages/protocol/src/index.ts';
import '@excalidraw/excalidraw/index.css';
import './style.css';
import { Sessions } from './Sessions.tsx';

const params = new URLSearchParams(location.hash.slice(1));
const token = params.get('token') ?? sessionStorage.getItem('clawdraw-token') ?? '';
sessionStorage.setItem('clawdraw-token',token);
history.replaceState(null,'',`/#drawing=${params.get('drawing') ?? ''}`);
async function request<T>(path = '',method = 'GET',body?: unknown): Promise<T> {
  const response = await fetch(`/api/drawings${path}`,{ method, headers:{ authorization:`Bearer ${token}`, 'content-type':'application/json' }, body:body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error); return result as T;
}
function App() {
  const [drawings,setDrawings] = useState<DrawingRecord[]>([]); const [drawing,setDrawing] = useState<Drawing>(); const [status,setStatus] = useState('Loading…');
  const active = useRef<Drawing | undefined>(undefined); const pending = useRef<Scene | undefined>(undefined); const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined); const saving = useRef(false); const api = useRef<ExcalidrawImperativeAPI | undefined>(undefined);
  const fingerprint = useRef('');
  const selectionFingerprint = useRef('');
  const ownMutations = useRef(new Set<string>()); const externalPending = useRef(false);
  async function refresh() { const list = await request<DrawingRecord[]>(); setDrawings(list); return list; }
  async function load(id: string) {
    if (pending.current || saving.current) { alert('Wait for your drawing to finish saving before switching.'); return; }
    const next = await request<Drawing>(`/${id}`);
    const restored = restore(next.scene as unknown as Parameters<typeof restore>[0], null, null);
    // Use the same restored scene and serializer as onChange, including Excalidraw defaults.
    const scene = JSON.parse(serializeAsJSON(restored.elements, restored.appState, restored.files, 'local')) as Scene;
    active.current = next; fingerprint.current = JSON.stringify(scene); setDrawing({ ...next, scene }); setStatus('Saved');
    history.replaceState(null,'',`/#drawing=${id}`);
  }
  async function save() {
    if (saving.current || !pending.current || !active.current) return;
    saving.current = true; const scene = pending.current; pending.current = undefined; const before = active.current; setStatus('Saving…');
    try {
      const clientMutationId = crypto.randomUUID(); ownMutations.current.add(clientMutationId);
      if (ownMutations.current.size > 100) ownMutations.current.delete(ownMutations.current.values().next().value!);
      const next = await request<Drawing>(`/${before.record.id}`,'PUT',{ baseRevision:before.record.revision,scene,clientMutationId });
      active.current = next; setStatus(pending.current ? 'Unsaved changes' : 'Saved'); await refresh();
    } catch (error) { pending.current = pending.current ?? scene; setStatus(`Save failed: ${(error as Error).message}`); }
    finally { saving.current = false; }
    if (pending.current && active.current !== before) void save();
    else if (!pending.current && externalPending.current) { externalPending.current = false; void syncExternal(); }
  }
  async function syncExternal(event?: DrawingEvent) {
    const before = active.current; if (!before || (event && event.drawingId !== before.record.id)) return;
    if (event && (ownMutations.current.has(event.clientMutationId) || event.revision === before.record.revision)) return;
    if (pending.current || saving.current) { externalPending.current = true; setStatus('External change received; your local edits are retained.'); return; }
    try {
      const next = await request<Drawing>(`/${before.record.id}`);
      if (active.current !== before || pending.current || saving.current) { externalPending.current = true; return; }
      if (next.record.revision === before.record.revision) return;
      const restored = restore(next.scene as unknown as Parameters<typeof restore>[0],null,null);
      const currentApi = api.current;
      if (!currentApi) { await load(next.record.id); return; }
      // Match onChange before applying, so external changes do not autosave.
      fingerprint.current = JSON.stringify(JSON.parse(serializeAsJSON(restored.elements,{...currentApi.getAppState(),...restored.appState},restored.files,'local')));
      active.current = next;
      currentApi.addFiles(Object.values(restored.files));
      currentApi.updateScene({elements:restored.elements,appState:restored.appState,captureUpdate:CaptureUpdateAction.NEVER});
      setDrawing(next); setStatus(event ? `Updated by ${event.sourceSessionId ?? event.source}` : 'Saved · synchronized'); await refresh();
    } catch (error) { setStatus(`Live update failed: ${(error as Error).message}`); }
  }
  useEffect(() => { void refresh().then(async list => { const id = params.get('drawing'); if (id || list[0]) await load(id ?? list[0]!.id); else setStatus('Create your first drawing'); }).catch(e => setStatus(e.message));
    const unload = (event: BeforeUnloadEvent) => { if (pending.current || saving.current) { event.preventDefault(); event.returnValue = ''; } }; window.addEventListener('beforeunload',unload); return () => window.removeEventListener('beforeunload',unload);
  },[]);
  useEffect(() => {
    let stopped = false; let retry: ReturnType<typeof setTimeout> | undefined; let socket: WebSocket;
    function connect() {
      socket = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/events`,['clawdraw',token]);
      socket.onopen = () => { void syncExternal(); void refresh(); };
      socket.onmessage = message => { const event = JSON.parse(String(message.data)) as DrawingEvent; if (event.type === 'drawing.saved') { void refresh(); void syncExternal(event); } };
      socket.onclose = () => { if (!stopped) retry = setTimeout(connect,1500); };
    }
    connect(); return () => { stopped = true; clearTimeout(retry); socket.close(); };
  },[]);
  async function run(fn: () => Promise<unknown>) { try { if (pending.current || saving.current) throw new Error('Finish saving first. If saving failed, export your local changes before reloading.'); await fn(); } catch(e) { setStatus((e as Error).message); } }
  async function create(scene?: unknown) { const title = prompt('Drawing name', 'Untitled'); if (!title) return; const next = await request<Drawing>('','POST',{ title,scene }); await refresh(); await load(next.record.id); }
  function download() { if (!active.current) return; const scene = pending.current ?? active.current.scene; const url = URL.createObjectURL(new Blob([JSON.stringify(scene,null,2)],{type:'application/json'})); const a = document.createElement('a'); a.href = url; a.download = `${active.current.record.slug}.excalidraw`; a.click(); URL.revokeObjectURL(url); }
  return <main><aside><h1>Clawdraw</h1><p className="subtitle">Your local drawing workspace</p><button onClick={() => void run(() => create())}>+ New drawing</button><label className="import">Import .excalidraw<input type="file" accept=".excalidraw,application/json" onChange={e => { const file = e.target.files?.[0]; if (file) void run(async () => create(JSON.parse(await file.text()))); e.target.value = ''; }}/></label><nav>{drawings.map(r => <button className={drawing?.record.id === r.id ? 'selected' : ''} key={r.id} onClick={() => void run(() => load(r.id))}>{r.title}</button>)}</nav><p className="local">Stored in this workspace.<br/>No account required.</p></aside><section><header><strong>{drawing?.record.title ?? 'Welcome'}</strong><span role="status">{status}</span><button disabled={!pending.current} onClick={() => void save()}>Retry save</button><button onClick={download} disabled={!drawing}>Export</button><button disabled={!drawing} onClick={() => void run(async () => { const title = prompt('Rename drawing',active.current?.record.title); if (title && active.current) { await request(`/${active.current.record.id}`,'PATCH',{title}); await refresh(); await load(active.current.record.id); } })}>Rename</button><button disabled={!drawing} onClick={() => void run(async () => { const d = await request<Drawing>(`/${active.current!.record.id}/duplicate`,'POST',{}); await refresh(); await load(d.record.id); })}>Duplicate</button><button disabled={!drawing} onClick={() => void run(async () => { if (!confirm('Move this drawing to the local trash?')) return; await request(`/${active.current!.record.id}`,'DELETE'); pending.current = undefined; active.current = undefined; setDrawing(undefined); const list = await refresh(); if (list[0]) await load(list[0].id); })}>Delete</button><button disabled={!drawing} onClick={() => void run(async () => { const revisions = await request<string[]>(`/${active.current!.record.id}/history`); const revision = prompt(`Restore a revision (latest first):\n${revisions.map(r => r.split('-')[0]).join(', ')}`); const match = revisions.find(r => r.split('-')[0] === revision); if (match) { await request(`/${active.current!.record.id}/restore`,'POST',{baseRevision:active.current!.record.revision,revision:match}); await load(active.current!.record.id); } })}>History</button></header><div className="canvas">{drawing ? <Excalidraw key={drawing.record.id} excalidrawAPI={value => { api.current = value; }} initialData={drawing.scene as unknown as React.ComponentProps<typeof Excalidraw>['initialData']} onChange={(elements,appState,files) => {
    const elementIds=Object.keys(appState.selectedElementIds).filter(id=>appState.selectedElementIds[id]);const selectionKey=JSON.stringify([drawing.record.id,elementIds]);if(selectionKey!==selectionFingerprint.current){selectionFingerprint.current=selectionKey;void request(`/${drawing.record.id}/selection`,'PUT',{elementIds}).catch(()=>{});}
    const scene = JSON.parse(serializeAsJSON(elements,appState,files,'local')) as Scene;
    const serialized = JSON.stringify(scene); if (serialized === fingerprint.current) return;
    fingerprint.current = serialized; pending.current = scene; setStatus('Unsaved changes'); clearTimeout(timer.current); timer.current = setTimeout(() => void save(),650);
  }}/> : <div className="empty">Create or select a drawing to get started.</div>}</div></section><Sessions token={token} drawings={drawings}/></main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
