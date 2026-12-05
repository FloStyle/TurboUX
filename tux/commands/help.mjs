// Lists the commands by reading the commands folder, so a new file shows up with no edit here.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const describe = 'List the commands (tux help <command> shows its usage)';

export async function listCommands(toolDir) {
  const dir = join(toolDir, 'commands');
  const out = [];
  for (const f of readdirSync(dir).filter(f => f.endsWith('.mjs')).sort()) {
    const name = f.slice(0, -4);
    let describe = '';
    let usage = '';
    try {
      const mod = await import(pathToFileURL(join(dir, f)).href);
      describe = mod.describe || '';
      usage = mod.usage || '';
    } catch (e) {
      // A broken command must not hide the others from the list.
      describe = `(cannot load: ${String(e && e.message || e).split('\n')[0]})`;
    }
    out.push({ name, describe, usage });
  }
  return out;
}

export async function run(args, ctx) {
  const list = await listCommands(ctx.toolDir);
  const want = args._[0];
  if (want) {
    const c = list.find(x => x.name === want);
    if (!c) return ctx.fail(`unknown command "${want}"`);
    ctx.log(`tux ${c.name}: ${c.describe}`);
    if (c.usage) ctx.log('\n' + c.usage);
    return 0;
  }
  ctx.log('Usage: node tux/bin/tux.mjs <command> [subcommand] [--project <dir>] [--flag value]\n');
  ctx.log('Commands:');
  const w = Math.max(...list.map(c => c.name.length));
  for (const c of list) ctx.log(`  ${c.name.padEnd(w)}  ${c.describe}`);
  return 0;
}
