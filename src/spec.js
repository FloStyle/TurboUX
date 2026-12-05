import { validateInput } from './input-domain.js';
import { validateShowcases } from './showcase.js';
import { validVector } from './google-assets.js';
import { validateGrids } from './grid.js';
import { validateHierarchy } from './hierarchy.js';
export const MAX_SPEC_BYTES = 1024 * 1024;

const idPattern = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const assetPattern = /^assets\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp|svg)$/i;
// A live screen takes its picture from the local service, never from a file path chosen by the document.
const livePicturePattern = /^\/live\/[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*\/thumb\/[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*\.png$/;

function check(ok, path, expected) {
  if (!ok) throw new Error(path + ': ' + expected);
}

function record(value, path, fields) {
  check(value && typeof value === 'object' && !Array.isArray(value), path, 'expected an object');
  for (const key of Object.keys(value)) {
    check(fields.includes(key), path, 'unknown field "' + key + '"');
  }
}

function list(value, path, min, max) {
  check(Array.isArray(value) && value.length >= min && value.length <= max, path,
    'expected an array with ' + min + ' to ' + max + ' entries');
  return value;
}

function label(value, path, limit = 200) {
  check(typeof value === 'string' && value.trim().length > 0 && value.length <= limit, path,
    'expected text up to ' + limit + ' characters');
}

function identifier(value, path) {
  check(typeof value === 'string' && value.length <= 80 && value.trim() === value && idPattern.test(value), path, 'expected a stable ID');
}

function choice(value, path, allowed) {
  check(allowed.includes(value), path, 'expected one of ' + allowed.join(', '));
}

function unique(map, entry, path) {
  identifier(entry.id, path + '.id');
  check(!map.has(entry.id), path + '.id', 'duplicate ID ' + entry.id);
  map.set(entry.id, entry);
}

function member(map, value, path) {
  identifier(value, path);
  check(map.has(value), path, 'unknown ID ' + value);
}

function evidence(value, path) {
  record(value, path, ['status', 'method', 'note']);
  choice(value.status, path + '.status', ['observed', 'proposed']);
  choice(value.method, path + '.method', ['synthetic', 'native-capture', 'source-review', 'browser-replay']);
  check(value.status !== 'observed' || value.method !== 'synthetic', path,
    'synthetic examples must be marked proposed');
  label(value.note, path + '.note', 400);
}

function setting(entry, path, settings) {
  const fields = ['id', 'type', 'initial'];
  if (entry?.type === 'integer') fields.push('min', 'max', 'step');
  record(entry, path, fields);
  unique(settings, entry, path);
  choice(entry.type, path + '.type', ['boolean', 'integer']);
  if (entry.type === 'boolean') {
    check(typeof entry.initial === 'boolean', path + '.initial', 'expected a boolean');
    return;
  }
  check([entry.min, entry.max, entry.step, entry.initial].every(Number.isSafeInteger), path,
    'expected safe integers for min, max, step and initial');
  const span = entry.max - entry.min;
  check(Number.isSafeInteger(span) && span > 0 && entry.step > 0 && span % entry.step === 0 &&
    entry.initial >= entry.min && entry.initial <= entry.max &&
    (entry.initial - entry.min) % entry.step === 0, path, 'range and initial must align to the step');
}

const art = ['orbit', 'signal', 'terrain', 'tower'];
const directions = ['up', 'down', 'left', 'right'];

function validatePresentation(raw) {
  const viewport = raw.viewport === undefined ? { width: 1920, height: 1080, safeArea: 0.06 } : raw.viewport;
  const theme = raw.theme === undefined ? { palette: 'ember', density: 'standard' } : raw.theme;
  record(viewport, 'viewport', ['width', 'height', 'safeArea']);
  check(Number.isInteger(viewport.width) && viewport.width >= 320 && viewport.width <= 3840 &&
    Number.isInteger(viewport.height) && viewport.height >= 180 && viewport.height <= 2160 &&
    viewport.width / viewport.height >= 0.6 && viewport.width / viewport.height <= 3.5,
    'viewport', 'expected canvas dimensions with an aspect ratio between 0.6 and 3.5');
  check(Number.isFinite(viewport.safeArea) && viewport.safeArea >= 0 && viewport.safeArea <= 0.15,
    'viewport.safeArea', 'expected a fraction from 0 to 0.15');
  record(theme, 'theme', ['palette', 'density']);
  choice(theme.palette, 'theme.palette', ['ember', 'aqua', 'violet']);
  choice(theme.density, 'theme.density', ['standard', 'compact']);
  return { viewport, theme };
}

function validateScreenPreview(screen, screens, start, path, screenControls) {
  if (screen.lane !== undefined) label(screen.lane, path + '.lane', 50);
  if (screen.layout !== undefined) {
    const at = path + '.layout';
    const layout = screen.layout;
    record(layout, at, ['type', 'columns', 'eyebrow', 'art', 'detailTitle']);
    const types = screen.kind === 'modal' ? ['dialog'] : ['list', 'detail', 'grid', 'hero'];
    choice(layout.type, at + '.type', types);
    if (layout.eyebrow !== undefined) label(layout.eyebrow, at + '.eyebrow', 60);
    if (layout.detailTitle !== undefined) label(layout.detailTitle, at + '.detailTitle', 60);
    if (layout.art !== undefined) choice(layout.art, at + '.art', art);
    if (layout.type === 'grid' || layout.type === 'dialog') {
      check(Number.isInteger(layout.columns) && layout.columns >= 1 && layout.columns <= 4,
        at + '.columns', 'expected one to four columns');
      check(!screen.controls.some(control => control.type === 'tabs'), at, 'grids and dialogs use a flat control list');
    } else {
      check(layout.columns === undefined, at + '.columns', 'only grids and dialogs define columns');
    }
  }
  if (screen.navigation !== undefined) {
    const at = path + '.navigation';
    const nav = screen.navigation;
    record(nav, at, ['mode', 'wrap', 'links']);
    if (nav.mode !== undefined) choice(nav.mode, at + '.mode', ['linear', 'horizontal', 'grid']);
    if (nav.mode === 'grid') {
      check(screen.layout?.type === 'grid' || screen.kind === 'modal', at + '.mode', 'expected a grid or dialog layout');
    }
    if (nav.wrap !== undefined) check(typeof nav.wrap === 'boolean', at + '.wrap', 'expected a boolean');
    const sources = new Set();
    list(nav.links === undefined ? [] : nav.links, at + '.links', 0, 80).forEach((link, index) => {
      const edge = at + '.links[' + index + ']';
      record(link, edge, ['from', ...directions]);
      member(screenControls, link.from, edge + '.from');
      check(!sources.has(link.from), edge + '.from', 'duplicate navigation source');
      sources.add(link.from);
      for (const direction of directions) {
        if (link[direction] !== undefined) member(screenControls, link[direction], edge + '.' + direction);
      }
    });
  }
  if (screen.states !== undefined) {
    const ids = new Map();
    list(screen.states, path + '.states', 1, 8).forEach((state, index) => {
      const at = path + '.states[' + index + ']';
      record(state, at, ['id', 'label', 'kind', 'title', 'message']);
      unique(ids, state, at);
      choice(state.kind, at + '.kind', ['loading', 'empty', 'notice']);
      label(state.label, at + '.label', 50);
      label(state.title, at + '.title', 80);
      label(state.message, at + '.message', 400);
    });
  }
  if (screen.previewPath !== undefined) {
    const at = path + '.previewPath';
    const route = list(screen.previewPath, at, 1, 16);
    check(route[0] === start && route.at(-1) === screen.id && new Set(route).size === route.length,
      at, 'expected a unique path from the root to this screen');
    let modal = false;
    for (const id of route) {
      member(screens, id, at);
      const kind = screens.get(id).kind;
      check(!modal || kind === 'modal', at, 'a menu cannot open above a modal');
      modal = kind === 'modal';
    }
  }
}

function controls(entries, path, context, nested = false) {
  let hasTabs = false;
  const { actions, settings, allControls, screenControls } = context;
  list(entries, path, nested ? 1 : 0, 40).forEach((entry, index) => {
    const at = path + '[' + index + ']';
    const fields = ['id', 'type', 'label', 'detail', 'box', 'material', 'motion', 'appearance', 'preset', 'parent', 'sceneId'];
    const kind = entry?.type;
    if (kind === 'tabs') fields.push('initial', 'tabs');
    else fields.push('disabled', 'enabledWhen', 'art', 'tone', 'badge');
    if (kind === 'button' || kind === 'card') fields.push('action');
    if (['toggle','slider','dropdown'].includes(kind)) fields.push('setting');
    if(kind==='dropdown')fields.push('options');
    record(entry, at, fields);
    if(nested&&entry.parent!==undefined)throw new Error('Tab children inherit their tab container; external group parent is unsupported.');
    if(entry.preset!==undefined)label(entry.preset,at+'.preset',80);
    if(entry.appearance!==undefined){const a=entry.appearance;record(a,at+'.appearance',['fill','ink','border','radius','fontSize','fontFamily','icon','align','image','items','padding','hoverFill']);for(const key of ['fill','ink','border','hoverFill'])if(a[key]!==undefined)check(/^#[0-9a-fA-F]{6}$/.test(a[key]),at+'.appearance.'+key,'expected six-digit sRGB hex');for(const [key,min,max]of [['radius',0,200],['fontSize',8,240],['padding',0,200]])if(a[key]!==undefined)check(Number.isFinite(a[key])&&a[key]>=min&&a[key]<=max,at+'.appearance.'+key,'outside presentation bounds');if(a.fontFamily!==undefined)check(/^[a-zA-Z][a-zA-Z0-9 -]{0,99}$/.test(a.fontFamily),at+'.appearance.fontFamily','invalid font family');if(a.icon!==undefined){record(a.icon,at+'.appearance.icon',['paths','viewBox','name']);check(validVector(a.icon.paths)&&/^(0 0 24 24|0 0 960 960|0 -960 960 960)$/.test(a.icon.viewBox),at+'.appearance.icon','invalid icon geometry');label(a.icon.name,at+'.appearance.icon.name',80);}if(a.align!==undefined)choice(a.align,at+'.appearance.align',['left','center','right']);if(a.image!==undefined)check(assetPattern.test(a.image),at+'.appearance.image','expected local asset path');if(a.items!==undefined)list(a.items,at+'.appearance.items',0,40).forEach((v,i)=>label(v,at+'.appearance.items['+i+']',200));}
    if(entry.motion!==undefined){
      list(entry.motion,at+'.motion',0,8).forEach((track,index)=>{const where=at+'.motion['+index+']';record(track,where,['trigger','duration','easing','from','to']);choice(track.trigger,where+'.trigger',['enter','exit','hover','focus','press']);choice(track.easing,where+'.easing',['linear','ease-in','ease-out','ease-in-out']);check(Number.isFinite(track.duration)&&track.duration>=0&&track.duration<=2000,where+'.duration','duration must be 0..2000 ms');for(const side of ['from','to']){record(track[side],where+'.'+side,['opacity','x','y','scale','brightness']);for(const [key,value]of Object.entries(track[side])){const limits={opacity:[0,1],x:[-500,500],y:[-500,500],scale:[.1,3],brightness:[0,4]}[key];check(Number.isFinite(value)&&value>=limits[0]&&value<=limits[1],where+'.'+side+'.'+key,'value outside motion bounds');}}});
    }
    if (entry.material !== undefined) {
      const m=entry.material;
      record(m,at+'.material',['recipe','opacity','overlayText','radius','pixelLocked','strokePixels','strokeRelative','safety','textureScale','fitWidth','backgroundFitWidth','colorTile','background','gradient','hoverBrightness','selected','showLabel','badgeNew','badgeLock','badgeOwned','color','stroke','image','backgroundImage']);
      if(m.opacity!==undefined)check(Number.isFinite(m.opacity)&&m.opacity>=0&&m.opacity<=1,at+'.material.opacity','expected preview opacity in 0..1');
      if(m.overlayText!==undefined)check(typeof m.overlayText==='string'&&m.overlayText.length<=120,at+'.material.overlayText','expected text up to 120 characters');
      check(kind==='card' && m.recipe==='rounded-tile-v1',at+'.material','supported card recipe required');
      for(const [key,min,max] of [['radius',0,.6],['strokePixels',0,32],['strokeRelative',0,.5],['safety',0,1],['textureScale',0,2],['hoverBrightness',0,4]])check(Number.isFinite(m[key])&&m[key]>=min&&m[key]<=max,at+'.material.'+key,'value outside recipe bounds');
      for(const key of ['pixelLocked','fitWidth','backgroundFitWidth','colorTile','background','gradient','selected','showLabel','badgeNew','badgeLock','badgeOwned'])check(typeof m[key]==='boolean',at+'.material.'+key,'expected boolean');
      for(const key of ['color','stroke'])check(Array.isArray(m[key])&&m[key].length===3&&m[key].every(v=>Number.isFinite(v)&&v>=0&&v<=1),at+'.material.'+key,'expected linear RGB in 0..1');
      for(const key of ['image','backgroundImage'])if(m[key]!==undefined)check(typeof m[key]==='string'&&assetPattern.test(m[key]),at+'.material.'+key,'expected local assets image path');
    }
    if (entry.box !== undefined) {
      record(entry.box, at + '.box', ['x','y','width','height','hidden','locked','order']);
      check(!nested||kind!=='tabs',at+'.box','nested tab sets are unsupported');
      for (const key of ['x','y','width','height']) check(Number.isFinite(entry.box[key]) && entry.box[key] >= (key === 'width' || key === 'height' ? 8 : 0) && entry.box[key] <= 10000, at + '.box.' + key, 'expected bounded artboard units');
      for (const key of ['hidden','locked']) if (entry.box[key] !== undefined) check(typeof entry.box[key] === 'boolean', at + '.box.' + key, 'expected boolean');
      if (entry.box.order !== undefined) check(Number.isInteger(entry.box.order) && Math.abs(entry.box.order) <= 10000, at + '.box.order', 'expected bounded integer');
    }
    unique(allControls, entry, at);
    label(entry.label, at + '.label');
    if (entry.detail !== undefined) label(entry.detail, at + '.detail', 400);
    choice(kind, at + '.type', ['button', 'card', 'toggle', 'slider', 'dropdown', 'tabs', 'text', 'image', 'container', 'list', 'prompt', 'scene']);
    if (kind === 'tabs') {
      check(!nested && !hasTabs, at, 'one top-level tab set is allowed per screen');
      hasTabs = true;
      const tabs = new Map();
      list(entry.tabs, at + '.tabs', 2, 8).forEach((tab, tabIndex) => {
        const tabPath = at + '.tabs[' + tabIndex + ']';
        record(tab, tabPath, ['id', 'label', 'controls', 'icon']);
        if(tab.icon!==undefined)choice(tab.icon,tabPath+'.icon',['grid','circle','diamond','list']);
        unique(allControls, tab, tabPath);
        tabs.set(tab.id, tab);
        screenControls.add(tab.id);
        label(tab.label, tabPath + '.label');
        controls(tab.controls, tabPath + '.controls', context, true);
      });
      member(tabs, entry.initial, at + '.initial');
      return;
    }
    screenControls.add(entry.id);
    if (entry.art !== undefined) choice(entry.art, at + '.art', art);
    if (entry.tone !== undefined) choice(entry.tone, at + '.tone', ['primary', 'quiet']);
    if (entry.badge !== undefined) label(entry.badge, at + '.badge', 45);
    if (entry.disabled !== undefined) check(typeof entry.disabled === 'boolean', at + '.disabled', 'expected a boolean');
    if (entry.enabledWhen !== undefined) choice(entry.enabledWhen, at + '.enabledWhen', ['dirty', 'clean']);
    if (kind === 'button' || kind === 'card') {
      if (entry.disabled !== true || entry.action !== undefined) member(actions, entry.action, at + '.action');
    } else if(['toggle','slider','dropdown'].includes(kind)) {
      member(settings, entry.setting, at + '.setting');
      const expectedType = kind === 'toggle' ? 'boolean' : 'integer';
      check(settings.get(entry.setting).type === expectedType, at + '.setting', 'expected a ' + expectedType + ' setting');
      if(kind==='dropdown'){list(entry.options,at+'.options',2,20).forEach((value,index)=>label(value,at+'.options['+index+']',80));const setting=settings.get(entry.setting);check(setting.min===0&&setting.max===entry.options.length-1&&setting.step===1,at+'.setting','dropdown index range must match options');}
    }
  });
}

function reference(value, path, screenControls, live) {
  record(value, path, ['image', 'alt', 'width', 'height', 'evidence', 'hotspots']);
  const livePicture = live !== undefined && typeof value.image === 'string' && value.image.length <= 180 && livePicturePattern.test(value.image) &&
    value.image.startsWith('/live/' + live.project + '/thumb/');
  check(livePicture || (typeof value.image === 'string' && value.image.length <= 180 && assetPattern.test(value.image) &&
    value.image.startsWith('assets/') && value.image.trim() === value.image), path + '.image', 'expected a safe raster or SVG path under assets/');
  label(value.alt, path + '.alt');
  for (const dimension of ['width', 'height']) {
    const number = value[dimension];
    check(Number.isSafeInteger(number) && number > 0 && number <= 16384, path + '.' + dimension,
      'expected a positive pixel dimension up to 16384');
  }
  evidence(value.evidence, path + '.evidence');
  const seen = new Set();
  list(value.hotspots, path + '.hotspots', 0, 80).forEach((spot, index) => {
    const at = path + '.hotspots[' + index + ']';
    record(spot, at, ['control', 'x', 'y', 'w', 'h']);
    member(screenControls, spot.control, at + '.control');
    check(!seen.has(spot.control), at, 'duplicate hotspot control');
    seen.add(spot.control);
    check([spot.x, spot.y, spot.w, spot.h].every(Number.isFinite) &&
      spot.x >= 0 && spot.y >= 0 && spot.w > 0 && spot.h > 0 &&
      spot.x + spot.w <= 1 && spot.y + spot.h <= 1, at, 'expected normalized bounds inside the image');
  });
}

// Extension of a screen that is a live page of a project folder: the frame opens that page.
function liveScreen(value, path) {
  record(value, path, ['project', 'screen', 'defaultState', 'states', 'pattern']);
  identifier(value.project, path + '.project');
  identifier(value.screen, path + '.screen');
  const states = new Map();
  list(value.states, path + '.states', 1, 64).forEach((state, index) => {
    const at = path + '.states[' + index + ']';
    record(state, at, ['id', 'title']);
    unique(states, state, at);
    label(state.title, at + '.title');
  });
  member(states, value.defaultState, path + '.defaultState');
  if (Array.isArray(value.pattern)) list(value.pattern, path + '.pattern', 0, 8).forEach((item, index) => label(item, path + '.pattern[' + index + ']', 60));
  else if (value.pattern !== undefined) label(value.pattern, path + '.pattern', 60);
}

function readSpec(raw) {
  record(raw, 'spec', ['version', 'id', 'title', 'start', 'settings', 'actions', 'screens', 'viewport', 'theme', 'grids', 'scenes3d', 'inputs', 'authoring']);
  if(raw.inputs)validateInput(raw.inputs);
  if(raw.authoring && (typeof raw.authoring!=='object'||Array.isArray(raw.authoring)||JSON.stringify(raw.authoring).length>300000))throw Error('Invalid authoring metadata');
  check(raw.version === 1, 'spec.version', 'expected version 1');
  identifier(raw.id, 'spec.id');
  label(raw.title, 'spec.title');
  const presentation = validatePresentation(raw);
  if(Array.isArray(raw.screens)){validateGrids(raw);validateShowcases(raw);}
  const screens = new Map();
  const actions = new Map();
  const settings = new Map();
  const allControls = new Map();

  list(raw.settings, 'spec.settings', 0, 60).forEach((entry, index) => setting(entry, 'settings[' + index + ']', settings));
  list(raw.screens, 'spec.screens', 1, 60).forEach((entry, index) => {
    const at = 'screens[' + index + ']';
    record(entry, at, ['id', 'kind', 'title', 'description', 'evidence', 'initialFocus', 'back', 'pause', 'controls', 'reference',
      'layout', 'navigation', 'states', 'lane', 'previewPath', 'bindings', 'groups', 'grid', 'backdropScene', 'live']);
    unique(screens, entry, at);
    choice(entry.kind, at + '.kind', ['screen', 'menu', 'modal']);
    label(entry.title, at + '.title');
    label(entry.description, at + '.description', 400);
    evidence(entry.evidence, at + '.evidence');
    if (entry.live !== undefined) liveScreen(entry.live, at + '.live');
  });
  member(screens, raw.start, 'spec.start');
  check(screens.get(raw.start).kind === 'screen', 'spec.start', 'expected a root screen');
  check([...screens.values()].filter(screen => screen.kind === 'screen').length === 1, 'screens',
    'expected exactly one root screen');

  list(raw.actions, 'spec.actions', 0, 160).forEach((entry, index) => {
    const at = 'actions[' + index + ']';
    record(entry, at, ['id', 'rules', 'label']);
    unique(actions, entry, at);
    if (entry.label !== undefined) label(entry.label, at + '.label', 80);
    const conditions = new Set();
    const rules = list(entry.rules, at + '.rules', 1, 3);
    rules.forEach((rule, ruleIndex) => {
      const rulePath = at + '.rules[' + ruleIndex + ']';
      record(rule, rulePath, ['when', 'effects']);
      if (rule.when === undefined) {
        check(ruleIndex === rules.length - 1, rulePath, 'the default rule must be last');
      } else {
        choice(rule.when, rulePath + '.when', ['dirty', 'clean']);
        check(!conditions.has(rule.when), rulePath, 'duplicate guard');
        conditions.add(rule.when);
      }
      list(rule.effects, rulePath + '.effects', 1, 6).forEach((effect, effectIndex) => {
        const effectPath = rulePath + '.effects[' + effectIndex + ']';
        const hasTarget = effect?.type === 'push' || effect?.type === 'visit';
        const fields = hasTarget ? ['type', 'screen', 'context'] : ['type'];
        record(effect, effectPath, fields);
        choice(effect.type, effectPath + '.type', ['push', 'visit', 'pop', 'commit', 'discard']);
        if (hasTarget) {
          member(screens, effect.screen, effectPath + '.screen');
          if (effect.context !== undefined) label(effect.context, effectPath + '.context', 200);
          if (effect.type === 'push') check(screens.get(effect.screen).kind !== 'screen',
            effectPath + '.screen', 'cannot push the root screen');
        }
      });
    });
  });
  for (const screen of screens.values()) {
    const at = 'screen ' + screen.id;
    const screenControls = new Set();
    controls(screen.controls, at + '.controls', { actions, settings, allControls, screenControls });
    validateHierarchy(screen);
    for(const group of screen.groups??[])unique(allControls,group,at+'.groups');
    if (screen.initialFocus !== undefined || screen.controls.some(control=>['button','card','toggle','slider','dropdown','tabs'].includes(control.type))) {
      member(screenControls, screen.initialFocus, at + '.initialFocus');
    }
    if (screen.bindings !== undefined) {
      record(screen.bindings, at + '.bindings',
        ['activate', 'secondary', 'tertiary', 'view', 'previous-tab', 'next-tab', ...directions]);
      for (const [intent, action] of Object.entries(screen.bindings)) {
        member(actions, action, at + '.bindings.' + intent);
      }
    }
    validateScreenPreview(screen, screens, raw.start, at, screenControls);
    if (screen.back !== undefined) member(actions, screen.back, at + '.back');
    if (screen.pause !== undefined) member(actions, screen.pause, at + '.pause');
    if (screen.kind === 'modal') check(screen.back !== undefined, at + '.back', 'expected a Back action for a modal');
    if (screen.reference !== undefined) {
      check(screen.kind !== 'modal', at + '.reference', 'attach the capture to the underlying screen');
      reference(screen.reference, at + '.reference', screenControls, screen.live);
    }
  }
  return { scenes3d:raw.scenes3d??[], title: raw.title, start: raw.start, screens, actions, settings, ...presentation };
}

export function parseSpec(text) {
  if (new TextEncoder().encode(text).byteLength > MAX_SPEC_BYTES) {
    throw new Error('Spec exceeds the 1 MiB limit.');
  }
  return readSpec(JSON.parse(text));
}

