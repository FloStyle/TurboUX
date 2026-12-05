//! `turboux-text`: the JavaScript-compatible text and number rules and the HTML cleaner that
//! the TurboUX tools share.
//!
//! The reference tools are JavaScript. Their outputs depend on details of the language:
//! `Number()` and `parseFloat()` of a text, `Math.round`, `toFixed(0)`, string order by UTF-16
//! code units, `padEnd`, `String(value)`, truthiness and the white space class `\s`. Before
//! this crate, `turboux-build`, `turboux-lint` and `turboux-contract` each had a copy of some of
//! these rules. Each rule now has one home:
//!
//! | Module | Content |
//! |---|---|
//! | [`js`] | numbers and strings with the JavaScript semantics |
//! | [`value`] | `String(v)`, truthiness and `JSON.stringify` of a [`turboux_core::json::Json`] value |
//! | [`html`] | `sanitizeHtml` and `cssRulesFor` of `tux/lib/components.mjs` |
//!
//! The rules that `turboux-core` already holds for its JSON writer (white space, `trim`,
//! length in UTF-16 units, the text of a number, `Math.round`) are re-exported from [`js`], so
//! a caller needs one module.
//!
//! No function panics on input, and every function is linear in the size of its input.

#![forbid(unsafe_code)]
// JavaScript compares numbers exactly; the port must give the same results.
#![allow(clippy::float_cmp)]

pub mod html;
pub mod js;
pub mod value;
