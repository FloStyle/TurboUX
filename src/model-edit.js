// Semantic edits used by legacy property forms as well as MCP. Atomic batches
// validate the finished model, so replacing a route and its caller is one edit.
const clone=value=>JSON.parse(JSON.stringify(value));
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function fields(before,after,omit=[]){const set={},remove=[];for(const key of new Set([...Object.keys(before),...Object.keys(after)])){if(omit.includes(key))continue;if(!Object.hasOwn(after,key))remove.push(key);else if(!equal(before[key],after[key]))set[key]=clone(after[key]);}return {fields:set,remove};}
export function planModelEdits(before,after){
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
export function applyModelEdit(raw,type,payload){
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
