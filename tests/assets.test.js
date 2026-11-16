import test from 'node:test';import assert from 'node:assert/strict';
import {validateAssetBindings,assetDependencies} from '../src/assets.js';
import {executeProjectCommand} from '../src/commands.js';import {readProject} from '../src/editor.js';import {readFile} from 'node:fs/promises';
import {configureSharedAssets,ensureSnapshotAssets} from '../src/shared-assets.js';
test('Save-on-close dependency binding preserves baseline and leaves the open draft untouched',async()=>{
 const raw=JSON.parse(await readFile(new URL('../examples/pause-settings.json',import.meta.url),'utf8'));
 const current={baseline:structuredClone(raw),working:raw,editor:{positions:{}},revision:0,sessionDirty:true},before=structuredClone(current),id='a-'+'2'.repeat(64);
 globalThis.document={dispatchEvent(){}};
 try{
  configureSharedAssets(async(path)=>{assert.equal(path,'binary/import');return {id};});
  const prepared=await ensureSnapshotAssets(current,new Map([['assets/pause-reference.svg',new Blob(['fixture'])]]));
  assert.deepEqual(current,before);assert.deepEqual(prepared.baseline,before.baseline);assert.equal(prepared.revision,1);assert.deepEqual(prepared.editor.assets,{'assets/pause-reference.svg':[id]});
  assert.deepEqual(readProject(JSON.stringify({format:'turboui-project',version:1,...prepared})).baseline,before.baseline);
 }finally{delete globalThis.document;}
});
test('asset bindings survive command and JSON reopen without baseline mutation',async()=>{const raw=JSON.parse(await readFile(new URL('../examples/pause-settings.json',import.meta.url),'utf8'));const current={baseline:structuredClone(raw),working:raw,editor:{positions:{}},revision:0};const bindings={'assets/pause-reference.svg':['a-'+'1'.repeat(64)]};const next=executeProjectCommand(current,{type:'assets.bind',expectedRevision:0,origin:'human',summary:'Bind dependencies',payload:{bindings}});const reopened=readProject(JSON.stringify({format:'turboui-project',version:1,baseline:current.baseline,working:next.working,editor:next.editor,revision:next.revision}));assert.deepEqual(reopened.editor.assets,bindings);assert.deepEqual(current.baseline,raw);assert.ok(assetDependencies(current).includes('assets/pause-reference.svg'));assert.throws(()=>validateAssetBindings({'assets/../bad.png':bindings['assets/pause-reference.svg']}));});
