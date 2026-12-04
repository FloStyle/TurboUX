// Bundle the page runtime (typed/runtime) into the scripts that a build injects, at the paths
// that tux/commands/build.mjs and tux/lib/golden-capture.mjs read:
//   tux/runtime/live-bridge.js, overlay.js, harness.js, asset-shim.js  (classic scripts, IIFE)
//   tux/lib/records.generated.mjs  (the record model for Node: tux/lib/overrides.mjs re-exports it)
// ES2020, ASCII output, no minification (readable output, stable diffs).
// Usage: node tools/package-runtime.mjs [--check]   (--check: fail when a tracked file is stale)
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BANNER = '// Generated from typed/runtime by tools/package-runtime.mjs. Edit the TypeScript source.';
export const OUTPUTS = [
  { entry: 'typed/runtime/bridge/index.ts', out: 'tux/runtime/live-bridge.js', format: 'iife' },
  { entry: 'typed/runtime/overlay/index.ts', out: 'tux/runtime/overlay.js', format: 'iife' },
  { entry: 'typed/runtime/harness.ts', out: 'tux/runtime/harness.js', format: 'iife' },
  { entry: 'typed/runtime/asset-shim.ts', out: 'tux/runtime/asset-shim.js', format: 'iife' },
  { entry: 'typed/runtime/records.ts', out: 'tux/lib/records.generated.mjs', format: 'esm' },
];

// Bundle every output in memory. Returns [{ out, text }]; writes nothing.
export async function bundleRuntime() {
  const res = [];
  for (const o of OUTPUTS) {
    const r = await build({
      entryPoints: [join(root, o.entry)], bundle: true, write: false, format: o.format, target: 'es2020',
      charset: 'ascii', minify: false, legalComments: 'none', platform: o.format === 'esm' ? 'neutral' : 'browser',
      logLevel: 'silent', sourcemap: false, tsconfig: join(root, 'typed', 'runtime', 'tsconfig.json'),
    });
    const file = r.outputFiles && r.outputFiles[0];
    if (!file) throw new Error('esbuild gave no output for ' + o.entry);
    const text = BANNER + '\n' + file.text.replace(/\r\n/g, '\n');
    if (!/^[\x09\x0a\x20-\x7e]*$/.test(text)) throw new Error(o.out + ': non-ASCII output');
    res.push({ out: o.out, text });
  }
  return res;
}

// Compare the bundle with the tracked files. Returns the stale paths.
export async function staleRuntime() {
  const stale = [];
  for (const { out, text } of await bundleRuntime()) {
    let have = null;
    try { have = readFileSync(join(root, out), 'utf8').replace(/\r\n/g, '\n'); } catch { have = null; }
    if (have !== text) stale.push(out);
  }
  return stale;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes('--check')) {
    const stale = await staleRuntime();
    if (stale.length) { console.error('stale generated runtime (run node tools/package-runtime.mjs): ' + stale.join(', ')); process.exit(1); }
    console.log('runtime bundle up to date');
  } else {
    for (const { out, text } of await bundleRuntime()) {
      writeFileSync(join(root, out), text);
      console.log(out + ' ' + text.length + ' bytes');
    }
  }
}
