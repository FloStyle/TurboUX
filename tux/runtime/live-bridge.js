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
  function runProject(e) {
    return (0, eval)(e);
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
    const svc = get(o, "service");
    const base = isObj(svc) ? text(get(svc, "base"), 500) : null;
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

  // typed/runtime/bridge/env.ts
  var RAW = window.__TUX__;
  var CFG = parseConfig(RAW);
  var STAGE_SEL = CFG.project.stage.selector;
  function param(name) {
    try {
      return new URLSearchParams(location.search).get(name);
    } catch {
      return null;
    }
  }
  var FRAMED = (() => {
    try {
      return window.parent !== window;
    } catch {
      return true;
    }
  })();
  var ORIGIN = location.origin;
  var CAN_POST = FRAMED && !!ORIGIN && ORIGIN !== "null";
  var EMBED = param("tux-embed") === "1";
  var enterParam = param("tux-state");
  var ENTER = enterParam && enterParam.length <= 600 ? enterParam : null;
  var realTimeout = window.setTimeout.bind(window);
  var realInterval = window.setInterval.bind(window);
  var realClearTimeout = typeof window.clearTimeout === "function" ? window.clearTimeout.bind(window) : () => void 0;
  var realClearInterval = typeof window.clearInterval === "function" ? window.clearInterval.bind(window) : () => void 0;
  var timeouts = /* @__PURE__ */ new Set();
  var intervals = /* @__PURE__ */ new Set();
  function later(fn, ms) {
    const id = realTimeout(() => {
      timeouts.delete(id);
      fn();
    }, Math.max(0, Number(ms) || 0));
    timeouts.add(id);
    return id;
  }
  function repeat(fn, ms) {
    const id = realInterval(fn, ms);
    intervals.add(id);
    return id;
  }
  function cancelRepeat(id) {
    if (id && intervals.delete(id)) realClearInterval(id);
  }
  var observers = /* @__PURE__ */ new Set();
  function observe(target, init, fn) {
    if (typeof MutationObserver !== "function") return null;
    const o = new MutationObserver(fn);
    o.observe(target, init);
    observers.add(o);
    return o;
  }
  function unobserve(o) {
    if (o && observers.delete(o)) o.disconnect();
  }
  var listeners = [];
  function listen(target, type, fn, capture = false) {
    target.addEventListener(type, fn, capture);
    listeners.push({ target, type, fn, capture });
  }
  function unlisten(target, type, fn, capture = false) {
    const i = listeners.findIndex((l) => l.target === target && l.type === type && l.fn === fn && l.capture === capture);
    if (i < 0) return;
    listeners.splice(i, 1);
    target.removeEventListener(type, fn, capture);
  }
  function releaseAll() {
    timeouts.forEach((id) => realClearTimeout(id));
    timeouts.clear();
    intervals.forEach((id) => realClearInterval(id));
    intervals.clear();
    observers.forEach((o) => o.disconnect());
    observers.clear();
    for (const l of listeners.splice(0)) {
      try {
        l.target.removeEventListener(l.type, l.fn, l.capture);
      } catch {
      }
    }
  }
  function held() {
    return { timers: timeouts.size + intervals.size, observers: observers.size, listeners: listeners.length };
  }
  function post(msg) {
    if (!CAN_POST) return false;
    try {
      window.parent.postMessage(msg, ORIGIN);
      return true;
    } catch {
      return false;
    }
  }
  function stageEl() {
    try {
      return typeof document.querySelector === "function" ? document.querySelector(STAGE_SEL) : null;
    } catch {
      return null;
    }
  }
  function sleep(ms) {
    return new Promise((r) => {
      later(r, Math.max(0, Number(ms) || 0));
    });
  }
  function frame() {
    return new Promise((r) => {
      requestAnimationFrame(() => r());
    });
  }

  // typed/runtime/bridge/screens.ts
  var SCREENS = CFG.screens;
  var STATES = CFG.states;
  function stateKey() {
    const k = CFG.project.runtime.stateKey ? evalProject(CFG.project.runtime.stateKey) : location.hash;
    return k === void 0 || k === null ? null : String(k);
  }
  function findState(id) {
    return STATES.find((s) => s.id === id) || null;
  }
  function findScreen(id) {
    return SCREENS.find((s) => s.id === id) || null;
  }
  function screenFor(key) {
    if (key === null) return { screen: null, candidates: [] };
    let best = [], bestLen = -1;
    for (const s of SCREENS) for (const k of s.keys) {
      const hit = k === key ? 1e9 : key.indexOf(k) === 0 && key.charAt(k.length) === "/" ? k.length : -1;
      if (hit < 0) continue;
      if (hit > bestLen) {
        bestLen = hit;
        best = [s];
      } else if (hit === bestLen && best.indexOf(s) < 0) best.push(s);
    }
    const first = best.find((s) => s.keys[0] === key) || best[0];
    return first ? { screen: first, candidates: best.map((s) => s.id) } : { screen: null, candidates: [] };
  }
  var WHEN = (() => {
    const out = [];
    for (const id of CFG.screenOrder) {
      const s = findScreen(id);
      if (s && out.indexOf(s) < 0) out.push(s);
    }
    for (const s of SCREENS) if (out.indexOf(s) < 0) out.push(s);
    return out.filter((s) => !!s.when);
  })();
  function whenScreen() {
    for (const s of WHEN) if (evalProject(s.when)) return s;
    return null;
  }
  var S = {
    /** { state, key } after a state entry, while the key and its screen stay. */
    entered: null,
    current: { key: void 0, when: void 0, screen: null, state: null, via: null, candidates: [] },
    /** A state entry runs: its steps pass through screens that are not the target. */
    busy: false,
    lastEntry: null,
    /** Called when the state key changed (overrides keep the key attribute and the text patches). */
    onKey: (_key) => void 0
  };
  function describeNow(key, w) {
    if (S.entered && S.entered.key !== key) S.entered = null;
    let est = S.entered ? findState(S.entered.state) : null;
    let screen = w ? w.id : null, via = w ? "when" : null, cands = [];
    if (!screen && est && est.screen) {
      screen = est.screen;
      via = "entered";
    }
    if (!screen) {
      const f = screenFor(key);
      screen = f.screen ? f.screen.id : null;
      via = screen ? "key" : null;
      cands = f.candidates;
    }
    if (est && est.screen !== screen) {
      S.entered = null;
      est = null;
    }
    const sc = screen ? findScreen(screen) : null;
    return { key, when: w ? w.id : null, screen, state: est ? est.id : sc ? sc.default : null, via, candidates: cands };
  }
  function track() {
    if (S.busy) return;
    const key = stateKey();
    const w = whenScreen();
    if (key === S.current.key && (w ? w.id : null) === S.current.when) return;
    const keyChanged = key !== S.current.key;
    S.current = describeNow(key, w);
    if (keyChanged) S.onKey(key);
    const m = { tux: "state", key, screen: S.current.screen, state: S.current.state, via: S.current.via };
    if (S.current.candidates.length > 1) m.candidates = S.current.candidates;
    post(m);
  }
  function screenNow() {
    const e = S.entered;
    const d = describeNow(stateKey(), whenScreen());
    S.entered = e;
    return { key: d.key, when: d.when, screen: d.screen, state: d.state, via: d.via };
  }
  function current() {
    const c = S.current;
    return { key: c.key === void 0 ? stateKey() : c.key, screen: c.screen || null, state: c.state || null, via: c.via || null };
  }
  var KEYS = {
    Enter: ["Enter", 13],
    Escape: ["Escape", 27],
    Backspace: ["Backspace", 8],
    Tab: ["Tab", 9],
    " ": ["Space", 32],
    Space: ["Space", 32],
    ArrowUp: ["ArrowUp", 38],
    ArrowDown: ["ArrowDown", 40],
    ArrowLeft: ["ArrowLeft", 37],
    ArrowRight: ["ArrowRight", 39],
    PageUp: ["PageUp", 33],
    PageDown: ["PageDown", 34],
    Delete: ["Delete", 46],
    Control: ["ControlLeft", 17]
  };
  function pressKey(name) {
    const k = Object.prototype.hasOwnProperty.call(KEYS, name) ? KEYS[name] : void 0;
    const key = name === "Space" ? " " : name;
    let code, kc;
    if (k) {
      code = k[0];
      kc = k[1];
    } else if (name.length === 1) {
      const up = name.toUpperCase();
      code = /[A-Z]/.test(up) ? "Key" + up : /[0-9]/.test(name) ? "Digit" + name : "";
      kc = up.charCodeAt(0);
    } else {
      code = name;
      kc = 0;
    }
    const target = document.activeElement || document.body;
    for (const type of ["keydown", "keyup"]) {
      const e = new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true, composed: true });
      try {
        Object.defineProperty(e, "keyCode", { get: () => kc });
        Object.defineProperty(e, "which", { get: () => kc });
      } catch {
      }
      target.dispatchEvent(e);
    }
  }
  function isThenable(v) {
    return (typeof v === "object" || typeof v === "function") && v !== null && typeof v.then === "function";
  }
  async function runStep(step2) {
    switch (step2.kind) {
      case "eval": {
        const r = runProject(step2.code);
        if (isThenable(r)) await r;
        await frame();
        return;
      }
      case "advance":
        await sleep(step2.ms);
        return;
      case "key":
        pressKey(step2.key);
        await frame();
        return;
      case "idle":
        await sleep(step2.ms);
        return;
      case "wait": {
        const t0 = Date.now();
        while (!evalProject(step2.cond)) {
          if (Date.now() - t0 > step2.timeout) throw new Error("wait condition not met: " + step2.cond);
          await sleep(16);
        }
        return;
      }
      case "none":
        return;
    }
  }
  function waitReady(timeout) {
    const t0 = Date.now();
    const ready = CFG.project.runtime.ready;
    return new Promise((ok) => {
      const poll = () => {
        const r = ready ? document.readyState !== "loading" && !!evalProject(ready) : document.readyState === "complete";
        if (r || Date.now() - t0 > timeout) {
          ok(r);
          return;
        }
        sleep(50).then(poll, () => void 0);
      };
      poll();
    });
  }
  async function enterInPlace(id) {
    const st = findState(id);
    if (!st) return { tux: "entered", state: id, ok: false, error: "unknown state" };
    const res = { tux: "entered", state: id, ok: true, error: null };
    S.busy = true;
    try {
      const list2 = (st.before || CFG.stateDefaults.before).concat(st.setup);
      for (const s of list2) await runStep(s);
      await sleep(st.settleMs !== null ? st.settleMs : CFG.stateDefaults.settleMs);
      if (st.expect && !evalProject(st.expect)) {
        res.ok = false;
        res.error = "expect failed: " + st.expect;
      }
    } catch (e) {
      res.ok = false;
      res.error = String(e instanceof Error ? e.message : e);
    }
    S.busy = false;
    res.key = stateKey();
    S.entered = { state: id, key: res.key };
    S.lastEntry = res;
    S.current = { ...S.current, key: void 0 };
    track();
    return res;
  }
  function enter(id, opts) {
    if (!findState(id)) {
      const r = { tux: "entered", state: id, ok: false, error: "unknown state" };
      post(r);
      return Promise.resolve(r);
    }
    if (opts && opts.reload === false) return enterInPlace(id).then((r) => {
      post(r);
      return r;
    });
    const u = new URL(location.href);
    u.searchParams.set("tux-state", id);
    location.replace(u.href);
    return new Promise(() => {
    });
  }

  // typed/runtime/sanitize.ts
  var HTML_ELEMENTS = new Set("div span p a b i u s em strong small mark sub sup br hr wbr img picture source ul ol li dl dt dd h1 h2 h3 h4 h5 h6 section article header footer nav aside main figure figcaption blockquote q cite abbr code pre kbd samp var time data label button input select option optgroup textarea fieldset legend table caption thead tbody tfoot tr td th col colgroup canvas progress meter details summary".split(" "));
  var SVG_ELEMENTS = new Set("svg g path rect circle ellipse line polyline polygon text tspan textpath defs lineargradient radialgradient stop use symbol clippath mask pattern title desc image marker".split(" "));
  var GLOBAL_ATTRS = new Set("class style title alt role dir lang hidden tabindex width height draggable translate".split(" "));
  var ELEMENT_ATTRS = {
    td: /* @__PURE__ */ new Set(["colspan", "rowspan", "headers"]),
    th: /* @__PURE__ */ new Set(["colspan", "rowspan", "headers", "scope", "abbr"]),
    col: /* @__PURE__ */ new Set(["span"]),
    colgroup: /* @__PURE__ */ new Set(["span"]),
    ol: /* @__PURE__ */ new Set(["start", "reversed", "type"]),
    li: /* @__PURE__ */ new Set(["value"]),
    img: /* @__PURE__ */ new Set(["loading", "decoding", "sizes"]),
    source: /* @__PURE__ */ new Set(["type", "media", "sizes"]),
    input: /* @__PURE__ */ new Set(["type", "value", "checked", "disabled", "readonly", "min", "max", "step", "placeholder", "maxlength", "size"]),
    button: /* @__PURE__ */ new Set(["type", "disabled", "value"]),
    select: /* @__PURE__ */ new Set(["disabled", "multiple", "size"]),
    option: /* @__PURE__ */ new Set(["value", "selected", "disabled", "label"]),
    optgroup: /* @__PURE__ */ new Set(["label", "disabled"]),
    textarea: /* @__PURE__ */ new Set(["rows", "cols", "placeholder", "disabled", "readonly", "maxlength"]),
    progress: /* @__PURE__ */ new Set(["value", "max"]),
    meter: /* @__PURE__ */ new Set(["value", "min", "max", "low", "high", "optimum"]),
    time: /* @__PURE__ */ new Set(["datetime"]),
    data: /* @__PURE__ */ new Set(["value"]),
    details: /* @__PURE__ */ new Set(["open"]),
    canvas: /* @__PURE__ */ new Set(),
    a: /* @__PURE__ */ new Set(["target", "rel"]),
    label: /* @__PURE__ */ new Set()
  };
  var SVG_ATTRS = new Set("viewbox xmlns xmlns:xlink preserveaspectratio d fill stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit stroke-opacity fill-opacity fill-rule clip-rule opacity transform x y x1 y1 x2 y2 cx cy r rx ry fx fy points offset stop-color stop-opacity gradientunits gradienttransform spreadmethod patternunits patterncontentunits patterntransform clip-path clippathunits mask maskunits maskcontentunits font-size font-family font-weight font-style text-anchor dominant-baseline alignment-baseline letter-spacing dx dy rotate textlength lengthadjust vector-effect shape-rendering color visibility display overflow marker-start marker-mid marker-end markerwidth markerheight markerunits refx refy orient filter".split(" "));
  var URL_ATTRS = /* @__PURE__ */ new Set(["src", "srcset", "href", "xlink:href", "poster"]);
  var BRIDGE_ATTRS = /* @__PURE__ */ new Set(["data-tux-inserted", "data-tux-sig"]);
  function compact(v) {
    return v.replace(/[\x00-\x20\x7f]+/g, "").toLowerCase();
  }
  var LOCAL_REF = /^(?:#[\w.-]+|url\(#[\w.-]+\)|none)$/;
  function safeUrl(v, tag, name) {
    const s = compact(v);
    if (tag === "use" || name === "href" && SVG_ELEMENTS.has(tag) && tag !== "image") return LOCAL_REF.test(v.trim());
    const m = /^([a-z][a-z0-9+.-]*):/.exec(s);
    if (!m) return true;
    const scheme = m[1];
    if (scheme === "http" || scheme === "https" || scheme === "blob") return true;
    return scheme === "data" && /^data:image\/(?:png|jpeg|jpg|gif|webp|avif|svg\+xml)[;,]/.test(s) && tag !== "a";
  }
  function safeSrcset(v, tag) {
    return v.split(",").every((part) => safeUrl(part.trim().split(/\s+/)[0] || "", tag, "src"));
  }
  function safeStyle(v) {
    const s = compact(v);
    return !/javascript:|vbscript:|livescript:|expression\(|@import|-moz-binding|behavior:|data:text\/html/.test(s);
  }
  function keepAttr(el, tag, svg, name, value) {
    if (name.indexOf("on") === 0 || BRIDGE_ATTRS.has(name)) return false;
    if (URL_ATTRS.has(name)) return name === "srcset" ? safeSrcset(value, tag) : safeUrl(value, tag, name);
    if (name === "style") return safeStyle(value);
    if ((name === "clip-path" || name === "mask" || name === "filter" || name === "fill" || name === "stroke" || name.indexOf("marker-") === 0) && /url\(/i.test(value)) return LOCAL_REF.test(value.trim().replace(/\s+/g, ""));
    if (GLOBAL_ATTRS.has(name) || name.indexOf("aria-") === 0 || name.indexOf("data-") === 0) return true;
    if (svg) return SVG_ATTRS.has(name);
    const own2 = ELEMENT_ATTRS[tag];
    return !!own2 && own2.has(name) && el.namespaceURI === "http://www.w3.org/1999/xhtml";
  }
  function cleanTree(root2) {
    const stack = [];
    for (let c = root2.firstChild; c; c = c.nextSibling) stack.push(c);
    while (stack.length) {
      const node = stack.pop();
      if (!node) break;
      if (node.nodeType === 3) continue;
      if (node.nodeType !== 1) {
        node.parentNode?.removeChild(node);
        continue;
      }
      const el = node;
      const tag = el.localName.toLowerCase();
      const svg = el.namespaceURI === "http://www.w3.org/2000/svg";
      const allowed = svg ? SVG_ELEMENTS.has(tag) : el.namespaceURI === "http://www.w3.org/1999/xhtml" && HTML_ELEMENTS.has(tag);
      if (!allowed) {
        el.parentNode?.removeChild(el);
        continue;
      }
      for (let i = el.attributes.length - 1; i >= 0; i--) {
        const a = el.attributes[i];
        if (!a) continue;
        if (!keepAttr(el, tag, svg, a.name.toLowerCase(), a.value)) el.removeAttribute(a.name);
      }
      for (let c = el.firstChild; c; c = c.nextSibling) stack.push(c);
    }
  }

  // typed/runtime/records.ts
  var OVERRIDE_LAYER = "turboux-override";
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
  function isActive(rec) {
    if (!isRecordObject(rec)) return false;
    const s = own(rec, "status");
    return s === void 0 ? true : s === "pending" || s === "requested";
  }
  function fnv(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return ("0000000" + h.toString(16)).slice(-8);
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
  function validValue(prop, v) {
    const k = cssName(prop);
    if (!k) return false;
    const s = String(v === void 0 || v === null ? "" : v).trim();
    return !!s && s.length <= LIMITS.value && !FORBIDDEN_VALUE.test(s) && PROPS[k].test(s);
  }
  function splitSelectorList(sel) {
    const out = [];
    let depth = 0, cur = "", q = "";
    for (const c of String(sel)) {
      if (q) {
        cur += c;
        if (c === q) q = "";
        continue;
      }
      if (c === '"' || c === "'") {
        q = c;
        cur += c;
        continue;
      }
      if (c === "(" || c === "[") depth++;
      if (c === ")" || c === "]") depth--;
      if (c === "," && depth === 0) {
        out.push(cur.trim());
        cur = "";
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  function findIdEntry(idMaps, id) {
    if (!Array.isArray(idMaps)) return null;
    for (const m of idMaps) {
      const els = isRecordObject(m) ? m["elements"] : null;
      if (!Array.isArray(els)) continue;
      for (const e of els) if (isRecordObject(e) && e["id"] === id && typeof e["selector"] === "string") return { id, selector: e["selector"] };
    }
    return null;
  }
  var NOT_INSERTED = ":not([data-tux-inserted]):not([data-tux-inserted] *)";
  function selectorFor(rec, opts = {}) {
    if (!isRecordObject(rec)) return null;
    const t = rec["target"];
    if (!isRecordObject(t)) return null;
    const stage = typeof opts.stage === "string" ? opts.stage : "body";
    let parts = null;
    if (rec["op"] === "insert") {
      const id = rec["id"];
      if (typeof id !== "string" || !INSERT_ID_RE.test(id)) return null;
      parts = [stage + ' [data-tux-inserted="' + id + '"]'];
    } else {
      const tid = t["id"], tpath = t["path"];
      const repeated = !!t["index"] || typeof tid === "string" && /\[\*\]/.test(tid);
      if (typeof tid === "string" && tid && !repeated) {
        const e = findIdEntry(opts.idMaps, tid);
        if (e && e.selector && !FORBIDDEN_SELECTOR.test(e.selector))
          parts = splitSelectorList(e.selector).map((p) => p.indexOf(stage) === 0 ? p : stage + " " + p);
      }
      if (!parts && typeof tpath === "string" && tpath && !FORBIDDEN_SELECTOR.test(tpath)) parts = [tpath];
      if (!parts || !parts.length) return null;
      if (opts.inserts) parts = parts.map((p) => p.indexOf("::") >= 0 ? p : p + NOT_INSERTED);
    }
    const state = rec["state"], stateKey2 = rec["stateKey"];
    if (!opts.unscoped && state && stateKey2) {
      const k = String(stateKey2).replace(/["\\]/g, "\\$&");
      parts = parts.map((p) => 'html[data-tux-key="' + k + '"] ' + p);
    }
    return parts.join(", ");
  }
  function declarations(css) {
    if (!isRecordObject(css)) return "";
    const out = [];
    for (const k of CSS_PROPS) {
      const v = css[k];
      if (v !== void 0) out.push(k + ":" + String(v) + " !important");
    }
    return out.join(";");
  }
  function cssText(records, opts = {}, validate = validRecord) {
    const lines = [];
    const list2 = [];
    if (Array.isArray(records)) for (const r of records) {
      const v = validate(r);
      if (v && isActive(v)) list2.push(v);
    }
    const inserts = list2.some((r) => r.op === "insert");
    for (const r of list2) {
      const d = declarations(r.css);
      if (!d) continue;
      const sel = selectorFor(r, { ...opts, inserts, unscoped: false });
      if (sel) lines.push(sel + "{" + d + "}");
    }
    return lines.join("\n");
  }
  function validRecord(r) {
    const v = validateRecord(r);
    return v.ok ? v.record : null;
  }
  function wrapLayer(rules) {
    return rules ? "@layer " + OVERRIDE_LAYER + "{\n" + rules + "\n}" : "";
  }

  // typed/runtime/bridge/inserts.ts
  var COMPONENTS = /* @__PURE__ */ new Map();
  for (const c of CFG.components) if (!COMPONENTS.has(c.id)) COMPONENTS.set(c.id, c);
  function ownTextNode(el) {
    for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && (c.nodeValue || "").trim()) return c;
    return null;
  }
  function propNode(root2, comp, name) {
    if (!comp) return null;
    let p = null, firstText = null;
    for (const x of comp.props) {
      if (x.kind === "text" && !firstText) firstText = x;
      if (x.name === name) p = x;
    }
    if (!p) return null;
    const sel = p.selector || '[data-tux-prop="' + p.name.replace(/["\\]/g, "") + '"]';
    try {
      if (root2.matches(sel)) return root2;
      const hit = root2.querySelector(sel);
      if (hit) return hit;
    } catch {
    }
    if (p !== firstText) return null;
    if (ownTextNode(root2)) return root2;
    for (const el of Array.from(root2.querySelectorAll("*"))) if (ownTextNode(el)) return el;
    return root2;
  }
  function setOwnText(el, text2) {
    if (!el.childElementCount) {
      if (el.textContent !== text2) el.textContent = text2;
      return;
    }
    const n = ownTextNode(el);
    if (n) {
      if (n.nodeValue !== text2) n.nodeValue = text2;
    } else el.insertBefore(document.createTextNode(text2), el.firstChild);
  }
  function insertSig(rec) {
    return fnv(JSON.stringify([rec.component, rec.text || null]));
  }
  function buildInsert(rec) {
    const comp = COMPONENTS.get(rec.component);
    if (!comp) return null;
    const t = document.createElement("template");
    t.innerHTML = comp.template;
    cleanTree(t.content);
    const root2 = t.content.firstElementChild;
    if (!root2) return null;
    const text2 = rec.text || {};
    for (const k of Object.keys(text2)) {
      const v = text2[k];
      const n = propNode(root2, comp, k);
      if (n && typeof v === "string") setOwnText(n, v);
    }
    root2.setAttribute("data-tux-inserted", rec.id);
    root2.setAttribute("data-tux-sig", insertSig(rec));
    return document.importNode(root2, true);
  }
  function insideInserted(el, own2) {
    for (let cur = own2 ? el : el ? el.parentElement : null; cur && cur.nodeType === 1; cur = cur.parentElement) if (cur.hasAttribute("data-tux-inserted")) return cur;
    return null;
  }
  function insertNode(id) {
    const st = stageEl();
    return st ? st.querySelector('[data-tux-inserted="' + String(id).replace(/[^0-9a-z-]/g, "") + '"]') : null;
  }
  var BURST_MAX = 30;
  var burst = { t: 0, n: 0 };
  var insertStats = { added: 0 };
  function applyInserts(inserts, key) {
    const st = stageEl();
    if (!st) return false;
    let changed = false;
    const want = /* @__PURE__ */ new Map();
    const order = [];
    for (const r of inserts) {
      if (r.state && r.stateKey && r.stateKey !== key) continue;
      if (!INSERT_ID_RE.test(r.id) || !COMPONENTS.has(r.component)) continue;
      want.set(r.id, r);
      order.push(r);
    }
    const seen = /* @__PURE__ */ new Set();
    for (const el of Array.from(st.querySelectorAll("[data-tux-inserted]"))) {
      const id = el.getAttribute("data-tux-inserted") || "";
      const r = want.get(id);
      if (!r || seen.has(id) || el.getAttribute("data-tux-sig") !== insertSig(r)) {
        if (el.parentNode) {
          el.parentNode.removeChild(el);
          changed = true;
        }
        continue;
      }
      seen.add(id);
    }
    const now = Date.now();
    if (now - burst.t > 1e3) {
      burst.t = now;
      burst.n = 0;
    }
    for (const r of order) {
      if (seen.has(r.id) || burst.n >= BURST_MAX) continue;
      const sel = selectorFor({ target: r.target }, { idMaps: CFG.ids, stage: STAGE_SEL, unscoped: true });
      let parent = null;
      if (sel) {
        try {
          for (const x of Array.from(document.querySelectorAll(sel))) if (st === x || st.contains(x) && !insideInserted(x, true)) {
            parent = x;
            break;
          }
        } catch {
          parent = null;
        }
      }
      if (!parent) continue;
      const node = buildInsert(r);
      if (!node) continue;
      const kids = parent.children;
      const at = typeof r.index === "number" ? Math.max(0, Math.min(r.index, kids.length)) : kids.length;
      parent.insertBefore(node, kids[at] || null);
      burst.n++;
      insertStats.added++;
      changed = true;
    }
    return changed;
  }

  // typed/runtime/bridge/overrides.ts
  var STYLE_ID = "tux-overrides";
  var OVR = {
    records: [],
    active: [],
    inserts: [],
    revision: 0,
    scoped: false,
    texts: false,
    css: false
  };
  var writerStats = { passes: 0 };
  var checked = /* @__PURE__ */ new WeakMap();
  function valid(r) {
    if (!isRecordObject(r)) return null;
    const c = checked.get(r);
    if (c !== void 0) return c;
    const v = r["op"] === "insert" && typeof r["id"] !== "string" ? null : validateRecord(r, { keepId: true });
    const out = v && v.ok ? v.record : null;
    checked.set(r, out);
    return out;
  }
  var idOpts = { idMaps: CFG.ids, stage: STAGE_SEL };
  function rulesOf(records) {
    return cssText(records, idOpts, valid);
  }
  var root = () => document.documentElement || null;
  function setKeyAttr(key) {
    const html = root();
    if (!html) return;
    if (key === null) html.removeAttribute("data-tux-key");
    else if (html.getAttribute("data-tux-key") !== key) html.setAttribute("data-tux-key", key);
  }
  var headObserver = null;
  function keepFirst(el) {
    if (typeof document.querySelector !== "function") return;
    let first = null;
    try {
      first = document.querySelector('style, link[rel~="stylesheet" i]');
    } catch {
      first = null;
    }
    if (first && first !== el && first.parentNode) first.parentNode.insertBefore(el, first);
  }
  function watchHead(on) {
    const head = document.head;
    if (on && !headObserver && head) {
      headObserver = observe(head, { childList: true }, () => {
        const el = document.getElementById(STYLE_ID);
        if (el) keepFirst(el);
      });
    } else if (!on && headObserver) {
      unobserve(headObserver);
      headObserver = null;
    }
  }
  function applyStyle() {
    const text2 = wrapLayer(rulesOf(OVR.records));
    if (typeof document.querySelectorAll === "function") {
      const all = Array.from(document.querySelectorAll("style#" + STYLE_ID));
      for (const extra of all.slice(1)) extra.parentNode?.removeChild(extra);
    }
    let el = typeof document.getElementById === "function" ? document.getElementById(STYLE_ID) : null;
    if (!text2) {
      if (el) el.textContent = "";
      watchHead(false);
      return;
    }
    if (!el) {
      el = document.createElement("style");
      el.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(el);
    }
    if (el.textContent !== text2) el.textContent = text2;
    keepFirst(el);
    watchHead(true);
  }
  function targets(rec) {
    const r = valid(rec) || (isRecordObject(rec) && rec["op"] === "insert" ? null : looseTarget(rec));
    if (!r) return [];
    if (r.state && r.stateKey && r.stateKey !== stateKey()) return [];
    const sel = selectorFor(r, { ...idOpts, unscoped: true });
    if (!sel) return [];
    const st = stageEl();
    const ins = r.op === "insert";
    try {
      return Array.from(document.querySelectorAll(sel)).filter((x) => !!st && st.contains(x) && (ins || !insideInserted(x, true)));
    } catch {
      return [];
    }
  }
  function looseTarget(rec) {
    if (!isRecordObject(rec)) return null;
    const v = validateRecord({ target: rec["target"], state: rec["state"], stateKey: rec["stateKey"], text: "" }, { keepId: true });
    return v.ok ? v.record : null;
  }
  var originals = /* @__PURE__ */ new Map();
  function ownTextNode2(el) {
    for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && (c.nodeValue || "").trim()) return c;
    return null;
  }
  function setText(el, text2) {
    if (!el.childElementCount) {
      if (!originals.has(el)) originals.set(el, el.textContent);
      if (el.textContent !== text2) el.textContent = text2;
      return;
    }
    const n = ownTextNode2(el);
    if (!n) return;
    if (!originals.has(el)) originals.set(el, n.nodeValue);
    if (n.nodeValue !== text2) n.nodeValue = text2;
  }
  var inline = /* @__PURE__ */ new Map();
  function inlineCount() {
    let n = 0;
    inline.forEach((m) => {
      n += m.size;
    });
    return n;
  }
  function styleOf(el) {
    const s = el.style;
    return s instanceof CSSStyleDeclaration ? s : null;
  }
  function applyInline() {
    const keep = /* @__PURE__ */ new Map();
    for (const r of OVR.active) {
      if (r.op === "insert") continue;
      const props = CSS_PROPS.filter((p) => r.css[p] !== void 0);
      if (!props.length) continue;
      for (const el of targets(r)) {
        const style = styleOf(el);
        if (!style) continue;
        for (const p of props) {
          const ours = r.css[p];
          if (ours === void 0) continue;
          let m = inline.get(el);
          const held2 = m ? m.get(p) : void 0;
          const cur = style.getPropertyValue(p), prio = style.getPropertyPriority(p);
          if (!held2 && prio !== "important") continue;
          let k = keep.get(el);
          if (!k) {
            k = /* @__PURE__ */ new Set();
            keep.set(el, k);
          }
          k.add(p);
          if (held2 && cur === held2.written && prio === "important" && held2.src === ours) continue;
          if (!m) {
            m = /* @__PURE__ */ new Map();
            inline.set(el, m);
          }
          const page = !held2 || cur !== held2.written || prio !== "important" ? { value: cur, priority: prio } : { value: held2.value, priority: held2.priority };
          style.setProperty(p, ours, "important");
          m.set(p, { value: page.value, priority: page.priority, src: ours, written: style.getPropertyValue(p) });
        }
      }
    }
    inline.forEach((m, el) => {
      const k = keep.get(el);
      m.forEach((h, p) => {
        if (k && k.has(p)) return;
        const style = styleOf(el);
        if (style && el.isConnected && style.getPropertyValue(p) === h.written) {
          if (h.value) style.setProperty(p, h.value, h.priority);
          else style.removeProperty(p);
        }
        m.delete(p);
      });
      if (!m.size) inline.delete(el);
    });
  }
  var observer = null;
  var textTimer = 0;
  var writing = false;
  var ovrTimer = 0;
  var observing = "";
  function applyPage() {
    textTimer = 0;
    writing = true;
    writerStats.passes++;
    const keep = /* @__PURE__ */ new Set();
    try {
      const st = stageEl();
      if (OVR.inserts.length || st && st.querySelector("[data-tux-inserted]")) applyInserts(OVR.inserts, stateKey());
      for (const r of OVR.active) {
        if (r.op === "insert" || typeof r.text !== "string") continue;
        const t = r.text;
        for (const el of targets(r)) {
          setText(el, t);
          keep.add(el);
        }
      }
      originals.forEach((t, el) => {
        if (keep.has(el)) return;
        if (el.isConnected) {
          if (!el.childElementCount) el.textContent = t;
          else {
            const n = ownTextNode2(el);
            if (n) n.nodeValue = t;
          }
        }
        originals.delete(el);
      });
      if (OVR.css || inline.size) applyInline();
    } finally {
      if (observer) observer.takeRecords();
      writing = false;
    }
  }
  function schedulePage() {
    if (!textTimer) textTimer = later(applyPage, 30);
  }
  function watch(trackTimerOn) {
    const need = OVR.texts || OVR.inserts.length > 0 || OVR.css;
    const st = stageEl();
    const mode = need ? OVR.css ? "css" : "dom" : "";
    if (observer && mode !== observing) {
      unobserve(observer);
      observer = null;
    }
    if (need && !observer && st) {
      const init = { childList: true, subtree: true, characterData: true };
      if (OVR.css) {
        init.attributes = true;
        init.attributeFilter = ["style"];
      }
      observer = observe(st, init, () => {
        if (!writing) schedulePage();
      });
      observing = mode;
    }
    const needTick = OVR.scoped || need;
    if (needTick && !ovrTimer && !trackTimerOn) ovrTimer = repeat(track, 250);
    else if ((!needTick || trackTimerOn) && ovrTimer) {
      cancelRepeat(ovrTimer);
      ovrTimer = 0;
    }
  }
  function resetWriter() {
    observer = null;
    observing = "";
    textTimer = 0;
    ovrTimer = 0;
    headObserver = null;
  }
  S.onKey = (key) => {
    if (OVR.scoped) setKeyAttr(key);
    if (OVR.texts || OVR.css || OVR.inserts.length) schedulePage();
  };
  function setOverrides(records, revision, trackTimerOn) {
    const list2 = [];
    if (Array.isArray(records)) for (const r of records) {
      const v = valid(r);
      if (v) list2.push(v);
    }
    OVR.records = list2;
    OVR.active = list2.filter(isActive);
    OVR.inserts = OVR.active.filter((r) => r.op === "insert");
    if (revision !== void 0) OVR.revision = revision;
    OVR.scoped = OVR.active.some((r) => !!(r.state && r.stateKey));
    OVR.texts = OVR.active.some((r) => r.op !== "insert" && typeof r.text === "string");
    OVR.css = OVR.active.some((r) => r.op !== "insert" && CSS_PROPS.some((p) => r.css[p] !== void 0));
    const html = root();
    if (OVR.scoped) setKeyAttr(stateKey());
    else if (html && html.hasAttribute("data-tux-key")) html.removeAttribute("data-tux-key");
    applyStyle();
    if (document.readyState !== "loading") {
      applyPage();
      watch(trackTimerOn);
    }
    S.current.key = void 0;
  }

  // typed/runtime/messages.ts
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
        const watch2 = bool(data, "watch");
        if (watch2 === null) return null;
        return watch2 === void 0 ? { tux } : { tux, watch: watch2 };
      }
      default:
        return null;
    }
  }

  // typed/runtime/bridge/index.ts
  (function main() {
    if (window.__tuxLive) return;
    if (RAW && typeof RAW === "object") RAW.embed = EMBED;
    const HOTKEYS = /* @__PURE__ */ new Set(["KeyI", "KeyC", "KeyA", "KeyG", "KeyE", "KeyP", "KeyH", "KeyX"]);
    let keyTarget = null;
    const isHotkey = (e) => {
      if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || !HOTKEYS.has(e.code)) return false;
      return e.code !== "KeyX" || CAN_POST;
    };
    const onKeyEvent = (ev) => {
      const e = ev;
      if (isHotkey(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.type !== "keydown" || e.repeat) return;
        if (e.code === "KeyX") post({ tux: "leave" });
        else if (keyTarget) keyTarget.hotkey(e.code);
        return;
      }
      if (keyTarget) keyTarget.key(e);
    };
    const KEY_TYPES = ["keydown", "keyup", "keypress"];
    const addKeys = () => {
      for (const t of KEY_TYPES) listen(window, t, onKeyEvent, true);
    };
    addKeys();
    if (ENTER) {
      try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k && k.indexOf("tux:") !== 0) localStorage.removeItem(k);
        }
        sessionStorage.clear();
      } catch {
      }
    }
    if (EMBED) {
      const chrome = CFG.project.stage.chrome;
      const ok = chrome.hide.filter((s) => {
        try {
          document.querySelector(s);
          return !/[{}<]/.test(s);
        } catch {
          return false;
        }
      });
      const css = chrome.css && !/<|@import|url\(/i.test(chrome.css) ? chrome.css : "";
      const textCss = (ok.length ? ok.join(",") + "{display:none !important}" : "") + css;
      if (textCss) {
        const es = document.createElement("style");
        es.id = "tux-embed";
        es.textContent = textCss;
        (document.head || document.documentElement).appendChild(es);
      }
    }
    const QUEUE_MAX = 64;
    let queue = [];
    const toOverlay = (m) => {
      const o = window.__tuxOverlay;
      if (o && typeof o.live === "function") o.live(m);
      else {
        queue.push(m);
        if (queue.length > QUEUE_MAX) queue.shift();
      }
    };
    const onMessage = (ev) => {
      const e = ev;
      if (e.source !== window.parent || e.origin !== ORIGIN) return;
      const m = parseMessage(e.data);
      if (!m) return;
      if (m.tux === "enter") void enter(m.state, m.reload === void 0 ? {} : { reload: m.reload });
      else toOverlay(m);
    };
    let trackTimer = 0;
    let started = false;
    const stageInfo = () => {
      const s = stageEl();
      if (!s) return null;
      const r = s.getBoundingClientRect();
      const dw = CFG.project.stage.designWidth || r.width || 1;
      return {
        x: Math.round(r.left * 100) / 100,
        y: Math.round(r.top * 100) / 100,
        width: Math.round(r.width * 100) / 100,
        height: Math.round(r.height * 100) / 100,
        scale: Math.round(r.width / dw * 1e4) / 1e4,
        window: [innerWidth, innerHeight]
      };
    };
    const startTracking = () => {
      if (!trackTimer) {
        watch(true);
        trackTimer = repeat(track, 250);
      }
    };
    let hideOn = false;
    const armHide = () => {
      if (!hideOn) {
        hideOn = true;
        listen(window, "pagehide", onHide);
      }
    };
    const onHide = () => {
      releaseAll();
      resetWriter();
      trackTimer = 0;
      hideOn = false;
      listen(window, "pageshow", onShow);
    };
    const onShow = (ev) => {
      if (!ev.persisted) return;
      unlisten(window, "pageshow", onShow);
      addKeys();
      armHide();
      if (FRAMED && started) listen(window, "message", onMessage);
      if (CAN_POST && started) startTracking();
      if (OVR.records.length) {
        applyStyle();
        applyPage();
        watch(!!trackTimer);
      }
    };
    async function start() {
      started = true;
      armHide();
      if (FRAMED) listen(window, "message", onMessage);
      const ready = await waitReady(3e4);
      if (CAN_POST) {
        post({ tux: "ready", project: CFG.project.id, build: CFG.build, ok: ready, embed: EMBED, entering: ENTER, stage: stageInfo() });
        startTracking();
      }
      if (ENTER) post(await enterInPlace(ENTER));
      track();
    }
    setOverrides(CFG.overrides ? CFG.overrides.records : [], CFG.overrides && CFG.overrides.revision !== null ? CFG.overrides.revision : void 0, false);
    const onDom = () => {
      unlisten(document, "DOMContentLoaded", onDom);
      if (OVR.records.length) {
        armHide();
        applyStyle();
        applyPage();
        watch(!!trackTimer);
      }
    };
    if (document.readyState === "loading") listen(document, "DOMContentLoaded", onDom);
    else onDom();
    if (CAN_POST || ENTER) void start();
    const api = {
      version: 2,
      framed: FRAMED,
      embed: EMBED,
      post,
      stateKey,
      screenFor: (key) => {
        const f = screenFor(key);
        return { screen: f.screen ? f.screen.id : null, candidates: f.candidates };
      },
      screenNow,
      current,
      track,
      // The overlay registers its key functions here (see "keys" above).
      keys: (target) => {
        keyTarget = target && typeof target.hotkey === "function" && typeof target.key === "function" ? target : null;
        return true;
      },
      enter: (id, opts) => enter(String(id), opts),
      entered: () => S.lastEntry,
      findState,
      findScreen,
      stage: stageInfo,
      recordId: (target, state) => recordId(target, state),
      takeQueue: () => {
        const q = queue;
        queue = [];
        return q;
      },
      stats: () => ({ passes: writerStats.passes, insertsAdded: insertStats.added, ...held(), queued: queue.length, inline: inlineCount() }),
      overrides: {
        list: () => OVR.records.slice(),
        revision: () => OVR.revision,
        set: (records, revision) => {
          setOverrides(records, typeof revision === "number" && Number.isFinite(revision) ? revision : void 0, !!trackTimer);
          if (OVR.records.length && document.readyState !== "loading") armHide();
        },
        css: (records) => rulesOf(records === void 0 ? OVR.records : records),
        selectorFor: (rec, unscoped, inserts) => selectorFor(valid(rec) || rec, { idMaps: CFG.ids, stage: STAGE_SEL, unscoped: !!unscoped, inserts: !!inserts }),
        validValue,
        elements: (rec) => targets(rec),
        active: isActive,
        apply: () => {
          applyStyle();
          applyPage();
        }
      },
      inserts: {
        components: () => Array.from(COMPONENTS.values()),
        component: (id) => COMPONENTS.get(id) || null,
        propNode: (root2, id, prop) => propNode(root2, COMPONENTS.get(id), prop),
        node: (id) => insertNode(id),
        inside: (el, own2) => insideInserted(el, own2)
      }
    };
    window.__tuxLive = api;
  })();
})();
