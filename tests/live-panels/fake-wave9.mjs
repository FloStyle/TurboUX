// Routes of the gap-closing wave (spec section 9) for the fake live server. Everything stays in memory.
// The fixtures come from fake-data.ts, typed against the generated contract types.
import { join } from 'node:path';
import * as F from './fake-data.ts';

export function wave9({ PROJ, ID, docs }) {
 const now = '2026-12-04T09:30:00Z';
 const index = F.fixtureIndex;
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
 const bindings = F.fixtureBindings();
 function bindingsDoc() {
  const res = { screens: {}, elements: {}, native: {} };
  for (const [k, v] of Object.entries(bindings.screens)) { const b = typeof v === 'string' ? { widget: v } : v; res.screens[k] = {}; for (const f of ['widget', 'class', 'definition']) if (b[f]) res.screens[k][f] = resolve(b[f]); }
  // A widget name of an element is a widget inside its Blueprint ("inner"): the service gives no result for it.
  for (const [k, v] of Object.entries(bindings.elements)) { res.elements[k] = {}; for (const f of ['widget', 'class', 'asset']) if (v[f]) { const r = resolve(v[f]); if (f === 'widget' && r.status === 'missing') continue; res.elements[k][f] = r; } }
  res.missing = [];
  for (const [screen, st] of Object.entries((docs.tracker && docs.tracker.screens) || {})) for (const n of st.native || []) { const r = resolve(n); (res.native[screen] = res.native[screen] || []).push({ name: n, ...r }); if (r.status !== 'found') res.missing.push({ scope: 'native', key: screen, field: 'native', name: n, status: r.status }); }
  const coverage = {};
  for (const m of Object.values(docs.ids.files)) if (m.screen !== '_shared') { const ids = [...new Set(m.elements.map(e => e.id))]; coverage[m.screen] = { ids: ids.length, bound: ids.filter(i => bindings.elements[i]).length }; }
  return { ...bindings, index: { present: true }, resolved: res, coverage };
 }
 const tokens = F.fixtureTokens();
 const components = F.fixtureComponents(ID, Object.values(docs.ids.files));
 const decisions = F.fixtureDecisions(now);
 const specs = F.fixtureSpecs();
 const concepts = F.fixtureConcepts();
 const conceptBytes = new Map();
 const intake = { revision: 1, items: F.fixtureIntake() };
 const intakePages = new Map([['shop-v2', '<!doctype html><title>shop-v2</title><body style="background:#111;color:#eee;font:20px sans-serif">Intake page shop-v2 (fake)<script>document.body.append(" - script ran")</script>']]);
 const presence = new Map([['Ana', { name: 'Ana', screen: 'menu', state: 'menu.main', seen: now, at: Date.now() + 1e9 }], ['QA Bot', { name: 'QA Bot', screen: 'settings', state: null, seen: now, at: Date.now() + 1e9 }]]);
 const all = { tokens, components, decisions, concepts };
 const revisions = () => ({ feedback: docs.feedback.revision, provenance: docs.provenance.revision, tracker: docs.tracker.revision, overrides: docs.overrides.revision, tokens: tokens.revision, components: components.revision, bindings: bindings.revision ?? 0, decisions: decisions.revision, spec: [...specs.values()].reduce((a, s) => a + s.revision, 0), concepts: concepts.revision, intake: intake.revision });

 function jobResult(type, args) {
  if (type === 'tokens') return { exitCode: 0, tokens: 14 };
  if (type === 'components') return { exitCode: 0, components: components.components.length };
  if (type === 'unreal-index') return { exitCode: 0, assets: index.assets.length, classes: index.classes.length };
  if (type === 'sync') return F.jobResult('sync', ID, { conflict: process.argv.includes('--sync-conflict') });
  if (type === 'publish-page' || type === 'kit') return F.jobResult(type, ID);
  if (type === 'intake-check') { const r = intake.items.find(x => x.meta.name === args.name); if (r) { r.report = { ...(r.report || { checks: { grid: { count: 0, items: [] } } }), date: new Date().toISOString() }; r.meta.revision++; intake.revision++; } return { exitCode: 0, report: `/live/${ID}/report/lint.html` }; }
  if (type === 'concept-diff') {
   if (args.propose) { docs.overrides.records.push(F.proposedFromConcept(args.concept)); docs.overrides.revision++; }
   return { exitCode: 0, matched: [{ element: 'menu.news.card', layer: 'Card 1', delta: { x: 0, y: -6 } }, { element: 'menu.news.title', layer: 'Title', delta: { size: '+2px' } }], layersWithoutElement: ['Glow'], elementsWithoutLayer: ['menu.meta.build'], proposed: args.propose ? 1 : 0 };
  }
  if (type === 'overrides-verify') return { exitCode: 1, ok: false, mismatches: (args.records || []).slice(0, 1).map(id => ({ id, state: 'menu.main' })), regressions: [] };
  if (type === 'provenance-fill') { docs.provenance.assets.push({ match: 'embedded/*.png', provenance: 'unknown', hint: 'Added by provenance fill: 124 files with no rule.' }); docs.provenance.revision++; return { exitCode: 0, added: 1 }; }
  return null;
 }

 const rev409 = (res, send, doc, expected) => { if (expected !== undefined && expected !== null && expected !== doc.revision) { send(res, 409, { error: `stale revision ${expected}, current ${doc.revision}`, revision: doc.revision }); return true; } return false; };
 function get(res, send, route, a, b, url) {
  if (route === 'tokens') return send(res, 200, tokens), true;
  if (route === 'components') return send(res, 200, components), true;
  if (route === 'bindings') return send(res, 200, bindingsDoc()), true;
  if (route === 'decisions') return send(res, 200, decisions), true;
  if (route === 'spec') { const s = specs.get(a); return send(res, 200, s ? { ...s, exists: true } : F.emptySpec(a)), true; }
  if (route === 'concepts') return send(res, 200, a ? { ...concepts, concepts: concepts.concepts.filter(c => c.screen === a) } : concepts), true;
  if (route === 'intake') {
   if (a) { const r = intake.items.find(x => x.meta.name === a); return send(res, r ? 200 : 404, r ? { ...F.intakeEntry(ID, r), report: r.report } : { error: 'Unknown intake page' }), true; }
   return send(res, 200, { revision: intake.revision, intake: intake.items.map(r => F.intakeEntry(ID, r)) }), true;
  }
  if (route === 'unreal-index') return send(res, 200, search(url.searchParams.get('query'))), true;
  if (route === 'pulse') { const t = Date.now(); for (const [k, p] of presence) if (p.at < t - 30000) presence.delete(k); return send(res, 200, F.buildPulse(revisions(), [...presence.values()].map(({ name, screen, state, seen }) => ({ name, screen, state, seen })))), true; }
  return false;
 }
 function post(res, send, route, a, data) {
  if (route === 'tokens') {
   if (rev409(res, send, tokens, data.expectedRevision)) return true;
   const list = Object.values(tokens.groups).flat();
   if (list.some(x => x.name === data.to)) return send(res, 409, { error: 'token ' + data.to + ' already exists' }), true;
   const t = list.find(x => x.name === data.from); if (!t) return send(res, 404, { error: 'Unknown token ' + data.from }), true;
   t.name = data.to; for (const n of tokens.near) { if (n.a === data.from) n.a = data.to; if (n.b === data.from) n.b = data.to; }
   tokens.revision++; return send(res, 200, { revision: tokens.revision, summary: 'rename' }), true;
  }
  if (route === 'bindings') {
   if (rev409(res, send, bindings, data.expectedRevision)) return true;
   let n = 0;
   for (const part of ['screens', 'elements', 'assets']) for (const [k, v] of Object.entries(data[part] || {})) { n++; if (v && Object.values(v).some(x => x === '')) return send(res, 400, { error: part + '.' + k + ': empty field' }), true; if (v === null) delete bindings[part][k]; else bindings[part][k] = v; }
   if (!n) return send(res, 400, { error: 'nothing to do: give screens, elements or assets' }), true;
   bindings.revision++; return send(res, 200, { revision: bindings.revision, summary: 'bindings' }), true;
  }
  if (route === 'decisions') {
   if (rev409(res, send, decisions, data.expectedRevision)) return true;
   for (const [k, d] of Object.entries(data.set || {})) { if (!['exception', 'fix', 'wontfix'].includes(d.decision)) return send(res, 400, { error: 'bad decision' }), true; decisions.decisions[k] = { ...d, date: new Date().toISOString() }; }
   for (const k of data.remove || []) delete decisions.decisions[k];
   decisions.revision++; return send(res, 200, { revision: decisions.revision, summary: 'decisions' }), true;
  }
  if (route === 'spec') {
   const cur = specs.get(a) || { version: 1, revision: 0 };
   if (rev409(res, send, cur, data.expectedRevision)) return true;
   // The service replaces the whole file; an intent needs an id.
   if (((data.spec && data.spec.intents) || []).some(i => !i.id)) return send(res, 400, { error: 'spec.intents[].id is not a valid ID' }), true;
   specs.set(a, { version: 1, ...(data.spec || {}), revision: cur.revision + 1 });
   return send(res, 200, { revision: cur.revision + 1, summary: 'spec' }), true;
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
   void expectedRevision;
   if (old) { Object.assign(old, rest); old.revision++; } else concepts.concepts.push({ version: 1, revision: 1, image: null, imageUrl: null, layers: null, layersUrl: null, provenance: 'authored', date: new Date().toISOString(), status: 'open', author: author || 'human', state: null, ...rest, id });
   concepts.revision++; return send(res, 200, { revision: old ? old.revision : 1, id, screen: data.screen, summary: 'concept' }), true;
  }
  if (route === 'presence') { if (data.name) presence.set(data.name, { name: data.name, screen: data.screen || null, state: data.state || null, seen: new Date().toISOString(), at: Date.now() }); return send(res, 200, { presence: [...presence.values()] }), true; }
  return false;
 }
 function put(res, send, parts, bytes, type) {
  const [, route, a, b, c] = parts;
  if (route === 'concepts' && c === 'image') {
   if (!['image/png', 'image/jpeg'].includes(type)) return send(res, 415, { error: 'PNG or JPEG only' }), true;
   const png = bytes[0] === 0x89 && bytes[1] === 0x50, jpg = bytes[0] === 0xff && bytes[1] === 0xd8;
   if (!png && !jpg) return send(res, 400, { error: 'magic bytes do not match' }), true;
   const concept = concepts.concepts.find(x => x.id === b && x.screen === a);
   if (!concept) return send(res, 404, { error: 'unknown concept' }), true;
   concept.image = png ? 'image.png' : 'image.jpg'; concept.revision++; conceptBytes.set(a + '/' + b, { type: png ? 'image/png' : 'image/jpeg', bytes }); concepts.revision++;
   return send(res, 200, { revision: concept.revision, summary: 'image' }), true;
  }
  if (route === 'intake' && b === 'page') {
   intakePages.set(a, bytes.toString('utf8'));
   const old = intake.items.find(x => x.meta.name === a);
   if (old) Object.assign(old.meta, { date: new Date().toISOString(), bytes: bytes.length, revision: old.meta.revision + 1 }), old.report = null;
   else intake.items.push({ meta: { version: 1, revision: 1, name: a, date: new Date().toISOString(), bytes: bytes.length }, report: null });
   intake.revision++; return send(res, 200, { name: a, revision: intake.revision, summary: 'intake' }), true;
  }
  return false;
 }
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
 return { get, post, put, statics, jobResult, source: F.fixtureSource, revisions, all };
}
