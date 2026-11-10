import { layerState } from './hierarchy.js';
export function active(state) {
  return state.stack.at(-1);
}

export function dirty(state) {
  return [...state.saved].some(([id, value]) => state.draft.get(id) !== value);
}

function passes(state, condition) {
  return condition === undefined || (condition === 'dirty' ? dirty(state) : !dirty(state));
}

export function enabled(state, control) {
  return !['text','image','container','list','prompt','scene'].includes(control.type) && control.box?.hidden !== true && control.disabled !== true && passes(state, control.enabledWhen);
}

export function tabSet(screen) {
  return screen.controls.find(control => control.type === 'tabs');
}

export function visibleControls(screen, frame) {
  if (frame.scenario) return [];
  return screen.controls.flatMap(control => {
    if (layerState(screen,control).hidden) return [];
    if (control.type !== 'tabs') return [control];
    const selected = control.tabs.find(tab => tab.id === frame.tab);
    return [...control.tabs.map(tab => ({ ...tab, type: 'tab' })), ...selected.controls.filter(c=>!layerState(screen,c).hidden)];
  });
}

function focusOrder(screen, frame) {
  return visibleControls(screen, frame).filter(control => control.type !== 'tab' || control.id === frame.tab);
}

function visibleFocus(screen, frame, state) {
  const order = focusOrder(screen, frame).filter(control => enabled(state, control));
  return order.find(control => control.id === frame.focus)?.id ??
    order.find(control => control.id === screen.initialFocus)?.id ?? order[0]?.id ?? null;
}

function newFrame(screen, state, context) {
  const frame = { screen: screen.id, tab: tabSet(screen)?.initial, focus: screen.initialFocus, context };
  return { ...frame, focus: visibleFocus(screen, frame, state) };
}

export function createState(spec) {
  const saved = new Map([...spec.settings].map(([id, setting]) => [id, setting.initial]));
  const state = { saved, draft: new Map(saved), stack: [] };
  return { ...state, stack: [newFrame(spec.screens.get(spec.start), state)] };
}

function withFrame(state, frame) {
  return { ...state, stack: [...state.stack.slice(0, -1), frame] };
}

function reconcile(spec, state) {
  const frame = active(state);
  const focus = visibleFocus(spec.screens.get(frame.screen), frame, state);
  return frame.focus === focus ? state : withFrame(state, { ...frame, focus });
}

function focus(state, id) {
  const frame = active(state);
  return frame.focus === id ? state : withFrame(state, { ...frame, focus: id });
}

export function previewPath(spec, state, path) {
  return { ...state, stack: path.map(id => newFrame(spec.screens.get(id), state)) };
}

export function previewBack(spec, state, index) {
  return reconcile(spec, { ...state, stack: state.stack.slice(0, index + 1) });
}

function ruleFor(spec, state, actionId) {
  return spec.actions.get(actionId)?.rules.find(rule => passes(state, rule.when));
}

function runAction(spec, state, actionId) {
  const rule = ruleFor(spec, state, actionId);
  if (!rule) return state;

  const next = { ...state, stack: [...state.stack] };
  for (const effect of rule.effects) {
    switch (effect.type) {
      case 'push': {
        const target = spec.screens.get(effect.screen);
        const current = spec.screens.get(active(next).screen);
        const duplicate = next.stack.some(frame => frame.screen === target.id);
        if (duplicate || (current.kind === 'modal' && target.kind === 'menu')) return state;
        next.stack.push(newFrame(target, next, effect.context));
        break;
      }
      case 'visit': {
        const target = spec.screens.get(effect.screen);
        const current = spec.screens.get(active(next).screen);
        const position = next.stack.findIndex(frame => frame.screen === target.id);
        if (position === next.stack.length - 1) return state;
        if (position < 0 && current.kind === 'modal' && target.kind === 'menu') return state;
        if (position >= 0) next.stack = next.stack.slice(0, position);
        next.stack.push(newFrame(target, next, effect.context));
        break;
      }
      case 'pop':
        if (next.stack.length < 2) return state;
        next.stack.pop();
        break;
      case 'commit':
        next.saved = new Map(next.draft);
        break;
      case 'discard':
        next.draft = new Map(next.saved);
        break;
    }
  }
  return reconcile(spec, next);
}

function writeValue(spec, state, control, value) {
  const definition = spec.settings.get(control.setting);
  const previous = state.draft.get(control.setting);
  if (definition.type === 'boolean') {
    if (typeof value !== 'boolean') return state;
  } else if (!Number.isSafeInteger(value) || value < definition.min || value > definition.max ||
    (value - definition.min) % definition.step !== 0) return state;
  if (previous === value) return state;
  const draft = new Map(state.draft).set(control.setting, value);
  return reconcile(spec, { ...state, draft });
}

function selectTab(state, id) {
  const frame = active(state);
  if (frame.tab === id && frame.focus === id) return state;
  return withFrame(state, { ...frame, tab: id, focus: id });
}

function moveTab(state, screen, delta) {
  const frame = active(state);
  const tabs = tabSet(screen)?.tabs;
  if (!tabs || frame.scenario) return state;
  const index = tabs.findIndex(tab => tab.id === frame.tab);
  return selectTab(state, tabs[(index + delta + tabs.length) % tabs.length].id);
}

function moveFocus(state, screen, direction) {
  const frame = active(state);
  const order = focusOrder(screen, frame);
  const canFocus = control => control && enabled(state, control);
  const explicit = screen.navigation?.links?.find(link => link.from === frame.focus)?.[direction];
  if (explicit && order.some(control => control.id === explicit && canFocus(control))) return focus(state, explicit);

  const index = order.findIndex(control => control.id === frame.focus);
  if (index < 0) return focus(state, order.find(canFocus)?.id ?? null);
  const horizontal = direction === 'left' || direction === 'right';
  const step = direction === 'up' || direction === 'left' ? -1 : 1;
  const wrap = screen.navigation?.wrap === true;
  const grid = screen.layout?.type === 'grid' || screen.kind === 'modal';
  const mode = screen.navigation?.mode ?? (grid ? 'grid' : 'linear');

  if (mode !== 'grid') {
    if (horizontal !== (mode === 'horizontal')) return state;
    for (let offset = 1; offset < order.length; offset++) {
      const raw = index + step * offset;
      const next = order[wrap ? (raw + order.length) % order.length : raw];
      if (canFocus(next)) return focus(state, next.id);
    }
    return state;
  }

  const columns = screen.layout?.columns ?? (screen.kind === 'modal' ? 1 : 3);
  const rows = Math.ceil(order.length / columns);
  const row = Math.floor(index / columns);
  const col = index % columns;
  const limit = horizontal ? columns : rows;
  for (let offset = 1; offset < limit; offset++) {
    const coordinate = (horizontal ? col : row) + step * offset;
    if (!wrap && (coordinate < 0 || coordinate >= limit)) break;
    const next = (coordinate + limit) % limit;
    const item = order[horizontal ? row * columns + next : next * columns + col];
    if (canFocus(item)) return focus(state, item.id);
  }
  return state;
}

export function reduce(spec, state, intent) {
  const frame = active(state);
  const screen = spec.screens.get(frame.screen);
  const target = intent.id ?? frame.focus;
  const control = visibleControls(screen, frame).find(item => item.id === target);
  const usable = control && enabled(state, control);
  const binding = screen.bindings?.[intent.type];
  if (binding && intent.id === undefined && !frame.scenario) return runAction(spec, state, binding);

  switch (intent.type) {
    case 'scenario': {
      const scenario = intent.id;
      if (frame.scenario === scenario || (scenario && !screen.states?.some(item => item.id === scenario))) return state;
      const restore = frame.scenario ? frame.beforeScenario : frame.focus;
      const next = { ...frame, scenario, beforeScenario: restore, focus: restore };
      return reconcile(spec, withFrame(state, next));
    }
    case 'back':
    case 'pause':
      return runAction(spec, state, screen[intent.type]);
    case 'previous-tab':
      return moveTab(state, screen, -1);
    case 'next-tab':
      return moveTab(state, screen, 1);
    case 'focus':
      if (!usable || (control.type === 'tab' && control.id !== frame.tab)) return state;
      return focus(state, control.id);
    case 'value':
      if (!usable || !['slider','dropdown'].includes(control.type)) return state;
      return writeValue(spec, focus(state, control.id), control, intent.value);
    case 'activate': {
      if (!usable) return state;
      if (control.type === 'tab') return selectTab(state, control.id);
      const next = focus(state, control.id);
      if (control.type === 'toggle') return writeValue(spec, next, control, !next.draft.get(control.setting));
      if (['slider','dropdown'].includes(control.type)) return next;
      return runAction(spec, next, control.action);
    }
    case 'left':
    case 'right': {
      const delta = intent.type === 'left' ? -1 : 1;
      if (usable && control.type === 'tab') return moveTab(state, screen, delta);
      if (usable && ['slider','dropdown'].includes(control.type)) {
        const { min, max, step } = spec.settings.get(control.setting);
        const value = state.draft.get(control.setting);
        const atBoundary = delta === -1 ? value === min : value === max;
        return atBoundary ? state : writeValue(spec, state, control, value + delta * step);
      }
      return moveFocus(state, screen, intent.type);
    }
    case 'up':
    case 'down':
      return moveFocus(state, screen, intent.type);
    default:
      return state;
  }
}

export function nextScreens(spec, state) {
  const frame = active(state);
  const screen = spec.screens.get(frame.screen);
  const inputs = visibleControls(screen, frame).filter(control => control.action && enabled(state, control))
    .map(control => ({ type: 'activate', id: control.id }));
  inputs.push({ type: 'back' }, { type: 'pause' }, ...Object.keys(screen.bindings ?? {}).map(type => ({ type })));
  return new Set(inputs.map(intent => active(reduce(spec, state, intent)).screen).filter(id => id !== frame.screen));
}

