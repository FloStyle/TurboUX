// Inspector blocks of a live screen for the gap-closing wave: the authored spec (spec 9.5) and the
// concepts of artists or Figma (spec 9.8). Every user text goes in as text, never as HTML.
import { liveSpecDoc, liveSpecBody, liveConceptRows, liveSplitList, liveShortDate, liveList, liveLabel } from './live-model.js';
import { lvH, lvAppend, lvBtn, lvField, lvSelect, lvEmpty, lvMsg, lvSay, lvLoading } from './live-ui.js';

const IMAGE_TYPES = ['image/png', 'image/jpeg'];
const IMAGE_MAX = 16 * 1048576;

export function liveScreenParts(ctx) {
 const { api, projectId } = ctx;

 // ---------- Spec ----------
 const specUi = { editing: new Map() }; // screen -> Set of data rows in edit
 function specBlock(data, view, screenId) {
  const err = data.errors['spec:' + screenId];
  const missingFile = (err && err.status === 404) || (data['spec:' + screenId] && data['spec:' + screenId].exists === false);
  if (err && !missingFile) return lvH('div', null, lvH('p', { class: 'lv-small lv-muted' }, ctx.absent(err) ? 'This server gives no screen spec yet.' : 'The spec could not load: ' + err.message));
  const loaded = liveSpecDoc(missingFile ? null : data['spec:' + screenId]);
  const before = JSON.stringify(liveSpecBody(loaded));
  const spec = structuredClone(loaded);
  const box = lvH('div', { class: 'lv-spec' });
  const out = lvMsg();
  let dirty = false;
  view.dirty.add(() => dirty && box.isConnected);
  const mark = () => { dirty = JSON.stringify(liveSpecBody(spec)) !== before; saveBtn.disabled = !dirty; revert.disabled = !dirty; };
  const editing = specUi.editing.get(screenId) || new Set();
  specUi.editing.set(screenId, editing);
  if (missingFile || !data['spec:' + screenId]) box.append(lvH('p', { class: 'lv-small lv-muted', style: 'margin:0 0 6px' }, 'No spec file for this screen yet. Save makes one.'));

  // Data fields: one line each; Edit opens the fields of one row.
  const dataBox = lvH('div');
  function drawData() {
   dataBox.replaceChildren();
   if (!spec.data.length) dataBox.append(lvEmpty('No data field.'));
   spec.data.forEach((row, i) => {
    const edit = editing.has(i);
    const head = lvH('div', { class: 'lv-item-head', style: 'align-items:center' }, lvH('span', { class: 'lv-mono lv-clip', style: 'flex:1', title: row.field }, row.field || '(no name)'), row.type ? lvH('span', { class: 'lv-badge' }, row.type) : null,
     lvH('span', { class: 'lv-small lv-muted lv-clip', style: 'max-width:40%', title: 'Owner ' + (row.owner || 'not set') }, row.owner || 'no owner'),
     lvBtn(edit ? 'Done' : 'Edit', () => { if (edit) editing.delete(i); else editing.add(i); drawData(); }, 'lv-btn-quiet', { 'aria-label': (edit ? 'Stop editing ' : 'Edit ') + 'data field ' + (row.field || i + 1) }),
     lvBtn('\u00d7', () => { spec.data.splice(i, 1); editing.clear(); drawData(); mark(); }, 'lv-btn-quiet lv-icon', { title: 'Remove data field', 'aria-label': 'Remove data field ' + (row.field || i + 1) }));
    const item = lvH('div', { class: 'lv-issue' }, head);
    if (edit) {
     const inp = (k, label, ph) => { const x = lvH('input', { class: 'lv-input', value: row[k], placeholder: ph, 'aria-label': label + ' of data field ' + (i + 1), oninput: () => { row[k] = x.value; mark(); } }); return lvField(label, x); };
     item.append(lvH('div', { class: 'lv-pair' }, inp('field', 'Field', 'player.level'), inp('type', 'Type', 'int, text, list')), lvH('div', { class: 'lv-pair' }, inp('owner', 'Owner', 'Team or person'), inp('read', 'Read', 'When it is read')), inp('event', 'Event', 'Event that changes it'), inp('note', 'Note', ''));
    } else if (row.note || row.read || row.event) item.append(lvH('div', { class: 'lv-small lv-muted lv-clamp' }, [row.read && 'read ' + row.read, row.event && 'on ' + row.event, row.note].filter(Boolean).join(' \u00b7 ')));
    dataBox.append(item);
   });
  }
  // Intents: measured ones come from freeze and stay read-only.
  const intentBox = lvH('div');
  function drawIntents() {
   intentBox.replaceChildren();
   if (!spec.intents.length) intentBox.append(lvEmpty('No intent. Freeze measures them from the action bar.'));
   spec.intents.forEach((it, i) => {
    if (it.source === 'measured') {
     intentBox.append(lvH('div', { class: 'lv-intent', title: 'Measured by freeze: read-only' }, lvH('span', { style: 'flex:1;min-width:0' }, lvH('span', { class: 'lv-clip', style: 'display:block' }, it.label || it.id), lvH('span', { class: 'lv-mono lv-muted lv-clip', style: 'display:block', title: [it.pad, it.key].filter(Boolean).join(' / ') }, [it.pad, it.key].filter(Boolean).join(' / '))), lvH('span', { class: 'lv-badge', title: it.states.length + ' states: ' + it.states.join(', ') }, 'measured')));
     return;
    }
    const inp = (k, label, ph, cls = '') => { const x = lvH('input', { class: ('lv-input ' + cls).trim(), value: k === 'states' ? it.states.join(', ') : it[k], placeholder: ph, 'aria-label': label + ' of intent ' + (i + 1), oninput: () => { if (k === 'states') it.states = liveSplitList(x.value); else it[k] = x.value; mark(); } }); return x; };
    intentBox.append(lvH('div', { class: 'lv-issue' },
     lvH('div', { class: 'lv-issue-head' }, inp('label', 'Label', 'Label, for example Back'), lvBtn('\u00d7', () => { spec.intents.splice(i, 1); drawIntents(); mark(); }, 'lv-btn-quiet lv-icon', { title: 'Remove intent', 'aria-label': 'Remove intent ' + (it.label || i + 1) })),
     lvH('div', { class: 'lv-pair' }, inp('pad', 'Pad', 'Pad button', 'lv-mono'), inp('key', 'Key', 'Key', 'lv-mono')), inp('states', 'States', 'States, comma separated', 'lv-mono')));
   });
  }
  const t = (value, label, ph, set) => { const x = lvH('input', { class: 'lv-input', value, placeholder: ph, 'aria-label': label, oninput: () => { set(x.value); mark(); } }); return lvField(label, x); };
  const deps = lvH('textarea', { rows: 2, value: spec.dependencies.join('\n'), placeholder: 'One per line: service, screen, data', 'aria-label': 'Dependencies, one per line', oninput: () => { spec.dependencies = liveSplitList(deps.value); mark(); } });
  const saveBtn = lvBtn('Save spec', async () => {
   saveBtn.disabled = true;
   const ok = await ctx.save(out, 'spec of this screen', ['spec:' + screenId], () => api.saveSpec(projectId, screenId, { expectedRevision: loaded.revision, spec: liveSpecBody(spec, (data.index.byId.get(screenId) || { states: [] }).states.map(x => x.id)), author: ctx.author() || undefined }), 'Spec saved', () => { dirty = false; });
   if (ok) dirty = false; else saveBtn.disabled = false;
  }, 'lv-btn-main', { disabled: true });
  const revert = lvBtn('Revert', () => { Object.assign(spec, structuredClone(loaded)); editing.clear(); dirty = false; view.run(); }, 'lv-btn-quiet', { disabled: true });
  drawData(); drawIntents();
  const measured = spec.intents.filter(i => i.source === 'measured').length;
  lvAppend(box, [
   lvH('div', { class: 'lv-sub-head' }, lvH('span', null, 'Data'), lvH('span', null, String(spec.data.length))), dataBox,
   lvH('div', { class: 'lv-actions', style: 'margin:2px 0 8px' }, lvBtn('Add data field', () => { spec.data.push({ field: '', type: '', owner: ctx.author() || '', read: '', event: '', note: '' }); editing.add(spec.data.length - 1); drawData(); mark(); const f = dataBox.lastChild && dataBox.lastChild.querySelector('input'); if (f) f.focus(); })),
   lvH('div', { class: 'lv-sub-head' }, lvH('span', null, 'Intents'), lvH('span', null, measured + ' measured, ' + (spec.intents.length - measured) + ' authored')), intentBox,
   lvH('div', { class: 'lv-actions', style: 'margin:2px 0 8px' }, lvBtn('Add intent', () => { spec.intents.push({ id: '', label: '', pad: '', key: '', states: [], source: 'authored' }); drawIntents(); mark(); const f = intentBox.lastChild && intentBox.lastChild.querySelector('input'); if (f) f.focus(); })),
   lvH('div', { class: 'lv-sub-head' }, lvH('span', null, 'Focus')),
   lvH('div', { class: 'lv-pair' }, t(spec.focus.onOpen, 'On open', 'Element ID', v => { spec.focus.onOpen = v; }), t(spec.focus.afterBack, 'After back', 'Element ID', v => { spec.focus.afterBack = v; })),
   t(spec.focus.note, 'Focus note', '', v => { spec.focus.note = v; }),
   lvField('Dependencies', deps), t(spec.reviewer, 'Reviewer', 'Name', v => { spec.reviewer = v; }),
   lvH('div', { class: 'lv-actions' }, saveBtn, revert), out]);
  return box;
 }
 const specSummary = (data, screenId) => { const s = data['spec:' + screenId]; if (!s || s.exists === false) return data.errors['spec:' + screenId] || s ? 'none' : '?'; const d = liveSpecDoc(s); return d.data.length + ' data \u00b7 ' + d.intents.length + ' intents'; };

 // ---------- Concepts ----------
 const shown = { id: null, opacity: 0.5, blend: 'normal' };
 const imageUrl = c => c.imageUrl || (c.image ? api.staticUrl(projectId, 'concept', c.screen, c.id, c.image) : null);
 function show(c) {
  if (!ctx.hooks.showConcept) return;
  if (!c) { shown.id = null; ctx.hooks.showConcept(null); return; }
  shown.id = c.id;
  ctx.hooks.showConcept({ url: imageUrl(c), opacity: shown.opacity, blend: shown.blend });
 }
 function conceptItem(c, data, view, screen) {
  const out = lvMsg();
  const url = imageUrl(c);
  const img = url ? lvH('img', { src: url, alt: 'Concept ' + c.title, loading: 'lazy', class: 'lv-concept-img' }) : lvH('span', { class: 'lv-noimg lv-concept-img' }, 'No picture');
  if (url) img.addEventListener('error', () => img.replaceWith(lvH('span', { class: 'lv-noimg lv-concept-img' }, 'Picture not found')), { once: true });
  const on = shown.id === c.id;
  const canShow = !!ctx.hooks.showConcept && !!url;
  const toggle = lvBtn(on ? 'Hide' : 'Show', () => { show(on ? null : c); view.run(); }, on ? 'lv-btn-main' : '', { disabled: !canShow, title: canShow ? (on ? 'Hide the concept in the Live view' : 'Draw the concept over the Live view') : 'Open the Live view of this screen: the application draws the concept there', 'aria-pressed': String(on) });
  const controls = lvH('div', { class: 'lv-concept-ctl', hidden: !on });
  if (on) {
   const range = lvH('input', { type: 'range', min: 0, max: 100, step: 5, value: Math.round(shown.opacity * 100), 'aria-label': 'Opacity of the concept', oninput: () => { shown.opacity = range.value / 100; pct.textContent = range.value + ' %'; show(c); } });
   const pct = lvH('span', { class: 'lv-small lv-muted', style: 'width:3em;text-align:right' }, Math.round(shown.opacity * 100) + ' %');
   const blend = lvSelect([['normal', 'Normal'], ['difference', 'Difference']], shown.blend, { 'aria-label': 'Blend of the concept', style: 'width:auto', onchange: () => { shown.blend = blend.value; show(c); } });
   controls.append(range, pct, blend);
  }
  const setStatus = status => ctx.save(out, 'concept', ['concepts'], () => api.write(projectId, 'concepts', { expectedRevision: c.revision, screen: c.screen, id: c.id, status, author: ctx.author() || undefined }), 'Concept ' + status);
  const diff = ctx.jobControl('concept-diff', [['Diff with the screen', { screen, concept: c.id }], ['Diff and propose overrides', { screen, concept: c.id, propose: true }]], { key: 'concept-diff:' + c.id, render: j => diffResult(j) });
  return lvH('div', { class: 'lv-item lv-concept' },
   lvH('div', { class: 'lv-item-head' }, lvH('span', { class: 'lv-clip', style: 'flex:1;font-weight:600', title: c.title }, c.title), lvH('span', { class: 'lv-badge', 'data-kind': c.status === 'open' ? 'warning' : 'info' }, liveLabel(c.status))),
   lvH('div', { class: 'lv-small lv-muted' }, [c.author, liveShortDate(c.date), c.state, c.layers ? 'with layers' : null].filter(Boolean).join(' \u00b7 ')),
   img, lvH('div', { class: 'lv-actions' }, toggle, c.status !== 'applied' ? lvBtn('Applied', () => setStatus('applied'), 'lv-btn-quiet', { title: 'Mark the concept as applied' }) : null, c.status !== 'dropped' ? lvBtn('Drop', () => setStatus('dropped'), 'lv-btn-quiet', { title: 'Mark the concept as dropped' }) : lvBtn('Reopen', () => setStatus('open'), 'lv-btn-quiet')),
   controls, diff, out);
 }
 // The job result names the diff file (diff.json of tux concept diff); an older result carries the lists.
 function diffResult(j) {
  const r = j.result || {};
  if (j.status === 'failed') return null;
  const box = lvH('div', { class: 'lv-small', style: 'margin:4px 0 0' });
  const draw = d => {
   const n = v => (Array.isArray(v) ? v.length : typeof v === 'number' ? v : 0);
   const matched = liveList(d.matched || d.pairs), noEl = d.layersOnly || d.layersWithoutElement, noLayer = d.elementsOnly || d.elementsWithoutLayer;
   const changed = matched.filter(m => m.changed !== false && (m.changed || m.delta));
   const proposed = n(d.proposed);
   box.replaceChildren(lvH('div', null, [matched.length + ' matched (' + changed.length + ' changed)', n(noEl) + ' layers with no element', n(noLayer) + ' elements with no layer'].join(' \u00b7 ')));
   if (proposed) box.append(lvH('div', { class: 'lv-muted' }, proposed + ' proposed overrides: accept or drop them in Overrides.'));
   const name = x => (x && typeof x === 'object' ? x.nid || x.id || x.name || '?' : x || '?');
   for (const p of changed.slice(0, 12)) box.append(lvH('div', { class: 'lv-mono lv-muted lv-clip', title: JSON.stringify(p.delta || '') }, name(p.element) + ' <- ' + name(p.layer) + (Array.isArray(p.delta) ? ' ' + p.delta.join(' ') : p.delta && typeof p.delta === 'object' ? ' ' + Object.entries(p.delta).map(([k, v]) => k + ' ' + v).join(' ') : '')));
  };
  if (typeof r.diff === 'string' && r.diff.startsWith('/')) {
   box.append(lvLoading('Loading the diff'));
   fetch(r.diff).then(x => (x.ok ? x.json() : Promise.reject(new Error('HTTP ' + x.status)))).then(draw, e => box.replaceChildren(lvH('div', { class: 'lv-muted' }, 'The diff could not load: ' + e.message)));
  } else draw(r);
  return box;
 }
 function uploadForm(data, view, screen) {
  const out = lvMsg();
  const s = data.index.byId.get(screen);
  const title = lvH('input', { class: 'lv-input', placeholder: 'Title, for example Artist pass 2', maxlength: 120, 'aria-label': 'Title of the new concept' });
  const state = lvSelect([['', 'Any state'], ...(s ? s.states.map(x => [x.id, x.title]) : [])], s ? s.defaultState : '', { 'aria-label': 'State of the concept' });
  const file = lvH('input', { type: 'file', accept: IMAGE_TYPES.join(','), class: 'lv-file', 'aria-label': 'Picture of the concept, PNG or JPEG' });
  const btn = lvBtn('Upload', async () => {
   const f = file.files && file.files[0];
   const who = ctx.needAuthor(out);
   if (!who) return;
   if (!f) { lvSay(out, 'Choose a PNG or JPEG picture first.', 'error'); return; }
   if (!IMAGE_TYPES.includes(f.type)) { lvSay(out, 'The picture must be PNG or JPEG.', 'error'); return; }
   if (f.size > IMAGE_MAX) { lvSay(out, 'The picture is larger than 16 MB.', 'error'); return; }
   // The service names a new concept: the POST returns its id, then the picture goes to that id.
   btn.disabled = true; lvSay(out, 'Uploading ' + Math.round(f.size / 1024) + ' KB');
   try {
    const made = await api.write(projectId, 'concepts', { screen, state: state.value || null, title: title.value.trim() || f.name, author: who });
    // The revision of the new concept.json: the picture write checks it.
    await api.uploadConcept(projectId, screen, (made && made.id) || '', f, f.type, who, made && Number.isInteger(made.revision) ? made.revision : undefined);
    lvSay(out, ''); ctx.hooks.toast('Concept uploaded'); ctx.changed('concepts');
   } catch (e) { btn.disabled = false; lvSay(out, e.conflict ? 'The concept list changed on the server. Try again.' : ctx.absent(e) ? 'This server has no concept upload yet.' : e.message, 'error'); if (e.conflict) { ctx.invalidate(['concepts']); } }
  }, 'lv-btn-main');
  return lvH('div', { class: 'lv-upload' }, lvField('Title', title), lvField('State', state), lvField('Picture (PNG or JPEG, 16 MB maximum)', file), lvH('div', { class: 'lv-actions' }, btn), out);
 }
 function conceptsBlock(data, view, screen) {
  const box = lvH('div');
  const err = data.errors.concepts;
  if (err && !(err.status === 404 && !ctx.absent(err))) box.append(lvH('p', { class: 'lv-small lv-muted', style: 'margin:0 0 6px' }, ctx.absent(err) ? 'This server gives no concepts yet.' : 'Concepts could not load: ' + err.message));
  const rows = liveConceptRows(data.concepts, screen);
  if (!ctx.hooks.showConcept) box.append(lvH('p', { class: 'lv-small lv-muted', style: 'margin:0 0 6px' }, 'Show draws a concept in the Live view; this application gives no concept tool.'));
  if (!rows.length && !err) box.append(lvEmpty('No concept for this screen.'));
  for (const c of rows) box.append(conceptItem(c, data, view, screen));
  const add = lvH('details', { class: 'lv-details' }, lvH('summary', null, lvH('span', { class: 'lv-clip' }, 'Add a concept')), lvH('div', null, uploadForm(data, view, screen)));
  box.append(add);
  return box;
 }
 const conceptCount = (data, screen) => liveConceptRows(data.concepts, screen).filter(c => c.status === 'open').length;
 // The host closes the Live view: the concept is gone with it.
 const reset = () => { shown.id = null; };
 return { specBlock, specSummary, conceptsBlock, conceptCount, reset };
}
