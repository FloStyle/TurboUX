// Screenshots of the React panels in the harness, at 220 px and 300 px, with the page errors of each shot
// and a check that no row is wider than its column (no horizontal overflow).
//   node tests/live-panels/shoot.mjs --base http://127.0.0.1:4441 --out <dir> [--cdp 9554] [--only name]
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { arg, browser, openView, sleep } from './browser-helpers.mjs';

const BASE = arg('base', 'http://127.0.0.1:4441');
const OUT = arg('out', 'shots');
const only = arg('only', null);
mkdirSync(OUT, { recursive: true });
const open = t => `[...document.querySelectorAll('.lv-details>summary')].filter(s => ${JSON.stringify(t)}.some(x => s.textContent.startsWith(x)) && !s.parentElement.open).forEach(s => s.click())`;
// act: page script run after load; it may await.
const base = [
 ['tracker', 'view=section&id=tracker', 1500, ''],
 ['tracker-row-open', 'view=section&id=tracker', 1500, `document.querySelector('[data-screen="settings"] .lv-row').click()`],
 ['tracker-review', 'view=section&id=tracker', 1200, `document.querySelectorAll('.lv-answer')[2].click()`],
 ['tracker-names', 'view=section&id=tracker', 1500, `[...document.querySelectorAll('.lv-answer')].find(b=>/game names/.test(b.textContent)).click()`],
 ['lint', 'view=section&id=lint', 1500, `${open(['Collection'])}; await new Promise(r=>setTimeout(r,200)); document.querySelector('.lv-must .lv-decide-btn').click()`],
 ['lint-groups', 'view=section&id=lint', 1500, `${open(['Main menu', 'Project files'])}; await new Promise(r=>setTimeout(r,200)); __h.btn('Decide all')?.click()`],
 ['ai', 'view=section&id=ai', 1400, `document.querySelectorAll('.lv-check-box')[1].click(); document.querySelectorAll('.lv-check-box')[2].click(); await new Promise(r=>setTimeout(r,100)); document.querySelector('.lv-sel-row .lv-row').click()`],
 ['comments', 'view=section&id=comments', 1100, ''],
 ['overrides', 'view=section&id=overrides', 1600, `__h.btn('Select 1').click()`],
 ['overrides-reject', 'view=section&id=overrides', 1600, `__h.btn('Reject').click()`],
 ['tokens', 'view=section&id=tokens', 1300, `${open(['Merge candidates', 'Font sizes', 'Radii', 'Font families'])}; document.querySelector('.lv-tok').click()`],
 ['components', 'view=section&id=components', 1200, `document.querySelector('[data-component] .lv-row').click(); await new Promise(r=>setTimeout(r,200)); __h.btn('Show template').click()`],
 ['components-candidates', 'view=section&id=components', 1000, `[...document.querySelectorAll('.lv-chip')].find(b=>/Candidates/.test(b.textContent)).click()`],
 ['contracts', 'view=section&id=contracts', 1100, `__h.btn('Pack').click()`],
 ['contracts-diff', 'view=section&id=contracts', 1100, `__h.btn('Diff').click()`],
 ['sync', 'view=section&id=sync', 1100, `__h.btn('Sync with the page').click()`, 4200],
 ['sync-publish', 'view=section&id=sync', 1100, `__h.btn('Build the page').click()`, 4200],
 ['intake', 'view=section&id=intake', 1300, `document.querySelector('[data-intake] .lv-row').click(); await new Promise(r=>setTimeout(r,400)); document.querySelectorAll('.lv-intake-report summary').forEach(s=>s.click())`],
 ['share', 'view=section&id=share', 900, ''],
 ['share-job', 'view=section&id=share', 900, `__h.btn('Export light').click()`, 4500],
 ['inspector', 'view=inspector&screen=menu', 2600, `${open(['Spec', 'Game bindings', 'Concepts', 'Lint', 'Contract', 'Overrides'])}; await new Promise(r=>setTimeout(r,300)); __h.btn('Show')?.click()`],
 ['inspector-settings', 'view=inspector&screen=settings', 2400, `${open(['Spec', 'Game bindings', 'Concepts'])}`],
 ['inspector-nohooks', 'view=inspector&screen=menu&hooks=0', 1800, `${open(['Concepts'])}`],
 ['element', 'view=element', 2000, `${open(['Style'])}`],
 ['element-search', 'view=element', 2000, `__h.set('input[aria-label=Widget]', 'WBP_Act'); await new Promise(r=>setTimeout(r,700));`],
 ['layers', 'view=layers', 600, `document.querySelectorAll('.lv-layer')[4].click()`],
 ['layers-empty', 'view=layers&empty=1', 300, ''],
 ['palette', 'view=palette', 900, ''],
];
const shots = [...base.flatMap(([name, q, h, act, wait]) => [220, 300].map(w => ({ name: name + '-' + w, q: q + '&w=' + w, w: w + 40, h, act, wait }))), { name: 'all', q: 'view=all', w: 2900, h: 1300 }];
const b = await browser(Number(arg('cdp', 9554)));
const report = [];
try {
 for (const s of shots) {
  if (only && !s.name.startsWith(only)) continue;
  const page = await openView(b, BASE, s.q, { w: s.w, h: s.h });
  if (s.act) { await page.eval(`(async () => { ${s.act}; })()`, { value: false }); await sleep(s.wait || 800); }
  writeFileSync(join(OUT, s.name + '.png'), await page.screenshot());
  // A box wider than its column: the 220 px layout must hold.
  const wide = s.name === 'all' ? [] : await page.eval(`(() => { const col = document.querySelector('.hx-col > div'); const r = col.getBoundingClientRect(); return [...col.querySelectorAll('*')].filter(e => { const b = e.getBoundingClientRect(); return b.width && b.right > r.right + 1 && getComputedStyle(e).position !== 'fixed' && !e.closest('.lv-strip, .lv-log, .lv-hits, .lv-sha') && e.getClientRects().length; }).slice(0, 4).map(e => e.className + ':' + Math.round(e.getBoundingClientRect().right - r.right)); })()`);
  report.push({ name: s.name, errors: page.errors.filter(e => !/status of 409/.test(e.text)), wide });
  await page.close();
 }
} finally { await b.close(); }
let bad = 0;
for (const r of report) { const ok = !r.errors.length && !r.wide.length; if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + r.name + (r.errors.length ? ' ERRORS ' + JSON.stringify(r.errors) : '') + (r.wide.length ? ' WIDER THAN THE COLUMN ' + r.wide.join(', ') : '')); }
console.log(report.length + ' shots, ' + bad + ' with a problem');
process.exitCode = bad ? 1 : 0;
