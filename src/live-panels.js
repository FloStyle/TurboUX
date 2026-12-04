// Panels of a live project: tracker, lint, AI content, comments, overrides, contracts, share,
// plus the inspector of a live frame and of a selected element. Spec TurboUX 2.0 section 5.2.
// The module draws only inside the containers it gets. Data comes through createLiveApi.
import { LIVE_EVIDENCE, LIVE_PROVENANCE, LIVE_REVIEW, LIVE_ISSUE_STATES, LIVE_DECISIONS, LIVE_OVERRIDE_STATUS, liveList, liveRevision, liveLabel, liveShortDate, liveIssueOpen, liveIndex, liveTrackerRows, liveUsage, liveProvenanceRows, liveTrackerAnswers, liveFilterRows, liveTrackerPatch, liveSplitList, liveNextIssueId, liveLintGroups, liveIdMaps, liveIdScreens, liveFindId, liveCommentId, liveCommentOpen, liveCommentGroups, liveOverrideRows, liveOverrideGroups, liveStatusChanges, liveOverrideReason, liveDescribeOverride, liveContractRows, liveContractDiff, liveElementProvenance, liveJobLink, liveLogLines, liveNormId, liveDecisionOf, liveFindingKey, liveGroupKey, liveMustDecide, liveProvFilter, liveProvFolders, liveNoRuleCount, liveTokenOf, livePulseChanges, livePresenceByScreen } from './live-model.js';
import { LIVE_CSS, lvH, lvAppend, lvBtn, lvSelect, lvField, lvEmpty, lvLoading, lvError, lvMsg, lvSay, lvHead, lvDetails, lvConfirmBtn, lvStore, lvColor } from './live-ui.js';
import { liveGameParts } from './live-panel-game.js';
import { liveScreenParts } from './live-panel-screen.js';
import { liveAssetParts } from './live-panel-assets.js';
import { liveDeliverParts } from './live-panel-deliver.js';
import { liveLayersPart } from './live-panel-layers.js';

const GAME_VALUES = ['in-progress', 'older-version', 'none-known', 'done'];
// Files each job can change: the views that show them reload when the job ends.
const JOB_KINDS = { lint: ['lint', 'summary'], freeze: ['contracts', 'summary', 'spec'], golden: ['summary'], tracker: ['summary', 'measure'], flow: ['summary'], export: [],
 tokens: ['tokens', 'lint'], components: ['components'], 'unreal-index': ['bindings'], sync: ['summary', 'flow', 'lint', 'tokens', 'components', 'contracts', 'sync'], 'publish-page': ['sync'],
 kit: ['intake'], 'intake-check': ['intake'], 'concept-diff': ['concepts', 'overrides'], 'overrides-verify': ['overrides'], 'provenance-fill': ['provenance', 'lint'] };
// Kinds the live page reads: the host posts { tux: "reload", what } for them.
const PAGE_KINDS = ['feedback', 'overrides', 'provenance', 'tracker', 'tokens', 'components'];
const AUTHOR_KEY = 'turboux.author';
const PAGE = 40;

export function createLivePanels({ api, projectId, on = {} }) {
 // Every hook is optional. changed(what): the host reloads the live page and its badges after a write.
 const hooks = { openScreen: on.openScreen || (() => {}), selectElement: on.selectElement || (() => {}), toast: on.toast || (() => {}), changed: on.changed || (() => {}),
  insertComponent: typeof on.insertComponent === 'function' ? on.insertComponent : null, showConcept: typeof on.showConcept === 'function' ? on.showConcept : null,
  openIntake: typeof on.openIntake === 'function' ? on.openIntake : null, user: typeof on.user === 'function' ? on.user : null };
 // ---------- data ----------
 const cache = new Map();
 const loaders = {
  summary: () => api.summary(projectId), flow: () => api.read(projectId, 'flow'), tracker: () => api.read(projectId, 'tracker'),
  lint: () => api.read(projectId, 'lint'), provenance: () => api.read(projectId, 'provenance'), feedback: () => api.read(projectId, 'feedback'),
  overrides: () => api.read(projectId, 'overrides'), ids: () => api.read(projectId, 'ids'), contracts: () => api.contracts(projectId),
  // Screen use of each provenance record: the last tracker job result, when it has one.
  measure: () => Promise.resolve(jobs.get('tracker') && jobs.get('tracker').result || null),
  tokens: () => api.read(projectId, 'tokens'), components: () => api.read(projectId, 'components'), bindings: () => api.read(projectId, 'bindings'),
  decisions: () => api.read(projectId, 'decisions'), concepts: () => api.concepts(projectId), intake: () => api.intake(projectId),
  // The sync job result is the only sync data: the summary names the last one.
  sync: () => Promise.resolve(null),
  // Who is on which screen: the last pulse (9.10).
  presence: () => Promise.resolve(liveList(lastPulse && lastPulse.presence)),
 };
 let lastPulse = null;
 // spec:<screen> is one file per screen.
 const loaderOf = kind => loaders[kind] || (kind.startsWith('spec:') ? () => api.spec(projectId, kind.slice(5)).catch(e => { if (e.status === 404) return { exists: false, revision: 0 }; throw e; }) : null);
 function load(kind) {
  if (!cache.has(kind)) { const p = loaderOf(kind)(); cache.set(kind, p); p.catch(() => { if (cache.get(kind) === p) cache.delete(kind); }); }
  return cache.get(kind);
 }
 // Only the summary is required. Another failed kind gives null and an entry in errors, so one
 // missing file does not blank the whole inspector.
 async function loadAll(kinds, required = ['summary']) {
  const out = { errors: {} };
  await Promise.all(kinds.map(async k => {
   try { out[k] = await load(k); } catch (e) { if (required.includes(k)) throw e; out[k] = null; out.errors[k] = e; }
  }));
  if (out.summary && out.summary.jobs) adoptJobs(out.summary.jobs);
  const index = liveIndex(out.summary, out.flow);
  const maps = liveIdMaps(out.ids);
  out.index = index; out.maps = maps; out.idScreens = liveIdScreens(maps);
  out.provRows = liveProvenanceRows(out.provenance, liveUsage(out.summary, out.measure));
  return out;
 }
 // "spec" names every spec:<screen> file.
 const invalidate = kinds => { for (const k of kinds) { cache.delete(k); if (k === 'spec') for (const c of [...cache.keys()]) if (c.startsWith('spec:')) cache.delete(c); } };
 const hits = (viewKinds, kinds) => kinds.some(k => viewKinds.includes(k) || (k === 'spec' && viewKinds.some(v => v.startsWith('spec:'))));
 // A route that this server does not have yet: the block says so once, quietly.
 const absent = e => !!e && (e.status === 404 || e.status === 405 || e.status === 501);

 // ---------- views ----------
 const views = new Set();
 const byContainer = new WeakMap();
 function mount(container, kinds, draw, required) {
  const old = byContainer.get(container);
  if (old) views.delete(old);
  const view = { container, kinds, dirty: new Set(), drawn: false, run, isDirty: () => [...view.dirty].some(f => f()) };
  byContainer.set(container, view); views.add(view);
  container.classList.add('lv');
  async function run() {
   if (!view.drawn) container.replaceChildren(lvLoading());
   try {
    const data = await loadAll(kinds, required);
    if (byContainer.get(container) !== view) return;
    const scrolls = [container, container.parentElement].filter(Boolean).map(e => [e, e.scrollTop]);
    view.dirty.clear();
    container.replaceChildren();
    draw(container, data, view);
    view.drawn = true;
    for (const [e, top] of scrolls) e.scrollTop = top;
   } catch (error) {
    if (byContainer.get(container) !== view) return;
    container.replaceChildren(lvError(error, run));
   }
  }
  run();
  kickPulse();
  return view;
 }
 let kickPulse = () => {};
 function refreshViews(kinds) {
  for (const view of [...views]) {
   if (!view.container.isConnected && view.drawn) { views.delete(view); continue; }
   if (kinds && !hits(view.kinds, kinds)) continue;
   // Never wipe a form the user is typing in: show a notice instead.
   if (view.isDirty()) { staleNotice(view); continue; }
   view.run();
  }
 }
 function staleNotice(view) {
  if (view.container.querySelector(':scope > .lv-notice[data-stale]')) return;
  const n = lvH('div', { class: 'lv-notice', 'data-stale': true, role: 'status' }, 'Newer data is on the server. Your unsaved edit stays until you reload.',
   lvH('div', { class: 'lv-actions' }, lvBtn('Reload and drop my edit', () => view.run())));
  view.container.prepend(n);
 }
 function refresh(kind) {
  const kinds = !kind || kind === 'all' ? [...Object.keys(loaders), 'spec'] : kind === 'comments' ? ['feedback', 'summary'] : [kind, ...(kind === 'summary' ? [] : ['summary'])];
  invalidate(kinds); refreshViews(kinds);
 }
 // After a write of this module: reload the views, then tell the host which file changed.
 function changed(...kinds) {
  invalidate([...kinds, 'summary']); refreshViews([...kinds, 'summary']);
  // A new index or new bindings: the name checks of the game index run again.
  if (kinds.includes('bindings')) game.forget();
  for (const k of kinds) if (PAGE_KINDS.includes(k)) { try { hooks.changed(k); } catch { /* the host hook must not break the panel */ } }
 }

 // ---------- jobs ----------
 // One job per project on the server; the state lives here so a redraw keeps the progress.
 const jobs = new Map(); // type -> { jobId, status, log, result, error, args, started, key }
 const jobListeners = new Set();
 const emitJobs = () => { for (const f of [...jobListeners]) f(); };
 // The summary names the running job and the last job of each type: show them after a reload.
 const jobKey = (type, args) => (type === 'freeze' && args && args.screen ? 'freeze:' + args.screen : type);
 function adoptJobs({ running, last }) {
  let changedAny = false;
  if (running && running.jobId && ![...jobs.values()].some(j => j.jobId === running.jobId)) {
   jobs.set(running.type, { jobId: running.jobId, status: 'running', log: liveLogLines(running.log), result: null, args: running.args, key: jobKey(running.type, running.args), started: Date.parse(running.started) || Date.now() });
   poll(running.type); changedAny = true;
  }
  for (const [type, l] of Object.entries(last || {})) {
   if (!l || jobs.has(type) || l.status === 'running') continue;
   jobs.set(type, { jobId: l.jobId, status: l.status, log: [], result: l.result || null, args: l.args, key: jobKey(type, l.args), started: Date.parse(l.started) || 0, finished: l.finished || null, error: l.status === 'failed' ? 'The last ' + type + ' job failed.' : null });
   changedAny = true;
  }
  if (changedAny) emitJobs();
 }
 function runningJob() { for (const [type, j] of jobs) if (j.status === 'running' || j.status === 'starting') return { type, ...j }; return null; }
 async function startJob(type, args = {}, key = type) {
  const busy = runningJob();
  if (busy) { jobs.set(type, { ...(jobs.get(type) || {}), status: 'blocked', error: 'A ' + busy.type + ' job is already running. Wait for its end.', key }); emitJobs(); return; }
  jobs.set(type, { status: 'starting', log: [], result: null, args, key, started: Date.now() }); emitJobs();
  try {
   const r = await api.startJob(projectId, type, args, author() || undefined);
   jobs.set(type, { ...jobs.get(type), jobId: r.jobId, status: 'running' }); emitJobs();
   poll(type);
  } catch (e) {
   let other = e.data && e.data.jobId, otherType = e.data && e.data.type;
   if (e.conflict && !other) {
    // The service names the running job in GET jobs; the error text is a fallback.
    try { const r = await api.jobs(projectId); if (r && r.running) { other = r.running.jobId; otherType = r.running.type; } } catch { /* keep the text */ }
    const m = !other && /Job (\S+) \((\w+)\)/.exec(e.message);
    if (m) { other = m[1]; otherType = m[2]; }
   }
   if ((e.conflict || e.status === 429) && other) {
    // Another client started a job: follow it, so the user sees when the project is free.
    otherType = otherType || 'other';
    if (otherType === type) jobs.set(type, { jobId: other, status: 'running', log: [], result: null, args, key, started: Date.now(), attached: true });
    else {
     jobs.set(type, { ...jobs.get(type), status: 'blocked', error: 'A ' + otherType + ' job is already running. Start again when it ends.', key });
     if (!jobs.has(otherType) || jobs.get(otherType).jobId !== other) jobs.set(otherType, { jobId: other, status: 'running', log: [], result: null, key: 'external:' + otherType, started: Date.now() });
     else { emitJobs(); return; }
    }
    emitJobs(); poll(otherType === type ? type : otherType); return;
   }
   jobs.set(type, { ...jobs.get(type), status: 'failed', error: e.conflict ? 'A job is already running on this project. Try again when it ends.' : e.message });
   emitJobs();
  }
 }
 async function poll(type) {
  for (;;) {
   const j = jobs.get(type);
   if (!j || j.status !== 'running') return;
   await new Promise(r => setTimeout(r, 1000));
   try {
    const s = await api.job(projectId, j.jobId);
    jobs.set(type, { ...jobs.get(type), status: s.status, log: liveLogLines(s.log), result: s.result ?? null, finished: null, error: s.status === 'failed' ? (s.error || (s.result && s.result.error) || 'The job failed. See the log.') : null });
    emitJobs();
    if (s.status !== 'running') {
     if (s.status === 'done') { hooks.toast(liveLabel(type) + ' job done'); changed(...JOB_KINDS[type] || []); }
     return;
    }
   } catch (e) {
    jobs.set(type, { ...jobs.get(type), pollErrors: (jobs.get(type).pollErrors || 0) + 1 });
    if (jobs.get(type).pollErrors > 5) { jobs.set(type, { ...jobs.get(type), status: 'failed', error: 'Lost the job status: ' + e.message }); emitJobs(); return; }
   }
  }
 }
 // A job control: start button(s), progress line, log tail, result link. Stays live while connected.
 // args can be a function: it runs at the click and returns the args, or null to cancel.
 // render(job) draws the result of a done or failed job under the line (section 9 jobs).
 function jobControl(type, buttons, { key = type, showLog = true, render = null } = {}) {
  const box = lvH('div', { class: 'lv-job' });
  const btnRow = lvH('div', { class: 'lv-actions' });
  const line = lvH('div', { class: 'lv-job-line', role: 'status', 'aria-live': 'polite' });
  const logToggle = lvH('details', { class: 'lv-small', hidden: true }, lvH('summary', { class: 'lv-muted' }, 'Log'), lvH('pre', { class: 'lv-log' }));
  const resultBox = lvH('div', { class: 'lv-job-result' });
  const btns = buttons.map(([label, args, cls]) => lvBtn(label, () => { const a = typeof args === 'function' ? args() : args; if (a) startJob(type, a, key); }, cls || ''));
  btnRow.append(...btns);
  if (!btns.length) btnRow.hidden = true;
  box.append(btnRow, line, logToggle, resultBox);
  let lastLog = '', lastResult = null;
  function draw() {
   if (!box.isConnected && box.dataset.drawn) { jobListeners.delete(draw); return; }
   box.dataset.drawn = '1';
   const j = jobs.get(type);
   const mine = j && (j.key || type) === key;
   const busy = runningJob();
   for (const b of btns) b.disabled = !!busy;
   if (render) {
    const res = mine && (j.status === 'done' || j.status === 'failed') ? j : null;
    if (res !== lastResult) { lastResult = res; resultBox.replaceChildren(); if (res) { try { lvAppend(resultBox, [render(res)]); } catch (e) { resultBox.append(lvError(e)); } } }
   }
   line.replaceChildren(); line.dataset.status = mine ? j.status : '';
   const blocked = mine && j.status === 'blocked';
   if (busy && !blocked && (!mine || busy.type !== type)) { line.append('A ' + busy.type + ' job is running. Start again when it ends.'); logToggle.hidden = true; return; }
   if (blocked && !busy) { line.append('The other job ended. You can start again.'); logToggle.hidden = true; return; }
   if (!mine) { logToggle.hidden = true; return; }
   if (j.status === 'starting' || j.status === 'running') line.append(lvH('span', { class: 'lv-spin', 'aria-hidden': 'true' }), 'Running ' + type + ', ' + Math.round((Date.now() - j.started) / 1000) + ' s');
   else if (j.status === 'done') {
    line.append(j.finished ? 'Last run ' + liveShortDate(j.finished) + '.' : 'Done ' + liveShortDate(new Date().toISOString()).slice(11) + '.');
    const link = liveJobLink(type, j.result);
    if (link) {
     const file = link.share || link.kit || link.page;
     const href = link.href || (link.share ? api.shareUrl(projectId, link.share) : link.kit ? api.staticUrl(projectId, 'kit', link.kit) : link.page ? api.staticUrl(projectId, 'page', link.page) : api.reportUrl(projectId, link.report));
     if (j.result && j.result.bytes) line.append(' ' + (j.result.bytes / 1048576).toFixed(1) + ' MB');
     line.append(' ', lvH('a', { class: 'lv-btn', href, target: '_blank', rel: 'noopener', download: file ? link.label : null }, file ? 'Download ' + link.label : 'Open report'));
    }
   } else if (j.status === 'failed' || j.status === 'blocked') line.append(j.error || 'Failed.');
   const lines = j.log || [];
   logToggle.hidden = !showLog || !lines.length;
   if (j.status === 'running' || j.status === 'failed') logToggle.open = logToggle.open || j.status === 'failed';
   const text = lines.slice(-200).join('\n');
   if (text !== lastLog) { const pre = logToggle.querySelector('pre'); const atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 4; pre.textContent = text; lastLog = text; if (atEnd) pre.scrollTop = pre.scrollHeight; }
  }
  jobListeners.add(draw); draw();
  // The elapsed time moves without a server answer.
  const tick = setInterval(() => { if (!box.isConnected && box.dataset.drawn) { clearInterval(tick); jobListeners.delete(draw); return; } const j = jobs.get(type); if (j && (j.status === 'running' || j.status === 'starting')) draw(); }, 1000);
  return box;
 }

 // ---------- shared pieces ----------
 // The application owns the user name (9.10) when it gives on.user; the browser store is the fallback.
 const hostUser = () => { try { const n = hooks.user && hooks.user(); return typeof n === 'string' ? n.trim() : ''; } catch { return ''; } };
 const author = () => hostUser() || lvStore(AUTHOR_KEY);
 // A known name takes one quiet line; an unknown one asks for it.
 function authorField() {
  const box = lvH('div', { class: 'lv-author' });
  function draw(editing) {
   const name = author();
   if (hostUser()) { box.replaceChildren(lvH('div', { class: 'lv-small lv-muted lv-clip', style: 'margin:0 0 6px' }, 'Changes are saved as ' + name)); return; }
   if (name && !editing) { box.replaceChildren(lvH('div', { class: 'lv-small lv-muted lv-item-head', style: 'align-items:center;margin:0 0 6px' }, lvH('span', { class: 'lv-clip', style: 'flex:1' }, 'Changes are saved as ' + name), lvBtn('Change', () => draw(true), 'lv-btn-quiet', { 'aria-label': 'Change your name' }))); return; }
   const input = lvH('input', { class: 'lv-input', value: name, placeholder: 'Your name', 'aria-label': 'Your name, saved with each change', autocomplete: 'name' });
   const commit = () => { const v = input.value.trim(); if (v) { lvStore(AUTHOR_KEY, v); draw(false); } };
   input.addEventListener('change', commit);
   input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
   box.replaceChildren(lvField('Your name (saved with each change)', input));
   if (editing) input.focus();
  }
  draw(false);
  return box;
 }
 function needAuthor(out) {
  const a = author();
  if (!a) lvSay(out, 'Write your name first: the server records who made the change.', 'error');
  return a;
 }
 const open = (screen, state) => { if (screen) hooks.openScreen(screen, state || null); };
 const stateOf = (data, screen, wanted) => {
  const s = data.index.byId.get(screen);
  if (!s) return wanted || null;
  return wanted && s.states.some(x => x.id === wanted) ? wanted : s.defaultState;
 };
 function conflictText(e, what) {
  return e.conflict ? 'The ' + what + ' changed on the server since you opened it. The panel reloaded the latest version; your change was not saved.' : e.message;
 }
 function sectionHead(title, sub, view) {
  return lvHead(title, sub, lvBtn('\u21bb', () => { invalidate(view.kinds); view.run(); }, 'lv-btn-quiet lv-icon', { title: 'Reload ' + title.toLowerCase() + ' from the server', 'aria-label': 'Reload ' + title.toLowerCase() }));
 }
 function chips(options, value, onpick, label) {
  return lvH('div', { class: 'lv-chips', role: 'group', 'aria-label': label }, options.map(([v, text]) => lvH('button', { type: 'button', class: 'lv-chip', 'aria-pressed': String(v === value), onclick: () => onpick(v) }, text)));
 }
 // One revision-checked write of a section 9 file. A 409 says so, then the views reload from the server.
 // saved() runs before the views reload: it marks the saved form clean, so no stale notice shows.
 async function save(out, what, kinds, run, okText, saved) {
  lvSay(out, 'Saving');
  try { const r = await run(); lvSay(out, ''); if (saved) saved(); if (okText) hooks.toast(okText); changed(...kinds); return r || true; }
  catch (e) {
   // A 409 that is not a stale revision (a name that exists) keeps the text of the service.
   if (e.conflict && !/already exists/i.test(e.message)) { lvSay(out, conflictText(e, what), 'error'); invalidate(kinds); setTimeout(() => refreshViews(kinds), 2500); }
   else lvSay(out, absent(e) ? 'This server has no route for this change yet.' : e.message, 'error');
   return null;
  }
 }
 const evBadge = ev => lvH('span', { class: 'lv-badge', 'data-ev': ev || '', title: 'Evidence ' + (ev || 'not set') }, ev || 'E?');
 const gameDot = game => lvH('span', { class: 'lv-dot', 'data-game': game || '', title: 'Game: ' + liveLabel(game), role: 'img', 'aria-label': 'Game: ' + liveLabel(game) });
 // Initials of the other users on a screen (9.10); the full names are in the tooltip.
 const people = list => (list && list.length ? lvH('span', { class: 'lv-people', role: 'img', 'aria-label': 'Here now: ' + list.map(p => p.name).join(', '), title: list.map(p => p.name + (p.state ? ' (' + p.state + ')' : '')).join('\n') }, list.slice(0, 3).map(p => lvH('span', { class: 'lv-person' }, p.initials)), list.length > 3 ? lvH('span', { class: 'lv-person' }, '+' + (list.length - 3)) : null) : null);
 const provChip = value => lvH('span', { class: 'lv-prov', 'data-prov': value }, liveLabel(value));

 // ---------- tracker editor (rail and inspector) ----------
 const conflicts = new Map(); // screen -> draft kept after a 409
 function trackerEditor(row, data, view) {
  const before = { evidence: row.evidence, game: row.game, native: row.native, notes: row.notes, issues: row.issues };
  const draft = structuredClone(before);
  const box = lvH('div', { class: 'lv-tracker-edit' });
  const out = lvMsg();
  let dirty = false;
  view.dirty.add(() => dirty && box.isConnected);
  const mark = () => { dirty = JSON.stringify(draft) !== JSON.stringify(before); save.disabled = !dirty; revert.disabled = !dirty; };
  const kept = conflicts.get(row.id);
  if (kept) {
   box.append(lvH('div', { class: 'lv-notice', role: 'alert' }, 'Someone saved this screen before you. These fields show the server values now.',
    lvH('div', { class: 'lv-actions' }, lvBtn('Reapply my edit', () => { conflicts.delete(row.id); Object.assign(draft, kept); fill(); mark(); }), lvBtn('Keep server values', () => { conflicts.delete(row.id); box.querySelector('.lv-notice').remove(); }, 'lv-btn-quiet'))));
  }
  const ev = lvSelect([['', 'Not set'], ...LIVE_EVIDENCE.map(e => [e, e])], draft.evidence || '', { 'aria-label': 'Evidence level', onchange: () => { draft.evidence = ev.value || null; mark(); } });
  const game = lvSelect([['', 'Not set'], ...GAME_VALUES.map(g => [g, liveLabel(g)])], draft.game || '', { 'aria-label': 'Game status', onchange: () => { draft.game = game.value || null; mark(); } });
  const native = lvH('textarea', { rows: 2, spellcheck: 'false', 'aria-label': 'Native assets, one per line', oninput: () => { draft.native = liveSplitList(native.value); mark(); } });
  const notes = lvH('textarea', { rows: 3, 'aria-label': 'Notes', oninput: () => { draft.notes = notes.value; mark(); } });
  const issueBox = lvH('div');
  // An issue reads as one line until the user asks to edit its text: seven issues stay short.
  const editing = new Set();
  function drawIssues() {
   issueBox.replaceChildren();
   draft.issues.forEach((issue, i) => {
    const state = lvSelect(LIVE_ISSUE_STATES.map(s => [s, liveLabel(s)]), issue.state || 'open', { class: 'lv-issue-state', 'aria-label': 'State of issue ' + issue.id, onchange: () => { issue.state = state.value; mark(); item.classList.toggle('lv-closed', !liveIssueOpen(issue)); } });
    const edit = editing.has(issue);
    const head = lvH('div', { class: 'lv-issue-head' }, state, issue.class && !edit ? lvH('span', { class: 'lv-badge', title: 'Class ' + issue.class }, issue.class) : null,
     lvH('span', { class: 'lv-mono lv-muted lv-clip', style: 'flex:1', title: issue.source || issue.id }, issue.id),
     lvBtn(edit ? 'Done' : 'Edit', () => { if (edit) editing.delete(issue); else editing.add(issue); drawIssues(); const again = issueBox.children[i] && issueBox.children[i].querySelector(edit ? 'button' : 'textarea'); if (again) again.focus(); }, 'lv-btn-quiet', { 'aria-label': (edit ? 'Stop editing issue ' : 'Edit issue ') + issue.id }),
     lvBtn('\u00d7', () => { editing.delete(issue); draft.issues.splice(i, 1); drawIssues(); mark(); }, 'lv-btn-quiet lv-icon', { title: 'Remove issue ' + issue.id, 'aria-label': 'Remove issue ' + issue.id }));
    const item = lvH('div', { class: 'lv-issue' + (liveIssueOpen(issue) ? '' : ' lv-closed') }, head);
    if (edit) {
     const cls = lvH('input', { class: 'lv-input', value: issue.class || '', maxlength: 8, 'aria-label': 'Class of issue ' + issue.id, placeholder: 'Class, for example G', oninput: () => { issue.class = cls.value.trim() || null; mark(); } });
     const text = lvH('textarea', { rows: 3, value: issue.text || '', placeholder: 'What is wrong, where', 'aria-label': 'Text of issue ' + issue.id, oninput: () => { issue.text = text.value; mark(); } });
     lvAppend(item, [text, lvField('Class', cls), issue.source ? lvH('div', { class: 'lv-small lv-muted', style: 'overflow-wrap:anywhere' }, 'Source: ' + issue.source) : null]);
    } else item.append(lvH('div', { class: 'lv-clamp lv-small', title: issue.text || '' }, issue.text || lvH('span', { class: 'lv-muted' }, 'No text')));
    issueBox.append(item);
   });
  }
  function fill() { ev.value = draft.evidence || ''; game.value = draft.game || ''; native.value = (draft.native || []).join('\n'); notes.value = draft.notes || ''; drawIssues(); }
  const addIssue = lvBtn('Add issue', () => { const issue = { id: liveNextIssueId(draft.issues, row.id), class: null, state: 'open', text: '' }; draft.issues.push(issue); editing.add(issue); drawIssues(); mark(); issueBox.lastChild.querySelector('textarea').focus(); });
  const save = lvBtn('Save', async () => {
   const patch = liveTrackerPatch(before, draft);
   if (patch.issues) patch.issues = patch.issues.filter(i => String(i.text || '').trim());
   if (!Object.keys(patch).length) { lvSay(out, 'No change.'); return; }
   save.disabled = true; lvSay(out, 'Saving');
   try {
    await api.tracker(projectId, { expectedRevision: liveRevision(data.tracker), screen: row.id, patch, author: author() || undefined });
    dirty = false; hooks.toast('Tracker saved: ' + row.title); changed('tracker');
   } catch (e) {
    if (e.conflict) { conflicts.set(row.id, structuredClone(draft)); dirty = false; changed('tracker'); hooks.toast('Tracker changed on the server: reloaded'); }
    else { lvSay(out, e.message, 'error'); save.disabled = false; }
   }
  }, 'lv-btn-main', { disabled: true });
  const revert = lvBtn('Revert', () => { editing.clear(); Object.assign(draft, structuredClone(before)); fill(); mark(); lvSay(out, ''); }, 'lv-btn-quiet', { disabled: true });
  box.append(lvH('div', { class: 'lv-pair lv-pair-ev' }, lvField('Evidence', ev), lvField('Game', game)), lvField('Native assets, one per line', native), lvField('Notes', notes),
   lvH('div', { class: 'lv-field' }, 'Issues (' + draft.issues.filter(liveIssueOpen).length + ' open)'), issueBox, lvH('div', { class: 'lv-actions' }, addIssue),
   lvH('div', { class: 'lv-actions' }, save, revert), out);
  if (data.errors.tracker) box.prepend(lvError(data.errors.tracker));
  fill();
  return box;
 }

 // ---------- Tracker section ----------
 const trackerUi = { filter: 'all', query: '', open: null };
 function drawTracker(c, data, view) {
  const rows = liveTrackerRows(data.index, data.tracker);
  const ans = liveTrackerAnswers(rows, data.provRows);
  const rev = data.tracker ? 'r' + liveRevision(data.tracker) : '';
  c.append(sectionHead('Tracker', rows.length + ' screens' + (rev ? ' \u00b7 ' + rev : ''), view));
  if (data.errors.tracker) c.append(lvError(data.errors.tracker, () => { invalidate(['tracker']); view.run(); }));
  if (!rows.length) { c.append(lvEmpty('The project has no screen.')); return; }
  const pick = f => { trackerUi.filter = trackerUi.filter === f ? 'all' : f; view.run(); };
  const gameParts = Object.entries(ans.inGame.byGame).sort((a, b) => b[1] - a[1]).map(([g, n]) => n + ' ' + liveLabel(g).toLowerCase());
  const reviewSub = ans.review.unknown + ' unknown, ' + ans.review.ai + ' AI placeholder' + (ans.review.screens ? ', on ' + ans.review.screens.size + ' screens' : '');
  const cover = game.coverage(data);
  const covered = [...cover.values()].reduce((a, x) => [a[0] + x.bound, a[1] + x.total], [0, 0]);
  const boundLine = covered[1] ? covered[0] + ' of ' + covered[1] + ' mapped elements bound on ' + cover.size + ' screens' : 'No element map';
  const presence = livePresenceByScreen(data.presence, author());
  const answer = (f, n, label, sub, title) => lvH('button', { type: 'button', class: 'lv-answer', 'aria-pressed': String(trackerUi.filter === f), title, onclick: () => pick(f) }, lvH('b', null, n), lvH('span', null, label), lvH('small', null, sub));
  c.append(lvH('div', { class: 'lv-answers' },
   answer('game', ans.inGame.count, 'In the game', gameParts.join(', ') || 'No screen has a game status', 'Screens with a game version. Select to list them.'),
   answer('missing', ans.missing.count, 'Missing in the game', 'No game screen is known', 'Screens with no known game screen. Select to list them.'),
   answer('review', ans.review.count, 'Content to review', reviewSub, 'Provenance records with no reviewed origin. Select to list them.'),
   answer('issues', ans.issues.open, 'Open issues', 'on ' + ans.issues.screens + ' screens', 'Screens with open issues. Select to list them.'),
   data.errors.bindings && absent(data.errors.bindings) ? null : answer('names', data.errors.bindings ? '?' : game.missingCount(data), 'Missing game names', boundLine, 'Bound names that the Unreal index does not have. Select to list them.')));
  // Evidence distribution: one bar, the legend says the numbers.
  const shades = { E0: '#555', E1: '#5b6a60', E2: '#647f6c', E3: '#6f9479', E4: '#7aa985', E5: '#8bc095', none: '#2a2a2a' };
  const bar = lvH('div', { class: 'lv-evbar', role: 'img', 'aria-label': 'Evidence levels: ' + LIVE_EVIDENCE.map(e => e + ' ' + ans.evidence[e]).join(', ') });
  const legend = lvH('div', { class: 'lv-legend' });
  for (const e of [...LIVE_EVIDENCE, 'none']) {
   const n = ans.evidence[e];
   if (!n) continue;
   bar.append(lvH('i', { style: 'flex:' + n + ';background:' + shades[e], title: (e === 'none' ? 'No level' : e) + ': ' + n }));
   legend.append(lvH('span', null, e === 'none' ? lvH('span', null, 'no level') : evBadge(e), ' ' + n));
  }
  c.append(lvH('div', { class: 'lv-small lv-muted' }, 'Evidence'), bar, legend);
  if (trackerUi.filter === 'review') c.append(reviewList(data));
  if (trackerUi.filter === 'names') c.append(game.missingBlock(data));
  const search = lvH('input', { class: 'lv-input lv-search', type: 'search', placeholder: 'Find a screen, asset or note', value: trackerUi.query, 'aria-label': 'Find a screen' });
  search.addEventListener('input', () => { trackerUi.query = search.value; drawList(); });
  c.append(search, chips([['all', 'All'], ['game', 'In game'], ['missing', 'Missing'], ['issues', 'Issues'], ['review', 'Review']], trackerUi.filter, pick, 'Filter screens'));
  c.append(lvH('div', { class: 'lv-legend', 'aria-hidden': 'true' }, ['in-progress', 'older-version', 'none-known'].map(g => lvH('span', null, gameDot(g), liveLabel(g))), lvH('span', null, lvH('span', { class: 'lv-badge', 'data-kind': 'issue' }, '!'), 'open issues')));
  const list = lvH('div', { role: 'list' });
  c.append(list);
  function drawList() {
   list.replaceChildren();
   const shown = liveFilterRows(rows, { ...trackerUi, filter: trackerUi.filter === 'names' ? 'all' : trackerUi.filter }, ans.review.screens);
   if (!shown.length) {
    list.append(lvEmpty(trackerUi.filter === 'review' && !ans.review.screens ? 'Screen use of the content is not measured. Run the tracker job in Share.' : 'No screen matches.'));
    return;
   }
   for (const g of data.index.groups) {
    const inGroup = shown.filter(r => r.group === g.id);
    if (!inGroup.length) continue;
    list.append(lvH('div', { class: 'lv-group', role: 'presentation' }, lvH('span', null, g.title), lvH('span', null, String(inGroup.length))));
    for (const r of inGroup) list.append(trackerRow(r));
   }
   const loose = shown.filter(r => !data.index.groups.some(g => g.id === r.group));
   if (loose.length) { list.append(lvH('div', { class: 'lv-group' }, 'Other')); for (const r of loose) list.append(trackerRow(r)); }
  }
  function trackerRow(r) {
   const expanded = trackerUi.open === r.id;
   const wrap = lvH('div', { role: 'listitem' });
   const btn = lvH('button', { type: 'button', class: 'lv-row', 'aria-expanded': String(expanded), title: r.title + ' (' + r.id + ')', onclick: () => { trackerUi.open = expanded ? null : r.id; drawList(); const again = list.querySelector('[data-screen="' + CSS.escape(r.id) + '"] .lv-row'); if (again) again.focus(); } },
    lvH('span', { class: 'lv-clip' }, r.title), people(presence.get(r.id)),
    cover.has(r.id) ? lvH('span', { class: 'lv-cover', title: cover.get(r.id).bound + ' of ' + cover.get(r.id).total + ' mapped elements have a game binding' }, cover.get(r.id).bound + '/' + cover.get(r.id).total) : null,
    r.openIssues ? lvH('span', { class: 'lv-badge', 'data-kind': 'issue', title: r.openIssues + ' open issues' }, '!' + r.openIssues) : null, evBadge(r.evidence), gameDot(r.game));
   wrap.dataset.screen = r.id;
   wrap.append(btn);
   if (expanded) {
    const panel = lvH('div', { class: 'lv-panel' },
     lvH('div', { class: 'lv-actions', style: 'margin:0 0 6px' }, lvBtn('Open screen', () => open(r.id, r.screen.defaultState)), lvH('span', { class: 'lv-small lv-muted lv-clip' }, r.screen.states.length + ' states \u00b7 ' + r.id)),
     trackerEditor(r, data, view));
    wrap.append(panel);
   }
   return wrap;
  }
  drawList();
 }
 function reviewList(data) {
  const rows = data.provRows.filter(r => LIVE_REVIEW.includes(r.provenance));
  const box = lvH('div', { class: 'lv-panel', style: 'border-radius:var(--radius,.375rem)' }, lvH('div', { class: 'lv-small lv-muted', style: 'margin:0 0 4px' }, 'Content with no reviewed origin. Set it in AI content.'));
  if (!rows.length) { box.append(lvEmpty('All content has a reviewed origin.')); return box; }
  for (const r of rows) box.append(lvH('div', { class: 'lv-item' }, lvH('div', { class: 'lv-item-head' }, lvH('span', { class: 'lv-clip', style: 'flex:1', title: r.standsFor }, r.standsFor || r.match), provChip(r.provenance)),
   lvH('div', { class: 'lv-mono lv-muted lv-clip', title: r.match }, r.match), r.screens ? screenLinks(data, r.screens) : null));
  return box;
 }
 function screenLinks(data, ids) {
  if (!ids.length) return lvH('div', { class: 'lv-small lv-muted' }, 'Used on no measured screen');
  return lvH('div', { class: 'lv-chips', style: 'margin:3px 0 0' }, ids.map(id => lvH('button', { type: 'button', class: 'lv-chip', title: 'Open ' + id, onclick: () => open(id, stateOf(data, id)) }, (data.index.byId.get(id) || { title: id }).title)));
 }

 // ---------- Lint section ----------
 const lintUi = { rule: null, severity: null, fresh: false, undecided: false, open: new Set(), more: new Map(), deciding: null, must: true };
 const canDecide = data => 'decisions' in data && !(data.errors.decisions && absent(data.errors.decisions));
 const decisionBadge = d => (d ? lvH('span', { class: 'lv-badge', 'data-decision': d.decision, title: liveLabel(d.decision) + (d.scope === 'group' ? ' (whole group)' : '') + (d.owner ? ', owner ' + d.owner : '') + (d.reason ? ': ' + d.reason : '') }, d.decision === 'wontfix' ? 'won\u2019t fix' : d.decision) : null);
 // Decision form for one key: a finding key, or a group key "<rule>|<screen>" (9.6).
 function decisionForm(key, current, data, label) {
  const out = lvMsg();
  const pick = { decision: current ? current.decision : null };
  const choice = lvH('div', { class: 'lv-chips', role: 'group', 'aria-label': 'Decision for ' + label });
  const draw = () => choice.replaceChildren(...LIVE_DECISIONS.map(d => lvH('button', { type: 'button', class: 'lv-chip', 'aria-pressed': String(pick.decision === d), title: { exception: 'Accepted on purpose: not an error', fix: 'Must be fixed in the source', wontfix: 'Known, will not be fixed' }[d], onclick: () => { pick.decision = d; draw(); } }, d === 'wontfix' ? 'won\u2019t fix' : d)));
  draw();
  const owner = lvH('input', { class: 'lv-input', value: (current && current.owner) || author(), placeholder: 'Owner', 'aria-label': 'Owner of the decision' });
  const reason = lvH('textarea', { rows: 2, value: (current && current.reason) || '', placeholder: 'Reason', maxlength: 2000, 'aria-label': 'Reason of the decision' });
  const write = body => save(out, 'decision file', ['decisions', 'lint'], () => api.write(projectId, 'decisions', { expectedRevision: liveRevision(data.decisions), ...body, author: author() || undefined }), body.remove ? 'Decision cleared' : 'Decision saved');
  const ok = lvBtn('Save decision', async () => {
   if (!needAuthor(out)) return;
   if (!pick.decision) { lvSay(out, 'Choose exception, fix or won\u2019t fix.', 'error'); return; }
   if (!reason.value.trim()) { lvSay(out, 'Write the reason: the next reader needs it.', 'error'); return; }
   if (await write({ set: { [key]: { decision: pick.decision, owner: owner.value.trim(), reason: reason.value.trim() } } })) lintUi.deciding = null;
  }, 'lv-btn-main');
  const clear = current && current.scope !== 'lint' && current.key === key ? lvBtn('Clear', async () => { if (await write({ remove: [key] })) lintUi.deciding = null; }, 'lv-btn-quiet') : null;
  return lvH('div', { class: 'lv-decide' }, lvH('div', { class: 'lv-small lv-muted lv-clip', title: key }, label), choice, lvField('Owner', owner), lvField('Reason', reason), lvH('div', { class: 'lv-actions' }, ok, clear), out);
 }
 // hideRule: the list already names the rule (the owner decisions block), so the line shows the state.
 function findingRow(f, data, view, { hideRule = false } = {}) {
  const where = [f.state, f.file ? f.file + (f.line ? ':' + f.line : '') : null, f.element].filter(Boolean).join(' \u00b7 ');
  const target = f.screen;
  const d = liveDecisionOf(data.decisions, f, f.screen);
  const line = hideRule ? where || f.rule : f.rule + (where ? ' \u00b7 ' + where : '');
  const body = [lvH('span', { class: 'lv-sev', 'data-sev': d && d.decision === 'exception' ? 'info' : f.severity, title: f.severity }),
   lvH('span', { style: 'flex:1;min-width:0' }, lvH('span', { class: 'lv-clamp', style: 'font-size:12px' }, f.message), lvH('span', { class: 'lv-mono lv-muted lv-clip', style: 'display:block', title: f.rule + ' ' + where }, line),
    d ? lvH('span', { class: 'lv-small lv-clip', style: 'display:block;margin-top:1px' }, decisionBadge(d), d.owner || d.reason ? ' ' + [d.owner, d.reason].filter(Boolean).join(': ') : '') : null),
   f.fresh ? lvH('span', { class: 'lv-badge', 'data-kind': 'new' }, 'New') : null];
  const row = target ? lvH('button', { type: 'button', class: 'lv-row', style: 'align-items:stretch', title: 'Open ' + target + (f.state ? ', state ' + f.state : ''), onclick: () => open(target, stateOf(data, target, f.state)) }, body)
   : lvH('div', { class: 'lv-row', style: 'align-items:stretch;cursor:default' }, body);
  if (!view || !canDecide(data)) return row;
  const key = liveFindingKey(f);
  const deciding = lintUi.deciding === key;
  const item = lvH('div', { class: 'lv-finding' }, lvH('div', { class: 'lv-finding-row' }, row, lvBtn(deciding ? 'Close' : 'Decide', () => { lintUi.deciding = deciding ? null : key; view.run(); }, 'lv-btn-quiet lv-decide-btn', { 'aria-expanded': String(deciding), 'aria-label': (deciding ? 'Close the decision of ' : 'Decide ') + f.rule + (f.state ? ' on ' + f.state : '') })));
  if (deciding) item.append(decisionForm(key, d, data, 'This finding'));
  return item;
 }
 function findingList(findings, data, key, view) {
  const box = lvH('div');
  const limit = lintUi.more.get(key) || PAGE;
  for (const f of findings.slice(0, limit)) box.append(findingRow(f, data, view));
  if (findings.length > limit) box.append(lvBtn('Show ' + Math.min(PAGE * 4, findings.length - limit) + ' more of ' + (findings.length - limit), () => { lintUi.more.set(key, limit + PAGE * 4); box.replaceWith(findingList(findings, data, key, view)); }, 'lv-btn-quiet lv-more'));
  return box;
 }
 // Per screen group: one line per rule, with the decision of the group key "<rule>|<screen>".
 function ruleDecisions(g, data, view) {
  if (!g.screen || !canDecide(data)) return null;
  const rules = new Map();
  for (const f of g.findings) rules.set(f.rule, (rules.get(f.rule) || 0) + 1);
  const box = lvH('div', { class: 'lv-rule-decisions' });
  for (const [rule, n] of rules) {
   const key = liveGroupKey(rule, g.screen);
   const all = (data.decisions && data.decisions.decisions) || {};
   const d = all[key] && all[key].decision ? { ...all[key], scope: 'group', key } : null;
   const deciding = lintUi.deciding === key;
   box.append(lvH('div', { class: 'lv-finding-row', style: 'align-items:center' }, lvH('span', { class: 'lv-mono lv-clip', style: 'flex:1', title: rule + ' on ' + g.title }, rule), lvH('span', { class: 'lv-num' }, String(n)), decisionBadge(d),
    lvBtn(deciding ? 'Close' : 'Decide all', () => { lintUi.deciding = deciding ? null : key; view.run(); }, 'lv-btn-quiet lv-decide-btn', { 'aria-expanded': String(deciding), 'aria-label': 'Decide every ' + rule + ' finding on ' + g.title })));
   if (deciding) box.append(decisionForm(key, d, data, n + ' ' + rule + ' findings on ' + g.title));
  }
  return box;
 }
 function drawLint(c, data, view) {
  const lint = data.lint;
  c.append(sectionHead('Lint', lint && lint.date ? liveShortDate(lint.date) : '', view));
  c.append(jobControl('lint', [['Run lint', {}, 'lv-btn-main']]));
  if (data.errors.lint) { c.append(lvError(data.errors.lint, () => { invalidate(['lint']); view.run(); })); return; }
  if (!lint) { c.append(lvEmpty('No lint result yet. Run lint to check the rules.')); return; }
  if (data.errors.decisions && !absent(data.errors.decisions)) c.append(lvError(data.errors.decisions, () => { invalidate(['decisions']); view.run(); }));
  const decided = (f, screen) => !!liveDecisionOf(data.decisions, f, screen);
  // The owner decides each double-navigation finding: they come first, per screen.
  const must = liveMustDecide(lint, data.index, data.decisions);
  if (must.total) {
   const body = lvH('div');
   for (const g of must.groups) {
    body.append(lvH('div', { class: 'lv-group' }, g.screen ? lvH('button', { type: 'button', class: 'lv-link lv-clip', title: 'Open ' + g.title, onclick: () => open(g.screen, stateOf(data, g.screen)) }, g.title) : lvH('span', null, g.title), lvH('span', { title: g.open + ' of ' + g.findings.length + ' without a decision' }, g.open ? String(g.open) : 'done')));
    for (const f of g.findings) body.append(findingRow(f, data, view, { hideRule: true }));
   }
   c.append(lvH('div', { class: 'lv-must' + (must.open ? ' lv-must-open' : '') }, lvDetails('Double navigation', must.open ? must.open + ' open' : 'decided', lintUi.must, o => { lintUi.must = o; }, lvH('p', { class: 'lv-small lv-muted', style: 'margin:0 0 4px' }, 'Two tab axes on one page. The owner decides each finding: exception, fix or will not fix.'), body)));
  }
  const all = liveLintGroups(lint, data.index);
  const undecidedCount = liveLintGroups(lint, data.index, { keep: (f, s) => !decided(f, s) }).groups.reduce((a, g) => a + g.findings.length, 0);
  const res = liveLintGroups(lint, data.index, { ...lintUi, keep: lintUi.undecided ? (f, s) => !decided(f, s) : null });
  const t = all.total;
  c.append(lvH('div', { class: 'lv-chips', role: 'group', 'aria-label': 'Filter findings' },
   [['error', t.error, 'errors'], ['warning', t.warning, 'warnings'], ['info', t.info, 'info']].map(([s, n, label]) => lvH('button', { type: 'button', class: 'lv-chip', 'aria-pressed': String(lintUi.severity === s), onclick: () => { lintUi.severity = lintUi.severity === s ? null : s; view.run(); } }, lvH('span', { class: 'lv-badge', 'data-kind': s, style: 'margin-right:3px' }, String(n)), label)),
   lvH('button', { type: 'button', class: 'lv-chip', 'aria-pressed': String(lintUi.fresh), title: 'Findings that the baseline does not accept', onclick: () => { lintUi.fresh = !lintUi.fresh; view.run(); } }, t.fresh + ' new'),
   !canDecide(data) ? null : lvH('button', { type: 'button', class: 'lv-chip', 'aria-pressed': String(lintUi.undecided), title: 'Findings with no decision yet', onclick: () => { lintUi.undecided = !lintUi.undecided; view.run(); } }, undecidedCount + ' no decision')));
  const table = lvH('table', { class: 'lv-rules', 'aria-label': 'Findings per rule. Select a rule to filter.' }, lvH('thead', null, lvH('tr', null, lvH('th', null, 'Rule'), lvH('th', { title: 'Errors' }, 'E'), lvH('th', { title: 'Warnings' }, 'W'), lvH('th', { title: 'Info' }, 'I'))));
  const tbody = lvH('tbody');
  for (const r of all.rules) {
   const tr = lvH('tr', { tabindex: 0, 'aria-selected': String(lintUi.rule === r.rule), title: r.describe || r.rule }, lvH('td', { class: 'lv-mono' }, r.rule), lvH('td', null, r.error || ''), lvH('td', null, r.warning || ''), lvH('td', null, r.info || ''));
   const act = () => { lintUi.rule = lintUi.rule === r.rule ? null : r.rule; view.run(); };
   tr.addEventListener('click', act); tr.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
   tbody.append(tr);
  }
  table.append(tbody); c.append(table);
  const shown = res.groups.reduce((a, g) => a + g.findings.length, 0);
  c.append(lvH('div', { class: 'lv-small lv-muted', style: 'margin:0 0 4px' }, shown + ' of ' + all.count + ' findings' + (lintUi.rule ? ' \u00b7 ' + lintUi.rule : '') + ' \u00b7 by screen'));
  if (!res.groups.length) { c.append(lvEmpty('No finding matches the filter.')); return; }
  for (const g of res.groups) {
   const counts = [g.error ? g.error + ' E' : '', g.warning ? g.warning + ' W' : '', g.info ? g.info + ' I' : ''].filter(Boolean).join(' ');
   const body = lvH('div');
   const fill = () => lvAppend(body, [ruleDecisions(g, data, view), findingList(g.findings, data, g.id, view)]);
   const d = lvDetails(g.title, counts, lintUi.open.has(g.id), isOpen => { if (isOpen) { lintUi.open.add(g.id); if (!body.childNodes.length) fill(); } else lintUi.open.delete(g.id); }, body);
   if (lintUi.open.has(g.id)) fill();
   c.append(d);
  }
 }

 // ---------- AI content section ----------
 const provUi = { filter: 'review', open: null, folder: '', screen: '', query: '', selected: new Set(), bulkValue: 'authored', bulkNote: '', refocus: false, timer: null };
 function provenanceEditor(row, data, view, { title, withAuthor = true } = {}) {
  const box = lvH('div');
  const out = lvMsg();
  let dirty = false;
  view.dirty.add(() => dirty && box.isConnected);
  const value = lvSelect(LIVE_PROVENANCE.map(v => [v, liveLabel(v)]), row.provenance, { 'aria-label': 'Provenance of ' + (title || row.match), onchange: () => { dirty = true; } });
  const note = lvH('textarea', { rows: 2, value: row.note || '', placeholder: 'Why: source, file, decision', 'aria-label': 'Review note', oninput: () => { dirty = true; } });
  const save = lvBtn('Save', async () => {
   const reviewer = needAuthor(out);
   if (!reviewer) return;
   if (!row.target) { lvSay(out, 'This element has no selector, so no rule can name it.', 'error'); return; }
   save.disabled = true; lvSay(out, 'Saving');
   try {
    await api.provenance(projectId, { expectedRevision: liveRevision(data.provenance), target: row.target, provenance: value.value, note: note.value.trim(), reviewer });
    dirty = false; hooks.toast('Provenance saved: ' + liveLabel(value.value)); changed('provenance', 'measure');
   } catch (e) {
    save.disabled = false;
    if (e.conflict) { dirty = false; lvSay(out, conflictText(e, 'provenance file'), 'error'); invalidate(['provenance']); setTimeout(() => refreshViews(['provenance']), 2500); }
    else lvSay(out, e.message, 'error');
   }
  }, 'lv-btn-main');
  lvAppend(box, [lvField('Origin', value), lvField('Note', note), withAuthor ? authorField() : null, lvH('div', { class: 'lv-actions' }, save), out]);
  return box;
 }
 function drawProvenance(c, data, view) {
  const rows = data.provRows;
  c.append(sectionHead('AI content', rows.length + ' records', view));
  if (data.errors.provenance) { c.append(lvError(data.errors.provenance, () => { invalidate(['provenance']); view.run(); })); return; }
  // Asset files with no rule (9.7): always visible when the count is not 0.
  const noRule = liveNoRuleCount(data.provenance, data.lint);
  if (noRule.count) {
   const files = lvH('div', null, noRule.files.slice(0, 60).map(f => lvH('div', { class: 'lv-mono lv-muted lv-clip', title: f }, f)), noRule.files.length > 60 ? lvH('div', { class: 'lv-small lv-muted' }, (noRule.files.length - 60) + ' more') : null);
   c.append(lvH('div', { class: 'lv-notice lv-norule', role: 'status' }, lvH('div', null, lvH('b', null, String(noRule.count)), ' asset files have no provenance rule.'),
    lvH('p', { class: 'lv-small lv-muted', style: 'margin:2px 0 0' }, 'Fill adds one "unknown" rule per folder or name pattern, with a hint. It never sets another value.'),
    jobControl('provenance-fill', [['Fill with unknown rules', {}]], { key: 'provenance-fill' }),
    noRule.files.length ? lvDetails('Files', String(noRule.files.length), false, null, files) : null));
  } else if (noRule.count === 0) c.append(lvH('div', { class: 'lv-small lv-muted', style: 'margin:0 0 6px' }, 'Every asset file has a provenance rule.'));
  if (!rows.length) { c.append(lvEmpty('The project has no provenance record.')); return; }
  const count = v => rows.filter(r => r.provenance === v).length;
  const review = rows.filter(r => LIVE_REVIEW.includes(r.provenance)).length;
  c.append(chips([['review', 'To review ' + review], ['all', 'All ' + rows.length], ...LIVE_PROVENANCE.filter(count).map(v => [v, liveLabel(v) + ' ' + count(v)])], provUi.filter, f => { provUi.filter = f; view.run(); }, 'Filter by origin'));
  const measured = rows.some(r => r.screens);
  const folders = liveProvFolders(rows);
  const screens = measured ? data.index.screens.filter(s => rows.some(r => r.screens && r.screens.includes(s.id))) : [];
  const folderSel = lvSelect([['', 'All folders'], ...folders.map(f => [f.folder, f.folder + ' (' + f.count + ')'])], provUi.folder, { 'aria-label': 'Filter by folder', onchange: () => { provUi.folder = folderSel.value; view.run(); } });
  const screenSel = lvSelect([['', measured ? 'All screens' : 'Screens: not measured'], ...screens.map(s => [s.id, s.title])], provUi.screen, { 'aria-label': 'Filter by screen', disabled: !measured, onchange: () => { provUi.screen = screenSel.value; view.run(); } });
  const search = lvH('input', { class: 'lv-input lv-search', type: 'search', placeholder: 'Find a pattern, selector or note', value: provUi.query, 'aria-label': 'Find a provenance record' });
  search.addEventListener('input', () => { provUi.query = search.value; clearTimeout(provUi.timer); provUi.timer = setTimeout(() => { provUi.refocus = true; view.run(); }, 250); });
  c.append(lvH('div', { class: measured ? 'lv-pair' : '', style: 'margin:0 0 6px' }, folderSel, measured ? screenSel : null), search);
  if (provUi.refocus) { provUi.refocus = false; search.focus(); search.setSelectionRange(search.value.length, search.value.length); }
  if (!measured) c.append(lvH('div', { class: 'lv-small lv-muted', style: 'margin:0 0 4px' }, 'Screen use is not measured yet.'), jobControl('tracker', [['Measure screen use', {}]], { key: 'tracker-prov' }));
  const shown = liveProvFilter(rows, { value: provUi.filter, folder: provUi.folder, screen: provUi.screen, query: provUi.query });
  // Keep only the selected records that the filter still shows.
  const shownKeys = new Set(shown.map(r => r.key));
  for (const k of [...provUi.selected]) if (!shownKeys.has(k)) provUi.selected.delete(k);
  let bar = bulkBar(shown, data, view, () => { const next = bulkBar(shown, data, view, redraw); bar.replaceWith(next); bar = next; });
  function redraw() { const next = bulkBar(shown, data, view, redraw); bar.replaceWith(next); bar = next; for (const b of c.querySelectorAll('.lv-check-box')) b.checked = provUi.selected.has(b.dataset.key); }
  c.append(bar);
  if (!shown.length) { c.append(lvEmpty('No record matches.')); return; }
  for (const kind of ['element', 'asset']) {
   const list = shown.filter(r => r.kind === kind);
   if (!list.length) continue;
   c.append(lvH('div', { class: 'lv-group' }, lvH('span', null, kind === 'asset' ? 'Asset files' : 'Elements'), lvH('span', null, String(list.length))));
   for (const r of list) {
    const expanded = provUi.open === r.key;
    const wrap = lvH('div', { class: 'lv-sel-row' });
    const box = lvH('input', { type: 'checkbox', class: 'lv-check-box', checked: provUi.selected.has(r.key), 'data-key': r.key, 'aria-label': 'Select ' + (r.standsFor || r.match), onchange: e => { if (e.target.checked) provUi.selected.add(r.key); else provUi.selected.delete(r.key); redraw(); } });
    wrap.append(lvH('div', { class: 'lv-finding-row' }, box, lvH('button', { type: 'button', class: 'lv-row', style: 'align-items:flex-start', 'aria-expanded': String(expanded), onclick: () => { provUi.open = expanded ? null : r.key; view.run(); } },
     lvH('span', { style: 'flex:1;min-width:0' }, lvH('span', { class: 'lv-clamp' }, r.standsFor || r.match), lvH('span', { class: 'lv-mono lv-muted lv-clip', style: 'display:block', title: r.match }, r.match),
      r.screens ? lvH('span', { class: 'lv-small lv-muted', style: 'display:block' }, r.screens.length + ' screens') : null), provChip(r.provenance))));
    if (expanded) wrap.append(lvH('div', { class: 'lv-panel' }, r.hint ? lvH('p', { class: 'lv-small lv-muted', style: 'margin:0 0 6px' }, r.hint) : null,
     r.reviewer ? lvH('p', { class: 'lv-small', style: 'margin:0 0 6px' }, 'Reviewed by ' + r.reviewer + (r.date ? ', ' + liveShortDate(r.date) : '')) : null,
     r.screens ? screenLinks(data, r.screens) : null, provenanceEditor(r, data, view)));
    c.append(wrap);
   }
  }
 }
 // Bulk set (9.7): one write with every selected target.
 function bulkBar(shown, data, view, redraw) {
  const n = provUi.selected.size;
  const all = shown.length && shown.every(r => provUi.selected.has(r.key));
  const selAll = lvH('label', { class: 'lv-check lv-small' }, lvH('input', { type: 'checkbox', checked: !!all, 'aria-label': 'Select all ' + shown.length + ' shown records', onchange: e => { for (const r of shown) { if (e.target.checked) provUi.selected.add(r.key); else provUi.selected.delete(r.key); } redraw(); } }), n ? n + ' selected' : 'Select all ' + shown.length);
  const bar = lvH('div', { class: 'lv-bulk' + (n ? ' lv-bulk-on' : '') }, selAll);
  if (!n) return bar;
  const out = lvMsg();
  const value = lvSelect(LIVE_PROVENANCE.map(v => [v, liveLabel(v)]), provUi.bulkValue, { 'aria-label': 'Origin to set on the selected records', onchange: () => { provUi.bulkValue = value.value; } });
  const note = lvH('input', { class: 'lv-input', placeholder: 'Note for all', value: provUi.bulkNote, 'aria-label': 'Note for the selected records', oninput: () => { provUi.bulkNote = note.value; } });
  view.dirty.add(() => !!note.value.trim() && note.isConnected);
  const go = lvBtn('Set ' + n, async () => {
   const reviewer = needAuthor(out);
   if (!reviewer) return;
   const targets = data.provRows.filter(r => provUi.selected.has(r.key)).map(r => r.target).filter(Boolean);
   go.disabled = true;
   const ok = await save(out, 'provenance file', ['provenance', 'measure'], () => api.provenance(projectId, { expectedRevision: liveRevision(data.provenance), targets, provenance: value.value, note: note.value.trim(), reviewer }), targets.length + ' records set to ' + liveLabel(value.value), () => { note.value = ''; });
   if (ok) { provUi.selected.clear(); provUi.bulkNote = ''; } else go.disabled = false;
  }, 'lv-btn-main');
  bar.append(lvH('div', { class: 'lv-issue-head', style: 'margin-top:4px' }, value, go), note, lvBtn('Clear selection', () => { provUi.selected.clear(); redraw(); }, 'lv-btn-quiet'), out);
  return bar;
 }

 // ---------- Comments section ----------
 const commentUi = { open: true };
 async function commentAction(action, c, out) {
  const who = needAuthor(out);
  if (!who) return;
  lvSay(out, 'Saving');
  try { await api.feedback(projectId, { action, commentId: liveCommentId(c), author: who }); hooks.toast('Comment ' + (action === 'resolve' ? 'resolved' : action === 'reopen' ? 'reopened' : 'deleted')); changed('feedback'); }
  catch (e) { lvSay(out, e.message, 'error'); }
 }
 function commentItem(c, data, { showElement = true } = {}) {
  const out = lvMsg();
  const isOpen = liveCommentOpen(c);
  const go = () => { if (c.screen) open(c.screen, stateOf(data, c.screen, c.state)); if (c.elementId) hooks.selectElement(c.elementId); };
  return lvH('div', { class: 'lv-item' },
   showElement ? lvH('div', { class: 'lv-item-head' }, lvH('button', { type: 'button', class: 'lv-link lv-mono lv-clip', style: 'flex:1', title: 'Open ' + (c.screen || 'screen') + ' and select ' + c.elementId, onclick: go }, c.elementId || 'No element'), isOpen ? null : lvH('span', { class: 'lv-badge' }, 'Resolved')) : null,
   lvH('p', { class: 'lv-comment-text' }, c.text),
   lvH('div', { class: 'lv-small lv-muted' }, [c.author || 'Anonymous', liveShortDate(c.createdAt), c.state || c.stateKey].filter(Boolean).join(' \u00b7 ')),
   lvH('div', { class: 'lv-actions' }, isOpen ? lvBtn('Resolve', () => commentAction('resolve', c, out)) : lvBtn('Reopen', () => commentAction('reopen', c, out)),
    showElement ? null : lvBtn('Show', go, 'lv-btn-quiet'), c.editable === false ? null : lvConfirmBtn('Delete', 'Confirm delete', () => commentAction('delete', c, out), 'lv-btn-quiet')), out);
 }
 function drawComments(c, data, view) {
  if (data.errors.feedback) { c.append(sectionHead('Comments', '', view), lvError(data.errors.feedback, () => { invalidate(['feedback']); view.run(); })); return; }
  const res = liveCommentGroups(data.feedback, data.index, data.idScreens, { open: commentUi.open });
  c.append(sectionHead('Comments', res.counts.open + ' open of ' + res.counts.total, view));
  c.append(chips([[true, 'Open ' + res.counts.open], [false, 'All ' + res.counts.total]], commentUi.open, v => { commentUi.open = v; view.run(); }, 'Filter comments'));
  c.append(authorField());
  if (!res.groups.length) { c.append(lvEmpty(res.counts.total ? 'No open comment.' : 'No comment yet. Comment on an element in the Live view.')); return; }
  for (const g of res.groups) {
   c.append(lvH('div', { class: 'lv-group' }, g.screen ? lvH('button', { type: 'button', class: 'lv-link lv-clip', title: 'Open ' + g.title, onclick: () => open(g.screen, stateOf(data, g.screen)) }, g.title) : lvH('span', null, g.title), lvH('span', null, String(g.comments.length))));
   for (const cm of g.comments) c.append(commentItem(cm, data));
  }
 }

 // ---------- Overrides section ----------
 // Status flow of 9.3: proposed -> pending (Accept) -> requested (Hand to agent, with a note) -> removed
 // when an agent applied it; rejected with a reason. Every change is one revision-checked write.
 const ovUi = { selected: new Set(), open: new Set(['proposed', 'pending', 'requested']), acting: null };
 function overrideWrite(out, data, body, okText) {
  return save(out, 'override file', ['overrides'], () => api.overrides(projectId, { expectedRevision: liveRevision(data.overrides), ...body, author: author() || undefined }), okText);
 }
 function setStatus(out, data, records, status, note) {
  return overrideWrite(out, data, { status: liveStatusChanges(records, status, note) }, records.length === 1 ? 'Override ' + liveLabel(status).toLowerCase() : records.length + ' overrides ' + liveLabel(status).toLowerCase());
 }
 async function removeOverride(r, data, out) { await overrideWrite(out, data, { remove: [r.id] }, 'Override removed'); }
 // A status change that needs a text: the button opens a small form under the record.
 function textAction(item, out, label, placeholder, required, run) {
  return lvBtn(label, () => {
   const old = item.querySelector(':scope > .lv-inline-form');
   if (old) { old.remove(); return; }
   const text = lvH('textarea', { rows: 2, maxlength: 2000, placeholder, 'aria-label': placeholder });
   const go = lvBtn(label, async () => { if (required && !text.value.trim()) { lvSay(out, 'Write the ' + (required === true ? 'text' : required) + ' first.', 'error'); text.focus(); return; } if (!needAuthor(out)) return; go.disabled = true; if (!(await run(text.value.trim()))) go.disabled = false; }, 'lv-btn-main');
   const form = lvH('div', { class: 'lv-inline-form' }, text, lvH('div', { class: 'lv-actions' }, go, lvBtn('Cancel', () => form.remove(), 'lv-btn-quiet')));
   item.insertBefore(form, out);
   text.focus();
  });
 }
 // grouped: the list groups by status, so the status badge would repeat the group title.
 function overrideItem(r, data, { selectable = false, onSelect = null, grouped = false } = {}) {
  const out = lvMsg();
  const status = r.status || 'pending';
  const item = lvH('div', { class: 'lv-item lv-ov', 'data-status': status, 'data-override': r.id });
  const head = lvH('div', { class: 'lv-item-head' },
   selectable ? lvH('input', { type: 'checkbox', class: 'lv-check-box', 'data-key': r.id, checked: ovUi.selected.has(r.id), 'aria-label': 'Select override of ' + (r.element || r.id), onchange: e => { if (e.target.checked) ovUi.selected.add(r.id); else ovUi.selected.delete(r.id); if (onSelect) onSelect(); } }) : null,
   lvH('button', { type: 'button', class: 'lv-link lv-mono lv-clip', style: 'flex:1', title: 'Open and select ' + r.element, onclick: () => { open(r.screen, stateOf(data, r.screen, r.state)); hooks.selectElement(r.target && r.target.id || r.element); } }, r.element || 'No target'),
   grouped ? null : lvH('span', { class: 'lv-badge', 'data-status': status }, liveLabel(status)));
  lvAppend(item, [head, lvH('div', { class: 'lv-mono', style: 'margin:2px 0;overflow-wrap:anywhere' }, liveDescribeOverride(r)),
   r.note ? lvH('p', { class: 'lv-comment-text lv-muted' }, r.note) : null,
   liveOverrideReason(r) ? lvH('p', { class: 'lv-comment-text' }, lvH('span', { class: 'lv-muted' }, (status === 'rejected' ? 'Reason' : status === 'requested' ? 'For the agent' : 'Note') + ': '), liveOverrideReason(r)) : null,
   lvH('div', { class: 'lv-small lv-muted' }, [r.author, liveShortDate(r.date), r.state, r.source && r.source.concept ? 'from concept ' + r.source.concept : null].filter(Boolean).join(' \u00b7 '))]);
  const acts = lvH('div', { class: 'lv-actions' });
  if (status === 'proposed') acts.append(lvBtn('Accept', () => setStatus(out, data, [r], 'pending'), 'lv-btn-main', { title: 'Accept: the record becomes a pending source change' }), lvConfirmBtn('Drop', 'Confirm drop', () => removeOverride(r, data, out), 'lv-btn-quiet'));
  else {
   if (status === 'pending') acts.append(textAction(item, out, 'Hand to agent', 'Note for the agent: what to change, where', false, note => setStatus(out, data, [r], 'requested', note)));
   if (status === 'requested' || status === 'rejected') acts.append(lvBtn('Back to pending', () => setStatus(out, data, [r], 'pending'), 'lv-btn-quiet'));
   if (status !== 'rejected') acts.append(textAction(item, out, 'Reject', 'Reason of the reject', 'reason', reason => setStatus(out, data, [r], 'rejected', reason)));
   acts.append(lvConfirmBtn('Remove', 'Confirm remove', () => removeOverride(r, data, out), 'lv-btn-quiet'));
  }
  item.append(acts, out);
  return item;
 }
 function verifyResult(j) {
  const r = j.result || {};
  if (j.status === 'failed' && !j.result) return null;
  const ok = r.ok ?? (r.exitCode === 0);
  const regress = liveList(r.regressions || r.regressed);
  const bad = liveList(r.mismatches || r.different || r.failed);
  return lvH('div', { class: 'lv-small', style: 'margin:4px 0 0' }, lvH('div', null, lvH('span', { class: 'lv-badge', 'data-kind': ok ? 'ok' : 'error' }, ok ? 'source matches' : 'not yet'), ' ',
   ok ? 'The source gives the wanted result and no other state changed.' : [bad.length ? bad.length + ' states differ from the source (A with the records, B from the source)' : '', regress.length ? regress.length + ' states regressed' : ''].filter(Boolean).join(', ') || 'See the log.'),
   // One entry per state: the state, the notes of the compare, then the first element differences.
   [...bad.map(x => ['A != B', x]), ...regress.map(x => ['regression', x])].slice(0, 20).map(([kind, x]) => typeof x === 'string' ? lvH('div', { class: 'lv-mono lv-muted lv-clip' }, x)
    : lvH('div', { class: 'lv-verify-diff', style: 'margin:4px 0' }, lvH('div', { class: 'lv-mono', style: 'overflow-wrap:anywhere' }, kind + ' ' + (x.id || x.state || '?') + (liveList(x.notes).length ? ': ' + liveList(x.notes).join('; ') : '') + (x.pixels ? ' (' + x.pixels + ' px)' : '')),
     liveList(x.diffs).slice(0, 8).map(d => lvH('div', { class: 'lv-mono lv-muted', style: 'overflow-wrap:anywhere;padding-left:8px' }, String(d))))),
   r.report ? lvH('a', { class: 'lv-btn', href: r.report, target: '_blank', rel: 'noopener' }, 'Open report') : null);
 }
 function drawOverrides(c, data, view) {
  c.append(sectionHead('Overrides', data.overrides ? 'r' + liveRevision(data.overrides) : '', view));
  if (data.errors.overrides) { c.append(lvError(data.errors.overrides, () => { invalidate(['overrides']); view.run(); })); return; }
  const res = liveOverrideGroups(data.overrides, data.index);
  const known = new Set(res.groups.flatMap(g => g.rows.map(r => r.id)));
  for (const id of [...ovUi.selected]) if (!known.has(id)) ovUi.selected.delete(id);
  c.append(lvH('div', { class: 'lv-answers' }, lvH('div', { class: 'lv-answer', style: 'cursor:default' }, lvH('b', null, res.counts.pending + res.counts.requested), lvH('span', null, 'Pending source changes'), lvH('small', null, res.counts.requested + ' handed to an agent. An agent turns each record into source, then removes it.'))));
  if (!res.total) { c.append(lvEmpty('No override. Use Edit in the Live view to make one.')); return; }
  // Selection tools: one bar for every group.
  let bar = selectionBar();
  c.append(bar);
  function redraw() { const next = selectionBar(); bar.replaceWith(next); bar = next; for (const b of c.querySelectorAll('.lv-ov .lv-check-box')) b.checked = ovUi.selected.has(b.dataset.key); }
  function selectionBar() {
   const picked = res.groups.flatMap(g => g.rows).filter(r => ovUi.selected.has(r.id));
   const out = lvMsg();
   const box = lvH('div', { class: 'lv-bulk' + (picked.length ? ' lv-bulk-on' : '') });
   // The verdict of the last verify stays in view: Verify and close removes the records, and with them the selection.
   if (!picked.length) { box.append(lvH('div', { class: 'lv-small lv-muted' }, 'Select records to accept, drop or verify them together.'), jobControl('overrides-verify', [], { key: 'overrides-verify', render: verifyResult, showLog: false })); return box; }
   const proposed = picked.filter(r => r.status === 'proposed');
   box.append(lvH('div', { class: 'lv-small' }, picked.length + ' selected'), lvH('div', { class: 'lv-actions' },
    proposed.length ? lvBtn('Accept ' + proposed.length, () => setStatus(out, data, proposed, 'pending'), 'lv-btn-main') : null,
    proposed.length ? lvConfirmBtn('Drop ' + proposed.length, 'Confirm drop ' + proposed.length, () => overrideWrite(out, data, { remove: proposed.map(r => r.id) }, proposed.length + ' proposed overrides dropped'), 'lv-btn-quiet') : null,
    lvBtn('Clear', () => { ovUi.selected.clear(); redraw(); }, 'lv-btn-quiet')),
    // Verify and close removes the records when the source gives the same result (tux overrides verify --close).
    jobControl('overrides-verify', [['Verify ' + picked.length + ' against the source', () => ({ records: picked.map(r => r.id) })], ['Verify and close', () => ({ records: picked.map(r => r.id), close: true })]], { key: 'overrides-verify', render: verifyResult }), out);
   return box;
  }
  for (const g of res.groups) {
   if (!g.rows.length) continue;
   const body = lvH('div');
   const tools = lvH('div', { class: 'lv-actions', style: 'margin:0 0 4px' }, lvBtn('Select ' + g.rows.length, () => { for (const r of g.rows) ovUi.selected.add(r.id); redraw(); }, 'lv-btn-quiet', { 'aria-label': 'Select every ' + g.status + ' override' }));
   if (g.status === 'pending') {
    const out = lvMsg();
    const holder = lvH('div');
    tools.append(textAction(holder, out, 'Hand all pending to agent', 'Note for the agent, for every pending record', false, note => setStatus(out, data, g.rows, 'requested', note)));
    holder.append(out);
    body.append(tools, holder);
   } else body.append(tools);
   let screen;
   for (const r of g.rows) {
    if (r.screen !== screen) { screen = r.screen; const s = data.index.byId.get(r.screen); body.append(lvH('div', { class: 'lv-subgroup' }, s ? s.title : r.screen || 'No screen')); }
    body.append(overrideItem(r, data, { selectable: true, onSelect: redraw, grouped: true }));
   }
   c.append(lvDetails(liveLabel(g.status), String(g.rows.length), ovUi.open.has(g.status), o => { if (o) ovUi.open.add(g.status); else ovUi.open.delete(g.status); }, body));
  }
 }

 // ---------- Contracts section ----------
 const contractUi = { diff: new Map(), pack: new Map() };
 async function showDiff(screen, rev, box) {
  box.replaceChildren(lvLoading('Comparing r' + (rev - 1) + ' and r' + rev));
  try {
   const [a, b] = await Promise.all([api.contracts(projectId, screen, rev - 1), api.contracts(projectId, screen, rev)]);
   const d = liveContractDiff(a, b);
   box.replaceChildren();
   if (d.same) { box.append(lvEmpty('No change between r' + (rev - 1) + ' and r' + rev + '.')); return; }
   const line = (label, list) => list.length ? lvH('div', { class: 'lv-small', style: 'margin:2px 0' }, lvH('b', null, label + ' (' + list.length + '): '), lvH('span', { class: 'lv-mono' }, list.join(', '))) : null;
   box.append(line('States added', d.statesAdded), line('States removed', d.statesRemoved), line('Elements added', d.added), line('Elements removed', d.removed));
   if (d.changed.length) {
    box.append(lvH('div', { class: 'lv-small', style: 'margin:4px 0 2px' }, lvH('b', null, 'Changed (' + d.changed.length + ')')));
    for (const ch of d.changed.slice(0, 60)) box.append(lvH('div', { class: 'lv-item lv-small' }, lvH('div', { class: 'lv-mono lv-clip', title: ch.id }, ch.id + ' @ ' + ch.state), ch.fields.map(f => lvH('div', { class: 'lv-mono lv-muted', style: 'overflow-wrap:anywhere' }, f.field + ': ' + f.from + ' -> ' + f.to))));
    if (d.changed.length > 60) box.append(lvH('div', { class: 'lv-small lv-muted' }, (d.changed.length - 60) + ' more changes: see the pack.'));
   }
  } catch (e) { box.replaceChildren(lvError(e)); }
 }
 async function showPack(screen, rev, box) {
  box.replaceChildren(lvLoading('Loading pack'));
  try {
   const text = await api.pack(projectId, screen, rev);
   const pre = lvH('pre', { class: 'lv-log lv-pack', tabindex: 0, 'aria-label': 'Work pack of ' + screen }, text);
   const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
   box.replaceChildren(lvH('div', { class: 'lv-actions', style: 'margin:0 0 4px' }, lvBtn('Copy', async () => { try { await navigator.clipboard.writeText(text); hooks.toast('Pack copied'); } catch { hooks.toast('Copy is blocked; select the text'); } }),
    lvH('a', { class: 'lv-btn', href: url, download: screen + '-rev-' + rev + '.md' }, 'Download .md')), pre);
  } catch (e) { box.replaceChildren(lvError(e)); }
 }
 function contractTools(row, data) {
  const rev = row.contract && row.contract.revision;
  const out = lvH('div');
  const tools = lvH('div', { class: 'lv-actions' });
  const job = jobControl('freeze', [['Freeze', { screen: row.id }]], { key: 'freeze:' + row.id });
  if (rev) {
   const diff = lvBtn('Diff', () => { if (contractUi.diff.get(row.id)) { contractUi.diff.delete(row.id); out.replaceChildren(); return; } contractUi.diff.set(row.id, true); contractUi.pack.delete(row.id); showDiff(row.id, rev, out); }, '', { disabled: rev < 2, title: rev < 2 ? 'Only one revision: nothing to compare' : 'Compare r' + (rev - 1) + ' and r' + rev });
   const pack = lvBtn('Pack', () => { if (contractUi.pack.get(row.id)) { contractUi.pack.delete(row.id); out.replaceChildren(); return; } contractUi.pack.set(row.id, true); contractUi.diff.delete(row.id); showPack(row.id, rev, out); }, '', { title: 'Show the work pack of r' + rev });
   tools.append(diff, pack);
   if (contractUi.diff.get(row.id)) showDiff(row.id, rev, out);
   else if (contractUi.pack.get(row.id)) showPack(row.id, rev, out);
  }
  job.querySelector('.lv-actions').append(...tools.childNodes);
  return lvH('div', null, job, out);
 }
 function drawContracts(c, data, view) {
  const rows = liveContractRows(data.index, data.contracts);
  const frozen = rows.filter(r => r.contract);
  c.append(sectionHead('Contracts', frozen.length + ' of ' + rows.length + ' frozen', view));
  if (data.errors.contracts) c.append(lvError(data.errors.contracts, () => { invalidate(['contracts']); view.run(); }));
  if (!frozen.length) c.append(lvEmpty('No screen is frozen. Freeze a screen to make its contract and work pack.'));
  for (const r of frozen) {
   c.append(lvH('div', { class: 'lv-item' }, lvH('div', { class: 'lv-item-head' }, lvH('button', { type: 'button', class: 'lv-link lv-clip', style: 'flex:1;font-weight:600', title: 'Open ' + r.title, onclick: () => open(r.id, stateOf(data, r.id)) }, r.title), lvH('span', { class: 'lv-badge' }, 'r' + r.contract.revision)),
    lvH('div', { class: 'lv-small lv-muted' }, liveShortDate(r.contract.date) || 'No date'), contractTools(r, data)));
  }
  const rest = rows.filter(r => !r.contract);
  if (rest.length) {
   const body = lvH('div');
   const fillRest = () => { for (const r of rest) body.append(lvH('div', { class: 'lv-item' }, lvH('div', { class: 'lv-item-head' }, lvH('span', { class: 'lv-clip', style: 'flex:1', title: r.id }, r.title)), jobControl('freeze', [['Freeze', { screen: r.id }]], { key: 'freeze:' + r.id, showLog: true }))); };
   c.append(lvDetails('Not frozen', String(rest.length), false, isOpen => { if (isOpen && !body.childNodes.length) fillRest(); }, body));
  }
 }

 // ---------- Share section ----------
 function drawShare(c, data, view) {
  c.append(sectionHead('Share', '', view));
  c.append(lvH('div', { class: 'lv-group' }, 'Single file'), lvH('p', { class: 'lv-small lv-muted', style: 'margin:4px 0' }, 'One HTML file that opens with no server. Light leaves out the videos.'),
   jobControl('export', [['Export full', {}, 'lv-btn-main'], ['Export light', { lite: true }]]));
  c.append(lvH('div', { class: 'lv-group' }, 'Golden set'), lvH('p', { class: 'lv-small lv-muted', style: 'margin:4px 0' }, 'Capture every state again. Lint, freeze and tracker read this set.'),
   jobControl('golden', [['Capture golden set', {}]]));
  c.append(lvH('div', { class: 'lv-group' }, 'Reports'), lvH('p', { class: 'lv-small lv-muted', style: 'margin:4px 0' }, 'Each job writes its report. Build makes the flow or tracker report now.'));
  for (const [name, label, job] of [['lint', 'Lint report', 'lint'], ['flow', 'Flow report', 'flow'], ['tracker', 'Tracker report', 'tracker'], ['golden', 'Golden report', 'golden']]) {
   const href = api.reportUrl(projectId, name);
   const link = lvH('a', { class: 'lv-link', href, target: '_blank', rel: 'noopener', style: 'flex:1' }, label);
   c.append(lvH('div', { class: 'lv-row', style: 'cursor:default' }, link, name === 'flow' || name === 'tracker' ? lvBtn('Build', () => startJob(job, {}, 'report:' + name), 'lv-btn-quiet', { title: 'Run the ' + job + ' job' }) : null));
  }
  c.append(lvH('div', { style: 'margin-top:6px' }, jobControl('flow', [], { key: 'report:flow' }), jobControl('tracker', [], { key: 'report:tracker' })));
  c.append(lvH('div', { class: 'lv-group' }, 'Live page'), lvH('div', { class: 'lv-actions' }, lvH('a', { class: 'lv-btn', href: api.playUrl(projectId), target: '_blank', rel: 'noopener' }, 'Open in a browser tab')));
 }

 // ---------- inspector of a live frame ----------
 const inspectorUi = { open: new Set(['tracker', 'comments']) };
 function block(id, label, count, ...body) {
  return lvDetails(label, count, inspectorUi.open.has(id), isOpen => { if (isOpen) inspectorUi.open.add(id); else inspectorUi.open.delete(id); }, ...body);
 }
 function inspector(container, screenId) {
  return mount(container, ['summary', 'flow', 'tracker', 'lint', 'decisions', 'feedback', 'provenance', 'overrides', 'contracts', 'ids', 'measure', 'bindings', 'concepts', 'presence', 'spec:' + screenId], (c, data, view) => {
   const s = data.index.byId.get(screenId);
   if (!s) { c.append(lvEmpty('Screen ' + screenId + ' is not in this project.')); return; }
   const here = livePresenceByScreen(data.presence, author()).get(s.id);
   c.append(lvH('div', { class: 'lv-item-head' }, lvH('h2', { class: 'lv-title', style: 'flex:1' }, s.title), people(here)), lvH('p', { class: 'lv-meta' }, data.index.groupTitle(s.group) + ' \u00b7 ' + s.pattern.join(', ') + ' \u00b7 ', lvH('span', { class: 'lv-mono' }, s.id)));
   if (s.note) c.append(lvH('p', { class: 'lv-small lv-muted lv-clamp', style: 'margin:-4px 0 8px', title: s.note }, s.note));
   const strip = lvH('div', { class: 'lv-strip', role: 'list', 'aria-label': 'States of ' + s.title });
   for (const st of s.states) {
    const img = lvH('img', { src: api.thumbUrl(projectId, st.id, 384), alt: '', loading: 'lazy', width: 112, height: 63 });
    img.addEventListener('error', () => img.replaceWith(lvH('span', { class: 'lv-noimg' }, 'No picture')), { once: true });
    strip.append(lvH('button', { type: 'button', class: 'lv-thumb', role: 'listitem', 'data-default': String(st.id === s.defaultState), title: st.title + ' (' + st.id + ')', 'aria-label': 'Open state ' + st.title, onclick: () => open(s.id, st.id) }, img, lvH('span', { class: 'lv-clip' }, st.title)));
   }
   c.append(lvH('div', { class: 'lv-small lv-muted' }, s.states.length + ' states'), s.states.length ? strip : lvEmpty('No state.'));
   const row = liveTrackerRows(data.index, data.tracker).find(r => r.id === s.id);
   c.append(block('tracker', 'Tracker', (row.evidence || 'E?') + ' \u00b7 ' + liveLabel(row.game), trackerEditor(row, data, view)));
   // Authored spec (9.5) and game bindings (9.4) of the screen.
   c.append(block('spec', 'Spec', screenParts.specSummary(data, s.id), screenParts.specBlock(data, view, s.id)));
   const cover = game.coverage(data).get(s.id);
   c.append(block('bindings', 'Game bindings', game.screenSummary(data, s.id) + (cover ? ' \u00b7 ' + cover.bound + '/' + cover.total : ''), cover ? lvH('p', { class: 'lv-small lv-muted', style: 'margin:0 0 6px' }, cover.bound + ' of ' + cover.total + ' mapped elements have a binding. Bind an element in its element panel.') : null, game.screenBindings(data, view, s.id)));
   // Lint of the screen.
   const lint = data.lint ? liveLintGroups(data.lint, data.index).groups.find(g => g.screen === s.id) : null;
   const lintBody = !data.lint ? lvEmpty(data.errors.lint ? 'Lint result could not load.' : 'No lint result yet.') : !lint ? lvEmpty('No finding on this screen.') : [ruleDecisions(lint, data, view), findingList(lint.findings, data, 'inspector:' + s.id, view)];
   c.append(block('lint', 'Lint', lint ? [lint.error ? lint.error + ' E' : '', lint.warning ? lint.warning + ' W' : '', lint.info ? lint.info + ' I' : ''].filter(Boolean).join(' ') : '0', lintBody));
   // Comments of the screen.
   const cm = liveCommentGroups(data.feedback, data.index, data.idScreens, { open: true, screen: s.id });
   const cmList = cm.groups.flatMap(g => g.comments);
   c.append(block('comments', 'Open comments', String(cmList.length), cmList.length ? cmList.map(x => commentItem(x, data)) : lvEmpty(data.errors.feedback ? 'Comments could not load.' : 'No open comment on this screen.')));
   // Concepts of artists or Figma (9.8).
   c.append(block('concepts', 'Concepts', String(screenParts.conceptCount(data, s.id)), screenParts.conceptsBlock(data, view, s.id)));
   // Provenance records used by the screen.
   const used = data.provRows.filter(r => r.screens && r.screens.includes(s.id));
   const measured = data.provRows.some(r => r.screens);
   c.append(block('prov', 'AI content', measured ? String(used.length) : '?', !measured ? [lvH('p', { class: 'lv-small lv-muted', style: 'margin:0 0 4px' }, 'Screen use is not measured yet.'), jobControl('tracker', [['Measure screen use', {}]], { key: 'tracker-inspector' })]
    : used.length ? used.map(r => lvH('div', { class: 'lv-item' }, lvH('div', { class: 'lv-item-head' }, lvH('span', { class: 'lv-clamp', style: 'flex:1' }, r.standsFor || r.match), provChip(r.provenance)), lvH('div', { class: 'lv-mono lv-muted lv-clip', title: r.match }, r.match))) : lvEmpty('No provenance record matches this screen.')));
   // Contract.
   const contract = liveContractRows(data.index, data.contracts).find(r => r.id === s.id);
   c.append(block('contract', 'Contract', contract.contract ? 'r' + contract.contract.revision : 'none', contract.contract ? lvH('div', { class: 'lv-small lv-muted' }, 'Revision ' + contract.contract.revision + ', frozen ' + liveShortDate(contract.contract.date)) : lvH('div', { class: 'lv-small lv-muted' }, 'Not frozen.'), contractTools(contract, data)));
   // Overrides.
   const ov = liveOverrideRows(data.overrides, data.index).rows.filter(r => r.screen === s.id);
   c.append(block('overrides', 'Overrides', String(ov.length), ov.length ? ov.map(r => overrideItem(r, data)) : lvEmpty(data.errors.overrides ? 'Overrides could not load.' : 'No override on this screen.')));
  });
 }

 // ---------- inspector of a selected element ----------
 function element(container, message) {
  const el = (message && message.element) || message || {};
  layersPart.select(el.id || el.path || null, Number.isInteger(el.index) ? el.index : null);
  return mount(container, ['summary', 'flow', 'feedback', 'provenance', 'overrides', 'ids', 'measure', 'tokens', 'bindings'], (c, data, view) => {
   const mapEntry = el.id ? liveFindId(data.maps, el.id) : null;
   const screen = (message && message.screen) || el.screen || (mapEntry && mapEntry.screen !== '_shared' ? mapEntry.screen : null) || (message && message.state && data.index.stateScreen.get(message.state)) || null;
   const state = (message && message.state) || null;
   const hasId = el.id && !/ :: /.test(el.id);
   c.append(lvH('h2', { class: 'lv-title lv-mono', style: 'font-size:13px' }, el.id || 'Element with no ID'),
    lvH('p', { class: 'lv-meta' }, [el.component || (mapEntry && mapEntry.component) || 'No component', screen ? (data.index.byId.get(screen) || { title: screen }).title : null, hasId ? null : 'auto ID', el.inserted ? 'inserted' : null].filter(Boolean).join(' \u00b7 ')));
   const r = Array.isArray(el.rect) ? el.rect : el.rect && typeof el.rect === 'object' ? [el.rect.x, el.rect.y, el.rect.width ?? el.rect.w, el.rect.height ?? el.rect.h] : null;
   const kv = lvH('dl', { class: 'lv-kv' });
   const add = (k, v, cls) => { if (v == null || v === '') return; kv.append(lvH('dt', { title: k }, k), lvH('dd', { class: cls || null }, v)); };
   if (r) { const [x, y, w, hh] = r.map(n => Math.round(n * 10) / 10); add('Rectangle', 'x ' + x + '  y ' + y + '  w ' + w + '  h ' + hh, 'lv-mono'); }
   if (el.text) add('Text', String(el.text).slice(0, 200));
   if (el.path || el.selector) add('Path', lvH('span', { class: 'lv-clip', style: 'display:block', title: el.path || el.selector }, el.path || el.selector), 'lv-mono');
   if (state) add('State', state, 'lv-mono');
   c.append(kv, authorField());
   // Style values with the token of each one (9.1): the name the message carries, else the registry match.
   const style = el.style && typeof el.style === 'object' ? Object.entries(el.style).filter(([, v]) => v != null && v !== '') : [];
   const carried = (el.tokens && typeof el.tokens === 'object') ? el.tokens : {};
   const styleKv = lvH('dl', { class: 'lv-kv lv-kv-style' });
   let off = 0;
   for (const [k, v0] of style) {
    const v = v0 && typeof v0 === 'object' ? v0.value : v0;
    const tok = liveTokenOf(data.tokens, k, v, carried[k] || (v0 && typeof v0 === 'object' ? v0.token : null));
    if (tok && tok.off) off++;
    const sw = lvColor(v) ? lvH('span', { class: 'lv-swatch' }) : null;
    if (sw) sw.style.background = String(v);
    styleKv.append(lvH('dt', { title: k }, k), lvH('dd', { class: 'lv-mono' }, lvH('span', { style: 'display:block', class: 'lv-clip', title: String(v) }, sw, String(v)),
     tok ? (tok.name ? lvH('span', { class: 'lv-tok-name', title: 'Token ' + tok.name }, tok.name) : lvH('span', { class: 'lv-badge', 'data-kind': 'warning', title: 'This value is not in the token registry' }, 'off token')) : null));
   }
   c.append(block('el-style', 'Style', style.length + (off ? ' \u00b7 ' + off + ' off token' : ''), style.length ? styleKv : lvEmpty('No style values in the message.'), data.errors.tokens && style.length ? lvH('p', { class: 'lv-small lv-muted', style: 'margin:4px 0 0' }, 'No token registry: token names are not shown.') : null));
   // Game binding of the element (9.4).
   c.append(block('el-binding', 'Game binding', game.elementSummary(data, el), game.elementBinding(data, view, el)));
   // Provenance with the edit control.
   const prov = liveElementProvenance(el, data.provRows);
   const provRow = { provenance: prov.value, note: prov.rule ? prov.rule.note : '', target: prov.target, match: prov.rule ? prov.rule.match : (prov.target && prov.target.selector) || '' };
   c.append(block('el-prov', 'AI content', liveLabel(prov.value), lvH('div', { class: 'lv-item-head', style: 'margin:0 0 4px' }, provChip(prov.value), lvH('span', { class: 'lv-mono lv-muted lv-clip', title: provRow.match }, prov.rule ? (prov.rule.kind === 'asset' ? 'asset ' : 'rule ') + prov.rule.match : 'No rule names this element')),
    prov.note ? lvH('p', { class: 'lv-small lv-muted', style: 'margin:0 0 6px' }, prov.note) : null, provenanceEditor(provRow, data, view, { title: el.id, withAuthor: false })));
   // Comments of the element, and the add box.
   const comments = el.id ? liveCommentGroups(data.feedback, data.index, data.idScreens, { open: false, element: el.id }).groups.flatMap(g => g.comments) : [];
   const out = lvMsg();
   const text = lvH('textarea', { rows: 3, maxlength: 2000, placeholder: 'Comment on this element', 'aria-label': 'New comment on ' + (el.id || 'this element') });
   view.dirty.add(() => !!text.value.trim());
   const addBtn = lvBtn('Add comment', async () => {
    const who = needAuthor(out);
    if (!who) return;
    if (!text.value.trim()) { lvSay(out, 'Write the comment first.', 'error'); return; }
    if (!el.id) { lvSay(out, 'This element has no ID to attach a comment.', 'error'); return; }
    addBtn.disabled = true; lvSay(out, 'Saving');
    const comment = { elementId: el.id, idSource: hasId ? 'map' : 'auto', stateKey: (message && (message.key || message.stateKey)) || el.stateKey || '', screen: screen || undefined, state: state || undefined, selector: el.path || el.selector || undefined, rect: r || undefined, text: text.value.trim() };
    try { await api.feedback(projectId, { action: 'add', comment, author: who }); text.value = ''; hooks.toast('Comment added'); changed('feedback'); }
    catch (e) { lvSay(out, e.message, 'error'); addBtn.disabled = false; }
   }, 'lv-btn-main');
   c.append(block('el-comments', 'Comments', String(comments.filter(liveCommentOpen).length) + ' open', comments.map(x => commentItem(x, data, { showElement: false })), comments.length ? null : lvEmpty('No comment on this element.'), text, lvH('div', { class: 'lv-actions' }, addBtn), out));
   // Override records of the element, with their status actions (9.3).
   const ov = liveOverrideRows(data.overrides, data.index).rows.filter(o => (el.id && o.target && o.target.id === el.id) || (el.path && o.target && o.target.path === el.path) || (el.inserted && o.id === el.inserted));
   c.append(block('el-override', 'Override', ov.length ? ov.map(o => liveLabel(o.status || 'pending')).join(', ') : '0', ov.length ? ov.map(o => overrideItem(o, data)) : lvEmpty('No override. Use Edit in the Live view to change this element.')));
  }, ['summary']);
 }
 for (const id of ['el-comments', 'el-prov', 'el-override', 'el-binding']) inspectorUi.open.add(id);

 // ---------- parts of the gap-closing wave (section 9) ----------
 const ctx = { api, projectId, hooks, absent, save, author, needAuthor, changed, invalidate, refreshViews, jobControl, startJob, open, stateOf, sectionHead, chips, block, confirmBtn: lvConfirmBtn,
  errorBox: (e, kinds, view) => lvError(e, () => { invalidate(kinds); view.run(); }) };
 const game = liveGameParts(ctx);
 const screenParts = liveScreenParts(ctx);
 const assets = liveAssetParts(ctx);
 const deliver = liveDeliverParts(ctx);
 const layersPart = liveLayersPart(ctx);

 // ---------- pulse (9.10) ----------
 // The host feeds pulse(message) from GET pulse. When it does not, the module asks the route itself
 // every 3 s while a view is on screen; a server with no pulse route stops the polling.
 let fedAt = 0, pulseOff = false, pulseBusy = false;
 function takePulse(msg) {
  if (!msg || typeof msg !== 'object') return;
  const kinds = livePulseChanges(lastPulse, msg).map(k => (k === 'comments' ? 'feedback' : k === 'status' ? 'tracker' : k));
  const before = JSON.stringify(liveList(lastPulse && lastPulse.presence));
  lastPulse = msg;
  if (msg.job && msg.job.jobId && (!msg.job.status || msg.job.status === 'running')) adoptJobs({ running: msg.job, last: {} });
  if (kinds.includes('all')) refresh('all');
  else if (kinds.length) { const ks = [...new Set([...kinds.filter(k => loaderOf(k) || k === 'spec'), 'summary'])]; invalidate(ks); refreshViews(ks); }
  if (JSON.stringify(liveList(msg.presence)) !== before) { invalidate(['presence']); refreshViews(['presence']); }
 }
 function pulse(msg) { fedAt = Date.now(); takePulse(msg); }
 async function pulseTick() {
  if (pulseOff || pulseBusy || Date.now() - fedAt < 10000 || (typeof document !== 'undefined' && document.hidden)) return;
  if (![...views].some(v => v.container.isConnected)) return;
  pulseBusy = true;
  try { takePulse(await api.pulse(projectId)); } catch (e) { if (absent(e)) pulseOff = true; } finally { pulseBusy = false; }
 }
 const pulseTimer = setInterval(pulseTick, 3000);
 // The first view asks at once, so the presence initials do not wait for the first tick.
 kickPulse = () => { if (!lastPulse && !pulseOff) setTimeout(pulseTick, 50); };

 // Rail sections, most used first. short: a label of 8 characters or less for a narrow rail;
 // group: review (daily work), design (registries), deliver (exchange with the outside).
 const sections = [
  { id: 'tracker', title: 'Tracker', short: 'Tracker', group: 'review', render: c => mount(c, ['summary', 'flow', 'tracker', 'provenance', 'measure', 'bindings', 'ids', 'presence'], drawTracker) },
  { id: 'comments', title: 'Comments', short: 'Notes', group: 'review', render: c => mount(c, ['summary', 'flow', 'feedback', 'ids'], drawComments) },
  { id: 'overrides', title: 'Overrides', short: 'Edits', group: 'review', render: c => mount(c, ['summary', 'flow', 'overrides'], drawOverrides) },
  { id: 'lint', title: 'Lint', short: 'Lint', group: 'review', render: c => mount(c, ['summary', 'flow', 'lint', 'decisions'], drawLint) },
  { id: 'ai', title: 'AI content', short: 'AI', group: 'review', render: c => mount(c, ['summary', 'flow', 'provenance', 'measure', 'lint'], drawProvenance) },
  { id: 'tokens', title: 'Tokens', short: 'Tokens', group: 'design', render: c => mount(c, ['summary', 'tokens'], assets.drawTokens) },
  { id: 'components', title: 'Components', short: 'Parts', group: 'design', render: c => mount(c, ['summary', 'flow', 'components'], assets.drawComponents) },
  { id: 'contracts', title: 'Contracts', short: 'Specs', group: 'design', render: c => mount(c, ['summary', 'flow', 'contracts'], drawContracts) },
  { id: 'sync', title: 'Sync', short: 'Sync', group: 'deliver', render: c => mount(c, ['summary', 'flow', 'sync'], deliver.drawSync) },
  { id: 'intake', title: 'Intake', short: 'Intake', group: 'deliver', render: c => mount(c, ['summary', 'intake'], deliver.drawIntake) },
  { id: 'share', title: 'Share', short: 'Share', group: 'deliver', render: c => mount(c, ['summary'], drawShare) },
 ];
 return {
  css: LIVE_CSS, sections, inspector, element, refresh, pulse,
  // Layers rail of a live screen (9.12): treeMessage is { tux: "tree", nodes }. Returns { select(id) }.
  layers: (container, treeMessage) => layersPart.layers(container, treeMessage),
  // Elements palette of a live project (9.12): a click calls on.insertComponent(id); a drag carries the id.
  palette: container => mount(container, ['summary', 'flow', 'components'], assets.drawPalette),
  // The host stops the module, for example when it opens another project.
  dispose: () => { clearInterval(pulseTimer); views.clear(); },
 };
}
