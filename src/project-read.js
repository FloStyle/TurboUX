import { parseSpec } from './spec.js';
import { exportScene, importScene, exportSvgScene, sceneInput } from './interchange.js';
import { exportHandoff } from './handoff.js';
import { createState, active, reduce, previewPath } from './model.js';
import { resolveScreenKey, screenInputs } from './input-domain.js';
export function readProjectCommand(current,type,payload){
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
