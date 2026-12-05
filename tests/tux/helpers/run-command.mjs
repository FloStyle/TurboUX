// Run a tux command module in-process with a ctx like the dispatcher's (SPEC 4),
// and capture its log lines and ctx.result. Private to the split/build tests.
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const toolDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'tux');

function parse(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const body = a.slice(2);
    if (body.includes('=')) { const e = body.indexOf('='); out.flags[body.slice(0, e)] = body.slice(e + 1); continue; }
    if (body.startsWith('no-')) { out.flags[body.slice(3)] = false; continue; }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { out.flags[body] = next; i++; } else out.flags[body] = true;
  }
  return out;
}

export async function runCommand(name, argv, { cwd = process.cwd() } = {}) {
  const mod = await import(pathToFileURL(join(toolDir, 'commands', `${name}.mjs`)).href);
  const lines = [];
  class Fail extends Error {}
  const ctx = { toolDir, cwd, log: m => lines.push(String(m)), fail: m => { throw new Fail(m); } };
  let code;
  try { code = await mod.run(parse(argv), ctx); }
  catch (e) { if (e instanceof Fail) { lines.push(`FAIL: ${e.message}`); code = 1; } else throw e; }
  return { code: typeof code === 'number' ? code : 0, out: lines.join('\n'), result: ctx.result };
}
