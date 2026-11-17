import { mkdir, readFile, writeFile, rename, readdir, rm, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DrawingError, emptyScene, validateScene, type Drawing, type DrawingRecord, type Scene } from '../../core/src/index.ts';

export async function atomicWrite(path: string, data: string) {
  const temp = `${path}.${randomUUID()}.tmp`;
  const handle = await import('node:fs/promises').then(f => f.open(temp, 'wx', 0o600));
  try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
  await rename(temp, path);
}
export class DrawingStore {
  readonly root: string;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(root: string) { this.root = resolve(root); }
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      const lock = join(this.root,'.clawdraw','write.lock');
      try { await writeFile(lock,String(process.pid),{flag:'wx'}); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new DrawingError('Workspace is busy. Retry; after an unclean shutdown remove .clawdraw/write.lock only when no Clawdraw process is running.',409); throw error; }
      try { return await fn(); } finally { await rm(lock,{force:true}); }
    });
    this.queue = result.catch(() => {}); return result;
  }
  async init() {
    for (const name of ['drawings', '.clawdraw', '.clawdraw/history', '.clawdraw/trash', '.clawdraw/quarantine']) {
      const path = join(this.root, name); await mkdir(path, { recursive: true });
      if ((await lstat(path)).isSymbolicLink()) throw new DrawingError('Workspace directories must not be symlinks');
    }
    try { await readFile(join(this.root, 'clawdraw.json')); } catch { await atomicWrite(join(this.root, 'clawdraw.json'), JSON.stringify({ version: 1 })); }
  }
  private async records(): Promise<DrawingRecord[]> {
    const names = await readdir(join(this.root, 'drawings'));
    return Promise.all(names.filter(n => n.endsWith('.clawdraw.json')).map(async n => {
      const path = join(this.root, 'drawings', n);
      if ((await lstat(path)).isSymbolicLink()) throw new DrawingError('Sidecars must not be symlinks');
      const r = JSON.parse(await readFile(path, 'utf8')) as DrawingRecord;
      if (!/^[a-z0-9-]+$/.test(r.slug) || !/^[a-f0-9-]+$/.test(r.id)) throw new DrawingError('Invalid drawing metadata');
      return r;
    }));
  }
  async list() { return (await this.records()).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)); }
  private async record(id: string) { const r = (await this.records()).find(r => r.id === id || r.slug === id); if (!r) throw new DrawingError('Drawing not found', 404); return r; }
  private path(r: DrawingRecord) { return join(this.root, 'drawings', `${r.slug}.excalidraw`); }
  private sidecar(r: DrawingRecord) { return join(this.root, 'drawings', `${r.slug}.clawdraw.json`); }
  private async safeRead(path: string) { if ((await lstat(path)).isSymbolicLink()) throw new DrawingError('Drawing files must not be symlinks'); return readFile(path, 'utf8'); }
  get(id: string): Promise<Drawing> { return this.exclusive(() => this.readDrawing(id)); }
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
      try { await rename(this.path(record), join(this.root, '.clawdraw/quarantine', `${record.id}-${Date.now()}.excalidraw`)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
      await atomicWrite(this.path(record), JSON.stringify(scene, null, 2));
      return { record, scene };
    }
  }
  create(title: string, scene: unknown = emptyScene()) { return this.exclusive(async () => {
    title = this.title(title); const id = randomUUID();
    const slug = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0,60) || 'drawing'}-${id.slice(0,8)}`;
    const now = new Date().toISOString();
    const record: DrawingRecord = { id, slug, title, revision: '', revisionSequence: 0, createdAt: now, updatedAt: now, canonicalPath: `drawings/${slug}.excalidraw` };
    return this.commit(record, validateScene(scene));
  }); }
  private title(title: string) { if (typeof title !== 'string' || !title.trim() || title.length > 200) throw new DrawingError('Title must contain 1–200 characters'); return title.trim(); }
  save(id: string, base: string, scene: unknown) { return this.exclusive(async () => {
    const current = await this.readDrawing(id); if (current.record.revision !== base) throw new DrawingError('Drawing changed. Reload before saving; your local work is retained.', 409);
    return this.commit(current.record, validateScene(scene));
  }); }
  private async commit(previous: DrawingRecord, scene: Scene): Promise<Drawing> {
    const hash = createHash('sha256').update(JSON.stringify(scene)).digest('hex');
    if (previous.revision.endsWith(hash)) return { record: previous, scene };
    const sequence = previous.revisionSequence + 1;
    const record = { ...previous, revision: `${sequence}-${hash}`, revisionSequence: sequence, updatedAt: new Date().toISOString() };
    const directory = join(this.root, '.clawdraw/history', record.id); await mkdir(directory, { recursive: true });
    const data = JSON.stringify(scene, null, 2);
    await atomicWrite(join(directory, `${record.revision}.excalidraw`), data);
    await atomicWrite(this.path(record), data);
    await atomicWrite(this.sidecar(record), JSON.stringify(record, null, 2));
    return { record, scene };
  }
  rename(id: string, title: string) { return this.exclusive(async () => { const r = await this.record(id); r.title = this.title(title); r.updatedAt = new Date().toISOString(); await atomicWrite(this.sidecar(r), JSON.stringify(r, null, 2)); return r; }); }
  async duplicate(id: string, title?: string) { const d = await this.get(id); return this.create(title ?? `${d.record.title} copy`, d.scene); }
  delete(id: string) { return this.exclusive(async () => { const r = await this.record(id); const dir = join(this.root, '.clawdraw/trash', `${r.id}-${Date.now()}`); await mkdir(dir); await rename(this.sidecar(r), join(dir, `${r.slug}.clawdraw.json`)); await rename(this.path(r), join(dir, `${r.slug}.excalidraw`)); }); }
  async history(id: string) { const r = await this.record(id); return (await readdir(join(this.root, '.clawdraw/history', r.id))).filter(n => n.endsWith('.excalidraw')).map(n => n.slice(0,-11)).sort((a,b) => parseInt(b)-parseInt(a)); }
  async restore(id: string, base: string, revision: string) { const r = await this.record(id); if (!(await this.history(id)).includes(revision)) throw new DrawingError('Revision not found',404); const scene = JSON.parse(await this.safeRead(join(this.root,'.clawdraw/history',r.id,`${revision}.excalidraw`))); return this.save(id,base,scene); }
}
