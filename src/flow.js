import { executeProjectCommand } from './commands.js';
import { screenInputs } from './input-domain.js';
import { showcasePoster } from './showcase-render.js';
import { mountShowcaseFactory } from './showcase-ui.js';
import { mountGridFactory } from './grid-view.js';
import { presetPreview, mountElementBrowser } from './element-browser.js';
import { exportHandoff } from './handoff.js';
import { routeCable, cablePath } from './routing.js';
import { exportScene, sceneInput } from './interchange.js';
import { reviewSceneImport, showSceneImportError } from './scene-review.js';
import { node, buildControlPreview } from './view.js';
import { referenceAsset, paletteEvidence } from './package-data.js';
import { componentRegistry } from './registry.js';
import { createArtboard } from './artboard.js';

function download(name,value){const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'})),link=node('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
const NS = 'http://www.w3.org/2000/svg';
const proposal = { status: 'proposed', method: 'source-review', note: 'User-authored flow connection; not observed game behavior.' };
function element(tag, attrs = {}, text) {
  const item = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) item.setAttribute(key, value);
  if (text !== undefined) item.textContent = text;
  return item;
}
function controls(screen) { return screen.controls.flatMap(item => item.type === 'tabs' ? item.tabs.flatMap(tab => tab.controls) : [item]); }
function callers(screen) {
  return [...controls(screen).filter(item => item.action).map(item => ({ token: 'control:' + item.id, label: item.label, action: item.action })),
    ...Object.entries(screen.bindings ?? {}).map(([key, action]) => ({ token: 'binding:' + key, label: key, action })),
    ...['back', 'pause'].filter(key => screen[key]).map(key => ({ token: key, label: key, action: screen[key] }))];
}
function assign(screen, token, action) {
  if (token.startsWith('control:')) controls(screen).find(item => item.id === token.slice(8)).action = action;
  else if (token.startsWith('binding:')) screen.bindings[token.slice(8)] = action;
  else screen[token] = action;
}
function unique(prefix, ids) { let i = 1; while (ids.includes(prefix + i)) i++; return prefix + i; }
function routes(raw, source) {
  const result = [];
  for (const screen of raw.screens.filter(item => !source || item.id === source)) {
    for (const caller of callers(screen)) {
      const action = raw.actions.find(item => item.id === caller.action);
      action.rules.forEach((rule, ri) => rule.effects.forEach((effect, ei) => {
        if (effect.screen) result.push({ source: screen.id, caller, ri, ei, effect, label: caller.label + (!caller.token.startsWith('control:') && action.label ? ' · ' + action.label : '') + (rule.when ? ' · ' + rule.when : '') });
      }));
    }
  }
  return result;
}


// liveCanvas (optional): host of live screens. A live frame opens the live page of its project instead of the proposal editor.
export function createFlow({ editor, preview, editScreen, liveCanvas = null }) {
  const $ = id => document.getElementById(id);
  const host = $('flow-canvas');
  const live = document.querySelector('.viewport-wrap');
  const properties = $('edit-pane');
  const inputs = $('inspector-pane');
  let selection = new Set(), wireTick = null;
  const laneExpansion=new Map();
  const laneKey=(project,lane)=>JSON.stringify([project,lane]);
  let inputDetails=true;const inputToggle=node('button','','Hide input summaries');inputToggle.id='canvas-input-summary-toggle';inputToggle.onclick=()=>{inputDetails=!inputDetails;inputToggle.textContent=inputDetails?'Hide input summaries':'Show input summaries';draw();};document.getElementById('canvas-connections').parentElement.append(inputToggle);
  let selected = null, selectedRoute = '', snapshot, positions = {}, world, wires;
  let view = { x: 36, y: 36, scale: .72 }, entered = false, playing = false, focused = false, previousView;
  let cancelFrame = null, cancelPan = null, lastChoice = null;
  let space = false, cableMode = 'selected', wireDrag = null, dragging = false, suppressClickUntil = 0;
  let cablePrefs = { incoming: true, outgoing: true, bundle: true, colors: false };
  let liveCurrent = null, liveSmall = true, liveSelected;
  try { const saved = JSON.parse(localStorage.getItem('turboui.cables.v1') ?? 'null'); if (saved) { for (const name of Object.keys(cablePrefs)) if (typeof saved[name] === 'boolean') cablePrefs[name] = saved[name]; if (['selected','all','hidden'].includes(saved.mode)) cableMode = saved.mode; } } catch { /* File-origin storage may be unavailable; session preferences still work. */ }
  function saveCablePrefs() { try { localStorage.setItem('turboui.cables.v1', JSON.stringify({ ...cablePrefs, mode: cableMode })); } catch {} }
  function cableKind(route) { const out = selection.has(route.source), into = selection.has(route.effect.screen); return out && into ? 'both' : out ? 'out' : into ? 'in' : 'other'; }
  function openRoute(route) { if (entered && selected !== route.source && !exitContents()) return; selected = route.source; selection = new Set([selected]); selectedRoute = key(route); $('bundle-panel').hidden = true; draw(); showForm(); $('route-panel').hidden = false; }
  function showBundle(items) {
    const list = $('bundle-routes'); list.replaceChildren();
    $('bundle-heading').textContent = items.length + ' route' + (items.length === 1 ? '' : 's') + ' · ' + items[0].source + ' → ' + items[0].effect.screen;
    for (const route of items) { const button = node('button', '', route.label); button.type = 'button'; button.addEventListener('click', () => openRoute(route)); list.append(button); }
    $('bundle-panel').hidden = false;
  }
  const frameWidth = () => focused ? 960 : 480;
  const message = text => { $('flow-message').textContent = text; $('canvas-feedback').textContent = text; };
  const artboard = createArtboard(editor, id => { properties.hidden = false; if (id) editor.focusControl(id); fitFocused(); }, message);
  let editReturn = null, editView = null;
  const option = (value, text) => { const item = node('option', '', text); item.value = value; return item; };
  function coordinate(event) {
    const rect = host.getBoundingClientRect();
    return { x: (event.clientX - rect.left - view.x) / view.scale, y: (event.clientY - rect.top - view.y) / view.scale };
  }
  function setView() {
    if (world) world.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.scale})`;
    host.dataset.detail = view.scale < .38 ? 'far' : 'near';
    // A frame narrower than about 420 screen pixels shows the 384 px picture: many full pictures are slow to decode.
    host.style.setProperty('--canvas-scale', view.scale);
    const small = 480 * view.scale < 420; if (small !== liveSmall) { liveSmall = small; for (const image of host.querySelectorAll('img[data-live-src]')) image.src = image.dataset.liveSrc + (small ? '?w=384' : ''); }
    artboard.refreshGrid();
    $('canvas-zoom').textContent = Math.round(view.scale * 100) + '%';
  }
  function zoom(factor, clientX, clientY) {
    const box = host.getBoundingClientRect();
    const x = clientX === undefined ? box.width / 2 : clientX - box.left;
    const y = clientY === undefined ? box.height / 2 : clientY - box.top;
    const scale = Math.max(.08, Math.min(2.5, view.scale * factor));
    view.x = x - (x - view.x) * scale / view.scale;
    view.y = y - (y - view.y) * scale / view.scale;
    view.scale = scale; setView();
  }
  function focusFrame(id, scale = .95) {
    const point = positions[id]; if (!point) return;
    const width = id === selected ? frameWidth() : 480;
    view.scale = scale;
    view.x = Math.max(20, (host.clientWidth - width * scale) / 2) - point.x * scale;
    view.y = 90 - point.y * scale; setView();
  }
  function fit(ids) {
    if (entered) { fitFocused(); return; }
    const values = ids?.length ? ids.map(id => positions[id]).filter(Boolean) : Object.values(positions); if (!values.length) return;
    const left = Math.min(...values.map(p => p.x)), top = Math.min(...values.map(p => p.y));
    const width = Math.max(...values.map(p => p.x)) + (focused ? 1020 : 540) - left, height = Math.max(...values.map(p => p.y)) + (focused ? 650 : 380) - top;
    const scale = Math.min(1, (host.clientWidth - 80) / width, (host.clientHeight - 100) / height);
    view = { x: 40 - left * scale, y: 60 - top * scale, scale: Math.max(.08, scale) }; setView();
  }
  function portItems(screen) {
    const actual = routes(snapshot.working, screen.id);
    const unassigned = controls(screen).filter(control => ['button', 'card'].includes(control.type) && !control.action).map(control => ({ source: screen.id, caller: { token: 'control:' + control.id, label: control.label }, label: control.label, unassigned: true }));
    return [...actual, ...unassigned];
  }
  function sourcePoint(route) {
    const at = positions[route.source], source = snapshot.working.screens.find(screen => screen.id === route.source);
    const index = portItems(source).findIndex(item => item.caller.token === route.caller.token && item.ri === route.ri && item.ei === route.ei);
    const width = route.source === selected ? frameWidth() : 480;
    return { x: at.x + width + 10, y: at.y + 56 + Math.max(0, index) * 26 };
  }
  function cable(a, b) { const curve = Math.max(60, Math.abs(b.x - a.x) * .42); return `M${a.x} ${a.y} C${a.x + curve} ${a.y},${b.x - curve} ${b.y},${b.x} ${b.y}`; }
  function scheduleWires() { if (wireTick === null) wireTick = requestAnimationFrame(() => { wireTick = null; drawWires(); }); }
  function drawWires() {
    if (!wires || !snapshot) return;
    if (entered) { wires.replaceChildren(); return; }
    wires.replaceChildren();
    if (cableMode === 'hidden') return;
    const defs = element('defs');
    for (const kind of ['in','out','both','other']) {
      const marker = element('marker', { id: 'arrow-' + kind, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto', markerUnits: 'userSpaceOnUse' });
      marker.append(element('path', { d: 'M0 0 L8 4 L0 8 Z', fill: cablePrefs.colors ? ({ in:'#9caec4',out:'#b9a9c2',both:'#c2c2c2',other:'#777' })[kind] : '#999' })); defs.append(marker);
    }
    wires.append(defs);
    const visible = routes(snapshot.working).filter(route => {
      const kind = cableKind(route);
      if (kind === 'other') return cableMode === 'all';
      return (selection.has(route.source) && cablePrefs.outgoing) || (selection.has(route.effect.screen) && cablePrefs.incoming);
    });
    const pairs = new Map();
    for (const route of visible) {
      const id = cablePrefs.bundle ? JSON.stringify([route.source,route.effect.screen]) : key(route);
      if (!pairs.has(id)) pairs.set(id, []); pairs.get(id).push(route);
    }
    const ratio=(snapshot.working.viewport?.width??1920)/(snapshot.working.viewport?.height??1080);
    const obstacles=Object.values(positions).map(point=>({...point,width:480,height:36+480/ratio+(snapshot.working.inputs&&inputDetails?46:0)}));
    for (const items of pairs.values()) {
      const route = items[0], target = positions[route.effect.screen], at = positions[route.source]; if (!target || !at) continue;
      const kind = cableKind(route), width = route.source === selected ? frameWidth() : 480;
      const back = target.x <= at.x, a = cablePrefs.bundle ? { x: at.x + width + 10, y: at.y + 56 } : sourcePoint(route);
      const b = { x: target.x - 6, y: target.y + (back ? 80 : 100) };
      const className = 'spatial-cable cable-' + kind + (cablePrefs.colors ? ' tinted' : '');
      const from=back?{x:at.x-10,y:at.y+80}:a,to=back?{x:target.x+480+10,y:target.y+56}:b;
      const points=routeCable(from,to,obstacles,back);
      const pathData=points?cablePath(points):`M${from.x} ${from.y} h${back?-16:16} M${to.x+(back?16:-16)} ${to.y} H${to.x}`;
      const group = element('g', { class: className + (back ? ' return-cable' : '') + (items.some(item => key(item) === selectedRoute) ? ' chosen' : ''), tabindex:0, role:'button', 'aria-label': items.length + ' routes from ' + route.source + ' to ' + route.effect.screen + '. Enter to choose a route.' });
      group.append(element('path', { d:pathData, class:'cable-hit', 'vector-effect':'non-scaling-stroke' }));
      group.append(element('path', { d:pathData, 'vector-effect':'non-scaling-stroke', 'marker-end':'url(#arrow-' + kind + ')' }));
      const labelPoint=points?.[Math.floor(points.length/2)]??from,labelX=labelPoint.x+8,labelY=labelPoint.y-10;
      if(!points)group.append(element('text',{class:'bundle-count',x:labelX,y:labelY},'Route stub · open details'));
      if (points && items.length > 1) group.append(element('text', { class:'bundle-count', x:labelX, y:labelY }, '×' + items.length));
      items.forEach((item,index) => group.append(element('text', { class:'route-detail', x:labelX, y:labelY + (index+1)*18 }, item.label.slice(0,65))));
      group.append(element('title', {}, (points?'':'No bounded cable found for this frame layout. Routes remain available here.\n')+items.map(item => item.label).join('\n')));
      group.addEventListener('click', () => showBundle(items));
      group.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); showBundle(items); } });
      wires.append(group);
    }
  }
  function clickFrame(id, event) {
    if (entered) return; // Runtime navigation can detach the clicked target before this old frame receives bubbling click.
    if (performance.now() < suppressClickUntil) return;
    if (event?.shiftKey && !entered) { if (selection.has(id)) selection.delete(id); else selection.add(id); selected = selection.has(id) ? id : [...selection].at(-1) ?? null; selectedRoute = ''; draw(); message(selection.size + ' frames selected · drag to move together · Fit selection to frame them.'); return; }
    const double = lastChoice?.id === id && performance.now() - lastChoice.time < 350;
    lastChoice = { id, time: performance.now() };
    if (chooseFrame(id) && double && !entered) enterContents();
  }
  function chooseFrame(id) {
    if (id === selected) return true;
    if (entered && !exitContents()) return false;
    selected = id; selection = new Set([id]); selectedRoute = ''; $('route-panel').hidden = true; showForm(); draw(); return true;
  }
  function enterContents(play = false) {
    if (!selected) { message('Select a screen frame first.'); return; }
    const liveScreen = liveCanvas && editor.snapshot()?.working.screens.find(item => item.id === selected);
    if (liveScreen?.live && liveCanvas.handles(liveScreen)) { liveCanvas.open(selected, play); return; }
    if (play && !editor.close()) return;
    if (!play && !editor.open(selected)) return;
    if (!entered) { previousView = { ...view }; editReturn = selected; }
    if (play) editView = { ...view };
    entered = true; focused = true; playing = play; $('restart').hidden = !play;
    properties.hidden = true; $('active-view-tools').hidden = false;
    $('canvas-palette').hidden = true;
    if(!play)document.dispatchEvent(new CustomEvent('turboui-panel',{detail:'screens'}));
    $('canvas-exit').hidden = false;
    $('canvas-play').setAttribute('aria-pressed', String(play));
    $('canvas-edit').setAttribute('aria-pressed', String(!play));
    if (play) { artboard.close(); preview(selected);  } else { editScreen(selected);  }
    draw(); fitFocused();
    if (play) $('focus-flow').click();
    message(play ? 'Play captures input inside this frame. Escape releases input.' : 'Editing proposed components. Captured pixels are immutable.');
  }
  function exitContents() {
    if (playing && editReturn) { selected = editReturn; selection = new Set([selected]); playing = false; $('restart').hidden = true; $('canvas-play').setAttribute('aria-pressed','false'); $('canvas-edit').setAttribute('aria-pressed','true'); editor.open(selected); editScreen(selected);document.dispatchEvent(new CustomEvent('turboui-panel',{detail:'screens'}));draw(); if(editView){view=editView;setView();}else fitFocused(); message('Returned to authored layers.'); return true; }
    if (!editor.close()) return false;
    artboard.close(); editReturn = null;
    entered = false; playing = false; $('restart').hidden = true; $('active-view-tools').hidden = true; live.remove(); properties.hidden = true; inputs.hidden = true;
    $('canvas-palette').hidden = true; $('canvas-exit').hidden = true;
    $('canvas-play').setAttribute('aria-pressed', 'false'); $('canvas-edit').setAttribute('aria-pressed', 'false');
    if (focused) { focused = false; if (previousView) view = previousView; }
    draw(); message('Frame selection. Drag a header to arrange; double-click to edit proposed contents.'); return true;
  }
  function fitFocused() { if (!selected || !entered) return; const width = frameWidth(), height = width * (snapshot.working.viewport?.height ?? 1080) / (snapshot.working.viewport?.width ?? 1920); const point = positions[selected]; const left = 24, right = 24; const available = Math.max(160,host.clientWidth-left-right); view.scale = Math.max(.1,Math.min(1.6,available/width,(host.clientHeight-100)/height)); view.x = left+(available-width*view.scale)/2-point.x*view.scale; view.y = 36-point.y*view.scale; setView(); }
  function mountRuntime() {
    if (!entered || !selected) { live.remove(); return; }
    const frame = [...host.querySelectorAll('.screen-frame')].find(item => item.dataset.screen === selected);
    if (!frame) return;
    const body = frame.querySelector('.frame-body');
    if (!playing) { const raw=editor.snapshot().working; artboard.render(body,raw.screens.find(item=>item.id===selected),raw); return; }
    body.replaceChildren(live);
    frame.classList.add('entered'); frame.dataset.playing = String(playing);
    live.hidden = false;
  }
  function thumbnail(screen) {
    const body = node('div', 'frame-body');
    if (screen.live && liveCanvas && screen.reference) {
      const image = node('img', 'frame-capture'); image.dataset.liveSrc = screen.reference.image; image.src = screen.reference.image + (liveSmall ? '?w=384' : ''); image.alt = screen.reference.alt;
      image.decoding = 'async'; image.draggable = false;
      image.addEventListener('error', () => { image.hidden = true; body.append(node('p', 'frame-missing', 'No golden picture for the default state yet. Run the golden job.')); }, { once: true });
      body.append(image);
    } else if (screen.reference) {
      const image = node('img', 'frame-capture'); image.src = referenceAsset(screen.reference.image) ?? ''; image.alt = screen.reference.alt;
      image.loading = 'lazy'; image.draggable = false;
      image.addEventListener('error', () => { image.hidden = true; body.append(node('p', 'frame-missing', 'Reference unavailable. Reconnect the original images.')); }, { once: true });
      body.append(image);
    } else if(controls(screen).some(c=>c.box)){
      const raw=snapshot.working,vp=raw.viewport??{width:1920,height:1080},paper=node('div','frame-composition');paper.style.width=vp.width+'px';paper.style.height=vp.height+'px';paper.style.transform='scale('+480/vp.width+')';
      for(const c of controls(screen).filter(c=>c.box&&!c.box.hidden)){const item=buildControlPreview(c,raw,'styled');Object.assign(item.style,{position:'absolute',left:c.box.x+'px',top:c.box.y+'px',width:c.box.width+'px',height:c.box.height+'px',margin:'0',zIndex:String(c.box.order??0)});paper.append(item);}body.append(paper);
    } else {
      const paper = node('div', 'frame-wireframe'); paper.append(node('h3', '', screen.title));
      paper.append(node('p', '', screen.description));
      const items = controls(screen).slice(0, 8);
      for (const control of items) paper.append(node('div', 'thumbnail-control', control.label + (control.type === 'toggle' ? '  On / Off' : control.type === 'slider' ? '  ───' : '')));
      if (!items.length) paper.append(node('p', 'thumbnail-empty', 'Proposed menu · enter to add components'));
      body.append(paper);
    }
    const poster=screen.backdropScene&&showcasePoster(rawSceneId(screen));if(poster){const image=node('img','frame-capture');image.src=poster;image.alt='Last authored 3D preview';body.replaceChildren(image);}return body;
  }
  function rawSceneId(screen){return screen.backdropScene;}
  function connectPort(port, destination) {
    editor.change(raw => {
      const screen = raw.screens.find(item => item.id === port.source);
      const id = unique('edit.route-', raw.actions.map(item => item.id));
      if (port.unassigned) {
        const control = controls(screen).find(item => item.id === port.caller.token.slice(8));
        raw.actions.push({ id, label: control.label, rules: [{ effects: [{ type: 'visit', screen: destination }] }] });
        control.action = id; control.disabled = false;
      } else {
        const action = JSON.parse(JSON.stringify(raw.actions.find(item => item.id === port.caller.action)));
        action.id = id; action.rules[port.ri].effects[port.ei].screen = destination;
        raw.actions.push(action); assign(screen, port.caller.token, id);
      }
      screen.evidence = { ...proposal };
    }, port.source);
    message('Proposed connection applied. Other callers and guarded effects are preserved.');
  }
  function startWire(event, port) {
    if (event.button !== 0 || playing) return;
    event.preventDefault(); event.stopPropagation();
    const expectedRevision = snapshot.revision;
    const source = sourcePoint(port); const path = element('path', { class: 'wire-gesture', d: cable(source, coordinate(event)), 'vector-effect': 'non-scaling-stroke' });
    wires.append(path); wireDrag = { path, port };
    let moved = false;
    const clearTarget = () => { for (const item of host.querySelectorAll('.wire-target')) item.classList.remove('wire-target'); };
    const move = e => {
      if (Math.abs(e.clientX - event.clientX) + Math.abs(e.clientY - event.clientY) > 6) moved = true;
      path.setAttribute('d', cable(source, coordinate(e))); clearTarget();
      document.elementFromPoint(e.clientX, e.clientY)?.closest('.screen-frame')?.classList.add('wire-target');
    };
    const end = e => {
      document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', end); document.removeEventListener('pointercancel', cancel);
      clearTarget(); path.remove(); if (!wireDrag) return; wireDrag = null;
      if (!moved) return;
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest('.screen-frame');
      if (!target) { message('Connection cancelled; no destination frame.'); return; }
      try { if (editor.snapshot().revision !== expectedRevision) throw new Error('Project changed during wiring. Start the connection again.'); connectPort(port, target.dataset.screen); } catch (error) { message('Connection not applied: ' + error.message); }
    };
    const cancel = () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', end); document.removeEventListener('pointercancel', cancel); clearTarget(); path.remove(); wireDrag = null; };
    wireDrag.cancel = cancel; document.addEventListener('pointermove', move); document.addEventListener('pointerup', end); document.addEventListener('pointercancel', cancel);
  }
  function addBrick(type) {
    if(playing&&!exitContents())return;if(!selected&&!chooseFrame(snapshot.working.start))return;if(!entered)enterContents();
    artboard.add(type);
  }

  function draw() {
    snapshot = editor.snapshot(); if (!snapshot) return;
    const raw = snapshot.working;
    if (selected && !raw.screens.some(screen => screen.id === selected)) { selected = null; entered = false; playing = false; }
    $('bundle-panel').hidden = true;
    live.remove(); positions = {};
    for (const id of [...selection]) if (!raw.screens.some(screen => screen.id === id)) selection.delete(id);
    raw.screens.forEach((screen, index) => positions[screen.id] = Object.hasOwn(snapshot.editor.positions, screen.id) ? { ...snapshot.editor.positions[screen.id] } : { x: 0, y: index * 360 });
    world = node('div', 'spatial-world');
    wires = element('svg', { class: 'spatial-wires', width: 1, height: 1, 'aria-label': 'Navigation connections' });
    // A live project has many frames: a box per group (lane) behind its frames keeps the groups apart at far zoom.
    if (liveCanvas && !entered && raw.screens.some(screen => screen.live)) for (const lane of new Set(raw.screens.map(screen => screen.lane ?? ''))) {
      const points = raw.screens.filter(screen => (screen.lane ?? '') === lane).map(screen => positions[screen.id]), left = Math.min(...points.map(p => p.x)) - 16, top = Math.min(...points.map(p => p.y)) - 16;
      const box = node('div', 'live-lane'); box.setAttribute('aria-hidden', 'true'); Object.assign(box.style, { left: left + 'px', top: top + 'px', width: Math.max(...points.map(p => p.x)) + 496 - left + 'px', height: Math.max(...points.map(p => p.y)) + 326 - top + 'px' });
      box.append(node('span', 'live-lane-title', lane || 'Screens')); world.append(box);
    }
    world.append(wires);
    for (const screen of raw.screens) {
      if (entered && screen.id !== selected) continue;
      const at = positions[screen.id], frame = node('section', 'screen-frame'); frame.dataset.screen = screen.id;
      frame.style.left = at.x + 'px'; frame.style.top = at.y + 'px'; frame.style.width = (screen.id === selected ? frameWidth() : 480) + 'px';
      frame.style.setProperty('--frame-ratio', (raw.viewport?.width ?? 1920) / (raw.viewport?.height ?? 1080));
      frame.classList.toggle('selected', selection.has(screen.id));
      const header = node('header', 'frame-handle'); const title = node('button', 'frame-title', screen.title); title.type = 'button';
      header.addEventListener('click', event => { if (!entered) clickFrame(screen.id, event); }); header.addEventListener('dblclick', () => { if (performance.now() >= suppressClickUntil && !entered && chooseFrame(screen.id)) enterContents(); });
      header.append(title, node('span', 'frame-kind', screen.live ? 'Live' : screen.reference ? (screen.evidence.status === 'proposed' ? 'Proposal · reference retained' : 'Capture') : 'Proposal')); frame.append(header, thumbnail(screen));
      if (screen.live && liveCanvas) { const badges = node('div', 'live-badges'); for (const badge of liveCanvas.badges(screen)) { const item = node('span', 'live-badge', badge.text); item.dataset.kind = badge.kind; item.title = badge.title; badges.append(item); } frame.append(badges); frame.classList.add('is-live'); frame.classList.toggle('live-current', screen.id === liveCurrent); }
      if(raw.inputs&&inputDetails&&(!entered||playing)){const resolved=screenInputs(raw.inputs,screen.id),panel=node('div','frame-input-summary');panel.textContent=(playing?resolved.contexts.map(c=>c.context).join(', '):resolved.contexts.length+' contexts')+' · '+resolved.keys.map(k=>k.key).join('/')+' · '+resolved.conflicts.length+' findings'+(resolved.warnings.length?' · '+resolved.warnings.join(', '):'');const inspect=node('button','','Inputs');inspect.onclick=e=>{e.stopPropagation();document.dispatchEvent(new CustomEvent('turboux-workspace',{detail:'Inputs'}));};panel.append(inspect);frame.append(panel);}

      if (screen.id === selected && !entered) {
        const notice = node('div', 'frame-provenance', entered ? (playing ? 'PLAY · Escape releases input' : 'PROPOSED UI · original capture unchanged') : 'Shift-click to select more · Drag to move · Double-click to edit'); frame.append(notice);
        const ports = node('div', 'frame-ports');
        for (const port of portItems(screen)) {
          const item = node('button', 'action-port', port.label); item.type = 'button'; item.title = port.unassigned ? 'Unassigned proposed button. Drag to a destination frame.' : 'Drag to repoint this action, or use Connections.';
          item.setAttribute('aria-label', item.title + ' ' + port.label);
          item.addEventListener('pointerdown', event => startWire(event, port));
          item.addEventListener('click', () => { if (port.unassigned) { message('Unassigned button: drag its port to a frame, or assign Destination in its component properties.'); editor.focusControl(port.caller.token.slice(8)); } else { selectedRoute = key(port); showForm(); $('route-panel').hidden = false; } });
          ports.append(item);
        }
        frame.append(ports);
      }
      frame.addEventListener('click', event => { if (entered) return; if (!event.target.closest('.action-port, .viewport-wrap, .frame-handle')) clickFrame(screen.id, event); });
      frame.addEventListener('dblclick', event => { if (performance.now() >= suppressClickUntil && !entered && !event.target.closest('.viewport-wrap, .action-port, .frame-handle') && chooseFrame(screen.id)) enterContents(); });
      const beginDrag = event => {
        if (event.button !== 0 || entered || space || event.shiftKey) return;
        if (entered && screen.id !== selected) return;
        const ids = selection.has(screen.id) ? [...selection] : [screen.id];
        const originals = Object.fromEntries(ids.map(id => [id, { ...positions[id] }]));
        const start = coordinate(event); let moved = false;
        header.setPointerCapture(event.pointerId); dragging = true;
        const paint = () => { for (const item of host.querySelectorAll('.screen-frame')) if (ids.includes(item.dataset.screen)) { const point = positions[item.dataset.screen]; item.style.left = point.x + 'px'; item.style.top = point.y + 'px'; item.classList.toggle('dragging', moved); item.classList.toggle('selected', selection.has(item.dataset.screen)); } scheduleWires(); };
        const move = e => {
          const now = coordinate(e); let dx = now.x - start.x, dy = now.y - start.y;
          if (Math.abs(dx) + Math.abs(dy) < 3 && !moved) return;
          moved = true; selection = new Set(ids); selected = screen.id;
          if (!e.altKey) { dx = Math.round(dx / 8) * 8; dy = Math.round(dy / 8) * 8; }
          for (const id of ids) positions[id] = { x: originals[id].x + dx, y: originals[id].y + dy };
          paint();
        };
        const cleanup = () => { header.removeEventListener('pointermove', move); header.removeEventListener('pointerup', finish); header.removeEventListener('pointercancel', cancel); dragging = false; cancelFrame = null; for (const item of host.querySelectorAll('.dragging')) item.classList.remove('dragging'); };
        const finish = () => { if (moved) { suppressClickUntil = performance.now() + 400; lastChoice = null; } cleanup(); if (moved) { try { editor.positions(Object.fromEntries(ids.map(id => [id, positions[id]]))); message(ids.length + ' frame' + (ids.length === 1 ? '' : 's') + ' moved. Manual layout saved in project; Undo restores it.'); } catch (error) { message(error.message); draw(); } } };
        const cancel = () => { for (const id of ids) positions[id] = originals[id]; moved = false; paint(); cleanup(); };
        cancelFrame = cancel;
        header.addEventListener('pointermove', move); header.addEventListener('pointerup', finish); header.addEventListener('pointercancel', cancel);
      };
      header.addEventListener('pointerdown', beginDrag);
      frame.addEventListener('pointerdown', event => { if (!entered && selection.has(screen.id) && event.target.closest('.frame-body')) beginDrag(event); });
      // Only the authored artboard accepts palette drops; its handler preserves document coordinates.
      // Frame headers and macro thumbnails are not insertion targets.
      frame.addEventListener('dragover',event=>{if(event.dataTransfer.types.includes('application/x-turboux-state'))event.preventDefault();});
      frame.addEventListener('drop',event=>{const state=event.dataTransfer.getData('application/x-turboux-state');if(!state)return;event.preventDefault();event.stopPropagation();editor.dispatch({type:'input.screen.link',expectedRevision:editor.snapshot().revision,origin:'human',summary:'Link input state from canvas card',payload:{screen:screen.id,state,role:'base'}});});
      world.append(frame);
    }
    host.replaceChildren(world); drawWires(); setView(); mountRuntime();
    const single = selection.size === 1 ? selected : null; if (liveCanvas && single !== liveSelected) { liveSelected = single; liveCanvas.selected(single); }
    if (selected) showForm();
    const currentSearch = $('canvas-search').value;
    $('canvas-screen-list').replaceChildren(option('', 'Find a screen…'), ...raw.screens.filter(screen => screen.title.toLowerCase().includes(currentSearch.toLowerCase())).map(screen => option(screen.id, screen.title)));
    if (selected) $('canvas-screen-list').value = selected;
    for(const id of ['canvas-edit','canvas-play','canvas-properties','canvas-inputs']){$(id).disabled=!selected;$(id).title=selected?'Open '+$(id).textContent.trim()+' for selected screen':'Select a screen first';}
    $('canvas-macro').disabled=!entered;$('canvas-macro').title=entered?'Return to screen canvas':'Already in Canvas mode';
    drawScreenTree();
    let stateLane=$('input-state-lane');if(stateLane)stateLane.remove();
    if(raw.inputs){stateLane=node('details');stateLane.id='input-state-lane';stateLane.append(node('summary','','Unlinked input states'));for(const state of raw.inputs.states.filter(s=>!raw.inputs.screens?.some(screen=>screen.states.some(ref=>ref.state===s.id)))){const card=node('div','ux-state-card',state.label??state.id);card.draggable=true;card.title='Drag onto a screen to propose a base-state link';card.ondragstart=e=>e.dataTransfer.setData('application/x-turboux-state',state.id);card.append(node('small','',state.contexts.length+' contexts · '+(state.evidence?.status??'imported')));stateLane.append(card);}$('shell-left').append(stateLane);}

    $('canvas-macro').setAttribute('aria-pressed',String(!entered));$('canvas-edit').setAttribute('aria-pressed',String(entered&&!playing));$('canvas-play').setAttribute('aria-pressed',String(playing));host.dataset.mode=playing?'play':entered?'edit':'canvas'; if($('unplaced-actions')&&!playing)$('unplaced-actions').hidden=true;
  }

  function screenLanes(){return document.body.hasAttribute('data-empty')?[]:[...new Set(snapshot?.working.screens.map(screen=>screen.lane??'Screens')??[])].map(name=>({name,expanded:laneExpansion.get(laneKey(snapshot.working.id,name))??true}));}
  function setScreenLanes(changes){
    const names=new Set(screenLanes().map(lane=>lane.name));
    if(!names.size)throw Error('Open a project before changing screen groups.');
    for(const change of changes)if(!names.has(change.name)||typeof change.expanded!=='boolean')throw Error('Unknown screen group; inspect the current lane names.');
    for(const change of changes)laneExpansion.set(laneKey(snapshot.working.id,change.name),change.expanded);
    drawScreenTree();
  }
  function drawScreenTree(){
    const raw=snapshot.working,query=$('canvas-search').value.toLowerCase(),tree=$('screen-tree');tree.replaceChildren();
    for(const lane of [...new Set(raw.screens.map(screen=>screen.lane??'Screens'))]){const group=node('details');group.dataset.lane=lane;group.open=laneExpansion.get(laneKey(raw.id,lane))??true;group.addEventListener('toggle',()=>{if(group.isConnected)laneExpansion.set(laneKey(raw.id,lane),group.open);});group.append(node('summary','',lane));for(const screen of raw.screens.filter(s=>(s.lane??'Screens')===lane&&(s.title+' '+s.id).toLowerCase().includes(query))){const button=node('button','',screen.title);button.type='button';button.append(node('small','',screen.id));button.setAttribute('aria-current',String(screen.id===selected));button.onclick=()=>{if(entered){if(playing)exitContents();if(!exitContents())return;}if(chooseFrame(screen.id)){focusFrame(screen.id);if(!$('screen-picker').closest('.shell-left'))$('screen-picker').open=false;}};group.append(button);}if(group.children.length>1)tree.append(group);}
  }
  function key(route) { return JSON.stringify([route.source, route.caller.token, route.ri, route.ei]); }
  function showForm() {
    if (!snapshot) return;
    const raw = snapshot.working;
    selected ??= raw.start;
    if (!raw.screens.some(item => item.id === selected)) selected = raw.start;
    $('flow-source').replaceChildren(...raw.screens.map(screen => option(screen.id, screen.title)));
    $('flow-source').value = selected;
    const outgoing = routes(raw, selected);
    $('flow-route').replaceChildren(option('', 'New connection'), ...outgoing.map(route => option(key(route), route.label + ' → ' + (raw.screens.find(item => item.id === route.effect.screen)?.title ?? 'Unknown'))));
    if (!outgoing.some(route => key(route) === selectedRoute)) selectedRoute = '';
    $('flow-route').value = selectedRoute;
    const route = outgoing.find(item => key(item) === selectedRoute);
    $('flow-target').replaceChildren(option('', 'Choose destination'), ...raw.screens.map(screen => option(screen.id, screen.title)));
    $('flow-target').value = route?.effect.screen ?? '';
    $('flow-label').value = route ? (route.caller.token.startsWith('control:') ? route.caller.label : raw.actions.find(item => item.id === route.caller.action).label ?? route.caller.label) : '';
    $('flow-label').disabled = false;
    $('flow-delete-route').disabled = !route;
    $('flow-save-route').textContent = route ? 'Update route' : 'Connect screens';
    const screen = raw.screens.find(item => item.id === selected);
    const unknown = controls(screen).filter(item => item.disabled && !item.action);
    $('flow-unknown').textContent = unknown.length ? 'Unobserved destinations: ' + unknown.map(item => item.label).join(', ') + '. These have no graph edge.' : 'Only modeled destinations are drawn. Uncaptured internal states are not inferred. ' + (screen.evidence.note.includes('Unreplayed:') ? screen.evidence.note : '');
  }

  $('flow-source').addEventListener('change', event => { if (chooseFrame(event.target.value)) { focusFrame(event.target.value); $('route-panel').hidden = false; } });
  $('flow-route').addEventListener('change', event => { selectedRoute = event.target.value; showForm(); drawWires(); });
  $('flow-fit').addEventListener('click', () => fit());
  $('fit-selection').addEventListener('click', () => { if (selection.size) fit([...selection]); });
  $('arrange-frames').addEventListener('click', () => { if (!snapshot) return; if (!window.confirm('Replace the current manual arrangement with best-effort navigation order? This is undoable.')) return; editor.arrange(); selected = snapshot.working.start; selection = new Set([selected]); draw(); focusFrame(selected, .8); message('Arranged by known forward navigation. Branch lanes are not a chronological history.'); }); $('flow-zoom-in').addEventListener('click', () => zoom(1.25)); $('flow-zoom-out').addEventListener('click', () => zoom(.8));
  $('flow-add-screen').addEventListener('click', () => { const id = editor.addScreen(); if (id) { selected = id; selection = new Set([id]); draw(); focusFrame(id); } });
  $('flow-preview').addEventListener('click', () => enterContents(true));
  $('flow-edit-screen').addEventListener('click', () => enterContents(false));
  $('follow-destination').addEventListener('click', () => { const id = $('flow-target').value; if (id && chooseFrame(id)) focusFrame(id); });
  $('flow-save-route').addEventListener('click', () => {
    try {
      const target = $('flow-target').value, label = $('flow-label').value.trim();
      if (!target) throw new Error('Choose a destination.');
      const route = routes(snapshot.working, selected).find(item => key(item) === selectedRoute);
      if (!label) throw new Error('Name the route.');
      editor.change(raw => {
        const screen = raw.screens.find(item => item.id === selected);
        const id = unique('edit.route-', raw.actions.map(item => item.id));
        if (route) {
          const action = JSON.parse(JSON.stringify(raw.actions.find(item => item.id === route.caller.action)));
          action.id = id; action.label = label; action.rules[route.ri].effects[route.ei].screen = target;
          if (route.caller.token.startsWith('control:')) controls(screen).find(item => item.id === route.caller.token.slice(8)).label = label;
          raw.actions.push(action); assign(screen, route.caller.token, id);
        } else {
          raw.actions.push({ id, label, rules: [{ effects: [{ type: 'visit', screen: target }] }] });
          const used = JSON.stringify(raw.screens);
          let i = 1; while (used.includes('flow.button-' + i + '"')) i++;
          const control = { id: 'flow.button-' + i, type: 'button', label, action: id };
          screen.controls.push(control); screen.initialFocus ??= control.id;
        }
        screen.evidence = { ...proposal };
      }, selected);
      message('Connection applied to the proposed working copy.');
    } catch (error) { message('Not applied: ' + error.message); }
  });
  $('flow-delete-route').addEventListener('click', () => {
    try {
      const route = routes(snapshot.working, selected).find(item => key(item) === selectedRoute); if (!route) return;
      editor.change(raw => {
        const screen = raw.screens.find(item => item.id === selected);
        const original = raw.actions.find(item => item.id === route.caller.action);
        const action = JSON.parse(JSON.stringify(original));
        action.rules[route.ri].effects.splice(route.ei, 1);
        action.rules = action.rules.filter(rule => rule.effects.length);
        if (action.rules.length) {
          action.id = unique('edit.route-', raw.actions.map(item => item.id)); raw.actions.push(action); assign(screen, route.caller.token, action.id);
        } else if (route.caller.token.startsWith('control:')) {
          const control = controls(screen).find(item => item.id === route.caller.token.slice(8));
          delete control.action; control.disabled = true; control.detail = 'No destination assigned in the working copy.';
        } else if (route.caller.token.startsWith('binding:')) delete screen.bindings[route.caller.token.slice(8)];
        else delete screen[route.caller.token];
        screen.evidence = { ...proposal };
      }, selected);
      selectedRoute = ''; draw(); message('Route removed. A control without a destination is explicitly disabled.');
    } catch (error) { message('Not removed: ' + error.message); }
  });

  $('canvas-macro').addEventListener('click',()=>{if(playing)exitContents();if(entered)exitContents();});
  $('canvas-edit').addEventListener('click', () => enterContents(false));
  $('canvas-components').addEventListener('click', () => { if (!selected) { message('Select a frame before adding components.'); return; } if (!entered) enterContents(false); if (entered && !playing) { $('canvas-palette').hidden = false; inputs.hidden = true; fitFocused(); } });
  $('canvas-play').addEventListener('click', () => enterContents(true));
  $('canvas-exit').addEventListener('click', exitContents);
  $('canvas-properties').addEventListener('click', () => { if (!selected) return; if (!entered) { enterContents(); if (entered) properties.hidden = false; } else properties.hidden = !properties.hidden; fitFocused(); });
  $('canvas-connections').addEventListener('click', () => { if (!selected) { message('Select a frame to inspect its connections.'); return; } showForm(); $('route-panel').hidden = !$('route-panel').hidden; });
  $('close-connections').addEventListener('click', () => $('route-panel').hidden = true);
  $('canvas-inputs').addEventListener('click',()=>{if(!selected)return;if(!entered)preview(selected);inputs.hidden=!inputs.hidden;if(!inputs.hidden)showInputMappings();fitFocused();});
  function showInputMappings(){let panel=$('input-mappings');if(!panel){panel=node('details','input-mappings');panel.id='input-mappings';panel.open=true;inputs.prepend(panel);}const raw=editor.snapshot().working,screen=raw.screens.find(s=>s.id===selected);if(!screen)return;panel.replaceChildren(node('summary','','Configure inputs / actions'));const feedback=node('output');feedback.setAttribute('role','status');panel.append(feedback);const choices=['activate','secondary','tertiary','view','previous-tab','next-tab','up','down','left','right','back','pause'];
   for(const intent of choices){const label=node('label'),select=node('select');label.append(node('span','',intent));select.append(option('','Default / unassigned'),...raw.actions.map(a=>option(a.id,a.label??a.id)));select.value=['back','pause'].includes(intent)?screen[intent]??'':screen.bindings?.[intent]??'';select.disabled=playing;select.onchange=()=>{try{editor.change(candidate=>{const target=candidate.screens.find(s=>s.id===screen.id);if(['back','pause'].includes(intent)){if(select.value)target[intent]=select.value;else delete target[intent];}else{target.bindings??={};if(select.value)target.bindings[intent]=select.value;else delete target.bindings[intent];}target.evidence={status:'proposed',method:'source-review',note:'Authored input mapping; native behavior unverified.'};},screen.id);showInputMappings();}catch(error){feedback.textContent=error.message;}};label.append(select);panel.append(label);}
   const create=node('details');create.append(node('summary','','Create navigation action'));const name=node('input'),target=node('select'),intent=node('select'),button=node('button','','Create and bind');name.placeholder='Action label';name.setAttribute('aria-label','New action label');target.setAttribute('aria-label','Destination');intent.setAttribute('aria-label','Input action');target.append(option('__back','Return to previous screen'),...raw.screens.map(s=>option(s.id,s.title)));intent.append(...choices.map(value=>option(value,value)));button.type='button';button.disabled=playing;button.onclick=()=>{try{if(!name.value.trim())throw new Error('Enter an action label.');editor.change(candidate=>{let number=1;while(candidate.actions.some(a=>a.id==='input.action-'+number))number++;const id='input.action-'+number;candidate.actions.push({id,label:name.value.trim(),rules:[{effects:[target.value==='__back'?{type:'pop'}:{type:'push',screen:target.value}]}]});const screen=candidate.screens.find(s=>s.id===selected);if(['back','pause'].includes(intent.value))screen[intent.value]=id;else{screen.bindings??={};screen.bindings[intent.value]=id;}screen.evidence={status:'proposed',method:'source-review',note:'Authored navigation action and input mapping.'};});showInputMappings();}catch(error){feedback.textContent=error.message;}};create.append(name,target,intent,button);panel.append(create,node('small','','Semantic mappings use the displayed keyboard/controller profile. Native input assets are not generated.'));
  }
  $('canvas-focus').addEventListener('click', () => { if (!selected) return; if (!entered) enterContents(); else fitFocused(); });
  $('canvas-reset-zoom').addEventListener('click', () => zoom(1 / view.scale));
  $('canvas-cables').value = cableMode;
  $('canvas-cables').addEventListener('change', event => { cableMode = event.target.value; saveCablePrefs(); drawWires(); });
  for (const name of Object.keys(cablePrefs)) { const input = $('cables-' + name); input.checked = cablePrefs[name]; input.addEventListener('change', () => { cablePrefs[name] = input.checked; saveCablePrefs(); drawWires(); }); }
  $('close-bundle').addEventListener('click', () => $('bundle-panel').hidden = true);
  $('canvas-search').addEventListener('input',drawScreenTree);
  $('canvas-screen-list').addEventListener('change', event => { if (event.target.value && chooseFrame(event.target.value)) focusFrame(event.target.value); });
  const referenceHint=node('div','palette-reference-hint');referenceHint.hidden=$('canvas').dataset.mode!=='reference';referenceHint.append(node('small','','Reference pixels stay locked. Dropping a preset opens authored layers:'));const enableLayers=node('button','','Use Styled layer view');enableLayers.type='button';enableLayers.onclick=()=>document.querySelector('[data-view="styled"]').click();referenceHint.append(enableLayers);$('canvas-palette').prepend(referenceHint);document.addEventListener('turboui-view',event=>referenceHint.hidden=event.detail!=='reference');
  const palette = $('canvas-palette-items');
  let favorites=[];try{favorites=JSON.parse(localStorage.getItem('turboui.palette-favorites')??'[]');}catch{}
  $('palette-category').append(option('favorites','Favorites'),option('recent','Recent'));
  let recent=[];try{recent=JSON.parse(localStorage.getItem('turboui.palette-recent')??'[]');}catch{}
  function drawPalette(){
    palette.replaceChildren();
  for (const brick of componentRegistry) {
    const button = node('button', 'palette-brick'); button.dataset.category = brick.category; const preview=presetPreview(brick);button.append(preview,node('span','',brick.name)); button.type = 'button'; button.draggable = true;
    button.title='Drag '+brick.name+' onto the artboard, or click to add at its center.';
    button.addEventListener('dragstart', event => { event.dataTransfer.setData('application/x-turboui-brick', brick.id); event.dataTransfer.effectAllowed = 'copy'; });
    button.addEventListener('click', () => { recent=[brick.id,...recent.filter(id=>id!==brick.id)].slice(0,12);try{localStorage.setItem('turboui.palette-recent',JSON.stringify(recent));}catch{}addBrick(brick.id); }); const tile=node('div','palette-tile');tile.dataset.category=brick.category;tile.dataset.preset=brick.id;const favorite=node('button','preset-favorite',favorites.includes(brick.id)?'★':'☆');favorite.type='button';favorite.title='Toggle favorite '+brick.name;favorite.setAttribute('aria-label',favorite.title);favorite.setAttribute('aria-pressed',String(favorites.includes(brick.id)));favorite.onclick=()=>{favorites=favorites.includes(brick.id)?favorites.filter(id=>id!==brick.id):[...favorites,brick.id];try{localStorage.setItem('turboui.palette-favorites',JSON.stringify(favorites));}catch{}drawPalette();filterPalette();};tile.append(button,favorite);palette.append(tile);
  }
  for(const category of [...new Set(componentRegistry.map(item=>item.category))])if(![...$('palette-category').options].some(item=>item.value===category))$('palette-category').append(option(category,category));
  }
  mountGridFactory(editor,()=>selected,()=>{if(!entered||playing)enterContents(false);});
 mountShowcaseFactory(editor,()=>({screen:selected,controls:artboard.selection()}),()=>{if(selected&&(!entered||playing))enterContents(false);});
  mountElementBrowser(editor,addBrick,message);
  drawPalette();document.addEventListener('turboui-presets',drawPalette);
  if(paletteEvidence){const evidence=node('details','palette-evidence');evidence.append(node('summary','',paletteEvidence.families.length+' project reference families'));
    for(const category of [...new Set(paletteEvidence.families.map(item=>item.category))]){const group=node('details');group.append(node('summary','',category));for(const family of paletteEvidence.families.filter(item=>item.category===category)){const item=node('details');item.dataset.search=(family.name+' '+family.asset+' '+family.style).toLowerCase();item.append(node('summary','',family.name),node('small','',family.asset),node('p','',family.style),node('small','','Observed/source states: '+family.states),node('small','',componentRegistry.some(preset=>preset.source===family.id)?'Editable approximation available above; supplied native behavior is not verified.':'Reference-only: interactive structure/native mapping remains to implement.'));group.append(item);}evidence.append(group);}palette.parentElement.append(evidence);}
  function filterPalette() { for(const item of document.querySelectorAll('.palette-evidence [data-search]'))item.hidden=!item.dataset.search.includes($('palette-search').value.toLowerCase()); for (const button of palette.children) button.hidden = !button.textContent.toLowerCase().includes($('palette-search').value.toLowerCase()) || ($('palette-category').value==='favorites'?!favorites.includes(button.dataset.preset):$('palette-category').value==='recent'?!recent.includes(button.dataset.preset):$('palette-category').value !== 'all' && button.dataset.category !== $('palette-category').value); }
  $('palette-search').addEventListener('input', filterPalette); $('palette-category').addEventListener('change', filterPalette);
  $('macro-dots').addEventListener('change',event=>host.classList.toggle('no-dots',!event.target.checked));
  $('umg-export').addEventListener('click',()=>{const current=editor.snapshot(),report=executeProjectCommand(current,{type:'project.export',expectedRevision:current.revision,origin:'human',summary:'Export UMG mapping report',payload:{format:'handoff'}}).result,url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'})),link=node('a');link.href=url;link.download=report.projectId+'.umg-handoff.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
  $('scene-export').addEventListener('click',()=>{const current=editor.snapshot(),value=executeProjectCommand(current,{type:'project.export',expectedRevision:current.revision,origin:'human',summary:'Export scene JSON',payload:{format:'scene'}}).result,url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));const link=node('a');link.href=url;link.download=value.projectId+'.scene.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
  $('svg-export').addEventListener('click',()=>{try{const current=editor.snapshot(),value=executeProjectCommand(current,{type:'project.export',expectedRevision:current.revision,origin:'human',summary:'Export structured SVG reference',payload:{format:'svg'}}).result;if(value.svg.length>1024*1024)throw Error('Structured SVG exceeds 1 MiB; use Scene JSON for this project.');const dialog=node('dialog','scene-review');dialog.setAttribute('aria-label','Structured SVG export');dialog.append(node('h2','','Structured SVG / Figma reference'),node('p','','Editable rectangles, labels and translated groups with stable IDs. Import this SVG directly into a vector editor as a reference. For Figma return edits, use the included development adapter and companion Scene JSON; arbitrary Figma SVG output may remove the required IDs/metadata.'));const notes=node('ul');for(const loss of value.losses)notes.append(node('li','',loss));dialog.append(notes);for(const [label,action]of [['Download SVG',()=>{const url=URL.createObjectURL(new Blob([value.svg],{type:'image/svg+xml'})),link=node('a');link.href=url;link.download=value.projectId+'.turboux.svg';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}],['Download companion scene JSON',()=>download(value.projectId+'.scene.json',exportScene(current))],['Close',()=>dialog.close()]]){const button=node('button','',label);button.type='button';button.onclick=action;dialog.append(button);}dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);dialog.showModal();}catch(error){message(error.message);}});
  $('scene-import').addEventListener('click',()=>$('scene-file').click());
  $('scene-file').addEventListener('change',async event=>{try{const file=event.target.files[0];if(!file)return;if(file.size>1024*1024)throw new Error('Scene exceeds 1 MiB');reviewSceneImport(editor,file.name.toLowerCase().endsWith('.svg')?sceneInput({svg:await file.text()}):JSON.parse(await file.text()),download,message);}catch(error){showSceneImportError(error);}finally{event.target.value='';}});
  $('undo-command').addEventListener('click', () => editor.undo()); $('redo-command').addEventListener('click', () => editor.redo());
  host.addEventListener('wheel', event => {
    if (playing && live.contains(event.target)) return;
    event.preventDefault(); zoom(Math.exp(-Math.max(-200, Math.min(200, event.deltaY)) * .0025), event.clientX, event.clientY);
  }, { passive: false });
  host.addEventListener('pointerdown', event => {
    const blank = !event.target.closest('.screen-frame, .spatial-cable');
    if (entered && event.target.closest('.author-artboard')) return;
    if (!(event.button === 1 || (event.button === 0 && (space || blank))) || wireDrag) return;
    event.preventDefault(); const origin = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y }; host.setPointerCapture(event.pointerId);
    const move = e => { view.x = origin.vx + e.clientX - origin.x; view.y = origin.vy + e.clientY - origin.y; setView(); };
    const end = () => { host.removeEventListener('pointermove', move); host.removeEventListener('pointerup', end); host.removeEventListener('pointercancel', end); cancelPan = null; };
    cancelPan = () => { end(); view.x = origin.vx; view.y = origin.vy; setView(); };
    host.addEventListener('pointermove', move); host.addEventListener('pointerup', end); host.addEventListener('pointercancel', end);
  });
  document.addEventListener('keydown', event => {
    if ($('flow-workspace').hidden || document.querySelector('dialog[open]:not([hidden])')) return;
    const typing = event.target.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"]),.app-menu,.project-menu,.export-menu,.showcase-surface');
    // An open live page covers the canvas: Escape closes it (focus in the application only), the canvas keys stay off.
    if (liveCanvas?.isOpen()) { if (event.key === 'Escape' && !typing && liveCanvas.escape()) { event.preventDefault(); event.stopImmediatePropagation(); return; } if (liveCanvas.blocking()) return; }
    if (typing) return;
    if (event.key === 'Escape') {
      if (!playing && artboard.cancel()) { event.preventDefault(); event.stopImmediatePropagation(); return; }
      if (!$('bundle-panel').hidden) { $('bundle-panel').hidden = true; event.preventDefault(); event.stopImmediatePropagation(); return; }
      if (wireDrag) wireDrag.cancel(); else if (cancelFrame) cancelFrame(); else if (cancelPan) cancelPan(); else if (entered && !playing && artboard.deselect()) {} else if (entered) exitContents(); else { selected = null; selection.clear(); selectedRoute = ''; $('route-panel').hidden = true; draw(); }
      event.preventDefault(); event.stopImmediatePropagation(); return;
    }
    if (typing || playing) return;
    if (event.key === ' ') { space = true; event.preventDefault(); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? editor.redo() : editor.undo(); return; }
    if(entered&&(event.key==='Delete'||event.key==='Backspace'||((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='d'))){event.preventDefault();event.stopImmediatePropagation();artboard.selectionAction(event.key.toLowerCase()==='d'?'duplicate':'delete');return;}
    if (event.key === '+' || event.key === '=') zoom(1.2);
    if (event.key === '-') zoom(1 / 1.2);
    if (event.key === '0') zoom(1 / view.scale);
    if (event.key.toLowerCase() === 'f') selection.size ? fit([...selection]) : fit();
    if (entered) {if(artboard.nudge(event))event.preventDefault();return;}
    if (event.key.startsWith('Arrow')) { event.preventDefault(); const delta = event.shiftKey ? 150 : 50; view.x += event.key === 'ArrowLeft' ? delta : event.key === 'ArrowRight' ? -delta : 0; view.y += event.key === 'ArrowUp' ? delta : event.key === 'ArrowDown' ? -delta : 0; setView(); }
  }, { capture: true });
  document.addEventListener('keyup', event => { if (event.key === ' ') space = false; });
  window.addEventListener('blur', () => { space = false; if (wireDrag) wireDrag.cancel(); if (cancelFrame) cancelFrame(); if (cancelPan) cancelPan(); });
  document.addEventListener('turboui-project', event => {
    if (event.detail?.replace) { artboard.close(); editReturn = null; selected = null; selection.clear(); selectedRoute = ''; entered = false; playing = false; focused = false; view = { x: 36, y: 36, scale: .72 }; properties.hidden = true; inputs.hidden = true; $('route-panel').hidden = true; $('canvas-palette').hidden = true; $('active-view-tools').hidden = true; $('restart').hidden = true; }
    if(event.detail?.replace){const requested=editor.snapshot()?.editor.selection;if(requested){selected=requested.screen;selection=new Set([selected]);}}
    draw();
  });
  $('canvas-properties-host').append(properties); properties.hidden = true;
  $('canvas-input-host').append(inputs); inputs.hidden = true;
  $('active-view-tools').append($('mode'), $('scenario').closest('label'), $('reference-status'));
  document.querySelector('.canvas-topline').append($('active-view-tools'));
 const extra=node('details','canvas-link-options');extra.innerHTML='<summary title="Arrange and view options">More</summary><div></div>';extra.firstElementChild.setAttribute('aria-label','More canvas options');extra.lastElementChild.append($('arrange-frames'),$('canvas-reset-zoom'),document.querySelector('.canvas-link-options'));document.querySelector('.canvas-float-tools').append(extra);
  $('quick-tools').append($('project-save-state'));
  new ResizeObserver(()=>{if(entered)fitFocused();}).observe(host);
  return {
    selectionContext(){return selected?{screen:selected,controls:entered&&!playing?artboard.selection():[]}:null;},
    selectControls(ids){artboard.select(ids);},
    captureCamera(){return {view:{...(entered?(previousView??view):view)},selected,selection:[...selection]};},
    screenLanes,setScreenLanes,
    inspectorDisclosures(){return entered&&!playing?artboard.disclosures():[];},
    setInspectorDisclosures(values){if(!entered||playing)throw Error('Enter a screen in Edit before changing inspector disclosures.');artboard.setDisclosures(values);},
    previewMotion(track){if(!entered||playing)throw Error('Enter a screen in Edit before previewing animation.');return artboard.previewMotion(track);},
    artboardPreferences(){return artboard.viewPreferences();},
    setArtboardPreferences(values){if(!entered||playing)throw Error('Enter a screen in Edit before changing artboard preferences.');artboard.setViewPreferences(values);},
    sessionCamera(){return {view:{...view},selected,selection:[...selection]};},
    setSessionCamera(value){view={...value};setView();},
    restoreCamera(camera){selected=snapshot.working.screens.some(screen=>screen.id===camera.selected)?camera.selected:null;selection=new Set(camera.selection.filter(id=>snapshot.working.screens.some(screen=>screen.id===id)));view={...camera.view};draw();setView();},
    show: draw,
    select(id, edit = false) { if (chooseFrame(id)) { focusFrame(id); if (edit) enterContents(); } },
    isPlaying() { return playing && entered; },
    isEntered() { return entered; },
    runtimeScreen(id) { if (!entered) return; if (selected !== id) { selected = id; selection = new Set([id]); selectedRoute = ''; draw(); fitFocused(); } else mountRuntime(); },
    // The live page reports its current screen: mark that frame, select it and optionally keep it in view.
    liveFollow(id, pan = false) { if (!snapshot?.working.screens.some(screen => screen.id === id)) { liveCurrent = null; for (const item of host.querySelectorAll('.live-current')) item.classList.remove('live-current'); return; } liveCurrent = id; if (entered && !exitContents()) return; if (selected !== id || selection.size !== 1) { selected = id; selection = new Set([id]); selectedRoute = ''; draw(); } else for (const item of host.querySelectorAll('.screen-frame')) item.classList.toggle('live-current', item.dataset.screen === id); if (pan) { const point = positions[id]; view.x = host.clientWidth / 2 - (point.x + 240) * view.scale; view.y = host.clientHeight / 2 - (point.y + 150) * view.scale; setView(); } },
    liveLayout() { return { frames: (snapshot?.working.screens ?? []).map(screen => ({ id: screen.id, title: screen.title, ...positions[screen.id] })), current: liveCurrent, selected }; },
    reveal(id) { if (chooseFrame(id)) focusFrame(id, Math.max(.4, Math.min(.8, view.scale))); }
  };
}
