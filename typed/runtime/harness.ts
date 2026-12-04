// tux harness: makes a page deterministic for pictures and geometry. Generic: no project fact in
// here. It must run before the page scripts: the golden runner adds it as a CDP init script; a
// build can put it first in <head> as <script id="tux-harness">.
//
// Config: window.__TUX_HARNESS__ = { clock: ISO string, seed: number }, set before this script.
// Defaults: clock 2026-12-01T12:00:00Z, seed 1.
//
// What it does and why:
// - Virtual clock. Date, performance.now, setTimeout, setInterval, requestAnimationFrame and
//   requestIdleCallback run on a clock that moves only when __tux.advance(ms) is called. Real
//   waiting is not repeatable: countdowns, timed sequences and render loops would differ on each run.
// - Seeded Math.random, so "random" content is the same on each run.
// - Media do not play: a playing video shows a different frame on each run.
// - Smooth scrolling is turned into instant scrolling (it runs on real time).
// - __tux.freeze() ends finite CSS animations and transitions, stops infinite ones at time 0 and
//   puts videos at time 0, just before a picture.
// - __tux.measure() returns the geometry of the elements under the stage.

import './api';
import { isObj, get } from './guards';

type Callback = (...args: unknown[]) => unknown;
interface Timer { due: number; seq: number; fn: unknown; args: unknown[]; interval: number }
interface MeasureOptions { stage?: string; designWidth?: number; designHeight?: number; maxText?: number }
type Rect4 = [number, number, number, number];
interface Measured { path: string; tag: string; cls: string; rect: Rect4 | null; text: string; style: { [k: string]: string }; src?: string; ink?: boolean | null }

(function main(): void {
  const W = window as unknown as { [k: string]: unknown } & Window;
  if (W['__tux']) return; // injected twice (init script + build tag): keep the first one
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
    random: Math.random,
  };
  const clock = get(cfg, 'clock');
  let startMs = RealDate.parse(typeof clock === 'string' && clock ? clock : '2026-12-01T12:00:00Z');
  if (!Number.isFinite(startMs)) startMs = RealDate.parse('2026-12-01T12:00:00Z');
  const FRAME = 16; // one rAF frame of virtual time
  let vnow = 0;     // virtual ms since page start

  // ---------- Date ----------
  function FakeDate(this: unknown, ...a: unknown[]): unknown {
    if (!new.target) return new RealDate(startMs + vnow).toString();
    if (a.length === 0) return new RealDate(startMs + vnow);
    return Reflect.construct(RealDate, a);
  }
  FakeDate.prototype = RealDate.prototype;
  const FD = FakeDate as unknown as { now: () => number; parse: (s: string) => number; UTC: typeof Date.UTC };
  FD.now = () => startMs + Math.floor(vnow);
  FD.parse = RealDate.parse;
  FD.UTC = RealDate.UTC;
  W['Date'] = FakeDate;
  try { performance.now = () => vnow; } catch { /* read-only in some engines */ }

  // ---------- Math.random (mulberry32) ----------
  const seedRaw = get(cfg, 'seed');
  let seed = (seedRaw === null || seedRaw === undefined ? 1 : Number(seedRaw)) >>> 0;
  Math.random = () => {
    seed = (seed + 0x6D2B79F5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // ---------- timers ----------
  const timers = new Map<number, Timer>();
  const frames = new Map<number, (t: number) => void>(); // rAF and idle callbacks
  let nextId = 1, seq = 0;
  const stats = { timers: 0, frames: 0, errors: 0 };
  function report(e: unknown): void {
    stats.errors++;
    // Keep the browser behavior: an error in a callback is an uncaught error, it does not stop the clock.
    if (typeof window.reportError === 'function') window.reportError(e);
    else real.setTimeout(() => { throw e; }, 0);
  }
  function addTimer(fn: unknown, delay: unknown, args: unknown[], interval: boolean): number {
    const id = nextId++;
    const d = Math.max(0, Number(delay) || 0);
    timers.set(id, { due: vnow + d, seq: seq++, fn, args, interval: interval ? Math.max(1, d) : 0 });
    return id;
  }
  W['setTimeout'] = (fn: unknown, delay?: unknown, ...args: unknown[]) => addTimer(fn, delay, args, false);
  W['setInterval'] = (fn: unknown, delay?: unknown, ...args: unknown[]) => addTimer(fn, delay, args, true);
  W['clearTimeout'] = W['clearInterval'] = (id: unknown) => { timers.delete(Number(id)); };
  W['requestAnimationFrame'] = (fn: (t: number) => void) => { const id = nextId++; frames.set(id, fn); return id; };
  W['cancelAnimationFrame'] = (id: unknown) => { frames.delete(Number(id)); };
  W['requestIdleCallback'] = (fn: (d: { didTimeout: boolean; timeRemaining: () => number }) => void) => {
    const id = nextId++;
    frames.set(id, () => fn({ didTimeout: false, timeRemaining: () => 10 }));
    return id;
  };
  W['cancelIdleCallback'] = (id: unknown) => { frames.delete(Number(id)); };

  // A real macrotask between two callbacks. Promise continuations (await) of the page run in the
  // microtask checkpoint before it, as in a real event loop; without it an async sequence
  // (await sleep(...) chains) would move one step per advance() call only.
  // MessageChannel, not setTimeout: no 4 ms clamp, so a long advance stays fast.
  const chan = new MessageChannel();
  const tickWaiters: (() => void)[] = [];
  chan.port1.onmessage = () => { const w = tickWaiters.shift(); if (w) w(); };
  function tick(): Promise<void> { return new Promise(r => { tickWaiters.push(r); chan.port2.postMessage(0); }); }
  function nextTimer(t: number): { x: Timer; id: number } | null {
    let best: Timer | null = null, bestId = 0;
    timers.forEach((x, id) => { if (x.due <= t && (!best || x.due < best.due || (x.due === best.due && x.seq < best.seq))) { best = x; bestId = id; } });
    return best ? { x: best, id: bestId } : null;
  }
  async function runTimersUntil(t: number, state: { budget: number }): Promise<void> {
    for (;;) {
      const n = nextTimer(t);
      if (!n) return;
      if (--state.budget < 0) throw new Error('tux harness: timer loop (more than 50000 callbacks in one advance)');
      const x = n.x;
      if (x.due > vnow) vnow = x.due;
      if (x.interval) { x.due += x.interval; x.seq = seq++; } else timers.delete(n.id);
      stats.timers++;
      // A string callback is page code given to setTimeout: it runs as the browser would run it.
      try { if (typeof x.fn === 'function') (x.fn as Callback).apply(window, x.args); else (0, eval)(String(x.fn)); } catch (e: unknown) { report(e); }
      await tick();
    }
  }
  function runFrame(): void {
    const items = Array.from(frames.values());
    frames.clear();
    stats.frames++;
    for (const f of items) { try { f(vnow); } catch (e: unknown) { report(e); } }
  }
  // Move virtual time by ms: timers fire in due order, one rAF frame per 16 ms step.
  // Calls are queued: two advance() calls never run at the same time.
  let lock: Promise<unknown> = Promise.resolve();
  function advance(ms: unknown): Promise<{ now: number; timers: number; frames: number }> {
    const run = lock.then(() => advanceNow(ms));
    lock = run.catch(() => undefined);
    return run;
  }
  async function advanceNow(msIn: unknown): Promise<{ now: number; timers: number; frames: number }> {
    const ms = Math.max(0, Number(msIn) || 0);
    const target = vnow + ms, state = { budget: 50000 };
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

  // ---------- media ----------
  const mediaPlay = HTMLMediaElement.prototype.play;
  // Report "playing" to the page but keep the element still; events that depend on playback never fire.
  HTMLMediaElement.prototype.play = function play(): Promise<void> { return Promise.resolve(); };
  window.addEventListener('play', e => { const m = e.target; if (m instanceof HTMLMediaElement) { try { m.pause(); } catch { /* ignore */ } } }, true);

  // ---------- smooth scroll ----------
  function instant(opts: unknown): unknown {
    if (opts && typeof opts === 'object') { const o: { [k: string]: unknown } = { ...(opts as object) }; o['behavior'] = 'instant'; return o; }
    return opts;
  }
  const EP = Element.prototype as unknown as { [k: string]: unknown };
  for (const name of ['scrollIntoView', 'scrollTo', 'scrollBy', 'scroll']) {
    const f = EP[name];
    if (typeof f === 'function') EP[name] = function (this: Element, ...a: unknown[]): unknown { return a.length > 1 ? f.call(this, a[0], a[1]) : f.call(this, instant(a[0])); };
    const w = W[name];
    if (typeof w === 'function' && name !== 'scrollIntoView') W[name] = (...a: unknown[]): unknown => a.length > 1 ? w.call(window, a[0], a[1]) : w.call(window, instant(a[0]));
  }
  function addStyle(): void {
    const s = document.createElement('style');
    s.id = 'tux-harness-style';
    s.textContent = '*,*::before,*::after{scroll-behavior:auto !important;caret-color:transparent !important}';
    (document.head || document.documentElement).appendChild(s);
  }
  if (document.documentElement) addStyle(); else document.addEventListener('DOMContentLoaded', addStyle);

  // ---------- freeze ----------
  function realWait(ms: number): Promise<void> { return new Promise(r => { real.setTimeout(r, ms); }); }
  function waitFor(cond: () => boolean, ms: number): Promise<boolean> {
    const t0 = real.perfNow();
    return new Promise(r => {
      const loop = (): void => { if (cond() || real.perfNow() - t0 > ms) { r(cond()); return; } real.setTimeout(loop, 20); };
      loop();
    });
  }
  function freezeAnimations(): number {
    let n = 0;
    for (const a of document.getAnimations ? document.getAnimations() : []) {
      try {
        const t = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null;
        if (t && Number.isFinite(Number(t.endTime))) a.finish(); else { a.pause(); a.currentTime = 0; }
        n++;
      } catch { /* an animation with no effect: nothing to freeze */ }
    }
    return n;
  }
  async function freeze(opts?: { timeout?: number }): Promise<{ animations: number; media: number; images: number }> {
    const timeout = (opts && opts.timeout) || 4000;
    const media = Array.from(document.querySelectorAll<HTMLMediaElement>('video,audio'));
    for (const m of media) { try { m.pause(); if (m.currentTime !== 0) m.currentTime = 0; } catch { /* ignore */ } }
    await waitFor(() => media.every(m => !m.seeking && (m.readyState >= 2 || m.networkState === 3 || m.networkState === 0 || !m.currentSrc)), timeout);
    if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, realWait(timeout)]);
    const imgs = Array.from(document.images);
    await waitFor(() => imgs.every(i => i.complete), timeout);
    await Promise.all(imgs.map(i => i.complete && i.naturalWidth && i.decode ? i.decode().catch(() => undefined) : null));
    const n = freezeAnimations();
    // Two real frames so the compositor shows the frozen state before the picture.
    await new Promise(r => { real.requestAnimationFrame(() => { real.requestAnimationFrame(r); }); });
    return { animations: n, media: media.length, images: imgs.length };
  }

  // ---------- geometry ----------
  function fnv(s: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ('0000000' + h.toString(16)).slice(-8);
  }
  function baseDir(): string { const h = (location.href.split('#')[0] || '').split('?')[0] || ''; return h.slice(0, h.lastIndexOf('/') + 1); }
  // URLs are made relative to the page folder, so the same page served on another port or path gives the same value.
  function norm(v: string, max?: number): string {
    const s = String(v).split(baseDir()).join('');
    if (s.length > (max || 120)) return 'hash:' + fnv(s) + ':' + s.length;
    return s;
  }
  const r2 = (x: number): number => Math.round(x * 100) / 100;
  function canvasInk(c: HTMLCanvasElement): boolean | null {
    try {
      const w = Math.max(1, Math.min(64, c.width)), h = Math.max(1, Math.min(64, c.height));
      const t = document.createElement('canvas'); t.width = w; t.height = h;
      const x = t.getContext('2d');
      if (!x) return null;
      x.drawImage(c, 0, 0, w, h);
      const d = x.getImageData(0, 0, w, h).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] !== 0) return true;
      return false;
    } catch { return null; }
  }
  const STYLE = ['color', 'backgroundColor', 'backgroundImage', 'fontFamily', 'fontSize', 'fontWeight', 'opacity', 'borderRadius', 'visibility'] as const;
  function stageOf(opts: MeasureOptions): Element | null { return document.querySelector(opts.stage || 'body'); }
  function measure(optsIn?: MeasureOptions): { stage: { selector: string | undefined; rect: Rect4; scale: number }; elements: Measured[] } {
    const opts = optsIn || {};
    const S = stageOf(opts);
    if (!S) throw new Error('tux harness: stage not found: ' + String(opts.stage));
    const sr = S.getBoundingClientRect();
    const dw = opts.designWidth || sr.width, dh = opts.designHeight || sr.height;
    const kx = sr.width / dw, ky = sr.height / dh, maxText = opts.maxText || 80;
    const paths = new Map<Element, string>(); paths.set(S, '');
    const out: Measured[] = [];
    const canvases: { e: Measured; el: HTMLCanvasElement }[] = [];
    for (const el of Array.from(S.querySelectorAll('*'))) {
      const p = el.parentElement;
      let idx = 1; for (let s = el.previousElementSibling; s; s = s.previousElementSibling) idx++;
      const tag = el.tagName.toLowerCase();
      const path = ((p && paths.get(p)) || '') + '>' + tag + ':nth-child(' + idx + ')';
      paths.set(el, path);
      let rect: Rect4 | null = null;
      if (el.getClientRects().length) {
        const r = el.getBoundingClientRect();
        rect = [r2((r.left - sr.left) / kx), r2((r.top - sr.top) / ky), r2(r.width / kx), r2(r.height / ky)];
      }
      let text = '';
      for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) text += c.nodeValue;
      text = text.replace(/\s+/g, ' ').trim().slice(0, maxText);
      const cs = getComputedStyle(el), st: { [k: string]: string } = {};
      for (const k of STYLE) st[k] = k === 'backgroundImage' ? norm(cs[k]) : cs[k];
      const cn: unknown = (el as { className?: unknown }).className;
      const cls = typeof cn === 'string' ? cn : (el.getAttribute('class') || '');
      const e: Measured = { path: path.slice(1), tag, cls: cls.trim(), rect, text, style: st };
      const src = el.getAttribute('src') || el.getAttribute('href');
      if (src && (tag === 'img' || tag === 'video' || tag === 'image' || tag === 'source')) {
        const m = el as Partial<HTMLImageElement>;
        e.src = norm(m.currentSrc || (tag === 'image' ? src : m.src || src));
      }
      if (el instanceof HTMLCanvasElement) canvases.push({ e, el });
      out.push(e);
    }
    for (const c of canvases) c.e.ink = canvasInk(c.el);
    // A WebGL canvas may be cleared after it is shown; draw one frame at the same time and read it in the same task.
    if (canvases.some(c => c.e.ink === false)) {
      runFrame();
      for (const c of canvases) if (c.e.ink === false) c.e.ink = canvasInk(c.el);
    }
    return { stage: { selector: opts.stage, rect: [r2(sr.left), r2(sr.top), r2(sr.width), r2(sr.height)], scale: r2(kx * 10000) / 10000 }, elements: out };
  }
  function rects(selectors: unknown, optsIn?: MeasureOptions): { selector: string; rect: Rect4 }[] {
    const opts = optsIn || {};
    const S = stageOf(opts);
    if (!S) throw new Error('tux harness: stage not found: ' + String(opts.stage));
    const sr = S.getBoundingClientRect();
    const kx = sr.width / (opts.designWidth || sr.width), ky = sr.height / (opts.designHeight || sr.height);
    const out: { selector: string; rect: Rect4 }[] = [];
    for (const sel of Array.isArray(selectors) ? selectors : []) {
      let found: Element[] = [];
      try { found = Array.from(S.querySelectorAll(String(sel))); } catch { found = []; }
      for (const el of found) {
        const r = el.getBoundingClientRect();
        if (r.width && r.height) out.push({ selector: String(sel), rect: [r2((r.left - sr.left) / kx), r2((r.top - sr.top) / ky), r2(r.width / kx), r2(r.height / ky)] });
      }
    }
    return out;
  }

  W['__tux'] = {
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
    realPlay: mediaPlay,
  };
})();
