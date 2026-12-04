// Environment of the live bridge: the parsed config, the frame facts, the timers and listeners it
// holds (so that it can release all of them on pagehide), and the channel to the parent window.

import { parseConfig, type TuxConfig } from '../config';
import type { ParentMessage } from '../messages';

export const RAW: unknown = window.__TUX__;
export const CFG: TuxConfig = parseConfig(RAW);
export const STAGE_SEL = CFG.project.stage.selector;

function param(name: string): string | null {
  try { return new URLSearchParams(location.search).get(name); } catch { return null; }
}
export const FRAMED: boolean = (() => { try { return window.parent !== window; } catch { return true; } })();
export const ORIGIN: string = location.origin;
export const CAN_POST: boolean = FRAMED && !!ORIGIN && ORIGIN !== 'null';
export const EMBED: boolean = param('tux-embed') === '1';
const enterParam = param('tux-state');
export const ENTER: string | null = enterParam && enterParam.length <= 600 ? enterParam : null;

// Real timer functions, kept before any later script can replace them. A harness that runs
// before the bridge replaces them on purpose (virtual clock of a capture): the bridge then runs
// on that clock too.
const realTimeout = window.setTimeout.bind(window);
const realInterval = window.setInterval.bind(window);
const realClearTimeout: (id: number) => void = typeof window.clearTimeout === 'function' ? window.clearTimeout.bind(window) : () => undefined;
const realClearInterval: (id: number) => void = typeof window.clearInterval === 'function' ? window.clearInterval.bind(window) : () => undefined;

const timeouts = new Set<number>();
const intervals = new Set<number>();
/** setTimeout that the bridge can release. */
export function later(fn: () => void, ms: number): number {
  const id: number = realTimeout(() => { timeouts.delete(id); fn(); }, Math.max(0, Number(ms) || 0));
  timeouts.add(id);
  return id;
}
export function cancelLater(id: number): void { if (id && timeouts.delete(id)) realClearTimeout(id); }
/** setInterval that the bridge can release. */
export function repeat(fn: () => void, ms: number): number {
  const id: number = realInterval(fn, ms);
  intervals.add(id);
  return id;
}
export function cancelRepeat(id: number): void { if (id && intervals.delete(id)) realClearInterval(id); }

const observers = new Set<MutationObserver>();
/** A MutationObserver that the bridge can release, or null without the API. */
export function observe(target: Node, init: MutationObserverInit, fn: () => void): MutationObserver | null {
  if (typeof MutationObserver !== 'function') return null;
  const o = new MutationObserver(fn);
  o.observe(target, init);
  observers.add(o);
  return o;
}
export function unobserve(o: MutationObserver | null): void { if (o && observers.delete(o)) o.disconnect(); }

interface Listener { target: EventTarget; type: string; fn: EventListener; capture: boolean }
const listeners: Listener[] = [];
export function listen(target: EventTarget, type: string, fn: EventListener, capture = false): void {
  target.addEventListener(type, fn, capture);
  listeners.push({ target, type, fn, capture });
}
export function unlisten(target: EventTarget, type: string, fn: EventListener, capture = false): void {
  const i = listeners.findIndex(l => l.target === target && l.type === type && l.fn === fn && l.capture === capture);
  if (i < 0) return;
  listeners.splice(i, 1);
  target.removeEventListener(type, fn, capture);
}

/** Release every timer, observer and listener (pagehide). Returns nothing; never throws. */
export function releaseAll(): void {
  timeouts.forEach(id => realClearTimeout(id)); timeouts.clear();
  intervals.forEach(id => realClearInterval(id)); intervals.clear();
  observers.forEach(o => o.disconnect()); observers.clear();
  for (const l of listeners.splice(0)) { try { l.target.removeEventListener(l.type, l.fn, l.capture); } catch { /* gone */ } }
}
export function held(): { timers: number; observers: number; listeners: number } {
  return { timers: timeouts.size + intervals.size, observers: observers.size, listeners: listeners.length };
}

/** Post a message to the parent application (same origin only). False when it cannot post. */
export function post(msg: ParentMessage): boolean {
  if (!CAN_POST) return false;
  try { window.parent.postMessage(msg, ORIGIN); return true; } catch { return false; }
}

export function stageEl(): Element | null {
  try { return typeof document.querySelector === 'function' ? document.querySelector(STAGE_SEL) : null; } catch { return null; }
}
export function sleep(ms: number): Promise<void> { return new Promise(r => { later(r, Math.max(0, Number(ms) || 0)); }); }
export function frame(): Promise<void> { return new Promise(r => { requestAnimationFrame(() => r()); }); }
