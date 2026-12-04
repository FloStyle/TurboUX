// node --test tests/live-panels/
// Pure logic of the section 9 panels: overrides status, lint decisions, provenance coverage, tokens,
// components, bindings, spec, intake, sync, pulse and layers. Inputs go through their guard first.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../typed/live/model.ts';
import * as G from '../../typed/live/guards.ts';
import { createLiveClient } from '../../typed/live/api.ts';

const flow = { groups: [{ id: 'g', title: 'G' }], screens: [
 { id: 'a', title: 'A', group: 'g', default: 'a.1', states: ['a.1', 'a.2'] },
 { id: 'b', title: 'B', group: 'g', default: 'b.1', states: ['b.1'] }] };
const ix = M.liveIndex(null, G.flow(flow));

test('overrides group by status in flow order; a status change keeps the record and drops view fields', () => {
 const doc = G.overrides({ records: [{ id: '1', screen: 'b', status: 'pending', target: { id: 'x' } }, { id: '2', screen: 'a', status: 'proposed', target: { id: 'y' } }, { id: '3', screen: 'a', target: { id: 'z' } }, { id: '4', screen: 'a', status: 'applied', target: { id: 'w' } }] });
 const g = M.liveOverrideGroups(doc, ix);
 assert.deepEqual(g.groups.map(x => x.status), ['proposed', 'pending', 'requested', 'rejected', 'other']);
 assert.deepEqual(g.groups[1].rows.map(r => r.id), ['3', '1']);
 assert.equal(g.counts.pending, 2);
 const row = g.groups[1].rows[0];
 assert.deepEqual(M.liveStatusChanges([row], 'requested', 'do it'), [{ id: '3', status: 'requested', note: 'do it' }]);
 assert.deepEqual(M.liveStatusChanges([row], 'pending'), [{ id: '3', status: 'pending' }]);
 assert.equal(M.liveOverrideReason({ reason: 'r' }), 'r');
 assert.equal(G.overrides({ records: [{ id: 'o', statusNote: 'n', target: {} }] }).records[0].reason, 'n', 'the older field name reads as the reason');
 assert.match(M.liveDescribeOverride({ op: 'insert', component: 'tag', index: 0, css: {}, text: { label: 'NEW' }, offToken: true }), /^insert tag at 0; label "NEW"; off token$/);
});

test('lint decisions: finding key wins over the group key; the owner list groups double navigation per screen', () => {
 const lint = G.lint({ findings: [
  { rule: 'nav.single-tabs', severity: 'error', state: 'a.1', key: 'nav.single-tabs|a.1', message: 'm' },
  { rule: 'nav.single-tabs', severity: 'error', state: 'a.2', key: 'nav.single-tabs|a.2', message: 'm' },
  { rule: 'nav.single-tabs', severity: 'error', state: 'b.1', key: 'nav.single-tabs|b.1', message: 'm' },
  { rule: 'grid.block-on-grid', severity: 'warning', state: 'b.1', key: 'g|b.1', message: 'm' }] });
 const dec = G.decisions({ decisions: { 'nav.single-tabs|a.1': { decision: 'fix', owner: 'F', reason: 'r' }, 'nav.single-tabs|b': { decision: 'exception', owner: 'F', reason: 'r' } } });
 assert.equal(M.liveDecisionOf(dec, lint.findings[0], 'a').decision, 'fix');
 assert.equal(M.liveDecisionOf(dec, lint.findings[0], 'a').scope, 'finding');
 assert.equal(M.liveDecisionOf(dec, lint.findings[2], 'b').scope, 'group');
 assert.equal(M.liveDecisionOf(dec, lint.findings[1], 'a'), null);
 assert.equal(M.liveDecisionOf(null, G.finding({ ...lint.findings[1], decision: 'wontfix' })).decision, 'wontfix');
 const must = M.liveMustDecide(lint, ix, dec);
 assert.deepEqual(must.groups.map(g => [g.screen, g.findings.length, g.open]), [['a', 2, 1], ['b', 1, 0]]);
 assert.equal(must.open, 1);
 const undecided = M.liveLintGroups(lint, ix, { keep: (f, s) => !M.liveDecisionOf(dec, f, s) });
 assert.equal(undecided.groups.reduce((n, g) => n + g.findings.length, 0), 2);
 assert.equal(M.liveGroupKey('r', 's'), 'r|s');
});

test('provenance coverage: folders, filters and the count of files with no rule', () => {
 assert.equal(M.liveProvFolder('img/mm/*.svg'), 'img/mm');
 assert.equal(M.liveProvFolder('img/play/**'), 'img/play');
 assert.equal(M.liveProvFolder('embedded/a.png'), 'embedded');
 assert.equal(M.liveProvFolder('*.png'), '');
 const rows = M.liveProvenanceRows(G.provenance({ assets: [{ match: 'img/mm/*.svg', provenance: 'game' }, { match: 'img/mm/x/*.png', provenance: 'unknown' }, { match: 'video/*.mp4', provenance: 'ai-placeholder' }], elements: [{ selector: '.a', provenance: 'unknown' }] }), new Map([['element:.a', ['b']]]));
 assert.deepEqual(M.liveProvFolders(rows).map(f => f.folder), ['img/mm', 'img/mm/x', 'video']);
 assert.equal(M.liveProvFilter(rows, { folder: 'img/mm' }).length, 2);
 assert.equal(M.liveProvFilter(rows, { value: 'review' }).length, 3);
 assert.equal(M.liveProvFilter(rows, { screen: 'b' }).length, 1);
 assert.equal(M.liveProvFilter(rows, { query: 'MP4' }).length, 1);
 const lint = G.lint({ findings: [{ rule: 'asset.provenance', key: 'asset.provenance|none|embedded/a.png', file: 'embedded/a.png' }, { rule: 'asset.provenance', key: 'asset.provenance|unknown|x' }] });
 assert.deepEqual(M.liveNoRuleCount(G.provenance({}), lint), { count: 1, files: ['embedded/a.png'] });
 assert.equal(M.liveNoRuleCount(G.provenance({ coverage: { noRule: 7 } }), lint).count, 7);
 assert.equal(M.liveNoRuleCount(G.provenance({}), null).count, null);
});

test('tokens: groups by use, value match of a style, rename rules', () => {
 const doc = G.tokens({ groups: { color: [{ name: 'color.a.1', value: '#E8E8E8', uses: 3 }, { name: 'color.a.2', value: '#141414', uses: 9 }], fontSize: [{ name: 'size.24', value: '24px', uses: 1 }], extra: [{ name: 'x.y', value: '1', uses: 0 }] } });
 const g = M.liveTokenGroups(doc);
 assert.deepEqual(g.map(x => x.group), ['color', 'fontSize', 'extra']);
 assert.equal(g[0].tokens[0].name, 'color.a.2');
 assert.equal(M.liveNormValue('color', 'rgb(232, 232, 232)'), '#e8e8e8');
 assert.equal(M.liveNormValue('color', 'rgba(0, 0, 0, 0.5)'), '#00000080');
 assert.equal(M.liveNormValue('color', '#FFF'), '#ffffff');
 assert.equal(M.liveTokenOf(doc, 'backgroundColor', 'rgb(232, 232, 232)').name, 'color.a.1');
 assert.equal(M.liveTokenOf(doc, 'color', 'rgb(1, 2, 3)').off, true);
 assert.equal(M.liveTokenOf(doc, 'font-size', '24px').name, 'size.24');
 assert.equal(M.liveTokenOf(doc, 'opacity', '1'), null);
 assert.equal(M.liveTokenOf(doc, 'color', 'x', 'color.brand').name, 'color.brand');
 assert.equal(M.liveTokenRenameError(doc, 'color.a.1', 'color.a.2'), 'Another token has this name.');
 assert.ok(M.liveTokenRenameError(doc, 'color.a.1', 'Bad Name'));
 assert.equal(M.liveTokenRenameError(doc, 'color.a.1', 'color.brand.1'), null);
});

test('components: mapped first, instance counts per screen in flow order', () => {
 const res = M.liveComponentRows(G.components({ components: [{ id: 'c1', status: 'candidate', instances: { a: 9 } }, { id: 'm1', title: 'Card', status: 'mapped', instances: { b: 2, a: 1, z: 0 } }] }), ix);
 assert.deepEqual(res.rows.map(r => r.id), ['m1', 'c1']);
 assert.deepEqual(res.rows[0].screens.map(s => s.screen), ['a', 'b']);
 assert.equal(res.rows[0].total, 3);
 assert.equal(res.candidate, 1);
});

test('bindings: old string form, resolution by name, coverage and missing names', () => {
 const doc = G.bindings({ screens: { a: '/Game/UI/WBP_A', b: { widget: 'WBP_B', class: 'UB' } }, elements: { 'x.one': { widget: 'One', verdict: 'REUSE' }, 'x.row[*]': { widget: 'Row', verdict: 'maybe' } },
  resolution: { screens: { a: { widget: { status: 'found', path: 'Content/UI/WBP_A.uasset' } }, b: { widget: { status: 'ambiguous', candidates: [{ name: 'WBP_B', path: 'p1' }, { name: 'WBP_B', path: 'p2' }] }, class: { status: 'missing' } } }, native: { DT_X: { status: 'missing', screen: 'a' } } } });
 assert.equal(M.liveBindingScreen(doc, 'a').widget, '/Game/UI/WBP_A');
 assert.equal(M.liveBindingScreen(doc, 'c').bound, false);
 assert.equal(M.liveBindingElement(doc, 'x.row[3]').widget, 'Row');
 assert.equal(M.liveBindingElement(doc, 'x.row[3]').verdict, null);
 assert.equal(M.liveBindingStatus(doc, 'screens', 'b', 'widget').candidates.length, 2);
 assert.equal(M.liveBindingStatus(doc, 'screens', 'a', 'class'), null);
 const missing = M.liveMissingNames(doc);
 assert.deepEqual(missing.map(m => m.name).sort(), ['DT_X', 'UB', 'WBP_B']);
 const results = G.indexHits({ assets: [{ name: 'WBP_B', path: 'Content/A/WBP_B.uasset' }, { name: 'WBP_B', path: 'Content/B/WBP_B.uasset' }, { name: 'WBP_BX', path: 'q' }], classes: [{ name: 'UB', file: 'B.h', line: 3 }] });
 assert.equal(results.length, 4); assert.equal(results[3].kind, 'class');
 assert.equal(M.liveResolveName('WBP_B', results).status, 'ambiguous');
 assert.equal(M.liveResolveName('Content/B/WBP_B.uasset', results).status, 'found');
 assert.equal(M.liveResolveName('UB', results).path, 'B.h');
 assert.equal(M.liveResolveName('Nope', results).status, 'missing');
 assert.equal(M.liveResolveName('', results).status, 'empty');
 const maps = G.ids([{ screen: 'a', elements: [{ id: 'x.one' }, { id: 'x.row[*]' }, { id: 'x.two' }] }, { screen: '_shared', elements: [{ id: 's' }] }]);
 assert.deepEqual(M.liveBindingCoverage(maps, doc).get('a'), { total: 3, bound: 2 });
 assert.equal(M.liveBindingCoverage(maps, doc).has('_shared'), false);
 // The service shape: resolved.<scope>.<key>.<field>, coverage per screen, inner widget names.
 const svc = G.bindings({ elements: { e: { widget: 'Inner', class: 'UB' } }, resolved: { elements: { e: { class: { status: 'found', path: 'B.h' } } }, missing: [{ scope: 'native', key: 'a', field: 'native', name: 'WBP_N', status: 'missing' }], native: { a: [{ name: 'WBP_N', status: 'missing' }] } }, coverage: { a: { ids: 4, bound: 1 }, b: { ids: 0, bound: 0 } } });
 assert.equal(M.liveBindingStatus(svc, 'elements', 'e', 'class').status, 'found');
 assert.equal(M.liveBindingStatus(svc, 'elements', 'e', 'widget'), null);
 assert.ok(M.liveHasResolution(svc));
 assert.deepEqual(M.liveMissingNames(svc).map(m => m.name), ['WBP_N']);
 assert.deepEqual([...M.liveBindingCoverage([], svc)], [['a', { total: 4, bound: 1 }]]);
 assert.equal(M.liveBindingStatus(G.bindings({ resolved: { screens: { a: { widget: { status: 'no-index' } } } } }), 'screens', 'a', 'widget').status, 'no-index');
 assert.deepEqual(M.liveBindingBody('elements', 'e', { widget: ' W ', class: '', verdict: null, note: 'n' }), { elements: { e: { widget: 'W', note: 'n' } } });
 assert.deepEqual(M.liveBindingBody('screens', 'a', null), { screens: { a: null } });
});

test('spec: measured intents stay out of the body; intake, sync and concept readers', () => {
 const spec = G.spec({ revision: 2, data: [{ field: 'f' }, { field: ' ' }], intents: [{ id: 'm', source: 'measured' }, { id: 'a', label: 'A' }, { id: '', label: '' }], focus: { onOpen: 'x' }, dependencies: ['d'], reviewer: 'r' });
 assert.equal(spec.revision, 2);
 const body = M.liveSpecBody(M.liveSpecDraft(spec));
 assert.deepEqual(body.intents.map(i => [i.id, i.source]), [['m', 'measured'], ['a', 'authored']]);
 assert.deepEqual(M.liveSpecBody(M.liveSpecDraft(G.spec({ intents: [{ label: 'Go Back' }, { label: 'Go Back' }] }))).intents.map(i => i.id), ['go-back', 'go-back-2']);
 // A measured intent keeps all its states: freeze measures over every state in which the screen is
 // visible, and the service accepts those (integration pass, mismatch 3).
 assert.deepEqual(M.liveSpecBody(M.liveSpecDraft(G.spec({ intents: [{ id: 'm', source: 'measured', states: ['a.1', 'x.9'] }] }))).intents[0].states, ['a.1', 'x.9']);
 assert.equal(body.data.length, 1);
 assert.equal(body.focus.onOpen, 'x');
 assert.equal(body.focus.afterBack, null, 'an empty focus field is sent as null');
 assert.equal(M.liveSpecDraft(null).data.length, 0);
 assert.equal(M.liveSafeName('Shop V2!.html'), 'shop-v2-html');
 assert.equal(M.liveSafeName('***', 'x'), 'x');
 assert.match(M.liveNewId('concept', new Date('2026-12-04T00:00:00Z'), () => 0.5), /^concept-20261204-[0-9a-z]{3}$/);
 const rows = M.liveIntakeRows(G.intake({ intake: [{ name: 'a', date: '2026-01-01' }, { name: 'b', date: '2026-02-01', report: { date: 'd' } }] }));
 assert.deepEqual(rows.map(r => [r.name, r.checked]), [['b', true], ['a', false]]);
 assert.deepEqual(M.liveIntakeSummary({ date: 'd', checks: { grid: { count: 2, items: ['x'] }, fonts: { ok: true }, raw: ['a', 'b'] } }).map(c => [c.check, c.count]), [['grid', 2], ['fonts', 0], ['raw', 2]]);
 const sync = M.liveSyncResult(G.jobResult({ changedModules: [{ file: 'm.js' }], states: ['s'], conflicts: 'none' }));
 assert.deepEqual([sync.changedModules, sync.changedStates, sync.conflicts], [['m.js'], ['s'], []]);
 const concepts = M.liveConceptRows(G.concepts({ screens: { a: { concepts: [{ id: 'c', screen: 'a', date: '1' }] } } }), 'a');
 assert.equal(concepts[0].status, 'open');
});

test('pulse: changed kinds, presence per screen without me, layer filter keeps ancestors', () => {
 const P = v => G.pulse(v);
 assert.deepEqual(M.livePulseChanges(null, P({ revisions: { a: 1 } })), []);
 assert.deepEqual(M.livePulseChanges(P({ revisions: { a: 1, b: 2 } }), P({ revisions: { a: 1, b: 3, c: 1 } })), ['b', 'c']);
 assert.deepEqual(M.livePulseChanges(P({ revision: 1 }), P({ revision: 2 })), ['all']);
 const p = M.livePresenceByScreen(P({ presence: [{ name: 'Ana Lee', screen: 'a' }, { name: 'Me', screen: 'a' }, { name: 'Ana Lee', screen: 'a' }, { name: 'X', screen: null }] }).presence, 'Me');
 assert.deepEqual(p.get('a').map(x => x.initials), ['AL']);
 assert.equal(M.liveInitials('flo'), 'FL');
 const nodes = G.treeNodes({ nodes: [{ id: 'root', depth: 0 }, { id: 'a', depth: 1 }, { id: 'a.b', depth: 2, component: 'card' }, { id: 'c', depth: 1 }] });
 assert.deepEqual(M.liveLayerRows(nodes, 'card').map(n => n.id), ['root', 'a', 'a.b']);
 assert.equal(M.liveLayerRows(nodes).length, 4);
});

test('api: section 9 routes, raw upload with its content type, static links', async () => {
 const calls = [];
 const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ revision: 1 }) }; };
 const api = createLiveClient({ key: 'K', fetchImpl });
 await api.unrealIndex('p', 'WBP A');
 await api.saveDecisions('p', { expectedRevision: 1, set: {} });
 await api.uploadConcept('p', 's 1', 'c1', 'BYTES', 'image/png');
 await api.spec('p', 'play');
 assert.equal(calls[0].url, '/api/live/p/unreal-index?query=WBP%20A');
 assert.equal(calls[1].init.method, 'POST');
 assert.equal(calls[2].url, '/api/live/p/concepts/s%201/c1/image');
 assert.equal(calls[2].init.method, 'PUT');
 assert.equal(calls[2].init.headers['Content-Type'], 'image/png');
 assert.equal(calls[2].init.body, 'BYTES');
 assert.equal(calls[3].url, '/api/live/p/spec/play');
 assert.equal(api.staticUrl('p', 'intake', 'shop-v2'), '/live/p/intake/shop-v2/');
 assert.equal(api.staticUrl('p', 'template', 'card.x.html'), '/live/p/template/card.x.html');
 assert.deepEqual(M.liveJobLink('publish-page', G.jobResult({ file: 'out/Page.html', sha256: 'x' })), { href: null, page: 'Page.html', label: 'Page.html' });
 assert.deepEqual(M.liveJobLink('kit', G.jobResult({ kit: '/live/p/kit/p.kit.html' })), { href: '/live/p/kit/p.kit.html', kit: 'p.kit.html', label: 'p.kit.html' });
});
