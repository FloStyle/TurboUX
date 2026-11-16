import { allLayerControls, layerState } from './hierarchy.js';
import { validatePreset } from './preset.js';

function text(value,label,max=160){if(typeof value!=='string'||!value.trim()||value.length>max)throw Error(label+' must contain 1–'+max+' characters.');return value;}
function id(value){text(value,'ID',120);if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value))throw Error('Use a stable ID containing letters, numbers, dots, dashes or underscores.');return value;}
function selected(raw,payload){const screen=raw.screens.find(s=>s.id===payload.screen);if(!screen)throw Error('Choose an existing screen.');if(!Array.isArray(payload.controls)||!payload.controls.length||payload.controls.length>200)throw Error('Select 1–200 elements.');const controls=payload.controls.map(id=>allLayerControls(screen).find(c=>c.id===id));if(controls.some(c=>!c))throw Error('Selection contains an unknown element.');if(controls.some(c=>layerState(screen,c).locked))throw Error('Unlock selected elements or their parent groups before editing.');return controls;}
function styleAppearance(style){return {fill:style.fill,ink:style.ink,fontSize:style.fontSize,radius:style.radius,padding:style.spacing,hoverFill:style.hover};}

export function authoringCommand(raw,type,payload){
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
