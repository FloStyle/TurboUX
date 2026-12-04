// Runtime checks at the boundary: every answer of the server goes through one guard before a panel
// reads it. A guard checks the fields that the panels read, gives a default for a missing optional
// field, and drops an entry that has no usable ID. It returns null when the answer cannot be the view
// at all (for example a list where an object must be): the client then reports a server failure.
// The guards also accept the older shapes of the reference server, so the panels see one shape.
import type * as V from './views.ts';
import type { C } from './views.ts';

export type Obj = { readonly [key: string]: unknown };
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
export const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
export const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
export const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
export const int = (v: unknown, fallback = 0): number => (Number.isInteger(v) ? (v as number) : fallback);
export const intOrNull = (v: unknown): number | null => (Number.isInteger(v) ? (v as number) : null);
export const bool = (v: unknown): boolean => v === true;
export function list(v: unknown, ...keys: string[]): unknown[] {
  if (Array.isArray(v)) return v;
  if (!isObj(v)) return [];
  for (const k of keys) { const x = v[k]; if (Array.isArray(x)) return x; }
  return [];
}
export function mapList<T>(v: unknown, item: (x: unknown) => T | null, ...keys: string[]): T[] {
  const out: T[] = [];
  for (const x of list(v, ...keys)) { const y = item(x); if (y !== null) out.push(y); }
  return out;
}
export const strings = (v: unknown): string[] => mapList(v, x => (typeof x === 'string' ? x : null));
const objOf = (v: unknown): Obj => (isObj(v) ? v : {});
function record<T>(v: unknown, item: (x: unknown) => T | null): Record<string, T> {
  const out: Record<string, T> = {};
  if (isObj(v)) for (const [k, x] of Object.entries(v)) { const y = item(x); if (y !== null) out[k] = y; }
  return out;
}
const stringRecord = (v: unknown): Record<string, string> => record(v, x => (typeof x === 'string' ? x : typeof x === 'number' ? String(x) : null));
// A branded ID of the contract. The service checks the ID rules; the panels use the ID as an opaque
// key, so a string is enough here.
function id<T extends string>(v: string): T { return v as T; }
const idOrNull = <T extends string>(v: unknown): T | null => (typeof v === 'string' && v !== '' ? id<T>(v) : null);

const EVIDENCE: readonly C.Evidence[] = ['E0', 'E1', 'E2', 'E3', 'E4', 'E5'];
const evidence = (v: unknown): C.Evidence | null => (EVIDENCE.find(e => e === v) ?? null);
const PROVENANCE: readonly C.ProvenanceValue[] = ['game', 'authored', 'ai-placeholder', 'ai-accepted', 'unknown'];
export const provenanceValue = (v: unknown): C.ProvenanceValue | null => (PROVENANCE.find(e => e === v) ?? null);
const SEVERITY: readonly C.Severity[] = ['error', 'warning', 'info'];
const DECISION: readonly C.DecisionKind[] = ['exception', 'fix', 'wontfix'];
export const decisionKind = (v: unknown): C.DecisionKind | null => (DECISION.find(e => e === v) ?? null);
const RECORD_STATUS: readonly C.RecordStatus[] = ['pending', 'requested', 'rejected', 'proposed', 'applied'];
const ISSUE_STATE: readonly C.IssueState[] = ['reported', 'open', 'fixed', 'closed'];
const JOB_TYPES: readonly C.JobType[] = ['lint', 'golden', 'freeze', 'export', 'flow', 'tracker', 'tokens', 'components', 'unreal-index', 'sync', 'publish-page', 'kit', 'intake-check', 'concept-diff', 'overrides-verify', 'provenance-fill'];
export const jobType = (v: unknown): C.JobType | null => (JOB_TYPES.find(e => e === v) ?? null);
const CAPABILITIES: readonly V.LiveCapability[] = ['pulse', 'presence', 'spec', 'components', 'concepts', 'scene', 'bindings', 'tokens', 'decisions', 'intake', 'unreal-index', 'sync-conflicts', 'source', 'events', 'exports'];
const VERDICT: readonly C.Verdict[] = ['REUSE', 'EXTEND', 'NEW'];
export const verdict = (v: unknown): C.Verdict | null => (VERDICT.find(e => e === v) ?? null);

const idTitle = (x: unknown): C.IdTitle | null => {
  if (typeof x === 'string' && x) return { id: x, title: x };
  if (!isObj(x) || typeof x['id'] !== 'string' || !x['id']) return null;
  return { id: x['id'], title: str(x['title']) || x['id'] };
};
function jsonValue(v: unknown, depth = 0): C.JsonValue {
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (depth > 32) return null;
  if (Array.isArray(v)) return v.map(x => jsonValue(x, depth + 1));
  if (isObj(v)) { const out: { [k: string]: C.JsonValue } = {}; for (const [k, x] of Object.entries(v)) out[k] = jsonValue(x, depth + 1); return out; }
  return null;
}

// ---------- jobs ----------
export function jobResult(v: unknown): V.JobResultView | null {
  if (!isObj(v)) return null;
  const out: { [k: string]: unknown } = { ...v };
  for (const k of ['report', 'share', 'screen', 'api', 'kit', 'page', 'sha256', 'concept', 'diff']) if (k in out && typeof out[k] !== 'string') delete out[k];
  for (const k of ['bytes', 'affected']) if (k in out && typeof out[k] !== 'number') delete out[k];
  if ('ok' in out && typeof out['ok'] !== 'boolean') delete out['ok'];
  out['exitCode'] = Number.isInteger(out['exitCode']) ? out['exitCode'] : null;
  return out;
}
function runningJob(v: unknown): V.RunningJob | null {
  if (!isObj(v)) return null;
  const type = jobType(v['type']), jobId = str(v['jobId']);
  if (!type || !jobId) return null;
  const args = isObj(v['args']) ? record(v['args'], x => jsonValue(x)) : {};
  return { jobId: id<C.JobId>(jobId), type, started: str(v['started']), log: logLines(v['log']), args };
}
export function logLines(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string') return v.split(/\r?\n/);
  return [];
}
const jobStatus = (v: unknown): C.JobStatus | null => (v === 'running' || v === 'done' || v === 'failed' ? v : null);
function lastJob(v: unknown): V.LastJobView | null {
  if (!isObj(v)) return null;
  const status = jobStatus(v['status']);
  if (!status) return null;
  return { jobId: id<C.JobId>(str(v['jobId'])), status, started: str(v['started']), finished: strOrNull(v['finished']), result: jobResult(v['result']) };
}
export function jobs(v: unknown): V.JobsView {
  const o = objOf(v), last: V.JobsView['last'] = {};
  for (const [k, x] of Object.entries(objOf(o['last']))) { const t = jobType(k), j = lastJob(x); if (t && j) last[t] = j; }
  return { running: runningJob(o['running']), last };
}
export function jobStatusView(v: unknown): V.JobStatusView | null {
  if (!isObj(v)) return null;
  const status = jobStatus(v['status']) ?? (v['status'] === 'starting' ? 'running' : null);
  if (!status) return null;
  const result = jobResult(v['result']);
  const err = typeof v['error'] === 'string' ? v['error'] : result && typeof result['error'] === 'string' ? result['error'] : null;
  return { status, log: logLines(v['log']), result, error: err };
}
export function jobStart(v: unknown): Pick<C.JobStartReply, 'jobId'> | null {
  return isObj(v) && typeof v['jobId'] === 'string' && v['jobId'] ? { jobId: id<C.JobId>(v['jobId']) } : null;
}

// ---------- project list, summary, pulse ----------
export function projects(v: unknown): V.ProjectEntryView[] | null {
  if (!Array.isArray(v)) return null;
  return mapList(v, x => (isObj(x) && typeof x['id'] === 'string' && x['id'] ? { id: id<C.ProjectId>(x['id']), title: str(x['title']) || x['id'], revision: num(x['revision']), screens: int(x['screens']), capabilities: capabilities(x['capabilities']) } : null));
}
const capabilities = (v: unknown): V.LiveCapability[] => mapList(v, x => CAPABILITIES.find(c => c === x) ?? null);
/** The canvas document: null unless `working` is an object with a screen list. */
export function canvasDocument(v: unknown): V.CanvasDocumentView | null {
  if (!isObj(v) || !isObj(v['working']) || !Array.isArray(v['working']['screens'])) return null;
  const editor = objOf(v['editor']);
  const positions: Record<string, C.Point> = {};
  for (const [k, p] of Object.entries(objOf(editor['positions']))) if (isObj(p) && typeof p['x'] === 'number' && typeof p['y'] === 'number' && Number.isFinite(p['x']) && Number.isFinite(p['y'])) positions[k] = { x: p['x'], y: p['y'] };
  return { working: v['working'], baseline: isObj(v['baseline']) ? v['baseline'] : null, editor: { ...editor, positions }, revision: int(v['revision']), saved: v['saved'] !== false };
}
/** A ticket of the events stream: printable, at most 200 characters. */
export function eventsTicket(v: unknown): V.EventsTicketView | null {
  return isObj(v) && typeof v['ticket'] === 'string' && /^[A-Za-z0-9._~-]{8,200}$/.test(v['ticket']) ? { ticket: v['ticket'] } : null;
}
// ---------- events stream (typed/live/host/events.ts) ----------
// One guard per event of `GET /events`. The data of each event is one JSON object; a guard refuses
// a payload without the fields that the host reads, and the client then ignores the event.
/** `hello`: the first event of a stream, the pulse of the project when the stream opens. */
export function helloEvent(v: unknown): PulseView | null {
  return isObj(v) && isObj(v['revisions']) ? pulse(v) : null;
}
/** `revision`: a project file changed (`kind` names the file kind, `disk` for a change by another program). */
export interface RevisionEventView { kind: string; revision: number | null; revisions: Record<string, number> | null }
export function revisionEvent(v: unknown): RevisionEventView | null {
  if (!isObj(v) || typeof v['kind'] !== 'string' || !v['kind']) return null;
  return { kind: v['kind'], revision: intOrNull(v['revision']), revisions: isObj(v['revisions']) ? record(v['revisions'], x => (typeof x === 'number' ? x : null)) : null };
}
/** `presence`: the users of the project now. */
export interface PresenceEventView { presence: C.Presence[] }
export function presenceEvent(v: unknown): PresenceEventView | null {
  return isObj(v) && Array.isArray(v['presence']) ? { presence: mapList(v['presence'], presence) } : null;
}
/** `job`: a job of the project started or ended. */
export interface JobEventView { jobId: C.JobId; type: C.JobType | null; status: C.JobStatus; started: string; finished: string | null }
export function jobEvent(v: unknown): JobEventView | null {
  if (!isObj(v) || typeof v['jobId'] !== 'string' || !v['jobId']) return null;
  const status = jobStatus(v['status']);
  return status ? { jobId: id<C.JobId>(v['jobId']), type: jobType(v['type']), status, started: str(v['started']), finished: strOrNull(v['finished']) } : null;
}
/** `drop`: the server ends the stream of a client that fell behind. */
export interface DropEventView { reason: string; missed: number }
export function dropEvent(v: unknown): DropEventView | null {
  return isObj(v) && typeof v['reason'] === 'string' ? { reason: v['reason'], missed: int(v['missed']) } : null;
}
/** A scene document: kept as JSON for the download. */
export function sceneDocument(v: unknown): Obj | null { return isObj(v) ? v : null; }
function contractRef(v: unknown): C.ContractLatestRef | null {
  if (Number.isInteger(v)) return { revision: v as number, date: null };
  return isObj(v) && Number.isInteger(v['revision']) ? { revision: v['revision'] as number, date: strOrNull(v['date']) } : null;
}
function summaryScreen(x: unknown): V.SummaryScreenView | null {
  if (!isObj(x) || typeof x['id'] !== 'string' || !x['id']) return null;
  return {
    id: id<C.ScreenId>(x['id']), title: strOrNull(x['title']), group: strOrNull(x['group']), pattern: x['pattern'] === undefined ? null : jsonValue(x['pattern']),
    states: mapList(x['states'], idTitle), defaultState: idOrNull<C.StateId>(x['defaultState'] ?? x['default']),
    evidence: evidence(x['evidence']), game: strOrNull(x['game']), contract: contractRef(x['contract']),
  };
}
function reviewRow(x: unknown): C.ReviewRow | null {
  if (!isObj(x) || typeof x['match'] !== 'string') return null;
  const kind = str(x['kind'], 'asset');
  return { key: str(x['key']) || (kind === 'element' ? 'element:' : 'asset:') + x['match'], kind, match: x['match'], provenance: provenanceValue(x['provenance']), screens: strings(x['screens']) };
}
function sourceView(v: unknown): C.SourceView | null {
  if (!isObj(v)) return null;
  const path = strOrNull(v['path']), file = strOrNull(v['file']);
  if (!path && !file) return null;
  return { path, file, sha256: strOrNull(v['sha256']), splitAt: strOrNull(v['splitAt'] ?? v['date']) };
}
export function summary(v: unknown): V.SummaryView | null {
  if (!isObj(v)) return null;
  const screens = Array.isArray(v['screens']) ? mapList(v['screens'], summaryScreen) : isObj(v['screens']) ? mapList(Object.values(v['screens']), summaryScreen) : null;
  if (!screens) return null;
  const project = objOf(v['project']);
  return {
    screens, groups: mapList(v['groups'], idTitle), jobs: jobs(v['jobs']), review: Array.isArray(v['review']) ? mapList(v['review'], reviewRow) : null,
    source: sourceView(v['source'] ?? project['source']), capabilities: capabilities(v['capabilities']), revision: num(v['revision']),
  };
}
function presence(x: unknown): C.Presence | null {
  if (!isObj(x) || typeof x['name'] !== 'string' || !x['name']) return null;
  return { name: x['name'], screen: idOrNull<C.ScreenId>(x['screen']), state: idOrNull<C.StateId>(x['state']), seen: str(x['seen']) };
}
/** The pulse: the revisions per kind are kept as numbers by name, so a new kind of the server is seen too. */
export interface PulseView { revision: number | null; revisions: Record<string, number>; presence: C.Presence[]; job: RunningJobLite | null }
export interface RunningJobLite { jobId: C.JobId; type: C.JobType; status: C.JobStatus; started: string }
export function pulse(v: unknown): PulseView | null {
  if (!isObj(v)) return null;
  const j = objOf(v['job']), type = jobType(j['type']), status = jobStatus(j['status']) ?? 'running';
  const job = type && typeof j['jobId'] === 'string' && j['jobId'] ? { jobId: id<C.JobId>(j['jobId']), type, status, started: str(j['started']) } : null;
  return { revision: Number.isFinite(v['revision']) ? num(v['revision']) : null, revisions: record(v['revisions'], x => (typeof x === 'number' ? x : null)), presence: mapList(v['presence'], presence), job };
}

// ---------- project files ----------
export function flow(v: unknown): V.FlowView | null {
  if (!isObj(v) || !Array.isArray(v['screens'])) return null;
  const screens = mapList(v['screens'], (x): C.FlowScreen | null => {
    if (!isObj(x) || typeof x['id'] !== 'string' || !x['id']) return null;
    const s: C.FlowScreen = { id: id<C.ScreenId>(x['id']), states: strings(x['states']).map(s2 => id<C.StateId>(s2)) };
    if (typeof x['title'] === 'string') s.title = x['title'];
    if (typeof x['group'] === 'string') s.group = x['group'];
    if (typeof x['note'] === 'string') s.note = x['note'];
    if (typeof x['default'] === 'string') s.default = id<C.StateId>(x['default']);
    const p = x['pattern'];
    if (typeof p === 'string') s.pattern = p; else if (Array.isArray(p)) s.pattern = strings(p);
    return s;
  });
  return { screens, groups: mapList(v['groups'], x => { const t = idTitle(x); return t ? { id: t.id, title: t.title } : null; }) };
}
// An older tracker file gives an issue as a plain text: it reads as an open issue with a numbered ID.
function issue(x: unknown, n: number): C.TrackerIssue | null {
  if (typeof x === 'string' && x.trim()) return { id: 'issue-' + String(n + 1).padStart(2, '0'), text: x, class: null, source: null, state: 'open' };
  if (!isObj(x) || typeof x['id'] !== 'string') return null;
  const i: C.TrackerIssue = { id: x['id'], text: str(x['text']), class: strOrNull(x['class']), source: strOrNull(x['source']) };
  const st = ISSUE_STATE.find(s => s === x['state']);
  if (st) i.state = st;
  return i;
}
function screenStatus(x: unknown): C.ScreenStatus | null {
  if (!isObj(x)) return null;
  return { evidence: evidence(x['evidence']), game: strOrNull(x['game']), owner: strOrNull(x['owner']), native: strings(x['native']), notes: str(x['notes']), issues: list(x['issues']).map(issue).filter((y): y is C.TrackerIssue => y !== null) };
}
export function tracker(v: unknown): V.TrackerView | null {
  if (!isObj(v)) return null;
  return { revision: int(v['revision']), screens: record(v['screens'], screenStatus) };
}
function findingDecision(v: unknown, key: string): C.FindingDecision | null {
  const d = decisionKind(typeof v === 'string' ? v : isObj(v) ? v['decision'] : null);
  if (!d) return null;
  const o = objOf(v);
  return { key: str(o['key'], key), decision: d, owner: strOrNull(o['owner']), reason: str(o['reason']), date: strOrNull(o['date']) };
}
export function finding(x: unknown): V.FindingView | null {
  if (!isObj(x) || typeof x['rule'] !== 'string') return null;
  const f: V.FindingView = { rule: x['rule'], severity: SEVERITY.find(s => s === x['severity']) ?? 'info', key: str(x['key']), message: str(x['message']) };
  for (const k of ['state', 'screen', 'element', 'file'] as const) { const s = x[k]; if (typeof s === 'string' && s) f[k] = s; }
  if (Number.isInteger(x['line'])) f.line = x['line'] as number;
  const st = x['status'];
  if (st === 'new' || st === 'accepted' || st === 'exception') f.status = st;
  const d = findingDecision(x['decision'], f.key);
  if (d) f.decision = d;
  if (x['mustDecide'] === true) f.mustDecide = true;
  return f;
}
/** Lint: null when no lint run exists yet (the server answers null). */
export function lint(v: unknown): V.LintView | null | undefined {
  if (v === null) return null;
  if (!isObj(v) || !Array.isArray(v['findings'])) return undefined;
  return {
    date: str(v['date']), findings: mapList(v['findings'], finding),
    summary: mapList(v['summary'], x => (isObj(x) && typeof x['id'] === 'string' ? { id: x['id'], describe: str(x['describe']) } : null)),
  };
}
function provRecord(x: unknown): C.ProvenanceRecord | null {
  if (!isObj(x)) return null;
  const r: C.ProvenanceRecord = {};
  if (typeof x['match'] === 'string') r.match = x['match'];
  if (typeof x['selector'] === 'string') r.selector = x['selector'];
  if (r.match === undefined && r.selector === undefined) return null;
  const p = provenanceValue(x['provenance']);
  if (p) r.provenance = p;
  for (const k of ['hint', 'note', 'reviewer'] as const) { const s = x[k]; if (typeof s === 'string') r[k] = s; }
  if (typeof x['standsFor'] === 'string') r.standsFor = x['standsFor'];
  const at = x['reviewedAt'] ?? x['date'];
  if (typeof at === 'string') r.reviewedAt = at;
  return r;
}
export function provenance(v: unknown): V.ProvenanceView | null {
  if (!isObj(v)) return null;
  const c = isObj(v['coverage']) ? v['coverage'] : isObj(v['stats']) ? v['stats'] : null;
  const coverage = c && Number.isInteger(c['noRule']) ? { noRule: c['noRule'] as number, files: strings(c['files'] ?? c['noRuleFiles']) } : null;
  return { revision: int(v['revision']), assets: mapList(v['assets'], provRecord).filter(r => r.match !== undefined), elements: mapList(v['elements'], provRecord).filter(r => r.selector !== undefined), coverage };
}
function rect(v: unknown): [number, number, number, number] | null {
  if (Array.isArray(v) && v.length === 4 && v.every(n => typeof n === 'number' && Number.isFinite(n))) return [v[0], v[1], v[2], v[3]];
  if (isObj(v)) { const r = [v['x'], v['y'], v['width'] ?? v['w'], v['height'] ?? v['h']]; if (r.every(n => typeof n === 'number' && Number.isFinite(n))) return r as [number, number, number, number]; }
  return null;
}
function comment(x: unknown): C.CommentView | null {
  if (!isObj(x)) return null;
  const cid = typeof x['id'] === 'string' && x['id'] ? x['id'] : typeof x['id'] === 'number' ? String(x['id']) : typeof x['uid'] === 'string' && x['uid'] ? x['uid'] : Number.isInteger(x['n']) ? String(x['n']) : null;
  if (cid === null) return null;
  const c: C.CommentView = { id: cid, editable: x['editable'] !== false, elementId: str(x['elementId']), idSource: x['idSource'] === 'map' ? 'map' : 'auto', stateKey: str(x['stateKey']), text: str(x['text']), n: int(x['n']), status: x['status'] === 'done' || x['status'] === 'resolved' ? 'done' : 'open' };
  const r = rect(x['rect']);
  if (r) c.rect = r;
  if (typeof x['selector'] === 'string') c.selector = x['selector'];
  if (typeof x['screen'] === 'string' && x['screen']) c.screen = id<C.ScreenId>(x['screen']);
  if (typeof x['state'] === 'string' && x['state']) c.state = id<C.StateId>(x['state']);
  for (const k of ['createdAt', 'author', 'uid', 'updatedAt', 'updatedBy'] as const) { const s = x[k]; if (typeof s === 'string') c[k] = s; }
  return c;
}
export function feedback(v: unknown): V.FeedbackView | null {
  if (!isObj(v) && !Array.isArray(v)) return null;
  return { revision: int(objOf(v)['revision']), comments: mapList(v, comment, 'comments') };
}
// A record with no status is pending (the reference default). A status that this client does not
// know is never shown as actionable: it reads as applied, which the panels list under "Other".
function overrideRecord(x: unknown): C.OverrideRecord | null {
  if (!isObj(x) || typeof x['id'] !== 'string' || !x['id']) return null;
  const t = objOf(x['target']), target: C.OverrideTarget = {};
  if (typeof t['id'] === 'string' && t['id']) target.id = id<C.ElementId>(t['id']);
  if (typeof t['path'] === 'string' && t['path']) target.path = t['path'];
  if (Number.isInteger(t['index'])) target.index = t['index'] as number;
  const r: C.OverrideRecord = {
    id: id<C.RecordId>(x['id']), target, screen: idOrNull<C.ScreenId>(x['screen']), state: idOrNull<C.StateId>(x['state']), stateKey: strOrNull(x['stateKey']),
    css: stringRecord(x['css']), note: str(x['note']), author: str(x['author']), date: str(x['date']), status: x['status'] === undefined ? 'pending' : RECORD_STATUS.find(s => s === x['status']) ?? 'applied',
  };
  if (x['op'] === 'set' || x['op'] === 'insert') r.op = x['op'];
  if (typeof x['component'] === 'string') r.component = id<C.ComponentId>(x['component']);
  if (Number.isInteger(x['index'])) r.index = x['index'] as number;
  if (typeof x['text'] === 'string') r.text = x['text']; else if (isObj(x['text'])) r.text = stringRecord(x['text']);
  if (x['offToken'] === true) r.offToken = true;
  const reason = x['reason'] ?? x['statusNote'];
  if (typeof reason === 'string' && reason) r.reason = reason;
  if (isObj(x['source'])) r.source = record(x['source'], y => jsonValue(y));
  return r;
}
export function overrides(v: unknown): V.OverridesView | null {
  if (!isObj(v) && !Array.isArray(v)) return null;
  return { version: int(objOf(v)['version'], 1), revision: int(objOf(v)['revision']), records: mapList(v, overrideRecord, 'records', 'overrides') };
}
function idMap(x: unknown, name = ''): V.IdMapView | null {
  if (!isObj(x) || !Array.isArray(x['elements'])) return null;
  const elements = mapList(x['elements'], (e): C.IdElement | null => {
    if (!isObj(e) || typeof e['id'] !== 'string' || !e['id']) return null;
    const out: C.IdElement = { id: id<C.ElementId>(e['id']), selector: str(e['selector']) };
    if (typeof e['component'] === 'string' && e['component']) out.component = id<C.ComponentId>(e['component']);
    return out;
  });
  return { screen: str(x['screen']) || name.replace(/\.json$/, ''), elements };
}
/** ID maps: an array, `{ maps }`, `{ ids }`, or `{ files: { name: map } }`. */
export function ids(v: unknown): V.IdMapView[] | null {
  if (!isObj(v) && !Array.isArray(v)) return null;
  const direct = mapList(v, x => idMap(x), 'maps', 'ids');
  if (direct.length) return direct;
  const bag = isObj(v) && isObj(v['files']) ? v['files'] : objOf(v);
  const out: V.IdMapView[] = [];
  for (const [name, x] of Object.entries(bag)) { const m = idMap(x, name); if (m) out.push(m); }
  return out;
}
export function decisions(v: unknown): V.DecisionsView | null {
  if (!isObj(v)) return null;
  return {
    revision: int(v['revision']),
    decisions: record(v['decisions'], (x): C.Decision | null => {
      const d = decisionKind(isObj(x) ? x['decision'] : null);
      if (!d || !isObj(x)) return null;
      return { decision: d, owner: strOrNull(x['owner']), reason: str(x['reason']), date: strOrNull(x['date']) };
    }),
  };
}
export function tokens(v: unknown): V.TokensView | null {
  if (!isObj(v)) return null;
  const groups = record(v['groups'], (g): C.Token[] | null => (Array.isArray(g) ? mapList(g, (t): C.Token | null => (isObj(t) && typeof t['name'] === 'string' ? { name: t['name'], value: str(t['value']), uses: num(t['uses']), files: strings(t['files']), states: num(t['states']) } : null)) : null));
  const near = mapList(v['near'], (p): C.NearPair | null => (isObj(p) && typeof p['a'] === 'string' && typeof p['b'] === 'string' ? { group: str(p['group']), a: p['a'], b: p['b'], distance: num(p['distance']) } : null));
  return { revision: int(v['revision']), exists: v['exists'] !== false, groups, near };
}
export function components(v: unknown): V.ComponentsView | null {
  if (!isObj(v) && !Array.isArray(v)) return null;
  const list2 = mapList(v, (c): C.ComponentView | null => {
    if (!isObj(c) || typeof c['id'] !== 'string' || !c['id']) return null;
    const out: C.ComponentView = {
      id: id<C.ComponentId>(c['id']), templateUrl: strOrNull(c['templateUrl']), selectors: strings(c['selectors']), instances: record(c['instances'], n => (typeof n === 'number' && n > 0 ? n : null)),
      props: mapList(c['props'], (p): C.ComponentProp | null => (typeof p === 'string' ? { name: p, kind: 'text' } : isObj(p) && typeof p['name'] === 'string' ? { name: p['name'], kind: p['kind'] === 'image' ? 'image' : 'text' } : null)),
      status: c['status'] === 'mapped' ? 'mapped' : 'candidate', template: strOrNull(c['template']), pattern: strOrNull(c['pattern']),
    };
    if (typeof c['title'] === 'string' && c['title']) out.title = c['title'];
    const rc = c['recipe'];
    if (typeof rc === 'string' && rc) out.recipe = rc;
    else if (isObj(rc)) out.recipe = { root: strOrNull(rc['root']), css: strings(rc['css']), ids: strings(rc['ids']), state: strOrNull(rc['state']) };
    return out;
  }, 'components');
  return { revision: int(objOf(v)['revision']), exists: objOf(v)['exists'] !== false, components: list2 };
}
function indexHit(r: unknown, kind: string): V.IndexHit | null {
  if (!isObj(r) || typeof r['name'] !== 'string' || !r['name']) return null;
  return { kind: str(r['kind'], kind), name: r['name'], path: str(r['path']) || str(r['file']), line: intOrNull(r['line']), modified: strOrNull(r['modified'] ?? r['mtime']), size: typeof r['size'] === 'number' ? r['size'] : null };
}
/** Search results: `{ results }`, `{ assets, classes }`, or an array. 50 at most. */
export function indexHits(v: unknown): V.IndexHit[] {
  const out: V.IndexHit[] = [];
  const add = (l: unknown, kind: string) => { for (const r of list(l)) { const h = indexHit(r, kind); if (h) out.push(h); } };
  if (Array.isArray(v)) add(v, 'asset');
  else if (isObj(v)) { add(v['results'] ?? v['items'], 'asset'); add(v['assets'], 'asset'); add(v['classes'], 'class'); }
  return out.slice(0, 50);
}
export function indexSearch(v: unknown): V.IndexSearchView | null {
  if (!isObj(v) && !Array.isArray(v)) return null;
  return { hits: indexHits(v), noIndex: isObj(v) && v['index'] === false };
}
const RESOLUTION_STATUS = ['found', 'missing', 'ambiguous', 'inner', 'no-index'];
export function nameResolution(r: unknown): V.NameResolution | null {
  if (!isObj(r) || typeof r['status'] !== 'string') return null;
  return { status: RESOLUTION_STATUS.includes(r['status']) ? r['status'] : 'missing', path: str(r['path']) || str(r['file']), modified: strOrNull(r['modified'] ?? r['mtime']), candidates: indexHits(r['candidates']) };
}
function screenBinding(x: unknown): C.ScreenBinding | null {
  if (typeof x === 'string') return x;
  if (!isObj(x)) return null;
  return { widget: strOrNull(x['widget']), class: strOrNull(x['class']), definition: strOrNull(x['definition']), note: strOrNull(x['note']) };
}
function elementBinding(x: unknown): C.ElementBinding | null {
  if (!isObj(x)) return null;
  return { widget: strOrNull(x['widget']), class: strOrNull(x['class']), asset: strOrNull(x['asset']), verdict: verdict(x['verdict']), note: strOrNull(x['note']) };
}
/**
 * The resolution of the bindings. The service gives `resolved.<scope>.<key>.<field>`; an older shape
 * gives `resolution`, or the result on the entry itself (`entry.resolved` or `entry.resolution`).
 */
function resolutionOf(v: Obj): V.BindingsView['resolved'] {
  const top = isObj(v['resolved']) ? v['resolved'] : isObj(v['resolution']) ? v['resolution'] : null;
  const out: NonNullable<V.BindingsView['resolved']> = {};
  let any = top !== null;
  const put = (scope: string, key: string, field: string, r: unknown) => { const n = nameResolution(r); if (!n) return; ((out[scope] ??= {})[key] ??= {})[field] = n; };
  for (const scope of ['screens', 'elements', 'assets']) {
    for (const [key, entry] of Object.entries(objOf(top ? top[scope] : null))) {
      if (!isObj(entry)) continue;
      if (typeof entry['status'] === 'string') put(scope, key, 'widget', entry);
      else for (const [field, r] of Object.entries(entry)) put(scope, key, field, r);
    }
    for (const [key, entry] of Object.entries(objOf(v[scope]))) {
      if (!isObj(entry)) continue;
      const own = isObj(entry['resolved']) ? entry['resolved'] : isObj(entry['resolution']) ? entry['resolution'] : null;
      if (!own) continue;
      any = true;
      if (typeof own['status'] === 'string') put(scope, key, 'widget', own);
      else for (const [field, r] of Object.entries(own)) put(scope, key, field, r);
    }
  }
  return any ? out : null;
}
function missingNames(v: Obj): V.MissingName[] {
  const top = isObj(v['resolved']) ? v['resolved'] : isObj(v['resolution']) ? v['resolution'] : null;
  if (!top) return [];
  const out: V.MissingName[] = [];
  for (const m of list(top['missing'])) {
    if (typeof m === 'string') out.push({ scope: 'native', key: '', field: 'native', name: m, status: 'missing' });
    else if (isObj(m) && typeof m['name'] === 'string') out.push({ scope: str(m['scope'], 'native'), key: str(m['key']) || str(m['screen']), field: str(m['field'], 'native'), name: m['name'], status: m['status'] === 'ambiguous' ? 'ambiguous' : 'missing' });
  }
  const native = top['native'];
  if (isObj(native)) for (const [name, r] of Object.entries(native)) if (isObj(r) && typeof r['status'] === 'string' && r['status'] !== 'found') out.push({ scope: 'native', key: str(r['screen']), field: 'native', name, status: r['status'] === 'ambiguous' ? 'ambiguous' : 'missing' });
  return out;
}
export function bindings(v: unknown): V.BindingsView | null {
  if (!isObj(v)) return null;
  const cov = isObj(v['coverage']) ? record(v['coverage'], (c): C.BindingCoverage | null => (isObj(c) && (num(c['ids']) || num(c['total'])) ? { ids: num(c['ids']) || num(c['total']), bound: num(c['bound']) } : null)) : null;
  const ix = objOf(v['index']);
  return {
    revision: int(v['revision']), screens: record(v['screens'], screenBinding), elements: record(v['elements'], elementBinding),
    assets: record(v['assets'], (x): C.AssetBinding | null => (isObj(x) ? { asset: strOrNull(x['asset']), note: strOrNull(x['note']) } : null)),
    resolved: resolutionOf(v), missing: missingNames(v), coverage: cov, indexPresent: typeof ix['present'] === 'boolean' ? ix['present'] : null,
  };
}
export function spec(v: unknown): V.SpecView | null {
  if (!isObj(v)) return null;
  const d = isObj(v['spec']) ? v['spec'] : v;
  const f = objOf(d['focus']);
  return {
    revision: int(v['revision']), exists: v['exists'] !== false, reviewer: str(d['reviewer']), dependencies: strings(d['dependencies']),
    data: mapList(d['data'], (x): C.SpecDataField | null => (isObj(x) ? { field: str(x['field']), type: str(x['type']), owner: str(x['owner']), read: str(x['read']), event: str(x['event']), note: str(x['note']) } : null)),
    intents: mapList(d['intents'], (x): C.Intent | null => (isObj(x) ? { id: str(x['id']), label: str(x['label']), pad: str(x['pad']), key: str(x['key']), states: strings(x['states']).map(s => id<C.StateId>(s)), source: x['source'] === 'measured' ? 'measured' : 'authored' } : null)),
    focus: { onOpen: str(f['onOpen']), afterBack: str(f['afterBack']), note: str(f['note']) },
  };
}
/** The missing spec file of a screen: the service answers 404 or `exists: false`. */
export const emptySpec = (): V.SpecView => ({ revision: 0, exists: false, reviewer: '', dependencies: [], data: [], intents: [], focus: { onOpen: '', afterBack: '', note: '' } });
function concept(x: unknown): C.ConceptView | null {
  if (!isObj(x) || typeof x['id'] !== 'string' || !x['id'] || typeof x['screen'] !== 'string') return null;
  const status: C.ConceptStatus = x['status'] === 'applied' || x['status'] === 'dropped' ? x['status'] : 'open';
  return {
    id: id<C.ItemName>(x['id']), screen: id<C.ScreenId>(x['screen']), state: idOrNull<C.StateId>(x['state']), title: str(x['title']) || x['id'], author: str(x['author']), date: str(x['date']),
    image: strOrNull(x['image']), imageUrl: strOrNull(x['imageUrl']), layers: strOrNull(x['layers']), layersUrl: strOrNull(x['layersUrl']), status, revision: int(x['revision']), version: int(x['version'], 1), provenance: 'authored',
  };
}
/** Concepts: `{ concepts }`, or the older `{ screens: { id: { concepts } } }`. */
export function concepts(v: unknown): V.ConceptsView | null {
  if (!isObj(v) && !Array.isArray(v)) return null;
  let l = list(v, 'concepts');
  if (!l.length && isObj(v) && isObj(v['screens'])) l = Object.values(v['screens']).flatMap(x => list(x, 'concepts'));
  return { revision: int(objOf(v)['revision']), concepts: mapList(l, concept) };
}
export function intake(v: unknown): V.IntakeView | null {
  if (!isObj(v) && !Array.isArray(v)) return null;
  return {
    revision: int(objOf(v)['revision']),
    intake: mapList(v, (x): C.IntakeEntry | null => (isObj(x) && typeof x['name'] === 'string' && x['name'] ? {
      name: id<C.ItemName>(x['name']), revision: int(x['revision']), author: strOrNull(x['author']), date: strOrNull(x['date'] ?? x['uploaded']), bytes: num(x['bytes'] ?? x['size']),
      sha256: strOrNull(x['sha256']), url: str(x['url']), reports: strings(x['reports']), checked: bool(x['checked']) || (isObj(x['report']) && typeof x['report']['date'] === 'string'),
    } : null), 'intake', 'items', 'pages'),
  };
}
export function intakeItem(v: unknown): V.IntakeItemView | null {
  if (!isObj(v)) return null;
  if ('report' in v) return { report: isObj(v['report']) ? v['report'] : null };
  return { report: v };
}
/** Contracts: `{ contracts }`, `{ screens }`, or an array; an entry is keyed by `screen` or `id`. */
export function contractList(v: unknown): V.ContractListView | null {
  if (!isObj(v) && !Array.isArray(v)) return null;
  return {
    contracts: mapList(v, (c): C.ContractListEntry | null => {
      if (!isObj(c)) return null;
      const sid = str(c['screen']) || str(c['id']);
      if (!sid) return null;
      const revisions = mapList(c['revisions'], r => (Number.isInteger(r) ? (r as number) : null));
      const latest = contractRef(c['latest']) ?? (Number.isInteger(c['revision']) ? { revision: c['revision'] as number, date: strOrNull(c['date']) } : revisions.length ? { revision: revisions[revisions.length - 1] ?? 0, date: strOrNull(c['date']) } : null);
      return { screen: id<C.ScreenId>(sid), revisions, latest: latest && !latest.date && typeof c['date'] === 'string' ? { ...latest, date: c['date'] } : latest };
    }, 'contracts', 'screens'),
  };
}
/** A contract revision, the parts that the diff reads. */
export type ContractView = Pick<C.Contract, 'states' | 'elements'>;
export function contract(v: unknown): ContractView | null {
  if (!isObj(v)) return null;
  const inst = (i: unknown): C.ContractInstance | null => (isObj(i) ? { rect: rect(i['rect']), text: str(i['text']), visible: i['visible'] === true, style: stringRecord(i['style']) } : null);
  return {
    states: mapList(v['states'], (s): C.ContractState | null => (isObj(s) && typeof s['id'] === 'string' ? { id: id<C.StateId>(s['id']), title: str(s['title']), stateKey: strOrNull(s['stateKey']) } : null)),
    elements: mapList(v['elements'], (e): C.ContractElement | null => (isObj(e) && typeof e['id'] === 'string' ? {
      id: id<C.ElementId>(e['id']), component: strOrNull(e['component']), selector: str(e['selector']), repeat: int(e['repeat'], 1),
      states: record(e['states'], l => (Array.isArray(l) ? mapList(l, inst) : null)),
    } : null)),
  };
}
export function writeReply(v: unknown): Partial<C.WriteReply> | null {
  if (!isObj(v)) return v === null ? {} : null;
  const out: Partial<C.WriteReply> = {};
  if (Number.isInteger(v['revision'])) out.revision = v['revision'] as number;
  if (typeof v['id'] === 'string' && v['id']) out.id = id<C.ItemName>(v['id']);
  if (typeof v['commentId'] === 'string') out.commentId = v['commentId'];
  return out;
}

// ---------- messages of the page ----------
/** `{ tux: "selected", screen, state, key, element }`, or the element alone. */
export function selected(v: unknown): V.SelectedMessage {
  const m = objOf(v), e = isObj(m['element']) ? m['element'] : m;
  const p = e['provenance'];
  let prov: V.ElementInfo['provenance'] = null;
  if (typeof p === 'string') prov = { value: p, match: null, key: null, note: '' };
  else if (isObj(p)) {
    const rule = objOf(p['rule']);
    prov = { value: strOrNull(p['provenance'] ?? p['value']), match: strOrNull(p['match'] ?? rule['match'] ?? rule['selector'] ?? p['selector']), key: strOrNull(p['key']), note: str(p['note']) || str(p['hint']) };
  }
  const style: Record<string, string> = {}, tokensOut: Record<string, string> = {};
  for (const [k, x] of Object.entries(objOf(e['style']))) {
    const val = isObj(x) ? x['value'] : x;
    if (typeof val === 'string' && val !== '' || typeof val === 'number') style[k] = String(val);
    if (isObj(x) && typeof x['token'] === 'string') tokensOut[k] = x['token'];
  }
  for (const [k, x] of Object.entries(objOf(e['tokens']))) if (typeof x === 'string') tokensOut[k] = x;
  return {
    screen: strOrNull(m['screen'] ?? e['screen']), state: strOrNull(m['state']), key: str(m['key']) || str(m['stateKey']),
    element: {
      id: str(e['id']), index: intOrNull(e['index']), path: str(e['path']), selector: str(e['selector']), component: str(e['component']), rect: rect(e['rect']),
      text: typeof e['text'] === 'string' ? e['text'].slice(0, 200) : '', style, tokens: tokensOut, provenance: prov, inserted: strOrNull(e['inserted']), stateKey: str(e['stateKey']),
    },
  };
}
/** `{ tux: "tree", nodes }` or `{ tree: { nodes } }`; null when the message has no node list. */
export function treeNodes(v: unknown): V.TreeNode[] | null {
  const m = objOf(v), l = Array.isArray(v) ? v : Array.isArray(m['nodes']) ? m['nodes'] : isObj(m['tree']) && Array.isArray(m['tree']['nodes']) ? m['tree']['nodes'] : null;
  if (!l) return null;
  return mapList(l, (n): V.TreeNode | null => (isObj(n) && (str(n['id']) || str(n['path'])) ? { id: str(n['id']), path: str(n['path']), component: str(n['component']), index: intOrNull(n['index']), depth: Math.max(0, Math.min(64, int(n['depth']))), inserted: strOrNull(n['inserted']) } : null));
}
