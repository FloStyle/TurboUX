//! The one audited path function of the store.
//!
//! A project-relative name goes through two checks:
//!
//! 1. [`ProjectPath::new`] (text only): `/` separated segments of printable ASCII; no empty
//!    segment, no `.` or `..`, no absolute path, no drive letter, no `\`, no `:` (alternate data
//!    streams), none of `< > " | ? *`, no trailing dot or space, no leading space, no reserved
//!    device name of Windows (`CON`, `NUL`, `COM1`, `LPT1`, ... with any extension), 255 bytes
//!    per segment and 512 bytes in all. Non-ASCII text is refused, which also refuses Unicode
//!    look-alikes of `.`, `/` and `\`.
//! 2. [`resolve_under`] (file system): every existing component is checked with
//!    `symlink_metadata`; a symbolic link or a junction is resolved and must stay inside the
//!    project folder; then the deepest existing ancestor is canonicalized and compared with the
//!    canonical root.
//!
//! Limit: a link created between the check and the use (a race with another local process) is
//! not detected. The store owns the project folder; other writers are trusted tools.

use std::fmt;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use crate::error::{CoreError, CoreResult};

/// Longest project-relative name, in bytes.
pub const MAX_PATH_BYTES: usize = 512;
/// Longest segment, in bytes.
pub const MAX_SEGMENT_BYTES: usize = 255;

const RESERVED: [&str; 7] = ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "CLOCK$"];

/// True for a reserved device name of Windows, with or without an extension (`nul.json`).
pub fn is_reserved_device_name(segment: &str) -> bool {
    let stem = segment
        .split('.')
        .next()
        .unwrap_or(segment)
        .trim_end_matches(' ');
    let upper = stem.to_ascii_uppercase();
    if RESERVED.contains(&upper.as_str()) {
        return true;
    }
    let b = upper.as_bytes();
    b.len() == 4
        && (b.starts_with(b"COM") || b.starts_with(b"LPT"))
        && b.get(3).is_some_and(u8::is_ascii_digit)
}

/// Why a segment is refused, or `None` for a valid segment.
pub fn segment_problem(segment: &str) -> Option<&'static str> {
    if segment.is_empty() {
        return Some("empty part");
    }
    if segment == "." || segment == ".." {
        return Some("dot part");
    }
    if segment.len() > MAX_SEGMENT_BYTES {
        return Some("part longer than 255 bytes");
    }
    if !segment.bytes().all(|c| (0x20..=0x7e).contains(&c)) {
        return Some("character outside printable ASCII");
    }
    if segment.bytes().any(|c| b"<>:\"|?*\\".contains(&c)) {
        return Some("reserved character");
    }
    if segment.ends_with('.') || segment.ends_with(' ') {
        return Some("trailing dot or space");
    }
    if segment.starts_with(' ') {
        return Some("leading space");
    }
    if is_reserved_device_name(segment) {
        return Some("reserved device name");
    }
    None
}

/// A checked project-relative name (`ids/shop.json`). See the module doc for the rules.
#[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ProjectPath(String);

impl ProjectPath {
    /// Checks a name. Fails with [`CoreError::PathRefused`] and the reason.
    pub fn new(name: &str) -> CoreResult<Self> {
        if name.is_empty() {
            return Err(CoreError::PathRefused("empty name".to_owned()));
        }
        if name.len() > MAX_PATH_BYTES {
            return Err(CoreError::PathRefused(format!(
                "name longer than {MAX_PATH_BYTES} bytes"
            )));
        }
        if name.starts_with('/') {
            return Err(CoreError::PathRefused("absolute name".to_owned()));
        }
        for segment in name.split('/') {
            if let Some(problem) = segment_problem(segment) {
                return Err(CoreError::PathRefused(format!(
                    "{problem} in {}",
                    short(name)
                )));
            }
        }
        Ok(ProjectPath(name.to_owned()))
    }

    /// Joins checked segments (`["screens", screen, "screen.json"]`).
    pub fn join(parts: &[&str]) -> CoreResult<Self> {
        ProjectPath::new(&parts.join("/"))
    }

    /// A child of this name.
    pub fn child(&self, segment: &str) -> CoreResult<Self> {
        ProjectPath::new(&format!("{}/{segment}", self.0))
    }

    /// The name text.
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The segments.
    pub fn segments(&self) -> impl Iterator<Item = &str> {
        self.0.split('/')
    }

    /// The last segment.
    pub fn file_name(&self) -> &str {
        self.0.rsplit('/').next().unwrap_or(&self.0)
    }

    /// The parent name, or `None` at the top level.
    pub fn parent(&self) -> Option<ProjectPath> {
        self.0
            .rsplit_once('/')
            .map(|(p, _)| ProjectPath(p.to_owned()))
    }
}

impl fmt::Debug for ProjectPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "ProjectPath({:?})", self.0)
    }
}

impl fmt::Display for ProjectPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

fn short(s: &str) -> String {
    let t: String = s
        .chars()
        .take(80)
        .map(|c| if c.is_control() { '?' } else { c })
        .collect();
    format!("{t:?}")
}

/// Turns a checked name into an absolute path under `root` and refuses any result that a
/// link takes out of `root`.
///
/// `root` must be canonical (`fs::canonicalize`). The result may not exist yet; its existing
/// ancestors are inside `root`. Fails with [`CoreError::PathRefused`] for an escape and
/// [`CoreError::Io`] when the file system cannot answer.
pub fn resolve_under(root: &Path, rel: &ProjectPath) -> CoreResult<PathBuf> {
    let mut path = root.to_path_buf();
    let mut deepest = root.to_path_buf();
    let mut exists = true;
    for segment in rel.segments() {
        path.push(segment);
        if !exists {
            continue;
        }
        match std::fs::symlink_metadata(&path) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    let target = std::fs::canonicalize(&path)
                        .map_err(|e| CoreError::io("resolve", &path, e))?;
                    if !target.starts_with(root) {
                        return Err(CoreError::PathRefused(format!(
                            "a link in {rel} leaves the project folder"
                        )));
                    }
                }
                deepest.clone_from(&path);
            }
            Err(e) if e.kind() == ErrorKind::NotFound => exists = false,
            Err(e) => return Err(CoreError::io("inspect", &path, e)),
        }
    }
    let canonical =
        std::fs::canonicalize(&deepest).map_err(|e| CoreError::io("resolve", &deepest, e))?;
    if !canonical.starts_with(root) {
        return Err(CoreError::PathRefused(format!(
            "{rel} resolves outside the project folder"
        )));
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hostile_names_are_refused() {
        for bad in [
            "",
            "/etc/passwd",
            "..",
            "../x",
            "a/../b",
            "a/./b",
            "a//b",
            "a/",
            "..\\x",
            "a\\b",
            "C:\\x",
            "C:/x",
            "c:x",
            "\\\\?\\C:\\x",
            "//server/share",
            "CON",
            "con.json",
            "aux",
            "Nul.txt",
            "COM1",
            "lpt9.log",
            "CONIN$",
            "file.json:stream",
            "file.json::$DATA",
            "name.",
            "name ",
            " name",
            "a*b",
            "a?b",
            "a|b",
            "a\"b",
            "a<b",
            "a\u{0}b",
            "a\nb",
            "\u{2025}/x",
            "\u{ff0e}\u{ff0e}/x",
            "a\u{2215}b",
            "a\u{ff0f}b",
            "caf\u{e9}",
        ] {
            assert!(ProjectPath::new(bad).is_err(), "{bad:?} must be refused");
        }
        assert!(ProjectPath::new(&"a/".repeat(300)).is_err());
        assert!(ProjectPath::new(&"a".repeat(256)).is_err());
    }

    #[test]
    fn plain_names_pass() {
        for ok in [
            "project.json",
            "ids/_shared.json",
            "screens/store.offer/rev-2/contract.json",
            "golden/home.main.geom.json",
            "concepts/shop/c-1a2b3c4d/image.png",
            "console.json",
            "com10.txt",
            ".turboux/jobs.json",
        ] {
            assert!(ProjectPath::new(ok).is_ok(), "{ok:?} must pass");
        }
    }
}
