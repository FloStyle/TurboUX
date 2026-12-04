//! Element ID maps of a project (`<ids>/*.json`): load, order, and resolve on golden geometry.
//!
//! Order (`orderIdMaps` of the reference): the first map that claims an element wins, so a
//! popup map must come before the map of the page under it. With `flow.json` `screenOrder`:
//! the screens of `screenOrder`, then the other screens in `flow.json` order, then the maps of
//! unknown screens, then the shared maps (file name starts with `_`). Without `screenOrder`:
//! screen maps by file name, shared maps last.
//!
//! Offline resolution ([`resolve_ids`]) applies the selectors of the maps to a geometry, as the
//! capture does in the browser. The geometry knows the tag, the classes and the position of
//! each element under the stage, so only this selector subset is supported:
//!
//! | Supported | Refused |
//! |---|---|
//! | type `div`, universal `*` | ID `#x` (the geometry has no `id` attribute) |
//! | class `.a.b` | attribute `[x]`, `[x=y]` |
//! | `:nth-child(N)` with an integer `N`, `:first-child` | other pseudo-classes, `:not()`, `An+B`, pseudo-elements |
//! | descendant (space) and child (`>`) combinators | sibling combinators `+` and `~` |
//! | selector lists `a, b` | escapes `\`, namespaces `\|`, strings |
//!
//! Limits: a compound can only match an element under the stage, so a selector that needs the
//! stage or one of its ancestors (`#stage .x`, `body .x`) matches nothing offline. The `when`
//! condition of a map is JavaScript: the caller says which maps are active (see
//! [`active_from_geometry`]).

use std::collections::{HashMap, HashSet};

use turboux_core::json::{self, Json};
use turboux_core::storage::FolderStore;
use turboux_core::validate::MAX_AUTHORED_FILE;

use crate::error::{LintError, LintResult};
use crate::golden::{parent_path, GeomView};
use crate::js;
use crate::project::{list_dir, read_bytes, read_json_lenient};

/// One map of an ID map file.
#[derive(Clone, Debug, PartialEq)]
pub struct IdMap {
    /// File name in the ID map folder.
    pub file: String,
    /// `screen` of the map, or the file name without `.json`.
    pub screen: String,
    /// `when` condition, or `true`.
    pub when: String,
    /// True for a shared map (file name starts with `_`).
    pub shared: bool,
    /// The element entries as written (`id`, `selector`, `component`, other keys).
    pub elements: Vec<Json>,
}

impl IdMap {
    /// The element ID of an entry when it is a text.
    pub fn entry_id(e: &Json) -> Option<&str> {
        e.get("id").and_then(Json::as_str)
    }

    /// The selector of an entry when it is a text.
    pub fn entry_selector(e: &Json) -> Option<&str> {
        e.get("selector").and_then(Json::as_str)
    }
}

/// The screen order facts of `flow.json` that the map order uses.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct FlowOrder {
    /// `screenOrder` when it is a non-empty list.
    pub screen_order: Option<Vec<Json>>,
    /// Screen IDs of `screens`, in order (`None` for an entry with no text ID).
    pub screens: Vec<Option<String>>,
}

/// Reads the order facts of `flow.json`, or `None` when the file is missing or not usable
/// (`loadFlowOrder` of the reference).
pub fn load_flow_order(store: &FolderStore) -> Option<FlowOrder> {
    let f = read_json_lenient(store, "flow.json", MAX_AUTHORED_FILE)?;
    if !matches!(f, Json::Object(_)) {
        return None;
    }
    let screens = match f.get("screens") {
        None | Some(Json::Null) => Vec::new(),
        Some(Json::Array(list)) => list
            .iter()
            .map(|s| s.get("id").and_then(Json::as_str).map(str::to_owned))
            .collect(),
        Some(_) => return None,
    };
    let screen_order = js::get_arr(&f, "screenOrder")
        .filter(|l| !l.is_empty())
        .cloned();
    Some(FlowOrder {
        screen_order,
        screens,
    })
}

/// Facts of one row for [`order_id_maps`].
#[derive(Clone, Debug)]
pub struct MapRow {
    /// File name.
    pub file: String,
    /// Screen of the map.
    pub screen: String,
    /// True for a shared map.
    pub shared: bool,
}

/// Orders rows as `orderIdMaps` of the reference. Stable: equal rows keep their input order.
pub fn order_id_maps<T>(
    list: Vec<T>,
    flow: Option<&FlowOrder>,
    info: &dyn Fn(&T) -> MapRow,
) -> Vec<T> {
    let mut rows: Vec<(usize, MapRow, T)> = list
        .into_iter()
        .enumerate()
        .map(|(i, v)| (i, info(&v), v))
        .collect();
    let by_name = |a: &MapRow, b: &MapRow| js::cmp(&a.file, &b.file);
    match flow.and_then(|f| f.screen_order.as_ref().map(|o| (f, o))) {
        None => rows.sort_by(|a, b| {
            a.1.shared
                .cmp(&b.1.shared)
                .then_with(|| by_name(&a.1, &b.1))
                .then(a.0.cmp(&b.0))
        }),
        Some((flow, order)) => {
            let mut rank: HashMap<&str, usize> = HashMap::new();
            for id in order.iter().filter_map(Json::as_str) {
                let n = rank.len();
                rank.entry(id).or_insert(n);
            }
            for id in flow.screens.iter().flatten() {
                let n = rank.len();
                rank.entry(id.as_str()).or_insert(n);
            }
            let key = |r: &MapRow| -> u64 {
                if r.shared {
                    2_000_000_000
                } else {
                    rank.get(r.screen.as_str())
                        .map_or(1_000_000_000, |&n| n as u64)
                }
            };
            rows.sort_by(|a, b| {
                key(&a.1)
                    .cmp(&key(&b.1))
                    .then_with(|| by_name(&a.1, &b.1))
                    .then(a.0.cmp(&b.0))
            });
        }
    }
    rows.into_iter().map(|r| r.2).collect()
}

/// Loads the maps of the ID map folder in the order of [`order_id_maps`]. A missing folder gives
/// no map. Fails on a file that is not valid JSON (with its name).
pub fn load_id_maps(store: &FolderStore, ids_dir: &str) -> LintResult<Vec<IdMap>> {
    let mut files: Vec<String> = list_dir(store, ids_dir)?
        .into_iter()
        .filter(|(n, is_dir)| {
            // The reference reads `*.json` with a case-sensitive test.
            #[allow(clippy::case_sensitive_file_extension_comparisons)]
            let json = n.ends_with(".json");
            !is_dir && json
        })
        .map(|(n, _)| n)
        .collect();
    files.sort_by(|a, b| {
        a.starts_with('_')
            .cmp(&b.starts_with('_'))
            .then_with(|| js::cmp(a, b))
    });
    let mut maps = Vec::new();
    for f in files {
        let name = format!("{ids_dir}/{f}");
        let Some(bytes) = read_bytes(store, &name, MAX_AUTHORED_FILE)? else {
            continue;
        };
        let v = json::parse(&bytes, MAX_AUTHORED_FILE, &name)?;
        let list: Vec<Json> = match v {
            Json::Array(items) => items,
            other => vec![other],
        };
        for m in list {
            let Some(elements) = js::get_arr(&m, "elements") else {
                continue;
            };
            let screen = js::get_text(&m, "screen")
                .unwrap_or_else(|| f.strip_suffix(".json").unwrap_or(&f).to_owned());
            let when = js::get_text(&m, "when").unwrap_or_else(|| "true".to_owned());
            maps.push(IdMap {
                file: f.clone(),
                screen,
                when,
                shared: f.starts_with('_'),
                elements: elements.clone(),
            });
        }
    }
    let flow = load_flow_order(store);
    Ok(order_id_maps(maps, flow.as_ref(), &|m: &IdMap| MapRow {
        file: m.file.clone(),
        screen: m.screen.clone(),
        shared: m.shared,
    }))
}

/// One element definition that applies to a screen, with its map.
#[derive(Clone, Debug, PartialEq)]
pub struct ScreenElement<'a> {
    /// The entry as written.
    pub entry: &'a Json,
    /// Screen of its map.
    pub map: &'a str,
    /// True when the map is shared.
    pub shared: bool,
}

/// The element definitions of the maps that apply to a screen: the screen maps, then the
/// shared ones; the first definition of an ID wins (`elementsForScreen`).
pub fn elements_for_screen<'a>(maps: &'a [IdMap], screen: &str) -> Vec<ScreenElement<'a>> {
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for m in maps {
        if m.screen != screen && !m.shared {
            continue;
        }
        for e in &m.elements {
            let key = e
                .get("id")
                .map_or_else(|| "undefined".to_owned(), js::compact);
            if seen.insert(key) {
                out.push(ScreenElement {
                    entry: e,
                    map: &m.screen,
                    shared: m.shared,
                });
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Offline selector subset

/// Most compounds in one complex selector.
pub const MAX_COMPOUNDS: usize = 32;
/// Most alternatives in one selector list.
pub const MAX_ALTERNATIVES: usize = 64;
/// Longest selector text.
pub const MAX_SELECTOR: usize = 2000;

#[derive(Clone, Debug, PartialEq, Eq)]
struct Compound {
    tag: Option<String>,
    classes: Vec<String>,
    nth: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Comb {
    Descendant,
    Child,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Complex {
    /// Left to right.
    compounds: Vec<Compound>,
    /// `combinators[k]` joins `compounds[k]` and `compounds[k + 1]`.
    combinators: Vec<Comb>,
}

/// A parsed selector of the supported subset.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Selector {
    alternatives: Vec<Complex>,
}

fn is_ident_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '-' || c == '_' || !c.is_ascii()
}

impl Selector {
    /// Parses a selector. Fails with the reason for a feature outside the subset (see the module
    /// doc), an empty part or a text above the limits.
    pub fn parse(text: &str) -> Result<Selector, String> {
        if text.len() > MAX_SELECTOR {
            return Err("selector longer than 2000 bytes".to_owned());
        }
        let mut alternatives = Vec::new();
        for part in text.split(',') {
            if alternatives.len() >= MAX_ALTERNATIVES {
                return Err("more than 64 selectors in the list".to_owned());
            }
            alternatives.push(parse_complex(part)?);
        }
        Ok(Selector { alternatives })
    }
}

#[allow(clippy::too_many_lines)] // One scanner over the selector text.
fn parse_complex(text: &str) -> Result<Complex, String> {
    let mut compounds: Vec<Compound> = Vec::new();
    let mut combinators = Vec::new();
    let mut pending: Option<Comb> = None;
    let mut cur: Option<Compound> = None;
    let mut chars = text.chars().peekable();
    let ident = |chars: &mut std::iter::Peekable<std::str::Chars<'_>>| {
        let mut s = String::new();
        while let Some(&c) = chars.peek() {
            if is_ident_char(c) {
                s.push(c);
                chars.next();
            } else {
                break;
            }
        }
        s
    };
    while let Some(&c) = chars.peek() {
        if js::is_space(c) || c == '>' {
            chars.next();
            if let Some(done) = cur.take() {
                compounds.push(done);
                pending = Some(Comb::Descendant);
            }
            if c == '>' {
                if compounds.is_empty() || pending == Some(Comb::Child) {
                    return Err("a child combinator with no compound before it".to_owned());
                }
                pending = Some(Comb::Child);
            }
            continue;
        }
        if cur.is_none() {
            if let Some(comb) = pending.take() {
                combinators.push(comb);
            }
            if compounds.len() >= MAX_COMPOUNDS {
                return Err("more than 32 compounds".to_owned());
            }
        }
        let comp = cur.get_or_insert_with(|| Compound {
            tag: None,
            classes: Vec::new(),
            nth: None,
        });
        match c {
            '*' => {
                chars.next();
            }
            '.' => {
                chars.next();
                let name = ident(&mut chars);
                if name.is_empty() {
                    return Err("an empty class name".to_owned());
                }
                comp.classes.push(name);
            }
            ':' => {
                chars.next();
                let name = ident(&mut chars).to_ascii_lowercase();
                match name.as_str() {
                    "first-child" => comp.nth = Some(1),
                    "nth-child" => {
                        if chars.next() != Some('(') {
                            return Err(":nth-child needs an integer argument".to_owned());
                        }
                        let mut arg = String::new();
                        for c in chars.by_ref() {
                            if c == ')' {
                                break;
                            }
                            arg.push(c);
                        }
                        let n = js::trim(&arg).parse::<u32>().map_err(|_| {
                            format!(":nth-child({arg}) is not supported offline (integer only)")
                        })?;
                        comp.nth = Some(n);
                    }
                    other => return Err(format!("pseudo-class :{other} is not supported offline")),
                }
            }
            '#' => {
                return Err(
                    "ID selectors are not supported offline (no id attribute in the geometry)"
                        .to_owned(),
                )
            }
            '[' => return Err("attribute selectors are not supported offline".to_owned()),
            '+' | '~' => return Err("sibling combinators are not supported offline".to_owned()),
            c if is_ident_char(c)
                && comp.tag.is_none()
                && comp.classes.is_empty()
                && comp.nth.is_none() =>
            {
                let name = ident(&mut chars);
                comp.tag = Some(name.to_ascii_lowercase());
            }
            other => return Err(format!("character {other:?} is not supported offline")),
        }
    }
    if let Some(done) = cur.take() {
        compounds.push(done);
    } else if pending == Some(Comb::Child) || compounds.is_empty() {
        return Err("an empty selector part".to_owned());
    }
    Ok(Complex {
        compounds,
        combinators,
    })
}

/// The position facts of a geometry for selector matching.
struct Tree<'v> {
    view: &'v GeomView,
    parent: Vec<Option<usize>>,
    nth: Vec<Option<u32>>,
}

fn nth_of(path: &str) -> Option<u32> {
    let last = path.rsplit('>').next()?;
    let open = last.find(":nth-child(")?;
    let rest = last.get(open + 11..)?;
    rest.strip_suffix(')')?.parse().ok()
}

impl<'v> Tree<'v> {
    fn new(view: &'v GeomView) -> Self {
        let els = &view.geom.elements;
        let mut by_path: HashMap<&str, usize> = HashMap::with_capacity(els.len());
        for (i, e) in els.iter().enumerate() {
            by_path.entry(e.path.as_str()).or_insert(i);
        }
        let parent = els
            .iter()
            .map(|e| {
                let pp = parent_path(&e.path);
                if pp.is_empty() {
                    None
                } else {
                    by_path.get(pp).copied()
                }
            })
            .collect();
        let nth = els.iter().map(|e| nth_of(&e.path)).collect();
        Tree { view, parent, nth }
    }

    fn compound_matches(&self, c: &Compound, i: usize) -> bool {
        let Some(e) = self.view.geom.elements.get(i) else {
            return false;
        };
        if let Some(t) = &c.tag {
            if !e.tag.eq_ignore_ascii_case(t) {
                return false;
            }
        }
        if let Some(n) = c.nth {
            if self.nth.get(i).copied().flatten() != Some(n) {
                return false;
            }
        }
        crate::golden::has_all(self.view.classes_of(i), &c.classes)
    }

    /// Right-to-left match with a memo of failed (compound, element) pairs: linear in
    /// compounds times depth per element.
    fn complex_matches(&self, x: &Complex, i: usize, failed: &mut HashSet<(usize, usize)>) -> bool {
        let last = x.compounds.len().saturating_sub(1);
        self.match_at(x, last, i, failed)
    }

    fn match_at(
        &self,
        x: &Complex,
        k: usize,
        i: usize,
        failed: &mut HashSet<(usize, usize)>,
    ) -> bool {
        if failed.contains(&(k, i)) {
            return false;
        }
        let ok = x
            .compounds
            .get(k)
            .is_some_and(|c| self.compound_matches(c, i))
            && (k == 0
                || match x.combinators.get(k - 1) {
                    Some(Comb::Child) => self
                        .parent
                        .get(i)
                        .copied()
                        .flatten()
                        .is_some_and(|p| self.match_at(x, k - 1, p, failed)),
                    Some(Comb::Descendant) => {
                        let mut a = self.parent.get(i).copied().flatten();
                        let mut found = false;
                        while let Some(p) = a {
                            if self.match_at(x, k - 1, p, failed) {
                                found = true;
                                break;
                            }
                            a = self.parent.get(p).copied().flatten();
                        }
                        found
                    }
                    None => false,
                });
        if !ok {
            failed.insert((k, i));
        }
        ok
    }

    fn select(&self, s: &Selector) -> Vec<usize> {
        let mut out = Vec::new();
        for x in &s.alternatives {
            let mut failed = HashSet::new();
            for i in 0..self.view.geom.elements.len() {
                if self.complex_matches(x, i, &mut failed) {
                    out.push(i);
                }
            }
        }
        if s.alternatives.len() > 1 {
            out.sort_unstable();
            out.dedup();
        }
        out
    }
}

/// The element ID that the maps give to one element.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdHit {
    /// Element ID.
    pub id: String,
    /// Index among the matches of a repeated ID (`[*]` in the ID), else `None`.
    pub idn: Option<u32>,
}

/// Result of [`resolve_ids`].
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Resolution {
    /// One entry per geometry element.
    pub ids: Vec<Option<IdHit>>,
    /// Screens of the active non-shared maps, in map order (`idScreens`).
    pub screens: Vec<String>,
    /// Element IDs whose selector is outside the subset or not a text, with the reason.
    pub refused: Vec<(String, String)>,
}

/// The maps that a captured geometry says were active: the shared maps and the maps of its
/// `idScreens`. A geometry captured with no ID maps (no `idScreens`) activates the shared maps.
pub fn active_from_geometry(view: &GeomView) -> impl Fn(&IdMap) -> bool + '_ {
    move |m: &IdMap| {
        m.shared
            || view
                .geom
                .id_screens
                .as_ref()
                .is_some_and(|s| s.contains(&m.screen))
    }
}

/// Applies the maps to a geometry as the capture does in the browser (`idResolverExpression`
/// and `annotateElements`): maps in order, the first map that claims an element wins, `idn` is
/// the index among the matches of the selector. Linear in elements per compound and depth.
pub fn resolve_ids(maps: &[IdMap], view: &GeomView, active: &dyn Fn(&IdMap) -> bool) -> Resolution {
    let tree = Tree::new(view);
    let n = view.geom.elements.len();
    let mut ids: Vec<Option<IdHit>> = vec![None; n];
    let mut screens = Vec::new();
    let mut refused = Vec::new();
    let mut parsed: HashMap<&str, Result<Selector, String>> = HashMap::new();
    for m in maps {
        if !active(m) {
            continue;
        }
        if !m.shared {
            screens.push(m.screen.clone());
        }
        for e in &m.elements {
            let id = IdMap::entry_id(e).map_or_else(|| "undefined".to_owned(), str::to_owned);
            let Some(sel) = IdMap::entry_selector(e) else {
                refused.push((id, "the selector is not a text".to_owned()));
                continue;
            };
            let parsed_sel = parsed.entry(sel).or_insert_with(|| Selector::parse(sel));
            let s = match parsed_sel {
                Ok(s) => s,
                Err(reason) => {
                    refused.push((id, reason.clone()));
                    continue;
                }
            };
            let repeated = id.contains("[*]");
            for (k, i) in tree.select(s).into_iter().enumerate() {
                if let Some(slot) = ids.get_mut(i) {
                    if slot.is_none() {
                        *slot = Some(IdHit {
                            id: id.clone(),
                            idn: if repeated {
                                u32::try_from(k).ok()
                            } else {
                                None
                            },
                        });
                    }
                }
            }
        }
    }
    Resolution {
        ids,
        screens,
        refused,
    }
}

/// Fails with the reason when a selector is outside the offline subset.
pub fn check_selector(text: &str) -> LintResult<()> {
    Selector::parse(text)
        .map(|_| ())
        .map_err(|r| LintError::data(format!("selector \"{text}\": {r}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subset_parses_and_refuses() {
        assert!(Selector::parse(".bar .prompt").is_ok());
        assert!(Selector::parse("div.a.b > span:nth-child(2), *").is_ok());
        assert!(Selector::parse("#x").is_err());
        assert!(Selector::parse("a + b").is_err());
        assert!(Selector::parse("a:hover").is_err());
        assert!(Selector::parse("[data-x]").is_err());
        assert!(Selector::parse("li:nth-child(2n+1)").is_err());
        assert!(Selector::parse("> a").is_err());
        assert!(Selector::parse("a,").is_err());
        assert!(Selector::parse(&"a ".repeat(40)).is_err());
    }

    #[test]
    fn order_follows_screen_order_then_flow_then_unknown_then_shared() {
        let flow = FlowOrder {
            screen_order: Some(vec![Json::from("pop"), Json::from("home")]),
            screens: vec![Some("home".into()), Some("shop".into())],
        };
        let rows = vec![
            ("_shared.json", "_shared", true),
            ("home.json", "home", false),
            ("other.json", "other", false),
            ("pop.json", "pop", false),
            ("shop.json", "shop", false),
        ];
        let out = order_id_maps(rows, Some(&flow), &|r| MapRow {
            file: r.0.to_owned(),
            screen: r.1.to_owned(),
            shared: r.2,
        });
        let names: Vec<&str> = out.iter().map(|r| r.1).collect();
        assert_eq!(names, ["pop", "home", "shop", "other", "_shared"]);
        let out = order_id_maps(
            vec![("_s.json", true), ("b.json", false), ("a.json", false)],
            None,
            &|r| MapRow {
                file: r.0.to_owned(),
                screen: String::new(),
                shared: r.1,
            },
        );
        assert_eq!(
            out.iter().map(|r| r.0).collect::<Vec<_>>(),
            ["a.json", "b.json", "_s.json"]
        );
    }
}
