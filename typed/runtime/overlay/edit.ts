// Edit operations (OVERLAY.md "Edit mode"): the record of the selection, its changes (move,
// resize, text, property box fields), snapping, and the text editor.

import { O, SNAP, clone, live, save } from './ctx';
import { autoPath, idInfo, inStageList, insId, lookupId, ownText, resolve, stageBox, stageEl, stateKey } from './page';
import { GRID, TOKENS, TOKEN_PROP, designRect, r2, tokenOf } from './facts';
import { commitRecord, findRecord, previewRecord, pushOverrides, setPreview, undo, redo } from './store';
import { textBox, toast } from './ui';
import type { CssProp, InsertRecord, OverrideRecord, Target } from '../records';

/** Hooks to the rest of the overlay (selection message, pin, render). */
export const editHooks = {
  postSelected: (): void => undefined,
  pinnedEl: (): Element | null => null,
  pinPath: (_p: string | null): void => undefined,
  tick: (): void => undefined,
};

// Target of a record for an element. A unique mapped ID names the element by its map selector. A
// repeated item ([*]) or a map selector that matches several elements needs the path; the index
// (1-based, document order) is kept for the reader.
export function targetOf(el: Element): Target {
  const hit = lookupId(el), path = autoPath(el) || '';
  if (hit) {
    const all = inStageList(hit.entry.selector);
    if (!/\[\*\]/.test(hit.entry.id) && all.length <= 1) return { id: hit.entry.id };
    return { id: hit.entry.id, index: all.indexOf(el) + 1, path };
  }
  return { path };
}
export function scopeFor(target: Target): { state: string | null; stateKey: string | null } {
  const l = live();
  const cur = l ? l.current() : null;
  const key = stateKey();
  const byState = O.ui.scope === 'state' || (O.ui.scope !== 'all' && !(target.id && !target.index));
  return byState ? { state: (cur && cur.state) || 'key:' + key, stateKey: key } : { state: null, stateKey: null };
}
export interface SelInfo { el: Element; target: Target; scope: { state: string | null; stateKey: string | null }; id: string; record: OverrideRecord | null; inserted: boolean }
/** The record of the pinned element for the current scope (or null), and its ID. */
export function selRecordInfo(): SelInfo | null {
  const el = editHooks.pinnedEl(); const l = live();
  if (!el || !l) return null;
  const iid = insId(el);
  if (iid) {
    // An inserted node: its own insert record, whatever the scope of the property box.
    const ir = findRecord(iid);
    return ir ? { el, target: ir.target, scope: { state: ir.state || null, stateKey: ir.stateKey || null }, id: iid, record: ir, inserted: true } : null;
  }
  const target = targetOf(el), scope = scopeFor(target);
  const id = l.recordId(target, scope.state);
  return { el, target, scope, id, record: findRecord(id), inserted: false };
}
function newRecord(info: SelInfo): OverrideRecord {
  const l = live();
  const cur = l ? l.current() : null;
  const hit = lookupId(info.el);
  return { id: info.id, target: info.target, screen: (cur && cur.screen) || (hit && hit.map.screen) || null, state: info.scope.state, stateKey: info.scope.stateKey,
    css: {}, note: '', author: O.author || '', date: new Date().toISOString(), status: 'pending' };
}
// Record fields: tokens = the token of each style value that has one; offToken = a value of a
// token group with no token (a free value).
function tokenFields(rec: OverrideRecord): void {
  if (!TOKENS) return;
  const t: { [k: string]: string } = {};
  let off = false;
  for (const p of Object.keys(TOKEN_PROP)) {
    const v = rec.css[p as CssProp];
    const g = TOKEN_PROP[p];
    if (v === undefined || !g) continue;
    const n = tokenOf(g, v);
    if (n) t[p] = n; else off = true;
  }
  if (Object.keys(t).length) rec.tokens = t; else delete rec.tokens;
  if (off) rec.offToken = true; else delete rec.offToken;
}
/** Change the record of the selection. mutate edits a copy; it returns false to cancel. */
export function changeSelection(mutate: (rec: OverrideRecord) => boolean | void, opts?: { preview?: boolean }): OverrideRecord | null {
  const info = selRecordInfo();
  if (!info) { toast('Select an element first'); return null; }
  const before = info.record ? clone(info.record) : null;
  const after = before ? clone(before) : newRecord(info);
  after.target = info.target;
  if (mutate(after) === false) return null;
  after.date = new Date().toISOString();
  if (O.author) after.author = O.author;
  tokenFields(after);
  if (opts && opts.preview) { setPreview(after); pushOverrides(); return after; }
  setPreview(null);
  commitRecord(info.id, before, after);
  editHooks.postSelected();
  return after;
}
export function parseTranslate(v: unknown): [number, number] {
  const m = /^(-?[\d.]+)px(?:\s+(-?[\d.]+)px)?/.exec(String(v || ''));
  return m ? [parseFloat(m[1] || '0'), m[2] ? parseFloat(m[2]) : 0] : [0, 0];
}
function baseTranslate(el: Element, rec: OverrideRecord | null): [number, number] {
  if (rec && rec.css.translate) return parseTranslate(rec.css.translate);
  const t = getComputedStyle(el).translate;
  return t && t !== 'none' ? parseTranslate(t) : [0, 0];
}
export function px(v: number): string { return r2(v) + 'px'; }
// width and height do not apply to an inline box: a resize of an inline element also asks for
// inline-block (its line box can change).
function boxable(el: Element, rec: OverrideRecord): void {
  if (!rec.css.display && getComputedStyle(el).display === 'inline') rec.css.display = 'inline-block';
}
// A move of an inline element uses position: relative with left / top: translate does not apply
// to an inline box, and inline-block can change the line height, so the neighbors would move. A
// relative offset leaves the line box and every neighbor where they are.
function offsetMode(el: Element, rec: OverrideRecord | null): boolean {
  const c = rec ? rec.css : {};
  if (c.left !== undefined || c.top !== undefined) return true;
  if (c.translate !== undefined || c.display !== undefined) return false;
  return getComputedStyle(el).display === 'inline';
}
function baseOffset(el: Element, rec: OverrideRecord | null): [number, number] {
  const c = rec ? rec.css : {};
  if (c.left !== undefined || c.top !== undefined) return [parseFloat(c.left || '') || 0, parseFloat(c.top || '') || 0];
  const cs = getComputedStyle(el);
  return cs.position === 'relative' ? [parseFloat(cs.left) || 0, parseFloat(cs.top) || 0] : [0, 0];
}
function setMove(rec: OverrideRecord, off: boolean, x: number, y: number): void {
  if (off) { rec.css.position = 'relative'; rec.css.left = px(x); rec.css.top = px(y); }
  else rec.css.translate = px(x) + ' ' + px(y);
}

// ---------------------------------------------------------------- snapping
// Snap one axis: the moving edges (design pixels) against the lines. Returns the shift and the line.
function snapAxis(edges: number[], lines: number[]): { d: number; at: number } | null {
  let best: { d: number; at: number } | null = null;
  for (const e of edges) for (const l of lines) {
    const d = l - e;
    if (Math.abs(d) <= SNAP && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: l };
  }
  return best;
}
function snapLines(el: Element, sb: NonNullable<ReturnType<typeof stageBox>>): { v: number[]; h: number[] } {
  const v = GRID ? GRID.v.slice() : [], h = GRID ? GRID.h.slice() : [];
  const p = el.parentElement;
  if (p) for (const s of Array.from(p.children)) {
    if (s === el) continue;
    const r = s.getBoundingClientRect(); if (!r.width && !r.height) continue;
    const d = designRect(s, sb);
    v.push(d[0], d[0] + d[2]); h.push(d[1], d[1] + d[3]);
  }
  return { v, h };
}
/** Move (handle = null) or resize (handle = 'n', 'se', ...) the selection with the pointer. */
export function startEditDrag(e: PointerEvent, handle: string | null): void {
  const info = selRecordInfo(); const sb = stageBox();
  if (!info || !sb) return;
  const el = info.el, r0 = designRect(el, sb), off = offsetMode(el, info.record), t0 = off ? baseOffset(el, info.record) : baseTranslate(el, info.record);
  const cs = getComputedStyle(el);
  const w0 = info.record && info.record.css.width ? parseFloat(info.record.css.width) : parseFloat(cs.width) || r0[2];
  const h0 = info.record && info.record.css.height ? parseFloat(info.record.css.height) : parseFloat(cs.height) || r0[3];
  const lines = snapLines(el, sb);
  const x0 = e.clientX, y0 = e.clientY;
  let moved = false;
  O.dragFn = (ev: PointerEvent): void => {
    let dx = (ev.clientX - x0) / sb.k, dy = (ev.clientY - y0) / sb.k;
    if (ev.type === 'pointermove') {
      if (!moved && Math.abs(dx) + Math.abs(dy) < 2 / sb.k) return;
      moved = true;
      const free = ev.altKey;
      const hx = !handle || /[ew]/.test(handle), hy = !handle || /[ns]/.test(handle);
      // Edges that move on each axis.
      const ex = !handle ? [r0[0] + dx, r0[0] + r0[2] + dx] : /w/.test(handle) ? [r0[0] + dx] : /e/.test(handle) ? [r0[0] + r0[2] + dx] : [];
      const ey = !handle ? [r0[1] + dy, r0[1] + r0[3] + dy] : /n/.test(handle) ? [r0[1] + dy] : /s/.test(handle) ? [r0[1] + r0[3] + dy] : [];
      O.snapGuides = [];
      if (!free) {
        const sx = hx ? snapAxis(ex, lines.v) : null, sy = hy ? snapAxis(ey, lines.h) : null;
        if (sx) { dx += sx.d; O.snapGuides.push({ axis: 'v', at: sx.at }); }
        if (sy) { dy += sy.d; O.snapGuides.push({ axis: 'h', at: sy.at }); }
      }
      if (!O.snapGuides.some(g => g.axis === 'v')) dx = Math.round(dx);
      if (!O.snapGuides.some(g => g.axis === 'h')) dy = Math.round(dy);
      changeSelection(rec => {
        if (handle) boxable(el, rec);
        let tx = t0[0], ty = t0[1];
        if (!handle) { tx += dx; ty += dy; }
        else {
          if (/e/.test(handle)) rec.css.width = px(Math.max(1, w0 + dx));
          if (/w/.test(handle)) { rec.css.width = px(Math.max(1, w0 - dx)); tx += dx; }
          if (/s/.test(handle)) rec.css.height = px(Math.max(1, h0 + dy));
          if (/n/.test(handle)) { rec.css.height = px(Math.max(1, h0 - dy)); ty += dy; }
        }
        if (tx || ty || rec.css.translate || rec.css.left !== undefined) setMove(rec, off, tx, ty);
      }, { preview: true });
    } else if (ev.type === 'pointerup') {
      O.dragFn = null; O.snapGuides = [];
      const p = previewRecord();
      if (moved && p) { const css = p.css; changeSelection(rec => { rec.css = css; }); }
      else { setPreview(null); pushOverrides(); }
    }
  };
}
export function nudge(dx: number, dy: number): void {
  const info = selRecordInfo(); if (!info) return;
  const off = offsetMode(info.el, info.record), t0 = off ? baseOffset(info.el, info.record) : baseTranslate(info.el, info.record);
  changeSelection(rec => { setMove(rec, off, t0[0] + dx, t0[1] + dy); });
}

// ---------------------------------------------------------------- text
// Text editor: an input of the overlay over the element (never inside the stage).
let textEdit: { path: string; prop: string | null } | null = null;
export function textEditing(): boolean { return !!textEdit; }
/** The text props of an inserted node: the props with a node in the clone. */
export function textProps(info: SelInfo): { name: string; node: Element }[] {
  const l = live(); if (!l || !info.inserted || !info.record || info.record.op !== 'insert') return [];
  const comp = l.inserts.component(info.record.component); if (!comp) return [];
  const out: { name: string; node: Element }[] = [];
  for (const p of comp.props) if (p.kind === 'text') { const node = l.inserts.propNode(info.el, comp.id, p.name); if (node) out.push({ name: p.name, node }); }
  return out;
}
export function startTextEdit(hit?: Element | null): void {
  const info = selRecordInfo(); if (!info || !O.pin) return;
  let el = info.el;
  let prop: { name: string; node: Element } | null = null;
  if (info.inserted) {
    const tp = textProps(info);
    if (!tp.length) { toast('This component has no text prop'); return; }
    prop = tp.find(p => !!hit && p.node.contains(hit)) || tp[0] || null;
    if (!prop) return;
    el = prop.node;
  } else if (el.childElementCount && !ownText(el)) { toast('This element has no text of its own: select the text element'); return; }
  const r = el.getBoundingClientRect();
  textEdit = { path: O.pin.path, prop: prop ? prop.name : null };
  const rec = info.record;
  if (prop) {
    const t = rec && rec.op === 'insert' && rec.text ? rec.text[prop.name] : undefined;
    textBox.value = typeof t === 'string' ? t : ownText(el);
  } else textBox.value = rec && rec.op !== 'insert' && typeof rec.text === 'string' ? rec.text : ownText(el);
  textBox.style.left = r.left + 'px'; textBox.style.top = r.top + 'px';
  textBox.style.width = Math.max(120 * O.uik, r.width) + 'px'; textBox.style.display = '';
  textBox.focus(); textBox.select();
}
export function endTextEdit(commit: boolean): void {
  if (!textEdit) return;
  const v = textBox.value, prop = textEdit.prop;
  textEdit = null; textBox.style.display = 'none'; textBox.blur();
  if (commit) changeSelection(rec => setRecordText(rec, v, prop));
}
// A "set" record has one text; an insert record has { <prop>: text }. "" removes the patch of a prop.
export function setRecordText(rec: OverrideRecord, v: unknown, prop0: string | null): boolean | void {
  if (rec.op === 'insert') {
    let prop = prop0;
    if (!prop) { const info = selRecordInfo(); const tp = info ? textProps(info) : []; if (!tp[0]) return false; prop = tp[0].name; }
    const text: { [k: string]: string } = { ...(rec.text || {}) };
    if (v === null || v === undefined || v === '') delete text[prop]; else text[prop] = String(v);
    (rec as InsertRecord).text = text;
    return;
  }
  if (v === null || v === undefined) delete rec.text; else rec.text = String(v);
}
export function removeSelectionRecord(): void {
  const info = selRecordInfo(); if (!info || !info.record) { toast('No override on this element in this scope'); return; }
  commitRecord(info.id, clone(info.record), null);
  editHooks.postSelected();
}
// Property box field -> CSS property. Values the page checks before a write; the server checks
// again. fsT, radT: the token lists of font size and radius (same property as fs, rad).
const FIELDS: { readonly [k: string]: CssProp } = { color: 'color', bg: 'background-color', fs: 'font-size', op: 'opacity', rad: 'border-radius', fsT: 'font-size', radT: 'border-radius' };
export function onEditField(name: string, val: string, checked?: boolean): void {
  const l = live(); if (!l) return;
  if (name === 'scope') { if (val === 'auto' || val === 'state' || val === 'all') { O.ui.scope = val; save('ui', O.ui); } O.panelDirty = true; editHooks.postSelected(); return; }
  if ((name === 'fsT' || name === 'radT') && !val) return;
  changeSelection(rec => {
    if (name === 'hid') { if (checked) rec.css.visibility = 'hidden'; else delete rec.css.visibility; return; }
    if (name === 'note') { rec.note = String(val).slice(0, 2000); return; }
    if (name === 'txt') { if (rec.op === 'insert') return false; if (val === '') delete rec.text; else rec.text = val; return; }
    if (name.indexOf('tp:') === 0) return setRecordText(rec, val, name.slice(3));
    const prop = Object.prototype.hasOwnProperty.call(FIELDS, name) ? FIELDS[name] : undefined;
    if (!prop) return false;
    let v = String(val).trim();
    if ((name === 'fs' || name === 'rad') && /^-?[\d.]+$/.test(v)) v += 'px';
    if (!v) { delete rec.css[prop]; return; }
    if (!l.overrides.validValue(prop, v)) { toast('Not a valid value for ' + prop + ': ' + v); O.panelDirty = true; return false; }
    rec.css[prop] = v;
  });
}
/** __tuxOverlay.change({ css, text, note }): change the record of the selection; null removes a property. */
export function applyPatch(patch: unknown): OverrideRecord | null {
  if (typeof patch !== 'object' || patch === null) return null;
  const p = patch as { css?: unknown; text?: unknown; note?: unknown };
  return changeSelection(rec => {
    if (p.css && typeof p.css === 'object') {
      // A camelCase name or an unknown property goes to the record as it is: the validation of
      // the record (commitRecord) normalizes the name or refuses the change.
      const css = p.css as { [k: string]: unknown };
      const out = rec.css as { [k: string]: string };
      for (const k of Object.keys(css)) {
        const v = css[k];
        if (v === null) delete out[k]; else out[k] = String(v);
      }
    }
    if (p.text !== undefined) {
      if (rec.op === 'insert' && p.text && typeof p.text === 'object') { const t = p.text as { [k: string]: unknown }; for (const k of Object.keys(t)) setRecordText(rec, t[k], k); }
      else setRecordText(rec, p.text, null);
    }
    if (p.note !== undefined) rec.note = String(p.note).slice(0, 2000);
  });
}
/** Edit keys: Ctrl+Z, Ctrl+Y, Esc, Alt+Up / Alt+Down, arrows, Enter, Delete. True when used. */
export function editKey(e: KeyboardEvent, leave: () => void): boolean {
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.code === 'KeyZ' && !e.shiftKey) { undo(); return true; }
  if (ctrl && (e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey))) { redo(); return true; }
  if (e.key === 'Escape') { if (O.pin) editHooks.pinPath(null); else leave(); return true; }
  // Alt+Up / Alt+Down: the nearest mapped ancestor / the first mapped descendant. A click selects
  // the deepest mapped element (an overlay child of a card, for example); this reaches the card.
  const cur = editHooks.pinnedEl();
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && cur) {
    const st = stageEl();
    let next: Element | null = null;
    if (e.key === 'ArrowUp') { for (let a = cur.parentElement; a && a !== st; a = a.parentElement) if (lookupId(a)) { next = a; break; } }
    else { for (const x of Array.from(cur.querySelectorAll('*'))) if (lookupId(x)) { next = x; break; } }
    if (next) { editHooks.pinPath(autoPath(next)); editHooks.postSelected(); } else toast(e.key === 'ArrowUp' ? 'No mapped parent' : 'No mapped child');
    return true;
  }
  const step = e.shiftKey ? (GRID ? GRID.step : 8) : 1;
  const mv: { [k: string]: [number, number] } = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  const m = Object.prototype.hasOwnProperty.call(mv, e.key) ? mv[e.key] : undefined;
  if (m && cur) { nudge(m[0], m[1]); return true; }
  if (e.key === 'Enter' && cur) { startTextEdit(); return true; }
  if (e.key === 'Delete' && cur) { removeSelectionRecord(); return true; }
  return !O.ui.inspect;
}
export { idInfo, resolve };
