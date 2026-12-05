// Read-only Unreal adapter (live-contract.md 9.4, 9.7). It lists file NAMES of a game tree and reads
// C++ headers. It never opens a .uasset file and never writes in the game tree: the index and the
// plans go into the project folder. The game facts (root, folders, prefixes) come from
// project.json "game", so the tool stays generic.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

export const INDEX_FORMAT = 'turboux-unreal-index';
export const PLAN_FORMAT = 'turboux-unreal-provenance-plan';
export const indexPath = project => join(project.dir, '.turboux', 'unreal-index.json');

// Folders that hold one file per placed actor: very many files, never a UI asset.
const SKIP_DIRS = /^(__ExternalActors__|__ExternalObjects__|Intermediate|Binaries|Saved|DerivedDataCache|\.git)$/i;
const MACRO_RE = /\b(UCLASS|USTRUCT|UENUM|UINTERFACE)\s*\(/g;
const DECL_RE = /\b(?:class|struct|enum\s+class|enum)\s+(?:[A-Z0-9_]+_API\s+)?([A-Za-z_][A-Za-z0-9_]*)/y;

const slash = p => p.split('\\').join('/');

// project.json "game" -> normalized config, or null when the project has none.
export function gameConfig(project) {
  const g = project && project.game;
  if (!g || typeof g !== 'object' || typeof g.root !== 'string' || !g.root) return null;
  const list = v => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).filter(x => typeof x === 'string' && x);
  return {
    root: g.root, content: list(g.content), source: list(g.source),
    assetPrefixes: list(g.assetPrefixes), skipDirs: list(g.skipDirs),
  };
}

function walk(dir, onFile, skip) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name) && !skip.has(e.name)) walk(join(dir, e.name), onFile, skip); }
    else if (e.isFile()) onFile(dir, e.name);
  }
}

// C++ reflection declarations of one header text: [{ name, kind, line }].
export function scanHeader(text) {
  const out = [];
  MACRO_RE.lastIndex = 0;
  let m;
  while ((m = MACRO_RE.exec(text))) {
    // Skip the macro arguments (balanced parentheses), then read the next declaration.
    let i = m.index + m[0].length, depth = 1;
    while (i < text.length && depth) { const c = text[i++]; if (c === '(') depth++; else if (c === ')') depth--; }
    const rest = text.slice(i, i + 400);
    const at = rest.search(/\b(class|struct|enum)\b/);
    if (at < 0) continue;
    DECL_RE.lastIndex = at;
    const d = DECL_RE.exec(rest);
    if (!d) continue;
    out.push({ name: d[1], kind: m[1], line: text.slice(0, m.index).split('\n').length });
  }
  return out;
}

// Build the index. Returns the JSON document. Asset entries: name, path (relative to the root,
// forward slashes), modified (ISO), size. Class entries: name, kind, file, line.
export function buildIndex(cfg, { now = () => Date.now() } = {}) {
  const t0 = now();
  const root = resolve(cfg.root);
  if (!existsSync(root)) throw new Error(`game root not found: ${cfg.root}`);
  const skip = new Set(cfg.skipDirs || []);
  const prefixes = cfg.assetPrefixes || [];
  const assets = [], classes = [], headers = [];
  let seenAssets = 0, seenHeaders = 0;
  for (const c of cfg.content) {
    walk(join(root, c), (dir, name) => {
      if (!name.toLowerCase().endsWith('.uasset')) return;
      seenAssets++;
      const base = name.slice(0, -7);
      if (prefixes.length && !prefixes.some(p => base.startsWith(p))) return;
      const abs = join(dir, name);
      // Only the directory entry is read: name, time and size. The file content stays closed.
      const st = statSync(abs);
      assets.push({ name: base, path: slash(abs.slice(root.length + 1)), modified: new Date(st.mtimeMs).toISOString(), size: st.size });
    }, skip);
  }
  for (const s of cfg.source) {
    walk(join(root, s), (dir, name) => {
      if (!name.endsWith('.h')) return;
      seenHeaders++;
      const abs = join(dir, name);
      const rel = slash(abs.slice(root.length + 1));
      headers.push(rel);
      let text;
      try { text = readFileSync(abs, 'latin1'); } catch { return; }
      if (!text.includes('UCLASS') && !text.includes('USTRUCT') && !text.includes('UENUM') && !text.includes('UINTERFACE')) return;
      for (const d of scanHeader(text)) classes.push({ name: d.name, kind: d.kind, file: rel, line: d.line });
    }, skip);
  }
  assets.sort((a, b) => (a.path < b.path ? -1 : 1));
  classes.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.file < b.file ? -1 : 1));
  headers.sort();
  return {
    format: INDEX_FORMAT, version: 1, date: new Date().toISOString(),
    root: slash(cfg.root), content: cfg.content, source: cfg.source, assetPrefixes: prefixes,
    stats: { assetFilesSeen: seenAssets, assets: assets.length, headersSeen: seenHeaders, classes: classes.length, ms: now() - t0 },
    assets, classes, headers,
  };
}

// Lookup tables of an index (built once per index object).
const TABLES = new WeakMap();
function tables(index) {
  let t = TABLES.get(index);
  if (t) return t;
  const add = (map, k, v) => { const key = k.toLowerCase(); if (!map.has(key)) map.set(key, []); map.get(key).push(v); };
  t = { byName: new Map(), byClass: new Map(), byHeader: new Map() };
  for (const a of index.assets || []) add(t.byName, a.name, a);
  // A C++ class is named with or without its U/A/F/E/I prefix.
  for (const c of index.classes || []) { add(t.byClass, c.name, c); if (/^[UAFEI][A-Z]/.test(c.name)) add(t.byClass, c.name.slice(1), c); }
  for (const h of index.headers || []) add(t.byHeader, basename(h), h);
  TABLES.set(index, t);
  return t;
}

// "/Game/A/WBP_X.WBP_X" -> { name: "WBP_X", tail: "a/wbp_x" }; "Content/A/WBP_X.uasset" -> name WBP_X.
function parseName(raw) {
  let n = slash(String(raw).trim());
  let tail = null;
  const op = /^\/[A-Za-z0-9_]+\/(.+?)(?:\.[A-Za-z0-9_]+)?$/.exec(n);
  if (op) tail = op[1].toLowerCase();
  n = n.slice(n.lastIndexOf('/') + 1).replace(/\.uasset$/i, '');
  if (!/\.h$/i.test(n)) { const dot = n.indexOf('.'); if (dot > 0) n = n.slice(0, dot); }
  return { name: n, tail };
}

const assetHit = a => ({ kind: 'asset', name: a.name, path: a.path, modified: a.modified, size: a.size });
const classHit = c => ({ kind: 'class', name: c.name, classKind: c.kind, file: c.file, line: c.line });

// One name -> { name, status: found|missing|ambiguous|no-index, kind?, path?, modified?, file?, line?, candidates? }.
// Order: a header file name, then assets, then classes (a Blueprint class "X_C" is the asset X).
export function lookup(index, raw) {
  if (!index) return { name: raw, status: 'no-index' };
  const t = tables(index);
  const { name, tail } = parseName(raw);
  const key = name.toLowerCase();
  let list;
  if (/\.h$/i.test(name)) list = (t.byHeader.get(key) || []).map(file => ({ kind: 'header', file }));
  else {
    list = (t.byName.get(key) || t.byName.get(key.replace(/_c$/, '')) || []).map(assetHit);
    if (tail && list.length > 1) { const nar = list.filter(c => c.path.toLowerCase().replace(/\.uasset$/, '').endsWith(tail)); if (nar.length) list = nar; }
    if (!list.length) list = (t.byClass.get(key) || []).map(classHit);
  }
  if (!list.length) return { name: raw, status: 'missing' };
  if (list.length > 1) return { name: raw, status: 'ambiguous', count: list.length, candidates: list.slice(0, 10) };
  return { ...list[0], name: raw, match: list[0].name || basename(list[0].file), status: 'found' };
}

// Name search for a picker: prefix matches first, then substring matches.
export function searchIndex(index, query, limit = 50) {
  if (!index) return [];
  const q = String(query || '').toLowerCase();
  const pre = [], sub = [];
  const take = (n, x) => { const l = n.toLowerCase(); if (!q || l.startsWith(q)) pre.push(x); else if (l.includes(q)) sub.push(x); };
  for (const a of index.assets || []) take(a.name, assetHit(a));
  for (const c of index.classes || []) take(c.name, classHit(c));
  return [...pre, ...sub].slice(0, Math.max(0, Math.min(limit, 500)));
}

export function loadIndex(project) {
  const f = indexPath(project);
  if (!existsSync(f)) return null;
  return JSON.parse(readFileSync(f, 'utf8'));
}

function readJson(file) { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } }

// Fields of a binding that name something the index can hold. A "widget" inside an element
// binding is a widget NAME inside a Widget Blueprint: the file index cannot see it.
const SCREEN_FIELDS = ['widget', 'class', 'definition'];
const ELEMENT_FIELDS = ['class', 'asset'];

function resolveEntry(index, value, fields) {
  if (typeof value === 'string') return { fields: { widget: lookup(index, value) } };
  if (!value || typeof value !== 'object') return { fields: {} };
  const out = { fields: {} };
  for (const k of fields) if (typeof value[k] === 'string' && value[k]) out.fields[k] = lookup(index, value[k]);
  if (fields === ELEMENT_FIELDS && typeof value.widget === 'string') out.fields.widget = { name: value.widget, status: 'inner' };
  return out;
}

// Worst status of an entry: missing > ambiguous > found. "inner" and "no-index" do not count.
function entryStatus(e) {
  const s = Object.values(e.fields).map(f => f.status);
  if (s.includes('no-index')) return 'no-index';
  if (s.includes('missing')) return 'missing';
  if (s.includes('ambiguous')) return 'ambiguous';
  if (s.includes('found')) return 'found';
  return s.length ? 'inner' : 'empty';
}

// Resolve PROJ/bindings/unreal.json and the "native" names of PROJ/tracker/status.json against
// the index. A screen binding is a string (asset name or object path) or { widget, class, definition, note }.
export function resolveBindings(project, { index = undefined, bindings = undefined, tracker = undefined } = {}) {
  if (index === undefined) index = loadIndex(project);
  if (bindings === undefined) bindings = readJson(join(project.dir, 'bindings', 'unreal.json')) || {};
  if (tracker === undefined) tracker = readJson(join(project.dir, 'tracker', 'status.json')) || {};
  const summary = { found: 0, missing: 0, ambiguous: 0, inner: 0 };
  const count = st => { if (st in summary) summary[st]++; };
  const part = (obj, fields) => {
    const out = {};
    for (const [k, v] of Object.entries(obj || {})) {
      const e = resolveEntry(index, v, fields);
      e.status = entryStatus(e);
      for (const f of Object.values(e.fields)) count(f.status);
      out[k] = e;
    }
    return out;
  };
  const screens = part(bindings.screens, SCREEN_FIELDS);
  const elements = part(bindings.elements, ELEMENT_FIELDS);
  const assets = part(bindings.assets, ['asset']);
  const native = {};
  const nativeSummary = { found: 0, missing: 0, ambiguous: 0 };
  for (const [screen, s] of Object.entries((tracker && tracker.screens) || {})) {
    const list = Array.isArray(s && s.native) ? s.native.filter(x => typeof x === 'string') : [];
    if (!list.length) continue;
    native[screen] = list.map(n => { const r = lookup(index, n); if (r.status in nativeSummary) nativeSummary[r.status]++; return r; });
  }
  return {
    index: index ? { date: index.date, assets: (index.assets || []).length, classes: (index.classes || []).length } : null,
    screens, elements, assets, native, summary, nativeSummary,
  };
}

// Binding coverage of one screen: element bindings whose ID belongs to the screen / IDs of the screen.
export function bindingCoverage(elementIds, bindings) {
  const bound = elementIds.filter(id => bindings && bindings.elements && bindings.elements[id]);
  return { bound: bound.length, ids: elementIds.length };
}

// Provenance plan: for each provenance key bound to a game asset, the metadata tags that an
// integration agent sets in the game. The tool sets nothing in the game.
export function provenancePlan(project, { index = undefined, bindings = undefined, provenance = undefined } = {}) {
  if (index === undefined) index = loadIndex(project);
  if (bindings === undefined) bindings = readJson(join(project.dir, 'bindings', 'unreal.json')) || {};
  if (provenance === undefined) provenance = readJson(join(project.dir, project.provenance || 'provenance.json')) || {};
  const recs = new Map();
  for (const r of provenance.assets || []) if (r && r.match) recs.set(r.match, r);
  for (const r of provenance.elements || []) if (r && r.selector) recs.set(r.selector, r);
  const items = [], skipped = [];
  for (const [key, b] of Object.entries(bindings.assets || {})) {
    const asset = typeof b === 'string' ? b : b && b.asset;
    if (!asset) { skipped.push({ key, reason: 'no asset name' }); continue; }
    const rec = recs.get(key) || null;
    const r = lookup(index, asset);
    items.push({
      key, asset, provenance: rec ? rec.provenance : null, standsFor: rec ? rec.standsFor || null : null,
      resolved: { status: r.status, path: r.path || null, candidates: r.candidates || undefined },
      tags: { 'TurboUX.Provenance': rec ? rec.provenance : 'unknown', 'TurboUX.Id': `${project.id}:${key}` },
      note: (b && b.note) || '',
    });
    if (!rec) skipped.push({ key, reason: 'no provenance record with this match or selector: tag value "unknown"' });
  }
  for (const [id, b] of Object.entries(bindings.elements || {})) {
    if (!b || typeof b !== 'object' || !b.asset) continue;
    const r = lookup(index, b.asset);
    items.push({ key: id, asset: b.asset, provenance: null, standsFor: null, resolved: { status: r.status, path: r.path || null }, tags: { 'TurboUX.Id': `${project.id}:${id}` }, note: b.note || '' });
  }
  return {
    format: PLAN_FORMAT, version: 1, date: new Date().toISOString(), project: project.id,
    note: 'Plan for an integration agent. Set each tag as asset metadata in the game editor. TurboUX sets nothing in the game.',
    items, skipped,
    summary: { items: items.length, found: items.filter(i => i.resolved.status === 'found').length },
  };
}
