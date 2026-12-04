// tux components (live-contract.md 9.2): clusters, mapped components, sanitize, registry, lint rule. No browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from './helpers/run-command.mjs';
import { makeFixture, el } from './helpers/lint-fixture.mjs';
import { clustersOfGeom, sanitizeHtml, cssRulesFor, buildRegistry, mappedComponents } from '../../tux/lib/components.mjs';
import { loadIdMaps } from '../../tux/lib/id-map.mjs';
import { openGolden } from '../../tux/lib/geom-util.mjs';

const geom = (elements) => ({ design: [1920, 1080], elements });

test('clusters: repeated unmapped elements, top cluster only, mapped subtrees left out', () => {
  const g = geom([
    el('div:nth-child(1)', [0, 0, 600, 100], { cls: 'list' }),
    ...[1, 2, 3].map(i => el(`div:nth-child(1)>div:nth-child(${i})`, [i * 100, 0, 90, 90], { cls: 'row item' })),
    ...[1, 2, 3].map(i => el(`div:nth-child(1)>div:nth-child(${i})>span:nth-child(1)`, [i * 100, 0, 50, 20], { tag: 'span', cls: 'lbl', text: 'x' })),
    el('div:nth-child(2)', [0, 200, 600, 100], { cls: 'panel', id: 'p' }),
    ...[1, 2, 3].map(i => el(`div:nth-child(2)>i:nth-child(${i})`, [i * 10, 200, 5, 5], { tag: 'i', cls: 'dot' })),
  ]);
  const c = clustersOfGeom(g);
  assert.deepEqual(Object.keys(c), ['div.item.row']);
  assert.equal(c['div.item.row'].count, 3);
});

test('sanitize: no script, no on* attribute, no javascript: URL, no iframe, no object', () => {
  const s = sanitizeHtml('<div onclick="x()" class="a"><script>alert(1)</script><a href="javascript:alert(1)">t</a><iframe src="x"></iframe><object data="y"></object><img src="img/a.png" onerror=bad()></div>');
  assert.doesNotMatch(s, /script|onclick|onerror|javascript:|iframe|object/i);
  assert.match(s, /<img src="img\/a.png"/);
  assert.equal(cssRulesFor('.a{color:red}\n.b .a:hover{x:1}\n.ab{y:2}\n@media (x){.a{z:3}}', ['a']), '.a{color:red}\n.b .a:hover{x:1}\n.a{z:3}');
});

test('registry: mapped from the ID maps with instances per screen, candidates from clusters', () => {
  const fx = makeFixture();
  try {
    fx.w(join(fx.proj, 'flow.json'), { version: 1, screens: [{ id: 'shop', states: ['shop.main', 'fr.shop.main'] }], edges: [] });
    const maps = loadIdMaps(fx.proj);
    const golden = openGolden(fx.golden);
    const ss = new Map([['shop.main', 'shop'], ['fr.shop.main', 'shop']]);
    const mapped = mappedComponents(maps, golden, ss);
    const tile = mapped.find(c => c.name === 'tile');
    assert.deepEqual(tile.instances, { shop: 2 });
    const reg = buildRegistry({ mapped, clusters: { shop: { 'div.row': { count: 4, states: ['shop.main'], path: 'x', tag: 'div', cls: 'row', state: 'shop.main' } } }, templates: { tile: { html: '<div class="tile"></div>', props: [{ name: 'tile', kind: 'text', sample: 'Buy' }], classes: ['tile'], tag: 'div', rect: [0, 0, 87.5, 60] } }, projectDir: fx.proj });
    const t = reg.find(c => c.id === 'tile');
    assert.equal(t.status, 'mapped');
    assert.equal(t.template, 'templates/tile.html');
    assert.deepEqual(t.props, [{ name: 'tile', kind: 'text' }]);
    const cand = reg.find(c => c.id === 'anon.div.row');
    assert.equal(cand.status, 'candidate');
    assert.deepEqual(cand.instances, { shop: 4 });
  } finally { fx.done(); }
});

test('components extract --no-templates writes the registry; component.no-anonymous reports clusters', async () => {
  const fx = makeFixture();
  try {
    // Three unmapped rows in each state: one cluster on screen "shop".
    const extra = [1, 2, 3].map(i => el(`ul:nth-child(${4 + i})`, [500 + i * 100, 500, 90, 30], { tag: 'ul', cls: 'chip' }));
    for (const id of ['shop.main', 'fr.shop.main']) {
      const f = join(fx.golden, id + '.geom.json');
      const g = JSON.parse(readFileSync(f, 'utf8'));
      g.elements.push(...extra);
      fx.w(f, g);
    }
    fx.w(join(fx.proj, 'flow.json'), { version: 1, screens: [{ id: 'shop', states: ['shop.main', 'fr.shop.main'] }], edges: [] });
    let r = await runCommand('components', ['extract', '--project', fx.proj, '--golden', fx.golden, '--no-templates']);
    assert.equal(r.code, 0, r.out);
    const reg = JSON.parse(readFileSync(join(fx.proj, 'components', 'components.json'), 'utf8'));
    assert.equal(reg.version, 1);
    assert.equal(reg.revision, 1);
    assert.deepEqual(reg.components.map(c => `${c.status}:${c.id}`).sort(), ['candidate:anon.ul.chip', 'mapped:bar', 'mapped:panel', 'mapped:tile']);
    assert.ok(existsSync(join(fx.proj, 'components', 'templates')));
    r = await runCommand('lint', ['--project', fx.proj, '--golden', fx.golden, '--only', 'component.no-anonymous', '--json', join(fx.root, 'f.json')]);
    const out = JSON.parse(readFileSync(join(fx.root, 'f.json'), 'utf8'));
    assert.deepEqual(out.findings.map(f => f.key), ['component.no-anonymous|shop|ul.chip']);
    assert.equal(out.findings[0].severity, 'info');
  } finally { fx.done(); }
});
