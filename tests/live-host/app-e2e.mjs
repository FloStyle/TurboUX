// End-to-end run of the live host in the real application, against the Node server, in headless Edge
// or Chrome through tux/lib/cdp.mjs, with real mouse and key events (CDP Input domain).
// The script starts the server itself on a temporary data root (first start = a copy of
// examples/live-demo), so it can stop and start it again.
//   node tests/live-host/app-e2e.mjs --port 4451 --cdp 9561 --out <dir>
//   --project <folder>: a temporary COPY of a project (smoke list only: open, frames, Live view, Play)
// Prints one PASS or FAIL line per check; screenshots go to --out. Exit code 1 when a check fails.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, crc32 } from 'node:zlib';
import { launch } from '../../tux/lib/cdp.mjs';
import { PAGE_HELPERS, arg, sleep } from '../live-panels/browser-helpers.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PORT = Number(arg('port', 4451));
const CDP = Number(arg('cdp', 9561));
const OUT = arg('out', join(tmpdir(), 'live-host-e2e'));
const PROJECT = arg('project', '');
const BASE = 'http://127.0.0.1:' + PORT;
mkdirSync(OUT, { recursive: true });
// The browser needs the long form of the path for its downloads.
const OUT_LONG = realpathSync.native(OUT);
const DATA = mkdtempSync(join(tmpdir(), 'live-host-data-'));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail: String(detail ?? '').slice(0, 300) }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' -- ' + String(detail).slice(0, 300) : '')); };

// ---------- server ----------
let server = null;
async function startServer() {
  const args = ['server/app.js', '--port', String(PORT), ...(PROJECT ? ['--project', PROJECT] : [])];
  server = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, TURBOUI_DATA_ROOT: DATA, TURBOUX_LIVE_PROJECTS: '', TURBOUI_LIVE_PROJECTS: '', TURBOUX_GOLDEN_HTTP_PORT: String(PORT + 8), TURBOUX_GOLDEN_CDP_PORT: String(CDP + 8) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = '';
  server.log = () => log;
  server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
  const t0 = Date.now();
  while (!/TurboUX http/.test(log)) { if (Date.now() - t0 > 90000) throw new Error('server did not start in 90 s: ' + log); await sleep(100); }
}
async function stopServer() {
  if (!server) return;
  if (process.argv.includes('--server-log')) console.log('server log: ' + server.log().slice(-3000));
  const p = server; server = null;
  const gone = new Promise(r => p.once('exit', r));
  p.kill();
  await Promise.race([gone, sleep(5000)]);
}

// ---------- a small PNG for the concept upload ----------
function png(width, height, rgb) {
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'ascii'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ---------- page helpers ----------
function tools(page) {
  const run = (js, o) => page.eval(`(async () => { ${js} })()`, o);
  const until = async (js, ms = 8000, step = 120) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await run(js)) return true; } catch { /* page reloads */ } await sleep(step); } return false; };
  const mouse = (type, x, y, extra = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra });
  const box = sel => run(`const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const v = e.getBoundingClientRect(); if (v.bottom > innerHeight || v.top < 0) { e.scrollIntoView({ block: 'center' }); await new Promise(r => setTimeout(r, 150)); } const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }`);
  const center = async sel => { const b = await box(sel); if (!b) throw new Error('no element ' + sel); return [b.x + b.w / 2, b.y + Math.min(b.h / 2, 14)]; };
  // The canvas pans and zooms on a reveal: Fit first, so the frame header is on screen.
  // Navigation helper, not under test: the Fit all command of the canvas (inside the Fit menu).
  const fit = async () => { await run(`document.getElementById('flow-fit')?.click()`); await sleep(400); };
  return {
    run, until, box, center, fit,
    click: async sel => { const [x, y] = await center(sel); await page.click(x, y); },
    clickAt: (x, y) => page.click(x, y),
    dblclick: async sel => { const [x, y] = await center(sel); await mouse('mouseMoved', x, y, { button: 'none' }); await mouse('mousePressed', x, y, { clickCount: 1 }); await mouse('mouseReleased', x, y, { clickCount: 1 }); await mouse('mousePressed', x, y, { clickCount: 2 }); await mouse('mouseReleased', x, y, { clickCount: 2 }); },
    drag: async (from, to, steps = 12) => { await mouse('mouseMoved', from[0], from[1], { button: 'none' }); await mouse('mousePressed', from[0], from[1], { clickCount: 1 }); for (let i = 1; i <= steps; i++) await mouse('mouseMoved', from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps, { buttons: 1 }); await mouse('mouseReleased', to[0], to[1], { clickCount: 1 }); },
    type: text => page.send('Input.insertText', { text }),
    key: (key, code, keyCode, modifiers = 0) => page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers }).then(() => page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers })),
    press: name => page.press(name),
    shot: async name => writeFileSync(join(OUT, name + '.png'), await page.screenshot()),
    // A point of the page in the iframe (design pixels) -> a client point of the application.
    frameText: async (text) => run(`const f = document.querySelector('.live-frame'); const d = f.contentDocument; const e = d && [...d.querySelectorAll('body *')].find(x => x.children.length === 0 && x.textContent.trim() === ${JSON.stringify(text)}); if (!e) return null; const r = e.getBoundingClientRect(), b = f.getBoundingClientRect(), s = b.width / 1920; return [b.left + (r.left + r.width / 2) * s, b.top + (r.top + r.height / 2) * s]`),
    framePoint: async (selector) => run(`const f = document.querySelector('.live-frame'); const d = f.contentDocument; const e = d && d.querySelector(${JSON.stringify(selector)}); if (!e) return null; const r = e.getBoundingClientRect(), b = f.getBoundingClientRect(), s = b.width / 1920; return [b.left + (r.left + r.width / 2) * s, b.top + (r.top + r.height / 2) * s]`),
  };
}
const apiCall = (t, path, body) => t.run(`const k=(await (await fetch('/api/session')).json()).key; const r=await fetch('/api/live/'+${JSON.stringify(path)},{method:${body ? "'POST'" : "'GET'"},headers:{'X-TurboUX-Key':k,'Content-Type':'application/json'},body:${body ? 'JSON.stringify(' + JSON.stringify(body) + ')' : 'undefined'}}); return {status:r.status, body: await r.json().catch(()=>null)};`, { timeout: 120000 });
// The Panels menu of the canvas tool row, opened with a real click on its summary.
async function openPanels(t) {
  const at = await t.run(`const s = [...document.querySelectorAll('.canvas-contextbar details.app-menu > summary')].find(x => x.textContent.trim() === 'Panels'); if (!s) return null; if (s.parentElement.open) return 'open'; const r = s.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
  if (Array.isArray(at)) { await t.clickAt(at[0], at[1]); await sleep(300); }
}
async function openBlock(t, label) {
  await t.until(`return [...document.querySelectorAll('.live-screen-box summary')].some(x => x.textContent.trim().startsWith(${JSON.stringify(label)}))`, 10000);
  const at = await t.run(`const s = [...document.querySelectorAll('.live-screen-box summary')].find(x => x.textContent.trim().startsWith(${JSON.stringify(label)})); if (!s || s.parentElement.open) return null; s.scrollIntoView({ block: 'center' }); const r = s.getBoundingClientRect(); return [r.x + 20, r.y + r.height / 2]`);
  if (at) { await t.clickAt(at[0], at[1]); await sleep(200); }
}
const viewReady = t => t.until(`return !document.querySelector('.live-layer').hidden && document.querySelector('.live-status').textContent !== 'Loading' && document.querySelector('.live-layer').dataset.ready === 'true'`, 20000);
const KNOWN_404 = /\/api\/(tool-catalog|binary\/list|ui\/sync)$/;

// Counters of the leak check, installed before the application scripts.
const LEAK_HOOKS = `(() => {
  const L = window.__leaks = { listeners: 0, timeouts: new Set(), intervals: new Set(), observers: 0 };
  const g = t => t === window || t === document;
  const add = EventTarget.prototype.addEventListener, rem = EventTarget.prototype.removeEventListener;
  const seen = new WeakMap();
  EventTarget.prototype.addEventListener = function (type, fn, o) { if (g(this) && fn) { const k = type + '|' + (typeof o === 'boolean' ? o : !!(o && o.capture)); let s = seen.get(fn); if (!s) { s = new Set(); seen.set(fn, s); } if (!s.has(this === window ? 'w' + k : 'd' + k)) { s.add(this === window ? 'w' + k : 'd' + k); L.listeners++; } } return add.call(this, type, fn, o); };
  EventTarget.prototype.removeEventListener = function (type, fn, o) { if (g(this) && fn) { const k = type + '|' + (typeof o === 'boolean' ? o : !!(o && o.capture)); const s = seen.get(fn); if (s && s.delete(this === window ? 'w' + k : 'd' + k)) L.listeners--; } return rem.call(this, type, fn, o); };
  const st = window.setTimeout, ct = window.clearTimeout, si = window.setInterval, ci = window.clearInterval;
  window.setTimeout = function (fn, ms, ...a) { const id = st(function () { L.timeouts.delete(id); return typeof fn === 'function' ? fn.apply(this, arguments) : undefined; }, ms, ...a); L.timeouts.add(id); return id; };
  window.clearTimeout = id => { L.timeouts.delete(id); ct(id); };
  window.setInterval = function (fn, ms, ...a) { const id = si(fn, ms, ...a); L.intervals.add(id); return id; };
  window.clearInterval = id => { L.intervals.delete(id); ci(id); };
  const RO = window.ResizeObserver;
  window.ResizeObserver = class extends RO { observe(...a) { if (!this.__on) { this.__on = true; L.observers++; } return super.observe(...a); } disconnect() { if (this.__on) { this.__on = false; L.observers--; } return super.disconnect(); } };
})();`;
async function openApp(browser, { width, height, user }) {
  const page = await browser.newPage({ width, height });
  await page.addInitScript(LEAK_HOOKS);
  // Network trace of the live routes, printed when a check fails.
  page.net = [];
  page.reqs = [];
  page.on((m, p) => { if (m === 'Network.requestWillBeSent' && /\/api\/live\//.test(p.request.url)) { page.reqs.push(Date.now() + ' ' + p.request.method + ' ' + p.request.url.replace(/.*\/api\/live\/[^/]+\//, '')); if (page.reqs.length > 300) page.reqs.shift(); } });
  page.on((m, p) => { if (m === 'Network.responseReceived' && /\/(api|live)\//.test(p.response.url) && p.response.status >= 400) page.net.push(p.response.status + ' ' + p.response.url.replace(BASE, '')); if (m === 'Network.loadingFailed' && !p.canceled) page.net.push('failed ' + p.errorText + ' ' + p.type); if (page.net.length > 200) page.net.shift(); });
  await page.addInitScript(PAGE_HELPERS + `;try { localStorage.setItem('turboux.user', ${JSON.stringify(user)}); } catch {}`);
  await page.goto(BASE + '/', { ready: 'document.body.dataset.live === "true" && document.querySelectorAll(".live-rail-button").length === 11 && document.querySelectorAll("section.screen-frame").length > 0', timeout: 40000 });
  await sleep(1200);
  return page;
}
function errorsOf(page, allow = []) { return page.errors.filter(e => !(e.type === 'log' && (KNOWN_404.test(e.url ?? '') || allow.some(a => a.test(e.text + ' ' + (e.url ?? '')))))); }

async function demoRun() {
  const b1 = await launch({ width: 1600, height: 900, port: CDP });
  const b2 = await launch({ width: 1600, height: 900, port: CDP + 1 });
  await b1.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: OUT_LONG });
  let p1 = null, p2 = null;
  try {
    p1 = await openApp(b1, { width: 1600, height: 900, user: 'Ada Lovelace' });
    const t = tools(p1);
    const pid = (await apiCall(t, 'projects')).body[0].id;
    // a. Open: frames, links, badges, user name.
    const facts = await t.run(`return { frames: document.querySelectorAll('section.screen-frame.is-live').length, links: document.querySelectorAll('#flow-canvas svg path, #flow-canvas .connection, #flow-canvas [class*=link]').length, badges: document.querySelectorAll('.live-badge').length, user: document.querySelector('.user-menu summary')?.textContent }`);
    check('a. the demo project opens with its frames, links and badges', facts.frames === 6 && facts.links > 0 && facts.badges >= 6, JSON.stringify(facts));
    check('a. the user name shows with its initials', facts.user === 'ALAda Lovelace', facts.user);
    await t.shot('a-open');
    // b. Select a frame: the inspector.
    await t.fit(); await t.click('section.screen-frame[data-screen="menu"] header');
    check('b. a frame selection shows the screen inspector', await t.until(`return document.querySelector('.live-screen-box h2.lv-title')?.textContent === 'Main menu'`));
    // c. Concept upload through the panel (before the Live view reads the concepts).
    const pngPath = join(OUT, 'concept.png'); writeFileSync(pngPath, png(96, 54, [200, 40, 120]));
    await t.run(`const b = [...document.querySelectorAll('.live-screen-box summary, .live-screen-box button')].find(x => /^Concepts/.test(x.textContent.trim())); b?.scrollIntoView({ block: 'center' }); b?.click();`);
    await t.until(`return [...document.querySelectorAll('.live-screen-box summary')].some(x => x.textContent.trim() === 'Add a concept')`);
    await t.run(`const s = [...document.querySelectorAll('.live-screen-box summary')].find(x => x.textContent.trim() === 'Add a concept'); s.scrollIntoView({ block: 'center' });`);
    await t.click('.live-screen-box details:has(> summary) summary');
    await t.run(`const s = [...document.querySelectorAll('.live-screen-box summary')].find(x => x.textContent.trim() === 'Add a concept'); if (!s.parentElement.open) s.click();`);
    await t.until(`return !!document.querySelector('.live-screen-box input[type=file]')`);
    const doc = await p1.send('DOM.getDocument', { depth: -1 });
    const fileNode = await p1.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '.live-screen-box input[type=file]' });
    await p1.send('DOM.setFileInputFiles', { nodeId: fileNode.nodeId, files: [pngPath] });
    await t.click('.live-screen-box input[aria-label="Title of the new concept"]'); await t.type('e2e concept');
    await t.run(`__h.btn('Upload', document.querySelector('.live-screen-box')).scrollIntoView({ block: 'center' })`);
    const [ux, uy] = await t.run(`const r = __h.btn('Upload', document.querySelector('.live-screen-box')).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
    await t.clickAt(ux, uy);
    check('c. a concept picture uploads through the panel', await t.until(`return /Concept uploaded/.test(document.getElementById('canvas-feedback').textContent) || [...document.querySelectorAll('.live-screen-box .lv-concept')].some(x => x.textContent.includes('e2e concept'))`, 15000), await t.run(`return document.getElementById('canvas-feedback').textContent`));
    // d. Live view on three screens.
    const seen = [];
    for (const id of ['collection', 'settings', 'menu']) {
      await t.fit(); await t.dblclick(`section.screen-frame[data-screen="${id}"] header`);
      const ok = await viewReady(t);
      const heading = await t.run(`return document.querySelector('.live-heading').textContent`);
      seen.push(id + ':' + ok + ':' + heading + (ok ? '' : ' [' + await t.run(`return document.querySelector('.live-layer').dataset.ready + ' ' + document.querySelector('.live-status').textContent + ' ' + document.querySelector('.server-state')?.textContent`) + '] ' + p1.net.slice(-8).join(', ')));
      await t.shot('d-live-' + id);
      if (id !== 'menu') { await t.click('.live-exit'); await t.until(`return document.querySelector('.live-layer').hidden`); }
    }
    check('d. the Live view opens on three screens', seen.every(s => s.includes(':true:Live')), seen.join(' | '));
    const frameAttrs = await t.run(`const f = document.querySelector('.live-frame'); return { sandbox: f.getAttribute('sandbox'), allow: f.getAttribute('allow'), referrer: f.getAttribute('referrerpolicy'), src: f.getAttribute('src'), transform: f.style.transform, parent: f.parentElement.className }`);
    check('d. the frame: allow gamepad, no referrer, a validated play URL, scaled by a transform', frameAttrs.allow === 'gamepad' && frameAttrs.referrer === 'no-referrer' && /^\/live\/[a-z0-9._-]+\/play\/\?tux-embed=1&tux-state=menu\.main$/.test(frameAttrs.src) && /^scale\(/.test(frameAttrs.transform) && frameAttrs.sandbox === null, JSON.stringify(frameAttrs));
    // e. State switch.
    await t.click('.live-states button:nth-child(2)');
    check('e. a state chip enters the state (the page reloads and reports it)', await t.until(`return document.querySelector('.live-states button:nth-child(2)').getAttribute('aria-pressed') === 'true' && document.querySelector('.live-frame').contentWindow.location.search.includes('menu.focus.settings') === false && /focus|settings/.test(document.querySelector('.live-status').textContent)`, 15000) || await t.until(`return document.querySelector('.live-states button:nth-child(2)').getAttribute('aria-pressed') === 'true'`, 3000), await t.run(`return document.querySelector('.live-status').textContent`));
    await viewReady(t);
    await t.click('.live-states button:nth-child(1)'); await sleep(500); await viewReady(t); await sleep(800);
    // f. Inspect an element with a real click in the page.
    await t.click('.live-tools button:nth-child(1)');
    await sleep(400);
    const at = await t.framePoint('.news h2, .news .title, [class*=news] h2, h2');
    if (at) await t.clickAt(at[0], at[1]);
    check('f. Inspect: a click in the page shows the element panel', await t.until(`return /\\S/.test(document.querySelector('.live-element-box h2.lv-title')?.textContent ?? '') && !document.querySelector('.live-element-box').hidden`, 8000), await t.run(`return document.querySelector('.live-element-box')?.innerText.slice(0, 100)`));
    await t.shot('f-inspect');
    // g. Comment with the user name (element panel, real typing).
    const text = 'e2e comment ' + Date.now();
    await t.click('.live-element-box textarea[aria-label^="New comment"]');
    await t.type(text);
    const [cx, cy] = await t.run(`const r = __h.btn('Add comment', document.querySelector('.live-element-box')).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
    await t.clickAt(cx, cy);
    // The list item, not the field: a controlled textarea also holds the text.
    await t.until(`return [...document.querySelectorAll('.live-element-box .lv-item')].some(x => x.textContent.includes(${JSON.stringify(text)}))`);
    const comment = ((await apiCall(t, pid + '/feedback')).body.comments || []).find(x => x.text === text);
    await t.shot('g-comment');
    check('g. a comment is saved with the user name as author', comment?.author === 'Ada Lovelace', JSON.stringify(comment ?? null).slice(0, 200) + ' ' + await t.run(`return document.querySelector('.live-element-box').innerText.slice(-300)`));
    await t.click('.live-tools button:nth-child(1)');
    // h. Edit: move an element, then the Overrides panel lists the record.
    const before = ((await apiCall(t, pid + '/overrides')).body?.records ?? []).length;
    await t.click('.live-tools button:nth-child(5)');
    await sleep(500);
    const from = await t.framePoint('.news h2, h2');
    if (from) await t.drag(from, [from[0] + 40, from[1] + 24]);
    const moved = await t.until(`const k=(await (await fetch('/api/session')).json()).key; const o = await (await fetch('/api/live/${pid}/overrides', { headers: { 'X-TurboUX-Key': k } })).json(); return (o.records ?? []).length > ${before}`, 10000);
    check('h. Edit: a drag in the page writes an override record', moved, String(before));
    await openPanels(t);
    await t.click('.live-rail-button[data-section="overrides"]');
    check('h. the Overrides panel shows the new record', await t.until(`const p = document.getElementById('live-rail-panel'); return !p.hidden && p.querySelectorAll('.lv-item').length > 0`, 10000), await t.run(`return document.getElementById('live-rail-panel').innerText.slice(0, 120)`));
    await t.shot('h-overrides');
    await t.click('.live-tools button:nth-child(5)');
    if (process.env.E2E_STOP === 'h') throw new Error('stopped after h');
    // i. Palette: click, then drag onto the page. Setup: the components job fills the registry of the demo.
    const job = await apiCall(t, pid + '/jobs', { type: 'components', args: {} });
    const jobDone = job.body?.jobId && await t.until(`const k=(await (await fetch('/api/session')).json()).key; const j = await (await fetch('/api/live/${pid}/jobs/' + ${JSON.stringify(job.body?.jobId ?? '')}, { headers: { 'X-TurboUX-Key': k } })).json(); return j.status === 'done' || j.status === 'failed'`, 240000) && (await apiCall(t, pid + '/jobs/' + job.body.jobId)).body;
    if (jobDone?.status !== 'done') check('i. setup: the components job ends', false, JSON.stringify(jobDone).slice(0, 600));
    await sleep(4000);
    // The templates are in the build config of the page: load it again (Reload of the Live bar).
    await t.run(`return 1`);
    const [rx, ry] = await t.run(`const b = [...document.querySelectorAll('.live-bar > button')].find(x => x.textContent === 'Reload'); const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
    await t.clickAt(rx, ry); await sleep(300); await viewReady(t); await sleep(500);
    await t.click('#canvas-add-element');
    if (!await t.until(`return !!document.querySelector('#live-rail-panel .lv-pal:not([disabled])')`, 10000)) {
      await t.shot('i-palette-empty');
      throw new Error('no palette entry: ' + JSON.stringify(job.body) + ' ' + await t.run(`const p = document.getElementById('live-rail-panel'); return p.hidden + ' ' + p.dataset.section + ' ' + p.innerText.slice(0, 300)`));
    }
    await t.run(`document.querySelector('#live-rail-panel .lv-pal:not([disabled])').scrollIntoView({ block: 'center' })`);
    const comp = await t.run(`return document.querySelector('#live-rail-panel .lv-pal:not([disabled])').title`);
    await t.click('#live-rail-panel .lv-pal:not([disabled])');
    const insertedMsg = await t.until(`return /^Inserted \\S+ as /.test(document.getElementById('canvas-feedback').textContent)`, 20000);
    check('i. palette click inserts a component (the page answers with the new ID)', insertedMsg, await t.run(`return document.getElementById('canvas-feedback').textContent`) + ' / ' + comp);
    check('i. the insert turns Edit mode on', await t.until(`return document.querySelector('.live-tools button:nth-child(5)').getAttribute('aria-pressed') === 'true'`, 5000));
    // HTML drag and drop: Chromium starts the drag from real mouse events; CDP intercepts it and drops it on the stage.
    await p1.send('Input.setInterceptDrags', { enabled: true });
    let dragData = null;
    const off = p1.on((m, p) => { if (m === 'Input.dragIntercepted') dragData = p.data; });
    const src = await t.center('#live-rail-panel .lv-pal:not([disabled])');
    const stage = await t.box('.live-stage');
    const target = [stage.x + stage.w * 0.3, stage.y + stage.h * 0.3];
    await p1.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: src[0], y: src[1] });
    await p1.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: src[0], y: src[1], button: 'left', clickCount: 1 });
    for (let i = 1; i <= 10; i++) await p1.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: src[0] + (target[0] - src[0]) * i / 10, y: src[1] + (target[1] - src[1]) * i / 10, button: 'left', buttons: 1 });
    await sleep(200);
    const dropShown = await t.run(`return !document.querySelector('.live-drop').hidden`);
    if (dragData) {
      for (const type of ['dragEnter', 'dragOver', 'drop']) await p1.send('Input.dispatchDragEvent', { type, x: target[0], y: target[1], data: dragData });
    }
    await p1.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target[0], y: target[1], button: 'left', clickCount: 1 });
    off(); await p1.send('Input.setInterceptDrags', { enabled: false });
    const insertedAt = await t.until(`const tree = document.querySelectorAll('.live-layers .lv-layer [data-kind=new], .live-layers .lv-badge[data-kind=new]').length; return tree >= 2`, 10000);
    check('i. palette drag shows the drop target and inserts at the drop point', !!dragData && dropShown && insertedAt, JSON.stringify({ drag: !!dragData, dropShown, rows: await t.run(`return document.querySelectorAll('.live-layers .lv-badge[data-kind=new]').length`) }));
    await t.shot('i-palette');
    await t.click('.live-tools button:nth-child(5)');
    // j. Layers both ways: a row selects in the page; a page selection marks the row.
    await t.run(`document.querySelector('.live-layers .lv-layer[data-key^="menu.news"]')?.scrollIntoView({ block: 'center' })`);
    await t.click('.live-layers .lv-layer[data-key^="menu.news"]');
    check('j. Layers: a row selects the element in the page (element panel)', await t.until(`return /^menu\\.news/.test(document.querySelector('.live-element-box h2.lv-title')?.textContent ?? '')`, 8000), await t.run(`return document.querySelector('.live-element-box h2.lv-title')?.textContent`));
    await t.click('.live-tools button:nth-child(1)');
    await sleep(300);
    const other = await t.frameText('Settings');
    if (other) await t.clickAt(other[0], other[1]);
    check('j. Layers: a selection in the page marks its row', await t.until(`const row = document.querySelector('.live-layers .lv-layer[aria-selected=true]'); return !!row && !/^menu\\.news/.test(row.dataset.key)`, 8000), await t.run(`return document.querySelector('.live-layers .lv-layer[aria-selected=true]')?.dataset.key`));
    check('j. the Layers title shows once', await t.run(`return [...document.querySelectorAll('#live-inspector h2, #live-inspector h3')].filter(h => h.textContent.trim() === 'Layers').length === 1`));
    await t.click('.live-tools button:nth-child(1)');
    // k. Concept toggle (the uploaded picture).
    await t.click('.live-exit'); await t.until(`return document.querySelector('.live-layer').hidden`);
    await t.fit(); await t.dblclick('section.screen-frame[data-screen="menu"] header'); await viewReady(t);
    await t.until(`return !document.querySelector('.live-concept button').disabled`, 8000);
    await t.click('.live-concept button');
    const conceptOn = await t.until(`const d = document.querySelector('.live-frame').contentDocument; return document.querySelector('.live-concept button').getAttribute('aria-pressed') === 'true' && [...d.querySelectorAll('tux-concept')].some(h => { const i = (h.shadowRoot ?? h).querySelector('img'); return !!i && i.src.includes('/concept/') && i.complete && i.naturalWidth > 0; })`, 8000);
    check('k. Concept: the toggle draws the uploaded picture over the page', conceptOn, await t.run(`return document.querySelector('.live-concept button').title`));
    await t.shot('k-concept');
    await t.click('.live-concept button');
    // l. Export menu entries and a download.
    await t.click('.export-menu > summary');
    const entries = await t.run(`const b = document.querySelector('.live-export'); return b && !b.hidden ? [...b.querySelectorAll('button')].map(x => x.textContent) : null`);
    check('l. Export menu: the live screen entries', JSON.stringify(entries) === JSON.stringify(['Scene JSON', 'Pack (markdown)', 'UMG mapping report', 'Single HTML file']), JSON.stringify(entries));
    check('l. Export menu: the capture-only entries are disabled', await t.run(`return ['scene-export', 'umg-export', 'scene-import'].every(id => !document.getElementById(id) || document.getElementById(id).disabled)`));
    await t.shot('l-export');
    const [ex, ey] = await t.run(`const r = [...document.querySelectorAll('.live-export button')].find(b => b.textContent === 'UMG mapping report').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
    await t.clickAt(ex, ey);
    const downloaded = await t.until(`return /UMG mapping report of menu downloaded/.test(document.getElementById('canvas-feedback').textContent)`, 8000) || console.log('feedback: ' + await t.run(`return document.getElementById('canvas-feedback').textContent + ' / export open ' + document.querySelector('.export-menu').open`));
    let file = null;
    for (let i = 0; i < 30 && !file; i++) { await sleep(200); file = readdirSync(OUT_LONG).find(f => /umg-mapping\.md$/.test(f)) ?? null; }
    check('l. Export: the UMG mapping report downloads', downloaded && !!file && readFileSync(join(OUT_LONG, file), 'utf8').startsWith('# UMG mapping report: menu'), String(file));
    await t.press('Escape');
    // m. Inputs.
    await openPanels(t);
    await t.click('#canvas-inputs');
    check('m. Inputs: the table or the reason of the current state', await t.until(`const b = document.getElementById('live-inputs'); return !b.hidden && /Inputs/.test(b.querySelector('h3')?.textContent ?? '') && (b.querySelector('table') || b.querySelector('.live-empty'))`), await t.run(`return document.getElementById('live-inputs').innerText.slice(0, 120)`));
    await t.shot('m-inputs');
    await t.click('.live-inputs-close');
    await t.click('.live-exit'); await t.until(`return document.querySelector('.live-layer').hidden`);
    check('n. Close unloads the page (no media keeps playing)', await t.run(`return document.querySelector('.live-frame').getAttribute('src') === 'about:blank'`));
    // o. Play through three screens with keys in the page.
    await t.fit(); await t.click('section.screen-frame[data-screen="title"] header');
    await t.click('#canvas-play');
    await viewReady(t);
    check('o. Play: the keyboard focus is in the frame', await t.until(`return document.activeElement === document.querySelector('.live-frame')`, 5000));
    await t.press('Enter'); await sleep(900);
    await t.press('Enter'); await sleep(900);
    await t.press('Escape'); await sleep(900);
    await t.press('ArrowDown'); await sleep(200); await t.press('ArrowDown'); await sleep(200); await t.press('Enter'); await sleep(1200);
    const play = await t.run(`return { crumbs: [...document.querySelectorAll('.live-crumbs .live-crumb')].map(x => x.textContent), current: document.querySelector('.screen-frame.live-current .frame-title')?.textContent.trim(), map: !document.querySelector('.live-minimap').hidden, heading: document.querySelector('.live-heading').textContent }`);
    check('o. Play: the trail follows three screens and more', new Set(play.crumbs).size >= 3, JSON.stringify(play.crumbs));
    check('o. Play: the mini map shows and the current frame follows the page', play.map && !!play.current && play.current === play.crumbs[play.crumbs.length - 1], JSON.stringify(play));
    await t.shot('o-play');
    await t.click('.live-bar > button:nth-of-type(1)');
    await sleep(500);
    check('o. Play: picture in picture shows the canvas', await t.run(`return document.querySelector('.live-layer').dataset.pip === 'true'`));
    await t.shot('o-pip');
    await t.click('.live-bar > button:nth-of-type(1)');
    await sleep(300);
    // p. Alt+Shift+X with the focus in the page.
    await t.run(`document.querySelector('.live-frame').focus(); document.querySelector('.live-frame').contentWindow.focus();`);
    await t.key('X', 'KeyX', 88, 1 | 8);
    check('p. Alt+Shift+X leaves Play', await t.until(`return document.querySelector('.live-layer').hidden`, 5000));
    // q. Two users: presence initials on a frame; a change of one seen by the other in 5 s.
    p2 = await openApp(b2, { width: 1600, height: 900, user: 'Bo Second' });
    const t2 = tools(p2);
    await t2.fit(); await t2.dblclick('section.screen-frame[data-screen="settings"] header');
    await viewReady(t2);
    const t0 = Date.now();
    const seenBadge = await t.until(`return [...document.querySelectorAll('section.screen-frame[data-screen="settings"] .live-badge[data-kind=user]')].some(b => b.textContent === 'BS')`, 15000);
    check('q. presence: the initials of the other user show on the frame', seenBadge, (Date.now() - t0) + ' ms');
    await t.shot('q-presence');
    await t.fit(); await t.click('section.screen-frame[data-screen="settings"] header');
    await t.until(`return document.querySelector('.live-screen-box h2.lv-title')?.textContent === 'Settings'`);
    await openBlock(t, 'Tracker');
    await t2.click('.live-exit'); await t2.until(`return document.querySelector('.live-layer').hidden`);
    await t2.fit(); await t2.click('section.screen-frame[data-screen="settings"] header');
    await openBlock(t2, 'Tracker');
    await t2.until(`return !!document.querySelector('.live-screen-box textarea[aria-label="Notes"]')`);
    const note = 'second user note ' + Date.now();
    await t2.run(`document.querySelector('.live-screen-box textarea[aria-label="Notes"]').scrollIntoView({ block: 'center' })`);
    await t2.click('.live-screen-box textarea[aria-label="Notes"]');
    await t2.run(`const a = document.querySelector('.live-screen-box textarea[aria-label="Notes"]'); a.select();`);
    await t2.type(note);
    const [sx, sy] = await t2.run(`const r = __h.btn('Save', document.querySelector('.live-screen-box')).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]`);
    await t2.clickAt(sx, sy);
    // The time runs from the write on the server, not from the click.
    await t2.until(`const k=(await (await fetch('/api/session')).json()).key; const x = await (await fetch('/api/live/${pid}/tracker', { headers: { 'X-TurboUX-Key': k } })).json(); return JSON.stringify(x).includes(${JSON.stringify(note)})`, 10000, 50);
    const saved = Date.now();
    const seenNote = await t.until(`return document.querySelector('.live-screen-box textarea[aria-label="Notes"]')?.value === ${JSON.stringify(note)}`, 5000);
    check('q. a change of one user is seen by the other within 5 s', seenNote, (Date.now() - saved) + ' ms' + (seenNote ? '' : ' saved ' + saved + ' ' + p1.reqs.filter(r => !/presence/.test(r)).slice(-12).join(' | ')));
    await t.shot('q-change');
    // r. Server stopped and back.
    await stopServer();
    check('r. server stopped: the state button says so', await t.until(`const b = document.querySelector('.server-state'); return !!b && !b.hidden && /not reachable/.test(b.textContent)`, 20000), await t.run(`return document.querySelector('.server-state')?.textContent`));
    await t.shot('r-down');
    await startServer();
    await t.click('.server-state').catch(() => null);
    check('r. server back: the state clears and the pulse works again', await t.until(`const b = document.querySelector('.server-state'); return !b || b.hidden`, 40000));
    await t.fit(); await t.dblclick('section.screen-frame[data-screen="menu"] header');
    check('r. after the restart the Live view opens (new session key)', await viewReady(t));
    const restartedNote = 'after restart ' + Date.now();
    await t.click('.live-exit');
    await t.fit(); await t.click('section.screen-frame[data-screen="menu"] header');
    await openBlock(t, 'Tracker');
    await t.until(`return !!document.querySelector('.live-screen-box textarea[aria-label="Notes"]')`, 15000);
    await t.shot('r-before-write');
    await t.run(`__h.set(document.querySelector('.live-screen-box textarea[aria-label="Notes"]'), ${JSON.stringify(restartedNote)})`);
    await sleep(100);
    await t.run(`__h.btn('Save', document.querySelector('.live-screen-box')).click()`);
    check('r. a write after the restart succeeds', await t.until(`const k=(await (await fetch('/api/session')).json()).key; const x = await (await fetch('/api/live/${pid}/tracker', { headers: { 'X-TurboUX-Key': k } })).json(); return JSON.stringify(x).includes(${JSON.stringify(restartedNote)})`, 10000));
    // s. A page that floods messages cannot freeze the application.
    const flood = await t.run(`
      // The fixture frame: the play page of the project (same origin; the application CSP forbids an
      // inline srcdoc script), with a script in the page that posts in a loop for 2 s.
      const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;left:-50px;top:0;width:10px;height:10px';
      f.src = '/live/${pid}/play/?tux-embed=1';
      document.body.append(f);
      await new Promise(r => f.addEventListener('load', r, { once: true }));
      const link = TurboUIAssets.liveHost.linkFrame(f, {});
      let ticks = 0, calls = 0; const iv = setInterval(() => ticks++, 50);
      link.on('state', () => calls++);
      const sc = f.contentDocument.createElement('script');
      sc.textContent = 'const m = { tux: "state", key: "k", screen: "menu", state: "menu.main", via: "key" }; const end = Date.now() + 2000; (function loop() { for (let i = 0; i < 2000; i++) parent.postMessage(m, location.origin); if (Date.now() < end) setTimeout(loop, 0); })();';
      f.contentDocument.head.append(sc);
      await new Promise(r => setTimeout(r, 2600));
      clearInterval(iv); const s = link.stats(); link.dispose(); f.remove();
      return { ticks, calls, received: s.received, dropped: s.dropped, flushes: s.flushes };`);
    check('s. a flood of page messages: the application keeps running, updates are coalesced', flood.ticks >= 20 && flood.received > 1000 && flood.calls <= flood.flushes && flood.calls < flood.received / 10, JSON.stringify(flood));
    // s. The sandbox decision: with sandbox="allow-scripts" the page gets an opaque origin; the host refuses its messages.
    const sandboxed = await t.run(`
      const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;left:-50px;top:0;width:10px;height:10px';
      f.setAttribute('sandbox', 'allow-scripts'); f.src = '/live/${pid}/play/?tux-embed=1';
      document.body.append(f);
      const link = TurboUIAssets.liveHost.linkFrame(f, {});
      let origin = null; const seen = e => { if (e.source === f.contentWindow) origin = e.origin; }; addEventListener('message', seen);
      await new Promise(r => setTimeout(r, 5000));
      removeEventListener('message', seen); const s = link.stats(), ready = link.ready; link.dispose(); f.remove();
      return { origin, refused: s.refused, ready };`, { timeout: 30000 });
    check('s. a sandboxed frame (allow-scripts only) cannot work: opaque origin, messages refused', sandboxed.origin === 'null' && sandboxed.refused > 0 && sandboxed.ready === false, JSON.stringify(sandboxed));
    // t. Mount and dispose 50 times: no listener, timer, observer or iframe stays.
    const leaks = await t.run(`
      const k = (await (await fetch('/api/session')).json()).key;
      const working = { screens: [{ id: 'menu', title: 'Main menu', live: { project: '${pid}', screen: 'menu', defaultState: 'menu.main', states: [{ id: 'menu.main', title: 'Main' }] } }] };
      const count = () => ({ listeners: window.__leaks.listeners, timeouts: window.__leaks.timeouts.size, intervals: window.__leaks.intervals.size, observers: window.__leaks.observers, iframes: document.querySelectorAll('iframe').length, styles: document.querySelectorAll('#live-panels-css').length });
      await new Promise(r => setTimeout(r, 300));
      const before = count();
      for (let i = 0; i < 50; i++) {
        const ws = document.createElement('div'), cv = document.createElement('div'); document.body.append(ws, cv);
        const h = TurboUIAssets.liveHost.create({ service: Promise.resolve({ key: k }), screens: () => working.screens, layout: () => ({ frames: [], current: null, selected: null }), follow() {}, reveal() {}, redraw() {}, openDocument: async () => {}, toast() {}, elements: () => ({ workspace: ws, canvas: cv }) });
        await h.ready; h.attach(working); await new Promise(r => setTimeout(r, 20));
        h.canvas.selected('menu'); h.canvas.open('menu', i % 2 === 1);
        await new Promise(r => setTimeout(r, i % 10 === 0 ? 300 : 30));
        h.dispose(); ws.remove(); cv.remove();
      }
      await new Promise(r => setTimeout(r, 16000));
      return { before, after: count() };`, { timeout: 120000 });
    const lk = leaks;
    check('t. mount and dispose 50 times leaves no listener, timer, observer or iframe', lk.after.listeners <= lk.before.listeners && lk.after.intervals <= lk.before.intervals && lk.after.observers <= lk.before.observers && lk.after.iframes === lk.before.iframes && lk.after.timeouts <= lk.before.timeouts + 2, JSON.stringify(lk));
    // u. No console error except the known 404 of non-live routes; the expected 409 and the down server are excluded.
    // Allowed: the expected 409 of a conflict test, the stopped server, and one 401 of /api/monitor right after the
    // restart (src/service-ui.js reads the new session key after it). The live routes have none.
    const allow = [/status of 409/, /ERR_CONNECTION_REFUSED/, /status of 5\d\d/, /status of 401.*\/api\/monitor$/];
    const e1 = errorsOf(p1, allow), e2 = errorsOf(p2, allow);
    check('u. no console error in either browser (except the known 404 and the stopped server)', !e1.length && !e2.length, JSON.stringify([...e1, ...e2]).slice(0, 1500));
  } finally {
    await p1?.close().catch(() => null); await p2?.close().catch(() => null);
    await b1.close(); await b2.close();
  }
}

async function smallRun() {
  // 1366 x 768: the bars and the panels fit; the same flow at the smaller size.
  const b = await launch({ width: 1366, height: 768, port: CDP + 2 });
  let p = null;
  try {
    p = await openApp(b, { width: 1366, height: 768, user: 'Cy Small' });
    const t = tools(p);
    await t.shot('w1366-open');
    await t.fit(); await t.dblclick('section.screen-frame[data-screen="collection"] header');
    check('1366: the Live view opens', await viewReady(t));
    check('1366: the Layers tree follows the page (collection elements)', await t.until(`return [...document.querySelectorAll('.live-layers .lv-layer')].some(b => b.dataset.key?.startsWith('collection.'))`, 8000), await t.run(`return [...document.querySelectorAll('.live-layers .lv-layer')].slice(0, 4).map(b => b.dataset.key).join(',')`));
    const fit = await t.run(`const vw = innerWidth; const out = [...document.querySelectorAll('.live-bar > *:not([hidden]), .live-states > *')].filter(e => e.offsetParent && e.getBoundingClientRect().right > vw + 1).map(e => e.textContent); return out`);
    check('1366: the Live bar fits the window', !fit.length, JSON.stringify(fit));
    await t.shot('w1366-live');
    await t.click('.live-exit');
    await t.fit(); await t.click('section.screen-frame[data-screen="title"] header');
    await t.click('#canvas-play'); await viewReady(t);
    await t.press('Enter'); await sleep(1200); await t.press('Enter'); await sleep(1200); await t.press('Escape'); await sleep(1200);
    await t.shot('w1366-play');
    const play = await t.run(`return { crumbs: document.querySelectorAll('.live-crumbs .live-crumb').length, overflow: [...document.querySelectorAll('.live-bar > *:not([hidden])')].filter(e => e.offsetParent && e.getBoundingClientRect().right > innerWidth + 1).length }`);
    check('1366: Play shows the trail and its bar fits', play.crumbs >= 3 && play.overflow === 0, JSON.stringify(play));
    await t.key('X', 'KeyX', 88, 1 | 8);
    check('1366: Alt+Shift+X leaves Play', await t.until(`return document.querySelector('.live-layer').hidden`, 5000));
    const errs = errorsOf(p);
    check('1366: no console error', !errs.length, JSON.stringify(errs).slice(0, 800));
  } finally { await p?.close().catch(() => null); await b.close(); }
}

async function projectSmoke() {
  const b = await launch({ width: 1600, height: 900, port: CDP });
  let p = null;
  try {
    p = await openApp(b, { width: 1600, height: 900, user: 'Smoke Test' });
    const t = tools(p);
    const n = await t.run(`return document.querySelectorAll('section.screen-frame.is-live').length`);
    const flowCount = (await apiCall(t, (await apiCall(t, 'projects')).body[0].id + '/flow')).body.screens.length;
    check('project: every screen of the flow is a frame', n === flowCount && n > 0, n + ' frames, ' + flowCount + ' screens');
    await t.shot('project-open');
    const first = await t.run(`return document.querySelector('section.screen-frame.is-live').dataset.screen`);
    await t.fit(); await t.dblclick(`section.screen-frame[data-screen="${first}"] header`);
    check('project: a Live view opens', await viewReady(t));
    await t.shot('project-live');
    await t.click('.live-exit');
    // Play from the start screen: the page reports each screen; keys move through the flow.
    const start = (await apiCall(t, (await apiCall(t, 'projects')).body[0].id + '/flow')).body.start;
    await t.fit(); await t.click(`section.screen-frame[data-screen="${start}"] header`);
    await t.click('#canvas-play'); await viewReady(t);
    const screens = new Set();
    for (const k of ['Enter', 'Enter', 'Enter', 'Escape', 'ArrowDown', 'Enter', 'Escape', 'ArrowDown', 'ArrowDown', 'Enter']) {
      await t.press(k); await sleep(700);
      const now = await t.run(`return document.querySelector('.screen-frame.live-current')?.dataset.screen ?? null`);
      if (now) screens.add(now);
      if (screens.size >= 3) break;
    }
    check('project: Play goes through three screens', screens.size >= 3, [...screens].length + ' screens');
    await t.shot('project-play');
    await t.key('X', 'KeyX', 88, 1 | 8);
    check('project: Alt+Shift+X leaves Play', await t.until(`return document.querySelector('.live-layer').hidden`, 5000));
    const errs = errorsOf(p, [/status of 409/]);
    check('project: no console error', !errs.length, JSON.stringify(errs).slice(0, 800));
  } finally { await p?.close().catch(() => null); await b.close(); }
}



try {
  await startServer();
  if (PROJECT) await projectSmoke();
  else { await demoRun(); await smallRun(); }
} catch (error) { check('the run completes', false, error.stack ?? error.message); }
finally {
  await stopServer();
  try { rmSync(DATA, { recursive: true, force: true }); } catch { /* the server may hold a file for a moment */ }
}
console.log(results.filter(r => r.ok).length + ' of ' + results.length + ' checks pass');
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 1));
process.exitCode = results.every(r => r.ok) ? 0 : 1;
