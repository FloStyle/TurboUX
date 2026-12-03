import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {exportHandoff} from '../src/handoff.js';
import {validatePreset} from '../src/preset.js';
test('handoff preserves authored geometry, hierarchy and behavior without claiming native mapping',()=>{
 const working=JSON.parse(readFileSync(new URL('../examples/pause-settings.json',import.meta.url)));
 const screen=working.screens[0],control=screen.controls[0];screen.groups=[{id:'group.one',label:'Group'}];control.parent='group.one';control.box={x:20,y:40,width:200,height:80};
 const before=JSON.stringify(working),report=exportHandoff({working,revision:7});
 assert.equal(report.revision,7);assert.deepEqual(report.screens[0].groups,screen.groups);assert.deepEqual(report.screens[0].widgets[0].geometry,control.box);assert.equal(report.screens[0].widgets[0].parent,'group.one');assert.equal(report.screens[0].widgets[0].native.confidence,'unresolved');assert.deepEqual(report.actions,working.actions);assert.equal(JSON.stringify(working),before);
});
test('shared presets cannot shadow bundled components',()=>{for(const id of ['button','glass-card','private-hero_card'])assert.throws(()=>validatePreset({id,name:'Custom',type:'button'}),/reserved/);assert.equal(validatePreset({id:'team-card',name:'Custom',type:'button'}).id,'team-card');});
