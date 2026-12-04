// Live service routes of the gap-closing wave (live-contract.md 9.13): tokens, components, bindings,
// decisions, screen spec, concepts, intake, presence and pulse, Unreal index search, bulk
// provenance, override status, the new jobs and the MCP additions.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { promises as fs, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../server/app.js';
import { planJob, createJobs } from '../server/live-jobs.js';
import { validateRecord } from '../tux/lib/overrides.mjs';
import { encodePng } from '../tux/lib/golden-png.mjs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { writeMiniProject, PROJECT_ID } from './fixtures-live/mini-project.mjs';
import { writeWaveData, writeGameTree, writeStubTool } from './fixtures-live/wave-data.mjs';

// Ports of the port brief (4421-4429; browser job ports 8961-8969 and 9521-9529). Each test file has its own.
const PORT = 4424, TEAM_PORT = 4427;
const ID = PROJECT_ID;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PNG = encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 200) });
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);

async function fixture({ game = true } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'turboui-wave-'));
  const proj = path.join(root, 'mini.turboux');
  writeMiniProject(proj);
  writeWaveData(proj, { game: game ? writeGameTree(path.join(root, 'game')) : undefined });
  return { root, proj, data: path.join(root, 'data') };
}
function raw(origin, pathname, { method = 'GET', headers = {}, body } = {}) {
  const u = new URL(origin);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: pathname, method, headers }, res => { const c = []; res.on('data', d => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c).toString('utf8') })); });
    req.on('error', reject); req.end(body);
  });
}
async function client(app) {
  const key = (await (await fetch(app.origin + '/api/session')).json()).key;
  const headers = { 'X-TurboUI-Key': key, 'Content-Type': 'application/json' };
  const get = async u => { const r = await fetch(app.origin + '/api/live/' + u, { headers }); return { status: r.status, body: await r.json() }; };
  const post = async (u, body) => { const r = await fetch(app.origin + '/api/live/' + u, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const put = async (u, bytes, type) => { const r = await fetch(app.origin + '/api/live/' + u, { method: 'PUT', headers: { 'X-TurboUI-Key': key, 'Content-Type': type }, body: bytes }); return { status: r.status, body: await r.json() }; };
  const job = async jobId => { let j; for (let i = 0; i < 300; i++) { j = (await get(`${ID}/jobs/${jobId}`)).body; if (j.status !== 'running') break; await sleep(100); } return j; };
  return { key, headers, get, post, put, job };
}
const journal = async proj => (await fs.readFile(path.join(proj, 'journal.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
const asciiOnly = t => /^[\x09\x0a\x0d\x20-\x7e]*$/.test(t);

test('wave routes: tokens, components, bindings, decisions, spec', async () => {
  const { root, proj, data } = await fixture();
  const app = await startApp({ port: PORT, dataRoot: data, token: 't', seed: false, projects: [proj] });
  try {
    const { get, post, job } = await client(app);
    // Session key on the new routes.
    for (const u of ['tokens', 'components', 'bindings', 'decisions', 'spec/shop', 'concepts', 'intake', 'pulse', 'unreal-index?query=W']) assert.equal((await fetch(`${app.origin}/api/live/${ID}/${u}`)).status, 401, u);

    // Tokens: read, rename (journal, ASCII), 409, 400, 404, duplicate name.
    let r = await get(ID + '/tokens');
    assert.equal(r.status, 200);
    assert.equal(r.body.revision, 0);
    assert.deepEqual(r.body.groups.color.map(t => t.name), ['color.blue.1', 'color.blue.2']);
    r = await post(ID + '/tokens', { expectedRevision: 0, from: 'color.blue.1', to: 'color.brand', author: 'Flo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.revision, 1);
    const tok = JSON.parse(await fs.readFile(path.join(proj, 'tokens/tokens.json'), 'utf8'));
    assert.equal(tok.groups.color[0].name, 'color.brand');
    assert.equal(tok.near[0].a, 'color.brand');
    assert.equal((await post(ID + '/tokens', { expectedRevision: 0, from: 'color.brand', to: 'color.x' })).status, 409);
    assert.equal((await post(ID + '/tokens', { expectedRevision: 1, from: 'color.brand', to: 'Bad Name' })).status, 400);
    assert.equal((await post(ID + '/tokens', { expectedRevision: 1, from: 'nope', to: 'color.y' })).status, 404);
    assert.equal((await post(ID + '/tokens', { expectedRevision: 1, from: 'color.brand', to: 'size.1' })).status, 409);
    assert.equal((await post(ID + '/tokens', { expectedRevision: 1, from: 'color.brand', to: 'color.z', path: '../x' })).status, 400);
    let lines = await journal(proj);
    assert.deepEqual(lines.map(l => l.op), ['tokens.rename']);
    assert.equal(lines[0].actor, 'Flo');

    // Components and their templates (text, never a page).
    r = await get(ID + '/components');
    assert.equal(r.body.components[0].templateUrl, `/live/${ID}/template/button.html`);
    assert.equal(r.body.components[1].templateUrl, null);
    let res = await fetch(app.origin + r.body.components[0].templateUrl);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(await res.text(), /<button class="buy">/);
    for (const bad of [`/live/${ID}/template/..%2Fcomponents.html`, `/live/${ID}/template/..%2F..%2Fproject.html`, `/live/${ID}/template/nope.html`]) assert.equal((await fetch(app.origin + bad)).status, 404, bad);

    // Bindings: no index yet, then the unreal-index job, then found / missing / ambiguous.
    r = await get(ID + '/bindings');
    assert.equal(r.body.index.present, false);
    assert.equal(r.body.resolved.screens.shop.widget.status, 'no-index');
    r = await post(ID + '/jobs', { type: 'unreal-index', args: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let j = await job(r.body.jobId);
    assert.equal(j.status, 'done', j.log.join('\n'));
    assert.equal(j.result.api, `/api/live/${ID}/bindings`);
    assert.ok(j.result.index.bytes > 0);
    r = await get(ID + '/bindings');
    assert.equal(r.body.index.present, true);
    const shop = r.body.resolved.screens.shop;
    assert.equal(shop.widget.status, 'found');
    assert.equal(shop.widget.path, 'Content/UI/Shop/WBP_Shop.uasset');
    assert.equal(shop.class.status, 'found');
    assert.equal(r.body.resolved.screens.home.widget.status, 'missing');
    assert.equal(r.body.entryStatus.screens.home, 'missing');
    const buy = r.body.resolved.elements['shop.buy'];
    assert.equal(buy.asset.status, 'ambiguous');
    assert.equal(buy.asset.candidates.length, 2);
    assert.equal(buy.widget, undefined, 'a widget inside a blueprint is not a file');
    assert.equal(r.body.entryStatus.elements['shop.buy'], 'ambiguous');
    assert.equal(r.body.resolved.native.home[0].status, 'found');
    assert.deepEqual(r.body.coverage.shop, { ids: 2, bound: 1, screen: true, missing: [] });
    assert.deepEqual(r.body.coverage.home.missing, ['WBP_Gone']);
    // Unreal index name search: at most 50 results, prefix first.
    r = await get(ID + '/unreal-index?query=wbp');
    assert.equal(r.body.index, true);
    assert.deepEqual(r.body.items.map(x => x.name).sort(), ['WBP_Dup', 'WBP_Dup', 'WBP_Home', 'WBP_Shop']);
    assert.equal((await get(ID + '/unreal-index?query=' + 'x'.repeat(121))).status, 400);
    r = await get(ID + '/unreal-index?query=shop&kind=class');
    assert.deepEqual(r.body.items.map(x => x.name), ['UShopWidget']);
    assert.equal((await get(ID + '/unreal-index?query=x&kind=file')).status, 400);
    // Bindings write: patch semantics, null removes, revision check, validation.
    r = await post(ID + '/bindings', { expectedRevision: 0, elements: { 'shop.tabs': { widget: 'Tabs', verdict: 'EXTEND' } }, screens: { home: null }, author: 'Flo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const bdoc = JSON.parse(await fs.readFile(path.join(proj, 'bindings/unreal.json'), 'utf8'));
    assert.equal(bdoc.revision, 1);
    assert.equal(bdoc.home, undefined);
    assert.equal(bdoc.screens.home, undefined);
    assert.equal(bdoc.elements['shop.tabs'].verdict, 'EXTEND');
    assert.equal(bdoc.format, 'turboux-bindings');
    assert.equal((await post(ID + '/bindings', { expectedRevision: 0, elements: { 'shop.tabs': null } })).status, 409);
    assert.equal((await post(ID + '/bindings', { expectedRevision: 1, elements: { 'shop.tabs': { verdict: 'MAYBE' } } })).status, 400);
    assert.equal((await post(ID + '/bindings', { expectedRevision: 1, elements: { 'bad id!': {} } })).status, 400);
    assert.equal((await post(ID + '/bindings', { expectedRevision: 1, screens: { nowhere: { widget: 'X' } } })).status, 400);
    assert.equal((await post(ID + '/bindings', { expectedRevision: 1, elements: { 'shop.tabs': { file: 'C:/x' } } })).status, 400);
    assert.equal((await post(ID + '/bindings', { expectedRevision: 1 })).status, 400);

    // Decisions.
    r = await post(ID + '/decisions', { expectedRevision: 0, set: { 'grid.edge|shop': { decision: 'exception', reason: 'by design' }, 'tabs.axis|x1': { decision: 'fix' } }, author: 'Flo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await get(ID + '/decisions');
    assert.equal(r.body.decisions['grid.edge|shop'].owner, 'Flo');
    assert.equal(r.body.revision, 1);
    assert.equal((await post(ID + '/decisions', { expectedRevision: 0, set: { a: null } })).status, 409);
    assert.equal((await post(ID + '/decisions', { expectedRevision: 1, set: { a: { decision: 'ignore' } } })).status, 400);
    assert.equal((await post(ID + '/decisions', { expectedRevision: 1, set: {} })).status, 400);
    assert.equal((await post(ID + '/decisions', { expectedRevision: 1, set: 'x' })).status, 400);
    r = await post(ID + '/decisions', { expectedRevision: 1, remove: ['tabs.axis|x1'] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(Object.keys((await get(ID + '/decisions')).body.decisions).length, 1);

    // Screen spec.
    r = await get(ID + '/spec/shop');
    assert.deepEqual([r.body.exists, r.body.revision, r.body.intents.length], [false, 0, 0]);
    const spec = { data: [{ field: 'items', type: 'list', owner: 'store', read: 'GetItems', event: 'OnItems' }], intents: [{ id: 'buy', label: 'Buy', pad: 'A', key: 'Space', states: ['shop.main'] }], focus: { onOpen: 'shop.buy', afterBack: 'shop.tabs' }, dependencies: ['wallet'], reviewer: 'Flo' };
    r = await post(ID + '/spec/shop', { expectedRevision: 0, spec, author: 'Flo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await get(ID + '/spec/shop');
    assert.equal(r.body.revision, 1);
    assert.equal(r.body.intents[0].source, 'authored');
    assert.equal(r.body.focus.onOpen, 'shop.buy');
    assert.equal((await post(ID + '/spec/shop', { expectedRevision: 0, spec })).status, 409);
    assert.equal((await post(ID + '/spec/shop', { expectedRevision: 1, spec: { ...spec, intents: [{ id: 'x', states: ['home.main'] }] } })).status, 400);
    assert.equal((await post(ID + '/spec/shop', { expectedRevision: 1, spec: { ...spec, script: 'x' } })).status, 400);
    assert.equal((await post(ID + '/spec/nowhere', { expectedRevision: 0, spec })).status, 400);
    assert.equal((await post(ID + '/spec/..%2F..%2Fx', { expectedRevision: 0, spec })).status, 400);
    assert.equal((await get(ID + '/spec/..%2Fproject')).status, 400);
    r = await post(ID + '/spec/home', { expectedRevision: 0, spec: { reviewer: 'Flo' } });
    // A screen with a spec and no contract is not a contract.
    assert.deepEqual((await get(ID + '/contracts')).body.contracts.map(c => c.screen), ['shop']);

    // Summary: per screen coverage, concepts, spec, decisions; project counts.
    r = await get(ID + '/summary');
    const s = r.body.screens.find(x => x.id === 'shop');
    assert.deepEqual(s.bindings, { ids: 2, bound: 2, screen: true, missing: [] });
    assert.equal(s.spec, true);
    assert.equal(s.decisions, 1);
    assert.deepEqual(s.concepts, { open: 0, total: 0 });
    assert.deepEqual(r.body.counts.tokens, { total: 3, groups: { color: 2, fontSize: 1 }, near: 1 });
    assert.deepEqual(r.body.counts.components, { total: 2, mapped: 1, candidate: 1 });
    assert.equal(r.body.screens.find(x => x.id === 'pop').spec, false);

    lines = await journal(proj);
    for (const l of lines) assert.deepEqual(Object.keys(l), ['date', 'actor', 'op', 'summary']);
    for (const f of ['tokens/tokens.json', 'bindings/unreal.json', 'rules/decisions.json', 'screens/shop/screen.json']) assert.ok(asciiOnly(await fs.readFile(path.join(proj, f), 'utf8')), f);
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('wave routes: concepts, intake sandbox, presence and pulse, bulk provenance, override status', async () => {
  const { root, proj, data } = await fixture();
  const app = await startApp({ port: PORT, dataRoot: data, token: 't', seed: false, projects: [proj] });
  try {
    const { get, post, put } = await client(app);

    // Concepts: JSON part, then the picture with a magic-byte check.
    let r = await post(ID + '/concepts', { screen: 'shop', state: 'shop.main', title: 'Artist pass', author: 'Ana' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const cid = r.body.id;
    assert.match(cid, /^c-[0-9a-f]{8}$/);
    assert.equal(r.body.revision, 1);
    const up = `${ID}/concepts/shop/${cid}/image`;
    assert.equal((await put(up + '?expectedRevision=1', JPG, 'image/png')).status, 415, 'type and bytes disagree');
    assert.equal((await put(up + '?expectedRevision=1', Buffer.from('<svg onload=alert(1)>'), 'image/png')).status, 415, 'not a picture');
    assert.equal((await put(up + '?expectedRevision=1', Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(20)]), 'image/gif')).status, 415);
    assert.equal((await put(up + '?expectedRevision=0', PNG, 'image/png')).status, 409);
    assert.equal((await put(up + '?expectedRevision=x', PNG, 'image/png')).status, 400);
    r = await put(up + '?expectedRevision=1&author=Ana', PNG, 'image/png');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.revision, 2);
    r = await put(up + '?expectedRevision=2', JPG, 'image/jpeg');
    assert.equal(r.status, 200);
    assert.ok(!existsSync(path.join(proj, 'concepts/shop', cid, 'image.png')), 'the other picture is removed');
    // Size limit: 16 MB.
    const big = Buffer.concat([PNG, Buffer.alloc(16 * 1024 * 1024)]);
    assert.equal((await put(up + '?expectedRevision=3', big, 'image/png')).status, 413);
    assert.equal((await put(`${ID}/concepts/shop/c-00000000/image?expectedRevision=0`, PNG, 'image/png')).status, 404);
    assert.equal((await put(`${ID}/concepts/shop/..%2F..%2Fx/image?expectedRevision=0`, PNG, 'image/png')).status, 400);
    r = await get(ID + '/concepts/shop');
    assert.equal(r.body.concepts.length, 1);
    const c = r.body.concepts[0];
    assert.equal(c.image, 'image.jpg');
    assert.equal(c.imageUrl, `/live/${ID}/concept/shop/${cid}/image.jpg`);
    assert.equal(c.provenance, 'authored');
    let res = await fetch(app.origin + c.imageUrl);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    for (const bad of [`/live/${ID}/concept/shop/${cid}/concept.json`, `/live/${ID}/concept/shop/${cid}/..%2Fconcept.json`, `/live/${ID}/concept/..%2F..%2Fproject/x/image.png`]) assert.equal((await fetch(app.origin + bad)).status, 404, bad);
    // Layers (scene document), status, revision, limits.
    const layers = { format: 'turboui-scene', version: 1, nodes: [{ id: 'f', type: 'frame', children: [{ id: 'l1', type: 'rect', box: { x: 0, y: 0, width: 10, height: 10 } }] }] };
    r = await post(ID + '/concepts', { expectedRevision: 3, screen: 'shop', id: cid, layers, status: 'applied' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await get(ID + '/concepts')).body.concepts[0].layersUrl, `/live/${ID}/concept/shop/${cid}/layers.json`);
    assert.equal((await fetch(`${app.origin}/live/${ID}/concept/shop/${cid}/layers.json`)).headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal((await post(ID + '/concepts', { expectedRevision: 3, screen: 'shop', id: cid, status: 'open' })).status, 409);
    assert.equal((await post(ID + '/concepts', { expectedRevision: 4, screen: 'shop', id: cid, layers: { nodes: 'x' } })).status, 400);
    assert.equal((await post(ID + '/concepts', { expectedRevision: 4, screen: 'shop', id: cid, status: 'done' })).status, 400);
    assert.equal((await post(ID + '/concepts', { screen: 'shop', state: 'home.main', title: 'x' })).status, 400);
    assert.equal((await post(ID + '/concepts', { screen: 'shop', title: 'x', image: '../../x.png' })).status, 400);
    const bigLayers = JSON.stringify({ screen: 'shop', title: 'x', layers: { format: 'turboui-scene', nodes: [], pad: 'x'.repeat(2 * 1024 * 1024) } });
    assert.equal((await post(ID + '/concepts', bigLayers)).status, 413);
    assert.equal((await post(ID + '/tracker', JSON.stringify({ pad: 'x'.repeat(300 * 1024) }))).status, 413, 'other bodies keep 256 KB');

    // Intake: stored as bytes, served only in the sandbox, nothing else of the project.
    const page = Buffer.from('<!doctype html><html><body><script>fetch("/api/session")</script>caf\u00e9</body></html>', 'utf8');
    r = await put(`${ID}/intake/colleague-1/page?expectedRevision=0&author=Ana`, page, 'text/html');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(readFileSync(path.join(proj, 'intake/colleague-1/page.html')), page);
    assert.equal((await put(`${ID}/intake/colleague-1/page?expectedRevision=0`, page, 'text/html')).status, 409);
    assert.equal((await put(`${ID}/intake/Bad_Name/page?expectedRevision=0`, page, 'text/html')).status, 400);
    // Without a revision in the query the upload replaces the page (no check).
    assert.equal((await put(`${ID}/intake/colleague-1/page?author=Ana`, page, 'text/html')).body.revision, 2);
    assert.equal((await put(`${ID}/intake/x/page?expectedRevision=0`, page, 'application/json')).status, 415);
    assert.equal((await put(`${ID}/intake/x/page?expectedRevision=0`, Buffer.alloc(16 * 1024 * 1024 + 1, 32), 'text/html')).status, 413);
    assert.ok(!existsSync(path.join(proj, 'intake/x')), 'nothing written');
    r = await get(ID + '/intake');
    assert.deepEqual(r.body.intake.map(x => [x.name, x.revision, x.bytes, x.author, x.url]), [['colleague-1', 2, page.length, 'Ana', `/live/${ID}/intake/colleague-1/`]]);
    assert.equal((await get(ID + '/intake/colleague-1')).body.report, null);
    res = await fetch(`${app.origin}/live/${ID}/intake/colleague-1/`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-security-policy'), 'sandbox allow-scripts');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), page);
    for (const bad of [`/live/${ID}/intake/colleague-1/intake.json`, `/live/${ID}/intake/colleague-1/page.html`, `/live/${ID}/intake/..%2Fproject.json/`, `/live/${ID}/intake/colleague-1/..%2F..%2Fproject.json`, `/live/${ID}/intake/nope/`, `/live/${ID}/play/intake/colleague-1/page.html`]) assert.equal((await fetch(app.origin + bad)).status, 404, bad);
    // The sandboxed page has an opaque origin: its requests carry "Origin: null" and are refused.
    assert.equal((await raw(app.origin, '/api/session', { headers: { Origin: 'null' } })).status, 403);

    // Presence and pulse.
    r = await get(ID + '/pulse');
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body), ['revision', 'revisions', 'presence', 'job', 'lastJob']);
    assert.equal(r.body.revisions.concepts, 4);
    assert.equal(r.body.revisions.intake, 2);
    assert.equal(r.body.revisions.tokens, 0);
    assert.equal((await post(ID + '/presence', { name: 'Ana', screen: 'shop', state: 'shop.main' })).status, 200);
    assert.equal((await post(ID + '/presence', { name: 'Ana', screen: '../x' })).status, 400);
    assert.equal((await post(ID + '/presence', { name: 'Ana', file: 'x' })).status, 400);
    assert.equal((await post(ID + '/presence', { screen: 'shop' })).status, 400);
    r = await get(ID + '/pulse');
    assert.deepEqual(r.body.presence.map(p => [p.name, p.screen, p.state]), [['Ana', 'shop', 'shop.main']]);
    // An own write shows at once; a change by another program shows within about one second, and
    // the pulse in between answers from memory (no file read when nothing changed).
    const before = r.body.revisions.tracker;
    assert.equal((await post(ID + '/tracker', { expectedRevision: 0, screen: 'shop', patch: { evidence: 'E1' } })).status, 200);
    assert.equal((await get(ID + '/pulse')).body.revisions.tracker, before + 1);
    const st = JSON.parse(await fs.readFile(path.join(proj, 'tracker/status.json'), 'utf8'));
    await fs.writeFile(path.join(proj, 'tracker/status.json'), JSON.stringify({ ...st, revision: 7 }));
    assert.equal((await get(ID + '/pulse')).body.revisions.tracker, 1, 'cached within one second');
    await sleep(1100);
    assert.equal((await get(ID + '/pulse')).body.revisions.tracker, 7);

    // Bulk provenance: one revision, one journal line.
    const n0 = (await journal(proj)).length;
    r = await post(ID + '/provenance', { expectedRevision: 0, targets: [{ match: 'img/a.svg' }, { match: 'img/b.svg' }, { selector: '.glow' }], provenance: 'ai-placeholder', note: 'generated', reviewer: 'Flo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.revision, 1);
    const lines = await journal(proj);
    assert.equal(lines.length, n0 + 1);
    assert.equal(lines.at(-1).op, 'provenance.bulk');
    const prov = (await get(ID + '/provenance')).body;
    assert.deepEqual(prov.assets.map(a => [a.match, a.provenance]), [['img/*.svg', 'unknown'], ['img/a.svg', 'ai-placeholder'], ['img/b.svg', 'ai-placeholder']]);
    assert.equal((await post(ID + '/provenance', { expectedRevision: 1, targets: [{ match: 'x', selector: 'y' }], provenance: 'game', reviewer: 'Flo' })).status, 400);
    assert.equal((await post(ID + '/provenance', { expectedRevision: 1, targets: Array.from({ length: 501 }, (_, i) => ({ match: 'f' + i })), provenance: 'game', reviewer: 'Flo' })).status, 400);
    assert.equal((await post(ID + '/provenance', { expectedRevision: 0, targets: [{ match: 'x' }], provenance: 'game', reviewer: 'Flo' })).status, 409);

    // Override status change through the record validator, with the note in the record or the journal.
    const rec = { target: { id: 'shop.buy' }, screen: 'shop', state: 'shop.main', stateKey: 'shop', css: { color: '#fff' }, note: 'white', author: 'Flo' };
    r = await post(ID + '/overrides', { expectedRevision: 0, upsert: [rec] });
    const oid = r.body.ids[0];
    r = await post(ID + '/overrides', { expectedRevision: 1, status: [{ id: oid, status: 'rejected', note: 'off brand' }], author: 'Flo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let ov = (await get(ID + '/overrides')).body;
    assert.equal(ov.records[0].status, 'rejected');
    assert.equal(ov.records[0].css.color, '#fff');
    assert.equal(ov.records[0].reason, 'off brand');
    assert.match((await journal(proj)).at(-1).summary, /status o-[0-9a-f]{8}=rejected \(off brand\)/);
    assert.equal((await post(ID + '/overrides', { expectedRevision: 2, status: [{ id: oid, status: 'bogus' }] })).status, 400);
    assert.equal((await post(ID + '/overrides', { expectedRevision: 2, status: [{ id: 'o-00000000', status: 'pending' }] })).status, 404);
    assert.equal((await post(ID + '/overrides', { expectedRevision: 1, status: [{ id: oid, status: 'pending' }] })).status, 409);
    assert.equal((await post(ID + '/overrides', { expectedRevision: 2, status: [{ id: oid, status: 'pending', css: {} }] })).status, 400);
    // "requested" and "insert" records come with the validator of the page runtime (E2): the
    // server passes them through it, so the answer follows that validator.
    const reqOk = validateRecord({ ...rec, status: 'requested' }).ok;
    r = await post(ID + '/overrides', { expectedRevision: 2, status: [{ id: oid, status: 'requested', note: 'agent please' }] });
    assert.equal(r.status, reqOk ? 200 : 400, JSON.stringify(r.body));
    const ins = { op: 'insert', component: 'button', target: { id: 'shop.tabs' }, index: 0, screen: 'shop', state: 'shop.main', stateKey: 'shop', css: { translate: '10px 0px' }, text: { label: 'Gift' }, author: 'Flo' };
    const insOk = validateRecord(ins).ok;
    r = await post(ID + '/overrides', { expectedRevision: (await get(ID + '/overrides')).body.revision, upsert: [ins] });
    assert.equal(r.status, insOk ? 200 : 400, JSON.stringify(r.body));
    if (insOk) { ov = (await get(ID + '/overrides')).body; assert.ok(ov.records.some(x => x.op === 'insert' && x.component === 'button')); assert.equal(r.body.ids.length, 1); }
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('wave jobs: argument validation, ports from the environment, publish-page, stub jobs, MCP', async () => {
  const { root, proj, data } = await fixture();
  const app = await startApp({ port: PORT, dataRoot: data, token: 'test-only-token', seed: false, projects: [proj] });
  let mcp;
  try {
    const { get, post, put, job } = await client(app);
    // Rejected arguments: a client never gives a path, a command or an unknown record.
    const bad = [
      ['tokens', { golden: 'C:/x' }], ['components', { out: 'x' }], ['unreal-index', { root: 'D:/game' }], ['sync', { path: 'D:/page.html' }],
      ['publish-page', { file: '../x.html' }], ['kit', { out: '/tmp/x' }], ['intake-check', { name: '../x' }], ['intake-check', { name: 'nope' }],
      ['concept-diff', { screen: 'shop', concept: 'nope' }], ['concept-diff', { screen: 'x', concept: 'c' }], ['overrides-verify', { records: ['o-00000000'] }],
      ['overrides-verify', { records: 'a,b' }], ['overrides-verify', { records: [] }], ['provenance-fill', { all: true }], ['shell', {}],
    ];
    for (const [type, args] of bad) assert.equal((await post(ID + '/jobs', { type, args })).status, 400, type + ' ' + JSON.stringify(args));
    // sync: no source.path in project.json yet.
    let r = await post(ID + '/jobs', { type: 'sync', args: {} });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /source\.path/);

    // Browser job ports: defaults, or the environment (two servers at once).
    const ctx = { dir: proj, id: ID, screens: new Set(['shop']), project: {} };
    const flat = p => p.steps.flatMap(s => (Array.isArray(s) ? s : s.args || []));
    assert.ok(flat(planJob('golden', {}, ctx)).join(' ').includes('--http-port 8841 --cdp-port 9371'));
    process.env.TURBOUX_GOLDEN_HTTP_PORT = '8961'; process.env.TURBOUX_GOLDEN_CDP_PORT = '9521';
    try {
      assert.ok(flat(planJob('golden', {}, ctx)).join(' ').includes('--http-port 8961 --cdp-port 9521'));
      assert.ok(flat(planJob('components', {}, ctx)).join(' ').includes('--http-port 8961'));
      // The older TURBOUI_* names are a fallback; the TURBOUX_* name wins when both are set.
      process.env.TURBOUI_GOLDEN_HTTP_PORT = '8962'; delete process.env.TURBOUX_GOLDEN_HTTP_PORT;
      assert.ok(flat(planJob('golden', {}, ctx)).join(' ').includes('--http-port 8962 --cdp-port 9521'));
      process.env.TURBOUX_GOLDEN_HTTP_PORT = '8963';
      assert.ok(flat(planJob('golden', {}, ctx)).join(' ').includes('--http-port 8963'));
    } finally { for (const n of ['TURBOUX_GOLDEN_HTTP_PORT', 'TURBOUX_GOLDEN_CDP_PORT', 'TURBOUI_GOLDEN_HTTP_PORT']) delete process.env[n]; }

    // publish-page: the exact build, with its sha256, served as a download.
    r = await post(ID + '/jobs', { type: 'publish-page', args: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let j = await job(r.body.jobId);
    assert.equal(j.status, 'done', j.log.join('\n'));
    assert.equal(j.result.page, `/live/${ID}/page/mini.html`);
    assert.match(j.result.sha256, /^[0-9a-f]{64}$/);
    let res = await fetch(app.origin + j.result.page);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /attachment/);
    assert.equal(Buffer.from(await res.arrayBuffer()).length, j.result.bytes);
    assert.equal((await fetch(`${app.origin}/live/${ID}/page/..%2Fproject.json`)).status, 404);
    assert.equal((await fetch(`${app.origin}/live/${ID}/kit/nope.html`)).status, 404);
    // pulse shows the last job.
    assert.equal((await get(ID + '/pulse')).body.lastJob.jobId, r.body.jobId);

    // tokens and concept-diff run the real commands when they exist.
    r = await post(ID + '/concepts', { screen: 'shop', state: 'shop.main', title: 'Pass', author: 'Ana' });
    const cid = r.body.id;
    await put(`${ID}/concepts/shop/${cid}/image?expectedRevision=1`, PNG, 'image/png');
    for (const [type, args] of [['tokens', {}], ['concept-diff', { screen: 'shop', concept: cid }]]) {
      r = await post(ID + '/jobs', { type, args });
      assert.equal(r.status, 200, type + ' ' + JSON.stringify(r.body));
      j = await job(r.body.jobId);
      assert.ok(['done', 'failed'].includes(j.status), type);
      assert.ok(j.log.some(l => l.startsWith('$ tux ' + type.split('-')[0])), j.log.join('\n'));
    }
    // A command that does not exist yet fails with a clear message.
    if (!existsSync(path.join(process.cwd(), 'tux/commands/kit.mjs'))) {
      r = await post(ID + '/jobs', { type: 'kit', args: {} });
      j = await job(r.body.jobId);
      assert.equal(j.status, 'failed');
      assert.ok(j.log.some(l => /unknown command "kit"/.test(l)), j.log.join('\n'));
    }

    // MCP additions.
    mcp = new Client({ name: 'wave check', version: '0.1.0' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(app.origin + '/mcp'), { requestInit: { headers: { Authorization: 'Bearer test-only-token' } } }));
    const call = async args => { const out = await mcp.callTool({ name: 'turboux_live_inspect', arguments: { project: ID, ...args } }); assert.ok(!out.isError, JSON.stringify(out)); return out.structuredContent.data; };
    // The tokens job above rewrote the registry from the sources: count what is there now.
    const groups = (await get(ID + '/tokens')).body.groups;
    const total = Object.values(groups).reduce((a, g) => a + g.length, 0);
    let d = await call({ kind: 'tokens', limit: 1 });
    assert.deepEqual([d.items.length, d.total_count, d.has_more], [Math.min(1, total), total, total > 1]);
    d = await call({ kind: 'components', screen: 'shop' });
    assert.deepEqual(d.items.map(c => c.id), ['button']);
    d = await call({ kind: 'bindings', screen: 'shop' });
    assert.equal(d.coverage.shop.ids, 2);
    assert.equal(d.elements.items[0].id, 'shop.buy');
    d = await call({ kind: 'concepts', screen: 'shop' });
    assert.equal(d.items[0].id, cid);
    d = await call({ kind: 'intake' });
    assert.equal(d.total_count, 0);
    d = await call({ kind: 'spec', screen: 'shop' });
    assert.equal(d.exists, false);
    const upd = async (target, expectedRevision, data) => mcp.callTool({ name: 'turboux_live_update', arguments: { project: ID, target, expectedRevision, data } });
    let out = await upd('decisions', 0, { set: { 'grid.edge|shop': { decision: 'wontfix', reason: 'agent' } } });
    assert.ok(!out.isError, JSON.stringify(out));
    d = await call({ kind: 'decisions', screen: 'shop' });
    assert.equal(d.items[0].decision, 'wontfix');
    out = await upd('spec', 0, { screen: 'shop', spec: { reviewer: 'agent' } });
    assert.ok(!out.isError, JSON.stringify(out));
    out = await upd('spec', 0, { screen: 'shop', spec: { reviewer: 'agent' } });
    assert.match(out.content[0].text, /Revision conflict/);
    out = await upd('bindings', 0, { screens: { pop: { widget: 'WBP_Pop' } } });
    assert.ok(!out.isError, JSON.stringify(out));
    const trev = (await call({ kind: 'tokens' })).revision;
    const first = Object.values(groups).flat()[0];
    if (first) { out = await upd('tokens', trev, { from: first.name, to: 'renamed.by-agent' }); assert.ok(!out.isError, JSON.stringify(out)); }
    out = await upd('tokens', trev + 5, { from: 'x', to: 'y' });
    assert.equal(out.isError, true);
    out = await mcp.callTool({ name: 'turboux_live_job', arguments: { project: ID, action: 'start', type: 'overrides-verify', args: { records: ['x'] } } });
    assert.equal(out.isError, true);
    assert.equal((await journal(proj)).at(-1).actor, 'MCP client');
  } finally {
    if (mcp) await mcp.close();
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('wave jobs with a stub CLI: sync (copy, split, capture, compare) and kit results', async () => {
  const { root, proj } = await fixture();
  const tool = writeStubTool(path.join(root, 'stub-tool'));
  const page = path.join(root, 'followed', 'Mini_Page.html');
  await fs.mkdir(path.dirname(page), { recursive: true });
  await fs.writeFile(page, '<!doctype html><title>page</title>\n');
  const m = JSON.parse(await fs.readFile(path.join(proj, 'project.json'), 'utf8'));
  m.source.path = page;
  m.split = { parts: [{ file: 'modules/01_main.js', sha256: 'a'.repeat(64) }, { file: 'styles/01_base.css', sha256: 'c'.repeat(64) }] };
  await fs.writeFile(path.join(proj, 'project.json'), JSON.stringify(m, null, 2));
  const jobs = createJobs({ toolDir: tool });
  const wait = async jb => { for (let i = 0; i < 200 && jb.status === 'running'; i++) await sleep(50); return jobs.get(ID, jb.id); };
  try {
    const project = { ...m, dir: proj };
    let j = await wait(await jobs.start(project, 'sync', {}, { screens: new Set(['shop']) }));
    assert.equal(j.status, 'done', j.log.join('\n'));
    assert.deepEqual(j.result.changedModules, ['modules/01_main.js']);
    assert.deepEqual(j.result.changedStates, ['shop.main']);
    assert.equal(j.result.report, undefined, 'the stub writes no report');
    const copy = path.join(proj, '.turboux', 'sync', j.result.sync, 'Mini_Page.html');
    assert.equal(await fs.readFile(copy, 'utf8'), '<!doctype html><title>page</title>\n');
    assert.ok(j.log.some(l => l.startsWith('$ tux split --from')), j.log.join('\n'));
    assert.ok(j.log.some(l => l.includes('--no-assets')));
    // The followed page is only read.
    assert.equal(await fs.readFile(page, 'utf8'), '<!doctype html><title>page</title>\n');
    j = await wait(await jobs.start(project, 'kit', {}, { screens: new Set() }));
    assert.equal(j.status, 'done', j.log.join('\n'));
    assert.equal(j.result.kit, `/live/${ID}/kit/${ID}.kit.html`);
    // A stub step that fails stops the job.
    const failing = await wait(await jobs.start({ ...project, source: { path: path.join(root, 'missing.html') } }, 'sync', {}, { screens: new Set() }));
    assert.equal(failing.status, 'failed');
    assert.ok(failing.log.some(l => /^error: /.test(l)), failing.log.join('\n'));
  } finally {
    jobs.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('team mode at the HTTP level: two clients, user B sees the writes of user A through pulse within 5 s', async () => {
  const { root, proj, data } = await fixture({ game: false });
  const app = await startApp({ port: TEAM_PORT, dataRoot: data, token: 't', seed: false, host: 'localhost', projects: [proj] });
  try {
    assert.equal(app.origin, `http://localhost:${TEAM_PORT}`);
    const a = await client(app), b = await client(app);
    await a.post(ID + '/presence', { name: 'Alice', screen: 'shop', state: 'shop.main' });
    await b.post(ID + '/presence', { name: 'Bob', screen: 'home', state: 'home.main' });
    const p0 = (await b.get(ID + '/pulse')).body;
    assert.deepEqual(p0.presence.map(x => x.name), ['Alice', 'Bob']);
    const t0 = Date.now();
    assert.equal((await a.post(ID + '/feedback', { action: 'add', author: 'Alice', comment: { elementId: 'shop.buy', text: 'Bigger', screen: 'shop', state: 'shop.main' } })).status, 200);
    assert.equal((await a.post(ID + '/overrides', { expectedRevision: 0, upsert: [{ target: { id: 'shop.buy' }, screen: 'shop', state: null, css: { color: '#f00' }, author: 'Alice' }] })).status, 200);
    assert.equal((await a.post(ID + '/tracker', { expectedRevision: 0, screen: 'shop', patch: { evidence: 'E2' }, author: 'Alice' })).status, 200);
    // User B polls the pulse (the application polls every 3 s) and reads what changed.
    let seen = null;
    while (Date.now() - t0 < 5000) {
      const p = (await b.get(ID + '/pulse')).body;
      if (['feedback', 'overrides', 'tracker'].every(k => p.revisions[k] > p0.revisions[k])) { seen = p; break; }
      await sleep(250);
    }
    assert.ok(seen, 'B sees the three changes within 5 s');
    const fb = (await b.get(ID + '/feedback')).body.comments.find(c => c.text === 'Bigger');
    assert.equal(fb.author, 'Alice');
    assert.equal((await b.get(ID + '/overrides')).body.records[0].author, 'Alice');
    assert.equal((await b.get(ID + '/tracker')).body.screens.shop.evidence, 'E2');
    assert.deepEqual((await journal(proj)).slice(-3).map(l => l.actor), ['Alice', 'Alice', 'Alice']);
    assert.ok(Date.now() - t0 < 5000);
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
