// Override records in the page (OVERLAY.md "How a record is applied").
//
// - One <style id="tux-overrides"> holds the rules of the active records inside the cascade layer
//   of records.ts. The bridge keeps this element the FIRST style source of the document: then its
//   layer is the first layer, and its !important declarations win over every page style sheet.
// - An inline style attribute with !important comes before every layer. For such an element the
//   bridge writes the override value inline with !important too, keeps the page value, and puts
//   it back when the record goes away.
// - Text patches and inserted nodes are written again after each render of the page: an observer
//   of the stage waits 30 ms (at most one pass per 30 ms), then writes. It drops the observer
//   records of its own writes, so it never loops.

import { CFG, STAGE_SEL, cancelLater, cancelRepeat, later, observe, repeat, stageEl, unobserve } from './env';
import { S, stateKey, track } from './screens';
import { applyInserts, insideInserted } from './inserts';
import { CSS_PROPS, type CssProp, type InsertRecord, type OverrideRecord, cssText, isActive, isRecordObject, selectorFor, validateRecord, wrapLayer } from '../records';

const STYLE_ID = 'tux-overrides';

export const OVR = {
  records: [] as OverrideRecord[],
  active: [] as OverrideRecord[],
  inserts: [] as InsertRecord[],
  revision: 0,
  scoped: false,
  texts: false,
  css: false,
};
export const writerStats = { passes: 0 };

// Validation by object identity: the overlay pushes the same record objects on each change.
const checked = new WeakMap<object, OverrideRecord | null>();
/** The normalized record, or null for an invalid one (it changes nothing). */
export function valid(r: unknown): OverrideRecord | null {
  if (!isRecordObject(r)) return null;
  const c = checked.get(r);
  if (c !== undefined) return c;
  // An insert record needs the ID that the page made: without it the node has no stable name.
  const v = r['op'] === 'insert' && typeof r['id'] !== 'string' ? null : validateRecord(r, { keepId: true });
  const out = v && v.ok ? v.record : null;
  checked.set(r, out);
  return out;
}
const idOpts = { idMaps: CFG.ids, stage: STAGE_SEL };
export function rulesOf(records: unknown): string { return cssText(records, idOpts, valid); }

const root = (): HTMLElement | null => document.documentElement || null;
function setKeyAttr(key: string | null): void {
  const html = root(); if (!html) return;
  if (key === null) html.removeAttribute('data-tux-key');
  else if (html.getAttribute('data-tux-key') !== key) html.setAttribute('data-tux-key', key);
}

// ---------------------------------------------------------------- style element
let headObserver: MutationObserver | null = null;
/** Keep the override style element before every other style source of the document. */
function keepFirst(el: Element): void {
  if (typeof document.querySelector !== 'function') return;
  let first: Element | null = null;
  try { first = document.querySelector('style, link[rel~="stylesheet" i]'); } catch { first = null; }
  if (first && first !== el && first.parentNode) first.parentNode.insertBefore(el, first);
}
function watchHead(on: boolean): void {
  const head = document.head;
  if (on && !headObserver && head) {
    // A page can add a style source before ours (prepend to <head>): move ours first again.
    headObserver = observe(head, { childList: true }, () => { const el = document.getElementById(STYLE_ID); if (el) keepFirst(el); });
  } else if (!on && headObserver) { unobserve(headObserver); headObserver = null; }
}
export function applyStyle(): void {
  const text = wrapLayer(rulesOf(OVR.records));
  // The bridge runs before the parser reaches the override style element of the build, so two
  // such elements can exist: keep one, else a removed record stays in the other.
  if (typeof document.querySelectorAll === 'function') {
    const all = Array.from(document.querySelectorAll('style#' + STYLE_ID));
    for (const extra of all.slice(1)) extra.parentNode?.removeChild(extra);
  }
  let el = typeof document.getElementById === 'function' ? document.getElementById(STYLE_ID) : null;
  if (!text) { if (el) el.textContent = ''; watchHead(false); return; }
  if (!el) { el = document.createElement('style'); el.id = STYLE_ID; (document.head || document.documentElement).appendChild(el); }
  if (el.textContent !== text) el.textContent = text;
  keepFirst(el);
  watchHead(true);
}

// ---------------------------------------------------------------- targets
/** The elements of a record in the current state (none when its state is not on screen). */
export function targets(rec: unknown): Element[] {
  const r = valid(rec) || (isRecordObject(rec) && rec['op'] === 'insert' ? null : looseTarget(rec));
  if (!r) return [];
  if (r.state && r.stateKey && r.stateKey !== stateKey()) return [];
  const sel = selectorFor(r, { ...idOpts, unscoped: true });
  if (!sel) return [];
  const st = stageEl();
  const ins = r.op === 'insert';
  try { return Array.from(document.querySelectorAll(sel)).filter(x => !!st && st.contains(x) && (ins || !insideInserted(x, true))); } catch { return []; }
}
// The overlay asks for the elements of a target alone ({ target, state, stateKey }), with no CSS:
// that is not a full record, but its selector is well defined.
function looseTarget(rec: unknown): OverrideRecord | null {
  if (!isRecordObject(rec)) return null;
  const v = validateRecord({ target: rec['target'], state: rec['state'], stateKey: rec['stateKey'], text: '' }, { keepId: true });
  return v.ok ? v.record : null;
}

// ---------------------------------------------------------------- text patches
const originals = new Map<Element, string | null>();
function ownTextNode(el: Element): Text | null {
  for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && (c.nodeValue || '').trim()) return c as Text;
  return null;
}
function setText(el: Element, text: string): void {
  if (!el.childElementCount) {
    if (!originals.has(el)) originals.set(el, el.textContent);
    if (el.textContent !== text) el.textContent = text;
    return;
  }
  const n = ownTextNode(el); if (!n) return;
  if (!originals.has(el)) originals.set(el, n.nodeValue);
  if (n.nodeValue !== text) n.nodeValue = text;
}

// ---------------------------------------------------------------- inline !important
// page: the inline value of the page (to put back); src: the record value; written: the value as
// the browser serializes our write (a color reads back as rgb()).
interface Held { value: string; priority: string; src: string; written: string }
const inline = new Map<Element, Map<CssProp, Held>>();
export function inlineCount(): number { let n = 0; inline.forEach(m => { n += m.size; }); return n; }
function styleOf(el: Element): CSSStyleDeclaration | null {
  const s: unknown = (el as Partial<ElementCSSInlineStyle>).style;
  return s instanceof CSSStyleDeclaration ? s : null;
}
// Write the override value inline where the page has an inline !important value of the same
// property: that is the only declaration that comes before the override layer.
function applyInline(): void {
  const keep = new Map<Element, Set<CssProp>>();
  for (const r of OVR.active) {
    if (r.op === 'insert') continue;
    const props = CSS_PROPS.filter(p => r.css[p] !== undefined);
    if (!props.length) continue;
    for (const el of targets(r)) {
      const style = styleOf(el); if (!style) continue;
      for (const p of props) {
        const ours = r.css[p];
        if (ours === undefined) continue;
        let m = inline.get(el);
        const held = m ? m.get(p) : undefined;
        const cur = style.getPropertyValue(p), prio = style.getPropertyPriority(p);
        if (!held && prio !== 'important') continue;
        let k = keep.get(el); if (!k) { k = new Set(); keep.set(el, k); } k.add(p);
        if (held && cur === held.written && prio === 'important' && held.src === ours) continue;
        if (!m) { m = new Map(); inline.set(el, m); }
        const page = !held || cur !== held.written || prio !== 'important' ? { value: cur, priority: prio } : { value: held.value, priority: held.priority };
        style.setProperty(p, ours, 'important');
        m.set(p, { value: page.value, priority: page.priority, src: ours, written: style.getPropertyValue(p) });
      }
    }
  }
  inline.forEach((m, el) => {
    const k = keep.get(el);
    m.forEach((h, p) => {
      if (k && k.has(p)) return;
      const style = styleOf(el);
      if (style && el.isConnected && style.getPropertyValue(p) === h.written) { if (h.value) style.setProperty(p, h.value, h.priority); else style.removeProperty(p); }
      m.delete(p);
    });
    if (!m.size) inline.delete(el);
  });
}

// ---------------------------------------------------------------- writer
let observer: MutationObserver | null = null, textTimer = 0, writing = false, ovrTimer = 0;
let observing = '';
/**
 * Write the inserts, the text patches and the inline values. The observer records of these writes
 * are dropped, so the observer never runs again for its own work. The inserts go first: a text
 * patch can target a node of the page next to an insert.
 */
export function applyPage(): void {
  textTimer = 0;
  writing = true;
  writerStats.passes++;
  const keep = new Set<Element>();
  try {
    const st = stageEl();
    if (OVR.inserts.length || (st && st.querySelector('[data-tux-inserted]'))) applyInserts(OVR.inserts, stateKey());
    for (const r of OVR.active) {
      if (r.op === 'insert' || typeof r.text !== 'string') continue;
      const t = r.text;
      for (const el of targets(r)) { setText(el, t); keep.add(el); }
    }
    originals.forEach((t, el) => {
      if (keep.has(el)) return;
      if (el.isConnected) { if (!el.childElementCount) el.textContent = t; else { const n = ownTextNode(el); if (n) n.nodeValue = t; } }
      originals.delete(el);
    });
    if (OVR.css || inline.size) applyInline();
  } finally {
    if (observer) observer.takeRecords();
    writing = false;
  }
}
export function schedulePage(): void { if (!textTimer) textTimer = later(applyPage, 30); }

/** Start or stop the stage observer and the key check, as the records need them. */
export function watch(trackTimerOn: boolean): void {
  const need = OVR.texts || OVR.inserts.length > 0 || OVR.css;
  const st = stageEl();
  // The style attribute matters only for inline !important values (records with CSS).
  const mode = need ? (OVR.css ? 'css' : 'dom') : '';
  if (observer && mode !== observing) { unobserve(observer); observer = null; }
  if (need && !observer && st) {
    const init: MutationObserverInit = { childList: true, subtree: true, characterData: true };
    if (OVR.css) { init.attributes = true; init.attributeFilter = ['style']; }
    observer = observe(st, init, () => { if (!writing) schedulePage(); });
    observing = mode;
  }
  // State-scoped records need the key attribute even when nothing else tracks the state.
  const needTick = OVR.scoped || need;
  if (needTick && !ovrTimer && !trackTimerOn) ovrTimer = repeat(track, 250);
  else if ((!needTick || trackTimerOn) && ovrTimer) { cancelRepeat(ovrTimer); ovrTimer = 0; }
}
/** Forget the writer timers and observers (they were released by the environment). */
export function resetWriter(): void { observer = null; observing = ''; textTimer = 0; ovrTimer = 0; headObserver = null; }
export function stopWriterTimer(): void { if (textTimer) { cancelLater(textTimer); textTimer = 0; } }

S.onKey = (key: string | null): void => {
  if (OVR.scoped) setKeyAttr(key);
  if (OVR.texts || OVR.css || OVR.inserts.length) schedulePage();
};

/**
 * Set the record list. records: every record (the overlay shows the proposed and rejected ones);
 * only the ACTIVE valid records (pending, requested) change the page. Invalid records are left out.
 */
export function setOverrides(records: unknown, revision: number | undefined, trackTimerOn: boolean): void {
  const list: OverrideRecord[] = [];
  if (Array.isArray(records)) for (const r of records) { const v = valid(r); if (v) list.push(v); }
  OVR.records = list;
  OVR.active = list.filter(isActive);
  OVR.inserts = OVR.active.filter((r): r is InsertRecord => r.op === 'insert');
  if (revision !== undefined) OVR.revision = revision;
  OVR.scoped = OVR.active.some(r => !!(r.state && r.stateKey));
  OVR.texts = OVR.active.some(r => r.op !== 'insert' && typeof r.text === 'string');
  OVR.css = OVR.active.some(r => r.op !== 'insert' && CSS_PROPS.some(p => r.css[p] !== undefined));
  const html = root();
  if (OVR.scoped) setKeyAttr(stateKey()); else if (html && html.hasAttribute('data-tux-key')) html.removeAttribute('data-tux-key');
  applyStyle();
  if (document.readyState !== 'loading') { applyPage(); watch(trackTimerOn); }
  // The next track() posts and sets the key attribute again. The screen and the state stay: a
  // record made during a drag (preview) reads them through current().
  S.current.key = undefined;
}
