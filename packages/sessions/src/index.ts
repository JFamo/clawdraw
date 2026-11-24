import { randomUUID } from 'node:crypto';
import { readFile, rename, realpath } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { DrawingError } from '../../core/src/index.ts';
import { atomicWrite, type DrawingStore } from '../../storage/src/index.ts';
import { validateRegistry } from './validation.ts';
import {Worktrees,containedDirectory} from './worktrees.ts';

export type Provider = 'claude' | 'codex';
export type SessionStatus = 'starting'|'idle'|'running'|'awaiting_approval'|'interrupted'|'failed'|'closed'|'unavailable';
export interface SessionCapabilities { resume:boolean; fork:boolean; streaming:boolean; steerWhileRunning:boolean; interrupt:boolean; approvals:boolean; structuredEvents:boolean; mcp:boolean }
export interface Attachment { sessionId:string; drawingId:string; role:'primary'|'reference'|'scratch'; access:'read'|'write'; lastSentRevision:string|null; attachedAt:string; autoSendAfterIdle?:boolean }
export interface AgentSession { id:string; provider:Provider; providerSessionId:string|null; title:string; cwd:string; workspaceMode:'shared'|'worktree'; status:SessionStatus; capabilities:SessionCapabilities; createdAt:string; updatedAt:string; lastActivityAt:string; archived?:boolean; managedWorktree?:{path:string;branch:string;ownership:string} }
export interface SessionEvent { eventId:string; timestamp:string; type:string; sessionId:string; provider:Provider; providerSessionId:string|null; turnId?:string; text?:string; status?:SessionStatus; approvalId?:string; [key:string]:unknown }
export interface AdapterEvent { type:string; text?:string; approvalId?:string; providerSessionId?:string; [key:string]:unknown }
export interface SessionConnection { providerSessionId:string|null }
export interface ConnectionRequest { cwd:string; workspaceRoot:string; sessionId:string }
export interface ProviderAvailability { provider:Provider; implementation:'real'|'fake'|'unavailable'; available:boolean; capabilities:SessionCapabilities|null; reason?:string }
export interface SendMessageRequest { text:string; signal:AbortSignal; drawings:unknown[] }
export interface CodingAgentAdapter { readonly provider:Provider; readonly capabilities:SessionCapabilities; detect():Promise<{available:boolean;reason?:string}>; listExistingSessions(request?:{cwd:string}):Promise<SessionConnection[]>; start(request:ConnectionRequest):Promise<SessionConnection>; connect(id:string,request?:ConnectionRequest):Promise<SessionConnection>; send(connection:SessionConnection,request:SendMessageRequest):AsyncIterable<AdapterEvent>; steer?(connection:SessionConnection,text:string):Promise<void>; interrupt(connection:SessionConnection):Promise<void>; respondToApproval(connection:SessionConnection,response:{approvalId:string; approved:boolean}):Promise<void>; fork?(connection:SessionConnection,request?:ConnectionRequest):Promise<SessionConnection>; close(connection:SessionConnection):Promise<void> }
const coalesceMessages=(events:SessionEvent[])=>{const result:SessionEvent[]=[],lastBySession=new Map<string,number>();for(const event of events){const at=lastBySession.get(event.sessionId),previous=at===undefined?undefined:result[at];if(event.type==='message'&&previous?.type==='message'&&previous.turnId===event.turnId){previous.text=(previous.text??'')+(event.text??'');previous.timestamp=event.timestamp;previous.providerSessionId=event.providerSessionId;}else{lastBySession.set(event.sessionId,result.length);result.push({...event});}}return result;};
const capabilities:SessionCapabilities = {resume:true,fork:true,streaming:true,steerWhileRunning:true,interrupt:true,approvals:true,structuredEvents:true,mcp:true};
/** Deterministic simulator: [approve] pauses; [fail] fails; each response streams three steps. */
export class FakeAdapter implements CodingAgentAdapter {
  readonly implementation='fake' as const;
  readonly capabilities = capabilities;
  private approvals = new Map<string|null,(approved:boolean)=>void>();
  private messages = new Map<string|null,SendMessageRequest>();
  constructor(readonly provider:Provider, private delay=30) {}
  async detect(){return {available:true};} async listExistingSessions(){return [];}
  async start(){return {providerSessionId:`fake-${this.provider}-${randomUUID()}`};}
  async connect(providerSessionId:string){return {providerSessionId};}
  async *send(connection:SessionConnection, request:SendMessageRequest):AsyncIterable<AdapterEvent> {
    this.messages.set(connection.providerSessionId,request);
    try {
    if(request.text.includes('[approve]')) {
      const approvalId=randomUUID(); let decide!:(approved:boolean)=>void;
      const result=new Promise<boolean>(r=>{decide=r;}); this.approvals.set(connection.providerSessionId,decide);
      const abort=()=>decide(false); request.signal.addEventListener('abort',abort,{once:true});
      try { yield {type:'approval_requested',approvalId,text:'Simulated permission to continue'}; if(!await result) { if(request.signal.aborted)return; throw new Error('Approval denied'); } }
      finally {this.approvals.delete(connection.providerSessionId);request.signal.removeEventListener('abort',abort);}
      yield {type:'approval_resolved',approvalId};
    }
    for(let i=1;i<=3;i++) { await new Promise<void>(r=>{const t=setTimeout(done,this.delay); const abort=()=>{clearTimeout(t);done();};function done(){request.signal.removeEventListener('abort',abort);r();} request.signal.addEventListener('abort',abort,{once:true});}); if(request.signal.aborted)return; if(i===2&&request.text.includes('[fail]'))throw new Error('Simulated adapter failure');yield {type:'message',text:`${this.provider} ${i}/3: ${request.text}`}; }
    } finally {this.messages.delete(connection.providerSessionId);}
  }
  async steer(connection:SessionConnection,text:string){const request=this.messages.get(connection.providerSessionId);if(!request)throw new DrawingError('Adapter has no active turn',409);request.text=text;} async interrupt(){} async respondToApproval(connection:SessionConnection,response:{approved:boolean}){this.approvals.get(connection.providerSessionId)?.(response.approved);}
  async fork(){return this.start();} async close(){}
}
export class SessionManager {
  private sessions:AgentSession[]=[]; private attachments:Attachment[]=[]; private events:SessionEvent[]=[];
  private listeners=new Set<(e:SessionEvent)=>void>(); private writes=Promise.resolve();
  private runs=new Map<string,{controller:AbortController;turnId:string}>(); private queue:{id:string;text:string}[]=[];
  private connections=new Map<string,SessionConnection>(); private pending=new Map<string,Set<string>>();
  private autoPending=new Map<string,Set<string>>();private autoTimers=new Map<string,NodeJS.Timeout>();private autoSessions=new Set<string>();private stopAuto?:()=>void;private stopped=false;
  private pendingWaves=new Map<string,Map<string,Set<string>>>();private activeWaves=new Map<string,Map<string,Set<string>>>();
  constructor(readonly store:DrawingStore, readonly adapters:CodingAgentAdapter[]=[new FakeAdapter('claude'),new FakeAdapter('codex')],readonly limits:{global:number;perProvider:Partial<Record<Provider,number>>}={global:4,perProvider:{claude:2,codex:2}}) {if(!Number.isInteger(limits.global)||limits.global<1||Object.values(limits.perProvider).some(n=>!Number.isInteger(n)||n!<1))throw new DrawingError('Concurrency limits must be positive integers');}
  async init(){
    this.stopped=false;this.stopAuto?.();this.stopAuto=this.store.subscribe(event=>{const wave=event.sourceSessionId?this.activeWaves.get(event.sourceSessionId)?.get(event.drawingId)??new Set([event.sourceSessionId]):new Set<string>();for(const a of this.attachments){if(!a.autoSendAfterIdle||a.drawingId!==event.drawingId||wave.has(a.sessionId))continue;const pending=this.autoPending.get(a.sessionId)??new Set<string>();pending.add(a.drawingId);this.autoPending.set(a.sessionId,pending);const waves=this.pendingWaves.get(a.sessionId)??new Map<string,Set<string>>();waves.set(a.drawingId,wave);this.pendingWaves.set(a.sessionId,waves);this.scheduleAuto(a.sessionId);}});
    const path=join(this.store.root,'.clawdraw/sessions.json');let raw:string;
    try{raw=await readFile(path,'utf8');}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return;throw e;}
    let data;try{data=validateRegistry(JSON.parse(raw),new Set((await this.store.list()).map(d=>d.id)));for(const s of data.sessions)await containedDirectory(this.store.root,s.cwd);}
    catch(e){const quarantine=join(this.store.root,'.clawdraw/quarantine',`sessions-${randomUUID()}.json`);await rename(path,quarantine);throw new DrawingError(`Invalid session registry quarantined at ${quarantine}`,500,{code:'INVALID_SESSION_REGISTRY',quarantine});}
    this.sessions=data.sessions;this.attachments=data.attachments;this.events=data.events;
    for(const s of this.sessions)if(['starting','running','awaiting_approval'].includes(s.status))s.status='interrupted';await this.persist();
  }
  private scheduleAuto(id:string){if(this.stopped)return;clearTimeout(this.autoTimers.get(id));this.autoTimers.set(id,setTimeout(()=>{this.autoTimers.delete(id);void this.flushAuto(id).catch(()=>{});},500));}
  private async flushAuto(id:string){const pending=this.autoPending.get(id);if(!pending?.size)return;const s=this.get(id);if(this.runs.has(id)||this.queue.some(q=>q.id===id)||s.status!=='idle'){if(s.status!=='closed')this.scheduleAuto(id);return;}this.autoPending.delete(id);const waves=this.pendingWaves.get(id)??new Map<string,Set<string>>();this.pendingWaves.delete(id);const changed=[...pending].filter(d=>!waves.get(d)?.has(id)&&this.attachments.some(a=>a.sessionId===id&&a.drawingId===d&&a.autoSendAfterIdle));if(changed.length){const active=new Map<string,Set<string>>();for(const d of changed){const wave=waves.get(d)??new Set<string>();wave.add(id);active.set(d,wave);}this.activeWaves.set(id,active);this.autoSessions.add(id);try{await this.send(id,'Review updated drawing context.');}catch(e){this.autoSessions.delete(id);this.activeWaves.delete(id);throw e;}}}
  private persist(){const data=JSON.stringify({version:1,sessions:this.sessions,attachments:this.attachments,events:this.events});const next=this.writes.then(()=>atomicWrite(join(this.store.root,'.clawdraw/sessions.json'),data));this.writes=next.catch(()=>{});return next;}
  subscribe(fn:(e:SessionEvent)=>void){this.listeners.add(fn);return ()=>{this.listeners.delete(fn);};}
  async providers():Promise<ProviderAvailability[]>{return Promise.all((['claude','codex'] as const).map(async provider=>{
    const adapter=this.adapters.find(a=>a.provider===provider);
    if(!adapter)return {provider,implementation:'unavailable' as const,available:false,capabilities:null,reason:'No adapter configured'};
    try{const availability=await adapter.detect();return {provider,implementation:adapter instanceof FakeAdapter?'fake' as const:'real' as const,available:availability.available,capabilities:{...adapter.capabilities},...(availability.reason?{reason:availability.reason}:{})};}
    catch{return {provider,implementation:adapter instanceof FakeAdapter?'fake' as const:'real' as const,available:false,capabilities:{...adapter.capabilities},reason:'Provider detection failed'};}
  }));}
  list(){return structuredClone(this.sessions);} get(id:string){const s=this.sessions.find(s=>s.id===id);if(!s)throw new DrawingError('Session not found',404);return structuredClone(s);}
  attached(id?:string){return structuredClone(this.attachments.filter(a=>!id||a.sessionId===id));}
  assertCanWrite(sessionId:string|undefined,drawingId:string){if(!sessionId||!this.sessions.some(s=>s.id===sessionId))return;const attachment=this.attachments.find(a=>a.sessionId===sessionId&&a.drawingId===drawingId);if(attachment?.access!=='write')throw new DrawingError('Session requires a write attachment for this drawing',403,{code:'DRAWING_ACCESS_DENIED',sessionId,drawingId,access:attachment?.access??'none'});}
  timeline(id?:string){return structuredClone(coalesceMessages(this.events.filter(e=>!id||e.sessionId===id)));}
  private adapter(s:AgentSession){const a=this.adapters.find(a=>a.provider===s.provider);if(!a)throw new DrawingError('Provider unavailable',409);return a;}
  private context(s:Pick<AgentSession,'id'|'cwd'>):ConnectionRequest{return {sessionId:s.id,cwd:s.cwd,workspaceRoot:this.store.root};}
  private async connection(s:AgentSession){return s.providerSessionId ? this.adapter(s).connect(s.providerSessionId,this.context(s)) : this.adapter(s).start(this.context(s));}
  async discover(provider:Provider,cwd=this.store.root){
    const [root,path]=await Promise.all([realpath(this.store.root),realpath(resolve(this.store.root,cwd))]),rel=relative(root,path);
    if(isAbsolute(rel)||rel==='..'||rel.startsWith(`..${sep}`))throw new DrawingError('Working directory must be inside workspace');
    const adapter=this.adapters.find(a=>a.provider===provider);if(!adapter)throw new DrawingError('Provider unavailable',409);
    return adapter.listExistingSessions({cwd:path});
  }
  private require(s:AgentSession,key:keyof SessionCapabilities){if(!s.capabilities[key])throw new DrawingError(`Adapter capability unavailable: ${key}`,409);}
  private async emit(id:string,type:string,details:Record<string,unknown>={}) {const s=this.sessions.find(s=>s.id===id)!;s.updatedAt=s.lastActivityAt=new Date().toISOString();const previous=[...this.events].reverse().find(event=>event.sessionId===id);let event:SessionEvent;if(type==='message'&&previous?.type==='message'&&previous.turnId===details.turnId&&typeof details.text==='string'){previous.text=(previous.text??'')+details.text;previous.timestamp=s.updatedAt;previous.providerSessionId=s.providerSessionId;event=previous;}else{event={eventId:randomUUID(),timestamp:s.updatedAt,type,sessionId:id,provider:s.provider,providerSessionId:s.providerSessionId,...details};this.events.push(event);}await this.persist();for(const fn of this.listeners)try{fn(structuredClone(event));}catch{}return event;}
  private async status(id:string,status:SessionStatus){const s=this.sessions.find(s=>s.id===id)!;s.status=status;await this.emit(id,'session_status',{status});}
  async start(input:{provider:Provider;title?:string;cwd?:string;workspaceMode?:'shared'|'worktree';providerSessionId?:string}){
    if(!['claude','codex'].includes(input.provider)||input.workspaceMode&&!['shared','worktree'].includes(input.workspaceMode))throw new DrawingError('Invalid session options');
    const cwd=resolve(this.store.root,input.cwd??'.'),rel=relative(this.store.root,cwd);if(isAbsolute(rel)||rel==='..'||rel.startsWith(`..${sep}`))throw new DrawingError('Working directory must be inside workspace');
    await containedDirectory(this.store.root,cwd);
    const a=this.adapters.find(a=>a.provider===input.provider);if(!a)throw new DrawingError('Provider unavailable',409);
    if(input.providerSessionId&&!a.capabilities.resume)throw new DrawingError('Adapter capability unavailable: resume',409);
    if(input.providerSessionId&&this.sessions.some(s=>s.provider===input.provider&&s.providerSessionId===input.providerSessionId))throw new DrawingError('Provider session already registered',409);
    const availability=await a.detect();if(!availability.available)throw new DrawingError(availability.reason??'Provider unavailable',409);
    const id=randomUUID(),managedWorktree=input.workspaceMode==='worktree'?await new Worktrees(this.store.root).create(id,cwd):undefined,context={sessionId:id,cwd:managedWorktree?.path??cwd,workspaceRoot:this.store.root};
    const now=new Date().toISOString();const s:AgentSession={id,provider:a.provider,providerSessionId:null,title:input.title?.trim()||`${a.provider} session`,cwd:context.cwd,workspaceMode:input.workspaceMode??'shared',managedWorktree,status:'starting',capabilities:{...a.capabilities},createdAt:now,updatedAt:now,lastActivityAt:now};this.sessions.push(s);await this.persist();try{const c=input.providerSessionId?await a.connect(input.providerSessionId,context):await a.start(context);s.providerSessionId=c.providerSessionId;s.status='idle';this.connections.set(s.id,c);await this.emit(s.id,'session_created');return this.get(s.id);}catch(e){await this.status(id,'failed');throw e;}
  }
  async connect(id:string){const s=this.get(id);this.require(s,'resume');if(this.runs.has(id)||this.queue.some(q=>q.id===id))throw new DrawingError('Session is busy',409);const previous=this.connections.get(id);this.connections.delete(id);if(previous)await this.adapter(s).close(previous);this.connections.set(id,await this.connection(s));await this.status(id,'idle');return this.get(id);}
  async rename(id:string,title:string){this.get(id);if(typeof title!=='string'||!title.trim()||title.length>200)throw new DrawingError('Invalid title');this.sessions.find(s=>s.id===id)!.title=title.trim();await this.emit(id,'session_renamed');return this.get(id);}
  async attach(id:string,drawingId:string,options:Partial<Pick<Attachment,'role'|'access'>>={}){this.get(id);const d=await this.store.get(drawingId);const role=options.role??'primary',access=options.access??'write';if(!['primary','reference','scratch'].includes(role)||!['read','write'].includes(access))throw new DrawingError('Invalid attachment');let a=this.attachments.find(a=>a.sessionId===id&&a.drawingId===d.record.id);if(a){a.role=role;a.access=access;}else{a={sessionId:id,drawingId:d.record.id,role,access,lastSentRevision:null,attachedAt:new Date().toISOString()};this.attachments.push(a);}await this.emit(id,'drawing_attached',{drawingId:d.record.id});return structuredClone(a);}
  async detach(id:string,drawingId:string){this.get(id);this.attachments=this.attachments.filter(a=>a.sessionId!==id||a.drawingId!==drawingId);await this.emit(id,'drawing_detached',{drawingId});}
  async send(id:string,text:string){const s=this.get(id);if(typeof text!=='string'||!text.trim()||text.length>100000)throw new DrawingError('Message required (maximum 100000 characters)');if(['closed','unavailable','starting'].includes(s.status)||this.runs.has(id)||this.queue.some(q=>q.id===id))throw new DrawingError('Session is not idle',409);this.queue.push({id,text});await this.emit(id,'message_queued',{text});this.pump();return {queued:true};}
  private pump(){for(const q of [...this.queue]){const s=this.get(q.id);if(this.runs.size>=this.limits.global)break;if([...this.runs.keys()].filter(id=>this.get(id).provider===s.provider).length>=(this.limits.perProvider[s.provider]??this.limits.global))continue;this.queue.splice(this.queue.indexOf(q),1);const run={controller:new AbortController(),turnId:randomUUID()};this.runs.set(q.id,run);void this.run(q,run);}}
  private async run(q:{id:string;text:string},run:{controller:AbortController;turnId:string}){
    const s=this.get(q.id),a=this.adapter(s);
    try{
      await this.status(q.id,'running');let c=this.connections.get(q.id);
      if(!c){this.require(s,'resume');c=await this.connection(s);this.connections.set(q.id,c);}
      const drawings=[];
      for(const attachment of this.attachments.filter(a=>a.sessionId===q.id)){
        const d=await this.store.get(attachment.drawingId);
        const changes=attachment.lastSentRevision&&attachment.lastSentRevision!==d.record.revision?await this.store.changes(d.record.id,attachment.lastSentRevision):null;
        drawings.push({attachment:{...attachment},drawing:d,changes});
      }
      if(this.autoSessions.has(q.id))q.text=`Drawing revisions updated:\n${drawings.filter(d=>this.activeWaves.get(q.id)?.has(d.drawing.record.id)).map(d=>`${d.drawing.record.title} (${d.drawing.record.id}): ${d.drawing.record.revision}`).join('\n')}\nReview these attached revisions. Each session receives at most one automatic review per change wave.`;
      await this.emit(q.id,'turn_started',{turnId:run.turnId,text:q.text,drawings});
      let sent=false;
      for await(const event of a.send(c,{text:q.text,signal:run.controller.signal,drawings})){
        if(event.type==='provider_session'){
          if(!event.providerSessionId||s.providerSessionId&&s.providerSessionId!==event.providerSessionId)throw new DrawingError('Unexpected provider session identity',500);
          if(this.sessions.some(other=>other.id!==q.id&&other.provider===s.provider&&other.providerSessionId===event.providerSessionId))throw new DrawingError('Provider session already registered',409);
          this.sessions.find(s=>s.id===q.id)!.providerSessionId=c.providerSessionId=event.providerSessionId;
          await this.emit(q.id,'provider_session',{turnId:run.turnId});
          continue;
        }
        if(run.controller.signal.aborted)break;
        if(!sent){for(const context of drawings){const attachment=this.attachments.find(a=>a.sessionId===q.id&&a.drawingId===context.drawing.record.id);if(attachment)attachment.lastSentRevision=context.drawing.record.revision;}sent=true;}
        if(event.type==='approval_requested'){const approvals=this.pending.get(q.id)??new Set<string>();approvals.add(event.approvalId!);this.pending.set(q.id,approvals);await this.status(q.id,'awaiting_approval');}
        if(event.type==='approval_resolved'){this.pending.get(q.id)?.delete(event.approvalId!);if(!this.pending.get(q.id)?.size){this.pending.delete(q.id);await this.status(q.id,'running');}}
        // Attribution belongs to the manager, never arbitrary provider payloads.
        const {providerSessionId:_,sessionId:__,provider:___,eventId:____,timestamp:_____,...details}=event;
        await this.emit(q.id,event.type,{...details,turnId:run.turnId});
      }
      this.pending.delete(q.id);this.runs.delete(q.id);
      await this.status(q.id,run.controller.signal.aborted?'interrupted':'idle');
    }catch(e){await this.emit(q.id,'session_error',{turnId:run.turnId,text:(e as Error).message});this.pending.delete(q.id);this.runs.delete(q.id);await this.status(q.id,run.controller.signal.aborted?'interrupted':'failed');}
    finally{this.autoSessions.delete(q.id);this.activeWaves.delete(q.id);if(this.runs.get(q.id)===run){this.pending.delete(q.id);this.runs.delete(q.id);}this.pump();this.scheduleAuto(q.id);}
  }
  async interrupt(id:string){const s=this.get(id);this.require(s,'interrupt');this.queue=this.queue.filter(q=>q.id!==id);const run=this.runs.get(id);run?.controller.abort();const c=this.connections.get(id);if(c)await this.adapter(s).interrupt(c);if(!run)await this.status(id,'interrupted');}
  async approve(id:string,approvalId:string,approved:boolean){const s=this.get(id);this.require(s,'approvals');if(!this.pending.get(id)?.has(approvalId))throw new DrawingError('Approval not found',404);await this.adapter(s).respondToApproval(this.connections.get(id)!,{approvalId,approved});}
  async steer(id:string,text:string){const s=this.get(id);this.require(s,'steerWhileRunning');if(!this.runs.has(id))throw new DrawingError('Session is not running',409);await this.adapter(s).steer!(this.connections.get(id)!,text);await this.emit(id,'message_steered',{text});}
  async fork(id:string){
    const s=this.get(id);this.require(s,'fork');if(this.runs.has(id)||this.queue.some(q=>q.id===id))throw new DrawingError('Session is busy',409);
    if(s.managedWorktree)throw new DrawingError('Fork in a managed worktree is unavailable; start a separate worktree session',409);
    const c=this.connections.get(id)??await this.connection(s),nextId=randomUUID();
    this.connections.set(id,c);
    const connection=await this.adapter(s).fork!(c,this.context({...s,id:nextId}));
    const now=new Date().toISOString(),next:AgentSession={...s,id:nextId,title:`${s.title} (fork)`,providerSessionId:connection.providerSessionId,status:'idle',createdAt:now,updatedAt:now,lastActivityAt:now};
    this.sessions.push(next);this.connections.set(nextId,connection);await this.emit(nextId,'session_created');
    for(const a of this.attached(id))await this.attach(nextId,a.drawingId,a);return this.get(nextId);
  }
  async archive(id:string){this.get(id);this.sessions.find(s=>s.id===id)!.archived=true;await this.emit(id,'session_archived');}
  async close(id:string){await this.interrupt(id);while(this.runs.has(id))await new Promise(r=>setTimeout(r,5));const s=this.get(id),c=this.connections.get(id);if(c)await this.adapter(s).close(c);this.connections.delete(id);await this.status(id,'closed');}
  async cleanupWorktree(id:string){const s=this.get(id);if(s.status!=='closed')throw new DrawingError('Close session before worktree cleanup',409);if(!s.managedWorktree)return this.get(id);await new Worktrees(this.store.root).cleanup(id,s.managedWorktree.path,s.managedWorktree.branch,s.managedWorktree.ownership);const record=this.sessions.find(s=>s.id===id)!;delete record.managedWorktree;await this.emit(id,'worktree_cleaned');return this.get(id);}
  async setAutoSend(id:string,drawingId:string,enabled:boolean){this.get(id);if(typeof enabled!=='boolean')throw new DrawingError('autoSendAfterIdle must be boolean');const a=this.attachments.find(a=>a.sessionId===id&&a.drawingId===drawingId);if(!a)throw new DrawingError('Attachment not found',404);a.autoSendAfterIdle=enabled;await this.emit(id,'attachment_updated',{drawingId});return structuredClone(a);}
  async forget(id:string){if(this.runs.has(id)||this.queue.some(q=>q.id===id))throw new DrawingError('Close session before forgetting',409);if(this.get(id).managedWorktree)throw new DrawingError('Clean managed worktree before forgetting',409);const c=this.connections.get(id);if(c)await this.adapter(this.get(id)).close(c);this.connections.delete(id);this.sessions=this.sessions.filter(s=>s.id!==id);this.attachments=this.attachments.filter(a=>a.sessionId!==id);this.events=this.events.filter(e=>e.sessionId!==id);await this.persist();}
  async shutdown(){this.stopped=true;this.stopAuto?.();for(const timer of this.autoTimers.values())clearTimeout(timer);this.autoTimers.clear();this.autoPending.clear();this.queue=[];await Promise.allSettled([...this.runs.keys()].map(id=>this.interrupt(id)));while(this.runs.size)await new Promise(r=>setTimeout(r,5));const owned=[...this.connections];this.connections.clear();await Promise.allSettled(owned.map(([id,c])=>this.adapter(this.get(id)).close(c)));await this.writes;}
}
