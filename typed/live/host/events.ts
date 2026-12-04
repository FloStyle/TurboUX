// Client of the server-sent events of a live project. Used only when the project list names the
// capability `events`; else, and whenever the stream route is absent, the host polls the pulse.
//
// Contract that the server must provide (not in the generated types yet; SERVER AGENT):
// 1. `POST /api/live/<id>/events` with the session key (X-TurboUX-Key), body `{}`.
//    Reply 200 `{ "ticket": "<8 to 200 characters of A-Z a-z 0-9 . _ ~ ->" }`. The ticket is single
//    use, valid at most 60 s, and bound to the session of the POST. 404 = no events route.
// 2. `GET /api/live/<id>/events?ticket=<ticket>`: `text/event-stream`. An unknown, used or expired
//    ticket gives 401 or 403 and no stream.
//    - event `pulse`, data: the JSON of `GET /api/live/<id>/pulse` (revision, revisions, presence,
//      job). One at the start, then one at each change.
//    - a comment line (`: keep-alive`) at least every 15 s, so a proxy keeps the connection.
//    The server closes the stream when the session ends.
// The client takes a new ticket for each connection, reconnects with a doubling delay (3 s up to
// 30 s), and reconnects when no event or comment came for 45 s. EventSource does not expose the
// keep-alive comments: the server should also send `event: ping` every 15 s; the client accepts it.
import type { ApiResult } from '../api.ts';
import type { EventsTicketView } from '../views.ts';
import { liveNextDelay, LIVE_TIMING } from './logic.ts';

/** The parts of an EventSource that the client uses (a test gives a fake one). */
export interface EventSourceLike {
  addEventListener(type: string, fn: (event: MessageEvent) => void): void;
  close(): void;
}
export interface EventsOptions<T> {
  ticket: () => Promise<ApiResult<EventsTicketView>>;
  url: (ticket: string) => string;
  open: (url: string) => EventSourceLike;
  /** The JSON text of a pulse event, parsed (size checked). */
  onPulse: (value: unknown) => void;
  /** The stream works (true) or failed and retries after `retry` ms (false). */
  onState: (ok: boolean, retry: number) => void;
  /** The server has no events route: the caller polls instead. */
  onUnavailable: () => void;
  /** A 401 on the ticket: the key changed. */
  refreshKey?: () => Promise<unknown>;
  /** Timer functions: the host gives the ones of its Scope, so a dispose stops them. */
  timers: { set: (fn: () => void, ms: number) => T; clear: (handle: T) => void };
  silenceMs?: number;
}
export const EVENT_DATA_MAX = 1024 * 1024;

export interface EventsClient { stop(): void; retryNow(): void; readonly failures: number; readonly connected: boolean }

export function startEvents<T>(o: EventsOptions<T>): EventsClient {
  const timers = o.timers;
  const silence = o.silenceMs ?? 45000;
  let source: EventSourceLike | null = null;
  let retryTimer: T | null = null, watchTimer: T | null = null;
  let failures = 0, stopped = false, connected = false, generation = 0;

  function watch(): void {
    if (watchTimer !== null) timers.clear(watchTimer);
    watchTimer = timers.set(() => { watchTimer = null; fail(); }, silence);
  }
  function drop(): void {
    connected = false;
    // The listeners of a closed source stay attached; each one checks that its source is the current one.
    if (source) { try { source.close(); } catch { /* already closed */ } source = null; }
    if (watchTimer !== null) { timers.clear(watchTimer); watchTimer = null; }
  }
  function fail(): void {
    if (stopped) return;
    drop();
    failures++;
    const delay = liveNextDelay(LIVE_TIMING.pulse, failures);
    o.onState(false, delay);
    if (retryTimer !== null) timers.clear(retryTimer);
    retryTimer = timers.set(() => { retryTimer = null; void connect(); }, delay);
  }
  async function connect(): Promise<void> {
    if (stopped) return;
    const mine = ++generation;
    const t = await o.ticket();
    if (stopped || mine !== generation) return;
    if (!t.ok) {
      if (t.kind === 'not-found') { stopped = true; o.onUnavailable(); return; }
      if (t.kind === 'unauthorized') await o.refreshKey?.().catch(() => null);
      fail();
      return;
    }
    let s: EventSourceLike;
    try { s = o.open(o.url(t.value.ticket)); } catch { fail(); return; }
    source = s;
    s.addEventListener('open', () => { if (source !== s) return; connected = true; failures = 0; o.onState(true, 0); watch(); });
    s.addEventListener('error', () => { if (source === s) fail(); });
    s.addEventListener('ping', () => { if (source === s) watch(); });
    s.addEventListener('pulse', event => {
      if (source !== s) return;
      watch();
      const data: unknown = event.data;
      if (typeof data !== 'string' || data.length > EVENT_DATA_MAX) return;
      let value: unknown;
      try { value = JSON.parse(data); } catch { return; }
      if (!connected) { connected = true; failures = 0; o.onState(true, 0); }
      o.onPulse(value);
    });
    watch();
  }
  void connect();
  return {
    stop(): void { stopped = true; generation++; drop(); if (retryTimer !== null) { timers.clear(retryTimer); retryTimer = null; } },
    retryNow(): void { if (stopped || connected) return; if (retryTimer !== null) { timers.clear(retryTimer); retryTimer = null; } void connect(); },
    get failures() { return failures; },
    get connected() { return connected; },
  };
}
