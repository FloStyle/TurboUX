// One browser session on a project page, with the golden harness (fixed clock, seeded random),
// to enter states and evaluate expressions. Used by the commands that read the live DOM
// (components templates, intake check). Golden captures keep using golden-capture.capture().
import { launch } from './cdp.mjs';
import { harnessSource, fitViewport, loadClean, runStep } from './golden-capture.mjs';
import { resolveConfig, loadStates } from './golden-config.mjs';
import { PASS_CDP_PORTS } from './page-server.mjs';

// Start a browser on one of the ports, the first free one wins.
export async function launchOn(ports = PASS_CDP_PORTS, opts = {}) {
  let last;
  for (const port of ports) {
    try { return await launch({ ...opts, port }); } catch (e) { last = e; }
  }
  throw new Error(`cannot start the browser on ports ${ports.join(',')}: ${last && last.message}`);
}

// session.enter(stateId) -> runs the setup of the state from a clean load. session.eval(expr).
export async function openSession({ projectDir, url, cdpPorts = PASS_CDP_PORTS, harness = true, log = () => {} }) {
  const cfg = resolveConfig({ project: projectDir });
  let states = [];
  try { states = loadStates(cfg.statesFile).states; } catch { states = []; }
  const byId = new Map(states.map(s => [s.id, s]));
  const [vw, vh] = cfg.viewport || cfg.design;
  const browser = await launchOn(cdpPorts, { width: vw, height: vh });
  let page;
  try {
    page = await browser.newPage({ width: vw, height: vh });
    await page.send('Emulation.setLocaleOverride', { locale: cfg.locale }).catch(() => {});
    await page.send('Emulation.setTimezoneOverride', { timezoneId: cfg.timezone }).catch(() => {});
    if (harness) await page.addInitScript(harnessSource(cfg));
    const origin = url.startsWith('http') ? new URL(url).origin : null;
    await fitViewport(page, url, cfg, origin, log);
    return {
      cfg, page, browser, states,
      async enter(id) {
        const st = byId.get(id);
        if (!st) throw new Error(`unknown state ${id}`);
        await loadClean(page, url, cfg, origin);
        for (const step of [...st.before, ...st.setup]) await runStep(page, step);
        if (harness) {
          await page.eval(`__tux.advance(${Number(st.settleMs) || 0})`, { timeout: 120000 });
          await page.eval('__tux.freeze()', { timeout: 20000 }).catch(() => {});
        }
      },
      eval: (expr, o) => page.eval(expr, o),
      async close() { await browser.close(); },
    };
  } catch (e) { await browser.close(); throw e; }
}
