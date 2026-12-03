import { createHash } from 'node:crypto';
import { DrawingError, type Scene } from './index.ts';
import type { DrawingOperation, ElementStyle } from '../../protocol/src/index.ts';

type Obj = Record<string, unknown>;
export type DiagramShape = 'rectangle'|'ellipse'|'diamond';
export type DiagramColor = 'gray'|'blue'|'green'|'yellow'|'orange'|'red'|'purple';
export interface DiagramNodeInput { id:string; label?:string; shape?:DiagramShape; x?:number; y?:number; width?:number; height?:number; color?:DiagramColor }
export interface DiagramEdgeInput { id:string; from:string; to:string; label?:string; color?:DiagramColor }
export interface DiagramPatch { nodes?:DiagramNodeInput[]; edges?:DiagramEdgeInput[]; delete?:string[]; layout?:'horizontal'|'vertical'|'grid' }

const palettes:Record<DiagramColor,ElementStyle>={
  gray:{strokeColor:'#495057',backgroundColor:'#e9ecef',fillStyle:'solid'},
  blue:{strokeColor:'#1971c2',backgroundColor:'#d0ebff',fillStyle:'solid'},
  green:{strokeColor:'#2b8a3e',backgroundColor:'#d3f9d8',fillStyle:'solid'},
  yellow:{strokeColor:'#e67700',backgroundColor:'#fff3bf',fillStyle:'solid'},
  orange:{strokeColor:'#d9480f',backgroundColor:'#ffe8cc',fillStyle:'solid'},
  red:{strokeColor:'#c92a2a',backgroundColor:'#ffe3e3',fillStyle:'solid'},
  purple:{strokeColor:'#7048e8',backgroundColor:'#e5dbff',fillStyle:'solid'},
};
const shapes=new Set<DiagramShape>(['rectangle','ellipse','diamond']);
const finite=(value:unknown,name:string,minimum=-1e8)=>{if(typeof value!=='number'||!Number.isFinite(value)||value<minimum||value>1e8)throw new DrawingError(`Invalid ${name}`);return value;};
const identifier=(value:unknown,name='id')=>{if(typeof value!=='string'||!value.trim()||value.length>200)throw new DrawingError(`${name} must contain 1–200 characters`);return value.trim();};
const semantic=(element:Obj)=>((element.customData as Obj|undefined)?.clawdraw as Obj|undefined)?.semanticId as string|undefined;
const internalId=(role:string,id:string)=>`cd-${role}-${createHash('sha256').update(id).digest('hex').slice(0,16)}`;
const center=(element:Obj)=>({x:Number(element.x??0)+Number(element.width??0)/2,y:Number(element.y??0)+Number(element.height??0)/2});
const live=(scene:Scene)=>scene.elements.filter(element=>!element.isDeleted);

function indexes(scene:Scene){
  const elements=live(scene),nodes=new Map<string,{shape:Obj;label?:Obj}>(),edges=new Map<string,{arrow:Obj;label?:Obj;from?:string;to?:string}>(),used=new Set<string>();
  const bySemantic=new Map(elements.map(element=>[semantic(element),element]));
  for(const element of elements){
    const tag=semantic(element);if(tag?.startsWith('node:')&&shapes.has(element.type as DiagramShape)){const id=tag.slice(5);nodes.set(id,{shape:element,label:bySemantic.get(`node-label:${id}`)});used.add(element.id as string);if(bySemantic.get(`node-label:${id}`))used.add(bySemantic.get(`node-label:${id}`)!.id as string);}
  }
  for(const element of elements){
    if(used.has(element.id as string)||!shapes.has(element.type as DiagramShape))continue;
    const label=elements.find(candidate=>candidate.type==='text'&&candidate.containerId===element.id);
    nodes.set(element.id as string,{shape:element,label});used.add(element.id as string);if(label)used.add(label.id as string);
  }
  const rawToLogical=new Map([...nodes].map(([id,value])=>[value.shape.id as string,id]));
  for(const element of elements){
    if(element.type!=='arrow')continue;const tag=semantic(element),id=tag?.startsWith('edge:')?tag.slice(5):element.id as string;
    const start=(element.startBinding as Obj|undefined)?.elementId as string|undefined,end=(element.endBinding as Obj|undefined)?.elementId as string|undefined,label=bySemantic.get(`edge-label:${id}`);
    edges.set(id,{arrow:element,label,from:start?rawToLogical.get(start):undefined,to:end?rawToLogical.get(end):undefined});used.add(element.id as string);if(label)used.add(label.id as string);
  }
  return {elements,nodes,edges,used,rawToLogical};
}

export function summarizeDiagram(scene:Scene){
  const {elements,nodes,edges,used}=indexes(scene);
  return {
    nodes:[...nodes].map(([id,{shape,label}])=>({id,label:typeof label?.text==='string'?label.text:undefined,shape:shape.type,x:shape.x,y:shape.y,width:shape.width,height:shape.height})),
    edges:[...edges].map(([id,{arrow,label,from,to}])=>({id,from,to,label:typeof label?.text==='string'?label.text:undefined,type:arrow.type})),
    notes:elements.filter(element=>element.type==='text'&&!used.has(element.id as string)).map(element=>({id:element.id,text:element.text,x:element.x,y:element.y})),
    other:elements.filter(element=>!used.has(element.id as string)&&element.type!=='text'&&element.type!=='arrow'&&!shapes.has(element.type as DiagramShape)).map(element=>({id:element.id,type:element.type,x:element.x,y:element.y,width:element.width,height:element.height})),
  };
}

function validatePatch(input:DiagramPatch){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new DrawingError('Expected a diagram patch');
  const allowed=['nodes','edges','delete','layout'];if(Object.keys(input).some(key=>!allowed.includes(key)))throw new DrawingError('Unknown diagram patch field');
  const seen=new Set<string>();
  for(const node of input.nodes??[]){if(!node||typeof node!=='object'||Array.isArray(node))throw new DrawingError('Invalid node');const id=identifier(node.id);if(seen.has(`node:${id}`))throw new DrawingError(`Duplicate node: ${id}`);seen.add(`node:${id}`);if(node.label!==undefined&&typeof node.label!=='string')throw new DrawingError('Node label must be text');if(node.shape!==undefined&&!shapes.has(node.shape))throw new DrawingError('Invalid node shape');if(node.color!==undefined&&!palettes[node.color])throw new DrawingError('Invalid node color');for(const key of ['x','y','width','height'] as const)if(node[key]!==undefined)finite(node[key],key,key==='width'||key==='height'?1:-1e8);}
  for(const edge of input.edges??[]){if(!edge||typeof edge!=='object'||Array.isArray(edge))throw new DrawingError('Invalid edge');const id=identifier(edge.id);if(seen.has(`edge:${id}`))throw new DrawingError(`Duplicate edge: ${id}`);seen.add(`edge:${id}`);identifier(edge.from,'from');identifier(edge.to,'to');if(edge.from===edge.to)throw new DrawingError('An edge cannot connect a node to itself');if(edge.label!==undefined&&typeof edge.label!=='string')throw new DrawingError('Edge label must be text');if(edge.color!==undefined&&!palettes[edge.color])throw new DrawingError('Invalid edge color');}
  if(input.delete!==undefined&&(!Array.isArray(input.delete)||input.delete.some(id=>typeof id!=='string'||!id.trim())))throw new DrawingError('delete must be an array of IDs');
  if(input.layout!==undefined&&!['horizontal','vertical','grid'].includes(input.layout))throw new DrawingError('Invalid layout');
}

export function diagramOperations(scene:Scene,input:DiagramPatch):DrawingOperation[]{
  validatePatch(input);const patch=structuredClone(input),index=indexes(scene),operations:DrawingOperation[]=[],deleted=new Set<string>();
  const remove=(raw?:Obj)=>{const id=raw?.id as string|undefined;if(id&&!deleted.has(id)){operations.push({type:'delete_element',id});deleted.add(id);}};
  for(const logical of patch.delete??[]){
    const node=index.nodes.get(logical),edge=index.edges.get(logical);if(node){for(const value of index.edges.values())if(value.from===logical||value.to===logical){remove(value.label);remove(value.arrow);}remove(node.label);remove(node.shape);}else if(edge){remove(edge.label);remove(edge.arrow);}else remove(index.elements.find(element=>element.id===logical));
  }
  const requested=patch.nodes??[],existingBottom=Math.max(0,...[...index.nodes.values()].map(({shape})=>Number(shape.y??0)+Number(shape.height??0))),columns=Math.max(1,Math.ceil(Math.sqrt(requested.length||1)));
  const geometry=new Map<string,{raw:string;x:number;y:number;width:number;height:number}>();
  for(const [id,{shape}] of index.nodes)geometry.set(id,{raw:shape.id as string,x:Number(shape.x??0),y:Number(shape.y??0),width:Number(shape.width??180),height:Number(shape.height??90)});
  requested.forEach((node,position)=>{
    const id=identifier(node.id),current=index.nodes.get(id),width=node.width??Number(current?.shape.width??180),height=node.height??Number(current?.shape.height??90);let x=node.x,y=node.y;
    if(patch.layout){const column=patch.layout==='vertical'?0:patch.layout==='horizontal'?position:position%columns,row=patch.layout==='horizontal'?0:patch.layout==='vertical'?position:Math.floor(position/columns);x=x??80+column*260;y=y??80+row*170;}
    else if(x===undefined||y===undefined){if(current){x=x??Number(current.shape.x??0);y=y??Number(current.shape.y??0);}else{x=x??80+(position%columns)*260;y=y??existingBottom+80+Math.floor(position/columns)*170;}}
    geometry.set(id,{raw:current?.shape.id as string??internalId('node',id),x:x!,y:y!,width,height});
  });
  for(const node of requested){
    const id=identifier(node.id),current=index.nodes.get(id),g=geometry.get(id)!,shape=node.shape??(current?.shape.type as DiagramShape|undefined)??'rectangle',style=node.color?palettes[node.color]:undefined,label=node.label??(current?.label?.text as string|undefined)??id;
    if(current&&current.shape.type!==shape){remove(current.label);remove(current.shape);}
    if(!current||current.shape.type!==shape)operations.push({type:'add_shape',id:g.raw,shape,x:g.x,y:g.y,width:g.width,height:g.height,style,semanticId:`node:${id}`});
    else operations.push({type:'update_element',id:g.raw,patch:{x:g.x,y:g.y,width:g.width,height:g.height,...style}});
    const fontSize=20,labelWidth=Math.max(1,label.length)*fontSize*.6,labelId=current?.label?.id as string|undefined??internalId('node-label',id),labelX=g.x+Math.max(8,(g.width-labelWidth)/2),labelY=g.y+Math.max(8,(g.height-fontSize*1.25)/2);
    if(current?.label&&!deleted.has(current.label.id as string))operations.push({type:'update_element',id:labelId,patch:{text:label,x:labelX,y:labelY,fontSize}});else operations.push({type:'add_text',id:labelId,text:label,x:labelX,y:labelY,fontSize,semanticId:`node-label:${id}`});
    operations.push({type:'group_elements',ids:[g.raw,labelId],groupId:internalId('group',id)});
  }
  for(const edge of patch.edges??[]){
    const id=identifier(edge.id),from=geometry.get(edge.from),to=geometry.get(edge.to);if(!from||!to)throw new DrawingError(`Edge ${id} references a missing node`);const current=index.edges.get(id);if(current){remove(current.label);remove(current.arrow);}
    const arrowId=current?.arrow.id as string|undefined??internalId('edge',id),style=edge.color?{strokeColor:palettes[edge.color].strokeColor}:undefined;operations.push({type:'connect',id:arrowId,fromId:from.raw,toId:to.raw,style,semanticId:`edge:${id}`});
    if(edge.label){const a={x:from.x+from.width/2,y:from.y+from.height/2},b={x:to.x+to.width/2,y:to.y+to.height/2},labelId=current?.label?.id as string|undefined??internalId('edge-label',id);operations.push({type:'add_text',id:labelId,text:edge.label,x:(a.x+b.x)/2-edge.label.length*6,y:(a.y+b.y)/2-34,fontSize:16,semanticId:`edge-label:${id}`});operations.push({type:'group_elements',ids:[arrowId,labelId],groupId:internalId('edge-group',id)});}
  }
  if(!operations.length)throw new DrawingError('No diagram changes were provided');return operations;
}
