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

  // typed/runtime/harness.ts
  (function main() {
    const W = window;
    if (W["__tux"]) return;
    const cfg = isObj(window.__TUX_HARNESS__) ? window.__TUX_HARNESS__ : {};
    const RealDate = Date;
    const real = {
      setTimeout: window.setTimeout.bind(window),
      clearTimeout: window.clearTimeout.bind(window),
      setInterval: window.setInterval.bind(window),
      clearInterval: window.clearInterval.bind(window),
      requestAnimationFrame: window.requestAnimationFrame.bind(window),
      perfNow: performance.now.bind(performance),
      Date: RealDate,
      random: Math.random
    };
    const clock = get(cfg, "clock");
    let startMs = RealDate.parse(typeof clock === "string" && clock ? clock : "2026-12-01T12:00:00Z");
    if (!Number.isFinite(startMs)) startMs = RealDate.parse("2026-12-01T12:00:00Z");
    const FRAME = 16;
    let vnow = 0;
    function FakeDate(...a) {
      if (!new.target) return new RealDate(startMs + vnow).toString();
      if (a.length === 0) return new RealDate(startMs + vnow);
      return Reflect.construct(RealDate, a);
    }
    FakeDate.prototype = RealDate.prototype;
    const FD = FakeDate;
    FD.now = () => startMs + Math.floor(vnow);
    FD.parse = RealDate.parse;
    FD.UTC = RealDate.UTC;
    W["Date"] = FakeDate;
    try {
      performance.now = () => vnow;
    } catch {
    }
    const seedRaw = get(cfg, "seed");
    let seed = (seedRaw === null || seedRaw === void 0 ? 1 : Number(seedRaw)) >>> 0;
    Math.random = () => {
      seed = seed + 1831565813 >>> 0;
      let t = seed;
      t = Math.imul(t ^ t >>> 15, t | 1);
      t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
    const timers = /* @__PURE__ */ new Map();
    const frames = /* @__PURE__ */ new Map();
    let nextId = 1, seq = 0;
    const stats = { timers: 0, frames: 0, errors: 0 };
    function report(e) {
      stats.errors++;
      if (typeof window.reportError === "function") window.reportError(e);
      else real.setTimeout(() => {
        throw e;
      }, 0);
    }
    function addTimer(fn, delay, args, interval) {
      const id = nextId++;
      const d = Math.max(0, Number(delay) || 0);
      timers.set(id, { due: vnow + d, seq: seq++, fn, args, interval: interval ? Math.max(1, d) : 0 });
      return id;
    }
    W["setTimeout"] = (fn, delay, ...args) => addTimer(fn, delay, args, false);
    W["setInterval"] = (fn, delay, ...args) => addTimer(fn, delay, args, true);
    W["clearTimeout"] = W["clearInterval"] = (id) => {
      timers.delete(Number(id));
    };
    W["requestAnimationFrame"] = (fn) => {
      const id = nextId++;
      frames.set(id, fn);
      return id;
    };
    W["cancelAnimationFrame"] = (id) => {
      frames.delete(Number(id));
    };
    W["requestIdleCallback"] = (fn) => {
      const id = nextId++;
      frames.set(id, () => fn({ didTimeout: false, timeRemaining: () => 10 }));
      return id;
    };
    W["cancelIdleCallback"] = (id) => {
      frames.delete(Number(id));
    };
    const chan = new MessageChannel();
    const tickWaiters = [];
    chan.port1.onmessage = () => {
      const w = tickWaiters.shift();
      if (w) w();
    };
    function tick() {
      return new Promise((r) => {
        tickWaiters.push(r);
        chan.port2.postMessage(0);
      });
    }
    function nextTimer(t) {
      let best = null, bestId = 0;
      timers.forEach((x, id) => {
        if (x.due <= t && (!best || x.due < best.due || x.due === best.due && x.seq < best.seq)) {
          best = x;
          bestId = id;
        }
      });
      return best ? { x: best, id: bestId } : null;
    }
    async function runTimersUntil(t, state) {
      for (; ; ) {
        const n = nextTimer(t);
        if (!n) return;
        if (--state.budget < 0) throw new Error("tux harness: timer loop (more than 50000 callbacks in one advance)");
        const x = n.x;
        if (x.due > vnow) vnow = x.due;
        if (x.interval) {
          x.due += x.interval;
          x.seq = seq++;
        } else timers.delete(n.id);
        stats.timers++;
        try {
          if (typeof x.fn === "function") x.fn.apply(window, x.args);
          else (0, eval)(String(x.fn));
        } catch (e) {
          report(e);
        }
        await tick();
      }
    }
    function runFrame() {
      const items = Array.from(frames.values());
      frames.clear();
      stats.frames++;
      for (const f of items) {
        try {
          f(vnow);
        } catch (e) {
          report(e);
        }
      }
    }
    let lock = Promise.resolve();
    function advance(ms) {
      const run = lock.then(() => advanceNow(ms));
      lock = run.catch(() => void 0);
      return run;
    }
    async function advanceNow(msIn) {
      const ms = Math.max(0, Number(msIn) || 0);
      const target = vnow + ms, state = { budget: 5e4 };
      await tick();
      await runTimersUntil(vnow, state);
      while (vnow < target) {
        const step = Math.min(FRAME, target - vnow);
        const t = vnow + step;
        await runTimersUntil(t, state);
        vnow = t;
        runFrame();
        await tick();
      }
      return { now: vnow, timers: timers.size, frames: frames.size };
    }
    const mediaPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function play() {
      return Promise.resolve();
    };
    window.addEventListener("play", (e) => {
      const m = e.target;
      if (m instanceof HTMLMediaElement) {
        try {
          m.pause();
        } catch {
        }
      }
    }, true);
    function instant(opts) {
      if (opts && typeof opts === "object") {
        const o = { ...opts };
        o["behavior"] = "instant";
        return o;
      }
      return opts;
    }
    const EP = Element.prototype;
    for (const name of ["scrollIntoView", "scrollTo", "scrollBy", "scroll"]) {
      const f = EP[name];
      if (typeof f === "function") EP[name] = function(...a) {
        return a.length > 1 ? f.call(this, a[0], a[1]) : f.call(this, instant(a[0]));
      };
      const w = W[name];
      if (typeof w === "function" && name !== "scrollIntoView") W[name] = (...a) => a.length > 1 ? w.call(window, a[0], a[1]) : w.call(window, instant(a[0]));
    }
    function addStyle() {
      const s = document.createElement("style");
      s.id = "tux-harness-style";
      s.textContent = "*,*::before,*::after{scroll-behavior:auto !important;caret-color:transparent !important}";
      (document.head || document.documentElement).appendChild(s);
    }
    if (document.documentElement) addStyle();
    else document.addEventListener("DOMContentLoaded", addStyle);
    function realWait(ms) {
      return new Promise((r) => {
        real.setTimeout(r, ms);
      });
    }
    function waitFor(cond, ms) {
      const t0 = real.perfNow();
      return new Promise((r) => {
        const loop = () => {
          if (cond() || real.perfNow() - t0 > ms) {
            r(cond());
            return;
          }
          real.setTimeout(loop, 20);
        };
        loop();
      });
    }
    function freezeAnimations() {
      let n = 0;
      for (const a of document.getAnimations ? document.getAnimations() : []) {
        try {
          const t = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null;
          if (t && Number.isFinite(Number(t.endTime))) a.finish();
          else {
            a.pause();
            a.currentTime = 0;
          }
          n++;
        } catch {
        }
      }
      return n;
    }
    async function freeze(opts) {
      const timeout = opts && opts.timeout || 4e3;
      const media = Array.from(document.querySelectorAll("video,audio"));
      for (const m of media) {
        try {
          m.pause();
          if (m.currentTime !== 0) m.currentTime = 0;
        } catch {
        }
      }
      await waitFor(() => media.every((m) => !m.seeking && (m.readyState >= 2 || m.networkState === 3 || m.networkState === 0 || !m.currentSrc)), timeout);
      if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, realWait(timeout)]);
      const imgs = Array.from(document.images);
      await waitFor(() => imgs.every((i) => i.complete), timeout);
      await Promise.all(imgs.map((i) => i.complete && i.naturalWidth && i.decode ? i.decode().catch(() => void 0) : null));
      const n = freezeAnimations();
      await new Promise((r) => {
        real.requestAnimationFrame(() => {
          real.requestAnimationFrame(r);
        });
      });
      return { animations: n, media: media.length, images: imgs.length };
    }
    function fnv(s) {
      let h = 2166136261;
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
      }
      return ("0000000" + h.toString(16)).slice(-8);
    }
    function baseDir() {
      const h = (location.href.split("#")[0] || "").split("?")[0] || "";
      return h.slice(0, h.lastIndexOf("/") + 1);
    }
    function norm(v, max) {
      const s = String(v).split(baseDir()).join("");
      if (s.length > (max || 120)) return "hash:" + fnv(s) + ":" + s.length;
      return s;
    }
    const r2 = (x) => Math.round(x * 100) / 100;
    function canvasInk(c) {
      try {
        const w = Math.max(1, Math.min(64, c.width)), h = Math.max(1, Math.min(64, c.height));
        const t = document.createElement("canvas");
        t.width = w;
        t.height = h;
        const x = t.getContext("2d");
        if (!x) return null;
        x.drawImage(c, 0, 0, w, h);
        const d = x.getImageData(0, 0, w, h).data;
        for (let i = 3; i < d.length; i += 4) if (d[i] !== 0) return true;
        return false;
      } catch {
        return null;
      }
    }
    const STYLE = ["color", "backgroundColor", "backgroundImage", "fontFamily", "fontSize", "fontWeight", "opacity", "borderRadius", "visibility"];
    function stageOf(opts) {
      return document.querySelector(opts.stage || "body");
    }
    function measure(optsIn) {
      const opts = optsIn || {};
      const S = stageOf(opts);
      if (!S) throw new Error("tux harness: stage not found: " + String(opts.stage));
      const sr = S.getBoundingClientRect();
      const dw = opts.designWidth || sr.width, dh = opts.designHeight || sr.height;
      const kx = sr.width / dw, ky = sr.height / dh, maxText = opts.maxText || 80;
      const paths = /* @__PURE__ */ new Map();
      paths.set(S, "");
      const out = [];
      const canvases = [];
      for (const el of Array.from(S.querySelectorAll("*"))) {
        const p = el.parentElement;
        let idx = 1;
        for (let s = el.previousElementSibling; s; s = s.previousElementSibling) idx++;
        const tag = el.tagName.toLowerCase();
        const path = (p && paths.get(p) || "") + ">" + tag + ":nth-child(" + idx + ")";
        paths.set(el, path);
        let rect = null;
        if (el.getClientRects().length) {
          const r = el.getBoundingClientRect();
          rect = [r2((r.left - sr.left) / kx), r2((r.top - sr.top) / ky), r2(r.width / kx), r2(r.height / ky)];
        }
        let text = "";
        for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) text += c.nodeValue;
        text = text.replace(/\s+/g, " ").trim().slice(0, maxText);
        const cs = getComputedStyle(el), st = {};
        for (const k of STYLE) st[k] = k === "backgroundImage" ? norm(cs[k]) : cs[k];
        const cn = el.className;
        const cls = typeof cn === "string" ? cn : el.getAttribute("class") || "";
        const e = { path: path.slice(1), tag, cls: cls.trim(), rect, text, style: st };
        const src = el.getAttribute("src") || el.getAttribute("href");
        if (src && (tag === "img" || tag === "video" || tag === "image" || tag === "source")) {
          const m = el;
          e.src = norm(m.currentSrc || (tag === "image" ? src : m.src || src));
        }
        if (el instanceof HTMLCanvasElement) canvases.push({ e, el });
        out.push(e);
      }
      for (const c of canvases) c.e.ink = canvasInk(c.el);
      if (canvases.some((c) => c.e.ink === false)) {
        runFrame();
        for (const c of canvases) if (c.e.ink === false) c.e.ink = canvasInk(c.el);
      }
      return { stage: { selector: opts.stage, rect: [r2(sr.left), r2(sr.top), r2(sr.width), r2(sr.height)], scale: r2(kx * 1e4) / 1e4 }, elements: out };
    }
    function rects(selectors, optsIn) {
      const opts = optsIn || {};
      const S = stageOf(opts);
      if (!S) throw new Error("tux harness: stage not found: " + String(opts.stage));
      const sr = S.getBoundingClientRect();
      const kx = sr.width / (opts.designWidth || sr.width), ky = sr.height / (opts.designHeight || sr.height);
      const out = [];
      for (const sel of Array.isArray(selectors) ? selectors : []) {
        let found = [];
        try {
          found = Array.from(S.querySelectorAll(String(sel)));
        } catch {
          found = [];
        }
        for (const el of found) {
          const r = el.getBoundingClientRect();
          if (r.width && r.height) out.push({ selector: String(sel), rect: [r2((r.left - sr.left) / kx), r2((r.top - sr.top) / ky), r2(r.width / kx), r2(r.height / ky)] });
        }
      }
      return out;
    }
    W["__tux"] = {
      version: 1,
      advance,
      flush: () => advance(0),
      frame: () => advance(FRAME),
      now: () => vnow,
      pending: () => ({ timers: timers.size, frames: frames.size }),
      stats: () => ({ timers: stats.timers, frames: stats.frames, errors: stats.errors }),
      freeze,
      freezeAnimations,
      measure,
      rects,
      real,
      realPlay: mediaPlay
    };
  })();
})();
