// Runs the React live panels inside the real application against a real server (the Node server or the
// Rust host), on the demo project: each rail section, a frame selection, the Live view with an element selected from the Layers
// tree, a comment added and resolved, a tracker change, a 409 made by a second client, and the lint job.
// Screenshots go to --out; page errors of the panels fail the run.
//   node server/app.js --port 4442      (first start serves a copy of examples/live-demo)
//   or: rust-host/target/debug/turboui-host.exe --port 4442   (the same first start, no Node server)
//   node tests/live-panels/app-run.mjs --base http://127.0.0.1:4442 --out <dir> [--cdp 9557]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from '../../tux/lib/cdp.mjs';
import { PAGE_HELPERS, arg, sleep } from './browser-helpers.mjs';

const BASE = arg('base', 'http://127.0.0.1:4442');
const OUT = arg('out', 'shots-app');
mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' -- ' + String(detail).slice(0, 300) : '')); };
const b = await launch({ width: 1600, height: 1000, port: Number(arg('cdp', 9557)) });
const page = await b.newPage({ width: 1600, height: 1000 });
const run = js => page.eval(`(async () => { ${js} })()`);
const until = async (js, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await run(js)) return true; await sleep(150); } return false; };
const shot = async name => writeFileSync(join(OUT, name + '.png'), await page.screenshot());
// The second client: the same service key, outside the page state of the application.
const call = (path, body) => run(`const k=(await (await fetch('/api/session')).json()).key; const r=await fetch('/api/live/'+${JSON.stringify(path)},{method:${body ? "'POST'" : "'GET'"},headers:{'X-TurboUX-Key':k,'Content-Type':'application/json'},body:${body ? 'JSON.stringify(' + JSON.stringify(body) + ')' : 'undefined'}}); return {status:r.status, body: await r.json().catch(()=>null)};`);
const center = async sel => run(`const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + Math.min(r.height / 2, 14)]`);
try {
 await page.addInitScript(PAGE_HELPERS + `;try { localStorage.setItem('turboux.user', 'app-run'); } catch {}`);
 await page.goto(BASE + '/', { ready: 'document.body.dataset.live === "true" && document.querySelectorAll(".live-rail-button").length === 11', timeout: 30000 });
 await sleep(1500);
 const pid = (await call('projects')).body[0].id;
 // 1. Each rail section mounts its React root in the rail panel.
 for (const id of ['tracker', 'comments', 'overrides', 'lint', 'ai', 'tokens', 'components', 'contracts', 'sync', 'intake', 'share']) {
  await run(`document.querySelector('.live-rail-button[data-section="${id}"]').click()`);
  const ok = await until(`const p=document.getElementById('live-rail-panel'); return !p.hidden && p.querySelectorAll('.lv-root').length === 1 && !!p.querySelector('.lv-head h2') && !p.querySelector('.lv-loading')`);
  check('section ' + id + ' draws in the rail', ok, await run(`return document.getElementById('live-rail-panel').innerText.slice(0, 80).replace(/\\s+/g, ' ')`));
  await shot('app-section-' + id);
 }
 // 2. A frame selection shows the screen inspector.
 const [fx, fy] = await center('section.screen-frame[data-screen="menu"] header');
 await page.click(fx, fy);
 check('a frame selection shows the inspector', await until(`return document.querySelector('.live-screen-box h2.lv-title')?.textContent === 'Main menu'`));
 await shot('app-inspector');
 // 3. A tracker change from the inspector.
 const before = (await call(pid + '/tracker')).body;
 await run(`const box=document.querySelector('.live-screen-box'); __h.set(box.querySelector('textarea[aria-label="Notes"]'), 'app-run note ' + Date.now()); await new Promise(r=>setTimeout(r,50)); __h.btn('Save', box).click();`);
 check('tracker save writes one revision', await until(`const k=(await (await fetch('/api/session')).json()).key; const t=await (await fetch('/api/live/${pid}/tracker',{headers:{'X-TurboUX-Key':k}})).json(); return t.revision === ${before.revision + 1}`));
 // 4. A 409: a second client saves first, then the inspector saves its draft.
 // The panel reloads after the save (and again on the event of the write): a draft typed before the reload
 // is lost, so the draft waits for the editor that shows the saved note.
 await until(`return /^app-run note/.test(document.querySelector('.live-screen-box textarea[aria-label="Notes"]')?.value ?? '')`);
 await sleep(500);
 await run(`__h.set(document.querySelector('.live-screen-box textarea[aria-label="Notes"]'), 'app-run draft')`);
 const now = (await call(pid + '/tracker')).body;
 // A server with an event stream reloads the panel soon after the second write, and the reload drops the
 // draft: the inspector saves in the same task as the answer of the second write, before any reload.
 const second = JSON.stringify({ expectedRevision: now.revision, screen: 'menu', author: 'second client', patch: { notes: 'second client note' } });
 const other = await run(`const k=(await (await fetch('/api/session')).json()).key; const r=await fetch('/api/live/${pid}/tracker',{method:'POST',headers:{'X-TurboUX-Key':k,'Content-Type':'application/json'},body:${JSON.stringify(second)}}); __h.btn('Save', document.querySelector('.live-screen-box')).click(); return {status:r.status, body: await r.json().catch(()=>null)};`);
 check('the second client saves', other.status === 200, JSON.stringify(other.body));
 check('the 409 shows the conflict notice with reapply', await until(`return /saved this screen before you/.test(document.querySelector('.live-screen-box').textContent) && !!__h.btn('Reapply my edit')`));
 await shot('app-tracker-409');
 await run(`__h.btn('Reapply my edit').click()`);
 check('reapply restores the draft', await until(`return document.querySelector('.live-screen-box textarea[aria-label="Notes"]').value === 'app-run draft'`));
 await run(`__h.btn('Revert', document.querySelector('.live-screen-box')).click()`);
 // 5. The Live view of the screen: the Layers tree, then an element selected from it.
 const [gx, gy] = await center('section.screen-frame[data-screen="menu"] header');
 await page.click(gx, gy); await sleep(150); await run(`document.querySelector('section.screen-frame[data-screen="menu"] header').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
 check('the Live view opens with its Layers tree', await until(`return [...document.querySelectorAll('.live-layers .lv-layer')].some(b => b.dataset.key?.startsWith('menu.'))`, 20000), await run(`return document.querySelector('.live-layers')?.innerText.slice(0, 80)`));
 await run(`[...document.querySelectorAll('.live-layers .lv-layer')].find(b => b.dataset.key === 'menu.news.card' || b.dataset.key?.startsWith('menu.news')).click()`);
 check('an element selected from the tree shows the element panel', await until(`return /^menu\\.news/.test(document.querySelector('.live-element-box h2.lv-title')?.textContent ?? '')`, 10000), await run(`return document.querySelector('.live-element-box')?.innerText.slice(0, 120)`));
 check('the element row is marked in the tree', await until(`return !!document.querySelector('.live-layers .lv-layer[aria-selected=true]')`));
 await shot('app-live-element');
 // 6. A comment added and resolved from the element panel.
 const text = 'app-run comment ' + Date.now();
 await run(`const box=document.querySelector('.live-element-box'); __h.set(box.querySelector('textarea[aria-label^="New comment"]'), ${JSON.stringify(text)}); await new Promise(r=>setTimeout(r,50)); __h.btn('Add comment', box).click();`);
 check('the comment appears', await until(`return document.querySelector('.live-element-box').textContent.includes(${JSON.stringify(text)})`));
 // The page draws the comment before the write answers: wait for the server state, not for the page text.
 const feedbackHas = `const k=(await (await fetch('/api/session')).json()).key; const f=await (await fetch('/api/live/${pid}/feedback',{headers:{'X-TurboUX-Key':k}})).json(); return (f.comments || []).some(x => x.text === ${JSON.stringify(text)})`;
 await until(feedbackHas);
 const c = ((await call(pid + '/feedback')).body.comments || []).find(x => x.text === text);
 check('the server has the comment with its author', c && c.author === 'app-run', JSON.stringify(c ?? null).slice(0, 160));
 const item = `[...document.querySelectorAll('.live-element-box .lv-item')].find(x=>x.textContent.includes(${JSON.stringify(text)}) && !!__h.btn('Resolve', x))`;
 check('the comment offers Resolve', await until(`return !!${item}`), await run(`return [...document.querySelectorAll('.live-element-box .lv-item')].map(x => x.innerText.replace(/\\s+/g, ' ').slice(0, 100)).join(' || ')`));
 await run(`__h.btn('Resolve', ${item}).click();`);
 check('the comment is resolved', await until(`const i=[...document.querySelectorAll('.live-element-box .lv-item')].find(x=>x.textContent.includes(${JSON.stringify(text)})); return !!i && !!__h.btn('Reopen', i)`));
 await shot('app-comment-resolved');
 // 7. The lint job from the Lint section.
 await run(`document.querySelector('.live-rail-button[data-section="lint"]').click()`);
 await until(`return !!__h.btn('Run lint')`);
 await run(`__h.btn('Run lint').click()`);
 check('the lint job runs', await until(`return /Running lint|Done/.test(document.querySelector('#live-rail-panel .lv-job-line')?.textContent ?? '')`, 8000));
 check('the lint job ends', await until(`return /Done|failed/i.test(document.querySelector('#live-rail-panel .lv-job-line')?.textContent ?? '')`, 240000), await run(`return document.querySelector('#live-rail-panel .lv-job-line')?.textContent`));
 check('the lint findings are drawn', await until(`return /findings/.test(document.getElementById('live-rail-panel').textContent)`));
 await shot('app-lint-done');
} finally {
 // Errors of the panels: exceptions and console errors. The 404 of application routes that the
 // Node server does not have (tool catalog, binary library, UI sync) and the expected 409 are other areas.
 const errs = page.errors.filter(e => !(e.type === 'log' && /status of (404|409)/.test(e.text)));
 check('no exception and no console error', !errs.length, JSON.stringify(errs));
 console.log('other logged loads (not panel errors): ' + JSON.stringify([...new Set(page.errors.filter(e => e.type === 'log').map(e => e.url || e.text))]));
 await page.close();
 await b.close();
}
console.log(results.filter(Boolean).length + ' of ' + results.length + ' checks pass');
process.exitCode = results.every(Boolean) ? 0 : 1;
