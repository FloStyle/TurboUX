// Shared context of the overlay: the parsed config, the constants, the browser storage, and the
// mutable state of the session that the modules share.

import '../api';
import { parseConfig, type TuxConfig } from '../config';
import { type Json, get, isObj } from '../guards';
import type { LiveApi } from '../api';
import type { ParentMessage } from '../messages';

export const CFG: TuxConfig = parseConfig(window.__TUX__);
export const PROJECT = CFG.project;
export const STAGE_SEL = PROJECT.stage.selector;
export const DESIGN_W = PROJECT.stage.designWidth || 1920;
export const DESIGN_H = PROJECT.stage.designHeight || 1080;
export const SERVICE: string | null = CFG.service ? CFG.service.base : null;
// The bridge sets the embed flag on the config object before the overlay runs.
export const EMBED: boolean = isObj(window.__TUX__) && get(window.__TUX__, 'embed') === true;
export const NS = 'tux:' + (PROJECT.id || 'page') + ':';
// Injected in <body> means after the page scripts: page listeners can come first.
export const LATE: boolean = !!(document.currentScript && document.body && document.body.contains(document.currentScript));
export const TICK_MS = 100;
export const SCAN_MS = 300;
export const POLL_MS = 5000;
/** Snap distance, in design pixels. */
export const SNAP = 6;

// ---------------------------------------------------------------- storage
/** The stored value of key (parsed JSON), or def. Callers validate the shape. */
export function load(key: string, def: unknown): unknown {
  try { const v = localStorage.getItem(NS + key); return v === null ? def : JSON.parse(v) as unknown; } catch { return def; }
}
export function save(key: string, val: unknown): void {
  // Embedded modes and positions belong to the application session, not to the page storage.
  if (EMBED && key === 'ui') return;
  try { localStorage.setItem(NS + key, JSON.stringify(val)); } catch { /* private window: keep in memory only */ }
}

export interface Pos { x: number; y: number }
export type Scope = 'auto' | 'state' | 'all';
export interface Ui {
  inspect: boolean; comments: boolean; ai: boolean; grid: boolean; edit: boolean;
  aiAccepted: boolean; open: boolean; hidden: boolean;
  launcher: Pos | null; panel: Pos | null; scope: Scope;
}
function pos(v: unknown): Pos | null {
  if (!isObj(v)) return null;
  const x = get(v, 'x'), y = get(v, 'y');
  return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}
function loadUi(): Ui {
  const s = load('ui', {});
  const o = isObj(s) ? s : {};
  const b = (k: string): boolean => get(o, k) === true;
  const scope = get(o, 'scope');
  return { inspect: b('inspect'), comments: b('comments'), ai: b('ai'), grid: b('grid'), edit: b('edit'), aiAccepted: b('aiAccepted'),
    open: b('open'), hidden: b('hidden'), launcher: pos(get(o, 'launcher')), panel: pos(get(o, 'panel')),
    scope: scope === 'state' || scope === 'all' ? scope : 'auto' };
}

/** A comment: JSON data as stored, exported and sent (extra fields pass through). */
export type Comment = { [k: string]: Json };
export function asComments(v: unknown): Comment[] {
  const out: Comment[] = [];
  if (Array.isArray(v)) for (const c of v.slice(0, 5000)) if (isObj(c) && typeof c['text'] === 'string') out.push(c as Comment);
  return out;
}

export interface ScanItem { el: Element; prov: ProvHit }
export interface ProvHit { value: string; rule: { provenance: string; hint: string | null; standsFor: string | null; match: string | null; selector: string | null }; kind: 'element' | 'asset'; url?: string }
export interface ScanGroup { rule: ProvHit['rule']; value: string; n: number }
export interface Scan { key: string; ai: ScanItem[]; counts: { [v: string]: number }; cov: { total: number; mapped: number }; wantAi?: boolean; groups?: ScanGroup[] }

const ui0 = loadUi();
// Embedded, the application sets the modes: a mode kept from an earlier standalone session must
// not show in its frame.
if (EMBED) { ui0.inspect = ui0.comments = ui0.ai = ui0.grid = ui0.edit = false; ui0.hidden = false; }
const author0 = load('author', '');

/** The mutable state of the session. */
export const O = {
  ui: ui0,
  author: typeof author0 === 'string' ? author0.slice(0, 80) : '',
  /** The auto path under the pointer (inspect, edit). */
  hoverPath: null as string | null,
  /** The pinned element, also the Edit selection. */
  pin: null as { path: string; stateKey: string } | null,
  pointer: { x: 0, y: 0 },
  scan: null as Scan | null,
  dirty: true,
  lastScan: 0,
  timer: 0,
  observer: null as MutationObserver | null,
  /** Panel and edit box: render again on the next tick. */
  panelDirty: true,
  aiCursor: new Map<string, number>(),
  /** An active drag: receives pointermove and pointerup before anything else. */
  dragFn: null as ((ev: PointerEvent) => void) | null,
  /** Snap guides of a drag, in design pixels. */
  snapGuides: [] as { axis: 'v' | 'h'; at: number }[],
  /** Inverse of the CSS scale of the frame (message "layout"); 1 until a message comes. */
  uik: 1,
  /** Embedded: the property box position after the user dragged it in this session. */
  embedPos: null as Pos | null,
  /** Counter of the tick: per-tick caches (state key, active maps) use it. */
  tickId: 0,
  keysByBridge: false,
};

export function live(): LiveApi | null { return window.__tuxLive || null; }
export function post(msg: ParentMessage): boolean { const l = live(); return l ? l.post(msg) : false; }
/** A deep copy of JSON data (records, comments). */
export function clone<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }
