import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {executeProjectCommand} from '../src/commands.js';
import {commandCatalog} from '../src/command-catalog.js';
import {planModelEdits} from '../src/model-edit.js';
import {exportScene} from '../src/interchange.js';
import {componentRegistry,registerUserPreset,registerProjectPresets} from '../src/registry.js';
const state=()=>({working:JSON.parse(readFileSync(new URL('../examples/pause-settings.json',import.meta.url))),editor:{positions:{},space:'frames-v1'},revision:0});
const run=(s,type,payload,origin='human')=>executeProjectCommand(s,{type,payload,origin,expectedRevision:s.revision,summary:type});
test('style edits retain stable identity, update bindings and detach without losing appearance',()=>{
 let s=state(),screen=s.working.screens[0],control=screen.controls[0];const style={id:'accent',name:'Accent',fill:'#112233',ink:'#ffffff',hover:'#334455',fontSize:24,radius:4,spacing:12};
 s=run(s,'style.save',{style});s=run(s,'style.apply',{id:'accent',screen:screen.id,controls:[control.id]});s=run(s,'style.save',{style:{...style,name:'Renamed',fontSize:30}},'assistant');
 assert.equal(s.working.authoring.styles.length,1);assert.equal(s.working.screens[0].controls[0].appearance.fontSize,30);
 const before=s;s=run(s,'style.remove',{id:'accent'});assert.equal(s.working.screens[0].controls[0].appearance.fontSize,30);assert.equal(s.working.authoring.styleBindings[control.id],undefined);
 const restored=run(s,'history.restore',{working:before.working,editor:before.editor});assert.equal(restored.working.authoring.styles[0].name,'Renamed');assert.equal(restored.revision,s.revision+1);
 assert.throws(()=>run(s,'style.save',{style:{...style,fontSize:NaN}}),/fontSize/);
});
test('guidance is an explicit snapshot; deletion does not silently rewrite attached guidance',()=>{
 let s=state(),screen=s.working.start;s=run(s,'guidance.save',{skill:{id:'review',title:'Review',markdown:'# Original'}});s=run(s,'guidance.apply',{id:'review',screen});s=run(s,'guidance.save',{skill:{id:'review',title:'Updated',markdown:'# Updated'}});assert.equal(s.working.authoring.guidance[screen].markdown,'# Original');s=run(s,'guidance.remove',{id:'review'});assert.equal(s.working.authoring.guidance[screen].markdown,'# Original');s=run(s,'guidance.detach',{screen});assert.equal(s.working.authoring.guidance[screen],undefined);
});
test('layer commands preserve locking and revisioned history validation',()=>{
 let s=state(),screen=s.working.screens[0],control=screen.controls[0];s=run(s,'layer.boxes.set',{screen:screen.id,items:[{id:control.id,box:{x:10,y:10,width:300,height:80,locked:true}}]});
 assert.throws(()=>run(s,'layer.boxes.set',{screen:screen.id,items:[{id:control.id,box:{x:20,y:20,width:300,height:80}}]}),/locked/);
 assert.throws(()=>run(s,'layer.edit',{screen:screen.id,controls:[control.id],operation:'delete'}),/Unlock/);
 assert.throws(()=>run(s,'history.restore',{working:s.working,editor:{positions:{missing:{x:0,y:0}},space:'frames-v1'}}),/position/);
 let grouped=state();grouped=run(grouped,'group.edit',{screen:screen.id,operation:'create',id:'locked-parent',label:'Locked',controls:[control.id]});grouped=run(grouped,'group.edit',{screen:screen.id,operation:'patch',id:'locked-parent',fields:{locked:true}});grouped=run(grouped,'style.save',{style:{id:'locked-style',name:'Locked style',fill:'#112233',ink:'#ffffff',hover:'#334455',fontSize:24,radius:4,spacing:12}});assert.throws(()=>run(grouped,'style.apply',{id:'locked-style',screen:screen.id,controls:[control.id]}),/parent groups/);
});
test('catalogue includes explicit UI operations and bounded payload metadata',()=>{
 assert.equal(new Set(commandCatalog.map(c=>c.name)).size,commandCatalog.length);
 for(const name of ['style.save','guidance.detach','preset.remove','history.restore','layer.boxes.set','input.entity.save','input.decision.remove','input.resolve']){const c=commandCatalog.find(v=>v.name===name);assert(c,name);assert(c.ui&&c.description);assert.equal(c.payload.additionalProperties,false);}
});
test('property-form semantic batches preserve linked routes atomically and match exported model',()=>{
 const s=state(),candidate=structuredClone(s.working),screen=candidate.screens[0],control=screen.controls[0];candidate.viewport.width=1440;screen.title='Renamed';control.label='Authored label';control.appearance={fill:'#123456',ink:'#ffffff',fontSize:24};
 const edits=planModelEdits(s.working,candidate);assert(edits.some(e=>e.type==='control.upsert'));assert(edits.some(e=>e.type==='screen.fields'));assert(edits.some(e=>e.type==='project.fields'));
 const next=run(s,'model.batch',{edits});assert.deepEqual(next.working,candidate);assert.equal(next.revision,1);
 const scene=run(next,'project.export',{format:'scene'});assert.equal(scene.readOnly,true);assert.equal(scene.revision,next.revision);assert.deepEqual(scene.result,exportScene(next));
 assert.throws(()=>run(next,'model.batch',{edits:[{type:'action.remove',payload:{id:control.action}}]}),/unknown ID/);assert.deepEqual(next.working,candidate);
});
test('Play simulation shares navigation and remains read-only',()=>{
 const s=state(),screen=s.working.screens[0],target=screen.controls.find(c=>c.action&&!c.disabled);const next=run(s,'play.simulate',{steps:[{type:'activate',id:target.id},{type:'back'}]});assert(next.readOnly);assert.equal(next.revision,0);assert.equal(next.result.trace.length,2);assert(next.result.trace[0].screen);assert.deepEqual(s.working,state().working);
});
test('project preset overlays stay unique and restore the shared copy after switching projects',()=>{
 const shared=registerUserPreset({id:'test-scope-preset',name:'Shared',type:'text'});
 registerProjectPresets([{...shared,name:'Project A'}]);assert.equal(componentRegistry.filter(p=>p.id===shared.id).length,1);assert.equal(componentRegistry.find(p=>p.id===shared.id).name,'Project A');
 registerUserPreset({...shared.document,name:'Shared updated'});assert.equal(componentRegistry.find(p=>p.id===shared.id).name,'Project A');registerProjectPresets([]);assert.equal(componentRegistry.find(p=>p.id===shared.id).name,'Shared updated');assert.equal(componentRegistry.filter(p=>p.id===shared.id).length,1);
});
