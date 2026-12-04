// Projects of the data-driven live tests: the generic demo project of the repository, and a private
// project when the environment variable TURBOUX_PRIVATE_PROJECT names its folder. TUX_LIVE_PROJECT,
// the older name, is read as a fallback. A test label never shows the private path.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEMO_PROJECT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples', 'live-demo');

export function privateProject() {
  const dir = process.env.TURBOUX_PRIVATE_PROJECT || process.env.TUX_LIVE_PROJECT;
  return dir ? resolve(dir) : null;
}

export function testProjects() {
  const out = [{ label: 'demo', dir: DEMO_PROJECT }];
  const priv = privateProject();
  if (priv) out.push({ label: 'private project', dir: priv });
  return out;
}

// Pages of the split and build parity tests: the source page of the demo project, the page of
// TUX_PARITY_HTML, and the source page of the private project (project.json source.path) when it exists.
export function parityPages() {
  const out = [join(DEMO_PROJECT, 'source', 'demo.html')];
  if (process.env.TUX_PARITY_HTML) out.push(resolve(process.env.TUX_PARITY_HTML));
  const priv = privateProject();
  if (priv) {
    try { const source = JSON.parse(readFileSync(join(priv, 'project.json'), 'utf8')).source; if (source && source.path && existsSync(source.path)) out.push(source.path); } catch { /* no readable manifest */ }
  }
  return out;
}
