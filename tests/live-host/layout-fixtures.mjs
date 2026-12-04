// Synthetic flows for the layout parity test. Deterministic: a small linear congruential generator
// gives the same flows on each run. The expected positions in layout-expected.json were recorded
// once from the former JavaScript function (src/live-layout.js before the TypeScript port).
function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

/** A flow of `count` screens in `groups` groups of uneven size, with plain, back and global edges. */
export function syntheticFlow(seed, count, groups) {
  const r = rng(seed);
  const groupIds = Array.from({ length: groups }, (_, g) => 'g' + g);
  const screens = Array.from({ length: count }, (_, i) => ({ id: 's' + i, group: groupIds[Math.floor(r() * groups)] ?? 'g0' }));
  // One screen without a group: it goes to the lane of the empty group name.
  if (count > 5) delete screens[5].group;
  const edges = [];
  for (let i = 1; i < count; i++) {
    if (r() < 0.8) edges.push({ from: 's' + Math.floor(r() * i), to: 's' + i });
    if (r() < 0.25) edges.push({ from: 's' + i, to: 's' + Math.floor(r() * i), kind: 'back' });
    if (r() < 0.1) edges.push({ from: 's' + i, to: 's' + Math.floor(r() * count), kind: 'global' });
  }
  // A self edge and an edge to an unknown screen: both are ignored.
  edges.push({ from: 's1', to: 's1' }, { from: 's2', to: 'nowhere' });
  // Document order differs from the creation order; the group order names only some groups.
  const order = screens.map((s, i) => [r(), i]).sort((a, b) => a[0] - b[0]).map(([, i]) => screens[i]);
  return { start: 's' + Math.floor(r() * count), screens: order, edges, groups: groupIds.slice(0, Math.max(1, groups - 2)).reverse() };
}

/** The flows of the parity test: the 44-screen case first, then smaller and larger shapes. */
export const LAYOUT_CASES = [
  { name: 'synthetic-44', graph: syntheticFlow(44, 44, 7) },
  { name: 'synthetic-12', graph: syntheticFlow(7, 12, 3) },
  { name: 'synthetic-90', graph: syntheticFlow(90, 90, 11) },
  { name: 'one-screen', graph: { start: 'a', screens: [{ id: 'a' }], edges: [], groups: [] } },
  { name: 'unknown-start', graph: { start: 'zz', screens: [{ id: 'b', group: 'x' }, { id: 'a', group: 'y' }, { id: 'c', group: 'x' }], edges: [{ from: 'a', to: 'c' }], groups: ['y'] } },
  { name: 'empty', graph: { start: null, screens: [], edges: [] } },
  { name: 'options', graph: syntheticFlow(3, 20, 4), options: { aspect: 0.8, maxColumns: 5, gapX: 10 } },
];
