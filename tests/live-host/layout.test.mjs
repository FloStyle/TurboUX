// The TypeScript layout gives the positions of the former JavaScript function, recorded once in
// layout-expected.json, and the module emitted for the tooling (src/live-layout.js) is the current
// build of the TypeScript source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { liveSeedLayout, liveGraphOf } from '../../typed/live/host/layout.ts';
import * as emitted from '../../src/live-layout.js';
import { emitLayoutModule } from '../../tools/package-typed.mjs';
import { buildCanvasDoc } from '../../tux/lib/canvas-doc.mjs';
import { LAYOUT_CASES } from './layout-fixtures.mjs';

const expected = JSON.parse(readFileSync(new URL('./layout-expected.json', import.meta.url), 'utf8'));

test('the TypeScript layout equals the recorded JavaScript layout for every case', () => {
  assert.equal(Object.keys(expected['synthetic-44']?.positions ?? {}).length, 44);
  for (const c of LAYOUT_CASES) assert.deepEqual(liveSeedLayout(c.graph, c.options), expected[c.name], c.name);
});

test('the emitted tooling module gives the same layout and is current', async () => {
  for (const c of LAYOUT_CASES) assert.deepEqual(emitted.liveSeedLayout(c.graph, c.options), expected[c.name], c.name);
  assert.equal(readFileSync(new URL('../../src/live-layout.js', import.meta.url), 'utf8'), await emitLayoutModule(), 'src/live-layout.js is stale: run node tools/package-typed.mjs');
});

test('the canvas document generator places the 44-screen flow with the same function', () => {
  const graph = LAYOUT_CASES[0].graph;
  const groups = [...new Set(graph.screens.map(s => s.group ?? ''))].filter(Boolean).map(id => ({ id, title: 'Group ' + id }));
  const flow = { start: graph.start, groups, screens: graph.screens.map(s => ({ id: s.id, title: 'Screen ' + s.id, group: s.group, states: [s.id + '.main'] })), edges: graph.edges.filter(e => e.from !== e.to && e.to !== 'nowhere') };
  const doc = buildCanvasDoc({ project: { id: 'layout.test', title: 'Layout' }, flow, states: [] });
  const seeded = liveSeedLayout({ start: flow.start, screens: flow.screens, edges: flow.edges, groups: groups.map(g => g.id) });
  assert.deepEqual(doc.positions, seeded.positions);
});
