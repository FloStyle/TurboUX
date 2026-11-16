import { validateAssetBindings } from './assets.js';
import { planModelEdits } from './model-edit.js';
import { validateSelection } from './context.js';
import { userPresetDocument } from './registry.js';
import { parseSpec } from './spec.js';
import { node } from './view.js';
import { arrangeFrames } from './layout.js';
import { executeProjectCommand } from './commands.js';

const clone = value => JSON.parse(JSON.stringify(value));
const proposed = { status: 'proposed', method: 'source-review', note: 'User-authored working copy; not observed game behavior.' };
export const MAX_PROJECT_BYTES = 4 * 1024 * 1024;

export function readProject(text) {
  if (new TextEncoder().encode(text).byteLength > MAX_PROJECT_BYTES) throw new Error('Project exceeds the 4 MiB limit.');
  const value = JSON.parse(text);
  if (!['turboui-project','turboux-project'].includes(value.format)) {
    parseSpec(text);
    return { baseline: clone(value), working: value };
  }
  if (value.version !== 1) throw new Error('Unsupported TurboUX project version.');
  parseSpec(JSON.stringify(value.baseline));
  parseSpec(JSON.stringify(value.working));
  for (const key of Object.keys(value)) if (!['format', 'version', 'baseline', 'working', 'editor', 'sessionDirty', 'revision'].includes(key)) throw new Error('Unsupported project field: ' + key + '. Import refused to avoid losing data.');
  for (const key of Object.keys(value.editor ?? {})) if (!['positions', 'space', 'selection', 'assets'].includes(key)) throw new Error('Unsupported editor metadata: ' + key + '. Import refused to avoid losing data.');
  if (value.editor?.space !== undefined && value.editor.space !== 'frames-v1') throw new Error('Unsupported editor coordinate space; import refused.');
  const positions = value.editor?.positions ?? {};
  if (!positions || typeof positions !== 'object' || Array.isArray(positions)) throw new Error('Invalid editor positions.');
  for (const [id, point] of Object.entries(positions)) {
    if (!value.working.screens.some(screen => screen.id === id) || !point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || Math.abs(point.x) > 100000 || Math.abs(point.y) > 100000) throw new Error('Invalid node position: ' + id);
    if (Object.keys(point).some(key => !['x', 'y'].includes(key))) throw new Error('Unsupported frame-position field on ' + id);
  }
  if (value.revision !== undefined && (!Number.isSafeInteger(value.revision) || value.revision < 0)) throw new Error('Invalid project revision.');
  return { baseline: value.baseline, working: value.working, editor: { positions, assets:validateAssetBindings(value.editor?.assets), space: value.editor?.space, ...(value.editor?.selection?{selection:validateSelection(value.working,value.editor.selection)}:{}) }, revision: value.revision ?? 0 };
}

export function createEditor({ apply, attach, inspect }) {
  const $ = id => document.getElementById(id);
  const host = $('edit-content');
  let baseline, working, selected, draft, dirty = false, formDirty = false, editing = false;
  let downloaded = '';
  let metadata = { positions: {}, space: 'frames-v1' };
  let undoStack = [], redoStack = [];
  let revision = 0, lastChange = null;
  function checkpoint() { undoStack.push({ working: clone(working), metadata: clone(metadata), selected }); if (undoStack.length > 25) undoStack.shift(); redoStack = []; }
  function historyStep(from, to) {
    if (!from.length || !confirmDraft()) return;
    const next=from.at(-1),result=executeProjectCommand({working,editor:metadata,revision},{type:'history.restore',expectedRevision:revision,origin:'human',summary:'Restore an editor history checkpoint',payload:{working:next.working,editor:next.metadata}});
    to.push({ working: clone(working), metadata: clone(metadata), selected });from.pop();working=result.working;metadata=result.editor;selected=next.selected;
    dirty = true; formDirty = false; revision=result.revision; lastChange=result.change; apply(clone(working), selected); draw(); status(); announce();
  }
  function announce(replace = false) { document.dispatchEvent(new CustomEvent('turboui-project', { detail: { replace, revision, change: lastChange } })); }
  const message = (text, error = false) => {
    $('edit-message').textContent = text;
    $('edit-message').dataset.error = String(error);
    $('authoring-status').textContent = text;
    $('authoring-status').dataset.error = String(error);
  };
  function status() {
    $('project-save-state').textContent = formDirty ? 'Unapplied edits' : dirty ? 'Unsaved changes' : downloaded || 'Not saved locally';
    $('project-save-state').dataset.dirty = String(dirty || formDirty);
    $('undo-command').disabled = !undoStack.length; $('redo-command').disabled = !redoStack.length;
  }
  function confirmDraft() {
    return !formDirty || window.confirm('Discard the unapplied form edits? Applied changes stay in the working copy.');
  }
  function validate(candidate) { return parseSpec(JSON.stringify(candidate)); }
  function commit(candidate, screenId = selected) {
    const edits=planModelEdits(working,candidate);if(!edits.length)return;
    const next = executeProjectCommand({ working, editor: metadata, revision }, { type: 'model.batch', expectedRevision: revision, origin: 'human', summary: 'Apply '+edits.length+' semantic property edits', payload: { edits } });
    checkpoint();
    working = next.working; metadata = next.editor; revision = next.revision; lastChange = next.change;
    selected = screenId;
    dirty = true;
    formDirty = false;
    for (const id of Object.keys(metadata.positions)) if (!working.screens.some(screen => screen.id === id)) delete metadata.positions[id];
    apply(clone(working), selected);
    draw();
    status();
    message('Applied to the proposed working copy. Download project to keep these changes.');
    announce();
  }
  function button(label, action, className = '') {
    const item = node('button', className, label);
    item.type = 'button';
    item.addEventListener('click', () => {
      try { action(); } catch (error) { message(error.message, true); }
    });
    return item;
  }
  function field(label, value, change, options = {}) {
    const wrapper = node('label', 'edit-field');
    wrapper.append(node('span', '', label));
    const input = node(options.multiline ? 'textarea' : options.choices ? 'select' : 'input');
    if (options.choices) {
      for (const [id, title] of options.choices) {
        const option = node('option', '', title); option.value = id; input.append(option);
      }
    } else if (!options.multiline) input.type = options.number ? 'number' : 'text';
    if (options.number) { input.step = options.step ?? '0.001'; input.min = options.min ?? '0'; input.max = options.max ?? '1'; }
    if (options.multiline) input.rows = options.rows || 3;
    input.value = value ?? '';
    input.addEventListener('input', () => {
      change(options.number ? input.valueAsNumber : input.value);
      formDirty = true; status();
    });
    if (!options.multiline && !options.transient) input.addEventListener('change', () => { if (formDirty && $('apply-edits').onclick) $('apply-edits').onclick(); });
    wrapper.append(input);
    return wrapper;
  }
  function section(title, description) {
    const more = title === 'Add component';
    const area = node(more ? 'details' : 'section', 'edit-section');
    area.append(node(more ? 'summary' : 'h3', '', more ? 'More components · tabs and prompts' : title));
    if (description) area.append(node('p', 'edit-help', description));
    host.append(area);
    return area;
  }
  function allControls(screen) {
    return screen.controls.flatMap(control => control.type === 'tabs' ? control.tabs.flatMap(tab => [tab, ...tab.controls]) : [control]);
  }
  function controlIds(screen) {
    const ids = [];
    function walk(items) { for (const item of items) { ids.push(item.id); if (item.tabs) walk(item.tabs); if (item.controls) walk(item.controls); } }
    walk(screen.controls); return ids;
  }
  function actionRefs(screen) {
    return [screen.back, screen.pause, ...Object.values(screen.bindings ?? {}), ...allControls(screen).map(item => item.action)].filter(Boolean);
  }
  function pruneActions(candidate, ids) {
    const used = new Set(candidate.screens.flatMap(actionRefs));
    candidate.actions = candidate.actions.filter(item => !ids.includes(item.id) || used.has(item.id));
  }
  function unique(prefix, values) {
    let index = 1; while (values.includes(prefix + index)) index++;
    return prefix + index;
  }
  function draw() {
    if (!working || !selected) return;
    draft = clone(working);
    const screen = draft.screens.find(item => item.id === selected);
    if (!screen) return;
    host.replaceChildren();
    $('edit-screen-title').textContent = screen.title;
    $('edit-origin').textContent = baseline.screens.some(item => item.id === selected) ? 'Working copy · capture remains unchanged' : 'New proposed screen';
    const identity = section('Screen');
    identity.append(field('Project name', draft.title, value => draft.title = value));
    identity.append(node('p', 'edit-id', screen.id));
    identity.append(field('Name', screen.title, value => screen.title = value));
    identity.append(field('Description', screen.description, value => screen.description = value, { multiline: true }));
    identity.append(field('Group', screen.lane, value => { if (value.trim()) screen.lane = value; else delete screen.lane; }));
    const controls = allControls(screen);
    if (screen.kind !== 'modal') identity.append(field('Menu layout', screen.layout?.type ?? 'list', value => {
      screen.layout = { type: value, ...(value === 'grid' ? { columns: 2 } : {}) };
    }, { choices: [['list', 'Menu list'], ['detail', 'List with details'], ['grid', 'Card grid'], ['hero', 'Menu with visual area']] }));
    const palette = section('Add component', 'Choose a supported component, then configure it below. New behavior is always proposed.');
    let brick = 'button', placement = '', brickLabel = 'New button';
    palette.append(field('Component', brick, value => brick = value, { transient: true, choices: [['button', 'Button'], ['card', 'Card'], ['toggle', 'Toggle setting'], ['slider', 'Slider setting'], ['tabs', 'Tabs (two pages)'], ['prompt', 'Prompt / action bar binding']] }));
    palette.append(field('Label', brickLabel, value => brickLabel = value, { transient: true }));
    const tabSet = screen.controls.find(item => item.type === 'tabs');
    palette.append(field('Place in', placement, value => placement = value, { transient: true, choices: [['', 'Screen'], ...(tabSet?.tabs ?? []).map(tab => [tab.id, tab.label])] }));
    palette.append(button('Add component', () => {
      const used = draft.screens.flatMap(controlIds);
      const id = unique('edit.control-', used);
      const target = placement ? tabSet.tabs.find(tab => tab.id === placement).controls : screen.controls;
      if (!brickLabel.trim()) throw new Error('Give the component a label.');
      if (brick === 'prompt') {
        if (placement) throw new Error('Action bar bindings belong to the screen.');
        const intent = ['secondary', 'tertiary', 'view'].find(key => !screen.bindings?.[key]);
        if (!intent) throw new Error('Secondary, tertiary and view prompts are occupied. Edit their routes below.');
        const action = unique('edit.route-', draft.actions.map(item => item.id));
        draft.actions.push({ id: action, label: brickLabel, rules: [{ effects: [{ type: 'visit', screen: draft.start }] }] });
        screen.bindings ??= {}; screen.bindings[intent] = action;
      } else if (brick === 'tabs') {
        if (placement || tabSet) throw new Error('The model supports one top-level tab set per screen.');
        const first = id + '.first', second = id + '.second';
        target.push({ id, type: 'tabs', label: brickLabel, initial: first, tabs: [
          { id: first, label: 'First tab', controls: [{ id: first + '.button', type: 'button', label: 'New button', disabled: true }] },
          { id: second, label: 'Second tab', controls: [{ id: second + '.button', type: 'button', label: 'New button', disabled: true }] }
        ] });
        screen.initialFocus ??= first;
        if (screen.layout?.type === 'grid') screen.layout = { type: 'list' };
      } else {
        const control = { id, type: brick, label: brickLabel };
        if (brick === 'toggle' || brick === 'slider') {
          const setting = unique('edit.setting-', draft.settings.map(item => item.id)); control.setting = setting;
          draft.settings.push(brick === 'toggle' ? { id: setting, type: 'boolean', initial: false } : { id: setting, type: 'integer', min: 0, max: 100, step: 5, initial: 50 });
        } else control.disabled = true;
        target.push(control); screen.initialFocus ??= placement || id;
      }
      applyDraft();
    }));
    if (tabSet) {
      const tabsSection = section('Tabs');
      for (const tab of tabSet.tabs) tabsSection.append(field('Tab name', tab.label, value => tab.label = value));
    }
    identity.append(field('Initial focus', screen.initialFocus, value => { if (value) screen.initialFocus = value; else delete screen.initialFocus; }, {
      choices: [['', 'No control'], ...controls.map(item => [item.id, item.label])]
    }));
    identity.append(field('Focus navigation', screen.navigation?.mode ?? (screen.layout?.type === 'grid' || screen.kind === 'modal' ? 'grid' : 'linear'), value => { screen.navigation ??= {}; screen.navigation.mode = value; }, { choices: [['linear', 'Vertical list'], ['horizontal', 'Horizontal list'], ...(screen.layout?.type === 'grid' || screen.kind === 'modal' ? [['grid', 'Grid']] : [])] }));
    identity.append(field('Wrap focus', String(screen.navigation?.wrap ?? false), value => { screen.navigation ??= {}; screen.navigation.wrap = value === 'true'; }, { choices: [['false', 'Stop at ends'], ['true', 'Wrap to opposite end']] }));
    const routes = section('Controls & routes', 'Recorded routes are evidence. Any changed or added route is a proposal, not an observation.');
    const original = baseline.screens.find(item => item.id === screen.id);
    for (const control of controls) {
      const row = node('details', 'edit-route');
      row.dataset.controlEditor = control.id;
      row.append(node('summary', '', control.label));
      const body = node('div', 'route-fields'); row.append(body);
      body.append(node('p', 'edit-id', control.id + ' · ' + (control.type ?? 'tab')));
      body.append(node('p', 'edit-help', 'Browser proposal. Native class and asset mapping unresolved.'));
      body.append(field('Label', control.label, value => control.label = value));
      if (control.type) body.append(field('Description', control.detail, value => { if (value.trim()) control.detail = value; else delete control.detail; }, { multiline: true }));
      if (['toggle','slider','dropdown'].includes(control.type)) {
        const setting = draft.settings.find(item => item.id === control.setting);
        if(control.type==='dropdown')body.append(field('Initial option',String(setting.initial),value=>setting.initial=Number(value),{choices:control.options.map((label,index)=>[String(index),label])}));
        else if (setting.type === 'boolean') body.append(field('Initial value', String(setting.initial), value => setting.initial = value === 'true', { choices: [['false', 'Off'], ['true', 'On']] }));
        else for (const key of ['min', 'max', 'step', 'initial']) body.append(field(key, setting[key], value => setting[key] = value, { number: true, min: '-100000', max: '100000', step: '1' }));
      }
      if (['button', 'card'].includes(control.type) && !control.action) body.append(field('Destination', '', value => {
        if (!value) return;
        const action = unique('edit.route-', draft.actions.map(item => item.id));
        draft.actions.push({ id: action, label: control.label, rules: [{ effects: [{ type: 'visit', screen: value }] }] });
        const previous = control.action; control.action = action; control.disabled = false; pruneActions(draft, [previous]);
      }, { choices: [['', 'Unassigned (disabled)'], ...draft.screens.map(item => [item.id, item.title])] }));
      if (control.action) {
        const action = draft.actions.find(item => item.id === control.action);
        const simple = action?.rules.length === 1 && !action.rules[0].when && action.rules[0].effects.length === 1;
        const effect = simple ? action.rules[0].effects[0] : null;
        if (effect && ['visit', 'push'].includes(effect.type)) {
          body.append(field('Destination', effect.screen, value => {
            // Fork a shared action so editing one control cannot silently alter other controls.
            const id = unique('edit.route-', draft.actions.map(item => item.id));
            draft.actions.push({ id, label: control.label, rules: [{ effects: [{ ...effect, screen: value }] }] });
            const previous = control.action;
            control.action = id;
            pruneActions(draft, [previous]);
          }, { choices: draft.screens.filter(item => effect.type !== 'push' || item.kind !== 'screen').map(item => [item.id, item.title]) }));
        } else body.append(node('p', 'edit-help', 'Conditional or non-navigation action. Edit its rules in Advanced definitions.'));
      }
      if (screen.reference && control.type !== 'tabs') {
        let spot = screen.reference.hotspots.find(item => item.control === control.id);
        const oldSpot = original?.reference?.hotspots.find(item => item.control === control.id);
        body.append(node('p', 'edit-help', spot ? (JSON.stringify(spot) === JSON.stringify(oldSpot) ? 'Original hotspot' : 'User-authored hotspot') : 'No observed hotspot. Add a proposed region only if you choose its bounds.'));
        if (spot) {
          const bounds = node('div', 'hotspot-fields');
          for (const key of ['x', 'y', 'w', 'h']) bounds.append(field(key, spot[key], value => spot[key] = value, { number: true }));
          body.append(bounds);
          body.append(button('Remove hotspot', () => {
            screen.reference.hotspots = screen.reference.hotspots.filter(item => item.control !== control.id);
            applyDraft();
          }));
        } else body.append(button('Add proposed hotspot', () => {
          // Explicit default proposal, never presented as measured capture geometry.
          screen.reference.hotspots.push({ control: control.id, x: 0.1, y: 0.1, w: 0.2, h: 0.08 });
          applyDraft();
        }));
      }
      if (screen.controls.includes(control)) body.append(button('Remove control', () => {
        screen.controls = screen.controls.filter(item => item.id !== control.id);
        pruneActions(draft, [control.action]);
        if (screen.initialFocus === control.id) {
          const next = allControls(screen)[0];
          if (next) screen.initialFocus = next.id; else delete screen.initialFocus;
        }
        if (screen.reference) screen.reference.hotspots = screen.reference.hotspots.filter(item => item.control !== control.id);
        if (screen.navigation?.links) screen.navigation.links = screen.navigation.links.filter(item => item.from !== control.id).map(item => Object.fromEntries(Object.entries(item).filter(([key, value]) => key === 'from' || value !== control.id)));
        applyDraft();
      }, 'quiet-danger'));
      routes.append(row);
    }
    if (!controls.length) routes.append(node('p', 'edit-help', 'No controls yet. Add a route to connect this screen.'));
    routes.append(button('Add route', () => {
      const id = unique('edit.control-', draft.screens.flatMap(controlIds));
      const actionId = unique('edit.route-', draft.actions.map(item => item.id));
      draft.actions.push({ id: actionId, label: 'New route', rules: [{ effects: [{ type: 'visit', screen: draft.start }] }] });
      screen.controls.push({ id, type: 'button', label: 'New route', action: actionId });
      screen.initialFocus ??= id;
      applyDraft();
    }));
    const bindings = Object.entries({ ...(screen.bindings ?? {}), ...(screen.back ? { back: screen.back } : {}), ...(screen.pause ? { pause: screen.pause } : {}) });
    if (bindings.length) {
      const inputRoutes = section('Bound input routes', 'Screen-wide inputs from the capture, including Back and shoulder-button routes.');
      for (const [intent, actionId] of bindings) {
        const action = draft.actions.find(item => item.id === actionId);
        const effect = action?.rules.length === 1 && !action.rules[0].when && action.rules[0].effects.length === 1 ? action.rules[0].effects[0] : null;
        if (!effect || !['visit', 'push'].includes(effect.type)) continue;
        function updateBound(change) {
          const previous = intent === 'back' || intent === 'pause' ? screen[intent] : screen.bindings[intent];
          const next = clone(draft.actions.find(item => item.id === previous));
          next.id = unique('edit.route-', draft.actions.map(item => item.id)); change(next); draft.actions.push(next);
          if (intent === 'back' || intent === 'pause') screen[intent] = next.id; else screen.bindings[intent] = next.id;
          pruneActions(draft, [previous]);
        }
        inputRoutes.append(field(intent + ' prompt label', action.label ?? intent, value => updateBound(next => next.label = value)));
        inputRoutes.append(field(intent + ' destination', effect.screen, value => updateBound(next => next.rules[0].effects[0].screen = value), { choices: draft.screens.filter(item => effect.type !== 'push' || item.kind !== 'screen').map(item => [item.id, item.title]) }));
      }
    }
    const advanced = node('details', 'edit-advanced');
    advanced.append(node('summary', '', 'Advanced definitions'));
    advanced.append(node('p', 'edit-help', 'Edit existing model definitions as JSON. Stable IDs and every link are validated together on Apply.'));
    const jsonFields = {};
    for (const [key, label, value] of [
      ['controls', 'Controls', screen.controls], ['navigation', 'Focus navigation', screen.navigation ?? { mode: 'linear', wrap: true, links: [] }],
      ['bindings', 'Input bindings', screen.bindings ?? {}], ['previewPath', 'Inspection path (screen IDs)', screen.previewPath ?? (screen.id === draft.start ? [draft.start] : [draft.start, screen.id])], ['actions', 'Project actions (shared)', draft.actions]
    ]) {
      const wrapper = field(label, JSON.stringify(value, null, 2), value => jsonFields[key] = value, { multiline: true, rows: 6 });
      wrapper.classList.add('json-field'); advanced.append(wrapper);
    }
    host.append(advanced);
    function applyDraft() {
      for (const [key, value] of Object.entries(jsonFields)) {
        if (key === 'actions') draft.actions = JSON.parse(value); else screen[key] = JSON.parse(value);
      }
      screen.evidence = clone(proposed);
      commit(draft);
    }
    $('apply-edits').onclick = () => { try { applyDraft(); } catch (error) { message('Changes not applied. ' + error.message, true); } };
    // Keep pointer Reset from blurring a text field into its auto-apply handler.
    $('reset-edits').onpointerdown = event => { if (event.button === 0) event.preventDefault(); };
    $('reset-edits').onclick = () => { if (confirmDraft()) { formDirty = false; draw(); status(); message('Form reset to the working copy.'); } };
    formDirty = false; status();
  }
  $('edit-toggle').addEventListener('click', () => {
    if (!editing && !working) return;
    if (!confirmDraft()) return;
    formDirty = false;
    editing = !editing;
    $('workbench').dataset.editing = String(editing);
    $('edit-pane').hidden = !editing;
    $('edit-toggle').setAttribute('aria-pressed', String(editing));
    if (editing) { inspect(false); draw(); }
    status();
  });
  $('add-screen').addEventListener('click', () => {
    if (!working || !confirmDraft()) return;
    try {
      const candidate = clone(working);
      const id = unique('screen-', candidate.screens.map(item => item.id));
      candidate.screens.push({ id, kind: 'menu', title: 'New screen ' + (candidate.screens.filter(s=>s.title.startsWith('New screen')).length+1), description: 'Describe this proposed screen.', lane: 'Proposed screens', evidence: clone(proposed), controls: [], previewPath: [candidate.start, id] });
      commit(candidate, id);
    } catch (error) { message(error.message, true); }
  });
  $('duplicate-screen').addEventListener('click', () => {
    if (!confirmDraft()) return;
    try {
      const candidate = clone(working);
      const source = clone(candidate.screens.find(item => item.id === selected));
      const id = unique('screen-', candidate.screens.map(item => item.id));
      const ids = new Map();
      const used = candidate.screens.flatMap(s=>[...controlIds(s),...(s.groups??[]).map(g=>g.id)]);
      function remap(items) {
        for (const item of items) {
          const next = unique('edit.control-', used); used.push(next); ids.set(item.id, next); item.id = next;
          if (item.type === 'tabs') { remap(item.tabs); item.initial = ids.get(item.initial); }
          else if (item.controls) remap(item.controls);
        }
      }
      remap(source.groups??[]);remap(source.controls);
      for(const item of [...(source.groups??[]),...source.controls])if(item.parent)item.parent=ids.get(item.parent);
      source.id = id; source.kind = source.kind === 'screen' ? 'menu' : source.kind;
      source.title += ' copy ' + (candidate.screens.filter(s=>s.title.startsWith(source.title+' copy')).length+1); source.evidence = clone(proposed); source.previewPath = [candidate.start, id];
      if (source.initialFocus) source.initialFocus = ids.get(source.initialFocus);
      if (source.reference) source.reference.hotspots = source.reference.hotspots.map(spot => ({ ...spot, control: ids.get(spot.control) }));
      if (source.navigation?.links) source.navigation.links = source.navigation.links.map(link => Object.fromEntries(Object.entries(link).map(([key, value]) => [key, ids.get(value)])));
      candidate.screens.push(source); commit(candidate, id);
    } catch (error) { message(error.message, true); }
  });
  $('remove-screen').addEventListener('click', () => {
    if (!confirmDraft()) return;
    try {
      if (selected === working.start) throw new Error('The root screen cannot be removed.');
      if (!window.confirm('Remove this screen from the working copy? Original captures are retained. Linked screens must be disconnected first.')) return;
      const candidate = clone(working);
      const removed = candidate.screens.find(item => item.id === selected);
      candidate.screens = candidate.screens.filter(item => item.id !== selected);
      pruneActions(candidate, actionRefs(removed));
      // Refuse incoming action and preview-path links via the same full schema gate.
      commit(candidate, candidate.start);
    } catch (error) { message('Screen not removed. Disconnect its incoming routes and preview paths first. ' + error.message, true); }
  });
  $('download-project').addEventListener('click', () => {
    try {
      if (formDirty) throw new Error('Apply or reset the form edits before downloading.');
      validate(working);
      const payload = executeProjectCommand({baseline,working,editor:metadata,revision},{type:'project.export',expectedRevision:revision,origin:'human',summary:'Export project JSON',payload:{format:'project'}}).result;
      const text = JSON.stringify(payload, null, 2);
      if (new TextEncoder().encode(text).byteLength > MAX_PROJECT_BYTES) throw new Error('Project exceeds the 4 MiB limit.');
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const link = node('a'); link.href = url; link.download = working.id + '.turboui.json';
      document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
      status();
      message('Download requested. Keep the JSON and original image folder together. This does not save over any source file.');
    } catch (error) { message(error.message, true); }
  });
  $('attach-images').addEventListener('click', attach);
  window.addEventListener('beforeunload', event => { if (dirty || formDirty) { event.preventDefault(); event.returnValue = ''; } });
  return {
    accept(project) {
      baseline = clone(project.baseline); working = clone(project.working); selected = working.start;
      metadata = clone(project.editor ?? { positions: {} });
      metadata.space = 'frames-v1';
      const defaults = working.screens.some(screen => !Object.hasOwn(metadata.positions, screen.id)) ? arrangeFrames(working) : {};
      for (const screen of working.screens) if (!Object.hasOwn(metadata.positions, screen.id)) {
        const point = { ...defaults[screen.id] };
        while (Object.values(metadata.positions).some(other => Math.abs(other.x - point.x) < 520 && Math.abs(other.y - point.y) < 330)) point.y += 360;
        metadata.positions[screen.id] = point;
      }
      undoStack = []; redoStack = []; revision = project.revision ?? 0; lastChange = null;
      dirty = Boolean(project.sessionDirty); formDirty = false; downloaded = ''; draw(); status(); announce(true); message('Edit a proposed working copy. The imported baseline is retained in project downloads.');
    },
    select(id) {
      if (id === selected) return true;
      if (!confirmDraft()) return false;
      selected = id; draw(); return true;
    },
    canReplace() { return !(dirty || formDirty) || window.confirm('Replace this working copy? Download the project first to keep your edits.'); },
    isEditing() { return editing; },
    snapshot() { return working ? { baseline: clone(baseline), working: clone(working), editor: clone(metadata), revision, sessionDirty: dirty || formDirty } : null; },
    markSaved(value) { dirty = false; downloaded = 'Saved locally';$('project-save-state').title='Local library revision '+value;status();announce(); },
    markNew() { dirty = true; status(); announce(); },
    hasUnapplied(){return formDirty;},
    discardSession(){dirty=false;formDirty=false;status();},
    discardForm() { formDirty = false; draw(); },
    prepareSwitch() { if (!confirmDraft()) return false; formDirty = false; draw(); return true; },
    change(mutator, screenId = selected) {
      if (!confirmDraft()) throw new Error('Cancelled; unapplied form edits retained.');
      const candidate = clone(working), previousActions = candidate.screens.flatMap(actionRefs);
      mutator(candidate); pruneActions(candidate, previousActions); commit(candidate, screenId);
    },
    dispatch(command) {
      if (!['frame.move', 'frames.move', 'frames.arrange'].includes(command.type) && !confirmDraft()) throw new Error('Cancelled; unapplied form edits retained.');
      const next = executeProjectCommand({ working, editor: metadata, revision }, command);
      if(next.readOnly)return next;
      checkpoint(); metadata = next.editor; revision = next.revision; lastChange = next.change; dirty = true;
      if (!['frame.move', 'frames.move', 'frames.arrange'].includes(command.type)) {
        working = next.working; selected = command.payload.screen ?? selected; formDirty = false; apply(clone(working), selected); draw();
      }
      status(); announce(); return next;
    },
    arrange() { return this.dispatch({ type: 'frames.arrange', expectedRevision: revision, origin: 'human', summary: 'Arrange macro screens by navigation progression', payload: {} }); },
    positions(points) { return this.dispatch({ type: 'frames.move', expectedRevision: revision, origin: 'human', summary: 'Move selected macro frames', payload: { positions: points } }); },
    position(id, point) { this.dispatch({ type: 'frame.move', expectedRevision: revision, origin: 'human', summary: 'Move screen frame on editor canvas', payload: { screen: id, x: point.x, y: point.y } }); },
    addBrick(id, type, box, tab) { return this.dispatch({ type: 'component.add', expectedRevision: revision, origin: 'human', summary: 'Add proposed ' + type, payload: { screen: id, component: type, ...(userPresetDocument(type)?{preset:userPresetDocument(type)}:{}), ...(tab?{tab}:{}), ...(box ? { box } : {}) } }).result; },
    close() { if (!confirmDraft()) return false; if (editing) $('edit-toggle').click(); return !editing; },
    undo() { historyStep(undoStack, redoStack); },
    redo() { historyStep(redoStack, undoStack); },
    addScreen() { const before = working.screens.length; $('add-screen').click(); return working.screens.length > before ? selected : null; },
    focusControl(id) { const row = [...host.querySelectorAll('[data-control-editor]')].find(item => item.dataset.controlEditor === id); if (row) { row.open = true; row.scrollIntoView({ block: 'nearest' }); row.querySelector('input,select')?.focus(); } },
    open(id) { if (!this.select(id)) return false; if (!editing) $('edit-toggle').click(); return true; }

  };
}
