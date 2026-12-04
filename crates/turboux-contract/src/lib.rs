//! `turboux-contract`: the contract tooling of a TurboUX live project.
//!
//! A port of the reference tools `tux freeze`, `scene`, `unreal`, `overrides list`, `concept`,
//! `kit`, `flow`, `tracker` and `feedback`, with the same outputs (JSON, Markdown, HTML, JPEG).
//! Each module is a library with typed inputs and outputs; [`cli`] has one function per
//! command, so the `turboux` binary can mount them.
//!
//! | Module | Reference | Content |
//! |---|---|---|
//! | [`project`] | `project.mjs`, `id-map.mjs`, `geom-util.mjs`, `asset-index.mjs` | project folder, ID maps, golden set, visibility, asset index |
//! | [`contract`] | `contract.mjs`, `screen-spec.mjs` | contract build, diff, pack, native compare, screen spec |
//! | [`freeze`] | `commands/freeze.mjs` | revisions on disk: freeze, diff, list |
//! | [`scene`] | `scene.mjs` | contract to scene document, scene checks |
//! | [`unreal`] | `unreal.mjs` | read-only game index, binding resolution, search, provenance plan |
//! | [`overrides`] | `override-source.mjs` | override records with source hints |
//! | [`concept`] | `concept.mjs` | concept layers to screen elements, proposed records |
//! | [`kit`] | `kit.mjs` | the one-file offline kit |
//! | [`flow`] | `flow-data.mjs`, `flow-page.mjs` | flow checks, layered layout, flow page |
//! | [`image`] | `flow-image.mjs`, `golden-png.mjs` | PNG decode, area downscale, baseline JPEG |
//! | [`tracker`] | `tracker-data.mjs`, `tracker-page.mjs` | tracker data and page |
//! | [`canvas`] | `canvas-doc.mjs`, `src/live-layout.js` | canvas document and seeded layout |
//! | [`feedback`] | `commands/feedback.mjs` | feedback import, merge, list |
//!
//! Every input is untrusted: sizes, counts and depths are bounded, and no function panics on
//! input. Project files are read through `turboux_core::storage`.

#![forbid(unsafe_code)]
// Pedantic style lints that conflict with a step by step port of the reference:
// - the functions keep the order and the short names of the reference, so a review can compare
//   them line by line (`too_many_lines`, `many_single_char_names`, `similar_names`);
// - `===` on numbers is the behavior to reproduce (`float_cmp`);
// - the reference compares file extensions with their case (`case_sensitive_...`);
// - pages and reports are built once per run (`format_collect`, `format_push_string`);
// - numbers follow the JavaScript arithmetic of the reference: every cast is of a value that
//   a check above it bounds, and `min`/`max` keep the NaN rules of `Math.min`/`Math.max`;
// - small private tables and helpers inside long functions keep the reference order.
#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    clippy::manual_clamp,
    clippy::format_push_string,
    clippy::items_after_statements,
    clippy::match_same_arms,
    clippy::type_complexity,
    clippy::implicit_hasher,
    clippy::assigning_clones,
    clippy::map_unwrap_or,
    clippy::default_trait_access,
    clippy::naive_bytecount,
    clippy::manual_checked_ops,
    clippy::too_many_lines,
    clippy::many_single_char_names,
    clippy::similar_names,
    clippy::float_cmp,
    clippy::case_sensitive_file_extension_comparisons,
    clippy::format_collect
)]

pub mod js;

pub mod canvas;
pub mod cli;
pub mod concept;
pub mod contract;
pub mod feedback;
pub mod flow;
pub mod freeze;
pub mod image;
pub mod jsonv;
pub mod kit;
pub mod overrides;
pub mod project;
pub mod scene;
pub mod tracker;
pub mod unreal;

use turboux_core::CoreError;

/// The error type of the crate.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum Error {
    /// A command cannot go on; the text is for the person who ran it (`ctx.fail` of the
    /// reference).
    #[error("{0}")]
    Fail(String),
    /// An error of the project model or the storage.
    #[error(transparent)]
    Core(#[from] CoreError),
    /// A file outside the project (an output, a game tree, a source file) failed.
    #[error("{op} failed for {path}: {source}")]
    Io {
        /// The operation.
        op: &'static str,
        /// The path as given.
        path: String,
        /// The cause.
        #[source]
        source: std::io::Error,
    },
}

impl Error {
    /// A failure with a message.
    pub fn fail(msg: impl Into<String>) -> Self {
        Error::Fail(msg.into())
    }

    /// An I/O error on a path outside the project.
    pub fn io(op: &'static str, path: &std::path::Path, source: std::io::Error) -> Self {
        Error::Io {
            op,
            path: path.display().to_string(),
            source,
        }
    }
}

/// Result alias of the crate.
pub type Result<T> = std::result::Result<T, Error>;
