// Screenshots of the harness in headless Edge, with the page errors of each shot.
//   node tests/live-panels/shoot.mjs --base http://127.0.0.1:4425 --out <dir> [--cdp 9527] [--only name]
import { launch } from '../../tux/lib/cdp.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:4425');
const OUT = arg('out', 'shots');
const only = arg('only', null);
mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

// act: page script run after load; it may return a promise.
const shots = [
 { name: 'tracker-220', q: 'view=section&id=tracker&w=220', w: 260, h: 1500 },
 { name: 'tracker-300', q: 'view=section&id=tracker&w=300', w: 340, h: 1500 },
 { name: 'tracker-row-open-220', q: 'view=section&id=tracker&w=220', w: 260, h: 1500, act: `document.querySelector('[data-screen="controls.remap"] .lv-row').click()` },
 { name: 'tracker-review-220', q: 'view=section&id=tracker&w=220', w: 260, h: 1200, act: `document.querySelectorAll('.lv-answer')[2].click()` },
 { name: 'lint-220', q: 'view=section&id=lint&w=220', w: 260, h: 1300, act: `document.querySelector('.lv-details summary').click()` },
 { name: 'lint-300', q: 'view=section&id=lint&w=300', w: 340, h: 1300 },
 { name: 'ai-220', q: 'view=section&id=ai&w=220', w: 260, h: 1300, act: `document.querySelectorAll('.lv-row')[1].click()` },
 { name: 'comments-220', q: 'view=section&id=comments&w=220', w: 260, h: 1100 },
 { name: 'overrides-220', q: 'view=section&id=overrides&w=220', w: 260, h: 900 },
 { name: 'contracts-220', q: 'view=section&id=contracts&w=220', w: 260, h: 1100, act: `[...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Pack').click()` },
 { name: 'share-220', q: 'view=section&id=share&w=220', w: 260, h: 900 },
 { name: 'share-job-220', q: 'view=section&id=share&w=220', w: 260, h: 900, act: `[...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Export light').click()`, wait: 4500 },
 { name: 'inspector-300', q: 'view=inspector&screen=controls.remap&w=300', w: 340, h: 1700 },
 { name: 'inspector-menu-300', q: 'view=inspector&screen=menu&w=300', w: 340, h: 1700 },
 { name: 'element-300', q: 'view=element&w=300', w: 340, h: 1400 },
 // Section 9 blocks, each at 220 and 300 px.
 { name: 'w9-tracker-names-220', q: 'view=section&id=tracker&w=220', w: 260, h: 1500, act: "[...document.querySelectorAll('.lv-answer')].find(b=>/game names/.test(b.textContent)).click()" },
 { name: 'w9-tracker-300', q: 'view=section&id=tracker&w=300', w: 340, h: 1500 },
 { name: 'w9-lint-220', q: 'view=section&id=lint&w=220', w: 260, h: 1500, act: "document.querySelector('.lv-must .lv-decide-btn').click()" },
 { name: 'w9-lint-300', q: 'view=section&id=lint&w=300', w: 340, h: 1500, act: "[...document.querySelectorAll('.lv-details summary')].find(s=>/Store/.test(s.textContent)).click(); await new Promise(r=>setTimeout(r,200)); [...document.querySelectorAll('.lv-decide-btn')].find(b=>b.textContent==='Decide all').click()" },
 { name: 'w9-ai-220', q: 'view=section&id=ai&w=220', w: 260, h: 1400, act: "document.querySelectorAll('.lv-check-box')[0].click(); document.querySelectorAll('.lv-check-box')[1].click()" },
 { name: 'w9-ai-300', q: 'view=section&id=ai&w=300', w: 340, h: 1400 },
 { name: 'w9-overrides-220', q: 'view=section&id=overrides&w=220', w: 260, h: 1600, act: "[...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Select 1').click()" },
 { name: 'w9-overrides-300', q: 'view=section&id=overrides&w=300', w: 340, h: 1600, act: "[...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Reject').click()" },
 { name: 'w9-tokens-220', q: 'view=section&id=tokens&w=220', w: 260, h: 1300, act: "document.querySelector('.lv-tok').click()" },
 { name: 'w9-tokens-300', q: 'view=section&id=tokens&w=300', w: 340, h: 1300, act: "[...document.querySelectorAll('.lv-details summary')].forEach(s=>{ if(!s.parentElement.open) s.click(); })" },
 { name: 'w9-components-220', q: 'view=section&id=components&w=220', w: 260, h: 1200, act: "document.querySelector('[data-component] .lv-row').click(); await new Promise(r=>setTimeout(r,200)); [...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Show template').click()" },
 { name: 'w9-components-300', q: 'view=section&id=components&w=300', w: 340, h: 1200, act: "[...document.querySelectorAll('.lv-chip')].find(b=>/Candidates/.test(b.textContent)).click()" },
 { name: 'w9-intake-220', q: 'view=section&id=intake&w=220', w: 260, h: 1300, act: "document.querySelector('[data-intake] .lv-row').click()" },
 { name: 'w9-intake-300', q: 'view=section&id=intake&w=300', w: 340, h: 1300, act: "document.querySelector('[data-intake] .lv-row').click(); await new Promise(r=>setTimeout(r,300)); document.querySelectorAll('.lv-intake-report summary').forEach(s=>s.click())" },
 { name: 'w9-sync-220', q: 'view=section&id=sync&w=220', w: 260, h: 1100, act: "[...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Sync with the page').click()", wait: 4200 },
 { name: 'w9-sync-300', q: 'view=section&id=sync&w=300', w: 340, h: 1100, act: "[...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Build the page').click()", wait: 4200 },
 { name: 'w9-inspector-300', q: 'view=inspector&screen=menu&w=300', w: 340, h: 2600, act: "for (const t of ['Spec','Game bindings','Concepts']) [...document.querySelectorAll('.lv-details>summary')].find(s=>s.textContent.startsWith(t)).click(); await new Promise(r=>setTimeout(r,200)); [...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Show').click()" },
 { name: 'w9-inspector-220', q: 'view=inspector&screen=controls.remap&w=220', w: 260, h: 2400, act: "for (const t of ['Spec','Game bindings','Concepts']) [...document.querySelectorAll('.lv-details>summary')].find(s=>s.textContent.startsWith(t)).click()" },
 { name: 'w9-element-300', q: 'view=element&w=300', w: 340, h: 2000, act: "[...document.querySelectorAll('.lv-details>summary')].find(s=>s.textContent.startsWith('Style')).click()" },
 { name: 'w9-element-220', q: 'view=element&w=220', w: 260, h: 2000, act: "const i=document.querySelector('input[aria-label=Widget]'); i.value='WBP_Act'; i.dispatchEvent(new Event('input')); await new Promise(r=>setTimeout(r,700));" },
 { name: 'w9-layers-220', q: 'view=layers&w=220', w: 260, h: 600, act: "document.querySelectorAll('.lv-layer')[4].click()" },
 { name: 'w9-palette-220', q: 'view=palette&w=220', w: 260, h: 900 },
 { name: 'w9-palette-300', q: 'view=palette&w=300', w: 340, h: 900 },
 { name: 'w9-inspector-nohooks-300', q: 'view=inspector&screen=menu&w=300&hooks=0', w: 340, h: 1800, act: "[...document.querySelectorAll('.lv-details>summary')].find(s=>s.textContent.startsWith('Concepts')).click()" },
 { name: 'all', q: 'view=all', w: 2500, h: 1200 },
];

const browser = await launch({ width: 1400, height: 1200, port: Number(arg('cdp', 9527)) });
const report = [];
try {
 for (const s of shots) {
  if (only && !s.name.startsWith(only)) continue;
  const page = await browser.newPage({ width: s.w, height: s.h });
  await page.goto(BASE + '/?' + s.q, { ready: 'window.__ready === true', timeout: 20000 });
  await sleep(800);
  if (s.act) { await page.eval(`(async () => { ${s.act}; })()`, { value: false }); await sleep(s.wait || 700); }
  const png = await page.screenshot();
  const file = join(OUT, s.name + '.png');
  writeFileSync(file, png);
  const events = await page.eval('window.__events');
  report.push({ name: s.name, file, errors: page.errors, events });
  await page.close();
 }
} finally { await browser.close(); }
for (const r of report) console.log(r.name, r.errors.length ? 'ERRORS ' + JSON.stringify(r.errors) : 'no error', r.events.length ? 'events ' + JSON.stringify(r.events) : '');
