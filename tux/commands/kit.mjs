// tux kit: one offline HTML file for a person who prototypes a screen with an LLM (live-contract.md 9.9).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseList } from '../lib/args.mjs';
import { launchOn } from '../lib/browser-pass.mjs';
import { loadProject } from '../lib/project.mjs';
import { buildKit, checkKit } from '../lib/kit.mjs';

export const describe = 'One-shot kit: one offline HTML file with the stage, grid, tokens, fonts, component templates and rules for an LLM';
export const usage = `tux kit --project <dir> --out <file.html> [--all-fonts] [--no-candidates] [--verify [--cdp-port N]]
  --verify opens the file from file:// in a headless browser: no network request, no page error, grid visible.
  The stage at the design size with its fit code, the grid overlay (rules/grid.json, key G), the tokens as
  CSS variables (tokens/tokens.json), the fonts of the @font-face rules (italic faces only with --all-fonts),
  the component templates with their CSS (components/), an empty example screen and a RULES FOR THE MODEL
  comment (grid, navigation rules, token and component lists). Asset files over 64 KB become a placeholder.`;

const fmt = n => (n >= 1048576 ? `${(n / 1048576).toFixed(2)} MB` : `${(n / 1024).toFixed(1)} KB`);

export async function run(args, ctx) {
  const f = args.flags;
  if (typeof f.project !== 'string') { ctx.log(usage); return ctx.fail('--project <dir> is required'); }
  if (typeof f.out !== 'string') { ctx.log(usage); return ctx.fail('--out <file.html> is required'); }
  const project = loadProject(resolve(ctx.cwd, f.project));
  const { html, stats } = buildKit(project, { allFonts: !!f['all-fonts'], candidates: f.candidates !== false });
  const problems = checkKit(html);
  const out = resolve(ctx.cwd, f.out);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html, 'latin1');
  ctx.log(`kit ${out}: ${fmt(stats.bytes)}`);
  ctx.log(`  fonts: ${stats.fonts.faces} faces (${stats.fonts.families.join(', ') || '-'}), ${fmt(stats.fonts.bytes)}${stats.fonts.skippedItalic ? `, ${stats.fonts.skippedItalic} italic faces left out (--all-fonts)` : ''}`);
  ctx.log(`  tokens: ${stats.tokens}; components: ${stats.components} (${stats.mapped} mapped, ${stats.candidates} candidates); grid: ${stats.grid ? stats.grid.v + ' vertical, ' + stats.grid.h + ' horizontal lines' : 'none'}`);
  ctx.log(`  assets: ${stats.assets.inlined} inlined (${fmt(stats.assets.inlinedBytes)}), ${stats.assets.placeholders} too large (placeholder), ${stats.assets.missing} missing, ${stats.assets.external} external refs removed`);
  for (const p of problems) ctx.log(`  PROBLEM: ${p}`);
  let verify = null;
  if (f.verify) {
    verify = await verifyKit(out, { cdpPorts: f['cdp-port'] === undefined || f['cdp-port'] === true ? [9406, 9407, 9408, 9409] : parseList(String(f['cdp-port'])).map(Number) });
    ctx.log(`  verify (file://, browser pid ${verify.pid}): ${verify.requests.length} network requests, ${verify.errors.length} page errors, grid ${verify.grid.visible ? 'visible' : 'NOT visible'} (${verify.grid.v} vertical, ${verify.grid.h} horizontal lines shown), stage scale ${verify.scale}, ${verify.templates} templates, fonts ${verify.fonts.map(x => x.family + ' ' + x.status).join(', ')}`);
    for (const r of verify.requests.slice(0, 10)) ctx.log(`    request ${r}`);
    for (const e of verify.errors.slice(0, 10)) ctx.log(`    error ${e.text}`);
    if (verify.requests.length || verify.errors.length || !verify.grid.visible) problems.push('verify failed');
  }
  ctx.result = { file: out, stats, problems, verify };
  return problems.length ? 1 : 0;
}

// Open the kit from file:// and read: network requests (other than the file and data URIs), page
// errors, the grid lines on screen, the stage scale.
export async function verifyKit(file, { cdpPorts = [9406, 9407, 9408, 9409], width = 1600, height = 900 } = {}) {
  const browser = await launchOn(cdpPorts, { width, height });
  try {
    const page = await browser.newPage({ width, height });
    const url = pathToFileURL(file).href;
    const requests = [];
    page.on((m, p) => { if (m === 'Network.requestWillBeSent' && p.request && !/^(data|blob|about):/i.test(p.request.url) && p.request.url !== url) requests.push(p.request.url.slice(0, 200)); });
    await page.setViewport(width, height);
    await page.goto(url, { ready: "document.readyState === 'complete'", timeout: 20000 });
    await page.eval('document.fonts.ready.then(function(){return 1})');
    await new Promise(r => setTimeout(r, 300));
    // The example screen is empty: load each face on purpose, so a broken font data URI shows as "error".
    const st = await page.eval(`(async function(){
      var fams = {}; document.fonts.forEach(function(f){ fams[f.family] = 1; });
      for (var k in fams) { try { await document.fonts.load('900 32px ' + k); await document.fonts.load('500 32px ' + k); await document.fonts.load('italic 700 32px ' + k); } catch (e) {} }
      var G = document.getElementById('kit-grid'), S = document.getElementById('kit-stage');
      function shown(e){ var r = e.getBoundingClientRect(), cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden'; }
      var v = Array.prototype.filter.call(document.querySelectorAll('#kit-grid .kit-gv'), shown).length;
      var h = Array.prototype.filter.call(document.querySelectorAll('#kit-grid .kit-gh'), shown).length;
      var fonts = []; document.fonts.forEach(function(f){ fonts.push({ family: f.family, status: f.status }); });
      return { grid: { visible: !!G && shown(G) && v > 0 && h > 0, v: v, h: h }, scale: Math.round(S.getBoundingClientRect().width / S.offsetWidth * 10000) / 10000,
        templates: document.querySelectorAll('template[id^="tpl-"]').length, fonts: fonts };
    })()`);
    return { pid: browser.pid, requests, errors: page.errors.slice(), ...st };
  } finally { await browser.close(); }
}
