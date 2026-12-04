// Pure data logic of the live panels: no DOM, no fetch, so node:test can check it.
// Every reader is tolerant: the server files gain fields over time, and a panel must still draw.
export const LIVE_EVIDENCE = ['E0', 'E1', 'E2', 'E3', 'E4', 'E5'];
export const LIVE_PROVENANCE = ['game', 'authored', 'ai-placeholder', 'ai-accepted', 'unknown'];
export const LIVE_REVIEW = ['ai-placeholder', 'unknown'];
// Game values that mean "no game screen exists". Every other non-empty value is some game state.
export const LIVE_NOT_IN_GAME = ['none-known', 'none', 'missing', 'unknown', ''];
export const LIVE_ISSUE_STATES = ['reported', 'open', 'fixed', 'closed'];
const SEVERITIES = ['error', 'warning', 'info'];

export function liveList(doc, ...keys) {
 if (Array.isArray(doc)) return doc;
 if (!doc || typeof doc !== 'object') return [];
 for (const k of keys) if (Array.isArray(doc[k])) return doc[k];
 return [];
}
export const liveRevision = doc => (doc && Number.isInteger(doc.revision) ? doc.revision : 0);
export const liveNormId = id => String(id || '').replace(/\[\d+\]/g, '[*]');
export function liveLabel(value) {
 if (value == null || value === '') return 'Not set';
 const s = String(value).replace(/[-_.]+/g, ' ');
 return s.charAt(0).toUpperCase() + s.slice(1);
}
export function liveShortDate(value) {
 const t = Date.parse(value);
 if (!t) return '';
 const d = new Date(t), pad = n => String(n).padStart(2, '0');
 return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
export const liveIssueOpen = issue => !['fixed', 'closed', 'done'].includes(issue && issue.state);
export const liveInGame = game => !LIVE_NOT_IN_GAME.includes(game == null ? '' : String(game));

// One index per project: screens in flow order, state -> screen, groups with titles.
export function liveIndex(summary, flow) {
 const flowScreens = liveList(flow, 'screens');
 const summaryScreens = liveList(summary, 'screens');
 const source = summaryScreens.length ? summaryScreens : flowScreens;
 const flowById = new Map(flowScreens.map(s => [s.id, s]));
 const screens = source.map((s, order) => {
  const f = flowById.get(s.id) || {};
  const rawStates = s.states || f.states || [];
  const states = rawStates.map(st => (typeof st === 'string' ? { id: st, title: st } : { id: st.id, title: st.title || st.id }));
  const pattern = s.pattern ?? f.pattern ?? 'unknown';
  return {
   ...s, order, title: s.title || f.title || s.id, group: s.group || f.group || '', note: f.note || s.note || '',
   pattern: Array.isArray(pattern) ? pattern : [pattern], states,
   defaultState: s.defaultState || f.default || (states[0] && states[0].id) || null,
  };
 });
 const byId = new Map(screens.map(s => [s.id, s]));
 const stateScreen = new Map();
 for (const s of screens) for (const st of s.states) if (!stateScreen.has(st.id)) stateScreen.set(st.id, s.id);
 const groupList = liveList(flow, 'groups').length ? liveList(flow, 'groups') : liveList(summary, 'groups');
 const groups = groupList.map(g => ({ id: g.id, title: g.title || g.id }));
 for (const s of screens) if (s.group && !groups.some(g => g.id === s.group)) groups.push({ id: s.group, title: liveLabel(s.group) });
 return { screens, byId, stateScreen, groups, groupTitle: id => (groups.find(g => g.id === id) || {}).title || liveLabel(id) };
}

// Screen row = summary facts with the tracker file on top: after a save, the file is newer.
export function liveTrackerRows(index, trackerDoc) {
 const status = (trackerDoc && trackerDoc.screens) || {};
 return index.screens.map(s => {
  const st = status[s.id] || {};
  const issues = Array.isArray(st.issues) ? st.issues : [];
  return {
   id: s.id, title: s.title, group: s.group, screen: s,
   evidence: st.evidence ?? s.evidence ?? null, game: st.game ?? s.game ?? null,
   native: Array.isArray(st.native) ? st.native : [], notes: st.notes || '', owner: st.owner ?? null,
   issues, openIssues: issues.filter(liveIssueOpen).length,
  };
 });
}

// Review usage: rule key -> screens. Comes from a tracker measure when the server gives one.
export function liveUsage(...sources) {
 const usage = new Map();
 for (const src of sources) {
  for (const r of liveList(src, 'review')) {
   const key = r.key || (r.kind === 'element' ? 'element:' : 'asset:') + r.match;
   if (Array.isArray(r.screens)) usage.set(key, r.screens.slice());
  }
 }
 return usage;
}

export function liveProvenanceRows(provDoc, usage = new Map()) {
 const rows = [];
 for (const a of liveList(provDoc && provDoc.assets)) rows.push({ kind: 'asset', key: 'asset:' + a.match, match: a.match, target: { match: a.match }, ...pick(a) });
 for (const e of liveList(provDoc && provDoc.elements)) rows.push({ kind: 'element', key: 'element:' + e.selector, match: e.selector, target: { selector: e.selector }, ...pick(e) });
 for (const r of rows) r.screens = usage.get(r.key) || null;
 return rows;
 function pick(x) { return { provenance: x.provenance || 'unknown', hint: x.hint || '', standsFor: x.standsFor || '', note: x.note || '', reviewer: x.reviewer || '', date: x.date || x.reviewedAt || '' }; }
}

// The three answers of the tracker: in the game, missing, content to review.
export function liveTrackerAnswers(rows, provRows) {
 const inGame = rows.filter(r => liveInGame(r.game));
 const missing = rows.filter(r => !liveInGame(r.game));
 const byGame = {};
 for (const r of inGame) byGame[r.game] = (byGame[r.game] || 0) + 1;
 const review = provRows.filter(r => LIVE_REVIEW.includes(r.provenance));
 const reviewScreens = new Set();
 let measured = false;
 for (const r of review) if (r.screens) { measured = true; for (const s of r.screens) reviewScreens.add(s); }
 const evidence = Object.fromEntries(LIVE_EVIDENCE.map(e => [e, rows.filter(r => r.evidence === e).length]));
 evidence.none = rows.filter(r => !LIVE_EVIDENCE.includes(r.evidence)).length;
 return {
  inGame: { count: inGame.length, byGame }, missing: { count: missing.length },
  review: { count: review.length, ai: review.filter(r => r.provenance === 'ai-placeholder').length, unknown: review.filter(r => r.provenance === 'unknown').length, screens: measured ? reviewScreens : null },
  issues: { open: rows.reduce((a, r) => a + r.openIssues, 0), screens: rows.filter(r => r.openIssues).length },
  evidence, total: rows.length,
 };
}

export function liveFilterRows(rows, { filter = 'all', query = '' } = {}, reviewScreens = null) {
 const q = query.trim().toLowerCase();
 return rows.filter(r => {
  if (filter === 'game' && !liveInGame(r.game)) return false;
  if (filter === 'missing' && liveInGame(r.game)) return false;
  if (filter === 'issues' && !r.openIssues) return false;
  if (filter === 'review' && !(reviewScreens && reviewScreens.has(r.id))) return false;
  if (q && !(r.title + ' ' + r.id + ' ' + r.native.join(' ') + ' ' + r.notes).toLowerCase().includes(q)) return false;
  return true;
 });
}

// Tracker patch: only the changed fields, so two people who edit two fields do not collide twice.
export function liveTrackerPatch(before, draft) {
 const patch = {};
 for (const k of ['evidence', 'game', 'notes']) if ((draft[k] ?? null) !== (before[k] ?? null)) patch[k] = draft[k];
 if (JSON.stringify(draft.native || []) !== JSON.stringify(before.native || [])) patch.native = draft.native || [];
 if (JSON.stringify(draft.issues || []) !== JSON.stringify(before.issues || [])) patch.issues = draft.issues || [];
 return patch;
}
export function liveSplitList(text) { return String(text || '').split(/[\n,]/).map(s => s.trim()).filter(Boolean); }
export function liveNextIssueId(issues, screenId) {
 const stem = String(screenId).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 12) || 'issue';
 let n = issues.length + 1;
 while (issues.some(i => i.id === stem + '-' + String(n).padStart(2, '0'))) n++;
 return stem + '-' + String(n).padStart(2, '0');
}

// Lint: counts per rule, and findings grouped by screen in flow order.
export function liveFindingScreen(f, index) {
 if (f.screen && index.byId.has(f.screen)) return f.screen;
 if (f.state && index.stateScreen.has(f.state)) return index.stateScreen.get(f.state);
 return null;
}
// keep(finding, screen): an extra filter, for example "no decision yet" (9.6).
export function liveLintGroups(lintDoc, index, { rule = null, severity = null, fresh = false, keep = null } = {}) {
 const findings = liveList(lintDoc, 'findings');
 const total = { error: 0, warning: 0, info: 0, fresh: 0 };
 const rules = new Map();
 const groups = new Map();
 for (const f of findings) {
  // An owner exception (9.6) is not an error and not new work: it counts as info.
  const sev = f.status === 'exception' ? 'info' : SEVERITIES.includes(f.severity) ? f.severity : 'info';
  const isFresh = f.status !== 'accepted' && f.status !== 'exception';
  total[sev]++; if (isFresh) total.fresh++;
  if (!rules.has(f.rule)) rules.set(f.rule, { rule: f.rule, error: 0, warning: 0, info: 0, fresh: 0, describe: '' });
  const r = rules.get(f.rule); r[sev]++; if (isFresh) r.fresh++;
  if (rule && f.rule !== rule) continue;
  if (severity && sev !== severity) continue;
  if (fresh && !isFresh) continue;
  const screen = liveFindingScreen(f, index);
  if (keep && !keep(f, screen)) continue;
  const gid = screen || (f.file ? '#files' : '#other');
  if (!groups.has(gid)) groups.set(gid, { id: gid, screen, title: screen ? index.byId.get(screen).title : gid === '#files' ? 'Project files' : 'Not mapped to a screen', findings: [], error: 0, warning: 0, info: 0 });
  const g = groups.get(gid); g.findings.push({ ...f, severity: sev, fresh: isFresh, screen }); g[sev]++;
 }
 for (const s of liveList(lintDoc && lintDoc.summary)) if (rules.has(s.id)) rules.get(s.id).describe = s.describe || '';
 const rank = g => (g.screen ? index.byId.get(g.screen).order : g.id === '#files' ? 1e6 : 1e6 + 1);
 const sevRank = { error: 0, warning: 1, info: 2 };
 for (const g of groups.values()) g.findings.sort((a, b) => sevRank[a.severity] - sevRank[b.severity] || String(a.state || '').localeCompare(String(b.state || '')));
 return {
  total, count: findings.length, date: (lintDoc && lintDoc.date) || null,
  rules: [...rules.values()].sort((a, b) => b.error - a.error || b.warning - a.warning || b.info - a.info),
  groups: [...groups.values()].sort((a, b) => rank(a) - rank(b)),
 };
}

// ID maps: the server may give an array, {maps: [...]}, or {files: {name: doc}}.
export function liveIdMaps(idsDoc) {
 if (!idsDoc) return [];
 let maps = liveList(idsDoc, 'maps', 'ids');
 if (!maps.length) {
  const bag = idsDoc.files && typeof idsDoc.files === 'object' ? idsDoc.files : idsDoc;
  maps = Object.entries(bag).filter(([, v]) => v && typeof v === 'object' && Array.isArray(v.elements)).map(([name, v]) => ({ screen: v.screen || name.replace(/\.json$/, ''), ...v }));
 }
 return maps.filter(m => m && Array.isArray(m.elements));
}
export function liveIdScreens(maps) {
 const out = new Map();
 for (const m of maps) if (m.screen && m.screen !== '_shared') for (const e of m.elements) out.set(liveNormId(e.id), m.screen);
 return out;
}
export function liveFindId(maps, id) {
 const n = liveNormId(id);
 for (const m of maps) for (const e of m.elements) if (e.id === id || liveNormId(e.id) === n) return { ...e, screen: m.screen };
 return null;
}

// A state key like "a/b/c" names screens by its segments; last segment first. A guess, used only
// when the comment carries no screen and its element ID is in no map.
export function liveKeyScreen(key, index) {
 const parts = String(key || '').split('/').filter(Boolean);
 for (let i = parts.length - 1; i >= 0; i--) {
  if (index.byId.has(parts[i])) return parts[i];
  if (index.stateScreen.has(parts[i])) return index.stateScreen.get(parts[i]);
 }
 return null;
}
export const liveCommentId = c => c.id ?? c.uid ?? c.n;
export const liveCommentOpen = c => (c.status || 'open') === 'open';
export function liveCommentScreen(c, index, idScreens) {
 if (c.screen && index.byId.has(c.screen)) return c.screen;
 if (c.state && index.stateScreen.has(c.state)) return index.stateScreen.get(c.state);
 return idScreens.get(liveNormId(c.elementId)) || liveKeyScreen(c.stateKey, index);
}
export function liveCommentGroups(feedbackDoc, index, idScreens, { open = true, screen = null, element = null } = {}) {
 const all = liveList(feedbackDoc, 'comments').map(c => ({ ...c, screen: liveCommentScreen(c, index, idScreens) }));
 const counts = { open: all.filter(liveCommentOpen).length, total: all.length };
 const groups = new Map();
 for (const c of all) {
  if (open && !liveCommentOpen(c)) continue;
  if (screen && c.screen !== screen) continue;
  if (element && liveNormId(c.elementId) !== liveNormId(element)) continue;
  const gid = c.screen || '#none';
  if (!groups.has(gid)) groups.set(gid, { id: gid, screen: c.screen, title: c.screen ? index.byId.get(c.screen).title : 'No screen', comments: [] });
  groups.get(gid).comments.push(c);
 }
 for (const g of groups.values()) g.comments.sort((a, b) => String(a.elementId).localeCompare(String(b.elementId)) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
 const rank = g => (g.screen ? index.byId.get(g.screen).order : 1e6);
 return { counts, groups: [...groups.values()].sort((a, b) => rank(a) - rank(b)) };
}

// Overrides: requests for a source change (spec 6.3). "Pending" = not yet turned into source.
export const liveOverrideTarget = r => (r && r.target ? r.target.id || r.target.path || '' : '');
export function liveOverrideRows(doc, index) {
 const rows = liveList(doc, 'overrides', 'records').map(r => ({ ...r, element: liveOverrideTarget(r), pending: (r.status || 'pending') === 'pending' }));
 rows.sort((a, b) => ((index && index.byId.get(a.screen) || {}).order ?? 1e6) - ((index && index.byId.get(b.screen) || {}).order ?? 1e6) || String(a.element).localeCompare(String(b.element)));
 return { rows, pending: rows.filter(r => r.pending).length };
}
export function liveDescribeOverride(r) {
 const parts = [];
 if (r && r.op === 'insert') parts.push('insert ' + (r.component || 'component') + (r.index != null ? ' at ' + r.index : ''));
 for (const [k, v] of Object.entries((r && r.css) || {})) parts.push(k + ' ' + (Array.isArray(v) ? v.join(' ') : v));
 const clip = t => '"' + String(t).slice(0, 40) + (String(t).length > 40 ? '...' : '') + '"';
 if (r && r.text != null && typeof r.text === 'object') for (const [k, v] of Object.entries(r.text)) parts.push(k + ' ' + clip(v));
 else if (r && r.text != null) parts.push('text ' + clip(r.text));
 if (r && r.offToken) parts.push('off token');
 return parts.join('; ') || 'No change';
}

// Contracts: the list route may give an array or {screens|contracts: [...]}, entries keyed by screen.
export function liveContractRows(index, listDoc) {
 const list = liveList(listDoc, 'contracts', 'screens');
 const byScreen = new Map();
 for (const c of list) {
  const id = c.screen || c.id;
  if (!id) continue;
  // latest can be a number or {revision, date}; revisions lists every frozen revision.
  const latest = c.latest && typeof c.latest === 'object' ? c.latest : { revision: c.latest };
  const revs = Array.isArray(c.revisions) ? c.revisions : null;
  byScreen.set(id, { revision: c.revision ?? latest.revision ?? (revs && revs.length ? revs[revs.length - 1] : null), date: c.date || latest.date || null, revisions: revs });
 }
 return index.screens.map(s => {
  const c = byScreen.get(s.id) || (s.contract ? { revision: s.contract.revision, date: s.contract.date } : null);
  return { id: s.id, title: s.title, group: s.group, contract: c && c.revision != null ? c : null };
 });
}

// Diff of two contract revisions: element set, then per state the rectangle, text, style, visibility.
export function liveContractDiff(older, newer) {
 const els = doc => new Map(liveList(doc, 'elements').map(e => [e.id, e]));
 const a = els(older), b = els(newer);
 const added = [...b.keys()].filter(k => !a.has(k)), removed = [...a.keys()].filter(k => !b.has(k));
 const stA = new Set(liveList(older, 'states').map(s => s.id)), stB = new Set(liveList(newer, 'states').map(s => s.id));
 const changed = [];
 for (const [id, eb] of b) {
  const ea = a.get(id);
  if (!ea) continue;
  for (const state of Object.keys(eb.states || {})) {
   const la = (ea.states || {})[state], lb = eb.states[state];
   if (!la) continue;
   const n = Math.max(la.length, lb.length);
   for (let i = 0; i < n; i++) {
    const x = la[i], y = lb[i], fields = [];
    if (!x || !y) { fields.push({ field: 'count', from: la.length, to: lb.length }); changed.push({ id, state, index: i, fields }); break; }
    if (JSON.stringify(x.rect) !== JSON.stringify(y.rect)) fields.push({ field: 'rect', from: (x.rect || []).join(' '), to: (y.rect || []).join(' ') });
    if ((x.text || '') !== (y.text || '')) fields.push({ field: 'text', from: x.text || '', to: y.text || '' });
    if (!!x.visible !== !!y.visible) fields.push({ field: 'visible', from: String(!!x.visible), to: String(!!y.visible) });
    const sa = x.style || {}, sb = y.style || {};
    for (const k of new Set([...Object.keys(sa), ...Object.keys(sb)])) if (sa[k] !== sb[k]) fields.push({ field: k, from: sa[k] ?? '', to: sb[k] ?? '' });
    if (fields.length) changed.push({ id, state, index: i, fields });
   }
  }
 }
 return { added, removed, changed, statesAdded: [...stB].filter(s => !stA.has(s)), statesRemoved: [...stA].filter(s => !stB.has(s)), same: !added.length && !removed.length && !changed.length && stA.size === stB.size && [...stA].every(s => stB.has(s)) };
}

// Provenance of a selected element: the message may carry the rule, the value, or nothing.
export function liveElementProvenance(element, provRows) {
 const p = element && element.provenance;
 let value = null, rule = null, note = '';
 if (typeof p === 'string') value = p;
 else if (p && typeof p === 'object') {
  value = p.provenance || p.value || null; note = p.note || p.hint || '';
  const m = p.match || (p.rule && (p.rule.match || p.rule.selector)) || p.selector || null;
  if (m) rule = provRows.find(r => r.match === m) || null;
  if (!rule && p.key) rule = provRows.find(r => r.key === p.key) || null;
 }
 if (rule && !value) value = rule.provenance;
 const selector = (element && (element.selector || element.path)) || null;
 const target = rule ? rule.target : selector ? { selector } : null;
 return { value: value || 'unknown', rule, target, note: note || (rule && (rule.note || rule.hint)) || '' };
}

// Result of a job: the first link-like value, as a static route of the project.
export function liveJobLink(type, result) {
 if (!result || typeof result !== 'object') return null;
 if (typeof result.url === 'string') return { href: result.url, label: result.url.split('/').pop() };
 // The service gives the kit and the published page as ready static routes.
 for (const k of ['kit', 'page']) if (typeof result[k] === 'string' && result[k].startsWith('/')) { const label = decodeURIComponent(result[k].split('/').pop()); return { href: result[k], [k]: label, label }; }
 // The service gives ready routes: share for an export, report for a job with a report.
 if (typeof result.share === 'string') return { href: result.share, share: result.share, label: decodeURIComponent(result.share.split('/').pop()) };
 if (typeof result.report === 'string' && result.report.startsWith('/')) return { href: result.report, report: type, label: result.report.split('/').pop() };
 const file = result.file || (Array.isArray(result.files) && result.files[0]) || null;
 // Files of the jobs of section 9: served under kit/ and page/ of the project.
 if ((type === 'kit' || type === 'publish-page') && file) { const name = String(typeof file === 'string' ? file : file.file || file.name).split(/[\\/]/).pop(); return { [type === 'kit' ? 'kit' : 'page']: name, label: name }; }
 if (type === 'export' && file) return { share: typeof file === 'string' ? file : file.file || file.name, label: String(typeof file === 'string' ? file : file.file || file.name).split(/[\\/]/).pop() };
 if (result.report || ['lint', 'flow', 'tracker', 'golden'].includes(type)) return { report: type, label: type + '.html' };
 return null;
}
export function liveLogLines(log) {
 if (Array.isArray(log)) return log.map(String);
 if (typeof log === 'string') return log.split(/\r?\n/);
 return [];
}

// ---------- gap-closing wave (spec section 9) ----------
// Every reader below accepts the file of section 9 and the older or partial shapes a server can
// give while the routes grow: a missing file reads as an empty one, never as an error.

// Overrides 9.3: proposed (by a tool) -> pending (accepted) -> requested (handed to an agent) ->
// removed when applied, or rejected with a reason.
export const LIVE_OVERRIDE_STATUS = ['proposed', 'pending', 'requested', 'rejected'];
export function liveOverrideGroups(doc, index) {
 const { rows } = liveOverrideRows(doc, index);
 const groups = LIVE_OVERRIDE_STATUS.map(status => ({ status, rows: rows.filter(r => (r.status || 'pending') === status) }));
 const other = rows.filter(r => !LIVE_OVERRIDE_STATUS.includes(r.status || 'pending'));
 if (other.length) groups.push({ status: 'other', rows: other });
 return { groups, counts: Object.fromEntries(groups.map(g => [g.status, g.rows.length])), total: rows.length };
}
// The status list of an overrides write: { id, status, note? }. The service stores the note as the
// record field "reason" (the reason of a reject, or the note of a hand-off to an agent).
export function liveStatusChanges(records, status, note = '') {
 return records.map(r => (note ? { id: r.id, status, note } : { id: r.id, status }));
}
export const liveOverrideReason = r => (r && (r.reason || r.statusNote)) || '';

// Lint decisions 9.6. A key is the finding key, or the group key "<rule>|<screen>".
export const LIVE_DECISIONS = ['exception', 'fix', 'wontfix'];
// Rules where the owner must decide each finding: the double-navigation rule first.
export const LIVE_DECIDE_FIRST = ['nav.single-tabs'];
export const liveGroupKey = (rule, screen) => rule + '|' + (screen || '');
export const liveFindingKey = f => (f && (f.key || [f.rule, f.state || f.file || '', f.element || ''].join('|'))) || '';
export function liveDecisionOf(decisionsDoc, f, screen) {
 const all = (decisionsDoc && decisionsDoc.decisions) || {};
 const own = all[liveFindingKey(f)];
 if (own && own.decision) return { ...own, scope: 'finding', key: liveFindingKey(f) };
 const grp = all[liveGroupKey(f.rule, screen ?? f.screen)];
 if (grp && grp.decision) return { ...grp, scope: 'group', key: liveGroupKey(f.rule, screen ?? f.screen) };
 // The lint output carries the decision of each finding once E1 writes it.
 const carried = f && f.decision;
 if (carried) return typeof carried === 'string' ? { decision: carried, scope: 'lint' } : { ...carried, scope: 'lint' };
 return null;
}
// Findings the owner must decide, grouped per screen in flow order.
export function liveMustDecide(lintDoc, index, decisionsDoc, rules = LIVE_DECIDE_FIRST) {
 const res = liveLintGroups(lintDoc, index);
 const out = [];
 for (const g of res.groups) {
  const list = g.findings.filter(f => rules.includes(f.rule) || f.mustDecide).map(f => ({ ...f, decided: liveDecisionOf(decisionsDoc, f, g.screen) }));
  if (list.length) out.push({ id: g.id, screen: g.screen, title: g.title, findings: list, open: list.filter(f => !f.decided).length });
 }
 return { groups: out, open: out.reduce((a, g) => a + g.open, 0), total: out.reduce((a, g) => a + g.findings.length, 0) };
}

// Provenance coverage 9.7.
export function liveProvFolder(match) {
 const s = String(match || '').trim();
 const cut = s.search(/[*?[{]/);
 const head = cut < 0 ? s : s.slice(0, cut);
 const i = head.lastIndexOf('/');
 return i > 0 ? head.slice(0, i) : '';
}
export function liveProvFilter(rows, { value = 'all', folder = '', screen = '', query = '' } = {}) {
 const q = query.trim().toLowerCase();
 return rows.filter(r => {
  if (value === 'review' && !LIVE_REVIEW.includes(r.provenance)) return false;
  if (value !== 'all' && value !== 'review' && r.provenance !== value) return false;
  if (folder && !(r.kind === 'asset' && (liveProvFolder(r.match) === folder || liveProvFolder(r.match).startsWith(folder + '/')))) return false;
  if (screen && !(r.screens && r.screens.includes(screen))) return false;
  if (q && !(r.match + ' ' + r.standsFor + ' ' + r.note + ' ' + r.hint).toLowerCase().includes(q)) return false;
  return true;
 });
}
export function liveProvFolders(rows) {
 const n = new Map();
 for (const r of rows) if (r.kind === 'asset') { const f = liveProvFolder(r.match); if (f) n.set(f, (n.get(f) || 0) + 1); }
 return [...n.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([folder, count]) => ({ folder, count }));
}
// Asset files with no provenance rule: the server count when it gives one, else the lint findings.
export function liveNoRuleCount(provDoc, lintDoc) {
 const c = provDoc && (provDoc.coverage || provDoc.stats);
 if (c && Number.isInteger(c.noRule)) return { count: c.noRule, files: liveList(c.files || c.noRuleFiles) };
 if (!lintDoc) return { count: null, files: [] };
 const files = liveList(lintDoc, 'findings').filter(f => f.rule === 'asset.provenance' && /^asset\.provenance\|none\|/.test(f.key || '')).map(f => f.file || String(f.key).split('|').pop());
 return { count: files.length, files };
}

// Tokens 9.1.
export const LIVE_TOKEN_GROUPS = ['color', 'fontSize', 'radius', 'fontFamily'];
const STYLE_GROUP = { color: 'color', backgroundColor: 'color', borderColor: 'color', borderTopColor: 'color', borderBottomColor: 'color', outlineColor: 'color', fill: 'color', stroke: 'color', fontSize: 'fontSize', borderRadius: 'radius', fontFamily: 'fontFamily' };
export const liveStyleGroup = prop => STYLE_GROUP[String(prop).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] || null;
export function liveNormValue(group, value) {
 let v = String(value ?? '').trim().toLowerCase();
 if (group === 'color') {
  const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(v);
  const hex = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  if (m) { const a = m[4] == null ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]); return '#' + hex(+m[1]) + hex(+m[2]) + hex(+m[3]) + (a < 1 ? hex(a * 255) : ''); }
  if (/^#[0-9a-f]{3,4}$/.test(v)) v = '#' + [...v.slice(1)].map(c => c + c).join('');
  if (/^#[0-9a-f]{8}$/.test(v) && v.endsWith('ff')) v = v.slice(0, 7);
  return v;
 }
 if (group === 'fontFamily') return v.split(',')[0].replace(/["']/g, '').trim();
 return v.replace(/\s+/g, '');
}
export function liveTokenGroups(doc) {
 const groups = (doc && doc.groups) || {};
 const names = [...LIVE_TOKEN_GROUPS, ...Object.keys(groups).filter(g => !LIVE_TOKEN_GROUPS.includes(g))];
 return names.filter(g => Array.isArray(groups[g])).map(g => {
  const tokens = groups[g].map(t => ({ group: g, name: t.name, value: t.value, uses: t.uses || 0, files: liveList(t.files), states: t.states || 0 }));
  tokens.sort((a, b) => b.uses - a.uses || String(a.name).localeCompare(String(b.name)));
  return { group: g, tokens, uses: tokens.reduce((a, t) => a + t.uses, 0) };
 });
}
// The token of a style value: the name the message carries, else the registry value that matches.
export function liveTokenOf(doc, prop, value, carried) {
 if (carried) return typeof carried === 'string' ? { name: carried, carried: true } : { ...carried, carried: true };
 const group = liveStyleGroup(prop);
 if (!group || !doc || !doc.groups || !Array.isArray(doc.groups[group])) return null;
 const want = liveNormValue(group, value);
 const t = doc.groups[group].find(x => liveNormValue(group, x.value) === want);
 return t ? { name: t.name, group, value: t.value } : { name: null, group, off: true };
}
// The name rule of the service: lowercase, digits, dot, dash, underscore.
export const LIVE_TOKEN_NAME = /^[a-z][a-z0-9._-]{0,79}$/;
export function liveTokenRenameError(doc, from, to) {
 const name = String(to || '').trim();
 if (!name) return 'Write a name.';
 if (name === from) return 'The name did not change.';
 if (!LIVE_TOKEN_NAME.test(name)) return 'Use lowercase words with dots, for example color.brand.1.';
 for (const g of Object.values((doc && doc.groups) || {})) if (Array.isArray(g) && g.some(t => t.name === name)) return 'Another token has this name.';
 return null;
}

// Components 9.2.
export function liveComponentRows(doc, index) {
 const rows = liveList(doc, 'components').filter(c => c && c.id).map(c => {
  const per = Object.entries(c.instances || {}).filter(([, n]) => n > 0).map(([screen, n]) => ({ screen, n, title: (index && index.byId.get(screen) || { title: screen }).title, order: (index && index.byId.get(screen) || {}).order ?? 1e6 })).sort((a, b) => a.order - b.order);
  return { id: c.id, title: c.title || c.id, pattern: c.pattern || '', status: c.status === 'mapped' ? 'mapped' : 'candidate', selectors: liveList(c.selectors), template: c.template || null, props: liveList(c.props), recipe: c.recipe || '', screens: per, total: per.reduce((a, x) => a + x.n, 0) };
 });
 rows.sort((a, b) => (a.status === b.status ? 0 : a.status === 'mapped' ? -1 : 1) || b.total - a.total || a.title.localeCompare(b.title));
 return { rows, mapped: rows.filter(r => r.status === 'mapped').length, candidate: rows.filter(r => r.status === 'candidate').length };
}

// Game bindings 9.4. Older files give a screen binding as a plain asset path string.
export const LIVE_VERDICTS = ['REUSE', 'EXTEND', 'NEW'];
export function liveBindingScreen(doc, screen) {
 const b = doc && doc.screens && doc.screens[screen];
 if (!b) return { widget: '', class: '', definition: '', note: '', bound: false };
 if (typeof b === 'string') return { widget: b, class: '', definition: '', note: '', bound: true };
 return { widget: b.widget || '', class: b.class || '', definition: b.definition || '', note: b.note || '', bound: true };
}
export function liveBindingElement(doc, id) {
 const all = (doc && doc.elements) || {};
 const b = all[id] || all[liveNormId(id)] || null;
 if (!b) return { widget: '', class: '', asset: '', verdict: null, note: '', bound: false };
 return { widget: b.widget || '', class: b.class || '', asset: b.asset || '', verdict: LIVE_VERDICTS.includes(b.verdict) ? b.verdict : null, note: b.note || '', bound: true };
}
// Search results: { results } | { assets, classes } | an array.
export function liveIndexResults(doc) {
 const flat = [];
 const add = (list, kind) => { for (const r of liveList(list)) if (r && r.name) flat.push({ kind: r.kind || kind, name: r.name, path: r.path || r.file || '', line: r.line || null, modified: r.modified || r.mtime || null, size: r.size ?? null }); };
 if (Array.isArray(doc)) add(doc, 'asset');
 else if (doc) { add(doc.results || doc.items, 'asset'); add(doc.assets, 'asset'); add(doc.classes, 'class'); }
 return flat.slice(0, 50);
}
// A binding name against index results: found (one exact name), ambiguous (several), missing.
export function liveResolveName(name, results) {
 const raw = String(name || '').trim();
 if (!raw) return { status: 'empty', candidates: [] };
 const base = raw.split('/').filter(Boolean).pop().split('.')[0].toLowerCase();
 const exact = results.filter(r => r.name.toLowerCase() === base);
 if (exact.length === 1) return { status: 'found', path: exact[0].path, modified: exact[0].modified, kind: exact[0].kind, candidates: exact };
 if (exact.length > 1) {
  // A full asset path picks one of several equal names.
  const tail = raw.toLowerCase().replace(/^\/game\//, '');
  const byPath = raw.includes('/') ? exact.filter(r => r.path.replace(/\\/g, '/').toLowerCase().includes(tail)) : [];
  if (byPath.length === 1) return { status: 'found', path: byPath[0].path, modified: byPath[0].modified, kind: byPath[0].kind, candidates: byPath };
  return { status: 'ambiguous', candidates: exact };
 }
 return { status: 'missing', candidates: results.slice(0, 8) };
}
// Resolution given by the server: on the entry (resolved / resolution) or in a top-level map.
export function liveBindingStatus(doc, scope, key, field) {
 const entry = doc && doc[scope] && doc[scope][key];
 const pick = r => (r && typeof r === 'object' ? (r.status ? r : r[field] && r[field].status ? r[field] : null) : null);
 const top = doc && (doc.resolution || doc.resolved);
 const res = (entry && typeof entry === 'object' && (pick(entry.resolved) || pick(entry.resolution))) || (top && top[scope] && pick(top[scope][key])) || null;
 if (!res) return null;
 // inner: a widget name inside a Widget Blueprint, not a file; no-index: the project has no index.
 return { status: ['found', 'missing', 'ambiguous', 'inner', 'no-index'].includes(res.status) ? res.status : 'missing', path: res.path || res.file || '', modified: res.modified || res.mtime || null, candidates: liveIndexResults(res.candidates || []) };
}
// The server resolved the bindings: a name with no result there is a widget inside a Blueprint.
export const liveHasResolution = doc => !!(doc && (doc.resolved || doc.resolution));
// A bindings write: one entry, or null to remove it. Empty fields stay out.
export function liveBindingBody(scope, key, binding) {
 let entry = null;
 if (binding) { entry = {}; for (const [k, v] of Object.entries(binding)) if (v != null && String(v).trim() !== '') entry[k] = typeof v === 'string' ? v.trim() : v; }
 return { [scope]: { [key]: entry } };
}
// Coverage per screen: bound elements / elements with an ID. The server count wins when it gives one.
export function liveBindingCoverage(maps, doc) {
 if (doc && doc.coverage && typeof doc.coverage === 'object') {
  const out = new Map();
  for (const [s, c] of Object.entries(doc.coverage)) if (c && (c.ids || c.total)) out.set(s, { total: c.ids ?? c.total, bound: c.bound || 0 });
  return out;
 }
 const bound = new Set(Object.keys((doc && doc.elements) || {}).map(liveNormId));
 const out = new Map();
 for (const m of maps) {
  if (!m.screen || m.screen === '_shared') continue;
  const ids = [...new Set(m.elements.map(e => liveNormId(e.id)))];
  out.set(m.screen, { total: ids.length, bound: ids.filter(id => bound.has(id)).length });
 }
 return out;
}
// Names the server could not find in the game: bindings and native names of the tracker.
export function liveMissingNames(doc) {
 const out = [];
 const top = doc && (doc.resolution || doc.resolved);
 for (const scope of ['screens', 'elements', 'assets']) {
  for (const [key, entry] of Object.entries((doc && doc[scope]) || {})) {
   for (const field of ['widget', 'class', 'definition', 'asset']) {
    const name = typeof entry === 'string' ? (field === 'widget' ? entry : '') : entry && entry[field];
    if (!name) continue;
    const r = liveBindingStatus(doc, scope, key, field);
    if (r && (r.status === 'missing' || r.status === 'ambiguous')) out.push({ scope, key, field, name, status: r.status });
   }
  }
 }
 for (const m of liveList(top && top.missing)) out.push(typeof m === 'string' ? { scope: 'native', key: '', field: 'native', name: m, status: 'missing' } : { scope: m.scope || 'native', key: m.key || m.screen || '', field: m.field || 'native', name: m.name, status: m.status || 'missing' });
 const native = top && top.native;
 if (native && typeof native === 'object' && !Array.isArray(native)) for (const [name, r] of Object.entries(native)) if (r && r.status && r.status !== 'found') out.push({ scope: 'native', key: r.screen || '', field: 'native', name, status: r.status });
 const seen = new Set();
 return out.filter(x => { const k = x.scope + '|' + x.key + '|' + x.field + '|' + x.name; if (seen.has(k)) return false; seen.add(k); return true; });
}

// Screen spec 9.5.
export function liveSpecDoc(doc) {
 const d = (doc && (doc.spec && typeof doc.spec === 'object' ? doc.spec : doc)) || {};
 return {
  revision: liveRevision(doc), exists: !!doc && doc.exists !== false,
  data: liveList(d.data).map(x => ({ field: x.field || '', type: x.type || '', owner: x.owner || '', read: x.read || '', event: x.event || '', note: x.note || '' })),
  intents: liveList(d.intents).map(x => ({ id: x.id || '', label: x.label || '', pad: x.pad || '', key: x.key || '', states: liveList(x.states), source: x.source === 'measured' ? 'measured' : 'authored' })),
  focus: { onOpen: (d.focus && d.focus.onOpen) || '', afterBack: (d.focus && d.focus.afterBack) || '', note: (d.focus && d.focus.note) || '' },
  dependencies: liveList(d.dependencies).map(String), reviewer: d.reviewer || '',
 };
}
// The body of a spec save. The service replaces the whole file, so the measured intents go back
// unchanged; an authored intent with no ID gets one from its label (the service needs a unique ID).
// A measured intent keeps all its states: freeze measures over every state in which the screen is
// visible (also a state that flow.json gives to another screen), and the service accepts those.
// The second argument is kept for older callers and is not used.
export function liveSpecBody(spec, _states = null) {
 const used = new Set(spec.intents.map(x => x.id).filter(Boolean));
 const intents = spec.intents.filter(x => x.source === 'measured' || x.label.trim() || x.id.trim()).map(x => {
  if (x.source === 'measured') return { ...x, states: x.states.slice() };
  let id = x.id.trim();
  if (!id) { const base = liveSafeName(x.label, 'intent'); id = base; for (let n = 2; used.has(id); n++) id = base + '-' + n; used.add(id); }
  return { ...x, id, label: x.label.trim(), source: 'authored' };
 });
 return { data: spec.data.filter(x => x.field.trim()), intents, focus: spec.focus, dependencies: spec.dependencies.filter(Boolean), reviewer: spec.reviewer };
}

// Concepts 9.8 and intake 9.9.
export function liveConceptRows(doc, screen) {
 let list = liveList(doc, 'concepts');
 if (!list.length && doc && doc.screens && typeof doc.screens === 'object') list = Object.values(doc.screens).flatMap(v => liveList(v, 'concepts'));
 return list.filter(c => c && c.id && (!screen || c.screen === screen)).map(c => ({ id: c.id, screen: c.screen, state: c.state || null, title: c.title || c.id, author: c.author || '', date: c.date || '', image: c.image || null, imageUrl: c.imageUrl || null, layers: c.layers || null, status: c.status || 'open', diff: c.diff || null, revision: liveRevision(c) }))
  .sort((a, b) => String(b.date).localeCompare(String(a.date)));
}
export function liveSafeName(text, fallback = 'item') {
 const s = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
 return s || fallback;
}
export function liveNewId(prefix, now = new Date(), rand = Math.random) {
 const d = now.toISOString().slice(0, 10).replace(/-/g, '');
 return prefix + '-' + d + '-' + Math.floor(rand() * 46656).toString(36).padStart(3, '0');
}
export function liveIntakeRows(doc) {
 return liveList(doc, 'intake', 'items', 'pages').filter(x => x && x.name).map(x => ({ name: x.name, date: x.date || x.uploaded || '', bytes: x.bytes ?? x.size ?? null, report: x.report && typeof x.report === 'object' ? x.report : null, checked: !!(x.checked || (x.report && x.report.date)), url: typeof x.url === 'string' ? x.url : null, reports: liveList(x.reports).filter(u => typeof u === 'string'), author: x.author || '', revision: liveRevision(x) }))
  .sort((a, b) => String(b.date).localeCompare(String(a.date)));
}
// Intake report: count per check, whatever the exact shape of report.json.
export function liveIntakeSummary(report) {
 if (!report || typeof report !== 'object') return [];
 // The report of tux intake check (format turboux-intake): one line per section, the findings first.
 if (Array.isArray(report.findings) && report.grid && typeof report.grid === 'object') {
  const g = report.grid, nav = report.navigation || {}, fonts = report.fonts || {}, net = report.network || {};
  const edge = x => (x && typeof x === 'object' ? [x.block, x.edge, x.value, 'line ' + x.line, 'delta ' + x.delta].filter(v => v != null).join(' ') : String(x));
  return [
   { check: 'findings', count: report.findings.length, items: report.findings.slice(0, 20).map(f => (f.severity ? f.severity + ' ' : '') + (f.rule ? f.rule + ': ' : '') + (f.message || '')), ok: !report.findings.length },
   { check: 'grid edges', count: g.near || 0, items: liveList(g.nearList).slice(0, 20).map(edge).concat([(g.on || 0) + ' on, ' + (g.near || 0) + ' near, ' + (g.off || 0) + ' off of ' + (g.edges || 0) + ' edges']), ok: !g.near },
   { check: 'double navigation', count: nav.tabAxes || 0, items: liveList(nav.axes).slice(0, 20), ok: (nav.tabAxes || 0) <= 1 },
   { check: 'fonts not in the registry', count: liveList(fonts.notInRegistry).length, items: liveList(fonts.notInRegistry), ok: !liveList(fonts.notInRegistry).length },
   { check: 'network', count: liveList(net.blocked).length + liveList(net.missing).length, items: [...liveList(net.blocked).map(u => 'blocked ' + u), ...liveList(net.missing).map(u => 'missing ' + u)].slice(0, 20), ok: !liveList(net.blocked).length && !liveList(net.missing).length },
   { check: 'page errors', count: liveList(report.errors).length, items: liveList(report.errors).slice(0, 20), ok: !liveList(report.errors).length },
  ];
 }
 const out = [];
 for (const [k, v] of Object.entries(report.checks && typeof report.checks === 'object' ? report.checks : report)) {
  if (['version', 'date', 'name', 'page', 'project', 'revision', 'checks', 'capture', 'summary'].includes(k)) continue;
  if (Array.isArray(v)) out.push({ check: k, count: v.length, items: v.slice(0, 20) });
  else if (v && typeof v === 'object' && Array.isArray(v.findings)) out.push({ check: k, count: v.findings.length, items: v.findings.slice(0, 20), ok: v.ok });
  else if (v && typeof v === 'object' && (typeof v.count === 'number' || typeof v.ok === 'boolean')) out.push({ check: k, count: v.count ?? 0, items: liveList(v.items), ok: v.ok });
 }
 return out;
}
export const liveItemText = x => (x == null ? '' : typeof x === 'string' ? x : x.message || x.text || [x.id || x.element, x.value || x.edge || x.pair || x.font].filter(Boolean).join(' ') || JSON.stringify(x).slice(0, 160));

// Sync 9.11: the job result in one shape.
export function liveSyncResult(result) {
 const r = result || {};
 const list = v => liveList(v).map(x => (typeof x === 'string' ? x : x.file || x.module || x.state || x.id || JSON.stringify(x)));
 return { changedModules: list(r.changedModules || r.modules), changedStates: list(r.changedStates || r.states), conflicts: list(r.conflicts), report: typeof r.report === 'string' ? r.report : null, date: r.date || null, sha256: r.sha256 || null, file: r.file || r.page || null };
}

// Presence and pulse 9.10.
export function liveInitials(name) {
 const parts = String(name || '').trim().split(/[\s._-]+/).filter(Boolean);
 if (!parts.length) return '?';
 return (parts.length === 1 ? parts[0].slice(0, 2) : parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
export function livePresenceByScreen(presence, me = '') {
 const out = new Map();
 for (const p of liveList(presence, 'presence')) {
  if (!p || !p.name || !p.screen || p.name === me) continue;
  if (!out.has(p.screen)) out.set(p.screen, []);
  if (!out.get(p.screen).some(x => x.name === p.name)) out.get(p.screen).push({ name: p.name, state: p.state || null, initials: liveInitials(p.name) });
 }
 return out;
}
// Kinds whose revision moved between two pulses. The first pulse changes nothing.
export function livePulseChanges(prev, next) {
 if (!prev || !next) return [];
 const a = prev.revisions || {}, b = next.revisions || {};
 const out = [];
 for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[k] !== b[k]) out.push(k);
 if (!out.length && prev.revision !== next.revision && next.revision != null) out.push('all');
 return out;
}

// Layers 9.12: the element tree, filtered by a text, with the ancestors of each match kept.
export function liveLayerRows(nodes, query = '') {
 const list = liveList(nodes, 'nodes').filter(n => n && (n.id || n.path)).map((n, i) => ({ i, id: n.id || '', path: n.path || '', component: n.component || '', index: Number.isInteger(n.index) ? n.index : null, depth: Math.max(0, n.depth | 0), inserted: n.inserted || null, rect: n.rect || null }));
 const q = query.trim().toLowerCase();
 if (!q) return list;
 const keep = new Set();
 list.forEach((n, i) => {
  if (!(n.id + ' ' + n.component + ' ' + n.path).toLowerCase().includes(q)) return;
  keep.add(i);
  let d = n.depth;
  for (let j = i - 1; j >= 0 && d > 0; j--) if (list[j].depth < d) { keep.add(j); d = list[j].depth; }
 });
 return list.filter((n, i) => keep.has(i));
}
