import { mkdir, readFile, writeFile, rename, readdir, rm, lstat, appendFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DrawingError, emptyScene, validateScene, validateMutation, applyOperations, diffScenes, type Drawing, type DrawingRecord, type Scene } from '../../core/src/index.ts';
import type { DrawingEvent, DrawingMutation, MutationSource, DrawingConflict } from '../../protocol/src/index.ts';

export async function atomicWrite(path: string, data: string) {
  const temp = `${path}.${randomUUID()}.tmp`;
  const handle = await import('node:fs/promises').then(f => f.open(temp, 'wx', 0o600));
  try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
  await rename(temp, path);
}
export class DrawingStore {
  readonly root: string;
  private queues = new Map<string,Promise<unknown>>();
  private listeners = new Set<(event: DrawingEvent) => void>();
  subscribe(listener: (event: DrawingEvent) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  constructor(root: string) { this.root = resolve(root); }
  private exclusive<T>(fn: () => Promise<T>, key = 'workspace'): Promise<T> {
    const result = (this.queues.get(key) ?? Promise.resolve()).then(async () => {
      const lock = join(this.root,'.clawdraw',key === 'workspace' ? 'write.lock' : `locks/${key}.lock`);
      try { await writeFile(lock,String(process.pid),{flag:'wx'}); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new DrawingError('Workspace is busy. Retry; after an unclean shutdown remove .clawdraw/write.lock only when no Clawdraw process is running.',409); throw error; }
      try { return await fn(); } finally { await rm(lock,{force:true}); }
    });
    const settled = result.catch(() => {}); this.queues.set(key,settled); void settled.then(() => { if (this.queues.get(key) === settled) this.queues.delete(key); }); return result;
  }
  async init() {
    for (const name of ['drawings', '.clawdraw', '.clawdraw/history', '.clawdraw/trash', '.clawdraw/quarantine', '.clawdraw/events', '.clawdraw/locks']) {
      const path = join(this.root, name); await mkdir(path, { recursive: true });
      if ((await lstat(path)).isSymbolicLink()) throw new DrawingError('Workspace directories must not be symlinks');
    }
    try {const config=JSON.parse(await this.safeRead(join(this.root,'clawdraw.json')));if(config.version!==1)throw new DrawingError('Unsupported workspace version; upgrade Clawdraw',409);}
    catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')await atomicWrite(join(this.root,'clawdraw.json'),JSON.stringify({version:1}));else throw e;}
  }
  private async records(): Promise<DrawingRecord[]> {
    const names = await readdir(join(this.root, 'drawings'));
    return Promise.all(names.filter(n => n.endsWith('.clawdraw.json')).map(async n => {
      const path = join(this.root, 'drawings', n);
      if ((await lstat(path)).isSymbolicLink()) throw new DrawingError('Sidecars must not be symlinks');
      const r = JSON.parse(await readFile(path, 'utf8')) as DrawingRecord;
      if (!r||!/^[a-z0-9-]+$/.test(r.slug) || !/^[a-f0-9-]{36}$/.test(r.id)||!Number.isSafeInteger(r.revisionSequence)||r.revisionSequence<1||typeof r.revision!=='string'||!new RegExp(`^${r.revisionSequence}-[a-f0-9]{64}$`).test(r.revision)||typeof r.title!=='string'||!r.title.trim()||r.title.length>200||!['createdAt','updatedAt'].every(k=>typeof r[k as keyof DrawingRecord]==='string'&&Number.isFinite(Date.parse(r[k as keyof DrawingRecord] as string)))||r.canonicalPath!==`drawings/${r.slug}.excalidraw`) throw new DrawingError('Invalid drawing metadata; preserve sidecar and restore from backup',500);
      return r;
    }));
  }
  async list() { return (await this.records()).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)); }
  private async record(id: string) { const r = (await this.records()).find(r => r.id === id || r.slug === id); if (!r) throw new DrawingError('Drawing not found', 404); return r; }
  private path(r: DrawingRecord) { return join(this.root, 'drawings', `${r.slug}.excalidraw`); }
  private sidecar(r: DrawingRecord) { return join(this.root, 'drawings', `${r.slug}.clawdraw.json`); }
  private async safeRead(path: string) { if ((await lstat(path)).isSymbolicLink()) throw new DrawingError('Drawing files must not be symlinks'); return readFile(path, 'utf8'); }
  async get(id: string): Promise<Drawing> { const r = await this.record(id); return this.exclusive(() => this.readDrawing(r.id),r.id); }
  private async readDrawing(id: string): Promise<Drawing> {
    const record = await this.record(id);
    try {
      const scene = validateScene(JSON.parse(await this.safeRead(this.path(record))));
      const hash = createHash('sha256').update(JSON.stringify(scene)).digest('hex');
      if (!record.revision.endsWith(hash)) throw new Error('Uncommitted or external file change');
      return { record, scene };
    } catch (error) {
      if (error instanceof DrawingError && error.message.includes('symlink')) throw error;
      const scene = validateScene(JSON.parse(await this.safeRead(join(this.root, '.clawdraw/history', record.id, `${record.revision}.excalidraw`))));
      if(!record.revision.endsWith(createHash('sha256').update(JSON.stringify(scene)).digest('hex')))throw new DrawingError('Recovery snapshot is corrupt; preserve files and restore from backup',500);
      try { await rename(this.path(record), join(this.root, '.clawdraw/quarantine', `${record.id}-${Date.now()}.excalidraw`)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
      await atomicWrite(this.path(record), JSON.stringify(scene, null, 2));
      return { record, scene };
    }
  }
  create(title: string, scene: unknown = emptyScene(), attribution: Partial<MutationSource> & {clientMutationId?:string} = {}) { return this.exclusive(async () => {
    title = this.title(title); const id = randomUUID();
    const slug = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0,60) || 'drawing'}-${id.slice(0,8)}`;
    const now = new Date().toISOString();
    const record: DrawingRecord = { id, slug, title, revision: '', revisionSequence: 0, createdAt: now, updatedAt: now, canonicalPath: `drawings/${slug}.excalidraw` };
    return this.commit(record, validateScene(scene), {...attribution,source:attribution.source ?? 'import',clientMutationId:attribution.clientMutationId ?? randomUUID()});
  }); }
  private title(title: string) { if (typeof title !== 'string' || !title.trim() || title.length > 200) throw new DrawingError('Title must contain 1–200 characters'); return title.trim(); }
  async save(id: string, base: string, scene: unknown, attribution: Partial<MutationSource> & {clientMutationId?:string} = {}) { const r = await this.record(id); return this.exclusive(async () => {
    const current = await this.readDrawing(id); if (current.record.revision !== base) await this.conflict(current,base);
    return this.commit(current.record, validateScene(scene), {...attribution,source:attribution.source ?? 'human',clientMutationId:attribution.clientMutationId ?? randomUUID()},current.scene);
  },r.id); }
  private async snapshot(record: DrawingRecord, revision: string): Promise<Scene> {
    if (!/^[1-9][0-9]*-[a-f0-9]{64}$/.test(revision)) throw new DrawingError('Revision not found',404);
    try { return validateScene(JSON.parse(await this.safeRead(join(this.root,'.clawdraw/history',record.id,`${revision}.excalidraw`)))); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new DrawingError('Revision not found',404); throw e; }
  }
  async changes(id: string, from: string, to?: string) { const r = await this.record(id); return this.exclusive(async () => {
    const current = await this.readDrawing(id); const target = to ?? current.record.revision;
    return {drawingId:current.record.id,fromRevision:from,toRevision:target,...diffScenes(await this.snapshot(current.record,from),await this.snapshot(current.record,target))};
  },r.id); }
  private async conflict(current: Drawing, base: string, ids?: string[], properties?: string[]): Promise<never> {
    const changes = diffScenes(await this.snapshot(current.record,base),current.scene);
    const details: DrawingConflict = {code:'revision_conflict',baseRevision:base,currentRevision:current.record.revision,conflictingElementIds:ids ?? [...changes.added,...changes.updated,...changes.deleted],conflictingProperties:properties ?? [...changes.properties,...changes.files.map(k => `files.${k}`)],changes};
    throw new DrawingError('Drawing changed. Reload before saving; your local work is retained.',409,details);
  }
  async apply(input: DrawingMutation | unknown) { const mutation = validateMutation(input); const r = await this.record(mutation.drawingId); return this.exclusive(async () => {
    const current = await this.readDrawing(mutation.drawingId); const base = await this.snapshot(current.record,mutation.baseRevision);
    const proposed = applyOperations(base,mutation.operations);
    if (current.record.revision !== mutation.baseRevision) {
      const since = diffScenes(base,current.scene), ours = diffScenes(base,proposed);
      const touched = new Set([...ours.added,...ours.updated,...ours.deleted]);
      const conflicts = [...since.added,...since.updated,...since.deleted].filter(id => touched.has(id));
      const touchedProperties = new Set([...ours.properties,...mutation.operations.flatMap(op => op.type === 'set_drawing_properties' ? Object.keys(op.properties) : [])]);
      const properties = since.properties.filter(k => touchedProperties.has(k));
      const replace = mutation.operations.some(op => op.type === 'replace_scene');
      if (replace || conflicts.length || properties.length || since.files.some(k => ours.files.includes(k))) await this.conflict(current,mutation.baseRevision,conflicts,properties);
    }
    return this.commit(current.record,applyOperations(current.scene,mutation.operations),{source:mutation.source ?? (mutation.sourceSessionId ? 'session' : 'cli'),sourceSessionId:mutation.sourceSessionId,provider:mutation.provider,providerSessionId:mutation.providerSessionId,clientMutationId:mutation.clientMutationId},current.scene);
  },r.id); }
  private async commit(previous: DrawingRecord, scene: Scene, attribution: MutationSource & {clientMutationId:string}, before: Scene = emptyScene()): Promise<Drawing> {
    const hash = createHash('sha256').update(JSON.stringify(scene)).digest('hex');
    if (previous.revision.endsWith(hash)) return { record: previous, scene };
    const sequence = previous.revisionSequence + 1;
    const record = { ...previous, revision: `${sequence}-${hash}`, revisionSequence: sequence, updatedAt: new Date().toISOString() };
    const directory = join(this.root, '.clawdraw/history', record.id); await mkdir(directory, { recursive: true });
    const data = JSON.stringify(scene, null, 2);
    await atomicWrite(join(directory, `${record.revision}.excalidraw`), data);
    await atomicWrite(this.path(record), data);
    await atomicWrite(this.sidecar(record), JSON.stringify(record, null, 2));
    const event: DrawingEvent = {eventId:randomUUID(),timestamp:record.updatedAt,type:'drawing.saved',drawingId:record.id,revision:record.revision,parentRevision:previous.revision || null,...attribution,changes:diffScenes(before,scene)};
    await appendFile(join(this.root,'.clawdraw/events/drawings.jsonl'),JSON.stringify(event)+'\n',{mode:0o600});
    for (const listener of this.listeners) { try { listener(event); } catch {} }
    return { record, scene };
  }
  async rename(id: string, title: string) { const record = await this.record(id); return this.exclusive(async () => { const r = await this.record(id); r.title = this.title(title); r.updatedAt = new Date().toISOString(); await atomicWrite(this.sidecar(r), JSON.stringify(r, null, 2)); return r; },record.id); }
  async duplicate(id: string, title?: string) { const d = await this.get(id); return this.create(title ?? `${d.record.title} copy`, d.scene); }
  async delete(id: string) { const record = await this.record(id); return this.exclusive(async () => { const r = await this.record(id); const dir = join(this.root, '.clawdraw/trash', `${r.id}-${Date.now()}`); await mkdir(dir); await rename(this.sidecar(r), join(dir, `${r.slug}.clawdraw.json`)); await rename(this.path(r), join(dir, `${r.slug}.excalidraw`)); },record.id); }
  async history(id: string) { const r = await this.record(id); return (await readdir(join(this.root, '.clawdraw/history', r.id))).filter(n => n.endsWith('.excalidraw')).map(n => n.slice(0,-11)).sort((a,b) => parseInt(b)-parseInt(a)); }
  async restore(id: string, base: string, revision: string) { const r = await this.record(id); if (!(await this.history(id)).includes(revision)) throw new DrawingError('Revision not found',404); const scene = JSON.parse(await this.safeRead(join(this.root,'.clawdraw/history',r.id,`${revision}.excalidraw`))); return this.save(id,base,scene,{source:'filesystem'}); }
}
