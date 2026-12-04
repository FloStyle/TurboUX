//! `split`: turn a single-file HTML page into a project folder (`tux/commands/split.mjs`).
//!
//! Re-runnable: on a newer page it rewrites only the files it owns and reports which styles and
//! modules changed. It never touches files of other owners (states, ids, provenance, rules) and
//! keeps hand edits in `project.json`. Three-way rule per owned file (base = the sha256 that the
//! last split recorded in `project.json`): only the page changed -> take the page; only the
//! project changed -> keep the project file; both changed -> conflict: stop and write nothing,
//! unless `--ours` or `--theirs` names the file.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use turboux_core::storage::{resolve_under, ProjectPath};

use crate::build::list_files;
use crate::chunks::compile_groups;
use crate::error::{BuildError, BuildResult};
use crate::js::{self, JsObject, JsValue};
use crate::legacy_html::{assemble_split, sha256_hex, split_html, split_html_by_declaration, Kind};
use crate::project::{default_manifest, read_limited, validate_manifest, MAX_JSON};

/// Folders that split owns completely: it may delete files in them.
const OWNED_DIRS: [&str; 3] = ["styles", "modules", "embedded"];
/// Largest source page.
pub const MAX_SOURCE: u64 = turboux_core::validate::MAX_SOURCE_PAGE as u64;

/// Options of a split (the flags of `tux split`).
#[derive(Clone, Debug, Default)]
pub struct SplitOptions {
    /// The page; default: `project.json` `source.path`.
    pub from: Option<PathBuf>,
    /// The project folder.
    pub project: PathBuf,
    /// ID of a new project (default: the folder name without its extension).
    pub id: Option<String>,
    /// Title of a new project (default: the ID).
    pub title: Option<String>,
    /// Stage selector of a new project (default `#stage`).
    pub stage: Option<String>,
    /// Copy the asset folders next to the page (`--no-assets` turns it off).
    pub assets: bool,
    /// Check and report, write nothing.
    pub dry_run: bool,
    /// `file` or `declaration`; default: the granularity of the last split.
    pub granularity: Option<String>,
    /// Group rules file; default `<project>/split.groups.json`.
    pub groups: Option<PathBuf>,
    /// Conflicts resolved by keeping the project file (`all`, a path, a file name).
    pub ours: Vec<String>,
    /// Conflicts resolved by taking the page.
    pub theirs: Vec<String>,
    /// Write the absolute page path into `source.path`.
    pub set_source_path: bool,
    /// The date written in `source.splitAt` (ISO 8601).
    pub now: String,
}

/// Change report of the owned parts (`diffParts`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PartsDiff {
    /// Same name, same content.
    pub unchanged: Vec<String>,
    /// Same name, new content.
    pub changed: Vec<String>,
    /// New parts.
    pub added: Vec<String>,
    /// Parts that the page no longer has.
    pub removed: Vec<String>,
    /// `(from, to, content changed)`.
    pub renamed: Vec<(String, String, bool)>,
}

/// Facts of the asset copy.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AssetCopy {
    /// Files added.
    pub added: u64,
    /// Files changed.
    pub changed: u64,
    /// Files removed.
    pub removed: u64,
    /// Files in the source folders.
    pub files: u64,
    /// Their bytes.
    pub bytes: u64,
}

/// The result of a split.
#[derive(Clone, Debug, Default)]
pub struct SplitReport {
    /// Exit code: 0, or 1 on conflicts (nothing written then).
    pub code: u8,
    /// The report lines of the reference.
    pub lines: Vec<String>,
    /// sha256 of the page.
    pub sha256: String,
    /// Change report (when the project had parts).
    pub diff: PartsDiff,
    /// Files written.
    pub written: u64,
    /// Stale files deleted.
    pub deleted: u64,
    /// Asset copy facts.
    pub assets: AssetCopy,
    /// Files kept from the project.
    pub kept: Vec<String>,
    /// Granularity used.
    pub granularity: String,
    /// `(file, why)` of each conflict.
    pub conflicts: Vec<(String, String)>,
}

/// Compares the new parts with the files on disk (`diffParts`): by name first, then by content
/// hash (a renamed banner), then by number prefix (renamed and edited).
pub fn diff_parts(prev: &[(String, String)], next: &[(String, String)]) -> PartsDiff {
    let mut res = PartsDiff::default();
    let mut prev_left: Vec<(String, String)> = prev.to_vec();
    let mut next_left = Vec::new();
    for (f, h) in next {
        if let Some(i) = prev_left.iter().position(|(pf, _)| pf == f) {
            if prev_left.get(i).is_some_and(|(_, ph)| ph == h) {
                res.unchanged.push(f.clone());
            } else {
                res.changed.push(f.clone());
            }
            prev_left.remove(i);
        } else {
            next_left.push((f.clone(), h.clone()));
        }
    }
    let mut later = Vec::new();
    for (f, h) in next_left {
        if let Some(i) = prev_left.iter().position(|(_, ph)| *ph == h) {
            let (from, _) = prev_left.remove(i);
            res.renamed.push((from, f, false));
        } else {
            later.push(f);
        }
    }
    // f.replace(/^(\w+\/\d+)_.*\.(\w+)$/, '$1.$2')
    let key = |f: &str| -> String {
        let word =
            |s: &str| !s.is_empty() && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_');
        if let Some((folder, rest)) = f.split_once('/') {
            if let (Some((num, tail)), Some((_, ext))) = (rest.split_once('_'), f.rsplit_once('.'))
            {
                if word(folder)
                    && !num.is_empty()
                    && num.bytes().all(|c| c.is_ascii_digit())
                    && word(ext)
                    && tail.contains('.')
                {
                    return format!("{folder}/{num}.{ext}");
                }
            }
        }
        f.to_owned()
    };
    for f in later {
        let kf = key(&f);
        if let Some(i) = prev_left.iter().position(|(pf, _)| key(pf) == kf) {
            let (from, _) = prev_left.remove(i);
            res.renamed.push((from, f, true));
        } else {
            res.added.push(f);
        }
    }
    res.removed.extend(prev_left.into_iter().map(|(f, _)| f));
    res
}

/// True when a `--ours` / `--theirs` list names a file (`namedIn`): `all`, the path, the file
/// name, or the file name without its extension.
pub fn named_in(list: &[String], file: &str) -> bool {
    let base = file.rsplit('/').next().unwrap_or(file);
    let stem = base
        .rfind('.')
        .map_or(base, |i| base.get(..i).unwrap_or(base));
    list.iter()
        .any(|x| x == "all" || x == file || x == base || x == stem)
}

/// The sha of the last split for a file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Base {
    /// No record.
    Absent,
    /// A recorded sha.
    Sha(String),
    /// A record that is not a text.
    Other,
}

/// The plan for one owned file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    /// Write the page version.
    Write,
    /// Keep the project file.
    Keep,
    /// Same bytes.
    Same,
    /// Changed on both sides.
    Conflict,
}

/// Three-way decision for one owned file (`decide`).
pub fn decide(base: &Base, disk: Option<&str>, page: &str) -> Decision {
    let Some(disk) = disk else {
        return Decision::Write;
    };
    if disk == page {
        return Decision::Same;
    }
    match base {
        Base::Absent => Decision::Write,
        Base::Sha(b) if b == disk => Decision::Write,
        Base::Sha(b) if b == page => Decision::Keep,
        _ => Decision::Conflict,
    }
}

/// Lexical absolute path (`path.resolve`): `.` and `..` resolved, no disk access.
pub fn resolve_path(p: &Path) -> PathBuf {
    use std::path::Component;
    let abs = crate::project::absolute(p);
    let mut out = PathBuf::new();
    for c in abs.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// `path.relative(from, to)` with `/` separators.
fn relative(from: &Path, to: &Path) -> String {
    let a: Vec<_> = from.components().collect();
    let b: Vec<_> = to.components().collect();
    let same = |x: &std::path::Component<'_>, y: &std::path::Component<'_>| {
        x.as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case(&y.as_os_str().to_string_lossy())
    };
    let mut i = 0;
    while i < a.len() && i < b.len() && a.get(i).zip(b.get(i)).is_some_and(|(x, y)| same(x, y)) {
        i += 1;
    }
    if i == 0 {
        return to.to_string_lossy().replace('\\', "/");
    }
    let mut parts: Vec<String> = Vec::new();
    for _ in i..a.len() {
        parts.push("..".to_owned());
    }
    for c in b.iter().skip(i) {
        parts.push(c.as_os_str().to_string_lossy().into_owned());
    }
    parts.join("/")
}

fn sha_file(p: &Path) -> BuildResult<Option<String>> {
    if !p.is_file() {
        return Ok(None);
    }
    Ok(Some(sha256_hex(&read_limited(p, MAX_SOURCE)?)))
}

/// Writes only when the bytes differ, so an unchanged file keeps its date. True when the file
/// is (or would be, in a dry run) written.
fn write_if_changed(file: &Path, bytes: &[u8], dry: bool) -> BuildResult<bool> {
    if file.is_file() {
        let old = read_limited(file, MAX_SOURCE)?;
        if old == bytes {
            return Ok(false);
        }
    }
    if !dry {
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent).map_err(|e| BuildError::io("write", parent, e))?;
        }
        std::fs::write(file, bytes).map_err(|e| BuildError::io("write", file, e))?;
    }
    Ok(true)
}

fn join_rel(root: &Path, rel: &str) -> PathBuf {
    let mut p = root.to_path_buf();
    for seg in rel.split('/') {
        p.push(seg);
    }
    p
}

/// Runs a split (`run` of `split.mjs`). Fails with the message of the reference; conflicts are
/// not a failure: the report has code 1 and nothing is written.
// One function in the order of the reference, so a review can compare it step by step.
#[allow(clippy::too_many_lines)]
pub fn split_project(opts: &SplitOptions) -> BuildResult<SplitReport> {
    let proj = resolve_path(&opts.project);
    let manifest_file = proj.join("project.json");
    let is_new = !manifest_file.is_file();
    let mut manifest: JsValue = if is_new {
        JsValue::Null
    } else {
        js::parse(
            &read_limited(&manifest_file, MAX_JSON as u64)?,
            MAX_JSON,
            "project.json",
        )?
    };
    let from = match &opts.from {
        Some(f) => f.clone(),
        None => match manifest.get("source").get("path") {
            JsValue::Str(s) if !s.is_empty() => PathBuf::from(s),
            _ => {
                return Err(BuildError::fail(
                    "missing --from <page.html> (and project.json has no source.path)",
                ))
            }
        },
    };
    let src = resolve_path(&from);
    let dry = opts.dry_run;
    if !src.exists() {
        return Err(BuildError::fail(format!(
            "source not found: {}",
            src.display()
        )));
    }
    let last_split = manifest.get("split").clone();
    let granularity = opts.granularity.clone().unwrap_or_else(|| {
        let g = last_split.get("granularity");
        if g.truthy() {
            g.to_js_string()
        } else {
            "file".to_owned()
        }
    });
    if granularity != "file" && granularity != "declaration" {
        return Err(BuildError::fail(format!(
            "--granularity must be file or declaration, not \"{granularity}\""
        )));
    }
    let buf = read_limited(&src, MAX_SOURCE)?;
    let src_sha = sha256_hex(&buf);
    let mut groups_file: Option<PathBuf> = None;
    let split = if granularity == "declaration" {
        let gf = opts
            .groups
            .as_ref()
            .map_or_else(|| proj.join("split.groups.json"), |g| resolve_path(g));
        if !gf.is_file() {
            return Err(BuildError::fail(format!(
                "--granularity declaration needs {}",
                gf.display()
            )));
        }
        let doc = js::parse(
            &read_limited(&gf, MAX_JSON as u64)?,
            MAX_JSON,
            "split.groups.json",
        )?;
        let rules = compile_groups(&doc)?;
        groups_file = Some(gf);
        split_html_by_declaration(&buf, &rules)?
    } else {
        split_html(&buf)?
    };
    // Prove the round trip in memory before a single byte is written.
    let back_ok = assemble_split(&split).is_ok_and(|back| back == buf);
    if !back_ok {
        return Err(BuildError::fail(
            "internal error: split + assemble does not give the source bytes back; nothing written",
        ));
    }

    // The project folder as a root for project paths (it may not exist yet).
    let root = std::fs::canonicalize(&proj).unwrap_or_else(|_| proj.clone());
    let owned =
        |rel: &str| -> BuildResult<PathBuf> { Ok(resolve_under(&root, &ProjectPath::new(rel)?)?) };

    // Previous state of the owned files, for the change report.
    let mut prev: Vec<(String, String)> = Vec::new();
    for d in ["styles", "modules"] {
        for rel in list_files(&root.join(d))? {
            let k = format!("{d}/{rel}");
            let sha = sha256_hex(&read_limited(&join_rel(&root, &k), MAX_SOURCE)?);
            prev.push((k, sha));
        }
    }
    let next: Vec<(String, String)> = split
        .parts
        .iter()
        .map(|p| (p.file.clone(), sha256_hex(&p.content)))
        .collect();
    let diff = diff_parts(&prev, &next);

    if is_new {
        let base = proj
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let stem = match base.rfind('.') {
            Some(i) => base.get(..i).unwrap_or(&base).to_owned(),
            None => base.clone(),
        };
        let id = opts.id.clone().filter(|s| !s.is_empty()).unwrap_or(stem);
        let title = opts
            .title
            .clone()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| id.clone());
        let stage = opts
            .stage
            .clone()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "#stage".to_owned());
        manifest = default_manifest(&id, &title, &stage, &opts.now);
    }
    let shell_name = match manifest.get("shell") {
        JsValue::Str(s) if !s.is_empty() => s.clone(),
        _ => "shell.html".to_owned(),
    };
    let shell_sha = sha256_hex(&split.shell);

    // Three-way check of each owned text file against the sha of the last split.
    let mut base: HashMap<String, Base> = HashMap::new();
    for p in last_split.get("parts").as_array().unwrap_or(&[]) {
        let f = p.get("file").to_js_string();
        let b = match p.get("sha256") {
            JsValue::Undefined => Base::Absent,
            JsValue::Str(s) => Base::Sha(s.clone()),
            _ => Base::Other,
        };
        base.insert(f, b);
    }
    let last_shell = last_split.get("shell");
    if last_shell.truthy() {
        base.insert(
            shell_name.clone(),
            last_shell
                .as_str()
                .map_or(Base::Other, |s| Base::Sha(s.to_owned())),
        );
    }
    let base_of = |f: &str| base.get(f).cloned().unwrap_or(Base::Absent);
    let root_exists = root.is_dir();
    let disk_sha = |rel: &str| -> BuildResult<Option<String>> {
        if !root_exists {
            return Ok(None);
        }
        sha_file(&owned(rel)?)
    };
    let mut plan: Vec<(String, Decision)> = Vec::new();
    let mut conflicts: Vec<(String, String)> = Vec::new();
    let resolve_conflict = |file: &str, why: &str, conflicts: &mut Vec<(String, String)>| {
        if named_in(&opts.ours, file) {
            return Decision::Keep;
        }
        if named_in(&opts.theirs, file) {
            return Decision::Write;
        }
        conflicts.push((file.to_owned(), why.to_owned()));
        Decision::Conflict
    };
    for (file, sha) in next
        .iter()
        .chain(std::iter::once(&(shell_name.clone(), shell_sha.clone())))
    {
        let mut d = decide(&base_of(file), disk_sha(file)?.as_deref(), sha);
        if d == Decision::Conflict {
            d = resolve_conflict(
                file,
                "changed in the project and in the page since the last split",
                &mut conflicts,
            );
        }
        plan.push((file.clone(), d));
    }
    // A file that the page no longer has, but that the project changed since the last split.
    let mut keep_set: HashSet<String> = split.parts.iter().map(|p| p.file.clone()).collect();
    for (n, _) in split.embedded.iter() {
        keep_set.insert(format!("embedded/{n}"));
    }
    let mut stale_keep: Vec<String> = Vec::new();
    for d in ["styles", "modules"] {
        for rel in list_files(&root.join(d))? {
            let k = format!("{d}/{rel}");
            if keep_set.contains(&k) || !base.contains_key(&k) {
                continue;
            }
            let disk = sha_file(&join_rel(&root, &k))?;
            let same =
                matches!(base_of(&k), Base::Sha(ref b) if disk.as_deref() == Some(b.as_str()));
            if !same {
                let r = resolve_conflict(
                    &k,
                    "removed from the page, changed in the project",
                    &mut conflicts,
                );
                if r != Decision::Write {
                    stale_keep.push(k);
                }
            }
        }
    }
    let mut report = SplitReport {
        sha256: src_sha.clone(),
        granularity: granularity.clone(),
        ..SplitReport::default()
    };
    let src_text = src.display().to_string();
    if !conflicts.is_empty() {
        report.lines.push(format!(
            "split {src_text}: {} conflict(s), nothing written",
            conflicts.len()
        ));
        for (f, why) in &conflicts {
            report.lines.push(format!("  conflict  {f}  ({why})"));
        }
        report.lines.push("  Resolve with --ours <file,...|all> (keep the project file) or --theirs <file,...|all> (take the page).".to_owned());
        report.conflicts = conflicts;
        report.code = 1;
        return Ok(report);
    }

    // Manifest: keep what a person set, refresh what split knows.
    let JsValue::Obj(mobj) = &mut manifest else {
        return Err(BuildError::fail("project.json: not a JSON object"));
    };
    let mut source = match mobj.get("source") {
        Some(JsValue::Obj(o)) => o.clone(),
        _ => JsObject::new(),
    };
    let file_name = src
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    source.set("file", file_name.into());
    source.set("sha256", src_sha.as_str().into());
    source.set("splitAt", opts.now.as_str().into());
    if opts.set_source_path {
        source.set("path", src_text.replace('\\', "/").into());
    }
    mobj.set("source", JsValue::Obj(source));
    let mut sp = JsObject::new();
    sp.push("granularity", granularity.as_str().into());
    if let Some(gf) = &groups_file {
        sp.push("groups", relative(&proj, gf).into());
    }
    sp.push("shell", shell_sha.as_str().into());
    let parts_list: Vec<JsValue> = split
        .parts
        .iter()
        .zip(next.iter())
        .map(|(p, (_, sha))| {
            let mut o = JsObject::new();
            o.push("file", p.file.as_str().into());
            #[allow(clippy::cast_precision_loss)]
            o.push("bytes", (p.content.len() as f64).into());
            o.push("sha256", sha.as_str().into());
            JsValue::Obj(o)
        })
        .collect();
    sp.push("parts", JsValue::Arr(parts_list));
    sp.push(
        "embedded",
        JsValue::Arr(
            split
                .embedded
                .sorted_names()
                .into_iter()
                .map(JsValue::Str)
                .collect(),
        ),
    );
    mobj.set("split", JsValue::Obj(sp));
    validate_manifest(&manifest)?;

    if !dry {
        std::fs::create_dir_all(&proj).map_err(|e| BuildError::io("write", &proj, e))?;
    }
    let root = std::fs::canonicalize(&proj).unwrap_or_else(|_| proj.clone());
    let owned =
        |rel: &str| -> BuildResult<PathBuf> { Ok(resolve_under(&root, &ProjectPath::new(rel)?)?) };
    let decision = |f: &str| plan.iter().find(|(x, _)| x == f).map(|(_, d)| *d);
    let kept: Vec<String> = plan
        .iter()
        .filter(|(_, d)| *d == Decision::Keep)
        .map(|(f, _)| f.clone())
        .collect();
    let mut written = 0u64;
    for p in &split.parts {
        if decision(&p.file) == Some(Decision::Write)
            && write_if_changed(&owned(&p.file)?, &p.content, dry)?
        {
            written += 1;
        }
    }
    if decision(&shell_name) == Some(Decision::Write)
        && write_if_changed(&owned(&shell_name)?, &split.shell, dry)?
    {
        written += 1;
    }
    for (name, bytes) in split.embedded.iter() {
        if write_if_changed(&owned(&format!("embedded/{name}"))?, bytes, dry)? {
            written += 1;
        }
    }
    // Delete stale files only inside the folders split owns.
    let mut deleted = 0u64;
    for d in OWNED_DIRS {
        for rel in list_files(&root.join(d))? {
            let k = format!("{d}/{rel}");
            if !keep_set.contains(&k) && !stale_keep.contains(&k) {
                if !dry {
                    let p = join_rel(&root, &k);
                    std::fs::remove_file(&p).map_err(|e| BuildError::io("remove", &p, e))?;
                }
                deleted += 1;
            }
        }
    }
    // Asset folders: mirror the folders next to the page.
    let mut assets = AssetCopy::default();
    if opts.assets {
        let src_dir = src.parent().map(Path::to_path_buf).unwrap_or_default();
        let dirs: Vec<String> = manifest
            .get("assetDirs")
            .as_array()
            .unwrap_or(&[])
            .iter()
            .filter_map(|d| d.as_str().map(str::to_owned))
            .collect();
        for d in dirs {
            let from_dir = src_dir.join(&d);
            if !from_dir.exists() {
                continue;
            }
            let to_dir = root.join(&d);
            let mut have: HashSet<String> = list_files(&to_dir)?.into_iter().collect();
            for rel in list_files(&from_dir)? {
                let a = join_rel(&from_dir, &rel);
                let b = join_rel(&to_dir, &rel);
                assets.files += 1;
                assets.bytes += std::fs::metadata(&a)
                    .map_err(|e| BuildError::io("read", &a, e))?
                    .len();
                if !have.contains(&rel) {
                    assets.added += 1;
                    if !dry {
                        if let Some(parent) = b.parent() {
                            std::fs::create_dir_all(parent)
                                .map_err(|e| BuildError::io("write", parent, e))?;
                        }
                        std::fs::copy(&a, &b).map_err(|e| BuildError::io("copy", &a, e))?;
                    }
                } else if !same_bytes(&a, &b)? {
                    assets.changed += 1;
                    if !dry {
                        std::fs::copy(&a, &b).map_err(|e| BuildError::io("copy", &a, e))?;
                    }
                }
                have.remove(&rel);
            }
            let mut gone: Vec<String> = have.into_iter().collect();
            crate::project::js_sort(&mut gone);
            for rel in gone {
                assets.removed += 1;
                if !dry {
                    let p = join_rel(&to_dir, &rel);
                    std::fs::remove_file(&p).map_err(|e| BuildError::io("remove", &p, e))?;
                }
            }
        }
    }
    if !dry {
        let mut text = js::stringify(&manifest, 2, js::Escape::Plain);
        text.push('\n');
        write_if_changed(&manifest_file, text.as_bytes(), false)?;
    }

    let l = &mut report.lines;
    l.push(format!(
        "{}split {src_text}",
        if dry { "[dry run] " } else { "" }
    ));
    l.push(format!("  source sha256 {src_sha} ({} bytes)", buf.len()));
    l.push(format!(
        "  project {}{}",
        proj.display(),
        if is_new { " (new)" } else { "" }
    ));
    let styles = split.parts.iter().filter(|p| p.kind == Kind::Style).count();
    let scripts = split
        .parts
        .iter()
        .filter(|p| p.kind == Kind::Script)
        .count();
    l.push(format!(
        "  granularity {granularity}; parts: {} ({styles} styles, {scripts} module files), embedded: {}",
        split.parts.len(),
        split.embedded.len()
    ));
    if !prev.is_empty() {
        l.push(format!(
            "  changes: {} changed, {} added, {} removed, {} renamed, {} unchanged",
            diff.changed.len(),
            diff.added.len(),
            diff.removed.len(),
            diff.renamed.len(),
            diff.unchanged.len()
        ));
        for x in &diff.changed {
            l.push(format!("    changed  {x}"));
        }
        for x in &diff.added {
            l.push(format!("    added    {x}"));
        }
        for x in &diff.removed {
            l.push(format!("    removed  {x}"));
        }
        for (from, to, changed) in &diff.renamed {
            l.push(format!(
                "    renamed  {from} -> {to}{}",
                if *changed { " (content changed)" } else { "" }
            ));
        }
    }
    l.push(format!(
        "  files written: {written}, stale files deleted: {deleted}"
    ));
    for k in &kept {
        l.push(format!(
            "    kept     {k} (project change kept{})",
            if named_in(&opts.ours, k) {
                ", --ours"
            } else {
                ""
            }
        ));
    }
    for k in &stale_keep {
        l.push(format!(
            "    kept     {k} (removed from the page, kept by --ours)"
        ));
    }
    if opts.assets {
        l.push(format!(
            "  assets: {} files, {} bytes ({} added, {} changed, {} removed)",
            assets.files, assets.bytes, assets.added, assets.changed, assets.removed
        ));
    }
    report.diff = diff;
    report.written = written;
    report.deleted = deleted;
    report.assets = assets;
    report.kept = kept.into_iter().chain(stale_keep).collect();
    Ok(report)
}

/// True when two files have the same bytes (sizes first, then content).
fn same_bytes(a: &Path, b: &Path) -> BuildResult<bool> {
    let ma = std::fs::metadata(a).map_err(|e| BuildError::io("read", a, e))?;
    let mb = std::fs::metadata(b).map_err(|e| BuildError::io("read", b, e))?;
    if ma.len() != mb.len() {
        return Ok(false);
    }
    Ok(read_limited(a, u64::MAX)? == read_limited(b, u64::MAX)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn three_way_rule() {
        let b = Base::Sha("b".into());
        assert_eq!(decide(&b, None, "p"), Decision::Write);
        assert_eq!(decide(&b, Some("p"), "p"), Decision::Same);
        assert_eq!(decide(&b, Some("b"), "p"), Decision::Write);
        assert_eq!(decide(&b, Some("d"), "b"), Decision::Keep);
        assert_eq!(decide(&b, Some("d"), "p"), Decision::Conflict);
        assert_eq!(decide(&Base::Absent, Some("d"), "p"), Decision::Write);
    }

    #[test]
    fn names() {
        let l = vec!["03_module-b".to_owned()];
        assert!(named_in(&l, "modules/03_module-b.js"));
        assert!(!named_in(&[], "x"));
        assert!(named_in(&["all".to_owned()], "x"));
    }

    #[test]
    fn diff_by_name_hash_and_number() {
        let s = |a: &str, b: &str| (a.to_owned(), b.to_owned());
        let prev = vec![
            s("styles/01_a.css", "1"),
            s("modules/02_b.js", "2"),
            s("modules/03_c.js", "3"),
            s("styles/04_x.css", "4"),
        ];
        let next = vec![
            s("styles/01_a.css", "1"),
            s("modules/02_bb.js", "2"),
            s("modules/03_d.js", "9"),
            s("modules/05_n.js", "5"),
        ];
        let d = diff_parts(&prev, &next);
        assert_eq!(d.unchanged, vec!["styles/01_a.css"]);
        assert_eq!(
            d.renamed,
            vec![
                ("modules/02_b.js".into(), "modules/02_bb.js".into(), false),
                ("modules/03_c.js".into(), "modules/03_d.js".into(), true)
            ]
        );
        assert_eq!(d.added, vec!["modules/05_n.js"]);
        assert_eq!(d.removed, vec!["styles/04_x.css"]);
    }
}
