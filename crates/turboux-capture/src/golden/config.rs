//! Project facts for the golden runner (`golden-config.mjs`): `project.json` when it exists,
//! then each flag replaces a value, so the runner works before the manifest exists.

use std::path::{Path, PathBuf};

use serde_json::Value;
use turboux_core::ids::StateId;
use turboux_core::model::flow::{SetupStep, StatesFile};
use turboux_core::model::Document;

use crate::cli::args::{parse_size, Flags};
use crate::error::{CaptureError, CaptureResult};

/// Largest `project.json` read here.
const MAX_MANIFEST: u64 = 16 << 20;

/// Default values when neither `project.json` nor a flag gives one. Generic values only.
pub mod defaults {
    /// Stage selector.
    pub const STAGE: &str = "body";
    /// Design size.
    pub const DESIGN: [u32; 2] = [1920, 1080];
    /// Ready expression.
    pub const READY: &str = "document.readyState === 'complete'";
    /// Harness clock.
    pub const CLOCK: &str = "2026-12-01T12:00:00Z";
    /// Harness seed.
    pub const SEED: f64 = 1.0;
    /// Settle time in ms.
    pub const SETTLE_MS: f64 = 400.0;
    /// Locale.
    pub const LOCALE: &str = "en-US";
    /// Time zone.
    pub const TIMEZONE: &str = "UTC";
}

/// The resolved configuration of one capture.
#[derive(Clone, Debug)]
pub struct CaptureConfig {
    /// Project folder (absolute), when one was given.
    pub project_dir: Option<PathBuf>,
    /// Project ID and title of the manifest.
    pub project: Option<(String, Option<String>)>,
    /// Stage selector.
    pub stage: String,
    /// Design size.
    pub design: [u32; 2],
    /// Start viewport (`None` = the design size, then fit).
    pub viewport: Option<[u32; 2]>,
    /// Ready expression.
    pub ready: String,
    /// State key expression.
    pub state_key: Option<String>,
    /// Harness clock (ISO date).
    pub clock: String,
    /// Harness seed.
    pub seed: f64,
    /// Browser locale.
    pub locale: String,
    /// Browser time zone.
    pub timezone: String,
    /// The states file.
    pub states_file: Option<PathBuf>,
    /// Grow or shrink the viewport until the stage is drawn at scale 1.
    pub fit: bool,
    /// Source page of the manifest (`source.file`).
    pub source_file: Option<String>,
    /// Most screenshots per state in the stabilization loop.
    pub max_shots: u32,
    /// Real wait between two screenshots, in ms.
    pub shot_delay_ms: u64,
    /// Load time limit, in ms.
    pub load_timeout_ms: u64,
}

impl Default for CaptureConfig {
    fn default() -> Self {
        CaptureConfig {
            project_dir: None,
            project: None,
            stage: defaults::STAGE.to_owned(),
            design: defaults::DESIGN,
            viewport: None,
            ready: defaults::READY.to_owned(),
            state_key: None,
            clock: defaults::CLOCK.to_owned(),
            seed: defaults::SEED,
            locale: defaults::LOCALE.to_owned(),
            timezone: defaults::TIMEZONE.to_owned(),
            states_file: None,
            fit: true,
            source_file: None,
            max_shots: 8,
            shot_delay_ms: 250,
            load_timeout_ms: 20_000,
        }
    }
}

/// Reads a JSON file with a size limit; `None` when it does not exist.
pub(crate) fn read_json_file(path: &Path, limit: u64) -> CaptureResult<Option<Value>> {
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(CaptureError::io("read", path, e)),
    };
    if meta.len() > limit {
        return Err(CaptureError::Limit(format!(
            "{} is larger than {} MB",
            path.display(),
            limit >> 20
        )));
    }
    let bytes = std::fs::read(path).map_err(|e| CaptureError::io("read", path, e))?;
    let v = serde_json::from_slice(&bytes)
        .map_err(|e| CaptureError::Invalid(format!("{}: {e}", path.display())))?;
    Ok(Some(v))
}

/// An absolute path for a path given on the command line.
pub fn absolute(cwd: &Path, p: &str) -> PathBuf {
    let joined = cwd.join(p);
    std::path::absolute(&joined).unwrap_or(joined)
}

fn str_of<'a>(v: &'a Value, path: &[&str]) -> Option<&'a str> {
    let mut cur = v;
    for k in path {
        cur = cur.get(*k)?;
    }
    cur.as_str().filter(|s| !s.is_empty())
}

fn dim(v: Option<&Value>) -> Option<u32> {
    let n = v?.as_f64()?;
    (n > 0.0 && n <= 32768.0).then(|| n.round() as u32)
}

/// True when `s` is a date that `Date.parse` reads: `YYYY-MM-DD`, an optional time
/// `THH:MM[:SS[.fff]]` and an optional zone `Z` or `+HH:MM`.
pub fn is_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    let digits =
        |r: std::ops::Range<usize>| b.get(r).is_some_and(|x| x.iter().all(u8::is_ascii_digit));
    if b.len() < 10
        || !digits(0..4)
        || b.get(4) != Some(&b'-')
        || !digits(5..7)
        || b.get(7) != Some(&b'-')
        || !digits(8..10)
    {
        return false;
    }
    let mut i = 10;
    if b.len() == i {
        return true;
    }
    if b.get(i) != Some(&b'T')
        || !digits(i + 1..i + 3)
        || b.get(i + 3) != Some(&b':')
        || !digits(i + 4..i + 6)
    {
        return false;
    }
    i += 6;
    if b.get(i) == Some(&b':') {
        if !digits(i + 1..i + 3) {
            return false;
        }
        i += 3;
        if b.get(i) == Some(&b'.') {
            i += 1;
            let start = i;
            while b.get(i).is_some_and(u8::is_ascii_digit) {
                i += 1;
            }
            if i == start {
                return false;
            }
        }
    }
    match b.get(i) {
        None => true,
        Some(b'Z') => i + 1 == b.len(),
        Some(b'+' | b'-') => {
            b.len() == i + 6
                && digits(i + 1..i + 3)
                && b.get(i + 3) == Some(&b':')
                && digits(i + 4..i + 6)
        }
        _ => false,
    }
}

/// Resolves the configuration (`resolveConfig`): defaults, then `project.json` of `--project`,
/// then the flags. Fails on a bad size, a bad clock or an unreadable manifest.
pub fn resolve_config(flags: &Flags, cwd: &Path) -> CaptureResult<CaptureConfig> {
    let mut cfg = CaptureConfig::default();
    let project_dir = flags.string("project").map(|p| absolute(cwd, p));
    let manifest = match &project_dir {
        Some(d) => read_json_file(&d.join("project.json"), MAX_MANIFEST)?,
        None => None,
    }
    .unwrap_or(Value::Null);
    if let Some(id) = str_of(&manifest, &["id"]) {
        cfg.project = Some((
            id.to_owned(),
            str_of(&manifest, &["title"]).map(str::to_owned),
        ));
    }
    if let Some(s) = str_of(&manifest, &["stage", "selector"]) {
        cfg.stage = s.to_owned();
    }
    let stage = manifest.get("stage");
    if let (Some(w), Some(h)) = (
        dim(stage.and_then(|s| s.get("designWidth"))),
        dim(stage.and_then(|s| s.get("designHeight"))),
    ) {
        cfg.design = [w, h];
    }
    let vp = manifest.get("viewport");
    if let Some(w) = dim(vp.and_then(|v| v.get("width"))) {
        let h = dim(vp.and_then(|v| v.get("height"))).unwrap_or(w);
        cfg.viewport = Some([w, h]);
    }
    if let Some(r) = str_of(&manifest, &["runtime", "ready"]) {
        cfg.ready = r.to_owned();
    }
    if let Some(k) = str_of(&manifest, &["runtime", "stateKey"]) {
        cfg.state_key = Some(k.to_owned());
    }
    if let Some(c) = str_of(&manifest, &["runtime", "clock"]) {
        cfg.clock = c.to_owned();
    }
    if let Some(s) = manifest
        .get("runtime")
        .and_then(|r| r.get("seed"))
        .and_then(Value::as_f64)
    {
        cfg.seed = s;
    }
    if let Some(f) = str_of(&manifest, &["source", "file"]) {
        cfg.source_file = Some(f.to_owned());
    }
    if let Some(d) = &project_dir {
        let name = manifest
            .get("states")
            .and_then(Value::as_str)
            .unwrap_or("states.json");
        cfg.states_file = Some(d.join(name));
    }
    cfg.project_dir = project_dir;
    // Flags win over the manifest.
    if let Some(s) = flags.string("stage") {
        cfg.stage = s.to_owned();
    }
    if let Some(v) = flags.present("design") {
        cfg.design = parse_size(&v).ok_or_else(|| {
            CaptureError::Invalid(format!("bad --design \"{v}\" (use 1920x1080)"))
        })?;
    }
    if let Some(v) = flags.present("viewport") {
        cfg.viewport = Some(
            parse_size(&v)
                .ok_or_else(|| CaptureError::Invalid(format!("bad --viewport \"{v}\"")))?,
        );
    }
    if let Some(s) = flags.string("ready") {
        cfg.ready = s.to_owned();
    }
    if let Some(s) = flags.string("state-key") {
        cfg.state_key = Some(s.to_owned());
    }
    if let Some(s) = flags.string("clock") {
        cfg.clock = s.to_owned();
    }
    if let Some(s) = flags.string("seed") {
        cfg.seed = s.trim().parse::<f64>().unwrap_or(f64::NAN);
    }
    if let Some(s) = flags.string("states") {
        cfg.states_file = Some(absolute(cwd, s));
    }
    if let Some(s) = flags.string("locale") {
        cfg.locale = s.to_owned();
    }
    if let Some(s) = flags.string("timezone") {
        cfg.timezone = s.to_owned();
    }
    cfg.fit = !flags.is_false("fit");
    if !is_iso_date(&cfg.clock) {
        return Err(CaptureError::Invalid(format!(
            "bad clock \"{}\"",
            cfg.clock
        )));
    }
    Ok(cfg)
}

/// One state after the defaults are applied (`normalizeStates`).
#[derive(Clone, Debug)]
pub struct State {
    /// State ID.
    pub id: String,
    /// State ID, checked.
    pub state_id: StateId,
    /// Title ("" when absent).
    pub title: String,
    /// Steps run before the setup.
    pub before: Vec<SetupStep>,
    /// Setup steps.
    pub setup: Vec<SetupStep>,
    /// Settle time in ms.
    pub settle_ms: f64,
    /// Expect condition.
    pub expect: Option<String>,
    /// Mask selectors.
    pub mask: Vec<String>,
    /// False: geometry only.
    pub pixel: bool,
    /// Per-channel tolerance.
    pub tolerance: f64,
    /// Pixels that may differ.
    pub max_pixels: f64,
    /// Screen of the state (states.json field).
    pub screen: Option<String>,
}

/// Reads and normalizes a states file. Fails when it is missing or not valid.
pub fn load_states(file: Option<&Path>) -> CaptureResult<Vec<State>> {
    let Some(file) = file else {
        return Err(CaptureError::Invalid(
            "states file not found: (none: give --project or --states)".to_owned(),
        ));
    };
    if !file.is_file() {
        return Err(CaptureError::Invalid(format!(
            "states file not found: {}",
            file.display()
        )));
    }
    let bytes = std::fs::read(file).map_err(|e| CaptureError::io("read", file, e))?;
    normalize_states(&bytes)
}

/// Normalizes the text of a states file.
pub fn normalize_states(bytes: &[u8]) -> CaptureResult<Vec<State>> {
    let doc = Document::<StatesFile>::load(bytes)
        .map_err(|e| CaptureError::Invalid(format!("states.json: {e}")))?
        .value;
    let d = doc.defaults.as_ref();
    let settle = d.and_then(|d| d.settle_ms).unwrap_or(defaults::SETTLE_MS);
    let before = d.and_then(|d| d.before.clone()).unwrap_or_default();
    let tol = d.and_then(|d| d.tolerance).unwrap_or(0.0);
    let maxp = d.and_then(|d| d.max_pixels).unwrap_or(0.0);
    Ok(doc
        .states
        .into_iter()
        .map(|s| State {
            id: s.id.as_str().to_owned(),
            state_id: s.id.clone(),
            title: s.title.unwrap_or_default(),
            before: s.before.unwrap_or_else(|| before.clone()),
            setup: s
                .setup
                .map(|l| l.steps().into_iter().cloned().collect())
                .unwrap_or_default(),
            settle_ms: s.settle_ms.unwrap_or(settle),
            expect: s.expect.filter(|e| !e.is_empty()),
            mask: s.mask.unwrap_or_default(),
            pixel: s.pixel != Some(false),
            tolerance: s.tolerance.unwrap_or(tol),
            max_pixels: s.max_pixels.unwrap_or(maxp),
            screen: s.screen.map(|x| x.as_str().to_owned()),
        })
        .collect())
}

/// The states named by `only` (IDs, or prefixes that end with `*`), in file order. Fails on an
/// unknown exact ID.
pub fn select_states(states: &[State], only: &[String]) -> CaptureResult<Vec<State>> {
    if only.is_empty() {
        return Ok(states.to_vec());
    }
    let hit = |id: &str| {
        only.iter().any(|o| match o.strip_suffix('*') {
            Some(prefix) => id.starts_with(prefix),
            None => o == id,
        })
    };
    let missing: Vec<&str> = only
        .iter()
        .filter(|o| !o.ends_with('*') && !states.iter().any(|s| &s.id == *o))
        .map(String::as_str)
        .collect();
    if !missing.is_empty() {
        return Err(CaptureError::Invalid(format!(
            "unknown state id(s): {}",
            missing.join(", ")
        )));
    }
    Ok(states.iter().filter(|s| hit(&s.id)).cloned().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates() {
        assert!(is_iso_date("2026-12-01T12:00:00Z"));
        assert!(is_iso_date("2026-12-01"));
        assert!(is_iso_date("2026-12-01T12:00:00.123+01:00"));
        assert!(!is_iso_date("never"));
        assert!(!is_iso_date("2026-12-01T12"));
    }

    #[test]
    fn states_defaults_before_and_selection() {
        let s = normalize_states(br#"{ "defaults": { "settleMs": 100, "before": ["a()"] }, "states": [
            { "id": "x.one", "setup": "go()" }, { "id": "x.two", "setup": ["b()", { "advance": 10 }], "before": [], "pixel": false, "mask": [".t"] }, { "id": "y", "setup": [] }] }"#).unwrap();
        assert_eq!(s[0].settle_ms, 100.0);
        assert_eq!(s[0].setup, vec![SetupStep::Expr("go()".to_owned())]);
        assert_eq!(s[0].before, vec![SetupStep::Expr("a()".to_owned())]);
        assert!(s[1].before.is_empty());
        assert!(!s[1].pixel);
        let sel = select_states(&s, &["x.*".to_owned()]).unwrap();
        assert_eq!(
            sel.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(),
            ["x.one", "x.two"]
        );
        assert!(select_states(&s, &["nope".to_owned()]).is_err());
        assert!(normalize_states(br#"{ "states": [{ "id": "a" }, { "id": "a" }] }"#).is_err());
        assert!(normalize_states(br#"{ "states": [{ "id": "bad id" }] }"#).is_err());
        assert!(
            normalize_states(br#"{ "states": [{ "id": "a", "setup": [{ "nope": 1 }] }] }"#)
                .is_err()
        );
    }
}
