// Actions of the overlay: pin and select, the "selected" message, the panel buttons, comments,
// the provenance form and the ghost buttons.

import { O, post, save } from './ctx';
import { autoPath, idInfo, ownText, resolve, stageBox, stateKey } from './page';
import { describe, designRect, elementTokens, provFor } from './facts';
import { clone, commitRecord, findRecord, redo, undo } from './store';
import { onEditField, removeSelectionRecord, selRecordInfo } from './edit';
import { addCommentRecord, allComments, cNum, cStr, commentChange, commentEl, exportComments, findComment, newComment, saveProvenance, setAuthor } from './comments';
import { fileInput, panel, root, toast } from './ui';
import { pinnedEl, provTarget, invalidatePanel } from './view';
import { json } from '../guards';
import type { ElementFacts } from '../messages';

/** Hooks to the index module. */
export const actionHooks = { sync: (): void => undefined, tick: (): void => undefined };

export function pinPath(path: string | null): void {
  const next = path ? { path, stateKey: stateKey() } : null;
  if (!next || !O.pin || next.path !== O.pin.path) O.embedPos = null;
  O.pin = next;
  invalidatePanel(); actionHooks.sync();
}
// The facts of an element for the application (message "selected").
export function elementFacts(el: Element): ElementFacts | null {
  const d = describe(el); if (!d) return null;
  const cs = getComputedStyle(el);
  const key = stateKey();
  const info = selRecordInfo();
  return {
    id: d.info.id, idSource: d.info.source, index: d.info.index || null, count: d.info.count || null,
    path: d.info.selector, component: d.info.component || null, screen: d.info.screen || null, stateKey: key,
    rect: d.rect, tag: d.tag, text: ownText(el).slice(0, 200),
    style: { color: d.color, background: d.background, font: d.font, fontSize: cs.fontSize, fontWeight: cs.fontWeight, opacity: d.opacity, radius: d.radius },
    tokens: elementTokens(cs),
    inserted: el.getAttribute('data-tux-inserted') || null,
    provenance: d.prov ? { value: d.prov.value, standsFor: d.prov.rule.standsFor || null, hint: d.prov.rule.hint || null, match: d.prov.rule.match || null, selector: d.prov.rule.selector || null } : null,
    comments: allComments().filter(c => c['elementId'] === d.info.id && (d.info.source === 'map' || c['stateKey'] === key))
      .map(c => ({ n: cNum(c), uid: cStr(c, 'uid') || null, text: cStr(c, 'text'), status: cStr(c, 'status'), author: cStr(c, 'author') })),
    override: info && info.el === el && info.record ? json(info.record) : null,
  };
}
export function postSelected(): void {
  const el = pinnedEl(); if (!el) return;
  const f = elementFacts(el); if (f) post({ tux: 'selected', element: f });
}
function copyText(s: string): void {
  const fallback = (): void => {
    const t = document.createElement('textarea'); t.value = s; root.appendChild(t); t.select();
    try { document.execCommand('copy'); toast('Copied'); } catch { toast('Copy failed: ' + s); }
    t.remove();
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(s).then(() => toast('Copied'), fallback);
  else fallback();
}
function takeAuthor(): boolean {
  const au = panel.querySelector<HTMLInputElement>('input[data-f="author"]');
  if (au) {
    const name = au.value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 80);
    if (!name) { toast('Write your name first'); au.focus(); return false; }
    setAuthor(name, true);
  }
  return true;
}
function addComment(): void {
  if (!takeAuthor()) return;
  const ta = panel.querySelector<HTMLTextAreaElement>('textarea[data-f="text"]');
  const text = ta ? ta.value.trim().slice(0, 4000) : '';
  if (!text) { toast('Write a comment first'); return; }
  const el = pinnedEl(); const sb = stageBox();
  if (!el || !sb) { toast('The pinned element is not on screen'); return; }
  const info = idInfo(el);
  addCommentRecord(newComment({ elementId: info.id, idSource: info.source, selector: info.selector, stateKey: stateKey(), rect: designRect(el, sb) }, text));
  if (ta) { ta.value = ''; ta.blur(); } // the arrows go back to Inspect
  invalidatePanel(); toast('Comment added'); actionHooks.tick();
}

export function onLaunchClick(t: Element, setMode: (name: string) => void): void {
  const b = t.closest('button'); if (!b) return;
  const k = b.getAttribute('data-k');
  if (k === 'open') { O.ui.open = !O.ui.open; save('ui', O.ui); actionHooks.sync(); } else if (k) setMode(k);
}
export function onPanelClick(t0: Element): void {
  const tk = t0.closest('[data-tk]');
  if (tk) { onEditField(tk.getAttribute('data-tk') || '', tk.getAttribute('data-v') || ''); return; }
  const t = t0.closest('[data-a],[data-ai]'); if (!t) return;
  const a = t.getAttribute('data-a');
  const tgt = pinnedEl() || (O.hoverPath ? resolve(O.hoverPath) : null);
  const scan = O.scan;
  if (t.hasAttribute('data-ai') && scan && scan.groups) {
    // Each click goes to the next element of this group.
    const g = scan.groups[Number(t.getAttribute('data-ai'))];
    if (!g) return;
    const list = scan.ai.filter(x => x.prov.rule === g.rule && x.el.isConnected);
    if (!list.length) return;
    const ck = g.rule.selector || g.rule.match || '';
    const i = (O.aiCursor.get(ck) || 0) % list.length;
    O.aiCursor.set(ck, i + 1);
    const item = list[i]; if (!item) return;
    try { item.el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch { /* old browser */ }
    pinPath(autoPath(item.el)); postSelected();
    return;
  }
  if (a === 'close') { O.ui.open = false; save('ui', O.ui); actionHooks.sync(); }
  else if (a === 'copy-id' && tgt) copyText(idInfo(tgt).id);
  else if (a === 'copy-sel' && tgt) copyText(autoPath(tgt) || '');
  else if (a === 'unpin') pinPath(null);
  else if (a === 'add') addComment();
  else if (a === 'export') exportComments(root);
  else if (a === 'import') fileInput.click();
  else if (a === 'rename') { setAuthor('', true); invalidatePanel(); actionHooks.tick(); }
  else if (a === 'aiacc') { O.ui.aiAccepted = !!(t as HTMLInputElement).checked; save('ui', O.ui); invalidatePanel(); actionHooks.tick(); }
  else if (a === 'undo') undo();
  else if (a === 'redo') redo();
  else if (a === 'ovr-remove') removeSelectionRecord();
  else if (a === 'prov-save') {
    const el = pinnedEl(); if (!el || !takeAuthor()) return;
    const sel = panel.querySelector<HTMLSelectElement>('select[data-f="prov"]'), note = panel.querySelector<HTMLInputElement>('input[data-f="provnote"]');
    saveProvenance(provTarget(el, provFor(el)), sel ? sel.value : 'unknown', note ? note.value.trim().slice(0, 2000) : '');
  } else if (a === 'status' || a === 'del' || a === 'show') {
    const c = findComment(t.getAttribute('data-n')); if (!c) return;
    if (a === 'show') {
      if (c['stateKey'] !== stateKey()) { toast('Go to state ' + cStr(c, 'stateKey') + ' first'); return; }
      const cel = commentEl(c); if (!cel) { toast('Element not found on this screen'); return; }
      pinPath(autoPath(cel)); postSelected(); return;
    }
    if (a === 'del' && !confirm('Delete comment ' + cNum(c) + '?')) return;
    commentChange(c, a);
    invalidatePanel(); actionHooks.tick();
  }
}
export function onGhostClick(b: Element): void {
  const id = b.getAttribute('data-id') || '', r = findRecord(id); if (!r) return;
  const before = clone(r);
  if (b.getAttribute('data-g') === 'accept') {
    const after = clone(r); after.status = 'pending'; after.date = new Date().toISOString();
    commitRecord(id, before, after); toast('Proposal accepted');
  } else { commitRecord(id, before, null); toast('Proposal dropped'); }
  O.dirty = true;
}
