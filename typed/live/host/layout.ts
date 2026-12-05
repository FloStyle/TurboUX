// Seeded frame positions of a live project: one block per screen group (lane), the blocks in group order
// on wrapped shelves, the frames of a block in rows. The shape of the blocks is chosen so that the whole
// project fits a window of the given aspect at the largest zoom. Pure and dependency-free.
//
// Twins: tools/package-typed.mjs emits this module to src/live-layout.js for the canvas document
// generator (tux/lib/canvas-doc.mjs). A Rust twin must give the same positions. The test
// tests/live-host/layout.test.mjs compares both outputs with positions recorded from the former
// JavaScript function. Change the algorithm only with all twins and the recorded file.
// Frame box of the canvas: 480 wide, 32 header + 270 picture + badges. A cell adds the gaps.
export const LIVE_LAYOUT = { frameW: 480, frameH: 310, gapX: 36, gapY: 40, laneHead: 40, lanePad: 16, laneGapX: 72, laneGapY: 72, aspect: 1.45, maxColumns: 16 };

export type LayoutOptions = Partial<typeof LIVE_LAYOUT>;
export interface LayoutScreen { readonly id: string; readonly group?: string | null | undefined }
export interface LayoutEdge { readonly from: string; readonly to: string; readonly kind?: string | null | undefined }
export interface LayoutGraph {
  readonly start?: string | null | undefined;
  readonly screens?: readonly (LayoutScreen | null | undefined)[] | null | undefined;
  readonly edges?: readonly (LayoutEdge | null | undefined)[] | null | undefined;
  readonly groups?: readonly string[] | null | undefined;
}
export interface LayoutPoint { x: number; y: number }
export interface LayoutLane { group: string; x: number; y: number; width: number; height: number }
export interface SeedLayout { positions: Record<string, LayoutPoint>; lanes: LayoutLane[]; width: number; height: number }

interface Lane { group: string; ids: string[] }
interface Block { lane: Lane; rows: number; columns: number; x: number; y: number }
interface Packing { blocks: Block[]; width: number; height: number; zoom: number }

/** Positions of the frames. A graph with no valid screen gives an empty layout; the function never throws. */
export function liveSeedLayout(graph: LayoutGraph | null | undefined, options: LayoutOptions = {}): SeedLayout {
  const o = { ...LIVE_LAYOUT, ...options };
  const screens: LayoutScreen[] = [];
  for (const item of graph?.screens ?? []) if (item && typeof item.id === 'string') screens.push(item);
  const first = screens[0];
  if (!first) return { positions: {}, lanes: [], width: 0, height: 0 };
  const start = graph?.start ?? null;
  const ids = new Set(screens.map(item => item.id));
  const edges: LayoutEdge[] = [];
  for (const edge of graph?.edges ?? []) if (edge && ids.has(edge.from) && ids.has(edge.to) && edge.from !== edge.to) edges.push(edge);
  // Rank: breadth-first order from the start screen, plain links before back and global links, so a
  // screen follows the screen that opens it. Screens that no link reaches keep their document order.
  const next = new Map<string, string[]>(screens.map(item => [item.id, []]));
  for (const pass of [false, true]) for (const edge of edges) if (Boolean(edge.kind) === pass) next.get(edge.from)?.push(edge.to);
  const rank = new Map<string, number>();
  const queue: string[] = [];
  const visit = (id: string) => { if (!rank.has(id)) { rank.set(id, rank.size); queue.push(id); } };
  visit(start !== null && ids.has(start) ? start : first.id);
  for (const item of screens) {
    while (queue.length) { const from = queue.shift(); for (const to of (from === undefined ? undefined : next.get(from)) ?? []) visit(to); }
    visit(item.id);
  }
  const rankOf = (id: string): number => rank.get(id) ?? 0;
  // Lanes in group order, then groups that the order does not name, in document order.
  const order = [...(graph?.groups ?? []), ...screens.map(item => item.group ?? '')].filter((group, index, all) => all.indexOf(group) === index);
  const lanes: Lane[] = order.map(group => ({ group, ids: screens.filter(item => (item.group ?? '') === group).map(item => item.id).sort((a, b) => rankOf(a) - rankOf(b)) })).filter(lane => lane.ids.length);
  // The lane of the start screen comes first.
  const startLane = lanes.findIndex(lane => start !== null && lane.ids.includes(start));
  if (startLane > 0) lanes.unshift(...lanes.splice(startLane, 1));
  const cellW = o.frameW + o.gapX, cellH = o.frameH + o.gapY;
  const blockW = (columns: number) => columns * cellW - o.gapX + 2 * o.lanePad;
  const blockH = (rows: number) => o.laneHead + rows * cellH - o.gapY + o.lanePad;
  function pack(maxColumns: number, minRows: number): Packing {
    // Balanced block: at least minRows rows (a tall block packs beside a wide one), no more columns than
    // maxColumns, then the fewest columns for those rows.
    const blocks: Block[] = lanes.map(lane => {
      const n = lane.ids.length;
      let rows = Math.min(n, Math.max(minRows, Math.ceil(n / maxColumns)));
      const columns = Math.ceil(n / rows);
      rows = Math.ceil(n / columns);
      return { lane, rows, columns, x: 0, y: 0 };
    });
    let x = 0, y = 0, used = 0, shelf = 0, width = 0;
    for (const block of blocks) {
      if (used && used + block.columns > maxColumns) { y += blockH(shelf) + o.laneGapY; x = 0; used = 0; shelf = 0; }
      block.x = x; block.y = y;
      x += blockW(block.columns) + o.laneGapX; used += block.columns; shelf = Math.max(shelf, block.rows); width = Math.max(width, x - o.laneGapX);
    }
    const height = y + blockH(shelf);
    return { blocks, width, height, zoom: Math.min(o.aspect / width, 1 / height) };
  }
  let best: Packing | null = null;
  for (let columns = 1; columns <= Math.min(o.maxColumns, screens.length); columns++) {
    for (let rows = 1; rows <= 4; rows++) { const candidate = pack(columns, rows); if (!best || candidate.zoom > best.zoom * 1.0001) best = candidate; }
  }
  // maxColumns below 1: one column, as the loop above would give for a one-screen project.
  best ??= pack(1, 1);
  const positions: Record<string, LayoutPoint> = {};
  for (const block of best.blocks) block.lane.ids.forEach((id, index) => { positions[id] = { x: block.x + o.lanePad + (index % block.columns) * cellW, y: block.y + o.laneHead + Math.floor(index / block.columns) * cellH }; });
  return { positions, lanes: best.blocks.map(block => ({ group: block.lane.group, x: block.x, y: block.y, width: blockW(block.columns), height: blockH(block.rows) })), width: best.width, height: best.height };
}

/** The parts of a canvas document (src/spec.js) that give the links of the layout. */
export interface CanvasGraphSource {
  readonly start?: string | null | undefined;
  readonly actions?: readonly { readonly id: string; readonly rules?: readonly { readonly effects?: readonly { readonly type: string; readonly screen?: string | undefined }[] | undefined }[] | undefined }[] | undefined;
  readonly screens?: readonly { readonly id: string; readonly lane?: string | null | undefined; readonly back?: string | null | undefined; readonly pause?: string | null | undefined; readonly controls?: readonly { readonly action?: string | null | undefined }[] | undefined }[] | undefined;
}

/** The same graph from a canvas document of the application: lane = group, controls and back/pause = links. */
export function liveGraphOf(working: CanvasGraphSource | null | undefined): LayoutGraph & { screens: LayoutScreen[]; edges: LayoutEdge[]; groups: string[] } {
  const visits = new Map<string, string[]>((working?.actions ?? []).map(action => [action.id, (action.rules ?? []).flatMap(rule => (rule.effects ?? []).filter(effect => effect.type === 'visit').map(effect => effect.screen ?? ''))]));
  const edges: LayoutEdge[] = [];
  const targets = (action: string | null | undefined): string[] => (action == null ? [] : visits.get(action) ?? []);
  for (const screen of working?.screens ?? []) {
    for (const control of screen.controls ?? []) for (const to of targets(control.action)) edges.push({ from: screen.id, to });
    for (const to of targets(screen.back)) edges.push({ from: screen.id, to, kind: 'back' });
    for (const to of targets(screen.pause)) edges.push({ from: screen.id, to, kind: 'global' });
  }
  return { start: working?.start, screens: (working?.screens ?? []).map(screen => ({ id: screen.id, group: screen.lane ?? '' })), edges, groups: [] };
}
