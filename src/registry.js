import { validatePreset } from './preset.js';
import { paletteEvidence } from './package-data.js';
import { glassPreset } from './material.js';
// Provisional browser bricks. Claude's incoming catalogue can supply native mappings later.
export const componentRegistry = [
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

const familyTypes={tabs_top:'tabs',icon_tabs:'tabs',dropdown:'dropdown',popup:'dialog',text_button_menu:'button',button_base_light:'button',button_base_dark:'button',button_cta:'button',button_modal:'button',bound_action:'prompt',breadcrumb:'text',side_nav:'button',team_toggle:'toggle',option_rotator:'slider',option_slider:'slider',section_header:'text',details_panel:'container',scenario_card:'card',card_family:'card',hero_card:'glass-card',store_card:'card',news_tile:'card',player_box:'container',stat_panel:'list',team_bars:'list',ability_bar:'list',social_panel:'list',titles:'text'};
for(const family of paletteEvidence?.families??[]){const type=familyTypes[family.id];if(!type)continue;componentRegistry.push({id:'sample-'+family.id,name:family.name,category:family.category,type:type==='glass-card'?'card':type,glass:type==='glass-card',native:family.asset,confidence:'supplied-evidence',thumbnail:family.thumbnail,source:family.id,icons:family.id==='icon_tabs',size:family.id==='scenario_card'?[328,664]:family.id==='side_nav'?[208,52]:family.id.startsWith('option_')?[728,50]:type==='glass-card'?[266,352]:['container','list'].includes(type)?[480,320]:[360,64]});}

let sharedPresetStore=null;
export function configurePresetStore(save){sharedPresetStore=save;}
export function registerUserPreset(input){
 const value=validatePreset(input),template={};for(const key of ['appearance','material','motion','options'])if(value[key])template[key]=structuredClone(value[key]);
 const preset={id:value.id,name:value.name,category:'My presets',type:value.type,size:value.size,template,document:value};
 const existing=componentRegistry.findIndex(item=>item.id===value.id);if(existing>=0)componentRegistry[existing]=preset;else componentRegistry.push(preset);return preset;
}
export function userPresetDocument(id){return componentRegistry.find(item=>item.id===id)?.document;}
try{if(typeof localStorage!=='undefined'){const text=localStorage.getItem('turboui.presets.v1');if(text&&text.length<250000)for(const preset of JSON.parse(text).slice(0,100))registerUserPreset(preset);}}catch{}
export async function saveUserPreset(control,name){
 let value=validatePreset({name,type:control.type,size:[control.box?.width??360,control.box?.height??64],...Object.fromEntries(['appearance','material','motion','options'].filter(k=>control[k]).map(k=>[k,structuredClone(control[k])]))});
 if(sharedPresetStore)value=await sharedPresetStore(value);
 const stored=componentRegistry.filter(item=>item.category==='My presets'&&item.id!==value.id).map(item=>item.document);if(stored.length>=100)throw new Error('Maximum 100 user presets');
 try{localStorage.setItem('turboui.presets.v1',JSON.stringify([...stored,value]));}catch(error){if(!sharedPresetStore)throw error;}
 return {...registerUserPreset(value),savedTo:sharedPresetStore?'shared local library':'this browser library'};
}

export function appendBrick(raw, screenId, type, label, tabId, presetData) {
  const supplied=presetData?validatePreset(presetData):null;
  const preset=supplied?{id:supplied.id,name:supplied.name,type:supplied.type,size:supplied.size,template:Object.fromEntries(['appearance','material','motion','options'].filter(k=>supplied[k]).map(k=>[k,supplied[k]]))}:componentRegistry.find(item=>item.id===type);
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
    raw.screens.push({id:dialogId,kind:'modal',title:'New dialog',description:'Edit this proposed dialog. Confirmation remains unassigned until you connect an action.',back:close,initialFocus:id+'.cancel',controls:[{id:id+'.cancel',type:'button',label:'Cancel',action:close,box:{x:vp.width*.22,y:vp.height*.6,width:vp.width*.2,height:72}},{id:id+'.confirm',type:'button',label:'Confirm',disabled:true,box:{x:vp.width*.46,y:vp.height*.6,width:vp.width*.2,height:72}}],layout:{type:'dialog',columns:2},evidence:{status:'proposed',method:'synthetic',note:'Authored modal with Back return; confirmation behavior is unassigned.'}});
    control.action=open;control.detail='Opens the new authored dialog.';
  }

  if(kind==='tabs'){const viewport=raw.viewport??{width:1920,height:1080};control.initial=id+'.page-1';control.tabs=(type==='sample-tabs_top'?['GAME','VIDEO','GRAPHICS','AUDIO','ONLINE','CONTROLS']:['Page 1','Page 2']).map((pageLabel,index)=>{const n=index+1;return {id:id+'.page-'+n,label:pageLabel,...(preset.icons?{icon:n===1?'grid':'circle'}:{}),controls:[{id:id+'.text-'+n,type:'text',label:'Page '+n+' content',box:{x:96,y:Math.min(240,viewport.height-100),width:Math.min(500,viewport.width-96),height:80},appearance:{fontSize:32,ink:'#ededed'}}]};});}
  control.appearance={fill:kind==='text'||kind==='prompt'?'#202020':'#303030',ink:'#ededed',radius:4,fontSize:kind==='text'?32:20};
  if(type==='sample-button_base_light')Object.assign(control.appearance,{fill:'#e5e5e5',ink:'#151515'});
  if(type==='sample-dropdown')Object.assign(control.appearance,{fill:'#007639',ink:'#f0f0f0'});
  if(type==='sample-button_cta')Object.assign(control.appearance,{fill:'#d8ba4b',ink:'#151515'});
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
