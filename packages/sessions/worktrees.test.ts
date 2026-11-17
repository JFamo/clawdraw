import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile,symlink,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {DrawingStore} from '../storage/src/index.ts';
import {SessionManager,FakeAdapter} from './src/index.ts';
const exec=promisify(execFile);
test('concurrent managed worktrees persist isolated cwd; cleanup retains branches and refuses dirty/unmerged paths',async()=>{
 const root=await mkdtemp(join(tmpdir(),'clawdraw-worktrees-'));const git=(...args:string[])=>exec('git',['-C',root,...args]);let m:SessionManager|undefined;
 try{await git('init');await git('config','user.email','test@example.invalid');await git('config','user.name','Test');await writeFile(join(root,'file'),'initial');await git('add','file');await git('commit','-m','initial');const store=new DrawingStore(root);await store.init();m=new SessionManager(store);await m.init();
 await mkdir(join(root,'nested'));await assert.rejects(()=>m!.start({provider:'claude',workspaceMode:'worktree',cwd:'nested'}),/repository root/);
 const sessions=await Promise.all(['claude','codex','claude','codex'].map(provider=>m!.start({provider:provider as 'claude'|'codex',workspaceMode:'worktree'})));
 assert.equal(new Set(sessions.map(s=>s.cwd)).size,4);assert.equal(new Set(sessions.map(s=>s.managedWorktree!.branch)).size,4);
 const s=sessions[0]!;await assert.rejects(()=>m!.forget(s.id),/Clean managed/);await m.close(s.id);await writeFile(join(s.cwd,'untracked'),'keep');await assert.rejects(()=>m!.cleanupWorktree(s.id),/uncommitted/);await rm(join(s.cwd,'untracked'));
 await exec('git',['-C',s.cwd,'commit','--allow-empty','-m','unmerged']);await assert.rejects(()=>m!.cleanupWorktree(s.id),/unmerged/);await git('merge','--ff-only',s.managedWorktree!.branch);await m.cleanupWorktree(s.id);await m.cleanupWorktree(s.id);assert.ok(m.timeline(s.id).some(e=>e.type==='session_created'));await git('show-ref','--verify',`refs/heads/${s.managedWorktree!.branch}`);await m.forget(s.id);assert.deepEqual(m.timeline(s.id),[]);
 await m.shutdown();const next=new SessionManager(store);await next.init();assert.equal(next.get(sessions[1]!.id).cwd,sessions[1]!.cwd);await next.connect(sessions[1]!.id);await next.shutdown();
 const replaced=sessions[2]!;await m.close(replaced.id);await exec('git',['-C',replaced.cwd,'worktree','remove',replaced.cwd]);await git('worktree','add',replaced.cwd,replaced.managedWorktree!.branch);await assert.rejects(()=>m!.cleanupWorktree(replaced.id),/ownership changed/);assert.equal(await readFile(join(replaced.cwd,'file'),'utf8'),'initial');
 const pruned=sessions[3]!;await m.close(pruned.id);await rm(pruned.cwd,{recursive:true});await git('worktree','prune');await m.cleanupWorktree(pruned.id);await git('show-ref','--verify',`refs/heads/${pruned.managedWorktree!.branch}`);
 }finally{await m?.shutdown();await rm(root,{recursive:true,force:true});}
});
test('shared cwd and worktree roots reject symlink escapes without touching external paths',async()=>{
 const root=await mkdtemp(join(tmpdir(),'clawdraw-containment-')),outside=await mkdtemp(join(tmpdir(),'clawdraw-outside-'));
 try{const store=new DrawingStore(root);await store.init();await symlink(outside,join(root,'escape'));const m=new SessionManager(store);await assert.rejects(()=>m.start({provider:'claude',cwd:'escape/child'}),/inside workspace/);await symlink(outside,join(root,'.clawdraw/worktrees'));await assert.rejects(()=>m.start({provider:'codex',workspaceMode:'worktree'}),/inside workspace|symlink/);await writeFile(join(outside,'sentinel'),'safe');assert.equal(await readFile(join(outside,'sentinel'),'utf8'),'safe');}finally{await rm(root,{recursive:true,force:true});await rm(outside,{recursive:true,force:true});}
});
