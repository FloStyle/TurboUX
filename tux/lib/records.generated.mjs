// Generated from typed/runtime by tools/package-runtime.mjs. Edit the TypeScript source.
// typed/runtime/records.ts
var FORMAT_VERSION = 1;
var OVERRIDE_LAYER = "turboux-override";
var NUM = "-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)";
var LEN = NUM + "px";
var COLOR = /^(#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/deg]+\)|[a-z]{3,30})$/i;
var CSS_PROPS = ["translate", "width", "height", "color", "background-color", "font-size", "font-weight", "opacity", "border-radius", "visibility", "display", "position", "left", "top"];
var PROPS = {
  translate: new RegExp("^" + LEN + "(?: " + LEN + ")?$"),
  width: new RegExp("^(?:" + NUM + "(?:px|%)|auto)$"),
  height: new RegExp("^(?:" + NUM + "(?:px|%)|auto)$"),
  color: COLOR,
  "background-color": COLOR,
  "font-size": new RegExp("^" + NUM + "px$"),
  "font-weight": /^(?:[1-9]00|normal|bold|bolder|lighter)$/,
  opacity: /^(?:0|1|0?\.\d+|1\.0+)$/,
  "border-radius": new RegExp("^" + NUM + "(?:px|%)(?: " + NUM + "(?:px|%)){0,3}$"),
  visibility: /^(?:hidden|visible)$/,
  display: /^(?:none|inline-block)$/,
  position: /^relative$/,
  left: new RegExp("^" + LEN + "$"),
  top: new RegExp("^" + LEN + "$")
};
var ALIAS = { backgroundColor: "background-color", fontSize: "font-size", fontWeight: "font-weight", borderRadius: "border-radius" };
var FORBIDDEN_VALUE = /url\(|expression|@import|[<>{};!\\"]|\/\*|[\x00-\x1f\x7f]/i;
var FORBIDDEN_SELECTOR = /[{}<;@]|\/\*|[\x00-\x1f\x7f]/;
var STATUS = ["pending", "requested", "rejected", "proposed", "applied"];
var ACTIVE = ["pending", "requested"];
var OPS = ["set", "insert"];
var LIMITS = { records: 2e3, id: 200, path: 600, screen: 120, state: 160, stateKey: 300, value: 120, text: 2e3, note: 2e3, author: 80, date: 40, component: 120, props: 20, token: 120, template: 65536, templates: 1048576, tokens: 600 };
var ID_RE = /^[A-Za-z0-9_.:\-[\]*]+$/;
var INSERT_ID_RE = /^i-[0-9a-z]{6,40}$/;
var COMPONENT_RE = /^[A-Za-z0-9_.:\-]{1,120}$/;
var PROP_RE = /^[A-Za-z0-9_.\-]{1,40}$/;
var TOKEN_GROUP = { color: "color", "background-color": "color", "font-size": "fontSize", "border-radius": "radius" };
function isRecordObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function own(o, k) {
  return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : void 0;
}
function isActive(rec) {
  if (!isRecordObject(rec)) return false;
  const s = own(rec, "status");
  return s === void 0 ? true : s === "pending" || s === "requested";
}
function fnv(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return ("0000000" + h.toString(16)).slice(-8);
}
function recordId(target, state) {
  const t = isRecordObject(target) ? target : {};
  const id = own(t, "id"), index = own(t, "index"), path = own(t, "path");
  const key = id ? "id:" + String(id) + (index ? "#" + String(index) : "") : "path:" + (path ? String(path) : "");
  return "o-" + fnv(key + "|" + (state ? String(state) : "*"));
}
function str(v, max) {
  return typeof v === "string" && v.length <= max;
}
function componentIds(reg) {
  if (!reg) return null;
  if (reg instanceof Set) {
    const out2 = /* @__PURE__ */ new Set();
    reg.forEach((x) => {
      if (typeof x === "string") out2.add(x);
    });
    return out2;
  }
  const list = Array.isArray(reg) ? reg : isRecordObject(reg) && Array.isArray(reg["components"]) ? reg["components"] : [];
  const out = /* @__PURE__ */ new Set();
  for (const c of list) {
    const id = typeof c === "string" ? c : isRecordObject(c) ? c["id"] : void 0;
    if (typeof id === "string") out.add(id);
  }
  return out;
}
function validateRecord(input, opts = {}) {
  const errors = [];
  if (!isRecordObject(input)) return { ok: false, errors: ["record is not an object"], record: null };
  const inp = input;
  const r = {};
  const op = own(inp, "op") === void 0 ? "set" : own(inp, "op");
  if (op !== "set" && op !== "insert") errors.push("op must be one of " + OPS.join(", "));
  const insert = op === "insert";
  if (insert) {
    r["op"] = "insert";
    const comp = own(inp, "component");
    if (!str(comp, LIMITS.component) || !COMPONENT_RE.test(comp)) errors.push("component must be a component ID");
    else {
      const known = componentIds(opts.components);
      if (known && !known.has(comp)) errors.push("component " + comp + " is not in the component registry");
      r["component"] = comp;
    }
    const index = own(inp, "index");
    if (index !== void 0 && index !== null) {
      if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 1e4) errors.push("index must be an integer from 0 to 10000");
      else r["index"] = index;
    }
    if (own(inp, "html") !== void 0 || own(inp, "template") !== void 0) errors.push("an insert record cannot carry HTML");
  }
  const t = own(inp, "target");
  const target = {};
  let hasTarget = false;
  if (!isRecordObject(t)) errors.push("target must be { id } or { path }");
  else {
    hasTarget = true;
    r["target"] = target;
    const id = own(t, "id"), index = own(t, "index"), path = own(t, "path");
    if (id !== void 0) {
      if (!str(id, LIMITS.id) || !ID_RE.test(id)) errors.push("target.id is not a valid element ID");
      else target.id = id;
    }
    if (index !== void 0) {
      if (typeof index !== "number" || !Number.isInteger(index) || index < 1 || index > 1e5) errors.push("target.index must be an integer >= 1");
      else target.index = index;
    }
    if (path !== void 0) {
      if (!str(path, LIMITS.path) || !path.trim() || FORBIDDEN_SELECTOR.test(path)) errors.push("target.path is not a safe CSS path");
      else target.path = path;
    }
    if (!target.id && !target.path) errors.push("target needs an id or a path");
    if (target.id && /\[\*\]/.test(target.id) && !target.path) errors.push("a repeated element ID ([*]) needs target.path");
  }
  const scope = [["screen", LIMITS.screen], ["state", LIMITS.state], ["stateKey", LIMITS.stateKey]];
  for (const [k, max] of scope) {
    const v = own(inp, k);
    if (v === void 0 || v === null) {
      r[k] = null;
      continue;
    }
    if (!str(v, max)) errors.push(k + " must be a string of " + max + " characters or less");
    else r[k] = v;
  }
  if (r["state"] && !r["stateKey"]) errors.push("a record scoped to a state needs stateKey");
  const sk = r["stateKey"];
  if (typeof sk === "string" && sk && FORBIDDEN_SELECTOR.test(sk)) errors.push("stateKey has a forbidden character");
  const css = {};
  r["css"] = css;
  const inCss = own(inp, "css") === void 0 ? {} : own(inp, "css");
  if (!isRecordObject(inCss)) errors.push("css must be an object");
  else {
    for (const k0 of Object.keys(inCss)) {
      const v = inCss[k0];
      const k = cssName(k0);
      if (!k) {
        errors.push("css." + k0 + " is not an allowed property");
        continue;
      }
      if (typeof v !== "string" && typeof v !== "number") {
        errors.push("css." + k0 + " must be a string");
        continue;
      }
      const s = String(v).trim();
      if (!s || s.length > LIMITS.value) {
        errors.push("css." + k0 + " is empty or too long");
        continue;
      }
      if (FORBIDDEN_VALUE.test(s)) {
        errors.push("css." + k0 + " has a forbidden text");
        continue;
      }
      if (!PROPS[k].test(s)) {
        errors.push("css." + k0 + ' value "' + s + '" has a wrong form');
        continue;
      }
      css[k] = s;
    }
  }
  const text = own(inp, "text");
  if (text !== void 0 && text !== null) {
    if (insert) {
      if (!isRecordObject(text)) errors.push("text of an insert must be { <prop>: text }");
      else {
        const keys = Object.keys(text);
        if (keys.length > LIMITS.props) errors.push("text has more than " + LIMITS.props + " props");
        const out = {};
        r["text"] = out;
        for (const k of keys.slice(0, LIMITS.props)) {
          const tv = text[k];
          if (!PROP_RE.test(k)) errors.push("text." + k.slice(0, 40) + " is not a prop name");
          else if (!str(tv, LIMITS.text)) errors.push("text." + k + " must be a string of " + LIMITS.text + " characters or less");
          else out[k] = tv;
        }
      }
    } else if (!str(text, LIMITS.text)) errors.push("text must be a string of " + LIMITS.text + " characters or less");
    else r["text"] = text;
  }
  if (!insert && !Object.keys(css).length && r["text"] === void 0) errors.push("a record needs css or text");
  const tokens = own(inp, "tokens");
  if (tokens !== void 0 && tokens !== null) {
    if (!isRecordObject(tokens)) errors.push("tokens must be { <property>: <token name> }");
    else {
      const out = {};
      for (const k0 of Object.keys(tokens)) {
        const v = tokens[k0];
        const k = cssName(k0);
        if (!k || !isTokenProp(k)) errors.push("tokens." + k0.slice(0, 40) + " is not a token property");
        else if (!str(v, LIMITS.token) || !v || /[\x00-\x1f\x7f<>{}]/.test(v)) errors.push("tokens." + k0 + " is not a token name");
        else out[k] = v;
      }
      if (Object.keys(out).length) r["tokens"] = out;
    }
  }
  const off = own(inp, "offToken");
  if (off !== void 0 && off !== null) {
    if (typeof off !== "boolean") errors.push("offToken must be true or false");
    else if (off) r["offToken"] = true;
  }
  r["note"] = "";
  const note = own(inp, "note");
  if (note !== void 0 && note !== null) {
    if (!str(note, LIMITS.note)) errors.push("note is too long");
    else r["note"] = note;
  }
  r["author"] = "";
  const author = own(inp, "author");
  if (author !== void 0 && author !== null) {
    if (!str(author, LIMITS.author)) errors.push("author is too long");
    else r["author"] = author;
  }
  const date = own(inp, "date");
  r["date"] = typeof date === "string" && date.length <= LIMITS.date && !Number.isNaN(Date.parse(date)) ? date : (/* @__PURE__ */ new Date()).toISOString();
  const status = own(inp, "status") === void 0 ? "pending" : own(inp, "status");
  r["status"] = status;
  if (!isStatus(status)) errors.push("status must be one of " + STATUS.join(", "));
  const reason = own(inp, "reason");
  if (reason !== void 0 && reason !== null) {
    if (!str(reason, LIMITS.note)) errors.push("reason is too long");
    else if (reason) r["reason"] = reason;
  }
  const source = own(inp, "source");
  if (source !== void 0 && source !== null) {
    if (!isRecordObject(source) || Object.keys(source).length > 8) errors.push("source must be an object of up to 8 text fields");
    else {
      const out = {};
      r["source"] = out;
      for (const k of Object.keys(source)) {
        const v = source[k];
        if (!PROP_RE.test(k) || !(typeof v === "string" || typeof v === "number" || typeof v === "boolean") || String(v).length > 200) errors.push("source." + String(k).slice(0, 40) + " must be a short text");
        else out[k] = v;
      }
    }
  }
  if (hasTarget && !errors.length) {
    const id = own(inp, "id");
    if (insert) {
      if (id !== void 0 && (typeof id !== "string" || !INSERT_ID_RE.test(id))) errors.push('id of an insert must be "i-" and 6 to 40 lowercase letters or digits');
      else r["id"] = id !== void 0 ? id : "i-" + fnv(JSON.stringify([r["component"], r["target"], r["state"], r["index"], r["date"], r["author"]])) + fnv(String(Math.random()));
    } else {
      const want = recordId(target, r["state"]);
      if (opts.keepId && typeof id === "string" && /^[!-~]{1,200}$/.test(id)) r["id"] = id;
      else {
        if (id !== void 0 && id !== want) errors.push("id must be " + want + " (target and state scope)");
        r["id"] = want;
      }
    }
  }
  if (errors.length) return { ok: false, errors, record: null };
  return { ok: true, errors: [], record: r };
}
function cssName(k) {
  const a = Object.prototype.hasOwnProperty.call(ALIAS, k) ? ALIAS[k] : void 0;
  if (a) return a;
  return CSS_PROPS.indexOf(k) >= 0 ? k : null;
}
function isTokenProp(k) {
  return Object.prototype.hasOwnProperty.call(TOKEN_GROUP, k);
}
function isStatus(v) {
  return typeof v === "string" && STATUS.indexOf(v) >= 0;
}
function validValue(prop, v) {
  const k = cssName(prop);
  if (!k) return false;
  const s = String(v === void 0 || v === null ? "" : v).trim();
  return !!s && s.length <= LIMITS.value && !FORBIDDEN_VALUE.test(s) && PROPS[k].test(s);
}
function splitSelectorList(sel) {
  const out = [];
  let depth = 0, cur = "", q = "";
  for (const c of String(sel)) {
    if (q) {
      cur += c;
      if (c === q) q = "";
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      cur += c;
      continue;
    }
    if (c === "(" || c === "[") depth++;
    if (c === ")" || c === "]") depth--;
    if (c === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function findIdEntry(idMaps, id) {
  if (!Array.isArray(idMaps)) return null;
  for (const m of idMaps) {
    const els = isRecordObject(m) ? m["elements"] : null;
    if (!Array.isArray(els)) continue;
    for (const e of els) if (isRecordObject(e) && e["id"] === id && typeof e["selector"] === "string") return { id, selector: e["selector"] };
  }
  return null;
}
var NOT_INSERTED = ":not([data-tux-inserted]):not([data-tux-inserted] *)";
function selectorFor(rec, opts = {}) {
  if (!isRecordObject(rec)) return null;
  const t = rec["target"];
  if (!isRecordObject(t)) return null;
  const stage = typeof opts.stage === "string" ? opts.stage : "body";
  let parts = null;
  if (rec["op"] === "insert") {
    const id = rec["id"];
    if (typeof id !== "string" || !INSERT_ID_RE.test(id)) return null;
    parts = [stage + ' [data-tux-inserted="' + id + '"]'];
  } else {
    const tid = t["id"], tpath = t["path"];
    const repeated = !!t["index"] || typeof tid === "string" && /\[\*\]/.test(tid);
    if (typeof tid === "string" && tid && !repeated) {
      const e = findIdEntry(opts.idMaps, tid);
      if (e && e.selector && !FORBIDDEN_SELECTOR.test(e.selector))
        parts = splitSelectorList(e.selector).map((p) => p.indexOf(stage) === 0 ? p : stage + " " + p);
    }
    if (!parts && typeof tpath === "string" && tpath && !FORBIDDEN_SELECTOR.test(tpath)) parts = [tpath];
    if (!parts || !parts.length) return null;
    if (opts.inserts) parts = parts.map((p) => p.indexOf("::") >= 0 ? p : p + NOT_INSERTED);
  }
  const state = rec["state"], stateKey = rec["stateKey"];
  if (!opts.unscoped && state && stateKey) {
    const k = String(stateKey).replace(/["\\]/g, "\\$&");
    parts = parts.map((p) => 'html[data-tux-key="' + k + '"] ' + p);
  }
  return parts.join(", ");
}
function declarations(css) {
  if (!isRecordObject(css)) return "";
  const out = [];
  for (const k of CSS_PROPS) {
    const v = css[k];
    if (v !== void 0) out.push(k + ":" + String(v) + " !important");
  }
  return out.join(";");
}
function cssText(records, opts = {}, validate = validRecord) {
  const lines = [];
  const list = [];
  if (Array.isArray(records)) for (const r of records) {
    const v = validate(r);
    if (v && isActive(v)) list.push(v);
  }
  const inserts = list.some((r) => r.op === "insert");
  for (const r of list) {
    const d = declarations(r.css);
    if (!d) continue;
    const sel = selectorFor(r, { ...opts, inserts, unscoped: false });
    if (sel) lines.push(sel + "{" + d + "}");
  }
  return lines.join("\n");
}
function validRecord(r) {
  const v = validateRecord(r);
  return v.ok ? v.record : null;
}
function styleText(records, opts = {}, validate) {
  return wrapLayer(cssText(records, opts, validate));
}
function wrapLayer(rules) {
  return rules ? "@layer " + OVERRIDE_LAYER + "{\n" + rules + "\n}" : "";
}
export {
  ACTIVE,
  COMPONENT_RE,
  CSS_PROPS,
  FORBIDDEN_SELECTOR,
  FORBIDDEN_VALUE,
  FORMAT_VERSION,
  INSERT_ID_RE,
  LIMITS,
  NOT_INSERTED,
  OPS,
  OVERRIDE_LAYER,
  PROPS,
  PROP_RE,
  STATUS,
  TOKEN_GROUP,
  componentIds,
  cssText,
  declarations,
  findIdEntry,
  fnv,
  isActive,
  isRecordObject,
  recordId,
  selectorFor,
  splitSelectorList,
  styleText,
  validValue,
  validateRecord,
  wrapLayer
};
