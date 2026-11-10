import { paletteEvidence } from './package-data.js';
import { glassPreset } from './material.js';
// Provisional browser bricks. Claude's incoming catalogue can supply native mappings later.
export const componentRegistry = [
  { id: 'glass-card', name: 'Glass card', category: 'Cards', slots: ['overlay'], native: null, size:[266,352] },
  { id: 'button', name: 'Button', category: 'Actions', slots: [], native: null },
  { id: 'card', name: 'Card', category: 'Actions', slots: [], native: null },
  { id: 'toggle', name: 'Toggle', category: 'Settings', slots: [], native: null },
  { id: 'slider', name: 'Slider', category: 'Settings', slots: [], native: null },
  {id:'text',name:'Text',category:'Text',type:'text',size:[400,80]},
  {id:'image',name:'Image',category:'Media',type:'image',size:[480,270]},
  {id:'container',name:'Panel',category:'Containers',type:'container',size:[600,400]},
  {id:'list',name:'Scrollable sample list',category:'Collections',type:'list',size:[400,320]},
  {id:'prompt',name:'Input prompt',category:'Navigation',type:'prompt',size:[320,48]},
  {id:'scene',name:'3D placeholder',category:'Media',type:'scene',size:[480,320]},
];

const familyTypes={text_button_menu:'button',button_base_light:'button',button_base_dark:'button',button_cta:'button',button_modal:'button',bound_action:'prompt',breadcrumb:'text',side_nav:'button',team_toggle:'toggle',option_rotator:'slider',option_slider:'slider',section_header:'text',details_panel:'container',scenario_card:'card',card_family:'card',hero_card:'glass-card',store_card:'card',news_tile:'card',player_box:'container',stat_panel:'list',team_bars:'list',ability_bar:'list',social_panel:'list',titles:'text'};
for(const family of paletteEvidence?.families??[]){const type=familyTypes[family.id];if(!type)continue;componentRegistry.push({id:'sample-'+family.id,name:family.name,category:family.category,type:type==='glass-card'?'card':type,glass:type==='glass-card',native:family.asset,confidence:'supplied-evidence',thumbnail:family.thumbnail,source:family.id,size:family.id==='scenario_card'?[328,664]:family.id==='side_nav'?[208,52]:family.id.startsWith('option_')?[728,50]:type==='glass-card'?[266,352]:['container','list'].includes(type)?[480,320]:[360,64]});}

export function registerUserPreset(value){
 if(!value||typeof value.name!=='string'||value.name.length>80||!['button','card','toggle','slider','text','image','container','list','prompt','scene'].includes(value.type))throw new Error('Unsupported preset');
 const id='user-'+value.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').slice(0,60);const template={};for(const key of ['appearance','material','motion'])if(value[key])template[key]=structuredClone(value[key]);
 const preset={id,name:value.name,category:'My presets',type:value.type,size:value.size??[360,64],template};
 const existing=componentRegistry.findIndex(item=>item.id===id);if(existing>=0)componentRegistry[existing]=preset;else componentRegistry.push(preset);
 return preset;
}
try{if(typeof localStorage!=='undefined'){const text=localStorage.getItem('turboui.presets.v1');if(text&&text.length<250000)for(const preset of JSON.parse(text).slice(0,100))registerUserPreset(preset);}}catch{}
export function saveUserPreset(control,name){const value={name,type:control.type,size:[control.box?.width??360,control.box?.height??64]};for(const key of ['appearance','material','motion'])if(control[key])value[key]=structuredClone(control[key]);const stored=componentRegistry.filter(item=>item.category==='My presets').map(item=>({name:item.name,type:item.type,size:item.size,...item.template})).filter(item=>item.name!==name);if(stored.length>=100)throw new Error('Maximum 100 user presets');localStorage.setItem('turboui.presets.v1',JSON.stringify([...stored,value]));return registerUserPreset(value);}

export function appendBrick(raw, screenId, type, label) {
  const preset=componentRegistry.find(item=>item.id===type);
  if (!preset) throw new Error('Unsupported provisional brick.');
  const screen = raw.screens.find(item => item.id === screenId);
  if (!screen) throw new Error('Choose a screen first.');
  const existing = JSON.stringify(raw);
  let serial = 1; while (existing.includes('"authored.' + type + '-' + serial + '"')) serial++;
  const id = 'authored.' + type + '-' + serial;
  const control = { id, type: preset.type??(type === 'glass-card' ? 'card' : type), label: label || preset.name, preset:type };
  if (type === 'glass-card'||preset.glass) control.material = glassPreset();
  const kind=control.type;
  control.appearance={fill:kind==='text'||kind==='prompt'?'#202020':'#303030',ink:'#ededed',radius:4,fontSize:kind==='text'?32:20};
  if(type==='sample-button_base_light')Object.assign(control.appearance,{fill:'#e5e5e5',ink:'#151515'});
  if(type==='sample-button_cta')Object.assign(control.appearance,{fill:'#d8ba4b',ink:'#151515'});
  if(kind==='list')control.appearance.items=['Sample item 1','Sample item 2','Sample item 3'];
  if (kind === 'toggle' || kind === 'slider') {
    let number = 1; while (raw.settings.some(item => item.id === 'authored.setting-' + number)) number++;
    control.setting = 'authored.setting-' + number;
    raw.settings.push(kind === 'toggle' ? { id: control.setting, type: 'boolean', initial: false } : { id: control.setting, type: 'integer', initial: 50, min: 0, max: 100, step: 5 });
  } else if(['button','card'].includes(kind)) { control.disabled = true; control.detail = 'Proposed control. Connect an action port to assign a destination.'; }
  if(preset.template)Object.assign(control,structuredClone(preset.template));
  screen.controls.push(control);
  if(['button','card','toggle','slider'].includes(kind))screen.initialFocus ??= id;
  screen.evidence = { status: 'proposed', method: 'source-review', note: 'User-authored controls; original screenshot pixels remain unchanged.' };
  return id;
}
