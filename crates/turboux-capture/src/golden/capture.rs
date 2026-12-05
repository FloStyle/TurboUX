//! Golden capture (`golden-capture.mjs`): one picture (stage only, design pixels) and one
//! geometry file per state. Each state starts from a clean page: storage cleared, page reloaded,
//! harness clock at 0.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use turboux_core::ids::ElementId;
use turboux_core::json::{js_number_text, to_text, JsonStyle, ObjectMap, OrderedMap};
use turboux_core::model::capture::{
    CaptureStatus, GeomElement, GeomStage, Geometry, GoldenBrowser, GoldenIndex, GoldenProject,
    GoldenSource, GoldenState, GoldenSummary, MaskRect,
};
use turboux_core::model::flow::SetupStep;

use crate::browser::{launch, Browser, LaunchOptions};
use crate::cdp::{Clip, Page};
use crate::error::{CaptureError, CaptureResult};
use crate::golden::config::{CaptureConfig, State};
use crate::golden::idmap::{id_resolver_expression, parse_resolved, LoadedMap};
use crate::harness::{harness_source, TOOL_VERSION};
use crate::server::{self, ServeConfig};

/// Most geometry elements accepted from one page.
pub const MAX_ELEMENTS: usize = 200_000;
/// Longest string accepted in a geometry element (path, class, style value).
pub const MAX_FIELD: usize = 256 * 1024;

/// `Math.round` of JavaScript.
pub(crate) fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// Round to 4 decimals as the reference (`r4`).
pub(crate) fn r4(x: f64) -> f64 {
    js_round(x * 10000.0) / 10000.0
}

fn ms(d: Duration) -> u64 {
    u64::try_from(d.as_millis()).unwrap_or(u64::MAX)
}

/// Where the page comes from.
#[derive(Clone, Debug)]
pub enum Source {
    /// A URL that something else serves.
    Url(String),
    /// A local HTML file: its folder is served over HTTP, or it is opened as `file://`.
    File {
        /// The file.
        path: PathBuf,
        /// Open as `file://` instead of serving the folder.
        file_protocol: bool,
    },
}

/// Options of [`capture`].
#[derive(Clone, Debug)]
pub struct CaptureOptions {
    /// Configuration.
    pub cfg: CaptureConfig,
    /// States to capture, in order.
    pub states: Vec<State>,
    /// The page.
    pub src: Source,
    /// Output folder.
    pub out_dir: PathBuf,
    /// HTTP ports tried in order (0 = any free port).
    pub http_ports: Vec<u16>,
    /// `DevTools` port (0 = any free port).
    pub cdp_port: u16,
    /// Headless.
    pub headless: bool,
    /// Browser executable.
    pub executable: Option<PathBuf>,
    /// Extra browser flags.
    pub extra_args: Vec<String>,
    /// ID maps (`None` = the maps of the project folder).
    pub id_maps: Option<Vec<LoadedMap>>,
}

/// A stage box in viewport pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StageBox {
    /// Left.
    pub x: f64,
    /// Top.
    pub y: f64,
    /// Width.
    pub w: f64,
    /// Height.
    pub h: f64,
}

/// The browser expression of a string: a JSON string literal.
pub(crate) fn js_str(s: &str) -> String {
    Value::String(s.to_owned()).to_string()
}

/// Measures the stage box, or `None` when the selector matches nothing.
pub async fn measure_stage(page: &Page, stage: &str) -> CaptureResult<Option<StageBox>> {
    let v = page
        .eval(
            &format!("(function(){{var e=document.querySelector({});if(!e)return null;var r=e.getBoundingClientRect();return {{x:r.left,y:r.top,w:r.width,h:r.height}};}})()", js_str(stage)),
            Duration::from_secs(15),
            true,
        )
        .await?;
    if v.is_null() {
        return Ok(None);
    }
    let n = |k: &str| v.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    Ok(Some(StageBox {
        x: n("x"),
        y: n("y"),
        w: n("w"),
        h: n("h"),
    }))
}

const EVAL: Duration = Duration::from_secs(15);
const IDLE: Duration = Duration::from_millis(150);

/// Loads the page from a clean state (`loadClean`): storage cleared (also for `file://`, from
/// inside the page), harness flushed, network idle, fonts ready.
pub async fn load_clean(
    page: &Page,
    url: &str,
    cfg: &CaptureConfig,
    origin: Option<&str>,
) -> CaptureResult<()> {
    let timeout = Duration::from_millis(cfg.load_timeout_ms);
    if let Some(o) = origin {
        let _ = page
            .send(
                "Storage.clearDataForOrigin",
                json!({ "origin": o, "storageTypes": "all" }),
            )
            .await;
    }
    page.goto(url, Some(&cfg.ready), timeout).await?;
    if origin.is_none() {
        // A file:// page has no storage origin for CDP, so a state would inherit the storage
        // of the state before it: clear it from inside the page, then load again when it held
        // data.
        let had = page
            .eval("(function(){try{var n=localStorage.length+sessionStorage.length;localStorage.clear();sessionStorage.clear();return n}catch(e){return 0}})()", EVAL, true)
            .await?;
        if had.as_f64().is_some_and(|n| n != 0.0) {
            page.goto(url, Some(&cfg.ready), timeout).await?;
        }
    }
    page.eval("window.__tux ? __tux.flush() : null", EVAL, true)
        .await?;
    page.wait_network_idle(IDLE, Duration::from_secs(10)).await;
    page.eval(
        "document.fonts ? document.fonts.ready.then(function(){return 1}) : 1",
        EVAL,
        true,
    )
    .await?;
    Ok(())
}

/// Grows or shrinks the viewport until the stage is drawn at 1:1 (`fitViewport`). Returns the
/// viewport and the stage scale. Fails when the stage selector matches nothing.
pub async fn fit_viewport(
    page: &mut Page,
    url: &str,
    cfg: &CaptureConfig,
    origin: Option<&str>,
    log: &mut dyn FnMut(&str),
) -> CaptureResult<([u32; 2], Option<f64>)> {
    let [mut w, mut h] = cfg.viewport.unwrap_or(cfg.design);
    let [dw, dh] = cfg.design;
    let (dwf, dhf) = (f64::from(dw), f64::from(dh));
    let mut r = None;
    for _ in 0..8 {
        page.set_viewport(w, h).await?;
        load_clean(page, url, cfg, origin).await?;
        let b = measure_stage(page, &cfg.stage)
            .await?
            .ok_or_else(|| CaptureError::Invalid(format!("stage not found: {}", cfg.stage)))?;
        r = Some(b);
        let (kx, ky) = (b.w / dwf, b.h / dhf);
        if (kx - 1.0).abs() < 1e-4 && (ky - 1.0).abs() < 1e-4 {
            break;
        }
        if !cfg.fit {
            break;
        }
        // Uniform scale: the same deficit on both axes; a dimension that is not the limit only
        // gets slack.
        let k = kx.min(ky);
        let to_u32 = |f: f64| f.clamp(0.0, 100_000.0) as u32;
        if k < 1.0 {
            let gw = to_u32((dwf * (1.0 - k)).ceil());
            let gh = to_u32((dhf * (1.0 - k)).ceil());
            w = w.saturating_add(gw.max(1));
            h = h.saturating_add(gh.max(1));
        } else {
            w = w
                .saturating_sub(to_u32((dwf * (k - 1.0)).floor().max(1.0)))
                .max(1);
            h = h
                .saturating_sub(to_u32((dhf * (k - 1.0)).floor().max(1.0)))
                .max(1);
        }
    }
    let scale = r.map(|b| r4(b.w / dwf));
    let pos = |v: Option<f64>| v.map_or_else(|| "undefined".to_owned(), js_number_text);
    log(&format!(
        "viewport {w}x{h}, stage at ({}, {}) scale {}",
        pos(r.map(|b| b.x)),
        pos(r.map(|b| b.y)),
        scale.map_or_else(|| "null".to_owned(), js_number_text)
    ));
    Ok(([w, h], scale))
}

/// Runs one setup step (`runStep`).
pub async fn run_step(page: &Page, step: &SetupStep) -> CaptureResult<()> {
    let idle8 = Duration::from_secs(8);
    match step {
        SetupStep::Expr(s) => {
            page.eval(s, Duration::from_secs(60), false).await?;
            page.eval("__tux.flush()", EVAL, true).await?;
            page.wait_network_idle(IDLE, idle8).await;
        }
        SetupStep::Advance(a) => {
            page.eval(
                &format!("__tux.advance({})", js_number_text(a.advance)),
                Duration::from_secs(180),
                true,
            )
            .await?;
            page.wait_network_idle(IDLE, idle8).await;
        }
        SetupStep::Key(k) => {
            page.press(&k.key).await?;
            page.eval("__tux.flush()", EVAL, true).await?;
            page.wait_network_idle(IDLE, idle8).await;
        }
        SetupStep::Idle(i) => {
            let t = i.timeout.filter(|t| *t > 0.0).unwrap_or(10_000.0);
            page.wait_network_idle(IDLE, Duration::from_millis(t.min(600_000.0) as u64))
                .await;
        }
        SetupStep::Wait(wt) => {
            let t = wt
                .timeout
                .filter(|t| *t > 0.0 && t.is_finite())
                .unwrap_or(10_000.0);
            let n = (t / 16.0).ceil();
            let expr = format!(
                "(async function(){{for(var i=0;i<{};i++){{if({})return true;await __tux.frame();}}return !!({});}})()",
                js_number_text(n),
                wt.wait,
                wt.wait
            );
            let ok = page.eval(&expr, Duration::from_secs(60), true).await?;
            if ok != Value::Bool(true) {
                return Err(CaptureError::Invalid(format!(
                    "wait condition not met: {}",
                    wt.wait
                )));
            }
        }
    }
    Ok(())
}

/// Checks the size of every string of a page result. Fails with [`CaptureError::Limit`]: a
/// hostile or broken page must not grow the files without notice.
pub(crate) fn check_strings(v: &Value, max: usize, what: &str) -> CaptureResult<()> {
    let mut stack = vec![v];
    while let Some(x) = stack.pop() {
        match x {
            Value::String(s) if s.len() > max => {
                return Err(CaptureError::Limit(format!(
                    "{what}: a string of {} bytes (limit {max})",
                    s.len()
                )));
            }
            Value::Array(a) => stack.extend(a.iter()),
            Value::Object(m) => {
                for (k, val) in m {
                    if k.len() > max {
                        return Err(CaptureError::Limit(format!(
                            "{what}: a key of {} bytes (limit {max})",
                            k.len()
                        )));
                    }
                    stack.push(val);
                }
            }
            _ => {}
        }
    }
    Ok(())
}

/// Result of one state.
pub struct StateRecord {
    /// The index record.
    pub rec: GoldenState,
}

struct Lap {
    t: Instant,
    phases: OrderedMap<String, f64>,
}

impl Lap {
    fn lap(&mut self, k: &str) {
        let n = Instant::now();
        self.phases.insert(k.to_owned(), ms(n - self.t) as f64);
        self.t = n;
    }
}

/// Context of [`capture_state`].
pub struct StateContext<'a> {
    /// Page URL.
    pub url: &'a str,
    /// Origin for storage clearing (`None` for `file://`).
    pub origin: Option<&'a str>,
    /// Configuration.
    pub cfg: &'a CaptureConfig,
    /// ID maps.
    pub id_maps: &'a [LoadedMap],
    /// Output folder.
    pub out_dir: &'a Path,
    /// Stage position after the fit.
    pub stage_pos: Option<StageBox>,
}

/// Captures one state (`captureState`): enter, settle, check `expect`, freeze, stable
/// screenshot, geometry, IDs, masks; writes `<id>.png` and `<id>.geom.json`. Errors are written
/// in the record (`setupError`, `captureError`), not returned.
pub async fn capture_state(page: &Page, ctx: &StateContext<'_>, state: &State) -> GoldenState {
    let t0 = Instant::now();
    page.clear_errors();
    let mut rec = GoldenState {
        id: state.state_id.clone(),
        title: Some(state.title.clone()),
        status: CaptureStatus::Ok,
        state_key: Some(None),
        errors: Vec::new(),
        ms: Some(0.0),
        phases: None,
        setup_error: None,
        shots: None,
        unstable: None,
        scale: None,
        stage_moved: None,
        ids: None,
        bad_id_selectors: None,
        elements: None,
        capture_error: None,
        extra: ObjectMap::new(),
    };
    let mut lap = Lap {
        t: Instant::now(),
        phases: OrderedMap::new(),
    };
    let setup = async {
        load_clean(page, ctx.url, ctx.cfg, ctx.origin).await?;
        lap.lap("load");
        for step in state.before.iter().chain(state.setup.iter()) {
            run_step(page, step).await?;
        }
        lap.lap("setup");
        // Fixed virtual time for every run: settle, then two short rounds for late loads.
        let settle = if state.settle_ms.is_finite() {
            state.settle_ms
        } else {
            0.0
        };
        page.eval(
            &format!("__tux.advance({})", js_number_text(settle)),
            Duration::from_secs(180),
            true,
        )
        .await?;
        page.wait_network_idle(IDLE, Duration::from_secs(10)).await;
        for _ in 0..2 {
            page.eval("__tux.advance(32)", EVAL, true).await?;
            page.wait_network_idle(IDLE, Duration::from_secs(10)).await;
        }
        lap.lap("settle");
        CaptureResult::Ok(())
    }
    .await;
    match setup {
        Ok(()) => {
            // expect: a condition that proves the setup reached the wanted state (a wrong state is
            // a silent bad golden).
            if let Some(expect) = &state.expect {
                let ok = page
                    .eval(&format!("(function(){{try{{return !!({expect});}}catch(e){{return false;}}}})()"), EVAL, true)
                    .await;
                if !matches!(ok, Ok(Value::Bool(true))) {
                    rec.status = CaptureStatus::Error;
                    rec.setup_error = Some(format!("expect failed: {expect}"));
                }
            }
        }
        Err(e) => {
            rec.status = CaptureStatus::Error;
            rec.setup_error = Some(e.to_string());
        }
    }
    if let Err(e) = shoot(page, ctx, state, &mut rec, &mut lap).await {
        rec.status = CaptureStatus::Error;
        rec.capture_error = Some(e.to_string());
    }
    rec.phases = Some(lap.phases);
    rec.errors = page
        .errors()
        .into_iter()
        .map(turboux_core::model::capture::PageErrorEntry::Record)
        .collect();
    rec.ms = Some(ms(t0.elapsed()) as f64);
    rec
}

async fn shoot(
    page: &Page,
    ctx: &StateContext<'_>,
    state: &State,
    rec: &mut GoldenState,
    lap: &mut Lap,
) -> CaptureResult<()> {
    let cfg = ctx.cfg;
    page.eval("__tux.freeze()", Duration::from_secs(20), true)
        .await?;
    lap.lap("freeze");
    let r = measure_stage(page, &cfg.stage)
        .await?
        .ok_or_else(|| CaptureError::Invalid(format!("stage not found: {}", cfg.stage)))?;
    let dw = f64::from(cfg.design[0]);
    let scale = r.w / dw;
    let clip = Clip {
        x: r.x,
        y: r.y,
        width: r.w,
        height: r.h,
        scale: 1.0 / scale,
    };
    // The compositor can still change pixels shortly after the page is still (image decode, tile
    // raster): take pictures until two in a row are the same bytes.
    let max_shots = cfg.max_shots.max(1);
    let mut png = page.screenshot(Some(clip)).await?;
    let mut shots = 1u32;
    while shots < max_shots {
        tokio::time::sleep(Duration::from_millis(cfg.shot_delay_ms)).await;
        let next = page.screenshot(Some(clip)).await?;
        if next == png {
            break;
        }
        png = next;
        shots += 1;
    }
    rec.shots = Some(shots);
    if shots >= max_shots {
        rec.unstable = Some(true);
    }
    lap.lap("shot");
    let opts = format!(
        "{{\"stage\":{},\"designWidth\":{},\"designHeight\":{}}}",
        js_str(&cfg.stage),
        cfg.design[0],
        cfg.design[1]
    );
    let g = page
        .eval(
            &format!("__tux.measure({opts})"),
            Duration::from_secs(30),
            true,
        )
        .await?;
    check_strings(&g, MAX_FIELD, "geometry")?;
    let raw_elements = g
        .get("elements")
        .and_then(Value::as_array)
        .ok_or_else(|| CaptureError::Invalid("measure: no elements".to_owned()))?;
    if raw_elements.len() > MAX_ELEMENTS {
        return Err(CaptureError::Limit(format!(
            "geometry: {} elements (limit {MAX_ELEMENTS})",
            raw_elements.len()
        )));
    }
    let mut elements: Vec<GeomElement> = Vec::with_capacity(raw_elements.len());
    for e in raw_elements {
        let el: GeomElement = serde_json::from_value(e.clone())
            .map_err(|x| CaptureError::Invalid(format!("measure element: {x}")))?;
        elements.push(el);
    }
    let geom_stage: GeomStage =
        serde_json::from_value(g.get("stage").cloned().unwrap_or(Value::Null))
            .map_err(|x| CaptureError::Invalid(format!("measure stage: {x}")))?;
    let ids = if ctx.id_maps.is_empty() {
        None
    } else {
        let v = page
            .eval(
                &id_resolver_expression(ctx.id_maps, &cfg.stage),
                Duration::from_secs(30),
                true,
            )
            .await?;
        check_strings(&v, MAX_FIELD, "element IDs")?;
        Some(parse_resolved(&v))
    };
    let masks: Vec<MaskRect> = if state.mask.is_empty() {
        Vec::new()
    } else {
        let v = page
            .eval(
                &format!("__tux.rects({}, {opts})", Value::from(state.mask.clone())),
                EVAL,
                true,
            )
            .await?;
        check_strings(&v, MAX_FIELD, "mask rectangles")?;
        serde_json::from_value(v)
            .map_err(|x| CaptureError::Invalid(format!("mask rectangles: {x}")))?
    };
    let state_key = match &cfg.state_key {
        Some(k) => {
            let v = page.eval(&format!("(function(){{try{{return String({k});}}catch(e){{return 'error: '+e.message;}}}})()"), EVAL, true).await?;
            let s = match v {
                Value::String(s) => s,
                Value::Null => String::new(),
                other => other.to_string(),
            };
            if s.len() > MAX_FIELD {
                return Err(CaptureError::Limit(
                    "state key longer than 256 KB".to_owned(),
                ));
            }
            Some(s)
        }
        None => None,
    };
    rec.state_key = Some(state_key.clone());
    rec.scale = Some(r4(scale));
    if let Some(p) = ctx.stage_pos {
        if (r.x - p.x).abs() > 0.01 || (r.y - p.y).abs() > 0.01 {
            rec.stage_moved = Some([r.x, r.y]);
        }
    }
    let mut id_screens = None;
    if let Some(res) = &ids {
        let mut n = 0u64;
        for e in &mut elements {
            if let Some((id, k)) = res.by_path.get(&e.path) {
                let eid = ElementId::new(id)
                    .map_err(|x| CaptureError::Invalid(format!("element ID from the page: {x}")))?;
                if id.contains("[*]") {
                    e.idn = Some(*k);
                }
                e.id = Some(eid);
                n += 1;
            }
        }
        id_screens = Some(res.screens.clone());
        rec.ids = Some(n);
        if !res.bad_selectors.is_empty() {
            rec.bad_id_selectors = Some(res.bad_selectors.clone());
        }
    }
    let count = elements.len();
    let geom = Geometry {
        id: rec.id.clone(),
        state_key,
        pixel: state.pixel,
        tolerance: if state.tolerance.is_finite() {
            state.tolerance
        } else {
            0.0
        },
        max_pixels: if state.max_pixels.is_finite() {
            state.max_pixels
        } else {
            0.0
        },
        mask: state.mask.clone(),
        masks,
        stage: geom_stage,
        design: [f64::from(cfg.design[0]), f64::from(cfg.design[1])],
        elements,
        id_screens,
    };
    let text = to_text(&geom, JsonStyle::GOLDEN)?;
    let png_path = ctx.out_dir.join(format!("{}.png", state.id));
    let geom_path = ctx.out_dir.join(format!("{}.geom.json", state.id));
    let (png_path2, geom_path2) = (png_path.clone(), geom_path.clone());
    tokio::task::spawn_blocking(move || -> CaptureResult<()> {
        std::fs::write(&png_path2, &png).map_err(|e| CaptureError::io("write", &png_path2, e))?;
        std::fs::write(&geom_path2, text).map_err(|e| CaptureError::io("write", &geom_path2, e))
    })
    .await
    .map_err(|e| CaptureError::Invalid(format!("write task: {e}")))??;
    rec.elements = Some(count as u64);
    lap.lap("measure");
    Ok(())
}

/// The first free port of a list wins.
async fn serve_folder(root: &Path, ports: &[u16]) -> CaptureResult<server::Server> {
    server::serve(
        ServeConfig {
            root: Some(root.to_path_buf()),
            ..ServeConfig::default()
        },
        ports,
    )
    .await
}

fn sha256_hex(b: &[u8]) -> String {
    let d = Sha256::digest(b);
    let mut s = String::with_capacity(64);
    for x in d {
        s.push_str(&format!("{x:02x}"));
    }
    s
}

/// `file:///C:/a%20b/x.html` for a local file.
pub fn file_url(path: &Path) -> String {
    let p = path.to_string_lossy().replace('\\', "/");
    let mut out = String::from("file://");
    if !p.starts_with('/') {
        out.push('/');
    }
    for b in p.bytes() {
        if b.is_ascii_alphanumeric() || b"/-_.~:".contains(&b) {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// The origin of an `http(s)://` URL (`http://127.0.0.1:8801`), else `None`.
pub fn origin_of(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let host = rest.split(['/', '?', '#']).next()?;
    Some(format!("{scheme}://{host}"))
}

/// Current time as an ISO string with milliseconds (`new Date().toISOString()`).
pub fn now_iso() -> String {
    let d = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let secs = d.as_secs();
    let days = i64::try_from(secs / 86_400).unwrap_or(0);
    let rem = secs % 86_400;
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { y + 1 } else { y };
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60,
        d.subsec_millis()
    )
}

/// Main entry (`capture`): serves the page when needed, starts a browser, fits the viewport,
/// captures each state and writes `index.json`. The browser and the server are stopped on
/// every path. Fails when the page or the browser cannot start; a state that fails is a record
/// with status `error`.
pub async fn capture(
    opts: CaptureOptions,
    log: &mut dyn FnMut(&str),
) -> CaptureResult<GoldenIndex> {
    let t_start = Instant::now();
    let out_dir = std::path::absolute(&opts.out_dir).unwrap_or_else(|_| opts.out_dir.clone());
    std::fs::create_dir_all(&out_dir)
        .map_err(|e| CaptureError::io("create folder", &out_dir, e))?;
    let id_maps = match &opts.id_maps {
        Some(m) => m.clone(),
        None => opts
            .cfg
            .project_dir
            .as_deref()
            .map(crate::golden::idmap::load_project_id_maps)
            .unwrap_or_default(),
    };
    let mut server = None;
    let (url, sha, label) = match &opts.src {
        Source::File {
            path,
            file_protocol,
        } => {
            let file = std::path::absolute(path).unwrap_or_else(|_| path.clone());
            if !file.is_file() {
                return Err(CaptureError::Invalid(format!(
                    "file not found: {}",
                    file.display()
                )));
            }
            let bytes = std::fs::read(&file).map_err(|e| CaptureError::io("read", &file, e))?;
            let sha = Some(sha256_hex(&bytes));
            let label = file.display().to_string();
            if *file_protocol {
                (file_url(&file), sha, label)
            } else {
                let dir = file.parent().unwrap_or(Path::new(".")).to_path_buf();
                let srv = serve_folder(&dir, &opts.http_ports).await?;
                let name = file
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("index.html");
                let url = format!(
                    "{}{}",
                    srv.url(),
                    crate::golden::report::encode_uri_component(name)
                );
                server = Some(srv);
                (url, sha, label)
            }
        }
        Source::Url(u) => {
            let sha = server::http_get(u, 64 << 20)
                .await
                .ok()
                .filter(|r| r.0 == 200)
                .map(|r| sha256_hex(&r.1));
            (u.clone(), sha, u.clone())
        }
    };
    let origin = origin_of(&url);
    let [vw, vh] = opts.cfg.viewport.unwrap_or(opts.cfg.design);
    let launch_opts = LaunchOptions {
        width: vw,
        height: vh,
        headless: opts.headless,
        port: opts.cdp_port,
        executable: opts.executable.clone(),
        extra_args: opts.extra_args.clone(),
        ..LaunchOptions::default()
    };
    let browser = match launch(&launch_opts).await {
        Ok(b) => b,
        Err(e) => {
            if let Some(s) = server {
                s.close().await;
            }
            return Err(e);
        }
    };
    let res = run(
        &browser,
        &opts,
        &url,
        origin.as_deref(),
        &id_maps,
        &out_dir,
        log,
    )
    .await;
    let flags = browser.recorded_flags();
    browser.close().await;
    if let Some(s) = server {
        s.close().await;
    }
    let (product, records, fit) = res?;
    let ok = records
        .iter()
        .filter(|r| r.status == CaptureStatus::Ok)
        .count() as u64;
    let page_errors = records.iter().map(|r| r.errors.len() as u64).sum();
    let cfg = &opts.cfg;
    let num = |x: f64| {
        turboux_core::json::Json::Number(
            serde_json::Number::from_f64(x).unwrap_or_else(|| serde_json::Number::from(0)),
        )
    };
    let int = |x: u32| turboux_core::json::Json::from(u64::from(x));
    let s = |x: &str| turboux_core::json::Json::from(x);
    let config: ObjectMap = [
        ("stage", s(&cfg.stage)),
        (
            "design",
            turboux_core::json::Json::Array(vec![int(cfg.design[0]), int(cfg.design[1])]),
        ),
        (
            "viewport",
            turboux_core::json::Json::Array(vec![int(fit.0[0]), int(fit.0[1])]),
        ),
        ("scale", fit.1.map_or(turboux_core::json::Json::Null, num)),
        ("clock", s(&cfg.clock)),
        ("seed", num(cfg.seed)),
        ("locale", s(&cfg.locale)),
        ("timezone", s(&cfg.timezone)),
        (
            "stateKey",
            cfg.state_key
                .as_deref()
                .map_or(turboux_core::json::Json::Null, s),
        ),
        ("ready", s(&cfg.ready)),
    ]
    .into_iter()
    .map(|(k, v)| (Box::<str>::from(k), v))
    .collect();
    let index = GoldenIndex {
        tool: Some(TOOL_VERSION.to_owned()),
        date: Some(now_iso()),
        source: Some(GoldenSource {
            label: Some(label),
            url: Some(url.clone()),
            sha256: Some(sha),
            extra: ObjectMap::new(),
        }),
        project: Some(cfg.project.as_ref().map(|(id, title)| GoldenProject {
            id: id.clone(),
            title: title.clone(),
        })),
        browser: Some(GoldenBrowser {
            product: Some(product),
            flags: Some(flags),
        }),
        config: Some(config),
        total_ms: Some(ms(t_start.elapsed()) as f64),
        summary: Some(GoldenSummary {
            states: records.len() as u64,
            ok,
            errors: records.len() as u64 - ok,
            page_errors,
        }),
        states: records,
        extra: ObjectMap::new(),
    };
    write_index(&out_dir, &index)?;
    Ok(index)
}

/// Writes `index.json` in the reference layout.
pub fn write_index(out_dir: &Path, index: &GoldenIndex) -> CaptureResult<()> {
    let p = out_dir.join("index.json");
    std::fs::write(&p, to_text(index, JsonStyle::GOLDEN)?)
        .map_err(|e| CaptureError::io("write", &p, e))
}

type RunOut = (String, Vec<GoldenState>, ([u32; 2], Option<f64>));

async fn run(
    browser: &Browser,
    opts: &CaptureOptions,
    url: &str,
    origin: Option<&str>,
    id_maps: &[LoadedMap],
    out_dir: &Path,
    log: &mut dyn FnMut(&str),
) -> CaptureResult<RunOut> {
    let cfg = &opts.cfg;
    let ver = browser.version().await?;
    let product = ver
        .get("product")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    log(&format!(
        "browser {product} pid {}, page {url}",
        browser.pid()
    ));
    let [vw, vh] = cfg.viewport.unwrap_or(cfg.design);
    let mut page = browser.new_page(Some((vw, vh))).await?;
    let _ = page
        .send(
            "Emulation.setLocaleOverride",
            json!({ "locale": cfg.locale }),
        )
        .await;
    let _ = page
        .send(
            "Emulation.setTimezoneOverride",
            json!({ "timezoneId": cfg.timezone }),
        )
        .await;
    page.add_init_script(&harness_source(&cfg.clock, cfg.seed)?)
        .await?;
    let fit = fit_viewport(&mut page, url, cfg, origin, log).await?;
    let pos = measure_stage(&page, &cfg.stage).await?;
    let ctx = StateContext {
        url,
        origin,
        cfg,
        id_maps,
        out_dir,
        stage_pos: pos,
    };
    let mut records = Vec::with_capacity(opts.states.len());
    for state in &opts.states {
        let rec = capture_state(&page, &ctx, state).await;
        log(&state_line(&rec));
        records.push(rec);
    }
    page.close().await;
    Ok((product, records, fit))
}

/// The log line of one state.
pub fn state_line(rec: &GoldenState) -> String {
    let ok = rec.status == CaptureStatus::Ok;
    let mut line = format!(
        "{} {:<34} {:>5} ms  {}",
        if ok { "ok " } else { "ERR" },
        rec.id.as_str(),
        rec.ms.map_or(0, |m| m as u64),
        rec.state_key.clone().flatten().unwrap_or_default()
    );
    if !rec.errors.is_empty() {
        line.push_str(&format!("  page errors: {}", rec.errors.len()));
    }
    if let Some(e) = &rec.setup_error {
        line.push_str(&format!("  setup: {e}"));
    }
    if let Some(e) = &rec.capture_error {
        line.push_str(&format!("  capture: {e}"));
    }
    line
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helpers() {
        assert_eq!(r4(1.000_049), 1.0);
        assert_eq!(r4(0.123_456), 0.1235);
        assert_eq!(
            origin_of("http://127.0.0.1:8801/index.html").as_deref(),
            Some("http://127.0.0.1:8801")
        );
        assert_eq!(origin_of("file:///C:/x.html"), None);
        assert_eq!(
            file_url(Path::new("C:\\a b\\x&y.html")),
            "file:///C:/a%20b/x%26y.html"
        );
        let d = now_iso();
        assert_eq!(d.len(), 24);
        assert!(crate::golden::config::is_iso_date(&d));
    }
}
