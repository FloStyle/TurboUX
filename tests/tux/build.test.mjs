// build: dev injection, single file (static inline, asset table, patches, lite), and the shim logic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { runCommand, toolDir } from './helpers/run-command.mjs';
import { writeFixture } from './fixtures/legacy-page.mjs';
import { injectHead } from '../../tux/commands/build.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'tux-a2-test-'));

async function fixtureProject(d, patches) {
  const page = writeFixture(join(d, 'src'));
  const proj = join(d, 'proj');
  const s = await runCommand('split', ['--from', page, '--project', proj, '--id', 'fx', '--title', 'Fixture', '--stage', '#S']);
  assert.equal(s.code, 0, s.out);
  const m = JSON.parse(readFileSync(join(proj, 'project.json'), 'utf8'));
  if (patches) m.build = { single: { patches } };
  writeFileSync(join(proj, 'project.json'), JSON.stringify(m, null, 2));
  mkdirSync(join(proj, 'ids'));
  writeFileSync(join(proj, 'ids', 'b.json'), JSON.stringify({ screen: 'b', elements: [] }));
  writeFileSync(join(proj, 'ids', 'a.json'), JSON.stringify({ screen: 'a', elements: [{ id: 'a.x', selector: '.x' }] }));
  writeFileSync(join(proj, 'provenance.json'), JSON.stringify({ version: 1, assets: [], elements: [] }));
  mkdirSync(join(proj, 'rules'));
  writeFileSync(join(proj, 'rules', 'grid.json'), JSON.stringify({ design: [1920, 1080], vertical: { margin: 100, columns: 2, columnWidth: 800, gutter: 120 }, horizontal: { lines: [0, 540, 1080] } }));
  return proj;
}

// The JSON object assigned to window.__TUX__ in the config script.
function readConfig(html) {
  const m = /<script id="tux-config">window\.__TUX__ = ([\s\S]*?);<\/script>/.exec(html);
  assert.ok(m, 'tux-config script present');
  return JSON.parse(m[1]);
}

const FILE_PATCH = [{ find: "if(location.protocol=='file:')", replace: "if(false&&location.protocol=='file:')", count: 1 }];

test('dev build: config at the end of body, overlay switch, harness after the charset meta', async () => {
  const d = tmp();
  try {
    const proj = await fixtureProject(d);
    const r = await runCommand('build', ['--project', proj, '--out', join(d, 'dev'), '--harness']);
    assert.equal(r.code, 0, r.out);
    const html = readFileSync(join(d, 'dev', 'index.html'), 'latin1');
    const cfg = readConfig(html);
    assert.equal(cfg.project.id, 'fx');
    assert.equal(cfg.project.stage.selector, '#S');
    assert.deepEqual(cfg.ids.map(x => x.screen), ['a', 'b'], 'ids files concatenated in name order');
    assert.equal(cfg.provenance.version, 1);
    // One place for the grid: the lines of rules/grid.json (live-contract.md 6.3).
    assert.equal(cfg.project.grid, undefined);
    assert.deepEqual(cfg.grid.v, [0, 100, 900, 1020, 1820, 1920]);
    assert.deepEqual(cfg.grid.h, [0, 540, 1080]);
    assert.equal(cfg.build.mode, 'dev');
    assert.match(cfg.build.sourceSha256, /^[0-9a-f]{64}$/);
    assert.match(cfg.build.tool, /^tux /);
    assert.ok(html.indexOf('id="tux-config"') < html.lastIndexOf('</body>'));
    assert.ok(!html.includes('id="tux-shim"'), 'no shim outside single-file builds');
    const hasOverlay = existsSync(join(toolDir, 'runtime', 'overlay.js'));
    assert.equal(html.includes('<script id="tux-overlay">'), hasOverlay);
    if (existsSync(join(toolDir, 'runtime', 'harness.js'))) assert.match(html, /<head><meta charset="utf-8"><script id="tux-harness">/);
    assert.ok(existsSync(join(d, 'dev', 'img', 'dyn', 'card1.png')), 'asset folders copied');
    const r2 = await runCommand('build', ['--project', proj, '--out', join(d, 'dev2'), '--no-overlay']);
    assert.equal(r2.code, 0);
    assert.ok(!readFileSync(join(d, 'dev2', 'index.html'), 'latin1').includes('tux-overlay'));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('single build: static refs inline, scripts inline, dynamic assets in the table, patch applied', async () => {
  const d = tmp();
  try {
    const proj = await fixtureProject(d, FILE_PATCH);
    const out = join(d, 'one.html');
    const r = await runCommand('build', ['--project', proj, '--single', '--out', out]);
    assert.equal(r.code, 0, r.out);
    const html = readFileSync(out, 'latin1');
    assert.match(html, /<head><meta charset="utf-8"><script id="tux-shim">window\.__TUX_ASSETS__=/);
    assert.ok(!/<script[^>]*\ssrc=/i.test(html), 'no external script left');
    assert.match(html, /window\.LIB = 1;/);
    assert.ok(!html.includes('url(fonts/f.ttf)') && html.includes('url(data:font/ttf;base64,'), 'font inlined in CSS');
    assert.ok(html.includes('url("data:image/png;base64,'), 'quoted CSS url kept quoted');
    assert.ok(html.includes('<img src="data:image/png;base64,'), 'static img in the shell inlined');
    assert.ok(html.includes("if(false&&location.protocol=='file:')"));
    const table = JSON.parse(/window\.__TUX_ASSETS__=(\{[\s\S]*?\});window\.__TUX_SHIM_CONF__/.exec(html)[1]);
    assert.ok(table['img/dyn/card1.png'], 'dynamic asset in the table');
    assert.ok(table['video/clip.mp4'] && table['video/clip.mp4'][0] === 'video/mp4');
    assert.ok(!table['img/static.png'], 'static-only: no script path is a prefix of it (scripts name only img/dyn/)');
    assert.ok(!table['fonts/f.ttf'], 'static-only font is not duplicated in the table');
    assert.ok(!table['vendor/lib.js'], 'inlined script is not duplicated');
    assert.ok(!Object.keys(table).some(k => /Thumbs/.test(k)));
    assert.equal(readConfig(html).build.mode, 'single');

    const lite = join(d, 'lite.html');
    const rl = await runCommand('build', ['--project', proj, '--single', '--lite', '--out', lite]);
    assert.equal(rl.code, 0, rl.out);
    const lt = JSON.parse(/window\.__TUX_ASSETS__=(\{[\s\S]*?\});window\.__TUX_SHIM_CONF__/.exec(readFileSync(lite, 'latin1'))[1]);
    assert.deepEqual(lt['video/clip.mp4'], ['=', '__tux/placeholder.mp4']);
    assert.match(rl.out, /lite: 1 videos/);
    assert.match(rl.out, /a full single file is about/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('single build fails loud when a patch count is wrong', async () => {
  const d = tmp();
  try {
    const proj = await fixtureProject(d, [{ find: 'no such text', replace: 'x', count: 1 }]);
    const r = await runCommand('build', ['--project', proj, '--single', '--out', join(d, 'x.html')]);
    assert.equal(r.code, 1);
    assert.match(r.out, /matches 0 times, expected 1/);
    assert.ok(!existsSync(join(d, 'x.html')));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('injectHead: after <head>, or after an opening charset meta', () => {
  assert.equal(injectHead('<html><head><title>t</title>', 'X'), '<html><head>X<title>t</title>');
  assert.equal(injectHead('<head lang="x">\r\n<meta charset="utf-8"><b>', 'X'), '<head lang="x">\r\n<meta charset="utf-8">X<b>');
});

// The shim in a fake DOM: enough to test the resolver and the hooks without a browser.
function fakeWindow() {
  const acc = (proto, name) => Object.defineProperty(proto, name, { configurable: true, enumerable: true,
    get() { return this['_' + name]; }, set(v) { this['_' + name] = v; } });
  class Node {} acc(Node.prototype, 'textContent');
  class Element extends Node { constructor(n) { super(); this.nodeName = n || 'DIV'; this.attrs = {}; }
    setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return this.attrs[k] ?? null; }
    insertAdjacentHTML(p, h) { this._adj = h; } }
  acc(Element.prototype, 'innerHTML'); acc(Element.prototype, 'outerHTML');
  class HTMLImageElement extends Element {} acc(HTMLImageElement.prototype, 'src');
  class HTMLMediaElement extends Element {} acc(HTMLMediaElement.prototype, 'src');
  class Document {} Document.prototype.write = function (h) { this._w = h; };
  class CSSStyleDeclaration { setProperty(k, v) { this[k] = v; } }
  acc(CSSStyleDeclaration.prototype, 'cssText'); acc(CSSStyleDeclaration.prototype, 'backgroundImage');
  let n = 0;
  const w = { Node, Element, HTMLImageElement, HTMLMediaElement, Document, CSSStyleDeclaration,
    location: { href: 'file:///C:/share/page.html' }, console: { warn() {} },
    atob: s => Buffer.from(s, 'base64').toString('latin1'),
    Blob: class { constructor(p, o) { this.size = p[0].length; this.type = o.type; } },
    URL: { createObjectURL: () => 'blob:null/' + (++n) },
    fetch: async u => 'fetched ' + u };
  w.window = w;
  return w;
}

test('asset shim: resolve, cache, missing list, hooks', () => {
  const w = fakeWindow();
  w.__TUX_ASSETS__ = { 'img/a.png': ['image/png', Buffer.from('png').toString('base64')], '__tux/p.mp4': ['video/mp4', 'AAAA'], 'video/v.mp4': ['=', '__tux/p.mp4'] };
  w.__TUX_SHIM_CONF__ = { dirs: ['img', 'video'] };
  vm.createContext(w);
  vm.runInContext(readFileSync(join(toolDir, 'runtime', 'asset-shim.js'), 'utf8'), w);
  const S = w.__TUX_SHIM__;
  const b = S.resolve('img/a.png');
  assert.match(b, /^blob:/);
  assert.equal(S.resolve('./img/a.png?x=1'), b, 'same blob for the same file');
  assert.equal(S.resolve('file:///C:/share/img/a.png'), b, 'absolute URL under the page folder');
  assert.equal(S.resolve('https://example.com/img/a.png'), 'https://example.com/img/a.png');
  assert.equal(S.resolve('img/none.png'), 'img/none.png');
  assert.deepEqual([...S.missing], ['img/none.png']);
  assert.match(S.resolve('video/v.mp4'), /^blob:/, 'alias entry (lite placeholder)');
  assert.equal(S.original(b), 'img/a.png');

  const el = new w.Element();
  el.innerHTML = '<img src="img/a.png"><i style="background:url(img/a.png) center"></i><video src="video/v.mp4">';
  assert.ok(!el.innerHTML.includes('img/a.png') && !el.innerHTML.includes('video/v.mp4'), el.innerHTML);
  el.insertAdjacentHTML('afterbegin', "<b style='--m:url(img/a.png)'>");
  assert.ok(el._adj.includes(b));
  el.setAttribute('src', 'img/a.png'); assert.equal(el.getAttribute('src'), b);
  el.setAttribute('style', 'background-image:url("img/a.png")'); assert.equal(el.getAttribute('style'), `background-image:url("${b}")`);
  const img = new w.HTMLImageElement('IMG'); img.src = 'img/a.png'; assert.equal(img.src, b);
  const st = new w.CSSStyleDeclaration();
  st.backgroundImage = 'url(img/a.png)'; assert.equal(st.backgroundImage, `url(${b})`);
  st.cssText = 'background:url(img/a.png)'; assert.equal(st.cssText, `background:url(${b})`);
  st.setProperty('--m', "url('img/a.png')"); assert.equal(st['--m'], `url('${b}')`);
  const style = new w.Element('STYLE'); style.textContent = '.x{background:url(img/a.png)}'; assert.ok(style.textContent.includes(b));
  return w.fetch('img/a.png').then(v => assert.equal(v, 'fetched ' + b));
});
