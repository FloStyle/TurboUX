import { node } from './view.js';

const NS = 'http://www.w3.org/2000/svg';
function svg(tag, attributes = {}, text) {
  const item = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) item.setAttribute(key, value);
  if (text) item.textContent = text;
  return item;
}

export function renderDevice(host, device, prompts, send) {
  if(!host.dataset.listening){host.dataset.listening='true';document.addEventListener('turboui-input',event=>{for(const key of host.querySelectorAll('[data-intent]')){const on=key.dataset.intent===event.detail.type;key.classList.toggle('pressed',on);if(on)setTimeout(()=>key.classList.remove('pressed'),160);}const caption=host.querySelector('.device-caption');if(caption)caption.textContent='Last action: '+event.detail.type+' · '+event.detail.source;});}
  const signature = JSON.stringify([device, prompts]);
  if (host.dataset.signature === signature) return;
  host.dataset.signature = signature;
  const root = svg('svg', { viewBox: '0 0 360 220', role: 'group', 'aria-label': device === 'gamepad' ? 'Simulated controller inputs' : 'Simulated keyboard and mouse inputs' });
  const active = new Map(prompts.map(prompt => [prompt.type, prompt]));
  function key(type, label, x, y, width = 38, height = 30, round = false) {
    const prompt = active.get(type);
    const group = svg('g', { class: 'device-key' + (prompt ? ' available' : ''), role: 'button', tabindex: prompt ? '0' : '-1', 'aria-disabled': String(!prompt), 'aria-label': label + ': ' + (prompt?.label ?? 'No action in this state') });
    group.dataset.intent=type;
    group.append(svg('rect', { x, y, width, height, rx: round ? height / 2 : 5 }));
    group.append(svg('text', { x: x + width / 2, y: y + height / 2 + 1 }, label));
    group.append(svg('title', {}, label + ' — ' + (prompt?.label ?? 'Unavailable')));
    const activate = () => { if (prompt) send({ type }); };
    group.addEventListener('click', activate);
    group.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); } });
    root.append(group);
  }
  if (device === 'gamepad') {
    root.append(svg('path', { class: 'device-body', d: 'M72 48 H288 C323 48 340 78 346 128 C352 180 329 202 306 193 C286 185 271 159 247 157 H113 C89 159 74 185 54 193 C31 202 8 180 14 128 C20 78 37 48 72 48 Z' }));
    key('previous-tab', 'LB', 57, 25, 65, 24); key('next-tab', 'RB', 238, 25, 65, 24);
    key('up', '↑', 76, 79, 29, 29); key('down', '↓', 76, 137, 29, 29);
    key('left', '←', 47, 108, 29, 29); key('right', '→', 105, 108, 29, 29);
    key('view', 'View', 135, 77, 42, 24); key('pause', 'Menu', 185, 77, 42, 24);
    key('tertiary', 'Y', 265, 74, 29, 29, true); key('secondary', 'X', 236, 103, 29, 29, true);
    key('back', 'B', 294, 103, 29, 29, true); key('activate', 'A', 265, 132, 29, 29, true);
    for (const x of [139, 218]) root.append(svg('circle', { class: 'device-stick', cx: x, cy: 143, r: 18 }));
  } else {
    root.append(svg('rect', { class: 'device-body', x: 10, y: 32, width: 265, height: 153, rx: 12 }));
    const label = type => active.get(type)?.glyph ?? ({ up: '↑', down: '↓', left: '←', right: '→', activate: 'Enter', back: 'Back', pause: 'Esc', view: 'View', secondary: 'X', tertiary: 'Y', 'previous-tab': 'Prev', 'next-tab': 'Next' }[type]);
    key('pause', label('pause'), 20, 45, 44); key('back', label('back'), 166, 45, 96);
    key('previous-tab', label('previous-tab'), 20, 83, 55); key('next-tab', label('next-tab'), 80, 83, 55);
    key('secondary', label('secondary'), 140, 83, 55); key('tertiary', label('tertiary'), 200, 83, 62);
    key('left', '←', 20, 138, 31); key('up', '↑', 55, 120, 31, 24); key('down', '↓', 55, 148, 31, 24); key('right', '→', 90, 138, 31);
    key('view', label('view'), 130, 138, 58); key('activate', label('activate'), 194, 138, 68);
    root.append(svg('rect', { class: 'device-body', x: 292, y: 62, width: 57, height: 104, rx: 26 }));
    key('activate', 'Click', 297, 69, 47, 36);
    root.append(svg('path', { class: 'device-line', d: 'M320 110v13' }));
  }
  host.replaceChildren(root, node('p', 'device-caption', 'Highlighted inputs are available. Play enables simulation. Hardware detection is reported separately; highlights show semantic input.'));
}
