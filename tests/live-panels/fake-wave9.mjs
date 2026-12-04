// Fixtures and routes of the gap-closing wave (spec section 9) for the fake live server. Everything
// stays in memory. The shapes follow section 9 and the request bodies that live-panels.js sends.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export function wave9({ PROJ, ID, docs, readJson }) {
 const now = '2026-12-04T09:30:00Z';
 // Unreal index: file names and classes only (9.4). Two assets share a name on purpose (ambiguous).
 const index = {
  assets: [
   { name: 'WBP_SettingsScreen', path: 'Content/UI/Menu/Settings/WBP_SettingsScreen.uasset', modified: '2026-11-28T10:12:00Z', size: 412311 },
   { name: 'WBP_ActionBar', path: 'Content/UI/Common/WBP_ActionBar.uasset', modified: '2026-11-20T08:00:00Z', size: 90211 },
   { name: 'WBP_ActionBar', path: 'Content/UI/Legacy/WBP_ActionBar.uasset', modified: '2025-06-02T08:00:00Z', size: 80211 },
   { name: 'WBP_Breadcrumb', path: 'Content/UI/Common/WBP_Breadcrumb.uasset', modified: '2026-10-02T08:00:00Z', size: 30211 },
   { name: 'T_Card_News', path: 'Content/UI/Textures/Menu/T_Card_News.uasset', modified: '2026-09-12T08:00:00Z', size: 2211000 },
   { name: 'DA_SettingsRows', path: 'Content/UI/Data/DA_SettingsRows.uasset', modified: '2026-11-01T08:00:00Z', size: 4021 },
   { name: 'WBP_TitleScreen', path: 'Content/UI/Title/WBP_TitleScreen.uasset', modified: '2026-08-01T08:00:00Z', size: 51021 },
  ],
  classes: [
   { name: 'USettingsScreen', file: 'Source/Game/UI/SettingsScreen.h', line: 22 },
   { name: 'UCommonBoundActionBar', file: 'Source/Game/UI/BoundActionBar.h', line: 14 },
  ],
 };
 const search = q => {
  const s = String(q || '').toLowerCase();
  const tail = s.split('/').pop().split('.')[0];
  const hit = x => x.name.toLowerCase().includes(tail) || (x.path || x.file || '').toLowerCase().includes(s.replace(/^\/game\//, ''));
  return { query: q, assets: index.assets.filter(hit).slice(0, 50), classes: index.classes.filter(hit).slice(0, 50) };
 };
 function resolve(name) {
  if (!name) return null;
  const raw = String(name), base = raw.split('/').pop().split('.')[0].toLowerCase();
  const all = [...index.assets.map(a => ({ kind: 'asset', ...a })), ...index.classes.map(c => ({ kind: 'class', name: c.name, path: c.file + ':' + c.line }))];
  let exact = all.filter(x => x.name.toLowerCase() === base);
  if (exact.length > 1 && raw.includes('/')) { const p = exact.filter(x => x.path.toLowerCase().includes(raw.toLowerCase())); if (p.length === 1) exact = p; }
  if (exact.length === 1) return { status: 'found', path: exact[0].path, modified: exact[0].modified || null };
  if (exact.length > 1) return { status: 'ambiguous', candidates: exact };
  return { status: 'missing' };
 }

 // Bindings: the project file, extended (9.4), with an element of each status.
 const file = existsSync(join(PROJ, 'bindings', 'unreal.json')) ? readJson(join(PROJ, 'bindings', 'unreal.json')) : { screens: {}, elements: {} };
 const bindings = { ...file, revision: 2, screens: { ...file.screens, menu: { widget: 'WBP_MainMenu', class: '', definition: '', note: 'No game widget known yet.' } },
  elements: { ...file.elements, 'shared.bar': { widget: 'WBP_ActionBar', class: 'UCommonBoundActionBar', asset: '', verdict: 'REUSE', note: 'Bound action bar of the game.' }, 'menu.news.card': { widget: 'CardTile', class: '', asset: 'T_Card_News', verdict: 'EXTEND', note: 'Needs the NEW tag.' } }, assets: {} };
 function bindingsDoc() {
  const res = { screens: {}, elements: {}, native: {} };
  for (const [k, v] of Object.entries(bindings.screens)) { const b = typeof v === 'string' ? { widget: v } : v; res.screens[k] = {}; for (const f of ['widget', 'class', 'definition']) if (b[f]) res.screens[k][f] = resolve(b[f]); }
  // A widget name of an element is a widget inside its Blueprint ("inner"): the service gives no result for it.
  for (const [k, v] of Object.entries(bindings.elements)) { res.elements[k] = {}; for (const f of ['widget', 'class', 'asset']) if (v[f]) { const r = resolve(v[f]); if (f === 'widget' && r.status === 'missing') continue; res.elements[k][f] = r; } }
  res.missing = [];
  for (const [screen, st] of Object.entries((docs.tracker && docs.tracker.screens) || {})) for (const n of st.native || []) { const r = resolve(n); (res.native[screen] = res.native[screen] || []).push({ name: n, ...r }); if (r.status !== 'found') res.missing.push({ scope: 'native', key: screen, field: 'native', name: n, status: r.status }); }
  const coverage = {};
  for (const [, m] of Object.entries(docs.ids.files)) if (m.screen !== '_shared') { const ids = [...new Set(m.elements.map(e => e.id))]; coverage[m.screen] = { ids: ids.length, bound: ids.filter(i => bindings.elements[i]).length }; }
  return { ...bindings, index: { present: true }, resolved: res, coverage };
 }

 // Tokens (9.1).
 const tok = (name, value, uses, files, states) => ({ name, value, uses, files, states });
 const tokens = { version: 1, revision: 4, groups: {
  color: [tok('color.neutral.1', '#e8e8e8', 412, ['styles/02_layout.css', 'styles/03_screens.css', 'modules/02_app.js'], 90), tok('color.neutral.9', '#141414', 233, ['styles/02_layout.css'], 88), tok('color.accent.1', '#ffd27a', 41, ['styles/03_screens.css', 'styles/03_screens.css'], 21),
   tok('color.accent.2', '#ffd17a', 3, ['styles/03_screens.css'], 2), tok('color.alert.1', '#f2a79d', 12, ['styles/03_screens.css'], 6), tok('color.overlay.1', 'rgba(0, 0, 0, 0.6)', 28, ['styles/02_layout.css'], 30)],
  fontSize: [tok('size.24', '24px', 120, ['styles/02_layout.css'], 70), tok('size.22', '22px', 64, ['styles/03_screens.css'], 40), tok('size.16', '16px', 210, ['styles/02_layout.css'], 99), tok('size.13', '13px', 15, ['styles/02_layout.css'], 0)],
  radius: [tok('radius.12', '12px', 88, ['styles/03_screens.css'], 50), tok('radius.6', '6px', 31, ['styles/02_layout.css'], 33)],
  fontFamily: [tok('font.display', '"Noto Sans Display", sans-serif', 300, ['styles/01_tokens.css'], 110), tok('font.body', 'Inter, sans-serif', 52, ['styles/01_tokens.css'], 30)] },
  near: [{ group: 'color', a: 'color.accent.1', b: 'color.accent.2', distance: 0.4 }, { group: 'fontSize', a: 'size.24', b: 'size.22', distance: 2 }] };

 // Components (9.2): mapped from the ID maps, plus two candidates.
 const comps = new Map();
 for (const [, m] of Object.entries(docs.ids.files)) for (const e of m.elements) if (e.component) {
  const c = comps.get(e.component) || { id: e.component, title: e.component.split('.').map(w => w[0].toUpperCase() + w.slice(1)).join(' '), pattern: e.component.split('.')[0], selectors: [], instances: {}, template: 'templates/' + e.component + '.html', props: [{ name: 'label', kind: 'text' }], recipe: 'Clone of one instance.', status: 'mapped' };
  if (!c.selectors.includes(e.selector)) c.selectors.push(e.selector);
  c.instances[m.screen] = (c.instances[m.screen] || 0) + 1; comps.set(e.component, c);
 }
 const components = { version: 1, revision: 2, components: [...comps.values(),
  { id: 'cand.tile-small', title: 'Small tile', pattern: 'tile', selectors: ['.tl.sm'], instances: { collection: 6, menu: 4 }, template: 'templates/cand.tile-small.html', props: [], recipe: '', status: 'candidate' },
  { id: 'cand.badge-dot', title: 'Badge dot', pattern: 'badge', selectors: ['.bd i'], instances: { settings: 2 }, template: null, props: [], recipe: '', status: 'candidate' }] };

 const decisions = { version: 1, revision: 1, decisions: { 'nav.single-tabs|collection.items': { decision: 'exception', owner: 'Lee', reason: 'The collection keeps a second filter by design.', date: now } } };
 const specs = new Map([['menu', { version: 1, revision: 3, data: [{ field: 'news.list', type: 'list', owner: 'Live ops', read: 'on open', event: 'NewsChanged', note: '' }, { field: 'news.seen', type: 'bool', owner: 'Profile', read: 'per card', event: '', note: 'NEW tag on the card' }],
  intents: [{ id: 'confirm', label: 'Select', pad: 'A', key: 'Enter', states: ['menu.main'], source: 'measured' }, { id: 'back', label: 'Back', pad: 'B', key: 'Escape', states: ['menu.main'], source: 'measured' }, { id: 'details', label: 'Details', pad: 'Y', key: 'D', states: ['menu.main'], source: 'authored' }],
  focus: { onOpen: 'menu.item[*]', afterBack: 'menu.item[*]', note: 'First menu item.' }, dependencies: ['News service'], reviewer: 'Lee' }]]);
 const concepts = { version: 1, revision: 1, concepts: [{ version: 1, revision: 2, id: 'artist-pass-1', screen: 'menu', state: 'menu.main', title: 'Artist pass 1', author: 'Ana', date: '2026-12-03T18:00:00Z', image: 'image.png', layers: 'layers.json', provenance: 'authored', status: 'open' }] };
 const conceptBytes = new Map(); // screen/id -> { type, bytes }
 const intake = { version: 1, revision: 1, intake: [{ name: 'shop-v2', date: '2026-12-03T19:00:00Z', bytes: 48211, report: { date: '2026-12-03T19:05:00Z', checks: { grid: { count: 3, items: [{ element: 'div.offer', edge: 'left 37px' }, { element: 'div.offer', edge: 'top 211px' }, 'h2.title right 905px'] }, doubleNavigation: { count: 1, items: ['LB/RB and LT/RT on one page'] }, rawValues: { count: 4, items: ['#ffd17a', '21px', '#e9e9e9', '7px'] }, fonts: { count: 0, ok: true, items: [] } } } }] };
 const intakePages = new Map([['shop-v2', '<!doctype html><title>shop-v2</title><body style="background:#111;color:#eee;font:20px sans-serif">Intake page shop-v2 (fake)<script>document.body.append(" - script ran")</script>']]);
 const presence = new Map([['Ana', { name: 'Ana', screen: 'menu', state: 'menu.main', at: Date.now() + 1e9 }], ['QA Bot', { name: 'QA Bot', screen: 'settings', state: null, at: Date.now() + 1e9 }]]);

 const all = { tokens, components, decisions, concepts, intake };
 const revisions = () => ({ ...Object.fromEntries(Object.entries(docs).map(([k, v]) => [k, v.revision])), ...Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v.revision])), bindings: bindings.revision });

 // Job results of the new job types.
 function jobResult(type, args) {
  if (type === 'tokens') return { exitCode: 0, tokens: 14 };
  if (type === 'components') return { exitCode: 0, components: components.components.length };
  if (type === 'unreal-index') return { exitCode: 0, assets: index.assets.length, classes: index.classes.length };
  if (type === 'sync') return process.argv.includes('--sync-conflict') ? { exitCode: 1, conflicts: ['modules/02_app.js', 'styles/03_screens.css'], changedModules: [], changedStates: [] } : { exitCode: 0, changedModules: ['modules/02_app.js', 'styles/03_screens.css'], changedStates: ['collection.items', 'collection.badges', 'menu.main'], conflicts: [], report: `/live/${ID}/report/golden.html` };
  if (type === 'publish-page') return { exitCode: 0, page: '/live/' + ID + '/page/demo.html', sha256: 'ea7f87ea62825bf6e81230775890422389930a680c682d61c39c40088923a627', bytes: 21337 };
  if (type === 'kit') return { exitCode: 0, kit: '/live/' + ID + '/kit/' + ID + '.kit.html', bytes: 812000 };
  if (type === 'intake-check') { const r = intake.intake.find(x => x.name === args.name); if (r) { r.report = { ...(r.report || { checks: { grid: { count: 0, items: [] } } }), date: new Date().toISOString() }; intake.revision++; } return { exitCode: 0, report: `/live/${ID}/report/lint.html` }; }
  if (type === 'concept-diff') {
   if (args.propose) { const list = docs.overrides.overrides; list.push({ id: 'ov-c1', op: 'set', target: { id: 'menu.news.card' }, screen: 'menu', state: 'menu.main', css: { translate: '0px -6px' }, note: 'From concept ' + args.concept, author: 'concept-diff', date: new Date().toISOString(), status: 'proposed', source: { concept: args.concept } }); docs.overrides.revision++; }
   return { exitCode: 0, matched: [{ element: 'menu.news.card', layer: 'Card 1', delta: { x: 0, y: -6 } }, { element: 'menu.news.title', layer: 'Title', delta: { size: '+2px' } }], layersWithoutElement: ['Glow'], elementsWithoutLayer: ['menu.meta.build'], proposed: args.propose ? 1 : 0 };
  }
  if (type === 'overrides-verify') return { exitCode: 1, ok: false, mismatches: (args.records || []).slice(0, 1).map(id => ({ id, state: 'menu.main' })), regressions: [] };
  if (type === 'provenance-fill') { docs.provenance.assets.push({ match: 'embedded/*.png', provenance: 'unknown', hint: 'Added by provenance fill: 124 files with no rule.' }); docs.provenance.revision++; return { exitCode: 0, added: 1 }; }
  return null;
 }

 const rev409 = (res, send, doc, expected) => { if (expected !== undefined && expected !== null && expected !== doc.revision) { send(res, 409, { error: `stale revision ${expected}, current ${doc.revision}`, revision: doc.revision }); return true; } return false; };
 // GET routes. Returns true when the route is handled.
 function get(res, send, route, a, b, url) {
  if (route === 'tokens') return send(res, 200, { ...tokens, exists: true }), true;
  if (route === 'components') return send(res, 200, { ...components, exists: true }), true;
  if (route === 'bindings') return send(res, 200, bindingsDoc()), true;
  if (route === 'decisions') return send(res, 200, decisions), true;
  if (route === 'spec') { const s = specs.get(a); if (!s) return send(res, 200, { version: 1, screen: a, data: [], intents: [], focus: { onOpen: null, afterBack: null, note: '' }, dependencies: [], reviewer: null, revision: 0, exists: false }), true; return send(res, 200, { ...s, exists: true }), true; }
  if (route === 'concepts') return send(res, 200, a ? { ...concepts, concepts: concepts.concepts.filter(c => c.screen === a) } : concepts), true;
  const entry = r => ({ name: r.name, revision: 1, date: r.date, bytes: r.bytes, url: '/live/' + ID + '/intake/' + r.name + '/', reports: r.report ? ['/live/' + ID + '/report/intake/' + r.name + '/report.md'] : [], checked: !!r.report });
  if (route === 'intake') { if (a) { const r = intake.intake.find(x => x.name === a); return send(res, r ? 200 : 404, r ? { ...entry(r), report: r.report || null } : { error: 'Unknown intake page' }), true; } return send(res, 200, { revision: intake.revision, intake: intake.intake.map(entry) }), true; }
  if (route === 'unreal-index') return send(res, 200, search(url.searchParams.get('query'))), true;
  if (route === 'pulse') { const t = Date.now(); for (const [k, p] of presence) if (p.at < t - 30000) presence.delete(k); return send(res, 200, { revision: Object.values(revisions()).reduce((x, y) => x + y, 0), revisions: revisions(), presence: [...presence.values()].map(({ name, screen, state }) => ({ name, screen, state })), job: null }), true; }
  return false;
 }
 // POST routes.
 function post(res, send, route, a, data) {
  if (route === 'tokens') {
   if (rev409(res, send, tokens, data.expectedRevision)) return true;
   const all = Object.values(tokens.groups).flat();
   if (all.some(x => x.name === data.to)) return send(res, 409, { error: 'token ' + data.to + ' already exists' }), true;
   const t = all.find(x => x.name === data.from); if (!t) return send(res, 404, { error: 'Unknown token ' + data.from }), true;
   t.name = data.to; for (const n of tokens.near) { if (n.a === data.from) n.a = data.to; if (n.b === data.from) n.b = data.to; }
   tokens.revision++; return send(res, 200, { revision: tokens.revision }), true;
  }
  if (route === 'bindings') {
   if (rev409(res, send, bindings, data.expectedRevision)) return true;
   let n = 0;
   for (const part of ['screens', 'elements', 'assets']) for (const [k, v] of Object.entries(data[part] || {})) { n++; if (v && Object.values(v).some(x => x === '')) return send(res, 400, { error: part + '.' + k + ': empty field' }), true; if (v === null) delete bindings[part][k]; else bindings[part][k] = v; }
   if (!n) return send(res, 400, { error: 'nothing to do: give screens, elements or assets' }), true;
   bindings.revision++; return send(res, 200, { revision: bindings.revision }), true;
  }
  if (route === 'decisions') {
   if (rev409(res, send, decisions, data.expectedRevision)) return true;
   for (const [k, d] of Object.entries(data.set || {})) { if (!['exception', 'fix', 'wontfix'].includes(d.decision)) return send(res, 400, { error: 'bad decision' }), true; decisions.decisions[k] = { ...d, date: new Date().toISOString() }; }
   for (const k of data.remove || []) delete decisions.decisions[k];
   decisions.revision++; return send(res, 200, { revision: decisions.revision }), true;
  }
  if (route === 'spec') {
   const cur = specs.get(a) || { version: 1, revision: 0 };
   if (rev409(res, send, cur, data.expectedRevision)) return true;
   // The service replaces the whole file; an intent needs an id.
   if (((data.spec && data.spec.intents) || []).some(i => !i.id)) return send(res, 400, { error: 'spec.intents[].id is not a valid ID' }), true;
   specs.set(a, { version: 1, ...(data.spec || {}), revision: cur.revision + 1 });
   return send(res, 200, { revision: cur.revision + 1 }), true;
  }
  if (route === 'concepts') {
   // Service shape: a flat body; a new concept has no id and the service names it.
   if (data.concept) return send(res, 400, { error: 'body.concept is not allowed' }), true;
   if (!data.screen) return send(res, 400, { error: 'screen required' }), true;
   const old = data.id ? concepts.concepts.find(x => x.id === data.id && x.screen === data.screen) : null;
   if (data.id && !old) return send(res, 404, { error: 'unknown concept' }), true;
   if (old && rev409(res, send, old, data.expectedRevision)) return true;
   const id = old ? old.id : 'c-' + Math.random().toString(16).slice(2, 10);
   const { expectedRevision, author, ...rest } = data;
   if (old) { Object.assign(old, rest); old.revision++; } else concepts.concepts.push({ version: 1, revision: 1, image: null, layers: null, date: new Date().toISOString(), status: 'open', author: author || 'human', ...rest, id });
   concepts.revision++; return send(res, 200, { revision: concepts.revision, id, screen: data.screen }), true;
  }
  if (route === 'presence') { if (data.name) presence.set(data.name, { name: data.name, screen: data.screen || null, state: data.state || null, at: Date.now() }); return send(res, 200, { ok: true }), true; }
  return false;
 }
 // PUT uploads: concepts/<screen>/<id>/image and intake/<name>/page.
 function put(res, send, parts, bytes, type) {
  const [, route, a, b, c] = parts;
  if (route === 'concepts' && c === 'image') {
   if (!['image/png', 'image/jpeg'].includes(type)) return send(res, 415, { error: 'PNG or JPEG only' }), true;
   const png = bytes[0] === 0x89 && bytes[1] === 0x50, jpg = bytes[0] === 0xff && bytes[1] === 0xd8;
   if (!png && !jpg) return send(res, 400, { error: 'magic bytes do not match' }), true;
   const concept = concepts.concepts.find(x => x.id === b && x.screen === a);
   if (!concept) return send(res, 404, { error: 'unknown concept' }), true;
   concept.image = png ? 'image.png' : 'image.jpg'; concept.revision++; conceptBytes.set(a + '/' + b, { type: png ? 'image/png' : 'image/jpeg', bytes }); concepts.revision++;
   return send(res, 200, { image: concept.image, revision: concepts.revision }), true;
  }
  if (route === 'intake' && b === 'page') {
   intakePages.set(a, bytes.toString('utf8'));
   const old = intake.intake.find(x => x.name === a);
   if (old) Object.assign(old, { date: new Date().toISOString(), bytes: bytes.length, report: null }); else intake.intake.push({ name: a, date: new Date().toISOString(), bytes: bytes.length });
   intake.revision++; return send(res, 200, { name: a, revision: intake.revision }), true;
  }
  return false;
 }
 // Static routes of 9.13.
 function statics(res, p, sendFile, method) {
  let m = /^\/live\/[^/]+\/concept\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(p);
  if (m) {
   const up = conceptBytes.get(m[1] + '/' + m[2]);
   if (up) { res.writeHead(200, { 'Content-Type': up.type }); res.end(method === 'HEAD' ? undefined : up.bytes); return true; }
   const c = concepts.concepts.find(x => x.screen === m[1] && x.id === m[2]);
   sendFile(res, join(PROJ, 'golden', ((c && c.state) || 'menu.main') + '.png'), method); return true;
  }
  m = /^\/live\/[^/]+\/intake\/([^/]+)\/$/.exec(p);
  if (m) { const html = intakePages.get(m[1]); res.writeHead(html ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': 'sandbox allow-scripts' }); res.end(html || 'not found'); return true; }
  m = /^\/live\/[^/]+\/(kit|page)\/([^/]+)$/.exec(p);
  if (m) { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('fake ' + m[1] + ' file ' + m[2]); return true; }
  m = /^\/live\/[^/]+\/template\/([^/]+)\.html$/.exec(p);
  if (m) { const c = components.components.find(x => x.id === m[1]); if (!c || !c.template) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('no template'); return true; } res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('<div class="' + c.pattern + '" data-c="' + c.id + '"><span class="t">{label}</span><img src="x" onerror="alert(1)"></div>\n<!-- served as text: the panel must show it escaped -->'); return true; }
  return false;
 }
 const source = { path: 'C:/work/mockup/demo.html', sha256: 'ea7f87ea62825bf6e81230775890422389930a680c682d61c39c40088923a627', splitAt: '2026-12-03T16:56:13.444Z' };
 return { get, post, put, statics, jobResult, source, overridesFixtures: [
  { id: 'ov-3', target: { id: 'collection.tabs' }, screen: 'collection', state: 'collection.items', css: { color: '#ffd17a' }, offToken: true, note: 'Make the tabs warmer.', author: 'Ana', date: '2026-12-03T18:10:00Z', status: 'requested', reason: 'Use the accent token, not a raw value.' },
  { id: 'ov-4', op: 'insert', component: 'tag', target: { id: 'collection.grid' }, index: 0, screen: 'collection', state: 'collection.items', css: { translate: '12px 12px' }, text: { label: 'NEW' }, note: 'NEW tag on a fresh item.', author: 'Lee', date: '2026-12-03T18:20:00Z', status: 'proposed', source: { concept: 'artist-pass-1' } },
  { id: 'ov-5', target: { id: 'settings.panel' }, screen: 'settings', state: null, css: { width: '840px' }, note: 'Wider list.', author: 'QA', date: '2026-12-03T18:30:00Z', status: 'rejected', reason: 'The list width follows the grid; keep 816 px.' }] };
}
