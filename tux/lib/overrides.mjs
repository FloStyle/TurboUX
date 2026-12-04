// Override records: design change requests made in Edit mode on a live screen (SPEC_TURBOUX2 6.3).
// One record per target and state scope. A record is never the final form: an agent turns it
// into a source change and removes it. This module validates records, merges writes, and makes
// the CSS text. The build and the server use it. runtime/live-bridge.js holds a browser copy of
// selectorFor and cssText; tests/tux/overrides.test.mjs proves that both give the same text.

export const FORMAT_VERSION = 1;

// CSS properties that a record can set, with the accepted value form. Only properties that
// cannot load a resource or run code. display accepts "none" and "inline-block": Edit mode adds
// "inline-block" to an inline element, because translate, width and height do not apply to an inline box.
const NUM = '-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const LEN = `${NUM}px`;
const COLOR = /^(#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/deg]+\)|[a-z]{3,30})$/i;
export const PROPS = {
  translate: new RegExp(`^${LEN}(?: ${LEN})?$`),
  width: new RegExp(`^(?:${NUM}(?:px|%)|auto)$`),
  height: new RegExp(`^(?:${NUM}(?:px|%)|auto)$`),
  color: COLOR,
  'background-color': COLOR,
  'font-size': new RegExp(`^${NUM}px$`),
  'font-weight': /^(?:[1-9]00|normal|bold|bolder|lighter)$/,
  opacity: /^(?:0|1|0?\.\d+|1\.0+)$/,
  'border-radius': new RegExp(`^${NUM}(?:px|%)(?: ${NUM}(?:px|%)){0,3}$`),
  visibility: /^(?:hidden|visible)$/,
  display: /^(?:none|inline-block)$/,
  // A move of an inline element: relative offsets leave the line box and the neighbors unchanged
  // (translate does not apply to an inline box, and inline-block can change the line height).
  position: /^relative$/,
  left: new RegExp(`^${LEN}$`),
  top: new RegExp(`^${LEN}$`),
};
// camelCase names, as the overlay and an agent may write them.
const ALIAS = { backgroundColor: 'background-color', fontSize: 'font-size', fontWeight: 'font-weight', borderRadius: 'border-radius' };
// Text that must never reach a style sheet, whatever the property.
const FORBIDDEN_VALUE = /url\(|expression|@import|[<>{};!\\"]|\/\*|[\x00-\x1f\x7f]/i;
const FORBIDDEN_SELECTOR = /[{}<;@]|\/\*|[\x00-\x1f\x7f]/;
// Record status (SPEC_TURBOUX2 9.3): pending -> requested -> removed when the source has it, or
// rejected. proposed: made by a tool, shown as a ghost until the owner accepts it (pending).
// applied: older files only. Only an ACTIVE record changes the page.
export const STATUS = ['pending', 'requested', 'rejected', 'proposed', 'applied'];
export const ACTIVE = ['pending', 'requested'];
export const OPS = ['set', 'insert'];
export const LIMITS = { records: 2000, id: 200, path: 600, screen: 120, state: 160, stateKey: 300, value: 120, text: 2000, note: 2000, author: 80, date: 40, component: 120, props: 20, token: 120, template: 65536, templates: 1048576, tokens: 600 };
const ID_RE = /^[A-Za-z0-9_.:\-[\]*]+$/;
// ID of an insert record: made in the page (random), never from the target (several inserts
// can share one parent). Only these characters, so it is safe in an attribute selector.
const INSERT_ID_RE = /^i-[0-9a-z]{6,40}$/;
const COMPONENT_RE = /^[A-Za-z0-9_.:\-]{1,120}$/;
const PROP_RE = /^[A-Za-z0-9_.\-]{1,40}$/;
// Style properties that a token group can name (SPEC_TURBOUX2 9.1).
export const TOKEN_GROUP = { color: 'color', 'background-color': 'color', 'font-size': 'fontSize', 'border-radius': 'radius' };
export function isActive(rec) { return !!rec && ACTIVE.includes(rec.status === undefined ? 'pending' : rec.status); }

// FNV-1a, 32 bit. The same function is in live-bridge.js: a record ID made in the page and one
// made here for the same target and scope are equal, so an upsert replaces and never duplicates.
export function fnv(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return ('0000000' + h.toString(16)).slice(-8);
}
// Record ID from the target and the state scope.
export function recordId(target, state) {
  const t = target || {};
  const key = t.id ? 'id:' + t.id + (t.index ? '#' + t.index : '') : 'path:' + (t.path || '');
  return 'o-' + fnv(key + '|' + (state || '*'));
}

function str(v, max) { return typeof v === 'string' && v.length <= max; }

// The component IDs of a registry: a components.json document, a list of IDs or of components, or a Set.
export function componentIds(reg) {
  if (!reg) return null;
  if (reg instanceof Set) return reg;
  const list = Array.isArray(reg) ? reg : Array.isArray(reg.components) ? reg.components : [];
  return new Set(list.map(c => typeof c === 'string' ? c : c && c.id).filter(x => typeof x === 'string'));
}

// Validate and normalize one record. Returns { ok, errors, record }. record is a new object with
// kebab-case CSS names and no unknown field. A record with an error is never written.
// opts.components: the component registry (see componentIds). When given, an insert record must
// name a component of it. Without it only the form of the component ID is checked.
export function validateRecord(input, opts = {}) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['record is not an object'], record: null };
  const r = {};
  const op = input.op === undefined ? 'set' : input.op;
  if (!OPS.includes(op)) errors.push(`op must be one of ${OPS.join(', ')}`);
  const insert = op === 'insert';
  if (insert) {
    r.op = 'insert';
    // The HTML of an insert never comes from the record: the page clones the template of the
    // component from the build config. A record only names the component.
    if (!str(input.component, LIMITS.component) || !COMPONENT_RE.test(input.component)) errors.push('component must be a component ID');
    else {
      const known = componentIds(opts.components);
      if (known && !known.has(input.component)) errors.push(`component ${input.component} is not in the component registry`);
      r.component = input.component;
    }
    if (input.index !== undefined && input.index !== null) {
      if (!Number.isInteger(input.index) || input.index < 0 || input.index > 10000) errors.push('index must be an integer from 0 to 10000');
      else r.index = input.index;
    }
    if (input.html !== undefined || input.template !== undefined) errors.push('an insert record cannot carry HTML');
  }
  const t = input.target;
  if (!t || typeof t !== 'object' || Array.isArray(t)) errors.push('target must be { id } or { path }');
  else {
    r.target = {};
    if (t.id !== undefined) {
      if (!str(t.id, LIMITS.id) || !ID_RE.test(t.id)) errors.push('target.id is not a valid element ID');
      else r.target.id = t.id;
    }
    if (t.index !== undefined) {
      if (!Number.isInteger(t.index) || t.index < 1 || t.index > 100000) errors.push('target.index must be an integer >= 1');
      else r.target.index = t.index;
    }
    if (t.path !== undefined) {
      if (!str(t.path, LIMITS.path) || !t.path.trim() || FORBIDDEN_SELECTOR.test(t.path)) errors.push('target.path is not a safe CSS path');
      else r.target.path = t.path;
    }
    if (!r.target.id && !r.target.path) errors.push('target needs an id or a path');
    // A repeated item ([*]) is one instance: the CSS needs its path.
    if (r.target.id && /\[\*\]/.test(r.target.id) && !r.target.path) errors.push('a repeated element ID ([*]) needs target.path');
  }
  for (const [k, max] of [['screen', LIMITS.screen], ['state', LIMITS.state], ['stateKey', LIMITS.stateKey]]) {
    const v = input[k];
    if (v === undefined || v === null) { r[k] = null; continue; }
    if (!str(v, max)) errors.push(`${k} must be a string of ${max} characters or less`);
    else r[k] = v;
  }
  if (r.state && !r.stateKey) errors.push('a record scoped to a state needs stateKey');
  if (r.stateKey && FORBIDDEN_SELECTOR.test(r.stateKey)) errors.push('stateKey has a forbidden character');
  r.css = {};
  const css = input.css === undefined ? {} : input.css;
  if (!css || typeof css !== 'object' || Array.isArray(css)) errors.push('css must be an object');
  else {
    for (const [k0, v] of Object.entries(css)) {
      const k = ALIAS[k0] || k0;
      if (!PROPS[k]) { errors.push(`css.${k0} is not an allowed property`); continue; }
      if (typeof v !== 'string' && typeof v !== 'number') { errors.push(`css.${k0} must be a string`); continue; }
      const s = String(v).trim();
      if (!s || s.length > LIMITS.value) { errors.push(`css.${k0} is empty or too long`); continue; }
      if (FORBIDDEN_VALUE.test(s)) { errors.push(`css.${k0} has a forbidden text`); continue; }
      if (!PROPS[k].test(s)) { errors.push(`css.${k0} value "${s}" has a wrong form`); continue; }
      r.css[k] = s;
    }
  }
  if (input.text !== undefined && input.text !== null) {
    if (insert) {
      // Insert: { <prop name>: text } for the text props of the component.
      const t = input.text;
      if (!t || typeof t !== 'object' || Array.isArray(t)) errors.push('text of an insert must be { <prop>: text }');
      else {
        const keys = Object.keys(t);
        if (keys.length > LIMITS.props) errors.push(`text has more than ${LIMITS.props} props`);
        r.text = {};
        for (const k of keys.slice(0, LIMITS.props)) {
          if (!PROP_RE.test(k)) errors.push(`text.${k.slice(0, 40)} is not a prop name`);
          else if (!str(t[k], LIMITS.text)) errors.push(`text.${k} must be a string of ${LIMITS.text} characters or less`);
          else r.text[k] = t[k];
        }
      }
    } else if (!str(input.text, LIMITS.text)) errors.push(`text must be a string of ${LIMITS.text} characters or less`);
    else r.text = input.text;
  }
  if (!insert && !Object.keys(r.css).length && r.text === undefined) errors.push('a record needs css or text');
  // Tokens (9.1): the token name of each style value that matches one, and offToken when a
  // style value of a token group matches no token.
  if (input.tokens !== undefined && input.tokens !== null) {
    const t = input.tokens;
    if (!t || typeof t !== 'object' || Array.isArray(t)) errors.push('tokens must be { <property>: <token name> }');
    else {
      r.tokens = {};
      for (const [k0, v] of Object.entries(t)) {
        const k = ALIAS[k0] || k0;
        if (!TOKEN_GROUP[k]) errors.push(`tokens.${k0.slice(0, 40)} is not a token property`);
        else if (!str(v, LIMITS.token) || !v || /[\x00-\x1f\x7f<>{}]/.test(v)) errors.push(`tokens.${k0} is not a token name`);
        else r.tokens[k] = v;
      }
      if (!Object.keys(r.tokens).length) delete r.tokens;
    }
  }
  if (input.offToken !== undefined && input.offToken !== null) {
    if (typeof input.offToken !== 'boolean') errors.push('offToken must be true or false');
    else if (input.offToken) r.offToken = true;
  }
  r.note = '';
  if (input.note !== undefined && input.note !== null) { if (!str(input.note, LIMITS.note)) errors.push('note is too long'); else r.note = input.note; }
  r.author = '';
  if (input.author !== undefined && input.author !== null) { if (!str(input.author, LIMITS.author)) errors.push('author is too long'); else r.author = input.author; }
  r.date = typeof input.date === 'string' && input.date.length <= LIMITS.date && !Number.isNaN(Date.parse(input.date)) ? input.date : new Date().toISOString();
  r.status = input.status === undefined ? 'pending' : input.status;
  if (!STATUS.includes(r.status)) errors.push(`status must be one of ${STATUS.join(', ')}`);
  // reason: why a record was rejected, or the note of a hand-off to an agent (requested).
  if (input.reason !== undefined && input.reason !== null) { if (!str(input.reason, LIMITS.note)) errors.push('reason is too long'); else if (input.reason) r.reason = input.reason; }
  // source: the tool that made a proposed record, for example { concept: "<concept id>" } (9.8).
  if (input.source !== undefined && input.source !== null) {
    const s = input.source;
    if (!s || typeof s !== 'object' || Array.isArray(s) || Object.keys(s).length > 8) errors.push('source must be an object of up to 8 text fields');
    else {
      r.source = {};
      for (const [k, v] of Object.entries(s)) {
        if (!PROP_RE.test(k) || !(typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') || String(v).length > 200) errors.push(`source.${String(k).slice(0, 40)} must be a short text`);
        else r.source[k] = v;
      }
    }
  }
  if (r.target && !errors.length) {
    if (insert) {
      if (input.id !== undefined && (typeof input.id !== 'string' || !INSERT_ID_RE.test(input.id))) errors.push('id of an insert must be "i-" and 6 to 40 lowercase letters or digits');
      else r.id = input.id !== undefined ? input.id : 'i-' + fnv(JSON.stringify([r.component, r.target, r.state, r.index, r.date, r.author])) + fnv(String(Math.random()));
    } else {
      const want = recordId(r.target, r.state);
      if (input.id !== undefined && input.id !== want) errors.push(`id must be ${want} (target and state scope)`);
      r.id = want;
    }
  }
  return errors.length ? { ok: false, errors, record: null } : { ok: true, errors: [], record: r };
}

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

// ----------------------------------------------------------------------------- CSS text
// Split a selector list on the commas of the top level (not inside () or []).
export function splitSelectorList(sel) {
  const out = []; let depth = 0, cur = '', q = '';
  for (const c of String(sel)) {
    if (q) { cur += c; if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '(' || c === '[') depth++;
    if (c === ')' || c === ']') depth--;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// The element ID map entry for an ID (first match in map order).
export function findIdEntry(idMaps, id) {
  for (const m of idMaps || []) for (const e of (m && m.elements) || []) if (e && e.id === id) return e;
  return null;
}

// CSS selector for a record, or null when the target cannot be named. Rules:
// - a repeated item (target.index or an ID with [*]) and a target with only a path use the path;
// - a unique element ID uses the selector of its map entry, scoped under the stage;
// - a record scoped to a state adds html[data-tux-key="<stateKey>"] in front (the live bridge
//   keeps this attribute equal to the current state key).
// - an insert record (op "insert") names its own node: [data-tux-inserted="<record id>"];
// - inserts = true (the list has an active insert): the rule of a "set" record skips the inserted
//   nodes, because a clone of a template has the classes of the page elements.
export const NOT_INSERTED = ':not([data-tux-inserted]):not([data-tux-inserted] *)';
export function selectorFor(rec, { idMaps = [], stage = 'body', inserts = false } = {}) {
  const t = rec && rec.target; if (!t) return null;
  let parts = null;
  if (rec.op === 'insert') {
    if (typeof rec.id !== 'string' || !INSERT_ID_RE.test(rec.id)) return null;
    parts = [stage + ' [data-tux-inserted="' + rec.id + '"]'];
  } else {
    const repeated = !!t.index || (t.id && /\[\*\]/.test(t.id));
    if (t.id && !repeated) {
      const e = findIdEntry(idMaps, t.id);
      if (e && typeof e.selector === 'string' && e.selector && !FORBIDDEN_SELECTOR.test(e.selector))
        parts = splitSelectorList(e.selector).map(p => p.indexOf(stage) === 0 ? p : stage + ' ' + p);
    }
    if (!parts && t.path && !FORBIDDEN_SELECTOR.test(t.path)) parts = [t.path];
    if (!parts || !parts.length) return null;
    if (inserts) parts = parts.map(p => p.indexOf('::') >= 0 ? p : p + NOT_INSERTED);
  }
  if (rec.state && rec.stateKey) {
    const k = String(rec.stateKey).replace(/["\\]/g, '\\$&');
    parts = parts.map(p => 'html[data-tux-key="' + k + '"] ' + p);
  }
  return parts.join(', ');
}

// Declarations of a record, each with !important: page rules and inline styles must not win
// over a request that a reviewer sees on screen.
export function declarations(css) {
  return Object.keys(PROPS).filter(k => css && css[k] !== undefined).map(k => k + ':' + css[k] + ' !important').join(';');
}

// The text of <style id="tux-overrides">. Only valid ACTIVE records with CSS give a rule.
export function cssText(records, opts = {}) {
  const lines = [];
  const list = (records || []).map(r => validateRecord(r)).filter(v => v.ok && isActive(v.record)).map(v => v.record);
  const inserts = list.some(r => r.op === 'insert');
  for (const r of list) {
    const d = declarations(r.css);
    if (!d) continue;
    const sel = selectorFor(r, { ...opts, inserts });
    if (sel) lines.push(sel + '{' + d + '}');
  }
  return lines.join('\n');
}

// ----------------------------------------------------------------------------- templates
// Sanitize the HTML of a component template (SPEC_TURBOUX2 9.2). The extract pass sanitizes too;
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

// The component registry and the token registry for the page config (SPEC_TURBOUX2 9.1, 9.2).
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
