//! The project folder and the shared facts of the tools: manifest, ID maps, golden set,
//! visibility, asset index and provenance (`project.mjs`, `id-map.mjs`, `geom-util.mjs`,
//! `asset-index.mjs` of the reference).
//!
//! Every read of a project file goes through [`turboux_core::storage::FolderStore`] with a
//! size limit. A golden folder named on the command line is opened as a store of its own
//! (read only).

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::rc::Rc;

use turboux_core::json::Json;
use turboux_core::model::capture::{GeomElement, Geometry, GoldenIndex};
use turboux_core::model::flow::{Flow, IdElement, IdMapFile};
use turboux_core::model::project::ProjectManifest;
use turboux_core::model::Document;
use turboux_core::storage::{EntryKind, FolderStore, ProjectPath, ProjectStore};
use turboux_core::validate::{MAX_AUTHORED_FILE, MAX_TOOL_FILE};

use crate::js::{static_re, try_re};
use crate::jsonv;
use crate::{Error, Result};

/// Largest source file (style, module, template) that a scan reads: 64 MiB.
pub const MAX_SOURCE_FILE: usize = 64 * 1024 * 1024;
/// Largest golden picture that a tool copies or decodes: 64 MiB.
pub const MAX_PICTURE: usize = 64 * 1024 * 1024;
/// Most entries of one folder listing that a tool reads.
pub const MAX_LIST: usize = 100_000;

// ---------------------------------------------------------------------------------------------
// Folder access

/// Reads a project-relative file of a store, or `None` when it does not exist.
pub fn read_rel(store: &FolderStore, rel: &str, limit: usize) -> Result<Option<Vec<u8>>> {
    let path = ProjectPath::new(rel)?;
    Ok(store.read(&path, limit)?)
}

/// Reads and parses a project-relative JSON file, or `None` when it does not exist.
pub fn read_json_rel(store: &FolderStore, rel: &str, limit: usize) -> Result<Option<Json>> {
    match read_rel(store, rel, limit)? {
        None => Ok(None),
        Some(bytes) => Ok(Some(jsonv::parse(&bytes, limit, rel)?)),
    }
}

/// `readJsonIf` that gives `None` for a missing or broken file (the reference catches).
pub fn read_json_quiet(store: &FolderStore, rel: &str, limit: usize) -> Option<Json> {
    read_json_rel(store, rel, limit).ok().flatten()
}

/// Names of the entries of a project folder of one kind, sorted (UTF-16 order).
pub fn list_names(store: &FolderStore, rel: Option<&str>, kind: EntryKind) -> Result<Vec<String>> {
    let dir = match rel {
        Some(r) if !r.is_empty() => match ProjectPath::new(r) {
            Ok(p) => Some(p),
            Err(_) => return Ok(Vec::new()),
        },
        _ => None,
    };
    let mut names: Vec<String> = store
        .list(dir.as_ref())?
        .into_iter()
        .filter(|e| e.kind == kind)
        .take(MAX_LIST)
        .map(|e| e.name)
        .collect();
    names.sort_by(|a, b| crate::js::cmp16(a, b));
    Ok(names)
}

/// Latin-1 text of bytes (`readFileSync(f, 'latin1')`): one character per byte.
pub fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|&b| char::from(b)).collect()
}

/// UTF-8 text of bytes with replacement characters (`readFileSync(f, 'utf8')`).
pub fn utf8(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

// ---------------------------------------------------------------------------------------------
// Project

/// An opened project folder: the store and the checked manifest.
#[derive(Debug, Clone)]
pub struct Project {
    /// The absolute project folder, as given (messages name it).
    pub dir: PathBuf,
    /// The store of the folder.
    pub store: FolderStore,
    /// The manifest, typed, with its source tree.
    pub manifest: Document<ProjectManifest>,
}

impl Project {
    /// Opens a project folder and checks `project.json` (`loadProject`).
    ///
    /// Fails with a message that names the folder when there is no manifest, and with the
    /// list of manifest problems when it is not valid.
    pub fn open(dir: &Path) -> Result<Project> {
        let abs = std::path::absolute(dir).unwrap_or_else(|_| dir.to_path_buf());
        if !abs.join("project.json").is_file() {
            return Err(Error::fail(format!("no project.json in {}", abs.display())));
        }
        let store = FolderStore::open(&abs)?;
        let bytes = read_rel(&store, "project.json", MAX_AUTHORED_FILE)?
            .ok_or_else(|| Error::fail(format!("no project.json in {}", abs.display())))?;
        let manifest = Document::<ProjectManifest>::load(&bytes)
            .map_err(|e| Error::fail(format!("project.json is not valid: {e}")))?;
        turboux_core::validate::project::manifest(&manifest.value)?;
        Ok(Project {
            dir: abs,
            store,
            manifest,
        })
    }

    /// The manifest value.
    pub fn m(&self) -> &ProjectManifest {
        &self.manifest.value
    }

    /// Project ID.
    pub fn id(&self) -> &str {
        self.m().id.as_str()
    }

    /// Project title.
    pub fn title(&self) -> &str {
        &self.m().title
    }

    /// Name of the ID map folder (`ids`).
    pub fn ids_dir(&self) -> &str {
        self.m()
            .ids
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("ids")
    }

    /// Name of the rules folder (`rules`).
    pub fn rules_dir(&self) -> &str {
        self.m()
            .rules
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("rules")
    }

    /// Name of the provenance file (`provenance.json`).
    pub fn provenance_file(&self) -> &str {
        self.m()
            .provenance
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("provenance.json")
    }

    /// Name of the states file (`states.json`).
    pub fn states_file(&self) -> &str {
        self.m()
            .states
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("states.json")
    }

    /// Stage selector.
    pub fn stage(&self) -> &str {
        &self.m().stage.selector
    }

    /// Reads a project-relative file.
    pub fn read(&self, rel: &str, limit: usize) -> Result<Option<Vec<u8>>> {
        read_rel(&self.store, rel, limit)
    }

    /// Reads a project-relative JSON file.
    pub fn read_json(&self, rel: &str, limit: usize) -> Result<Option<Json>> {
        read_json_rel(&self.store, rel, limit)
    }

    /// Reads a JSON file and gives `None` for a missing or broken file.
    pub fn read_json_quiet(&self, rel: &str) -> Option<Json> {
        read_json_quiet(&self.store, rel, MAX_AUTHORED_FILE)
    }

    /// Sorted file names of a project folder.
    pub fn files(&self, rel: &str) -> Result<Vec<String>> {
        list_names(&self.store, Some(rel), EntryKind::File)
    }

    /// Sorted folder names of a project folder.
    pub fn dirs(&self, rel: &str) -> Result<Vec<String>> {
        list_names(&self.store, Some(rel), EntryKind::Dir)
    }

    /// `flow.json` typed with its tree, or `None` when it is missing or not valid.
    pub fn flow_quiet(&self) -> Option<Document<Flow>> {
        let bytes = self.read("flow.json", MAX_AUTHORED_FILE).ok()??;
        Document::<Flow>::load(&bytes).ok()
    }
}

// ---------------------------------------------------------------------------------------------
// ID maps

/// One ID map of a project, with its file facts (`loadIdMaps`).
#[derive(Debug, Clone)]
pub struct IdMapEntry {
    /// File name (`menu.json`, `_shared.json`).
    pub file: String,
    /// Screen: the `screen` field, else the file name without `.json`.
    pub screen: String,
    /// Condition (default `true`).
    pub when: String,
    /// Shared map (file name starts with `_`).
    pub shared: bool,
    /// The elements.
    pub elements: Vec<IdElement>,
}

/// Loads the ID maps of a folder in the order of the flow (`loadIdMaps` with `orderIdMaps`):
/// the first map that claims an element wins.
pub fn load_id_maps(project: &Project) -> Result<Vec<IdMapEntry>> {
    let dir = project.ids_dir();
    let mut files: Vec<String> = project
        .files(dir)?
        .into_iter()
        .filter(|f| f.ends_with(".json"))
        .collect();
    // Shared maps last, then by name.
    files.sort_by(|a, b| {
        a.starts_with('_')
            .cmp(&b.starts_with('_'))
            .then_with(|| crate::js::cmp16(a, b))
    });
    let mut maps = Vec::new();
    for f in &files {
        let rel = format!("{dir}/{f}");
        let Some(bytes) = project.read(&rel, MAX_AUTHORED_FILE)? else {
            continue;
        };
        let file: IdMapFile = turboux_core::json::parse_typed(&bytes, MAX_AUTHORED_FILE, &rel)?;
        for m in file.maps() {
            maps.push(IdMapEntry {
                file: f.clone(),
                screen: m
                    .screen
                    .clone()
                    .unwrap_or_else(|| f.trim_end_matches(".json").to_owned()),
                when: m.when.clone().unwrap_or_else(|| "true".to_owned()),
                shared: f.starts_with('_'),
                elements: m.elements.clone(),
            });
        }
    }
    let flow = project.flow_quiet();
    Ok(order_maps(maps, flow.as_ref().map(|d| &d.value)))
}

/// `orderIdMaps` on loaded entries.
pub fn order_maps(maps: Vec<IdMapEntry>, flow: Option<&Flow>) -> Vec<IdMapEntry> {
    let order = flow
        .and_then(|f| f.screen_order.as_ref())
        .filter(|o| !o.is_empty());
    let mut rows: Vec<(usize, IdMapEntry)> = maps.into_iter().enumerate().collect();
    if let (Some(order), Some(flow)) = (order, flow) {
        let mut rank: HashMap<String, u64> = HashMap::new();
        for id in order {
            let n = rank.len() as u64;
            rank.entry(id.to_string()).or_insert(n);
        }
        for s in &flow.screens {
            let n = rank.len() as u64;
            rank.entry(s.id.to_string()).or_insert(n);
        }
        let key = |m: &IdMapEntry| -> u64 {
            if m.shared {
                2_000_000_000
            } else {
                rank.get(&m.screen).copied().unwrap_or(1_000_000_000)
            }
        };
        rows.sort_by(|(ia, a), (ib, b)| {
            key(a)
                .cmp(&key(b))
                .then_with(|| crate::js::cmp16(&a.file, &b.file))
                .then(ia.cmp(ib))
        });
    } else {
        rows.sort_by(|(ia, a), (ib, b)| {
            a.shared
                .cmp(&b.shared)
                .then_with(|| crate::js::cmp16(&a.file, &b.file))
                .then(ia.cmp(ib))
        });
    }
    rows.into_iter().map(|(_, m)| m).collect()
}

/// One element definition of the maps of a screen (`elementsForScreen`).
#[derive(Debug, Clone)]
pub struct ElementDef {
    /// Element ID.
    pub id: String,
    /// Selector.
    pub selector: String,
    /// Component, when the map names one.
    pub component: Option<String>,
    /// Screen of the map.
    pub map: String,
    /// The map is shared.
    pub shared: bool,
}

/// The element definitions of the maps that apply to a screen: the screen maps, then the
/// shared ones; the first definition of an ID wins.
pub fn elements_for_screen(maps: &[IdMapEntry], screen: &str) -> Vec<ElementDef> {
    let mut out = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    for m in maps {
        if m.screen != screen && !m.shared {
            continue;
        }
        for e in &m.elements {
            if seen.insert(e.id.as_str()) {
                out.push(ElementDef {
                    id: e.id.to_string(),
                    selector: e.selector.clone(),
                    component: e.component.as_ref().map(ToString::to_string),
                    map: m.screen.clone(),
                    shared: m.shared,
                });
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Golden set

/// A golden folder: `index.json` and the geometry of each state that has one (`openGolden`).
/// Geometry is read on demand and kept: a full set is tens of megabytes.
#[derive(Debug)]
pub struct Golden {
    /// The folder.
    pub dir: PathBuf,
    /// The store of the folder (read only).
    pub store: FolderStore,
    /// The index.
    pub index: GoldenIndex,
    /// State IDs of the index that have a geometry file, in index order.
    pub ids: Vec<String>,
    cache: RefCell<HashMap<String, Rc<Geometry>>>,
}

impl Golden {
    /// Opens a golden folder. Fails when it has no `index.json` or the index is not valid.
    pub fn open(dir: &Path) -> Result<Golden> {
        let abs = std::path::absolute(dir).unwrap_or_else(|_| dir.to_path_buf());
        if !abs.join("index.json").is_file() {
            return Err(Error::fail(format!("no index.json in {}", abs.display())));
        }
        let store = FolderStore::open(&abs)?;
        let bytes = read_rel(&store, "index.json", MAX_TOOL_FILE)?
            .ok_or_else(|| Error::fail(format!("no index.json in {}", abs.display())))?;
        let index: GoldenIndex =
            turboux_core::json::parse_typed(&bytes, MAX_TOOL_FILE, "golden/index.json")?;
        let present: HashSet<String> = list_names(&store, None, EntryKind::File)?
            .into_iter()
            .filter_map(|n| n.strip_suffix(".geom.json").map(str::to_owned))
            .collect();
        let ids = index
            .states
            .iter()
            .map(|s| s.id.to_string())
            .filter(|id| present.contains(id))
            .collect();
        Ok(Golden {
            dir: abs,
            store,
            index,
            ids,
            cache: RefCell::new(HashMap::new()),
        })
    }

    /// The geometry of a state of the set.
    pub fn geom(&self, id: &str) -> Result<Rc<Geometry>> {
        if let Some(g) = self.cache.borrow().get(id) {
            return Ok(Rc::clone(g));
        }
        let rel = format!("{id}.geom.json");
        let bytes = read_rel(&self.store, &rel, MAX_TOOL_FILE)?
            .ok_or_else(|| Error::fail(format!("no geometry {rel}")))?;
        let g: Geometry = turboux_core::json::parse_typed(&bytes, MAX_TOOL_FILE, &rel)?;
        let g = Rc::new(g);
        self.cache.borrow_mut().insert(id.to_owned(), Rc::clone(&g));
        Ok(g)
    }

    /// Drops the cached geometry (a long pass over many states).
    pub fn forget(&self, id: &str) {
        self.cache.borrow_mut().remove(id);
    }

    /// The PNG picture of a state, or `None`.
    pub fn png(&self, id: &str) -> Result<Option<Vec<u8>>> {
        read_rel(&self.store, &format!("{id}.png"), MAX_PICTURE)
    }
}

// ---------------------------------------------------------------------------------------------
// Geometry facts

/// The parent path of an element path (`a>b>c` -> `a>b`, `a` -> empty).
pub fn parent_path(p: &str) -> &str {
    p.rfind('>').map_or("", |i| p.get(..i).unwrap_or(""))
}

/// `Number(text)` of JavaScript for a CSS value: white space trimmed, the empty text is 0,
/// anything that is not a decimal or hex number is `NaN`.
pub fn js_number(text: &str) -> f64 {
    let t = crate::js::js_trim(text);
    if t.is_empty() {
        return 0.0;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        return u64::from_str_radix(hex, 16).map_or(f64::NAN, |v| v as f64);
    }
    let ok = t
        .bytes()
        .all(|c| c.is_ascii_digit() || matches!(c, b'.' | b'e' | b'E' | b'+' | b'-'));
    if !ok {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

/// `parseFloat` of JavaScript: the longest decimal prefix after leading white space.
pub fn parse_float(text: &str) -> f64 {
    let t = text.trim_start_matches(crate::js::is_space);
    let b = t.as_bytes();
    let mut end = 0;
    let mut best = None;
    let mut i = 0;
    if matches!(b.first(), Some(b'+' | b'-')) {
        i = 1;
    }
    if t.get(i..).is_some_and(|r| r.starts_with("Infinity")) {
        return if b.first() == Some(&b'-') {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    let mut digits = false;
    while b.get(i).is_some_and(u8::is_ascii_digit) {
        i += 1;
        digits = true;
    }
    if digits {
        best = Some(i);
    }
    if b.get(i) == Some(&b'.') {
        i += 1;
        while b.get(i).is_some_and(u8::is_ascii_digit) {
            i += 1;
            digits = true;
        }
        if digits {
            best = Some(i);
        }
    }
    if digits && matches!(b.get(i), Some(b'e' | b'E')) {
        let mut j = i + 1;
        if matches!(b.get(j), Some(b'+' | b'-')) {
            j += 1;
        }
        let start = j;
        while b.get(j).is_some_and(u8::is_ascii_digit) {
            j += 1;
        }
        if j > start {
            best = Some(j);
        }
    }
    if let Some(e) = best {
        end = e;
    }
    if end == 0 {
        return f64::NAN;
    }
    t.get(..end)
        .and_then(|p| p.parse::<f64>().ok())
        .unwrap_or(f64::NAN)
}

/// Visible flag of each element of a geometry (`visibilityMap`): a box, inside the stage,
/// own visibility not hidden, and the product of the opacities of the element and its
/// ancestors above 0.01.
pub fn visibility(geom: &Geometry) -> Vec<bool> {
    let [dw, dh] = geom.design;
    let mut op_of: HashMap<&str, f64> = HashMap::with_capacity(geom.elements.len());
    let mut out = Vec::with_capacity(geom.elements.len());
    for e in &geom.elements {
        let parent = op_of.get(parent_path(&e.path)).copied();
        let own = e.style.opacity.as_deref().map_or(1.0, js_number);
        let op = parent.unwrap_or(1.0) * if own.is_finite() { own } else { 1.0 };
        op_of.insert(&e.path, op);
        let vis = e.rect.is_some_and(|r| {
            r[2] > 0.0
                && r[3] > 0.0
                && op > 0.01
                && e.style.visibility.as_deref() != Some("hidden")
                && r[0] < dw
                && r[1] < dh
                && r[0] + r[2] > 0.0
                && r[1] + r[3] > 0.0
        });
        out.push(vis);
    }
    out
}

/// For each element, the nearest ancestor that has an element ID (`ancestorIdMap`): true when
/// there is one.
pub fn ancestor_has_id(geom: &Geometry) -> Vec<bool> {
    let mut has: HashMap<&str, bool> = HashMap::with_capacity(geom.elements.len());
    let mut out = Vec::with_capacity(geom.elements.len());
    for e in &geom.elements {
        let inherited = has.get(parent_path(&e.path)).copied().unwrap_or(false);
        out.push(inherited);
        has.insert(&e.path, e.id.is_some() || inherited);
    }
    out
}

/// Class names of an element.
pub fn class_list(e: &GeomElement) -> impl Iterator<Item = &str> {
    e.cls.split(crate::js::is_space).filter(|c| !c.is_empty())
}

/// `hasClasses`: every class of `want` (separated by white space or dots) is on the element.
pub fn has_classes(e: &GeomElement, want: &str) -> bool {
    let have: HashSet<&str> = class_list(e).collect();
    want.split(|c: char| c == '.' || crate::js::is_space(c))
        .filter(|c| !c.is_empty())
        .all(|c| have.contains(c))
}

// ---------------------------------------------------------------------------------------------
// Asset index

/// Values longer than this are hashed in the geometry (`HASH_MIN` of the harness).
pub const HASH_MIN: usize = 120;

/// `fnv1a` over the UTF-16 units of a text, as 8 hex digits.
pub fn fnv1a(s: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    for u in s.encode_utf16() {
        h ^= u32::from(u);
        h = h.wrapping_mul(0x0100_0193);
    }
    format!("{h:08x}")
}

/// The geometry form of a value: `hash:<fnv1a>:<length>` above [`HASH_MIN`] UTF-16 units.
pub fn hash_value(v: &str) -> String {
    let len = crate::js::js_len(v);
    if len > HASH_MIN {
        format!("hash:{}:{len}", fnv1a(v))
    } else {
        v.to_owned()
    }
}

/// One record of the asset index.
#[derive(Debug, Clone, Default)]
pub struct AssetRecord {
    /// `embedded/<name>` for a token of the split, else `None` (an inline data URI).
    pub file: Option<String>,
    /// Source keys before the value (`icon: "data:..."`), in first-seen order.
    pub names: Vec<String>,
    /// Source files (`modules/02_app.js`), in first-seen order.
    pub sources: Vec<String>,
}

/// The asset index: geometry value -> record (`buildAssetIndex`).
pub type AssetIndex = HashMap<String, AssetRecord>;

/// Mime type of an extension of an embedded file (`MIME_BY_EXT` of `legacy-html.mjs`).
pub fn mime_by_ext(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "png" => "image/png",
        "jpg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "otf" => "font/otf",
        "ttf" => "font/ttf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "oga" => "audio/ogg",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "bin" => "application/octet-stream",
        "json" => "application/json",
        _ => return None,
    })
}

/// Mime type of a file of an asset folder (`FILE_MIME` of `legacy-html.mjs`).
pub fn file_mime(ext: &str) -> Option<&'static str> {
    mime_by_ext(ext).or(match ext {
        "jpeg" => Some("image/jpeg"),
        "js" | "mjs" => Some("text/javascript"),
        "css" => Some("text/css"),
        "html" => Some("text/html"),
        "txt" | "md" => Some("text/plain"),
        "ogg" => Some("video/ogg"),
        "mov" => Some("video/quicktime"),
        "m4v" => Some("video/mp4"),
        _ => None,
    })
}

/// Standard base64 with padding.
pub fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    let sym = |i: u32| char::from(T.get((i & 63) as usize).copied().unwrap_or(b'A'));
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk.first().copied().unwrap_or(0));
        let b1 = u32::from(chunk.get(1).copied().unwrap_or(0));
        let b2 = u32::from(chunk.get(2).copied().unwrap_or(0));
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(sym(n >> 18));
        out.push(sym(n >> 12));
        out.push(if chunk.len() > 1 { sym(n >> 6) } else { '=' });
        out.push(if chunk.len() > 2 { sym(n) } else { '=' });
    }
    out
}

static_re!(token_re, r"tux-embedded:([0-9a-f]{12})\.([a-z0-9]+)");

/// Replaces each `tux-embedded:<hash>.<ext>` token by its data URI (`restoreEmbedded`).
/// `read` gives the bytes of `embedded/<name>`. Fails on an unknown extension or a missing file.
pub fn restore_embedded(text: &str, read: &dyn Fn(&str) -> Result<Vec<u8>>) -> Result<String> {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for caps in token_re().captures_iter(text) {
        let (Some(all), Some(hash), Some(ext)) = (caps.get(0), caps.get(1), caps.get(2)) else {
            continue;
        };
        let mime = mime_by_ext(ext.as_str()).ok_or_else(|| {
            Error::fail(format!(
                "embedded token with unknown extension: {}",
                all.as_str()
            ))
        })?;
        out.push_str(text.get(last..all.start()).unwrap_or(""));
        let bytes = read(&format!("{}.{}", hash.as_str(), ext.as_str()))?;
        out.push_str("data:");
        out.push_str(mime);
        out.push_str(";base64,");
        out.push_str(&base64(&bytes));
        last = all.end();
    }
    out.push_str(text.get(last..).unwrap_or(""));
    Ok(out)
}

/// Reader of the `embedded/` folder of a project for [`restore_embedded`].
pub fn embedded_reader(project: &Project) -> impl Fn(&str) -> Result<Vec<u8>> + '_ {
    move |name: &str| {
        project
            .read(&format!("embedded/{name}"), MAX_SOURCE_FILE)?
            .ok_or_else(|| Error::fail(format!("embedded file not found: {name}")))
    }
}

static_re!(
    src_re,
    r#"(?i)(?:data:[a-z0-9.+-]+/[a-z0-9.+-]+(?:;[a-z0-9=.+-]+)*,[^"'`)\t\n\x0B\x0C\r \x{A0}]+|tux-embedded:[0-9a-f]{12}\.[a-z0-9]+)"#
);
static_re!(
    name_before_re,
    r#"["']?([A-Za-z0-9_$-]+)["']?[\t\n\x0B\x0C\r \x{A0}]*:[\t\n\x0B\x0C\r \x{A0}]*["'`]$"#
);

/// Builds the asset index of the `modules` and `styles` folders (`buildAssetIndex`).
pub fn build_asset_index(project: &Project) -> Result<AssetIndex> {
    let mut index: AssetIndex = HashMap::new();
    let read = embedded_reader(project);
    for folder in ["modules", "styles"] {
        for f in project.files(folder)? {
            let Some(bytes) = project.read(&format!("{folder}/{f}"), MAX_SOURCE_FILE)? else {
                continue;
            };
            let text = latin1(&bytes);
            let source = format!("{folder}/{f}");
            for m in src_re().find_iter(&text) {
                let raw = m.as_str();
                let (uri, file) = if let Some(token) = raw.strip_prefix("tux-embedded:") {
                    match restore_embedded(raw, &read) {
                        Ok(u) => (u, Some(format!("embedded/{token}"))),
                        Err(_) => continue,
                    }
                } else {
                    (raw.to_owned(), None)
                };
                // 80 characters before the value: the source key, when there is one.
                let before_start = char_back(&text, m.start(), 80);
                let before = text.get(before_start..m.start()).unwrap_or("");
                let name = name_before_re()
                    .captures(before)
                    .and_then(|c| c.get(1))
                    .map(|g| g.as_str().to_owned());
                for v in [uri.clone(), format!("url(\"{uri}\")")] {
                    let rec = index.entry(hash_value(&v)).or_insert_with(|| AssetRecord {
                        file: file.clone(),
                        ..AssetRecord::default()
                    });
                    if let Some(n) = &name {
                        if !rec.names.contains(n) {
                            rec.names.push(n.clone());
                        }
                    }
                    if !rec.sources.contains(&source) {
                        rec.sources.push(source.clone());
                    }
                }
            }
        }
    }
    Ok(index)
}

/// Byte offset `n` characters before `at` (latin-1 text: one character per code point).
fn char_back(text: &str, at: usize, n: usize) -> usize {
    let head = text.get(..at).unwrap_or("");
    head.char_indices()
        .rev()
        .nth(n.saturating_sub(1))
        .map_or(0, |(i, _)| i)
}

static_re!(url_in_bg_re, r#"url\("?([^")]*)"?\)"#);

/// Asset references of one element: `src`, and each `url()` of `backgroundImage`
/// (`elementAssetRefs`).
pub fn element_asset_refs(e: &GeomElement) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(src) = &e.src {
        out.push(src.clone());
    }
    if let Some(bg) = e.style.background_image.as_deref().filter(|b| *b != "none") {
        if bg.starts_with("hash:") {
            out.push(bg.to_owned());
        } else {
            for c in url_in_bg_re().captures_iter(bg) {
                if let Some(g) = c.get(1) {
                    out.push(g.as_str().to_owned());
                }
            }
        }
    }
    out
}

/// Kind of a resolved asset reference.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AssetKind {
    /// A project file.
    File,
    /// An embedded file of the split.
    Embedded,
    /// An inline data URI.
    Inline,
    /// A hash that the index does not know.
    Unresolved,
    /// A URL outside the project.
    External,
}

/// A resolved asset reference (`resolveAssetRef`).
#[derive(Debug, Clone)]
pub struct ResolvedAsset {
    /// The path (file path, `embedded/<name>`, `inline:<key>` or the raw value).
    pub path: String,
    /// The kind.
    pub kind: AssetKind,
}

/// `decodeURIComponent`, or `None` for a malformed escape or bytes that are not UTF-8.
pub fn decode_uri_component(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while let Some(&c) = b.get(i) {
        if c == b'%' {
            let hex = b.get(i + 1..i + 3)?;
            let text = std::str::from_utf8(hex).ok()?;
            out.push(u8::from_str_radix(text, 16).ok()?);
            i += 3;
        } else {
            out.push(c);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Resolves one asset reference against the index.
pub fn resolve_asset_ref(r: &str, index: &AssetIndex) -> ResolvedAsset {
    if r.starts_with("hash:") {
        return match index.get(r) {
            None => ResolvedAsset {
                path: r.to_owned(),
                kind: AssetKind::Unresolved,
            },
            Some(rec) => match &rec.file {
                Some(f) => ResolvedAsset {
                    path: f.clone(),
                    kind: AssetKind::Embedded,
                },
                None => ResolvedAsset {
                    path: format!("inline:{}", rec.names.first().map_or(r, String::as_str)),
                    kind: AssetKind::Inline,
                },
            },
        };
    }
    if r.starts_with("data:") {
        return ResolvedAsset {
            path: format!("inline:{}", crate::js::head16(r, 40)),
            kind: AssetKind::Inline,
        };
    }
    if ["blob:", "http:", "https:", "about:"]
        .iter()
        .any(|p| r.starts_with(p))
    {
        return ResolvedAsset {
            path: r.to_owned(),
            kind: AssetKind::External,
        };
    }
    let p = r.split('#').next().unwrap_or("");
    let p = p.split('?').next().unwrap_or("");
    let p = decode_uri_component(p).unwrap_or_else(|| p.to_owned());
    ResolvedAsset {
        path: p.strip_prefix("./").unwrap_or(&p).to_owned(),
        kind: AssetKind::File,
    }
}

/// Glob of `provenance.json` as a regex (`globToRegExp`): `**` any characters, `*` any
/// characters except `/`, `?` one character. `None` when the glob is too large.
pub fn glob_to_regex(glob: &str) -> Option<regex::Regex> {
    let mut re = String::from("^");
    let chars: Vec<char> = glob.chars().collect();
    let mut i = 0;
    while let Some(&c) = chars.get(i) {
        if c == '*' {
            if chars.get(i + 1) == Some(&'*') {
                re.push_str(".*");
                i += 1;
                if chars.get(i + 1) == Some(&'/') {
                    i += 1;
                }
            } else {
                re.push_str("[^/]*");
            }
        } else if c == '?' {
            re.push_str("[^/]");
        } else {
            re.push_str(&regex::escape(&c.to_string()));
        }
        i += 1;
    }
    re.push('$');
    // `.` of JavaScript does not match line ends; `(?-s)` is the default of the regex crate.
    try_re(&re)
}

/// One compiled provenance asset rule.
#[derive(Debug, Clone)]
pub struct ProvenanceRule {
    /// The glob.
    pub matcher: String,
    /// The compiled glob.
    pub re: Option<regex::Regex>,
    /// Provenance value.
    pub provenance: String,
    /// What the asset stands for.
    pub stands_for: Option<String>,
}

/// The asset rules of `provenance.json`, in order.
pub fn provenance_rules(provenance: Option<&Json>) -> Vec<ProvenanceRule> {
    let Some(p) = provenance else {
        return Vec::new();
    };
    jsonv::get_list(p, "assets")
        .iter()
        .filter_map(|r| {
            let matcher = jsonv::get_str(r, "match")?.to_owned();
            Some(ProvenanceRule {
                re: glob_to_regex(&matcher),
                provenance: jsonv::js_string(r.get("provenance")),
                stands_for: jsonv::get_text(r, "standsFor").map(str::to_owned),
                matcher,
            })
        })
        .collect()
}

/// The first rule whose glob matches a path (`provenanceOf`).
pub fn provenance_of<'a>(path: &str, rules: &'a [ProvenanceRule]) -> Option<&'a ProvenanceRule> {
    rules
        .iter()
        .find(|r| r.re.as_ref().is_some_and(|re| re.is_match(path)))
}

/// `listSourceFiles(projectDir, folders)` of `tokens.mjs`: files of the folders, recursive,
/// sorted per folder, as project-relative paths. Bounded depth and count.
pub fn list_source_files(project: &Project, folders: &[&str]) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for folder in folders {
        walk_rel(project, folder, 0, &mut out)?;
    }
    Ok(out)
}

fn walk_rel(project: &Project, rel: &str, depth: usize, out: &mut Vec<String>) -> Result<()> {
    if depth > 16 || out.len() >= MAX_LIST {
        return Ok(());
    }
    let Ok(path) = ProjectPath::new(rel) else {
        return Ok(());
    };
    let mut entries = project.store.list(Some(&path))?;
    entries.sort_by(|a, b| crate::js::cmp16(&a.name, &b.name));
    for e in entries {
        let child = format!("{rel}/{}", e.name);
        match e.kind {
            EntryKind::Dir => walk_rel(project, &child, depth + 1, out)?,
            EntryKind::File => out.push(child),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patterns_compile() {
        let _ = token_re();
        let _ = src_re();
        let _ = name_before_re();
        let _ = url_in_bg_re();
    }

    #[test]
    fn js_numbers() {
        assert_eq!(js_number(" 0.5 "), 0.5);
        assert_eq!(js_number(""), 0.0);
        assert!(js_number("abc").is_nan());
        assert_eq!(parse_float("12.5px"), 12.5);
        assert!(parse_float("px").is_nan());
        assert_eq!(parse_float("  -3e2x"), -300.0);
    }

    #[test]
    fn base64_matches_known_values() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn globs() {
        let re = glob_to_regex("img/**/a?.png").unwrap();
        assert!(re.is_match("img/x/y/ab.png"));
        assert!(!re.is_match("img/x/abc.png"));
        let one = glob_to_regex("img/*.svg").unwrap();
        assert!(one.is_match("img/logo.svg"));
        assert!(!one.is_match("img/a/logo.svg"));
    }

    #[test]
    fn uri_decode() {
        assert_eq!(decode_uri_component("a%20b").as_deref(), Some("a b"));
        assert_eq!(decode_uri_component("a%2"), None);
        assert_eq!(decode_uri_component("%ff"), None);
    }

    #[test]
    fn hash_of_long_values() {
        assert_eq!(hash_value("short"), "short");
        let long = "x".repeat(121);
        assert!(hash_value(&long).starts_with("hash:"));
        assert!(hash_value(&long).ends_with(":121"));
    }
}
