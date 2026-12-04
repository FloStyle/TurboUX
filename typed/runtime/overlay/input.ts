// Input of the overlay: keys (through the bridge, or own listeners without it), pointer events,
// the UI drags and the gamepad gate. All input goes through window capture listeners: the overlay
// is injected before the page scripts, so these run before any page listener.

import { EMBED, O, save, type Pos } from './ctx';
import { autoPath, insId, insRoot, lookupId, ownText, resolve, stageEl, stateKey } from './page';
import { editKey, endTextEdit, startEditDrag, startTextEdit } from './edit';
import { clampPos, host, launch, panel, textBox } from './ui';
import { onGhostClick, onLaunchClick, onPanelClick, pinPath, postSelected } from './actions';
import { picks, pinnedEl, tick } from './view';

/** Hooks to the index module. */
export const inputHooks = { setMode: (_name: string, _val?: boolean): void => undefined, sync: (): void => undefined };

function inner(e: Event): EventTarget | null { const p = e.composedPath ? e.composedPath() : []; return p[0] || e.target; }
function innerEl(e: Event): Element | null { const t = inner(e); return t instanceof Element ? t : null; }
function fromUi(e: Event): boolean { return !!e.composedPath && e.composedPath().indexOf(host) >= 0; }
function editable(e: Event): boolean {
  const t = innerEl(e);
  return !!t && ((t as HTMLElement).isContentEditable || /^(input|textarea|select)$/i.test(t.localName || ''));
}
function inStage(e: Event): boolean {
  const st = stageEl(); const t = e.target;
  return !!(st && t instanceof Node && t.nodeType === 1 && st.contains(t));
}
function block(e: Event): void { e.preventDefault(); e.stopImmediatePropagation(); }

function startDrag(e: PointerEvent, target: HTMLElement, key: 'launcher' | 'panel'): void {
  const r = target.getBoundingClientRect(); const dx = e.clientX - r.left, dy = e.clientY - r.top;
  O.dragFn = (ev: PointerEvent): void => {
    if (ev.type === 'pointermove') {
      const p: Pos = clampPos({ x: ev.clientX - dx, y: ev.clientY - dy }, r.width, Math.min(r.height, 60));
      target.style.left = p.x + 'px'; target.style.top = p.y + 'px';
      if (EMBED && key === 'panel') O.embedPos = p; else O.ui[key] = p;
    } else if (ev.type === 'pointerup') { O.dragFn = null; save('ui', O.ui); }
  };
}

// An event that starts inside the overlay UI is handled here and then hidden from the page: the
// page must not react to a click on a launcher button or to the letters typed in a comment. No
// preventDefault, so typing, focus and checkboxes keep their default action.
function onUiEvent(e: Event): void {
  const t = innerEl(e);
  if (!t) { e.stopImmediatePropagation(); return; }
  if (e.type === 'mousedown' && t.closest('button,.grip,.ph,.hd')) e.preventDefault(); // buttons must not take the keyboard focus
  if (e.type === 'pointerdown' && e instanceof PointerEvent && !e.button) {
    if (t.closest('.hd')) { startEditDrag(e, t.getAttribute('data-h')); e.preventDefault(); }
    else if (!t.closest('button,input,textarea,select,label,.ai,.cm,.txe')) {
      if (launch.contains(t)) startDrag(e, launch, 'launcher');
      else if (t.closest('.ph')) startDrag(e, panel, 'panel');
    }
  }
  if (e.type === 'click') {
    if (launch.contains(t)) onLaunchClick(t, n => inputHooks.setMode(n));
    else if (panel.contains(t)) onPanelClick(t);
    else { const g = t.closest('[data-g]'); if (g) onGhostClick(g); }
  }
  if (e.type === 'keydown' && t === textBox) {
    const k = (e as KeyboardEvent).key;
    if (k === 'Enter') endTextEdit(true);
    else if (k === 'Escape') endTextEdit(false);
  } else if (e.type === 'keydown' && (e as KeyboardEvent).key === 'Escape' && editable(e)) (t as HTMLElement).blur();
  e.stopImmediatePropagation();
}

// Hotkeys: Alt+Shift+letter, by physical key so that AZERTY and QWERTY are equal. Returns true
// when the code is a hotkey of the overlay.
const HOT: { readonly [code: string]: string } = { KeyI: 'inspect', KeyC: 'comments', KeyA: 'ai', KeyG: 'grid', KeyE: 'edit' };
export function onHotkey(code: string): boolean {
  const mode = Object.prototype.hasOwnProperty.call(HOT, code) ? HOT[code] : undefined;
  if (mode) { if (O.ui.hidden) O.ui.hidden = false; inputHooks.setMode(mode); return true; }
  // Embedded, the application has the panel: P and H have no panel or launcher to show.
  if (code === 'KeyP') { if (!EMBED) { O.ui.open = !O.ui.open; O.ui.hidden = false; save('ui', O.ui); inputHooks.sync(); } return true; }
  if (code === 'KeyH') { O.ui.hidden = !O.ui.hidden; save('ui', O.ui); inputHooks.sync(); return true; }
  return false;
}
export function onKey(e: KeyboardEvent): void {
  // Without the live bridge (an older build), the overlay takes its hotkeys itself.
  if (!O.keysByBridge && e.type === 'keydown' && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (Object.prototype.hasOwnProperty.call(HOT, e.code) || e.code === 'KeyP' || e.code === 'KeyH')) {
    block(e); if (!e.repeat) onHotkey(e.code); return;
  }
  if (fromUi(e)) { onUiEvent(e); return; }
  if (!picks() || O.ui.hidden) return;
  if (editable(e) && !inStage(e)) return; // a field of the page's own test panel
  block(e);
  if (e.type !== 'keydown') return;
  if (O.ui.edit && editKey(e, () => inputHooks.setMode('edit', false))) return;
  const cur = (O.pin && pinnedEl()) || (O.hoverPath ? resolve(O.hoverPath) : null);
  const st = stageEl();
  let next: Element | null = null;
  if (e.key === 'Escape') { if (O.pin) pinPath(null); else inputHooks.setMode('inspect', false); return; }
  if (!cur) return;
  if (e.key === 'ArrowUp' && cur.parentElement && cur.parentElement !== st) next = cur.parentElement;
  else if (e.key === 'ArrowDown') next = cur.firstElementChild;
  else if (e.key === 'ArrowLeft') next = cur.previousElementSibling;
  else if (e.key === 'ArrowRight') next = cur.nextElementSibling;
  else if (e.key === 'Enter') { pinPath(autoPath(cur)); postSelected(); return; }
  if (next) {
    const p = autoPath(next);
    if (O.pin) { pinPath(p); postSelected(); } else { O.hoverPath = p; O.panelDirty = true; tick(); }
  }
}
// Edit selection: the nearest element with a mapped ID (itself or an ancestor in the stage).
// Alt+click keeps the exact node. An inserted node is edited as one block (its record holds the
// CSS and the text props).
function pickTarget(el: Element, exact: boolean): Element {
  const ir = insRoot(el); if (ir) return ir;
  if (exact) return el;
  const st = stageEl();
  for (let cur: Element | null = el; cur && cur !== st; cur = cur.parentElement) if (lookupId(cur)) return cur;
  return el;
}
function onPointer(ev: Event): void {
  const e = ev as PointerEvent;
  if (O.dragFn && /^(pointer|mouse)(move|up)$/.test(e.type)) {
    if (e.type === 'pointermove' || e.type === 'pointerup') O.dragFn(e);
    if (e.type === 'pointermove') tick();
    block(e); return;
  }
  if (fromUi(e)) { onUiEvent(e); return; }
  if (!picks() || O.ui.hidden) return;
  const target = e.target instanceof Element ? e.target : null;
  if (e.type === 'pointermove' || e.type === 'mousemove') {
    O.pointer.x = e.clientX; O.pointer.y = e.clientY;
    if (inStage(e) && e.type === 'pointermove' && target) {
      const p = autoPath(O.ui.edit ? pickTarget(target, e.altKey) : target);
      if (p !== O.hoverPath) { O.hoverPath = p; tick(); }
    }
  }
  if (!inStage(e) || !target) return; // the page's own side panel keeps working
  // block() below stops the default action of the press, and with it the focus move: in a frame
  // the keyboard focus then stays in the application, and the keys of the selection (arrows,
  // Alt+Up, Delete, Enter) never come here. Take the focus for this window.
  if (e.type === 'pointerdown' && EMBED && document.hasFocus && !document.hasFocus()) { try { window.focus(); } catch { /* no focus: the keys stay outside */ } }
  if (O.ui.edit) {
    if (e.type === 'pointerdown' && !e.button) {
      endTextEdit(true);
      // A press inside the selection drags the selection (it can be the parent of the clicked
      // element, chosen with Alt+Up or by the application). Alt+press selects the exact node.
      const sel = pinnedEl();
      const path = sel && O.pin && !e.altKey && sel.contains(target) ? O.pin.path : autoPath(pickTarget(target, e.altKey));
      if (!O.pin || O.pin.path !== path || O.pin.stateKey !== stateKey()) { pinPath(path); postSelected(); }
      startEditDrag(e, null);
    } else if (e.type === 'dblclick') {
      // A selection with no text of its own (a card) gives the text to the clicked element.
      const cur = pinnedEl(), hit = pickTarget(target, e.altKey);
      if (cur && cur !== hit && cur.childElementCount && !ownText(cur) && !insId(cur)) { pinPath(autoPath(hit)); postSelected(); }
      startTextEdit(target);
    }
  } else if (e.type === 'click') { pinPath(autoPath(target)); postSelected(); }
  block(e);
}

const KEY_TYPES = ['keydown', 'keyup', 'keypress'];
const POINTER_TYPES = ['pointermove', 'mousemove', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'mouseover', 'mouseout', 'pointerover', 'pointerout'];
const onKeyEvent = (ev: Event): void => { onKey(ev as KeyboardEvent); };
/** Add the input listeners. keys: the overlay listens to keys itself (no bridge). */
export function addInput(keys: boolean): void {
  if (keys) for (const t of KEY_TYPES) window.addEventListener(t, onKeyEvent, true);
  for (const t of POINTER_TYPES) window.addEventListener(t, onPointer, true);
}
export function removeInput(keys: boolean): void {
  if (keys) for (const t of KEY_TYPES) window.removeEventListener(t, onKeyEvent, true);
  for (const t of POINTER_TYPES) window.removeEventListener(t, onPointer, true);
}

// Gamepads are polled by the page, so events cannot be blocked. While Inspect or Edit is on, the
// page sees no pad. Installed only the first time one turns on; it passes through otherwise.
let gateDone = false;
export function installGamepadGate(): void {
  if (gateDone || typeof navigator.getGamepads !== 'function') return;
  gateDone = true;
  const orig = navigator.getGamepads.bind(navigator);
  try {
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => (picks() && !O.ui.hidden ? [null, null, null, null] : orig()) });
  } catch { /* read-only navigator: the pad still reaches the page */ }
}
