// Helpers on golden geometry files (SPEC section 8). Shared by lint and freeze.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Read a golden folder: index.json plus the geometry of each state that has one.
// Geometry is read on demand, because a full set is tens of MB.
export function openGolden(dir) {
  const idxFile = join(dir, 'index.json');
  if (!existsSync(idxFile)) throw new Error(`no index.json in ${dir}`);
  const index = JSON.parse(readFileSync(idxFile, 'utf8'));
  const cache = new Map();
  const states = (index.states || []).filter(s => existsSync(join(dir, s.id + '.geom.json')));
  return {
    dir, index, states,
    ids: states.map(s => s.id),
    geom(id) {
      if (!cache.has(id)) cache.set(id, JSON.parse(readFileSync(join(dir, id + '.geom.json'), 'utf8')));
      return cache.get(id);
    },
    png(id) { return join(dir, id + '.png'); },
  };
}

export function classList(e) { return (e.cls || '').split(/\s+/).filter(Boolean); }
export function hasClasses(e, want) {
  const have = new Set(classList(e));
  return String(want).split(/[\s.]+/).filter(Boolean).every(c => have.has(c));
}

const parentPath = p => { const i = p.lastIndexOf('>'); return i < 0 ? '' : p.slice(0, i); };

// Visible = has a box, inside the stage, own visibility not hidden, and the product of
// the opacities of the element and its ancestors above 0. The geometry has no overflow
// clip data, so an element hidden by a scroll container still counts as visible.
export function visibilityMap(geom) {
  const [dw, dh] = geom.design || [1920, 1080];
  const byPath = new Map();
  const out = new Map();
  for (const e of geom.elements || []) {
    const parent = byPath.get(parentPath(e.path));
    const own = e.style ? Number(e.style.opacity ?? 1) : 1;
    const op = (parent ? parent.op : 1) * (Number.isFinite(own) ? own : 1);
    byPath.set(e.path, { op });
    const r = e.rect;
    const vis = !!r && r[2] > 0 && r[3] > 0 && op > 0.01 && (!e.style || e.style.visibility !== 'hidden')
      && r[0] < dw && r[1] < dh && r[0] + r[2] > 0 && r[1] + r[3] > 0;
    out.set(e, vis);
  }
  return out;
}

// Path of the nearest ancestor that has an element ID, or null.
export function ancestorIdMap(geom) {
  const idOf = new Map();
  const out = new Map();
  for (const e of geom.elements || []) {
    const pp = parentPath(e.path);
    const inherited = idOf.get(pp) || null;
    out.set(e, inherited);
    idOf.set(e.path, e.id || inherited);
  }
  return out;
}

// Write JSON in printable ASCII only: the project and output files must stay ASCII.
export function asciiJson(value, space = 1) {
  return JSON.stringify(value, null, space).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
export function writeAsciiJson(file, value, space = 1) { writeFileSync(file, asciiJson(value, space) + '\n'); }

// Text for HTML and Markdown: escape the markup characters and turn non-ASCII into entities.
export function escHtml(s) {
  return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    .replace(/[\u007f-\uffff]/g, c => '&#' + c.charCodeAt(0) + ';');
}
// Markdown keeps quotes readable: only the markup and table characters are escaped.
export function escMd(s) { return escHtml(s).replace(/&quot;/g, '"').replace(/\|/g, '\\|').replace(/\r?\n/g, ' '); }

export const fmtRect = r => r ? `[${r.map(v => (v === null || v === undefined ? '?' : Math.round(v * 100) / 100)).join(', ')}]` : '-';
