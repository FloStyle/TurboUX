// Background jobs of the live service: each job runs the tux CLI as child processes with an argument
// list that the server builds. A client gives only a job type and a small validated args object.
// One job per project at a time. close() stops every child that is still running, by its PID.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { LiveError, readJson, writeAtomic, appendJournal, ascii, SAFE_NAME, ITEM_NAME } from './live-files.js';

export const JOB_TYPES = ['lint', 'golden', 'freeze', 'export', 'flow', 'tracker',
  'tokens', 'components', 'unreal-index', 'sync', 'publish-page', 'kit', 'intake-check', 'concept-diff', 'overrides-verify', 'provenance-fill'];
// Ports of the browser jobs (golden capture and the other browser passes): the capture serves the
// build on HTTP and drives a headless browser over CDP. The environment can move them, so that two
// servers can run jobs at the same time. TURBOUX_* is the name; the older TURBOUI_* name is read as a fallback.
export const GOLDEN_HTTP_PORT = 8841, GOLDEN_CDP_PORT = 9371;
function envPort(name, fallback) {
  const old = name.replace(/^TURBOUX_/, 'TURBOUI_');
  const v = process.env[name] !== undefined && process.env[name] !== '' ? process.env[name] : process.env[old];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) throw new LiveError(`${name} must be a port number (1024..65535)`, 500);
  return n;
}
export const browserPorts = () => ['--http-port', String(envPort('TURBOUX_GOLDEN_HTTP_PORT', GOLDEN_HTTP_PORT)), '--cdp-port', String(envPort('TURBOUX_GOLDEN_CDP_PORT', GOLDEN_CDP_PORT))];
const MAX_SOURCE = 64 * 1024 * 1024;
const RECORD_ID = /^[A-Za-z0-9._:-]{1,80}$/;
const MAX_LOG = 200;

const check = (ok, message) => { if (!ok) throw new LiveError(message); };
function onlyKeys(args, keys) {
  check(args && typeof args === 'object' && !Array.isArray(args), 'args must be an object');
  for (const k of Object.keys(args)) check(keys.includes(k), `args.${k} is not allowed for this job (allowed: ${keys.join(', ') || 'none'})`);
}

// Fixed folders of the service inside a project.
export function projectPaths(dir, id) {
  const work = path.join(dir, '.turboux');
  return {
    golden: path.join(dir, 'golden'), work, lint: path.join(work, 'lint', 'findings.json'),
    report: path.join(work, 'report'), share: path.join(work, 'share'), goldenBuild: path.join(work, 'golden-build'),
    jobs: path.join(work, 'jobs.json'), thumbs: path.join(work, 'thumbs'), id,
    kit: path.join(work, 'kit'), page: path.join(work, 'page'), sync: path.join(work, 'sync'),
  };
}

// File name of the published page: the name of the source page when it is a plain name.
export function pageFileName(project) {
  const src = project && project.source || {};
  const n = path.basename(String(src.path || src.file || ''));
  return SAFE_NAME.test(n) && /\.html?$/i.test(n) && !n.includes('..') ? n : project.id + '.html';
}
const bool = (v, name) => { check(v === undefined || typeof v === 'boolean', `args.${name} must be a boolean`); return v === true; };

// Validate the args of a job and return { steps, outputs }. A step is a tux argument list, or
// { args, ok: [exit codes], collect: RegExp }, or { run: async (job, log) => {} } (work of the
// service itself). ctx: { dir, id, screens (Set of flow screen IDs), project (manifest), overrideIds (Set) }.
export function planJob(type, args = {}, { dir, id, screens, project = {}, overrideIds = new Set() }) {
  check(JOB_TYPES.includes(type), `type must be one of ${JOB_TYPES.join(', ')}`);
  const p = projectPaths(dir, id);
  const g = ['--golden', p.golden];
  switch (type) {
    case 'lint':
      onlyKeys(args, []);
      return { steps: [['lint', '--project', dir, ...g, '--json', p.lint, '--report', path.join(p.report, 'lint.html'), '--quiet']], okCodes: [0, 1], outputs: { findings: p.lint, report: 'lint' } };
    case 'flow':
      onlyKeys(args, []);
      return { steps: [['flow', '--project', dir, ...g, '--out', path.join(p.report, 'flow.html')]], outputs: { report: 'flow' } };
    case 'tracker': {
      onlyKeys(args, []);
      const lint = existsSync(p.lint) ? ['--lint', p.lint] : [];
      return { steps: [['tracker', '--project', dir, ...g, ...lint, '--out', path.join(p.report, 'tracker.html'), '--json', path.join(p.report, 'tracker.json')]], outputs: { report: 'tracker' } };
    }
    case 'freeze': {
      onlyKeys(args, ['screen', 'note']);
      check(typeof args.screen === 'string' && screens.has(args.screen), 'args.screen must be a screen of flow.json');
      const note = args.note === undefined ? [] : (check(typeof args.note === 'string' && args.note.length <= 300 && !/[\r\n]/.test(args.note), 'args.note must be one line of up to 300 characters'), ['--note', args.note]);
      return { steps: [['freeze', '--project', dir, '--screen', args.screen, ...g, ...note]], outputs: { screen: args.screen } };
    }
    case 'export': {
      onlyKeys(args, ['lite']);
      check(args.lite === undefined || typeof args.lite === 'boolean', 'args.lite must be a boolean');
      const file = id + (args.lite ? '.lite.html' : '.html');
      return { steps: [['build', '--project', dir, '--single', '--out', path.join(p.share, file), ...(args.lite ? ['--lite'] : [])]], outputs: { share: file } };
    }
    case 'golden': {
      onlyKeys(args, ['only']);
      const only = args.only === undefined ? [] : (check(typeof args.only === 'string' && /^[A-Za-z0-9._*-]{1,120}(,[A-Za-z0-9._*-]{1,120}){0,63}$/.test(args.only), 'args.only must be a comma list of state IDs or prefix* patterns'), ['--only', args.only]);
      // The golden set is the source page with the overlay, never with override records: overrides
      // are change requests, the golden set proves the parity of the source.
      return {
        steps: [
          ['build', '--project', dir, '--out', p.goldenBuild, '--no-overrides'],
          ['golden', 'capture', '--project', dir, '--file', path.join(p.goldenBuild, 'index.html'), '--out', p.golden,
            ...browserPorts(), ...only],
        ],
        outputs: { golden: true },
      };
    }
    case 'tokens':
      onlyKeys(args, []);
      return { steps: [['tokens', 'extract', '--project', dir, ...g]], outputs: { api: 'tokens' } };
    case 'components':
      onlyKeys(args, []);
      return { steps: [['components', 'extract', '--project', dir, ...g, ...browserPorts()]], outputs: { api: 'components' } };
    case 'provenance-fill':
      onlyKeys(args, []);
      return { steps: [['provenance', 'fill', '--project', dir]], outputs: { api: 'provenance' } };
    case 'unreal-index': {
      onlyKeys(args, []);
      // The game root is project data (project.json game.root); the CLI reads it there.
      check(project.game && typeof project.game.root === 'string' && project.game.root.length > 0, 'project.json game.root is not set: the Unreal index needs the game root');
      return { steps: [['unreal', 'index', '--project', dir]], outputs: { api: 'bindings', index: true } };
    }
    case 'kit': {
      onlyKeys(args, []);
      const file = id + '.kit.html';
      return { steps: [['kit', '--project', dir, '--out', path.join(p.kit, file)]], outputs: { kit: file } };
    }
    case 'publish-page': {
      onlyKeys(args, []);
      const file = pageFileName(project);
      return { steps: [['build', '--project', dir, '--exact', '--out', path.join(p.page, file)]], outputs: { page: file } };
    }
    case 'intake-check': {
      onlyKeys(args, ['name']);
      check(typeof args.name === 'string' && ITEM_NAME.test(args.name) && existsSync(path.join(dir, 'intake', args.name, 'page.html')), 'args.name must be the name of an uploaded intake page');
      return { steps: [['intake', 'check', '--project', dir, '--name', args.name, ...browserPorts()]], outputs: { intake: args.name } };
    }
    case 'concept-diff': {
      onlyKeys(args, ['screen', 'concept', 'propose']);
      check(typeof args.screen === 'string' && screens.has(args.screen), 'args.screen must be a screen of flow.json');
      check(typeof args.concept === 'string' && ITEM_NAME.test(args.concept) && existsSync(path.join(dir, 'concepts', args.screen, args.concept, 'concept.json')), 'args.concept must be a concept of this screen');
      const propose = bool(args.propose, 'propose') ? ['--propose'] : [];
      const diff = path.join(dir, 'concepts', args.screen, args.concept, 'diff.json');
      return { steps: [['concept', 'diff', '--project', dir, '--screen', args.screen, '--concept', args.concept, ...g, '--json', diff, ...propose]], outputs: { concept: `${args.screen}/${args.concept}`, diff, api: 'overrides' } };
    }
    case 'overrides-verify': {
      onlyKeys(args, ['records', 'close']);
      check(Array.isArray(args.records) && args.records.length >= 1 && args.records.length <= 50 && args.records.every(r => typeof r === 'string' && RECORD_ID.test(r)), 'args.records must be a list of 1 to 50 override record IDs');
      const unknown = args.records.filter(r => !overrideIds.has(r));
      check(!unknown.length, `args.records: unknown override record ${unknown.join(', ').slice(0, 200)}`);
      const close = bool(args.close, 'close') ? ['--close'] : [];
      // The CLI writes verify.json in this folder (its default --out): the job result carries the differences.
      const verify = path.join(p.work, 'verify', args.records.join('_').slice(0, 60), 'verify.json');
      // Exit 1 with a fresh verify.json is a verdict (the source differs): the job ends done with ok false.
      // Exit 1 with no verify.json is an error of the run: the job fails.
      const verdict = (code, job) => (code === 0 ? null : existsSync(verify) && statSync(verify).mtimeMs >= Date.parse(job.started) ? null : 'fail');
      return { steps: [{ args: ['overrides', 'verify', '--project', dir, '--records', args.records.join(','), ...g, ...browserPorts(), ...close], ok: [0, 1], after: verdict }], outputs: { records: args.records, api: 'overrides', verify } };
    }
    case 'sync': {
      onlyKeys(args, []);
      // The page path is project data (project.json source.path); a request never gives a path.
      const src = project.source && project.source.path;
      check(typeof src === 'string' && path.isAbsolute(src) && /\.html?$/i.test(src), 'project.json source.path must be the absolute path of the followed page (.html)');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const folder = path.join(p.sync, stamp);
      const copy = path.join(folder, pageFileName(project));
      const golden = path.join(folder, 'golden');
      return {
        steps: [
          { run: async (job, log) => {
            const st = statSync(src);
            if (!st.isFile() || st.size > MAX_SOURCE) throw new Error('source.path is not a file of 64 MiB or less');
            job.memo.before = partsOf(dir);
            await fs.mkdir(folder, { recursive: true });
            await fs.copyFile(src, copy);
            log(`copied ${st.size} bytes to ${path.relative(dir, copy)}`);
          } },
          // The asset folders next to the page stay out: the copy is the page only. A module changed
          // in the project AND in the page stops the split (exit 1, nothing written): the job then
          // ends with the conflict list and runs no capture.
          { args: ['split', '--from', copy, '--project', dir, '--no-assets'], ok: [0, 1], collect: /^\s*conflict\s+(\S+)/, into: 'conflicts',
            after: (code, job) => (code === 0 ? null : (job.memo.conflicts || []).length ? 'stop' : 'fail') },
          ['build', '--project', dir, '--out', p.goldenBuild, '--no-overrides'],
          ['golden', 'capture', '--project', dir, '--file', path.join(p.goldenBuild, 'index.html'), '--out', golden, ...browserPorts()],
          { args: ['golden', 'compare', p.golden, golden, '--report', path.join(p.report, 'sync.html')], ok: [0, 1], collect: /^FAIL (\S+)/ },
        ],
        outputs: { report: 'sync', sync: stamp },
      };
    }
  }
  throw new LiveError('unknown job type');
}

// sha256 of each split part, from the manifest: the changed modules of a sync.
function partsOf(dir) {
  try { const m = JSON.parse(readFileSync(path.join(dir, 'project.json'), 'utf8')); return Object.fromEntries(((m.split && m.split.parts) || []).map(x => [x.file, x.sha256])); } catch { return {}; }
}

export function createJobs({ toolDir, onFinish = () => {} }) {
  const tux = path.join(toolDir, 'tux', 'bin', 'tux.mjs');
  const jobs = new Map(); // jobId -> job
  const running = new Map(); // projectId -> job
  const children = new Set();
  let closed = false;

  function line(job, text) {
    for (const l of String(text).split(/\r?\n/)) {
      job.log.push(l); job.lines++;
      if (job.log.length > MAX_LOG) job.log.splice(0, job.log.length - MAX_LOG);
    }
  }
  // Split output into lines; keep an unfinished line until its end arrives.
  function feed(job, chunk) {
    const text = job.partial + chunk.toString('utf8');
    const parts = text.split(/\r?\n/);
    job.partial = parts.pop();
    for (const l of parts) { job.log.push(l); job.lines++; if (job.collect) { const m = job.collect.exec(l); if (m) { if (job.into) (job.memo[job.into] = job.memo[job.into] || []).push(m[1]); else job.collected.push(m[1]); } } }
    if (job.log.length > MAX_LOG) job.log.splice(0, job.log.length - MAX_LOG);
  }

  function runStep(job, step) {
    if (step.run) return step.run(job, t => line(job, t)).then(() => 0, e => { line(job, 'error: ' + e.message); return 1; });
    const args = Array.isArray(step) ? step : step.args;
    return new Promise(resolve => {
      line(job, '$ tux ' + args.map(a => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' '));
      const child = spawn(process.execPath, [tux, ...args], { cwd: toolDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FORCE_COLOR: '0' } });
      job.pid = child.pid; children.add(child);
      child.stdout.on('data', c => feed(job, c));
      child.stderr.on('data', c => feed(job, c));
      child.on('error', e => { line(job, 'error: ' + e.message); });
      child.on('close', code => {
        children.delete(child); job.pid = null;
        if (job.partial) { line(job, job.partial); job.partial = ''; }
        resolve(code == null ? -1 : code);
      });
    });
  }

  async function start(project, type, args, { actor = 'human', screens, overrideIds }) {
    if (closed) throw new LiveError('The service is stopping', 503);
    if (running.has(project.id)) throw new LiveError(`Job ${running.get(project.id).id} (${running.get(project.id).type}) is still running for this project`, 409);
    const plan = planJob(type, args, { dir: project.dir, id: project.id, screens, project, overrideIds });
    const job = { id: 'job-' + randomUUID().slice(0, 8), project: project.id, type, args, status: 'running', started: new Date().toISOString(), finished: null, log: [], lines: 0, partial: '', pid: null, result: null, actor, memo: {}, collect: null, collected: [] };
    jobs.set(job.id, job); running.set(project.id, job);
    // Keep the 30 newest jobs in memory; the last result per type is also on disk.
    if (jobs.size > 30) for (const k of [...jobs.keys()].slice(0, jobs.size - 30)) if (jobs.get(k).status !== 'running') jobs.delete(k);
    await appendJournal(project.dir, { actor, op: 'job.start', summary: `${type} ${job.id} ${JSON.stringify(args)}` });
    (async () => {
      let code = 0;
      try {
        let ok = true;
        for (const step of plan.steps) {
          job.collect = step.collect || null; job.into = step.into || null;
          code = await runStep(job, step);
          ok = (step.ok || plan.okCodes || [0]).includes(code);
          // after(code, job): 'stop' ends the job here as done, 'fail' ends it as failed.
          const next = ok && step.after ? step.after(code, job) : null;
          if (next === 'fail') ok = false;
          if (!ok || closed || next === 'stop') break;
        }
        job.collect = null; job.into = null;
        const status = !closed && ok ? 'done' : 'failed';
        // The result first: a client that sees "done" also sees the result.
        job.result = await result(project, type, plan, code, job);
        job.finished = new Date().toISOString();
        job.status = status;
      } catch (e) { line(job, 'error: ' + e.message); job.result = { exitCode: code }; job.finished = new Date().toISOString(); job.status = 'failed'; }
      running.delete(project.id);
      try {
        const p = projectPaths(project.dir, project.id);
        const last = (await readJson(p.jobs, {})) || {};
        last[type] = { jobId: job.id, status: job.status, started: job.started, finished: job.finished, result: job.result };
        await writeAtomic(p.jobs, ascii(JSON.stringify(last, null, 1)));
        await appendJournal(project.dir, { actor, op: 'job.end', summary: `${type} ${job.id} ${job.status} (exit ${job.result && job.result.exitCode})` });
      } catch { /* the job result stays in memory */ }
      onFinish(project, job);
    })();
    return job;
  }

  async function result(project, type, plan, exitCode, job) {
    const p = projectPaths(project.dir, project.id);
    const base = `/live/${project.id}`;
    const r = { exitCode };
    if (plan.outputs.report && existsSync(path.join(p.report, plan.outputs.report + '.html'))) r.report = `${base}/report/${plan.outputs.report}.html`;
    if (type === 'lint') {
      // A findings file older than this job is the result of an earlier run.
      const doc = await readJson(p.lint, null);
      if (doc && String(doc.date) >= job.started) {
        const f = doc.findings || [];
        // An owner exception (9.6) is not an error: it counts as info, and in exceptions.
        const sev = x => (x.status === 'exception' ? 'info' : x.severity);
        r.findings = { total: f.length, error: f.filter(x => sev(x) === 'error').length, warning: f.filter(x => sev(x) === 'warning').length, info: f.filter(x => sev(x) === 'info').length, exceptions: f.filter(x => x.status === 'exception').length, new: doc.ratchet ? doc.ratchet.new : null };
      } else throw new Error('lint wrote no findings file');
    }
    if (type === 'export' && existsSync(path.join(p.share, plan.outputs.share))) {
      r.share = `${base}/share/${plan.outputs.share}`; r.bytes = (await fs.stat(path.join(p.share, plan.outputs.share))).size;
    }
    if (type === 'freeze') {
      const latest = await readJson(path.join(project.dir, 'screens', plan.outputs.screen, 'latest.json'), null);
      r.screen = plan.outputs.screen; r.revision = latest ? latest.revision : null;
    }
    if (type === 'golden') {
      const idx = await readJson(path.join(p.golden, 'index.json'), null);
      if (idx && idx.summary) r.summary = idx.summary;
    }
    // Links to what the job wrote: API reads for project files, static routes for pages.
    if (plan.outputs.api) r.api = `/api/live/${project.id}/${plan.outputs.api}`;
    if (plan.outputs.index && existsSync(path.join(p.work, 'unreal-index.json'))) { const st = await fs.stat(path.join(p.work, 'unreal-index.json')); r.index = { bytes: st.size, modified: st.mtime.toISOString() }; }
    if (plan.outputs.kit && existsSync(path.join(p.kit, plan.outputs.kit))) { r.kit = `${base}/kit/${plan.outputs.kit}`; r.bytes = (await fs.stat(path.join(p.kit, plan.outputs.kit))).size; }
    if (plan.outputs.page && existsSync(path.join(p.page, plan.outputs.page))) {
      const buf = await fs.readFile(path.join(p.page, plan.outputs.page));
      r.page = `${base}/page/${plan.outputs.page}`; r.bytes = buf.length; r.sha256 = createHash('sha256').update(buf).digest('hex');
    }
    if (plan.outputs.intake) r.reports = ['report.json', 'report.md', 'spec.md'].filter(f => existsSync(path.join(project.dir, 'intake', plan.outputs.intake, f))).map(f => `${base}/report/intake/${plan.outputs.intake}/${f}`);
    if (plan.outputs.concept) r.concept = plan.outputs.concept;
    if (plan.outputs.diff && existsSync(plan.outputs.diff)) r.diff = `${base}/concept/${plan.outputs.concept}/diff.json`;
    if (plan.outputs.records) r.records = plan.outputs.records;
    if (plan.outputs.verify) {
      const v = await readJson(plan.outputs.verify, null);
      // A verify.json older than this job is the result of an earlier run.
      if (v && (await fs.stat(plan.outputs.verify)).mtime.toISOString() >= job.started) { r.ok = v.ok === true; r.affected = (v.affected || []).length; r.mismatches = v.mismatches || []; r.regressions = v.regressions || []; r.ab = v.ab || null; r.regression = v.regression || null; }
    }
    if (type === 'sync') {
      const before = job.memo.before || {}, after = partsOf(project.dir);
      r.sync = plan.outputs.sync;
      r.changedModules = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(f => before[f] !== after[f]).sort();
      r.changedStates = [...new Set(job.collected)].sort();
      r.conflicts = [...new Set(job.memo.conflicts || [])].sort();
      // A stopped sync ran no compare: a report on disk is the one of an earlier sync.
      if (r.conflicts.length) delete r.report;
    }
    return r;
  }

  const view = job => job && ({ jobId: job.id, project: job.project, type: job.type, args: job.args, status: job.status, started: job.started, finished: job.finished, lines: job.lines, log: job.log.slice(-MAX_LOG), result: job.result });

  return {
    start,
    get: (projectId, jobId) => { const j = jobs.get(jobId); return j && j.project === projectId ? view(j) : null; },
    running: projectId => view(running.get(projectId)) || null,
    // The newest job of a project in memory (running or finished), for the pulse.
    latest: projectId => { let last = null; for (const j of jobs.values()) if (j.project === projectId && (!last || j.started >= last.started)) last = j; return last ? view(last) : null; },
    async last(project) { return (await readJson(projectPaths(project.dir, project.id).jobs, {})) || {}; },
    // Stop the children started by this service, with their own children (the golden capture starts
    // a browser). By PID only: never by image name.
    close() {
      closed = true;
      for (const child of children) {
        if (child.exitCode !== null || !child.pid) continue;
        if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        else { try { child.kill('SIGTERM'); } catch { /* already gone */ } }
      }
    },
    view,
  };
}
