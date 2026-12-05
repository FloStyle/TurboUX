//! Template capture of the component registry: the browser part of `components extract`
//! (`templateExpression`, `sanitizeHtml` of `tux/lib/components.mjs`, `openSession` of
//! `tux/lib/browser-pass.mjs`).
//!
//! Interface with the data part (the components registry of the tooling crate):
//! - input: the exact page (bytes), the project folder (asset folders served from it), and the
//!   jobs `{ id, selectors, state }` that the data part derives from the ID maps and the golden
//!   clusters;
//! - output: per job ID, a [`Template`] with the sanitized outer HTML of the first match under
//!   the stage, its props, classes, tag and rectangle. [`template_file_text`] gives the text of
//!   `components/templates/<id>.html`.
//!
//! Jobs are grouped by state, one page load per state, the states with most jobs first.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::browser::{launch, Browser, LaunchOptions};
use crate::cdp::Page;
use crate::error::{CaptureError, CaptureResult};
use crate::golden::capture::{check_strings, fit_viewport, load_clean, origin_of, run_step};
use crate::golden::config::{load_states, resolve_config, CaptureConfig, State};
use crate::harness::harness_source;
use crate::server::{self, ServeConfig, Server};

/// Largest outer HTML kept for one template (larger: `html` is null, `size` tells why).
pub const MAX_TEMPLATE_CHARS: usize = 300_000;

/// One template job.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TemplateJob {
    /// Component ID (`menu-item`, `anon.div.tile`).
    pub id: String,
    /// Selectors tried in order under the stage.
    pub selectors: Vec<String>,
    /// State to enter.
    pub state: String,
}

/// One prop of a template.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Prop {
    /// Name (first class or tag, made unique).
    pub name: String,
    /// `text` or `image`.
    pub kind: String,
    /// Sample text (60 characters at most), or null.
    pub sample: Option<String>,
}

/// One captured template (key order of the reference).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Template {
    /// Sanitized outer HTML, or null when longer than [`MAX_TEMPLATE_CHARS`].
    pub html: Option<String>,
    /// Length of the outer HTML.
    pub size: u64,
    /// Props (40 at most).
    pub props: Vec<Prop>,
    /// Classes of the root element.
    pub classes: Vec<String>,
    /// Tag of the root element.
    pub tag: String,
    /// Rectangle relative to the stage (CSS pixels, 2 decimals).
    pub rect: [f64; 4],
}

/// Browser expression of the templates of some jobs (`templateExpression`). Sanitize rules
/// (`live-contract.md` 9.2): no `<script>`, no `on*` attribute, no `javascript:` URL, no
/// `<iframe>`, no `<object>`.
pub fn template_expression(jobs: &[TemplateJob], stage: &str, max_chars: usize) -> String {
    let jobs_json = Value::Array(
        jobs.iter()
            .map(|j| json!({ "id": j.id, "selectors": j.selectors, "state": j.state }))
            .collect(),
    );
    format!(
        r"(function(jobs, stageSel, maxChars){{
  var S = document.querySelector(stageSel); var out = {{}};
  var DROP = {{ SCRIPT:1, IFRAME:1, OBJECT:1, EMBED:1, FRAME:1, FRAMESET:1, BASE:1, META:1, LINK:1, NOSCRIPT:1 }};
  var URLATTR = /^(href|src|xlink:href|action|formaction|poster|srcset|data|background)$/i;
  function clean(root){{
    var all = [root].concat(Array.prototype.slice.call(root.querySelectorAll('*')));
    for (var i = all.length - 1; i >= 0; i--) {{
      var n = all[i];
      if (DROP[n.tagName.toUpperCase()]) {{ if (n.parentNode) n.parentNode.removeChild(n); continue; }}
      for (var k = n.attributes.length - 1; k >= 0; k--) {{
        var a = n.attributes[k], nm = a.name.toLowerCase(), v = a.value || '';
        if (nm.indexOf('on') === 0 || nm.indexOf('data-tux') === 0) {{ n.removeAttribute(a.name); continue; }}
        if (URLATTR.test(nm) && /^\s*(javascript|vbscript):/i.test(v.replace(/[\x00-\x20]/g, ''))) {{ n.removeAttribute(a.name); continue; }}
        if (nm === 'style' && /javascript:|expression\(|behavior:/i.test(v)) n.removeAttribute(a.name);
      }}
    }}
    return root;
  }}
  function props(el){{
    var list = [], used = {{}};
    var nodes = [el].concat(Array.prototype.slice.call(el.querySelectorAll('*')));
    nodes.forEach(function(n){{
      var own = ''; for (var c = n.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) own += c.nodeValue;
      own = own.replace(/\s+/g, ' ').trim();
      var bg = ''; try {{ bg = getComputedStyle(n).backgroundImage || ''; }} catch (e) {{}}
      var kind = own ? 'text' : (n.tagName === 'IMG' || /url\(/.test(bg)) ? 'image' : null;
      if (!kind) return;
      var base = (n.classList && n.classList[0]) || n.tagName.toLowerCase();
      var name = base, i = 2; while (used[name]) name = base + '_' + (i++);
      used[name] = 1;
      list.push({{ name: name, kind: kind, sample: kind === 'text' ? own.slice(0, 60) : null }});
    }});
    return list.slice(0, 40);
  }}
  jobs.forEach(function(j){{
    if (!S) return;
    var el = null;
    for (var i = 0; i < j.selectors.length && !el; i++) {{ try {{ el = S.querySelector(j.selectors[i]); }} catch (e) {{}} }}
    if (!el) return;
    var r = el.getBoundingClientRect(), sr = S.getBoundingClientRect();
    var html = clean(el.cloneNode(true)).outerHTML;
    out[j.id] = {{ html: html.length > maxChars ? null : html, size: html.length, props: props(el), classes: Array.prototype.slice.call(el.classList || []), tag: el.tagName.toLowerCase(),
      rect: [Math.round((r.left - sr.left) * 100) / 100, Math.round((r.top - sr.top) * 100) / 100, Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100] }};
  }});
  return out;
}})({jobs_json}, {}, {max_chars})",
        Value::String(stage.to_owned())
    )
}

fn re(cell: &'static OnceLock<Option<Regex>>, pattern: &str) -> Option<&'static Regex> {
    cell.get_or_init(|| Regex::new(pattern).ok()).as_ref()
}

/// Text-level copy of the sanitize rules (`sanitizeHtml`), applied again before a template is
/// written: the file is served to other pages, so the check must not rely on the browser pass.
/// The first rule of the reference uses a back-reference (`</\1>`); here it is a scan with the
/// same leftmost, lazy result.
pub fn sanitize_html(html: &str) -> String {
    static OPEN: OnceLock<Option<Regex>> = OnceLock::new();
    static VOID: OnceLock<Option<Regex>> = OnceLock::new();
    static ON: OnceLock<Option<Regex>> = OnceLock::new();
    static JS_URL: OnceLock<Option<Regex>> = OnceLock::new();
    let mut s = String::with_capacity(html.len());
    if let Some(open) = re(
        &OPEN,
        r"(?i)<(script|iframe|object|embed|frame|frameset|noscript)(?-u:\b)",
    ) {
        let mut pos = 0;
        let mut search = 0;
        while let Some(m) = open.captures_at(html, search) {
            let (Some(all), Some(name)) = (m.get(0), m.get(1)) else {
                break;
            };
            let close = Regex::new(&format!(r"(?i)</{}\s*>", regex::escape(name.as_str()))).ok();
            match close.as_ref().and_then(|c| c.find_at(html, all.end())) {
                Some(c) => {
                    s.push_str(html.get(pos..all.start()).unwrap_or(""));
                    pos = c.end();
                    search = c.end();
                }
                None => {
                    // No closing tag: the reference regex fails at this position and moves on.
                    search = all.start() + 1;
                }
            }
            if search > html.len() {
                break;
            }
        }
        s.push_str(html.get(pos..).unwrap_or(""));
    } else {
        s.push_str(html);
    }
    let mut out = s;
    for (cell, pat) in [
        (
            &VOID,
            r"(?i)<(script|iframe|object|embed|frame|frameset|base|meta|link)(?-u:\b)[^>]*>",
        ),
        (&ON, r#"(?i)\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)"#),
        (
            &JS_URL,
            r#"(?i)\s+(href|src|xlink:href|action|formaction|poster)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*'|javascript:[^\s>]+)"#,
        ),
    ] {
        if let Some(r) = re(cell, pat) {
            out = r.replace_all(&out, "").into_owned();
        }
    }
    out
}

/// The text of `components/templates/<id>.html`: sanitized, a final line feed, and every
/// character from U+0080 written as a numeric entity (the file stays ASCII).
pub fn template_file_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len() + 1);
    for c in (sanitize_html(html) + "\n").chars() {
        if c.is_ascii() {
            out.push(c);
        } else {
            let mut buf = [0u16; 2];
            for u in c.encode_utf16(&mut buf) {
                out.push_str(&format!("&#{u};"));
            }
        }
    }
    out
}

/// A browser session on a project page with the golden harness (`openSession`), to enter
/// states and evaluate expressions.
pub struct Session {
    /// Configuration of the project.
    pub cfg: CaptureConfig,
    /// The page.
    pub page: Page,
    browser: Option<Browser>,
    states: HashMap<String, State>,
    url: String,
    origin: Option<String>,
}

impl Session {
    /// Starts a browser, injects the harness and fits the viewport on `url`. The states of the
    /// project are read when they exist.
    pub async fn open(
        project_dir: &Path,
        url: &str,
        cdp_port: u16,
        executable: Option<PathBuf>,
        log: &mut dyn FnMut(&str),
    ) -> CaptureResult<Session> {
        let mut flags = crate::cli::args::Flags::default();
        flags.0.insert(
            "project".to_owned(),
            crate::cli::args::FlagValue::Str(project_dir.display().to_string()),
        );
        let cfg = resolve_config(&flags, project_dir)?;
        let states: HashMap<String, State> = load_states(cfg.states_file.as_deref())
            .unwrap_or_default()
            .into_iter()
            .map(|s| (s.id.clone(), s))
            .collect();
        let [vw, vh] = cfg.viewport.unwrap_or(cfg.design);
        let browser = launch(&LaunchOptions {
            width: vw,
            height: vh,
            port: cdp_port,
            executable,
            ..LaunchOptions::default()
        })
        .await?;
        let origin = origin_of(url);
        let setup = async {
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
            fit_viewport(&mut page, url, &cfg, origin.as_deref(), log).await?;
            CaptureResult::Ok(page)
        }
        .await;
        match setup {
            Ok(page) => Ok(Session {
                cfg,
                page,
                browser: Some(browser),
                states,
                url: url.to_owned(),
                origin,
            }),
            Err(e) => {
                browser.close().await;
                Err(e)
            }
        }
    }

    /// Browser process ID (logs only).
    pub fn pid(&self) -> u32 {
        self.browser.as_ref().map_or(0, Browser::pid)
    }

    /// Enters a state from a clean load: before and setup steps, settle, freeze.
    pub async fn enter(&self, id: &str) -> CaptureResult<()> {
        let st = self
            .states
            .get(id)
            .ok_or_else(|| CaptureError::Invalid(format!("unknown state {id}")))?;
        load_clean(&self.page, &self.url, &self.cfg, self.origin.as_deref()).await?;
        for step in st.before.iter().chain(st.setup.iter()) {
            run_step(&self.page, step).await?;
        }
        let settle = if st.settle_ms.is_finite() {
            st.settle_ms
        } else {
            0.0
        };
        self.page
            .eval(
                &format!(
                    "__tux.advance({})",
                    turboux_core::json::js_number_text(settle)
                ),
                Duration::from_secs(120),
                true,
            )
            .await?;
        let _ = self
            .page
            .eval("__tux.freeze()", Duration::from_secs(20), true)
            .await;
        Ok(())
    }

    /// Stops the browser.
    pub async fn close(mut self) {
        if let Some(b) = self.browser.take() {
            b.close().await;
        }
    }
}

/// Options of [`capture_templates`].
#[derive(Clone, Debug, Default)]
pub struct TemplateOptions {
    /// Asset folders of the project served next to the page (`assetDirs`).
    pub asset_dirs: Vec<String>,
    /// HTTP ports.
    pub http_ports: Vec<u16>,
    /// `DevTools` port.
    pub cdp_port: u16,
    /// Browser executable.
    pub executable: Option<PathBuf>,
}

/// Result of [`capture_templates`].
#[derive(Clone, Debug, Default)]
pub struct TemplateResult {
    /// Templates by job ID (a job whose selectors match nothing has none).
    pub templates: BTreeMap<String, Template>,
    /// States entered with success.
    pub visited: usize,
    /// One warning per state that failed.
    pub warnings: Vec<String>,
}

/// Captures the templates of `jobs` on `page_html`. A state that fails is a warning, not an
/// error. Fails when the page or the browser cannot start, or when the page returns more data
/// than a limit allows.
pub async fn capture_templates(
    project_dir: &Path,
    page_html: Vec<u8>,
    jobs: &[TemplateJob],
    opts: &TemplateOptions,
    log: &mut dyn FnMut(&str),
) -> CaptureResult<TemplateResult> {
    let mut res = TemplateResult::default();
    if jobs.is_empty() {
        return Ok(res);
    }
    // Group by state in first-seen order, then the states with most jobs first (stable).
    let mut order: Vec<(String, Vec<TemplateJob>)> = Vec::new();
    for j in jobs {
        match order.iter_mut().find(|(s, _)| *s == j.state) {
            Some((_, l)) => l.push(j.clone()),
            None => order.push((j.state.clone(), vec![j.clone()])),
        }
    }
    order.sort_by_key(|o| std::cmp::Reverse(o.1.len()));
    let srv = serve_page(
        project_dir,
        page_html,
        &opts.asset_dirs,
        &opts.http_ports,
        false,
    )
    .await?;
    let url = format!("{}index.html", srv.url());
    let session = match Session::open(
        project_dir,
        &url,
        opts.cdp_port,
        opts.executable.clone(),
        &mut |_| {},
    )
    .await
    {
        Ok(s) => s,
        Err(e) => {
            srv.close().await;
            return Err(e);
        }
    };
    log(&format!(
        "browser pid {} on {}: {} states for {} templates",
        session.pid(),
        srv.url(),
        order.len(),
        jobs.len()
    ));
    let mut fatal = None;
    for (state, list) in &order {
        let r = async {
            session.enter(state).await?;
            let v = session
                .page
                .eval(
                    &template_expression(list, &session.cfg.stage, MAX_TEMPLATE_CHARS),
                    Duration::from_secs(60),
                    true,
                )
                .await?;
            check_strings(&v, MAX_TEMPLATE_CHARS * 2, "templates")?;
            let map: BTreeMap<String, Template> = serde_json::from_value(v)
                .map_err(|e| CaptureError::Invalid(format!("templates: {e}")))?;
            CaptureResult::Ok(map)
        }
        .await;
        match r {
            Ok(map) => {
                res.templates.extend(map);
                res.visited += 1;
            }
            Err(e @ CaptureError::Limit(_)) => {
                fatal = Some(e);
                break;
            }
            Err(e) => {
                let w = format!("  warning: state {state}: {e}");
                log(&w);
                res.warnings.push(w);
            }
        }
    }
    session.close().await;
    srv.close().await;
    match fatal {
        Some(e) => Err(e),
        None => Ok(res),
    }
}

/// Serves one page from memory at `/index.html`, with the asset folders of the project from
/// disk (`servePages`).
pub async fn serve_page(
    project_dir: &Path,
    page_html: Vec<u8>,
    asset_dirs: &[String],
    ports: &[u16],
    block_external: bool,
) -> CaptureResult<Server> {
    let mut pages = HashMap::new();
    pages.insert("/index.html".to_owned(), Arc::new(page_html));
    server::serve(
        ServeConfig {
            root: Some(project_dir.to_path_buf()),
            pages,
            allow: Some(asset_dirs.to_vec()),
            block_external,
        },
        ports,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_like_the_reference() {
        let h = r#"<div class="a" onclick="x()"><script>alert(1)</script><a href="javascript:evil()">l</a><img src=x onerror=y><iframe src="u"></iframe><meta charset=x><NoScript>z</noscript>t</div>"#;
        assert_eq!(
            sanitize_html(h),
            r#"<div class="a"><a>l</a><img src=x>t</div>"#
        );
        assert_eq!(sanitize_html("<script>never closed"), "never closed");
        assert_eq!(sanitize_html("<frameset><frame src=a></frameset>"), "");
        assert_eq!(
            template_file_text("<b>\u{e9}\u{1f600}</b>"),
            "<b>&#233;&#55357;&#56832;</b>\n"
        );
    }
}
