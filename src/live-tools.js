import { node } from './view.js';
// Live screens in the existing tools of the application (SPEC_TURBOUX2 section 9.10 and 9.12): user name,
// pulse and presence, the Layers tree, the Elements palette, the Inputs list, the Export entries.
// Pure helpers first (tested in node), then small DOM builders. Each server route of the wave is behind a
// capability check: a 404 marks the route absent, and the caller keeps the older behaviour.

// The user name of the live features. LIVE_USER_KEY_OLD is the key of the earlier builds, read once as a fallback.
export const LIVE_USER_KEY = 'turboux.user';
export const LIVE_USER_KEY_OLD = 'turboui.user';
// One name per export line: the packager exports the first name of a line only.
export const LIVE_TIMING = { pulse: 3000, presence: 10000, fallback: 5000, backoffMax: 30000 };
const LIVE_BACKOFF_MAX = LIVE_TIMING.backoffMax;
// Same type as the palette of the panels module (live-panel-assets.js), so a drag from either list drops.
export const LIVE_COMPONENT_TYPE = 'application/x-turboux-component';

export function liveInitials(name) {
  const words = String(name ?? '').trim().split(/[\s._@-]+/).filter(Boolean);
  if (!words.length) return '?';
  return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words.at(-1)[0]).toUpperCase();
}

// A failed call doubles the delay, up to 30 s. A good call returns to the base delay.
export function liveNextDelay(base, failures) { return failures > 0 ? Math.min(LIVE_BACKOFF_MAX, base * 2 ** failures) : base; }

// Client point -> design pixels of the 1920 x 1080 page, or null outside the stage.
export function liveDropPoint(clientX, clientY, rect, scale) {
  if (!rect || !(scale > 0)) return null;
  const x = (clientX - rect.left) / scale, y = (clientY - rect.top) / scale;
  if (x < 0 || y < 0 || x > 1920 || y > 1080) return null;
  return [Math.round(x), Math.round(y)];
}

// Pulse revisions -> the kinds that changed. With no per-kind revisions, every kind is stale.
export const LIVE_KINDS = ['feedback', 'overrides', 'provenance', 'tracker'];
export function liveChangedKinds(before, after) {
  if (!before) return [];
  if (before.revision === after.revision && JSON.stringify(before.revisions ?? null) === JSON.stringify(after.revisions ?? null)) return [];
  if (!after.revisions || !before.revisions) return [...LIVE_KINDS];
  const kinds = Object.keys({ ...before.revisions, ...after.revisions }).filter(kind => before.revisions[kind] !== after.revisions[kind]);
  return kinds.length ? kinds : [...LIVE_KINDS];
}

// Other users on a screen. The own name is left out; one entry per name.
export function livePresenceOn(presence, screen, self) {
  const seen = new Set(), out = [];
  for (const item of Array.isArray(presence) ? presence : []) {
    if (!item || typeof item.name !== 'string' || !item.name.trim() || item.name === self || item.screen !== screen || seen.has(item.name)) continue;
    seen.add(item.name); out.push(item);
  }
  return out;
}

// Intents of one state from the screen spec (9.5): an intent with no state list applies to every state.
export function liveIntentsOf(spec, state) {
  const intents = Array.isArray(spec?.intents) ? spec.intents : [];
  return intents.filter(item => item && (!Array.isArray(item.states) || !item.states.length || item.states.includes(state)));
}

// The concept to show: the open concept of the current state first, then any open one, then any.
export function livePickConcept(concepts, state) {
  const list = (Array.isArray(concepts) ? concepts : concepts?.concepts ?? []).filter(item => item && item.id && item.image);
  const open = list.filter(item => (item.status ?? 'open') === 'open');
  return open.find(item => item.state === state) ?? open[0] ?? list[0] ?? null;
}

export function liveDownload(name, text, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type })), link = node('a');
  link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Plain Layers list, used while the panels module has no layers() entry.
export function liveTreeList(container, message, selected, onSelect) {
  const nodes = Array.isArray(message?.nodes) ? message.nodes : [];
  container.replaceChildren();
  if (!nodes.length) { container.append(node('p', 'live-empty', message ? 'The page reports no element with an ID in this state.' : 'Waiting for the element tree of the page.')); return; }
  const list = node('div', 'live-tree'); list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', 'Elements of the current state');
  for (const item of nodes.slice(0, 600)) {
    const key = item.id ?? item.path ?? '';
    const row = node('button', 'live-tree-row'); row.type = 'button'; row.dataset.id = key; row.setAttribute('role', 'option');
    row.style.paddingLeft = 6 + Math.min(12, Number(item.depth) || 0) * 12 + 'px';
    row.append(node('span', 'live-tree-id', item.id ?? item.path ?? '?'));
    if (item.component) row.append(node('small', '', item.component));
    if (item.inserted) row.append(node('small', 'live-tree-new', 'inserted'));
    row.title = [item.id, item.path, item.component].filter(Boolean).join(' \u00b7 ');
    row.setAttribute('aria-selected', String(key === selected));
    row.onclick = () => onSelect(key);
    list.append(row);
  }
  if (nodes.length > 600) list.append(node('p', 'live-empty', (nodes.length - 600) + ' more elements are not listed.'));
  container.append(list);
}
export function liveTreeMark(container, id) {
  for (const row of container.querySelectorAll('.live-tree-row')) { const on = row.dataset.id === id; row.setAttribute('aria-selected', String(on)); if (on) row.scrollIntoView({ block: 'nearest' }); }
}

// Plain palette of the component registry (9.2), used while the panels module has no palette() entry.
export function livePaletteList(container, components, { insert, status }) {
  container.replaceChildren(node('h2', '', 'Elements'), node('p', 'live-empty', 'Components of this project. Click to insert in the Live view, or drag onto the page. Edit mode turns on.'));
  const search = node('input'); search.type = 'search'; search.placeholder = 'Find a component'; search.setAttribute('aria-label', 'Find a component');
  const list = node('div', 'live-palette');
  const draw = () => {
    const query = search.value.trim().toLowerCase();
    list.replaceChildren(...components.filter(item => (item.id + ' ' + (item.title ?? '') + ' ' + (item.pattern ?? '')).toLowerCase().includes(query)).map(item => {
      const button = node('button', 'live-palette-item'); button.type = 'button'; button.draggable = true; button.dataset.component = item.id;
      button.append(node('strong', '', item.title ?? item.id), node('small', '', [item.id, item.status, Object.keys(item.instances ?? {}).length ? Object.keys(item.instances).length + ' screens' : ''].filter(Boolean).join(' \u00b7 ')));
      if (!item.template) { button.disabled = true; button.title = 'No template captured for this component yet.'; }
      button.onclick = () => insert(item.id, null);
      button.ondragstart = event => { event.dataTransfer.setData(LIVE_COMPONENT_TYPE, item.id); event.dataTransfer.setData('text/plain', 'component:' + item.id); event.dataTransfer.effectAllowed = 'copy'; };
      return button;
    }));
    if (!list.children.length) list.append(node('p', 'live-empty', components.length ? 'No component matches.' : 'The registry is empty. Run the components job (Share or Components panel) first.'));
  };
  search.oninput = draw; draw();
  container.append(search, list);
  if (status) container.append(node('p', 'live-empty', status));
}

// Inputs of the current state, pad and key per intent.
export function liveInputsList(container, { screen, state, intents, reason }) {
  container.replaceChildren(node('h3', '', 'Inputs \u00b7 ' + (state ?? screen ?? '')));
  if (!intents?.length) { container.append(node('p', 'live-empty', reason || 'No intent is declared for this state.')); return; }
  const table = node('table', 'live-inputs-table'), head = node('tr');
  for (const label of ['Intent', 'Pad', 'Key']) head.append(node('th', '', label));
  table.append(head);
  for (const item of intents) {
    const row = node('tr'); row.title = item.source ? 'Source: ' + item.source : '';
    row.append(node('td', '', item.label ?? item.id ?? ''), node('td', 'live-code', item.pad ?? '-'), node('td', 'live-code', item.key ?? '-'));
    table.append(row);
  }
  container.append(table);
}
