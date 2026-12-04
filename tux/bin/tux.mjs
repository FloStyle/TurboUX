#!/usr/bin/env node
// tux dispatcher. It only parses argv and loads commands/<name>.mjs, so a new
// command is a new file in commands/ and nobody needs to edit this file.
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from '../lib/args.mjs';

const toolDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function main(argv) {
  const args = parseArgs(argv);
  const name = args._.shift() || 'help';
  if (!/^[a-z][a-z0-9-]*$/.test(name)) { console.error(`tux: bad command name "${name}"`); return 2; }
  const file = join(toolDir, 'commands', `${name}.mjs`);
  if (!existsSync(file)) {
    console.error(`tux: unknown command "${name}". Run "tux help".`);
    return 2;
  }
  // fail() throws so that a command can stop from deep inside a helper;
  // the dispatcher turns it into exit code 1 with the message only.
  class TuxFail extends Error {}
  const ctx = {
    toolDir,
    cwd: process.cwd(),
    log: msg => console.log(msg),
    fail: msg => { throw new TuxFail(msg); },
  };
  const mod = await import(pathToFileURL(file).href);
  if (typeof mod.run !== 'function') { console.error(`tux: commands/${name}.mjs has no run()`); return 2; }
  try {
    const code = await mod.run(args, ctx);
    return typeof code === 'number' ? code : 0;
  } catch (e) {
    if (e instanceof TuxFail) { console.error(`tux ${name}: ${e.message}`); return 1; }
    console.error(`tux ${name}: ${e && e.stack || e}`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; });
}
