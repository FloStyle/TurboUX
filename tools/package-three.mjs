import {build} from 'esbuild';
await build({entryPoints:['tools/three-entry.js'],bundle:true,minify:true,format:'iife',globalName:'TurboThree',outfile:'assets/vendor/three-0.187.0.js',legalComments:'inline'});
