// Golden parity of the page runtime (typed/runtime bundle): with no override record, a dev build
// and a single-file build of a project give the geometry of its committed golden set, state by
// state. Demo project: all states, geometry and pixels. A private project (TURBOUX_PRIVATE_PROJECT):
// 24 states spread over the flow groups, geometry. A single-file build names its assets with blob:
// URLs, so its compare leaves out the asset URL keys (backgroundImage, src), as the golden command
// documents. Skipped when no Edge or Chrome is installed. Ports: any free port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from './helpers/run-command.mjs';
import { testProjects } from './helpers/projects.mjs';
import { compareDirs } from '../../tux/lib/golden-compare.mjs';

const PRIVATE_STATES = 24;

// The states to capture: all of a small project; else a round robin over the flow groups.
function pickStates(dir, max) {
  const idx = JSON.parse(readFileSync(join(dir, 'golden', 'index.json'), 'utf8'));
  const ok = idx.states.filter(s => s.status === 'ok').map(s => s.id);
  if (ok.length <= max) return ok;
  let flow = null;
  try { flow = JSON.parse(readFileSync(join(dir, 'flow.json'), 'utf8')); } catch { flow = null; }
  const groupOf = new Map();
  for (const sc of (flow && flow.screens) || []) for (const id of sc.states || []) if (!groupOf.has(id)) groupOf.set(id, sc.group || sc.id);
  const groups = new Map();
  for (const id of ok) { const g = groupOf.get(id) || '-'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(id); }
  const out = [];
  for (let i = 0; out.length < max; i++) {
    let added = false;
    for (const list of groups.values()) if (list[i] !== undefined && out.length < max) { out.push(list[i]); added = true; }
    if (!added) break;
  }
  return out;
}
// A golden folder with only the chosen states (compareDirs compares every state of both folders).
function goldenSubset(dir, ids, to) {
  mkdirSync(to, { recursive: true });
  for (const id of ids) for (const ext of ['.geom.json', '.png']) { const f = join(dir, 'golden', id + ext); if (existsSync(f)) copyFileSync(f, join(to, id + ext)); }
  const idx = JSON.parse(readFileSync(join(dir, 'golden', 'index.json'), 'utf8'));
  idx.states = (idx.states || []).filter(s => ids.includes(s.id));
  writeFileSync(join(to, 'index.json'), JSON.stringify(idx));
}

for (const { label, dir } of testProjects()) test(`runtime golden parity (${label}): dev and single builds, no override record`, { timeout: 900000 }, async (t) => {
  const ovr = existsSync(join(dir, 'overrides.json')) ? JSON.parse(readFileSync(join(dir, 'overrides.json'), 'utf8')) : { records: [] };
  if ((ovr.records || []).length) { t.skip('the project has override records'); return; }
  const ids = pickStates(dir, label === 'demo' ? 1000 : PRIVATE_STATES);
  const tmp = mkdtempSync(join(tmpdir(), 'tux-rt-parity-'));
  try {
    const a = join(tmp, 'golden');
    goldenSubset(dir, ids, a);
    const builds = [
      { name: 'dev', args: ['--out', join(tmp, 'dev')], file: join(tmp, 'dev', 'index.html'), extra: [], ignore: [] },
      { name: 'single', args: ['--single', '--out', join(tmp, 'single.html')], file: join(tmp, 'single.html'), extra: ['--file-protocol'], ignore: ['backgroundImage', 'src'] },
    ];
    const results = {};
    for (const b of builds) {
      const r = await runCommand('build', ['--project', dir, ...b.args]);
      assert.equal(r.code, 0, r.out);
      const out = join(tmp, 'g-' + b.name);
      const c = await runCommand('golden', ['capture', '--project', dir, '--file', b.file, ...b.extra, '--out', out, '--only', ids.join(','), '--http-port', '0', '--cdp-port', '0']);
      if (c.code !== 0 && /browser|Edge|Chrome/i.test(c.out) && !existsSync(join(out, 'index.json'))) { t.skip('no browser: ' + c.out.slice(-200)); return; }
      assert.equal(c.code, 0, c.out.slice(-2000));
      const cmp = compareDirs(a, out, { ignore: b.ignore });
      const bad = cmp.results.filter(s => !s.geometry || !s.geometry.equal).map(s => s.id);
      results[b.name] = { states: cmp.summary.states, geometryEqual: cmp.summary.geometryEqual, pixelEqual: cmp.summary.pixelEqual, pixelCompared: cmp.summary.pixelCompared };
      assert.deepEqual(bad, [], `${b.name}: geometry differs for ${bad.join(', ')}`);
      assert.equal(cmp.summary.states, ids.length);
      if (label === 'demo') assert.equal(cmp.summary.pixelEqual, cmp.summary.pixelCompared, `${b.name}: pixels differ`);
    }
    t.diagnostic(JSON.stringify({ states: ids.length, results }));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
