// node --test tests/live-panels/
// Panel logic changed by the integration pass: layer rows keep the index of a repeated item, an owner
// exception counts as info, intake rows keep their revision, uploads send the expected revision, and a
// spec save keeps the measured states.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../typed/live/model.ts';
import * as G from '../../typed/live/guards.ts';
import { createLiveClient } from '../../typed/live/api.ts';

test('layers: a repeated item keeps its 1-based index; the row key tells the instances apart', () => {
  const rows = M.liveLayerRows(G.treeNodes({ nodes: [{ id: 'tabs', path: '#S>a', depth: 0 }, { id: 'tab[*]', index: 1, path: '#S>a>b:nth-of-type(1)', depth: 1 }, { id: 'tab[*]', index: 2, path: '#S>a>b:nth-of-type(2)', depth: 1 }, { id: null, path: '#S>c', depth: 0 }] }));
  assert.deepEqual(rows.map(r => r.index), [null, 1, 2, null]);
  assert.deepEqual(rows.map(M.liveLayerKey), ['tabs', 'tab[*]#1', 'tab[*]#2', '#S>c']);
});

test('lint: an owner exception is not an error and not new work', () => {
  const ix = M.liveIndex(null, G.flow({ groups: [{ id: 'g', title: 'G' }], screens: [{ id: 'a', title: 'A', group: 'g', default: 'a.1', states: ['a.1'] }] }));
  const doc = G.lint({ findings: [{ rule: 'nav.single-tabs', severity: 'error', state: 'a.1', status: 'exception', key: 'k1' }, { rule: 'nav.single-tabs', severity: 'error', state: 'a.1', status: 'new', key: 'k2' }] });
  const g = M.liveLintGroups(doc, ix);
  assert.deepEqual(g.total, { error: 1, warning: 0, info: 1, fresh: 1 });
});

test('intake rows keep the revision; uploads send author and expected revision in the query', async () => {
  assert.equal(M.liveIntakeRows(G.intake({ intake: [{ name: 'p', revision: 3 }] }))[0].revision, 3);
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ revision: 1 }) }; };
  const api = createLiveClient({ key: 'K', fetchImpl });
  await api.uploadConcept('p', 's', 'c1', 'BYTES', 'image/png', 'Ann Lee', 2);
  await api.uploadIntake('p', 'n', 'HTML', 'Ann', 0);
  await api.uploadIntake('p', 'n', 'HTML');
  assert.equal(calls[0].url, '/api/live/p/concepts/s/c1/image?author=Ann%20Lee&expectedRevision=2');
  assert.equal(calls[1].url, '/api/live/p/intake/n/page?author=Ann&expectedRevision=0');
  assert.equal(calls[2].url, '/api/live/p/intake/n/page');
});

test('spec save keeps every state of a measured intent; sync result carries conflicts', () => {
  const spec = M.liveSpecDraft(G.spec({ intents: [{ id: 'm', source: 'measured', states: ['a.1', 'other.9'] }] }));
  assert.deepEqual(M.liveSpecBody(spec).intents[0].states, ['a.1', 'other.9']);
  assert.deepEqual(M.liveSyncResult(G.jobResult({ conflicts: ['modules/a.js'], changedModules: [], changedStates: [] })).conflicts, ['modules/a.js']);
});

test('intake report of tux intake check: one line per section, findings first', () => {
  const rows = M.liveIntakeSummary({ format: 'turboux-intake', findings: [{ rule: 'fonts', severity: 'warning', message: 'fonts not in the token registry: Arial' }], grid: { edges: 10, on: 4, near: 1, off: 5, nearList: [{ block: 'div.a', edge: 'top', value: 89.4, line: 93, delta: -3.6 }] }, navigation: { axes: [], tabAxes: 2 }, fonts: { notInRegistry: ['Arial'] }, network: { blocked: [], missing: ['/a.png'] }, errors: [] });
  assert.deepEqual(rows.map(r => [r.check, r.count, r.ok]), [['findings', 1, false], ['grid edges', 1, false], ['double navigation', 2, false], ['fonts not in the registry', 1, false], ['network', 1, false], ['page errors', 0, true]]);
  assert.equal(rows[1].items[0], 'div.a top 89.4 line 93 delta -3.6');
});
