// File helpers of the live project service: bounded JSON reads, revision-checked atomic writes
// and the project journal. All paths come from the service (project folder + fixed names), never
// from a request body.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export class LiveError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
export const conflict = (current, expected) => new LiveError(`Revision conflict: the file is at revision ${current}, the request expected ${expected}. Reload and try again.`, 409);

// ASCII only on disk: the project files are read by tools that write byte for byte.
export const ascii = text => text.replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

// Keep the hand-written layout of the project files: one record per line for a list of objects and
// for a map of objects (tracker/status.json "screens"), plain JSON for the rest.
export function formatJson(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return JSON.stringify(doc, null, 2) + '\n';
  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
  const lines = Object.entries(doc).map(([k, v]) => {
    const key = '  ' + JSON.stringify(k) + ': ';
    if (Array.isArray(v) && v.length && v.every(isObj)) return key + '[\n' + v.map(x => '    ' + JSON.stringify(x)).join(',\n') + '\n  ]';
    if (isObj(v) && Object.keys(v).length && Object.values(v).every(isObj)) return key + '{\n' + Object.entries(v).map(([a, b]) => '    ' + JSON.stringify(a) + ': ' + JSON.stringify(b)).join(',\n') + '\n  }';
    return key + JSON.stringify(v);
  });
  return '{\n' + lines.join(',\n') + '\n}\n';
}

export async function readJson(file, fallback = null) {
  let text;
  try { text = await fs.readFile(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
  try { return JSON.parse(text); } catch (e) { throw new LiveError(`${path.basename(file)} is not valid JSON: ${e.message}`, 500); }
}

export const revisionOf = doc => (doc && Number.isInteger(doc.revision) && doc.revision >= 0 ? doc.revision : 0);

// Temporary file then rename, so a reader never sees half a file. Windows refuses a rename while
// another process holds the target open for a short time (antivirus, an editor): retry a few times.
export async function writeAtomic(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.tmp-' + randomUUID();
  await fs.writeFile(temp, data, { flag: 'wx' });
  for (let attempt = 0; ; attempt++) {
    try { await fs.rename(temp, file); return; } catch (e) {
      if (attempt >= 6 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { await fs.rm(temp, { force: true }); throw e; }
      await new Promise(r => setTimeout(r, 25 * (attempt + 1)));
    }
  }
}

// The revision goes right after "format"/"version" so a reader sees it at the top of the file.
export function withRevision(doc, revision) {
  const out = {};
  for (const k of ['format', 'version']) if (k in doc) out[k] = doc[k];
  out.revision = revision;
  for (const [k, v] of Object.entries(doc)) if (!(k in out)) out[k] = v;
  return out;
}

export async function appendJournal(projectDir, entry) {
  const line = ascii(JSON.stringify({ date: new Date().toISOString(), ...entry })) + '\n';
  await fs.appendFile(path.join(projectDir, 'journal.jsonl'), line);
}

// One queue per project: two writes of one project never interleave their read-check-write.
export function createQueue() {
  let tail = Promise.resolve();
  return work => { const next = tail.then(work); tail = next.catch(() => {}); return next; };
}

// A body above the limit: read the rest and drop it, so that the client receives the 413 answer
// instead of a reset connection. Beyond DRAIN_MAX the connection is closed without reading.
const DRAIN_MAX = 64 * 1024 * 1024;
async function tooLarge(req, limit, seen, iterator) {
  const error = new LiveError(`Request body exceeds ${limit} bytes`, 413);
  if (seen > DRAIN_MAX) { req.destroy(); throw error; }
  let size = seen;
  for await (const chunk of iterator) { size += chunk.length; if (size > DRAIN_MAX) { req.destroy(); break; } }
  throw error;
}
async function readLimited(req, limit) {
  const declared = Number(req.headers['content-length']);
  const iterator = req[Symbol.asyncIterator]();
  const it = { [Symbol.asyncIterator]: () => iterator };
  if (Number.isFinite(declared) && declared > limit) return await tooLarge(req, limit, declared > DRAIN_MAX ? declared : 0, it);
  const chunks = []; let size = 0;
  for await (const chunk of it) {
    size += chunk.length;
    if (size > limit) return await tooLarge(req, limit, size, it);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Request body: JSON object, at most `limit` bytes.
export async function readBody(req, limit = 256 * 1024) {
  const chunks = [await readLimited(req, limit)];
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new LiveError('Request body is not JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new LiveError('Request body must be a JSON object');
  return value;
}

// Raw request body (an upload): a Buffer of at most `limit` bytes.
export async function readRaw(req, limit) {
  return readLimited(req, limit);
}

// Names that the service turns into folder names (concept IDs, intake names): lower case, short.
export const ITEM_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export function itemName(value, name) {
  if (typeof value !== 'string' || !ITEM_NAME.test(value) || value.includes('..')) throw new LiveError(`${name} must match ${ITEM_NAME.source}`);
  return value;
}

// Bounded text field. Returns the trimmed text, or the fallback when the value is absent.
export function textField(value, name, max, { required = false, fallback } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new LiveError(`${name} is required`);
    return fallback;
  }
  if (typeof value !== 'string') throw new LiveError(`${name} must be text`);
  const t = value.trim();
  if (required && !t) throw new LiveError(`${name} is required`);
  if (t.length > max) throw new LiveError(`${name} exceeds ${max} characters`);
  return t;
}

export const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
export function safeName(value, name) {
  if (typeof value !== 'string' || !SAFE_NAME.test(value) || value.includes('..')) throw new LiveError(`${name} is not a valid ID`);
  return value;
}

// Join a validated name under a root and refuse any result outside it (second line of defence).
export function under(root, ...parts) {
  const base = path.resolve(root), target = path.resolve(base, ...parts);
  if (!target.startsWith(base + path.sep)) throw new LiveError('Path outside the project', 403);
  return target;
}
