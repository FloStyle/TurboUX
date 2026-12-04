// Layers rail of a live screen (spec 9.12): the element tree of the current state, as the page sends
// it in { tux: "tree", nodes }. A row selects its element in the page; a selection in the page marks
// its row. The panel draws IDs and paths as text only.
import { liveLayerRows } from './live-model.js';
import { lvH, lvEmpty } from './live-ui.js';

const LAYER_PAGE = 300;
// A repeated item ([*]) has one ID for all its instances: the 1-based index tells the rows apart.
export const liveLayerKey = n => (n && n.id ? (Number.isInteger(n.index) ? n.id + '#' + n.index : n.id) : (n && n.path) || null);

export function liveLayersPart(ctx) {
 const ui = { query: '', selected: null, limit: LAYER_PAGE };
 const views = new Set();
 function layers(container, message) {
  container.classList.add('lv');
  const nodes = message && (message.nodes || (message.tree && message.tree.nodes)) || null;
  const view = { container, mark: () => {} };
  for (const v of [...views]) if (v.container === container || !v.container.isConnected) views.delete(v);
  views.add(view);
  container.replaceChildren();
  const total = nodes ? nodes.length : 0;
  container.append(lvH('div', { class: 'lv-head' }, lvH('h2', null, 'Layers'), total ? lvH('span', { class: 'lv-sub' }, total + ' elements') : null));
  if (!nodes) { container.append(lvEmpty('Open the Live view of a screen to list its elements.')); return { select }; }
  if (!total) { container.append(lvEmpty('The page sent no element for this state.')); return { select }; }
  const search = lvH('input', { class: 'lv-input lv-search', type: 'search', placeholder: 'Find an ID, component or path', value: ui.query, 'aria-label': 'Find a layer' });
  const list = lvH('div', { class: 'lv-layers', role: 'tree', 'aria-label': 'Elements of the current state' });
  container.append(search, list);
  search.addEventListener('input', () => { ui.query = search.value; ui.limit = LAYER_PAGE; fill(); });
  function fill() {
   list.replaceChildren();
   const rows = liveLayerRows(nodes, ui.query);
   if (!rows.length) { list.append(lvEmpty('No element matches.')); return; }
   for (const n of rows.slice(0, ui.limit)) {
    const key = liveLayerKey(n);
    const label = n.id || n.path.split('>').pop().trim() || n.path;
    list.append(lvH('button', { type: 'button', class: 'lv-layer', role: 'treeitem', 'aria-level': n.depth + 1, 'aria-selected': String(key === ui.selected), 'data-key': key, title: (n.id ? n.id + '\n' : '') + n.path,
     style: 'padding-left:' + (4 + Math.min(n.depth, 12) * 10) + 'px', onclick: () => { ui.selected = key; mark(); ctx.hooks.selectElement(n.id || n.path, Number.isInteger(n.index) ? n.index : null); } },
     lvH('span', { class: 'lv-clip ' + (n.id ? 'lv-mono' : 'lv-mono lv-muted'), style: 'flex:1' }, label),
     n.inserted ? lvH('span', { class: 'lv-badge', 'data-kind': 'new', title: 'Inserted by override ' + n.inserted }, 'added') : null,
     n.component ? lvH('span', { class: 'lv-badge', title: 'Component ' + n.component }, n.component.split('.').pop()) : null));
   }
   if (rows.length > ui.limit) list.append(lvH('button', { type: 'button', class: 'lv-btn lv-btn-quiet lv-more', onclick: () => { ui.limit += LAYER_PAGE; fill(); } }, 'Show ' + Math.min(LAYER_PAGE, rows.length - ui.limit) + ' more of ' + (rows.length - ui.limit)));
  }
  function mark() {
   for (const b of list.querySelectorAll('.lv-layer')) b.setAttribute('aria-selected', String(b.dataset.key === ui.selected));
  }
  view.mark = () => { mark(); const b = list.querySelector('.lv-layer[aria-selected="true"]'); if (b) b.scrollIntoView({ block: 'nearest' }); };
  // Arrow keys move along the rows, as in a tree.
  list.addEventListener('keydown', e => {
   if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
   const items = [...list.querySelectorAll('.lv-layer')], i = items.indexOf(document.activeElement);
   if (i < 0) return;
   e.preventDefault();
   const next = items[Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
   next.focus();
  });
  fill();
  return { select };
 }
 // The page selected an element: mark its row in every Layers view. id: a row key (liveLayerKey), or an
 // element ID with its index.
 function select(id, index = null) {
  ui.selected = id ? (Number.isInteger(index) && !/#\d+$/.test(id) ? id + '#' + index : id) : null;
  for (const v of [...views]) { if (!v.container.isConnected) { views.delete(v); continue; } v.mark(); }
 }
 return { layers, select };
}
