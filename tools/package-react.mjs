// Builds assets/vendor/react-assets.js (global TurboUIAssets): the asset panel, the shell regions and
// the live panels of typed/live, with one copy of React. The strict type check of typed/live runs
// first: a type error stops the build. The live stylesheet is bundled as text (loader "text").
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const tsc = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));
try { execFileSync(process.execPath, [tsc, '--noEmit', '-p', 'typed/live'], { stdio: 'inherit' }); }
catch { console.error('typed/live does not type check: the bundle was not built.'); process.exit(1); }
await build({entryPoints:['typed/react-entry.ts'],bundle:true,minify:true,format:'iife',globalName:'TurboUIAssets',target:'es2022',loader:{'.css':'text'},charset:'ascii',define:{'process.env.NODE_ENV':'"production"'},outfile:'assets/vendor/react-assets.js',legalComments:'inline'});
