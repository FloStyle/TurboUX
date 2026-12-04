//! String enums of the project files.
//!
//! `text_enum!` makes a closed enum: an unknown text is a read error that lists the allowed
//! values. `open_text_enum!` makes an open enum for the sets that the reference only warns
//! about (flow patterns, edge kinds): an unknown text is kept in `Other` and written back as it
//! was. Both give a TypeScript union of the string literals (open: `| (string & {})`).

/// Defines a closed string enum. See the module doc.
macro_rules! text_enum {
    ($(#[$doc:meta])* $name:ident { $( $(#[$vdoc:meta])* $variant:ident => $text:literal ),+ $(,)? }) => {
        $(#[$doc])*
        #[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
        pub enum $name {
            $( $(#[$vdoc])* #[doc = concat!("File text: `", $text, "`.")] $variant, )+
        }

        impl $name {
            /// Every value, in the order of the reference.
            pub const ALL: &'static [$name] = &[$($name::$variant),+];

            /// The text of the value in the files.
            pub fn as_str(self) -> &'static str {
                match self { $( $name::$variant => $text, )+ }
            }

            /// The value of a text, or `None` for an unknown text.
            pub fn from_text(text: &str) -> Option<Self> {
                match text { $( $text => Some($name::$variant), )+ _ => None }
            }

            /// The allowed texts joined with ", ", for messages.
            pub fn allowed() -> String {
                [$($text),+].join(", ")
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(self.as_str())
            }
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
                s.serialize_str(self.as_str())
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                let text = <std::borrow::Cow<'de, str> as serde::Deserialize>::deserialize(d)?;
                $name::from_text(&text).ok_or_else(|| {
                    serde::de::Error::custom(format!(
                        "{:?} is not one of {}",
                        text.chars().take(40).collect::<String>(),
                        $name::allowed()
                    ))
                })
            }
        }

        impl ts_rs::TS for $name {
            type WithoutGenerics = Self;
            type OptionInnerType = Self;
            const IS_ENUM: bool = true;
            fn name(_: &ts_rs::Config) -> String { stringify!($name).to_owned() }
            fn inline(_: &ts_rs::Config) -> String {
                [$(concat!("\"", $text, "\"")),+].join(" | ")
            }
            fn decl(cfg: &ts_rs::Config) -> String {
                format!("type {} = {};", stringify!($name), <Self as ts_rs::TS>::inline(cfg))
            }
            fn decl_concrete(cfg: &ts_rs::Config) -> String { <Self as ts_rs::TS>::decl(cfg) }
            fn docs() -> Option<String> {
                let docs: &[&str] = &[$(stringify!($doc)),*];
                let text: Vec<String> = docs.iter().filter_map(|d| crate::text_enum::doc_text(d)).collect();
                if text.is_empty() { None } else { Some(text.join("\n")) }
            }
        }
    };
}

/// Defines an open string enum. See the module doc.
macro_rules! open_text_enum {
    ($(#[$doc:meta])* $name:ident { $( $(#[$vdoc:meta])* $variant:ident => $text:literal ),+ $(,)? }) => {
        $(#[$doc])*
        #[derive(Clone, PartialEq, Eq, Hash, Debug)]
        pub enum $name {
            $( $(#[$vdoc])* #[doc = concat!("File text: `", $text, "`.")] $variant, )+
            /// A text that the reference does not know. It is kept and written back.
            Other(Box<str>),
        }

        impl $name {
            /// The known texts, in the order of the reference.
            pub const KNOWN: &'static [&'static str] = &[$($text),+];

            /// The text of the value in the files.
            pub fn as_str(&self) -> &str {
                match self { $( $name::$variant => $text, )+ $name::Other(t) => t }
            }

            /// The value of a text. An unknown text gives `Other`.
            pub fn from_text(text: &str) -> Self {
                match text { $( $text => $name::$variant, )+ other => $name::Other(other.into()) }
            }

            /// True for a value of the known set.
            pub fn is_known(&self) -> bool {
                !matches!(self, $name::Other(_))
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(self.as_str())
            }
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
                s.serialize_str(self.as_str())
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                let text = <std::borrow::Cow<'de, str> as serde::Deserialize>::deserialize(d)?;
                Ok($name::from_text(&text))
            }
        }

        impl ts_rs::TS for $name {
            type WithoutGenerics = Self;
            type OptionInnerType = Self;
            fn name(_: &ts_rs::Config) -> String { stringify!($name).to_owned() }
            fn inline(_: &ts_rs::Config) -> String {
                let mut parts: Vec<&str> = vec![$(concat!("\"", $text, "\"")),+];
                parts.push("(string & {})");
                parts.join(" | ")
            }
            fn decl(cfg: &ts_rs::Config) -> String {
                format!("type {} = {};", stringify!($name), <Self as ts_rs::TS>::inline(cfg))
            }
            fn decl_concrete(cfg: &ts_rs::Config) -> String { <Self as ts_rs::TS>::decl(cfg) }
            fn docs() -> Option<String> {
                let docs: &[&str] = &[$(stringify!($doc)),*];
                let text: Vec<String> = docs.iter().filter_map(|d| crate::text_enum::doc_text(d)).collect();
                if text.is_empty() { None } else { Some(text.join("\n")) }
            }
        }
    };
}

/// Turns `doc = "text"` (the token text of a doc attribute) into `text`.
#[doc(hidden)]
pub fn doc_text(attr: &str) -> Option<String> {
    let rest = attr
        .trim()
        .strip_prefix("doc")?
        .trim_start()
        .strip_prefix('=')?
        .trim();
    let rest = rest.strip_prefix('r').unwrap_or(rest).trim_matches('#');
    let inner = rest.strip_prefix('"')?.strip_suffix('"')?;
    Some(inner.trim().replace("\\\"", "\""))
}
