// tux lint: rules, ratchet and command, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from './helpers/run-command.mjs';
import { makeFixture, el } from './helpers/lint-fixture.mjs';
import { applyRatchet, makeBaseline, exitCode } from '../../tux/lib/lint-engine.mjs';
import { gridLines, checkGeometry } from '../../tux/lint/grid.block-on-grid.mjs';
import { promptAxes } from '../../tux/lint/nav.single-tabs.mjs';
import { scanText } from '../../tux/lint/token.no-raw-value.mjs';
import { visibilityMap } from '../../tux/lib/geom-util.mjs';
import { globToRegExp, provenanceOf, hashValue } from '../../tux/lib/asset-index.mjs';

test('ratchet: a new key fails, a grown count fails, a lower count passes', () => {
  const base = makeBaseline([{ key: 'r|a', count: 5 }, { key: 'r|b' }]);
  const run = list => { const f = list.map(x => ({ severity: 'warning', ...x })); return { r: applyRatchet(f, base), f }; };
  let { r, f } = run([{ key: 'r|a', count: 5 }, { key: 'r|b' }]);
  assert.equal(r.newCount, 0); assert.equal(exitCode(f), 0);
  ({ r, f } = run([{ key: 'r|a', count: 4 }]));
  assert.equal(r.newCount, 0); assert.deepEqual(r.fixed, ['r|b']);
  ({ r, f } = run([{ key: 'r|a', count: 6 }]));
  assert.equal(r.newCount, 1); assert.equal(f[0].grewFrom, 5); assert.equal(exitCode(f), 1);
  ({ r, f } = run([{ key: 'r|c' }]));
  assert.equal(f[0].status, 'new'); assert.equal(exitCode(f), 1);
  assert.equal(exitCode([{ severity: 'error', status: 'accepted' }], { strict: true }), 1);
});

test('lint command: baseline, second run passes, a new finding fails (ratchet end to end)', async () => {
  const fx = makeFixture();
  try {
    fx.w(join(fx.proj, 'rules', 'tokens.json'), { folders: ['styles', 'modules'] });
    let r = await runCommand('lint', ['--project', fx.proj, '--golden', fx.golden, '--update-baseline', '--quiet']);
    assert.equal(r.code, 0, r.out);
    const b = JSON.parse(readFileSync(join(fx.proj, 'rules', 'lint-baseline.json'), 'utf8'));
    assert.equal(b.keys['token.no-raw-value|styles/01_a.css|hex'], 1, 'the token definition (--accent) is not counted');
    r = await runCommand('lint', ['--project', fx.proj, '--golden', fx.golden, '--quiet', '--json', join(fx.root, 'f.json'), '--report', join(fx.root, 'r.html')]);
    assert.equal(r.code, 0, r.out);
    assert.ok(existsSync(join(fx.root, 'r.html')));
    // One more raw color in the same file: the count grows, the run fails.
    writeFileSync(join(fx.proj, 'styles', '01_a.css'), '.a{color:#fff;font-size:18px}\n.b{color:#000}\n');
    r = await runCommand('lint', ['--project', fx.proj, '--golden', fx.golden, '--quiet']);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /1 new/);
  } finally { fx.done(); }
});

test('a rule with no project data says "not configured" and does not fail', async () => {
  const fx = makeFixture();
  try {
    const r = await runCommand('lint', ['--project', fx.proj, '--golden', fx.golden, '--only', 'grid.block-on-grid,nav.single-tabs']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /grid\.block-on-grid\s+\[not configured\]/);
    assert.match(r.out, /nav\.single-tabs\s+\[not configured\]/);
  } finally { fx.done(); }
});

test('grid: on line, near miss and off grid', () => {
  const cfg = { vertical: { margin: 76, columns: 15, columnWidth: 88, gutter: 32 }, horizontal: { lines: [0, 156, 960, 1080] }, tolerance: 0.5, nearMiss: 6, blocks: [{ cls: 'tile', edges: 'lr' }, { id: 'p', edges: 'lrtb' }] };
  const lines = gridLines(cfg);
  assert.ok(lines.v.includes(76) && lines.v.includes(164) && lines.v.includes(1844));
  const g = { design: [1920, 1080], elements: [
    el('a', [76.5, 0, 87.5, 10], { cls: 'tile' }),   // left on (0.5), right on (164)
    el('b', [78, 0, 84, 10], { cls: 'tile' }),       // left +2 near miss, right 162 -2 near miss
    el('c', [100, 0, 10, 10], { cls: 'tile' }),      // left 100: 24 from 76 -> off grid
    el('d', [76, 156, 1048, 804], { id: 'p' }),      // all on
    el('e', [76, 156, 0, 0], { cls: 'tile' }),       // no box: not visible, not checked
  ] };
  const r = checkGeometry('s', g, cfg, lines);
  const msgs = r.findings.map(f => f.severity + ' ' + f.element.split('@')[1] + ' ' + f.message.split(':')[0]);
  assert.deepEqual(msgs.sort(), ['info c off grid', 'info c off grid', 'warning b near miss', 'warning b near miss'].sort());
  assert.equal(r.edges, 10);
});

test('nav: two prompt axes in one action bar, a zoom pair is not navigation', () => {
  const index = new Map([['hash:1', { names: new Set(['LB']) }], ['hash:2', { names: new Set(['RB']) }], ['hash:3', { names: new Set(['LT']) }], ['hash:4', { names: new Set(['RT']) }]]);
  const cfg = { actionBar: { cls: 'bar' }, item: { cls: 'it' }, axes: [{ id: 'LB/RB', glyphs: ['LB', 'RB'] }, { id: 'LT/RT', glyphs: ['LT', 'RT'] }], notNavigation: ['Zoom'] };
  const geom = label => ({ design: [1920, 1080], elements: [
    el('div:nth-child(1)', [80, 1000, 400, 24], { cls: 'bar' }),
    el('div:nth-child(1)>span:nth-child(1)', [80, 1000, 100, 24], { cls: 'it', text: 'Tabs' }),
    el('div:nth-child(1)>span:nth-child(1)>img:nth-child(1)', [80, 1000, 24, 24], { tag: 'img', src: 'hash:1' }),
    el('div:nth-child(1)>span:nth-child(1)>img:nth-child(2)', [104, 1000, 24, 24], { tag: 'img', src: 'hash:2' }),
    el('div:nth-child(1)>span:nth-child(2)', [200, 1000, 100, 24], { cls: 'it', text: label }),
    el('div:nth-child(1)>span:nth-child(2)>img:nth-child(1)', [200, 1000, 24, 24], { tag: 'img', src: 'hash:3' }),
  ] });
  let g = geom('Offers');
  assert.deepEqual(promptAxes(g, cfg, index, visibilityMap(g)).axes.map(a => a.axis), ['LB/RB', 'LT/RT']);
  g = geom('Zoom');
  assert.deepEqual(promptAxes(g, cfg, index, visibilityMap(g)).axes.map(a => a.axis), ['LB/RB']);
});

test('string.keyed: same text with letters in both languages is a candidate, allow-list removes it', async () => {
  const fx = makeFixture();
  try {
    fx.w(join(fx.proj, 'rules', 'strings.json'), { pairs: [['shop.main', 'fr.shop.main']], allow: ['Back'] });
    const r = await runCommand('lint', ['--project', fx.proj, '--golden', fx.golden, '--only', 'string.keyed', '--json', join(fx.root, 'f.json'), '--quiet']);
    const j = JSON.parse(readFileSync(join(fx.root, 'f.json'), 'utf8'));
    assert.deepEqual(j.findings.map(f => f.key), ['string.keyed|fr.shop.main|Season pass']);
    assert.equal(r.code, 1);
  } finally { fx.done(); }
});

test('asset.provenance: no record = error, ai-placeholder = info', async () => {
  const fx = makeFixture();
  try {
    writeFileSync(join(fx.proj, 'img', 'x.png'), 'x');
    const lint = async () => {
      const r = await runCommand('lint', ['--project', fx.proj, '--golden', fx.golden, '--only', 'asset.provenance', '--json', join(fx.root, 'f.json'), '--quiet']);
      const j = JSON.parse(readFileSync(join(fx.root, 'f.json'), 'utf8'));
      return { r, by: Object.fromEntries(j.findings.map(f => [f.file, f.severity])) };
    };
    let { r, by } = await lint();
    assert.equal(by['img/x.png'], 'error');
    assert.equal(by['img/tmp/a.png'], 'error', 'used in a state but not a file of the project');
    assert.equal(r.code, 1);
    mkdirSync(join(fx.proj, 'img', 'tmp'));
    writeFileSync(join(fx.proj, 'img', 'tmp', 'a.png'), 'x');
    ({ by } = await lint());
    assert.equal(by['img/tmp/a.png'], 'info');
    assert.equal(provenanceOf('img/game/a/b.png', { assets: [{ match: 'img/game/**', provenance: 'game' }] }).provenance, 'game');
  } finally { fx.done(); }
});

test('helpers: glob, token scan, hash rule of the harness', () => {
  assert.ok(globToRegExp('img/mm/**').test('img/mm/a/b.png'));
  assert.ok(!globToRegExp('img/mm/*.svg').test('img/mm/a/b.svg'));
  const s = scanText('.a{color:#FFF;background:#123456}\n:root{--x:#abcdef}\n.b{font-size:18px;font:600 21px X}\n<p style="x">');
  assert.deepEqual([...s.colors.keys()].sort(), ['#123456', '#fff']);
  assert.deepEqual([...s.sizes.keys()].sort(), ['18px', '21px']);
  assert.equal(s.styles, 1);
  assert.equal(hashValue('short'), 'short');
  assert.match(hashValue('x'.repeat(121)), /^hash:[0-9a-f]{8}:121$/);
});
