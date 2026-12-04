// The DOM of the overlay: one <tux-overlay> host with a shadow root, its layers, the launcher, the
// panel, the text editor and the toast; and their placement next to the stage. The overlay adds
// no element inside the stage.

import { EMBED, O, type Pos } from './ctx';
import { Layer } from './dom';
import { stageBox } from './page';
import { probeHost } from './facts';

export const host = document.createElement('tux-overlay');
host.setAttribute('style', 'position:fixed;left:0;top:0;width:0;height:0;overflow:visible;z-index:2147483000;pointer-events:none;contain:none');
export const root: ShadowRoot | HTMLElement = typeof host.attachShadow === 'function' ? host.attachShadow({ mode: 'open' }) : host;
probeHost.root = root;

// U(n): n CSS pixels times --u, the inverse of the CSS scale of the frame that shows the page
// (message "layout"). Outlines, labels, handles, markers and the property box stay readable in a
// scaled-down frame. Positions stay in page pixels, so hit testing and stored values do not change.
function U(n: number): string { return 'calc(' + n + 'px * var(--u, 1))'; }
const CSS_TEXT = [
  ':host{all:initial}',
  '*{box-sizing:border-box;font-family:Segoe UI,Roboto,Arial,sans-serif;font-size:12px;line-height:1.35}',
  '.layer{position:fixed;left:0;top:0;width:0;height:0;pointer-events:none}',
  '.box{position:fixed;pointer-events:none;border:' + U(2) + ' solid #2f8cff;background:rgba(47,140,255,.08)}',
  '.box.pin{border-color:#ff9d00;background:rgba(255,157,0,.08)}',
  '.box.sel{border:' + U(2) + ' solid #ff9d00;background:transparent}',
  '.box.ai-placeholder{border:' + U(3) + ' solid #ff2bd6;background:rgba(255,43,214,.10)}',
  '.box.unknown{border:' + U(2) + ' dashed #ffc400;background:transparent}',
  '.box.ai-accepted{border:' + U(1) + ' dotted #39d98a;background:transparent}',
  '.box .lb{position:absolute;left:' + U(-2) + ';top:' + U(-17) + ';white-space:nowrap;padding:0 ' + U(4) + ';font-size:' + U(10) + ';line-height:' + U(15) + ';color:#000;max-width:' + U(320) + ';overflow:hidden;text-overflow:ellipsis}',
  '.box.sel .lb{background:#ff9d00}',
  '.box.ai-placeholder .lb{background:#ff2bd6;color:#fff;font-weight:700}',
  '.box.unknown .lb{background:#ffc400}',
  '.box.ai-accepted .lb{background:#39d98a}',
  '.box.ghost{border:' + U(2) + ' dashed #b388ff;background:rgba(179,136,255,.07)}',
  '.box.ghost .lb{background:#b388ff;color:#000}',
  '.gact{position:fixed;transform:scale(var(--u, 1));transform-origin:0 0;display:flex;gap:3px;pointer-events:auto}',
  '.gact button{background:#253045;border:1px solid #b388ff;font-size:10px}',
  '.sw{display:flex;flex-wrap:wrap;gap:2px;max-height:84px;overflow:auto;margin-bottom:2px}',
  '.tk{display:inline-flex;align-items:center;gap:3px;padding:1px 4px;font-size:10px;font-weight:400;background:#1b2333}',
  '.tk i{display:inline-block;width:10px;height:10px;border:1px solid rgba(255,255,255,.3);border-radius:2px}',
  '.tk.on{background:#2f8cff;color:#fff}',
  '.off{color:#ffc400;font-size:10px}',
  '.gl{position:fixed;pointer-events:none;background:rgba(255,64,160,.55)}',
  '.gl.v,.sg.v{width:' + U(1) + '}.gl.h,.sg.h{height:' + U(1) + '}',
  '.sg{position:fixed;pointer-events:none;background:#00e5ff}',
  '.hd{position:fixed;width:' + U(10) + ';height:' + U(10) + ';margin:' + U(-5) + ' 0 0 ' + U(-5) + ';background:#fff;border:' + U(2) + ' solid #ff9d00;pointer-events:auto}',
  '.txe{position:fixed;pointer-events:auto;padding:' + U(2) + ' ' + U(4) + ';background:#0b0f16;color:#fff;border:' + U(2) + ' solid #ff9d00;font-size:' + U(14) + '}',
  '.mk{position:fixed;width:' + U(20) + ';height:' + U(20) + ';margin:' + U(-10) + ' 0 0 ' + U(-10) + ';border-radius:' + U(10) + ';background:#ff3b30;color:#fff;font-weight:700;font-size:' + U(11) + ';line-height:' + U(20) + ';text-align:center;box-shadow:0 0 0 ' + U(2) + ' #fff,0 1px 4px rgba(0,0,0,.6);pointer-events:none}',
  '.mk.done{background:#777}',
  '.tip{position:fixed;transform:scale(var(--u, 1));transform-origin:0 0;max-width:360px;padding:4px 7px;background:rgba(10,14,22,.94);color:#e8eef8;border:1px solid #2f8cff;border-radius:4px;pointer-events:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
  '.tip b{color:#7fb8ff;font-weight:600}',
  '.launch{position:fixed;display:flex;align-items:center;gap:2px;padding:2px;background:rgba(18,22,30,.82);border:1px solid #3a4456;border-radius:6px;pointer-events:auto;user-select:none;opacity:.75}',
  '.launch:hover{opacity:1}',
  '.grip{width:10px;align-self:stretch;cursor:move;background:repeating-linear-gradient(0deg,#566 0 1px,transparent 1px 3px);border-radius:2px}',
  'button{all:unset;cursor:pointer;padding:2px 6px;border-radius:4px;color:#c9d4e5;font-size:11px;font-weight:600;letter-spacing:.3px}',
  'button:hover{background:#2a3344}',
  'button.on{background:#2f8cff;color:#fff}',
  '.launch button.on.c{background:#ff3b30}',
  '.launch button.on.a{background:#c21fa6}',
  '.launch button.on.e{background:#ff9d00;color:#000}',
  '.panel{position:fixed;transform:scale(var(--u, 1));transform-origin:0 0;width:360px;max-height:70vh;display:flex;flex-direction:column;background:rgba(14,18,26,.96);color:#dfe7f3;border:1px solid #3a4456;border-radius:6px;pointer-events:auto;box-shadow:0 6px 24px rgba(0,0,0,.5)}',
  '.ph{display:flex;align-items:center;gap:6px;padding:5px 8px;border-bottom:1px solid #2a3344;cursor:move;user-select:none}',
  '.ph .t{flex:1;font-weight:700;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
  '.pb{overflow:auto;padding:6px 8px 8px}',
  '.sec{margin:6px 0 2px;color:#8796ad;font-size:10px;font-weight:700;letter-spacing:.8px;text-transform:uppercase}',
  '.kv{display:grid;grid-template-columns:78px 1fr;gap:1px 6px}',
  '.kv div:nth-child(odd){color:#8796ad}',
  '.kv div:nth-child(even){color:#eef3fb;word-break:break-all}',
  '.id{font-family:Consolas,monospace;color:#7fb8ff}',
  '.row{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;align-items:center}',
  '.row button,.btn{background:#253045;border:1px solid #3a4456}',
  '.muted{color:#8796ad}',
  '.err{color:#ff8a80}',
  'textarea,input,select{all:unset;box-sizing:border-box;width:100%;padding:4px 6px;background:#0b0f16;border:1px solid #3a4456;border-radius:4px;color:#fff;white-space:pre-wrap;font-size:12px}',
  'select{width:auto}',
  'textarea{min-height:48px}',
  '.eg{display:grid;grid-template-columns:78px 1fr;gap:3px 6px;align-items:center}',
  '.eg input{padding:2px 5px}',
  '.cm{padding:4px 0;border-top:1px solid #222b3a}',
  '.cm .n{display:inline-block;min-width:18px;padding:0 4px;margin-right:4px;border-radius:8px;background:#ff3b30;color:#fff;text-align:center;font-weight:700;font-size:10px}',
  '.cm.done .n{background:#777}.cm.done .tx{text-decoration:line-through;color:#8796ad}',
  '.cm .tx{white-space:pre-wrap;margin:2px 0}',
  '.cm .sm{font-size:10px;color:#8796ad}',
  '.cm button{font-size:10px;padding:0 4px}',
  '.grp{margin-top:6px;color:#ffc400;font-family:Consolas,monospace;font-size:11px}',
  '.ai{display:flex;gap:6px;padding:3px 0;border-top:1px solid #222b3a;cursor:pointer}',
  '.ai:hover{background:#1b2333}',
  '.tag{flex:none;padding:0 4px;border-radius:3px;font-size:10px;font-weight:700;color:#000;align-self:flex-start}',
  '.tag.ai-placeholder{background:#ff2bd6;color:#fff}.tag.unknown{background:#ffc400}.tag.ai-accepted{background:#39d98a}.tag.game,.tag.authored{background:#9fb0c8}',
  '.cnt{display:flex;gap:8px;flex-wrap:wrap}',
  'label{display:inline-flex;align-items:center;gap:4px;cursor:pointer;color:#c9d4e5}',
  'input[type=checkbox]{all:revert;margin:0}',
  '.toast{position:fixed;left:50%;bottom:' + U(16) + ';transform:translateX(-50%) scale(var(--u, 1));transform-origin:50% 100%;padding:6px 12px;background:#2f8cff;color:#fff;border-radius:4px;pointer-events:none}',
].join('\n');
const style = document.createElement('style');
style.textContent = CSS_TEXT;
root.appendChild(style);
function div(cls: string): HTMLDivElement { const d = document.createElement('div'); d.className = cls; root.appendChild(d); return d; }
export const gridLayer = new Layer(div('layer'));
export const layer = new Layer(div('layer'));
export const markLayer = new Layer(div('layer'));
export const editLayer = new Layer(div('layer'));
export const ghostLayer = new Layer(div('layer'));
export const tip = div('tip'); tip.style.display = 'none';
export const tipLayer = new Layer(tip);
export const launch = div('launch');
export const launchLayer = new Layer(launch);
export const panel = div('panel'); panel.style.display = 'none';
export const textBox = document.createElement('input'); textBox.className = 'txe'; textBox.style.display = 'none'; root.appendChild(textBox);
export const fileInput = document.createElement('input'); fileInput.type = 'file'; fileInput.accept = '.json,application/json'; fileInput.style.display = 'none'; root.appendChild(fileInput);

let toastTimer = 0;
export function toast(msg: string): void {
  let t = root.querySelector<HTMLElement>('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; root.appendChild(t); }
  const el = t;
  el.textContent = msg; el.style.display = '';
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { el.style.display = 'none'; }, 2200);
}
export function stopToast(): void { if (toastTimer) { clearTimeout(toastTimer); toastTimer = 0; } }

// ---------------------------------------------------------------- placement
// Put the launcher and the panel in free space next to the stage, so they do not hide the screen.
interface Region { order: number; x: number; y: number; w: number; h: number }
function freeRegions(): Region[] {
  const sb = stageBox(); const W = innerWidth, H = innerHeight;
  if (!sb) return [{ order: 0, x: 0, y: 0, w: W, h: H }];
  return [
    { order: 0, x: 0, y: sb.top + sb.height, w: W, h: H - sb.top - sb.height },
    { order: 1, x: 0, y: 0, w: sb.left, h: H },
    { order: 2, x: sb.left + sb.width, y: 0, w: W - sb.left - sb.width, h: H },
    { order: 3, x: 0, y: 0, w: W, h: sb.top },
  ].filter(r => r.w > 0 && r.h > 0).sort((a, b) => b.w * b.h - a.w * a.h);
}
export function clampPos(p: Pos, w: number, h: number): Pos {
  return { x: Math.max(0, Math.min(innerWidth - w, p.x)), y: Math.max(0, Math.min(innerHeight - h, p.y)) };
}
export function placeLauncher(): void {
  const w = launch.offsetWidth || 200, h = launch.offsetHeight || 24;
  let p = O.ui.launcher;
  if (!p) {
    // Regions in a fixed order (below, left, right, above): the launcher sits low and to the left.
    const regs = freeRegions();
    const ordered = [0, 1, 2, 3].map(i => regs.find(r => r.order === i)).filter((r): r is Region => !!r);
    const r = ordered.find(x => x.w >= w + 16 && x.h >= h + 8);
    p = r ? { x: r.x + 8, y: r.y + r.h - h - 8 } : { x: 8, y: innerHeight - h - 8 };
  }
  p = clampPos(p, w, h);
  launch.style.left = p.x + 'px'; launch.style.top = p.y + 'px';
}
// Embedded, the property box sits next to the selected element (outside it when it fits), in page
// pixels; its visual size is its CSS size times uik.
function placeEmbedPanel(sel: Element | null): void {
  const w = (panel.offsetWidth || 360) * O.uik, h = (panel.offsetHeight || 300) * O.uik;
  let p = O.embedPos;
  if (!p) {
    const r = sel ? sel.getBoundingClientRect() : { left: innerWidth, right: innerWidth, top: 6 };
    let x = r.right + 12 * O.uik;
    if (x + w > innerWidth - 6) x = r.left - 12 * O.uik - w;
    if (x < 6) x = innerWidth - w - 6;
    p = { x, y: r.top };
  }
  panel.style.left = Math.max(0, Math.min(innerWidth - w, p.x)) + 'px';
  panel.style.top = Math.max(0, Math.min(innerHeight - Math.min(h, innerHeight), p.y)) + 'px';
  panel.style.maxHeight = Math.max(160, (innerHeight - 12) / O.uik) + 'px';
}
export function placePanel(sel: Element | null): void {
  if (EMBED) { placeEmbedPanel(sel); return; }
  let w = 360;
  const h = Math.min(panel.offsetHeight || 300, innerHeight * 0.7);
  let p = O.ui.panel;
  if (!p) {
    // Largest free region next to the stage; else the top right corner of the window, where pages
    // usually keep their own tools, rather than over the stage.
    const r = freeRegions().find(x => x.w >= 280 && x.h >= 160);
    if (r) { w = Math.min(380, r.w - 12); p = { x: r.x + 6, y: r.y + 6 }; }
    else p = { x: innerWidth - w - 6, y: 6 };
    panel.style.width = w + 'px';
  }
  p = clampPos(p, w, Math.min(h, 120));
  panel.style.left = p.x + 'px'; panel.style.top = p.y + 'px';
  panel.style.maxHeight = Math.max(160, Math.min(innerHeight * 0.85, innerHeight - p.y - 6)) + 'px';
}
