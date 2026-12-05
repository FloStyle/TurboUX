// HTML of the tracker page: one self-contained file, no network. The page answers three
// questions of the UI owner first (in the game, missing, AI content to review), then gives the
// table per screen, the review list and the open comments.
import { esc, jsonForScript } from './flow-page.mjs';

const CSS = `
:root{--bg:#f5f6f8;--panel:#fff;--fg:#1b2130;--muted:#5f6877;--line:#dde1e8;--soft:#eef1f5;--accent:#2563eb;
--ok:#15803d;--okbg:#dcfce7;--prog:#1d4ed8;--progbg:#dbeafe;--old:#92400e;--oldbg:#fef3c7;--none:#6b7280;--nonebg:#eceef2;
--warn:#b45309;--bad:#b91c1c;--badbg:#fee2e2;--bar:#94a3b8;--barhi:#2563eb}
@media (prefers-color-scheme:dark){:root{--bg:#13161b;--panel:#1b1f27;--fg:#e4e8ee;--muted:#98a1af;--line:#2e3543;--soft:#222834;--accent:#6aa7ff;
--ok:#86efac;--okbg:#173524;--prog:#93c5fd;--progbg:#1b2c4a;--old:#fcd34d;--oldbg:#3a2e12;--none:#a3aab6;--nonebg:#2a303b;
--warn:#fbbf24;--bad:#fca5a5;--badbg:#3f1d1d;--bar:#4b5563;--barhi:#6aa7ff}}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
a{color:var(--accent)}main{max-width:1880px;margin:0 auto;padding:14px 20px 40px}
h1{font-size:18px;margin:0}h2{font-size:15px;margin:26px 0 8px}.muted{color:var(--muted)}code{font-size:12px}
.top{display:flex;gap:14px;align-items:baseline;flex-wrap:wrap}
.qs{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-top:12px}
.q{background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:10px 14px}
.q h3{margin:0 0 6px;font-size:13px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
.q .big{font-size:24px;font-weight:600;line-height:1.1}.q ul{margin:6px 0 0;padding-left:18px}.q li{margin:1px 0}
.stats{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.st{background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:6px 12px;min-width:110px}
.st b{display:block;font-size:18px}.st span{color:var(--muted);font-size:12px}
.hist{display:flex;gap:4px;align-items:flex-end;margin-top:6px}.hist div{width:26px;text-align:center;font-size:11px;color:var(--muted)}
.hist i{display:block;background:var(--bar);margin:0 auto 2px;width:18px;border-radius:2px 2px 0 0}.hist i.hi{background:var(--barhi)}
.filters{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:6px 0 8px}
select,input[type=search]{border:1px solid var(--line);background:var(--panel);color:var(--fg);border-radius:4px;padding:3px 6px;font:inherit}
table{border-collapse:collapse;width:100%;background:var(--panel);border:1px solid var(--line)}
th,td{padding:5px 8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{position:sticky;top:0;background:var(--soft);font-weight:600;font-size:12px;white-space:nowrap;cursor:pointer;user-select:none;z-index:1}
th.nos{cursor:default}th .ar{color:var(--muted)}
tr.row{cursor:pointer}tr.row:hover td{background:var(--soft)}tr.open td{background:var(--soft)}
td.pic{width:140px;padding:4px}td.pic img{width:128px;height:72px;object-fit:cover;display:block;border-radius:3px;background:#000}
.ph{width:128px;height:72px;border-radius:3px;background:var(--soft);display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:11px}
.badge{display:inline-block;border-radius:10px;padding:0 8px;font-size:12px;font-weight:600;white-space:nowrap}
.g-in-progress{color:var(--prog);background:var(--progbg)}.g-older-version{color:var(--old);background:var(--oldbg)}.g-none-known,.g-none{color:var(--none);background:var(--nonebg)}
.ev{color:var(--fg);background:var(--soft)}.ev.E2,.ev.E3,.ev.E4,.ev.E5{color:var(--ok);background:var(--okbg)}
.num{text-align:right;white-space:nowrap}.na{color:var(--muted);font-style:italic}.bad{color:var(--bad)}.warn{color:var(--warn)}
.pv{display:flex;gap:3px;flex-wrap:wrap}.pv span{font-size:11px;border-radius:3px;padding:0 4px;background:var(--soft);white-space:nowrap}
.pv .u{color:var(--old);background:var(--oldbg)}.pv .a{color:var(--bad);background:var(--badbg)}
tr.det td{background:var(--panel);padding:10px 14px 14px}
.dgrid{display:grid;grid-template-columns:400px 1fr;gap:16px}.dgrid img{width:384px;border-radius:4px;border:1px solid var(--line);display:block}
.kv{display:grid;grid-template-columns:130px 1fr;gap:3px 10px}.kv>div:nth-child(odd){color:var(--muted)}
ul.iss{margin:4px 0;padding-left:18px}ul.iss li{margin:3px 0}
.chip{display:inline-block;background:var(--soft);border-radius:3px;padding:0 5px;margin:1px 2px 1px 0;font-size:12px}
details summary{cursor:pointer}
`;

const SCRIPT = String.raw`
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
`;

const GAME_TEXT = { 'in-progress': 'in progress', 'older-version': 'older game version', 'none-known': 'not in game' };

function questions(t) {
  const S = t.screens, T = t.totals;
  const inProg = S.filter(s => s.game === 'in-progress'), older = S.filter(s => s.game === 'older-version'), none = S.filter(s => s.game === 'none-known');
  // The card answers 'what is in the game': E0 and E1 are mockup-side levels, so the count starts at E2.
  const above = S.filter(s => s.evidence && s.evidence !== 'E0' && s.evidence !== 'E1');
  const noState = S.filter(s => !s.states), noIds = S.filter(s => !s.ids.defined), noContract = S.filter(s => !s.contract);
  const ai = t.review.filter(r => r.provenance === 'ai-placeholder'), unk = t.review.filter(r => r.provenance === 'unknown');
  const reviewScreens = new Set(t.review.flatMap(r => r.screens));
  return `<div class="qs">
  <div class="q"><h3>What is in the game?</h3>
    <div class="big">${inProg.length} <span class="muted" style="font-size:14px;font-weight:400">of ${S.length} screens in progress</span></div>
    <ul>${inProg.map(s => `<li>${esc(s.title)} <span class="muted">(${s.issues.length} issue(s), ${esc(s.evidence || '-')})</span></li>`).join('')}</ul>
    <div style="margin-top:6px">${above.length ? `${above.length} screen(s) proven in the game (E2 or above).` : '<b>No screen is proven in the game (E2 or above)</b>: no geometry diff or runtime capture is recorded.'}</div>
    <div class="muted">${older.length} screens have an older game version named in the mockup sources (not this design). <a href="#" data-filter="#fm=older-version">Show</a></div></div>
  <div class="q"><h3>What is missing?</h3>
    <div class="big">${none.length + older.length} <span class="muted" style="font-size:14px;font-weight:400">screens with no integration work</span></div>
    <ul>
      <li>${none.length} with no game screen named in the sources <a href="#" data-filter="#fm=none-known">show</a></li>
      <li>${noContract.length} of ${S.length} with no frozen contract</li>
      <li>${noIds.length} of ${S.length} with no element ID map</li>
      <li>${noState.length} with no golden state${noState.length ? ': ' + noState.map(s => esc(s.title)).join(', ') : ''}</li>
      <li>${T.issues.open} open issue(s) recorded</li>
      <li>${T.lint ? `lint: ${T.lint.error} error(s), ${T.lint.warning} warning(s), ${T.lint.info} info; ${T.lint.fresh} not in the accepted baseline; ${T.lint.project.error + T.lint.project.warning + T.lint.project.info} not tied to one screen` : 'no lint run given (--lint)'}</li>
    </ul></div>
  <div class="q"><h3>AI content nobody reviewed</h3>
    <div class="big">${ai.length + unk.length} <span class="muted" style="font-size:14px;font-weight:400">provenance rules to review</span></div>
    <ul><li>${ai.length} marked ai-placeholder</li><li>${unk.length} marked unknown (source not stated)</li>
      <li>used in ${reviewScreens.size} of ${S.length} screens; ${t.review.filter(r => r.resolved === null).length} not seen in the golden states, ${t.review.filter(r => r.resolved === false).length} not resolvable offline</li>
      <li>${T.provenanceRules['ai-accepted']} rule(s) ai-accepted by the owner</li></ul>
    <div style="margin-top:4px"><a href="#review">Go to the review list</a></div></div>
</div>`;
}

function stats(t) {
  const T = t.totals;
  const max = Math.max(1, ...Object.values(T.evidence));
  const hist = Object.entries(T.evidence).map(([e, n]) => `<div title="${n} screen(s) at ${e}"><i class="${n ? 'hi' : ''}" style="height:${Math.round(26 * n / max) + 1}px"></i>${e}<br>${n}</div>`).join('');
  const pr = T.provenanceRules;
  const st = (b, s) => `<div class="st"><b>${b}</b><span>${s}</span></div>`;
  return `<div class="stats">
  ${st(T.screens, 'screens')}
  ${st(T.states, `states (${T.goldenStates} in golden${T.goldenFailed ? `, ${T.goldenFailed} failed` : ''})`)}
  ${st(T.ids, `element IDs in ${T.idMaps} maps`)}
  ${st(`${T.contracts} / ${T.screens}`, 'screens with a contract')}
  ${st(T.comments.open, `open comments (${T.comments.total} total)`)}
  ${st(T.issues.open, 'open issues')}
  <div class="st"><b>${pr.game} / ${pr.authored} / ${pr['ai-placeholder']} / ${pr['ai-accepted']} / ${pr.unknown}</b><span>provenance rules: game / authored / AI / AI ok / unknown</span></div>
  <div class="st"><span>Evidence per screen</span><div class="hist">${hist}</div></div>
  <div class="st"><b>${Object.entries(T.game).map(([k, n]) => `${n}`).join(' / ')}</b><span>${Object.keys(T.game).map(k => GAME_TEXT[k] || k).join(' / ')}</span></div>
</div>`;
}

function reviewTable(t) {
  const title = new Map(t.screens.map(s => [s.id, s.title]));
  const rows = t.review.map(r => {
    let use;
    if (r.resolved) use = r.screens.map(s => `<span class="chip" title="${esc(s)}">${esc(title.get(s) || s)}</span>`).join('') + `<div class="muted">${r.elements} element(s) in the golden states${r.files.length ? ', ' + r.files.length + ' file(s)' : ''}</div>`;
    else if (r.resolved === false) use = '<span class="warn">use not resolved</span><div class="muted">The selector needs attributes or pseudo-classes that the golden geometry does not keep.</div>';
    else use = '<span class="na">not seen in any golden state</span>' + (r.sourceFiles.length ? `<div class="muted">${r.sourceFiles.length} matching path(s) named in ${r.sourceIn.map(esc).join(', ')}</div>` : '<div class="muted">use not resolved</div>');
    const files = r.files.length ? `<details><summary class="muted">${r.files.length} file(s)</summary>${r.files.map(f => `<div><code>${esc(f)}</code></div>`).join('')}</details>` : '';
    return `<tr><td><span class="badge ${r.provenance === 'ai-placeholder' ? 'g-none' : 'g-older-version'}">${esc(r.provenance)}</span></td><td>${esc(r.kind)}</td><td><code>${esc(r.match)}</code>${files}</td><td>${esc(r.standsFor)}</td><td class="muted">${esc(r.hint)}</td><td>${use}</td></tr>`;
  }).join('');
  return `<table><thead><tr><th class="nos">Provenance</th><th class="nos">Kind</th><th class="nos">Asset glob or selector</th><th class="nos">Stands for</th><th class="nos">Hint</th><th class="nos">Used in</th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="na">No ai-placeholder or unknown entry in provenance.json.</td></tr>'}</tbody></table>`;
}

function commentsBlock(t) {
  const open = t.comments.filter(c => c.status === 'open');
  if (!t.comments.length) return '<div class="na">No feedback file in the project (feedback folder empty or missing). Comments come from the overlay export, imported with "tux feedback import".</div>';
  if (!open.length) return `<div class="muted">${t.comments.length} comment(s), none open.</div>`;
  const by = new Map();
  for (const c of open) { if (!by.has(c.elementId)) by.set(c.elementId, []); by.get(c.elementId).push(c); }
  return [...by.keys()].sort().map(id => `<div style="margin:8px 0"><code><b>${esc(id)}</b></code> <span class="muted">${esc(by.get(id)[0].screen || 'screen not resolved')}</span><ul class="iss">${by.get(id).map(c => `<li>${esc(c.text)} <span class="muted">- ${esc(c.author || '')}, ${esc(String(c.createdAt || '').slice(0, 10))}, state ${esc(c.stateKey || '')}</span></li>`).join('')}</ul></div>`).join('');
}

// data: { tracker (from buildTracker), groups, images {stateId: uri}, meta {date, golden, lint, title} }
export function trackerPage({ tracker, groups, images, meta }) {
  const payload = { screens: tracker.screens, groups, images };
  const warn = tracker.warnings || [];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(meta.title)} - integration tracker</title>
<style>${CSS}</style></head>
<body><main>
<div class="top"><h1>Integration tracker: ${esc(meta.title)}</h1>
<span class="muted">Built ${esc(meta.date)}. Golden: ${esc(meta.golden || 'none')}. Lint: ${esc(meta.lint || 'no lint run')}. Status: ${esc(meta.status || 'no status.json')}.</span></div>
${questions(tracker)}
${stats(tracker)}
<h2 id="screens">Screens</h2>
<div class="filters"><select id="fg"></select><select id="fe"></select><select id="fm"></select><input type="search" id="fq" placeholder="Search screens, notes, game names"><span id="nrows" class="muted"></span>
<span class="muted">Click a row for notes, game names and issues. Click a header to sort.</span></div>
<table id="tbl"></table>
<h2 id="review">AI content and unknown provenance to review (${tracker.review.length})</h2>
<div class="muted" style="margin-bottom:6px">Each entry of provenance.json with the value ai-placeholder or unknown. "Used in" comes from the golden geometry: <code>src</code> and <code>backgroundImage</code> for an asset glob, the CSS selector for an element rule.</div>
${reviewTable(tracker)}
<h2>Open feedback comments (${tracker.totals.comments.open})</h2>
${commentsBlock(tracker)}
${warn.length ? `<h2>Data warnings (${warn.length})</h2><ul>${warn.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
</main>
<script type="application/json" id="tracker-data">${jsonForScript(payload)}</script>
<script>${SCRIPT}</script>
</body></html>
`;
}
