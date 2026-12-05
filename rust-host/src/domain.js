'use strict'; const modules=Object.create(null); globalThis.structuredClone=value=>JSON.parse(JSON.stringify(value));
modules["assets"]=(()=>{// Generated from typed/assets.ts by tools/package-typed.mjs. Edit the typed source.
function validateAssetBindings(value = {}) {
  if (!value || Array.isArray(value) || typeof value !== "object" || Object.keys(value).length > 256) throw new Error("Invalid asset bindings");
  for (const [path, ids] of Object.entries(value)) {
    if (path.length > 180 || !/^(assets\/[a-zA-Z0-9_./-]+|font:g-font-[a-z0-9-]+)$/.test(path) || path.includes("..") || !Array.isArray(ids) || !ids.length || ids.length > 30 || ids.some((id) => !/^a-[a-f0-9]{64}$/.test(id))) throw new Error("Invalid asset binding: " + path);
  }
  return JSON.parse(JSON.stringify(value));
}
function assetDependencies(project) {
  const found = /* @__PURE__ */ new Set();
  function walk(v) {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
      if (["image", "backgroundImage", "thumbnail"].includes(k) && typeof x === "string" && x.startsWith("assets/")) found.add(x);
      if (k === "fontFamily" && typeof x === "string" && x.startsWith("g-font-")) found.add("font:" + x);
      walk(x);
    }
  }
  walk(project.baseline);
  walk(project.working);
  return [...found].sort();
}

;return {validateAssetBindings,assetDependencies};})();
modules["hierarchy"]=(()=>{// Parent links describe real persistent groups. Geometry stays in artboard units.
function validateHierarchy(screen) {
 const groups=screen.groups??[];
 if(!Array.isArray(groups)||groups.length>40)throw new Error('A screen supports up to 40 layer groups.');
 const ids=new Map(),controls=new Set(screen.controls.map(c=>c.id));
 for(const group of groups){
  if(!group||Object.keys(group).some(k=>!['id','label','parent','hidden','locked'].includes(k))||typeof group.id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(group.id)||ids.has(group.id)||controls.has(group.id))throw new Error('Invalid or duplicate group ID.');
  if(typeof group.label!=='string'||!group.label.trim()||group.label.length>100)throw new Error('Group names require 1–100 characters.');
  for(const key of ['hidden','locked'])if(group[key]!==undefined&&typeof group[key]!=='boolean')throw new Error('Group '+key+' must be boolean.');
  ids.set(group.id,group);
 }
 for(const item of [...groups,...screen.controls]){
  let parent=item.parent;const visited=new Set([item.id]);
  while(parent!==undefined){if(!ids.has(parent)||visited.has(parent))throw new Error('Layer parent must be a group in this screen, without cycles.');visited.add(parent);parent=ids.get(parent).parent;}
 }
}

function allLayerControls(screen){return screen.controls.flatMap(c=>c.type==='tabs'?[c,...c.tabs.flatMap(t=>t.controls)]:[c]);}

function layerState(screen,control) {
 let hidden=Boolean(control.box?.hidden),locked=Boolean(control.box?.locked),parent=control.parent;
 const container=screen.controls.find(c=>c.type==='tabs'&&c.tabs.some(t=>t.controls.some(child=>child.id===control.id)));if(container){const inherited=layerState(screen,container);hidden||=inherited.hidden;locked||=inherited.locked;}
 const visited=new Set();
 while(parent&&!visited.has(parent)){visited.add(parent);const group=screen.groups?.find(g=>g.id===parent);if(!group)break;hidden||=Boolean(group.hidden);locked||=Boolean(group.locked);parent=group.parent;}
 return {hidden,locked};
}

function groupMembers(screen,id) {
 const groups=new Set([id]);let changed=true;
 while(changed){changed=false;for(const group of screen.groups??[])if(groups.has(group.parent)&&!groups.has(group.id)){groups.add(group.id);changed=true;}}
 return {groups:[...groups],controls:screen.controls.filter(c=>groups.has(c.parent)).map(c=>c.id)};
}

function editGroup(raw,payload) {
 const screen=raw.screens.find(s=>s.id===payload.screen);if(!screen)throw new Error('Unknown group screen.');screen.groups??=[];
 if(payload.operation==='create'){
  if(!Array.isArray(payload.controls)||!payload.controls.length||payload.controls.some(id=>!screen.controls.some(c=>c.id===id)))throw new Error('Choose existing layers to group.');
  screen.groups.push({id:payload.id,label:payload.label,...(payload.parent?{parent:payload.parent}:{})});
  for(const id of payload.controls)screen.controls.find(c=>c.id===id).parent=payload.id;
 }else{
  const group=screen.groups.find(g=>g.id===payload.id);if(!group)throw new Error('Unknown layer group.');
  if(payload.operation==='patch'){for(const[key,value]of Object.entries(payload.fields??{})){if(!['label','parent','hidden','locked'].includes(key))throw new Error('Unsupported group field.');if(key==='parent'&&!value)delete group.parent;else group[key]=value;}}
  else if(payload.operation==='duplicate'){
   const members=groupMembers(screen,group.id),mapping=new Map(),used=JSON.stringify(raw);
   for(const id of [...members.groups,...members.controls]){let n=1;while(used.includes('"'+id+'.copy-'+n+'"')||[...mapping.values()].includes(id+'.copy-'+n))n++;mapping.set(id,id+'.copy-'+n);}
   for(const source of [...screen.groups].filter(g=>members.groups.includes(g.id))){const copy=JSON.parse(JSON.stringify(source));copy.id=mapping.get(source.id);if(mapping.has(copy.parent))copy.parent=mapping.get(copy.parent);copy.label+=' copy';screen.groups.push(copy);}
   for(const source of [...screen.controls].filter(c=>members.controls.includes(c.id))){if(source.type==='tabs')throw new Error('Duplicate tab groups through the tab editor.');const copy=JSON.parse(JSON.stringify(source));copy.id=mapping.get(source.id);copy.parent=mapping.get(source.parent);copy.label+=' copy';screen.controls.push(copy);}
  }
  else if(payload.operation==='ungroup'){for(const item of [...screen.groups,...screen.controls])if(item.parent===group.id){if(group.parent)item.parent=group.parent;else delete item.parent;}screen.groups=screen.groups.filter(g=>g.id!==group.id);}
  else throw new Error('Unsupported group operation.');
 }
 validateHierarchy(screen);
 screen.evidence={status:'proposed',method:'source-review',note:'Authored persistent layer hierarchy; imported capture unchanged.'};
}
;return {validateHierarchy,allLayerControls,layerState,groupMembers,editGroup};})();
modules["layer-edit"]=(()=>{const { allLayerControls, groupMembers, layerState, editGroup }=modules["hierarchy"];
function editLayerSelection(raw,screenId,ids,operation,groupId=null){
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
;return {editLayerSelection};})();
modules["grid"]=(()=>{// Editable artboard guides; never game widgets or macro-canvas positions.
const idPattern=/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
function object(value,keys){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))throw new Error('Unsupported grid fields.');}
function number(value,min,max){if(!Number.isFinite(value)||value<min||value>max)throw new Error('Grid value must be between '+min+' and '+max+'.');}
function gridTemplate(id,name,reference=false){return {id,name,regular:true,stepX:reference?15:8,stepY:reference?5:8,padding:{left:80,right:80,top:60,bottom:60},columns:{count:reference?12:0,gutter:24},zones:{top:reference?64:0,bottom:reference?48:0},card:{width:reference?266:0,height:reference?352:0},guides:{x:[],y:[]},regions:[],note:reference?'Authored starter inspired by supplied reference. Only 15 × 5 units come from the annotation; other dimensions are editable proposals.':'Authored regular grid.'};}
function validateGrid(preset){object(preset,['id','name','regular','stepX','stepY','padding','columns','zones','card','guides','regions','note']);if(typeof preset.id!=='string'||preset.id.length>80||!idPattern.test(preset.id)||typeof preset.name!=='string'||!preset.name.trim()||preset.name.length>100)throw new Error('Grid requires a stable ID and name.');if(typeof preset.regular!=='boolean')throw new Error('Regular grid must be boolean.');number(preset.stepX,1,1024);number(preset.stepY,1,1024);object(preset.padding,['left','right','top','bottom']);for(const key of ['left','right','top','bottom'])number(preset.padding[key],0,3840);object(preset.columns,['count','gutter']);number(preset.columns.count,0,48);if(!Number.isInteger(preset.columns.count))throw new Error('Column count must be an integer.');number(preset.columns.gutter,0,1024);for(const [key,fields]of [['zones',['top','bottom']],['card',['width','height']]]){object(preset[key],fields);for(const field of fields)number(preset[key][field],0,3840);}object(preset.guides,['x','y']);for(const axis of ['x','y']){if(!Array.isArray(preset.guides[axis])||preset.guides[axis].length>100)throw new Error('Maximum 100 guides per axis.');for(const value of preset.guides[axis])number(value,0,10000);}if(!Array.isArray(preset.regions)||preset.regions.length>40)throw new Error('Maximum 40 guide regions.');const ids=new Set();for(const region of preset.regions){object(region,['id','name','x','y','width','height','snap']);if(typeof region.id!=='string'||!idPattern.test(region.id)||ids.has(region.id))throw new Error('Invalid/duplicate region ID.');ids.add(region.id);if(typeof region.name!=='string'||!region.name.trim()||region.name.length>80||typeof region.snap!=='boolean')throw new Error('Region requires name and snap flag.');for(const axis of ['x','y'])number(region[axis],0,10000);for(const size of ['width','height'])number(region[size],1,10000);}if(preset.note!==undefined&&(typeof preset.note!=='string'||preset.note.length>500))throw new Error('Grid note exceeds 500 characters.');return preset;}
function validateGrids(raw){const presets=raw.grids??[];if(!Array.isArray(presets)||presets.length>40)throw new Error('Maximum 40 grid presets.');const ids=new Set();for(const p of presets){validateGrid(p);if(ids.has(p.id))throw new Error('Duplicate grid preset ID.');ids.add(p.id);}for(const screen of raw.screens){if(screen.grid===undefined)continue;object(screen.grid,['preset','visible','snap','opacity']);if(!ids.has(screen.grid.preset))throw new Error('Unknown screen grid preset.');if(typeof screen.grid.visible!=='boolean'||typeof screen.grid.snap!=='boolean')throw new Error('Grid visibility and snapping must be boolean.');number(screen.grid.opacity,0,1);}}
function editGrid(raw,payload){raw.grids??=[];const screen=raw.screens.find(s=>s.id===payload.screen);if(payload.operation==='upsert'){const preset=JSON.parse(JSON.stringify(validateGrid(payload.preset))),index=raw.grids.findIndex(p=>p.id===preset.id);if(index<0)raw.grids.push(preset);else raw.grids[index]=preset;if(payload.screen){if(!screen)throw new Error('Unknown grid screen.');screen.grid={preset:preset.id,visible:true,snap:true,opacity:.25,...screen.grid,preset:preset.id};}}
 else if(payload.operation==='assign'){if(!screen)throw new Error('Select a screen for its grid.');if(payload.preset===null)delete screen.grid;else screen.grid={preset:payload.preset,visible:true,snap:true,opacity:.25,...screen.grid,...payload.fields,preset:payload.preset};}
 else if(payload.operation==='remove'){if(!raw.grids.some(p=>p.id===payload.id))throw new Error('Unknown grid preset.');const assigned=raw.screens.filter(s=>s.grid?.preset===payload.id);if(assigned.length&&!payload.detach)throw new Error('Grid is assigned to screens; explicit detach required.');for(const s of assigned)delete s.grid;raw.grids=raw.grids.filter(p=>p.id!==payload.id);}
 else throw new Error('Unknown grid operation.');validateGrids(raw);}
function gridGeometry(preset,viewport){const p=preset.padding,left=Math.min(p.left,viewport.width),right=Math.max(left,viewport.width-p.right),top=Math.min(p.top,viewport.height),bottom=Math.max(top,viewport.height-p.bottom),contentTop=Math.min(bottom,top+preset.zones.top),contentBottom=Math.max(contentTop,bottom-preset.zones.bottom);const x=[left,right],y=[top,bottom,contentTop,contentBottom],regions=[{name:'Safe area',x:left,y:top,width:right-left,height:bottom-top,kind:'safe'}];if(preset.zones.top)regions.push({name:'Tab navigation',x:left,y:top,width:right-left,height:contentTop-top,kind:'zone'});if(preset.zones.bottom)regions.push({name:'Input prompts',x:left,y:contentBottom,width:right-left,height:bottom-contentBottom,kind:'zone'});const count=preset.columns.count,width=count?(right-left-(count-1)*preset.columns.gutter)/count:0;if(width>0)for(let i=0;i<count;i++){const start=left+i*(width+preset.columns.gutter);x.push(start,start+width);regions.push({name:'Column '+(i+1),x:start,y:contentTop,width,height:contentBottom-contentTop,kind:'column'});}if(preset.card.width&&preset.card.height){regions.push({name:'Card dimensions',x:left,y:contentTop,width:preset.card.width,height:preset.card.height,kind:'card'});x.push(left+preset.card.width);y.push(contentTop+preset.card.height);}x.push(...preset.guides.x);y.push(...preset.guides.y);for(const r of preset.regions){regions.push({...r,kind:'custom'});if(r.snap){x.push(r.x,r.x+r.width);y.push(r.y,r.y+r.height);}}return{x:[...new Set(x)].filter(v=>v>=0&&v<=viewport.width),y:[...new Set(y)].filter(v=>v>=0&&v<=viewport.height),regions};}
function snapGridPoint(preset,viewport,point,tolerance=6){const geometry=gridGeometry(preset,viewport),result={...point};for(const [axis,step]of [['x',preset.stepX],['y',preset.stepY]]){let value=preset.regular?Math.round(point[axis]/step)*step:point[axis],distance=Infinity;for(const guide of geometry[axis])if(Math.abs(guide-point[axis])<=tolerance&&Math.abs(guide-point[axis])<distance){value=guide;distance=Math.abs(guide-point[axis]);}result[axis]=value;}return result;}
;return {gridTemplate,validateGrid,validateGrids,editGrid,gridGeometry,snapGridPoint};})();
modules["google-assets"]=(()=>{// Download data only. Remote CSS is parsed for allowlisted binary URLs, never installed.
function googleFamily(input){let value=input.trim();if(value.startsWith('https://')){const url=new URL(value);if(url.hostname!=='fonts.google.com'||!url.pathname.startsWith('/specimen/'))throw new Error('Use a Google Fonts specimen URL or family name.');value=decodeURIComponent(url.pathname.slice(10)).replaceAll('+',' ');}if(!/^[A-Za-z][A-Za-z0-9 -]{0,69}$/.test(value))throw new Error('Invalid font family.');return value;}
function googleIcon(input){let value=input.trim();if(value.startsWith('https://')){const url=new URL(value);if(url.hostname!=='fonts.google.com'||url.pathname!=='/icons')throw new Error('Use a Google Icons URL or icon name.');value=url.searchParams.get('icon.query')??'';}if(!/^[a-z][a-z0-9_]{0,79}$/.test(value))throw new Error('Use one exact Material Symbols icon name, such as home.');return value;}
function fontURLs(css){const urls=[...css.matchAll(/url\((https:\/\/fonts\.gstatic\.com\/[^)\s]+)\)/g)].map(m=>m[1]);if(!urls.length||urls.length>30)throw new Error('No supported font binaries in Google response.');for(const text of urls){const url=new URL(text);if(url.hostname!=='fonts.gstatic.com'||url.username||url.password||url.protocol!=='https:')throw new Error('Unsupported font host.');}return [...new Set(urls)];}
function validVector(paths){return Array.isArray(paths)&&paths.length>0&&paths.length<=40&&paths.every(p=>typeof p==='string'&&p.length<=24000&&/^[MmZzLlHhVvCcSsQqTtAa0-9.,+eE\s-]+$/.test(p));}
async function downloadData(url,max=3000000){const response=await fetch(url,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(20000)});if(!response.ok)throw new Error('Download failed ('+response.status+'). Check the name and connection.');const bytes=new Uint8Array(await response.arrayBuffer());if(bytes.length>max)throw new Error('Asset exceeds download limit.');return bytes;}
;return {googleFamily,googleIcon,fontURLs,validVector,downloadData};})();
modules["showcase"]=(()=>{const rad=Math.PI/180,deg=180/Math.PI;
const rigModes=['2DAxisClampedOrbit','2DAxisFreeOrbit','1DAxisRotate','HeroShot'];
function spherical(offset){const distance=Math.hypot(...offset);return {yaw:Math.atan2(offset[1],offset[0])*deg,pitch:Math.atan2(offset[2],Math.hypot(offset[0],offset[1]))*deg,distance};}
function offsetOf(state){const p=state.pitch*rad,y=state.yaw*rad,d=state.distance;return [d*Math.cos(p)*Math.cos(y),d*Math.cos(p)*Math.sin(y),d*Math.sin(p)];}
function unrealVector(v){return [v[1],v[2],-v[0]];}
function cropValues(crop,lens,aspect=16/9){const scale=!crop.enabled?1:crop.auto?Math.max(1,1/(1-2*Math.min(Math.max(Math.abs(crop.x),Math.abs(crop.y)),.45))):crop.scale,vfov=2*Math.atan(lens.sensorHeight/(2*lens.focal))*deg;return {scale,vfov,hfov:2*Math.atan(lens.sensorHeight*aspect/(2*lens.focal))*deg,effectiveFov:2*Math.atan(Math.tan(vfov*rad/2)/scale)*deg,pivot:[.5-scale*(crop.enabled?crop.x:0),.5-scale*(crop.enabled?crop.y:0)]};}
function showcaseTemplate(id='showcase-1'){return {version:1,id,name:'Showcase',nodes:[{id:'subject',name:'Car-sized box',type:'box',position:[0,0,70],size:[450,200,140],color:'#777b80',visible:true},{id:'ground',name:'Ground',type:'ground',position:[0,0,0],size:[6000,6000,1],color:'#343638',visible:true},{id:'dome',name:'Dome background',type:'dome',position:[0,0,0],size:[10000,10000,10000],color:'#45494e',visible:true},{id:'key',name:'Key light',type:'light',position:[-300,500,900],size:[1,1,1],color:'#ffffff',intensity:3,visible:true}],rig:{mode:'2DAxisClampedOrbit',preset:'default',invertX:1,invertY:1,autoRotate:false},lens:{focal:24,sensorHeight:13.5,aperture:5.6,renderScale:1,vignette:.4},crop:{enabled:true,x:-.095,y:-.087,auto:true,scale:1.235,radius:0},presets:[{id:'default',name:'Default',offset:[-1000,1000,300],pivot:[0,0,70],lookAt:[0,0,0],lookAtEnabled:false,duration:.6},{id:'far-rear',name:'FarRear',offset:[1000,1000,300],pivot:[0,0,70],lookAt:[0,0,0],lookAtEnabled:false,duration:.6}]};}
function obj(value,keys){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k)))throw new Error('Unsupported showcase fields.');}
function num(n,min,max){if(!Number.isFinite(n)||n<min||n>max)throw new Error('Showcase numeric value outside '+min+'..'+max);}
function vector(v,min=-100000,max=100000){if(!Array.isArray(v)||v.length!==3)throw new Error('Expected three scene coordinates.');v.forEach(n=>num(n,min,max));}
function identity(v){if(typeof v.id!=='string'||! /^[a-z][a-z0-9._-]{0,79}$/.test(v.id)||typeof v.name!=='string'||!v.name.trim()||v.name.length>100)throw new Error('Scene item requires stable ID and name.');}
function validateShowcase(scene){obj(scene,['version','id','name','nodes','rig','lens','crop','presets']);identity(scene);if(scene.version!==1)throw new Error('Unsupported scene version.');if(!Array.isArray(scene.nodes)||scene.nodes.length>32||!Array.isArray(scene.presets)||!scene.presets.length||scene.presets.length>20)throw new Error('Scene item limit.');const ids=new Set();for(const n of scene.nodes){obj(n,['id','name','type','position','size','color','visible','intensity','parent']);identity(n);if(ids.has(n.id))throw new Error('Duplicate scene node.');ids.add(n.id);if(!['box','ground','dome','light'].includes(n.type)||typeof n.visible!=='boolean'||!/^#[a-f0-9]{6}$/i.test(n.color))throw new Error('Unsupported scene node.');if(n.parent!==undefined&&(typeof n.parent!=='string'||! /^[a-z][a-z0-9._-]{0,79}$/.test(n.parent)))throw new Error('Invalid node parent.');vector(n.position);vector(n.size,.1,20000);if(n.intensity!==undefined)num(n.intensity,0,20);}for(const n of scene.nodes){const seen=new Set([n.id]);let parent=n.parent;while(parent){if(!ids.has(parent)||seen.has(parent))throw new Error('Invalid scene hierarchy.');seen.add(parent);parent=scene.nodes.find(x=>x.id===parent).parent;}}
 const presets=new Set();for(const p of scene.presets){obj(p,['id','name','offset','pivot','lookAt','lookAtEnabled','duration']);identity(p);if(presets.has(p.id))throw new Error('Duplicate preset.');presets.add(p.id);vector(p.offset);vector(p.pivot);vector(p.lookAt);num(Math.hypot(...p.offset),200,2000);if(p.duration!==undefined)num(p.duration,0,10);if(typeof p.lookAtEnabled!=='boolean')throw new Error('Invalid look-at switch.');}obj(scene.rig,['mode','preset','invertX','invertY','autoRotate']);if(!rigModes.includes(scene.rig.mode)||!presets.has(scene.rig.preset)||![1,-1].includes(scene.rig.invertX)||![1,-1].includes(scene.rig.invertY)||typeof scene.rig.autoRotate!=='boolean')throw new Error('Invalid camera rig.');obj(scene.lens,['focal','sensorHeight','aperture','renderScale','vignette']);num(scene.lens.focal,24,70);num(scene.lens.sensorHeight,13.5,13.5);num(scene.lens.aperture,1,32);num(scene.lens.renderScale,.25,2);num(scene.lens.vignette,0,1);obj(scene.crop,['enabled','x','y','auto','scale','radius']);if(typeof scene.crop.enabled!=='boolean'||typeof scene.crop.auto!=='boolean')throw new Error('Invalid crop switches.');num(scene.crop.x,-.45,.45);num(scene.crop.y,-.45,.45);num(scene.crop.scale,1,10);num(scene.crop.radius,0,.5);return scene;}
function validateShowcases(raw){const scenes=raw.scenes3d??[];if(!Array.isArray(scenes)||scenes.length>20)throw new Error('Maximum20 scenes.');const ids=new Set();for(const scene of scenes){validateShowcase(scene);if(ids.has(scene.id))throw new Error('Duplicate scene.');ids.add(scene.id);}for(const screen of raw.screens){if(screen.backdropScene!==undefined&&!ids.has(screen.backdropScene))throw new Error('Unknown backdrop scene.');for(const c of screen.controls.flatMap(c=>c.type==='tabs'?c.tabs.flatMap(t=>t.controls):[c]))if(c.sceneId!==undefined&&(!ids.has(c.sceneId)||c.type!=='scene'))throw new Error('Unknown scene element.');}}
function editShowcase(raw,p){raw.scenes3d??=[];if(p.operation==='upsert'){const value=JSON.parse(JSON.stringify(validateShowcase(p.scene))),index=raw.scenes3d.findIndex(s=>s.id===value.id);if(index<0)raw.scenes3d.push(value);else raw.scenes3d[index]=value;}
 else if(p.operation==='assign'){const screen=raw.screens.find(s=>s.id===p.screen);if(!screen)throw new Error('Unknown screen.');if(p.control){const c=screen.controls.flatMap(c=>c.type==='tabs'?c.tabs.flatMap(t=>t.controls):[c]).find(c=>c.id===p.control);if(!c||c.type!=='scene')throw new Error('Select a 3D scene element.');if(p.scene===null)delete c.sceneId;else c.sceneId=p.scene;}else if(p.scene===null)delete screen.backdropScene;else screen.backdropScene=p.scene;}
 else if(p.operation==='remove'){if(raw.screens.some(s=>s.backdropScene===p.id||s.controls.flatMap(c=>c.type==='tabs'?c.tabs.flatMap(t=>t.controls):[c]).some(c=>c.sceneId===p.id)))throw new Error('Detach scene instances before deleting.');if(!raw.scenes3d.some(s=>s.id===p.id))throw new Error('Unknown scene.');raw.scenes3d=raw.scenes3d.filter(s=>s.id!==p.id);}else throw new Error('Unknown scene command.');validateShowcases(raw);}
function rigState(scene){const p=scene.presets.find(p=>p.id===scene.rig.preset);return {...spherical(p.offset),pivot:[...p.pivot],lookAt:p.lookAtEnabled?[...p.lookAt]:[0,0,0],pending:[0,0,0],transition:null,hasUserDirected:false,direction:1,delay:1.5};}
function transitionRig(state,preset,reduced=false){const target={...spherical(preset.offset),pivot:[...preset.pivot],lookAt:preset.lookAtEnabled?[...preset.lookAt]:[0,0,0]};state.pending=[0,0,0];if((preset.duration??1)<=0||reduced){Object.assign(state,target,{transition:null,delay:1.5});return;}const yawDelta=((target.yaw-state.yaw+540)%360)-180;target.yaw=state.yaw+(yawDelta===-180?180:yawDelta);state.transition={from:{yaw:state.yaw,pitch:state.pitch,distance:state.distance,pivot:[...state.pivot],lookAt:[...state.lookAt]},target,alpha:0,duration:preset.duration??1};}
function stepRig(state,scene,dt,input={},reduced=false){dt=Math.max(0,Math.min(dt,.1));if(state.transition){const t=state.transition;t.alpha=Math.min(1,t.alpha+dt/t.duration);const a=Math.sin(t.alpha*Math.PI/2);for(const key of ['yaw','pitch','distance'])state[key]=t.from[key]+(t.target[key]-t.from[key])*a;for(const key of ['pivot','lookAt'])state[key]=t.from[key].map((n,i)=>n+(t.target[key][i]-n)*a);if(t.alpha===1){Object.assign(state,t.target);state.transition=null;state.delay=1.5;}return state;}
 const active=(input.x||input.y||input.zoom||input.mouseX||input.mouseY||input.wheel);if(active){state.hasUserDirected=true;if(input.x||input.mouseX)state.direction=Math.sign(input.x||input.mouseX);}
 if(scene.rig.mode!=='HeroShot'){state.pending[0]+=input.mouseX??0;state.pending[1]+=input.mouseY??0;state.pending[2]+=input.wheel??0;const mouse=state.pending.map((n,i)=>n*(1-Math.exp(-(i===2?8:12)*dt)));state.pending=state.pending.map((n,i)=>Math.abs(n-mouse[i])<.01?0:n-mouse[i]);state.yaw+=((input.x??0)*120*dt+mouse[0]*.36)*scene.rig.invertX;if(scene.rig.mode!=='1DAxisRotate')state.pitch+=((input.y??0)*80*dt+mouse[1]*.24)*scene.rig.invertY;if(scene.rig.mode==='2DAxisClampedOrbit')state.pitch=Math.max(-80,Math.min(80,state.pitch));const factor=Math.max(.1,Math.min(10,1-((input.zoom??0)*dt+mouse[2]*.15)*.2));state.distance=Math.max(200,Math.min(2000,state.distance*factor));}
 state.delay=Math.max(0,state.delay-dt);if(scene.rig.autoRotate&&!reduced&&!state.hasUserDirected&&!state.delay&&scene.rig.mode!=='HeroShot')state.yaw+=state.direction*30*dt;return state;}
;return {rigModes,spherical,offsetOf,unrealVector,cropValues,showcaseTemplate,validateShowcase,validateShowcases,editShowcase,rigState,transitionRig,stepRig};})();
modules["input-schema"]=(()=>{const inputSchema = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "turboux-input/1",
  "title": "TurboUX input document v1",
  "description": "Engine-neutral description of input actions, mapping contexts, input states, screens and review decisions. Engine-specific data goes in `native` objects, keyed by the adapter id.",
  "type": "object",
  "additionalProperties": false,
  "required": ["format", "version", "source", "devices", "actions", "contexts", "states"],
  "properties": {
    "format": { "const": "turboux-input" },
    "version": { "const": 1 },
    "id": { "type": "string" },
    "title": { "type": "string" },
    "source": {
      "type": "object", "additionalProperties": false, "required": ["adapter", "readAt"],
      "properties": {
        "adapter": { "type": "string", "description": "adapter identifier" },
        "adapterVersion": { "type": "string" },
        "engine": { "type": "string", "description": "e.g. 5.8.4" },
        "revision": { "type": "string", "description": "VCS revision the data was read at" },
        "readAt": { "type": "string", "format": "date-time" },
        "method": { "$ref": "#/$defs/method" },
        "note": { "type": "string" }
      }
    },
    "devices": {
      "type": "array",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["id", "kind"],
        "properties": {
          "id": { "$ref": "#/$defs/id" },
          "kind": { "enum": ["keyboard", "mouse", "gamepad", "touch", "other"] },
          "label": { "type": "string" },
          "keyPattern": { "type": "string", "description": "Regex that assigns a key to this device, e.g. ^Gamepad_" }
        }
      }
    },
    "actions": {
      "type": "array",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["id"],
        "properties": {
          "id": { "$ref": "#/$defs/id" },
          "label": { "type": "string" },
          "description": { "type": "string" },
          "group": { "type": "string", "description": "Folder or feature group" },
          "valueType": { "enum": ["digital", "axis1d", "axis2d", "axis3d"] },
          "consumesInput": { "type": "boolean" },
          "triggersWhenPaused": { "type": "boolean" },
          "triggers": { "$ref": "#/$defs/stack" },
          "modifiers": { "$ref": "#/$defs/stack" },
          "display": {
            "type": "object", "additionalProperties": false,
            "properties": {
              "remapName": { "type": ["string", "null"], "description": "Player-mappable name; null = not exposed for remap" },
              "displayName": { "type": "string" },
              "category": { "type": "string" },
              "metadataStatus": { "enum": ["ok", "missing", "mismatch", "unknown"] },
              "metadataNote": { "type": "string" }
            }
          },
          "evidence": { "$ref": "#/$defs/evidence" },
          "native": { "$ref": "#/$defs/native" }
        }
      }
    },
    "contexts": {
      "type": "array",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["id", "mappings"],
        "properties": {
          "id": { "$ref": "#/$defs/id" },
          "label": { "type": "string" },
          "mappings": {
            "type": "array",
            "items": {
              "type": "object", "additionalProperties": false, "required": ["action", "key"],
              "properties": {
                "action": { "$ref": "#/$defs/id" },
                "key": { "type": "string", "description": "Opaque engine key name" },
                "device": { "$ref": "#/$defs/id" },
                "triggers": { "$ref": "#/$defs/stack" },
                "modifiers": { "$ref": "#/$defs/stack" },
                "remapName": { "type": ["string", "null"] }
              }
            }
          },
          "evidence": { "$ref": "#/$defs/evidence" },
          "native": { "$ref": "#/$defs/native" }
        }
      }
    },
    "states": {
      "type": "array",
      "description": "A named set of active contexts (adapter-defined input state asset).",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["id", "contexts"],
        "properties": {
          "id": { "$ref": "#/$defs/id" },
          "label": { "type": "string" },
          "priority": { "type": "number" },
          "mode": { "enum": ["game", "ui", "game-and-ui", "other"] },
          "flags": {
            "type": "object", "description": "Engine-neutral booleans, e.g. showCursor, flushInput, ignoreLook, ignoreMove, lockGear",
            "additionalProperties": { "type": "boolean" }
          },
          "contexts": {
            "type": "array",
            "items": {
              "type": "object", "additionalProperties": false, "required": ["context", "priority"],
              "properties": { "context": { "$ref": "#/$defs/id" }, "priority": { "type": "number" } }
            }
          },
          "evidence": { "$ref": "#/$defs/evidence" },
          "native": { "$ref": "#/$defs/native" }
        }
      }
    },
    "screens": {
      "type": "array",
      "description": "Optional. Links to UX screens (TurboUX flow screen ids) and their states.",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["id", "states"],
        "properties": {
          "id": { "$ref": "#/$defs/id" },
          "label": { "type": "string" },
          "states": {
            "type": "array",
            "items": {
              "type": "object", "additionalProperties": false, "required": ["state", "evidence"],
              "properties": { "state": { "$ref": "#/$defs/id" }, "role": { "enum": ["base", "overlay"] }, "evidence": { "$ref": "#/$defs/evidence" } }
            }
          },
          "intents": {
            "type": "object", "description": "Semantic intent -> input action id, e.g. back -> menu.back",
            "additionalProperties": { "$ref": "#/$defs/id" }
          },
          "image": { "type": "string", "description": "Relative asset path; optional" }
        }
      }
    },
    "decisions": {
      "type": "array",
      "description": "Human review records (remap review, conflict verdicts). Never derived.",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["subject", "topic", "value"],
        "properties": {
          "subject": { "type": "string", "description": "Ref like action:IA_Jump, state:GIS_Driving, conflict:<id>" },
          "topic": { "enum": ["remappable", "linkedGroup", "note", "conflictVerdict", "other"] },
          "value": { "type": ["string", "boolean"] },
          "author": { "type": "string" },
          "origin": { "enum": ["human", "assistant", "import"] },
          "at": { "type": "string", "format": "date-time" }
        }
      }
    },
    "derived": {
      "type": "object",
      "description": "Optional cache of computed results (conflicts, resolved tables). Readers must be able to recompute it; it is never the source of truth.",
      "properties": {
        "computedAt": { "type": "string", "format": "date-time" },
        "resolverVersion": { "type": "string" },
        "conflicts": {
          "type": "array",
          "items": {
            "type": "object", "required": ["id", "state", "key", "entries", "kind"],
            "properties": {
              "id": { "type": "string" },
              "state": { "$ref": "#/$defs/id" },
              "key": { "type": "string" },
              "kind": { "enum": ["same-priority", "priority-shadowed", "both-fire", "trigger-overlap"] },
              "entries": {
                "type": "array",
                "items": {
                  "type": "object", "required": ["context", "action", "priority"],
                  "properties": { "context": { "type": "string" }, "action": { "type": "string" }, "priority": { "type": "number" }, "triggers": { "$ref": "#/$defs/stack" } }
                }
              }
            }
          }
        }
      }
    }
  },
  "$defs": {
    "id": { "type": "string", "minLength": 1, "maxLength": 200 },
    "method": { "enum": ["source-review", "native-capture", "browser-replay", "synthetic", "manual"] },
    "evidence": {
      "type": "object", "additionalProperties": false, "required": ["status", "method"],
      "properties": {
        "status": { "enum": ["observed", "proposed"] },
        "method": { "$ref": "#/$defs/method" },
        "note": { "type": "string" }
      }
    },
    "stack": {
      "type": "array",
      "items": {
        "type": "object", "additionalProperties": false, "required": ["type"],
        "properties": {
          "type": { "type": "string", "description": "e.g. pressed, released, hold, tap, chorded, negate, swizzle, deadzone" },
          "params": { "type": "object" },
          "native": { "type": "string", "description": "Raw engine text, kept for traceability" }
        }
      }
    },
    "native": {
      "type": "object",
      "description": "Adapter-owned data, keyed by adapter id. Core never interprets it.",
      "additionalProperties": { "type": "object" }
    }
  }
}
;
;return {inputSchema};})();
modules["input-domain"]=(()=>{const { inputSchema }=modules["input-schema"];

// The connector schema is data. This bounded validator implements its vocabulary,
// including closed objects; it never evaluates device regexes or native metadata.
function validateInput(doc) {
  if (JSON.stringify(doc).length > 750000) throw Error('Input document exceeds 750 KB.');
  function visit(value, schema, path) {
    if(schema.$ref) return visit(value,inputSchema.$defs[schema.$ref.split('/').pop()],path);
    const types=Array.isArray(schema.type)?schema.type:[schema.type];
    const kind=value===null?'null':Array.isArray(value)?'array':typeof value;
    if(schema.type&&!types.includes(kind))throw Error(path+': expected '+types.join('/'));
    if(schema.const!==undefined&&value!==schema.const)throw Error(path+': invalid version or format');
    if(schema.enum&&!schema.enum.includes(value))throw Error(path+': unsupported value');
    if(kind==='string'&&((schema.minLength&&value.length<schema.minLength)||(schema.maxLength&&value.length>schema.maxLength)||value.length>20000))throw Error(path+': invalid length');
    if(kind==='number'&&!Number.isFinite(value))throw Error(path+': non-finite number');
    if(kind==='array'){if(value.length>5000)throw Error(path+': too many items');value.forEach((v,i)=>visit(v,schema.items??{},path+'['+i+']'));}
    if(kind==='object'){
      for(const key of schema.required??[])if(!Object.hasOwn(value,key))throw Error(path+': missing '+key);
      for(const [key,v]of Object.entries(value)){
        if(['__proto__','constructor','prototype'].includes(key))throw Error(path+': unsafe property');
        const child=schema.properties?.[key];
        if(child)visit(v,child,path+'.'+key);
        else if(schema.additionalProperties===false)throw Error(path+': unknown field '+key);
        else if(typeof schema.additionalProperties==='object')visit(v,schema.additionalProperties,path+'.'+key);
      }
    }
  }
  visit(doc,inputSchema,'inputs');
  const ids={};for(const kind of ['devices','actions','contexts','states','screens']){ids[kind]=new Set();for(const item of doc[kind]??[]){if(ids[kind].has(item.id))throw Error('Duplicate '+kind+' ID: '+item.id);ids[kind].add(item.id);}}
  const ref=(kind,id)=>{if(!ids[kind].has(id))throw Error('Dangling '+kind+' reference: '+id);};
  for(const context of doc.contexts)for(const m of context.mappings){ref('actions',m.action);if(m.device)ref('devices',m.device);}
  for(const state of doc.states)for(const c of state.contexts)ref('contexts',c.context);
  for(const screen of doc.screens??[]){for(const s of screen.states)ref('states',s.state);for(const action of Object.values(screen.intents??{}))ref('actions',action);}
  return doc;
}

function resolveInputs(doc, stateIds, device='all') {
  const states=(Array.isArray(stateIds)?stateIds:[stateIds]).map(id=>doc.states.find(s=>s.id===id));
  if(states.some(s=>!s))throw Error('Unknown input state.');
  const contextMap=new Map();for(const state of states)for(const ref of state.contexts){const old=contextMap.get(ref.context);if(!old||ref.priority>old.priority)contextMap.set(ref.context,{...ref});}
  const contexts=[...contextMap.values()].sort((a,b)=>b.priority-a.priority||a.context.localeCompare(b.context));
  const byKey=new Map();
  for(const ref of contexts)for(const mapping of doc.contexts.find(c=>c.id===ref.context).mappings){
    if(device!=='all'&&mapping.device!==device)continue;
    const action=doc.actions.find(a=>a.id===mapping.action),triggers=[...(action.triggers??[]),...(mapping.triggers??[])],modifiers=[...(action.modifiers??[]),...(mapping.modifiers??[])];
    const unknown=modifiers.length>0||triggers.some(t=>!['pressed','released','down'].includes(t.type))||action.valueType&&action.valueType!=='digital';
    const entry={context:ref.context,priority:ref.priority,action:action.id,key:mapping.key,device:mapping.device??'unknown',consumes:action.consumesInput??null,triggers,unknown};
    const token=entry.device+'\u0000'+entry.key;if(!byKey.has(token))byKey.set(token,[]);byKey.get(token).push(entry);
  }
  const keys=[],conflicts=[];
  for(const entries of byKey.values()){
    const top=entries.filter(e=>e.priority===entries[0].priority),unique=[...new Set(top.map(e=>e.action))];
    const ambiguous=unique.length>1,unknown=entries.some(e=>e.unknown),winner=ambiguous||unknown?null:top[0].action;
    const row={key:entries[0].key,device:entries[0].device,winner,status:unknown?'unknown':ambiguous?'ambiguous':'resolved',entries};keys.push(row);
    if(new Set(entries.map(e=>e.action)).size<2)continue;
    const kinds=[];
    if(ambiguous)kinds.push('same-priority');
    if(entries.some(e=>e.priority<entries[0].priority))kinds.push(top.every(e=>e.consumes===true)?'priority-shadowed':top.every(e=>e.consumes===false)?'both-fire':'consume-unknown');
    if(new Set(entries.map(e=>JSON.stringify(e.triggers))).size>1)kinds.push('trigger-overlap');
    if(unknown)kinds.push('semantics-unknown');
    for(const kind of kinds)conflicts.push({id:[...states.map(s=>s.id),row.device,row.key,kind].join('|'),state:states.map(s=>s.id).join('+'),key:row.key,device:row.device,kind,entries});
  }
  return {contexts,keys,conflicts,limits:'Static mapping simulation; complex triggers, modifiers and axes are unknown. No engine runtime equivalence.'};
}

function screenInputs(doc,screenId,device='all'){
  const screen=doc.screens?.find(s=>s.id===screenId),table=resolveInputs(doc,(screen?.states??[]).map(s=>s.state),device),warnings=[];
  if(!screen?.intents?.back)warnings.push('No Back intent binding');
  for(const [intent,action]of Object.entries(screen?.intents??{})){const rows=table.keys.filter(k=>k.entries.some(e=>e.action===action));if(!rows.length)warnings.push(intent+': no key on active device');else if(!rows.some(k=>k.winner===action))warnings.push(intent+': shadowed, ambiguous or unknown');}
  return {...table,screen:screenId,intents:screen?.intents??{},warnings};
}

function queryInputs(doc,query,args={}){
  const used=new Set(doc.states.flatMap(s=>s.contexts.flatMap(c=>doc.contexts.find(v=>v.id===c.context).mappings.map(m=>m.action))));
  if(query==='actionsWithoutRemapName')return doc.actions.filter(a=>!a.display?.remapName);
  if(query==='actionsMetadataNotOk')return doc.actions.filter(a=>a.display?.metadataStatus!=='ok');
  if(query==='actionsInNoState')return doc.actions.filter(a=>!used.has(a.id));
  if(query==='actionsDeviceOnly')return doc.actions.filter(a=>{const m=doc.contexts.flatMap(c=>c.mappings).filter(m=>m.action===a.id);return m.length&&m.every(m=>m.device===args.device);});
  if(query==='statesWithEmptyContext')return doc.states.filter(s=>s.contexts.some(c=>!doc.contexts.find(v=>v.id===c.context).mappings.length));
  if(query==='keyUsage')return doc.states.flatMap(s=>resolveInputs(doc,s.id).keys.filter(k=>k.key===args.key).map(k=>({state:s.id,...k})));
  if(query==='decisionsPending')return doc.actions.filter(a=>!doc.decisions?.some(d=>d.subject==='action:'+a.id&&d.topic===args.topic&&d.origin==='human'));
  throw Error('Unknown input query.');
}

function resolveScreenKey(working,screen,key,device='keyboard'){
 if(!working.inputs)return null;const table=screenInputs(working.inputs,screen,device),row=table.keys.find(r=>r.key===key);
 if(!row)return table.contexts.length&&(['Enter','Backspace',' '].includes(key)||working.authoring?.deviceProfile?.keyboard?.[key])?{handled:true,status:'unmapped'}:null;
 return {handled:true,intent:Object.entries(table.intents).find(([,action])=>action===row.winner)?.[0],status:row.status};
}

function inputCommand(working,type,payload,origin){
  let doc=working.inputs;
  if(type==='input.import'){
    const next=structuredClone(validateInput(payload.doc)),report={retained:[],dropped:[],importedConflicts:next.derived?.conflicts?.length??0};
    next.screens??=[];next.decisions=(next.decisions??[]).map(d=>({...d,origin:'import'}));
    const subjectExists=subject=>{const [kind,...rest]=subject.split(':');const id=rest.join(':');return kind==='conflict'?next.states.some(s=>resolveInputs(next,s.id).conflicts.some(c=>c.id===id)):({action:next.actions,state:next.states,context:next.contexts}[kind]??[]).some(x=>x.id===id);};
    for(const old of doc?.screens??[]){const linked=structuredClone(old);linked.states=linked.states.filter(s=>{const ok=next.states.some(n=>n.id===s.state);if(!ok)report.dropped.push('screen '+old.id+' / state '+s.state);return ok;});for(const [intent,a]of Object.entries(linked.intents??{}))if(!next.actions.some(n=>n.id===a)){delete linked.intents[intent];report.dropped.push('intent '+old.id+'/'+intent);}if(working.screens.some(s=>s.id===old.id)){next.screens=next.screens.filter(s=>s.id!==old.id);next.screens.push(linked);report.retained.push('screen '+old.id);}else report.dropped.push('screen '+old.id);}
    for(const d of doc?.decisions??[]){if(subjectExists(d.subject)){next.decisions=next.decisions.filter(n=>n.subject!==d.subject||n.topic!==d.topic);next.decisions.push(d);report.retained.push(d.subject+'/'+d.topic);}else report.dropped.push(d.subject+'/'+d.topic);}
    delete next.derived;working.inputs=validateInput(next);working.authoring??={};working.authoring.inputImportReport=report;
    const evidence=structuredClone(payload.doc);delete evidence.derived;working.authoring.inputEvidence=evidence;return report;
  }
  if(!doc)throw Error('Import an input document first.');
  if(type==='input.resolve')return payload.screen?screenInputs(doc,payload.screen,payload.device):resolveInputs(doc,payload.state,payload.device);
  if(type==='input.conflicts')return (payload.state?[payload.state]:doc.states.map(s=>s.id)).flatMap(s=>resolveInputs(doc,s,payload.device).conflicts);
  if(type==='input.query')return queryInputs(doc,payload.query,payload.args);
  if(type==='input.export'){
    if(payload.format===undefined||payload.format==='json')return structuredClone(doc);
    if(payload.format==='review-csv'){const quote=value=>'"'+String(value??'').replaceAll('"','""')+'"';return ['subject,topic,value,origin',...(doc.decisions??[]).map(d=>[d.subject,d.topic,d.value,d.origin].map(quote).join(','))].join('\n');}
    throw Error('Choose json or review-csv input export.');
  }
  if(type==='input.entity.save'||type==='input.entity.remove'){
    if(!['devices','actions','contexts','states'].includes(payload.kind))throw Error('Choose devices, actions, contexts or states.');
    if(type==='input.entity.save'){
      const value=structuredClone(payload.value);if(!value||typeof value.id!=='string'||!value.id.trim())throw Error('Provide a stable record ID.');
      if(payload.kind!=='devices')value.evidence={status:'proposed',method:'manual',note:'Authored proposal; imported evidence retained separately.'};
      const index=doc[payload.kind].findIndex(v=>v.id===value.id);if(index<0)doc[payload.kind].push(value);else doc[payload.kind][index]=value;
    }else{
      if(!doc[payload.kind].some(v=>v.id===payload.id))throw Error('Unknown input record.');
      const subject=payload.kind.slice(0,-1)+':'+payload.id;if(doc.decisions?.some(d=>d.subject===subject))throw Error('Remove or retain the review decisions before deleting their subject.');
      doc[payload.kind]=doc[payload.kind].filter(v=>v.id!==payload.id);
    }
  }else if(type==='input.mapping.remove'){
    const context=doc.contexts.find(c=>c.id===payload.context);if(!context||!Number.isInteger(payload.index)||payload.index<0||payload.index>=context.mappings.length)throw Error('Choose an existing mapping index.');context.mappings.splice(payload.index,1);context.evidence={status:'proposed',method:'manual',note:'Mapping removed from proposal; original evidence retained.'};
  }else if(type==='input.intent.remove'){
    const screen=doc.screens?.find(s=>s.id===payload.screen);if(!screen?.intents||!Object.hasOwn(screen.intents,payload.intent))throw Error('Unknown screen intent.');delete screen.intents[payload.intent];
  }else if(type==='input.decision.remove'){
    const decisions=doc.decisions??[],target=decisions.find(d=>d.subject===payload.subject&&d.topic===payload.topic&&d.origin===payload.origin);if(!target)throw Error('Unknown decision.');if(origin!=='human'&&target.origin!==origin)throw Error('Assistant commands cannot remove human or imported decisions.');doc.decisions=decisions.filter(d=>d!==target);
  }else if(type==='input.mapping.set'){
    const context=doc.contexts.find(c=>c.id===payload.context);if(!context)throw Error('Unknown context');
    if(!doc.actions.some(a=>a.id===payload.action)||!doc.devices.some(d=>d.id===payload.device)||typeof payload.key!=='string'||!payload.key.trim()||payload.key.length>200)throw Error('Choose a valid action, device and key');
    const mapping={action:payload.action,key:payload.key,device:payload.device};
    if(payload.index===undefined)context.mappings.push(mapping);else {if(!Number.isInteger(payload.index)||payload.index<0||payload.index>=context.mappings.length)throw Error('Unknown mapping index');context.mappings[payload.index]=mapping;}
    context.evidence={status:'proposed',method:'manual',note:'Authored mapping proposal; imported snapshot retained separately. No engine write.'};
  }else if(type==='input.state.context.set'){
    const state=doc.states.find(s=>s.id===payload.state);if(!state||!doc.contexts.some(c=>c.id===payload.context)||!Number.isFinite(payload.priority))throw Error('Choose a valid state, context and finite priority');
    state.contexts=state.contexts.filter(c=>c.context!==payload.context);if(!payload.remove)state.contexts.push({context:payload.context,priority:payload.priority});
    state.evidence={status:'proposed',method:'manual',note:'Authored context activation proposal; runtime unverified.'};
  }else if(type==='input.action.patch'){
    const action=doc.actions.find(a=>a.id===payload.action);if(!action)throw Error('Unknown action');
    for(const [key,value]of Object.entries(payload.fields??{})){if(!['label','description','display','consumesInput','triggers','modifiers'].includes(key))throw Error('Unsupported action field');action[key]=structuredClone(value);}
    action.evidence={status:'proposed',method:'manual',note:'Authored action metadata proposal; runtime unverified.'};
  }else if(type==='input.screen.link'||type==='input.intent.set'){
    if(!working.screens.some(s=>s.id===payload.screen))throw Error('Unknown canvas screen');
    doc.screens??=[];let screen=doc.screens.find(s=>s.id===payload.screen);if(!screen){screen={id:payload.screen,states:[]};doc.screens.push(screen);}
    if(type==='input.screen.link'){if(!doc.states.some(s=>s.id===payload.state))throw Error('Unknown state');if(payload.remove)screen.states=screen.states.filter(s=>s.state!==payload.state);else {if(payload.role==='base')screen.states=screen.states.filter(s=>s.role!=='base');screen.states=screen.states.filter(s=>s.state!==payload.state);screen.states.push({state:payload.state,role:payload.role??'base',evidence:{status:'proposed',method:'manual',note:'Authored screen link; activation unverified.'}});}}
    else {if(!doc.actions.some(a=>a.id===payload.action))throw Error('Unknown action');if(!['back','activate','pause','secondary','tertiary','view','up','down','left','right','previous-tab','next-tab'].includes(payload.intent))throw Error('Unsupported intent');screen.intents??={};screen.intents[payload.intent]=payload.action;}
  }else if(type==='input.decision.set'){
    const [kind,...rest]=String(payload.subject).split(':'),id=rest.join(':');const valid=kind==='conflict'?doc.states.some(s=>resolveInputs(doc,s.id).conflicts.some(c=>c.id===id)):({action:doc.actions,state:doc.states,context:doc.contexts}[kind]??[]).some(x=>x.id===id);if(!valid)throw Error('Decision subject does not resolve');
    doc.decisions??=[];const existing=doc.decisions.find(d=>d.subject===payload.subject&&d.topic===payload.topic&&d.origin==='human');
    if(existing&&origin!=='human')throw Error('Assistant proposals cannot overwrite human decisions');
    doc.decisions=doc.decisions.filter(d=>d.subject!==payload.subject||d.topic!==payload.topic||d.origin!==origin);
    doc.decisions.push({subject:payload.subject,topic:payload.topic,value:payload.value,origin,author:origin,at:payload.at??new Date().toISOString()});
  }else throw Error('Unsupported input command');
  validateInput(doc);return null;
}
;return {validateInput,resolveInputs,screenInputs,queryInputs,resolveScreenKey,inputCommand};})();
modules["spec"]=(()=>{const { validateInput }=modules["input-domain"];
const { validateShowcases }=modules["showcase"];
const { validVector }=modules["google-assets"];
const { validateGrids }=modules["grid"];
const { validateHierarchy }=modules["hierarchy"];
const MAX_SPEC_BYTES = 1024 * 1024;

const idPattern = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const assetPattern = /^assets\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp|svg)$/i;
// A live screen takes its picture from the local service, never from a file path chosen by the document.
const livePicturePattern = /^\/live\/[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*\/thumb\/[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*\.png$/;

function check(ok, path, expected) {
  if (!ok) throw new Error(path + ': ' + expected);
}

function record(value, path, fields) {
  check(value && typeof value === 'object' && !Array.isArray(value), path, 'expected an object');
  for (const key of Object.keys(value)) {
    check(fields.includes(key), path, 'unknown field "' + key + '"');
  }
}

function list(value, path, min, max) {
  check(Array.isArray(value) && value.length >= min && value.length <= max, path,
    'expected an array with ' + min + ' to ' + max + ' entries');
  return value;
}

function label(value, path, limit = 200) {
  check(typeof value === 'string' && value.trim().length > 0 && value.length <= limit, path,
    'expected text up to ' + limit + ' characters');
}

function identifier(value, path) {
  check(typeof value === 'string' && value.length <= 80 && value.trim() === value && idPattern.test(value), path, 'expected a stable ID');
}

function choice(value, path, allowed) {
  check(allowed.includes(value), path, 'expected one of ' + allowed.join(', '));
}

function unique(map, entry, path) {
  identifier(entry.id, path + '.id');
  check(!map.has(entry.id), path + '.id', 'duplicate ID ' + entry.id);
  map.set(entry.id, entry);
}

function member(map, value, path) {
  identifier(value, path);
  check(map.has(value), path, 'unknown ID ' + value);
}

function evidence(value, path) {
  record(value, path, ['status', 'method', 'note']);
  choice(value.status, path + '.status', ['observed', 'proposed']);
  choice(value.method, path + '.method', ['synthetic', 'native-capture', 'source-review', 'browser-replay']);
  check(value.status !== 'observed' || value.method !== 'synthetic', path,
    'synthetic examples must be marked proposed');
  label(value.note, path + '.note', 400);
}

function setting(entry, path, settings) {
  const fields = ['id', 'type', 'initial'];
  if (entry?.type === 'integer') fields.push('min', 'max', 'step');
  record(entry, path, fields);
  unique(settings, entry, path);
  choice(entry.type, path + '.type', ['boolean', 'integer']);
  if (entry.type === 'boolean') {
    check(typeof entry.initial === 'boolean', path + '.initial', 'expected a boolean');
    return;
  }
  check([entry.min, entry.max, entry.step, entry.initial].every(Number.isSafeInteger), path,
    'expected safe integers for min, max, step and initial');
  const span = entry.max - entry.min;
  check(Number.isSafeInteger(span) && span > 0 && entry.step > 0 && span % entry.step === 0 &&
    entry.initial >= entry.min && entry.initial <= entry.max &&
    (entry.initial - entry.min) % entry.step === 0, path, 'range and initial must align to the step');
}

const art = ['orbit', 'signal', 'terrain', 'tower'];
const directions = ['up', 'down', 'left', 'right'];

function validatePresentation(raw) {
  const viewport = raw.viewport === undefined ? { width: 1920, height: 1080, safeArea: 0.06 } : raw.viewport;
  const theme = raw.theme === undefined ? { palette: 'ember', density: 'standard' } : raw.theme;
  record(viewport, 'viewport', ['width', 'height', 'safeArea']);
  check(Number.isInteger(viewport.width) && viewport.width >= 320 && viewport.width <= 3840 &&
    Number.isInteger(viewport.height) && viewport.height >= 180 && viewport.height <= 2160 &&
    viewport.width / viewport.height >= 0.6 && viewport.width / viewport.height <= 3.5,
    'viewport', 'expected canvas dimensions with an aspect ratio between 0.6 and 3.5');
  check(Number.isFinite(viewport.safeArea) && viewport.safeArea >= 0 && viewport.safeArea <= 0.15,
    'viewport.safeArea', 'expected a fraction from 0 to 0.15');
  record(theme, 'theme', ['palette', 'density']);
  choice(theme.palette, 'theme.palette', ['ember', 'aqua', 'violet']);
  choice(theme.density, 'theme.density', ['standard', 'compact']);
  return { viewport, theme };
}

function validateScreenPreview(screen, screens, start, path, screenControls) {
  if (screen.lane !== undefined) label(screen.lane, path + '.lane', 50);
  if (screen.layout !== undefined) {
    const at = path + '.layout';
    const layout = screen.layout;
    record(layout, at, ['type', 'columns', 'eyebrow', 'art', 'detailTitle']);
    const types = screen.kind === 'modal' ? ['dialog'] : ['list', 'detail', 'grid', 'hero'];
    choice(layout.type, at + '.type', types);
    if (layout.eyebrow !== undefined) label(layout.eyebrow, at + '.eyebrow', 60);
    if (layout.detailTitle !== undefined) label(layout.detailTitle, at + '.detailTitle', 60);
    if (layout.art !== undefined) choice(layout.art, at + '.art', art);
    if (layout.type === 'grid' || layout.type === 'dialog') {
      check(Number.isInteger(layout.columns) && layout.columns >= 1 && layout.columns <= 4,
        at + '.columns', 'expected one to four columns');
      check(!screen.controls.some(control => control.type === 'tabs'), at, 'grids and dialogs use a flat control list');
    } else {
      check(layout.columns === undefined, at + '.columns', 'only grids and dialogs define columns');
    }
  }
  if (screen.navigation !== undefined) {
    const at = path + '.navigation';
    const nav = screen.navigation;
    record(nav, at, ['mode', 'wrap', 'links']);
    if (nav.mode !== undefined) choice(nav.mode, at + '.mode', ['linear', 'horizontal', 'grid']);
    if (nav.mode === 'grid') {
      check(screen.layout?.type === 'grid' || screen.kind === 'modal', at + '.mode', 'expected a grid or dialog layout');
    }
    if (nav.wrap !== undefined) check(typeof nav.wrap === 'boolean', at + '.wrap', 'expected a boolean');
    const sources = new Set();
    list(nav.links === undefined ? [] : nav.links, at + '.links', 0, 80).forEach((link, index) => {
      const edge = at + '.links[' + index + ']';
      record(link, edge, ['from', ...directions]);
      member(screenControls, link.from, edge + '.from');
      check(!sources.has(link.from), edge + '.from', 'duplicate navigation source');
      sources.add(link.from);
      for (const direction of directions) {
        if (link[direction] !== undefined) member(screenControls, link[direction], edge + '.' + direction);
      }
    });
  }
  if (screen.states !== undefined) {
    const ids = new Map();
    list(screen.states, path + '.states', 1, 8).forEach((state, index) => {
      const at = path + '.states[' + index + ']';
      record(state, at, ['id', 'label', 'kind', 'title', 'message']);
      unique(ids, state, at);
      choice(state.kind, at + '.kind', ['loading', 'empty', 'notice']);
      label(state.label, at + '.label', 50);
      label(state.title, at + '.title', 80);
      label(state.message, at + '.message', 400);
    });
  }
  if (screen.previewPath !== undefined) {
    const at = path + '.previewPath';
    const route = list(screen.previewPath, at, 1, 16);
    check(route[0] === start && route.at(-1) === screen.id && new Set(route).size === route.length,
      at, 'expected a unique path from the root to this screen');
    let modal = false;
    for (const id of route) {
      member(screens, id, at);
      const kind = screens.get(id).kind;
      check(!modal || kind === 'modal', at, 'a menu cannot open above a modal');
      modal = kind === 'modal';
    }
  }
}

function controls(entries, path, context, nested = false) {
  let hasTabs = false;
  const { actions, settings, allControls, screenControls } = context;
  list(entries, path, nested ? 1 : 0, 40).forEach((entry, index) => {
    const at = path + '[' + index + ']';
    const fields = ['id', 'type', 'label', 'detail', 'box', 'material', 'motion', 'appearance', 'preset', 'parent', 'sceneId'];
    const kind = entry?.type;
    if (kind === 'tabs') fields.push('initial', 'tabs');
    else fields.push('disabled', 'enabledWhen', 'art', 'tone', 'badge');
    if (kind === 'button' || kind === 'card') fields.push('action');
    if (['toggle','slider','dropdown'].includes(kind)) fields.push('setting');
    if(kind==='dropdown')fields.push('options');
    record(entry, at, fields);
    if(nested&&entry.parent!==undefined)throw new Error('Tab children inherit their tab container; external group parent is unsupported.');
    if(entry.preset!==undefined)label(entry.preset,at+'.preset',80);
    if(entry.appearance!==undefined){const a=entry.appearance;record(a,at+'.appearance',['fill','ink','border','radius','fontSize','fontFamily','icon','align','image','items','padding','hoverFill']);for(const key of ['fill','ink','border','hoverFill'])if(a[key]!==undefined)check(/^#[0-9a-fA-F]{6}$/.test(a[key]),at+'.appearance.'+key,'expected six-digit sRGB hex');for(const [key,min,max]of [['radius',0,200],['fontSize',8,240],['padding',0,200]])if(a[key]!==undefined)check(Number.isFinite(a[key])&&a[key]>=min&&a[key]<=max,at+'.appearance.'+key,'outside presentation bounds');if(a.fontFamily!==undefined)check(/^[a-zA-Z][a-zA-Z0-9 -]{0,99}$/.test(a.fontFamily),at+'.appearance.fontFamily','invalid font family');if(a.icon!==undefined){record(a.icon,at+'.appearance.icon',['paths','viewBox','name']);check(validVector(a.icon.paths)&&/^(0 0 24 24|0 0 960 960|0 -960 960 960)$/.test(a.icon.viewBox),at+'.appearance.icon','invalid icon geometry');label(a.icon.name,at+'.appearance.icon.name',80);}if(a.align!==undefined)choice(a.align,at+'.appearance.align',['left','center','right']);if(a.image!==undefined)check(assetPattern.test(a.image),at+'.appearance.image','expected local asset path');if(a.items!==undefined)list(a.items,at+'.appearance.items',0,40).forEach((v,i)=>label(v,at+'.appearance.items['+i+']',200));}
    if(entry.motion!==undefined){
      list(entry.motion,at+'.motion',0,8).forEach((track,index)=>{const where=at+'.motion['+index+']';record(track,where,['trigger','duration','easing','from','to']);choice(track.trigger,where+'.trigger',['enter','exit','hover','focus','press']);choice(track.easing,where+'.easing',['linear','ease-in','ease-out','ease-in-out']);check(Number.isFinite(track.duration)&&track.duration>=0&&track.duration<=2000,where+'.duration','duration must be 0..2000 ms');for(const side of ['from','to']){record(track[side],where+'.'+side,['opacity','x','y','scale','brightness']);for(const [key,value]of Object.entries(track[side])){const limits={opacity:[0,1],x:[-500,500],y:[-500,500],scale:[.1,3],brightness:[0,4]}[key];check(Number.isFinite(value)&&value>=limits[0]&&value<=limits[1],where+'.'+side+'.'+key,'value outside motion bounds');}}});
    }
    if (entry.material !== undefined) {
      const m=entry.material;
      record(m,at+'.material',['recipe','opacity','overlayText','radius','pixelLocked','strokePixels','strokeRelative','safety','textureScale','fitWidth','backgroundFitWidth','colorTile','background','gradient','hoverBrightness','selected','showLabel','badgeNew','badgeLock','badgeOwned','color','stroke','image','backgroundImage']);
      if(m.opacity!==undefined)check(Number.isFinite(m.opacity)&&m.opacity>=0&&m.opacity<=1,at+'.material.opacity','expected preview opacity in 0..1');
      if(m.overlayText!==undefined)check(typeof m.overlayText==='string'&&m.overlayText.length<=120,at+'.material.overlayText','expected text up to 120 characters');
      check(kind==='card' && m.recipe==='rounded-tile-v1',at+'.material','supported card recipe required');
      for(const [key,min,max] of [['radius',0,.6],['strokePixels',0,32],['strokeRelative',0,.5],['safety',0,1],['textureScale',0,2],['hoverBrightness',0,4]])check(Number.isFinite(m[key])&&m[key]>=min&&m[key]<=max,at+'.material.'+key,'value outside recipe bounds');
      for(const key of ['pixelLocked','fitWidth','backgroundFitWidth','colorTile','background','gradient','selected','showLabel','badgeNew','badgeLock','badgeOwned'])check(typeof m[key]==='boolean',at+'.material.'+key,'expected boolean');
      for(const key of ['color','stroke'])check(Array.isArray(m[key])&&m[key].length===3&&m[key].every(v=>Number.isFinite(v)&&v>=0&&v<=1),at+'.material.'+key,'expected linear RGB in 0..1');
      for(const key of ['image','backgroundImage'])if(m[key]!==undefined)check(typeof m[key]==='string'&&assetPattern.test(m[key]),at+'.material.'+key,'expected local assets image path');
    }
    if (entry.box !== undefined) {
      record(entry.box, at + '.box', ['x','y','width','height','hidden','locked','order']);
      check(!nested||kind!=='tabs',at+'.box','nested tab sets are unsupported');
      for (const key of ['x','y','width','height']) check(Number.isFinite(entry.box[key]) && entry.box[key] >= (key === 'width' || key === 'height' ? 8 : 0) && entry.box[key] <= 10000, at + '.box.' + key, 'expected bounded artboard units');
      for (const key of ['hidden','locked']) if (entry.box[key] !== undefined) check(typeof entry.box[key] === 'boolean', at + '.box.' + key, 'expected boolean');
      if (entry.box.order !== undefined) check(Number.isInteger(entry.box.order) && Math.abs(entry.box.order) <= 10000, at + '.box.order', 'expected bounded integer');
    }
    unique(allControls, entry, at);
    label(entry.label, at + '.label');
    if (entry.detail !== undefined) label(entry.detail, at + '.detail', 400);
    choice(kind, at + '.type', ['button', 'card', 'toggle', 'slider', 'dropdown', 'tabs', 'text', 'image', 'container', 'list', 'prompt', 'scene']);
    if (kind === 'tabs') {
      check(!nested && !hasTabs, at, 'one top-level tab set is allowed per screen');
      hasTabs = true;
      const tabs = new Map();
      list(entry.tabs, at + '.tabs', 2, 8).forEach((tab, tabIndex) => {
        const tabPath = at + '.tabs[' + tabIndex + ']';
        record(tab, tabPath, ['id', 'label', 'controls', 'icon']);
        if(tab.icon!==undefined)choice(tab.icon,tabPath+'.icon',['grid','circle','diamond','list']);
        unique(allControls, tab, tabPath);
        tabs.set(tab.id, tab);
        screenControls.add(tab.id);
        label(tab.label, tabPath + '.label');
        controls(tab.controls, tabPath + '.controls', context, true);
      });
      member(tabs, entry.initial, at + '.initial');
      return;
    }
    screenControls.add(entry.id);
    if (entry.art !== undefined) choice(entry.art, at + '.art', art);
    if (entry.tone !== undefined) choice(entry.tone, at + '.tone', ['primary', 'quiet']);
    if (entry.badge !== undefined) label(entry.badge, at + '.badge', 45);
    if (entry.disabled !== undefined) check(typeof entry.disabled === 'boolean', at + '.disabled', 'expected a boolean');
    if (entry.enabledWhen !== undefined) choice(entry.enabledWhen, at + '.enabledWhen', ['dirty', 'clean']);
    if (kind === 'button' || kind === 'card') {
      if (entry.disabled !== true || entry.action !== undefined) member(actions, entry.action, at + '.action');
    } else if(['toggle','slider','dropdown'].includes(kind)) {
      member(settings, entry.setting, at + '.setting');
      const expectedType = kind === 'toggle' ? 'boolean' : 'integer';
      check(settings.get(entry.setting).type === expectedType, at + '.setting', 'expected a ' + expectedType + ' setting');
      if(kind==='dropdown'){list(entry.options,at+'.options',2,20).forEach((value,index)=>label(value,at+'.options['+index+']',80));const setting=settings.get(entry.setting);check(setting.min===0&&setting.max===entry.options.length-1&&setting.step===1,at+'.setting','dropdown index range must match options');}
    }
  });
}

function reference(value, path, screenControls, live) {
  record(value, path, ['image', 'alt', 'width', 'height', 'evidence', 'hotspots']);
  const livePicture = live !== undefined && typeof value.image === 'string' && value.image.length <= 180 && livePicturePattern.test(value.image) &&
    value.image.startsWith('/live/' + live.project + '/thumb/');
  check(livePicture || (typeof value.image === 'string' && value.image.length <= 180 && assetPattern.test(value.image) &&
    value.image.startsWith('assets/') && value.image.trim() === value.image), path + '.image', 'expected a safe raster or SVG path under assets/');
  label(value.alt, path + '.alt');
  for (const dimension of ['width', 'height']) {
    const number = value[dimension];
    check(Number.isSafeInteger(number) && number > 0 && number <= 16384, path + '.' + dimension,
      'expected a positive pixel dimension up to 16384');
  }
  evidence(value.evidence, path + '.evidence');
  const seen = new Set();
  list(value.hotspots, path + '.hotspots', 0, 80).forEach((spot, index) => {
    const at = path + '.hotspots[' + index + ']';
    record(spot, at, ['control', 'x', 'y', 'w', 'h']);
    member(screenControls, spot.control, at + '.control');
    check(!seen.has(spot.control), at, 'duplicate hotspot control');
    seen.add(spot.control);
    check([spot.x, spot.y, spot.w, spot.h].every(Number.isFinite) &&
      spot.x >= 0 && spot.y >= 0 && spot.w > 0 && spot.h > 0 &&
      spot.x + spot.w <= 1 && spot.y + spot.h <= 1, at, 'expected normalized bounds inside the image');
  });
}

// Extension of a screen that is a live page of a project folder: the frame opens that page.
function liveScreen(value, path) {
  record(value, path, ['project', 'screen', 'defaultState', 'states', 'pattern']);
  identifier(value.project, path + '.project');
  identifier(value.screen, path + '.screen');
  const states = new Map();
  list(value.states, path + '.states', 1, 64).forEach((state, index) => {
    const at = path + '.states[' + index + ']';
    record(state, at, ['id', 'title']);
    unique(states, state, at);
    label(state.title, at + '.title');
  });
  member(states, value.defaultState, path + '.defaultState');
  if (Array.isArray(value.pattern)) list(value.pattern, path + '.pattern', 0, 8).forEach((item, index) => label(item, path + '.pattern[' + index + ']', 60));
  else if (value.pattern !== undefined) label(value.pattern, path + '.pattern', 60);
}

function readSpec(raw) {
  record(raw, 'spec', ['version', 'id', 'title', 'start', 'settings', 'actions', 'screens', 'viewport', 'theme', 'grids', 'scenes3d', 'inputs', 'authoring']);
  if(raw.inputs)validateInput(raw.inputs);
  if(raw.authoring && (typeof raw.authoring!=='object'||Array.isArray(raw.authoring)||JSON.stringify(raw.authoring).length>300000))throw Error('Invalid authoring metadata');
  check(raw.version === 1, 'spec.version', 'expected version 1');
  identifier(raw.id, 'spec.id');
  label(raw.title, 'spec.title');
  const presentation = validatePresentation(raw);
  if(Array.isArray(raw.screens)){validateGrids(raw);validateShowcases(raw);}
  const screens = new Map();
  const actions = new Map();
  const settings = new Map();
  const allControls = new Map();

  list(raw.settings, 'spec.settings', 0, 60).forEach((entry, index) => setting(entry, 'settings[' + index + ']', settings));
  list(raw.screens, 'spec.screens', 1, 60).forEach((entry, index) => {
    const at = 'screens[' + index + ']';
    record(entry, at, ['id', 'kind', 'title', 'description', 'evidence', 'initialFocus', 'back', 'pause', 'controls', 'reference',
      'layout', 'navigation', 'states', 'lane', 'previewPath', 'bindings', 'groups', 'grid', 'backdropScene', 'live']);
    unique(screens, entry, at);
    choice(entry.kind, at + '.kind', ['screen', 'menu', 'modal']);
    label(entry.title, at + '.title');
    label(entry.description, at + '.description', 400);
    evidence(entry.evidence, at + '.evidence');
    if (entry.live !== undefined) liveScreen(entry.live, at + '.live');
  });
  member(screens, raw.start, 'spec.start');
  check(screens.get(raw.start).kind === 'screen', 'spec.start', 'expected a root screen');
  check([...screens.values()].filter(screen => screen.kind === 'screen').length === 1, 'screens',
    'expected exactly one root screen');

  list(raw.actions, 'spec.actions', 0, 160).forEach((entry, index) => {
    const at = 'actions[' + index + ']';
    record(entry, at, ['id', 'rules', 'label']);
    unique(actions, entry, at);
    if (entry.label !== undefined) label(entry.label, at + '.label', 80);
    const conditions = new Set();
    const rules = list(entry.rules, at + '.rules', 1, 3);
    rules.forEach((rule, ruleIndex) => {
      const rulePath = at + '.rules[' + ruleIndex + ']';
      record(rule, rulePath, ['when', 'effects']);
      if (rule.when === undefined) {
        check(ruleIndex === rules.length - 1, rulePath, 'the default rule must be last');
      } else {
        choice(rule.when, rulePath + '.when', ['dirty', 'clean']);
        check(!conditions.has(rule.when), rulePath, 'duplicate guard');
        conditions.add(rule.when);
      }
      list(rule.effects, rulePath + '.effects', 1, 6).forEach((effect, effectIndex) => {
        const effectPath = rulePath + '.effects[' + effectIndex + ']';
        const hasTarget = effect?.type === 'push' || effect?.type === 'visit';
        const fields = hasTarget ? ['type', 'screen', 'context'] : ['type'];
        record(effect, effectPath, fields);
        choice(effect.type, effectPath + '.type', ['push', 'visit', 'pop', 'commit', 'discard']);
        if (hasTarget) {
          member(screens, effect.screen, effectPath + '.screen');
          if (effect.context !== undefined) label(effect.context, effectPath + '.context', 200);
          if (effect.type === 'push') check(screens.get(effect.screen).kind !== 'screen',
            effectPath + '.screen', 'cannot push the root screen');
        }
      });
    });
  });
  for (const screen of screens.values()) {
    const at = 'screen ' + screen.id;
    const screenControls = new Set();
    controls(screen.controls, at + '.controls', { actions, settings, allControls, screenControls });
    validateHierarchy(screen);
    for(const group of screen.groups??[])unique(allControls,group,at+'.groups');
    if (screen.initialFocus !== undefined || screen.controls.some(control=>['button','card','toggle','slider','dropdown','tabs'].includes(control.type))) {
      member(screenControls, screen.initialFocus, at + '.initialFocus');
    }
    if (screen.bindings !== undefined) {
      record(screen.bindings, at + '.bindings',
        ['activate', 'secondary', 'tertiary', 'view', 'previous-tab', 'next-tab', ...directions]);
      for (const [intent, action] of Object.entries(screen.bindings)) {
        member(actions, action, at + '.bindings.' + intent);
      }
    }
    validateScreenPreview(screen, screens, raw.start, at, screenControls);
    if (screen.back !== undefined) member(actions, screen.back, at + '.back');
    if (screen.pause !== undefined) member(actions, screen.pause, at + '.pause');
    if (screen.kind === 'modal') check(screen.back !== undefined, at + '.back', 'expected a Back action for a modal');
    if (screen.reference !== undefined) {
      check(screen.kind !== 'modal', at + '.reference', 'attach the capture to the underlying screen');
      reference(screen.reference, at + '.reference', screenControls, screen.live);
    }
  }
  return { scenes3d:raw.scenes3d??[], title: raw.title, start: raw.start, screens, actions, settings, ...presentation };
}

function parseSpec(text) {
  if (new TextEncoder().encode(text).byteLength > MAX_SPEC_BYTES) {
    throw new Error('Spec exceeds the 1 MiB limit.');
  }
  return readSpec(JSON.parse(text));
}

;return {MAX_SPEC_BYTES,parseSpec};})();
modules["model"]=(()=>{const { layerState }=modules["hierarchy"];
function active(state) {
  return state.stack.at(-1);
}

function dirty(state) {
  return [...state.saved].some(([id, value]) => state.draft.get(id) !== value);
}

function passes(state, condition) {
  return condition === undefined || (condition === 'dirty' ? dirty(state) : !dirty(state));
}

function enabled(state, control) {
  return !['text','image','container','list','prompt','scene'].includes(control.type) && control.box?.hidden !== true && control.disabled !== true && passes(state, control.enabledWhen);
}

function tabSet(screen) {
  return screen.controls.find(control => control.type === 'tabs');
}

function visibleControls(screen, frame) {
  if (frame.scenario) return [];
  return screen.controls.flatMap(control => {
    if (layerState(screen,control).hidden) return [];
    if (control.type !== 'tabs') return [control];
    const selected = control.tabs.find(tab => tab.id === frame.tab);
    return [...control.tabs.map(tab => ({ ...tab, type: 'tab' })), ...selected.controls.filter(c=>!layerState(screen,c).hidden)];
  });
}

function focusOrder(screen, frame) {
  return visibleControls(screen, frame).filter(control => control.type !== 'tab' || control.id === frame.tab);
}

function visibleFocus(screen, frame, state) {
  const order = focusOrder(screen, frame).filter(control => enabled(state, control));
  return order.find(control => control.id === frame.focus)?.id ??
    order.find(control => control.id === screen.initialFocus)?.id ?? order[0]?.id ?? null;
}

function newFrame(screen, state, context) {
  const frame = { screen: screen.id, tab: tabSet(screen)?.initial, focus: screen.initialFocus, context };
  return { ...frame, focus: visibleFocus(screen, frame, state) };
}

function createState(spec) {
  const saved = new Map([...spec.settings].map(([id, setting]) => [id, setting.initial]));
  const state = { saved, draft: new Map(saved), stack: [] };
  return { ...state, stack: [newFrame(spec.screens.get(spec.start), state)] };
}

function withFrame(state, frame) {
  return { ...state, stack: [...state.stack.slice(0, -1), frame] };
}

function reconcile(spec, state) {
  const frame = active(state);
  const focus = visibleFocus(spec.screens.get(frame.screen), frame, state);
  return frame.focus === focus ? state : withFrame(state, { ...frame, focus });
}

function focus(state, id) {
  const frame = active(state);
  return frame.focus === id ? state : withFrame(state, { ...frame, focus: id });
}

function previewPath(spec, state, path) {
  return { ...state, stack: path.map(id => newFrame(spec.screens.get(id), state)) };
}

function previewBack(spec, state, index) {
  return reconcile(spec, { ...state, stack: state.stack.slice(0, index + 1) });
}

function ruleFor(spec, state, actionId) {
  return spec.actions.get(actionId)?.rules.find(rule => passes(state, rule.when));
}

function runAction(spec, state, actionId) {
  const rule = ruleFor(spec, state, actionId);
  if (!rule) return state;

  const next = { ...state, stack: [...state.stack] };
  for (const effect of rule.effects) {
    switch (effect.type) {
      case 'push': {
        const target = spec.screens.get(effect.screen);
        const current = spec.screens.get(active(next).screen);
        const duplicate = next.stack.some(frame => frame.screen === target.id);
        if (duplicate || (current.kind === 'modal' && target.kind === 'menu')) return state;
        next.stack.push(newFrame(target, next, effect.context));
        break;
      }
      case 'visit': {
        const target = spec.screens.get(effect.screen);
        const current = spec.screens.get(active(next).screen);
        const position = next.stack.findIndex(frame => frame.screen === target.id);
        if (position === next.stack.length - 1) return state;
        if (position < 0 && current.kind === 'modal' && target.kind === 'menu') return state;
        if (position >= 0) next.stack = next.stack.slice(0, position);
        next.stack.push(newFrame(target, next, effect.context));
        break;
      }
      case 'pop':
        if (next.stack.length < 2) return state;
        next.stack.pop();
        break;
      case 'commit':
        next.saved = new Map(next.draft);
        break;
      case 'discard':
        next.draft = new Map(next.saved);
        break;
    }
  }
  return reconcile(spec, next);
}

function writeValue(spec, state, control, value) {
  const definition = spec.settings.get(control.setting);
  const previous = state.draft.get(control.setting);
  if (definition.type === 'boolean') {
    if (typeof value !== 'boolean') return state;
  } else if (!Number.isSafeInteger(value) || value < definition.min || value > definition.max ||
    (value - definition.min) % definition.step !== 0) return state;
  if (previous === value) return state;
  const draft = new Map(state.draft).set(control.setting, value);
  return reconcile(spec, { ...state, draft });
}

function selectTab(state, id) {
  const frame = active(state);
  if (frame.tab === id && frame.focus === id) return state;
  return withFrame(state, { ...frame, tab: id, focus: id });
}

function moveTab(state, screen, delta) {
  const frame = active(state);
  const tabs = tabSet(screen)?.tabs;
  if (!tabs || frame.scenario) return state;
  const index = tabs.findIndex(tab => tab.id === frame.tab);
  return selectTab(state, tabs[(index + delta + tabs.length) % tabs.length].id);
}

function moveFocus(state, screen, direction) {
  const frame = active(state);
  const order = focusOrder(screen, frame);
  const canFocus = control => control && enabled(state, control);
  const explicit = screen.navigation?.links?.find(link => link.from === frame.focus)?.[direction];
  if (explicit && order.some(control => control.id === explicit && canFocus(control))) return focus(state, explicit);

  const index = order.findIndex(control => control.id === frame.focus);
  if (index < 0) return focus(state, order.find(canFocus)?.id ?? null);
  const horizontal = direction === 'left' || direction === 'right';
  const step = direction === 'up' || direction === 'left' ? -1 : 1;
  const wrap = screen.navigation?.wrap === true;
  const grid = screen.layout?.type === 'grid' || screen.kind === 'modal';
  const mode = screen.navigation?.mode ?? (grid ? 'grid' : 'linear');

  if (mode !== 'grid') {
    if (horizontal !== (mode === 'horizontal')) return state;
    for (let offset = 1; offset < order.length; offset++) {
      const raw = index + step * offset;
      const next = order[wrap ? (raw + order.length) % order.length : raw];
      if (canFocus(next)) return focus(state, next.id);
    }
    return state;
  }

  const columns = screen.layout?.columns ?? (screen.kind === 'modal' ? 1 : 3);
  const rows = Math.ceil(order.length / columns);
  const row = Math.floor(index / columns);
  const col = index % columns;
  const limit = horizontal ? columns : rows;
  for (let offset = 1; offset < limit; offset++) {
    const coordinate = (horizontal ? col : row) + step * offset;
    if (!wrap && (coordinate < 0 || coordinate >= limit)) break;
    const next = (coordinate + limit) % limit;
    const item = order[horizontal ? row * columns + next : next * columns + col];
    if (canFocus(item)) return focus(state, item.id);
  }
  return state;
}

function reduce(spec, state, intent) {
  const frame = active(state);
  const screen = spec.screens.get(frame.screen);
  const target = intent.id ?? frame.focus;
  const control = visibleControls(screen, frame).find(item => item.id === target);
  const usable = control && enabled(state, control);
  const binding = screen.bindings?.[intent.type];
  if (binding && intent.id === undefined && !frame.scenario) return runAction(spec, state, binding);

  switch (intent.type) {
    case 'scenario': {
      const scenario = intent.id;
      if (frame.scenario === scenario || (scenario && !screen.states?.some(item => item.id === scenario))) return state;
      const restore = frame.scenario ? frame.beforeScenario : frame.focus;
      const next = { ...frame, scenario, beforeScenario: restore, focus: restore };
      return reconcile(spec, withFrame(state, next));
    }
    case 'back':
    case 'pause':
      return runAction(spec, state, screen[intent.type]);
    case 'previous-tab':
      return moveTab(state, screen, -1);
    case 'next-tab':
      return moveTab(state, screen, 1);
    case 'focus':
      if (!usable || (control.type === 'tab' && control.id !== frame.tab)) return state;
      return focus(state, control.id);
    case 'value':
      if (!usable || !['slider','dropdown'].includes(control.type)) return state;
      return writeValue(spec, focus(state, control.id), control, intent.value);
    case 'activate': {
      if (!usable) return state;
      if (control.type === 'tab') return selectTab(state, control.id);
      const next = focus(state, control.id);
      if (control.type === 'toggle') return writeValue(spec, next, control, !next.draft.get(control.setting));
      if (['slider','dropdown'].includes(control.type)) return next;
      return runAction(spec, next, control.action);
    }
    case 'left':
    case 'right': {
      const delta = intent.type === 'left' ? -1 : 1;
      if (usable && control.type === 'tab') return moveTab(state, screen, delta);
      if (usable && ['slider','dropdown'].includes(control.type)) {
        const { min, max, step } = spec.settings.get(control.setting);
        const value = state.draft.get(control.setting);
        const atBoundary = delta === -1 ? value === min : value === max;
        return atBoundary ? state : writeValue(spec, state, control, value + delta * step);
      }
      return moveFocus(state, screen, intent.type);
    }
    case 'up':
    case 'down':
      return moveFocus(state, screen, intent.type);
    default:
      return state;
  }
}

function nextScreens(spec, state) {
  const frame = active(state);
  const screen = spec.screens.get(frame.screen);
  const inputs = visibleControls(screen, frame).filter(control => control.action && enabled(state, control))
    .map(control => ({ type: 'activate', id: control.id }));
  inputs.push({ type: 'back' }, { type: 'pause' }, ...Object.keys(screen.bindings ?? {}).map(type => ({ type })));
  return new Set(inputs.map(intent => active(reduce(spec, state, intent)).screen).filter(id => id !== frame.screen));
}

;return {active,dirty,enabled,tabSet,visibleControls,createState,previewPath,previewBack,reduce,nextScreens};})();
modules["package-data"]=(()=>{const data = typeof document === 'undefined' ? { guide:[],text:{},images:{} } : JSON.parse(document.getElementById('turboui-package').textContent);
let localFiles;
let sharedFiles=new Map();const sharedUrls=new Map();
function setSharedAssets(files){for(const url of sharedUrls.values())URL.revokeObjectURL(url);sharedUrls.clear();sharedFiles=files;}
const localUrls = new Map();

const paletteEvidence = data.privateEntry ? data.paletteEvidence : null;
const guideSections = data.guide;
const startupFlow = data.privateEntry ? data.startup : null;

function packageText(path) {
  if (!Object.hasOwn(data.text, path)) throw new Error('Missing packaged file: ' + path);
  return data.text[path];
}

function setLocalAssets(files) {
  for (const url of localUrls.values()) URL.revokeObjectURL(url);
  localUrls.clear();
  localFiles = files;
}

function referenceAsset(path) {
  if(sharedFiles.has(path)){if(!sharedUrls.has(path))sharedUrls.set(path,URL.createObjectURL(sharedFiles.get(path)));return sharedUrls.get(path); }
  if (localFiles) {
    const file = localFiles.get(path);
    if (!file) return null;
    if (!localUrls.has(path)) localUrls.set(path, URL.createObjectURL(file));
    return localUrls.get(path);
  }
  if (Object.hasOwn(data.images, path)) return data.images[path];
  return new URL(path, document.baseURI).href;
}

async function projectAssetBlob(path, filesOverride) {
  if (filesOverride) { const file=filesOverride.get(path);if(!file)throw new Error('not attached');return file; }
  if (sharedFiles.has(path)) return sharedFiles.get(path);
  if (localFiles) {
    const file = localFiles.get(path);
    if (!file) throw new Error('not attached');
    return file;
  }
  // Embedded package assets are already local bytes. Decoding avoids a fetch
  // that the app's self-only connection policy correctly refuses for data URLs.
  if (Object.hasOwn(data.images, path)) {
    const match = /^data:([^;,]+);base64,(.*)$/.exec(data.images[path]);
    if (!match) throw new Error('Invalid packaged asset encoding');
    if (match[1] === 'image/svg+xml') {
      // Only trusted, bundled illustrations take this path. The shared binary
      // store continues to reject imported SVG; portable copies retain pixels.
      const image = new Image(); image.src = data.images[path]; await image.decode();
      if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth > 4096 || image.naturalHeight > 4096) throw new Error('Packaged illustration exceeds raster bounds');
      const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      canvas.getContext('2d').drawImage(image, 0, 0);
      return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Packaged illustration conversion failed')), 'image/png'));
    }
    return new Blob([Uint8Array.from(atob(match[2]), char => char.charCodeAt(0))], { type: match[1] });
  }
  const response = await fetch(referenceAsset(path), { credentials: 'omit' });
  if (!response.ok) throw new Error('not found');
  return response.blob();
}

;return {setSharedAssets,paletteEvidence,guideSections,startupFlow,packageText,setLocalAssets,referenceAsset,projectAssetBlob};})();
modules["material"]=(()=>{const { referenceAsset, paletteEvidence }=modules["package-data"];
function glassPreset() {
  const p=paletteEvidence?.glass.params;
  const vector=(name,fallback)=>p?.[name]?.value ? ['r','g','b'].map(channel=>p[name].value[channel]) : fallback;
  const variant=paletteEvidence?.glass.variants?.[0];
  return { ...(variant?{image:variant.image}:{}), recipe:'rounded-tile-v1', opacity:1, overlayText:'', radius:p?.OuterCornersizes.value??.12, pixelLocked:true, strokePixels:3, strokeRelative:.06, safety:1, textureScale:1, fitWidth:true, backgroundFitWidth:true, colorTile:!variant, background:false, gradient:true, hoverBrightness:2, selected:false, showLabel:!variant, badgeNew:false, badgeLock:false, badgeOwned:false, color:[.12,.12,.12], stroke:vector('StrokeColor',[.75,.75,.75]) };
}
function linearHex(rgb) { return '#'+rgb.map(value=>Math.round(255*(value<=.0031308?12.92*value:1.055*Math.pow(value,1/2.4)-.055)).toString(16).padStart(2,'0')).join(''); }
function hexLinear(hex) {return [1,3,5].map(index=>{const value=parseInt(hex.slice(index,index+2),16)/255;return value<=.04045?value/12.92:Math.pow((value+.055)/1.055,2.4);});}
function paintMaterial(host,control) {
  const m=control.material;if(!m)return;
  host.classList.add('material-tile');host.classList.toggle('material-selected',Boolean(m.selected));
  const box=control.box??{width:133,height:176}, radius=m.radius*Math.min(box.width,box.height), stroke=m.pixelLocked?m.strokePixels:m.strokeRelative*Math.min(box.width,box.height);
  host.style.borderRadius=(radius/box.width*100)+'% / '+(radius/box.height*100)+'%';host.style.setProperty('--tile-stroke',Math.min(stroke,radius*m.safety)+'px');host.style.setProperty('--tile-stroke-color',linearHex(m.stroke));host.style.setProperty('--tile-color',m.colorTile?linearHex(m.color):'#e5e5e5');host.style.setProperty('--tile-brightness',m.hoverBrightness);
  const art=document.createElement('span');art.className='material-art';art.style.opacity=String(m.opacity??1);
  if(m.background&&m.backgroundImage){const image=document.createElement('img');image.src=referenceAsset(m.backgroundImage);image.alt='';image.className='material-background';image.style.objectFit='cover';art.append(image);}
  if(!m.colorTile&&m.image){const image=document.createElement('img');image.src=referenceAsset(m.image);image.alt='';image.style.objectFit='cover';image.style.transform='scale('+m.textureScale+')';art.append(image);}
  if(m.background&&m.gradient){const fade=document.createElement('span');fade.className='material-gradient';art.append(fade);}host.prepend(art);
  for(const [key,label] of [['badgeNew','◆'],['badgeLock','▣'],['badgeOwned','✓']])if(m[key]){const badge=document.createElement('span');badge.className='tile-badge '+key;badge.textContent=label;badge.setAttribute('aria-label',key.slice(5));host.append(badge);}
  if(m.overlayText){const slot=document.createElement('span');slot.className='material-overlay-slot';slot.textContent=m.overlayText;host.append(slot);}
  const ns='http://www.w3.org/2000/svg',outline=document.createElementNS(ns,'svg');outline.setAttribute('viewBox','0 0 '+box.width+' '+box.height);outline.setAttribute('preserveAspectRatio','none');outline.classList.add('material-outline');outline.style.opacity=String(m.opacity??1);
  const rect=document.createElementNS(ns,'rect'),thickness=Math.min(stroke,radius*m.safety);for(const [key,value] of Object.entries({x:thickness/2,y:thickness/2,width:Math.max(0,box.width-thickness),height:Math.max(0,box.height-thickness),rx:Math.max(0,radius-thickness/2),fill:'none',stroke:linearHex(m.stroke),'stroke-width':thickness}))rect.setAttribute(key,value);outline.append(rect);host.append(outline);
  host.classList.toggle('tile-no-label',!m.showLabel);
}
;return {glassPreset,linearHex,hexLinear,paintMaterial};})();
modules["preset"]=(()=>{const { parseSpec }=modules["spec"];
function validatePreset(input){
 if(!input||Object.keys(input).some(k=>!['id','name','type','size','appearance','material','motion','options','license','provenance'].includes(k)))throw new Error('Unsupported preset fields.');
 const value=JSON.parse(JSON.stringify(input));
 if(typeof value.name!=='string'||!value.name.trim()||value.name.length>80)throw new Error('Preset name requires 1–80 characters.');
 value.id??='user-'+value.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60);
 if(!/^[a-z][a-z0-9._-]{0,79}$/.test(value.id)||value.id.includes('..'))throw new Error('Invalid stable preset ID.');
 if(['glass-card','button','card','toggle','tabs','icon-tabs','dropdown','dialog','slider','text','image','container','list','prompt','scene'].includes(value.id))throw new Error('Preset ID is reserved for a bundled component.');
 if(!['button','card','toggle','slider','dropdown','text','image','container','list','prompt','scene'].includes(value.type))throw new Error('Reusable presets currently support leaf elements.');
 value.size??=[360,64];if(!Array.isArray(value.size)||value.size.length!==2||value.size.some(n=>!Number.isFinite(n)||n<8||n>3840))throw new Error('Invalid preset size.');
 for(const key of ['license','provenance']){value[key]??=key==='license'?'Private authored content; no redistribution license granted.':'Authored in TurboUX.';if(typeof value[key]!=='string'||value[key].length>2000)throw new Error('Invalid preset '+key);}
 const control={id:'preset.control',type:value.type,label:value.name,box:{x:0,y:0,width:value.size[0],height:value.size[1]}},settings=[];
 for(const key of ['appearance','material','motion','options'])if(value[key]!==undefined)control[key]=value[key];
 if(['button','card'].includes(value.type))control.disabled=true;
 if(['toggle','slider','dropdown'].includes(value.type)){control.setting='preset.setting';if(value.type==='dropdown')control.options??=['Option 1','Option 2'];settings.push(value.type==='toggle'?{id:control.setting,type:'boolean',initial:false}:{id:control.setting,type:'integer',initial:0,min:0,max:value.type==='dropdown'?control.options.length-1:100,step:1});}
 const passive=['text','image','container','list','prompt','scene'].includes(value.type);
 parseSpec(JSON.stringify({version:1,id:'preset.validation',title:'Preset validation',start:'main',settings,actions:[],screens:[{id:'main',kind:'screen',title:'Preset',description:'Validation',controls:[control],...(!passive?{initialFocus:control.id}:{}),evidence:{status:'proposed',method:'synthetic',note:'Preset validation only.'}}]}));
 return value;
}
;return {validatePreset};})();
modules["registry"]=(()=>{const { validatePreset }=modules["preset"];
const { paletteEvidence }=modules["package-data"];
const { glassPreset }=modules["material"];
// Provisional browser bricks. Claude's incoming catalogue can supply native mappings later.
const componentRegistry = [
  { id: 'glass-card', name: 'Glass card', category: 'Cards', slots: ['overlay'], native: null, size:[266,352] },
  { id: 'button', name: 'Button', category: 'Actions', slots: [], native: null },
  { id: 'card', name: 'Card', category: 'Actions', slots: [], native: null, size:[266,352] },
  { id: 'toggle', name: 'Toggle', category: 'Settings', slots: [], native: null },
  {id:'tabs',name:'Tabs with two pages',category:'Navigation',size:[600,64]},
  {id:'icon-tabs',name:'Icon tabs with pages',category:'Navigation',type:'tabs',icons:true,size:[320,64]},
  {id:'dropdown',name:'Dropdown',category:'Settings',size:[480,64]},
  {id:'dialog',name:'Dialog with opener',category:'Overlays',type:'dialog',size:[360,64]},
  { id: 'slider', name: 'Slider', category: 'Settings', slots: [], native: null },
  {id:'text',name:'Text',category:'Text',type:'text',size:[400,80]},
  {id:'image',name:'Image',category:'Media',type:'image',size:[480,270]},
  {id:'container',name:'Panel',category:'Containers',type:'container',size:[600,400]},
  {id:'list',name:'Scrollable sample list',category:'Collections',type:'list',size:[400,320]},
  {id:'prompt',name:'Input prompt',category:'Navigation',type:'prompt',size:[320,48]},
  {id:'scene',name:'3D scene · assign in 3D',category:'Media',type:'scene',size:[480,320]},
];

const sharedPresets=new Map();
function registerProjectPresets(presets=[]){
 for(let i=componentRegistry.length-1;i>=0;i--)if(componentRegistry[i].projectLocal)componentRegistry.splice(i,1);
 for(const preset of sharedPresets.values())if(!componentRegistry.some(p=>p.id===preset.id))componentRegistry.push(preset);
 for(const preset of presets){const index=componentRegistry.findIndex(p=>p.id===preset.id),value={...preset,projectLocal:true};if(index<0)componentRegistry.push(value);else componentRegistry[index]=value;}
}
let sharedPresetStore=null;
function configurePresetStore(save){sharedPresetStore=save;}
function registerUserPreset(input){
 const value=validatePreset(input),template={};for(const key of ['appearance','material','motion','options'])if(value[key])template[key]=structuredClone(value[key]);
 const preset={id:value.id,name:value.name,category:'My presets',type:value.type,size:value.size,template,document:value};
 sharedPresets.set(value.id,preset);const existing=componentRegistry.findIndex(item=>item.id===value.id);if(existing>=0){if(!componentRegistry[existing].projectLocal)componentRegistry[existing]=preset;}else componentRegistry.push(preset);return preset;
}
function userPresetDocument(id){return componentRegistry.find(item=>item.id===id)?.document;}
try{if(typeof localStorage!=='undefined'){const text=localStorage.getItem('turboui.presets.v1');if(text&&text.length<250000)for(const preset of JSON.parse(text).slice(0,100))registerUserPreset(preset);}}catch{}
async function saveUserPreset(control,name){
 let value=validatePreset({name,type:control.type,size:[control.box?.width??360,control.box?.height??64],...Object.fromEntries(['appearance','material','motion','options'].filter(k=>control[k]).map(k=>[k,structuredClone(control[k])]))});
 if(sharedPresetStore)value=await sharedPresetStore(value);
 const stored=componentRegistry.filter(item=>item.category==='My presets'&&item.id!==value.id).map(item=>item.document);if(stored.length>=100)throw new Error('Maximum 100 user presets');
 try{localStorage.setItem('turboui.presets.v1',JSON.stringify([...stored,value]));}catch(error){if(!sharedPresetStore)throw error;}
 return {...registerUserPreset(value),savedTo:sharedPresetStore?'shared local library':'this browser library'};
}

function appendBrick(raw, screenId, type, label, tabId, presetData) {
  const supplied=presetData?validatePreset(presetData):null;
  const preset=supplied?{id:supplied.id,name:supplied.name,type:supplied.type,size:supplied.size,template:Object.fromEntries(['appearance','material','motion','options'].filter(k=>supplied[k]).map(k=>[k,supplied[k]]))}:(raw.authoring?.presets??[]).find(item=>item.id===type)??componentRegistry.find(item=>item.id===type);
  if (!preset) throw new Error('Unsupported provisional brick.');
  const screen = raw.screens.find(item => item.id === screenId);
  if (!screen) throw new Error('Choose a screen first.');
  const tab=tabId?screen.controls.find(c=>c.type==='tabs')?.tabs.find(t=>t.id===tabId):null;if(tabId&&!tab)throw new Error('Unknown tab destination.');
  if((preset.type??type)==='tabs'&&(tab||screen.controls.some(c=>c.type==='tabs')||['grid','dialog'].includes(screen.layout?.type)))throw new Error('This screen supports one top-level tab set in a list/detail/hero layout.');
  const existing = JSON.stringify(raw);
  let serial = 1; while (existing.includes('"authored.' + type + '-' + serial + '"')) serial++;
  const id = 'authored.' + type + '-' + serial;
  const control = { id, type: preset.type??(type === 'glass-card' ? 'card' : type), label: label || preset.name, preset:type };
  if (type === 'glass-card'||preset.glass) control.material = glassPreset();
  let kind=control.type;
  if(kind==='dialog'){
    control.type='button';kind='button';const dialogId=id+'.dialog',close=id+'.close',open=id+'.open',vp=raw.viewport??{width:1920,height:1080};
    raw.actions.push({id:close,rules:[{effects:[{type:'pop'}]}]},{id:open,rules:[{effects:[{type:'push',screen:dialogId}]}]});
    raw.screens.push({id:dialogId,kind:'modal',title:'New dialog',description:'Edit this proposed dialog. Confirmation remains unassigned until you connect an action.',back:close,initialFocus:id+'.cancel',controls:[{id:id+'.panel',type:'container',label:'New dialog',box:{x:vp.width*.18,y:vp.height*.3,width:vp.width*.64,height:vp.height*.4,order:0},appearance:{fill:'#252525',border:'#666666',radius:12,fontSize:36,ink:'#eeeeee',padding:32}},{id:id+'.description',type:'text',label:'Connect Confirm to your next action.',box:{x:vp.width*.22,y:vp.height*.43,width:vp.width*.56,height:56,order:1},appearance:{fontSize:24,ink:'#bbbbbb'}},{id:id+'.cancel',type:'button',label:'Cancel',action:close,box:{x:vp.width*.22,y:vp.height*.58,width:vp.width*.2,height:72,order:2}},{id:id+'.confirm',type:'button',label:'Confirm',disabled:true,box:{x:vp.width*.46,y:vp.height*.58,width:vp.width*.2,height:72,order:2}}],layout:{type:'dialog',columns:2},evidence:{status:'proposed',method:'synthetic',note:'Authored modal with Back return; confirmation behavior is unassigned.'}});
    control.action=open;control.detail='Opens the new authored dialog.';
  }

  if(kind==='tabs'){const viewport=raw.viewport??{width:1920,height:1080};control.initial=id+'.page-1';control.tabs=(preset.pages??['Page 1','Page 2']).map((pageLabel,index)=>{const n=index+1;return {id:id+'.page-'+n,label:pageLabel,...(preset.icons?{icon:n===1?'grid':'circle'}:{}),controls:[{id:id+'.text-'+n,type:'text',label:'Page '+n+' content',box:{x:96,y:Math.min(240,viewport.height-100),width:Math.min(500,viewport.width-96),height:80},appearance:{fontSize:32,ink:'#ededed'}}]};});}
  control.appearance={fill:kind==='text'||kind==='prompt'?'#202020':'#303030',ink:'#ededed',radius:4,fontSize:kind==='text'?32:20};
  if(kind==='list')control.appearance.items=['Sample item 1','Sample item 2','Sample item 3'];
  if (['toggle','slider','dropdown'].includes(kind)) {
    let number = 1; while (raw.settings.some(item => item.id === 'authored.setting-' + number)) number++;
    control.setting = 'authored.setting-' + number;
    if(kind==='dropdown')control.options=['Option 1','Option 2','Option 3'];
    raw.settings.push(kind === 'dropdown'?{id:control.setting,type:'integer',initial:0,min:0,max:2,step:1}:kind === 'toggle' ? { id: control.setting, type: 'boolean', initial: false } : { id: control.setting, type: 'integer', initial: 50, min: 0, max: 100, step: 5 });
  } else if(['button','card'].includes(kind)&&!control.action) { control.disabled = true; control.detail = 'Proposed control. Connect an action port to assign a destination.'; }
  if(preset.template)Object.assign(control,structuredClone(preset.template));
  if(kind==='dropdown'){const setting=raw.settings.find(s=>s.id===control.setting);setting.max=control.options.length-1;}
  (tab?tab.controls:screen.controls).push(control);
  if(kind==='tabs')screen.initialFocus??=control.initial;
  if(['button','card','toggle','slider','dropdown'].includes(kind))screen.initialFocus ??= id;
  screen.evidence = { status: 'proposed', method: 'source-review', note: 'User-authored controls; original screenshot pixels remain unchanged.' };
  return id;
}
;return {componentRegistry,registerProjectPresets,configurePresetStore,registerUserPreset,userPresetDocument,saveUserPreset,appendBrick};})();
modules["layout"]=(()=>{// Stable best-effort navigation progression, not a recorded temporal history.
function arrangeFrames(raw) {
  const byId = new Map(raw.screens.map(screen => [screen.id, screen]));
  const actions = new Map(raw.actions.map(action => [action.id, action]));
  const positions = {}, visited = new Set();
  let nextLane = 1;
  function targets(screen, primary) {
    const controls = screen.controls.flatMap(item => item.type === 'tabs' ? item.tabs.flatMap(tab => tab.controls) : [item]);
    const ids = primary
      ? [...controls.map(control => control.action), screen.bindings?.activate, screen.bindings?.['next-tab']]
      : [...controls.map(control => control.action), ...Object.values(screen.bindings ?? {}), screen.pause, screen.back];
    return [...new Set(ids.filter(Boolean).flatMap(id => actions.get(id)?.rules.flatMap(rule => rule.effects.filter(effect => effect.screen).map(effect => effect.screen)) ?? []))]
      .filter(id => byId.has(id) && id !== screen.id && (!primary || byId.get(id).kind !== 'modal')); 
  }
  function walk(start, depth, lane, primary) {
    const queue = [{ id: start, depth, lane }];
    if (!visited.has(start)) { visited.add(start); positions[start] = { x: depth * 650, y: lane * 360 }; }
    while (queue.length) {
      const item = queue.shift();
      let first = true;
      for (const id of targets(byId.get(item.id), primary)) {
        if (visited.has(id)) continue; // Cycles/back-links never increase rank.
        const branch = first ? item.lane : nextLane++; first = false;
        visited.add(id); positions[id] = { x: (item.depth + 1) * 650, y: branch * 360 };
        queue.push({ id, depth: item.depth + 1, lane: branch });
      }
    }
  }
  walk(raw.start, 0, 0, true);
  // Global/modal/secondary entry points get separate branch lanes after main progression.
  for (const screen of raw.screens) {
    if (!visited.has(screen.id)) continue;
    for (const id of targets(screen, false)) if (!visited.has(id)) walk(id, Math.round(positions[screen.id].x / 650) + 1, nextLane++, true);
  }
  // Disconnected screens remain explicit independent lanes, never fabricated edges.
  for (const screen of raw.screens) if (!visited.has(screen.id)) walk(screen.id, 0, nextLane++, true);
  return positions;
}
;return {arrangeFrames};})();
modules["context"]=(()=>{const { allLayerControls }=modules["hierarchy"];
function validateSelection(working,value){
 if(value==null)return null;
 if(typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['screen','controls'].includes(k)))throw new Error('Selection requires screen and optional control IDs.');
 const screen=working.screens.find(s=>s.id===value.screen);if(!screen)throw new Error('Unknown selected screen.');
 const controls=value.controls??[];if(!Array.isArray(controls)||controls.length>40||new Set(controls).size!==controls.length||controls.some(id=>!allLayerControls(screen).some(c=>c.id===id)))throw new Error('Selected controls must belong to the selected screen (maximum 40).');
 return {screen:screen.id,controls:[...controls]};
}
function validateBuilderRequest(working,input){
 if(!input||Object.keys(input).some(k=>!['projectId','screen','expectedRevision','description','referenceScreens','componentIds'].includes(k)))throw new Error('Unsupported builder request fields.');
 const selected=validateSelection(working,{screen:input.screen,controls:input.componentIds??[]});
 if(input.projectId!==working.id||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||typeof input.description!=='string'||!input.description.trim()||input.description.length>2000)throw new Error('Choose a saved project and description up to 2000 characters.');
 const references=input.referenceScreens??[];if(!Array.isArray(references)||references.length>8||new Set(references).size!==references.length||references.some(id=>!working.screens.some(s=>s.id===id&&s.reference)))throw new Error('Choose up to 8 existing screen references.');
 return {projectId:working.id,screen:selected.screen,expectedRevision:input.expectedRevision,description:input.description,referenceScreens:[...references],componentIds:selected.controls};
}
;return {validateSelection,validateBuilderRequest};})();
modules["authoring-domain"]=(()=>{const { allLayerControls, layerState }=modules["hierarchy"];
const { validatePreset }=modules["preset"];

function text(value,label,max=160){if(typeof value!=='string'||!value.trim()||value.length>max)throw Error(label+' must contain 1–'+max+' characters.');return value;}
function id(value){text(value,'ID',120);if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value))throw Error('Use a stable ID containing letters, numbers, dots, dashes or underscores.');return value;}
function selected(raw,payload){const screen=raw.screens.find(s=>s.id===payload.screen);if(!screen)throw Error('Choose an existing screen.');if(!Array.isArray(payload.controls)||!payload.controls.length||payload.controls.length>200)throw Error('Select 1–200 elements.');const controls=payload.controls.map(id=>allLayerControls(screen).find(c=>c.id===id));if(controls.some(c=>!c))throw Error('Selection contains an unknown element.');if(controls.some(c=>layerState(screen,c).locked))throw Error('Unlock selected elements or their parent groups before editing.');return controls;}
function styleAppearance(style){return {fill:style.fill,ink:style.ink,fontSize:style.fontSize,radius:style.radius,padding:style.spacing,hoverFill:style.hover};}

function authoringCommand(raw,type,payload){
 raw.authoring??={};const a=raw.authoring;
 if(type==='style.save'){
  const s=structuredClone(payload.style);id(s?.id);text(s.name,'Style name');
  for(const key of Object.keys(s))if(!['id','name','fill','ink','fontSize','radius','spacing','hover'].includes(key))throw Error('Unsupported style field: '+key);
  for(const key of ['fill','ink','hover'])if(!/^#[0-9a-f]{6}$/i.test(s[key]))throw Error('Style '+key+' must be a six-digit color.');
  for(const [key,min,max]of [['fontSize',8,160],['radius',0,300],['spacing',0,300]])if(!Number.isFinite(s[key])||s[key]<min||s[key]>max)throw Error(key+' must be between '+min+' and '+max+'.');
  a.styles=[...(a.styles??[]).filter(v=>v.id!==s.id),s];
  for(const screen of raw.screens)for(const c of allLayerControls(screen))if(a.styleBindings?.[c.id]===s.id)c.appearance={...c.appearance,...styleAppearance(s)};
  return s.id;
 }
 if(type==='style.apply'){
  const s=a.styles?.find(v=>v.id===payload.id);if(!s)throw Error('Save or select a style first.');a.styleBindings??={};
  for(const c of selected(raw,payload)){c.appearance={...c.appearance,...styleAppearance(s)};a.styleBindings[c.id]=s.id;}return s.id;
 }
 if(type==='style.remove'){
  if(!a.styles?.some(v=>v.id===payload.id))throw Error('Unknown style.');
  a.styles=a.styles.filter(v=>v.id!==payload.id);for(const key of Object.keys(a.styleBindings??{}))if(a.styleBindings[key]===payload.id)delete a.styleBindings[key];return null;
 }
 if(type==='guidance.save'){
  const s=structuredClone(payload.skill);id(s?.id);text(s.title,'Guidance title');text(s.markdown,'Guidance',30000);
  for(const key of Object.keys(s))if(!['id','title','markdown','resources'].includes(key))throw Error('Unsupported guidance field: '+key);
  s.resources??={};if(Object.keys(s.resources).length)throw Error('Project guidance resources are currently empty; use the shared SKILL.md library for supporting files.');
  a.skills=[...(a.skills??[]).filter(v=>v.id!==s.id),s];return s.id;
 }
 if(type==='guidance.apply'){
  const s=a.skills?.find(v=>v.id===payload.id);if(!s)throw Error('Save or select guidance first.');if(!raw.screens.some(s=>s.id===payload.screen))throw Error('Select a screen.');a.guidance??={};a.guidance[payload.screen]={title:s.title,markdown:s.markdown};return null;
 }
 if(type==='guidance.detach'){if(!raw.screens.some(s=>s.id===payload.screen))throw Error('Unknown screen.');if(a.guidance)delete a.guidance[payload.screen];return null;}
 if(type==='guidance.remove'){if(!a.skills?.some(s=>s.id===payload.id))throw Error('Unknown guidance.');a.skills=a.skills.filter(s=>s.id!==payload.id);return null;}
 if(type==='preset.save'){
  const p=validatePreset(payload.preset);const template=Object.fromEntries(['appearance','material','motion','options'].filter(k=>p[k]).map(k=>[k,p[k]]));
  a.presets=[...(a.presets??[]).filter(v=>v.id!==p.id),{id:p.id,name:p.name,category:'My presets',type:p.type,size:p.size,template,document:p}];return p.id;
 }
 if(type==='preset.remove'){if(!a.presets?.some(p=>p.id===payload.id))throw Error('Unknown project preset.');a.presets=a.presets.filter(p=>p.id!==payload.id);return null;}
 throw Error('Unsupported authoring command: '+type);
}
;return {authoringCommand};})();
modules["model-edit"]=(()=>{// Semantic edits used by legacy property forms as well as MCP. Atomic batches
// validate the finished model, so replacing a route and its caller is one edit.
const clone=value=>JSON.parse(JSON.stringify(value));
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function fields(before,after,omit=[]){const set={},remove=[];for(const key of new Set([...Object.keys(before),...Object.keys(after)])){if(omit.includes(key))continue;if(!Object.hasOwn(after,key))remove.push(key);else if(!equal(before[key],after[key]))set[key]=clone(after[key]);}return {fields:set,remove};}
function planModelEdits(before,after){
 const edits=[];
 const root=fields(before,after,['screens','actions','settings']);if(Object.keys(root.fields).length||root.remove.length)edits.push({type:'project.fields',payload:root});
 for(const [collection,kind]of [['actions','action'],['settings','setting'],['screens','screen']]){
  for(const item of before[collection])if(!after[collection].some(v=>v.id===item.id))edits.push({type:kind+'.remove',payload:{id:item.id}});
  for(const item of after[collection]){
   const previous=before[collection].find(v=>v.id===item.id);if(equal(previous,item))continue;
   if(kind!=='screen'||!previous){edits.push({type:kind+'.upsert',payload:{value:clone(item)}});continue;}
   const patch=fields(previous,item,['controls','id']);if(Object.keys(patch.fields).length||patch.remove.length)edits.push({type:'screen.fields',payload:{screen:item.id,...patch}});
   for(const c of previous.controls)if(!item.controls.some(v=>v.id===c.id))edits.push({type:'control.remove',payload:{screen:item.id,id:c.id}});
   for(const c of item.controls)if(!equal(c,previous.controls.find(v=>v.id===c.id)))edits.push({type:'control.upsert',payload:{screen:item.id,value:clone(c)}});
   if(!equal(previous.controls.map(c=>c.id),item.controls.map(c=>c.id)))edits.push({type:'controls.order',payload:{screen:item.id,ids:item.controls.map(c=>c.id)}});
  }
  if(!equal(before[collection].map(v=>v.id),after[collection].map(v=>v.id)))edits.push({type:'project.order',payload:{collection,ids:after[collection].map(v=>v.id)}});
 }
 return edits;
}
function patch(target,payload,allowed){if(!payload.fields||typeof payload.fields!=='object'||Array.isArray(payload.fields)||!Array.isArray(payload.remove??[]))throw Error('Provide fields and optional removed field names.');for(const key of [...Object.keys(payload.fields),...(payload.remove??[])])if(!allowed.includes(key))throw Error('Unsupported editable field: '+key);Object.assign(target,clone(payload.fields));for(const key of payload.remove??[])delete target[key];}
function reorder(items,ids){if(!Array.isArray(ids)||ids.length!==items.length||new Set(ids).size!==ids.length||ids.some(id=>!items.some(v=>v.id===id)))throw Error('Order must contain every existing ID exactly once.');return ids.map(id=>items.find(v=>v.id===id));}
function applyModelEdit(raw,type,payload){
 if(type==='model.batch'){
  if(!Array.isArray(payload.edits)||!payload.edits.length||payload.edits.length>1000)throw Error('Provide 1–1000 semantic edits.');for(const edit of payload.edits){if(edit.type==='model.batch')throw Error('Nested edit batches are unsupported.');applyModelEdit(raw,edit.type,edit.payload);}return;
 }
 if(type==='project.fields'){patch(raw,payload,['title','start','viewport','theme','grids','scenes3d','inputs','authoring']);return;}
 if(type==='project.order'){if(!['screens','actions','settings'].includes(payload.collection))throw Error('Unsupported collection order.');raw[payload.collection]=reorder(raw[payload.collection],payload.ids);return;}
 if(type==='screen.fields'){const screen=raw.screens.find(v=>v.id===payload.screen);if(!screen)throw Error('Unknown screen.');patch(screen,payload,['kind','title','description','lane','evidence','previewPath','initialFocus','reference','navigation','bindings','back','pause','layout','groups','grid','backdropScene','native']);return;}
 if(type==='controls.order'){const screen=raw.screens.find(v=>v.id===payload.screen);if(!screen)throw Error('Unknown screen.');screen.controls=reorder(screen.controls,payload.ids);return;}
 const match=/^(screen|action|setting|control)\.(upsert|remove)$/.exec(type);if(!match)throw Error('Unsupported semantic edit: '+type);
 const kind=match[1],op=match[2],screen=kind==='control'?raw.screens.find(v=>v.id===payload.screen):null;if(kind==='control'&&!screen)throw Error('Unknown screen.');
 const key={screen:'screens',action:'actions',setting:'settings',control:'controls'}[kind],owner=screen??raw,list=owner[key];
 if(op==='upsert'){const v=payload.value;if(!v||typeof v.id!=='string')throw Error('Provide a record with a stable ID.');const index=list.findIndex(v2=>v2.id===v.id);if(index<0)list.push(clone(v));else list[index]=clone(v);}
 else{if(!list.some(v=>v.id===payload.id))throw Error('Unknown '+kind+' ID.');if(kind==='screen'&&payload.id===raw.start)throw Error('The root screen cannot be removed.');owner[key]=list.filter(v=>v.id!==payload.id);}
}
;return {planModelEdits,applyModelEdit};})();
modules["svg-interchange"]=(()=>{const { gridGeometry }=modules["grid"];
// Data-only structured SVG reference exchange. No DOM insertion, scripts, CSS or URL loading.
const escapeXml=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
function decodeXml(value){return value.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi,(_,entity)=>{const named={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};if(named[entity])return named[entity];const n=entity[1].toLowerCase()==='x'?parseInt(entity.slice(2),16):Number(entity.slice(1));if(!Number.isInteger(n)||n<1||n>0x10ffff||(n>=0xd800&&n<=0xdfff))throw Error('Invalid SVG text entity');return String.fromCodePoint(n);});}
const color=value=>typeof value==='string'&&/^#[0-9a-f]{6}$/i.test(value);
function number(value,label,fallback){if(value===undefined)return fallback;if(!/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value))throw Error('Unsupported SVG '+label+'; use finite design-unit numbers.');const n=Number(value);if(!Number.isFinite(n)||Math.abs(n)>1000000)throw Error('SVG geometry exceeds bounds');return n;}
function translation(value){if(value===undefined)return{x:0,y:0};const match=/^translate\(\s*([^,\s)]+)(?:[,\s]+([^,\s)]+))?\s*\)$/.exec(value);if(!match)throw Error('Only translate transforms are supported; flatten rotation, scale and skew before importing.');return{x:number(match[1],'translation',0),y:number(match[2],'translation',0)};}
function exportStructuredSvg(scene){
 const losses=[...scene.losses,'Structured SVG preserves stable IDs in data-turboux-id and the source scene in metadata. Keep both for return import.','Raster images and font bytes are not embedded. Original project assets/font references are preserved on return; use portable project export for complete assets.','Only existing rectangle geometry, text, solid colors, font size and radius are imported. Interactions, materials, motion and grid definitions stay in the source scene.','Tab pages overlap as reference groups; visibility is not a runtime tab-state edit.'];
 const width=scene.viewport.width,height=scene.viewport.height,columns=Math.min(3,Math.max(1,scene.nodes.length)),gap=80;
 let parts=[];
 function emit(items,offset={x:0,y:0}){for(const item of items){if(['group','tab'].includes(item.type)){parts.push('<g data-turboux-id="'+escapeXml(item.id)+'" data-turboux-kind="'+item.type+'"><title>'+escapeXml(item.name)+'</title>');emit(item.children??[],offset);parts.push('</g>');continue;}if(!item.box){losses.push('Unplaced control omitted from SVG geometry: '+item.id);continue;}const b=item.box,a=item.appearance??{};parts.push('<g data-turboux-id="'+escapeXml(item.id)+'" data-turboux-kind="control" transform="translate('+(b.x-offset.x)+' '+(b.y-offset.y)+')">');parts.push('<rect data-turboux-role="box" x="0" y="0" width="'+b.width+'" height="'+b.height+'" rx="'+(a.radius??0)+'" fill="'+(color(a.fill)?a.fill:'#30343b')+'" stroke="'+(color(a.border)?a.border:'#777777')+'"/>');parts.push('<text data-turboux-role="label" x="8" y="'+((a.fontSize??16)+8)+'" font-size="'+(a.fontSize??16)+'" font-family="sans-serif" fill="'+(color(a.ink)?a.ink:'#eeeeee')+'">'+escapeXml(item.name)+'</text>');if(a.image||item.material?.image)losses.push('Image reference shown as labelled placeholder: '+item.id);if(item.type==='tabs')emit(item.children??[],{x:b.x,y:b.y});parts.push('</g>');}}
 for(const [i,frame]of scene.nodes.entries()){parts.push('<g data-turboux-id="'+escapeXml(frame.id)+'" data-turboux-kind="frame" transform="translate('+(i%columns)*(width+gap)+' '+Math.floor(i/columns)*(height+gap)+')"><title>'+escapeXml(frame.name)+'</title><rect x="0" y="0" width="'+width+'" height="'+height+'" fill="#181b20"/>');const grid=scene.gridPresets?.find(p=>p.id===frame.grid?.preset);if(grid){const guides=gridGeometry(grid,scene.viewport);parts.push('<g data-turboux-kind="guides" stroke="#557799" stroke-width="1">'+guides.x.map(x=>'<line x1="'+x+'" y1="0" x2="'+x+'" y2="'+height+'"/>').join('')+guides.y.map(y=>'<line x1="0" y1="'+y+'" x2="'+width+'" y2="'+y+'"/>').join('')+'</g>');losses.push('Grid guides are visual reference only; original grid definitions are preserved on SVG return.');}emit(frame.children);parts.push('</g>');}
 const distinct=[...new Set(losses)],unique=distinct.length>95?[...distinct.slice(0,94),(distinct.length-94)+' additional layer omissions; use scene JSON for complete semantic metadata.']:distinct,metadata={...scene,losses:unique};
 return {format:'turboux-svg-reference',version:1,projectId:scene.projectId,baseRevision:scene.baseRevision,losses:unique,svg:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+(columns*(width+gap)-gap)+' '+(Math.ceil(scene.nodes.length/columns)*(height+gap)-gap)+'"><metadata id="turboux-scene">'+escapeXml(JSON.stringify(metadata))+'</metadata>'+parts.join('')+'</svg>'};
}
function readStructuredSvg(source){
 if(typeof source!=='string'||source.length>1024*1024)throw Error('Structured SVG exceeds 1 MiB or is not text');
 if(/<!DOCTYPE|<!ENTITY|<\s*(script|style|foreignObject|iframe|image|use)\b/i.test(source))throw Error('Executable, external-resource and unsupported SVG elements are refused. Use the structured rectangle/text/group subset.');
 source=source.replace(/^\s*<\?xml[^?]*\?>/,'').replace(/<!--[\s\S]*?-->/g,'');
 const root={tag:'#document',attrs:{},children:[],text:''},stack=[root];let count=0,cursor=0;
 const tokens=source.matchAll(/<[^>]*>|[^<]+/g),allowed=new Set(['svg','metadata','g','rect','text','title','desc','line']);
 for(const token of tokens){if(token.index!==cursor)throw Error('Malformed SVG');cursor+=token[0].length;const raw=token[0];if(raw[0]!=='<'){if(/&(?!(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-f]+);)/i.test(raw))throw Error('Unsupported SVG entity');stack.at(-1).text+=decodeXml(raw);continue;}if(raw.startsWith('</')){const match=/^<\/([a-z][\w-]*)\s*>$/i.exec(raw);if(!match||stack.length===1||stack.at(-1).tag!==match[1].toLowerCase())throw Error('Malformed SVG hierarchy');stack.pop();continue;}const match=/^<([a-z][\w-]*)([\s\S]*?)(\/?)>$/i.exec(raw);if(!match||!allowed.has(match[1].toLowerCase())||++count>12000||stack.length>50)throw Error('Unsupported SVG element or hierarchy limit');const element={tag:match[1].toLowerCase(),attrs:{},children:[],text:''};let attrs=match[2],pos=0;const pattern=/\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;for(const a of attrs.matchAll(pattern)){if(a.index!==pos)throw Error('Malformed SVG attributes');pos+=a[0].length;const key=a[1].toLowerCase(),value=decodeXml(a[2]??a[3]);if(Object.hasOwn(element.attrs,key)||/^on|href|src|style/i.test(key)||/url\s*\(/i.test(value))throw Error('Unsafe or unsupported SVG attribute: '+key);if(!['xmlns','viewbox','id','data-turboux-id','data-turboux-kind','data-turboux-role','transform','x','y','width','height','rx','fill','stroke','stroke-width','font-size','font-family','x1','y1','x2','y2'].includes(key))throw Error('Unsupported SVG attribute: '+key);element.attrs[key]=value;}if(attrs.slice(pos).trim())throw Error('Malformed SVG attributes');if(element.tag==='g'&&element.attrs['data-turboux-kind']!=='guides'&&['fill','stroke','font-size','font-family'].some(key=>element.attrs[key]!==undefined))throw Error('Inherited group styles are unsupported; apply solid styles directly to mapped rectangles and labels.');if(element.attrs.transform){if(element.tag!=='g')throw Error('Transforms are supported only on groups; edit mapped rectangle x/y or its parent group translation.');translation(element.attrs.transform);}stack.at(-1).children.push(element);if(!match[3])stack.push(element);}
 if(cursor!==source.length||stack.length!==1||root.children.length!==1||root.children[0].tag!=='svg')throw Error('Malformed SVG document');
 const svg=root.children[0],metadata=svg.children.filter(n=>n.tag==='metadata'&&n.attrs.id==='turboux-scene');if(metadata.length!==1)throw Error('This SVG has no TurboUX stable-ID scene metadata. Use a TurboUX structured SVG or the Figma adapter scene JSON; arbitrary SVG import is not supported.');
 let scene;try{scene=JSON.parse(metadata[0].text);}catch{throw Error('Invalid SVG scene metadata');}if(scene?.format!=='turboui-scene'||scene.version!==1||!Array.isArray(scene.nodes))throw Error('Invalid SVG source scene');
 const known=new Map(),owners=new Map(),seen=new Set();function index(items,owner,depth=0){if(!Array.isArray(items)||depth>50)throw Error('Invalid source scene hierarchy');for(const item of items){if(!item||typeof item.id!=='string'||known.size>=12000)throw Error('Invalid source scene ID or element limit');if(known.has(item.id))throw Error('Duplicate source scene ID');known.set(item.id,item);owners.set(item.id,owner??item.id);if(item.children)index(item.children,owner??item.id,depth+1);}}index(scene.nodes);
 const textOf=n=>n.text+n.children.map(textOf).join('');
 function walk(elements,offset={x:0,y:0},frame=false){for(const node of elements){if(node.tag==='metadata')continue;const id=node.attrs['data-turboux-id'],kind=node.attrs['data-turboux-kind'],delta=translation(node.attrs.transform),point={x:offset.x+delta.x,y:offset.y+delta.y};if(id){const item=known.get(id);if(!item||seen.has(id))throw Error('Unknown or duplicate SVG stable ID: '+id);seen.add(id);if(kind==='frame'){if(item.type!=='frame')throw Error('SVG identity/type mismatch');const title=node.children.find(n=>n.tag==='title');if(title)item.name=textOf(title);walk(node.children,{x:0,y:0},item.id);continue;}if(!frame||owners.get(id)!==frame)throw Error('SVG layer moved outside its source frame');if(kind==='group'||kind==='tab'){if(item.type!==kind)throw Error('SVG group identity mismatch');walk(node.children,point,frame);continue;}if(kind!=='control'||!item.box)throw Error('Unsupported SVG control mapping');const boxes=node.children.filter(n=>n.tag==='rect'&&n.attrs['data-turboux-role']==='box'),labels=node.children.filter(n=>n.tag==='text'&&n.attrs['data-turboux-role']==='label');if(boxes.length!==1||labels.length!==1)throw Error('Each mapped control requires one rectangle and one label');const b=boxes[0].attrs,t=labels[0].attrs;item.box={...item.box,x:point.x+number(b.x,'x',0),y:point.y+number(b.y,'y',0),width:number(b.width,'width'),height:number(b.height,'height')};item.name=textOf(labels[0]);const a={...item.appearance};for(const [key,value]of [['fill',b.fill],['border',b.stroke],['ink',t.fill]]){if(value!==undefined&&!color(value))throw Error('Only six-digit solid SVG colors are supported');if(value!==undefined&&(a[key]!==undefined||value!==({fill:'#30343b',border:'#777777',ink:'#eeeeee'}[key])))a[key]=value;}if(b.rx!==undefined&&(a.radius!==undefined||Number(b.rx)!==0))a.radius=number(b.rx,'radius');if(t['font-size']!==undefined&&(a.fontSize!==undefined||Number(t['font-size'])!==16))a.fontSize=number(t['font-size'],'font size');if(Object.keys(a).length)item.appearance=a;walk(node.children,point,frame);continue;}walk(node.children,point,frame);}}
 walk(svg.children);if(!seen.size)throw Error('No stable-ID layers found in SVG');scene.losses=[...(scene.losses??[]).slice(0,98),'Structured SVG import only applies known geometry/text/solid styles; deleted or omitted layers are retained. Unmapped shapes are reference-only. Font/image bytes, original grouping, actions and native metadata remain in the original project.'];return scene;
}
;return {exportStructuredSvg,readStructuredSvg};})();
modules["interchange"]=(()=>{const { exportStructuredSvg, readStructuredSvg }=modules["svg-interchange"];
const { parseSpec }=modules["spec"];
const { groupMembers }=modules["hierarchy"];
function exportScene(snapshot){
 const raw=snapshot.working;
 function controlNode(control){return {id:control.id,type:control.type,name:control.label,box:control.box??null,appearance:control.appearance??null,preset:control.preset??null,material:control.material??null,motion:control.motion??[],sceneId:control.sceneId??null,children:control.type==='tabs'?control.tabs.map(tab=>({id:tab.id,type:'tab',name:tab.label,children:tab.controls.map(controlNode)})):[]};}
 function children(screen,parent){return [...(screen.groups??[]).filter(g=>g.parent===parent).map(group=>{const ids=groupMembers(screen,group.id).controls,boxes=screen.controls.filter(c=>ids.includes(c.id)&&c.box).map(c=>c.box);const x=boxes.length?Math.min(...boxes.map(b=>b.x)):0,y=boxes.length?Math.min(...boxes.map(b=>b.y)):0;return {id:group.id,type:'group',name:group.label,hidden:!!group.hidden,locked:!!group.locked,box:{x,y,width:boxes.length?Math.max(...boxes.map(b=>b.x+b.width))-x:8,height:boxes.length?Math.max(...boxes.map(b=>b.y+b.height))-y:8},children:children(screen,group.id)};}),...screen.controls.filter(c=>c.parent===parent).map(controlNode)];}
 return {format:'turboui-scene',version:1,coordinateSpace:'artboard',projectId:raw.id,baseRevision:snapshot.revision,viewport:raw.viewport??{width:1920,height:1080,safeArea:.06},tokens:raw.theme??{},showcaseResources:raw.scenes3d??[],gridPresets:raw.grids??[],nodes:raw.screens.map(screen=>({id:screen.id,type:'frame',name:screen.title,grid:screen.grid??null,backdropScene:screen.backdropScene??null,children:children(screen,undefined)})),losses:['3D resources are metadata only; Figma receives no live renderer. Scene edits are imported through scene.edit or scene JSON, not Figma styling import.','Reference captures and native assets are not embedded.','Interaction routes remain in the TurboUX project.','Group bounds are derived; child geometry is in artboard coordinates.']};
}
function importScene(current,scene){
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

function exportSvgScene(snapshot){return exportStructuredSvg(exportScene(snapshot));}
function sceneInput(payload){if((payload.scene!==undefined)===(payload.svg!==undefined))throw Error("Provide exactly one scene JSON object or structured SVG string.");return payload.svg!==undefined?readStructuredSvg(payload.svg):payload.scene;}
;return {exportScene,importScene,exportSvgScene,sceneInput};})();
modules["handoff"]=(()=>{const { componentRegistry }=modules["registry"];
const { paletteEvidence }=modules["package-data"];

function exportHandoff(snapshot){
 const raw=snapshot.working;
 const parameterNames={radius:'OuterCornersizes',textureScale:'TextureScale',colorTile:'IsColourTile',selected:'IsSelected',strokeRelative:'StrokeWidth',strokePixels:'StrokeWidthPixels',safety:'StrokeCornerSafety',background:'HasBackground',hoverBrightness:'HoverBrightness',backgroundFitWidth:'BackgroundFitWidth',fitWidth:'TextureFitWidth',color:'CustomColour',stroke:'StrokeColor',pixelLocked:'bStrokePixelLocked'};
 function widget(control,parent){
  const preset=componentRegistry.find(item=>item.id===control.preset),glass=control.material&&paletteEvidence?.glass;
  return {id:control.id,parent:control.parent??parent??null,role:control.type,sceneId:control.sceneId??null,label:control.label,geometry:control.box??null,placement:control.box?'authored-artboard-units':'unplaced',style:control.appearance??null,preset:control.preset??null,
   native:{reference:glass?.class??preset?.native??null,confidence:glass||preset?.native?'supplied-reference; native readback unverified':'unresolved',hierarchy:glass?.hierarchy??null,slot:null},
   material:control.material?{recipe:control.material.recipe,authored:control.material,parameters:Object.fromEntries(Object.entries(parameterNames).filter(([key,name])=>control.material[key]!==undefined&&glass?.params[name]).map(([key,name])=>[name,{value:control.material[key],type:glass.params[name].type,colorSpace:['color','stroke'].includes(key)?'linear RGB':null}])),confirmed:glass?.confirmed??[],leads:glass?.lead??[],unmapped:['Preview opacity has no confirmed scalar parameter binding.','Local illustration paths require native texture asset resolution.']}:null,
   behavior:{action:control.action??null,setting:control.setting??null,disabled:control.disabled??false,enabledWhen:control.enabledWhen??null,options:control.options??null},
   animation:control.motion??[],unresolved:['Native parent slot and layout policy require explicit implementation.','Focus/action assets require CommonUI/Enhanced Input binding confirmation.'],
   pages:control.type==='tabs'?control.tabs.map(tab=>({id:tab.id,label:tab.label,icon:tab.icon??null,initial:tab.id===control.initial,children:tab.controls.map(child=>widget(child,tab.id))})):[]};
 }
 return {format:'turboui-umg-handoff',version:1,projectId:raw.id,revision:snapshot.revision,status:'proposal; no automatic Unreal writes',units:'artboard design pixels',viewport:raw.viewport??{width:1920,height:1080,safeArea:.06},showcaseResources:raw.scenes3d??[],gridPresets:raw.grids??[],screens:raw.screens.map(screen=>({id:screen.id,title:screen.title,kind:screen.kind,backdropScene:screen.backdropScene??null,grid:screen.grid??null,evidence:screen.evidence,groups:screen.groups??[],widgets:screen.controls.map(control=>widget(control,null)),focus:{initial:screen.initialFocus??null,navigation:screen.navigation??null},input:{bindings:screen.bindings??{},back:screen.back??null,pause:screen.pause??null},reference:screen.reference?{image:screen.reference.image,immutable:true}:null})),actions:raw.actions,settings:raw.settings,limitations:['Logical hierarchy is preserved; it is not a verified native widget tree.','Material timing, shader order and native asset availability remain unverified.','Reference pixels and proposed controls are separate sources.']};
}
;return {exportHandoff};})();
modules["project-read"]=(()=>{const { parseSpec }=modules["spec"];
const { exportScene, importScene, exportSvgScene, sceneInput }=modules["interchange"];
const { exportHandoff }=modules["handoff"];
const { createState, active, reduce, previewPath }=modules["model"];
const { resolveScreenKey, screenInputs }=modules["input-domain"];
function readProjectCommand(current,type,payload){
 if(type==='scene.import.preview')return importScene(current,sceneInput(payload));
 if(type==='project.export'){
  if(payload.format==='scene')return exportScene(current);
  if(payload.format==='svg')return exportSvgScene(current);
  if(payload.format==='handoff')return exportHandoff(current);
  if(payload.format==='project')return {format:'turboui-project',version:1,baseline:current.baseline??current.working,working:current.working,editor:current.editor,revision:current.revision};
  throw Error('Choose project, scene or handoff export.');
 }
 if(type==='play.simulate'){
  const spec=parseSpec(JSON.stringify(current.working));let state=createState(spec);if(payload.path)state=previewPath(spec,state,payload.path);
  if(!Array.isArray(payload.steps)||payload.steps.length>200)throw Error('Provide up to 200 Play steps.');const trace=[];
  for(const step of payload.steps){let intent=step;
   if(step.key!==undefined){const resolution=resolveScreenKey(current.working,active(state).screen,step.key,payload.device??'keyboard');intent=resolution?.handled?(resolution.intent?{type:resolution.intent}:null):{type:({Enter:'activate',Backspace:'back',ArrowUp:'up',ArrowDown:'down',ArrowLeft:'left',ArrowRight:'right'})[step.key]??current.working.authoring?.deviceProfile?.keyboard?.[step.key]};}
   if(intent?.type){if(!['activate','back','pause','up','down','left','right','previous-tab','next-tab','secondary','tertiary','view','focus','value','scenario'].includes(intent.type))throw Error('Unsupported Play intent.');state=reduce(spec,state,intent);}
   const frame=active(state);trace.push({screen:frame.screen,focus:frame.focus,tab:frame.tab,handled:!!intent?.type,inputs:current.working.inputs?screenInputs(current.working.inputs,frame.screen,payload.device??'all'):null});
  }
  return {trace,stack:state.stack,saved:Object.fromEntries(state.saved),draft:Object.fromEntries(state.draft),limits:'Static navigation simulation. No physical device or native engine execution.'};
 }
 throw Error('Unsupported project read.');
}
;return {readProjectCommand};})();
modules["commands"]=(()=>{// Generated from typed/commands.ts by tools/package-typed.mjs. Edit the typed source.
const { inputCommand }=modules["input-domain"];
const { authoringCommand }=modules["authoring-domain"];
const { editLayerSelection }=modules["layer-edit"];
const { layerState }=modules["hierarchy"];
const { applyModelEdit }=modules["model-edit"];
const { readProjectCommand }=modules["project-read"];
const { importScene, sceneInput }=modules["interchange"];
const { validateAssetBindings }=modules["assets"];
const { editShowcase }=modules["showcase"];
const { editGrid }=modules["grid"];
const { validateSelection }=modules["context"];
const { allLayerControls }=modules["hierarchy"];
const { editGroup }=modules["hierarchy"];
const { parseSpec }=modules["spec"];
const { appendBrick }=modules["registry"];
const { arrangeFrames }=modules["layout"];
function executeProjectCommand(current, command) {
  if (!Number.isSafeInteger(current.revision) || current.revision < 0 || current.revision >= Number.MAX_SAFE_INTEGER) throw new Error("Invalid current revision.");
  if (!command || command.expectedRevision !== current.revision) throw new Error("Stale revision. Read the current project and retry the intended change.");
  if (!["human", "assistant", "import"].includes(command.origin)) throw new Error("Command origin must be human, assistant or import.");
  if (typeof command.summary !== "string" || !command.summary.trim() || command.summary.length > 200) throw new Error("Provide a concise change summary (1\u2013200 characters).");
  const copy = (value) => JSON.parse(JSON.stringify(value));
  let working = copy(current.working), editor = copy(current.editor);
  const payload = command.payload ?? {};
  if (["project.export", "play.simulate", "scene.import.preview"].includes(command.type)) return { ...current, result: readProjectCommand(current, command.type, payload), readOnly: true };
  let result = null;
  if (command.type === "scene.import.apply") {
    const imported = importScene(current, sceneInput(payload));
    if (!Array.isArray(payload.screens) || payload.screens.some((id) => !working.screens.some((s) => s.id === id))) throw Error("Choose existing screens from the reviewed import.");
    if (payload.includeGrids) working.grids = copy(imported.working.grids ?? []);
    for (const id of payload.screens) working.screens[working.screens.findIndex((s) => s.id === id)] = copy(imported.working.screens.find((s) => s.id === id));
    result = { screens: payload.screens, losses: imported.losses };
  } else if (["model.batch", "project.fields", "project.order", "screen.fields", "controls.order", "screen.upsert", "screen.remove", "action.upsert", "action.remove", "setting.upsert", "setting.remove", "control.upsert", "control.remove"].includes(command.type)) {
    applyModelEdit(working, command.type, payload);
  } else if (command.type.startsWith("input.")) {
    result = inputCommand(working, command.type, payload, command.origin);
    if (["input.resolve", "input.conflicts", "input.query", "input.export"].includes(command.type)) return { ...current, result, readOnly: true };
  } else if (/^(style|guidance|preset)\./.test(command.type)) {
    result = authoringCommand(working, command.type, payload);
  } else if (command.type === "history.restore") {
    working = copy(payload.working);
    editor = copy(payload.editor);
    if (!editor || Object.keys(editor).some((k) => !["positions", "space", "selection", "assets"].includes(k)) || !editor.positions || editor.space !== "frames-v1") throw Error("Invalid history editor metadata.");
    if (editor.assets) editor.assets = validateAssetBindings(editor.assets);
    for (const [id, p] of Object.entries(editor.positions)) if (!working.screens.some((s) => s.id === id) || !p || ![p.x, p.y].every((n) => Number.isFinite(n) && Math.abs(n) <= 1e5)) throw Error("Invalid restored frame position.");
  } else if (command.type === "layer.edit") {
    result = editLayerSelection(working, payload.screen, payload.controls, payload.operation, payload.group ?? null);
  } else if (command.type === "layer.boxes.set") {
    const screen = working.screens.find((s) => s.id === payload.screen);
    if (!screen || !Array.isArray(payload.items) || !payload.items.length || payload.items.length > 200) throw Error("Choose a screen and 1\u2013200 element boxes.");
    for (const item of payload.items) {
      const c = allLayerControls(screen).find((c2) => c2.id === item.id);
      if (!c || layerState(screen, c).locked) throw Error("Unknown or locked element.");
      if (c.type === "tabs" && c.box) {
        const dx = item.box.x - c.box.x, dy = item.box.y - c.box.y;
        for (const child of c.tabs.flatMap((t) => t.controls)) if (child.box && !payload.items.some((i) => i.id === child.id) && !layerState(screen, child).locked) {
          child.box.x = Math.max(0, child.box.x + dx);
          child.box.y = Math.max(0, child.box.y + dy);
        }
      }
      c.box = copy(item.box);
    }
  } else if (command.type === "assets.bind") {
    editor.assets = validateAssetBindings(payload.bindings);
  } else if (command.type === "scene.edit") {
    editShowcase(working, payload);
  } else if (command.type === "grid.edit") {
    editGrid(working, payload);
  } else if (command.type === "selection.set") {
    editor.selection = validateSelection(working, payload);
  } else if (command.type === "group.edit") {
    editGroup(working, payload);
  } else if (command.type === "elements.append") {
    const screen = working.screens.find((item) => item.id === payload.screen);
    if (!screen || !Array.isArray(payload.controls) || !payload.controls.length || payload.controls.length > 20) throw new Error("Choose a screen and propose 1\u201320 controls.");
    for (const control of payload.controls) {
      if (control.type === "tabs") throw new Error("Builder currently accepts leaf components only.");
      screen.controls.push(copy(control));
      if (["button", "card", "toggle", "slider"].includes(control.type)) screen.initialFocus ??= control.id;
    }
    screen.evidence = { status: "proposed", method: "source-review", note: "Accepted agent-proposed editable elements; native behavior unverified." };
  } else if (command.type === "project.replace") {
    working = copy(payload.working);
  } else if (command.type === "screen.patch") {
    const screen = working.screens.find((item) => item.id === payload.screen);
    if (!screen) throw new Error("Unknown screen: " + payload.screen);
    for (const [key, value] of Object.entries(payload.fields ?? {})) {
      if (!["title", "description", "lane"].includes(key)) throw new Error("Unsupported screen field: " + key);
      screen[key] = value;
    }
    screen.evidence = { status: "proposed", method: "source-review", note: "Authored screen properties; native implementation unverified." };
  } else if (command.type === "component.add") {
    result = appendBrick(working, payload.screen, payload.component, payload.label, payload.tab, payload.preset);
    if (payload.box) allLayerControls(working.screens.find((item) => item.id === payload.screen)).find((item) => item.id === result).box = copy(payload.box);
  } else if (command.type === "frames.arrange") {
    editor.positions = arrangeFrames(working);
  } else if (command.type === "frames.move") {
    for (const [id, point] of Object.entries(payload.positions ?? {})) {
      if (!working.screens.some((screen) => screen.id === id) || !point || ![point.x, point.y].every((value) => Number.isFinite(value) && Math.abs(value) <= 1e5)) throw new Error("Invalid frame position: " + id);
      editor.positions[id] = { x: point.x, y: point.y };
    }
  } else if (command.type === "frame.move") {
    if (!working.screens.some((item) => item.id === payload.screen)) throw new Error("Unknown frame: " + payload.screen);
    if (![payload.x, payload.y].every((value) => Number.isFinite(value) && Math.abs(value) <= 1e5)) throw new Error("Frame coordinates must be finite and within \xB1100000.");
    editor.positions[payload.screen] = { x: payload.x, y: payload.y };
  } else throw new Error("Unsupported command: " + command.type);
  if (command.origin !== "human") {
    const previous = (current.working.inputs?.decisions ?? []).filter((d) => d.origin === "human");
    const next = (working.inputs?.decisions ?? []).filter((d) => d.origin === "human");
    if (command.type !== "input.import" && JSON.stringify(previous) !== JSON.stringify(next)) throw Error("Only human commands may create or change human decisions.");
  }
  parseSpec(JSON.stringify(working));
  if (editor.selection) {
    const screen = working.screens.find((s) => s.id === editor.selection.screen);
    if (!screen) delete editor.selection;
    else editor.selection = validateSelection(working, { screen: screen.id, controls: editor.selection.controls.filter((id) => allLayerControls(screen).some((c) => c.id === id)) });
  }
  const defaults = working.screens.some((screen) => !Object.hasOwn(editor.positions, screen.id)) ? arrangeFrames(working) : {};
  for (const screen of working.screens) if (!Object.hasOwn(editor.positions, screen.id)) {
    const point = { ...defaults[screen.id] };
    while (Object.values(editor.positions).some((other) => Math.abs(other.x - point.x) < 520 && Math.abs(other.y - point.y) < 330)) point.y += 360;
    editor.positions[screen.id] = point;
  }
  for (const id of Object.keys(editor.positions)) if (!working.screens.some((screen) => screen.id === id)) delete editor.positions[id];
  return {
    working,
    editor,
    revision: current.revision + 1,
    result,
    change: { revision: current.revision + 1, origin: command.origin, type: command.type, summary: command.summary }
  };
}

;return {executeProjectCommand};})();
modules["skill"]=(()=>{const validId=id=>typeof id==='string'&&/^[a-z][a-z0-9._-]{0,79}$/.test(id)&&!id.includes('..');
function check(value,message){if(!value)throw new Error(message);}
// Drafts may contain incomplete metadata/front matter; Save still uses validateSkill.
function validateSkillDraft(value){
 check(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>['data','revision'].includes(key)),'Invalid recovery envelope');
 check(Number.isSafeInteger(value.revision)&&value.revision>=0,'Invalid recovery revision');
 const data=value.data,limits={id:80,title:160,description:1000,license:300,provenance:2000,markdown:100000,category:80};
 check(data&&typeof data==='object'&&!Array.isArray(data)&&Object.keys(data).every(key=>Object.hasOwn(limits,key)||['tags','resources'].includes(key)),'Invalid recovery fields');
 for(const [key,limit]of Object.entries(limits))check((key==='category'&&data[key]===undefined)||(typeof data[key]==='string'&&data[key].length<=limit),'Invalid recovery '+key);
 check(data.tags===undefined||(Array.isArray(data.tags)&&data.tags.length<=12&&data.tags.every(tag=>typeof tag==='string'&&tag.length<=40)),'Invalid recovery tags');
 const resources=data.resources??{};check(resources&&typeof resources==='object'&&!Array.isArray(resources)&&Object.keys(resources).length<=32,'Invalid recovery resources');
 for(const [name,text]of Object.entries(resources)){check(/^(?:references\/)?[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(md|json|txt)$/.test(name)&&!name.includes('..'),'Unsupported recovery resource path');check(typeof text==='string'&&text.length<=100000,'Invalid recovery resource text');}
 check(new TextEncoder().encode(JSON.stringify(value)).length<=500000,'Recovery draft too large');return structuredClone({...value,data:{...data,resources}});
}
function validateSkill(value){
 check(value&&Object.keys(value).every(key=>['id','title','description','license','provenance','markdown','resources','category','tags'].includes(key)),'Unknown skill metadata field');
 check(value&&validId(value.id),'Invalid stable skill ID');check(typeof value.title==='string'&&value.title.trim()&&value.title.length<=160,'Skill title required');
 check(typeof value.description==='string'&&value.description.trim()&&value.description.length<=1000,'Skill description required');
 check(typeof value.license==='string'&&value.license.trim()&&value.license.length<=300,'Preserve a license or explicit rights status');
 check(typeof value.provenance==='string'&&value.provenance.trim()&&value.provenance.length<=2000,'Preserve provenance');
 if(value.category!==undefined)check(typeof value.category==='string'&&value.category.trim()&&value.category.length<=80,'Category requires 1–80 characters');
 if(value.tags!==undefined)check(Array.isArray(value.tags)&&value.tags.length<=12&&value.tags.every(tag=>typeof tag==='string'&&tag.trim()&&tag.length<=40),'Tags require up to 12 short labels');
 check(typeof value.markdown==='string'&&value.markdown.length<=100000&&value.markdown.startsWith('---\n'),'SKILL.md needs YAML front matter');
 const match=value.markdown.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);check(match,'Complete YAML front matter required');const front=match[1];check(front.split('\n').includes('name: '+value.id)&&/^description: .+/m.test(front),'Front matter name must match stable ID and include description');
 const resources=value.resources??{};check(typeof resources==='object'&&!Array.isArray(resources),'Resources must be a text resource map');check(Object.keys(resources).length<=32,'Maximum 32 supporting text resources');
 for(const [name,text] of Object.entries(resources)){check(/^(?:references\/)?[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(md|json|txt)$/.test(name)&&!name.includes('..'),'Unsupported resource path');check(typeof text==='string'&&text.length<=100000,'Resource exceeds size limit');}
 check(new TextEncoder().encode(JSON.stringify(value)).length<=500000,'Skill package too large');return structuredClone({...value,resources});
}
;return {validateSkillDraft,validateSkill};})();
globalThis.TextEncoder=class {encode(text){const bytes=[];for(const character of String(text)){let c=character.codePointAt(0);if(c>=0xd800&&c<=0xdfff)c=0xfffd;if(c<128)bytes.push(c);else if(c<2048)bytes.push(192|(c>>6),128|(c&63));else if(c<65536)bytes.push(224|(c>>12),128|((c>>6)&63),128|(c&63));else bytes.push(240|(c>>18),128|((c>>12)&63),128|((c>>6)&63),128|(c&63));}return new Uint8Array(bytes);}};
globalThis.turbouiDomain=(operation,text)=>{try{const input=JSON.parse(text);let value;if(operation==='selection'){value=modules.context.validateSelection(input.working,input.selection);}else if(operation==='builder.request'){value=modules.context.validateBuilderRequest(input.working,input.request);}else if(operation==='validate'){modules.spec.parseSpec(JSON.stringify(input));value=input;}else if(operation==='preset'){value=modules.preset.validatePreset(input);}else if(operation==='skill'){value=modules.skill.validateSkill(input);}else if(operation==='command'){value=modules.commands.executeProjectCommand(input.current,input.command);}else throw new Error('Unsupported domain operation');return JSON.stringify({ok:true,value});}catch(error){return JSON.stringify({ok:false,error:String(error.message).slice(0,2000)});}};