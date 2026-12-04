import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { forbiddenNames } from './tux/helpers/markers.mjs';
import { parseSpec } from '../src/spec.js';
// The live host is TypeScript (typed/live/host): node runs its pure modules directly.
import * as T from '../typed/live/host/logic.ts';
import { liveSeedLayout, liveGraphOf } from '../typed/live/host/layout.ts';
const { liveFrameBox, LIVE_LEAVE, liveBadges, liveProjectOf } = T;
import { buildCanvasDoc } from '../tux/lib/canvas-doc.mjs';

const evidence = { status: 'proposed', method: 'source-review', note: 'Test document.' };
function liveDoc(change = screen => screen) {
  const live = { project: 'demo.live', screen: 'home', defaultState: 'home.main', states: [{ id: 'home.main', title: 'Home' }, { id: 'home.focus', title: 'Home, focus moved' }], pattern: ['list'] };
  const home = { id: 'home', kind: 'screen', title: 'Home', description: 'Live screen.', evidence, controls: [], reference: { image: '/live/demo.live/thumb/home.main.png', alt: 'Home', width: 1920, height: 1080, evidence, hotspots: [] }, live };
  return { version: 1, id: 'demo.live', title: 'Live demo', start: 'home', settings: [], actions: [], screens: [change(home)] };
}
const parse = doc => parseSpec(JSON.stringify(doc));

test('spec accepts the live screen field and a service picture of the same project only', () => {
  const spec = parse(liveDoc());
  assert.equal(spec.screens.get('home').live.defaultState, 'home.main');
  assert.equal(parse(liveDoc(s => ({ ...s, live: { ...s.live, pattern: 'list' } }))).screens.size, 1);
  assert.throws(() => parse(liveDoc(s => { const { live, ...rest } = s; return rest; })), /reference\.image/);
  assert.throws(() => parse(liveDoc(s => ({ ...s, reference: { ...s.reference, image: '/live/other.project/thumb/home.main.png' } }))), /reference\.image/);
  assert.throws(() => parse(liveDoc(s => ({ ...s, reference: { ...s.reference, image: '/live/demo.live/thumb/../x.png' } }))), /reference\.image/);
  assert.throws(() => parse(liveDoc(s => ({ ...s, live: { ...s.live, defaultState: 'missing' } }))), /defaultState/);
  assert.throws(() => parse(liveDoc(s => ({ ...s, live: { ...s.live, url: 'http://example.test' } }))), /unknown field "url"/);
  assert.throws(() => parse(liveDoc(s => ({ ...s, live: { ...s.live, states: [] } }))), /states/);
  assert.throws(() => parse(liveDoc(s => ({ ...s, live: { ...s.live, states: [...s.live.states, { id: 'home.main', title: 'Again' }] } }))), /duplicate/);
  assert.throws(() => parse(liveDoc(s => ({ ...s, live: { ...s.live, states: Array.from({ length: 65 }, (_, i) => ({ id: 'state-' + i, title: 'S' })), defaultState: 'state-0' } }))), /states/);
});

test('live frame box keeps the 16:9 design size inside the canvas, small box for picture in picture', () => {
  for (const [w, h] of [[1600, 1000], [1000, 700], [700, 900]]) {
    const box = liveFrameBox(w, h, { bar: 80 });
    assert.ok(Math.abs(box.width / box.height - 1920 / 1080) < 1e-9);
    assert.ok(box.left >= 0 && box.left + box.width <= w + 1e-9 && box.top >= 80 && box.top + box.height <= h);
  }
  const pip = liveFrameBox(1600, 1000, { pip: true });
  assert.ok(pip.width <= 480 && pip.left + pip.width <= 1600 - 16);
  assert.equal(LIVE_LEAVE.test({ altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, code: 'KeyX' }), true);
  for (const code of ['Escape', 'Backspace', 'KeyE', 'KeyG', 'KeyI']) assert.equal(LIVE_LEAVE.test({ altKey: true, shiftKey: true, code }), false);
});

test('live badges and project detection read only the given data', () => {
  const screen = liveDoc().screens[0];
  assert.equal(liveProjectOf(liveDoc()), 'demo.live');
  assert.equal(liveProjectOf({ screens: [{ id: 'a' }] }), null);
  assert.equal(T.liveScreen(screen).states.length, 2);
  assert.deepEqual(liveBadges(T.liveScreen(screen).states.length, null).map(b => b.kind), ['states']);
  const badges = liveBadges(2, T.screenFacts({ evidence: 'E2', comments: { open: 3, total: 5 }, lint: { error: 2, warning: 1 } }));
  assert.deepEqual(badges.map(b => b.text), ['2 st', 'E2', '3 c', '2 err']);
});

// The code of the application, the server and the tooling names no private project and calls no page function:
// project facts come from the project folder.
test('the tool source names no private project and no page function', () => {
  const names = forbiddenNames();
  const files = [
    ...readdirSync(new URL('../src/', import.meta.url)).filter(f => /\.(js|json|css|html)$/.test(f)).map(f => '../src/' + f),
    ...readdirSync(new URL('../server/', import.meta.url)).filter(f => f.endsWith('.js')).map(f => '../server/' + f),
    ...readdirSync(new URL('../tux/', import.meta.url), { recursive: true }).filter(f => /\.(js|mjs)$/.test(f)).map(f => '../tux/' + f.split('\\').join('/')),
    ...readdirSync(new URL('../typed/live/host/', import.meta.url)).map(f => '../typed/live/host/' + f),
  ];
  assert.ok(files.length > 60, files.length + ' files');
  for (const file of files) assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), 'utf8'), names, file);
});

test('seeded layout: compact group blocks, no overlap, start first, same result from the flow and from the canvas document', () => {
  // 44 screens in 6 groups of uneven size, like a real project.
  const sizes = [3, 10, 7, 11, 4, 9], groups = sizes.map((n, g) => ({ id: 'g' + g, title: 'Group ' + g }));
  const screens = sizes.flatMap((n, g) => Array.from({ length: n }, (_, i) => ({ id: 's' + g + '-' + i, title: 'S ' + g + ' ' + i, group: 'g' + g, states: ['st' + g + '-' + i] })));
  // Document order differs from the group order: the layout and the document follow the group order.
  const flow = { start: 's0-0', groups, screens: [...screens].reverse(), edges: screens.slice(1).map((s, i) => ({ from: screens[i].id, to: s.id })) };
  const seeded = liveSeedLayout({ start: flow.start, screens: flow.screens, edges: flow.edges, groups: groups.map(g => g.id) });
  const boxes = Object.entries(seeded.positions).map(([id, p]) => ({ id, ...p }));
  assert.equal(boxes.length, 44);
  for (const a of boxes) for (const b of boxes) if (a !== b) assert.ok(a.x + 480 <= b.x || b.x + 480 <= a.x || a.y + 310 <= b.y || b.y + 310 <= a.y, a.id + ' overlaps ' + b.id);
  assert.deepEqual(seeded.positions['s0-0'], { x: Math.min(...boxes.map(b => b.x)), y: Math.min(...boxes.map(b => b.y)) });
  assert.deepEqual(seeded.lanes.map(lane => lane.group), groups.map(g => g.id));
  for (const a of seeded.lanes) for (const b of seeded.lanes) if (a !== b) assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, 'lanes overlap');
  // Fit all in a 1600 x 900 window (canvas about 1316 x 833, fit margins of src/flow.js) gives 20 % or more.
  assert.ok(Math.min((1316 - 80) / (seeded.width + 540), (833 - 100) / (seeded.height + 380)) >= .2, 'fit zoom under 20 %');
  const doc = buildCanvasDoc({ project: { id: 'demo.live', title: 'Demo' }, flow, states: [] });
  assert.deepEqual(doc.positions, seeded.positions);
  assert.deepEqual([...new Set(doc.screens.map(s => s.lane))], groups.map(g => g.title));
  assert.deepEqual(liveSeedLayout(liveGraphOf(doc)).positions, seeded.positions);
});

test('gap-closing wave helpers: initials, back-off, drop point, changed kinds, presence, intents, concept pick', () => {
  const t = T;
  assert.deepEqual(['Ada Lovelace', 'ada', 'jean-paul.sartre', '  ', null].map(t.liveInitials), ['AL', 'AD', 'JS', '?', '?']);
  assert.deepEqual([0, 1, 2, 3, 4, 9].map(n => t.liveNextDelay(3000, n)), [3000, 6000, 12000, 24000, 30000, 30000]);
  assert.deepEqual(t.liveDropPoint(150, 120, { left: 50, top: 20 }, .5), [200, 200]);
  assert.equal(t.liveDropPoint(10, 10, { left: 50, top: 20 }, .5), null);
  assert.equal(t.liveDropPoint(100, 100, { left: 0, top: 0 }, 0), null);
  assert.equal(t.liveDropPoint(100, 100, null, 1), null);
  assert.equal(t.liveDropPoint(NaN, 100, { left: 0, top: 0 }, 1), null);
  assert.deepEqual(t.liveChangedKinds(null, { revision: 3, revisions: {} }), []);
  assert.deepEqual(t.liveChangedKinds({ revision: 3, revisions: {} }, { revision: 3, revisions: {} }), []);
  assert.deepEqual(t.liveChangedKinds({ revision: 3, revisions: null }, { revision: 4, revisions: null }), [...t.LIVE_KINDS]);
  assert.deepEqual(t.liveChangedKinds({ revision: 3, revisions: {} }, { revision: 4, revisions: {} }), [...t.LIVE_KINDS]);
  assert.deepEqual(t.liveChangedKinds({ revision: 3, revisions: { feedback: 1, overrides: 2 } }, { revision: 4, revisions: { feedback: 2, overrides: 2 } }), ['feedback']);
  const presence = [{ name: 'Ada', screen: 'home', state: 'home.main', seen: '' }, { name: 'Bob', screen: 'home', state: null, seen: '' }, { name: 'Bob', screen: 'home', state: null, seen: '' }, { name: 'Cy', screen: 'store', state: null, seen: '' }, { name: ' ', screen: 'home', state: null, seen: '' }];
  assert.deepEqual(t.livePresenceOn(presence, 'home', 'Ada').map(p => p.name), ['Bob']);
  assert.deepEqual(t.livePresenceOn([], 'home', 'Ada'), []);
  const intents = [{ id: 'back', states: [] }, { id: 'buy', states: ['store.main'] }, { id: 'tab', states: ['home.main'] }];
  assert.deepEqual(t.liveIntentsOf(intents, 'home.main').map(i => i.id), ['back', 'tab']);
  assert.deepEqual(t.liveIntentsOf([], 'x'), []);
  const concepts = [{ id: 'a', image: 'image.png', state: 'home.news', status: 'dropped' }, { id: 'b', image: 'image.jpg', state: null, status: 'open' }, { id: 'c', image: 'image.png', state: 'home.main', status: 'open' }, { id: 'd', image: null, state: 'home.main', status: 'open' }];
  assert.equal(t.livePickConcept(concepts, 'home.main').id, 'c');
  assert.equal(t.livePickConcept(concepts, 'other').id, 'b');
  assert.equal(t.livePickConcept([], 'x'), null);
  assert.equal(t.cleanUserName('  Ann\u0007 Lee  ' + 'x'.repeat(100)).length, 60);
  assert.equal(t.cleanUserName('  Ann\u0007 Lee '), 'Ann Lee');
});

test('presence initials become frame badges', () => {
  const screen = liveDoc().screens[0];
  const badges = liveBadges(T.liveScreen(screen).states.length, null, [{ name: 'Bob Ross', state: 'home.main' }]);
  assert.deepEqual(badges.map(b => [b.kind, b.text]), [['states', '2 st'], ['user', 'BR']]);
});
