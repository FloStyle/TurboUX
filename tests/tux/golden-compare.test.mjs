import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareGeometry, comparePixels, compareDirs } from '../../tux/lib/golden-compare.mjs';
import { encodePng } from '../../tux/lib/golden-png.mjs';

const el = (over = {}) => ({ path: 'div:nth-child(1)', tag: 'div', cls: 'a', rect: [0, 0, 10, 10], text: 'x', style: { color: 'red', backgroundImage: 'none' }, ...over });

test('geometry: equal files are equal', () => {
  const g = { stateKey: 'home/home', elements: [el(), el({ path: 'div:nth-child(2)' })] };
  assert.equal(compareGeometry(g, structuredClone(g)).equal, true);
});

test('geometry: rect, text, style, count and stateKey differences are found', () => {
  const a = { stateKey: 'k', elements: [el(), el({ path: 'p:nth-child(2)' })] };
  const b = { stateKey: 'k2', elements: [el({ rect: [0, 0, 10, 11], text: 'y', style: { color: 'blue', backgroundImage: 'none' } })] };
  const r = compareGeometry(a, b);
  assert.equal(r.equal, false);
  const kinds = r.diffs.map(d => d.kind).sort();
  assert.deepEqual(kinds, ['count', 'rect', 'stateKey', 'style', 'text']);
});

test('geometry: ignored keys are left out', () => {
  const a = { elements: [el({ style: { color: 'red', backgroundImage: 'url("img/a.png")' } })] };
  const b = { elements: [el({ style: { color: 'red', backgroundImage: 'url("data:image/png;base64,AAA")' } })] };
  assert.equal(compareGeometry(a, b).equal, false);
  assert.equal(compareGeometry(a, b, { ignore: ['backgroundImage'] }).equal, true);
});

function img(w, h, fill) { const d = Buffer.alloc(w * h * 4); for (let i = 0; i < w * h; i++) d.set(fill, i * 4); return { width: w, height: h, data: d }; }

test('pixels: count, tolerance and masks', () => {
  const A = img(10, 10, [0, 0, 0, 255]);
  const B = img(10, 10, [0, 0, 0, 255]);
  B.data.set([5, 0, 0, 255], (2 * 10 + 3) * 4);   // small delta at (3,2)
  B.data.set([200, 0, 0, 255], (8 * 10 + 8) * 4); // big delta at (8,8)
  assert.equal(comparePixels(A, B).different, 2);
  assert.equal(comparePixels(A, B, { tolerance: 10 }).different, 1);
  const m = comparePixels(A, B, { masks: [{ rect: [7.5, 7.5, 2, 2] }] });
  assert.equal(m.different, 1);
  assert.equal(m.masked, 9); // floor/ceil grows the mask to whole pixels: 7..9 x 7..9
  assert.equal(m.image.data[(8 * 10 + 8) * 4 + 2], 160); // masked pixel drawn blue
});

test('compareDirs: pass, fail, geometry-only, report with diff picture', () => {
  const root = mkdtempSync(join(tmpdir(), 'tux-golden-'));
  try {
    const A = join(root, 'a'), B = join(root, 'b');
    mkdirSync(A); mkdirSync(B);
    const g = { id: 's1', stateKey: 'k', pixel: true, masks: [], elements: [el()] };
    const put = (dir, id, geom, picture) => { writeFileSync(join(dir, id + '.geom.json'), JSON.stringify({ ...geom, id })); writeFileSync(join(dir, id + '.png'), encodePng(picture)); };
    put(A, 's1', g, img(4, 4, [1, 2, 3, 255])); put(B, 's1', g, img(4, 4, [1, 2, 3, 255]));
    put(A, 's2', g, img(4, 4, [1, 2, 3, 255])); put(B, 's2', g, img(4, 4, [9, 2, 3, 255]));
    put(A, 's3', { ...g, pixel: false }, img(4, 4, [1, 2, 3, 255])); put(B, 's3', { ...g, pixel: false }, img(4, 4, [0, 0, 0, 255]));
    const report = join(root, 'rep', 'report.html');
    const r = compareDirs(A, B, { report });
    assert.equal(r.ok, false);
    const by = Object.fromEntries(r.results.map(x => [x.id, x]));
    assert.equal(by.s1.ok, true);
    assert.equal(by.s2.ok, false);
    assert.equal(by.s2.pixels.different, 16);
    assert.equal(by.s3.ok, true);
    assert.equal(by.s3.pixels, null);
    assert.ok(existsSync(report));
    assert.ok(existsSync(join(root, 'rep', 'report_files', 's2.diff.png')));
    const html = readFileSync(report, 'utf8');
    assert.match(html, /FAIL/);
    assert.match(html, /s2\.diff\.png/);
    assert.equal(compareDirs(A, B, { maxPixels: 16 }).ok, true);
    // A tolerance written in the geometry file (from states.json) applies without a flag.
    put(A, 's2', { ...g, tolerance: 8 }, img(4, 4, [1, 2, 3, 255])); put(B, 's2', { ...g, tolerance: 8 }, img(4, 4, [9, 2, 3, 255]));
    assert.equal(compareDirs(A, B).results.find(x => x.id === 's2').ok, true);
    // maxPixels written in the geometry file: 16 different pixels pass with 16, fail with 15.
    put(A, 's2', { ...g, maxPixels: 16 }, img(4, 4, [1, 2, 3, 255])); put(B, 's2', { ...g, maxPixels: 16 }, img(4, 4, [9, 2, 3, 255]));
    assert.equal(compareDirs(A, B).results.find(x => x.id === 's2').ok, true);
    put(A, 's2', { ...g, maxPixels: 15 }, img(4, 4, [1, 2, 3, 255])); put(B, 's2', { ...g, maxPixels: 15 }, img(4, 4, [9, 2, 3, 255]));
    assert.equal(compareDirs(A, B).results.find(x => x.id === 's2').ok, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
