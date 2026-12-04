// Mount and dispose every region of the live panels N times (default 100): after the last dispose, no
// timer, interval, global listener or DOM node of the panels may stay. Also measures the render time
// of long lists (Layers with 1000 rows, the filter of a long list).
//   node tests/live-panels/leaks.mjs --base http://127.0.0.1:4441 [--cdp 9555] [--n 100]
import { arg, browser, openView, sleep } from './browser-helpers.mjs';

const BASE = arg('base', 'http://127.0.0.1:4441');
const N = Number(arg('n', 100));
const b = await browser(Number(arg('cdp', 9555)));
let bad = 0;
const report = (ok, text) => { if (!ok) bad++; console.log((ok ? 'PASS ' : 'FAIL ') + text); };
try {
 const page = await openView(b, BASE, 'view=leaks&leaks=1&n=' + N, { w: 400, h: 900 });
 for (let i = 0; i < 600 && !(await page.eval('!!window.__leakResult')); i++) await sleep(200);
 const r = await page.eval('window.__leakResult');
 report(!!r, 'the mount loop ran');
 if (r) {
  report(r.after.timeouts <= r.before.timeouts, 'timeouts after ' + N + ' mounts: ' + r.before.timeouts + ' -> ' + r.after.timeouts);
  report(r.after.intervals <= r.before.intervals, 'intervals after ' + N + ' mounts: ' + r.before.intervals + ' -> ' + r.after.intervals);
  report(r.after.listeners <= r.before.listeners, 'window and document listeners after ' + N + ' mounts: ' + r.before.listeners + ' -> ' + r.after.listeners);
  report(r.nodes === 0, 'roots left after a dispose: ' + r.nodes);
 }
 report(!page.errors.filter(e => !/status of 409/.test(e.text)).length, 'no page error: ' + JSON.stringify(page.errors).slice(0, 300));
 await page.close();
 // Long lists: 1000 layer rows (300 drawn, then pages of 300), and a filter keystroke.
 const p2 = await openView(b, BASE, 'view=layers&rows=1000&w=300', { w: 400, h: 900 });
 const first = await p2.eval('window.__layersMs');
 const t = await p2.eval(`(async () => { const t0 = performance.now(); __h.set('input[aria-label="Find a layer"]', 'bulk'); await new Promise(r => requestAnimationFrame(() => setTimeout(r))); const t1 = performance.now(); __h.btn([...document.querySelectorAll('.lv-more')].pop()?.textContent ?? '')?.click(); await new Promise(r => requestAnimationFrame(() => setTimeout(r))); return { filter: t1 - t0, more: performance.now() - t1, rows: document.querySelectorAll('.lv-layer').length }; })()`);
 report(first < 400 && t.filter < 300 && t.more < 300, 'layers, 1013 nodes: first draw ' + Math.round(first) + ' ms, filter ' + Math.round(t.filter) + ' ms, next page ' + Math.round(t.more) + ' ms, ' + t.rows + ' rows drawn');
 const sel = await p2.eval(`(async () => { const t0 = performance.now(); window.__layers.select('bulk.item[*]', 7); await new Promise(r => requestAnimationFrame(() => setTimeout(r))); return performance.now() - t0; })()`);
 report(sel < 100, 'layers: a selection from the page redraws in ' + Math.round(sel) + ' ms (memoized rows)');
 await p2.close();
} finally { await b.close(); }
console.log(bad ? bad + ' checks fail' : 'every leak and timing check passes');
process.exitCode = bad ? 1 : 0;
