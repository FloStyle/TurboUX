//! The binary as a user runs it: garbage arguments give a clean exit code and a message, never
//! a panic; paths with spaces, `&`, forward slashes, a verbatim prefix or a UNC form work;
//! results are on standard output with LF line ends, messages on the error stream.

// Test code: a failed step is a failed test.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::many_single_char_names
)]

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

const EXE: &str = env!("CARGO_BIN_EXE_turboux");

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// A fresh folder for one test, with a space and `&` in its name.
fn scratch(name: &str) -> PathBuf {
    let d =
        Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("cli & {name} {}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let target = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &target);
        } else {
            std::fs::copy(e.path(), &target).unwrap();
        }
    }
}

fn run_in(cwd: &Path, args: &[&str]) -> Output {
    Command::new(EXE)
        .args(args)
        .current_dir(cwd)
        .output()
        .unwrap()
}

/// Every command and subcommand of the help list.
const COMMANDS: &[&[&str]] = &[
    &["build"],
    &["build", "--exact"],
    &["build", "--single"],
    &["components", "extract"],
    &["components", "list"],
    &["concept", "diff"],
    &["feedback", "import"],
    &["feedback", "list"],
    &["flow"],
    &["freeze"],
    &["freeze", "diff"],
    &["freeze", "list"],
    &["freeze", "compare"],
    &["golden", "capture"],
    &["intake", "check"],
    &["kit"],
    &["lint"],
    &["overrides", "list"],
    &["overrides", "verify"],
    &["provenance", "fill"],
    &["provenance", "list"],
    &["scene"],
    &["serve"],
    &["split"],
    &["tokens", "extract"],
    &["tokens", "list"],
    &["tracker"],
    &["unreal", "index"],
    &["unreal", "resolve"],
    &["unreal", "search"],
    &["unreal", "provenance-plan"],
];

#[test]
fn garbage_arguments_exit_cleanly() {
    let dir = scratch("garbage");
    std::fs::write(dir.join("file.txt"), "not a folder").unwrap();
    std::fs::write(dir.join("project.json"), "{ not json").unwrap();
    let empty = dir.join("empty & dir");
    std::fs::create_dir_all(&empty).unwrap();
    // Windows limits a command line to 32767 characters.
    let long = "x".repeat(10_000);
    let missing = dir.join("no such & folder");
    let (e, m, f, d) = (
        empty.to_str().unwrap(),
        missing.to_str().unwrap(),
        dir.join("file.txt").to_str().unwrap().to_owned(),
        dir.to_str().unwrap(),
    );
    let garbage: Vec<Vec<&str>> = vec![
        vec![],
        vec!["--project"],
        vec!["--project="],
        vec![
            "--project",
            m,
            "--out",
            m,
            "--golden",
            m,
            "--screen",
            "../../x",
        ],
        vec!["--project", &f, "--out", &f],
        vec!["--project", e, "--golden", e, "--out", e, "--screen", "a"],
        vec!["--project", d, "--golden", d, "--screen", "a", "--out", m],
        vec!["--project", &long, "--screen", &long],
        vec![
            "--project",
            m,
            "--rev",
            "-1",
            "--limit",
            "NaN",
            "--from",
            "1e999",
        ],
        vec!["--", "--project", "\u{e9}\u{65e5} &"],
        vec!["\u{1F600}", "--project", m],
    ];
    let mut seen = 0;
    for cmd in COMMANDS {
        for g in &garbage {
            let mut args: Vec<&str> = cmd.to_vec();
            args.extend(g.iter().copied());
            let o = run_in(&dir, &args);
            let code = o.status.code();
            let err = String::from_utf8_lossy(&o.stderr);
            assert!(
                matches!(code, Some(1 | 2)),
                "{args:?}: exit {code:?}\nstdout: {}\nstderr: {err}",
                String::from_utf8_lossy(&o.stdout)
            );
            assert!(!err.contains("panicked"), "{args:?}: {err}");
            assert!(
                err.starts_with("turboux"),
                "{args:?}: the message must name the tool: {err}"
            );
            assert!(!o.stdout.contains(&b'\r'), "{args:?}: CR in the output");
            seen += 1;
        }
    }
    assert_eq!(seen, COMMANDS.len() * garbage.len());
    // Nothing was written next to the inputs.
    let mut names: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(names, ["empty & dir", "file.txt", "project.json"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn dispatcher_codes_and_streams() {
    let dir = scratch("codes");
    let o = run_in(&dir, &[]);
    assert_eq!(o.status.code(), Some(0));
    let help = String::from_utf8(o.stdout).unwrap();
    assert!(help.contains("Exit codes:"));
    assert!(!help.contains('\r'));
    let o = run_in(&dir, &["--version"]);
    assert_eq!(
        String::from_utf8(o.stdout).unwrap(),
        format!("turboux {}\n", env!("CARGO_PKG_VERSION"))
    );
    let o = run_in(&dir, &["nope"]);
    assert_eq!(o.status.code(), Some(2));
    assert!(o.stdout.is_empty());
    assert_eq!(
        String::from_utf8(o.stderr).unwrap(),
        "turboux: unknown command \"nope\". Run \"turboux help\".\n"
    );
    let o = run_in(&dir, &["lint", "--project", "missing"]);
    assert_eq!(o.status.code(), Some(1));
    let err = String::from_utf8(o.stderr).unwrap();
    assert!(err.starts_with("turboux lint: "), "{err}");
    // The reference prints the usage on the standard output before a usage failure.
    let o = run_in(&dir, &["lint"]);
    assert_eq!(o.status.code(), Some(1));
    assert!(String::from_utf8(o.stdout)
        .unwrap()
        .starts_with("tux lint --project"));
    let _ = std::fs::remove_dir_all(&dir);
}

/// The same read-only command with the project named in several spellings gives the same
/// output and exit code 0.
#[test]
fn project_paths_with_spaces_ampersands_and_prefixes() {
    let dir = scratch("paths");
    let proj = dir.join("my & project dir");
    copy_dir(&repo().join("examples/live-demo"), &proj);
    let abs = proj.to_str().unwrap().to_owned();
    let mut spellings = vec![
        abs.clone(),
        abs.replace('\\', "/"),
        "my & project dir".to_owned(),
        "./my & project dir/".to_owned(),
    ];
    if cfg!(windows) {
        spellings.push(format!(r"\\?\{abs}"));
        // A UNC form of the same folder through the administrative share, when the machine
        // has it (it can be turned off by policy).
        if let Some((drive, rest)) = abs.split_once(":\\") {
            let unc = format!(r"\\localhost\{drive}$\{rest}");
            if Path::new(&unc).join("project.json").is_file() {
                spellings.push(unc);
            }
        }
    }
    let mut first: Option<String> = None;
    for p in &spellings {
        let o = run_in(&dir, &["overrides", "list", "--project", p]);
        let err = String::from_utf8_lossy(&o.stderr);
        assert_eq!(o.status.code(), Some(0), "{p}: {err}");
        let out = String::from_utf8(o.stdout).unwrap();
        assert!(!out.contains('\r'));
        match &first {
            None => first = Some(out),
            Some(f) => assert_eq!(&out, f, "{p}"),
        }
        let o = run_in(
            &dir,
            &[
                "lint",
                "--project",
                p,
                "--golden",
                &format!("{p}/golden"),
                "--quiet",
                "--only",
                "grid.block-on-grid",
            ],
        );
        let err = String::from_utf8_lossy(&o.stderr);
        assert!(!err.contains("panicked"), "{p}: {err}");
        assert!(matches!(o.status.code(), Some(0 | 1)), "{p}: {err}");
    }
    // An exact build to a file in a folder with "&" equals the source page.
    let out = dir.join("out & build").join("page.html");
    let o = run_in(
        &dir,
        &[
            "build",
            "--project",
            &abs,
            "--exact",
            "--out",
            out.to_str().unwrap(),
        ],
    );
    assert_eq!(
        o.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&o.stderr)
    );
    assert_eq!(
        std::fs::read(&out).unwrap(),
        std::fs::read(proj.join("source/demo.html")).unwrap()
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// `turboux help <command>` prints the description and the usage of the reference, with the
/// name of the binary (expected files written by `tests/e2e/run.mjs --expected`).
#[test]
fn help_of_each_command_is_the_reference_help() {
    let dir = repo().join("crates/turboux-cli/tests/expected/help");
    let mut n = 0;
    for e in std::fs::read_dir(&dir).unwrap() {
        let path = e.unwrap().path();
        let name = path.file_stem().unwrap().to_str().unwrap().to_owned();
        let want = std::fs::read_to_string(&path).unwrap();
        let o = run_in(&repo(), &["help", &name]);
        assert_eq!(o.status.code(), Some(0), "{name}");
        assert_eq!(String::from_utf8(o.stdout).unwrap(), want, "help {name}");
        n += 1;
    }
    assert!(n >= 19, "{n} help files");
}
