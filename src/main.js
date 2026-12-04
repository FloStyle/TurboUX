import { mountWorkspaces } from './workspaces.js';
import { mountSessionBridge } from './session-bridge.js';
import { screenInputs, resolveScreenKey } from './input-domain.js';
import { registerProjectPresets } from './registry.js';
import { hydrateSharedAssets, ensureSnapshotAssets } from './shared-assets.js';
import { decorateShell } from './shell-icons.js';
import { mountAssetLibrary } from './asset-library.js';
import { mountShell } from './shell.js';
import { retainExit } from './motion.js';
import { connectService } from './service-ui.js';
import { parseSpec } from './spec.js';
import { createEditor, readProject, MAX_PROJECT_BYTES } from './editor.js';
import { renderDevice } from './devices.js';
import { createFlow } from './flow.js';
import { active, createState, enabled, nextScreens, previewBack, previewPath, reduce, visibleControls } from './model.js';
import { buildSurface, syncSurface, focusSurface, node, promptButton } from './view.js';
import { connectInput, intentGlyphs } from './input.js';
import { createGuide } from './guide.js';
import { packageText, setLocalAssets, startupFlow } from './package-data.js';

const $ = id => document.getElementById(id);
const canvas = $('canvas');
const stage = $('stage');
const modal = $('modal');
const trail = $('trail');
const scenario = $('scenario');
const device = $('device-select');
const importFile = $('spec-file');
const workbench = $('workbench');
const guide = $('guide');
const guideReader = createGuide(guide);
document.addEventListener('turboux-documentation',()=>guideReader.show());

$('open-project-example').hidden = !startupFlow;
const workspaceScroll = new Map();
let activeWorkspace = 'flow';
let drawer;
const drawerTools = $('drawer-tools');
const drawerButtons = [...drawerTools.querySelectorAll('button[data-drawer]')];
const drawerWidth = window.matchMedia('(max-width: 68rem)');

function setDrawer(id, focus = false) {
  const previous = drawer;
  drawer = id;
  workbench.dataset.drawer = id ?? '';
  for (const button of drawerButtons) button.setAttribute('aria-expanded', String(button.dataset.drawer === id));
  if (id) {
    const details = $(id + '-pane').querySelector('details');
    details.open = true;
    if (focus) details.querySelector('summary').focus({ preventScroll: true });
  } else if (focus) {
    drawerButtons.find(button => button.dataset.drawer === previous)?.focus({ preventScroll: true });
  }
}

drawerTools.addEventListener('click', event => {
  const button = event.target.closest('button[data-drawer]');
  if (button) setDrawer(drawer === button.dataset.drawer ? undefined : button.dataset.drawer, true);
});
drawerWidth.addEventListener('change', () => setDrawer(undefined));
document.addEventListener('pointerdown', event => {
  if (drawer && !drawerTools.contains(event.target) && !$(drawer + '-pane').contains(event.target)) setDrawer(undefined);
}, { capture: true });
document.addEventListener('keydown', event => {
  if (drawer && event.key === 'Escape' &&
    (drawerTools.contains(event.target) || $(drawer + '-pane').contains(event.target))) {
    event.preventDefault();
    setDrawer(undefined, true);
  }
});

$('workspaces').addEventListener('click', event => {
  const selected = event.target.closest('button[data-workspace]');
  if (!selected) return;
  const destination = selected.dataset.workspace;
  if(noProject&&destination==='flow'){empty.hidden=false;return;}
  if (destination === activeWorkspace) return;
  workspaceScroll.set(activeWorkspace, window.scrollY);
  activeWorkspace = destination;
  const reading = destination === 'guide';
  setDrawer(undefined);
  guide.hidden = !reading;
  workbench.hidden = true;
  $('flow-workspace').hidden = destination !== 'flow';
  $('quick-tools').hidden = reading;
  for (const button of $('workspaces').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button === selected));
  }
  if (reading) guideReader.show();
  if (destination === 'flow') flowEditor.show();
  window.scrollTo(0, workspaceScroll.get(destination) ?? 0);
});

let spec;
let state;
let privateActive = false;
let projectInputProfile = null;
let request = 0;
let lastDevice = 'keyboard';
let longText = false;
let seen = new Set();
let history = [];
let selectedLocalFiles;
let attachingImages = false;
let applyingEdits = false;
const sessions = new Map();
let currentSession,noProject=false;
let sessionSerial = 0;
const sessionPrefix='session-'+Date.now()+'-';
const recoveryKey='turboui.tabs.v1:'+location.pathname;
let pendingRecovery=null,recoveryTimer=null,recoveryError='';
try{const text=localStorage.getItem(recoveryKey);if(text&&text.length<=4000000){const value=JSON.parse(text);if(value.version===1&&Array.isArray(value.tabs)&&value.tabs.length<=12)pendingRecovery=value;}}catch{}
function persistRecovery(){
  clearTimeout(recoveryTimer);
  try{const tabs=new Map((pendingRecovery?.tabs??[]).map(item=>[item.id,item]));for(const [id,item] of sessions)tabs.set(id,{id,project:item.project,camera:item.camera,representation:item.representation,private:item.private,needsAssets:Boolean(item.files?.size)});const value={version:1,active:pendingRecovery?.active??currentSession,tabs:[...tabs.values()]};const text=JSON.stringify(value);if(value.tabs.length>12)throw new Error('More than 12 open tabs; export projects for recovery.');if(text.length>4000000)throw new Error('Draft recovery exceeds 4 MB; export projects to keep a copy.');localStorage.setItem(recoveryKey,text);recoveryError='';return true;}
  catch(error){recoveryError='Local tab recovery unavailable: '+error.message;const output=$('authoring-status');if(output)output.textContent=recoveryError;return false;}
}
function scheduleRecovery(){clearTimeout(recoveryTimer);recoveryTimer=setTimeout(()=>{rememberProject();persistRecovery();},600);}

function showInspector(show) {
  workbench.dataset.inspection = String(show);
  $('inspect-toggle').setAttribute('aria-pressed', String(show));
}
$('inspect-toggle').addEventListener('click', () => showInspector(workbench.dataset.inspection !== 'true'));
const editor = createEditor({
  inspect: showInspector,
  attach: () => { attachingImages = true; privateFolder.click(); },
  apply: (raw, selected) => {
    applyingEdits = true;
    try {
      spec = parseSpec(JSON.stringify(raw));
      restart(false);
      const screen = spec.screens.get(selected);
      if (screen?.previewPath) transition(previewPath(spec, state, screen.previewPath), false);
    } finally { applyingEdits = false; }
  }
});

function selectScreen(id, edit = false) {
  if (!spec?.screens.has(id) || !editor.select(id)) return;

  const screen = spec.screens.get(id);
  const path = screen.previewPath ?? (id === spec.start ? [id] : [spec.start, id]);
  transition(previewPath(spec, state, path), false);
  if (edit) editor.open(id);
  else if (editor.isEditing()) $('edit-toggle').click();
}
const shell = mountShell();
// The live host is TypeScript (typed/live/host, in the React bundle). This file only gives it the
// LegacyBridge: the service key (read by connectService after the canvas exists), the canvas and the editor.
let resolveService; const serviceForLive = new Promise(resolve => { resolveService = resolve; });
const liveHost = globalThis.TurboUIAssets.liveHost.create({
  service: serviceForLive,
  screens: () => editor.snapshot()?.working.screens ?? [],
  layout: () => flowEditor.liveLayout(),
  follow: (id, pan) => flowEditor.liveFollow(id, pan),
  reveal: id => flowEditor.reveal(id),
  redraw: () => flowEditor.show(),
  openDocument: async (project, revision) => {
    await load(() => JSON.stringify(project));
    const service = await serviceReady;
    if (editor.snapshot()?.working.id === project.working.id) service?.adopt?.(project.working.id, revision);
  },
  toast: text => { $('canvas-feedback').textContent = text; },
  elements: () => ({ workspace: $('flow-workspace'), canvas: $('flow-canvas') }),
});
const flowEditor = createFlow({ editor, preview: id => selectScreen(id), editScreen: id => selectScreen(id, true), liveCanvas: liveHost.canvas });
shell.compactCommands();
decorateShell();
document.addEventListener('turboui-assets-ready',()=>{flowEditor.show();if(state)render(false);});
const openAssets=mountAssetLibrary(editor,()=>flowEditor.selectionContext());document.addEventListener('turboui-assets',openAssets);
const serviceReady=connectService(editor, async (data,options={}) => load(() => JSON.stringify({format:'turboui-project',version:1,baseline:data.baseline,working:data.working,editor:data.editor,revision:data.revision}), undefined, true,false,null,options.guard),()=>flowEditor.captureCamera().selected,()=>flowEditor.selectionContext(),()=>[...sessions.values()].map(entry=>entry.project.working.id));
serviceReady.then(resolveService,()=>resolveService(null));liveHost.onProjects(()=>renderProjects());
function rememberProject() {
  if (!currentSession) return;
  sessions.set(currentSession, { project: editor.snapshot(), files: selectedLocalFiles, private: privateActive, camera: flowEditor.captureCamera(), representation: canvas.dataset.mode });
}
function renderProjects() {
  const picker = $('project-selector');
  const entries = [...sessions].map(([id, item]) => {
    const option = node('option', '', item.project.working.title); option.value = id; return option;
  });
  const actions = [...(startupFlow?[["project-example",startupFlow.title]]:[]), ['demo', 'Signal Range example'], ['new', 'New project…'], ['import', 'Import project…'], ['folder', 'Open capture folder…'], ['remove', 'Remove current project']].map(([id, label]) => { const option = node('option', '', label); option.value = id; return option; });
  const group = node('optgroup'); group.label = 'Open projects (this session)'; group.append(...entries);
  const library = node('optgroup'); library.label = 'Examples and project actions'; library.append(...actions);
  const live = node('optgroup'); live.label = 'Live projects (local service)'; live.append(...liveHost.projects().map(item => { const option = node('option', '', item.title + ' \u00b7 ' + item.screens + ' screens'); option.value = 'live:' + item.id; return option; }));
  picker.replaceChildren(group, ...(live.children.length ? [live] : []), library); picker.value = currentSession ?? (startupFlow ? 'project-example' : 'demo');
  shell.renderTabs([...sessions].map(([id,item])=>({id,title:item.project.working.title,dirty:Boolean(item.project.sessionDirty)})),currentSession,{select:id=>{if(id!==currentSession){picker.value=id;picker.dispatchEvent(new Event('change'));}},close:closeProject,create:()=>{picker.value='new';picker.dispatchEvent(new Event('change'));}});

}
const empty=node('section','empty-workspace');empty.hidden=true;empty.innerHTML='<h2>Open a project to begin</h2><p>Create a menu or import an existing workflow.</p><button data-new>New project</button><button data-import>Import project</button>';shell.tabs.after(empty);for(const action of ['new','import'])empty.querySelector('[data-'+action+']').onclick=()=>{const picker=$('project-selector');picker.value=action;picker.dispatchEvent(new Event('change'));};
async function closeProject(id,explicitDecision){rememberProject();const entry=sessions.get(id);if(!entry)return;let choice='discard';if(entry.project.sessionDirty&&explicitDecision){choice=explicitDecision;}else if(entry.project.sessionDirty){choice=await new Promise(resolve=>{const dialog=node('dialog','close-project-dialog');dialog.innerHTML='<h2>Save changes before closing?</h2><p></p><output></output><footer></footer>';dialog.querySelector('p').textContent=entry.project.working.title;for(const [label,value]of [['Save','save'],['Discard','discard'],['Cancel','cancel']]){const button=node('button','',label);button.type='button';button.onclick=()=>{resolve(value);dialog.close();};dialog.querySelector('footer').append(button);}dialog.addEventListener('cancel',()=>resolve('cancel'));dialog.addEventListener('close',()=>dialog.remove());document.body.append(dialog);dialog.showModal();});}if(choice==='cancel')return;if(choice==='save'){try{if(id===currentSession&&editor.hasUnapplied())throw new Error('Apply the property form before saving and closing.');const service=await serviceReady;if(!service)throw new Error('Local Save requires the app service. Export your project first, or Cancel.');const prepared=await ensureSnapshotAssets(entry.project,entry.files);await service.saveSnapshot(prepared);if(sessions.get(id)?.project.revision!==entry.project.revision||(id===currentSession&&editor.hasUnapplied()))throw new Error("New edits arrived while saving. The saved snapshot is retained and this tab stays open with your latest draft.");}catch(error){$('authoring-status').textContent=error.message;alert(error.message);return;}}
 if(id===currentSession){editor.discardSession();currentSession=undefined;}sessions.delete(id);if(pendingRecovery)pendingRecovery.tabs=pendingRecovery.tabs.filter(t=>t.id!==id);if(!currentSession){const next=sessions.values().next().value;if(next)await load(()=>JSON.stringify({format:'turboui-project',version:1,...next.project}),next.files,false,next.private,next);else{noProject=true;document.body.dataset.empty='true';$('flow-workspace').hidden=true;$('guide').hidden=true;empty.hidden=false;}}renderProjects();persistRecovery();}

document.addEventListener('turboui-project', () => { registerProjectPresets(editor.snapshot().working.authoring?.presets??[]);rememberProject(); renderProjects(); scheduleRecovery(); });
document.addEventListener('pointerup',scheduleRecovery);document.addEventListener('wheel',scheduleRecovery,{passive:true});
window.addEventListener('beforeunload', event => {
  rememberProject();persistRecovery();
  if ([...sessions.values()].some(item => item.project.sessionDirty)) { event.preventDefault(); event.returnValue = ''; }
});
$('export-project').addEventListener('click', () => $('download-project').click());
$('project-selector').addEventListener('change', async event => {
  const choice = event.target.value;
  if (choice === 'new') { $('new-project-panel').hidden = false; $('new-project-name').focus(); renderProjects(); return; }
  if (choice === 'import') { importFile.click(); renderProjects(); return; }
  if (choice === 'folder') { attachingImages = false; privateFolder.click(); renderProjects(); return; }
  if(choice==='remove'){await closeProject(currentSession);return;}
  if (choice.startsWith('live:')) {
    const id = choice.slice(5), open = [...sessions.values()].find(item => item.project.working.screens.some(screen => screen.live?.project === id));
    try { if (open) await load(() => JSON.stringify({ format: 'turboui-project', version: 1, ...open.project }), open.files, false, open.private, open); else await liveHost.open(id); }
    catch (error) { $('authoring-status').textContent = 'Live project not opened. ' + error.message; }
    renderProjects(); return;
  }

  let entry = sessions.get(choice);
  if (!entry && ['project-example', 'demo'].includes(choice)) {
    const id = choice === 'project-example' ? startupFlow?.id : JSON.parse(packageText('examples/pause-settings.json')).id;
    entry = [...sessions.values()].find(item => item.project.working.id === id);
  }
  if (entry) { await load(() => JSON.stringify({ format: 'turboui-project', version: 1, ...entry.project }), entry.files, false, entry.private, entry); return; }
  if (choice === 'demo') await openExample();
  else if (choice === 'project-example') {
    if (startupFlow) await load(() => JSON.stringify(startupFlow), undefined, false, true);

  }
  renderProjects();
});
$('cancel-project').addEventListener('click', () => { $('new-project-panel').hidden = true; });
$('create-project').addEventListener('click', async () => {
  const title = $('new-project-name').value.trim(), name = $('new-screen-name').value.trim();
  if (!title || !name) { $('authoring-status').dataset.error = 'true'; $('authoring-status').textContent = 'Enter a project name and first screen name.'; return; }
  const raw = { viewport: { width: 1920, height: 1080, safeArea: 0.06 }, version: 1, id: 'project-' + Date.now(), title, start: 'main-menu', settings: [], actions: [], screens: [{ id: 'main-menu', kind: 'screen', title: name, description: 'Add elements to this artboard, then connect their actions on the macro canvas.', controls: [], layout: { type: 'list' }, previewPath: ['main-menu'], evidence: { status: 'proposed', method: 'synthetic', note: 'New user-authored project; no observed game behavior.' } }] };
  await load(() => JSON.stringify(raw));
  if (editor.snapshot()?.working.id === raw.id) { editor.markNew(); $('new-project-panel').hidden = true; flowEditor.select(raw.start, true); }
});

function format(text) {
  if (!longText) return text;
  const extension = ' extended preview text for spacing and wrapping';
  return text + extension.repeat(Math.ceil(text.length / extension.length)).slice(0, Math.ceil(text.length * 0.4));
}

function currentSurface() {
  return (modal.hidden ? stage : modal).querySelector('.surface');
}

function onCurrentSurface(target) {
  return target instanceof HTMLElement && Boolean(currentSurface()?.contains(target));
}

function promptDevice() {
  return device.value === 'auto' ? lastDevice : device.value;
}

function activePrompts(screen, frame) {
  const focus = visibleControls(screen, frame).find(control => control.id === frame.focus);
  const back = spec.actions.get(screen.back);
  const pause = spec.actions.get(screen.pause);
  const names = {
    activate: focus?.label ?? 'Accept',
    back: back?.label ?? 'Back',
    pause: pause?.label ?? 'Pause',
    up: 'Focus up', down: 'Focus down',
    left: focus?.type === 'slider' ? 'Decrease value' : focus?.type === 'tab' ? 'Previous tab' : 'Focus left',
    right: focus?.type === 'slider' ? 'Increase value' : focus?.type === 'tab' ? 'Next tab' : 'Focus right',
    'previous-tab': 'Previous tab', 'next-tab': 'Next tab'
  };
  const glyphIndex = promptDevice() === 'gamepad' ? 1 : 0;
  return Object.entries(intentGlyphs).filter(([type]) => reduce(spec, state, { type }) !== state)
    .map(([type, glyphs]) => {
      const binding = screen.bindings?.[type];
      return {
        type,
        glyph: glyphIndex === 0 && projectInputProfile ? (projectInputProfile.glyphs?.[type] ?? glyphs[0]) : glyphs[glyphIndex],
        label: spec.actions.get(binding)?.label ?? names[type],
        detail: binding ?? (type === 'activate' ? focus?.action : screen[type])
      };
    });
}

function draw(host, frame, prompts) {
  const screen = spec.screens.get(frame.screen);
  const key = JSON.stringify([frame.screen, frame.tab, frame.scenario, frame.context, longText]);
  let surface = host.firstElementChild;
  if (surface?.dataset.renderKey !== key) {
    const outgoing = surface;
    surface = buildSurface(screen, frame, spec, format, updateEvidence);
    surface.dataset.renderKey = key;
    host.replaceChildren(surface);
    if (flowEditor.isPlaying()) retainExit(outgoing,host);
  }
  const primary = prompts.filter(prompt => ['activate', 'back', 'pause', 'secondary', 'tertiary', 'view'].includes(prompt.type));
  syncSurface(surface, screen, frame, state, primary.map(prompt => ({ ...prompt, label: format(prompt.label) })), format);
}

function render(moveFocus) {
  const hadFocus = currentSurface()?.contains(document.activeElement);
  const frame = active(state);
  const screen = spec.screens.get(frame.screen);
  if (!applyingEdits) editor.select(frame.screen);
  const isModal = screen.kind === 'modal';
  const prompts = activePrompts(screen, frame);
  const base = state.stack.findLast(item => spec.screens.get(item.screen).kind !== 'modal');

  stage.inert = isModal;
  modal.hidden = !isModal;
  draw(stage, base, isModal ? [] : prompts);
  if (isModal) draw(modal, frame, prompts);
  else if (modal.firstElementChild) modal.replaceChildren();

  renderShell(screen, frame, prompts);
  flowEditor.runtimeScreen(frame.screen);
  const surface = currentSurface();
  if (!$('flow-workspace').hidden && flowEditor.isPlaying() &&
    (moveFocus || (hadFocus && (!surface.contains(document.activeElement) || document.activeElement.disabled)))) {
    focusSurface(surface, frame);
  }
}

function screenMap(frame) {
  const lanes = new Map();
  const next = nextScreens(spec, state);
  const map = $('screen-map');
  const key = JSON.stringify([frame.screen, [...next], [...seen]]);
  if (map.dataset.renderKey === key) return;
  map.dataset.renderKey = key;
  for (const screen of spec.screens.values()) {
    const group = screen.lane ?? 'Screens';
    if (!lanes.has(group)) {
      const lane = node('section', 'lane');
      lane.append(node('h3', '', group));
      lanes.set(group, lane);
    }
    const button = node('button', 'flow-node');
    button.type = 'button';
    button.dataset.screen = screen.id;
    const mark = node('span', 'node-mark');
    mark.setAttribute('aria-hidden', 'true');
    button.append(mark, node('span', '', screen.title));
    if (screen.kind === 'modal') button.append(node('small', '', 'Dialog'));
    if (screen.id === frame.screen) button.setAttribute('aria-current', 'page');
    else if (next.has(screen.id)) button.dataset.status = 'next';
    else if (seen.has(screen.id)) button.dataset.status = 'seen';
    button.disabled = !screen.previewPath && screen.id !== spec.start;
    if (!button.disabled) button.title = 'Preview ' + screen.title;
    lanes.get(group).append(button);
  }
  map.replaceChildren(...lanes.values());
  filterScreens();
}

function filterScreens() {
  const query = $('screen-search').value.toLocaleLowerCase().trim();
  for (const lane of $('screen-map').children) {
    for (const button of lane.querySelectorAll('button')) button.hidden = !button.textContent.toLocaleLowerCase().includes(query);
    lane.hidden = ![...lane.querySelectorAll('button')].some(button => !button.hidden);
  }
}
$('screen-search').addEventListener('input', filterScreens);
function renderTrail() {
  const key = state.stack.map(frame => frame.screen).join(' ');
  if (trail.dataset.renderKey === key) return;
  trail.dataset.renderKey = key;
  const path = [];
  state.stack.forEach((layer, index) => {
    if (index) path.push(node('span', '', '›'));
    const current = index === state.stack.length - 1;
    const item = node(current ? 'span' : 'button', '', spec.screens.get(layer.screen).title);
    if (current) item.setAttribute('aria-current', 'page');
    else {
      item.type = 'button';
      item.dataset.index = index;
      item.title = 'Preview this layer from the current stack';
    }
    path.push(item);
  });
  trail.replaceChildren(...path);
}

function renderShell(screen, frame, prompts) {
  $('project').textContent = spec.title;
  $('screen-count').textContent = spec.screens.size + ' screens';
  if (scenario.dataset.screen !== screen.id) {
    scenario.dataset.screen = screen.id;
    const defaultOption = node('option', '', 'Default');
    defaultOption.value = '';
    scenario.replaceChildren(defaultOption, ...(screen.states ?? []).map(item => {
      const option = node('option', '', item.label);
      option.value = item.id;
      return option;
    }));
    scenario.disabled = !screen.states?.length;
  }
  scenario.value = frame.scenario ?? '';
  $('device-status').textContent = promptDevice() === 'gamepad' ? 'Gamepad' : 'Keyboard / mouse';
  const controls = visibleControls(screen, frame);
  const focused = controls.find(control => control.id === frame.focus);
  const value = focused?.setting ? state.draft.get(focused.setting) : undefined;
  const readout = typeof value === 'boolean' ? (value ? 'On' : 'Off') : value;
  $('focus-id').textContent = (frame.focus ?? 'Canvas surface') +
    (readout === undefined ? '' : ' · ' + readout);

  renderDevice($('device-diagram'), promptDevice(), prompts, intent => send(intent,true,'Simulated diagram input'));
  $('active-inputs').replaceChildren(...(prompts.length ?
    prompts.map(promptButton) : [node('p', 'muted', 'No active intents')]));
  let actionTray=$('unplaced-actions');
  if(!actionTray){actionTray=node('details','unplaced-actions');actionTray.id='unplaced-actions';document.querySelector('.canvas-float-tools').append(actionTray);}
  const unplaced=screen.reference?controls.filter(control=>!control.box):[];
  actionTray.hidden=!flowEditor.isPlaying()||!unplaced.length;
  const expanded=actionTray.open;actionTray.replaceChildren(node('summary','','Unplaced actions · semantic test'));
  const actions=node('div');for(const control of unplaced){const button=node('button','',control.label);button.type='button';button.disabled=!enabled(state,control);button.onclick=()=>send({type:'activate',id:control.id});actions.append(button);}actionTray.append(actions);actionTray.open=expanded;
  $('focus-list').replaceChildren(...(controls.length ? controls.map(control => {
    const button = node('button', 'focus-node', control.label);
    button.type = 'button';
    button.dataset.focus = control.id;
    button.disabled = !enabled(state, control);
    if (button.disabled) button.title = control.detail ?? 'Unavailable';
    if (control.id === frame.focus) button.setAttribute('aria-current', 'true');
    return button;
  }) : [node('p', 'muted', 'No controls in this state')]));
  screenMap(frame);
  renderTrail();
  $('history').replaceChildren(...history.map(line => node('li', '', line)));
  updateEvidence();
}

function updateEvidence() {
  if (!state) return;
  const frame = active(state);
  const screen = spec.screens.get(frame.screen);
  const reference = stage.querySelector('.reference-layer')?.dataset.reference;
  const footerPrompts = stage.querySelector('.game-prompts');
  if (footerPrompts) footerPrompts.inert = canvas.dataset.mode === 'reference' && reference === 'ready';
  const base = state.stack.findLast(item => spec.screens.get(item.screen).kind !== 'modal');
  const image = spec.screens.get(base.screen).reference;
  const mode = canvas.dataset.mode;
  const evidence = screen.evidence;
  $('evidence').textContent = evidence.status + ' / ' + evidence.method + ' · ' + evidence.note +
    (image ? ' Reference: ' + image.evidence.status + ' / ' + image.evidence.method + ' · ' + image.evidence.note : '');

  let label = 'Browser simulation';
  if (mode === 'reference') {
    const variants = {
      ready: image?.evidence.method === 'synthetic' ? 'Synthetic reference' : 'Reference image',
      loading: 'Loading reference · using wireframe',
      dimensions: 'Reference dimensions differ · using wireframe',
      unavailable: 'Reference unavailable · using wireframe'
    };
    label = variants[reference] ?? 'No reference for this state · using wireframe';
    if (screen.kind === 'modal') label += ' · Simulated dialog';
  }
  $('reference-status').textContent = label;
}

function remember(line) {
  history = [line, ...history].slice(0, 8);
}

function transition(next, moveFocus, note) {
  if (next === state) return;
  const before = active(state);
  const after = active(next);
  state = next;
  for (const frame of state.stack) seen.add(frame.screen);
  if (note) remember(note);
  else if (before.screen !== after.screen || before.context !== after.context) {
    remember(state.stack.map(frame => spec.screens.get(frame.screen).title).join(' › '));
  } else if (before.tab !== after.tab) {
    const tab = visibleControls(spec.screens.get(after.screen), after).find(control => control.id === after.tab);
    if (tab) remember('Tab · ' + tab.label);
  }
  render(moveFocus);
}

function send(intent, moveFocus = true, note) {
  if (!state || editor.isEditing() || !flowEditor.isPlaying()) return;
  const reportInput=()=>document.dispatchEvent(new CustomEvent('turboui-input',{detail:{type:intent.type,source:note??lastDevice}}));
  const next = reduce(spec, state, intent);
  if (next === state) {
    reportInput();
    if (moveFocus && (intent.type === 'activate' || intent.type === 'focus')) {
      focusSurface(currentSurface(), active(state));
    }
    return;
  }
  transition(next, moveFocus, note);
  reportInput();
}

for (const host of [stage, modal]) {
  host.addEventListener('pointerdown', event => {
    // Pointer focus would redraw this button before its click arrives. Activation
    // below moves logical and DOM focus together after the action has run.
    if (event.button === 0 && flowEditor.isPlaying() && !editor.isEditing() &&
        onCurrentSurface(event.target) && event.target.closest('button[data-control]')) {
      event.preventDefault();
    }
  });
  host.addEventListener('click', event => {
    if (!onCurrentSurface(event.target)) return;
    const target = event.target.closest('button[data-control], [data-hotspot], button[data-intent]');
    if (!target) return;
    if (editor.isEditing()) { editor.focusControl(target.dataset.control ?? target.dataset.hotspot); return; }
    if (target.dataset.intent) send({ type: target.dataset.intent });
    else send({ type: 'activate', id: target.dataset.control ?? target.dataset.hotspot });
  });
  host.addEventListener('input', event => {
    if (onCurrentSurface(event.target) && event.target.matches('input[type="range"][data-control],select[data-control]')) {
      send({ type: 'value', id: event.target.dataset.control, value: Number(event.target.value) }, false);
    }
  });
  host.addEventListener('focusin', event => {
    if (onCurrentSurface(event.target) && event.target.dataset.control) {
      send({ type: 'focus', id: event.target.dataset.control }, false);
    }
  });
}

function setMode(mode) {
  canvas.dataset.mode = mode;
  document.dispatchEvent(new CustomEvent('turboui-view',{detail:mode}));
  for (const button of $('mode').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === mode));
  }
  updateEvidence();
}

$('mode').addEventListener('click', event => {
  const button = event.target.closest('button[data-view]');
  if (button) setMode(button.dataset.view);
});
$('screen-map').addEventListener('click', event => {
  const id = event.target.closest('button[data-screen]')?.dataset.screen;
  if (!state || !id) return;
  if (!editor.select(id)) return;
  const screen = spec.screens.get(id);
  const path = screen.previewPath ?? (id === spec.start ? [id] : undefined);
  if (path) {
    setDrawer(undefined);
    transition(previewPath(spec, state, path), true, 'Previewed ' + screen.title);
  }
});
trail.addEventListener('click', event => {
  const index = event.target.closest('button[data-index]')?.dataset.index;
  if (index === undefined || !editor.select(state.stack[Number(index)].screen)) return;
  const name = spec.screens.get(state.stack[Number(index)].screen).title;
  transition(previewBack(spec, state, Number(index)), true, 'Inspected ' + name + ' in the stack');
});
$('active-inputs').addEventListener('click', event => {
  const type = event.target.closest('button[data-intent]')?.dataset.intent;
  if (type) send({ type });
});
$('focus-list').addEventListener('click', event => {
  const id = event.target.closest('button[data-focus]')?.dataset.focus;
  if (!id) return;
  const frame = active(state);
  const control = visibleControls(spec.screens.get(frame.screen), frame).find(item => item.id === id);
  send({ type: control?.type === 'tab' ? 'activate' : 'focus', id });
});
$('focus-flow').addEventListener('click', () => {
  if (state) focusSurface(currentSurface(), active(state));
});
scenario.addEventListener('change', () => {
  const label = scenario.selectedOptions[0].textContent;
  send({ type: 'scenario', id: scenario.value || undefined }, true, 'State · ' + label);
});
$('show-controller').onclick=()=>{device.value='gamepad';if(state)render(false);};$('show-keyboard').onclick=()=>{device.value='keyboard';if(state)render(false);};
device.addEventListener('change', () => { if (state) render(false); });
$('text-scale').addEventListener('change', event => canvas.style.setProperty('--text-scale', event.target.value));
$('long-text').addEventListener('change', event => {
  longText = event.target.checked;
  if (state) render(false);
});
$('guides').addEventListener('change', event => { canvas.dataset.guides = event.target.checked ? 'on' : 'off'; });

connectInput({
  send,
  profile: () => projectInputProfile,
  resolveKey: (key,device) => {if(!state)return null;const result=resolveScreenKey(editor.snapshot().working,active(state).screen,key,device);if(result?.handled&&!result.intent)$('authoring-status').textContent='Input '+key+': '+result.status+'; not simulated.';return result;},
  setDevice: input => {
    const type = input === 'Gamepad' ? 'gamepad' : 'keyboard';
    if (lastDevice === type) return;
    lastDevice = type;
    if (state && device.value === 'auto') render(false);
  },
  setPad: connected => {
    const label = connected ? 'Standard gamepad detected' : 'No standard gamepad detected';
    if ($('pad-status').textContent !== label) $('pad-status').textContent = label;
  },
  inPlay: target => !document.querySelector('dialog[open]:not([hidden])') && !$('flow-workspace').hidden && flowEditor.isPlaying() && Boolean(state) && onCurrentSurface(target),
  canPause: () => Boolean(state && spec.screens.get(active(state).screen).pause)
});

function restart(moveFocus = true) {
  if (!spec) return;
  state = createState(spec);
  seen = new Set([spec.start]);
  history = ['Started at ' + spec.screens.get(spec.start).title];
  stage.replaceChildren();
  modal.replaceChildren();
  scenario.dataset.screen = '';
  $('screen-map').dataset.renderKey = '';
  trail.dataset.renderKey = '';
  render(moveFocus);
}

async function load(source, localFiles, preserveAssets = false, bundledPrivate = false, restored = null, guard = null) {
  const stamp=()=>{const snapshot=editor.snapshot();return JSON.stringify([currentSession,snapshot?.working.id,snapshot?.revision,snapshot?.sessionDirty,editor.hasUnapplied()]);},initialStamp=stamp();
  const declined=()=>{const text='Project changed while loading; current edits and tabs were retained. Try opening again.';$('authoring-status').textContent=text;$('status').textContent=text;$('status').dataset.state='error';return false;};
  const ticket = ++request;
  const status = $('status');
  const retry = $('retry-example');
  status.dataset.state = 'loading';
  status.textContent = 'Reading UI specification…';
  retry.hidden = true;
  if (!state) stage.querySelector('.canvas-placeholder').textContent = 'Loading flow…';
  let candidate, project;
  try {
    project = readProject(await source());
    candidate = parseSpec(JSON.stringify(project.working));
  } catch (error) {
    if (ticket === request) {
      status.dataset.state = 'error';
      status.textContent = 'Could not load the specification. ' + error.message;
      $('authoring-status').textContent = status.textContent; $('authoring-status').dataset.error = 'true';
      if (!state) {
        stage.querySelector('.canvas-placeholder').textContent = 'The canvas needs a flow to preview.';
        retry.hidden = false;
      }
    }
    return;
  }
  if (ticket !== request) return false;
  if(stamp()!==initialStamp||(guard&&!guard()))return declined();
  const restoredKey = restored ? [...sessions].find(([, item]) => item === restored)?.[0] : undefined;
  if (state && !editor.prepareSwitch()) { renderProjects(); return false; }
  const preparedStamp=stamp();
  const activateAssets=await hydrateSharedAssets(project,{defer:true}).catch(error=>{$('authoring-status').textContent='Shared assets unavailable: '+error.message;return hydrateSharedAssets({},{defer:true});});
  if(ticket!==request)return false;
  if(stamp()!==preparedStamp||(guard&&!guard())||!activateAssets())return declined();
  rememberProject();
  currentSession = restoredKey;
  currentSession ??= sessionPrefix + (++sessionSerial);
  if (restored) project.sessionDirty = restored.project.sessionDirty;
  const leavingPrivate = privateActive && !localFiles;
  if (!preserveAssets) selectedLocalFiles = localFiles;
  privateActive = Boolean(selectedLocalFiles) || bundledPrivate;
  setLocalAssets(selectedLocalFiles);
  $('private-remove').hidden = !privateActive;
  noProject=false;delete document.body.dataset.empty;empty.hidden=true;if(activeWorkspace==='flow'&&(!document.body.dataset.uxWorkspace||document.body.dataset.uxWorkspace==='Canvas'))$('flow-workspace').hidden=false;
  spec = candidate;
  projectInputProfile = project.working.authoring?.deviceProfile ?? null;
  registerProjectPresets(project.working.authoring?.presets??[]);
  editor.accept(project);
  liveHost.attach(project.working);
  rememberProject(); renderProjects();
  const { width, height, safeArea } = spec.viewport;
  canvas.style.setProperty('--ratio', width / height);
  canvas.style.setProperty('--safe', safeArea * 100 + '%');
  canvas.dataset.palette = spec.theme.palette;
  canvas.dataset.density = spec.theme.density;
  $('viewport-size').textContent = width + ' × ' + height;
  status.dataset.state = 'ready';
  status.textContent = privateActive ? 'Private capture loaded for this session.' : 'Settings stay in this browser session.';
  try {
    restart();
    if(restored?.representation)setMode(restored.representation);else if (privateActive || leavingPrivate) setMode(privateActive && project.working.screens.some(s=>s.reference) ? 'reference' : 'styled');
    if(restored?.camera)flowEditor.restoreCamera(restored.camera);
  } catch (error) {
    status.dataset.state = 'error';
    status.textContent = 'Could not open the flow. ' + error.message;
    stage.inert = false;
    modal.hidden = true;
    stage.replaceChildren(node('p', 'canvas-placeholder', 'Try loading the generic demo again.'));
    retry.hidden = false;
    return false;
  }
  return true;
}

function openExample() {
  return load(() => packageText('examples/pause-settings.json'));
}

$('restart').addEventListener('click', () => { if (spec && editor.select(spec.start)) restart(); });
$('example').addEventListener('click', openExample);
$('retry-example').addEventListener('click', openExample);

const privateFolder = $('private-folder');
function loadGeneric() {
  $('flow-picker').open = false;
  openExample();
}
$('generic-flow').addEventListener('click', loadGeneric);
$('private-remove').addEventListener('click', loadGeneric);
function chooseCurrentGame() {
  attachingImages = false;
  $('flow-picker').open = false;
  if (startupFlow) { load(() => JSON.stringify(startupFlow), undefined, false, true); return; }
  if (!('webkitdirectory' in privateFolder)) {
    $('status').dataset.state = 'error';
    $('status').textContent = 'Open index.html in Chrome or Edge to select the project folder.';
    return;
  }
  privateFolder.click();
}
$('private-load').addEventListener('click', chooseCurrentGame);
$('open-project-example').addEventListener('click', chooseCurrentGame);
$('open-project').addEventListener('click', () => importFile.click());
privateFolder.addEventListener('change', () => {
  const files = new Map();
  let source;
  for (const file of privateFolder.files) {
    const relative = file.webkitRelativePath.split('/').slice(1).join('/');
    if(relative==='working-project.json')source=file;
    else if(relative==='flow.json'&&!source)source=file;
    else if (relative.startsWith('assets/')) files.set(relative, file);
  }
  privateFolder.value = '';
  if (attachingImages) {
    attachingImages = false;
    if (!files.size) { $('status').textContent = 'No assets found. Select the original project folder.'; return; }
    selectedLocalFiles = files; privateActive = true; setLocalAssets(files);
    $('private-remove').hidden = false;
    stage.replaceChildren(); modal.replaceChildren(); render(false);
    $('status').textContent = 'Local image folder reconnected. Working-copy edits preserved.';
    return;
  }
  load(() => {
    if (!source || !files.size) throw new Error('Select the project folder that contains working-project.json (or flow.json) and assets.');
    if (source.size > MAX_PROJECT_BYTES) throw new Error('The capture spec exceeds the 4 MiB limit.');
    return source.text();
  }, files);
});
importFile.addEventListener('change', () => {
  const file = importFile.files[0];
  importFile.value = '';
  if (!file) return;
  load(() => {
    if (file.size > MAX_PROJECT_BYTES) throw new Error('Spec exceeds the 4 MiB limit.');
    return file.text();
  }, undefined, true, Boolean(startupFlow));
});
function recoverySnapshot(){return {count:pendingRecovery?.tabs.length??0,active:typeof pendingRecovery?.active==='string'?pendingRecovery.active.slice(0,200):null,tabs:(pendingRecovery?.tabs??[]).map(item=>({id:typeof item?.id==='string'?item.id.slice(0,200):'',title:typeof item?.project?.working?.title==='string'?item.project.working.title.slice(0,200):'Invalid recovery entry',needsAssets:Boolean(item?.needsAssets)})),error:recoveryError};}
function discardRecovery(){
 if(!pendingRecovery?.tabs.length)throw Error('No pending browser tab recovery.');
 const saved=pendingRecovery;rememberProject();pendingRecovery=null;
 if(!persistRecovery()){pendingRecovery=saved;throw Error(recoveryError);}
 document.querySelector('.tab-recovery')?.remove();
 return {discarded:saved.tabs.length};
}
async function recoverTabs(){
 if(!pendingRecovery?.tabs.length)throw Error('No pending browser tab recovery.');
 if(editor.hasUnapplied())throw Error('Apply or reset the current property form before recovering tabs.');
 const saved=pendingRecovery;
 if(sessions.size+saved.tabs.length>12)throw Error('Recovery would exceed 12 open tabs. Close current tabs explicitly before retrying.');
 const prepared=saved.tabs.map(item=>{
  if(!item||typeof item.id!=='string'||!item.project)throw Error('Invalid recovery entry; the original recovery copy was retained.');
  const project=readProject(JSON.stringify({format:'turboui-project',version:1,...item.project}));project.sessionDirty=Boolean(item.project.sessionDirty);
  const camera=item.camera,validCamera=camera?.view&&[camera.view.x,camera.view.y,camera.view.scale].every(Number.isFinite)&&Math.abs(camera.view.x)<=100000&&Math.abs(camera.view.y)<=100000&&camera.view.scale>=.05&&camera.view.scale<=5&&Array.isArray(camera.selection)&&camera.selection.length<=500;
  return {sourceId:item.id,needsAssets:Boolean(item.needsAssets),entry:{project,private:Boolean(item.private&&startupFlow),camera:validCamera?camera:undefined,representation:['reference','wireframe','styled'].includes(item.representation)?item.representation:'styled'}};
 });
 // Preserve the exact recovery source before adding any tabs or clearing its offer.
 localStorage.setItem(recoveryKey+':previous',JSON.stringify(saved));
 rememberProject();let activeEntry;
 for(const item of prepared){sessions.set(sessionPrefix+(++sessionSerial),item.entry);if(item.sourceId===saved.active)activeEntry=item.entry;}
 pendingRecovery=null;document.querySelector('.tab-recovery')?.remove();renderProjects();
 const target=activeEntry??prepared[0].entry;
 const selected=await load(()=>JSON.stringify({format:'turboui-project',version:1,...target.project}),undefined,false,target.private,target);
 rememberProject();const persisted=persistRecovery(),needsAssets=prepared.some(item=>item.needsAssets);
 $('authoring-status').textContent='Recovered '+prepared.length+' tabs.'+(!selected?' Current edits retained; select a recovered tab when ready.':'')+(needsAssets?' Reattach browser-selected image folders.':'')+(!persisted?' '+recoveryError:'');
 return {restored:prepared.length,selected:Boolean(selected),needsAssets,persisted};
}
function offerRecovery(){
 if(!pendingRecovery?.tabs.length){pendingRecovery=null;return;}
 const restore=node('button','','Recover '+pendingRecovery.tabs.length+' tabs');restore.type='button';restore.title='Restore local models and camera state. Browser-selected image files need reattachment.';
 const dismiss=node('button','','Discard recovery');dismiss.type='button';dismiss.title='Delete the previous local tab recovery copy';const wrap=node('div','tab-recovery');wrap.setAttribute('role','status');wrap.append(node('span','','Tabs of the last session are kept in this browser.'),restore,dismiss);shell.tabs.after(wrap);
 dismiss.onclick=()=>{if(!confirm('Delete the previous local tab recovery copy? Saved service revisions and exported files remain.'))return;try{discardRecovery();}catch(error){$('authoring-status').textContent=error.message;}};
 restore.onclick=async()=>{restore.disabled=true;try{await recoverTabs();}catch(error){$('authoring-status').textContent='Recovery retained. '+error.message;}finally{restore.disabled=false;}};
}
const workspaces=mountWorkspaces(editor,flowEditor);
offerRecovery();
// A link can name a live project: index.html?live=<project id>. Without one, a served application opens the
// first live project of the service (the demo project on a first start). A file has no service.
const requestedLive = new URLSearchParams(location.search).get('live');
const served = location.protocol === 'http:' || location.protocol === 'https:';
const liveFailed = error => { $('authoring-status').textContent = 'Live project not opened. ' + error.message; };
if (startupFlow) { load(() => JSON.stringify(startupFlow), undefined, false, true); if (requestedLive) liveHost.ready.then(api => api && liveHost.open(requestedLive)).catch(liveFailed); }
else if (!served) openExample();
else {
  // The generic example is the fallback only: no live project, or a failed open. A tab that the user restored meanwhile wins.
  const fallback = () => { if (!sessions.size) return openExample(); };
  liveHost.ready.then(async api => {
    if (sessions.size) return;
    const id = requestedLive || liveHost.projects()[0]?.id;
    if (!api || !id) return fallback();
    try { await liveHost.open(id); } catch (error) { liveFailed(error); }
    if (!sessions.size) await fallback();
  }, fallback);
}

serviceReady.then(service=>{if(service)mountSessionBridge({servicePanel:service,recovery:recoverySnapshot,guide:guideReader,api:service.api,withAgent:service.withAgent,editor,flow:flowEditor,workspaces,offline:openAssets,representation:()=>canvas.dataset.mode,
 tabs:()=>[...sessions].map(([id,entry])=>({id,projectId:entry.project.working.id,title:entry.project.working.title,active:id===currentSession,dirty:!!entry.project.sessionDirty})),
 selectTab:async(id,options={})=>{if(editor.hasUnapplied())throw Error('Apply or reset the current property form before changing tabs.');if(options.source==='recovery'){if(id!=='all'||options.projectRevision!==undefined)throw Error('Recover browser tabs with source recovery and id all; no saved revision.');return recoverTabs();}if(options.source==='saved'){if(!Number.isInteger(options.projectRevision)||options.projectRevision<1)throw Error('Provide the inspected saved project revision.');await service.openSavedProject(id,options.projectRevision);return;}if(options.projectRevision!==undefined)throw Error('Saved revision is only valid with source saved.');const entry=sessions.get(id);if(!entry)throw Error('Unknown open project tab');if(id!==currentSession)await load(()=>JSON.stringify({format:'turboui-project',version:1,...entry.project}),entry.files,false,entry.private,entry);if(currentSession!==id)throw Error('Project tab selection was declined; resolve the local form first.');},
 closeTab:async(id,decision,options={})=>{if(options.source==='recovery'){if(id!=='all'||!['discard','cancel'].includes(decision))throw Error('Recovery requires id all and explicit discard or cancel.');return decision==='cancel'?{cancelled:true}:discardRecovery();}if(!sessions.has(id))throw Error('Unknown open project tab');if(decision==='cancel')return;await closeProject(id,decision);if(sessions.has(id))throw Error('Project tab retained; resolve the save/form error before closing.');}
});});
