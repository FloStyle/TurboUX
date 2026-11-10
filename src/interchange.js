import { parseSpec } from './spec.js';
export function exportScene(snapshot){
 const raw=snapshot.working;return {format:'turboui-scene',version:1,projectId:raw.id,baseRevision:snapshot.revision,viewport:raw.viewport??{width:1920,height:1080,safeArea:.06},tokens:raw.theme??{},nodes:raw.screens.map(screen=>({id:screen.id,type:'frame',name:screen.title,children:screen.controls.map(control=>({id:control.id,type:control.type,name:control.label,box:control.box??null,appearance:control.appearance??null,preset:control.preset??null,material:control.material??null,motion:control.motion??[],children:control.type==='tabs'?control.tabs.map(tab=>({id:tab.id,type:'tab',name:tab.label,children:tab.controls.map(c=>({id:c.id,type:c.type,name:c.label,box:c.box??null}))})):[]}))})),losses:['Reference captures and native assets are not embedded.','Interaction routes remain in the TurboUI project, not Figma shapes.','Generic scene hierarchy is descriptive; arbitrary Figma layout/styles are outside the import subset.']};
}
export function importScene(current,scene){
 if(scene?.format!=='turboui-scene'||scene.version!==1||scene.projectId!==current.working.id)throw new Error('Scene version/project mismatch');
 if(scene.baseRevision!==current.revision)throw new Error('Scene revision conflict. Export a fresh scene before exchanging edits.');
 if(!Array.isArray(scene.nodes)||scene.nodes.length>100)throw new Error('Invalid scene nodes');
 if(scene.losses!==undefined&&(!Array.isArray(scene.losses)||scene.losses.length>100||scene.losses.some(note=>typeof note!=='string'||note.length>1000)))throw new Error('Invalid scene loss report');
 const raw=structuredClone(current.working),losses=[...(scene.losses??[])],seen=new Set();if(Object.keys(scene.tokens??{}).length)losses.push('Token changes are not imported; project theme retained.');
 for(const frame of scene.nodes){if(frame.type!=='frame'||!Array.isArray(frame.children)||frame.children.length>40)throw new Error('Invalid frame structure');if(seen.has(frame.id))throw new Error('Duplicate scene ID');seen.add(frame.id);const screen=raw.screens.find(item=>item.id===frame.id);if(!screen){losses.push('Unknown frame skipped: '+frame.id);continue;}if(frame.name)screen.title=frame.name;
 for(const item of frame.children??[]){if(seen.has(item.id))throw new Error('Duplicate scene ID');seen.add(item.id);const control=screen.controls.find(c=>c.id===item.id);if(!control){losses.push('Unknown or nested control skipped: '+item.id);continue;}if(item.type!==control.type){losses.push('Type change skipped: '+item.id);continue;}if(item.name)control.label=item.name;
 if(item.box&&control.type!=='tabs')control.box=structuredClone(item.box);
 if(item.material){if(control.type==='card')control.material=structuredClone(item.material);else losses.push('Material skipped: '+item.id);}
 if(item.appearance)control.appearance=structuredClone(item.appearance);
 if(item.motion)control.motion=structuredClone(item.motion);
 for(const field of Object.keys(item))if(!['id','type','name','box','material','motion','appearance','preset','children'].includes(field))losses.push('Unsupported field '+item.id+'.'+field);
 if(item.children?.length)losses.push('Nested children retained unchanged: '+item.id);
 }screen.evidence={status:'proposed',method:'source-review',note:'Imported scene subset; unsupported styles reported.'};}
 parseSpec(JSON.stringify(raw));return {working:raw,losses:[...new Set(losses)]};
}
