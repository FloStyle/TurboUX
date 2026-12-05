// Fixture additions for the gap-closing wave (live-contract.md section 9): tokens, components, game
// bindings, a fake game tree for the Unreal index, and a stub tux CLI for the jobs whose command
// another agent adds. Generated, like mini-project.mjs.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const json = v => JSON.stringify(v, null, 2) + '\n';
function put(dir, rel, text) { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), text); }

// Design data of the mini project. game: absolute folder of a fake game tree (writeGameTree).
export function writeWaveData(dir, { game } = {}) {
  put(dir, 'tokens/tokens.json', json({ version: 1, revision: 0, groups: {
    color: [{ name: 'color.blue.1', value: '#123', uses: 3, files: ['styles/01_base.css'], states: 4 }, { name: 'color.blue.2', value: '#124', uses: 1, files: ['styles/01_base.css'], states: 1 }],
    fontSize: [{ name: 'size.1', value: '14px', uses: 2, files: ['styles/01_base.css'], states: 2 }],
  }, near: [{ group: 'color', a: 'color.blue.1', b: 'color.blue.2', distance: 1 }] }));
  put(dir, 'components/components.json', json({ version: 1, revision: 0, components: [
    { id: 'button', title: 'Button', pattern: 'button', selectors: ['.buy'], instances: { shop: 1 }, template: 'templates/button.html', props: [{ name: 'label', kind: 'text' }], recipe: '', status: 'mapped' },
    { id: 'cand-1', title: 'Candidate', pattern: null, selectors: ['.x'], instances: { home: 3 }, template: null, props: [], recipe: '', status: 'candidate' },
  ] }));
  put(dir, 'components/templates/button.html', '<button class="buy"><span data-prop="label">Buy</span></button>\n');
  put(dir, 'bindings/unreal.json', json({ format: 'turboux-bindings', version: 1, adapter: 'unreal',
    screens: { shop: { widget: 'WBP_Shop', class: 'UShopWidget', note: 'store screen' }, home: 'WBP_Gone' },
    elements: { 'shop.buy': { widget: 'BuyButton', class: 'UShopWidget', asset: 'WBP_Dup', verdict: 'REUSE', note: '' } },
    assets: {} }));
  if (game) {
    const m = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
    m.game = { root: game, content: ['Content'], source: ['Source'], assetPrefixes: ['WBP_', 'T_'] };
    writeFileSync(join(dir, 'project.json'), json(m));
  }
}

// A fake game tree: names only matter; the index never opens a .uasset file.
export function writeGameTree(root) {
  for (const rel of ['Content/UI/WBP_Home.uasset', 'Content/UI/Shop/WBP_Shop.uasset', 'Content/A/WBP_Dup.uasset', 'Content/B/WBP_Dup.uasset', 'Content/UI/T_Icon.uasset', 'Content/UI/Other.uasset']) put(root, rel, 'not a real asset');
  put(root, 'Source/Mini/Public/ShopWidget.h', '#pragma once\nUCLASS()\nclass MINI_API UShopWidget : public UUserWidget\n{\n};\n');
  return root;
}

// Stub tux CLI: a tool folder with tux/bin/tux.mjs that fakes the commands of the jobs. It writes
// the --out file, changes one split part for "split", and prints FAIL lines for "golden compare".
export function writeStubTool(dir) {
  put(dir, 'tux/bin/tux.mjs', `import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const argv = process.argv.slice(2);
const flag = n => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : undefined; };
const [cmd, sub] = argv;
console.log('stub ' + argv.filter(a => !a.includes(':') && !a.includes('/') && !a.includes('\\\\')).join(' '));
if (cmd === 'fail') { console.error('stub failure'); process.exit(3); }
if (flag('out') && !(cmd === 'golden' && sub === 'capture')) { mkdirSync(dirname(flag('out')), { recursive: true }); writeFileSync(flag('out'), '<!doctype html><title>stub ' + cmd + '</title>\\n'); }
if (cmd === 'golden' && sub === 'capture') mkdirSync(flag('out'), { recursive: true });
if (cmd === 'split') {
  const f = join(flag('project'), 'project.json');
  const m = JSON.parse(readFileSync(f, 'utf8'));
  m.split = { parts: [{ file: 'modules/01_main.js', sha256: 'b'.repeat(64) }, { file: 'styles/01_base.css', sha256: 'c'.repeat(64) }] };
  writeFileSync(f, JSON.stringify(m, null, 2));
}
if (cmd === 'golden' && sub === 'compare') { console.log('ok   home.main  geometry equal  pixels 0'); console.log('FAIL shop.main  geometry 2 diff  pixels 40'); process.exit(1); }
`);
  return dir;
}
