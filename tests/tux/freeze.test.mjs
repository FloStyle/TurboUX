// tux freeze: contract diff, element ID annotation, revisions, native compare. No browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from './helpers/run-command.mjs';
import { makeFixture, el } from './helpers/lint-fixture.mjs';
import { diffContracts, diffMarkdown, compareNative } from '../../tux/lib/contract.mjs';
import { annotateElements, loadIdMaps, elementsForScreen } from '../../tux/lib/id-map.mjs';
import { compareGeometry } from '../../tux/lib/golden-compare.mjs';

const inst = (rect, extra = {}) => ({ rect, text: '', style: { color: 'red' }, visible: true, ...extra });
const contract = (rev, elements, states = ['s1', 's2']) => ({
  format: 'turboux-contract', version: 1, screen: 'shop', revision: rev, date: `2026-12-0${rev}`, source: { sha256: 'x' },
  states: states.map(id => ({ id })), elements, assets: [], unmapped: {}, lint: {},
});

test('diffContracts: two contract objects in, change list out', () => {
  const a = contract(1, [
    { id: 'panel', states: { s1: [inst([0, 0, 100, 100])], s2: [inst([0, 0, 100, 100])] } },
    { id: 'tile[*]', states: { s1: [inst([0, 0, 10, 10], { text: 'Buy' }), inst([20, 0, 10, 10])] } },
    { id: 'old', states: { s1: [inst([1, 1, 1, 1])] } },
  ]);
  const b = contract(2, [
    { id: 'panel', states: { s1: [inst([0, 10, 100, 100])], s2: [inst([0, 10, 100, 100])] } },
    { id: 'tile[*]', states: { s1: [inst([0, 0, 10, 10], { text: 'Buy now', style: { color: 'blue' } })] } },
    { id: 'new', component: 'badge', states: { s1: [inst([2, 2, 2, 2])] } },
  ], ['s1', 's2', 's3']);
  const c = diffContracts(a, b);
  const kinds = c.map(x => `${x.kind}:${x.id || x.state}${x.state && x.id ? '@' + x.state : ''}`).sort();
  assert.deepEqual(kinds, [
    'count:tile[*]@s1', 'element-added:new', 'element-removed:old', 'moved:panel@s1', 'moved:panel@s2',
    'restyled:tile[*]@s1', 'state-added:s3', 'text:tile[*]@s1',
  ].sort());
  assert.deepEqual(c.find(x => x.kind === 'moved').to, [0, 10, 100, 100]);
  assert.deepEqual(diffContracts(a, a), []);
  const md = diffMarkdown(c, a, b);
  // The same move in two states is one line that names both states.
  assert.match(md, /`panel` in s1, s2: \[0, 0, 100, 100\] -> \[0, 10, 100, 100\] \(delta 0, 10, 0, 0\)/);
  assert.match(md, /`tile\[\*\]#0` s1|`tile\[\*\]#0` in s1: color "red" -> "blue"/);
  assert.ok(/^[\x0a\x20-\x7e]*$/.test(md), 'the diff is ASCII');
});

test('golden compare ignores the optional element ID fields', () => {
  const e = el('div:nth-child(1)', [0, 0, 10, 10]);
  const a = { stateKey: 'k', elements: [e] };
  const b = { stateKey: 'k', idScreens: ['shop'], elements: [{ ...e, id: 'shop.panel', idn: 0 }] };
  assert.equal(compareGeometry(a, b).equal, true);
});

test('annotateElements writes id and the index of a repeated ID', () => {
  const els = [el('a', [0, 0, 1, 1]), el('a>b', [0, 0, 1, 1]), el('c', [0, 0, 1, 1])];
  const n = annotateElements(els, { byPath: { a: { id: 'panel', n: 0 }, 'a>b': { id: 'tile[*]', n: 3 } } });
  assert.equal(n, 2);
  assert.equal(els[0].id, 'panel'); assert.equal(els[0].idn, undefined);
  assert.equal(els[1].idn, 3); assert.equal(els[2].id, undefined);
});

test('ID maps: screen maps first, shared maps last', () => {
  const fx = makeFixture();
  try {
    const maps = loadIdMaps(fx.proj);
    assert.deepEqual(maps.map(m => m.screen), ['shop', '_shared']);
    assert.deepEqual(elementsForScreen(maps, 'shop').map(e => e.id), ['shop.panel', 'shop.tile[*]', 'shared.bar']);
  } finally { fx.done(); }
});

test('freeze: revision 1, refuse when unchanged, revision 2 with diff, list and diff commands', async () => {
  const fx = makeFixture();
  try {
    let r = await runCommand('freeze', ['--project', fx.proj, '--screen', 'shop', '--golden', fx.golden]);
    assert.equal(r.code, 0, r.out);
    const rev1 = join(fx.proj, 'screens', 'shop', 'rev-1');
    for (const f of ['contract.json', 'pack.md', 'shop.main.png', 'fr.shop.main.png']) assert.ok(existsSync(join(rev1, f)), f);
    const c = JSON.parse(readFileSync(join(rev1, 'contract.json'), 'utf8'));
    assert.equal(c.format, 'turboux-contract');
    assert.deepEqual(c.states.map(s => s.id), ['shop.main', 'fr.shop.main']);
    assert.equal(c.elements.find(e => e.id === 'shop.tile[*]').repeat, 2);
    assert.equal(c.unmapped['shop.main'], 1, 'the img has no ID');
    assert.match(readFileSync(join(rev1, 'pack.md'), 'utf8'), /\| `shop\.panel` \| panel \| 1 \| \[76, 156, 1048, 804\]/);
    r = await runCommand('freeze', ['--project', fx.proj, '--screen', 'shop', '--golden', fx.golden]);
    assert.equal(r.code, 1);
    assert.match(r.out, /nothing changed/);
    const g2 = join(fx.root, 'golden2');
    fx.writeGolden(g2, 4);
    r = await runCommand('freeze', ['--project', fx.proj, '--screen', 'shop', '--golden', g2]);
    assert.equal(r.code, 0, r.out);
    assert.ok(existsSync(join(fx.proj, 'screens', 'shop', 'rev-2', 'diff.md')));
    assert.equal(JSON.parse(readFileSync(join(fx.proj, 'screens', 'shop', 'latest.json'), 'utf8')).revision, 2);
    r = await runCommand('freeze', ['diff', '--project', fx.proj, '--screen', 'shop']);
    assert.match(r.out, /`shop\.tile\[\*\]#0` in shop\.main, fr\.shop\.main: \[76\.5, 200, 87\.5, 60\] -> \[80\.5, 200, 87\.5, 60\]/);
    r = await runCommand('freeze', ['list', '--project', fx.proj]);
    assert.match(r.out, /shop\s+rev 2 \(1,2\)/);
  } finally { fx.done(); }
});

test('compareNative: rows by element ID, tolerance, missing sides', () => {
  const c = contract(1, [{ id: 'panel', states: { s1: [inst([76, 156, 1048, 804])] } }, { id: 'bar', states: { s1: [inst([80, 1000, 300, 24])] } }], ['s1']);
  const native = { widgets: [{ name: 'Panel', rect: [76.5, 156, 1048, 804] }, { name: 'Bar', rect: [80, 990, 300, 24] }] };
  const r = compareNative(c, native, { elements: { panel: 'Panel', bar: 'Bar', ghost: 'Ghost' } }, { tolerance: 1 });
  assert.deepEqual(r.rows.map(x => x.verdict), ['match', 'differs', 'missing in contract']);
  assert.deepEqual(r.rows[1].delta, [0, -10, 0, 0]);
});
