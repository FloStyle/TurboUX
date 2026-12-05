// Component registry (live-contract.md 9.2). Mapped components come from the `component` field of the
// element ID maps; candidates are clusters of repeated elements with no ID and the same class
// signature. Pure functions on golden geometry; the template capture runs in a browser pass.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { visibilityMap, ancestorIdMap, classList } from './geom-util.mjs';
import { elementsForScreen } from './id-map.mjs';

export const COMPONENTS_FILE = 'components/components.json';

const readJson = f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

// state id -> screen id, from flow.json (screens[].states), else states.json `screen`.
export function stateScreenMap(projectDir) {
  const out = new Map();
  const flow = readJson(join(projectDir, 'flow.json'));
  for (const sc of (flow && flow.screens) || []) for (const id of sc.states || []) if (!out.has(id)) out.set(id, sc.id);
  const st = readJson(join(projectDir, 'states.json'));
  for (const s of (st && st.states) || []) if (s && s.id && !out.has(s.id) && s.screen) out.set(s.id, s.screen);
  return out;
}

export const signatureOf = e => `${e.tag}.${classList(e).sort().join('.')}`;
export const safeId = s => String(s).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'x';
const parentOf = p => { const i = p.lastIndexOf('>'); return i < 0 ? '' : p.slice(0, i); };

// Repeated unmapped elements of one geometry: { <signature>: { count, path, rect } }. Only the top
// cluster counts: the label inside each repeated tile is part of the tile, not a second cluster.
export function clustersOfGeom(g, { minRepeat = 3 } = {}) {
  const vis = visibilityMap(g);
  const anc = ancestorIdMap(g);
  const bySig = new Map();
  const sigOfPath = new Map();
  for (const e of g.elements || []) {
    if (!vis.get(e) || e.id || anc.get(e) || !e.cls || !e.cls.trim()) continue;
    const sig = signatureOf(e);
    sigOfPath.set(e.path, sig);
    let l = bySig.get(sig);
    if (!l) bySig.set(sig, l = []);
    l.push(e);
  }
  const repeated = new Set([...bySig].filter(([, l]) => l.length >= minRepeat).map(([s]) => s));
  const out = {};
  for (const sig of repeated) {
    const top = bySig.get(sig).filter(e => {
      for (let p = parentOf(e.path); p; p = parentOf(p)) if (repeated.has(sigOfPath.get(p))) return false;
      return true;
    });
    if (top.length >= minRepeat) out[sig] = { count: top.length, path: top[0].path, rect: top[0].rect, tag: top[0].tag, cls: top[0].cls };
  }
  return out;
}

// Per screen: { <signature>: { count (max over the states), states: [..], path, tag, cls } }.
export function anonymousClusters(golden, stateScreen, opts = {}) {
  const out = {};
  for (const sid of golden.ids) {
    const screen = stateScreen.get(sid) || 'unknown';
    const c = clustersOfGeom(golden.geom(sid), opts);
    for (const [sig, v] of Object.entries(c)) {
      const s = (out[screen] = out[screen] || {});
      if (!s[sig]) s[sig] = { count: 0, states: [], path: v.path, tag: v.tag, cls: v.cls, state: sid };
      if (v.count > s[sig].count) { s[sig].count = v.count; s[sig].path = v.path; s[sig].state = sid; }
      s[sig].states.push(sid);
    }
  }
  return out;
}

// Mapped components: one per `component` name of the ID maps.
export function mappedComponents(maps, golden, stateScreen) {
  const comps = new Map();
  const compOfId = new Map();
  for (const m of maps) for (const e of m.elements) {
    if (!e.component) continue;
    compOfId.set(e.id, e.component);
    let c = comps.get(e.component);
    if (!c) comps.set(e.component, c = { name: e.component, selectors: [], ids: [], instances: {}, best: null });
    if (!c.selectors.includes(e.selector)) c.selectors.push(e.selector);
    c.ids.push(e.id);
  }
  if (golden) for (const sid of golden.ids) {
    const g = golden.geom(sid);
    const vis = visibilityMap(g);
    const screen = stateScreen.get(sid) || 'unknown';
    const n = new Map();
    for (const e of g.elements || []) {
      if (!e.id || !vis.get(e)) continue;
      const comp = compOfId.get(e.id);
      if (comp) n.set(comp, (n.get(comp) || 0) + 1);
    }
    for (const [comp, k] of n) {
      const c = comps.get(comp);
      c.instances[screen] = Math.max(c.instances[screen] || 0, k);
      if (!c.best || k > c.best.count) c.best = { state: sid, count: k };
    }
  }
  return [...comps.values()];
}

// Style files that define a rule for one of the classes (recipe of a component).
export function cssFilesFor(projectDir, classes) {
  const dir = join(projectDir, 'styles');
  if (!existsSync(dir) || !classes.length) return [];
  const out = [];
  const res = classes.map(c => new RegExp(`\\.${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`));
  for (const f of readdirSync(dir).sort()) {
    const t = readFileSync(join(dir, f), 'latin1');
    if (res.some(re => re.test(t))) out.push(`styles/${f}`);
  }
  return out;
}

// CSS rules of the style files whose selector names one of the classes (kit: templates with their CSS).
// Text based: a rule is "selector{body}" at the top level or inside one @media block.
export function cssRulesFor(cssText, classes) {
  if (!classes.length) return '';
  const res = classes.map(c => new RegExp(`\\.${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`));
  const out = [];
  const re = /([^{}@]+)\{([^{}]*)\}/g;
  for (const m of cssText.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(re)) {
    if (res.some(r => r.test(m[1]))) out.push(`${m[1].trim()}{${m[2].trim()}}`);
  }
  return out.join('\n');
}

// Browser expression: for each job { id, selectors }, the sanitized outer HTML of the first match
// under the stage, its props (text and image nodes) and its classes.
// Sanitize rules (9.2): no <script>, no on* attribute, no javascript: URL, no <iframe>, no <object>.
export function templateExpression(jobs, stage, maxChars = 300000) {
  return `(function(jobs, stageSel, maxChars){
  var S = document.querySelector(stageSel); var out = {};
  var DROP = { SCRIPT:1, IFRAME:1, OBJECT:1, EMBED:1, FRAME:1, FRAMESET:1, BASE:1, META:1, LINK:1, NOSCRIPT:1 };
  var URLATTR = /^(href|src|xlink:href|action|formaction|poster|srcset|data|background)$/i;
  function clean(root){
    var all = [root].concat(Array.prototype.slice.call(root.querySelectorAll('*')));
    for (var i = all.length - 1; i >= 0; i--) {
      var n = all[i];
      if (DROP[n.tagName.toUpperCase()]) { if (n.parentNode) n.parentNode.removeChild(n); continue; }
      for (var k = n.attributes.length - 1; k >= 0; k--) {
        var a = n.attributes[k], nm = a.name.toLowerCase(), v = a.value || '';
        if (nm.indexOf('on') === 0 || nm.indexOf('data-tux') === 0) { n.removeAttribute(a.name); continue; }
        if (URLATTR.test(nm) && /^\\s*(javascript|vbscript):/i.test(v.replace(/[\\x00-\\x20]/g, ''))) { n.removeAttribute(a.name); continue; }
        if (nm === 'style' && /javascript:|expression\\(|behavior:/i.test(v)) n.removeAttribute(a.name);
      }
    }
    return root;
  }
  function props(el){
    var list = [], used = {};
    var nodes = [el].concat(Array.prototype.slice.call(el.querySelectorAll('*')));
    nodes.forEach(function(n){
      var own = ''; for (var c = n.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) own += c.nodeValue;
      own = own.replace(/\\s+/g, ' ').trim();
      var bg = ''; try { bg = getComputedStyle(n).backgroundImage || ''; } catch (e) {}
      var kind = own ? 'text' : (n.tagName === 'IMG' || /url\\(/.test(bg)) ? 'image' : null;
      if (!kind) return;
      var base = (n.classList && n.classList[0]) || n.tagName.toLowerCase();
      var name = base, i = 2; while (used[name]) name = base + '_' + (i++);
      used[name] = 1;
      list.push({ name: name, kind: kind, sample: kind === 'text' ? own.slice(0, 60) : null });
    });
    return list.slice(0, 40);
  }
  jobs.forEach(function(j){
    if (!S) return;
    var el = null;
    for (var i = 0; i < j.selectors.length && !el; i++) { try { el = S.querySelector(j.selectors[i]); } catch (e) {} }
    if (!el) return;
    var r = el.getBoundingClientRect(), sr = S.getBoundingClientRect();
    var html = clean(el.cloneNode(true)).outerHTML;
    out[j.id] = { html: html.length > maxChars ? null : html, size: html.length, props: props(el), classes: Array.prototype.slice.call(el.classList || []), tag: el.tagName.toLowerCase(),
      rect: [Math.round((r.left - sr.left) * 100) / 100, Math.round((r.top - sr.top) * 100) / 100, Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100] };
  });
  return out;
})(${JSON.stringify(jobs)}, ${JSON.stringify(stage)}, ${maxChars})`;
}

// Text-level copy of the sanitize rules, applied again in node before a template is written:
// the file is served to other pages, so the check must not rely on the browser pass alone.
export function sanitizeHtml(html) {
  return String(html)
    .replace(/<(script|iframe|object|embed|frame|frameset|noscript)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|iframe|object|embed|frame|frameset|base|meta|link)\b[^>]*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(href|src|xlink:href|action|formaction|poster)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]+)/gi, '');
}

export function loadComponents(projectDir) {
  const f = join(projectDir, COMPONENTS_FILE);
  return existsSync(f) ? readJson(f) : null;
}

// Assemble the registry document. prev keeps titles, recipes and statuses that the owner edited.
export function buildRegistry({ mapped, clusters, templates, projectDir, prev = null, minScreens = 1 }) {
  const prevById = new Map(((prev && prev.components) || []).map(c => [c.id, c]));
  const out = [];
  for (const c of mapped) {
    const id = safeId(c.name);
    const t = templates[id];
    const old = prevById.get(id);
    out.push({
      id, title: (old && old.title) || c.name.replace(/[._-]+/g, ' '), pattern: c.name.split('.')[0],
      selectors: c.selectors, instances: c.instances, template: t && t.html ? `templates/${id}.html` : null,
      props: t ? t.props.map(({ name, kind }) => ({ name, kind })) : [],
      recipe: { root: t ? `${t.tag}${t.classes.map(x => '.' + x).join('')}` : null, size: t ? [t.rect[2], t.rect[3]] : null, css: t ? cssFilesFor(projectDir, t.classes) : [], ids: c.ids.slice(0, 20), state: c.best ? c.best.state : null },
      status: 'mapped',
    });
  }
  const bySig = new Map();
  for (const [screen, sigs] of Object.entries(clusters)) for (const [sig, v] of Object.entries(sigs)) {
    let x = bySig.get(sig);
    if (!x) bySig.set(sig, x = { sig, instances: {}, best: null, tag: v.tag, cls: v.cls });
    x.instances[screen] = v.count;
    if (!x.best || v.count > x.best.count) x.best = { state: v.state, count: v.count, path: v.path };
  }
  for (const x of [...bySig.values()].sort((a, b) => (a.sig < b.sig ? -1 : 1))) {
    if (Object.keys(x.instances).length < minScreens) continue;
    const id = 'anon.' + safeId(x.sig);
    const t = templates[id];
    const old = prevById.get(id);
    const classes = x.cls.split(/\s+/).filter(Boolean);
    out.push({
      id, title: (old && old.title) || `${x.tag} ${classes.join(' ')}`, pattern: (old && old.pattern) || 'unknown',
      selectors: [`${x.tag}${classes.map(c => '.' + c).join('')}`], instances: x.instances,
      template: t && t.html ? `templates/${id}.html` : null,
      props: t ? t.props.map(({ name, kind }) => ({ name, kind })) : [],
      recipe: { root: `${x.tag}${classes.map(c => '.' + c).join('')}`, size: t ? [t.rect[2], t.rect[3]] : null, css: cssFilesFor(projectDir, classes), state: x.best.state },
      status: (old && old.status === 'mapped') ? 'mapped' : 'candidate',
    });
  }
  return out;
}
