//! Identifier newtypes.
//!
//! An identifier is checked once, when it is made ([`ProjectId::new`], `TryFrom`, or a serde
//! read). Code that holds a `ScreenId` holds a valid screen ID: an unchecked string cannot take
//! its place. The text is kept in an `Arc<str>`, so a clone is a reference count increment.
//!
//! On the TypeScript side each ID is a branded string (`string & { readonly __brand: "ScreenId" }`):
//! a plain string does not type check where an ID is expected.

use std::fmt;
use std::sync::Arc;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::error::CoreError;
use crate::json::MapKey;

fn ascii_alnum(c: u8) -> bool {
    c.is_ascii_alphanumeric()
}
fn lower_alnum(c: u8) -> bool {
    c.is_ascii_lowercase() || c.is_ascii_digit()
}

/// Checks `^[first][rest]{0,max-1}$` on ASCII bytes and refuses `..` when `no_dots` is set.
fn check(
    value: &str,
    max: usize,
    first: fn(u8) -> bool,
    rest: fn(u8) -> bool,
    no_dots: bool,
) -> bool {
    let b = value.as_bytes();
    match b.split_first() {
        None => false,
        Some((head, tail)) => {
            b.len() <= max
                && first(*head)
                && tail.iter().all(|c| rest(*c))
                && !(no_dots && value.contains(".."))
        }
    }
}

macro_rules! id_type {
    ($(#[$doc:meta])* $name:ident, $what:literal, $rule:literal, $valid:expr) => {
        $(#[$doc])*
        #[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
        pub struct $name(Arc<str>);

        impl $name {
            /// The rule of this identifier, for messages and docs.
            pub const RULE: &'static str = $rule;

            /// Checks the text and makes the identifier.
            ///
            /// Fails with [`CoreError::Invalid`] when the text breaks the rule [`Self::RULE`].
            pub fn new(value: &str) -> Result<Self, CoreError> {
                let valid: fn(&str) -> bool = $valid;
                if valid(value) {
                    Ok($name(Arc::from(value)))
                } else {
                    Err(CoreError::invalid($what, format!("{} does not match {}", short(value), $rule)))
                }
            }

            /// True when the text is a valid identifier of this kind.
            pub fn is_valid(value: &str) -> bool {
                let valid: fn(&str) -> bool = $valid;
                valid(value)
            }

            /// Makes an identifier from a text that the caller built in the form of the rule.
            /// A debug build checks the rule.
            #[allow(dead_code)]
            pub(crate) fn trusted(value: &str) -> Self {
                debug_assert!($name::is_valid(value));
                $name(Arc::from(value))
            }

            /// The identifier text.
            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl fmt::Debug for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, "{}({:?})", stringify!($name), &*self.0)
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }

        impl AsRef<str> for $name {
            fn as_ref(&self) -> &str {
                &self.0
            }
        }

        impl std::borrow::Borrow<str> for $name {
            fn borrow(&self) -> &str {
                &self.0
            }
        }

        impl TryFrom<&str> for $name {
            type Error = CoreError;
            fn try_from(value: &str) -> Result<Self, CoreError> {
                $name::new(value)
            }
        }

        impl TryFrom<String> for $name {
            type Error = CoreError;
            fn try_from(value: String) -> Result<Self, CoreError> {
                $name::new(&value)
            }
        }

        impl Serialize for $name {
            fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(&self.0)
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
                $name::new(&text).map_err(serde::de::Error::custom)
            }
        }

        impl MapKey for $name {
            fn from_key(key: String) -> Result<Self, String> {
                $name::new(&key).map_err(|e| e.to_string())
            }
            fn key_str(&self) -> &str {
                &self.0
            }
        }

        impl ts_rs::TS for $name {
            type WithoutGenerics = Self;
            type OptionInnerType = Self;
            fn name(_: &ts_rs::Config) -> String {
                stringify!($name).to_owned()
            }
            fn inline(_: &ts_rs::Config) -> String {
                concat!("string & { readonly __brand: \"", stringify!($name), "\" }").to_owned()
            }
            fn decl(cfg: &ts_rs::Config) -> String {
                format!("type {} = {};", stringify!($name), <Self as ts_rs::TS>::inline(cfg))
            }
            fn decl_concrete(cfg: &ts_rs::Config) -> String {
                <Self as ts_rs::TS>::decl(cfg)
            }
            fn docs() -> Option<String> {
                Some(concat!("Branded identifier. Rule: `", $rule, "`.").to_owned())
            }
        }
    };
}

fn short(value: &str) -> String {
    let mut s: String = value.chars().take(60).collect();
    if s.len() < value.len() {
        s.push_str("...");
    }
    format!("{s:?}")
}

id_type!(
    /// ID of a live project (`project.json` `id`). The store ID rule: lower case, 80 characters.
    ProjectId, "project id", "^[a-z][a-z0-9._-]{0,79}$, no \"..\"",
    |v| check(v, 80, |c| c.is_ascii_lowercase(), |c| lower_alnum(c) || b"._-".contains(&c), true)
);
id_type!(
    /// ID of a screen of `flow.json` (`safeName` of the reference: 120 characters).
    ScreenId, "screen", "^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$, no \"..\"",
    |v| check(v, 120, ascii_alnum, |c| ascii_alnum(c) || b"._-".contains(&c), true)
);
id_type!(
    /// ID of a state of `states.json`. The reference accepts `^[A-Za-z0-9._-]+$`; this rule also
    /// asks for a letter or digit first, 160 characters at most and no `..`, because a state ID
    /// names files (`golden/<state>.geom.json`).
    StateId, "state", "^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$, no \"..\"",
    |v| check(v, 160, ascii_alnum, |c| ascii_alnum(c) || b"._-".contains(&c), true)
);
id_type!(
    /// ID of an element of an ID map (`ids/*.json`). `[*]` marks a repeated item.
    ElementId, "element id", "^[A-Za-z0-9_.:\\-\\[\\]*]{1,200}$",
    |v| {
        let ok = |c: u8| ascii_alnum(c) || b"_.:-[]*".contains(&c);
        check(v, 200, ok, ok, false)
    }
);
id_type!(
    /// ID of a component of the registry and of an ID map entry (`COMPONENT_RE`).
    ComponentId, "component", "^[A-Za-z0-9_.:-]{1,120}$",
    |v| {
        let ok = |c: u8| ascii_alnum(c) || b"_.:-".contains(&c);
        check(v, 120, ok, ok, false)
    }
);
id_type!(
    /// ID of an override record: `o-` and 8 hex digits for a "set" record (FNV-1a of the target
    /// and the state scope), `i-` and 6 to 40 lower case letters or digits for an "insert" record.
    RecordId, "record id", "^o-[0-9a-f]{8}$ or ^i-[0-9a-z]{6,40}$",
    |v| {
        if let Some(hex) = v.strip_prefix("o-") {
            hex.len() == 8 && hex.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        } else if let Some(rest) = v.strip_prefix("i-") {
            (6..=40).contains(&rest.len()) && rest.bytes().all(lower_alnum)
        } else {
            false
        }
    }
);
id_type!(
    /// Name that the service turns into a folder name: a concept ID or an intake page name
    /// (`ITEM_NAME` of the reference).
    ItemName, "name", "^[a-z0-9][a-z0-9._-]{0,63}$, no \"..\"",
    |v| check(v, 64, lower_alnum, |c| lower_alnum(c) || b"._-".contains(&c), true)
);
id_type!(
    /// ID of a background job: `job-` and 8 lower case hex digits.
    JobId, "job id", "^job-[0-9a-f]{8}$",
    |v| v.strip_prefix("job-").is_some_and(|h| h.len() == 8 && h.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)))
);

/// Integer revision of a mutable project file.
///
/// It starts at 0 (no file) and grows by 1 per write. It stays at or below
/// [`Revision::MAX`] (`Number.MAX_SAFE_INTEGER`), so that JavaScript reads it exactly.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Debug, Default, Serialize)]
#[serde(transparent)]
pub struct Revision(u64);

impl Revision {
    /// The largest revision (2^53 - 1).
    pub const MAX: u64 = 9_007_199_254_740_991;
    /// Revision of a file that does not exist yet.
    pub const ZERO: Revision = Revision(0);

    /// Makes a revision. Fails with [`CoreError::Invalid`] above [`Revision::MAX`].
    pub fn new(value: u64) -> Result<Self, CoreError> {
        if value > Self::MAX {
            Err(CoreError::invalid("revision", "exceeds 2^53 - 1"))
        } else {
            Ok(Revision(value))
        }
    }

    /// The number.
    pub fn get(self) -> u64 {
        self.0
    }

    /// The next revision. Fails with [`CoreError::LimitReached`] at [`Revision::MAX`].
    pub fn next(self) -> Result<Self, CoreError> {
        if self.0 >= Self::MAX {
            Err(CoreError::LimitReached("Revision exhausted".to_owned()))
        } else {
            Ok(Revision(self.0 + 1))
        }
    }
}

impl fmt::Display for Revision {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl<'de> Deserialize<'de> for Revision {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let n = u64::deserialize(deserializer)?;
        Revision::new(n).map_err(serde::de::Error::custom)
    }
}

impl ts_rs::TS for Revision {
    type WithoutGenerics = Self;
    type OptionInnerType = Self;
    fn name(_: &ts_rs::Config) -> String {
        "Revision".to_owned()
    }
    fn inline(_: &ts_rs::Config) -> String {
        "number".to_owned()
    }
    fn decl(_: &ts_rs::Config) -> String {
        "type Revision = number;".to_owned()
    }
    fn decl_concrete(cfg: &ts_rs::Config) -> String {
        <Self as ts_rs::TS>::decl(cfg)
    }
    fn docs() -> Option<String> {
        Some("Integer revision of a project file: 0 to 2^53 - 1. Not branded: clients add and compare revisions.".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_accept_and_refuse() {
        assert!(ProjectId::is_valid("demo.live"));
        assert!(!ProjectId::is_valid("Demo"));
        assert!(!ProjectId::is_valid("a..b"));
        assert!(!ProjectId::is_valid(&"a".repeat(81)));
        assert!(ScreenId::is_valid("store.offer"));
        assert!(!ScreenId::is_valid(".hidden"));
        assert!(!ScreenId::is_valid("a/b"));
        assert!(StateId::is_valid("home.main"));
        assert!(!StateId::is_valid("../x"));
        assert!(ElementId::is_valid("shop.tile[*]"));
        assert!(!ElementId::is_valid("a b"));
        assert!(RecordId::is_valid("o-0a1b2c3d"));
        assert!(RecordId::is_valid("i-abc123"));
        assert!(!RecordId::is_valid("o-0A1B2C3D"));
        assert!(!RecordId::is_valid("i-ab"));
        assert!(JobId::is_valid("job-0123abcd"));
        assert!(ItemName::is_valid("c-1234abcd"));
        assert!(!ItemName::is_valid("C-1"));
        assert!(Revision::new(Revision::MAX).is_ok());
        assert!(Revision::new(Revision::MAX + 1).is_err());
        assert!(Revision::new(Revision::MAX).unwrap().next().is_err());
    }

    #[test]
    fn serde_checks_ids() {
        let ok: ScreenId = serde_json::from_str("\"home\"").unwrap();
        assert_eq!(ok.as_str(), "home");
        assert!(serde_json::from_str::<ScreenId>("\"..\"").is_err());
        assert!(serde_json::from_str::<ScreenId>("\"a\\u0000b\"").is_err());
        assert!(serde_json::from_str::<Revision>("-1").is_err());
        assert!(serde_json::from_str::<Revision>("1.5").is_err());
    }
}
