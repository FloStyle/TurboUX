//! Comments of a project: every feedback file merged (`loadComments`, `mergeFeedback`,
//! `validateFeedback` of `tux/commands/feedback.mjs`) and the comment key of the service
//! (`commentKey` of `server/live.js`).
//!
//! Differences from the reference, on purpose:
//! - A date with no time zone is read as UTC; JavaScript reads a date-time with no zone as
//!   local time. The tools always write `Z`.
//! - The merged list is sorted by code point of `createdAt`; the reference uses
//!   `localeCompare`, which gives the same order for ISO dates.

use std::collections::HashMap;

use turboux_core::json::Json;

use crate::tree::{spread_with, str_at, truthy};

/// One feedback file: its name and its tree (`None`: not JSON).
#[derive(Debug)]
pub struct FeedbackFile {
    /// File name in `feedback/`.
    pub file: String,
    /// The parsed file, or `None` when it is not JSON.
    pub doc: Option<Json>,
}

/// The problems of a feedback file (`validateFeedback`); empty: valid.
pub fn validate(doc: &Json) -> Vec<String> {
    let mut errs = Vec::new();
    let Json::Object(_) = doc else {
        return vec!["the file is not a JSON object".to_owned()];
    };
    if str_at(doc, "format") != Some("turboux-feedback") {
        errs.push("format is not \"turboux-feedback\"".to_owned());
    }
    if doc.get("version").and_then(Json::as_f64) != Some(1.0) {
        errs.push("version is not 1".to_owned());
    }
    if str_at(doc, "project").is_none_or(str::is_empty) {
        errs.push("project is missing".to_owned());
    }
    let Some(comments) = doc.get("comments").and_then(Json::as_array) else {
        errs.push("comments is not an array".to_owned());
        return errs;
    };
    let mut seen = std::collections::HashSet::new();
    for (i, c) in comments.iter().enumerate() {
        let at = format!("comments[{i}]");
        let Json::Object(_) = c else {
            errs.push(format!("{at} is not an object"));
            continue;
        };
        match c.get("n").and_then(Json::as_f64) {
            Some(n) if n.fract() == 0.0 && n >= 1.0 => {
                if !seen.insert(n.to_bits()) {
                    errs.push(format!("{at}.n is used twice"));
                }
            }
            _ => errs.push(format!("{at}.n must be a positive integer")),
        }
        if str_at(c, "elementId").is_none_or(str::is_empty) {
            errs.push(format!("{at}.elementId is missing"));
        }
        if !matches!(str_at(c, "idSource"), Some("map" | "auto")) {
            errs.push(format!("{at}.idSource must be \"map\" or \"auto\""));
        }
        if str_at(c, "stateKey").is_none() {
            errs.push(format!("{at}.stateKey is missing"));
        }
        if str_at(c, "text").is_none_or(|t| turboux_core::json::js_trim(t).is_empty()) {
            errs.push(format!("{at}.text is empty"));
        }
        if !matches!(str_at(c, "status"), Some("open" | "done")) {
            errs.push(format!("{at}.status must be \"open\" or \"done\""));
        }
        if let Some(r) = c.get("rect") {
            let ok = r.as_array().is_some_and(|a| {
                a.len() == 4 && a.iter().all(|v| v.as_f64().is_some_and(f64::is_finite))
            });
            if !ok {
                errs.push(format!("{at}.rect must be [x, y, w, h]"));
            }
        }
        if let Some(d) = c.get("createdAt") {
            if d.as_str().and_then(parse_date_millis).is_none() {
                errs.push(format!("{at}.createdAt is not a date"));
            }
        }
    }
    errs
}

/// `String(v)` of JavaScript for the values that a join meets (`undefined` and `null`: empty).
fn join_part(v: Option<&Json>) -> String {
    match v {
        None | Some(Json::Null) => String::new(),
        Some(Json::String(s)) => s.to_string(),
        Some(other) => crate::tree::text(other),
    }
}

/// Comment ID of the service: `uid`, else the first 16 hex digits of
/// `sha1(author|createdAt|text)`.
pub fn comment_key(c: &Json) -> String {
    if truthy(c.get("uid")) {
        return join_part(c.get("uid"));
    }
    let key = [
        join_part(c.get("author")),
        join_part(c.get("createdAt")),
        join_part(c.get("text")),
    ]
    .join("|");
    let digest = crate::derive::thumb::sha1(&[key.as_bytes()]);
    crate::tree::hex(digest.get(..8).unwrap_or(&[]))
}

/// Merges every valid file: one comment can be in several exports; the copy of the newest
/// export wins. Each comment gets `author` (comment, else file, else `anonymous`) and `file`.
/// Returns the comments sorted by `createdAt`.
pub fn merge(files: &[FeedbackFile]) -> Vec<Json> {
    let mut order: Vec<String> = Vec::new();
    let mut by_key: HashMap<String, (f64, Json)> = HashMap::new();
    for f in files {
        let Some(doc) = &f.doc else { continue };
        if !validate(doc).is_empty() {
            continue;
        }
        let when = str_at(doc, "exportedAt")
            .and_then(parse_date_millis)
            .unwrap_or(0.0);
        for c in doc
            .get("comments")
            .and_then(Json::as_array)
            .into_iter()
            .flatten()
        {
            let author = if truthy(c.get("author")) {
                join_part(c.get("author"))
            } else if truthy(doc.get("author")) {
                join_part(doc.get("author"))
            } else {
                "anonymous".to_owned()
            };
            let key = if truthy(c.get("uid")) {
                join_part(c.get("uid"))
            } else {
                [
                    author.clone(),
                    join_part(c.get("createdAt")),
                    join_part(c.get("text")),
                ]
                .join("|")
            };
            let replace = by_key.get(&key).is_none_or(|(prev, _)| when >= *prev);
            if replace {
                let merged =
                    spread_with(&spread_with(c, "author", author), "file", f.file.as_str());
                if !by_key.contains_key(&key) {
                    order.push(key.clone());
                }
                by_key.insert(key, (when, merged));
            }
        }
    }
    let mut out: Vec<Json> = order
        .into_iter()
        .filter_map(|k| by_key.remove(&k).map(|(_, c)| c))
        .collect();
    out.sort_by_cached_key(|c| join_created(c.get("createdAt")));
    out
}

// String(createdAt) of the sort of the reference: undefined sorts as "undefined".
fn join_created(v: Option<&Json>) -> String {
    match v {
        None => "undefined".to_owned(),
        Some(Json::Null) => "null".to_owned(),
        other => join_part(other),
    }
}

/// Milliseconds since 1970 of an ISO 8601 date (the forms that
/// [`turboux_core::validate::is_iso_date`] accepts), or `None`.
pub fn parse_date_millis(s: &str) -> Option<f64> {
    if !turboux_core::validate::is_iso_date(s) {
        return None;
    }
    let b = s.as_bytes();
    let n = |from: usize, len: usize| -> Option<i64> {
        let part = s.get(from..from + len)?;
        part.parse::<i64>().ok()
    };
    let year = n(0, 4)?;
    let mut month = 1;
    let mut day = 1;
    let mut i = 4;
    if b.get(i) == Some(&b'-') {
        month = n(i + 1, 2)?;
        i += 3;
        if b.get(i) == Some(&b'-') {
            day = n(i + 1, 2)?;
            i += 3;
        }
    }
    let (mut hh, mut mm, mut ss, mut ms) = (0i64, 0i64, 0i64, 0.0f64);
    let mut offset_min = 0i64;
    if b.get(i) == Some(&b'T') {
        hh = n(i + 1, 2)?;
        mm = n(i + 4, 2)?;
        i += 6;
        if b.get(i) == Some(&b':') {
            ss = n(i + 1, 2)?;
            i += 3;
            if b.get(i) == Some(&b'.') {
                let start = i + 1;
                let mut end = start;
                while b.get(end).is_some_and(u8::is_ascii_digit) {
                    end += 1;
                }
                let frac = s.get(start..end)?;
                let digits: String = frac.chars().chain("000".chars()).take(3).collect();
                ms = digits.parse::<f64>().ok()?;
                i = end;
            }
        }
        if let Some(b'+' | b'-') = b.get(i) {
            let sign = if b.get(i) == Some(&b'-') { -1 } else { 1 };
            offset_min = sign * (n(i + 1, 2)? * 60 + n(i + 4, 2)?);
        }
    }
    // Days from civil (Howard Hinnant), valid for the years 0 to 9999 of the date rule.
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let secs = days * 86_400 + hh * 3600 + mm * 60 + ss - offset_min * 60;
    // Exact: the values stay far below 2^53 milliseconds.
    #[allow(clippy::cast_precision_loss)]
    let millis = secs as f64 * 1000.0 + ms;
    Some(millis)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::obj;

    #[test]
    fn dates_parse_like_date_parse() {
        assert_eq!(parse_date_millis("1970-01-01T00:00:00Z"), Some(0.0));
        assert_eq!(
            parse_date_millis("2026-12-01T10:00:00Z"),
            Some(1_796_119_200_000.0)
        );
        assert_eq!(
            parse_date_millis("2026-12-01T10:00:00.5Z"),
            Some(1_796_119_200_500.0)
        );
        assert_eq!(
            parse_date_millis("2026-12-01T12:00:00+02:00"),
            Some(1_796_119_200_000.0)
        );
        assert_eq!(parse_date_millis("2026-12-01"), Some(1_796_083_200_000.0));
        assert_eq!(parse_date_millis("yesterday"), None);
    }

    #[test]
    fn the_newest_export_wins_and_keys_are_stable() {
        let c = |status: &str| obj! { "n" => 1u64, "elementId" => "a", "idSource" => "map", "stateKey" => "s", "text" => "t", "status" => status, "createdAt" => "2026-01-01T00:00:00Z" };
        let f = |name: &str, date: &str, status: &str| FeedbackFile {
            file: name.to_owned(),
            doc: Some(
                obj! { "format" => "turboux-feedback", "version" => 1u64, "project" => "p", "author" => "Ana", "exportedAt" => date, "comments" => vec![c(status)] },
            ),
        };
        let merged = merge(&[
            f("a.json", "2026-01-02T00:00:00Z", "done"),
            f("b.json", "2026-01-01T00:00:00Z", "open"),
        ]);
        assert_eq!(merged.len(), 1);
        assert_eq!(
            merged.first().and_then(|c| str_at(c, "status")),
            Some("done")
        );
        assert_eq!(
            merged.first().and_then(|c| str_at(c, "author")),
            Some("Ana")
        );
        let key = comment_key(merged.first().unwrap_or(&Json::Null));
        assert_eq!(key.len(), 16);
        assert_eq!(comment_key(&obj! { "uid" => "c-1" }), "c-1");
    }

    #[test]
    fn hostile_files_are_skipped() {
        for doc in [
            Json::Null,
            obj! { "comments" => "x" },
            obj! { "format" => "turboux-feedback", "version" => 1u64, "project" => "p", "comments" => vec![Json::from(3u64)] },
        ] {
            assert!(!validate(&doc).is_empty());
            assert!(merge(&[FeedbackFile {
                file: "x.json".into(),
                doc: Some(doc)
            }])
            .is_empty());
        }
    }
}
