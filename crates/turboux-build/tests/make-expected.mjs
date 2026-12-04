// Regenerates the fixtures and the expected outputs of the turboux-build tests from the
// JavaScript reference (tux/). Plain Node, run by hand from the repository root:
//
//   node crates/turboux-build/tests/make-expected.mjs
//
// The cargo tests read the files this script writes; they never run Node. What is normalized
// (and only that): the build date and the tool name in the page config, the temporary folder in
// report lines, the split date in project.json.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..', '..');
const toolDir = join(root, 'tux');
const FIX = join(here, 'fixtures');
const EXP = join(here, 'expected');
const sha = b => createHash('sha256').update(b).digest('hex');
const { sanitizeTemplate } = await import(pathToFileURL(join(toolDir, 'lib', 'overrides.mjs')).href);
const { parseArgs } = await import(pathToFileURL(join(toolDir, 'lib', 'args.mjs')).href);

// ------------------------------------------------------------------------------------------
// Run a reference command in-process, as the dispatcher does.
async function tux(argv) {
  const name = argv[0];
  const mod = await import(pathToFileURL(join(toolDir, 'commands', `${name}.mjs`)).href);
  const lines = [];
  class Fail extends Error {}
  const ctx = { toolDir, cwd: root, log: m => lines.push(String(m)), fail: m => { throw new Fail(m); } };
  let code;
  try { code = await mod.run(parseArgs(argv.slice(1)), ctx); }
  catch (e) { lines.push(`FAIL: ${e instanceof Fail ? e.message : e.message}`); code = 1; }
  return { code: typeof code === 'number' ? code : 0, lines };
}

// ------------------------------------------------------------------------------------------
// Normalization shared with the Rust tests (tests/common/mod.rs).
export function normalizeHtml(buf) {
  return Buffer.from(buf.toString('latin1').replace(/"date":"[^"]*"/g, '"date":"D"').replace(/"tool":"[^"]*"/g, '"tool":"T"'), 'latin1');
}
// The page size and sha of a build depend on the date and the tool name: masked (the page itself
// is compared after normalizeHtml). Same rule as mask_size in tests/common/mod.rs.
function maskSize(l) {
  if (/^  size \d+ bytes \([^)]*\), sha256 [0-9a-f]{64}$/.test(l)) return '  size <S>';
  for (const key of ['  total ', 'a full single file is about ', 'a --lite build is about ']) {
    const i = l.indexOf(key);
    if (i >= 0) return l.slice(0, i) + key + '<S>';
  }
  return l;
}
const normLine = (l, tmp) => maskSize(l.split(tmp).join('<TMP>').split(root).join('<ROOT>').replace(/\\/g, '/'));
function tree(dir, base = '') {
  const fwd = base.replace(/[\\]/g, '/');
  const out = {};
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        let b = readFileSync(p);
        if (e.name === 'project.json') {
          let t = b.toString('utf8').replace(/"splitAt": "[^"]*"/, '"splitAt": "S"');
          if (fwd) t = t.split(fwd).join('<TMP>');
          b = Buffer.from(t);
        }
        out[relative(dir, p).split('\\').join('/')] = sha(b);
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

// ------------------------------------------------------------------------------------------
// Fixture pages. Written as bytes, so no editor or line-end setting changes them.
const bytes = (n, seed) => { const b = Buffer.alloc(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; b[i] = x >>> 24; } return b; };
const LONG_PNG = bytes(600, 7), LONG_OTF = bytes(900, 11), SHORT_PNG = bytes(30, 3);
const L = s => Buffer.from(s, 'latin1');

function legacyPage({ moduleB = 'function b(){ return 2; }', extraScript = '', withStyle2 = true } = {}) {
  const crlf = '\r\n';
  return L('<!doctype html>' + crlf +
    '<html><head><meta charset="utf-8"><title>Fixture caf\u00c3\u00a9</title>' + crlf +
    '<!-- a comment with <script>not a block</script> inside -->' + crlf +
    '<style>' + crlf + '@font-face{font-family:F;src:url(fonts/f.ttf) format("truetype")}' + crlf +
    `.icon{background:url(data:image/png;base64,${LONG_PNG.toString('base64')})}` + crlf +
    `.tiny{background:url(data:image/png;base64,${SHORT_PNG.toString('base64')})}` + crlf +
    '.bg{background:url("img/bg.png")}' + crlf + '</style>' + crlf +
    '<script src="vendor/lib.js"></script>' + crlf +
    '</head><body>' + crlf +
    '<div id="S"><img src="img/static.png" alt=""></div>' + crlf +
    '<script>' + crlf + '// ===================== DATA LAYER (read 2026-01-01) =====================' + crlf +
    `const FONT='data:font/otf;base64,${LONG_OTF.toString('base64')}';` + '\n' +
    "const PATH='img/dyn/'; function art(i){ return `${PATH}card${i}.png`; }" + '\n' +
    'function render(){ document.getElementById("S").innerHTML = `<img src="${art(1)}"><video src="video/clip.mp4"></video>`; }' + crlf +
    '</script>' + crlf +
    (withStyle2 ? '<style id="late">/* ===== LATE STYLE ===== */ .x{color:red}</style>' + crlf : '') +
    '<script>' + crlf + '// ===================== MODULE B =====================' + crlf + moduleB + crlf +
    "if(location.protocol=='file:')document.body.insertAdjacentHTML('afterbegin','<div>use a server</div>');" + crlf +
    '</script>' + crlf + extraScript +
    '<script>render();</script>' + '\n' +
    '</body></html>' + crlf);
}

function writeLegacySrc(dir, page) {
  for (const d of ['img/dyn', 'fonts', 'video', 'vendor']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'img', 'bg.png'), bytes(64, 1));
  writeFileSync(join(dir, 'img', 'static.png'), bytes(64, 2));
  writeFileSync(join(dir, 'img', 'dyn', 'card1.png'), bytes(64, 3));
  writeFileSync(join(dir, 'fonts', 'f.ttf'), bytes(128, 4));
  writeFileSync(join(dir, 'video', 'clip.mp4'), bytes(4096, 5));
  writeFileSync(join(dir, 'vendor', 'lib.js'), 'window.LIB = 1;\n');
  writeFileSync(join(dir, 'img', 'Thumbs.db'), 'junk');
  writeFileSync(join(dir, 'page.html'), page);
}

// A canonical data URI of exactly n characters. The base64 text has a length that is a multiple
// of 4, so the 22-character png header gives 510 and 514, the 23-character webp header 511, 515.
function dataUriOfLength(n, mime = 'image/png') {
  const head = `data:${mime};base64,`;
  const want = n - head.length;
  if (want % 4) throw new Error(`no canonical data URI of ${n} characters for ${mime}`);
  const uri = head + bytes((want / 4) * 3, 99).toString('base64');
  if (uri.length !== n) throw new Error('length');
  return uri;
}

// Awkward pages: every construct that a scanner can get wrong. Each must split and build back
// byte for byte, and split into the same files as the reference.
function awkwardPages() {
  const pages = {};
  pages['mixed-eol'] = L('<html>\r\n<head>\n<style>\r\na{}\n</style>\r<script>\rvar a=1;\r\n</script>\n</head></html>');
  pages['script-in-string'] = L('<script>var s = "</scr" + "ipt>"; var t = \'<\\/script>\';</script><script>x()</script>');
  pages['comment-tags'] = L('<!-- <style>x{}</style> --><!--><script>a()</script><!-- <script> --><style>b{}</style><!-- unclosed <script>c</script>');
  pages['non-utf8'] = Buffer.concat([L('<p>'), Buffer.from([0xff, 0xfe, 0x80, 0x00, 0xc3]), L('</p><script>var x="'), Buffer.from([0xe9, 0xff, 0x0d]), L('";</script><style>/*'), Buffer.from([0xa0, 0x85]), L('*/</style>')]);
  pages['empty-blocks'] = L('<script></script><style></style><script> </script><style>\r\n \t</style><script>\n</script>');
  pages['templates-regex'] = L('<script>\nconst a = `x ${ `y ${ `z ${1}` }` } }`;\nconst r = /[/]<\\/script>/g; let d = 4 / 2 / 1;\nfunction f(){ return /a}/.test("}") }\nconst o = { "}": "{" }\n</script>');
  pages['uppercase-nbsp'] = Buffer.concat([L('<SCRIPT>A()</SCRIPT ><Style>b{}</STYLE><script'), Buffer.from([0xa0]), L('type="x">c()</script><scripts>no</scripts><script/>d()</script>')]);
  pages['data-uri-limits'] = L(`<style>.a{background:url(${dataUriOfLength(510)})}.b{background:url(${dataUriOfLength(514)})}.c{background:url(${dataUriOfLength(511, 'image/webp')})}.d{background:url(${dataUriOfLength(515, 'image/webp')})}</style>` +
    `<script>var u="data:image/png;base64,${'A'.repeat(599)}B=";var k="data:text/x-unknown;base64,${bytes(600, 5).toString('base64')}";var p="data:image/png;base64,${bytes(600, 6).toString('base64')}"</script>`);
  pages['external-and-attrs'] = L('<script src="a.js">ignored()</script><script data-src="x">counted()</script><script id="my-tool">t()</script><script type="module" id=\'q\'>q()</script><style id=loopcss>z{}</style>');
  pages['banners'] = L('<script>/* ===== ONE (x) ===== */a()</script><script>// ====== Two "quoted" + more ======\nb()</script><style>/* === === */c{}</style><script>// no banner\n// ===== \n9 + 1</script>');
  pages['cr-only'] = L('<html>\r<script>\rfunction a(){}\rconst b = 1\rclass C {}\r</script>\r</html>\r');
  pages['attr-gt'] = L('<script title="a>b">x()</script><style media="(min-width:1px)">s{}</style>');
  return pages;
}
// Pages whose split fails: the expected message.
const FAILING = {
  'unclosed-script': L('<script>never closed'),
  'token-inside': L('<script>"tux-embedded:000000000000.png"</script>'),
  'placeholder-inside': L('<!--tux:script modules/01_a.js-->'),
  'marker-inside': L('<script>/*tux:chunk 1*/x</script>'),
};

// ------------------------------------------------------------------------------------------
// Templates of the sanitizer table. "same": the output must equal the reference (clean input).
const TEMPLATES = [
  { same: true, html: '<div class="badge"><span data-tux-prop="label">New</span></div>' },
  { same: true, html: '\n  <div class="a" style="left:1px;top:2px" >\n   <!-- note -->\n   <img src="img/a.png" alt="" /><br/>\n  </div>\n' },
  { same: true, html: '<svg viewBox="0 0 24 24" preserveAspectRatio="none"><defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#fff"/></linearGradient><clipPath id="c"><rect x="0" y="0" width="5" height="5" rx="1"/></clipPath></defs><g clip-path="url(#c)"><path d="M0 0L5 5Z" fill="url(#g)" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/><circle cx="1" cy="1" r="1"/><polygon points="0,0 1,1"/><text x="1" y="2" font-size="3" text-anchor="middle">T</text></g></svg>' },
  { same: true, html: '<div class="badge" onclick="x()"><span data-tux-prop="label">New</span><script>alert(1)</script></div>' },
  { same: true, html: '<a href="javascript:alert(1)" class="x">go</a><img src="img/b.png" onerror="alert(1)">' },
  { same: true, html: '<div><h3 title="t">Head</h3><em>e</em><b>b</b><i>i</i><canvas width="10" height="10"></canvas></div>' },
  { same: false, html: '<scr<script>x</script>ipt>alert(1)</script>' },
  { same: false, html: '<img src=x onerror=alert(1)//>' },
  { same: false, html: '<svg><script>alert(1)</script><animate attributeName="href" to="javascript:alert(1)"/></svg>' },
  { same: false, html: '<a href="jav&#x09;ascript:alert(1)">x</a><a href="&#106;avascript:alert(1)">y</a><a href="java&Tab;script&colon;alert(1)">z</a>' },
  { same: false, html: '<iframe srcdoc="<script>alert(1)</script>"></iframe><object data="x"></object><embed src="x">' },
  { same: false, html: '<div style="background:url(javascript:alert(1))">a</div><div style="width:expression(alert(1))">b</div>' },
  { same: false, html: '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)></style></mglyph></table></mtext></math>' },
  { same: false, html: '<form action="https://x"><button formaction="javascript:x">b</button><input onfocus="x" autofocus></form>' },
  { same: false, html: '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">d</a><img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">' },
  { same: false, html: '<!--><script>alert(1)</script>--><div/onclick=alert(1)>x</div>' },
  { same: false, html: '<style>@import "x"; *{background:red}</style><link rel="stylesheet" href="x"><meta http-equiv="refresh" content="0;url=javascript:alert(1)"><base href="https://x/">' },
  { same: false, html: '<div title="a" onmouseover = \'x()\' ONCLICK=y()>t</div>' },
  { same: false, html: '<template><script>alert(1)</script></template><noscript><img src=x onerror=alert(1)></noscript>' },
  { same: false, html: '<<img src=x onerror=alert(1)>script>alert(1)<</script>/script>' },
  { same: false, html: '<svg><a xlink:href="javascript:alert(1)"><text>t</text></a><use href="data:image/svg+xml,x"/></svg>' },
  { same: false, html: '<div unclosed="<script>alert(1)</script>' },
  { same: false, html: '<p>text with < and > and &lt;script&gt;</p>' },
];

// ------------------------------------------------------------------------------------------
async function main() {
  rmSync(FIX, { recursive: true, force: true });
  rmSync(EXP, { recursive: true, force: true });
  mkdirSync(join(FIX, 'pages'), { recursive: true });
  mkdirSync(EXP, { recursive: true });
  writeFileSync(join(here, '.gitattributes'), '# Fixtures and expected outputs are bytes: no line-end conversion.\nfixtures/** -text\nexpected/** -text\n');
  const tmp = mkdtempSync(join(tmpdir(), 'rc2-expected-'));
  const { splitHtml, scanBlocks, slugFor } = await import(pathToFileURL(join(toolDir, 'lib', 'legacy-html.mjs')).href);
  try {
    // 1. Pages: split results of the reference.
    const pages = { legacy: legacyPage(), ...awkwardPages() };
    const splits = {};
    for (const [name, buf] of Object.entries(pages)) {
      writeFileSync(join(FIX, 'pages', `${name}.html`), buf);
      const s = splitHtml(buf.toString('latin1'));
      splits[name] = {
        shell: sha(L(s.shell)),
        parts: s.parts.map(p => ({ kind: p.kind, file: p.file, sha256: sha(L(p.content)) })),
        embedded: [...s.embedded].map(([n, b]) => ({ name: n, sha256: sha(b) })),
        blocks: scanBlocks(buf.toString('latin1')).map(b => [b.tag, b.openStart, b.bodyStart, b.bodyEnd, b.closeEnd, b.external]),
      };
    }
    for (const [name, buf] of Object.entries(FAILING)) {
      writeFileSync(join(FIX, 'pages', `fail-${name}.html`), buf);
      let msg = null;
      try { splitHtml(buf.toString('latin1')); } catch (e) { msg = e.message; }
      splits[`fail-${name}`] = { error: msg };
    }
    writeFileSync(join(EXP, 'splits.json'), JSON.stringify(splits, null, 1) + '\n');
    const slugs = [['// ===== MAIN "WELCOME" + PASS (notes) =====\n', '', 'script'], ['body{}', ' id="loopcss"', 'style'], ['/* x */ 9 // y\n', '', 'script'],
      ['aaaaaaaaaa-bbbbbbbbbb-cccccccccc-dddddddddd-eeee', '', 'script'], ['// ===== caf\u00c3\u00a9 \u00ff (a) "b" =====', '', 'script'], ['  \n', ' data-id="zz"', 'style']];
    writeFileSync(join(EXP, 'slugs.json'), JSON.stringify(slugs.map(([b, a, t]) => [b, a, t, slugFor(b, a, t)]), null, 1) + '\n');

    // 2. Legacy source folders and the re-split scenario (split.test.mjs).
    const v1 = join(FIX, 'legacy-v1'), v2 = join(FIX, 'legacy-v2'), v3 = join(FIX, 'legacy-v3'), v4 = join(FIX, 'legacy-v4');
    writeLegacySrc(v1, legacyPage());
    writeLegacySrc(v2, legacyPage({ moduleB: 'function b(){ return 3; }', extraScript: '<script>// ===== NEW TOOL =====\r\nwindow.t=1;</script>\r\n', withStyle2: false }));
    writeFileSync(join(v2, 'img', 'new.png'), 'x');
    writeLegacySrc(v3, legacyPage({ moduleB: 'function b(){ return 3; }' }));
    writeLegacySrc(v4, legacyPage({ moduleB: 'function b(){ return 4; }' }));
    writeFileSync(join(FIX, 'groups.json'), JSON.stringify({ version: 1, groups: [{ group: 'screens/demo', match: '^(art|render)$' }, { group: 'screens/b', match: '^MODULE', on: 'banner' }] }));
    const scenario = [
      { do: [{ copyDir: 'legacy-v1', to: 'src' }], run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj', '--id', 'fx', '--stage', '#S'] },
      { run: ['build', '--project', '<TMP>/proj', '--exact', '--out', '<TMP>/exact.html', '--verify'] },
      { do: [{ write: 'proj/states.json', text: '{"keep":1}' }, { write: 'proj/ids/a.json', text: '{"screen":"a"}' }, { write: 'proj/provenance.json', text: '{"version":1}' }, { copyDir: 'legacy-v2', to: 'src' }],
        run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj'] },
      { run: ['build', '--project', '<TMP>/proj', '--exact', '--out', '<TMP>/exact.html', '--verify'] },
      { run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj'] },
      { do: [{ write: 'proj/modules/04_render.js', text: 'render(); // project edit\n' }], run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj', '--no-assets'] },
      { do: [{ write: 'proj/modules/03_module-b.js', text: 'function b(){ return 99; } // project\n' }, { copyDir: 'legacy-v3', to: 'src' }],
        run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj', '--no-assets'] },
      { run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj', '--no-assets', '--ours', '03_module-b.js'] },
      { do: [{ copyDir: 'legacy-v4', to: 'src' }], run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj', '--no-assets'] },
      { run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj', '--no-assets', '--theirs', 'modules/03_module-b.js'] },
      { run: ['build', '--project', '<TMP>/proj', '--exact', '--out', '<TMP>/exact.html', '--verify'] },
      { run: ['build', '--project', '<TMP>/proj', '--out', '<TMP>/dev', '--harness'] },
      { run: ['build', '--project', '<TMP>/proj', '--single', '--out', '<TMP>/one.html'] },
      { run: ['build', '--project', '<TMP>/proj', '--single', '--lite', '--out', '<TMP>/lite.html'] },
      { do: [{ copyFile: 'groups.json', to: 'groups.json' }], run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj', '--granularity', 'declaration', '--groups', '<TMP>/groups.json', '--dry-run'] },
      { run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj', '--granularity', 'declaration', '--groups', '<TMP>/groups.json', '--theirs', 'all'] },
      { run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj', '--groups', '<TMP>/groups.json'] },
      { run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj', '--granularity', 'declaration', '--groups', '<TMP>/missing.json'] },
      { run: ['build', '--project', '<TMP>/proj', '--exact', '--out', '<TMP>/exact.html', '--verify'] },
      { run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj', '--granularity', 'file'] },
      { run: ['build', '--project', '<TMP>/proj', '--exact', '--out', '<TMP>/exact.html', '--verify'] },
      { do: [{ write: 'proj/modules/04_render.js', text: 'changed()' }], run: ['build', '--project', '<TMP>/proj', '--exact', '--out', '<TMP>/exact.html', '--verify'] },
      { run: ['split', '--project', '<TMP>/proj', '--no-assets'] },
      { run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj', '--no-assets', '--set-source-path', '--theirs', 'all'] },
      { run: ['split', '--project', '<TMP>/proj', '--no-assets'] },
      { run: ['split', '--from', '<TMP>/src/page.html', '--project', '<TMP>/proj', '--granularity', 'lines'] },
      { run: ['build', '--project', '<TMP>/proj', '--out', '<TMP>/x', '--lite'] },
      { run: ['build', '--project', '<TMP>/nothing', '--out', '<TMP>/x'] },
      { run: ['split', '--from', '<TMP>/none.html', '--project', '<TMP>/p2'] },
    ];
    writeFileSync(join(FIX, 'scenario.json'), JSON.stringify(scenario, null, 1) + '\n');
    const results = [];
    const sdir = join(tmp, 'scenario');
    mkdirSync(sdir, { recursive: true });
    for (const step of scenario) {
      for (const a of step.do || []) {
        if (a.copyDir) cpSync(join(FIX, a.copyDir), join(sdir, a.to), { recursive: true });
        if (a.copyFile) cpSync(join(FIX, a.copyFile), join(sdir, a.to));
        if (a.write) { mkdirSync(dirname(join(sdir, a.write)), { recursive: true }); writeFileSync(join(sdir, a.write), a.text); }
      }
      const argv = step.run.map(x => x.replace('<TMP>', sdir).replace('<FIX>', FIX));
      const r = await tux(argv);
      const outs = {};
      for (const f of ['exact.html', 'one.html', 'lite.html', 'dev/index.html']) if (existsSync(join(sdir, f))) outs[f] = sha(normalizeHtml(readFileSync(join(sdir, f))));
      results.push({ code: r.code, lines: r.lines.map(l => normLine(l, sdir)), proj: tree(join(sdir, 'proj'), sdir), outs });
      for (const f of ['exact.html', 'one.html', 'lite.html']) rmSync(join(sdir, f), { force: true });
      rmSync(join(sdir, 'dev'), { recursive: true, force: true });
    }
    writeFileSync(join(EXP, 'scenario.json'), JSON.stringify(results, null, 1) + '\n');

    // 3. Demo builds.
    const demo = join(root, 'examples', 'live-demo');
    const demoBuilds = {};
    for (const [name, flags] of Object.entries({ exact: ['--exact', '--verify'], dev: [], harness: ['--harness', '--no-overlay'], noovr: ['--no-overrides'], single: ['--single'], lite: ['--single', '--lite'] })) {
      const out = join(tmp, 'demo-' + name, name === 'dev' || name === 'harness' || name === 'noovr' ? '' : 'page.html');
      const r = await tux(['build', '--project', demo, ...flags, '--out', out]);
      const file = existsSync(join(out, 'index.html')) ? join(out, 'index.html') : out;
      demoBuilds[name] = { flags, code: r.code, lines: r.lines.map(l => normLine(l, tmp)), sha256: sha(normalizeHtml(readFileSync(file))) };
    }
    writeFileSync(join(EXP, 'demo-builds.json'), JSON.stringify(demoBuilds, null, 1) + '\n');
    // Declaration split of the demo page with two catch-all groups (chunks.test.mjs).
    const demoSplit = join(tmp, 'demo-split');
    writeFileSync(join(tmp, 'demo-groups.json'), JSON.stringify({ groups: [{ group: 'g/a-m', match: '^[a-mA-M_]' }, { group: 'g/rest', match: '.' }] }));
    const ds = await tux(['split', '--from', join(demo, 'source', 'demo.html'), '--project', demoSplit, '--granularity', 'declaration', '--groups', join(tmp, 'demo-groups.json'), '--no-assets', '--id', 'd']);
    writeFileSync(join(FIX, 'demo-groups.json'), JSON.stringify({ groups: [{ group: 'g/a-m', match: '^[a-mA-M_]' }, { group: 'g/rest', match: '.' }] }));
    writeFileSync(join(EXP, 'demo-split.json'), JSON.stringify({ code: ds.code, lines: ds.lines.map(l => normLine(l, tmp)), tree: tree(demoSplit) }, null, 1) + '\n');

    // 4. Live project: the demo with components, tokens, overrides, flow and hostile values.
    const extra = join(FIX, 'live-extra');
    writeLiveExtra(extra);
    const live = join(tmp, 'live');
    cpSync(demo, live, { recursive: true });
    cpSync(extra, live, { recursive: true });
    const liveBuilds = {};
    for (const [name, flags] of Object.entries({ dev: [], single: ['--single'], noovr: ['--no-overrides'], golden: ['--golden', '<TMP>/none'] })) {
      const out = join(tmp, 'live-' + name, 'index.html');
      const r = await tux(['build', '--project', live, ...flags.map(f => f.replace('<TMP>', tmp)), '--out', out]);
      const html = normalizeHtml(readFileSync(out));
      const cfg = /<script id="tux-config">window\.__TUX__ = ([\s\S]*?);<\/script>/.exec(html.toString('latin1'))[1];
      liveBuilds[name] = { flags, code: r.code, lines: r.lines.map(l => normLine(l, tmp)), sha256: sha(html) };
      writeFileSync(join(EXP, `live-${name}.config.json`), cfg + '\n');
    }
    writeFileSync(join(EXP, 'live-builds.json'), JSON.stringify(liveBuilds, null, 1) + '\n');

    // 4b. Random pages: the split and the declaration split of the reference (statement cutter).
    const { splitHtmlByDeclaration } = await import(pathToFileURL(join(toolDir, 'lib', 'legacy-html.mjs')).href);
    const { compileGroups } = await import(pathToFileURL(join(toolDir, 'lib', 'chunks.mjs')).href);
    const groupsDoc = { groups: [{ group: 'g/a-m', match: '^[a-mA-M_]' }, { group: 'g/b', match: 'BANNER', on: 'banner' }, { group: 'g/rest', match: '.' }] };
    const rules = compileGroups(groupsDoc);
    const random = [];
    let seed = 12345;
    const rnd = n => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed >>> 8) % n; };
    const JS_PIECES = ['// ===== BANNER A =====', '/* ===== BANNER B (x) ===== */', 'const a = `x ${ `y ${ {k: `z`}.k }` }` ;', 'var s = "</scr" + "ipt>";',
      "const re = /[/}]+\\/x/g; let d = 4 / 2 / x;", 'function f(a){ if (a) { return /}/.test(a) } }', '/* comment { ( [ */', "class K { m(){ return '}' } }",
      'noSemi = 1', 'async  function g(){ await x }', "window.listHtml = function(){ return '{'; };", 'let t = `unterminated ${', 'x = a\n/b/g.exec(c)',
      "'open string", 'return /re', '}}})', 'if (x) /re/.test(y)', 'obj.a.b = 2; obj.c == 3', 'export const z = 1', 'let\u00a0w = 2', 'const u = `a\\`b${"}"}`',
      'a = b\n(c)', 'label: for (;;) { break label }', 'var q = 1 /* x */ / 2', 'do { x() } while (y)', '++i\n--j'];
    const EOLS = ['\n', '\r\n', '\r', '', '\n\n'];
    for (let i = 0; i < 160; i++) {
      let js = '';
      const n = rnd(14) + 1;
      for (let k = 0; k < n; k++) js += JS_PIECES[rnd(JS_PIECES.length)] + EOLS[rnd(EOLS.length)];
      let html = rnd(2) ? '<!doctype html>\r\n' : '';
      html += `<script>${js}</script>`;
      if (rnd(2)) html += `<style>a{}</style><script id="t${i}">${JS_PIECES[rnd(JS_PIECES.length)]}</script>`;
      const buf = L(html);
      const s = splitHtml(html);
      const d = splitHtmlByDeclaration(html, rules);
      const parts = x => x.parts.map(p => [p.file, sha(L(p.content))]);
      random.push({ page: buf.toString('base64'), shell: sha(L(s.shell)), parts: parts(s), declShell: sha(L(d.shell)), decl: parts(d) });
    }
    writeFileSync(join(FIX, 'random-groups.json'), JSON.stringify(groupsDoc));
    writeFileSync(join(EXP, 'random-pages.json'), JSON.stringify(random, null, 1) + '\n');

    // 5. Sanitizer table.
    writeFileSync(join(FIX, 'templates.json'), JSON.stringify(TEMPLATES, null, 1) + '\n');
    writeFileSync(join(EXP, 'templates.json'), JSON.stringify(TEMPLATES.map(t => sanitizeTemplate(t.html)), null, 1) + '\n');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log('fixtures and expected outputs written to', relative(root, here));
}

// Files laid over a copy of the demo project.
function writeLiveExtra(dir) {
  const w = (f, v) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
  const demo = join(root, 'examples', 'live-demo');
  const manifest = JSON.parse(readFileSync(join(demo, 'project.json'), 'utf8'));
  // Hostile values: they must not close the config script or open a comment.
  manifest.title = 'Live demo </script><script>alert(1)</script> <!-- \u2028\u2029 caf\u00e9 \ud83d\ude00';
  manifest.runtime.note = '</SCRIPT><!--';
  w('project.json', JSON.stringify(manifest, null, 2) + '\n');
  const flow = JSON.parse(readFileSync(join(demo, 'flow.json'), 'utf8'));
  flow.screens[0].when = "page == 'title' && '</script>'";
  flow.screens[1].when = ' ';
  flow.screens[2].when = 'page == "x"';
  flow.screenOrder = [flow.screens[2].id, 'nope', flow.screens[2].id, flow.screens[0].id];
  flow.screens.push({ id: 'extra', title: '', states: [] });
  w('flow.json', flow);
  const states = JSON.parse(readFileSync(join(demo, 'states.json'), 'utf8'));
  states.defaults = { before: ['x = 1'], settleMs: '250' };
  states.states[0].before = ['y = 2'];
  states.states[0].settleMs = null;
  states.states[0].expect = 'ok </script>';
  states.states.push({ id: 'orphan.state', setup: [{ advance: 5 }], screen: 'free' }, null, { title: 'no id' });
  w('states.json', states);
  w('rules/grid.json', { design: [1920, 1080], vertical: { margin: 76, columns: 15, columnWidth: 88, gutter: 32, extra: [960, 960, -0] }, horizontal: { lines: [0, 52, 1080, 52] }, step: 4, tolerance: 1 });
  w('components/templates/badge.html', '<div class="badge" onclick="x()"><span data-tux-prop="label">New</span><script>alert(1)</script></div>\n');
  w('components/templates/card.html', '<!-- card -->\n<div class="card" style="left:1px" >\n  <img src="img/logo.svg" alt="" /><br/>\n  <svg viewBox="0 0 4 4"><path d="M0 0L4 4"/></svg>\n</div>\n');
  w('components/templates/empty.html', '<!-- nothing -->');
  w('components/components.json', { version: 1, revision: 1, components: [
    { id: 'badge', title: 'Badge </script>', template: 'templates/badge.html', props: [{ name: 'label', kind: 'text', selector: '[data-tux-prop=label]' }, { name: 'bad name', kind: 'text' }, { name: 'img', kind: 'image', selector: 'a{' }, { name: 'x', kind: 'video' }], status: 'mapped', pattern: 'p'.repeat(130) },
    { id: 'card', template: 'templates/card.html', props: [], status: 'candidate' },
    { id: 'escape', title: 'Escape', template: '../../secret.html', props: [] },
    { id: 'empty', template: 'templates/empty.html' },
    { id: 'missing', template: 'templates/none.html' },
    { id: 'cand', title: 'Candidate', template: null, status: 'candidate' },
    { id: 'bad id!', template: 'templates/badge.html' },
  ] });
  w('tokens/tokens.json', { version: 1, revision: 1, groups: {
    color: [{ name: 'color.red', value: '#f00', uses: 3 }, { name: 'color.blue', value: ' #00f ', uses: '7' }, { name: 'bad', value: 'url(x)' }, { name: 'c<', value: '#fff' }, { name: 'color.z', value: 'red', uses: 3 }],
    fontSize: [{ name: 'size.1', value: '20px' }, { name: 'size.bad', value: '20em' }],
    radius: [{ name: 'r.1', value: '4px 8px' }],
    fontFamily: [{ name: 'f.1', value: '"Arial", sans-serif' }, { name: 'f.bad', value: 'a;b' }],
  }, near: [] });
  const recordId = t => { const key = t.id ? 'id:' + t.id + (t.index ? '#' + t.index : '') : 'path:' + (t.path || ''); let h = 0x811c9dc5; const s = key + '|*'; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return 'o-' + ('0000000' + h.toString(16)).slice(-8); };
  const set1 = { target: { id: 'menu.play' }, css: { translate: '5px 0px', backgroundColor: '#123' }, author: 'ann', date: '2026-12-03T00:00:00.000Z', status: 'pending', note: 'n </script>' };
  set1.id = recordId(set1.target);
  const set2 = { target: { path: '#stage > div:nth-child(2)' }, text: 'Hello \u2028 </script>', date: '2026-12-03T00:00:00.000Z', status: 'requested' };
  set2.id = recordId(set2.target);
  const rejected = { target: { path: '#x' }, css: { color: 'red' }, date: '2026-12-03T00:00:00.000Z', status: 'rejected' };
  rejected.id = recordId(rejected.target);
  w('overrides.json', { version: 1, revision: 7, records: [
    set1, set2, rejected,
    { op: 'insert', id: 'i-abcdef1', component: 'badge', target: { path: '#stage' }, css: { translate: '1px 2px' }, date: '2026-12-03T00:00:00.000Z', status: 'pending', text: { label: 'Hi' } },
    { op: 'insert', id: 'i-abcdef2', component: 'nope', target: { path: '#stage' }, date: '2026-12-03T00:00:00.000Z' },
    { target: { id: 'menu.play' }, css: { color: 'url(x)' } },
    { ...set1 },
  ] });
}

await main();
