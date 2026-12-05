// Override records: design change requests made in Edit mode on a live screen (live-contract.md 6.3).
// One record per target and state scope. A record is never the final form: an agent turns it
// into a source change and removes it.
//
// The record model (validation, record IDs, selectors, CSS text) has ONE implementation:
// typed/runtime/records.ts. tools/package-runtime.mjs emits it as ./records.generated.mjs, and the
// live bridge bundles the same source. This module re-exports it and adds what only Node needs:
// whole files, writes, template sanitizing and the config registries.

import { FORMAT_VERSION, PROPS, FORBIDDEN_VALUE, FORBIDDEN_SELECTOR, LIMITS, COMPONENT_RE, PROP_RE, validateRecord } from './records.generated.mjs';

export {
  FORMAT_VERSION, PROPS, CSS_PROPS, STATUS, ACTIVE, OPS, LIMITS, TOKEN_GROUP, NOT_INSERTED, OVERRIDE_LAYER,
  isActive, fnv, recordId, componentIds, validateRecord, validValue, splitSelectorList, selectorFor, declarations,
  cssText, styleText, wrapLayer,
} from './records.generated.mjs';

function str(v, max) { return typeof v === 'string' && v.length <= max; }

export function emptyOverrides() { return { version: FORMAT_VERSION, revision: 0, records: [] }; }

// Validate a whole overrides file. Returns { doc, errors }: doc keeps only the valid records.
// opts: see validateRecord.
export function validateOverrides(doc, opts = {}) {
  const errors = [];
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.records)) return { doc: emptyOverrides(), errors: ['overrides: not { version, revision, records: [] }'] };
  if (doc.records.length > LIMITS.records) errors.push(`overrides: more than ${LIMITS.records} records`);
  const out = { version: FORMAT_VERSION, revision: Number.isInteger(doc.revision) ? doc.revision : 0, records: [] };
  const seen = new Set();
  doc.records.slice(0, LIMITS.records).forEach((rec, i) => {
    const v = validateRecord(rec, opts);
    if (!v.ok) { errors.push(`records[${i}]: ${v.errors.join('; ')}`); return; }
    if (seen.has(v.record.id)) { errors.push(`records[${i}]: duplicate id ${v.record.id}`); return; }
    seen.add(v.record.id); out.records.push(v.record);
  });
  return { doc: out, errors };
}

// Apply one write: upsert (replace by id, else append) and remove (by id). The revision check is
// the caller's job. Returns { doc, errors, changed }. Nothing is applied when a record is invalid.
// opts.components: the component registry; the server passes it so that an insert record names a
// known component. The records already in the file are kept even when their component went away.
export function applyWrite(doc, { upsert = [], remove = [] } = {}, opts = {}) {
  const base = validateOverrides(doc).doc;
  const errors = [];
  if (!Array.isArray(upsert) || !Array.isArray(remove)) return { doc: base, errors: ['upsert and remove must be arrays'], changed: 0 };
  const recs = [];
  upsert.forEach((r, i) => { const v = validateRecord(r, opts); if (v.ok) recs.push(v.record); else errors.push(`upsert[${i}]: ${v.errors.join('; ')}`); });
  remove.forEach((id, i) => { if (typeof id !== 'string' || id.length > LIMITS.id) errors.push(`remove[${i}] is not a record id`); });
  if (errors.length) return { doc: base, errors, changed: 0 };
  let changed = 0;
  const list = base.records.filter(r => { if (remove.includes(r.id)) { changed++; return false; } return true; });
  for (const r of recs) {
    const i = list.findIndex(x => x.id === r.id);
    if (i >= 0) list[i] = r; else list.push(r);
    changed++;
  }
  if (list.length > LIMITS.records) return { doc: base, errors: [`more than ${LIMITS.records} records`], changed: 0 };
  return { doc: { version: FORMAT_VERSION, revision: base.revision + (changed ? 1 : 0), records: list }, errors: [], changed };
}

// ----------------------------------------------------------------------------- ID maps
// The element ID map entry for an ID (first match in map order).
export function findIdEntry(idMaps, id) {
  for (const m of idMaps || []) for (const e of (m && m.elements) || []) if (e && e.id === id) return e;
  return null;
}

// ----------------------------------------------------------------------------- templates
// Sanitize the HTML of a component template (live-contract.md 9.2). The extract pass sanitizes too;
// this second pass runs at injection (defence in depth). It removes <script>, <iframe>, <object>,
// <embed>, <link>, <meta>, <base>, <frame>, <frameset> with their content, every on* attribute,
// srcdoc, and every attribute whose value is a javascript:, vbscript: or data:text/html URL or a
// style with url( or expression. The page runs it again on the DOM before a clone is inserted.
const DROP_PAIRED = /<(script|iframe|object|embed|frameset|noembed|noframes|template)\b[\s\S]*?<\/\1\s*>/gi;
const DROP_TAG = /<\/?(script|iframe|object|embed|link|meta|base|frame|frameset|noembed|noframes|template)\b[^>]*>/gi;
const ATTR = /(\s)([^\s"'<>\/=]+)(\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g;
function decodeEntities(s) {
  return s.replace(/&#x([0-9a-f]+);?/gi, (m, h) => String.fromCharCode(parseInt(h, 16) & 0xffff))
    .replace(/&#(\d+);?/g, (m, d) => String.fromCharCode(Number(d) & 0xffff))
    .replace(/&colon;/gi, ':').replace(/&tab;/gi, '').replace(/&newline;/gi, '');
}
export function badUrlValue(v) {
  const s = decodeEntities(String(v)).replace(/[\x00-\x20\x7f]+/g, '').toLowerCase();
  return /^(javascript|vbscript|livescript):/.test(s) || /^data:text\/html/.test(s) || /javascript:|expression\(|url\(\s*['"]?\s*(javascript|vbscript)/.test(s);
}
export function sanitizeTemplate(html) {
  let s = String(html || '');
  for (let i = 0; i < 4; i++) {
    const before = s;
    s = s.replace(/<!--[\s\S]*?-->/g, '').replace(DROP_PAIRED, '').replace(DROP_TAG, '');
    // Attributes inside each start tag only: text content stays as it is.
    s = s.replace(/<([A-Za-z][A-Za-z0-9:-]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g, (m, tag, attrs, slash) => {
      const kept = attrs.replace(ATTR, (a, sp, name, eq, val) => {
        const n = name.toLowerCase();
        if (n.startsWith('on') || n === 'srcdoc' || n === 'formaction' || n === 'action') return '';
        if (val !== undefined) { const raw = val.replace(/^["']|["']$/g, ''); if (badUrlValue(raw)) return ''; }
        return a;
      });
      return '<' + tag + kept + (slash ? ' /' : '') + '>';
    });
    // Fallback for a start tag that the attribute pattern above did not read.
    s = s.replace(/<[A-Za-z][^>]*>/g, t => t.replace(/[\s\/]on[\w-]*\s*=\s*("[^"]*"|'[^']*'|[^\s>]*)/gi, ' ')
      .replace(/\s([\w:-]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]*)/g, (m, n, v) => /^srcdoc$/i.test(n) || badUrlValue(v.replace(/^["']|["']$/g, '')) ? '' : m));
    if (s === before) break;
  }
  return s.trim();
}

// The component registry and the token registry for the page config (live-contract.md 9.1, 9.2).
// readTemplate(relPath) returns the template text or null; the caller resolves it under the
// components folder. Only components with a template can be inserted: the others are left out.
export function configComponents(reg, readTemplate, warn = () => {}) {
  const list = reg && Array.isArray(reg.components) ? reg.components : [];
  const out = []; let bytes = 0;
  for (const c of list) {
    if (!c || typeof c.id !== 'string' || !COMPONENT_RE.test(c.id) || typeof c.template !== 'string' || !c.template) continue;
    let html = null;
    try { html = readTemplate(c.template); } catch { html = null; }
    if (typeof html !== 'string') { warn(`component ${c.id}: template ${c.template} not found`); continue; }
    if (html.length > LIMITS.template) { warn(`component ${c.id}: template larger than ${LIMITS.template} characters, left out`); continue; }
    const clean = sanitizeTemplate(html);
    if (!/^\s*<[A-Za-z]/.test(clean)) { warn(`component ${c.id}: template has no element, left out`); continue; }
    if (bytes + clean.length > LIMITS.templates) { warn(`components: templates over ${LIMITS.templates} characters, the rest left out`); break; }
    bytes += clean.length;
    const props = (Array.isArray(c.props) ? c.props : []).filter(p => p && PROP_RE.test(p.name || '') && (p.kind === 'text' || p.kind === 'image')).slice(0, LIMITS.props)
      .map(p => { const o = { name: p.name, kind: p.kind }; if (typeof p.selector === 'string' && p.selector.length <= 200 && !FORBIDDEN_SELECTOR.test(p.selector)) o.selector = p.selector; return o; });
    out.push({ id: c.id, title: typeof c.title === 'string' ? c.title.slice(0, 200) : c.id, pattern: typeof c.pattern === 'string' ? c.pattern.slice(0, 120) : null, status: c.status === 'candidate' ? 'candidate' : 'mapped', template: clean, props });
  }
  return out;
}
const TOKEN_FORMS = { color: PROPS.color, fontSize: PROPS['font-size'], radius: PROPS['border-radius'] };
export function configTokens(doc) {
  const g = doc && doc.groups && typeof doc.groups === 'object' ? doc.groups : null;
  if (!g) return null;
  const out = {};
  for (const group of ['color', 'fontSize', 'radius', 'fontFamily']) {
    const list = Array.isArray(g[group]) ? g[group] : [];
    // A font family list has quotes and commas: it is shown, never written in a record.
    const bad = group === 'fontFamily' ? /url\(|expression|@import|[<>{};\\]|\/\*|[\x00-\x1f\x7f]/i : FORBIDDEN_VALUE;
    out[group] = list.filter(t => t && str(t.name, LIMITS.token) && t.name && !/[\x00-\x1f\x7f<>{}]/.test(t.name) && typeof t.value === 'string' && t.value.length <= LIMITS.value && !bad.test(t.value)
      && (!TOKEN_FORMS[group] || TOKEN_FORMS[group].test(t.value.trim())))
      .sort((a, b) => (Number(b.uses) || 0) - (Number(a.uses) || 0)).slice(0, LIMITS.tokens)
      .map(t => ({ name: t.name, value: t.value.trim() }));
  }
  return out;
}
