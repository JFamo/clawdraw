import { DrawingError, validateScene, type Scene } from './index.ts';
import type { DrawingMutation, DrawingOperation, ElementStyle, SceneDiff } from '../../protocol/src/index.ts';

type Obj = Record<string, unknown>;
function object(v: unknown): Obj { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new DrawingError('Expected an object'); return v as Obj; }
function text(v: unknown): asserts v is string { if (typeof v !== 'string' || !v.length || v.length > 100_000) throw new DrawingError('Expected a nonempty string'); }
function number(v: unknown) { if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 1e8) throw new DrawingError('Expected a finite coordinate or size'); }
function keys(v: Obj, allowed: string[]) { if (Object.keys(v).some(k => !allowed.includes(k))) throw new DrawingError('Unknown operation field'); }
const styleKeys = ['strokeColor','backgroundColor','fillStyle','strokeWidth','roughness','opacity'];
const patchKeys = [...styleKeys,'x','y','width','height','angle','text','fontSize'];
function fields(v: Obj, allowed: string[]) {
  keys(v,allowed);
  for (const [k,value] of Object.entries(v)) {
    if (['strokeColor','backgroundColor','text','fillStyle'].includes(k)) text(value); else number(value);
    if (['width','height','fontSize','strokeWidth','roughness'].includes(k) && (value as number) < 0) throw new DrawingError('Sizes must be nonnegative');
    if (k === 'opacity' && ((value as number) < 0 || (value as number) > 100)) throw new DrawingError('Opacity must be 0–100');
    if (k === 'fillStyle' && !['hachure','cross-hatch','solid'].includes(value as string)) throw new DrawingError('Invalid fill style');
  }
}
export function validateMutation(input: unknown): DrawingMutation {
  const m = object(input); keys(m,['drawingId','baseRevision','operations','clientMutationId','source','sourceSessionId','provider','providerSessionId']);
  for (const k of ['drawingId','baseRevision','clientMutationId']) text(m[k]);
  if (!Array.isArray(m.operations) || !m.operations.length || m.operations.length > 1000) throw new DrawingError('Expected 1–1000 operations');
  if (m.source !== undefined && !['human','session','cli','import','filesystem'].includes(m.source as string)) throw new DrawingError('Invalid source');
  for (const k of ['sourceSessionId','provider','providerSessionId']) if (m[k] !== undefined) text(m[k]);
  if (m.source === 'session' && !m.sourceSessionId) throw new DrawingError('Session source requires sourceSessionId');
  for (const raw of m.operations) {
    const op = object(raw); text(op.type);
    const common = ['type','id','style','semanticId'];
    switch (op.type) {
      case 'add_shape': keys(op,[...common,'shape','x','y','width','height']); if (!['rectangle','ellipse','diamond'].includes(op.shape as string)) throw new DrawingError('Invalid shape'); fields({x:op.x,y:op.y,width:op.width,height:op.height},patchKeys); break;
      case 'add_text': keys(op,[...common,'text','x','y','fontSize']); text(op.text); number(op.x); number(op.y); if (op.fontSize !== undefined) { number(op.fontSize); if ((op.fontSize as number) <= 0) throw new DrawingError('Font size must be positive'); } break;
      case 'connect': keys(op,[...common,'fromId','toId']); text(op.fromId); text(op.toId); if (op.fromId === op.toId) throw new DrawingError('Cannot connect an element to itself'); break;
      case 'update_element': keys(op,['type','id','patch']); fields(object(op.patch),patchKeys); break;
      case 'move_elements': keys(op,['type','ids','dx','dy']); number(op.dx); number(op.dy); break;
      case 'delete_element': keys(op,['type','id']); break;
      case 'group_elements': keys(op,['type','ids','groupId']); text(op.groupId); break;
      case 'set_drawing_properties': { keys(op,['type','properties']); const p = object(op.properties); keys(p,['viewBackgroundColor','gridSize']); if (p.viewBackgroundColor !== undefined) text(p.viewBackgroundColor); if (p.gridSize !== undefined && p.gridSize !== null) { number(p.gridSize); if ((p.gridSize as number) <= 0) throw new DrawingError('Grid size must be positive'); } break; }
      case 'replace_scene': keys(op,['type','scene']); if (!['import','filesystem'].includes(m.source as string)) throw new DrawingError('replace_scene requires an import or recovery source'); validateScene(op.scene); break;
      default: throw new DrawingError('Unknown drawing operation');
    }
    if (op.id !== undefined) text(op.id);
    if (['add_shape','add_text','connect','update_element','delete_element'].includes(op.type) && !op.id) throw new DrawingError('Element ID required');
    if (op.semanticId !== undefined) text(op.semanticId);
    if (op.style !== undefined) fields(object(op.style),styleKeys);
    if (['move_elements','group_elements'].includes(op.type)) { if (!Array.isArray(op.ids) || !op.ids.length || new Set(op.ids).size !== op.ids.length) throw new DrawingError('Expected unique element IDs'); op.ids.forEach(text); }
  }
  return structuredClone(m) as unknown as DrawingMutation;
}

// Key order is irrelevant; array order remains meaningful (including element stacking).
export function stable(value: unknown): string { return JSON.stringify(value,(_,v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v); }
export function diffScenes(before: Scene, after: Scene): SceneDiff {
  const a = new Map(before.elements.map(e => [e.id as string,e])); const b = new Map(after.elements.map(e => [e.id as string,e]));
  const live = (e: Obj | undefined) => e && !e.isDeleted;
  const added: string[] = [], updated: string[] = [], deleted: string[] = [];
  for (const id of new Set([...a.keys(),...b.keys()])) { if (!live(a.get(id)) && live(b.get(id))) added.push(id); else if (live(a.get(id)) && !live(b.get(id))) deleted.push(id); else if (stable(a.get(id)) !== stable(b.get(id))) updated.push(id); }
  const changed = (a: Obj,b: Obj) => [...new Set([...Object.keys(a),...Object.keys(b)])].filter(k => stable(a[k]) !== stable(b[k]));
  return {added,updated,deleted,properties:changed(before.appState,after.appState),files:changed(before.files,after.files),orderChanged:stable(before.elements.map(e => e.id)) !== stable(after.elements.map(e => e.id))};
}
export function semanticScene(scene: Scene) {
  return { properties: scene.appState, elements: scene.elements.filter(e => !e.isDeleted).map(e => ({id:e.id,type:e.type,x:e.x,y:e.y,width:e.width,height:e.height,text:e.text,groupIds:e.groupIds,containerId:e.containerId,startBinding:e.startBinding,endBinding:e.endBinding,fileId:e.fileId,metadata:(e.customData as Obj | undefined)?.clawdraw})) };
}
export function applyOperations(input: Scene, operations: DrawingOperation[]): Scene {
  let scene = structuredClone(input);
  const find = (id: string) => { const e = scene.elements.find(e => e.id === id && !e.isDeleted); if (!e) throw new DrawingError(`Element not found: ${id}`); return e; };
  const touch = (e: Obj) => { e.version = (typeof e.version === 'number' ? e.version : 0) + 1; e.versionNonce = Math.floor(Math.random()*2**31); e.updated = Date.now(); };
  const create = (id: string,type: string,x: number,y: number,width: number,height: number,op: {style?: ElementStyle; semanticId?: string}) => {
    const previous=scene.elements.find(e=>e.id===id);if(previous&&!previous.isDeleted)throw new DrawingError(`Element ID already exists: ${id}`);
    // Excalidraw 0.18 portable element defaults; browser restore supplies UI-only state.
    const e: Obj = { id,type,x,y,width,height,angle:0,strokeColor:'#1e1e1e',backgroundColor:'transparent',fillStyle:'hachure',strokeWidth:2,strokeStyle:'solid',roughness:1,opacity:100,groupIds:[],frameId:null,index:null,roundness:null,seed:Math.floor(Math.random()*2**31),version:1,versionNonce:Math.floor(Math.random()*2**31),isDeleted:false,boundElements:null,updated:Date.now(),link:null,locked:false,...op.style };
    if (op.semanticId) e.customData = {clawdraw:{semanticId:op.semanticId}};
    if(previous){for(const key of Object.keys(previous))delete previous[key];Object.assign(previous,e);return previous;}scene.elements.push(e);return e;
  };
  for (const op of operations) {
    switch (op.type) {
      case 'replace_scene': scene = structuredClone(op.scene); break;
      case 'add_shape': create(op.id,op.shape,op.x,op.y,op.width,op.height,op); break;
      case 'add_text': { const size = op.fontSize ?? 20; const lines = op.text.split('\n'); Object.assign(create(op.id,'text',op.x,op.y,Math.max(...lines.map(l => l.length))*size*.6,lines.length*size*1.25,op),{text:op.text,originalText:op.text,fontSize:size,fontFamily:1,textAlign:'left',verticalAlign:'top',containerId:null,autoResize:true,lineHeight:1.25}); break; }
      case 'connect': {
        const from = find(op.fromId), to = find(op.toId),a={x:Number(from.x??0)+Number(from.width??0)/2,y:Number(from.y??0)+Number(from.height??0)/2},b={x:Number(to.x??0)+Number(to.width??0)/2,y:Number(to.y??0)+Number(to.height??0)/2},vx=b.x-a.x,vy=b.y-a.y;
        const boundary=(element:Obj,x:number,y:number,direction:number)=>{const width=Math.max(1,Number(element.width??0)/2),height=Math.max(1,Number(element.height??0)/2),scale=Math.min(Math.abs(vx)>0?width/Math.abs(vx):Infinity,Math.abs(vy)>0?height/Math.abs(vy):Infinity);return{x:x+direction*vx*scale,y:y+direction*vy*scale};};
        const start=boundary(from,a.x,a.y,1),end=boundary(to,b.x,b.y,-1),dx=end.x-start.x,dy=end.y-start.y;
        const arrow=Object.assign(create(op.id,'arrow',start.x,start.y,Math.abs(dx),Math.abs(dy),op),{points:[[0,0],[dx,dy]],startBinding:{elementId:op.fromId,focus:0,gap:8},endBinding:{elementId:op.toId,focus:0,gap:8},startArrowhead:null,endArrowhead:'arrow',elbowed:false});
        // Excalidraw normalizes bound arrows to center-to-center geometry. Keep
        // connectors behind solid nodes so labels stay clear while bindings are
        // retained when a person moves a node in the editor.
        const arrowIndex=scene.elements.indexOf(arrow),nodeIndex=Math.min(scene.elements.indexOf(from),scene.elements.indexOf(to));
        if(arrowIndex>nodeIndex){scene.elements.splice(arrowIndex,1);scene.elements.splice(nodeIndex,0,arrow);}
        for (const e of [from,to]) { e.boundElements = [...((e.boundElements as Obj[] | null) ?? []),{id:op.id,type:'arrow'}]; touch(e); } break;
      }
      case 'update_element': { const e = find(op.id); if (('text' in op.patch || 'fontSize' in op.patch) && e.type !== 'text') throw new DrawingError('Text fields require a text element'); Object.assign(e,op.patch); if ('text' in op.patch) e.originalText = op.patch.text; touch(e); break; }
      case 'move_elements': for (const id of op.ids) { const e = find(id); e.x = Number(e.x ?? 0)+op.dx; e.y = Number(e.y ?? 0)+op.dy; touch(e); } break;
      case 'group_elements': for (const id of op.ids) { const e = find(id); e.groupIds = [...new Set([...(e.groupIds as string[] ?? []),op.groupId])]; touch(e); } break;
      case 'delete_element': {
        const target = find(op.id); target.isDeleted = true; touch(target);
        for (const e of scene.elements) {
          let changed = false;
          for (const key of ['startBinding','endBinding']) if ((e[key] as Obj | null)?.elementId === op.id) { e[key] = null; changed = true; }
          if (e.containerId === op.id) { e.containerId = null; changed = true; }
          if (Array.isArray(e.boundElements)) { const bound = (e.boundElements as Obj[]).filter(b => b.id !== op.id); if (bound.length !== e.boundElements.length) { e.boundElements = bound; changed = true; } }
          if (changed) touch(e);
        } break;
      }
      case 'set_drawing_properties': Object.assign(scene.appState,op.properties); break;
    }
  }
  return validateScene(scene);
}
