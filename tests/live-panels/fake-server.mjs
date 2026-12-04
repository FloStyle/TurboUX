// Fake live service for the panel harness: the routes of spec section 4, read from a real project
// folder, with every write kept in memory. The project folder is never written. The fixtures and the
// answers that the panels read come from fake-data.ts, typed against the generated contract types.
//   node tests/live-panels/fake-server.mjs [--project <dir>] [--port 4441] [--fixtures] [--fail-jobs] [--sync-conflict] [--proxy http://127.0.0.1:4442]
import { createServer } from 'node:http';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wave9 } from './fake-wave9.mjs';
import * as F from './fake-data.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOL = resolve(HERE, '..', '..');
const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : dflt; };
const PROJ = resolve(arg('project', join(TOOL, 'examples', 'live-demo')));
const PORT = Number(arg('port', 4441));
const KEY = 'fake-session-key';
const FIXTURES = process.argv.includes('--fixtures');
const readJson = f => JSON.parse(readFileSync(f, 'utf8'));
const project = readJson(join(PROJ, 'project.json'));
const ID = project.id;

// In-memory documents, each with a revision.
const docs = {
 flow: { ...readJson(join(PROJ, 'flow.json')), revision: 1 },
 states: { ...readJson(join(PROJ, 'states.json')), revision: 1 },
 tracker: { ...readJson(join(PROJ, 'tracker', 'status.json')), revision: 3 },
 provenance: { ...readJson(join(PROJ, 'provenance.json')), revision: 2 },
 feedback: { format: 'turboux-feedback', version: 1, project: ID, revision: 1, comments: [], skippedFiles: [] },
 overrides: { version: 1, revision: 1, records: [] },
 ids: { revision: 1, files: Object.fromEntries(readdirSync(join(PROJ, 'ids')).filter(f => f.endsWith('.json')).map(f => [f, readJson(join(PROJ, 'ids', f))])) },
};
const w9 = wave9({ PROJ, ID, docs });
// Lint: the findings of the lint engine on the project, plus the double-navigation fixtures.
let lint = null;
if (existsSync(join(PROJ, 'golden', 'index.json'))) {
 const { lintProject } = await import('../../tux/lib/lint-engine.mjs');
 const r = await lintProject({ projectDir: PROJ, goldenDir: join(PROJ, 'golden') });
 lint = { format: 'turboux-lint', version: 1, date: '2026-12-04T09:00:00Z', project: ID, summary: r.summary, findings: [...r.findings, ...(FIXTURES ? F.fixtureFindings() : [])] };
}
const contracts = FIXTURES ? F.fixtureContracts() : new Map();
const contractList = () => [...contracts].map(([screen, revs]) => ({ screen, revisions: revs.map(c => c.revision), latest: { revision: revs[revs.length - 1].revision, date: revs[revs.length - 1].date } }));
if (FIXTURES) {
 docs.feedback.comments.push(...F.fixtureComments(Date.parse('2026-12-03T17:00:00Z')));
 docs.overrides.records.push(...F.fixtureOverrides());
}
const stateTitles = new Map(docs.states.states.map(s => [s.id, s.title]));
let review = null;
const summary = () => F.buildSummary({
 id: ID, title: project.title, flow: docs.flow, stateTitles, tracker: docs.tracker, comments: docs.feedback.comments, findings: lint ? lint.findings : [],
 contracts: new Map(contractList().map(c => [c.screen, c.latest])), overrides: docs.overrides.records, review, source: w9.source,
 revisions: { feedback: docs.feedback.revision, provenance: docs.provenance.revision, tracker: docs.tracker.revision, overrides: docs.overrides.revision },
 revision: Object.values(w9.revisions()).reduce((a, b) => a + b, 0),
});

// Jobs: a few seconds of log lines, one job at a time.
const jobs = new Map();
let jobSeq = 0;
function startJob(type, args) {
 for (const j of jobs.values()) if (j.status === 'running') return { conflict: j };
 const id = 'job-' + (++jobSeq);
 const job = { id, type, args, status: 'running', log: ['tux ' + type + ' ' + JSON.stringify(args || {})], result: null, started: new Date().toISOString() };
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
   if (type === 'tracker') {
    const prov = docs.provenance;
    review = [...prov.assets.map(a => ({ key: 'asset:' + a.match, kind: 'asset', match: a.match, provenance: a.provenance ?? null, screens: ['collection', 'menu'] })), ...prov.elements.map(e => ({ key: 'element:' + e.selector, kind: 'element', match: e.selector, provenance: e.provenance ?? null, screens: ['menu'] }))];
    job.result = { exitCode: 0, report: `/live/${ID}/report/tracker.html`, review };
   } else job.result = F.jobResult(type, ID, { lite: !!(args && args.lite) });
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
 send(res, 200, { revision: doc.revision, summary: kind });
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
  if (p === '/assets/vendor/react-assets.js') return sendFile(res, join(TOOL, 'assets', 'vendor', 'react-assets.js'), req.method);
  if (p.startsWith('/src/')) { const f = p.slice(5); if (!safe(f)) return send(res, 400, { error: 'bad path' }); return sendFile(res, join(TOOL, 'src', f), req.method); }
  // --proxy <origin>: the harness talks to the real service. The Host header is the one of
  // the service, so its loopback Host check passes; the browser never sees another origin.
  if (PROXY && (p === '/api/session' || p.startsWith('/api/live/') || p.startsWith('/live/'))) return proxy(req, res);
  if (p === '/api/session') return send(res, 200, { key: KEY });
  let m = /^\/live\/([^/]+)\/thumb\/([^/]+)\.png$/.exec(p);
  if (m) { if (!safe(m[2])) return send(res, 400, {}); return sendFile(res, join(PROJ, 'golden', m[2] + '.png'), req.method); }
  m = /^\/live\/([^/]+)\/report\/[a-z/.-]+$/.exec(p);
  if (m) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end('<!doctype html><title>fake report</title>fake report'); }
  m = /^\/live\/([^/]+)\/share\/([^/]+)$/.exec(p);
  if (m) { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><title>fake export</title>fake export ' + m[2]); }
  if (w9.statics(res, p, sendFile, req.method)) return;
  if (!p.startsWith('/api/live/')) return send(res, 404, { error: 'not found' });
  if ((req.headers['x-turboux-key'] ?? req.headers['x-turboui-key']) !== KEY) return send(res, 401, { error: 'session key required' });
  if (p === '/api/live/projects') return send(res, 200, [{ id: ID, title: project.title, screens: docs.flow.screens.length, states: docs.states.states.length, ids: 0, comments: docs.feedback.comments.length, revision: 1, capabilities: summary().capabilities }]);
  const parts = p.slice('/api/live/'.length).split('/');
  if (parts[0] !== ID) return send(res, 404, { error: 'unknown project' });
  const [, route, a, b] = parts;
  if (req.method === 'GET') {
   if (route === 'summary') return send(res, 200, summary());
   if (route === 'lint') return send(res, 200, lint);
   if (route === 'contracts') {
    if (!a) return send(res, 200, { contracts: contractList() });
    const revs = contracts.get(a);
    if (!revs) return send(res, 404, { error: 'No contract for ' + a + ': freeze the screen first' });
    const c = b ? revs.find(x => x.revision === Number(b)) : revs[revs.length - 1];
    if (!c) return send(res, 404, { error: 'no revision ' + b });
    if (url.searchParams.get('pack') === '1') { res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' }); return res.end(F.fixturePack(a, c.revision)); }
    return send(res, 200, c);
   }
   if (route === 'jobs' && !a) { const j = [...jobs.values()].find(x => x.status === 'running'); return send(res, 200, { running: j ? { jobId: j.id, type: j.type, args: j.args, status: j.status, log: j.log, started: j.started } : null, last: {} }); }
   if (route === 'jobs' && a) { const j = jobs.get(a); if (!j) return send(res, 404, { error: 'unknown job' }); return send(res, 200, { jobId: j.id, project: ID, type: j.type, args: j.args, status: j.status, started: j.started, finished: null, lines: j.log.length, log: j.log.slice(-200), result: j.result }); }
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
    list.push({ ...c, id: 'c' + n, editable: true, n, author: data.author, status: 'open', createdAt: new Date().toISOString() });
    docs.feedback.revision++;
    return send(res, 200, { revision: docs.feedback.revision, commentId: 'c' + n, summary: 'add' });
   }
   const c = list.find(x => String(x.id) === String(data.commentId));
   if (!c) return send(res, 404, { error: 'unknown comment' });
   if (data.action === 'resolve') c.status = 'done'; else if (data.action === 'reopen') c.status = 'open'; else if (data.action === 'delete') list.splice(list.indexOf(c), 1); else return send(res, 400, { error: 'bad action' });
   docs.feedback.revision++;
   return send(res, 200, { revision: docs.feedback.revision, summary: data.action });
  }
  if (route === 'tracker') return write(res, 'tracker', data.expectedRevision, doc => { if (!doc.screens[data.screen]) return 'unknown screen'; Object.assign(doc.screens[data.screen], data.patch); });
  if (route === 'provenance') return write(res, 'provenance', data.expectedRevision, doc => {
   for (const t of data.targets || [data.target || {}]) {
    const list = t.match ? doc.assets : doc.elements;
    const k = t.match ? 'match' : 'selector';
    let r = list.find(x => x[k] === (t.match || t.selector));
    if (!r) { r = { [k]: t.match || t.selector }; list.unshift(r); }
    Object.assign(r, { provenance: data.provenance, note: data.note, reviewer: data.reviewer, reviewedAt: new Date().toISOString() });
   }
  });
  if (route === 'overrides') return write(res, 'overrides', data.expectedRevision, doc => { for (const c of data.status || []) { const r = doc.records.find(o => o.id === c.id); if (!r) return 'Unknown override record: ' + c.id; if (!['pending', 'requested', 'rejected', 'proposed', 'applied'].includes(c.status)) return 'bad status'; r.status = c.status; if (c.note !== undefined) { if (c.note) r.reason = c.note; else delete r.reason; } } doc.records = doc.records.filter(o => !(data.remove || []).includes(o.id)); for (const u of data.upsert || []) { const i = doc.records.findIndex(o => o.id === u.id); if (i >= 0) doc.records[i] = u; else doc.records.push(u); } });
  if (route === 'jobs') { const r = startJob(data.type, data.args); if (r.conflict) return send(res, 409, { error: `Job ${r.conflict.id} (${r.conflict.type}) is still running for this project` }); return send(res, 200, { jobId: r.job.id, status: 'running' }); }
  // Test hook: bump a revision as if another user saved.
  if (route === 'bump' && docs[a]) { docs[a].revision++; return send(res, 200, { revision: docs[a].revision }); }
  if (route === 'bump' && w9.all[a]) { w9.all[a].revision++; return send(res, 200, { revision: w9.all[a].revision }); }
  return send(res, 404, { error: 'unknown route' });
 } catch (e) { send(res, 500, { error: e.message }); }
});
server.listen(PORT, '127.0.0.1', () => console.log(`fake live server on http://127.0.0.1:${PORT}/ project ${ID} pid ${process.pid}`));
