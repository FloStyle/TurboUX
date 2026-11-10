import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const evidence=JSON.parse(readFileSync(new URL('../local-examples/current-game/palette-summary.json',import.meta.url)));
globalThis.document={getElementById:()=>({textContent:JSON.stringify({privateEntry:true,paletteEvidence:evidence,guide:[],text:{},images:{}})})};
const {componentRegistry,appendBrick}=await import('../src/registry.js');
const {parseSpec}=await import('../src/spec.js');
const {createState,active}=await import('../src/model.js');
const base=JSON.parse(readFileSync(new URL('../examples/pause-settings.json',import.meta.url)));
test('every generic and private mapped preset validates, roundtrips and preserves baseline',()=>{
 for(const preset of componentRegistry){const raw=structuredClone(base);const before=JSON.stringify(base);const id=appendBrick(raw,raw.start,preset.id);const control=raw.screens.find(s=>s.id===raw.start).controls.find(c=>c.id===id);const [width,height]=preset.size??[360,64];control.box={x:0,y:0,width,height};const parsed=parseSpec(JSON.stringify(raw));assert.ok(parsed.screens.get(raw.start).controls.some(c=>c.id===id));assert.equal(JSON.stringify(base),before);assert.ok(active(createState(parsed)));}
});
test('passive-only artboard has no runtime focus and rejects unsafe presentation',()=>{const raw=structuredClone(base);raw.screens[0].controls=[];delete raw.screens[0].initialFocus;delete raw.screens[0].navigation;appendBrick(raw,raw.screens[0].id,'text');const parsed=parseSpec(JSON.stringify(raw));assert.equal(active(createState(parsed)).focus,null);raw.screens[0].controls[0].appearance.image='https://remote.invalid/image.png';assert.throws(()=>parseSpec(JSON.stringify(raw)),/asset path/);});
