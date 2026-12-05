//! HTML report of a golden compare (`writeReport` of `golden-compare.mjs`). Every project string
//! (state IDs, notes, folder names, differences) is escaped.

use std::fmt::Write as _;
use std::path::{Component, Path, PathBuf};

use crate::error::{CaptureError, CaptureResult};
use crate::golden::compare::{CompareOptions, CompareResult};

/// `<report folder>/<report name without .html>_files`: the folder of the diff pictures.
pub fn files_dir(report: &Path) -> PathBuf {
    let report = std::path::absolute(report).unwrap_or_else(|_| report.to_path_buf());
    let name = report
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("report");
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    let stem = if ext.eq_ignore_ascii_case("html") || ext.eq_ignore_ascii_case("htm") {
        name.get(..name.len() - ext.len() - 1).unwrap_or(name)
    } else {
        name
    };
    report
        .parent()
        .unwrap_or(Path::new("."))
        .join(format!("{stem}_files"))
}

/// HTML text escape of the reference (`& < > "`).
pub fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            c => out.push(c),
        }
    }
    out
}

/// `encodeURIComponent`.
pub fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(char::from(b));
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

/// Relative path from folder `from` to `to` (both absolute), joined with `/` and each part
/// URL-encoded (`urlOf`).
pub fn url_of(from: &Path, to: &Path) -> String {
    let a: Vec<Component> = from.components().collect();
    let b: Vec<Component> = to.components().collect();
    let common = a.iter().zip(b.iter()).take_while(|(x, y)| x == y).count();
    let mut parts: Vec<String> = Vec::new();
    for _ in common..a.len() {
        parts.push("..".to_owned());
    }
    for c in b.iter().skip(common) {
        parts.push(c.as_os_str().to_string_lossy().into_owned());
    }
    parts
        .iter()
        .map(|p| encode_uri_component(p))
        .collect::<Vec<_>>()
        .join("/")
}

fn num(v: f64) -> String {
    turboux_core::json::js_number_text(v)
}

/// Writes the report file. Fails on a write error.
pub fn write_report(
    file: &Path,
    dir_a: &Path,
    dir_b: &Path,
    res: &CompareResult,
    opts: &CompareOptions,
) -> CaptureResult<()> {
    let file = std::path::absolute(file).unwrap_or_else(|_| file.to_path_buf());
    let rd = file.parent().unwrap_or(Path::new(".")).to_path_buf();
    std::fs::create_dir_all(&rd).map_err(|e| CaptureError::io("create folder", &rd, e))?;
    let s = &res.summary;
    let mut rows = Vec::with_capacity(res.results.len());
    for r in &res.results {
        let geo = r.geometry.as_ref().map_or_else(
            || "-".to_owned(),
            |g| {
                if g.equal {
                    "equal".to_owned()
                } else {
                    format!("{} diff", g.count)
                }
            },
        );
        let pix = r.pixels.as_ref().map_or_else(
            || "-".to_owned(),
            |p| {
                if p.masked > 0 {
                    format!("{} <small>(masked {})</small>", p.different, p.masked)
                } else {
                    p.different.to_string()
                }
            },
        );
        rows.push(format!(
            "<tr class=\"{}\"><td><a href=\"#{}\">{}</a></td><td>{}</td>\n<td>{geo}</td>\n<td>{pix}</td><td>{}</td></tr>",
            if r.ok { "ok" } else { "bad" },
            esc(&r.id),
            esc(&r.id),
            if r.ok { "ok" } else { "FAIL" },
            esc(&r.notes.join("; "))
        ));
    }
    let mut fails = Vec::new();
    for r in res.results.iter().filter(|r| !r.ok) {
        let img = |f: Option<&PathBuf>, cap: &str| -> String {
            match f {
                Some(f) if f.is_file() => {
                    let u = url_of(&rd, f);
                    format!("<figure><figcaption>{cap}</figcaption><a href=\"{u}\"><img src=\"{u}\" loading=\"lazy\"></a></figure>")
                }
                _ => String::new(),
            }
        };
        let g = match &r.geometry {
            Some(g) if !g.equal => {
                let first = if g.count > g.diffs.len() {
                    format!(", first {}", g.diffs.len())
                } else {
                    String::new()
                };
                let lines: Vec<String> = g
                    .diffs
                    .iter()
                    .map(super::compare::GeomDiff::to_js_text)
                    .collect();
                format!("<details open><summary>Geometry: {} difference(s){first}</summary><pre>{}</pre></details>", g.count, esc(&lines.join("\n")))
            }
            _ => String::new(),
        };
        let px = r.pixels.as_ref().map_or_else(String::new, |p| {
            format!(
                " pixels different: {} / {}, max channel delta {}",
                p.different, p.total, p.max_delta
            )
        });
        fails.push(format!(
            "<section id=\"{}\"><h2>{}</h2><p>{}{px}</p>{g}\n<div class=\"imgs\">{}{}{}</div></section>",
            esc(&r.id),
            esc(&r.id),
            esc(&r.notes.join("; ")),
            img(r.pa.as_ref(), "A"),
            img(r.pb.as_ref(), "B"),
            img(r.diff_file.as_ref(), "diff (red = different, blue = masked)")
        ));
    }
    let ignored = if opts.ignore.is_empty() {
        String::new()
    } else {
        format!(", ignored keys: {}", esc(&opts.ignore.join(", ")))
    };
    let html = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Golden compare</title>
<style>:root{{--bg:#fff;--fg:#1b1b1b;--dim:#666;--ok:#1a7f37;--bad:#c62828;--line:#ddd}}
@media (prefers-color-scheme:dark){{:root{{--bg:#161616;--fg:#eee;--dim:#aaa;--ok:#5cc777;--bad:#ff6b6b;--line:#333}}}}
body{{background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,sans-serif;margin:16px}}table{{border-collapse:collapse;width:100%;max-width:1100px}}
td,th{{border-bottom:1px solid var(--line);padding:4px 8px;text-align:left}}tr.bad td:nth-child(2){{color:var(--bad);font-weight:700}}tr.ok td:nth-child(2){{color:var(--ok)}}
.imgs{{display:flex;flex-wrap:wrap;gap:8px}}figure{{margin:0;flex:1 1 300px;max-width:640px}}img{{width:100%;border:1px solid var(--line)}}pre{{white-space:pre-wrap;font-size:12px;max-height:300px;overflow:auto}}
small,.dim{{color:var(--dim)}}h2{{margin-top:32px}}</style></head><body>
<h1>Golden compare</h1><p class=\"dim\">A: {}<br>B: {}<br>tolerance {} per channel, max different pixels {}{ignored}</p>
<p><b>{}</b>: {} / {} states ok. Geometry equal: {}. Pixels equal: {} / {} compared. Geometry only: {}. With masks: {}.</p>
<table><tr><th>State</th><th>Result</th><th>Geometry</th><th>Different pixels</th><th>Notes</th></tr>{}</table>{}</body></html>",
        esc(&dir_a.display().to_string()),
        esc(&dir_b.display().to_string()),
        num(opts.tolerance),
        num(opts.max_pixels),
        if s.failed == 0 { "PASS" } else { "FAIL" },
        s.ok,
        s.states,
        s.geometry_equal,
        s.pixel_equal,
        s.pixel_compared,
        s.geometry_only,
        s.masked,
        rows.join("\n"),
        fails.join("\n")
    );
    std::fs::write(&file, html).map_err(|e| CaptureError::io("write", &file, e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_and_urls() {
        assert_eq!(
            esc("<a href=\"x\">&</a>"),
            "&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;"
        );
        assert_eq!(encode_uri_component("a&b c.png"), "a%26b%20c.png");
        let from = Path::new("/r/rep");
        assert_eq!(
            url_of(from, Path::new("/r/rep/report_files/s2.diff.png")),
            "report_files/s2.diff.png"
        );
        assert_eq!(url_of(from, Path::new("/r/a/s 1.png")), "../a/s%201.png");
        assert_eq!(
            files_dir(Path::new("/r/rep/report.html"))
                .file_name()
                .unwrap(),
            "report_files"
        );
    }
}
