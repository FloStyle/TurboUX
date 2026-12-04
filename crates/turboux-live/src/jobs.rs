//! Background jobs (`server/live-jobs.js`): one job per project at a time, a bounded history,
//! captured logs, results with links, cancellation on shutdown.
//!
//! A job is a [`Plan`] of steps. A tool step is the argument list of the project tooling (the
//! `tux` command line): the service builds it from validated [`JobArgs`] and fixed project
//! paths; a request never gives a path, a command or a raw argument. A [`ToolRunner`] runs the
//! steps:
//! - [`WorkerProcess`] runs a configured external command with the argument list (the
//!   reference CLI `node tux/bin/tux.mjs` today), with no shell; the child is stopped by its
//!   handle (and its process tree by PID) on cancel;
//! - [`ToolSet`] runs commands in process through [`CliTool`] objects, which the Rust tooling
//!   crates implement later, and passes the other commands to a fallback runner.

use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::sync::watch;
use turboux_core::ids::JobId;
use turboux_core::json::{self, Json, JsonStyle, Layout, ObjectMap};
use turboux_core::model::service::{JobArgs, JobStatus, JobType};
use turboux_core::validate::now_iso;

use crate::error::{ApiError, ApiResult};
use crate::obj;
use crate::project::Project;
use crate::tree::{arr_at, set, str_at};
use turboux_core::storage::ProjectStore as _;

/// Log lines kept per job.
pub const MAX_LOG: usize = 200;
/// Jobs kept in memory (the last result per type is also on disk).
pub const MAX_JOBS: usize = 30;
/// Default ports of the browser jobs (golden capture and the other browser passes).
pub const GOLDEN_HTTP_PORT: u16 = 8841;
/// Default debugging port of the browser jobs.
pub const GOLDEN_CDP_PORT: u16 = 9371;
/// Largest followed page that a sync copies.
pub const MAX_SOURCE: u64 = 64 * 1024 * 1024;

/// A boxed future, for the object-safe traits of this module.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Receives the output lines of a step.
#[derive(Clone)]
pub struct LogSink(Arc<dyn Fn(&str) + Send + Sync>);

impl fmt::Debug for LogSink {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("LogSink")
    }
}

impl LogSink {
    /// A sink that calls `f` for each line.
    pub fn new(f: impl Fn(&str) + Send + Sync + 'static) -> Self {
        LogSink(Arc::new(f))
    }
    /// Sends one line.
    pub fn line(&self, text: &str) {
        (self.0)(text);
    }
}

/// Runs one tooling command.
///
/// Contract: `args` is the argument list of the `tux` command line (`["lint", "--project",
/// ...]`), built by the service. The runner sends every output line to `log`, returns the exit
/// code (-1 when the command could not start or was stopped), and stops the work soon after
/// `cancel` becomes true.
pub trait ToolRunner: Send + Sync + fmt::Debug {
    /// Runs the command.
    fn run<'a>(
        &'a self,
        args: &'a [String],
        log: LogSink,
        cancel: watch::Receiver<bool>,
    ) -> BoxFuture<'a, i32>;

    /// True when the runner can run the command `name` (the first argument). A job whose
    /// commands a runner cannot run answers "worker not available" before it starts.
    fn handles(&self, name: &str) -> bool {
        let _ = name;
        true
    }
}

/// A tooling command that runs in process (implemented by the Rust tooling crates; the shape
/// of `pub mod cli` of the Rust wave brief).
pub trait CliTool: Send + Sync + fmt::Debug {
    /// Command name (`tokens`, `kit`).
    fn name(&self) -> &str;
    /// Runs the command with its arguments (the command name excluded); writes its output to
    /// `out`; returns the exit code. Runs on a blocking thread.
    fn run(&self, args: &[String], out: &mut dyn std::io::Write) -> i32;
}

/// The commands of `turboux-lint` (`lint`, `tokens`, `provenance`) as in-process tools. The
/// `components extract` command of that crate needs the browser capture of the templates, so
/// it stays with the worker.
#[derive(Debug, Clone, Copy)]
pub struct LintTool(pub &'static str);

/// The in-process tools of the merged tooling crates.
pub fn in_process_tools() -> Vec<Arc<dyn CliTool>> {
    ["lint", "tokens", "provenance"]
        .into_iter()
        .map(|n| Arc::new(LintTool(n)) as Arc<dyn CliTool>)
        .collect()
}

impl CliTool for LintTool {
    fn name(&self) -> &str {
        self.0
    }
    fn run(&self, args: &[String], out: &mut dyn std::io::Write) -> i32 {
        match turboux_lint::cli::run_command(self.0, args, out) {
            Ok(code) => i32::from(code),
            Err(e) => {
                let _ = std::io::Write::write_fmt(
                    out,
                    format_args!(
                        "error: {e}
"
                    ),
                );
                1
            }
        }
    }
}

/// The lint engine of `turboux-lint` as the lint source of an in-process freeze: a freeze of the
/// reference runs the project lint over the golden folder and keeps the findings of the screen.
#[derive(Debug, Clone, Copy)]
pub struct EngineLint;

impl turboux_contract::freeze::LintSource for EngineLint {
    fn findings(
        &self,
        project: &turboux_contract::project::Project,
        golden: &turboux_contract::project::Golden,
    ) -> turboux_contract::Result<Vec<Json>> {
        let run = turboux_lint::engine::lint_project(&turboux_lint::engine::LintOptions {
            project_dir: &project.dir,
            golden_dir: Some(&golden.dir),
            only: Vec::new(),
            baseline_file: None,
            threads: 0,
        })
        .map_err(|e| turboux_contract::Error::fail(format!("lint: {e}")))?;
        Ok(run
            .findings
            .iter()
            .map(turboux_lint::engine::Finding::to_json)
            .collect())
    }
}

/// The commands of `turboux-contract` that a job runs (`freeze`, `flow`, `tracker`, `kit`,
/// `unreal`, `concept`) as in-process tools.
#[derive(Debug, Clone, Copy)]
pub struct ContractTool(pub &'static str);

impl CliTool for ContractTool {
    fn name(&self) -> &str {
        self.0
    }
    fn run(&self, args: &[String], out: &mut dyn std::io::Write) -> i32 {
        // The freeze of the reference lints the project; the other commands read a lint file.
        let lint = EngineLint;
        let mut ctx = turboux_contract::cli::Context::process();
        if self.0 == "freeze" {
            ctx.lint = Some(&lint);
        }
        let mut argv = Vec::with_capacity(args.len() + 1);
        argv.push(self.0.to_owned());
        argv.extend(args.iter().cloned());
        match turboux_contract::cli::run_in(&ctx, &argv, out) {
            Ok(code) => i32::from(code.0),
            Err(e) => {
                let _ = writeln!(out, "turboux {}: {e}", self.0);
                1
            }
        }
    }
}

/// The commands of `turboux-build` (`build`, `split`) as in-process tools. `runtime` is the
/// folder of the page runtime scripts (`tux/runtime` of the application files); `None` uses the
/// scripts embedded in `turboux-build`.
#[derive(Debug, Clone)]
pub struct BuildTool {
    name: &'static str,
    runtime: Option<PathBuf>,
}

impl BuildTool {
    /// The `build` or `split` command, with the runtime folder of the builds.
    pub fn new(name: &'static str, runtime: Option<PathBuf>) -> Self {
        BuildTool { name, runtime }
    }
}

impl CliTool for BuildTool {
    fn name(&self) -> &str {
        self.name
    }
    fn run(&self, args: &[String], out: &mut dyn std::io::Write) -> i32 {
        let mut argv = Vec::with_capacity(args.len() + 3);
        argv.push(self.name.to_owned());
        argv.extend(args.iter().cloned());
        if self.name == "build" && !args.iter().any(|a| a == "--runtime") {
            if let Some(dir) = &self.runtime {
                argv.push("--runtime".to_owned());
                argv.push(plain(dir));
            }
        }
        match turboux_build::cli::run_code(&argv, out) {
            Ok(code) => i32::from(code),
            Err(e) => {
                let _ = writeln!(out, "{e}");
                1
            }
        }
    }
}

/// The tools of the browser jobs (golden capture and compare, template capture, intake check,
/// override verify). None today: these commands go to the worker.
///
/// REGISTRATION POINT of `turboux-capture` (agent RC4): return its `golden`, `components`,
/// `intake` and `overrides` tools here. Nothing else changes: [`ToolSet`] runs a registered
/// command in process and passes the others to the worker.
pub fn browser_tools() -> Vec<Arc<dyn CliTool>> {
    Vec::new()
}

/// Every in-process tool of the merged tooling crates, for a host: the lint commands, the
/// contract commands, `build` and `split`, and [`browser_tools`]. `runtime` is the folder of the
/// page runtime scripts of the builds (see [`BuildTool`]).
///
/// The standalone binary keeps [`in_process_tools`]: its tests give a stub worker for the other
/// commands.
pub fn host_tools(runtime: Option<PathBuf>) -> Vec<Arc<dyn CliTool>> {
    let mut tools = in_process_tools();
    tools.extend(
        ["freeze", "flow", "tracker", "kit", "unreal", "concept"]
            .into_iter()
            .map(|n| Arc::new(ContractTool(n)) as Arc<dyn CliTool>),
    );
    tools.push(Arc::new(BuildTool::new("build", runtime.clone())));
    tools.push(Arc::new(BuildTool::new("split", runtime)));
    tools.extend(browser_tools());
    tools
}

/// In-process commands first, the fallback runner for the others.
#[derive(Debug)]
pub struct ToolSet {
    tools: Vec<Arc<dyn CliTool>>,
    fallback: Option<Arc<dyn ToolRunner>>,
}

impl ToolSet {
    /// A set of in-process commands with an optional fallback (a worker process).
    pub fn new(tools: Vec<Arc<dyn CliTool>>, fallback: Option<Arc<dyn ToolRunner>>) -> Self {
        ToolSet { tools, fallback }
    }
}

struct LineWriter {
    log: LogSink,
    partial: Vec<u8>,
    stop: Arc<std::sync::atomic::AtomicBool>,
}

impl std::io::Write for LineWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        // A tool cannot be stopped from outside its thread: its next output line fails instead,
        // and the tools stop on an output error.
        if self.stop.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Interrupted,
                "the service is stopping",
            ));
        }
        self.partial.extend_from_slice(buf);
        while let Some(i) = self.partial.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.partial.drain(..=i).collect();
            let text = String::from_utf8_lossy(&line);
            self.log.line(text.trim_end_matches(['\n', '\r']));
        }
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl ToolRunner for ToolSet {
    fn handles(&self, name: &str) -> bool {
        self.tools.iter().any(|t| t.name() == name)
            || self.fallback.as_ref().is_some_and(|f| f.handles(name))
    }

    fn run<'a>(
        &'a self,
        args: &'a [String],
        log: LogSink,
        cancel: watch::Receiver<bool>,
    ) -> BoxFuture<'a, i32> {
        Box::pin(async move {
            let name = args.first().map_or("", String::as_str);
            if let Some(tool) = self.tools.iter().find(|t| t.name() == name).cloned() {
                let rest: Vec<String> = args.iter().skip(1).cloned().collect();
                let sink = log.clone();
                let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
                let flag = stop.clone();
                let mut task = tokio::task::spawn_blocking(move || {
                    let mut w = LineWriter {
                        log: sink,
                        partial: Vec::new(),
                        stop: flag,
                    };
                    let code = tool.run(&rest, &mut w);
                    if !w.partial.is_empty() {
                        let text = String::from_utf8_lossy(&w.partial).into_owned();
                        w.log.line(&text);
                    }
                    code
                });
                let mut cancel = cancel;
                return tokio::select! {
                    done = &mut task => done.unwrap_or(-1),
                    () = async { let _ = cancel.wait_for(|v| *v).await; } => {
                        // The job ends now; the thread ends at the next output line of the tool.
                        stop.store(true, std::sync::atomic::Ordering::Relaxed);
                        log.line("error: stopped (the service is stopping)");
                        -1
                    }
                };
            }
            if let Some(f) = &self.fallback {
                f.run(args, log, cancel).await
            } else {
                log.line(&format!("error: unknown command \"{name}\" (no worker)"));
                -1
            }
        })
    }
}

/// An external command that runs the tooling (`node tux/bin/tux.mjs`).
///
/// The program and its fixed first arguments come from the server configuration, never from a
/// request. No shell runs: the arguments go to the process as they are.
#[derive(Debug, Clone)]
pub struct WorkerProcess {
    program: String,
    prefix: Vec<String>,
    cwd: PathBuf,
}

/// Splits a configured command line into words: spaces separate words, double quotes group.
pub fn split_command(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    let mut any = false;
    for c in line.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                any = true;
            }
            c if c.is_whitespace() && !quoted => {
                if any {
                    out.push(std::mem::take(&mut cur));
                    any = false;
                }
            }
            c => {
                cur.push(c);
                any = true;
            }
        }
    }
    if any {
        out.push(cur);
    }
    out
}

impl WorkerProcess {
    /// A worker from a configured command line (`node tux/bin/tux.mjs`) and its working folder.
    /// Fails when the line is empty.
    pub fn from_command_line(line: &str, cwd: PathBuf) -> Result<Self, String> {
        let mut words = split_command(line).into_iter();
        let program = words.next().ok_or("the worker command is empty")?;
        Ok(WorkerProcess {
            program,
            prefix: words.collect(),
            cwd,
        })
    }
}

async fn pump<R: AsyncRead + Unpin>(reader: R, log: LogSink) {
    let mut lines = BufReader::new(reader).split(b'\n');
    while let Ok(Some(line)) = lines.next_segment().await {
        let text = String::from_utf8_lossy(&line);
        log.line(text.trim_end_matches('\r'));
    }
}

/// Stops a process and its children, by PID only (never by image name).
fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    #[cfg(not(windows))]
    {
        // The child leads its own process group: the negative PID names the group.
        let _ = std::process::Command::new("kill")
            .args(["-TERM", &format!("-{pid}")])
            .status();
    }
}

impl ToolRunner for WorkerProcess {
    fn run<'a>(
        &'a self,
        args: &'a [String],
        log: LogSink,
        mut cancel: watch::Receiver<bool>,
    ) -> BoxFuture<'a, i32> {
        Box::pin(async move {
            let mut cmd = tokio::process::Command::new(&self.program);
            cmd.args(&self.prefix)
                .args(args)
                .current_dir(&self.cwd)
                .env("FORCE_COLOR", "0")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .kill_on_drop(true);
            #[cfg(windows)]
            cmd.creation_flags(0x0800_0000);
            #[cfg(unix)]
            cmd.process_group(0);
            let mut child = match cmd.spawn() {
                Ok(c) => c,
                Err(e) => {
                    log.line(&format!("error: {e}"));
                    return -1;
                }
            };
            let out = child
                .stdout
                .take()
                .map(|s| tokio::spawn(pump(s, log.clone())));
            let err = child
                .stderr
                .take()
                .map(|s| tokio::spawn(pump(s, log.clone())));
            let pid = child.id();
            let code = tokio::select! {
                status = child.wait() => status.ok().and_then(|s| s.code()).unwrap_or(-1),
                () = async { let _ = cancel.wait_for(|v| *v).await; } => {
                    if let Some(pid) = pid { kill_tree(pid); }
                    let _ = child.kill().await;
                    log.line("error: stopped (the service is stopping)");
                    -1
                }
            };
            for h in [out, err].into_iter().flatten() {
                let _ = h.await;
            }
            code
        })
    }
}

/// What to collect from the output lines of a step.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Collect {
    /// `^FAIL (\S+)`: the states that differ (golden compare).
    FailStates,
    /// `^\s*conflict\s+(\S+)`: the modules changed on both sides (split).
    Conflicts,
}

fn collect_line(c: Collect, line: &str) -> Option<String> {
    match c {
        Collect::FailStates => line
            .strip_prefix("FAIL ")
            .and_then(|r| r.split_whitespace().next())
            .filter(|w| r_starts_non_space(line, "FAIL ", w))
            .map(str::to_owned),
        Collect::Conflicts => {
            let t = line.trim_start();
            let rest = t.strip_prefix("conflict")?;
            if !rest.starts_with(char::is_whitespace) {
                return None;
            }
            rest.split_whitespace().next().map(str::to_owned)
        }
    }
}

// `^FAIL (\S+)`: the word must start right after the one space.
fn r_starts_non_space(line: &str, prefix: &str, word: &str) -> bool {
    line.get(prefix.len()..)
        .is_some_and(|r| r.starts_with(word))
}

/// What decides the end of a step after its exit code.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum After {
    /// The exit code alone.
    Code,
    /// Exit 1 with a fresh `verify.json` is a verdict (done); with none, a failure.
    Verdict(PathBuf),
    /// Exit 1 with conflicts stops the job as done; with none, a failure.
    SplitConflicts,
}

/// One step of a job.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Step {
    /// A tooling command.
    Tool {
        /// Argument list of the command.
        args: Vec<String>,
        /// Accepted exit codes (default: those of the plan).
        ok: Option<Vec<i32>>,
        /// Lines to collect.
        collect: Option<Collect>,
        /// End rule.
        after: After,
    },
    /// Copy of the followed page (work of the service itself).
    CopySource {
        /// The page (project data, read only).
        src: PathBuf,
        /// The copy.
        dest: PathBuf,
        /// Folder of the copy.
        folder: PathBuf,
    },
}

/// The files a job writes, for its result.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Outputs {
    /// Report name under `.turboux/report/<name>.html`.
    pub report: Option<&'static str>,
    /// Exported single file name.
    pub share: Option<String>,
    /// Frozen screen.
    pub screen: Option<String>,
    /// Golden capture.
    pub golden: bool,
    /// API kind to read again.
    pub api: Option<&'static str>,
    /// Unreal index written.
    pub index: bool,
    /// Kit file name.
    pub kit: Option<String>,
    /// Published page file name.
    pub page: Option<String>,
    /// Intake page name.
    pub intake: Option<String>,
    /// Concept `<screen>/<id>`.
    pub concept: Option<String>,
    /// Concept diff file.
    pub diff: Option<PathBuf>,
    /// Verified records.
    pub records: Option<Vec<String>>,
    /// Verify result file.
    pub verify: Option<PathBuf>,
    /// Sync stamp.
    pub sync: Option<String>,
}

/// The plan of a job.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    /// Steps, in order.
    pub steps: Vec<Step>,
    /// Accepted exit codes of the steps that give none.
    pub ok_codes: Vec<i32>,
    /// Files written.
    pub outputs: Outputs,
}

/// A path as the tooling reads it: the verbatim prefix of a canonical Windows path removed.
pub fn plain(path: &Path) -> String {
    let s = path.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => rest.to_owned(),
        Some(rest) => rest
            .strip_prefix("UNC\\")
            .map_or_else(|| s.to_string(), |u| format!(r"\\{u}")),
        None => s.into_owned(),
    }
}

/// Ports of the browser jobs: `TURBOUX_GOLDEN_HTTP_PORT` and `TURBOUX_GOLDEN_CDP_PORT`, else the
/// older `TURBOUI_*` names, else the defaults. A value outside 1024 to 65535 is a server fault.
pub fn browser_ports() -> ApiResult<Vec<String>> {
    fn port(name: &str, old: &str, fallback: u16) -> ApiResult<u16> {
        let v = std::env::var(name)
            .ok()
            .filter(|v| !v.is_empty())
            .or_else(|| std::env::var(old).ok().filter(|v| !v.is_empty()));
        match v {
            None => Ok(fallback),
            Some(v) => v.parse::<u16>().ok().filter(|n| *n >= 1024).ok_or_else(|| {
                ApiError::status(500, format!("{name} must be a port number (1024..65535)"))
            }),
        }
    }
    Ok(vec![
        "--http-port".to_owned(),
        port(
            "TURBOUX_GOLDEN_HTTP_PORT",
            "TURBOUI_GOLDEN_HTTP_PORT",
            GOLDEN_HTTP_PORT,
        )?
        .to_string(),
        "--cdp-port".to_owned(),
        port(
            "TURBOUX_GOLDEN_CDP_PORT",
            "TURBOUI_GOLDEN_CDP_PORT",
            GOLDEN_CDP_PORT,
        )?
        .to_string(),
    ])
}

/// File name of the published page: the name of the source page when it is a plain name.
pub fn page_file_name(manifest: &Json, id: &str) -> String {
    let src = manifest.get("source");
    let raw = src
        .and_then(|s| {
            str_at(s, "path")
                .filter(|p| !p.is_empty())
                .or_else(|| str_at(s, "file"))
        })
        .unwrap_or("");
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let lower = base.to_ascii_lowercase();
    if turboux_core::validate::is_safe_name(base) && crate::tree::is_html_name(&lower) {
        base.to_owned()
    } else {
        format!("{id}.html")
    }
}

fn tool(args: Vec<String>) -> Step {
    Step::Tool {
        args,
        ok: None,
        collect: None,
        after: After::Code,
    }
}

fn s(v: &str) -> String {
    v.to_owned()
}

/// The plan of a job (`planJob` of the reference, after the argument check of
/// [`turboux_core::validate::jobs::job_args`]).
#[allow(clippy::too_many_lines)]
pub fn plan(p: &Project, args: &JobArgs) -> ApiResult<Plan> {
    let root = p.root();
    let dir = plain(root);
    let id = p.id.as_str();
    let work = root.join(".turboux");
    let golden = plain(&root.join("golden"));
    let lint = plain(&work.join("lint").join("findings.json"));
    let report = work.join("report");
    let g = || vec![s("--golden"), golden.clone()];
    let golden_build = plain(&work.join("golden-build"));
    let mut out = Outputs::default();
    let mut ok_codes = vec![0];
    let steps = match args {
        JobArgs::Lint => {
            ok_codes = vec![0, 1];
            out.report = Some("lint");
            let mut a = vec![s("lint"), s("--project"), dir.clone()];
            a.extend(g());
            a.extend([
                s("--json"),
                lint.clone(),
                s("--report"),
                plain(&report.join("lint.html")),
                s("--quiet"),
            ]);
            vec![tool(a)]
        }
        JobArgs::Flow => {
            out.report = Some("flow");
            let mut a = vec![s("flow"), s("--project"), dir.clone()];
            a.extend(g());
            a.extend([s("--out"), plain(&report.join("flow.html"))]);
            vec![tool(a)]
        }
        JobArgs::Tracker => {
            out.report = Some("tracker");
            let mut a = vec![s("tracker"), s("--project"), dir.clone()];
            a.extend(g());
            if p.exists(".turboux/lint/findings.json") {
                a.extend([s("--lint"), lint.clone()]);
            }
            a.extend([
                s("--out"),
                plain(&report.join("tracker.html")),
                s("--json"),
                plain(&report.join("tracker.json")),
            ]);
            vec![tool(a)]
        }
        JobArgs::Freeze { screen, note } => {
            out.screen = Some(screen.as_str().to_owned());
            let mut a = vec![
                s("freeze"),
                s("--project"),
                dir.clone(),
                s("--screen"),
                screen.as_str().to_owned(),
            ];
            a.extend(g());
            if let Some(n) = note {
                a.extend([s("--note"), n.clone()]);
            }
            vec![tool(a)]
        }
        JobArgs::Export { lite } => {
            let file = format!("{id}{}", if *lite { ".lite.html" } else { ".html" });
            let mut a = vec![
                s("build"),
                s("--project"),
                dir.clone(),
                s("--single"),
                s("--out"),
                plain(&work.join("share").join(&file)),
            ];
            if *lite {
                a.push(s("--lite"));
            }
            out.share = Some(file);
            vec![tool(a)]
        }
        JobArgs::Golden { only } => {
            out.golden = true;
            let mut capture = vec![
                s("golden"),
                s("capture"),
                s("--project"),
                dir.clone(),
                s("--file"),
                plain(&work.join("golden-build").join("index.html")),
                s("--out"),
                golden.clone(),
            ];
            capture.extend(browser_ports()?);
            if let Some(o) = only {
                capture.extend([s("--only"), o.clone()]);
            }
            vec![
                tool(vec![
                    s("build"),
                    s("--project"),
                    dir.clone(),
                    s("--out"),
                    golden_build.clone(),
                    s("--no-overrides"),
                ]),
                tool(capture),
            ]
        }
        JobArgs::Tokens => {
            out.api = Some("tokens");
            let mut a = vec![s("tokens"), s("extract"), s("--project"), dir.clone()];
            a.extend(g());
            vec![tool(a)]
        }
        JobArgs::Components => {
            out.api = Some("components");
            let mut a = vec![s("components"), s("extract"), s("--project"), dir.clone()];
            a.extend(g());
            a.extend(browser_ports()?);
            vec![tool(a)]
        }
        JobArgs::ProvenanceFill => {
            out.api = Some("provenance");
            vec![tool(vec![
                s("provenance"),
                s("fill"),
                s("--project"),
                dir.clone(),
            ])]
        }
        JobArgs::UnrealIndex => {
            out.api = Some("bindings");
            out.index = true;
            vec![tool(vec![
                s("unreal"),
                s("index"),
                s("--project"),
                dir.clone(),
            ])]
        }
        JobArgs::Kit => {
            let file = format!("{id}.kit.html");
            let a = vec![
                s("kit"),
                s("--project"),
                dir.clone(),
                s("--out"),
                plain(&work.join("kit").join(&file)),
            ];
            out.kit = Some(file);
            vec![tool(a)]
        }
        JobArgs::PublishPage => {
            let file = page_file_name(&p.manifest()?.tree, id);
            let a = vec![
                s("build"),
                s("--project"),
                dir.clone(),
                s("--exact"),
                s("--out"),
                plain(&work.join("page").join(&file)),
            ];
            out.page = Some(file);
            vec![tool(a)]
        }
        JobArgs::IntakeCheck { name } => {
            out.intake = Some(name.as_str().to_owned());
            let mut a = vec![
                s("intake"),
                s("check"),
                s("--project"),
                dir.clone(),
                s("--name"),
                name.as_str().to_owned(),
            ];
            a.extend(browser_ports()?);
            vec![tool(a)]
        }
        JobArgs::ConceptDiff {
            screen,
            concept,
            propose,
        } => {
            let diff = root
                .join("concepts")
                .join(screen.as_str())
                .join(concept.as_str())
                .join("diff.json");
            let mut a = vec![
                s("concept"),
                s("diff"),
                s("--project"),
                dir.clone(),
                s("--screen"),
                screen.as_str().to_owned(),
                s("--concept"),
                concept.as_str().to_owned(),
            ];
            a.extend(g());
            a.extend([s("--json"), plain(&diff)]);
            if *propose {
                a.push(s("--propose"));
            }
            out.concept = Some(format!("{screen}/{concept}"));
            out.diff = Some(diff);
            out.api = Some("overrides");
            vec![tool(a)]
        }
        JobArgs::OverridesVerify { records, close } => {
            let joined: Vec<&str> = records
                .iter()
                .map(turboux_core::ids::RecordId::as_str)
                .collect();
            let folder: String = joined.join("_").chars().take(60).collect();
            let verify = work.join("verify").join(folder).join("verify.json");
            let mut a = vec![
                s("overrides"),
                s("verify"),
                s("--project"),
                dir.clone(),
                s("--records"),
                joined.join(","),
            ];
            a.extend(g());
            a.extend(browser_ports()?);
            if *close {
                a.push(s("--close"));
            }
            out.records = Some(joined.iter().map(|x| (*x).to_owned()).collect());
            out.api = Some("overrides");
            out.verify = Some(verify.clone());
            vec![Step::Tool {
                args: a,
                ok: Some(vec![0, 1]),
                collect: None,
                after: After::Verdict(verify),
            }]
        }
        JobArgs::Sync => {
            let m = p.manifest()?;
            let src = m
                .tree
                .get("source")
                .and_then(|x| str_at(x, "path"))
                .map(PathBuf::from)
                .ok_or_else(|| ApiError::bad("project.json source.path must be the absolute path of the followed page (.html)"))?;
            let stamp = now_iso().replace([':', '.'], "-");
            let folder = work.join("sync").join(&stamp);
            let copy = folder.join(page_file_name(&m.tree, id));
            let sync_golden = folder.join("golden");
            let mut capture = vec![
                s("golden"),
                s("capture"),
                s("--project"),
                dir.clone(),
                s("--file"),
                plain(&work.join("golden-build").join("index.html")),
                s("--out"),
                plain(&sync_golden),
            ];
            capture.extend(browser_ports()?);
            out.report = Some("sync");
            out.sync = Some(stamp);
            vec![
                Step::CopySource {
                    src,
                    dest: copy.clone(),
                    folder,
                },
                Step::Tool {
                    args: vec![
                        s("split"),
                        s("--from"),
                        plain(&copy),
                        s("--project"),
                        dir.clone(),
                        s("--no-assets"),
                    ],
                    ok: Some(vec![0, 1]),
                    collect: Some(Collect::Conflicts),
                    after: After::SplitConflicts,
                },
                tool(vec![
                    s("build"),
                    s("--project"),
                    dir.clone(),
                    s("--out"),
                    golden_build.clone(),
                    s("--no-overrides"),
                ]),
                tool(capture),
                Step::Tool {
                    args: vec![
                        s("golden"),
                        s("compare"),
                        golden.clone(),
                        plain(&sync_golden),
                        s("--report"),
                        plain(&report.join("sync.html")),
                    ],
                    ok: Some(vec![0, 1]),
                    collect: Some(Collect::FailStates),
                    after: After::Code,
                },
            ]
        }
    };
    Ok(Plan {
        steps,
        ok_codes,
        outputs: out,
    })
}

/// A job: its facts, its log and its result.
#[derive(Debug)]
struct Job {
    id: String,
    project: String,
    kind: JobType,
    args: ObjectMap,
    status: JobStatus,
    started: String,
    finished: Option<String>,
    log: VecDeque<String>,
    lines: u64,
    result: Option<Json>,
    conflicts: Vec<String>,
    collected: Vec<String>,
}

impl Job {
    fn push(&mut self, text: &str, collect: Option<Collect>) {
        for l in text.split('\n') {
            let l = l.strip_suffix('\r').unwrap_or(l);
            self.log.push_back(l.to_owned());
            self.lines += 1;
            if let Some(c) = collect {
                if let Some(word) = collect_line(c, l) {
                    match c {
                        Collect::Conflicts => self.conflicts.push(word),
                        Collect::FailStates => self.collected.push(word),
                    }
                }
            }
        }
        while self.log.len() > MAX_LOG {
            self.log.pop_front();
        }
    }

    fn view(&self) -> Json {
        obj! {
            "jobId" => self.id.as_str(),
            "project" => self.project.as_str(),
            "type" => self.kind.as_str(),
            "args" => Json::Object(self.args.clone()),
            "status" => self.status.as_str(),
            "started" => self.started.as_str(),
            "finished" => self.finished.clone(),
            "lines" => self.lines,
            "log" => self.log.iter().cloned().collect::<Vec<String>>(),
            "result" => self.result.clone(),
        }
    }
}

type JobRef = Arc<Mutex<Job>>;

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// A state change of a job, for the event stream.
#[derive(Clone, Debug)]
pub struct JobEvent {
    /// Project ID.
    pub project: String,
    /// `{ jobId, type, status, started, finished }`.
    pub data: Json,
}

/// The job registry of the service: one running job per project, a bounded history.
pub struct Jobs {
    runner: Option<Arc<dyn ToolRunner>>,
    history: Mutex<Vec<JobRef>>,
    running: Mutex<HashMap<String, JobRef>>,
    closed: watch::Sender<bool>,
    tasks: Mutex<Vec<tokio::task::JoinHandle<()>>>,
    notify: Box<dyn Fn(JobEvent) + Send + Sync>,
}

impl fmt::Debug for Jobs {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Jobs")
            .field("runner", &self.runner)
            .finish_non_exhaustive()
    }
}

/// The exporters: jobs that produce a downloadable file, and the static route that serves it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Exporter {
    /// Job type.
    pub job: JobType,
    /// Key of the job result that holds the link (`share`, `kit`, `page`).
    pub link: &'static str,
    /// Title for a person.
    pub title: &'static str,
}

/// Every exporter of the service (`live-contract.md` 10.1 exporter seam).
pub const EXPORTERS: [Exporter; 3] = [
    Exporter {
        job: JobType::Export,
        link: "share",
        title: "Single HTML file",
    },
    Exporter {
        job: JobType::Kit,
        link: "kit",
        title: "One-shot kit",
    },
    Exporter {
        job: JobType::PublishPage,
        link: "page",
        title: "Exact page",
    },
];

impl Jobs {
    /// A registry with a runner (`None`: jobs answer "worker not available") and a callback for
    /// job state changes.
    pub fn new(
        runner: Option<Arc<dyn ToolRunner>>,
        notify: impl Fn(JobEvent) + Send + Sync + 'static,
    ) -> Self {
        Jobs {
            runner,
            history: Mutex::new(Vec::new()),
            running: Mutex::new(HashMap::new()),
            closed: watch::channel(false).0,
            tasks: Mutex::new(Vec::new()),
            notify: Box::new(notify),
        }
    }

    /// True when a runner is configured.
    pub fn has_runner(&self) -> bool {
        self.runner.is_some()
    }

    /// The runner of the tooling commands, when one is configured.
    pub fn runner(&self) -> Option<Arc<dyn ToolRunner>> {
        self.runner.clone()
    }

    /// The running job of a project, as `GET /jobs/<id>` gives it, or `null`.
    pub fn running(&self, project: &str) -> Json {
        lock(&self.running)
            .get(project)
            .map_or(Json::Null, |j| lock(j).view())
    }

    /// One job of a project, or `None`.
    pub fn get(&self, project: &str, job: &str) -> Option<Json> {
        lock(&self.history)
            .iter()
            .find(|j| {
                let j = lock(j);
                j.id == job && j.project == project
            })
            .map(|j| lock(j).view())
    }

    /// The newest job of a project in memory (running or ended), or `None`.
    pub fn latest(&self, project: &str) -> Option<Json> {
        let jobs = lock(&self.history);
        let mut best: Option<JobRef> = None;
        for j in jobs.iter() {
            let g = lock(j);
            if g.project != project {
                continue;
            }
            let newer = best.as_ref().is_none_or(|b| g.started >= lock(b).started);
            drop(g);
            if newer {
                best = Some(j.clone());
            }
        }
        best.map(|j| lock(&j).view())
    }

    /// The last job per type (`.turboux/jobs.json`), or `{}`.
    pub fn last(p: &Project) -> Json {
        match p.read_tree(
            ".turboux/jobs.json",
            turboux_core::validate::MAX_SERVICE_FILE,
        ) {
            Ok(Some(t @ Json::Object(_))) => t,
            _ => Json::Object(ObjectMap::new()),
        }
    }

    /// Starts a job. Order of the checks of the reference: stopping (503), a running job of the
    /// project (409), the plan, then a missing worker (503). Returns the new job view.
    pub fn start(
        self: &Arc<Self>,
        p: Arc<Project>,
        kind: JobType,
        given: ObjectMap,
        check: impl FnOnce() -> ApiResult<JobArgs>,
        actor: String,
    ) -> ApiResult<Json> {
        if *self.closed.borrow() {
            return Err(ApiError::Unavailable("The service is stopping".to_owned()));
        }
        let pid = p.id.as_str().to_owned();
        if let Some(j) = lock(&self.running).get(&pid) {
            let j = lock(j);
            return Err(ApiError::status(
                409,
                format!(
                    "Job {} ({}) is still running for this project",
                    j.id,
                    j.kind.as_str()
                ),
            ));
        }
        let args = check()?;
        let plan = plan(&p, &args)?;
        let runner = self.runner.clone();
        let runnable = plan.steps.iter().all(|s| match s {
            Step::Tool { args, .. } => runner
                .as_ref()
                .is_some_and(|r| r.handles(args.first().map_or("", String::as_str))),
            Step::CopySource { .. } => true,
        });
        if !runnable {
            return Err(ApiError::Unavailable(
                "worker not available: start the server with a worker to run jobs".to_owned(),
            ));
        }
        let uuid = uuid::Uuid::new_v4().simple().to_string();
        let job_id = format!("job-{}", uuid.get(..8).unwrap_or(&uuid));
        JobId::new(&job_id)?;
        let job = Arc::new(Mutex::new(Job {
            id: job_id.clone(),
            project: pid.clone(),
            kind,
            args: given.clone(),
            status: JobStatus::Running,
            started: now_iso(),
            finished: None,
            log: VecDeque::new(),
            lines: 0,
            result: None,
            conflicts: Vec::new(),
            collected: Vec::new(),
        }));
        {
            let mut running = lock(&self.running);
            if running.contains_key(&pid) {
                return Err(ApiError::status(
                    409,
                    "A job is still running for this project",
                ));
            }
            running.insert(pid.clone(), job.clone());
        }
        {
            let mut jobs = lock(&self.history);
            jobs.push(job.clone());
            while jobs.len() > MAX_JOBS {
                let Some(pos) = jobs
                    .iter()
                    .position(|j| lock(j).status != JobStatus::Running)
                else {
                    break;
                };
                jobs.remove(pos);
            }
        }
        let given_text = crate::tree::text(&Json::Object(given));
        let _ = p.store.append_journal(
            &actor,
            "job.start",
            &format!("{} {job_id} {given_text}", kind.as_str()),
        );
        let view = lock(&job).view();
        self.emit(&pid, &job);
        let me = self.clone();
        let task = tokio::spawn(async move {
            me.execute(p, job, plan, runner, actor).await;
        });
        let mut tasks = lock(&self.tasks);
        tasks.retain(|t| !t.is_finished());
        tasks.push(task);
        Ok(view)
    }

    fn emit(&self, project: &str, job: &JobRef) {
        let j = lock(job);
        let data = obj! {
            "jobId" => j.id.as_str(),
            "type" => j.kind.as_str(),
            "status" => j.status.as_str(),
            "started" => j.started.as_str(),
            "finished" => j.finished.clone(),
        };
        drop(j);
        (self.notify)(JobEvent {
            project: project.to_owned(),
            data,
        });
    }

    async fn run_step(
        &self,
        p: &Project,
        job: &JobRef,
        step: &Step,
        runner: Option<&Arc<dyn ToolRunner>>,
    ) -> i32 {
        match step {
            Step::CopySource { src, dest, folder } => {
                let (src, dest, folder) = (src.clone(), dest.clone(), folder.clone());
                let root = p.root().to_path_buf();
                let res = tokio::task::spawn_blocking(move || -> Result<String, String> {
                    let st = std::fs::metadata(&src).map_err(|e| e.to_string())?;
                    if !st.is_file() || st.len() > MAX_SOURCE {
                        return Err("source.path is not a file of 64 MiB or less".to_owned());
                    }
                    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
                    std::fs::copy(&src, &dest).map_err(|e| e.to_string())?;
                    let rel = dest
                        .strip_prefix(&root)
                        .map_or_else(|_| plain(&dest), |r| r.to_string_lossy().into_owned());
                    Ok(format!("copied {} bytes to {rel}", st.len()))
                })
                .await;
                match res {
                    Ok(Ok(line)) => {
                        lock(job).push(&line, None);
                        0
                    }
                    Ok(Err(e)) => {
                        lock(job).push(&format!("error: {e}"), None);
                        1
                    }
                    Err(_) => 1,
                }
            }
            Step::Tool { args, collect, .. } => {
                let shown: Vec<String> = args
                    .iter()
                    .map(|a| {
                        if a.chars().any(char::is_whitespace) {
                            crate::tree::text(&Json::from(a.as_str()))
                        } else {
                            a.clone()
                        }
                    })
                    .collect();
                lock(job).push(&format!("$ tux {}", shown.join(" ")), None);
                let Some(runner) = runner else { return -1 };
                let j = job.clone();
                let c = *collect;
                let sink = LogSink::new(move |line| lock(&j).push(line, c));
                runner.run(args, sink, self.closed.subscribe()).await
            }
        }
    }

    async fn execute(
        &self,
        p: Arc<Project>,
        job: JobRef,
        plan: Plan,
        runner: Option<Arc<dyn ToolRunner>>,
        actor: String,
    ) {
        let mut code = 0;
        let mut ok = true;
        let before = split_parts(&p);
        for step in &plan.steps {
            code = self.run_step(&p, &job, step, runner.as_ref()).await;
            let accepted = match step {
                Step::Tool { ok: Some(list), .. } => list.contains(&code),
                Step::Tool { ok: None, .. } => plan.ok_codes.contains(&code),
                Step::CopySource { .. } => code == 0,
            };
            ok = accepted;
            let mut stop = false;
            if ok {
                if let Step::Tool { after, .. } = step {
                    match after {
                        After::Code => {}
                        After::Verdict(file) => {
                            let started = lock(&job).started.clone();
                            if code != 0 && !fresh_since(file, &started) {
                                ok = false;
                            }
                        }
                        After::SplitConflicts => {
                            if code != 0 {
                                if lock(&job).conflicts.is_empty() {
                                    ok = false;
                                } else {
                                    stop = true;
                                }
                            }
                        }
                    }
                }
            }
            if !ok || *self.closed.borrow() || stop {
                break;
            }
        }
        let closed = *self.closed.borrow();
        let status = if !closed && ok {
            JobStatus::Done
        } else {
            JobStatus::Failed
        };
        let p2 = p.clone();
        let job2 = job.clone();
        let outputs = plan.outputs.clone();
        let result =
            tokio::task::spawn_blocking(move || job_result(&p2, &job2, &outputs, code, &before))
                .await;
        let finished = now_iso();
        {
            let mut j = lock(&job);
            match result {
                Ok(Ok(r)) => {
                    j.result = Some(r);
                    j.status = status;
                }
                Ok(Err(e)) => {
                    j.push(&format!("error: {e}"), None);
                    j.result = Some(obj! { "exitCode" => i64::from(code) });
                    j.status = JobStatus::Failed;
                }
                Err(_) => {
                    j.result = Some(obj! { "exitCode" => i64::from(code) });
                    j.status = JobStatus::Failed;
                }
            }
            j.finished = Some(finished);
        }
        let pid = p.id.as_str().to_owned();
        lock(&self.running).remove(&pid);
        let p3 = p.clone();
        let job3 = job.clone();
        let _ = tokio::task::spawn_blocking(move || record_last(&p3, &job3, &actor)).await;
        self.emit(&pid, &job);
    }

    /// Stops the service jobs: no new job starts, every running child is stopped, and the job
    /// tasks end (their result says "failed"). Waits for the tasks, at most `wait`.
    pub async fn shutdown(&self, wait: std::time::Duration) {
        let _ = self.closed.send(true);
        let tasks: Vec<_> = lock(&self.tasks).drain(..).collect();
        let all = futures_util::future::join_all(tasks);
        let _ = tokio::time::timeout(wait, all).await;
    }
}

fn fresh_since(file: &Path, started: &str) -> bool {
    std::fs::metadata(file)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .is_some_and(|d| {
            let iso =
                turboux_core::validate::iso_from_millis(u64::try_from(d.as_millis()).unwrap_or(0));
            iso.as_str() >= started
        })
}

/// sha256 of each split part, from the manifest: the changed modules of a sync.
fn split_parts(p: &Project) -> Vec<(String, Json)> {
    let Ok(Some(m)) = p.read_tree("project.json", turboux_core::validate::MAX_AUTHORED_FILE) else {
        return Vec::new();
    };
    m.get("split")
        .map(|s| arr_at(s, "parts"))
        .unwrap_or_default()
        .iter()
        .filter_map(|x| {
            str_at(x, "file")
                .map(|f| (f.to_owned(), x.get("sha256").cloned().unwrap_or(Json::Null)))
        })
        .collect()
}

#[allow(clippy::too_many_lines)]
fn job_result(
    p: &Project,
    job: &JobRef,
    out: &Outputs,
    code: i32,
    before: &[(String, Json)],
) -> ApiResult<Json> {
    let id = p.id.as_str();
    let base = format!("/live/{id}");
    let (kind, started) = {
        let j = lock(job);
        (j.kind, j.started.clone())
    };
    let mut r = obj! { "exitCode" => i64::from(code) };
    if let Some(name) = out.report {
        if p.exists(&format!(".turboux/report/{name}.html")) {
            set(&mut r, "report", format!("{base}/report/{name}.html"));
        }
    }
    if kind == JobType::Lint {
        let doc = p.read_tree(
            ".turboux/lint/findings.json",
            turboux_core::validate::MAX_TOOL_FILE,
        )?;
        let fresh = doc.as_ref().and_then(|d| d.get("date")).map(|d| match d {
            Json::String(s) => s.to_string(),
            other => crate::tree::text(other),
        });
        match (doc, fresh) {
            (Some(doc), Some(date)) if date >= started => {
                let f = arr_at(&doc, "findings");
                fn sev(x: &Json) -> Option<&str> {
                    if str_at(x, "status") == Some("exception") {
                        Some("info")
                    } else {
                        str_at(x, "severity")
                    }
                }
                let count = |want: &str| f.iter().filter(|x| sev(x) == Some(want)).count();
                let new = doc
                    .get("ratchet")
                    .filter(|r| crate::tree::truthy(Some(r)))
                    .map_or(Json::Null, |r| r.get("new").cloned().unwrap_or(Json::Null));
                set(
                    &mut r,
                    "findings",
                    obj! {
                        "total" => f.len(),
                        "error" => count("error"),
                        "warning" => count("warning"),
                        "info" => count("info"),
                        "exceptions" => f.iter().filter(|x| str_at(x, "status") == Some("exception")).count(),
                        "new" => new,
                    },
                );
            }
            _ => return Err(ApiError::bad("lint wrote no findings file")),
        }
    }
    if let Some(file) = &out.share {
        if let Some(st) = p.stamp(&format!(".turboux/share/{file}")) {
            set(&mut r, "share", format!("{base}/share/{file}"));
            set(&mut r, "bytes", st.len);
        }
    }
    if let Some(screen) = &out.screen {
        let latest = p
            .read_service(&format!("screens/{screen}/latest.json"))
            .ok()
            .flatten();
        set(&mut r, "screen", screen.as_str());
        set(
            &mut r,
            "revision",
            latest
                .and_then(|l| l.get("revision").cloned())
                .unwrap_or(Json::Null),
        );
    }
    if out.golden {
        if let Ok(Some(idx)) =
            p.read_tree("golden/index.json", turboux_core::validate::MAX_TOOL_FILE)
        {
            if let Some(summary) = idx.get("summary").filter(|v| crate::tree::truthy(Some(v))) {
                set(&mut r, "summary", summary.clone());
            }
        }
    }
    if let Some(api) = out.api {
        set(&mut r, "api", format!("/api/live/{id}/{api}"));
    }
    if out.index {
        if let Some(st) = p.stamp(".turboux/unreal-index.json") {
            set(
                &mut r,
                "index",
                obj! { "bytes" => st.len, "modified" => turboux_core::validate::iso_from_millis(st.millis()) },
            );
        }
    }
    if let Some(file) = &out.kit {
        if let Some(st) = p.stamp(&format!(".turboux/kit/{file}")) {
            set(&mut r, "kit", format!("{base}/kit/{file}"));
            set(&mut r, "bytes", st.len);
        }
    }
    if let Some(file) = &out.page {
        if let Some(bytes) = p.read_bytes(
            &format!(".turboux/page/{file}"),
            turboux_core::validate::MAX_SOURCE_PAGE,
        )? {
            use sha2::Digest;
            let digest = sha2::Sha256::digest(&bytes);
            let hex = crate::tree::hex(&digest);
            set(&mut r, "page", format!("{base}/page/{file}"));
            set(&mut r, "bytes", bytes.len());
            set(&mut r, "sha256", hex);
        }
    }
    if let Some(name) = &out.intake {
        let reports: Vec<String> = ["report.json", "report.md", "spec.md"]
            .iter()
            .filter(|f| p.exists(&format!("intake/{name}/{f}")))
            .map(|f| format!("{base}/report/intake/{name}/{f}"))
            .collect();
        set(&mut r, "reports", reports);
    }
    if let Some(c) = &out.concept {
        set(&mut r, "concept", c.as_str());
    }
    if let (Some(diff), Some(c)) = (&out.diff, &out.concept) {
        if diff.is_file() {
            set(&mut r, "diff", format!("{base}/concept/{c}/diff.json"));
        }
    }
    if let Some(records) = &out.records {
        set(&mut r, "records", records.clone());
    }
    if let Some(verify) = &out.verify {
        if fresh_since(verify, &started) {
            if let Ok(bytes) = std::fs::read(verify) {
                if let Ok(v) =
                    json::parse(&bytes, turboux_core::validate::MAX_TOOL_FILE, "verify.json")
                {
                    let field = |k: &str, d: Json| {
                        v.get(k)
                            .filter(|x| crate::tree::truthy(Some(x)))
                            .cloned()
                            .unwrap_or(d)
                    };
                    set(&mut r, "ok", v.get("ok") == Some(&Json::Bool(true)));
                    set(&mut r, "affected", arr_at(&v, "affected").len());
                    set(
                        &mut r,
                        "mismatches",
                        field("mismatches", Json::Array(Vec::new())),
                    );
                    set(
                        &mut r,
                        "regressions",
                        field("regressions", Json::Array(Vec::new())),
                    );
                    set(&mut r, "ab", field("ab", Json::Null));
                    set(&mut r, "regression", field("regression", Json::Null));
                }
            }
        }
    }
    if kind == JobType::Sync {
        let after = split_parts(p);
        let mut changed: Vec<String> = Vec::new();
        for (f, _) in before.iter().chain(after.iter()) {
            let a = before.iter().find(|(x, _)| x == f).map(|(_, h)| h);
            let b = after.iter().find(|(x, _)| x == f).map(|(_, h)| h);
            if a != b && !changed.contains(f) {
                changed.push(f.clone());
            }
        }
        changed.sort();
        let j = lock(job);
        let mut states = j.collected.clone();
        states.sort();
        states.dedup();
        let mut conflicts = j.conflicts.clone();
        conflicts.sort();
        conflicts.dedup();
        drop(j);
        set(&mut r, "sync", out.sync.clone());
        set(&mut r, "changedModules", changed);
        set(&mut r, "changedStates", states);
        set(&mut r, "conflicts", conflicts.clone());
        if !conflicts.is_empty() {
            if let Json::Object(m) = &mut r {
                m.remove("report");
            }
        }
    }
    Ok(r)
}

/// `.turboux/jobs.json` `last[type]` and the `job.end` journal line.
fn record_last(p: &Project, job: &JobRef, actor: &str) {
    let (kind, entry, summary) = {
        let j = lock(job);
        let exit = j
            .result
            .as_ref()
            .and_then(|r| r.get("exitCode"))
            .map_or_else(|| "undefined".to_owned(), crate::tree::text);
        (
            j.kind,
            obj! {
                "jobId" => j.id.as_str(),
                "status" => j.status.as_str(),
                "started" => j.started.as_str(),
                "finished" => j.finished.clone(),
                "result" => j.result.clone(),
            },
            format!(
                "{} {} {} (exit {exit})",
                j.kind.as_str(),
                j.id,
                j.status.as_str()
            ),
        )
    };
    let mut last = Jobs::last(p);
    set(&mut last, kind.as_str(), entry);
    let style = JsonStyle {
        layout: Layout::Indent(1),
        ascii: true,
        newline: false,
    };
    let text = json::to_string(&last, style);
    if let Ok(rel) = turboux_core::storage::ProjectPath::new(".turboux/jobs.json") {
        use turboux_core::storage::ProjectStore;
        if p.store
            .write_blob(
                &rel,
                text.as_bytes(),
                turboux_core::validate::MAX_SERVICE_FILE,
            )
            .is_ok()
        {
            let _ = p.store.append_journal(actor, "job.end", &summary);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_lines_split_without_a_shell() {
        assert_eq!(
            split_command(r#"node "C:/a b/tux.mjs" --x"#),
            vec!["node", "C:/a b/tux.mjs", "--x"]
        );
        assert_eq!(split_command("  node   tux.mjs "), vec!["node", "tux.mjs"]);
        assert_eq!(split_command(r#""" x"#), vec!["", "x"]);
        assert!(split_command("   ").is_empty());
    }

    #[test]
    fn collected_lines_follow_the_patterns() {
        assert_eq!(
            collect_line(Collect::FailStates, "FAIL shop.main  geometry"),
            Some("shop.main".to_owned())
        );
        assert_eq!(collect_line(Collect::FailStates, "FAIL  x"), None);
        assert_eq!(collect_line(Collect::FailStates, "ok   home.main"), None);
        assert_eq!(
            collect_line(
                Collect::Conflicts,
                "  conflict  modules/01_main.js  (changed)"
            ),
            Some("modules/01_main.js".to_owned())
        );
        assert_eq!(collect_line(Collect::Conflicts, "conflicts 2"), None);
    }

    #[test]
    fn page_names_are_plain() {
        let m = obj! { "source" => obj! { "path" => "C:/x/Mini_Page.html" } };
        assert_eq!(page_file_name(&m, "p"), "Mini_Page.html");
        let m = obj! { "source" => obj! { "file" => "../evil.html" } };
        assert_eq!(page_file_name(&m, "p"), "evil.html");
        let m = obj! { "source" => obj! { "file" => "page.php" } };
        assert_eq!(page_file_name(&m, "p"), "p.html");
        assert_eq!(plain(Path::new(r"\\?\C:\a\b")), r"C:\a\b");
    }
}
