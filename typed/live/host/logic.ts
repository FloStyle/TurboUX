// Pure helpers of the live host: badges, initials, back-off, the frame box, the drop point, the
// pulse changes, presence, intents and the concept choice. No DOM: node tests import this module.
import type { C } from '../views.ts';
import * as G from '../guards.ts';
import { projectId, screenId, stateId, type ProjectId, type ScreenId } from './ids.ts';
const isObj = G.isObj;
type PulseView = G.PulseView;

/** The user name of the live features. LIVE_USER_KEY_OLD is the key of earlier builds, read as a fallback. */
export const LIVE_USER_KEY = 'turboux.user';
export const LIVE_USER_KEY_OLD = 'turboui.user';
export const USER_MAX = 60;
/**
 * Milliseconds. pulse: the pulse route; fallback: the project list when the server has no pulse
 * route; debounce: the wait after a stream event before the host reads the pulse.
 */
export const LIVE_TIMING = { pulse: 3000, presence: 10000, fallback: 5000, backoffMax: 30000, debounce: 150 } as const;
export const DESIGN = { width: 1920, height: 1080 } as const;

export function liveInitials(name: string | null | undefined): string {
  const words = String(name ?? '').trim().split(/[\s._@-]+/).filter(Boolean);
  const a = words[0], z = words[words.length - 1];
  if (a === undefined || z === undefined) return '?';
  return (words.length === 1 ? a.slice(0, 2) : (a[0] ?? '') + (z[0] ?? '')).toUpperCase();
}

/** A user name as typed: no control character, at most USER_MAX characters, trimmed. */
export function cleanUserName(value: string): string {
  return value.trim().replace(/[\x00-\x1f\x7f]/g, '').slice(0, USER_MAX);
}

/** A failed call doubles the delay, up to 30 s. A good call returns to the base delay. */
export function liveNextDelay(base: number, failures: number): number {
  return failures > 0 ? Math.min(LIVE_TIMING.backoffMax, base * 2 ** failures) : base;
}

export interface Box { left: number; top: number; width: number; height: number }
/** Full: the largest 16:9 box under the bar. Picture in picture: a small box in the top right corner. */
export function liveFrameBox(width: number, height: number, { pip = false, bar = 44 }: { pip?: boolean; bar?: number } = {}): Box {
  if (pip) { const w = Math.max(240, Math.min(480, width * 0.34)); return { left: width - w - 16, top: bar + 12, width: w, height: w * DESIGN.height / DESIGN.width }; }
  const scale = Math.max(0.05, Math.min((width - 48) / DESIGN.width, (height - bar - 24) / DESIGN.height));
  const w = DESIGN.width * scale, h = DESIGN.height * scale;
  return { left: (width - w) / 2, top: bar + 8 + Math.max(0, (height - bar - 24 - h) / 2), width: w, height: h };
}

export interface KeyLike { altKey: boolean; shiftKey: boolean; ctrlKey?: boolean; metaKey?: boolean; code: string }
/** The page uses Escape and Backspace as game input, and the overlay uses Alt+Shift+A/C/E/G/H/I/P. */
export const LIVE_LEAVE = {
  label: 'Alt+Shift+X',
  test: (event: KeyLike): boolean => event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyX',
} as const;

/** Client point -> design pixels of the 1920 x 1080 page, or null outside the stage. */
export function liveDropPoint(clientX: number, clientY: number, rect: { left: number; top: number } | null, scale: number | null): [number, number] | null {
  if (!rect || scale === null || !(scale > 0)) return null;
  const x = (clientX - rect.left) / scale, y = (clientY - rect.top) / scale;
  if (!(x >= 0 && y >= 0 && x <= DESIGN.width && y <= DESIGN.height)) return null;
  return [Math.round(x), Math.round(y)];
}

/** Pulse revisions -> the kinds that changed. With no per-kind revisions, every kind is stale. */
export const LIVE_KINDS = ['feedback', 'overrides', 'provenance', 'tracker'] as const;
export type PulseLike = Pick<PulseView, 'revision'> & { revisions: Readonly<Record<string, number>> | null };
export function liveChangedKinds(before: PulseLike | null, after: PulseLike): string[] {
  if (!before) return [];
  const a = before.revisions, b = after.revisions;
  if (before.revision === after.revision && JSON.stringify(a ?? null) === JSON.stringify(b ?? null)) return [];
  if (!a || !b || !Object.keys(b).length) return [...LIVE_KINDS];
  const kinds = Object.keys({ ...a, ...b }).filter(kind => a[kind] !== b[kind]);
  return kinds.length ? kinds : [...LIVE_KINDS];
}

/** Other users on a screen. The own name is left out; one entry per name. */
export function livePresenceOn(presence: readonly C.Presence[], screen: string | null, self: string): C.Presence[] {
  const seen = new Set<string>(), out: C.Presence[] = [];
  for (const item of presence) {
    if (!item.name.trim() || item.name === self || item.screen !== screen || seen.has(item.name)) continue;
    seen.add(item.name); out.push(item);
  }
  return out;
}

/** Intents of one state from the screen spec: an intent with no state list applies to every state. */
export function liveIntentsOf(intents: readonly C.Intent[], state: string): C.Intent[] {
  return intents.filter(item => !item.states.length || item.states.some(s => s === state));
}

/** The concept to show: the open concept of the current state first, then any open one, then any. */
export function livePickConcept(concepts: readonly C.ConceptView[], state: string | null): C.ConceptView | null {
  const list = concepts.filter(item => item.id && item.image);
  const open = list.filter(item => item.status === 'open');
  return open.find(item => item.state === state) ?? open[0] ?? list[0] ?? null;
}

/** The facts of a summary screen that the badges read. */
export interface ScreenFacts { evidence?: string | null; comments?: number | { open?: number } | null; lint?: { error?: number } | null; states?: readonly unknown[] | null }
export interface Badge { kind: 'states' | 'evidence' | 'comments' | 'lint' | 'user'; text: string; title: string }
/** Badges stay short: the inspector shows the full facts. */
export function liveBadges(stateCount: number, facts: ScreenFacts | null, people: readonly { name: string; state?: string | null }[] = []): Badge[] {
  const badges: Badge[] = [];
  const states = stateCount || (facts?.states?.length ?? 0);
  if (states) badges.push({ kind: 'states', text: states + ' st', title: states + ' states' });
  if (facts?.evidence) badges.push({ kind: 'evidence', text: facts.evidence, title: 'Evidence level ' + facts.evidence });
  const c = facts?.comments;
  const comments = typeof c === 'number' ? c : c?.open ?? 0;
  if (comments) badges.push({ kind: 'comments', text: comments + ' c', title: comments + ' open comments' });
  const errors = facts?.lint?.error ?? 0;
  if (errors) badges.push({ kind: 'lint', text: errors + ' err', title: errors + ' lint errors' });
  for (const item of people) badges.push({ kind: 'user', text: liveInitials(item.name), title: item.name + ' is on this screen' + (item.state ? ' (' + item.state + ')' : '') });
  return badges;
}

/** The facts of one summary screen as the server sends them (fields of the badges only). */
export function screenFacts(v: unknown): ScreenFacts | null {
  if (!isObj(v)) return null;
  const out: ScreenFacts = {};
  const ev = v['evidence'], c = v['comments'], l = v['lint'], s = v['states'];
  if (typeof ev === 'string') out.evidence = ev.slice(0, 40);
  if (typeof c === 'number' && Number.isFinite(c)) out.comments = c;
  else if (isObj(c) && typeof c['open'] === 'number') out.comments = { open: c['open'] };
  if (isObj(l) && typeof l['error'] === 'number') out.lint = { error: l['error'] };
  if (Array.isArray(s)) out.states = s;
  return out;
}

/** A canvas screen with its live field, checked. */
export interface LiveScreen { id: ScreenId; title: string; project: ProjectId; states: C.IdTitle[]; defaultState: C.StateId | null }
export function liveScreen(v: unknown): LiveScreen | null {
  if (!G.isObj(v) || !G.isObj(v['live'])) return null;
  const id = screenId(v['id']), project = projectId(v['live']['project']);
  if (!id || !project) return null;
  const states = G.mapList(v['live']['states'], (s): C.IdTitle | null => { const sid = G.isObj(s) ? stateId(s['id']) : null; return G.isObj(s) && sid ? { id: sid, title: G.str(s['title']) } : null; });
  return { id, title: G.str(v['title']) || id, project, states, defaultState: stateId(v['live']['defaultState']) };
}
/** The live project of a canvas document: the project of its first live screen. */
export function liveProjectOf(working: unknown): ProjectId | null {
  if (!G.isObj(working)) return null;
  for (const s of G.list(working['screens'])) { const l = liveScreen(s); if (l) return l.project; }
  return null;
}
