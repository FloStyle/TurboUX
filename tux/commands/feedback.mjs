// tux feedback: bring the comments of the overlay into the project, and list them.
//
//   tux feedback import <file.json> --project PROJ   copy a validated export to PROJ/feedback/<date>-<author>-<n>.json
//   tux feedback list --project PROJ [--all] [--out file.md]
//                                                     open comments grouped by element ID, as Markdown
//
// The file format is the one that the overlay exports ("turboux-feedback", version 1).
// See runtime/OVERLAY.md. Import never changes the file: the project keeps what the
// reviewer sent. List merges all files, so two reviewers can send overlapping exports.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join, resolve } from 'node:path';

export const describe = 'Import overlay feedback files into a project and list the open comments';

const STATUS = new Set(['open', 'done']);

// Returns a list of problems; an empty list means the document is valid.
export function validateFeedback(doc) {
  const errs = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['the file is not a JSON object'];
  if (doc.format !== 'turboux-feedback') errs.push(`format is "${doc.format}", expected "turboux-feedback"`);
  if (doc.version !== 1) errs.push(`version is ${JSON.stringify(doc.version)}, expected 1`);
  if (typeof doc.project !== 'string' || !doc.project) errs.push('project is missing');
  if (!Array.isArray(doc.comments)) { errs.push('comments is not an array'); return errs; }
  const seen = new Set();
  doc.comments.forEach((c, i) => {
    const at = `comments[${i}]`;
    if (!c || typeof c !== 'object') { errs.push(`${at} is not an object`); return; }
    if (!Number.isInteger(c.n) || c.n < 1) errs.push(`${at}.n must be a positive integer`);
    else if (seen.has(c.n)) errs.push(`${at}.n ${c.n} is used twice`);
    else seen.add(c.n);
    if (typeof c.elementId !== 'string' || !c.elementId) errs.push(`${at}.elementId is missing`);
    if (c.idSource !== 'map' && c.idSource !== 'auto') errs.push(`${at}.idSource must be "map" or "auto"`);
    if (typeof c.stateKey !== 'string') errs.push(`${at}.stateKey is missing`);
    if (typeof c.text !== 'string' || !c.text.trim()) errs.push(`${at}.text is empty`);
    if (!STATUS.has(c.status)) errs.push(`${at}.status must be "open" or "done"`);
    if (c.rect !== undefined && !(Array.isArray(c.rect) && c.rect.length === 4 && c.rect.every(Number.isFinite))) errs.push(`${at}.rect must be [x, y, w, h]`);
    if (c.createdAt !== undefined && Number.isNaN(Date.parse(c.createdAt))) errs.push(`${at}.createdAt is not a date`);
  });
  return errs;
}

function projectDir(args, ctx) {
  const p = args.flags.project;
  if (!p || p === true) ctx.fail('--project <dir> is required');
  const dir = resolve(ctx.cwd, String(p));
  if (!existsSync(dir)) ctx.fail(`project folder not found: ${dir}`);
  return dir;
}
function projectId(dir) {
  const f = join(dir, 'project.json');
  if (!existsSync(f)) return null;
  try { return JSON.parse(readFileSync(f, 'utf8')).id || null; } catch { return null; }
}
const slug = (s) => String(s || 'anonymous').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'anonymous';
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

function readFeedbackFiles(dir) {
  const fdir = join(dir, 'feedback');
  if (!existsSync(fdir)) return [];
  return readdirSync(fdir).filter((f) => f.endsWith('.json')).sort().map((f) => {
    const raw = readFileSync(join(fdir, f));
    let doc = null;
    try { doc = JSON.parse(raw.toString('utf8')); } catch { /* reported below */ }
    return { file: f, raw, doc };
  });
}

function doImport(args, ctx) {
  const src = args._[1];
  if (!src) ctx.fail('usage: tux feedback import <file.json> --project <dir>');
  const dir = projectDir(args, ctx);
  const file = resolve(ctx.cwd, src);
  if (!existsSync(file)) ctx.fail(`file not found: ${file}`);
  const raw = readFileSync(file);
  let doc;
  try { doc = JSON.parse(raw.toString('utf8')); } catch (e) { ctx.fail(`not JSON: ${e.message}`); }
  const errs = validateFeedback(doc);
  if (errs.length) ctx.fail(`invalid feedback file ${basename(file)}:\n  - ${errs.join('\n  - ')}`);
  const pid = projectId(dir);
  if (pid && doc.project !== pid && !args.flags.force) ctx.fail(`the file is for project "${doc.project}", this project is "${pid}" (use --force to import anyway)`);

  // The same export imported twice is one file.
  const hash = sha(raw);
  const existing = readFeedbackFiles(dir).find((f) => sha(f.raw) === hash);
  if (existing) {
    ctx.log(`already imported as feedback/${existing.file}`);
    ctx.result = { file: existing.file, duplicate: true, comments: doc.comments.length };
    return 0;
  }
  const date = (Date.parse(doc.exportedAt) ? new Date(doc.exportedAt) : new Date()).toISOString().slice(0, 10);
  const stem = `${date}-${slug(doc.author)}`;
  const fdir = join(dir, 'feedback');
  mkdirSync(fdir, { recursive: true });
  let n = 1;
  while (existsSync(join(fdir, `${stem}-${n}.json`))) n++;
  const name = `${stem}-${n}.json`;
  writeFileSync(join(fdir, name), raw);
  const open = doc.comments.filter((c) => c.status === 'open').length;
  ctx.log(`imported ${doc.comments.length} comment(s) (${open} open) from ${doc.author || 'anonymous'} as feedback/${name}`);
  ctx.result = { file: name, duplicate: false, comments: doc.comments.length, open };
  return 0;
}

// Merge every file. One comment can be in several exports (a reviewer imports the file of
// another one, then exports again): the copy from the newest export wins, for its status.
export function mergeFeedback(files) {
  const byKey = new Map();
  for (const f of files) {
    if (!f.doc || validateFeedback(f.doc).length) continue;
    const when = Date.parse(f.doc.exportedAt) || 0;
    for (const c of f.doc.comments) {
      const author = c.author || f.doc.author || 'anonymous';
      const key = c.uid || [author, c.createdAt, c.text].join('|');
      const prev = byKey.get(key);
      if (!prev || when >= prev.when) byKey.set(key, { ...c, author, file: f.file, when });
    }
  }
  return [...byKey.values()].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

export function feedbackMarkdown(comments, { title, all = false, skipped = [] } = {}) {
  const shown = all ? comments : comments.filter((c) => c.status === 'open');
  const groups = new Map();
  for (const c of shown) {
    if (!groups.has(c.elementId)) groups.set(c.elementId, []);
    groups.get(c.elementId).push(c);
  }
  const ids = [...groups.keys()].sort();
  const hidden = comments.length - shown.length;
  const lines = [`# ${all ? 'All' : 'Open'} feedback: ${title}`, '',
    `${shown.length} comment(s) on ${ids.length} element(s).` + (hidden ? ` ${hidden} done comment(s) not shown (--all shows them).` : ''), ''];
  for (const id of ids) {
    const list = groups.get(id);
    const auto = list[0].idSource === 'auto';
    lines.push(`## \`${id}\`${auto ? ' (automatic ID, no map entry)' : ''}`, '');
    for (const c of list) {
      const rect = Array.isArray(c.rect) ? ` rect ${c.rect[0]}, ${c.rect[1]}, ${c.rect[2]} x ${c.rect[3]}` : '';
      const text = String(c.text).replace(/\s*\n\s*/g, ' / ');
      lines.push(`- [${c.status === 'done' ? 'x' : ' '}] ${text}`);
      lines.push(`  - ${c.author}, ${String(c.createdAt || '').slice(0, 10)}, state \`${c.stateKey}\`,${rect}, selector \`${c.selector || '-'}\`, file \`${c.file}\` #${c.n}`);
    }
    lines.push('');
  }
  if (skipped.length) lines.push('## Files not read', '', ...skipped.map((s) => `- ${s}`), '');
  return lines.join('\n');
}

function doList(args, ctx) {
  const dir = projectDir(args, ctx);
  const files = readFeedbackFiles(dir);
  const skipped = files.filter((f) => !f.doc || validateFeedback(f.doc).length).map((f) => `feedback/${f.file}: ${f.doc ? validateFeedback(f.doc)[0] : 'not JSON'}`);
  const merged = mergeFeedback(files);
  const md = feedbackMarkdown(merged, { title: projectId(dir) || basename(dir), all: !!args.flags.all, skipped });
  if (args.flags.out && args.flags.out !== true) {
    writeFileSync(resolve(ctx.cwd, String(args.flags.out)), md);
    ctx.log(`written ${args.flags.out}`);
  } else ctx.log(md);
  ctx.result = { files: files.length, comments: merged.length, open: merged.filter((c) => c.status === 'open').length, skipped: skipped.length };
  return 0;
}

export async function run(args, ctx) {
  const sub = args._[0];
  if (sub === 'import') return doImport(args, ctx);
  if (sub === 'list') return doList(args, ctx);
  ctx.log('usage:\n  tux feedback import <file.json> --project <dir> [--force]\n  tux feedback list --project <dir> [--all] [--out file.md]');
  return sub ? 2 : 0;
}
