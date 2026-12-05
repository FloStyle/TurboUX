// Element ID maps of a project (PROJ/<ids>/*.json) and their resolution in a page.
// The golden capture uses this to write an optional `id` on each geometry element,
// so lint and freeze can work by element ID with no browser of their own.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Order of the maps. The first map that claims an element wins, so a popup map must come before
// the map of the page under it. With flow.json screenOrder (popups and overlays first, the order of
// the live bridge): the screens of screenOrder, then the other screens in flow.json order, then the
// maps of unknown screens, then the shared maps (file name starts with "_"). Without screenOrder:
// screen maps by file name, shared maps last. list: entries; info(entry) -> { screen, shared, file }.
export function orderIdMaps(list, flow, info) {
  const byName = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  const rows = list.map((v, i) => ({ v, i, ...info(v) }));
  const order = flow && Array.isArray(flow.screenOrder) && flow.screenOrder.length ? flow.screenOrder : null;
  if (!order) return rows.sort((a, b) => (a.shared - b.shared) || byName(a, b) || a.i - b.i).map(r => r.v);
  const rank = new Map();
  for (const id of order) if (typeof id === 'string' && !rank.has(id)) rank.set(id, rank.size);
  for (const s of Array.isArray(flow.screens) ? flow.screens : []) if (s && typeof s.id === 'string' && !rank.has(s.id)) rank.set(s.id, rank.size);
  const key = r => (r.shared ? 2e9 : rank.has(r.screen) ? rank.get(r.screen) : 1e9);
  return rows.sort((a, b) => key(a) - key(b) || byName(a, b) || a.i - b.i).map(r => r.v);
}
// flow.json of a project, or null: only its screen order is used here.
export function loadFlowOrder(projectDir) {
  try { const f = JSON.parse(readFileSync(join(projectDir, 'flow.json'), 'utf8')); return { screenOrder: f.screenOrder, screens: (f.screens || []).map(s => ({ id: s && s.id })) }; } catch { return null; }
}

// Maps in the order of orderIdMaps: the first map that claims an element wins.
export function loadIdMaps(projectDir, idsDirName = 'ids') {
  if (!projectDir) return [];
  const dir = join(projectDir, idsDirName);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  const files = readdirSync(dir).filter(f => f.endsWith('.json')).sort((a, b) => (a.startsWith('_') - b.startsWith('_')) || (a < b ? -1 : a > b ? 1 : 0));
  const maps = [];
  for (const f of files) {
    const v = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    for (const m of Array.isArray(v) ? v : [v]) {
      if (!m || !Array.isArray(m.elements)) continue;
      maps.push({ file: f, screen: m.screen || f.replace(/\.json$/, ''), when: m.when || 'true', shared: f.startsWith('_'), elements: m.elements });
    }
  }
  return orderIdMaps(maps, loadFlowOrder(projectDir), m => m);
}

// Read the project manifest only for the name of the ids folder; a missing or
// broken manifest means "no maps", because the capture must not fail on side data.
export function loadProjectIdMaps(projectDir) {
  if (!projectDir) return [];
  let name = 'ids';
  try { name = JSON.parse(readFileSync(join(projectDir, 'project.json'), 'utf8')).ids || 'ids'; } catch { return []; }
  try { return loadIdMaps(projectDir, name); } catch { return []; }
}

// Browser expression. Returns { screens: [active map screens], byPath: { path: { id, n } } }.
// The path rule must stay the same as __tux.measure in runtime/harness.js:
// ">" + tag + ":nth-child(i)" from the stage, without the first ">".
export function idResolverExpression(maps, stage) {
  const slim = maps.map(m => ({ screen: m.screen, when: m.when, shared: m.shared, elements: m.elements.map(e => ({ id: e.id, selector: e.selector })) }));
  return `(function(maps, stageSel){
  var S = document.querySelector(stageSel); if (!S) return { screens: [], byPath: {} };
  function pathOf(el){ var parts = []; while (el && el !== S) { var i = 1; for (var s = el.previousElementSibling; s; s = s.previousElementSibling) i++; parts.unshift(el.tagName.toLowerCase() + ':nth-child(' + i + ')'); el = el.parentElement; } return el === S ? parts.join('>') : null; }
  var screens = [], byPath = {}, bad = [];
  maps.forEach(function(m){
    var on = false; try { on = !!(0, eval)(m.when); } catch (e) { on = false; }
    if (!on) return;
    if (!m.shared) screens.push(m.screen);
    m.elements.forEach(function(e){
      var list; try { list = S.querySelectorAll(e.selector); } catch (x) { bad.push(e.id); return; }
      for (var i = 0; i < list.length; i++) { var p = pathOf(list[i]); if (p && !byPath[p]) byPath[p] = { id: e.id, n: i }; }
    });
  });
  return { screens: screens, byPath: byPath, badSelectors: bad };
})(${JSON.stringify(slim)}, ${JSON.stringify(stage)})`;
}

// Writes `id` (and `idn`, the index among the matches of a repeated ID) on the elements.
export function annotateElements(elements, resolved) {
  let n = 0;
  for (const e of elements) {
    const hit = resolved && resolved.byPath && resolved.byPath[e.path];
    if (!hit) continue;
    e.id = hit.id;
    if (/\[\*\]/.test(hit.id)) e.idn = hit.n;
    n++;
  }
  return n;
}

// All element definitions of the maps that apply to a screen: the screen map(s), then the shared ones.
export function elementsForScreen(maps, screen) {
  const out = [], seen = new Set();
  for (const m of maps) {
    if (m.screen !== screen && !m.shared) continue;
    for (const e of m.elements) if (!seen.has(e.id)) { seen.add(e.id); out.push({ ...e, map: m.screen, shared: m.shared }); }
  }
  return out;
}
