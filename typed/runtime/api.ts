// The script APIs that the runtime puts on window, and the globals that it reads. The bridge and
// the overlay are two bundles: this file is their contract (OVERLAY.md "Script API").

import type { ComponentConfig, StateConfig, ScreenConfig } from './config';
import type { EnteredMessage, OverlayMessage, ParentMessage, StageInfo } from './messages';
import type { Target } from './records';

/** The overlay registers these with the bridge, which owns the first key listener of the page. */
export interface KeyTarget {
  hotkey(code: string): boolean;
  key(e: KeyboardEvent): void;
}
export interface LiveCurrent { key: string | null; screen: string | null; state: string | null; via: 'when' | 'entered' | 'key' | null }
export interface ScreenNow { key: string | null; when: string | null; screen: string | null; state: string | null; via: 'when' | 'entered' | 'key' | null }
/** Counters of the bridge, for tests: the work that it does and the resources that it holds. */
export interface LiveStats {
  /** Passes of the text and insert writer since the start. */
  passes: number;
  /** Nodes added by the insert writer since the start. */
  insertsAdded: number;
  /** Intervals, timeouts and observers active now. */
  timers: number;
  observers: number;
  /** Listeners active now (keys, messages, page lifecycle, DOM ready). */
  listeners: number;
  /** Messages waiting for the overlay. */
  queued: number;
  /** Inline !important values that the bridge holds on elements. */
  inline: number;
}

export interface LiveApi {
  version: number;
  framed: boolean;
  embed: boolean;
  post(msg: ParentMessage): boolean;
  stateKey(): string | null;
  screenFor(key: string | null): { screen: string | null; candidates: string[] };
  screenNow(): ScreenNow;
  current(): LiveCurrent;
  track(): void;
  keys(target: KeyTarget | null): boolean;
  enter(id: string, opts?: { reload?: boolean }): Promise<EnteredMessage>;
  entered(): EnteredMessage | null;
  findState(id: string): StateConfig | null;
  findScreen(id: string): ScreenConfig | null;
  stage(): StageInfo | null;
  recordId(target: Target, state: string | null): string;
  takeQueue(): OverlayMessage[];
  stats(): LiveStats;
  overrides: {
    list(): unknown[];
    revision(): number;
    set(records: unknown, revision?: number): void;
    css(records?: unknown): string;
    selectorFor(rec: unknown, unscoped?: boolean, inserts?: boolean): string | null;
    validValue(prop: string, v: unknown): boolean;
    elements(rec: unknown): Element[];
    active(rec: unknown): boolean;
    apply(): void;
  };
  inserts: {
    components(): ComponentConfig[];
    component(id: string): ComponentConfig | null;
    propNode(root: Element, id: string, prop: string): Element | null;
    node(id: string): Element | null;
    inside(el: Element, own: boolean): Element | null;
  };
}

export interface ShimApi {
  resolve(u: unknown): unknown;
  rewrite(t: unknown): unknown;
  original(u: unknown): unknown;
  missing: string[];
  stats(): { [k: string]: number };
}

declare global {
  interface Window {
    __TUX__?: unknown;
    __tuxLive?: LiveApi;
    __tuxOverlay?: unknown;
    __tux?: unknown;
    __TUX_SHIM__?: ShimApi;
    __TUX_HARNESS__?: unknown;
    __TUX_ASSETS__?: unknown;
    __TUX_SHIM_CONF__?: unknown;
  }
}
