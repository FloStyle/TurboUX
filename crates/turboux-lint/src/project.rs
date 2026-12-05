//! A project folder as the tools see it: the manifest, the names of its side folders, and the
//! reads that every tool shares. Every file access goes through [`FolderStore`] and
//! [`ProjectPath`], so a name from a project file can never leave the project folder.

use std::path::{Path, PathBuf};

use turboux_core::json::{self, Json};
use turboux_core::model::project::ProjectManifest;
use turboux_core::model::Document;
use turboux_core::storage::{EntryKind, FolderStore, ProjectPath, ProjectStore};
use turboux_core::validate::{MAX_AUTHORED_FILE, MAX_TOOL_FILE};
use turboux_core::CoreError;

use crate::error::{LintError, LintResult};

/// Deepest folder level that a walk enters. Deeper folders are left out.
pub const MAX_WALK_DEPTH: usize = 32;
/// Most files that one walk lists.
pub const MAX_WALK_FILES: usize = 200_000;
/// Largest source file (style, module) that a scan reads.
pub const MAX_SOURCE_FILE: usize = 64 * 1024 * 1024;
/// Largest rule data file.
pub const MAX_RULE_FILE: usize = MAX_AUTHORED_FILE;

/// A loaded project: the folder, its store and the checked manifest.
#[derive(Debug)]
pub struct Project {
    /// Absolute project folder as given (not canonical), for messages.
    pub dir: PathBuf,
    /// The store of the folder.
    pub store: FolderStore,
    /// The manifest (`project.json`), checked by `turboux-core`.
    pub manifest: ProjectManifest,
}

/// An absolute form of a path given on the command line (`path.resolve(cwd, p)`).
pub fn absolute(p: &Path) -> PathBuf {
    std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf())
}

impl Project {
    /// Opens a project folder and checks `project.json`.
    ///
    /// Fails when the folder or the manifest does not exist, when the manifest is not valid, or
    /// on a read error.
    pub fn open(dir: &Path) -> LintResult<Project> {
        let abs = absolute(dir);
        let store = FolderStore::open(&abs)
            .map_err(|_| LintError::data(format!("no project.json in {}", abs.display())))?;
        let bytes = read_bytes(&store, "project.json", MAX_AUTHORED_FILE)?
            .ok_or_else(|| LintError::data(format!("no project.json in {}", abs.display())))?;
        let doc = Document::<ProjectManifest>::load(&bytes)?;
        Ok(Project {
            dir: abs,
            store,
            manifest: doc.value,
        })
    }

    /// Project ID.
    pub fn id(&self) -> &str {
        self.manifest.id.as_str()
    }

    /// Project title, or the ID when the title is empty.
    pub fn title(&self) -> &str {
        if self.manifest.title.is_empty() {
            self.id()
        } else {
            &self.manifest.title
        }
    }

    /// Name of the rules folder (`project.rules || 'rules'`).
    pub fn rules_dir(&self) -> &str {
        non_empty(self.manifest.rules.as_deref()).unwrap_or("rules")
    }

    /// Name of the ID map folder (`project.ids || 'ids'`).
    pub fn ids_dir(&self) -> &str {
        non_empty(self.manifest.ids.as_deref()).unwrap_or("ids")
    }

    /// Name of the provenance file (`project.provenance || 'provenance.json'`).
    pub fn provenance_file(&self) -> &str {
        non_empty(self.manifest.provenance.as_deref()).unwrap_or("provenance.json")
    }

    /// The asset folders of the manifest.
    pub fn asset_dirs(&self) -> &[String] {
        &self.manifest.asset_dirs
    }

    /// `<rules>/<name>.json`, or `None` when it does not exist. A bad JSON text is an error.
    pub fn rule_data(&self, name: &str) -> LintResult<Option<Json>> {
        read_json(
            &self.store,
            &format!("{}/{name}.json", self.rules_dir()),
            MAX_RULE_FILE,
        )
    }

    /// The absolute path of a project-relative name, for messages (`path.join(dir, rel)`).
    pub fn display_path(&self, rel: &str) -> PathBuf {
        let mut p = self.dir.clone();
        for part in rel.split('/') {
            p.push(part);
        }
        p
    }
}

fn non_empty(s: Option<&str>) -> Option<&str> {
    s.filter(|v| !v.is_empty())
}

/// A checked project-relative name.
pub fn rel(name: &str) -> LintResult<ProjectPath> {
    Ok(ProjectPath::new(name)?)
}

/// Reads a project file, or `None` when it does not exist. Fails above `limit` bytes, for a name
/// that the path rules refuse, and on a read error.
pub fn read_bytes(store: &FolderStore, name: &str, limit: usize) -> LintResult<Option<Vec<u8>>> {
    let p = rel(name)?;
    Ok(store.read(&p, limit)?)
}

/// Reads and parses a JSON file, or `None` when it does not exist. Bad JSON and a duplicate key
/// are errors.
pub fn read_json(store: &FolderStore, name: &str, limit: usize) -> LintResult<Option<Json>> {
    match read_bytes(store, name, limit)? {
        None => Ok(None),
        Some(bytes) => Ok(Some(json::parse(&bytes, limit, name)?)),
    }
}

/// Reads a JSON file and gives `None` on any problem (`try { JSON.parse(...) } catch { null }`).
pub fn read_json_lenient(store: &FolderStore, name: &str, limit: usize) -> Option<Json> {
    read_json(store, name, limit).ok().flatten()
}

/// True when the name exists in the project (file or folder), with the normalization of
/// `path.join(dir, name)`: `/` and `\` separate parts, empty and `.` parts drop, `..` goes up. A
/// name that leaves the project or that the path rules refuse does not exist.
pub fn exists(store: &FolderStore, name: &str) -> bool {
    let mut parts: Vec<&str> = Vec::new();
    for part in name.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => {
                if parts.pop().is_none() {
                    return false;
                }
            }
            p => parts.push(p),
        }
    }
    if parts.is_empty() {
        return true;
    }
    ProjectPath::new(&parts.join("/"))
        .and_then(|p| store.resolve(&p))
        .is_ok_and(|p| p.exists())
}

/// The files under the given folders, depth first, each folder in name order, as
/// project-relative names (`listFiles` of the reference). `keep` filters by file name. A missing
/// folder is skipped. Links, temporary files and names that the path rules refuse are left out.
pub fn walk_files(
    store: &FolderStore,
    folders: &[String],
    keep: &dyn Fn(&str) -> bool,
) -> LintResult<Vec<String>> {
    let mut out = Vec::new();
    for folder in folders {
        let p = rel(folder)?;
        let path = store.resolve(&p)?;
        if !path.exists() {
            continue;
        }
        if !path.is_dir() {
            return Err(LintError::data(format!("{folder} is not a folder")));
        }
        walk(store, &p, 0, keep, &mut out)?;
    }
    Ok(out)
}

fn walk(
    store: &FolderStore,
    dir: &ProjectPath,
    depth: usize,
    keep: &dyn Fn(&str) -> bool,
    out: &mut Vec<String>,
) -> LintResult<()> {
    if depth > MAX_WALK_DEPTH {
        return Ok(());
    }
    for entry in store.list(Some(dir))? {
        let child = dir.child(&entry.name)?;
        match entry.kind {
            EntryKind::Dir => walk(store, &child, depth + 1, keep, out)?,
            EntryKind::File => {
                if keep(&entry.name) {
                    if out.len() >= MAX_WALK_FILES {
                        return Err(LintError::Core(CoreError::TooLarge {
                            what: "file list".to_owned(),
                            limit: MAX_WALK_FILES as u64,
                            unit: "entries",
                        }));
                    }
                    out.push(child.as_str().to_owned());
                }
            }
        }
    }
    Ok(())
}

/// The direct entries of one folder in name order (`readdirSync(dir).sort()`), with their kind.
/// A missing folder gives an empty list.
pub fn list_dir(store: &FolderStore, folder: &str) -> LintResult<Vec<(String, bool)>> {
    let p = rel(folder)?;
    Ok(store
        .list(Some(&p))?
        .into_iter()
        .map(|e| (e.name, e.kind == EntryKind::Dir))
        .collect())
}

/// Writes a text file of the project atomically (no revision, no journal: `writeFileSync` of the
/// reference for tool outputs).
pub fn write_text(store: &FolderStore, name: &str, text: &str) -> LintResult<()> {
    let p = rel(name)?;
    store.write_blob(&p, text.as_bytes(), MAX_TOOL_FILE)?;
    Ok(())
}

/// Writes a file outside the project (a path from the command line), creating its folder.
pub fn write_outside(path: &Path, text: &str) -> LintResult<()> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| LintError::io("create folder", parent, e))?;
        }
    }
    std::fs::write(path, text).map_err(|e| LintError::io("write", path, e))
}
