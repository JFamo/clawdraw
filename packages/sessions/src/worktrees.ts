import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,lstat,realpath,writeFile,readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join,relative,isAbsolute,sep,dirname} from 'node:path';
import {DrawingError} from '../../core/src/index.ts';
const exec=promisify(execFile);
const inside=(root:string,path:string)=>{const rel=relative(root,path);return !isAbsolute(rel)&&rel!=='..'&&!rel.startsWith(`..${sep}`);};
export async function containedDirectory(root:string,path:string):Promise<string>{
 const canonical=await realpath(root);let cursor=path;
 for(;;){try{const actual=await realpath(cursor);if(!inside(canonical,actual))throw new DrawingError('Working directory must be inside workspace');break;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;const parent=dirname(cursor);if(parent===cursor)throw e;cursor=parent;}}
 return path;
}
export class Worktrees {
 constructor(private root:string){}
 private git(cwd:string,args:string[]){return exec('git',['-C',cwd,...args],{shell:false,timeout:30000,maxBuffer:4*1024*1024});}
 private async base(){const path=join(this.root,'.clawdraw','worktrees');await containedDirectory(this.root,path);await mkdir(path,{recursive:true});if((await lstat(path)).isSymbolicLink())throw new DrawingError('Managed worktree directory must not be a symlink');await containedDirectory(this.root,path);return realpath(path);}
 async create(id:string,cwd:string){
  if(!/^[a-f0-9-]{36}$/.test(id))throw new DrawingError('Invalid managed worktree identity');
  const base=await this.base(),path=join(base,id),branch=`clawdraw/${id}`;
  const top=(await this.git(cwd,['rev-parse','--show-toplevel'])).stdout.trim();
  if(await realpath(top)!==await realpath(this.root))throw new DrawingError('Worktree source must be the workspace repository');
  if(await realpath(cwd)!==await realpath(top))throw new DrawingError('Worktree sessions require the repository root as cwd');
  try{await lstat(path);throw new DrawingError('Managed worktree path already exists',409);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  await this.git(top,['worktree','add','-b',branch,'--',path,'HEAD']);const ownership=randomUUID(),gitdir=(await this.git(path,['rev-parse','--absolute-git-dir'])).stdout.trim();await writeFile(join(gitdir,'clawdraw-owner'),ownership,{flag:'wx',mode:0o600});return {path,branch,ownership};
 }
 async cleanup(id:string,path:string,branch:string,ownership:string){
  if(!/^[a-f0-9-]{36}$/.test(id))throw new DrawingError('Not a managed worktree',409);
  const expected=join(await this.base(),id);if(path!==expected||branch!==`clawdraw/${id}`)throw new DrawingError('Not a managed worktree',409);
  await containedDirectory(this.root,path);
  const entries=(await this.git(this.root,['worktree','list','--porcelain'])).stdout.split('\n\n');
  const entry=entries.find(e=>e.split('\n').includes(`worktree ${path}`));
  if(!entry){try{await lstat(path);throw new DrawingError('Unregistered worktree path exists; inspect manually',409);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}return;}
  if(!entry.split('\n').includes(`branch refs/heads/${branch}`))throw new DrawingError('Worktree branch changed; inspect manually',409);
  const gitdir=(await this.git(path,['rev-parse','--absolute-git-dir'])).stdout.trim();try{if(await readFile(join(gitdir,'clawdraw-owner'),'utf8')!==ownership)throw new Error();}catch{throw new DrawingError('Worktree ownership changed; inspect manually',409);}
  if((await this.git(path,['status','--porcelain','--untracked-files=all'])).stdout.trim())throw new DrawingError('Worktree has uncommitted files',409);
  try{await this.git(this.root,['merge-base','--is-ancestor',branch,'HEAD']);}catch{throw new DrawingError('Worktree has unmerged commits; merge before cleanup',409);}
  await this.git(this.root,['worktree','remove','--',path]); // No force; retain the branch and every commit.
 }
}
