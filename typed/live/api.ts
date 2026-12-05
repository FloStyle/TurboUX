// Typed client of the live service (/api/live/...). Contract: live-contract.md sections 4 and 9.13.
// - Every call returns an ApiResult: a failure is a value with a kind, never an exception, so a caller
//   cannot forget the 409 path. A stale revision gives kind "conflict".
// - Every call carries the session key (X-TurboUX-Key) and has a timeout (AbortController).
// - A 401 reads the key again. A read is sent again once with the new key; a write is never sent
//   twice: the caller gets "unauthorized" and the user presses the button again.
// - Every answer goes through a guard of guards.ts before the caller sees it.
import type * as V from './views.ts';
import type { C } from './views.ts';
import * as G from './guards.ts';

export type FailureKind = 'conflict' | 'unauthorized' | 'not-found' | 'too-large' | 'invalid' | 'network' | 'server';
export interface ApiFailure { readonly ok: false; readonly kind: FailureKind; readonly status: number; readonly message: string; readonly body: unknown }
export interface ApiSuccess<T> { readonly ok: true; readonly value: T }
export type ApiResult<T> = ApiSuccess<T> | ApiFailure;

/** The part of a fetch Response that the client reads. */
export interface ResponseLike { readonly ok: boolean; readonly status: number; readonly headers: { get(name: string): string | null }; json(): Promise<unknown>; text?: () => Promise<string> }
export type FetchLike = (url: string, init: RequestInit) => Promise<ResponseLike>;
type KeySource = string | (() => string | null | undefined | Promise<string | null | undefined>);
export interface LiveClientOptions {
  /** The session key, a getter, or nothing: the client then reads `GET /api/session`. */
  key?: KeySource;
  /** Called after a 401 when `key` is a getter: it must make the getter give the new key. */
  refreshKey?: () => Promise<unknown>;
  base?: string;
  fetchImpl?: FetchLike;
  /** Milliseconds. */
  timeouts?: Partial<Record<'read' | 'write' | 'upload', number>>;
}

const KEY_HEADER = 'X-TurboUX-Key';
export const ok = <T>(value: T): ApiSuccess<T> => ({ ok: true, value });
export const fail = (kind: FailureKind, status: number, message: string, body: unknown = null): ApiFailure => ({ ok: false, kind, status, message, body });
/** A route that this server does not have yet (404, 405, 501): the panel says so once, quietly. */
export const isAbsent = (f: ApiFailure): boolean => f.kind === 'not-found';

export function failureKind(status: number): FailureKind {
  if (status === 409 || status === 429) return 'conflict';
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 404 || status === 405 || status === 410 || status === 501) return 'not-found';
  if (status === 413) return 'too-large';
  if (status >= 400 && status < 500) return 'invalid';
  return 'server';
}

type Method = 'GET' | 'POST' | 'PUT' | 'HEAD';
interface SendOptions { method: Method; body?: unknown; raw?: BodyInit; contentType?: string; text?: boolean; signal?: AbortSignal | undefined }

export type LiveClient = ReturnType<typeof createLiveClient>;

export function createLiveClient(options: LiveClientOptions = {}) {
  const base = options.base ?? '';
  const doFetch: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const timeouts = { read: 15000, write: 30000, upload: 120000, ...options.timeouts };
  let keyPromise: Promise<string | null> | null = null;
  const seg = (value: string | number) => encodeURIComponent(String(value));
  const p = (projectId: string) => seg(projectId) + '/';

  async function sessionKey(): Promise<string | null> {
    const k = options.key;
    if (typeof k === 'function') return (await k()) ?? null;
    if (k) return k;
    keyPromise ??= (async () => {
      const r = await doFetch(base + '/api/session', { method: 'GET' });
      const v = await r.json();
      return G.isObj(v) && typeof v['key'] === 'string' ? v['key'] : null;
    })().catch(() => { keyPromise = null; return null; });
    return keyPromise;
  }
  async function refresh(): Promise<void> {
    keyPromise = null;
    if (options.refreshKey) { try { await options.refreshKey(); } catch { /* the next call reports the failure */ } }
  }

  /** One HTTP exchange with a timeout. Gives the parsed body (JSON, or text when asked). */
  async function exchange(path: string, o: SendOptions, key: string | null): Promise<ApiResult<unknown>> {
    const headers: Record<string, string> = {};
    if (key) headers[KEY_HEADER] = key;
    if (o.raw !== undefined) headers['Content-Type'] = o.contentType ?? 'application/octet-stream';
    else if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    const ctrl = new AbortController();
    const limit = o.raw !== undefined ? timeouts.upload : o.method === 'GET' || o.method === 'HEAD' ? timeouts.read : timeouts.write;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, limit);
    const outer = o.signal;
    const onAbort = () => ctrl.abort();
    outer?.addEventListener('abort', onAbort, { once: true });
    try {
      const init: RequestInit = { method: o.method, headers, signal: ctrl.signal };
      if (o.raw !== undefined) init.body = o.raw; else if (o.body !== undefined) init.body = JSON.stringify(o.body);
      let response: ResponseLike;
      try { response = await doFetch(path, init); }
      catch (error) {
        if (timedOut) return fail('network', 0, 'The service did not answer in ' + Math.round(limit / 1000) + ' s.');
        if (outer?.aborted) return fail('network', 0, 'The request was cancelled.');
        return fail('network', 0, 'The service does not answer. ' + (error instanceof Error ? error.message : ''));
      }
      const type = response.headers.get('content-type') ?? '';
      let value: unknown = null;
      try {
        if (type.includes('json')) value = await response.json();
        else if (response.text) { const t = await response.text(); value = o.text && response.ok ? t : (() => { try { return JSON.parse(t); } catch { return t ? { error: t.slice(0, 300) } : null; } })(); }
        else value = await response.json();
      } catch { value = null; }
      if (response.ok) return ok(value);
      const msg = G.isObj(value) && typeof value['error'] === 'string' ? value['error'] : 'HTTP ' + response.status;
      return fail(failureKind(response.status), response.status, msg, value);
    } finally { clearTimeout(timer); outer?.removeEventListener('abort', onAbort); }
  }

  async function send(path: string, o: SendOptions): Promise<ApiResult<unknown>> {
    const url = base + '/api/live/' + path;
    const first = await exchange(url, o, await sessionKey());
    if (first.ok || first.status !== 401) return first;
    // A restarted service has a new session key: read it again. A write is not sent twice.
    await refresh();
    if (o.method !== 'GET' && o.method !== 'HEAD') return fail('unauthorized', 401, 'The session key changed. Nothing was saved: press the button again.', first.body);
    return exchange(url, o, await sessionKey());
  }
  /** The answer through its guard: a shape that the guard refuses is a server failure. */
  function checked<T>(r: ApiResult<unknown>, guard: (v: unknown) => T | null | undefined, what: string): ApiResult<T> {
    if (!r.ok) return r;
    const v = guard(r.value);
    return v === null || v === undefined ? fail('server', 200, 'The server answer for ' + what + ' has an unexpected shape.', r.value) : ok(v);
  }
  const get = <T>(path: string, guard: (v: unknown) => T | null | undefined, what: string, signal?: AbortSignal) => send(path, { method: 'GET', signal }).then(r => checked(r, guard, what));
  const post = <T>(path: string, body: unknown, guard: (v: unknown) => T | null | undefined, what: string) => send(path, { method: 'POST', body }).then(r => checked(r, guard, what));
  const write = (path: string, body: unknown) => post(path, body, G.writeReply, 'the write');
  const withAuthor = <T extends object>(body: T, author: string | null | undefined): T & { author?: string } => (author ? { ...body, author } : body);
  const uploadQuery = (author: string | null | undefined, rev: number | null | undefined) => {
    const q: string[] = [];
    if (author) q.push('author=' + encodeURIComponent(author));
    if (Number.isInteger(rev) && (rev ?? -1) >= 0) q.push('expectedRevision=' + String(rev));
    return q.length ? '?' + q.join('&') : '';
  };
  /** A static route of the project (no key). Only paths under /live/ are fetched. */
  async function staticGet(url: string, text: boolean, signal?: AbortSignal): Promise<ApiResult<unknown>> {
    if (!/^\/live\/[^?#]*$/.test(url.startsWith(base) ? url.slice(base.length) : url)) return fail('invalid', 0, 'Refused a link outside the project: ' + url.slice(0, 120));
    return exchange(url.startsWith(base) ? url : base + url, { method: 'GET', text, signal }, null);
  }

  return {
    // ---------- reads ----------
    projects: (signal?: AbortSignal) => get('projects', G.projects, 'the project list', signal),
    summary: (id: string, signal?: AbortSignal) => get(p(id) + 'summary', G.summary, 'the summary', signal),
    /** The summary as JSON: the host reads the badge facts of each screen (comments, lint, evidence). */
    summaryFacts: (id: string, signal?: AbortSignal) => get(p(id) + 'summary', v => (G.isObj(v) ? v : null), 'the summary', signal),
    flow: (id: string, signal?: AbortSignal) => get(p(id) + 'flow', G.flow, 'flow.json', signal),
    tracker: (id: string, signal?: AbortSignal) => get(p(id) + 'tracker', G.tracker, 'the tracker', signal),
    lint: (id: string, signal?: AbortSignal) => get(p(id) + 'lint', v => (v === null ? { lint: null } : (() => { const l = G.lint(v); return l ? { lint: l } : null; })()), 'the lint findings', signal),
    provenance: (id: string, signal?: AbortSignal) => get(p(id) + 'provenance', G.provenance, 'provenance.json', signal),
    feedback: (id: string, signal?: AbortSignal) => get(p(id) + 'feedback', G.feedback, 'the comments', signal),
    overrides: (id: string, signal?: AbortSignal) => get(p(id) + 'overrides', G.overrides, 'the override records', signal),
    ids: (id: string, signal?: AbortSignal) => get(p(id) + 'ids', G.ids, 'the ID maps', signal),
    decisions: (id: string, signal?: AbortSignal) => get(p(id) + 'decisions', G.decisions, 'the lint decisions', signal),
    tokens: (id: string, signal?: AbortSignal) => get(p(id) + 'tokens', G.tokens, 'the token registry', signal),
    components: (id: string, signal?: AbortSignal) => get(p(id) + 'components', G.components, 'the component registry', signal),
    bindings: (id: string, signal?: AbortSignal) => get(p(id) + 'bindings', G.bindings, 'the game bindings', signal),
    concepts: (id: string, screen?: string, signal?: AbortSignal) => get(p(id) + 'concepts' + (screen ? '/' + seg(screen) : ''), G.concepts, 'the concepts', signal),
    intake: (id: string, signal?: AbortSignal) => get(p(id) + 'intake', G.intake, 'the intake pages', signal),
    intakeItem: (id: string, name: string, signal?: AbortSignal) => get(p(id) + 'intake/' + seg(name), G.intakeItem, 'the intake report', signal),
    spec: (id: string, screen: string, signal?: AbortSignal) => get(p(id) + 'spec/' + seg(screen), G.spec, 'the screen spec', signal),
    contracts: (id: string, signal?: AbortSignal) => get(p(id) + 'contracts', G.contractList, 'the contract list', signal),
    contract: (id: string, screen: string, rev: number | null, signal?: AbortSignal) => get(p(id) + 'contracts/' + seg(screen) + (rev != null ? '/' + seg(rev) : ''), G.contract, 'the contract', signal),
    pack: (id: string, screen: string, rev: number | null, signal?: AbortSignal) => send(p(id) + 'contracts/' + seg(screen) + (rev != null ? '/' + seg(rev) : '') + '?pack=1', { method: 'GET', text: true, signal })
      .then(r => checked(r, v => (typeof v === 'string' ? v : G.isObj(v) && typeof v['text'] === 'string' ? v['text'] : null), 'the pack')),
    jobs: (id: string, signal?: AbortSignal) => get(p(id) + 'jobs', G.jobs, 'the job list', signal),
    job: (id: string, jobId: string, signal?: AbortSignal) => get(p(id) + 'jobs/' + seg(jobId), G.jobStatusView, 'the job', signal),
    pulse: (id: string, signal?: AbortSignal) => get(p(id) + 'pulse', G.pulse, 'the pulse', signal),
    /** The canvas document of the project, with the saved or seeded frame positions. */
    canvas: (id: string, signal?: AbortSignal) => get(p(id) + 'canvas', G.canvasDocument, 'the canvas document', signal),
    /** The scene document of the latest contract of a screen. */
    scene: (id: string, screen: string, signal?: AbortSignal) => get(p(id) + 'scene/' + seg(screen), G.sceneDocument, 'the scene', signal),
    unrealIndex: (id: string, query: string, signal?: AbortSignal) => get(p(id) + 'unreal-index?query=' + encodeURIComponent(query.slice(0, 120)), G.indexSearch, 'the game index', signal),
    // ---------- writes: each one is sent once ----------
    startJob: (id: string, type: C.JobType, args: Record<string, C.JsonValue>, author?: string | null) => post(p(id) + 'jobs', withAuthor<C.JobStartBody>({ type, args }, author), G.jobStart, 'the job start'),
    saveFeedback: (id: string, body: C.FeedbackBody) => write(p(id) + 'feedback', body),
    saveProvenance: (id: string, body: C.ProvenanceBody) => write(p(id) + 'provenance', body),
    saveTracker: (id: string, body: C.TrackerBody, author?: string | null) => write(p(id) + 'tracker', withAuthor(body, author)),
    saveOverrides: (id: string, body: C.OverridesBody, author?: string | null) => write(p(id) + 'overrides', withAuthor(body, author)),
    renameToken: (id: string, body: C.TokenRenameBody) => write(p(id) + 'tokens', body),
    saveBindings: (id: string, body: C.BindingsBody) => write(p(id) + 'bindings', body),
    saveDecisions: (id: string, body: C.DecisionsBody) => write(p(id) + 'decisions', body),
    saveSpec: (id: string, screen: string, body: C.SpecBody) => write(p(id) + 'spec/' + seg(screen), body),
    saveConcept: (id: string, body: C.ConceptBody) => write(p(id) + 'concepts', body),
    /** A single-use ticket for the events stream (the stream cannot carry the key header). */
    eventsTicket: (id: string) => post(p(id) + 'events/ticket', {}, G.eventsTicket, 'the events ticket'),
    presence: (id: string, body: C.PresenceBody) => post(p(id) + 'presence', body, v => (G.isObj(v) || v === null ? true : null), 'the presence'),
    /** Uploads carry the author and the expected revision in the query: the body is the bytes. */
    uploadConcept: (id: string, screen: string, conceptId: string, file: BodyInit, type: string, author?: string | null, expectedRevision?: number | null) =>
      send(p(id) + 'concepts/' + seg(screen) + '/' + seg(conceptId) + '/image' + uploadQuery(author, expectedRevision), { method: 'PUT', raw: file, contentType: type }).then(r => checked(r, G.writeReply, 'the upload')),
    uploadIntake: (id: string, name: string, file: BodyInit, author?: string | null, expectedRevision?: number | null) =>
      send(p(id) + 'intake/' + seg(name) + '/page' + uploadQuery(author, expectedRevision), { method: 'PUT', raw: file, contentType: 'text/html' }).then(r => checked(r, G.writeReply, 'the upload')),
    // ---------- static routes: no key, the browser can load them as links and pictures ----------
    thumbUrl: (id: string, state: string, w = 384) => base + '/live/' + seg(id) + '/thumb/' + seg(state) + '.png' + (w ? '?w=' + w : ''),
    reportUrl: (id: string, name: string) => base + '/live/' + seg(id) + '/report/' + seg(name) + '.html',
    shareUrl: (id: string, file: string) => base + '/live/' + seg(id) + '/share/' + String(file).split(/[\\/]/).map(seg).join('/'),
    staticUrl: (id: string, kind: 'concept' | 'intake' | 'kit' | 'page' | 'template', ...parts: string[]) => base + '/live/' + seg(id) + '/' + kind + '/' + parts.map(seg).join('/') + (kind === 'intake' ? '/' : ''),
    playUrl: (id: string, state?: string | null) => base + '/live/' + seg(id) + '/play/?tux-embed=1' + (state ? '&tux-state=' + seg(state) : ''),
    /** The template of a component as text: shown escaped, never as markup. */
    templateText: (id: string, componentId: string, signal?: AbortSignal) => staticGet(base + '/live/' + seg(id) + '/template/' + seg(componentId + '.html'), true, signal).then(r => checked(r, v => (typeof v === 'string' ? v : null), 'the template')),
    /** A JSON file that a job result names (for example the diff of a concept). */
    staticJson: (url: string, signal?: AbortSignal) => staticGet(url, false, signal),
    async exists(url: string): Promise<boolean> { try { return (await doFetch(url, { method: 'HEAD' })).ok; } catch { return false; } },
  };
}
export type LintRead = { lint: V.LintView | null };
