// Screen spec in tux freeze (live-contract.md 9.5): measured intents, merge with screen.json, contract
// version 2 with Data, Input, Focus, Bindings and Tokens sections. No browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from './helpers/run-command.mjs';
import { makeFixture, el } from './helpers/lint-fixture.mjs';
import { mergeSpec, elementTokens, measureIntents } from '../../tux/lib/screen-spec.mjs';
import { diffContracts } from '../../tux/lib/contract.mjs';
import { fnv1a } from '../../tux/lib/asset-index.mjs';

test('mergeSpec: authored intents win, measured intents are replaced', () => {
  const spec = { version: 1, revision: 3, data: [{ field: 'coins', type: 'int' }], intents: [{ id: 'back', label: 'Close', pad: 'B', source: 'authored' }, { id: 'old', label: 'Old', source: 'measured' }] };
  const m = mergeSpec(spec, [{ id: 'back', label: 'Back', source: 'measured' }, { id: 'select', label: 'Select', source: 'measured' }]);
  assert.deepEqual(m.intents.map(i => `${i.id}:${i.label}:${i.source}`), ['back:Close:authored', 'select:Select:measured']);
  assert.deepEqual(m.data, spec.data);
  assert.equal(m.revision, 3);
});

test('elementTokens: token name of each style value, raw when off the registry', () => {
  const c = { states: [{ id: 's' }], elements: [{ id: 'a', states: { s: [{ style: { color: 'rgb(255, 255, 255)', fontSize: '18px', backgroundColor: 'rgba(0, 0, 0, 0)', borderRadius: '6px' } }] } }] };
  const t = elementTokens(c, { revision: 2, groups: { color: [{ name: 'color.white.1', value: '#fff' }], fontSize: [], radius: [{ name: 'radius.6', value: '6px' }], fontFamily: [] } });
  assert.deepEqual(t.elements.a, { color: { value: 'rgb(255, 255, 255)', token: 'color.white.1' }, fontSize: { value: '18px', token: null }, borderRadius: { value: '6px', token: 'radius.6' } });
  assert.equal(t.onToken, 2); assert.equal(t.offToken, 1);
});

// A geometry with an action bar: two prompts whose glyph pictures are data URIs of the sources.
function withBar(fx, glyphs) {
  const uri = n => `data:image/png;base64,${Buffer.from(n.repeat(200)).toString('base64')}`;
  const hash = v => `hash:${fnv1a(v)}:${v.length}`;
  fx.w(join(fx.proj, 'modules', '02_glyphs.js'), `var G = {\n${Object.keys(glyphs).map(n => `  ${n}: "${uri(n)}",`).join('\n')}\n};\n`);
  for (const id of ['shop.main', 'fr.shop.main']) {
    const f = join(fx.golden, id + '.geom.json');
    const g = JSON.parse(readFileSync(f, 'utf8'));
    g.elements.push(el('div:nth-child(9)', [76, 1000, 600, 24], { cls: 'abar' }));
    let i = 1;
    for (const [n, label] of Object.entries(glyphs)) {
      g.elements.push(el(`div:nth-child(9)>div:nth-child(${i})`, [76 + i * 100, 1000, 90, 24], { cls: 'it', text: id.startsWith('fr') ? label.toUpperCase() : label }));
      g.elements.push(el(`div:nth-child(9)>div:nth-child(${i})>img:nth-child(1)`, [76 + i * 100, 1000, 24, 24], { tag: 'img', src: hash(uri(n)) }));
      i++;
    }
    fx.w(f, g);
  }
}

test('freeze writes contract version 2, screen.json with measured intents, and the pack sections', async () => {
  const fx = makeFixture();
  try {
    for (const d of ['tokens', 'bindings', join('screens', 'shop')]) mkdirSync(join(fx.proj, d), { recursive: true });
    withBar(fx, { Gamepad_FaceButton_Right: 'Back', Escape: 'Menu' });
    fx.w(join(fx.proj, 'rules', 'navigation.json'), { actionBar: { cls: 'abar', topLevel: true }, item: { cls: 'it' }, axes: [] });
    fx.w(join(fx.proj, 'rules', 'strings.json'), { pairs: [['shop.main', 'fr.shop.main']] });
    fx.w(join(fx.proj, 'tokens', 'tokens.json'), { version: 1, revision: 1, groups: { color: [{ name: 'color.white.1', value: '#fff' }], fontSize: [{ name: 'size.18', value: '18px' }], radius: [], fontFamily: [] }, near: [] });
    fx.w(join(fx.proj, 'bindings', 'unreal.json'), { version: 1, screens: { shop: '/Game/UI/WBP_Shop' }, elements: { 'shop.panel': { widget: 'Panel', verdict: 'REUSE' } } });
    fx.w(join(fx.proj, 'screens', 'shop', 'screen.json'), { version: 1, revision: 4, data: [{ field: 'offers', type: 'list', owner: 'store service', read: 'on open', event: 'OnOffersChanged', note: '' }], intents: [], focus: { onOpen: 'shop.tile[*]#0', afterBack: 'previous', note: '' }, dependencies: [], reviewer: 'owner' });
    const r = await runCommand('freeze', ['--project', fx.proj, '--screen', 'shop', '--golden', fx.golden]);
    assert.equal(r.code, 0, r.out);
    const c = JSON.parse(readFileSync(join(fx.proj, 'screens', 'shop', 'rev-1', 'contract.json'), 'utf8'));
    assert.equal(c.version, 2);
    // The French state is a translation (strings pair): its labels give no second intent.
    assert.deepEqual(c.spec.intents.map(i => `${i.id}|${i.pad}|${i.key}|${i.states.join(',')}`), ['back|Gamepad_FaceButton_Right|null|shop.main', 'menu|null|Escape|shop.main']);
    assert.equal(c.spec.data[0].field, 'offers');
    assert.equal(c.bindings.screen.binding, '/Game/UI/WBP_Shop');
    assert.deepEqual(c.bindings.coverage, { bound: 1, ids: c.elements.length });
    assert.equal(c.tokens.elements['shop.panel'].color.token, 'color.white.1');
    const spec = JSON.parse(readFileSync(join(fx.proj, 'screens', 'shop', 'screen.json'), 'utf8'));
    assert.equal(spec.revision, 5, 'screen.json gets revision + 1 when the measured intents change');
    assert.equal(spec.reviewer, 'owner', 'authored fields are kept');
    assert.ok(existsSync(join(fx.proj, 'journal.jsonl')));
    const pack = readFileSync(join(fx.proj, 'screens', 'shop', 'rev-1', 'pack.md'), 'utf8');
    for (const h of ['## 7. Data', '## 8. Input', '## 9. Focus', '## 10. Bindings', '## 11. Tokens']) assert.ok(pack.includes(h), h);
    assert.match(pack, /\| `back` \| Back \| Gamepad_FaceButton_Right \|/);
    // Nothing changed: no new revision. An authored intent change gives a new revision with the diff.
    let r2 = await runCommand('freeze', ['--project', fx.proj, '--screen', 'shop', '--golden', fx.golden]);
    assert.equal(r2.code, 1, r2.out);
    spec.intents.push({ id: 'buy', label: 'Buy', pad: 'Gamepad_FaceButton_Bottom', key: 'Enter', states: ['shop.main'], source: 'authored' });
    fx.w(join(fx.proj, 'screens', 'shop', 'screen.json'), spec);
    r2 = await runCommand('freeze', ['--project', fx.proj, '--screen', 'shop', '--golden', fx.golden]);
    assert.equal(r2.code, 0, r2.out);
    assert.match(readFileSync(join(fx.proj, 'screens', 'shop', 'rev-2', 'diff.md'), 'utf8'), /Input intents added[\s\S]*`buy`/);
  } finally { fx.done(); }
});

test('diffContracts: a version 1 contract against version 2 is a format change', () => {
  const a = { version: 1, states: [], elements: [], assets: [] };
  const b = { version: 2, states: [], elements: [], assets: [], spec: { intents: [{ id: 'x', label: 'X' }] } };
  assert.deepEqual(diffContracts(a, b).map(c => c.kind), ['format', 'intent-added']);
  assert.equal(measureIntents({ geom: () => ({ elements: [] }) }, ['s'], { actionBar: { cls: 'bar' } }, new Map()).length, 0);
});
