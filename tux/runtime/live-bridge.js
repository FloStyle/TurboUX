/* tux live bridge: runs a built page as a live screen inside the TurboUX application.
 *
 * Plain browser JavaScript, generic, no dependency. The build injects it in <head> right after
 * <script id="tux-config"> (SPEC_TURBOUX2 6.1). It reads window.__TUX__:
 *   project.runtime.ready / stateKey   expressions, evaluated in the page global scope
 *   project.stage.chrome               [selector...] or { hide: [selector...], css: "text" } (embed mode)
 *   states, stateDefaults              setup steps for state entry
 *   screens                            [{ id, title, default, states, keys, when? }] for screen tracking
 *   screenOrder                        [screen id...]: the order in which the `when` expressions run
 *   overrides                          { revision, records } (Edit mode records)
 *   components                         [{ id, title, template, props }] (templates for insert records)
 *   tokens                             { color, fontSize, radius, fontFamily: [{ name, value }] } (overlay)
 *
 * URL parameters:
 *   tux-state=<state id>   enter this state after the page is ready (real time, no frozen clock)
 *   tux-embed=1            hide the page chrome and the overlay launcher
 *
 * Inert by default: in a top-level page with no tux-state parameter, the bridge registers no
 * timer and no observer. It registers one key listener (window, capture) that reacts only to the
 * overlay hotkeys and, while the overlay asks for keys (Inspect, Edit), passes keys to the overlay.
 * The exception is a project with active override records: then a stage observer keeps the text
 * patches and the inserted nodes applied (and a 250 ms key check for state-scoped records).
 *
 * Messages (SPEC_TURBOUX2 6.2, 9). Only a message from the parent window with the same origin is
 * read; the bridge posts only to that origin.
 *   in:  { tux: "enter", state, reload? }  { tux: "mode", ... }  { tux: "select", id }  { tux: "reload", what }
 *        { tux: "layout", scale }  { tux: "insert", component, at }  { tux: "concept", url, opacity, blend }
 *        { tux: "user", name }  { tux: "tree", watch? }   (all but "enter" go to the overlay)
 *   out: { tux: "ready" }  { tux: "entered" }  { tux: "state" }  { tux: "selected" }  { tux: "changed" }
 *        { tux: "leave" }
 */
(function () {
  'use strict';
  if (window.__tuxLive) return;

  var TUX = window.__TUX__ || {};
  var PROJECT = TUX.project || {};
  var STAGE = PROJECT.stage || {};
  var STAGE_SEL = STAGE.selector || 'body';
  var RUNTIME = PROJECT.runtime || {};
  var SCREENS = Array.isArray(TUX.screens) ? TUX.screens : [];
  var STATES = Array.isArray(TUX.states) ? TUX.states : [];
  var DEFAULTS = TUX.stateDefaults || { before: [], settleMs: 0 };
  var IDMAPS = Array.isArray(TUX.ids) ? TUX.ids : [];
  // Real timer functions, kept before any later script can replace them.
  var wait = window.setTimeout.bind(window);
  var every = window.setInterval.bind(window);

  function param(name) {
    try { return new URLSearchParams(location.search).get(name); } catch (e) { return null; }
  }
  var FRAMED = (function () { try { return window.parent !== window; } catch (e) { return true; } })();
  var ORIGIN = location.origin;
  var CAN_POST = FRAMED && !!ORIGIN && ORIGIN !== 'null';
  var EMBED = param('tux-embed') === '1';
  var ENTER = param('tux-state');
  TUX.embed = EMBED;

  // ---------------------------------------------------------------- keys
  // A page can stop every key in a window capture listener. Window capture listeners run in the
  // order of registration, and the bridge runs in <head> before the page scripts: this listener
  // is always the first one. It takes the hotkeys (Alt+Shift+letter, by physical key) away from
  // the page, and gives every other key to the overlay first while the overlay asks for keys.
  // A key that neither uses reaches the page unchanged.
  var HOTKEYS = { KeyI: 1, KeyC: 1, KeyA: 1, KeyG: 1, KeyE: 1, KeyP: 1, KeyH: 1, KeyX: 1 };
  var keyTarget = null; // { hotkey(code), key(event) }, set by the overlay
  function hotkey(e) {
    if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || HOTKEYS[e.code] !== 1) return false;
    // Alt+Shift+X asks the parent application to leave; a top-level page keeps the key.
    return e.code !== 'KeyX' || CAN_POST;
  }
  function onKeyEvent(e) {
    if (hotkey(e)) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.type !== 'keydown' || e.repeat) return;
      if (e.code === 'KeyX') post({ tux: 'leave' });
      else if (keyTarget) keyTarget.hotkey(e.code);
      return;
    }
    if (keyTarget) keyTarget.key(e);
  }
  ['keydown', 'keyup', 'keypress'].forEach(function (t) { window.addEventListener(t, onKeyEvent, true); });

  // ---------------------------------------------------------------- helpers
  function gEval(expr) {
    if (!expr) return undefined;
    try { return (0, eval)(String(expr)); } catch (e) { return undefined; }
  }
  function sleep(ms) { return new Promise(function (r) { wait(r, Math.max(0, Number(ms) || 0)); }); }
  function frame() { return new Promise(function (r) { requestAnimationFrame(function () { r(); }); }); }
  function post(msg) {
    if (!CAN_POST) return false;
    try { window.parent.postMessage(msg, ORIGIN); return true; } catch (e) { return false; }
  }
  function stateKey() {
    var k = RUNTIME.stateKey ? gEval(RUNTIME.stateKey) : location.hash;
    return k === undefined || k === null ? null : String(k);
  }
  function findState(id) { for (var i = 0; i < STATES.length; i++) if (STATES[i].id === id) return STATES[i]; return null; }
  function findScreen(id) { for (var i = 0; i < SCREENS.length; i++) if (SCREENS[i].id === id) return SCREENS[i]; return null; }
  function fnv(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ('0000000' + h.toString(16)).slice(-8);
  }
  // Same rule as tux/lib/overrides.mjs recordId.
  function recordId(target, state) {
    var t = target || {};
    var key = t.id ? 'id:' + t.id + (t.index ? '#' + t.index : '') : 'path:' + (t.path || '');
    return 'o-' + fnv(key + '|' + (state || '*'));
  }

  // ---------------------------------------------------------------- storage of a clean entry
  // A state entry by URL starts from clean page storage, as the golden runner does: the page keeps
  // data (wallet, language) in localStorage, and old data gives a state that the golden set never
  // had. The keys of the tux tools (prefix "tux:") stay.
  if (ENTER) {
    try {
      for (var i = localStorage.length - 1; i >= 0; i--) { var k = localStorage.key(i); if (k && k.indexOf('tux:') !== 0) localStorage.removeItem(k); }
      sessionStorage.clear();
    } catch (e) { /* storage blocked: enter with what is there */ }
  }

  // ---------------------------------------------------------------- embed mode
  if (EMBED) {
    var chrome = STAGE.chrome || [];
    var hide = Array.isArray(chrome) ? chrome : (chrome.hide || []);
    var ok = hide.filter(function (s) { try { document.querySelector(s); return typeof s === 'string' && !/[{}<]/.test(s); } catch (e) { return false; } });
    var text = (ok.length ? ok.join(',') + '{display:none !important}' : '') + (typeof chrome.css === 'string' && !/<|@import|url\(/i.test(chrome.css) ? chrome.css : '');
    if (text) {
      var es = document.createElement('style');
      es.id = 'tux-embed';
      es.textContent = text;
      (document.head || document.documentElement).appendChild(es);
    }
  }

  // ---------------------------------------------------------------- screen tracking
  // Screen of a state key: a screen that lists the key, else the screen with the longest key that
  // is a prefix of it (on a "/" boundary). Several screens can share one key: the screen whose
  // default state has the key (its first key) wins, the others are "candidates".
  function screenFor(key) {
    if (key === null || key === undefined) return { screen: null, candidates: [] };
    var best = [], bestLen = -1;
    for (var i = 0; i < SCREENS.length; i++) {
      var keys = SCREENS[i].keys || [];
      for (var j = 0; j < keys.length; j++) {
        var k = keys[j];
        var hit = k === key ? 1e9 : (key.indexOf(k) === 0 && key.charAt(k.length) === '/' ? k.length : -1);
        if (hit < 0) continue;
        if (hit > bestLen) { bestLen = hit; best = [SCREENS[i]]; } else if (hit === bestLen && best.indexOf(SCREENS[i]) < 0) best.push(SCREENS[i]);
      }
    }
    if (!best.length) return { screen: null, candidates: [] };
    var first = best.filter(function (s) { return (s.keys || [])[0] === key; })[0] || best[0];
    return { screen: first, candidates: best.map(function (s) { return s.id; }) };
  }

  // The `when` expressions of the screens, in the order of TUX.screenOrder, then the other screens
  // in table order. The first true expression names the current screen. An expression that throws
  // counts as false: a screen variable can be undefined before the page has built it.
  var WHEN = (function () {
    var order = Array.isArray(TUX.screenOrder) ? TUX.screenOrder : [], out = [];
    order.forEach(function (id) { var s = findScreen(id); if (s && out.indexOf(s) < 0) out.push(s); });
    SCREENS.forEach(function (s) { if (out.indexOf(s) < 0) out.push(s); });
    return out.filter(function (s) { return typeof s.when === 'string' && s.when; });
  })();
  function whenScreen() {
    for (var i = 0; i < WHEN.length; i++) {
      var ok = false;
      try { ok = !!(0, eval)(WHEN[i].when); } catch (e) { ok = false; }
      if (ok) return WHEN[i];
    }
    return null;
  }

  var entered = null;   // { state, key } after a state entry, while the key and its screen stay
  var current = { key: undefined, when: undefined, screen: null, state: null };
  // Screen of the page: the `when` expressions first, else the screen of the entered state, else
  // the key table. The state is the entered state while its screen is on display, else the
  // default state of the screen.
  function describeNow(key, w) {
    if (entered && entered.key !== key) entered = null;
    var est = entered ? findState(entered.state) : null;
    var screen = w ? w.id : null, via = w ? 'when' : null, cands = [];
    if (!screen && est && est.screen) { screen = est.screen; via = 'entered'; }
    if (!screen) { var f = screenFor(key); screen = f.screen ? f.screen.id : null; via = screen ? 'key' : null; cands = f.candidates; }
    if (est && est.screen !== screen) { entered = null; est = null; }
    var sc = screen ? findScreen(screen) : null;
    return { key: key, when: w ? w.id : null, screen: screen, state: est ? est.id : sc ? sc.default : null, via: via, candidates: cands };
  }
  var busy = false;   // a state entry runs: its steps pass through screens that are not the target
  function track() {
    if (busy) return;
    var key = stateKey();
    var w = whenScreen();
    if (key === current.key && (w ? w.id : null) === current.when) return;
    var keyChanged = key !== current.key;
    current = describeNow(key, w);
    if (keyChanged && OVR.scoped) setKeyAttr(key);
    if (keyChanged && OVR.texts) scheduleTexts();
    var m = { tux: 'state', key: key, screen: current.screen, state: current.state, via: current.via };
    if (current.candidates.length > 1) m.candidates = current.candidates;
    post(m);
  }

  // ---------------------------------------------------------------- state entry (real time)
  var KEYS = { Enter: ['Enter', 13], Escape: ['Escape', 27], Backspace: ['Backspace', 8], Tab: ['Tab', 9], ' ': ['Space', 32], Space: ['Space', 32],
    ArrowUp: ['ArrowUp', 38], ArrowDown: ['ArrowDown', 40], ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39],
    PageUp: ['PageUp', 33], PageDown: ['PageDown', 34], Delete: ['Delete', 46], Control: ['ControlLeft', 17] };
  function pressKey(name) {
    var k = KEYS[name];
    var key = name === 'Space' ? ' ' : name, code, kc;
    if (k) { code = k[0]; kc = k[1]; }
    else if (name.length === 1) { var up = name.toUpperCase(); code = /[A-Z]/.test(up) ? 'Key' + up : /[0-9]/.test(name) ? 'Digit' + name : ''; kc = up.charCodeAt(0); }
    else { code = name; kc = 0; }
    var target = document.activeElement || document.body;
    ['keydown', 'keyup'].forEach(function (type) {
      var e = new KeyboardEvent(type, { key: key, code: code, bubbles: true, cancelable: true, composed: true });
      // Page handlers may read the legacy fields; the constructor leaves them at 0.
      try { Object.defineProperty(e, 'keyCode', { get: function () { return kc; } }); Object.defineProperty(e, 'which', { get: function () { return kc; } }); } catch (x) { /* read-only */ }
      target.dispatchEvent(e);
    });
  }
  async function runStep(step) {
    if (typeof step === 'string') {
      var r = (0, eval)(step);
      if (r && typeof r.then === 'function') await r;
      await frame();
      return;
    }
    if (!step || typeof step !== 'object') return;
    if (typeof step.advance === 'number') { await sleep(step.advance); return; }
    if (step.key) { pressKey(String(step.key)); await frame(); return; }
    if (step.idle) { await sleep(Math.min(Number(step.timeout) || 300, 2000)); return; }
    if (step.wait) {
      var t0 = Date.now(), limit = Number(step.timeout) || 10000;
      while (!gEval(step.wait)) {
        if (Date.now() - t0 > limit) throw new Error('wait condition not met: ' + step.wait);
        await sleep(16);
      }
    }
  }
  function waitReady(timeout) {
    var t0 = Date.now();
    return new Promise(function (ok) {
      (function poll() {
        // The parser can yield between two page scripts: runtime.ready can be true before the
        // later scripts ran. "interactive" means every parser script ran.
        var r = RUNTIME.ready ? document.readyState !== 'loading' && !!gEval(RUNTIME.ready) : document.readyState === 'complete';
        if (r || Date.now() - t0 > timeout) return ok(r);
        wait(poll, 50);
      })();
    });
  }
  var entering = null, lastEntry = null;
  async function enterInPlace(id) {
    var st = findState(id);
    if (!st) return { tux: 'entered', state: id, ok: false, error: 'unknown state' };
    var res = { tux: 'entered', state: id, ok: true, error: null };
    busy = true;
    try {
      // A state can replace the steps that run before every state (for example another language).
      var steps = (Array.isArray(st.before) ? st.before : DEFAULTS.before || []).concat(st.setup || []);
      for (var i = 0; i < steps.length; i++) await runStep(steps[i]);
      await sleep(st.settleMs !== undefined ? st.settleMs : DEFAULTS.settleMs);
      if (st.expect && !gEval(st.expect)) { res.ok = false; res.error = 'expect failed: ' + st.expect; }
    } catch (e) { res.ok = false; res.error = String(e && e.message || e); }
    busy = false;
    res.key = stateKey();
    entered = { state: id, key: res.key };
    lastEntry = res;
    current = { key: undefined };
    track();
    return res;
  }
  // A new entry reloads the page: the page has no reset, and a reload is what the golden set did.
  function enter(id, opts) {
    if (!findState(id)) { var r = { tux: 'entered', state: id, ok: false, error: 'unknown state' }; post(r); return Promise.resolve(r); }
    if (opts && opts.reload === false) {
      entering = enterInPlace(id).then(function (r) { post(r); entering = null; return r; });
      return entering;
    }
    var u = new URL(location.href);
    u.searchParams.set('tux-state', id);
    location.replace(u.href);
    return new Promise(function () { /* the page unloads */ });
  }

  // ---------------------------------------------------------------- overrides
  // Browser copy of selectorFor and cssText of tux/lib/overrides.mjs (keep both equal; a test
  // compares them). The records were validated by the build or the server.
  var PROPS = ['translate', 'width', 'height', 'color', 'background-color', 'font-size', 'font-weight', 'opacity', 'border-radius', 'visibility', 'display', 'position', 'left', 'top'];
  var ACTIVE = { pending: 1, requested: 1 };
  function isActive(r) { return !!r && ACTIVE[r.status === undefined ? 'pending' : r.status] === 1; }
  var INSERT_ID = /^i-[0-9a-z]{6,40}$/;
  var NOT_INSERTED = ':not([data-tux-inserted]):not([data-tux-inserted] *)';
  var BAD_SEL = /[{}<;@]|\/\*|[\x00-\x1f\x7f]/;
  // Value forms of PROPS in tux/lib/overrides.mjs: the page checks a value before a write, the server again.
  var NUM = '-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)', LEN = NUM + 'px';
  var COLOR = /^(#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/deg]+\)|[a-z]{3,30})$/i;
  var FORMS = {
    translate: new RegExp('^' + LEN + '(?: ' + LEN + ')?$'),
    width: new RegExp('^(?:' + NUM + '(?:px|%)|auto)$'), height: new RegExp('^(?:' + NUM + '(?:px|%)|auto)$'),
    color: COLOR, 'background-color': COLOR, 'font-size': new RegExp('^' + NUM + 'px$'),
    'font-weight': /^(?:[1-9]00|normal|bold|bolder|lighter)$/, opacity: /^(?:0|1|0?\.\d+|1\.0+)$/,
    'border-radius': new RegExp('^' + NUM + '(?:px|%)(?: ' + NUM + '(?:px|%)){0,3}$'),
    visibility: /^(?:hidden|visible)$/, display: /^(?:none|inline-block)$/,
    position: /^relative$/, left: new RegExp('^' + LEN + '$'), top: new RegExp('^' + LEN + '$')
  };
  var BAD_VALUE = /url\(|expression|@import|[<>{};!\\"]|\/\*|[\x00-\x1f\x7f]/i;
  function validValue(prop, v) {
    v = String(v === undefined || v === null ? '' : v).trim();
    return !!FORMS[prop] && !!v && v.length <= 120 && !BAD_VALUE.test(v) && FORMS[prop].test(v);
  }
  function splitList(sel) {
    var out = [], depth = 0, cur = '', q = '';
    for (var i = 0; i < sel.length; i++) {
      var c = sel.charAt(i);
      if (q) { cur += c; if (c === q) q = ''; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '(' || c === '[') depth++;
      if (c === ')' || c === ']') depth--;
      if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  function findEntry(id) {
    for (var i = 0; i < IDMAPS.length; i++) { var els = (IDMAPS[i] && IDMAPS[i].elements) || []; for (var j = 0; j < els.length; j++) if (els[j] && els[j].id === id) return els[j]; }
    return null;
  }
  // unscoped = true: without the state-key prefix (to find the elements of the current state).
  // inserts = true: a "set" rule skips the inserted nodes (a clone has the classes of the page).
  function selectorFor(rec, unscoped, inserts) {
    var t = rec && rec.target; if (!t) return null;
    var parts = null;
    if (rec.op === 'insert') {
      if (typeof rec.id !== 'string' || !INSERT_ID.test(rec.id)) return null;
      parts = [STAGE_SEL + ' [data-tux-inserted="' + rec.id + '"]'];
    } else {
      var repeated = !!t.index || (t.id && /\[\*\]/.test(t.id));
      if (t.id && !repeated) {
        var e = findEntry(t.id);
        if (e && typeof e.selector === 'string' && e.selector && !BAD_SEL.test(e.selector))
          parts = splitList(e.selector).map(function (p) { return p.indexOf(STAGE_SEL) === 0 ? p : STAGE_SEL + ' ' + p; });
      }
      if (!parts && t.path && !BAD_SEL.test(t.path)) parts = [t.path];
      if (!parts || !parts.length) return null;
      if (inserts) parts = parts.map(function (p) { return p.indexOf('::') >= 0 ? p : p + NOT_INSERTED; });
    }
    if (!unscoped && rec.state && rec.stateKey) {
      var k = String(rec.stateKey).replace(/["\\]/g, '\\$&');
      parts = parts.map(function (p) { return 'html[data-tux-key="' + k + '"] ' + p; });
    }
    return parts.join(', ');
  }
  // The parent of an insert record: its target, read as a "set" target.
  function parentSelector(rec) { return selectorFor({ target: rec.target }, true, false); }
  function declarations(css) {
    return PROPS.filter(function (k) { return css && css[k] !== undefined; }).map(function (k) { return k + ':' + css[k] + ' !important'; }).join(';');
  }
  function cssText(records) {
    var lines = [];
    var list = (records || []).filter(isActive);
    var ins = list.some(function (r) { return r.op === 'insert'; });
    list.forEach(function (r) {
      var d = declarations(r && r.css); if (!d) return;
      var sel = selectorFor(r, false, ins); if (sel) lines.push(sel + '{' + d + '}');
    });
    return lines.join('\n');
  }

  // ---------------------------------------------------------------- inserts (SPEC_TURBOUX2 9.2)
  // An insert record names a component; its node is a clone of the template of that component in
  // the build config, never HTML from the record. The template was sanitized by the extract pass
  // and by the build; it is cleaned again here, on the DOM, before each clone.
  var COMPONENTS = {};
  (Array.isArray(TUX.components) ? TUX.components : []).forEach(function (c) { if (c && typeof c.id === 'string' && typeof c.template === 'string') COMPONENTS[c.id] = c; });
  var DROP_EL = { SCRIPT: 1, IFRAME: 1, OBJECT: 1, EMBED: 1, LINK: 1, META: 1, BASE: 1, FRAME: 1, FRAMESET: 1, TEMPLATE: 1, NOEMBED: 1, NOFRAMES: 1 };
  function badUrl(v) {
    var s = String(v).replace(/[\x00-\x20\x7f]+/g, '').toLowerCase();
    return /^(javascript|vbscript|livescript):/.test(s) || /^data:text\/html/.test(s) || /javascript:|expression\(/.test(s);
  }
  function cleanTree(root) {
    var all = root.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (DROP_EL[el.tagName.toUpperCase()] === 1) { if (el.parentNode) el.parentNode.removeChild(el); continue; }
      for (var j = el.attributes.length - 1; j >= 0; j--) {
        var a = el.attributes[j], n = a.name.toLowerCase();
        if (n.indexOf('on') === 0 || n === 'srcdoc' || n === 'id' || n === 'action' || n === 'formaction' || badUrl(a.value)) el.removeAttribute(a.name);
      }
    }
  }
  // The node of a prop in a clone: prop.selector, else [data-tux-prop="<name>"], else (first text
  // prop only) the first element with text of its own, else the root.
  function ownTextNode0(el) { for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && c.nodeValue.trim()) return c; return null; }
  function propNode(root, comp, name) {
    var props = (comp && comp.props) || [], p = null, firstText = null;
    for (var i = 0; i < props.length; i++) { if (props[i].kind === 'text' && !firstText) firstText = props[i]; if (props[i].name === name) p = props[i]; }
    if (!p) return null;
    var sel = p.selector || '[data-tux-prop="' + String(p.name).replace(/["\\]/g, '') + '"]';
    try { if (root.matches(sel)) return root; var hit = root.querySelector(sel); if (hit) return hit; } catch (e) { /* bad selector: fall back */ }
    if (p !== firstText) return null;
    if (ownTextNode0(root)) return root;
    var all = root.querySelectorAll('*');
    for (var j = 0; j < all.length; j++) if (ownTextNode0(all[j])) return all[j];
    return root;
  }
  function setOwnText(el, text) {
    if (!el.childElementCount) { if (el.textContent !== text) el.textContent = text; return; }
    var n = ownTextNode0(el);
    if (n) { if (n.nodeValue !== text) n.nodeValue = text; } else el.insertBefore(document.createTextNode(text), el.firstChild);
  }
  function insertSig(rec) { return fnv(JSON.stringify([rec.component, rec.text || null])); }
  function buildInsert(rec) {
    var comp = COMPONENTS[rec.component]; if (!comp) return null;
    var t = document.createElement('template');
    t.innerHTML = comp.template;
    cleanTree(t.content);
    var root = t.content.firstElementChild; if (!root) return null;
    var text = rec.text && typeof rec.text === 'object' ? rec.text : {};
    Object.keys(text).forEach(function (k) { var n = propNode(root, comp, k); if (n && typeof text[k] === 'string') setOwnText(n, text[k]); });
    root.setAttribute('data-tux-inserted', rec.id);
    root.setAttribute('data-tux-sig', insertSig(rec));
    return document.importNode(root, true);
  }
  // Apply the active insert records of the current state: add a missing node, replace a node whose
  // record changed, remove a stale or doubled node. Returns true when it changed the DOM.
  var insertBurst = { t: 0, n: 0 };
  function applyInserts() {
    var st = stageEl(); if (!st) return false;
    var changed = false;
    var want = {}, order = [];
    OVR.inserts.forEach(function (r) {
      if (r.state && r.stateKey && r.stateKey !== stateKey()) return;
      if (!INSERT_ID.test(r.id || '') || !COMPONENTS[r.component]) return;
      want[r.id] = r; order.push(r);
    });
    var have = st.querySelectorAll('[data-tux-inserted]'), seen = {};
    for (var i = 0; i < have.length; i++) {
      var el = have[i], id = el.getAttribute('data-tux-inserted'), r = want[id];
      if (!r || seen[id] || el.getAttribute('data-tux-sig') !== insertSig(r)) { if (el.parentNode) { el.parentNode.removeChild(el); changed = true; } continue; }
      seen[id] = el;
    }
    // A page that renders again on every DOM change would loop with the inserts: at most 30
    // additions per second, then wait for the next change.
    var now = Date.now();
    if (now - insertBurst.t > 1000) { insertBurst.t = now; insertBurst.n = 0; }
    order.forEach(function (r) {
      if (seen[r.id] || insertBurst.n >= 30) return;
      var sel = parentSelector(r), parent = null;
      try { var list = document.querySelectorAll(sel); for (var j = 0; j < list.length; j++) if (st === list[j] || (st.contains(list[j]) && !insideInserted(list[j], true))) { parent = list[j]; break; } } catch (e) { parent = null; }
      if (!parent) return;
      var node = buildInsert(r); if (!node) return;
      var kids = parent.children, at = typeof r.index === 'number' ? Math.max(0, Math.min(r.index, kids.length)) : kids.length;
      parent.insertBefore(node, kids[at] || null);
      insertBurst.n++; changed = true;
    });
    return changed;
  }
  // own = true: the element itself counts (an inserted root).
  function insideInserted(el, own) {
    for (var cur = own ? el : el.parentElement; cur && cur.nodeType === 1; cur = cur.parentElement) if (cur.hasAttribute && cur.hasAttribute('data-tux-inserted')) return cur;
    return null;
  }

  var OVR = { records: [], active: [], inserts: [], revision: 0, scoped: false, texts: false };
  var originals = new Map(); // element -> its text before a patch, to restore on removal
  var observer = null, textTimer = 0, writing = false, ovrTimer = 0;

  function stageEl() { try { return document.querySelector(STAGE_SEL); } catch (e) { return null; } }
  function setKeyAttr(key) {
    if (key === null || key === undefined) document.documentElement.removeAttribute('data-tux-key');
    else if (document.documentElement.getAttribute('data-tux-key') !== key) document.documentElement.setAttribute('data-tux-key', key);
  }
  function applyStyle() {
    var text = cssText(OVR.records);
    // The bridge runs before the parser reaches the override style element of the build, so
    // two such elements can exist: keep one, else a removed record stays in the other.
    var all = document.querySelectorAll ? document.querySelectorAll('style#tux-overrides') : [];
    for (var i = 1; i < all.length; i++) all[i].parentNode.removeChild(all[i]);
    var el = document.getElementById('tux-overrides');
    if (!text) { if (el) el.textContent = ''; return; }
    if (!el) { el = document.createElement('style'); el.id = 'tux-overrides'; (document.head || document.documentElement).appendChild(el); }
    if (el.textContent !== text) el.textContent = text;
  }
  function targets(rec) {
    if (rec.state && rec.stateKey && rec.stateKey !== stateKey()) return [];
    var sel = selectorFor(rec, true); if (!sel) return [];
    var st = stageEl();
    var ins = rec.op === 'insert';
    try { return Array.prototype.filter.call(document.querySelectorAll(sel), function (x) { return st && st.contains(x) && (ins || !insideInserted(x, true)); }); } catch (e) { return []; }
  }
  function ownTextNode(el) {
    for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && c.nodeValue.trim()) return c;
    return null;
  }
  function setText(el, text) {
    if (!el.childElementCount) {
      if (!originals.has(el)) originals.set(el, el.textContent);
      if (el.textContent !== text) el.textContent = text;
      return;
    }
    var n = ownTextNode(el); if (!n) return;
    if (!originals.has(el)) originals.set(el, n.nodeValue);
    if (n.nodeValue !== text) n.nodeValue = text;
  }
  // Write the text patches. The observer records of these writes are dropped, so the observer
  // never runs again for its own work.
  // The inserts go first: a text patch can target a node of the page next to an insert.
  function applyTexts() {
    textTimer = 0;
    writing = true;
    var keep = new Set();
    try {
      if (OVR.inserts.length || (stageEl() && stageEl().querySelector('[data-tux-inserted]'))) applyInserts();
      OVR.active.forEach(function (r) {
        if (r.op === 'insert' || typeof r.text !== 'string') return;
        targets(r).forEach(function (el) { setText(el, r.text); keep.add(el); });
      });
      originals.forEach(function (t, el) {
        if (keep.has(el)) return;
        if (el.isConnected) { if (!el.childElementCount) el.textContent = t; else { var n = ownTextNode(el); if (n) n.nodeValue = t; } }
        originals.delete(el);
      });
    } finally {
      if (observer) observer.takeRecords();
      writing = false;
    }
  }
  function scheduleTexts() { if (!textTimer) textTimer = wait(applyTexts, 30); }
  function watch() {
    var need = OVR.texts || OVR.inserts.length > 0;
    var st = stageEl();
    if (need && !observer && st && window.MutationObserver) {
      observer = new MutationObserver(function () { if (!writing) scheduleTexts(); });
      observer.observe(st, { childList: true, subtree: true, characterData: true });
    } else if (!need && observer) { observer.disconnect(); observer = null; }
    // State-scoped records need the key attribute even when nothing else tracks the state.
    var needTick = OVR.scoped || need;
    if (needTick && !ovrTimer && !trackTimer) ovrTimer = every(track, 250);
    else if (!needTick && ovrTimer) { clearInterval(ovrTimer); ovrTimer = 0; }
  }
  // records: every record (the overlay shows the proposed and rejected ones); only the ACTIVE
  // records (pending, requested) change the page.
  function setOverrides(records, revision) {
    OVR.records = (records || []).filter(function (r) { return r && r.target; });
    OVR.active = OVR.records.filter(isActive);
    OVR.inserts = OVR.active.filter(function (r) { return r.op === 'insert'; });
    if (revision !== undefined) OVR.revision = revision;
    OVR.scoped = OVR.active.some(function (r) { return r.state && r.stateKey; });
    OVR.texts = OVR.active.some(function (r) { return r.op !== 'insert' && typeof r.text === 'string'; });
    if (OVR.scoped) setKeyAttr(stateKey()); else if (document.documentElement.hasAttribute('data-tux-key')) document.documentElement.removeAttribute('data-tux-key');
    applyStyle();
    if (document.readyState !== 'loading') { applyTexts(); watch(); }
    // The next track() posts and sets the key attribute again. The screen and the state stay: a
    // record made during a drag (preview) reads them through current().
    current.key = undefined;
  }

  // ---------------------------------------------------------------- messages from the parent
  var queue = [];
  function toOverlay(msg) {
    var o = window.__tuxOverlay;
    if (o && typeof o.live === 'function') o.live(msg); else queue.push(msg);
  }
  function onMessage(e) {
    if (e.source !== window.parent || e.origin !== ORIGIN) return;
    var m = e.data;
    if (!m || typeof m !== 'object' || typeof m.tux !== 'string') return;
    if (m.tux === 'enter' && typeof m.state === 'string') enter(m.state, { reload: m.reload });
    else if (FORWARD[m.tux] === 1) toOverlay(m);
  }
  var FORWARD = { mode: 1, select: 1, reload: 1, layout: 1, insert: 1, concept: 1, user: 1, tree: 1 };

  // ---------------------------------------------------------------- start
  var trackTimer = 0;
  function stageInfo() {
    var s = stageEl(); if (!s) return null;
    var r = s.getBoundingClientRect();
    return { x: Math.round(r.left * 100) / 100, y: Math.round(r.top * 100) / 100, width: Math.round(r.width * 100) / 100, height: Math.round(r.height * 100) / 100,
      scale: Math.round(r.width / (STAGE.designWidth || r.width || 1) * 10000) / 10000, window: [innerWidth, innerHeight] };
  }
  async function start() {
    if (FRAMED) window.addEventListener('message', onMessage);
    var ready = await waitReady(30000);
    if (CAN_POST) {
      post({ tux: 'ready', project: PROJECT.id || null, build: TUX.build || null, ok: ready, embed: EMBED, entering: ENTER || null, stage: stageInfo() });
      if (ovrTimer) { clearInterval(ovrTimer); ovrTimer = 0; }
      trackTimer = every(track, 250);
    }
    if (ENTER) {
      var r = await enterInPlace(ENTER);
      post(r);
    }
    track();
  }
  setOverrides(TUX.overrides && TUX.overrides.records, TUX.overrides && TUX.overrides.revision);
  function onDom() { if (OVR.records.length) { applyStyle(); applyTexts(); watch(); } }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onDom); else onDom();
  if (CAN_POST || ENTER) start();

  window.__tuxLive = {
    version: 1,
    framed: FRAMED,
    embed: EMBED,
    post: post,
    stateKey: stateKey,
    screenFor: function (key) { var f = screenFor(key); return { screen: f.screen ? f.screen.id : null, candidates: f.candidates }; },
    // The screen now, computed again (no message): { key, when, screen, state, via }.
    screenNow: function () { var e = entered, d = describeNow(stateKey(), whenScreen()); entered = e; delete d.candidates; return d; },
    current: function () { return { key: current.key === undefined ? stateKey() : current.key, screen: current.screen || null, state: current.state || null, via: current.via || null }; },
    track: track,
    // The overlay registers its key functions here (see "keys" above).
    keys: function (target) { keyTarget = target && typeof target.hotkey === 'function' && typeof target.key === 'function' ? target : null; return true; },
    enter: enter,
    entered: function () { return lastEntry; },
    findState: findState,
    findScreen: findScreen,
    stage: stageInfo,
    recordId: recordId,
    takeQueue: function () { var q = queue; queue = []; return q; },
    overrides: {
      list: function () { return OVR.records.slice(); },
      revision: function () { return OVR.revision; },
      set: setOverrides,
      css: function (records) { return cssText(records === undefined ? OVR.records : records); },
      selectorFor: selectorFor,
      validValue: validValue,
      elements: function (rec) { return targets(rec); },
      active: isActive,
      apply: function () { applyStyle(); applyTexts(); }
    },
    inserts: {
      components: function () { return Object.keys(COMPONENTS).map(function (k) { return COMPONENTS[k]; }); },
      component: function (id) { return COMPONENTS[id] || null; },
      propNode: function (root, id, name) { return propNode(root, COMPONENTS[id], name); },
      node: function (id) { var st = stageEl(); return st ? st.querySelector('[data-tux-inserted="' + String(id).replace(/[^0-9a-z-]/g, '') + '"]') : null; },
      inside: insideInserted
    }
  };
})();
