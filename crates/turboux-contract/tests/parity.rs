//! Equality with the JavaScript reference on the demo project.
//!
//! `make-expected.mjs` ran the reference through a sequence of commands on a copy of
//! `examples/live-demo` and wrote every output under `tests/expected/`. This test replays the
//! same sequence with the port on a fresh copy and compares the bytes. Normalized on both
//! sides: path separators in console lines, the game tree folder, file times and durations.

// Test helpers fail loudly on a broken fixture; style lints of a long scenario do not apply.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::too_many_lines,
    clippy::many_single_char_names,
    clippy::similar_names,
    clippy::default_trait_access,
    clippy::case_sensitive_file_extension_comparisons
)]

use std::path::{Path, PathBuf};

use turboux_contract::cli::{run_in, Context};
use turboux_contract::project::Project;

const DATE: &str = "2026-01-02T03:04:05.678Z";

fn here() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn root() -> PathBuf {
    here().join("../..")
}

fn expected(rel: &str) -> String {
    let p = here().join("tests/expected").join(rel);
    std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

fn fixture(rel: &str) -> PathBuf {
    here().join("tests/fixtures").join(rel)
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let t = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &t);
        } else {
            std::fs::copy(e.path(), &t).unwrap();
        }
    }
}

struct Run {
    ctx: Context<'static>,
    exits: serde_json::Value,
}

impl Run {
    /// Runs a command; returns stdout. Checks the exit code of the reference.
    fn cmd(&self, name: &str, args: &[&str]) -> String {
        let argv: Vec<String> = args.iter().map(|x| (*x).to_owned()).collect();
        let mut out = Vec::new();
        let code = match run_in(&self.ctx, &argv, &mut out) {
            Ok(c) => i64::from(c.0),
            Err(_) => 1,
        };
        let want = self.exits.get(name).and_then(serde_json::Value::as_i64);
        assert_eq!(Some(code), want, "exit code of {name}");
        String::from_utf8(out).unwrap()
    }
}

fn same(name: &str, got: &str, want: &str) {
    if got != want {
        let i = got
            .chars()
            .zip(want.chars())
            .take_while(|(a, b)| a == b)
            .count();
        let at = |s: &str| {
            s.chars()
                .skip(i.saturating_sub(60))
                .take(160)
                .collect::<String>()
        };
        panic!(
            "{name} differs at char {i}:\n port: {:?}\n  ref: {:?}",
            at(got),
            at(want)
        );
    }
}

fn slashes(s: &str) -> String {
    s.replace('\\', "/")
}

fn read(p: &Path) -> String {
    std::fs::read_to_string(p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

fn snap(dir: &str, p: &Path, screen: &str) {
    let d = p.join("screens").join(screen);
    for e in std::fs::read_dir(&d).unwrap() {
        let e = e.unwrap();
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with("rev-") {
            for g in std::fs::read_dir(e.path()).unwrap() {
                let g = g.unwrap();
                let gn = g.file_name().to_string_lossy().into_owned();
                if gn.ends_with(".png") {
                    continue;
                }
                let rel = format!("{dir}/{screen}/{name}/{gn}");
                same(&rel, &read(&g.path()), &expected(&rel));
            }
        } else if !name.ends_with(".lock") {
            let rel = format!("{dir}/{screen}/{name}");
            same(&rel, &read(&e.path()), &expected(&rel));
        }
    }
}

fn norm_index(text: &str) -> String {
    use turboux_core::json::Json;
    let mut tree = turboux_core::json::parse(text.as_bytes(), 1 << 26, "index").unwrap();
    let m = tree.as_object_mut().unwrap();
    m.insert("root".into(), Json::from("GAME"));
    m.get_mut("stats")
        .unwrap()
        .as_object_mut()
        .unwrap()
        .insert("ms".into(), Json::from(0u64));
    if let Some(Json::Array(list)) = m.get_mut("assets") {
        for a in list {
            a.as_object_mut()
                .unwrap()
                .insert("modified".into(), Json::from("MTIME"));
        }
    }
    // Written as the reference writes `JSON.stringify(j, null, 1)`.
    turboux_core::json::to_string(
        &tree,
        turboux_core::json::JsonStyle {
            layout: turboux_core::json::Layout::Indent(1),
            ascii: false,
            newline: true,
        },
    )
}

fn norm_mtime(text: &str) -> String {
    let re = regex::Regex::new(r#""modified": "[^"]+""#).unwrap();
    re.replace_all(text, "\"modified\": \"MTIME\"").into_owned()
}

#[test]
#[allow(clippy::too_many_lines)]
fn demo_project_equals_the_reference() {
    let tmp = std::env::temp_dir().join(format!("turboux-contract-parity-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let p = tmp.join("demo");
    copy_dir(&root().join("examples/live-demo"), &p);
    let ps = p.to_str().unwrap().to_owned();
    let golden = p.join("golden");
    let gs = golden.to_str().unwrap().to_owned();
    let lint1 = here().join("tests/expected/lint.json");
    let lint2 = here().join("tests/expected/lint2.json");
    let (l1, l2) = (
        lint1.to_str().unwrap().to_owned(),
        lint2.to_str().unwrap().to_owned(),
    );
    let r = Run {
        ctx: Context {
            cwd: root(),
            lint: None,
            date: Some(DATE.to_owned()),
            tool: "tux 0.1.0".to_owned(),
        },
        exits: serde_json::from_str(&expected("exits.json")).unwrap(),
    };
    let screens = ["title", "menu", "collection", "settings", "quit", "reset"];
    for s in screens {
        let log = r.cmd(
            &format!("freeze-{s}"),
            &[
                "freeze",
                "--project",
                &ps,
                "--screen",
                s,
                "--golden",
                &gs,
                "--lint-json",
                &l1,
            ],
        );
        same(
            &format!("log {s}"),
            &slashes(&log.replace(&ps, "PROJ")),
            &slashes(&expected(&format!("log/freeze-{s}.txt"))),
        );
        snap("freeze1", &p, s);
    }
    for st in ["menu.main", "menu.focus.settings"] {
        std::fs::copy(
            fixture(&format!("rev2/golden/{st}.geom.json")),
            golden.join(format!("{st}.geom.json")),
        )
        .unwrap();
    }
    std::fs::copy(fixture("rev2/provenance.json"), p.join("provenance.json")).unwrap();
    for s in ["menu", "collection"] {
        r.cmd(
            &format!("freeze2-{s}"),
            &[
                "freeze",
                "--project",
                &ps,
                "--screen",
                s,
                "--golden",
                &gs,
                "--note",
                "second | [n](x)",
                "--lint-json",
                &l2,
            ],
        );
        snap("freeze2", &p, s);
    }
    let again = r.cmd(
        "freeze-again",
        &[
            "freeze",
            "--project",
            &ps,
            "--screen",
            "menu",
            "--golden",
            &gs,
            "--lint-json",
            &l2,
        ],
    );
    same("freeze again", &again, &expected("log/freeze-again.txt"));
    same(
        "diff",
        &r.cmd(
            "diff-menu",
            &[
                "freeze",
                "diff",
                "--project",
                &ps,
                "--screen",
                "menu",
                "--from",
                "1",
                "--to",
                "2",
            ],
        ),
        &expected("diff-menu.md"),
    );
    same(
        "list",
        &r.cmd("freeze-list", &["freeze", "list", "--project", &ps]),
        &expected("freeze-list.txt"),
    );
    let out = tmp.join("out");
    for s in screens {
        let f = out.join(format!("scene-{s}.json"));
        r.cmd(
            &format!("scene-{s}"),
            &[
                "scene",
                "--project",
                &ps,
                "--screen",
                s,
                "--out",
                f.to_str().unwrap(),
            ],
        );
        same(
            &format!("scene {s}"),
            &read(&f),
            &expected(&format!("scene/{s}.json")),
        );
    }
    let f = out.join("scene-menu-1.json");
    r.cmd(
        "scene-rev1",
        &[
            "scene",
            "--project",
            &ps,
            "--screen",
            "menu",
            "--rev",
            "1",
            "--state",
            "menu.focus.settings",
            "--out",
            f.to_str().unwrap(),
        ],
    );
    same("scene rev1", &read(&f), &expected("scene/menu-rev1.json"));
    let contract = p.join("screens/menu/rev-2/contract.json");
    let cmp = r.cmd(
        "compare",
        &[
            "freeze",
            "compare",
            "--contract",
            contract.to_str().unwrap(),
            "--native",
            fixture("native/native.json").to_str().unwrap(),
            "--bindings",
            fixture("native/bindings.json").to_str().unwrap(),
        ],
    );
    // The reference names the files as given on its command line.
    let fix_re = regex::Regex::new(r"`[^`]*fixtures/native/").unwrap();
    let norm_cmp = |s: &str| fix_re.replace_all(&slashes(s), "`FIX/native/").into_owned();
    same(
        "compare",
        &norm_cmp(&cmp),
        &norm_cmp(&expected("compare.md")),
    );

    // Pages.
    let flow = out.join("flow/flow.html");
    r.cmd(
        "flow",
        &[
            "flow",
            "--project",
            &ps,
            "--golden",
            &gs,
            "--out",
            flow.to_str().unwrap(),
        ],
    );
    same("flow page", &read(&flow), &expected("flow.html"));
    same(
        "flow check",
        &r.cmd("flow-check", &["flow", "--project", &ps, "--check"]),
        &expected("flow-check.txt"),
    );
    let tracker = out.join("tracker/t.html");
    r.cmd(
        "tracker",
        &[
            "tracker",
            "--project",
            &ps,
            "--golden",
            &gs,
            "--lint",
            &l2,
            "--out",
            tracker.to_str().unwrap(),
        ],
    );
    same("tracker page", &read(&tracker), &expected("tracker.html"));
    let tj = regex::Regex::new(r#""lint": "[^"]*""#)
        .unwrap()
        .replace(
            &read(&out.join("tracker/tracker.json")),
            "\"lint\": \"LINT\"",
        )
        .into_owned();
    same("tracker json", &tj, &expected("tracker.json"));
    let kit = out.join("kit.html");
    r.cmd(
        "kit",
        &["kit", "--project", &ps, "--out", kit.to_str().unwrap()],
    );
    same("kit", &read(&kit), &expected("kit.html"));

    // Feedback, overrides, concept.
    for f in ["a.json", "b.json", "bad.json"] {
        let file = fixture(&format!("feedback/{f}"));
        let log = r.cmd(
            &format!("import-{f}"),
            &[
                "feedback",
                "import",
                file.to_str().unwrap(),
                "--project",
                &ps,
            ],
        );
        same(
            &format!("import {f}"),
            &slashes(&log.replace(&ps, "PROJ")),
            &slashes(&expected(&format!("log/feedback-import-{f}.txt"))),
        );
    }
    std::fs::copy(fixture("feedback/bad.json"), p.join("feedback/zz-bad.json")).unwrap();
    // Wanted difference: a reviewer text cannot add a link or raw markup to the list (the
    // reference writes `[x](http://e) <b>` as it is).
    let hostile = |s: String| s.replace("[x](http://e) <b>", "[x]\\(http://e) &lt;b>");
    same(
        "feedback open",
        &r.cmd("feedback-open", &["feedback", "list", "--project", &ps]),
        &hostile(expected("feedback-open.md")),
    );
    same(
        "feedback all",
        &r.cmd(
            "feedback-all",
            &["feedback", "list", "--project", &ps, "--all"],
        ),
        &hostile(expected("feedback-all.md")),
    );
    std::fs::copy(fixture("overrides.json"), p.join("overrides.json")).unwrap();
    let (ovj, ovm) = (out.join("ov.json"), out.join("ov.md"));
    let ov = r.cmd(
        "overrides",
        &[
            "overrides",
            "list",
            "--project",
            &ps,
            "--json",
            ovj.to_str().unwrap(),
            "--md",
            ovm.to_str().unwrap(),
        ],
    );
    same("overrides lines", &ov, &expected("overrides.txt"));
    same("overrides json", &read(&ovj), &expected("overrides.json"));
    same("overrides md", &read(&ovm), &expected("overrides.md"));
    copy_dir(&fixture("concept"), &p.join("concepts/menu/c1"));
    let cj = out.join("concept.json");
    let log = r.cmd(
        "concept",
        &[
            "concept",
            "diff",
            "--project",
            &ps,
            "--screen",
            "menu",
            "--concept",
            "c1",
            "--json",
            cj.to_str().unwrap(),
            "--propose",
        ],
    );
    same("concept lines", &log, &expected("concept.txt"));
    same(
        "concept json",
        &read(&cj).replace(&ps.replace('\\', "\\\\"), "PROJ"),
        &expected("concept.json"),
    );
    same(
        "overrides after concept",
        &read(&p.join("overrides.json")),
        &expected("overrides-after-concept.json"),
    );

    // Game index and bindings.
    let game = tmp.join("game");
    copy_dir(&fixture("game"), &game);
    std::fs::create_dir_all(game.join("Content/Maps/__ExternalActors__")).unwrap();
    let mut m: serde_json::Value = serde_json::from_str(&read(&p.join("project.json"))).unwrap();
    m["game"] = serde_json::json!({ "root": game.to_str().unwrap(), "content": ["Content"], "source": ["Source"], "assetPrefixes": ["WBP_", "T_"], "skipDirs": ["Other"] });
    std::fs::write(
        p.join("project.json"),
        serde_json::to_string_pretty(&m).unwrap() + "\n",
    )
    .unwrap();
    copy_dir(&fixture("bindings"), &p.join("bindings"));
    r.cmd("unreal-index", &["unreal", "index", "--project", &ps]);
    same(
        "index",
        &norm_index(&read(&p.join(".turboux/unreal-index.json"))),
        &expected("unreal-index.json"),
    );
    let rj = out.join("resolve.json");
    same(
        "resolve lines",
        &r.cmd(
            "unreal-resolve",
            &[
                "unreal",
                "resolve",
                "--project",
                &ps,
                "--json",
                rj.to_str().unwrap(),
            ],
        ),
        &expected("unreal-resolve.txt"),
    );
    same(
        "resolve json",
        &norm_mtime(&read(&rj)),
        &expected("unreal-resolve.json"),
    );
    same(
        "search",
        &r.cmd(
            "unreal-search",
            &["unreal", "search", "--project", &ps, "--query", "menu"],
        ),
        &expected("unreal-search.txt"),
    );
    same(
        "search all",
        &r.cmd(
            "unreal-search-all",
            &["unreal", "search", "--project", &ps, "--limit", "3"],
        ),
        &expected("unreal-search-all.txt"),
    );
    let pj = out.join("plan.json");
    r.cmd(
        "unreal-plan",
        &[
            "unreal",
            "provenance-plan",
            "--project",
            &ps,
            "--out",
            pj.to_str().unwrap(),
        ],
    );
    same(
        "plan",
        &norm_mtime(&read(&pj)),
        &expected("unreal-plan.json"),
    );
    let log = r.cmd(
        "freeze3-title",
        &[
            "freeze",
            "--project",
            &ps,
            "--screen",
            "title",
            "--golden",
            &gs,
            "--lint-json",
            &l2,
        ],
    );
    same(
        "freeze3 log",
        &slashes(&log.replace(&ps, "PROJ")),
        &slashes(&expected("log/freeze3.txt")),
    );
    snap("freeze3", &p, "title");

    // Canvas document and layouts.
    let project = Project::open(&p).unwrap();
    let flow_doc = project.read_json("flow.json", 1 << 24).unwrap().unwrap();
    let states = project.read_json("states.json", 1 << 24).unwrap().unwrap();
    check_canvas(
        &project.manifest.source,
        &flow_doc,
        states.get("states").and_then(|x| x.as_array()).unwrap(),
        "canvas-demo.json",
    );
    let big = turboux_core::json::parse(
        &std::fs::read(fixture("flow44.json")).unwrap(),
        1 << 24,
        "flow44",
    )
    .unwrap();
    let big_project = turboux_contract::jsonv::parse(
        br#"{"id":"big","title":"Big","stage":{"designWidth":1280,"designHeight":720}}"#,
        1 << 10,
        "p",
    )
    .unwrap();
    let big_states: Vec<turboux_core::json::Json> = big
        .get("screens")
        .and_then(|x| x.as_array())
        .unwrap()
        .iter()
        .map(|s| {
            let id = s.get("states").and_then(|x| x.as_array()).unwrap()[0]
                .as_str()
                .unwrap()
                .to_owned();
            let sid = s.get("id").and_then(|x| x.as_str()).unwrap();
            turboux_contract::jsonv::Obj::new()
                .set("id", turboux_contract::jsonv::s(&id))
                .set("title", turboux_contract::jsonv::s(&format!("State {sid}")))
                .build()
        })
        .collect();
    check_canvas(&big_project, &big, &big_states, "canvas-44.json");
    let seed = |f: &turboux_core::json::Json| {
        turboux_contract::jsonv::ascii_json(
            &turboux_contract::canvas::live_seed_layout(
                &turboux_contract::canvas::flow_graph(f),
                &turboux_contract::canvas::LayoutOptions::default(),
            )
            .to_json(),
            1,
        )
    };
    same("seed demo", &seed(&flow_doc), &expected("seed-demo.json"));
    same("seed 44", &seed(&big), &expected("seed-44.json"));
    let layout = |f: &turboux_core::json::Json, only: Option<&[String]>| {
        let typed: turboux_core::model::flow::Flow =
            turboux_core::json::from_tree(f, "flow").unwrap();
        turboux_contract::jsonv::ascii_json(
            &turboux_contract::flow::layout_flow(&typed, only).to_json(),
            1,
        )
    };
    same(
        "layout demo",
        &layout(&flow_doc, None),
        &expected("layout-demo.json"),
    );
    same(
        "layout demo main",
        &layout(&flow_doc, Some(&["main".to_owned()])),
        &expected("layout-demo-main.json"),
    );
    same(
        "layout 44",
        &layout(&big, None),
        &expected("layout-44.json"),
    );
    let _ = std::fs::remove_dir_all(&tmp);
}

fn check_canvas(
    project: &turboux_core::json::Json,
    flow: &turboux_core::json::Json,
    states: &[turboux_core::json::Json],
    name: &str,
) {
    use turboux_contract::jsonv::{int, Obj};
    let c = turboux_contract::canvas::build_canvas_doc(
        project,
        flow,
        states,
        None,
        &Default::default(),
    )
    .unwrap();
    let got = Obj::new()
        .set("doc", c.doc.clone())
        .set(
            "warnings",
            turboux_contract::jsonv::str_list(c.warnings.iter().map(String::as_str)),
        )
        .set("bytes", int(c.bytes))
        .set("positions", c.layout.positions_json())
        .set("lanes", c.layout.lanes_json())
        .set("schemaOk", turboux_core::json::Json::Bool(true))
        .build();
    same(
        name,
        &turboux_contract::jsonv::pretty(&got, 1),
        &expected(name),
    );
}
