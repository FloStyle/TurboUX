//! Validation rules of the live project.
//!
//! Every bound of the reference is a named constant here, and every rule is a function that
//! returns [`CoreError`]; nothing panics on input. Lengths count UTF-16 units, as the
//! reference (`value.length`) does ([`crate::json::js_len`]).
//!
//! Submodules:
//! - [`css`]: the value rules of override CSS (allowed properties, forbidden text);
//! - [`overrides`]: override records (`validateRecord`, `applyWrite`, record IDs, the style text);
//! - [`project`]: manifest, flow, states and ID maps;
//! - [`bodies`]: request bodies of the write routes;
//! - [`jobs`]: job arguments.

pub mod bodies;
pub mod css;
pub mod jobs;
pub mod overrides;
pub mod project;

use crate::error::{CoreError, CoreResult};
use crate::json::{js_len, js_trim};

/// Size of a JSON request body (`readBody` default): 256 KiB.
pub const MAX_BODY: usize = 256 * 1024;
/// Size of a concept body with its layers: 2 MiB.
pub const MAX_CONCEPT_BODY: usize = 2 * 1024 * 1024;
/// Size of an uploaded concept picture: 16 MiB.
pub const MAX_IMAGE: usize = 16 * 1024 * 1024;
/// Size of an uploaded intake page: 16 MiB.
pub const MAX_PAGE: usize = 16 * 1024 * 1024;
/// Size of a project file that the service writes: 4 MiB.
pub const MAX_SERVICE_FILE: usize = 4 * 1024 * 1024;
/// Size of a project file that the service reads and a person writes (manifest, flow,
/// states, ID maps, rules): 16 MiB.
pub const MAX_AUTHORED_FILE: usize = 16 * 1024 * 1024;
/// Size of a file that a tool writes (golden geometry and index, contracts, the Unreal
/// index, lint findings): 128 MiB.
pub const MAX_TOOL_FILE: usize = 128 * 1024 * 1024;
/// Size of an intake report that a view embeds: 1 MiB.
pub const MAX_INTAKE_REPORT: usize = 1024 * 1024;
/// Size of a page that `sync` copies: 64 MiB.
pub const MAX_SOURCE_PAGE: usize = 64 * 1024 * 1024;

/// Text of a comment, a note, a reason: 2000 characters.
pub const MAX_TEXT: usize = 2000;
/// Author, reviewer, owner, user name: 80 characters.
pub const MAX_AUTHOR: usize = 80;
/// Targets of one provenance write: 500.
pub const MAX_BULK: usize = 500;
/// Comments of the service feedback file: 5000.
pub const MAX_COMMENTS: usize = 5000;
/// Rules per list of `provenance.json`: 2000.
pub const MAX_PROVENANCE_RECORDS: usize = 2000;
/// Entries per list of an overrides body (`upsert`, `remove`, `status`): 200.
pub const MAX_OVERRIDE_BODY_LIST: usize = 200;
/// Entries per part of a bindings body: 500.
pub const MAX_BINDINGS_PER_PART: usize = 500;
/// Entries of the bindings file: 20000.
pub const MAX_BINDINGS: usize = 20_000;
/// Keys of one decisions body: 500.
pub const MAX_DECISIONS_PER_BODY: usize = 500;
/// Decisions of the decisions file: 10000.
pub const MAX_DECISIONS: usize = 10_000;
/// Native names of a tracker patch: 50, of 120 characters.
pub const MAX_NATIVE: usize = 50;
/// Length of a native name: 120 characters.
pub const MAX_NATIVE_NAME: usize = 120;
/// Issues of a tracker patch: 100.
pub const MAX_ISSUES: usize = 100;
/// Data fields and intents of a screen spec: 200 each.
pub const MAX_SPEC_LIST: usize = 200;
/// Dependencies of a screen spec: 100.
pub const MAX_SPEC_DEPENDENCIES: usize = 100;
/// Users in the presence list of a project: 200.
pub const MAX_PRESENCE: usize = 200;
/// Presence time to live: 30 s.
pub const PRESENCE_TTL_MS: u64 = 30_000;
/// Nodes of a concept layer file: 5000.
pub const MAX_LAYER_NODES: usize = 5000;
/// Depth of a concept layer tree: 40.
pub const MAX_LAYER_DEPTH: usize = 40;
/// Log lines kept per job: 200.
pub const MAX_JOB_LOG: usize = 200;
/// Results of an Unreal index search: 50.
pub const MAX_INDEX_RESULTS: usize = 50;
/// Length of a journal summary of a CLI write: 500 characters.
pub const MAX_JOURNAL_SUMMARY: usize = 500;

/// A bounded text field (`textField` of the reference).
///
/// Absent, `null` and the empty text count as "not given": the result is `Ok(None)`, or the
/// error `<name> is required` when `required`. The text is trimmed (`String.prototype.trim`);
/// a required text that trims to nothing is an error; a text longer than `max` UTF-16 units
/// is an error.
pub fn text_field(
    value: Option<&str>,
    name: &str,
    max: usize,
    required: bool,
) -> CoreResult<Option<String>> {
    match value {
        None | Some("") => {
            if required {
                Err(CoreError::invalid(name, "is required"))
            } else {
                Ok(None)
            }
        }
        Some(raw) => {
            let t = js_trim(raw);
            if required && t.is_empty() {
                return Err(CoreError::invalid(name, "is required"));
            }
            if js_len(t) > max {
                return Err(CoreError::invalid(
                    name,
                    format!("exceeds {max} characters"),
                ));
            }
            Ok(Some(t.to_owned()))
        }
    }
}

/// A required bounded text with no control character (`key()` of `live-design.js`).
pub fn key_text(value: Option<&str>, name: &str, max: usize) -> CoreResult<String> {
    let t = text_field(value, name, max, true)?.unwrap_or_default();
    if has_control(&t) {
        return Err(CoreError::invalid(name, "has a control character"));
    }
    Ok(t)
}

/// True when the text has a character from U+0000 to U+001F or U+007F.
pub fn has_control(s: &str) -> bool {
    s.chars().any(|c| (c as u32) < 0x20 || c == '\u{7f}')
}

/// `SAFE_NAME` of the reference: `^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$` and no `..`.
pub fn is_safe_name(s: &str) -> bool {
    crate::ids::ScreenId::is_valid(s)
}

/// Checks [`is_safe_name`]. Error: `<name> is not a valid ID`.
pub fn safe_name(s: &str, name: &str) -> CoreResult<()> {
    if is_safe_name(s) {
        Ok(())
    } else {
        Err(CoreError::invalid(name, "is not a valid ID"))
    }
}

/// A list with at most `max` entries. Error: `<name> must be a list of up to <max> entries`.
pub fn bounded_list<T>(list: &[T], name: &str, max: usize) -> CoreResult<()> {
    if list.len() > max {
        Err(CoreError::TooLarge {
            what: name.to_owned(),
            limit: max as u64,
            unit: "entries",
        })
    } else {
        Ok(())
    }
}

/// True when the text is a date that `Date.parse` reads, limited to the ISO 8601 forms that the
/// tools write: `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, then optional `THH:mm`, `:ss`, `.s+`, and `Z`
/// or `+HH:mm` / `-HH:mm`. Other forms that a browser also reads count as not valid.
pub fn is_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    let digits = |from: usize, n: usize| -> bool {
        b.get(from..from + n)
            .is_some_and(|d| d.iter().all(u8::is_ascii_digit))
    };
    let num = |from: usize, n: usize| -> u32 {
        b.get(from..from + n).map_or(0, |d| {
            d.iter().fold(0u32, |a, c| a * 10 + u32::from(c - b'0'))
        })
    };
    if !digits(0, 4) {
        return false;
    }
    let mut i = 4;
    if b.get(i) == Some(&b'-') {
        if !digits(i + 1, 2) || !(1..=12).contains(&num(i + 1, 2)) {
            return false;
        }
        i += 3;
        if b.get(i) == Some(&b'-') {
            if !digits(i + 1, 2) || !(1..=31).contains(&num(i + 1, 2)) {
                return false;
            }
            i += 3;
        }
    }
    if i == b.len() {
        return true;
    }
    if b.get(i) != Some(&b'T')
        || !digits(i + 1, 2)
        || b.get(i + 3) != Some(&b':')
        || !digits(i + 4, 2)
    {
        return false;
    }
    if num(i + 1, 2) > 24 || num(i + 4, 2) > 59 {
        return false;
    }
    i += 6;
    if b.get(i) == Some(&b':') {
        if !digits(i + 1, 2) || num(i + 1, 2) > 59 {
            return false;
        }
        i += 3;
        if b.get(i) == Some(&b'.') {
            let start = i + 1;
            i = start;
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
            digits(i + 1, 2) && b.get(i + 3) == Some(&b':') && digits(i + 4, 2) && i + 6 == b.len()
        }
        _ => false,
    }
}

/// The current UTC time as JavaScript `toISOString()` writes it (`2026-12-04T10:00:00.000Z`).
pub fn now_iso() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    iso_from_millis(u64::try_from(now.as_millis()).unwrap_or(u64::MAX))
}

/// Formats milliseconds since 1970 as `toISOString()` does (years 0 to 9999).
// The names follow the published civil-from-days algorithm.
#[allow(clippy::many_single_char_names)]
pub fn iso_from_millis(ms: u64) -> String {
    let secs = ms / 1000;
    let milli = ms % 1000;
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // Civil date from days (Howard Hinnant's algorithm), on unsigned values from 1970.
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    if mo <= 2 {
        y += 1;
    }
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{m:02}:{s:02}.{milli:03}Z")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_field_follows_the_reference() {
        assert_eq!(text_field(None, "a", 5, false).unwrap(), None);
        assert_eq!(text_field(Some(""), "a", 5, false).unwrap(), None);
        assert!(text_field(Some(""), "a", 5, true).is_err());
        assert!(text_field(Some("   "), "a", 5, true).is_err());
        assert_eq!(
            text_field(Some("  ab \u{a0}"), "a", 5, true)
                .unwrap()
                .as_deref(),
            Some("ab")
        );
        assert!(text_field(Some("abcdef"), "a", 5, true).is_err());
        // One astral character counts 2 UTF-16 units.
        assert!(text_field(Some("\u{1F600}\u{1F600}\u{1F600}"), "a", 5, true).is_err());
    }

    #[test]
    fn dates() {
        assert!(is_iso_date("2026-12-04T01:41:13.556Z"));
        assert!(is_iso_date("2026-12-01T00:00:00Z"));
        assert!(is_iso_date("2026-12-01"));
        assert!(is_iso_date("2026-12-01T10:00+02:00"));
        assert!(!is_iso_date("yesterday"));
        assert!(!is_iso_date("2026-13-01"));
        assert!(!is_iso_date("2026-12-01T10:00:00.Z"));
        assert_eq!(iso_from_millis(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            iso_from_millis(1_796_000_000_123),
            "2026-11-30T00:53:20.123Z"
        );
        assert!(is_iso_date(&now_iso()));
    }
}
