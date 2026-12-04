// Regenerates tests/fixtures and tests/expected of turboux-contract from the JavaScript
// reference (tux/). Run by hand from the repository root: node crates/turboux-contract/tests/make-expected.mjs
// The cargo tests (tests/parity.rs) replay the same steps with the Rust port and compare bytes.
// Normalized: the date of the run (fixed by fixed-date.mjs), the folder of the game tree, file
// times and durations of the game index, and line ends of the embedded layout source.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const FIX = join(here, 'fixtures');
const EXP = join(here, 'expected');
const DATE = '2026-01-02T03:04:05.678Z';
const preload = pathToFileURL(join(here, 'fixed-date.mjs')).href;
const lf = s => s.replace(/\r\n/g, '\n');

rmSync(EXP, { recursive: true, force: true });
rmSync(FIX, { recursive: true, force: true });
mkdirSync(EXP, { recursive: true });
mkdirSync(FIX, { recursive: true });
const put = (rel, text) => { const f = join(EXP, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
const fix = (rel, text) => { const f = join(FIX, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
const exits = {};
// The fixture folder as the reference prints it (escaped Markdown) becomes FIX.
const fixPath = s => s.replace(/`[^`]*fixtures[\\/]native[\\/]/g, '`FIX/native/');

function tux(name, args) {
  const r = spawnSync(process.execPath, ['--import', preload, join(root, 'tux/bin/tux.mjs'), ...args], { cwd: root, encoding: 'utf8' });
  exits[name] = r.status;
  return lf(r.stdout);
}

const tmp = mkdtempSync(join(tmpdir(), 'tux-expected-'));
const P = join(tmp, 'demo');
cpSync(join(root, 'examples/live-demo'), P, { recursive: true });
const golden = join(P, 'golden');
const read = f => readFileSync(join(P, f), 'utf8');

// ---------------------------------------------------------------- fixtures
// Changed geometry and provenance for a second revision.
for (const st of ['menu.main', 'menu.focus.settings']) {
  const g = JSON.parse(readFileSync(join(golden, st + '.geom.json'), 'utf8'));
  let k = 0;
  for (const e of g.elements) if (e.id && k < 3) { e.rect = [e.rect[0] + 3.5, e.rect[1], e.rect[2], e.rect[3] + 1]; e.text = (e.text || '') + ' |x| <b> & "q"'; e.style.color = 'rgb(1, 2, 3)'; k++; }
  fix(`rev2/golden/${st}.geom.json`, JSON.stringify(g, null, 1));
}
const prov = JSON.parse(read('provenance.json'));
(prov.assets || []).forEach(a => { a.provenance = 'ai-placeholder'; });
fix('rev2/provenance.json', JSON.stringify(prov, null, 2) + '\n');

// Feedback exports: overlapping comments, a hostile text, a file that is not valid.
const comment = (n, id, text, extra = {}) => ({ n, elementId: id, idSource: 'map', stateKey: 'menu', text, status: 'open', createdAt: `2026-11-0${n}T10:00:00.000Z`, ...extra });
fix('feedback/a.json', JSON.stringify({ format: 'turboux-feedback', version: 1, project: 'live-demo', author: 'Ann', exportedAt: '2026-11-05T10:00:00.000Z',
  comments: [comment(1, 'menu.panel', 'Move it | left [x](http://e) <b>'), comment(2, 'menu.item[*]', 'Two\n lines', { rect: [1, 2, 3, 4], selector: '.menu-item' }), comment(3, 'menu.news', 'done one', { status: 'done' })] }, null, 2));
fix('feedback/b.json', JSON.stringify({ format: 'turboux-feedback', version: 1, project: 'live-demo', author: 'Bob', exportedAt: '2026-11-06T10:00:00.000Z',
  comments: [comment(1, 'menu.panel', 'Move it | left [x](http://e) <b>', { author: 'Ann', status: 'done' }), comment(4, 'shop.x', 'auto id', { idSource: 'auto', stateKey: 'nowhere' })] }, null, 2));
fix('feedback/bad.json', JSON.stringify({ format: 'other', version: 2, comments: [] }));

// Override records, normalized by the reference validator.
const { validateOverrides } = await import(pathToFileURL(join(root, 'tux/lib/overrides.mjs')).href);
const ov = validateOverrides({ version: 1, revision: 3, records: [
  { target: { id: 'menu.panel' }, screen: 'menu', css: { width: '410px', color: '#ff0000' }, note: 'wider', author: 'Ann', date: '2026-11-01T00:00:00.000Z', status: 'pending' },
  { target: { id: 'menu.news.title' }, screen: 'menu', state: 'menu.main', stateKey: 'menu', text: 'Latest news', author: 'Bob', date: '2026-11-02T00:00:00.000Z', status: 'requested' },
  { target: { path: '#stage > div:nth-child(1) > div:nth-child(2)' }, css: { 'margin-top': '4px' }, author: 'Cy', date: '2026-11-03T00:00:00.000Z', status: 'pending' },
] });
fix('overrides.json', JSON.stringify(ov.doc, null, 2) + '\n');

// Synthetic game tree (file names only) and bindings.
fix('game/Content/UI/WBP_MainMenu.uasset', '');
fix('game/Content/UI/Old/WBP_MainMenu.uasset', '');
fix('game/Content/UI/WBP_TitleScreen.uasset', '');
fix('game/Content/UI/T_Logo.uasset', '');
fix('game/Content/Maps/__ExternalActors__/A.uasset', '');
fix('game/Content/Other/X_Skip.uasset', '');
fix('game/Source/Game/UI/MenuWidget.h', '#pragma once\nUCLASS(Blueprintable, meta=(Tag="(x)"))\nclass GAME_API UMenuWidget : public UUserWidget\n{\n};\nUENUM()\nenum class EMenuMode : uint8 { A };\n');
fix('game/Source/Game/Data.h', 'USTRUCT(BlueprintType)\nstruct FMenuRow\n{\n};\nUINTERFACE()\nclass UTabbed : public UInterface {};\n');
fix('bindings/unreal.json', JSON.stringify({ format: 'turboux-bindings', version: 1, revision: 1,
  screens: { title: 'WBP_TitleScreen', menu: { widget: '/Game/UI/WBP_MainMenu.WBP_MainMenu', class: 'MenuWidget', note: 'main' }, settings: 'WBP_Settings' },
  elements: { 'menu.panel': { widget: 'Panel', class: 'UMenuWidget', verdict: 'REUSE', note: 'keep' }, 'menu.news': { asset: 'WBP_MainMenu' }, 'title.logo': { asset: 'T_Logo' } },
  assets: { 'img/logo.svg': { asset: 'T_Logo', note: 'logo' }, 'img/items/*.svg': 'T_Missing', 'none': {} } }, null, 2) + '\n');

// Concept of the menu screen: the scene of rev-1 with moved boxes, a new layer, a removed one.
writeFileSync(join(EXP, '.keep'), '');

// ---------------------------------------------------------------- phase 1: freeze
const screens = ['title', 'menu', 'collection', 'settings', 'quit', 'reset'];
tux('lint', ['lint', '--project', P, '--golden', golden, '--json', join(tmp, 'lint.json'), '--quiet']);
put('lint.json', lf(readFileSync(join(tmp, 'lint.json'), 'utf8')).replace(/"golden": "[^"]*"/, '"golden": "GOLDEN"'));
const snap = (dir, s) => {
  const d = join(P, 'screens', s);
  for (const f of readdirSync(d)) {
    if (f.startsWith('rev-')) { for (const g of readdirSync(join(d, f))) if (!g.endsWith('.png')) put(`${dir}/${s}/${f}/${g}`, lf(readFileSync(join(d, f, g), 'utf8'))); }
    else put(`${dir}/${s}/${f}`, lf(readFileSync(join(d, f), 'utf8')));
  }
};
for (const s of screens) { put(`log/freeze-${s}.txt`, tux(`freeze-${s}`, ['freeze', '--project', P, '--screen', s, '--golden', golden]).replaceAll(P, 'PROJ')); snap('freeze1', s); }

// Second revision.
for (const st of ['menu.main', 'menu.focus.settings']) cpSync(join(FIX, `rev2/golden/${st}.geom.json`), join(golden, st + '.geom.json'));
cpSync(join(FIX, 'rev2/provenance.json'), join(P, 'provenance.json'));
tux('lint2', ['lint', '--project', P, '--golden', golden, '--json', join(tmp, 'lint2.json'), '--quiet']);
put('lint2.json', lf(readFileSync(join(tmp, 'lint2.json'), 'utf8')).replace(/"golden": "[^"]*"/, '"golden": "GOLDEN"'));
for (const s of ['menu', 'collection']) { tux(`freeze2-${s}`, ['freeze', '--project', P, '--screen', s, '--golden', golden, '--note', 'second | [n](x)']); snap('freeze2', s); }
put('log/freeze-again.txt', tux('freeze-again', ['freeze', '--project', P, '--screen', 'menu', '--golden', golden]));
put('diff-menu.md', tux('diff-menu', ['freeze', 'diff', '--project', P, '--screen', 'menu', '--from', '1', '--to', '2']));
put('freeze-list.txt', tux('freeze-list', ['freeze', 'list', '--project', P]));
for (const s of screens) { tux(`scene-${s}`, ['scene', '--project', P, '--screen', s, '--out', join(tmp, `scene-${s}.json`)]); put(`scene/${s}.json`, readFileSync(join(tmp, `scene-${s}.json`), 'utf8')); }
tux('scene-rev1', ['scene', '--project', P, '--screen', 'menu', '--rev', '1', '--state', 'menu.focus.settings', '--out', join(tmp, 'scene-menu-1.json')]);
put('scene/menu-rev1.json', readFileSync(join(tmp, 'scene-menu-1.json'), 'utf8'));

// Native compare.
const contractFile = join(P, 'screens/menu/rev-2/contract.json');
const c2 = JSON.parse(readFileSync(contractFile, 'utf8'));
const e0 = c2.elements[0], r0 = e0.states[c2.states[0].id][0].rect;
fix('native/native.json', JSON.stringify({ widgets: [{ name: 'Panel', rect: [r0[0] + 0.5, r0[1], r0[2], null], pngCheck: 'ok | fine' }, { name: 'Far', rect: [0, 0, 1, 1] }] }, null, 1));
fix('native/bindings.json', JSON.stringify({ elements: { [e0.id]: { widget: 'Panel', note: 'n|1' }, [c2.elements[1].id]: 'Far', 'nope.x': 'Ghost' } }, null, 1));
put('compare.md', fixPath(tux('compare', ['freeze', 'compare', '--contract', contractFile, '--native', join(FIX, 'native/native.json'), '--bindings', join(FIX, 'native/bindings.json')])));

// ---------------------------------------------------------------- pages
tux('flow', ['flow', '--project', P, '--golden', golden, '--out', join(tmp, 'flow/flow.html')]);
put('flow.html', lf(readFileSync(join(tmp, 'flow/flow.html'), 'utf8')));
put('flow-check.txt', tux('flow-check', ['flow', '--project', P, '--check']));
tux('tracker', ['tracker', '--project', P, '--golden', golden, '--lint', join(tmp, 'lint2.json'), '--out', join(tmp, 'tracker/t.html')]);
put('tracker.html', readFileSync(join(tmp, 'tracker/t.html'), 'utf8'));
put('tracker.json', readFileSync(join(tmp, 'tracker/tracker.json'), 'utf8').replaceAll(JSON.stringify(join(tmp, 'lint2.json')).slice(1, -1), 'LINT'));
tux('kit', ['kit', '--project', P, '--out', join(tmp, 'kit.html')]);
put('kit.html', readFileSync(join(tmp, 'kit.html'), 'latin1'));

// ---------------------------------------------------------------- feedback, overrides, concept
for (const f of ['a.json', 'b.json', 'bad.json']) put(`log/feedback-import-${f}.txt`, tux(`import-${f}`, ['feedback', 'import', join(FIX, 'feedback', f), '--project', P]).replaceAll(P, 'PROJ'));
cpSync(join(FIX, 'feedback/bad.json'), join(P, 'feedback/zz-bad.json'));
put('feedback-open.md', tux('feedback-open', ['feedback', 'list', '--project', P]));
put('feedback-all.md', tux('feedback-all', ['feedback', 'list', '--project', P, '--all']));
cpSync(join(FIX, 'overrides.json'), join(P, 'overrides.json'));
put('overrides.txt', tux('overrides', ['overrides', 'list', '--project', P, '--json', join(tmp, 'ov.json'), '--md', join(tmp, 'ov.md')]));
put('overrides.json', readFileSync(join(tmp, 'ov.json'), 'utf8'));
put('overrides.md', readFileSync(join(tmp, 'ov.md'), 'utf8'));
const scene = JSON.parse(readFileSync(join(tmp, 'scene-menu.json'), 'utf8'));
const frame = scene.nodes[0];
let moved = 0;
const shift = list => { for (const n of list || []) { if (n.box && moved < 3 && !n.children.length) { n.box.x += 12; n.box.width += 2; moved++; } shift(n.children); } };
shift(frame.children);
frame.children.push({ id: 'new-layer', type: 'card', name: 'New card', box: { x: 1500, y: 900, width: 200, height: 80 }, children: [] });
const dropped = frame.children.shift();
fix('concept/concept.json', JSON.stringify({ id: 'c1', screen: 'menu', title: 'Menu concept', author: 'Dee', layers: 'layers.json', note: `dropped ${dropped.id}` }, null, 2) + '\n');
fix('concept/layers.json', JSON.stringify(scene, null, 1));
mkdirSync(join(P, 'concepts/menu/c1'), { recursive: true });
cpSync(join(FIX, 'concept'), join(P, 'concepts/menu/c1'), { recursive: true });
put('concept.txt', tux('concept', ['concept', 'diff', '--project', P, '--screen', 'menu', '--concept', 'c1', '--json', join(tmp, 'concept.json'), '--propose']).replaceAll(P, 'PROJ'));
put('concept.json', readFileSync(join(tmp, 'concept.json'), 'utf8').replaceAll(JSON.stringify(P).slice(1, -1), 'PROJ'));
put('overrides-after-concept.json', readFileSync(join(P, 'overrides.json'), 'utf8'));

// ---------------------------------------------------------------- game index and bindings
const game = join(tmp, 'game');
cpSync(join(FIX, 'game'), game, { recursive: true });
mkdirSync(join(game, 'Content/Maps/__ExternalActors__'), { recursive: true });
const manifest = JSON.parse(read('project.json'));
manifest.game = { root: game, content: ['Content'], source: ['Source'], assetPrefixes: ['WBP_', 'T_'], skipDirs: ['Other'] };
writeFileSync(join(P, 'project.json'), JSON.stringify(manifest, null, 2) + '\n');
cpSync(join(FIX, 'bindings'), join(P, 'bindings'), { recursive: true });
tux('unreal-index', ['unreal', 'index', '--project', P]);
const normIndex = text => { const j = JSON.parse(text); j.root = 'GAME'; j.stats.ms = 0; for (const a of j.assets) a.modified = 'MTIME'; return JSON.stringify(j, null, 1) + '\n'; };
put('unreal-index.json', normIndex(readFileSync(join(P, '.turboux/unreal-index.json'), 'utf8')));
const normIdx = text => text.replace(/"modified": "[^"]+"/g, '"modified": "MTIME"');
put('unreal-resolve.txt', tux('unreal-resolve', ['unreal', 'resolve', '--project', P, '--json', join(tmp, 'resolve.json')]));
put('unreal-resolve.json', normIdx(readFileSync(join(tmp, 'resolve.json'), 'utf8')));
put('unreal-search.txt', tux('unreal-search', ['unreal', 'search', '--project', P, '--query', 'menu']));
put('unreal-search-all.txt', tux('unreal-search-all', ['unreal', 'search', '--project', P, '--limit', '3']));
tux('unreal-plan', ['unreal', 'provenance-plan', '--project', P, '--out', join(tmp, 'plan.json')]);
put('unreal-plan.json', normIdx(readFileSync(join(tmp, 'plan.json'), 'utf8')));
put('log/freeze3.txt', tux('freeze3-title', ['freeze', '--project', P, '--screen', 'title', '--golden', golden]).replaceAll(P, 'PROJ'));
snap('freeze3', 'title');

// ---------------------------------------------------------------- layouts and canvas
const { layoutFlow } = await import(pathToFileURL(join(root, 'tux/lib/flow-data.mjs')).href);
const { buildCanvasDoc } = await import(pathToFileURL(join(root, 'tux/lib/canvas-doc.mjs')).href);
const { liveSeedLayout } = await import(pathToFileURL(join(root, 'src/live-layout.js')).href);
const { parseSpec } = await import(pathToFileURL(join(root, 'src/spec.js')).href);
const layoutJson = L => JSON.stringify({ nodes: Object.fromEntries(L.nodes), lanes: L.lanes, cols: L.cols, width: L.width, height: L.height }, null, 1) + '\n';
const flow = JSON.parse(read('flow.json'));
const statesDoc = JSON.parse(read('states.json'));
put('layout-demo.json', layoutJson(layoutFlow(flow)));
put('layout-demo-main.json', layoutJson(layoutFlow(flow, { groups: ['main'] })));
// Synthetic flow of 44 screens in 5 groups with back, global and loop edges.
const groups = ['boot', 'front', 'shop', 'social', 'popups'];
const big = { version: 1, start: 's0', groups: groups.map(g => ({ id: g, title: g.toUpperCase() })), screens: [], edges: [] };
for (let i = 0; i < 44; i++) big.screens.push({ id: `s${i}`, title: `Screen ${i}`, group: groups[(i * 7) % 5], pattern: i % 3 ? 'list' : ['tabs', 'popup'], states: [`s${i}.main`] });
for (let i = 1; i < 44; i++) big.edges.push({ from: `s${Math.floor((i - 1) / 3)}`, to: `s${i}`, via: `open ${i}` });
for (let i = 3; i < 44; i += 4) big.edges.push({ from: `s${i}`, to: `s${Math.floor((i - 1) / 3)}`, via: 'Back', kind: 'back' });
for (let i = 5; i < 44; i += 9) big.edges.push({ from: `s${i}`, to: 's1', via: 'Menu', kind: 'global' });
big.edges.push({ from: 's40', to: 's2', via: 'loop' });
fix('flow44.json', JSON.stringify(big, null, 1));
put('layout-44.json', layoutJson(layoutFlow(big)));
const seed = (f, opts) => JSON.stringify(liveSeedLayout({ start: f.start, screens: f.screens.map(s => ({ id: s.id, group: s.group || '' })), edges: f.edges || [], groups: (f.groups || []).map(g => g.id) }, opts), null, 1) + '\n';
put('seed-demo.json', seed(flow));
put('seed-44.json', seed(big));
const canvas = (proj, f, states) => {
  const doc = buildCanvasDoc({ project: proj, flow: f, states });
  const check = parseSpec(JSON.stringify(doc));
  return JSON.stringify({ doc, warnings: doc.warnings, bytes: doc.bytes, positions: doc.positions, lanes: doc.lanes, schemaOk: !!check }, null, 1) + '\n';
};
put('canvas-demo.json', canvas(manifest, flow, statesDoc.states));
put('canvas-44.json', canvas({ id: 'big', title: 'Big', stage: { designWidth: 1280, designHeight: 720 } }, big, big.screens.map(s => ({ id: s.states[0], title: 'State ' + s.id }))));

put('exits.json', JSON.stringify(exits, null, 1) + '\n');
rmSync(tmp, { recursive: true, force: true });
console.log(`expected files written; exits: ${JSON.stringify(exits)}`);
