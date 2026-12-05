// tux lint: run the project rules on a golden set and the project sources (SPEC section 11).
import { resolve } from 'node:path';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseList } from '../lib/args.mjs';
import { lintProject, makeBaseline, exitCode, writeJson, renderReport } from '../lib/lint-engine.mjs';

export const describe = 'Lint a project: grid, navigation, tokens, strings, asset provenance, ID coverage (ratchet baseline)';

export const usage = `tux lint --project <dir> [--golden <golden dir>] [--report <html>] [--json <file>]
    [--update-baseline] [--strict] [--only rule,rule] [--quiet]
  Rules: tux/lint/<rule-id>.mjs. Project data: <project>/rules/*.json. A rule with no data says "not configured".
  Baseline: <project>/rules/lint-baseline.json holds the accepted finding keys (and counts).
  Exit 1 when a finding is not in the baseline or its count grew (--strict: also for each error).
  Decisions: <project>/rules/decisions.json { decisions: { <finding key or rule|screen>: { decision, owner, reason, date } } }.
  A finding with the decision "exception" is not an error and never fails the run; findings carry their decision.
  --update-baseline writes the baseline from this run (with --only, the keys of the other rules are kept).`;

export async function run(args, ctx) {
  const f = args.flags;
  if (typeof f.project !== 'string') { ctx.log(usage); return ctx.fail('--project <dir> is required'); }
  const only = parseList(f.only);
  const r = await lintProject({
    projectDir: resolve(ctx.cwd, f.project),
    goldenDir: typeof f.golden === 'string' ? resolve(ctx.cwd, f.golden) : null,
    only,
  });
  const date = new Date().toISOString();
  const log = f.quiet ? () => {} : ctx.log;
  for (const s of r.summary) {
    const n = r.findings.filter(x => x.rule === s.id && x.status === 'new').length;
    log(`${s.id.padEnd(22)} ${s.configured ? '' : '[not configured] '}errors ${s.counts.error}, warnings ${s.counts.warning}, info ${s.counts.info}, new ${n}`);
    for (const note of s.notes) log(`    ${note}`);
    if (Object.keys(s.stats).length) log(`    stats ${JSON.stringify(s.stats)}`);
  }
  if (!f.quiet) for (const x of r.findings.filter(x => x.status === 'new').slice(0, 30)) log(`NEW ${x.severity} ${x.rule} ${x.state || x.screen || x.file || ''} ${x.message}`);
  const out = { format: 'turboux-lint', version: 1, date, project: r.project.id, golden: r.golden ? r.golden.dir : null, summary: r.summary, ratchet: { new: r.ratchet.newCount, fixed: r.ratchet.fixed, exceptions: r.ratchet.decisions.exceptions, unusedDecisions: r.ratchet.decisions.unused }, decisionsRevision: r.decisions ? r.decisions.revision ?? null : null, findings: r.findings };
  if (typeof f.json === 'string') { writeJson(resolve(ctx.cwd, f.json), out); log(`json: ${resolve(ctx.cwd, f.json)}`); }
  if (typeof f.report === 'string') {
    const file = resolve(ctx.cwd, f.report);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, renderReport({ project: r.project, golden: r.golden && r.golden.dir, summary: r.summary, findings: r.findings, ratchet: r.ratchet, date }));
    log(`report: ${file}`);
  }
  if (f['update-baseline']) {
    let findings = r.findings;
    let keep = {};
    if (only.length && r.baseline) {
      // Keep the accepted keys of the rules that did not run.
      for (const [k, v] of Object.entries(r.baseline.keys || {})) if (!only.includes(k.split('|')[0])) keep[k] = v;
    }
    const b = makeBaseline(findings, { project: r.project.id });
    b.keys = Object.fromEntries(Object.entries({ ...keep, ...b.keys }).sort(([a], [c]) => (a < c ? -1 : 1)));
    writeJson(r.baselineFile, b);
    ctx.log(`baseline: ${Object.keys(b.keys).length} keys -> ${r.baselineFile}`);
    return 0;
  }
  const code = exitCode(r.findings, { strict: !!f.strict });
  ctx.log(`${code ? 'FAIL' : 'PASS'}: ${r.findings.length} findings, ${r.ratchet.newCount} new, ${r.ratchet.fixed.length} baseline keys fixed, ${r.ratchet.decisions.exceptions} exceptions${r.baseline ? '' : ' (no baseline file)'}`);
  return code;
}
