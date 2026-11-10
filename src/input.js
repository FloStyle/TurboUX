export const intentGlyphs = {
  activate: ['Enter', 'A / South'],
  back: ['Backspace', 'B / East'],
  pause: ['Esc', 'Menu'],
  secondary: ['X', 'X / West'], tertiary: ['Y', 'Y / North'], view: ['V', 'View'],
  up: ['↑', 'D-pad ↑'], down: ['↓', 'D-pad ↓'],
  left: ['←', 'D-pad ←'], right: ['→', 'D-pad →'],
  'previous-tab': ['Pg Up', 'LB'], 'next-tab': ['Pg Dn', 'RB']
};


export const sampleKeyboardGlyphs = { secondary: '3', tertiary: '4', view: 'Space', 'previous-tab': 'A', 'next-tab': 'E' };
const sampleKeys = new Map([
  ['1', 'activate'], ['&', 'activate'], ['2', 'back'], ['é', 'back'],
  ['3', 'secondary'], ['"', 'secondary'], ['4', 'tertiary'], ["'", 'tertiary'],
  ['a', 'previous-tab'], ['e', 'next-tab'], [' ', 'view'],
  ['z', 'up'], ['s', 'down'], ['q', 'left'], ['d', 'right']
]);

const keys = new Map([
  ['ArrowUp', 'up'], ['ArrowDown', 'down'], ['ArrowLeft', 'left'], ['ArrowRight', 'right'],
  ['Backspace', 'back'], ['PageUp', 'previous-tab'], ['PageDown', 'next-tab'],
  ['x', 'secondary'], ['y', 'tertiary'], ['v', 'view']
]);
const continuous = new Set(['up', 'down', 'left', 'right']);
const padButtons = new Map([
  [0, 'activate'], [1, 'back'], [2, 'secondary'], [3, 'tertiary'],
  [4, 'previous-tab'], [5, 'next-tab'], [8, 'view'], [9, 'pause'],
  [12, 'up'], [13, 'down'], [14, 'left'], [15, 'right']
]);

function padIntents(pad) {
  const result = new Set();
  for (const [index, intent] of padButtons) {
    if (pad.buttons[index]?.pressed) result.add(intent);
  }
  if ([...continuous].some(direction => result.has(direction))) return result;

  const [x = 0, y = 0] = pad.axes;
  if (Math.abs(x) >= 0.6 && Math.abs(x) > Math.abs(y)) result.add(x < 0 ? 'left' : 'right');
  else if (Math.abs(y) >= 0.6) result.add(y < 0 ? 'up' : 'down');
  return result;
}

export function connectInput({ send, setDevice, setPad, inPlay, canPause, sampleProfile }) {
  document.addEventListener('click', event => {
    if (event.detail && inPlay(event.target)) setTimeout(() => setDevice('Pointer'), 0);
  }, { capture: true, passive: true });
  document.addEventListener('keydown', event => {
    if (document.querySelector('dialog[open]') || event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
    if (!inPlay(event.target)||event.target.closest('.showcase-surface')) return;
    setDevice('Keyboard');
    if(event.target.closest('select[data-control]'))return;
    const capturedIntent = sampleProfile?.() ? sampleKeys.get(event.key) ?? sampleKeys.get(event.key.toLowerCase()) : undefined;
    if (capturedIntent) {
      event.preventDefault();
      if (!event.repeat || continuous.has(capturedIntent)) send({ type: capturedIntent });
      return;
    }
    // Native buttons, tabs and switches already translate Enter or Space into a click.
    if (event.key === 'Enter' || event.key === ' ') {
      if (event.repeat) event.preventDefault();
      else if (!event.target.closest('button, input')) {
        event.preventDefault();
        send({ type: 'activate' });
      }
      return;
    }
    const type = event.key === 'Escape' ? (canPause() ? 'pause' : 'back') : keys.get(event.key) ?? keys.get(event.key.toLowerCase());
    if (!type) return;
    event.preventDefault();
    if (!event.repeat || continuous.has(type)) send({ type });
  });

  let handle = null;
  let index = null;
  let previous = new Map();

  function poll(now) {
    handle = null;
    let pads;
    try {
      pads = navigator.getGamepads();
    } catch {
      setPad(false);
      return;
    }
    const pad = [...pads].find(device => device?.connected && device.mapping === 'standard');
    setPad(Boolean(pad));
    if (!pad) {
      index = null;
      previous.clear();
      return;
    }

    const baseline = index !== pad.index || (!inPlay(document.activeElement)||document.activeElement?.closest('.showcase-surface')) || !document.hasFocus();
    index = pad.index;
    const pressed = padIntents(pad);
    const next = new Map();
    let sent = false;
    for (const type of pressed) {
      const before = previous.get(type);
      const repeats = continuous.has(type);
      const due = before === undefined || (repeats && now >= before);
      if (!baseline && !sent && due) {
        setDevice('Gamepad');
        send({ type });
        sent = true;
        next.set(type, now + (before === undefined ? 325 : 125));
      } else {
        next.set(type, baseline ? now + 325 : (before ?? now));
      }
    }
    previous = next;
    handle = requestAnimationFrame(poll);
  }

  function start() {
    if (handle === null && typeof navigator.getGamepads === 'function') handle = requestAnimationFrame(poll);
  }

  window.addEventListener('gamepadconnected', start);
  window.addEventListener('focus', start);
  window.addEventListener('blur', () => {
    index = null;
    previous.clear();
  });
  start();
}

