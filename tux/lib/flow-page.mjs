// HTML of the flow page: one self-contained file, no network. The layout function runs again
// in the page (its source is embedded), so the group filter can lay out the kept screens anew.
import { layoutFlow } from './flow-data.mjs';

// JSON inside <script>: "<" is escaped so that no string can close the script element.
export const jsonForScript = v => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
export const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `
:root{--bg:#f5f6f8;--panel:#fff;--fg:#1b2130;--muted:#5f6877;--line:#d6dbe3;--lane:#eceff4;--lane2:#f3f5f8;--edge:#8790a0;--back:#a3abb8;
--accent:#2563eb;--accent2:#c2410c;--warn:#a16207;--chip:#e7ebf1;--shadow:0 1px 2px rgba(0,0,0,.08)}
@media (prefers-color-scheme:dark){:root{--bg:#13161b;--panel:#1b1f27;--fg:#e4e8ee;--muted:#98a1af;--line:#323947;--lane:#191d24;--lane2:#161a20;
--edge:#6f7a8c;--back:#566070;--accent:#6aa7ff;--accent2:#f59e5b;--warn:#e3b341;--chip:#262c37;--shadow:none}}
*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--bg);color:var(--fg);font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{position:sticky;top:0;z-index:5;background:var(--panel);border-bottom:1px solid var(--line);padding:8px 14px;display:flex;flex-wrap:wrap;gap:6px 18px;align-items:center}
h1{font-size:15px;margin:0;font-weight:600}.muted{color:var(--muted)}.sep{width:1px;height:20px;background:var(--line)}
.chips{display:flex;gap:4px;flex-wrap:wrap}.chip{border:1px solid var(--line);background:var(--chip);color:var(--fg);border-radius:12px;padding:2px 9px;font:inherit;cursor:pointer}
.chip.off{background:transparent;color:var(--muted);text-decoration:line-through}
label.tg{display:inline-flex;gap:4px;align-items:center;cursor:pointer;color:var(--muted)}
button.b{border:1px solid var(--line);background:var(--panel);color:var(--fg);border-radius:4px;padding:2px 8px;font:inherit;cursor:pointer}
input[type=search]{border:1px solid var(--line);background:var(--bg);color:var(--fg);border-radius:4px;padding:3px 7px;font:inherit;width:170px}
.legend{display:flex;gap:12px;align-items:center;color:var(--muted)}.legend svg{vertical-align:middle}
#wrap{position:absolute;top:var(--hh,52px);left:0;right:0;bottom:0;overflow:auto}
#wrap.withdrawer{right:460px}
svg#g{display:block}
.lane rect{fill:var(--lane)}.lane.odd rect{fill:var(--lane2)}.lane text{fill:var(--muted);font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase}
.node{cursor:pointer}.node .box{fill:var(--panel);stroke:var(--line);stroke-width:1}
.node .ph{fill:var(--chip)}.node .t1{fill:var(--fg);font-size:13px;font-weight:600}.node .t2{fill:var(--muted);font-size:11.5px}
.node:hover .box{stroke:var(--accent)}.node.sel .box{stroke:var(--accent);stroke-width:2.5}.node.hit .box{stroke:var(--accent2);stroke-width:2.5}
.node.dim{opacity:.28}
.edge path.v{fill:none;stroke:var(--edge);stroke-width:1.3}.edge.back path.v{stroke:var(--back);stroke-dasharray:5 4}
.edge.global path.v{stroke:var(--back);stroke-dasharray:1.5 3.5}
.edge path.h{fill:none;stroke:transparent;stroke-width:10;cursor:pointer}
.edge:hover path.v{stroke:var(--fg);stroke-width:2}.edge.out path.v{stroke:var(--accent);stroke-width:2}.edge.in path.v{stroke:var(--accent2);stroke-width:2}
.edge.dim{opacity:.12}
#tip{position:fixed;z-index:9;pointer-events:none;background:var(--panel);color:var(--fg);border:1px solid var(--line);box-shadow:0 2px 8px rgba(0,0,0,.18);
border-radius:5px;padding:6px 9px;max-width:420px;display:none}
#tip b{font-weight:600}
#drawer{position:absolute;top:var(--hh,52px);right:0;bottom:0;width:460px;background:var(--panel);border-left:1px solid var(--line);overflow:auto;padding:12px 16px 30px;display:none}
#drawer.open{display:block}#drawer h2{font-size:16px;margin:0 0 2px}#drawer h3{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin:16px 0 6px}
#drawer .x{float:right}
.kv{display:grid;grid-template-columns:90px 1fr;gap:2px 8px}.kv div:nth-child(odd){color:var(--muted)}
.note{background:var(--chip);border-radius:4px;padding:6px 8px;margin-top:8px}
.el{list-style:none;margin:0;padding:0}.el li{padding:4px 0;border-top:1px solid var(--line)}.el a{color:var(--accent);cursor:pointer;text-decoration:none;font-weight:600}
.el .k{font-size:11px;color:var(--muted)}
.shot{margin:0 0 12px}.shot img{width:100%;display:block;border-radius:4px;border:1px solid var(--line);background:#000}
.shot figcaption{font-size:12px;margin-top:3px}.shot code{color:var(--muted)}
.warn{color:var(--warn)}details.w{max-width:100%}details.w summary{cursor:pointer}details.w ul{margin:4px 0;padding-left:18px;max-height:200px;overflow:auto}
`;

// The page script. Plain ES2017, no library.
const SCRIPT = String.raw`
const D = JSON.parse(document.getElementById('flow-data').textContent);
const NS = 'http://www.w3.org/2000/svg';
const $ = s => document.querySelector(s);
const svg = $('#g'), wrap = $('#wrap'), tip = $('#tip'), drawer = $('#drawer');
const screenById = new Map(D.flow.screens.map(s => [s.id, s]));
const active = new Set(D.flow.groups.map(g => g.id));
let showBack = false, showGlobal = false, zoom = 1, selected = null, L = null, query = '';
const el = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; };
const h = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pats = s => (Array.isArray(s.pattern) ? s.pattern : [s.pattern || 'unknown']).join(' + ');
const ARROW = ' \u2192 ';

function fit(s, max) { return s.length > max ? s.slice(0, max - 1) + '\u2026' : s; }

function visibleEdge(e) {
  if (!L.nodes.has(e.from) || !L.nodes.has(e.to)) return false;
  if (e.kind === 'global') return showGlobal || (selected && (e.from === selected || e.to === selected));
  if (e.kind === 'back' && e.folded) return showBack;
  return true;
}

// Ports: the edges that leave (or enter) one side of a node spread over its height, sorted by
// the position of the other end, so parallel lines do not sit on top of each other.
function ports(edges) {
  const side = new Map();
  const add = (k, e, other) => { if (!side.has(k)) side.set(k, []); side.get(k).push({ e, other }); };
  for (const e of edges) {
    const a = L.nodes.get(e.from), b = L.nodes.get(e.to);
    e.mode = b.col > a.col ? 'fwd' : b.col === a.col ? 'same' : 'rev';
    if (e.mode === 'fwd') { add(e.from + '|R', e, b.y); add(e.to + '|L', e, a.y); }
    else if (e.mode === 'same') { add(e.from + '|R', e, b.y); add(e.to + '|R', e, a.y); }
    else { add(e.from + '|B', e, b.x); add(e.to + '|B', e, a.x); }
  }
  const pos = new Map();
  for (const [k, list] of side) {
    list.sort((p, q) => p.other - q.other);
    list.forEach((p, i) => pos.set(k + '|' + p.e.i + '|' + (k.startsWith(p.e.from + '|') ? 'f' : 't'), (i + 1) / (list.length + 1)));
  }
  return (node, s, e, end) => pos.get(node + '|' + s + '|' + e.i + '|' + end) || 0.5;
}

function edgePath(e, port) {
  const a = L.nodes.get(e.from), b = L.nodes.get(e.to), th = D.thumbH;
  if (e.mode === 'fwd') {
    const sy = a.y + th * port(e.from, 'R', e, 'f') + 4, ey = b.y + th * port(e.to, 'L', e, 't') + 4;
    const sx = a.x + a.w, ex = b.x - 2, dx = Math.max(30, (ex - sx) * 0.45);
    return 'M' + sx + ',' + sy + ' C' + (sx + dx) + ',' + sy + ' ' + (ex - dx) + ',' + ey + ' ' + ex + ',' + ey;
  }
  if (e.mode === 'same') {
    const sy = a.y + th * port(e.from, 'R', e, 'f'), ey = b.y + th * port(e.to, 'R', e, 't');
    const sx = a.x + a.w, ex = b.x + b.w + 2, bulge = 26 + Math.min(60, Math.abs(ey - sy) * 0.12);
    return 'M' + sx + ',' + sy + ' C' + (sx + bulge) + ',' + sy + ' ' + (ex + bulge) + ',' + ey + ' ' + ex + ',' + ey;
  }
  // Return edge: leave and enter by the bottom, curve below the two nodes.
  const sx = a.x + a.w * port(e.from, 'B', e, 'f'), ex = b.x + b.w * port(e.to, 'B', e, 't');
  const sy = a.y + a.h, ey = b.y + b.h + 2, low = Math.max(sy, ey) + 14 + Math.min(70, Math.abs(sx - ex) * 0.06);
  return 'M' + sx + ',' + sy + ' C' + sx + ',' + low + ' ' + ex + ',' + low + ' ' + ex + ',' + ey;
}

function draw() {
  L = layoutFlow(D.flow, { groups: [...active] });
  svg.innerHTML = '';
  const W = L.width + 80, H = L.height + 40;
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  svg.setAttribute('width', W * zoom); svg.setAttribute('height', H * zoom);
  const defs = el('defs', {}, svg);
  for (const [id, color] of [['a', 'var(--edge)'], ['ab', 'var(--back)'], ['ao', 'var(--accent)'], ['ai', 'var(--accent2)'], ['ah', 'var(--fg)']]) {
    const m = el('marker', { id: 'm' + id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, defs);
    el('path', { d: 'M0,0 L10,5 L0,10 z', fill: color }, m);
  }
  L.lanes.forEach((ln, i) => {
    const g = el('g', { class: 'lane' + (i % 2 ? ' odd' : '') }, svg);
    el('rect', { x: 0, y: ln.y, width: W, height: ln.h, rx: 0 }, g);
    el('text', { x: 12, y: ln.y + 18 }, g).textContent = ln.title + '  (' + [...L.nodes.values()].filter(n => n.lane === ln.id).length + ')';
  });
  const edges = D.edges.filter(visibleEdge);
  const port = ports(edges);
  const eg = el('g', {}, svg);
  for (const e of edges) {
    const back = e.mode === 'rev' || e.kind === 'back';
    const g = el('g', { class: 'edge' + (back ? ' back' : '') + (e.kind === 'global' ? ' global' : ''), 'data-i': e.i }, eg);
    const d = edgePath(e, port);
    const pv = el('path', { class: 'v', d, 'marker-end': 'url(#m' + (back || e.kind ? 'ab' : 'a') + ')' }, g);
    if (e.returns && !showBack) pv.setAttribute('marker-start', 'url(#ma)');
    el('path', { class: 'h', d }, g);
    g.addEventListener('mousemove', ev => showTip(ev, edgeTip(e)));
    g.addEventListener('mouseleave', hideTip);
    g.addEventListener('click', ev => { ev.stopPropagation(); openEdge(e); });
  }
  const ng = el('g', {}, svg);
  for (const [id, n] of L.nodes) {
    const s = screenById.get(id);
    const g = el('g', { class: 'node', 'data-id': id, transform: 'translate(' + n.x + ',' + n.y + ')' }, ng);
    el('rect', { class: 'box', x: -0.5, y: -0.5, width: n.w + 1, height: n.h + 1, rx: 5 }, g);
    const pic = D.pics[id];
    if (pic && D.images[pic]) el('image', { href: D.images[pic], x: 0, y: 0, width: n.w, height: D.thumbH, preserveAspectRatio: 'xMidYMid slice' }, g);
    else { el('rect', { class: 'ph', x: 0, y: 0, width: n.w, height: D.thumbH }, g); const t = el('text', { class: 't2', x: n.w / 2, y: D.thumbH / 2 + 4, 'text-anchor': 'middle' }, g); t.textContent = 'no state'; }
    el('text', { class: 't1', x: 6, y: D.thumbH + 15 }, g).textContent = fit(s.title || id, 22);
    el('text', { class: 't2', x: 6, y: D.thumbH + 29 }, g).textContent = fit((D.count[id] || 0) + (D.count[id] === 1 ? ' state' : ' states') + ' - ' + pats(s), 28);
    el('title', {}, g).textContent = (s.title || id) + '\n' + id;
    g.addEventListener('click', ev => { ev.stopPropagation(); select(id); });
  }
  applySel();
}

function edgeTip(e) {
  const a = screenById.get(e.from), b = screenById.get(e.to);
  let t = '<b>' + h(a.title) + ARROW + h(b.title) + '</b><br>' + h(e.via) + (e.input ? '<br><span class="muted">input: ' + h(e.input) + '</span>' : '');
  if (e.kind) t += '<br><span class="muted">kind: ' + h(e.kind) + '</span>';
  for (const r of e.returns || []) t += '<br><span class="muted">returns: ' + h(r.via) + (r.input ? ' (' + h(r.input) + ')' : '') + '</span>';
  if (e.note) t += '<br><span class="muted">' + h(e.note) + '</span>';
  return t;
}
function showTip(ev, html) { tip.innerHTML = html; tip.style.display = 'block'; const x = Math.min(ev.clientX + 14, innerWidth - tip.offsetWidth - 8); tip.style.left = x + 'px'; tip.style.top = (ev.clientY + 14) + 'px'; }
function hideTip() { tip.style.display = 'none'; }

function applySel() {
  const q = query.toLowerCase();
  svg.querySelectorAll('.node').forEach(g => {
    const id = g.dataset.id, s = screenById.get(id);
    const hit = q && (id.toLowerCase().includes(q) || (s.title || '').toLowerCase().includes(q));
    g.classList.toggle('sel', id === selected);
    g.classList.toggle('hit', !!hit);
    const linked = selected && (id === selected || D.edges.some(e => (e.from === selected && e.to === id) || (e.to === selected && e.from === id)));
    g.classList.toggle('dim', !!(selected && !linked) || !!(q && !hit && !selected));
  });
  svg.querySelectorAll('.edge').forEach(g => {
    const e = D.edges[+g.dataset.i];
    g.classList.toggle('out', selected === e.from);
    g.classList.toggle('in', selected === e.to);
    g.classList.toggle('dim', !!selected && e.from !== selected && e.to !== selected);
  });
}

// A redraw on each selection, because the menu edges of the selected screen become visible.
function select(id) {
  selected = id;
  draw();
  if (id) openScreen(id); else closeDrawer();
}

function link(id) { const s = screenById.get(id); return '<a data-go="' + h(id) + '">' + h(s ? s.title : id) + '</a>'; }
function edgeLi(e, other) {
  return '<li>' + link(other) + (e.kind ? ' <span class="k">(' + h(e.kind) + ')</span>' : '') + '<br>' + h(e.via) + (e.input ? ' <span class="k">' + h(e.input) + '</span>' : '') + '</li>';
}
function openScreen(id) {
  const s = screenById.get(id), outs = D.edges.filter(e => e.from === id), ins = D.edges.filter(e => e.to === id);
  let x = '<button class="b x" data-close>Close</button><h2>' + h(s.title) + '</h2><div class="muted"><code>' + h(id) + '</code></div>';
  x += '<div class="kv" style="margin-top:8px"><div>Group</div><div>' + h((D.flow.groups.find(g => g.id === s.group) || {}).title || s.group) + '</div>';
  x += '<div>Pattern</div><div>' + h(pats(s)) + '</div>';
  if (s.tabs) x += '<div>Tabs</div><div>' + h(s.tabs.join(', ')) + '</div>';
  x += '<div>States</div><div>' + (D.count[id] || 0) + '</div></div>';
  if (s.note) x += '<div class="note">' + h(s.note) + '</div>';
  x += '<h3>Leads to (' + outs.length + ')</h3><ul class="el">' + (outs.map(e => edgeLi(e, e.to)).join('') || '<li class="muted">nothing</li>') + '</ul>';
  x += '<h3>Reached from (' + ins.length + ')</h3><ul class="el">' + (ins.map(e => edgeLi(e, e.from)).join('') || '<li class="muted">nothing</li>') + '</ul>';
  x += '<h3>States</h3>';
  for (const st of D.screenStates[id] || []) {
    const m = D.states[st] || {};
    x += '<figure class="shot">' + (D.images[st] ? '<img alt="" src="' + D.images[st] + '">' : '<div class="note">no picture in the golden folder</div>') +
      '<figcaption>' + h(m.title || st) + ' <code>' + h(st) + '</code>' + (st === D.pics[id] ? ' <span class="muted">(default)</span>' : '') + '</figcaption></figure>';
  }
  if (!(D.screenStates[id] || []).length) x += '<div class="muted">No state of states.json belongs to this screen.</div>';
  openDrawer(x);
}
function openEdge(e) {
  let x = '<button class="b x" data-close>Close</button><h2>' + link(e.from) + ARROW + link(e.to) + '</h2>';
  x += '<div class="kv" style="margin-top:8px"><div>Via</div><div>' + h(e.via) + '</div><div>Input</div><div>' + h(e.input || '-') + '</div>';
  x += '<div>Kind</div><div>' + h(e.kind || 'forward') + '</div></div>';
  for (const r of e.returns || []) x += '<div class="note">Returns: ' + h(r.via) + (r.input ? ' (' + h(r.input) + ')' : '') + '</div>';
  if (e.note) x += '<div class="note">' + h(e.note) + '</div>';
  openDrawer(x);
}
function openDrawer(html) { drawer.innerHTML = html; drawer.classList.add('open'); wrap.classList.add('withdrawer'); drawer.scrollTop = 0; }
function closeDrawer() { drawer.classList.remove('open'); wrap.classList.remove('withdrawer'); }
drawer.addEventListener('click', ev => {
  const go = ev.target.closest('[data-go]'); if (go) { select(go.dataset.go); scrollToNode(go.dataset.go); return; }
  if (ev.target.closest('[data-close]')) select(null);
});
function scrollToNode(id) { const n = L.nodes.get(id); if (!n) return; wrap.scrollTo({ left: Math.max(0, n.x * zoom - 200), top: Math.max(0, n.y * zoom - 160) }); }
svg.addEventListener('click', () => select(null));
addEventListener('keydown', ev => { if (ev.key === 'Escape') select(null); });

// Header controls
const chips = $('#groups');
for (const g of D.flow.groups) {
  const b = document.createElement('button'); b.className = 'chip'; b.textContent = g.title; b.title = 'Show or hide this group';
  b.onclick = () => { if (active.has(g.id)) { if (active.size > 1) active.delete(g.id); } else active.add(g.id); b.classList.toggle('off', !active.has(g.id)); if (selected && !active.has(screenById.get(selected).group)) select(null); draw(); };
  chips.appendChild(b);
}
$('#only').onclick = () => { active.clear(); D.flow.groups.forEach(g => active.add(g.id)); chips.querySelectorAll('.chip').forEach(c => c.classList.remove('off')); draw(); };
$('#tback').onchange = ev => { showBack = ev.target.checked; draw(); };
$('#tglobal').onchange = ev => { showGlobal = ev.target.checked; draw(); };
$('#q').oninput = ev => { query = ev.target.value.trim(); applySel(); const first = query && [...L.nodes.keys()].find(id => svg.querySelector('.node.hit[data-id="' + CSS.escape(id) + '"]')); if (first) scrollToNode(first); };
const setZoom = z => { zoom = Math.max(0.3, Math.min(2, z)); svg.setAttribute('width', (L.width + 80) * zoom); svg.setAttribute('height', (L.height + 40) * zoom); $('#zv').textContent = Math.round(zoom * 100) + '%'; };
$('#zin').onclick = () => setZoom(zoom * 1.2); $('#zout').onclick = () => setZoom(zoom / 1.2);
$('#zfit').onclick = () => setZoom(Math.min(1, (wrap.clientWidth - 8) / (L.width + 80)));
const fixHeader = () => document.documentElement.style.setProperty('--hh', document.querySelector('header').offsetHeight + 'px');
addEventListener('resize', fixHeader); fixHeader();
draw();
setZoom(Math.max(0.75, Math.min(1, (wrap.clientWidth - 8) / (L.width + 80))));
`;

// data: { title, flow, edges (from drawEdges), images {stateId: uri}, pics {screenId: stateId},
//         screenStates {screenId: [stateId]}, states {id: {title}}, warnings, meta {date, golden, project} }
export function flowPage(data) {
  const count = Object.fromEntries(Object.entries(data.screenStates).map(([k, v]) => [k, v.length]));
  // Fold "back" edges into the plain edge they return along: one line, two arrowheads.
  const edges = data.edges.map(e => ({ ...e }));
  for (const e of edges) if (e.folded) { const f = edges.find(x => !x.kind && x.from === e.to && x.to === e.from); if (f) (f.returns = f.returns || []).push({ via: e.via, input: e.input }); }
  const payload = { flow: { ...data.flow, groups: data.flow.groups && data.flow.groups.length ? data.flow.groups : [...new Set(data.flow.screens.map(s => s.group || ''))].map(id => ({ id, title: id || '(no group)' })) },
    edges, images: data.images, pics: data.pics, screenStates: data.screenStates, states: data.states, count, thumbH: 90 };
  const nScreens = data.flow.screens.length, nEdges = data.edges.length, nGroups = payload.flow.groups.length;
  const nStates = Object.values(count).reduce((a, b) => a + b, 0);
  const warn = data.warnings || [];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(data.title)} - screen flow</title>
<style>${CSS}</style></head>
<body>
<header>
  <h1>Screen flow: ${esc(data.title)}</h1>
  <span class="muted">${nScreens} screens, ${nEdges} edges, ${nGroups} groups, ${nStates} states</span>
  <span class="sep"></span>
  <span class="chips" id="groups"></span><button class="b" id="only" title="Show every group">All</button>
  <span class="sep"></span>
  <label class="tg"><input type="checkbox" id="tback"> Back edges</label>
  <label class="tg"><input type="checkbox" id="tglobal"> Menu edges</label>
  <input type="search" id="q" placeholder="Find a screen">
  <span><button class="b" id="zout">-</button> <span id="zv" class="muted">100%</span> <button class="b" id="zin">+</button> <button class="b" id="zfit">Fit</button></span>
  <span class="legend">
    <span><svg width="34" height="10"><path d="M2,5 H30" stroke="var(--edge)" stroke-width="1.5"/></svg>forward</span>
    <span><svg width="34" height="10"><path d="M2,5 H30" stroke="var(--back)" stroke-width="1.5" stroke-dasharray="5 4"/></svg>return</span>
    <span><svg width="34" height="10"><path d="M2,5 H30" stroke="var(--back)" stroke-width="1.5" stroke-dasharray="1.5 3.5"/></svg>menu</span>
    <span>arrow at both ends = Back returns</span>
  </span>
  <span class="muted">Golden: ${esc(data.meta.golden || '-')}. Built ${esc(data.meta.date)}.</span>
  ${warn.length ? `<details class="w"><summary class="warn">${warn.length} data warning(s)</summary><ul>${warn.map(w => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}
</header>
<div id="wrap"><svg id="g" xmlns="http://www.w3.org/2000/svg"></svg></div>
<aside id="drawer"></aside>
<div id="tip"></div>
<script type="application/json" id="flow-data">${jsonForScript(payload)}</script>
<script>
${layoutFlow.toString()}
${SCRIPT}
</script>
</body></html>
`;
}
