// A small project and golden folder on disk for the lint and freeze tests (no browser).
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const manifest = id => ({
  format: 'turboux-project', version: 2, id, title: 'Demo menus', kind: 'legacy-html',
  source: { file: 'page.html' }, viewport: { width: 1920, height: 1080 },
  stage: { selector: '#S', designWidth: 1920, designHeight: 1080 }, shell: 'shell.html',
  assetDirs: ['img'], runtime: {}, states: 'states.json', ids: 'ids', provenance: 'provenance.json', rules: 'rules',
});

const st = { color: 'rgb(255, 255, 255)', backgroundColor: 'rgba(0, 0, 0, 0)', backgroundImage: 'none', fontFamily: 'X', fontSize: '18px', fontWeight: '400', opacity: '1', borderRadius: '0px', visibility: 'visible' };
export const el = (path, rect, extra = {}) => ({ path, tag: extra.tag || 'div', cls: extra.cls || '', rect, text: extra.text || '', style: { ...st, ...(extra.style || {}) }, ...(extra.id ? { id: extra.id } : {}), ...(extra.idn !== undefined ? { idn: extra.idn } : {}), ...(extra.src ? { src: extra.src } : {}) });

// One PNG of 1 x 1 pixel is enough: freeze only copies the pictures.
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a00000000049454e44ae426082', 'hex');

export function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'tux-lint-'));
  const proj = join(root, 'proj');
  const golden = join(root, 'golden');
  for (const d of [proj, golden, join(proj, 'rules'), join(proj, 'ids'), join(proj, 'styles'), join(proj, 'modules'), join(proj, 'img')]) mkdirSync(d, { recursive: true });
  const w = (f, v) => writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 1));
  w(join(proj, 'project.json'), manifest('demo.menus'));
  w(join(proj, 'states.json'), { version: 1, states: [{ id: 'shop.main', title: 'Shop' }, { id: 'fr.shop.main', title: 'FR: Shop' }] });
  w(join(proj, 'provenance.json'), { version: 1, assets: [{ match: 'img/game/**', provenance: 'game' }, { match: 'img/tmp/*', provenance: 'ai-placeholder', standsFor: 'art' }], elements: [] });
  w(join(proj, 'ids', 'shop.json'), { screen: 'shop', when: 'true', elements: [{ id: 'shop.panel', selector: '.panel', component: 'panel' }, { id: 'shop.tile[*]', selector: '.tile', component: 'tile' }] });
  w(join(proj, 'ids', '_shared.json'), { screen: '_shared', when: 'true', elements: [{ id: 'shared.bar', selector: '.bar', component: 'bar' }] });
  w(join(proj, 'styles', '01_a.css'), '.a{color:#fff;font-size:18px}\n:root{--accent:#123456}\n');
  w(join(proj, 'modules', '01_a.js'), 'var html = \'<div style="color:#ff0000">x</div>\';\n');
  const geom = (id, texts, dy = 0) => ({
    id, stateKey: 'home/shop', idScreens: ['shop'], design: [1920, 1080], elements: [
      el('div:nth-child(1)', [76, 156, 1048, 804], { cls: 'panel', id: 'shop.panel' }),
      el('div:nth-child(1)>div:nth-child(1)', [76.5 + dy, 200, 87.5, 60], { cls: 'tile', id: 'shop.tile[*]', idn: 0, text: texts[0] }),
      el('div:nth-child(1)>div:nth-child(2)', [300, 200, 100, 60], { cls: 'tile', id: 'shop.tile[*]', idn: 1, text: texts[1] }),
      el('div:nth-child(2)', [80, 1000, 300, 24], { cls: 'bar', id: 'shared.bar', text: 'Back' }),
      el('img:nth-child(3)', [10, 10, 20, 20], { tag: 'img', src: 'img/tmp/a.png' }),
    ],
  });
  const writeGolden = (dir, dy = 0) => {
    mkdirSync(dir, { recursive: true });
    w(join(dir, 'index.json'), { tool: 'test', date: '2026-12-03T00:00:00Z', source: { sha256: 'ab'.repeat(32) }, states: [{ id: 'shop.main', status: 'ok' }, { id: 'fr.shop.main', status: 'ok' }] });
    w(join(dir, 'shop.main.geom.json'), geom('shop.main', ['Buy now', 'Season pass'], dy));
    w(join(dir, 'fr.shop.main.geom.json'), geom('fr.shop.main', ['Acheter', 'Season pass'], dy));
    writeFileSync(join(dir, 'shop.main.png'), PNG);
    writeFileSync(join(dir, 'fr.shop.main.png'), PNG);
  };
  writeGolden(golden);
  return { root, proj, golden, w, writeGolden, done: () => rmSync(root, { recursive: true, force: true }) };
}
