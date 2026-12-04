// tux flow: validation, layout and the page, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from './helpers/run-command.mjs';
import { checkFlow, layoutFlow, drawEdges, defaultState } from '../../tux/lib/flow-data.mjs';
import { encodeJpeg, downscale } from '../../tux/lib/flow-image.mjs';
import { encodePng } from '../../tux/lib/golden-png.mjs';

const flow = () => ({
  version: 1, start: 'a',
  groups: [{ id: 'g1', title: 'One' }, { id: 'g2', title: 'Two' }],
  screens: [
    { id: 'a', title: 'A', group: 'g1', pattern: 'list', states: ['a.1'] },
    { id: 'b', title: 'B', group: 'g1', pattern: ['tabs', 'tile.grid'], states: ['b.1', 'b.2'], default: 'b.2' },
    { id: 'p', title: 'Pop', group: 'g2', pattern: 'popup', states: ['p.1'] },
    { id: 'm', title: 'Menu', group: 'g2', pattern: 'list', states: ['m.1'] },
  ],
  edges: [
    { from: 'a', to: 'b', via: 'tile B', input: 'A' },
    { from: 'b', to: 'a', via: 'Back', input: 'B', kind: 'back' },
    { from: 'b', to: 'p', via: 'open', input: 'X' },
    { from: 'p', to: 'b', via: 'close', kind: 'back' },
    { from: 'b', to: 'm', via: 'Menu', kind: 'global' },
  ],
});
const states = () => ['a.1', 'b.1', 'b.2', 'p.1', 'm.1'].map(id => ({ id, title: id }));

test('checkFlow accepts a clean flow and maps states to screens', () => {
  const r = checkFlow(flow(), states());
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.stateScreen.get('b.2'), 'b');
  assert.deepEqual(r.screenStates.get('b'), ['b.1', 'b.2']);
  assert.equal(defaultState(flow().screens[1], r.screenStates), 'b.2');
});

test('checkFlow warns on unknown screens, screens with no state, states with no screen', () => {
  const f = flow();
  f.edges.push({ from: 'a', to: 'zz', via: 'nowhere' });
  f.screens.push({ id: 'empty', title: 'E', group: 'g1', pattern: 'weird' });
  const st = [...states(), { id: 'orphan' }, { id: 'tagged', screen: 'ghost' }];
  const r = checkFlow(f, st);
  const all = r.warnings.join('\n');
  assert.match(all, /unknown screen "zz" in to/);
  assert.match(all, /screen "empty" has no state/);
  assert.match(all, /pattern "weird"/);
  assert.match(all, /state "orphan" belongs to no screen/);
  assert.match(all, /state "tagged" has screen "ghost", which is not in the flow/);
  assert.deepEqual(r.errors, []);
});

test('checkFlow uses the screen field of a state and reports a conflict with flow.json', () => {
  const st = states(); st[0].screen = 'b';
  const r = checkFlow(flow(), st);
  assert.match(r.warnings.join('\n'), /state "a.1": screen "b" in states.json, "a" in flow.json/);
  const f = flow(); f.screens.push({ id: 'a', group: 'g1' });
  assert.match(checkFlow(f, states()).errors.join('\n'), /defined twice/);
});

test('layoutFlow: BFS columns, lanes per group, global-only screens after their opener', () => {
  const L = layoutFlow(flow());
  assert.equal(L.nodes.get('a').col, 0);
  assert.equal(L.nodes.get('b').col, 1);
  assert.equal(L.nodes.get('p').col, 2);
  assert.equal(L.nodes.get('m').col, 2, 'a screen reached only by a global edge goes after its opener');
  assert.deepEqual(L.lanes.map(l => l.id), ['g1', 'g2']);
  assert.ok(L.nodes.get('p').y > L.nodes.get('b').y, 'lane g2 is below lane g1');
  const only = layoutFlow(flow(), { groups: ['g2'] });
  assert.deepEqual([...only.nodes.keys()].sort(), ['m', 'p']);
});

test('drawEdges folds a back edge into its forward edge', () => {
  const e = drawEdges(flow());
  assert.equal(e.find(x => x.from === 'b' && x.to === 'a').folded, true);
  assert.equal(e.find(x => x.from === 'p' && x.to === 'b').folded, true);
  assert.equal(e.find(x => x.kind === 'global').folded, false);
});

test('encodeJpeg writes a baseline JPEG with the right size', () => {
  const W = 40, H = 24, data = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) { data[i * 4] = i % 256; data[i * 4 + 1] = (i * 7) % 256; data[i * 4 + 2] = 128; data[i * 4 + 3] = 255; }
  const small = downscale({ width: W, height: H, data }, 20, 12);
  assert.equal(small.data.length, 20 * 12 * 4);
  const jpg = encodeJpeg(small);
  assert.deepEqual([...jpg.subarray(0, 2)], [0xff, 0xd8]);
  assert.deepEqual([...jpg.subarray(-2)], [0xff, 0xd9]);
  const sof = jpg.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(sof > 0);
  assert.equal(jpg.readUInt16BE(sof + 5), 12);
  assert.equal(jpg.readUInt16BE(sof + 7), 20);
});

test('tux flow writes one self-contained page and fails on a broken flow', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tux-flow-'));
  try {
    const proj = join(root, 'proj'), gold = join(root, 'gold');
    mkdirSync(proj); mkdirSync(gold);
    writeFileSync(join(proj, 'project.json'), JSON.stringify({ id: 'demo', title: 'Demo </script> menus' }));
    writeFileSync(join(proj, 'states.json'), JSON.stringify({ version: 1, states: states() }));
    writeFileSync(join(proj, 'flow.json'), JSON.stringify(flow()));
    const px = Buffer.alloc(32 * 18 * 4, 200);
    writeFileSync(join(gold, 'b.2.png'), encodePng({ width: 32, height: 18, data: px }));
    const out = join(root, 'out', 'flow.html');
    const r = await runCommand('flow', ['--project', proj, '--golden', gold, '--out', out]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /4 screens, 5 edges, 2 groups, 5 of 5 states mapped, 0 warning/);
    const html = readFileSync(out, 'utf8');
    assert.match(html, /data:image\/jpeg;base64,/);
    assert.doesNotMatch(html, /(src|href)="https?:/, 'no network reference');
    assert.doesNotMatch(html, /Demo <\/script>/, 'the title is escaped');
    assert.ok(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(html), 'ASCII only');
    assert.match(html, /function layoutFlow/);

    writeFileSync(join(proj, 'flow.json'), JSON.stringify({ version: 1, screens: [] }));
    const bad = await runCommand('flow', ['--project', proj, '--out', out]);
    assert.equal(bad.code, 1);
    assert.match(bad.out, /screens is empty/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
