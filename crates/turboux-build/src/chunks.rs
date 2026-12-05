//! Finer modules (`tux/lib/chunks.mjs`, `live-contract.md` 9.11): cut an inline script at its
//! top-level statements, group the chunks into files by name rules, and join them back byte for
//! byte.
//!
//! Layout of one script split by declaration:
//!   `modules/NN_slug.chunks.json`  chunk manifest; the shell placeholder names this file
//!   `modules/NN_slug.js`           the chunks of the default group (the script itself)
//!   `modules/<group>.js`           the chunks of a named group (`screens/home` -> `screens.home.js`)
//! A group file holds chunks of one or more scripts; each chunk starts with the marker
//! `/*tux:chunk <n>*/`. `n` counts the chunks of the whole page, so the order is global.
//!
//! The statement cutter is a tokenizer with the exact behavior of the reference, its limits
//! included (they only move a cut; a cut never changes the joined bytes):
//! - a `/` is a regular expression after one of `( , = : [ ! & | ? { } ; + - * % < > ~ ^`, at
//!   the start, or after `return typeof instanceof in of new delete void throw case do else
//!   yield await`; after `)` or `]` it is a division (so `if (x) /re/.test(y)` is misread);
//! - a quote string or a regular expression ends at a line feed when not closed;
//! - a declaration (`function`, `async function`, `const`, `let`, `var`, `class`) at column 0 of
//!   a top-level line starts a new chunk even with no `;` before it (ASI style).

use std::collections::{HashMap, HashSet};

use crate::error::{static_bytes_re, BuildError, BuildResult};
use crate::js::{self, is_latin1_space, JsObject, JsValue};
use crate::jsregex;
use crate::legacy_html::{banner_regex, latin1, Kind, Part};

/// Format marker of a chunk manifest.
pub const CHUNK_FORMAT: &str = "turboux-chunks";
/// File name suffix of a chunk manifest.
pub const MANIFEST_SUFFIX: &str = ".chunks.json";
/// Start of a chunk marker.
pub const MARKER_TEXT: &str = "/*tux:chunk ";

/// The marker of chunk `n`.
pub fn marker(n: u64) -> String {
    format!("/*tux:chunk {n}*/")
}

/// True when a part file name is a chunk manifest.
pub fn is_chunk_manifest(file: &str) -> bool {
    file.ends_with(MANIFEST_SUFFIX)
}

/// The result of [`scan_statements`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Scan {
    /// Offsets where a new top-level statement starts.
    pub cuts: Vec<usize>,
    /// The source with strings, comments, regular expressions, template text and everything
    /// inside brackets as spaces (line feeds kept): a name search sees only top-level code.
    pub skeleton: Vec<u8>,
}

const REGEX_AFTER: &[u8] = b"(,=:[!&|?{};+-*%<>~^";
const REGEX_KEYWORDS: [&[u8]; 14] = [
    b"return",
    b"typeof",
    b"instanceof",
    b"in",
    b"of",
    b"new",
    b"delete",
    b"void",
    b"throw",
    b"case",
    b"do",
    b"else",
    b"yield",
    b"await",
];

fn is_ident(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// `^(?:async\s+function\b|function\b|const\s|let\s|var\s|class\s)` on the next 16 bytes.
fn decl_line(s: &[u8]) -> bool {
    let word_end = |at: usize| s.get(at).is_none_or(|&b| !is_word(b));
    let space_at = |at: usize| s.get(at).is_some_and(|&b| is_latin1_space(b));
    if s.starts_with(b"async") {
        let mut i = 5;
        while space_at(i) {
            i += 1;
        }
        if i > 5 && s.get(i..).is_some_and(|r| r.starts_with(b"function")) && word_end(i + 8) {
            return true;
        }
    }
    (s.starts_with(b"function") && word_end(8))
        || (s.starts_with(b"const") && space_at(5))
        || (s.starts_with(b"let") && space_at(3))
        || (s.starts_with(b"var") && space_at(3))
        || (s.starts_with(b"class") && space_at(5))
}

struct Scanner<'a> {
    src: &'a [u8],
    n: usize,
    sk: Vec<u8>,
    cuts: Vec<usize>,
    depth: i64,
    tpl: Vec<i64>,
    last_sig: Option<u8>,
    last_word: (usize, usize),
    chunk_start: usize,
    sig_since_cut: bool,
    last_code_line_end: Option<usize>,
    line_has_code: bool,
    i: usize,
}

impl Scanner<'_> {
    fn at(&self, k: usize) -> Option<u8> {
        self.src.get(k).copied()
    }
    fn blank(&mut self, a: usize, b: usize) {
        for k in a..b.min(self.n) {
            let v = if self.at(k) == Some(b'\n') {
                b'\n'
            } else {
                b' '
            };
            if let Some(slot) = self.sk.get_mut(k) {
                *slot = v;
            }
        }
    }
    fn keep(&mut self, k: usize, ch: u8) {
        let v = if self.depth > 0 && !b"{}()[]".contains(&ch) {
            b' '
        } else {
            ch
        };
        if let Some(slot) = self.sk.get_mut(k) {
            *slot = v;
        }
    }
    fn cut(&mut self, at: usize) {
        if at > self.chunk_start && at < self.n {
            self.cuts.push(at);
            self.chunk_start = at;
            self.sig_since_cut = false;
        }
    }
    /// Template text from `i` (after the backtick or the `}` of an expression). True when an
    /// expression `${` starts.
    fn template(&mut self) -> bool {
        while let Some(c) = self.at(self.i) {
            let i = self.i;
            if c == b'\\' {
                self.blank(i, i + 2);
                self.i += 2;
                continue;
            }
            if c == b'`' {
                self.blank(i, i + 1);
                self.i += 1;
                return false;
            }
            if c == b'$' && self.at(i + 1) == Some(b'{') {
                self.blank(i, i + 2);
                self.i += 2;
                self.tpl.push(self.depth);
                self.depth += 1;
                return true;
            }
            self.blank(i, i + 1);
            self.i += 1;
        }
        false
    }
    fn after_template(&mut self, expr: bool) {
        if expr {
            self.last_sig = Some(b'{');
        } else {
            self.last_sig = Some(b'a');
            self.last_word = (0, 0);
        }
    }
    fn word_is_regex_keyword(&self) -> bool {
        let w = self
            .src
            .get(self.last_word.0..self.last_word.1)
            .unwrap_or(&[]);
        !w.is_empty() && REGEX_KEYWORDS.contains(&w)
    }
    fn regex_may_start(&self) -> bool {
        match self.last_sig {
            None => true,
            Some(s) => REGEX_AFTER.contains(&s) || self.word_is_regex_keyword(),
        }
    }

    // One loop in the order of the reference, so a review can compare it line by line.
    #[allow(clippy::too_many_lines)]
    fn run(&mut self) {
        while let Some(c) = self.at(self.i) {
            let i = self.i;
            if c == b'\n' {
                if let Some(s) = self.sk.get_mut(i) {
                    *s = b'\n';
                }
                if self.depth == 0 && self.tpl.is_empty() {
                    if self.line_has_code {
                        self.last_code_line_end = Some(i + 1);
                    }
                    self.line_has_code = false;
                    // A statement that ends with ";" or "}" at the end of a line ends the chunk.
                    if self.sig_since_cut && matches!(self.last_sig, Some(b';' | b'}')) {
                        self.cut(i + 1);
                    }
                }
                self.i += 1;
                continue;
            }
            if matches!(c, b' ' | b'\t' | b'\r' | 0x0c | 0x0b) {
                if let Some(s) = self.sk.get_mut(i) {
                    *s = c;
                }
                self.i += 1;
                continue;
            }
            // A declaration at column 0 of a top-level line is a new statement, even with no ";"
            // before it. The comment lines right above it go with it.
            if self.depth == 0
                && self.tpl.is_empty()
                && (i == 0 || self.at(i - 1) == Some(b'\n'))
                && self.sig_since_cut
                && decl_line(self.src.get(i..(i + 16).min(self.n)).unwrap_or(&[]))
            {
                let at = match self.last_code_line_end {
                    Some(e) if e > self.chunk_start => e,
                    _ => i,
                };
                self.cut(at);
            }
            let next = self.at(i + 1);
            if c == b'/' && next == Some(b'/') {
                let end = crate::legacy_html::find(self.src, i, b"\n").unwrap_or(self.n);
                self.blank(i, end);
                self.i = end;
                continue;
            }
            if c == b'/' && next == Some(b'*') {
                let end =
                    crate::legacy_html::find(self.src, i + 2, b"*/").map_or(self.n, |e| e + 2);
                self.blank(i, end);
                self.i = end;
                continue;
            }
            if c == b'"' || c == b'\'' {
                let mut k = i + 1;
                while let Some(b) = self.at(k) {
                    if b == c || b == b'\n' {
                        break;
                    }
                    k += if b == b'\\' { 2 } else { 1 };
                }
                let end = self.n.min(k + 1);
                self.blank(i, end);
                self.i = end;
                self.last_sig = Some(b'a');
                self.last_word = (0, 0);
                self.line_has_code = true;
                self.sig_since_cut = true;
                continue;
            }
            if c == b'`' {
                self.blank(i, i + 1);
                self.i += 1;
                self.line_has_code = true;
                self.sig_since_cut = true;
                let expr = self.template();
                self.after_template(expr);
                continue;
            }
            if c == b'/' && self.regex_may_start() {
                let mut k = i + 1;
                let mut cls = false;
                while let Some(b) = self.at(k) {
                    if b == b'\n' {
                        break;
                    }
                    if b == b'\\' {
                        k += 2;
                        continue;
                    }
                    if b == b'[' {
                        cls = true;
                    } else if b == b']' {
                        cls = false;
                    } else if b == b'/' && !cls {
                        break;
                    }
                    k += 1;
                }
                k += 1;
                while self.at(k).is_some_and(|b| b.is_ascii_alphabetic()) {
                    k += 1;
                }
                self.blank(i, k);
                self.i = k;
                self.last_sig = Some(b'a');
                self.last_word = (0, 0);
                self.line_has_code = true;
                self.sig_since_cut = true;
                continue;
            }
            if c == b'}' && self.tpl.last().is_some_and(|&t| self.depth - 1 == t) {
                // End of a template expression: back to the template text.
                self.tpl.pop();
                self.depth -= 1;
                self.blank(i, i + 1);
                self.i += 1;
                let expr = self.template();
                self.after_template(expr);
                continue;
            }
            if matches!(c, b'{' | b'(' | b'[') {
                self.keep(i, c);
                self.depth += 1;
            } else if matches!(c, b'}' | b')' | b']') {
                self.depth = (self.depth - 1).max(0);
                self.keep(i, c);
            } else {
                self.keep(i, c);
            }
            if is_ident(c) {
                let mut k = i;
                while let Some(b) = self.at(k).filter(|&b| is_ident(b)) {
                    self.keep(k, b);
                    k += 1;
                }
                self.last_word = (i, k);
                self.last_sig = Some(b'a');
                self.i = k;
            } else {
                self.last_sig = Some(c);
                self.last_word = (0, 0);
                self.i += 1;
            }
            self.line_has_code = true;
            self.sig_since_cut = true;
        }
    }
}

/// Scans a script (`scanStatements`). The skeleton has the length of the source.
pub fn scan_statements(src: &[u8]) -> Scan {
    let n = src.len();
    let mut s = Scanner {
        src,
        n,
        sk: vec![b' '; n],
        cuts: Vec::new(),
        depth: 0,
        tpl: Vec::new(),
        last_sig: None,
        last_word: (0, 0),
        chunk_start: 0,
        sig_since_cut: false,
        last_code_line_end: None,
        line_has_code: false,
        i: 0,
    };
    s.run();
    Scan {
        cuts: s.cuts,
        skeleton: s.sk,
    }
}

static_bytes_re!(
    fn_re,
    r"(?-u)(?:^|[;}\n])[\t\n\x0B\x0C\r \xA0]*(?:async[\t\n\x0B\x0C\r \xA0]+)?function[\t\n\x0B\x0C\r \xA0]*\*?[\t\n\x0B\x0C\r \xA0]*([A-Za-z_$][\w$]*)"
);
static_bytes_re!(
    class_re,
    r"(?-u)(?:^|[;}\n])[\t\n\x0B\x0C\r \xA0]*class[\t\n\x0B\x0C\r \xA0]+([A-Za-z_$][\w$]*)"
);
static_bytes_re!(
    var_re,
    r"(?-u)(?:^|[;}\n])[\t\n\x0B\x0C\r \xA0]*(?:const|let|var)[\t\n\x0B\x0C\r \xA0]+([A-Za-z_$][\w$]*)"
);
static_bytes_re!(
    assign_re,
    r"(?-u)(?:^|[;}\n])[\t\n\x0B\x0C\r \xA0]*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)[\t\n\x0B\x0C\r \xA0]*="
);

/// Top-level names that a chunk declares or assigns, read from its skeleton (`declaredNames`).
pub fn declared_names(skel: &[u8]) -> BuildResult<Vec<String>> {
    let mut names: Vec<String> = Vec::new();
    let mut add = |m: &[u8]| {
        let v = latin1(m);
        if !v.is_empty() && !names.contains(&v) {
            names.push(v);
        }
    };
    for re in [fn_re()?, class_re()?, var_re()?] {
        for c in re.captures_iter(skel) {
            if let Some(m) = c.get(1) {
                add(m.as_bytes());
            }
        }
    }
    // "=(?!=)": a match followed by a second "=" fails, and the search goes on one byte later.
    let re = assign_re()?;
    let mut pos = 0;
    while pos <= skel.len() {
        let Some(c) = re.captures_at(skel, pos) else {
            break;
        };
        let (Some(all), Some(name)) = (c.get(0), c.get(1)) else {
            break;
        };
        if skel.get(all.end()) == Some(&b'=') {
            pos = all.start() + 1;
            continue;
        }
        add(name.as_bytes());
        pos = all.end().max(all.start() + 1);
    }
    Ok(names)
}

/// What a rule tests.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MatchOn {
    /// Names and banner.
    Any,
    /// Declared names only.
    Name,
    /// The banner only.
    Banner,
}

/// One compiled rule of `split.groups.json`.
#[derive(Clone, Debug)]
pub struct ChunkRule {
    /// Group name (`screens/home`).
    pub group: String,
    /// The pattern.
    pub re: regex::Regex,
    /// What the pattern tests.
    pub on: MatchOn,
    /// Pattern on the script file name, when the rule is limited to some scripts.
    pub script: Option<regex::Regex>,
}

/// Compiled rules, in order (first match wins).
pub type ChunkRules = Vec<ChunkRule>;

/// The text form of the group name rule, as the reference prints it.
const GROUP_RE_TEXT: &str = r"/^(?!.*\.\.)[a-z0-9][a-z0-9_.-]*(?:\/[a-z0-9][a-z0-9_.-]*)*$/";

/// `^(?!.*\.\.)[a-z0-9][a-z0-9_.-]*(?:\/[a-z0-9][a-z0-9_.-]*)*$`.
fn group_name_ok(g: &str) -> bool {
    !g.contains("..")
        && g.split('/').all(|seg| {
            let b = seg.as_bytes();
            b.first()
                .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
                && b.iter().all(|c| {
                    c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'_' | b'.' | b'-')
                })
        })
}

/// Compiles `split.groups.json` (`compileGroups`). Fails with every problem found.
///
/// The patterns are JavaScript regular expressions run by a linear-time engine
/// ([`jsregex`]): lookaround and backreferences are refused.
pub fn compile_groups(doc: &JsValue) -> BuildResult<ChunkRules> {
    let list = match doc {
        JsValue::Arr(a) => a.as_slice(),
        _ => match doc.get("groups") {
            JsValue::Arr(a) if doc.truthy() => a.as_slice(),
            _ => {
                return Err(BuildError::fail(
                    "split.groups.json: \"groups\" must be an array",
                ))
            }
        },
    };
    let mut errs: Vec<String> = Vec::new();
    let mut out = Vec::with_capacity(list.len());
    for (i, g) in list.iter().enumerate() {
        let group = match g.get("group") {
            JsValue::Str(s) if g.truthy() && group_name_ok(s) => s.clone(),
            _ => {
                errs.push(format!("groups[{i}].group must match {GROUP_RE_TEXT}"));
                continue;
            }
        };
        let pattern = match g.get("match") {
            JsValue::Str(s) if !s.is_empty() => s.clone(),
            _ => {
                errs.push(format!("groups[{i}].match must be a regex text"));
                continue;
            }
        };
        let on = match g.get("on") {
            JsValue::Undefined => MatchOn::Any,
            JsValue::Str(s) if s == "any" => MatchOn::Any,
            JsValue::Str(s) if s == "name" => MatchOn::Name,
            JsValue::Str(s) if s == "banner" => MatchOn::Banner,
            _ => {
                errs.push(format!("groups[{i}].on must be any, name or banner"));
                continue;
            }
        };
        let script = match g.get("script") {
            JsValue::Undefined => None,
            JsValue::Str(s) if !s.is_empty() => Some(s.clone()),
            _ => {
                errs.push(format!("groups[{i}].script must be a regex text"));
                continue;
            }
        };
        let re = match jsregex::compile(&pattern) {
            Ok(r) => r,
            Err(e) => {
                errs.push(format!("groups[{i}]: {e}"));
                continue;
            }
        };
        let script = match script.as_deref().map(jsregex::compile).transpose() {
            Ok(s) => s,
            Err(e) => {
                errs.push(format!("groups[{i}]: {e}"));
                continue;
            }
        };
        out.push(ChunkRule {
            group,
            re,
            on,
            script,
        });
    }
    if !errs.is_empty() {
        return Err(BuildError::fail(format!(
            "split.groups.json is not valid:\n  - {}",
            errs.join("\n  - ")
        )));
    }
    Ok(out)
}

/// The file of a group: `screens/home` -> `modules/screens.home.js`.
pub fn group_file(folder: &str, group: &str) -> String {
    format!("{folder}/{}.js", group.replace('/', "."))
}

/// The group of a chunk (`pickGroup`): the first rule that matches a declared name or the
/// banner. `None` is the default group. A rule with `script` applies only to the scripts whose
/// file name matches it.
pub fn pick_group<'r>(
    rules: &'r [ChunkRule],
    names: &[String],
    banner: &str,
    script: &str,
) -> Option<&'r str> {
    for r in rules {
        if r.script.as_ref().is_some_and(|s| !s.is_match(script)) {
            continue;
        }
        if r.on != MatchOn::Banner && names.iter().any(|nm| r.re.is_match(nm)) {
            return Some(&r.group);
        }
        if r.on != MatchOn::Name && !banner.is_empty() && r.re.is_match(banner) {
            return Some(&r.group);
        }
    }
    None
}

/// A chunk of a script.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Chunk {
    /// The group, `None` for the default group.
    pub group: Option<String>,
    /// The bytes.
    pub text: Vec<u8>,
    /// Declared names.
    pub names: Vec<String>,
    /// The last banner seen up to the chunk start.
    pub banner: String,
}

/// Cuts a script body into grouped chunks (`cutScript`). Adjacent chunks of one group are
/// merged; the concatenation of the texts is the body.
pub fn cut_script(body: &[u8], rules: &[ChunkRule], script: &str) -> BuildResult<Vec<Chunk>> {
    if crate::legacy_html::find(body, 0, MARKER_TEXT.as_bytes()).is_some() {
        return Err(BuildError::fail(format!(
            "the script already contains the text \"{MARKER_TEXT}\": cannot cut it without loss"
        )));
    }
    let scan = scan_statements(body);
    let mut bounds = Vec::with_capacity(scan.cuts.len() + 2);
    bounds.push(0);
    bounds.extend_from_slice(&scan.cuts);
    bounds.push(body.len());
    let banner_re = banner_regex()?;
    let mut out: Vec<Chunk> = Vec::new();
    let mut banner = String::new();
    for w in bounds.windows(2) {
        let (Some(&a), Some(&b)) = (w.first(), w.get(1)) else {
            continue;
        };
        if b <= a {
            continue;
        }
        let text = body.get(a..b).unwrap_or(&[]);
        for c in banner_re.captures_iter(text) {
            if let Some(m) = c.get(1) {
                banner = latin1(m.as_bytes());
            }
        }
        let names = declared_names(scan.skeleton.get(a..b).unwrap_or(&[]))?;
        let group = pick_group(rules, &names, &banner, script).map(str::to_owned);
        if let Some(prev) = out.last_mut().filter(|p| p.group == group) {
            prev.text.extend_from_slice(text);
            for x in names {
                if !prev.names.contains(&x) {
                    prev.names.push(x);
                }
            }
        } else {
            out.push(Chunk {
                group,
                text: text.to_vec(),
                names,
                banner: banner.clone(),
            });
        }
    }
    Ok(out)
}

/// The result of [`chunk_parts`].
#[derive(Clone, Debug, Default)]
pub struct ChunkedParts {
    /// Styles as they were, a manifest per script, then the group files.
    pub parts: Vec<Part>,
    /// Script file -> manifest file, in page order.
    pub placeholders: Vec<(String, String)>,
}

/// Splits the scripts of a part list by declaration (`chunkParts`).
pub fn chunk_parts(parts: Vec<Part>, rules: &[ChunkRule]) -> BuildResult<ChunkedParts> {
    let mut files: HashMap<String, Vec<(u64, Vec<u8>)>> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    let mut out: Vec<Part> = Vec::with_capacity(parts.len() * 2);
    let mut placeholders = Vec::new();
    let script_files: HashSet<String> = parts
        .iter()
        .filter(|p| p.kind == Kind::Script)
        .map(|p| p.file.clone())
        .collect();
    let mut n: u64 = 0;
    for p in parts {
        if p.kind != Kind::Script {
            out.push(p);
            continue;
        }
        let folder = p
            .file
            .rfind('/')
            .and_then(|i| p.file.get(..i))
            .unwrap_or("");
        let chunks = cut_script(&p.content, rules, &p.file)?;
        let first = n + 1;
        let mut used: Vec<String> = Vec::new();
        for c in &chunks {
            let f = c
                .group
                .as_deref()
                .map_or_else(|| p.file.clone(), |g| group_file(folder, g));
            if !files.contains_key(&f) {
                files.insert(f.clone(), Vec::new());
                order.push(f.clone());
            }
            n += 1;
            if let Some(list) = files.get_mut(&f) {
                list.push((n, c.text.clone()));
            }
            if !used.contains(&f) {
                used.push(f);
            }
        }
        if chunks.is_empty() {
            out.push(p);
            continue;
        }
        let manifest_file = format!(
            "{}{MANIFEST_SUFFIX}",
            p.file.strip_suffix(".js").unwrap_or(&p.file)
        );
        let mut m = JsObject::new();
        m.push("format", CHUNK_FORMAT.into());
        m.push("version", 1.0.into());
        m.push("script", p.file.as_str().into());
        #[allow(clippy::cast_precision_loss)]
        {
            m.push("first", (first as f64).into());
            m.push("last", (n as f64).into());
        }
        m.push(
            "files",
            JsValue::Arr(used.iter().map(|f| f.as_str().into()).collect()),
        );
        let mut content = js::stringify(&JsValue::Obj(m), 1, js::Escape::Plain).into_bytes();
        content.push(b'\n');
        out.push(Part {
            kind: Kind::Script,
            file: manifest_file.clone(),
            content,
        });
        placeholders.push((p.file, manifest_file));
    }
    let mut names: HashSet<String> = out.iter().map(|p| p.file.clone()).collect();
    for f in order {
        if names.contains(&f) && !script_files.contains(&f) {
            return Err(BuildError::fail(format!(
                "group file {f} has the name of another part"
            )));
        }
        let list = files.remove(&f).unwrap_or_default();
        let mut content = Vec::with_capacity(list.iter().map(|(_, t)| t.len() + 24).sum());
        for (k, t) in list {
            content.extend_from_slice(marker(k).as_bytes());
            content.extend_from_slice(&t);
        }
        names.insert(f.clone());
        out.push(Part {
            kind: Kind::Script,
            file: f,
            content,
        });
    }
    Ok(ChunkedParts {
        parts: out,
        placeholders,
    })
}

static_bytes_re!(marker_re, r"(?-u)/\*tux:chunk ([0-9]+)\*/");

/// `Number(digits)`: the nearest `f64`.
fn digits_number(d: &[u8]) -> f64 {
    latin1(d).parse::<f64>().unwrap_or(f64::INFINITY)
}

/// The chunks of a group file (`parseChunkFile`): `(n, byte range)` in file order. Fails when
/// the file does not start with a marker, or holds one number twice.
pub fn parse_chunk_file(
    text: &[u8],
    file: &str,
) -> BuildResult<Vec<(f64, std::ops::Range<usize>)>> {
    let re = marker_re()?;
    let ms: Vec<(usize, usize, f64)> = re
        .captures_iter(text)
        .filter_map(|c| {
            let all = c.get(0)?;
            Some((all.start(), all.end(), digits_number(c.get(1)?.as_bytes())))
        })
        .collect();
    if ms.first().is_none_or(|m| m.0 != 0) {
        return Err(BuildError::fail(format!(
            "{file}: a chunk file must start with a {MARKER_TEXT}<n>*/ marker"
        )));
    }
    let mut seen: HashSet<u64> = HashSet::new();
    let mut out = Vec::with_capacity(ms.len());
    for (k, &(_, end, n)) in ms.iter().enumerate() {
        if !seen.insert(n.to_bits()) {
            return Err(BuildError::fail(format!(
                "{file}: chunk {} is twice in the file",
                js::stringify(&JsValue::Num(n), 0, js::Escape::Plain)
            )));
        }
        let stop = ms.get(k + 1).map_or(text.len(), |m| m.0);
        out.push((n, end..stop));
    }
    Ok(out)
}

fn num_text(n: f64) -> String {
    JsValue::Num(n).to_js_string()
}

/// The script text of a chunk manifest (`joinChunks`): reads the group files through
/// `read_part`, keeps the chunks `first..=last` in number order, markers removed.
///
/// Fails when the manifest is not a chunk manifest, a file name is not a project path, a chunk
/// is missing or a chunk is in two files.
pub fn join_chunks(
    manifest: &[u8],
    read_part: &mut dyn FnMut(&str) -> BuildResult<Vec<u8>>,
    name: &str,
) -> BuildResult<Vec<u8>> {
    // JSON.parse of the Latin-1 text, as the reference reads part files.
    let text = latin1(manifest);
    let not_manifest = || BuildError::fail(format!("{name}: not a {CHUNK_FORMAT} manifest"));
    let m = js::parse(text.as_bytes(), 1 << 20, name).map_err(|_| not_manifest())?;
    let is_int = |v: &JsValue| v.finite().filter(|f| f.fract() == 0.0);
    let (Some(first), Some(last), Some(files)) = (
        is_int(m.get("first")),
        is_int(m.get("last")),
        m.get("files").as_array(),
    ) else {
        return Err(not_manifest());
    };
    if m.get("format").as_str() != Some(CHUNK_FORMAT) {
        return Err(not_manifest());
    }
    let mut file_names = Vec::with_capacity(files.len());
    for f in files {
        file_names.push(f.as_str().ok_or_else(not_manifest)?.to_owned());
    }
    let mut got: HashMap<u64, Vec<u8>> = HashMap::new();
    for f in &file_names {
        let t = read_part(f)?;
        for (n, range) in parse_chunk_file(&t, f)? {
            if n < first || n > last {
                continue;
            }
            if got.contains_key(&n.to_bits()) {
                return Err(BuildError::fail(format!(
                    "{name}: chunk {} is in more than one file",
                    num_text(n)
                )));
            }
            got.insert(n.to_bits(), t.get(range).unwrap_or(&[]).to_vec());
        }
    }
    let mut s = Vec::with_capacity(got.values().map(Vec::len).sum());
    let mut n = first;
    while n <= last {
        // -0 and 0 are one key in JavaScript.
        let key = if n == 0.0 {
            0.0_f64.to_bits()
        } else {
            n.to_bits()
        };
        match got.get(&key).or_else(|| got.get(&n.to_bits())) {
            Some(t) => s.extend_from_slice(t),
            None => {
                return Err(BuildError::fail(format!(
                    "{name}: chunk {} is missing (files: {})",
                    num_text(n),
                    file_names.join(", ")
                )))
            }
        }
        n += 1.0;
    }
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    const JS: &str = "// ===== HOME SCREEN =====\r\nconst A = { x: 1, y: \"}\" };\r\nfunction homeOpen(){ return `a ${ { b: `c ${1}` }.b } }`; }\r\nconst re = /[/}]+/g; let k = 2 / 3;\r\n/* banner-less block */\r\nfunction listOpen(){\r\n  if (x) { return 1 }\r\n}\r\nwindow.listHtml = function(){ return '{'; }\r\nconst noSemi = 1\r\nconst next = 2\r\n// ===== STORE TOOLS =====\r\nrender();\r\n";

    fn pieces(src: &[u8]) -> Vec<Vec<u8>> {
        let s = scan_statements(src);
        let mut b = vec![0];
        b.extend(&s.cuts);
        b.push(src.len());
        b.windows(2).map(|w| src[w[0]..w[1]].to_vec()).collect()
    }

    #[test]
    fn cutter_statements_at_top_level_only() {
        let src = JS.as_bytes();
        let s = scan_statements(src);
        assert_eq!(s.skeleton.len(), src.len());
        let p = pieces(src);
        assert_eq!(p.concat(), src);
        let names: Vec<Vec<String>> = p
            .iter()
            .map(|x| declared_names(&scan_statements(x).skeleton).unwrap())
            .filter(|n| !n.is_empty())
            .collect();
        assert_eq!(
            names,
            vec![
                vec!["A"],
                vec!["homeOpen"],
                vec!["re", "k"],
                vec!["listOpen"],
                vec!["window.listHtml"],
                vec!["noSemi"],
                vec!["next"]
            ]
        );
        assert!(p.iter().any(|x| x.starts_with(b"/* banner-less block */")
            && String::from_utf8_lossy(x).contains("function listOpen")));
    }

    fn rules(doc: &str) -> ChunkRules {
        compile_groups(&js::parse(doc.as_bytes(), 1 << 20, "t").unwrap()).unwrap()
    }

    #[test]
    fn grouping_first_rule_wins() {
        let r = rules(
            r#"{"groups":[{"group":"screens/list","match":"^(list|window\\.list)","on":"name"},{"group":"screens/home","match":"^HOME","on":"banner"},{"group":"never","match":".","script":"^nomatch"}]}"#,
        );
        let chunks = cut_script(JS.as_bytes(), &r, "modules/01_a.js").unwrap();
        assert_eq!(
            chunks
                .iter()
                .flat_map(|c| c.text.clone())
                .collect::<Vec<u8>>(),
            JS.as_bytes()
        );
        assert_eq!(
            chunks
                .iter()
                .map(|c| c.group.as_deref())
                .collect::<Vec<_>>(),
            vec![
                Some("screens/home"),
                Some("screens/list"),
                Some("screens/home"),
                None
            ]
        );
        let bad = js::parse(
            br#"{"groups":[{"group":"../x","match":"a"}]}"#,
            1 << 20,
            "t",
        )
        .unwrap();
        assert!(compile_groups(&bad)
            .unwrap_err()
            .to_string()
            .contains("groups[0].group"));
        let bad = js::parse(br#"{"groups":[{"group":"a","match":"("}]}"#, 1 << 20, "t").unwrap();
        assert!(compile_groups(&bad)
            .unwrap_err()
            .to_string()
            .contains("groups[0]"));
    }

    #[test]
    fn chunk_parts_and_join() {
        let r = rules(r#"{"groups":[{"group":"screens/home","match":"^home"}]}"#);
        let parts = vec![
            Part {
                kind: Kind::Style,
                file: "styles/01_a.css".into(),
                content: b"a{}".to_vec(),
            },
            Part {
                kind: Kind::Script,
                file: "modules/02_a.js".into(),
                content: b"var x=1;\nfunction homeA(){}\nvar y=2;\n".to_vec(),
            },
            Part {
                kind: Kind::Script,
                file: "modules/03_b.js".into(),
                content: b"function homeB(){}\nvar z=3;\n".to_vec(),
            },
        ];
        let c = chunk_parts(parts.clone(), &r).unwrap();
        assert_eq!(
            c.placeholders,
            vec![
                (
                    "modules/02_a.js".to_owned(),
                    "modules/02_a.chunks.json".to_owned()
                ),
                (
                    "modules/03_b.js".to_owned(),
                    "modules/03_b.chunks.json".to_owned()
                )
            ]
        );
        let get = |f: &str| {
            c.parts
                .iter()
                .find(|p| p.file == f)
                .unwrap()
                .content
                .clone()
        };
        let home = parse_chunk_file(&get("modules/screens.home.js"), "f").unwrap();
        assert_eq!(home.iter().map(|x| x.0).collect::<Vec<_>>(), vec![2.0, 4.0]);
        let mut rp = |f: &str| Ok(get(f));
        assert_eq!(
            join_chunks(&get("modules/02_a.chunks.json"), &mut rp, "m").unwrap(),
            parts[1].content
        );
        assert_eq!(
            join_chunks(&get("modules/03_b.chunks.json"), &mut rp, "m").unwrap(),
            parts[2].content
        );
        let mut broken = |f: &str| {
            if f == "modules/screens.home.js" {
                Ok(b"/*tux:chunk 4*/function homeB(){}\n".to_vec())
            } else {
                Ok(get(f))
            }
        };
        let e = join_chunks(&get("modules/02_a.chunks.json"), &mut broken, "m").unwrap_err();
        assert!(e.to_string().contains("chunk 2 is missing"));
        assert!(parse_chunk_file(b"x/*tux:chunk 1*/", "f")
            .unwrap_err()
            .to_string()
            .contains("must start"));
        assert_eq!(
            String::from_utf8(get("modules/02_a.chunks.json")).unwrap(),
            "{\n \"format\": \"turboux-chunks\",\n \"version\": 1,\n \"script\": \"modules/02_a.js\",\n \"first\": 1,\n \"last\": 3,\n \"files\": [\n  \"modules/02_a.js\",\n  \"modules/screens.home.js\"\n ]\n}\n"
        );
    }

    #[test]
    fn decl_line_rules() {
        assert!(decl_line(b"function f(){}"));
        assert!(decl_line(b"async  function"));
        assert!(!decl_line(b"functional()"));
        assert!(decl_line(b"const\xa0x"));
        assert!(!decl_line(b"constant"));
    }
}
