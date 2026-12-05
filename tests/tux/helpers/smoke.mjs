// Browser smoke check of a built page: start points, console errors, requests,
// shim misses, fonts, canvases, videos. Prints one JSON report.
// Usage: node smoke.mjs <url> <project dir> [--port 9528] [--settle 1500] [--only i,j] [--points <json array of expressions>]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, colorCount } from './edge-lite.mjs';

const argv = process.argv.slice(2);
const url = argv[0], projDir = argv[1];
const opt = k => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : undefined; };
const port = Number(opt('port') || 9528);
const settle = Number(opt('settle') || 1500);
const project = JSON.parse(readFileSync(join(projDir, 'project.json'), 'utf8'));
// Start points come from a file (--points) so that no page function name lives in the tool.
const START = opt('points') ? JSON.parse(readFileSync(opt('points'), 'utf8')) : ['0'];
const only = opt('only') ? opt('only').split(',').map(Number) : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const PROBE = `(() => {
  const S = document.querySelector(${JSON.stringify(project.stage.selector)});
  const vis = el => { const r = el.getBoundingClientRect(); return r.width > 20 && r.height > 20 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && getComputedStyle(el).visibility !== 'hidden'; };
  const banner = [...document.body.children].some(e => /serve\\.bat/.test(e.textContent || '') && getComputedStyle(e).position === 'fixed');
  const imgs = [...document.images];
  return {
    key: (() => { try { return eval(${JSON.stringify(project.runtime.stateKey)}); } catch (e) { return 'ERR ' + e.message; } })(),
    stageChildren: S ? S.querySelectorAll('*').length : -1,
    banner,
    images: imgs.length, brokenImages: imgs.filter(i => i.complete && i.naturalWidth === 0 && i.getAttribute('src')).map(i => (i.getAttribute('src') || '').slice(0, 80)),
    canvases: [...document.querySelectorAll('canvas')].filter(vis).map(c => { const r = c.getBoundingClientRect(); return { x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.min(r.width, innerWidth - Math.max(0, r.x)), height: Math.min(r.height, innerHeight - Math.max(0, r.y)) }; }),
    videos: [...document.querySelectorAll('video')].map(v => ({ src: (v.currentSrc || v.getAttribute('src') || '').slice(0, 40), readyState: v.readyState, error: v.error && v.error.code, t: +v.currentTime.toFixed(2), paused: v.paused, w: v.videoWidth })),
    shim: window.__TUX_SHIM__ ? { missing: window.__TUX_SHIM__.missing.slice(), stats: window.__TUX_SHIM__.stats() } : null,
  };
})()`;

const b = await launch({ port });
const report = { url: url.slice(0, 120), pid: b.pid, points: [] };
try {
  for (const [i, expr] of START.entries()) {
    if (only && !only.includes(i)) continue;
    const e0 = b.log.errors.length;
    await b.goto(url, project.runtime.ready, 30000);
    await sleep(300);
    let err = null;
    try { await b.evaluate(expr); } catch (e) { err = e.message.split('\n')[0]; }
    await sleep(settle);
    const p = await b.evaluate(PROBE);
    p.canvasInk = [];
    for (const c of p.canvases) p.canvasInk.push(colorCount(await b.screenshot(c)));
    delete p.canvases;
    report.points.push({ i, expr, evalError: err, newErrors: b.log.errors.slice(e0), ...p });
  }
  report.fonts = await b.evaluate(`document.fonts.ready.then(() => ({ status: document.fonts.status, faces: [...document.fonts].map(f => f.family + ' ' + f.weight + ' ' + f.style + ' ' + f.status), check: document.fonts.check('500 20px "Noto Sans Display"'), used: getComputedStyle(document.querySelector(${JSON.stringify(project.stage.selector)})).fontFamily }))`);
  const docUrl = url.split('#')[0];
  const reqs = [...new Set(b.log.requests)];
  const other = reqs.filter(u => !u.startsWith('blob:') && !u.startsWith('data:') && u !== docUrl);
  report.requests = { total: b.log.requests.length, distinct: reqs.length, blob: reqs.filter(u => u.startsWith('blob:')).length, otherThanPageBlobData: other.length, otherSample: other.slice(0, 8), nonLocal: reqs.filter(u => /^https?:/.test(u) && !/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u)) };
  report.failed = b.log.failed;
  report.errors = b.log.errors;
} finally {
  await b.close();
}
console.log(JSON.stringify(report, null, 1));
