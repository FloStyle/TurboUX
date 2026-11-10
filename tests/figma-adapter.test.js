import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {exportScene,importScene} from '../src/interchange.js';
import {appendBrick} from '../src/registry.js';
test('adapter coordinate conversion, tab children and asset metadata roundtrip under a minimal API harness',async()=>{
 const roots=[],messages=[];
 const make=type=>{const data={};return{type,children:[],x:0,y:0,width:100,height:100,visible:true,locked:false,rotation:0,fills:[],strokes:[],cornerRadius:0,appendChild(n){this.children.push(n);},resize(w,h){this.width=w;this.height=h;},setPluginData(k,v){data[k]=v;},getPluginData(k){return data[k]??'';},remove(){roots.splice(roots.indexOf(this),1);}};};
 const figma={showUI(){},loadFontAsync:async()=>{},createImage:()=>({hash:'local-image'}),createFrame:()=>{const n=make('FRAME');roots.push(n);return n;},createComponent:()=>make('COMPONENT'),createText:()=>make('TEXT'),currentPage:{selection:[]},viewport:{scrollAndZoomIntoView(){}},ui:{postMessage:m=>messages.push(m)}};
 vm.runInNewContext(readFileSync(new URL('../adapters/figma/code.js',import.meta.url),'utf8'),{figma,__html__:'',Uint8Array});
 const working=JSON.parse(readFileSync(new URL('../examples/pause-settings.json',import.meta.url))),screen=working.screens[0];screen.controls=[];delete screen.initialFocus;delete screen.navigation;
 const tabId=appendBrick(working,screen.id,'tabs'),tabs=screen.controls.find(c=>c.id===tabId);tabs.box={x:100,y:50,width:600,height:64};for(const page of tabs.tabs)for(const [i,c] of page.controls.entries())c.box={x:120,y:180+i*80,width:300,height:64};
 const imageId=appendBrick(working,screen.id,'image'),image=screen.controls.find(c=>c.id===imageId);image.box={x:800,y:100,width:300,height:200};image.appearance={image:'assets/local.png'};
 const current={working,revision:9},scene=exportScene(current);await figma.ui.onmessage({type:'import',scene,assets:[{name:'local.png',bytes:[1,2,3]}],components:true});assert.ok(!messages.at(-1).message.startsWith('Invalid'));
 const root=figma.currentPage.selection[0],tabNode=root.children.find(n=>JSON.parse(n.getPluginData('turboui')).id===tabId),page=tabNode.children.find(n=>n.getPluginData('turboui'));const child=page.children[0];child.x+=25;child.children[0].characters='Figma label';
 const imageNode=root.children.find(n=>JSON.parse(n.getPluginData('turboui')).id===imageId);assert.equal(imageNode.type,'COMPONENT');assert.equal(imageNode.fills[0].imageHash,'local-image');
 await figma.ui.onmessage({type:'export'});const roundtrip=JSON.parse(JSON.stringify(messages.at(-1).scene));assert.ok(roundtrip);const result=importScene(current,roundtrip);const restored=result.working.screens[0].controls.find(c=>c.id===tabId).tabs[0].controls[0];assert.equal(restored.box.x,145);assert.equal(restored.label,'Figma label');assert.deepEqual(result.working.actions,working.actions);assert.throws(()=>importScene({...current,revision:10},roundtrip),/revision conflict/);
});
