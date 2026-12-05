// End-to-end check of the live updates of the host in the real application, in headless Edge or
// Chrome through tux/lib/cdp.mjs. It runs against one server:
//   --server rust: the Rust host binary (the events stream, crates/turboux-live/src/events.rs);
//   --server node: the Node reference server (no stream: the host polls the pulse).
// The script copies examples/live-demo to a temporary folder and serves the copy, then writes a
// comment through the API and checks that the application sees the change.
//   node tests/live-host/events-e2e.mjs --server rust --bin <turboui-host binary> --port 4710 --cdp 4711
//   node tests/live-host/events-e2e.mjs --server node --port 4712 --cdp 4713
// Prints one PASS or FAIL line per check. Exit code 1 when a check fails.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from '../../tux/lib/cdp.mjs';
import { arg, sleep } from '../live-panels/browser-helpers.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const KIND = arg('server', 'rust');
const PORT = Number(arg('port', 4710));
const CDP = Number(arg('cdp', 4711));
const BIN = arg('bin', join(ROOT, 'rust-host', 'target', 'debug', process.platform === 'win32' ? 'turboui-host.exe' : 'turboui-host'));
const BASE = 'http://127.0.0.1:' + PORT;
if (KIND !== 'rust' && KIND !== 'node') throw new Error('--server must be rust or node');
if (KIND === 'rust' && !existsSync(BIN)) throw new Error('no host binary at ' + BIN + ': build rust-host first');

const TEMP = mkdtempSync(join(tmpdir(), 'live-events-e2e-'));
const DATA = join(TEMP, 'data');
const PROJECT = join(TEMP, 'live-demo');
cpSync(join(ROOT, 'examples', 'live-demo'), PROJECT, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + '[' + KIND + '] ' + name + (detail ? ' -- ' + String(detail).slice(0, 300) : '')); };

// ---------- server ----------
let server = null;
async function startServer() {
  const env = { ...process.env, TURBOUI_DATA_ROOT: DATA, TURBOUI_APP_ROOT: ROOT, TURBOUX_LIVE_PROJECTS: '', TURBOUI_LIVE_PROJECTS: '' };
  const [cmd, args, ready] = KIND === 'rust'
    ? [BIN, ['--port', String(PORT), '--project', PROJECT, '--no-demo'], /TurboUX Rust http/]
    : [process.execPath, ['server/app.js', '--port', String(PORT), '--project', PROJECT], /TurboUX http/];
  server = spawn(cmd, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = '';
  server.log = () => log;
  server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
  const t0 = Date.now();
  while (!ready.test(log)) {
    if (server.exitCode !== null || Date.now() - t0 > 60000) throw new Error('server did not start: ' + log.slice(-1500));
    await sleep(100);
  }
}
async function stopServer() {
  if (!server) return;
  const p = server; server = null;
  const gone = new Promise(r => p.once('exit', r));
  p.kill();
  await Promise.race([gone, sleep(5000)]);
}

// Records what the application receives on its event streams, before the application scripts run.
const SSE_HOOK = `(() => {
  const E = window.EventSource; if (!E) return;
  const log = window.__sse = { opened: [], events: [] };
  window.EventSource = class extends E {
    constructor(url, o) {
      super(url, o);
      log.opened.push(String(url).replace(/ticket=[^&]+/, 'ticket=*'));
      for (const n of ['hello', 'revision', 'presence', 'job', 'drop']) this.addEventListener(n, e => log.events.push({ name: n, at: Date.now(), data: String(e.data).slice(0, 400) }));
      this.addEventListener('error', () => log.events.push({ name: 'error', at: Date.now() }));
    }
  };
})();`;

async function run() {
  const browser = await launch({ width: 1600, height: 900, port: CDP });
  let page = null;
  try {
    page = await browser.newPage({ width: 1600, height: 900 });
    // Requests of the live routes, with the time they started.
    const reqs = [];
    page.on((m, p) => { if (m === 'Network.requestWillBeSent' && /\/api\/live\//.test(p.request.url)) reqs.push({ at: Date.now(), method: p.request.method, path: p.request.url.replace(/^.*\/api\/live\//, '').replace(/ticket=[^&]+/, 'ticket=*') }); });
    const statuses = [];
    page.on((m, p) => { if (m === 'Network.responseReceived' && /\/api\/live\//.test(p.response.url)) statuses.push(p.response.status + ' ' + p.response.url.replace(/^.*\/api\/live\//, '').replace(/ticket=[^&]+/, 'ticket=*')); });
    await page.addInitScript(SSE_HOOK + `;try { localStorage.setItem('turboux.user', 'Events Check'); } catch {}`);
    await page.goto(BASE + '/', { ready: 'document.body.dataset.live === "true" && document.querySelectorAll("section.screen-frame.is-live").length > 0', timeout: 40000 });
    const js = (code, o) => page.eval(`(async () => { ${code} })()`, o);
    const until = async (code, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(code)) return true; await sleep(100); } return false; };
    const api = (path, body) => js(`const k = (await (await fetch('/api/session')).json()).key; const r = await fetch('/api/live/' + ${JSON.stringify(path)}, { method: ${body ? "'POST'" : "'GET'"}, headers: { 'X-TurboUX-Key': k, 'Content-Type': 'application/json' }, body: ${body ? 'JSON.stringify(' + JSON.stringify(body) + ')' : 'undefined'} }); return { status: r.status, body: await r.json().catch(() => null) };`);

    const frames = await js(`return document.querySelectorAll('section.screen-frame.is-live').length`);
    check('the application opens the demo project with its frames', frames === 6, frames + ' frames');
    const list = await api('projects');
    const pid = list.body?.[0]?.id;
    const caps = list.body?.[0]?.capabilities ?? [];
    check(KIND === 'rust' ? 'the project list names the capability events' : 'the project list does not name the capability events', caps.includes('events') === (KIND === 'rust'), caps.join(','));

    const comment = { action: 'add', author: 'Events Check', comment: { elementId: 'menu.title', screen: 'menu', stateKey: 'menu.main', text: 'events e2e ' + Date.now() } };
    if (KIND === 'rust') {
      check('the host opens the stream with the ticket', await until(`return (window.__sse?.opened ?? []).some(u => u.endsWith('/api/live/${pid}/events?ticket=*'))`, 10000), JSON.stringify(await js(`return window.__sse?.opened`)));
      check('the host takes a ticket with POST /events/ticket', reqs.some(r => r.method === 'POST' && r.path === pid + '/events/ticket'), reqs.filter(r => /events/.test(r.path)).map(r => r.method + ' ' + r.path).join(', '));
      check('the stream confirms with hello', await until(`return (window.__sse?.events ?? []).some(e => e.name === 'hello')`, 10000), JSON.stringify(await js(`return window.__sse?.events`)));
      // Idle: no polling of the pulse while the stream works.
      const idleFrom = Date.now();
      await sleep(7000);
      const idlePulses = reqs.filter(r => r.at >= idleFrom && r.path === pid + '/pulse').length;
      check('no pulse polling while the stream is idle (7 s)', idlePulses === 0, idlePulses + ' pulse reads');
      const writeAt = Date.now();
      const w = await api(pid + '/feedback', comment);
      check('a comment write through the API succeeds', w.status === 200, w.status + ' ' + JSON.stringify(w.body).slice(0, 200));
      const got = await until(`return (window.__sse?.events ?? []).some(e => e.name === 'revision' && e.at >= ${writeAt} && JSON.parse(e.data).kind === 'feedback')`, 8000);
      check('the browser receives a revision of kind feedback over the stream', got, JSON.stringify(await js(`return (window.__sse?.events ?? []).filter(e => e.at >= ${writeAt})`)));
      await sleep(1500);
      const after = reqs.filter(r => r.at >= writeAt);
      const pulses = after.filter(r => r.path === pid + '/pulse').length;
      check('the revision makes the host read the pulse (debounced, one or two reads)', pulses >= 1 && pulses <= 2, pulses + ' pulse reads: ' + after.map(r => r.method + ' ' + r.path).join(', '));
      check('the changed pulse makes the host refresh the screen facts', after.some(r => r.method === 'GET' && r.path === pid + '/summary'), after.map(r => r.path).join(', '));
      check('no stream error and no drop', !(await js(`return (window.__sse?.events ?? []).some(e => e.name === 'error' || e.name === 'drop')`)));
    } else {
      check('the host opens no event stream', await js(`return (window.__sse?.opened ?? []).length === 0`), JSON.stringify(await js(`return window.__sse?.opened`)));
      const idleFrom = Date.now();
      await sleep(7000);
      const idlePulses = reqs.filter(r => r.at >= idleFrom && r.path === pid + '/pulse').length;
      check('the host polls the pulse (7 s)', idlePulses >= 2, idlePulses + ' pulse reads');
      const writeAt = Date.now();
      const w = await api(pid + '/feedback', comment);
      check('a comment write through the API succeeds', w.status === 200, w.status + ' ' + JSON.stringify(w.body).slice(0, 200));
      const t0 = Date.now();
      while (Date.now() - t0 < 8000 && !reqs.some(r => r.at >= writeAt && r.method === 'GET' && r.path === pid + '/summary')) await sleep(100);
      check('the next pulse makes the host refresh the screen facts', reqs.some(r => r.at >= writeAt && r.method === 'GET' && r.path === pid + '/summary'), reqs.filter(r => r.at >= writeAt).map(r => r.path).join(', '));
    }
    const bad = statuses.filter(s => /^5/.test(s));
    check('no server error on the live routes', !bad.length, bad.join(', '));
    const errs = page.errors.filter(e => e.type !== 'log' || /\/api\/live\//.test(e.url ?? ''));
    check('no console error', !errs.length, JSON.stringify(errs).slice(0, 600));
  } finally { await page?.close().catch(() => null); await browser.close(); }
}

try {
  await startServer();
  await run();
} catch (error) { check('the run completes', false, (error.stack ?? error.message) + (server ? ' / ' + server.log().slice(-800) : '')); }
finally {
  await stopServer();
  try { rmSync(TEMP, { recursive: true, force: true }); } catch { /* the server may hold a file for a moment */ }
}
console.log('[' + KIND + '] ' + results.filter(r => r.ok).length + ' of ' + results.length + ' checks pass');
process.exitCode = results.every(r => r.ok) ? 0 : 1;
