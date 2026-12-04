import { node } from './view.js';
import { createLiveView } from './live-view.js';
import { createLiveApi } from './live-api.js';
import { createLivePanels } from './live-panels.js';
import { liveSeedLayout, liveGraphOf } from './live-layout.js';
import { LIVE_USER_KEY, LIVE_USER_KEY_OLD, LIVE_TIMING, liveInitials, liveNextDelay, liveChangedKinds, livePresenceOn, liveIntentsOf, livePickConcept, liveDownload, liveTreeList, liveTreeMark, livePaletteList, liveInputsList } from './live-tools.js';
// Glue between the canvas and a live project of the local service: the project list of the picker,
// the frame badges, the Live view and Play, and the panels of the rail and the inspector.
// A project is live when its screens carry the `live` field; the project data comes from the service only.
// Routes of the gap-closing wave (pulse, presence, spec, components, concepts, scene, bindings) are optional:
// the server lists them in `capabilities`; an older server without the list falls back to the 404 test.

export function liveProjectOf(working) {
  return working?.screens?.find(screen => screen.live)?.live.project ?? null;
}

export function liveBadges(screen, facts, people = []) {
  // Badges stay short: the inspector shows the full facts.
  const badges = [];
  const states = screen?.live?.states?.length ?? facts?.states?.length ?? 0;
  if (states) badges.push({ kind: 'states', text: states + ' st', title: states + ' states' });
  if (facts?.evidence) badges.push({ kind: 'evidence', text: String(facts.evidence), title: 'Evidence level ' + facts.evidence });
  const comments = typeof facts?.comments === 'number' ? facts.comments : facts?.comments?.open ?? 0;
  if (comments) badges.push({ kind: 'comments', text: comments + ' c', title: comments + ' open comments' });
  const errors = facts?.lint?.error ?? 0;
  if (errors) badges.push({ kind: 'lint', text: errors + ' err', title: errors + ' lint errors' });
  for (const item of people) badges.push({ kind: 'user', text: liveInitials(item.name), title: item.name + ' is on this screen' + (item.state ? ' (' + item.state + ')' : '') });
  return badges;
}

export function createLiveHost({ service, getFlow, getEditor, openCanvas, message }) {
  const $ = id => document.getElementById(id);
  let api = null, refreshKey = () => null, projects = [], active = null, panels = null, cssDone = false, liveSelected = null;
  const facts = new Map();
  const listeners = new Set();
  const seg = value => encodeURIComponent(String(value));
  // Per open project: absent routes (404), pulse state, presence, the last tree and selection of the page.
  let routes = new Map(), pulse = null, presence = [], tree = null, treeSelected = null, lastState = null, specs = new Map(), pendingConcept = null;
  const ready = (async () => {
    const connection = await service;
    if (!connection?.key) return null;
    // The key getter follows a new session key after a restart of the service (service-ui reads it again).
    api = createLiveApi({ key: () => connection.currentKey?.() ?? connection.key });
    refreshKey = () => connection.refreshKey?.().catch(() => null);
    try { projects = await api.projects(); } catch (error) { projects = []; message('Live projects unavailable: ' + error.message); }
    for (const listener of listeners) listener(projects);
    return api;
  })();
  // Optional routes of the open project. A server that lists its `capabilities` (GET projects) sets each
  // route present or absent here, so a 404 of a present route (no spec, no concept for this screen) never
  // marks the route absent. An older server gives no list: the 404 test of optional() stays.
  const OPTIONAL_ROUTES = ['pulse', 'presence', 'spec', 'components', 'concepts', 'scene', 'bindings'];
  function capabilityRoutes(id) {
    const caps = projects.find(item => item.id === id)?.capabilities;
    return new Map(Array.isArray(caps) ? OPTIONAL_ROUTES.map(name => [name, caps.includes(name)]) : []);
  }
  // A route of this wave: the value, or null on 404. With no capability list, the generic "Not found"
  // answer of the server means that the route does not exist: the route is then marked absent for this project.
  async function optional(name, path) {
    if (routes.get(name) === false) return null;
    try { const value = await api.call(seg(active) + '/' + path); routes.set(name, true); return value; }
    catch (error) { if (error.status !== 404) throw error; if (!routes.get(name) && error.data?.error === 'Not found') routes.set(name, false); return null; }
  }
  const server = (ok, retry) => document.dispatchEvent(new CustomEvent('turboux-server', { detail: { ok, retry, source: 'live' } }));

  // ---------- user name (9.10) ----------
  const userStore = { get() { try { return (localStorage.getItem(LIVE_USER_KEY) ?? localStorage.getItem(LIVE_USER_KEY_OLD) ?? '').slice(0, 60); } catch { return ''; } }, set(value) { try { localStorage.setItem(LIVE_USER_KEY, value); } catch { /* private window: this session only */ } } };
  let user = userStore.get();
  const userMenu = node('details', 'app-menu user-menu'), userSummary = node('summary'), userBody = node('div', 'app-menu-body');
  const userInput = node('input'); userInput.maxLength = 60; userInput.placeholder = 'Your name'; userInput.setAttribute('aria-label', 'Your name');
  const userSave = node('button', '', 'Save name'); userSave.type = 'button';
  const userForm = node('label', 'user-field', 'Name for comments, overrides and jobs'); userForm.append(userInput);
  userBody.append(userForm, userSave, node('small', '', 'Kept in this browser. Other users see your initials on the screen you are on.'));
  userMenu.append(userSummary, userBody); userMenu.hidden = true;
  $('quick-tools')?.prepend(userMenu);
  function drawUser() {
    userSummary.replaceChildren(node('span', 'user-chip', user ? liveInitials(user) : '?'), node('span', 'user-name', user || 'Your name'));
    userSummary.title = user ? 'Signed as ' + user + ' (change)' : 'Write your name: it is the author of your comments and changes';
    userInput.value = user;
  }
  function saveUser() {
    const value = userInput.value.trim().replace(/[\x00-\x1f\x7f]/g, '').slice(0, 60);
    if (!value) { userInput.focus(); return; }
    user = value; userStore.set(value); drawUser(); userMenu.open = false;
    view.user(value); sendPresence(true); message('Name saved: ' + value);
  }
  userSave.onclick = saveUser; userInput.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); saveUser(); } };
  drawUser();

  // ---------- inspector, layers, inputs ----------
  const inspector = node('aside', 'live-inspector'); inspector.id = 'live-inspector'; inspector.hidden = true; inspector.setAttribute('aria-label', 'Live screen inspector');
  const layersBox = node('section', 'live-layers'); layersBox.hidden = true; layersBox.setAttribute('aria-label', 'Layers of the current state');
  const layersBody = node('div', 'live-layers-body'); layersBox.append(layersBody);
  const inputsBox = node('section', 'live-inputs'); inputsBox.id = 'live-inputs'; inputsBox.hidden = true;
  const elementBox = node('section', 'live-element-box'); elementBox.hidden = true;
  const screenBox = node('section', 'live-screen-box');
  inspector.append(layersBox, inputsBox, elementBox, screenBox);
  $('shell-right')?.prepend(inspector);
  const railPanel = node('section', 'live-rail-panel'); railPanel.id = 'live-rail-panel'; railPanel.hidden = true;
  $('shell-left')?.append(railPanel);
  const railButtons = [];
  document.addEventListener('turboui-panel', event => { if (event.detail === 'live') return; railPanel.hidden = true; for (const button of railButtons) button.setAttribute('aria-pressed', 'false'); });

  const view = createLiveView({ workspace: $('flow-workspace'), host: $('flow-canvas'), on: {
    title: id => getFlow().liveLayout().frames.find(frame => frame.id === id)?.title ?? null,
    layout: () => getFlow().liveLayout(),
    follow: (id, pan) => { if (id) getFlow().liveFollow(id, pan); },
    reveal: id => { getFlow().reveal(id); },
    state: (stateMessage, session) => { lastState = stateMessage; if (stateMessage.screen) getFlow().liveFollow(stateMessage.screen, session.pip); drawPresence(); sendPresence(); if (!inputsBox.hidden) drawInputs(); },
    stateChosen: () => { sendPresence(); if (!inputsBox.hidden) drawInputs(); },
    selected: element => { showElement(element); treeSelected = element.id ?? element.path ?? null; markTree(); },
    changed: what => { panels?.refresh?.(what); refreshFacts(); },
    user: () => user,
    tree: treeMessage => { tree = treeMessage; drawTree(); },
    opened: (id, play) => { tree = null; treeSelected = null; lastState = null; layersBox.hidden = play; drawTree(); if (!inputsBox.hidden) drawInputs(); loadConcept(id); drawPresence(); sendPresence(true); },
    closed: (id, play) => { elementBox.hidden = true; elementBox.replaceChildren(); layersBox.hidden = true; tree = null; if (play && id) { getFlow().liveFollow(id, true); } refreshFacts(); sendPresence(true); }
  } });

  function screenOf(id) { return getEditor().snapshot()?.working.screens.find(screen => screen.id === id) ?? null; }
  function showElement(element) {
    if (!active) return;
    elementBox.hidden = false; elementBox.replaceChildren();
    if (panels?.element) { try { panels.element(elementBox, element); return; } catch (error) { elementBox.append(node('p', 'live-note', 'Element panel failed: ' + error.message)); } }
    elementBox.append(node('h3', '', 'Element'), node('p', 'live-code', String(element.id ?? element.path ?? 'no ID')));
    if (element.text) elementBox.append(node('p', '', String(element.text).slice(0, 200)));
  }
  function showScreen(id) {
    const screen = id && screenOf(id);
    inspector.hidden = !active || !screen?.live;
    if (inspector.hidden) return;
    if (!inputsBox.hidden) drawInputs();
    screenBox.replaceChildren();
    if (panels?.inspector) { try { panels.inspector(screenBox, id); return; } catch (error) { screenBox.append(node('p', 'live-note', 'Inspector panel failed: ' + error.message)); } }
    // Fallback while the panels module is absent: the facts of the summary.
    const item = facts.get(id);
    screenBox.append(node('h2', '', screen.title), node('p', 'live-code', screen.id));
    const rows = [['States', screen.live.states.length], ['Default state', screen.live.defaultState], ['Evidence', item?.evidence ?? 'unknown'], ['Game status', item?.game ?? 'unknown'], ['Open comments', item?.comments?.open ?? 0], ['Lint errors', item?.lint?.error ?? 0], ['Overrides', item?.overrides ?? 0]];
    const list = node('dl', 'live-facts'); for (const [label, value] of rows) list.append(node('dt', '', label), node('dd', '', String(value)));
    screenBox.append(list);
    const actions = node('div', 'live-actions');
    for (const [label, play] of [['Open Live view', false], ['Play from here', true]]) { const button = node('button', '', label); button.type = 'button'; button.onclick = () => openScreen(id, null, play); actions.append(button); }
    screenBox.append(actions);
  }
  function drawTree() {
    if (layersBox.hidden) return;
    const value = tree ? { ...tree, selected: treeSelected } : null;
    if (panels?.layers && value) { try { panels.layers(layersBody, value); return; } catch (error) { message('Layers panel failed: ' + error.message); } }
    liveTreeList(layersBody, value, treeSelected, id => { treeSelected = id; view.select(id); markTree(); });
    layersBody.prepend(node('h3', '', 'Layers'));
  }
  // The panels module marks its own row from the element message (panels.element).
  function markTree() { if (!layersBox.hidden && !panels?.layers) liveTreeMark(layersBody, treeSelected); }
  // The screen and state that the tools follow: the Live view first, then the canvas selection.
  function focusScreen() {
    const current = view.current();
    if (current) return { screen: current.now ?? current.screen, state: current.state };
    const screen = liveSelected && screenOf(liveSelected);
    return screen?.live ? { screen: screen.id, state: screen.live.defaultState } : null;
  }
  async function drawInputs() {
    const target = focusScreen(), id = active;
    if (!target) { liveInputsList(inputsBox, { reason: 'Select a live screen.' }); return; }
    let spec = specs.get(target.screen), reason = '';
    if (spec === undefined) {
      try { spec = await optional('spec', 'spec/' + seg(target.screen)); } catch (error) { spec = null; reason = 'The screen spec did not load: ' + error.message; }
      if (active !== id) return;
      if (spec || routes.get('spec') === false) specs.set(target.screen, spec);
    }
    let intents = spec ? liveIntentsOf(spec, target.state) : [];
    if (!spec && !reason) {
      // Older server: the action bar prompts of the last page message, when the page sends them.
      const prompts = lastState?.intents ?? lastState?.prompts ?? null;
      if (Array.isArray(prompts) && prompts.length) intents = prompts;
      else reason = routes.get('spec') === false ? 'This server has no screen spec route (GET spec/<screen>), and the page sends no action bar prompts.' : 'No screen spec for ' + target.screen + ' yet (tux freeze writes it).';
    }
    if (spec && !intents.length) reason = 'The screen spec declares no intent for ' + target.state + '.';
    liveInputsList(inputsBox, { screen: target.screen, state: target.state, intents, reason });
    const close = node('button', 'live-inputs-close', 'Close'); close.type = 'button'; close.onclick = () => { inputsBox.hidden = true; }; inputsBox.firstChild.append(close);
  }

  // ---------- concept tool (9.8) ----------
  const conceptUrl = (screen, conceptId, file) => '/live/' + seg(active) + '/concept/' + seg(screen) + '/' + seg(conceptId) + '/' + seg(file);
  async function loadConcept(screenId) {
    const id = active;
    let list = null, reason = '';
    try { list = await optional('concepts', 'concepts/' + seg(screenId)); } catch (error) { reason = 'Concepts did not load: ' + error.message; }
    if (active !== id) return;
    if (routes.get('concepts') === false) reason = 'This server has no concepts route yet.';
    const concepts = Array.isArray(list) ? list : list?.concepts ?? [];
    const state = view.current()?.state;
    let pick = livePickConcept(concepts, state), change = pick ? { url: conceptUrl(screenId, pick.id, pick.image), title: pick.title ?? pick.id } : { url: null, reason: reason || 'This screen has no concept picture.' };
    if (pendingConcept && pendingConcept.screen === screenId) {
      const asked = pendingConcept; pendingConcept = null;
      pick = concepts.find(item => item.id === asked.id) ?? pick;
      const url = asked.url ?? (pick ? conceptUrl(screenId, pick.id, asked.image ?? pick.image) : null);
      change = { ...change, ...(url ? { url, title: asked.title ?? pick?.title ?? asked.id } : {}), on: Boolean(url) && asked.on !== false, ...(asked.opacity != null ? { opacity: asked.opacity } : {}), ...(asked.blend ? { blend: asked.blend } : {}) };
    }
    view.setConcept(change);
  }
  // From the panels: showConcept({ screen, id|concept, state, url, image, opacity, blend, on }) or (screen, id, options).
  function showConcept(...args) {
    // null: the panel hides the picture.
    if (args.length && args[0] === null) { pendingConcept = null; view.setConcept({ on: false }); return; }
    const o = args[0] && typeof args[0] === 'object' ? args[0] : { screen: args[0], id: args[1], ...(args[2] ?? {}) };
    const screen = o.screen ?? focusScreen()?.screen;
    if (!screen) { message('Select a live screen to show its concept.'); return; }
    const current = view.current();
    // A picture URL for the screen on display: no new read (the opacity slider of the panel calls this often).
    if (o.url && current && !current.play && current.screen === screen) { view.setConcept({ url: o.url, title: o.title ?? 'concept', on: o.on !== false, ...(o.opacity != null ? { opacity: o.opacity } : {}), ...(o.blend ? { blend: o.blend } : {}) }); return; }
    pendingConcept = { ...o, screen, id: o.id ?? o.concept ?? o.conceptId };
    if (current && !current.play && (current.screen === screen)) loadConcept(screen); else openScreen(screen, o.state, false);
  }

  // ---------- palette (9.12) ----------
  function insertComponent(component, at = null) {
    if (view.isOpen() && !view.current()?.play) { view.insert(component, at); message('Inserted ' + component + ' in Edit mode. Move it in the page; the change is an override record.'); return; }
    const target = focusScreen();
    if (!target) { message('Select a live screen, then insert the component.'); return; }
    openScreen(target.screen, null, false); view.insert(component, at);
    message('Opening the Live view of ' + target.screen + ' to insert ' + component + '.');
  }
  async function openPalette() {
    document.dispatchEvent(new CustomEvent('turboui-panel', { detail: 'live' }));
    $('flow-workspace')?.classList.remove('left-collapsed');
    railPanel.hidden = false; railPanel.dataset.section = 'palette';
    for (const other of railButtons) other.setAttribute('aria-pressed', 'false');
    railPanel.replaceChildren(node('p', 'live-empty', 'Loading the components'));
    if (panels?.palette) { try { railPanel.replaceChildren(); panels.palette(railPanel); return; } catch (error) { message('Palette panel failed: ' + error.message); } }
    const id = active;
    let value = null, status = '';
    try { value = await optional('components', 'components'); } catch (error) { status = 'The registry did not load: ' + error.message; }
    if (active !== id || railPanel.dataset.section !== 'palette') return;
    if (routes.get('components') === false) status = 'This server has no components route yet (GET components).';
    livePaletteList(railPanel, Array.isArray(value?.components) ? value.components : Array.isArray(value) ? value : [], { insert: insertComponent, status });
  }

  // ---------- export menu (9.12) ----------
  const exportBody = document.querySelector('.export-menu > div');
  const liveExport = node('div', 'live-export'); liveExport.hidden = true;
  const exportNote = node('small', 'live-export-note');
  const exportButton = (label, title, action) => { const button = node('button', '', label); button.type = 'button'; button.title = title; button.onclick = action; liveExport.append(button); return button; };
  liveExport.append(node('strong', '', 'Live screen'));
  const targetOrSay = () => { const target = focusScreen(); if (!target) message('Select a live screen first (canvas or Live view).'); return target; };
  exportButton('Scene JSON', 'Scene document of the selected screen, from its contract (interchange format)', async () => {
    const target = targetOrSay(); if (!target) return;
    try {
      // The server builds the scene from the latest contract; its 404 text says when the screen has none.
      if (routes.get('scene') === true) {
        const scene = await api.call(seg(active) + '/scene/' + seg(target.screen));
        liveDownload(target.screen + '.scene.json', JSON.stringify(scene, null, 2)); message('Scene JSON of ' + target.screen + ' downloaded.'); return;
      }
      const scene = await optional('scene', 'scene/' + seg(target.screen));
      if (scene) { liveDownload(target.screen + '.scene.json', JSON.stringify(scene, null, 2)); message('Scene JSON of ' + target.screen + ' downloaded.'); return; }
      const contract = await api.contracts(active, target.screen);
      liveDownload(target.screen + '.contract.json', JSON.stringify(contract, null, 2));
      message('Scene export waits for the server (no scene route yet). The contract JSON of ' + target.screen + ' was downloaded instead.');
    } catch (error) { message(error.status === 404 ? (error.data?.error && error.data.error !== 'Not found' ? error.data.error : 'No contract for ' + target.screen + ': freeze the screen first (Contracts panel).') : 'Scene export failed: ' + error.message); }
  });
  exportButton('Pack (markdown)', 'The pack of the last contract of the selected screen', async () => {
    const target = targetOrSay(); if (!target) return;
    try { const text = await api.pack(active, target.screen); liveDownload(target.screen + '.pack.md', text, 'text/markdown'); message('Pack of ' + target.screen + ' downloaded.'); }
    catch (error) { message(error.status === 404 ? 'No pack for ' + target.screen + ': freeze the screen first (Contracts panel).' : 'Pack failed: ' + error.message); }
  });
  exportButton('UMG mapping report', 'Pack and game bindings of the selected screen, in one markdown file', async () => {
    const target = targetOrSay(); if (!target) return;
    try {
      const pack = await api.pack(active, target.screen).catch(error => { if (error.status === 404) return '_No contract pack for this screen: freeze the screen first._\n'; throw error; });
      const bindings = await optional('bindings', 'bindings');
      let part;
      if (!bindings) part = routes.get('bindings') === false ? '_This server has no bindings route yet: the bindings section waits for it._\n' : '_No bindings file in this project._\n';
      else {
        const own = bindings.screens?.[target.screen] ?? null, elements = Object.entries(bindings.elements ?? {}).filter(([key]) => key.startsWith(target.screen + '.') || bindings.elements[key]?.screen === target.screen);
        part = '| Element | Widget | Class | Asset | Verdict | Resolution |\n|---|---|---|---|---|---|\n' + elements.map(([key, value]) => '| ' + [key, value.widget, value.class, value.asset, value.verdict, value.resolution?.status ?? value.status].map(cell => String(cell ?? '-').replace(/\|/g, '/')).join(' | ') + ' |').join('\n') + '\n';
        part = (own ? 'Screen widget: `' + (own.widget ?? '-') + '` class `' + (own.class ?? '-') + '`' + (own.note ? ' (' + own.note + ')' : '') + '\n\n' : '') + (elements.length ? part : '_No element binding for this screen._\n');
      }
      liveDownload(target.screen + '.umg-mapping.md', '# UMG mapping report: ' + target.screen + '\n\nProposal. The tool writes nothing in the game.\n\n## Bindings\n\n' + part + '\n## Pack\n\n' + pack, 'text/markdown');
      message('UMG mapping report of ' + target.screen + ' downloaded.');
    } catch (error) { message('UMG mapping report failed: ' + error.message); }
  });
  exportButton('Single HTML file', 'Build the whole project as one HTML file (export job, as in the Share panel)', async () => {
    try {
      const { jobId } = await api.startJob(active, 'export', {}, user || undefined);
      message('Export job started. The link comes here when the file is ready.');
      const id = active;
      for (let i = 0; i < 600 && active === id; i++) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        const job = await api.job(id, jobId);
        if (job.status === 'running' || job.status === 'starting') continue;
        if (job.status !== 'done' || !job.result?.share) { message('Export job ' + job.status + '. ' + String(job.log ?? '').split('\n').filter(Boolean).slice(-1)[0]); return; }
        const link = node('a', '', 'Download the single HTML file'); link.href = job.result.share; link.download = ''; link.target = '_blank';
        $('canvas-feedback')?.replaceChildren('Export ready (' + Math.round((job.result.bytes ?? 0) / 1048576) + ' MB): ', link);
        return;
      }
    } catch (error) { message(error.status === 409 ? 'Another job runs for this project. Try again when it ends.' : 'Export job failed: ' + error.message); }
  });
  liveExport.append(exportNote);
  exportBody?.prepend(liveExport);
  // Capture entries: Project JSON stays (it saves the canvas). The others read authored controls that a live screen does not have.
  const captureOnly = [['scene-export', 'A live screen has no authored controls. Use Scene JSON under Live screen.'], ['umg-export', 'A live screen has no authored controls. Use UMG mapping report under Live screen.'], ['scene-import', 'A live screen changes through Edit mode override records, not through a scene import.']];
  function drawExport() {
    liveExport.hidden = !active;
    for (const [id, reason] of captureOnly) { const button = $(id); if (!button) continue; button.disabled = Boolean(active); if (active) { button.dataset.title ??= button.title; button.title = reason; } else if (button.dataset.title !== undefined) { button.title = button.dataset.title; delete button.dataset.title; } }
    exportNote.textContent = active ? 'The selected screen: ' + (focusScreen()?.screen ?? 'none') + '.' : '';
  }
  document.querySelector('.export-menu')?.addEventListener('toggle', event => { if (event.target.open) drawExport(); });

  // The Elements and Inputs tools of the application serve a live project too. A capture listener on the
  // document runs before the listeners of the buttons; it takes the click only for a live project.
  document.addEventListener('click', event => {
    if (!active) return;
    const tool = event.target.closest?.('#canvas-components, #canvas-add-element, #canvas-inputs');
    if (!tool) return;
    event.stopImmediatePropagation(); event.preventDefault();
    if (tool.id !== 'canvas-inputs') { openPalette(); return; }
    inputsBox.hidden = !inputsBox.hidden;
    if (!inputsBox.hidden) { if (inspector.hidden && liveSelected) showScreen(liveSelected); drawInputs(); inputsBox.scrollIntoView({ block: 'nearest' }); }
  }, true);

  // ---------- pulse and presence (9.10) ----------
  async function pulseTick() {
    const id = active, state = pulse; if (!id || !api || !state || state.stopped) return;
    let value = null, failed = false;
    try {
      if (routes.get('pulse') !== false) value = await optional('pulse', 'pulse');
      if (!value) { const item = (await api.projects()).find(project => project.id === id); value = { revision: item?.revision ?? 0, revisions: null, presence: null }; }
    } catch (error) { failed = Boolean(error.offline) || error.status === 401; if (error.status === 401) await refreshKey(); else if (!failed) message('Live updates: ' + error.message); }
    if (active !== id || pulse !== state) return;
    state.failures = failed ? state.failures + 1 : 0;
    const base = routes.get('pulse') === false ? LIVE_TIMING.fallback : LIVE_TIMING.pulse, delay = liveNextDelay(base, state.failures);
    server(!failed, delay);
    if (value) applyPulse(value);
    state.timer = setTimeout(pulseTick, delay);
  }
  function applyPulse(value) {
    const kinds = liveChangedKinds(pulse.last, value), first = !pulse.last;
    pulse.last = value;
    // One path per change: the panels take a real pulse themselves (pulse() reloads the views of the kinds
    // that changed, once). A synthetic pulse of the older server (no presence, no per-kind revisions) is not
    // fed to them: the host then calls refresh(kind).
    const fed = Boolean(routes.get('pulse') && panels?.pulse);
    if (fed) panels.pulse(value);
    if (Array.isArray(value.presence)) { const signature = JSON.stringify(value.presence.map(item => [item.name, item.screen, item.state])); if (signature !== pulse.people) { pulse.people = signature; presence = value.presence; drawPresence(); if (!first) getFlow().show(); } }
    if (!kinds.length) return;
    refreshFacts();
    if (!fed) for (const kind of kinds) panels?.refresh?.(kind);
    for (const kind of kinds) if (['overrides', 'feedback', 'provenance'].includes(kind)) view.post({ tux: 'reload', what: kind });
  }
  function drawPresence() { const current = view.current(); view.setPeople(current ? livePresenceOn(presence, current.now ?? current.screen, user) : []); }
  function peopleOn(screenId) { return livePresenceOn(presence, screenId, user); }
  let presenceKey = '', presenceTimer = 0;
  async function sendPresence(force = false) {
    if (!active || !api || !user || routes.get('presence') === false) return;
    const target = focusScreen(), body = { name: user, screen: target?.screen ?? null, state: target?.state ?? null }, key = JSON.stringify(body);
    if (!force && key === presenceKey) return;
    presenceKey = key;
    try { await api.call(seg(active) + '/presence', { body }); routes.set('presence', true); }
    catch (error) { if (error.status === 404 && !routes.get('presence')) routes.set('presence', false); }
  }
  // The server state button of the top bar asks every poller to retry now.
  document.addEventListener('turboux-server-retry', () => { if (pulse?.failures && !pulse.stopped) { clearTimeout(pulse.timer); pulseTick(); } });
  function startPulse(id) {
    stopPulse();
    pulse = { failures: 0, last: null, people: '', timer: 0, stopped: false };
    pulseTick();
    presenceTimer = setInterval(() => { if (active === id && (!pulse?.failures)) sendPresence(true); }, LIVE_TIMING.presence);
  }
  function stopPulse() { if (pulse) { pulse.stopped = true; clearTimeout(pulse.timer); } pulse = null; clearInterval(presenceTimer); presence = []; presenceKey = ''; }

  async function refreshFacts() {
    if (!active || !api) return;
    const id = active;
    try {
      const summary = await api.summary(id);
      if (active !== id) return;
      facts.clear();
      const screens = Array.isArray(summary?.screens) ? summary.screens : Object.values(summary?.screens ?? {});
      for (const item of screens) if (item?.id) facts.set(item.id, item);
      getFlow().show();
    } catch (error) { if (!error.offline) message('Live summary unavailable: ' + error.message); }
  }
  function openScreen(id, state, play = false) {
    const screen = screenOf(id);
    if (!screen?.live) { message('Unknown live screen: ' + id); return; }
    getFlow().reveal(id);
    view.open({ projectId: screen.live.project, screen, state: state && screen.live.states.some(item => item.id === state) ? state : screen.live.defaultState, play, title: screen.title });
  }
  function mountPanels(id) {
    for (const button of railButtons.splice(0)) button.remove();
    document.querySelector('.live-rail-sep')?.remove();
    // The old module keeps a pulse timer: stop it before the next project mounts its own.
    try { panels?.dispose?.(); } catch { /* a failed dispose must not block the next project */ }
    railPanel.replaceChildren(); railPanel.hidden = true; panels = null;
    // A capture project gets no live section.
    if (!id || typeof createLivePanels !== 'function' || !api) return;
    try {
      panels = createLivePanels({ api, projectId: id, on: {
        openScreen: (screenId, stateId) => openScreen(screenId, stateId, false),
        selectElement: (elementId, index = null) => { if (view.isOpen()) view.select(elementId, index); else message('Open the Live view of the screen to show element ' + elementId + '.'); },
        toast: text => message(text),
        changed: what => { refreshFacts(); if (what) view.post({ tux: 'reload', what }); },
        user: () => user,
        insertComponent: componentId => insertComponent(componentId, null),
        showConcept,
        openIntake: name => { const url = '/live/' + seg(id) + '/intake/' + seg(name) + '/'; if (!window.open(url, '_blank', 'noopener')) message('Allow pop-ups to open the intake page: ' + url); }
      } });
    } catch (error) { message('Live panels failed: ' + error.message); return; }
    if (panels.css && !cssDone) { const style = node('style'); style.id = 'live-panels-css'; style.textContent = panels.css; document.head.append(style); cssDone = true; }
    // The public shell keeps its rail hidden and lists the panel tools in the Panels menu of the canvas tool row:
    // the live sections go there, after a "Live" label. Without that menu, they go to the rail.
    const panelsMenu = [...document.querySelectorAll('.canvas-contextbar details.app-menu')].find(item => item.querySelector(':scope > summary')?.textContent.trim() === 'Panels');
    const rail = panelsMenu?.querySelector('.app-menu-body') ?? document.querySelector('.shell-rail');
    if (panels.sections?.length) { const sep = node('span', 'live-rail-sep', 'Live'); sep.setAttribute('aria-hidden', 'true'); rail?.append(sep); }
    for (const section of panels.sections ?? []) {
      const button = node('button', 'live-rail-button', section.title); button.type = 'button'; button.title = section.title + ' (live project)'; button.dataset.section = section.id;
      button.onclick = () => {
        document.dispatchEvent(new CustomEvent('turboui-panel', { detail: 'live' }));
        $('flow-workspace')?.classList.remove('left-collapsed');
        railPanel.hidden = false; railPanel.dataset.section = section.id;
        for (const other of railButtons) other.setAttribute('aria-pressed', String(other === button));
        railPanel.replaceChildren();
        try { section.render(railPanel); } catch (error) { railPanel.append(node('p', 'live-note', section.title + ' failed: ' + error.message)); }
      };
      button.setAttribute('aria-pressed', 'false'); rail?.append(button); railButtons.push(button);
    }
  }
  function attach(working) {
    const id = liveProjectOf(working);
    if (id === active) return;
    if (active) view.closeProject();
    stopPulse();
    active = id; facts.clear(); inspector.hidden = true; inputsBox.hidden = true; liveSelected = null;
    routes = new Map(); specs = new Map(); tree = null; pendingConcept = null;
    document.body.dataset.live = id ? 'true' : 'false';
    userMenu.hidden = !id; drawExport();
    if (!id) { mountPanels(null); return; }
    // First use: the name field opens once, so the first comment already has an author.
    if (!user) userMenu.open = true;
    ready.then(() => { if (active === id) { routes = capabilityRoutes(id); mountPanels(id); refreshFacts(); startPulse(id); } });
  }

  return {
    ready,
    projects: () => projects,
    onProjects(listener) { listeners.add(listener); },
    active: () => active,
    attach,
    user: () => user,
    async open(id) {
      if (!await ready) throw new Error('Live projects need the local service.');
      const canvas = await api.read(id, 'canvas');
      if (!canvas?.working) throw new Error('The service returned no canvas for ' + id);
      // Saved positions win. With none, the compact seed of the canvas document generator: a service that
      // still seeds with its older sparse layout gives the same picture as one that uses the generator.
      const editor = { positions: {}, ...(canvas.editor ?? {}) };
      if (canvas.saved === false) editor.positions = liveSeedLayout(liveGraphOf(canvas.working)).positions;
      await openCanvas({ format: 'turboui-project', version: 1, baseline: canvas.baseline ?? canvas.working, working: canvas.working, editor, revision: canvas.revision ?? 0 }, canvas.revision ?? 0);
    },
    // Hooks of the canvas (flow.js).
    canvas: {
      handles: screen => Boolean(active && screen?.live?.project === active && api),
      open: (id, play) => openScreen(id, null, play),
      isOpen: () => view.isOpen(),
      blocking: () => view.blocking(),
      escape: () => view.escape(),
      badges: screen => liveBadges(screen, facts.get(screen.id), peopleOn(screen.id)),
      selected: id => { liveSelected = id; showScreen(id); sendPresence(); }
    }
  };
}
