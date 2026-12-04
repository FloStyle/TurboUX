// Canvas document: turn a project flow (flow.json, states.json) into a definition of the
// existing canvas schema (src/spec.js), so the application draws live screens and their links
// with its normal frame and connection code. Pure function: the caller reads the files.
//
// Schema mapping (the schema has no free edge list; a connection is drawn from a caller of a screen
// to the screen that its action visits):
//   flow screen        -> screen, kind "menu" (the start screen is the one "screen")
//   plain edge         -> one action { visit: to } + one button control of the source screen.
//                         The control has no box: it is an unplaced control, it only carries the route.
//   first "back" edge  -> screen.back; first "global" edge -> screen.pause. Other back and global
//                         edges become controls, like plain edges.
// A popup stays kind "menu": the schema refuses a reference picture on a modal.
// Frame positions: liveSeedLayout (one function for this generator and the application) gives a
// compact layout, one block per group in group order. The caller merges saved positions over it.
import { liveSeedLayout } from '../../src/live-layout.js';

export const MAX_CANVAS_BYTES = 256 * 1024;

const ID = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const cut = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 3).trimEnd() + '...' : t; };
const text = (s, n, fallback) => cut(s, n) || fallback;
const patterns = s => (Array.isArray(s.pattern) ? s.pattern : [s.pattern || 'unknown']);

// Throws when a flow ID cannot be a schema ID: the generator never renames silently, because the
// frame positions and the live messages use the flow IDs.
function checkId(id, what) {
  if (typeof id !== 'string' || id.length > 80 || !ID.test(id)) throw new Error(`${what} "${id}" is not a valid canvas ID (lower case, digits, . _ - separators)`);
  return id;
}

// project: project.json (id, title, viewport, stage). flow: flow.json. states: states.json list.
// summary (optional): { screens: [{ id, defaultState, evidence, states: [{id,title}] }] } from the live
// service; it gives the evidence level and the state titles. options:
//   liveField  true: each screen gets the "live" field and a reference picture under /live/ (needs
//              the schema extension of the frontend). false: the plain schema of today.
//   thumbs     Set of state IDs that have a golden picture; null = assume all.
//   base       URL prefix of the live static routes (default "/live/<project id>").
// Returns the definition, with non-enumerable `warnings` (list), `bytes` (JSON size), `positions`
// ({ id: { x, y } }, the seeded frame positions) and `lanes` (block box of each group).
// The screens come in group order (stable inside a group): the lists of the application group them by
// first appearance, so they show the groups in the same order as the canvas.
export function buildCanvasDoc({ project, flow, states = [], summary = null }, { liveField = true, thumbs = null, base } = {}) {
  const pid = checkId(project.id, 'project id');
  const screens = Array.isArray(flow && flow.screens) ? flow.screens : [];
  if (!screens.length) throw new Error('flow.json has no screens');
  if (screens.length > 60) throw new Error(`flow.json has ${screens.length} screens; the canvas schema allows 60`);
  const ids = new Set(screens.map(s => checkId(s.id, 'screen id')));
  const groupOrder = [...(flow.groups || []).map(g => g.id), ...screens.map(s => s.group)].filter((g, i, all) => all.indexOf(g) === i);
  const ordered = [...screens].sort((a, b) => groupOrder.indexOf(a.group) - groupOrder.indexOf(b.group));
  const start = ids.has(flow.start) ? flow.start : screens[0].id;
  const groupTitle = new Map((flow.groups || []).map(g => [g.id, g.title || g.id]));
  const stateTitle = new Map(states.map(s => [s.id, s.title || s.id]));
  const sum = new Map(((summary && summary.screens) || []).map(s => [s.id, s]));
  const prefix = base || `/live/${pid}`;
  const vw = project.viewport || {}, stage = project.stage || {};
  const width = Number.isInteger(stage.designWidth) ? stage.designWidth : vw.width || 1920;
  const height = Number.isInteger(stage.designHeight) ? stage.designHeight : vw.height || 1080;
  const warnings = [];

  // States of a screen: the summary list when given (it merges states.json "screen" fields), else flow.json.
  const screenStates = s => {
    const fromSummary = sum.get(s.id) && sum.get(s.id).states;
    if (Array.isArray(fromSummary)) return fromSummary.map(st => (typeof st === 'string' ? { id: st, title: stateTitle.get(st) || st } : { id: st.id, title: st.title || stateTitle.get(st.id) || st.id }));
    return (s.states || []).map(id => ({ id, title: stateTitle.get(id) || id }));
  };

  const actions = [];
  const out = ordered.map(s => {
    const list = screenStates(s);
    const def = (sum.get(s.id) && sum.get(s.id).defaultState) || (list.some(x => x.id === s.default) ? s.default : list[0] && list[0].id) || null;
    const evidenceLevel = sum.get(s.id) && sum.get(s.id).evidence;
    const screen = {
      id: s.id, kind: s.id === start ? 'screen' : 'menu', title: text(s.title, 200, s.id),
      description: text(s.note, 400, `Live screen. ${list.length} state(s). Pattern ${patterns(s).join(', ')}.`),
      lane: text(groupTitle.get(s.group) || s.group, 50, 'Ungrouped'),
      evidence: { status: 'proposed', method: 'source-review', note: text(`Routes from flow.json (derived from the mockup sources).${evidenceLevel ? ' Tracker evidence ' + evidenceLevel + '.' : ''}`, 400, 'Routes from flow.json.') },
      controls: [],
    };
    // The schema needs at least one state in a live field: a screen with no state stays a plain frame.
    if (liveField && def) {
      screen.live = { project: pid, screen: s.id, defaultState: def, states: list.slice(0, 64), pattern: patterns(s).slice(0, 8) };
      if (!thumbs || thumbs.has(def)) {
        screen.reference = {
          image: `${prefix}/thumb/${def}.png`, alt: text(`${s.title || s.id}, state ${stateTitle.get(def) || def}`, 200, s.id), width, height,
          evidence: { status: 'observed', method: 'browser-replay', note: text(`Golden picture of state ${def}, captured from the live mockup.`, 400, 'Golden picture.') },
          hotspots: [],
        };
      }
    }
    return screen;
  });
  const byId = new Map(out.map(s => [s.id, s]));

  (flow.edges || []).forEach((e, i) => {
    const from = byId.get(e && e.from);
    if (!from || !ids.has(e.to)) { warnings.push(`edge ${i + 1} (${e && e.from} -> ${e && e.to}): unknown screen, skipped`); return; }
    const action = { id: `route.${i + 1}`, label: text(e.via, 80, `To ${e.to}`), rules: [{ effects: [{ type: 'visit', screen: e.to }] }] };
    actions.push(action);
    if (e.kind === 'back' && !from.back) { from.back = action.id; return; }
    if (e.kind === 'global' && !from.pause) { from.pause = action.id; return; }
    if (from.controls.length >= 40) { warnings.push(`edge ${i + 1}: screen "${from.id}" has more than 40 routes; not drawn`); actions.pop(); return; }
    const kind = e.kind ? `[${e.kind}] ` : '';
    from.controls.push({
      id: `${from.id}.route-${from.controls.length + 1}`, type: 'button', label: text(kind + (e.via || 'To ' + e.to), 200, e.to), action: action.id,
      ...(e.input || e.note ? { detail: text([e.input ? 'Input: ' + e.input : '', e.note || ''].filter(Boolean).join('. '), 400, 'Route') } : {}),
    });
  });
  if (actions.length > 160) throw new Error(`flow.json has ${actions.length} routes; the canvas schema allows 160 actions`);
  for (const s of out) if (s.controls.length) s.initialFocus = s.controls[0].id;

  const doc = {
    version: 1, id: pid, title: text(project.title, 200, pid), start,
    viewport: { width: Math.min(3840, Math.max(320, width)), height: Math.min(2160, Math.max(180, height)), safeArea: 0.06 },
    settings: [], actions, screens: out,
  };
  let bytes = Buffer.byteLength(JSON.stringify(doc));
  if (bytes > MAX_CANVAS_BYTES) {
    // Details are the least useful text; drop them before giving up.
    for (const s of out) for (const c of s.controls) delete c.detail;
    bytes = Buffer.byteLength(JSON.stringify(doc));
    warnings.push('control details removed: the document exceeded 256 KiB');
    if (bytes > MAX_CANVAS_BYTES) throw new Error(`canvas document is ${bytes} bytes; the limit is ${MAX_CANVAS_BYTES}`);
  }
  // Non-enumerable: JSON.stringify(doc) stays a clean definition.
  Object.defineProperty(doc, 'warnings', { value: warnings, enumerable: false });
  Object.defineProperty(doc, 'bytes', { value: bytes, enumerable: false });
  const seeded = seedPositions(flow);
  Object.defineProperty(doc, 'positions', { value: seeded.positions, enumerable: false });
  Object.defineProperty(doc, 'lanes', { value: seeded.lanes, enumerable: false });
  return doc;
}

// Seeded frame positions of a flow: { positions: { id: { x, y } }, lanes, width, height }.
export function seedPositions(flow, options) {
  return liveSeedLayout({ start: flow.start, screens: (flow.screens || []).map(s => ({ id: s.id, group: s.group || '' })), edges: flow.edges || [], groups: (flow.groups || []).map(g => g.id) }, options);
}
