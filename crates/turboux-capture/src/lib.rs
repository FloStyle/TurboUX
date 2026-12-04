//! `turboux-capture`: a headless browser over the Chrome `DevTools` Protocol (CDP), and every
//! TurboUX tool that needs a real page.
//!
//! | Module | Content |
//! |---|---|
//! | [`browser`] | find, start and stop the browser (own profile, stop by process handle) |
//! | [`cdp`] | the `DevTools` connection, pages, eval, screenshot, key and mouse events |
//! | [`server`] | local HTTP server on loopback (folder or in-memory pages, Range, no cache) |
//! | [`harness`] | the deterministic page harness injected for captures |
//! | [`golden`] | golden configuration, capture, compare, report |
//! | [`png_io`] | PNG decode to RGBA and encode |
//! | [`templates`] | template capture of the component registry |
//! | [`intake`] | intake check of an untrusted one-shot page |
//! | [`verify`] | override verify (A/B capture and regression) |
//! | [`cli`] | the commands `golden`, `components capture`, `intake check`, `overrides verify` |
//!
//! No Node process is started by this crate. Every browser call has a time limit, and every
//! value that comes back from a page has a size limit.

#![deny(unsafe_code)]
// Numbers of the reference are JavaScript numbers (f64). The ports of its rules cast between
// f64 and integers after a clamp or a bound check, and compare with `===` semantics.
#![allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    clippy::float_cmp
)]
// Formulas keep the short names of the reference (x, y, w, h, r, g, b, a).
#![allow(clippy::many_single_char_names)]
// The capture and verify steps follow the reference in one readable sequence.
#![allow(clippy::too_many_lines)]
// The large futures are awaited once per command, never stored or moved in a loop.
#![allow(clippy::large_futures)]
#![allow(clippy::format_push_string, clippy::assigning_clones)]

pub mod browser;
pub mod cdp;
pub mod cli;
pub mod error;
pub mod golden;
pub mod harness;
pub mod intake;
pub mod png_io;
mod proc_guard;
pub mod server;
pub mod templates;
pub mod verify;
mod ws;

pub use error::{CaptureError, CaptureResult};
