import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const evidence=JSON.parse(readFileSync(new URL('../local-examples/current-game/palette-summary.json',import.meta.url)));
globalThis.document={getElementById:()=>({textContent:JSON.stringify({privateEntry:true,paletteEvidence:evidence,guide:[],text:{},images:{}})})};
const {componentRegistry,appendBrick}=await import('../src/registry.js');
const {parseSpec}=await import('../src/spec.js');
const {createState,active,reduce,visibleControls}=await import('../src/model.js');
const base=JSON.parse(readFileSync(new URL('../examples/pause-settings.json',import.meta.url)));
test('every generic and private mapped preset validates, roundtrips and preserves baseline',()=>{
 for(const preset of componentRegistry){const raw=structuredClone(base);const before=JSON.stringify(base);const id=appendBrick(raw,raw.start,preset.id);const control=raw.screens.find(s=>s.id===raw.start).controls.find(c=>c.id===id);const [width,height]=preset.size??[360,64];control.box={x:0,y:0,width,height};const parsed=parseSpec(JSON.stringify(raw));assert.ok(parsed.screens.get(raw.start).controls.some(c=>c.id===id));assert.equal(JSON.stringify(base),before);assert.ok(active(createState(parsed)));}
});
test('passive-only artboard has no runtime focus and rejects unsafe presentation',()=>{const raw=structuredClone(base);raw.screens[0].controls=[];delete raw.screens[0].initialFocus;delete raw.screens[0].navigation;appendBrick(raw,raw.screens[0].id,'text');const parsed=parseSpec(JSON.stringify(raw));assert.equal(active(createState(parsed)).focus,null);raw.screens[0].controls[0].appearance.image='https://remote.invalid/image.png';assert.throws(()=>parseSpec(JSON.stringify(raw)),/asset path/);});

test('authored tabs, dropdown values and modal Back share the runtime model',()=>{
 const raw=structuredClone(base),tabsId=appendBrick(raw,raw.start,'icon-tabs');const tabs=raw.screens[0].controls.find(c=>c.id===tabsId);tabs.box={x:100,y:50,width:600,height:64};const page=tabs.tabs[1];const dropdownId=appendBrick(raw,raw.start,'dropdown','Choice',page.id);const dropdown=page.controls.find(c=>c.id===dropdownId);dropdown.box={x:100,y:160,width:400,height:64};const dialogId=appendBrick(raw,raw.start,'dialog');const spec=parseSpec(JSON.stringify(raw));let state=createState(spec);state=reduce(spec,state,{type:'activate',id:page.id});assert.equal(active(state).tab,page.id);assert.ok(visibleControls(spec.screens.get(raw.start),active(state)).some(c=>c.id===dropdownId));state=reduce(spec,state,{type:'value',id:dropdownId,value:2});assert.equal(state.draft.get(dropdown.setting),2);state=reduce(spec,state,{type:'value',id:dropdownId,value:99});assert.equal(state.draft.get(dropdown.setting),2);state=reduce(spec,state,{type:'activate',id:dialogId});assert.equal(spec.screens.get(active(state).screen).kind,'modal');state=reduce(spec,state,{type:'back'});assert.equal(active(state).screen,raw.start);assert.equal(active(state).tab,page.id);
});
