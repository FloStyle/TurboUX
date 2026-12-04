import { node } from './view.js';
import { liveDropPoint, liveInitials, LIVE_COMPONENT_TYPE } from './live-tools.js';
// Live view and live Play: one same-origin <iframe> of the project page (/live/<id>/play/) over the canvas.
// The iframe is never moved in the DOM (a move reloads the page); only its box changes. The page always
// renders at its design size (1920 x 1080) and a CSS transform scales it to the box.
// Messages follow SPEC_TURBOUX2 section 6.2. A message is accepted only from this origin and this iframe.

// The page uses Escape and Backspace as game input, and the overlay uses Alt+Shift+A/C/E/G/H/I/P.
export const LIVE_LEAVE = { label: 'Alt+Shift+X', test: event => event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyX' };
const MODES = [['inspect', 'Inspect', 'Show element IDs under the pointer'], ['comments', 'Comment', 'Add and read comments on elements'], ['ai', 'AI content', 'Show and review AI content provenance'], ['grid', 'Grid', 'Draw the project grid over the page'], ['edit', 'Edit', 'Move, resize and restyle elements as override records']];

export function liveFrameBox(width, height, { pip = false, bar = 44 } = {}) {
  // Full: the largest 16:9 box under the bar. Picture in picture: a small box in the top right corner.
  if (pip) { const w = Math.max(240, Math.min(480, width * .34)); return { left: width - w - 16, top: bar + 12, width: w, height: w * 1080 / 1920 }; }
  const scale = Math.max(.05, Math.min((width - 48) / 1920, (height - bar - 24) / 1080));
  const w = 1920 * scale, h = 1080 * scale;
  return { left: (width - w) / 2, top: bar + 8 + Math.max(0, (height - bar - 24 - h) / 2), width: w, height: h };
}

export function createLiveView({ workspace, host, on }) {
  const layer = node('div', 'live-layer'); layer.hidden = true; layer.setAttribute('role', 'region'); layer.setAttribute('aria-label', 'Live page');
  const backdrop = node('div', 'live-backdrop');
  const bar = node('header', 'live-bar');
  const heading = node('strong', 'live-heading');
  const crumbs = node('nav', 'live-crumbs'); crumbs.setAttribute('aria-label', 'Current screen');
  const states = node('div', 'live-states'); states.setAttribute('role', 'group'); states.setAttribute('aria-label', 'States of this screen');
  const tools = node('div', 'live-tools'); tools.setAttribute('role', 'group'); tools.setAttribute('aria-label', 'Overlay modes');
  const status = node('output', 'live-status');
  const button = (label, title, action, className = '') => { const item = node('button', className, label); item.type = 'button'; item.title = title; item.onclick = action; return item; };
  const show = button('Show on canvas', 'Show the canvas and keep the game in a small box', () => { setPip(!session.pip); });
  const mapToggle = button('Map', 'Show or hide the mini map of the screens', () => { minimap.hidden = !minimap.hidden; drawMap(); focusGame(); });
  const reload = button('Reload', 'Load the live page again', () => { if (session) { frame.src = url(session.state); status.textContent = 'Loading'; } });
  const exit = button('Close \u00b7 Esc', 'Return to the canvas (Escape when the focus is outside the page, or ' + LIVE_LEAVE.label + ')', () => close(), 'live-exit');
  const toolButtons = new Map(MODES.map(([key, label, title]) => { const item = button(label, title, () => setMode(key, !session.modes[key])); item.setAttribute('aria-pressed', 'false'); tools.append(item); return [key, item]; }));
  // Initials of the other users on the current screen (presence of the pulse route).
  const people = node('span', 'live-people'); people.hidden = true;
  bar.append(heading, crumbs, tools, people, status, show, mapToggle, reload, exit);
  // Concept tool (9.8): the picture of a concept over the stage, drawn by the overlay of the page. It sits at the
  // end of the state row: the bar is full at 1366 px.
  const conceptBox = node('div', 'live-concept'); conceptBox.setAttribute('role', 'group'); conceptBox.setAttribute('aria-label', 'Concept picture');
  const conceptToggle = button('Concept', 'Show the concept picture of this screen over the page', () => setConcept({ on: !session.concept.on }));
  const conceptOpacity = node('input'); conceptOpacity.type = 'range'; conceptOpacity.min = '0'; conceptOpacity.max = '100'; conceptOpacity.value = '50'; conceptOpacity.title = 'Opacity of the concept picture'; conceptOpacity.setAttribute('aria-label', 'Concept opacity');
  const conceptBlend = node('select'); conceptBlend.title = 'Normal shows the picture; Difference shows the pixels that differ'; conceptBlend.setAttribute('aria-label', 'Concept blend');
  for (const value of ['normal', 'difference']) { const option = node('option', '', value === 'normal' ? 'Normal' : 'Difference'); option.value = value; conceptBlend.append(option); }
  conceptOpacity.oninput = () => setConcept({ opacity: Number(conceptOpacity.value) / 100 });
  conceptBlend.onchange = () => setConcept({ blend: conceptBlend.value });
  conceptBox.append(conceptToggle, conceptOpacity, conceptBlend);
  // The state strip is a row of its own: a screen can have a dozen states.
  const stage = node('div', 'live-stage');
  const frame = node('iframe', 'live-frame'); frame.title = 'Live page'; frame.setAttribute('allow', 'gamepad; autoplay; fullscreen'); frame.width = 1920; frame.height = 1080;
  // Drop target of the Elements palette: the iframe would take the drag events itself.
  const drop = node('div', 'live-drop'); drop.hidden = true; drop.textContent = 'Drop to insert the component here';
  stage.append(frame, drop);
  const minimap = node('canvas', 'live-minimap'); minimap.width = 240; minimap.height = 136; minimap.hidden = true; minimap.title = 'Screens of the project. The bright frame is the current screen. Click a frame to show it on the canvas.';
  layer.append(backdrop, bar, states, stage, minimap);
  workspace.append(layer);
  let session = null, project = null, loadedProject = null;

  // Full reset first: the page keeps its modes across a reload of the view, and a mode left on from the Live view must not reach Play.
  const MODES_OFF = { tux: 'mode', ...Object.fromEntries(MODES.map(([key]) => [key, false])), panel: false };
  function url(state) { return '/live/' + encodeURIComponent(project) + '/play/?tux-embed=1' + (state ? '&tux-state=' + encodeURIComponent(state) : ''); }
  function post(message) { if (session?.ready) try { frame.contentWindow.postMessage(message, location.origin); } catch { /* the page is loading */ } }
  function focusGame() { if (session?.play && !session.pip) { frame.focus({ preventScroll: true }); try { frame.contentWindow.focus(); } catch { /* not loaded */ } } }

  function place() {
    if (layer.hidden) return;
    const outer = workspace.getBoundingClientRect(), inner = host.getBoundingClientRect();
    Object.assign(layer.style, { left: inner.left - outer.left + 'px', top: inner.top - outer.top + 'px', width: inner.width + 'px', height: inner.height + 'px' });
    const box = liveFrameBox(inner.width, inner.height, { pip: session?.pip, bar: session?.play ? 44 : 80 });
    Object.assign(stage.style, { left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px' });
    const scale = box.width / 1920;
    frame.style.transform = 'scale(' + scale + ')';
    // The overlay draws its property box at 1 / scale, so it stays readable in a small box.
    if (session && session.scale !== scale) { session.scale = scale; post({ tux: 'layout', scale }); }
  }
  new ResizeObserver(place).observe(host);
  window.addEventListener('resize', place);

  function setPip(pip) {
    session.pip = pip; layer.dataset.pip = String(pip);
    show.textContent = pip ? 'Expand' : 'Show on canvas'; show.title = pip ? 'Bring the game back to full size' : 'Show the canvas and keep the game in a small box';
    place(); on.follow(session.screenNow, pip); focusGame();
  }
  function drawStates() {
    states.replaceChildren(...session.states.map(item => { const chip = button(item.id, item.title, () => { session.state = item.id; post({ tux: 'enter', state: item.id }); if (!session.ready) frame.src = url(item.id); drawStates(); on.stateChosen?.(item.id); }); chip.setAttribute('aria-pressed', String(item.id === session.state)); return chip; }), conceptBox);
  }
  function setMode(key, value) {
    session.modes[key] = value; toolButtons.get(key)?.setAttribute('aria-pressed', String(value)); post({ tux: 'mode', ...session.modes });
  }
  // change: { url, title, reason } from the host, or { on, opacity, blend } from the controls.
  function setConcept(change) {
    if (!session) return;
    const c = session.concept = { ...session.concept, ...change };
    if (!c.url) c.on = false;
    conceptToggle.disabled = !c.url; conceptToggle.setAttribute('aria-pressed', String(c.on));
    conceptToggle.title = c.url ? 'Show the concept "' + (c.title ?? 'concept') + '" over the page' : c.reason ?? 'This screen has no concept picture.';
    conceptOpacity.value = String(Math.round(c.opacity * 100)); conceptBlend.value = c.blend; conceptOpacity.disabled = conceptBlend.disabled = !c.on;
    conceptBox.hidden = session.play;
    post({ tux: 'concept', url: c.on ? c.url : null, opacity: c.opacity, blend: c.blend });
  }
  function drawPeople() {
    const list = session?.people ?? [];
    people.hidden = !list.length;
    people.replaceChildren(...list.slice(0, 6).map(item => { const chip = node('span', 'live-person', liveInitials(item.name)); chip.title = item.name + (item.state ? ' \u00b7 ' + item.state : ''); return chip; }));
    people.title = list.length ? 'Also on this screen: ' + list.map(item => item.name).join(', ') : '';
  }
  function insert(component, at) {
    if (!session || layer.hidden || session.play) return false;
    if (!session.modes.edit) setMode('edit', true);
    const message = { tux: 'insert', component, at: at ?? null };
    if (session.ready) post(message); else session.pending.push(message);
    return true;
  }
  const dragged = event => [...(event.dataTransfer?.types ?? [])].includes(LIVE_COMPONENT_TYPE);
  document.addEventListener('dragstart', event => { if (!layer.hidden && session && !session.play && !session.pip && dragged(event)) drop.hidden = false; });
  document.addEventListener('dragend', () => { drop.hidden = true; });
  drop.addEventListener('dragover', event => { if (dragged(event)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } });
  drop.addEventListener('drop', event => {
    event.preventDefault(); drop.hidden = true;
    const component = event.dataTransfer.getData(LIVE_COMPONENT_TYPE); if (!component) return;
    insert(component, liveDropPoint(event.clientX, event.clientY, stage.getBoundingClientRect(), session.scale));
  });
  function drawCrumbs() {
    const trail = session.trail.slice(-5);
    crumbs.replaceChildren(...trail.flatMap((item, index) => { const last = index === trail.length - 1; const part = button(item.title, last ? 'Current screen' + (session.key ? ' \u00b7 ' + session.key : '') : 'Visited screen', () => on.reveal(item.id), last ? 'live-crumb current' : 'live-crumb'); return index ? [node('span', 'live-sep', '>'), part] : [part]; }));
    if (!trail.length) crumbs.append(node('span', 'live-crumb', session.key ? 'Unknown screen \u00b7 ' + session.key : 'Waiting for the page'));
  }
  function drawMap() {
    if (minimap.hidden || !session) return;
    const layout = on.layout(), frames = layout.frames.filter(item => Number.isFinite(item.x));
    const context = minimap.getContext('2d'); context.clearRect(0, 0, minimap.width, minimap.height);
    if (!frames.length) return;
    const left = Math.min(...frames.map(item => item.x)), top = Math.min(...frames.map(item => item.y));
    const right = Math.max(...frames.map(item => item.x + 480)), bottom = Math.max(...frames.map(item => item.y + 300));
    const scale = Math.min((minimap.width - 12) / (right - left), (minimap.height - 12) / (bottom - top));
    const visited = new Set(session.trail.map(item => item.id));
    session.map = { left, top, scale, frames };
    for (const item of frames) {
      const current = item.id === session.screenNow;
      context.fillStyle = current ? '#f0f0f0' : visited.has(item.id) ? '#8a8a8a' : '#4a4a4a';
      context.fillRect(6 + (item.x - left) * scale, 6 + (item.y - top) * scale, Math.max(3, 480 * scale), Math.max(2, 270 * scale));
    }
  }
  minimap.addEventListener('click', event => {
    const map = session?.map; if (!map) return;
    const box = minimap.getBoundingClientRect(), x = (event.clientX - box.left - 6) / map.scale + map.left, y = (event.clientY - box.top - 6) / map.scale + map.top;
    const hit = map.frames.find(item => x >= item.x && x <= item.x + 480 && y >= item.y && y <= item.y + 300);
    if (hit) { if (!session.pip) setPip(true); on.reveal(hit.id); }
  });

  function open({ projectId, screen, state, play, title }) {
    const live = screen.live;
    project = projectId;
    const firstOpen = !session || layer.hidden;
    // Each new view starts with every mode off: Play never inherits a mode of the Live view.
    const fresh = firstOpen || session.play !== play;
    session = { ...(session ?? {}), screen: screen.id, title, state: state ?? live.defaultState, states: live.states, play, pip: false, ready: session?.ready && loadedProject === projectId, modes: fresh || !session?.modes ? Object.fromEntries(MODES.map(([key]) => [key, false])) : session.modes, scale: null, trail: firstOpen ? [] : session.trail, screenNow: session?.screenNow ?? null, key: session?.key ?? '', concept: { on: false, opacity: .5, blend: 'normal', url: null, reason: 'Looking for a concept of this screen' }, pending: [], people: session?.people ?? [] };
    layer.hidden = false; layer.dataset.play = String(play); layer.dataset.pip = 'false';
    heading.textContent = play ? 'Play' : 'Live \u00b7 ' + title;
    exit.textContent = play ? 'Exit Play \u00b7 ' + LIVE_LEAVE.label : 'Close \u00b7 Esc';
    states.hidden = tools.hidden = play; show.hidden = mapToggle.hidden = !play; crumbs.hidden = !play; minimap.hidden = !play;
    for (const [key, item] of toolButtons) item.setAttribute('aria-pressed', String(Boolean(session.modes[key])));
    drawStates(); drawCrumbs(); drawPeople(); setConcept({});
    if (loadedProject !== projectId) { loadedProject = projectId; session.ready = false; frame.src = url(session.state); status.textContent = 'Loading'; }
    else { if (fresh) post(MODES_OFF); post({ tux: 'enter', state: session.state }); }
    place(); drawMap();
    if (play) focusGame(); else exit.focus({ preventScroll: true });
    on.opened?.(session.screen, play);
  }
  function close() {
    if (layer.hidden) return false;
    layer.hidden = true; const was = session; session.pip = false; session.ready = false;
    // Unload the page: a hidden game page keeps its timers, videos and sound.
    frame.src = 'about:blank'; loadedProject = null; status.textContent = '';
    host.focus({ preventScroll: true });
    on.closed?.(was.screenNow ?? was.screen, was.play);
    return true;
  }
  function closeProject() { close(); session = null; }

  frame.addEventListener('load', () => {
    if (!session || layer.hidden) return;
    // Same origin: the leave shortcut must work while the page has the keyboard focus.
    // A page can stop every keydown in a capture listener that it registered first; keyup is the fallback.
    try { for (const type of ['keydown', 'keyup']) frame.contentWindow.addEventListener(type, event => { if (LIVE_LEAVE.test(event)) { event.preventDefault(); event.stopImmediatePropagation(); close(); } }, true); } catch { /* another origin: the Exit control stays */ }
    const started = frame.src;
    setTimeout(() => { if (session && !session.ready && frame.src === started) status.textContent = 'No live bridge in this page'; }, 4000);
    focusGame();
  });
  document.addEventListener('keydown', event => { if (!layer.hidden && LIVE_LEAVE.test(event)) { event.preventDefault(); event.stopImmediatePropagation(); close(); } }, true);
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow || !session) return;
    const message = event.data; if (!message || typeof message !== 'object' || typeof message.tux !== 'string') return;
    if (message.tux === 'ready') {
      session.ready = true; status.textContent = 'Ready';
      post(MODES_OFF);
      if (Object.values(session.modes).some(Boolean)) post({ tux: 'mode', ...session.modes });
      if (session.scale) post({ tux: 'layout', scale: session.scale });
      // 9.10: the page writes comments and override records with this name.
      const user = on.user?.(); if (user) post({ tux: 'user', name: user });
      // 9.12: the Layers rail follows the element tree of the current state.
      if (!session.play) post({ tux: 'tree', watch: true });
      if (session.concept.on) setConcept({});
      for (const pending of session.pending.splice(0)) post(pending);
      focusGame(); on.ready?.(message);
    } else if (message.tux === 'state') {
      session.key = String(message.key ?? ''); session.screenNow = typeof message.screen === 'string' ? message.screen : null;
      if (typeof message.state === 'string' && session.states.some(item => item.id === message.state)) { session.state = message.state; drawStates(); }
      const title = session.screenNow ? on.title(session.screenNow) : null;
      if (session.screenNow && session.trail.at(-1)?.id !== session.screenNow) { session.trail.push({ id: session.screenNow, title: title ?? session.screenNow }); if (session.trail.length > 40) session.trail.shift(); }
      status.textContent = session.key; drawCrumbs(); drawMap();
      if (session.play) heading.textContent = 'Play';
      on.state?.(message, session);
    } else if (message.tux === 'selected' && message.element && typeof message.element === 'object') on.selected?.({ ...message.element, screen: session.screenNow ?? message.element.screen ?? null, state: session.state ?? null, key: session.key || message.element.stateKey || '' });
    else if (message.tux === 'changed' && typeof message.what === 'string') on.changed?.(message.what);
    else if (message.tux === 'tree' && Array.isArray(message.nodes)) on.tree?.(message, session);
    // The bridge sees Alt+Shift+X first (its capture listener runs before the page): it asks the application to leave.
    else if (message.tux === 'leave') close();
  });
  return {
    open, close, closeProject, place, post,
    isOpen: () => !layer.hidden,
    escape() { if (layer.hidden) return false; if (session.pip) { setPip(false); return true; } return close(); },
    blocking: () => !layer.hidden && !session?.pip,
    current: () => (layer.hidden || !session ? null : { screen: session.screen, state: session.state, play: session.play, now: session.screenNow }),
    // index: the 1-based instance of a repeated ID ([*]).
    select(id, index = null) { post(Number.isInteger(index) ? { tux: 'select', id, index } : { tux: 'select', id }); },
    insert, setMode,
    setConcept(value) { if (session && !layer.hidden) setConcept(value); },
    concept: () => (session ? { ...session.concept } : null),
    setPeople(list) { if (!session) return; session.people = list; drawPeople(); },
    user(name) { if (name) post({ tux: 'user', name }); }
  };
}
