// tux build for live use (live-contract.md 6): states, screen table, grid, overrides and service in
// the config; the live bridge after the config; the override style only when there are records;
// --no-overrides; buildHtml options of the server (service, golden). No browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand, toolDir } from './helpers/run-command.mjs';
import { writeFixture } from './fixtures/legacy-page.mjs';
import { buildHtml, normalizeGrid, screenOrder, screenTable } from '../../tux/commands/build.mjs';
import { loadProject } from '../../tux/lib/project.mjs';
import { recordId } from '../../tux/lib/overrides.mjs';

async function project(d) {
  const proj = join(d, 'proj');
  const s = await runCommand('split', ['--from', writeFixture(join(d, 'src')), '--project', proj, '--id', 'fx', '--title', 'Fixture', '--stage', '#S']);
  assert.equal(s.code, 0, s.out);
  const w = (f, v) => { mkdirSync(join(proj, f, '..'), { recursive: true }); writeFileSync(join(proj, f), JSON.stringify(v)); };
  w('ids/a.json', { screen: 'a', elements: [{ id: 'a.x', selector: '.x' }] });
  w('states.json', { version: 1, defaults: { before: ['x = 1'], settleMs: 300 }, states: [{ id: 'a.one', title: 'One', setup: ['go(1)', { advance: 50 }], expect: 'ok' }, { id: 'b.one', setup: [] }] });
  w('flow.json', { version: 1, screens: [{ id: 'A', title: 'Screen A', group: 'g', default: 'a.one', states: ['a.one'] }, { id: 'B', title: 'Screen B', group: 'g', states: ['b.one'] }], edges: [] });
  w('golden/index.json', { states: [{ id: 'a.one', stateKey: 'k/a', status: 'ok' }, { id: 'b.one', stateKey: 'k/b', status: 'ok' }] });
  w('overrides.json', { version: 1, revision: 0, records: [] });
  return proj;
}
const config = html => JSON.parse(/<script id="tux-config">window\.__TUX__ = ([\s\S]*?);<\/script>/.exec(html)[1]);

test('live build: config fields, bridge order, no override style for an empty list', async () => {
  const d = mkdtempSync(join(tmpdir(), 'tux-live-build-'));
  try {
    const proj = await project(d);
    const r = await runCommand('build', ['--project', proj, '--out', join(d, 'dev')]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /overrides: 0 record\(s\)/);
    const html = readFileSync(join(d, 'dev', 'index.html'), 'latin1');
    const cfg = config(html);
    assert.deepEqual(cfg.states.map(s => [s.id, s.screen]), [['a.one', 'A'], ['b.one', 'B']]);
    assert.deepEqual(cfg.states[0].setup, ['go(1)', { advance: 50 }]);
    assert.equal(cfg.states[0].expect, 'ok');
    assert.deepEqual(cfg.stateDefaults, { before: ['x = 1'], settleMs: 300 });
    assert.deepEqual(cfg.screens, [{ id: 'A', title: 'Screen A', group: 'g', default: 'a.one', states: ['a.one'], keys: ['k/a'] }, { id: 'B', title: 'Screen B', group: 'g', default: 'b.one', states: ['b.one'], keys: ['k/b'] }]);
    assert.deepEqual(cfg.overrides, { version: 1, revision: 0, records: [] });
    assert.equal(cfg.service, undefined, 'the CLI has no service');
    const iCfg = html.indexOf('id="tux-config"'), iLive = html.indexOf('<script id="tux-live">'), iOvl = html.indexOf('<script id="tux-overlay">');
    assert.ok(iCfg > 0 && iLive > iCfg && iOvl > iLive, 'config, bridge, overlay');
    assert.ok(!html.includes('id="tux-overrides"'), 'no style element for an empty list');

    const nr = await runCommand('build', ['--project', proj, '--out', join(d, 'dev2'), '--no-overrides']);
    assert.equal(nr.code, 0); assert.match(nr.out, /overrides: left out/);
    assert.equal(config(readFileSync(join(d, 'dev2', 'index.html'), 'latin1')).overrides, undefined);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('live build: records give one style element; invalid records are skipped with a warning; server options', async () => {
  const d = mkdtempSync(join(tmpdir(), 'tux-live-build-'));
  try {
    const proj = await project(d);
    const good = { target: { id: 'a.x' }, state: null, css: { translate: '5px 0px' }, author: 'ann', date: '2026-12-03T00:00:00Z', status: 'pending' };
    good.id = recordId(good.target, null);
    writeFileSync(join(proj, 'overrides.json'), JSON.stringify({ version: 1, revision: 3, records: [good, { target: { id: 'a.x' }, css: { color: 'url(x)' } }] }));
    const warnings = [];
    const { html, info } = buildHtml(loadProject(proj), { mode: 'single', toolDir, service: { base: '/api/live/fx' }, golden: join(proj, 'golden'), warn: m => warnings.push(m) });
    assert.equal(info.overrides, 1);
    assert.match(warnings.join('\n'), /records\[1\].*forbidden.*record skipped/);
    assert.match(html, /<style id="tux-overrides">@layer turboux-override\{\n#S \.x\{translate:5px 0px !important\}\n\}<\/style>/);
    const cfg = config(html);
    assert.deepEqual(cfg.service, { base: '/api/live/fx' });
    assert.equal(cfg.overrides.revision, 3);
    assert.ok(html.indexOf('id="tux-overrides"') < html.indexOf('<script id="tux-overlay">'));
    // Without the golden index: the table has no keys, and a warning says so.
    const w2 = [];
    buildHtml(loadProject(proj), { mode: 'dev', toolDir, golden: join(d, 'none'), warn: m => w2.push(m) });
    assert.match(w2.join('\n'), /no golden index\.json/);
    assert.deepEqual(screenTable({ screens: [{ id: 'A', states: ['a'] }] }, join(d, 'none'), () => {})[0].keys, []);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('normalizeGrid: columns and margins give the lint lines; plain v/h pass; no line gives null', () => {
  const g = normalizeGrid({ design: [1920, 1080], vertical: { margin: 76, columns: 15, columnWidth: 88, gutter: 32 }, horizontal: { lines: [0, 52, 1080] }, tolerance: 0.5 });
  assert.equal(g.v.length, 32); assert.deepEqual(g.v.slice(0, 4), [0, 76, 164, 196]); assert.equal(g.v.at(-2), 1844);
  assert.deepEqual(g.h, [0, 52, 1080]); assert.equal(g.step, 8);
  assert.deepEqual(normalizeGrid({ v: [1, 2], h: [], step: 4 }), { design: null, v: [1, 2], h: [], step: 4, tolerance: 0.5 });
  assert.equal(normalizeGrid({ columns: 12 }), null);
});

test('live build: screen `when` expressions, their order (flow.screenOrder) and own "before" steps of a state', async () => {
  const d = mkdtempSync(join(tmpdir(), 'tux-live-build-'));
  try {
    const proj = await project(d);
    const flow = JSON.parse(readFileSync(join(proj, 'flow.json'), 'utf8'));
    flow.screens[0].when = "page == 'a'";
    flow.screens[1].when = "page == 'b' && popup";
    flow.screens.push({ id: 'C', title: 'No expression', group: 'g', states: [] });
    flow.screenOrder = ['B', 'nope', 'B'];
    writeFileSync(join(proj, 'flow.json'), JSON.stringify(flow));
    const states = JSON.parse(readFileSync(join(proj, 'states.json'), 'utf8'));
    states.states[1].before = ['x = 2'];
    writeFileSync(join(proj, 'states.json'), JSON.stringify(states));
    const cfg = config(buildHtml(loadProject(proj), { mode: 'dev', toolDir, golden: join(proj, 'golden') }).html);
    assert.deepEqual(cfg.screens.map(s => [s.id, s.when]), [['A', "page == 'a'"], ['B', "page == 'b' && popup"], ['C', undefined]]);
    assert.deepEqual(cfg.screenOrder, ['B', 'A'], 'given order first, unknown and repeated ids dropped, then flow order; no screen without an expression');
    assert.deepEqual(screenOrder({ screens: [{ id: 'A', when: 'x' }, { id: 'B', when: ' ' }] }), ['A']);
    assert.equal(cfg.states[0].before, undefined, 'defaults.before applies');
    assert.deepEqual(cfg.states[1].before, ['x = 2']);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('live build: components (template sanitized again, path kept in the folder) and tokens in the config; insert records checked against the registry', async () => {
  const d = mkdtempSync(join(tmpdir(), 'tux-live-build-'));
  try {
    const proj = await project(d);
    mkdirSync(join(proj, 'components', 'templates'), { recursive: true }); mkdirSync(join(proj, 'tokens'), { recursive: true });
    writeFileSync(join(proj, 'components', 'templates', 'badge.html'), '<div class="badge" onclick="x()"><span data-tux-prop="label">New</span><script>alert(1)</script></div>');
    writeFileSync(join(d, 'secret.html'), '<b>outside</b>');
    writeFileSync(join(proj, 'components', 'components.json'), JSON.stringify({ version: 1, revision: 1, components: [
      { id: 'badge', title: 'Badge', template: 'templates/badge.html', props: [{ name: 'label', kind: 'text' }], status: 'mapped' },
      { id: 'escape', title: 'Escape', template: '../../secret.html', props: [] }, { id: 'cand', title: 'Candidate', template: null, status: 'candidate' }] }));
    writeFileSync(join(proj, 'tokens', 'tokens.json'), JSON.stringify({ version: 1, revision: 1, groups: { color: [{ name: 'color.red.1', value: '#f00', uses: 3 }], fontSize: [{ name: 'size.1', value: '20px' }], radius: [], fontFamily: [] }, near: [] }));
    const ins = { op: 'insert', id: 'i-abcdef1', component: 'badge', target: { path: '#S' }, css: { translate: '1px 2px' }, status: 'pending' };
    writeFileSync(join(proj, 'overrides.json'), JSON.stringify({ version: 1, revision: 1, records: [ins, { ...ins, id: 'i-abcdef2', component: 'nope' }] }));
    const warnings = [];
    const { html, info } = buildHtml(loadProject(proj), { mode: 'dev', toolDir, golden: join(proj, 'golden'), warn: m => warnings.push(m) });
    const cfg = config(html);
    assert.deepEqual(cfg.components, [{ id: 'badge', title: 'Badge', pattern: null, status: 'mapped', template: '<div class="badge"><span data-tux-prop="label">New</span></div>', props: [{ name: 'label', kind: 'text' }] }]);
    assert.deepEqual(cfg.tokens, { color: [{ name: 'color.red.1', value: '#f00' }], fontSize: [{ name: 'size.1', value: '20px' }], radius: [], fontFamily: [] });
    assert.deepEqual([info.components, info.tokens, info.overrides], [1, 2, 1]);
    assert.match(warnings.join('\n'), /escape: template \.\.\/\.\.\/secret\.html not found/);
    assert.match(warnings.join('\n'), /component nope is not in the component registry/);
    assert.ok(!html.includes('<b>outside</b>'));
    assert.match(html, /<style id="tux-overrides">@layer turboux-override\{\n#S \[data-tux-inserted="i-abcdef1"\]\{translate:1px 2px !important\}\n\}<\/style>/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
