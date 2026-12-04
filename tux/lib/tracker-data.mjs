// Tracker data: merge the authored status of each screen (PROJ/tracker/status.json) with what
// the tool can measure (golden geometry, ID maps, provenance, contracts, lint, feedback).
// Pure functions on plain data; the command does the file reading. No browser.

export const EVIDENCE = ['E0', 'E1', 'E2', 'E3', 'E4', 'E5'];
export const PROVENANCE = ['game', 'authored', 'ai-placeholder', 'ai-accepted', 'unknown'];
export const REVIEW = ['ai-placeholder', 'unknown'];

// ---------- CSS selectors on golden geometry ----------
// The geometry keeps tag, classes and the element path, not the attributes. So only tag,
// class, "*", the stage id, and the descendant and child combinators can be checked offline.
// Anything else makes the selector "unresolved": the tracker says so, it does not guess.

function splitTop(s, sep) {
  const out = []; let depth = 0, cur = '', q = null;
  for (const c of s) {
    if (q) { cur += c; if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '(' || c === '[') depth++;
    if (c === ')' || c === ']') depth--;
    if (c === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map(x => x.trim()).filter(Boolean);
}

// Returns a list of alternatives; each is [{tag, cls[], root}, comb, {...}, ...] or null when unsupported.
export function parseSelector(sel, { stage } = {}) {
  return splitTop(String(sel), ',').map(alt => {
    const toks = alt.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean);
    const out = [];
    for (const t of toks) {
      if (t === '>') { if (!out.length || typeof out[out.length - 1] === 'string') return null; out.push('>'); continue; }
      if (out.length && typeof out[out.length - 1] !== 'string') out.push(' ');
      if (stage && t === stage) { out.push({ root: true }); continue; }
      const m = /^([a-zA-Z][a-zA-Z0-9-]*|\*)?((?:\.[A-Za-z_][\w-]*)*)$/.exec(t);
      if (!m || (!m[1] && !m[2])) return null;
      out.push({ tag: m[1] && m[1] !== '*' ? m[1].toLowerCase() : null, cls: m[2] ? m[2].slice(1).split('.') : [] });
    }
    return out.length && typeof out[out.length - 1] !== 'string' ? out : null;
  });
}

const parentPath = p => { const i = p.lastIndexOf('>'); return i < 0 ? '' : p.slice(0, i); };

function compoundOk(c, el) {
  if (!el) return !!c.root; // '' path = the stage
  if (c.root) return false;
  if (c.tag && el.tag !== c.tag) return false;
  if (c.cls.length) { const have = new Set(String(el.cls || '').split(/\s+/)); if (!c.cls.every(x => have.has(x))) return false; }
  return true;
}

// byPath: Map(path -> element) of one geometry file. Right-to-left match.
function matchAt(parts, k, path, byPath) {
  if (!compoundOk(parts[k], path === '' ? null : byPath.get(path))) return false;
  if (k === 0) return true;
  const comb = parts[k - 1];
  if (path === '') return false;
  if (comb === '>') return matchAt(parts, k - 2, parentPath(path), byPath);
  for (let p = parentPath(path); ; p = parentPath(p)) {
    if (matchAt(parts, k - 2, p, byPath)) return true;
    if (p === '') return false;
  }
}

// -> { supported: bool, hits: [element] }
export function selectAll(sel, elements, { stage, byPath } = {}) {
  const alts = parseSelector(sel, { stage });
  if (alts.some(a => !a)) return { supported: false, hits: [] };
  byPath = byPath || new Map(elements.map(e => [e.path, e]));
  const hits = elements.filter(e => alts.some(parts => matchAt(parts, parts.length - 1, e.path, byPath)));
  return { supported: true, hits };
}

// ---------- assets ----------
// Glob of provenance.json: "*" = one path segment part, "**" = any depth.
export function globToRegExp(g) {
  let r = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') { r += '.*'; i++; if (g[i + 1] === '/') i++; }
    else if (c === '*') r += '[^/]*';
    else if (c === '?') r += '[^/]';
    else r += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + r + '$');
}

// Asset paths of one geometry element: src and url(...) of backgroundImage. Hashed values
// (long data URIs, see the golden README) have no path and come back in `inline`.
export function elementAssets(el) {
  const paths = [], inline = [];
  const add = v => { if (!v || v === 'none') return; if (/^hash:/.test(v) || /^data:/.test(v)) inline.push(v); else paths.push(v.replace(/^\.\//, '').replace(/[?#].*$/, '')); };
  if (el.src) add(el.src);
  const bg = el.style && el.style.backgroundImage;
  if (bg && bg !== 'none') {
    // A hashed background can be a long gradient as well as a data URI: not counted.
    if (!/^hash:/.test(bg)) for (const m of bg.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) add(m[1]);
  }
  return { paths, inline };
}

export function compileProvenance(prov) {
  const assets = ((prov && prov.assets) || []).map((a, i) => ({ ...a, kind: 'asset', key: 'asset:' + a.match, order: i, re: globToRegExp(a.match) }));
  const elements = ((prov && prov.elements) || []).map((e, i) => ({ ...e, kind: 'element', key: 'element:' + e.selector, order: i }));
  return { assets, elements };
}
export const assetRule = (rules, path) => rules.assets.find(a => a.re.test(path)) || null;

// ---------- per screen measures from the golden geometry ----------
// geoms: Map(stateId -> elements[]). Returns per screen:
//   prov: { rule key -> {rule, elements, files:Set} }, unclassified: Set(path), inline: count,
//   idHits: Map(idEntry.id -> bool | null(unresolved))
export function measureScreens({ screenStates, geoms, rules, idMaps, stage }) {
  const out = new Map();
  for (const [screen, list] of screenStates) {
    const m = { prov: new Map(), unclassified: new Set(), inline: 0, idHits: new Map(), measured: 0 };
    const ids = idMaps.filter(x => x.screen === screen).flatMap(x => x.elements || []);
    for (const st of list) {
      const els = geoms.get(st);
      if (!els) continue;
      m.measured++;
      const byPath = new Map(els.map(e => [e.path, e]));
      const claimed = new Set();
      const bump = (rule, el, file) => {
        if (!m.prov.has(rule.key)) m.prov.set(rule.key, { rule, elements: 0, files: new Set() });
        const r = m.prov.get(rule.key); r.elements++; if (file) r.files.add(file);
      };
      // Element rules first: they win over asset rules (provenance.json note).
      for (const rule of rules.elements) {
        const { supported, hits } = selectAll(rule.selector, els, { stage, byPath });
        if (!supported) { if (!m.prov.has(rule.key)) m.prov.set(rule.key, { rule, elements: 0, files: new Set(), unresolved: true }); continue; }
        for (const el of hits) { if (claimed.has(el.path)) continue; claimed.add(el.path); bump(rule, el); }
      }
      for (const el of els) {
        if (claimed.has(el.path)) continue;
        const { paths, inline } = elementAssets(el);
        m.inline += inline.length;
        for (const p of paths) { const r = assetRule(rules, p); if (r) bump(r, el, p); else m.unclassified.add(p); }
      }
      for (const idEl of ids) {
        const { supported, hits } = selectAll(idEl.selector, els, { stage, byPath });
        const prev = m.idHits.get(idEl.id);
        if (!supported) { if (prev === undefined) m.idHits.set(idEl.id, null); }
        else m.idHits.set(idEl.id, !!prev || hits.length > 0);
      }
    }
    for (const idEl of ids) if (!m.idHits.has(idEl.id)) m.idHits.set(idEl.id, null);
    out.set(screen, m);
  }
  return out;
}

// Asset paths named in the project sources, for rules that no golden state shows.
export function sourceAssetRefs(texts, dirs) {
  const re = new RegExp(`(?:${dirs.map(d => d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})/[A-Za-z0-9_./-]+\\.[A-Za-z0-9]+`, 'g');
  const refs = new Map(); // path -> Set(file)
  for (const [file, text] of texts) for (const m of text.matchAll(re)) { if (!refs.has(m[0])) refs.set(m[0], new Set()); refs.get(m[0]).add(file); }
  return refs;
}

// ---------- contracts, lint, feedback ----------
export function latestRevision(latest) {
  if (latest == null) return null;
  if (typeof latest === 'number') return latest;
  if (typeof latest === 'string') { const m = /(\d+)/.exec(latest); return m ? +m[1] : null; }
  for (const k of ['revision', 'rev', 'latest']) if (latest[k] != null) return latestRevision(latest[k]);
  return null;
}

export function lintFindings(doc) {
  if (!doc) return null;
  if (Array.isArray(doc)) return doc;
  if (Array.isArray(doc.findings)) return doc.findings;
  return [];
}

const normId = id => String(id || '').replace(/\[\d+\]/g, '[*]');

// Screen of a comment: by its element ID (ID map of a screen), else by its state key (golden
// index). Returns null when no single screen fits.
export function commentScreen(c, { idScreen, keyScreens }) {
  const byId = idScreen.get(normId(c.elementId));
  if (byId) return byId;
  const ks = keyScreens.get(c.stateKey);
  return ks && ks.size === 1 ? [...ks][0] : null;
}

// ---------- merge ----------
export function buildTracker(input) {
  const { project, flow, states, screenStates, status = {}, idMaps = [], provenance, measures, contracts = new Map(),
    lint = null, comments = [], goldenIndex = null, sourceRefs = new Map(), stateKeys = new Map() } = input;
  const rules = compileProvenance(provenance);
  const statusScreens = (status && status.screens) || {};
  const warnings = [];
  for (const id of Object.keys(statusScreens)) if (!flow.screens.some(s => s.id === id)) warnings.push(`status.json: screen "${id}" is not in flow.json`);
  for (const id of contracts.keys()) if (!flow.screens.some(s => s.id === id)) warnings.push(`contract for screen "${id}", which is not in flow.json`);

  const stateScreen = new Map();
  for (const [sc, list] of screenStates) for (const st of list) stateScreen.set(st, sc);
  const goldenStatus = new Map(((goldenIndex && goldenIndex.states) || []).map(s => [s.id, s]));

  // Lint per screen.
  const findings = lintFindings(lint);
  const lintBy = new Map();
  const lintProject = { error: 0, warning: 0, info: 0, fresh: 0 };
  for (const f of findings || []) {
    const sc = (f.screen && screenStates.has(f.screen) ? f.screen : null) || (f.state && stateScreen.get(f.state)) || null;
    const bucket = sc ? (lintBy.get(sc) || (lintBy.set(sc, { error: 0, warning: 0, info: 0, fresh: 0, rules: {} }), lintBy.get(sc))) : lintProject;
    // A finding with the owner decision "exception" is not an error (live-contract.md 9.6): it counts as info.
    const sev = f.status === 'exception' ? 'info' : ['error', 'warning', 'info'].includes(f.severity) ? f.severity : 'info';
    bucket[sev]++;
    // The lint ratchet marks baseline findings "accepted"; only the others are new work (an exception is decided).
    if (f.status !== 'accepted' && f.status !== 'exception') bucket.fresh++;
    if (bucket.rules) bucket.rules[f.rule] = (bucket.rules[f.rule] || 0) + 1;
  }

  // Comments per screen.
  const idScreen = new Map();
  for (const m of idMaps) if (m.screen && m.screen !== '_shared') for (const e of m.elements || []) idScreen.set(normId(e.id), m.screen);
  const keyScreens = new Map();
  for (const [st, key] of stateKeys) { const sc = stateScreen.get(st); if (!sc) continue; if (!keyScreens.has(key)) keyScreens.set(key, new Set()); keyScreens.get(key).add(sc); }
  const commentList = comments.map(c => ({ ...c, screen: commentScreen(c, { idScreen, keyScreens }) }));

  const screens = flow.screens.map(s => {
    const st = statusScreens[s.id] || {};
    const list = screenStates.get(s.id) || [];
    const m = measures.get(s.id) || { prov: new Map(), unclassified: new Set(), inline: 0, idHits: new Map(), measured: 0 };
    const prov = Object.fromEntries(PROVENANCE.map(p => [p, 0]));
    for (const { rule, elements, unresolved } of m.prov.values()) if (!unresolved && elements) prov[rule.provenance] = (prov[rule.provenance] || 0) + 1;
    const hits = [...m.idHits.values()];
    const contract = contracts.get(s.id) || null;
    const errors = list.reduce((a, id) => a + (((goldenStatus.get(id) || {}).errors || []).length), 0);
    const failed = list.filter(id => goldenStatus.has(id) && goldenStatus.get(id).status !== 'ok').length;
    const cm = commentList.filter(c => c.screen === s.id);
    return {
      id: s.id, title: s.title || s.id, group: s.group || '', pattern: Array.isArray(s.pattern) ? s.pattern : [s.pattern || 'unknown'],
      states: list.length, measured: m.measured, defaultState: list.includes(s.default) ? s.default : list[0] || null,
      golden: { failed, errors },
      ids: { defined: hits.length, found: hits.filter(x => x === true).length, missing: hits.filter(x => x === false).length, unresolved: hits.filter(x => x === null).length,
        missingIds: [...m.idHits].filter(([, v]) => v === false).map(([k]) => k) },
      contract: contract ? { revision: contract.revision, date: contract.date || null, elements: contract.elements, states: contract.states } : null,
      lint: lint ? (lintBy.get(s.id) || { error: 0, warning: 0, info: 0, fresh: 0, rules: {} }) : null,
      comments: { open: cm.filter(c => c.status === 'open').length, total: cm.length },
      provenance: prov, unclassifiedAssets: [...m.unclassified].sort(), inlineImages: m.inline,
      review: [...m.prov.values()].filter(x => x.elements && REVIEW.includes(x.rule.provenance)).map(x => x.rule.key),
      evidence: EVIDENCE.includes(st.evidence) ? st.evidence : null,
      game: st.game || null, owner: st.owner || null, native: st.native || [], notes: st.notes || '',
      issues: (st.issues || []).map(i => ({ id: i.id, text: i.text, state: i.state || 'open', source: i.source || null, class: i.class || null })),
    };
  });
  for (const s of screens) if (!s.evidence) warnings.push(`screen "${s.id}" has no evidence level in status.json`);

  // AI content and unknown provenance: one row per rule, with the screens that use it.
  const allRules = [...rules.elements, ...rules.assets];
  const review = allRules.filter(r => REVIEW.includes(r.provenance)).map(r => {
    const used = [], files = new Set();
    let elements = 0, unresolved = false;
    for (const [sc, m] of measures) {
      const x = m.prov.get(r.key);
      if (!x) continue;
      if (x.unresolved) unresolved = true;
      if (x.elements) { used.push(sc); elements += x.elements; for (const f of x.files) files.add(f); }
    }
    const src = r.kind === 'asset' ? [...sourceRefs].filter(([p]) => r.re.test(p)) : [];
    return {
      kind: r.kind, match: r.kind === 'asset' ? r.match : r.selector, provenance: r.provenance, hint: r.hint || '', standsFor: r.standsFor || '',
      screens: used, elements, files: [...files].sort(),
      sourceFiles: src.map(([p]) => p).sort(), sourceIn: [...new Set(src.flatMap(([, f]) => [...f]))].sort(),
      resolved: unresolved ? false : used.length > 0 ? true : null,
    };
  });

  const count = (arr, key) => arr.reduce((a, x) => { const k = x[key] || 'none'; a[k] = (a[k] || 0) + 1; return a; }, {});
  const provRules = Object.fromEntries(PROVENANCE.map(p => [p, allRules.filter(r => r.provenance === p).length]));
  const totals = {
    screens: screens.length, states: states.length, statesMapped: stateScreen.size,
    goldenStates: goldenIndex ? (goldenIndex.states || []).length : 0, goldenFailed: screens.reduce((a, s) => a + s.golden.failed, 0),
    ids: idMaps.reduce((a, m) => a + (m.elements || []).length, 0), idMaps: idMaps.length,
    screensWithIds: screens.filter(s => s.ids.defined).length,
    contracts: screens.filter(s => s.contract).length,
    comments: { open: commentList.filter(c => c.status === 'open').length, total: commentList.length, unassigned: commentList.filter(c => !c.screen).length },
    provenanceRules: provRules,
    review: review.length, reviewUsed: review.filter(r => r.resolved).length,
    evidence: Object.fromEntries(EVIDENCE.map(e => [e, screens.filter(s => s.evidence === e).length])),
    game: count(screens, 'game'),
    issues: { open: screens.reduce((a, s) => a + s.issues.filter(i => i.state !== 'fixed' && i.state !== 'closed').length, 0), total: screens.reduce((a, s) => a + s.issues.length, 0) },
    lint: lint ? { ...['error', 'warning', 'info'].reduce((a, k) => (a[k] = (findings || []).filter(f => (f.status === 'exception' ? 'info' : f.severity || 'info') === k).length, a), {}), fresh: (findings || []).filter(f => f.status !== 'accepted' && f.status !== 'exception').length, project: lintProject } : null,
  };
  return {
    format: 'turboux-tracker', version: 1, project: project || null, totals, screens, review,
    comments: commentList.map(c => ({ elementId: c.elementId, screen: c.screen, status: c.status, text: c.text, author: c.author, createdAt: c.createdAt || null, stateKey: c.stateKey, file: c.file })),
    warnings,
  };
}
