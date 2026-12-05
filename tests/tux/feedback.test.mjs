// tux feedback: import + list, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from './helpers/run-command.mjs';
import { validateFeedback, mergeFeedback, feedbackMarkdown } from '../../tux/commands/feedback.mjs';

const comment = (n, extra = {}) => ({
  n, elementId: 'shop.tile.one', idSource: 'map', selector: '#S > div.tile:nth-of-type(2)', stateKey: 'home/shop',
  rect: [10, 20, 300, 400], viewport: [1920, 1080], text: `comment ${n}`, status: 'open',
  createdAt: `2026-12-03T10:0${n}:00.000Z`, author: 'ann', uid: `u${n}`, ...extra,
});
const exportDoc = (author, comments, extra = {}) => ({
  format: 'turboux-feedback', version: 1, project: 'demo.menus', build: { mode: 'dev' }, author,
  exportedAt: '2026-12-03T12:00:00.000Z', comments, ...extra,
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tux-feedback-'));
  const proj = join(root, 'proj');
  mkdirSync(proj);
  writeFileSync(join(proj, 'project.json'), JSON.stringify({ format: 'turboux-project', version: 2, id: 'demo.menus' }));
  const write = (name, doc) => { const f = join(root, name); writeFileSync(f, typeof doc === 'string' ? doc : JSON.stringify(doc, null, 2)); return f; };
  return { root, proj, write, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('validateFeedback accepts an overlay export and names each problem', () => {
  assert.deepEqual(validateFeedback(exportDoc('ann', [comment(1)])), []);
  const errs = validateFeedback({ format: 'x', version: 2, project: '', comments: [{ n: 0, idSource: 'z', status: 'later', text: ' ' }, comment(1), comment(1)] });
  for (const part of ['format', 'version', 'project', 'comments[0].n', 'elementId', 'idSource', 'stateKey', 'text', 'status', 'used twice'])
    assert.ok(errs.some((e) => e.includes(part)), `missing error about ${part}: ${errs.join(' | ')}`);
});

test('import copies the file verbatim, names it <date>-<author>-<n>, and skips a second copy', async () => {
  const fx = fixture();
  try {
    const f = fx.write('a.json', exportDoc('Ann Lee', [comment(1), comment(2, { status: 'done' })]));
    let r = await runCommand('feedback', ['import', f, '--project', fx.proj]);
    assert.equal(r.code, 0, r.out);
    assert.equal(r.result.file, '2026-12-03-ann-lee-1.json');
    assert.equal(r.result.open, 1);
    const saved = join(fx.proj, 'feedback', r.result.file);
    assert.equal(readFileSync(saved, 'utf8'), readFileSync(f, 'utf8'));
    r = await runCommand('feedback', ['import', f, '--project', fx.proj]);
    assert.equal(r.code, 0);
    assert.equal(r.result.duplicate, true);
    const g = fx.write('b.json', exportDoc('Ann Lee', [comment(3)]));
    r = await runCommand('feedback', ['import', g, '--project', fx.proj]);
    assert.equal(r.result.file, '2026-12-03-ann-lee-2.json');
    assert.equal(readdirSync(join(fx.proj, 'feedback')).length, 2);
  } finally { fx.done(); }
});

test('import refuses an invalid file and a file of another project', async () => {
  const fx = fixture();
  try {
    let r = await runCommand('feedback', ['import', fx.write('bad.json', '{"format":"turboux-feedback"'), '--project', fx.proj]);
    assert.equal(r.code, 1); assert.match(r.out, /not JSON/);
    r = await runCommand('feedback', ['import', fx.write('bad2.json', exportDoc('ann', [{ n: 1 }])), '--project', fx.proj]);
    assert.equal(r.code, 1); assert.match(r.out, /invalid feedback file/);
    const other = fx.write('other.json', exportDoc('ann', [comment(1)], { project: 'other.game' }));
    r = await runCommand('feedback', ['import', other, '--project', fx.proj]);
    assert.equal(r.code, 1); assert.match(r.out, /other\.game/);
    r = await runCommand('feedback', ['import', other, '--project', fx.proj, '--force']);
    assert.equal(r.code, 0);
  } finally { fx.done(); }
});

test('list merges reviewers, keeps the newest status, groups open comments by element ID', async () => {
  const fx = fixture();
  try {
    const a = exportDoc('ann', [comment(1), comment(2, { elementId: 'shop.tabs', text: 'tabs too low' })]);
    // Bob imported Ann's file, closed comment 1, and added his own on an automatic ID.
    const b = exportDoc('bob', [comment(1, { status: 'done' }), comment(2, { elementId: 'shop.tabs', text: 'tabs too low' }),
      comment(3, { author: 'bob', elementId: 'home/shop :: div.x:nth-of-type(3)', idSource: 'auto', text: 'what is this?\nremove' })],
    { exportedAt: '2026-12-03T15:00:00.000Z' });
    for (const [n, d] of [['a.json', a], ['b.json', b]]) {
      const r = await runCommand('feedback', ['import', fx.write(n, d), '--project', fx.proj]);
      assert.equal(r.code, 0, r.out);
    }
    writeFileSync(join(fx.proj, 'feedback', 'broken.json'), 'nope');
    const r = await runCommand('feedback', ['list', '--project', fx.proj]);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.result, { files: 3, comments: 3, open: 2, skipped: 1 });
    assert.match(r.out, /^# Open feedback: demo\.menus/m);
    assert.match(r.out, /## `shop\.tabs`/);
    assert.match(r.out, /## `home\/shop :: div\.x:nth-of-type\(3\)` \(automatic ID/);
    assert.doesNotMatch(r.out, /comment 1/);           // closed by the newer export
    assert.match(r.out, /what is this\? \/ remove/);    // one line per comment
    assert.match(r.out, /broken\.json: not JSON/);
    const all = await runCommand('feedback', ['list', '--project', fx.proj, '--all']);
    assert.match(all.out, /- \[x\] comment 1/);
  } finally { fx.done(); }
});

test('mergeFeedback and feedbackMarkdown work on plain data', () => {
  const merged = mergeFeedback([{ file: 'x.json', doc: exportDoc('ann', [comment(1)]) }, { file: 'y.json', doc: null }]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].file, 'x.json');
  const md = feedbackMarkdown(merged, { title: 't' });
  assert.match(md, /1 comment\(s\) on 1 element\(s\)\./);
  assert.match(md, /rect 10, 20, 300 x 400/);
});

test('no subcommand prints the usage, an unknown one fails', async () => {
  assert.equal((await runCommand('feedback', [])).code, 0);
  assert.equal((await runCommand('feedback', ['nope'])).code, 2);
  assert.equal((await runCommand('feedback', ['list'])).code, 1);
});
