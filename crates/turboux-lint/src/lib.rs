//! `turboux-lint`: the registries and the lint of a TurboUX live project.
//!
//! - [`engine`]: the lint engine (rules, findings with stable keys, statistics, the ratchet
//!   baseline, the decisions of the owner, `findings.json` and the HTML report);
//! - [`rules`]: the seven rules of the reference;
//! - [`tokens`]: the token registry (scan, normalization, stable names, merge candidates);
//! - [`components`]: the component registry, data part (mapped components, clusters, recipes,
//!   sanitize, the jobs and the browser expression of the template capture);
//! - [`provenance`]: coverage of the provenance records and `fill`;
//! - [`idmap`]: ID maps (load, order, offline selector resolution on golden geometry);
//! - [`assets`]: the asset index (geometry hash to source value), globs, provenance records;
//! - [`golden`]: a golden set and the per-element facts of a geometry;
//! - [`cli`]: the commands `lint`, `tokens`, `components`, `provenance`.
//!
//! The behavior reference is the JavaScript tooling (`tux/`). The [`js`] module holds the
//! JavaScript semantics that the outputs depend on. Every file access goes through
//! `turboux_core::storage`.

#![forbid(unsafe_code)]
// JavaScript compares numbers exactly; the port must give the same results, so exact float
// comparisons are the intended behavior here.
#![allow(clippy::float_cmp)]
// Public functions take the standard maps that the crate builds; no other hasher is used.
#![allow(clippy::implicit_hasher)]
// A map lookup with a "found" and a "new entry" arm reads best as one match.
#![allow(clippy::single_match_else)]

pub mod assets;
pub mod cli;
pub mod components;
pub mod engine;
pub mod error;
pub mod golden;
pub mod idmap;
pub mod js;
pub mod project;
pub mod provenance;
pub mod rules;
pub mod tokens;

pub use error::{LintError, LintResult};
