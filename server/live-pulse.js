// Presence and pulse of the live service (live-contract.md 9.10). A client polls the pulse every few
// seconds, so the pulse must stay cheap: the revisions of the project files are kept in memory and
// checked against the disk (stat only) at most once per second. A file is read again only when its
// modified time or size changed. The service calls touch() after each of its own writes.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readJson, revisionOf, textField, safeName, LiveError } from './live-files.js';

const PRESENCE_TTL = 30 * 1000;
const PRESENCE_MAX = 200;
const RESCAN_MS = 1000;

// Kinds of the pulse: one file, or a set of files found by a fixed folder pattern.
// list(dir, manifest) returns the absolute file names of the kind.
async function children(dir) { try { return (await fs.readdir(dir, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort(); } catch { return []; } }
export const PULSE_KINDS = {
  feedback: (dir) => [path.join(dir, 'feedback', 'comments.json')],
  provenance: (dir, m) => [path.join(dir, m.provenance || 'provenance.json')],
  tracker: (dir) => [path.join(dir, 'tracker', 'status.json')],
  overrides: (dir) => [path.join(dir, 'overrides.json')],
  tokens: (dir) => [path.join(dir, 'tokens', 'tokens.json')],
  components: (dir) => [path.join(dir, 'components', 'components.json')],
  bindings: (dir) => [path.join(dir, 'bindings', 'unreal.json')],
  decisions: (dir, m) => [path.join(dir, m.rules || 'rules', 'decisions.json')],
  spec: async (dir) => (await children(path.join(dir, 'screens'))).map(s => path.join(dir, 'screens', s, 'screen.json')),
  concepts: async (dir) => {
    const out = [];
    for (const s of await children(path.join(dir, 'concepts'))) for (const c of await children(path.join(dir, 'concepts', s))) out.push(path.join(dir, 'concepts', s, c, 'concept.json'));
    return out;
  },
  intake: async (dir) => (await children(path.join(dir, 'intake'))).map(n => path.join(dir, 'intake', n, 'intake.json')),
};

export function createPulse({ dirOf, jobs }) {
  const cache = new Map(); // project id -> { checked, manifest: {mtime, value}, files: Map(file -> {kind, mtime, size, rev}) }
  const presence = new Map(); // project id -> Map(name -> { name, screen, state, at })

  async function manifest(entry, dir) {
    const file = path.join(dir, 'project.json');
    const st = await fs.stat(file);
    if (!entry.manifest || entry.manifest.mtime !== st.mtimeMs) entry.manifest = { mtime: st.mtimeMs, value: (await readJson(file, {})) || {} };
    return entry.manifest.value;
  }

  async function rescan(id, entry) {
    const dir = dirOf(id);
    const m = await manifest(entry, dir);
    const seen = new Set();
    for (const [kind, list] of Object.entries(PULSE_KINDS)) {
      for (const file of await list(dir, m)) {
        let st;
        try { st = await fs.stat(file); } catch { continue; }
        seen.add(file);
        const old = entry.files.get(file);
        if (old && old.mtime === st.mtimeMs && old.size === st.size) continue;
        let rev = 0;
        try { rev = revisionOf(await readJson(file, null)); } catch { /* a broken file counts as revision 0 */ }
        entry.files.set(file, { kind, mtime: st.mtimeMs, size: st.size, rev });
      }
    }
    for (const f of [...entry.files.keys()]) if (!seen.has(f)) entry.files.delete(f);
    entry.checked = Date.now();
  }

  function entryOf(id) { if (!cache.has(id)) cache.set(id, { checked: 0, manifest: null, files: new Map() }); return cache.get(id); }

  // After a write of this service: store the new revision with the new stat, so the next pulse needs
  // no read. kind: a key of PULSE_KINDS.
  async function touch(id, kind, file, rev) {
    const entry = entryOf(id);
    try { const st = await fs.stat(file); entry.files.set(file, { kind, mtime: st.mtimeMs, size: st.size, rev }); } catch { entry.files.delete(file); }
  }

  function livePresence(id) {
    const map = presence.get(id); if (!map) return [];
    const now = Date.now();
    for (const [k, v] of map) if (now - v.at > PRESENCE_TTL) map.delete(k);
    return [...map.values()].sort((a, b) => (a.name < b.name ? -1 : 1)).map(({ name, screen, state, at }) => ({ name, screen, state, seen: new Date(at).toISOString() }));
  }

  function setPresence(id, body) {
    const name = textField(body.name, 'name', 80, { required: true });
    const screen = body.screen === undefined || body.screen === null ? null : safeName(body.screen, 'screen');
    const state = body.state === undefined || body.state === null ? null : safeName(body.state, 'state');
    for (const k of Object.keys(body)) if (!['name', 'screen', 'state', 'author'].includes(k)) throw new LiveError(`${k} is not allowed (name, screen, state)`);
    if (!presence.has(id)) presence.set(id, new Map());
    const map = presence.get(id);
    livePresence(id);
    if (!map.has(name) && map.size >= PRESENCE_MAX) throw new LiveError('Presence limit reached', 429);
    map.set(name, { name, screen, state, at: Date.now() });
    return { presence: livePresence(id) };
  }

  async function pulse(id) {
    const entry = entryOf(id);
    if (Date.now() - entry.checked >= RESCAN_MS) await rescan(id, entry);
    const revisions = Object.fromEntries(Object.keys(PULSE_KINDS).map(k => [k, 0]));
    for (const f of entry.files.values()) revisions[f.kind] += f.rev;
    const run = jobs.running(id);
    const latest = jobs.latest(id);
    return {
      revision: Object.values(revisions).reduce((a, b) => a + b, 0), revisions,
      presence: livePresence(id),
      job: run ? { jobId: run.jobId, type: run.type, status: run.status, started: run.started, lines: run.lines } : null,
      lastJob: latest ? { jobId: latest.jobId, type: latest.type, status: latest.status, finished: latest.finished } : null,
    };
  }

  return { pulse, touch, setPresence, presence: livePresence };
}
