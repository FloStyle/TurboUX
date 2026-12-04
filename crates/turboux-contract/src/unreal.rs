//! Read-only game adapter (`unreal.mjs` of the reference): an index of asset FILE NAMES and of
//! the reflected C++ type names of a game tree, binding resolution against the index, a name
//! search, and the provenance tag plan.
//!
//! The index walk never opens an asset file: it reads directory entries (name, time, size)
//! only. It reads header files (`.h`) with a size bound, to find `UCLASS`, `USTRUCT`, `UENUM`
//! and `UINTERFACE` declarations. It never writes in the game tree. Symbolic links are not
//! followed, and the walk stops at a depth and an entry count limit; a stop is reported in
//! the index `stats`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Instant, UNIX_EPOCH};

use turboux_core::json::Json;
use turboux_core::model::design::UnrealIndex;
use turboux_core::validate::{MAX_AUTHORED_FILE, MAX_TOOL_FILE};

use crate::jsonv::{self, get_list, int, s, truthy, Obj};
use crate::project::Project;
use crate::{Error, Result};

/// Format marker of the index.
pub const INDEX_FORMAT: &str = "turboux-unreal-index";
/// Format marker of the provenance plan.
pub const PLAN_FORMAT: &str = "turboux-unreal-provenance-plan";
/// Project-relative path of the index.
pub const INDEX_FILE: &str = ".turboux/unreal-index.json";
/// Deepest folder level that the walk enters below a content or source root.
pub const MAX_DEPTH: usize = 48;
/// Most directory entries that one index walk reads.
pub const MAX_ENTRIES: usize = 2_000_000;
/// Bytes of a header that the scan reads.
pub const MAX_HEADER_BYTES: usize = 8 * 1024 * 1024;

/// `project.json` `game`, normalized (`gameConfig`).
#[derive(Debug, Clone)]
pub struct GameConfig {
    /// Root of the game tree, as written.
    pub root: String,
    /// Content folders under the root.
    pub content: Vec<String>,
    /// Source folders under the root.
    pub source: Vec<String>,
    /// Asset name prefixes to keep (none: every asset).
    pub asset_prefixes: Vec<String>,
    /// Folder names to skip.
    pub skip_dirs: Vec<String>,
}

/// The game configuration of a project, or `None` when it has none.
pub fn game_config(project: &Project) -> Option<GameConfig> {
    let g = project.manifest.source.get("game")?;
    let root = jsonv::get_text(g, "root")?;
    let list = |k: &str| -> Vec<String> {
        match g.get(k) {
            Some(Json::Array(a)) => a
                .iter()
                .filter_map(Json::as_str)
                .filter(|x| !x.is_empty())
                .map(str::to_owned)
                .collect(),
            Some(Json::String(t)) if !t.is_empty() => vec![t.to_string()],
            _ => Vec::new(),
        }
    };
    Some(GameConfig {
        root: root.to_owned(),
        content: list("content"),
        source: list("source"),
        asset_prefixes: list("assetPrefixes"),
        skip_dirs: list("skipDirs"),
    })
}

fn skip_dir(name: &str) -> bool {
    const SKIP: [&str; 7] = [
        "__ExternalActors__",
        "__ExternalObjects__",
        "Intermediate",
        "Binaries",
        "Saved",
        "DerivedDataCache",
        ".git",
    ];
    SKIP.iter().any(|s| s.eq_ignore_ascii_case(name))
}

/// Limits of a walk and what it met.
#[derive(Debug, Default)]
struct Walk {
    entries: usize,
    depth_stops: usize,
    count_stop: bool,
}

/// Walks a folder tree; calls `on_file(dir, name)` for each plain file. Links are not
/// followed. Unreadable folders are skipped, as the reference does.
fn walk(
    dir: &Path,
    depth: usize,
    skip: &[String],
    w: &mut Walk,
    on_file: &mut dyn FnMut(&Path, &str),
) {
    if depth > MAX_DEPTH {
        w.depth_stops += 1;
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries {
        if w.entries >= MAX_ENTRIES {
            w.count_stop = true;
            return;
        }
        w.entries += 1;
        let Ok(entry) = entry else { continue };
        let Ok(ft) = entry.file_type() else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        if ft.is_dir() {
            if !skip_dir(&name) && !skip.contains(&name) {
                walk(&entry.path(), depth + 1, skip, w, on_file);
            }
        } else if ft.is_file() {
            on_file(dir, &name);
        }
    }
}

fn rel_slash(root: &Path, abs: &Path) -> String {
    abs.strip_prefix(root)
        .unwrap_or(abs)
        .to_string_lossy()
        .replace('\\', "/")
}

/// A reflected type of a header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Declaration {
    /// Type name.
    pub name: String,
    /// `UCLASS`, `USTRUCT`, `UENUM` or `UINTERFACE`.
    pub kind: String,
    /// Line of the macro (from 1).
    pub line: usize,
}

/// A constant byte pattern compiled once.
macro_rules! static_bytes_re {
    ($name:ident, $pattern:expr) => {
        fn $name() -> &'static regex::bytes::Regex {
            static CELL: std::sync::OnceLock<regex::bytes::Regex> = std::sync::OnceLock::new();
            CELL.get_or_init(|| compile_bytes($pattern))
        }
    };
}

#[allow(clippy::expect_used)]
fn compile_bytes(pattern: &str) -> regex::bytes::Regex {
    // Constant patterns of this module, each compiled by a unit test.
    regex::bytes::Regex::new(pattern).expect("constant pattern of turboux-contract")
}

static_bytes_re!(macro_re, r"(?-u)\b(UCLASS|USTRUCT|UENUM|UINTERFACE)\s*\(");
static_bytes_re!(keyword_re, r"(?-u)\b(class|struct|enum)\b");
static_bytes_re!(
    decl_re,
    r"(?-u)^(?:class|struct|enum\s+class|enum)\s+(?:[A-Z0-9_]+_API\s+)?([A-Za-z_][A-Za-z0-9_]*)"
);

/// The reflected declarations of one header text (`scanHeader`), on the raw bytes.
pub fn scan_header(text: &[u8]) -> Vec<Declaration> {
    let mut out = Vec::new();
    let mut line = 1usize;
    let mut counted = 0usize;
    for caps in macro_re().captures_iter(text) {
        let (Some(all), Some(kind)) = (caps.get(0), caps.get(1)) else {
            continue;
        };
        // Skip the macro arguments (balanced parentheses), then read the next declaration.
        let mut i = all.end();
        let mut depth = 1usize;
        while depth > 0 {
            let Some(&c) = text.get(i) else { break };
            i += 1;
            if c == b'(' {
                depth += 1;
            } else if c == b')' {
                depth -= 1;
            }
        }
        let rest = text.get(i..(i + 400).min(text.len())).unwrap_or(&[]);
        let Some(at) = keyword_re().find(rest).map(|m| m.start()) else {
            continue;
        };
        let Some(d) = rest
            .get(at..)
            .and_then(|r| decl_re().captures(r))
            .and_then(|c| c.get(1))
        else {
            continue;
        };
        line += text
            .get(counted..all.start())
            .map_or(0, |b| b.iter().filter(|&&c| c == b'\n').count());
        counted = all.start();
        out.push(Declaration {
            name: String::from_utf8_lossy(d.as_bytes()).into_owned(),
            kind: String::from_utf8_lossy(kind.as_bytes()).into_owned(),
            line,
        });
    }
    out
}

/// Builds the index document of a game tree (`buildIndex`).
///
/// Fails when the root does not exist. `cwd` resolves a relative root.
#[allow(clippy::too_many_lines)]
pub fn build_index(cfg: &GameConfig, cwd: &Path, date: &str) -> Result<Json> {
    let t0 = Instant::now();
    let root: PathBuf =
        std::path::absolute(cwd.join(&cfg.root)).unwrap_or_else(|_| cwd.join(&cfg.root));
    if !root.exists() {
        return Err(Error::fail(format!("game root not found: {}", cfg.root)));
    }
    let mut w = Walk::default();
    let mut assets: Vec<(String, Json)> = Vec::new();
    let mut seen_assets = 0usize;
    for c in &cfg.content {
        walk(
            &root.join(c),
            0,
            &cfg.skip_dirs,
            &mut w,
            &mut |dir, name| {
                if !name.to_lowercase().ends_with(".uasset") {
                    return;
                }
                seen_assets += 1;
                let base = name.get(..name.len().saturating_sub(7)).unwrap_or("");
                if !cfg.asset_prefixes.is_empty()
                    && !cfg
                        .asset_prefixes
                        .iter()
                        .any(|p| base.starts_with(p.as_str()))
                {
                    return;
                }
                let abs = dir.join(name);
                // Only the directory entry is read: name, time and size. The file stays closed.
                let Ok(meta) = std::fs::metadata(&abs) else {
                    return;
                };
                let ms = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map_or(0, mtime_ms);
                let path = rel_slash(&root, &abs);
                assets.push((
                    path.clone(),
                    Obj::new()
                        .set("name", s(base))
                        .set("path", s(&path))
                        .set("modified", s(&turboux_core::validate::iso_from_millis(ms)))
                        .set("size", Json::from(meta.len()))
                        .build(),
                ));
            },
        );
    }
    let mut classes: Vec<(String, String, Json)> = Vec::new();
    let mut headers: Vec<String> = Vec::new();
    let mut seen_headers = 0usize;
    let mut cut_headers = 0usize;
    for src in &cfg.source {
        walk(
            &root.join(src),
            0,
            &cfg.skip_dirs,
            &mut w,
            &mut |dir, name| {
                if !name.ends_with(".h") {
                    return;
                }
                seen_headers += 1;
                let abs = dir.join(name);
                let rel = rel_slash(&root, &abs);
                headers.push(rel.clone());
                let Some(text) = read_bounded(&abs, MAX_HEADER_BYTES, &mut cut_headers) else {
                    return;
                };
                let has = |m: &[u8]| text.windows(m.len()).any(|x| x == m);
                if !(has(b"UCLASS") || has(b"USTRUCT") || has(b"UENUM") || has(b"UINTERFACE")) {
                    return;
                }
                for d in scan_header(&text) {
                    classes.push((
                        d.name.clone(),
                        rel.clone(),
                        Obj::new()
                            .set("name", s(&d.name))
                            .set("kind", s(&d.kind))
                            .set("file", s(&rel))
                            .set("line", int(d.line))
                            .build(),
                    ));
                }
            },
        );
    }
    assets.sort_by(|a, b| crate::js::cmp16(&a.0, &b.0));
    classes.sort_by(|a, b| crate::js::cmp16(&a.0, &b.0).then_with(|| crate::js::cmp16(&a.1, &b.1)));
    headers.sort_by(|a, b| crate::js::cmp16(a, b));
    let ms = u64::try_from(t0.elapsed().as_millis()).unwrap_or(u64::MAX);
    let mut stats = Obj::new()
        .set("assetFilesSeen", int(seen_assets))
        .set("assets", int(assets.len()))
        .set("headersSeen", int(seen_headers))
        .set("classes", int(classes.len()))
        .set("ms", Json::from(ms));
    // Keys of this port, present only when a limit stopped part of the walk.
    if w.depth_stops > 0 {
        stats.put("depthLimitStops", int(w.depth_stops));
    }
    if w.count_stop {
        stats.put("entryLimitReached", Json::Bool(true));
    }
    if cut_headers > 0 {
        stats.put("headersCut", int(cut_headers));
    }
    Ok(Obj::new()
        .set("format", s(INDEX_FORMAT))
        .set("version", Json::from(1u64))
        .set("date", s(date))
        .set("root", s(&cfg.root.replace('\\', "/")))
        .set(
            "content",
            jsonv::str_list(cfg.content.iter().map(String::as_str)),
        )
        .set(
            "source",
            jsonv::str_list(cfg.source.iter().map(String::as_str)),
        )
        .set(
            "assetPrefixes",
            jsonv::str_list(cfg.asset_prefixes.iter().map(String::as_str)),
        )
        .set("stats", stats)
        .set(
            "assets",
            Json::Array(assets.into_iter().map(|x| x.1).collect()),
        )
        .set(
            "classes",
            Json::Array(classes.into_iter().map(|x| x.2).collect()),
        )
        .set(
            "headers",
            jsonv::str_list(headers.iter().map(String::as_str)),
        )
        .build())
}

fn read_bounded(path: &Path, limit: usize, cut: &mut usize) -> Option<Vec<u8>> {
    use std::io::Read;
    let file = std::fs::File::open(path).ok()?;
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() > limit {
        bytes.truncate(limit);
        *cut += 1;
    }
    Some(bytes)
}

// ---------------------------------------------------------------------------------------------
// Lookup

/// Lookup tables of an index.
pub struct Tables<'a> {
    index: &'a UnrealIndex,
    by_name: HashMap<String, Vec<usize>>,
    by_class: HashMap<String, Vec<usize>>,
    by_header: HashMap<String, Vec<usize>>,
}

impl<'a> Tables<'a> {
    /// Builds the tables once per index.
    pub fn new(index: &'a UnrealIndex) -> Self {
        let mut by_name: HashMap<String, Vec<usize>> = HashMap::new();
        for (i, a) in index.assets.iter().enumerate() {
            by_name.entry(a.name.to_lowercase()).or_default().push(i);
        }
        let mut by_class: HashMap<String, Vec<usize>> = HashMap::new();
        for (i, c) in index.classes.iter().enumerate() {
            by_class.entry(c.name.to_lowercase()).or_default().push(i);
            // A C++ class is named with or without its U/A/F/E/I prefix.
            let mut chars = c.name.chars();
            let first = chars.next();
            let second = chars.next();
            if matches!(first, Some('U' | 'A' | 'F' | 'E' | 'I'))
                && second.is_some_and(|x| x.is_ascii_uppercase())
            {
                let short: String = c.name.chars().skip(1).collect();
                by_class.entry(short.to_lowercase()).or_default().push(i);
            }
        }
        let mut by_header: HashMap<String, Vec<usize>> = HashMap::new();
        for (i, h) in index.headers.iter().enumerate() {
            by_header
                .entry(basename(h).to_lowercase())
                .or_default()
                .push(i);
        }
        Tables {
            index,
            by_name,
            by_class,
            by_header,
        }
    }

    fn asset_hit(&self, i: usize) -> Option<Json> {
        let a = self.index.assets.get(i)?;
        Some(
            Obj::new()
                .set("kind", s("asset"))
                .set("name", s(&a.name))
                .set("path", s(&a.path))
                .set("modified", s(&a.modified))
                .set("size", Json::from(a.size))
                .build(),
        )
    }

    fn class_hit(&self, i: usize) -> Option<Json> {
        let c = self.index.classes.get(i)?;
        Some(
            Obj::new()
                .set("kind", s("class"))
                .set("name", s(&c.name))
                .set("classKind", s(c.kind.as_str()))
                .set("file", s(&c.file))
                .set("line", Json::from(c.line))
                .build(),
        )
    }
}

fn basename(p: &str) -> &str {
    p.rsplit(['/', '\\']).next().unwrap_or(p)
}

crate::js::static_re!(
    object_path_re,
    r"^/[A-Za-z0-9_]+/(.+?)(?:\.[A-Za-z0-9_]+)?$"
);

/// `/Game/A/WBP_X.WBP_X` -> (`WBP_X`, `a/wbp_x`); `Content/A/WBP_X.uasset` -> `WBP_X`.
fn parse_name(raw: &str) -> (String, Option<String>) {
    let n = crate::js::js_trim(raw).replace('\\', "/");
    let tail = object_path_re()
        .captures(&n)
        .and_then(|c| c.get(1))
        .map(|g| g.as_str().to_lowercase());
    let mut name = n.rsplit('/').next().unwrap_or(&n).to_owned();
    if name.to_lowercase().ends_with(".uasset") {
        name.truncate(name.len() - 7);
    }
    if !name.to_lowercase().ends_with(".h") {
        if let Some(dot) = name.find('.').filter(|d| *d > 0) {
            name.truncate(dot);
        }
    }
    (name, tail)
}

/// Looks up one name (`lookup`): a header file name, then assets, then classes (a Blueprint
/// class `X_C` is the asset `X`). Status `found`, `missing`, `ambiguous` or `no-index`.
pub fn lookup(t: Option<&Tables<'_>>, raw: &Json) -> Json {
    let raw_text = jsonv::js_string(Some(raw));
    let Some(t) = t else {
        return Obj::new()
            .set("name", raw.clone())
            .set("status", s("no-index"))
            .build();
    };
    let (name, tail) = parse_name(&raw_text);
    let key = name.to_lowercase();
    let mut list: Vec<Json>;
    if key.ends_with(".h") {
        list = t
            .by_header
            .get(&key)
            .map(|v| {
                v.iter()
                    .filter_map(|&i| t.index.headers.get(i))
                    .map(|f| {
                        Obj::new()
                            .set("kind", s("header"))
                            .set("file", s(f))
                            .build()
                    })
                    .collect()
            })
            .unwrap_or_default();
    } else {
        let hits = t
            .by_name
            .get(&key)
            .or_else(|| key.strip_suffix("_c").and_then(|k| t.by_name.get(k)))
            .cloned()
            .unwrap_or_default();
        list = hits.iter().filter_map(|&i| t.asset_hit(i)).collect();
        if let Some(tail) = &tail {
            if list.len() > 1 {
                let narrow: Vec<Json> = list
                    .iter()
                    .filter(|c| {
                        let p = jsonv::js_string(c.get("path")).to_lowercase();
                        p.strip_suffix(".uasset")
                            .unwrap_or(&p)
                            .ends_with(tail.as_str())
                    })
                    .cloned()
                    .collect();
                if !narrow.is_empty() {
                    list = narrow;
                }
            }
        }
        if list.is_empty() {
            list = t
                .by_class
                .get(&key)
                .map(|v| v.iter().filter_map(|&i| t.class_hit(i)).collect())
                .unwrap_or_default();
        }
    }
    match list.len() {
        0 => Obj::new()
            .set("name", raw.clone())
            .set("status", s("missing"))
            .build(),
        1 => {
            let hit = list.swap_remove(0);
            let matched = match hit.get("name") {
                Some(n) if truthy(Some(n)) => n.clone(),
                _ => s(basename(&jsonv::js_string(hit.get("file")))),
            };
            let mut o = hit.as_object().cloned().unwrap_or_default();
            o.insert("name".into(), raw.clone());
            o.insert("match".into(), matched);
            o.insert("status".into(), s("found"));
            Json::Object(o)
        }
        n => Obj::new()
            .set("name", raw.clone())
            .set("status", s("ambiguous"))
            .set("count", int(n))
            .set(
                "candidates",
                Json::Array(list.into_iter().take(10).collect()),
            )
            .build(),
    }
}

/// Name search for a picker (`searchIndex`): prefix matches first, then substring matches;
/// `limit` is clamped to 0..500.
pub fn search_index(index: &UnrealIndex, query: &str, limit: f64) -> Vec<Json> {
    let t = Tables::new(index);
    let q = query.to_lowercase();
    let mut pre = Vec::new();
    let mut sub = Vec::new();
    let mut take = |name: &str, hit: Option<Json>| {
        let Some(hit) = hit else { return };
        let l = name.to_lowercase();
        if q.is_empty() || l.starts_with(&q) {
            pre.push(hit);
        } else if l.contains(&q) {
            sub.push(hit);
        }
    };
    for (i, a) in index.assets.iter().enumerate() {
        take(&a.name, t.asset_hit(i));
    }
    for (i, c) in index.classes.iter().enumerate() {
        take(&c.name, t.class_hit(i));
    }
    let n = if limit.is_nan() {
        0.0
    } else {
        limit.min(500.0).max(0.0)
    };
    // The clamp above keeps the value in 0..=500.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let n = n.trunc() as usize;
    pre.into_iter().chain(sub).take(n).collect()
}

/// Loads `.turboux/unreal-index.json`, or `None` when it does not exist.
pub fn load_index(project: &Project) -> Result<Option<UnrealIndex>> {
    let Some(bytes) = project.read(INDEX_FILE, MAX_TOOL_FILE)? else {
        return Ok(None);
    };
    Ok(Some(turboux_core::json::parse_typed(
        &bytes,
        MAX_TOOL_FILE,
        INDEX_FILE,
    )?))
}

// ---------------------------------------------------------------------------------------------
// Bindings

const SCREEN_FIELDS: [&str; 3] = ["widget", "class", "definition"];
const ELEMENT_FIELDS: [&str; 2] = ["class", "asset"];
const ASSET_FIELDS: [&str; 1] = ["asset"];

fn resolve_entry(t: Option<&Tables<'_>>, value: &Json, fields: &[&str], element: bool) -> Json {
    let mut f = Obj::new();
    match value {
        Json::String(_) => f.put("widget", lookup(t, value)),
        Json::Object(_) => {
            for k in fields {
                if let Some(v) = value
                    .get(k)
                    .filter(|v| v.as_str().is_some_and(|x| !x.is_empty()))
                {
                    f.put(k, lookup(t, v));
                }
            }
            if element {
                if let Some(w) = value.get("widget").filter(|v| v.as_str().is_some()) {
                    f.put(
                        "widget",
                        Obj::new().set("name", w.clone()).set("status", s("inner")),
                    );
                }
            }
        }
        _ => {}
    }
    let statuses: Vec<String> =
        f.0.values()
            .map(|x| jsonv::js_string(x.get("status")))
            .collect();
    let has = |x: &str| statuses.iter().any(|s| s == x);
    let status = if has("no-index") {
        "no-index"
    } else if has("missing") {
        "missing"
    } else if has("ambiguous") {
        "ambiguous"
    } else if has("found") {
        "found"
    } else if statuses.is_empty() {
        "empty"
    } else {
        "inner"
    };
    Obj::new().set("fields", f).set("status", s(status)).build()
}

/// Result of [`resolve_bindings`] (`resolveBindings`), as the JSON document of the reference.
#[derive(Debug, Clone)]
pub struct Resolution(pub Json);

impl Resolution {
    /// The status of one entry of a part (`screens`, `elements`, `assets`).
    pub fn status(&self, part: &str, key: &str) -> Option<&str> {
        self.0
            .get(part)
            .and_then(|p| p.get(key))
            .and_then(|e| e.get("status"))
            .and_then(Json::as_str)
            .filter(|x| !x.is_empty())
    }
}

/// Resolves `bindings/unreal.json` and the `native` names of `tracker/status.json` against
/// the index. `bindings` and `tracker` replace the files when given.
#[allow(clippy::too_many_lines)]
pub fn resolve_bindings(
    project: &Project,
    index: Option<&UnrealIndex>,
    bindings: Option<&Json>,
    tracker: Option<&Json>,
) -> Resolution {
    let loaded_b;
    let bindings = if let Some(b) = bindings {
        b
    } else {
        loaded_b = project
            .read_json_quiet("bindings/unreal.json")
            .unwrap_or_else(|| Json::Object(Default::default()));
        &loaded_b
    };
    let loaded_t;
    let tracker = if let Some(t) = tracker {
        t
    } else {
        loaded_t = project
            .read_json_quiet("tracker/status.json")
            .unwrap_or_else(|| Json::Object(Default::default()));
        &loaded_t
    };
    let tables = index.map(Tables::new);
    let t = tables.as_ref();
    let mut summary = [
        ("found", 0usize),
        ("missing", 0),
        ("ambiguous", 0),
        ("inner", 0),
    ];
    let part = |key: &str, fields: &[&str], element: bool, summary: &mut [(&str, usize); 4]| {
        let mut out: Vec<(Box<str>, Json)> = Vec::new();
        if let Some(m) = bindings.get(key).and_then(Json::as_object) {
            for (k, v) in m.iter() {
                let e = resolve_entry(t, v, fields, element);
                if let Some(fs) = e.get("fields").and_then(Json::as_object) {
                    for f in fs.values() {
                        let st = jsonv::js_string(f.get("status"));
                        if let Some(x) = summary.iter_mut().find(|x| x.0 == st) {
                            x.1 += 1;
                        }
                    }
                }
                out.push((k.clone(), e));
            }
        }
        Json::Object(out.into_iter().collect())
    };
    let screens = part("screens", &SCREEN_FIELDS, false, &mut summary);
    let elements = part("elements", &ELEMENT_FIELDS, true, &mut summary);
    let assets = part("assets", &ASSET_FIELDS, false, &mut summary);
    let mut native: Vec<(Box<str>, Json)> = Vec::new();
    let mut native_summary = [("found", 0usize), ("missing", 0), ("ambiguous", 0)];
    if let Some(m) = tracker.get("screens").and_then(Json::as_object) {
        for (screen, st) in m.iter() {
            let list: Vec<&Json> = st
                .get("native")
                .and_then(Json::as_array)
                .map(|a| a.iter().filter(|x| x.as_str().is_some()).collect())
                .unwrap_or_default();
            if list.is_empty() {
                continue;
            }
            let results: Vec<Json> = list
                .into_iter()
                .map(|n| {
                    let r = lookup(t, n);
                    let st = jsonv::js_string(r.get("status"));
                    if let Some(x) = native_summary.iter_mut().find(|x| x.0 == st) {
                        x.1 += 1;
                    }
                    r
                })
                .collect();
            native.push((screen.clone(), Json::Array(results)));
        }
    }
    let counts = |list: &[(&str, usize)]| {
        let mut o = Obj::new();
        for (k, v) in list {
            o.put(k, int(*v));
        }
        o.build()
    };
    let index_info = index.map_or(Json::Null, |i| {
        Obj::new()
            .set("date", s(&i.date))
            .set("assets", int(i.assets.len()))
            .set("classes", int(i.classes.len()))
            .build()
    });
    Resolution(
        Obj::new()
            .set("index", index_info)
            .set("screens", screens)
            .set("elements", elements)
            .set("assets", assets)
            .set("native", Json::Object(native.into_iter().collect()))
            .set("summary", counts(&summary))
            .set("nativeSummary", counts(&native_summary))
            .build(),
    )
}

/// The console lines of `tux unreal resolve`.
pub fn resolve_lines(r: &Resolution) -> Vec<String> {
    let mut out = Vec::new();
    let line = |out: &mut Vec<String>, where_: &str, k: &str, e: &Json| {
        let fields: Vec<String> = e
            .get("fields")
            .and_then(Json::as_object)
            .map(|m| {
                m.iter()
                    .map(|(fk, x)| {
                        let mut t = format!(
                            "{fk}={} ({}",
                            jsonv::js_string(x.get("name")),
                            jsonv::js_string(x.get("status"))
                        );
                        if truthy(x.get("path")) {
                            t.push(' ');
                            t.push_str(&jsonv::js_string(x.get("path")));
                        } else if truthy(x.get("file")) {
                            t.push(' ');
                            t.push_str(&jsonv::js_string(x.get("file")));
                            if truthy(x.get("line")) {
                                t.push(':');
                                t.push_str(&jsonv::js_string(x.get("line")));
                            }
                        }
                        if truthy(x.get("count")) {
                            t.push_str(&format!(
                                ", {} candidates",
                                jsonv::js_string(x.get("count"))
                            ));
                        }
                        t.push(')');
                        t
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.push(format!(
            "  {} {where_} {k}: {}",
            crate::js::pad_end(&jsonv::js_string(e.get("status")), 9),
            fields.join(", ")
        ));
    };
    for (part, label) in [
        ("screens", "screen"),
        ("elements", "element"),
        ("assets", "asset"),
    ] {
        if let Some(m) = r.0.get(part).and_then(Json::as_object) {
            for (k, e) in m.iter() {
                line(&mut out, label, k, e);
            }
        }
    }
    if let Some(m) = r.0.get("native").and_then(Json::as_object) {
        for (screen, list) in m.iter() {
            for x in list.as_array().map_or(&[][..], Vec::as_slice) {
                let status = jsonv::js_string(x.get("status"));
                let tail = if status == "found" {
                    let p = if truthy(x.get("path")) {
                        x.get("path")
                    } else {
                        x.get("file")
                    };
                    let line = if truthy(x.get("line")) {
                        format!(":{}", jsonv::js_string(x.get("line")))
                    } else {
                        String::new()
                    };
                    format!(" -> {}{line}", jsonv::js_string(p))
                } else if status == "ambiguous" {
                    let c: Vec<String> = get_list(x, "candidates")
                        .iter()
                        .map(|c| {
                            jsonv::js_string(if truthy(c.get("path")) {
                                c.get("path")
                            } else {
                                c.get("file")
                            })
                        })
                        .take(3)
                        .collect();
                    format!(" ({}: {})", jsonv::js_string(x.get("count")), c.join(", "))
                } else {
                    String::new()
                };
                out.push(format!(
                    "  {} native {screen}: {}{tail}",
                    crate::js::pad_end(&status, 9),
                    jsonv::js_string(x.get("name"))
                ));
            }
        }
    }
    out.push(format!(
        "bindings: {}; tracker native: {}",
        jsonv::compact(r.0.get("summary").unwrap_or(&Json::Null)),
        jsonv::compact(r.0.get("nativeSummary").unwrap_or(&Json::Null))
    ));
    out
}

/// The provenance plan (`provenancePlan`): for each provenance key bound to a game asset, the
/// metadata tags that an integration agent sets in the game. The tool sets nothing in the game.
pub fn provenance_plan(project: &Project, index: Option<&UnrealIndex>, date: &str) -> Json {
    let bindings = project
        .read_json_quiet("bindings/unreal.json")
        .unwrap_or_else(|| Json::Object(Default::default()));
    let provenance = project
        .read_json(project.provenance_file(), MAX_AUTHORED_FILE)
        .ok()
        .flatten()
        .unwrap_or_else(|| Json::Object(Default::default()));
    let tables = index.map(Tables::new);
    let t = tables.as_ref();
    let mut recs: HashMap<String, &Json> = HashMap::new();
    for r in get_list(&provenance, "assets") {
        if let Some(m) = r.get("match").filter(|v| truthy(Some(v))) {
            recs.insert(jsonv::js_string(Some(m)), r);
        }
    }
    for r in get_list(&provenance, "elements") {
        if let Some(m) = r.get("selector").filter(|v| truthy(Some(v))) {
            recs.insert(jsonv::js_string(Some(m)), r);
        }
    }
    let pid = project.id();
    let mut items = Vec::new();
    let mut skipped = Vec::new();
    if let Some(m) = bindings.get("assets").and_then(Json::as_object) {
        for (key, b) in m.iter() {
            let asset = match b {
                Json::String(_) => Some(b.clone()),
                Json::Object(_) => b.get("asset").cloned(),
                _ => None,
            }
            .filter(|a| truthy(Some(a)));
            let Some(asset) = asset else {
                skipped.push(
                    Obj::new()
                        .set("key", s(key))
                        .set("reason", s("no asset name"))
                        .build(),
                );
                continue;
            };
            let rec = recs.get(key.as_ref()).copied();
            let r = lookup(t, &asset);
            let mut resolved = Obj::new()
                .set("status", r.get("status").cloned().unwrap_or(Json::Null))
                .set("path", or_null(r.get("path")));
            if let Some(c) = r.get("candidates").filter(|v| truthy(Some(v))) {
                resolved.put("candidates", c.clone());
            }
            let prov = rec.and_then(|x| x.get("provenance")).cloned();
            let note = if matches!(b, Json::Object(_)) {
                or_empty(b.get("note"))
            } else {
                s("")
            };
            items.push(
                Obj::new()
                    .set("key", s(key))
                    .set("asset", asset)
                    .set(
                        "provenance",
                        if rec.is_some() {
                            prov.clone().unwrap_or(Json::Null)
                        } else {
                            Json::Null
                        },
                    )
                    .set(
                        "standsFor",
                        rec.map_or(Json::Null, |x| or_null(x.get("standsFor"))),
                    )
                    .set("resolved", resolved)
                    .set(
                        "tags",
                        Obj::new()
                            .set(
                                "TurboUX.Provenance",
                                if rec.is_some() {
                                    prov.unwrap_or(Json::Null)
                                } else {
                                    s("unknown")
                                },
                            )
                            .set("TurboUX.Id", s(&format!("{pid}:{key}"))),
                    )
                    .set("note", note)
                    .build(),
            );
            if rec.is_none() {
                skipped.push(
                    Obj::new()
                        .set("key", s(key))
                        .set(
                            "reason",
                            s("no provenance record with this match or selector: tag value \"unknown\""),
                        )
                        .build(),
                );
            }
        }
    }
    if let Some(m) = bindings.get("elements").and_then(Json::as_object) {
        for (id, b) in m.iter() {
            let Some(asset) = (match b {
                Json::Object(_) => b.get("asset").filter(|v| truthy(Some(v))),
                _ => None,
            }) else {
                continue;
            };
            let r = lookup(t, asset);
            items.push(
                Obj::new()
                    .set("key", s(id))
                    .set("asset", asset.clone())
                    .set("provenance", Json::Null)
                    .set("standsFor", Json::Null)
                    .set(
                        "resolved",
                        Obj::new()
                            .set("status", r.get("status").cloned().unwrap_or(Json::Null))
                            .set("path", or_null(r.get("path"))),
                    )
                    .set(
                        "tags",
                        Obj::new().set("TurboUX.Id", s(&format!("{pid}:{id}"))),
                    )
                    .set("note", or_empty(b.get("note")))
                    .build(),
            );
        }
    }
    let found = items
        .iter()
        .filter(|i| {
            i.get("resolved")
                .and_then(|r| r.get("status"))
                .and_then(Json::as_str)
                == Some("found")
        })
        .count();
    let n = items.len();
    Obj::new()
        .set("format", s(PLAN_FORMAT))
        .set("version", Json::from(1u64))
        .set("date", s(date))
        .set("project", s(pid))
        .set(
            "note",
            s("Plan for an integration agent. Set each tag as asset metadata in the game editor. TurboUX sets nothing in the game."),
        )
        .set("items", Json::Array(items))
        .set("skipped", Json::Array(skipped))
        .set(
            "summary",
            Obj::new().set("items", int(n)).set("found", int(found)),
        )
        .build()
}

fn or_null(v: Option<&Json>) -> Json {
    match v {
        Some(x) if truthy(Some(x)) => x.clone(),
        _ => Json::Null,
    }
}

fn or_empty(v: Option<&Json>) -> Json {
    match v {
        Some(x) if truthy(Some(x)) => x.clone(),
        _ => s(""),
    }
}

/// The milliseconds of a file time as the reference writes them: `new Date(st.mtimeMs)`, where
/// `mtimeMs` is the float `sec * 1000 + nsec / 1e6` and `Date` truncates it. The float sum
/// rounds a time a few hundred nanoseconds below a millisecond up to it; an exact truncation
/// of the duration gave 1 ms less for those times.
fn mtime_ms(d: std::time::Duration) -> u64 {
    let ms = d.as_secs() as f64 * 1000.0 + f64::from(d.subsec_nanos()) / 1e6;
    ms.trunc() as u64
}

#[cfg(test)]
mod tests {

    #[test]
    fn file_times_truncate_as_node_does() {
        use std::time::Duration;
        // Values printed by Node: new Date(sec * 1e3 + nsec / 1e6).getTime().
        assert_eq!(
            mtime_ms(Duration::new(1_752_135_566, 768_900_000)),
            1_752_135_566_768
        );
        assert_eq!(
            mtime_ms(Duration::new(1_752_135_566, 768_999_900)),
            1_752_135_566_769
        );
        assert_eq!(
            mtime_ms(Duration::new(1_741_774_073, 981_624_900)),
            1_741_774_073_981
        );
        assert_eq!(mtime_ms(Duration::new(1, 500_000)), 1_000);
        assert_eq!(mtime_ms(Duration::ZERO), 0);
    }
    use super::*;

    #[test]
    fn patterns_compile() {
        let _ = macro_re();
        let _ = object_path_re();
        let _ = keyword_re();
        let _ = decl_re();
    }

    #[test]
    fn header_scan_finds_declarations() {
        let text = b"#pragma once\nUCLASS(Blueprintable, meta=(A=\"(x)\"))\nclass GAME_API UMyWidget : public UUserWidget\n{\n};\nUENUM()\nenum class EMode : uint8 { A };\nUSTRUCT() struct FRow {};\n";
        let d = scan_header(text);
        let names: Vec<(&str, &str, usize)> = d
            .iter()
            .map(|x| (x.name.as_str(), x.kind.as_str(), x.line))
            .collect();
        assert_eq!(
            names,
            vec![
                ("UMyWidget", "UCLASS", 2),
                ("EMode", "UENUM", 6),
                ("FRow", "USTRUCT", 8)
            ]
        );
    }

    #[test]
    fn hostile_headers_do_not_hang() {
        let mut text = b"UCLASS(".to_vec();
        text.extend(std::iter::repeat_n(b'(', 100_000));
        assert!(scan_header(&text).is_empty());
        assert!(scan_header(b"").is_empty());
        assert!(scan_header(&[0xff, 0xfe, b'U']).is_empty());
    }

    #[test]
    fn names_parse() {
        assert_eq!(
            parse_name("/Game/UI/WBP_Menu.WBP_Menu"),
            ("WBP_Menu".to_owned(), Some("ui/wbp_menu".to_owned()))
        );
        assert_eq!(parse_name("Content/UI/WBP_A.uasset").0, "WBP_A");
        assert_eq!(parse_name("MyHeader.h").0, "MyHeader.h");
    }
}
