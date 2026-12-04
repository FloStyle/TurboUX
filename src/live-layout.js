// Generated from typed/live/host/layout.ts by tools/package-typed.mjs. Edit the typed source.
const LIVE_LAYOUT = { frameW: 480, frameH: 310, gapX: 36, gapY: 40, laneHead: 40, lanePad: 16, laneGapX: 72, laneGapY: 72, aspect: 1.45, maxColumns: 16 };
function liveSeedLayout(graph, options = {}) {
  const o = { ...LIVE_LAYOUT, ...options };
  const screens = [];
  for (const item of graph?.screens ?? []) if (item && typeof item.id === "string") screens.push(item);
  const first = screens[0];
  if (!first) return { positions: {}, lanes: [], width: 0, height: 0 };
  const start = graph?.start ?? null;
  const ids = new Set(screens.map((item) => item.id));
  const edges = [];
  for (const edge of graph?.edges ?? []) if (edge && ids.has(edge.from) && ids.has(edge.to) && edge.from !== edge.to) edges.push(edge);
  const next = new Map(screens.map((item) => [item.id, []]));
  for (const pass of [false, true]) for (const edge of edges) if (Boolean(edge.kind) === pass) next.get(edge.from)?.push(edge.to);
  const rank = /* @__PURE__ */ new Map();
  const queue = [];
  const visit = (id) => {
    if (!rank.has(id)) {
      rank.set(id, rank.size);
      queue.push(id);
    }
  };
  visit(start !== null && ids.has(start) ? start : first.id);
  for (const item of screens) {
    while (queue.length) {
      const from = queue.shift();
      for (const to of (from === void 0 ? void 0 : next.get(from)) ?? []) visit(to);
    }
    visit(item.id);
  }
  const rankOf = (id) => rank.get(id) ?? 0;
  const order = [...graph?.groups ?? [], ...screens.map((item) => item.group ?? "")].filter((group, index, all) => all.indexOf(group) === index);
  const lanes = order.map((group) => ({ group, ids: screens.filter((item) => (item.group ?? "") === group).map((item) => item.id).sort((a, b) => rankOf(a) - rankOf(b)) })).filter((lane) => lane.ids.length);
  const startLane = lanes.findIndex((lane) => start !== null && lane.ids.includes(start));
  if (startLane > 0) lanes.unshift(...lanes.splice(startLane, 1));
  const cellW = o.frameW + o.gapX, cellH = o.frameH + o.gapY;
  const blockW = (columns) => columns * cellW - o.gapX + 2 * o.lanePad;
  const blockH = (rows) => o.laneHead + rows * cellH - o.gapY + o.lanePad;
  function pack(maxColumns, minRows) {
    const blocks = lanes.map((lane) => {
      const n = lane.ids.length;
      let rows = Math.min(n, Math.max(minRows, Math.ceil(n / maxColumns)));
      const columns = Math.ceil(n / rows);
      rows = Math.ceil(n / columns);
      return { lane, rows, columns, x: 0, y: 0 };
    });
    let x = 0, y = 0, used = 0, shelf = 0, width = 0;
    for (const block of blocks) {
      if (used && used + block.columns > maxColumns) {
        y += blockH(shelf) + o.laneGapY;
        x = 0;
        used = 0;
        shelf = 0;
      }
      block.x = x;
      block.y = y;
      x += blockW(block.columns) + o.laneGapX;
      used += block.columns;
      shelf = Math.max(shelf, block.rows);
      width = Math.max(width, x - o.laneGapX);
    }
    const height = y + blockH(shelf);
    return { blocks, width, height, zoom: Math.min(o.aspect / width, 1 / height) };
  }
  let best = null;
  for (let columns = 1; columns <= Math.min(o.maxColumns, screens.length); columns++) {
    for (let rows = 1; rows <= 4; rows++) {
      const candidate = pack(columns, rows);
      if (!best || candidate.zoom > best.zoom * 1.0001) best = candidate;
    }
  }
  best ??= pack(1, 1);
  const positions = {};
  for (const block of best.blocks) block.lane.ids.forEach((id, index) => {
    positions[id] = { x: block.x + o.lanePad + index % block.columns * cellW, y: block.y + o.laneHead + Math.floor(index / block.columns) * cellH };
  });
  return { positions, lanes: best.blocks.map((block) => ({ group: block.lane.group, x: block.x, y: block.y, width: blockW(block.columns), height: blockH(block.rows) })), width: best.width, height: best.height };
}
function liveGraphOf(working) {
  const visits = new Map((working?.actions ?? []).map((action) => [action.id, (action.rules ?? []).flatMap((rule) => (rule.effects ?? []).filter((effect) => effect.type === "visit").map((effect) => effect.screen ?? ""))]));
  const edges = [];
  const targets = (action) => action == null ? [] : visits.get(action) ?? [];
  for (const screen of working?.screens ?? []) {
    for (const control of screen.controls ?? []) for (const to of targets(control.action)) edges.push({ from: screen.id, to });
    for (const to of targets(screen.back)) edges.push({ from: screen.id, to, kind: "back" });
    for (const to of targets(screen.pause)) edges.push({ from: screen.id, to, kind: "global" });
  }
  return { start: working?.start, screens: (working?.screens ?? []).map((screen) => ({ id: screen.id, group: screen.lane ?? "" })), edges, groups: [] };
}
export {
  LIVE_LAYOUT,
  liveGraphOf,
  liveSeedLayout
};
