//! The deterministic page harness of the captures (`window.__tux`).
//!
//! The harness is browser JavaScript that another part of the project owns
//! (`tux/runtime/harness.js`, rewritten in TypeScript by the runtime work). This crate does not
//! port it: it embeds the file at build time and injects it as a CDP init script, after one
//! configuration line. To switch to a generated bundle, change [`HARNESS_JS`] only.

use turboux_core::json::{js_number_text, write_js_string};

/// The harness source, embedded at build time.
pub const HARNESS_JS: &str = include_str!("../../../tux/runtime/harness.js");

/// Tool version written in `golden/index.json` (the reference value: the file format is the
/// same).
pub const TOOL_VERSION: &str = "tux-golden/1";

/// The init script: `window.__TUX_HARNESS__={"clock":...,"seed":...};` then the harness.
pub fn harness_source(clock: &str, seed: f64) -> String {
    let mut out = String::with_capacity(HARNESS_JS.len() + 96);
    out.push_str("window.__TUX_HARNESS__={\"clock\":");
    write_js_string(clock, false, &mut out);
    out.push_str(",\"seed\":");
    out.push_str(&js_number_text(seed));
    out.push_str("};\n");
    out.push_str(HARNESS_JS);
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn config_line_is_json() {
        let s = super::harness_source("2026-12-01T12:00:00Z", 7.0);
        assert!(s.starts_with(
            "window.__TUX_HARNESS__={\"clock\":\"2026-12-01T12:00:00Z\",\"seed\":7};\n"
        ));
        assert!(s.contains("window.__tux ="));
    }
}
