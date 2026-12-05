// Order of the ID maps (integration pass): with flow.json screenOrder, a popup map comes before the
// map of the page under it, also when its file name sorts after it. The first map that claims an
// element wins (golden capture, build config, overlay, server), so the popup map must win there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIdMaps, orderIdMaps } from '../../tux/lib/id-map.mjs';
import { loadSideData } from '../../tux/lib/project.mjs';

function fixture(screenOrder) {
  const dir = mkdtempSync(join(tmpdir(), 'tux-idorder-'));
  mkdirSync(join(dir, 'ids'));
  // gallery.json sorts BEFORE gallery.video.json; both selectors match the popup title.
  writeFileSync(join(dir, 'ids', 'gallery.json'), JSON.stringify({ screen: 'gallery', when: "app.page=='gallery'", elements: [{ id: 'gallery.title', selector: '.title' }] }));
  writeFileSync(join(dir, 'ids', 'gallery.video.json'), JSON.stringify({ screen: 'gallery.video', when: "app.page=='gallery'&&app.video", elements: [{ id: 'gallery.video.title', selector: '.popup .title' }] }));
  writeFileSync(join(dir, 'ids', '_shared.json'), JSON.stringify({ screen: '_shared', when: 'true', elements: [{ id: 'shared.title', selector: '.title' }] }));
  writeFileSync(join(dir, 'flow.json'), JSON.stringify({ ...(screenOrder ? { screenOrder } : {}), screens: [{ id: 'gallery' }, { id: 'gallery.video' }] }));
  return dir;
}
// The first map whose selector list claims the element: a stand-in for the browser resolution.
const claim = (maps, classes) => { for (const m of maps) for (const e of m.elements) { const need = e.selector.split(/\s+/).map(s => s.replace(/^\./, '')); if (need.every(c => classes.includes(c))) return e.id; } return null; };

test('ID maps follow flow.json screenOrder: the popup map wins on the popup elements', () => {
  const dir = fixture(['gallery.video', 'gallery']);
  try {
    const maps = loadIdMaps(dir);
    assert.deepEqual(maps.map(m => m.screen), ['gallery.video', 'gallery', '_shared']);
    // A title inside the popup: both gallery.json and gallery.video.json match; the popup map wins.
    assert.equal(claim(maps, ['popup', 'title']), 'gallery.video.title');
    assert.equal(claim(maps, ['title']), 'gallery.title');
    // The build config (loadSideData) has the same order.
    assert.deepEqual(loadSideData({ dir, ids: 'ids' }).ids.map(m => m.screen), ['gallery.video', 'gallery', '_shared']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ID maps without screenOrder keep the file-name order (shared maps last for the capture)', () => {
  const dir = fixture(null);
  try {
    const maps = loadIdMaps(dir);
    assert.deepEqual(maps.map(m => m.file), ['gallery.json', 'gallery.video.json', '_shared.json']);
    assert.equal(claim(maps, ['popup', 'title']), 'gallery.title');
    assert.deepEqual(loadSideData({ dir, ids: 'ids' }).ids.map(m => m.screen), ['_shared', 'gallery', 'gallery.video']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('orderIdMaps: screenOrder first, then flow order, then unknown screens, shared last', () => {
  const list = [{ file: 'a.json', screen: 'a' }, { file: '_s.json', screen: '_s', shared: true }, { file: 'z.json', screen: 'zz' }, { file: 'b.json', screen: 'b' }, { file: 'c.json', screen: 'c' }];
  const out = orderIdMaps(list, { screenOrder: ['c', 'nope', 'c'], screens: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }, m => m);
  assert.deepEqual(out.map(m => m.screen), ['c', 'a', 'b', 'zz', '_s']);
});
