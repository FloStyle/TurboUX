// Stand-in of server/app.js for the reference suites: startApp starts the Rust binary
// turboux-live with the same options, and gives the same handle ({ origin, token, store, live,
// close }). parseCli asks the binary to parse the same command line (--dry-run).
// The binary: TURBOUX_LIVE_BIN, else target/debug/turboux-live of the repository.
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const binary = () => process.env.TURBOUX_LIVE_BIN || path.join(repo, 'target', 'debug', 'turboux-live' + (process.platform === 'win32' ? '.exe' : ''));
export const envProjects = () => (process.env.TURBOUX_LIVE_PROJECTS ?? process.env.TURBOUI_LIVE_PROJECTS ?? '').split(';').filter(Boolean);
// The worker of the jobs and of the live page build: the reference command line of the tooling.
const defaultWorker = () => `"${process.execPath}" tux/bin/tux.mjs`;

export function parseCli(argv) {
  const r = spawnSync(binary(), ['--dry-run', ...argv], { cwd: process.cwd(), encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error((r.stderr || '').replace(/^turboux-live: /, '').trim() || 'turboux-live failed');
  return JSON.parse(r.stdout);
}

export async function startApp({ port = 4431, dataRoot, token, projects = envProjects(), host = '127.0.0.1', worker = defaultWorker(), appRoot = repo } = {}) {
  const args = ['--port', String(port), '--host', host, '--stop-on-stdin-eof', '--app-root', appRoot];
  if (dataRoot) args.push('--data-root', dataRoot);
  if (token) args.push('--token', token);
  if (worker) args.push('--worker', worker);
  for (const p of projects) args.push('--project', p);
  const child = spawn(binary(), args, { cwd: repo, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let errText = '';
  child.stderr.on('data', d => { errText += d; if (errText.length > 20000) errText = errText.slice(-10000); });
  const origin = await new Promise((resolve, reject) => {
    let out = '';
    child.once('error', reject);
    child.once('exit', code => reject(new Error(errText.replace(/^turboux-live: /, '').trim() || 'turboux-live exited ' + code)));
    child.stdout.on('data', d => { out += d; const m = /TurboUX live (http:\/\/\S+)/.exec(out); if (m) resolve(m[1]); });
  });
  const exited = new Promise(resolve => child.once('exit', resolve));
  let key;
  const sessionKey = async () => key || (key = (await (await fetch(origin + '/api/session')).json()).key);
  const store = {
    async saveProject(id, expectedRevision, data) {
      const r = await fetch(origin + '/api/projects/save', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-TurboUX-Key': await sessionKey() }, body: JSON.stringify({ id, expectedRevision, data }) });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error);
      return body;
    },
  };
  return {
    origin, token, store, child,
    live: { projects: () => projects.slice() },
    // Closing the standard input stops the binary cleanly (jobs stopped, writes finished).
    async close() {
      child.stdin.end();
      const t = setTimeout(() => child.kill(), 15000);
      await exited;
      clearTimeout(t);
    },
  };
}
