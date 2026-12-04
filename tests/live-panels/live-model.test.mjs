// node --test tests/live-panels/
// Pure logic of the live panels (typed/live/model.ts), on the demo project and small fixtures.
// Every input goes through the guard of its view first, as in the panels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as M from '../../typed/live/model.ts';
import * as G from '../../typed/live/guards.ts';
import { createLiveClient } from '../../typed/live/api.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOL = resolve(HERE, '..', '..');
// The project checks run on the demo project of the repository, and also on a private project when
// TURBOUX_PRIVATE_PROJECT names one. The lint findings are computed for the test, not read from a stored run.
const PROJECTS = [['demo', join(TOOL, 'examples', 'live-demo')]];
if (process.env.TURBOUX_PRIVATE_PROJECT) PROJECTS.push(['private', resolve(process.env.TURBOUX_PRIVATE_PROJECT)]);
const json = f => JSON.parse(readFileSync(f, 'utf8'));

const flow = { groups: [{ id: 'g1', title: 'Group one' }], screens: [
 { id: 'a', title: 'Screen A', group: 'g1', pattern: 'list', default: 'a.main', states: ['a.main', 'a.alt'] },
 { id: 'b', title: 'Screen B', group: 'g1', pattern: ['tabs', 'ribbon'], default: 'b.main', states: ['b.main'] },
 { id: 'c', title: 'Screen C', group: 'g2', states: ['c.main'] }] };
const summaryRaw = { screens: flow.screens.map(s => ({ id: s.id, title: s.title, group: s.group, pattern: s.pattern, states: s.states.map(x => ({ id: x, title: x.toUpperCase() })), defaultState: s.default, evidence: 'E1', game: null })) };
const summary = G.summary(summaryRaw);
const flowV = G.flow(flow);

test('index maps states to screens, keeps flow order and adds unknown groups', () => {
 const ix = M.liveIndex(summary, flowV);
 assert.equal(ix.screens.length, 3);
 assert.equal(ix.stateScreen.get('a.alt'), 'a');
 assert.deepEqual(ix.byId.get('b').pattern, ['tabs', 'ribbon']);
 assert.equal(ix.groupTitle('g2'), 'G2');
 assert.equal(ix.byId.get('a').states[1].title, 'A.ALT');
 // Without a summary the flow alone is enough.
 assert.equal(M.liveIndex(null, flowV).byId.get('a').defaultState, 'a.main');
});

test('tracker rows take the tracker file over the summary, answers count in game / missing / review', () => {
 const ix = M.liveIndex(summary, flowV);
 const tracker = { revision: 4, screens: { a: { evidence: 'E2', game: 'in-progress', issues: [{ id: 'x', state: 'open', text: 't' }, { id: 'y', state: 'fixed', text: 'u' }] }, b: { game: 'none-known' } } };
 const rows = M.liveTrackerRows(ix, G.tracker(tracker));
 assert.equal(rows[0].evidence, 'E2');
 assert.equal(rows[0].openIssues, 1);
 const prov = M.liveProvenanceRows(G.provenance({ assets: [{ match: 'img/**', provenance: 'unknown' }], elements: [{ selector: '.x', provenance: 'ai-placeholder' }, { selector: '.y', provenance: 'game' }] }), new Map([['asset:img/**', ['a', 'b']]]));
 const ans = M.liveTrackerAnswers(rows, prov);
 assert.equal(ans.inGame.count, 1);
 assert.equal(ans.missing.count, 2, 'none-known and no value both count as missing');
 assert.equal(ans.review.count, 2);
 assert.equal(ans.review.ai, 1);
 assert.deepEqual([...ans.review.screens].sort(), ['a', 'b']);
 assert.equal(ans.evidence.E1, 2);
 assert.equal(M.liveFilterRows(rows, { filter: 'issues' }).length, 1);
 assert.equal(M.liveFilterRows(rows, { filter: 'all', query: 'screen b' }).length, 1);
});

test('tracker patch has only the changed fields', () => {
 const before = { evidence: 'E1', game: 'none-known', native: ['A'], notes: 'n', issues: [] };
 assert.deepEqual(M.liveTrackerPatch(before, structuredClone(before)), {});
 const draft = { ...structuredClone(before), evidence: 'E2', native: ['A', 'B'] };
 assert.deepEqual(M.liveTrackerPatch(before, draft), { evidence: 'E2', native: ['A', 'B'] });
 assert.deepEqual(M.liveSplitList('A, B\n\nC '), ['A', 'B', 'C']);
 assert.equal(M.liveNextIssueId([{ id: 'set-01' }], 'settings.audio'), 'settings-aud-02');
});

test('lint groups by screen through the state, files apart, filters keep the totals', () => {
 const ix = M.liveIndex(summary, flowV);
 const lint = { date: 'd', summary: [{ id: 'r1', describe: 'Rule one' }], findings: [
  { rule: 'r1', severity: 'error', state: 'a.alt', message: 'm1', status: 'accepted' },
  { rule: 'r1', severity: 'warning', state: 'b.main', message: 'm2' },
  { rule: 'r2', severity: 'info', file: 'styles/x.css', message: 'm3', status: 'accepted' },
  { rule: 'r2', severity: 'info', screen: 'state:zzz', message: 'm4', status: 'accepted' }] };
 const all = M.liveLintGroups(G.lint(lint), ix);
 assert.deepEqual(all.total, { error: 1, warning: 1, info: 2, fresh: 1 });
 assert.deepEqual(all.groups.map(g => g.id), ['a', 'b', '#files', '#other']);
 assert.equal(all.rules.find(r => r.rule === 'r1').describe, 'Rule one');
 const only = M.liveLintGroups(G.lint(lint), ix, { rule: 'r1', fresh: true });
 assert.deepEqual(only.groups.map(g => g.id), ['b']);
 assert.equal(only.total.error, 1, 'totals ignore the filter');
 assert.equal(M.liveLintGroups(null, ix).count, 0);
});

test('comments find their screen by field, ID map, then state key', () => {
 const ix = M.liveIndex(summary, flowV);
 const maps = G.ids({ files: { 'b.json': { screen: 'b', elements: [{ id: 'b.card[*].title', selector: '.t' }] }, '_shared.json': { screen: '_shared', elements: [{ id: 'shared.x' }] } } });
 assert.equal(maps.length, 2);
 const ids = M.liveIdScreens(maps);
 const fb = { comments: [
  { id: 1, elementId: 'b.card[2].title', stateKey: 'x/y', text: 't', status: 'open' },
  { id: 2, elementId: 'k', stateKey: 'home/a', text: 't', status: 'open' },
  { id: 3, elementId: 'k', stateKey: 'q', screen: 'c', text: 't', status: 'done' },
  { id: 4, elementId: 'k', stateKey: 'nothing', text: 't' }] };
 const fbv = G.feedback(fb);
 const open = M.liveCommentGroups(fbv, ix, ids);
 assert.deepEqual(open.counts, { open: 3, total: 4 });
 assert.deepEqual(open.groups.map(g => g.id), ['a', 'b', '#none']);
 assert.equal(M.liveCommentGroups(fbv, ix, ids, { open: false, screen: 'c' }).groups[0].comments[0].id, '3');
 assert.equal(M.liveCommentGroups(fbv, ix, ids, { open: false, element: 'b.card[7].title' }).groups[0].comments.length, 1);
 assert.equal(M.liveFindId(maps, 'b.card[1].title').screen, 'b');
});

test('overrides: pending count and a readable change', () => {
 const ix = M.liveIndex(summary, flowV);
 const { rows, pending } = M.liveOverrideRows(G.overrides({ revision: 2, overrides: [
  { id: 'o2', target: { path: 'div>span' }, screen: 'b', css: { color: '#fff' }, text: 'Hello', status: 'pending' },
  { id: 'o1', target: { id: 'a.title' }, screen: 'a', css: { translate: '0px 4px' }, status: 'done' }] }), ix);
 assert.equal(pending, 1);
 assert.deepEqual(rows.map(r => r.id), ['o1', 'o2']);
 assert.equal(M.liveDescribeOverride(rows[1]), 'color #fff; text "Hello"');
 assert.equal(M.liveDescribeOverride({ css: {} }), 'No change');
});

test('contract diff names added, removed and changed elements', () => {
 const a = { states: [{ id: 's1' }], elements: [{ id: 'e1', states: { s1: [{ rect: [0, 0, 10, 10], text: 'A', visible: true, style: { color: 'red' } }] } }, { id: 'gone', states: {} }] };
 const b = { states: [{ id: 's1' }, { id: 's2' }], elements: [{ id: 'e1', states: { s1: [{ rect: [0, 2, 10, 10], text: 'A', visible: true, style: { color: 'blue' } }] } }, { id: 'new', states: {} }] };
 const d = M.liveContractDiff(G.contract(a), G.contract(b));
 assert.deepEqual(d.added, ['new']);
 assert.deepEqual(d.removed, ['gone']);
 assert.deepEqual(d.statesAdded, ['s2']);
 assert.deepEqual(d.changed[0].fields.map(f => f.field), ['rect', 'color']);
 assert.equal(M.liveContractDiff(G.contract(a), G.contract(a)).same, true);
});

test('element provenance finds the rule from the message, else proposes a selector rule', () => {
 const rows = M.liveProvenanceRows(G.provenance({ assets: [{ match: 'img/play/**', provenance: 'game', hint: 'h' }], elements: [] }));
 const p = M.liveElementProvenance(G.selected({ element: { provenance: { provenance: 'game', match: 'img/play/**' } } }).element, rows);
 assert.equal(p.rule.match, 'img/play/**');
 assert.deepEqual(p.target, { match: 'img/play/**' });
 const q = M.liveElementProvenance(G.selected({ element: { path: 'div>img' } }).element, rows);
 assert.equal(q.value, 'unknown');
 assert.deepEqual(q.target, { selector: 'div>img' });
});

test('job links: export goes to share, reports to the report route', () => {
 assert.deepEqual(M.liveJobLink('export', G.jobResult({ file: 'out/full.html' })), { href: null, share: 'out/full.html', label: 'full.html' });
 assert.equal(M.liveJobLink('lint', G.jobResult({})).report, 'lint');
 assert.equal(M.liveJobLink('freeze', G.jobResult({ screen: 'x' })), null);
 assert.deepEqual(G.logLines('a\nb'), ['a', 'b']);
});

test('api sends the key, maps 409 to conflict and reads text packs', async () => {
 const calls = [];
 const fake = async (url, init = {}) => {
  calls.push({ url, init });
  const reply = (status, body, type = 'application/json') => ({ ok: status < 400, status, headers: { get: () => type }, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  if (url.endsWith('/api/session')) return reply(200, { key: 'K' });
  if (url.includes('/tracker')) return reply(409, { error: 'stale' });
  if (url.includes('pack=1')) return reply(200, '# pack', 'text/markdown');
  return reply(200, { ok: 1 });
 };
 const api = createLiveClient({ fetchImpl: fake });
 const s = await api.summary('p.x');
 assert.equal(s.ok, false, 'an answer that is not a summary is refused at the boundary');
 assert.equal(s.kind, 'server');
 assert.equal(calls[1].init.headers['X-TurboUX-Key'], 'K');
 const w = await api.saveTracker('p.x', { expectedRevision: 1, screen: 's', patch: {} });
 assert.deepEqual([w.ok, w.kind, w.status, w.message], [false, 'conflict', 409, 'stale']);
 assert.deepEqual(await api.pack('p.x', 'play', 1), { ok: true, value: '# pack' });
 assert.equal(api.thumbUrl('p.x', 's.1'), '/live/p.x/thumb/s.1.png?w=384');
 assert.equal(api.shareUrl('p', 'a/b c.html'), '/live/p/share/a/b%20c.html');
});

test('typed sources: ASCII, no closing script, no raw HTML sink, no any', () => {
 const dir = join(TOOL, 'typed', 'live');
 const files = readdirSync(dir, { recursive: true }).filter(f => /\.(ts|tsx|css)$/.test(f));
 assert.ok(files.length >= 15);
 for (const f of files) {
  const src = readFileSync(join(dir, f), 'utf8');
  assert.ok(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(src), f + ' is printable ASCII');
  assert.ok(!/<\/script/i.test(src), f + ' has no closing script');
  assert.ok(!/dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(src), f + ' writes no raw HTML');
  assert.ok(!/(:|<|\bas)\s*any\b/.test(src), f + ' has no any');
 }
});

for (const [label, PROJ] of PROJECTS) test(`project (${label}): every lint finding of a mapped state lands on a screen`, { skip: !existsSync(join(PROJ, 'golden', 'index.json')) && 'no golden set' }, async () => {
 const { lintProject } = await import('../../tux/lib/lint-engine.mjs');
 const f = json(join(PROJ, 'flow.json'));
 const ix = M.liveIndex(null, G.flow(f));
 assert.equal(ix.screens.length, f.screens.length);
 const lint = await lintProject({ projectDir: PROJ, goldenDir: join(PROJ, 'golden') });
 const doc = { findings: lint.findings, summary: lint.summary };
 assert.ok(doc.findings.length > 0, 'the project has lint findings to place');
 const res = M.liveLintGroups(G.lint({ findings: doc.findings, summary: doc.summary }), ix);
 const placed = res.groups.filter(g => g.screen).reduce((a, g) => a + g.findings.length, 0);
 // A finding lands on a screen by its screen field (id.coverage), else through its state.
 const mapped = doc.findings.filter(x => (x.screen && ix.byId.has(x.screen)) || (x.state && ix.stateScreen.has(x.state))).length;
 assert.ok(doc.findings.some(x => x.state && ix.stateScreen.has(x.state)), 'state findings exist');
 assert.equal(placed, mapped);
 const rows = M.liveTrackerRows(ix, G.tracker(json(join(PROJ, 'tracker', 'status.json'))));
 const ans = M.liveTrackerAnswers(rows, M.liveProvenanceRows(G.provenance(json(join(PROJ, 'provenance.json')))));
 assert.equal(ans.inGame.count + ans.missing.count, f.screens.length);
});
