import {build} from 'esbuild';
await build({entryPoints:['typed/asset-panel.tsx'],bundle:true,minify:true,format:'iife',globalName:'TurboUIAssets',define:{'process.env.NODE_ENV':'"production"'},outfile:'assets/vendor/react-assets.js',legalComments:'inline'});
