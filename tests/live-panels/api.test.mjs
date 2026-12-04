// node --test tests/live-panels/
// The typed client of typed/live/api.ts: failure kinds, the boundary guards, timeouts, and the 401
// key refresh that sends a read again but never a write.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveClient, failureKind } from '../../typed/live/api.ts';
import * as G from '../../typed/live/guards.ts';

const reply = (status, body, type = 'application/json') => ({ ok: status < 400, status, headers: { get: () => type }, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

test('status codes map to one failure kind each', () => {
 assert.deepEqual([409, 429, 401, 403, 404, 405, 501, 413, 400, 415, 500, 502].map(failureKind),
  ['conflict', 'conflict', 'unauthorized', 'unauthorized', 'not-found', 'not-found', 'not-found', 'too-large', 'invalid', 'invalid', 'server', 'server']);
});

test('a network error and a timeout are values, not exceptions', async () => {
 const down = createLiveClient({ key: 'K', fetchImpl: async () => { throw new Error('refused'); } });
 const r = await down.summary('p');
 assert.deepEqual([r.ok, r.kind, r.status], [false, 'network', 0]);
 const slow = createLiveClient({ key: 'K', timeouts: { read: 30 }, fetchImpl: (url, init) => new Promise((_, ko) => init.signal.addEventListener('abort', () => ko(new Error('aborted')))) });
 const t = await slow.tracker('p');
 assert.equal(t.kind, 'network');
 assert.match(t.message, /did not answer in 0 s/);
});

test('a 401 reads the key again: a read is sent again, a write is not', async () => {
 let key = 'old', refreshed = 0;
 const calls = [];
 const fetchImpl = async (url, init) => { calls.push([init.method, init.headers['X-TurboUX-Key']]); return init.headers['X-TurboUX-Key'] === 'new' ? reply(200, { revision: 4, screens: {} }) : reply(401, { error: 'Session authorization required' }); };
 const api = createLiveClient({ key: () => key, refreshKey: async () => { refreshed++; key = 'new'; }, fetchImpl });
 const r = await api.tracker('p');
 assert.equal(r.ok, true);
 assert.equal(r.value.revision, 4);
 assert.deepEqual(calls, [['GET', 'old'], ['GET', 'new']]);
 key = 'old'; calls.length = 0;
 const w = await api.saveTracker('p', { expectedRevision: 4, screen: 's', patch: { notes: 'x' } });
 assert.deepEqual([w.ok, w.kind], [false, 'unauthorized']);
 assert.deepEqual(calls, [['POST', 'old']], 'the write went out once');
 assert.equal(refreshed, 2);
});

test('the session key comes from /api/session once, and again after a 401', async () => {
 let n = 0;
 const fetchImpl = async (url, init) => {
  if (url === '/api/session') { n++; return reply(200, { key: 'K' + n }); }
  return init.headers['X-TurboUX-Key'] === 'K2' || n === 1 && url.includes('flow') ? reply(200, { screens: [] }) : reply(401, {});
 };
 const api = createLiveClient({ fetchImpl });
 assert.equal((await api.flow('p')).ok, true);
 assert.equal((await api.flow('p')).ok, true);
 assert.equal(n, 1, 'one session read for two calls');
 assert.equal((await api.tracker('p')).ok, true);
 assert.equal(n, 2);
});

test('guards: a wrong shape is refused, legacy shapes read as the contract shape', async () => {
 const api = createLiveClient({ key: 'K', fetchImpl: async () => reply(200, [1, 2]) });
 const r = await api.feedback('p');
 assert.equal(r.ok, true, 'a bare list of comments is the older feedback shape');
 assert.deepEqual(r.value.comments, []);
 assert.equal(G.summary([]), null);
 assert.equal(G.flow({ screens: 'x' }), null);
 assert.equal(G.lint(null), null);
 assert.equal(G.lint({ findings: 3 }), undefined);
 const ov = G.overrides({ overrides: [{ id: 'o1', target: { id: 'a' }, css: { color: 1 }, text: { label: 'X' } }, { target: {} }] });
 assert.deepEqual(ov.records.map(x => [x.id, x.status, x.css.color, x.text.label]), [['o1', 'pending', '1', 'X']]);
 const c = G.feedback({ comments: [{ uid: 'u1', text: '<img src=x onerror=alert(1)>', status: 'resolved' }] }).comments[0];
 assert.deepEqual([c.id, c.status, c.text], ['u1', 'done', '<img src=x onerror=alert(1)>']);
 const sel = G.selected({ tux: 'selected', screen: 'm', element: { id: 'e', rect: { x: 1, y: 2, w: 3, h: 4 }, style: { color: { value: 'red', token: 'color.red' }, opacity: '' } } });
 assert.deepEqual([sel.screen, sel.element.rect, sel.element.style, sel.element.tokens], ['m', [1, 2, 3, 4], { color: 'red' }, { color: 'color.red' }]);
 assert.equal(G.treeNodes({ tux: 'tree' }), null);
});

test('static fetches stay under /live/ of the same origin', async () => {
 const calls = [];
 const api = createLiveClient({ key: 'K', fetchImpl: async url => { calls.push(url); return reply(200, { matched: [] }); } });
 assert.equal((await api.staticJson('https://elsewhere.example/x.json')).kind, 'invalid');
 assert.equal((await api.staticJson('/api/live/p/tracker')).kind, 'invalid');
 assert.equal((await api.staticJson('/live/p/concept/a/diff.json')).ok, true);
 assert.deepEqual(calls, ['/live/p/concept/a/diff.json']);
});
