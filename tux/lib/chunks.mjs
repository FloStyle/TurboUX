// Finer modules (live-contract.md 9.11): cut an inline script at its top-level statements, group the
// chunks into files by name rules, and join them back byte for byte.
//
// Layout of one script that is split by declaration:
//   modules/NN_slug.chunks.json   chunk manifest; the shell placeholder names this file
//   modules/NN_slug.js            the chunks of the default group (the script itself)
//   modules/<group>.js            the chunks of a named group ("screens/home" -> screens.home.js)
// A group file holds chunks of one or more scripts, each chunk starts with the marker
// "/*tux:chunk <n>*/". n counts the chunks of the whole page, so the order is global.
// joinChunks() reads only through a readPart(path) callback: the build stays unchanged.
//
// All text is a latin1 string (one char per byte), as in legacy-html.mjs.

export const CHUNK_FORMAT = 'turboux-chunks';
export const MANIFEST_SUFFIX = '.chunks.json';
export const MARKER_TEXT = '/*tux:chunk ';
const MARKER_RE = /\/\*tux:chunk (\d+)\*\//g;
const GROUP_RE = /^(?!.*\.\.)[a-z0-9][a-z0-9_.-]*(?:\/[a-z0-9][a-z0-9_.-]*)*$/;
const BANNER_RE = /(?:\/\/|\/\*)\s*={3,}\s*(.+?)\s*={3,}/g;

export const marker = n => `/*tux:chunk ${n}*/`;
export const isChunkManifest = file => typeof file === 'string' && file.endsWith(MANIFEST_SUFFIX);

// Characters after which a "/" starts a regex literal and not a division.
const REGEX_AFTER = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^', '']);
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
const DECL_LINE = /^(?:async\s+function\b|function\b|const\s|let\s|var\s|class\s)/;

// Scan JS source. Returns { cuts: [offsets], skeleton } where skeleton has the same length as
// src: strings, comments, regex and template text are spaces, and everything inside a
// bracket of depth >= 1 is a space too, so a name search sees only top-level code.
// A cut is an offset where a new top-level statement starts. Cuts are only a grouping aid:
// any cut position still joins back to the same bytes.
export function scanStatements(src) {
  const n = src.length;
  const sk = new Array(n);
  const cuts = [];
  let depth = 0;
  // Stack of the bracket depth at which each open template expression "${" started.
  const tpl = [];
  let lastSig = '';       // last significant char at any depth (for the regex test)
  let lastWord = '';      // last identifier, for "return /re/"
  let chunkStart = 0;
  let sigSinceCut = false;  // the current chunk holds code (not only comments)
  let lastCodeLineEnd = -1; // offset after the newline of the last depth-0 line with code
  let lineHasCode = false;
  let i = 0;
  const blank = (a, b) => { for (let k = a; k < b; k++) sk[k] = src[k] === '\n' ? '\n' : ' '; };
  const keep = (k, ch) => { sk[k] = depth > 0 && !'{}()[]'.includes(ch) ? ' ' : ch; };
  const cut = at => { if (at > chunkStart && at < n) { cuts.push(at); chunkStart = at; sigSinceCut = false; } };
  // Template body from i (after the backtick or after the "}" of an expression).
  const scanTemplate = () => {
    while (i < n) {
      const c = src[i];
      if (c === '\\') { blank(i, Math.min(n, i + 2)); i += 2; continue; }
      if (c === '`') { blank(i, i + 1); i++; return; }
      if (c === '$' && src[i + 1] === '{') { blank(i, i + 2); i += 2; tpl.push(depth); depth++; return 'expr'; }
      blank(i, i + 1); i++;
    }
  };
  while (i < n) {
    const c = src[i];
    if (c === '\n') {
      sk[i] = '\n';
      if (depth === 0 && !tpl.length) {
        if (lineHasCode) lastCodeLineEnd = i + 1;
        lineHasCode = false;
        // A statement that ends with ";" or "}" at the end of a line ends the chunk.
        if (sigSinceCut && (lastSig === ';' || lastSig === '}')) cut(i + 1);
      }
      i++; continue;
    }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') { sk[i] = c; i++; continue; }
    // A declaration that starts at column 0 of a top-level line is a new statement, even with
    // no ";" before it (ASI style). The comment lines right above it go with it.
    if (depth === 0 && !tpl.length && (i === 0 || src[i - 1] === '\n') && sigSinceCut && DECL_LINE.test(src.slice(i, i + 16))) {
      cut(lastCodeLineEnd > chunkStart ? lastCodeLineEnd : i);
    }
    if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); const end = e < 0 ? n : e; blank(i, end); i = end; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; blank(i, end); i = end; continue; }
    if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < n && src[k] !== c && src[k] !== '\n') k += src[k] === '\\' ? 2 : 1;
      const end = Math.min(n, k + 1);
      blank(i, end); i = end; lastSig = 'a'; lastWord = ''; lineHasCode = true; sigSinceCut = true; continue;
    }
    if (c === '`') { blank(i, i + 1); i++; lineHasCode = true; sigSinceCut = true; const r = scanTemplate(); if (r !== 'expr') { lastSig = 'a'; lastWord = ''; } else lastSig = '{'; continue; }
    if (c === '/' && (REGEX_AFTER.has(lastSig) || REGEX_KEYWORDS.has(lastWord))) {
      let k = i + 1, cls = false;
      while (k < n && src[k] !== '\n') {
        if (src[k] === '\\') { k += 2; continue; }
        if (src[k] === '[') cls = true; else if (src[k] === ']') cls = false; else if (src[k] === '/' && !cls) break;
        k++;
      }
      k++;
      while (k < n && /[a-z]/i.test(src[k])) k++;
      blank(i, k); i = k; lastSig = 'a'; lastWord = ''; lineHasCode = true; sigSinceCut = true; continue;
    }
    if (c === '}' && tpl.length && depth - 1 === tpl[tpl.length - 1]) {
      // End of a template expression: back to the template text.
      tpl.pop(); depth--; blank(i, i + 1); i++;
      const r = scanTemplate();
      if (r !== 'expr') { lastSig = 'a'; lastWord = ''; } else lastSig = '{';
      continue;
    }
    if (c === '{' || c === '(' || c === '[') { keep(i, c); depth++; }
    else if (c === '}' || c === ')' || c === ']') { depth = Math.max(0, depth - 1); keep(i, c); }
    else keep(i, c);
    if (/[A-Za-z0-9_$]/.test(c)) {
      let k = i;
      while (k < n && /[A-Za-z0-9_$]/.test(src[k])) { keep(k, src[k]); k++; }
      lastWord = src.slice(i, k); lastSig = 'a'; i = k;
    } else { lastSig = c; lastWord = ''; i++; }
    lineHasCode = true; sigSinceCut = true;
  }
  return { cuts, skeleton: sk.join('') };
}

// Top-level names that a chunk declares or assigns, read from the skeleton.
export function declaredNames(skel) {
  const names = [];
  const add = v => { if (v && !names.includes(v)) names.push(v); };
  for (const m of skel.matchAll(/(?:^|[;}\n])\s*(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g)) add(m[1]);
  for (const m of skel.matchAll(/(?:^|[;}\n])\s*class\s+([A-Za-z_$][\w$]*)/g)) add(m[1]);
  for (const m of skel.matchAll(/(?:^|[;}\n])\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) add(m[1]);
  for (const m of skel.matchAll(/(?:^|[;}\n])\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*=(?!=)/g)) add(m[1]);
  return names;
}

// split.groups.json -> [{ group, re, on }]. Throws with every problem found.
export function compileGroups(doc) {
  const list = Array.isArray(doc) ? doc : doc && Array.isArray(doc.groups) ? doc.groups : null;
  if (!list) throw new Error('split.groups.json: "groups" must be an array');
  const errs = [], out = [];
  list.forEach((g, i) => {
    if (!g || typeof g.group !== 'string' || !GROUP_RE.test(g.group)) { errs.push(`groups[${i}].group must match ${GROUP_RE}`); return; }
    if (typeof g.match !== 'string' || !g.match) { errs.push(`groups[${i}].match must be a regex text`); return; }
    const on = g.on === undefined ? 'any' : g.on;
    if (!['any', 'name', 'banner'].includes(on)) { errs.push(`groups[${i}].on must be any, name or banner`); return; }
    if (g.script !== undefined && (typeof g.script !== 'string' || !g.script)) { errs.push(`groups[${i}].script must be a regex text`); return; }
    try { out.push({ group: g.group, re: new RegExp(g.match), on, script: g.script ? new RegExp(g.script) : null }); } catch (e) { errs.push(`groups[${i}]: ${e.message}`); }
  });
  if (errs.length) throw new Error('split.groups.json is not valid:\n  - ' + errs.join('\n  - '));
  return out;
}

export const groupFile = (folder, group) => `${folder}/${group.split('/').join('.')}.js`;

// Pick the group of a chunk: first rule that matches a declared name or the banner. null = default.
// A rule with `script` applies only to the scripts whose file path matches it.
export function pickGroup(rules, names, banner, script = '') {
  for (const r of rules) {
    if (r.script && !r.script.test(script)) continue;
    if (r.on !== 'banner' && names.some(nm => r.re.test(nm))) return r.group;
    if (r.on !== 'name' && banner && r.re.test(banner)) return r.group;
  }
  return null;
}

// Cut one script body into grouped chunks. Returns [{ group|null, text, names, banner }], with
// adjacent chunks of the same group merged. The concatenation of the texts is the body.
export function cutScript(body, rules, script = '') {
  if (body.includes(MARKER_TEXT)) throw new Error(`the script already contains the text "${MARKER_TEXT}": cannot cut it without loss`);
  const { cuts, skeleton } = scanStatements(body);
  const bounds = [0, ...cuts, body.length];
  const out = [];
  let banner = '';
  for (let k = 0; k < bounds.length - 1; k++) {
    const a = bounds[k], b = bounds[k + 1];
    if (b <= a) continue;
    const text = body.slice(a, b);
    for (const m of text.matchAll(BANNER_RE)) banner = m[1];
    const names = declaredNames(skeleton.slice(a, b));
    const group = pickGroup(rules, names, banner, script);
    const prev = out[out.length - 1];
    if (prev && prev.group === group) { prev.text += text; for (const x of names) if (!prev.names.includes(x)) prev.names.push(x); }
    else out.push({ group, text, names, banner });
  }
  return out;
}

// Split the scripts of a page part list by declaration. parts: [{ kind, file, content }] as
// splitHtml gives them. Returns { parts, placeholders: Map(script file -> manifest file) }:
// the scripts become manifests plus group files; styles stay as they are.
export function chunkParts(parts, rules) {
  const files = new Map();   // file -> [{ n, text }]
  const order = [];
  const out = [];
  const placeholders = new Map();
  let n = 0;
  for (const p of parts) {
    if (p.kind !== 'script') { out.push(p); continue; }
    const folder = p.file.slice(0, p.file.lastIndexOf('/'));
    const chunks = cutScript(p.content, rules, p.file);
    const first = n + 1;
    const used = [];
    for (const c of chunks) {
      const f = c.group ? groupFile(folder, c.group) : p.file;
      if (!files.has(f)) { files.set(f, []); order.push(f); }
      files.get(f).push({ n: ++n, text: c.text });
      if (!used.includes(f)) used.push(f);
    }
    const manifestFile = p.file.replace(/\.js$/, '') + MANIFEST_SUFFIX;
    const manifest = { format: CHUNK_FORMAT, version: 1, script: p.file, first, last: n, files: used };
    // An empty script body has no chunk: keep the plain file (nothing to group).
    if (!chunks.length) { out.push(p); continue; }
    out.push({ kind: 'script', file: manifestFile, content: JSON.stringify(manifest, null, 1) + '\n', manifest: true });
    placeholders.set(p.file, manifestFile);
  }
  const scriptFiles = new Set(parts.filter(p => p.kind === 'script').map(p => p.file));
  for (const f of order) {
    if (out.some(p => p.file === f) && !scriptFiles.has(f)) throw new Error(`group file ${f} has the name of another part`);
    out.push({ kind: 'script', file: f, content: files.get(f).map(c => marker(c.n) + c.text).join(''), group: true });
  }
  return { parts: out, placeholders };
}

// Chunks of a group file: Map(n -> text). Throws when the file is not a chunk file.
export function parseChunkFile(text, file = 'chunk file') {
  const out = new Map();
  const ms = [...text.matchAll(MARKER_RE)];
  if (!ms.length || ms[0].index !== 0) throw new Error(`${file}: a chunk file must start with a ${MARKER_TEXT}<n>*/ marker`);
  ms.forEach((m, k) => {
    const n = Number(m[1]);
    if (out.has(n)) throw new Error(`${file}: chunk ${n} is twice in the file`);
    out.set(n, text.slice(m.index + m[0].length, k + 1 < ms.length ? ms[k + 1].index : text.length));
  });
  return out;
}

// Script text from a manifest (object or JSON text): read the group files, keep the chunks
// first..last, in number order, markers removed. Throws on a missing or extra chunk.
export function joinChunks(manifest, readPart, name = 'chunk manifest') {
  const m = typeof manifest === 'string' ? JSON.parse(manifest) : manifest;
  if (!m || m.format !== CHUNK_FORMAT || !Array.isArray(m.files) || !Number.isInteger(m.first) || !Number.isInteger(m.last))
    throw new Error(`${name}: not a ${CHUNK_FORMAT} manifest`);
  const got = new Map();
  for (const f of m.files) {
    for (const [n, t] of parseChunkFile(readPart(f), f)) {
      if (n < m.first || n > m.last) continue;
      if (got.has(n)) throw new Error(`${name}: chunk ${n} is in more than one file`);
      got.set(n, t);
    }
  }
  let s = '';
  for (let n = m.first; n <= m.last; n++) {
    if (!got.has(n)) throw new Error(`${name}: chunk ${n} is missing (files: ${m.files.join(', ')})`);
    s += got.get(n);
  }
  return s;
}
