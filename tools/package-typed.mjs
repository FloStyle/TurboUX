// Emits the JavaScript modules that legacy code and the tooling import from TypeScript sources:
// src/assets.js and src/commands.js (application bundle and QuickJS packaging), and
// src/live-layout.js (the seeded layout of typed/live/host/layout.ts, imported by
// tux/lib/canvas-doc.mjs only; the application bundle does not include it).
// Do not edit the emitted files. `--check` fails when one of them is stale.
import {transform} from 'esbuild';import {readFile,writeFile} from 'node:fs/promises';import {fileURLToPath,pathToFileURL} from 'node:url';
const root=fileURLToPath(new URL('..',import.meta.url));
async function emitLegacy(name){const source=await readFile(root+'typed/'+name+'.ts','utf8');let {code}=await transform(source,{loader:'ts',target:'es2022',format:'esm'});const exports=code.match(/export \{([^}]+)\};?/);if(!exports)throw Error('Missing typed exports');const names=exports[1].split(',').map(s=>s.trim()).filter(Boolean);code=code.replace(exports[0],'');for(const entry of names)code=code.replace(new RegExp('^function '+entry+'\\b','m'),'export function '+entry);code=code.replace(/from "\.\.\/src\/([^\"]+)"/g,"from './$1'");return '// Generated from typed/'+name+'.ts by tools/package-typed.mjs. Edit the typed source.\n'+code;}
/** The text of src/live-layout.js, built from typed/live/host/layout.ts. */
export async function emitLayoutModule(){const source=await readFile(root+'typed/live/host/layout.ts','utf8');const {code}=await transform(source,{loader:'ts',target:'es2022',format:'esm',charset:'ascii'});if(/^\s*import\b/m.test(code))throw Error('The layout module must have no import');return '// Generated from typed/live/host/layout.ts by tools/package-typed.mjs. Edit the typed source.\n'+code;}
async function outputs(){const out=new Map();for(const name of ['assets','commands'])out.set('src/'+name+'.js',await emitLegacy(name));out.set('src/live-layout.js',await emitLayoutModule());return out;}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const check=process.argv.includes('--check');let stale=0;for(const [path,text] of await outputs()){if(check){const now=await readFile(root+path,'utf8').catch(()=>null);if(now!==text){stale++;console.error(path+' is stale: run node tools/package-typed.mjs');}}else await writeFile(root+path,text);}if(stale)process.exit(1);}
