// Host side of the page protocol (live-contract.md 6.2 and 9; tux/runtime/OVERLAY.md). The message
// types come from the page runtime (typed/runtime/messages.ts): one definition for both ends, so a
// change of a message breaks both builds.
//
// Trust: the page is project content. A message is accepted only when its origin is the origin of
// the application AND its source is the window of this iframe; then parseParentMessage checks every
// field. A malformed message is dropped.
//
// Flood: a page that posts in a loop cannot freeze the application. Each message event costs a
// constant check; at most `perSecond` messages per second are kept; the kept messages wait in a
// bounded queue where a newer message of a coalesced kind (state, tree, selected, concept, entered,
// changed per kind) replaces the older one; one flush per task parses and dispatches the queue.
//
// Ready: messages to the page wait until the page says `ready` (bounded, latest wins per kind).
// After every `ready` (the page reloads on a state entry) the link sends the messages that the
// owner gives in `resend()` first (user, layout, modes of this view), then the waiting ones.
import { isObj } from '../guards.ts';
import { parseParentMessage, type PageMessage, type ParentMessage } from '../../runtime/messages.ts';

export type ToPage = PageMessage;
export type FromPage = ParentMessage;
export type FromKind = FromPage['tux'];
export type FromOf<K extends FromKind> = Extract<FromPage, { tux: K }>;

/** The parts of a window that the link uses. */
export interface PostTarget { postMessage(message: unknown, targetOrigin: string): void }
/** The parts of a message event that the link reads. */
export interface MessageEventLike { readonly origin: string; readonly source: unknown; readonly data: unknown }

export interface PageLinkOptions {
  /** The window of the iframe now (null while it has none). Read on each message. */
  target: () => PostTarget | null;
  /** The origin of the application. */
  origin: string;
  /** Subscribes to the message events of the application window. Returns the unsubscribe function. */
  listen: (fn: (event: MessageEventLike) => void) => () => void;
  /** The messages to send after each `ready`, before the waiting ones. */
  resend?: () => readonly ToPage[];
  /** Runs fn in a later task. Returns a cancel function. */
  schedule?: (fn: () => void) => () => void;
  now?: () => number;
  /** A handler failed. */
  onError?: (error: unknown) => void;
  limits?: Partial<LinkLimits>;
}
export interface LinkLimits {
  /** Messages kept per second; the others are dropped. */
  perSecond: number;
  /** Incoming messages that wait for the flush. */
  incoming: number;
  /** Outgoing messages that wait for `ready`. */
  outgoing: number;
}
export const LINK_LIMITS: LinkLimits = { perSecond: 300, incoming: 64, outgoing: 32 };

export interface LinkStats { received: number; refused: number; dropped: number; invalid: number; dispatched: number; flushes: number }

// Kinds of the page that only matter in their newest version.
const COALESCED = new Set<string>(['state', 'tree', 'selected', 'concept', 'entered']);
// Messages to the page that only matter in their newest version: one per key.
function outKey(m: ToPage): string | null {
  switch (m.tux) {
    case 'mode': case 'layout': case 'user': case 'concept': case 'tree': case 'enter': case 'select': return m.tux;
    case 'reload': return 'reload:' + m.what;
    case 'insert': return null;
    default: { const never: never = m; return never; }
  }
}
const defaultSchedule = (fn: () => void): (() => void) => { const t = setTimeout(fn, 0); return () => clearTimeout(t); };

interface Pending { kind: string; data: unknown }
type Handlers = { [K in FromKind]: Set<(message: FromOf<K>) => void> };
const noHandlers = (): Handlers => ({ ready: new Set(), entered: new Set(), state: new Set(), selected: new Set(), changed: new Set(), inserted: new Set(), concept: new Set(), tree: new Set(), leave: new Set() });

export class PageLink {
  readonly #o: PageLinkOptions;
  readonly #limits: LinkLimits;
  #handlers: Handlers = noHandlers();
  readonly #incoming: Pending[] = [];
  readonly #slots = new Map<string, Pending>();
  readonly #outgoing: { key: string | null; message: ToPage }[] = [];
  readonly #stats: LinkStats = { received: 0, refused: 0, dropped: 0, invalid: 0, dispatched: 0, flushes: 0 };
  #unlisten: (() => void) | null;
  #cancelFlush: (() => void) | null = null;
  #ready = false;
  #disposed = false;
  #windowStart = 0;
  #windowCount = 0;

  constructor(options: PageLinkOptions) {
    this.#o = options;
    this.#limits = { ...LINK_LIMITS, ...options.limits };
    this.#unlisten = options.listen(event => this.#receive(event));
  }

  get ready(): boolean { return this.#ready; }
  stats(): Readonly<LinkStats> { return { ...this.#stats }; }
  /** Waiting messages, both directions (tests). */
  queued(): { incoming: number; outgoing: number } { return { incoming: this.#incoming.length, outgoing: this.#outgoing.length }; }

  /** A handler for one kind of message of the page. Returns the remove function. */
  on<K extends FromKind>(kind: K, fn: (message: FromOf<K>) => void): () => void {
    const set: Set<(message: FromOf<K>) => void> = this.#handlers[kind];
    set.add(fn);
    return () => { set.delete(fn); };
  }

  /** Sends now when the page is ready; else the message waits (latest wins per kind, bounded). */
  post(message: ToPage): void {
    if (this.#disposed) return;
    if (this.#ready) { this.#send(message); return; }
    const key = outKey(message);
    if (key !== null) { const at = this.#outgoing.findIndex(item => item.key === key); if (at >= 0) this.#outgoing.splice(at, 1); }
    if (this.#outgoing.length >= this.#limits.outgoing) this.#outgoing.shift();
    this.#outgoing.push({ key, message });
  }

  /** The iframe navigates: the new page must say `ready` again. Waiting messages stay. */
  reset(): void { this.#ready = false; this.#incoming.length = 0; this.#slots.clear(); }

  /** Drops every waiting message, handler and listener. The link is unusable after it. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#ready = false;
    this.#unlisten?.(); this.#unlisten = null;
    this.#cancelFlush?.(); this.#cancelFlush = null;
    this.#incoming.length = 0; this.#slots.clear(); this.#outgoing.length = 0; this.#handlers = noHandlers();
  }

  #send(message: ToPage): void {
    const target = this.#o.target();
    if (!target) return;
    try { target.postMessage(message, this.#o.origin); } catch { /* the page is loading: the resend after ready covers it */ }
  }

  #receive(event: MessageEventLike): void {
    if (this.#disposed) return;
    this.#stats.received++;
    const target = this.#o.target();
    if (event.origin !== this.#o.origin || target === null || event.source !== target) { this.#stats.refused++; return; }
    const now = (this.#o.now ?? Date.now)();
    if (now - this.#windowStart >= 1000) { this.#windowStart = now; this.#windowCount = 0; }
    if (++this.#windowCount > this.#limits.perSecond) { this.#stats.dropped++; return; }
    const data = event.data;
    const kind = isObj(data) && typeof data['tux'] === 'string' ? data['tux'] : null;
    if (!isObj(data) || kind === null || kind.length > 16) { this.#stats.invalid++; return; }
    const what = data['what'];
    const slotKey = kind === 'changed' && typeof what === 'string' ? 'changed:' + what.slice(0, 16) : COALESCED.has(kind) ? kind : null;
    const slot = slotKey === null ? undefined : this.#slots.get(slotKey);
    if (slot) { slot.data = data; this.#stats.dropped++; }
    else if (this.#incoming.length >= this.#limits.incoming) { this.#stats.dropped++; return; }
    else {
      const item: Pending = { kind, data };
      this.#incoming.push(item);
      if (slotKey !== null) this.#slots.set(slotKey, item);
    }
    if (!this.#cancelFlush) this.#cancelFlush = (this.#o.schedule ?? defaultSchedule)(() => this.#flush());
  }

  #flush(): void {
    this.#cancelFlush = null;
    if (this.#disposed) return;
    this.#stats.flushes++;
    const batch = this.#incoming.splice(0);
    this.#slots.clear();
    for (const item of batch) {
      if (this.#disposed) return;
      const message = parseParentMessage(item.data);
      if (!message) { this.#stats.invalid++; continue; }
      // One case per kind: the compiler checks that each handler set gets messages of its kind only.
      switch (message.tux) {
        case 'ready': this.#onReady(); this.#emit(this.#handlers.ready, message); break;
        case 'entered': this.#emit(this.#handlers.entered, message); break;
        case 'state': this.#emit(this.#handlers.state, message); break;
        case 'selected': this.#emit(this.#handlers.selected, message); break;
        case 'changed': this.#emit(this.#handlers.changed, message); break;
        case 'inserted': this.#emit(this.#handlers.inserted, message); break;
        case 'concept': this.#emit(this.#handlers.concept, message); break;
        case 'tree': this.#emit(this.#handlers.tree, message); break;
        case 'leave': this.#emit(this.#handlers.leave, message); break;
        default: { const never: never = message; return never; }
      }
    }
  }

  #onReady(): void {
    this.#ready = true;
    const fresh = this.#o.resend?.() ?? [];
    const sent = new Set<string>();
    for (const m of fresh) { this.#send(m); const k = outKey(m); if (k !== null) sent.add(k); }
    for (const item of this.#outgoing.splice(0)) if (item.key === null || !sent.has(item.key)) this.#send(item.message);
  }

  #emit<M extends FromPage>(set: Set<(message: M) => void>, message: M): void {
    for (const fn of [...set]) {
      this.#stats.dispatched++;
      try { fn(message); } catch (error) { this.#o.onError?.(error); }
    }
  }
}

/** A link on a real iframe of this document. */
export function linkFrame(frame: HTMLIFrameElement, options: Omit<PageLinkOptions, 'target' | 'origin' | 'listen'> & { origin?: string }): PageLink {
  return new PageLink({
    ...options,
    origin: options.origin ?? location.origin,
    target: () => frame.contentWindow,
    listen: fn => { const h = (event: MessageEvent) => fn(event); window.addEventListener('message', h); return () => window.removeEventListener('message', h); },
  });
}
