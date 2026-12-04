//! The live service of `turboux-live`, mounted in the host.
//!
//! This module builds the `LiveState` of the host: the project folders (command line,
//! environment, else a copy of the demo project), the identity (the session key of the host),
//! the canvas store (the project records of the host `Store`), and the job runner (the tools
//! of the merged Rust crates in process, an optional worker for the browser jobs).
//! See `docs/rust-live-service.md`.

use crate::store::Store;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use turboux_live::jobs::{host_tools, ToolRunner, ToolSet, WorkerProcess};
use turboux_live::{CanvasStore, IdentityProvider, LiveConfig, LiveState, LocalKey, SavedProject};

/// Start options of the live service.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LiveOptions {
    /// Project folders from the command line (`--project`, repeatable), absolute.
    pub projects: Vec<PathBuf>,
    /// No demo project on a start with no project (`--no-demo`).
    pub no_demo: bool,
    /// Command line of the worker of the browser jobs (`--worker`, else `TURBOUX_WORKER`).
    pub worker: Option<String>,
}

/// Folder of the demo copy in the data root. The host store owns `<data>/projects/` (one
/// folder per saved project record), so the copy goes to its own folder.
pub const DEMO_FOLDER: &str = "live-projects";

/// The project folders of the environment: `TURBOUX_LIVE_PROJECTS`, else the older
/// `TURBOUI_LIVE_PROJECTS` (paths separated by `;`).
pub fn env_projects() -> Vec<PathBuf> {
    let raw = std::env::var("TURBOUX_LIVE_PROJECTS")
        .or_else(|_| std::env::var("TURBOUI_LIVE_PROJECTS"))
        .unwrap_or_default();
    raw.split(';')
        .filter(|s| !s.trim().is_empty())
        .map(|s| PathBuf::from(s.trim()))
        .collect()
}

fn copy_tree(src: &Path, dst: &Path, depth: usize) -> Result<(), String> {
    if depth > 16 {
        return Err("The demo project is too deep".into());
    }
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(src).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        let name = entry.file_name();
        // Service output of a development run stays out of the copy, as in the Node server.
        if kind.is_symlink() || name == ".turboux" {
            continue;
        }
        let to = dst.join(&name);
        if kind.is_dir() {
            copy_tree(&entry.path(), &to, depth + 1)?;
        } else if kind.is_file() {
            std::fs::copy(entry.path(), &to).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// The projects of a start: the command line folders, then the environment list. With neither
/// (and no `--no-demo`), a copy of `examples/live-demo` of the application folder in the data
/// root, made once: the service writes comments, overrides and job output into a project
/// folder, and the application folder can be read only.
pub fn start_projects(
    opts: &LiveOptions,
    app_root: &Path,
    data_root: &Path,
) -> Result<Vec<PathBuf>, String> {
    let mut list = opts.projects.clone();
    list.extend(env_projects());
    if !list.is_empty() || opts.no_demo {
        return Ok(list);
    }
    let source = app_root.join("examples").join("live-demo");
    if !source.join("project.json").is_file() {
        return Ok(list);
    }
    let copy = data_root.join(DEMO_FOLDER).join("live-demo");
    if !copy.join("project.json").is_file() {
        copy_tree(&source, &copy, 0)
            .map_err(|e| format!("The demo project could not be copied: {e}"))?;
    }
    Ok(vec![copy])
}

/// The saved canvas projects of the host store: the record of the live project ID in the
/// `projects` kind. A live ID that the store does not accept has no record.
#[derive(Debug)]
pub struct HostCanvasStore(pub Arc<Store>);

impl CanvasStore for HostCanvasStore {
    fn read(&self, project: &str) -> Result<Option<SavedProject>, String> {
        let record = match self.0.read("projects", project, None) {
            Ok(Some(r)) => r,
            Ok(None) => return Ok(None),
            Err(e) if e == "Invalid entity path" => return Ok(None),
            Err(e) => return Err(e),
        };
        let revision = record["revision"].as_u64().unwrap_or(0);
        let data = serde_json::from_value(record["data"].clone()).map_err(|e| e.to_string())?;
        Ok(Some(SavedProject { revision, data }))
    }
}

/// Builds the live service. `key` is the session key of the host: the live routes take the
/// same key (header `X-TurboUX-Key`, else `X-TurboUI-Key`). Fails on an unreadable project
/// manifest, a duplicate project ID, or a worker command line that is empty.
pub fn build(
    app_root: &Path,
    data_root: &Path,
    store: Arc<Store>,
    key: &str,
    opts: &LiveOptions,
) -> Result<LiveState, String> {
    let projects = start_projects(opts, app_root, data_root)?;
    let worker = opts
        .worker
        .clone()
        .or_else(|| std::env::var("TURBOUX_WORKER").ok())
        .filter(|w| !w.trim().is_empty());
    let fallback: Option<Arc<dyn ToolRunner>> = match worker {
        Some(line) => Some(Arc::new(WorkerProcess::from_command_line(
            &line,
            app_root.to_path_buf(),
        )?)),
        None => None,
    };
    // The page runtime of the application folder when it ships one, else the embedded copy.
    let runtime = Some(app_root.join("tux").join("runtime")).filter(|d| d.is_dir());
    let runner: Arc<dyn ToolRunner> = Arc::new(ToolSet::new(host_tools(runtime), fallback));
    LiveState::new(LiveConfig {
        projects,
        identity: Arc::new(LocalKey::new(key)) as Arc<dyn IdentityProvider>,
        runner: Some(runner),
        canvas_store: Some(Arc::new(HostCanvasStore(store)) as Arc<dyn CanvasStore>),
        tool_root: Some(app_root.to_path_buf()),
        limits: turboux_live::Limits::default(),
    })
}

/// Parses the start arguments of the host: `--project <dir>` (repeatable), `--host <name>`,
/// `--port <n>`, `--worker "<command line>"`, `--no-demo`; `--flag=value` also works. Returns
/// the live options, the host name and the port when given. Fails with a plain message.
pub fn parse_args(
    argv: &[String],
    cwd: &Path,
) -> Result<(LiveOptions, Option<String>, Option<u16>), String> {
    let mut opts = LiveOptions::default();
    let (mut host, mut port) = (None, None);
    let mut i = 0;
    while let Some(arg) = argv.get(i) {
        i += 1;
        if arg == "--no-demo" {
            opts.no_demo = true;
            continue;
        }
        let (flag, inline) = match arg.split_once('=') {
            Some((f, v)) => (f, Some(v.to_owned())),
            None => (arg.as_str(), None),
        };
        let value = match inline {
            Some(v) => v,
            None => {
                let v = argv
                    .get(i)
                    .cloned()
                    .ok_or_else(|| format!("{flag} needs a value"))?;
                i += 1;
                v
            }
        };
        match flag {
            "--project" => {
                let p = PathBuf::from(&value);
                opts.projects
                    .push(if p.is_absolute() { p } else { cwd.join(p) });
            }
            "--host" => host = Some(value),
            "--port" => {
                port = Some(
                    value
                        .parse()
                        .map_err(|_| "--port must be 0..65535".to_owned())?,
                )
            }
            "--worker" => opts.worker = Some(value),
            other => {
                return Err(format!(
                    "Unknown argument {other} (use --project, --host, --port, --worker, --no-demo)"
                ))
            }
        }
    }
    Ok((opts, host, port))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }
    #[test]
    fn arguments_follow_the_node_server() {
        let cwd = Path::new("/w");
        let (o, h, p) = parse_args(
            &s(&[
                "--project",
                "a",
                "--project=b",
                "--host",
                "pc.local",
                "--port",
                "0",
                "--no-demo",
            ]),
            cwd,
        )
        .unwrap();
        assert_eq!(o.projects, vec![cwd.join("a"), cwd.join("b")]);
        assert!(o.no_demo);
        assert_eq!((h.as_deref(), p), (Some("pc.local"), Some(0)));
        assert!(parse_args(&s(&["--port", "x"]), cwd)
            .unwrap_err()
            .contains("port"));
        assert!(parse_args(&s(&["--eval", "x"]), cwd)
            .unwrap_err()
            .contains("Unknown argument"));
        assert!(parse_args(&s(&["--project"]), cwd)
            .unwrap_err()
            .contains("needs a value"));
    }
    #[test]
    fn the_demo_is_copied_once_outside_the_store_folders() {
        let root = std::env::temp_dir().join(format!("turboux-host-demo-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let app = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let list = start_projects(&LiveOptions::default(), &app, &root).unwrap();
        assert_eq!(list, vec![root.join(DEMO_FOLDER).join("live-demo")]);
        assert!(list[0].join("project.json").is_file());
        assert!(!list[0].join(".turboux").exists());
        std::fs::write(list[0].join("marker.txt"), "kept").unwrap();
        start_projects(&LiveOptions::default(), &app, &root).unwrap();
        assert!(
            list[0].join("marker.txt").is_file(),
            "a second start keeps the copy"
        );
        let none = start_projects(
            &LiveOptions {
                no_demo: true,
                ..LiveOptions::default()
            },
            &app,
            &root,
        )
        .unwrap();
        assert!(none.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }
}
