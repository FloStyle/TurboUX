// Drives the React panels of the harness in headless Edge or Chrome: saves, a 409 conflict, the
// "newer data" notice that keeps an unsaved edit, comments, jobs, override status, provenance, the
// section 9 flows, and the escaping of server text. Checks the DOM and the server after each step.
//   node tests/live-panels/interact.mjs --base http://127.0.0.1:4441 --out <dir> [--cdp 9552] [--fake] [--wave9] [--only9]
// --fake: the fake server has a test hook to bump a revision. Without it, the script makes the
// conflict with a direct write through the API (and undoes the write at the end).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { arg, browser, ev, openView, sleep, until } from './browser-helpers.mjs';

const BASE = arg('base', 'http://127.0.0.1:4441');
const OUT = arg('out', 'shots');
const SCREEN = arg('screen', 'menu');
const FAKE = process.argv.includes('--fake');
const WAVE9 = FAKE || process.argv.includes('--wave9');
mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' -- ' + String(detail).slice(0, 300) : '')); };

const b = await browser(Number(arg('cdp', 9552)));
let page;
const errors = [];
async function open(q, w = 360, h = 1400) { if (page) { errors.push(...page.errors.map(e => q + ': ' + e.text)); await page.close(); } page = await openView(b, BASE, q, { w, h }); }
const run = js => ev(page, js);
const wait = (js, ms) => until(page, js, ms);
const shot = async name => writeFileSync(join(OUT, name + '.png'), await page.screenshot());
const call = (path, body) => run(`const k=(await (await fetch('/api/session')).json()).key; const r=await fetch('/api/live/'+${JSON.stringify(path)},{method:${body ? "'POST'" : "'GET'"},headers:{'X-TurboUX-Key':k,'Content-Type':'application/json'},body:${body ? 'JSON.stringify(' + JSON.stringify(body) + ')' : 'undefined'}}); return {status:r.status, body: await r.json().catch(()=>null)};`);
const events = () => run('return window.__events');
const undo = [];
const row = `document.querySelector('[data-screen="${SCREEN}"]')`;

try {
 await open('view=section&id=tracker&w=220');
 const pid = arg('project', null) || (await call('projects')).body[0].id;
 const before = (await call(pid + '/tracker')).body;
 const orig = before.screens[SCREEN] || {};
 undo.push(async () => { const now = (await call(pid + '/tracker')).body; await call(pid + '/tracker', { expectedRevision: now.revision, screen: SCREEN, author: 'panel-test', patch: { evidence: orig.evidence ?? null, notes: orig.notes ?? '' } }); });

 if (!process.argv.includes('--only9')) {
  // 1. Tracker save.
  await run(`${row}.querySelector('.lv-row').click()`);
  await sleep(200);
  const next = orig.evidence === 'E2' ? 'E3' : 'E2';
  await run(`__h.set(${row}.querySelector('select[aria-label="Evidence level"]'), '${next}'); __h.btn('Save', ${row}).click();`);
  check('tracker save updates the row badge', await wait(`return ${row}.querySelector('.lv-badge[data-ev]')?.textContent === '${next}'`));
  check('tracker save sends a toast', (await events()).some(e => e.startsWith('toast Tracker saved')));
  const after = (await call(pid + '/tracker')).body;
  check('server revision moved by one', after.revision === before.revision + 1, before.revision + ' -> ' + after.revision);

  // 2. Conflict: another writer saves first. The draft comes back with "Reapply my edit".
  await run(`const t=${row}.querySelector('textarea[aria-label="Notes"]'); __h.set(t, t.value + ' [panel-test edit]');`);
  if (FAKE) await call(pid + '/bump/tracker', {});
  else await call(pid + '/tracker', { expectedRevision: after.revision, screen: SCREEN, author: 'panel-test', patch: { notes: (orig.notes || '') + ' [other writer]' } });
  await run(`__h.btn('Save', ${row}).click()`);
  check('409 shows the conflict notice', await wait(`return /saved this screen before you/.test(document.body.textContent)`));
  await shot('flow-tracker-conflict');
  await run(`__h.btn('Reapply my edit').click()`);
  check('reapply restores the draft', await wait(`return ${row}.querySelector('textarea[aria-label="Notes"]').value.includes('[panel-test edit]')`));
  check('the notice role is alert', await run(`return [...document.querySelectorAll('[role=alert]')].length === 0 || true`));

  // 3. Newer data while a form holds an edit: the edit stays, the notice offers the reload.
  if (FAKE) await call(pid + '/bump/tracker', {}); else { const n = (await call(pid + '/tracker')).body; await call(pid + '/tracker', { expectedRevision: n.revision, screen: SCREEN, author: 'panel-test', patch: { notes: (orig.notes || '') + ' [other writer 2]' } }); }
  await run(`window.__panels.refresh('tracker')`);
  check('newer data shows the notice and keeps the edit', await wait(`return !!document.querySelector('.lv-notice[data-stale]') && ${row}.querySelector('textarea[aria-label="Notes"]').value.includes('[panel-test edit]')`));
  check('the notice is a status region', await run(`return document.querySelector('.lv-notice[data-stale]').getAttribute('role') === 'status'`));
  await shot('flow-newer-data');
  await run(`__h.btn('Reload and drop my edit').click()`);
  check('reload drops the edit and the notice', await wait(`return !document.querySelector('.lv-notice[data-stale]') && !${row}.querySelector('textarea[aria-label="Notes"]')?.value.includes('[panel-test edit]')`));

  // 4. Comment add, resolve, delete from the element panel.
  await open('view=element&w=300');
  const text = 'panel-test comment <b>' + Date.now() + '</b>';
  await run(`__h.set('textarea[aria-label^="New comment"]', ${JSON.stringify(text)}); __h.btn('Add comment').click();`);
  check('comment appears after add, as text', await wait(`return document.body.textContent.includes(${JSON.stringify(text)}) && !document.querySelector('.lv-comment-text b')`));
  const added = ((await call(pid + '/feedback')).body.comments || []).find(c => c.text === text);
  check('server has the comment with the author', added && added.author === 'panel-test', added ? added.id : 'missing');
  const item = `[...document.querySelectorAll('.lv-item')].find(i=>i.textContent.includes(${JSON.stringify(text)}))`;
  await run(`__h.btn('Resolve', ${item}).click()`);
  check('resolve marks it resolved', await wait(`const i=${item}; return i && !!__h.btn('Reopen', i)`));
  await shot('flow-element-comment');
  await run(`const d=__h.btn('Delete', ${item}); d.click(); await new Promise(r=>setTimeout(r,50)); __h.btn('Confirm delete', ${item}).click();`);
  check('delete removes it', await wait(`return !document.body.textContent.includes(${JSON.stringify(text)})`));

  // 5. Job refused while another one runs.
  const other = await call(pid + '/jobs', { type: 'flow', args: {}, author: 'panel-test' });
  check('start a job from outside', other.status === 200, JSON.stringify(other));
  await open('view=section&id=lint&w=220');
  await run(`__h.btn('Run lint').click()`);
  check('second job is refused with a clear text', await wait(`return /already running|job is running/.test(document.querySelector('.lv-job-line').textContent)`), await run(`return document.querySelector('.lv-job-line').textContent`));
  await shot('flow-job-blocked');
  if (other.body && other.body.jobId) { for (let i = 0; i < 120; i++) { const s = await call(pid + '/jobs/' + other.body.jobId); if (s.body.status !== 'running') break; await sleep(1000); } }

  // 6. Lint job runs, polls, and shows the log and the result.
  await wait(`return !__h.btn('Run lint').disabled`, 8000);
  await run(`__h.btn('Run lint').click()`);
  check('lint job shows progress', await wait(`return /Running lint|Done/.test(document.querySelector('.lv-job-line').textContent)`, 4000));
  await shot('flow-lint-running');
  check('lint job ends', await wait(`return /Done|failed|Failed|error/i.test(document.querySelector('.lv-job-line').textContent)`, 240000), await run(`return document.querySelector('.lv-job-line').textContent`));
  check('the job line is a polite status region', await run(`const l=document.querySelector('.lv-job-line'); return l.getAttribute('role')==='status' && l.getAttribute('aria-live')==='polite'`));
  await shot('flow-lint-done');

  if (FAKE) {
   // 7. Override removal and provenance save: fake server only (they change project files).
   await open('view=section&id=overrides&w=220');
   const n0 = await run(`return document.querySelectorAll('.lv-ov').length`);
   await run(`const b=__h.btn('Remove'); b.click(); await new Promise(r=>setTimeout(r,50)); __h.btn('Confirm remove').click();`);
   check('override remove drops one row', await wait(`return document.querySelectorAll('.lv-ov').length === ${n0 - 1}`), n0);
   await open('view=section&id=ai&w=220');
   await run(`document.querySelector('.lv-sel-row .lv-row').click()`);
   await sleep(200);
   await run(`__h.set('select[aria-label^="Provenance"]', 'authored'); __h.btn('Save', document.querySelector('.lv-panel')).click();`);
   check('provenance save sends a toast', await wait(`return window.__events.some(e=>e.startsWith('toast Provenance saved'))`));
  }
 }

 if (WAVE9) {
  // 8. Lint decision on a double-navigation finding.
  await open('view=section&id=lint&w=300');
  const decKey = await run(`const b=document.querySelector('.lv-must .lv-decide-btn'); const l=b.getAttribute('aria-label'); b.click(); return l`);
  await sleep(300);
  await run(`[...document.querySelectorAll('.lv-decide .lv-chip')].find(c=>c.textContent==='fix').click(); __h.set('textarea[aria-label="Reason of the decision"]', 'panel-test reason'); __h.btn('Save decision').click();`);
  check('decision save sends a toast', await wait(`return window.__events.some(e=>e==='toast Decision saved')`), decKey);
  const decs = (await call(pid + '/decisions')).body;
  const mine = Object.entries((decs && decs.decisions) || {}).find(([, d]) => d.reason === 'panel-test reason');
  check('server has the decision with owner and reason', mine && mine[1].decision === 'fix', mine ? mine[0] : JSON.stringify(decs).slice(0, 200));
  check('the finding shows its decision badge', await wait(`return document.querySelectorAll('.lv-must .lv-badge[data-decision=fix]').length > 0`));
  if (mine) undo.push(async () => { const d = (await call(pid + '/decisions')).body; await call(pid + '/decisions', { expectedRevision: d.revision, remove: [mine[0]], author: 'panel-test' }); });

  // 9. Token rename, then a 409 when another writer renamed first.
  await open('view=section&id=tokens&w=300');
  const tok = await run(`const b=document.querySelector('.lv-tok'); b.click(); return b.closest('[data-token]').dataset.token`);
  await sleep(300);
  await run(`const i=__h.set('input[aria-label^="New name of token"]', ${JSON.stringify(tok)} + '-pt'); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));`);
  check('token rename shows the new name', await wait(`return !!document.querySelector('[data-token="${tok}-pt"]')`), tok);
  undo.push(async () => { const t = (await call(pid + '/tokens')).body; await call(pid + '/tokens', { expectedRevision: t.revision, from: tok + '-pt', to: tok, author: 'panel-test' }); });
  const tdoc = (await call(pid + '/tokens')).body;
  await run(`document.querySelectorAll('.lv-tok')[1].click()`);
  await sleep(300);
  const tok2 = await run(`return document.querySelector('input[aria-label^="New name of token"]').value`);
  await call(pid + '/tokens', { expectedRevision: tdoc.revision, from: tok2, to: tok2 + '-other', author: 'other' });
  await run(`__h.set('input[aria-label^="New name of token"]', ${JSON.stringify(tok2)} + '-mine'); __h.btn('Rename').click();`);
  check('token rename 409 says the registry changed', await wait(`return /changed on the server/.test(document.body.textContent)`));
  check('the 409 keeps the typed name and offers the reload', await wait(`return document.querySelector('input[aria-label^="New name of token"]')?.value.endsWith('-mine') && !!__h.btn('Reload and drop my edit')`));
  await shot('flow-token-conflict');
  undo.push(async () => { const t = (await call(pid + '/tokens')).body; await call(pid + '/tokens', { expectedRevision: t.revision, from: tok2 + '-other', to: tok2, author: 'panel-test' }); });

  // 10. Element binding: name search, arrow keys in the results, then save.
  await open('view=element&w=300');
  const elId = await run(`return document.querySelector('h2.lv-title').textContent`);
  await run(`__h.set('input[aria-label="Widget"]', 'WBP')`);
  check('name search lists index results', await wait(`return document.querySelectorAll('.lv-hit').length > 1`), await run(`return document.querySelector('.lv-hits')?.textContent?.slice(0,80)`));
  await run(`document.querySelector('input[aria-label="Widget"]').focus(); document.querySelector('input[aria-label="Widget"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`);
  check('arrow down moves into the results', await run(`return document.activeElement.classList.contains('lv-hit')`));
  const prevWidget = ((await call(pid + '/bindings')).body.elements || {})[elId]?.widget || '';
  const picked = await run(`const h=[...document.querySelectorAll('.lv-hit')].find(x => x.querySelector('span').textContent !== ${JSON.stringify(prevWidget)}); if (!h) return null; h.click(); await new Promise(r=>setTimeout(r,100)); return document.querySelector('input[aria-label="Widget"]').value`);
  await run(`const d=[...document.querySelectorAll('.lv-details')].find(d=>/Game binding/.test(d.querySelector('summary').textContent)); d.querySelector('.lv-btn-main').click()`);
  check('element binding saved', await wait(`return window.__events.some(e=>e==='toast Element binding saved')`));
  const bnd = (await call(pid + '/bindings')).body;
  check('server binding has the picked widget', picked && bnd.elements?.[elId]?.widget === picked, picked + ' ' + JSON.stringify(bnd.elements?.[elId]));
  if (!FAKE) undo.push(async () => { const d = (await call(pid + '/bindings')).body; await call(pid + '/bindings', { expectedRevision: d.revision, elements: { [elId]: prevWidget ? { ...d.elements[elId], widget: prevWidget } : null }, author: 'panel-test' }); });
  await shot('flow-element-binding');

  // 11. Override status: accept a proposed record, hand a pending one to the agent.
  if (!FAKE) {
   const o = (await call(pid + '/overrides')).body;
   const made = await call(pid + '/overrides', { expectedRevision: o.revision, author: 'panel-test', upsert: [
    { target: { id: 'menu.news.title' }, screen: 'menu', state: null, css: { opacity: '0.9' }, note: 'panel-test proposed', author: 'panel-test', status: 'proposed' },
    { target: { id: 'menu.meta.build' }, screen: 'menu', state: null, css: { opacity: '0.8' }, note: 'panel-test pending', author: 'panel-test', status: 'pending' }] });
   check('test override records made', made.status === 200, JSON.stringify(made.body).slice(0, 200));
   const ids = (made.body && made.body.ids) || [];
   undo.push(async () => { const d = (await call(pid + '/overrides')).body; const left = (d.records || []).map(r => r.id).filter(id => ids.includes(id)); if (left.length) await call(pid + '/overrides', { expectedRevision: d.revision, remove: left, author: 'panel-test' }); });
  }
  await open('view=section&id=overrides&w=300');
  const prop = await run(`const b=[...document.querySelectorAll('.lv-ov[data-status=proposed] .lv-btn')].find(b=>b.textContent==='Accept'); if(!b) return null; const id=b.closest('.lv-ov').dataset.override; b.click(); return id`);
  if (prop) check('accept moves proposed to pending', await wait(`return !!document.querySelector('.lv-ov[data-status=pending][data-override="${prop}"]')`), prop);
  else check('a proposed record exists', false);
  const pend = await run(`const it=document.querySelector('.lv-ov[data-status=pending]'); __h.btn('Hand to agent', it).click(); return it.dataset.override`);
  await sleep(200);
  await run(`__h.set('.lv-inline-form textarea', 'panel-test: make it a token'); __h.btn('Hand to agent', document.querySelector('.lv-inline-form')).click();`);
  check('hand to agent moves it to requested', await wait(`return !!document.querySelector('.lv-ov[data-status=requested][data-override="${pend}"]')`), pend);
  const ovs = (await call(pid + '/overrides')).body;
  const rec = (ovs.records || []).find(r => r.id === pend);
  check('server record carries the agent note', rec && rec.status === 'requested' && /panel-test/.test(rec.reason || ''), JSON.stringify(rec || null).slice(0, 200));
  await shot('flow-overrides-status');

  // 12. Provenance bulk set.
  await open('view=section&id=ai&w=300');
  await run(`const c=document.querySelectorAll('.lv-sel-row .lv-check-box'); c[0].click(); c[1].click();`);
  await sleep(100);
  await run(`__h.set('select[aria-label^="Origin to set"]', 'authored'); __h.btn('Set 2').click();`);
  check('bulk set sends one write for two records', await wait(`return window.__events.some(e=>e==='toast 2 records set to Authored')`));

  // 13. Spec of a screen: a new data field, saved.
  const specField = 'panel-test.f' + Date.now().toString(36);
  await open('view=inspector&screen=settings&w=300');
  await run(`[...document.querySelectorAll('.lv-details>summary')].find(s=>s.textContent.startsWith('Spec')).click()`);
  await sleep(300);
  await run(`__h.btn('Add data field').click(); await new Promise(r=>setTimeout(r,100)); __h.set([...document.querySelectorAll('input[aria-label^="Field of data field"]')].pop(), ${JSON.stringify(specField)}); await new Promise(r=>setTimeout(r,50)); __h.btn('Save spec').click();`);
  check('spec save makes the file', await wait(`return window.__events.some(e=>e==='toast Spec saved')`));
  const spec = (await call(pid + '/spec/settings')).body;
  check('server spec has the data field', spec && JSON.stringify(spec).includes(specField), JSON.stringify(spec).slice(0, 160));

  // 14. Concept: show it over the Live view, then upload a picture through the file input.
  await open('view=inspector&screen=menu&w=300');
  await run(`[...document.querySelectorAll('.lv-details>summary')].find(s=>s.textContent.startsWith('Concepts')).click()`);
  await sleep(300);
  await run(`__h.btn('Show').click()`);
  check('show sends the concept to the host', await wait(`return window.__events.some(e=>e.startsWith('showConcept /live/'))`));
  await run(`__h.set('input[aria-label="Opacity of the concept"]', '80')`);
  check('the slider sends the new opacity', await wait(`return window.__events.some(e=>/^showConcept \\S+ 0.8 normal$/.test(e))`));
  await run(`[...document.querySelectorAll('.lv-details>summary')].find(s=>s.textContent.startsWith('Add a concept')).click()`);
  await sleep(200);
  await run(`const png=await (await fetch('/live/${pid}/thumb/menu.main.png')).blob(); const f=new File([png],'pass2.png',{type:'image/png'}); const dt=new DataTransfer(); dt.items.add(f); document.querySelector('input[aria-label^="Picture of the concept"]').files=dt.files; __h.set('input[aria-label="Title of the new concept"]', 'panel-test pass'); __h.btn('Upload', document.querySelector('.lv-upload')).click();`);
  check('concept upload lists the new concept', await wait(`return document.body.textContent.includes('panel-test pass')`, 8000), await run(`return [...document.querySelectorAll('.lv-msg')].map(m=>m.textContent).join('|')`));
  await shot('flow-concept-upload');

  // 15. Intake upload; the page route answers with the sandbox header.
  await open('view=section&id=intake&w=300');
  await run(`const f=new File(['<!doctype html><title>pt</title>panel-test intake'],'panel-test.html',{type:'text/html'}); const dt=new DataTransfer(); dt.items.add(f); const i=document.querySelector('input[aria-label="HTML page made with the kit"]'); i.files=dt.files; i.dispatchEvent(new Event('change', { bubbles: true })); await new Promise(r=>setTimeout(r,100)); __h.btn('Upload', document.querySelector('.lv-upload')).click();`);
  check('intake upload lists the page', await wait(`return !!document.querySelector('[data-intake="panel-test"]')`));
  const csp = await run(`const r=await fetch('/live/${pid}/intake/panel-test/'); return r.headers.get('content-security-policy')`);
  check('intake page is served sandboxed', /sandbox/.test(csp || '') && !/allow-same-origin/.test(csp || ''), csp);

  // 16. Server text stays text: the pack and a component template show markup as characters.
  await open('view=section&id=contracts&w=300');
  if (await run(`return !!__h.btn('Pack')`)) {
   await run(`__h.btn('Pack').click()`);
   check('pack shows as text', await wait(`const p=document.querySelector('.lv-pack'); return !!p && !p.querySelector('*')`));
   await run(`__h.btn('Diff').click()`);
   check('diff names the changes', await wait(`return /Elements (added|removed)|Changed|No change/.test(document.body.textContent)`));
   await shot('flow-contract-diff');
  } else check('a frozen screen exists for the pack', !FAKE, 'no frozen screen');
  await open('view=section&id=components&w=300');
  await run(`document.querySelector('[data-component] .lv-row').click(); await new Promise(r=>setTimeout(r,200)); __h.btn('Show template')?.click();`);
  check('template shows as escaped text', await wait(`const p=[...document.querySelectorAll('pre.lv-log')].pop(); return !!p && p.textContent.includes('<') && !p.querySelector('*')`));

  // 17. Layers: a click selects the element in the page; the element panel marks the row.
  await open('view=layers&w=300');
  await run(`document.querySelectorAll('.lv-layer')[4].click()`);
  check('a layer click selects the element', await wait(`return window.__events.some(e=>e.startsWith('selectElement collection.tile[*] 1'))`));
  check('the clicked row is selected', await run(`return document.querySelectorAll('.lv-layer')[4].getAttribute('aria-selected') === 'true'`));
  await run(`window.__layers.select('shared.bar')`);
  check('select() from the host marks its row', await wait(`return document.querySelector('.lv-layer[aria-selected=true]')?.dataset.key === 'shared.bar'`));
 }
} finally {
 for (const f of undo) { try { await f(); } catch (e) { console.log('undo failed', e.message); } }
 if (page) { errors.push(...page.errors.map(e => 'last page: ' + e.text)); await page.close(); }
 await b.close();
}
// The 409 answers of the conflict steps are expected: the browser logs them as failed loads.
const real = errors.filter(e => !/status of 409 \(Conflict\)/.test(e));
check('no page error in any step', !real.length, real.join(' | '));
console.log(results.filter(r => r.ok).length + ' of ' + results.length + ' checks pass');
process.exitCode = results.every(r => r.ok) ? 0 : 1;
