// One store per live project: the server views by kind, the jobs, the pulse and the presence, and a
// small memory of the panel state. No DOM and no React: the React hooks of hooks.ts read it through
// subscribe() and version(), the contract of useSyncExternalStore.
// Data flow: the host gives the pulse (or the store asks the pulse route itself when the host is
// silent and selfPulse is on); a pulse names the kinds that changed; the store reloads the kinds
// that a mounted view uses, once each. A write of a panel calls changed(kinds) after it.
import type * as V from './views.ts';
import type { C } from './views.ts';
import { isAbsent, type ApiFailure, type ApiResult, type LiveClient } from './api.ts';
import * as G from './guards.ts';
import * as M from './model.ts';

export type BaseKind = 'summary' | 'flow' | 'tracker' | 'lint' | 'provenance' | 'feedback' | 'overrides' | 'ids' | 'contracts' | 'measure' | 'tokens' | 'components' | 'bindings' | 'decisions' | 'concepts' | 'intake' | 'presence';
export type Kind = BaseKind | `spec:${string}`;
export interface KindValues {
  summary: V.SummaryView; flow: V.FlowView; tracker: V.TrackerView; lint: V.LintView | null; provenance: V.ProvenanceView; feedback: V.FeedbackView;
  overrides: V.OverridesView; ids: V.IdMapView[]; contracts: V.ContractListView; measure: C.ReviewRow[] | null; tokens: V.TokensView;
  components: V.ComponentsView; bindings: V.BindingsView; decisions: V.DecisionsView; concepts: V.ConceptsView; intake: V.IntakeView; presence: C.Presence[];
}
const BASE_KINDS: readonly BaseKind[] = ['summary', 'flow', 'tracker', 'lint', 'provenance', 'feedback', 'overrides', 'ids', 'contracts', 'measure', 'tokens', 'components', 'bindings', 'decisions', 'concepts', 'intake', 'presence'];
const isBaseKind = (k: string): k is BaseKind => (BASE_KINDS as readonly string[]).includes(k);
export const isKind = (k: string): k is Kind => isBaseKind(k) || k.startsWith('spec:');

/** Host callbacks. Every one is optional; a failing callback never breaks a panel. */
export interface LiveHooks {
  openScreen?: (screen: string, state: string | null) => void;
  selectElement?: (id: string, index?: number | null) => void;
  toast?: (text: string) => void;
  /** A write changed a file that the live page reads: the host reloads the page and its badges. */
  changed?: (kind: string) => void;
  user?: () => string;
  insertComponent?: (componentId: string) => void;
  showConcept?: (concept: { url: string; opacity: number; blend: 'normal' | 'difference' } | null) => void;
  openIntake?: (name: string) => void;
}

// Files each job can change: the views that show them reload when the job ends.
const JOB_KINDS: Readonly<Record<C.JobType, readonly Kind[]>> = {
  lint: ['lint', 'summary'], freeze: ['contracts', 'summary'], golden: ['summary'], tracker: ['summary', 'measure'], flow: ['summary'], export: [],
  tokens: ['tokens', 'lint'], components: ['components'], 'unreal-index': ['bindings'], sync: ['summary', 'flow', 'lint', 'tokens', 'components', 'contracts'], 'publish-page': [],
  kit: ['intake'], 'intake-check': ['intake'], 'concept-diff': ['concepts', 'overrides'], 'overrides-verify': ['overrides'], 'provenance-fill': ['provenance', 'lint'],
};
// Kinds that the live page reads: the host posts { tux: "reload", what } for them.
const PAGE_KINDS: readonly string[] = ['feedback', 'overrides', 'provenance', 'tracker', 'tokens', 'components'];
const AUTHOR_KEY = 'turboux.author';

interface Entry { value?: unknown; error?: ApiFailure; loading: boolean; stale: boolean }
export type JobPhase = 'starting' | 'running' | 'done' | 'failed' | 'blocked';
export interface JobEntry { jobId: string | null; status: JobPhase; log: string[]; result: V.JobResultView | null; error: string | null; key: string; started: number; finished: string | null; pollErrors: number }

/** The data of one view: each kind it asked for, null while missing or failed, and the derived indexes. */
export interface LiveData {
  summary: V.SummaryView | null; flow: V.FlowView | null; tracker: V.TrackerView | null; lint: V.LintView | null; provenance: V.ProvenanceView | null; feedback: V.FeedbackView | null;
  overrides: V.OverridesView | null; ids: V.IdMapView[] | null; contracts: V.ContractListView | null; measure: C.ReviewRow[] | null; tokens: V.TokensView | null;
  components: V.ComponentsView | null; bindings: V.BindingsView | null; decisions: V.DecisionsView | null; concepts: V.ConceptsView | null; intake: V.IntakeView | null; presence: C.Presence[];
  specs: Map<string, V.SpecView>;
  /** Kinds that the view asked for. */
  has: ReadonlySet<Kind>;
  errors: Partial<Record<Kind, ApiFailure>>;
  /** True until every asked kind has a value or an error. */
  loading: boolean;
  /** The failure of the summary: the view cannot draw without it. */
  fatal: ApiFailure | null;
  index: M.LiveIndex; maps: V.IdMapView[]; idScreens: Map<string, string>; provRows: M.ProvRow[];
}

export type Topic = 'data' | 'jobs' | 'clock' | 'author' | 'concept' | 'layers';
export interface LiveProjectOptions { client: LiveClient; projectId: string; hooks?: LiveHooks; selfPulse?: boolean; storage?: Pick<Storage, 'getItem' | 'setItem'> | null }
export type LiveProject = ReturnType<typeof createLiveProject>;

export function createLiveProject({ client, projectId, hooks = {}, selfPulse = true, storage = defaultStorage() }: LiveProjectOptions) {
  const ctrl = new AbortController();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let disposed = false;
  const later = (ms: number, fn: () => void) => { if (disposed) return; const t = setTimeout(() => { timers.delete(t); if (!disposed) fn(); }, ms); timers.add(t); };

  // ---------- topics ----------
  const versions: Record<Topic, number> = { data: 0, jobs: 0, clock: 0, author: 0, concept: 0, layers: 0 };
  const listeners: Record<Topic, Set<() => void>> = { data: new Set(), jobs: new Set(), clock: new Set(), author: new Set(), concept: new Set(), layers: new Set() };
  function emit(topic: Topic) { versions[topic]++; for (const f of [...listeners[topic]]) f(); }
  function subscribe(topic: Topic, fn: () => void): () => void { listeners[topic].add(fn); return () => { listeners[topic].delete(fn); }; }
  const call = <A extends unknown[]>(f: ((...a: A) => void) | undefined, ...a: A) => { if (!f) return; try { f(...a); } catch { /* the host hook must not break the panel */ } };
  const toast = (text: string) => call(hooks.toast, text);

  // ---------- data ----------
  const entries = new Map<Kind, Entry>();
  const users = new Map<Kind, number>();
  let lastPulse: G.PulseView | null = null;
  const measureOf = (): C.ReviewRow[] | null => {
    const r = jobs.get('tracker')?.result;
    return r && Array.isArray(r['review']) ? G.mapList(r['review'], x => G.isObj(x) && typeof x['match'] === 'string' ? { key: G.str(x['key']) || (x['kind'] === 'element' ? 'element:' : 'asset:') + x['match'], kind: G.str(x['kind'], 'asset'), match: x['match'], provenance: G.provenanceValue(x['provenance']), screens: G.strings(x['screens']) } : null) : null;
  };
  function loader(kind: Kind): Promise<ApiResult<unknown>> {
    const s = ctrl.signal;
    if (kind.startsWith('spec:')) {
      const screen = kind.slice(5);
      // A screen with no spec file: the service answers 404 or exists: false. Both read as the empty spec.
      return client.spec(projectId, screen, s).then(r => (!r.ok && r.status === 404 && !/route/i.test(r.message) ? { ok: true as const, value: G.emptySpec() } : r));
    }
    if (!isBaseKind(kind)) return Promise.resolve({ ok: false, kind: 'invalid', status: 0, message: 'Unknown kind ' + kind, body: null });
    switch (kind) {
      case 'summary': return client.summary(projectId, s);
      case 'flow': return client.flow(projectId, s);
      case 'tracker': return client.tracker(projectId, s);
      case 'lint': return client.lint(projectId, s).then(r => (r.ok ? { ok: true as const, value: r.value.lint } : r));
      case 'provenance': return client.provenance(projectId, s);
      case 'feedback': return client.feedback(projectId, s);
      case 'overrides': return client.overrides(projectId, s);
      case 'ids': return client.ids(projectId, s);
      case 'contracts': return client.contracts(projectId, s);
      case 'tokens': return client.tokens(projectId, s);
      case 'components': return client.components(projectId, s);
      case 'bindings': return client.bindings(projectId, s);
      case 'decisions': return client.decisions(projectId, s);
      case 'concepts': return client.concepts(projectId, undefined, s);
      case 'intake': return client.intake(projectId, s);
      // Screen use of each provenance record: the last tracker job result, when it has one.
      case 'measure': return Promise.resolve({ ok: true as const, value: measureOf() });
      // Who is on which screen: the last pulse (9.10).
      case 'presence': return Promise.resolve({ ok: true as const, value: lastPulse?.presence ?? [] });
      default: return M.unreachable(kind);
    }
  }
  function fetchKind(kind: Kind) {
    const old = entries.get(kind);
    const e: Entry = { ...old, loading: true, stale: false };
    entries.set(kind, e);
    loader(kind).then(r => {
      if (disposed || entries.get(kind) !== e) return;
      const next: Entry = r.ok ? { value: r.value, loading: false, stale: false } : { error: r, loading: false, stale: false };
      // A failed reload keeps nothing old: the view shows the error and its retry.
      entries.set(kind, next);
      if (kind === 'summary' && r.ok) adoptJobs((r.value as V.SummaryView).jobs);
      emit('data');
    }, () => { /* loaders return values; a throw here is a bug of a guard */ });
  }
  /** Mark kinds old. A kind that a mounted view uses loads again now; another one loads at its next use. */
  function invalidate(kinds: readonly Kind[] | 'all') {
    const all = kinds === 'all';
    const list2 = all ? [...entries.keys()] : kinds.flatMap(k => (k === 'spec:*' as Kind ? [...entries.keys()].filter(x => x.startsWith('spec:')) : [k]));
    let any = false;
    for (const k of new Set(list2)) {
      if (!entries.has(k)) continue;
      if ((users.get(k) ?? 0) > 0) { fetchKind(k); any = true; } else entries.delete(k);
    }
    if (any) emit('data');
  }
  /** A view uses these kinds while mounted. Returns the release function. */
  function use(kinds: readonly Kind[]): () => void {
    let started = false;
    for (const k of kinds) { users.set(k, (users.get(k) ?? 0) + 1); if (!entries.has(k) || entries.get(k)?.stale) { fetchKind(k); started = true; } }
    if (started) emit('data');
    kickPulse();
    return () => { for (const k of kinds) users.set(k, Math.max(0, (users.get(k) ?? 0) - 1)); };
  }
  const bundles = new Map<string, { parts: (Entry | undefined)[]; data: LiveData }>();
  /** The data of a view. The same object comes back while none of its kinds changed. */
  function data(kinds: readonly Kind[]): LiveData {
    const key = kinds.join(',');
    const parts = kinds.map(k => entries.get(k));
    const cached = bundles.get(key);
    if (cached && cached.parts.length === parts.length && cached.parts.every((p, i) => p === parts[i])) return cached.data;
    const value = <K extends BaseKind>(k: K): KindValues[K] | null => (kinds.includes(k) ? ((entries.get(k)?.value as KindValues[K] | undefined) ?? null) : null);
    const errors: LiveData['errors'] = {};
    const specs = new Map<string, V.SpecView>();
    let loading = false;
    for (const k of kinds) {
      const e = entries.get(k);
      if (e?.error) errors[k] = e.error;
      if (!e || (e.value === undefined && !e.error)) loading = true;
      if (k.startsWith('spec:') && e?.value) specs.set(k.slice(5), e.value as V.SpecView);
    }
    const summary = value('summary'), flow = value('flow'), ids = value('ids'), provenance = value('provenance');
    const maps = ids ?? [];
    const d: LiveData = {
      summary, flow, tracker: value('tracker'), lint: value('lint'), provenance, feedback: value('feedback'), overrides: value('overrides'), ids, contracts: value('contracts'),
      measure: value('measure'), tokens: value('tokens'), components: value('components'), bindings: value('bindings'), decisions: value('decisions'), concepts: value('concepts'),
      intake: value('intake'), presence: value('presence') ?? [], specs, has: new Set(kinds), errors, loading, fatal: errors.summary ?? null,
      index: M.liveIndex(summary, flow), maps, idScreens: M.liveIdScreens(maps), provRows: M.liveProvenanceRows(provenance, M.liveUsage(summary?.review, value('measure'))),
    };
    bundles.set(key, { parts, data: d });
    return d;
  }
  /** After a write of a panel: reload the views, then tell the host which file changed. */
  function changed(kinds: readonly Kind[]) {
    invalidate([...kinds, 'summary']);
    if (kinds.includes('bindings')) lookups.clear();
    for (const k of kinds) if (PAGE_KINDS.includes(k)) call(hooks.changed, k);
  }
  /** The host says a kind changed: "all", "comments", or a kind of the pulse. */
  function refresh(kind?: string | null) {
    if (!kind || kind === 'all') { invalidate('all'); return; }
    const k = kind === 'comments' ? 'feedback' : kind === 'status' ? 'tracker' : kind === 'spec' ? 'spec:*' : kind;
    if (isKind(k) || k === 'spec:*') invalidate([k as Kind, 'summary']);
  }

  // ---------- jobs ----------
  const jobs = new Map<C.JobType, JobEntry>();
  let clock: ReturnType<typeof setInterval> | null = null;
  const jobKey = (type: string, args: Record<string, C.JsonValue> | undefined) => (type === 'freeze' && typeof args?.['screen'] === 'string' ? 'freeze:' + args['screen'] : type);
  function setJob(type: C.JobType, patch: Partial<JobEntry>) {
    const old: JobEntry = jobs.get(type) ?? { jobId: null, status: 'starting', log: [], result: null, error: null, key: type, started: Date.now(), finished: null, pollErrors: 0 };
    jobs.set(type, { ...old, ...patch });
    emit('jobs');
    tickClock();
  }
  // The elapsed time of a running job moves without a server answer: one clock for every job control.
  function tickClock() {
    const busy = runningJob() !== null;
    if (busy && !clock && !disposed) clock = setInterval(() => emit('clock'), 1000);
    else if (!busy && clock) { clearInterval(clock); clock = null; }
  }
  function runningJob(): (JobEntry & { type: C.JobType }) | null {
    for (const [type, j] of jobs) if (j.status === 'running' || j.status === 'starting') return { type, ...j };
    return null;
  }
  /** The summary names the running job and the last job of each type: show them after a reload. */
  function adoptJobs(v: V.JobsView) {
    const r = v.running;
    if (r && ![...jobs.values()].some(j => j.jobId === r.jobId)) {
      setJob(r.type, { jobId: r.jobId, status: 'running', log: r.log, result: null, error: null, key: jobKey(r.type, r.args), started: Date.parse(r.started) || Date.now(), finished: null, pollErrors: 0 });
      void poll(r.type);
    }
    for (const [t, l] of Object.entries(v.last)) {
      const type = G.jobType(t);
      if (!type || !l || jobs.has(type) || l.status === 'running') continue;
      setJob(type, { jobId: l.jobId, status: l.status, log: [], result: l.result, key: type, started: Date.parse(l.started) || 0, finished: l.finished, error: l.status === 'failed' ? 'The last ' + type + ' job failed.' : null, pollErrors: 0 });
    }
  }
  async function startJob(type: C.JobType, args: Record<string, C.JsonValue>, key: string = type) {
    const busy = runningJob();
    if (busy) { setJob(type, { status: 'blocked', error: 'A ' + busy.type + ' job is already running. Wait for its end.', key }); return; }
    setJob(type, { jobId: null, status: 'starting', log: [], result: null, error: null, args, key, started: Date.now(), finished: null, pollErrors: 0 } as Partial<JobEntry>);
    const r = await client.startJob(projectId, type, args, author() || null);
    if (disposed) return;
    if (r.ok) { setJob(type, { jobId: r.value.jobId, status: 'running' }); void poll(type); return; }
    if (r.kind === 'conflict') {
      // Another client started a job: follow it, so the user sees when the project is free.
      let other: string | null = null, otherType: C.JobType | null = null;
      if (G.isObj(r.body)) { other = G.strOrNull(r.body['jobId']); otherType = G.jobType(r.body['type']); }
      if (!other) { const l = await client.jobs(projectId, ctrl.signal); if (l.ok && l.value.running) { other = l.value.running.jobId; otherType = l.value.running.type; } }
      const m = !other ? /Job (\S+) \(([\w-]+)\)/.exec(r.message) : null;
      if (m?.[1]) { other = m[1]; otherType = G.jobType(m[2]); }
      if (other) {
        if (otherType === type || !otherType) { setJob(type, { jobId: other, status: 'running', log: [], result: null, error: null, key, started: Date.now() }); void poll(type); return; }
        setJob(type, { status: 'blocked', error: 'A ' + otherType + ' job is already running. Start again when it ends.', key });
        if (jobs.get(otherType)?.jobId !== other) { setJob(otherType, { jobId: other, status: 'running', log: [], result: null, error: null, key: 'external:' + otherType, started: Date.now(), pollErrors: 0 }); void poll(otherType); }
        return;
      }
      setJob(type, { status: 'failed', error: 'A job is already running on this project. Try again when it ends.' });
      return;
    }
    setJob(type, { status: 'failed', error: r.message });
  }
  async function poll(type: C.JobType) {
    for (;;) {
      const j = jobs.get(type);
      if (!j || j.status !== 'running' || !j.jobId || disposed) return;
      await new Promise<void>(res => later(1000, res));
      if (disposed) return;
      const now = jobs.get(type);
      if (!now || now.jobId !== j.jobId || now.status !== 'running') return;
      const s = await client.job(projectId, j.jobId, ctrl.signal);
      if (disposed) return;
      if (!s.ok) {
        const n = now.pollErrors + 1;
        if (n > 5) { setJob(type, { status: 'failed', error: 'Lost the job status: ' + s.message, pollErrors: n }); return; }
        jobs.set(type, { ...now, pollErrors: n });
        continue;
      }
      const st = s.value.status;
      setJob(type, { status: st, log: s.value.log, result: s.value.result, finished: null, error: st === 'failed' ? s.value.error ?? 'The job failed. See the log.' : null });
      if (st !== 'running') {
        if (st === 'done') { toast(M.liveLabel(type) + ' job done'); changed(JOB_KINDS[type]); }
        return;
      }
    }
  }

  // ---------- pulse (9.10) ----------
  let fedAt = 0, pulseOff = false, pulseBusy = false, pulseTimer: ReturnType<typeof setInterval> | null = null;
  function takePulse(raw: unknown) {
    const msg = G.pulse(raw);
    if (!msg || disposed) return;
    const kinds = M.livePulseChanges(lastPulse, msg).map(k => (k === 'comments' ? 'feedback' : k === 'status' ? 'tracker' : k === 'spec' ? 'spec:*' : k));
    const before = JSON.stringify(lastPulse?.presence ?? []);
    lastPulse = msg;
    if (msg.job && msg.job.status === 'running') adoptJobs({ running: { jobId: msg.job.jobId, type: msg.job.type, started: msg.job.started, log: [], args: {} }, last: {} });
    if (kinds.includes('all')) invalidate('all');
    else if (kinds.length) invalidate([...new Set([...kinds.filter((k): k is Kind => isKind(k) || k === 'spec:*'), 'summary' as const])]);
    if (JSON.stringify(msg.presence) !== before) invalidate(['presence']);
  }
  /** The host feeds the pulse: the store then never polls by itself. */
  function pulse(msg: unknown) { fedAt = Date.now(); takePulse(msg); }
  async function pulseTick() {
    if (!selfPulse || pulseOff || pulseBusy || disposed || Date.now() - fedAt < 10000 || (typeof document !== 'undefined' && document.hidden)) return;
    if (![...users.values()].some(n => n > 0)) return;
    pulseBusy = true;
    const r = await client.pulse(projectId, ctrl.signal);
    pulseBusy = false;
    if (r.ok) takePulse(r.value); else if (isAbsent(r)) pulseOff = true;
  }
  // The first view asks at once, so the presence initials do not wait for the first tick.
  function kickPulse() {
    if (!selfPulse || disposed) return;
    pulseTimer ??= setInterval(() => void pulseTick(), 3000);
    if (!lastPulse && !pulseOff) later(50, () => void pulseTick());
  }

  // ---------- author, panel memory, concept and layers ----------
  const hostUser = (): string => { try { const n = hooks.user?.(); return typeof n === 'string' ? n.trim() : ''; } catch { return ''; } };
  function author(): string { return hostUser() || (storage?.getItem(AUTHOR_KEY) ?? '').slice(0, 80); }
  function setAuthor(name: string) { try { storage?.setItem(AUTHOR_KEY, name.slice(0, 80)); } catch { /* storage can be blocked */ } emit('author'); }
  const memo = new Map<string, unknown>();
  const trackerConflicts = new Map<string, M.TrackerDraft>();
  const concept = { id: null as string | null, opacity: 0.5, blend: 'normal' as 'normal' | 'difference' };
  function showConcept(c: { id: string; url: string } | null, patch?: Partial<Pick<typeof concept, 'opacity' | 'blend'>>) {
    Object.assign(concept, patch ?? {});
    concept.id = c ? c.id : null;
    call(hooks.showConcept, c ? { url: c.url, opacity: concept.opacity, blend: concept.blend } : null);
    emit('concept');
  }
  const layers = { selected: null as string | null };
  function selectLayer(id: string | null, index: number | null = null) {
    layers.selected = id ? (index !== null && !/#\d+$/.test(id) ? id + '#' + index : id) : null;
    emit('layers');
  }
  // Name searches of the game index: one request per text, so a redraw does not search again.
  const lookups = new Map<string, Promise<ApiResult<V.IndexSearchView>>>();
  function searchIndex(q: string): Promise<ApiResult<V.IndexSearchView>> {
    const k = q.trim().toLowerCase();
    let p = lookups.get(k);
    if (!p) { p = client.unrealIndex(projectId, q.trim(), ctrl.signal); lookups.set(k, p); void p.then(r => { if (!r.ok) lookups.delete(k); }); }
    return p;
  }

  function dispose() {
    disposed = true;
    ctrl.abort();
    for (const t of timers) clearTimeout(t);
    timers.clear();
    if (clock) clearInterval(clock);
    if (pulseTimer) clearInterval(pulseTimer);
    clock = null; pulseTimer = null;
    for (const t of Object.values(listeners)) t.clear();
    entries.clear(); bundles.clear(); users.clear(); jobs.clear(); lookups.clear();
  }

  return {
    client, projectId, hooks,
    subscribe, version: (topic: Topic) => versions[topic],
    use, data, invalidate, changed, refresh, pulse,
    jobs: () => jobs, runningJob, startJob,
    author, hostUser, setAuthor, memo, trackerConflicts,
    concept: () => concept, showConcept, layers: () => layers, selectLayer, searchIndex,
    toast, open: (screen: string | null, state?: string | null) => { if (screen) call(hooks.openScreen, screen, state ?? null); },
    selectElement: (id: string, index: number | null = null) => call(hooks.selectElement, id, index),
    isDisposed: () => disposed, dispose,
  };
}
function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}
