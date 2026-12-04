// Override records: design change requests made in Edit mode on a live screen (live-contract.md 6.3).
//
// This module is the ONE implementation of the record format. The live bridge bundles it, and
// tools/package-runtime.mjs emits it as tux/lib/records.generated.mjs for the build, the server
// and the command line (tux/lib/overrides.mjs re-exports it). It uses no browser and no Node API.
//
// Precedence of an override (phase-contract.md section 7, defect 1). The style element text is one
// cascade layer, `@layer turboux-override { ... }`, and every declaration is `!important`. For
// important declarations, the cascade gives precedence to a layer over every unlayered rule,
// and to an earlier layer over a later one, before it compares specificity or order. The live
// bridge keeps the override style element as the FIRST style source of the document, so its
// layer is the first layer. An override then wins over every page rule in a style sheet,
// whatever its specificity, its order, its `!important` or its layer. Only an inline style
// attribute with `!important` comes before layers: the live bridge writes the value on such an
// element itself (see bridge/overrides.ts).

export const FORMAT_VERSION = 1;

/** The name of the cascade layer of the override rules. */
export const OVERRIDE_LAYER = 'turboux-override';

const NUM = '-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const LEN = NUM + 'px';
const COLOR = /^(#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/deg]+\)|[a-z]{3,30})$/i;

/** The CSS properties that a record can set, in declaration order. */
export const CSS_PROPS = ['translate', 'width', 'height', 'color', 'background-color', 'font-size', 'font-weight', 'opacity', 'border-radius', 'visibility', 'display', 'position', 'left', 'top'] as const;
export type CssProp = typeof CSS_PROPS[number];
export type CssMap = { [K in CssProp]?: string };

// Only properties that cannot load a resource or run code. display accepts "none" and
// "inline-block": Edit mode adds "inline-block" to an inline element, because width and height
// do not apply to an inline box. position, left and top move an inline element: relative offsets
// leave the line box and the neighbors unchanged.
export const PROPS: { readonly [K in CssProp]: RegExp } = {
  translate: new RegExp('^' + LEN + '(?: ' + LEN + ')?$'),
  width: new RegExp('^(?:' + NUM + '(?:px|%)|auto)$'),
  height: new RegExp('^(?:' + NUM + '(?:px|%)|auto)$'),
  color: COLOR,
  'background-color': COLOR,
  'font-size': new RegExp('^' + NUM + 'px$'),
  'font-weight': /^(?:[1-9]00|normal|bold|bolder|lighter)$/,
  opacity: /^(?:0|1|0?\.\d+|1\.0+)$/,
  'border-radius': new RegExp('^' + NUM + '(?:px|%)(?: ' + NUM + '(?:px|%)){0,3}$'),
  visibility: /^(?:hidden|visible)$/,
  display: /^(?:none|inline-block)$/,
  position: /^relative$/,
  left: new RegExp('^' + LEN + '$'),
  top: new RegExp('^' + LEN + '$'),
};
// camelCase names, as the overlay and an agent may write them.
const ALIAS: { readonly [k: string]: CssProp } = { backgroundColor: 'background-color', fontSize: 'font-size', fontWeight: 'font-weight', borderRadius: 'border-radius' };
// Text that must never reach a style sheet, whatever the property.
export const FORBIDDEN_VALUE = /url\(|expression|@import|[<>{};!\\"]|\/\*|[\x00-\x1f\x7f]/i;
export const FORBIDDEN_SELECTOR = /[{}<;@]|\/\*|[\x00-\x1f\x7f]/;

// Record status (live-contract.md 9.3): pending -> requested -> removed when the source has it, or
// rejected. proposed: made by a tool, shown as a ghost until the owner accepts it (pending).
// applied: older files only. Only an ACTIVE record changes the page.
export const STATUS = ['pending', 'requested', 'rejected', 'proposed', 'applied'] as const;
export type Status = typeof STATUS[number];
export const ACTIVE: readonly Status[] = ['pending', 'requested'];
export const OPS = ['set', 'insert'] as const;
export const LIMITS = { records: 2000, id: 200, path: 600, screen: 120, state: 160, stateKey: 300, value: 120, text: 2000, note: 2000, author: 80, date: 40, component: 120, props: 20, token: 120, template: 65536, templates: 1048576, tokens: 600 } as const;
const ID_RE = /^[A-Za-z0-9_.:\-[\]*]+$/;
// ID of an insert record: made in the page (random), never from the target (several inserts
// can share one parent). Only these characters, so it is safe in an attribute selector.
export const INSERT_ID_RE = /^i-[0-9a-z]{6,40}$/;
export const COMPONENT_RE = /^[A-Za-z0-9_.:\-]{1,120}$/;
export const PROP_RE = /^[A-Za-z0-9_.\-]{1,40}$/;

/** Style properties that a token group can name (live-contract.md 9.1). */
export const TOKEN_GROUP = { color: 'color', 'background-color': 'color', 'font-size': 'fontSize', 'border-radius': 'radius' } as const;
export type TokenProp = keyof typeof TOKEN_GROUP;
export type TokenGroup = typeof TOKEN_GROUP[TokenProp];

export interface Target { id?: string; index?: number; path?: string }

interface RecordBase {
  id: string;
  target: Target;
  screen: string | null;
  state: string | null;
  stateKey: string | null;
  css: CssMap;
  tokens?: { [K in TokenProp]?: string };
  offToken?: true;
  note: string;
  author: string;
  date: string;
  status: Status;
  reason?: string;
  source?: { [k: string]: string | number | boolean };
}
/** A "set" record: changes an element of the page. */
export interface SetRecord extends RecordBase { op?: 'set'; text?: string }
/** An insert record: adds a clone of a component template. It never carries HTML. */
export interface InsertRecord extends RecordBase { op: 'insert'; component: string; index?: number; text?: { [prop: string]: string } }
export type OverrideRecord = SetRecord | InsertRecord;

export interface IdMapEntry { id: string; selector: string; component?: string }
export interface IdMap { screen?: string; when?: unknown; elements: readonly IdMapEntry[] }

export function isRecordObject(v: unknown): v is { [k: string]: unknown } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function own(o: { [k: string]: unknown }, k: string): unknown {
  return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
}

/** True when the record changes the page: status pending (or absent) or requested. */
export function isActive(rec: unknown): boolean {
  if (!isRecordObject(rec)) return false;
  const s = own(rec, 'status');
  return s === undefined ? true : s === 'pending' || s === 'requested';
}

/** FNV-1a, 32 bit, as 8 hexadecimal digits. */
export function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return ('0000000' + h.toString(16)).slice(-8);
}

/**
 * The ID of a "set" record from its target and its state scope. The page and the server compute
 * the same ID, so one target and scope has one record. Never fails.
 */
export function recordId(target: unknown, state?: unknown): string {
  const t = isRecordObject(target) ? target : {};
  const id = own(t, 'id'), index = own(t, 'index'), path = own(t, 'path');
  const key = id ? 'id:' + String(id) + (index ? '#' + String(index) : '') : 'path:' + (path ? String(path) : '');
  return 'o-' + fnv(key + '|' + (state ? String(state) : '*'));
}

function str(v: unknown, max: number): v is string { return typeof v === 'string' && v.length <= max; }

/** The component IDs of a registry: a components.json document, a list of IDs or of components, or a Set. */
export function componentIds(reg: unknown): Set<string> | null {
  if (!reg) return null;
  if (reg instanceof Set) {
    const out = new Set<string>();
    reg.forEach((x: unknown) => { if (typeof x === 'string') out.add(x); });
    return out;
  }
  const list: unknown[] = Array.isArray(reg) ? reg : isRecordObject(reg) && Array.isArray(reg['components']) ? reg['components'] : [];
  const out = new Set<string>();
  for (const c of list) {
    const id = typeof c === 'string' ? c : isRecordObject(c) ? c['id'] : undefined;
    if (typeof id === 'string') out.add(id);
  }
  return out;
}

export interface ValidateOptions {
  components?: unknown;
  /**
   * Keep the ID of a "set" record as given (printable text of 200 characters or less) instead of
   * refusing an ID that differs from recordId. The page uses it: it shows the records that the
   * server or the build gave, and the server is the one that checks the ID of a write.
   */
  keepId?: boolean;
}
export type Validation = { ok: true; errors: string[]; record: OverrideRecord } | { ok: false; errors: string[]; record: null };

/**
 * Validate and normalize one record. The result record is a new object with kebab-case CSS names
 * and no unknown field. A record with an error is never written. opts.components: the component
 * registry (see componentIds); when given, an insert record must name a component of it.
 * Never throws: every failure is a message in errors.
 */
export function validateRecord(input: unknown, opts: ValidateOptions = {}): Validation {
  const errors: string[] = [];
  if (!isRecordObject(input)) return { ok: false, errors: ['record is not an object'], record: null };
  const inp = input;
  // The draft keeps the key order of the reference implementation: files keep their layout.
  const r: { [k: string]: unknown } = {};
  const op = own(inp, 'op') === undefined ? 'set' : own(inp, 'op');
  if (op !== 'set' && op !== 'insert') errors.push('op must be one of ' + OPS.join(', '));
  const insert = op === 'insert';
  if (insert) {
    r['op'] = 'insert';
    // The HTML of an insert never comes from the record: the page clones the template of the
    // component from the build config. A record only names the component.
    const comp = own(inp, 'component');
    if (!str(comp, LIMITS.component) || !COMPONENT_RE.test(comp)) errors.push('component must be a component ID');
    else {
      const known = componentIds(opts.components);
      if (known && !known.has(comp)) errors.push('component ' + comp + ' is not in the component registry');
      r['component'] = comp;
    }
    const index = own(inp, 'index');
    if (index !== undefined && index !== null) {
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 10000) errors.push('index must be an integer from 0 to 10000');
      else r['index'] = index;
    }
    if (own(inp, 'html') !== undefined || own(inp, 'template') !== undefined) errors.push('an insert record cannot carry HTML');
  }
  const t = own(inp, 'target');
  const target: Target = {};
  let hasTarget = false;
  if (!isRecordObject(t)) errors.push('target must be { id } or { path }');
  else {
    hasTarget = true;
    r['target'] = target;
    const id = own(t, 'id'), index = own(t, 'index'), path = own(t, 'path');
    if (id !== undefined) {
      if (!str(id, LIMITS.id) || !ID_RE.test(id)) errors.push('target.id is not a valid element ID');
      else target.id = id;
    }
    if (index !== undefined) {
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 1 || index > 100000) errors.push('target.index must be an integer >= 1');
      else target.index = index;
    }
    if (path !== undefined) {
      if (!str(path, LIMITS.path) || !path.trim() || FORBIDDEN_SELECTOR.test(path)) errors.push('target.path is not a safe CSS path');
      else target.path = path;
    }
    if (!target.id && !target.path) errors.push('target needs an id or a path');
    // A repeated item ([*]) is one instance: the CSS needs its path.
    if (target.id && /\[\*\]/.test(target.id) && !target.path) errors.push('a repeated element ID ([*]) needs target.path');
  }
  const scope: [string, number][] = [['screen', LIMITS.screen], ['state', LIMITS.state], ['stateKey', LIMITS.stateKey]];
  for (const [k, max] of scope) {
    const v = own(inp, k);
    if (v === undefined || v === null) { r[k] = null; continue; }
    if (!str(v, max)) errors.push(k + ' must be a string of ' + max + ' characters or less');
    else r[k] = v;
  }
  if (r['state'] && !r['stateKey']) errors.push('a record scoped to a state needs stateKey');
  const sk = r['stateKey'];
  if (typeof sk === 'string' && sk && FORBIDDEN_SELECTOR.test(sk)) errors.push('stateKey has a forbidden character');
  const css: CssMap = {};
  r['css'] = css;
  const inCss = own(inp, 'css') === undefined ? {} : own(inp, 'css');
  if (!isRecordObject(inCss)) errors.push('css must be an object');
  else {
    for (const k0 of Object.keys(inCss)) {
      const v = inCss[k0];
      const k = cssName(k0);
      if (!k) { errors.push('css.' + k0 + ' is not an allowed property'); continue; }
      if (typeof v !== 'string' && typeof v !== 'number') { errors.push('css.' + k0 + ' must be a string'); continue; }
      const s = String(v).trim();
      if (!s || s.length > LIMITS.value) { errors.push('css.' + k0 + ' is empty or too long'); continue; }
      if (FORBIDDEN_VALUE.test(s)) { errors.push('css.' + k0 + ' has a forbidden text'); continue; }
      if (!PROPS[k].test(s)) { errors.push('css.' + k0 + ' value "' + s + '" has a wrong form'); continue; }
      css[k] = s;
    }
  }
  const text = own(inp, 'text');
  if (text !== undefined && text !== null) {
    if (insert) {
      // Insert: { <prop name>: text } for the text props of the component.
      if (!isRecordObject(text)) errors.push('text of an insert must be { <prop>: text }');
      else {
        const keys = Object.keys(text);
        if (keys.length > LIMITS.props) errors.push('text has more than ' + LIMITS.props + ' props');
        const out: { [k: string]: string } = {};
        r['text'] = out;
        for (const k of keys.slice(0, LIMITS.props)) {
          const tv = text[k];
          if (!PROP_RE.test(k)) errors.push('text.' + k.slice(0, 40) + ' is not a prop name');
          else if (!str(tv, LIMITS.text)) errors.push('text.' + k + ' must be a string of ' + LIMITS.text + ' characters or less');
          else out[k] = tv;
        }
      }
    } else if (!str(text, LIMITS.text)) errors.push('text must be a string of ' + LIMITS.text + ' characters or less');
    else r['text'] = text;
  }
  if (!insert && !Object.keys(css).length && r['text'] === undefined) errors.push('a record needs css or text');
  // Tokens (9.1): the token name of each style value that matches one, and offToken when a
  // style value of a token group matches no token.
  const tokens = own(inp, 'tokens');
  if (tokens !== undefined && tokens !== null) {
    if (!isRecordObject(tokens)) errors.push('tokens must be { <property>: <token name> }');
    else {
      const out: { [k: string]: string } = {};
      for (const k0 of Object.keys(tokens)) {
        const v = tokens[k0];
        const k = cssName(k0);
        if (!k || !isTokenProp(k)) errors.push('tokens.' + k0.slice(0, 40) + ' is not a token property');
        else if (!str(v, LIMITS.token) || !v || /[\x00-\x1f\x7f<>{}]/.test(v)) errors.push('tokens.' + k0 + ' is not a token name');
        else out[k] = v;
      }
      if (Object.keys(out).length) r['tokens'] = out;
    }
  }
  const off = own(inp, 'offToken');
  if (off !== undefined && off !== null) {
    if (typeof off !== 'boolean') errors.push('offToken must be true or false');
    else if (off) r['offToken'] = true;
  }
  r['note'] = '';
  const note = own(inp, 'note');
  if (note !== undefined && note !== null) { if (!str(note, LIMITS.note)) errors.push('note is too long'); else r['note'] = note; }
  r['author'] = '';
  const author = own(inp, 'author');
  if (author !== undefined && author !== null) { if (!str(author, LIMITS.author)) errors.push('author is too long'); else r['author'] = author; }
  const date = own(inp, 'date');
  r['date'] = typeof date === 'string' && date.length <= LIMITS.date && !Number.isNaN(Date.parse(date)) ? date : new Date().toISOString();
  const status = own(inp, 'status') === undefined ? 'pending' : own(inp, 'status');
  r['status'] = status;
  if (!isStatus(status)) errors.push('status must be one of ' + STATUS.join(', '));
  // reason: why a record was rejected, or the note of a hand-off to an agent (requested).
  const reason = own(inp, 'reason');
  if (reason !== undefined && reason !== null) { if (!str(reason, LIMITS.note)) errors.push('reason is too long'); else if (reason) r['reason'] = reason; }
  // source: the tool that made a proposed record, for example { concept: "<concept id>" } (9.8).
  const source = own(inp, 'source');
  if (source !== undefined && source !== null) {
    if (!isRecordObject(source) || Object.keys(source).length > 8) errors.push('source must be an object of up to 8 text fields');
    else {
      const out: { [k: string]: string | number | boolean } = {};
      r['source'] = out;
      for (const k of Object.keys(source)) {
        const v = source[k];
        if (!PROP_RE.test(k) || !(typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') || String(v).length > 200) errors.push('source.' + String(k).slice(0, 40) + ' must be a short text');
        else out[k] = v;
      }
    }
  }
  if (hasTarget && !errors.length) {
    const id = own(inp, 'id');
    if (insert) {
      if (id !== undefined && (typeof id !== 'string' || !INSERT_ID_RE.test(id))) errors.push('id of an insert must be "i-" and 6 to 40 lowercase letters or digits');
      else r['id'] = id !== undefined ? id : 'i-' + fnv(JSON.stringify([r['component'], r['target'], r['state'], r['index'], r['date'], r['author']])) + fnv(String(Math.random()));
    } else {
      const want = recordId(target, r['state']);
      if (opts.keepId && typeof id === 'string' && /^[!-~]{1,200}$/.test(id)) r['id'] = id;
      else {
        if (id !== undefined && id !== want) errors.push('id must be ' + want + ' (target and state scope)');
        r['id'] = want;
      }
    }
  }
  if (errors.length) return { ok: false, errors, record: null };
  // Every field was checked above against the OverrideRecord shape.
  return { ok: true, errors: [], record: r as unknown as OverrideRecord };
}
function cssName(k: string): CssProp | null {
  const a = Object.prototype.hasOwnProperty.call(ALIAS, k) ? ALIAS[k] : undefined;
  if (a) return a;
  return (CSS_PROPS as readonly string[]).indexOf(k) >= 0 ? k as CssProp : null;
}
function isTokenProp(k: string): k is TokenProp { return Object.prototype.hasOwnProperty.call(TOKEN_GROUP, k); }
function isStatus(v: unknown): v is Status { return typeof v === 'string' && (STATUS as readonly string[]).indexOf(v) >= 0; }

/** True when v is an accepted value of the CSS property prop (the page checks before a write). */
export function validValue(prop: string, v: unknown): boolean {
  const k = cssName(prop);
  if (!k) return false;
  const s = String(v === undefined || v === null ? '' : v).trim();
  return !!s && s.length <= LIMITS.value && !FORBIDDEN_VALUE.test(s) && PROPS[k].test(s);
}

// ----------------------------------------------------------------------------- CSS text
/** Split a selector list on the commas of the top level (not inside () or [] or quotes). */
export function splitSelectorList(sel: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '', q = '';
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

/** The ID map entry for an ID (first match in map order), or null. */
export function findIdEntry(idMaps: unknown, id: string): IdMapEntry | null {
  if (!Array.isArray(idMaps)) return null;
  for (const m of idMaps) {
    const els: unknown = isRecordObject(m) ? m['elements'] : null;
    if (!Array.isArray(els)) continue;
    for (const e of els) if (isRecordObject(e) && e['id'] === id && typeof e['selector'] === 'string') return { id, selector: e['selector'] };
  }
  return null;
}

/** A clone of a template has the classes of the page: a "set" rule skips the inserted nodes. */
export const NOT_INSERTED = ':not([data-tux-inserted]):not([data-tux-inserted] *)';

export interface SelectorOptions {
  idMaps?: unknown;
  stage?: string;
  /** The list has an active insert: a "set" rule skips the inserted nodes. */
  inserts?: boolean;
  /** Leave out the state-key prefix (to find the elements of the current state). */
  unscoped?: boolean;
}
/**
 * The CSS selector of a record, or null when the target cannot be named. Rules:
 * a repeated item (target.index or an ID with [*]) and a target with only a path use the path;
 * a unique element ID uses the selector of its map entry, scoped under the stage;
 * a record scoped to a state adds html[data-tux-key="<stateKey>"] in front;
 * an insert record names its own node: [data-tux-inserted="<record id>"].
 */
export function selectorFor(rec: unknown, opts: SelectorOptions = {}): string | null {
  if (!isRecordObject(rec)) return null;
  const t = rec['target'];
  if (!isRecordObject(t)) return null;
  const stage = typeof opts.stage === 'string' ? opts.stage : 'body';
  let parts: string[] | null = null;
  if (rec['op'] === 'insert') {
    const id = rec['id'];
    if (typeof id !== 'string' || !INSERT_ID_RE.test(id)) return null;
    parts = [stage + ' [data-tux-inserted="' + id + '"]'];
  } else {
    const tid = t['id'], tpath = t['path'];
    const repeated = !!t['index'] || (typeof tid === 'string' && /\[\*\]/.test(tid));
    if (typeof tid === 'string' && tid && !repeated) {
      const e = findIdEntry(opts.idMaps, tid);
      if (e && e.selector && !FORBIDDEN_SELECTOR.test(e.selector))
        parts = splitSelectorList(e.selector).map(p => p.indexOf(stage) === 0 ? p : stage + ' ' + p);
    }
    if (!parts && typeof tpath === 'string' && tpath && !FORBIDDEN_SELECTOR.test(tpath)) parts = [tpath];
    if (!parts || !parts.length) return null;
    if (opts.inserts) parts = parts.map(p => p.indexOf('::') >= 0 ? p : p + NOT_INSERTED);
  }
  const state = rec['state'], stateKey = rec['stateKey'];
  if (!opts.unscoped && state && stateKey) {
    const k = String(stateKey).replace(/["\\]/g, '\\$&');
    parts = parts.map(p => 'html[data-tux-key="' + k + '"] ' + p);
  }
  return parts.join(', ');
}

/** Declarations of a record, each with !important, in the order of CSS_PROPS. */
export function declarations(css: unknown): string {
  if (!isRecordObject(css)) return '';
  const out: string[] = [];
  for (const k of CSS_PROPS) { const v = css[k]; if (v !== undefined) out.push(k + ':' + String(v) + ' !important'); }
  return out.join(';');
}

/**
 * The override rules of a record list, one line per rule. Only valid ACTIVE records with CSS give
 * a rule. validate: a function that returns the normalized record or null (the bridge passes a
 * cached one); by default each record is validated here.
 */
export function cssText(records: unknown, opts: SelectorOptions = {}, validate: (r: unknown) => OverrideRecord | null = validRecord): string {
  const lines: string[] = [];
  const list: OverrideRecord[] = [];
  if (Array.isArray(records)) for (const r of records) { const v = validate(r); if (v && isActive(v)) list.push(v); }
  const inserts = list.some(r => r.op === 'insert');
  for (const r of list) {
    const d = declarations(r.css);
    if (!d) continue;
    const sel = selectorFor(r, { ...opts, inserts, unscoped: false });
    if (sel) lines.push(sel + '{' + d + '}');
  }
  return lines.join('\n');
}
function validRecord(r: unknown): OverrideRecord | null { const v = validateRecord(r); return v.ok ? v.record : null; }

/**
 * The text of <style id="tux-overrides">: the rules of cssText inside the override layer, or ''
 * when no record gives a rule (no style text, so the page stays as without overrides).
 */
export function styleText(records: unknown, opts: SelectorOptions = {}, validate?: (r: unknown) => OverrideRecord | null): string {
  return wrapLayer(cssText(records, opts, validate));
}
/** Put rules inside the override layer. '' stays ''. */
export function wrapLayer(rules: string): string {
  return rules ? '@layer ' + OVERRIDE_LAYER + '{\n' + rules + '\n}' : '';
}
