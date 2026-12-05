//! Compare two golden sets (`golden-compare.mjs`): geometry must be equal (strict), pixels are
//! counted with a tolerance, masks and a most-different-pixels rule. Pure functions, no browser.
//!
//! The geometry files are read as plain JSON, as lenient as the reference (`a.elements || []`),
//! so a compare also works on files of an older or a hand-made set.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::error::{CaptureError, CaptureResult};
use crate::golden::config::read_json_file;
use crate::golden::report;
use crate::png_io::{self, Image};

/// Largest geometry or index file read by a compare.
pub const MAX_GEOMETRY_FILE: u64 = 128 << 20;
/// Largest picture file read by a compare.
pub const MAX_PICTURE_FILE: u64 = 64 << 20;

/// One geometry difference. `a` and `b` are `None` where the reference value is `undefined`
/// (the key is then left out of the JSON form, as `JSON.stringify` does).
#[derive(Clone, Debug, PartialEq)]
pub struct GeomDiff {
    /// `stateKey`, `count`, `structure`, `tag`, `cls`, `text`, `src`, `ink`, `rect` or `style`.
    pub kind: String,
    /// Element index (`structure`).
    pub index: Option<usize>,
    /// Style property (`style`).
    pub prop: Option<String>,
    /// Element path.
    pub path: Option<Value>,
    /// Value in A.
    pub a: Option<Value>,
    /// Value in B.
    pub b: Option<Value>,
}

impl GeomDiff {
    /// The JSON form, in the key order of the reference.
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("kind".to_owned(), Value::String(self.kind.clone()));
        if let Some(i) = self.index {
            m.insert("index".to_owned(), json!(i));
        }
        if let Some(p) = &self.prop {
            m.insert("prop".to_owned(), Value::String(p.clone()));
        }
        if let Some(p) = &self.path {
            m.insert("path".to_owned(), p.clone());
        }
        if let Some(a) = &self.a {
            m.insert("a".to_owned(), a.clone());
        }
        if let Some(b) = &self.b {
            m.insert("b".to_owned(), b.clone());
        }
        Value::Object(m)
    }

    /// `JSON.stringify(d)`, with the keys in reference order.
    pub fn to_js_text(&self) -> String {
        let mut out = String::from("{");
        let mut first = true;
        let mut put = |k: &str, v: &Value, out: &mut String| {
            if !first {
                out.push(',');
            }
            first = false;
            out.push_str(&Value::String(k.to_owned()).to_string());
            out.push(':');
            out.push_str(&js_text(v));
        };
        put("kind", &Value::String(self.kind.clone()), &mut out);
        if let Some(i) = self.index {
            put("index", &json!(i), &mut out);
        }
        if let Some(p) = &self.prop {
            put("prop", &Value::String(p.clone()), &mut out);
        }
        if let Some(p) = &self.path {
            put("path", p, &mut out);
        }
        if let Some(a) = &self.a {
            put("a", a, &mut out);
        }
        if let Some(b) = &self.b {
            put("b", b, &mut out);
        }
        out.push('}');
        out
    }
}

/// `JSON.stringify(v)` of a value read from JSON: numbers in JavaScript form.
pub fn js_text(v: &Value) -> String {
    let mut out = String::new();
    write_js(v, &mut out);
    out
}

fn write_js(v: &Value, out: &mut String) {
    match v {
        Value::Number(n) => match n.as_f64() {
            Some(f) => out.push_str(&turboux_core::json::js_number_text(f)),
            None => out.push_str(&n.to_string()),
        },
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_js(x, out);
            }
            out.push(']');
        }
        Value::Object(m) => {
            out.push('{');
            for (i, (k, x)) in m.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&Value::String(k.clone()).to_string());
                out.push(':');
                write_js(x, out);
            }
            out.push('}');
        }
        other => out.push_str(&other.to_string()),
    }
}

/// Strict equality of JavaScript (`===`) for two JSON values read back (`undefined` = `None`),
/// with `?? null` on both sides. Numbers compare by value.
fn same(a: Option<&Value>, b: Option<&Value>) -> bool {
    let a = a.unwrap_or(&Value::Null);
    let b = b.unwrap_or(&Value::Null);
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::String(x), Value::String(y)) => x == y,
        // Objects and arrays are never `===` to another value.
        _ => false,
    }
}

/// Result of a geometry compare.
#[derive(Clone, Debug, Default)]
pub struct GeomResult {
    /// No difference.
    pub equal: bool,
    /// Count of differences.
    pub count: usize,
    /// The first differences (25 at most).
    pub diffs: Vec<GeomDiff>,
}

/// Compares two geometry documents (`compareGeometry`). `ignore` = element or style keys left
/// out (for example `backgroundImage` when one build inlines its assets).
pub fn compare_geometry(a: &Value, b: &Value, ignore: &[String]) -> GeomResult {
    const MAX_DIFFS: usize = 25;
    let mut r = GeomResult::default();
    let add = |d: GeomDiff, r: &mut GeomResult| {
        r.count += 1;
        if r.diffs.len() < MAX_DIFFS {
            r.diffs.push(d);
        }
    };
    let diff = |kind: &str, path: Option<&Value>, a: Option<&Value>, b: Option<&Value>| GeomDiff {
        kind: kind.to_owned(),
        index: None,
        prop: None,
        path: path.cloned(),
        a: a.cloned(),
        b: b.cloned(),
    };
    if !same(a.get("stateKey"), b.get("stateKey")) {
        add(
            diff("stateKey", None, a.get("stateKey"), b.get("stateKey")),
            &mut r,
        );
    }
    let empty = Vec::new();
    let ea = a
        .get("elements")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    let eb = b
        .get("elements")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    if ea.len() != eb.len() {
        add(
            diff(
                "count",
                None,
                Some(&json!(ea.len())),
                Some(&json!(eb.len())),
            ),
            &mut r,
        );
    }
    let ign: HashSet<&str> = ignore.iter().map(String::as_str).collect();
    for (i, (x, y)) in ea.iter().zip(eb.iter()).enumerate() {
        let (px, py) = (x.get("path"), y.get("path"));
        if !same(px, py) && (px.is_some() || py.is_some()) {
            let mut d = diff("structure", None, px, py);
            d.index = Some(i);
            add(d, &mut r);
            continue;
        }
        for k in ["tag", "cls", "text", "src", "ink"] {
            if ign.contains(k) {
                continue;
            }
            if !same(x.get(k), y.get(k)) {
                add(diff(k, px, x.get(k), y.get(k)), &mut r);
            }
        }
        if !ign.contains("rect") {
            let ra = x.get("rect").map(js_text);
            let rb = y.get("rect").map(js_text);
            if ra != rb {
                add(diff("rect", px, x.get("rect"), y.get("rect")), &mut r);
            }
        }
        let no = Map::new();
        let sa = x.get("style").and_then(Value::as_object).unwrap_or(&no);
        let sb = y.get("style").and_then(Value::as_object).unwrap_or(&no);
        let mut keys: Vec<&String> = sa.keys().collect();
        for k in sb.keys() {
            if !sa.contains_key(k) {
                keys.push(k);
            }
        }
        for k in keys {
            if ign.contains(k.as_str()) {
                continue;
            }
            if !same(sa.get(k), sb.get(k)) {
                let mut d = diff("style", px, sa.get(k), sb.get(k));
                d.prop = Some(k.clone());
                add(d, &mut r);
            }
        }
    }
    r.equal = r.count == 0;
    r
}

/// Result of a pixel compare.
#[derive(Clone, Debug)]
pub struct PixelResult {
    /// The sizes differ (every pixel counts as different).
    pub size_mismatch: bool,
    /// Pixels with one channel off by more than the tolerance (masks left out).
    pub different: u64,
    /// Masked pixels.
    pub masked: u64,
    /// All pixels.
    pub total: u64,
    /// Largest channel difference outside the masks.
    pub max_delta: u8,
    /// Diff picture (red = different, blue = masked, grey = same).
    pub image: Option<Image>,
}

fn mask_grid(width: u32, height: u32, rects: &[[f64; 4]]) -> Option<Vec<bool>> {
    if rects.is_empty() {
        return None;
    }
    let (w, h) = (width as usize, height as usize);
    let mut m = vec![false; w * h];
    for r in rects {
        let [x, y, rw, rh] = *r;
        let x0 = x.floor().max(0.0) as usize;
        let y0 = y.floor().max(0.0) as usize;
        let x1 = ((x + rw).ceil().min(f64::from(width))).max(0.0) as usize;
        let y1 = ((y + rh).ceil().min(f64::from(height))).max(0.0) as usize;
        for yy in y0..y1 {
            if x0 < x1 {
                if let Some(row) = m.get_mut(yy * w + x0..yy * w + x1) {
                    row.fill(true);
                }
            }
        }
    }
    Some(m)
}

/// Mask rectangles of a geometry `masks` list: `{ rect: [x, y, w, h] }` or `[x, y, w, h]`.
pub fn mask_rects(v: Option<&Value>) -> Vec<[f64; 4]> {
    let mut out = Vec::new();
    for m in v.and_then(Value::as_array).map_or(&[][..], Vec::as_slice) {
        let r = m.get("rect").unwrap_or(m);
        if let Some(a) = r.as_array() {
            let n = |i: usize| a.get(i).and_then(Value::as_f64).unwrap_or(f64::NAN);
            let rect = [n(0), n(1), n(2), n(3)];
            if rect.iter().all(|x| x.is_finite()) {
                out.push(rect);
            }
        }
    }
    out
}

/// Counts pixels where one channel differs by more than `tolerance` (`comparePixels`).
pub fn compare_pixels(
    a: &Image,
    b: &Image,
    tolerance: f64,
    masks: &[[f64; 4]],
    diff_image: bool,
) -> PixelResult {
    let total = u64::from(a.width) * u64::from(a.height);
    if a.width != b.width || a.height != b.height {
        return PixelResult {
            size_mismatch: true,
            different: total,
            masked: 0,
            total,
            max_delta: 0,
            image: None,
        };
    }
    let m = mask_grid(a.width, a.height, masks);
    let n = a.data.len() / 4;
    let mut out = if diff_image {
        Some(vec![0u8; n * 4])
    } else {
        None
    };
    let (mut different, mut masked, mut max_delta) = (0u64, 0u64, 0u8);
    for (i, (pa, pb)) in a
        .data
        .as_chunks::<4>()
        .0
        .iter()
        .zip(b.data.as_chunks::<4>().0.iter())
        .enumerate()
    {
        let d = pa
            .iter()
            .zip(pb)
            .map(|(x, y)| x.abs_diff(*y))
            .max()
            .unwrap_or(0);
        let px = out.as_mut().and_then(|o| o.get_mut(i * 4..i * 4 + 4));
        if m.as_ref().and_then(|m| m.get(i)).copied().unwrap_or(false) {
            masked += 1;
            if let Some(p) = px {
                p.copy_from_slice(&[40, 60, 160, 255]);
            }
            continue;
        }
        max_delta = max_delta.max(d);
        if f64::from(d) > tolerance {
            different += 1;
            if let Some(p) = px {
                p.copy_from_slice(&[255, 0, 0, 255]);
            }
        } else if let Some(p) = px {
            let (r, g, bl) = (
                f64::from(pa.first().copied().unwrap_or(0)),
                f64::from(pa.get(1).copied().unwrap_or(0)),
                f64::from(pa.get(2).copied().unwrap_or(0)),
            );
            let grey = ((r * 0.299 + g * 0.587 + bl * 0.114) * 0.35 + 0.5).floor() as u8;
            p.copy_from_slice(&[grey, grey, grey, 255]);
        }
    }
    PixelResult {
        size_mismatch: false,
        different,
        masked,
        total,
        max_delta,
        image: out.map(|data| Image {
            width: a.width,
            height: a.height,
            data,
        }),
    }
}

/// Options of [`compare_dirs`].
#[derive(Clone, Debug, Default)]
pub struct CompareOptions {
    /// Per-channel tolerance (the higher of this and the files wins).
    pub tolerance: f64,
    /// Pixels that may differ (the higher of this and the files wins).
    pub max_pixels: f64,
    /// Keys left out of the geometry compare.
    pub ignore: Vec<String>,
    /// HTML report file.
    pub report: Option<PathBuf>,
}

/// Pixel facts of one state.
#[derive(Clone, Debug)]
pub struct PixelFacts {
    /// Different pixels.
    pub different: u64,
    /// Masked pixels.
    pub masked: u64,
    /// All pixels.
    pub total: u64,
    /// Largest channel difference.
    pub max_delta: u8,
    /// Size mismatch.
    pub size_mismatch: bool,
    /// Tolerance used.
    pub tolerance: f64,
    /// Most different pixels allowed.
    pub max_pixels: f64,
}

/// Compare result of one state.
#[derive(Clone, Debug)]
pub struct StateResult {
    /// State ID.
    pub id: String,
    /// Geometry result (`None` when a file is missing).
    pub geometry: Option<GeomResult>,
    /// Pixel facts (`None` when not compared).
    pub pixels: Option<PixelFacts>,
    /// Pass.
    pub ok: bool,
    /// Notes.
    pub notes: Vec<String>,
    /// Picture of A.
    pub pa: Option<PathBuf>,
    /// Picture of B.
    pub pb: Option<PathBuf>,
    /// Diff picture written for the report.
    pub diff_file: Option<PathBuf>,
}

/// Counts of a compare.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareSummary {
    /// States.
    pub states: usize,
    /// States that pass.
    pub ok: usize,
    /// States that fail.
    pub failed: usize,
    /// States with equal geometry.
    pub geometry_equal: usize,
    /// States with equal pixels.
    pub pixel_equal: usize,
    /// States within the pixel tolerance.
    pub pixel_within_tolerance: usize,
    /// States with a pixel compare.
    pub pixel_compared: usize,
    /// States compared by geometry only.
    pub geometry_only: usize,
    /// States with masked pixels.
    pub masked: usize,
}

/// Result of [`compare_dirs`].
#[derive(Clone, Debug)]
pub struct CompareResult {
    /// Every state passes.
    pub ok: bool,
    /// Per state.
    pub results: Vec<StateResult>,
    /// Counts.
    pub summary: CompareSummary,
}

/// The state list of a golden folder: from `index.json` when it exists, else from the
/// `*.geom.json` files (sorted). Also returns the index.
pub fn list_states(dir: &Path) -> CaptureResult<(Option<Value>, Vec<String>)> {
    if let Some(idx) = read_json_file(&dir.join("index.json"), MAX_GEOMETRY_FILE)? {
        let ids = idx
            .get("states")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        return Ok((Some(idx), ids));
    }
    let mut ids: Vec<String> = std::fs::read_dir(dir)
        .map_err(|e| CaptureError::io("list", dir, e))?
        .filter_map(|e| e.ok().and_then(|e| e.file_name().into_string().ok()))
        .filter_map(|n| n.strip_suffix(".geom.json").map(str::to_owned))
        .collect();
    ids.sort();
    Ok((None, ids))
}

/// A state ID is used as a file name: refuse anything that could leave the folder.
fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id != "."
        && id != ".."
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

fn read_limited(path: &Path, limit: u64) -> CaptureResult<Vec<u8>> {
    let len = std::fs::metadata(path)
        .map_err(|e| CaptureError::io("read", path, e))?
        .len();
    if len > limit {
        return Err(CaptureError::Limit(format!(
            "{} is larger than {} MB",
            path.display(),
            limit >> 20
        )));
    }
    std::fs::read(path).map_err(|e| CaptureError::io("read", path, e))
}

fn errors_of(index: Option<&Value>) -> HashMap<String, usize> {
    let mut m = HashMap::new();
    for s in index
        .and_then(|i| i.get("states"))
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice)
    {
        if let Some(id) = s.get("id").and_then(Value::as_str) {
            m.insert(
                id.to_owned(),
                s.get("errors")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len),
            );
        }
    }
    m
}

/// Compares two golden folders (`compareDirs`) and writes the report when asked. `log` gets one
/// line per state. Fails on an unreadable folder or file, a bad PNG, or a report write error.
pub fn compare_dirs(
    dir_a: &Path,
    dir_b: &Path,
    opts: &CompareOptions,
    log: &mut dyn FnMut(&str),
) -> CaptureResult<CompareResult> {
    let dir_a = std::path::absolute(dir_a).unwrap_or_else(|_| dir_a.to_path_buf());
    let dir_b = std::path::absolute(dir_b).unwrap_or_else(|_| dir_b.to_path_buf());
    let (ia, la) = list_states(&dir_a)?;
    let (ib, lb) = list_states(&dir_b)?;
    let mut ids: Vec<String> = Vec::with_capacity(la.len().max(lb.len()));
    let mut seen = HashSet::new();
    for id in la.into_iter().chain(lb) {
        if seen.insert(id.clone()) {
            ids.push(id);
        }
    }
    let meta_a = errors_of(ia.as_ref());
    let meta_b = errors_of(ib.as_ref());
    let files_dir = opts.report.as_ref().map(|r| report::files_dir(r));
    if let Some(fd) = &files_dir {
        // Diff pictures of an earlier compare must not show up as failures of this one.
        match std::fs::remove_dir_all(fd) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(CaptureError::io("remove", fd, e)),
        }
    }
    let mut results = Vec::with_capacity(ids.len());
    for id in ids {
        let mut r = StateResult {
            id: id.clone(),
            geometry: None,
            pixels: None,
            ok: true,
            notes: Vec::new(),
            pa: None,
            pb: None,
            diff_file: None,
        };
        if !safe_id(&id) {
            r.ok = false;
            r.notes.push("bad state id".to_owned());
            results.push(r);
            continue;
        }
        let ga = dir_a.join(format!("{id}.geom.json"));
        let gb = dir_b.join(format!("{id}.geom.json"));
        if !ga.is_file() || !gb.is_file() {
            r.ok = false;
            r.notes.push(
                if ga.is_file() {
                    "missing in B"
                } else {
                    "missing in A"
                }
                .to_owned(),
            );
            results.push(r);
            continue;
        }
        let a: Value = serde_json::from_slice(&read_limited(&ga, MAX_GEOMETRY_FILE)?)
            .map_err(|e| CaptureError::Invalid(format!("{}: {e}", ga.display())))?;
        let b: Value = serde_json::from_slice(&read_limited(&gb, MAX_GEOMETRY_FILE)?)
            .map_err(|e| CaptureError::Invalid(format!("{}: {e}", gb.display())))?;
        let g = compare_geometry(&a, &b, &opts.ignore);
        if !g.equal {
            r.ok = false;
        }
        r.geometry = Some(g);
        let pixel_on = a.get("pixel") != Some(&Value::Bool(false))
            && b.get("pixel") != Some(&Value::Bool(false));
        let pa = dir_a.join(format!("{id}.png"));
        let pb = dir_b.join(format!("{id}.png"));
        if pixel_on && pa.is_file() && pb.is_file() {
            let mut masks = mask_rects(a.get("masks"));
            masks.extend(mask_rects(b.get("masks")));
            let img_a = png_io::decode(&read_limited(&pa, MAX_PICTURE_FILE)?)?;
            let img_b = png_io::decode(&read_limited(&pb, MAX_PICTURE_FILE)?)?;
            let num = |v: &Value, k: &str| v.get(k).and_then(Value::as_f64).unwrap_or(0.0);
            let tol = opts
                .tolerance
                .max(num(&a, "tolerance"))
                .max(num(&b, "tolerance"));
            let max_px = opts
                .max_pixels
                .max(num(&a, "maxPixels"))
                .max(num(&b, "maxPixels"));
            let px = compare_pixels(&img_a, &img_b, tol, &masks, files_dir.is_some());
            let over = px.different as f64 > max_px;
            if over {
                r.ok = false;
            }
            if let (Some(fd), true, Some(img)) = (&files_dir, over, &px.image) {
                std::fs::create_dir_all(fd)
                    .map_err(|e| CaptureError::io("create folder", fd, e))?;
                let f = fd.join(format!("{id}.diff.png"));
                std::fs::write(&f, png_io::encode(img)?)
                    .map_err(|e| CaptureError::io("write", &f, e))?;
                r.diff_file = Some(f);
            }
            r.pixels = Some(PixelFacts {
                different: px.different,
                masked: px.masked,
                total: px.total,
                max_delta: px.max_delta,
                size_mismatch: px.size_mismatch,
                tolerance: tol,
                max_pixels: max_px,
            });
        } else if !pixel_on {
            r.notes.push("geometry only (pixel: false)".to_owned());
        } else {
            r.ok = false;
            r.notes.push("picture missing".to_owned());
        }
        let ea = meta_a.get(&id).copied().unwrap_or(0);
        let eb = meta_b.get(&id).copied().unwrap_or(0);
        if ea > 0 || eb > 0 {
            r.notes.push(format!("page errors A={ea} B={eb}"));
        }
        r.pa = Some(pa);
        r.pb = Some(pb);
        let geo = r.geometry.as_ref().map_or_else(String::new, |g| {
            if g.equal {
                "equal".to_owned()
            } else {
                format!("{} diff", g.count)
            }
        });
        let pix = r.pixels.as_ref().map_or_else(
            || "-".to_owned(),
            |p| {
                if p.masked > 0 {
                    format!("{} (masked {})", p.different, p.masked)
                } else {
                    p.different.to_string()
                }
            },
        );
        log(&format!(
            "{} {}  geometry {geo}  pixels {pix}",
            if r.ok { "ok  " } else { "FAIL" },
            r.id
        ));
        results.push(r);
    }
    let summary = CompareSummary {
        states: results.len(),
        ok: results.iter().filter(|r| r.ok).count(),
        failed: results.iter().filter(|r| !r.ok).count(),
        geometry_equal: results
            .iter()
            .filter(|r| r.geometry.as_ref().is_some_and(|g| g.equal))
            .count(),
        pixel_equal: results
            .iter()
            .filter(|r| r.pixels.as_ref().is_some_and(|p| p.different == 0))
            .count(),
        pixel_within_tolerance: results
            .iter()
            .filter(|r| {
                r.pixels
                    .as_ref()
                    .is_some_and(|p| p.different as f64 <= p.max_pixels)
            })
            .count(),
        pixel_compared: results.iter().filter(|r| r.pixels.is_some()).count(),
        geometry_only: results
            .iter()
            .filter(|r| r.pixels.is_none() && r.geometry.is_some())
            .count(),
        masked: results
            .iter()
            .filter(|r| r.pixels.as_ref().is_some_and(|p| p.masked > 0))
            .count(),
    };
    let res = CompareResult {
        ok: summary.failed == 0,
        results,
        summary,
    };
    if let Some(rep) = &opts.report {
        report::write_report(rep, &dir_a, &dir_b, &res, opts)?;
    }
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[allow(clippy::needless_pass_by_value)]
    fn el(over: Value) -> Value {
        let mut base = json!({ "path": "div:nth-child(1)", "tag": "div", "cls": "a", "rect": [0, 0, 10, 10], "text": "x", "style": { "color": "red", "backgroundImage": "none" } });
        if let (Some(b), Some(o)) = (base.as_object_mut(), over.as_object()) {
            for (k, v) in o {
                b.insert(k.clone(), v.clone());
            }
        }
        base
    }

    #[test]
    fn geometry_equal_and_differences() {
        let g = json!({ "stateKey": "home/home", "elements": [el(json!({})), el(json!({ "path": "div:nth-child(2)" }))] });
        assert!(compare_geometry(&g, &g.clone(), &[]).equal);
        let a = json!({ "stateKey": "k", "elements": [el(json!({})), el(json!({ "path": "p:nth-child(2)" }))] });
        let b = json!({ "stateKey": "k2", "elements": [el(json!({ "rect": [0, 0, 10, 11], "text": "y", "style": { "color": "blue", "backgroundImage": "none" } }))] });
        let r = compare_geometry(&a, &b, &[]);
        let mut kinds: Vec<&str> = r.diffs.iter().map(|d| d.kind.as_str()).collect();
        kinds.sort_unstable();
        assert_eq!(kinds, ["count", "rect", "stateKey", "style", "text"]);
        let a = json!({ "elements": [el(json!({ "style": { "color": "red", "backgroundImage": "url(\"img/a.png\")" } }))] });
        let b = json!({ "elements": [el(json!({ "style": { "color": "red", "backgroundImage": "url(\"data:image/png;base64,AAA\")" } }))] });
        assert!(!compare_geometry(&a, &b, &[]).equal);
        assert!(compare_geometry(&a, &b, &["backgroundImage".to_owned()]).equal);
    }

    #[test]
    fn numbers_compare_by_value_and_undefined_is_left_out() {
        let a = json!({ "elements": [el(json!({ "rect": [1.0, 2, 3, 4] }))] });
        let b = json!({ "elements": [el(json!({ "rect": [1, 2, 3, 4], "src": "a.png" }))] });
        let r = compare_geometry(&a, &b, &[]);
        assert_eq!(r.count, 1);
        assert_eq!(
            r.diffs[0].to_js_text(),
            r#"{"kind":"src","path":"div:nth-child(1)","b":"a.png"}"#
        );
    }

    fn img(w: u32, h: u32, fill: [u8; 4]) -> Image {
        Image {
            width: w,
            height: h,
            data: fill
                .iter()
                .copied()
                .cycle()
                .take((w * h * 4) as usize)
                .collect(),
        }
    }

    #[test]
    fn pixels_count_tolerance_and_masks() {
        let a = img(10, 10, [0, 0, 0, 255]);
        let mut b = img(10, 10, [0, 0, 0, 255]);
        b.data[(2 * 10 + 3) * 4] = 5;
        b.data[(8 * 10 + 8) * 4] = 200;
        assert_eq!(compare_pixels(&a, &b, 0.0, &[], false).different, 2);
        assert_eq!(compare_pixels(&a, &b, 10.0, &[], false).different, 1);
        let m = compare_pixels(&a, &b, 0.0, &[[7.5, 7.5, 2.0, 2.0]], true);
        assert_eq!(m.different, 1);
        assert_eq!(m.masked, 9);
        assert_eq!(m.image.unwrap().data[(8 * 10 + 8) * 4 + 2], 160);
    }
}
