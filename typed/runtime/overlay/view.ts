// Drawing of the overlay: the work tick (scan, boxes, grid, handles, ghosts, markers), the
// launcher, the panel and the Edit property box. Every node is built from a description (dom.ts):
// no data goes through innerHTML.

import { EMBED, LATE, O, PROJECT, SCAN_MS, POLL_MS, type Scan, type ScanGroup, type Comment } from './ctx';
import { type Child, type VNode, h, render, sig } from './dom';
import { autoPath, idInfo, lookupId, matches, ownText, resolve, shortPath, stageBox, stateKey, type StageBox } from './page';
import { GRID, TOKENS, describe, designRect, provOf, r2, tokenOf } from './facts';
import { effective, findRecord, queued, loadOverrides } from './store';
import { parseTranslate, selRecordInfo, textProps } from './edit';
import { allComments, cNum, cStr, commentEl, errorText, pollFeedback } from './comments';
import { concept, placeConcept } from './features';
import { svc } from './service';
import { editLayer, ghostLayer, gridLayer, launchLayer, layer, markLayer, panel, placeLauncher, placePanel, root, tip, tipLayer } from './ui';
import { CFG, live } from './ctx';
import type { OverrideRecord } from '../records';

// ---------------------------------------------------------------- modes
export function anyOn(): boolean { const u = O.ui; return u.inspect || u.comments || u.ai || u.grid || u.edit || !!O.pin || !!concept; }
// Modes that take the pointer from the page: a click selects an element and the page never sees
// it. Embedded, Comment is one of them: the application has the comment form, and a click on the
// element to comment must not act in the game. In a top-level page Comment only shows the
// markers: Inspect pins the element there.
export function picks(): boolean { return O.ui.inspect || O.ui.edit || (EMBED && O.ui.comments); }
export function pinnedEl(): Element | null { return O.pin && O.pin.stateKey === stateKey() ? resolve(O.pin.path) : null; }
// Embedded, the application shows the element facts, the comments and the provenance in its own
// panels: the page shows only the Edit property box, while an element is selected.
export function panelVisible(): boolean { return !O.ui.hidden && (EMBED ? O.ui.edit && !!pinnedEl() : O.ui.open); }

// ---------------------------------------------------------------- scan (AI content + coverage)
function isInteractive(el: Element, cs: CSSStyleDeclaration, pcs: CSSStyleDeclaration | null): boolean {
  const sel = PROJECT.interactive;
  if (sel) return matches(el, sel);
  for (const a of Array.from(el.attributes)) if (a.name.indexOf('data-') === 0 && a.name.indexOf('data-tux') !== 0) return true;
  return cs.cursor === 'pointer' && (!pcs || pcs.cursor !== 'pointer');
}
export function visibleIn(r: DOMRect, sb: StageBox): boolean {
  return r.width >= 1 && r.height >= 1 && r.right > sb.left && r.bottom > sb.top && r.left < sb.left + sb.width && r.top < sb.top + sb.height;
}
export function doScan(): Scan {
  const sb = stageBox(); const key = stateKey();
  const res: Scan = { key, ai: [], counts: {}, cov: { total: 0, mapped: 0 } };
  if (!sb) return res;
  const wantAi = O.ui.ai;
  for (const el of Array.from(sb.el.querySelectorAll('*'))) {
    const r = el.getBoundingClientRect();
    if (!visibleIn(r, sb)) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    if (wantAi) {
      const p = provOf(el, cs);
      if (p) {
        res.counts[p.value] = (res.counts[p.value] || 0) + 1;
        if (p.value === 'ai-placeholder' || p.value === 'unknown' || p.value === 'ai-accepted') res.ai.push({ el, prov: p });
      }
    }
    if (isInteractive(el, cs, el.parentElement ? getComputedStyle(el.parentElement) : null)) {
      res.cov.total++;
      if (lookupId(el)) res.cov.mapped++;
    }
  }
  return res;
}

// ---------------------------------------------------------------- boxes
type Box = { left: number; top: number; width: number; height: number };
function box(r: Box, cls: string, label: string): VNode {
  return h('div', { class: 'box ' + cls, style: 'left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px' },
    label ? h('div', { class: 'lb' }, label) : null);
}
const AI_LABEL: { [k: string]: string } = { 'ai-placeholder': 'AI placeholder', unknown: 'provenance unknown', 'ai-accepted': 'AI accepted' };
function gridNodes(sb: StageBox): VNode[] {
  if (!GRID) return [];
  const out: VNode[] = [];
  for (const x of GRID.v) out.push(h('div', { class: 'gl v', style: 'left:' + r2(sb.left + x * sb.k) + 'px;top:' + r2(sb.top) + 'px;height:' + r2(sb.height) + 'px' }));
  for (const y of GRID.h) out.push(h('div', { class: 'gl h', style: 'left:' + r2(sb.left) + 'px;top:' + r2(sb.top + y * sb.k) + 'px;width:' + r2(sb.width) + 'px' }));
  return out;
}
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
function editNodes(sb: StageBox, el: Element): VNode[] {
  const r = el.getBoundingClientRect();
  const info = selRecordInfo();
  const out: VNode[] = [box(r, 'sel', (info && info.record ? 'override ' : '') + idInfo(el).id)];
  for (const k of HANDLES) {
    const x = /w/.test(k) ? r.left : /e/.test(k) ? r.right : r.left + r.width / 2;
    const y = /n/.test(k) ? r.top : /s/.test(k) ? r.bottom : r.top + r.height / 2;
    out.push(h('div', { class: 'hd', 'data-h': k, style: 'left:' + r2(x) + 'px;top:' + r2(y) + 'px;cursor:' + k + '-resize' }));
  }
  for (const g of O.snapGuides) {
    out.push(g.axis === 'v' ? h('div', { class: 'sg v', style: 'left:' + r2(sb.left + g.at * sb.k) + 'px;top:' + r2(sb.top) + 'px;height:' + r2(sb.height) + 'px' })
      : h('div', { class: 'sg h', style: 'left:' + r2(sb.left) + 'px;top:' + r2(sb.top + g.at * sb.k) + 'px;width:' + r2(sb.width) + 'px' }));
  }
  return out;
}
// A proposed record (status "proposed", made by a tool) is not applied: it shows as a dashed ghost
// where the change would put the element, with Accept (-> pending) and Drop (remove).
function ghostNodes(sb: StageBox): VNode[] {
  const l = live(); if (!l) return [];
  const out: VNode[] = [];
  for (const r of effective()) {
    if (r.status !== 'proposed') continue;
    const els = l.overrides.elements(r.op === 'insert' ? { target: r.target, state: r.state, stateKey: r.stateKey } : r);
    const el = els[0]; if (!el) continue;
    const b = el.getBoundingClientRect();
    let x = b.left, y = b.top, w = b.width, hh = b.height, label: string;
    if (r.op === 'insert') label = 'proposed: insert ' + r.component + ' here';
    else {
      const c = r.css;
      const t = c.translate ? parseTranslate(c.translate) : [parseFloat(c.left || '') || 0, parseFloat(c.top || '') || 0];
      x += (t[0] || 0) * sb.k; y += (t[1] || 0) * sb.k;
      if (/px$/.test(c.width || '')) w = parseFloat(c.width || '') * sb.k;
      if (/px$/.test(c.height || '')) hh = parseFloat(c.height || '') * sb.k;
      const keys = Object.keys(c);
      label = 'proposed: ' + keys.join(', ') + (typeof r.text === 'string' ? (keys.length ? ', ' : '') + 'text "' + r.text.slice(0, 30) + '"' : '');
    }
    const src = r.source && r.source['concept'] !== undefined ? ' (concept ' + String(r.source['concept']) + ')' : '';
    out.push(box({ left: r2(x), top: r2(y), width: r2(w), height: r2(hh) }, 'ghost', label + src));
    out.push(h('div', { class: 'gact', style: 'left:' + r2(x) + 'px;top:' + r2(y + hh + 2) + 'px' },
      h('button', { 'data-g': 'accept', 'data-id': r.id }, 'Accept'), h('button', { 'data-g': 'drop', 'data-id': r.id }, 'Drop')));
  }
  return out;
}

// ---------------------------------------------------------------- tick
/** Hooks to the input and the service. */
export const viewHooks = { onDrag: (): boolean => !!O.dragFn };
/** The work loop: one pass of scan and drawing. With everything off it only hides the panel. */
export function tick(): void {
  O.tickId++;
  if (!anyOn() || O.ui.hidden) { renderPanel(); return; }
  const sb = stageBox();
  const key = stateKey();
  const now = Date.now();
  // Embedded, the application sends { tux: "reload", what } on a change (its pulse): no poll. A
  // top-level page reads again every 5 s while the mode is on.
  if (svc && !EMBED && O.ui.comments && now - svc.lastPoll > POLL_MS) pollFeedback();
  if (svc && !EMBED && O.ui.edit && !O.dragFn && now - svc.lastOvrPoll > POLL_MS) void loadOverrides();
  if ((O.dirty && now - O.lastScan > SCAN_MS) || !O.scan || O.scan.key !== key || O.scan.wantAi !== O.ui.ai) {
    O.scan = doScan(); O.scan.wantAi = O.ui.ai; O.lastScan = now; O.dirty = false;
  }
  const scan = O.scan;
  gridLayer.set(sb && O.ui.grid && GRID ? gridNodes(sb) : []);
  const boxes: VNode[] = [];
  if (sb && O.ui.ai) {
    for (const a of scan.ai) {
      if (a.prov.value === 'ai-accepted' && !O.ui.aiAccepted) continue;
      if (!a.el.isConnected) continue;
      const r = a.el.getBoundingClientRect();
      if (!visibleIn(r, sb)) continue;
      boxes.push(box(r, a.prov.value, r.width > 36 ? (AI_LABEL[a.prov.value] || a.prov.value) + (a.prov.rule.standsFor ? ': ' + a.prov.rule.standsFor : '') : ''));
    }
  }
  let tipNodes: Child[] | null = null;
  if (sb && picks() && O.hoverPath && !O.dragFn) {
    const he = resolve(O.hoverPath);
    if (he) {
      boxes.push(box(he.getBoundingClientRect(), '', ''));
      const d = idInfo(he); const rc = designRect(he, sb);
      tipNodes = [h('b', null, d.id), d.index ? ' (' + d.index + '/' + d.count + ')' : '', '\u00a0' + rc[0] + ', ' + rc[1] + ', ' + rc[2] + ' x ' + rc[3]];
      const tx = Math.min(O.pointer.x + 14 * O.uik, innerWidth - 370 * O.uik), ty = O.pointer.y + 18 * O.uik > innerHeight - 30 * O.uik ? O.pointer.y - 28 * O.uik : O.pointer.y + 18 * O.uik;
      tip.style.left = Math.max(0, tx) + 'px'; tip.style.top = ty + 'px';
    }
  }
  if (tipNodes) { tipLayer.set(tipNodes); tip.style.display = ''; } else tip.style.display = 'none';
  const pe = pinnedEl();
  if (sb && pe && !O.ui.edit) boxes.push(box(pe.getBoundingClientRect(), 'pin', 'pinned'));
  layer.set(boxes);
  editLayer.set(sb && pe && O.ui.edit ? editNodes(sb, pe) : []);
  ghostLayer.set(sb && O.ui.edit ? ghostNodes(sb) : []);
  if (concept) placeConcept(sb);
  // markers
  const marks: VNode[] = [];
  if (sb && O.ui.comments) {
    for (const c of allComments()) {
      if (c['stateKey'] !== key) continue;
      const el = commentEl(c);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (!visibleIn(r, sb)) continue;
      marks.push(h('div', { class: 'mk ' + (c['status'] === 'done' ? 'done' : ''), style: 'left:' + Math.max(r.left, 10) + 'px;top:' + Math.max(r.top, 10) + 'px' }, String(cNum(c))));
    }
  }
  markLayer.set(marks);
  renderPanel();
}
/** Clear the drawing (all modes off). */
export function clearLayers(): void {
  layer.clear(); markLayer.clear(); gridLayer.clear(); editLayer.clear(); ghostLayer.clear();
  tip.style.display = 'none';
}

// ---------------------------------------------------------------- launcher
export function renderLauncher(): void {
  const u = O.ui;
  launchLayer.set([h('div', { class: 'grip', title: 'Drag' }),
    h('button', { 'data-k': 'inspect', class: u.inspect ? 'on' : '', title: 'Inspect (Alt+Shift+I)' }, 'Inspect'),
    h('button', { 'data-k': 'comments', class: 'c ' + (u.comments ? 'on' : ''), title: 'Comments (Alt+Shift+C)' }, 'Comments'),
    h('button', { 'data-k': 'ai', class: 'a ' + (u.ai ? 'on' : ''), title: 'AI content (Alt+Shift+A)' }, 'AI'),
    GRID ? h('button', { 'data-k': 'grid', class: u.grid ? 'on' : '', title: 'Grid (Alt+Shift+G)' }, 'Grid') : null,
    h('button', { 'data-k': 'edit', class: 'e ' + (u.edit ? 'on' : ''), title: 'Edit (Alt+Shift+E)' }, 'Edit'),
    h('button', { 'data-k': 'open', class: u.open ? 'on' : '', title: 'Panel (Alt+Shift+P)' }, '\u2630')]);
  placeLauncher();
}

// ---------------------------------------------------------------- panel
function kv(rows: ([string, Child | Child[], string?] | null)[]): VNode {
  const kids: VNode[] = [];
  for (const r of rows) { if (!r) continue; kids.push(h('div', null, r[0]), h('div', r[2] ? { class: r[2] } : null, r[1])); }
  return h('div', { class: 'kv' }, kids);
}
const PROV_VALUES = ['game', 'authored', 'ai-placeholder', 'ai-accepted', 'unknown'];
export function provTarget(el: Element, prov: ReturnType<typeof provOf>): { match: string } | { selector: string | null } {
  if (prov && prov.rule) return prov.rule.match ? { match: prov.rule.match } : { selector: prov.rule.selector };
  const hit = lookupId(el);
  return { selector: hit && !/\[\*\]/.test(hit.entry.id) ? hit.entry.selector : autoPath(el) };
}
function editSection(el: Element): Child[] {
  const info = selRecordInfo(); if (!info) return [];
  const rec: OverrideRecord | { css: OverrideRecord['css']; note?: string; status?: string; offToken?: boolean } = info.record || { css: {} };
  const cs = getComputedStyle(el);
  const f = (name: string, label: string, val: string | undefined, ph: string | undefined): Child[] =>
    [h('div', null, label), h('input', { 'data-e': name, value: val || '', placeholder: ph || '' })];
  const out: Child[] = [];
  const comp = info.record && info.record.op === 'insert' ? info.record.component : '';
  out.push(h('div', { class: 'sec' }, info.inserted ? 'Inserted component ' + comp : 'Edit (override request)'));
  const t = info.target;
  out.push(h('div', { class: 'muted' }, (info.inserted ? 'Parent' : 'Target') + ': ', h('span', { class: 'id' }, t.id ? t.id + (t.index ? ' #' + t.index : '') : shortPath(t.path)),
    info.record ? ' - record ' + info.id + (rec.status && rec.status !== 'pending' ? ' (' + rec.status + ')' : '') : ' - no record yet'));
  if (rec.offToken) out.push(h('div', { class: 'off' }, 'A value is not a token of the project (off-token).'));
  const tokFor = (group: 'color' | 'fontSize' | 'radius', field: string, cur: string | undefined): VNode | null => {
    // Token choices first: color swatches, or a list of sizes / radii.
    const list = TOKENS ? TOKENS[group] : [];
    if (!list.length) return null;
    const curName = tokenOf(group, cur);
    if (group === 'color') return h('div', { class: 'sw' }, list.map(tk => h('button', { class: 'tk' + (tk.name === curName ? ' on' : ''), 'data-tk': field, 'data-v': tk.value, title: tk.name + ' ' + tk.value },
      h('i', { style: 'background:' + tk.value }), tk.name)));
    return h('select', { 'data-e': field + 'T' }, h('option', { value: '' }, curName || 'token...'),
      list.map(tk => h('option', { value: tk.value, selected: tk.name === curName }, tk.name + ' - ' + tk.value)));
  };
  const ft = (name: string, label: string, group: 'color' | 'fontSize' | 'radius', val: string | undefined, ph: string): Child[] => {
    const tk = tokFor(group, name, val || ph);
    return tk ? [h('div', null, label), h('div', null, tk, h('input', { 'data-e': name, value: val || '', placeholder: (ph || '') + ' (free value)' }))] : f(name, label, val, ph);
  };
  let textRows: Child[] = [];
  if (info.inserted) {
    const text = info.record && info.record.op === 'insert' ? info.record.text || {} : {};
    for (const p of textProps(info)) textRows = textRows.concat(f('tp:' + p.name, p.name, typeof text[p.name] === 'string' ? text[p.name] : '', ownText(p.node).slice(0, 60)));
  } else {
    const tx = info.record && info.record.op !== 'insert' && typeof info.record.text === 'string' ? info.record.text : '';
    textRows = f('txt', 'text', tx, ownText(el).slice(0, 60) || 'double-click the element');
  }
  const c = rec.css;
  const moveText = c.translate || (c.left !== undefined ? 'left ' + c.left + ', top ' + (c.top || '0px') : '');
  const scope = O.ui.scope;
  out.push(h('div', { class: 'eg' },
    info.inserted ? null : [h('div', null, 'scope'), h('select', { 'data-e': 'scope' },
      h('option', { value: 'auto', selected: scope === 'auto' }, 'auto (' + (info.scope.state ? 'this state' : 'all states') + ')'),
      h('option', { value: 'state', selected: scope === 'state' }, 'this state only'),
      h('option', { value: 'all', selected: scope === 'all' }, 'all states'))],
    h('div', null, 'move'), h('div', { class: 'muted' }, moveText || 'drag, arrows (Shift = ' + (GRID ? GRID.step : 8) + ' px)'),
    h('div', null, 'size'), h('div', { class: 'muted' }, (c.width || '-') + ' x ' + (c.height || '-') + ' (handles)'),
    textRows,
    ft('color', 'color', 'color', c.color, cs.color),
    ft('bg', 'background', 'color', c['background-color'], cs.backgroundColor),
    ft('fs', 'font size', 'fontSize', c['font-size'], cs.fontSize),
    f('op', 'opacity', c.opacity, cs.opacity),
    ft('rad', 'radius', 'radius', c['border-radius'], cs.borderRadius),
    h('div', null, 'hidden'), h('label', null, h('input', { type: 'checkbox', 'data-e': 'hid', checked: c.visibility === 'hidden' }), ' hide (keeps its place)')));
  out.push(h('textarea', { 'data-e': 'note', placeholder: 'Note for the source change' }, rec.note || ''));
  out.push(h('div', { class: 'row' }, h('button', { class: 'btn', 'data-a': 'ovr-remove' }, 'Remove override'), h('button', { class: 'btn', 'data-a': 'undo' }, 'Undo'), h('button', { class: 'btn', 'data-a': 'redo' }, 'Redo'),
    h('span', { class: 'muted' }, effective().length + ' record(s)' + (svc ? (queued() ? ', ' + queued() + ' not sent' : ', on the server') : ', in this browser'))));
  return out;
}
export function renderPanel(): void {
  const vis = panelVisible();
  if (panel.style.display !== (vis ? '' : 'none')) { panel.style.display = vis ? '' : 'none'; O.panelDirty = true; }
  if (!vis) return;
  if (EMBED) { renderEmbedPanel(); return; }
  const key = stateKey();
  const out: Child[] = [];
  const err = errorText();
  if (err) out.push(h('div', { class: 'err' }, err));
  const scan = O.scan;
  // coverage + counters
  if (scan && anyOn()) {
    out.push(h('div', { class: 'muted' }, 'State ', h('span', { class: 'id' }, key)));
    out.push(h('div', null, 'Coverage: ', h('b', null, String(scan.cov.mapped)), ' / ' + scan.cov.total + ' interactive elements have a mapped ID (' + (scan.cov.total - scan.cov.mapped) + ' automatic)'));
  } else out.push(h('div', { class: 'muted' }, 'Turn on a mode. Hotkeys: Alt+Shift+I / C / A / G / E / P, Alt+Shift+H hides all.'));
  if (LATE) out.push(h('div', { class: 'muted' }, 'Overlay loaded after the page scripts: a page key handler can see keys before Inspect does.'));
  const pe = pinnedEl();
  if (O.ui.edit && !pe) out.push(h('div', { class: 'sec' }, 'Edit'), h('div', { class: 'muted' }, 'Click selects (the nearest element with an ID; Alt+click = the exact node). Drag moves (Alt = no snap), handles resize, double-click edits the text, arrows nudge, Ctrl+Z / Ctrl+Y.'));

  // inspect details
  const target = pe || (picks() && O.hoverPath ? resolve(O.hoverPath) : null);
  if (target) {
    const d = describe(target);
    if (d) {
      const pv: Child[] = d.prov ? [h('span', { class: 'tag ' + d.prov.value }, d.prov.value), ' ' + (d.prov.rule.standsFor || ''),
        d.prov.rule.hint ? h('div', { class: 'muted' }, d.prov.rule.hint) : null, d.prov.url ? h('div', { class: 'muted' }, d.prov.url) : null] : [h('span', { class: 'muted' }, 'not listed')];
      out.push(h('div', { class: 'sec' }, pe ? (O.ui.edit ? 'Selected element' : 'Pinned element') : 'Element under pointer'), kv([
        ['ID', d.info.id + (d.info.index ? '  (' + d.info.index + ' of ' + d.info.count + ')' : ''), 'id'],
        ['source', d.info.source === 'map' ? 'map (' + d.info.screen + ')' : 'automatic path'],
        ['component', d.info.component || '-'],
        ['tag', d.tag + (d.text ? '  "' + d.text + '"' : '')],
        ['rect', d.rect[0] + ', ' + d.rect[1] + ', ' + d.rect[2] + ' x ' + d.rect[3]],
        GRID ? ['grid', d.grid] : null,
        ['font', d.font], ['color', d.color], ['background', d.background], ['radius', d.radius], ['opacity', d.opacity],
        ['provenance', pv],
      ]));
      out.push(h('div', { class: 'row' }, h('button', { class: 'btn', 'data-a': 'copy-id' }, 'Copy ID'), h('button', { class: 'btn', 'data-a': 'copy-sel' }, 'Copy selector'),
        pe ? h('button', { class: 'btn', 'data-a': 'unpin' }, O.ui.edit ? 'Deselect' : 'Unpin') : h('span', { class: 'muted' }, 'click = pin, arrows = parent / child, Esc = leave')));
      if (O.ui.edit && pe) out.push(...editSection(target));
      if (O.ui.ai && svc && pe) {
        const pt = provTarget(target, d.prov);
        out.push(h('div', { class: 'sec' }, 'Set provenance'), h('div', { class: 'muted' }, 'match' in pt ? 'asset ' + pt.match : 'selector ' + pt.selector),
          h('div', { class: 'row' }, h('select', { 'data-f': 'prov' }, PROV_VALUES.map(v => h('option', { selected: !!d.prov && d.prov.value === v }, v))),
            h('button', { class: 'btn', 'data-a': 'prov-save' }, 'Save')), h('input', { 'data-f': 'provnote', placeholder: 'Note (why)' }),
          !O.author ? h('input', { 'data-f': 'author', placeholder: 'Your name (asked once)' }) : null);
      }
      if (O.ui.comments && pe) {
        out.push(h('div', { class: 'sec' }, 'New comment'));
        if (!O.author) out.push(h('input', { 'data-f': 'author', placeholder: 'Your name (asked once)' }));
        out.push(h('textarea', { 'data-f': 'text', placeholder: 'Comment on this element' }), h('div', { class: 'row' }, h('button', { class: 'btn', 'data-a': 'add' }, 'Add comment')));
      }
    }
  } else if (O.ui.inspect) out.push(h('div', { class: 'sec' }, 'Inspect'), h('div', { class: 'muted' }, 'Point at the screen. Click pins. Esc leaves.'));

  // AI content
  if (O.ui.ai && scan) {
    const c = scan.counts;
    out.push(h('div', { class: 'sec' }, 'AI content'), h('div', { class: 'cnt' }, ['ai-placeholder', 'unknown', 'ai-accepted', 'authored', 'game'].map(v =>
      h('span', null, h('span', { class: 'tag ' + v }, v), ' ' + (c[v] || 0)))),
      h('label', null, h('input', { type: 'checkbox', 'data-a': 'aiacc', checked: O.ui.aiAccepted }), ' show ai-accepted'));
    if (svc) out.push(h('div', { class: 'muted' }, 'Click an entry to pin its next element, then set its provenance.'));
    const groups: ScanGroup[] = []; const byRule = new Map<ScanGroup['rule'], ScanGroup>();
    for (const a of scan.ai) {
      if (a.prov.value === 'ai-accepted' && !O.ui.aiAccepted) continue;
      let g = byRule.get(a.prov.rule);
      if (!g) { g = { rule: a.prov.rule, value: a.prov.value, n: 0 }; byRule.set(a.prov.rule, g); groups.push(g); }
      g.n++;
    }
    groups.sort((a, b) => (a.value === 'ai-placeholder' ? 0 : 1) - (b.value === 'ai-placeholder' ? 0 : 1));
    if (groups.length) out.push(...groups.map((g, i) => h('div', { class: 'ai', 'data-ai': i }, h('span', { class: 'tag ' + g.value }, g.value === 'ai-placeholder' ? 'AI' : g.value),
      h('span', null, (g.rule.standsFor || g.rule.selector || g.rule.match || '') + ' ', h('span', { class: 'muted' }, 'x' + g.n + ' - ' + (g.rule.selector || g.rule.match || ''))))));
    else out.push(h('div', { class: 'muted' }, 'Nothing listed on this screen.'));
    scan.groups = groups;
  }

  // comments
  if (O.ui.comments) {
    const comments = allComments();
    out.push(h('div', { class: 'sec' }, 'Comments (' + comments.length + ')' + (svc ? ' - shared on the server' : '')),
      h('div', { class: 'row' }, h('button', { class: 'btn', 'data-a': 'export' }, 'Export'), h('button', { class: 'btn', 'data-a': 'import' }, 'Import'),
        O.author ? h('span', { class: 'muted' }, 'as ' + O.author + ' ', h('button', { 'data-a': 'rename' }, 'change')) : null));
    const byState = new Map<string, Comment[]>();
    for (const cm of comments) { const sk = cStr(cm, 'stateKey'); const l = byState.get(sk); if (l) l.push(cm); else byState.set(sk, [cm]); }
    const keys = Array.from(byState.keys()).sort((a, b) => (a === key ? -1 : 0) - (b === key ? -1 : 0) || (a < b ? -1 : 1));
    for (const sk of keys) {
      out.push(h('div', { class: 'grp' }, sk + (sk === key ? ' (on screen)' : '')));
      for (const cm of byState.get(sk) || []) {
        const ref = cStr(cm, 'uid') || String(cNum(cm));
        const done = cm['status'] === 'done';
        out.push(h('div', { class: 'cm ' + (done ? 'done' : ''), 'data-n': ref }, h('span', { class: 'n' }, String(cNum(cm))), h('span', { class: 'id' }, cStr(cm, 'elementId')),
          h('div', { class: 'tx' }, cStr(cm, 'text')),
          h('div', { class: 'sm' }, cStr(cm, 'author') + ' ' + cStr(cm, 'createdAt').slice(0, 16).replace('T', ' ') + (cm['pending'] ? ' (not sent yet)' : '') + ' ',
            h('button', { 'data-a': 'status', 'data-n': ref }, done ? 'reopen' : 'done'), h('button', { 'data-a': 'show', 'data-n': ref }, 'show'), h('button', { 'data-a': 'del', 'data-n': ref }, 'delete'))));
      }
    }
  }
  const head = h('div', { class: 'ph' }, h('span', { class: 't' }, PROJECT.title || PROJECT.id || 'tux'), h('button', { 'data-a': 'close', title: 'Close panel' }, 'x'));
  setPanel([head, h('div', { class: 'pb' }, out)]);
}
// The Edit property box of embed mode: the record fields of the selected element, nothing else.
function renderEmbedPanel(): void {
  const el = pinnedEl(); if (!el) return;
  const d = idInfo(el);
  const err = errorText();
  const body: Child[] = [err ? h('div', { class: 'err' }, err) : null, ...editSection(el)];
  const head = h('div', { class: 'ph' }, h('span', { class: 't' }, 'Edit ', h('span', { class: 'id' }, d.id)), h('button', { 'data-a': 'unpin', title: 'Deselect (Esc)' }, 'x'));
  setPanel([head, h('div', { class: 'pb' }, body)]);
}
let lastPanel = '';
function setPanel(nodes: Child[]): void {
  const s = sig(nodes);
  if (s === lastPanel && !O.panelDirty) { if (EMBED && !O.embedPos) placePanel(pinnedEl()); return; }
  O.panelDirty = false;
  // Keep what the user is typing when the panel redraws.
  const q = <T extends Element>(sel: string): T | null => panel.querySelector<T>(sel);
  const ta = q<HTMLTextAreaElement>('textarea[data-f="text"]'), au = q<HTMLInputElement>('input[data-f="author"]'), pn = q<HTMLInputElement>('input[data-f="provnote"]');
  const act = (root as ShadowRoot).activeElement as (HTMLInputElement | null) | undefined;
  const keep = { text: ta ? ta.value : '', author: au ? au.value : '', provnote: pn ? pn.value : '',
    focus: act ? act.getAttribute('data-f') : null, efocus: act ? act.getAttribute('data-e') : null, evalue: act && typeof act.value === 'string' ? act.value : null };
  const sc0 = q<HTMLElement>('.pb'); const top = sc0 ? sc0.scrollTop : 0;
  render(panel, nodes);
  lastPanel = s;
  const ta2 = q<HTMLTextAreaElement>('textarea[data-f="text"]'), au2 = q<HTMLInputElement>('input[data-f="author"]'), pn2 = q<HTMLInputElement>('input[data-f="provnote"]');
  if (ta2) ta2.value = keep.text;
  if (au2) au2.value = keep.author;
  if (pn2) pn2.value = keep.provnote;
  if (keep.focus) { const f = q<HTMLElement>('[data-f="' + cssAttr(keep.focus) + '"]'); if (f) f.focus(); }
  if (keep.efocus) {
    const ef = q<HTMLInputElement>('[data-e="' + cssAttr(keep.efocus) + '"]');
    if (ef) { if (keep.evalue !== null && ef.type !== 'checkbox' && ef.localName !== 'select') ef.value = keep.evalue; ef.focus(); }
  }
  const sc = q<HTMLElement>('.pb'); if (sc) sc.scrollTop = top;
  placePanel(pinnedEl());
}
function cssAttr(v: string): string { return v.replace(/["\\]/g, '\\$&'); }
/** Render the panel again on the next tick. */
export function invalidatePanel(): void { O.panelDirty = true; lastPanel = ''; }
export { findRecord, CFG, root };
