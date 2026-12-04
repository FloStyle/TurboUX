/* tux harness: makes a page deterministic for pictures and geometry.
 * Plain browser JavaScript, generic (no project fact in here). It must run
 * before the page scripts: the golden runner adds it as a CDP init script; a
 * build can put it first in <head> as <script id="tux-harness">.
 *
 * Config: window.__TUX_HARNESS__ = { clock: ISO string, seed: number } set
 * before this script. Defaults: clock 2026-12-01T12:00:00Z, seed 1.
 *
 * What it does and why:
 * - Virtual clock. Date, performance.now, setTimeout, setInterval,
 *   requestAnimationFrame and requestIdleCallback run on a clock that moves
 *   only when __tux.advance(ms) is called. Real waiting is not repeatable:
 *   countdowns, timed sequences and render loops would differ on each run.
 * - Seeded Math.random, so "random" content is the same on each run.
 * - Media do not play: a playing video shows a different frame on each run.
 * - Smooth scrolling is turned into instant scrolling (it runs on real time).
 * - __tux.freeze() ends finite CSS animations and transitions, stops infinite
 *   ones at time 0 and puts videos at time 0, just before a picture.
 * - __tux.measure() returns the geometry of the elements under the stage.
 */
(function () {
  'use strict';
  if (window.__tux) return; // injected twice (init script + build tag): keep the first one
  var cfg = window.__TUX_HARNESS__ || {};
  var RealDate = Date;
  var real = {
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
    setInterval: window.setInterval.bind(window),
    clearInterval: window.clearInterval.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    perfNow: performance.now.bind(performance),
    Date: RealDate,
    random: Math.random,
  };
  var startMs = RealDate.parse(cfg.clock || '2026-12-01T12:00:00Z');
  if (!isFinite(startMs)) startMs = RealDate.parse('2026-12-01T12:00:00Z');
  var FRAME = 16; // one rAF frame of virtual time
  var vnow = 0;   // virtual ms since page start

  // ---------- Date ----------
  function FakeDate() {
    var a = Array.prototype.slice.call(arguments);
    if (!new.target) return new RealDate(startMs + vnow).toString();
    if (a.length === 0) return new RealDate(startMs + vnow);
    return new (Function.prototype.bind.apply(RealDate, [null].concat(a)))();
  }
  FakeDate.prototype = RealDate.prototype;
  FakeDate.now = function () { return startMs + Math.floor(vnow); };
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  window.Date = FakeDate;
  try { performance.now = function () { return vnow; }; } catch (e) { /* read-only in some engines */ }

  // ---------- Math.random (mulberry32) ----------
  var seed = (cfg.seed == null ? 1 : cfg.seed) >>> 0;
  Math.random = function () {
    seed = (seed + 0x6D2B79F5) >>> 0;
    var t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // ---------- timers ----------
  var timers = new Map(); // id -> {due, seq, fn, args, interval}
  var frames = new Map(); // id -> fn (rAF and idle callbacks)
  var nextId = 1, seq = 0, stats = { timers: 0, frames: 0, errors: 0 };
  function report(e) {
    stats.errors++;
    // Keep the browser behavior: an error in a callback is an uncaught error, it does not stop the clock.
    if (typeof window.reportError === 'function') window.reportError(e);
    else real.setTimeout(function () { throw e; }, 0);
  }
  function addTimer(fn, delay, args, interval) {
    var id = nextId++;
    var d = Math.max(0, Number(delay) || 0);
    timers.set(id, { due: vnow + d, seq: seq++, fn: fn, args: args, interval: interval ? Math.max(1, d) : 0 });
    return id;
  }
  window.setTimeout = function (fn, delay) { return addTimer(fn, delay, Array.prototype.slice.call(arguments, 2), false); };
  window.setInterval = function (fn, delay) { return addTimer(fn, delay, Array.prototype.slice.call(arguments, 2), true); };
  window.clearTimeout = window.clearInterval = function (id) { timers.delete(id); };
  window.requestAnimationFrame = function (fn) { var id = nextId++; frames.set(id, fn); return id; };
  window.cancelAnimationFrame = function (id) { frames.delete(id); };
  window.requestIdleCallback = function (fn) { var id = nextId++; frames.set(id, function () { fn({ didTimeout: false, timeRemaining: function () { return 10; } }); }); return id; };
  window.cancelIdleCallback = function (id) { frames.delete(id); };

  // A real macrotask between two callbacks. Promise continuations (await) of the page run in the
  // microtask checkpoint before it, as in a real event loop; without it an async sequence
  // (await sleep(...) chains) would move one step per advance() call only.
  // MessageChannel, not setTimeout: no 4 ms clamp, so a long advance stays fast.
  var chan = new MessageChannel(), tickWaiters = [];
  chan.port1.onmessage = function () { var w = tickWaiters.shift(); if (w) w(); };
  function tick() { return new Promise(function (r) { tickWaiters.push(r); chan.port2.postMessage(0); }); }
  function nextTimer(t) {
    var best = null, bestId = 0;
    timers.forEach(function (x, id) { if (x.due <= t && (!best || x.due < best.due || (x.due === best.due && x.seq < best.seq))) { best = x; bestId = id; } });
    return best ? { x: best, id: bestId } : null;
  }
  async function runTimersUntil(t, state) {
    for (;;) {
      var n = nextTimer(t);
      if (!n) return;
      if (--state.budget < 0) throw new Error('tux harness: timer loop (more than 50000 callbacks in one advance)');
      var x = n.x;
      if (x.due > vnow) vnow = x.due;
      if (x.interval) { x.due += x.interval; x.seq = seq++; } else timers.delete(n.id);
      stats.timers++;
      try { if (typeof x.fn === 'function') x.fn.apply(window, x.args); else (0, eval)(String(x.fn)); } catch (e) { report(e); }
      await tick();
    }
  }
  function runFrame() {
    var list = Array.from(frames.entries());
    frames.clear();
    stats.frames++;
    for (var i = 0; i < list.length; i++) { try { list[i][1](vnow); } catch (e) { report(e); } }
  }
  // Move virtual time by ms: timers fire in due order, one rAF frame per 16 ms step.
  // Calls are queued: two advance() calls never run at the same time.
  var lock = Promise.resolve();
  function advance(ms) {
    var run = lock.then(function () { return advanceNow(ms); });
    lock = run.catch(function () {});
    return run;
  }
  async function advanceNow(ms) {
    ms = Math.max(0, Number(ms) || 0);
    var target = vnow + ms, state = { budget: 50000 };
    await tick();
    await runTimersUntil(vnow, state);
    while (vnow < target) {
      var step = Math.min(FRAME, target - vnow);
      var t = vnow + step;
      await runTimersUntil(t, state);
      vnow = t;
      runFrame();
      await tick();
    }
    return { now: vnow, timers: timers.size, frames: frames.size };
  }

  // ---------- media ----------
  var mediaPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    // Report "playing" to the page but keep the element still; events that depend on playback never fire.
    return Promise.resolve();
  };
  window.addEventListener('play', function (e) { var m = e.target; if (m && m.pause) { try { m.pause(); } catch (x) { /* ignore */ } } }, true);

  // ---------- smooth scroll ----------
  function instant(opts) {
    if (opts && typeof opts === 'object') { var o = {}; for (var k in opts) o[k] = opts[k]; o.behavior = 'instant'; return o; }
    return opts;
  }
  ['scrollIntoView', 'scrollTo', 'scrollBy', 'scroll'].forEach(function (name) {
    var f = Element.prototype[name];
    if (f) Element.prototype[name] = function (a, b) { return arguments.length > 1 ? f.call(this, a, b) : f.call(this, instant(a)); };
    var w = window[name];
    if (w && name !== 'scrollIntoView') window[name] = function (a, b) { return arguments.length > 1 ? w.call(window, a, b) : w.call(window, instant(a)); };
  });
  function addStyle() {
    var s = document.createElement('style');
    s.id = 'tux-harness-style';
    s.textContent = '*,*::before,*::after{scroll-behavior:auto !important;caret-color:transparent !important}';
    (document.head || document.documentElement).appendChild(s);
  }
  if (document.documentElement) addStyle(); else document.addEventListener('DOMContentLoaded', addStyle);

  // ---------- freeze ----------
  function realWait(ms) { return new Promise(function (r) { real.setTimeout(r, ms); }); }
  function waitFor(cond, ms) {
    var t0 = real.perfNow();
    return new Promise(function (r) {
      (function loop() { if (cond() || real.perfNow() - t0 > ms) return r(cond()); real.setTimeout(loop, 20); })();
    });
  }
  function freezeAnimations() {
    var n = 0;
    (document.getAnimations ? document.getAnimations() : []).forEach(function (a) {
      try {
        var t = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null;
        if (t && isFinite(t.endTime)) a.finish(); else { a.pause(); a.currentTime = 0; }
        n++;
      } catch (e) { /* an animation with no effect: nothing to freeze */ }
    });
    return n;
  }
  async function freeze(opts) {
    opts = opts || {};
    var timeout = opts.timeout || 4000;
    var media = Array.prototype.slice.call(document.querySelectorAll('video,audio'));
    media.forEach(function (m) { try { m.pause(); if (m.currentTime !== 0) m.currentTime = 0; } catch (e) { /* ignore */ } });
    await waitFor(function () { return media.every(function (m) { return !m.seeking && (m.readyState >= 2 || m.networkState === 3 || m.networkState === 0 || !m.currentSrc); }); }, timeout);
    if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, realWait(timeout)]);
    var imgs = Array.prototype.slice.call(document.images);
    await waitFor(function () { return imgs.every(function (i) { return i.complete; }); }, timeout);
    await Promise.all(imgs.map(function (i) { return i.complete && i.naturalWidth && i.decode ? i.decode().catch(function () {}) : null; }));
    var n = freezeAnimations();
    // Two real frames so the compositor shows the frozen state before the picture.
    await new Promise(function (r) { real.requestAnimationFrame(function () { real.requestAnimationFrame(r); }); });
    return { animations: n, media: media.length, images: imgs.length };
  }

  // ---------- geometry ----------
  function fnv(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ('0000000' + h.toString(16)).slice(-8);
  }
  function baseDir() { var h = location.href.split('#')[0].split('?')[0]; return h.slice(0, h.lastIndexOf('/') + 1); }
  // URLs are made relative to the page folder, so the same page served on another port or path gives the same value.
  function norm(v, max) {
    if (v == null) return v;
    v = String(v).split(baseDir()).join('');
    if (v.length > (max || 120)) return 'hash:' + fnv(v) + ':' + v.length;
    return v;
  }
  var r2 = function (x) { return Math.round(x * 100) / 100; };
  function canvasInk(c) {
    try {
      var w = Math.max(1, Math.min(64, c.width)), h = Math.max(1, Math.min(64, c.height));
      var t = document.createElement('canvas'); t.width = w; t.height = h;
      var x = t.getContext('2d'); x.drawImage(c, 0, 0, w, h);
      var d = x.getImageData(0, 0, w, h).data;
      for (var i = 3; i < d.length; i += 4) if (d[i] !== 0) return true;
      return false;
    } catch (e) { return null; }
  }
  var STYLE = ['color', 'backgroundColor', 'backgroundImage', 'fontFamily', 'fontSize', 'fontWeight', 'opacity', 'borderRadius', 'visibility'];
  function measure(opts) {
    opts = opts || {};
    var S = document.querySelector(opts.stage || 'body');
    if (!S) throw new Error('tux harness: stage not found: ' + opts.stage);
    var sr = S.getBoundingClientRect();
    var dw = opts.designWidth || sr.width, dh = opts.designHeight || sr.height;
    var kx = sr.width / dw, ky = sr.height / dh, maxText = opts.maxText || 80;
    var paths = new Map(); paths.set(S, '');
    var out = [];
    var all = S.querySelectorAll('*');
    var canvases = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i], p = el.parentElement;
      var idx = 1; for (var s = el.previousElementSibling; s; s = s.previousElementSibling) idx++;
      var tag = el.tagName.toLowerCase();
      var path = (paths.get(p) || '') + '>' + tag + ':nth-child(' + idx + ')';
      paths.set(el, path);
      var rect = null;
      if (el.getClientRects().length) {
        var r = el.getBoundingClientRect();
        rect = [r2((r.left - sr.left) / kx), r2((r.top - sr.top) / ky), r2(r.width / kx), r2(r.height / ky)];
      }
      var text = '';
      for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) text += c.nodeValue;
      text = text.replace(/\s+/g, ' ').trim().slice(0, maxText);
      var cs = getComputedStyle(el), st = {};
      for (var j = 0; j < STYLE.length; j++) st[STYLE[j]] = STYLE[j] === 'backgroundImage' ? norm(cs[STYLE[j]]) : cs[STYLE[j]];
      var cls = typeof el.className === 'string' ? el.className : (el.getAttribute('class') || '');
      var e = { path: path.slice(1), tag: tag, cls: cls.trim(), rect: rect, text: text, style: st };
      var src = el.getAttribute('src') || el.getAttribute('href');
      if (src && (tag === 'img' || tag === 'video' || tag === 'image' || tag === 'source')) e.src = norm(el.currentSrc || (tag === 'image' ? src : el.src || src));
      if (tag === 'canvas') canvases.push(e), e._el = el;
      out.push(e);
    }
    canvases.forEach(function (e) { e.ink = canvasInk(e._el); });
    // A WebGL canvas may be cleared after it is shown; draw one frame at the same time and read it in the same task.
    if (canvases.some(function (e) { return e.ink === false; })) {
      runFrame();
      canvases.forEach(function (e) { if (e.ink === false) e.ink = canvasInk(e._el); });
    }
    canvases.forEach(function (e) { delete e._el; });
    return { stage: { selector: opts.stage, rect: [r2(sr.left), r2(sr.top), r2(sr.width), r2(sr.height)], scale: r2(kx * 10000) / 10000 }, elements: out };
  }
  function rects(selectors, opts) {
    opts = opts || {};
    var S = document.querySelector(opts.stage || 'body');
    var sr = S.getBoundingClientRect();
    var kx = sr.width / (opts.designWidth || sr.width), ky = sr.height / (opts.designHeight || sr.height);
    var out = [];
    (selectors || []).forEach(function (sel) {
      var list = [];
      try { list = S.querySelectorAll(sel); } catch (e) { list = []; }
      Array.prototype.forEach.call(list, function (el) {
        var r = el.getBoundingClientRect();
        if (r.width && r.height) out.push({ selector: sel, rect: [r2((r.left - sr.left) / kx), r2((r.top - sr.top) / ky), r2(r.width / kx), r2(r.height / ky)] });
      });
    });
    return out;
  }

  window.__tux = {
    version: 1,
    advance: advance,
    flush: function () { return advance(0); },
    frame: function () { return advance(FRAME); },
    now: function () { return vnow; },
    pending: function () { return { timers: timers.size, frames: frames.size }; },
    stats: function () { return { timers: stats.timers, frames: stats.frames, errors: stats.errors }; },
    freeze: freeze,
    freezeAnimations: freezeAnimations,
    measure: measure,
    rects: rects,
    real: real,
    realPlay: mediaPlay,
  };
})();
