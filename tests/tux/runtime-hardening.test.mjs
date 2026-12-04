// Hardening of the page runtime in a headless browser, on small synthetic pages (no game data):
// - an override wins over every page rule (phase-contract.md section 7, defect 1);
// - the bridge and the overlay release their timers, observers and listeners on pagehide;
// - a page that mutates its stage in a loop cannot make the runtime loop or freeze the page;
// - messages: wrong window, wrong origin and malformed messages are dropped;
// - concept picture URLs: same origin, under /live/, after URL parsing;
// - component templates are cleaned by allow-list; the service base must be a path of this origin.
// Skipped when no Edge or Chrome is installed. Ports: any free port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startLiveServer, until, sleep } from './live-service.mjs';
import { recordId } from '../../tux/lib/overrides.mjs';

const toolDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tux');
const BRIDGE = readFileSync(join(toolDir, 'runtime', 'live-bridge.js'), 'utf8');
const OVERLAY = readFileSync(join(toolDir, 'runtime', 'overlay.js'), 'utf8');
const PID = 'fx.hard';
const json = v => JSON.stringify(v).replace(/</g, '\\u003c');

function config(extra = {}) {
  return {
    project: { id: PID, title: 'Hardening fixture', stage: { selector: '#S', designWidth: 1920, designHeight: 1080 },
      runtime: { ready: "typeof render === 'function'", stateKey: 'st.screen' } },
    ids: [{ screen: 'a', when: 'true', elements: [{ id: 'fx.card', selector: '.card' }, { id: 'fx.title', selector: '.title' }] }],
    provenance: { version: 1, assets: [], elements: [] },
    states: [{ id: 's.a', title: 'A', screen: 'scr.a', setup: ["go('a')"] }],
    stateDefaults: { before: [], settleMs: 0 },
    screens: [{ id: 'scr.a', title: 'A', default: 's.a', states: ['s.a'], keys: ['a'] }],
    overrides: { version: 1, revision: 0, records: [] },
    build: { mode: 'test' },
    ...extra,
  };
}
function page(cfg, { head = '', body = '', script = '', overlay = true, before = '' } = {}) {
  return `<!doctype html><html><head><meta charset="utf-8">${before}
<script id="tux-config">window.__TUX__ = ${json(cfg)};</script>
<script id="tux-live">${BRIDGE}</script>
${overlay ? `<script id="tux-overlay">${OVERLAY}</script>` : ''}
<style>body{margin:0;background:#111}#S{position:relative;width:1920px;height:1080px;background:#222}
.card{position:absolute;left:100px;top:100px;width:300px;height:200px;background-color:#345;color:rgb(1, 1, 1)}.title{font-size:20px}</style>${head}</head>
<body><div id="S"></div>${body}
<script>
let st = { screen: 'a' };
function render() { document.getElementById('S').innerHTML = '<div class="card" id="c1"><span class="title">Title</span></div>'; }
function go(s) { st.screen = s; render(); }
render();
${script}
</script></body></html>`;
}
const set = (o) => ({ target: { id: 'fx.card' }, state: null, stateKey: null, author: 'a', date: '2026-12-04T00:00:00.000Z', status: 'pending', ...o });
const withId = r => ({ ...r, id: recordId(r.target, r.state) });

async function env(t, files) {
  let launch;
  try { ({ launch } = await import(pathToFileURL(join(toolDir, 'lib', 'cdp.mjs')).href)); } catch { t.skip('lib/cdp.mjs not available'); return null; }
  const dir = mkdtempSync(join(tmpdir(), 'tux-hard-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const srv = await startLiveServer({ root: dir, ports: [0], projectId: PID });
  let browser;
  try { browser = await launch({ width: 1280, height: 800, port: 0 }); } catch (e) { await srv.close(); rmSync(dir, { recursive: true, force: true }); t.skip('no browser: ' + e.message); return null; }
  const pg = await browser.newPage({ width: 1280, height: 800 });
  return { dir, srv, page: pg, ev: s => pg.eval(s), done: async () => { await browser.close(); await srv.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('override precedence: wins over a later !important rule, an ID selector, a page layer, an inline !important and a style added before it', async (t) => {
  const rec = withId(set({ css: { translate: '40px 0px', color: '#00ff00', opacity: '0.9', width: '200px', 'background-color': '#0000ff', height: '120px' } }));
  // The page tries everything: a page layer with !important in <head>, a rule with the same
  // specificity and !important AFTER the override style, an ID selector with !important, an inline
  // style attribute with !important, and at run time a style with an earlier layer put before
  // every other style of the document.
  const cfg = config({ overrides: { version: 1, revision: 1, records: [rec] } });
  const html = page(cfg, {
    head: '<style>@layer page { #S .card { height: 10px !important; } }</style>',
    body: '<style>#S .card{translate:9px 9px !important}</style><style>#c1.card{color:rgb(200, 0, 0) !important}</style>',
    script: "render = function () { document.getElementById('S').innerHTML = '<div class=\"card\" id=\"c1\" style=\"background-color: rgb(9, 9, 9) !important; opacity: 0.4\"><span class=\"title\">Title</span></div>'; }; render();" +
      "var early = document.createElement('style'); early.id = 'early'; early.textContent = '@layer early { #S #c1.card { width: 5px !important; } }'; document.head.prepend(early);",
  });
  const e = await env(t, { 'p.html': html }); if (!e) return;
  try {
    const { ev } = e;
    await e.page.goto(e.srv.url + 'p.html', { ready: 'window.__tuxLive && document.getElementById("tux-overrides") && document.readyState === "complete"' });
    const cs = () => ev('(function(){var c=getComputedStyle(document.querySelector("#S .card"));return {translate:c.translate,color:c.color,opacity:c.opacity,width:c.width,height:c.height,bg:c.backgroundColor};})()');
    const want = { translate: '40px', color: 'rgb(0, 255, 0)', opacity: '0.9', width: '200px', height: '120px', bg: 'rgb(0, 0, 255)' };
    await until(async () => JSON.stringify(await cs()) === JSON.stringify(want), { what: 'override values' });
    assert.deepEqual(await cs(), want);
    assert.equal(await ev('document.querySelector("style, link[rel~=stylesheet]").id'), 'tux-overrides', 'the override style is the first style source');
    assert.equal(await ev('document.querySelectorAll("style#tux-overrides").length'), 1);
    // Control: the same rules without the layer lose to the page (the fixture is a real test).
    const plain = await ev('(function(){var s=document.createElement("style");s.textContent=__tuxLive.overrides.css();document.head.appendChild(s);document.getElementById("tux-overrides").disabled=true;var c=getComputedStyle(document.querySelector("#S .card"));var r=[c.translate,c.color,c.width];document.getElementById("tux-overrides").disabled=false;s.remove();return r;})()');
    assert.deepEqual(plain, ['9px 9px', 'rgb(200, 0, 0)', '5px'], 'without the layer the page rules win');
    // The page writes an inline !important value later, and adds a style before ours again.
    await ev('document.querySelector("#c1").style.setProperty("opacity", "0.1", "important")');
    await ev('(function(){var s=document.createElement("style");s.textContent="@layer z { #S .card { translate: 1px 1px !important; } }";document.head.prepend(s);})()');
    await until(async () => JSON.stringify(await cs()) === JSON.stringify(want), { what: 'override values after the page changes' });
    assert.equal(await ev('__tuxLive.stats().inline'), 2, 'background and opacity are held inline');
    // The page renders again: the new element has the inline value of the page; the bridge writes again.
    await ev('render()');
    await until(async () => JSON.stringify(await cs()) === JSON.stringify(want), { what: 'override values after a render' });
    // Records removed: the page values come back, inline values included.
    await ev('__tuxLive.overrides.set([], 2)');
    await until(async () => (await cs()).translate !== '40px', { what: 'record removed' });
    const after = await cs();
    assert.notEqual(after.color, 'rgb(0, 255, 0)');
    assert.equal(after.bg, 'rgb(9, 9, 9)', 'inline background of the page is back');
    assert.equal(await ev('__tuxLive.stats().inline'), 0);
    assert.equal(await ev('document.getElementById("tux-overrides").textContent'), '');
    assert.deepEqual(e.page.errors.filter(x => x.type !== 'log'), []);
  } finally { await e.done(); }
});

test('pagehide: the bridge and the overlay release timers, observers and listeners; a page from the back-forward cache starts again', async (t) => {
  const recs = [withId(set({ target: { id: 'fx.title' }, text: 'Hello', css: {} })), withId(set({ css: { opacity: '0.5' } }))];
  const e = await env(t, { 'p.html': page(config({ overrides: { version: 1, revision: 1, records: recs } })) }); if (!e) return;
  try {
    const { ev } = e;
    await e.page.goto(e.srv.url + 'p.html?tux-state=s.a', { ready: 'window.__tuxLive && __tuxLive.entered()' });
    await ev('__tuxOverlay.setMode("grid", true); __tuxOverlay.setMode("edit", true); __tuxOverlay.live({ tux: "tree", watch: true })');
    const live0 = await ev('__tuxLive.stats()');
    assert.ok(live0.timers >= 1 && live0.observers >= 1, JSON.stringify(live0));
    assert.ok((await ev('__tuxOverlay.stats()')).timers >= 1);
    await ev('window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }))');
    const live1 = await ev('__tuxLive.stats()');
    assert.deepEqual([live1.timers, live1.observers, live1.listeners], [0, 0, 1], 'only the pageshow listener stays: ' + JSON.stringify(live1));
    assert.deepEqual(await ev('__tuxOverlay.stats()'), { timers: 0, observers: 0 });
    // Nothing runs while the page is hidden: a render does not bring the text patch back.
    await ev('render()');
    await sleep(200);
    assert.equal(await ev('document.querySelector(".title").textContent'), 'Title');
    await ev('window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))');
    await until(() => ev('document.querySelector(".title").textContent === "Hello"'), { what: 'text patch after pageshow' });
    const live2 = await ev('__tuxLive.stats()');
    assert.ok(live2.timers >= 1 && live2.observers >= 1, JSON.stringify(live2));
  } finally { await e.done(); }
});

test('a page that mutates its stage in a loop: bounded writer passes and inserts, the page stays responsive', async (t) => {
  const comp = { id: 'fx.badge', title: 'Badge', props: [{ name: 'label', kind: 'text' }], template: '<div class="badge"><span data-tux-prop="label">B</span></div>' };
  const recs = [withId(set({ target: { id: 'fx.title' }, text: 'Hello', css: {} })),
    { id: 'i-storm001', op: 'insert', component: 'fx.badge', target: { path: '#S' }, index: 0, css: {}, text: { label: 'x' }, status: 'pending' }];
  // The page renders again after every change of its stage, the writes of the bridge included
  // (the loop that the bridge must not feed), and also in a 0 ms timer loop.
  const script = "var again = 0; new MutationObserver(function () { if (window.storm && !again) again = setTimeout(function () { again = 0; render(); }, 0); }).observe(document.getElementById('S'), { childList: true, subtree: true, characterData: true });" +
    "window.loops = 0; function spin() { if (!window.storm) return; window.loops++; render(); setTimeout(spin, 0); }";
  const e = await env(t, { 'p.html': page(config({ components: [comp], overrides: { version: 1, revision: 1, records: recs } }), { script, overlay: false }) }); if (!e) return;
  try {
    const { ev } = e;
    await e.page.goto(e.srv.url + 'p.html', { ready: 'window.__tuxLive && document.querySelector("[data-tux-inserted]")' });
    const s0 = await ev('__tuxLive.stats()');
    const r = await ev(`new Promise(function (ok) {
      window.storm = true; spin();
      var t0 = performance.now(), late = [];
      (function probe(n) { var t = performance.now(); setTimeout(function () { late.push(performance.now() - t - 50); if (n > 1) probe(n - 1); }, 50); })(20);
      setTimeout(function () { window.storm = false; ok({ ms: performance.now() - t0, loops: window.loops, late: Math.max.apply(null, late) }); }, 1500);
    })`);
    await sleep(100);
    const s1 = await ev('__tuxLive.stats()');
    const passes = s1.passes - s0.passes, added = s1.insertsAdded - s0.insertsAdded;
    t.diagnostic(JSON.stringify({ ...r, passes, added }));
    assert.ok(r.loops > 50, 'the page loop ran: ' + r.loops);
    assert.ok(r.late < 500, 'a 50 ms timer was late by ' + Math.round(r.late) + ' ms');
    assert.ok(passes <= Math.ceil(r.ms / 30) + 3, 'at most one writer pass per 30 ms: ' + passes);
    assert.ok(added <= 30 * Math.ceil(r.ms / 1000) + 30, 'at most 30 insert additions per second: ' + added);
    assert.equal(s1.queued, 0);
    // The storm ended: the page settles with one insert and the text patch.
    await until(() => ev('document.querySelectorAll("[data-tux-inserted]").length === 1 && document.querySelector(".title").textContent === "Hello"'), { what: 'settled' });
  } finally { await e.done(); }
});

test('messages: another window, another origin and malformed messages are dropped', async (t) => {
  const parent = (src) => `<!doctype html><html><body><iframe id="f" src="${src}" width="960" height="540"></iframe>
<script>window.msgs = []; addEventListener('message', function (e) { if (e.source === document.getElementById('f').contentWindow) msgs.push(e.data); });</script></body></html>`;
  const e = await env(t, { 'child.html': page(config({ components: [{ id: 'fx.badge', title: 'B', props: [], template: '<b>B</b>' }] })), 'parent.html': parent('child.html?tux-embed=1') }); if (!e) return;
  try {
    const { ev } = e;
    const f = 'document.getElementById("f").contentWindow';
    await e.page.goto(e.srv.url + 'parent.html', { ready: 'window.msgs && msgs.some(function (m) { return m.tux === "ready"; })' });
    await ev(`${f}.__marker = 1`);
    // Malformed messages from the right window and origin.
    for (const m of [{ tux: 'mode', edit: 'yes' }, { tux: 'mode', edit: 1 }, { tux: 'insert', component: 'fx.badge', at: [1] }, { tux: 'select', id: {} },
      { tux: 'enter', state: 's.a', reload: 'no' }, { tux: 'enter', state: "x'); window.pwned = 1; ('" }, { tux: 'nope' }, { tux: 'concept', url: 7 }, 'mode', null])
      await ev(`${f}.postMessage(${JSON.stringify(m)}, location.origin)`);
    // A message from the page itself (not the parent).
    await ev(`${f}.eval("postMessage({ tux: 'mode', edit: true }, '*')")`);
    await sleep(400);
    assert.equal(await ev(`${f}.__tuxOverlay.state().edit`), false);
    assert.equal(await ev(`${f}.__marker`), 1, 'no reload');
    assert.equal(await ev(`${f}.pwned`), undefined);
    assert.deepEqual(await ev('msgs.filter(function (m) { return m.tux === "inserted" || m.tux === "selected"; })'), []);
    const entered = await ev('msgs.filter(function (m) { return m.tux === "entered"; })');
    assert.deepEqual(entered.map(m => [m.ok, m.error]), [[false, 'unknown state']], 'a state ID is looked up, never run');
    // Through the overlay API: the same validator.
    await ev(`${f}.__tuxOverlay.live({ tux: 'mode', edit: 'yes' })`);
    assert.equal(await ev(`${f}.__tuxOverlay.state().edit`), false);
    // Control: a valid message from the parent works.
    await ev(`${f}.postMessage({ tux: 'mode', edit: true }, location.origin)`);
    await until(() => ev(`${f}.__tuxOverlay.state().edit`), { what: 'edit mode' });

    // Another origin: the same server under another host name embeds the page.
    const other = e.srv.url.replace('127.0.0.1', 'localhost');
    writeFileSync(join(e.dir, 'xparent.html'), parent(e.srv.url + 'child.html?tux-embed=1'));
    await e.page.goto(other + 'xparent.html', { ready: 'document.getElementById("f") && document.readyState === "complete"' });
    await sleep(800);
    await ev(`document.getElementById("f").contentWindow.postMessage({ tux: 'enter', state: 's.a' }, '*')`);
    await ev(`document.getElementById("f").contentWindow.postMessage({ tux: 'tree' }, '*')`);
    await sleep(600);
    assert.deepEqual(await ev('msgs'), [], 'the bridge posts nothing to another origin and reads nothing from it');
  } finally { await e.done(); }
});

test('concept picture: only a same-origin URL under /live/ after URL parsing', async (t) => {
  const e = await env(t, { 'p.html': page(config()) }); if (!e) return;
  try {
    const { ev } = e;
    await e.page.goto(e.srv.url + 'p.html', { ready: 'window.__tuxOverlay' });
    const origin = e.srv.url.replace(/\/$/, '');
    for (const url of ['//evil.example/live/a.png', 'http://evil.example/live/a.png', '/live/../x.png', '/live/%2e%2e/x.png', '/live/%2E%2e/%2e%2e/x.png', 'javascript:alert(1)',
      '/other/a.png', 'data:image/png;base64,AAAA', 'blob:' + origin + '/x', origin.replace('127.0.0.1', 'localhost') + '/live/a.png', 'http://' + 'u' + ':p@' + origin.slice(7) + '/live/a.png']) {
      await ev(`__tuxOverlay.live({ tux: 'concept', url: ${JSON.stringify(url)} })`);
      assert.equal(await ev('__tuxOverlay.concept()'), null, url);
      assert.equal(await ev('document.querySelectorAll("tux-concept").length'), 0, url);
    }
    await ev(`__tuxOverlay.live({ tux: 'concept', url: '/live/p/c-1/a.png', opacity: 3, blend: 'difference' })`);
    assert.deepEqual(await ev('__tuxOverlay.concept()'), { url: origin + '/live/p/c-1/a.png', opacity: 1, blend: 'difference' });
    await ev(`__tuxOverlay.live({ tux: 'concept', url: null })`);
    assert.equal(await ev('__tuxOverlay.concept()'), null);
  } finally { await e.done(); }
});

test('insert template: cleaned by allow-list on the DOM; a service base on another host is ignored', async (t) => {
  const template = '<div class="tile" id="dup" name="x" onclick="window.pwned=1" data-x="1" aria-label="t" data-tux-inserted="i-fake00" style="color: rgb(1, 2, 3)">' +
    '<span data-tux-prop="label" style="background:url(javascript:alert(1))">L</span><style>#S{display:none}</style><form action="/x"><input name="q"></form>' +
    '<a href="javascript:alert(1)">a</a><a href="/ok">ok</a><img src="data:text/html,x"><img src="img/a.png" onerror="window.pwned=2">' +
    '<svg><use href="http://evil.example/s.svg#a"></use><use href="#a"></use><foreignObject><b>x</b></foreignObject><animate attributeName="href" to="javascript:alert(1)"></animate><rect fill="url(#g)" width="1" height="1"></rect></svg>' +
    '<my-widget>w</my-widget><template><b>t</b></template><iframe srcdoc="x"></iframe><object data="x"></object></div>';
  const comp = { id: 'fx.tile', title: 'Tile', props: [{ name: 'label', kind: 'text' }], template };
  const rec = { id: 'i-allow001', op: 'insert', component: 'fx.tile', target: { path: '#S' }, index: 0, css: {}, text: { label: 'New' }, status: 'pending' };
  const before = "<script>window.calls = []; (function (f) { window.fetch = function (u, o) { window.calls.push(String(u)); return f.apply(this, arguments); }; })(window.fetch);</script>";
  const cfg = config({ components: [comp], overrides: { version: 1, revision: 1, records: [rec] }, service: { base: '//evil.example/api/live/fx' } });
  const e = await env(t, { 'p.html': page(cfg, { before }) }); if (!e) return;
  try {
    const { ev } = e;
    await e.page.goto(e.srv.url + 'p.html', { ready: 'window.__tuxOverlay && document.querySelector("[data-tux-inserted]")' });
    const n = 'document.querySelector("#S [data-tux-inserted]")';
    const shape = await ev(`(function(){var n=${n};return {
      root: [n.getAttribute('data-tux-inserted'), n.hasAttribute('id'), n.hasAttribute('name'), n.hasAttribute('onclick'), n.getAttribute('data-x'), n.getAttribute('aria-label'), n.getAttribute('style')],
      inner: n.querySelectorAll('[data-tux-inserted]').length,
      gone: n.querySelectorAll('style,form,input,foreignObject,animate,my-widget,template,iframe,object,script').length,
      label: [n.querySelector('[data-tux-prop]').textContent, n.querySelector('[data-tux-prop]').hasAttribute('style')],
      links: Array.from(n.querySelectorAll('a')).map(function(a){return a.getAttribute('href');}),
      imgs: Array.from(n.querySelectorAll('img')).map(function(i){return [i.getAttribute('src'), i.hasAttribute('onerror')];}),
      uses: Array.from(n.querySelectorAll('use')).map(function(u){return u.getAttribute('href');}),
      rect: n.querySelector('rect').getAttribute('fill'),
      pwned: !!window.pwned, sheets: getComputedStyle(document.getElementById('S')).display };})()`);
    assert.deepEqual(shape, {
      root: ['i-allow001', false, false, false, '1', 't', 'color: rgb(1, 2, 3)'], inner: 0, gone: 0, label: ['New', false],
      links: [null, '/ok'], imgs: [[null, false], ['img/a.png', false]], uses: [null, '#a'], rect: 'url(#g)', pwned: false, sheets: 'block',
    });
    // The service base names another host: the overlay has no service and calls nothing.
    await ev('__tuxOverlay.setMode("comments", true); __tuxOverlay.setMode("edit", true); __tuxOverlay.live({ tux: "reload", what: "feedback" })');
    await sleep(300);
    assert.deepEqual(await ev('window.calls.filter(function (u) { return /evil|\\/api\\//.test(u); })'), []);
    assert.equal(await ev('__tuxOverlay.pending().error'), '');
  } finally { await e.done(); }
});
