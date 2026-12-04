// Finer modules (lib/chunks.mjs): statement cutter, grouping, lossless join, and split
// --granularity declaration end to end with build --exact. No browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { runCommand } from './helpers/run-command.mjs';
import { writeFixture } from './fixtures/legacy-page.mjs';
import { scanStatements, declaredNames, cutScript, compileGroups, chunkParts, joinChunks, parseChunkFile } from '../../tux/lib/chunks.mjs';
import { assemble, splitHtmlByDeclaration } from '../../tux/lib/legacy-html.mjs';
import { parityPages } from './helpers/projects.mjs';

const sha = b => createHash('sha256').update(b).digest('hex');

const JS = [
  '// ===== HOME SCREEN =====',
  'const A = { x: 1, y: "}" };',
  'function homeOpen(){ return `a ${ { b: `c ${1}` }.b } }`; }',
  'const re = /[/}]+/g; let k = 2 / 3;',
  '/* banner-less block */',
  'function listOpen(){',
  '  if (x) { return 1 }',
  '}',
  'window.listHtml = function(){ return \'{\'; }',
  'const noSemi = 1',
  'const next = 2',
  '// ===== STORE TOOLS =====',
  'render();',
  '',
].join('\r\n');

test('cutter: statements at top level only, strings, templates and regex do not cut', () => {
  const { cuts, skeleton } = scanStatements(JS);
  assert.equal(skeleton.length, JS.length);
  const pieces = [0, ...cuts, JS.length].slice(0, -1).map((a, i, arr) => JS.slice(a, i + 1 < arr.length ? arr[i + 1] : JS.length));
  assert.equal(pieces.join(''), JS);
  const names = pieces.map(p => declaredNames(scanStatements(p).skeleton));
  assert.deepEqual(names.filter(n => n.length), [['A'], ['homeOpen'], ['re', 'k'], ['listOpen'], ['window.listHtml'], ['noSemi'], ['next']]);
  // The comment line above a declaration goes with it.
  assert.ok(pieces.some(p => p.startsWith('/* banner-less block */') && p.includes('function listOpen')));
});

test('grouping: first rule wins, banner rules, script filter, adjacent chunks merge', () => {
  const rules = compileGroups({ groups: [
    { group: 'screens/list', match: '^(list|window\\.list)', on: 'name' },
    { group: 'screens/home', match: '^HOME', on: 'banner' },
    { group: 'never', match: '.', script: '^nomatch' },
  ] });
  const chunks = cutScript(JS, rules, 'modules/01_a.js');
  assert.equal(chunks.map(c => c.text).join(''), JS);
  assert.deepEqual(chunks.map(c => c.group), ['screens/home', 'screens/list', 'screens/home', null]);
  assert.throws(() => compileGroups({ groups: [{ group: '../x', match: 'a' }] }), /groups\[0\]\.group/);
  assert.throws(() => compileGroups({ groups: [{ group: 'a', match: '(' }] }), /groups\[0\]/);
});

test('chunkParts + joinChunks: group files shared by scripts join back per script', () => {
  const rules = compileGroups({ groups: [{ group: 'screens/home', match: '^home' }] });
  const parts = [
    { kind: 'style', file: 'styles/01_a.css', content: 'a{}' },
    { kind: 'script', file: 'modules/02_a.js', content: 'var x=1;\nfunction homeA(){}\nvar y=2;\n' },
    { kind: 'script', file: 'modules/03_b.js', content: 'function homeB(){}\nvar z=3;\n' },
  ];
  const r = chunkParts(parts, rules);
  const files = new Map(r.parts.map(p => [p.file, p.content]));
  assert.deepEqual([...r.placeholders], [['modules/02_a.js', 'modules/02_a.chunks.json'], ['modules/03_b.js', 'modules/03_b.chunks.json']]);
  const home = parseChunkFile(files.get('modules/screens.home.js'));
  assert.deepEqual([...home.keys()], [2, 4]);
  assert.equal(joinChunks(files.get('modules/02_a.chunks.json'), f => files.get(f)), parts[1].content);
  assert.equal(joinChunks(files.get('modules/03_b.chunks.json'), f => files.get(f)), parts[2].content);
  // A lost chunk is an error, never a silent gap.
  const broken = new Map(files); broken.set('modules/screens.home.js', '/*tux:chunk 4*/function homeB(){}\n');
  assert.throws(() => joinChunks(files.get('modules/02_a.chunks.json'), f => broken.get(f)), /chunk 2 is missing/);
  assert.throws(() => parseChunkFile('x/*tux:chunk 1*/'), /must start/);
});

test('split --granularity declaration: exact build is byte equal, re-split is stable', async () => {
  const d = mkdtempSync(join(tmpdir(), 'tux-e1-chunks-'));
  try {
    const page = writeFixture(join(d, 'src'));
    const proj = join(d, 'proj');
    writeFileSync(join(d, 'groups.json'), JSON.stringify({ version: 1, groups: [{ group: 'screens/demo', match: '^(art|render)$' }] }));
    const s = await runCommand('split', ['--from', page, '--project', proj, '--granularity', 'declaration', '--groups', join(d, 'groups.json')]);
    assert.equal(s.code, 0, s.out);
    const mods = readdirSync(join(proj, 'modules')).sort();
    assert.ok(mods.includes('screens.demo.js') && mods.includes('02_data-layer.chunks.json'), mods.join(' '));
    assert.match(readFileSync(join(proj, 'shell.html'), 'latin1'), /<!--tux:script modules\/02_data-layer\.chunks\.json-->/);
    assert.match(readFileSync(join(proj, 'modules', 'screens.demo.js'), 'latin1'), /^\/\*tux:chunk \d+\*\//);
    const m = JSON.parse(readFileSync(join(proj, 'project.json'), 'utf8'));
    assert.equal(m.split.granularity, 'declaration');
    const shellText = readFileSync(join(proj, 'shell.html'), 'latin1');
    const back = assemble(shellText, f => readFileSync(join(proj, f), 'latin1'), n => readFileSync(join(proj, 'embedded', n)));
    assert.equal(sha(Buffer.from(back, 'latin1')), sha(readFileSync(page)));
    const out = join(d, 'exact.html');
    const b = await runCommand('build', ['--project', proj, '--exact', '--out', out, '--verify']);
    assert.equal(b.code, 0, b.out);
    assert.equal(sha(readFileSync(out)), sha(readFileSync(page)));
    // The granularity of the last split is the default of the next one.
    const again = await runCommand('split', ['--from', page, '--project', proj, '--groups', join(d, 'groups.json')]);
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /files written: 0/);
    // Back to one file per block: the group files go away, the build stays exact.
    const flat = await runCommand('split', ['--from', page, '--project', proj, '--granularity', 'file']);
    assert.equal(flat.code, 0, flat.out);
    assert.ok(!existsSync(join(proj, 'modules', 'screens.demo.js')));
    assert.equal((await runCommand('build', ['--project', proj, '--exact', '--out', out, '--verify'])).code, 0);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('splitHtmlByDeclaration refuses a page that holds a chunk marker', () => {
  assert.throws(() => splitHtmlByDeclaration('<script>/*tux:chunk 1*/x</script>', []), /cannot split/);
});

test('declaration split of the parity pages joins back byte for byte', () => {
  const pages = parityPages();
  const rules = compileGroups({ groups: [{ group: 'g/a-m', match: '^[a-mA-M_]' }, { group: 'g/rest', match: '.' }] });
  for (const page of pages) {
    const html = readFileSync(page, 'latin1');
    const s = splitHtmlByDeclaration(html, rules);
    const files = new Map(s.parts.map(p => [p.file, p.content]));
    const back = assemble(s.shell, f => files.get(f), n => s.embedded.get(n));
    assert.equal(sha(Buffer.from(back, 'latin1')), sha(readFileSync(page)), page);
    assert.ok(files.has('modules/g.a-m.js') && files.has('modules/g.rest.js'));
  }
});
