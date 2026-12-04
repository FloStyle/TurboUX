// Seeded frame positions of a live project: one block per screen group (lane), the blocks in group order
// on wrapped shelves, the frames of a block in rows. The shape of the blocks is chosen so that the whole
// project fits a window of the given aspect at the largest zoom. Pure and dependency-free: the canvas
// document generator (tux/lib/canvas-doc.mjs) and the application use the same function.
// Frame box of the canvas: 480 wide, 32 header + 270 picture + badges. A cell adds the gaps.
export const LIVE_LAYOUT = { frameW: 480, frameH: 310, gapX: 36, gapY: 40, laneHead: 40, lanePad: 16, laneGapX: 72, laneGapY: 72, aspect: 1.45, maxColumns: 16 };

// graph: { start, screens: [{ id, group }], edges: [{ from, to, kind }], groups: [group id in order] }.
// Returns { positions: { id: { x, y } }, lanes: [{ group, x, y, width, height }], width, height }.
export function liveSeedLayout(graph, options = {}) {
  const o = { ...LIVE_LAYOUT, ...options };
  const screens = (graph?.screens ?? []).filter(item => item && typeof item.id === 'string');
  if (!screens.length) return { positions: {}, lanes: [], width: 0, height: 0 };
  const ids = new Set(screens.map(item => item.id));
  const edges = (graph.edges ?? []).filter(edge => edge && ids.has(edge.from) && ids.has(edge.to) && edge.from !== edge.to);
  // Rank: breadth-first order from the start screen, plain links before back and global links, so a
  // screen follows the screen that opens it. Screens that no link reaches keep their document order.
  const next = new Map(screens.map(item => [item.id, []]));
  for (const pass of [false, true]) for (const edge of edges) if (Boolean(edge.kind) === pass) next.get(edge.from).push(edge.to);
  const rank = new Map(), queue = [];
  const visit = id => { if (!rank.has(id)) { rank.set(id, rank.size); queue.push(id); } };
  visit(ids.has(graph.start) ? graph.start : screens[0].id);
  for (const item of screens) { while (queue.length) for (const to of next.get(queue.shift())) visit(to); visit(item.id); }
  // Lanes in group order, then groups that the order does not name, in document order.
  const order = [...(graph.groups ?? []), ...screens.map(item => item.group ?? '')].filter((group, index, all) => all.indexOf(group) === index);
  const lanes = order.map(group => ({ group, ids: screens.filter(item => (item.group ?? '') === group).map(item => item.id).sort((a, b) => rank.get(a) - rank.get(b)) })).filter(lane => lane.ids.length);
  // The lane of the start screen comes first.
  const startLane = lanes.findIndex(lane => lane.ids.includes(graph.start)); if (startLane > 0) lanes.unshift(...lanes.splice(startLane, 1));
  const cellW = o.frameW + o.gapX, cellH = o.frameH + o.gapY;
  const blockW = columns => columns * cellW - o.gapX + 2 * o.lanePad, blockH = rows => o.laneHead + rows * cellH - o.gapY + o.lanePad;
  function pack(maxColumns, minRows) {
    // Balanced block: at least minRows rows (a tall block packs beside a wide one), no more columns than
    // maxColumns, then the fewest columns for those rows.
    const blocks = lanes.map(lane => { const n = lane.ids.length; let rows = Math.min(n, Math.max(minRows, Math.ceil(n / maxColumns))); const columns = Math.ceil(n / rows); rows = Math.ceil(n / columns); return { lane, rows, columns }; });
    let x = 0, y = 0, used = 0, shelf = 0, width = 0;
    for (const block of blocks) {
      if (used && used + block.columns > maxColumns) { y += blockH(shelf) + o.laneGapY; x = 0; used = 0; shelf = 0; }
      Object.assign(block, { x, y }); x += blockW(block.columns) + o.laneGapX; used += block.columns; shelf = Math.max(shelf, block.rows); width = Math.max(width, x - o.laneGapX);
    }
    const height = y + blockH(shelf);
    return { blocks, width, height, zoom: Math.min(o.aspect / width, 1 / height) };
  }
  let best = null;
  for (let columns = 1; columns <= Math.min(o.maxColumns, screens.length); columns++) for (let rows = 1; rows <= 4; rows++) { const candidate = pack(columns, rows); if (!best || candidate.zoom > best.zoom * 1.0001) best = candidate; }
  const positions = {};
  for (const block of best.blocks) block.lane.ids.forEach((id, index) => { positions[id] = { x: block.x + o.lanePad + (index % block.columns) * cellW, y: block.y + o.laneHead + Math.floor(index / block.columns) * cellH }; });
  return { positions, lanes: best.blocks.map(block => ({ group: block.lane.group, x: block.x, y: block.y, width: blockW(block.columns), height: blockH(block.rows) })), width: best.width, height: best.height };
}

// The same graph from a canvas document of the application: lane = group, controls and back/pause = links.
export function liveGraphOf(working) {
  const visits = new Map((working?.actions ?? []).map(action => [action.id, (action.rules ?? []).flatMap(rule => (rule.effects ?? []).filter(effect => effect.type === 'visit').map(effect => effect.screen))]));
  const edges = [];
  for (const screen of working?.screens ?? []) {
    for (const control of screen.controls ?? []) for (const to of visits.get(control.action) ?? []) edges.push({ from: screen.id, to });
    for (const [field, kind] of [['back', 'back'], ['pause', 'global']]) for (const to of visits.get(screen[field]) ?? []) edges.push({ from: screen.id, to, kind });
  }
  return { start: working?.start, screens: (working?.screens ?? []).map(screen => ({ id: screen.id, group: screen.lane ?? '' })), edges, groups: [] };
}
