// Generated from typed/runtime by tools/package-runtime.mjs. Edit the TypeScript source.
"use strict";
(() => {
  // typed/runtime/guards.ts
  function isObj(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }
  function get(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : void 0;
  }
  function text(v, max) {
    return typeof v === "string" && v.length <= max ? v : null;
  }
  function num(v, min, max) {
    return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null;
  }
  function int(v, min, max) {
    return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;
  }
  function list(v, max) {
    return Array.isArray(v) ? v.slice(0, max) : [];
  }
  function strings(v, max, maxLen) {
    const out = [];
    for (const x of list(v, max)) if (typeof x === "string" && x.length <= maxLen) out.push(x);
    return out;
  }
  function json(v, depth = 8, budget = { n: 2e4 }) {
    if (--budget.n < 0 || depth < 0) return null;
    if (v === null || typeof v === "boolean" || typeof v === "string") return v;
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (Array.isArray(v)) return v.slice(0, 1e4).map((x) => json(x, depth - 1, budget));
    if (isObj(v)) {
      const out = {};
      for (const k of Object.keys(v).slice(0, 1e3)) {
        const x = v[k];
        if (x !== void 0) out[k] = json(x, depth - 1, budget);
      }
      return out;
    }
    return null;
  }

  // typed/runtime/config.ts
  var EXPR_MAX = 2e5;
  function expression(v) {
    return typeof v === "string" && v && v.length <= EXPR_MAX ? v : null;
  }
  function evalProject(e) {
    if (!e) return void 0;
    try {
      return (0, eval)(e);
    } catch {
      return void 0;
    }
  }
  function step(v) {
    const code = expression(v);
    if (code) return { kind: "eval", code };
    if (!isObj(v)) return { kind: "none" };
    const adv = get(v, "advance");
    if (typeof adv === "number") return { kind: "advance", ms: Number.isFinite(adv) ? Math.max(0, adv) : 0 };
    const key = get(v, "key");
    if (key) return { kind: "key", key: String(key).slice(0, 40) };
    const timeout = Number(get(v, "timeout"));
    if (get(v, "idle")) return { kind: "idle", ms: Math.min(timeout || 300, 2e3) };
    const cond = expression(get(v, "wait"));
    if (cond) return { kind: "wait", cond, timeout: timeout || 1e4 };
    return { kind: "none" };
  }
  function steps(v) {
    return list(v, 1e3).map(step);
  }
  var SEL_MAX = 2e3;
  var ID_MAX = 300;
  function prov(v, kind) {
    if (!isObj(v)) return null;
    const key = text(get(v, kind), SEL_MAX);
    const value = text(get(v, "provenance"), 60);
    if (key === null || value === null) return null;
    return {
      provenance: value,
      hint: text(get(v, "hint"), 2e3),
      standsFor: text(get(v, "standsFor"), 2e3),
      match: kind === "match" ? key : null,
      selector: kind === "selector" ? key : null
    };
  }
  function parseProvenance(v) {
    const o = isObj(v) ? v : {};
    const assets = [], elements = [];
    for (const r of list(get(o, "assets"), 5e3)) {
      const p = prov(r, "match");
      if (p) assets.push(p);
    }
    for (const r of list(get(o, "elements"), 5e3)) {
      const p = prov(r, "selector");
      if (p) elements.push(p);
    }
    return { assets, elements };
  }
  function tokenList(v) {
    const out = [];
    for (const t of list(v, 600)) {
      if (!isObj(t)) continue;
      const name = text(get(t, "name"), 120), value = text(get(t, "value"), 120);
      if (name && value !== null && !/[\x00-\x1f\x7f<>{}]/.test(name) && !/url\(|expression|@import|[<>{};\\]|\/\*|[\x00-\x1f\x7f]/i.test(value)) out.push({ name, value });
    }
    return out;
  }
  function mapWhen(o) {
    if (!Object.prototype.hasOwnProperty.call(o, "when") || o["when"] === void 0) return { kind: "always" };
    const w = o["when"];
    if (w === true || w === "true") return { kind: "shared" };
    const e = expression(w);
    return e ? { kind: "expr", expr: e } : { kind: "never" };
  }
  function parseConfig(raw) {
    const o = isObj(raw) ? raw : {};
    const p = isObj(get(o, "project")) ? get(o, "project") : {};
    const st = isObj(get(p, "stage")) ? get(p, "stage") : {};
    const rt = isObj(get(p, "runtime")) ? get(p, "runtime") : {};
    const ov = isObj(get(p, "overlay")) ? get(p, "overlay") : {};
    const chromeRaw = get(st, "chrome");
    const chrome = Array.isArray(chromeRaw) ? { hide: strings(chromeRaw, 200, SEL_MAX), css: "" } : isObj(chromeRaw) ? { hide: strings(get(chromeRaw, "hide"), 200, SEL_MAX), css: text(get(chromeRaw, "css"), 2e4) || "" } : { hide: [], css: "" };
    const selector = text(get(st, "selector"), SEL_MAX);
    const project = {
      id: text(get(p, "id"), ID_MAX),
      title: text(get(p, "title"), 500),
      stage: { selector: selector || "body", designWidth: num(get(st, "designWidth"), 1, 1e5), designHeight: num(get(st, "designHeight"), 1, 1e5), chrome },
      runtime: { ready: expression(get(rt, "ready")), stateKey: expression(get(rt, "stateKey")) },
      interactive: text(get(ov, "interactive"), SEL_MAX),
      grid: get(p, "grid")
    };
    const ids = [];
    for (const m of list(get(o, "ids"), 2e3)) {
      if (!isObj(m) || !Array.isArray(get(m, "elements"))) continue;
      const elements = [];
      for (const e of list(get(m, "elements"), 2e4)) {
        if (!isObj(e)) continue;
        const id = text(get(e, "id"), ID_MAX), sel = text(get(e, "selector"), SEL_MAX);
        if (id && sel) elements.push({ id, selector: sel, component: text(get(e, "component"), 200) || null });
      }
      ids.push({ screen: text(get(m, "screen"), ID_MAX), when: mapWhen(m), elements });
    }
    const states = [];
    for (const s of list(get(o, "states"), 1e4)) {
      if (!isObj(s)) continue;
      const id = text(get(s, "id"), ID_MAX);
      if (!id) continue;
      states.push({
        id,
        title: text(get(s, "title"), 500) || "",
        screen: text(get(s, "screen"), ID_MAX),
        setup: steps(get(s, "setup")),
        before: Array.isArray(get(s, "before")) ? steps(get(s, "before")) : null,
        settleMs: num(get(s, "settleMs"), 0, 6e5),
        expect: expression(get(s, "expect"))
      });
    }
    const dRaw = isObj(get(o, "stateDefaults")) ? get(o, "stateDefaults") : {};
    const stateDefaults = { before: steps(get(dRaw, "before")), settleMs: num(get(dRaw, "settleMs"), 0, 6e5) || 0 };
    const screens = [];
    for (const s of list(get(o, "screens"), 5e3)) {
      if (!isObj(s)) continue;
      const id = text(get(s, "id"), ID_MAX);
      if (!id) continue;
      screens.push({
        id,
        title: text(get(s, "title"), 500) || id,
        default: text(get(s, "default"), ID_MAX),
        states: strings(get(s, "states"), 1e4, ID_MAX),
        keys: strings(get(s, "keys"), 1e4, 2e3),
        when: expression(get(s, "when"))
      });
    }
    const ovr = get(o, "overrides");
    const overrides = isObj(ovr) ? { revision: int(get(ovr, "revision"), 0, Number.MAX_SAFE_INTEGER), records: list(get(ovr, "records"), 2e3) } : null;
    const components = [];
    for (const c of list(get(o, "components"), 1e3)) {
      if (!isObj(c)) continue;
      const id = text(get(c, "id"), 120), template = text(get(c, "template"), 65536);
      if (!id || template === null) continue;
      const props = [];
      for (const pr of list(get(c, "props"), 20)) {
        if (!isObj(pr)) continue;
        const name = text(get(pr, "name"), 40), kind = get(pr, "kind");
        if (name && (kind === "text" || kind === "image")) props.push({ name, kind, selector: text(get(pr, "selector"), 200) });
      }
      components.push({ id, title: text(get(c, "title"), 200) || id, template, props });
    }
    const tk = get(o, "tokens");
    const tokens = isObj(tk) ? { color: tokenList(get(tk, "color")), fontSize: tokenList(get(tk, "fontSize")), radius: tokenList(get(tk, "radius")), fontFamily: tokenList(get(tk, "fontFamily")) } : null;
    const svc2 = get(o, "service");
    const base = isObj(svc2) ? text(get(svc2, "base"), 500) : null;
    const service = base && /^\/(?![/\\])[\x21-\x7e]*$/.test(base) ? { base: base.replace(/\/+$/, "") } : null;
    const assetMap = {};
    const am = get(o, "assetMap");
    if (isObj(am)) for (const k of Object.keys(am).slice(0, 1e5)) {
      const v = text(am[k], 2e3);
      if (v !== null && k.length <= 2e3) assetMap[k] = v;
    }
    return {
      project,
      ids,
      provenance: parseProvenance(get(o, "provenance")),
      grid: get(o, "grid"),
      states,
      stateDefaults,
      screens,
      screenOrder: strings(get(o, "screenOrder"), 5e3, ID_MAX),
      overrides,
      components,
      tokens,
      service,
      build: json(get(o, "build") === void 0 ? null : get(o, "build")),
      assetMap
    };
  }

  // typed/runtime/overlay/ctx.ts
  var CFG = parseConfig(window.__TUX__);
  var PROJECT = CFG.project;
  var STAGE_SEL = PROJECT.stage.selector;
  var DESIGN_W = PROJECT.stage.designWidth || 1920;
  var DESIGN_H = PROJECT.stage.designHeight || 1080;
  var SERVICE = CFG.service ? CFG.service.base : null;
  var EMBED = isObj(window.__TUX__) && get(window.__TUX__, "embed") === true;
  var NS = "tux:" + (PROJECT.id || "page") + ":";
  var LATE = !!(document.currentScript && document.body && document.body.contains(document.currentScript));
  var TICK_MS = 100;
  var SCAN_MS = 300;
  var POLL_MS = 5e3;
  var SNAP = 6;
  function load(key, def) {
    try {
      const v = localStorage.getItem(NS + key);
      return v === null ? def : JSON.parse(v);
    } catch {
      return def;
    }
  }
  function save(key, val) {
    if (EMBED && key === "ui") return;
    try {
      localStorage.setItem(NS + key, JSON.stringify(val));
    } catch {
    }
  }
  function pos(v) {
    if (!isObj(v)) return null;
    const x = get(v, "x"), y = get(v, "y");
    return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }
  function loadUi() {
    const s = load("ui", {});
    const o = isObj(s) ? s : {};
    const b = (k) => get(o, k) === true;
    const scope = get(o, "scope");
    return {
      inspect: b("inspect"),
      comments: b("comments"),
      ai: b("ai"),
      grid: b("grid"),
      edit: b("edit"),
      aiAccepted: b("aiAccepted"),
      open: b("open"),
      hidden: b("hidden"),
      launcher: pos(get(o, "launcher")),
      panel: pos(get(o, "panel")),
      scope: scope === "state" || scope === "all" ? scope : "auto"
    };
  }
  function asComments(v) {
    const out = [];
    if (Array.isArray(v)) {
      for (const c of v.slice(0, 5e3)) if (isObj(c) && typeof c["text"] === "string") out.push(c);
    }
    return out;
  }
  var ui0 = loadUi();
  if (EMBED) {
    ui0.inspect = ui0.comments = ui0.ai = ui0.grid = ui0.edit = false;
    ui0.hidden = false;
  }
  var author0 = load("author", "");
  var O = {
    ui: ui0,
    author: typeof author0 === "string" ? author0.slice(0, 80) : "",
    /** The auto path under the pointer (inspect, edit). */
    hoverPath: null,
    /** The pinned element, also the Edit selection. */
    pin: null,
    pointer: { x: 0, y: 0 },
    scan: null,
    dirty: true,
    lastScan: 0,
    timer: 0,
    observer: null,
    /** Panel and edit box: render again on the next tick. */
    panelDirty: true,
    aiCursor: /* @__PURE__ */ new Map(),
    /** An active drag: receives pointermove and pointerup before anything else. */
    dragFn: null,
    /** Snap guides of a drag, in design pixels. */
    snapGuides: [],
    /** Inverse of the CSS scale of the frame (message "layout"); 1 until a message comes. */
    uik: 1,
    /** Embedded: the property box position after the user dragged it in this session. */
    embedPos: null,
    /** Counter of the tick: per-tick caches (state key, active maps) use it. */
    tickId: 0,
    keysByBridge: false
  };
  function live() {
    return window.__tuxLive || null;
  }
  function post(msg) {
    const l = live();
    return l ? l.post(msg) : false;
  }
  function clone(v) {
    return JSON.parse(JSON.stringify(v));
  }

  // typed/runtime/overlay/page.ts
  function stageEl() {
    try {
      return document.querySelector(STAGE_SEL);
    } catch {
      return null;
    }
  }
  function stageBox() {
    const s = stageEl();
    if (!s) return null;
    const r = s.getBoundingClientRect();
    if (!r.width) return null;
    return { left: r.left, top: r.top, width: r.width, height: r.height, k: r.width / DESIGN_W, el: s };
  }
  var keyCache = { id: -1, key: "" };
  function stateKey() {
    if (keyCache.id === O.tickId) return keyCache.key;
    const rt = CFG.project.runtime.stateKey;
    const k = rt ? evalProject(rt) : location.hash || "page";
    keyCache = { id: O.tickId, key: k === void 0 || k === null ? "?" : String(k) };
    return keyCache.key;
  }
  var badSel = /* @__PURE__ */ new Set();
  function matches(el, sel) {
    if (!sel || badSel.has(sel) || typeof el.matches !== "function") return false;
    try {
      return el.matches(sel);
    } catch {
      badSel.add(sel);
      return false;
    }
  }
  function queryAll(sel) {
    if (!sel || badSel.has(sel)) return [];
    try {
      return Array.from(document.querySelectorAll(sel));
    } catch {
      badSel.add(sel);
      return [];
    }
  }
  function query(sel) {
    if (!sel || badSel.has(sel)) return null;
    try {
      return document.querySelector(sel);
    } catch {
      badSel.add(sel);
      return null;
    }
  }
  function cssEsc(s) {
    return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^\w-]/g, "\\$&");
  }
  var STATE_WORDS = /^(f|on|off|cur|sel|active|focus|focused|hover|hovered|selected|open|opened|closed|disabled|enabled|locked|lockd|show|shown|hidden|visible|checked|current|pressed|is-.*|has-.*)$/;
  function stableClass(el, sibs) {
    const cls = Array.from(el.classList || []).filter((c) => c.indexOf("tux-") !== 0 && !STATE_WORDS.test(c));
    if (sibs.length > 1) {
      for (const c of cls) if (sibs.every((s) => s.classList && s.classList.contains(c))) return c;
    }
    return cls[0] || "";
  }
  function insRoot(el, own2 = true) {
    const st = stageEl();
    for (let cur = own2 ? el : el ? el.parentElement : null; cur && cur !== st && cur.nodeType === 1; cur = cur.parentElement) if (cur.hasAttribute("data-tux-inserted")) return cur;
    return null;
  }
  function insId(el) {
    return el && typeof el.getAttribute === "function" ? el.getAttribute("data-tux-inserted") : null;
  }
  function autoPath(el) {
    const st = stageEl();
    if (!st || !el || el === st || !st.contains(el)) return null;
    const segs = [];
    let cur = el;
    while (cur && cur !== st) {
      const iid = insId(cur);
      if (iid && /^i-[0-9a-z]+$/.test(iid)) {
        segs.unshift('[data-tux-inserted="' + iid + '"]');
        return STAGE_SEL + " " + segs.join(" > ");
      }
      if (cur.id && queryAll("#" + cssEsc(cur.id)).length === 1) {
        segs.unshift("#" + cssEsc(cur.id));
        return segs.join(" > ");
      }
      const tag = cur.localName;
      const parent = cur.parentElement;
      if (!parent) break;
      const sibs = Array.from(parent.children).filter((s) => s.localName === tag);
      const cls = stableClass(cur, sibs);
      segs.unshift(tag + (cls ? "." + cssEsc(cls) : "") + (sibs.length > 1 ? ":nth-of-type(" + (sibs.indexOf(cur) + 1) + ")" : ""));
      cur = parent;
    }
    return STAGE_SEL + " > " + segs.join(" > ");
  }
  function shortPath(path) {
    if (!path) return "";
    return path.indexOf(STAGE_SEL + " > ") === 0 ? path.slice(STAGE_SEL.length + 3) : path;
  }
  function resolve(path) {
    const el = query(path);
    const st = stageEl();
    return el && st && st.contains(el) ? el : null;
  }
  var MAPS = CFG.ids.filter((m) => m.when.kind !== "shared").concat(CFG.ids.filter((m) => m.when.kind === "shared"));
  var mapsCache = { id: -1, list: [] };
  function activeMaps() {
    if (mapsCache.id === O.tickId) return mapsCache.list;
    const list2 = MAPS.filter((m) => m.when.kind === "always" || m.when.kind === "shared" || m.when.kind === "expr" && !!evalProject(m.when.expr));
    mapsCache = { id: O.tickId, list: list2 };
    return list2;
  }
  function lookupId(el) {
    if (insRoot(el)) return null;
    for (const m of activeMaps()) for (const e of m.elements) if (matches(el, e.selector)) return { entry: e, map: m };
    return null;
  }
  function inStageList(sel) {
    const st = stageEl();
    return queryAll(sel).filter((x) => !!st && st.contains(x) && !insRoot(x));
  }
  var recordHook = { find: (_id) => null };
  function idInfo(el) {
    const iid = insId(el);
    if (iid) {
      const ir = recordHook.find(iid);
      return { id: iid, source: "insert", component: ir ? ir.component : "", selector: autoPath(el), screen: ir ? ir.screen : null };
    }
    const hit = lookupId(el);
    const path = autoPath(el);
    if (hit) {
      const info = { id: hit.entry.id, source: "map", component: hit.entry.component || "", selector: path, mapSelector: hit.entry.selector, screen: hit.map.screen };
      if (/\[\*\]/.test(hit.entry.id)) {
        const all = inStageList(hit.entry.selector);
        info.index = all.indexOf(el) + 1;
        info.count = all.length;
      }
      return info;
    }
    return { id: stateKey() + " :: " + shortPath(path), source: "auto", component: "", selector: path, screen: null };
  }
  function elementOf(id, index) {
    if (!id) return null;
    if (/^i-[0-9a-z]+$/.test(id)) {
      const st0 = stageEl();
      return st0 ? st0.querySelector('[data-tux-inserted="' + id + '"]') : null;
    }
    for (const m of MAPS) for (const e of m.elements) {
      if (e.id !== id) continue;
      const found = inStageList(e.selector);
      if (found.length) return found[Math.max(0, (index || 1) - 1)] || found[0] || null;
    }
    const p = id.indexOf(" :: ") > 0 ? STAGE_SEL + " > " + id.slice(id.indexOf(" :: ") + 4) : id;
    return resolve(p);
  }
  function ownText(el) {
    if (!el.childElementCount) return (el.textContent || "").trim();
    for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && (c.nodeValue || "").trim()) return (c.nodeValue || "").trim();
    return "";
  }

  // typed/runtime/overlay/facts.ts
  function nums(v) {
    return Array.isArray(v) ? v.filter((x) => typeof x === "number" && Number.isFinite(x)) : [];
  }
  function gridOf(g) {
    if (!isObj(g)) return null;
    let v = [], h2 = [];
    const gv = get(g, "v"), gh = get(g, "h"), vert = get(g, "vertical"), hor = get(g, "horizontal");
    if (gv || gh) {
      v = nums(gv);
      h2 = nums(gh);
    } else if (vert || hor) {
      const design = nums(get(g, "design"));
      const Wd = design.length ? design[0] || 0 : DESIGN_W;
      const vt = isObj(vert) ? vert : {};
      const n = (k) => {
        const x = get(vt, k);
        return typeof x === "number" && Number.isFinite(x) ? x : 0;
      };
      v = [0, Wd].concat(nums(get(vt, "extra")));
      const columns = Math.min(n("columns"), 1e3), margin = n("margin"), cw = n("columnWidth"), gutter = n("gutter");
      if (columns) {
        v.push(margin, Wd - margin);
        for (let i = 0; i < columns; i++) {
          const x = margin + i * (cw + gutter);
          v.push(x, x + cw);
        }
      }
      h2 = nums(isObj(hor) ? get(hor, "lines") : null);
    }
    const uniq = (a) => a.filter((x, i) => a.indexOf(x) === i).sort((p, q) => p - q).slice(0, 2e3);
    v = uniq(v);
    h2 = uniq(h2);
    if (!v.length && !h2.length) return null;
    const step2 = get(g, "step"), unit = get(g, "unit");
    return { v, h: h2, step: typeof step2 === "number" && step2 > 0 ? step2 : typeof unit === "number" && unit > 0 ? unit : 8 };
  }
  var GRID = gridOf(CFG.grid) || gridOf(CFG.project.grid);
  function globRe(g) {
    const s = String(g).replace(/^\.?\//, "");
    let re = "";
    for (let i = 0; i < s.length; i++) {
      const c = s.charAt(i);
      if (c === "*" && s.charAt(i + 1) === "*") {
        re += ".*";
        i++;
        if (s.charAt(i + 1) === "/") i++;
      } else if (c === "*") re += "[^/]*";
      else if (c === "?") re += "[^/]";
      else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return new RegExp("(^|/)" + re + "$", "i");
  }
  var ASSET_RULES = [];
  var EL_RULES = [];
  function setProvenance(doc) {
    ASSET_RULES = doc.assets.map((r) => ({ rule: r, re: globRe(r.match || "") }));
    EL_RULES = doc.elements;
    O.scan = null;
  }
  function setProvenanceFrom(raw) {
    setProvenance(parseProvenance(raw));
  }
  setProvenance(CFG.provenance);
  var docDir = location.pathname.replace(/[^/]*$/, "");
  function normUrl(u) {
    if (!u) return "";
    if (/^(data|blob):/i.test(u)) {
      const shim = window.__TUX_SHIM__;
      const orig = shim && typeof shim.original === "function" ? shim.original(u) : u;
      if (typeof orig === "string" && orig && orig !== u) return orig;
      return Object.prototype.hasOwnProperty.call(CFG.assetMap, u) ? CFG.assetMap[u] || "" : "";
    }
    try {
      const p = decodeURIComponent(new URL(u, location.href).pathname);
      return p.indexOf(docDir) === 0 ? p.slice(docDir.length) : p.replace(/^\//, "");
    } catch {
      return u;
    }
  }
  function assetUrls(el, cs) {
    const out = [];
    const t = el.getAttribute("data-tux-src");
    if (t) out.push(t);
    const tag = el.localName;
    if (tag === "img") out.push(el.getAttribute("src"));
    if (tag === "image" || tag === "use") out.push(el.getAttribute("href") || el.getAttribute("xlink:href"));
    if (tag === "video" || tag === "source") out.push(el.getAttribute("src"), el.getAttribute("poster"));
    const bi = (cs || getComputedStyle(el)).backgroundImage;
    if (bi && bi !== "none") {
      const re = /url\((['"]?)(.*?)\1\)/g;
      let m;
      while (m = re.exec(bi)) out.push(m[2] || null);
    }
    return out.map(normUrl).filter(Boolean);
  }
  function provOf(el, cs) {
    for (const r of EL_RULES) if (matches(el, r.selector)) return { value: r.provenance, rule: r, kind: "element" };
    if (!ASSET_RULES.length) return null;
    for (const u of assetUrls(el, cs))
      for (const a of ASSET_RULES) if (a.re.test(u)) return { value: a.rule.provenance, rule: a.rule, kind: "asset", url: u };
    return null;
  }
  function provFor(el) {
    const p = provOf(el);
    if (p) return p;
    const svg = el.localName !== "svg" && typeof el.closest === "function" ? el.closest("svg") : null;
    return svg ? provOf(svg) : null;
  }
  function r2(v) {
    return Math.round(v * 100) / 100;
  }
  function designRect(el, sb) {
    const r = el.getBoundingClientRect();
    return [r2((r.left - sb.left) / sb.k), r2((r.top - sb.top) / sb.k), r2(r.width / sb.k), r2(r.height / sb.k)];
  }
  function nearest(lines, v) {
    let best = null;
    for (const l of lines) if (best === null || Math.abs(l - v) < Math.abs(best - v)) best = l;
    return best;
  }
  function gridText(rc) {
    if (!GRID) return "";
    const one = (name, lines, v) => {
      const n = nearest(lines, v);
      if (n === null) return name + " -";
      const d = r2(v - n);
      return name + " " + (d === 0 ? "on " + n : (d > 0 ? "+" : "") + d + " (" + n + ")");
    };
    return [one("L", GRID.v, rc[0]), one("R", GRID.v, rc[0] + rc[2]), one("T", GRID.h, rc[1]), one("B", GRID.h, rc[1] + rc[3])].join("  ");
  }
  function bgText(cs) {
    const bi = cs.backgroundImage;
    const parts = [];
    if (bi && bi !== "none") {
      const m = /url\((['"]?)(.*?)\1\)/.exec(bi);
      if (m) {
        const u = m[2] || "";
        parts.push("image: " + (/^data:/i.test(u) ? "embedded " + (u.slice(5, u.indexOf(";")) || "data") : normUrl(u) || u));
      }
      if (/gradient\(/.test(bi)) parts.push("gradient");
    }
    if (cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent") parts.push(cs.backgroundColor);
    return parts.join(" + ") || "none";
  }
  function describe(el) {
    const sb = stageBox();
    if (!sb) return null;
    const cs = getComputedStyle(el);
    const info = idInfo(el);
    const rc = designRect(el, sb);
    const font = (cs.fontFamily || "").split(",")[0]?.replace(/["']/g, "").trim() || "";
    return {
      info,
      rect: rc,
      grid: gridText(rc),
      font: font + " " + cs.fontSize + " " + cs.fontWeight + (cs.fontStyle !== "normal" ? " " + cs.fontStyle : ""),
      color: cs.color,
      background: bgText(cs),
      radius: cs.borderRadius,
      opacity: cs.opacity,
      tag: el.localName,
      text: el.childElementCount ? "" : (el.textContent || "").trim().slice(0, 60),
      prov: provFor(el)
    };
  }
  var TOKENS = CFG.tokens;
  var TOKEN_PROP = { color: "color", "background-color": "color", "font-size": "fontSize", "border-radius": "radius" };
  var GROUP_CSS = { color: "color", fontSize: "font-size", radius: "border-radius" };
  var probe = null;
  var probeHost = { root: null };
  function normValue(group, v) {
    if (!probe) {
      probe = document.createElement("i");
      probe.style.display = "none";
      (probeHost.root || document.documentElement).appendChild(probe);
    }
    const p = GROUP_CSS[group];
    probe.style.removeProperty(p);
    probe.style.setProperty(p, String(v));
    return probe.style.getPropertyValue(p) ? getComputedStyle(probe).getPropertyValue(p) : null;
  }
  var tokIdx = null;
  function tokenIndex() {
    if (tokIdx || !TOKENS) return tokIdx;
    const idx = { color: /* @__PURE__ */ new Map(), fontSize: /* @__PURE__ */ new Map(), radius: /* @__PURE__ */ new Map() };
    for (const g of ["color", "fontSize", "radius"]) for (const t of TOKENS[g]) {
      const k = normValue(g, t.value);
      if (k && !idx[g].has(k)) idx[g].set(k, t.name);
    }
    tokIdx = idx;
    return tokIdx;
  }
  function tokenOf(group, value) {
    if (group !== "color" && group !== "fontSize" && group !== "radius") return null;
    const idx = tokenIndex();
    if (!idx || value === void 0 || value === null || value === "") return null;
    const k = normValue(group, String(value));
    return k ? idx[group].get(k) || null : null;
  }
  function familyToken(ff) {
    const first = (s) => (String(s || "").split(",")[0] || "").replace(/["']/g, "").trim().toLowerCase();
    const f = first(ff);
    const l = TOKENS ? TOKENS.fontFamily : [];
    for (const t of l) if (first(t.value) === f) return t.name;
    return null;
  }
  function elementTokens(cs) {
    if (!TOKENS) return null;
    const bg = !!cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent";
    return {
      color: tokenOf("color", cs.color),
      background: bg ? tokenOf("color", cs.backgroundColor) : null,
      fontSize: tokenOf("fontSize", cs.fontSize),
      radius: tokenOf("radius", cs.borderRadius),
      fontFamily: familyToken(cs.fontFamily)
    };
  }

  // typed/runtime/overlay/service.ts
  var HttpError = class extends Error {
    constructor(message, status, body = null) {
      super(message);
      this.status = status;
      this.body = body;
    }
  };
  var svc = SERVICE ? { key: null, error: "", lastPoll: 0, polling: false, provRev: null, ovrRev: 0, ovrBusy: false, lastOvrPoll: 0 } : null;
  var svcHooks = { changed: () => void 0, pendingComments: () => 0 };
  async function sessionKey(s, force = false) {
    if (s.key && !force) return s.key;
    const r = await fetch(new URL("/api/session", location.href).href, { cache: "no-store" });
    if (!r.ok) throw new HttpError("session", r.status);
    const j = await r.json();
    const key = isObj(j) ? get(j, "key") : null;
    s.key = typeof key === "string" && key.length <= 4096 ? key : null;
    return s.key || "";
  }
  async function api(method, path, body, retried = false) {
    if (!svc || !SERVICE) throw new Error("no service");
    const key = await sessionKey(svc);
    const headers = { "X-TurboUX-Key": key };
    if (body !== void 0) headers["Content-Type"] = "application/json";
    const init = { method, cache: "no-store", headers };
    if (body !== void 0) init.body = JSON.stringify(body);
    const r = await fetch(SERVICE + path, init);
    if (r.status === 401 && !retried) {
      svc.key = null;
      return api(method, path, body, true);
    }
    const t = await r.text();
    let j = null;
    try {
      j = t ? JSON.parse(t) : null;
    } catch {
      j = null;
    }
    if (!r.ok) {
      const err = isObj(j) ? get(j, "error") : null;
      throw new HttpError(typeof err === "string" && err ? err.slice(0, 400) : "HTTP " + r.status, r.status, j);
    }
    return j;
  }
  function bodyOf(j) {
    if (!isObj(j)) return j;
    const d = get(j, "data");
    return isObj(d) ? d : j;
  }
  function revOf(j) {
    if (!isObj(j)) return null;
    const r = get(j, "revision");
    if (typeof r === "number" && Number.isFinite(r)) return r;
    const d = get(j, "data");
    const dr = isObj(d) ? get(d, "revision") : null;
    return typeof dr === "number" && Number.isFinite(dr) ? dr : null;
  }
  function statusOf(e) {
    return e instanceof HttpError ? e.status : 0;
  }
  function svcOk() {
    if (svc && svc.error) {
      svc.error = "";
      svcHooks.changed();
    }
  }
  function svcFail(e, what) {
    if (!svc) return;
    svc.error = what + ": " + (e instanceof HttpError ? e.message : "the server does not answer");
    svcHooks.changed();
  }
  function errorText() {
    if (!svc || !svc.error) return "";
    const n = svcHooks.pendingComments();
    return svc.error + (n ? ". " + n + " comment(s) kept in this browser, sent again later." : "");
  }

  // typed/runtime/overlay/dom.ts
  function h(t, a, ...c) {
    const kids = [];
    for (const x of c) {
      if (Array.isArray(x)) kids.push(...x);
      else kids.push(x);
    }
    return { t, a: a || {}, c: kids };
  }
  function build(doc, n) {
    if (n === null || n === void 0 || n === false) return null;
    if (typeof n === "string" || typeof n === "number") return doc.createTextNode(String(n));
    const el = doc.createElement(n.t);
    for (const k of Object.keys(n.a)) {
      const v = n.a[k];
      if (v === null || v === void 0 || v === false) continue;
      el.setAttribute(k, v === true ? "" : String(v));
    }
    for (const c of n.c) {
      const x = build(doc, c);
      if (x) el.appendChild(x);
    }
    return el;
  }
  function render(parent, nodes) {
    const doc = parent.ownerDocument || document;
    const frag = doc.createDocumentFragment();
    for (const n of nodes) {
      const x = build(doc, n);
      if (x) frag.appendChild(x);
    }
    while (parent.firstChild) parent.removeChild(parent.firstChild);
    parent.appendChild(frag);
  }
  function sig(nodes) {
    return JSON.stringify(nodes);
  }
  var Layer = class {
    constructor(el) {
      this.el = el;
      this.last = "";
    }
    set(nodes) {
      const s = sig(nodes);
      if (s === this.last) return;
      this.last = s;
      render(this.el, nodes);
    }
    clear() {
      this.set([]);
    }
    /** Forget the signature: the next set renders again. */
    invalidate() {
      this.last = "\0";
    }
  };

  // typed/runtime/overlay/ui.ts
  var host = document.createElement("tux-overlay");
  host.setAttribute("style", "position:fixed;left:0;top:0;width:0;height:0;overflow:visible;z-index:2147483000;pointer-events:none;contain:none");
  var root = typeof host.attachShadow === "function" ? host.attachShadow({ mode: "open" }) : host;
  probeHost.root = root;
  function U(n) {
    return "calc(" + n + "px * var(--u, 1))";
  }
  var CSS_TEXT = [
    ":host{all:initial}",
    "*{box-sizing:border-box;font-family:Segoe UI,Roboto,Arial,sans-serif;font-size:12px;line-height:1.35}",
    ".layer{position:fixed;left:0;top:0;width:0;height:0;pointer-events:none}",
    ".box{position:fixed;pointer-events:none;border:" + U(2) + " solid #2f8cff;background:rgba(47,140,255,.08)}",
    ".box.pin{border-color:#ff9d00;background:rgba(255,157,0,.08)}",
    ".box.sel{border:" + U(2) + " solid #ff9d00;background:transparent}",
    ".box.ai-placeholder{border:" + U(3) + " solid #ff2bd6;background:rgba(255,43,214,.10)}",
    ".box.unknown{border:" + U(2) + " dashed #ffc400;background:transparent}",
    ".box.ai-accepted{border:" + U(1) + " dotted #39d98a;background:transparent}",
    ".box .lb{position:absolute;left:" + U(-2) + ";top:" + U(-17) + ";white-space:nowrap;padding:0 " + U(4) + ";font-size:" + U(10) + ";line-height:" + U(15) + ";color:#000;max-width:" + U(320) + ";overflow:hidden;text-overflow:ellipsis}",
    ".box.sel .lb{background:#ff9d00}",
    ".box.ai-placeholder .lb{background:#ff2bd6;color:#fff;font-weight:700}",
    ".box.unknown .lb{background:#ffc400}",
    ".box.ai-accepted .lb{background:#39d98a}",
    ".box.ghost{border:" + U(2) + " dashed #b388ff;background:rgba(179,136,255,.07)}",
    ".box.ghost .lb{background:#b388ff;color:#000}",
    ".gact{position:fixed;transform:scale(var(--u, 1));transform-origin:0 0;display:flex;gap:3px;pointer-events:auto}",
    ".gact button{background:#253045;border:1px solid #b388ff;font-size:10px}",
    ".sw{display:flex;flex-wrap:wrap;gap:2px;max-height:84px;overflow:auto;margin-bottom:2px}",
    ".tk{display:inline-flex;align-items:center;gap:3px;padding:1px 4px;font-size:10px;font-weight:400;background:#1b2333}",
    ".tk i{display:inline-block;width:10px;height:10px;border:1px solid rgba(255,255,255,.3);border-radius:2px}",
    ".tk.on{background:#2f8cff;color:#fff}",
    ".off{color:#ffc400;font-size:10px}",
    ".gl{position:fixed;pointer-events:none;background:rgba(255,64,160,.55)}",
    ".gl.v,.sg.v{width:" + U(1) + "}.gl.h,.sg.h{height:" + U(1) + "}",
    ".sg{position:fixed;pointer-events:none;background:#00e5ff}",
    ".hd{position:fixed;width:" + U(10) + ";height:" + U(10) + ";margin:" + U(-5) + " 0 0 " + U(-5) + ";background:#fff;border:" + U(2) + " solid #ff9d00;pointer-events:auto}",
    ".txe{position:fixed;pointer-events:auto;padding:" + U(2) + " " + U(4) + ";background:#0b0f16;color:#fff;border:" + U(2) + " solid #ff9d00;font-size:" + U(14) + "}",
    ".mk{position:fixed;width:" + U(20) + ";height:" + U(20) + ";margin:" + U(-10) + " 0 0 " + U(-10) + ";border-radius:" + U(10) + ";background:#ff3b30;color:#fff;font-weight:700;font-size:" + U(11) + ";line-height:" + U(20) + ";text-align:center;box-shadow:0 0 0 " + U(2) + " #fff,0 1px 4px rgba(0,0,0,.6);pointer-events:none}",
    ".mk.done{background:#777}",
    ".tip{position:fixed;transform:scale(var(--u, 1));transform-origin:0 0;max-width:360px;padding:4px 7px;background:rgba(10,14,22,.94);color:#e8eef8;border:1px solid #2f8cff;border-radius:4px;pointer-events:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".tip b{color:#7fb8ff;font-weight:600}",
    ".launch{position:fixed;display:flex;align-items:center;gap:2px;padding:2px;background:rgba(18,22,30,.82);border:1px solid #3a4456;border-radius:6px;pointer-events:auto;user-select:none;opacity:.75}",
    ".launch:hover{opacity:1}",
    ".grip{width:10px;align-self:stretch;cursor:move;background:repeating-linear-gradient(0deg,#566 0 1px,transparent 1px 3px);border-radius:2px}",
    "button{all:unset;cursor:pointer;padding:2px 6px;border-radius:4px;color:#c9d4e5;font-size:11px;font-weight:600;letter-spacing:.3px}",
    "button:hover{background:#2a3344}",
    "button.on{background:#2f8cff;color:#fff}",
    ".launch button.on.c{background:#ff3b30}",
    ".launch button.on.a{background:#c21fa6}",
    ".launch button.on.e{background:#ff9d00;color:#000}",
    ".panel{position:fixed;transform:scale(var(--u, 1));transform-origin:0 0;width:360px;max-height:70vh;display:flex;flex-direction:column;background:rgba(14,18,26,.96);color:#dfe7f3;border:1px solid #3a4456;border-radius:6px;pointer-events:auto;box-shadow:0 6px 24px rgba(0,0,0,.5)}",
    ".ph{display:flex;align-items:center;gap:6px;padding:5px 8px;border-bottom:1px solid #2a3344;cursor:move;user-select:none}",
    ".ph .t{flex:1;font-weight:700;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".pb{overflow:auto;padding:6px 8px 8px}",
    ".sec{margin:6px 0 2px;color:#8796ad;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase}",
    ".kv{display:grid;grid-template-columns:78px 1fr;gap:1px 6px}",
    ".kv div:nth-child(odd){color:#8796ad}",
    ".kv div:nth-child(even){color:#eef3fb;word-break:break-all}",
    ".id{font-family:Consolas,monospace;color:#7fb8ff}",
    ".row{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;align-items:center}",
    ".row button,.btn{background:#253045;border:1px solid #3a4456}",
    ".muted{color:#8796ad}",
    ".err{color:#ff8a80}",
    "textarea,input,select{all:unset;box-sizing:border-box;width:100%;padding:4px 6px;background:#0b0f16;border:1px solid #3a4456;border-radius:4px;color:#fff;white-space:pre-wrap;font-size:12px}",
    "select{width:auto}",
    "textarea{min-height:48px}",
    ".eg{display:grid;grid-template-columns:78px 1fr;gap:3px 6px;align-items:center}",
    ".eg input{padding:2px 5px}",
    ".cm{padding:4px 0;border-top:1px solid #222b3a}",
    ".cm .n{display:inline-block;min-width:18px;padding:0 4px;margin-right:4px;border-radius:8px;background:#ff3b30;color:#fff;text-align:center;font-weight:700;font-size:10px}",
    ".cm.done .n{background:#777}.cm.done .tx{text-decoration:line-through;color:#8796ad}",
    ".cm .tx{white-space:pre-wrap;margin:2px 0}",
    ".cm .sm{font-size:10px;color:#8796ad}",
    ".cm button{font-size:10px;padding:0 4px}",
    ".grp{margin-top:6px;color:#ffc400;font-family:Consolas,monospace;font-size:11px}",
    ".ai{display:flex;gap:6px;padding:3px 0;border-top:1px solid #222b3a;cursor:pointer}",
    ".ai:hover{background:#1b2333}",
    ".tag{flex:none;padding:0 4px;border-radius:3px;font-size:10px;font-weight:700;color:#000;align-self:flex-start}",
    ".tag.ai-placeholder{background:#ff2bd6;color:#fff}.tag.unknown{background:#ffc400}.tag.ai-accepted{background:#39d98a}.tag.game,.tag.authored{background:#9fb0c8}",
    ".cnt{display:flex;gap:8px;flex-wrap:wrap}",
    "label{display:inline-flex;align-items:center;gap:4px;cursor:pointer;color:#c9d4e5}",
    "input[type=checkbox]{all:revert;margin:0}",
    ".toast{position:fixed;left:50%;bottom:" + U(16) + ";transform:translateX(-50%) scale(var(--u, 1));transform-origin:50% 100%;padding:6px 12px;background:#2f8cff;color:#fff;border-radius:4px;pointer-events:none}"
  ].join("\n");
  var style = document.createElement("style");
  style.textContent = CSS_TEXT;
  root.appendChild(style);
  function div(cls) {
    const d = document.createElement("div");
    d.className = cls;
    root.appendChild(d);
    return d;
  }
  var gridLayer = new Layer(div("layer"));
  var layer = new Layer(div("layer"));
  var markLayer = new Layer(div("layer"));
  var editLayer = new Layer(div("layer"));
  var ghostLayer = new Layer(div("layer"));
  var tip = div("tip");
  tip.style.display = "none";
  var tipLayer = new Layer(tip);
  var launch = div("launch");
  var launchLayer = new Layer(launch);
  var panel = div("panel");
  panel.style.display = "none";
  var textBox = document.createElement("input");
  textBox.className = "txe";
  textBox.style.display = "none";
  root.appendChild(textBox);
  var fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".json,application/json";
  fileInput.style.display = "none";
  root.appendChild(fileInput);
  var toastTimer = 0;
  function toast(msg) {
    let t = root.querySelector(".toast");
    if (!t) {
      t = document.createElement("div");
      t.className = "toast";
      root.appendChild(t);
    }
    const el = t;
    el.textContent = msg;
    el.style.display = "";
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      el.style.display = "none";
    }, 2200);
  }
  function stopToast() {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = 0;
    }
  }
  function freeRegions() {
    const sb = stageBox();
    const W = innerWidth, H = innerHeight;
    if (!sb) return [{ order: 0, x: 0, y: 0, w: W, h: H }];
    return [
      { order: 0, x: 0, y: sb.top + sb.height, w: W, h: H - sb.top - sb.height },
      { order: 1, x: 0, y: 0, w: sb.left, h: H },
      { order: 2, x: sb.left + sb.width, y: 0, w: W - sb.left - sb.width, h: H },
      { order: 3, x: 0, y: 0, w: W, h: sb.top }
    ].filter((r) => r.w > 0 && r.h > 0).sort((a, b) => b.w * b.h - a.w * a.h);
  }
  function clampPos(p, w, h2) {
    return { x: Math.max(0, Math.min(innerWidth - w, p.x)), y: Math.max(0, Math.min(innerHeight - h2, p.y)) };
  }
  function placeLauncher() {
    const w = launch.offsetWidth || 200, h2 = launch.offsetHeight || 24;
    let p = O.ui.launcher;
    if (!p) {
      const regs = freeRegions();
      const ordered = [0, 1, 2, 3].map((i) => regs.find((r3) => r3.order === i)).filter((r3) => !!r3);
      const r = ordered.find((x) => x.w >= w + 16 && x.h >= h2 + 8);
      p = r ? { x: r.x + 8, y: r.y + r.h - h2 - 8 } : { x: 8, y: innerHeight - h2 - 8 };
    }
    p = clampPos(p, w, h2);
    launch.style.left = p.x + "px";
    launch.style.top = p.y + "px";
  }
  function placeEmbedPanel(sel) {
    const w = (panel.offsetWidth || 360) * O.uik, h2 = (panel.offsetHeight || 300) * O.uik;
    let p = O.embedPos;
    if (!p) {
      const r = sel ? sel.getBoundingClientRect() : { left: innerWidth, right: innerWidth, top: 6 };
      let x = r.right + 12 * O.uik;
      if (x + w > innerWidth - 6) x = r.left - 12 * O.uik - w;
      if (x < 6) x = innerWidth - w - 6;
      p = { x, y: r.top };
    }
    panel.style.left = Math.max(0, Math.min(innerWidth - w, p.x)) + "px";
    panel.style.top = Math.max(0, Math.min(innerHeight - Math.min(h2, innerHeight), p.y)) + "px";
    panel.style.maxHeight = Math.max(160, (innerHeight - 12) / O.uik) + "px";
  }
  function placePanel(sel) {
    if (EMBED) {
      placeEmbedPanel(sel);
      return;
    }
    let w = 360;
    const h2 = Math.min(panel.offsetHeight || 300, innerHeight * 0.7);
    let p = O.ui.panel;
    if (!p) {
      const r = freeRegions().find((x) => x.w >= 280 && x.h >= 160);
      if (r) {
        w = Math.min(380, r.w - 12);
        p = { x: r.x + 6, y: r.y + 6 };
      } else p = { x: innerWidth - w - 6, y: 6 };
      panel.style.width = w + "px";
    }
    p = clampPos(p, w, Math.min(h2, 120));
    panel.style.left = p.x + "px";
    panel.style.top = p.y + "px";
    panel.style.maxHeight = Math.max(160, Math.min(innerHeight * 0.85, innerHeight - p.y - 6)) + "px";
  }

  // typed/runtime/records.ts
  var NUM = "-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)";
  var LEN = NUM + "px";
  var COLOR = /^(#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/deg]+\)|[a-z]{3,30})$/i;
  var CSS_PROPS = ["translate", "width", "height", "color", "background-color", "font-size", "font-weight", "opacity", "border-radius", "visibility", "display", "position", "left", "top"];
  var PROPS = {
    translate: new RegExp("^" + LEN + "(?: " + LEN + ")?$"),
    width: new RegExp("^(?:" + NUM + "(?:px|%)|auto)$"),
    height: new RegExp("^(?:" + NUM + "(?:px|%)|auto)$"),
    color: COLOR,
    "background-color": COLOR,
    "font-size": new RegExp("^" + NUM + "px$"),
    "font-weight": /^(?:[1-9]00|normal|bold|bolder|lighter)$/,
    opacity: /^(?:0|1|0?\.\d+|1\.0+)$/,
    "border-radius": new RegExp("^" + NUM + "(?:px|%)(?: " + NUM + "(?:px|%)){0,3}$"),
    visibility: /^(?:hidden|visible)$/,
    display: /^(?:none|inline-block)$/,
    position: /^relative$/,
    left: new RegExp("^" + LEN + "$"),
    top: new RegExp("^" + LEN + "$")
  };
  var ALIAS = { backgroundColor: "background-color", fontSize: "font-size", fontWeight: "font-weight", borderRadius: "border-radius" };
  var FORBIDDEN_VALUE = /url\(|expression|@import|[<>{};!\\"]|\/\*|[\x00-\x1f\x7f]/i;
  var FORBIDDEN_SELECTOR = /[{}<;@]|\/\*|[\x00-\x1f\x7f]/;
  var STATUS = ["pending", "requested", "rejected", "proposed", "applied"];
  var OPS = ["set", "insert"];
  var LIMITS = { records: 2e3, id: 200, path: 600, screen: 120, state: 160, stateKey: 300, value: 120, text: 2e3, note: 2e3, author: 80, date: 40, component: 120, props: 20, token: 120, template: 65536, templates: 1048576, tokens: 600 };
  var ID_RE = /^[A-Za-z0-9_.:\-[\]*]+$/;
  var INSERT_ID_RE = /^i-[0-9a-z]{6,40}$/;
  var COMPONENT_RE = /^[A-Za-z0-9_.:\-]{1,120}$/;
  var PROP_RE = /^[A-Za-z0-9_.\-]{1,40}$/;
  var TOKEN_GROUP = { color: "color", "background-color": "color", "font-size": "fontSize", "border-radius": "radius" };
  function isRecordObject(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }
  function own(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : void 0;
  }
  function fnv(s) {
    let h2 = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h2 ^= s.charCodeAt(i);
      h2 = Math.imul(h2, 16777619) >>> 0;
    }
    return ("0000000" + h2.toString(16)).slice(-8);
  }
  function recordId(target, state) {
    const t = isRecordObject(target) ? target : {};
    const id = own(t, "id"), index = own(t, "index"), path = own(t, "path");
    const key = id ? "id:" + String(id) + (index ? "#" + String(index) : "") : "path:" + (path ? String(path) : "");
    return "o-" + fnv(key + "|" + (state ? String(state) : "*"));
  }
  function str(v, max) {
    return typeof v === "string" && v.length <= max;
  }
  function componentIds(reg) {
    if (!reg) return null;
    if (reg instanceof Set) {
      const out2 = /* @__PURE__ */ new Set();
      reg.forEach((x) => {
        if (typeof x === "string") out2.add(x);
      });
      return out2;
    }
    const list2 = Array.isArray(reg) ? reg : isRecordObject(reg) && Array.isArray(reg["components"]) ? reg["components"] : [];
    const out = /* @__PURE__ */ new Set();
    for (const c of list2) {
      const id = typeof c === "string" ? c : isRecordObject(c) ? c["id"] : void 0;
      if (typeof id === "string") out.add(id);
    }
    return out;
  }
  function validateRecord(input, opts = {}) {
    const errors = [];
    if (!isRecordObject(input)) return { ok: false, errors: ["record is not an object"], record: null };
    const inp = input;
    const r = {};
    const op = own(inp, "op") === void 0 ? "set" : own(inp, "op");
    if (op !== "set" && op !== "insert") errors.push("op must be one of " + OPS.join(", "));
    const insert = op === "insert";
    if (insert) {
      r["op"] = "insert";
      const comp = own(inp, "component");
      if (!str(comp, LIMITS.component) || !COMPONENT_RE.test(comp)) errors.push("component must be a component ID");
      else {
        const known = componentIds(opts.components);
        if (known && !known.has(comp)) errors.push("component " + comp + " is not in the component registry");
        r["component"] = comp;
      }
      const index = own(inp, "index");
      if (index !== void 0 && index !== null) {
        if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 1e4) errors.push("index must be an integer from 0 to 10000");
        else r["index"] = index;
      }
      if (own(inp, "html") !== void 0 || own(inp, "template") !== void 0) errors.push("an insert record cannot carry HTML");
    }
    const t = own(inp, "target");
    const target = {};
    let hasTarget = false;
    if (!isRecordObject(t)) errors.push("target must be { id } or { path }");
    else {
      hasTarget = true;
      r["target"] = target;
      const id = own(t, "id"), index = own(t, "index"), path = own(t, "path");
      if (id !== void 0) {
        if (!str(id, LIMITS.id) || !ID_RE.test(id)) errors.push("target.id is not a valid element ID");
        else target.id = id;
      }
      if (index !== void 0) {
        if (typeof index !== "number" || !Number.isInteger(index) || index < 1 || index > 1e5) errors.push("target.index must be an integer >= 1");
        else target.index = index;
      }
      if (path !== void 0) {
        if (!str(path, LIMITS.path) || !path.trim() || FORBIDDEN_SELECTOR.test(path)) errors.push("target.path is not a safe CSS path");
        else target.path = path;
      }
      if (!target.id && !target.path) errors.push("target needs an id or a path");
      if (target.id && /\[\*\]/.test(target.id) && !target.path) errors.push("a repeated element ID ([*]) needs target.path");
    }
    const scope = [["screen", LIMITS.screen], ["state", LIMITS.state], ["stateKey", LIMITS.stateKey]];
    for (const [k, max] of scope) {
      const v = own(inp, k);
      if (v === void 0 || v === null) {
        r[k] = null;
        continue;
      }
      if (!str(v, max)) errors.push(k + " must be a string of " + max + " characters or less");
      else r[k] = v;
    }
    if (r["state"] && !r["stateKey"]) errors.push("a record scoped to a state needs stateKey");
    const sk = r["stateKey"];
    if (typeof sk === "string" && sk && FORBIDDEN_SELECTOR.test(sk)) errors.push("stateKey has a forbidden character");
    const css = {};
    r["css"] = css;
    const inCss = own(inp, "css") === void 0 ? {} : own(inp, "css");
    if (!isRecordObject(inCss)) errors.push("css must be an object");
    else {
      for (const k0 of Object.keys(inCss)) {
        const v = inCss[k0];
        const k = cssName(k0);
        if (!k) {
          errors.push("css." + k0 + " is not an allowed property");
          continue;
        }
        if (typeof v !== "string" && typeof v !== "number") {
          errors.push("css." + k0 + " must be a string");
          continue;
        }
        const s = String(v).trim();
        if (!s || s.length > LIMITS.value) {
          errors.push("css." + k0 + " is empty or too long");
          continue;
        }
        if (FORBIDDEN_VALUE.test(s)) {
          errors.push("css." + k0 + " has a forbidden text");
          continue;
        }
        if (!PROPS[k].test(s)) {
          errors.push("css." + k0 + ' value "' + s + '" has a wrong form');
          continue;
        }
        css[k] = s;
      }
    }
    const text2 = own(inp, "text");
    if (text2 !== void 0 && text2 !== null) {
      if (insert) {
        if (!isRecordObject(text2)) errors.push("text of an insert must be { <prop>: text }");
        else {
          const keys = Object.keys(text2);
          if (keys.length > LIMITS.props) errors.push("text has more than " + LIMITS.props + " props");
          const out = {};
          r["text"] = out;
          for (const k of keys.slice(0, LIMITS.props)) {
            const tv = text2[k];
            if (!PROP_RE.test(k)) errors.push("text." + k.slice(0, 40) + " is not a prop name");
            else if (!str(tv, LIMITS.text)) errors.push("text." + k + " must be a string of " + LIMITS.text + " characters or less");
            else out[k] = tv;
          }
        }
      } else if (!str(text2, LIMITS.text)) errors.push("text must be a string of " + LIMITS.text + " characters or less");
      else r["text"] = text2;
    }
    if (!insert && !Object.keys(css).length && r["text"] === void 0) errors.push("a record needs css or text");
    const tokens = own(inp, "tokens");
    if (tokens !== void 0 && tokens !== null) {
      if (!isRecordObject(tokens)) errors.push("tokens must be { <property>: <token name> }");
      else {
        const out = {};
        for (const k0 of Object.keys(tokens)) {
          const v = tokens[k0];
          const k = cssName(k0);
          if (!k || !isTokenProp(k)) errors.push("tokens." + k0.slice(0, 40) + " is not a token property");
          else if (!str(v, LIMITS.token) || !v || /[\x00-\x1f\x7f<>{}]/.test(v)) errors.push("tokens." + k0 + " is not a token name");
          else out[k] = v;
        }
        if (Object.keys(out).length) r["tokens"] = out;
      }
    }
    const off = own(inp, "offToken");
    if (off !== void 0 && off !== null) {
      if (typeof off !== "boolean") errors.push("offToken must be true or false");
      else if (off) r["offToken"] = true;
    }
    r["note"] = "";
    const note = own(inp, "note");
    if (note !== void 0 && note !== null) {
      if (!str(note, LIMITS.note)) errors.push("note is too long");
      else r["note"] = note;
    }
    r["author"] = "";
    const author = own(inp, "author");
    if (author !== void 0 && author !== null) {
      if (!str(author, LIMITS.author)) errors.push("author is too long");
      else r["author"] = author;
    }
    const date = own(inp, "date");
    r["date"] = typeof date === "string" && date.length <= LIMITS.date && !Number.isNaN(Date.parse(date)) ? date : (/* @__PURE__ */ new Date()).toISOString();
    const status = own(inp, "status") === void 0 ? "pending" : own(inp, "status");
    r["status"] = status;
    if (!isStatus(status)) errors.push("status must be one of " + STATUS.join(", "));
    const reason = own(inp, "reason");
    if (reason !== void 0 && reason !== null) {
      if (!str(reason, LIMITS.note)) errors.push("reason is too long");
      else if (reason) r["reason"] = reason;
    }
    const source = own(inp, "source");
    if (source !== void 0 && source !== null) {
      if (!isRecordObject(source) || Object.keys(source).length > 8) errors.push("source must be an object of up to 8 text fields");
      else {
        const out = {};
        r["source"] = out;
        for (const k of Object.keys(source)) {
          const v = source[k];
          if (!PROP_RE.test(k) || !(typeof v === "string" || typeof v === "number" || typeof v === "boolean") || String(v).length > 200) errors.push("source." + String(k).slice(0, 40) + " must be a short text");
          else out[k] = v;
        }
      }
    }
    if (hasTarget && !errors.length) {
      const id = own(inp, "id");
      if (insert) {
        if (id !== void 0 && (typeof id !== "string" || !INSERT_ID_RE.test(id))) errors.push('id of an insert must be "i-" and 6 to 40 lowercase letters or digits');
        else r["id"] = id !== void 0 ? id : "i-" + fnv(JSON.stringify([r["component"], r["target"], r["state"], r["index"], r["date"], r["author"]])) + fnv(String(Math.random()));
      } else {
        const want = recordId(target, r["state"]);
        if (opts.keepId && typeof id === "string" && /^[!-~]{1,200}$/.test(id)) r["id"] = id;
        else {
          if (id !== void 0 && id !== want) errors.push("id must be " + want + " (target and state scope)");
          r["id"] = want;
        }
      }
    }
    if (errors.length) return { ok: false, errors, record: null };
    return { ok: true, errors: [], record: r };
  }
  function cssName(k) {
    const a = Object.prototype.hasOwnProperty.call(ALIAS, k) ? ALIAS[k] : void 0;
    if (a) return a;
    return CSS_PROPS.indexOf(k) >= 0 ? k : null;
  }
  function isTokenProp(k) {
    return Object.prototype.hasOwnProperty.call(TOKEN_GROUP, k);
  }
  function isStatus(v) {
    return typeof v === "string" && STATUS.indexOf(v) >= 0;
  }

  // typed/runtime/overlay/store.ts
  var UNDO_MAX = 200;
  var QUEUE_MAX = 500;
  var KEEP = { keepId: true };
  function validList(v) {
    const out = [];
    if (Array.isArray(v)) for (const r of v.slice(0, 2e3)) {
      const x = validateRecord(r, KEEP);
      if (x.ok) out.push(x.record);
    }
    return out;
  }
  function validOp(v) {
    if (!isObj(v)) return null;
    const op = {};
    const up = get(v, "upsert"), rm = get(v, "remove");
    if (up !== void 0) {
      const l = validList(up);
      if (!Array.isArray(up) || l.length !== up.length) return null;
      op.upsert = l;
    }
    if (rm !== void 0) {
      if (!Array.isArray(rm) || !rm.every((x) => typeof x === "string" && x.length <= 200)) return null;
      op.remove = rm;
    }
    return op.upsert || op.remove ? op : null;
  }
  var cfgOvr = CFG.overrides ? validList(CFG.overrides.records) : [];
  var ST = {
    base: cfgOvr.slice(),
    queue: [],
    local: /* @__PURE__ */ new Map(),
    /** A record shown during a drag, not stored. */
    preview: null,
    undo: [],
    redo: [],
    lastPushed: ""
  };
  if (svc) {
    svc.ovrRev = CFG.overrides && CFG.overrides.revision !== null ? CFG.overrides.revision : 0;
    const q = load("ovrQueue", []);
    if (Array.isArray(q)) for (const x of q.slice(0, QUEUE_MAX)) {
      const op = validOp(x);
      if (op) ST.queue.push(op);
    }
  } else {
    const l = load("overrides", {});
    if (isRecordObject(l)) for (const id of Object.keys(l).slice(0, 2e3)) {
      const r = l[id];
      if (r === null) ST.local.set(id, null);
      else {
        const v = validateRecord(r, KEEP);
        if (v.ok && v.record.id === id) ST.local.set(id, v.record);
      }
    }
  }
  function saveLocal() {
    const o = {};
    ST.local.forEach((r, id) => {
      o[id] = r;
    });
    save("overrides", o);
  }
  function applyOp(list0, op) {
    let list2 = list0;
    for (const id of op.remove || []) list2 = list2.filter((r) => r.id !== id);
    for (const r of op.upsert || []) {
      const i = list2.findIndex((x) => x.id === r.id);
      if (i >= 0) list2[i] = r;
      else list2.push(r);
    }
    return list2;
  }
  function effective() {
    let list2 = ST.base.slice();
    if (svc) for (const op of ST.queue) list2 = applyOp(list2, op);
    else ST.local.forEach((r, id) => {
      list2 = applyOp(list2, r ? { upsert: [r] } : { remove: [id] });
    });
    if (ST.preview) list2 = applyOp(list2, { upsert: [ST.preview] });
    return list2;
  }
  function queued() {
    return ST.queue.length;
  }
  function setPreview(r) {
    ST.preview = r;
  }
  function previewRecord() {
    return ST.preview;
  }
  function pushOverrides(force = false) {
    const l = live();
    if (!l) return;
    const list2 = effective();
    const s = JSON.stringify(list2);
    if (!force && s === ST.lastPushed) return;
    ST.lastPushed = s;
    l.overrides.set(list2, svc ? svc.ovrRev : void 0);
    O.dirty = true;
  }
  function findRecord(id) {
    return effective().find((r) => r.id === id) || null;
  }
  recordHook.find = (id) => {
    const r = findRecord(id);
    return r && r.op === "insert" ? { component: r.component, screen: r.screen } : null;
  };
  function loadOverrides() {
    const s = svc;
    if (!s || s.ovrBusy) return Promise.resolve();
    s.lastOvrPoll = Date.now();
    return api("GET", "/overrides").then((j) => {
      const d = bodyOf(j);
      if (!s.ovrBusy && !ST.preview) {
        const recs = isObj(d) ? get(d, "records") : null;
        ST.base = Array.isArray(recs) ? validList(recs) : [];
        const r = revOf(j);
        if (r !== null) s.ovrRev = r;
        pushOverrides();
      }
      svcOk();
      O.panelDirty = true;
      return flushOverrides();
    }).catch((e) => {
      svcFail(e, "Overrides");
    });
  }
  function flushOverrides(tries = 0) {
    const s = svc;
    if (!s || s.ovrBusy || !ST.queue.length) return Promise.resolve();
    s.ovrBusy = true;
    const op = ST.queue[0];
    if (!op) {
      s.ovrBusy = false;
      return Promise.resolve();
    }
    const bodyOut = { expectedRevision: s.ovrRev };
    if (O.author) bodyOut["author"] = O.author;
    if (op.upsert) bodyOut["upsert"] = op.upsert;
    if (op.remove) bodyOut["remove"] = op.remove;
    return api("POST", "/overrides", bodyOut).then((j) => {
      const r = revOf(j);
      s.ovrRev = r !== null ? r : s.ovrRev + 1;
      ST.base = applyOp(ST.base.slice(), op);
      ST.queue.shift();
      save("ovrQueue", ST.queue);
      s.ovrBusy = false;
      svcOk();
      post({ tux: "changed", what: "overrides" });
      return flushOverrides();
    }, (e) => {
      s.ovrBusy = false;
      const st = statusOf(e);
      if (st === 409 && tries < 3) return api("GET", "/overrides").then((j) => {
        const d = bodyOf(j);
        const recs = isObj(d) ? get(d, "records") : null;
        if (Array.isArray(recs)) ST.base = validList(recs);
        const r = revOf(j);
        if (r !== null) s.ovrRev = r;
        return flushOverrides(tries + 1);
      });
      if (st >= 400 && st < 500 && st !== 409) {
        ST.queue.shift();
        save("ovrQueue", ST.queue);
        pushOverrides();
        toast("Override refused: " + (e instanceof Error ? e.message : String(e)));
      }
      svcFail(e, "Overrides");
      return void 0;
    });
  }
  function writeOp(op) {
    if (svc) {
      ST.queue.push(op);
      if (ST.queue.length > QUEUE_MAX) ST.queue.splice(1, ST.queue.length - QUEUE_MAX);
      save("ovrQueue", ST.queue);
      void flushOverrides();
    } else {
      for (const id of op.remove || []) {
        if (cfgOvr.some((r) => r.id === id)) ST.local.set(id, null);
        else ST.local.delete(id);
      }
      for (const r of op.upsert || []) ST.local.set(r.id, r);
      saveLocal();
      post({ tux: "changed", what: "overrides" });
    }
    pushOverrides();
  }
  function commitRecord(id, before, after0, fromUndo = false) {
    let after = after0;
    if (after && after.op !== "insert" && !Object.keys(after.css).length && typeof after.text !== "string") after = null;
    if (after) {
      const v = validateRecord(after, KEEP);
      if (!v.ok) {
        toast("Override not valid: " + v.errors.join("; "));
        pushOverrides(true);
        return;
      }
      after = v.record;
    }
    if (JSON.stringify(before) === JSON.stringify(after)) {
      pushOverrides(true);
      return;
    }
    writeOp(after ? { upsert: [after] } : { remove: [id] });
    if (!fromUndo) {
      ST.undo.push({ id, before, after });
      if (ST.undo.length > UNDO_MAX) ST.undo.shift();
      ST.redo = [];
    }
    O.panelDirty = true;
  }
  function undo() {
    const u = ST.undo.pop();
    if (!u) {
      toast("Nothing to undo");
      return;
    }
    ST.redo.push(u);
    commitRecord(u.id, u.after, u.before, true);
    toast("Undo");
  }
  function redo() {
    const u = ST.redo.pop();
    if (!u) {
      toast("Nothing to redo");
      return;
    }
    ST.undo.push(u);
    commitRecord(u.id, u.before, u.after, true);
    toast("Redo");
  }
  function importRecords(list2) {
    for (const r of validList(list2)) if (!findRecord(r.id)) ST.local.set(r.id, r);
    saveLocal();
    pushOverrides();
  }
  function reloadOverrides() {
    if (svc) void loadOverrides();
    else pushOverrides(true);
  }

  // typed/runtime/overlay/edit.ts
  var editHooks = {
    postSelected: () => void 0,
    pinnedEl: () => null,
    pinPath: (_p) => void 0,
    tick: () => void 0
  };
  function targetOf(el) {
    const hit = lookupId(el), path = autoPath(el) || "";
    if (hit) {
      const all = inStageList(hit.entry.selector);
      if (!/\[\*\]/.test(hit.entry.id) && all.length <= 1) return { id: hit.entry.id };
      return { id: hit.entry.id, index: all.indexOf(el) + 1, path };
    }
    return { path };
  }
  function scopeFor(target) {
    const l = live();
    const cur = l ? l.current() : null;
    const key = stateKey();
    const byState = O.ui.scope === "state" || O.ui.scope !== "all" && !(target.id && !target.index);
    return byState ? { state: cur && cur.state || "key:" + key, stateKey: key } : { state: null, stateKey: null };
  }
  function selRecordInfo() {
    const el = editHooks.pinnedEl();
    const l = live();
    if (!el || !l) return null;
    const iid = insId(el);
    if (iid) {
      const ir = findRecord(iid);
      return ir ? { el, target: ir.target, scope: { state: ir.state || null, stateKey: ir.stateKey || null }, id: iid, record: ir, inserted: true } : null;
    }
    const target = targetOf(el), scope = scopeFor(target);
    const id = l.recordId(target, scope.state);
    return { el, target, scope, id, record: findRecord(id), inserted: false };
  }
  function newRecord(info) {
    const l = live();
    const cur = l ? l.current() : null;
    const hit = lookupId(info.el);
    return {
      id: info.id,
      target: info.target,
      screen: cur && cur.screen || hit && hit.map.screen || null,
      state: info.scope.state,
      stateKey: info.scope.stateKey,
      css: {},
      note: "",
      author: O.author || "",
      date: (/* @__PURE__ */ new Date()).toISOString(),
      status: "pending"
    };
  }
  function tokenFields(rec) {
    if (!TOKENS) return;
    const t = {};
    let off = false;
    for (const p of Object.keys(TOKEN_PROP)) {
      const v = rec.css[p];
      const g = TOKEN_PROP[p];
      if (v === void 0 || !g) continue;
      const n = tokenOf(g, v);
      if (n) t[p] = n;
      else off = true;
    }
    if (Object.keys(t).length) rec.tokens = t;
    else delete rec.tokens;
    if (off) rec.offToken = true;
    else delete rec.offToken;
  }
  function changeSelection(mutate, opts) {
    const info = selRecordInfo();
    if (!info) {
      toast("Select an element first");
      return null;
    }
    const before = info.record ? clone(info.record) : null;
    const after = before ? clone(before) : newRecord(info);
    after.target = info.target;
    if (mutate(after) === false) return null;
    after.date = (/* @__PURE__ */ new Date()).toISOString();
    if (O.author) after.author = O.author;
    tokenFields(after);
    if (opts && opts.preview) {
      setPreview(after);
      pushOverrides();
      return after;
    }
    setPreview(null);
    commitRecord(info.id, before, after);
    editHooks.postSelected();
    return after;
  }
  function parseTranslate(v) {
    const m = /^(-?[\d.]+)px(?:\s+(-?[\d.]+)px)?/.exec(String(v || ""));
    return m ? [parseFloat(m[1] || "0"), m[2] ? parseFloat(m[2]) : 0] : [0, 0];
  }
  function baseTranslate(el, rec) {
    if (rec && rec.css.translate) return parseTranslate(rec.css.translate);
    const t = getComputedStyle(el).translate;
    return t && t !== "none" ? parseTranslate(t) : [0, 0];
  }
  function px(v) {
    return r2(v) + "px";
  }
  function boxable(el, rec) {
    if (!rec.css.display && getComputedStyle(el).display === "inline") rec.css.display = "inline-block";
  }
  function offsetMode(el, rec) {
    const c = rec ? rec.css : {};
    if (c.left !== void 0 || c.top !== void 0) return true;
    if (c.translate !== void 0 || c.display !== void 0) return false;
    return getComputedStyle(el).display === "inline";
  }
  function baseOffset(el, rec) {
    const c = rec ? rec.css : {};
    if (c.left !== void 0 || c.top !== void 0) return [parseFloat(c.left || "") || 0, parseFloat(c.top || "") || 0];
    const cs = getComputedStyle(el);
    return cs.position === "relative" ? [parseFloat(cs.left) || 0, parseFloat(cs.top) || 0] : [0, 0];
  }
  function setMove(rec, off, x, y) {
    if (off) {
      rec.css.position = "relative";
      rec.css.left = px(x);
      rec.css.top = px(y);
    } else rec.css.translate = px(x) + " " + px(y);
  }
  function snapAxis(edges, lines) {
    let best = null;
    for (const e of edges) for (const l of lines) {
      const d = l - e;
      if (Math.abs(d) <= SNAP && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: l };
    }
    return best;
  }
  function snapLines(el, sb) {
    const v = GRID ? GRID.v.slice() : [], h2 = GRID ? GRID.h.slice() : [];
    const p = el.parentElement;
    if (p) for (const s of Array.from(p.children)) {
      if (s === el) continue;
      const r = s.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      const d = designRect(s, sb);
      v.push(d[0], d[0] + d[2]);
      h2.push(d[1], d[1] + d[3]);
    }
    return { v, h: h2 };
  }
  function startEditDrag(e, handle) {
    const info = selRecordInfo();
    const sb = stageBox();
    if (!info || !sb) return;
    const el = info.el, r0 = designRect(el, sb), off = offsetMode(el, info.record), t0 = off ? baseOffset(el, info.record) : baseTranslate(el, info.record);
    const cs = getComputedStyle(el);
    const w0 = info.record && info.record.css.width ? parseFloat(info.record.css.width) : parseFloat(cs.width) || r0[2];
    const h0 = info.record && info.record.css.height ? parseFloat(info.record.css.height) : parseFloat(cs.height) || r0[3];
    const lines = snapLines(el, sb);
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    O.dragFn = (ev) => {
      let dx = (ev.clientX - x0) / sb.k, dy = (ev.clientY - y0) / sb.k;
      if (ev.type === "pointermove") {
        if (!moved && Math.abs(dx) + Math.abs(dy) < 2 / sb.k) return;
        moved = true;
        const free = ev.altKey;
        const hx = !handle || /[ew]/.test(handle), hy = !handle || /[ns]/.test(handle);
        const ex = !handle ? [r0[0] + dx, r0[0] + r0[2] + dx] : /w/.test(handle) ? [r0[0] + dx] : /e/.test(handle) ? [r0[0] + r0[2] + dx] : [];
        const ey = !handle ? [r0[1] + dy, r0[1] + r0[3] + dy] : /n/.test(handle) ? [r0[1] + dy] : /s/.test(handle) ? [r0[1] + r0[3] + dy] : [];
        O.snapGuides = [];
        if (!free) {
          const sx = hx ? snapAxis(ex, lines.v) : null, sy = hy ? snapAxis(ey, lines.h) : null;
          if (sx) {
            dx += sx.d;
            O.snapGuides.push({ axis: "v", at: sx.at });
          }
          if (sy) {
            dy += sy.d;
            O.snapGuides.push({ axis: "h", at: sy.at });
          }
        }
        if (!O.snapGuides.some((g) => g.axis === "v")) dx = Math.round(dx);
        if (!O.snapGuides.some((g) => g.axis === "h")) dy = Math.round(dy);
        changeSelection((rec) => {
          if (handle) boxable(el, rec);
          let tx = t0[0], ty = t0[1];
          if (!handle) {
            tx += dx;
            ty += dy;
          } else {
            if (/e/.test(handle)) rec.css.width = px(Math.max(1, w0 + dx));
            if (/w/.test(handle)) {
              rec.css.width = px(Math.max(1, w0 - dx));
              tx += dx;
            }
            if (/s/.test(handle)) rec.css.height = px(Math.max(1, h0 + dy));
            if (/n/.test(handle)) {
              rec.css.height = px(Math.max(1, h0 - dy));
              ty += dy;
            }
          }
          if (tx || ty || rec.css.translate || rec.css.left !== void 0) setMove(rec, off, tx, ty);
        }, { preview: true });
      } else if (ev.type === "pointerup") {
        O.dragFn = null;
        O.snapGuides = [];
        const p = previewRecord();
        if (moved && p) {
          const css = p.css;
          changeSelection((rec) => {
            rec.css = css;
          });
        } else {
          setPreview(null);
          pushOverrides();
        }
      }
    };
  }
  function nudge(dx, dy) {
    const info = selRecordInfo();
    if (!info) return;
    const off = offsetMode(info.el, info.record), t0 = off ? baseOffset(info.el, info.record) : baseTranslate(info.el, info.record);
    changeSelection((rec) => {
      setMove(rec, off, t0[0] + dx, t0[1] + dy);
    });
  }
  var textEdit = null;
  function textProps(info) {
    const l = live();
    if (!l || !info.inserted || !info.record || info.record.op !== "insert") return [];
    const comp = l.inserts.component(info.record.component);
    if (!comp) return [];
    const out = [];
    for (const p of comp.props) if (p.kind === "text") {
      const node = l.inserts.propNode(info.el, comp.id, p.name);
      if (node) out.push({ name: p.name, node });
    }
    return out;
  }
  function startTextEdit(hit) {
    const info = selRecordInfo();
    if (!info || !O.pin) return;
    let el = info.el;
    let prop = null;
    if (info.inserted) {
      const tp = textProps(info);
      if (!tp.length) {
        toast("This component has no text prop");
        return;
      }
      prop = tp.find((p) => !!hit && p.node.contains(hit)) || tp[0] || null;
      if (!prop) return;
      el = prop.node;
    } else if (el.childElementCount && !ownText(el)) {
      toast("This element has no text of its own: select the text element");
      return;
    }
    const r = el.getBoundingClientRect();
    textEdit = { path: O.pin.path, prop: prop ? prop.name : null };
    const rec = info.record;
    if (prop) {
      const t = rec && rec.op === "insert" && rec.text ? rec.text[prop.name] : void 0;
      textBox.value = typeof t === "string" ? t : ownText(el);
    } else textBox.value = rec && rec.op !== "insert" && typeof rec.text === "string" ? rec.text : ownText(el);
    textBox.style.left = r.left + "px";
    textBox.style.top = r.top + "px";
    textBox.style.width = Math.max(120 * O.uik, r.width) + "px";
    textBox.style.display = "";
    textBox.focus();
    textBox.select();
  }
  function endTextEdit(commit) {
    if (!textEdit) return;
    const v = textBox.value, prop = textEdit.prop;
    textEdit = null;
    textBox.style.display = "none";
    textBox.blur();
    if (commit) changeSelection((rec) => setRecordText(rec, v, prop));
  }
  function setRecordText(rec, v, prop0) {
    if (rec.op === "insert") {
      let prop = prop0;
      if (!prop) {
        const info = selRecordInfo();
        const tp = info ? textProps(info) : [];
        if (!tp[0]) return false;
        prop = tp[0].name;
      }
      const text2 = { ...rec.text || {} };
      if (v === null || v === void 0 || v === "") delete text2[prop];
      else text2[prop] = String(v);
      rec.text = text2;
      return;
    }
    if (v === null || v === void 0) delete rec.text;
    else rec.text = String(v);
  }
  function removeSelectionRecord() {
    const info = selRecordInfo();
    if (!info || !info.record) {
      toast("No override on this element in this scope");
      return;
    }
    commitRecord(info.id, clone(info.record), null);
    editHooks.postSelected();
  }
  var FIELDS = { color: "color", bg: "background-color", fs: "font-size", op: "opacity", rad: "border-radius", fsT: "font-size", radT: "border-radius" };
  function onEditField(name, val, checked) {
    const l = live();
    if (!l) return;
    if (name === "scope") {
      if (val === "auto" || val === "state" || val === "all") {
        O.ui.scope = val;
        save("ui", O.ui);
      }
      O.panelDirty = true;
      editHooks.postSelected();
      return;
    }
    if ((name === "fsT" || name === "radT") && !val) return;
    changeSelection((rec) => {
      if (name === "hid") {
        if (checked) rec.css.visibility = "hidden";
        else delete rec.css.visibility;
        return;
      }
      if (name === "note") {
        rec.note = String(val).slice(0, 2e3);
        return;
      }
      if (name === "txt") {
        if (rec.op === "insert") return false;
        if (val === "") delete rec.text;
        else rec.text = val;
        return;
      }
      if (name.indexOf("tp:") === 0) return setRecordText(rec, val, name.slice(3));
      const prop = Object.prototype.hasOwnProperty.call(FIELDS, name) ? FIELDS[name] : void 0;
      if (!prop) return false;
      let v = String(val).trim();
      if ((name === "fs" || name === "rad") && /^-?[\d.]+$/.test(v)) v += "px";
      if (!v) {
        delete rec.css[prop];
        return;
      }
      if (!l.overrides.validValue(prop, v)) {
        toast("Not a valid value for " + prop + ": " + v);
        O.panelDirty = true;
        return false;
      }
      rec.css[prop] = v;
    });
  }
  function applyPatch(patch) {
    if (typeof patch !== "object" || patch === null) return null;
    const p = patch;
    return changeSelection((rec) => {
      if (p.css && typeof p.css === "object") {
        const css = p.css;
        const out = rec.css;
        for (const k of Object.keys(css)) {
          const v = css[k];
          if (v === null) delete out[k];
          else out[k] = String(v);
        }
      }
      if (p.text !== void 0) {
        if (rec.op === "insert" && p.text && typeof p.text === "object") {
          const t = p.text;
          for (const k of Object.keys(t)) setRecordText(rec, t[k], k);
        } else setRecordText(rec, p.text, null);
      }
      if (p.note !== void 0) rec.note = String(p.note).slice(0, 2e3);
    });
  }
  function editKey(e, leave) {
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.code === "KeyZ" && !e.shiftKey) {
      undo();
      return true;
    }
    if (ctrl && (e.code === "KeyY" || e.code === "KeyZ" && e.shiftKey)) {
      redo();
      return true;
    }
    if (e.key === "Escape") {
      if (O.pin) editHooks.pinPath(null);
      else leave();
      return true;
    }
    const cur = editHooks.pinnedEl();
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && cur) {
      const st = stageEl();
      let next = null;
      if (e.key === "ArrowUp") {
        for (let a = cur.parentElement; a && a !== st; a = a.parentElement) if (lookupId(a)) {
          next = a;
          break;
        }
      } else {
        for (const x of Array.from(cur.querySelectorAll("*"))) if (lookupId(x)) {
          next = x;
          break;
        }
      }
      if (next) {
        editHooks.pinPath(autoPath(next));
        editHooks.postSelected();
      } else toast(e.key === "ArrowUp" ? "No mapped parent" : "No mapped child");
      return true;
    }
    const step2 = e.shiftKey ? GRID ? GRID.step : 8 : 1;
    const mv = { ArrowLeft: [-step2, 0], ArrowRight: [step2, 0], ArrowUp: [0, -step2], ArrowDown: [0, step2] };
    const m = Object.prototype.hasOwnProperty.call(mv, e.key) ? mv[e.key] : void 0;
    if (m && cur) {
      nudge(m[0], m[1]);
      return true;
    }
    if (e.key === "Enter" && cur) {
      startTextEdit();
      return true;
    }
    if (e.key === "Delete" && cur) {
      removeSelectionRecord();
      return true;
    }
    return !O.ui.inspect;
  }

  // typed/runtime/overlay/comments.ts
  var MAX_PENDING = 500;
  var localComments = asComments(load("comments", []));
  var srvComments = [];
  var pending = svc ? asComments(load("pending", [])) : [];
  var comments = localComments;
  svcHooks.pendingComments = () => pending.length;
  function allComments() {
    return comments;
  }
  function pendingCount() {
    return pending.length;
  }
  function cNum(c) {
    const n = c["n"];
    return typeof n === "number" && Number.isFinite(n) ? n : 0;
  }
  function cStr(c, k) {
    const v = c[k];
    return typeof v === "string" ? v : "";
  }
  function rebuildComments() {
    if (!svc) return;
    comments = srvComments.concat(pending.map((c) => ({ ...c, pending: true })));
  }
  rebuildComments();
  function flushPending() {
    const c = pending[0];
    if (!c) return Promise.resolve();
    return api("POST", "/feedback", { action: "add", comment: c, author: cStr(c, "author") || O.author }).then(() => {
      pending.shift();
      save("pending", pending);
      post({ tux: "changed", what: "feedback" });
      return flushPending();
    });
  }
  function pollFeedback() {
    const s = svc;
    if (!s || s.polling) return;
    s.polling = true;
    s.lastPoll = Date.now();
    flushPending().then(() => api("GET", "/feedback")).then((j) => {
      const d = bodyOf(j);
      const list2 = isObj(d) ? get(d, "comments") : d;
      srvComments = asComments(Array.isArray(list2) ? list2.filter(Boolean) : []);
      svcOk();
      rebuildComments();
      O.panelDirty = true;
    }).catch((e) => {
      svcFail(e, "Comments");
      rebuildComments();
    }).then(() => {
      s.polling = false;
    }, () => {
      s.polling = false;
    });
  }
  function commentAction(c, action) {
    if (!svc || c["pending"]) {
      if (svc) {
        const p = pending.find((x) => x["uid"] === c["uid"]);
        if (p) {
          if (action === "delete") pending.splice(pending.indexOf(p), 1);
          else p["status"] = action === "resolve" ? "done" : "open";
          save("pending", pending);
          rebuildComments();
        }
      }
      return;
    }
    const ref = cStr(c, "uid") || cStr(c, "id") || String(cNum(c));
    api("POST", "/feedback", { action, commentId: ref, author: O.author || "anonymous" }).then(() => {
      svcOk();
      post({ tux: "changed", what: "feedback" });
      pollFeedback();
    }).catch((e) => {
      svcFail(e, "Comment not changed");
      toast(errorText());
    });
  }
  function loadProvenance() {
    const s = svc;
    if (!s) return Promise.resolve();
    return api("GET", "/provenance").then((j) => {
      s.provRev = revOf(j);
      setProvenanceFrom(bodyOf(j));
      svcOk();
      O.panelDirty = true;
    }).catch((e) => {
      svcFail(e, "Provenance");
    });
  }
  function saveProvenance(target, value, note) {
    const s = svc;
    if (!s) return;
    if (!O.author) {
      toast("Write your name first");
      return;
    }
    api("POST", "/provenance", { expectedRevision: s.provRev, target, provenance: value, note: note || "", reviewer: O.author }).then(() => {
      toast("Provenance saved");
      post({ tux: "changed", what: "provenance" });
      return loadProvenance();
    }).catch((e) => {
      if (statusOf(e) === 409) {
        toast("Provenance changed on the server. It is read again: check, then save again.");
        void loadProvenance();
      } else {
        svcFail(e, "Provenance not saved");
        toast(errorText());
      }
    });
  }
  function nextN() {
    return comments.reduce((m, c) => Math.max(m, cNum(c)), 0) + 1;
  }
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function addCommentRecord(c) {
    if (svc) {
      pending.push(c);
      if (pending.length > MAX_PENDING) pending.splice(0, pending.length - MAX_PENDING);
      save("pending", pending);
      rebuildComments();
      pollFeedback();
    } else {
      localComments.push(c);
      save("comments", localComments);
    }
  }
  function newComment(fields, text2) {
    return {
      n: nextN(),
      elementId: fields.elementId,
      idSource: fields.idSource,
      selector: fields.selector,
      stateKey: fields.stateKey,
      rect: fields.rect,
      viewport: [innerWidth, innerHeight],
      text: text2,
      status: "open",
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      author: O.author,
      uid: uid()
    };
  }
  function feedbackDoc() {
    const doc = {
      format: "turboux-feedback",
      version: 1,
      project: PROJECT.id || null,
      build: CFG.build === null ? {} : CFG.build,
      author: O.author || "anonymous",
      exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
      comments: comments.map((c) => {
        const x = { ...c };
        delete x["pending"];
        return x;
      })
    };
    if (!svc) doc["overrides"] = json(effective());
    return doc;
  }
  function exportComments(rootEl) {
    const doc = feedbackDoc();
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = (PROJECT.id || "page") + "-feedback-" + (O.author || "anonymous").replace(/[^\w-]+/g, "_") + "-" + String(doc["exportedAt"]).slice(0, 10) + ".json";
    rootEl.appendChild(a);
    a.click();
    a.remove();
    const href = a.href;
    window.setTimeout(() => {
      URL.revokeObjectURL(href);
    }, 5e3);
  }
  function mergeComments(doc) {
    if (!isObj(doc) || doc["format"] !== "turboux-feedback" || doc["version"] !== 1 || !Array.isArray(doc["comments"])) throw new Error("not a turboux-feedback v1 file");
    const project = doc["project"];
    if (typeof project === "string" && project && PROJECT.id && project !== PROJECT.id && !confirm('This file is for project "' + project + '", not "' + PROJECT.id + '". Import anyway?')) return 0;
    const sig2 = (c) => cStr(c, "uid") || [cStr(c, "author"), cStr(c, "createdAt"), cStr(c, "text")].join("|");
    const have = new Set(comments.map(sig2));
    let added = 0;
    const docAuthor = typeof doc["author"] === "string" ? doc["author"] : "";
    for (const c of asComments(doc["comments"])) {
      const cc = { ...json(c), author: cStr(c, "author") || docAuthor };
      if (have.has(sig2(cc))) continue;
      if (comments.some((x) => cNum(x) === cNum(cc)) || !cNum(cc)) cc["n"] = nextN();
      if (svc) {
        pending.push(cc);
        rebuildComments();
      } else {
        localComments.push(cc);
        comments = localComments;
      }
      have.add(sig2(cc));
      added++;
    }
    if (svc) {
      save("pending", pending);
      pollFeedback();
    } else save("comments", localComments);
    if (!svc && Array.isArray(doc["overrides"])) importRecords(doc["overrides"]);
    return added;
  }
  function findComment(ref) {
    return comments.find((c) => String(cStr(c, "uid") || cNum(c)) === String(ref) || String(cNum(c)) === String(ref));
  }
  function commentEl(c) {
    const sel = cStr(c, "selector");
    const el = sel ? resolve(sel) : null;
    if (el) return el;
    const id = cStr(c, "elementId");
    if (c["idSource"] === "map" && !/\[\*\]/.test(id)) {
      for (const m of activeMaps()) for (const e of m.elements) {
        if (e.id === id) {
          const st = stageEl();
          const x = query(e.selector);
          if (x && st && st.contains(x)) return x;
        }
      }
    }
    return null;
  }
  function commentChange(c, a) {
    if (svc) {
      commentAction(c, a === "del" ? "delete" : c["status"] === "done" ? "reopen" : "resolve");
      return;
    }
    if (a === "status") c["status"] = c["status"] === "done" ? "open" : "done";
    if (a === "del") {
      const i = localComments.indexOf(c);
      if (i >= 0) localComments.splice(i, 1);
    }
    save("comments", localComments);
  }
  function setAuthor(name, store) {
    O.author = name;
    if (store && !EMBED) save("author", O.author);
  }

  // typed/runtime/overlay/features.ts
  var featureHooks = {
    sync: () => void 0,
    pinPath: (_p) => void 0,
    postSelected: () => void 0
  };
  var concept = null;
  var conceptHost = null;
  var conceptImg = null;
  var CONCEPT_PREFIX = "/live/";
  function setConcept(m) {
    if (m.url === null) {
      concept = null;
      if (conceptHost && conceptHost.parentNode) conceptHost.parentNode.removeChild(conceptHost);
      conceptHost = conceptImg = null;
      post({ tux: "concept", ok: true, url: null });
      featureHooks.sync();
      return;
    }
    let u = null;
    try {
      u = new URL(m.url, location.origin);
    } catch {
      u = null;
    }
    if (!u || u.origin !== location.origin || u.pathname.indexOf(CONCEPT_PREFIX) !== 0 || u.username || u.password) {
      post({ tux: "concept", ok: false, error: "the URL must be same-origin, under /live/" });
      return;
    }
    const op = m.opacity === null || !Number.isFinite(m.opacity) ? 0.5 : m.opacity;
    concept = { url: u.href, opacity: Math.max(0, Math.min(1, op)), blend: m.blend };
    if (!conceptHost || !conceptImg) {
      conceptHost = document.createElement("tux-concept");
      const sr = typeof conceptHost.attachShadow === "function" ? conceptHost.attachShadow({ mode: "open" }) : conceptHost;
      conceptImg = document.createElement("img");
      conceptImg.alt = "";
      conceptImg.setAttribute("style", "display:block;width:100%;height:100%;object-fit:fill;pointer-events:none");
      sr.appendChild(conceptImg);
      (document.documentElement || document.body).appendChild(conceptHost);
    }
    if (conceptImg.getAttribute("src") !== concept.url) conceptImg.src = concept.url;
    conceptHost.setAttribute("style", "position:fixed;left:0;top:0;width:0;height:0;z-index:2147482990;pointer-events:none;contain:strict;opacity:" + concept.opacity + ";mix-blend-mode:" + concept.blend);
    placeConcept(stageBox());
    post({ tux: "concept", ok: true, url: concept.url, opacity: concept.opacity, blend: concept.blend });
    featureHooks.sync();
  }
  function placeConcept(sb) {
    if (!conceptHost || !sb) return;
    const s = conceptHost.style;
    s.left = r2(sb.left) + "px";
    s.top = r2(sb.top) + "px";
    s.width = r2(sb.width) + "px";
    s.height = r2(sb.height) + "px";
  }
  function showConcept(on) {
    if (conceptHost) conceptHost.style.display = on ? "" : "none";
  }
  var VOID_TAGS = /^(img|input|br|hr|video|audio|canvas|iframe|source|track|area|textarea|select|option|button|svg|path|use|image|wbr)$/i;
  function newInsertId() {
    const s = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    return "i-" + s.replace(/[^0-9a-z]/g, "").slice(0, 24);
  }
  function insertComponent(cid, at) {
    const l = live(), sb = stageBox(), st = stageEl();
    const done = (ok, extra) => {
      const m = { tux: "inserted", component: cid, ok };
      if (extra.id !== void 0) m.id = extra.id;
      if (extra.error !== void 0) m.error = extra.error;
      post(m);
    };
    if (!l || !sb || !st) {
      done(false, { error: "no live bridge or no stage" });
      return null;
    }
    if (!l.inserts.component(cid)) {
      toast("Unknown component: " + cid);
      done(false, { error: "unknown component" });
      return null;
    }
    O.tickId++;
    const center = !at;
    const pt = at ? at : [DESIGN_W / 2, DESIGN_H / 2];
    const cx = sb.left + pt[0] * sb.k, cy = sb.top + pt[1] * sb.k;
    const hit = document.elementFromPoint(cx, cy);
    let parent = st;
    for (let cur = hit; cur && cur !== st && st.contains(cur); cur = cur.parentElement) {
      if (insRoot(cur)) continue;
      if (!VOID_TAGS.test(cur.localName) && cur.childElementCount > 0 && lookupId(cur)) {
        parent = cur;
        break;
      }
    }
    const target = parent === st ? { path: STAGE_SEL } : targetOf(parent);
    const scope = scopeFor(target), cur0 = l.current();
    const rec = {
      id: newInsertId(),
      op: "insert",
      component: cid,
      target,
      index: parent.children.length,
      screen: cur0.screen || null,
      state: scope.state,
      stateKey: scope.stateKey,
      css: {},
      text: {},
      note: "",
      author: O.author || "",
      date: (/* @__PURE__ */ new Date()).toISOString(),
      status: "pending"
    };
    setPreview(rec);
    pushOverrides();
    const node = l.inserts.node(rec.id);
    if (!node) {
      setPreview(null);
      pushOverrides();
      toast("The component could not be inserted here");
      done(false, { error: "not inserted" });
      return null;
    }
    const r = designRect(node, sb);
    const dx = center ? pt[0] - (r[0] + r[2] / 2) : pt[0] - r[0], dy = center ? pt[1] - (r[1] + r[3] / 2) : pt[1] - r[1];
    if (Math.round(dx) || Math.round(dy)) rec.css.translate = px(Math.round(dx)) + " " + px(Math.round(dy));
    setPreview(null);
    commitRecord(rec.id, null, rec);
    featureHooks.pinPath(autoPath(l.inserts.node(rec.id) || node));
    featureHooks.postSelected();
    done(true, { id: rec.id });
    return rec.id;
  }
  function treeNodes() {
    O.tickId++;
    const st = stageEl(), sb = stageBox();
    if (!st || !sb) return [];
    const owner = /* @__PURE__ */ new Map(), lists = /* @__PURE__ */ new Map();
    for (const m of activeMaps()) for (const e of m.elements) {
      const found = inStageList(e.selector);
      lists.set(e, found);
      for (const el of found) if (!owner.has(el)) owner.set(el, { entry: e, map: m });
    }
    const out = [], stack = [];
    for (const el of Array.from(st.querySelectorAll("*"))) {
      const iid = insId(el), hit = iid ? null : owner.get(el);
      if (!iid && !hit) continue;
      if (!iid && insRoot(el)) continue;
      const rc = el.getBoundingClientRect();
      if (!rc.width && !rc.height) continue;
      while (stack.length) {
        const top = stack[stack.length - 1];
        if (top && top.contains(el)) break;
        stack.pop();
      }
      const n = { id: iid || (hit ? hit.entry.id : ""), index: null, path: autoPath(el), component: null, rect: designRect(el, sb), depth: stack.length, inserted: iid || null };
      if (iid) {
        const ir = findRecord(iid);
        n.component = ir && ir.op === "insert" ? ir.component : null;
      } else if (hit) {
        n.component = hit.entry.component || null;
        if (/\[\*\]/.test(hit.entry.id)) n.index = (lists.get(hit.entry) || []).indexOf(el) + 1;
      }
      stack.push(el);
      out.push(n);
    }
    return out;
  }
  var tree = { watch: false, sig: "", timer: 0, obs: null };
  function postTree(force) {
    tree.timer = 0;
    const nodes = treeNodes();
    const s = JSON.stringify(nodes.map((n) => [n.id, n.index, n.depth, n.inserted]));
    if (!force && s === tree.sig) return;
    tree.sig = s;
    const l = live();
    const cur = l ? l.current() : null;
    post({ tux: "tree", nodes, screen: cur && cur.screen || null, state: cur && cur.state || null, key: stateKey() });
  }
  function watchTree(on) {
    tree.watch = on;
    if (on && !tree.obs && typeof MutationObserver === "function") {
      const st = stageEl();
      if (!st) return;
      tree.obs = new MutationObserver(() => {
        if (!tree.timer) tree.timer = window.setTimeout(() => {
          O.tickId++;
          postTree(false);
        }, 300);
      });
      tree.obs.observe(st, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
    } else if (!on && tree.obs) {
      tree.obs.disconnect();
      tree.obs = null;
      clearTimeout(tree.timer);
      tree.timer = 0;
    }
  }
  function stopTree() {
    const was = !!tree.obs;
    if (tree.obs) {
      tree.obs.disconnect();
      tree.obs = null;
    }
    if (tree.timer) {
      clearTimeout(tree.timer);
      tree.timer = 0;
    }
    return was;
  }
  function treeHeld() {
    return (tree.obs ? 1 : 0) + (tree.timer ? 1 : 0);
  }

  // typed/runtime/overlay/view.ts
  function anyOn() {
    const u = O.ui;
    return u.inspect || u.comments || u.ai || u.grid || u.edit || !!O.pin || !!concept;
  }
  function picks() {
    return O.ui.inspect || O.ui.edit || EMBED && O.ui.comments;
  }
  function pinnedEl() {
    return O.pin && O.pin.stateKey === stateKey() ? resolve(O.pin.path) : null;
  }
  function panelVisible() {
    return !O.ui.hidden && (EMBED ? O.ui.edit && !!pinnedEl() : O.ui.open);
  }
  function isInteractive(el, cs, pcs) {
    const sel = PROJECT.interactive;
    if (sel) return matches(el, sel);
    for (const a of Array.from(el.attributes)) if (a.name.indexOf("data-") === 0 && a.name.indexOf("data-tux") !== 0) return true;
    return cs.cursor === "pointer" && (!pcs || pcs.cursor !== "pointer");
  }
  function visibleIn(r, sb) {
    return r.width >= 1 && r.height >= 1 && r.right > sb.left && r.bottom > sb.top && r.left < sb.left + sb.width && r.top < sb.top + sb.height;
  }
  function doScan() {
    const sb = stageBox();
    const key = stateKey();
    const res = { key, ai: [], counts: {}, cov: { total: 0, mapped: 0 } };
    if (!sb) return res;
    const wantAi = O.ui.ai;
    for (const el of Array.from(sb.el.querySelectorAll("*"))) {
      const r = el.getBoundingClientRect();
      if (!visibleIn(r, sb)) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") continue;
      if (wantAi) {
        const p = provOf(el, cs);
        if (p) {
          res.counts[p.value] = (res.counts[p.value] || 0) + 1;
          if (p.value === "ai-placeholder" || p.value === "unknown" || p.value === "ai-accepted") res.ai.push({ el, prov: p });
        }
      }
      if (isInteractive(el, cs, el.parentElement ? getComputedStyle(el.parentElement) : null)) {
        res.cov.total++;
        if (lookupId(el)) res.cov.mapped++;
      }
    }
    return res;
  }
  function box(r, cls, label) {
    return h(
      "div",
      { class: "box " + cls, style: "left:" + r.left + "px;top:" + r.top + "px;width:" + r.width + "px;height:" + r.height + "px" },
      label ? h("div", { class: "lb" }, label) : null
    );
  }
  var AI_LABEL = { "ai-placeholder": "AI placeholder", unknown: "provenance unknown", "ai-accepted": "AI accepted" };
  function gridNodes(sb) {
    if (!GRID) return [];
    const out = [];
    for (const x of GRID.v) out.push(h("div", { class: "gl v", style: "left:" + r2(sb.left + x * sb.k) + "px;top:" + r2(sb.top) + "px;height:" + r2(sb.height) + "px" }));
    for (const y of GRID.h) out.push(h("div", { class: "gl h", style: "left:" + r2(sb.left) + "px;top:" + r2(sb.top + y * sb.k) + "px;width:" + r2(sb.width) + "px" }));
    return out;
  }
  var HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
  function editNodes(sb, el) {
    const r = el.getBoundingClientRect();
    const info = selRecordInfo();
    const out = [box(r, "sel", (info && info.record ? "override " : "") + idInfo(el).id)];
    for (const k of HANDLES) {
      const x = /w/.test(k) ? r.left : /e/.test(k) ? r.right : r.left + r.width / 2;
      const y = /n/.test(k) ? r.top : /s/.test(k) ? r.bottom : r.top + r.height / 2;
      out.push(h("div", { class: "hd", "data-h": k, style: "left:" + r2(x) + "px;top:" + r2(y) + "px;cursor:" + k + "-resize" }));
    }
    for (const g of O.snapGuides) {
      out.push(g.axis === "v" ? h("div", { class: "sg v", style: "left:" + r2(sb.left + g.at * sb.k) + "px;top:" + r2(sb.top) + "px;height:" + r2(sb.height) + "px" }) : h("div", { class: "sg h", style: "left:" + r2(sb.left) + "px;top:" + r2(sb.top + g.at * sb.k) + "px;width:" + r2(sb.width) + "px" }));
    }
    return out;
  }
  function ghostNodes(sb) {
    const l = live();
    if (!l) return [];
    const out = [];
    for (const r of effective()) {
      if (r.status !== "proposed") continue;
      const els = l.overrides.elements(r.op === "insert" ? { target: r.target, state: r.state, stateKey: r.stateKey } : r);
      const el = els[0];
      if (!el) continue;
      const b = el.getBoundingClientRect();
      let x = b.left, y = b.top, w = b.width, hh = b.height, label;
      if (r.op === "insert") label = "proposed: insert " + r.component + " here";
      else {
        const c = r.css;
        const t = c.translate ? parseTranslate(c.translate) : [parseFloat(c.left || "") || 0, parseFloat(c.top || "") || 0];
        x += (t[0] || 0) * sb.k;
        y += (t[1] || 0) * sb.k;
        if (/px$/.test(c.width || "")) w = parseFloat(c.width || "") * sb.k;
        if (/px$/.test(c.height || "")) hh = parseFloat(c.height || "") * sb.k;
        const keys = Object.keys(c);
        label = "proposed: " + keys.join(", ") + (typeof r.text === "string" ? (keys.length ? ", " : "") + 'text "' + r.text.slice(0, 30) + '"' : "");
      }
      const src = r.source && r.source["concept"] !== void 0 ? " (concept " + String(r.source["concept"]) + ")" : "";
      out.push(box({ left: r2(x), top: r2(y), width: r2(w), height: r2(hh) }, "ghost", label + src));
      out.push(h(
        "div",
        { class: "gact", style: "left:" + r2(x) + "px;top:" + r2(y + hh + 2) + "px" },
        h("button", { "data-g": "accept", "data-id": r.id }, "Accept"),
        h("button", { "data-g": "drop", "data-id": r.id }, "Drop")
      ));
    }
    return out;
  }
  function tick() {
    O.tickId++;
    if (!anyOn() || O.ui.hidden) {
      renderPanel();
      return;
    }
    const sb = stageBox();
    const key = stateKey();
    const now = Date.now();
    if (svc && !EMBED && O.ui.comments && now - svc.lastPoll > POLL_MS) pollFeedback();
    if (svc && !EMBED && O.ui.edit && !O.dragFn && now - svc.lastOvrPoll > POLL_MS) void loadOverrides();
    if (O.dirty && now - O.lastScan > SCAN_MS || !O.scan || O.scan.key !== key || O.scan.wantAi !== O.ui.ai) {
      O.scan = doScan();
      O.scan.wantAi = O.ui.ai;
      O.lastScan = now;
      O.dirty = false;
    }
    const scan = O.scan;
    gridLayer.set(sb && O.ui.grid && GRID ? gridNodes(sb) : []);
    const boxes = [];
    if (sb && O.ui.ai) {
      for (const a of scan.ai) {
        if (a.prov.value === "ai-accepted" && !O.ui.aiAccepted) continue;
        if (!a.el.isConnected) continue;
        const r = a.el.getBoundingClientRect();
        if (!visibleIn(r, sb)) continue;
        boxes.push(box(r, a.prov.value, r.width > 36 ? (AI_LABEL[a.prov.value] || a.prov.value) + (a.prov.rule.standsFor ? ": " + a.prov.rule.standsFor : "") : ""));
      }
    }
    let tipNodes = null;
    if (sb && picks() && O.hoverPath && !O.dragFn) {
      const he = resolve(O.hoverPath);
      if (he) {
        boxes.push(box(he.getBoundingClientRect(), "", ""));
        const d = idInfo(he);
        const rc = designRect(he, sb);
        tipNodes = [h("b", null, d.id), d.index ? " (" + d.index + "/" + d.count + ")" : "", "\xA0" + rc[0] + ", " + rc[1] + ", " + rc[2] + " x " + rc[3]];
        const tx = Math.min(O.pointer.x + 14 * O.uik, innerWidth - 370 * O.uik), ty = O.pointer.y + 18 * O.uik > innerHeight - 30 * O.uik ? O.pointer.y - 28 * O.uik : O.pointer.y + 18 * O.uik;
        tip.style.left = Math.max(0, tx) + "px";
        tip.style.top = ty + "px";
      }
    }
    if (tipNodes) {
      tipLayer.set(tipNodes);
      tip.style.display = "";
    } else tip.style.display = "none";
    const pe = pinnedEl();
    if (sb && pe && !O.ui.edit) boxes.push(box(pe.getBoundingClientRect(), "pin", "pinned"));
    layer.set(boxes);
    editLayer.set(sb && pe && O.ui.edit ? editNodes(sb, pe) : []);
    ghostLayer.set(sb && O.ui.edit ? ghostNodes(sb) : []);
    if (concept) placeConcept(sb);
    const marks = [];
    if (sb && O.ui.comments) {
      for (const c of allComments()) {
        if (c["stateKey"] !== key) continue;
        const el = commentEl(c);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (!visibleIn(r, sb)) continue;
        marks.push(h("div", { class: "mk " + (c["status"] === "done" ? "done" : ""), style: "left:" + Math.max(r.left, 10) + "px;top:" + Math.max(r.top, 10) + "px" }, String(cNum(c))));
      }
    }
    markLayer.set(marks);
    renderPanel();
  }
  function clearLayers() {
    layer.clear();
    markLayer.clear();
    gridLayer.clear();
    editLayer.clear();
    ghostLayer.clear();
    tip.style.display = "none";
  }
  function renderLauncher() {
    const u = O.ui;
    launchLayer.set([
      h("div", { class: "grip", title: "Drag" }),
      h("button", { "data-k": "inspect", class: u.inspect ? "on" : "", title: "Inspect (Alt+Shift+I)" }, "Inspect"),
      h("button", { "data-k": "comments", class: "c " + (u.comments ? "on" : ""), title: "Comments (Alt+Shift+C)" }, "Comments"),
      h("button", { "data-k": "ai", class: "a " + (u.ai ? "on" : ""), title: "AI content (Alt+Shift+A)" }, "AI"),
      GRID ? h("button", { "data-k": "grid", class: u.grid ? "on" : "", title: "Grid (Alt+Shift+G)" }, "Grid") : null,
      h("button", { "data-k": "edit", class: "e " + (u.edit ? "on" : ""), title: "Edit (Alt+Shift+E)" }, "Edit"),
      h("button", { "data-k": "open", class: u.open ? "on" : "", title: "Panel (Alt+Shift+P)" }, "\u2630")
    ]);
    placeLauncher();
  }
  function kv(rows) {
    const kids = [];
    for (const r of rows) {
      if (!r) continue;
      kids.push(h("div", null, r[0]), h("div", r[2] ? { class: r[2] } : null, r[1]));
    }
    return h("div", { class: "kv" }, kids);
  }
  var PROV_VALUES = ["game", "authored", "ai-placeholder", "ai-accepted", "unknown"];
  function provTarget(el, prov2) {
    if (prov2 && prov2.rule) return prov2.rule.match ? { match: prov2.rule.match } : { selector: prov2.rule.selector };
    const hit = lookupId(el);
    return { selector: hit && !/\[\*\]/.test(hit.entry.id) ? hit.entry.selector : autoPath(el) };
  }
  function editSection(el) {
    const info = selRecordInfo();
    if (!info) return [];
    const rec = info.record || { css: {} };
    const cs = getComputedStyle(el);
    const f = (name, label, val, ph) => [h("div", null, label), h("input", { "data-e": name, value: val || "", placeholder: ph || "" })];
    const out = [];
    const comp = info.record && info.record.op === "insert" ? info.record.component : "";
    out.push(h("div", { class: "sec" }, info.inserted ? "Inserted component " + comp : "Edit (override request)"));
    const t = info.target;
    out.push(h(
      "div",
      { class: "muted" },
      (info.inserted ? "Parent" : "Target") + ": ",
      h("span", { class: "id" }, t.id ? t.id + (t.index ? " #" + t.index : "") : shortPath(t.path)),
      info.record ? " - record " + info.id + (rec.status && rec.status !== "pending" ? " (" + rec.status + ")" : "") : " - no record yet"
    ));
    if (rec.offToken) out.push(h("div", { class: "off" }, "A value is not a token of the project (off-token)."));
    const tokFor = (group, field, cur) => {
      const list2 = TOKENS ? TOKENS[group] : [];
      if (!list2.length) return null;
      const curName = tokenOf(group, cur);
      if (group === "color") return h("div", { class: "sw" }, list2.map((tk) => h(
        "button",
        { class: "tk" + (tk.name === curName ? " on" : ""), "data-tk": field, "data-v": tk.value, title: tk.name + " " + tk.value },
        h("i", { style: "background:" + tk.value }),
        tk.name
      )));
      return h(
        "select",
        { "data-e": field + "T" },
        h("option", { value: "" }, curName || "token..."),
        list2.map((tk) => h("option", { value: tk.value, selected: tk.name === curName }, tk.name + " - " + tk.value))
      );
    };
    const ft = (name, label, group, val, ph) => {
      const tk = tokFor(group, name, val || ph);
      return tk ? [h("div", null, label), h("div", null, tk, h("input", { "data-e": name, value: val || "", placeholder: (ph || "") + " (free value)" }))] : f(name, label, val, ph);
    };
    let textRows = [];
    if (info.inserted) {
      const text2 = info.record && info.record.op === "insert" ? info.record.text || {} : {};
      for (const p of textProps(info)) textRows = textRows.concat(f("tp:" + p.name, p.name, typeof text2[p.name] === "string" ? text2[p.name] : "", ownText(p.node).slice(0, 60)));
    } else {
      const tx = info.record && info.record.op !== "insert" && typeof info.record.text === "string" ? info.record.text : "";
      textRows = f("txt", "text", tx, ownText(el).slice(0, 60) || "double-click the element");
    }
    const c = rec.css;
    const moveText = c.translate || (c.left !== void 0 ? "left " + c.left + ", top " + (c.top || "0px") : "");
    const scope = O.ui.scope;
    out.push(h(
      "div",
      { class: "eg" },
      info.inserted ? null : [h("div", null, "scope"), h(
        "select",
        { "data-e": "scope" },
        h("option", { value: "auto", selected: scope === "auto" }, "auto (" + (info.scope.state ? "this state" : "all states") + ")"),
        h("option", { value: "state", selected: scope === "state" }, "this state only"),
        h("option", { value: "all", selected: scope === "all" }, "all states")
      )],
      h("div", null, "move"),
      h("div", { class: "muted" }, moveText || "drag, arrows (Shift = " + (GRID ? GRID.step : 8) + " px)"),
      h("div", null, "size"),
      h("div", { class: "muted" }, (c.width || "-") + " x " + (c.height || "-") + " (handles)"),
      textRows,
      ft("color", "color", "color", c.color, cs.color),
      ft("bg", "background", "color", c["background-color"], cs.backgroundColor),
      ft("fs", "font size", "fontSize", c["font-size"], cs.fontSize),
      f("op", "opacity", c.opacity, cs.opacity),
      ft("rad", "radius", "radius", c["border-radius"], cs.borderRadius),
      h("div", null, "hidden"),
      h("label", null, h("input", { type: "checkbox", "data-e": "hid", checked: c.visibility === "hidden" }), " hide (keeps its place)")
    ));
    out.push(h("textarea", { "data-e": "note", placeholder: "Note for the source change" }, rec.note || ""));
    out.push(h(
      "div",
      { class: "row" },
      h("button", { class: "btn", "data-a": "ovr-remove" }, "Remove override"),
      h("button", { class: "btn", "data-a": "undo" }, "Undo"),
      h("button", { class: "btn", "data-a": "redo" }, "Redo"),
      h("span", { class: "muted" }, effective().length + " record(s)" + (svc ? queued() ? ", " + queued() + " not sent" : ", on the server" : ", in this browser"))
    ));
    return out;
  }
  function renderPanel() {
    const vis = panelVisible();
    if (panel.style.display !== (vis ? "" : "none")) {
      panel.style.display = vis ? "" : "none";
      O.panelDirty = true;
    }
    if (!vis) return;
    if (EMBED) {
      renderEmbedPanel();
      return;
    }
    const key = stateKey();
    const out = [];
    const err = errorText();
    if (err) out.push(h("div", { class: "err" }, err));
    const scan = O.scan;
    if (scan && anyOn()) {
      out.push(h("div", { class: "muted" }, "State ", h("span", { class: "id" }, key)));
      out.push(h("div", null, "Coverage: ", h("b", null, String(scan.cov.mapped)), " / " + scan.cov.total + " interactive elements have a mapped ID (" + (scan.cov.total - scan.cov.mapped) + " automatic)"));
    } else out.push(h("div", { class: "muted" }, "Turn on a mode. Hotkeys: Alt+Shift+I / C / A / G / E / P, Alt+Shift+H hides all."));
    if (LATE) out.push(h("div", { class: "muted" }, "Overlay loaded after the page scripts: a page key handler can see keys before Inspect does."));
    const pe = pinnedEl();
    if (O.ui.edit && !pe) out.push(h("div", { class: "sec" }, "Edit"), h("div", { class: "muted" }, "Click selects (the nearest element with an ID; Alt+click = the exact node). Drag moves (Alt = no snap), handles resize, double-click edits the text, arrows nudge, Ctrl+Z / Ctrl+Y."));
    const target = pe || (picks() && O.hoverPath ? resolve(O.hoverPath) : null);
    if (target) {
      const d = describe(target);
      if (d) {
        const pv = d.prov ? [
          h("span", { class: "tag " + d.prov.value }, d.prov.value),
          " " + (d.prov.rule.standsFor || ""),
          d.prov.rule.hint ? h("div", { class: "muted" }, d.prov.rule.hint) : null,
          d.prov.url ? h("div", { class: "muted" }, d.prov.url) : null
        ] : [h("span", { class: "muted" }, "not listed")];
        out.push(h("div", { class: "sec" }, pe ? O.ui.edit ? "Selected element" : "Pinned element" : "Element under pointer"), kv([
          ["ID", d.info.id + (d.info.index ? "  (" + d.info.index + " of " + d.info.count + ")" : ""), "id"],
          ["source", d.info.source === "map" ? "map (" + d.info.screen + ")" : "automatic path"],
          ["component", d.info.component || "-"],
          ["tag", d.tag + (d.text ? '  "' + d.text + '"' : "")],
          ["rect", d.rect[0] + ", " + d.rect[1] + ", " + d.rect[2] + " x " + d.rect[3]],
          GRID ? ["grid", d.grid] : null,
          ["font", d.font],
          ["color", d.color],
          ["background", d.background],
          ["radius", d.radius],
          ["opacity", d.opacity],
          ["provenance", pv]
        ]));
        out.push(h(
          "div",
          { class: "row" },
          h("button", { class: "btn", "data-a": "copy-id" }, "Copy ID"),
          h("button", { class: "btn", "data-a": "copy-sel" }, "Copy selector"),
          pe ? h("button", { class: "btn", "data-a": "unpin" }, O.ui.edit ? "Deselect" : "Unpin") : h("span", { class: "muted" }, "click = pin, arrows = parent / child, Esc = leave")
        ));
        if (O.ui.edit && pe) out.push(...editSection(target));
        if (O.ui.ai && svc && pe) {
          const pt = provTarget(target, d.prov);
          out.push(
            h("div", { class: "sec" }, "Set provenance"),
            h("div", { class: "muted" }, "match" in pt ? "asset " + pt.match : "selector " + pt.selector),
            h(
              "div",
              { class: "row" },
              h("select", { "data-f": "prov" }, PROV_VALUES.map((v) => h("option", { selected: !!d.prov && d.prov.value === v }, v))),
              h("button", { class: "btn", "data-a": "prov-save" }, "Save")
            ),
            h("input", { "data-f": "provnote", placeholder: "Note (why)" }),
            !O.author ? h("input", { "data-f": "author", placeholder: "Your name (asked once)" }) : null
          );
        }
        if (O.ui.comments && pe) {
          out.push(h("div", { class: "sec" }, "New comment"));
          if (!O.author) out.push(h("input", { "data-f": "author", placeholder: "Your name (asked once)" }));
          out.push(h("textarea", { "data-f": "text", placeholder: "Comment on this element" }), h("div", { class: "row" }, h("button", { class: "btn", "data-a": "add" }, "Add comment")));
        }
      }
    } else if (O.ui.inspect) out.push(h("div", { class: "sec" }, "Inspect"), h("div", { class: "muted" }, "Point at the screen. Click pins. Esc leaves."));
    if (O.ui.ai && scan) {
      const c = scan.counts;
      out.push(
        h("div", { class: "sec" }, "AI content"),
        h("div", { class: "cnt" }, ["ai-placeholder", "unknown", "ai-accepted", "authored", "game"].map((v) => h("span", null, h("span", { class: "tag " + v }, v), " " + (c[v] || 0)))),
        h("label", null, h("input", { type: "checkbox", "data-a": "aiacc", checked: O.ui.aiAccepted }), " show ai-accepted")
      );
      if (svc) out.push(h("div", { class: "muted" }, "Click an entry to pin its next element, then set its provenance."));
      const groups = [];
      const byRule = /* @__PURE__ */ new Map();
      for (const a of scan.ai) {
        if (a.prov.value === "ai-accepted" && !O.ui.aiAccepted) continue;
        let g = byRule.get(a.prov.rule);
        if (!g) {
          g = { rule: a.prov.rule, value: a.prov.value, n: 0 };
          byRule.set(a.prov.rule, g);
          groups.push(g);
        }
        g.n++;
      }
      groups.sort((a, b) => (a.value === "ai-placeholder" ? 0 : 1) - (b.value === "ai-placeholder" ? 0 : 1));
      if (groups.length) out.push(...groups.map((g, i) => h(
        "div",
        { class: "ai", "data-ai": i },
        h("span", { class: "tag " + g.value }, g.value === "ai-placeholder" ? "AI" : g.value),
        h("span", null, (g.rule.standsFor || g.rule.selector || g.rule.match || "") + " ", h("span", { class: "muted" }, "x" + g.n + " - " + (g.rule.selector || g.rule.match || "")))
      )));
      else out.push(h("div", { class: "muted" }, "Nothing listed on this screen."));
      scan.groups = groups;
    }
    if (O.ui.comments) {
      const comments2 = allComments();
      out.push(
        h("div", { class: "sec" }, "Comments (" + comments2.length + ")" + (svc ? " - shared on the server" : "")),
        h(
          "div",
          { class: "row" },
          h("button", { class: "btn", "data-a": "export" }, "Export"),
          h("button", { class: "btn", "data-a": "import" }, "Import"),
          O.author ? h("span", { class: "muted" }, "as " + O.author + " ", h("button", { "data-a": "rename" }, "change")) : null
        )
      );
      const byState = /* @__PURE__ */ new Map();
      for (const cm of comments2) {
        const sk = cStr(cm, "stateKey");
        const l = byState.get(sk);
        if (l) l.push(cm);
        else byState.set(sk, [cm]);
      }
      const keys = Array.from(byState.keys()).sort((a, b) => (a === key ? -1 : 0) - (b === key ? -1 : 0) || (a < b ? -1 : 1));
      for (const sk of keys) {
        out.push(h("div", { class: "grp" }, sk + (sk === key ? " (on screen)" : "")));
        for (const cm of byState.get(sk) || []) {
          const ref = cStr(cm, "uid") || String(cNum(cm));
          const done = cm["status"] === "done";
          out.push(h(
            "div",
            { class: "cm " + (done ? "done" : ""), "data-n": ref },
            h("span", { class: "n" }, String(cNum(cm))),
            h("span", { class: "id" }, cStr(cm, "elementId")),
            h("div", { class: "tx" }, cStr(cm, "text")),
            h(
              "div",
              { class: "sm" },
              cStr(cm, "author") + " " + cStr(cm, "createdAt").slice(0, 16).replace("T", " ") + (cm["pending"] ? " (not sent yet)" : "") + " ",
              h("button", { "data-a": "status", "data-n": ref }, done ? "reopen" : "done"),
              h("button", { "data-a": "show", "data-n": ref }, "show"),
              h("button", { "data-a": "del", "data-n": ref }, "delete")
            )
          ));
        }
      }
    }
    const head = h("div", { class: "ph" }, h("span", { class: "t" }, PROJECT.title || PROJECT.id || "tux"), h("button", { "data-a": "close", title: "Close panel" }, "x"));
    setPanel([head, h("div", { class: "pb" }, out)]);
  }
  function renderEmbedPanel() {
    const el = pinnedEl();
    if (!el) return;
    const d = idInfo(el);
    const err = errorText();
    const body = [err ? h("div", { class: "err" }, err) : null, ...editSection(el)];
    const head = h("div", { class: "ph" }, h("span", { class: "t" }, "Edit ", h("span", { class: "id" }, d.id)), h("button", { "data-a": "unpin", title: "Deselect (Esc)" }, "x"));
    setPanel([head, h("div", { class: "pb" }, body)]);
  }
  var lastPanel = "";
  function setPanel(nodes) {
    const s = sig(nodes);
    if (s === lastPanel && !O.panelDirty) {
      if (EMBED && !O.embedPos) placePanel(pinnedEl());
      return;
    }
    O.panelDirty = false;
    const q = (sel) => panel.querySelector(sel);
    const ta = q('textarea[data-f="text"]'), au = q('input[data-f="author"]'), pn = q('input[data-f="provnote"]');
    const act = root.activeElement;
    const keep = {
      text: ta ? ta.value : "",
      author: au ? au.value : "",
      provnote: pn ? pn.value : "",
      focus: act ? act.getAttribute("data-f") : null,
      efocus: act ? act.getAttribute("data-e") : null,
      evalue: act && typeof act.value === "string" ? act.value : null
    };
    const sc0 = q(".pb");
    const top = sc0 ? sc0.scrollTop : 0;
    render(panel, nodes);
    lastPanel = s;
    const ta2 = q('textarea[data-f="text"]'), au2 = q('input[data-f="author"]'), pn2 = q('input[data-f="provnote"]');
    if (ta2) ta2.value = keep.text;
    if (au2) au2.value = keep.author;
    if (pn2) pn2.value = keep.provnote;
    if (keep.focus) {
      const f = q('[data-f="' + cssAttr(keep.focus) + '"]');
      if (f) f.focus();
    }
    if (keep.efocus) {
      const ef = q('[data-e="' + cssAttr(keep.efocus) + '"]');
      if (ef) {
        if (keep.evalue !== null && ef.type !== "checkbox" && ef.localName !== "select") ef.value = keep.evalue;
        ef.focus();
      }
    }
    const sc = q(".pb");
    if (sc) sc.scrollTop = top;
    placePanel(pinnedEl());
  }
  function cssAttr(v) {
    return v.replace(/["\\]/g, "\\$&");
  }
  function invalidatePanel() {
    O.panelDirty = true;
    lastPanel = "";
  }

  // typed/runtime/overlay/actions.ts
  var actionHooks = { sync: () => void 0, tick: () => void 0 };
  function pinPath(path) {
    const next = path ? { path, stateKey: stateKey() } : null;
    if (!next || !O.pin || next.path !== O.pin.path) O.embedPos = null;
    O.pin = next;
    invalidatePanel();
    actionHooks.sync();
  }
  function elementFacts(el) {
    const d = describe(el);
    if (!d) return null;
    const cs = getComputedStyle(el);
    const key = stateKey();
    const info = selRecordInfo();
    return {
      id: d.info.id,
      idSource: d.info.source,
      index: d.info.index || null,
      count: d.info.count || null,
      path: d.info.selector,
      component: d.info.component || null,
      screen: d.info.screen || null,
      stateKey: key,
      rect: d.rect,
      tag: d.tag,
      text: ownText(el).slice(0, 200),
      style: { color: d.color, background: d.background, font: d.font, fontSize: cs.fontSize, fontWeight: cs.fontWeight, opacity: d.opacity, radius: d.radius },
      tokens: elementTokens(cs),
      inserted: el.getAttribute("data-tux-inserted") || null,
      provenance: d.prov ? { value: d.prov.value, standsFor: d.prov.rule.standsFor || null, hint: d.prov.rule.hint || null, match: d.prov.rule.match || null, selector: d.prov.rule.selector || null } : null,
      comments: allComments().filter((c) => c["elementId"] === d.info.id && (d.info.source === "map" || c["stateKey"] === key)).map((c) => ({ n: cNum(c), uid: cStr(c, "uid") || null, text: cStr(c, "text"), status: cStr(c, "status"), author: cStr(c, "author") })),
      override: info && info.el === el && info.record ? json(info.record) : null
    };
  }
  function postSelected() {
    const el = pinnedEl();
    if (!el) return;
    const f = elementFacts(el);
    if (f) post({ tux: "selected", element: f });
  }
  function copyText(s) {
    const fallback = () => {
      const t = document.createElement("textarea");
      t.value = s;
      root.appendChild(t);
      t.select();
      try {
        document.execCommand("copy");
        toast("Copied");
      } catch {
        toast("Copy failed: " + s);
      }
      t.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(s).then(() => toast("Copied"), fallback);
    else fallback();
  }
  function takeAuthor() {
    const au = panel.querySelector('input[data-f="author"]');
    if (au) {
      const name = au.value.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 80);
      if (!name) {
        toast("Write your name first");
        au.focus();
        return false;
      }
      setAuthor(name, true);
    }
    return true;
  }
  function addComment() {
    if (!takeAuthor()) return;
    const ta = panel.querySelector('textarea[data-f="text"]');
    const text2 = ta ? ta.value.trim().slice(0, 4e3) : "";
    if (!text2) {
      toast("Write a comment first");
      return;
    }
    const el = pinnedEl();
    const sb = stageBox();
    if (!el || !sb) {
      toast("The pinned element is not on screen");
      return;
    }
    const info = idInfo(el);
    addCommentRecord(newComment({ elementId: info.id, idSource: info.source, selector: info.selector, stateKey: stateKey(), rect: designRect(el, sb) }, text2));
    if (ta) {
      ta.value = "";
      ta.blur();
    }
    invalidatePanel();
    toast("Comment added");
    actionHooks.tick();
  }
  function onLaunchClick(t, setMode) {
    const b = t.closest("button");
    if (!b) return;
    const k = b.getAttribute("data-k");
    if (k === "open") {
      O.ui.open = !O.ui.open;
      save("ui", O.ui);
      actionHooks.sync();
    } else if (k) setMode(k);
  }
  function onPanelClick(t0) {
    const tk = t0.closest("[data-tk]");
    if (tk) {
      onEditField(tk.getAttribute("data-tk") || "", tk.getAttribute("data-v") || "");
      return;
    }
    const t = t0.closest("[data-a],[data-ai]");
    if (!t) return;
    const a = t.getAttribute("data-a");
    const tgt = pinnedEl() || (O.hoverPath ? resolve(O.hoverPath) : null);
    const scan = O.scan;
    if (t.hasAttribute("data-ai") && scan && scan.groups) {
      const g = scan.groups[Number(t.getAttribute("data-ai"))];
      if (!g) return;
      const list2 = scan.ai.filter((x) => x.prov.rule === g.rule && x.el.isConnected);
      if (!list2.length) return;
      const ck = g.rule.selector || g.rule.match || "";
      const i = (O.aiCursor.get(ck) || 0) % list2.length;
      O.aiCursor.set(ck, i + 1);
      const item = list2[i];
      if (!item) return;
      try {
        item.el.scrollIntoView({ block: "nearest", inline: "nearest" });
      } catch {
      }
      pinPath(autoPath(item.el));
      postSelected();
      return;
    }
    if (a === "close") {
      O.ui.open = false;
      save("ui", O.ui);
      actionHooks.sync();
    } else if (a === "copy-id" && tgt) copyText(idInfo(tgt).id);
    else if (a === "copy-sel" && tgt) copyText(autoPath(tgt) || "");
    else if (a === "unpin") pinPath(null);
    else if (a === "add") addComment();
    else if (a === "export") exportComments(root);
    else if (a === "import") fileInput.click();
    else if (a === "rename") {
      setAuthor("", true);
      invalidatePanel();
      actionHooks.tick();
    } else if (a === "aiacc") {
      O.ui.aiAccepted = !!t.checked;
      save("ui", O.ui);
      invalidatePanel();
      actionHooks.tick();
    } else if (a === "undo") undo();
    else if (a === "redo") redo();
    else if (a === "ovr-remove") removeSelectionRecord();
    else if (a === "prov-save") {
      const el = pinnedEl();
      if (!el || !takeAuthor()) return;
      const sel = panel.querySelector('select[data-f="prov"]'), note = panel.querySelector('input[data-f="provnote"]');
      saveProvenance(provTarget(el, provFor(el)), sel ? sel.value : "unknown", note ? note.value.trim().slice(0, 2e3) : "");
    } else if (a === "status" || a === "del" || a === "show") {
      const c = findComment(t.getAttribute("data-n"));
      if (!c) return;
      if (a === "show") {
        if (c["stateKey"] !== stateKey()) {
          toast("Go to state " + cStr(c, "stateKey") + " first");
          return;
        }
        const cel = commentEl(c);
        if (!cel) {
          toast("Element not found on this screen");
          return;
        }
        pinPath(autoPath(cel));
        postSelected();
        return;
      }
      if (a === "del" && !confirm("Delete comment " + cNum(c) + "?")) return;
      commentChange(c, a);
      invalidatePanel();
      actionHooks.tick();
    }
  }
  function onGhostClick(b) {
    const id = b.getAttribute("data-id") || "", r = findRecord(id);
    if (!r) return;
    const before = clone(r);
    if (b.getAttribute("data-g") === "accept") {
      const after = clone(r);
      after.status = "pending";
      after.date = (/* @__PURE__ */ new Date()).toISOString();
      commitRecord(id, before, after);
      toast("Proposal accepted");
    } else {
      commitRecord(id, before, null);
      toast("Proposal dropped");
    }
    O.dirty = true;
  }

  // typed/runtime/overlay/input.ts
  var inputHooks = { setMode: (_name, _val) => void 0, sync: () => void 0 };
  function inner(e) {
    const p = e.composedPath ? e.composedPath() : [];
    return p[0] || e.target;
  }
  function innerEl(e) {
    const t = inner(e);
    return t instanceof Element ? t : null;
  }
  function fromUi(e) {
    return !!e.composedPath && e.composedPath().indexOf(host) >= 0;
  }
  function editable(e) {
    const t = innerEl(e);
    return !!t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.localName || ""));
  }
  function inStage(e) {
    const st = stageEl();
    const t = e.target;
    return !!(st && t instanceof Node && t.nodeType === 1 && st.contains(t));
  }
  function block(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  function startDrag(e, target, key) {
    const r = target.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    O.dragFn = (ev) => {
      if (ev.type === "pointermove") {
        const p = clampPos({ x: ev.clientX - dx, y: ev.clientY - dy }, r.width, Math.min(r.height, 60));
        target.style.left = p.x + "px";
        target.style.top = p.y + "px";
        if (EMBED && key === "panel") O.embedPos = p;
        else O.ui[key] = p;
      } else if (ev.type === "pointerup") {
        O.dragFn = null;
        save("ui", O.ui);
      }
    };
  }
  function onUiEvent(e) {
    const t = innerEl(e);
    if (!t) {
      e.stopImmediatePropagation();
      return;
    }
    if (e.type === "mousedown" && t.closest("button,.grip,.ph,.hd")) e.preventDefault();
    if (e.type === "pointerdown" && e instanceof PointerEvent && !e.button) {
      if (t.closest(".hd")) {
        startEditDrag(e, t.getAttribute("data-h"));
        e.preventDefault();
      } else if (!t.closest("button,input,textarea,select,label,.ai,.cm,.txe")) {
        if (launch.contains(t)) startDrag(e, launch, "launcher");
        else if (t.closest(".ph")) startDrag(e, panel, "panel");
      }
    }
    if (e.type === "click") {
      if (launch.contains(t)) onLaunchClick(t, (n) => inputHooks.setMode(n));
      else if (panel.contains(t)) onPanelClick(t);
      else {
        const g = t.closest("[data-g]");
        if (g) onGhostClick(g);
      }
    }
    if (e.type === "keydown" && t === textBox) {
      const k = e.key;
      if (k === "Enter") endTextEdit(true);
      else if (k === "Escape") endTextEdit(false);
    } else if (e.type === "keydown" && e.key === "Escape" && editable(e)) t.blur();
    e.stopImmediatePropagation();
  }
  var HOT = { KeyI: "inspect", KeyC: "comments", KeyA: "ai", KeyG: "grid", KeyE: "edit" };
  function onHotkey(code) {
    const mode = Object.prototype.hasOwnProperty.call(HOT, code) ? HOT[code] : void 0;
    if (mode) {
      if (O.ui.hidden) O.ui.hidden = false;
      inputHooks.setMode(mode);
      return true;
    }
    if (code === "KeyP") {
      if (!EMBED) {
        O.ui.open = !O.ui.open;
        O.ui.hidden = false;
        save("ui", O.ui);
        inputHooks.sync();
      }
      return true;
    }
    if (code === "KeyH") {
      O.ui.hidden = !O.ui.hidden;
      save("ui", O.ui);
      inputHooks.sync();
      return true;
    }
    return false;
  }
  function onKey(e) {
    if (!O.keysByBridge && e.type === "keydown" && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (Object.prototype.hasOwnProperty.call(HOT, e.code) || e.code === "KeyP" || e.code === "KeyH")) {
      block(e);
      if (!e.repeat) onHotkey(e.code);
      return;
    }
    if (fromUi(e)) {
      onUiEvent(e);
      return;
    }
    if (!picks() || O.ui.hidden) return;
    if (editable(e) && !inStage(e)) return;
    block(e);
    if (e.type !== "keydown") return;
    if (O.ui.edit && editKey(e, () => inputHooks.setMode("edit", false))) return;
    const cur = O.pin && pinnedEl() || (O.hoverPath ? resolve(O.hoverPath) : null);
    const st = stageEl();
    let next = null;
    if (e.key === "Escape") {
      if (O.pin) pinPath(null);
      else inputHooks.setMode("inspect", false);
      return;
    }
    if (!cur) return;
    if (e.key === "ArrowUp" && cur.parentElement && cur.parentElement !== st) next = cur.parentElement;
    else if (e.key === "ArrowDown") next = cur.firstElementChild;
    else if (e.key === "ArrowLeft") next = cur.previousElementSibling;
    else if (e.key === "ArrowRight") next = cur.nextElementSibling;
    else if (e.key === "Enter") {
      pinPath(autoPath(cur));
      postSelected();
      return;
    }
    if (next) {
      const p = autoPath(next);
      if (O.pin) {
        pinPath(p);
        postSelected();
      } else {
        O.hoverPath = p;
        O.panelDirty = true;
        tick();
      }
    }
  }
  function pickTarget(el, exact) {
    const ir = insRoot(el);
    if (ir) return ir;
    if (exact) return el;
    const st = stageEl();
    for (let cur = el; cur && cur !== st; cur = cur.parentElement) if (lookupId(cur)) return cur;
    return el;
  }
  function onPointer(ev) {
    const e = ev;
    if (O.dragFn && /^(pointer|mouse)(move|up)$/.test(e.type)) {
      if (e.type === "pointermove" || e.type === "pointerup") O.dragFn(e);
      if (e.type === "pointermove") tick();
      block(e);
      return;
    }
    if (fromUi(e)) {
      onUiEvent(e);
      return;
    }
    if (!picks() || O.ui.hidden) return;
    const target = e.target instanceof Element ? e.target : null;
    if (e.type === "pointermove" || e.type === "mousemove") {
      O.pointer.x = e.clientX;
      O.pointer.y = e.clientY;
      if (inStage(e) && e.type === "pointermove" && target) {
        const p = autoPath(O.ui.edit ? pickTarget(target, e.altKey) : target);
        if (p !== O.hoverPath) {
          O.hoverPath = p;
          tick();
        }
      }
    }
    if (!inStage(e) || !target) return;
    if (e.type === "pointerdown" && EMBED && document.hasFocus && !document.hasFocus()) {
      try {
        window.focus();
      } catch {
      }
    }
    if (O.ui.edit) {
      if (e.type === "pointerdown" && !e.button) {
        endTextEdit(true);
        const sel = pinnedEl();
        const path = sel && O.pin && !e.altKey && sel.contains(target) ? O.pin.path : autoPath(pickTarget(target, e.altKey));
        if (!O.pin || O.pin.path !== path || O.pin.stateKey !== stateKey()) {
          pinPath(path);
          postSelected();
        }
        startEditDrag(e, null);
      } else if (e.type === "dblclick") {
        const cur = pinnedEl(), hit = pickTarget(target, e.altKey);
        if (cur && cur !== hit && cur.childElementCount && !ownText(cur) && !insId(cur)) {
          pinPath(autoPath(hit));
          postSelected();
        }
        startTextEdit(target);
      }
    } else if (e.type === "click") {
      pinPath(autoPath(target));
      postSelected();
    }
    block(e);
  }
  var KEY_TYPES = ["keydown", "keyup", "keypress"];
  var POINTER_TYPES = ["pointermove", "mousemove", "pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "auxclick", "contextmenu", "mouseover", "mouseout", "pointerover", "pointerout"];
  var onKeyEvent = (ev) => {
    onKey(ev);
  };
  function addInput(keys) {
    if (keys) for (const t of KEY_TYPES) window.addEventListener(t, onKeyEvent, true);
    for (const t of POINTER_TYPES) window.addEventListener(t, onPointer, true);
  }
  function removeInput(keys) {
    if (keys) for (const t of KEY_TYPES) window.removeEventListener(t, onKeyEvent, true);
    for (const t of POINTER_TYPES) window.removeEventListener(t, onPointer, true);
  }
  var gateDone = false;
  function installGamepadGate() {
    if (gateDone || typeof navigator.getGamepads !== "function") return;
    gateDone = true;
    const orig = navigator.getGamepads.bind(navigator);
    try {
      Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => picks() && !O.ui.hidden ? [null, null, null, null] : orig() });
    } catch {
    }
  }

  // typed/runtime/messages.ts
  var MODES = ["inspect", "comments", "ai", "grid", "edit"];
  var ID_MAX2 = 600;
  var COORD = 1e6;
  function bool(o, k) {
    const v = get(o, k);
    if (v === void 0) return void 0;
    return typeof v === "boolean" ? v : null;
  }
  function parseMessage(data) {
    if (!isObj(data)) return null;
    const tux = get(data, "tux");
    switch (tux) {
      case "enter": {
        const state = text(get(data, "state"), ID_MAX2), reload = bool(data, "reload");
        if (!state || reload === null) return null;
        const m = { tux, state };
        if (reload !== void 0) m.reload = reload;
        return m;
      }
      case "mode": {
        const m = { tux };
        for (const k of ["inspect", "comments", "ai", "grid", "edit", "panel"]) {
          const v = bool(data, k);
          if (v === null) return null;
          if (v !== void 0) m[k] = v;
        }
        return m;
      }
      case "select": {
        const id = get(data, "id"), index = get(data, "index");
        if (!(id === null || id === void 0 || typeof id === "string" && id.length <= ID_MAX2)) return null;
        if (!(index === null || index === void 0 || typeof index === "number" && Number.isInteger(index) && index >= 1 && index <= 1e5)) return null;
        const m = { tux, id: typeof id === "string" ? id : null };
        if (typeof index === "number") m.index = index;
        return m;
      }
      case "reload": {
        const what = get(data, "what");
        return what === "overrides" || what === "feedback" || what === "provenance" ? { tux, what } : null;
      }
      case "layout": {
        const scale = num(get(data, "scale"), 1e-6, 1e6);
        return scale === null || scale <= 0 ? null : { tux, scale };
      }
      case "user": {
        const name = text(get(data, "name"), 1e3);
        return name === null ? null : { tux, name };
      }
      case "insert": {
        const component = text(get(data, "component"), 120), at = get(data, "at");
        if (component === null) return null;
        if (at === null || at === void 0) return { tux, component, at: null };
        if (!Array.isArray(at) || at.length !== 2) return null;
        const x = num(at[0], -COORD, COORD), y = num(at[1], -COORD, COORD);
        return x === null || y === null ? null : { tux, component, at: [x, y] };
      }
      case "concept": {
        const url = get(data, "url"), op = get(data, "opacity"), blend = get(data, "blend");
        if (!(url === null || url === void 0 || typeof url === "string" && url.length <= 4096)) return null;
        let opacity = null;
        if (typeof op === "number" && Number.isFinite(op)) opacity = op;
        else if (typeof op === "string" && op.length <= 32 && Number.isFinite(Number(op)) && op.trim()) opacity = Number(op);
        else if (op !== void 0 && op !== null) return null;
        if (!(blend === void 0 || blend === null || blend === "normal" || blend === "difference")) return null;
        return { tux, url: typeof url === "string" && url ? url : null, opacity, blend: blend === "difference" ? "difference" : "normal" };
      }
      case "tree": {
        const watch = bool(data, "watch");
        if (watch === null) return null;
        return watch === void 0 ? { tux } : { tux, watch };
      }
      default:
        return null;
    }
  }

  // typed/runtime/overlay/index.ts
  (function main() {
    if (window.__tuxOverlay) return;
    function isMode(n) {
      return MODES.indexOf(n) >= 0;
    }
    function setMode(name, val) {
      if (!isMode(name)) return;
      O.ui[name] = val === void 0 ? !O.ui[name] : !!val;
      if (picks()) installGamepadGate();
      if (!picks()) {
        O.hoverPath = null;
        tip.style.display = "none";
      }
      if (name === "edit" && !O.ui.edit) endTextEdit(false);
      if (O.ui[name] && name !== "grid") O.ui.open = true;
      if (O.ui[name] && SERVICE) {
        if (name === "comments") pollFeedback();
        if (name === "ai") void loadProvenance();
        if (name === "edit") void loadOverrides();
      }
      if (name === "edit" && O.ui.edit && !live()) toast("Edit mode needs the live bridge (build with tux build)");
      save("ui", O.ui);
      sync();
    }
    const markDirty = () => {
      O.dirty = true;
    };
    const onResize = () => {
      renderLauncher();
      placePanel(pinnedEl());
      O.dirty = true;
    };
    function sync() {
      renderLauncher();
      const on = anyOn() && !O.ui.hidden;
      if (on && !O.timer) {
        O.timer = window.setInterval(tick, TICK_MS);
        const st = stageEl();
        if (st && typeof MutationObserver === "function") {
          O.observer = new MutationObserver(markDirty);
          O.observer.observe(st, { childList: true, subtree: true, attributes: true, characterData: true });
        }
        window.addEventListener("scroll", markDirty, true);
        window.addEventListener("resize", onResize);
      } else if (!on && O.timer) stopLoop();
      if (!on) clearLayers();
      showConcept(!!concept && !O.ui.hidden);
      panel.style.display = panelVisible() ? "" : "none";
      launch.style.display = O.ui.hidden || EMBED ? "none" : "";
      O.dirty = true;
      invalidatePanel();
      tick();
    }
    function stopLoop() {
      if (O.timer) {
        clearInterval(O.timer);
        O.timer = 0;
      }
      if (O.observer) {
        O.observer.disconnect();
        O.observer = null;
      }
      window.removeEventListener("scroll", markDirty, true);
      window.removeEventListener("resize", onResize);
    }
    function setLayout(scale) {
      if (!(scale > 0) || !Number.isFinite(scale)) return;
      O.uik = Math.round(Math.min(8, Math.max(0.25, 1 / scale)) * 1e4) / 1e4;
      host.style.setProperty("--u", String(O.uik));
      invalidatePanel();
      O.dirty = true;
      if (O.timer) tick();
    }
    function onLive(m) {
      switch (m.tux) {
        case "mode":
          for (const k of MODES) {
            const v = m[k];
            if (typeof v === "boolean" && O.ui[k] !== v) setMode(k, v);
          }
          if (typeof m.panel === "boolean") {
            O.ui.open = m.panel;
            save("ui", O.ui);
            sync();
          }
          return;
        case "layout":
          setLayout(m.scale);
          return;
        case "select": {
          O.tickId++;
          const el = elementOf(m.id || "", m.index);
          if (!el) {
            post({ tux: "selected", element: null, id: m.id, error: "not on screen" });
            return;
          }
          try {
            el.scrollIntoView({ block: "nearest", inline: "nearest" });
          } catch {
          }
          pinPath(autoPath(el));
          postSelected();
          return;
        }
        case "reload":
          if (m.what === "overrides") reloadOverrides();
          else if (m.what === "feedback") pollFeedback();
          else void loadProvenance();
          return;
        case "insert":
          insertComponent(m.component, m.at);
          return;
        case "concept":
          setConcept(m);
          return;
        case "user": {
          const name = m.name.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 80);
          if (name) {
            setAuthor(name, true);
            invalidatePanel();
            O.dirty = true;
          }
          return;
        }
        case "tree":
          if (typeof m.watch === "boolean") watchTree(m.watch);
          postTree(true);
          return;
      }
    }
    function live0(data) {
      const m = parseMessage(data);
      if (m && m.tux !== "enter") onLive(m);
    }
    editHooks.postSelected = postSelected;
    editHooks.pinnedEl = pinnedEl;
    editHooks.pinPath = pinPath;
    editHooks.tick = tick;
    featureHooks.sync = sync;
    featureHooks.pinPath = pinPath;
    featureHooks.postSelected = postSelected;
    actionHooks.sync = sync;
    actionHooks.tick = tick;
    inputHooks.setMode = setMode;
    inputHooks.sync = sync;
    svcHooks.changed = invalidatePanel;
    panel.addEventListener("change", (e) => {
      const p = e.composedPath ? e.composedPath()[0] : e.target;
      if (!(p instanceof Element)) return;
      const name = p.getAttribute("data-e");
      if (name) {
        const f = p;
        onEditField(name, String(f.value), !!f.checked);
      }
    });
    fileInput.addEventListener("change", () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      if (f.size > 8 * 1024 * 1024) {
        toast("Import failed: the file is larger than 8 MB");
        fileInput.value = "";
        return;
      }
      const rd = new FileReader();
      rd.onload = () => {
        try {
          const n = mergeComments(JSON.parse(String(rd.result)));
          toast(n + " comment(s) imported");
        } catch (e) {
          toast("Import failed: " + (e instanceof Error ? e.message : String(e)));
        }
        fileInput.value = "";
        invalidatePanel();
        tick();
      };
      rd.readAsText(f);
    });
    const l0 = live();
    O.keysByBridge = !!(l0 && typeof l0.keys === "function" && l0.keys({ hotkey: onHotkey, key: onKey }));
    addInput(!O.keysByBridge);
    let treeWasOn = false;
    const onHide = () => {
      stopLoop();
      treeWasOn = stopTree();
      stopToast();
      removeInput(!O.keysByBridge);
      window.addEventListener("pageshow", onShow);
    };
    const onShow = (ev) => {
      if (!ev.persisted) return;
      window.removeEventListener("pageshow", onShow);
      addInput(!O.keysByBridge);
      if (treeWasOn) watchTree(true);
      sync();
    };
    window.addEventListener("pagehide", onHide);
    function start() {
      (document.documentElement || document.body).appendChild(host);
      if (picks()) installGamepadGate();
      pushOverrides(true);
      if (svc) {
        void loadOverrides();
        void loadProvenance();
        pollFeedback();
      }
      sync();
      placePanel(pinnedEl());
      const l = live();
      if (l) for (const m of l.takeQueue()) live0(m);
    }
    window.__tuxOverlay = {
      version: 3,
      state: () => clone(O.ui),
      set: setMode,
      setMode,
      comments: () => allComments().slice(),
      describe: (sel) => {
        const el = query(String(sel));
        return el ? describe(el) : null;
      },
      idOf: (sel) => {
        const el = query(String(sel));
        return el ? idInfo(el) : null;
      },
      scan: () => {
        O.tickId++;
        return doScan();
      },
      pin: (sel) => {
        const el = query(String(sel));
        pinPath(el ? autoPath(el) : null);
        if (el) postSelected();
      },
      select: (id, index) => live0({ tux: "select", id: id === null || id === void 0 ? null : String(id), index: typeof index === "number" ? index : void 0 }),
      selected: () => {
        const el = pinnedEl();
        return el ? elementFacts(el) : null;
      },
      importFeedback: mergeComments,
      exportFeedback: feedbackDoc,
      overrides: () => effective(),
      change: applyPatch,
      removeOverride: removeSelectionRecord,
      undo,
      redo,
      pending: () => ({ comments: pendingCount(), overrides: queued(), error: errorText() }),
      uiScale: () => O.uik,
      insert: (component, at) => {
        const ok = Array.isArray(at) && at.length === 2 && Number.isFinite(at[0]) && Number.isFinite(at[1]);
        return insertComponent(String(component || ""), ok ? [Number(at[0]), Number(at[1])] : null);
      },
      tree: treeNodes,
      concept: () => concept ? clone(concept) : null,
      author: () => O.author,
      tokenOf,
      live: live0,
      stats: () => ({ timers: (O.timer ? 1 : 0) + treeHeld(), observers: O.observer ? 1 : 0 })
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
    else start();
  })();
})();
