// Screen contract (SPEC section 12): build it from a golden set with element IDs, compare two
// revisions by element ID, and write the readable pack. Pure functions: no browser, no disk
// writes, so the tests can run them on small objects.
import { elementsForScreen } from './id-map.mjs';
import { visibilityMap, ancestorIdMap, escMd, fmtRect } from './geom-util.mjs';
import { elementAssetRefs, resolveAssetRef, provenanceOf } from './asset-index.mjs';

export const CONTRACT_FORMAT = 'turboux-contract';
const STYLE_KEYS = ['color', 'backgroundColor', 'backgroundImage', 'fontFamily', 'fontSize', 'fontWeight', 'opacity', 'borderRadius', 'visibility'];

// States of the golden set where the screen map was active at capture time.
export function statesOfScreen(golden, screen) {
  return golden.ids.filter(id => (golden.geom(id).idScreens || []).includes(screen));
}

export function buildContract({ screen, maps, golden, stateIds, stateTitles = {}, provenance = null, assetIndex = null, lintCounts = {}, revision = 1, date = new Date().toISOString(), tool = 'tux' }) {
  const defs = elementsForScreen(maps, screen);
  const states = stateIds.map(id => ({ id, title: stateTitles[id] || '', stateKey: golden.geom(id).stateKey ?? null }));
  const perDef = new Map(defs.map(d => [d.id, {}]));
  const unmapped = {};
  const assets = new Map();
  for (const sid of stateIds) {
    const g = golden.geom(sid);
    const vis = visibilityMap(g);
    const anc = ancestorIdMap(g);
    let un = 0;
    for (const e of g.elements) {
      const v = vis.get(e);
      if (v && !e.id && !anc.get(e)) un++;
      if (v) for (const ref of elementAssetRefs(e)) {
        const a = resolveAssetRef(ref, assetIndex);
        if (a.kind === 'file' || a.kind === 'embedded') assets.set(a.path, true);
      }
      if (!e.id || !perDef.has(e.id)) continue;
      const slot = perDef.get(e.id);
      (slot[sid] = slot[sid] || []).push({
        n: e.idn ?? 0,
        rect: e.rect,
        text: e.text || '',
        style: Object.fromEntries(STYLE_KEYS.filter(k => e.style && e.style[k] !== undefined).map(k => [k, e.style[k]])),
        visible: !!v,
      });
    }
    unmapped[sid] = un;
  }
  const elements = [], absent = [];
  for (const d of defs) {
    const slot = perDef.get(d.id);
    const st = {};
    let repeat = 0;
    for (const sid of stateIds) {
      const list = (slot[sid] || []).sort((a, b) => a.n - b.n).map(({ n, ...rest }) => rest);
      if (list.length) { st[sid] = list; repeat = Math.max(repeat, list.length); }
    }
    if (!repeat) { absent.push(d.id); continue; }
    elements.push({ id: d.id, component: d.component || null, selector: d.selector, map: d.map, repeat, states: st });
  }
  const assetList = [...assets.keys()].sort().map(path => {
    const rec = provenanceOf(path, provenance);
    return { path, provenance: rec ? rec.provenance : 'none', standsFor: rec ? rec.standsFor || null : null };
  });
  return {
    format: CONTRACT_FORMAT, version: 1, screen, revision, date,
    source: { sha256: (golden.index.source && golden.index.source.sha256) || null, golden: golden.index.date || null },
    tool, states, elements, absent, assets: assetList, unmapped, lint: lintCounts,
  };
}

const sameRect = (a, b, eps) => (!a && !b) || (a && b && a.every((v, i) => Math.abs(v - b[i]) <= eps));

// Change list from contract a (old) to contract b (new), by element ID and state.
// Each change: { kind, id?, state?, n?, from?, to?, prop? }. kind: state-added, state-removed,
// element-added, element-removed, count, moved, restyled, text, shown, hidden, asset-added, asset-removed, provenance.
export function diffContracts(a, b, { eps = 0.01 } = {}) {
  const out = [];
  const sa = new Set(a.states.map(s => s.id)), sb = new Set(b.states.map(s => s.id));
  for (const s of sa) if (!sb.has(s)) out.push({ kind: 'state-removed', state: s });
  for (const s of sb) if (!sa.has(s)) out.push({ kind: 'state-added', state: s });
  const ea = new Map(a.elements.map(e => [e.id, e])), eb = new Map(b.elements.map(e => [e.id, e]));
  for (const id of ea.keys()) if (!eb.has(id)) out.push({ kind: 'element-removed', id });
  for (const id of eb.keys()) if (!ea.has(id)) out.push({ kind: 'element-added', id, component: eb.get(id).component });
  for (const [id, x] of ea) {
    const y = eb.get(id);
    if (!y) continue;
    for (const s of sb) {
      if (!sa.has(s)) continue;
      const la = x.states[s] || [], lb = y.states[s] || [];
      if (la.length !== lb.length) out.push({ kind: 'count', id, state: s, from: la.length, to: lb.length });
      for (let n = 0; n < Math.min(la.length, lb.length); n++) {
        const p = la[n], q = lb[n];
        if (p.visible !== q.visible) out.push({ kind: q.visible ? 'shown' : 'hidden', id, state: s, n });
        if (!sameRect(p.rect, q.rect, eps)) out.push({ kind: 'moved', id, state: s, n, from: p.rect, to: q.rect });
        if (p.text !== q.text) out.push({ kind: 'text', id, state: s, n, from: p.text, to: q.text });
        for (const k of new Set([...Object.keys(p.style || {}), ...Object.keys(q.style || {})])) {
          if ((p.style || {})[k] !== (q.style || {})[k]) out.push({ kind: 'restyled', id, state: s, n, prop: k, from: (p.style || {})[k], to: (q.style || {})[k] });
        }
      }
    }
  }
  const aa = new Map((a.assets || []).map(x => [x.path, x])), ab = new Map((b.assets || []).map(x => [x.path, x]));
  for (const p of aa.keys()) if (!ab.has(p)) out.push({ kind: 'asset-removed', id: p });
  for (const [p, x] of ab) {
    if (!aa.has(p)) out.push({ kind: 'asset-added', id: p, to: x.provenance });
    else if (aa.get(p).provenance !== x.provenance) out.push({ kind: 'provenance', id: p, from: aa.get(p).provenance, to: x.provenance });
  }
  out.push(...diffSections(a, b));
  return out;
}

// Sections added by the screen spec (live-contract.md 9.5): format, intents, data, focus, bindings, tokens.
// A contract of version 1 has none of them: the first revision with them is a change of format.
function diffSections(a, b) {
  const out = [];
  const va = a.version || 1, vb = b.version || 1;
  if (va !== vb) out.push({ kind: 'format', from: va, to: vb });
  const ia = new Map(((a.spec && a.spec.intents) || []).map(i => [i.id, i])), ib = new Map(((b.spec && b.spec.intents) || []).map(i => [i.id, i]));
  for (const id of ia.keys()) if (!ib.has(id)) out.push({ kind: 'intent-removed', id });
  for (const [id, i] of ib) {
    const o = ia.get(id);
    if (!o) { out.push({ kind: 'intent-added', id, to: `${i.label} (${[i.pad, i.key].filter(Boolean).join(', ') || 'no input'})` }); continue; }
    for (const k of ['label', 'pad', 'key']) if ((o[k] || null) !== (i[k] || null)) out.push({ kind: 'intent-changed', id, prop: k, from: o[k] || null, to: i[k] || null });
  }
  for (const k of ['data', 'focus', 'dependencies']) {
    const x = JSON.stringify((a.spec && a.spec[k]) ?? null), y = JSON.stringify((b.spec && b.spec[k]) ?? null);
    if (a.spec && b.spec && x !== y) out.push({ kind: 'spec', prop: k });
  }
  if (a.bindings && b.bindings && JSON.stringify(a.bindings) !== JSON.stringify(b.bindings)) out.push({ kind: 'bindings' });
  const ta = (a.tokens && a.tokens.elements) || null, tb = (b.tokens && b.tokens.elements) || null;
  if (ta && tb) for (const [id, row] of Object.entries(tb)) for (const [prop, v] of Object.entries(row)) {
    const o = ta[id] && ta[id][prop];
    if (o && (o.token || null) !== (v.token || null)) out.push({ kind: 'token', id, prop, from: o.token || 'raw ' + o.value, to: v.token || 'raw ' + v.value });
  }
  return out;
}

const show = v => (Array.isArray(v) ? fmtRect(v) : v === undefined || v === null ? '-' : `"${v}"`);

// Readable list. Changes with the same element, kind and values are one line with the list of states,
// because one CSS change usually moves the same element in each state.
export function diffMarkdown(changes, a, b) {
  const lines = [`# Contract diff: ${a.screen}, revision ${a.revision} to ${b.revision}`, '',
    `From ${a.date} (source ${String(a.source && a.source.sha256 || '-').slice(0, 12)}) to ${b.date} (source ${String(b.source && b.source.sha256 || '-').slice(0, 12)}).`, ''];
  if (!changes.length) { lines.push('No change.'); return lines.join('\n') + '\n'; }
  const groups = new Map();
  for (const c of changes) {
    const sig = JSON.stringify([c.kind, c.id, c.n, c.prop, c.from, c.to]);
    if (!groups.has(sig)) groups.set(sig, { ...c, states: [] });
    if (c.state) groups.get(sig).states.push(c.state);
  }
  const order = ['format', 'state-added', 'state-removed', 'element-added', 'element-removed', 'count', 'shown', 'hidden', 'moved', 'restyled', 'text', 'asset-added', 'asset-removed', 'provenance', 'intent-added', 'intent-removed', 'intent-changed', 'spec', 'bindings', 'token'];
  const title = { 'state-added': 'States added', 'state-removed': 'States removed', 'element-added': 'Elements added', 'element-removed': 'Elements removed', count: 'Instance count changed', shown: 'Elements shown', hidden: 'Elements hidden', moved: 'Elements moved or resized', restyled: 'Elements restyled', text: 'Text changed', 'asset-added': 'Assets added', 'asset-removed': 'Assets removed', provenance: 'Provenance changed', format: 'Contract format changed', 'intent-added': 'Input intents added', 'intent-removed': 'Input intents removed', 'intent-changed': 'Input intents changed', spec: 'Screen spec changed', bindings: 'Bindings changed', token: 'Token of a style value changed' };
  lines.push(`${changes.length} change(s) in ${groups.size} group(s).`, '');
  for (const kind of order) {
    const list = [...groups.values()].filter(g => g.kind === kind);
    if (!list.length) continue;
    lines.push(`## ${title[kind]}`, '');
    for (const g of list) {
      // "#n" names the instance of a repeated ID; a single element needs no index.
      const idx = g.n !== undefined && (g.n > 0 || /\[\*\]/.test(g.id || '')) ? '#' + g.n : '';
      const who = g.id ? `\`${g.id}${idx}\`` : '';
      const where = !g.id ? '' : g.states.length ? ` in ${g.states.length > 4 ? g.states.length + ' states (' + g.states.slice(0, 4).join(', ') + ', ...)' : g.states.join(', ')}` : g.state ? ` ${g.state}` : '';
      let what = '';
      if (kind === 'moved') what = `: ${fmtRect(g.from)} -> ${fmtRect(g.to)} (delta ${g.from && g.to ? g.to.map((v, i) => Math.round((v - g.from[i]) * 100) / 100).join(', ') : '-'})`;
      else if (kind === 'restyled') what = `: ${g.prop} ${escMd(show(g.from))} -> ${escMd(show(g.to))}`;
      else if (kind === 'text') what = `: ${escMd(show(g.from))} -> ${escMd(show(g.to))}`;
      else if (kind === 'count') what = `: ${g.from} -> ${g.to} instance(s)`;
      else if (kind === 'provenance') what = `: ${g.from} -> ${g.to}`;
      else if (kind === 'asset-added') what = ` (${g.to})`;
      else if (kind === 'element-added' && g.component) what = ` (${g.component})`;
      else if (kind === 'format') what = `version ${g.from} -> ${g.to} (new sections: Data, Input, Focus, Bindings, Tokens)`;
      else if (kind === 'intent-added') what = `: ${escMd(g.to)}`;
      else if (kind === 'intent-changed' || kind === 'token') what = `: ${g.prop} ${escMd(show(g.from))} -> ${escMd(show(g.to))}`;
      else if (kind === 'spec') what = `section ${g.prop}`;
      else if (kind === 'bindings') what = 'see the Bindings section';
      lines.push(`- ${who || (g.state ? '`' + g.state + '`' : '')}${where}${what}`);
    }
    lines.push('');
  }
  return lines.join('\n') + '\n';
}

// pack.md: the work order of one frozen revision. ASCII, Simplified Technical English.
export function packMarkdown(c, { findings = [], feedback = [], diff = null, projectTitle = '' } = {}) {
  const def = c.states[0] && c.states[0].id;
  const L = [];
  L.push(`# Work pack: ${c.screen}, revision ${c.revision}`, '');
  L.push('## 1. Scope', '');
  L.push(`- Project: ${escMd(projectTitle)}.`);
  L.push(`- Screen: \`${c.screen}\`. Revision ${c.revision}, frozen ${c.date}.`);
  L.push(`- Source: sha256 \`${c.source.sha256 || '-'}\`. Tool: ${c.tool}.`);
  L.push(`- Files: \`contract.json\` (the measured contract), one PNG per state, this pack${c.revision > 1 ? ', `diff.md` (changes since revision ' + (c.revision - 1) + ')' : ''}.`);
  L.push('- Rectangles are design pixels `[x, y, width, height]` at 1920 x 1080, relative to the stage.');
  L.push('- Done means: each element below has the same rectangle in the game, in each state, within the agreed tolerance.', '');
  L.push('## 2. States', '');
  L.push('| State | Title | State key | Picture | Elements with no ID |', '|---|---|---|---|---|');
  for (const s of c.states) L.push(`| \`${s.id}\` | ${escMd(s.title)} | \`${escMd(s.stateKey)}\` | [${s.id}.png](${s.id}.png) | ${c.unmapped[s.id] ?? '-'} |`);
  L.push('');
  if (def) L.push(`![${def}](${def}.png)`, '');
  L.push(`## 3. Elements (rectangle in the default state \`${def || '-'}\`)`, '');
  L.push('| ID | Component | Count | Rectangle | Text |', '|---|---|---|---|---|');
  for (const e of c.elements) {
    const first = (e.states[def] || Object.values(e.states)[0] || [])[0];
    const inDef = !!e.states[def];
    L.push(`| \`${e.id}\` | ${escMd(e.component || '-')} | ${e.repeat} | ${first ? fmtRect(first.rect) + (inDef ? '' : ' (other state)') : '-'} | ${first ? escMd(first.text.slice(0, 40)) : ''} |`);
  }
  L.push('');
  if (c.absent.length) L.push(`IDs of the maps that no state shows: ${c.absent.map(x => '`' + x + '`').join(', ')}.`, '');
  L.push('## 4. Assets and provenance', '');
  if (!c.assets.length) L.push('No asset file is shown in these states.', '');
  else {
    L.push('| Asset | Provenance | Stands for |', '|---|---|---|');
    for (const a of c.assets) L.push(`| \`${escMd(a.path)}\` | ${a.provenance} | ${escMd(a.standsFor || '-')} |`);
    L.push('');
  }
  L.push('## 5. Open lint findings', '');
  const counts = Object.entries(c.lint || {});
  L.push(counts.length ? counts.map(([k, v]) => `- \`${k}\`: ${v}`).join('\n') : '- No finding in these states.', '');
  for (const f of findings.slice(0, 40)) L.push(`- ${f.severity} \`${f.rule}\` ${f.state ? '`' + f.state + '` ' : ''}${escMd(f.message)}`);
  if (findings.length > 40) L.push(`- ... ${findings.length - 40} more in the lint report.`);
  L.push('');
  L.push('## 6. Open feedback comments', '');
  if (!feedback.length) L.push('No open comment on the elements of this screen.', '');
  else for (const x of feedback) L.push(`- \`${x.elementId}\`: ${escMd(x.text)} (${escMd(x.author)}, ${String(x.createdAt || '').slice(0, 10)})`);
  L.push('');
  let n = 7;
  if (c.spec || c.bindings || c.tokens) n = specSections(c, L, n);
  if (diff) { L.push(`## ${n}. Changes since revision ${c.revision - 1}`, '', `See \`diff.md\`: ${diff.length} change(s).`, ''); }
  return L.join('\n');
}

// Sections of the screen spec (live-contract.md 9.5). Returns the next section number.
function specSections(c, L, n) {
  const sp = c.spec || {};
  const dash = v => (v === null || v === undefined || v === '' ? '-' : escMd(String(v)));
  L.push(`## ${n++}. Data`, '');
  if (!(sp.data || []).length) L.push(`No data field is written in \`screen.json\`. The screen owner adds each field that the game must give.`, '');
  else {
    L.push('| Field | Type | Owner | Read | Event | Note |', '|---|---|---|---|---|---|');
    for (const d of sp.data) L.push(`| \`${escMd(d.field)}\` | ${dash(d.type)} | ${dash(d.owner)} | ${dash(d.read)} | ${dash(d.event)} | ${dash(d.note)} |`);
    L.push('');
  }
  L.push(`## ${n++}. Input`, '');
  if (!(sp.intents || []).length) L.push('No input intent is measured or written.', '');
  else {
    L.push('Measured intents come from the action bar of each state. Authored intents come from `screen.json`.', '');
    L.push('| Intent | Label | Gamepad | Keyboard | States | Source |', '|---|---|---|---|---|---|');
    for (const i of sp.intents) L.push(`| \`${escMd(i.id)}\` | ${dash(i.label)} | ${dash(i.pad)} | ${dash(i.key)} | ${(i.states || []).length > 3 ? (i.states.length + ' states') : (i.states || []).map(x => '`' + x + '`').join(', ') || '-'} | ${i.source || '-'} |`);
    L.push('');
  }
  L.push(`## ${n++}. Focus`, '');
  const f = sp.focus || {};
  L.push(`- On open: ${f.onOpen ? '`' + escMd(f.onOpen) + '`' : 'not written'}.`, `- After back: ${f.afterBack ? '`' + escMd(f.afterBack) + '`' : 'not written'}.`);
  if (f.note) L.push(`- Note: ${escMd(f.note)}`);
  if ((sp.dependencies || []).length) L.push(`- Dependencies: ${sp.dependencies.map(x => '`' + escMd(String(x)) + '`').join(', ')}.`);
  if (sp.reviewer) L.push(`- Reviewer: ${escMd(sp.reviewer)}.`);
  L.push('');
  L.push(`## ${n++}. Bindings`, '');
  const b = c.bindings;
  if (!b) L.push('No binding file (`bindings/unreal.json`).', '');
  else {
    const bs = b.screen && b.screen.binding;
    L.push(`- Screen: ${bs ? '`' + escMd(typeof bs === 'string' ? bs : bs.widget || bs.class || JSON.stringify(bs)) + '`' + (b.screen.status ? ` (${b.screen.status})` : '') : 'not bound'}.`);
    L.push(`- Element coverage: ${b.coverage.bound} of ${b.coverage.ids} element IDs are bound.`, '');
    if (Object.keys(b.elements).length) {
      L.push('| Element ID | Widget | Verdict | Status | Note |', '|---|---|---|---|---|');
      for (const [id, x] of Object.entries(b.elements)) { const v = typeof x.binding === 'string' ? { widget: x.binding } : x.binding; L.push(`| \`${id}\` | ${dash(v.widget || v.class)} | ${dash(v.verdict)} | ${dash(x.status)} | ${dash(v.note)} |`); }
      L.push('');
    }
  }
  L.push(`## ${n++}. Tokens`, '');
  const t = c.tokens;
  if (!t) L.push('No token registry (`tokens/tokens.json`).', '');
  else {
    L.push(`Registry revision ${t.registryRevision ?? '-'}. Style values of the default state: ${t.onToken} on a token, ${t.offToken} raw (off token).`, '');
    L.push('| Element ID | Property | Value | Token |', '|---|---|---|---|');
    let rows = 0;
    for (const [id, row] of Object.entries(t.elements)) for (const [prop, v] of Object.entries(row)) {
      if (rows++ >= 120) continue;
      L.push(`| \`${id}\` | ${prop} | \`${escMd(v.value)}\` | ${v.token ? '`' + v.token + '`' : '**raw**'} |`);
    }
    if (rows > 120) L.push(`| ... | | | ${rows - 120} more rows in contract.json |`);
    L.push('');
  }
  return n;
}

// Task: contract against a native layout. bindings = { elements: { <id>: <native name> } };
// native = { widgets: [{ name, rect }] } or { <name>: rect }. Returns one row per binding.
export function compareNative(contract, native, bindings, { state = null, tolerance = 1 } = {}) {
  const sid = state || (contract.states[0] && contract.states[0].id);
  const nat = new Map(), info = new Map();
  if (Array.isArray(native.widgets)) for (const w of native.widgets) { nat.set(w.name, w.rect); info.set(w.name, w); }
  else if (native.rects) for (const [k, v] of Object.entries(native.rects)) nat.set(k, v);
  const byId = new Map(contract.elements.map(e => [e.id, e]));
  const rows = [];
  for (const [id, b] of Object.entries(bindings.elements || {})) {
    const name = typeof b === 'string' ? b : b.widget;
    const e = byId.get(id);
    const inst = e && e.states[sid] && e.states[sid][0];
    const cr = inst ? inst.rect : null;
    const nr = nat.has(name) ? nat.get(name) : null;
    let verdict, delta = null;
    if (!cr) verdict = 'missing in contract';
    else if (!nr) verdict = 'missing in native';
    else {
      // A native value can be unknown (null): a size that only a layout pass gives. Such a
      // component has no delta, and the verdict says that it is partial.
      delta = cr.map((v, i) => (nr[i] === null || nr[i] === undefined ? null : Math.round((nr[i] - v) * 100) / 100));
      const known = delta.filter(d => d !== null);
      verdict = known.every(d => Math.abs(d) <= tolerance) ? 'match' : 'differs';
      if (known.length < 4) verdict += ` (partial: ${delta.map((d, i) => (d === null ? 'xywh'[i] : '')).join('')} unknown)`;
    }
    const w = info.get(name);
    rows.push({ id, native: name, contract: cr, nativeRect: nr, delta, verdict, note: typeof b === 'object' ? b.note || '' : '', evidence: w && w.pngCheck || '' });
  }
  return { state: sid, tolerance, rows };
}
