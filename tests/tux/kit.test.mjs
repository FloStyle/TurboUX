// tux kit: one offline HTML file for an LLM prototype (live-contract.md 9.9). No browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeFixture, manifest } from './helpers/lint-fixture.mjs';
import { runCommand } from './helpers/run-command.mjs';
import { buildKit, checkKit, cssVarName, rulesText } from '../../tux/lib/kit.mjs';
import { loadProject } from '../../tux/lib/project.mjs';

function kitFixture() {
  const fx = makeFixture();
  const p = fx.proj;
  fx.w(join(p, 'project.json'), { ...manifest('demo.menus'), assetDirs: ['img', 'fonts'] });
  mkdirSync(join(p, 'fonts'), { recursive: true });
  writeFileSync(join(p, 'fonts', 'Demo-Regular.ttf'), Buffer.alloc(300, 1));
  writeFileSync(join(p, 'fonts', 'Demo-Italic.ttf'), Buffer.alloc(300, 2));
  writeFileSync(join(p, 'img', 'small.png'), Buffer.alloc(100, 3));
  writeFileSync(join(p, 'img', 'big.png'), Buffer.alloc(70 * 1024, 4));
  fx.w(join(p, 'styles', '00_fonts.css'), "@font-face{font-family:'Demo';src:url(fonts/Demo-Regular.ttf) format('truetype');font-style:normal}\n@font-face{font-family:'Demo';src:url(fonts/Demo-Italic.ttf) format('truetype');font-style:italic}\n");
  fx.w(join(p, 'styles', '01_a.css'), ':root{--accent:#123456}\n.tile{color:#fff;font-size:18px;background:url(img/small.png)}\n.tile .lbl{border-radius:6px}\n.other{color:#000}\n');
  fx.w(join(p, 'rules', 'grid.json'), { design: [1920, 1080], vertical: { margin: 76, columns: 15, columnWidth: 88, gutter: 32 }, horizontal: { lines: [0, 52, 156, 1080] }, tolerance: 0.5 });
  fx.w(join(p, 'rules', 'navigation.json'), { actionBar: { cls: 'bar' }, axes: [{ id: 'LB/RB', role: 'tabs', glyphs: ['Gamepad_LeftShoulder', 'Gamepad_RightShoulder'], pairs: [['A', 'E']] }] });
  mkdirSync(join(p, 'tokens'), { recursive: true });
  fx.w(join(p, 'tokens', 'tokens.json'), { version: 1, revision: 1, groups: { color: [{ name: 'color.white.1', value: '#fff' }], fontSize: [{ name: 'size.18', value: '18px' }], radius: [], fontFamily: [{ name: 'font.demo', value: 'Demo, sans-serif' }] }, near: [] });
  mkdirSync(join(p, 'components', 'templates'), { recursive: true });
  fx.w(join(p, 'components', 'components.json'), { version: 1, revision: 1, components: [
    { id: 'tile', title: 'tile', status: 'mapped', template: 'templates/tile.html', props: [{ name: 'lbl', kind: 'text' }], recipe: { size: [200, 100] } },
    { id: 'anon.div.x', title: 'div x', status: 'candidate', template: 'templates/anon.div.x.html', props: [], recipe: {} },
  ] });
  fx.w(join(p, 'components', 'templates', 'tile.html'), '<div class="tile" onclick="alert(1)"><span class="lbl">Buy</span><img src="img/big.png"><script>x()</script></div>');
  fx.w(join(p, 'components', 'templates', 'anon.div.x.html'), '<div class="x" style="background:url(&quot;img/small.png&quot;)"></div>');
  return fx;
}

test('kit: one ASCII file, no network URL, tokens as variables, fonts, sanitized templates, grid, rules', () => {
  const fx = kitFixture();
  try {
    const { html, stats } = buildKit(loadProject(fx.proj), { date: '2026-12-04T00:00:00Z' });
    assert.deepEqual(checkKit(html), []);
    assert.match(html, /RULES FOR THE MODEL/);
    assert.match(html, /do not invent a game name/i);
    assert.match(html, /--color-white-1: #fff;/);
    assert.match(html, /--font-demo: 'Demo', sans-serif;/);
    assert.equal(stats.fonts.faces, 1, 'the italic face of a family with a normal face is left out');
    assert.match(html, /font\/ttf;base64,/);
    assert.match(html, /<template id="tpl-tile"/);
    assert.doesNotMatch(html, /onclick|<script>x\(\)/, 'templates are sanitized again');
    assert.match(html, /\.tile\{color:#fff/, 'component CSS is in the file');
    assert.doesNotMatch(html, /\.other\{/, 'CSS of other classes is not');
    assert.equal(stats.assets.placeholders, 1, 'a file over 64 KB becomes a placeholder');
    assert.ok(stats.assets.inlined >= 1);
    assert.doesNotMatch(html, /url\(img\/|src="img\//, 'no relative asset reference is left');
    assert.equal((html.match(/class="kit-gv"/g) || []).length, 32);
    assert.equal((html.match(/class="kit-gh"/g) || []).length, 4);
    assert.match(html, /Axis LB\/RB \(tabs\)/);
    assert.match(html, /tpl-anon\.div\.x: div x \[candidate\]/);
    assert.equal(cssVarName('color.white.1'), '--color-white-1');
    const all = buildKit(loadProject(fx.proj), { allFonts: true, candidates: false });
    assert.equal(all.stats.fonts.faces, 2);
    assert.equal(all.stats.components, 1);
  } finally { fx.done(); }
});

test('kit: the rules text never closes its comment; checkKit finds network URLs', () => {
  const t = rulesText({ project: { title: 'x -->' }, grid: null, gridRaw: null, nav: null, tokens: null, components: [], design: [1920, 1080] });
  assert.doesNotMatch(t, /-->/);
  assert.deepEqual(checkKit('<!--RULES FOR THE MODEL--><div id="kit-stage"></div><div id="kit-grid"></div><section id="kit-screen"></section><script id="kit-fit"></script><svg xmlns="http://www.w3.org/2000/svg"></svg>'), []);
  assert.match(checkKit('RULES FOR THE MODEL id="kit-stage" id="kit-grid" id="kit-screen" id="kit-fit" <link href="https://cdn.example/x.css">').join(';'), /network URL/);
});

test('kit command writes the file and reports the size', async () => {
  const fx = kitFixture();
  try {
    const out = join(fx.root, 'out', 'kit.html');
    const r = await runCommand('kit', ['--project', fx.proj, '--out', out]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /fonts: 1 faces/);
    assert.equal(readFileSync(out, 'latin1'), readFileSync(out, 'latin1').replace(/[^\x09\x0a\x0d\x20-\x7e]/g, ''));
  } finally { fx.done(); }
});
