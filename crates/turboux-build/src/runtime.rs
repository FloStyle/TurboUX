//! The page runtime scripts that a build injects.
//!
//! The scripts are plain JavaScript files of the repository (`tux/runtime/`); another agent
//! rewrites them in TypeScript and bundles them. By default this crate embeds the files at
//! compile time, so a build needs no file of the repository at run time. A caller can give a
//! folder instead ([`Runtime::from_dir`]), for example a newer bundle.
//!
//! Each text is stored ready to inject: characters from U+0080 up escaped (`asciiJs`) and no
//! `</script` left (`scriptSafe`).

use std::path::{Path, PathBuf};

use crate::build::{ascii_js, script_safe};
use crate::error::{BuildError, BuildResult};
use crate::legacy_html::sha256_hex;

const SHIM: &str = include_str!("../../../tux/runtime/asset-shim.js");
const HARNESS: &str = include_str!("../../../tux/runtime/harness.js");
const BRIDGE: &str = include_str!("../../../tux/runtime/live-bridge.js");
const OVERLAY: &str = include_str!("../../../tux/runtime/overlay.js");

/// Largest runtime script read from a folder.
const MAX_SCRIPT: u64 = 16 * 1024 * 1024;

/// Where the runtime scripts come from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RuntimeSource {
    /// Embedded in this crate at compile time.
    Embedded,
    /// Read from a folder.
    Folder(PathBuf),
}

/// The runtime scripts, ready to inject.
#[derive(Clone, Debug)]
pub struct Runtime {
    /// The asset shim of single-file builds (always present).
    pub shim: String,
    /// The capture harness.
    pub harness: Option<String>,
    /// The live bridge.
    pub bridge: Option<String>,
    /// The overlay.
    pub overlay: Option<String>,
    /// Where the scripts come from.
    pub source: RuntimeSource,
    /// sha256 over the four texts: a build signature input.
    pub digest: String,
}

fn ready(js: &str) -> String {
    String::from_utf8_lossy(&script_safe(ascii_js(js).as_bytes())).into_owned()
}

impl Runtime {
    /// The scripts embedded in this crate.
    pub fn embedded() -> Self {
        Self::make(
            ready(SHIM),
            Some(ready(HARNESS)),
            Some(ready(BRIDGE)),
            Some(ready(OVERLAY)),
            RuntimeSource::Embedded,
        )
    }

    /// The scripts of a folder (`asset-shim.js`, `harness.js`, `live-bridge.js`,
    /// `overlay.js`). A missing harness, bridge or overlay is left out with a warning at build
    /// time, as in the reference; a missing shim falls back to the embedded one.
    pub fn from_dir(dir: &Path) -> BuildResult<Self> {
        let read = |name: &str| -> BuildResult<Option<String>> {
            let p = dir.join(name);
            if !p.is_file() {
                return Ok(None);
            }
            let bytes = crate::project::read_limited(&p, MAX_SCRIPT)?;
            Ok(Some(ready(&String::from_utf8_lossy(&bytes))))
        };
        if !dir.is_dir() {
            return Err(BuildError::fail(format!(
                "runtime folder not found: {}",
                dir.display()
            )));
        }
        Ok(Self::make(
            read("asset-shim.js")?.unwrap_or_else(|| ready(SHIM)),
            read("harness.js")?,
            read("live-bridge.js")?,
            read("overlay.js")?,
            RuntimeSource::Folder(dir.to_path_buf()),
        ))
    }

    fn make(
        shim: String,
        harness: Option<String>,
        bridge: Option<String>,
        overlay: Option<String>,
        source: RuntimeSource,
    ) -> Self {
        let mut all = String::with_capacity(
            shim.len()
                + harness.as_ref().map_or(0, String::len)
                + bridge.as_ref().map_or(0, String::len)
                + overlay.as_ref().map_or(0, String::len)
                + 8,
        );
        for part in [
            Some(&shim),
            harness.as_ref(),
            bridge.as_ref(),
            overlay.as_ref(),
        ] {
            all.push_str(part.map_or("-", String::as_str));
            all.push('\0');
        }
        Runtime {
            digest: sha256_hex(all.as_bytes()),
            shim,
            harness,
            bridge,
            overlay,
            source,
        }
    }

    /// The warning of a missing script (`readRuntime` of the reference).
    pub fn missing(&self, name: &str) -> String {
        format!("runtime/{name} not found: skipped")
    }
}
