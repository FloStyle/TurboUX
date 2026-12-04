// Game bindings of a live project (spec 9.4): the screen and element bindings, resolved against the
// read-only Unreal index of the server. The panel only names game assets; it never writes the game tree.
import { LIVE_VERDICTS, liveBindingBody, liveHasResolution, liveBindingScreen, liveBindingElement, liveBindingStatus, liveResolveName, liveIndexResults, liveRevision, liveShortDate, liveMissingNames, liveBindingCoverage } from './live-model.js';
import { lvH, lvAppend, lvBtn, lvField, lvEmpty, lvMsg, lvSay } from './live-ui.js';

export function liveGameParts(ctx) {
 const { api, projectId } = ctx;
 const lookups = new Map(); // query -> Promise of results, so a redraw does not search again
 const state = { noIndex: false };
 function search(q) {
  const k = String(q).trim().toLowerCase();
  if (!lookups.has(k)) {
   // { index: false } is the answer of a project with no Unreal index yet.
   const p = api.unrealIndex(projectId, String(q).trim()).then(doc => { state.noIndex = !!(doc && doc.index === false); return liveIndexResults(doc); });
   lookups.set(k, p);
   p.catch(e => { lookups.delete(k); if (ctx.absent(e)) state.noIndex = true; });
  }
  return lookups.get(k);
 }
 const forget = () => lookups.clear();

 const statusBadge = (status, title) => lvH('span', { class: 'lv-badge', 'data-kind': status === 'found' ? 'ok' : status === 'ambiguous' ? 'warning' : status === 'missing' ? 'error' : 'info', title: title || status }, status);
 // Resolution of one name: the server answer first, else a search of the index from here.
 function statusLine(doc, scope, key, field, name, onPick) {
  const box = lvH('div', { class: 'lv-bind-status', 'aria-live': 'polite' });
  if (!name) return box;
  function draw(r) {
   box.replaceChildren();
   if (r.status === 'found') lvAppend(box, [statusBadge('found'), lvH('span', { class: 'lv-mono lv-muted lv-clip', title: r.path }, r.path || 'in the index'), r.modified ? lvH('span', { class: 'lv-small lv-muted', style: 'flex:none' }, liveShortDate(r.modified).slice(0, 10)) : null]);
   else if (r.status === 'ambiguous') {
    box.append(statusBadge('ambiguous', 'Several game files have this name'), lvH('span', { class: 'lv-small lv-muted' }, 'Pick one:'));
    const list = lvH('div', { class: 'lv-cands' }, r.candidates.slice(0, 8).map(c => lvBtn(lvH('span', { class: 'lv-mono lv-clip' }, c.path || c.name), () => onPick(c.path || c.name), 'lv-btn-quiet lv-cand', { title: 'Use ' + (c.path || c.name) })));
    box.append(list);
   } else if (r.status === 'missing') box.append(statusBadge('missing', 'No game file or class has this name'), lvH('span', { class: 'lv-small lv-muted lv-clip' }, 'Not in the game index'));
   else if (r.status === 'inner') box.append(statusBadge('inner', 'A widget inside its Widget Blueprint: not a file, so the index cannot check it'), lvH('span', { class: 'lv-small lv-muted lv-clip' }, 'Widget inside the Blueprint'));
   else box.append(statusBadge('?', 'Not checked'), lvH('span', { class: 'lv-small lv-muted lv-clip' }, state.noIndex || r.status === 'no-index' ? 'No Unreal index: run the index job' : 'Could not check the name'));
  }
  // The server result holds for the saved name only; a name being typed is checked from here.
  const entry = doc && doc[scope] && doc[scope][key];
  const saved = typeof entry === 'string' ? (field === 'widget' ? entry : '') : entry && entry[field];
  const server = name === saved ? liveBindingStatus(doc, scope, key, field) : null;
  if (server) draw(server);
  else if (name === saved && liveHasResolution(doc)) draw({ status: 'inner' });
  else { box.append(lvH('span', { class: 'lv-small lv-muted' }, 'Checking the game index')); search(name).then(res => draw(state.noIndex ? { status: 'no-index' } : liveResolveName(name, res)), () => draw({ status: 'unknown' })); }
  return box;
 }

 // A name input with search against the index: results show under it, a click takes one.
 function nameField(label, value, onChange, { doc, scope, key, field, placeholder }) {
  const wrap = lvH('div', { class: 'lv-field lv-name' });
  const input = lvH('input', { class: 'lv-input lv-mono', value, placeholder: placeholder || 'Name in the game', spellcheck: 'false', autocomplete: 'off', 'aria-label': label });
  const hits = lvH('div', { class: 'lv-hits', role: 'listbox', 'aria-label': 'Game names for ' + label, hidden: true });
  let status = statusLine(doc, scope, key, field, value, pick);
  let timer = null, asked = '';
  function pick(v) { input.value = v; hits.hidden = true; onChange(v); redrawStatus(); input.focus(); }
  function redrawStatus() { const s = statusLine(doc, scope, key, field, input.value.trim(), pick); status.replaceWith(s); status = s; }
  input.addEventListener('input', () => {
   onChange(input.value.trim());
   clearTimeout(timer);
   const q = input.value.trim();
   if (q.length < 2) { hits.hidden = true; return; }
   timer = setTimeout(async () => {
    asked = q;
    let res;
    try { res = await search(q); } catch (e) { if (asked !== q) return; hits.replaceChildren(lvH('div', { class: 'lv-small lv-muted', style: 'padding:3px 4px' }, ctx.absent(e) ? 'No game index route on this server.' : 'Search failed: ' + e.message)); hits.hidden = false; return; }
    if (asked !== q || input.value.trim() !== q) return;
    hits.replaceChildren();
    if (!res.length) hits.append(lvH('div', { class: 'lv-small lv-muted', style: 'padding:3px 4px' }, state.noIndex ? 'No Unreal index yet: run the index job in Tracker, Missing game names.' : 'No game name matches.'));
    for (const r of res.slice(0, 12)) hits.append(lvH('button', { type: 'button', class: 'lv-hit', role: 'option', title: r.path, onclick: () => pick(r.name) }, lvH('span', { class: 'lv-mono lv-clip' }, r.name), lvH('span', { class: 'lv-badge', style: 'margin-left:auto' }, r.kind), lvH('span', { class: 'lv-mono lv-muted lv-clip lv-hit-path' }, r.path + (r.line ? ':' + r.line : ''))));
    hits.hidden = false;
   }, 250);
  });
  input.addEventListener('change', redrawStatus);
  input.addEventListener('keydown', e => { if (e.key === 'Escape' && !hits.hidden) { e.preventDefault(); e.stopPropagation(); hits.hidden = true; } else if (e.key === 'ArrowDown' && !hits.hidden) { const b = hits.querySelector('button'); if (b) { e.preventDefault(); b.focus(); } } });
  hits.addEventListener('keydown', e => {
   const list = [...hits.querySelectorAll('button')], i = list.indexOf(document.activeElement);
   if (e.key === 'ArrowDown' && i < list.length - 1) { e.preventDefault(); list[i + 1].focus(); }
   else if (e.key === 'ArrowUp') { e.preventDefault(); (i > 0 ? list[i - 1] : input).focus(); }
   else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hits.hidden = true; input.focus(); }
  });
  wrap.append(label, input, hits, status);
  return wrap;
 }

 function writeBinding(out, data, scope, key, binding, okText, saved) {
  return ctx.save(out, 'bindings file', ['bindings'], () => api.write(projectId, 'bindings', { expectedRevision: liveRevision(data.bindings), ...liveBindingBody(scope, key, binding), author: ctx.author() || undefined }), okText, saved);
 }
 function unavailable(data) {
  const e = data.errors.bindings;
  return e ? lvH('p', { class: 'lv-small lv-muted', style: 'margin:0 0 6px' }, ctx.absent(e) ? 'This server gives no bindings yet.' : 'Bindings could not load: ' + e.message) : null;
 }

 // Inspector block of a screen: widget, class, definition, note.
 function screenBindings(data, view, screenId) {
  const doc = data.bindings;
  const before = liveBindingScreen(doc, screenId);
  const draft = { ...before };
  const box = lvH('div');
  const out = lvMsg();
  let dirty = false;
  view.dirty.add(() => dirty && box.isConnected);
  const mark = () => { dirty = ['widget', 'class', 'definition', 'note'].some(k => draft[k] !== before[k]); saveBtn.disabled = !dirty; };
  const opts = field => ({ doc, scope: 'screens', key: screenId, field });
  const note = lvH('textarea', { rows: 2, value: draft.note, placeholder: 'Why this binding, what differs', 'aria-label': 'Binding note', oninput: () => { draft.note = note.value; mark(); } });
  const saveBtn = lvBtn('Save', async () => {
   saveBtn.disabled = true;
   const binding = { widget: draft.widget, class: draft.class, definition: draft.definition, note: draft.note.trim() };
   if (await writeBinding(out, data, 'screens', screenId, binding, 'Screen binding saved', () => { dirty = false; })) dirty = false; else saveBtn.disabled = false;
  }, 'lv-btn-main', { disabled: true });
  const clear = before.bound ? ctx.confirmBtn('Remove', 'Confirm remove', async () => { if (await writeBinding(out, data, 'screens', screenId, null, 'Screen binding removed', () => { dirty = false; })) dirty = false; }, 'lv-btn-quiet') : null;
  lvAppend(box, [unavailable(data),
   nameField('Widget Blueprint', draft.widget, v => { draft.widget = v; mark(); }, { ...opts('widget'), placeholder: 'WBP_ name or asset path' }),
   nameField('C++ class', draft.class, v => { draft.class = v; mark(); }, { ...opts('class'), placeholder: 'UCLASS name' }),
   nameField('Definition (data asset)', draft.definition, v => { draft.definition = v; mark(); }, { ...opts('definition'), placeholder: 'DA_ or DT_ name' }),
   lvField('Note', note), lvH('div', { class: 'lv-actions' }, saveBtn, clear), out]);
  return box;
 }
 const screenSummary = (data, screenId) => { const b = liveBindingScreen(data.bindings, screenId); return b.bound ? (b.widget || b.class || b.definition).split('/').pop() : 'none'; };

 // Element block: widget, class, asset, verdict, note.
 function elementBinding(data, view, el) {
  const id = el.id && !/ :: /.test(el.id) ? el.id : null;
  if (!id) return lvEmpty('This element has no mapped ID, so no binding can name it.');
  const doc = data.bindings;
  const before = liveBindingElement(doc, id);
  const draft = { ...before };
  const box = lvH('div');
  const out = lvMsg();
  let dirty = false;
  view.dirty.add(() => dirty && box.isConnected);
  const mark = () => { dirty = ['widget', 'class', 'asset', 'verdict', 'note'].some(k => (draft[k] || '') !== (before[k] || '')); saveBtn.disabled = !dirty; };
  const opts = field => ({ doc, scope: 'elements', key: id, field });
  const verdicts = lvH('div', { class: 'lv-chips', role: 'group', 'aria-label': 'Verdict' });
  const drawVerdicts = () => verdicts.replaceChildren(...LIVE_VERDICTS.map(v => lvH('button', { type: 'button', class: 'lv-chip', 'aria-pressed': String(draft.verdict === v), title: { REUSE: 'The game widget exists and fits', EXTEND: 'The game widget exists and needs a change', NEW: 'The game has no widget for this' }[v], onclick: () => { draft.verdict = draft.verdict === v ? null : v; drawVerdicts(); mark(); } }, v)));
  drawVerdicts();
  const note = lvH('textarea', { rows: 2, value: draft.note, placeholder: 'What to reuse, extend or make', 'aria-label': 'Binding note of the element', oninput: () => { draft.note = note.value; mark(); } });
  const saveBtn = lvBtn('Save', async () => {
   saveBtn.disabled = true;
   const binding = { widget: draft.widget, class: draft.class, asset: draft.asset, verdict: draft.verdict, note: draft.note.trim() };
   if (await writeBinding(out, data, 'elements', id, binding, 'Element binding saved', () => { dirty = false; })) dirty = false; else saveBtn.disabled = false;
  }, 'lv-btn-main', { disabled: true });
  const clear = before.bound ? ctx.confirmBtn('Remove', 'Confirm remove', async () => { if (await writeBinding(out, data, 'elements', id, null, 'Element binding removed', () => { dirty = false; })) dirty = false; }, 'lv-btn-quiet') : null;
  lvAppend(box, [unavailable(data),
   nameField('Widget', draft.widget, v => { draft.widget = v; mark(); }, { ...opts('widget'), placeholder: 'Widget name in the Blueprint' }),
   nameField('Class', draft.class, v => { draft.class = v; mark(); }, { ...opts('class'), placeholder: 'UCLASS name' }),
   nameField('Asset', draft.asset, v => { draft.asset = v; mark(); }, { ...opts('asset'), placeholder: 'T_, M_, MI_ name' }),
   lvH('div', { class: 'lv-field' }, 'Verdict', verdicts), lvField('Note', note), lvH('div', { class: 'lv-actions' }, saveBtn, clear), out]);
  return box;
 }
 const elementSummary = (data, el) => { const b = el.id ? liveBindingElement(data.bindings, el.id) : null; return b && b.bound ? b.verdict || 'bound' : 'none'; };

 // Tracker: coverage per screen and the names that the game index does not have.
 const coverage = data => liveBindingCoverage(data.maps, data.bindings);
 function missingBlock(data) {
  const list = liveMissingNames(data.bindings);
  const box = lvH('div', { class: 'lv-panel', style: 'border-radius:var(--radius,.375rem)' });
  if (data.errors.bindings) { box.append(lvEmpty(ctx.absent(data.errors.bindings) ? 'This server gives no bindings yet.' : 'Bindings could not load.')); return box; }
  const resolved = data.bindings && (data.bindings.resolution || data.bindings.resolved || Object.values(data.bindings.elements || {}).some(e => e && (e.resolved || e.resolution)));
  const noIndex = data.bindings && data.bindings.index && data.bindings.index.present === false;
  box.append(lvH('div', { class: 'lv-small lv-muted', style: 'margin:0 0 4px' }, noIndex ? 'No Unreal index yet: every name is unchecked. Run the index job (it needs project.json game.root).' : resolved ? 'Game names that the Unreal index does not have, or has more than once.' : 'The server gives no resolution yet. Run the index job, then reload.'));
  if (resolved && !noIndex && !list.length) box.append(lvEmpty('Every bound name is in the game index.'));
  // Ambiguous names first: one pick fixes them. A row opens its screen when the name has one.
  const groups = [['Bindings', list.filter(m => m.scope !== 'native')], ['Native names of the tracker', list.filter(m => m.scope === 'native')]];
  for (const [title, items] of groups) {
   if (!items.length) continue;
   items.sort((a, b) => (a.status === b.status ? 0 : a.status === 'ambiguous' ? -1 : 1));
   box.append(lvH('div', { class: 'lv-subgroup' }, title + ' (' + items.length + ')'));
   for (const m of items.slice(0, 80)) {
    const screen = m.scope === 'screens' ? m.key : m.scope === 'elements' ? (data.idScreens.get(m.key.replace(/\[\d+\]/g, '[*]')) || null) : m.key && data.index.byId.has(m.key) ? m.key : null;
    const where = m.scope === 'native' ? (screen ? (data.index.byId.get(screen) || { title: screen }).title : 'native name') : m.field + ' of ' + m.key;
    const body = [lvH('span', { class: 'lv-sev', 'data-sev': m.status === 'ambiguous' ? 'warning' : 'error', title: m.status }), lvH('span', { style: 'flex:1;min-width:0' }, lvH('span', { class: 'lv-mono lv-clip', style: 'display:block', title: m.name }, m.name), lvH('span', { class: 'lv-small lv-muted lv-clip', style: 'display:block', title: where }, m.status + ' \u00b7 ' + where))];
    box.append(screen ? lvH('button', { type: 'button', class: 'lv-row', style: 'align-items:stretch', title: 'Open ' + where, onclick: () => { ctx.open(screen, ctx.stateOf(data, screen)); if (m.scope === 'elements') ctx.hooks.selectElement(m.key); } }, body) : lvH('div', { class: 'lv-row', style: 'align-items:stretch;cursor:default' }, body));
   }
   if (items.length > 80) box.append(lvH('div', { class: 'lv-small lv-muted' }, (items.length - 80) + ' more.'));
  }
  box.append(ctx.jobControl('unreal-index', [['Index the game again', {}]], { key: 'unreal-index:tracker' }));
  return box;
 }
 return { screenBindings, screenSummary, elementBinding, elementSummary, coverage, missingBlock, missingCount: data => liveMissingNames(data.bindings).length, forget };
}
