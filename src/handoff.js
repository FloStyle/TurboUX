import { componentRegistry } from './registry.js';
import { paletteEvidence } from './package-data.js';

export function exportHandoff(snapshot){
 const raw=snapshot.working;
 const parameterNames={radius:'OuterCornersizes',textureScale:'TextureScale',colorTile:'IsColourTile',selected:'IsSelected',strokeRelative:'StrokeWidth',strokePixels:'StrokeWidthPixels',safety:'StrokeCornerSafety',background:'HasBackground',hoverBrightness:'HoverBrightness',backgroundFitWidth:'BackgroundFitWidth',fitWidth:'TextureFitWidth',color:'CustomColour',stroke:'StrokeColor',pixelLocked:'bStrokePixelLocked'};
 function widget(control,parent){
  const preset=componentRegistry.find(item=>item.id===control.preset),glass=control.material&&paletteEvidence?.glass;
  return {id:control.id,parent:control.parent??parent??null,role:control.type,label:control.label,geometry:control.box??null,placement:control.box?'authored-artboard-units':'unplaced',style:control.appearance??null,preset:control.preset??null,
   native:{reference:glass?.class??preset?.native??null,confidence:glass||preset?.native?'supplied-reference; native readback unverified':'unresolved',hierarchy:glass?.hierarchy??null,slot:null},
   material:control.material?{recipe:control.material.recipe,authored:control.material,parameters:Object.fromEntries(Object.entries(parameterNames).filter(([key,name])=>control.material[key]!==undefined&&glass?.params[name]).map(([key,name])=>[name,{value:control.material[key],type:glass.params[name].type,colorSpace:['color','stroke'].includes(key)?'linear RGB':null}])),confirmed:glass?.confirmed??[],leads:glass?.lead??[],unmapped:['Preview opacity has no confirmed scalar parameter binding.','Local illustration paths require native texture asset resolution.']}:null,
   behavior:{action:control.action??null,setting:control.setting??null,disabled:control.disabled??false,enabledWhen:control.enabledWhen??null,options:control.options??null},
   animation:control.motion??[],unresolved:['Native parent slot and layout policy require explicit implementation.','Focus/action assets require CommonUI/Enhanced Input binding confirmation.'],
   pages:control.type==='tabs'?control.tabs.map(tab=>({id:tab.id,label:tab.label,icon:tab.icon??null,initial:tab.id===control.initial,children:tab.controls.map(child=>widget(child,tab.id))})):[]};
 }
 return {format:'turboui-umg-handoff',version:1,projectId:raw.id,revision:snapshot.revision,status:'proposal; no automatic Unreal writes',units:'artboard design pixels',viewport:raw.viewport??{width:1920,height:1080,safeArea:.06},gridPresets:raw.grids??[],screens:raw.screens.map(screen=>({id:screen.id,title:screen.title,kind:screen.kind,grid:screen.grid??null,evidence:screen.evidence,groups:screen.groups??[],widgets:screen.controls.map(control=>widget(control,null)),focus:{initial:screen.initialFocus??null,navigation:screen.navigation??null},input:{bindings:screen.bindings??{},back:screen.back??null,pause:screen.pause??null},reference:screen.reference?{image:screen.reference.image,immutable:true}:null})),actions:raw.actions,settings:raw.settings,limitations:['Logical hierarchy is preserved; it is not a verified native widget tree.','Material timing, shader order and native asset availability remain unverified.','Reference pixels and proposed controls are separate sources.']};
}
