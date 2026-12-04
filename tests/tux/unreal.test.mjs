// tux unreal: index of a synthetic game tree, binding resolution, provenance plan. No browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from './helpers/run-command.mjs';
import { manifest } from './helpers/lint-fixture.mjs';
import { scanHeader, lookup, searchIndex } from '../../tux/lib/unreal.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tux-unreal-'));
  const game = join(root, 'game'), proj = join(root, 'proj');
  const w = (f, v) => { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 1)); };
  // .uasset files are empty: the index must use the names only.
  for (const p of ['Content/UI/Menu/WBP_Store.uasset', 'Content/UI/Menu/WBP_Dup.uasset', 'Content/UI/Old/WBP_Dup.uasset', 'Content/UI/T_Icon.uasset',
    'Content/Meshes/SM_Rock.uasset', 'Content/__ExternalActors__/WBP_Hidden.uasset', 'Content/UI/T_Icon.uexp']) w(join(game, p), '');
  w(join(game, 'Source/Game/UI/RemapScreen.h'), '#pragma once\nUCLASS(Abstract, meta=(DisplayName="x(y)"))\nclass GAME_API URemapScreen : public UUserWidget\n{\n};\n\nUSTRUCT(BlueprintType)\nstruct FRemapRow\n{\n};\nUENUM()\nenum class ERemapMode : uint8 { A };\n');
  w(join(game, 'Plugins/P/Source/Style.h'), '// no reflection here\nclass Plain {};\n');
  const m = manifest('demo.menus');
  m.game = { root: game, content: ['Content'], source: ['Source', 'Plugins'], assetPrefixes: ['WBP_', 'T_'] };
  w(join(proj, 'project.json'), m);
  w(join(proj, 'bindings', 'unreal.json'), {
    format: 'turboux-bindings', version: 1, revision: 0,
    screens: { shop: '/Game/UI/Menu/WBP_Store', other: { widget: 'WBP_Dup', class: 'RemapScreen', note: '' } },
    elements: { 'shop.panel': { widget: 'Panel', class: 'URemapScreen', asset: 'T_Icon' }, 'shop.gone': { asset: 'T_Gone' } },
    assets: { 'img/ui/*.png': { asset: 'T_Icon', note: 'icon' } },
  });
  w(join(proj, 'tracker', 'status.json'), { version: 1, screens: { shop: { native: ['WBP_Store', 'WBP_Dup', 'NotThere', 'Style.h', 'FRemapRow'] } } });
  w(join(proj, 'provenance.json'), { version: 1, assets: [{ match: 'img/ui/*.png', provenance: 'ai-placeholder' }], elements: [] });
  return { root, game, proj, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('scanHeader reads UCLASS, USTRUCT and UENUM names with their line', () => {
  const r = scanHeader('UCLASS(meta=(A="(b)"))\nclass X_API UFoo : public UObject {};\nUSTRUCT()\nstruct FBar {};\n');
  assert.deepEqual(r, [{ name: 'UFoo', kind: 'UCLASS', line: 1 }, { name: 'FBar', kind: 'USTRUCT', line: 3 }]);
});

test('unreal index, resolve, search and provenance plan on a synthetic tree', async () => {
  const fx = fixture();
  try {
    let r = await runCommand('unreal', ['index', '--project', fx.proj]);
    assert.equal(r.code, 0, r.out);
    const idx = JSON.parse(readFileSync(join(fx.proj, '.turboux', 'unreal-index.json'), 'utf8'));
    assert.deepEqual(idx.assets.map(a => a.name).sort(), ['T_Icon', 'WBP_Dup', 'WBP_Dup', 'WBP_Store'], 'prefix filter, .uasset only, external actors skipped');
    assert.equal(idx.assets.find(a => a.name === 'WBP_Store').path, 'Content/UI/Menu/WBP_Store.uasset');
    assert.ok(idx.assets.every(a => typeof a.modified === 'string' && a.size === 0));
    assert.deepEqual(idx.classes.map(c => c.name), ['ERemapMode', 'FRemapRow', 'URemapScreen']);
    assert.equal(idx.classes.find(c => c.name === 'URemapScreen').line, 2);
    assert.equal(idx.headers.length, 2);

    assert.equal(lookup(idx, 'RemapScreen').status, 'found', 'class without its U prefix');
    assert.equal(lookup(idx, 'WBP_Store_C').status, 'found', 'Blueprint class name');
    assert.equal(lookup(idx, '/Game/UI/Old/WBP_Dup.WBP_Dup').path, 'Content/UI/Old/WBP_Dup.uasset', 'an object path removes the ambiguity');
    assert.equal(searchIndex(idx, 'wbp', 50).length, 3);

    r = await runCommand('unreal', ['resolve', '--project', fx.proj]);
    assert.equal(r.code, 0, r.out);
    const res = r.result;
    assert.equal(res.screens.shop.status, 'found');
    assert.equal(res.screens.other.fields.widget.status, 'ambiguous');
    assert.equal(res.screens.other.fields.class.status, 'found');
    assert.equal(res.elements['shop.panel'].fields.widget.status, 'inner');
    assert.equal(res.elements['shop.panel'].status, 'found');
    assert.equal(res.elements['shop.gone'].status, 'missing');
    assert.deepEqual(res.native.shop.map(x => x.status), ['found', 'ambiguous', 'missing', 'found', 'found']);
    assert.deepEqual(res.nativeSummary, { found: 3, missing: 1, ambiguous: 1 });

    const out = join(fx.root, 'plan.json');
    r = await runCommand('unreal', ['provenance-plan', '--project', fx.proj, '--out', out]);
    assert.equal(r.code, 0, r.out);
    const plan = JSON.parse(readFileSync(out, 'utf8'));
    const it = plan.items.find(i => i.key === 'img/ui/*.png');
    assert.deepEqual(it.tags, { 'TurboUX.Provenance': 'ai-placeholder', 'TurboUX.Id': 'demo.menus:img/ui/*.png' });
    assert.equal(it.resolved.path, 'Content/UI/T_Icon.uasset');
    assert.ok(plan.items.some(i => i.key === 'shop.panel'));
    // The game tree is unchanged: no file was added there.
    assert.ok(!existsSync(join(fx.game, '.turboux')));
  } finally { fx.done(); }
});

test('unreal index fails clearly without a game config', async () => {
  const fx = fixture();
  try {
    const m = JSON.parse(readFileSync(join(fx.proj, 'project.json'), 'utf8'));
    delete m.game;
    writeFileSync(join(fx.proj, 'project.json'), JSON.stringify(m));
    const r = await runCommand('unreal', ['index', '--project', fx.proj]);
    assert.equal(r.code, 1);
    assert.match(r.out, /no "game"/);
  } finally { fx.done(); }
});
