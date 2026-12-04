import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { promises as fs, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp, parseCli } from '../server/app.js';
import { parseSpec } from '../src/spec.js';
import { buildCanvasDoc } from '../tux/lib/canvas-doc.mjs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { writeMiniProject, PROJECT_ID } from './fixtures-live/mini-project.mjs';

// Ports of the port brief (4421-4429): 4421 stays free for a manual run; each test file has its own ports.
const PORT = 4422, TEAM_PORT = 4423;
const ID = PROJECT_ID;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'turboui-live-'));
  const proj = path.join(root, 'mini.turboux');
  writeMiniProject(proj);
  return { root, proj, data: path.join(root, 'data') };
}
// Raw request: fetch cannot set a Host header.
function raw(origin, pathname, headers = {}) {
  const u = new URL(origin);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: pathname, headers }, res => { let body = ''; res.on('data', c => (body += c)); res.on('end', () => resolve({ status: res.statusCode, body })); });
    req.on('error', reject); req.end();
  });
}
const ascii = text => /^[\x09\x0a\x0d\x20-\x7e]*$/.test(text);

test('canvas document: plain and live schema, routes as connections, back and global kinds', async () => {
  const { root, proj } = await fixture();
  try {
    const project = JSON.parse(readFileSync(path.join(proj, 'project.json'), 'utf8'));
    const flow = JSON.parse(readFileSync(path.join(proj, 'flow.json'), 'utf8'));
    const states = JSON.parse(readFileSync(path.join(proj, 'states.json'), 'utf8')).states;
    for (const liveField of [false, true]) {
      const doc = buildCanvasDoc({ project, flow, states }, { liveField });
      const spec = parseSpec(JSON.stringify(doc));
      assert.equal(spec.screens.size, 3);
      assert.equal(doc.start, 'home');
      assert.equal(doc.screens.filter(s => s.kind === 'screen').length, 1);
      assert.equal(doc.actions.length, flow.edges.length);
      const shop = doc.screens.find(s => s.id === 'shop'), pop = doc.screens.find(s => s.id === 'pop'), home = doc.screens.find(s => s.id === 'home');
      // Back edge -> screen.back, global edge -> screen.pause, the second back edge -> a control.
      assert.equal(doc.actions.find(a => a.id === shop.back).rules[0].effects[0].screen, 'home');
      assert.equal(doc.actions.find(a => a.id === home.pause).rules[0].effects[0].screen, 'pop');
      assert.equal(pop.controls.length, 1);
      assert.match(pop.controls[0].label, /^\[back\] Done/);
      assert.equal(shop.controls[0].detail, 'Input: A / Space');
      assert.equal(shop.lane, 'Main');
      if (liveField) {
        assert.deepEqual(shop.live, { project: ID, screen: 'shop', defaultState: 'shop.main', states: [{ id: 'shop.main', title: 'Shop' }, { id: 'shop.empty', title: 'Shop, empty' }], pattern: ['tabs', 'tile.grid'] });
        assert.equal(shop.reference.image, `/live/${ID}/thumb/shop.main.png`);
      } else {
        assert.equal(shop.live, undefined);
        assert.equal(shop.reference, undefined);
      }
    }
    // A flow ID that cannot be a schema ID is refused, never renamed.
    assert.throws(() => buildCanvasDoc({ project, flow: { ...flow, screens: [...flow.screens, { id: 'Bad Id', title: 'x' }] }, states }), /not a valid canvas ID/);
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});

test('live service: read and write routes, conflicts, journal, static routes, jobs, MCP', async () => {
  const { root, proj, data } = await fixture();
  const app = await startApp({ port: PORT, dataRoot: data, token: 'test-only-token', seed: false, projects: [proj] });
  let client;
  try {
    const key = (await (await fetch(app.origin + '/api/session')).json()).key;
    const headers = { 'X-TurboUI-Key': key, 'Content-Type': 'application/json' };
    const get = async u => { const r = await fetch(app.origin + '/api/live/' + u, { headers }); return { status: r.status, body: await r.json() }; };
    const post = async (u, body) => { const r = await fetch(app.origin + '/api/live/' + u, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
    const journal = async () => (await fs.readFile(path.join(proj, 'journal.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));

    // Session key on every /api/live/ route.
    assert.equal((await fetch(app.origin + '/api/live/projects')).status, 401);
    assert.equal((await fetch(app.origin + '/api/live/projects', { headers: { 'X-TurboUI-Key': 'wrong' } })).status, 401);
    let r = await get('projects');
    // capabilities: the optional routes of this server (the client reads them instead of a 404 test).
    assert.ok(Array.isArray(r.body[0].capabilities) && r.body[0].capabilities.includes('scene') && r.body[0].capabilities.includes('pulse'));
    assert.deepEqual(r.body.map(({ capabilities, ...x }) => x), [{ id: ID, title: 'Mini live project', screens: 3, states: 4, ids: 2, comments: 1, revision: 0 }]);
    assert.equal((await get('nope/summary')).status, 404);

    r = await get(ID + '/summary');
    assert.equal(r.status, 200);
    const shop = r.body.screens.find(s => s.id === 'shop');
    assert.deepEqual(shop.states.map(s => s.id), ['shop.main', 'shop.empty']);
    assert.equal(shop.defaultState, 'shop.main');
    assert.equal(shop.evidence, 'E0');
    assert.deepEqual(shop.contract, { revision: 1, date: '2026-12-02T00:00:00Z' });
    assert.deepEqual(shop.comments, { open: 1, total: 1 });
    assert.equal(r.body.counts.comments.open, 1);
    assert.equal(r.body.golden.states, 4);

    // Canvas: valid document; saved frame positions of the store win over the seeded layout.
    r = await get(ID + '/canvas');
    parseSpec(JSON.stringify(r.body.working));
    assert.equal(r.body.revision, 0);
    assert.deepEqual(Object.keys(r.body.editor.positions).sort(), ['home', 'pop', 'shop']);
    await app.store.saveProject(ID, 0, { baseline: r.body.working, working: r.body.working, editor: { positions: { shop: { x: 11, y: 22 } }, space: 'frames-v1' } }, 'test');
    r = await get(ID + '/canvas');
    assert.equal(r.body.revision, 1);
    assert.deepEqual(r.body.editor.positions, { shop: { x: 11, y: 22 } });
    parseSpec(JSON.stringify((await get(ID + '/canvas?strict=1')).body.working));

    for (const kind of ['flow', 'states', 'ids', 'provenance', 'rules', 'tracker', 'feedback', 'overrides']) {
      r = await get(ID + '/' + kind);
      assert.equal(r.status, 200, kind);
      assert.equal(r.body.revision, 0, kind);
    }
    assert.equal((await get(ID + '/lint')).body, null);
    r = await get(ID + '/contracts');
    assert.deepEqual(r.body.contracts, [{ screen: 'shop', revisions: [1], latest: { revision: 1, date: '2026-12-02T00:00:00Z' } }]);
    assert.equal((await get(ID + '/contracts/shop')).body.screen, 'shop');
    assert.equal((await get(ID + '/contracts/shop/2')).status, 404);
    const pack = await fetch(app.origin + `/api/live/${ID}/contracts/shop/1?pack=1`, { headers });
    assert.match(await pack.text(), /^# Pack: shop/);
    assert.equal((await get(ID + '/contracts/..%2F..%2Fproject')).status, 400);

    // Tracker: revision check, atomic write, journal line, ASCII file.
    r = await post(ID + '/tracker', { expectedRevision: 0, screen: 'shop', patch: { evidence: 'E2', notes: 'caf\u00e9 checked' }, author: 'Flo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.revision, 1);
    const statusText = await fs.readFile(path.join(proj, 'tracker/status.json'), 'utf8');
    assert.ok(ascii(statusText));
    assert.equal(JSON.parse(statusText).screens.shop.notes, 'caf\u00e9 checked');
    assert.equal(JSON.parse(statusText).screens.shop.game, 'none-known');
    r = await post(ID + '/tracker', { expectedRevision: 0, screen: 'shop', patch: { evidence: 'E3' } });
    assert.equal(r.status, 409);
    assert.equal(await fs.readFile(path.join(proj, 'tracker/status.json'), 'utf8'), statusText);
    assert.equal((await post(ID + '/tracker', { expectedRevision: 1, screen: 'nowhere', patch: { evidence: 'E3' } })).status, 400);
    assert.equal((await post(ID + '/tracker', { expectedRevision: 1, screen: 'shop', patch: { evidence: 'E9' } })).status, 400);
    assert.equal((await post(ID + '/tracker', { expectedRevision: 1, screen: 'shop', patch: { file: '../x' } })).status, 400);
    let lines = await journal();
    assert.equal(lines.length, 1);
    assert.deepEqual(Object.keys(lines[0]), ['date', 'actor', 'op', 'summary']);
    assert.equal(lines[0].actor, 'Flo');
    assert.equal(lines[0].op, 'tracker.patch');
    assert.deepEqual(readdirSync(path.join(proj, 'tracker')).sort(), ['status.json']);

    // Feedback: add (no revision), resolve and reopen, delete; an imported file never changes.
    const imported = await fs.readFile(path.join(proj, 'feedback/2026-12-01-ana-1.json'), 'utf8');
    r = await post(ID + '/feedback', { action: 'add', author: 'Flo', comment: { elementId: 'shop.tabs', idSource: 'map', stateKey: 'shop', text: 'Tabs overlap', screen: 'shop', state: 'shop.main', rect: [1, 2, 30, 4] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const added = r.body.commentId;
    assert.equal(r.body.revision, 1);
    assert.equal((await post(ID + '/feedback', { action: 'add', author: 'Flo', comment: { elementId: 'x', text: 'y'.repeat(2001) } })).status, 400);
    assert.equal((await post(ID + '/feedback', { action: 'add', author: 'Flo', comment: { elementId: 'x', text: 'ok', path: '../../x' } })).status, 400);
    r = await get(ID + '/feedback');
    assert.equal(r.body.comments.length, 2);
    assert.equal(r.body.comments.find(c => c.id === added).editable, true);
    assert.equal((await post(ID + '/feedback', { action: 'resolve', author: 'Flo', commentId: added })).status, 200);
    assert.equal((await post(ID + '/feedback', { action: 'resolve', author: 'Flo', commentId: 'ana-1' })).status, 200);
    r = await get(ID + '/feedback');
    assert.deepEqual(r.body.comments.map(c => c.status).sort(), ['done', 'done']);
    assert.equal(await fs.readFile(path.join(proj, 'feedback/2026-12-01-ana-1.json'), 'utf8'), imported);
    assert.equal((await post(ID + '/feedback', { action: 'reopen', author: 'Flo', commentId: 'ana-1', expectedRevision: 0 })).status, 409);
    assert.equal((await post(ID + '/feedback', { action: 'reopen', author: 'Flo', commentId: 'ana-1' })).status, 200);
    assert.equal((await post(ID + '/feedback', { action: 'delete', author: 'Flo', commentId: added })).status, 200);
    r = await get(ID + '/feedback');
    assert.deepEqual(r.body.comments.map(c => [c.id, c.status]), [['ana-1', 'open']]);
    assert.equal((await get('projects')).body[0].comments, 1);
    const fbDoc = JSON.parse(await fs.readFile(path.join(proj, 'feedback/comments.json'), 'utf8'));
    assert.equal(fbDoc.format, 'turboux-feedback');
    assert.equal(fbDoc.revision, 5);

    // Provenance and overrides.
    r = await post(ID + '/provenance', { expectedRevision: 0, target: { match: 'img/*.svg' }, provenance: 'authored', note: 'drawn by the UI owner', reviewer: 'Flo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await get(ID + '/provenance')).body.assets[0].provenance, 'authored');
    assert.equal((await post(ID + '/provenance', { expectedRevision: 1, target: { match: 'x' }, provenance: 'made-up', reviewer: 'Flo' })).status, 400);
    const record = { target: { id: 'shop.buy' }, screen: 'shop', state: 'shop.main', stateKey: 'shop', css: { translate: '4px 0px', color: '#fff' }, note: 'move right', author: 'Flo' };
    r = await post(ID + '/overrides', { expectedRevision: 0, upsert: [record] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const ovId = r.body.ids[0];
    assert.match(ovId, /^o-[0-9a-f]{8}$/);
    assert.equal((await post(ID + '/overrides', { expectedRevision: 1, upsert: [{ ...record, css: { color: 'red;}body{display:none' } }] })).status, 400);
    assert.equal((await post(ID + '/overrides', { expectedRevision: 0, remove: [ovId] })).status, 409);
    assert.equal((await post(ID + '/overrides', { expectedRevision: 1, remove: ['o-00000000'] })).status, 404);
    r = await get(ID + '/summary');
    assert.equal(r.body.screens.find(s => s.id === 'shop').overrides, 1);
    assert.equal((await post(ID + '/overrides', { expectedRevision: 1, remove: [ovId] })).body.revision, 2);
    assert.equal((await get(ID + '/overrides')).body.records.length, 0);

    // Bounded and validated bodies.
    assert.equal((await post(ID + '/tracker', '{"expectedRevision":1,"pad":"' + 'x'.repeat(300 * 1024) + '"}')).status, 413);
    assert.equal((await post(ID + '/tracker', 'not json')).status, 400);
    assert.equal((await post(ID + '/jobs', { type: 'shell', args: {} })).status, 400);
    assert.equal((await post(ID + '/jobs', { type: 'freeze', args: { screen: '../../etc' } })).status, 400);
    assert.equal((await post(ID + '/jobs', { type: 'export', args: { out: 'C:/x.html' } })).status, 400);
    lines = await journal();
    assert.equal(lines.length, 1 + 5 + 1 + 2);

    // Static routes: play build, its assets, thumbs; no path escape.
    let res = await fetch(app.origin + `/live/${ID}/play/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'self'/);
    const page = await res.text();
    assert.match(page, /<div id="S">/);
    assert.match(page, /id="tux-config"/);
    assert.ok(page.includes('"service":{"base":"/api/live/' + ID + '"}'), 'service base in the config');
    assert.equal((await fetch(app.origin + `/live/${ID}/play`, { redirect: 'manual' })).status, 301);
    res = await fetch(app.origin + `/live/${ID}/play/img/a.svg`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/svg+xml');
    for (const bad of [`/live/${ID}/play/project.json`, `/live/${ID}/play/img/..%2Fproject.json`, `/live/${ID}/play/img/%2E%2E/project.json`, `/live/${ID}/play/img/..%5Cproject.json`,
      `/live/${ID}/thumb/..%2Fproject.png`, `/live/${ID}/share/..%2Fproject.json`, `/live/${ID}/report/../project.json`, `/live/${ID}/report/secret.html`, '/live/other/play/']) {
      assert.equal((await fetch(app.origin + bad)).status, 404, bad);
    }
    res = await fetch(app.origin + `/live/${ID}/thumb/shop.main.png`);
    assert.equal(res.headers.get('content-type'), 'image/png');
    res = await fetch(app.origin + `/live/${ID}/thumb/shop.main.png?w=96`);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    const jpg = Buffer.from(await res.arrayBuffer());
    assert.equal(jpg[0], 0xff); assert.equal(jpg[1], 0xd8);
    assert.equal((await fetch(app.origin + `/live/${ID}/thumb/shop.main.png?w=97`)).status, 400);
    // A source change gives a new build.
    await fs.writeFile(path.join(proj, 'styles/01_base.css'), '#S{background:#456}\n');
    assert.match(await (await fetch(app.origin + `/live/${ID}/play/`)).text(), /#456/);

    // Jobs: one per project at a time, log and result, report served.
    r = await post(ID + '/jobs', { type: 'flow', args: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const jobId = r.body.jobId;
    assert.equal((await post(ID + '/jobs', { type: 'tracker', args: {} })).status, 409);
    let job;
    for (let i = 0; i < 200; i++) { job = (await get(`${ID}/jobs/${jobId}`)).body; if (job.status !== 'running') break; await sleep(100); }
    assert.equal(job.status, 'done', JSON.stringify(job));
    assert.ok(job.log.some(l => /flow: 3 screens/.test(l)), job.log.join('\n'));
    assert.equal(job.result.report, `/live/${ID}/report/flow.html`);
    res = await fetch(app.origin + job.result.report);
    assert.equal(res.status, 200);
    assert.equal((await get(ID + '/summary')).body.jobs.last.flow.status, 'done');
    assert.equal((await get(`${ID}/jobs/job-unknown`)).status, 404);

    // MCP: the live tools next to the existing ones.
    client = new Client({ name: 'TurboUX live check', version: '0.1.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(app.origin + '/mcp'), { requestInit: { headers: { Authorization: 'Bearer test-only-token' } } }));
    const names = (await client.listTools()).tools.map(t => t.name);
    for (const n of ['turboui_inspect', 'turboux_live_inspect', 'turboux_live_feedback', 'turboux_live_update', 'turboux_live_job']) assert.ok(names.includes(n), n);
    let out = await client.callTool({ name: 'turboux_live_inspect', arguments: { project: ID, kind: 'summary', limit: 2 } });
    assert.ok(!out.isError, JSON.stringify(out));
    assert.equal(out.structuredContent.data.screens.items.length, 2);
    assert.equal(out.structuredContent.data.screens.has_more, true);
    out = await client.callTool({ name: 'turboux_live_inspect', arguments: { project: ID, kind: 'states', screen: 'shop' } });
    assert.deepEqual(out.structuredContent.data.items.map(s => s.id), ['shop.main', 'shop.empty']);
    out = await client.callTool({ name: 'turboux_live_inspect', arguments: { project: ID, kind: 'pack', screen: 'shop' } });
    assert.match(out.structuredContent.data.text, /Pack: shop/);
    out = await client.callTool({ name: 'turboux_live_inspect', arguments: { project: '*' } });
    assert.equal(out.structuredContent.data[0].id, ID);
    out = await client.callTool({ name: 'turboux_live_update', arguments: { project: ID, target: 'tracker', expectedRevision: 0, data: { screen: 'home', patch: { evidence: 'E2' } } } });
    assert.equal(out.isError, true);
    assert.match(out.content[0].text, /Revision conflict/);
    out = await client.callTool({ name: 'turboux_live_update', arguments: { project: ID, target: 'tracker', expectedRevision: 1, data: { screen: 'home', patch: { evidence: 'E2' } } } });
    assert.ok(!out.isError, JSON.stringify(out));
    out = await client.callTool({ name: 'turboux_live_feedback', arguments: { project: ID, action: 'add', author: 'agent', comment: { elementId: 'shop.buy', text: 'Label is cut' } } });
    assert.ok(!out.isError, JSON.stringify(out));
    out = await client.callTool({ name: 'turboux_live_job', arguments: { project: ID, action: 'status' } });
    assert.equal(out.structuredContent.data.last.flow.status, 'done');
    assert.equal((await journal()).at(-1).actor, 'agent');
  } finally {
    if (client) await client.close();
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('host modes: default loopback checks, opt-in team host, CLI arguments', async () => {
  const { root, proj, data } = await fixture();
  let app;
  try {
    assert.deepEqual(parseCli(['--project', 'a', '--project=b', '--port', '4429', '--host', 'pc.local']), { projects: [path.resolve('a'), path.resolve('b')], port: 4429, host: 'pc.local' });
    assert.deepEqual(parseCli(['--no-demo']), { noDemo: true });
    assert.throws(() => parseCli(['--port', 'x']), /port/);
    assert.throws(() => parseCli(['--eval', 'x']), /Unknown argument/);
    await assert.rejects(startApp({ port: TEAM_PORT, dataRoot: data, seed: false, host: '0.0.0.0', projects: [proj] }), /wildcard/);

    app = await startApp({ port: PORT, dataRoot: data, token: 't', seed: false, projects: [proj] });
    assert.equal(app.origin, `http://127.0.0.1:${PORT}`);
    assert.equal((await raw(app.origin, '/api/session', { Host: `evil.example:${PORT}` })).status, 403);
    assert.equal((await raw(app.origin, `/live/${ID}/play/`, { Host: `evil.example:${PORT}` })).status, 403);
    assert.equal((await raw(app.origin, '/api/session', { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await raw(app.origin, `/live/${ID}/play/`)).status, 200);
    await app.close(); app = null;

    // Team mode: the given host passes the Host check, loopback names do not; the key is still required.
    app = await startApp({ port: TEAM_PORT, dataRoot: data, token: 't', seed: false, host: 'localhost', projects: [proj] });
    assert.equal(app.origin, `http://localhost:${TEAM_PORT}`);
    assert.equal((await raw(app.origin, '/api/session', { Host: `localhost:${TEAM_PORT}` })).status, 200);
    assert.equal((await raw(app.origin, '/api/session', { Host: `127.0.0.1:${TEAM_PORT}` })).status, 403);
    assert.equal((await raw(app.origin, '/api/live/projects', { Host: `localhost:${TEAM_PORT}` })).status, 401);
    const key = JSON.parse((await raw(app.origin, '/api/session', { Host: `localhost:${TEAM_PORT}` })).body).key;
    assert.equal((await raw(app.origin, '/api/live/projects', { Host: `localhost:${TEAM_PORT}`, 'X-TurboUI-Key': key })).status, 200);
    // The new header name, and the new name before the old one when a client sends both.
    assert.equal((await raw(app.origin, '/api/live/projects', { Host: `localhost:${TEAM_PORT}`, 'X-TurboUX-Key': key })).status, 200);
    assert.equal((await raw(app.origin, '/api/live/projects', { Host: `localhost:${TEAM_PORT}`, 'X-TurboUX-Key': 'wrong', 'X-TurboUI-Key': key })).status, 401);
  } finally {
    if (app) await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
