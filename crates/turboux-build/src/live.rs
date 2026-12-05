//! The live page of a project for the server (`playPage` of `server/live-static.js`).
//!
//! The server serves the cached build `PROJ/.turboux/build/dev/index.html` and rebuilds it when
//! a source file of the build changed. [`build_signature`] names the inputs; the cache keeps the
//! signature of the build next to the page. The page has a `service` base and no per-request
//! data: the overrides are left out (the page reads them from the service), so an override
//! write does not change the page and is not an input of the signature.

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use turboux_core::storage::ProjectPath;

use crate::build::{build_html, BuildInfo, BuildOptions, Mode};
use crate::error::{BuildError, BuildResult};
use crate::project::{load_project, read_limited, Project};
use crate::runtime::Runtime;

/// The cache folder of the live page, under the project.
pub const CACHE_DIR: &str = ".turboux/build/dev";
/// The page file in the cache folder.
pub const PAGE_FILE: &str = "index.html";
/// The signature file in the cache folder.
pub const SIGNATURE_FILE: &str = "signature.txt";
/// Folder depth that the signature walks under a source folder.
const MAX_SIGNATURE_DEPTH: usize = 4;
/// Entries that the signature reads, at most.
const MAX_SIGNATURE_ENTRIES: usize = 100_000;

fn stat_entry(root: &Path, rel: &str, parts: &mut Vec<String>) {
    let mut p = root.to_path_buf();
    for seg in rel.split('/') {
        p.push(seg);
    }
    match std::fs::metadata(&p) {
        Ok(m) => {
            let ms = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0.0, |d| d.as_secs_f64() * 1000.0);
            parts.push(format!("{rel}:{}:{ms}", m.len()));
        }
        Err(_) => parts.push(format!("{rel}:-")),
    }
}

fn stat_dir(root: &Path, rel: &str, depth: usize, parts: &mut Vec<String>) {
    let mut p = root.to_path_buf();
    for seg in rel.split('/') {
        p.push(seg);
    }
    let Ok(rd) = std::fs::read_dir(&p) else {
        return;
    };
    let mut names: Vec<String> = rd
        .filter_map(Result::ok)
        .filter_map(|e| e.file_name().to_str().map(str::to_owned))
        .collect();
    names.sort();
    for n in names {
        if parts.len() > MAX_SIGNATURE_ENTRIES {
            return;
        }
        let child = format!("{rel}/{n}");
        let mut cp = p.clone();
        cp.push(&n);
        // symlink_metadata: a link is an entry, never a folder to walk into.
        match std::fs::symlink_metadata(&cp) {
            Ok(m) if m.is_dir() => {
                if depth < MAX_SIGNATURE_DEPTH {
                    stat_dir(root, &child, depth + 1, parts);
                }
            }
            _ => stat_entry(root, &child, parts),
        }
    }
}

/// The signature of the inputs of the live page (`signature` of `server/live-static.js`): size
/// and modification time of each source file of the build, the runtime scripts and the tool
/// version. Equal signatures mean that a cached page is current.
///
/// Inputs: `project.json`, the shell, states, `flow.json`, provenance, `rules/grid.json` (or the
/// rules folder of the manifest), `golden/index.json`, `tokens/tokens.json`,
/// `components/components.json`, and the folders `styles`, `modules`, `embedded`, the ID maps and
/// `components/templates`. Difference from the reference: `overrides.json` is not an input (the
/// live page leaves the overrides out), and the runtime is named by the digest of its texts.
pub fn build_signature(project: &Project, runtime: &Runtime) -> String {
    let root = &project.root;
    let name = |key: &str, default: &str| -> String {
        project
            .named(key, default)
            .map_or_else(|_| default.to_owned(), |p| p.as_str().to_owned())
    };
    let mut parts: Vec<String> = Vec::with_capacity(64);
    let rules = name("rules", "rules");
    for f in [
        "project.json".to_owned(),
        project.shell.as_str().to_owned(),
        name("states", "states.json"),
        "flow.json".to_owned(),
        name("provenance", "provenance.json"),
        format!("{rules}/grid.json"),
        "golden/index.json".to_owned(),
        "tokens/tokens.json".to_owned(),
        "components/components.json".to_owned(),
    ] {
        stat_entry(root, &f, &mut parts);
    }
    for d in [
        "styles".to_owned(),
        "modules".to_owned(),
        "embedded".to_owned(),
        name("ids", "ids"),
        "components/templates".to_owned(),
    ] {
        stat_dir(root, &d, 0, &mut parts);
    }
    parts.push(format!("runtime:{}", runtime.digest));
    parts.push(format!("tool:{}", crate::build::tool_name()));
    parts.join("|")
}

/// A live page ready to serve.
#[derive(Clone, Debug)]
pub struct LivePage {
    /// The page file in the cache folder.
    pub file: PathBuf,
    /// The signature of the build.
    pub signature: String,
    /// True when this call built the page; false when the cache was current.
    pub built: bool,
    /// Build facts (present when `built`).
    pub info: Option<BuildInfo>,
}

fn write_atomic(path: &Path, bytes: &[u8]) -> BuildResult<()> {
    let dir = path
        .parent()
        .ok_or_else(|| BuildError::fail("cache file has no folder"))?;
    std::fs::create_dir_all(dir).map_err(|e| BuildError::io("write", dir, e))?;
    let tmp = path.with_extension(format!("part-{}", std::process::id()));
    std::fs::write(&tmp, bytes).map_err(|e| BuildError::io("write", &tmp, e))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        BuildError::io("write", path, e)
    })
}

/// The live page of a project: the cached page when its signature is current, else a new dev
/// build with `service_base` (`/api/live/<id>`) written to the cache folder.
///
/// The page and then its signature are written atomically; a crash between the two leaves an
/// old signature, so the next call builds again. Fails when the project cannot be loaded or
/// built, or the cache cannot be written. Blocking: call it from a blocking task.
pub fn live_page(
    project_dir: &Path,
    service_base: &str,
    runtime: &Runtime,
) -> BuildResult<LivePage> {
    let project = load_project(project_dir)?;
    let signature = build_signature(&project, runtime);
    let file = project.path(&ProjectPath::new(&format!("{CACHE_DIR}/{PAGE_FILE}"))?)?;
    let sig_file = project.path(&ProjectPath::new(&format!("{CACHE_DIR}/{SIGNATURE_FILE}"))?)?;
    if file.is_file() {
        if let Ok(old) = read_limited(&sig_file, 1 << 24) {
            if old == signature.as_bytes() {
                return Ok(LivePage {
                    file,
                    signature,
                    built: false,
                    info: None,
                });
            }
        }
    }
    let mut opts = BuildOptions::new(Mode::Dev, runtime);
    opts.service = Some(service_base.to_owned());
    let built = build_html(&project, &opts)?;
    write_atomic(&file, &built.html)?;
    write_atomic(&sig_file, signature.as_bytes())?;
    Ok(LivePage {
        file,
        signature,
        built: true,
        info: Some(built.info),
    })
}
