// Writes of mutable project files from the CLI follow the server rule (live-contract.md 4.2):
// integer `revision` + 1, atomic write (temporary file, then rename), one journal line.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { asciiJson } from './geom-util.mjs';

export function readJsonFile(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  return JSON.parse(readFileSync(file, 'utf8'));
}

// Write doc with revision = expected + 1. Throws when the file changed on disk since it was read
// (another writer, for example the server), so a CLI run never overwrites a server write.
export function writeRevisioned(projectDir, rel, doc, { expectedRevision, actor = 'tux', op, summary = '' }) {
  const file = join(projectDir, rel);
  const cur = readJsonFile(file, null);
  const curRev = cur && Number.isInteger(cur.revision) ? cur.revision : 0;
  if (expectedRevision !== undefined && curRev !== expectedRevision) throw new Error(`${rel} changed on disk (revision ${curRev}, expected ${expectedRevision}): run again`);
  const out = { ...doc, revision: curRev + 1 };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, asciiJson(out, 2) + '\n');
  renameSync(tmp, file);
  journal(projectDir, { actor, op: op || `${rel}.update`, summary });
  return out;
}

export function journal(projectDir, { actor = 'tux', op, summary = '' }) {
  appendFileSync(join(projectDir, 'journal.jsonl'), JSON.stringify({ date: new Date().toISOString(), actor, op, summary: String(summary).slice(0, 500) }).replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '\n');
}
