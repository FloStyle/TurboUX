// Fixture: a small live project folder (format v2) for the live service tests. Generated, not
// stored, so line-end settings cannot change its bytes and the golden pictures need no binary file.
// Three screens, one popup, back and global edges, one imported feedback file, one frozen contract.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodePng } from '../../tux/lib/golden-png.mjs';

export const PROJECT_ID = 'mini.live';
const W = 192, H = 108;

function png(r, g, b) {
  const data = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) { data[i * 4] = r; data[i * 4 + 1] = g; data[i * 4 + 2] = b; data[i * 4 + 3] = 255; }
  return encodePng({ width: W, height: H, data });
}
const json = v => JSON.stringify(v, null, 2) + '\n';

export function writeMiniProject(dir) {
  const put = (rel, text) => { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), text); };
  put('project.json', json({
    format: 'turboux-project', version: 2, id: PROJECT_ID, title: 'Mini live project', kind: 'legacy-html',
    source: { file: 'mini.html', sha256: '0'.repeat(64), splitAt: '2026-12-01T00:00:00Z' },
    viewport: { width: W, height: H }, stage: { selector: '#S', designWidth: W, designHeight: H },
    shell: 'shell.html', assetDirs: ['img'],
    runtime: { ready: "typeof render === 'function'", stateKey: 'st.screen', clock: '2026-12-01T12:00:00Z' },
    states: 'states.json', ids: 'ids', provenance: 'provenance.json', rules: 'rules',
  }));
  put('shell.html', '<!doctype html>\n<html><head><meta charset="utf-8"><title>Mini</title><!--tux:style styles/01_base.css--></head>\n<body><div id="S"><img src="img/a.svg" alt=""></div>\n<!--tux:script modules/01_main.js-->\n</body></html>\n');
  put('styles/01_base.css', '#S{width:192px;height:108px;background:#123}\n');
  put('modules/01_main.js', "var st={screen:'home'};function render(){document.getElementById('S').dataset.screen=st.screen;}render();\n");
  put('img/a.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>\n');
  put('states.json', json({ version: 1, defaults: { settleMs: 10 }, states: [
    { id: 'home.main', title: 'Home', setup: ["st.screen='home'"] },
    { id: 'shop.main', title: 'Shop', setup: ["st.screen='shop'"] },
    { id: 'shop.empty', title: 'Shop, empty', setup: ["st.screen='shop'"] },
    { id: 'pop.main', title: 'Confirm popup', setup: ["st.screen='pop'"] },
  ] }));
  put('flow.json', json({ version: 1, start: 'home', groups: [{ id: 'main', title: 'Main' }, { id: 'popups', title: 'Popups' }],
    screens: [
      { id: 'home', title: 'Home', group: 'main', pattern: 'list', states: ['home.main'] },
      { id: 'shop', title: 'Shop', group: 'main', pattern: ['tabs', 'tile.grid'], states: ['shop.main', 'shop.empty'], default: 'shop.main', note: 'Store with tabs.' },
      { id: 'pop', title: 'Confirm', group: 'popups', pattern: 'popup', states: ['pop.main'] },
    ],
    edges: [
      { from: 'home', to: 'shop', via: 'SHOP tile', input: 'A / Space' },
      { from: 'shop', to: 'home', via: 'Back', input: 'B / Ctrl', kind: 'back' },
      { from: 'shop', to: 'pop', via: 'Buy', input: 'A / Space' },
      { from: 'pop', to: 'shop', via: 'Cancel', input: 'B', kind: 'back' },
      { from: 'pop', to: 'home', via: 'Done', input: 'A', kind: 'back' },
      { from: 'home', to: 'pop', via: 'Menu', input: 'Menu / Esc', kind: 'global' },
    ] }));
  put('ids/shop.json', json({ screen: 'shop', when: "st.screen === 'shop'", elements: [{ id: 'shop.tabs', selector: '.tabs', component: 'tabs' }, { id: 'shop.buy', selector: '.buy', component: 'button' }] }));
  put('provenance.json', json({ version: 1, values: ['game', 'authored', 'ai-placeholder', 'ai-accepted', 'unknown'],
    assets: [{ match: 'img/*.svg', provenance: 'unknown', hint: 'drawn by an agent' }],
    elements: [{ selector: '.aura', provenance: 'unknown', hint: 'CSS effect' }] }));
  put('rules/grid.json', json({ version: 1, columns: 12 }));
  put('tracker/status.json', json({ version: 1, screens: { home: { evidence: 'E1', game: 'in-progress', native: ['WBP_Home'], notes: '', issues: [] }, shop: { evidence: 'E0', game: 'none-known' } } }));
  // An imported reviewer file: the service must never change it.
  put('feedback/2026-12-01-ana-1.json', json({ format: 'turboux-feedback', version: 1, project: PROJECT_ID, author: 'Ana', exportedAt: '2026-12-01T10:00:00Z',
    comments: [{ n: 1, elementId: 'shop.buy', idSource: 'map', stateKey: 'shop', text: 'Buy is too small', status: 'open', createdAt: '2026-12-01T09:00:00Z', author: 'Ana', uid: 'ana-1' }] }));
  put('screens/shop/latest.json', json({ screen: 'shop', revision: 1, date: '2026-12-02T00:00:00Z', path: 'rev-1' }));
  put('screens/shop/rev-1/contract.json', json({ format: 'turboux-contract', version: 1, screen: 'shop', revision: 1, date: '2026-12-02T00:00:00Z',
    states: [{ id: 'shop.main', title: 'Shop', stateKey: 'shop' }], elements: [{ id: 'shop.buy', component: 'button', selector: '.buy', repeat: 1, states: {} }], assets: [], unmapped: {}, lint: {} }));
  put('screens/shop/rev-1/pack.md', '# Pack: shop\n\nScope: the shop screen.\n');
  const colors = { 'home.main': [200, 0, 0], 'shop.main': [0, 200, 0], 'shop.empty': [0, 100, 0], 'pop.main': [0, 0, 200] };
  for (const [id, c] of Object.entries(colors)) { mkdirSync(join(dir, 'golden'), { recursive: true }); writeFileSync(join(dir, 'golden', id + '.png'), png(...c)); }
  put('golden/index.json', json({ tool: 'fixture', date: '2026-12-02T00:00:00Z', states: Object.keys(colors).map(id => ({ id, status: 'ok', stateKey: id.split('.')[0], errors: [] })) }));
  return dir;
}
