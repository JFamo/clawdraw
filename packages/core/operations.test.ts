import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyScene, applyOperations, validateMutation, diffScenes, semanticScene } from './src/index.ts';
test('stable operations create portable elements, preserve unknown data and repair deleted bindings',() => {
  const scene = applyOperations(emptyScene(),[{type:'add_shape',id:'a',shape:'rectangle',x:0,y:0,width:100,height:80,semanticId:'api'},{type:'add_text',id:'b',x:200,y:0,text:'Hello'},{type:'connect',id:'edge',fromId:'a',toId:'b'}]);
  scene.elements.find(element=>element.id==='a')!.futureField = {keep:true};
  const next = applyOperations(scene,[{type:'update_element',id:'a',patch:{backgroundColor:'#fff'}},{type:'group_elements',ids:['a','b'],groupId:'g'},{type:'move_elements',ids:['b'],dx:10,dy:20}]);
  assert.deepEqual(next.elements.find(element=>element.id==='a')!.futureField,{keep:true}); const shape=semanticScene(next).elements.find(element=>element.id==='a')!;assert.equal(shape.metadata && (shape.metadata as {semanticId:string}).semanticId,'api');
  const deleted = applyOperations(next,[{type:'delete_element',id:'a'}]); assert.equal(deleted.elements.find(element=>element.id==='edge')!.startBinding,null); assert.deepEqual(diffScenes(next,deleted).deleted,['a']);
});
test('operation payloads reject invalid and unknown fields',() => {
  const mutation = {drawingId:'d',baseRevision:'r',clientMutationId:'m',operations:[{type:'move_elements',ids:['a'],dx:1,dy:2}]};
  assert.equal(validateMutation(mutation).operations.length,1);
  for (const op of [{type:'update_element',id:'a',patch:{id:'oops'}},{type:'add_shape',id:'a',shape:'rectangle',x:NaN,y:0,width:1,height:1},{type:'replace_scene',scene:emptyScene()},{type:'unknown'}]) assert.throws(() => validateMutation({...mutation,operations:[op]}));
});
