// split + build --exact: byte parity, re-split change report, ownership rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { runCommand, toolDir } from './helpers/run-command.mjs';
import { writeFixture, pageText } from './fixtures/legacy-page.mjs';
import { splitHtml, assemble, scanBlocks, slugFor } from '../../tux/lib/legacy-html.mjs';
import { parityPages } from './helpers/projects.mjs';

const sha = b => createHash('sha256').update(b).digest('hex');
const tmp = () => mkdtempSync(join(tmpdir(), 'tux-a2-test-'));

test('split then build --exact gives the same bytes (fixture)', async () => {
  const d = tmp();
  try {
    const page = writeFixture(join(d, 'src'));
    const proj = join(d, 'proj');
    const s = await runCommand('split', ['--from', page, '--project', proj, '--id', 'fx', '--stage', '#S']);
    assert.equal(s.code, 0, s.out);
    assert.deepEqual(readdirSync(join(proj, 'styles')), ['01_font-face.css', '02_late-style.css']);
    assert.deepEqual(readdirSync(join(proj, 'modules')), ['02_data-layer.js', '03_module-b.js', '04_render.js']);
    assert.equal(readdirSync(join(proj, 'embedded')).length, 2, 'two long data URIs, the short one stays inline');
    const shell = readFileSync(join(proj, 'shell.html'), 'latin1');
    assert.match(shell, /<style><!--tux:style styles\/01_font-face\.css--><\/style>/);
    assert.match(shell, /<script src="vendor\/lib\.js"><\/script>/);
    assert.ok(!existsSync(join(proj, 'img', 'Thumbs.db')), 'OS junk is not copied');
    assert.ok(existsSync(join(proj, 'img', 'dyn', 'card1.png')));
    const css = readFileSync(join(proj, 'styles', '01_font-face.css'), 'latin1');
    assert.match(css, /tux-embedded:[0-9a-f]{12}\.png/);
    const m = JSON.parse(readFileSync(join(proj, 'project.json'), 'utf8'));
    assert.equal(m.source.sha256, sha(readFileSync(page)));
    const out = join(d, 'exact.html');
    const b = await runCommand('build', ['--project', proj, '--exact', '--out', out, '--verify']);
    assert.equal(b.code, 0, b.out);
    assert.equal(sha(readFileSync(out)), sha(readFileSync(page)));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('re-split reports changed, added and removed parts and keeps other owners files', async () => {
  const d = tmp();
  try {
    const src = join(d, 'src');
    const page = writeFixture(src);
    const proj = join(d, 'proj');
    assert.equal((await runCommand('split', ['--from', page, '--project', proj])).code, 0);
    // Files of other owners and a hand edit in the manifest.
    writeFileSync(join(proj, 'states.json'), '{"keep":1}');
    mkdirSync(join(proj, 'ids')); writeFileSync(join(proj, 'ids', 'a.json'), '{"screen":"a"}');
    writeFileSync(join(proj, 'provenance.json'), '{"version":1}');
    const m = JSON.parse(readFileSync(join(proj, 'project.json'), 'utf8'));
    m.runtime.ready = 'window.READY === true';
    writeFileSync(join(proj, 'project.json'), JSON.stringify(m));
    // Newer page: module B edited, one script added, the late style removed.
    writeFileSync(page, Buffer.from(pageText({ moduleB: 'function b(){ return 3; }', extraScript: '<script>// ===== NEW TOOL =====\r\nwindow.t=1;</script>\r\n', withStyle2: false }), 'latin1'));
    writeFileSync(join(src, 'img', 'new.png'), 'x');
    const r = await runCommand('split', ['--from', page, '--project', proj]);
    assert.equal(r.code, 0, r.out);
    const diff = r.result.diff;
    assert.deepEqual(diff.removed, ['styles/02_late-style.css']);
    // Script numbers shift when a block is inserted: matched by name, hash or number.
    assert.ok(diff.changed.includes('modules/03_module-b.js') || diff.renamed.some(x => x.to.endsWith('module-b.js')), r.out);
    assert.ok(diff.added.some(f => /new-tool/.test(f)) || diff.renamed.some(x => /new-tool/.test(x.to)), r.out);
    assert.match(r.out, /removed\s+styles\/02_late-style\.css/);
    assert.equal(r.result.assets.added, 1);
    assert.ok(!existsSync(join(proj, 'styles', '02_late-style.css')), 'stale owned file deleted');
    assert.equal(readFileSync(join(proj, 'states.json'), 'utf8'), '{"keep":1}');
    assert.equal(readFileSync(join(proj, 'ids', 'a.json'), 'utf8'), '{"screen":"a"}');
    assert.equal(readFileSync(join(proj, 'provenance.json'), 'utf8'), '{"version":1}');
    assert.equal(JSON.parse(readFileSync(join(proj, 'project.json'), 'utf8')).runtime.ready, 'window.READY === true');
    const out = join(d, 'exact.html');
    assert.equal((await runCommand('build', ['--project', proj, '--exact', '--out', out, '--verify'])).code, 0);
    assert.equal(sha(readFileSync(out)), sha(readFileSync(page)));
    // A third run on the same page changes nothing.
    const again = await runCommand('split', ['--from', page, '--project', proj]);
    assert.match(again.out, /0 changed, 0 added, 0 removed, 0 renamed/);
    assert.match(again.out, /files written: 0/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('split refuses a page that already holds a tux token', () => {
  assert.throws(() => splitHtml('<script>"tux-embedded:000000000000.png"</script>'), /cannot split/);
  assert.throws(() => splitHtml('<!--tux:script modules/01_a.js-->'), /cannot split/);
});

test('scanner skips comments and keeps odd bytes; non-canonical base64 stays inline', () => {
  const odd = '<p>\u00ff\r</p><!-- <style>x</style> --><SCRIPT type="x">a</SCRIPT ><style>b</style>';
  const blocks = scanBlocks(odd);
  assert.deepEqual(blocks.map(b => b.tag), ['script', 'style']);
  const nonCanon = 'data:image/png;base64,' + 'A'.repeat(599) + 'B=';
  const page = `<script>const x='${nonCanon}';</script>`;
  const s = splitHtml(page);
  assert.equal(s.embedded.size, 0);
  const parts = new Map(s.parts.map(p => [p.file, p.content]));
  assert.equal(assemble(s.shell, f => parts.get(f), () => null), page);
  assert.equal(slugFor('// ===== MAIN "WELCOME" + PASS (notes) =====\n'), 'main-welcome-pass');
  assert.equal(slugFor('body{}', ' id="loopcss"', 'style'), 'loopcss');
});

test('split then build --exact gives the same bytes (the demo page, and TUX_PARITY_HTML or the private project page)', async () => {
  const pages = parityPages();
  for (const page of pages) {
    const d = tmp();
    try {
      const proj = join(d, 'proj');
      const s = await runCommand('split', ['--from', page, '--project', proj, '--no-assets']);
      assert.equal(s.code, 0, s.out);
      const out = join(d, 'exact.html');
      const b = await runCommand('build', ['--project', proj, '--exact', '--out', out, '--verify']);
      assert.equal(b.code, 0, b.out);
      assert.equal(sha(readFileSync(out)), sha(readFileSync(page)), page);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
});

test('re-split: project-only change is kept, both changed is a conflict, --ours and --theirs resolve it', async () => {
  const d = tmp();
  try {
    const src = join(d, 'src');
    const page = writeFixture(src);
    const proj = join(d, 'proj');
    assert.equal((await runCommand('split', ['--from', page, '--project', proj, '--no-assets'])).code, 0);
    const modB = join(proj, 'modules', '03_module-b.js');
    const render = join(proj, 'modules', '04_render.js');
    // Project edit only: a re-split of the same page keeps it.
    writeFileSync(render, 'render(); // project edit\n');
    let r = await runCommand('split', ['--from', page, '--project', proj, '--no-assets']);
    assert.equal(r.code, 0, r.out);
    assert.equal(readFileSync(render, 'utf8'), 'render(); // project edit\n');
    assert.match(r.out, /kept\s+modules\/04_render\.js/);
    // Both changed: conflict, nothing written.
    writeFileSync(modB, 'function b(){ return 99; } // project\n');
    writeFileSync(page, Buffer.from(pageText({ moduleB: 'function b(){ return 3; }' }), 'latin1'));
    const before = readFileSync(join(proj, 'project.json'), 'utf8');
    r = await runCommand('split', ['--from', page, '--project', proj, '--no-assets']);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /conflict\s+modules\/03_module-b\.js/);
    assert.equal(r.result.conflicts.length, 1);
    assert.equal(readFileSync(modB, 'utf8'), 'function b(){ return 99; } // project\n');
    assert.equal(readFileSync(join(proj, 'project.json'), 'utf8'), before, 'nothing written on a conflict');
    // --ours keeps the project file.
    r = await runCommand('split', ['--from', page, '--project', proj, '--no-assets', '--ours', '03_module-b.js']);
    assert.equal(r.code, 0, r.out);
    assert.match(readFileSync(modB, 'utf8'), /return 99/);
    // --theirs takes the page (a newer page edits module B again).
    writeFileSync(page, Buffer.from(pageText({ moduleB: 'function b(){ return 4; }' }), 'latin1'));
    r = await runCommand('split', ['--from', page, '--project', proj, '--no-assets']);
    assert.equal(r.code, 1, r.out);
    r = await runCommand('split', ['--from', page, '--project', proj, '--no-assets', '--theirs', 'modules/03_module-b.js']);
    assert.equal(r.code, 0, r.out);
    assert.match(readFileSync(modB, 'latin1'), /return 4/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('split reads source.path when --from is omitted, writes it only with --set-source-path', async () => {
  const d = tmp();
  try {
    const page = writeFixture(join(d, 'src'));
    const proj = join(d, 'proj');
    assert.equal((await runCommand('split', ['--from', page, '--project', proj, '--no-assets'])).code, 0);
    assert.equal(JSON.parse(readFileSync(join(proj, 'project.json'), 'utf8')).source.path, undefined);
    let r = await runCommand('split', ['--project', proj, '--no-assets']);
    assert.equal(r.code, 1);
    assert.match(r.out, /source\.path/);
    assert.equal((await runCommand('split', ['--from', page, '--project', proj, '--no-assets', '--set-source-path'])).code, 0);
    const m = JSON.parse(readFileSync(join(proj, 'project.json'), 'utf8'));
    assert.equal(m.source.path, page.split('\\').join('/'));
    r = await runCommand('split', ['--project', proj, '--no-assets']);
    assert.equal(r.code, 0, r.out);
    assert.equal(JSON.parse(readFileSync(join(proj, 'project.json'), 'utf8')).source.path, m.source.path, 'kept on a later split');
  } finally { rmSync(d, { recursive: true, force: true }); }
});
