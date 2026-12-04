// Facts of the page for the overlay: the stage, the state key, safe queries, automatic paths and
// the element IDs of the project maps (selection and hit testing).
//
// The page can rebuild the stage with innerHTML at any time. The overlay never keeps an element
// reference across a rebuild: it keeps CSS paths and resolves them again.

import { CFG, DESIGN_W, O, STAGE_SEL } from './ctx';
import { evalProject, type IdEntry, type IdMapConfig } from '../config';

export interface StageBox { left: number; top: number; width: number; height: number; k: number; el: Element }

export function stageEl(): Element | null { try { return document.querySelector(STAGE_SEL); } catch { return null; } }
export function stageBox(): StageBox | null {
  const s = stageEl(); if (!s) return null;
  const r = s.getBoundingClientRect(); if (!r.width) return null;
  return { left: r.left, top: r.top, width: r.width, height: r.height, k: r.width / DESIGN_W, el: s };
}

let keyCache: { id: number; key: string } = { id: -1, key: '' };
/** The state key, computed once per tick. '?' when the page gives none. */
export function stateKey(): string {
  if (keyCache.id === O.tickId) return keyCache.key;
  const rt = CFG.project.runtime.stateKey;
  const k = rt ? evalProject(rt) : (location.hash || 'page');
  keyCache = { id: O.tickId, key: k === undefined || k === null ? '?' : String(k) };
  return keyCache.key;
}

// A selector that throws once is never tried again.
const badSel = new Set<string>();
export function matches(el: Element, sel: string | null | undefined): boolean {
  if (!sel || badSel.has(sel) || typeof el.matches !== 'function') return false;
  try { return el.matches(sel); } catch { badSel.add(sel); return false; }
}
export function queryAll(sel: string | null | undefined): Element[] {
  if (!sel || badSel.has(sel)) return [];
  try { return Array.from(document.querySelectorAll(sel)); } catch { badSel.add(sel); return []; }
}
export function query(sel: string | null | undefined): Element | null {
  if (!sel || badSel.has(sel)) return null;
  try { return document.querySelector(sel); } catch { badSel.add(sel); return null; }
}
export function cssEsc(s: string): string { return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^\w-]/g, '\\$&'); }

// Classes that usually mark a state (focus, selection). An automatic path must not depend on
// them, else the path breaks when the focus moves.
const STATE_WORDS = /^(f|on|off|cur|sel|active|focus|focused|hover|hovered|selected|open|opened|closed|disabled|enabled|locked|lockd|show|shown|hidden|visible|checked|current|pressed|is-.*|has-.*)$/;
function stableClass(el: Element, sibs: Element[]): string {
  const cls = Array.from(el.classList || []).filter(c => c.indexOf('tux-') !== 0 && !STATE_WORDS.test(c));
  // Prefer a class that every sibling of the same tag has: it names the kind, not a state.
  if (sibs.length > 1) for (const c of cls) if (sibs.every(s => s.classList && s.classList.contains(c))) return c;
  return cls[0] || '';
}
/** The root of an inserted node (data-tux-inserted) that holds el, or null. own: el itself counts. */
export function insRoot(el: Element | null, own = true): Element | null {
  const st = stageEl();
  for (let cur = own ? el : el ? el.parentElement : null; cur && cur !== st && cur.nodeType === 1; cur = cur.parentElement) if (cur.hasAttribute('data-tux-inserted')) return cur;
  return null;
}
export function insId(el: Element | null): string | null { return el && typeof el.getAttribute === 'function' ? el.getAttribute('data-tux-inserted') : null; }
/** The automatic CSS path of an element under the stage, or null. */
export function autoPath(el: Element | null): string | null {
  const st = stageEl();
  if (!st || !el || el === st || !st.contains(el)) return null;
  const segs: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== st) {
    // An inserted node has a stable name: its record ID (letters, digits and "-" only).
    const iid = insId(cur);
    if (iid && /^i-[0-9a-z]+$/.test(iid)) { segs.unshift('[data-tux-inserted="' + iid + '"]'); return STAGE_SEL + ' ' + segs.join(' > '); }
    if (cur.id && queryAll('#' + cssEsc(cur.id)).length === 1) { segs.unshift('#' + cssEsc(cur.id)); return segs.join(' > '); }
    const tag = cur.localName;
    const parent: Element | null = cur.parentElement;
    if (!parent) break;
    const sibs = Array.from(parent.children).filter(s => s.localName === tag);
    const cls = stableClass(cur, sibs);
    segs.unshift(tag + (cls ? '.' + cssEsc(cls) : '') + (sibs.length > 1 ? ':nth-of-type(' + (sibs.indexOf(cur) + 1) + ')' : ''));
    cur = parent;
  }
  return STAGE_SEL + ' > ' + segs.join(' > ');
}
export function shortPath(path: string | null | undefined): string {
  if (!path) return '';
  return path.indexOf(STAGE_SEL + ' > ') === 0 ? path.slice(STAGE_SEL.length + 3) : path;
}
/** The element of a path, when it is under the stage. */
export function resolve(path: string | null | undefined): Element | null {
  const el = query(path); const st = stageEl();
  return el && st && st.contains(el) ? el : null;
}

// ---------------------------------------------------------------- id maps
// Screen maps first, maps that always apply ("when": true) last, so a screen can override shared chrome.
export const MAPS: IdMapConfig[] = CFG.ids.filter(m => m.when.kind !== 'shared').concat(CFG.ids.filter(m => m.when.kind === 'shared'));
let mapsCache: { id: number; list: IdMapConfig[] } = { id: -1, list: [] };
export function activeMaps(): IdMapConfig[] {
  if (mapsCache.id === O.tickId) return mapsCache.list;
  const list = MAPS.filter(m => m.when.kind === 'always' || m.when.kind === 'shared' || (m.when.kind === 'expr' && !!evalProject(m.when.expr)));
  mapsCache = { id: O.tickId, list };
  return list;
}
export interface MapHit { entry: IdEntry; map: IdMapConfig }
// A clone of a component template has the classes of the page: a node inside an insert never
// takes a map ID, and a map list never counts it.
export function lookupId(el: Element): MapHit | null {
  if (insRoot(el)) return null;
  for (const m of activeMaps()) for (const e of m.elements) if (matches(el, e.selector)) return { entry: e, map: m };
  return null;
}
export function inStageList(sel: string): Element[] { const st = stageEl(); return queryAll(sel).filter(x => !!st && st.contains(x) && !insRoot(x)); }

export interface IdInfo { id: string; source: 'map' | 'auto' | 'insert'; component: string; selector: string | null; mapSelector?: string; screen: string | null; index?: number; count?: number }
/** Hook: the insert record of an ID (set by the edit module). */
export const recordHook = { find: (_id: string): { component: string; screen: string | null } | null => null };
export function idInfo(el: Element): IdInfo {
  const iid = insId(el);
  if (iid) { const ir = recordHook.find(iid); return { id: iid, source: 'insert', component: ir ? ir.component : '', selector: autoPath(el), screen: ir ? ir.screen : null }; }
  const hit = lookupId(el);
  const path = autoPath(el);
  if (hit) {
    const info: IdInfo = { id: hit.entry.id, source: 'map', component: hit.entry.component || '', selector: path, mapSelector: hit.entry.selector, screen: hit.map.screen };
    if (/\[\*\]/.test(hit.entry.id)) {
      const all = inStageList(hit.entry.selector);
      info.index = all.indexOf(el) + 1; info.count = all.length;
    }
    return info;
  }
  return { id: stateKey() + ' :: ' + shortPath(path), source: 'auto', component: '', selector: path, screen: null };
}
/** The element of an ID: a map ID (index for a repeated one), an insert record ID, else an automatic path. */
export function elementOf(id: string, index?: number | null): Element | null {
  if (!id) return null;
  if (/^i-[0-9a-z]+$/.test(id)) { const st0 = stageEl(); return st0 ? st0.querySelector('[data-tux-inserted="' + id + '"]') : null; }
  for (const m of MAPS) for (const e of m.elements) {
    if (e.id !== id) continue;
    const found = inStageList(e.selector);
    if (found.length) return found[Math.max(0, (index || 1) - 1)] || found[0] || null;
  }
  const p = id.indexOf(' :: ') > 0 ? STAGE_SEL + ' > ' + id.slice(id.indexOf(' :: ') + 4) : id;
  return resolve(p);
}
export function ownText(el: Element): string {
  if (!el.childElementCount) return (el.textContent || '').trim();
  for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && (c.nodeValue || '').trim()) return (c.nodeValue || '').trim();
  return '';
}
