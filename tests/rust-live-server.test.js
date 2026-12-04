// Acceptance of the Rust live service (phase-contract.md section 6.3, agent RS1): the reference HTTP
// suites of the live service run against the binary turboux-live, unchanged except the start
// command (tests/rust-live/hooks.mjs). Build the binary first: cargo build -p turboux-live.
// The suites also call the job module of the Node server directly (planJob, createJobs): those
// assertions test that JavaScript module; the job tests below give the same scenarios over HTTP.
import { register } from 'node:module';

register('./rust-live/hooks.mjs', import.meta.url);

await import('./live-service.test.js');
await import('./live-service-wave.test.js');
await import('./live-integration.test.js');
await import('./rust-live/extra.mjs');
