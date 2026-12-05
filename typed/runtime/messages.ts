// Messages between a live page and the TurboUX application (live-contract.md 6.2 and 9).
//
// Both directions are discriminated unions on the field `tux`. A message is data from another
// window: parseMessage (to the page) and parseParentMessage (to the application) check every field
// (type, bounds, enum values) and return null for an unknown or malformed message. A null message
// is dropped, never trusted.
//
// Boundary: a message can name a state ID, an element ID, a component ID or a URL. It never
// carries an expression or HTML. Project expressions have the type ProjectExpression (config.ts),
// which no function of this module can make.

import { type Json, type Obj, get, isObj, json, num, text } from './guards';

export type Mode = 'inspect' | 'comments' | 'ai' | 'grid' | 'edit';
export const MODES: readonly Mode[] = ['inspect', 'comments', 'ai', 'grid', 'edit'];
export type ReloadWhat = 'overrides' | 'feedback' | 'provenance';
export type Blend = 'normal' | 'difference';

// ------------------------------------------------------------------ to the page
export interface EnterMessage { tux: 'enter'; state: string; reload?: boolean }
export interface ModeMessage { tux: 'mode'; inspect?: boolean; comments?: boolean; ai?: boolean; grid?: boolean; edit?: boolean; panel?: boolean }
export interface SelectMessage { tux: 'select'; id: string | null; index?: number | null }
export interface ReloadMessage { tux: 'reload'; what: ReloadWhat }
export interface LayoutMessage { tux: 'layout'; scale: number }
export interface UserMessage { tux: 'user'; name: string }
export interface InsertMessage { tux: 'insert'; component: string; at: [number, number] | null }
export interface ConceptMessage { tux: 'concept'; url: string | null; opacity: number | null; blend: Blend }
export interface TreeMessage { tux: 'tree'; watch?: boolean }
/** A message from the application to the page. */
export type PageMessage = EnterMessage | ModeMessage | SelectMessage | ReloadMessage | LayoutMessage | UserMessage | InsertMessage | ConceptMessage | TreeMessage;
/** The messages that the bridge gives to the overlay (all but "enter"). */
export type OverlayMessage = Exclude<PageMessage, EnterMessage>;

// ------------------------------------------------------------------ to the application
export type Rect = [number, number, number, number];
export interface StageInfo { x: number; y: number; width: number; height: number; scale: number; window: [number, number] }
export interface ReadyMessage { tux: 'ready'; project: string | null; build: Json; ok: boolean; embed: boolean; entering: string | null; stage: StageInfo | null }
export interface EnteredMessage { tux: 'entered'; state: string; ok: boolean; error: string | null; key?: string | null }
export interface StateMessage { tux: 'state'; key: string | null; screen: string | null; state: string | null; via: 'when' | 'entered' | 'key' | null; candidates?: string[] }
export interface ElementFacts {
  id: string; idSource: 'map' | 'auto' | 'insert'; index: number | null; count: number | null;
  path: string | null; component: string | null; screen: string | null; stateKey: string;
  rect: Rect; tag: string; text: string;
  style: { color: string; background: string; font: string; fontSize: string; fontWeight: string; opacity: string; radius: string };
  tokens: { color: string | null; background: string | null; fontSize: string | null; radius: string | null; fontFamily: string | null } | null;
  inserted: string | null;
  provenance: { value: string; standsFor: string | null; hint: string | null; match: string | null; selector: string | null } | null;
  comments: { n: number; uid: string | null; text: string; status: string; author: string }[];
  override: Json;
}
export interface SelectedMessage { tux: 'selected'; element: ElementFacts | null; id?: string | null; error?: string }
export interface ChangedMessage { tux: 'changed'; what: ReloadWhat }
export interface InsertedMessage { tux: 'inserted'; component: string; ok: boolean; id?: string; error?: string }
export interface ConceptAnswer { tux: 'concept'; ok: boolean; url?: string | null; opacity?: number; blend?: Blend; error?: string }
export interface TreeNode { id: string; index: number | null; path: string | null; component: string | null; rect: Rect; depth: number; inserted: string | null }
export interface TreeAnswer { tux: 'tree'; nodes: TreeNode[]; screen: string | null; state: string | null; key: string }
export interface LeaveMessage { tux: 'leave' }
/** A message from the page to the application. */
export type ParentMessage = ReadyMessage | EnteredMessage | StateMessage | SelectedMessage | ChangedMessage | InsertedMessage | ConceptAnswer | TreeAnswer | LeaveMessage;

const ID_MAX = 600;
const COORD = 1e6;
function bool(o: Obj, k: string): boolean | undefined | null {
  const v = get(o, k);
  if (v === undefined) return undefined;
  return typeof v === 'boolean' ? v : null;
}

/**
 * Parse a message to the page. Returns null for an unknown `tux` value or a malformed field.
 * An absent optional field (or one that is undefined) is left out of the result.
 */
export function parseMessage(data: unknown): PageMessage | null {
  if (!isObj(data)) return null;
  const tux = get(data, 'tux');
  switch (tux) {
    case 'enter': {
      const state = text(get(data, 'state'), ID_MAX), reload = bool(data, 'reload');
      if (!state || reload === null) return null;
      const m: EnterMessage = { tux, state };
      if (reload !== undefined) m.reload = reload;
      return m;
    }
    case 'mode': {
      const m: ModeMessage = { tux };
      for (const k of ['inspect', 'comments', 'ai', 'grid', 'edit', 'panel'] as const) {
        const v = bool(data, k);
        if (v === null) return null;
        if (v !== undefined) m[k] = v;
      }
      return m;
    }
    case 'select': {
      const id = get(data, 'id'), index = get(data, 'index');
      if (!(id === null || id === undefined || (typeof id === 'string' && id.length <= ID_MAX))) return null;
      if (!(index === null || index === undefined || (typeof index === 'number' && Number.isInteger(index) && index >= 1 && index <= 100000))) return null;
      const m: SelectMessage = { tux, id: typeof id === 'string' ? id : null };
      if (typeof index === 'number') m.index = index;
      return m;
    }
    case 'reload': {
      const what = get(data, 'what');
      return what === 'overrides' || what === 'feedback' || what === 'provenance' ? { tux, what } : null;
    }
    case 'layout': {
      const scale = num(get(data, 'scale'), 1e-6, 1e6);
      return scale === null || scale <= 0 ? null : { tux, scale };
    }
    case 'user': {
      const name = text(get(data, 'name'), 1000);
      return name === null ? null : { tux, name };
    }
    case 'insert': {
      const component = text(get(data, 'component'), 120), at = get(data, 'at');
      if (component === null) return null;
      if (at === null || at === undefined) return { tux, component, at: null };
      if (!Array.isArray(at) || at.length !== 2) return null;
      const x = num(at[0], -COORD, COORD), y = num(at[1], -COORD, COORD);
      return x === null || y === null ? null : { tux, component, at: [x, y] };
    }
    case 'concept': {
      const url = get(data, 'url'), op = get(data, 'opacity'), blend = get(data, 'blend');
      if (!(url === null || url === undefined || (typeof url === 'string' && url.length <= 4096))) return null;
      // opacity: a number, or a numeric text (a slider value); else the default.
      let opacity: number | null = null;
      if (typeof op === 'number' && Number.isFinite(op)) opacity = op;
      else if (typeof op === 'string' && op.length <= 32 && Number.isFinite(Number(op)) && op.trim()) opacity = Number(op);
      else if (op !== undefined && op !== null) return null;
      if (!(blend === undefined || blend === null || blend === 'normal' || blend === 'difference')) return null;
      return { tux, url: typeof url === 'string' && url ? url : null, opacity, blend: blend === 'difference' ? 'difference' : 'normal' };
    }
    case 'tree': {
      const watch = bool(data, 'watch');
      if (watch === null) return null;
      return watch === undefined ? { tux } : { tux, watch };
    }
    default:
      return null;
  }
}

function rect(v: unknown): Rect | null {
  if (!Array.isArray(v) || v.length !== 4) return null;
  const r = v.map(x => num(x, -COORD, COORD));
  const [a, b, c, d] = r;
  return a === null || b === null || c === null || d === null || a === undefined || b === undefined || c === undefined || d === undefined ? null : [a, b, c, d];
}
function strOrNull(v: unknown, max: number): string | null | undefined {
  if (v === null) return null;
  return typeof v === 'string' && v.length <= max ? v : undefined;
}

/**
 * Parse a message to the application (for the application side and for tests). Checks the fields
 * that the application reads; returns null for an unknown or malformed message.
 */
export function parseParentMessage(data: unknown): ParentMessage | null {
  if (!isObj(data)) return null;
  const tux = get(data, 'tux');
  switch (tux) {
    case 'ready': {
      const ok = get(data, 'ok'), embed = get(data, 'embed');
      const project = strOrNull(get(data, 'project'), ID_MAX), entering = strOrNull(get(data, 'entering'), ID_MAX);
      if (typeof ok !== 'boolean' || typeof embed !== 'boolean' || project === undefined || entering === undefined) return null;
      const s = get(data, 'stage');
      let stage: StageInfo | null = null;
      if (isObj(s)) {
        const x = num(get(s, 'x'), -COORD, COORD), y = num(get(s, 'y'), -COORD, COORD), width = num(get(s, 'width'), 0, COORD), height = num(get(s, 'height'), 0, COORD), scale = num(get(s, 'scale'), 0, COORD);
        const w = get(s, 'window');
        const win = Array.isArray(w) && w.length === 2 ? [num(w[0], 0, COORD), num(w[1], 0, COORD)] : [null, null];
        if (x === null || y === null || width === null || height === null || scale === null || win[0] === null || win[1] === null || win[0] === undefined || win[1] === undefined) return null;
        stage = { x, y, width, height, scale, window: [win[0], win[1]] };
      } else if (s !== null && s !== undefined) return null;
      return { tux, project, build: json(get(data, 'build') === undefined ? null : get(data, 'build')), ok, embed, entering, stage };
    }
    case 'entered': {
      const state = text(get(data, 'state'), ID_MAX), ok = get(data, 'ok'), error = strOrNull(get(data, 'error'), 4000);
      if (state === null || typeof ok !== 'boolean' || error === undefined) return null;
      const m: EnteredMessage = { tux, state, ok, error };
      const key = get(data, 'key');
      if (key !== undefined) { const k = strOrNull(key, 4000); if (k === undefined) return null; m.key = k; }
      return m;
    }
    case 'state': {
      const key = strOrNull(get(data, 'key'), 4000), screen = strOrNull(get(data, 'screen'), ID_MAX), state = strOrNull(get(data, 'state'), ID_MAX), via = get(data, 'via');
      if (key === undefined || screen === undefined || state === undefined) return null;
      if (!(via === null || via === 'when' || via === 'entered' || via === 'key')) return null;
      const m: StateMessage = { tux, key, screen, state, via };
      const c = get(data, 'candidates');
      if (c !== undefined) { if (!Array.isArray(c) || !c.every(x => typeof x === 'string')) return null; m.candidates = c.slice(0, 1000); }
      return m;
    }
    case 'selected': {
      const el = get(data, 'element');
      if (el === null) {
        const m: SelectedMessage = { tux, element: null };
        const id = strOrNull(get(data, 'id'), ID_MAX), error = text(get(data, 'error'), 4000);
        if (id !== undefined) m.id = id;
        if (error !== null) m.error = error;
        return m;
      }
      if (!isObj(el)) return null;
      const id = text(get(el, 'id'), 4000), src = get(el, 'idSource'), r = rect(get(el, 'rect'));
      if (id === null || !(src === 'map' || src === 'auto' || src === 'insert') || !r) return null;
      // The element facts are produced by the overlay; the application reads them as data.
      return { tux, element: json(el) as unknown as ElementFacts };
    }
    case 'changed': {
      const what = get(data, 'what');
      return what === 'overrides' || what === 'feedback' || what === 'provenance' ? { tux, what } : null;
    }
    case 'inserted': {
      const component = text(get(data, 'component'), 120), ok = get(data, 'ok');
      if (component === null || typeof ok !== 'boolean') return null;
      const m: InsertedMessage = { tux, component, ok };
      const id = text(get(data, 'id'), 60), error = text(get(data, 'error'), 400);
      if (id !== null) m.id = id;
      if (error !== null) m.error = error;
      return m;
    }
    case 'concept': {
      const ok = get(data, 'ok');
      if (typeof ok !== 'boolean') return null;
      const m: ConceptAnswer = { tux, ok };
      const url = strOrNull(get(data, 'url'), 4096), op = num(get(data, 'opacity'), 0, 1), blend = get(data, 'blend'), error = text(get(data, 'error'), 400);
      if (url !== undefined) m.url = url;
      if (op !== null) m.opacity = op;
      if (blend === 'normal' || blend === 'difference') m.blend = blend;
      if (error !== null) m.error = error;
      return m;
    }
    case 'tree': {
      const nodes = get(data, 'nodes'), key = text(get(data, 'key'), 4000);
      const screen = strOrNull(get(data, 'screen'), ID_MAX), state = strOrNull(get(data, 'state'), ID_MAX);
      if (!Array.isArray(nodes) || key === null || screen === undefined || state === undefined) return null;
      const out: TreeNode[] = [];
      for (const n of nodes.slice(0, 20000)) {
        if (!isObj(n)) return null;
        const id = text(get(n, 'id'), 4000), r = rect(get(n, 'rect')), depth = num(get(n, 'depth'), 0, 10000);
        const index = get(n, 'index'), path = strOrNull(get(n, 'path'), 4000), component = strOrNull(get(n, 'component'), 200), inserted = strOrNull(get(n, 'inserted'), 60);
        if (id === null || !r || depth === null || path === undefined || component === undefined || inserted === undefined) return null;
        if (!(index === null || (typeof index === 'number' && Number.isInteger(index) && index >= 1))) return null;
        out.push({ id, index, path, component, rect: r, depth, inserted });
      }
      return { tux, nodes: out, screen, state, key };
    }
    case 'leave':
      return { tux };
    default:
      return null;
  }
}
