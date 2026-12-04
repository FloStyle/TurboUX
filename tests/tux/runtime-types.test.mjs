// typed/runtime without a browser: the message validators (both directions), the config parser
// (bounds, service base, expressions), the record model options, and the generated bundle is up
// to date with its TypeScript source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { staleRuntime } from '../../tools/package-runtime.mjs';
import { validateRecord, recordId, styleText, cssText } from '../../tux/lib/overrides.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// The modules under test, bundled in memory as one ES module.
async function load() {
  const r = await build({
    stdin: { contents: "export * from './messages'; export { parseConfig } from './config';", resolveDir: join(root, 'typed', 'runtime'), loader: 'ts' },
    bundle: true, write: false, format: 'esm', target: 'es2020', platform: 'neutral', logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(r.outputFiles[0].text).toString('base64'));
}
const mod = load();

test('the generated runtime files are up to date with typed/runtime', async () => {
  assert.deepEqual(await staleRuntime(), [], 'run node tools/package-runtime.mjs');
});

test('parseMessage: every message to the page, malformed and unknown ones are dropped', async () => {
  const { parseMessage } = await mod;
  const good = [
    [{ tux: 'enter', state: 's.a' }, { tux: 'enter', state: 's.a' }],
    [{ tux: 'enter', state: 's.a', reload: false }, { tux: 'enter', state: 's.a', reload: false }],
    [{ tux: 'mode', edit: true, grid: false, panel: true, extra: 1 }, { tux: 'mode', edit: true, grid: false, panel: true }],
    [{ tux: 'select', id: 'a.b[*]', index: 2 }, { tux: 'select', id: 'a.b[*]', index: 2 }],
    [{ tux: 'select', id: null }, { tux: 'select', id: null }],
    [{ tux: 'reload', what: 'overrides' }, { tux: 'reload', what: 'overrides' }],
    [{ tux: 'layout', scale: 0.42 }, { tux: 'layout', scale: 0.42 }],
    [{ tux: 'user', name: 'Ann Lee' }, { tux: 'user', name: 'Ann Lee' }],
    [{ tux: 'insert', component: 'card.item', at: [700, 400] }, { tux: 'insert', component: 'card.item', at: [700, 400] }],
    [{ tux: 'insert', component: 'card.item', at: null }, { tux: 'insert', component: 'card.item', at: null }],
    [{ tux: 'concept', url: '/live/p/c.png', opacity: 0.5, blend: 'difference' }, { tux: 'concept', url: '/live/p/c.png', opacity: 0.5, blend: 'difference' }],
    [{ tux: 'concept', url: null }, { tux: 'concept', url: null, opacity: null, blend: 'normal' }],
    [{ tux: 'tree', watch: true }, { tux: 'tree', watch: true }],
    [{ tux: 'tree' }, { tux: 'tree' }],
  ];
  for (const [inp, want] of good) assert.deepEqual(parseMessage(inp), want, JSON.stringify(inp));
  const bad = [
    null, 'enter', [], { state: 's.a' }, { tux: 'nope' }, { tux: 'leave' }, { tux: 'ready' },
    { tux: 'enter' }, { tux: 'enter', state: 's.a', reload: 'no' }, { tux: 'enter', state: 'x'.repeat(601) }, { tux: 'enter', state: 1 },
    { tux: 'mode', edit: 'yes' }, { tux: 'mode', inspect: 1 }, { tux: 'mode', panel: null },
    { tux: 'select', id: {} }, { tux: 'select', id: 'a', index: 0 }, { tux: 'select', id: 'a', index: 1.5 },
    { tux: 'reload', what: 'all' }, { tux: 'layout', scale: 0 }, { tux: 'layout', scale: -1 }, { tux: 'layout', scale: 'big' }, { tux: 'layout', scale: Infinity },
    { tux: 'user', name: 3 }, { tux: 'insert', at: [1, 2] }, { tux: 'insert', component: 'c', at: [1] }, { tux: 'insert', component: 'c', at: ['1', 2] }, { tux: 'insert', component: 'c', at: [NaN, 2] },
    { tux: 'concept', url: 5 }, { tux: 'concept', url: '/live/a.png', blend: 'multiply' }, { tux: 'concept', url: '/live/a.png', opacity: 'half' }, { tux: 'concept', url: '/live/a.png', opacity: {} },
    { tux: 'tree', watch: 'on' },
  ];
  for (const inp of bad) assert.equal(parseMessage(inp), null, JSON.stringify(inp));
  // An inherited field never counts: only own fields are read.
  assert.equal(parseMessage(Object.create({ tux: 'mode', edit: true })), null);
});

test('parseParentMessage: the messages to the application', async () => {
  const { parseParentMessage } = await mod;
  const stage = { x: 0, y: 0, width: 1920, height: 1080, scale: 1, window: [1920, 1080] };
  assert.deepEqual(parseParentMessage({ tux: 'ready', project: 'p', build: { mode: 'dev' }, ok: true, embed: true, entering: null, stage }), { tux: 'ready', project: 'p', build: { mode: 'dev' }, ok: true, embed: true, entering: null, stage });
  assert.deepEqual(parseParentMessage({ tux: 'entered', state: 's', ok: true, error: null, key: 'k' }), { tux: 'entered', state: 's', ok: true, error: null, key: 'k' });
  assert.deepEqual(parseParentMessage({ tux: 'state', key: 'k', screen: 'a', state: 's', via: 'when', candidates: ['a', 'b'] }), { tux: 'state', key: 'k', screen: 'a', state: 's', via: 'when', candidates: ['a', 'b'] });
  assert.deepEqual(parseParentMessage({ tux: 'selected', element: null, id: 'x', error: 'not on screen' }), { tux: 'selected', element: null, id: 'x', error: 'not on screen' });
  assert.deepEqual(parseParentMessage({ tux: 'changed', what: 'feedback' }), { tux: 'changed', what: 'feedback' });
  assert.deepEqual(parseParentMessage({ tux: 'inserted', component: 'c', ok: false, error: 'unknown component' }), { tux: 'inserted', component: 'c', ok: false, error: 'unknown component' });
  assert.deepEqual(parseParentMessage({ tux: 'concept', ok: false, error: 'e' }), { tux: 'concept', ok: false, error: 'e' });
  assert.deepEqual(parseParentMessage({ tux: 'tree', screen: null, state: null, key: 'k', nodes: [{ id: 'a', index: null, path: '#S > a', component: null, rect: [1, 2, 3, 4], depth: 0, inserted: null }] }).nodes.length, 1);
  assert.deepEqual(parseParentMessage({ tux: 'leave' }), { tux: 'leave' });
  for (const bad of [{ tux: 'ready', ok: 'yes', embed: true, project: null, entering: null }, { tux: 'state', key: 1, screen: null, state: null, via: null }, { tux: 'state', key: 'k', screen: null, state: null, via: 'magic' },
    { tux: 'selected', element: { id: 'x', idSource: 'other', rect: [0, 0, 1, 1] } }, { tux: 'tree', key: 'k', screen: null, state: null, nodes: [{ id: 'a', rect: [1, 2, 3] }] }, { tux: 'enter', state: 's' }])
    assert.equal(parseParentMessage(bad), null, JSON.stringify(bad));
});

test('parseConfig: bounds, a service base on this origin only, expressions keep their type', async () => {
  const { parseConfig } = await mod;
  const c = parseConfig({
    project: { id: 'p', stage: { selector: '#S', designWidth: 1920, chrome: { hide: ['.a', 5], css: '.x{}' } }, runtime: { ready: 'ok()', stateKey: 3 } },
    ids: [{ screen: 'a', when: 'true', elements: [{ id: 'a.b', selector: '.b' }, { id: 'bad' }] }, { screen: 'b', elements: [] }, { screen: 'c', when: 'x == 1', elements: [] }, 'junk'],
    states: [{ id: 's', setup: ["go('a')", { advance: 20 }, { key: 'Enter' }, { idle: true, timeout: 9000 }, { wait: 'ready()', timeout: 50 }, { nothing: 1 }], settleMs: 'slow' }, { title: 'no id' }],
    service: { base: '/api/live/p/' }, overrides: { revision: 3, records: [{}, {}] }, screenOrder: ['a', 7],
  });
  assert.equal(c.project.stage.selector, '#S');
  assert.equal(c.project.stage.designHeight, null);
  assert.deepEqual(c.project.stage.chrome, { hide: ['.a'], css: '.x{}' });
  assert.equal(c.project.runtime.ready, 'ok()');
  assert.equal(c.project.runtime.stateKey, null, 'a number is not an expression');
  assert.deepEqual(c.ids.map(m => [m.screen, m.when.kind, m.elements.length]), [['a', 'shared', 1], ['b', 'always', 0], ['c', 'expr', 0]]);
  assert.deepEqual(c.states.length, 1);
  assert.deepEqual(c.states[0].setup.map(s => s.kind), ['eval', 'advance', 'key', 'idle', 'wait', 'none']);
  assert.equal(c.states[0].setup[3].ms, 2000, 'idle is bounded');
  assert.equal(c.states[0].settleMs, null);
  assert.deepEqual(c.service, { base: '/api/live/p' });
  assert.deepEqual(c.overrides, { revision: 3, records: [{}, {}] });
  assert.deepEqual(c.screenOrder, ['a']);
  for (const base of ['//evil.example/api', 'https://evil.example/api', '/\\evil.example', 'api/live', '/api live']) assert.equal(parseConfig({ service: { base } }).service, null, base);
  const empty = parseConfig(undefined);
  assert.equal(empty.project.stage.selector, 'body');
  assert.deepEqual([empty.ids, empty.states, empty.screens, empty.components], [[], [], [], []]);
  assert.equal(parseConfig({ ids: new Array(5000).fill({ elements: [] }) }).ids.length, 2000, 'lists are bounded');
});

test('record model: one implementation for the page and Node; the page keeps a given ID', () => {
  const rec = { target: { id: 'a.b' }, css: { color: '#fff' }, id: 'o-1' };
  assert.match(validateRecord(rec).errors.join(), /id must be/);
  const kept = validateRecord(rec, { keepId: true });
  assert.ok(kept.ok); assert.equal(kept.record.id, 'o-1');
  assert.equal(validateRecord({ ...rec, id: 'o 1' }, { keepId: true }).ok, false, 'an ID that is not printable text is refused');
  assert.equal(validateRecord({ ...rec, id: undefined }, { keepId: true }).record.id, recordId({ id: 'a.b' }, null), 'no ID: the ID of the target and scope');
  const rules = cssText([{ target: { path: '#S > p' }, css: { opacity: '0' } }], { stage: '#S' });
  assert.equal(styleText([{ target: { path: '#S > p' }, css: { opacity: '0' } }], { stage: '#S' }), '@layer turboux-override{\n' + rules + '\n}');
  assert.equal(styleText([], {}), '', 'no rule: no style text');
});
