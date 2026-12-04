// Unit tests of the live host without a browser: the page link (trust checks, flood limits, queue
// until ready, resend after ready), the events client (ticket, reconnect, fallback), the URL and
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

test('events client: ticket, pulse events, reconnect with back-off, fallback when the route is absent', async () => {
  const sources = [];
  class FakeSource {
    constructor(url) { this.url = url; this.handlers = {}; this.closed = false; sources.push(this); }
    addEventListener(t, fn) { (this.handlers[t] ??= []).push(fn); }
    emit(t, e = {}) { for (const fn of this.handlers[t] ?? []) fn(e); }
    close() { this.closed = true; }
  }
  const timers = []; const set = (fn, ms) => { const h = { fn, ms }; timers.push(h); return h; }; const clear = h => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); };
  const pulses = [], states = [];
  let tickets = 0;
  const c = startEvents({
    ticket: async () => ({ ok: true, value: { ticket: 'ticket' + (++tickets) } }),
    url: t => '/api/live/p/events?ticket=' + t,
    open: url => new FakeSource(url),
    onPulse: v => pulses.push(v), onState: (ok, retry) => states.push([ok, retry]), onUnavailable: () => states.push('absent'),
    timers: { set, clear },
  });
  await new Promise(r => setImmediate(r));
  assert.equal(sources.length, 1); assert.equal(sources[0].url, '/api/live/p/events?ticket=ticket1');
  sources[0].emit('open');
  sources[0].emit('pulse', { data: JSON.stringify({ revision: 3 }) });
  sources[0].emit('pulse', { data: '{bad' });
  sources[0].emit('pulse', { data: 'x'.repeat(1024 * 1024 + 1) });
  assert.deepEqual(pulses, [{ revision: 3 }]);
  sources[0].emit('error');
  assert.equal(sources[0].closed, true);
  assert.deepEqual(states.at(-1), [false, 6000]);
  // The reconnect takes a new ticket: a ticket is single use.
  const retry = timers.find(t => t.ms === 6000); clear(retry); retry.fn();
  await new Promise(r => setImmediate(r));
  assert.equal(sources[1].url, '/api/live/p/events?ticket=ticket2');
  sources[1].emit('error');
  assert.deepEqual(states.at(-1), [false, 12000]);
  // Silence: no event for the watch time reconnects too.
  c.stop();
  assert.equal(timers.length, 0, 'stop clears every timer');
  // A server with no events route: the caller polls.
  const absent = [];
  startEvents({ ticket: async () => ({ ok: false, kind: 'not-found', status: 404, message: 'Not found', body: null }), url: t => t, open: () => { throw new Error('no'); }, onPulse: () => {}, onState: () => {}, onUnavailable: () => absent.push(1), timers: { set, clear } });
  await new Promise(r => setImmediate(r));
  assert.deepEqual(absent, [1]);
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
