//! Command line parsing (`args.mjs`): `argv -> { _: [positional...], flags: { name: value|true|false } }`.
//!
//! `--name value` and `--name=value` give a string; a flag followed by another flag or by
//! nothing gives true; `--no-name` gives false, so a command can tell "not given" from "turned
//! off"; `--` ends flag parsing.

use std::collections::HashMap;

/// One flag value.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FlagValue {
    /// `--name value`.
    Str(String),
    /// `--name` alone.
    True,
    /// `--no-name`.
    False,
}

/// Parsed flags.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Flags(pub HashMap<String, FlagValue>);

/// Parsed command line.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Args {
    /// Positional arguments.
    pub positional: Vec<String>,
    /// Flags.
    pub flags: Flags,
}

/// Parses an argument list (without the program name).
pub fn parse_args(argv: &[String]) -> Args {
    let mut out = Args::default();
    let mut i = 0;
    while let Some(a) = argv.get(i) {
        if a == "--" {
            out.positional.extend(argv.iter().skip(i + 1).cloned());
            break;
        }
        if let Some(body) = a.strip_prefix("--").filter(|b| !b.is_empty()) {
            if let Some((k, v)) = body.split_once('=') {
                out.flags
                    .0
                    .insert(k.to_owned(), FlagValue::Str(v.to_owned()));
            } else if let Some(k) = body.strip_prefix("no-") {
                out.flags.0.insert(k.to_owned(), FlagValue::False);
            } else {
                match argv.get(i + 1) {
                    Some(next) if !(next.starts_with("--") && next.len() > 2) => {
                        out.flags
                            .0
                            .insert(body.to_owned(), FlagValue::Str(next.clone()));
                        i += 1;
                    }
                    _ => {
                        out.flags.0.insert(body.to_owned(), FlagValue::True);
                    }
                }
            }
        } else {
            out.positional.push(a.clone());
        }
        i += 1;
    }
    out
}

impl Flags {
    /// The value when it is a string.
    pub fn string(&self, name: &str) -> Option<&str> {
        match self.0.get(name) {
            Some(FlagValue::Str(s)) => Some(s),
            _ => None,
        }
    }

    /// The value as text when the flag is given and not false (`true` for a bare flag).
    pub fn present(&self, name: &str) -> Option<String> {
        match self.0.get(name) {
            Some(FlagValue::Str(s)) if !s.is_empty() => Some(s.clone()),
            Some(FlagValue::True) => Some("true".to_owned()),
            _ => None,
        }
    }

    /// True when the flag is given (any value).
    pub fn has(&self, name: &str) -> bool {
        self.0.contains_key(name)
    }

    /// True for `--no-name`.
    pub fn is_false(&self, name: &str) -> bool {
        self.0.get(name) == Some(&FlagValue::False)
    }

    /// True for a bare `--name`.
    pub fn is_true(&self, name: &str) -> bool {
        self.0.get(name) == Some(&FlagValue::True)
    }

    /// `parseList`: "a,b, c" -> [a, b, c]; a bare flag or an absent one -> [].
    pub fn list(&self, name: &str) -> Vec<String> {
        self.string(name).map(parse_list).unwrap_or_default()
    }

    /// Ports of a flag (`--http-port 8801,8802`), or `default` when absent or bare. A value that
    /// is not a port number fails.
    pub fn ports(&self, name: &str, default: &[u16]) -> Result<Vec<u16>, String> {
        match self.string(name) {
            None => Ok(default.to_vec()),
            Some(v) => parse_list(v)
                .iter()
                .map(|p| {
                    p.parse::<u16>()
                        .map_err(|_| format!("bad --{name} \"{p}\""))
                })
                .collect(),
        }
    }
}

/// "a,b, c" -> [a, b, c].
pub fn parse_list(v: &str) -> Vec<String> {
    v.split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect()
}

/// "1920x1080" -> [1920, 1080]; `None` for a bad value.
pub fn parse_size(v: &str) -> Option<[u32; 2]> {
    let (a, b) = v.trim().split_once(['x', 'X'])?;
    let (a, b) = (a.trim(), b.trim());
    if a.is_empty()
        || b.is_empty()
        || !a.bytes().all(|c| c.is_ascii_digit())
        || !b.bytes().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    Some([a.parse().ok()?, b.parse().ok()?])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_like_the_reference() {
        let argv: Vec<String> = [
            "golden",
            "capture",
            "--out",
            "x",
            "--headed",
            "--no-fit",
            "--stage=#S",
            "--only",
            "a,b",
            "--",
            "--raw",
        ]
        .iter()
        .map(|s| (*s).to_owned())
        .collect();
        let r = parse_args(&argv);
        assert_eq!(r.positional, ["golden", "capture", "--raw"]);
        assert_eq!(r.flags.string("out"), Some("x"));
        assert!(r.flags.is_true("headed"));
        assert!(r.flags.is_false("fit"));
        assert_eq!(r.flags.string("stage"), Some("#S"));
        assert_eq!(r.flags.list("only"), ["a", "b"]);
        assert_eq!(parse_size("1920x1080"), Some([1920, 1080]));
        assert_eq!(parse_size("big"), None);
        assert_eq!(parse_list(" a, b ,,c"), ["a", "b", "c"]);
    }
}
