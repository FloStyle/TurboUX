// The live updates of one open project: the pulse (every 3 s), or the events stream when the
// server lists the capability `events` (each stream event makes the host read the pulse once), with
// the pulse as the fallback; the presence of this user;
// the server-down back-off and its recovery (a 401 reads the session key again).
// Also the user name store and the canvas document of a project.
import type { LiveClient } from '../api.ts';
import * as G from '../guards.ts';
import type { C, CanvasDocumentView, LiveCapability } from '../views.ts';
import { startEvents, type EventSourceLike, type EventsClient } from './events.ts';
import { eventsUrl, type Place, type ProjectId } from './ids.ts';
import { LIVE_TIMING, LIVE_USER_KEY, LIVE_USER_KEY_OLD, USER_MAX, liveNextDelay } from './logic.ts';
import { liveGraphOf, liveSeedLayout, type CanvasGraphSource } from './layout.ts';
import type { Scope } from './dom.ts';

/** The session key of the local service, as src/service-ui.js gives it. */
export interface ServiceConnection {
  readonly key: string | null;
  currentKey?: () => string | null;
  refreshKey?: () => Promise<unknown>;
}

/** Where the pulse comes from. `list`: an older server with no pulse route (project revision only). */
export type FeedMode = 'events' | 'pulse' | 'list';

export interface FeedOptions {
  client: LiveClient;
  project: ProjectId;
  capabilities: readonly LiveCapability[];
  place: Place;
  scope: Scope;
  /** A pulse. `real`: false for the synthetic pulse of the project list (no presence, no kinds). */
  onPulse(pulse: G.PulseView, real: boolean): void;
  onServer(ok: boolean, retry: number): void;
  onMessage(text: string): void;
  refreshKey(): Promise<unknown>;
  /** The presence of this user now, or null when there is no user name. */
  presence(): C.PresenceBody | null;
  openStream?: (url: string) => EventSourceLike;
}
export interface Feed { mode(): FeedMode; retryNow(): void; sendPresence(force: boolean): void; failures(): number; stop(): void }

export function startFeed(o: FeedOptions): Feed {
  const caps = new Set(o.capabilities);
  // A server with no capability list (older) gets the 404 test of each route.
  const known = caps.size > 0;
  let mode: FeedMode = known && !caps.has('pulse') ? 'list' : 'pulse';
  let presenceOn = !known || caps.has('presence');
  let failures = 0, stopped = false, timer: ReturnType<typeof setTimeout> | null = null, busy = false, warned = false;
  let events: EventsClient | null = null;

  async function tick(): Promise<void> {
    timer = null;
    if (stopped || busy || mode === 'events') return;
    busy = true;
    let failed = false;
    try {
      if (mode === 'pulse') {
        const r = await o.client.pulse(o.project);
        if (stopped) return;
        if (r.ok) o.onPulse(r.value, true);
        else if (r.kind === 'not-found') mode = 'list';
        else failed = await failure(r.kind, r.message);
      }
      if (mode === 'list' && !stopped) {
        const r = await o.client.projects();
        if (stopped) return;
        if (r.ok) { const item = r.value.find(p => p.id === o.project); o.onPulse({ revision: item?.revision ?? 0, revisions: {}, presence: [], job: null }, false); }
        else failed = await failure(r.kind, r.message);
      }
    } finally { busy = false; }
    if (stopped) return;
    failures = failed ? failures + 1 : 0;
    const delay = liveNextDelay(mode === 'list' ? LIVE_TIMING.fallback : LIVE_TIMING.pulse, failures);
    o.onServer(!failed, delay);
    timer = o.scope.timeout(() => void tick(), delay);
  }
  /** True when the failure means "server not reachable"; other failures are reported once. */
  async function failure(kind: string, message: string): Promise<boolean> {
    if (kind === 'network') return true;
    if (kind === 'unauthorized') { await o.refreshKey().catch(() => null); return true; }
    if (!warned) { warned = true; o.onMessage('Live updates: ' + message); }
    return false;
  }

  // A stream event says only that something changed: the host reads the pulse once for a burst of events.
  let pullTimer: ReturnType<typeof setTimeout> | null = null, pulling = false, pullAgain = false;
  function schedulePull(): void {
    if (stopped || pullTimer !== null) return;
    pullTimer = o.scope.timeout(() => { pullTimer = null; void pull(); }, LIVE_TIMING.debounce);
  }
  async function pull(): Promise<void> {
    if (stopped || mode !== 'events') return;
    if (pulling) { pullAgain = true; return; }
    pulling = true;
    try {
      const r = await o.client.pulse(o.project);
      if (!stopped && mode === 'events' && r.ok) o.onPulse(r.value, true);
    } finally { pulling = false; }
    if (pullAgain) { pullAgain = false; schedulePull(); }
  }
  function startStream(open: (url: string) => EventSourceLike): void {
    events = startEvents({
      ticket: () => o.client.eventsTicket(o.project),
      url: ticket => eventsUrl(o.place, o.project, ticket),
      open,
      onHello: p => o.onPulse(p, true),
      onChange: () => schedulePull(),
      onState: (ok, retry) => { failures = ok ? 0 : failures + 1; o.onServer(ok, retry); },
      // No events route, or the stream never opens: poll the pulse.
      onUnavailable: () => { events = null; if (!stopped) { mode = 'pulse'; o.scope.clear(pullTimer); pullTimer = null; void tick(); } },
      refreshKey: o.refreshKey,
      timers: { set: (fn, ms) => o.scope.timeout(fn, ms), clear: h => o.scope.clear(h) },
    });
  }

  let presenceKey = '';
  async function sendPresence(force: boolean): Promise<void> {
    if (stopped || !presenceOn) return;
    const body = o.presence();
    if (!body) return;
    const key = JSON.stringify(body);
    if (!force && key === presenceKey) return;
    presenceKey = key;
    const r = await o.client.presence(o.project, body);
    if (!r.ok && r.kind === 'not-found' && !known) presenceOn = false;
  }
  o.scope.interval(() => { if (!failures) void sendPresence(true); }, LIVE_TIMING.presence);

  const open = o.openStream ?? (typeof EventSource === 'undefined' ? null : (url: string) => new EventSource(url));
  if (caps.has('events') && open) { mode = 'events'; startStream(open); } else void tick();

  return {
    mode: () => mode,
    retryNow(): void {
      if (stopped || !failures) return;
      if (events) { events.retryNow(); return; }
      o.scope.clear(timer); timer = null; void tick();
    },
    sendPresence: force => void sendPresence(force),
    failures: () => failures,
    stop(): void { stopped = true; events?.stop(); events = null; o.scope.clear(timer); timer = null; o.scope.clear(pullTimer); pullTimer = null; },
  };
}

// ---------- user name ----------
export interface UserStore { get(): string; set(name: string): void }
export function userStore(storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage()): UserStore {
  return {
    get(): string { try { return (storage?.getItem(LIVE_USER_KEY) ?? storage?.getItem(LIVE_USER_KEY_OLD) ?? '').slice(0, USER_MAX); } catch { return ''; } },
    set(name: string): void { try { storage?.setItem(LIVE_USER_KEY, name); } catch { /* private window: this session only */ } },
  };
}
function safeStorage(): Storage | null { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } }

// ---------- canvas document ----------
/** The project document that the canvas loads (src/main.js `load`). */
export interface CanvasProject {
  format: 'turboui-project';
  version: 1;
  baseline: { readonly [key: string]: unknown };
  working: { readonly [key: string]: unknown };
  editor: { readonly [key: string]: unknown; positions: Record<string, C.Point> };
  revision: number;
}
/**
 * The canvas project of a live project. Saved positions win. With none, the compact seed of the
 * canvas document generator: a service that still seeds with an older sparse layout gives the same
 * picture as one that uses the generator.
 */
export function canvasProject(doc: CanvasDocumentView): CanvasProject {
  const editor = { ...doc.editor };
  if (!doc.saved) editor.positions = liveSeedLayout(liveGraphOf(graphSource(doc.working))).positions;
  return { format: 'turboui-project', version: 1, baseline: doc.baseline ?? doc.working, working: doc.working, editor, revision: doc.revision };
}
/** The fields of the working document that the layout reads, checked one by one. */
function graphSource(working: { readonly [key: string]: unknown }): CanvasGraphSource {
  const actions = G.mapList(working['actions'], a => (G.isObj(a) && typeof a['id'] === 'string' ? {
    id: a['id'],
    rules: G.mapList(a['rules'], r => (G.isObj(r) ? { effects: G.mapList(r['effects'], e => (G.isObj(e) && typeof e['type'] === 'string' ? { type: e['type'], screen: typeof e['screen'] === 'string' ? e['screen'] : undefined } : null)) } : null)),
  } : null));
  const screens = G.mapList(working['screens'], s => (G.isObj(s) && typeof s['id'] === 'string' ? {
    id: s['id'], lane: G.strOrNull(s['lane']), back: G.strOrNull(s['back']), pause: G.strOrNull(s['pause']),
    controls: G.mapList(s['controls'], c => (G.isObj(c) ? { action: G.strOrNull(c['action']) } : null)),
  } : null));
  return { start: G.strOrNull(working['start']), actions, screens };
}
