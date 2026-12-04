//! The deterministic page harness of the captures (`window.__tux`).
//!
//! The harness is browser JavaScript that another part of the project owns
//! (`tux/runtime/harness.js`, a bundle generated from `typed/runtime/harness.ts`). This crate does
//! not port it: it embeds the file at build time and injects it as a CDP init script, after one
//! configuration line. Only the `window.__tux` API is used, never an internal name.
//!
//! [`HARNESS_ENV`] names another harness file read at capture time (a newer bundle with no
//! rebuild of this crate). A file that cannot be read or is larger than 4 MB is an error.

use turboux_core::json::{js_number_text, write_js_string};

use crate::error::{CaptureError, CaptureResult};

/// The harness source, embedded at build time.
pub const HARNESS_JS: &str = include_str!("../../../tux/runtime/harness.js");

/// Environment variable that names a harness file to use instead of the embedded one.
pub const HARNESS_ENV: &str = "TURBOUX_HARNESS_FILE";

/// Tool version written in `golden/index.json` (the reference value: the file format is the
/// same).
pub const TOOL_VERSION: &str = "tux-golden/1";

/// The harness text: the file of [`HARNESS_ENV`] when it is set, else [`HARNESS_JS`].
pub fn harness_js() -> CaptureResult<String> {
    let Some(p) = std::env::var_os(HARNESS_ENV) else {
        return Ok(HARNESS_JS.to_owned());
    };
    let p = std::path::PathBuf::from(p);
    let len = std::fs::metadata(&p)
        .map_err(|e| CaptureError::io("read", &p, e))?
        .len();
    if len > 4 << 20 {
        return Err(CaptureError::Limit(format!(
            "{HARNESS_ENV}: file larger than 4 MB"
        )));
    }
    std::fs::read_to_string(&p).map_err(|e| CaptureError::io("read", &p, e))
}

/// The init script: `window.__TUX_HARNESS__={"clock":...,"seed":...};` then the harness.
pub fn harness_source_with(js: &str, clock: &str, seed: f64) -> String {
    let mut out = String::with_capacity(js.len() + 96);
    out.push_str("window.__TUX_HARNESS__={\"clock\":");
    write_js_string(clock, false, &mut out);
    out.push_str(",\"seed\":");
    out.push_str(&js_number_text(seed));
    out.push_str("};\n");
    out.push_str(js);
    out
}

/// The init script with the harness of [`harness_js`]. Fails when [`HARNESS_ENV`] names a file
/// that cannot be read.
pub fn harness_source(clock: &str, seed: f64) -> CaptureResult<String> {
    Ok(harness_source_with(&harness_js()?, clock, seed))
}

#[cfg(test)]
mod tests {
    #[test]
    fn config_line_is_json() {
        let s = super::harness_source_with(super::HARNESS_JS, "2026-12-01T12:00:00Z", 7.0);
        assert!(s.starts_with(
            "window.__TUX_HARNESS__={\"clock\":\"2026-12-01T12:00:00Z\",\"seed\":7};\n"
        ));
        assert!(s.contains("__tux"));
    }
}
