// Integration pass of TurboUX 2.0 (after the gap-closing wave): the defects found when the layers ran
// together against the real server. Node host only: tests/rust-*.test.js keep their own copies of
// the shared route assertions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../server/app.js';
import { planJob, createJobs } from '../server/live-jobs.js';
import { writeMiniProject, PROJECT_ID } from './fixtures-live/mini-project.mjs';
import { writeWaveData } from './fixtures-live/wave-data.mjs';

// Ports of the port brief (HTTP 4421-4429); each test file has its own.
const PORT = 4428;
const ID = PROJECT_ID;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'turboui-integ-'));
  const proj = path.join(root, 'mini.turboux');
  writeMiniProject(proj);
  writeWaveData(proj);
  return { root, proj, data: path.join(root, 'data') };
}
async function client(app) {
  const key = (await (await fetch(app.origin + '/api/session')).json()).key;
  const headers = { 'X-TurboUX-Key': key, 'Content-Type': 'application/json' };
  const get = async u => { const r = await fetch(app.origin + '/api/live/' + u, { headers }); return { status: r.status, body: await r.json() }; };
  const post = async (u, body) => { const r = await fetch(app.origin + '/api/live/' + u, { method: 'POST', headers, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  return { get, post };
}

test('integration: capabilities, source, insert registry check, insert ids, scene route, spec states, reason reset', async () => {
  const { root, proj, data } = await fixture();
  // pop.main shows the shop under the popup: its golden geometry lists both screens (rule of tux freeze).
  writeFileSync(path.join(proj, 'golden', 'pop.main.geom.json'), JSON.stringify({ state: 'pop.main', idScreens: ['pop', 'shop'], elements: [] }));
  writeFileSync(path.join(proj, 'golden', 'home.main.geom.json'), JSON.stringify({ state: 'home.main', idScreens: ['home'], elements: [] }));
  const app = await startApp({ port: PORT, dataRoot: data, token: 't', seed: false, projects: [proj] });
  try {
    const { get, post } = await client(app);
    // Mismatch 4: the optional routes are listed, in projects and in the summary.
    const caps = (await get('projects')).body[0].capabilities;
    for (const c of ['pulse', 'presence', 'spec', 'components', 'concepts', 'scene', 'bindings']) assert.ok(caps.includes(c), c);
    const sum = (await get(ID + '/summary')).body;
    assert.deepEqual(sum.capabilities, caps);
    // Mismatch 2: the followed page of the Sync panel.
    assert.deepEqual(sum.source, { path: null, file: 'mini.html', sha256: '0'.repeat(64), splitAt: '2026-12-01T00:00:00Z' });

    // Mismatch 1: an insert of a component that is not in the registry is refused; a known one is taken,
    // and the ids of the answer are the ids in the file (an insert id has a random part).
    let ov = (await get(ID + '/overrides')).body;
    const ins = { op: 'insert', component: 'no.such', target: { id: 'shop.tabs' }, index: 0, screen: 'shop', state: null, css: { translate: '1px 2px' }, text: {}, author: 'F1' };
    let r = await post(ID + '/overrides', { expectedRevision: ov.revision, upsert: [ins] });
    assert.equal(r.status, 400); assert.match(r.body.error, /not in the component registry/);
    r = await post(ID + '/overrides', { expectedRevision: ov.revision, upsert: [{ ...ins, component: 'button' }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    ov = (await get(ID + '/overrides')).body;
    assert.deepEqual(r.body.ids, ov.records.map(x => x.id));
    // Back to pending with no note clears the reason of a reject.
    const id = r.body.ids[0];
    r = await post(ID + '/overrides', { expectedRevision: ov.revision, status: [{ id, status: 'rejected', note: 'no' }] });
    assert.equal(r.status, 200);
    r = await post(ID + '/overrides', { expectedRevision: ov.revision + 1, status: [{ id, status: 'pending' }] });
    assert.equal(r.status, 200);
    ov = (await get(ID + '/overrides')).body;
    assert.equal(ov.records[0].status, 'pending'); assert.equal(ov.records[0].reason, undefined);
    // The journal names the author of a remove (the body author).
    r = await post(ID + '/overrides', { expectedRevision: ov.revision, remove: [id], author: 'Ann' });
    assert.equal(r.status, 200);
    const journal = (await fs.readFile(path.join(proj, 'journal.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
    assert.equal(journal.at(-1).actor, 'Ann');

    // Mismatch 5: the scene of the latest contract; a clear 404 without a contract.
    r = await get(ID + '/scene/shop');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.format, 'turboui-scene'); assert.equal(r.body.source.screen, 'shop');
    r = await get(ID + '/scene/home');
    assert.equal(r.status, 404); assert.match(r.body.error, /No contract for home: freeze the screen first/);
    assert.equal((await get(ID + '/scene/nope')).status, 404);

    // Mismatch 3: a measured intent can name a state in which the screen is visible (pop.main shows shop).
    const spec = { data: [], intents: [{ id: 'buy', label: 'Buy', pad: 'A', key: 'Space', states: ['shop.main', 'pop.main'], source: 'measured' }] };
    r = await post(ID + '/spec/shop', { expectedRevision: 0, spec, author: 'F1' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await post(ID + '/spec/shop', { expectedRevision: 1, spec: { ...spec, intents: [{ ...spec.intents[0], states: ['home.main'] }] }, author: 'F1' });
    assert.equal(r.status, 400); assert.match(r.body.error, /home\.main is not a state in which shop is visible/);
    assert.deepEqual((await get(ID + '/spec/shop')).body.intents[0].states, ['shop.main', 'pop.main']);
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('integration: a sync conflict ends the job with the conflict list and runs no capture', async () => {
  const { root, proj } = await fixture();
  const page = path.join(root, 'page.html');
  writeFileSync(page, '<!doctype html><title>page</title>\n');
  // A stub tux: split prints two conflicts and exits 1 (nothing written), as tux split does.
  const tool = path.join(root, 'tool');
  mkdirSync(path.join(tool, 'tux', 'bin'), { recursive: true });
  writeFileSync(path.join(tool, 'tux', 'bin', 'tux.mjs'), `const [cmd] = process.argv.slice(2);
if (cmd === 'split') { console.log('split page.html: 2 conflict(s), nothing written'); console.log('  conflict  modules/01_main.js  (changed in the project and in the page since the last split)'); console.log('  conflict  styles/01_base.css  (changed in the project and in the page since the last split)'); process.exit(1); }
console.log('ran ' + cmd); process.exit(0);
`);
  const project = { id: ID, dir: proj, source: { path: page } };
  const plan = planJob('sync', {}, { dir: proj, id: ID, screens: new Set(['home']), project });
  assert.equal(plan.steps[1].into, 'conflicts');
  const jobs = createJobs({ toolDir: tool });
  try {
    const started = await jobs.start(project, 'sync', {}, { actor: 'F1', screens: new Set(['home']) });
    let j; for (let i = 0; i < 200; i++) { j = jobs.get(ID, started.id); if (j.status !== 'running') break; await sleep(50); }
    assert.equal(j.status, 'done', j.log.join('\n'));
    assert.deepEqual(j.result.conflicts, ['modules/01_main.js', 'styles/01_base.css']);
    assert.deepEqual(j.result.changedModules, []);
    // The build and the capture did not run after the stop.
    assert.ok(!j.log.some(l => /^ran (build|golden)/.test(l)), j.log.join('\n'));
  } finally { jobs.close(); await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});
