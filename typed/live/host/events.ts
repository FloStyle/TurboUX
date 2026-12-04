// Client of the server-sent events of a live project (crates/turboux-live/src/events.rs). Used only
// when the project list names the capability `events`; else the host polls the pulse.
//
// Contract of the Rust live service:
// 1. `POST /api/live/<id>/events/ticket` with the session key, body `{}`. Reply 200
//    `{ ticket, expiresIn, url }`. The ticket is single use, valid 60 s, bound to the user of the
//    POST. 404 or 405 = no events route.
// 2. `GET /api/live/<id>/events?ticket=<ticket>`: `text/event-stream`. A bad ticket gives 401.
//    - `hello`: the pulse of the project (revision, revisions, presence, job). Always first.
//    - `revision`, `presence`, `job`: something changed. The host reads the pulse again.
//    - `drop`: the client fell behind; the server ends the stream.
//    - a comment line every 15 s. EventSource does not expose comments, so the client cannot see
//      them: an idle stream is not an error.
// The client takes a new ticket for each connection, because EventSource would reconnect with
// the used ticket. It reconnects with a doubling delay (6 s up to 30 s). When a ticket works but
// no stream confirms with `hello` (for example a proxy that buffers the stream), the client gives
// up after FALLBACK_AFTER tries and the caller polls the pulse.
import type { ApiResult } from '../api.ts';
import * as G from '../guards.ts';
import type { EventsTicketView } from '../views.ts';
import { liveNextDelay, LIVE_TIMING } from './logic.ts';

/** The parts of an EventSource that the client uses (a test gives a fake one). */
export interface EventSourceLike {
  addEventListener(type: string, fn: (event: MessageEvent) => void): void;
  close(): void;
}
/** An event of the stream that changes the state of the host. */
export type StreamChange =
  | { name: 'revision'; value: G.RevisionEventView }
  | { name: 'presence'; value: G.PresenceEventView }
  | { name: 'job'; value: G.JobEventView };
export interface EventsOptions<T> {
  ticket: () => Promise<ApiResult<EventsTicketView>>;
  url: (ticket: string) => string;
  open: (url: string) => EventSourceLike;
  /** The `hello` event: the pulse when the stream opens (also after each reconnect). */
  onHello: (pulse: G.PulseView) => void;
  /** A `revision`, `presence` or `job` event, checked by its guard. */
  onChange: (change: StreamChange) => void;
  /** The stream works (true) or failed and retries after `retry` ms (false). */
  onState: (ok: boolean, retry: number) => void;
  /** The server has no events route, or the stream never opens: the caller polls instead. */
  onUnavailable: () => void;
  /** A 401 on the ticket: the key changed. */
  refreshKey?: () => Promise<unknown>;
  /** Timer functions: the host gives the ones of its Scope, so a dispose stops them. */
  timers: { set: (fn: () => void, ms: number) => T; clear: (handle: T) => void };
  /** Time for `hello` to come after the stream is opened. */
  helloMs?: number;
}
export const EVENT_DATA_MAX = 1024 * 1024;
/** Opened streams in a row that gave no `hello` before the client gives up. */
export const FALLBACK_AFTER = 3;

export interface EventsClient { stop(): void; retryNow(): void; readonly failures: number; readonly connected: boolean }

/** The JSON of an event, or undefined when the data is not a string, is too large or is not JSON. */
function eventJson(event: MessageEvent): unknown {
  const data: unknown = event.data;
  if (typeof data !== 'string' || data.length > EVENT_DATA_MAX) return undefined;
  try { return JSON.parse(data); } catch { return undefined; }
}

export function startEvents<T>(o: EventsOptions<T>): EventsClient {
  const timers = o.timers;
  const helloMs = o.helloMs ?? 15000;
  let source: EventSourceLike | null = null;
  let retryTimer: T | null = null, helloTimer: T | null = null;
  let failures = 0, silent = 0, stopped = false, connected = false, generation = 0;

  function drop(): void {
    connected = false;
    // The listeners of a closed source stay attached; each one checks that its source is the current one.
    if (source) { try { source.close(); } catch { /* already closed */ } source = null; }
    if (helloTimer !== null) { timers.clear(helloTimer); helloTimer = null; }
  }
  function giveUp(): void {
    stopped = true;
    drop();
    o.onUnavailable();
  }
  /** `opened`: the ticket worked and a stream was opened, but it failed before `hello`. */
  function fail(opened: boolean): void {
    if (stopped) return;
    const confirmed = connected;
    drop();
    if (opened && !confirmed && ++silent >= FALLBACK_AFTER) { giveUp(); return; }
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
      if (t.kind === 'not-found') { giveUp(); return; }
      if (t.kind === 'unauthorized') await o.refreshKey?.().catch(() => null);
      fail(false);
      return;
    }
    let s: EventSourceLike;
    try { s = o.open(o.url(t.value.ticket)); } catch { giveUp(); return; }
    source = s;
    helloTimer = timers.set(() => { helloTimer = null; if (source === s) fail(true); }, helloMs);
    s.addEventListener('error', () => { if (source === s) fail(true); });
    s.addEventListener('hello', event => {
      if (source !== s) return;
      const pulse = G.helloEvent(eventJson(event));
      if (!pulse) return;
      if (helloTimer !== null) { timers.clear(helloTimer); helloTimer = null; }
      if (!connected) { connected = true; failures = 0; silent = 0; o.onState(true, 0); }
      o.onHello(pulse);
    });
    s.addEventListener('revision', event => {
      if (source !== s) return;
      const value = G.revisionEvent(eventJson(event));
      if (value) o.onChange({ name: 'revision', value });
    });
    s.addEventListener('presence', event => {
      if (source !== s) return;
      const value = G.presenceEvent(eventJson(event));
      if (value) o.onChange({ name: 'presence', value });
    });
    s.addEventListener('job', event => {
      if (source !== s) return;
      const value = G.jobEvent(eventJson(event));
      if (value) o.onChange({ name: 'job', value });
    });
    // The server ends the stream after `drop`. The next stream starts with `hello`, so the state
    // that the client missed comes back with it.
    s.addEventListener('drop', event => {
      if (source !== s || !G.dropEvent(eventJson(event))) return;
      fail(false);
    });
  }
  void connect();
  return {
    stop(): void { stopped = true; generation++; drop(); if (retryTimer !== null) { timers.clear(retryTimer); retryTimer = null; } },
    retryNow(): void { if (stopped || connected) return; if (retryTimer !== null) { timers.clear(retryTimer); retryTimer = null; } void connect(); },
    get failures() { return failures; },
    get connected() { return connected; },
  };
}
