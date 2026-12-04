
const T = JSON.parse(document.getElementById('tracker-data').textContent);
const IMG = T.images;
const $ = s => document.querySelector(s);
const h = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const GAME = { 'in-progress': 'in progress', 'older-version': 'older game version', 'none-known': 'not in game' };
const gameBadge = g => '<span class="badge g-' + h(g || 'none') + '">' + h(GAME[g] || g || 'not set') + '</span>';
const evBadge = e => e ? '<span class="badge ev ' + h(e) + '">' + h(e) + '</span>' : '<span class="na">not set</span>';
const groups = [...new Set(T.screens.map(s => s.group))];
const groupTitle = g => (T.groups.find(x => x.id === g) || {}).title || g;
let sortKey = 'order', sortDir = 1, openRow = null;

const cols = [
  ['pic', '', null], ['title', 'Screen', s => s.title], ['group', 'Group', s => groupTitle(s.group)],
  ['game', 'Game', s => s.game], ['evidence', 'Evidence', s => s.evidence], ['states', 'States', s => s.states],
  ['ids', 'IDs found', s => s.ids.defined ? s.ids.found / s.ids.defined : -1], ['contract', 'Contract', s => s.contract ? s.contract.revision : -1],
  ['lint', 'Lint e / w / i', s => s.lint ? s.lint.error * 1e6 + s.lint.warning * 1e3 + s.lint.info : -1],
  ['comments', 'Open comments', s => s.comments.open], ['prov', 'Provenance (rules used)', s => s.provenance.unknown + s.provenance['ai-placeholder'] * 100],
  ['issues', 'Issues', s => s.issues.length]];

function cell(s, k) {
  switch (k) {
    case 'pic': return '<td class="pic">' + (IMG[s.defaultState] ? '<img alt="" src="' + IMG[s.defaultState] + '">' : '<div class="ph">no picture</div>') + '</td>';
    case 'title': return '<td><b>' + h(s.title) + '</b><br><code class="muted">' + h(s.id) + '</code><br><span class="muted">' + h(s.pattern.join(' + ')) + '</span></td>';
    case 'group': return '<td>' + h(groupTitle(s.group)) + '</td>';
    case 'game': return '<td>' + gameBadge(s.game) + '</td>';
    case 'evidence': return '<td>' + evBadge(s.evidence) + '</td>';
    case 'states': return '<td class="num">' + s.states + (s.golden.failed ? ' <span class="bad">(' + s.golden.failed + ' failed)</span>' : '') + (s.states ? '' : ' <span class="warn">none</span>') + '</td>';
    case 'ids': {
      if (!s.ids.defined) return '<td class="na">no ID map</td>';
      let t = s.ids.found + ' / ' + s.ids.defined;
      if (s.ids.unresolved) t += '<br><span class="muted">' + s.ids.unresolved + ' not checkable offline</span>';
      if (s.ids.missing) t += '<br><span class="warn">' + s.ids.missing + ' not found</span>';
      return '<td class="num">' + t + '</td>';
    }
    case 'contract': return s.contract ? '<td>rev ' + h(s.contract.revision) + '<br><span class="muted">' + h(String(s.contract.date || '').slice(0, 10)) + '</span></td>' : '<td class="na">no contract</td>';
    case 'lint': return s.lint ? '<td class="num">' + (s.lint.error ? '<span class="bad">' + s.lint.error + '</span>' : 0) + ' / ' + (s.lint.warning ? '<span class="warn">' + s.lint.warning + '</span>' : 0) + ' / ' + s.lint.info + (s.lint.error + s.lint.warning + s.lint.info ? '<br><span class="muted">' + (s.lint.fresh ? s.lint.fresh + ' new' : 'all in baseline') + '</span>' : '') + '</td>' : '<td class="na">no lint run</td>';
    case 'comments': return '<td class="num">' + (s.comments.open || '<span class="muted">0</span>') + '</td>';
    case 'prov': {
      const p = s.provenance, parts = [];
      const add = (k, l, c) => { if (p[k]) parts.push('<span class="' + c + '" title="' + h(k) + ' rules used in this screen">' + l + ' ' + p[k] + '</span>'); };
      add('game', 'game', ''); add('authored', 'authored', ''); add('ai-accepted', 'AI ok', ''); add('ai-placeholder', 'AI', 'a'); add('unknown', 'unknown', 'u');
      if (s.unclassifiedAssets.length) parts.push('<span class="u" title="asset files with no provenance rule">no rule ' + s.unclassifiedAssets.length + '</span>');
      return '<td><div class="pv">' + (parts.join('') || '<span class="muted">-</span>') + '</div></td>';
    }
    case 'issues': { const n = s.issues.filter(i => i.state !== 'fixed' && i.state !== 'closed').length; return '<td class="num">' + (n ? '<b>' + n + '</b>' : '<span class="muted">0</span>') + '</td>'; }
  }
}

function details(s) {
  let x = '<div class="dgrid"><div>' + (IMG[s.defaultState] ? '<img alt="" src="' + IMG[s.defaultState] + '"><div class="muted">' + h(s.defaultState) + '</div>' : '') + '</div><div>';
  x += '<div class="kv"><div>Notes</div><div>' + (h(s.notes) || '<span class="na">none</span>') + '</div>';
  x += '<div>Game names</div><div>' + (s.native.map(n => '<span class="chip">' + h(n) + '</span>').join('') || '<span class="na">none named</span>') + '</div>';
  x += '<div>Owner</div><div>' + (h(s.owner) || '<span class="na">not set</span>') + '</div>';
  x += '<div>Golden</div><div>' + s.measured + ' of ' + s.states + ' states measured' + (s.golden.errors ? ', <span class="bad">' + s.golden.errors + ' page errors</span>' : '') + '</div>';
  if (s.contract) x += '<div>Contract</div><div>revision ' + h(s.contract.revision) + ', ' + h(s.contract.date || '') + (s.contract.elements != null ? ', ' + s.contract.elements + ' elements' : '') + '</div>';
  if (s.lint && Object.keys(s.lint.rules || {}).length) x += '<div>Lint rules</div><div>' + Object.entries(s.lint.rules).map(([r, n]) => '<span class="chip">' + h(r) + ' ' + n + '</span>').join('') + '</div>';
  if (s.ids.missingIds.length) x += '<div>IDs not found</div><div>' + s.ids.missingIds.map(i => '<span class="chip">' + h(i) + '</span>').join('') + '</div>';
  if (s.review.length) x += '<div>To review</div><div>' + s.review.map(k => '<span class="chip">' + h(k.replace(/^\w+:/, '')) + '</span>').join('') + '</div>';
  if (s.unclassifiedAssets.length) x += '<div>Assets, no rule</div><div>' + s.unclassifiedAssets.map(a => '<span class="chip">' + h(a) + '</span>').join('') + '</div>';
  x += '</div>';
  x += '<h3 style="font-size:13px;margin:12px 0 2px">Issues (' + s.issues.length + ')</h3>';
  x += s.issues.length ? '<ul class="iss">' + s.issues.map(i => '<li><b>' + h(i.id) + '</b> ' + (i.class ? '<span class="chip">class ' + h(i.class) + '</span>' : '') + '<span class="chip">' + h(i.state) + '</span> ' + h(i.text) + (i.source ? '<br><span class="muted">source: ' + h(i.source) + '</span>' : '') + '</li>').join('') + '</ul>' : '<div class="na">none recorded</div>';
  return x + '</div></div>';
}

function renderTable() {
  const g = $('#fg').value, e = $('#fe').value, gm = $('#fm').value, q = $('#fq').value.trim().toLowerCase();
  let rows = T.screens.map((s, i) => ({ s, i })).filter(({ s }) => (!g || s.group === g) && (!e || s.evidence === e) && (!gm || s.game === gm) &&
    (!q || (s.id + ' ' + s.title + ' ' + s.notes + ' ' + s.native.join(' ')).toLowerCase().includes(q)));
  if (sortKey !== 'order') { const f = cols.find(c => c[0] === sortKey)[2]; rows.sort((a, b) => { const x = f(a.s), y = f(b.s); return (x > y ? 1 : x < y ? -1 : a.i - b.i) * sortDir; }); }
  let x = '<thead><tr>' + cols.map(([k, l, f]) => '<th data-k="' + k + '"' + (f ? '' : ' class="nos"') + '>' + l + (sortKey === k ? ' <span class="ar">' + (sortDir > 0 ? '&#9650;' : '&#9660;') + '</span>' : '') + '</th>').join('') + '</tr></thead><tbody>';
  for (const { s } of rows) {
    x += '<tr class="row' + (openRow === s.id ? ' open' : '') + '" data-id="' + h(s.id) + '">' + cols.map(c => cell(s, c[0])).join('') + '</tr>';
    if (openRow === s.id) x += '<tr class="det"><td colspan="' + cols.length + '">' + details(s) + '</td></tr>';
  }
  $('#tbl').innerHTML = x + '</tbody>';
  $('#nrows').textContent = rows.length + ' of ' + T.screens.length + ' screens';
}
$('#tbl').addEventListener('click', ev => {
  const th = ev.target.closest('th[data-k]');
  if (th) { const k = th.dataset.k; if (!cols.find(c => c[0] === k)[2]) return; if (sortKey === k) sortDir = -sortDir; else { sortKey = k; sortDir = 1; } renderTable(); return; }
  const tr = ev.target.closest('tr.row'); if (tr) { openRow = openRow === tr.dataset.id ? null : tr.dataset.id; renderTable(); }
});
const fill = (sel, items, label) => { $(sel).innerHTML = '<option value="">' + label + '</option>' + items.map(([v, t]) => '<option value="' + h(v) + '">' + h(t) + '</option>').join(''); };
fill('#fg', groups.map(g => [g, groupTitle(g)]), 'All groups');
fill('#fe', ['E0', 'E1', 'E2', 'E3', 'E4', 'E5'].map(e => [e, e]), 'All evidence levels');
fill('#fm', Object.keys(GAME).map(k => [k, GAME[k]]), 'All game status');
for (const id of ['#fg', '#fe', '#fm']) $(id).onchange = renderTable;
$('#fq').oninput = renderTable;
document.querySelectorAll('[data-filter]').forEach(a => a.addEventListener('click', ev => { ev.preventDefault(); const [k, v] = a.dataset.filter.split('='); $(k).value = v; renderTable(); $('#screens').scrollIntoView(); }));
renderTable();
