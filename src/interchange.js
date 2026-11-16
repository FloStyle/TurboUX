import { exportStructuredSvg, readStructuredSvg } from './svg-interchange.js';
import { parseSpec } from './spec.js';
import { groupMembers } from './hierarchy.js';
export function exportScene(snapshot){
 const raw=snapshot.working;
 function controlNode(control){return {id:control.id,type:control.type,name:control.label,box:control.box??null,appearance:control.appearance??null,preset:control.preset??null,material:control.material??null,motion:control.motion??[],sceneId:control.sceneId??null,children:control.type==='tabs'?control.tabs.map(tab=>({id:tab.id,type:'tab',name:tab.label,children:tab.controls.map(controlNode)})):[]};}
 function children(screen,parent){return [...(screen.groups??[]).filter(g=>g.parent===parent).map(group=>{const ids=groupMembers(screen,group.id).controls,boxes=screen.controls.filter(c=>ids.includes(c.id)&&c.box).map(c=>c.box);const x=boxes.length?Math.min(...boxes.map(b=>b.x)):0,y=boxes.length?Math.min(...boxes.map(b=>b.y)):0;return {id:group.id,type:'group',name:group.label,hidden:!!group.hidden,locked:!!group.locked,box:{x,y,width:boxes.length?Math.max(...boxes.map(b=>b.x+b.width))-x:8,height:boxes.length?Math.max(...boxes.map(b=>b.y+b.height))-y:8},children:children(screen,group.id)};}),...screen.controls.filter(c=>c.parent===parent).map(controlNode)];}
 return {format:'turboui-scene',version:1,coordinateSpace:'artboard',projectId:raw.id,baseRevision:snapshot.revision,viewport:raw.viewport??{width:1920,height:1080,safeArea:.06},tokens:raw.theme??{},showcaseResources:raw.scenes3d??[],gridPresets:raw.grids??[],nodes:raw.screens.map(screen=>({id:screen.id,type:'frame',name:screen.title,grid:screen.grid??null,backdropScene:screen.backdropScene??null,children:children(screen,undefined)})),losses:['3D resources are metadata only; Figma receives no live renderer. Scene edits are imported through scene.edit or scene JSON, not Figma styling import.','Reference captures and native assets are not embedded.','Interaction routes remain in the TurboUX project.','Group bounds are derived; child geometry is in artboard coordinates.']};
}
export function importScene(current,scene){
 if(scene?.format!=='turboui-scene'||scene.version!==1||scene.projectId!==current.working.id)throw new Error('Scene version/project mismatch');
 if(scene.baseRevision!==current.revision)throw new Error('Scene revision conflict. Export a fresh scene before exchanging edits.');
 if(scene.coordinateSpace!==undefined&&scene.coordinateSpace!=='artboard')throw new Error('Unsupported scene coordinate space');
 if(!Array.isArray(scene.nodes)||scene.nodes.length>100)throw new Error('Invalid scene nodes');
 if(scene.losses!==undefined&&(!Array.isArray(scene.losses)||scene.losses.length>100||scene.losses.some(note=>typeof note!=='string'||note.length>1000)))throw new Error('Invalid scene loss report');
 const raw=structuredClone(current.working),losses=[...(scene.losses??[])],seen=new Set();if(Object.keys(scene.tokens??{}).length)losses.push('Token changes are not imported; project theme retained.');
 if(scene.gridPresets!==undefined)raw.grids=structuredClone(scene.gridPresets);
 function visit(items,screen,parent,depth=0){
  if(!Array.isArray(items)||items.length>80||depth>40)throw new Error('Invalid scene hierarchy');
  for(const item of items){if(seen.has(item.id))throw new Error('Duplicate scene ID');seen.add(item.id);
   if(item.type==='group'){const group=screen.groups?.find(g=>g.id===item.id);if(!group){losses.push('Unknown group skipped: '+item.id);continue;}if(item.name)group.label=item.name;if(parent)group.parent=parent;else delete group.parent;for(const key of ['hidden','locked'])if(item[key]!==undefined)group[key]=item[key];visit(item.children??[],screen,group.id,depth+1);continue;}
   const control=screen.controls.find(c=>c.id===item.id);if(!control){losses.push('Unknown or nested control skipped: '+item.id);continue;}if(item.type!==control.type){losses.push('Type change skipped: '+item.id);continue;}if(item.name)control.label=item.name;if(parent)control.parent=parent;else delete control.parent;
   if(item.box)control.box=structuredClone(item.box);
   if(item.material){if(control.type==='card')control.material=structuredClone(item.material);else losses.push('Material skipped: '+item.id);}
   if(item.appearance)control.appearance=structuredClone(item.appearance);if(item.motion&&(control.motion!==undefined||!Array.isArray(item.motion)||item.motion.length))control.motion=structuredClone(item.motion);
   for(const field of Object.keys(item))if(!['id','type','name','box','material','motion','appearance','preset','children'].includes(field))losses.push('Unsupported field '+item.id+'.'+field);
   if(control.type==='tabs'&&item.children?.length){
    if(!Array.isArray(item.children)||item.children.length>8)throw new Error('Invalid tab pages');
    for(const page of item.children){if(seen.has(page.id))throw new Error('Duplicate scene ID');seen.add(page.id);const tab=control.tabs.find(t=>t.id===page.id);if(!tab){losses.push('Unknown tab page skipped: '+page.id);continue;}if(page.name)tab.label=page.name;if(!Array.isArray(page.children)||page.children.length>40)throw new Error('Invalid tab children');
     for(const child of page.children){if(seen.has(child.id))throw new Error('Duplicate scene ID');seen.add(child.id);const existing=tab.controls.find(c=>c.id===child.id);if(!existing||existing.type!==child.type){losses.push('Unknown/type-changed tab child skipped: '+child.id);continue;}if(child.name)existing.label=child.name;for(const key of ['box','appearance','material','motion'])if(child[key]!=null&&!(key==='motion'&&existing.motion===undefined&&Array.isArray(child.motion)&&child.motion.length===0))existing[key]=structuredClone(child[key]);}
    }
   }else if(item.children?.length)losses.push('Unsupported nested children: '+item.id);
  }
 }
 for(const frame of scene.nodes){if(frame.type!=='frame')throw new Error('Invalid frame structure');if(seen.has(frame.id))throw new Error('Duplicate scene ID');seen.add(frame.id);const screen=raw.screens.find(item=>item.id===frame.id);if(!screen){losses.push('Unknown frame skipped: '+frame.id);continue;}if(frame.name)screen.title=frame.name;if(frame.grid!==undefined){if(frame.grid===null)delete screen.grid;else screen.grid=structuredClone(frame.grid);}visit(frame.children,screen,undefined);screen.evidence={status:'proposed',method:'source-review',note:'Imported scene subset; unsupported styles reported.'};}
 parseSpec(JSON.stringify(raw));return {working:raw,losses:[...new Set(losses)]};
}

export function exportSvgScene(snapshot){return exportStructuredSvg(exportScene(snapshot));}
export function sceneInput(payload){if((payload.scene!==undefined)===(payload.svg!==undefined))throw Error("Provide exactly one scene JSON object or structured SVG string.");return payload.svg!==undefined?readStructuredSvg(payload.svg):payload.scene;}
