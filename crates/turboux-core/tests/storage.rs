//! Storage: revisions, conflicts, concurrent writers, the journal, the path function on a
//! real folder (links out of the project), and typed updates that keep the file layout.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::pedantic
)]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use turboux_core::ids::Revision;
use turboux_core::json::{self, Json, JsonStyle};
use turboux_core::model::records::{Evidence, TrackerFile};
use turboux_core::storage::{
    read_document, update_document, Change, FolderStore, ProjectPath, ProjectStore, UpdateRequest,
};
use turboux_core::validate::MAX_SERVICE_FILE;
use turboux_core::CoreError;

static N: AtomicU64 = AtomicU64::new(0);

fn temp(tag: &str) -> PathBuf {
    let n = N.fetch_add(1, Ordering::Relaxed);
    let dir =
        std::env::temp_dir().join(format!("turboux-core-it-{tag}-{}-{n}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let target = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &target);
        } else {
            fs::copy(e.path(), target).unwrap();
        }
    }
}

fn fixture_copy(tag: &str) -> PathBuf {
    let dir = temp(tag);
    copy_dir(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/mini"),
        &dir,
    );
    dir
}

fn request(expected: Option<u64>) -> UpdateRequest<'static> {
    UpdateRequest {
        expected: expected.map(|e| Revision::new(e).unwrap()),
        actor: "tester",
        op: "test.write",
        style: JsonStyle::SERVICE,
        max_bytes: MAX_SERVICE_FILE,
    }
}

fn journal_lines(dir: &Path) -> usize {
    fs::read_to_string(dir.join("journal.jsonl"))
        .map(|t| t.lines().count())
        .unwrap_or(0)
}

#[test]
fn stale_revision_gives_conflict_and_writes_nothing() {
    let dir = fixture_copy("conflict");
    let store = FolderStore::open(&dir).unwrap();
    let file = ProjectPath::new("tracker/status.json").unwrap();
    let before = fs::read(dir.join("tracker/status.json")).unwrap();
    let lines = journal_lines(&dir);
    let mut called = false;
    let err = store
        .update(&file, &request(Some(3)), &mut |doc| {
            called = true;
            Ok(Change::doc(doc.unwrap_or_default(), "never"))
        })
        .unwrap_err();
    match err {
        CoreError::Conflict { current, expected } => assert_eq!((current, expected), (4, 3)),
        other => panic!("expected a conflict, got {other:?}"),
    }
    assert_eq!(err_code(&store, &file), "conflict");
    assert!(!called, "the change does not run on a conflict");
    assert_eq!(fs::read(dir.join("tracker/status.json")).unwrap(), before);
    assert_eq!(journal_lines(&dir), lines);
    fs::remove_dir_all(dir).unwrap();
}

fn err_code(store: &FolderStore, file: &ProjectPath) -> &'static str {
    store
        .update(file, &request(Some(0)), &mut |doc| {
            Ok(Change::doc(doc.unwrap_or_default(), "x"))
        })
        .unwrap_err()
        .code()
}

#[test]
fn typed_update_keeps_the_layout_and_writes_the_journal() {
    let dir = fixture_copy("typed");
    let store = FolderStore::open(&dir).unwrap();
    let file = ProjectPath::new("tracker/status.json").unwrap();
    let before = fs::read_to_string(dir.join("tracker/status.json")).unwrap();
    let lines = journal_lines(&dir);
    let out = update_document::<TrackerFile>(
        &store,
        &file,
        &request(Some(4)),
        &|| unreachable!("the file exists"),
        &mut |doc| {
            let shop = doc.screens.get_mut("shop").unwrap();
            shop.evidence = Some(Some(Evidence::E2));
            Ok("shop: evidence".to_owned())
        },
    )
    .unwrap();
    assert_eq!(out.revision.get(), 5);
    let after = fs::read_to_string(dir.join("tracker/status.json")).unwrap();
    let changed: Vec<(&str, &str)> = before
        .lines()
        .zip(after.lines())
        .filter(|(a, b)| a != b)
        .collect();
    assert_eq!(
        changed.len(),
        2,
        "only the revision line and the shop line change: {changed:?}"
    );
    assert!(changed[0].1.contains("\"revision\": 5"));
    assert!(changed[1].1.contains("\"evidence\":\"E2\""));
    assert_eq!(journal_lines(&dir), lines + 1);
    let last = fs::read_to_string(dir.join("journal.jsonl")).unwrap();
    let line = last.lines().last().unwrap();
    assert!(
        line.starts_with("{\"date\":\"")
            && line.contains(
                "\"actor\":\"tester\",\"op\":\"test.write\",\"summary\":\"shop: evidence\"}"
            )
    );
    let doc = read_document::<TrackerFile>(&store, &file)
        .unwrap()
        .unwrap();
    assert_eq!(doc.value.revision, Some(Revision::new(5).unwrap()));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_new_file_starts_at_revision_one() {
    let dir = temp("new");
    let store = FolderStore::open(&dir).unwrap();
    let file = ProjectPath::new("rules/decisions.json").unwrap();
    let out = store
        .update(&file, &request(Some(0)), &mut |doc| {
            assert!(doc.is_none());
            let tree = json::parse(br#"{"version":1,"decisions":{}}"#, 1024, "t").unwrap();
            Ok(Change::doc(tree, "first"))
        })
        .unwrap();
    assert_eq!(out.revision.get(), 1);
    assert_eq!(
        fs::read_to_string(dir.join("rules/decisions.json")).unwrap(),
        "{\n  \"version\": 1,\n  \"revision\": 1,\n  \"decisions\": {}\n}\n"
    );
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn concurrent_writers_keep_revision_and_journal_consistent() {
    let dir = temp("threads");
    let store = Arc::new(FolderStore::open(&dir).unwrap());
    let file = ProjectPath::new("counter.json").unwrap();
    let threads = 4;
    let per_thread = 15;
    let mut handles = Vec::new();
    for t in 0..threads {
        let store = Arc::clone(&store);
        let file = file.clone();
        handles.push(std::thread::spawn(move || {
            let mut conflicts = 0;
            let mut done = 0;
            while done < per_thread {
                // Read the revision, then write with it: a lost race gives a conflict and a retry.
                let current = store.read(&file, 1 << 20).unwrap().map_or(0, |b| {
                    json::revision_of(&json::parse(&b, 1 << 20, "c").unwrap())
                });
                let r = store.update(&file, &request(Some(current)), &mut |doc| {
                    let n = doc
                        .as_ref()
                        .and_then(|d| d.get("n"))
                        .and_then(Json::as_u64)
                        .unwrap_or(0);
                    let tree =
                        json::parse(format!("{{\"n\":{}}}", n + 1).as_bytes(), 64, "c").unwrap();
                    Ok(Change::doc(tree, format!("thread {t}")))
                });
                match r {
                    Ok(_) => done += 1,
                    Err(CoreError::Conflict { .. }) => conflicts += 1,
                    Err(e) => panic!("{e}"),
                }
            }
            conflicts
        }));
    }
    for h in handles {
        h.join().unwrap();
    }
    let total = threads * per_thread;
    let tree = json::parse(&fs::read(dir.join("counter.json")).unwrap(), 1024, "c").unwrap();
    assert_eq!(json::revision_of(&tree), total as u64);
    assert_eq!(tree.get("n").and_then(Json::as_u64), Some(total as u64));
    assert_eq!(journal_lines(&dir), total);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn size_limits_are_enforced() {
    let dir = temp("limits");
    let store = FolderStore::open(&dir).unwrap();
    let file = ProjectPath::new("big.json").unwrap();
    fs::write(dir.join("big.json"), vec![b' '; 2048]).unwrap();
    assert!(matches!(
        store.read(&file, 1024),
        Err(CoreError::TooLarge { .. })
    ));
    let small = UpdateRequest {
        max_bytes: 64,
        ..request(None)
    };
    fs::remove_file(dir.join("big.json")).unwrap();
    let r = store.update(&file, &small, &mut |_| {
        Ok(Change::doc(Json::from("x".repeat(100)), "too big"))
    });
    assert!(matches!(r, Err(CoreError::TooLarge { .. })));
    assert!(!dir.join("big.json").exists(), "nothing written");
    assert!(store
        .write_blob(&ProjectPath::new("a.png").unwrap(), &[0; 10], 5)
        .is_err());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn hostile_names_never_reach_the_disk() {
    let dir = temp("names");
    let store = FolderStore::open(&dir).unwrap();
    for bad in [
        "../escape.json",
        "a/../../x",
        "C:\\x",
        "\\\\?\\C:\\x",
        "CON",
        "x.json:stream",
        "nul.json",
    ] {
        assert!(ProjectPath::new(bad).is_err(), "{bad}");
    }
    let listed = store.list(None).unwrap();
    assert!(listed.is_empty());
    fs::remove_dir_all(dir).unwrap();
}

/// Makes `link` point to the folder `target`: a symbolic link, else (Windows) a junction.
fn make_dir_link(target: &Path, link: &Path) -> bool {
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link).is_ok()
    }
    #[cfg(windows)]
    {
        if std::os::windows::fs::symlink_dir(target, link).is_ok() {
            return true;
        }
        std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
}

#[test]
fn a_link_out_of_the_project_is_refused() {
    let base = temp("link");
    let project = base.join("project");
    let outside = base.join("outside");
    fs::create_dir_all(&project).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("secret.json"), b"{\"secret\":true}").unwrap();
    fs::create_dir_all(project.join("inside")).unwrap();
    fs::write(project.join("inside/ok.json"), b"{}").unwrap();
    let out_link = project.join("escape");
    let in_link = project.join("alias");
    if !make_dir_link(&outside, &out_link) || !make_dir_link(&project.join("inside"), &in_link) {
        eprintln!("this system makes no link or junction: only the prefix check was tested");
        let store = FolderStore::open(&project).unwrap();
        assert!(turboux_core::storage::resolve_under(
            store.root(),
            &ProjectPath::new("inside/ok.json").unwrap()
        )
        .is_ok());
        fs::remove_dir_all(base).unwrap();
        return;
    }
    let store = FolderStore::open(&project).unwrap();
    let escape = ProjectPath::new("escape/secret.json").unwrap();
    assert!(matches!(
        store.read(&escape, 1024),
        Err(CoreError::PathRefused(_))
    ));
    let r = store.update(
        &ProjectPath::new("escape/new.json").unwrap(),
        &request(None),
        &mut |_| Ok(Change::doc(Json::Null, "x")),
    );
    assert!(matches!(r, Err(CoreError::PathRefused(_))));
    assert!(!outside.join("new.json").exists());
    assert!(store
        .write_blob(&ProjectPath::new("escape/x.png").unwrap(), b"x", 10)
        .is_err());
    // A link that stays inside the project is followed.
    assert!(store
        .read(&ProjectPath::new("alias/ok.json").unwrap(), 1024)
        .unwrap()
        .is_some());
    // Listings leave links out.
    let names: Vec<String> = store
        .list(None)
        .unwrap()
        .into_iter()
        .map(|e| e.name)
        .collect();
    assert!(names.contains(&"inside".to_owned()), "{names:?}");
    assert!(
        !names.iter().any(|n| n == "escape" || n == "alias"),
        "{names:?}"
    );
    drop(store);
    let _ = fs::remove_dir(&out_link);
    let _ = fs::remove_dir(&in_link);
    fs::remove_dir_all(base).unwrap();
}

#[test]
fn an_override_write_composes_body_check_normalization_and_store() {
    use turboux_core::model::records::OverridesFile;
    use turboux_core::model::service::OverridesBody;
    use turboux_core::validate::{bodies, overrides};

    let dir = fixture_copy("overrides");
    let store = FolderStore::open(&dir).unwrap();
    let body: OverridesBody = json::parse_typed(
        br#"{"expectedRevision":18,"author":"Ana","upsert":[{"target":{"id":"shop.tabs"},"css":{"fontSize":"20px"},"screen":"shop"}],"remove":["o-e5673047"]}"#,
        turboux_core::validate::MAX_BODY,
        "request body",
    )
    .unwrap();
    bodies::overrides_body(&body).unwrap();
    let ctx = overrides::RecordContext {
        now: "2026-12-04T00:00:00.000Z",
        nonce: "n",
        components: None,
    };
    let upsert: Vec<_> = body
        .upsert
        .iter()
        .flatten()
        .map(|r| overrides::normalize_record(r, &ctx).unwrap())
        .collect();
    let ids: Vec<String> = upsert.iter().map(|r| r.id.to_string()).collect();
    let remove = body.remove.clone().unwrap_or_default();
    let req = UpdateRequest {
        op: "overrides.update",
        actor: "Ana",
        ..request(Some(body.expected_revision.get()))
    };
    let out = update_document::<OverridesFile>(
        &store,
        &ProjectPath::new("overrides.json").unwrap(),
        &req,
        &|| unreachable!(),
        &mut |doc| {
            overrides::apply_write(&mut doc.records, upsert.clone(), &remove)?;
            Ok(format!(
                "upsert {}; remove {}",
                ids.join(", "),
                remove.join(", ")
            ))
        },
    )
    .unwrap();
    assert_eq!(out.revision.get(), 19);
    let text = fs::read_to_string(dir.join("overrides.json")).unwrap();
    assert!(
        text.starts_with("{\n  \"version\": 1,\n  \"revision\": 19,\n  \"records\": [\n    {\"")
    );
    assert!(!text.contains("o-e5673047"));
    assert!(text.contains("\"css\":{\"font-size\":\"20px\"}"));
    assert_eq!(
        text.lines().filter(|l| l.starts_with("    {")).count(),
        3,
        "one record per line"
    );
    // A second write with the old revision is a conflict.
    let stale = update_document::<OverridesFile>(
        &store,
        &ProjectPath::new("overrides.json").unwrap(),
        &req,
        &|| unreachable!(),
        &mut |_| Ok(String::new()),
    );
    assert!(matches!(
        stale,
        Err(CoreError::Conflict {
            current: 19,
            expected: 18
        })
    ));
    fs::remove_dir_all(dir).unwrap();
}
