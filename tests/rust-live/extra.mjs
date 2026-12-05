// Scenarios of the reference suites that call the Node job module directly (createJobs with a
// stub CLI), here over HTTP against turboux-live with the stub as its worker; and the event
// stream of the Rust service (no reference: the Node server has none).
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from './app-shim.mjs';
import { writeMiniProject, PROJECT_ID } from '../fixtures-live/mini-project.mjs';
import { writeWaveData, writeStubTool } from '../fixtures-live/wave-data.mjs';

const ID = PROJECT_ID;
const PORT = 4438;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'turboux-rust-extra-'));
  const proj = path.join(root, 'mini.turboux');
  writeMiniProject(proj);
  writeWaveData(proj);
  return { root, proj };
}
async function api(app) {
  const key = (await (await fetch(app.origin + '/api/session')).json()).key;
  const headers = { 'X-TurboUX-Key': key, 'Content-Type': 'application/json' };
  const get = async u => (await fetch(app.origin + '/api/live/' + u, { headers })).json();
  const post = async (u, body) => { const r = await fetch(app.origin + '/api/live/' + u, { method: 'POST', headers, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const job = async id => { let j; for (let i = 0; i < 200; i++) { j = await get(`${ID}/jobs/${id}`); if (j.status !== 'running') break; await sleep(50); } return j; };
  return { key, get, post, job };
}
const worker = tool => `"${process.execPath}" "${path.join(tool, 'tux', 'bin', 'tux.mjs')}"`;

test('rust: sync and kit jobs with a stub CLI (copy, split, capture, compare)', async () => {
  const { root, proj } = await setup();
  const tool = writeStubTool(path.join(root, 'stub-tool'));
  const page = path.join(root, 'followed', 'Mini_Page.html');
  mkdirSync(path.dirname(page), { recursive: true });
  writeFileSync(page, '<!doctype html><title>page</title>\n');
  const m = JSON.parse(await fs.readFile(path.join(proj, 'project.json'), 'utf8'));
  m.source.path = page;
  m.split = { parts: [{ file: 'modules/01_main.js', sha256: 'a'.repeat(64) }, { file: 'styles/01_base.css', sha256: 'c'.repeat(64) }] };
  await fs.writeFile(path.join(proj, 'project.json'), JSON.stringify(m, null, 2));
  const app = await startApp({ port: PORT, dataRoot: path.join(root, 'data'), token: 't', projects: [proj], worker: worker(tool) });
  try {
    const { post, job } = await api(app);
    let r = await post(ID + '/jobs', { type: 'sync', args: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let j = await job(r.body.jobId);
    assert.equal(j.status, 'done', j.log.join('\n'));
    assert.deepEqual(j.result.changedModules, ['modules/01_main.js']);
    assert.deepEqual(j.result.changedStates, ['shop.main']);
    assert.equal(j.result.report, undefined, 'the stub writes no report');
    assert.equal(await fs.readFile(path.join(proj, '.turboux', 'sync', j.result.sync, 'Mini_Page.html'), 'utf8'), '<!doctype html><title>page</title>\n');
    assert.ok(j.log.some(l => l.startsWith('$ tux split --from')), j.log.join('\n'));
    assert.ok(j.log.some(l => l.includes('--no-assets')));
    assert.equal(await fs.readFile(page, 'utf8'), '<!doctype html><title>page</title>\n', 'the followed page is only read');
    r = await post(ID + '/jobs', { type: 'kit', args: {} });
    j = await job(r.body.jobId);
    assert.equal(j.status, 'done', j.log.join('\n'));
    assert.equal(j.result.kit, `/live/${ID}/kit/${ID}.kit.html`);
    // A missing followed page fails the first step.
    m.source.path = path.join(root, 'missing.html');
    await fs.writeFile(path.join(proj, 'project.json'), JSON.stringify(m, null, 2));
    r = await post(ID + '/jobs', { type: 'sync', args: {} });
    j = await job(r.body.jobId);
    assert.equal(j.status, 'failed');
    assert.ok(j.log.some(l => /^error: /.test(l)), j.log.join('\n'));
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('rust: a sync conflict ends the job with the conflict list and runs no capture', async () => {
  const { root, proj } = await setup();
  const page = path.join(root, 'page.html');
  writeFileSync(page, '<!doctype html><title>page</title>\n');
  const tool = path.join(root, 'tool');
  mkdirSync(path.join(tool, 'tux', 'bin'), { recursive: true });
  writeFileSync(path.join(tool, 'tux', 'bin', 'tux.mjs'), `const [cmd] = process.argv.slice(2);
if (cmd === 'split') { console.log('split page.html: 2 conflict(s), nothing written'); console.log('  conflict  modules/01_main.js  (changed in the project and in the page)'); console.log('  conflict  styles/01_base.css  (changed in the project and in the page)'); process.exit(1); }
console.log('ran ' + cmd); process.exit(0);
`);
  const m = JSON.parse(await fs.readFile(path.join(proj, 'project.json'), 'utf8'));
  m.source.path = page;
  await fs.writeFile(path.join(proj, 'project.json'), JSON.stringify(m, null, 2));
  const app = await startApp({ port: PORT, dataRoot: path.join(root, 'data'), token: 't', projects: [proj], worker: worker(tool) });
  try {
    const { post, job } = await api(app);
    const r = await post(ID + '/jobs', { type: 'sync', args: {}, author: 'F1' });
    const j = await job(r.body.jobId);
    assert.equal(j.status, 'done', j.log.join('\n'));
    assert.deepEqual(j.result.conflicts, ['modules/01_main.js', 'styles/01_base.css']);
    assert.deepEqual(j.result.changedModules, []);
    assert.ok(!j.log.some(l => /^ran (build|golden)/.test(l)), j.log.join('\n'));
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('rust: server-sent events with a single-use ticket carry the writes of another client', async () => {
  const { root, proj } = await setup();
  const app = await startApp({ port: PORT, dataRoot: path.join(root, 'data'), token: 't', projects: [proj] });
  const ac = new AbortController();
  try {
    const a = await api(app), b = await api(app);
    assert.equal((await fetch(`${app.origin}/api/live/${ID}/events`)).status, 401);
    const t = (await b.post(ID + '/events/ticket', {})).body;
    assert.match(t.ticket, /^t-[0-9a-f]{64}$/);
    const res = await fetch(app.origin + t.url, { signal: ac.signal });
    assert.equal(res.headers.get('content-type'), 'text/event-stream');
    const reader = res.body.getReader();
    let text = '';
    const until = async needle => { const t0 = Date.now(); while (!text.includes(needle) && Date.now() - t0 < 5000) { const { value, done } = await reader.read(); if (done) break; text += Buffer.from(value).toString('utf8'); } return text.includes(needle); };
    assert.ok(await until('event: hello'));
    assert.equal((await a.post(ID + '/tracker', { expectedRevision: 0, screen: 'shop', patch: { evidence: 'E2' }, author: 'Alice' })).status, 200);
    assert.ok(await until('event: revision'), text);
    assert.match(text, /"actor":"Alice"/);
    assert.equal((await fetch(app.origin + t.url)).status, 401, 'a ticket works once');
  } finally {
    ac.abort();
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
