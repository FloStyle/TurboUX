// Pure data logic of the live panels: no DOM, no fetch, so node:test checks it. Every input is a view
// of views.ts, which the guards of guards.ts made from the server answer.
import type * as V from './views.ts';
import type { C } from './views.ts';
import { isObj, list, str } from './guards.ts';

export const LIVE_EVIDENCE: readonly C.Evidence[] = ['E0', 'E1', 'E2', 'E3', 'E4', 'E5'];
export const LIVE_PROVENANCE: readonly C.ProvenanceValue[] = ['game', 'authored', 'ai-placeholder', 'ai-accepted', 'unknown'];
export const LIVE_REVIEW: readonly C.ProvenanceValue[] = ['ai-placeholder', 'unknown'];
// Game values that mean "no game screen exists". Every other non-empty value is some game state.
export const LIVE_NOT_IN_GAME: readonly string[] = ['none-known', 'none', 'missing', 'unknown', ''];
export const LIVE_ISSUE_STATES: readonly C.IssueState[] = ['reported', 'open', 'fixed', 'closed'];
export const LIVE_GAME_VALUES: readonly string[] = ['in-progress', 'older-version', 'none-known', 'done'];
type Sev = C.Severity;
const SEV_RANK: Record<Sev, number> = { error: 0, warning: 1, info: 2 };

/** A value that the switch of a union cannot reach: the compiler proves that every case is handled. */
export function unreachable(value: never): never { throw new Error('Unexpected value ' + String(value)); }

export const liveNormId = (value: string | null | undefined): string => String(value ?? '').replace(/\[\d+\]/g, '[*]');
export function liveLabel(value: string | null | undefined): string {
  if (value == null || value === '') return 'Not set';
  const s = String(value).replace(/[-_.]+/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}
export function liveShortDate(value: string | null | undefined): string {
  const t = Date.parse(value ?? '');
  if (!t) return '';
  const d = new Date(t), pad = (n: number) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
export const liveIssueOpen = (issue: Pick<C.TrackerIssue, 'state'>): boolean => issue.state !== 'fixed' && issue.state !== 'closed';
export const liveInGame = (game: string | null | undefined): boolean => !LIVE_NOT_IN_GAME.includes(game ?? '');

// ---------- index ----------
export interface ScreenInfo { id: string; order: number; title: string; group: string; note: string; pattern: string[]; states: C.IdTitle[]; defaultState: string | null; evidence: C.Evidence | null; game: string | null; contract: C.ContractLatestRef | null }
export interface LiveIndex { screens: ScreenInfo[]; byId: Map<string, ScreenInfo>; stateScreen: Map<string, string>; groups: C.IdTitle[]; groupTitle: (id: string) => string }
const patternList = (p: C.JsonValue | C.PatternField | null | undefined): string[] => (Array.isArray(p) ? p.map(x => String(x)) : typeof p === 'string' ? [p] : ['unknown']);

/** One index per project: screens in flow order, state to screen, groups with titles. */
export function liveIndex(summary: V.SummaryView | null, flow: V.FlowView | null): LiveIndex {
  const flowScreens = flow?.screens ?? [];
  const flowById = new Map(flowScreens.map(s => [String(s.id), s]));
  const rows: { id: string; title: string | null; group: string | null; pattern: C.JsonValue | C.PatternField | null; states: C.IdTitle[] | null; defaultState: string | null; evidence: C.Evidence | null; game: string | null; contract: C.ContractLatestRef | null }[] =
    summary?.screens.length ? summary.screens.map(s => ({ ...s, id: String(s.id), states: s.states.length ? s.states : null }))
      : flowScreens.map(s => ({ id: String(s.id), title: s.title ?? null, group: s.group ?? null, pattern: s.pattern ?? null, states: null, defaultState: null, evidence: null, game: null, contract: null }));
  const screens = rows.map((s, order): ScreenInfo => {
    const f = flowById.get(s.id);
    const states = s.states ?? (f?.states ?? []).map(id => ({ id: String(id), title: String(id) }));
    return {
      id: s.id, order, title: s.title || f?.title || s.id, group: s.group || f?.group || '', note: f?.note ?? '',
      pattern: patternList(s.pattern ?? f?.pattern ?? null), states, defaultState: s.defaultState || (f?.default ? String(f.default) : null) || states[0]?.id || null,
      evidence: s.evidence, game: s.game, contract: s.contract,
    };
  });
  const byId = new Map(screens.map(s => [s.id, s]));
  const stateScreen = new Map<string, string>();
  for (const s of screens) for (const st of s.states) if (!stateScreen.has(st.id)) stateScreen.set(st.id, s.id);
  const groups: C.IdTitle[] = (flow?.groups.length ? flow.groups.map(g => ({ id: g.id, title: g.title || g.id })) : summary?.groups ?? []).slice();
  for (const s of screens) if (s.group && !groups.some(g => g.id === s.group)) groups.push({ id: s.group, title: liveLabel(s.group) });
  return { screens, byId, stateScreen, groups, groupTitle: id => groups.find(g => g.id === id)?.title ?? liveLabel(id) };
}
const orderOf = (index: LiveIndex | null, screen: string | null | undefined): number => (screen ? index?.byId.get(screen)?.order ?? 1e6 : 1e6);

// ---------- tracker ----------
export interface TrackerRow { id: string; title: string; group: string; screen: ScreenInfo; evidence: C.Evidence | null; game: string | null; native: string[]; notes: string; owner: string | null; issues: C.TrackerIssue[]; openIssues: number }
/** Screen row: the summary facts with the tracker file on top (after a save, the file is newer). */
export function liveTrackerRows(index: LiveIndex, tracker: V.TrackerView | null): TrackerRow[] {
  return index.screens.map(s => {
    const st = tracker?.screens[s.id] ?? {};
    const issues = st.issues ?? [];
    return {
      id: s.id, title: s.title, group: s.group, screen: s, evidence: st.evidence ?? s.evidence ?? null, game: st.game ?? s.game ?? null,
      native: st.native ?? [], notes: st.notes ?? '', owner: st.owner ?? null, issues, openIssues: issues.filter(liveIssueOpen).length,
    };
  });
}
/** Review usage: rule key to screens, from the summary review or the last tracker job result. */
export function liveUsage(...sources: (readonly C.ReviewRow[] | null | undefined)[]): Map<string, string[]> {
  const usage = new Map<string, string[]>();
  for (const src of sources) for (const r of src ?? []) usage.set(r.key, r.screens.slice());
  return usage;
}
export interface ProvRow { kind: 'asset' | 'element'; key: string; match: string; target: C.ProvenanceTarget; provenance: C.ProvenanceValue; hint: string; standsFor: string; note: string; reviewer: string; date: string; screens: string[] | null }
export function liveProvenanceRows(prov: V.ProvenanceView | null, usage: Map<string, string[]> = new Map()): ProvRow[] {
  const pick = (x: C.ProvenanceRecord) => ({ provenance: x.provenance ?? 'unknown', hint: x.hint ?? '', standsFor: x.standsFor ?? '', note: x.note ?? '', reviewer: x.reviewer ?? '', date: x.reviewedAt ?? '' });
  const rows: ProvRow[] = [];
  for (const a of prov?.assets ?? []) { const m = a.match ?? ''; rows.push({ kind: 'asset', key: 'asset:' + m, match: m, target: { match: m }, ...pick(a), screens: usage.get('asset:' + m) ?? null }); }
  for (const e of prov?.elements ?? []) { const m = e.selector ?? ''; rows.push({ kind: 'element', key: 'element:' + m, match: m, target: { selector: m }, ...pick(e), screens: usage.get('element:' + m) ?? null }); }
  return rows;
}
export interface TrackerAnswers {
  inGame: { count: number; byGame: Record<string, number> }; missing: { count: number };
  review: { count: number; ai: number; unknown: number; screens: Set<string> | null };
  issues: { open: number; screens: number }; evidence: Record<C.Evidence | 'none', number>; total: number;
}
/** The three answers of the tracker: in the game, missing, content to review. */
export function liveTrackerAnswers(rows: readonly TrackerRow[], provRows: readonly ProvRow[]): TrackerAnswers {
  const inGame = rows.filter(r => liveInGame(r.game));
  const byGame: Record<string, number> = {};
  for (const r of inGame) if (r.game) byGame[r.game] = (byGame[r.game] ?? 0) + 1;
  const review = provRows.filter(r => LIVE_REVIEW.includes(r.provenance));
  const reviewScreens = new Set<string>();
  let measured = false;
  for (const r of review) if (r.screens) { measured = true; for (const s of r.screens) reviewScreens.add(s); }
  const ev = (e: C.Evidence) => rows.filter(r => r.evidence === e).length;
  return {
    inGame: { count: inGame.length, byGame }, missing: { count: rows.length - inGame.length },
    review: { count: review.length, ai: review.filter(r => r.provenance === 'ai-placeholder').length, unknown: review.filter(r => r.provenance === 'unknown').length, screens: measured ? reviewScreens : null },
    issues: { open: rows.reduce((a, r) => a + r.openIssues, 0), screens: rows.filter(r => r.openIssues).length },
    evidence: { E0: ev('E0'), E1: ev('E1'), E2: ev('E2'), E3: ev('E3'), E4: ev('E4'), E5: ev('E5'), none: rows.filter(r => !r.evidence).length }, total: rows.length,
  };
}
export type TrackerFilter = 'all' | 'game' | 'missing' | 'issues' | 'review' | 'names';
export function liveFilterRows(rows: readonly TrackerRow[], { filter = 'all', query = '' }: { filter?: TrackerFilter; query?: string } = {}, reviewScreens: Set<string> | null = null): TrackerRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter(r => {
    if (filter === 'game' && !liveInGame(r.game)) return false;
    if (filter === 'missing' && liveInGame(r.game)) return false;
    if (filter === 'issues' && !r.openIssues) return false;
    if (filter === 'review' && !reviewScreens?.has(r.id)) return false;
    if (q && !(r.title + ' ' + r.id + ' ' + r.native.join(' ') + ' ' + r.notes).toLowerCase().includes(q)) return false;
    return true;
  });
}
export interface TrackerDraft { evidence: C.Evidence | null; game: string | null; native: string[]; notes: string; issues: C.TrackerIssue[] }
/** Tracker patch: only the changed fields, so two people who edit two fields do not collide twice. */
export function liveTrackerPatch(before: TrackerDraft, draft: TrackerDraft): C.TrackerPatch {
  const patch: C.TrackerPatch = {};
  if (draft.evidence !== before.evidence) patch.evidence = draft.evidence;
  if (draft.game !== before.game) patch.game = draft.game;
  if (draft.notes !== before.notes) patch.notes = draft.notes;
  if (JSON.stringify(draft.native) !== JSON.stringify(before.native)) patch.native = draft.native;
  if (JSON.stringify(draft.issues) !== JSON.stringify(before.issues)) patch.issues = draft.issues;
  return patch;
}
export const liveSplitList = (text: string): string[] => String(text || '').split(/[\n,]/).map(s => s.trim()).filter(Boolean);
export function liveNextIssueId(issues: readonly { id: string }[], screenId: string): string {
  const stem = String(screenId).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 12) || 'issue';
  let n = issues.length + 1;
  while (issues.some(i => i.id === stem + '-' + String(n).padStart(2, '0'))) n++;
  return stem + '-' + String(n).padStart(2, '0');
}

// ---------- lint ----------
export function liveFindingScreen(f: Pick<C.Finding, 'screen' | 'state'>, index: LiveIndex): string | null {
  if (f.screen && index.byId.has(f.screen)) return f.screen;
  if (f.state) return index.stateScreen.get(f.state) ?? null;
  return null;
}
export type ShownFinding = V.FindingView & { severity: Sev; fresh: boolean; screenId: string | null };
export interface LintGroup { id: string; screen: string | null; title: string; findings: ShownFinding[]; error: number; warning: number; info: number }
export interface RuleCount { rule: string; error: number; warning: number; info: number; fresh: number; describe: string }
export interface LintResult { total: { error: number; warning: number; info: number; fresh: number }; count: number; date: string | null; rules: RuleCount[]; groups: LintGroup[] }
export interface LintFilter { rule?: string | null; severity?: Sev | null; fresh?: boolean; keep?: ((f: V.FindingView, screen: string | null) => boolean) | null }
/** Lint: counts per rule, and findings grouped by screen in flow order. */
export function liveLintGroups(lint: V.LintView | null, index: LiveIndex, { rule = null, severity = null, fresh = false, keep = null }: LintFilter = {}): LintResult {
  const findings = lint?.findings ?? [];
  const total = { error: 0, warning: 0, info: 0, fresh: 0 };
  const rules = new Map<string, RuleCount>();
  const groups = new Map<string, LintGroup>();
  for (const f of findings) {
    // An owner exception (9.6) is not an error and not new work: it counts as info.
    const sev: Sev = f.status === 'exception' ? 'info' : f.severity;
    const isFresh = f.status !== 'accepted' && f.status !== 'exception';
    total[sev]++; if (isFresh) total.fresh++;
    let r = rules.get(f.rule);
    if (!r) { r = { rule: f.rule, error: 0, warning: 0, info: 0, fresh: 0, describe: '' }; rules.set(f.rule, r); }
    r[sev]++; if (isFresh) r.fresh++;
    if (rule && f.rule !== rule) continue;
    if (severity && sev !== severity) continue;
    if (fresh && !isFresh) continue;
    const screen = liveFindingScreen(f, index);
    if (keep && !keep(f, screen)) continue;
    const gid = screen ?? (f.file ? '#files' : '#other');
    let g = groups.get(gid);
    if (!g) { g = { id: gid, screen, title: screen ? index.byId.get(screen)?.title ?? screen : gid === '#files' ? 'Project files' : 'Not mapped to a screen', findings: [], error: 0, warning: 0, info: 0 }; groups.set(gid, g); }
    g.findings.push({ ...f, severity: sev, fresh: isFresh, screenId: screen }); g[sev]++;
  }
  for (const s of lint?.summary ?? []) { const r = rules.get(s.id); if (r) r.describe = s.describe ?? ''; }
  const rank = (g: LintGroup) => (g.screen ? orderOf(index, g.screen) : g.id === '#files' ? 1e6 : 1e6 + 1);
  for (const g of groups.values()) g.findings.sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || String(a.state ?? '').localeCompare(String(b.state ?? '')));
  return {
    total, count: findings.length, date: lint?.date || null,
    rules: [...rules.values()].sort((a, b) => b.error - a.error || b.warning - a.warning || b.info - a.info),
    groups: [...groups.values()].sort((a, b) => rank(a) - rank(b)),
  };
}

// ---------- ID maps ----------
export function liveIdScreens(maps: readonly V.IdMapView[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of maps) if (m.screen && m.screen !== '_shared') for (const e of m.elements) out.set(liveNormId(e.id), m.screen);
  return out;
}
export function liveFindId(maps: readonly V.IdMapView[], id: string): (C.IdElement & { screen: string }) | null {
  const n = liveNormId(id);
  for (const m of maps) for (const e of m.elements) if (e.id === id || liveNormId(e.id) === n) return { ...e, screen: m.screen };
  return null;
}
/** A state key like "a/b/c" names screens by its segments, last segment first. A guess for a comment with no screen. */
export function liveKeyScreen(key: string, index: LiveIndex): string | null {
  const parts = String(key || '').split('/').filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i] ?? '';
    if (index.byId.has(p)) return p;
    const s = index.stateScreen.get(p);
    if (s) return s;
  }
  return null;
}

// ---------- comments ----------
export type CommentRow = C.CommentView & { screenId: string | null };
export const liveCommentOpen = (c: Pick<C.CommentView, 'status'>): boolean => c.status === 'open';
export function liveCommentScreen(c: C.CommentView, index: LiveIndex, idScreens: Map<string, string>): string | null {
  if (c.screen && index.byId.has(c.screen)) return c.screen;
  if (c.state) { const s = index.stateScreen.get(c.state); if (s) return s; }
  return idScreens.get(liveNormId(c.elementId)) ?? liveKeyScreen(c.stateKey, index);
}
export interface CommentGroup { id: string; screen: string | null; title: string; comments: CommentRow[] }
export function liveCommentGroups(fb: V.FeedbackView | null, index: LiveIndex, idScreens: Map<string, string>, { open = true, screen = null, element = null }: { open?: boolean; screen?: string | null; element?: string | null } = {}): { counts: { open: number; total: number }; groups: CommentGroup[] } {
  const all: CommentRow[] = (fb?.comments ?? []).map(c => ({ ...c, screenId: liveCommentScreen(c, index, idScreens) }));
  const groups = new Map<string, CommentGroup>();
  for (const c of all) {
    if (open && !liveCommentOpen(c)) continue;
    if (screen && c.screenId !== screen) continue;
    if (element && liveNormId(c.elementId) !== liveNormId(element)) continue;
    const gid = c.screenId ?? '#none';
    let g = groups.get(gid);
    if (!g) { g = { id: gid, screen: c.screenId, title: c.screenId ? index.byId.get(c.screenId)?.title ?? c.screenId : 'No screen', comments: [] }; groups.set(gid, g); }
    g.comments.push(c);
  }
  for (const g of groups.values()) g.comments.sort((a, b) => a.elementId.localeCompare(b.elementId) || String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
  return { counts: { open: all.filter(liveCommentOpen).length, total: all.length }, groups: [...groups.values()].sort((a, b) => orderOf(index, a.screen) - orderOf(index, b.screen)) };
}

// ---------- overrides (9.3) ----------
export type OverrideRow = C.OverrideRecord & { element: string; pending: boolean };
export const liveOverrideTarget = (r: Pick<C.OverrideRecord, 'target'>): string => r.target.id ?? r.target.path ?? '';
export function liveOverrideRows(doc: V.OverridesView | null, index: LiveIndex | null): { rows: OverrideRow[]; pending: number } {
  const rows = (doc?.records ?? []).map(r => ({ ...r, element: liveOverrideTarget(r), pending: r.status === 'pending' }));
  rows.sort((a, b) => orderOf(index, a.screen) - orderOf(index, b.screen) || a.element.localeCompare(b.element));
  return { rows, pending: rows.filter(r => r.pending).length };
}
export function liveDescribeOverride(r: Pick<C.OverrideRecord, 'op' | 'component' | 'index' | 'css' | 'text' | 'offToken'>): string {
  const parts: string[] = [];
  if (r.op === 'insert') parts.push('insert ' + (r.component || 'component') + (r.index != null ? ' at ' + r.index : ''));
  for (const [k, v] of Object.entries(r.css)) parts.push(k + ' ' + v);
  const clip = (t: string) => '"' + t.slice(0, 40) + (t.length > 40 ? '...' : '') + '"';
  if (typeof r.text === 'string') parts.push('text ' + clip(r.text));
  else if (r.text) for (const [k, v] of Object.entries(r.text)) parts.push(k + ' ' + clip(v));
  if (r.offToken) parts.push('off token');
  return parts.join('; ') || 'No change';
}
/** Proposed (by a tool), pending (accepted), requested (handed to an agent), rejected with a reason. */
export const LIVE_OVERRIDE_STATUS = ['proposed', 'pending', 'requested', 'rejected'] as const;
export type OverrideGroupStatus = (typeof LIVE_OVERRIDE_STATUS)[number] | 'other';
export interface OverrideGroup { status: OverrideGroupStatus; rows: OverrideRow[] }
export function liveOverrideGroups(doc: V.OverridesView | null, index: LiveIndex | null): { groups: OverrideGroup[]; counts: Record<OverrideGroupStatus, number>; total: number } {
  const { rows } = liveOverrideRows(doc, index);
  const groups: OverrideGroup[] = LIVE_OVERRIDE_STATUS.map(status => ({ status, rows: rows.filter(r => r.status === status) }));
  const other = rows.filter(r => !(LIVE_OVERRIDE_STATUS as readonly string[]).includes(r.status));
  if (other.length) groups.push({ status: 'other', rows: other });
  const counts: Record<OverrideGroupStatus, number> = { proposed: 0, pending: 0, requested: 0, rejected: 0, other: 0 };
  for (const g of groups) counts[g.status] = g.rows.length;
  return { groups, counts, total: rows.length };
}
/** The status list of an overrides write. The service stores the note as the record field "reason". */
export function liveStatusChanges(records: readonly Pick<C.OverrideRecord, 'id'>[], status: C.RecordStatus, note = ''): C.StatusChange[] {
  return records.map(r => (note ? { id: r.id, status, note } : { id: r.id, status }));
}
export const liveOverrideReason = (r: Pick<C.OverrideRecord, 'reason'>): string => r.reason ?? '';

// ---------- contracts ----------
export interface ContractRow { id: string; title: string; group: string; contract: (C.ContractLatestRef & { revisions: number[] | null }) | null }
export function liveContractRows(index: LiveIndex, listDoc: V.ContractListView | null): ContractRow[] {
  const byScreen = new Map<string, C.ContractListEntry>();
  for (const c of listDoc?.contracts ?? []) byScreen.set(c.screen, c);
  return index.screens.map(s => {
    const c = byScreen.get(s.id);
    const latest = c?.latest ?? s.contract;
    return { id: s.id, title: s.title, group: s.group, contract: latest ? { ...latest, revisions: c?.revisions.length ? c.revisions : null } : null };
  });
}
export interface ContractDiff { added: string[]; removed: string[]; changed: { id: string; state: string; index: number; fields: { field: string; from: string; to: string }[] }[]; statesAdded: string[]; statesRemoved: string[]; same: boolean }
/** Diff of two contract revisions: element set, then per state the rectangle, text, style, visibility. */
export function liveContractDiff(older: Pick<C.Contract, 'states' | 'elements'>, newer: Pick<C.Contract, 'states' | 'elements'>): ContractDiff {
  const a = new Map(older.elements.map(e => [String(e.id), e])), b = new Map(newer.elements.map(e => [String(e.id), e]));
  const added = [...b.keys()].filter(k => !a.has(k)), removed = [...a.keys()].filter(k => !b.has(k));
  const stA = new Set(older.states.map(s => String(s.id))), stB = new Set(newer.states.map(s => String(s.id)));
  const changed: ContractDiff['changed'] = [];
  for (const [eid, eb] of b) {
    const ea = a.get(eid);
    if (!ea) continue;
    for (const [state, lb] of Object.entries(eb.states)) {
      const la = ea.states[state];
      if (!la) continue;
      const n = Math.max(la.length, lb.length);
      for (let i = 0; i < n; i++) {
        const x = la[i], y = lb[i], fields: ContractDiff['changed'][number]['fields'] = [];
        if (!x || !y) { fields.push({ field: 'count', from: String(la.length), to: String(lb.length) }); changed.push({ id: eid, state, index: i, fields }); break; }
        if (JSON.stringify(x.rect) !== JSON.stringify(y.rect)) fields.push({ field: 'rect', from: (x.rect ?? []).join(' '), to: (y.rect ?? []).join(' ') });
        if (x.text !== y.text) fields.push({ field: 'text', from: x.text, to: y.text });
        if (x.visible !== y.visible) fields.push({ field: 'visible', from: String(x.visible), to: String(y.visible) });
        const sa: Record<string, string | undefined> = { ...x.style }, sb: Record<string, string | undefined> = { ...y.style };
        for (const k of new Set([...Object.keys(sa), ...Object.keys(sb)])) if (sa[k] !== sb[k]) fields.push({ field: k, from: sa[k] ?? '', to: sb[k] ?? '' });
        if (fields.length) changed.push({ id: eid, state, index: i, fields });
      }
    }
  }
  return { added, removed, changed, statesAdded: [...stB].filter(s => !stA.has(s)), statesRemoved: [...stA].filter(s => !stB.has(s)), same: !added.length && !removed.length && !changed.length && stA.size === stB.size && [...stA].every(s => stB.has(s)) };
}

// ---------- element provenance ----------
export interface ElementProvenance { value: C.ProvenanceValue; rule: ProvRow | null; target: C.ProvenanceTarget | null; note: string }
export function liveElementProvenance(el: Pick<V.ElementInfo, 'provenance' | 'selector' | 'path'>, provRows: readonly ProvRow[]): ElementProvenance {
  const p = el.provenance;
  let rule: ProvRow | null = null;
  if (p?.match) rule = provRows.find(r => r.match === p.match) ?? null;
  if (!rule && p?.key) rule = provRows.find(r => r.key === p.key) ?? null;
  const value = (LIVE_PROVENANCE.find(x => x === p?.value) ?? rule?.provenance) || 'unknown';
  const selector = el.selector || el.path || null;
  return { value, rule, target: rule ? rule.target : selector ? { selector } : null, note: p?.note || rule?.note || rule?.hint || '' };
}

// ---------- jobs ----------
export type JobLink = { href: string | null; label: string; share?: string; kit?: string; page?: string; report?: string };
/** Result of a job: the first link-like value, as a static route of the project. */
export function liveJobLink(type: string, result: V.JobResultView | null): JobLink | null {
  if (!result) return null;
  const last = (s: string) => s.split(/[\\/]/).pop() ?? s;
  const dec = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
  const url = result['url'];
  if (typeof url === 'string') return { href: url, label: last(url) };
  if (typeof result.kit === 'string' && result.kit.startsWith('/')) { const label = dec(last(result.kit)); return { href: result.kit, kit: label, label }; }
  if (typeof result.page === 'string' && result.page.startsWith('/')) { const label = dec(last(result.page)); return { href: result.page, page: label, label }; }
  if (typeof result.share === 'string') return { href: result.share, share: result.share, label: dec(last(result.share)) };
  if (typeof result.report === 'string' && result.report.startsWith('/')) return { href: result.report, report: type, label: last(result.report) };
  const files = result['files'], f0: unknown = result['file'] ?? (Array.isArray(files) ? files[0] : null);
  const file = typeof f0 === 'string' ? f0 : isObj(f0) ? str(f0['file']) || str(f0['name']) : '';
  if ((type === 'kit' || type === 'publish-page') && file) { const name = last(file); return type === 'kit' ? { href: null, kit: name, label: name } : { href: null, page: name, label: name }; }
  if (type === 'export' && file) return { href: null, share: file, label: last(file) };
  if (result.report || ['lint', 'flow', 'tracker', 'golden'].includes(type)) return { href: null, report: type, label: type + '.html' };
  return null;
}

// ---------- lint decisions (9.6) ----------
export const LIVE_DECISIONS: readonly C.DecisionKind[] = ['exception', 'fix', 'wontfix'];
// Rules where the owner must decide each finding: the double-navigation rule first.
export const LIVE_DECIDE_FIRST: readonly string[] = ['nav.single-tabs'];
export const liveGroupKey = (rule: string, screen: string | null | undefined): string => rule + '|' + (screen ?? '');
export const liveFindingKey = (f: Pick<C.Finding, 'key' | 'rule' | 'state' | 'file' | 'element'>): string => f.key || [f.rule, f.state ?? f.file ?? '', f.element ?? ''].join('|');
export type DecisionShown = Pick<C.Decision, 'decision'> & { owner: string | null; reason: string; scope: 'finding' | 'group' | 'lint'; key: string };
export function liveDecisionOf(doc: V.DecisionsView | null, f: V.FindingView, screen?: string | null): DecisionShown | null {
  const all = doc?.decisions ?? {};
  const fk = liveFindingKey(f);
  const own = all[fk];
  if (own) return { decision: own.decision, owner: own.owner ?? null, reason: own.reason ?? '', scope: 'finding', key: fk };
  const gk = liveGroupKey(f.rule, screen ?? f.screen);
  const grp = all[gk];
  if (grp) return { decision: grp.decision, owner: grp.owner ?? null, reason: grp.reason ?? '', scope: 'group', key: gk };
  // The lint output carries the decision of each finding once the service writes it.
  if (f.decision) return { decision: f.decision.decision, owner: f.decision.owner, reason: f.decision.reason, scope: 'lint', key: f.decision.key };
  return null;
}
export interface MustGroup { id: string; screen: string | null; title: string; findings: (ShownFinding & { decided: DecisionShown | null })[]; open: number }
/** Findings the owner must decide, grouped per screen in flow order. */
export function liveMustDecide(lint: V.LintView | null, index: LiveIndex, doc: V.DecisionsView | null, rules: readonly string[] = LIVE_DECIDE_FIRST): { groups: MustGroup[]; open: number; total: number } {
  const out: MustGroup[] = [];
  for (const g of liveLintGroups(lint, index).groups) {
    const l = g.findings.filter(f => rules.includes(f.rule) || f.mustDecide).map(f => ({ ...f, decided: liveDecisionOf(doc, f, g.screen) }));
    if (l.length) out.push({ id: g.id, screen: g.screen, title: g.title, findings: l, open: l.filter(f => !f.decided).length });
  }
  return { groups: out, open: out.reduce((a, g) => a + g.open, 0), total: out.reduce((a, g) => a + g.findings.length, 0) };
}

// ---------- provenance coverage (9.7) ----------
export function liveProvFolder(match: string): string {
  const s = String(match || '').trim();
  const cut = s.search(/[*?[{]/);
  const head = cut < 0 ? s : s.slice(0, cut);
  const i = head.lastIndexOf('/');
  return i > 0 ? head.slice(0, i) : '';
}
export type ProvFilterValue = 'all' | 'review' | C.ProvenanceValue;
export function liveProvFilter(rows: readonly ProvRow[], { value = 'all', folder = '', screen = '', query = '' }: { value?: ProvFilterValue; folder?: string; screen?: string; query?: string } = {}): ProvRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter(r => {
    if (value === 'review' && !LIVE_REVIEW.includes(r.provenance)) return false;
    if (value !== 'all' && value !== 'review' && r.provenance !== value) return false;
    if (folder && !(r.kind === 'asset' && (liveProvFolder(r.match) === folder || liveProvFolder(r.match).startsWith(folder + '/')))) return false;
    if (screen && !r.screens?.includes(screen)) return false;
    if (q && !(r.match + ' ' + r.standsFor + ' ' + r.note + ' ' + r.hint).toLowerCase().includes(q)) return false;
    return true;
  });
}
export function liveProvFolders(rows: readonly ProvRow[]): { folder: string; count: number }[] {
  const n = new Map<string, number>();
  for (const r of rows) if (r.kind === 'asset') { const f = liveProvFolder(r.match); if (f) n.set(f, (n.get(f) ?? 0) + 1); }
  return [...n.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([folder, count]) => ({ folder, count }));
}
/** Asset files with no provenance rule: the server count when it gives one, else the lint findings. */
export function liveNoRuleCount(prov: V.ProvenanceView | null, lint: V.LintView | null): { count: number | null; files: string[] } {
  if (prov?.coverage) return { count: prov.coverage.noRule, files: prov.coverage.files };
  if (!lint) return { count: null, files: [] };
  const files = lint.findings.filter(f => f.rule === 'asset.provenance' && /^asset\.provenance\|none\|/.test(f.key)).map(f => f.file ?? f.key.split('|').pop() ?? '');
  return { count: files.length, files };
}

// ---------- tokens (9.1) ----------
export const LIVE_TOKEN_GROUPS: readonly string[] = ['color', 'fontSize', 'radius', 'fontFamily'];
const STYLE_GROUP: Readonly<Record<string, string>> = { color: 'color', backgroundColor: 'color', borderColor: 'color', borderTopColor: 'color', borderBottomColor: 'color', outlineColor: 'color', fill: 'color', stroke: 'color', fontSize: 'fontSize', borderRadius: 'radius', fontFamily: 'fontFamily' };
export const liveStyleGroup = (prop: string): string | null => STYLE_GROUP[String(prop).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] ?? null;
export function liveNormValue(group: string, value: string): string {
  let v = String(value ?? '').trim().toLowerCase();
  if (group === 'color') {
    const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(v);
    const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    if (m) { const al = m[4]; const a = al == null ? 1 : al.endsWith('%') ? parseFloat(al) / 100 : parseFloat(al); return '#' + hex(Number(m[1])) + hex(Number(m[2])) + hex(Number(m[3])) + (a < 1 ? hex(a * 255) : ''); }
    if (/^#[0-9a-f]{3,4}$/.test(v)) v = '#' + [...v.slice(1)].map(c => c + c).join('');
    if (/^#[0-9a-f]{8}$/.test(v) && v.endsWith('ff')) v = v.slice(0, 7);
    return v;
  }
  if (group === 'fontFamily') return (v.split(',')[0] ?? '').replace(/["']/g, '').trim();
  return v.replace(/\s+/g, '');
}
export interface TokenRow { group: string; name: string; value: string; uses: number; files: string[]; states: number }
export interface TokenGroup { group: string; tokens: TokenRow[]; uses: number }
export function liveTokenGroups(doc: V.TokensView | null): TokenGroup[] {
  const groups = doc?.groups ?? {};
  const names = [...LIVE_TOKEN_GROUPS, ...Object.keys(groups).filter(g => !LIVE_TOKEN_GROUPS.includes(g))];
  const out: TokenGroup[] = [];
  for (const g of names) {
    const l = groups[g];
    if (!l) continue;
    const tokens = l.map(t => ({ group: g, name: t.name, value: t.value, uses: t.uses ?? 0, files: t.files ?? [], states: t.states ?? 0 }));
    tokens.sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name));
    out.push({ group: g, tokens, uses: tokens.reduce((a, t) => a + t.uses, 0) });
  }
  return out;
}
export type TokenMatch = { name: string; carried: true } | { name: string; group: string; value: string; off?: false } | { name: null; group: string; off: true };
/** The token of a style value: the name the message carries, else the registry value that matches. */
export function liveTokenOf(doc: V.TokensView | null, prop: string, value: string, carried?: string | null): TokenMatch | null {
  if (carried) return { name: carried, carried: true };
  const group = liveStyleGroup(prop);
  const l = group ? doc?.groups[group] : undefined;
  if (!group || !l) return null;
  const want = liveNormValue(group, value);
  const t = l.find(x => liveNormValue(group, x.value) === want);
  return t ? { name: t.name, group, value: t.value } : { name: null, group, off: true };
}
// The name rule of the service: lowercase, digits, dot, dash, underscore.
export const LIVE_TOKEN_NAME = /^[a-z][a-z0-9._-]{0,79}$/;
export function liveTokenRenameError(doc: V.TokensView | null, from: string, to: string): string | null {
  const name = String(to || '').trim();
  if (!name) return 'Write a name.';
  if (name === from) return 'The name did not change.';
  if (!LIVE_TOKEN_NAME.test(name)) return 'Use lowercase words with dots, for example color.brand.1.';
  for (const g of Object.values(doc?.groups ?? {})) if (g.some(t => t.name === name)) return 'Another token has this name.';
  return null;
}

// ---------- components (9.2) ----------
export interface ComponentRow { id: string; title: string; pattern: string; status: C.ComponentStatus; selectors: string[]; template: string | null; props: C.ComponentProp[]; recipe: string; screens: { screen: string; n: number; title: string; order: number }[]; total: number }
export function liveComponentRows(doc: V.ComponentsView | null, index: LiveIndex | null): { rows: ComponentRow[]; mapped: number; candidate: number } {
  const rows = (doc?.components ?? []).map((c): ComponentRow => {
    const per = Object.entries(c.instances).filter(([, n]) => n > 0).map(([screen, n]) => ({ screen, n, title: index?.byId.get(screen)?.title ?? screen, order: orderOf(index, screen) })).sort((a, b) => a.order - b.order);
    const recipe = typeof c.recipe === 'string' ? c.recipe : c.recipe ? JSON.stringify(c.recipe).slice(0, 300) : '';
    return { id: c.id, title: c.title || c.id, pattern: c.pattern ?? '', status: c.status, selectors: c.selectors, template: c.template ?? null, props: c.props, recipe, screens: per, total: per.reduce((a, x) => a + x.n, 0) };
  });
  rows.sort((a, b) => (a.status === b.status ? 0 : a.status === 'mapped' ? -1 : 1) || b.total - a.total || a.title.localeCompare(b.title));
  return { rows, mapped: rows.filter(r => r.status === 'mapped').length, candidate: rows.filter(r => r.status === 'candidate').length };
}

// ---------- game bindings (9.4) ----------
export const LIVE_VERDICTS: readonly C.Verdict[] = ['REUSE', 'EXTEND', 'NEW'];
export interface ScreenBindingDraft { widget: string; class: string; definition: string; note: string; bound: boolean }
export interface ElementBindingDraft { widget: string; class: string; asset: string; verdict: C.Verdict | null; note: string; bound: boolean }
/** Older files give a screen binding as a plain asset path string. */
export function liveBindingScreen(doc: V.BindingsView | null, screen: string): ScreenBindingDraft {
  const b = doc?.screens[screen];
  if (!b) return { widget: '', class: '', definition: '', note: '', bound: false };
  if (typeof b === 'string') return { widget: b, class: '', definition: '', note: '', bound: true };
  return { widget: b.widget ?? '', class: b.class ?? '', definition: b.definition ?? '', note: b.note ?? '', bound: true };
}
export function liveBindingElement(doc: V.BindingsView | null, id: string): ElementBindingDraft {
  const b = doc?.elements[id] ?? doc?.elements[liveNormId(id)];
  if (!b) return { widget: '', class: '', asset: '', verdict: null, note: '', bound: false };
  return { widget: b.widget ?? '', class: b.class ?? '', asset: b.asset ?? '', verdict: b.verdict ?? null, note: b.note ?? '', bound: true };
}
export type ResolveStatus = 'empty' | 'found' | 'ambiguous' | 'missing';
export interface Resolved { status: ResolveStatus; path: string; modified: string | null; kind: string; candidates: V.IndexHit[] }
/** A binding name against index results: found (one exact name), ambiguous (several), missing. */
export function liveResolveName(name: string, results: readonly V.IndexHit[]): Resolved {
  const raw = String(name || '').trim();
  if (!raw) return { status: 'empty', path: '', modified: null, kind: '', candidates: [] };
  const base = (raw.split('/').filter(Boolean).pop() ?? '').split('.')[0]?.toLowerCase() ?? '';
  const exact = results.filter(r => r.name.toLowerCase() === base);
  const found = (r: V.IndexHit, c: V.IndexHit[]): Resolved => ({ status: 'found', path: r.path, modified: r.modified, kind: r.kind, candidates: c });
  if (exact.length === 1 && exact[0]) return found(exact[0], exact);
  if (exact.length > 1) {
    // A full asset path picks one of several equal names.
    const tail = raw.toLowerCase().replace(/^\/game\//, '');
    const byPath = raw.includes('/') ? exact.filter(r => r.path.replace(/\\/g, '/').toLowerCase().includes(tail)) : [];
    if (byPath.length === 1 && byPath[0]) return found(byPath[0], byPath);
    return { status: 'ambiguous', path: '', modified: null, kind: '', candidates: exact };
  }
  return { status: 'missing', path: '', modified: null, kind: '', candidates: results.slice(0, 8) };
}
/** The resolution that the server gives for one field of one entry, or null. */
export const liveBindingStatus = (doc: V.BindingsView | null, scope: string, key: string, field: string): V.NameResolution | null => doc?.resolved?.[scope]?.[key]?.[field] ?? null;
/** The server resolved the bindings: a name with no result there is a widget inside a Blueprint. */
export const liveHasResolution = (doc: V.BindingsView | null): boolean => !!doc?.resolved;
/** A bindings write: one entry, or null to remove it. Empty fields stay out. */
export function liveBindingBody<S extends 'screens' | 'elements'>(scope: S, key: string, binding: Record<string, string | null> | null): Pick<C.BindingsBody, S> {
  let entry: Record<string, string> | null = null;
  if (binding) { entry = {}; for (const [k, v] of Object.entries(binding)) if (v != null && v.trim() !== '') entry[k] = v.trim(); }
  // The entry fields are the fields of the scope: the form gives exactly these names.
  return { [scope]: { [key]: entry } } as Pick<C.BindingsBody, S>;
}
/** Coverage per screen: bound elements of elements with an ID. The server count wins when it gives one. */
export function liveBindingCoverage(maps: readonly V.IdMapView[], doc: V.BindingsView | null): Map<string, { total: number; bound: number }> {
  const out = new Map<string, { total: number; bound: number }>();
  if (doc?.coverage) {
    for (const [s, c] of Object.entries(doc.coverage)) if (c.ids) out.set(s, { total: c.ids, bound: c.bound });
    return out;
  }
  const bound = new Set(Object.keys(doc?.elements ?? {}).map(liveNormId));
  for (const m of maps) {
    if (!m.screen || m.screen === '_shared') continue;
    const ids = [...new Set(m.elements.map(e => liveNormId(e.id)))];
    out.set(m.screen, { total: ids.length, bound: ids.filter(i => bound.has(i)).length });
  }
  return out;
}
/** Names the server could not find in the game: bindings and native names of the tracker. */
export function liveMissingNames(doc: V.BindingsView | null): V.MissingName[] {
  if (!doc) return [];
  const out: V.MissingName[] = [];
  const scopes: [string, Record<string, unknown>][] = [['screens', doc.screens], ['elements', doc.elements], ['assets', doc.assets]];
  for (const [scope, entries] of scopes) {
    for (const [key, entry] of Object.entries(entries)) {
      for (const field of ['widget', 'class', 'definition', 'asset']) {
        const name = typeof entry === 'string' ? (field === 'widget' ? entry : '') : isObj(entry) ? str(entry[field]) : '';
        if (!name) continue;
        const r = liveBindingStatus(doc, scope, key, field);
        if (r && (r.status === 'missing' || r.status === 'ambiguous')) out.push({ scope, key, field, name, status: r.status });
      }
    }
  }
  out.push(...doc.missing);
  const seen = new Set<string>();
  return out.filter(x => { const k = x.scope + '|' + x.key + '|' + x.field + '|' + x.name; if (seen.has(k)) return false; seen.add(k); return true; });
}

// ---------- screen spec (9.5) ----------
export type SpecDraft = Pick<V.SpecView, 'data' | 'intents' | 'dependencies'> & { focus: { onOpen: string; afterBack: string; note: string }; reviewer: string };
export function liveSpecDraft(doc: V.SpecView | null): SpecDraft {
  return {
    data: (doc?.data ?? []).map(x => ({ field: x.field, type: x.type ?? '', owner: x.owner ?? '', read: x.read ?? '', event: x.event ?? '', note: x.note ?? '' })),
    intents: (doc?.intents ?? []).map(x => ({ ...x, label: x.label ?? '', pad: x.pad ?? '', key: x.key ?? '', states: x.states.slice() })),
    focus: { onOpen: doc?.focus.onOpen ?? '', afterBack: doc?.focus.afterBack ?? '', note: doc?.focus.note ?? '' }, dependencies: (doc?.dependencies ?? []).slice(), reviewer: doc?.reviewer ?? '',
  };
}
/**
 * The body of a spec save. The service replaces the whole file, so the measured intents go back
 * unchanged with all their states; an authored intent with no ID gets one from its label.
 */
export function liveSpecBody(spec: SpecDraft): C.SpecInput {
  const used = new Set(spec.intents.map(x => x.id).filter(Boolean));
  const intents = spec.intents.filter(x => x.source === 'measured' || (x.label ?? '').trim() || x.id.trim()).map((x): C.Intent => {
    if (x.source === 'measured') return { ...x, states: x.states.slice() };
    let iid = x.id.trim();
    if (!iid) { const base = liveSafeName(x.label ?? '', 'intent'); iid = base; for (let n = 2; used.has(iid); n++) iid = base + '-' + n; used.add(iid); }
    return { ...x, id: iid, label: (x.label ?? '').trim(), source: 'authored' };
  });
  return { data: spec.data.filter(x => x.field.trim()), intents, focus: { onOpen: spec.focus.onOpen || null, afterBack: spec.focus.afterBack || null, note: spec.focus.note }, dependencies: spec.dependencies.filter(Boolean), reviewer: spec.reviewer };
}

// ---------- concepts (9.8) and intake (9.9) ----------
export function liveConceptRows(doc: V.ConceptsView | null, screen: string | null): C.ConceptView[] {
  return (doc?.concepts ?? []).filter(c => !screen || c.screen === screen).sort((a, b) => b.date.localeCompare(a.date));
}
export function liveSafeName(text: string, fallback = 'item'): string {
  const s = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return s || fallback;
}
export function liveNewId(prefix: string, now = new Date(), rand: () => number = Math.random): string {
  return prefix + '-' + now.toISOString().slice(0, 10).replace(/-/g, '') + '-' + Math.floor(rand() * 46656).toString(36).padStart(3, '0');
}
export function liveIntakeRows(doc: V.IntakeView | null): C.IntakeEntry[] {
  return (doc?.intake ?? []).slice().sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
}
export interface IntakeCheck { check: string; count: number; items: unknown[]; ok: boolean | null }
/** Intake report: count per check, whatever the exact shape of report.json. */
export function liveIntakeSummary(report: Record<string, unknown> | null): IntakeCheck[] {
  if (!report) return [];
  const findings = report['findings'], grid = report['grid'];
  // The report of tux intake check (format turboux-intake): one line per section, the findings first.
  if (Array.isArray(findings) && isObj(grid)) {
    const nav = isObj(report['navigation']) ? report['navigation'] : {}, fonts = isObj(report['fonts']) ? report['fonts'] : {}, net = isObj(report['network']) ? report['network'] : {};
    const n = (v: unknown) => (typeof v === 'number' ? v : 0);
    const edge = (x: unknown) => (isObj(x) ? [x['block'], x['edge'], x['value'], 'line ' + String(x['line']), 'delta ' + String(x['delta'])].filter(v => v != null).join(' ') : String(x));
    const notIn = list(fonts['notInRegistry']), blocked = list(net['blocked']), missing = list(net['missing']), errors = list(report['errors']);
    return [
      { check: 'findings', count: findings.length, items: findings.slice(0, 20).map(f => (isObj(f) ? (f['severity'] ? String(f['severity']) + ' ' : '') + (f['rule'] ? String(f['rule']) + ': ' : '') + str(f['message']) : String(f))), ok: !findings.length },
      { check: 'grid edges', count: n(grid['near']), items: list(grid['nearList']).slice(0, 20).map(edge).concat([n(grid['on']) + ' on, ' + n(grid['near']) + ' near, ' + n(grid['off']) + ' off of ' + n(grid['edges']) + ' edges']), ok: !n(grid['near']) },
      { check: 'double navigation', count: n(nav['tabAxes']), items: list(nav['axes']).slice(0, 20), ok: n(nav['tabAxes']) <= 1 },
      { check: 'fonts not in the registry', count: notIn.length, items: notIn, ok: !notIn.length },
      { check: 'network', count: blocked.length + missing.length, items: [...blocked.map(u => 'blocked ' + String(u)), ...missing.map(u => 'missing ' + String(u))].slice(0, 20), ok: !blocked.length && !missing.length },
      { check: 'page errors', count: errors.length, items: errors.slice(0, 20), ok: !errors.length },
    ];
  }
  const out: IntakeCheck[] = [];
  const checks = isObj(report['checks']) ? report['checks'] : report;
  for (const [k, v] of Object.entries(checks)) {
    if (['version', 'date', 'name', 'page', 'project', 'revision', 'checks', 'capture', 'summary', 'format'].includes(k)) continue;
    if (Array.isArray(v)) out.push({ check: k, count: v.length, items: v.slice(0, 20), ok: null });
    else if (isObj(v) && Array.isArray(v['findings'])) out.push({ check: k, count: v['findings'].length, items: v['findings'].slice(0, 20), ok: typeof v['ok'] === 'boolean' ? v['ok'] : null });
    else if (isObj(v) && (typeof v['count'] === 'number' || typeof v['ok'] === 'boolean')) out.push({ check: k, count: typeof v['count'] === 'number' ? v['count'] : 0, items: list(v['items']), ok: typeof v['ok'] === 'boolean' ? v['ok'] : null });
  }
  return out;
}
export function liveItemText(x: unknown): string {
  if (x == null) return '';
  if (typeof x === 'string') return x;
  if (!isObj(x)) return String(x);
  return str(x['message']) || str(x['text']) || [x['id'] ?? x['element'], x['value'] ?? x['edge'] ?? x['pair'] ?? x['font']].filter(Boolean).map(String).join(' ') || JSON.stringify(x).slice(0, 160);
}

// ---------- sync (9.11) ----------
export interface SyncResult { changedModules: string[]; changedStates: string[]; conflicts: string[]; report: string | null; sha256: string | null }
export function liveSyncResult(result: V.JobResultView | null): SyncResult {
  const r: Readonly<Record<string, unknown>> = result ?? {};
  const names = (v: unknown) => list(v).map(x => (typeof x === 'string' ? x : isObj(x) ? str(x['file']) || str(x['module']) || str(x['state']) || str(x['id']) || JSON.stringify(x) : String(x)));
  return { changedModules: names(r['changedModules'] ?? r['modules']), changedStates: names(r['changedStates'] ?? r['states']), conflicts: names(r['conflicts']), report: typeof r['report'] === 'string' ? r['report'] : null, sha256: typeof r['sha256'] === 'string' ? r['sha256'] : null };
}

// ---------- presence and pulse (9.10) ----------
export function liveInitials(name: string): string {
  const parts = String(name || '').trim().split(/[\s._-]+/).filter(Boolean);
  const first = parts[0] ?? '', last = parts[parts.length - 1] ?? '';
  if (!parts.length) return '?';
  return (parts.length === 1 ? first.slice(0, 2) : (first[0] ?? '') + (last[0] ?? '')).toUpperCase();
}
export interface Person { name: string; state: string | null; initials: string }
export function livePresenceByScreen(presence: readonly C.Presence[], me = ''): Map<string, Person[]> {
  const out = new Map<string, Person[]>();
  for (const p of presence) {
    if (!p.screen || p.name === me) continue;
    let l = out.get(p.screen);
    if (!l) { l = []; out.set(p.screen, l); }
    if (!l.some(x => x.name === p.name)) l.push({ name: p.name, state: p.state, initials: liveInitials(p.name) });
  }
  return out;
}
/** Kinds whose revision moved between two pulses. The first pulse changes nothing. */
export function livePulseChanges(prev: { revision: number | null; revisions: Record<string, number> } | null, next: { revision: number | null; revisions: Record<string, number> } | null): string[] {
  if (!prev || !next) return [];
  const out: string[] = [];
  for (const k of new Set([...Object.keys(prev.revisions), ...Object.keys(next.revisions)])) if (prev.revisions[k] !== next.revisions[k]) out.push(k);
  if (!out.length && prev.revision !== next.revision && next.revision != null) out.push('all');
  return out;
}

// ---------- layers (9.12) ----------
export type LayerRow = V.TreeNode & { i: number };
/** A repeated item ([*]) has one ID for all its instances: the 1-based index tells the rows apart. */
export const liveLayerKey = (n: Pick<V.TreeNode, 'id' | 'index' | 'path'>): string => (n.id ? (n.index !== null ? n.id + '#' + n.index : n.id) : n.path);
/** The element tree, filtered by a text, with the ancestors of each match kept. */
export function liveLayerRows(nodes: readonly V.TreeNode[], query = ''): LayerRow[] {
  const all = nodes.map((n, i) => ({ ...n, i }));
  const q = query.trim().toLowerCase();
  if (!q) return all;
  const keep = new Set<number>();
  all.forEach((n, i) => {
    if (!(n.id + ' ' + n.component + ' ' + n.path).toLowerCase().includes(q)) return;
    keep.add(i);
    let d = n.depth;
    for (let j = i - 1; j >= 0 && d > 0; j--) { const p = all[j]; if (p && p.depth < d) { keep.add(j); d = p.depth; } }
  });
  return all.filter((_, i) => keep.has(i));
}
