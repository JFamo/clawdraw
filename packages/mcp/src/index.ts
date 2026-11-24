import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { DrawingError, semanticScene, type Drawing, type DrawingRecord } from '../../core/src/index.ts';
import type { DrawingStore } from '../../storage/src/index.ts';
import type { MutationSource } from '../../protocol/src/index.ts';
import { renderSvg } from './preview.ts';
import protocolSchemas from '../../protocol/schemas.json';

export interface SessionProvider { listAttached(drawingId?: string): Promise<unknown[]>; selection(drawingId: string): Promise<string[]>; assertCanWrite?(sessionId:string|undefined,drawingId:string):Promise<void>|void }
export const emptySessions: SessionProvider = {listAttached:async () => [],selection:async () => []};
export type DrawingService = Pick<DrawingStore,'list'|'get'|'create'|'apply'|'changes'>;
type Obj = Record<string, unknown>;
const string = {type:'string',minLength:1};
const schema = (properties: Obj = {}, required: string[] = []) => ({type:'object',properties,required,additionalProperties:false});
const operationSchema = {oneOf:protocolSchemas.$defs.operation.oneOf.filter(op => op.properties.type.const !== 'replace_scene')};
const readOnly = {readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const localWrite = {readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false};
const tools = [
  {name:'list_drawings',description:'List portable local drawings and current revisions.',inputSchema:schema(),annotations:readOnly},
  {name:'get_drawing',description:'Read full Excalidraw scene or compact semantic scene.',inputSchema:schema({drawingId:string,format:{enum:['scene','semantic']}},['drawingId']),annotations:readOnly},
  {name:'get_drawing_changes',description:'Element-level diff from one revision to another (default current).',inputSchema:schema({drawingId:string,fromRevision:string,toRevision:string},['drawingId','fromRevision']),annotations:readOnly},
  {name:'get_selection',description:'Current browser selection when a selection provider is attached; otherwise empty.',inputSchema:schema({drawingId:string},['drawingId']),annotations:readOnly},
  {name:'create_drawing',description:'Create an empty named drawing.',inputSchema:schema({title:string},['title']),annotations:localWrite},
  {name:'apply_operations',description:'Apply validated operations with optimistic revision checks; stale conflicting changes return structured conflicts. Raw replace_scene is forbidden.',inputSchema:schema({drawingId:string,baseRevision:string,clientMutationId:string,operations:{type:'array',minItems:1,maxItems:1000,items:operationSchema}},['drawingId','baseRevision','clientMutationId','operations']),annotations:{...localWrite,destructiveHint:true}},
  {name:'export_drawing',description:'Export portable Excalidraw JSON or safe schematic SVG; no arbitrary filesystem paths.',inputSchema:schema({drawingId:string,format:{enum:['excalidraw','svg']}},['drawingId','format']),annotations:readOnly},
  {name:'wait_for_revision',description:'Wait until current revision differs from afterRevision, or timeout (maximum 30 seconds).',inputSchema:schema({drawingId:string,afterRevision:string,timeoutMs:{type:'integer',minimum:0,maximum:30000}},['drawingId','afterRevision']),annotations:readOnly},
  {name:'list_attached_sessions',description:'List sessions attached through the session provider; empty before session manager is configured.',inputSchema:schema({drawingId:string}),annotations:readOnly},
];
function argsFor(name: string, value: unknown): Obj {
  const definition = tools.find(t => t.name === name); if (!definition) throw new DrawingError('Unknown tool');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new DrawingError('Tool arguments must be an object');
  const args = value as Obj, input = definition.inputSchema;
  if (Object.keys(args).some(k => !(k in input.properties))) throw new DrawingError('Unknown tool argument');
  for (const key of input.required) if (!(key in args)) throw new DrawingError(`Missing ${key}`);
  for (const [key,val] of Object.entries(args)) {
    const rule = input.properties[key] as {type?:string;enum?:unknown[]};
    if (rule.type === 'string' && (typeof val !== 'string' || !val.length)) throw new DrawingError(`Invalid ${key}`);
    if (rule.enum && !rule.enum.includes(val)) throw new DrawingError(`Invalid ${key}`);
  }
  return args;
}
export function sourceFromEnvironment(env: NodeJS.ProcessEnv = process.env): MutationSource {
  const providerSessionId=env.CLAWDRAW_PROVIDER_SESSION_ID||env.CODEX_THREAD_ID,provider=env.CLAWDRAW_PROVIDER||(env.CODEX_THREAD_ID?'codex':undefined);
  return {source:'session',sourceSessionId:env.CLAWDRAW_SESSION_ID || 'external-anonymous',...(provider ? {provider} : {}),...(providerSessionId ? {providerSessionId} : {})};
}
export class McpServer {
  constructor(readonly drawings: DrawingService, readonly sessions: SessionProvider = emptySessions, readonly source = sourceFromEnvironment()) {}
  async callTool(name: string, raw: unknown) {
    try {
      const a = argsFor(name,raw ?? {}), id = a.drawingId as string;
      let result: unknown;
      switch (name) {
        case 'list_drawings': result = await this.drawings.list(); break;
        case 'get_drawing': { const d = await this.drawings.get(id); result = a.format === 'semantic' ? {...d,scene:semanticScene(d.scene)} : d; break; }
        case 'get_drawing_changes': result = await this.drawings.changes(id,a.fromRevision as string,a.toRevision as string | undefined); break;
        case 'get_selection': await this.drawings.get(id); result = {drawingId:id,elementIds:await this.sessions.selection(id)}; break;
        case 'create_drawing': result = await this.drawings.create(a.title as string,undefined,{...this.source,clientMutationId:randomUUID()}); break;
        case 'apply_operations': {
          if (!Array.isArray(a.operations) || a.operations.some(op => !op || typeof op !== 'object' || op.type === 'replace_scene')) throw new DrawingError('Expected safe drawing operations; replace_scene is restricted to import/recovery');
          const drawing=await this.drawings.get(id);await this.sessions.assertCanWrite?.(this.source.sourceSessionId,drawing.record.id);result = await this.drawings.apply({...a,...this.source}); break;
        }
        case 'export_drawing': { const d = await this.drawings.get(id); result = {drawingId:d.record.id,revision:d.record.revision,mimeType:a.format === 'svg' ? 'image/svg+xml' : 'application/json',data:a.format === 'svg' ? renderSvg(d.scene) : JSON.stringify(d.scene)}; break; }
        case 'wait_for_revision': {
          const timeout = a.timeoutMs ?? 30000;
          if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 0 || timeout > 30000) throw new DrawingError('timeoutMs must be 0–30000');
          const until = Date.now()+timeout; let d: Drawing;
          do { d = await this.drawings.get(id); if (d.record.revision !== a.afterRevision || Date.now() >= until) break; await new Promise(resolve => setTimeout(resolve,Math.min(100,until-Date.now()))); } while (true);
          result = {drawingId:d.record.id,revision:d.record.revision,changed:d.record.revision !== a.afterRevision}; break;
        }
        case 'list_attached_sessions': if (id) await this.drawings.get(id); result = await this.sessions.listAttached(id); break;
      }
      return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:{result}};
    } catch (error) { return {isError:true,content:[{type:'text',text:JSON.stringify({error:error instanceof Error ? error.message : String(error),...(error instanceof DrawingError ? {status:error.status,conflict:error.details} : {})})}]}; }
  }
  async readResource(uri: string) {
    const url = new URL(uri);
    if (url.protocol !== 'clawdraw:' || url.hostname !== 'drawings' || url.username || url.password || url.hash) throw new DrawingError('Invalid resource URI');
    const parts = url.pathname.split('/').filter(Boolean); if (parts.length !== 2) throw new DrawingError('Invalid resource URI');
    const [id,kind] = parts; const d = await this.drawings.get(decodeURIComponent(id!));
    let data: unknown; let mimeType = 'application/json';
    if (kind === 'summary') data = {record:d.record,scene:semanticScene(d.scene)};
    else if (kind === 'scene') data = d.scene;
    else if (kind === 'preview.svg') { data = renderSvg(d.scene); mimeType = 'image/svg+xml'; }
    else if (kind === 'changes' && url.searchParams.get('from')) data = await this.drawings.changes(d.record.id,url.searchParams.get('from')!);
    else throw new DrawingError('Unknown resource');
    return {contents:[{uri,mimeType,text:typeof data === 'string' ? data : JSON.stringify(data)}]};
  }
  async dispatch(method: string, params: Obj = {}): Promise<unknown> {
    switch (method) {
      case 'initialize': return {protocolVersion:'2024-11-05',capabilities:{tools:{},resources:{}},serverInfo:{name:'clawdraw',version:'0.1.0'},instructions:'Read the current revision before applying operations. SVG previews are schematic; full scenes preserve fidelity.'};
      case 'ping': return {};
      case 'tools/list': return {tools};
      case 'tools/call': return this.callTool(params.name as string,params.arguments);
      case 'resources/list': return {resources:(await this.drawings.list()).flatMap((d: DrawingRecord) => ['summary','scene','preview.svg'].map(kind => ({uri:`clawdraw://drawings/${d.id}/${kind}`,name:`${d.title} — ${kind}`,mimeType:kind === 'preview.svg' ? 'image/svg+xml' : 'application/json'})))};
      case 'resources/templates/list': return {resourceTemplates:['summary','scene','preview.svg','changes?from={revision}'].map(kind => ({uriTemplate:`clawdraw://drawings/{id}/${kind}`,name:kind,mimeType:kind === 'preview.svg' ? 'image/svg+xml' : 'application/json'}))};
      case 'resources/read': return this.readResource(params.uri as string);
      default: throw Object.assign(new Error('Method not found'),{rpcCode:-32601});
    }
  }
}
/** MCP stdio uses one JSON-RPC message per line, never HTTP Content-Length framing. */
export async function runMcp(drawings: DrawingService, input: Readable = process.stdin, output: Writable = process.stdout, sessions: SessionProvider = emptySessions) {
  const server = new McpServer(drawings,sessions); const lines = createInterface({input,crlfDelay:Infinity}); const pending = new Set<Promise<void>>();
  async function processLine(line: string) {
    let message: Obj;
    try { message = JSON.parse(line); } catch { output.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})+'\n'); return; }
    const hasId = message && Object.hasOwn(message,'id');
    try {
      if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string' || (hasId && typeof message.id !== 'string' && typeof message.id !== 'number') || (message.params !== undefined && (!message.params || typeof message.params !== 'object' || Array.isArray(message.params)))) throw Object.assign(new Error('Invalid request'),{rpcCode:-32600});
      if (!hasId) return;
      const result = await server.dispatch(message.method,message.params as Obj | undefined);
      output.write(JSON.stringify({jsonrpc:'2.0',id:message.id,result})+'\n');
    } catch (error) { output.write(JSON.stringify({jsonrpc:'2.0',id:hasId ? message!.id : null,error:{code:(error as {rpcCode?:number}).rpcCode ?? -32602,message:error instanceof Error ? error.message : 'Request failed'}})+'\n'); }
  }
  for await (const line of lines) { if (!line.trim()) continue; const work = processLine(line); pending.add(work); void work.finally(() => pending.delete(work)); }
  await Promise.all(pending);
}
