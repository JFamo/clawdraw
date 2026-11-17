import {DrawingError} from '../../core/src/index.ts';
import type {AgentSession,Attachment,SessionEvent} from './index.ts';
const object=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const string=(v:unknown)=>typeof v==='string'&&v.length>0;
const providerId=(v:unknown)=>v===null||string(v);
const date=(v:unknown)=>string(v)&&Number.isFinite(Date.parse(v as string));
const statuses=['starting','idle','running','awaiting_approval','interrupted','failed','closed','unavailable'];
export function validateRegistry(value:unknown, drawingIds:Set<string>):{sessions:AgentSession[];attachments:Attachment[];events:SessionEvent[]}{
  const fail=():never=>{throw new DrawingError('Invalid session registry; original file preserved',500,{code:'INVALID_SESSION_REGISTRY'});};
  if(!object(value)||value.version!==1||!Array.isArray(value.sessions)||!Array.isArray(value.attachments)||!Array.isArray(value.events))return fail();
  const ids=new Set<string>(),providers=new Set<string>();
  for(const s of value.sessions){
    if(s?.managedWorktree!==undefined&&(!object(s.managedWorktree)||!string(s.managedWorktree.ownership)||!string(s.managedWorktree.path)||s.managedWorktree.path!==s.cwd||s.managedWorktree.branch!==`clawdraw/${s.id}`||s.workspaceMode!=='worktree'))return fail();
    if(!object(s)||!['id','title','cwd'].every(k=>string(s[k]))||!providerId(s.providerSessionId)||!['claude','codex'].includes(s.provider)||!statuses.includes(s.status)||!['shared','worktree'].includes(s.workspaceMode)||!['createdAt','updatedAt','lastActivityAt'].every(k=>date(s[k]))||!object(s.capabilities)||!['resume','fork','streaming','steerWhileRunning','interrupt','approvals','structuredEvents','mcp'].every(k=>typeof s.capabilities[k]==='boolean')||(s.archived!==undefined&&typeof s.archived!=='boolean')||ids.has(s.id)||s.providerSessionId!==null&&providers.has(`${s.provider}:${s.providerSessionId}`))return fail();
    ids.add(s.id);if(s.providerSessionId!==null)providers.add(`${s.provider}:${s.providerSessionId}`);
  }
  const pairs=new Set<string>();for(const a of value.attachments){if(!object(a)||!ids.has(a.sessionId)||!drawingIds.has(a.drawingId)||!['primary','reference','scratch'].includes(a.role)||!['read','write'].includes(a.access)||!(a.lastSentRevision===null||typeof a.lastSentRevision==='string'&&/^[1-9][0-9]*-[a-f0-9]{64}$/.test(a.lastSentRevision))||!date(a.attachedAt)||pairs.has(`${a.sessionId}:${a.drawingId}`))return fail();pairs.add(`${a.sessionId}:${a.drawingId}`);}
  const eventIds=new Set<string>();for(const e of value.events){const s=value.sessions.find((s:AgentSession)=>s.id===e?.sessionId);if(!object(e)||!string(e.eventId)||eventIds.has(e.eventId)||!date(e.timestamp)||!string(e.type)||!s||e.provider!==s.provider||!providerId(e.providerSessionId)||e.providerSessionId!==null&&e.providerSessionId!==s.providerSessionId||(e.status!==undefined&&!statuses.includes(e.status))||(e.text!==undefined&&typeof e.text!=='string')||(e.turnId!==undefined&&!string(e.turnId))||(e.approvalId!==undefined&&!string(e.approvalId)))return fail();eventIds.add(e.eventId);}
  if(value.attachments.some(a=>a.autoSendAfterIdle!==undefined&&typeof a.autoSendAfterIdle!=='boolean'))return fail();
  return value as {sessions:AgentSession[];attachments:Attachment[];events:SessionEvent[]};
}
