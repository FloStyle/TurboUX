// Screen tracking and state entry of the live bridge (OVERLAY.md "Screen tracking", "Live bridge").

import { CFG, frame, post, sleep } from './env';
import { evalProject, runProject, type ScreenConfig, type StateConfig, type Step } from '../config';
import type { EnteredMessage, StateMessage } from '../messages';
import type { LiveCurrent, ScreenNow } from '../api';

const SCREENS = CFG.screens;
const STATES = CFG.states;

/** The state key of the page: runtime.stateKey, else location.hash. null when unknown. */
export function stateKey(): string | null {
  const k = CFG.project.runtime.stateKey ? evalProject(CFG.project.runtime.stateKey) : location.hash;
  return k === undefined || k === null ? null : String(k);
}
export function findState(id: string): StateConfig | null { return STATES.find(s => s.id === id) || null; }
export function findScreen(id: string): ScreenConfig | null { return SCREENS.find(s => s.id === id) || null; }

// Screen of a state key: a screen that lists the key, else the screen with the longest key that
// is a prefix of it (on a "/" boundary). Several screens can share one key: the screen whose
// default state has the key (its first key) wins, the others are "candidates".
export function screenFor(key: string | null): { screen: ScreenConfig | null; candidates: string[] } {
  if (key === null) return { screen: null, candidates: [] };
  let best: ScreenConfig[] = [], bestLen = -1;
  for (const s of SCREENS) for (const k of s.keys) {
    const hit = k === key ? 1e9 : key.indexOf(k) === 0 && key.charAt(k.length) === '/' ? k.length : -1;
    if (hit < 0) continue;
    if (hit > bestLen) { bestLen = hit; best = [s]; } else if (hit === bestLen && best.indexOf(s) < 0) best.push(s);
  }
  const first = best.find(s => s.keys[0] === key) || best[0];
  return first ? { screen: first, candidates: best.map(s => s.id) } : { screen: null, candidates: [] };
}

// The `when` expressions of the screens, in the order of screenOrder, then the other screens in
// table order. The first true expression names the current screen. An expression that throws
// counts as false: a screen variable can be undefined before the page has built it.
const WHEN: ScreenConfig[] = (() => {
  const out: ScreenConfig[] = [];
  for (const id of CFG.screenOrder) { const s = findScreen(id); if (s && out.indexOf(s) < 0) out.push(s); }
  for (const s of SCREENS) if (out.indexOf(s) < 0) out.push(s);
  return out.filter(s => !!s.when);
})();
export function whenScreen(): ScreenConfig | null {
  for (const s of WHEN) if (evalProject(s.when)) return s;
  return null;
}

type Via = 'when' | 'entered' | 'key' | null;
interface Described { key: string | null; when: string | null; screen: string | null; state: string | null; via: Via; candidates: string[] }
interface Current { key: string | null | undefined; when: string | null | undefined; screen: string | null; state: string | null; via: Via; candidates: string[] }

/** The bridge state shared by tracking, entry and overrides. */
export const S = {
  /** { state, key } after a state entry, while the key and its screen stay. */
  entered: null as { state: string; key: string | null } | null,
  current: { key: undefined, when: undefined, screen: null, state: null, via: null, candidates: [] } as Current,
  /** A state entry runs: its steps pass through screens that are not the target. */
  busy: false,
  lastEntry: null as EnteredMessage | null,
  /** Called when the state key changed (overrides keep the key attribute and the text patches). */
  onKey: (_key: string | null): void => undefined,
};

// Screen of the page: the `when` expressions first, else the screen of the entered state, else
// the key table. The state is the entered state while its screen is on display, else the
// default state of the screen.
function describeNow(key: string | null, w: ScreenConfig | null): Described {
  if (S.entered && S.entered.key !== key) S.entered = null;
  let est = S.entered ? findState(S.entered.state) : null;
  let screen: string | null = w ? w.id : null, via: Via = w ? 'when' : null, cands: string[] = [];
  if (!screen && est && est.screen) { screen = est.screen; via = 'entered'; }
  if (!screen) { const f = screenFor(key); screen = f.screen ? f.screen.id : null; via = screen ? 'key' : null; cands = f.candidates; }
  if (est && est.screen !== screen) { S.entered = null; est = null; }
  const sc = screen ? findScreen(screen) : null;
  return { key, when: w ? w.id : null, screen, state: est ? est.id : sc ? sc.default : null, via, candidates: cands };
}

/** Check the screen now; post a "state" message when the key or the screen changed. */
export function track(): void {
  if (S.busy) return;
  const key = stateKey();
  const w = whenScreen();
  if (key === S.current.key && (w ? w.id : null) === S.current.when) return;
  const keyChanged = key !== S.current.key;
  S.current = describeNow(key, w);
  if (keyChanged) S.onKey(key);
  const m: StateMessage = { tux: 'state', key, screen: S.current.screen, state: S.current.state, via: S.current.via };
  if (S.current.candidates.length > 1) m.candidates = S.current.candidates;
  post(m);
}
export function screenNow(): ScreenNow {
  const e = S.entered;
  const d = describeNow(stateKey(), whenScreen());
  S.entered = e;
  return { key: d.key, when: d.when, screen: d.screen, state: d.state, via: d.via };
}
export function current(): LiveCurrent {
  const c = S.current;
  return { key: c.key === undefined ? stateKey() : c.key, screen: c.screen || null, state: c.state || null, via: c.via || null };
}

// ---------------------------------------------------------------- state entry (real time)
const KEYS: { readonly [k: string]: readonly [string, number] } = {
  Enter: ['Enter', 13], Escape: ['Escape', 27], Backspace: ['Backspace', 8], Tab: ['Tab', 9], ' ': ['Space', 32], Space: ['Space', 32],
  ArrowUp: ['ArrowUp', 38], ArrowDown: ['ArrowDown', 40], ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39],
  PageUp: ['PageUp', 33], PageDown: ['PageDown', 34], Delete: ['Delete', 46], Control: ['ControlLeft', 17],
};
function pressKey(name: string): void {
  const k = Object.prototype.hasOwnProperty.call(KEYS, name) ? KEYS[name] : undefined;
  const key = name === 'Space' ? ' ' : name;
  let code: string, kc: number;
  if (k) { code = k[0]; kc = k[1]; }
  else if (name.length === 1) { const up = name.toUpperCase(); code = /[A-Z]/.test(up) ? 'Key' + up : /[0-9]/.test(name) ? 'Digit' + name : ''; kc = up.charCodeAt(0); }
  else { code = name; kc = 0; }
  const target: EventTarget = document.activeElement || document.body;
  for (const type of ['keydown', 'keyup']) {
    const e = new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true, composed: true });
    // Page handlers may read the legacy fields; the constructor leaves them at 0.
    try { Object.defineProperty(e, 'keyCode', { get: () => kc }); Object.defineProperty(e, 'which', { get: () => kc }); } catch { /* read-only */ }
    target.dispatchEvent(e);
  }
}
function isThenable(v: unknown): v is PromiseLike<unknown> {
  return (typeof v === 'object' || typeof v === 'function') && v !== null && typeof (v as { then?: unknown }).then === 'function';
}
async function runStep(step: Step): Promise<void> {
  switch (step.kind) {
    case 'eval': {
      const r = runProject(step.code);
      if (isThenable(r)) await r;
      await frame();
      return;
    }
    case 'advance': await sleep(step.ms); return;
    case 'key': pressKey(step.key); await frame(); return;
    case 'idle': await sleep(step.ms); return;
    case 'wait': {
      const t0 = Date.now();
      while (!evalProject(step.cond)) {
        if (Date.now() - t0 > step.timeout) throw new Error('wait condition not met: ' + step.cond);
        await sleep(16);
      }
      return;
    }
    case 'none': return;
  }
}
/** Wait until the page is ready (runtime.ready, else the load event); false after timeout ms. */
export function waitReady(timeout: number): Promise<boolean> {
  const t0 = Date.now();
  const ready = CFG.project.runtime.ready;
  return new Promise(ok => {
    const poll = (): void => {
      // The parser can yield between two page scripts: runtime.ready can be true before the
      // later scripts ran. "interactive" means every parser script ran.
      const r = ready ? document.readyState !== 'loading' && !!evalProject(ready) : document.readyState === 'complete';
      if (r || Date.now() - t0 > timeout) { ok(r); return; }
      sleep(50).then(poll, () => undefined);
    };
    poll();
  });
}
/** Run the steps of a state in the page as it is. Never rejects: a failure is in the answer. */
export async function enterInPlace(id: string): Promise<EnteredMessage> {
  const st = findState(id);
  if (!st) return { tux: 'entered', state: id, ok: false, error: 'unknown state' };
  const res: EnteredMessage = { tux: 'entered', state: id, ok: true, error: null };
  S.busy = true;
  try {
    // A state can replace the steps that run before every state (for example another language).
    const list = (st.before || CFG.stateDefaults.before).concat(st.setup);
    for (const s of list) await runStep(s);
    await sleep(st.settleMs !== null ? st.settleMs : CFG.stateDefaults.settleMs);
    if (st.expect && !evalProject(st.expect)) { res.ok = false; res.error = 'expect failed: ' + st.expect; }
  } catch (e: unknown) { res.ok = false; res.error = String(e instanceof Error ? e.message : e); }
  S.busy = false;
  res.key = stateKey();
  S.entered = { state: id, key: res.key };
  S.lastEntry = res;
  S.current = { ...S.current, key: undefined };
  track();
  return res;
}
// A new entry reloads the page: the page has no reset, and a reload is what the golden set did.
export function enter(id: string, opts?: { reload?: boolean }): Promise<EnteredMessage> {
  if (!findState(id)) { const r: EnteredMessage = { tux: 'entered', state: id, ok: false, error: 'unknown state' }; post(r); return Promise.resolve(r); }
  if (opts && opts.reload === false) return enterInPlace(id).then(r => { post(r); return r; });
  const u = new URL(location.href);
  u.searchParams.set('tux-state', id);
  location.replace(u.href);
  return new Promise(() => { /* the page unloads */ });
}
