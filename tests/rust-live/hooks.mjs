// Module hooks of tests/rust-live-server.test.js: the reference suites of the live service run
// against the Rust binary turboux-live with no change to what they assert.
// - resolve: the import of server/app.js by a reference suite goes to app-shim.mjs, which starts
//   the binary instead of the Node server (the start command, nothing else).
// - load: the HTTP ports of the reference suites (4421-4429, the range of the Node server) move
//   by ten to the range of the Rust service (4431-4439), so both suites can run on one machine.
const APP = new URL('../../server/app.js', import.meta.url).href;
const SHIM = new URL('./app-shim.mjs', import.meta.url).href;
const SUITES = ['live-service.test.js', 'live-service-wave.test.js', 'live-integration.test.js'].map(f => new URL('../' + f, import.meta.url).href);

export async function resolve(specifier, context, next) {
  const r = await next(specifier, context);
  if (r.url === APP && context.parentURL && SUITES.includes(context.parentURL)) return { ...r, url: SHIM };
  return r;
}

export async function load(url, context, next) {
  const r = await next(url, context);
  if (!SUITES.includes(url)) return r;
  const source = String(r.source).replace(/\b442(\d)\b/g, (_, d) => '443' + d);
  return { ...r, source };
}
