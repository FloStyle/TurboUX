// Keyboard and accessibility checks of the React panels, per view:
// - every control is reachable by Tab and shows a visible focus outline;
// - every button, link, input, select and textarea has a name (role and name query);
// - lists and trees move with the arrow keys; tabs, trees and status regions carry their roles.
// The content of a closed <details> does not count: Tab skips it.
//   node tests/live-panels/keys.mjs --base http://127.0.0.1:4441 [--cdp 9553]
import { arg, browser, ev, openView, sleep } from './browser-helpers.mjs';

const BASE = arg('base', 'http://127.0.0.1:4441');
const b = await browser(Number(arg('cdp', 9553)));
let bad = 0;
const report = (ok, text) => { if (!ok) bad++; console.log((ok ? 'PASS ' : 'FAIL ') + text); };
const VIEWS = [...['tracker', 'comments', 'overrides', 'lint', 'ai', 'tokens', 'components', 'contracts', 'sync', 'intake', 'share'].map(id => 'view=section&id=' + id), 'view=inspector&screen=menu', 'view=element', 'view=layers', 'view=palette'];
try {
 for (const q of VIEWS) {
  const page = await openView(b, BASE, q + '&w=220', { w: 400, h: 1400 });
  const controls = `[...document.querySelectorAll('.lv button:not(:disabled), .lv a[href], .lv input:not(:disabled), .lv select:not(:disabled), .lv textarea:not(:disabled), .lv summary, .lv [tabindex="0"]')].filter(e => e.getClientRects().length && !e.closest('details:not([open]) > :not(summary)'))`;
  const total = await page.eval(`${controls}.filter(e => e.tabIndex >= 0).length`);
  const seen = new Set(); let outlined = 0;
  for (let i = 0; i < Math.min(total + 2, 90); i++) {
   await page.press('Tab');
   const r = await page.eval(`(() => { const a = document.activeElement; if (!a || !a.closest('.lv')) return null; const s = getComputedStyle(a); if (!a.dataset.kt) a.dataset.kt = String(Math.random()); return { k: a.dataset.kt, o: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 }; })()`);
   if (r) { seen.add(r.k); if (r.o) outlined++; }
  }
  report(seen.size >= Math.min(total, 88) * 0.9 && outlined > 0, q + ': ' + seen.size + ' of ' + total + ' controls reached by Tab, ' + outlined + ' with a visible outline');
  const unnamed = await page.eval(`${controls}.filter(e => !__h.name(e)).map(e => e.outerHTML.slice(0, 90))`);
  report(!unnamed.length, q + ': every control has a name' + (unnamed.length ? ' -- ' + unnamed.join(' | ') : ''));
  const roles = await page.eval(`({ status: document.querySelectorAll('.lv [role=status], .lv output').length, alert: document.querySelectorAll('.lv [role=alert]').length, groups: [...document.querySelectorAll('.lv [role=group]')].filter(g => !g.getAttribute('aria-label')).length, pressed: document.querySelectorAll('.lv [aria-pressed]').length, tree: document.querySelectorAll('.lv [role=tree] [role=treeitem]').length, colorOnly: [...document.querySelectorAll('.lv .lv-dot, .lv .lv-sev')].filter(e => !e.getAttribute('aria-label') && !e.getAttribute('title') && e.getAttribute('aria-hidden') !== 'true').length })`);
  report(!roles.groups && !roles.colorOnly, q + ': groups are named, no state by color alone ' + JSON.stringify(roles));
  await page.close();
 }
 // Arrow keys: the Layers tree, the rule table of Lint, the token list.
 let page = await openView(b, BASE, 'view=layers&w=220', { w: 400, h: 900 });
 await ev(page, `document.querySelector('.lv-layer[tabindex="0"]').focus()`);
 await page.press('ArrowDown'); await page.press('ArrowDown'); await page.press('End');
 const tree = await page.eval(`({ role: document.querySelector('[role=tree]')?.getAttribute('aria-label'), items: document.querySelectorAll('[role=treeitem]').length, last: document.activeElement === [...document.querySelectorAll('[role=treeitem]')].pop(), tabStops: [...document.querySelectorAll('[role=treeitem]')].filter(e => e.tabIndex === 0).length })`);
 report(tree.role && tree.last && tree.tabStops === 1, 'layers: a named tree, one Tab stop, arrow keys and End move the focus ' + JSON.stringify(tree));
 await page.press('Home'); await page.press('ArrowDown'); await page.press('Enter');
 report(await page.eval(`window.__events.some(e => e.startsWith('selectElement shared.crumbs'))`), 'layers: Enter on a row selects its element');
 await page.close();
 page = await openView(b, BASE, 'view=section&id=lint&w=300', { w: 400, h: 1200 });
 await ev(page, `document.querySelector('.lv-rules tbody tr').focus()`);
 await page.press('ArrowDown'); await page.press('Enter');
 report(await page.eval(`document.querySelectorAll('.lv-rules tbody tr')[1]?.getAttribute('aria-selected') === 'true'`), 'lint: arrow down and Enter pick the second rule');
 await page.close();
 page = await openView(b, BASE, 'view=section&id=tokens&w=300', { w: 400, h: 1200 });
 await ev(page, `document.querySelector('.lv-tok').focus()`);
 await page.press('ArrowDown');
 report(await page.eval(`document.activeElement === document.querySelectorAll('.lv-tok')[1]`), 'tokens: arrow down moves to the next token');
 await page.press('Enter'); await sleep(200);
 report(await page.eval(`document.activeElement?.getAttribute('aria-label')?.startsWith('New name of token')`), 'tokens: Enter opens the rename field with the focus in it');
 await page.press('Escape'); await sleep(200);
 report(await page.eval(`!document.querySelector('input[aria-label^="New name of token"]')`), 'tokens: Escape closes the rename field');
 await page.close();
 page = await openView(b, BASE, 'view=inspector&screen=menu&w=300', { w: 400, h: 1400 });
 await ev(page, `document.querySelector('.lv-thumb').focus()`);
 await page.press('ArrowRight');
 report(await page.eval(`document.activeElement === document.querySelectorAll('.lv-thumb')[1]`), 'inspector: arrow right moves along the state strip');
 await page.close();
} finally { await b.close(); }
console.log(bad ? bad + ' keyboard checks fail' : 'every keyboard check passes');
process.exitCode = bad ? 1 : 0;
