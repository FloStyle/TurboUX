// Parent links describe real persistent groups. Geometry stays in artboard units.
export function validateHierarchy(screen) {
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

export function allLayerControls(screen){return screen.controls.flatMap(c=>c.type==='tabs'?[c,...c.tabs.flatMap(t=>t.controls)]:[c]);}

export function layerState(screen,control) {
 let hidden=Boolean(control.box?.hidden),locked=Boolean(control.box?.locked),parent=control.parent;
 const container=screen.controls.find(c=>c.type==='tabs'&&c.tabs.some(t=>t.controls.some(child=>child.id===control.id)));if(container){const inherited=layerState(screen,container);hidden||=inherited.hidden;locked||=inherited.locked;}
 const visited=new Set();
 while(parent&&!visited.has(parent)){visited.add(parent);const group=screen.groups?.find(g=>g.id===parent);if(!group)break;hidden||=Boolean(group.hidden);locked||=Boolean(group.locked);parent=group.parent;}
 return {hidden,locked};
}

export function groupMembers(screen,id) {
 const groups=new Set([id]);let changed=true;
 while(changed){changed=false;for(const group of screen.groups??[])if(groups.has(group.parent)&&!groups.has(group.id)){groups.add(group.id);changed=true;}}
 return {groups:[...groups],controls:screen.controls.filter(c=>groups.has(c.parent)).map(c=>c.id)};
}

export function editGroup(raw,payload) {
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
