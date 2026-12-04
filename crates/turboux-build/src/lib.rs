//! `turboux-build`: split a legacy single-file page into a project and build it back.
//!
//! The port of the reference tooling `tux split` and `tux build` (`tux/commands/split.mjs`,
//! `tux/commands/build.mjs`, `tux/lib/legacy-html.mjs`, `tux/lib/chunks.mjs`):
//!
//! - [`legacy_html`]: the block scanner, the split into a shell, styles, modules and embedded
//!   files, and the exact assembly (byte for byte);
//! - [`chunks`]: the statement cutter and the group files of a split by declaration;
//! - [`build`]: the exact, dev and single-file builds with the injected config and runtime;
//! - [`split`]: the re-runnable split of a project with the three-way conflict rule;
//! - [`live`]: the cached live page of the server and its input signature;
//! - [`cli`]: the `split` and `build` commands.
//!
//! The page is handled as bytes everywhere: a page with invalid UTF-8 splits and builds back
//! exactly.

#![forbid(unsafe_code)]

mod error;

pub mod build;
pub mod chunks;
pub mod cli;
pub mod config;
pub mod js;
pub mod jsregex;
pub mod legacy_html;
pub mod live;
pub mod project;
pub mod runtime;
pub mod sanitize;
pub mod split;

pub use build::{build_html, BuildInfo, BuildOptions, Built, Mode};
pub use error::{BuildError, BuildResult};
pub use live::{build_signature, live_page, LivePage};
pub use project::{load_project, Project};
pub use runtime::Runtime;
