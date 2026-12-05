//! The seven rules of the reference, in run order (the order of their file names).

mod asset_provenance;
mod component_no_anonymous;
mod grid_block_on_grid;
mod id_coverage;
mod nav_single_tabs;
mod string_keyed;
mod token_no_raw_value;

pub use grid_block_on_grid::{check_geometry, grid_lines, GridLines};
pub use nav_single_tabs::{prompt_axes, PromptAxis};

use crate::engine::{Field, Rule};

/// `severity, file, line, count, key, message`.
pub(crate) const FILE_COUNT: &[Field] = &[
    Field::Severity,
    Field::File,
    Field::Line,
    Field::Count,
    Field::Key,
    Field::Message,
];
/// `severity, file, key, message`.
pub(crate) const FILE: &[Field] = &[Field::Severity, Field::File, Field::Key, Field::Message];
/// `severity, element, key, message`.
pub(crate) const ELEMENT: &[Field] = &[Field::Severity, Field::Element, Field::Key, Field::Message];
/// `severity, screen, state, key, message`.
pub(crate) const SCREEN_STATE: &[Field] = &[
    Field::Severity,
    Field::Screen,
    Field::State,
    Field::Key,
    Field::Message,
];
/// `severity, state, element, key, message`.
pub(crate) const STATE_ELEMENT: &[Field] = &[
    Field::Severity,
    Field::State,
    Field::Element,
    Field::Key,
    Field::Message,
];
/// `severity, screen, key, message`.
pub(crate) const SCREEN: &[Field] = &[Field::Severity, Field::Screen, Field::Key, Field::Message];
/// `severity, state, key, message`.
pub(crate) const STATE: &[Field] = &[Field::Severity, Field::State, Field::Key, Field::Message];

/// All rules in run order.
pub fn all() -> Vec<Box<dyn Rule>> {
    vec![
        Box::new(asset_provenance::AssetProvenance),
        Box::new(component_no_anonymous::ComponentNoAnonymous),
        Box::new(grid_block_on_grid::GridBlockOnGrid),
        Box::new(id_coverage::IdCoverage),
        Box::new(nav_single_tabs::NavSingleTabs),
        Box::new(string_keyed::StringKeyed),
        Box::new(token_no_raw_value::TokenNoRawValue),
    ]
}
