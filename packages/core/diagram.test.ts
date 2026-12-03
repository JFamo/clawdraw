import test from 'node:test';
import assert from 'node:assert/strict';
import {applyOperations,diagramOperations,emptyScene,summarizeDiagram} from './src/index.ts';

test('semantic diagram operations own labels, layout and connector cleanup',()=>{
  let scene=emptyScene();scene=applyOperations(scene,diagramOperations(scene,{layout:'grid',nodes:[{id:'a',label:'Alpha',color:'blue'},{id:'b',label:'Beta',shape:'diamond'}],edges:[{id:'flow',from:'a',to:'b',label:'next'}]}));
  let summary=summarizeDiagram(scene);assert.deepEqual(summary.nodes.map(node=>node.id),['a','b']);assert.equal(summary.edges[0]?.from,'a');assert.equal(summary.edges[0]?.to,'b');assert.equal(summary.edges[0]?.label,'next');assert.ok(Number(summary.nodes[1]!.x)>Number(summary.nodes[0]!.x));const arrow=scene.elements.find(element=>element.type==='arrow')!,firstNode=scene.elements.find(element=>element.id==='cd-node-ca978112ca1bbdca')!;assert.ok(Number(arrow.x)>Number(summary.nodes[0]!.x));assert.ok(Number(arrow.x)<Number(summary.nodes[1]!.x));assert.ok(scene.elements.indexOf(arrow)<scene.elements.indexOf(firstNode));
  scene=applyOperations(scene,diagramOperations(scene,{nodes:[{id:'b',label:'Done',shape:'ellipse',x:400,y:300}],edges:[{id:'flow',from:'a',to:'b'}]}));summary=summarizeDiagram(scene);assert.equal(summary.nodes.find(node=>node.id==='b')?.shape,'ellipse');assert.equal(summary.nodes.find(node=>node.id==='b')?.label,'Done');assert.equal(summary.edges.length,1);
  scene=applyOperations(scene,diagramOperations(scene,{delete:['b']}));summary=summarizeDiagram(scene);assert.deepEqual(summary.nodes.map(node=>node.id),['a']);assert.equal(summary.edges.length,0);
});

test('manual Excalidraw shapes remain understandable without Clawdraw metadata',()=>{
  const scene=applyOperations(emptyScene(),[{type:'add_shape',id:'manual',shape:'rectangle',x:10,y:20,width:100,height:60},{type:'add_text',id:'manual-text',text:'Human note',x:20,y:30}]);const summary=summarizeDiagram(scene);assert.equal(summary.nodes[0]?.id,'manual');assert.equal(summary.notes[0]?.text,'Human note');
});
