// Split a single-file HTML page into shell + styles + modules + embedded files,
// and assemble it back. The contract is byte equality: assemble(split(x)) === x.
//
// All text here is handled as latin1 strings: one char per byte, so any byte
// sequence (UTF-8, CRLF, stray bytes) survives a read / slice / write cycle.
// Never decode the page as UTF-8 in this module.
import { createHash } from 'node:crypto';
import { chunkParts, isChunkManifest, joinChunks, MARKER_TEXT } from './chunks.mjs';

export const EMBED_MIN = 512;              // SPEC 5: data URIs of 512 chars or more are extracted
export const EMBED_TOKEN = 'tux-embedded:';
const PLACEHOLDER_RE = /<!--tux:(style|script) ([^\s>]+)-->/g;
const TOKEN_RE = /tux-embedded:([0-9a-f]{12})\.([a-z0-9]+)/g;

// One extension per mime type and back. A data URI is extracted only when its
// mime maps both ways, so the build can rebuild the exact header from the file name.
export const EXT_BY_MIME = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif',
  'image/svg+xml': 'svg', 'image/x-icon': 'ico',
  'font/otf': 'otf', 'font/ttf': 'ttf', 'font/woff': 'woff', 'font/woff2': 'woff2',
  'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'oga', 'video/mp4': 'mp4', 'video/webm': 'webm',
  'application/octet-stream': 'bin', 'application/json': 'json',
};
export const MIME_BY_EXT = Object.fromEntries(Object.entries(EXT_BY_MIME).map(([m, e]) => [e, m]));
// Extra names for files on disk (asset folders), not used for embedded tokens.
export const FILE_MIME = { ...MIME_BY_EXT, jpeg: 'image/jpeg', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', html: 'text/html', txt: 'text/plain', md: 'text/plain', ogg: 'video/ogg', mov: 'video/quicktime', m4v: 'video/mp4' };

export const sha256hex = buf => createHash('sha256').update(buf).digest('hex');

// Find the <style> and <script> elements outside HTML comments.
// Returns blocks with offsets into the string. bodyStart..bodyEnd is the raw body.
export function scanBlocks(html) {
  const out = [];
  const lower = html.toLowerCase();
  let p = 0;
  const openRe = /<!--|<(script|style)(?=[\s>\/])/g;
  for (;;) {
    openRe.lastIndex = p;
    const m = openRe.exec(lower);
    if (!m) break;
    if (m[0] === '<!--') {
      const e = lower.indexOf('-->', m.index + 4);
      p = e < 0 ? html.length : e + 3;
      continue;
    }
    const tag = m[1];
    const gt = lower.indexOf('>', m.index);
    if (gt < 0) break;
    const attrs = html.slice(m.index + 1 + tag.length, gt);
    const closeRe = new RegExp(`</${tag}(?=[\\s>/])`, 'g');
    closeRe.lastIndex = gt + 1;
    const c = closeRe.exec(lower);
    if (!c) throw new Error(`unclosed <${tag}> at offset ${m.index}`);
    const closeEnd = lower.indexOf('>', c.index) + 1;
    out.push({
      tag, attrs, openStart: m.index, bodyStart: gt + 1, bodyEnd: c.index, closeEnd,
      external: tag === 'script' && /\bsrc\s*=/i.test(attrs),
      id: (/\bid\s*=\s*["']?([^"'\s>]+)/i.exec(attrs) || [])[1] || '',
    });
    p = closeEnd;
  }
  return out;
}

// File slug from the first banner comment ("// ===== TITLE (...) =====" or "/* ===== TITLE ===== */").
// Falls back to the id attribute, then to the first word of the body.
export function slugFor(body, attrs = '', tag = 'script') {
  const head = body.slice(0, 2000);
  const b = /(?:\/\/|\/\*)\s*={3,}\s*(.+?)\s*={3,}/.exec(head);
  let raw = b ? b[1] : '';
  if (raw) raw = raw.replace(/\([^)]*\)?/g, ' ').replace(/"[^"]*"/g, m => m.slice(1, -1));
  if (!raw) raw = (/\bid\s*=\s*["']?([^"'\s>]+)/i.exec(attrs) || [])[1] || '';
  if (!raw) raw = (/[A-Za-z][A-Za-z0-9-]*/.exec(head.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')) || [])[0] || tag;
  let s = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length > 40) s = s.slice(0, 40).replace(/-[^-]*$/, '');
  return s || tag;
}

// Replace each long canonical base64 data URI by a token. Non-canonical or
// unknown-mime URIs stay inline: the build could not rebuild them byte for byte.
export function extractEmbedded(text, files = new Map()) {
  const re = /data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+\/]+={0,2})/g;
  const outText = text.replace(re, (all, mime, b64) => {
    if (all.length < EMBED_MIN) return all;
    const ext = EXT_BY_MIME[mime];
    if (!ext) return all;
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.toString('base64') !== b64) return all;
    const name = `${sha256hex(bytes).slice(0, 12)}.${ext}`;
    files.set(name, bytes);
    return EMBED_TOKEN + name;
  });
  return { text: outText, files };
}

// Token -> data URI. getBytes(name) returns a Buffer or throws.
export function restoreEmbedded(text, getBytes) {
  return text.replace(TOKEN_RE, (all, hash, ext) => {
    const mime = MIME_BY_EXT[ext];
    if (!mime) throw new Error(`embedded token with unknown extension: ${all}`);
    return `data:${mime};base64,${getBytes(`${hash}.${ext}`).toString('base64')}`;
  });
}

// Split a page. Returns { shell, parts: [{kind, file, content}], embedded: Map(name -> Buffer) }.
// Numbers count every element of the same tag, external scripts included, so
// a file name says where the block sits in the page.
export function splitHtml(html) {
  if (html.includes(EMBED_TOKEN)) throw new Error(`the page already contains the text "${EMBED_TOKEN}": cannot split it without loss`);
  PLACEHOLDER_RE.lastIndex = 0;
  if (PLACEHOLDER_RE.test(html)) throw new Error('the page already contains a <!--tux:...--> placeholder: cannot split it without loss');
  if (html.includes(MARKER_TEXT)) throw new Error(`the page already contains the text "${MARKER_TEXT}": cannot split it without loss`);
  const blocks = scanBlocks(html);
  const embedded = new Map();
  const parts = [];
  const counters = { style: 0, script: 0 };
  const used = new Set();
  let shell = '';
  let p = 0;
  for (const b of blocks) {
    const n = ++counters[b.tag];
    if (b.external || b.bodyEnd === b.bodyStart) continue;
    const body = html.slice(b.bodyStart, b.bodyEnd);
    const folder = b.tag === 'style' ? 'styles' : 'modules';
    let file = `${folder}/${String(n).padStart(2, '0')}_${slugFor(body, b.attrs, b.tag)}.${b.tag === 'style' ? 'css' : 'js'}`;
    if (used.has(file)) throw new Error(`duplicate part name ${file}`);
    used.add(file);
    shell += extractEmbedded(html.slice(p, b.bodyStart), embedded).text + `<!--tux:${b.tag} ${file}-->`;
    parts.push({ kind: b.tag, file, content: extractEmbedded(body, embedded).text });
    p = b.bodyEnd;
  }
  shell += extractEmbedded(html.slice(p), embedded).text;
  return { shell, parts, embedded };
}

// Build the page back. readPart(path) returns the latin1 text of a style / module
// file; readEmbedded(name) returns a Buffer. Both throw on a missing file.
// A placeholder that names a chunk manifest (split --granularity declaration, lib/chunks.mjs)
// gives the script joined from its group files, so a caller needs only readPart.
export function assemble(shell, readPart, readEmbedded) {
  const withParts = shell.replace(PLACEHOLDER_RE, (all, kind, file) => (isChunkManifest(file)
    ? joinChunks(readPart(file, kind), f => readPart(f, kind), file)
    : readPart(file, kind)));
  return restoreEmbedded(withParts, readEmbedded);
}

// Placeholders of a shell, in order: [{kind, file}].
export function listPlaceholders(shell) {
  return [...shell.matchAll(PLACEHOLDER_RE)].map(m => ({ kind: m[1], file: m[2] }));
}

// Split by declaration (live-contract.md 9.11): splitHtml, then each inline script becomes a chunk
// manifest plus group files (lib/chunks.mjs). rules = compileGroups(split.groups.json).
export function splitHtmlByDeclaration(html, rules) {
  const s = splitHtml(html);
  const c = chunkParts(s.parts, rules);
  let shell = s.shell;
  for (const [file, manifestFile] of c.placeholders) {
    const ph = `<!--tux:script ${file}-->`;
    if (shell.split(ph).length !== 2) throw new Error(`placeholder of ${file} is not unique in the shell`);
    shell = shell.replace(ph, () => `<!--tux:script ${manifestFile}-->`);
  }
  return { shell, parts: c.parts, embedded: s.embedded };
}
