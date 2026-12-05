// Screen flow data: load and check PROJ/flow.json, map golden states to screens, and compute
// a layered layout. Pure functions (no browser, no file writes) so the tests cover them.
//
// flow.json (SPEC 13, with optional fields that this tool reads):
//   { version: 1, start?, groups?: [{id, title}],
//     screens: [{ id, title, group, pattern (string or array), states?: [state id], default?, tabs?, note? }],
//     edges:   [{ from, to, via, input?, kind?: "back" | "global", note? }] }
// A state belongs to a screen by its own `screen` field (states.json) or by the `states` list of the screen.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PATTERNS = ['tabs', 'filter.rotator', 'tile.grid', 'ribbon', 'list', 'popup', 'unknown'];
export const EDGE_KINDS = ['back', 'global'];

export function loadFlow(projectDir, file = 'flow.json') {
  const f = join(projectDir, file);
  if (!existsSync(f)) throw new Error(`no ${file} in ${projectDir}`);
  try { return JSON.parse(readFileSync(f, 'utf8')); } catch (e) { throw new Error(`${file}: ${e.message}`); }
}

export const patternsOf = s => (Array.isArray(s.pattern) ? s.pattern : [s.pattern || 'unknown']);

// Returns { errors, warnings, stateScreen: Map(stateId -> screenId), screenStates: Map(screenId -> [stateId]) }.
// Errors make the data unusable (no screens, duplicate IDs). Everything else is a warning:
// the page still draws, and the owner fixes the data at his pace.
export function checkFlow(flow, states = []) {
  const errors = [], warnings = [];
  if (!flow || typeof flow !== 'object') return { errors: ['flow.json is not an object'], warnings, stateScreen: new Map(), screenStates: new Map() };
  if (flow.version !== 1) warnings.push(`version is ${JSON.stringify(flow.version)}, expected 1`);
  const screens = Array.isArray(flow.screens) ? flow.screens : [];
  const edges = Array.isArray(flow.edges) ? flow.edges : [];
  if (!screens.length) errors.push('screens is empty or missing');
  const ids = new Set();
  const groups = new Set((flow.groups || []).map(g => g.id));
  for (const s of screens) {
    if (!s || typeof s.id !== 'string' || !s.id) { errors.push('a screen has no id'); continue; }
    if (ids.has(s.id)) errors.push(`screen "${s.id}" is defined twice`);
    ids.add(s.id);
    if (!s.group) warnings.push(`screen "${s.id}" has no group`);
    else if (groups.size && !groups.has(s.group)) warnings.push(`screen "${s.id}": group "${s.group}" is not in groups`);
    for (const p of patternsOf(s)) if (!PATTERNS.includes(p)) warnings.push(`screen "${s.id}": pattern "${p}" is not one of ${PATTERNS.join(', ')}`);
  }
  if (flow.start && !ids.has(flow.start)) warnings.push(`start "${flow.start}" is not a screen`);
  edges.forEach((e, i) => {
    const at = `edge ${i + 1} (${e && e.from} -> ${e && e.to})`;
    if (!e || !ids.has(e.from)) warnings.push(`${at}: unknown screen "${e && e.from}" in from`);
    if (!e || !ids.has(e.to)) warnings.push(`${at}: unknown screen "${e && e.to}" in to`);
    if (e && !e.via) warnings.push(`${at}: no via`);
    if (e && e.kind !== undefined && !EDGE_KINDS.includes(e.kind)) warnings.push(`${at}: kind "${e.kind}" is not one of ${EDGE_KINDS.join(', ')}`);
  });

  const known = new Map(states.map(s => [s.id, s]));
  const stateScreen = new Map();
  for (const s of screens) for (const st of s.states || []) {
    if (!known.has(st)) { warnings.push(`screen "${s.id}" lists state "${st}", which is not in states.json`); continue; }
    if (stateScreen.has(st) && stateScreen.get(st) !== s.id) warnings.push(`state "${st}" is listed by "${stateScreen.get(st)}" and "${s.id}"`);
    else stateScreen.set(st, s.id);
  }
  for (const st of states) {
    if (st.screen === undefined) continue;
    if (!ids.has(st.screen)) warnings.push(`state "${st.id}" has screen "${st.screen}", which is not in the flow`);
    else if (stateScreen.has(st.id) && stateScreen.get(st.id) !== st.screen) warnings.push(`state "${st.id}": screen "${st.screen}" in states.json, "${stateScreen.get(st.id)}" in flow.json`);
    else stateScreen.set(st.id, st.screen);
  }
  for (const st of states) if (!stateScreen.has(st.id)) warnings.push(`state "${st.id}" belongs to no screen`);

  const screenStates = new Map(screens.map(s => [s.id, []]));
  for (const st of states) { const sc = stateScreen.get(st.id); if (sc && screenStates.has(sc)) screenStates.get(sc).push(st.id); }
  for (const s of screens) {
    if (!s || !s.id) continue;
    if (!screenStates.get(s.id).length) warnings.push(`screen "${s.id}" has no state`);
    if (s.default && !screenStates.get(s.id).includes(s.default)) warnings.push(`screen "${s.id}": default state "${s.default}" is not one of its states`);
  }
  return { errors, warnings, stateScreen, screenStates };
}

// The picture of a screen: its `default` state, else its first state.
export function defaultState(screen, screenStates) {
  const list = screenStates.get(screen.id) || [];
  return list.includes(screen.default) ? screen.default : list[0] || null;
}

// Layered layout in the grid of (lane, column).
// - Column = BFS distance from the start screen over plain edges (kind back / global do not
//   count). BFS, not longest path: longest path pushes a screen far right as soon as one long
//   detour reaches it, and the page gets much wider for no gain in reading.
// - Lane = group, in the order of flow.groups. A cell holds the screens of one lane and one
//   column, stacked. A popup lands in the column after its opener, so it sits near it.
// - Order in a cell: barycenter of the neighbours, a few sweeps, to cut crossings.
// Returns { nodes: Map(id -> {x, y, col, lane, row}), lanes: [{id, title, y, h}], width, height, cols }.
export function layoutFlow(flow, { nodeW = 160, nodeH = 122, gapX = 46, gapY = 16, laneGap = 30, laneHead = 28, groups: only } = {}) {
  const screens = flow.screens.filter(s => !only || only.includes(s.group));
  const ids = new Set(screens.map(s => s.id));
  const edges = (flow.edges || []).filter(e => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  const plain = edges.filter(e => !e.kind);
  const out = new Map(screens.map(s => [s.id, []]));
  for (const e of plain) out.get(e.from).push(e.to);

  // Order of placement: BFS from the start screen; then a screen that only a back or global
  // edge reaches (a pause menu) goes one column after its earliest placed opener; then the
  // screens that nothing reaches (a filtered view can cut the start away) are new roots.
  const col = new Map();
  const reached = new Set(plain.map(e => e.to));
  const bfs = (seeds) => {
    const q = [...seeds];
    while (q.length) { const a = q.shift(); for (const b of out.get(a)) if (!col.has(b)) { col.set(b, col.get(a) + 1); q.push(b); } }
  };
  if (flow.start && ids.has(flow.start)) { col.set(flow.start, 0); bfs([flow.start]); }
  for (let changed = true; changed;) {
    changed = false;
    for (const s of screens) {
      if (col.has(s.id)) continue;
      const preds = edges.filter(e => e.to === s.id && col.has(e.from)).map(e => col.get(e.from) + 1);
      if (preds.length) { col.set(s.id, Math.min(...preds)); bfs([s.id]); changed = true; }
    }
    if (!changed) {
      const root = screens.find(s => !col.has(s.id) && !reached.has(s.id)) || screens.find(s => !col.has(s.id));
      if (root) { col.set(root.id, 0); bfs([root.id]); changed = true; }
    }
  }

  const groupOrder = (flow.groups || []).map(g => g.id).filter(g => !only || only.includes(g));
  for (const s of screens) if (!groupOrder.includes(s.group || '')) groupOrder.push(s.group || '');
  const cells = new Map(); // "lane|col" -> [ids]
  const key = (g, c) => g + '|' + c;
  for (const s of screens) { const k = key(s.group || '', col.get(s.id)); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(s.id); }

  // All neighbours (any kind) pull a node: a popup should sit next to the screen it closes back to.
  const nbr = new Map(screens.map(s => [s.id, new Set()]));
  for (const e of edges) { nbr.get(e.from).add(e.to); nbr.get(e.to).add(e.from); }
  const laneIdx = new Map(groupOrder.map((g, i) => [g, i]));
  const groupOf = new Map(screens.map(s => [s.id, s.group || '']));
  const rowOf = new Map();
  for (const list of cells.values()) list.forEach((id, i) => rowOf.set(id, i));
  // Global vertical position estimate: lane index dominates, row inside the lane refines.
  const pos = id => laneIdx.get(groupOf.get(id)) * 100 + rowOf.get(id);
  for (let sweep = 0; sweep < 6; sweep++) {
    for (const list of cells.values()) {
      if (list.length < 2) continue;
      const bc = new Map(list.map(id => {
        const ns = [...nbr.get(id)];
        return [id, ns.length ? ns.reduce((a, n) => a + pos(n), 0) / ns.length : pos(id)];
      }));
      list.sort((a, b) => bc.get(a) - bc.get(b) || a.localeCompare(b));
      list.forEach((id, i) => rowOf.set(id, i));
    }
  }

  const cols = Math.max(0, ...col.values()) + 1;
  const lanes = [];
  const nodes = new Map();
  let y = 0;
  for (const g of groupOrder) {
    let rows = 0;
    for (let c = 0; c < cols; c++) rows = Math.max(rows, (cells.get(key(g, c)) || []).length);
    if (!rows) continue;
    const h = laneHead + rows * nodeH + (rows - 1) * gapY + 16;
    const title = ((flow.groups || []).find(x => x.id === g) || {}).title || g || '(no group)';
    lanes.push({ id: g, title, y, h });
    for (let c = 0; c < cols; c++) {
      const list = cells.get(key(g, c)) || [];
      // Centre a short stack in the lane, so single nodes line up across columns.
      const off = ((rows - list.length) * (nodeH + gapY)) / 2;
      list.forEach((id, r) => nodes.set(id, { x: 24 + c * (nodeW + gapX), y: y + laneHead + off + r * (nodeH + gapY), col: c, lane: g, row: r, w: nodeW, h: nodeH }));
    }
    y += h + laneGap;
  }
  return { nodes, lanes, cols, width: 24 * 2 + cols * nodeW + (cols - 1) * gapX, height: Math.max(0, y - laneGap) };
}

// Edges for drawing. A "back" edge whose reverse plain edge exists folds into that edge (it
// only says "and B returns"), so the default view has half the lines.
export function drawEdges(flow) {
  const edges = flow.edges || [];
  const plainPair = new Set(edges.filter(e => !e.kind).map(e => e.from + '>' + e.to));
  return edges.map((e, i) => ({ ...e, i, folded: e.kind === 'back' && plainPair.has(e.to + '>' + e.from) }));
}
