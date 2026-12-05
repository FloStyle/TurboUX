// Contract -> scene document (live-contract.md 9.12). The format is "turboui-scene" v1 of src/interchange.js
// (the Figma adapter reads it). src/interchange.js exports no validator, so validateScene below repeats
// the structural checks of its importScene: format, version, coordinate space, node and child limits,
// unique IDs, finite boxes. Pure functions: no disk, no browser.

export const SCENE_FORMAT = 'turboui-scene';
// Limits of importScene in src/interchange.js.
export const LIMITS = { frames: 100, children: 80, depth: 40, losses: 100, loss: 1000 };

// Node ID of one instance: the element ID, or "<id>#<n>" for an instance of a repeated ID.
export const instanceId = (id, n, repeated) => (repeated ? `${id}#${n}` : id);

function hex2(n) { return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0'); }
// "rgb(1, 2, 3)" / "rgba(1, 2, 3, 0.5)" -> "#010203" (alpha dropped), null for a transparent color.
export function cssColorToHex(v) {
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/.exec(String(v || '').trim());
  if (!m) return /^#[0-9a-f]{6}$/i.test(v || '') ? v.toLowerCase() : null;
  if (m[4] !== undefined && parseFloat(m[4]) === 0) return null;
  return '#' + hex2(+m[1]) + hex2(+m[2]) + hex2(+m[3]);
}
const px = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };

function typeOf(component) {
  const c = String(component || '');
  if (/^button/.test(c)) return 'button';
  if (/^toggle/.test(c)) return 'toggle';
  if (/^slider/.test(c)) return 'slider';
  if (/^(image|icon|glyph)/.test(c)) return 'image';
  if (/^text/.test(c)) return 'text';
  return 'card';
}

function appearance(style = {}) {
  const a = {};
  const fill = cssColorToHex(style.backgroundColor); if (fill) a.fill = fill;
  const ink = cssColorToHex(style.color); if (ink) a.ink = ink;
  const fs = px(style.fontSize); if (fs !== null) a.fontSize = fs;
  const r = px(style.borderRadius); if (r) a.radius = r;
  if (style.fontFamily) a.fontFamily = style.fontFamily;
  if (style.opacity !== undefined && Number(style.opacity) !== 1) a.opacity = Number(style.opacity);
  return a;
}

const contains = (o, i) => o[0] <= i[0] + 0.5 && o[1] <= i[1] + 0.5 && o[0] + o[2] >= i[0] + i[2] - 0.5 && o[1] + o[3] >= i[1] + i[3] - 0.5;
const center = r => [r[0] + r[2] / 2, r[1] + r[3] / 2];
const inside = (o, p) => p[0] >= o[0] && p[1] >= o[1] && p[0] <= o[0] + o[2] && p[1] <= o[1] + o[3];

// Instances of a contract in one state: [{ nid, id, n, component, rect, text, style }], visible only.
export function contractInstances(contract, state) {
  const out = [];
  for (const e of contract.elements || []) {
    const list = (e.states && e.states[state]) || [];
    const repeated = /\[\*\]/.test(e.id);
    list.forEach((x, n) => {
      if (!x.visible || !x.rect) return;
      out.push({ nid: instanceId(e.id, n, repeated), id: e.id, n, component: e.component || null, rect: x.rect, text: x.text || '', style: x.style || {} });
    });
  }
  return out;
}

// The parent of an instance: an instance of the nearest ID prefix ("a.b[*]" for "a.b[*].c") that
// contains it. Repeated IDs count their instances over the whole state, so the index alone does not
// name the parent: the rectangle does.
function parentDefs(id, defIds) {
  const out = [];
  let s = id;
  for (;;) { const i = s.lastIndexOf('.'); if (i < 0) break; s = s.slice(0, i); if (defIds.has(s)) out.push(s); }
  return out;
}

export function contractToScene(contract, { projectId, state = null, viewport = { width: 1920, height: 1080, safeArea: 0.06 }, tokens = {}, title = null } = {}) {
  const sid = state || (contract.states[0] && contract.states[0].id);
  if (!sid || !contract.states.some(s => s.id === sid)) throw new Error(`state "${state}" is not in the contract (states: ${contract.states.map(s => s.id).join(', ')})`);
  const inst = contractInstances(contract, sid);
  const defIds = new Set(inst.map(x => x.id));
  const byDef = new Map();
  for (const x of inst) { if (!byDef.has(x.id)) byDef.set(x.id, []); byDef.get(x.id).push(x); }
  const parentOf = new Map();
  for (const x of inst) {
    for (const pid of parentDefs(x.id, defIds)) {
      const cands = byDef.get(pid).filter(p => contains(p.rect, x.rect) || inside(p.rect, center(x.rect)));
      if (cands.length) { cands.sort((a, b) => a.rect[2] * a.rect[3] - b.rect[2] * b.rect[3]); parentOf.set(x.nid, cands[0].nid); break; }
    }
  }
  const kids = new Map([[null, []]]);
  for (const x of inst) { const p = parentOf.get(x.nid) || null; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(x); }
  const losses = [
    `Measured contract ${contract.screen} revision ${contract.revision}, state ${sid}. Geometry is in artboard (design) pixels.`,
    'Live screen elements have no TurboUX control type: the type is derived from the component name.',
    'Pictures, fonts, gradients, shadows and animations are not embedded. Only solid colors, font size and radius are carried.',
    'Hidden elements and element IDs with no instance in this state are left out.',
  ];
  let overflow = 0;
  const node = x => {
    const ch = build(x.nid);
    const n = { id: x.nid, type: ch.length ? 'group' : typeOf(x.component), name: x.text ? x.text.slice(0, 80) : x.id,
      box: { x: x.rect[0], y: x.rect[1], width: x.rect[2], height: x.rect[3] }, appearance: appearance(x.style),
      preset: x.component, children: ch };
    return n;
  };
  // A level holds at most LIMITS.children nodes: the rest goes into derived groups.
  function build(pid) {
    const list = (kids.get(pid) || []).map(node);
    if (list.length <= LIMITS.children) return list;
    overflow++;
    const out = [];
    for (let i = 0; i < list.length; i += LIMITS.children - 1) {
      const part = list.slice(i, i + LIMITS.children - 1);
      const x0 = Math.min(...part.map(n => n.box.x)), y0 = Math.min(...part.map(n => n.box.y));
      out.push({ id: `${pid || contract.screen}~part${out.length + 1}`, type: 'group', name: `part ${out.length + 1}`,
        box: { x: x0, y: y0, width: Math.max(...part.map(n => n.box.x + n.box.width)) - x0, height: Math.max(...part.map(n => n.box.y + n.box.height)) - y0 }, children: part });
    }
    if (out.length > LIMITS.children) throw new Error(`too many nodes under ${pid || 'the frame'} (${list.length})`);
    return out;
  }
  const children = build(null);
  if (overflow) losses.push(`${overflow} level(s) had more than ${LIMITS.children} nodes: they are split into derived groups named "~part<n>".`);
  return {
    format: SCENE_FORMAT, version: 1, coordinateSpace: 'artboard', projectId, baseRevision: contract.revision,
    viewport, tokens, gridPresets: [],
    nodes: [{ id: contract.screen, type: 'frame', name: title || contract.screen, grid: null, children }],
    losses,
    source: { kind: 'contract', screen: contract.screen, revision: contract.revision, state: sid, date: contract.date, sha256: (contract.source && contract.source.sha256) || null },
  };
}

// Structural checks of importScene (src/interchange.js). Returns a list of errors (empty = valid).
export function validateScene(scene) {
  const errs = [];
  if (!scene || scene.format !== SCENE_FORMAT || scene.version !== 1) return ['format must be turboui-scene version 1'];
  if (scene.coordinateSpace !== undefined && scene.coordinateSpace !== 'artboard') errs.push('coordinateSpace must be artboard');
  if (!Array.isArray(scene.nodes) || scene.nodes.length > LIMITS.frames) errs.push(`nodes must be an array of at most ${LIMITS.frames} frames`);
  if (scene.losses !== undefined && (!Array.isArray(scene.losses) || scene.losses.length > LIMITS.losses || scene.losses.some(l => typeof l !== 'string' || l.length > LIMITS.loss))) errs.push('losses must be short strings');
  const seen = new Set();
  const box = (n, where) => {
    if (n.box === undefined || n.box === null) return;
    if (!['x', 'y', 'width', 'height'].every(k => Number.isFinite(n.box[k]))) errs.push(`${where}: box needs finite x, y, width, height`);
  };
  const visit = (items, depth, where) => {
    if (!Array.isArray(items) || items.length > LIMITS.children || depth > LIMITS.depth) { errs.push(`${where}: children must be an array of at most ${LIMITS.children}, depth ${LIMITS.depth}`); return; }
    for (const it of items) {
      if (!it || typeof it.id !== 'string' || !it.id) { errs.push(`${where}: a node has no id`); continue; }
      if (seen.has(it.id)) errs.push(`duplicate scene ID ${it.id}`);
      seen.add(it.id);
      box(it, it.id);
      if (it.children !== undefined) visit(it.children, depth + 1, it.id);
    }
  };
  for (const f of scene.nodes || []) {
    if (!f || f.type !== 'frame') { errs.push('each top node must be a frame'); continue; }
    if (seen.has(f.id)) errs.push(`duplicate scene ID ${f.id}`);
    seen.add(f.id);
    visit(f.children, 0, f.id);
  }
  return errs;
}

// All nodes of a scene with a box, flattened: [{ id, name, type, box, preset, appearance, depth }].
export function flattenScene(scene) {
  const out = [];
  const walk = (items, depth) => { for (const it of items || []) { if (it.box) out.push({ id: it.id, name: it.name || '', type: it.type, box: it.box, preset: it.preset ?? null, appearance: it.appearance || null, depth }); walk(it.children, depth + 1); } };
  for (const f of (scene && scene.nodes) || []) walk(f.children, 0);
  return out;
}
