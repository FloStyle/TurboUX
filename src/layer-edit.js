import { allLayerControls, groupMembers, layerState, editGroup } from './hierarchy.js';
export function editLayerSelection(raw,screenId,ids,operation,groupId=null){
 const screen=raw.screens.find(s=>s.id===screenId);if(!screen)throw Error('Select an artboard first.');
 const groups=groupId?groupMembers(screen,groupId):{groups:[],controls:[]};const chosen=new Set([...ids,...groups.controls]);
 for(const c of screen.controls)if(chosen.has(c.id)&&c.type==='tabs'){for(const tab of c.tabs){chosen.add(tab.id);for(const child of tab.controls)chosen.add(child.id);}}
 const controls=allLayerControls(screen).filter(c=>chosen.has(c.id));
 if(!controls.length&&!groups.groups.length)return [];
 if(controls.some(c=>layerState(screen,c).locked)||groups.groups.some(id=>{const g=screen.groups.find(g=>g.id===id);return g.locked||layerState(screen,g).locked;}))throw Error('Unlock selected layers and descendants before modifying them.');
 if(operation==='duplicate'){
  if(controls.some(c=>c.type==='tabs'))throw Error('A screen supports one tab set. Duplicate its screen to copy tabs.');
  const before=new Set(allLayerControls(screen).map(c=>c.id));
  if(groupId)editGroup(raw,{screen:screenId,operation:'duplicate',id:groupId});
  else for(const control of controls){const copy=structuredClone(control);let n=1;const used=JSON.stringify(raw);while(used.includes('"'+control.id+'.copy-'+n+'"'))n++;copy.id=control.id+'.copy-'+n;copy.label+=' copy';const page=screen.controls.find(c=>c.type==='tabs')?.tabs.find(t=>t.controls.some(c=>c.id===control.id));(page?.controls??screen.controls).push(copy);}
  const copies=allLayerControls(screen).filter(c=>!before.has(c.id));const vp=raw.viewport??{width:1920,height:1080};for(const c of copies)if(c.box){c.box.x=Math.max(0,Math.min(vp.width-c.box.width,c.box.x+24));c.box.y=Math.max(0,Math.min(vp.height-c.box.height,c.box.y+24));c.box.order=(c.box.order??0)+1;}return copies.map(c=>c.id);
 }
 if(operation!=='delete')throw Error('Unknown layer operation');
 screen.controls=screen.controls.filter(c=>!chosen.has(c.id));for(const c of screen.controls)if(c.type==='tabs')for(const tab of c.tabs)tab.controls=tab.controls.filter(c=>!chosen.has(c.id));
 if(screen.groups)screen.groups=screen.groups.filter(g=>!groups.groups.includes(g.id));
 const remaining=new Set([...allLayerControls(screen).map(c=>c.id),...screen.controls.filter(c=>c.type==='tabs').flatMap(c=>c.tabs.map(t=>t.id))]);
 if(!remaining.has(screen.initialFocus)){const first=screen.controls.find(c=>['button','card','toggle','slider','dropdown','tabs'].includes(c.type));if(first)screen.initialFocus=first.type==='tabs'?first.initial:first.id;else delete screen.initialFocus;}
 if(screen.reference)screen.reference.hotspots=screen.reference.hotspots.filter(h=>!chosen.has(h.control));
 if(screen.navigation?.links)screen.navigation.links=screen.navigation.links.filter(l=>!chosen.has(l.from)).map(l=>Object.fromEntries(Object.entries(l).filter(([k,v])=>k==='from'||!chosen.has(v))));
 // Shared actions/settings remain intact; deleting visual layers must not change other callers.
 return [];
}
