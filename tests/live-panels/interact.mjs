// Drives the harness in headless Edge: saves, a 409 conflict, comments, override removal,
// provenance, and a job refused because another one runs. Checks the DOM after each step.
//   node tests/live-panels/interact.mjs --base http://127.0.0.1:4425 --out <dir> [--cdp 9525] [--project id] [--screen menu] [--fake]
// --fake: the fake server has a test hook to bump a revision. Without it, the script makes the
// conflict with a direct write through the API (and undoes the write at the end).
import { launch } from '../../tux/lib/cdp.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:4425');
const OUT = arg('out', 'shots');
const SCREEN = arg('screen', 'menu');
const FAKE = process.argv.includes('--fake');
// --wave9: the section 9 flows (decisions, tokens, bindings, override status, bulk provenance, spec,
// concept and intake upload). On by default with --fake; give it for a real server with the 9.13 routes.
const WAVE9 = FAKE || process.argv.includes('--wave9');
mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' -- ' + detail : '')); };

const browser = await launch({ width: 400, height: 1400, port: Number(arg('cdp', 9525)) });
let page;
async function open(q, w = 360, h = 1400) {
 if (page) await page.close();
 page = await browser.newPage({ width: w, height: h });
 await page.goto(BASE + '/?' + q, { ready: 'window.__ready === true', timeout: 20000 });
 await page.eval(`localStorage.setItem('turboux.author', 'panel-test')`);
 await sleep(900);
}
const ev = (js) => page.eval(`(async () => { ${js} })()`);
const until = async (js, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(js)) return true; await sleep(150); } return false; };
const shot = async name => writeFileSync(join(OUT, name + '.png'), await page.screenshot());
// The harness exposes the api through window.__api for test hooks.
const call = (path, body) => ev(`const k=(await (await fetch('/api/session')).json()).key; const r=await fetch('/api/live/'+${JSON.stringify(path)},{method:${body ? "'POST'" : "'GET'"},headers:{'X-TurboUI-Key':k,'Content-Type':'application/json'},body:${body ? 'JSON.stringify(' + JSON.stringify(body) + ')' : 'undefined'}}); return {status:r.status, body: await r.json().catch(()=>null)};`);

const undo = [];
try {
 await open('view=section&id=tracker&w=220');
 const project = await ev(`return (await (await fetch('/api/session')).ok) && document.title`);
 const pid = arg('project', null) || (await call('projects')).body[0].id;
 const before = (await call(pid + '/tracker')).body;
 const orig = before.screens[SCREEN] || {};
 undo.push(async () => { const now = (await call(pid + '/tracker')).body; await call(pid + '/tracker', { expectedRevision: now.revision, screen: SCREEN, author: 'panel-test', patch: { evidence: orig.evidence ?? null, notes: orig.notes ?? '' } }); });

 // --only9: skip steps 1 to 6 (the long lint job of a real server) and run the section 9 flows.
 if (!process.argv.includes('--only9')) {
 // 1. Tracker save.
 await ev(`document.querySelector('[data-screen="${SCREEN}"] .lv-row').click()`);
 await sleep(200);
 const next = orig.evidence === 'E2' ? 'E3' : 'E2';
 await ev(`const s=document.querySelector('[data-screen="${SCREEN}"] select[aria-label="Evidence level"]'); s.value='${next}'; s.dispatchEvent(new Event('change'));`);
 await ev(`[...document.querySelectorAll('[data-screen="${SCREEN}"] .lv-btn')].find(b=>b.textContent==='Save').click()`);
 check('tracker save updates the row badge', await until(`return document.querySelector('[data-screen="${SCREEN}"] .lv-badge[data-ev]')?.textContent==='${next}'`));
 check('tracker save sends a toast', (await ev('return window.__events')).some(e => e.startsWith('toast Tracker saved')));
 const after = (await call(pid + '/tracker')).body;
 check('server revision moved by one', after.revision === before.revision + 1, before.revision + ' -> ' + after.revision);

 // 2. Conflict: another writer saves first.
 await ev(`const ta=document.querySelector('[data-screen="${SCREEN}"] textarea[aria-label="Notes"]'); ta.value=ta.value+' [panel-test edit]'; ta.dispatchEvent(new Event('input'));`);
 if (FAKE) await call(pid + '/bump/tracker', {});
 else await call(pid + '/tracker', { expectedRevision: after.revision, screen: SCREEN, author: 'panel-test', patch: { notes: (orig.notes || '') + ' [other writer]' } });
 await ev(`[...document.querySelectorAll('[data-screen="${SCREEN}"] .lv-btn')].find(b=>b.textContent==='Save').click()`);
 check('409 shows the conflict notice', await until(`return /saved this screen before you/.test(document.body.textContent)`));
 await shot('flow-tracker-conflict');
 await ev(`[...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Reapply my edit').click()`);
 check('reapply restores the draft', await until(`return document.querySelector('[data-screen="${SCREEN}"] textarea[aria-label="Notes"]').value.includes('[panel-test edit]')`));
 await ev(`[...document.querySelectorAll('[data-screen="${SCREEN}"] .lv-btn')].find(b=>b.textContent==='Revert').click()`);

 // 3. Comment add, resolve, delete from the element panel.
 await open('view=element&w=300');
 const text = 'panel-test comment ' + Date.now();
 await ev(`const t=document.querySelector('textarea[aria-label^="New comment"]'); t.value=${JSON.stringify(text)}; t.dispatchEvent(new Event('input'));`);
 await ev(`[...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Add comment').click()`);
 check('comment appears after add', await until(`return document.body.textContent.includes(${JSON.stringify(text)})`));
 const added = ((await call(pid + '/feedback')).body.comments || []).find(c => c.text === text);
 check('server has the comment with the author', added && added.author === 'panel-test', added ? JSON.stringify({ id: added.id, uid: added.uid, n: added.n, screen: added.screen, status: added.status }) : 'missing');
 await ev(`const item=[...document.querySelectorAll('.lv-item')].find(i=>i.textContent.includes(${JSON.stringify(text)})); [...item.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Resolve').click()`);
 check('resolve marks it resolved', await until(`const item=[...document.querySelectorAll('.lv-item')].find(i=>i.textContent.includes(${JSON.stringify(text)})); return item && [...item.querySelectorAll('.lv-btn')].some(b=>b.textContent==='Reopen')`));
 await shot('flow-element-comment');
 await ev(`const item=[...document.querySelectorAll('.lv-item')].find(i=>i.textContent.includes(${JSON.stringify(text)})); const d=[...item.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Delete'); d.click(); d.click();`);
 check('delete removes it', await until(`return !document.body.textContent.includes(${JSON.stringify(text)})`));

 // 4. Job refused while another one runs.
 const other = await call(pid + '/jobs', { type: 'flow', args: {}, author: 'panel-test' });
 check('start a job from outside', other.status === 200, JSON.stringify(other));
 await open('view=section&id=lint&w=220');
 await ev(`[...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Run lint').click()`);
 check('second job is refused with a clear text', await until(`return /already running|job is running/.test(document.querySelector('.lv-job-line').textContent) && document.querySelector('.lv-job .lv-btn').disabled !== undefined`), await ev(`return document.querySelector('.lv-job-line').textContent`));
 await shot('flow-job-blocked');
 if (other.body && other.body.jobId) { for (let i = 0; i < 120; i++) { const s = await call(pid + '/jobs/' + other.body.jobId); if (s.body.status !== 'running') break; await sleep(1000); } }

 // 5. Lint job runs, polls, and shows the log and the result.
 // The panel follows the other job with its own poll: wait until it sees the end, then start.
 await until(`return !document.querySelector('.lv-job .lv-btn').disabled`, 8000);
 await ev(`[...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Run lint').click()`);
 // A fast server can end the job before the first look: Done also proves the start.
 check('lint job shows progress', await until(`return /Running lint|Done /.test(document.querySelector('.lv-job-line').textContent)`, 4000));
 await shot('flow-lint-running');
 check('lint job ends', await until(`return /Done|failed|Failed|error/i.test(document.querySelector('.lv-job-line').textContent)`, 240000), await ev(`return document.querySelector('.lv-job-line').textContent`));
 await shot('flow-lint-done');

 if (FAKE) {
  // 6. Override removal and provenance save: fake server only (they change project files).
  await open('view=section&id=overrides&w=220');
  const n0 = await ev(`return document.querySelectorAll('.lv-item').length`);
  await ev(`const b=[...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Remove'); b.click(); b.click();`);
  check('override remove drops one row', await until(`return document.querySelectorAll('.lv-item').length===${n0 - 1}`));
  await open('view=section&id=ai&w=220');
  await ev(`document.querySelectorAll('.lv-row')[0].click()`);
  await sleep(200);
  await ev(`const s=document.querySelector('select[aria-label^="Provenance"]'); s.value='authored'; s.dispatchEvent(new Event('change')); [...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Save').click()`);
  check('provenance save sends a toast', await until(`return window.__events.some(e=>e.startsWith('toast Provenance saved'))`));
 }

 }

 if (WAVE9) {
  // 7. Lint decision on a double-navigation finding.
  await open('view=section&id=lint&w=300');
  const decKey = await ev(`const b=document.querySelector('.lv-must .lv-decide-btn'); const l=b.getAttribute('aria-label'); b.click(); return l`);
  await sleep(300);
  await ev(`[...document.querySelectorAll('.lv-decide .lv-chip')].find(c=>c.textContent==='fix').click(); const r=document.querySelector('textarea[aria-label="Reason of the decision"]'); r.value='panel-test reason'; r.dispatchEvent(new Event('input')); [...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Save decision').click()`);
  check('decision save sends a toast', await until(`return window.__events.some(e=>e==='toast Decision saved')`), decKey);
  const decs = (await call(pid + '/decisions')).body;
  const mine = Object.entries((decs && decs.decisions) || {}).find(([, d]) => d.reason === 'panel-test reason');
  check('server has the decision with owner and reason', mine && mine[1].decision === 'fix', mine ? mine[0] : JSON.stringify(decs).slice(0, 200));
  check('the finding shows its decision badge', await until(`return [...document.querySelectorAll('.lv-must .lv-badge[data-decision=fix]')].length>0`));
  if (mine) undo.push(async () => { const d = (await call(pid + '/decisions')).body; await call(pid + '/decisions', { expectedRevision: d.revision, remove: [mine[0]], author: 'panel-test' }); });

  // 8. Token rename, then a 409 when another writer renamed first.
  await open('view=section&id=tokens&w=300');
  const tok = await ev(`const b=document.querySelector('.lv-tok'); b.click(); return b.closest('[data-token]').dataset.token`);
  await sleep(300);
  await ev(`const i=document.querySelector('input[aria-label^="New name of token"]'); i.value=${JSON.stringify(tok)}+'-pt'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
  check('token rename shows the new name', await until(`return !!document.querySelector('[data-token=${JSON.stringify(JSON.stringify(tok + '-pt')).slice(1, -1)}]')`), tok);
  undo.push(async () => { const t = (await call(pid + '/tokens')).body; await call(pid + '/tokens', { expectedRevision: t.revision, from: tok + '-pt', to: tok, author: 'panel-test' }); });
  const tdoc = (await call(pid + '/tokens')).body;
  await ev(`[...document.querySelectorAll('.lv-tok')][1].click()`);
  await sleep(300);
  const tok2 = await ev(`return document.querySelector('input[aria-label^="New name of token"]').value`);
  await call(pid + '/tokens', { expectedRevision: tdoc.revision, from: tok2, to: tok2 + '-other', author: 'other' });
  await ev(`const i=document.querySelector('input[aria-label^="New name of token"]'); i.value=${JSON.stringify(tok2)}+'-mine'; i.dispatchEvent(new Event('input')); [...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Rename').click()`);
  check('token rename 409 says the registry changed', await until(`return /changed on the server/.test(document.body.textContent)`));
  await shot('flow-token-conflict');
  undo.push(async () => { const t = (await call(pid + '/tokens')).body; await call(pid + '/tokens', { expectedRevision: t.revision, from: tok2 + '-other', to: tok2, author: 'panel-test' }); });

  // 9. Element binding: name search, then save.
  await open('view=element&w=300');
  // The asset field searches the index by a name prefix: T_ exists in any Unreal project with textures.
  await ev(`const i=document.querySelector('input[aria-label="Asset"]'); i.value='T_'; i.dispatchEvent(new Event('input'))`);
  check('name search lists index results', await until(`return document.querySelectorAll('.lv-hit').length>0`), await ev(`return document.querySelector('.lv-hits')?.textContent?.slice(0,80)`));
  // Take a name other than the saved one, so that the draft changes on a second run too.
  const prevAsset = ((await call(pid + '/bindings')).body.elements || {})['menu.news.card']?.asset || '';
  const picked = await ev(`const h=[...document.querySelectorAll('.lv-hit')].find(x => x.querySelector('span').textContent !== ${JSON.stringify(prevAsset)}); if (!h) return null; h.click(); return document.querySelector('input[aria-label="Asset"]').value`);
  await ev(`[...document.querySelectorAll('.lv-details')].find(d=>/Game binding/.test(d.querySelector('summary').textContent)).querySelector('.lv-btn-main').click()`);
  check('element binding saved', await until(`return window.__events.some(e=>e==='toast Element binding saved')`));
  const bnd = (await call(pid + '/bindings')).body;
  check('server binding has the picked asset', picked && bnd.elements && bnd.elements['menu.news.card'] && bnd.elements['menu.news.card'].asset === picked, picked + ' ' + JSON.stringify(bnd.elements && bnd.elements['menu.news.card']));
  await shot('flow-element-binding');

  // 10. Override status: accept a proposed record, hand a pending one to the agent.
  if (!FAKE) {
   // A real project can have no record: make two test records, removed at the end.
   const o = (await call(pid + '/overrides')).body;
   const made = await call(pid + '/overrides', { expectedRevision: o.revision, author: 'panel-test', upsert: [
    { target: { id: 'menu.news.title' }, screen: 'menu', state: null, css: { opacity: '0.9' }, note: 'panel-test proposed', author: 'panel-test', status: 'proposed' },
    { target: { id: 'menu.meta.build' }, screen: 'menu', state: null, css: { opacity: '0.8' }, note: 'panel-test pending', author: 'panel-test', status: 'pending' }] });
   check('test override records made', made.status === 200, JSON.stringify(made.body).slice(0, 200));
   const ids = (made.body && made.body.ids) || [];
   undo.push(async () => { const d = (await call(pid + '/overrides')).body; const left = (d.records || []).map(r => r.id).filter(id => ids.includes(id)); if (left.length) await call(pid + '/overrides', { expectedRevision: d.revision, remove: left, author: 'panel-test' }); });
  }
  await open('view=section&id=overrides&w=300');
  const prop = await ev(`const b=[...document.querySelectorAll('.lv-ov[data-status=proposed] .lv-btn')].find(b=>b.textContent==='Accept'); if(!b) return null; const id=b.closest('.lv-ov').dataset.override; b.click(); return id`);
  if (prop) check('accept moves proposed to pending', await until(`return !!document.querySelector('.lv-ov[data-status=pending][data-override=${JSON.stringify(prop)}]')`), prop);
  else check('a proposed record exists', false);
  const pend = await ev(`const it=document.querySelector('.lv-ov[data-status=pending]'); [...it.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Hand to agent').click(); return it.dataset.override`);
  await sleep(200);
  await ev(`const t=document.querySelector('.lv-inline-form textarea'); t.value='panel-test: make it a token'; [...document.querySelectorAll('.lv-inline-form .lv-btn')].find(b=>b.textContent==='Hand to agent').click()`);
  check('hand to agent moves it to requested', await until(`return !!document.querySelector('.lv-ov[data-status=requested][data-override=${JSON.stringify(pend)}]')`), pend);
  const ovs = (await call(pid + '/overrides')).body;
  const rec = (ovs.records || ovs.overrides || []).find(r => r.id === pend);
  check('server record carries the agent note', rec && rec.status === 'requested' && /panel-test/.test(rec.reason || ''), JSON.stringify(rec || null).slice(0, 200));
  await shot('flow-overrides-status');

  // 11. Provenance bulk set.
  await open('view=section&id=ai&w=300');
  await ev(`document.querySelectorAll('.lv-sel-row .lv-check-box')[0].click(); document.querySelectorAll('.lv-sel-row .lv-check-box')[1].click()`);
  await ev(`const s=document.querySelector('select[aria-label^="Origin to set"]'); s.value='authored'; s.dispatchEvent(new Event('change')); [...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Set 2').click()`);
  check('bulk set sends one write for two records', await until(`return window.__events.some(e=>e==='toast 2 records set to Authored')`));

  // 12. Spec of a screen: a new data field, saved.
  const specField = 'panel-test.f' + Date.now().toString(36);
  await open('view=inspector&screen=controls.remap&w=300');
  await ev(`[...document.querySelectorAll('.lv-details>summary')].find(s=>s.textContent.startsWith('Spec')).click()`);
  await sleep(200);
  await ev(`[...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Add data field').click(); const f=[...document.querySelectorAll('input[aria-label^="Field of data field"]')].pop(); f.value=${JSON.stringify(specField)}; f.dispatchEvent(new Event('input')); [...document.querySelectorAll('.lv-btn')].find(b=>b.textContent==='Save spec').click()`);
  check('spec save makes the file', await until(`return window.__events.some(e=>e==='toast Spec saved')`));
  const spec = (await call(pid + '/spec/controls.remap')).body;
  check('server spec has the data field', spec && JSON.stringify(spec).includes(specField), JSON.stringify(spec).slice(0, 160));

  // 13. Concept upload (a real PNG through the file input), then show it.
  await open('view=inspector&screen=menu&w=300');
  await ev(`[...document.querySelectorAll('.lv-details>summary')].find(s=>s.textContent.startsWith('Concepts')).click()`);
  await sleep(200);
  await ev(`[...document.querySelectorAll('.lv-details>summary')].find(s=>s.textContent.startsWith('Add a concept')).click()`);
  await ev(`const png=await (await fetch('/live/${pid}/thumb/menu.main.png')).blob(); const f=new File([png],'pass2.png',{type:'image/png'}); const dt=new DataTransfer(); dt.items.add(f); const i=document.querySelector('input[aria-label^="Picture of the concept"]'); i.files=dt.files; const t=document.querySelector('input[aria-label="Title of the new concept"]'); t.value='panel-test pass'; [...document.querySelectorAll('.lv-upload .lv-btn')].find(b=>b.textContent==='Upload').click()`);
  check('concept upload lists the new concept', await until(`return document.body.textContent.includes('panel-test pass')`, 8000), await ev(`return [...document.querySelectorAll('.lv-msg')].map(m=>m.textContent).join('|')`));
  await shot('flow-concept-upload');

  // 14. Intake upload; the page route answers with the sandbox header.
  await open('view=section&id=intake&w=300');
  await ev(`const f=new File(['<!doctype html><title>pt</title>panel-test intake'],'panel-test.html',{type:'text/html'}); const dt=new DataTransfer(); dt.items.add(f); const i=document.querySelector('input[aria-label="HTML page made with the kit"]'); i.files=dt.files; i.dispatchEvent(new Event('change')); [...document.querySelectorAll('.lv-upload .lv-btn')].find(b=>b.textContent==='Upload').click()`);
  check('intake upload lists the page', await until(`return !!document.querySelector('[data-intake="panel-test"]')`));
  const csp = await ev(`const r=await fetch('/live/${pid}/intake/panel-test/'); return r.headers.get('content-security-policy')`);
  check('intake page is served sandboxed', /sandbox/.test(csp || '') && !/allow-same-origin/.test(csp || ''), csp);
 }
} finally {
 for (const f of undo) { try { await f(); } catch (e) { console.log('undo failed', e.message); } }
 if (page) await page.close();
 await browser.close();
}
console.log(results.filter(r => r.ok).length + ' of ' + results.length + ' checks pass');
process.exitCode = results.every(r => r.ok) ? 0 : 1;
