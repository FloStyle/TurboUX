import test from 'node:test';
import assert from 'node:assert/strict';
import {validateInput,resolveInputs,screenInputs} from '../src/input-domain.js';
import {executeProjectCommand} from '../src/commands.js';
import {readFileSync} from 'node:fs';

const fixture=()=>({format:'turboux-input',version:1,source:{adapter:'generic',readAt:'2026-11-16T00:00:00Z'},devices:[{id:'keyboard',kind:'keyboard'}],actions:[{id:'first',consumesInput:true},{id:'second',consumesInput:false},{id:'hold',consumesInput:true,triggers:[{type:'hold'}]}],contexts:[{id:'base',mappings:[{action:'first',key:'K',device:'keyboard'}]},{id:'overlay',mappings:[{action:'second',key:'K',device:'keyboard'}]},{id:'complex',mappings:[{action:'hold',key:'K',device:'keyboard'}]}],states:[{id:'equal',contexts:[{context:'base',priority:0},{context:'overlay',priority:0}]},{id:'shadow',contexts:[{context:'base',priority:1},{context:'overlay',priority:0}]},{id:'both',contexts:[{context:'base',priority:0},{context:'overlay',priority:1}]},{id:'unknown',contexts:[{context:'base',priority:0},{context:'complex',priority:0}]}],screens:[],decisions:[]});
const state=()=>({working:JSON.parse(readFileSync(new URL('../examples/pause-settings.json',import.meta.url))),editor:{positions:{},space:'frames-v1'},revision:0});
const command=(current,type,payload,origin='human')=>executeProjectCommand(current,{type,payload,origin,expectedRevision:current.revision,summary:type});

test('schema rejects unknown nested fields, dangling references and duplicate IDs',()=>{
 const doc=fixture();assert.equal(validateInput(doc),doc);
 const unknown=fixture();unknown.contexts[0].mappings[0].typo=true;assert.throws(()=>validateInput(unknown),/unknown field/);
 const dangling=fixture();dangling.states[0].contexts[0].context='missing';assert.throws(()=>validateInput(dangling),/Dangling/);
 const duplicate=fixture();duplicate.actions.push({...duplicate.actions[0]});assert.throws(()=>validateInput(duplicate),/Duplicate/);
});
test('resolver separates priority, ambiguity, consume and unknown semantics; UI and command reads agree without revision mutation',()=>{
 let current=command(state(),'input.import',{doc:fixture()},'import');
 for(const [id,kind]of [['equal','same-priority'],['shadow','priority-shadowed'],['both','both-fire'],['unknown','trigger-overlap']]){
  const pure=resolveInputs(current.working.inputs,id);assert(pure.conflicts.some(c=>c.kind===kind));
  const result=command(current,'input.resolve',{state:id});assert.deepEqual(result.result,pure);assert.equal(result.revision,current.revision);assert.equal(result.readOnly,true);
 }
 assert.equal(resolveInputs(fixture(),'unknown').keys[0].winner,null);
 assert.equal(resolveInputs(fixture(),'equal').keys[0].winner,null);
 assert.equal(resolveInputs(fixture(),'shadow').keys[0].winner,'first');
});
test('reimport retains valid screen intents and human decisions; reports missing links and stale edits fail',()=>{
 let current=command(state(),'input.import',{doc:fixture()},'import'),screen=current.working.start;
 current=command(current,'input.screen.link',{screen,state:'shadow',role:'base'});
 current=command(current,'input.intent.set',{screen,intent:'back',action:'first'});
 current=command(current,'input.decision.set',{subject:'action:first',topic:'note',value:'Reviewed by owner'});
 assert.throws(()=>command(current,'input.decision.set',{subject:'action:first',topic:'note',value:'Pretend approval'},'assistant'),/human decisions/);
 const incoming=fixture();incoming.states=incoming.states.filter(s=>s.id!=='shadow');
 current=command(current,'input.import',{doc:incoming},'import');
 assert.equal(current.working.inputs.decisions[0].origin,'human');assert.equal(current.working.inputs.screens[0].intents.back,'first');assert(current.result.dropped.some(s=>s.includes('shadow')));
 assert(screenInputs(current.working.inputs,screen).warnings.includes('back: no key on active device'));
 assert.throws(()=>executeProjectCommand(current,{type:'input.import',expectedRevision:0,origin:'import',summary:'stale',payload:{doc:fixture()}}),/Stale/);
});
test('authoring retains imported evidence and assistant replacement cannot forge human approval',()=>{
 let current=command(state(),'input.import',{doc:fixture()},'import');
 current=command(current,'input.mapping.set',{context:'base',action:'second',key:'J',device:'keyboard'});
 assert.equal(current.working.inputs.contexts[0].mappings.length,2);
 assert.equal(current.working.authoring.inputEvidence.contexts[0].mappings.length,1);
 assert.equal(current.working.inputs.contexts[0].evidence.status,'proposed');
 current=command(current,'input.state.context.set',{state:'shadow',context:'overlay',priority:5});
 assert.equal(resolveInputs(current.working.inputs,'shadow').keys.find(k=>k.key==='K').winner,'second');
 const forged=structuredClone(current.working);forged.inputs.decisions.push({subject:'action:first',topic:'note',value:'Approved',origin:'human'});
 assert.throws(()=>command(current,'project.replace',{working:forged},'assistant'),/Only human/);
});
