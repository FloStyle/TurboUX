/* tux overlay: inspect, comments, "AI content" view, grid and Edit mode for a mockup page.
 *
 * Plain browser JavaScript, no dependency. Inject it right after <script id="tux-config">
 * (and after <script id="tux-live">, the live bridge), which define window.__TUX__ and
 * window.__tuxLive. Best place: early in <head>, before the page scripts. The input guards
 * are window capture listeners, and the browser calls those in the order of registration: a
 * page listener registered first can call stopImmediatePropagation and hide the keys from the
 * overlay. At the end of <body> the overlay still works, but it cannot hold such keys.
 * window.__TUX__:
 *   { project: { id, title, stage: { selector, designWidth, designHeight },
 *                runtime: { stateKey }, overlay?: { interactive?: selector } },
 *     grid?: { v: [x...], h: [y...], step },          (older builds: project.grid)
 *     ids: [ { screen, when, elements: [ { id, selector, component } ] } ],
 *     provenance: { assets: [ { match, provenance, hint, standsFor } ],
 *                   elements: [ { selector, provenance, hint, standsFor } ] },
 *     overrides?: { revision, records: [...] }, service?: { base }, embed?: bool,
 *     components?: [ { id, title, template, props } ], tokens?: { color, fontSize, radius, fontFamily },
 *     build: { mode, date, sourceSha256, tool } }
 *
 * Contract with the page:
 * - With all modes off, the overlay only shows a small launcher. It adds no observer, no
 *   timer, and no listener that calls preventDefault, except for its own hotkeys and for
 *   events that start inside its own UI. In service mode it reads the override records once.
 * - The overlay adds no element inside the stage. Override records change the page only
 *   through the live bridge (one style element and text patches).
 * - The page can rebuild the stage with innerHTML at any time. The overlay never keeps
 *   an element reference across a rebuild: it keeps CSS paths and resolves them again.
 * - All rectangles are design pixels relative to the stage. The scale is measured from
 *   the stage box, so the overlay does not depend on how the page scales the stage.
 */
(function () {
  'use strict';
  if (window.__tuxOverlay) return;

  var TUX = window.__TUX__ || {};
  var PROJECT = TUX.project || {};
  var STAGE = PROJECT.stage || {};
  var STAGE_SEL = STAGE.selector || 'body';
  var DESIGN_W = STAGE.designWidth || 1920;
  var RUNTIME = PROJECT.runtime || {};
  var PROV = TUX.provenance || {};
  var SERVICE = TUX.service && typeof TUX.service.base === 'string' ? TUX.service.base.replace(/\/+$/, '') : null;
  var EMBED = !!TUX.embed;
  var NS = 'tux:' + (PROJECT.id || 'page') + ':';
  // Injected in <body> means after the page scripts: page listeners can come first (see above).
  var LATE = !!(document.currentScript && document.body && document.body.contains(document.currentScript));
  var TICK_MS = 100;
  var SCAN_MS = 300;
  var POLL_MS = 5000;
  var SNAP = 6; // design pixels

  // Grid lines in design pixels. A raw rules/grid.json (columns + margin) gives the same lines as
  // the lint rule grid.block-on-grid.
  function gridOf(g) {
    if (!g || typeof g !== 'object') return null;
    var v = [], h = [];
    if (g.v || g.h) { v = (g.v || []).slice(); h = (g.h || []).slice(); }
    else if (g.vertical || g.horizontal) {
      var W = (g.design || [DESIGN_W])[0], vt = g.vertical || {};
      v = [0, W].concat(vt.extra || []);
      if (vt.columns) { v.push(vt.margin || 0, W - (vt.margin || 0)); for (var i = 0; i < vt.columns; i++) { var x = (vt.margin || 0) + i * ((vt.columnWidth || 0) + (vt.gutter || 0)); v.push(x, x + (vt.columnWidth || 0)); } }
      h = ((g.horizontal || {}).lines || []).slice();
    }
    var uniq = function (a) { return a.filter(function (x, i) { return isFinite(x) && a.indexOf(x) === i; }).sort(function (a, b) { return a - b; }); };
    v = uniq(v); h = uniq(h);
    if (!v.length && !h.length) return null;
    return { v: v, h: h, step: (typeof g.step === 'number' && g.step > 0) ? g.step : (typeof g.unit === 'number' && g.unit > 0 ? g.unit : 8) };
  }
  var GRID = gridOf(TUX.grid) || gridOf(PROJECT.grid);

  // Classes that usually mark a state (focus, selection). An automatic path must not
  // depend on them, else the path breaks when the focus moves.
  var STATE_WORDS = /^(f|on|off|cur|sel|active|focus|focused|hover|hovered|selected|open|opened|closed|disabled|enabled|locked|lockd|show|shown|hidden|visible|checked|current|pressed|is-.*|has-.*)$/;

  // ---------------------------------------------------------------- storage
  function load(key, def) {
    try { var v = localStorage.getItem(NS + key); return v == null ? def : JSON.parse(v); } catch (e) { return def; }
  }
  function save(key, val) {
    // Embedded modes and positions belong to the application session, not to the page storage.
    if (EMBED && key === 'ui') return;
    try { localStorage.setItem(NS + key, JSON.stringify(val)); } catch (e) { /* private window: keep in memory only */ }
  }

  var ui = Object.assign({ inspect: false, comments: false, ai: false, grid: false, edit: false, aiAccepted: false, open: false, hidden: false, launcher: null, panel: null, scope: 'auto' }, load('ui', {}));
  // Embedded, the application sets the modes: a mode kept from an earlier standalone session must
  // not show in its frame.
  if (EMBED) { ui.inspect = ui.comments = ui.ai = ui.grid = ui.edit = false; ui.hidden = false; }
  var localComments = load('comments', []);
  if (!Array.isArray(localComments)) localComments = [];
  var comments = localComments;
  var author = load('author', '');

  function live() { return window.__tuxLive || null; }
  function post(msg) { var l = live(); return l ? l.post(msg) : false; }

  // ---------------------------------------------------------------- page facts
  function stageEl() { try { return document.querySelector(STAGE_SEL); } catch (e) { return null; } }
  function stageBox() {
    var s = stageEl(); if (!s) return null;
    var r = s.getBoundingClientRect(); if (!r.width) return null;
    return { left: r.left, top: r.top, width: r.width, height: r.height, k: r.width / DESIGN_W, el: s };
  }
  // Indirect eval: the expression runs in the global scope, where the page's script-level
  // let / const bindings are visible. A failure means "unknown", never an exception.
  function gEval(expr) {
    if (expr === true || expr === 'true') return true;
    if (!expr) return undefined;
    try { return (0, eval)(String(expr)); } catch (e) { return undefined; }
  }
  var tickCache = { id: -1 };
  var tickId = 0;
  function stateKey() {
    if (tickCache.id === tickId && tickCache.key !== undefined) return tickCache.key;
    var k = RUNTIME.stateKey ? gEval(RUNTIME.stateKey) : (location.hash || 'page');
    tickCache.key = k == null ? '?' : String(k);
    tickCache.id = tickId;
    return tickCache.key;
  }
  var badSel = {};
  function matches(el, sel) {
    if (!sel || badSel[sel] || !el.matches) return false;
    try { return el.matches(sel); } catch (e) { badSel[sel] = 1; return false; }
  }
  function queryAll(sel) {
    if (!sel || badSel[sel]) return [];
    try { return Array.prototype.slice.call(document.querySelectorAll(sel)); } catch (e) { badSel[sel] = 1; return []; }
  }
  function query(sel) {
    if (!sel || badSel[sel]) return null;
    try { return document.querySelector(sel); } catch (e) { badSel[sel] = 1; return null; }
  }
  function cssEsc(s) { return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^\w-]/g, '\\$&'); }

  // ---------------------------------------------------------------- automatic path
  function stableClass(el, sibs) {
    var list = (el.classList ? Array.prototype.slice.call(el.classList) : []).filter(function (c) { return c.indexOf('tux-') !== 0 && !STATE_WORDS.test(c); });
    // Prefer a class that every sibling of the same tag has: it names the kind, not a state.
    for (var i = 0; i < list.length && sibs.length > 1; i++) {
      var c = list[i];
      if (sibs.every(function (s) { return s.classList && s.classList.contains(c); })) return c;
    }
    return list[0] || '';
  }
  // The root of an inserted node (data-tux-inserted) that holds el, or null. own: el itself counts.
  function insRoot(el, own) {
    var st = stageEl();
    for (var cur = own === false ? el && el.parentElement : el; cur && cur !== st && cur.nodeType === 1; cur = cur.parentElement) if (cur.hasAttribute('data-tux-inserted')) return cur;
    return null;
  }
  function insId(el) { return el && el.getAttribute ? el.getAttribute('data-tux-inserted') : null; }
  function autoPath(el) {
    var st = stageEl();
    if (!st || !el || el === st || !st.contains(el)) return null;
    var segs = [];
    var cur = el;
    while (cur && cur !== st) {
      // An inserted node has a stable name: its record ID (letters, digits and "-" only).
      var iid = insId(cur);
      if (iid && /^i-[0-9a-z]+$/.test(iid)) { segs.unshift('[data-tux-inserted="' + iid + '"]'); return STAGE_SEL + ' ' + segs.join(' > '); }
      if (cur.id && queryAll('#' + cssEsc(cur.id)).length === 1) { segs.unshift('#' + cssEsc(cur.id)); return segs.join(' > '); }
      var tag = cur.localName;
      var parent = cur.parentElement;
      var sibs = Array.prototype.filter.call(parent.children, function (s) { return s.localName === tag; });
      var cls = stableClass(cur, sibs);
      segs.unshift(tag + (cls ? '.' + cssEsc(cls) : '') + (sibs.length > 1 ? ':nth-of-type(' + (sibs.indexOf(cur) + 1) + ')' : ''));
      cur = parent;
    }
    return STAGE_SEL + ' > ' + segs.join(' > ');
  }
  function shortPath(path) {
    return path && path.indexOf(STAGE_SEL + ' > ') === 0 ? path.slice(STAGE_SEL.length + 3) : path;
  }
  function resolve(path) {
    var el = query(path); var st = stageEl();
    return el && st && st.contains(el) ? el : null;
  }

  // ---------------------------------------------------------------- id maps
  var MAPS = (Array.isArray(TUX.ids) ? TUX.ids : []).filter(function (m) { return m && Array.isArray(m.elements); });
  // Screen maps first, maps that always apply ("when": true) last, so a screen can override shared chrome.
  MAPS = MAPS.filter(function (m) { return !(m.when === true || m.when === 'true'); })
    .concat(MAPS.filter(function (m) { return m.when === true || m.when === 'true'; }));
  var mapsCache = { id: -1, list: [] };
  function activeMaps() {
    if (mapsCache.id === tickId) return mapsCache.list;
    mapsCache.list = MAPS.filter(function (m) { return m.when === undefined || !!gEval(m.when); });
    mapsCache.id = tickId;
    return mapsCache.list;
  }
  // A clone of a component template has the classes of the page: a node inside an insert never
  // takes a map ID, and a map list never counts it.
  function lookupId(el) {
    if (insRoot(el)) return null;
    var maps = activeMaps();
    for (var i = 0; i < maps.length; i++) {
      var els = maps[i].elements;
      for (var j = 0; j < els.length; j++) if (matches(el, els[j].selector)) return { entry: els[j], map: maps[i] };
    }
    return null;
  }
  function inStageList(sel) { var st = stageEl(); return queryAll(sel).filter(function (x) { return st && st.contains(x) && !insRoot(x); }); }
  function idInfo(el) {
    var iid = insId(el);
    if (iid) { var ir = findRecord(iid); return { id: iid, source: 'insert', component: ir ? ir.component : '', selector: autoPath(el), screen: ir ? ir.screen : null }; }
    var hit = lookupId(el);
    var path = autoPath(el);
    if (hit) {
      var info = { id: hit.entry.id, source: 'map', component: hit.entry.component || '', selector: path, mapSelector: hit.entry.selector, screen: hit.map.screen };
      if (/\[\*\]/.test(hit.entry.id)) {
        var all = inStageList(hit.entry.selector);
        info.index = all.indexOf(el) + 1; info.count = all.length;
      }
      return info;
    }
    return { id: stateKey() + ' :: ' + shortPath(path), source: 'auto', component: '', selector: path };
  }
  // The element of an ID: a map ID (index for a repeated one), else an automatic path.
  function elementOf(id, index) {
    if (!id) return null;
    if (/^i-[0-9a-z]+$/.test(id)) { var st0 = stageEl(); return st0 ? st0.querySelector('[data-tux-inserted="' + id + '"]') : null; }
    for (var i = 0; i < MAPS.length; i++) for (var j = 0; j < MAPS[i].elements.length; j++) {
      var e = MAPS[i].elements[j];
      if (e.id !== id) continue;
      var list = inStageList(e.selector);
      if (list.length) return list[Math.max(0, (index || 1) - 1)] || list[0];
    }
    var p = id.indexOf(' :: ') > 0 ? STAGE_SEL + ' > ' + id.slice(id.indexOf(' :: ') + 4) : id;
    return resolve(p);
  }

  // ---------------------------------------------------------------- provenance
  function globRe(g) {
    var s = String(g).replace(/^\.?\//, '');
    var re = '';
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (c === '*' && s[i + 1] === '*') { re += '.*'; i++; if (s[i + 1] === '/') i++; }
      else if (c === '*') re += '[^/]*';
      else if (c === '?') re += '[^/]';
      else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp('(^|/)' + re + '$', 'i');
  }
  var ASSET_RULES = [], EL_RULES = [];
  function setProvenance(doc) {
    PROV = doc || {};
    ASSET_RULES = (PROV.assets || []).map(function (r) { return Object.assign({ re: globRe(r.match || '') }, r); });
    EL_RULES = PROV.elements || [];
    scan = null;
  }
  var docDir = location.pathname.replace(/[^/]*$/, '');
  function normUrl(u) {
    if (!u) return '';
    if (/^(data|blob):/i.test(u)) {
      // Single-file build: the asset shim knows the project path behind each blob: URL.
      var shim = window.__TUX_SHIM__;
      var orig = shim && shim.original ? shim.original(u) : u;
      if (orig && orig !== u) return orig;
      return TUX.assetMap && TUX.assetMap[u] ? TUX.assetMap[u] : '';
    }
    try {
      var p = decodeURIComponent(new URL(u, location.href).pathname);
      return p.indexOf(docDir) === 0 ? p.slice(docDir.length) : p.replace(/^\//, '');
    } catch (e) { return u; }
  }
  function assetUrls(el, cs) {
    var out = [];
    var t = el.getAttribute && el.getAttribute('data-tux-src');
    if (t) out.push(t);
    var tag = el.localName;
    if (tag === 'img') out.push(el.getAttribute('src'));
    if (tag === 'image' || tag === 'use') out.push(el.getAttribute('href') || el.getAttribute('xlink:href'));
    if (tag === 'video' || tag === 'source') out.push(el.getAttribute('src'), el.getAttribute('poster'));
    var bi = (cs || getComputedStyle(el)).backgroundImage;
    if (bi && bi !== 'none') {
      var re = /url\((['"]?)(.*?)\1\)/g, m;
      while ((m = re.exec(bi))) out.push(m[2]);
    }
    return out.map(normUrl).filter(Boolean);
  }
  function provOf(el, cs) {
    for (var i = 0; i < EL_RULES.length; i++) if (matches(el, EL_RULES[i].selector)) return { value: EL_RULES[i].provenance, rule: EL_RULES[i], kind: 'element' };
    if (!ASSET_RULES.length) return null;
    var urls = assetUrls(el, cs);
    for (var u = 0; u < urls.length; u++)
      for (var j = 0; j < ASSET_RULES.length; j++)
        if (ASSET_RULES[j].re.test(urls[u])) return { value: ASSET_RULES[j].provenance, rule: ASSET_RULES[j], kind: 'asset', url: urls[u] };
    return null;
  }
  // A path inside an inline <svg> takes the provenance of its <svg>.
  function provFor(el) {
    var p = provOf(el);
    if (p) return p;
    var svg = el.closest && el.localName !== 'svg' ? el.closest('svg') : null;
    return svg ? provOf(svg) : null;
  }

  // ---------------------------------------------------------------- measures
  function r2(v) { return Math.round(v * 100) / 100; }
  function designRect(el, sb) {
    var r = el.getBoundingClientRect();
    return [r2((r.left - sb.left) / sb.k), r2((r.top - sb.top) / sb.k), r2(r.width / sb.k), r2(r.height / sb.k)];
  }
  function nearest(lines, v) {
    var best = null;
    for (var i = 0; i < (lines || []).length; i++) if (best === null || Math.abs(lines[i] - v) < Math.abs(best - v)) best = lines[i];
    return best;
  }
  function gridText(rc) {
    if (!GRID) return '';
    function one(name, lines, v) {
      var n = nearest(lines, v); if (n === null) return name + ' -';
      var d = r2(v - n);
      return name + ' ' + (d === 0 ? 'on ' + n : (d > 0 ? '+' : '') + d + ' (' + n + ')');
    }
    return [one('L', GRID.v, rc[0]), one('R', GRID.v, rc[0] + rc[2]), one('T', GRID.h, rc[1]), one('B', GRID.h, rc[1] + rc[3])].join('  ');
  }
  function bgText(cs) {
    var bi = cs.backgroundImage;
    var parts = [];
    if (bi && bi !== 'none') {
      var m = /url\((['"]?)(.*?)\1\)/.exec(bi);
      if (m) {
        var u = m[2];
        parts.push('image: ' + (/^data:/i.test(u) ? 'embedded ' + (u.slice(5, u.indexOf(';')) || 'data') : (normUrl(u) || u)));
      }
      if (/gradient\(/.test(bi)) parts.push('gradient');
    }
    if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') parts.push(cs.backgroundColor);
    return parts.join(' + ') || 'none';
  }
  function ownText(el) {
    if (!el.childElementCount) return (el.textContent || '').trim();
    for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && c.nodeValue.trim()) return c.nodeValue.trim();
    return '';
  }
  function describe(el) {
    var sb = stageBox(); if (!sb) return null;
    var cs = getComputedStyle(el);
    var info = idInfo(el);
    var rc = designRect(el, sb);
    var prov = provFor(el);
    var font = (cs.fontFamily || '').split(',')[0].replace(/["']/g, '').trim();
    return {
      info: info, rect: rc, grid: gridText(rc),
      font: font + ' ' + cs.fontSize + ' ' + cs.fontWeight + (cs.fontStyle !== 'normal' ? ' ' + cs.fontStyle : ''),
      color: cs.color, background: bgText(cs), radius: cs.borderRadius, opacity: cs.opacity,
      tag: el.localName, text: (el.childElementCount ? '' : (el.textContent || '').trim().slice(0, 60)),
      prov: prov
    };
  }

  // ---------------------------------------------------------------- tokens (SPEC_TURBOUX2 9.1)
  // TUX.tokens = { color, fontSize, radius, fontFamily: [{ name, value }] }, most used first. A
  // value is compared in its computed form (a probe element of the overlay computes it), so
  // "#fff" and "rgb(255, 255, 255)" name the same token.
  var TOKENS = TUX.tokens && typeof TUX.tokens === 'object' ? TUX.tokens : null;
  var TOKEN_PROP = { color: 'color', 'background-color': 'color', 'font-size': 'fontSize', 'border-radius': 'radius' };
  var GROUP_CSS = { color: 'color', fontSize: 'fontSize', radius: 'borderRadius' };
  var tokIdx = null, probe = null;
  function normValue(group, v) {
    if (!probe) { probe = document.createElement('i'); probe.style.display = 'none'; root.appendChild(probe); }
    var p = GROUP_CSS[group]; if (!p) return null;
    probe.style[p] = ''; probe.style[p] = String(v);
    return probe.style[p] ? getComputedStyle(probe)[p] : null;
  }
  function tokenIndex() {
    if (tokIdx || !TOKENS) return tokIdx;
    tokIdx = { color: {}, fontSize: {}, radius: {} };
    Object.keys(tokIdx).forEach(function (g) {
      (TOKENS[g] || []).forEach(function (t) { var k = normValue(g, t.value); if (k && !(k in tokIdx[g])) tokIdx[g][k] = t.name; });
    });
    return tokIdx;
  }
  function tokenOf(group, value) {
    var idx = tokenIndex(); if (!idx || !idx[group] || value === undefined || value === null || value === '') return null;
    var k = normValue(group, value);
    return k && Object.prototype.hasOwnProperty.call(idx[group], k) ? idx[group][k] : null;
  }
  function familyToken(ff) {
    var first = function (s) { return String(s || '').split(',')[0].replace(/["']/g, '').trim().toLowerCase(); };
    var f = first(ff), l = TOKENS && TOKENS.fontFamily || [];
    for (var i = 0; i < l.length; i++) if (first(l[i].value) === f) return l[i].name;
    return null;
  }
  // The token name of each style value of an element, or null.
  function elementTokens(cs) {
    if (!TOKENS) return null;
    var bg = cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent';
    return { color: tokenOf('color', cs.color), background: bg ? tokenOf('color', cs.backgroundColor) : null, fontSize: tokenOf('fontSize', cs.fontSize),
      radius: tokenOf('radius', cs.borderRadius), fontFamily: familyToken(cs.fontFamily) };
  }
  // Record fields: tokens = the token of each style value that has one; offToken = a value of a
  // token group with no token (a free value).
  function tokenFields(rec) {
    if (!TOKENS || !rec || !rec.css) return;
    var t = {}, off = false;
    Object.keys(TOKEN_PROP).forEach(function (p) {
      if (rec.css[p] === undefined) return;
      var n = tokenOf(TOKEN_PROP[p], rec.css[p]);
      if (n) t[p] = n; else off = true;
    });
    if (Object.keys(t).length) rec.tokens = t; else delete rec.tokens;
    if (off) rec.offToken = true; else delete rec.offToken;
  }

  // ---------------------------------------------------------------- DOM of the overlay
  var host = document.createElement('tux-overlay');
  host.setAttribute('style', 'position:fixed;left:0;top:0;width:0;height:0;overflow:visible;z-index:2147483000;pointer-events:none;contain:none');
  var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
  // U(n): n CSS pixels times --u, the inverse of the CSS scale of the frame that shows the page
  // (message "layout"). Outlines, labels, handles, markers and the property box stay readable in a
  // scaled-down frame. Positions stay in page pixels, so hit testing and stored values do not change.
  function U(n) { return 'calc(' + n + 'px * var(--u, 1))'; }
  var CSS_TEXT = [
    ':host{all:initial}',
    '*{box-sizing:border-box;font-family:Segoe UI,Roboto,Arial,sans-serif;font-size:12px;line-height:1.35}',
    '.layer{position:fixed;left:0;top:0;width:0;height:0;pointer-events:none}',
    '.box{position:fixed;pointer-events:none;border:' + U(2) + ' solid #2f8cff;background:rgba(47,140,255,.08)}',
    '.box.pin{border-color:#ff9d00;background:rgba(255,157,0,.08)}',
    '.box.sel{border:' + U(2) + ' solid #ff9d00;background:transparent}',
    '.box.ai-placeholder{border:' + U(3) + ' solid #ff2bd6;background:rgba(255,43,214,.10)}',
    '.box.unknown{border:' + U(2) + ' dashed #ffc400;background:transparent}',
    '.box.ai-accepted{border:' + U(1) + ' dotted #39d98a;background:transparent}',
    '.box .lb{position:absolute;left:' + U(-2) + ';top:' + U(-17) + ';white-space:nowrap;padding:0 ' + U(4) + ';font-size:' + U(10) + ';line-height:' + U(15) + ';color:#000;max-width:' + U(320) + ';overflow:hidden;text-overflow:ellipsis}',
    '.box.sel .lb{background:#ff9d00}',
    '.box.ai-placeholder .lb{background:#ff2bd6;color:#fff;font-weight:700}',
    '.box.unknown .lb{background:#ffc400}',
    '.box.ai-accepted .lb{background:#39d98a}',
    '.box.ghost{border:' + U(2) + ' dashed #b388ff;background:rgba(179,136,255,.07)}',
    '.box.ghost .lb{background:#b388ff;color:#000}',
    '.gact{position:fixed;transform:scale(var(--u, 1));transform-origin:0 0;display:flex;gap:3px;pointer-events:auto}',
    '.gact button{background:#253045;border:1px solid #b388ff;font-size:10px}',
    '.sw{display:flex;flex-wrap:wrap;gap:2px;max-height:84px;overflow:auto;margin-bottom:2px}',
    '.tk{display:inline-flex;align-items:center;gap:3px;padding:1px 4px;font-size:10px;font-weight:400;background:#1b2333}',
    '.tk i{display:inline-block;width:10px;height:10px;border:1px solid rgba(255,255,255,.3);border-radius:2px}',
    '.tk.on{background:#2f8cff;color:#fff}',
    '.off{color:#ffc400;font-size:10px}',
    '.gl{position:fixed;pointer-events:none;background:rgba(255,64,160,.55)}',
    '.gl.v,.sg.v{width:' + U(1) + '}.gl.h,.sg.h{height:' + U(1) + '}',
    '.sg{position:fixed;pointer-events:none;background:#00e5ff}',
    '.hd{position:fixed;width:' + U(10) + ';height:' + U(10) + ';margin:' + U(-5) + ' 0 0 ' + U(-5) + ';background:#fff;border:' + U(2) + ' solid #ff9d00;pointer-events:auto}',
    '.txe{position:fixed;pointer-events:auto;padding:' + U(2) + ' ' + U(4) + ';background:#0b0f16;color:#fff;border:' + U(2) + ' solid #ff9d00;font-size:' + U(14) + '}',
    '.mk{position:fixed;width:' + U(20) + ';height:' + U(20) + ';margin:' + U(-10) + ' 0 0 ' + U(-10) + ';border-radius:' + U(10) + ';background:#ff3b30;color:#fff;font-weight:700;font-size:' + U(11) + ';line-height:' + U(20) + ';text-align:center;box-shadow:0 0 0 ' + U(2) + ' #fff,0 1px 4px rgba(0,0,0,.6);pointer-events:none}',
    '.mk.done{background:#777}',
    '.tip{position:fixed;transform:scale(var(--u, 1));transform-origin:0 0;max-width:360px;padding:4px 7px;background:rgba(10,14,22,.94);color:#e8eef8;border:1px solid #2f8cff;border-radius:4px;pointer-events:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.tip b{color:#7fb8ff;font-weight:600}',
    '.launch{position:fixed;display:flex;align-items:center;gap:2px;padding:2px;background:rgba(18,22,30,.82);border:1px solid #3a4456;border-radius:6px;pointer-events:auto;user-select:none;opacity:.75}',
    '.launch:hover{opacity:1}',
    '.grip{width:10px;align-self:stretch;cursor:move;background:repeating-linear-gradient(0deg,#566 0 1px,transparent 1px 3px);border-radius:2px}',
    'button{all:unset;cursor:pointer;padding:2px 6px;border-radius:4px;color:#c9d4e5;font-size:11px;font-weight:600;letter-spacing:.3px}',
    'button:hover{background:#2a3344}',
    'button.on{background:#2f8cff;color:#fff}',
    '.launch button.on.c{background:#ff3b30}',
    '.launch button.on.a{background:#c21fa6}',
    '.launch button.on.e{background:#ff9d00;color:#000}',
    '.panel{position:fixed;transform:scale(var(--u, 1));transform-origin:0 0;width:360px;max-height:70vh;display:flex;flex-direction:column;background:rgba(14,18,26,.96);color:#dfe7f3;border:1px solid #3a4456;border-radius:6px;pointer-events:auto;box-shadow:0 6px 24px rgba(0,0,0,.5)}',
    '.ph{display:flex;align-items:center;gap:6px;padding:5px 8px;border-bottom:1px solid #2a3344;cursor:move;user-select:none}',
    '.ph .t{flex:1;font-weight:700;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.pb{overflow:auto;padding:6px 8px 8px}',
    '.sec{margin:6px 0 2px;color:#8796ad;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase}',
    '.kv{display:grid;grid-template-columns:78px 1fr;gap:1px 6px}',
    '.kv div:nth-child(odd){color:#8796ad}',
    '.kv div:nth-child(even){color:#eef3fb;word-break:break-all}',
    '.id{font-family:Consolas,monospace;color:#7fb8ff}',
    '.row{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;align-items:center}',
    '.row button,.btn{background:#253045;border:1px solid #3a4456}',
    '.muted{color:#8796ad}',
    '.err{color:#ff8a80}',
    'textarea,input,select{all:unset;box-sizing:border-box;width:100%;padding:4px 6px;background:#0b0f16;border:1px solid #3a4456;border-radius:4px;color:#fff;white-space:pre-wrap;font-size:12px}',
    'select{width:auto}',
    'textarea{min-height:48px}',
    '.eg{display:grid;grid-template-columns:78px 1fr;gap:3px 6px;align-items:center}',
    '.eg input{padding:2px 5px}',
    '.cm{padding:4px 0;border-top:1px solid #222b3a}',
    '.cm .n{display:inline-block;min-width:18px;padding:0 4px;margin-right:4px;border-radius:8px;background:#ff3b30;color:#fff;text-align:center;font-weight:700;font-size:10px}',
    '.cm.done .n{background:#777}.cm.done .tx{text-decoration:line-through;color:#8796ad}',
    '.cm .tx{white-space:pre-wrap;margin:2px 0}',
    '.cm .sm{font-size:10px;color:#8796ad}',
    '.cm button{font-size:10px;padding:0 4px}',
    '.grp{margin-top:6px;color:#ffc400;font-family:Consolas,monospace;font-size:11px}',
    '.ai{display:flex;gap:6px;padding:3px 0;border-top:1px solid #222b3a;cursor:pointer}',
    '.ai:hover{background:#1b2333}',
    '.tag{flex:none;padding:0 4px;border-radius:3px;font-size:10px;font-weight:700;color:#000;align-self:flex-start}',
    '.tag.ai-placeholder{background:#ff2bd6;color:#fff}.tag.unknown{background:#ffc400}.tag.ai-accepted{background:#39d98a}.tag.game,.tag.authored{background:#9fb0c8}',
    '.cnt{display:flex;gap:8px;flex-wrap:wrap}',
    'label{display:inline-flex;align-items:center;gap:4px;cursor:pointer;color:#c9d4e5}',
    'input[type=checkbox]{all:revert;margin:0}',
    '.toast{position:fixed;left:50%;bottom:' + U(16) + ';transform:translateX(-50%) scale(var(--u, 1));transform-origin:50% 100%;padding:6px 12px;background:#2f8cff;color:#fff;border-radius:4px;pointer-events:none}'
  ].join('\n');
  var style = document.createElement('style');
  style.textContent = CSS_TEXT;
  root.appendChild(style);
  var gridLayer = document.createElement('div'); gridLayer.className = 'layer'; root.appendChild(gridLayer);
  var layer = document.createElement('div'); layer.className = 'layer'; root.appendChild(layer);
  var markLayer = document.createElement('div'); markLayer.className = 'layer'; root.appendChild(markLayer);
  var editLayer = document.createElement('div'); editLayer.className = 'layer'; root.appendChild(editLayer);
  var ghostLayer = document.createElement('div'); ghostLayer.className = 'layer'; root.appendChild(ghostLayer);
  var tip = document.createElement('div'); tip.className = 'tip'; tip.style.display = 'none'; root.appendChild(tip);
  var launch = document.createElement('div'); launch.className = 'launch'; root.appendChild(launch);
  var panel = document.createElement('div'); panel.className = 'panel'; panel.style.display = 'none'; root.appendChild(panel);
  var textBox = document.createElement('input'); textBox.className = 'txe'; textBox.style.display = 'none'; root.appendChild(textBox);
  var fileInput = document.createElement('input'); fileInput.type = 'file'; fileInput.accept = '.json,application/json'; fileInput.style.display = 'none'; root.appendChild(fileInput);

  // "/" is escaped too: the single-file asset shim rewrites asset paths ("img/...") found in
  // any innerHTML text, and the overlay shows paths as text, not as URLs to load.
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"\/]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '/': '&#47;' }[c]; }); }
  var toastTimer = 0;
  function toast(msg) {
    var t = root.querySelector('.toast');
    if (!t) { t = document.createElement('div'); t.className = 'toast'; root.appendChild(t); }
    t.textContent = msg; t.style.display = '';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.style.display = 'none'; }, 2200);
  }

  // ---------------------------------------------------------------- placement
  // Put the launcher and the panel in free space next to the stage, so they do not hide the screen.
  function freeRegions() {
    var sb = stageBox(); var W = innerWidth, H = innerHeight;
    if (!sb) return [{ x: 0, y: 0, w: W, h: H }];
    return [
      { order: 0, x: 0, y: sb.top + sb.height, w: W, h: H - sb.top - sb.height },
      { order: 1, x: 0, y: 0, w: sb.left, h: H },
      { order: 2, x: sb.left + sb.width, y: 0, w: W - sb.left - sb.width, h: H },
      { order: 3, x: 0, y: 0, w: W, h: sb.top }
    ].filter(function (r) { return r.w > 0 && r.h > 0; }).sort(function (a, b) { return b.w * b.h - a.w * a.h; });
  }
  function clampPos(p, w, h) {
    return { x: Math.max(0, Math.min(innerWidth - w, p.x)), y: Math.max(0, Math.min(innerHeight - h, p.y)) };
  }
  function placeLauncher() {
    var w = launch.offsetWidth || 200, h = launch.offsetHeight || 24;
    var p = ui.launcher;
    if (!p) {
      // Regions in a fixed order (below, left, right, above): the launcher sits low and to the left.
      var regs = freeRegions(), order = [0, 1, 2, 3].map(function (i) { return regs.filter(function (r) { return r.order === i; })[0]; }).filter(Boolean);
      var r = order.filter(function (r) { return r.w >= w + 16 && r.h >= h + 8; })[0];
      p = r ? { x: r.x + 8, y: r.y + r.h - h - 8 } : { x: 8, y: innerHeight - h - 8 };
    }
    p = clampPos(p, w, h);
    launch.style.left = p.x + 'px'; launch.style.top = p.y + 'px';
  }
  // Inverse of the CSS scale of the frame (message "layout"); 1 until a message comes.
  var UIK = 1;
  function setLayout(scale) {
    var s = Number(scale);
    if (!(s > 0) || !isFinite(s)) return;
    UIK = Math.round(Math.min(8, Math.max(0.25, 1 / s)) * 10000) / 10000;
    host.style.setProperty('--u', String(UIK));
    lastPanelHtml = ''; lastEditHtml = ''; dirty = true;
    if (timer) tick();
  }
  // Embedded, the property box sits next to the selected element (outside it when it fits), in
  // page pixels; its visual size is its CSS size times UIK.
  var embedPos = null; // set when the user drags the box in this session
  function placeEmbedPanel() {
    var w = (panel.offsetWidth || 360) * UIK, h = (panel.offsetHeight || 300) * UIK;
    var p = embedPos, el = pinnedEl();
    if (!p) {
      var r = el ? el.getBoundingClientRect() : { left: innerWidth, right: innerWidth, top: 6 };
      var x = r.right + 12 * UIK;
      if (x + w > innerWidth - 6) x = r.left - 12 * UIK - w;
      if (x < 6) x = innerWidth - w - 6;
      p = { x: x, y: r.top };
    }
    panel.style.left = Math.max(0, Math.min(innerWidth - w, p.x)) + 'px';
    panel.style.top = Math.max(0, Math.min(innerHeight - Math.min(h, innerHeight), p.y)) + 'px';
    panel.style.maxHeight = Math.max(160, (innerHeight - 12) / UIK) + 'px';
  }
  function placePanel() {
    if (EMBED) { placeEmbedPanel(); return; }
    var w = 360, h = Math.min(panel.offsetHeight || 300, innerHeight * 0.7);
    var p = ui.panel;
    if (!p) {
      // Largest free region next to the stage; else the top right corner of the window,
      // where pages usually keep their own tools, rather than over the stage.
      var r = freeRegions().filter(function (r) { return r.w >= 280 && r.h >= 160; })[0];
      if (r) { w = Math.min(380, r.w - 12); p = { x: r.x + 6, y: r.y + 6 }; }
      else p = { x: innerWidth - w - 6, y: 6 };
      panel.style.width = w + 'px';
    }
    p = clampPos(p, w, Math.min(h, 120));
    panel.style.left = p.x + 'px'; panel.style.top = p.y + 'px';
    panel.style.maxHeight = Math.max(160, Math.min(innerHeight * 0.85, innerHeight - p.y - 6)) + 'px';
  }

  // ---------------------------------------------------------------- state of the session
  var hoverPath = null;       // auto path under the pointer (inspect, edit)
  var pin = null;             // { path, stateKey }: the pinned element, also the Edit selection
  var pointer = { x: 0, y: 0 };
  var scan = null;            // { key, ai: [...], coverage }
  var dirty = true;
  var lastScan = 0;
  var timer = 0;
  var observer = null;
  var lastPanelHtml = '';
  var aiCursor = {};
  var dragFn = null;          // active drag: receives pointermove / pointerup before anything else
  var snapGuides = [];        // [{ axis: 'v'|'h', at }] in design pixels, during a drag
  var lastEditHtml = '';

  function anyOn() { return ui.inspect || ui.comments || ui.ai || ui.grid || ui.edit || !!pin || !!concept; }
  // Modes that take the pointer from the page: a click selects an element and the page never sees it.
  // Embedded, Comment is one of them: the application has the comment form, and a click on the
  // element to comment must not act in the game (it navigated before). In a top-level page Comment
  // only shows the markers: Inspect pins the element there.
  function picks() { return ui.inspect || ui.edit || (EMBED && ui.comments); }
  var MODES = ['inspect', 'comments', 'ai', 'grid', 'edit'];

  function setMode(name, val) {
    if (MODES.indexOf(name) < 0) return;
    ui[name] = val === undefined ? !ui[name] : !!val;
    if (picks()) installGamepadGate();
    if (!picks()) { hoverPath = null; tip.style.display = 'none'; }
    if (name === 'edit' && !ui.edit) endTextEdit(false);
    if (ui[name] && name !== 'grid') ui.open = true;
    if (ui[name] && SERVICE) { if (name === 'comments') pollFeedback(); if (name === 'ai') loadProvenance(); if (name === 'edit') loadOverrides(); }
    if (name === 'edit' && ui.edit && !live()) toast('Edit mode needs the live bridge (build with tux build)');
    save('ui', ui);
    sync();
  }

  // Start or stop the work loop. With everything off nothing runs.
  function sync() {
    renderLauncher();
    var on = anyOn() && !ui.hidden;
    if (on && !timer) {
      timer = setInterval(tick, TICK_MS);
      var st = stageEl();
      if (st && window.MutationObserver) {
        observer = new MutationObserver(function () { dirty = true; });
        observer.observe(st, { childList: true, subtree: true, attributes: true, characterData: true });
      }
      window.addEventListener('scroll', markDirty, true);
      window.addEventListener('resize', onResize);
    } else if (!on && timer) {
      clearInterval(timer); timer = 0;
      if (observer) { observer.disconnect(); observer = null; }
      window.removeEventListener('scroll', markDirty, true);
      window.removeEventListener('resize', onResize);
    }
    if (!on) { layer.innerHTML = ''; markLayer.innerHTML = ''; gridLayer.innerHTML = ''; editLayer.innerHTML = ''; lastEditHtml = ''; ghostLayer.innerHTML = ''; lastGhostHtml = ''; tip.style.display = 'none'; }
    if (conceptHost) conceptHost.style.display = concept && !ui.hidden ? '' : 'none';
    panel.style.display = panelVisible() ? '' : 'none';
    launch.style.display = ui.hidden || EMBED ? 'none' : '';
    dirty = true; lastPanelHtml = '';
    tick();
  }
  // Embedded, the application shows the element facts, the comments and the provenance in its
  // own panels: the page shows only the Edit property box, while an element is selected.
  function panelVisible() { return !ui.hidden && (EMBED ? ui.edit && !!pinnedEl() : ui.open); }
  function markDirty() { dirty = true; }
  function onResize() { placeLauncher(); placePanel(); dirty = true; }

  // ---------------------------------------------------------------- service (live API)
  var svc = SERVICE ? { key: null, error: '', lastPoll: 0, polling: false, provRev: null, ovrRev: null, ovrBusy: false, lastOvrPoll: 0 } : null;
  function sessionKey(force) {
    if (svc.key && !force) return Promise.resolve(svc.key);
    return fetch(new URL('/api/session', location.href).href, { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw httpError(r.status, 'session'); return r.json(); })
      .then(function (j) { svc.key = j && j.key; return svc.key; });
  }
  function httpError(status, text) { var e = new Error(text || ('HTTP ' + status)); e.status = status; return e; }
  function api(method, path, body, retried) {
    return sessionKey().then(function (key) {
      var h = { 'X-TurboUX-Key': key || '' };
      if (body) h['Content-Type'] = 'application/json';
      return fetch(SERVICE + path, { method: method, cache: 'no-store', headers: h, body: body ? JSON.stringify(body) : undefined });
    }).then(function (r) {
      if (r.status === 401 && !retried) { svc.key = null; return api(method, path, body, true); }
      return r.text().then(function (t) {
        var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { j = null; }
        if (!r.ok) { var e = httpError(r.status, (j && j.error) || ('HTTP ' + r.status)); e.body = j; throw e; }
        return j;
      });
    });
  }
  // A route answers the file content plus its revision; accept { data: ... } too.
  function body(j) { return j && j.data && typeof j.data === 'object' && !Array.isArray(j.data) ? j.data : j; }
  function revOf(j) { if (!j) return null; if (typeof j.revision === 'number') return j.revision; return j.data && typeof j.data.revision === 'number' ? j.data.revision : null; }
  function svcOk() { if (svc.error) { svc.error = ''; lastPanelHtml = ''; } }
  function svcFail(e, what) {
    svc.error = what + ': ' + (e && e.status ? e.message : 'the server does not answer') + (pending.length ? '. ' + pending.length + ' comment(s) kept in this browser, sent again later.' : '');
    lastPanelHtml = '';
  }

  // Comments in service mode: the server list, plus the comments that the server did not take yet.
  var srvComments = [];
  var pending = SERVICE ? load('pending', []) : [];
  if (!Array.isArray(pending)) pending = [];
  function rebuildComments() {
    if (!svc) return;
    comments = srvComments.concat(pending.map(function (c) { return Object.assign({}, c, { pending: true }); }));
  }
  rebuildComments();
  function flushPending() {
    if (!pending.length) return Promise.resolve();
    var c = pending[0];
    return api('POST', '/feedback', { action: 'add', comment: c, author: c.author || author }).then(function () {
      pending.shift(); save('pending', pending);
      post({ tux: 'changed', what: 'feedback' });
      return flushPending();
    });
  }
  function pollFeedback() {
    if (!svc || svc.polling) return;
    svc.polling = true; svc.lastPoll = Date.now();
    flushPending().then(function () { return api('GET', '/feedback'); }).then(function (j) {
      var d = body(j);
      srvComments = d && Array.isArray(d.comments) ? d.comments.filter(Boolean) : Array.isArray(d) ? d : [];
      svcOk(); rebuildComments(); lastPanelHtml = '';
    }).catch(function (e) { svcFail(e, 'Comments'); rebuildComments(); }).then(function () { svc.polling = false; });
  }
  function commentAction(c, action) {
    if (!svc || c.pending) {
      if (svc) { // not on the server yet: change the local copy
        var p = pending.filter(function (x) { return x.uid === c.uid; })[0];
        if (p) { if (action === 'delete') pending.splice(pending.indexOf(p), 1); else p.status = action === 'resolve' ? 'done' : 'open'; save('pending', pending); rebuildComments(); }
      }
      return;
    }
    api('POST', '/feedback', { action: action, commentId: c.uid || c.id || String(c.n), author: author || 'anonymous' })
      .then(function () { svcOk(); post({ tux: 'changed', what: 'feedback' }); pollFeedback(); })
      .catch(function (e) { svcFail(e, 'Comment not changed'); toast(svc.error); });
  }

  function loadProvenance() {
    if (!svc) return Promise.resolve();
    return api('GET', '/provenance').then(function (j) { svc.provRev = revOf(j); setProvenance(body(j)); svcOk(); lastPanelHtml = ''; })
      .catch(function (e) { svcFail(e, 'Provenance'); });
  }
  function saveProvenance(target, value, note) {
    if (!svc) return;
    if (!author) { toast('Write your name first'); return; }
    api('POST', '/provenance', { expectedRevision: svc.provRev, target: target, provenance: value, note: note || '', reviewer: author })
      .then(function () { toast('Provenance saved'); post({ tux: 'changed', what: 'provenance' }); return loadProvenance(); })
      .catch(function (e) {
        if (e.status === 409) { toast('Provenance changed on the server. It is read again: check, then save again.'); loadProvenance(); }
        else { svcFail(e, 'Provenance not saved'); toast(svc.error); }
      });
  }

  // ---------------------------------------------------------------- overrides (Edit mode records)
  // Base list: the server list (service) or the build list. Local changes: a write queue
  // (service, kept until the server takes it) or a map id -> record|null (no service).
  var cfgOvr = TUX.overrides && Array.isArray(TUX.overrides.records) ? TUX.overrides.records : [];
  var baseOvr = cfgOvr.slice();
  if (svc) svc.ovrRev = TUX.overrides && typeof TUX.overrides.revision === 'number' ? TUX.overrides.revision : 0;
  var ovrQueue = svc ? load('ovrQueue', []) : [];
  if (!Array.isArray(ovrQueue)) ovrQueue = [];
  var localOvr = svc ? {} : load('overrides', {});
  if (!localOvr || typeof localOvr !== 'object' || Array.isArray(localOvr)) localOvr = {};
  var undoStack = [], redoStack = [];
  var preview = null; // a record shown during a drag, not stored

  function applyOp(list, op) {
    (op.remove || []).forEach(function (id) { list = list.filter(function (r) { return r.id !== id; }); });
    (op.upsert || []).forEach(function (r) {
      var i = -1; list.forEach(function (x, j) { if (x.id === r.id) i = j; });
      if (i >= 0) list[i] = r; else list.push(r);
    });
    return list;
  }
  function effective() {
    var list = baseOvr.slice();
    if (svc) ovrQueue.forEach(function (op) { list = applyOp(list, op); });
    else Object.keys(localOvr).forEach(function (id) { list = applyOp(list, localOvr[id] ? { upsert: [localOvr[id]] } : { remove: [id] }); });
    if (preview) list = applyOp(list, { upsert: [preview] });
    return list;
  }
  var lastPushed = '';
  function pushOverrides(force) {
    var l = live(); if (!l) return;
    var list = effective();
    var sig = JSON.stringify(list);
    if (!force && sig === lastPushed) return;
    lastPushed = sig;
    l.overrides.set(list, svc ? svc.ovrRev : undefined);
    dirty = true;
  }
  function findRecord(id) { return effective().filter(function (r) { return r.id === id; })[0] || null; }
  function loadOverrides() {
    if (!svc || svc.ovrBusy) return Promise.resolve();
    svc.lastOvrPoll = Date.now();
    return api('GET', '/overrides').then(function (j) {
      var d = body(j);
      if (!svc.ovrBusy && !preview) {
        baseOvr = d && Array.isArray(d.records) ? d.records : [];
        var r = revOf(j); if (r !== null) svc.ovrRev = r;
        pushOverrides();
      }
      svcOk(); lastPanelHtml = '';
      return flushOverrides();
    }).catch(function (e) { svcFail(e, 'Overrides'); });
  }
  function flushOverrides(tries) {
    if (!svc || svc.ovrBusy || !ovrQueue.length) return Promise.resolve();
    tries = tries || 0;
    svc.ovrBusy = true;
    var op = ovrQueue[0];
    // author: the journal names the user also for a remove (an upsert carries it in the record).
    return api('POST', '/overrides', Object.assign({ expectedRevision: svc.ovrRev }, author ? { author: author } : {}, op)).then(function (j) {
      var r = revOf(j);
      svc.ovrRev = r !== null ? r : svc.ovrRev + 1;
      baseOvr = applyOp(baseOvr.slice(), op);
      ovrQueue.shift(); save('ovrQueue', ovrQueue);
      svc.ovrBusy = false; svcOk();
      post({ tux: 'changed', what: 'overrides' });
      return flushOverrides();
    }, function (e) {
      svc.ovrBusy = false;
      // Stale revision: read the server list and send the same upsert again (one record per target).
      if (e.status === 409 && tries < 3) return api('GET', '/overrides').then(function (j) {
        var d = body(j); baseOvr = d && Array.isArray(d.records) ? d.records : baseOvr;
        var r = revOf(j); if (r !== null) svc.ovrRev = r;
        return flushOverrides(tries + 1);
      });
      if (e.status && e.status >= 400 && e.status < 500 && e.status !== 409) {
        // The server refused the record: drop it, show why.
        ovrQueue.shift(); save('ovrQueue', ovrQueue); pushOverrides();
        toast('Override refused: ' + e.message);
      }
      svcFail(e, 'Overrides');
    });
  }
  function writeOp(op) {
    if (svc) { ovrQueue.push(op); save('ovrQueue', ovrQueue); flushOverrides(); }
    else {
      (op.remove || []).forEach(function (id) { localOvr[id] = cfgOvr.some(function (r) { return r.id === id; }) ? null : undefined; if (localOvr[id] === undefined) delete localOvr[id]; });
      (op.upsert || []).forEach(function (r) { localOvr[r.id] = r; });
      save('overrides', localOvr);
      post({ tux: 'changed', what: 'overrides' });
    }
    pushOverrides();
  }
  // One record per target and state scope. A record with no CSS and no text is removed.
  function commitRecord(id, before, after, fromUndo) {
    if (after && after.op !== 'insert' && !Object.keys(after.css || {}).length && typeof after.text !== 'string') after = null;
    if (JSON.stringify(before) === JSON.stringify(after)) { pushOverrides(true); return; }
    writeOp(after ? { upsert: [after] } : { remove: [id] });
    if (!fromUndo) { undoStack.push({ id: id, before: before, after: after }); if (undoStack.length > 200) undoStack.shift(); redoStack = []; }
    lastPanelHtml = '';
  }
  function undo() {
    var u = undoStack.pop(); if (!u) { toast('Nothing to undo'); return; }
    redoStack.push(u); commitRecord(u.id, u.after, u.before, true); toast('Undo');
  }
  function redo() {
    var u = redoStack.pop(); if (!u) { toast('Nothing to redo'); return; }
    undoStack.push(u); commitRecord(u.id, u.before, u.after, true); toast('Redo');
  }

  // Target of a record for an element. A unique mapped ID names the element by its map selector.
  // A repeated item ([*]) or a map selector that matches several elements needs the path; the
  // index (1-based, document order) is kept for the reader.
  function targetOf(el) {
    var hit = lookupId(el), path = autoPath(el);
    if (hit) {
      var all = inStageList(hit.entry.selector);
      if (!/\[\*\]/.test(hit.entry.id) && all.length <= 1) return { id: hit.entry.id };
      return { id: hit.entry.id, index: all.indexOf(el) + 1, path: path };
    }
    return { path: path };
  }
  function scopeFor(target) {
    var cur = live() ? live().current() : {};
    var key = stateKey();
    var byState = ui.scope === 'state' || (ui.scope !== 'all' && !(target.id && !target.index));
    return byState ? { state: cur.state || ('key:' + key), stateKey: key } : { state: null, stateKey: null };
  }
  // The record of the pinned element for the current scope (or null), and its ID.
  function selRecordInfo() {
    var el = pinnedEl(); if (!el || !live()) return null;
    var iid = insId(el);
    if (iid) {
      // An inserted node: its own insert record, whatever the scope of the property box.
      var ir = findRecord(iid);
      return ir ? { el: el, target: ir.target, scope: { state: ir.state || null, stateKey: ir.stateKey || null }, id: iid, record: ir, inserted: true } : null;
    }
    var target = targetOf(el), scope = scopeFor(target);
    var id = live().recordId(target, scope.state);
    return { el: el, target: target, scope: scope, id: id, record: findRecord(id) };
  }
  function newRecord(info) {
    var cur = live().current();
    var hit = lookupId(info.el);
    return { id: info.id, target: info.target, screen: cur.screen || (hit && hit.map.screen) || null, state: info.scope.state, stateKey: info.scope.stateKey,
      css: {}, note: '', author: author || '', date: new Date().toISOString(), status: 'pending' };
  }
  // Change the record of the selection. mutate(rec) edits a copy; returns false to cancel.
  function changeSelection(mutate, opts) {
    var info = selRecordInfo();
    if (!info) { toast('Select an element first'); return null; }
    var before = info.record ? JSON.parse(JSON.stringify(info.record)) : null;
    var after = before ? JSON.parse(JSON.stringify(before)) : newRecord(info);
    after.target = info.target;
    if (mutate(after) === false) return null;
    after.date = new Date().toISOString();
    if (author) after.author = author;
    tokenFields(after);
    if (opts && opts.preview) { preview = after; pushOverrides(); return after; }
    preview = null;
    commitRecord(info.id, before, after);
    postSelected();
    return after;
  }
  function parseTranslate(v) {
    var m = /^(-?[\d.]+)px(?:\s+(-?[\d.]+)px)?/.exec(String(v || ''));
    return m ? [parseFloat(m[1]), m[2] ? parseFloat(m[2]) : 0] : [0, 0];
  }
  function baseTranslate(el, rec) {
    if (rec && rec.css && rec.css.translate) return parseTranslate(rec.css.translate);
    var t = getComputedStyle(el).translate;
    return t && t !== 'none' ? parseTranslate(t) : [0, 0];
  }
  function px(v) { return r2(v) + 'px'; }
  // width and height do not apply to an inline box: a resize of an inline element also asks for
  // inline-block (its line box can change).
  function boxable(el, rec) {
    if (!rec.css.display && getComputedStyle(el).display === 'inline') rec.css.display = 'inline-block';
  }
  // A move of an inline element uses position: relative with left / top: translate does not apply
  // to an inline box, and inline-block can change the line height, so the neighbors would move.
  // A relative offset leaves the line box and every neighbor where they are.
  function offsetMode(el, rec) {
    var c = rec && rec.css || {};
    if (c.left !== undefined || c.top !== undefined) return true;
    if (c.translate !== undefined || c.display !== undefined) return false;
    return getComputedStyle(el).display === 'inline';
  }
  function baseOffset(el, rec) {
    var c = rec && rec.css || {};
    if (c.left !== undefined || c.top !== undefined) return [parseFloat(c.left) || 0, parseFloat(c.top) || 0];
    var cs = getComputedStyle(el);
    return cs.position === 'relative' ? [parseFloat(cs.left) || 0, parseFloat(cs.top) || 0] : [0, 0];
  }
  function setMove(rec, off, x, y) {
    if (off) { rec.css.position = 'relative'; rec.css.left = px(x); rec.css.top = px(y); }
    else rec.css.translate = px(x) + ' ' + px(y);
  }

  // Snap one axis: the moving edges (design pixels) against the lines. Returns the shift and the line.
  function snapAxis(edges, lines) {
    var best = null;
    for (var i = 0; i < edges.length; i++) for (var j = 0; j < lines.length; j++) {
      var d = lines[j] - edges[i];
      if (Math.abs(d) <= SNAP && (!best || Math.abs(d) < Math.abs(best.d))) best = { d: d, at: lines[j] };
    }
    return best;
  }
  function snapLines(el, sb) {
    var v = GRID ? GRID.v.slice() : [], h = GRID ? GRID.h.slice() : [];
    var p = el.parentElement;
    if (p) Array.prototype.forEach.call(p.children, function (s) {
      if (s === el) return;
      var r = s.getBoundingClientRect(); if (!r.width && !r.height) return;
      var d = designRect(s, sb);
      v.push(d[0], d[0] + d[2]); h.push(d[1], d[1] + d[3]);
    });
    return { v: v, h: h };
  }
  // Move (handle = null) or resize (handle = 'n', 'se', ...) the selection with the pointer.
  function startEditDrag(e, handle) {
    var info = selRecordInfo(); var sb = stageBox();
    if (!info || !sb) return;
    var el = info.el, r0 = designRect(el, sb), off = offsetMode(el, info.record), t0 = off ? baseOffset(el, info.record) : baseTranslate(el, info.record);
    var cs = getComputedStyle(el);
    var w0 = info.record && info.record.css.width ? parseFloat(info.record.css.width) : parseFloat(cs.width) || r0[2];
    var h0 = info.record && info.record.css.height ? parseFloat(info.record.css.height) : parseFloat(cs.height) || r0[3];
    var lines = snapLines(el, sb);
    var x0 = e.clientX, y0 = e.clientY, moved = false;
    dragFn = function (ev) {
      var dx = (ev.clientX - x0) / sb.k, dy = (ev.clientY - y0) / sb.k;
      if (ev.type === 'pointermove') {
        if (!moved && Math.abs(dx) + Math.abs(dy) < 2 / sb.k) return;
        moved = true;
        var free = ev.altKey;
        var hx = !handle || /[ew]/.test(handle), hy = !handle || /[ns]/.test(handle);
        // Edges that move on each axis.
        var ex = !handle ? [r0[0] + dx, r0[0] + r0[2] + dx] : /w/.test(handle) ? [r0[0] + dx] : /e/.test(handle) ? [r0[0] + r0[2] + dx] : [];
        var ey = !handle ? [r0[1] + dy, r0[1] + r0[3] + dy] : /n/.test(handle) ? [r0[1] + dy] : /s/.test(handle) ? [r0[1] + r0[3] + dy] : [];
        snapGuides = [];
        if (!free) {
          var sx = hx ? snapAxis(ex, lines.v) : null, sy = hy ? snapAxis(ey, lines.h) : null;
          if (sx) { dx += sx.d; snapGuides.push({ axis: 'v', at: sx.at }); }
          if (sy) { dy += sy.d; snapGuides.push({ axis: 'h', at: sy.at }); }
        }
        if (!snapGuides.some(function (g) { return g.axis === 'v'; })) dx = Math.round(dx);
        if (!snapGuides.some(function (g) { return g.axis === 'h'; })) dy = Math.round(dy);
        changeSelection(function (rec) {
          if (handle) boxable(el, rec);
          var tx = t0[0], ty = t0[1];
          if (!handle) { tx += dx; ty += dy; }
          else {
            if (/e/.test(handle)) rec.css.width = px(Math.max(1, w0 + dx));
            if (/w/.test(handle)) { rec.css.width = px(Math.max(1, w0 - dx)); tx += dx; }
            if (/s/.test(handle)) rec.css.height = px(Math.max(1, h0 + dy));
            if (/n/.test(handle)) { rec.css.height = px(Math.max(1, h0 - dy)); ty += dy; }
          }
          if (tx || ty || rec.css.translate || rec.css.left !== undefined) setMove(rec, off, tx, ty);
        }, { preview: true });
      } else if (ev.type === 'pointerup') {
        dragFn = null; snapGuides = [];
        if (moved && preview) { var p = preview; changeSelection(function (rec) { rec.css = p.css; }); }
        else { preview = null; pushOverrides(); }
      }
    };
  }
  function nudge(dx, dy) {
    var info = selRecordInfo(); if (!info) return;
    var off = offsetMode(info.el, info.record), t0 = off ? baseOffset(info.el, info.record) : baseTranslate(info.el, info.record);
    changeSelection(function (rec) { setMove(rec, off, t0[0] + dx, t0[1] + dy); });
  }
  // Text editor: an input of the overlay over the element (never inside the stage).
  var textEdit = null;
  // The text props of an inserted node: [{ name, node }], the props with a node in the clone.
  function textProps(info) {
    var l = live(); if (!l || !l.inserts || !info.inserted) return [];
    var comp = l.inserts.component(info.record.component); if (!comp) return [];
    return (comp.props || []).filter(function (p) { return p.kind === 'text'; })
      .map(function (p) { return { name: p.name, node: l.inserts.propNode(info.el, comp.id, p.name) }; }).filter(function (p) { return !!p.node; });
  }
  function startTextEdit(hit) {
    var info = selRecordInfo(); if (!info) return;
    var el = info.el, prop = null;
    if (info.inserted) {
      var tp = textProps(info);
      if (!tp.length) { toast('This component has no text prop'); return; }
      prop = tp.filter(function (p) { return hit && p.node.contains(hit); })[0] || tp[0];
      el = prop.node;
    } else if (el.childElementCount && !ownText(el)) { toast('This element has no text of its own: select the text element'); return; }
    var r = el.getBoundingClientRect();
    textEdit = { path: pin.path, prop: prop ? prop.name : null };
    textBox.value = prop ? (info.record.text && typeof info.record.text[prop.name] === 'string' ? info.record.text[prop.name] : ownText(el))
      : info.record && typeof info.record.text === 'string' ? info.record.text : ownText(el);
    textBox.style.left = r.left + 'px'; textBox.style.top = r.top + 'px';
    textBox.style.width = Math.max(120 * UIK, r.width) + 'px'; textBox.style.display = '';
    textBox.focus(); textBox.select();
  }
  function endTextEdit(commit) {
    if (!textEdit) return;
    var v = textBox.value, prop = textEdit.prop;
    textEdit = null; textBox.style.display = 'none'; textBox.blur();
    if (commit) changeSelection(function (rec) { setRecordText(rec, v, prop); });
  }
  // A "set" record has one text; an insert record has { <prop>: text }. "" removes the patch.
  function setRecordText(rec, v, prop) {
    if (rec.op === 'insert') {
      if (!prop) { var info = selRecordInfo(), tp = info ? textProps(info) : []; if (!tp.length) return false; prop = tp[0].name; }
      rec.text = Object.assign({}, rec.text || {});
      if (v === null || v === '') delete rec.text[prop]; else rec.text[prop] = String(v);
      return;
    }
    if (v === null) delete rec.text; else rec.text = v;
  }
  function removeSelectionRecord() {
    var info = selRecordInfo(); if (!info || !info.record) { toast('No override on this element in this scope'); return; }
    commitRecord(info.id, JSON.parse(JSON.stringify(info.record)), null);
    postSelected();
  }
  // Property box field -> CSS property. Values the page checks before a write; the server checks again.
  // fsT, radT: the token lists of font size and radius (same property as fs, rad).
  var FIELDS = { color: 'color', bg: 'background-color', fs: 'font-size', op: 'opacity', rad: 'border-radius', fsT: 'font-size', radT: 'border-radius' };
  function onEditField(name, val, checked) {
    var l = live(); if (!l) return;
    if (name === 'scope') { ui.scope = val; save('ui', ui); lastPanelHtml = ''; postSelected(); return; }
    if ((name === 'fsT' || name === 'radT') && !val) return;
    changeSelection(function (rec) {
      if (name === 'hid') { if (checked) rec.css.visibility = 'hidden'; else delete rec.css.visibility; return; }
      if (name === 'note') { rec.note = String(val).slice(0, 2000); return; }
      if (name === 'txt') { if (val === '') delete rec.text; else rec.text = val; return; }
      if (name.indexOf('tp:') === 0) return setRecordText(rec, val, name.slice(3));
      var prop = FIELDS[name]; if (!prop) return false;
      var v = String(val).trim();
      if ((name === 'fs' || name === 'rad') && /^-?[\d.]+$/.test(v)) v += 'px';
      if (!v) { delete rec.css[prop]; return; }
      if (!l.overrides.validValue(prop, v)) { toast('Not a valid value for ' + prop + ': ' + v); lastPanelHtml = ''; return false; }
      rec.css[prop] = v;
    });
  }

  // ---------------------------------------------------------------- scan (AI content + coverage)
  function isInteractive(el, cs, pcs) {
    var sel = PROJECT.overlay && PROJECT.overlay.interactive;
    if (sel) return matches(el, sel);
    for (var i = 0; i < el.attributes.length; i++) {
      var n = el.attributes[i].name;
      if (n.indexOf('data-') === 0 && n.indexOf('data-tux') !== 0) return true;
    }
    return cs.cursor === 'pointer' && (!pcs || pcs.cursor !== 'pointer');
  }
  function visibleIn(r, sb) {
    return r.width >= 1 && r.height >= 1 && r.right > sb.left && r.bottom > sb.top && r.left < sb.left + sb.width && r.top < sb.top + sb.height;
  }
  function doScan() {
    var sb = stageBox(); var key = stateKey();
    var res = { key: key, ai: [], counts: {}, cov: { total: 0, mapped: 0 } };
    if (!sb) return res;
    var all = sb.el.querySelectorAll('*');
    var wantAi = ui.ai, wantCov = true;
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var r = el.getBoundingClientRect();
      if (!visibleIn(r, sb)) continue;
      var cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      if (wantAi) {
        var p = provOf(el, cs);
        if (p) {
          res.counts[p.value] = (res.counts[p.value] || 0) + 1;
          if (p.value === 'ai-placeholder' || p.value === 'unknown' || p.value === 'ai-accepted') res.ai.push({ el: el, prov: p });
        }
      }
      if (wantCov && isInteractive(el, cs, el.parentElement ? getComputedStyle(el.parentElement) : null)) {
        res.cov.total++;
        if (lookupId(el)) res.cov.mapped++;
      }
    }
    return res;
  }

  // ---------------------------------------------------------------- draw
  function boxHtml(r, cls, label) {
    return '<div class="box ' + cls + '" style="left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px">' +
      (label ? '<div class="lb">' + esc(label) + '</div>' : '') + '</div>';
  }
  var AI_LABEL = { 'ai-placeholder': 'AI placeholder', unknown: 'provenance unknown', 'ai-accepted': 'AI accepted' };
  function gridHtml(sb) {
    var h = '';
    GRID.v.forEach(function (x) { h += '<div class="gl v" style="left:' + r2(sb.left + x * sb.k) + 'px;top:' + r2(sb.top) + 'px;height:' + r2(sb.height) + 'px"></div>'; });
    GRID.h.forEach(function (y) { h += '<div class="gl h" style="left:' + r2(sb.left) + 'px;top:' + r2(sb.top + y * sb.k) + 'px;width:' + r2(sb.width) + 'px"></div>'; });
    return h;
  }
  var HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  function editHtml(sb, el) {
    var r = el.getBoundingClientRect();
    var info = selRecordInfo();
    var h = boxHtml(r, 'sel', (info && info.record ? 'override ' : '') + idInfo(el).id);
    HANDLES.forEach(function (k) {
      var x = /w/.test(k) ? r.left : /e/.test(k) ? r.right : r.left + r.width / 2;
      var y = /n/.test(k) ? r.top : /s/.test(k) ? r.bottom : r.top + r.height / 2;
      h += '<div class="hd" data-h="' + k + '" style="left:' + r2(x) + 'px;top:' + r2(y) + 'px;cursor:' + k + '-resize"></div>';
    });
    snapGuides.forEach(function (g) {
      h += g.axis === 'v' ? '<div class="sg v" style="left:' + r2(sb.left + g.at * sb.k) + 'px;top:' + r2(sb.top) + 'px;height:' + r2(sb.height) + 'px"></div>'
        : '<div class="sg h" style="left:' + r2(sb.left) + 'px;top:' + r2(sb.top + g.at * sb.k) + 'px;width:' + r2(sb.width) + 'px"></div>';
    });
    return h;
  }

  // A proposed record (status "proposed", made by a tool) is not applied: it shows as a dashed
  // ghost where the change would put the element, with Accept (-> pending) and Drop (remove).
  var lastGhostHtml = '';
  function ghostHtml(sb) {
    var l = live(); if (!l) return '';
    var h = '';
    effective().forEach(function (r) {
      if (!r || r.status !== 'proposed' || !r.target) return;
      var els = l.overrides.elements(r.op === 'insert' ? { target: r.target, state: r.state, stateKey: r.stateKey } : r);
      var el = els[0]; if (!el) return;
      var b = el.getBoundingClientRect(), x = b.left, y = b.top, w = b.width, hh = b.height, label;
      if (r.op === 'insert') label = 'proposed: insert ' + r.component + ' here';
      else {
        var c = r.css || {};
        var t = c.translate ? parseTranslate(c.translate) : [parseFloat(c.left) || 0, parseFloat(c.top) || 0];
        x += t[0] * sb.k; y += t[1] * sb.k;
        if (/px$/.test(c.width || '')) w = parseFloat(c.width) * sb.k;
        if (/px$/.test(c.height || '')) hh = parseFloat(c.height) * sb.k;
        label = 'proposed: ' + Object.keys(c).join(', ') + (typeof r.text === 'string' ? (Object.keys(c).length ? ', ' : '') + 'text "' + r.text.slice(0, 30) + '"' : '');
      }
      h += boxHtml({ left: r2(x), top: r2(y), width: r2(w), height: r2(hh) }, 'ghost', label + (r.source && r.source.concept ? ' (concept ' + r.source.concept + ')' : ''));
      h += '<div class="gact" style="left:' + r2(x) + 'px;top:' + r2(y + hh + 2) + 'px"><button data-g="accept" data-id="' + esc(r.id) + '">Accept</button><button data-g="drop" data-id="' + esc(r.id) + '">Drop</button></div>';
    });
    return h;
  }
  function onGhostClick(b) {
    var id = b.getAttribute('data-id'), r = findRecord(id); if (!r) return;
    var before = JSON.parse(JSON.stringify(r));
    if (b.getAttribute('data-g') === 'accept') {
      var after = JSON.parse(JSON.stringify(r)); after.status = 'pending'; after.date = new Date().toISOString();
      commitRecord(id, before, after); toast('Proposal accepted');
    } else { commitRecord(id, before, null); toast('Proposal dropped'); }
    lastGhostHtml = null; dirty = true;
  }

  function tick() {
    tickId++;
    if (!anyOn() || ui.hidden) { renderPanel(); return; }
    var sb = stageBox();
    var key = stateKey();
    var now = Date.now();
    // Embedded, the application sends { tux: "reload", what } on a change (its pulse): no poll.
    // A top-level page reads again every 5 s while the mode is on.
    if (svc && !EMBED && ui.comments && now - svc.lastPoll > POLL_MS) pollFeedback();
    if (svc && !EMBED && ui.edit && !dragFn && now - svc.lastOvrPoll > POLL_MS) loadOverrides();
    if ((dirty && now - lastScan > SCAN_MS) || !scan || scan.key !== key || (scan.wantAi !== ui.ai)) {
      scan = doScan(); scan.wantAi = ui.ai; lastScan = now; dirty = false;
    }
    var gh = sb && ui.grid && GRID ? gridHtml(sb) : '';
    if (gridLayer.innerHTML !== gh) gridLayer.innerHTML = gh;
    var h = '';
    if (sb && ui.ai) {
      for (var i = 0; i < scan.ai.length; i++) {
        var a = scan.ai[i];
        if (a.prov.value === 'ai-accepted' && !ui.aiAccepted) continue;
        if (!a.el.isConnected) continue;
        var r = a.el.getBoundingClientRect();
        if (!visibleIn(r, sb)) continue;
        h += boxHtml(r, a.prov.value, r.width > 36 ? AI_LABEL[a.prov.value] + (a.prov.rule.standsFor ? ': ' + a.prov.rule.standsFor : '') : '');
      }
    }
    if (sb && picks() && hoverPath && !dragFn) {
      var he = resolve(hoverPath);
      if (he) {
        var hr = he.getBoundingClientRect();
        h += boxHtml(hr, '', '');
        var d = idInfo(he); var rc = designRect(he, sb);
        tip.innerHTML = '<b>' + esc(d.id) + '</b>' + (d.index ? ' (' + d.index + '/' + d.count + ')' : '') + ' &nbsp;' + rc[0] + ', ' + rc[1] + ', ' + rc[2] + ' x ' + rc[3];
        tip.style.display = '';
        var tx = Math.min(pointer.x + 14 * UIK, innerWidth - 370 * UIK), ty = pointer.y + 18 * UIK > innerHeight - 30 * UIK ? pointer.y - 28 * UIK : pointer.y + 18 * UIK;
        tip.style.left = Math.max(0, tx) + 'px'; tip.style.top = ty + 'px';
      } else tip.style.display = 'none';
    } else tip.style.display = 'none';
    var pe = pinnedEl();
    if (sb && pe && !ui.edit) h += boxHtml(pe.getBoundingClientRect(), 'pin', 'pinned');
    layer.innerHTML = h;
    var eh = sb && pe && ui.edit ? editHtml(sb, pe) : '';
    if (eh !== lastEditHtml) { editLayer.innerHTML = eh; lastEditHtml = eh; }
    var gh = sb && ui.edit ? ghostHtml(sb) : '';
    if (gh !== lastGhostHtml) { ghostLayer.innerHTML = gh; lastGhostHtml = gh; }
    if (concept) placeConcept(sb);
    // markers
    var m = '';
    if (sb && ui.comments) {
      comments.forEach(function (c) {
        if (c.stateKey !== key) return;
        var el = commentEl(c);
        if (!el) return;
        var r = el.getBoundingClientRect();
        if (!visibleIn(r, sb)) return;
        m += '<div class="mk ' + (c.status === 'done' ? 'done' : '') + '" style="left:' + Math.max(r.left, 10) + 'px;top:' + Math.max(r.top, 10) + 'px">' + esc(c.n) + '</div>';
      });
    }
    markLayer.innerHTML = m;
    renderPanel();
  }
  function pinnedEl() { return pin && pin.stateKey === stateKey() ? resolve(pin.path) : null; }
  function commentEl(c) {
    var el = c.selector ? resolve(c.selector) : null;
    if (el) return el;
    // The auto path broke (the page changed). A unique mapped ID still finds the element.
    if (c.idSource === 'map' && !/\[\*\]/.test(c.elementId)) {
      var maps = activeMaps();
      for (var i = 0; i < maps.length; i++) for (var j = 0; j < maps[i].elements.length; j++) {
        var e = maps[i].elements[j];
        if (e.id === c.elementId) { var st = stageEl(); var x = query(e.selector); if (x && st && st.contains(x)) return x; }
      }
    }
    return null;
  }

  // ---------------------------------------------------------------- launcher + panel
  function renderLauncher() {
    launch.innerHTML = '<div class="grip" title="Drag"></div>' +
      '<button data-k="inspect" class="' + (ui.inspect ? 'on' : '') + '" title="Inspect (Alt+Shift+I)">Inspect</button>' +
      '<button data-k="comments" class="c ' + (ui.comments ? 'on' : '') + '" title="Comments (Alt+Shift+C)">Comments</button>' +
      '<button data-k="ai" class="a ' + (ui.ai ? 'on' : '') + '" title="AI content (Alt+Shift+A)">AI</button>' +
      (GRID ? '<button data-k="grid" class="' + (ui.grid ? 'on' : '') + '" title="Grid (Alt+Shift+G)">Grid</button>' : '') +
      '<button data-k="edit" class="e ' + (ui.edit ? 'on' : '') + '" title="Edit (Alt+Shift+E)">Edit</button>' +
      '<button data-k="open" class="' + (ui.open ? 'on' : '') + '" title="Panel (Alt+Shift+P)">&#9776;</button>';
    placeLauncher();
  }
  function kv(rows) {
    return '<div class="kv">' + rows.map(function (r) { return '<div>' + esc(r[0]) + '</div><div' + (r[2] ? ' class="' + r[2] + '"' : '') + '>' + (r[3] ? r[1] : esc(r[1])) + '</div>'; }).join('') + '</div>';
  }
  var PROV_VALUES = ['game', 'authored', 'ai-placeholder', 'ai-accepted', 'unknown'];
  function provTarget(el, prov) {
    if (prov && prov.rule) return prov.rule.match ? { match: prov.rule.match } : { selector: prov.rule.selector };
    var hit = lookupId(el);
    return { selector: hit && !/\[\*\]/.test(hit.entry.id) ? hit.entry.selector : autoPath(el) };
  }
  function editSectionHtml(el) {
    var info = selRecordInfo(); if (!info) return '';
    var rec = info.record || { css: {} };
    var cs = getComputedStyle(el);
    var f = function (name, label, val, ph) { return '<div>' + label + '</div><input data-e="' + name + '" value="' + esc(val || '') + '" placeholder="' + esc(ph || '') + '">'; };
    var h = '<div class="sec">' + (info.inserted ? 'Inserted component ' + esc(rec.component) : 'Edit (override request)') + '</div>';
    h += '<div class="muted">' + (info.inserted ? 'Parent' : 'Target') + ': <span class="id">' + esc(info.target.id ? info.target.id + (info.target.index ? ' #' + info.target.index : '') : shortPath(info.target.path)) + '</span>' +
      (info.record ? ' - record ' + esc(info.id) + (rec.status && rec.status !== 'pending' ? ' (' + esc(rec.status) + ')' : '') : ' - no record yet') + '</div>';
    if (rec.offToken) h += '<div class="off">A value is not a token of the project (off-token).</div>';
    var tokFor = function (group, field, cur) {
      // Token choices first: color swatches, or a list of sizes / radii.
      var list = TOKENS && TOKENS[group] || []; if (!list.length) return '';
      var curName = tokenOf(group, cur);
      if (group === 'color') return '<div class="sw">' + list.map(function (t) {
        return '<button class="tk' + (t.name === curName ? ' on' : '') + '" data-tk="' + field + '" data-v="' + esc(t.value) + '" title="' + esc(t.name + ' ' + t.value) + '"><i style="background:' + esc(t.value) + '"></i>' + esc(t.name) + '</button>';
      }).join('') + '</div>';
      return '<select data-e="' + field + 'T"><option value="">' + (curName ? esc(curName) : 'token...') + '</option>' + list.map(function (t) {
        return '<option value="' + esc(t.value) + '"' + (t.name === curName ? ' selected' : '') + '>' + esc(t.name + ' - ' + t.value) + '</option>';
      }).join('') + '</select>';
    };
    var ft = function (name, label, group, val, ph) {
      var t = tokFor(group, name, val || ph);
      return t ? '<div>' + label + '</div><div>' + t + '<input data-e="' + name + '" value="' + esc(val || '') + '" placeholder="' + esc(ph || '') + ' (free value)"></div>' : f(name, label, val, ph);
    };
    var textRows = '';
    if (info.inserted) textRows = textProps(info).map(function (p) { return f('tp:' + p.name, p.name, rec.text && typeof rec.text[p.name] === 'string' ? rec.text[p.name] : '', ownText(p.node).slice(0, 60)); }).join('');
    else textRows = f('txt', 'text', typeof rec.text === 'string' ? rec.text : '', ownText(el).slice(0, 60) || 'double-click the element');
    var moveText = rec.css.translate || (rec.css.left !== undefined ? 'left ' + rec.css.left + ', top ' + (rec.css.top || '0px') : '');
    h += '<div class="eg">' +
      (info.inserted ? '' : '<div>scope</div><select data-e="scope"><option value="auto"' + (ui.scope === 'auto' ? ' selected' : '') + '>auto (' + (info.scope.state ? 'this state' : 'all states') + ')</option>' +
      '<option value="state"' + (ui.scope === 'state' ? ' selected' : '') + '>this state only</option><option value="all"' + (ui.scope === 'all' ? ' selected' : '') + '>all states</option></select>') +
      '<div>move</div><div class="muted">' + esc(moveText || 'drag, arrows (Shift = ' + (GRID ? GRID.step : 8) + ' px)') + '</div>' +
      '<div>size</div><div class="muted">' + esc((rec.css.width || '-') + ' x ' + (rec.css.height || '-')) + ' (handles)</div>' +
      textRows +
      ft('color', 'color', 'color', rec.css.color, cs.color) +
      ft('bg', 'background', 'color', rec.css['background-color'], cs.backgroundColor) +
      ft('fs', 'font size', 'fontSize', rec.css['font-size'], cs.fontSize) +
      f('op', 'opacity', rec.css.opacity, cs.opacity) +
      ft('rad', 'radius', 'radius', rec.css['border-radius'], cs.borderRadius) +
      '<div>hidden</div><label><input type="checkbox" data-e="hid"' + (rec.css.visibility === 'hidden' ? ' checked' : '') + '> hide (keeps its place)</label>' +
      '</div>';
    h += '<textarea data-e="note" placeholder="Note for the source change">' + esc(rec.note || '') + '</textarea>';
    h += '<div class="row"><button class="btn" data-a="ovr-remove">Remove override</button><button class="btn" data-a="undo">Undo</button><button class="btn" data-a="redo">Redo</button>' +
      '<span class="muted">' + effective().length + ' record(s)' + (svc ? (ovrQueue.length ? ', ' + ovrQueue.length + ' not sent' : ', on the server') : ', in this browser') + '</span></div>';
    return h;
  }
  function renderPanel() {
    var vis = panelVisible();
    if (panel.style.display !== (vis ? '' : 'none')) { panel.style.display = vis ? '' : 'none'; lastPanelHtml = ''; }
    if (!vis) return;
    if (EMBED) { renderEmbedPanel(); return; }
    var key = stateKey();
    var h = '';
    if (svc && svc.error) h += '<div class="err">' + esc(svc.error) + '</div>';
    // coverage + counters
    if (scan && anyOn()) {
      h += '<div class="muted">State <span class="id">' + esc(key) + '</span></div>';
      h += '<div>Coverage: <b>' + scan.cov.mapped + '</b> / ' + scan.cov.total + ' interactive elements have a mapped ID (' + (scan.cov.total - scan.cov.mapped) + ' automatic)</div>';
    } else h += '<div class="muted">Turn on a mode. Hotkeys: Alt+Shift+I / C / A / G / E / P, Alt+Shift+H hides all.</div>';
    if (LATE) h += '<div class="muted">Overlay loaded after the page scripts: a page key handler can see keys before Inspect does.</div>';
    if (ui.edit && !pinnedEl()) h += '<div class="sec">Edit</div><div class="muted">Click selects (the nearest element with an ID; Alt+click = the exact node). Drag moves (Alt = no snap), handles resize, double-click edits the text, arrows nudge, Ctrl+Z / Ctrl+Y.</div>';

    // inspect details
    var target = pinnedEl() || (picks() && hoverPath ? resolve(hoverPath) : null);
    if (target) {
      var d = describe(target);
      if (d) {
        var pv = d.prov ? '<span class="tag ' + esc(d.prov.value) + '">' + esc(d.prov.value) + '</span> ' + esc(d.prov.rule.standsFor || '') +
          (d.prov.rule.hint ? '<div class="muted">' + esc(d.prov.rule.hint) + '</div>' : '') + (d.prov.url ? '<div class="muted">' + esc(d.prov.url) + '</div>' : '') : '<span class="muted">not listed</span>';
        h += '<div class="sec">' + (pinnedEl() ? (ui.edit ? 'Selected element' : 'Pinned element') : 'Element under pointer') + '</div>' + kv([
          ['ID', d.info.id + (d.info.index ? '  (' + d.info.index + ' of ' + d.info.count + ')' : ''), 'id'],
          ['source', d.info.source === 'map' ? 'map (' + d.info.screen + ')' : 'automatic path'],
          ['component', d.info.component || '-'],
          ['tag', d.tag + (d.text ? '  "' + d.text + '"' : '')],
          ['rect', d.rect[0] + ', ' + d.rect[1] + ', ' + d.rect[2] + ' x ' + d.rect[3]],
          GRID ? ['grid', d.grid] : null,
          ['font', d.font], ['color', d.color], ['background', d.background], ['radius', d.radius], ['opacity', d.opacity],
          ['provenance', pv, '', true]
        ].filter(Boolean));
        h += '<div class="row"><button class="btn" data-a="copy-id">Copy ID</button><button class="btn" data-a="copy-sel">Copy selector</button>' +
          (pinnedEl() ? '<button class="btn" data-a="unpin">' + (ui.edit ? 'Deselect' : 'Unpin') + '</button>' : '<span class="muted">click = pin, arrows = parent / child, Esc = leave</span>') + '</div>';
        if (ui.edit && pinnedEl()) h += editSectionHtml(target);
        if (ui.ai && svc && pinnedEl()) {
          var pt = provTarget(target, d.prov);
          h += '<div class="sec">Set provenance</div><div class="muted">' + esc(pt.match ? 'asset ' + pt.match : 'selector ' + pt.selector) + '</div>' +
            '<div class="row"><select data-f="prov">' + PROV_VALUES.map(function (v) { return '<option' + (d.prov && d.prov.value === v ? ' selected' : '') + '>' + v + '</option>'; }).join('') + '</select>' +
            '<button class="btn" data-a="prov-save">Save</button></div><input data-f="provnote" placeholder="Note (why)">' +
            (!author ? '<input data-f="author" placeholder="Your name (asked once)">' : '');
        }
        if (ui.comments && pinnedEl()) {
          h += '<div class="sec">New comment</div>';
          if (!author) h += '<input data-f="author" placeholder="Your name (asked once)">';
          h += '<textarea data-f="text" placeholder="Comment on this element"></textarea><div class="row"><button class="btn" data-a="add">Add comment</button></div>';
        }
      }
    } else if (ui.inspect) h += '<div class="sec">Inspect</div><div class="muted">Point at the screen. Click pins. Esc leaves.</div>';

    // AI content
    if (ui.ai && scan) {
      var c = scan.counts;
      h += '<div class="sec">AI content</div><div class="cnt">' + ['ai-placeholder', 'unknown', 'ai-accepted', 'authored', 'game'].map(function (v) {
        return '<span><span class="tag ' + v + '">' + v + '</span> ' + (c[v] || 0) + '</span>';
      }).join('') + '</div><label><input type="checkbox" data-a="aiacc" ' + (ui.aiAccepted ? 'checked' : '') + '> show ai-accepted</label>';
      if (svc) h += '<div class="muted">Click an entry to pin its next element, then set its provenance.</div>';
      var groups = []; var byRule = new Map();
      scan.ai.forEach(function (a) {
        if (a.prov.value === 'ai-accepted' && !ui.aiAccepted) return;
        var g = byRule.get(a.prov.rule);
        if (!g) { g = { rule: a.prov.rule, value: a.prov.value, n: 0 }; byRule.set(a.prov.rule, g); groups.push(g); }
        g.n++;
      });
      groups.sort(function (a, b) { return (a.value === 'ai-placeholder' ? 0 : 1) - (b.value === 'ai-placeholder' ? 0 : 1); });
      h += groups.map(function (g, i) {
        return '<div class="ai" data-ai="' + i + '"><span class="tag ' + esc(g.value) + '">' + esc(g.value === 'ai-placeholder' ? 'AI' : g.value) + '</span><span>' + esc(g.rule.standsFor || g.rule.selector || g.rule.match) +
          ' <span class="muted">x' + g.n + ' - ' + esc(g.rule.selector || g.rule.match) + '</span></span></div>';
      }).join('') || '<div class="muted">Nothing listed on this screen.</div>';
      scan.groups = groups;
    }

    // comments
    if (ui.comments) {
      h += '<div class="sec">Comments (' + comments.length + ')' + (svc ? ' - shared on the server' : '') + '</div><div class="row"><button class="btn" data-a="export">Export</button><button class="btn" data-a="import">Import</button>' +
        (author ? '<span class="muted">as ' + esc(author) + ' <button data-a="rename">change</button></span>' : '') + '</div>';
      var byState = {};
      comments.forEach(function (cm) { (byState[cm.stateKey] = byState[cm.stateKey] || []).push(cm); });
      Object.keys(byState).sort(function (a, b) { return (a === key ? -1 : 0) - (b === key ? -1 : 0) || (a < b ? -1 : 1); }).forEach(function (sk) {
        h += '<div class="grp">' + esc(sk) + (sk === key ? ' (on screen)' : '') + '</div>';
        byState[sk].forEach(function (cm) {
          var ref = esc(cm.uid || cm.n);
          h += '<div class="cm ' + (cm.status === 'done' ? 'done' : '') + '" data-n="' + ref + '"><span class="n">' + esc(cm.n) + '</span><span class="id">' + esc(cm.elementId) + '</span>' +
            '<div class="tx">' + esc(cm.text) + '</div><div class="sm">' + esc(cm.author || '') + ' ' + esc((cm.createdAt || '').slice(0, 16).replace('T', ' ')) + (cm.pending ? ' (not sent yet)' : '') + ' ' +
            '<button data-a="status" data-n="' + ref + '">' + (cm.status === 'done' ? 'reopen' : 'done') + '</button><button data-a="show" data-n="' + ref + '">show</button><button data-a="del" data-n="' + ref + '">delete</button></div></div>';
        });
      });
    }

    var head = '<div class="ph"><span class="t">' + esc(PROJECT.title || PROJECT.id || 'tux') + '</span><button data-a="close" title="Close panel">x</button></div>';
    setPanelHtml(head + '<div class="pb">' + h + '</div>');
  }
  // The Edit property box of embed mode: the record fields of the selected element, nothing else.
  function renderEmbedPanel() {
    var el = pinnedEl(); if (!el) return;
    var d = idInfo(el);
    var h = (svc && svc.error ? '<div class="err">' + esc(svc.error) + '</div>' : '') + editSectionHtml(el);
    var head = '<div class="ph"><span class="t">Edit <span class="id">' + esc(d.id) + '</span></span><button data-a="unpin" title="Deselect (Esc)">x</button></div>';
    setPanelHtml(head + '<div class="pb">' + h + '</div>');
  }
  function setPanelHtml(full) {
    if (full === lastPanelHtml) { if (EMBED && !embedPos) placePanel(); return; }
    // Keep what the user is typing when the panel redraws.
    var ta = panel.querySelector('textarea[data-f="text"]'), au = panel.querySelector('input[data-f="author"]'), pn = panel.querySelector('input[data-f="provnote"]');
    var act = root.activeElement;
    var keep = { text: ta ? ta.value : '', author: au ? au.value : '', provnote: pn ? pn.value : '',
      focus: act ? act.getAttribute('data-f') : null, efocus: act ? act.getAttribute('data-e') : null, evalue: act ? act.value : null };
    var sc = panel.querySelector('.pb'); var top = sc ? sc.scrollTop : 0;
    panel.innerHTML = full;
    lastPanelHtml = full;
    ta = panel.querySelector('textarea[data-f="text"]'); au = panel.querySelector('input[data-f="author"]'); pn = panel.querySelector('input[data-f="provnote"]');
    if (ta) ta.value = keep.text;
    if (au) au.value = keep.author;
    if (pn) pn.value = keep.provnote;
    if (keep.focus) { var f = panel.querySelector('[data-f="' + keep.focus + '"]'); if (f) f.focus(); }
    if (keep.efocus) { var ef = panel.querySelector('[data-e="' + keep.efocus + '"]'); if (ef) { if (keep.evalue !== null && ef.type !== 'checkbox' && ef.localName !== 'select') ef.value = keep.evalue; ef.focus(); } }
    sc = panel.querySelector('.pb'); if (sc) sc.scrollTop = top;
    placePanel();
  }

  // ---------------------------------------------------------------- actions
  function copyText(s) {
    function fallback() {
      var t = document.createElement('textarea'); t.value = s; root.appendChild(t); t.select();
      try { document.execCommand('copy'); toast('Copied'); } catch (e) { toast('Copy failed: ' + s); }
      t.remove();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(s).then(function () { toast('Copied'); }, fallback);
    else fallback();
  }
  function pinPath(path) {
    var next = path ? { path: path, stateKey: stateKey() } : null;
    if (!next || !pin || next.path !== pin.path) embedPos = null;
    pin = next;
    lastPanelHtml = ''; sync();
  }
  // The facts of an element for the application (message "selected").
  function elementFacts(el) {
    var d = describe(el); if (!d) return null;
    var cs = getComputedStyle(el);
    var key = stateKey();
    var info = selRecordInfo();
    return {
      id: d.info.id, idSource: d.info.source, index: d.info.index || null, count: d.info.count || null,
      path: d.info.selector, component: d.info.component || null, screen: d.info.screen || null, stateKey: key,
      rect: d.rect, tag: d.tag, text: ownText(el).slice(0, 200),
      style: { color: d.color, background: d.background, font: d.font, fontSize: cs.fontSize, fontWeight: cs.fontWeight, opacity: d.opacity, radius: d.radius },
      tokens: elementTokens(cs),
      inserted: insId(el) || null,
      provenance: d.prov ? { value: d.prov.value, standsFor: d.prov.rule.standsFor || null, hint: d.prov.rule.hint || null, match: d.prov.rule.match || null, selector: d.prov.rule.selector || null } : null,
      comments: comments.filter(function (c) { return c.elementId === d.info.id && (d.info.source === 'map' || c.stateKey === key); })
        .map(function (c) { return { n: c.n, uid: c.uid || null, text: c.text, status: c.status, author: c.author || '' }; }),
      override: info && info.el === el && info.record ? info.record : null
    };
  }
  function postSelected() {
    var el = pinnedEl(); if (!el) return;
    var f = elementFacts(el); if (f) post({ tux: 'selected', element: f });
  }
  function nextN() { return comments.reduce(function (m, c) { return Math.max(m, c.n || 0); }, 0) + 1; }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function takeAuthor() {
    var au = panel.querySelector('input[data-f="author"]');
    if (au) { var name = au.value.trim(); if (!name) { toast('Write your name first'); au.focus(); return false; } author = name; save('author', author); }
    return true;
  }
  function addComment() {
    if (!takeAuthor()) return;
    var ta = panel.querySelector('textarea[data-f="text"]');
    var text = ta ? ta.value.trim() : '';
    if (!text) { toast('Write a comment first'); return; }
    var el = pinnedEl(); var sb = stageBox();
    if (!el || !sb) { toast('The pinned element is not on screen'); return; }
    var info = idInfo(el);
    var c = { n: nextN(), elementId: info.id, idSource: info.source, selector: info.selector, stateKey: stateKey(), rect: designRect(el, sb),
      viewport: [innerWidth, innerHeight], text: text, status: 'open', createdAt: new Date().toISOString(), author: author, uid: uid() };
    if (svc) {
      // Kept in the browser first: a comment is never lost when the server does not answer.
      pending.push(c); save('pending', pending); rebuildComments(); pollFeedback();
    } else { localComments.push(c); save('comments', localComments); }
    if (ta) { ta.value = ''; ta.blur(); } // the arrows go back to Inspect
    lastPanelHtml = ''; toast('Comment added'); tick();
  }
  function feedbackDoc() {
    var doc = { format: 'turboux-feedback', version: 1, project: PROJECT.id || null, build: TUX.build || {}, author: author || 'anonymous', exportedAt: new Date().toISOString(), comments: comments.map(function (c) { var x = Object.assign({}, c); delete x.pending; return x; }) };
    // Without a server the Edit records live in this browser: the export carries them.
    if (!svc) doc.overrides = effective();
    return doc;
  }
  function exportComments() {
    var doc = feedbackDoc();
    var blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (PROJECT.id || 'page') + '-feedback-' + (author || 'anonymous').replace(/[^\w-]+/g, '_') + '-' + doc.exportedAt.slice(0, 10) + '.json';
    root.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  }
  // Merge: a comment that is already here (same uid, or same author + time + text) is not added twice.
  function mergeComments(doc) {
    if (!doc || doc.format !== 'turboux-feedback' || doc.version !== 1 || !Array.isArray(doc.comments)) throw new Error('not a turboux-feedback v1 file');
    if (doc.project && PROJECT.id && doc.project !== PROJECT.id && !confirm('This file is for project "' + doc.project + '", not "' + PROJECT.id + '". Import anyway?')) return 0;
    var sig = function (c) { return c.uid || [c.author, c.createdAt, c.text].join('|'); };
    var have = new Set(comments.map(sig)); var added = 0;
    doc.comments.forEach(function (c) {
      if (!c || typeof c.text !== 'string') return;
      var cc = Object.assign({}, c, { author: c.author || doc.author || '' });
      if (have.has(sig(cc))) return;
      if (comments.some(function (x) { return x.n === cc.n; }) || !cc.n) cc.n = nextN();
      if (svc) { pending.push(cc); rebuildComments(); } else { localComments.push(cc); comments = localComments; }
      have.add(sig(cc)); added++;
    });
    if (svc) { save('pending', pending); pollFeedback(); } else save('comments', localComments);
    if (!svc && Array.isArray(doc.overrides)) {
      doc.overrides.forEach(function (r) { if (r && r.id && r.target && !findRecord(r.id)) localOvr[r.id] = r; });
      save('overrides', localOvr); pushOverrides();
    }
    return added;
  }
  fileInput.addEventListener('change', function () {
    var f = fileInput.files && fileInput.files[0]; if (!f) return;
    var rd = new FileReader();
    rd.onload = function () {
      try { var n = mergeComments(JSON.parse(rd.result)); toast(n + ' comment(s) imported'); } catch (e) { toast('Import failed: ' + e.message); }
      fileInput.value = ''; lastPanelHtml = ''; tick();
    };
    rd.readAsText(f);
  });
  function findComment(ref) { return comments.filter(function (c) { return String(c.uid || c.n) === String(ref) || String(c.n) === String(ref); })[0]; }

  function onLaunchClick(t) {
    var b = t.closest && t.closest('button'); if (!b) return;
    var k = b.getAttribute('data-k');
    if (k === 'open') { ui.open = !ui.open; save('ui', ui); sync(); } else setMode(k);
  }
  function onPanelClick(t0) {
    var tk = t0.closest ? t0.closest('[data-tk]') : null;
    if (tk) { onEditField(tk.getAttribute('data-tk'), tk.getAttribute('data-v')); return; }
    var t = t0.closest ? t0.closest('[data-a],[data-ai]') : null; if (!t) return;
    var a = t.getAttribute('data-a');
    var tgt = pinnedEl() || (hoverPath && resolve(hoverPath));
    if (t.hasAttribute('data-ai') && scan && scan.groups) {
      // Each click goes to the next element of this group.
      var g = scan.groups[+t.getAttribute('data-ai')];
      if (!g) return;
      var list = scan.ai.filter(function (x) { return x.prov.rule === g.rule && x.el.isConnected; });
      if (!list.length) return;
      var i = (aiCursor[g.rule.selector || g.rule.match] || 0) % list.length;
      aiCursor[g.rule.selector || g.rule.match] = i + 1;
      try { list[i].el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (x) { /* old browser */ }
      pinPath(autoPath(list[i].el)); postSelected();
      return;
    }
    if (a === 'close') { ui.open = false; save('ui', ui); sync(); }
    else if (a === 'copy-id' && tgt) copyText(idInfo(tgt).id);
    else if (a === 'copy-sel' && tgt) copyText(autoPath(tgt));
    else if (a === 'unpin') pinPath(null);
    else if (a === 'add') addComment();
    else if (a === 'export') exportComments();
    else if (a === 'import') fileInput.click();
    else if (a === 'rename') { author = ''; save('author', ''); lastPanelHtml = ''; tick(); }
    else if (a === 'aiacc') { ui.aiAccepted = !!t.checked; save('ui', ui); lastPanelHtml = ''; tick(); }
    else if (a === 'undo') undo();
    else if (a === 'redo') redo();
    else if (a === 'ovr-remove') removeSelectionRecord();
    else if (a === 'prov-save') {
      var el = pinnedEl(); if (!el || !takeAuthor()) return;
      var sel = panel.querySelector('select[data-f="prov"]'), note = panel.querySelector('input[data-f="provnote"]');
      saveProvenance(provTarget(el, provFor(el)), sel ? sel.value : 'unknown', note ? note.value.trim() : '');
    }
    else if (a === 'status' || a === 'del' || a === 'show') {
      var c = findComment(t.getAttribute('data-n')); if (!c) return;
      if (a === 'show') {
        if (c.stateKey !== stateKey()) { toast('Go to state ' + c.stateKey + ' first'); return; }
        var cel = commentEl(c); if (!cel) { toast('Element not found on this screen'); return; }
        pinPath(autoPath(cel)); postSelected(); return;
      }
      if (a === 'del' && !confirm('Delete comment ' + c.n + '?')) return;
      if (svc) commentAction(c, a === 'del' ? 'delete' : c.status === 'done' ? 'reopen' : 'resolve');
      else {
        if (a === 'status') c.status = c.status === 'done' ? 'open' : 'done';
        if (a === 'del') localComments.splice(localComments.indexOf(c), 1);
        save('comments', localComments);
      }
      lastPanelHtml = ''; tick();
    }
  }
  // Fields of the Edit property box: one change = one write.
  panel.addEventListener('change', function (e) {
    var t = e.composedPath ? e.composedPath()[0] : e.target;
    var name = t && t.getAttribute && t.getAttribute('data-e');
    if (name) onEditField(name, t.value, t.checked);
  });
  function startDrag(e, target, key) {
    var r = target.getBoundingClientRect(); var dx = e.clientX - r.left, dy = e.clientY - r.top;
    dragFn = function (ev) {
      if (ev.type === 'pointermove') { var p = clampPos({ x: ev.clientX - dx, y: ev.clientY - dy }, r.width, Math.min(r.height, 60)); target.style.left = p.x + 'px'; target.style.top = p.y + 'px'; if (EMBED && key === 'panel') embedPos = p; else ui[key] = p; }
      else if (ev.type === 'pointerup') { dragFn = null; save('ui', ui); }
    };
  }

  // ---------------------------------------------------------------- global input
  // All input goes through window capture listeners. The overlay must be injected before the
  // page scripts, so these run before any page listener (see the file header).
  function inner(e) { var p = e.composedPath && e.composedPath(); return (p && p[0]) || e.target; }
  function fromUi(e) { return e.composedPath && e.composedPath().indexOf(host) >= 0; }
  function editable(e) {
    var t = inner(e);
    return t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.localName || ''));
  }
  function inStage(e) {
    var st = stageEl(); var t = e.target;
    return !!(st && t && t.nodeType === 1 && st.contains(t));
  }
  function block(e) { e.preventDefault(); e.stopImmediatePropagation(); }

  // An event that starts inside the overlay UI is handled here and then hidden from the
  // page: the page must not react to a click on a launcher button or to the letters typed in
  // a comment. No preventDefault, so typing, focus and checkboxes keep their default action.
  function onUiEvent(e) {
    var t = inner(e);
    if (e.type === 'mousedown' && t.closest && t.closest('button,.grip,.ph,.hd')) e.preventDefault(); // buttons must not take the keyboard focus
    if (e.type === 'pointerdown' && !e.button && t.closest) {
      if (t.closest('.hd')) { startEditDrag(e, t.getAttribute('data-h')); e.preventDefault(); }
      else if (!t.closest('button,input,textarea,select,label,.ai,.cm,.txe')) {
        if (launch.contains(t)) startDrag(e, launch, 'launcher');
        else if (t.closest('.ph')) startDrag(e, panel, 'panel');
      }
    }
    if (e.type === 'click') { if (launch.contains(t)) onLaunchClick(t); else if (panel.contains(t)) onPanelClick(t); else if (t.closest && t.closest('[data-g]')) onGhostClick(t.closest('[data-g]')); }
    if (e.type === 'keydown' && t === textBox) {
      if (e.key === 'Enter') endTextEdit(true);
      else if (e.key === 'Escape') endTextEdit(false);
    } else if (e.type === 'keydown' && e.key === 'Escape' && editable(e)) t.blur();
    e.stopImmediatePropagation();
  }

  // Keys of Edit mode. Returns true when the key was used.
  function editKey(e) {
    var ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.code === 'KeyZ' && !e.shiftKey) { undo(); return true; }
    if (ctrl && (e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey))) { redo(); return true; }
    if (e.key === 'Escape') { if (pin) pinPath(null); else setMode('edit', false); return true; }
    // Alt+Up / Alt+Down: the nearest mapped ancestor / the first mapped descendant. A click
    // selects the deepest mapped element (an overlay child of a card, for example); this reaches
    // the card itself.
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && pinnedEl()) {
      var cur = pinnedEl(), st = stageEl(), next = null;
      if (e.key === 'ArrowUp') { for (var a = cur.parentElement; a && a !== st; a = a.parentElement) if (lookupId(a)) { next = a; break; } }
      else { var all = cur.querySelectorAll('*'); for (var i = 0; i < all.length; i++) if (lookupId(all[i])) { next = all[i]; break; } }
      if (next) { pinPath(autoPath(next)); postSelected(); } else toast(e.key === 'ArrowUp' ? 'No mapped parent' : 'No mapped child');
      return true;
    }
    var step = e.shiftKey ? (GRID ? GRID.step : 8) : 1;
    var mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (mv && pinnedEl()) { nudge(mv[0], mv[1]); return true; }
    if (e.key === 'Enter' && pinnedEl()) { startTextEdit(); return true; }
    if (e.key === 'Delete' && pinnedEl()) { removeSelectionRecord(); return true; }
    return !ui.inspect;
  }
  // Hotkeys: Alt+Shift+letter, by physical key so that AZERTY and QWERTY are equal. Returns true
  // when the code is a hotkey of the overlay.
  var HOT = { KeyI: 'inspect', KeyC: 'comments', KeyA: 'ai', KeyG: 'grid', KeyE: 'edit' };
  function onHotkey(code) {
    if (HOT[code]) { if (ui.hidden) ui.hidden = false; setMode(HOT[code]); return true; }
    // Embedded, the application has the panel: P and H have no panel or launcher to show.
    if (code === 'KeyP') { if (!EMBED) { ui.open = !ui.open; ui.hidden = false; save('ui', ui); sync(); } return true; }
    if (code === 'KeyH') { ui.hidden = !ui.hidden; save('ui', ui); sync(); return true; }
    return false;
  }
  function onKey(e) {
    // Without the live bridge (an older build), the overlay takes its hotkeys itself.
    if (!keysByBridge && e.type === 'keydown' && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (HOT[e.code] || e.code === 'KeyP' || e.code === 'KeyH')) {
      block(e); if (!e.repeat) onHotkey(e.code); return;
    }
    if (fromUi(e)) return onUiEvent(e);
    if (!picks() || ui.hidden) return;
    if (editable(e) && !inStage(e)) return; // a field of the page's own test panel
    block(e);
    if (e.type !== 'keydown') return;
    if (ui.edit && editKey(e)) return;
    var cur = (pin && pinnedEl()) || (hoverPath && resolve(hoverPath));
    var st = stageEl();
    var next = null;
    if (e.key === 'Escape') { if (pin) pinPath(null); else setMode('inspect', false); return; }
    if (!cur) return;
    if (e.key === 'ArrowUp' && cur.parentElement && cur.parentElement !== st) next = cur.parentElement;
    else if (e.key === 'ArrowDown') next = cur.firstElementChild;
    else if (e.key === 'ArrowLeft') next = cur.previousElementSibling;
    else if (e.key === 'ArrowRight') next = cur.nextElementSibling;
    else if (e.key === 'Enter') { pinPath(autoPath(cur)); postSelected(); return; }
    if (next) {
      var p = autoPath(next);
      if (pin) { pinPath(p); postSelected(); } else { hoverPath = p; lastPanelHtml = ''; tick(); }
    }
  }
  // Edit selection: the nearest element with a mapped ID (itself or an ancestor in the stage).
  // Alt+click keeps the exact node.
  // An inserted node is edited as one block (its record holds the CSS and the text props).
  function pickTarget(el, exact) {
    var ir = insRoot(el); if (ir) return ir;
    if (exact) return el;
    var st = stageEl();
    for (var cur = el; cur && cur !== st; cur = cur.parentElement) if (lookupId(cur)) return cur;
    return el;
  }
  function onPointer(e) {
    if (dragFn && /^(pointer|mouse)(move|up)$/.test(e.type)) {
      if (e.type === 'pointermove' || e.type === 'pointerup') dragFn(e);
      if (e.type === 'pointermove') tick();
      block(e); return;
    }
    if (fromUi(e)) return onUiEvent(e);
    if (!picks() || ui.hidden) return;
    if (e.type === 'pointermove' || e.type === 'mousemove') {
      pointer.x = e.clientX; pointer.y = e.clientY;
      if (inStage(e) && e.type === 'pointermove') {
        var p = autoPath(ui.edit ? pickTarget(e.target, e.altKey) : e.target);
        if (p !== hoverPath) { hoverPath = p; tick(); }
      }
    }
    if (!inStage(e)) return; // the page's own side panel keeps working
    // block() below stops the default action of the press, and with it the focus move: in a frame the
    // keyboard focus then stays in the application, and the keys of the selection (arrows, Alt+Up,
    // Delete, Enter) never come here. Take the focus for this window.
    if (e.type === 'pointerdown' && EMBED && document.hasFocus && !document.hasFocus()) { try { window.focus(); } catch (err) { /* no focus: the keys stay outside */ } }
    if (ui.edit) {
      if (e.type === 'pointerdown' && !e.button) {
        endTextEdit(true);
        // A press inside the selection drags the selection (it can be the parent of the clicked
        // element, chosen with Alt+Up or by the application). Alt+press selects the exact node.
        var sel = pinnedEl();
        var path = sel && !e.altKey && sel.contains(e.target) ? pin.path : autoPath(pickTarget(e.target, e.altKey));
        if (!pin || pin.path !== path || pin.stateKey !== stateKey()) { pinPath(path); postSelected(); }
        startEditDrag(e, null);
      } else if (e.type === 'dblclick') {
        // A selection with no text of its own (a card) gives the text to the clicked element.
        var cur = pinnedEl(), hit = pickTarget(e.target, e.altKey);
        if (cur && cur !== hit && cur.childElementCount && !ownText(cur) && !insId(cur)) { pinPath(autoPath(hit)); postSelected(); }
        startTextEdit(e.target);
      }
    } else if (e.type === 'click') { pinPath(autoPath(e.target)); postSelected(); }
    block(e);
  }
  // The live bridge has the first key listener of the page (it runs before the page scripts): it
  // gives the hotkeys and the other keys to the overlay from there. Without it, own listeners.
  var keysByBridge = !!(live() && typeof live().keys === 'function' && live().keys({ hotkey: onHotkey, key: onKey }));
  if (!keysByBridge) {
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('keypress', onKey, true);
  }
  ['pointermove', 'mousemove', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'mouseover', 'mouseout', 'pointerover', 'pointerout'].forEach(function (t) {
    window.addEventListener(t, onPointer, true);
  });

  // Gamepads are polled by the page, so events cannot be blocked. While Inspect or Edit is on,
  // the page sees no pad. Installed only the first time one turns on; it passes through otherwise.
  var gateDone = false;
  function installGamepadGate() {
    if (gateDone || !navigator.getGamepads) return;
    gateDone = true;
    var orig = navigator.getGamepads.bind(navigator);
    try {
      Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: function () { return picks() && !ui.hidden ? [null, null, null, null] : orig(); } });
    } catch (e) { /* read-only navigator: the pad still reaches the page */ }
  }

  // ---------------------------------------------------------------- concept picture (SPEC_TURBOUX2 9.8)
  // The picture of a concept over the stage, scaled to the stage box. It is its own element at the
  // end of <html> (never inside the stage), outside the overlay host: a blend mode inside the
  // overlay host would blend only with the overlay layer, not with the page.
  var concept = null, conceptHost = null, conceptImg = null;
  function setConcept(m) {
    var url = m.url;
    if (url === null || url === undefined || url === '') {
      concept = null;
      if (conceptHost && conceptHost.parentNode) conceptHost.parentNode.removeChild(conceptHost);
      conceptHost = conceptImg = null;
      post({ tux: 'concept', ok: true, url: null });
      sync(); return;
    }
    var u = null;
    try { u = new URL(String(url), location.href); } catch (e) { u = null; }
    // Same origin and under /live/ only: the server serves the concept pictures there.
    if (!u || u.origin !== location.origin || u.pathname.indexOf('/live/') !== 0) { post({ tux: 'concept', ok: false, error: 'the URL must be same-origin, under /live/' }); return; }
    var op = Number(m.opacity); if (!isFinite(op)) op = 0.5;
    concept = { url: u.href, opacity: Math.max(0, Math.min(1, op)), blend: m.blend === 'difference' ? 'difference' : 'normal' };
    if (!conceptHost) {
      conceptHost = document.createElement('tux-concept');
      var sr = conceptHost.attachShadow ? conceptHost.attachShadow({ mode: 'open' }) : conceptHost;
      conceptImg = document.createElement('img');
      conceptImg.alt = '';
      conceptImg.setAttribute('style', 'display:block;width:100%;height:100%;object-fit:fill;pointer-events:none');
      sr.appendChild(conceptImg);
      (document.documentElement || document.body).appendChild(conceptHost);
    }
    if (conceptImg.getAttribute('src') !== concept.url) conceptImg.src = concept.url;
    conceptHost.setAttribute('style', 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147482990;pointer-events:none;contain:strict;opacity:' + concept.opacity + ';mix-blend-mode:' + concept.blend);
    placeConcept(stageBox());
    post({ tux: 'concept', ok: true, url: concept.url, opacity: concept.opacity, blend: concept.blend });
    sync();
  }
  function placeConcept(sb) {
    if (!conceptHost || !sb) return;
    var s = conceptHost.style;
    s.left = r2(sb.left) + 'px'; s.top = r2(sb.top) + 'px'; s.width = r2(sb.width) + 'px'; s.height = r2(sb.height) + 'px';
  }

  // ---------------------------------------------------------------- insert (SPEC_TURBOUX2 9.2)
  // { tux: "insert", component, at: [x, y] | null }: at is in design pixels of the stage (null =
  // the center of the stage). The parent is the nearest mapped element at that point that can
  // hold children, else the stage. The node goes at the end of the parent; a translate puts its
  // top left corner at the point (its center at the center of the stage for null).
  var VOID_TAGS = /^(img|input|br|hr|video|audio|canvas|iframe|source|track|area|textarea|select|option|button|svg|path|use|image|wbr)$/i;
  function newInsertId() { var s = Date.now().toString(36) + Math.random().toString(36).slice(2, 10); return 'i-' + s.replace(/[^0-9a-z]/g, '').slice(0, 24); }
  function insertComponent(cid, at) {
    var l = live(), sb = stageBox(), st = stageEl();
    var done = function (ok, extra) { post(Object.assign({ tux: 'inserted', component: cid, ok: ok }, extra || {})); };
    if (!l || !l.inserts || !sb || !st) { done(false, { error: 'no live bridge or no stage' }); return null; }
    if (!l.inserts.component(cid)) { toast('Unknown component: ' + cid); done(false, { error: 'unknown component' }); return null; }
    tickId++;
    var center = !(Array.isArray(at) && at.length === 2 && isFinite(at[0]) && isFinite(at[1]));
    var pt = center ? [DESIGN_W / 2, (STAGE.designHeight || 1080) / 2] : [Number(at[0]), Number(at[1])];
    var cx = sb.left + pt[0] * sb.k, cy = sb.top + pt[1] * sb.k;
    var hit = document.elementFromPoint(cx, cy), parent = st;
    for (var cur = hit; cur && cur !== st && st.contains(cur); cur = cur.parentElement) {
      if (insRoot(cur)) continue;
      if (!VOID_TAGS.test(cur.localName) && cur.childElementCount > 0 && lookupId(cur)) { parent = cur; break; }
    }
    var target = parent === st ? { path: STAGE_SEL } : targetOf(parent);
    var scope = scopeFor(target), cur0 = l.current();
    var rec = { id: newInsertId(), op: 'insert', component: cid, target: target, index: parent.children.length,
      screen: cur0.screen || null, state: scope.state, stateKey: scope.stateKey, css: {}, text: {},
      note: '', author: author || '', date: new Date().toISOString(), status: 'pending' };
    // Show the node first (preview), measure it, then write one record with its translate.
    preview = rec; pushOverrides();
    var node = l.inserts.node(rec.id);
    if (!node) { preview = null; pushOverrides(); toast('The component could not be inserted here'); done(false, { error: 'not inserted' }); return null; }
    var r = designRect(node, sb);
    var dx = center ? pt[0] - (r[0] + r[2] / 2) : pt[0] - r[0], dy = center ? pt[1] - (r[1] + r[3] / 2) : pt[1] - r[1];
    if (Math.round(dx) || Math.round(dy)) rec.css.translate = px(Math.round(dx)) + ' ' + px(Math.round(dy));
    preview = null;
    commitRecord(rec.id, null, rec);
    pinPath(autoPath(l.inserts.node(rec.id) || node));
    postSelected();
    done(true, { id: rec.id });
    return rec.id;
  }

  // ---------------------------------------------------------------- tree (SPEC_TURBOUX2 9.12)
  // The mapped elements of the current state in document order, with their depth (count of
  // listed ancestors), plus the inserted nodes. An element with no box is left out.
  function treeNodes() {
    tickId++;
    var st = stageEl(), sb = stageBox(); if (!st || !sb) return [];
    var owner = new Map(), lists = new Map();
    activeMaps().forEach(function (m) {
      m.elements.forEach(function (e) {
        var list = inStageList(e.selector);
        lists.set(e, list);
        list.forEach(function (el) { if (!owner.has(el)) owner.set(el, { entry: e, map: m }); });
      });
    });
    var out = [], stack = [], all = st.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i], iid = insId(el), hit = iid ? null : owner.get(el);
      if (!iid && !hit) continue;
      if (!iid && insRoot(el)) continue;
      var rc = el.getBoundingClientRect(); if (!rc.width && !rc.height) continue;
      while (stack.length && !stack[stack.length - 1].contains(el)) stack.pop();
      var n = { id: iid || hit.entry.id, index: null, path: autoPath(el), component: null, rect: designRect(el, sb), depth: stack.length, inserted: iid || null };
      if (iid) { var ir = findRecord(iid); n.component = ir ? ir.component : null; }
      else { n.component = hit.entry.component || null; if (/\[\*\]/.test(hit.entry.id)) n.index = lists.get(hit.entry).indexOf(el) + 1; }
      stack.push(el); out.push(n);
    }
    return out;
  }
  var tree = { watch: false, sig: '', timer: 0, obs: null };
  function postTree(force) {
    tree.timer = 0;
    var nodes = treeNodes();
    var sig = JSON.stringify(nodes.map(function (n) { return [n.id, n.index, n.depth, n.inserted]; }));
    if (!force && sig === tree.sig) return;
    tree.sig = sig;
    var cur = live() ? live().current() : {};
    post({ tux: 'tree', nodes: nodes, screen: cur.screen || null, state: cur.state || null, key: stateKey() });
  }
  function watchTree(on) {
    tree.watch = !!on;
    if (on && !tree.obs && window.MutationObserver) {
      var st = stageEl(); if (!st) return;
      tree.obs = new MutationObserver(function () { if (!tree.timer) tree.timer = setTimeout(function () { tickId++; postTree(false); }, 300); });
      tree.obs.observe(st, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    } else if (!on && tree.obs) { tree.obs.disconnect(); tree.obs = null; clearTimeout(tree.timer); tree.timer = 0; }
  }

  // ---------------------------------------------------------------- messages of the application
  // The live bridge checks the origin and passes { tux: "mode" | "select" | "reload" } here.
  function onLive(m) {
    if (!m || typeof m !== 'object') return;
    if (m.tux === 'mode') {
      MODES.forEach(function (k) { if (typeof m[k] === 'boolean' && ui[k] !== m[k]) setMode(k, m[k]); });
      if (typeof m.panel === 'boolean') { ui.open = m.panel; save('ui', ui); sync(); }
    } else if (m.tux === 'layout') {
      setLayout(m.scale);
    } else if (m.tux === 'select') {
      tickId++;
      var el = elementOf(String(m.id || ''), m.index);
      if (!el) { post({ tux: 'selected', element: null, id: m.id || null, error: 'not on screen' }); return; }
      try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (x) { /* old browser */ }
      pinPath(autoPath(el)); postSelected();
    } else if (m.tux === 'reload') {
      // The pulse of the application (9.10): an embedded page reads only when told.
      if (m.what === 'overrides') { if (svc) loadOverrides(); else pushOverrides(true); }
      else if (m.what === 'feedback') pollFeedback();
      else if (m.what === 'provenance') loadProvenance();
    } else if (m.tux === 'insert') {
      insertComponent(String(m.component || ''), m.at);
    } else if (m.tux === 'concept') {
      setConcept(m);
    } else if (m.tux === 'user') {
      // The name of the application user (9.10): the author of comments and override records.
      var name = typeof m.name === 'string' ? m.name.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 80) : '';
      if (name) { author = name; if (!EMBED) save('author', author); lastPanelHtml = ''; dirty = true; }
    } else if (m.tux === 'tree') {
      if (typeof m.watch === 'boolean') watchTree(m.watch);
      postTree(true);
    }
  }

  // ---------------------------------------------------------------- start
  function start() {
    (document.documentElement || document.body).appendChild(host);
    if (picks()) installGamepadGate();
    pushOverrides(true);
    // Service (SPEC_TURBOUX2 10.1): the page can come from a cached build, so the records and the
    // provenance in the config are only a first paint hint. The service read is the truth: it
    // replaces them (a record removed on the server goes away, a new one comes). One read each at
    // load, no timer. Comments are read at load too, for the "selected" message.
    if (svc) { loadOverrides(); loadProvenance(); pollFeedback(); }
    sync();
    placePanel();
    var l = live();
    if (l && l.takeQueue) l.takeQueue().forEach(onLive);
  }
  setProvenance(PROV);
  window.__tuxOverlay = {
    version: 2,
    state: function () { return JSON.parse(JSON.stringify(ui)); },
    set: setMode,
    setMode: setMode,
    comments: function () { return comments.slice(); },
    describe: function (sel) { var el = query(sel); return el ? describe(el) : null; },
    idOf: function (sel) { var el = query(sel); return el ? idInfo(el) : null; },
    scan: function () { tickId++; return doScan(); },
    pin: function (sel) { var el = query(sel); pinPath(el ? autoPath(el) : null); if (el) postSelected(); },
    select: function (id, index) { onLive({ tux: 'select', id: id, index: index }); },
    selected: function () { var el = pinnedEl(); return el ? elementFacts(el) : null; },
    importFeedback: mergeComments,
    exportFeedback: feedbackDoc,
    overrides: function () { return effective(); },
    change: function (patch) {
      return changeSelection(function (rec) {
        if (patch.css) Object.keys(patch.css).forEach(function (k) { if (patch.css[k] === null) delete rec.css[k]; else rec.css[k] = patch.css[k]; });
        if (patch.text !== undefined) {
          if (rec.op === 'insert' && patch.text && typeof patch.text === 'object') Object.keys(patch.text).forEach(function (k) { setRecordText(rec, patch.text[k], k); });
          else setRecordText(rec, patch.text, null);
        }
        if (patch.note !== undefined) rec.note = patch.note;
      });
    },
    removeOverride: removeSelectionRecord,
    undo: undo,
    redo: redo,
    pending: function () { return { comments: pending.length, overrides: ovrQueue.length, error: svc ? svc.error : '' }; },
    uiScale: function () { return UIK; },
    insert: insertComponent,
    tree: treeNodes,
    concept: function () { return concept ? JSON.parse(JSON.stringify(concept)) : null; },
    author: function () { return author; },
    tokenOf: tokenOf,
    live: onLive
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
