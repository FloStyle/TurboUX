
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
