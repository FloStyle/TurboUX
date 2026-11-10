import { parseSpec } from './spec.js';
export function validatePreset(input){
 if(!input||Object.keys(input).some(k=>!['id','name','type','size','appearance','material','motion','options','license','provenance'].includes(k)))throw new Error('Unsupported preset fields.');
 const value=JSON.parse(JSON.stringify(input));
 if(typeof value.name!=='string'||!value.name.trim()||value.name.length>80)throw new Error('Preset name requires 1–80 characters.');
 value.id??='user-'+value.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60);
 if(!/^[a-z][a-z0-9._-]{0,79}$/.test(value.id)||value.id.includes('..'))throw new Error('Invalid stable preset ID.');
 if(['glass-card','button','card','toggle','tabs','icon-tabs','dropdown','dialog','slider','text','image','container','list','prompt','scene'].includes(value.id)||value.id.startsWith('sample-'))throw new Error('Preset ID is reserved for a bundled component.');
 if(!['button','card','toggle','slider','dropdown','text','image','container','list','prompt','scene'].includes(value.type))throw new Error('Reusable presets currently support leaf elements.');
 value.size??=[360,64];if(!Array.isArray(value.size)||value.size.length!==2||value.size.some(n=>!Number.isFinite(n)||n<8||n>3840))throw new Error('Invalid preset size.');
 for(const key of ['license','provenance']){value[key]??=key==='license'?'Private authored content; no redistribution license granted.':'Authored in TurboUI.';if(typeof value[key]!=='string'||value[key].length>2000)throw new Error('Invalid preset '+key);}
 const control={id:'preset.control',type:value.type,label:value.name,box:{x:0,y:0,width:value.size[0],height:value.size[1]}},settings=[];
 for(const key of ['appearance','material','motion','options'])if(value[key]!==undefined)control[key]=value[key];
 if(['button','card'].includes(value.type))control.disabled=true;
 if(['toggle','slider','dropdown'].includes(value.type)){control.setting='preset.setting';if(value.type==='dropdown')control.options??=['Option 1','Option 2'];settings.push(value.type==='toggle'?{id:control.setting,type:'boolean',initial:false}:{id:control.setting,type:'integer',initial:0,min:0,max:value.type==='dropdown'?control.options.length-1:100,step:1});}
 const passive=['text','image','container','list','prompt','scene'].includes(value.type);
 parseSpec(JSON.stringify({version:1,id:'preset.validation',title:'Preset validation',start:'main',settings,actions:[],screens:[{id:'main',kind:'screen',title:'Preset',description:'Validation',controls:[control],...(!passive?{initialFocus:control.id}:{}),evidence:{status:'proposed',method:'synthetic',note:'Preset validation only.'}}]}));
 return value;
}
