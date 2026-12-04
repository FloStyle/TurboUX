// Concept picture (live-contract.md 9.8), component insert (9.2) and element tree (9.12).

import { DESIGN_H, DESIGN_W, O, STAGE_SEL, post } from './ctx';
import { activeMaps, autoPath, inStageList, insId, insRoot, lookupId, stageBox, stageEl, stateKey } from './page';
import { designRect, r2 } from './facts';
import { commitRecord, findRecord, pushOverrides, setPreview } from './store';
import { px, scopeFor, targetOf } from './edit';
import { toast } from './ui';
import type { StageBox } from './page';
import type { Blend, ConceptMessage, TreeNode } from '../messages';
import type { InsertRecord } from '../records';
import type { IdEntry, IdMapConfig } from '../config';
import { live } from './ctx';

/** Hooks to the rest of the overlay. */
export const featureHooks = {
  sync: (): void => undefined,
  pinPath: (_p: string | null): void => undefined,
  postSelected: (): void => undefined,
};

// ---------------------------------------------------------------- concept picture
// The picture of a concept over the stage, scaled to the stage box. It is its own element at the
// end of <html> (never inside the stage), outside the overlay host: a blend mode inside the
// overlay host would blend only with the overlay layer, not with the page.
export let concept: { url: string; opacity: number; blend: Blend } | null = null;
let conceptHost: HTMLElement | null = null, conceptImg: HTMLImageElement | null = null;
/** The URL prefix of concept pictures: the server serves them there. */
const CONCEPT_PREFIX = '/live/';
export function setConcept(m: ConceptMessage): void {
  if (m.url === null) {
    concept = null;
    if (conceptHost && conceptHost.parentNode) conceptHost.parentNode.removeChild(conceptHost);
    conceptHost = conceptImg = null;
    post({ tux: 'concept', ok: true, url: null });
    featureHooks.sync(); return;
  }
  let u: URL | null = null;
  try { u = new URL(m.url, location.origin); } catch { u = null; }
  // Same origin and under /live/ only (after the URL parser removed the dot segments).
  if (!u || u.origin !== location.origin || u.pathname.indexOf(CONCEPT_PREFIX) !== 0 || u.username || u.password) {
    post({ tux: 'concept', ok: false, error: 'the URL must be same-origin, under /live/' }); return;
  }
  const op = m.opacity === null || !Number.isFinite(m.opacity) ? 0.5 : m.opacity;
  concept = { url: u.href, opacity: Math.max(0, Math.min(1, op)), blend: m.blend };
  if (!conceptHost || !conceptImg) {
    conceptHost = document.createElement('tux-concept');
    const sr: ShadowRoot | HTMLElement = typeof conceptHost.attachShadow === 'function' ? conceptHost.attachShadow({ mode: 'open' }) : conceptHost;
    conceptImg = document.createElement('img');
    conceptImg.alt = '';
    conceptImg.setAttribute('style', 'display:block;width:100%;height:100%;object-fit:fill;pointer-events:none');
    sr.appendChild(conceptImg);
    (document.documentElement || document.body).appendChild(conceptHost);
  }
  if (conceptImg.getAttribute('src') !== concept.url) conceptImg.src = concept.url;
  conceptHost.setAttribute('style', 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147482990;pointer-events:none;contain:strict;opacity:' + concept.opacity + ';mix-blend-mode:' + concept.blend);
  placeConcept(stageBox());
  post({ tux: 'concept', ok: true, url: concept.url, opacity: concept.opacity, blend: concept.blend });
  featureHooks.sync();
}
export function placeConcept(sb: StageBox | null): void {
  if (!conceptHost || !sb) return;
  const s = conceptHost.style;
  s.left = r2(sb.left) + 'px'; s.top = r2(sb.top) + 'px'; s.width = r2(sb.width) + 'px'; s.height = r2(sb.height) + 'px';
}
export function showConcept(on: boolean): void { if (conceptHost) conceptHost.style.display = on ? '' : 'none'; }

// ---------------------------------------------------------------- insert
// at is in design pixels of the stage (null = the center of the stage). The parent is the nearest
// mapped element at that point that can hold children, else the stage. The node goes at the end of
// the parent; a translate puts its top left corner at the point (its center at the center of the
// stage for null).
const VOID_TAGS = /^(img|input|br|hr|video|audio|canvas|iframe|source|track|area|textarea|select|option|button|svg|path|use|image|wbr)$/i;
function newInsertId(): string { const s = Date.now().toString(36) + Math.random().toString(36).slice(2, 10); return 'i-' + s.replace(/[^0-9a-z]/g, '').slice(0, 24); }
/** Insert a component; returns the record ID, or null (an "inserted" message says why). */
export function insertComponent(cid: string, at: [number, number] | null): string | null {
  const l = live(), sb = stageBox(), st = stageEl();
  const done = (ok: boolean, extra: { id?: string; error?: string }): void => {
    const m: { tux: 'inserted'; component: string; ok: boolean; id?: string; error?: string } = { tux: 'inserted', component: cid, ok };
    if (extra.id !== undefined) m.id = extra.id;
    if (extra.error !== undefined) m.error = extra.error;
    post(m);
  };
  if (!l || !sb || !st) { done(false, { error: 'no live bridge or no stage' }); return null; }
  if (!l.inserts.component(cid)) { toast('Unknown component: ' + cid); done(false, { error: 'unknown component' }); return null; }
  O.tickId++;
  const center = !at;
  const pt: [number, number] = at ? at : [DESIGN_W / 2, DESIGN_H / 2];
  const cx = sb.left + pt[0] * sb.k, cy = sb.top + pt[1] * sb.k;
  const hit = document.elementFromPoint(cx, cy);
  let parent: Element = st;
  for (let cur: Element | null = hit; cur && cur !== st && st.contains(cur); cur = cur.parentElement) {
    if (insRoot(cur)) continue;
    if (!VOID_TAGS.test(cur.localName) && cur.childElementCount > 0 && lookupId(cur)) { parent = cur; break; }
  }
  const target = parent === st ? { path: STAGE_SEL } : targetOf(parent);
  const scope = scopeFor(target), cur0 = l.current();
  const rec: InsertRecord = { id: newInsertId(), op: 'insert', component: cid, target, index: parent.children.length,
    screen: cur0.screen || null, state: scope.state, stateKey: scope.stateKey, css: {}, text: {},
    note: '', author: O.author || '', date: new Date().toISOString(), status: 'pending' };
  // Show the node first (preview), measure it, then write one record with its translate.
  setPreview(rec); pushOverrides();
  const node = l.inserts.node(rec.id);
  if (!node) { setPreview(null); pushOverrides(); toast('The component could not be inserted here'); done(false, { error: 'not inserted' }); return null; }
  const r = designRect(node, sb);
  const dx = center ? pt[0] - (r[0] + r[2] / 2) : pt[0] - r[0], dy = center ? pt[1] - (r[1] + r[3] / 2) : pt[1] - r[1];
  if (Math.round(dx) || Math.round(dy)) rec.css.translate = px(Math.round(dx)) + ' ' + px(Math.round(dy));
  setPreview(null);
  commitRecord(rec.id, null, rec);
  featureHooks.pinPath(autoPath(l.inserts.node(rec.id) || node));
  featureHooks.postSelected();
  done(true, { id: rec.id });
  return rec.id;
}

// ---------------------------------------------------------------- tree
// The mapped elements of the current state in document order, with their depth (count of listed
// ancestors), plus the inserted nodes. An element with no box is left out.
export function treeNodes(): TreeNode[] {
  O.tickId++;
  const st = stageEl(), sb = stageBox(); if (!st || !sb) return [];
  const owner = new Map<Element, { entry: IdEntry; map: IdMapConfig }>(), lists = new Map<IdEntry, Element[]>();
  for (const m of activeMaps()) for (const e of m.elements) {
    const found = inStageList(e.selector);
    lists.set(e, found);
    for (const el of found) if (!owner.has(el)) owner.set(el, { entry: e, map: m });
  }
  const out: TreeNode[] = [], stack: Element[] = [];
  for (const el of Array.from(st.querySelectorAll('*'))) {
    const iid = insId(el), hit = iid ? null : owner.get(el);
    if (!iid && !hit) continue;
    if (!iid && insRoot(el)) continue;
    const rc = el.getBoundingClientRect(); if (!rc.width && !rc.height) continue;
    while (stack.length) { const top = stack[stack.length - 1]; if (top && top.contains(el)) break; stack.pop(); }
    const n: TreeNode = { id: iid || (hit ? hit.entry.id : ''), index: null, path: autoPath(el), component: null, rect: designRect(el, sb), depth: stack.length, inserted: iid || null };
    if (iid) { const ir = findRecord(iid); n.component = ir && ir.op === 'insert' ? ir.component : null; }
    else if (hit) { n.component = hit.entry.component || null; if (/\[\*\]/.test(hit.entry.id)) n.index = (lists.get(hit.entry) || []).indexOf(el) + 1; }
    stack.push(el); out.push(n);
  }
  return out;
}
const tree = { watch: false, sig: '', timer: 0, obs: null as MutationObserver | null };
export function postTree(force: boolean): void {
  tree.timer = 0;
  const nodes = treeNodes();
  const s = JSON.stringify(nodes.map(n => [n.id, n.index, n.depth, n.inserted]));
  if (!force && s === tree.sig) return;
  tree.sig = s;
  const l = live();
  const cur = l ? l.current() : null;
  post({ tux: 'tree', nodes, screen: (cur && cur.screen) || null, state: (cur && cur.state) || null, key: stateKey() });
}
export function watchTree(on: boolean): void {
  tree.watch = on;
  if (on && !tree.obs && typeof MutationObserver === 'function') {
    const st = stageEl(); if (!st) return;
    // At most one post per 300 ms, whatever the rate of the page changes.
    tree.obs = new MutationObserver(() => { if (!tree.timer) tree.timer = window.setTimeout(() => { O.tickId++; postTree(false); }, 300); });
    tree.obs.observe(st, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  } else if (!on && tree.obs) { tree.obs.disconnect(); tree.obs = null; clearTimeout(tree.timer); tree.timer = 0; }
}
/** Stop the tree watch (pagehide). Returns true when it was on. */
export function stopTree(): boolean {
  const was = !!tree.obs;
  if (tree.obs) { tree.obs.disconnect(); tree.obs = null; }
  if (tree.timer) { clearTimeout(tree.timer); tree.timer = 0; }
  return was;
}
export function treeHeld(): number { return (tree.obs ? 1 : 0) + (tree.timer ? 1 : 0); }
