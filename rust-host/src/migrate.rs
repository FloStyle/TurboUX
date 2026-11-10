//! Offline copy migration. Never edits the source or copies authentication keys.
use crate::domain;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};
const KINDS: [&str; 4] = ["projects", "skills", "presets", "proposals"];
fn collect(root: &Path) -> Result<BTreeMap<PathBuf, Vec<u8>>, String> {
    fn walk(
        root: &Path,
        path: &Path,
        files: &mut BTreeMap<PathBuf, Vec<u8>>,
        bytes: &mut usize,
        depth: usize,
    ) -> Result<(), String> {
        if depth > 12 {
            return Err("Library nesting exceeds limit".into());
        }
        let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
        if meta.file_type().is_symlink() {
            return Err("Library symlinks are refused".into());
        }
        if meta.is_dir() {
            for entry in fs::read_dir(path).map_err(|e| e.to_string())? {
                walk(
                    root,
                    &entry.map_err(|e| e.to_string())?.path(),
                    files,
                    bytes,
                    depth + 1,
                )?;
            }
        } else if meta.is_file() {
            if meta.len() > 4 * 1024 * 1024 || files.len() >= 20000 {
                return Err("Library file/count limit exceeded".into());
            }
            let data = fs::read(path).map_err(|e| e.to_string())?;
            *bytes += data.len();
            if *bytes > 256 * 1024 * 1024 {
                return Err("Library exceeds 256 MiB migration limit".into());
            }
            files.insert(
                path.strip_prefix(root)
                    .map_err(|e| e.to_string())?
                    .to_path_buf(),
                data,
            );
        } else {
            return Err("Non-file library entry refused".into());
        }
        Ok(())
    }
    let mut files = BTreeMap::new();
    let mut bytes = 0;
    for kind in KINDS {
        let path = root.join(kind);
        if path.exists() {
            walk(root, &path, &mut files, &mut bytes, 0)?;
        }
    }
    Ok(files)
}
pub fn copy_library(source: &Path, destination: &Path) -> Result<Value, String> {
    if fs::symlink_metadata(source)
        .map_err(|e| e.to_string())?
        .file_type()
        .is_symlink()
    {
        return Err("Source root symlink refused".into());
    }
    let source = fs::canonicalize(source).map_err(|e| e.to_string())?;
    let parent = fs::canonicalize(
        destination
            .parent()
            .ok_or("Destination requires an existing parent")?,
    )
    .map_err(|e| e.to_string())?;
    let destination = parent.join(destination.file_name().ok_or("Invalid destination")?);
    if destination.exists() || destination.starts_with(&source) {
        return Err("Destination must be new and outside the source library".into());
    }
    let lock_path = source.join(".writer.lock");
    let _source_lock = if lock_path.exists() {
        if fs::symlink_metadata(&lock_path)
            .map_err(|e| e.to_string())?
            .file_type()
            .is_symlink()
        {
            return Err("Source lock symlink refused".into());
        }
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(lock_path)
            .map_err(|e| e.to_string())?;
        fs2::FileExt::try_lock_exclusive(&file)
            .map_err(|_| "Stop the source Rust host before migration".to_string())?;
        Some(file)
    } else {
        None
    };
    let files = collect(&source)?;
    let mut records = 0;
    for (path, bytes) in &files {
        if path.file_name().and_then(|n| n.to_str()) != Some("record.json") {
            continue;
        }
        let parts: Vec<_> = path
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect();
        if parts.len() == 4
            && (parts[1].is_empty()
                || parts[1].len() > 80
                || !parts[1].as_bytes()[0].is_ascii_lowercase()
                || parts[1].contains("..")
                || !parts[1]
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"._-".contains(&c)))
        {
            return Err("Invalid entity identity".into());
        }
        if parts.len() != 4 {
            return Err("Unexpected record path".into());
        }
        let record: Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
        let revision = parts[2]
            .strip_prefix('r')
            .and_then(|n| n.parse::<u64>().ok())
            .ok_or("Invalid revision directory")?;
        if revision == 0 || record["id"] != parts[1] || record["revision"] != revision {
            return Err("Record identity/revision mismatch".into());
        }
        match parts[0].as_str() {
            "projects" => {
                domain("validate", &record["data"]["working"])?;
                domain("validate", &record["data"]["baseline"])?;
            }
            "skills" => {
                domain("skill", &record["data"])?;
            }
            "presets" => {
                domain("preset", &record["data"])?;
            }
            "proposals" => {}
            _ => return Err("Unsupported record kind".into()),
        }
        records += 1;
    }
    if records == 0 {
        return Err("No recognized revision records in source".into());
    }
    // Reject unfinished or unrelated files rather than silently migrate them.
    for path in files.keys() {
        let parts: Vec<_> = path
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect();
        if parts.len() < 4
            || !parts[2].starts_with('r')
            || !files.contains_key(
                &PathBuf::from(&parts[0])
                    .join(&parts[1])
                    .join(&parts[2])
                    .join("record.json"),
            )
        {
            return Err(
                "Unfinished or unrelated library files; inspect source before migration".into(),
            );
        }
        if parts[0] != "skills" && (parts.len() != 4 || parts[3] != "record.json") {
            return Err("Unexpected non-skill resource".into());
        }
    }
    let staging = parent.join(format!(".turboui-migration-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&staging).map_err(|e| e.to_string())?;
    for (path, bytes) in &files {
        let target = staging.join(path);
        fs::create_dir_all(target.parent().unwrap()).map_err(|e| e.to_string())?;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target)
            .map_err(|e| e.to_string())?;
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|e| e.to_string())?;
    }
    if collect(&source)? != files {
        return Err(format!(
            "Source changed during migration. Destination not published; inspect temporary copy {}",
            staging.display()
        ));
    }
    let report = json!({"format":"turboui-library-migration","version":1,"records":records,"files":files.len(),"bytes":files.values().map(Vec::len).sum::<usize>(),"authentication":"not copied; destination host creates a new key","sourceUnchanged":true});
    fs::write(
        staging.join("migration-report.json"),
        serde_json::to_vec_pretty(&report).unwrap(),
    )
    .map_err(|e| e.to_string())?;
    if destination.exists() {
        return Err("Destination appeared during migration; temporary copy retained".into());
    }
    fs::rename(&staging, &destination).map_err(|e| e.to_string())?;
    Ok(report)
}
pub fn cli() -> Option<Result<Value, String>> {
    let args: Vec<_> = std::env::args_os().collect();
    if args.get(1).and_then(|a| a.to_str()) != Some("--migrate-library") {
        return None;
    }
    Some(if args.len() != 4 {
        Err(
            "Usage: TurboUI.exe --migrate-library SOURCE NEW_DESTINATION (stop source host first)"
                .into(),
        )
    } else {
        copy_library(Path::new(&args[2]), Path::new(&args[3]))
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;
    #[test]
    fn offline_copy_preserves_history_and_refuses_overwrite() {
        let root =
            std::env::temp_dir().join(format!("turboui-migration-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let source = root.join("source");
        let target = root.join("copied");
        let store = Store::open(&source).unwrap();
        let data = json!({"id":"skill-one","title":"Example","description":"Test","license":"private","provenance":"test","markdown":"---\nname: skill-one\ndescription: Test\n---\n# Skill","resources":{"references/a.md":"kept"}});
        store
            .save_skill("skill-one", 0, data.clone(), "test")
            .unwrap();
        store
            .save_skill("skill-one", 1, data.clone(), "test")
            .unwrap();
        assert!(copy_library(&source, &target).is_err());
        drop(store);
        fs::write(source.join("access.key"), "not copied").unwrap();
        let report = copy_library(&source, &target).unwrap();
        assert_eq!(report["records"], 2);
        assert!(!target.join("access.key").exists());
        assert_eq!(collect(&source).unwrap(), collect(&target).unwrap());
        let copied = Store::open(&target).unwrap();
        assert_eq!(copied.history("skills", "skill-one").unwrap(), vec![2, 1]);
        assert!(copy_library(&source, &target).is_err());
        drop(copied);
        fs::remove_dir_all(root).unwrap();
    }
}
