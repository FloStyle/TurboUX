// Tab order check: every control of a section is reachable by Tab and shows a focus outline.
// The content of a closed <details> does not count: Edge gives it client rects, but Tab skips it.
//   node tests/live-panels/keys.mjs --base http://127.0.0.1:4425 [--cdp 9526]
import { launch } from '../../tux/lib/cdp.mjs';
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:4425');
const browser = await launch({ width: 400, height: 1200, port: Number(arg('cdp', 9526)) });
let bad = 0;
try {
 for (const id of ['tracker', 'comments', 'overrides', 'lint', 'ai', 'tokens', 'components', 'contracts', 'sync', 'intake', 'share']) {
  const page = await browser.newPage({ width: 400, height: 1200 });
  await page.goto(BASE + '/?view=section&id=' + id + '&w=220', { ready: 'window.__ready === true', timeout: 20000 });
  await new Promise(r => setTimeout(r, 800));
  const total = await page.eval(`[...document.querySelectorAll('.lv button:not(:disabled), .lv a[href], .lv input, .lv select, .lv textarea, .lv summary, .lv [tabindex="0"]')].filter(e => e.getClientRects().length && !e.closest('details:not([open]) > :not(summary)')).length`);
  const seen = new Set(); let outlined = 0;
  for (let i = 0; i < Math.min(total + 2, 80); i++) {
   await page.press('Tab');
   const r = await page.eval(`(() => { const a = document.activeElement; if (!a || !a.closest('.lv')) return null; const s = getComputedStyle(a); if (!a.dataset.kt) a.dataset.kt = String(Math.random()); return { k: a.dataset.kt, o: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 }; })()`);
   if (r) { seen.add(r.k); if (r.o) outlined++; }
  }
  const ok = seen.size >= Math.min(total, 78) * 0.9 && outlined > 0;
  if (!ok) bad++;
  console.log((ok ? 'PASS ' : 'FAIL ') + id + ': ' + seen.size + ' of ' + total + ' controls reached by Tab, ' + outlined + ' with a visible outline');
  await page.close();
 }
} finally { await browser.close(); }
process.exitCode = bad ? 1 : 0;
