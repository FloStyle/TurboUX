// Browser driver, static server and harness. The browser tests skip when no Edge or Chrome is installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { startServer, resolveUnder } from '../../tux/lib/static-server.mjs';
import { launch, BROWSERS } from '../../tux/lib/cdp.mjs';
import { harnessSource } from '../../tux/lib/golden-capture.mjs';
import { decodePng } from '../../tux/lib/golden-png.mjs';

const hasBrowser = BROWSERS.some(b => existsSync(b));

test('static server: no-cache, MIME, range, 404 and no path escape', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tux-srv-'));
  mkdirSync(join(root, 'sub'));
  writeFileSync(join(root, 'index.html'), '<p>hi</p>');
  writeFileSync(join(root, 'sub', 'a&b.txt'), '0123456789');
  const s = await startServer({ root, port: 0 });
  try {
    let r = await fetch(s.url);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('cache-control'), /no-store/);
    assert.match(r.headers.get('content-type'), /text\/html/);
    r = await fetch(s.url + 'sub/a%26b.txt', { headers: { Range: 'bytes=2-4' } });
    assert.equal(r.status, 206);
    assert.equal(await r.text(), '234');
    assert.equal((await fetch(s.url + 'nope.css')).status, 404);
    assert.equal(resolveUnder(root, '/../../etc/passwd'), null);
    assert.equal(resolveUnder(root, '/%2e%2e/x'), null);
  } finally { await s.close(); rmSync(root, { recursive: true, force: true }); }
});

function pidAlive(pid) {
  try {
    const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8' });
    return out.includes(String(pid));
  } catch { return false; }
}

test('browser: goto, eval, errors, screenshot, harness clock and close by PID', { skip: !hasBrowser, timeout: 90000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'tux-cdp-'));
  writeFileSync(join(root, 'p.html'), `<!doctype html><html><body style="margin:0">
<div id="S" style="width:200px;height:100px;background:rgb(10,20,30);position:relative"><span id="t">x</span><canvas id="c" width="20" height="20"></canvas></div>
<script>
let st = { n: 0, at: Date.now(), r: Math.random() };
setTimeout(() => { st.n = 1; document.getElementById('t').textContent = 'timer'; }, 1000);
const c = document.getElementById('c').getContext('2d'); c.fillStyle = 'red'; c.fillRect(0, 0, 5, 5);
console.error('expected test error');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function seq() { await sleep(100); st.seq = 1; await sleep(100); st.seq = 2; await sleep(100); st.seq = 3; }
</script></body></html>`);
  const srv = await startServer({ root, port: 0 });
  let b;
  try {
    b = await launch({ width: 400, height: 300, port: 0 });
    assert.ok(b.pid > 0);
    const page = await b.newPage({ width: 400, height: 300 });
    await page.addInitScript(harnessSource({ clock: '2026-12-01T12:00:00Z', seed: 7 }));
    await page.goto(srv.url + 'p.html', { ready: "typeof st === 'object'" });
    // Script-scoped let is visible to eval.
    assert.equal(await page.eval('st.n'), 0);
    assert.equal(await page.eval('st.at'), Date.parse('2026-12-01T12:00:00Z'));
    const r1 = await page.eval('st.r');
    // The timer fires only when the virtual clock moves.
    await page.eval('__tux.advance(999)');
    assert.equal(await page.eval('st.n'), 0);
    await page.eval('__tux.advance(1)');
    assert.equal(await page.eval('st.n'), 1);
    assert.equal(await page.eval('Date.now() - st.at'), 1000);
    // An await chain on timers moves through all its steps in one advance (microtasks run between callbacks).
    await page.eval('seq(); __tux.advance(250)');
    assert.equal(await page.eval('st.seq'), 2);
    await page.eval('__tux.advance(50)');
    assert.equal(await page.eval('st.seq'), 3);
    // eval awaits a promise and throws on a page exception.
    assert.equal(await page.eval('new Promise(r => __tux.real.setTimeout(() => r(42), 10))'), 42);
    await assert.rejects(page.eval('nope.x'), /page exception/);
    assert.ok(page.errors.some(e => /expected test error/.test(e.text)));
    // Geometry and ink.
    const g = await page.eval("__tux.measure({stage:'#S', designWidth:200, designHeight:100})");
    const span = g.elements.find(e => e.tag === 'span');
    assert.equal(span.text, 'timer');
    assert.equal(g.elements.find(e => e.tag === 'canvas').ink, true);
    // Screenshot of a clip.
    const png = decodePng(await page.screenshot({ clip: { x: 0, y: 0, width: 200, height: 100 } }));
    assert.equal(png.width, 200);
    assert.deepEqual([...png.data.subarray(png.data.length - 4)], [10, 20, 30, 255]);
    // Same seed on reload: same random value (the harness resets on each navigation).
    await page.goto(srv.url + 'p.html', { ready: "typeof st === 'object'" });
    assert.equal(await page.eval('st.r'), r1);
    await page.close();
  } finally {
    const pid = b && b.pid;
    if (b) await b.close();
    await srv.close();
    rmSync(root, { recursive: true, force: true });
    if (pid) assert.equal(pidAlive(pid), false, 'browser process stopped');
  }
});
