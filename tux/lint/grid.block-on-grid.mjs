// grid.block-on-grid: each edge of a declared block lies on a grid line (tolerance in px).
// The grid and the list of blocks are project data (rules/grid.json). An edge that is close to a
// line but not on it ("near miss", up to nearMiss px) is the likely mistake; an edge far from
// every line is reported at a lower level, because a block can be off the grid on purpose.
// Limits: only declared blocks are checked; text inside a block is free; a block is matched by
// element ID (needs a golden set with IDs) or by classes.
import { visibilityMap, hasClasses } from '../lib/geom-util.mjs';

export const id = 'grid.block-on-grid';
export const describe = 'Edges of declared blocks lie on the layout grid lines';

export function gridLines(cfg) {
  const W = (cfg.design || [1920, 1080])[0];
  const v = new Set([0, W, ...(cfg.vertical.extra || [])]);
  const { margin = 0, columns = 0, columnWidth = 0, gutter = 0 } = cfg.vertical;
  if (columns) {
    v.add(margin); v.add(W - margin);
    for (let i = 0; i < columns; i++) { const x = margin + i * (columnWidth + gutter); v.add(x); v.add(x + columnWidth); }
  }
  const h = new Set(cfg.horizontal.lines || []);
  return { v: [...v].sort((a, b) => a - b), h: [...h].sort((a, b) => a - b) };
}

function nearest(x, lines) {
  let best = lines[0], d = Infinity;
  for (const l of lines) { const dd = Math.abs(x - l); if (dd < d) { d = dd; best = l; } }
  return { line: best, delta: Math.round((x - best) * 100) / 100 };
}

const EDGES = { l: ['left', 'v', r => r[0]], r: ['right', 'v', r => r[0] + r[2]], t: ['top', 'h', r => r[1]], b: ['bottom', 'h', r => r[1] + r[3]] };

export function matchBlock(e, b) {
  if (b.id) return e.id === b.id;
  if (b.cls) return hasClasses(e, b.cls) && (!b.topLevel || !e.path.includes('>'));
  return false;
}

export function checkGeometry(sid, g, cfg, lines) {
  const tol = cfg.tolerance ?? 0.5, near = cfg.nearMiss ?? 6;
  const vis = visibilityMap(g);
  const out = [];
  let edges = 0, on = 0;
  for (const b of cfg.blocks) {
    for (const e of g.elements) {
      if (!vis.get(e) || !matchBlock(e, b)) continue;
      const name = b.id ? (e.idn !== undefined ? `${e.id}#${e.idn}` : e.id) : `.${b.cls.replace(/\s+/g, '.')}@${e.path}`;
      for (const k of (b.edges || 'lrtb')) {
        const [edge, axis, get] = EDGES[k];
        const x = Math.round(get(e.rect) * 100) / 100;
        const n = nearest(x, lines[axis]);
        edges++;
        if (Math.abs(n.delta) <= tol) { on++; continue; }
        const nearMiss = Math.abs(n.delta) <= near;
        out.push({
          severity: nearMiss ? (cfg.nearMissSeverity || 'warning') : (cfg.offGridSeverity || 'info'),
          state: sid, element: name, key: `${sid}|${name}|${edge}`,
          message: `${nearMiss ? 'near miss' : 'off grid'}: ${edge} edge ${x} is ${n.delta > 0 ? '+' : ''}${n.delta} px from line ${n.line} (block ${b.name || b.id || b.cls})`,
        });
      }
    }
  }
  return { findings: out, edges, on };
}

export function check(ctx) {
  const cfg = ctx.ruleData('grid');
  if (!cfg || !cfg.vertical || !cfg.horizontal || !Array.isArray(cfg.blocks)) return ctx.notConfigured('no rules/grid.json with vertical, horizontal and blocks');
  if (!ctx.golden) return ctx.notConfigured('needs --golden');
  const lines = gridLines(cfg);
  const findings = [];
  let edges = 0, on = 0;
  if (cfg.blocks.some(b => b.id) && !ctx.golden.ids.some(s => ctx.golden.geom(s).elements.some(e => e.id)))
    ctx.note('blocks by element ID need a golden set captured with ID maps; those blocks are not checked');
  for (const sid of ctx.golden.ids) {
    const r = checkGeometry(sid, ctx.golden.geom(sid), cfg, lines);
    findings.push(...r.findings); edges += r.edges; on += r.on;
  }
  ctx.stat('edgesChecked', edges);
  ctx.stat('edgesOnGrid', on);
  ctx.stat('nearMiss', findings.filter(f => f.message.startsWith('near')).length);
  ctx.stat('offGrid', findings.filter(f => f.message.startsWith('off')).length);
  return findings;
}
