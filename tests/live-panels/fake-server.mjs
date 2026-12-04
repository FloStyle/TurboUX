// Fake live service for the panel harness: the routes of spec section 4, read from a real project
// folder, with every write kept in memory. The project folder is never written.
//   node tests/live-panels/fake-server.mjs --project <dir> [--out <dir>] [--port 4425] [--fixtures] [--proxy http://127.0.0.1:4426]
import { createServer } from 'node:http';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wave9 } from './fake-wave9.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOL = resolve(HERE, '..', '..');
const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : dflt; };
const PROJ = resolve(arg('project', join(TOOL, 'examples', 'live-demo')));
const OUT = resolve(arg('out', join(PROJ, '.turboux')));
const PORT = Number(arg('port', 4425));
const KEY = 'fake-session-key';
const readJson = f => JSON.parse(readFileSync(f, 'utf8'));
const project = readJson(join(PROJ, 'project.json'));
const ID = project.id;

// In-memory documents, each with a revision.
const docs = {
 flow: { ...readJson(join(PROJ, 'flow.json')), revision: 1 },
 states: { ...readJson(join(PROJ, 'states.json')), revision: 1 },
 tracker: { ...readJson(join(PROJ, 'tracker', 'status.json')), revision: 3 },
 provenance: { ...readJson(join(PROJ, 'provenance.json')), revision: 2 },
 rules: { revision: 1 },
 feedback: { format: 'turboux-feedback', version: 1, project: ID, revision: 1, comments: [] },
 overrides: { format: 'turboux-overrides', version: 1, revision: 1, overrides: [] },
 ids: { revision: 1, files: Object.fromEntries(readdirSync(join(PROJ, 'ids')).filter(f => f.endsWith('.json')).map(f => [f, readJson(join(PROJ, 'ids', f))])) },
};
const w9 = wave9({ PROJ, ID, docs, readJson });
const lintFile = join(OUT, 'lint', 'findings.json');
let lint = existsSync(lintFile) ? readJson(lintFile) : null;
const contractDir = join(PROJ, 'screens');
function contractList() {
 if (!existsSync(contractDir)) return [];
 return readdirSync(contractDir).filter(d => existsSync(join(contractDir, d, 'latest.json'))).map(d => { const l = readJson(join(contractDir, d, 'latest.json')); return { screen: d, revision: l.revision, date: l.date }; });
}
// Fixture comments and overrides: fake, so the panels have something to draw.
if (process.argv.includes('--fixtures')) {
 const now = Date.parse('2026-12-03T17:00:00Z');
 const c = (n, elementId, stateKey, text, author, status = 'open', extra = {}) => ({ id: 'c' + n, n, uid: 'u' + n, elementId, idSource: 'map', stateKey, text, status, author, createdAt: new Date(now + n * 600000).toISOString(), ...extra });
 docs.feedback.comments.push(
  c(1, 'menu.news.card', 'menu', 'The featured card sits 4 px too low against the title baseline.', 'Lee'),
  c(2, 'collection.tile[*]', 'list/items', 'Tile names must use the display font, not the body font.', 'Ana'),
  c(3, 'collection.tabs', 'list/items', 'The tabs need a NEW tag when an item is fresh.', 'Lee', 'open', { screen: 'collection', state: 'collection.items' }),
  c(4, 'settings.row[*]', 'settings', 'Row height differs from the game by 2 px.', 'QA', 'done'),
  c(5, 'menu :: div:nth-child(6)', 'menu', 'The news text is not translated in FR.', 'Ana', 'open'));
 docs.feedback.comments[4].idSource = 'auto';
 docs.overrides.overrides.push(
  { id: 'ov-1', target: { id: 'menu.news.card' }, screen: 'menu', state: 'menu.main', css: { translate: '0px 4px' }, note: 'Align with the title.', author: 'Lee', date: '2026-12-03T17:40:00Z', status: 'pending' },
  { id: 'ov-2', target: { path: 'div:nth-child(3)>span' }, screen: 'collection', state: null, css: { color: '#ffd27a', fontSize: '22px' }, text: 'NEW ITEMS', note: '', author: 'Ana', date: '2026-12-03T17:50:00Z', status: 'pending' },
  ...w9.overridesFixtures);
}

function summary() {
 const st = docs.tracker.screens || {};
 const stateScreen = new Map();
 for (const s of docs.flow.screens) for (const x of s.states) stateScreen.set(x, s.id);
 const lintBy = new Map();
 for (const f of (lint && lint.findings) || []) { const sc = stateScreen.get(f.state); if (!sc) continue; const b = lintBy.get(sc) || { error: 0, warning: 0, info: 0 }; b[f.severity]++; lintBy.set(sc, b); }
 const titles = new Map(docs.states.states.map(s => [s.id, s.title]));
 const contracts = new Map(contractList().map(c => [c.screen, c]));
 return {
  project: { id: ID, title: project.title }, source: w9.source, groups: docs.flow.groups,
  counts: { screens: docs.flow.screens.length, states: docs.states.states.length, comments: docs.feedback.comments.length },
  jobs: { running: null, last: {} }, review,
  screens: docs.flow.screens.map(s => ({
   id: s.id, title: s.title, group: s.group, pattern: s.pattern, states: s.states.map(x => ({ id: x, title: titles.get(x) || x })), defaultState: s.default,
   evidence: (st[s.id] || {}).evidence || null, game: (st[s.id] || {}).game || null,
   comments: docs.feedback.comments.filter(c => c.screen === s.id && c.status === 'open').length,
   lint: lintBy.get(s.id) || { error: 0, warning: 0, info: 0 }, contract: contracts.has(s.id) ? { revision: contracts.get(s.id).revision, date: contracts.get(s.id).date } : null,
   overrides: docs.overrides.overrides.filter(o => o.screen === s.id).length,
  })),
 };
}

// Jobs: a few seconds of log lines, one job at a time.
const jobs = new Map();
let review = null;
let jobSeq = 0;
function startJob(type, args) {
 for (const j of jobs.values()) if (j.status === 'running') return { conflict: j };
 const id = 'job-' + (++jobSeq);
 const job = { id, type, args, status: 'running', log: ['tux ' + type + ' ' + JSON.stringify(args || {})], result: null };
 jobs.set(id, job);
 let step = 0;
 const timer = setInterval(() => {
  step++;
  job.log.push(`[${type}] step ${step}: ${['reading the project', 'loading the golden set', 'measuring', 'writing the result'][step % 4]}`);
  if (step >= (type === 'golden' ? 8 : 4)) {
   clearInterval(timer);
   if (process.argv.includes('--fail-jobs')) { job.status = 'failed'; job.log.push('error: fake failure'); return; }
   job.status = 'done';
   const r9 = w9.jobResult(type, args || {});
   if (r9) { job.result = r9; return; }
   if (type === 'export') job.result = { exitCode: 0, share: `/live/${ID}/share/${ID}${args && args.lite ? '.lite' : ''}.html`, bytes: 1234567 };
   else if (type === 'tracker') { const t = join(OUT, 'tracker', 'tracker.json'); review = existsSync(t) ? readJson(t).review.map(r => ({ key: (r.kind === 'element' ? 'element:' : 'asset:') + r.match, ...r })) : null; job.result = { exitCode: 0, report: `/live/${ID}/report/tracker.html` }; }
   else if (type === 'freeze') job.result = { screen: args.screen, revision: 1 };
   else job.result = { exitCode: 0, report: `/live/${ID}/report/${type}.html` };
  }
 }, 700);
 return { job };
}

const TYPES = { '.svg': 'image/svg+xml', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8' };
function sendFile(res, file, method) {
 if (!existsSync(file) || !statSync(file).isFile()) return send(res, 404, { error: 'not found' });
 res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
 res.end(method === 'HEAD' ? undefined : readFileSync(file));
}
function send(res, code, value) { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); }
const body = req => new Promise((ok, ko) => { let b = ''; req.on('data', d => { b += d; if (b.length > 262144) ko(new Error('body too large')); }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { ko(e); } }); });
const safe = s => /^[A-Za-z0-9_.-]+$/.test(s) && !s.includes('..');

function write(res, kind, expected, mutate) {
 const doc = docs[kind];
 if (expected !== undefined && expected !== doc.revision) return send(res, 409, { error: `stale revision ${expected}, current ${doc.revision}`, revision: doc.revision });
 const err = mutate(doc);
 if (err) return send(res, 400, { error: err });
 doc.revision++;
 send(res, 200, { revision: doc.revision });
}

const PROXY = arg('proxy', null);
async function proxy(req, res) {
 const target = new URL(req.url, PROXY);
 const chunks = []; for await (const c of req) chunks.push(c);
 const headers = { ...req.headers, host: target.host };
 delete headers.origin; delete headers.referer; delete headers['sec-fetch-site'];
 const r = await fetch(target, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: 'manual' });
 const out = {}; r.headers.forEach((v, k) => { if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)) out[k] = v; });
 res.writeHead(r.status, out);
 res.end(req.method === 'HEAD' ? undefined : Buffer.from(await r.arrayBuffer()));
}
const server = createServer(async (req, res) => {
 const url = new URL(req.url, 'http://x');
 const p = decodeURIComponent(url.pathname);
 try {
  if (p === '/' || p === '/harness.html') return sendFile(res, join(HERE, 'harness.html'), req.method);
  if (p.startsWith('/src/')) { const f = p.slice(5); if (!safe(f)) return send(res, 400, { error: 'bad path' }); return sendFile(res, join(TOOL, 'src', f), req.method); }
  if (p.startsWith('/tests/live-panels/')) { const f = p.slice(19); if (!safe(f)) return send(res, 400, { error: 'bad path' }); return sendFile(res, join(HERE, f), req.method); }
  // --proxy <origin>: the harness talks to the real service. The Host header is the one of
  // the service, so its loopback Host check passes; the browser never sees another origin.
  if (PROXY && (p === '/api/session' || p.startsWith('/api/live/') || p.startsWith('/live/'))) return proxy(req, res);
  if (p === '/api/session') return send(res, 200, { key: KEY });
  let m = /^\/live\/([^/]+)\/thumb\/([^/]+)\.png$/.exec(p);
  if (m) { if (!safe(m[2])) return send(res, 400, {}); return sendFile(res, join(PROJ, 'golden', m[2] + '.png'), req.method); }
  m = /^\/live\/([^/]+)\/report\/(lint|flow|tracker|golden)\.html$/.exec(p);
  if (m) return sendFile(res, { lint: join(OUT, 'lint', 'report.html'), tracker: join(OUT, 'tracker', 'tracker.html'), flow: join(OUT, 'flow', 'missing.html'), golden: join(OUT, 'golden', 'baseline-report.html') }[m[2]], req.method);
  m = /^\/live\/([^/]+)\/share\/([^/]+)$/.exec(p);
  if (m) { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><title>fake export</title>fake export ' + m[2]); }
  if (w9.statics(res, p, sendFile, req.method)) return;
  if (!p.startsWith('/api/live/')) return send(res, 404, { error: 'not found' });
  if ((req.headers['x-turboux-key'] ?? req.headers['x-turboui-key']) !== KEY) return send(res, 401, { error: 'session key required' });
  if (p === '/api/live/projects') return send(res, 200, [{ id: ID, title: project.title, screens: docs.flow.screens.length, states: docs.states.states.length, ids: 0, comments: docs.feedback.comments.length, revision: 1 }]);
  const parts = p.slice('/api/live/'.length).split('/');
  if (parts[0] !== ID) return send(res, 404, { error: 'unknown project' });
  const [, route, a, b] = parts;
  if (req.method === 'GET') {
   if (route === 'summary') return send(res, 200, summary());
   if (route === 'lint') return send(res, 200, lint);
   if (route === 'contracts') {
    if (!a) return send(res, 200, contractList());
    if (!safe(a)) return send(res, 400, {});
    const latest = contractList().find(c => c.screen === a);
    if (!latest) return send(res, 404, { error: 'no contract' });
    const rev = b ? Number(b) : latest.revision;
    const dir = join(contractDir, a, 'rev-' + rev);
    if (!existsSync(dir)) return send(res, 404, { error: 'no revision ' + rev });
    if (url.searchParams.get('pack') === '1') { res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' }); return res.end(readFileSync(join(dir, 'pack.md'))); }
    return send(res, 200, readJson(join(dir, 'contract.json')));
   }
   if (route === 'jobs' && !a) { const j = [...jobs.values()].find(x => x.status === 'running'); return send(res, 200, { running: j ? { jobId: j.id, type: j.type, args: j.args, status: j.status, log: j.log } : null, last: {} }); }
   if (route === 'jobs' && a) { const j = jobs.get(a); if (!j) return send(res, 404, { error: 'unknown job' }); return send(res, 200, { status: j.status, log: j.log.slice(-200), result: j.result }); }
   if (w9.get(res, send, route, a, b, url)) return;
   if (docs[route]) return send(res, 200, docs[route]);
   return send(res, 404, { error: 'unknown route' });
  }
  if (req.method === 'PUT') {
   const chunks = []; let n = 0;
   for await (const ch of req) { n += ch.length; if (n > 16 * 1048576) return send(res, 413, { error: 'body too large' }); chunks.push(ch); }
   if (w9.put(res, send, parts, Buffer.concat(chunks), String(req.headers['content-type'] || '').split(';')[0])) return;
   return send(res, 404, { error: 'unknown route' });
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'method' });
  const data = await body(req);
  if (w9.post(res, send, route, a, data)) return;
  if (route === 'feedback') {
   const list = docs.feedback.comments;
   if (data.action === 'add') {
    const c = data.comment || {};
    if (!c.text || String(c.text).length > 2000) return send(res, 400, { error: 'comment text 1..2000 characters' });
    const n = list.reduce((a2, x) => Math.max(a2, x.n || 0), 0) + 1;
    list.push({ ...c, id: 'c' + n, n, author: data.author, status: 'open', createdAt: c.createdAt || new Date().toISOString() });
    docs.feedback.revision++;
    return send(res, 200, { revision: docs.feedback.revision, id: 'c' + n });
   }
   const c = list.find(x => String(x.id) === String(data.commentId));
   if (!c) return send(res, 404, { error: 'unknown comment' });
   if (data.action === 'resolve') c.status = 'done'; else if (data.action === 'reopen') c.status = 'open'; else if (data.action === 'delete') list.splice(list.indexOf(c), 1); else return send(res, 400, { error: 'bad action' });
   docs.feedback.revision++;
   return send(res, 200, { revision: docs.feedback.revision });
  }
  if (route === 'tracker') return write(res, 'tracker', data.expectedRevision, doc => { if (!doc.screens[data.screen]) return 'unknown screen'; Object.assign(doc.screens[data.screen], data.patch); });
  if (route === 'provenance') return write(res, 'provenance', data.expectedRevision, doc => {
   for (const t of data.targets || [data.target || {}]) {
    const list = t.match ? doc.assets : doc.elements;
    const k = t.match ? 'match' : 'selector';
    let r = list.find(x => x[k] === (t.match || t.selector));
    if (!r) { r = { [k]: t.match || t.selector }; list.unshift(r); }
    Object.assign(r, { provenance: data.provenance, note: data.note, reviewer: data.reviewer, date: new Date().toISOString() });
   }
  });
  if (route === 'overrides') return write(res, 'overrides', data.expectedRevision, doc => { for (const c of data.status || []) { const r = doc.overrides.find(o => o.id === c.id); if (!r) return 'Unknown override record: ' + c.id; if (!['pending', 'requested', 'rejected', 'proposed', 'applied'].includes(c.status)) return 'bad status'; r.status = c.status; if (c.note !== undefined) { if (c.note) r.reason = c.note; else delete r.reason; } } doc.overrides = doc.overrides.filter(o => !(data.remove || []).includes(o.id)); for (const u of data.upsert || []) { const i = doc.overrides.findIndex(o => o.id === u.id); if (i >= 0) doc.overrides[i] = u; else doc.overrides.push(u); } });
  if (route === 'jobs') { const r = startJob(data.type, data.args); if (r.conflict) return send(res, 409, { error: `Job ${r.conflict.id} (${r.conflict.type}) is still running for this project` }); return send(res, 200, { jobId: r.job.id }); }
  // Test hook: bump a revision as if another user saved.
  if (route === 'bump' && docs[a]) { docs[a].revision++; return send(res, 200, { revision: docs[a].revision }); }
  return send(res, 404, { error: 'unknown route' });
 } catch (e) { send(res, 500, { error: e.message }); }
});
server.listen(PORT, '127.0.0.1', () => console.log(`fake live server on http://127.0.0.1:${PORT}/ project ${ID} pid ${process.pid}`));
