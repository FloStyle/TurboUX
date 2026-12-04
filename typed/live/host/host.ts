// The live host: glue between the canvas of the application and a live project of the service.
// It lists the live projects, opens a project as a canvas document, draws the frame badges (through
// flow.js), runs the Live view and Play, follows the screens, feeds the React panels (typed mount
// API of mount.tsx), and adds the live tools to the shell (user name, layers, palette, Inputs,
// concept, export entries). The legacy canvas code talks to it only through LegacyBridge.
import { createLiveClient, type LiveClient } from '../api.ts';
import * as G from '../guards.ts';
import { createLiveMount, LIVE_CSS, type Disposer, type LiveMount } from '../mount.tsx';
import type { LiveHooks } from '../store.ts';
import type { C, ProjectEntryView } from '../views.ts';
import { el, downloadText, Scope } from './dom.ts';
import { conceptUrl, fileName, intakeUrl, itemName, liveFilesPrefix, projectId, safePath, screenId, stateId, type Place, type ProjectId, type ScreenId } from './ids.ts';
import { liveBadges, liveChangedKinds, liveProjectOf, liveIntentsOf, livePickConcept, livePresenceOn, liveScreen, screenFacts, type Badge, type LiveScreen, type ScreenFacts } from './logic.ts';
export { liveProjectOf } from './logic.ts';
import { canvasProject, startFeed, userStore, type CanvasProject, type Feed, type ServiceConnection } from './project.ts';
import { createExportEntries, createUserMenu, drawInputs, umgReport } from './tools.ts';
import { createLiveView, type CanvasLayout, type SelectedElement } from './view.ts';

/**
 * What the legacy canvas code gives the host (src/main.js builds it from flow.js and the editor).
 * Every value that crosses this boundary from untyped code is checked by the host.
 */
export interface LegacyBridge {
  /** The session connection of the local service, or null (a file: no service). */
  service: Promise<ServiceConnection | null>;
  /** The screens of the canvas project on display (`working.screens`), unchecked. */
  screens(): readonly unknown[];
  /** Frame positions, the frame that the page follows, the selected frame. */
  layout(): CanvasLayout;
  /** Mark the frame of the screen that the page shows, select it; pan: keep it in view. */
  follow(screen: string, pan: boolean): void;
  /** Select a frame and bring it into view. */
  reveal(screen: string): void;
  /** Draw the frames again (badges changed). */
  redraw(): void;
  /** Load a project document in a canvas tab. */
  openDocument(project: CanvasProject, revision: number): Promise<void>;
  /** A short message in the feedback line of the canvas. */
  toast(text: string): void;
  /** The canvas element that the Live view covers, and the element that holds the layer. */
  elements(): { workspace: HTMLElement; canvas: HTMLElement } | null;
}

/** The hooks of the canvas (flow.js `liveCanvas`). */
export interface CanvasHooks {
  handles(screen: unknown): boolean;
  open(id: string, play: boolean): void;
  isOpen(): boolean;
  blocking(): boolean;
  escape(): boolean;
  badges(screen: unknown): Badge[];
  selected(id: string | null): void;
}
/** What the host gives the legacy code. */
export interface LiveHostApi {
  /** True when the service answered: the live projects are known. */
  ready: Promise<boolean>;
  projects(): readonly ProjectEntryView[];
  onProjects(fn: (projects: readonly ProjectEntryView[]) => void): () => void;
  active(): ProjectId | null;
  /** The canvas shows another project document (or none). */
  attach(working: unknown): void;
  user(): string;
  /** Open a live project in a canvas tab. Rejects with a message for the user. */
  open(id: string): Promise<void>;
  canvas: CanvasHooks;
  dispose(): void;
}

const SECTION_MESSAGE = 'Select a live screen first (canvas or Live view).';

export function createLiveHost(bridge: LegacyBridge, place: Place = { origin: location.origin }): LiveHostApi {
  const scope = new Scope();
  const $ = (id: string): HTMLElement | null => document.getElementById(id);
  const message = (text: string) => bridge.toast(text);
  let client: LiveClient | null = null;
  let connection: ServiceConnection | null = null;
  let projects: readonly ProjectEntryView[] = [];
  const listeners = new Set<(p: readonly ProjectEntryView[]) => void>();
  let active: ProjectId | null = null, liveSelected: ScreenId | null = null;
  let mount: LiveMount | null = null, feed: Feed | null = null;
  const facts = new Map<string, ScreenFacts>();
  let factsSig = '';
  let presence: readonly C.Presence[] = [];
  let presenceSig = '', lastPulse: G.PulseView | null = null, firstPulse = true;
  let tree: unknown = null, lastState: { screen: string | null; state: string | null } | null = null;
  let pendingConcept: { url: string; opacity: number; blend: 'normal' | 'difference' } | null = null;
  const specs = new Map<string, C.Intent[] | null>();

  const ready: Promise<boolean> = (async () => {
    connection = await bridge.service.catch(() => null);
    const c = connection;
    if (!c?.key || scope.disposed) return false;
    // The key getter follows a new session key after a restart of the service (service-ui reads it again).
    client = createLiveClient({ key: () => c.currentKey?.() ?? c.key, refreshKey: async () => c.refreshKey?.() });
    const r = await client.projects();
    if (r.ok) projects = r.value; else message('Live projects unavailable: ' + r.message);
    for (const fn of listeners) fn(projects);
    return true;
  })();
  const refreshKey = async (): Promise<unknown> => connection?.refreshKey?.().catch(() => null);

  // ---------- user name ----------
  const users = userStore();
  let user = users.get();
  const userMenu = createUserMenu(scope, name => { user = name; users.set(name); userMenu.draw(name); view?.user(name); feed?.sendPresence(true); message('Name saved: ' + name); });
  $('quick-tools')?.prepend(userMenu.element);
  userMenu.draw(user);

  // ---------- inspector, layers, inputs, rail ----------
  const inspector = el('aside', 'live-inspector'); inspector.id = 'live-inspector'; inspector.hidden = true; inspector.setAttribute('aria-label', 'Live screen inspector');
  // The Layers panel draws its own heading: the box has none (it showed the title twice).
  const layersBox = el('section', 'live-layers'); layersBox.hidden = true; layersBox.setAttribute('aria-label', 'Layers of the current state');
  const inputsBox = el('section', 'live-inputs'); inputsBox.id = 'live-inputs'; inputsBox.hidden = true;
  const elementBox = el('section', 'live-element-box'); elementBox.hidden = true;
  const screenBox = el('section', 'live-screen-box');
  inspector.append(layersBox, inputsBox, elementBox, screenBox);
  $('shell-right')?.prepend(inspector);
  const railPanel = el('section', 'live-rail-panel'); railPanel.id = 'live-rail-panel'; railPanel.hidden = true;
  $('shell-left')?.append(railPanel);
  scope.add(() => { inspector.remove(); railPanel.remove(); });
  const railButtons: HTMLButtonElement[] = [];
  let railSep: HTMLElement | null = null;
  const regions: { rail: Disposer | null; inspector: Disposer | null; element: Disposer | null; layers: Disposer | null } = { rail: null, inspector: null, element: null, layers: null };
  function release(name: keyof typeof regions): void { const d = regions[name]; regions[name] = null; try { d?.(); } catch { /* the root is gone */ } }
  scope.onDocument(document, 'turboui-panel', event => { if (event.detail === 'live') return; railPanel.hidden = true; release('rail'); for (const b of railButtons) b.setAttribute('aria-pressed', 'false'); });

  const elements = bridge.elements();
  const view = elements ? createLiveView({ workspace: elements.workspace, host: elements.canvas, place, hooks: {
    title: id => bridge.layout().frames.find(frame => frame.id === id)?.title ?? null,
    layout: () => bridge.layout(),
    follow: (id, pan) => bridge.follow(id, pan),
    reveal: id => bridge.reveal(id),
    user: () => user,
    state: (m, pip) => { lastState = { screen: m.screen, state: m.state }; if (m.screen) bridge.follow(m.screen, pip); drawPresence(); feed?.sendPresence(false); if (!inputsBox.hidden) void showInputs(); },
    stateChosen: () => { feed?.sendPresence(false); if (!inputsBox.hidden) void showInputs(); },
    selected: m => showElement(m),
    changed: what => { mount?.refresh(what); void refreshFacts(); },
    tree: m => { tree = m; drawTree(); },
    inserted: m => { message(m.ok ? 'Inserted ' + m.component + (m.id ? ' as ' + m.id : '') + '. Move it in the page; the change is an override record.' : 'Insert failed: ' + (m.error ?? m.component)); },
    opened: (id, play) => { tree = null; lastState = null; layersBox.hidden = play; drawTree(); if (!inputsBox.hidden) void showInputs(); void loadConcept(id); drawPresence(); feed?.sendPresence(true); },
    closed: (id, play) => { release('element'); elementBox.hidden = true; release('layers'); layersBox.hidden = true; tree = null; if (play && id) bridge.follow(id, true); void refreshFacts(); feed?.sendPresence(true); },
    focusCanvas: () => elements.canvas.focus({ preventScroll: true }),
  } }) : null;
  scope.add(() => view?.dispose());

  function screens(): LiveScreen[] { const out: LiveScreen[] = []; for (const s of bridge.screens()) { const l = liveScreen(s); if (l) out.push(l); } return out; }
  function screenOf(id: string | null): LiveScreen | null { return id === null ? null : screens().find(s => s.id === id) ?? null; }

  function showElement(m: SelectedElement): void {
    if (!active || !mount) return;
    elementBox.hidden = false;
    try { regions.element = mount.mountElement(elementBox, m); } catch (error) { elementBox.replaceChildren(el('p', 'live-note', 'Element panel failed: ' + errorText(error))); }
  }
  function showScreen(id: ScreenId | null): void {
    const screen = screenOf(id);
    inspector.hidden = !active || !screen;
    if (!screen || !mount) return;
    if (!inputsBox.hidden) void showInputs();
    try { release('inspector'); regions.inspector = mount.mountInspector(screenBox, screen.id); } catch (error) { screenBox.replaceChildren(el('p', 'live-note', 'Inspector panel failed: ' + errorText(error))); }
  }
  function drawTree(): void {
    if (layersBox.hidden || !mount) return;
    try { regions.layers = mount.mountLayers(layersBox, tree); } catch (error) { message('Layers panel failed: ' + errorText(error)); }
  }
  /** The screen and state that the tools follow: the Live view first, then the canvas selection. */
  function focusScreen(): { screen: ScreenId; state: string | null } | null {
    const current = view?.current();
    if (current) { const now = screenId(current.now); return { screen: now ?? current.screen, state: now && now !== current.screen ? lastState?.state ?? null : current.state }; }
    const screen = screenOf(liveSelected);
    return screen ? { screen: screen.id, state: screen.defaultState } : null;
  }
  async function showInputs(): Promise<void> {
    const target = focusScreen(), id = active, c = client;
    const close = () => { inputsBox.hidden = true; };
    if (!target || !id || !c) { drawInputs(inputsBox, { screen: null, state: null, intents: [], reason: 'Select a live screen.' }, close); return; }
    let intents = specs.get(target.screen);
    let reason = '';
    if (intents === undefined) {
      const r = await c.spec(id, target.screen);
      if (active !== id) return;
      if (r.ok) { intents = r.value.exists ? r.value.intents : null; specs.set(target.screen, intents); }
      else if (r.kind === 'not-found') { intents = null; specs.set(target.screen, null); }
      else { intents = null; reason = 'The screen spec did not load: ' + r.message; }
    }
    const state = target.state ?? '';
    const list = intents ? liveIntentsOf(intents, state) : [];
    if (!intents && !reason) reason = 'No screen spec for ' + target.screen + ' yet (tux freeze writes it).';
    if (intents && !list.length) reason = 'The screen spec declares no intent for ' + state + '.';
    drawInputs(inputsBox, { screen: target.screen, state: target.state, intents: list, reason }, close);
  }

  // ---------- concept ----------
  async function loadConcept(screen: ScreenId): Promise<void> {
    const id = active, c = client;
    if (!id || !c || !view) return;
    const r = await c.concepts(id, screen);
    if (active !== id) return;
    const pick = r.ok ? livePickConcept(r.value.concepts, view.current()?.state ?? null) : null;
    const url = pick ? safePath(place, pick.imageUrl, [liveFilesPrefix(id, 'concept')]) ?? (pick.image ? conceptUrl(place, id, screen, pick.id, pick.image) : null) : null;
    const reason = r.ok ? 'This screen has no concept picture.' : r.kind === 'not-found' ? 'This server has no concepts route yet.' : 'Concepts did not load: ' + r.message;
    view.setConcept(url && pick ? { url, title: pick.title, reason: '' } : { url: null, reason });
    const asked = pendingConcept;
    pendingConcept = null;
    if (asked) view.setConcept({ url: asked.url, title: 'concept', on: true, opacity: asked.opacity, blend: asked.blend });
  }
  /** From the panels: show a concept picture over the page (null hides it). */
  function showConcept(c: { url: string; opacity: number; blend: 'normal' | 'difference' } | null): void {
    if (!view || !active) return;
    if (c === null) { pendingConcept = null; view.setConcept({ on: false }); return; }
    const url = safePath(place, c.url, [liveFilesPrefix(active, 'concept')]);
    if (!url) { message('Refused a concept picture outside the project.'); return; }
    const current = view.current();
    // The opacity slider of the panel calls this often: no new read while the view shows a screen.
    if (current && !current.play) { view.setConcept({ url, title: 'concept', on: true, opacity: c.opacity, blend: c.blend }); return; }
    const target = focusScreen();
    if (!target) { message('Select a live screen to show its concept.'); return; }
    pendingConcept = { url, opacity: c.opacity, blend: c.blend };
    openScreen(target.screen, null, false);
  }

  // ---------- palette ----------
  function insertComponent(component: string): void {
    if (!view) return;
    const current = view.current();
    if (current && !current.play) { if (view.insert(component, null)) message('Inserted ' + component + ' in Edit mode. Move it in the page; the change is an override record.'); return; }
    const target = focusScreen();
    if (!target) { message('Select a live screen, then insert the component.'); return; }
    openScreen(target.screen, null, false);
    view.insert(component, null);
    message('Opening the Live view of ' + target.screen + ' to insert ' + component + '.');
  }
  function openRail(section: string, mountIt: (container: HTMLElement) => Disposer): void {
    document.dispatchEvent(new CustomEvent('turboui-panel', { detail: 'live' }));
    $('flow-workspace')?.classList.remove('left-collapsed');
    release('rail');
    railPanel.hidden = false; railPanel.dataset['section'] = section;
    for (const b of railButtons) b.setAttribute('aria-pressed', String(b.dataset['section'] === section));
    try { regions.rail = mountIt(railPanel); } catch (error) { railPanel.replaceChildren(el('p', 'live-note', section + ' failed: ' + errorText(error))); }
  }
  function openPalette(): void { if (mount) { const m = mount; openRail('palette', c => m.mountPalette(c)); } }

  // ---------- export menu ----------
  const targetOrSay = (): { id: ProjectId; c: LiveClient; screen: ScreenId } | null => {
    const target = focusScreen();
    if (!target || !active || !client) { message(SECTION_MESSAGE); return null; }
    return { id: active, c: client, screen: target.screen };
  };
  /** The pack of the latest contract, or null when the screen has none (asked first: no 404 in the console). */
  async function packOf(c: LiveClient, id: ProjectId, screen: ScreenId): Promise<{ ok: true; text: string | null } | { ok: false; message: string }> {
    const list = await c.contracts(id);
    if (list.ok && !list.value.contracts.some(k => k.screen === screen && k.latest)) return { ok: true, text: null };
    const r = await c.pack(id, screen, null);
    return r.ok ? { ok: true, text: r.value } : r.kind === 'not-found' ? { ok: true, text: null } : { ok: false, message: r.message };
  }
  const hasCap = (name: string): boolean => projects.find(p => p.id === active)?.capabilities.some(x => x === name) ?? false;
  const exportEntries = createExportEntries(scope, document.querySelector('.export-menu > div'), {
    scene: () => void (async () => {
      const t = targetOrSay(); if (!t) return;
      const s = await t.c.scene(t.id, t.screen);
      if (s.ok) { downloadText(fileName(t.screen + '.scene.json'), JSON.stringify(s.value, null, 2)); message('Scene JSON of ' + t.screen + ' downloaded.'); return; }
      if (s.kind === 'not-found' && !hasCap('scene')) {
        const k = await t.c.contract(t.id, t.screen, null);
        if (k.ok) { downloadText(fileName(t.screen + '.contract.json'), JSON.stringify(k.value, null, 2)); message('Scene export waits for the server (no scene route yet). The contract JSON of ' + t.screen + ' was downloaded instead.'); return; }
      }
      message(s.kind === 'not-found' ? (s.message && !/^Not found$|^HTTP 404$/.test(s.message) ? s.message : 'No contract for ' + t.screen + ': freeze the screen first (Contracts panel).') : 'Scene export failed: ' + s.message);
    })(),
    pack: () => void (async () => {
      const t = targetOrSay(); if (!t) return;
      const r = await packOf(t.c, t.id, t.screen);
      if (!r.ok) message('Pack failed: ' + r.message);
      else if (r.text === null) message('No pack for ' + t.screen + ': freeze the screen first (Contracts panel).');
      else { downloadText(fileName(t.screen + '.pack.md'), r.text, 'text/markdown'); message('Pack of ' + t.screen + ' downloaded.'); }
    })(),
    umg: () => void (async () => {
      const t = targetOrSay(); if (!t) return;
      const p = await packOf(t.c, t.id, t.screen);
      if (!p.ok) { message('UMG mapping report failed: ' + p.message); return; }
      const pack = p.text ?? '_No contract pack for this screen: freeze the screen first._\n';
      const b = await t.c.bindings(t.id);
      if (!b.ok && b.kind !== 'not-found') { message('UMG mapping report failed: ' + b.message); return; }
      downloadText(fileName(t.screen + '.umg-mapping.md'), umgReport(t.screen, pack, b.ok ? b.value : null, !b.ok && !hasCap('bindings')), 'text/markdown');
      message('UMG mapping report of ' + t.screen + ' downloaded.');
    })(),
    single: () => void exportSingle(),
  });
  async function exportSingle(): Promise<void> {
    const id = active, c = client;
    if (!id || !c) { message(SECTION_MESSAGE); return; }
    const r = await c.startJob(id, 'export', {}, user || null);
    if (!r.ok) { message(r.kind === 'conflict' ? 'Another job runs for this project. Try again when it ends.' : 'Export job failed: ' + r.message); return; }
    message('Export job started. The link comes here when the file is ready.');
    for (let i = 0; i < 600 && active === id && !scope.disposed; i++) {
      await new Promise<void>(resolve => { scope.timeout(resolve, 1500) ?? resolve(); });
      const j = await c.job(id, r.value.jobId);
      if (!j.ok) { message('Export job status lost: ' + j.message); return; }
      if (j.value.status === 'running') continue;
      const share = j.value.status === 'done' ? safePath(place, j.value.result?.['share'], [liveFilesPrefix(id, 'share')]) : null;
      if (!share) { message('Export job ' + j.value.status + '. ' + (j.value.error ?? j.value.log.filter(Boolean).slice(-1)[0] ?? '')); return; }
      const bytes = j.value.result?.['bytes'];
      const link = el('a', '', 'Download the single HTML file');
      link.href = share; link.download = ''; link.target = '_blank'; link.rel = 'noopener';
      $('canvas-feedback')?.replaceChildren('Export ready (' + Math.round((typeof bytes === 'number' ? bytes : 0) / 1048576) + ' MB): ', link);
      return;
    }
  }
  const drawExport = () => exportEntries.draw(active !== null, focusScreen()?.screen ?? null);
  const exportMenu = document.querySelector('.export-menu');
  if (exportMenu instanceof HTMLDetailsElement) scope.onElement(exportMenu, 'toggle', () => { if (exportMenu.open) drawExport(); });

  // The Elements and Inputs tools of the application serve a live project too. A capture listener on
  // the document runs before the listeners of the buttons; it takes the click only for a live project.
  scope.onDocument(document, 'click', event => {
    if (!active || !(event.target instanceof Element)) return;
    const tool = event.target.closest('#canvas-components, #canvas-add-element, #canvas-inputs');
    if (!tool) return;
    event.stopImmediatePropagation(); event.preventDefault();
    if (tool.id !== 'canvas-inputs') { openPalette(); return; }
    inputsBox.hidden = !inputsBox.hidden;
    if (!inputsBox.hidden) { if (inspector.hidden && liveSelected) showScreen(liveSelected); inspector.hidden = false; void showInputs(); inputsBox.scrollIntoView({ block: 'nearest' }); }
  }, true);

  // ---------- pulse and presence ----------
  function applyPulse(p: G.PulseView, real: boolean): void {
    const kinds = liveChangedKinds(lastPulse ? { revision: lastPulse.revision, revisions: lastPulse.revisions } : null, { revision: p.revision, revisions: real ? p.revisions : null });
    lastPulse = p;
    // The panels take a real pulse themselves (they reload the kinds that changed, once). The
    // synthetic pulse of an older server (no presence, no kinds) is not fed: the host refreshes.
    if (real) mount?.pulse(p);
    if (real) {
      // Only the other users draw badges: the own presence must not redraw the canvas.
      const sig = JSON.stringify(p.presence.filter(item => item.name !== user).map(item => [item.name, item.screen, item.state]));
      if (sig !== presenceSig) { presenceSig = sig; presence = p.presence; drawPresence(); if (!firstPulse) bridge.redraw(); }
    }
    firstPulse = false;
    if (!kinds.length) return;
    void refreshFacts();
    if (!real) for (const kind of kinds) mount?.refresh(kind);
    for (const kind of kinds) if (kind === 'overrides' || kind === 'feedback' || kind === 'provenance') view?.post({ tux: 'reload', what: kind });
  }
  function drawPresence(): void {
    const current = view?.current();
    view?.setPeople(current ? livePresenceOn(presence, current.now ?? current.screen, user) : []);
  }
  const server = (ok: boolean, retry: number) => document.dispatchEvent(new CustomEvent('turboux-server', { detail: { ok, retry, source: 'live' } }));
  scope.onDocument(document, 'turboux-server-retry', () => feed?.retryNow());
  function startUpdates(id: ProjectId, c: LiveClient): void {
    stopUpdates();
    feedScope = new Scope();
    feed = startFeed({
      client: c, project: id, capabilities: projects.find(p => p.id === id)?.capabilities ?? [], place, scope: feedScope,
      onPulse: applyPulse, onServer: server, onMessage: message, refreshKey,
      presence: () => { if (!user) return null; const t = focusScreen(); return { name: user, screen: t?.screen ?? null, state: t ? stateId(t.state) : null }; },
    });
  }
  let feedScope: Scope | null = null;
  function stopUpdates(): void {
    feed?.stop(); feed = null; feedScope?.dispose(); feedScope = null;
    presence = []; presenceSig = ''; lastPulse = null; firstPulse = true;
  }
  scope.add(stopUpdates);

  async function refreshFacts(): Promise<void> {
    const id = active, c = client;
    if (!id || !c) return;
    const r = await c.summaryFacts(id);
    if (active !== id) return;
    if (!r.ok) { if (r.kind !== 'network') message('Live summary unavailable: ' + r.message); return; }
    const list = Array.isArray(r.value['screens']) ? r.value['screens'] : G.isObj(r.value['screens']) ? Object.values(r.value['screens']) : [];
    const next = new Map<string, ScreenFacts>();
    for (const item of list) { const f = screenFacts(item); if (f && G.isObj(item) && typeof item['id'] === 'string') next.set(item['id'], f); }
    // A redraw rebuilds the frames: only when a badge fact changed, so a double-click is not lost.
    const sig = JSON.stringify([...next].map(([id, f]) => [id, f.evidence, f.comments, f.lint, f.states?.length]));
    if (sig === factsSig) return;
    factsSig = sig;
    facts.clear();
    for (const [id, f] of next) facts.set(id, f);
    bridge.redraw();
  }
  function openScreen(id: string, state: string | null, play: boolean): void {
    const screen = screenOf(id);
    if (!screen || !view) { message('Unknown live screen: ' + id); return; }
    bridge.reveal(screen.id);
    const chosen = state !== null && screen.states.some(s => s.id === state) ? stateId(state) : null;
    view.open({ projectId: screen.project, screen: screen.id, title: screen.title, states: screen.states, state: chosen, defaultState: screen.defaultState, play });
  }

  function hooks(id: ProjectId): LiveHooks {
    return {
      openScreen: (screen, state) => openScreen(screen, state, false),
      selectElement: (element, index = null) => { if (view?.isOpen()) view.select(element, index); else message('Open the Live view of the screen to show element ' + element + '.'); },
      toast: message,
      changed: what => {
        void refreshFacts();
        if (what === 'overrides' || what === 'feedback' || what === 'provenance') view?.post({ tux: 'reload', what });
        // Templates and tokens are in the build config of the page: only a new load reads them.
        else if (what === 'components' || what === 'tokens') view?.reload();
      },
      user: () => user,
      insertComponent,
      showConcept,
      openIntake: name => {
        const n = itemName(name);
        if (!n) { message('Refused an intake name: ' + name.slice(0, 60)); return; }
        const url = intakeUrl(place, id, n);
        if (!window.open(url, '_blank', 'noopener')) message('Allow pop-ups to open the intake page: ' + url);
      },
    };
  }
  function mountPanels(id: ProjectId | null): void {
    for (const b of railButtons.splice(0)) b.remove();
    railSep?.remove(); railSep = null;
    for (const name of ['rail', 'inspector', 'element', 'layers'] as const) release(name);
    // The old project keeps timers in its store: dispose it before the next project mounts its own.
    try { mount?.dispose(); } catch { /* a failed dispose must not block the next project */ }
    mount = null; railPanel.replaceChildren(); railPanel.hidden = true;
    if (!id || !client) return;
    try { mount = createLiveMount({ client, projectId: id, on: hooks(id), selfPulse: false }); } catch (error) { message('Live panels failed: ' + errorText(error)); return; }
    installCss();
    // The public shell keeps its rail hidden and lists the panel tools in the Panels menu of the canvas
    // tool row: the live sections go there, after a "Live" label. Without that menu, they go to the rail.
    const panelsMenu = [...document.querySelectorAll('.canvas-contextbar details.app-menu')].find(item => item.querySelector(':scope > summary')?.textContent?.trim() === 'Panels');
    const rail = panelsMenu?.querySelector('.app-menu-body') ?? document.querySelector('.shell-rail');
    railSep = el('span', 'live-rail-sep', 'Live'); railSep.setAttribute('aria-hidden', 'true'); rail?.append(railSep);
    const m = mount;
    for (const section of m.sections) {
      const b = el('button', 'live-rail-button', section.title);
      b.type = 'button'; b.title = section.title + ' (live project)'; b.dataset['section'] = section.id; b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', () => openRail(section.id, c => m.mountSection(c, section.id)));
      rail?.append(b); railButtons.push(b);
    }
  }
  scope.add(() => mountPanels(null));

  function attach(working: unknown): void {
    const id = liveProjectOf(working);
    if (id === active) return;
    if (active) view?.closeProject();
    stopUpdates();
    active = id; facts.clear(); factsSig = ''; inspector.hidden = true; inputsBox.hidden = true; liveSelected = null; specs.clear(); tree = null; pendingConcept = null;
    document.body.dataset['live'] = id ? 'true' : 'false';
    userMenu.setHidden(!id); drawExport();
    if (!id) { mountPanels(null); return; }
    // First use: the name field opens once, so the first comment already has an author.
    if (!user) userMenu.setOpen(true);
    void ready.then(ok => { if (ok && active === id && client) { mountPanels(id); void refreshFacts(); startUpdates(id, client); } });
  }

  return {
    ready,
    projects: () => projects,
    onProjects(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    active: () => active,
    attach,
    user: () => user,
    async open(raw: string): Promise<void> {
      if (!await ready || !client) throw new Error('Live projects need the local service.');
      const id = projectId(raw);
      if (!id) throw new Error('Not a live project ID: ' + raw.slice(0, 80));
      const r = await client.canvas(id);
      if (!r.ok) throw new Error(r.kind === 'invalid' || r.kind === 'server' && r.status === 200 ? 'The service returned no canvas for ' + id : r.message);
      const doc = canvasProject(r.value);
      await bridge.openDocument(doc, doc.revision);
    },
    canvas: {
      handles: s => { const l = liveScreen(s); return Boolean(active && client && l?.project === active); },
      open: (id, play) => openScreen(id, null, play),
      isOpen: () => view?.isOpen() ?? false,
      blocking: () => view?.blocking() ?? false,
      escape: () => view?.escape() ?? false,
      badges: s => { const l = liveScreen(s); return l ? liveBadges(l.states.length, facts.get(l.id) ?? null, livePresenceOn(presence, l.id, user)) : []; },
      selected: id => { liveSelected = screenId(id); showScreen(liveSelected); feed?.sendPresence(false); },
    },
    dispose(): void { attach(null); listeners.clear(); scope.dispose(); },
  };
}

let cssDone = false;
function installCss(): void {
  if (cssDone || document.getElementById('live-panels-css')) { cssDone = true; return; }
  const style = el('style'); style.id = 'live-panels-css'; style.textContent = LIVE_CSS; document.head.append(style); cssDone = true;
}
function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }
