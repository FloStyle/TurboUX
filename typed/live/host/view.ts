// Live view and Play: one same-origin iframe of the project page (/live/<id>/play/) over the canvas.
// - The iframe is never moved in the DOM (a move reloads the page); only the box of its stage changes.
//   The page renders at its design size (1920 x 1080) and a CSS transform scales it to the box.
// - Messages go through a PageLink (protocol.ts): origin and source checks, parse, flood limits.
// - Close unloads the page (about:blank): a hidden game page would keep its timers, videos and sound.
// - The iframe has no sandbox attribute. The mockup needs scripts, its same-origin storage and the
//   session-key calls of the service; the only sandbox that keeps them ("allow-scripts
//   allow-same-origin") lets a same-origin page remove the sandbox, so it protects nothing. The trust
//   boundary is the message check of PageLink and the service routes. See docs/live-projects.md.
import { MODES, type Blend, type Mode, type ReloadWhat, type StateMessage, type TreeAnswer, type ElementFacts, type InsertedMessage } from '../../runtime/messages.ts';
import type { C } from '../views.ts';
import { LIVE_COMPONENT_MIME } from '../panels/design.tsx';
import { button, el, Scope } from './dom.ts';
import { componentId, playUrl, stateId, type Place, type ProjectId, type ScreenId, type StateId } from './ids.ts';
import { DESIGN, LIVE_LEAVE, liveDropPoint, liveFrameBox, liveInitials } from './logic.ts';
import { linkFrame, type LinkStats, type PageLink, type ToPage } from './protocol.ts';

const MODE_INFO: Readonly<Record<Mode, readonly [string, string]>> = {
  inspect: ['Inspect', 'Show element IDs under the pointer'],
  comments: ['Comment', 'Add and read comments on elements'],
  ai: ['AI content', 'Show and review AI content provenance'],
  grid: ['Grid', 'Draw the project grid over the page'],
  edit: ['Edit', 'Move, resize and restyle elements as override records'],
};
const modesOff = (): Record<Mode, boolean> => ({ inspect: false, comments: false, ai: false, grid: false, edit: false });
const TRAIL_MAX = 40;
const FRAME_W = 480, FRAME_H = 300;

export interface LayoutFrame { id: string; title: string; x?: number | undefined; y?: number | undefined }
export interface CanvasLayout { frames: readonly LayoutFrame[]; current: string | null; selected: string | null }
export interface ConceptState { on: boolean; opacity: number; blend: Blend; url: string | null; title: string; reason: string }
export type ConceptChange = Partial<ConceptState>;
export interface SelectedElement { screen: string | null; state: string | null; key: string; element: ElementFacts }
export interface OpenRequest { projectId: ProjectId; screen: ScreenId; title: string; states: readonly C.IdTitle[]; state: StateId | null; defaultState: StateId | null; play: boolean }
export interface ViewNow { screen: ScreenId; state: string; play: boolean; now: string | null }

/** What the view asks of its owner. */
export interface ViewHooks {
  title(id: string): string | null;
  layout(): CanvasLayout;
  follow(id: string, pan: boolean): void;
  reveal(id: string): void;
  user(): string;
  /** The page reports its screen and state. */
  state(message: StateMessage, pip: boolean): void;
  stateChosen(state: string): void;
  selected(message: SelectedElement): void;
  changed(what: ReloadWhat): void;
  tree(message: TreeAnswer): void;
  inserted(message: InsertedMessage): void;
  opened(screen: ScreenId, play: boolean): void;
  closed(screen: string, play: boolean): void;
  /** Gives the keyboard back to the canvas. */
  focusCanvas(): void;
}
export interface ViewOptions { workspace: HTMLElement; host: HTMLElement; hooks: ViewHooks; place: Place }

interface Session {
  projectId: ProjectId; screen: ScreenId; title: string; state: string; states: readonly C.IdTitle[]; play: boolean; pip: boolean;
  modes: Record<Mode, boolean>; scale: number | null; trail: { id: string; title: string }[]; screenNow: string | null; key: string;
  concept: ConceptState; people: readonly C.Presence[];
  map: { left: number; top: number; scale: number; frames: { id: string; x: number; y: number }[] } | null;
}

export type LiveView = ReturnType<typeof createLiveView>;

export function createLiveView({ workspace, host, hooks, place }: ViewOptions) {
  const scope = new Scope();
  const layer = el('div', 'live-layer'); layer.hidden = true; layer.setAttribute('role', 'region'); layer.setAttribute('aria-label', 'Live page');
  const backdrop = el('div', 'live-backdrop');
  const bar = el('header', 'live-bar');
  const heading = el('strong', 'live-heading');
  const crumbs = el('nav', 'live-crumbs'); crumbs.setAttribute('aria-label', 'Current screen');
  const states = el('div', 'live-states'); states.setAttribute('role', 'group'); states.setAttribute('aria-label', 'States of this screen');
  const tools = el('div', 'live-tools'); tools.setAttribute('role', 'group'); tools.setAttribute('aria-label', 'Overlay modes');
  const status = el('output', 'live-status');
  const show = button('Show on canvas', 'Show the canvas and keep the game in a small box', () => { if (session) setPip(!session.pip); });
  const mapToggle = button('Map', 'Show or hide the mini map of the screens', () => { minimap.hidden = !minimap.hidden; drawMap(); focusGame(); });
  const reload = button('Reload', 'Load the live page again', () => { if (session) navigate(session.state); });
  const exit = button('Close \u00b7 Esc', 'Return to the canvas (Escape when the focus is outside the page, or ' + LIVE_LEAVE.label + ')', () => { close(); }, 'live-exit');
  const toolButtons = new Map<Mode, HTMLButtonElement>();
  for (const key of MODES) {
    const [label, title] = MODE_INFO[key];
    const item = button(label, title, () => { if (session) setMode(key, !session.modes[key]); });
    item.setAttribute('aria-pressed', 'false');
    tools.append(item); toolButtons.set(key, item);
  }
  // Initials of the other users on the current screen.
  const people = el('span', 'live-people'); people.hidden = true;
  bar.append(heading, crumbs, tools, people, status, show, mapToggle, reload, exit);
  // Concept tool: the picture of a concept over the stage, drawn by the overlay of the page. It sits at
  // the end of the state row: the bar is full at 1366 px.
  const conceptBox = el('div', 'live-concept'); conceptBox.setAttribute('role', 'group'); conceptBox.setAttribute('aria-label', 'Concept picture');
  const conceptToggle = button('Concept', 'Show the concept picture of this screen over the page', () => { if (session) setConcept({ on: !session.concept.on }); });
  const conceptOpacity = el('input'); conceptOpacity.type = 'range'; conceptOpacity.min = '0'; conceptOpacity.max = '100'; conceptOpacity.value = '50';
  conceptOpacity.title = 'Opacity of the concept picture'; conceptOpacity.setAttribute('aria-label', 'Concept opacity');
  const conceptBlend = el('select'); conceptBlend.title = 'Normal shows the picture; Difference shows the pixels that differ'; conceptBlend.setAttribute('aria-label', 'Concept blend');
  for (const [value, label] of [['normal', 'Normal'], ['difference', 'Difference']] as const) { const option = el('option', '', label); option.value = value; conceptBlend.append(option); }
  scope.onElement(conceptOpacity, 'input', () => setConcept({ opacity: Number(conceptOpacity.value) / 100 }));
  scope.onElement(conceptBlend, 'change', () => setConcept({ blend: conceptBlend.value === 'difference' ? 'difference' : 'normal' }));
  conceptBox.append(conceptToggle, conceptOpacity, conceptBlend);
  const stage = el('div', 'live-stage');
  const frame = el('iframe', 'live-frame');
  frame.title = 'Live page';
  frame.setAttribute('allow', 'gamepad');
  frame.referrerPolicy = 'no-referrer';
  frame.width = String(DESIGN.width); frame.height = String(DESIGN.height);
  // Drop target of the palette: the iframe would take the drag events itself.
  const drop = el('div', 'live-drop', 'Drop to insert the component here'); drop.hidden = true;
  stage.append(frame, drop);
  const minimap = el('canvas', 'live-minimap'); minimap.width = 240; minimap.height = 136; minimap.hidden = true;
  minimap.title = 'Screens of the project. The bright frame is the current screen. Click a frame to show it on the canvas.';
  layer.append(backdrop, bar, states, stage, minimap);
  workspace.append(layer);
  scope.add(() => { frame.src = 'about:blank'; layer.remove(); });

  let session: Session | null = null;
  let loadedProject: ProjectId | null = null;
  let frameKeys: (() => void) | null = null;
  let loadTimer: ReturnType<typeof setTimeout> | null = null;

  const link: PageLink = linkFrame(frame, { origin: place.origin, resend, onError: error => { console.warn('Live view handler failed', error); } });
  scope.add(() => link.dispose());

  /** After each `ready`: the modes, scale, user, tree watch and concept of THIS view. */
  function resend(): ToPage[] {
    if (!session) return [];
    const out: ToPage[] = [{ tux: 'mode', ...session.modes, panel: false }];
    if (session.scale) out.push({ tux: 'layout', scale: session.scale });
    const user = hooks.user();
    if (user) out.push({ tux: 'user', name: user });
    if (!session.play) out.push({ tux: 'tree', watch: true });
    if (session.concept.on) out.push(conceptMessage(session.concept));
    return out;
  }
  const conceptMessage = (c: ConceptState): ToPage => ({ tux: 'concept', url: c.on ? c.url : null, opacity: c.opacity, blend: c.blend });

  function navigate(state: string | null): void {
    if (!session) return;
    link.reset();
    layer.dataset['ready'] = 'false';
    frame.src = playUrl(place, session.projectId, state !== null && session.states.some(s => s.id === state) ? stateId(state) : null);
    status.textContent = 'Loading';
  }
  function focusGame(): void {
    if (!session?.play || session.pip) return;
    frame.focus({ preventScroll: true });
    try { frame.contentWindow?.focus(); } catch { /* not loaded */ }
  }

  function placeBox(): void {
    if (layer.hidden) return;
    const outer = workspace.getBoundingClientRect(), inner = host.getBoundingClientRect();
    layer.style.left = inner.left - outer.left + 'px'; layer.style.top = inner.top - outer.top + 'px';
    layer.style.width = inner.width + 'px'; layer.style.height = inner.height + 'px';
    const box = liveFrameBox(inner.width, inner.height, { pip: session?.pip ?? false, bar: session?.play ? 44 : 80 });
    stage.style.left = box.left + 'px'; stage.style.top = box.top + 'px'; stage.style.width = box.width + 'px'; stage.style.height = box.height + 'px';
    const scale = box.width / DESIGN.width;
    frame.style.transform = 'scale(' + scale + ')';
    // The overlay draws its property box at 1 / scale, so it stays readable in a small box.
    if (session && session.scale !== scale) { session.scale = scale; link.post({ tux: 'layout', scale }); }
  }
  const resizer = new ResizeObserver(() => placeBox());
  resizer.observe(host);
  scope.observe(resizer);
  scope.onWindow(window, 'resize', () => placeBox());

  function setPip(pip: boolean): void {
    if (!session) return;
    session.pip = pip; layer.dataset['pip'] = String(pip);
    show.textContent = pip ? 'Expand' : 'Show on canvas';
    show.title = pip ? 'Bring the game back to full size' : 'Show the canvas and keep the game in a small box';
    placeBox();
    if (session.screenNow) hooks.follow(session.screenNow, pip);
    focusGame();
  }
  function drawStates(): void {
    const s = session;
    if (!s) return;
    states.replaceChildren(...s.states.map(item => {
      const chip = button(item.id, item.title, () => chooseState(item.id));
      chip.setAttribute('aria-pressed', String(item.id === s.state));
      return chip;
    }), conceptBox);
  }
  function chooseState(state: string): void {
    if (!session) return;
    session.state = state;
    // A ready page enters the state itself (it reloads, then says ready again); else load it directly.
    if (link.ready) link.post({ tux: 'enter', state }); else navigate(state);
    drawStates();
    hooks.stateChosen(state);
  }
  function setMode(key: Mode, value: boolean): void {
    if (!session) return;
    session.modes[key] = value;
    toolButtons.get(key)?.setAttribute('aria-pressed', String(value));
    link.post({ tux: 'mode', ...session.modes });
  }
  function setConcept(change: ConceptChange): void {
    if (!session) return;
    const c: ConceptState = { ...session.concept, ...change };
    if (!c.url) c.on = false;
    session.concept = c;
    conceptToggle.disabled = !c.url; conceptToggle.setAttribute('aria-pressed', String(c.on));
    conceptToggle.title = c.url ? 'Show the concept "' + c.title + '" over the page' : c.reason;
    conceptOpacity.value = String(Math.round(c.opacity * 100)); conceptBlend.value = c.blend;
    conceptOpacity.disabled = conceptBlend.disabled = !c.on;
    conceptBox.hidden = session.play;
    link.post(conceptMessage(c));
  }
  function drawPeople(): void {
    const list = session?.people ?? [];
    people.hidden = !list.length;
    people.replaceChildren(...list.slice(0, 6).map(item => { const chip = el('span', 'live-person', liveInitials(item.name)); chip.title = item.name + (item.state ? ' \u00b7 ' + item.state : ''); return chip; }));
    people.title = list.length ? 'Also on this screen: ' + list.map(item => item.name).join(', ') : '';
  }
  /** Insert a component of the registry (Edit mode turns on). at: design pixels, or null for the page default. */
  function insert(component: string, at: [number, number] | null): boolean {
    const id = componentId(component);
    if (!session || layer.hidden || session.play || !id) return false;
    if (!session.modes.edit) setMode('edit', true);
    link.post({ tux: 'insert', component: id, at });
    return true;
  }
  const dragged = (event: DragEvent): boolean => [...(event.dataTransfer?.types ?? [])].includes(LIVE_COMPONENT_MIME);
  scope.onDocument(document, 'dragstart', event => { if (!layer.hidden && session && !session.play && !session.pip && dragged(event)) drop.hidden = false; });
  scope.onDocument(document, 'dragend', () => { drop.hidden = true; });
  scope.onElement(drop, 'dragover', event => { if (dragged(event) && event.dataTransfer) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } });
  scope.onElement(drop, 'drop', event => {
    event.preventDefault(); drop.hidden = true;
    const component = event.dataTransfer?.getData(LIVE_COMPONENT_MIME) ?? '';
    if (component) insert(component, liveDropPoint(event.clientX, event.clientY, stage.getBoundingClientRect(), session?.scale ?? null));
  });
  function drawCrumbs(): void {
    const s = session;
    if (!s) return;
    const trail = s.trail.slice(-5);
    crumbs.replaceChildren(...trail.flatMap((item, index) => {
      const last = index === trail.length - 1;
      const part = button(item.title, last ? 'Current screen' + (s.key ? ' \u00b7 ' + s.key : '') : 'Visited screen', () => hooks.reveal(item.id), last ? 'live-crumb current' : 'live-crumb');
      return index ? [el('span', 'live-sep', '>'), part] : [part];
    }));
    if (!trail.length) crumbs.append(el('span', 'live-crumb', s.key ? 'Unknown screen \u00b7 ' + s.key : 'Waiting for the page'));
  }
  function drawMap(): void {
    if (minimap.hidden || !session) return;
    const frames: { id: string; x: number; y: number }[] = [];
    for (const item of hooks.layout().frames) if (typeof item.x === 'number' && typeof item.y === 'number' && Number.isFinite(item.x) && Number.isFinite(item.y)) frames.push({ id: item.id, x: item.x, y: item.y });
    const context = minimap.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, minimap.width, minimap.height);
    if (!frames.length) { session.map = null; return; }
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const f of frames) { left = Math.min(left, f.x); top = Math.min(top, f.y); right = Math.max(right, f.x + FRAME_W); bottom = Math.max(bottom, f.y + FRAME_H); }
    const scale = Math.min((minimap.width - 12) / (right - left), (minimap.height - 12) / (bottom - top));
    const visited = new Set(session.trail.map(item => item.id));
    session.map = { left, top, scale, frames };
    for (const item of frames) {
      context.fillStyle = item.id === session.screenNow ? '#f0f0f0' : visited.has(item.id) ? '#8a8a8a' : '#4a4a4a';
      context.fillRect(6 + (item.x - left) * scale, 6 + (item.y - top) * scale, Math.max(3, FRAME_W * scale), Math.max(2, 270 * scale));
    }
  }
  scope.onElement(minimap, 'click', event => {
    const map = session?.map;
    if (!map || !session) return;
    const box = minimap.getBoundingClientRect();
    const x = (event.clientX - box.left - 6) / map.scale + map.left, y = (event.clientY - box.top - 6) / map.scale + map.top;
    const hit = map.frames.find(item => x >= item.x && x <= item.x + FRAME_W && y >= item.y && y <= item.y + FRAME_H);
    if (hit) { if (!session.pip) setPip(true); hooks.reveal(hit.id); }
  });

  function open(request: OpenRequest): void {
    const firstOpen = !session || layer.hidden;
    const previous = session;
    // Each new view starts with every mode off: Play never inherits a mode of the Live view.
    const fresh = firstOpen || !previous || previous.play !== request.play;
    const sameProject = loadedProject === request.projectId;
    const state = request.state ?? request.defaultState ?? request.states[0]?.id ?? '';
    session = {
      projectId: request.projectId, screen: request.screen, title: request.title, state, states: request.states, play: request.play, pip: false,
      modes: fresh || !previous ? modesOff() : previous.modes, scale: null,
      trail: firstOpen || !previous ? [] : previous.trail, screenNow: previous?.screenNow ?? null, key: previous?.key ?? '',
      concept: { on: false, opacity: 0.5, blend: 'normal', url: null, title: 'concept', reason: 'Looking for a concept of this screen' },
      people: previous?.people ?? [], map: null,
    };
    layer.hidden = false; layer.dataset['play'] = String(request.play); layer.dataset['pip'] = 'false';
    heading.textContent = request.play ? 'Play' : 'Live \u00b7 ' + request.title;
    exit.textContent = request.play ? 'Exit Play \u00b7 ' + LIVE_LEAVE.label : 'Close \u00b7 Esc';
    states.hidden = tools.hidden = request.play; show.hidden = mapToggle.hidden = !request.play; crumbs.hidden = !request.play; minimap.hidden = !request.play;
    show.textContent = 'Show on canvas';
    for (const [key, item] of toolButtons) item.setAttribute('aria-pressed', String(session.modes[key]));
    drawStates(); drawCrumbs(); drawPeople(); setConcept({});
    if (!sameProject) { loadedProject = request.projectId; navigate(state); }
    else if (link.ready) { if (fresh) link.post({ tux: 'mode', ...session.modes, panel: false }); link.post({ tux: 'enter', state }); }
    else navigate(state);
    placeBox(); drawMap();
    if (request.play) focusGame(); else exit.focus({ preventScroll: true });
    hooks.opened(session.screen, request.play);
  }
  function close(): boolean {
    if (layer.hidden || !session) return false;
    layer.hidden = true;
    const was = session;
    was.pip = false;
    // Unload the page: a hidden game page keeps its timers, videos and sound.
    link.reset();
    layer.dataset['ready'] = 'false';
    frameKeys?.(); frameKeys = null;
    scope.clear(loadTimer); loadTimer = null;
    frame.src = 'about:blank'; loadedProject = null; status.textContent = '';
    hooks.focusCanvas();
    hooks.closed(was.screenNow ?? was.screen, was.play);
    return true;
  }

  // Same origin: the leave shortcut must work while the page has the keyboard focus. A page can stop
  // every keydown in a capture listener that it registered first; keyup is the fallback, and the
  // bridge also posts `leave`.
  scope.onElement(frame, 'load', () => {
    frameKeys?.(); frameKeys = null;
    if (!session || layer.hidden) return;
    const win = frame.contentWindow;
    if (win) {
      const onKey = (event: KeyboardEvent) => { if (LIVE_LEAVE.test(event)) { event.preventDefault(); event.stopImmediatePropagation(); close(); } };
      try {
        win.addEventListener('keydown', onKey, true); win.addEventListener('keyup', onKey, true);
        frameKeys = () => { try { win.removeEventListener('keydown', onKey, true); win.removeEventListener('keyup', onKey, true); } catch { /* the page is gone */ } };
      } catch { /* another origin: the Exit control and the leave message stay */ }
    }
    const started = frame.src;
    scope.clear(loadTimer);
    loadTimer = scope.timeout(() => { loadTimer = null; if (session && !link.ready && frame.src === started && !layer.hidden) status.textContent = 'No live bridge in this page'; }, 4000);
    focusGame();
  });
  scope.add(() => { frameKeys?.(); frameKeys = null; });
  scope.onDocument(document, 'keydown', event => { if (!layer.hidden && LIVE_LEAVE.test(event)) { event.preventDefault(); event.stopImmediatePropagation(); close(); } }, true);

  link.on('ready', () => {
    // Tests and styles read the state of the page: true from `ready` until the next load.
    layer.dataset['ready'] = 'true';
    status.textContent = 'Ready';
    focusGame();
  });
  link.on('state', message => {
    const s = session;
    if (!s) return;
    s.key = message.key ?? '';
    s.screenNow = message.screen;
    if (message.state !== null && s.states.some(item => item.id === message.state)) { s.state = message.state; drawStates(); }
    const title = s.screenNow ? hooks.title(s.screenNow) : null;
    const last = s.trail[s.trail.length - 1];
    if (s.screenNow && last?.id !== s.screenNow) { s.trail.push({ id: s.screenNow, title: title ?? s.screenNow }); if (s.trail.length > TRAIL_MAX) s.trail.shift(); }
    status.textContent = s.key; drawCrumbs(); drawMap();
    hooks.state(message, s.pip);
  });
  link.on('selected', message => {
    const s = session;
    if (!s || !message.element) return;
    hooks.selected({ screen: s.screenNow ?? message.element.screen, state: s.state, key: s.key || message.element.stateKey, element: message.element });
  });
  link.on('changed', message => hooks.changed(message.what));
  link.on('tree', message => { if (session && !session.play) hooks.tree(message); });
  link.on('inserted', message => hooks.inserted(message));
  // The bridge sees Alt+Shift+X first (its capture listener runs before the page): it asks to leave.
  link.on('leave', () => { close(); });

  return {
    open, close, place: placeBox,
    /** A message to the page; it waits for `ready` when the page loads. */
    post: (message: ToPage) => link.post(message),
    isOpen: () => !layer.hidden,
    /** Load the page again (its build config changed: component templates, tokens). Not in Play. */
    reload(): void { if (session && !layer.hidden && !session.play) navigate(session.state); },
    /** Escape from the application: picture in picture first, then close. */
    escape(): boolean { if (layer.hidden || !session) return false; if (session.pip) { setPip(false); return true; } return close(); },
    blocking: () => !layer.hidden && !session?.pip,
    current: (): ViewNow | null => (layer.hidden || !session ? null : { screen: session.screen, state: session.state, play: session.play, now: session.screenNow }),
    /** index: the 1-based instance of a repeated ID ([*]). */
    select(id: string, index: number | null = null): void { link.post(index !== null && Number.isInteger(index) ? { tux: 'select', id, index } : { tux: 'select', id }); },
    insert, setMode,
    setConcept(change: ConceptChange): void { if (session && !layer.hidden) setConcept(change); },
    concept: (): ConceptState | null => (session ? { ...session.concept } : null),
    setPeople(list: readonly C.Presence[]): void { if (!session) return; session.people = list; drawPeople(); },
    user(name: string): void { if (name) link.post({ tux: 'user', name }); },
    /** The project closes: the view forgets its session. */
    closeProject(): void { close(); session = null; },
    /** Tests: the link counters and the frame. */
    debug: (): { ready: boolean; stats: LinkStats; frame: HTMLIFrameElement; queued: { incoming: number; outgoing: number } } => ({ ready: link.ready, stats: link.stats(), frame, queued: link.queued() }),
    dispose(): void { close(); session = null; scope.dispose(); },
  };
}
