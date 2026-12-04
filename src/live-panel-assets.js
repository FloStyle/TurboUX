// Design assets of a live project: the token registry (spec 9.1), the component registry (spec 9.2)
// and the Elements palette of a live project (spec 9.12). A component template is shown as escaped
// text only: it is page HTML from the project and never enters the application page as markup.
import { liveTokenGroups, liveTokenRenameError, liveComponentRows, liveRevision, liveLabel, liveList } from './live-model.js';
import { lvH, lvAppend, lvBtn, lvEmpty, lvMsg, lvSay, lvDetails, lvLoading } from './live-ui.js';

const GROUP_TITLES = { color: 'Colors', fontSize: 'Font sizes', radius: 'Radii', fontFamily: 'Font families' };
export const LIVE_COMPONENT_MIME = 'application/x-turboux-component';

export function liveAssetParts(ctx) {
 const { api, projectId } = ctx;

 // A sample of a token value. Values go through style properties, never through a style attribute text.
 function sample(t) {
  const s = lvH('span', { class: 'lv-tok-sample', 'aria-hidden': 'true' });
  if (t.group === 'color') { s.classList.add('lv-tok-color'); s.style.background = t.value; }
  else if (t.group === 'radius') { s.classList.add('lv-tok-radius'); s.style.borderRadius = t.value; }
  else if (t.group === 'fontSize') { s.textContent = 'Aa'; const px = parseFloat(t.value); s.style.fontSize = Math.max(8, Math.min(18, px > 40 ? 18 : px || 12)) + 'px'; }
  else if (t.group === 'fontFamily') { s.textContent = 'Aa'; s.style.fontFamily = t.value; }
  return s;
 }

 // ---------- Tokens ----------
 const tokenUi = { query: '', open: null, groups: new Set(['color']) };
 function renameBox(t, data, view) {
  const out = lvMsg();
  const input = lvH('input', { class: 'lv-input lv-mono', value: t.name, spellcheck: 'false', 'aria-label': 'New name of token ' + t.name });
  let dirty = false;
  view.dirty.add(() => dirty && input.isConnected);
  const go = async () => {
   const to = input.value.trim();
   const err = liveTokenRenameError(data.tokens, t.name, to);
   if (err) { lvSay(out, err, 'error'); return; }
   btn.disabled = true;
   const ok = await ctx.save(out, 'token registry', ['tokens'], () => api.write(projectId, 'tokens', { expectedRevision: liveRevision(data.tokens), from: t.name, to, author: ctx.author() || undefined }), 'Token renamed: ' + to, () => { dirty = false; });
   if (ok) { dirty = false; tokenUi.open = to; } else btn.disabled = false;
  };
  input.addEventListener('input', () => { dirty = input.value.trim() !== t.name; lvSay(out, ''); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dirty = false; tokenUi.open = null; view.run(); } });
  const btn = lvBtn('Rename', go, 'lv-btn-main');
  return lvH('div', null, lvH('div', { class: 'lv-issue-head' }, input, btn), out);
 }
 function tokenRow(t, data, view, list) {
  const expanded = tokenUi.open === t.name;
  const wrap = lvH('div', { 'data-token': t.name });
  wrap.append(lvH('button', { type: 'button', class: 'lv-row lv-tok', 'aria-expanded': String(expanded), title: t.name + ' = ' + t.value, onclick: () => { tokenUi.open = expanded ? null : t.name; tokenUi.focus = !expanded; view.run(); } },
   sample(t), lvH('span', { class: 'lv-mono lv-clip', style: 'flex:1' }, t.name), lvH('span', { class: 'lv-mono lv-muted lv-clip lv-tok-value' }, t.value), lvH('span', { class: 'lv-num', title: t.uses + ' uses' }, String(t.uses))));
  if (expanded) {
   const panel = lvH('div', { class: 'lv-panel' }, renameBox(t, data, view),
    lvH('div', { class: 'lv-small lv-muted', style: 'margin:6px 0 2px' }, t.uses + ' uses in ' + t.files.length + ' files' + (t.states ? ', ' + t.states + ' states' : '')),
    t.files.slice(0, 12).map(f => lvH('div', { class: 'lv-mono lv-muted lv-clip', title: f }, f)), t.files.length > 12 ? lvH('div', { class: 'lv-small lv-muted' }, (t.files.length - 12) + ' more files') : null);
   wrap.append(panel);
  }
  return wrap;
 }
 function drawTokens(c, data, view) {
  const doc = data.tokens;
  const groups = liveTokenGroups(doc);
  const count = groups.reduce((a, g) => a + g.tokens.length, 0);
  c.append(ctx.sectionHead('Tokens', doc ? count + ' tokens \u00b7 r' + liveRevision(doc) : '', view));
  c.append(lvH('p', { class: 'lv-small lv-muted', style: 'margin:0 0 4px' }, 'Derived from the project sources. A rename keeps the value; the sources do not change.'),
   ctx.jobControl('tokens', [['Extract tokens', {}, doc ? '' : 'lv-btn-main']]));
  const err = data.errors.tokens;
  if (err && !(err.status === 404)) { c.append(ctx.errorBox(err, ['tokens'], view)); return; }
  if (!doc || !groups.length) { c.append(lvEmpty((err && ctx.absent(err)) || (doc && doc.exists === false) ? 'No token registry yet. Extract tokens makes it.' : 'The registry has no token.')); return; }
  const search = lvH('input', { class: 'lv-input lv-search', type: 'search', placeholder: 'Find a token name or value', value: tokenUi.query, 'aria-label': 'Find a token' });
  const list = lvH('div');
  search.addEventListener('input', () => { tokenUi.query = search.value; drawList(); });
  c.append(search);
  const near = liveList(doc.near);
  if (near.length) {
   const body = lvH('div');
   const byName = new Map(groups.flatMap(g => g.tokens.map(t => [t.name, t])));
   for (const p of near.slice(0, 60)) {
    const a = byName.get(p.a) || { name: p.a, value: '', group: p.group }, b = byName.get(p.b) || { name: p.b, value: '', group: p.group };
    const jump = t => lvH('button', { type: 'button', class: 'lv-link lv-mono lv-clip', title: 'Show ' + t.name + ' = ' + t.value, onclick: () => { tokenUi.open = t.name; tokenUi.groups.add(t.group); tokenUi.query = ''; view.run(); } }, t.name);
    body.append(lvH('div', { class: 'lv-near' }, sample(a), jump(a), lvH('span', { class: 'lv-muted' }, '~'), sample(b), jump(b), lvH('span', { class: 'lv-num', title: 'Distance' }, String(Math.round((p.distance ?? 0) * 100) / 100))));
   }
   c.append(lvDetails('Merge candidates', String(near.length), tokenUi.groups.has('#near'), o => { if (o) tokenUi.groups.add('#near'); else tokenUi.groups.delete('#near'); }, lvH('p', { class: 'lv-small lv-muted', style: 'margin:0 0 4px' }, 'Pairs of almost equal values. Merging is a source change: make it in the modules.'), body));
  }
  c.append(list);
  function drawList() {
   list.replaceChildren();
   const q = tokenUi.query.trim().toLowerCase();
   let any = false;
   for (const g of groups) {
    const shown = q ? g.tokens.filter(t => (t.name + ' ' + t.value).toLowerCase().includes(q)) : g.tokens;
    if (!shown.length) continue;
    any = true;
    const body = lvH('div', { class: g.group === 'color' ? 'lv-tok-list' : '' });
    const fill = () => { body.replaceChildren(); for (const t of shown) body.append(tokenRow(t, data, view, list)); };
    const isOpen = !!q || tokenUi.groups.has(g.group);
    list.append(lvDetails(GROUP_TITLES[g.group] || liveLabel(g.group), shown.length + ' \u00b7 ' + g.uses + ' uses', isOpen, o => { if (o) { tokenUi.groups.add(g.group); if (!body.childNodes.length) fill(); } else tokenUi.groups.delete(g.group); }, body));
    if (isOpen) fill();
   }
   if (!any) list.append(lvEmpty('No token matches.'));
  }
  drawList();
  if (tokenUi.open && tokenUi.focus) { tokenUi.focus = false; const row = c.querySelector('[data-token="' + CSS.escape(tokenUi.open) + '"] input'); if (row) row.focus(); }
 }

 // ---------- Components ----------
 const compUi = { filter: 'mapped', open: null, query: '' };
 async function templateText(id) {
  const r = await fetch(api.staticUrl(projectId, 'template', id + '.html'));
  if (!r.ok) throw new Error(r.status === 404 ? 'No template for this component.' : 'HTTP ' + r.status);
  return r.text();
 }
 function templateBox(row) {
  const box = lvH('div');
  if (!row.template) { box.append(lvH('div', { class: 'lv-small lv-muted' }, 'No template was captured.')); return box; }
  const btn = lvBtn('Show template', async () => {
   box.replaceChildren(lvLoading('Loading template'));
   try { const text = await templateText(row.id); box.replaceChildren(lvH('pre', { class: 'lv-log', tabindex: 0, 'aria-label': 'Template of ' + row.title }, text.slice(0, 20000))); }
   catch (e) { box.replaceChildren(lvH('div', { class: 'lv-small lv-muted' }, e.message)); }
  }, 'lv-btn-quiet');
  box.append(btn);
  return box;
 }
 const insertBtn = row => (ctx.hooks.insertComponent ? lvBtn('Insert', () => { try { ctx.hooks.insertComponent(row.id); } catch (e) { ctx.hooks.toast('Insert failed: ' + e.message); } }, '', { title: 'Insert ' + row.title + ' in the Live view (Edit mode)', 'aria-label': 'Insert ' + row.title }) : null);
 function drawComponents(c, data, view) {
  const doc = data.components;
  const res = liveComponentRows(doc, data.index);
  c.append(ctx.sectionHead('Components', doc ? res.rows.length + ' \u00b7 r' + liveRevision(doc) : '', view));
  c.append(ctx.jobControl('components', [['Extract components', {}, doc ? '' : 'lv-btn-main']]));
  const err = data.errors.components;
  if (err && err.status !== 404) { c.append(ctx.errorBox(err, ['components'], view)); return; }
  if (!res.rows.length) { c.append(lvEmpty(err || (doc && doc.exists === false) ? 'No component registry yet. Extract components makes it.' : 'The registry has no component.')); return; }
  c.append(ctx.chips([['mapped', 'Mapped ' + res.mapped], ['candidate', 'Candidates ' + res.candidate], ['all', 'All ' + res.rows.length]], compUi.filter, f => { compUi.filter = f; view.run(); }, 'Filter components'));
  if (compUi.filter === 'candidate') c.append(lvH('p', { class: 'lv-small lv-muted', style: 'margin:0 0 4px' }, 'Repeated elements with no component name. Each one can be a one-off.'));
  const search = lvH('input', { class: 'lv-input lv-search', type: 'search', placeholder: 'Find a component', value: compUi.query, 'aria-label': 'Find a component' });
  const list = lvH('div', { role: 'list' });
  search.addEventListener('input', () => { compUi.query = search.value; drawList(); });
  c.append(search, list);
  function drawList() {
   list.replaceChildren();
   const q = compUi.query.trim().toLowerCase();
   const shown = res.rows.filter(r => (compUi.filter === 'all' || r.status === compUi.filter) && (!q || (r.id + ' ' + r.title + ' ' + r.pattern).toLowerCase().includes(q)));
   if (!shown.length) { list.append(lvEmpty('No component matches.')); return; }
   for (const r of shown) {
    const expanded = compUi.open === r.id;
    const wrap = lvH('div', { role: 'listitem', 'data-component': r.id });
    wrap.append(lvH('button', { type: 'button', class: 'lv-row', 'aria-expanded': String(expanded), title: r.title + ' (' + r.id + ')', onclick: () => { compUi.open = expanded ? null : r.id; drawList(); } },
     lvH('span', { style: 'flex:1;min-width:0' }, lvH('span', { class: 'lv-clip', style: 'display:block' }, r.title), lvH('span', { class: 'lv-mono lv-muted lv-clip', style: 'display:block' }, r.id + (r.pattern ? ' \u00b7 ' + r.pattern : ''))),
     r.status === 'candidate' ? lvH('span', { class: 'lv-badge', 'data-kind': 'warning', title: 'Candidate: no component name yet' }, '?') : null,
     lvH('span', { class: 'lv-num', title: r.total + ' instances on ' + r.screens.length + ' screens' }, String(r.total))));
    if (expanded) {
     wrap.append(lvH('div', { class: 'lv-panel' },
      lvH('div', { class: 'lv-actions', style: 'margin:0 0 6px' }, insertBtn(r), lvH('span', { class: 'lv-small lv-muted' }, r.screens.length + ' screens')),
      r.screens.length ? lvH('div', { class: 'lv-chips' }, r.screens.map(s => lvH('button', { type: 'button', class: 'lv-chip', title: 'Open ' + s.title, onclick: () => ctx.open(s.screen, ctx.stateOf(data, s.screen)) }, s.title + ' ' + s.n))) : null,
      r.props.length ? lvH('div', { class: 'lv-small', style: 'margin:2px 0' }, lvH('span', { class: 'lv-muted' }, 'Props: '), r.props.map(p => (p.name || p) + (p.kind ? ' (' + p.kind + ')' : '')).join(', ')) : null,
      r.selectors.length ? lvH('div', { class: 'lv-mono lv-muted', style: 'margin:2px 0;overflow-wrap:anywhere' }, r.selectors.slice(0, 4).join(', ')) : null,
      r.recipe ? lvH('p', { class: 'lv-small lv-muted', style: 'margin:2px 0' }, typeof r.recipe === 'string' ? r.recipe : JSON.stringify(r.recipe).slice(0, 300)) : null,
      templateBox(r)));
    }
    list.append(wrap);
   }
  }
  drawList();
 }

 // ---------- Elements palette (9.12) ----------
 const paletteUi = { query: '', candidates: false };
 function drawPalette(c, data, view) {
  const res = liveComponentRows(data.components, data.index);
  const err = data.errors.components;
  c.append(lvH('div', { class: 'lv-head' }, lvH('h2', null, 'Components'), lvH('span', { class: 'lv-sub' }, res.rows.length ? String(res.mapped) : '')));
  if (!res.rows.length) { c.append(lvEmpty(err && err.status !== 404 ? 'Components could not load: ' + err.message : 'No component registry yet. Run Extract components in the Components section.')); return; }
  c.append(lvH('p', { class: 'lv-small lv-muted', style: 'margin:0 0 6px' }, ctx.hooks.insertComponent ? 'Click or drag a component into the Live view in Edit mode.' : 'The application gives no insert tool.'));
  const search = lvH('input', { class: 'lv-input lv-search', type: 'search', placeholder: 'Find a component', value: paletteUi.query, 'aria-label': 'Find a component' });
  const grid = lvH('div', { class: 'lv-palette', role: 'list' });
  search.addEventListener('input', () => { paletteUi.query = search.value; fill(); });
  const more = lvH('label', { class: 'lv-small lv-muted lv-check' }, lvH('input', { type: 'checkbox', checked: paletteUi.candidates, onchange: e => { paletteUi.candidates = e.target.checked; fill(); } }), 'Show candidates (' + res.candidate + ')');
  c.append(search, more, grid);
  function fill() {
   grid.replaceChildren();
   const q = paletteUi.query.trim().toLowerCase();
   const shown = res.rows.filter(r => (paletteUi.candidates || r.status === 'mapped') && (!q || (r.id + ' ' + r.title + ' ' + r.pattern).toLowerCase().includes(q)));
   if (!shown.length) { grid.append(lvEmpty('No component matches.')); return; }
   for (const r of shown) {
    const item = lvH('button', { type: 'button', class: 'lv-pal', role: 'listitem', draggable: 'true', 'data-status': r.status, title: r.title + ' (' + r.id + '), ' + r.total + ' instances', 'aria-label': 'Insert ' + r.title, disabled: !ctx.hooks.insertComponent,
     onclick: () => { try { ctx.hooks.insertComponent(r.id); } catch (e) { ctx.hooks.toast('Insert failed: ' + e.message); } } },
     lvH('span', { class: 'lv-clip' }, r.title), lvH('span', { class: 'lv-mono lv-muted lv-clip' }, r.id));
    item.addEventListener('dragstart', e => { e.dataTransfer.setData(LIVE_COMPONENT_MIME, r.id); e.dataTransfer.setData('text/plain', r.id); e.dataTransfer.effectAllowed = 'copy'; });
    grid.append(item);
   }
  }
  fill();
 }
 return { drawTokens, drawComponents, drawPalette };
}
