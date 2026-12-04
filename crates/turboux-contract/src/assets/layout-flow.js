function layoutFlow(flow, { nodeW = 160, nodeH = 122, gapX = 46, gapY = 16, laneGap = 30, laneHead = 28, groups: only } = {}) {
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