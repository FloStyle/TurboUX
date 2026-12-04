// Exchange with the outside of a live project: the one-shot kit and the intake of a page made with it
// (spec 9.9), and the sync with the source page plus the page to publish (spec 9.11).
// An intake page is untrusted: the panel links to its sandboxed route and shows its report as text.
import { liveIntakeRows, liveIntakeSummary, liveItemText, liveSyncResult, liveSafeName, liveShortDate, liveLabel, liveList } from './live-model.js';
import { lvH, lvAppend, lvBtn, lvField, lvEmpty, lvMsg, lvSay, lvLoading } from './live-ui.js';

const PAGE_MAX = 16 * 1048576;

export function liveDeliverParts(ctx) {
 const { api, projectId } = ctx;
 const size = n => (n == null ? '' : n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

 // ---------- Intake ----------
 const intakeUi = { open: null, reports: new Map() };
 function reportView(name, row) {
  const box = lvH('div', { class: 'lv-intake-report' });
  const draw = report => {
   box.replaceChildren();
   const checks = liveIntakeSummary(report);
   if (!checks.length) { box.append(lvEmpty('No report yet. Run the check.')); return; }
   for (const ch of checks) {
    const bad = ch.ok === false || (ch.ok == null && ch.count > 0);
    const items = lvH('div', null, ch.items.map(x => lvH('div', { class: 'lv-mono lv-muted', style: 'overflow-wrap:anywhere' }, liveItemText(x))));
    box.append(lvH('details', { class: 'lv-details' }, lvH('summary', null, lvH('span', { class: 'lv-sev', 'data-sev': bad ? 'warning' : 'ok', 'aria-hidden': 'true' }), lvH('span', { class: 'lv-clip' }, liveLabel(String(ch.check).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase())), lvH('span', { class: 'lv-sum-count' }, String(ch.count))), items));
   }
  };
  if (row.report) { draw(row.report); return box; }
  if (intakeUi.reports.has(name)) { draw(intakeUi.reports.get(name)); return box; }
  box.append(lvLoading('Loading the report'));
  api.intake(projectId, name).then(doc => { const rep = doc && 'report' in doc ? doc.report : doc || null; intakeUi.reports.set(name, rep); draw(rep); }, e => { box.replaceChildren(lvH('div', { class: 'lv-small lv-muted' }, e.status === 404 ? 'No report yet. Run the check.' : 'The report could not load: ' + e.message)); });
  return box;
 }
 function uploadForm(data) {
  const out = lvMsg();
  const name = lvH('input', { class: 'lv-input lv-mono', placeholder: 'name, for example shop-v2', maxlength: 40, spellcheck: 'false', 'aria-label': 'Name of the intake page' });
  const file = lvH('input', { type: 'file', accept: '.html,.htm,text/html', class: 'lv-file', 'aria-label': 'HTML page made with the kit' });
  file.addEventListener('change', () => { const f = file.files && file.files[0]; if (f && !name.value.trim()) name.value = liveSafeName(f.name.replace(/\.html?$/i, ''), 'page'); });
  const btn = lvBtn('Upload', async () => {
   const f = file.files && file.files[0];
   if (!f) { lvSay(out, 'Choose the HTML page first.', 'error'); return; }
   if (f.size > PAGE_MAX) { lvSay(out, 'The page is larger than 16 MB.', 'error'); return; }
   const n = liveSafeName(name.value, '');
   if (!n) { lvSay(out, 'Write a name: letters, digits and dashes.', 'error'); return; }
   if (!ctx.needAuthor(out)) return;
   btn.disabled = true; lvSay(out, 'Uploading ' + size(f.size));
   // A name that exists replaces its page: the revision of that page goes with the upload (409 when stale).
   const known = liveIntakeRows(data.intake).find(r => r.name === n);
   try { await api.uploadIntake(projectId, n, f, ctx.author(), known ? known.revision : 0); lvSay(out, ''); intakeUi.open = n; intakeUi.reports.delete(n); ctx.hooks.toast('Intake page uploaded: ' + n); ctx.changed('intake'); }
   catch (e) { btn.disabled = false; lvSay(out, ctx.absent(e) ? 'This server has no intake upload yet.' : e.message, 'error'); }
  }, 'lv-btn-main');
  return lvH('div', { class: 'lv-upload' }, lvField('Page (HTML, 16 MB maximum)', file), lvField('Name', name), lvH('div', { class: 'lv-actions' }, btn), out);
 }
 function drawIntake(c, data, view) {
  const rows = liveIntakeRows(data.intake);
  c.append(ctx.sectionHead('Intake', rows.length ? rows.length + (rows.length === 1 ? ' page' : ' pages') : '', view));
  c.append(lvH('div', { class: 'lv-group' }, 'Kit'), lvH('p', { class: 'lv-small lv-muted', style: 'margin:4px 0' }, 'One HTML file for a colleague who prototypes with a model: stage, grid, tokens, fonts, components and the rules.'),
   ctx.jobControl('kit', [['Make the kit', {}]]));
  c.append(lvH('div', { class: 'lv-group' }, 'Upload a page'), lvH('p', { class: 'lv-small lv-muted', style: 'margin:4px 0' }, 'The page runs in a sandbox with no access to this server.'), uploadForm(data));
  c.append(lvH('div', { class: 'lv-group' }, lvH('span', null, 'Pages'), lvH('span', null, String(rows.length))));
  const err = data.errors.intake;
  if (err && err.status !== 404) { c.append(ctx.errorBox(err, ['intake'], view)); return; }
  if (!rows.length) { c.append(lvEmpty(err ? 'This server lists no intake page yet.' : 'No page yet.')); return; }
  for (const r of rows) {
   const expanded = intakeUi.open === r.name;
   const wrap = lvH('div', { 'data-intake': r.name });
   wrap.append(lvH('button', { type: 'button', class: 'lv-row', 'aria-expanded': String(expanded), onclick: () => { intakeUi.open = expanded ? null : r.name; view.run(); } },
    lvH('span', { style: 'flex:1;min-width:0' }, lvH('span', { class: 'lv-mono lv-clip', style: 'display:block' }, r.name), lvH('span', { class: 'lv-small lv-muted', style: 'display:block' }, [liveShortDate(r.date), size(r.bytes), r.checked ? 'checked' : 'not checked'].filter(Boolean).join(' \u00b7 ')))));
   if (expanded) {
    const sandbox = r.url || api.staticUrl(projectId, 'intake', r.name);
    wrap.append(lvH('div', { class: 'lv-panel' },
     lvH('div', { class: 'lv-actions', style: 'margin:0 0 6px' }, lvH('a', { class: 'lv-btn', href: sandbox, target: '_blank', rel: 'noopener noreferrer', title: 'Open the page in a sandboxed tab' }, 'Open in a tab'), ctx.hooks.openIntake ? lvBtn('Open in TurboUX', () => ctx.hooks.openIntake(r.name)) : null),
     r.reports.length ? lvH('div', { class: 'lv-actions', style: 'margin:0 0 6px' }, r.reports.map(u => lvH('a', { class: 'lv-btn lv-btn-quiet', href: u, target: '_blank', rel: 'noopener', title: 'Open ' + u.split('/').pop() }, u.split('/').pop()))) : null,
     ctx.jobControl('intake-check', [['Run the check', { name: r.name }]], { key: 'intake-check:' + r.name, render: () => { intakeUi.reports.delete(r.name); return null; } }),
     lvH('div', { class: 'lv-small lv-muted', style: 'margin:6px 0 2px' }, 'Report: grid edges, double navigation, raw values, fonts'), reportView(r.name, r)));
   }
   c.append(wrap);
  }
 }

 // ---------- Sync ----------
 const sourceOf = data => { const s = data.summary || {}; const src = s.source || (s.project && s.project.source) || null; return src && typeof src === 'object' ? src : null; };
 const list = (title, items, map) => (items.length ? lvH('details', { class: 'lv-details', open: items.length <= 8 }, lvH('summary', null, lvH('span', { class: 'lv-clip' }, title), lvH('span', { class: 'lv-sum-count' }, String(items.length))), lvH('div', null, items.slice(0, 200).map(map))) : null);
 function syncResult(j, data) {
  if (!j.result) return null;
  const r = liveSyncResult(j.result);
  // A conflict stops the sync: the list shows whatever the job status (an older server fails the job).
  if (j.status !== 'done' && !r.conflicts.length) return null;
  const box = lvH('div', { class: 'lv-sync-result' });
  if (r.conflicts.length) box.append(lvH('div', { class: 'lv-notice', role: 'alert' }, r.conflicts.length + ' modules changed in the project and in the page since the last split. The sync stopped. Decide per module: keep theirs or ours (tux split --theirs or --ours).'));
  if (!r.conflicts.length && !r.changedModules.length && !r.changedStates.length) box.append(lvEmpty('The page has no change since the last sync.'));
  lvAppend(box, [list('Conflicts', r.conflicts, m => lvH('div', { class: 'lv-mono', style: 'color:var(--chrome-error,#f2a79d);overflow-wrap:anywhere' }, m)),
   list('Changed modules', r.changedModules, m => lvH('div', { class: 'lv-mono lv-clip', title: m }, m)),
   list('Changed states', r.changedStates, s => { const screen = data.index.stateScreen.get(s); return screen ? lvH('button', { type: 'button', class: 'lv-link lv-mono lv-clip', style: 'display:block', title: 'Open ' + s, onclick: () => ctx.open(screen, s) }, s) : lvH('div', { class: 'lv-mono lv-clip' }, s); })]);
  return box;
 }
 function publishResult(j) {
  if (j.status !== 'done' || !j.result) return null;
  const r = liveSyncResult(j.result);
  if (!r.sha256) return null;
  const sha = lvH('code', { class: 'lv-mono lv-sha', tabindex: 0, title: 'sha256 of the page' }, r.sha256);
  return lvH('div', { class: 'lv-small', style: 'margin:4px 0 0' }, lvH('div', { class: 'lv-muted' }, 'sha256'), sha,
   lvH('div', { class: 'lv-actions' }, lvBtn('Copy sha256', async () => { try { await navigator.clipboard.writeText(r.sha256); ctx.hooks.toast('sha256 copied'); } catch { ctx.hooks.toast('Copy is blocked; select the text'); } }, 'lv-btn-quiet')));
 }
 function drawSync(c, data, view) {
  const src = sourceOf(data);
  c.append(ctx.sectionHead('Sync', '', view));
  c.append(lvH('div', { class: 'lv-group' }, 'Source page'));
  if (src && (src.path || src.file)) {
   const kv = lvH('dl', { class: 'lv-kv' });
   const add = (k, v, cls) => { if (v) kv.append(lvH('dt', null, k), lvH('dd', { class: cls || null }, v)); };
   add('Path', src.path || src.file, 'lv-mono');
   add('sha256', src.sha256 ? lvH('span', { class: 'lv-clip', style: 'display:block', title: src.sha256 }, src.sha256) : '', 'lv-mono');
   add('Split', liveShortDate(src.splitAt || src.date));
   c.append(kv);
  } else c.append(lvH('p', { class: 'lv-small lv-muted', style: 'margin:4px 0' }, 'The project names no source page (project.json source.path), or the server does not give it.'));
  c.append(lvH('p', { class: 'lv-small lv-muted', style: 'margin:4px 0' }, 'Sync copies the page, splits it, captures the golden set and compares it with the last one. It never overwrites a module that changed on both sides.'),
   ctx.jobControl('sync', [['Sync with the page', {}, 'lv-btn-main']], { render: j => syncResult(j, data) }));
  c.append(lvH('div', { class: 'lv-group' }, 'Publish'), lvH('p', { class: 'lv-small lv-muted', style: 'margin:4px 0' }, 'The exact single page built from the project modules. Copy it to the game tree yourself: the tool never writes there.'),
   ctx.jobControl('publish-page', [['Build the page', {}]], { render: publishResult }));
 }
 return { drawIntake, drawSync };
}
