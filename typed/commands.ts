import { inputCommand } from '../src/input-domain.js';
import type { ProjectState, ProjectCommand, EditorMetadata, WorkingProject } from './contracts.js';
import { validateAssetBindings } from '../src/assets.js';
import { editShowcase } from '../src/showcase.js';
import { editGrid } from '../src/grid.js';
import { validateSelection } from '../src/context.js';
import { allLayerControls } from '../src/hierarchy.js';
import { editGroup } from '../src/hierarchy.js';
import { parseSpec } from '../src/spec.js';
import { appendBrick } from '../src/registry.js';
import { arrangeFrames } from '../src/layout.js';

// Pure domain boundary: no DOM, filesystem, network, native writes or executable payloads.
export function executeProjectCommand(current:ProjectState, command:ProjectCommand) {
  if (!Number.isSafeInteger(current.revision) || current.revision < 0 || current.revision >= Number.MAX_SAFE_INTEGER) throw new Error('Invalid current revision.');
  if (!command || command.expectedRevision !== current.revision) throw new Error('Stale revision. Read the current project and retry the intended change.');
  if (!['human', 'assistant', 'import'].includes(command.origin)) throw new Error('Command origin must be human, assistant or import.');
  if (typeof command.summary !== 'string' || !command.summary.trim() || command.summary.length > 200) throw new Error('Provide a concise change summary (1–200 characters).');
  const copy = <T>(value:T):T => JSON.parse(JSON.stringify(value));
  let working = copy(current.working), editor = copy(current.editor);
  const payload = (command.payload ?? {}) as Record<string,any>; // Runtime validators retain authority while legacy payload adapters migrate.
  let result: any = null;
  if(command.type.startsWith('input.')){result=inputCommand(working,command.type,payload,command.origin);if(['input.resolve','input.conflicts','input.query','input.export'].includes(command.type))return {...current,result,readOnly:true};}
  else
if(command.type==='assets.bind'){editor.assets=validateAssetBindings(payload.bindings);
  } else if(command.type==='scene.edit'){editShowcase(working,payload);
  } else if(command.type==='grid.edit'){editGrid(working,payload);
  } else if(command.type==='selection.set'){editor.selection=validateSelection(working,payload);
  } else if(command.type==='group.edit'){editGroup(working,payload);
  } else if (command.type === 'elements.append') {
    const screen=working.screens.find(item=>item.id===payload.screen);
    if(!screen||!Array.isArray(payload.controls)||!payload.controls.length||payload.controls.length>20)throw new Error('Choose a screen and propose 1–20 controls.');
    for(const control of payload.controls){if(control.type==='tabs')throw new Error('Builder currently accepts leaf components only.');screen.controls.push(copy(control));if(['button','card','toggle','slider'].includes(control.type))screen.initialFocus??=control.id;}
    screen.evidence={status:'proposed',method:'source-review',note:'Accepted agent-proposed editable elements; native behavior unverified.'};
  } else if (command.type === 'project.replace') {
    // Used by existing property forms. Baseline is deliberately outside this boundary.
    working = copy(payload.working);
  } else if (command.type === 'screen.patch') {
    const screen = working.screens.find(item => item.id === payload.screen);
    if (!screen) throw new Error('Unknown screen: ' + payload.screen);
    for (const [key, value] of Object.entries(payload.fields ?? {})) {
      if (!['title', 'description', 'lane'].includes(key)) throw new Error('Unsupported screen field: ' + key);
      screen[key] = value;
    }
    screen.evidence = { status: 'proposed', method: 'source-review', note: 'Authored screen properties; native implementation unverified.' };
  } else if (command.type === 'component.add') {
    result = appendBrick(working, payload.screen, payload.component, payload.label, payload.tab, payload.preset);
    if (payload.box) allLayerControls(working.screens.find(item => item.id === payload.screen)).find(item => item.id === result).box = copy(payload.box);
  } else if (command.type === 'frames.arrange') {
    editor.positions = arrangeFrames(working);
  } else if (command.type === 'frames.move') {
    for (const [id, point] of Object.entries(payload.positions ?? {}) as [string,{x:number;y:number}][]) {
      if (!working.screens.some(screen => screen.id === id) || !point || ![point.x, point.y].every(value => Number.isFinite(value) && Math.abs(value) <= 100000)) throw new Error('Invalid frame position: ' + id);
      editor.positions[id] = { x: point.x, y: point.y };
    }
  } else if (command.type === 'frame.move') {
    if (!working.screens.some(item => item.id === payload.screen)) throw new Error('Unknown frame: ' + payload.screen);
    if (![payload.x, payload.y].every(value => Number.isFinite(value) && Math.abs(value) <= 100000)) throw new Error('Frame coordinates must be finite and within ±100000.');
    editor.positions[payload.screen] = { x: payload.x, y: payload.y };
  } else throw new Error('Unsupported command: ' + command.type);
  if(command.origin!=='human'){
    const previous=(current.working.inputs?.decisions??[]).filter((d:any)=>d.origin==='human');
    const next=(working.inputs?.decisions??[]).filter((d:any)=>d.origin==='human');
    if(command.type!=='input.import'&&JSON.stringify(previous)!==JSON.stringify(next))throw Error('Only human commands may create or change human decisions.');
  }
  parseSpec(JSON.stringify(working));
  if(editor.selection){const screen=working.screens.find(s=>s.id===editor.selection!.screen);if(!screen)delete editor.selection;else editor.selection=validateSelection(working,{screen:screen.id,controls:editor.selection.controls.filter((id:string)=>allLayerControls(screen).some(c=>c.id===id))});}
  const defaults = working.screens.some(screen => !Object.hasOwn(editor.positions, screen.id)) ? arrangeFrames(working) : {};
  for (const screen of working.screens) if (!Object.hasOwn(editor.positions, screen.id)) {
    const point = { ...defaults[screen.id] };
    while (Object.values(editor.positions).some(other => Math.abs(other.x - point.x) < 520 && Math.abs(other.y - point.y) < 330)) point.y += 360;
    editor.positions[screen.id] = point;
  }
  for (const id of Object.keys(editor.positions)) if (!working.screens.some(screen => screen.id === id)) delete editor.positions[id];
  return {
    working, editor, revision: current.revision + 1, result,
    change: { revision: current.revision + 1, origin: command.origin, type: command.type, summary: command.summary }
  };
}
