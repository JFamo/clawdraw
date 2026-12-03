import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { applyOperations, diagramOperations, emptyScene, summarizeDiagram, DrawingError, type DiagramPatch, type Drawing, type DrawingRecord } from '../../core/src/index.ts';
import type { DrawingStore } from '../../storage/src/index.ts';
import type { MutationSource } from '../../protocol/src/index.ts';
import { renderSvg } from './preview.ts';

type Obj=Record<string,unknown>;
export type DrawingService=Pick<DrawingStore,'list'|'get'|'create'|'apply'>;
export interface BrowserState { selection(drawingId:string):Promise<string[]> }
export const emptyBrowser:BrowserState={selection:async()=>[]};
const text={type:'string',minLength:1,maxLength:200};
const color={enum:['gray','blue','green','yellow','orange','red','purple']};
const node={type:'object',additionalProperties:false,required:['id'],properties:{id:text,label:{type:'string',maxLength:2000},shape:{enum:['rectangle','ellipse','diamond']},x:{type:'number'},y:{type:'number'},width:{type:'number',exclusiveMinimum:0},height:{type:'number',exclusiveMinimum:0},color}};
const edge={type:'object',additionalProperties:false,required:['id','from','to'],properties:{id:text,from:text,to:text,label:{type:'string',maxLength:2000},color}};
const layout={enum:['horizontal','vertical','grid']};
const schema=(properties:Obj={},required:string[]=[])=>({type:'object',additionalProperties:false,properties,required});
const readOnly={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const localWrite={readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false};
export const tools=[
  {name:'list_drawings',description:'List local Excalidraw drawings. Use read_drawing before editing.',inputSchema:schema(),annotations:readOnly},
  {name:'read_drawing',description:'Read a compact semantic diagram: logical nodes, edges, notes, selection, and current revision. Omit drawingId to read the most recently edited drawing.',inputSchema:schema({drawingId:text}),annotations:readOnly},
  {name:'create_drawing',description:'Create a drawing, optionally from logical nodes and edges. The server chooses Excalidraw geometry, labels, bindings, and IDs.',inputSchema:schema({title:text,nodes:{type:'array',maxItems:500,items:node},edges:{type:'array',maxItems:1000,items:edge},layout},['title']),annotations:localWrite},
  {name:'edit_drawing',description:'Upsert logical nodes/edges or delete logical IDs. Read first and pass its revision; the server handles Excalidraw geometry, labels, connectors, and layout.',inputSchema:schema({drawingId:text,revision:text,nodes:{type:'array',maxItems:500,items:node},edges:{type:'array',maxItems:1000,items:edge},delete:{type:'array',maxItems:1000,items:text},layout},['drawingId','revision']),annotations:{...localWrite,destructiveHint:true}},
];

const object=(value:unknown)=>{if(!value||typeof value!=='object'||Array.isArray(value))throw new DrawingError('Tool arguments must be an object');return value as Obj;};
function argsFor(name:string,value:unknown){const definition=tools.find(tool=>tool.name===name);if(!definition)throw new DrawingError('Unknown tool');const args=object(value??{}),input=definition.inputSchema;if(Object.keys(args).some(key=>!(key in input.properties)))throw new DrawingError('Unknown tool argument');for(const key of input.required)if(!(key in args))throw new DrawingError(`Missing ${key}`);return args;}
export function sourceFromEnvironment(env:NodeJS.ProcessEnv=process.env):MutationSource{
  const providerSessionId=env.CLAWDRAW_PROVIDER_SESSION_ID||env.CODEX_THREAD_ID||env.CLAUDE_CODE_SESSION_ID,provider=env.CLAWDRAW_PROVIDER||(env.CODEX_THREAD_ID?'codex':env.CLAUDE_CODE_SESSION_ID?'claude':undefined);
  return {source:'session',sourceSessionId:env.CLAWDRAW_SESSION_ID||providerSessionId||'external-agent',...(provider?{provider}:{}),...(providerSessionId?{providerSessionId}:{})};
}
const compactRecord=({id,title,revision,updatedAt}:DrawingRecord)=>({id,title,revision,updatedAt});
export class McpServer{
  constructor(readonly drawings:DrawingService,readonly browser:BrowserState=emptyBrowser,readonly source=sourceFromEnvironment()){}
  private async drawing(id?:unknown){if(id!==undefined&&typeof id!=='string')throw new DrawingError('drawingId must be text');if(id)return this.drawings.get(id);const first=(await this.drawings.list())[0];if(!first)throw new DrawingError('No drawings exist; create one first',404);return this.drawings.get(first.id);}
  private async summary(drawing:Drawing){return {drawing:compactRecord(drawing.record),...summarizeDiagram(drawing.scene),selection:await this.browser.selection(drawing.record.id),resources:{scene:`clawdraw://drawings/${drawing.record.id}/scene`,preview:`clawdraw://drawings/${drawing.record.id}/preview.svg`}};}
  async callTool(name:string,raw:unknown){
    try{
      const args=argsFor(name,raw);let result:unknown;
      if(name==='list_drawings')result=(await this.drawings.list()).map(compactRecord);
      else if(name==='read_drawing')result=await this.summary(await this.drawing(args.drawingId));
      else if(name==='create_drawing'){
        let scene=emptyScene();const patch={nodes:args.nodes,edges:args.edges,layout:args.layout} as DiagramPatch;if(patch.nodes?.length||patch.edges?.length)scene=applyOperations(scene,diagramOperations(scene,patch));
        const created=await this.drawings.create(args.title as string,scene,{...this.source,clientMutationId:randomUUID()});result=await this.summary(created);
      }else if(name==='edit_drawing'){
        const current=await this.drawing(args.drawingId),patch={nodes:args.nodes,edges:args.edges,delete:args.delete,layout:args.layout} as DiagramPatch;
        const updated=await this.drawings.apply({drawingId:current.record.id,baseRevision:args.revision,clientMutationId:randomUUID(),operations:diagramOperations(current.scene,patch),...this.source});result=await this.summary(updated);
      }
      return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:{result}};
    }catch(error){return {isError:true,content:[{type:'text',text:JSON.stringify({error:error instanceof Error?error.message:String(error),...(error instanceof DrawingError?{status:error.status,conflict:error.details}:{})})}]};}
  }
  async readResource(uri:string){
    const url=new URL(uri);if(url.protocol!=='clawdraw:'||url.hostname!=='drawings'||url.username||url.password||url.hash)throw new DrawingError('Invalid resource URI');const parts=url.pathname.split('/').filter(Boolean);if(parts.length!==2)throw new DrawingError('Invalid resource URI');const [id,kind]=parts,drawing=await this.drawings.get(decodeURIComponent(id!));let data:unknown,mimeType='application/json';
    if(kind==='summary')data=await this.summary(drawing);else if(kind==='scene')data=drawing.scene;else if(kind==='preview.svg'){data=renderSvg(drawing.scene);mimeType='image/svg+xml';}else throw new DrawingError('Unknown resource');return {contents:[{uri,mimeType,text:typeof data==='string'?data:JSON.stringify(data)}]};
  }
  async dispatch(method:string,params:Obj={}):Promise<unknown>{
    switch(method){
      case'initialize':return {protocolVersion:'2024-11-05',capabilities:{tools:{},resources:{}},serverInfo:{name:'clawdraw',version:'1.0.0'},instructions:'Use read_drawing before edit_drawing. Work with logical nodes and edges; Clawdraw owns Excalidraw geometry and persistence.'};
      case'ping':return{};
      case'tools/list':return{tools};
      case'tools/call':return this.callTool(params.name as string,params.arguments);
      case'resources/list':return{resources:(await this.drawings.list()).flatMap(record=>['summary','scene','preview.svg'].map(kind=>({uri:`clawdraw://drawings/${record.id}/${kind}`,name:`${record.title} — ${kind}`,mimeType:kind==='preview.svg'?'image/svg+xml':'application/json'})))};
      case'resources/templates/list':return{resourceTemplates:['summary','scene','preview.svg'].map(kind=>({uriTemplate:`clawdraw://drawings/{id}/${kind}`,name:kind,mimeType:kind==='preview.svg'?'image/svg+xml':'application/json'}))};
      case'resources/read':return this.readResource(params.uri as string);
      default:throw Object.assign(new Error('Method not found'),{rpcCode:-32601});
    }
  }
}

/** MCP stdio uses one JSON-RPC message per line and writes no non-protocol output to stdout. */
export async function runMcp(drawings:DrawingService,input:Readable=process.stdin,output:Writable=process.stdout,browser:BrowserState=emptyBrowser){
  const server=new McpServer(drawings,browser),lines=createInterface({input,crlfDelay:Infinity}),pending=new Set<Promise<void>>();
  async function processLine(line:string){let message:Obj;try{message=JSON.parse(line);}catch{output.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})+'\n');return;}const hasId=message&&Object.hasOwn(message,'id');try{if(!message||message.jsonrpc!=='2.0'||typeof message.method!=='string'||(hasId&&typeof message.id!=='string'&&typeof message.id!=='number')||(message.params!==undefined&&(!message.params||typeof message.params!=='object'||Array.isArray(message.params))))throw Object.assign(new Error('Invalid request'),{rpcCode:-32600});if(!hasId)return;const result=await server.dispatch(message.method,message.params as Obj|undefined);output.write(JSON.stringify({jsonrpc:'2.0',id:message.id,result})+'\n');}catch(error){output.write(JSON.stringify({jsonrpc:'2.0',id:hasId?message!.id:null,error:{code:(error as{rpcCode?:number}).rpcCode??-32602,message:error instanceof Error?error.message:'Request failed'}})+'\n');}}
  for await(const line of lines){if(!line.trim())continue;const work=processLine(line);pending.add(work);void work.finally(()=>pending.delete(work));}await Promise.all(pending);
}
