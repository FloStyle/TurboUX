// tux live bridge: runs a built page as a live screen inside the TurboUX application.
//
// The build injects it in <head> right after <script id="tux-config"> (live-contract.md 6.1).
// URL parameters: tux-state=<state id> (enter this state after the page is ready, real time) and
// tux-embed=1 (hide the page chrome and the overlay launcher).
//
// Inert by default: in a top-level page with no tux-state parameter, the bridge registers no
// timer and no observer. It registers one key listener (window, capture) that reacts only to the
// overlay hotkeys and, while the overlay asks for keys (Inspect, Edit), passes keys to the
// overlay. The exception is a project with active override records: then a stage observer keeps
// the text patches, the inline values and the inserted nodes applied (and a 250 ms key check for
// state-scoped records).
//
// Messages (live-contract.md 6.2, 9; types in messages.ts). Only a message from the parent window
// with the same origin is read, and only when parseMessage accepts it; the bridge posts only to
// that origin. On pagehide the bridge releases its timers, observers and listeners; a page that
// comes back from the back-forward cache starts them again.

import '../api';
import { CAN_POST, CFG, EMBED, ENTER, FRAMED, ORIGIN, RAW, STAGE_SEL, held, listen, post, releaseAll, repeat, stageEl, unlisten } from './env';
import { S, current, enter, enterInPlace, findScreen, findState, screenFor, screenNow, stateKey, track, waitReady } from './screens';
import { OVR, applyPage, applyStyle, inlineCount, resetWriter, rulesOf, setOverrides, targets, valid, watch, writerStats } from './overrides';
import { COMPONENTS, insertNode, insertStats, insideInserted, propNode } from './inserts';
import { parseMessage, type OverlayMessage, type StageInfo } from '../messages';
import { isActive, recordId, selectorFor, validValue } from '../records';
import type { KeyTarget, LiveApi } from '../api';

(function main(): void {
  if (window.__tuxLive) return;
  // The overlay reads the embed flag from the config object.
  if (RAW && typeof RAW === 'object') (RAW as { embed?: boolean }).embed = EMBED;

  // ---------------------------------------------------------------- keys
  // A page can stop every key in a window capture listener. Window capture listeners run in the
  // order of registration, and the bridge runs in <head> before the page scripts: this listener
  // is always the first one. It takes the hotkeys (Alt+Shift+letter, by physical key) away from
  // the page, and gives every other key to the overlay first while the overlay asks for keys.
  // A key that neither uses reaches the page unchanged.
  const HOTKEYS = new Set(['KeyI', 'KeyC', 'KeyA', 'KeyG', 'KeyE', 'KeyP', 'KeyH', 'KeyX']);
  let keyTarget: KeyTarget | null = null;
  const isHotkey = (e: KeyboardEvent): boolean => {
    if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || !HOTKEYS.has(e.code)) return false;
    // Alt+Shift+X asks the parent application to leave; a top-level page keeps the key.
    return e.code !== 'KeyX' || CAN_POST;
  };
  const onKeyEvent = (ev: Event): void => {
    const e = ev as KeyboardEvent;
    if (isHotkey(e)) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.type !== 'keydown' || e.repeat) return;
      if (e.code === 'KeyX') post({ tux: 'leave' });
      else if (keyTarget) keyTarget.hotkey(e.code);
      return;
    }
    if (keyTarget) keyTarget.key(e);
  };
  const KEY_TYPES = ['keydown', 'keyup', 'keypress'];
  const addKeys = (): void => { for (const t of KEY_TYPES) listen(window, t, onKeyEvent, true); };
  addKeys();

  // ---------------------------------------------------------------- storage of a clean entry
  // A state entry by URL starts from clean page storage, as the golden runner does: the page keeps
  // data (wallet, language) in localStorage, and old data gives a state that the golden set never
  // had. The keys of the tux tools (prefix "tux:") stay.
  if (ENTER) {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k && k.indexOf('tux:') !== 0) localStorage.removeItem(k); }
      sessionStorage.clear();
    } catch { /* storage blocked: enter with what is there */ }
  }

  // ---------------------------------------------------------------- embed mode
  if (EMBED) {
    const chrome = CFG.project.stage.chrome;
    const ok = chrome.hide.filter(s => { try { document.querySelector(s); return !/[{}<]/.test(s); } catch { return false; } });
    const css = chrome.css && !/<|@import|url\(/i.test(chrome.css) ? chrome.css : '';
    const textCss = (ok.length ? ok.join(',') + '{display:none !important}' : '') + css;
    if (textCss) {
      const es = document.createElement('style');
      es.id = 'tux-embed';
      es.textContent = textCss;
      (document.head || document.documentElement).appendChild(es);
    }
  }

  // ---------------------------------------------------------------- messages from the parent
  // Messages for the overlay wait here until it starts; the queue is bounded.
  const QUEUE_MAX = 64;
  let queue: OverlayMessage[] = [];
  const toOverlay = (m: OverlayMessage): void => {
    const o = window.__tuxOverlay as { live?: unknown } | undefined;
    if (o && typeof o.live === 'function') (o.live as (m: unknown) => void)(m);
    else { queue.push(m); if (queue.length > QUEUE_MAX) queue.shift(); }
  };
  const onMessage = (ev: Event): void => {
    const e = ev as MessageEvent;
    if (e.source !== window.parent || e.origin !== ORIGIN) return;
    const m = parseMessage(e.data);
    if (!m) return;
    if (m.tux === 'enter') void enter(m.state, m.reload === undefined ? {} : { reload: m.reload });
    else toOverlay(m);
  };

  // ---------------------------------------------------------------- start
  let trackTimer = 0;
  let started = false;
  const stageInfo = (): StageInfo | null => {
    const s = stageEl(); if (!s) return null;
    const r = s.getBoundingClientRect();
    const dw = CFG.project.stage.designWidth || r.width || 1;
    return { x: Math.round(r.left * 100) / 100, y: Math.round(r.top * 100) / 100, width: Math.round(r.width * 100) / 100, height: Math.round(r.height * 100) / 100,
      scale: Math.round(r.width / dw * 10000) / 10000, window: [innerWidth, innerHeight] };
  };
  const startTracking = (): void => { if (!trackTimer) { watch(true); trackTimer = repeat(track, 250); } };
  // pagehide: the application unloads the frame, or the user leaves. Release everything; a page
  // restored from the back-forward cache starts again. The listener is added only when the bridge
  // holds more than its key listener (an inert page stays inert).
  let hideOn = false;
  const armHide = (): void => { if (!hideOn) { hideOn = true; listen(window, 'pagehide', onHide); } };
  const onHide = (): void => {
    releaseAll();
    resetWriter();
    trackTimer = 0;
    hideOn = false;
    listen(window, 'pageshow', onShow);
  };
  const onShow = (ev: Event): void => {
    if (!(ev as PageTransitionEvent).persisted) return;
    unlisten(window, 'pageshow', onShow);
    addKeys();
    armHide();
    if (FRAMED && started) listen(window, 'message', onMessage);
    if (CAN_POST && started) startTracking();
    if (OVR.records.length) { applyStyle(); applyPage(); watch(!!trackTimer); }
  };
  async function start(): Promise<void> {
    started = true;
    armHide();
    if (FRAMED) listen(window, 'message', onMessage);
    const ready = await waitReady(30000);
    if (CAN_POST) {
      post({ tux: 'ready', project: CFG.project.id, build: CFG.build, ok: ready, embed: EMBED, entering: ENTER, stage: stageInfo() });
      startTracking();
    }
    if (ENTER) post(await enterInPlace(ENTER));
    track();
  }
  setOverrides(CFG.overrides ? CFG.overrides.records : [], CFG.overrides && CFG.overrides.revision !== null ? CFG.overrides.revision : undefined, false);
  const onDom = (): void => { unlisten(document, 'DOMContentLoaded', onDom); if (OVR.records.length) { armHide(); applyStyle(); applyPage(); watch(!!trackTimer); } };
  if (document.readyState === 'loading') listen(document, 'DOMContentLoaded', onDom); else onDom();

  if (CAN_POST || ENTER) void start();

  const api: LiveApi = {
    version: 2,
    framed: FRAMED,
    embed: EMBED,
    post,
    stateKey,
    screenFor: key => { const f = screenFor(key); return { screen: f.screen ? f.screen.id : null, candidates: f.candidates }; },
    screenNow,
    current,
    track,
    // The overlay registers its key functions here (see "keys" above).
    keys: target => { keyTarget = target && typeof target.hotkey === 'function' && typeof target.key === 'function' ? target : null; return true; },
    enter: (id, opts) => enter(String(id), opts),
    entered: () => S.lastEntry,
    findState,
    findScreen,
    stage: stageInfo,
    recordId: (target, state) => recordId(target, state),
    takeQueue: () => { const q = queue; queue = []; return q; },
    stats: () => ({ passes: writerStats.passes, insertsAdded: insertStats.added, ...held(), queued: queue.length, inline: inlineCount() }),
    overrides: {
      list: () => OVR.records.slice(),
      revision: () => OVR.revision,
      set: (records, revision) => {
        // A page without the start path (top level, no tux-state) has no state timer: the
        // overrides start the key check and the pagehide release themselves.
        setOverrides(records, typeof revision === 'number' && Number.isFinite(revision) ? revision : undefined, !!trackTimer);
        if (OVR.records.length && document.readyState !== 'loading') armHide();
      },
      css: records => rulesOf(records === undefined ? OVR.records : records),
      selectorFor: (rec, unscoped, inserts) => selectorFor(valid(rec) || rec, { idMaps: CFG.ids, stage: STAGE_SEL, unscoped: !!unscoped, inserts: !!inserts }),
      validValue,
      elements: rec => targets(rec),
      active: isActive,
      apply: () => { applyStyle(); applyPage(); },
    },
    inserts: {
      components: () => Array.from(COMPONENTS.values()),
      component: id => COMPONENTS.get(id) || null,
      propNode: (root, id, prop) => propNode(root, COMPONENTS.get(id), prop),
      node: id => insertNode(id),
      inside: (el, own) => insideInserted(el, own),
    },
  };
  window.__tuxLive = api;
})();
