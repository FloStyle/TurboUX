// tux overlay: inspect, comments, "AI content" view, grid and Edit mode for a mockup page.
//
// Inject it right after <script id="tux-config"> and <script id="tux-live"> (the live bridge),
// early in <head>, before the page scripts: the input guards are window capture listeners, and
// the browser calls those in the order of registration.
//
// Contract with the page:
// - With all modes off, the overlay only shows a small launcher. It adds no observer, no timer,
//   and no listener that calls preventDefault, except for its own hotkeys and for events that
//   start inside its own UI. In service mode it reads the override records once.
// - The overlay adds no element inside the stage. Override records change the page only through
//   the live bridge (one style element, text patches and inline values).
// - All rectangles are design pixels relative to the stage. The scale is measured from the stage
//   box, so the overlay does not depend on how the page scales the stage.
// - Messages from the application come through the bridge (origin checked there) or through
//   __tuxOverlay.live; both go through parseMessage: a malformed message is dropped.

import '../api';
import { O, SERVICE, TICK_MS, live, post, save, clone } from './ctx';
import { autoPath, elementOf, idInfo, query, stageEl } from './page';
import { describe, tokenOf } from './facts';
import { effective, loadOverrides, pushOverrides, queued, redo, reloadOverrides, undo } from './store';
import { applyPatch, editHooks, endTextEdit, onEditField, removeSelectionRecord } from './edit';
import { allComments, errorText, feedbackDoc, loadProvenance, mergeComments, pendingCount, pollFeedback, setAuthor } from './comments';
import { concept, featureHooks, insertComponent, setConcept, showConcept, postTree, stopTree, treeHeld, treeNodes, watchTree } from './features';
import { actionHooks, elementFacts, pinPath, postSelected } from './actions';
import { addInput, inputHooks, installGamepadGate, onHotkey, onKey, removeInput } from './input';
import { anyOn, clearLayers, doScan, invalidatePanel, panelVisible, picks, pinnedEl, renderLauncher, tick } from './view';
import { fileInput, host, launch, panel, placePanel, stopToast, tip, toast } from './ui';
import { svc, svcHooks } from './service';
import { MODES, type Mode, type OverlayMessage, parseMessage } from '../messages';
import { EMBED } from './ctx';

(function main(): void {
  if (window.__tuxOverlay) return;

  function isMode(n: string): n is Mode { return (MODES as readonly string[]).indexOf(n) >= 0; }
  function setMode(name: string, val?: boolean): void {
    if (!isMode(name)) return;
    O.ui[name] = val === undefined ? !O.ui[name] : !!val;
    if (picks()) installGamepadGate();
    if (!picks()) { O.hoverPath = null; tip.style.display = 'none'; }
    if (name === 'edit' && !O.ui.edit) endTextEdit(false);
    if (O.ui[name] && name !== 'grid') O.ui.open = true;
    if (O.ui[name] && SERVICE) { if (name === 'comments') pollFeedback(); if (name === 'ai') void loadProvenance(); if (name === 'edit') void loadOverrides(); }
    if (name === 'edit' && O.ui.edit && !live()) toast('Edit mode needs the live bridge (build with tux build)');
    save('ui', O.ui);
    sync();
  }
  const markDirty = (): void => { O.dirty = true; };
  const onResize = (): void => { renderLauncher(); placePanel(pinnedEl()); O.dirty = true; };
  // Start or stop the work loop. With everything off nothing runs.
  function sync(): void {
    renderLauncher();
    const on = anyOn() && !O.ui.hidden;
    if (on && !O.timer) {
      O.timer = window.setInterval(tick, TICK_MS);
      const st = stageEl();
      if (st && typeof MutationObserver === 'function') {
        O.observer = new MutationObserver(markDirty);
        O.observer.observe(st, { childList: true, subtree: true, attributes: true, characterData: true });
      }
      window.addEventListener('scroll', markDirty, true);
      window.addEventListener('resize', onResize);
    } else if (!on && O.timer) stopLoop();
    if (!on) clearLayers();
    showConcept(!!concept && !O.ui.hidden);
    panel.style.display = panelVisible() ? '' : 'none';
    launch.style.display = O.ui.hidden || EMBED ? 'none' : '';
    O.dirty = true; invalidatePanel();
    tick();
  }
  function stopLoop(): void {
    if (O.timer) { clearInterval(O.timer); O.timer = 0; }
    if (O.observer) { O.observer.disconnect(); O.observer = null; }
    window.removeEventListener('scroll', markDirty, true);
    window.removeEventListener('resize', onResize);
  }
  function setLayout(scale: number): void {
    if (!(scale > 0) || !Number.isFinite(scale)) return;
    O.uik = Math.round(Math.min(8, Math.max(0.25, 1 / scale)) * 10000) / 10000;
    host.style.setProperty('--u', String(O.uik));
    invalidatePanel(); O.dirty = true;
    if (O.timer) tick();
  }

  // ---------------------------------------------------------------- messages of the application
  function onLive(m: OverlayMessage): void {
    switch (m.tux) {
      case 'mode':
        for (const k of MODES) { const v = m[k]; if (typeof v === 'boolean' && O.ui[k] !== v) setMode(k, v); }
        if (typeof m.panel === 'boolean') { O.ui.open = m.panel; save('ui', O.ui); sync(); }
        return;
      case 'layout': setLayout(m.scale); return;
      case 'select': {
        O.tickId++;
        const el = elementOf(m.id || '', m.index);
        if (!el) { post({ tux: 'selected', element: null, id: m.id, error: 'not on screen' }); return; }
        try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch { /* old browser */ }
        pinPath(autoPath(el)); postSelected();
        return;
      }
      case 'reload':
        // The pulse of the application (9.10): an embedded page reads only when told.
        if (m.what === 'overrides') reloadOverrides();
        else if (m.what === 'feedback') pollFeedback();
        else void loadProvenance();
        return;
      case 'insert': insertComponent(m.component, m.at); return;
      case 'concept': setConcept(m); return;
      case 'user': {
        // The name of the application user (9.10): the author of comments and override records.
        const name = m.name.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 80);
        if (name) { setAuthor(name, true); invalidatePanel(); O.dirty = true; }
        return;
      }
      case 'tree':
        if (typeof m.watch === 'boolean') watchTree(m.watch);
        postTree(true);
        return;
    }
  }
  /** Parse and handle a message (from the bridge, or from a test). A malformed one is dropped. */
  function live0(data: unknown): void {
    const m = parseMessage(data);
    if (m && m.tux !== 'enter') onLive(m);
  }

  // ---------------------------------------------------------------- wiring
  editHooks.postSelected = postSelected;
  editHooks.pinnedEl = pinnedEl;
  editHooks.pinPath = pinPath;
  editHooks.tick = tick;
  featureHooks.sync = sync;
  featureHooks.pinPath = pinPath;
  featureHooks.postSelected = postSelected;
  actionHooks.sync = sync;
  actionHooks.tick = tick;
  inputHooks.setMode = setMode;
  inputHooks.sync = sync;
  svcHooks.changed = invalidatePanel;

  // Fields of the Edit property box: one change = one write.
  panel.addEventListener('change', e => {
    const p = e.composedPath ? e.composedPath()[0] : e.target;
    if (!(p instanceof Element)) return;
    const name = p.getAttribute('data-e');
    if (name) { const f = p as HTMLInputElement; onEditField(name, String(f.value), !!f.checked); }
  });
  fileInput.addEventListener('change', () => {
    const f = fileInput.files && fileInput.files[0]; if (!f) return;
    if (f.size > 8 * 1024 * 1024) { toast('Import failed: the file is larger than 8 MB'); fileInput.value = ''; return; }
    const rd = new FileReader();
    rd.onload = () => {
      try { const n = mergeComments(JSON.parse(String(rd.result)) as unknown); toast(n + ' comment(s) imported'); } catch (e: unknown) { toast('Import failed: ' + (e instanceof Error ? e.message : String(e))); }
      fileInput.value = ''; invalidatePanel(); tick();
    };
    rd.readAsText(f);
  });

  // The live bridge has the first key listener of the page (it runs before the page scripts): it
  // gives the hotkeys and the other keys to the overlay from there. Without it, own listeners.
  const l0 = live();
  O.keysByBridge = !!(l0 && typeof l0.keys === 'function' && l0.keys({ hotkey: onHotkey, key: onKey }));
  addInput(!O.keysByBridge);

  // pagehide: release the work loop, the tree watch and the listeners; a page restored from the
  // back-forward cache starts them again.
  let treeWasOn = false;
  const onHide = (): void => {
    stopLoop(); treeWasOn = stopTree(); stopToast();
    removeInput(!O.keysByBridge);
    window.addEventListener('pageshow', onShow);
  };
  const onShow = (ev: Event): void => {
    if (!(ev as PageTransitionEvent).persisted) return;
    window.removeEventListener('pageshow', onShow);
    addInput(!O.keysByBridge);
    if (treeWasOn) watchTree(true);
    sync();
  };
  window.addEventListener('pagehide', onHide);

  function start(): void {
    (document.documentElement || document.body).appendChild(host);
    if (picks()) installGamepadGate();
    pushOverrides(true);
    // Service (live-contract.md 10.1): the page can come from a cached build, so the records and the
    // provenance in the config are only a first paint hint. The service read is the truth: it
    // replaces them. One read each at load, no timer. Comments are read at load too.
    if (svc) { void loadOverrides(); void loadProvenance(); pollFeedback(); }
    sync();
    placePanel(pinnedEl());
    const l = live();
    if (l) for (const m of l.takeQueue()) live0(m);
  }

  window.__tuxOverlay = {
    version: 3,
    state: () => clone(O.ui),
    set: setMode,
    setMode,
    comments: () => allComments().slice(),
    describe: (sel: unknown) => { const el = query(String(sel)); return el ? describe(el) : null; },
    idOf: (sel: unknown) => { const el = query(String(sel)); return el ? idInfo(el) : null; },
    scan: () => { O.tickId++; return doScan(); },
    pin: (sel: unknown) => { const el = query(String(sel)); pinPath(el ? autoPath(el) : null); if (el) postSelected(); },
    select: (id: unknown, index?: unknown) => live0({ tux: 'select', id: id === null || id === undefined ? null : String(id), index: typeof index === 'number' ? index : undefined }),
    selected: () => { const el = pinnedEl(); return el ? elementFacts(el) : null; },
    importFeedback: mergeComments,
    exportFeedback: feedbackDoc,
    overrides: () => effective(),
    change: applyPatch,
    removeOverride: removeSelectionRecord,
    undo,
    redo,
    pending: () => ({ comments: pendingCount(), overrides: queued(), error: errorText() }),
    uiScale: () => O.uik,
    insert: (component: unknown, at?: unknown) => {
      const ok = Array.isArray(at) && at.length === 2 && Number.isFinite(at[0]) && Number.isFinite(at[1]);
      return insertComponent(String(component || ''), ok ? [Number(at[0]), Number(at[1])] : null);
    },
    tree: treeNodes,
    concept: () => (concept ? clone(concept) : null),
    author: () => O.author,
    tokenOf,
    live: live0,
    stats: () => ({ timers: (O.timer ? 1 : 0) + treeHeld(), observers: O.observer ? 1 : 0 }),
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
