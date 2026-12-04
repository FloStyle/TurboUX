// Insert records (live-contract.md 9.2): a clone of a component template in the page. The node is a
// clone of the template of the component in the build config, never HTML from a record. The
// template is parsed in an inert <template> and cleaned by allow-list (sanitize.ts) before each
// clone.

import { CFG, STAGE_SEL, stageEl } from './env';
import { cleanTree } from '../sanitize';
import { fnv, INSERT_ID_RE, selectorFor, type InsertRecord } from '../records';
import type { ComponentConfig } from '../config';

export const COMPONENTS = new Map<string, ComponentConfig>();
for (const c of CFG.components) if (!COMPONENTS.has(c.id)) COMPONENTS.set(c.id, c);

function ownTextNode(el: Element): Text | null {
  for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && (c.nodeValue || '').trim()) return c as Text;
  return null;
}
/**
 * The node of a prop in a clone: prop.selector, else [data-tux-prop="<name>"], else (first text
 * prop only) the first element with text of its own, else the root. null for an unknown prop.
 */
export function propNode(root: Element, comp: ComponentConfig | undefined | null, name: string): Element | null {
  if (!comp) return null;
  let p = null, firstText = null;
  for (const x of comp.props) { if (x.kind === 'text' && !firstText) firstText = x; if (x.name === name) p = x; }
  if (!p) return null;
  const sel = p.selector || '[data-tux-prop="' + p.name.replace(/["\\]/g, '') + '"]';
  try { if (root.matches(sel)) return root; const hit = root.querySelector(sel); if (hit) return hit; } catch { /* bad selector: fall back */ }
  if (p !== firstText) return null;
  if (ownTextNode(root)) return root;
  for (const el of Array.from(root.querySelectorAll('*'))) if (ownTextNode(el)) return el;
  return root;
}
function setOwnText(el: Element, text: string): void {
  if (!el.childElementCount) { if (el.textContent !== text) el.textContent = text; return; }
  const n = ownTextNode(el);
  if (n) { if (n.nodeValue !== text) n.nodeValue = text; } else el.insertBefore(document.createTextNode(text), el.firstChild);
}
export function insertSig(rec: InsertRecord): string { return fnv(JSON.stringify([rec.component, rec.text || null])); }

function buildInsert(rec: InsertRecord): Element | null {
  const comp = COMPONENTS.get(rec.component);
  if (!comp) return null;
  const t = document.createElement('template');
  // The template element is inert: its content is parsed, never run or loaded.
  t.innerHTML = comp.template;
  cleanTree(t.content);
  const root = t.content.firstElementChild;
  if (!root) return null;
  const text = rec.text || {};
  for (const k of Object.keys(text)) { const v = text[k]; const n = propNode(root, comp, k); if (n && typeof v === 'string') setOwnText(n, v); }
  root.setAttribute('data-tux-inserted', rec.id);
  root.setAttribute('data-tux-sig', insertSig(rec));
  return document.importNode(root, true);
}

/** The root of an inserted node that holds el (own = true: el itself counts), or null. */
export function insideInserted(el: Element | null, own: boolean): Element | null {
  for (let cur = own ? el : el ? el.parentElement : null; cur && cur.nodeType === 1; cur = cur.parentElement) if (cur.hasAttribute('data-tux-inserted')) return cur;
  return null;
}
export function insertNode(id: string): Element | null {
  const st = stageEl();
  return st ? st.querySelector('[data-tux-inserted="' + String(id).replace(/[^0-9a-z-]/g, '') + '"]') : null;
}

// A page that renders again on every DOM change would loop with the inserts: at most 30
// additions per second, then wait for the next change.
const BURST_MAX = 30;
const burst = { t: 0, n: 0 };
export const insertStats = { added: 0 };

/**
 * Apply the active insert records of the current state: add a missing node, replace a node whose
 * record changed, remove a stale or doubled node. Returns true when it changed the DOM.
 */
export function applyInserts(inserts: readonly InsertRecord[], key: string | null): boolean {
  const st = stageEl();
  if (!st) return false;
  let changed = false;
  const want = new Map<string, InsertRecord>();
  const order: InsertRecord[] = [];
  for (const r of inserts) {
    if (r.state && r.stateKey && r.stateKey !== key) continue;
    if (!INSERT_ID_RE.test(r.id) || !COMPONENTS.has(r.component)) continue;
    want.set(r.id, r); order.push(r);
  }
  const seen = new Set<string>();
  for (const el of Array.from(st.querySelectorAll('[data-tux-inserted]'))) {
    const id = el.getAttribute('data-tux-inserted') || '';
    const r = want.get(id);
    if (!r || seen.has(id) || el.getAttribute('data-tux-sig') !== insertSig(r)) { if (el.parentNode) { el.parentNode.removeChild(el); changed = true; } continue; }
    seen.add(id);
  }
  const now = Date.now();
  if (now - burst.t > 1000) { burst.t = now; burst.n = 0; }
  for (const r of order) {
    if (seen.has(r.id) || burst.n >= BURST_MAX) continue;
    // The parent of an insert record: its target, read as a "set" target.
    const sel = selectorFor({ target: r.target }, { idMaps: CFG.ids, stage: STAGE_SEL, unscoped: true });
    let parent: Element | null = null;
    if (sel) {
      try { for (const x of Array.from(document.querySelectorAll(sel))) if (st === x || (st.contains(x) && !insideInserted(x, true))) { parent = x; break; } } catch { parent = null; }
    }
    if (!parent) continue;
    const node = buildInsert(r);
    if (!node) continue;
    const kids = parent.children;
    const at = typeof r.index === 'number' ? Math.max(0, Math.min(r.index, kids.length)) : kids.length;
    parent.insertBefore(node, kids[at] || null);
    burst.n++; insertStats.added++; changed = true;
  }
  return changed;
}
