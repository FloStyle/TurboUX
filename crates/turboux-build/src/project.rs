//! The project manifest and the side files that the build reads (`tux/lib/project.mjs`).
//!
//! The manifest is read as a JavaScript value tree: the build copies parts of it (`stage`,
//! `runtime`, `viewport`) into the page config as they are, with their unknown keys and their
//! key order, and the checks keep the messages of the reference (`validateManifest`).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use turboux_core::storage::{resolve_under, ProjectPath};

use crate::error::{BuildError, BuildResult};
use crate::js::{self, JsValue};

/// Format marker of `project.json`.
pub const FORMAT: &str = "turboux-project";
/// Format version of `project.json`.
pub const FORMAT_VERSION: f64 = 2.0;
/// Largest project JSON file that the build reads.
pub const MAX_JSON: usize = turboux_core::validate::MAX_TOOL_FILE;

/// A loaded project.
#[derive(Clone, Debug)]
pub struct Project {
    /// The project folder as the caller named it, made absolute (for messages).
    pub dir: PathBuf,
    /// The project folder with links resolved: the root of every project path.
    pub root: PathBuf,
    /// `project.json` as a value tree.
    pub manifest: JsValue,
    /// Project ID.
    pub id: String,
    /// Shell file.
    pub shell: ProjectPath,
    /// Asset folders (plain names).
    pub asset_dirs: Vec<String>,
    /// Stage selector.
    pub stage_selector: String,
    /// Folders already checked by [`Project::path`]: folder -> (path, plain file names).
    folders: Arc<Mutex<HashMap<String, Option<FolderIndex>>>>,
}

/// A checked folder and the names of its entries (true: a link or a folder).
type FolderIndex = (PathBuf, HashMap<String, bool>);

/// Most entries of a folder that [`Project::path`] keeps in its index.
const MAX_INDEXED: usize = 100_000;

impl Project {
    /// The absolute path of a project file, through the audited path function of the core
    /// (no escape, no link out of the project).
    ///
    /// Each folder is checked once per loaded project: a file that its folder listing shows as
    /// a plain file (not a link) is joined to the checked folder with no further disk access.
    /// Any other name takes the full check of `resolve_under`.
    pub fn path(&self, rel: &ProjectPath) -> BuildResult<PathBuf> {
        if let Some((folder, name)) = rel.as_str().rsplit_once('/') {
            if let Ok(mut map) = self.folders.lock() {
                let entry = map
                    .entry(folder.to_owned())
                    .or_insert_with(|| self.index_folder(folder));
                if let Some((dir, names)) = entry {
                    if names.get(name) == Some(&false) {
                        return Ok(dir.join(name));
                    }
                }
            }
        }
        Ok(resolve_under(&self.root, rel)?)
    }

    fn index_folder(&self, folder: &str) -> Option<FolderIndex> {
        let dir = resolve_under(&self.root, &ProjectPath::new(folder).ok()?).ok()?;
        let mut names = HashMap::new();
        for e in std::fs::read_dir(&dir).ok()? {
            let e = e.ok()?;
            let ft = e.file_type().ok()?;
            if let Some(n) = e.file_name().to_str() {
                // false: a plain file; true: a link or a folder (full check).
                names.insert(n.to_owned(), !ft.is_file() || ft.is_symlink());
            }
            if names.len() > MAX_INDEXED {
                return None;
            }
        }
        Some((dir, names))
    }

    /// A file name of the manifest (`states`, `ids`, `provenance`, `rules`) or its default.
    /// Fails when the manifest gives a value that is not a project path.
    pub fn named(&self, key: &str, default: &str) -> BuildResult<ProjectPath> {
        let v = self.manifest.get(key);
        let name = if v.truthy() {
            v.as_str().ok_or_else(|| {
                BuildError::fail(format!("project.json {key} must be a file name"))
            })?
        } else {
            default
        };
        Ok(ProjectPath::new(name)?)
    }

    /// The single-file build patches (`build.single.patches`), checked by [`validate_manifest`].
    pub fn patches(&self) -> Vec<(String, String, f64)> {
        let p = and3(&self.manifest, "build", "single", "patches");
        p.as_array()
            .map(|list| {
                list.iter()
                    .map(|x| {
                        let find = x.get("find").as_str().unwrap_or("").to_owned();
                        let replace = x.get("replace").as_str().unwrap_or("").to_owned();
                        let count = x.get("count").finite().unwrap_or(1.0);
                        (find, replace, count)
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    /// `project.source.sha256` as it is in the manifest.
    pub fn source_sha256(&self) -> &JsValue {
        self.manifest.get("source").get("sha256")
    }
}

/// `a && a.b && a.b.c && a.b.c.d` of JavaScript, from `v`.
#[allow(clippy::many_single_char_names)] // Byte scanner: i, j, k are offsets, b, c bytes.
fn and3<'a>(v: &'a JsValue, a: &str, b: &str, c: &str) -> &'a JsValue {
    let x = v.get(a);
    if !x.truthy() {
        return x;
    }
    let y = x.get(b);
    if !y.truthy() {
        return y;
    }
    y.get(c)
}

fn non_empty_str(v: &JsValue) -> bool {
    matches!(v, JsValue::Str(s) if !s.is_empty())
}

/// Checks a manifest (`validateManifest`). Fails with every problem found, in the text of the
/// reference.
pub fn validate_manifest(m: &JsValue) -> BuildResult<()> {
    if !m.truthy() || !m.is_object_type() {
        return Err(BuildError::fail("project.json: not a JSON object"));
    }
    let mut errs: Vec<String> = Vec::new();
    let str_check = |v: &JsValue, k: &str, errs: &mut Vec<String>| {
        if !non_empty_str(v) {
            errs.push(format!("{k} must be a non-empty string"));
        }
    };
    if m.get("format").as_str() != Some(FORMAT) {
        errs.push(format!("format must be \"{FORMAT}\""));
    }
    if m.get("version") != &JsValue::Num(FORMAT_VERSION) {
        errs.push("version must be 2".to_owned());
    }
    str_check(m.get("id"), "id", &mut errs);
    str_check(m.get("title"), "title", &mut errs);
    if m.get("kind").as_str() != Some("legacy-html") {
        errs.push("kind must be one of legacy-html".to_owned());
    }
    let source = m.get("source");
    if !source.truthy() || !source.is_object_type() {
        errs.push("source must be an object".to_owned());
    } else {
        str_check(source.get("file"), "source.file", &mut errs);
        let sha = source.get("sha256");
        if sha.truthy() {
            let t = sha.to_js_string();
            let ok = t.len() == 64
                && t.bytes()
                    .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c));
            if !ok {
                errs.push("source.sha256 must be 64 hex characters".to_owned());
            }
        }
    }
    let stage = m.get("stage");
    if !stage.truthy() || !stage.is_object_type() {
        errs.push("stage must be an object".to_owned());
    } else {
        str_check(stage.get("selector"), "stage.selector", &mut errs);
    }
    str_check(m.get("shell"), "shell", &mut errs);
    let dirs_ok = m.get("assetDirs").as_array().is_some_and(|a| {
        a.iter().all(|d| {
            d.as_str().is_some_and(|s| {
                !s.is_empty()
                    && s.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b'-'))
                    && s != "."
                    && s != ".."
            })
        })
    });
    if !dirs_ok {
        errs.push("assetDirs must be an array of plain folder names".to_owned());
    }
    let runtime = m.get("runtime");
    if !runtime.truthy() || !runtime.is_object_type() {
        errs.push("runtime must be an object".to_owned());
    }
    let patches = and3(m, "build", "single", "patches");
    if !matches!(patches, JsValue::Undefined) {
        match patches.as_array() {
            None => errs.push("build.single.patches must be an array".to_owned()),
            Some(list) => {
                for (i, p) in list.iter().enumerate() {
                    if !p.truthy() || !non_empty_str(p.get("find")) {
                        errs.push(format!(
                            "build.single.patches[{i}].find must be a non-empty string"
                        ));
                    }
                    if !p.truthy() || p.get("replace").as_str().is_none() {
                        errs.push(format!(
                            "build.single.patches[{i}].replace must be a string"
                        ));
                    }
                    let count = p.get("count");
                    if p.truthy()
                        && !matches!(count, JsValue::Undefined)
                        && !count.finite().is_some_and(|c| c.fract() == 0.0 && c >= 0.0)
                    {
                        errs.push(format!(
                            "build.single.patches[{i}].count must be an integer >= 0"
                        ));
                    }
                }
            }
        }
    }
    if !errs.is_empty() {
        return Err(BuildError::fail(format!(
            "project.json is not valid:\n  - {}",
            errs.join("\n  - ")
        )));
    }
    Ok(())
}

/// Makes a path absolute against the current folder, without touching the disk.
pub fn absolute(p: &Path) -> PathBuf {
    if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir().map_or_else(|_| p.to_path_buf(), |c| c.join(p))
    }
}

/// Reads a file with a size limit: one open, the size of the open handle, one read.
pub fn read_limited(path: &Path, limit: u64) -> BuildResult<Vec<u8>> {
    use std::io::Read as _;
    let f = std::fs::File::open(path).map_err(|e| BuildError::io("read", path, e))?;
    let len = f
        .metadata()
        .map_err(|e| BuildError::io("read", path, e))?
        .len();
    if len > limit {
        return Err(BuildError::fail(format!(
            "{} is larger than {limit} bytes",
            path.display()
        )));
    }
    let mut buf = Vec::with_capacity(usize::try_from(len).unwrap_or(0));
    f.take(limit.saturating_add(1))
        .read_to_end(&mut buf)
        .map_err(|e| BuildError::io("read", path, e))?;
    if buf.len() as u64 > limit {
        return Err(BuildError::fail(format!(
            "{} is larger than {limit} bytes",
            path.display()
        )));
    }
    Ok(buf)
}

/// [`read_limited`], with `Ok(None)` when the file does not exist.
pub fn read_if_exists(path: &Path, limit: u64) -> BuildResult<Option<Vec<u8>>> {
    match read_limited(path, limit) {
        Ok(b) => Ok(Some(b)),
        Err(BuildError::Io { source, .. }) if source.kind() == std::io::ErrorKind::NotFound => {
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

/// Loads and checks `<dir>/project.json` (`loadProject`).
///
/// Fails when the file is absent (`no project.json in <dir>`), is not JSON
/// (`project.json: <reason>`), breaks a manifest rule, or names a shell or an asset folder that
/// is not a project path.
pub fn load_project(dir: &Path) -> BuildResult<Project> {
    let abs = absolute(dir);
    let file = abs.join("project.json");
    if !file.is_file() {
        return Err(BuildError::fail(format!(
            "no project.json in {}",
            abs.display()
        )));
    }
    let bytes = read_limited(&file, MAX_JSON as u64)?;
    let m = js::parse(&bytes, MAX_JSON, "project.json")?;
    validate_manifest(&m)?;
    let root = std::fs::canonicalize(&abs).map_err(|e| BuildError::io("read", &abs, e))?;
    let id = m.get("id").as_str().unwrap_or_default().to_owned();
    let shell = ProjectPath::new(m.get("shell").as_str().unwrap_or_default())?;
    let asset_dirs: Vec<String> = m
        .get("assetDirs")
        .as_array()
        .unwrap_or(&[])
        .iter()
        .filter_map(|d| d.as_str().map(str::to_owned))
        .collect();
    let stage_selector = m
        .get("stage")
        .get("selector")
        .as_str()
        .unwrap_or_default()
        .to_owned();
    Ok(Project {
        dir: abs,
        root,
        manifest: m,
        id,
        shell,
        asset_dirs,
        stage_selector,
        folders: Arc::default(),
    })
}

/// Reads a JSON file of the project with `JSON.parse` rules. `Ok(None)` when absent.
pub fn read_json_if(project: &Project, rel: &ProjectPath) -> BuildResult<Option<JsValue>> {
    let p = project.path(rel)?;
    if !p.exists() {
        return Ok(None);
    }
    let bytes = read_limited(&p, MAX_JSON as u64)?;
    Ok(Some(js::parse(&bytes, MAX_JSON, rel.as_str())?))
}

/// `readJson` of the build: the value, or `None` when the file is absent, unreadable or not
/// JSON.
pub fn read_json_soft(path: &Path) -> Option<JsValue> {
    let bytes = read_limited(path, MAX_JSON as u64).ok()?;
    js::parse(&bytes, MAX_JSON, "file").ok()
}

/// Side data of other owners (`loadSideData`).
#[derive(Clone, Debug, Default)]
pub struct SideData {
    /// The ID maps in the order of [`order_id_maps`].
    pub ids: Vec<JsValue>,
    /// `provenance.json`, `null` when absent.
    pub provenance: JsValue,
    /// `rules/grid.json`, `undefined` when absent.
    pub grid: JsValue,
}

/// Sorts text as JavaScript `Array.prototype.sort` does: by UTF-16 code units.
pub fn js_sort(v: &mut [String]) {
    v.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
}

/// The ID map files of a folder: the names that end with `.json`, sorted.
fn json_names(dir: &Path) -> BuildResult<Vec<String>> {
    let mut names = Vec::new();
    for e in std::fs::read_dir(dir).map_err(|e| BuildError::io("read", dir, e))? {
        let e = e.map_err(|e| BuildError::io("read", dir, e))?;
        if let Some(n) = e.file_name().to_str() {
            if Path::new(n).extension().is_some_and(|e| e == "json") && n.len() > 5 || n == ".json"
            {
                names.push(n.to_owned());
            }
        }
    }
    js_sort(&mut names);
    Ok(names)
}

/// The order facts of `flow.json` (`loadFlowOrder`): `None` when the file is absent, broken or
/// has a `screens` value that is not a list.
pub fn load_flow_order(project: &Project) -> Option<JsValue> {
    let f = read_json_soft(&project.root.join("flow.json"))?;
    if matches!(f, JsValue::Null | JsValue::Undefined) {
        return None;
    }
    let screens = f.get("screens");
    if screens.truthy() && screens.as_array().is_none() {
        return None;
    }
    let mut o = js::JsObject::new();
    o.push("screenOrder", f.get("screenOrder").clone());
    let ids: Vec<JsValue> = screens
        .as_array()
        .unwrap_or(&[])
        .iter()
        .map(|s| {
            let mut x = js::JsObject::new();
            x.push(
                "id",
                if s.truthy() {
                    s.get("id").clone()
                } else {
                    s.clone()
                },
            );
            JsValue::Obj(x)
        })
        .collect();
    o.push("screens", JsValue::Arr(ids));
    Some(JsValue::Obj(o))
}

/// One ID map entry for [`order_id_maps`].
#[derive(Clone, Debug)]
pub struct MapRow<T> {
    /// The value.
    pub value: T,
    /// Its file name.
    pub file: String,
    /// The screen of the map (any JSON value; only a string can match a screen ID).
    pub screen: JsValue,
    /// A shared map (file name starts with `_`).
    pub shared: bool,
}

/// Order of the ID maps (`orderIdMaps` of `tux/lib/id-map.mjs`). The first map that claims an
/// element wins, so a popup map must come before the map of the page under it.
///
/// With `flow.screenOrder`: the screens of `screenOrder`, then the other screens in flow order,
/// then maps of unknown screens, then the shared maps. Without it: screen maps by file name,
/// shared maps last. Ties keep the input order.
pub fn order_id_maps<T>(rows: Vec<MapRow<T>>, flow: Option<&JsValue>) -> Vec<T> {
    let order = flow
        .map(|f| f.get("screenOrder"))
        .and_then(JsValue::as_array)
        .filter(|a| !a.is_empty());
    let mut indexed: Vec<(usize, MapRow<T>)> = rows.into_iter().enumerate().collect();
    let by_name = |a: &MapRow<T>, b: &MapRow<T>| a.file.encode_utf16().cmp(b.file.encode_utf16());
    match order {
        None => indexed.sort_by(|(ia, a), (ib, b)| {
            a.shared
                .cmp(&b.shared)
                .then_with(|| by_name(a, b))
                .then_with(|| ia.cmp(ib))
        }),
        Some(order) => {
            let mut rank: Vec<String> = Vec::new();
            for id in order {
                if let Some(s) = id.as_str() {
                    if !rank.iter().any(|r| r == s) {
                        rank.push(s.to_owned());
                    }
                }
            }
            for s in flow
                .map(|f| f.get("screens"))
                .and_then(JsValue::as_array)
                .unwrap_or(&[])
            {
                if let Some(id) = s.get("id").as_str() {
                    if !rank.iter().any(|r| r == id) {
                        rank.push(id.to_owned());
                    }
                }
            }
            let key = |r: &MapRow<T>| -> u64 {
                if r.shared {
                    2_000_000_000
                } else {
                    r.screen
                        .as_str()
                        .and_then(|s| rank.iter().position(|x| x == s))
                        .map_or(1_000_000_000, |p| p as u64)
                }
            };
            indexed.sort_by(|(ia, a), (ib, b)| {
                key(a)
                    .cmp(&key(b))
                    .then_with(|| by_name(a, b))
                    .then_with(|| ia.cmp(ib))
            });
        }
    }
    indexed.into_iter().map(|(_, r)| r.value).collect()
}

/// Reads the side data (`loadSideData`). A missing file is normal; a broken ID map or
/// provenance or grid file fails the build, as in the reference.
pub fn load_side_data(project: &Project) -> BuildResult<SideData> {
    let ids_name = project.named("ids", "ids")?;
    let ids_dir = project.path(&ids_name)?;
    let mut ids = Vec::new();
    if ids_dir.is_dir() {
        let mut raw: Vec<MapRow<JsValue>> = Vec::new();
        for f in json_names(&ids_dir)? {
            let rel = ids_name.child(&f)?;
            let bytes = read_limited(&project.path(&rel)?, MAX_JSON as u64)?;
            let v = js::parse(&bytes, MAX_JSON, rel.as_str())?;
            let list = match v {
                JsValue::Arr(a) => a,
                other => vec![other],
            };
            for m in list {
                let screen = m.get("screen");
                let screen = if m.truthy() && screen.truthy() {
                    screen.clone()
                } else {
                    JsValue::Str(f.strip_suffix(".json").unwrap_or(&f).to_owned())
                };
                raw.push(MapRow {
                    value: m,
                    file: f.clone(),
                    screen,
                    shared: f.starts_with('_'),
                });
            }
        }
        let flow = load_flow_order(project);
        let has_order = flow
            .as_ref()
            .and_then(|f| f.get("screenOrder").as_array())
            .is_some_and(|a| !a.is_empty());
        if has_order {
            ids = order_id_maps(raw, flow.as_ref());
        } else {
            ids = raw.into_iter().map(|r| r.value).collect();
        }
    }
    let provenance = read_json_if(project, &project.named("provenance", "provenance.json")?)?
        .unwrap_or(JsValue::Null);
    let grid = read_json_if(
        project,
        &project.named("rules", "rules")?.child("grid.json")?,
    )?
    .unwrap_or(JsValue::Undefined);
    Ok(SideData {
        ids,
        provenance,
        grid,
    })
}

/// A new manifest with the generic defaults (`defaultManifest`).
pub fn default_manifest(id: &str, title: &str, stage: &str, split_at: &str) -> JsValue {
    let p =
        |s: &str| -> JsValue { js::parse(s.as_bytes(), 1 << 16, "default").unwrap_or_default() };
    let mut m = js::JsObject::new();
    m.push("format", FORMAT.into());
    m.push("version", FORMAT_VERSION.into());
    m.push("id", if id.is_empty() { "project" } else { id }.into());
    m.push(
        "title",
        if !title.is_empty() {
            title
        } else if !id.is_empty() {
            id
        } else {
            "project"
        }
        .into(),
    );
    m.push("kind", "legacy-html".into());
    let mut source = js::JsObject::new();
    source.push("file", JsValue::Undefined);
    source.push("sha256", JsValue::Undefined);
    source.push("splitAt", split_at.into());
    m.push("source", JsValue::Obj(source));
    m.push("viewport", p(r#"{"width":1920,"height":1080}"#));
    let mut st = js::JsObject::new();
    st.push("selector", stage.into());
    st.push("designWidth", 1920.0.into());
    st.push("designHeight", 1080.0.into());
    m.push("stage", JsValue::Obj(st));
    m.push("shell", "shell.html".into());
    m.push("assetDirs", p(r#"["img","fonts","video","vendor"]"#));
    m.push(
        "runtime",
        p(r#"{"ready":"document.readyState === 'complete'","stateKey":"location.hash","clock":"2026-01-01T12:00:00Z"}"#),
    );
    m.push("states", "states.json".into());
    m.push("ids", "ids".into());
    m.push("provenance", "provenance.json".into());
    m.push("rules", "rules".into());
    JsValue::Obj(m)
}
