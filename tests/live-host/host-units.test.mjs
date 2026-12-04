// Unit tests of the live host without a browser: the page link (trust checks, flood limits, queue
// until ready, resend after ready), the events client (ticket, events, drop, fallback), the feed
// (stream or pulse), the URL and
// link checks, the canvas document. protocol.ts imports the page runtime, whose imports have no file
// extension: esbuild bundles it for node first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import * as ids from '../../typed/live/host/ids.ts';
import { startEvents } from '../../typed/live/host/events.ts';
import { startFeed } from '../../typed/live/host/project.ts';
import { createLiveClient } from '../../typed/live/api.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
async function bundled(entry) {
  const dir = mkdtempSync(join(tmpdir(), 'live-host-test-'));
  try {
    const out = join(dir, 'm.mjs');
    await build({ entryPoints: [join(ROOT, entry)], bundle: true, format: 'esm', platform: 'neutral', outfile: out, logLevel: 'silent', loader: { '.css': 'text' } });
    return await import(pathToFileURL(out).href);
  } finally { setTimeout(() => rmSync(dir, { recursive: true, force: true }), 100); }
}
const P = await bundled('typed/live/host/protocol.ts');

const ORIGIN = 'http://app.test';
function fakeLink(options = {}) {
  const frameWindow = { sent: [], postMessage(m, origin) { this.sent.push([m, origin]); } };
  let listener = null, tasks = [];
  const link = new P.PageLink({
    target: () => frameWindow, origin: ORIGIN,
    listen: fn => { listener = fn; return () => { listener = null; }; },
    schedule: fn => { tasks.push(fn); return () => { tasks = tasks.filter(t => t !== fn); }; },
    now: () => options.now?.() ?? 0,
    ...options,
  });
  return {
    link, frameWindow,
    send: (data, from = {}) => listener?.({ origin: from.origin ?? ORIGIN, source: 'source' in from ? from.source : frameWindow, data }),
    flush: () => { const t = tasks; tasks = []; for (const fn of t) fn(); },
    pending: () => tasks.length,
    listening: () => listener !== null,
  };
}
const ready = { tux: 'ready', project: 'p', build: null, ok: true, embed: true, entering: null, stage: null };
const state = (n) => ({ tux: 'state', key: 'k' + n, screen: 'menu', state: 'menu.main', via: 'key' });

test('page link: only this frame on this origin, then the runtime parser', () => {
  const f = fakeLink();
  const got = [];
  f.link.on('state', m => got.push(m.key));
  f.send(state(1), { origin: 'http://evil.test' });
  f.send(state(2), { source: {} });
  f.send(state(3), { source: null });
  f.send({ tux: 'state', key: 5, screen: 'menu', state: null, via: 'key' });
  f.send({ tux: 'nope' });
  f.send('text');
  f.send(state(4));
  f.flush();
  assert.deepEqual(got, ['k4']);
  const s = f.link.stats();
  assert.equal(s.refused, 3);
  // The malformed state waited in the state slot: the valid one replaced it (coalesced).
  assert.equal(s.invalid, 2);
});

test('page link: messages wait for ready, the latest per kind; resend comes first after each ready', () => {
  let resends = 0;
  const f = fakeLink({ resend: () => { resends++; return [{ tux: 'mode', inspect: true }, { tux: 'user', name: 'Ann' }]; } });
  f.link.post({ tux: 'mode', edit: true });
  f.link.post({ tux: 'layout', scale: 0.5 });
  f.link.post({ tux: 'layout', scale: 0.6 });
  f.link.post({ tux: 'insert', component: 'card', at: null });
  f.link.post({ tux: 'insert', component: 'tag', at: [1, 2] });
  assert.equal(f.frameWindow.sent.length, 0);
  assert.equal(f.link.queued().outgoing, 4);
  f.send(ready); f.flush();
  assert.deepEqual(f.frameWindow.sent.map(([m]) => m.tux + (m.scale ?? m.component ?? m.name ?? (m.inspect ? ':inspect' : ''))), ['mode:inspect', 'userAnn', 'layout0.6', 'insertcard', 'inserttag']);
  assert.ok(f.frameWindow.sent.every(([, o]) => o === ORIGIN));
  // The page reloads (state entry): it must say ready again; the resend repeats.
  f.link.reset();
  f.link.post({ tux: 'select', id: 'a' });
  assert.equal(f.frameWindow.sent.length, 5);
  f.send(ready); f.flush();
  assert.equal(resends, 2);
  assert.deepEqual(f.frameWindow.sent.slice(5).map(([m]) => m.tux), ['mode', 'user', 'select']);
});

test('page link: a flood of messages stays bounded and coalesced', () => {
  let clock = 0;
  const f = fakeLink({ now: () => clock });
  let states = 0, changed = 0, trees = 0;
  f.link.on('state', () => states++);
  f.link.on('changed', () => changed++);
  f.link.on('tree', () => trees++);
  const t0 = process.hrtime.bigint();
  const big = { tux: 'tree', nodes: Array.from({ length: 5000 }, (_, i) => ({ id: 'n' + i, index: null, path: null, component: null, rect: [0, 0, 1, 1], depth: 1, inserted: null })), screen: 'menu', state: 'menu.main', key: 'k' };
  for (let i = 0; i < 100000; i++) {
    if (i % 1000 === 0) clock += 100;
    f.send(i % 3 === 0 ? state(i) : i % 3 === 1 ? big : { tux: 'changed', what: i % 2 ? 'overrides' : 'feedback' });
    assert.ok(f.link.queued().incoming <= P.LINK_LIMITS.incoming);
  }
  assert.equal(f.pending(), 1, 'one flush task, not one per message');
  f.flush();
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  // 100 000 messages in 10 s of page time: at most 300 per second are kept, then coalesced.
  assert.equal(states, 1); assert.equal(trees, 1); assert.equal(changed, 2);
  const s = f.link.stats();
  assert.equal(s.received, 100000);
  assert.ok(s.dropped >= 100000 - 3000, 'dropped ' + s.dropped);
  assert.ok(ms < 3000, 'took ' + ms + ' ms');
});

test('page link: a handler that throws does not stop the others; dispose drops everything', () => {
  const errors = [];
  const f = fakeLink({ onError: e => errors.push(e) });
  let got = 0;
  f.link.on('leave', () => { throw new Error('bad'); });
  f.link.on('leave', () => got++);
  f.send({ tux: 'leave' }); f.flush();
  assert.equal(got, 1); assert.equal(errors.length, 1);
  f.link.post({ tux: 'user', name: 'a' });
  f.send({ tux: 'leave' });
  f.link.dispose();
  assert.equal(f.listening(), false);
  assert.equal(f.pending(), 0);
  assert.deepEqual(f.link.queued(), { incoming: 0, outgoing: 0 });
  f.link.post({ tux: 'user', name: 'b' });
  assert.equal(f.frameWindow.sent.length, 0);
});

test('URLs: built from checked IDs with URL; links only under the expected same-origin prefixes', () => {
  const place = { origin: 'http://127.0.0.1:4451' };
  assert.equal(ids.projectId('live-demo'), 'live-demo');
  for (const bad of ['Live', '../x', 'a/b', 'a..b', '', 'a b', 'a?x=1', 'a#b', null, 7]) assert.equal(ids.projectId(bad), null, String(bad));
  for (const bad of ['../x', 'a/b', 'x"y', 'a?b']) assert.equal(ids.stateId(bad), null, bad);
  assert.equal(ids.playUrl(place, ids.projectId('live-demo'), ids.stateId('menu.main')), '/live/live-demo/play/?tux-embed=1&tux-state=menu.main');
  assert.equal(ids.playUrl(place, ids.projectId('live-demo'), null), '/live/live-demo/play/?tux-embed=1');
  assert.equal(ids.intakeUrl(place, ids.projectId('p'), ids.itemName('page-1')), '/live/p/intake/page-1/');
  assert.equal(ids.eventsUrl(place, ids.projectId('p'), 'abc_DEF-123'), '/api/live/p/events?ticket=abc_DEF-123');
  assert.equal(ids.conceptUrl(place, ids.projectId('p'), ids.screenId('menu'), 'c1', 'image.png'), '/live/p/concept/menu/c1/image.png');
  assert.equal(ids.conceptUrl(place, ids.projectId('p'), ids.screenId('menu'), '../c1', 'image.png'), null);
  assert.equal(ids.conceptUrl(place, ids.projectId('p'), ids.screenId('menu'), 'c1', '../x.png'), null);
  const share = [ids.liveFilesPrefix(ids.projectId('p'), 'share')];
  assert.equal(ids.safePath(place, '/live/p/share/out.html', share), '/live/p/share/out.html');
  assert.equal(ids.safePath(place, 'http://127.0.0.1:4451/live/p/share/out.html?x=1', share), '/live/p/share/out.html?x=1');
  for (const bad of ['http://evil.test/live/p/share/x', '//evil.test/live/p/share/x', 'javascript:alert(1)', '/live/p/share/../../api/x', '/live/p/share/%2e%2e/x', '/live/q/share/x', '/api/live/p/x', '/live/p/share\\x', 'data:text/html,x', null, 7, ''])
    assert.equal(ids.safePath(place, bad, share), null, String(bad));
  assert.equal(ids.fileName('../a b/c.json'), '_a_b_c.json'.replace(/^_/, '_'));
  assert.ok(!ids.fileName('..\\x').includes('\\'));
});

// ---------- events client (Rust live service: crates/turboux-live/src/events.rs) ----------
class FakeSource {
  constructor(url, list) { this.url = url; this.handlers = {}; this.closed = false; list.push(this); }
  addEventListener(t, fn) { (this.handlers[t] ??= []).push(fn); }
  emit(t, data) { for (const fn of this.handlers[t] ?? []) fn(data === undefined ? {} : { data: typeof data === 'string' ? data : JSON.stringify(data) }); }
  close() { this.closed = true; }
}
function fakeTimers() {
  const list = [];
  return { list, set: (fn, ms) => { const h = { fn, ms }; list.push(h); return h; }, clear: h => { const i = list.indexOf(h); if (i >= 0) list.splice(i, 1); } };
}
const settle = () => new Promise(r => setImmediate(r));
const PLACE = { origin: 'http://127.0.0.1:4700' };
const HELLO = { revision: 4, revisions: { feedback: 1, overrides: 3 }, presence: [{ name: 'Ann', screen: 'menu', state: 'menu.default', seen: 'now' }], job: null, lastJob: null };
function eventsHarness(ticket) {
  const sources = [], log = [], timers = fakeTimers();
  let tickets = 0;
  const client = startEvents({
    ticket: ticket ?? (async () => ({ ok: true, value: { ticket: 't-' + String(++tickets).padStart(8, '0') } })),
    url: t => ids.eventsUrl(PLACE, ids.projectId('p'), t),
    open: url => new FakeSource(url, sources),
    onHello: p => log.push(['hello', p]), onChange: c => log.push([c.name, c.value]),
    onState: (ok, retry) => log.push(['state', ok, retry]), onUnavailable: () => log.push(['absent']),
    timers,
  });
  return { client, sources, log, timers };
}

test('events client: the ticket route of the API is POST /events/ticket with an empty body', async () => {
  const calls = [];
  const answer = body => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => body });
  const api = createLiveClient({ key: 'K', fetchImpl: async (url, init) => { calls.push([url, init.method, init.body]); return answer({ ticket: 't-0123456789abcdef', expiresIn: 60000, url: '/api/live/p/events?ticket=t-0123456789abcdef' }); } });
  const r = await api.eventsTicket('p');
  assert.deepEqual(r, { ok: true, value: { ticket: 't-0123456789abcdef' } });
  assert.deepEqual(calls, [['/api/live/p/events/ticket', 'POST', '{}']]);
  // A ticket outside the allowed characters is a server failure, not a URL part.
  const bad = createLiveClient({ key: 'K', fetchImpl: async () => answer({ ticket: 'a b&c=d' }) });
  assert.equal((await bad.eventsTicket('p')).ok, false);
});

test('events client: hello confirms the stream; revision, presence and job reach the host', async () => {
  const h = eventsHarness();
  await settle();
  assert.equal(h.sources.length, 1);
  assert.equal(h.sources[0].url, '/api/live/p/events?ticket=t-00000001');
  assert.equal(h.client.connected, false, 'no hello yet');
  h.sources[0].emit('hello', HELLO);
  assert.equal(h.client.connected, true);
  assert.deepEqual(h.log.shift(), ['state', true, 0]);
  const [name, pulse] = h.log.shift();
  assert.equal(name, 'hello');
  assert.deepEqual(pulse.revisions, { feedback: 1, overrides: 3 });
  assert.equal(pulse.presence[0].name, 'Ann');
  h.sources[0].emit('revision', { kind: 'feedback', revision: 5, revisions: { feedback: 2, overrides: 3 }, op: 'feedback.add', actor: 'Ann' });
  h.sources[0].emit('revision', { kind: 'disk', revision: 6, revisions: { feedback: 2, overrides: 4 } });
  h.sources[0].emit('presence', { presence: [{ name: 'Bob', screen: null, state: null, seen: 'now' }] });
  h.sources[0].emit('job', { jobId: 'j1', type: 'lint', status: 'running', started: '2026-01-01T00:00:00Z', finished: null });
  h.sources[0].emit('job', { jobId: 'j1', type: 'lint', status: 'done', started: '2026-01-01T00:00:00Z', finished: '2026-01-01T00:00:01Z' });
  assert.deepEqual(h.log.map(e => e[0]), ['revision', 'revision', 'presence', 'job', 'job']);
  assert.deepEqual(h.log[0][1], { kind: 'feedback', revision: 5, revisions: { feedback: 2, overrides: 3 } });
  assert.equal(h.log[1][1].kind, 'disk');
  assert.equal(h.log[2][1].presence[0].name, 'Bob');
  assert.deepEqual(h.log[4][1], { jobId: 'j1', type: 'lint', status: 'done', started: '2026-01-01T00:00:00Z', finished: '2026-01-01T00:00:01Z' });
  assert.equal(h.timers.list.length, 0, 'an idle confirmed stream has no timer: the heartbeat comments are invisible');
  h.client.stop();
  assert.equal(h.sources[0].closed, true);
});

test('events client: a malformed payload is ignored', async () => {
  const h = eventsHarness();
  await settle();
  const s = h.sources[0];
  s.emit('hello', '{bad');
  s.emit('hello', { revision: 1 });
  assert.equal(h.client.connected, false, 'a hello without revisions does not confirm');
  s.emit('hello', HELLO);
  h.log.length = 0;
  const bad = [['revision', '{bad'], ['revision', { revision: 3 }], ['revision', []], ['presence', { presence: 'x' }], ['presence', null],
    ['job', { status: 'done' }], ['job', { jobId: 'j', status: 'odd' }], ['revision', 'x'.repeat(1024 * 1024 + 1)], ['drop', '{bad'], ['drop', { missed: 3 }]];
  for (const [t, d] of bad) s.emit(t, d);
  assert.deepEqual(h.log, []);
  assert.equal(s.closed, false, 'a malformed drop does not end the stream');
  h.client.stop();
});

test('events client: drop then reconnect with a new ticket and back-off; hello resets the back-off', async () => {
  const h = eventsHarness();
  await settle();
  h.sources[0].emit('hello', HELLO);
  h.log.length = 0;
  h.sources[0].emit('drop', { reason: 'slow client', missed: 12 });
  assert.equal(h.sources[0].closed, true);
  assert.deepEqual(h.log, [['state', false, 6000]]);
  // Events of the closed source are not read.
  h.sources[0].emit('revision', { kind: 'feedback', revision: 9, revisions: {} });
  assert.equal(h.log.length, 1);
  const retry = h.timers.list.find(t => t.ms === 6000); h.timers.clear(retry); retry.fn();
  await settle();
  assert.equal(h.sources.length, 2);
  assert.equal(h.sources[1].url, '/api/live/p/events?ticket=t-00000002', 'a ticket is single use');
  h.sources[1].emit('error');
  assert.deepEqual(h.log.at(-1), ['state', false, 12000], 'the delay doubles');
  const retry2 = h.timers.list.find(t => t.ms === 12000); h.timers.clear(retry2); retry2.fn();
  await settle();
  h.sources[2].emit('hello', HELLO);
  assert.deepEqual(h.log.slice(-2).map(e => e[0]), ['state', 'hello']);
  assert.equal(h.client.failures, 0);
  h.client.stop();
  assert.equal(h.timers.list.length, 0, 'stop clears every timer');
});

test('events client: no events route, or a stream that never says hello, falls back to the caller', async () => {
  const absent = eventsHarness(async () => ({ ok: false, kind: 'not-found', status: 404, message: 'Not found', body: null }));
  await settle();
  assert.deepEqual(absent.log, [['absent']]);
  assert.equal(absent.sources.length, 0);
  // A buffering proxy: the ticket works, the stream opens, no hello comes.
  const mute = eventsHarness();
  await settle();
  for (let i = 0; i < 3; i++) {
    const wait = mute.timers.list.find(t => t.ms === 15000); mute.timers.clear(wait); wait.fn();
    const retry = mute.timers.list.find(t => t.ms !== 15000);
    if (retry) { mute.timers.clear(retry); retry.fn(); await settle(); }
  }
  assert.equal(mute.sources.length, 3);
  assert.deepEqual(mute.log.at(-1), ['absent']);
  assert.ok(mute.sources.every(s => s.closed));
  assert.equal(mute.timers.list.length, 0);
});

// ---------- feed: the stream with the capability, the pulse without it ----------
function fakeScope() {
  const timers = fakeTimers();
  return { timers, timeout: (fn, ms) => timers.set(fn, ms), clear: h => { if (h) timers.clear(h); }, interval: () => null };
}
function fakeApi(over = {}) {
  const calls = [];
  return {
    calls,
    pulse: async () => { calls.push('pulse'); return { ok: true, value: { revision: 7, revisions: { feedback: 2 }, presence: [], job: null } }; },
    projects: async () => { calls.push('projects'); return { ok: true, value: [] }; },
    eventsTicket: async () => { calls.push('ticket'); return { ok: true, value: { ticket: 't-0000000' + calls.length } }; },
    presence: async () => ({ ok: true, value: true }),
    ...over,
  };
}
function feedOf(caps, api, sources) {
  const scope = fakeScope(), pulses = [];
  const feed = startFeed({
    client: api, project: ids.projectId('p'), capabilities: caps, place: PLACE, scope,
    onPulse: (p, real) => pulses.push([p.revision, real]), onServer: () => {}, onMessage: () => {}, refreshKey: async () => {}, presence: () => null,
    openStream: url => new FakeSource(url, sources),
  });
  return { feed, scope, pulses };
}

test('feed: without the capability events the host polls the pulse (Node reference server)', async () => {
  const api = fakeApi(), sources = [];
  const f = feedOf(['pulse', 'presence'], api, sources);
  await settle();
  assert.equal(f.feed.mode(), 'pulse');
  assert.deepEqual(api.calls, ['pulse']);
  assert.equal(sources.length, 0);
  assert.deepEqual(f.pulses, [[7, true]]);
  assert.ok(f.scope.timers.list.some(t => t.ms === 3000), 'the next poll is planned');
  f.feed.stop();
});

test('feed: with the capability events, stream events give one debounced pulse read; no route gives polling', async () => {
  const api = fakeApi(), sources = [];
  const f = feedOf(['pulse', 'presence', 'events'], api, sources);
  await settle();
  assert.equal(f.feed.mode(), 'events');
  assert.deepEqual(api.calls, ['ticket']);
  sources[0].emit('hello', HELLO);
  assert.deepEqual(f.pulses, [[4, true]], 'hello is the first pulse');
  sources[0].emit('revision', { kind: 'feedback', revision: 5, revisions: { feedback: 2 } });
  sources[0].emit('presence', { presence: [] });
  sources[0].emit('job', { jobId: 'j1', type: 'lint', status: 'done', started: '', finished: null });
  const debounce = f.scope.timers.list.filter(t => t.ms === 150);
  assert.equal(debounce.length, 1, 'one read for a burst of events');
  f.scope.timers.clear(debounce[0]); debounce[0].fn();
  await settle();
  assert.deepEqual(api.calls, ['ticket', 'pulse']);
  assert.deepEqual(f.pulses.at(-1), [7, true]);
  f.feed.stop();
  assert.equal(sources[0].closed, true);
  // The stream route is absent after all: the feed polls.
  const api2 = fakeApi({ eventsTicket: async () => ({ ok: false, kind: 'not-found', status: 404, message: 'Not found', body: null }) });
  const g = feedOf(['pulse', 'events'], api2, []);
  await settle(); await settle();
  assert.equal(g.feed.mode(), 'pulse');
  assert.ok(api2.calls.includes('pulse'));
  g.feed.stop();
});

test('the host sources keep the strict rules: no any, no non-null assertion, few casts', () => {
  const dir = join(ROOT, 'typed/live/host');
  let casts = 0;
  for (const f of readdirSync(dir)) {
    const src = readFileSync(join(dir, f), 'utf8').replace(/^import .*$/gm, '').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/\bany\b/.test(src.replace(/'[^'\n]*'/g, "''")), f + ' has no any');
    assert.ok(!/[\w\])]!\s*[.;,)\]]/.test(src.replace(/!==?/g, '')), f + ' has no non-null assertion');
    casts += (src.match(/\bas\s+(?!const\b)[A-Z{(]/g) ?? []).length;
  }
  // The casts are the brand checks of ids.ts (one per kind of ID).
  assert.equal(casts, 5, casts + ' casts');
});
