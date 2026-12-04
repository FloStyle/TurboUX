//! Lint engine (`SPEC` section 11, `live-contract.md` 9.6). Generic: each rule is one [`Rule`],
//! and every project fact comes from `<project>/<rules>/*.json`. The engine loads the data, runs
//! the rules, applies the ratchet baseline (accepted finding keys, with an optional count) and
//! the decisions of the owner.
//!
//! Contract kept from the reference, so that a baseline or a decision file written by the
//! reference stays valid:
//! - a finding key is `<rule id>|<rule key>`;
//! - a finding is `new` when its key is not in the baseline, or when its count grew;
//! - a decision key is a finding key, or a group key `<rule>|<screen>`; the finding key wins;
//! - a finding with the decision `exception` is not an error and never fails the run.

use std::cell::{OnceCell, RefCell};
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::path::Path;

use turboux_core::json::{self, Json, JsonStyle};
use turboux_core::validate::MAX_TOOL_FILE;

use crate::assets::AssetIndex;
use crate::components::state_screen_map;
use crate::error::{LintError, LintResult};
use crate::golden::Golden;
use crate::idmap::{load_id_maps, IdMap};
use crate::js::{self, esc_html, JsObject, Obj};
use crate::project::{read_json, Project};
use crate::rules;

/// Severities, in count order.
pub const SEVERITIES: [&str; 3] = ["error", "warning", "info"];
/// Format marker of the baseline file.
pub const BASELINE_FORMAT: &str = "turboux-lint-baseline";
/// Decision values.
pub const DECISIONS: [&str; 3] = ["exception", "fix", "wontfix"];

/// One field of a finding, for the key order of the output.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Field {
    /// `severity`.
    Severity,
    /// `screen`.
    Screen,
    /// `state`.
    State,
    /// `element`.
    Element,
    /// `file`.
    File,
    /// `line`.
    Line,
    /// `count`.
    Count,
    /// `key`.
    Key,
    /// `message`.
    Message,
}

/// Ratchet status of a finding.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    /// Not in the baseline, or its count grew: fails the run.
    New,
    /// In the baseline.
    Accepted,
    /// The owner decided `exception`.
    Exception,
}

impl Status {
    /// The text of the status.
    pub fn as_str(self) -> &'static str {
        match self {
            Status::New => "new",
            Status::Accepted => "accepted",
            Status::Exception => "exception",
        }
    }
}

/// One finding. `key` is stable between runs.
#[derive(Clone, Debug, PartialEq)]
pub struct Finding {
    /// Rule ID (set by the engine).
    pub rule: String,
    /// `error`, `warning` or `info` (the engine refuses another value).
    pub severity: String,
    /// State of the finding.
    pub state: Option<String>,
    /// Screen of the finding.
    pub screen: Option<String>,
    /// Element ID, path or selector.
    pub element: Option<String>,
    /// Project file.
    pub file: Option<String>,
    /// Line in the file.
    pub line: Option<usize>,
    /// Count of a counted finding (the ratchet compares it).
    pub count: Option<usize>,
    /// Key (the engine adds the rule prefix).
    pub key: String,
    /// Message.
    pub message: String,
    /// Fields in the key order of the rule.
    pub layout: &'static [Field],
    /// Ratchet status.
    pub status: Option<Status>,
    /// Baseline count when the count grew.
    pub grew_from: Option<Json>,
    /// True when the engine set `screen` from the state (it is written after the status).
    pub screen_added: bool,
    /// The decision that applies.
    pub decision: Option<Json>,
}

impl Finding {
    /// A finding with a severity, a key, a message and a field order. Set the other fields
    /// after.
    pub fn new(severity: &str, key: String, message: String, layout: &'static [Field]) -> Finding {
        Finding {
            rule: String::new(),
            severity: severity.to_owned(),
            state: None,
            screen: None,
            element: None,
            file: None,
            line: None,
            count: None,
            key,
            message,
            layout,
            status: None,
            grew_from: None,
            screen_added: false,
            decision: None,
        }
    }

    /// The finding as written in `findings.json`.
    pub fn to_json(&self) -> Json {
        let mut o = Obj::new().with("rule", self.rule.as_str());
        let opt = |o: &mut Obj, k: &str, v: &Option<String>| {
            if let Some(v) = v {
                o.put(k, v.as_str());
            }
        };
        for f in self.layout {
            match f {
                Field::Severity => o.put("severity", self.severity.as_str()),
                Field::Screen if !self.screen_added => opt(&mut o, "screen", &self.screen),
                Field::Screen => {}
                Field::State => opt(&mut o, "state", &self.state),
                Field::Element => opt(&mut o, "element", &self.element),
                Field::File => opt(&mut o, "file", &self.file),
                Field::Line => {
                    if let Some(l) = self.line {
                        o.put("line", js::count(l));
                    }
                }
                Field::Count => {
                    if let Some(c) = self.count {
                        o.put("count", js::count(c));
                    }
                }
                Field::Key => o.put("key", self.key.as_str()),
                Field::Message => o.put("message", self.message.as_str()),
            }
        }
        if let Some(s) = self.status {
            o.put("status", s.as_str());
        }
        if let Some(g) = &self.grew_from {
            o.put("grewFrom", g.clone());
        }
        if self.screen_added {
            opt(&mut o, "screen", &self.screen);
        }
        if let Some(d) = &self.decision {
            o.put("decision", d.clone());
        }
        o.build()
    }

    /// `state || screen || file || ''` of the text outputs.
    pub fn where_text(&self) -> &str {
        [&self.state, &self.screen, &self.file]
            .into_iter()
            .flatten()
            .find(|s| !s.is_empty())
            .map_or("", String::as_str)
    }
}

/// Counts of a rule run, per severity.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Counts {
    /// Errors.
    pub error: usize,
    /// Warnings.
    pub warning: usize,
    /// Infos.
    pub info: usize,
    /// All.
    pub total: usize,
}

/// The summary of one rule.
#[derive(Clone, Debug)]
pub struct RuleSummary {
    /// Rule ID.
    pub id: String,
    /// One line description.
    pub describe: String,
    /// False when the project gives no data for the rule.
    pub configured: bool,
    /// Notes.
    pub notes: Vec<String>,
    /// Statistics, in the order the rule set them.
    pub stats: JsObject,
    /// True when the rule failed (its notes say why).
    pub crashed: bool,
    /// Counts per severity.
    pub counts: Counts,
}

impl RuleSummary {
    /// The summary as written in `findings.json`.
    pub fn to_json(&self) -> Json {
        let mut o = Obj::new()
            .with("id", self.id.as_str())
            .with("describe", self.describe.as_str())
            .with("configured", self.configured)
            .with("notes", js::str_list(&self.notes))
            .with("stats", self.stats.clone().into_json());
        if self.crashed {
            o.put("crashed", true);
        }
        o.put(
            "counts",
            Obj::new()
                .with("error", js::count(self.counts.error))
                .with("warning", js::count(self.counts.warning))
                .with("info", js::count(self.counts.info))
                .with("total", js::count(self.counts.total))
                .build(),
        );
        o.build()
    }
}

/// A lint rule.
pub trait Rule {
    /// Rule ID (`grid.block-on-grid`).
    fn id(&self) -> &'static str;
    /// One line description.
    fn describe(&self) -> &'static str;
    /// Runs the rule. An error is reported as `rule failed: <message>` and the rule gives no
    /// finding; the other rules still run.
    fn check(&self, ctx: &mut RuleCtx<'_, '_>) -> LintResult<Vec<Finding>>;
}

/// What the rules share: the project, the golden set and the lazily built facts.
#[derive(Debug)]
pub struct Context<'a> {
    /// The project.
    pub project: &'a Project,
    /// The golden set, when given.
    pub golden: Option<&'a Golden>,
    /// The ID maps in map order.
    pub id_maps: Vec<IdMap>,
    /// `provenance.json`, when it exists.
    pub provenance: Option<Json>,
    asset_index: OnceCell<Result<AssetIndex, String>>,
    state_screens: OnceCell<HashMap<String, Option<String>>>,
    rule_data: RefCell<HashMap<String, Option<Json>>>,
}

impl<'a> Context<'a> {
    /// Loads the facts that the reference loads up front: the ID maps and `provenance.json`.
    /// Fails on a map or a provenance file that is not valid JSON.
    pub fn new(project: &'a Project, golden: Option<&'a Golden>) -> LintResult<Self> {
        let id_maps = load_id_maps(&project.store, project.ids_dir())?;
        let provenance = read_json(
            &project.store,
            project.provenance_file(),
            turboux_core::validate::MAX_SERVICE_FILE,
        )?;
        Ok(Context {
            project,
            golden,
            id_maps,
            provenance,
            asset_index: OnceCell::new(),
            state_screens: OnceCell::new(),
            rule_data: RefCell::new(HashMap::new()),
        })
    }

    /// The asset index of the sources (`modules`, then `styles`), built on first use.
    pub fn asset_index(&self) -> LintResult<&AssetIndex> {
        self.asset_index
            .get_or_init(|| {
                AssetIndex::build(&self.project.store, &["modules", "styles"])
                    .map_err(|e| e.to_string())
            })
            .as_ref()
            .map_err(|e| LintError::data(e.clone()))
    }

    /// State ID to screen ID (`flow.json` screens, then `states.json`).
    pub fn state_screens(&self) -> &HashMap<String, Option<String>> {
        self.state_screens
            .get_or_init(|| state_screen_map(&self.project.store))
    }

    /// `<rules>/<name>.json`, read once.
    pub fn rule_data(&self, name: &str) -> LintResult<Option<Json>> {
        if let Some(v) = self.rule_data.borrow().get(name) {
            return Ok(v.clone());
        }
        let v = self.project.rule_data(name)?;
        self.rule_data
            .borrow_mut()
            .insert(name.to_owned(), v.clone());
        Ok(v)
    }
}

/// The context of one rule run: the shared facts and the report of the rule.
#[derive(Debug)]
pub struct RuleCtx<'c, 'a> {
    /// The shared facts.
    pub ctx: &'c Context<'a>,
    configured: bool,
    notes: Vec<String>,
    stats: JsObject,
}

impl<'a> std::ops::Deref for RuleCtx<'_, 'a> {
    type Target = Context<'a>;
    fn deref(&self) -> &Context<'a> {
        self.ctx
    }
}

impl RuleCtx<'_, '_> {
    /// Marks the rule "not configured" with the reason; returns no finding.
    pub fn not_configured(&mut self, reason: &str) -> Vec<Finding> {
        self.configured = false;
        self.notes.push(format!("not configured: {reason}"));
        Vec::new()
    }

    /// Adds a note.
    pub fn note(&mut self, text: impl Into<String>) {
        self.notes.push(text.into());
    }

    /// Sets a statistic (a later set of the same key keeps its place).
    pub fn stat(&mut self, key: &str, value: Json) {
        self.stats.set(key, value);
    }
}

/// The rules of the engine in run order (rule file names in name order).
pub fn all_rules() -> Vec<Box<dyn Rule>> {
    rules::all()
}

/// The rules to run: all, or the `only` list. Fails with `unknown rule(s): ...`.
pub fn select_rules(only: &[String]) -> LintResult<Vec<Box<dyn Rule>>> {
    let all = all_rules();
    let unknown: Vec<&str> = only
        .iter()
        .filter(|o| !all.iter().any(|r| r.id() == o.as_str()))
        .map(String::as_str)
        .collect();
    if !unknown.is_empty() {
        return Err(LintError::data(format!(
            "unknown rule(s): {}",
            unknown.join(", ")
        )));
    }
    Ok(all
        .into_iter()
        .filter(|r| only.is_empty() || only.iter().any(|o| o == r.id()))
        .collect())
}

/// Runs the rules. A rule error becomes a note; a finding with a bad severity stops the run
/// (the reference throws).
pub fn run_rules(
    rules: &[Box<dyn Rule>],
    ctx: &Context<'_>,
) -> LintResult<(Vec<Finding>, Vec<RuleSummary>)> {
    let mut findings = Vec::new();
    let mut summary = Vec::with_capacity(rules.len());
    for rule in rules {
        let mut rctx = RuleCtx {
            ctx,
            configured: true,
            notes: Vec::new(),
            stats: JsObject::new(),
        };
        let (out, crashed) = match rule.check(&mut rctx) {
            Ok(out) => (out, false),
            Err(e) => {
                rctx.notes.push(format!("rule failed: {e}"));
                (Vec::new(), true)
            }
        };
        let mut counts = Counts {
            total: out.len(),
            ..Counts::default()
        };
        for mut f in out {
            match f.severity.as_str() {
                "error" => counts.error += 1,
                "warning" => counts.warning += 1,
                "info" => counts.info += 1,
                other => {
                    return Err(LintError::Rule {
                        rule: rule.id().to_owned(),
                        message: format!("bad severity {other}"),
                    })
                }
            }
            if f.key.is_empty() {
                return Err(LintError::Rule {
                    rule: rule.id().to_owned(),
                    message: format!("finding without key: {}", f.message),
                });
            }
            rule.id().clone_into(&mut f.rule);
            f.key = format!("{}|{}", rule.id(), f.key);
            findings.push(f);
        }
        summary.push(RuleSummary {
            id: rule.id().to_owned(),
            describe: rule.describe().to_owned(),
            configured: rctx.configured,
            notes: rctx.notes,
            stats: rctx.stats,
            crashed,
            counts,
        });
    }
    Ok((findings, summary))
}

/// Loads a baseline file, or `None` when it does not exist. Fails when `format` is not
/// `turboux-lint-baseline`, and on bad JSON.
pub fn load_baseline(project: &Project, name: &str) -> LintResult<Option<Json>> {
    let Some(j) = read_json(&project.store, name, MAX_TOOL_FILE)? else {
        return Ok(None);
    };
    if j.get("format").and_then(Json::as_str) != Some(BASELINE_FORMAT) {
        return Err(LintError::data(format!(
            "{}: format must be \"{BASELINE_FORMAT}\"",
            project.display_path(name).display()
        )));
    }
    Ok(Some(j))
}

/// The baseline document of a run: `{ format, version, date, ...extra, keys }`, keys sorted.
pub fn make_baseline(
    findings: &[Finding],
    date: &str,
    project_id: Option<&str>,
) -> (Json, Vec<(String, Json)>) {
    let mut sorted: Vec<&Finding> = findings.iter().collect();
    sorted.sort_by(|a, b| js::cmp(&a.key, &b.key));
    let mut keys = JsObject::new();
    for f in sorted {
        keys.set(&f.key, f.count.map_or(Json::Null, js::count));
    }
    let entries = keys.into_entries();
    let mut o = Obj::new()
        .with("format", BASELINE_FORMAT)
        .with("version", 1u64)
        .with("date", date);
    if let Some(p) = project_id {
        o.put("project", p);
    }
    (o.build(), entries)
}

/// Result of the ratchet and the decisions.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Ratchet {
    /// New findings (after decisions).
    pub new_count: usize,
    /// Baseline keys not found any more, in baseline order.
    pub fixed: Vec<String>,
    /// Findings with the decision `exception`.
    pub exceptions: usize,
    /// Decision keys that no finding used, in file order.
    pub unused_decisions: Vec<String>,
}

/// Sets the status of each finding from the baseline and returns the fixed keys.
pub fn apply_ratchet(findings: &mut [Finding], baseline: Option<&Json>) -> Vec<String> {
    let keys = baseline
        .and_then(|b| b.get("keys"))
        .and_then(Json::as_object);
    let index: HashMap<&str, &Json> = keys
        .map(|k| k.iter().map(|(a, b)| (a.as_ref(), b)).collect())
        .unwrap_or_default();
    let mut seen: HashSet<&str> = HashSet::with_capacity(findings.len());
    for f in findings.iter_mut() {
        match index.get(f.key.as_str()) {
            None => f.status = Some(Status::New),
            Some(base) => {
                let grew = match (f.count, base) {
                    (Some(c), Json::Number(n)) => n.as_f64().is_some_and(|b| js::countf(c) > b),
                    _ => false,
                };
                if grew {
                    f.status = Some(Status::New);
                    f.grew_from = Some((*base).clone());
                } else {
                    f.status = Some(Status::Accepted);
                }
            }
        }
    }
    for f in findings.iter() {
        seen.insert(f.key.as_str());
    }
    let mut fixed: Vec<String> = keys
        .map(|k| {
            k.keys()
                .filter(|k| !seen.contains(k.as_ref()))
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();
    js::object_key_order(&mut fixed);
    fixed
}

/// Loads `<rules>/decisions.json`, or `None`. Fails like the reference: `"decisions" must be an
/// object`, `decision of "<key>" must be one of exception, fix, wontfix`.
pub fn load_decisions(project: &Project, name: &str) -> LintResult<Option<Json>> {
    let Some(j) = read_json(
        &project.store,
        name,
        turboux_core::validate::MAX_SERVICE_FILE,
    )?
    else {
        return Ok(None);
    };
    let file = project.display_path(name).display().to_string();
    let Some(d) = j.get("decisions").and_then(Json::as_object) else {
        return Err(LintError::data(format!(
            "{file}: \"decisions\" must be an object"
        )));
    };
    for (k, v) in d.iter() {
        let ok = v
            .get("decision")
            .and_then(Json::as_str)
            .is_some_and(|x| DECISIONS.contains(&x));
        if !ok {
            return Err(LintError::data(format!(
                "{file}: decision of \"{k}\" must be one of {}",
                DECISIONS.join(", ")
            )));
        }
    }
    Ok(Some(j))
}

/// Applies the decisions: sets `screen` from the state when the finding has none, attaches the
/// decision (finding key first, then `<rule>|<screen>`), and marks `exception`. Returns the
/// exception count and the unused decision keys.
pub fn apply_decisions(
    findings: &mut [Finding],
    doc: Option<&Json>,
    screen_of_state: &HashMap<String, Option<String>>,
) -> (usize, Vec<String>) {
    let d = doc
        .and_then(|j| j.get("decisions"))
        .and_then(Json::as_object);
    let index: HashMap<&str, &Json> = d
        .map(|m| m.iter().map(|(k, v)| (k.as_ref(), v)).collect())
        .unwrap_or_default();
    let mut used: HashSet<String> = HashSet::new();
    let mut exceptions = 0;
    for f in findings.iter_mut() {
        if f.screen.as_deref().is_none_or(str::is_empty) {
            if let Some(Some(sc)) = f
                .state
                .as_ref()
                .filter(|s| !s.is_empty())
                .and_then(|s| screen_of_state.get(s))
            {
                if !sc.is_empty() {
                    f.screen = Some(sc.clone());
                    f.screen_added = true;
                }
            }
        }
        let group = f
            .screen
            .as_ref()
            .filter(|s| !s.is_empty())
            .map(|s| format!("{}|{s}", f.rule));
        let k = if index.contains_key(f.key.as_str()) {
            Some(f.key.clone())
        } else {
            group.filter(|g| index.contains_key(g.as_str()))
        };
        let Some(k) = k else { continue };
        let Some(v) = index.get(k.as_str()) else {
            continue;
        };
        let decision = v.get("decision").cloned().unwrap_or(Json::Null);
        let is_exception = decision.as_str() == Some("exception");
        f.decision = Some(
            Obj::new()
                .with("key", k.as_str())
                .with("decision", decision)
                .with("owner", js::get(v, "owner").cloned().unwrap_or(Json::Null))
                .with(
                    "reason",
                    js::get(v, "reason")
                        .cloned()
                        .unwrap_or_else(|| Json::from("")),
                )
                .with("date", js::get(v, "date").cloned().unwrap_or(Json::Null))
                .build(),
        );
        used.insert(k);
        if is_exception {
            f.status = Some(Status::Exception);
            exceptions += 1;
        }
    }
    let mut unused: Vec<String> = d
        .map(|m| {
            m.keys()
                .filter(|k| !used.contains(k.as_ref()))
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();
    js::object_key_order(&mut unused);
    (exceptions, unused)
}

/// Exit code of a run: 1 when a finding is new; with `strict`, also for an error that is not an
/// exception.
pub fn exit_code(findings: &[Finding], strict: bool) -> u8 {
    let fail = if strict {
        findings.iter().any(|f| {
            f.status != Some(Status::Exception)
                && (f.severity == "error" || f.status == Some(Status::New))
        })
    } else {
        findings.iter().any(|f| f.status == Some(Status::New))
    };
    u8::from(fail)
}

/// Options of [`lint_project`].
#[derive(Clone, Debug)]
pub struct LintOptions<'p> {
    /// Project folder.
    pub project_dir: &'p Path,
    /// Golden folder.
    pub golden_dir: Option<&'p Path>,
    /// Rules to run (empty: all).
    pub only: Vec<String>,
    /// Baseline file name in the project (default `<rules>/lint-baseline.json`).
    pub baseline_file: Option<String>,
    /// Threads that read the geometry files (0: the machine parallelism, at most 8).
    pub threads: usize,
}

/// A complete lint run.
#[derive(Debug)]
pub struct LintRun {
    /// The project.
    pub project: Project,
    /// The golden set.
    pub golden: Option<Golden>,
    /// The findings, with status, screen and decision.
    pub findings: Vec<Finding>,
    /// One summary per rule.
    pub summary: Vec<RuleSummary>,
    /// The baseline document, when it exists.
    pub baseline: Option<Json>,
    /// Baseline file name in the project.
    pub baseline_file: String,
    /// Ratchet and decision result.
    pub ratchet: Ratchet,
    /// The decisions document, when it exists.
    pub decisions: Option<Json>,
}

/// Loads, runs the rules, applies the baseline and the decisions (`lintProject`).
///
/// Fails on a project or golden folder that cannot be opened, an unknown rule, an ID map or
/// provenance file that is not valid JSON, a bad baseline or decisions file, and a rule finding
/// with a bad severity.
pub fn lint_project(opts: &LintOptions<'_>) -> LintResult<LintRun> {
    let project = Project::open(opts.project_dir)?;
    let golden = match opts.golden_dir {
        Some(d) => Some(Golden::open(d)?),
        None => None,
    };
    let rules = select_rules(&opts.only)?;
    let threads = if opts.threads == 0 {
        std::thread::available_parallelism()
            .map_or(4, std::num::NonZeroUsize::get)
            .min(8)
    } else {
        opts.threads
    };
    let needs_index = rules
        .iter()
        .any(|r| matches!(r.id(), "asset.provenance" | "nav.single-tabs"));
    // The geometry files, the asset index and the ID maps are independent reads: they run
    // at the same time.
    let (index, ctx) = std::thread::scope(|scope| {
        let index = needs_index.then(|| {
            scope.spawn(|| {
                AssetIndex::build(&project.store, &["modules", "styles"]).map_err(|e| e.to_string())
            })
        });
        if let Some(g) = &golden {
            g.preload(threads);
        }
        let ctx = Context::new(&project, golden.as_ref());
        let index = index.map(|h| {
            h.join()
                .unwrap_or_else(|_| Err("the asset index thread failed".to_owned()))
        });
        (index, ctx)
    });
    let (mut findings, summary) = {
        let ctx = ctx?;
        if let Some(index) = index {
            let _ = ctx.asset_index.set(index);
        }
        run_rules(&rules, &ctx)?
    };
    let baseline_file = opts
        .baseline_file
        .clone()
        .unwrap_or_else(|| format!("{}/lint-baseline.json", project.rules_dir()));
    let baseline = load_baseline(&project, &baseline_file)?;
    let fixed = apply_ratchet(&mut findings, baseline.as_ref());
    let decisions = load_decisions(&project, &format!("{}/decisions.json", project.rules_dir()))?;
    let screens = state_screen_map(&project.store);
    let (exceptions, unused_decisions) =
        apply_decisions(&mut findings, decisions.as_ref(), &screens);
    let new_count = findings
        .iter()
        .filter(|f| f.status == Some(Status::New))
        .count();
    Ok(LintRun {
        project,
        golden,
        findings,
        summary,
        baseline,
        baseline_file,
        ratchet: Ratchet {
            new_count,
            fixed,
            exceptions,
            unused_decisions,
        },
        decisions,
    })
}

impl LintRun {
    /// Count of new findings of one rule.
    pub fn new_of(&self, rule: &str) -> usize {
        self.findings
            .iter()
            .filter(|f| f.rule == rule && f.status == Some(Status::New))
            .count()
    }

    /// The `findings.json` document of the reference.
    pub fn output(&self, date: &str) -> Json {
        let golden = self
            .golden
            .as_ref()
            .map_or(Json::Null, |g| Json::from(g.dir.display().to_string()));
        let decisions_revision = self
            .decisions
            .as_ref()
            .and_then(|d| js::get_some(d, "revision").cloned())
            .unwrap_or(Json::Null);
        Obj::new()
            .with("format", "turboux-lint")
            .with("version", 1u64)
            .with("date", date)
            .with("project", self.project.id())
            .with("golden", golden)
            .with(
                "summary",
                Json::Array(self.summary.iter().map(RuleSummary::to_json).collect()),
            )
            .with(
                "ratchet",
                Obj::new()
                    .with("new", js::count(self.ratchet.new_count))
                    .with("fixed", js::str_list(&self.ratchet.fixed))
                    .with("exceptions", js::count(self.ratchet.exceptions))
                    .with(
                        "unusedDecisions",
                        js::str_list(&self.ratchet.unused_decisions),
                    )
                    .build(),
            )
            .with("decisionsRevision", decisions_revision)
            .with(
                "findings",
                Json::Array(self.findings.iter().map(Finding::to_json).collect()),
            )
            .build()
    }

    /// The text of `findings.json` (one-space indent, ASCII, final line feed).
    pub fn output_text(&self, date: &str) -> String {
        json::to_string(&self.output(date), JsonStyle::CONTRACT)
    }

    /// The HTML report: one file, no network, every project string escaped.
    pub fn report(&self, date: &str) -> String {
        render_report(
            self.project.id(),
            self.project.title(),
            self.golden
                .as_ref()
                .map(|g| g.dir.display().to_string())
                .as_deref(),
            &self.summary,
            &self.findings,
            &self.ratchet,
            date,
        )
    }
}

/// `renderReport` of the reference: one HTML file with filters (rule, severity, status, text).
#[allow(clippy::too_many_lines)] // One template of the reference, kept in one place to compare.
pub fn render_report(
    project_id: &str,
    project_title: &str,
    golden: Option<&str>,
    summary: &[RuleSummary],
    findings: &[Finding],
    ratchet: &Ratchet,
    date: &str,
) -> String {
    let mut rows = Vec::with_capacity(findings.len());
    for f in findings {
        let status = f.status.map_or("", Status::as_str);
        let status_cell = if f.status == Some(Status::New) {
            "<b>new</b>".to_owned()
        } else {
            esc_html(if status.is_empty() {
                "accepted"
            } else {
                status
            })
        };
        let decision = f.decision.as_ref().map_or(String::new(), |d| {
            let kind = d.get("decision").map(js::string_of).unwrap_or_default();
            let reason = d.get("reason").filter(|r| js::truthy(r)).map(js::string_of);
            format!(
                " ({}{})",
                esc_html(&kind),
                reason.map_or(String::new(), |r| format!(": {}", esc_html(&r)))
            )
        });
        rows.push(format!(
            "<tr data-rule=\"{}\" data-sev=\"{}\" data-status=\"{}\"><td>{}</td><td class=\"sev {}\">{}</td><td>{status_cell}{decision}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
            esc_html(&f.rule),
            esc_html(&f.severity),
            status,
            esc_html(&f.rule),
            esc_html(&f.severity),
            esc_html(&f.severity),
            esc_html(f.where_text()),
            esc_html(f.element.as_deref().unwrap_or("")),
            esc_html(&f.message),
        ));
    }
    let mut sum = Vec::with_capacity(summary.len());
    for s in summary {
        let new = findings
            .iter()
            .filter(|f| f.rule == s.id && f.status == Some(Status::New))
            .count();
        let mut notes = String::new();
        for n in &s.notes {
            let _ = write!(notes, "<br><i>{}</i>", esc_html(n));
        }
        let stats = if s.stats.is_empty() {
            String::new()
        } else {
            format!(
                "<br><code>{}</code>",
                esc_html(&js::compact(&s.stats.clone().into_json()))
            )
        };
        sum.push(format!(
            "<tr><td><a href=\"#\" data-pick=\"{id}\">{id}</a></td><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{new}</td><td>{}{notes}{stats}</td></tr>",
            if s.configured { "yes" } else { "<b>no</b>" },
            s.counts.error,
            s.counts.warning,
            s.counts.info,
            esc_html(&s.describe),
            id = esc_html(&s.id),
        ));
    }
    let mut options = String::new();
    for s in summary {
        let _ = write!(options, "<option>{}</option>", esc_html(&s.id));
    }
    let fixed = if ratchet.fixed.is_empty() {
        String::new()
    } else {
        format!(
            "<h2>Baseline keys not found any more (fixed)</h2><ul>{}</ul>",
            ratchet.fixed.iter().fold(String::new(), |mut acc, k| {
                let _ = write!(acc, "<li><code>{}</code></li>", esc_html(k));
                acc
            })
        )
    };
    let title = if project_title.is_empty() {
        project_id
    } else {
        project_title
    };
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>tux lint {}</title>\n\
<style>body{{font:13px/1.4 system-ui,sans-serif;margin:16px;background:#fff;color:#111}}table{{border-collapse:collapse;width:100%;margin:8px 0}}td,th{{border:1px solid #ccc;padding:3px 6px;vertical-align:top;text-align:left}}th{{background:#eee}}.sev.error{{color:#b00;font-weight:600}}.sev.warning{{color:#a60}}.sev.info{{color:#06a}}code{{font-size:11px;word-break:break-all}}#f select,#f input{{margin-right:8px}}</style></head><body>\n\
<h1>tux lint: {}</h1>\n\
<p>Date {}. Golden {}. Findings {}, new {}, baseline keys fixed {}.</p>\n\
<h2>Rules</h2><table><tr><th>Rule</th><th>Configured</th><th>Errors</th><th>Warnings</th><th>Info</th><th>New</th><th>Notes and stats</th></tr>{}</table>\n\
<h2>Findings</h2><div id=\"f\">Rule <select id=\"fr\"><option value=\"\">all</option>{options}</select>\n\
Severity <select id=\"fs\"><option value=\"\">all</option><option>error</option><option>warning</option><option>info</option></select>\n\
Status <select id=\"ft\"><option value=\"\">all</option><option>new</option><option>accepted</option><option>exception</option></select> Text <input id=\"fx\" size=\"30\"> <span id=\"fn\"></span></div>\n\
<table id=\"t\"><tr><th>Rule</th><th>Severity</th><th>Status</th><th>Where</th><th>Element</th><th>Message</th></tr>{}</table>\n\
{fixed}\n\
<script>\n\
var q=function(i){{return document.getElementById(i)}};\n\
function apply(){{var r=q('fr').value,s=q('fs').value,t=q('ft').value,x=q('fx').value.toLowerCase(),n=0;\n\
document.querySelectorAll('#t tr[data-rule]').forEach(function(tr){{var ok=(!r||tr.dataset.rule===r)&&(!s||tr.dataset.sev===s)&&(!t||tr.dataset.status===t)&&(!x||tr.textContent.toLowerCase().indexOf(x)>=0);tr.style.display=ok?'':'none';if(ok)n++;}});q('fn').textContent=n+' shown';}}\n\
['fr','fs','ft'].forEach(function(i){{q(i).onchange=apply}});q('fx').oninput=apply;\n\
document.querySelectorAll('[data-pick]').forEach(function(a){{a.onclick=function(e){{e.preventDefault();q('fr').value=a.dataset.pick;apply();q('f').scrollIntoView();}}}});apply();\n\
</script></body></html>\n",
        esc_html(project_id),
        esc_html(title),
        esc_html(date),
        esc_html(golden.unwrap_or("-")),
        findings.len(),
        ratchet.new_count,
        ratchet.fixed.len(),
        sum.join("\n"),
        rows.join("\n"),
    )
}
