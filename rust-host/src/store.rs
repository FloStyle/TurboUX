use crate::domain;
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
pub struct Store {
    pub(crate) root: PathBuf,
    gate: Mutex<()>,
    _lock: fs::File,
}
// The live service holds the store as its canvas store, which must be Debug.
impl std::fmt::Debug for Store {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Store").field("root", &self.root).finish_non_exhaustive()
    }
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value.as_bytes()[0].is_ascii_lowercase()
        && !value.contains("..")
        && value
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"._-".contains(&c))
}
impl Store {
    pub fn open(root: impl AsRef<Path>) -> Result<Self, String> {
        fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        let root = fs::canonicalize(root).map_err(|e| e.to_string())?;
        let lock_path = root.join(".writer.lock");
        if lock_path.exists()
            && fs::symlink_metadata(&lock_path)
                .map_err(|e| e.to_string())?
                .file_type()
                .is_symlink()
        {
            return Err("Lock symlink refused".into());
        }
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(lock_path)
            .map_err(|e| e.to_string())?;
        fs2::FileExt::try_lock_exclusive(&lock)
            .map_err(|_| "Data root is already open in another Rust host".to_string())?;
        Ok(Self {
            root,
            gate: Mutex::new(()),
            _lock: lock,
        })
    }
    fn path(&self, kind: &str, id: &str) -> Result<PathBuf, String> {
        if !["projects", "skills", "proposals", "presets"].contains(&kind) || !valid_id(id) {
            return Err("Invalid entity path".into());
        }
        let mut path = self.root.clone();
        for part in [kind, id] {
            path.push(part);
            if path.exists() {
                let metadata = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
                if metadata.file_type().is_symlink()
                    || !fs::canonicalize(&path)
                        .map_err(|e| e.to_string())?
                        .starts_with(&self.root)
                {
                    return Err("Symlink or escaped data path refused".into());
                }
            }
        }
        Ok(path)
    }
    pub fn history(&self, kind: &str, id: &str) -> Result<Vec<u64>, String> {
        let path = self.path(kind, id)?;
        if !path.exists() {
            return Ok(vec![]);
        }
        let mut revisions = vec![];
        for entry in fs::read_dir(path).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name();
            if let Some(revision) = name
                .to_str()
                .and_then(|n| n.strip_prefix('r'))
                .and_then(|n| n.parse::<u64>().ok())
            {
                if entry.file_type().map_err(|e| e.to_string())?.is_symlink() {
                    return Err("Revision symlink refused".into());
                }
                revisions.push(revision)
            }
        }
        revisions.sort_by(|a, b| b.cmp(a));
        Ok(revisions)
    }
    pub fn read(
        &self,
        kind: &str,
        id: &str,
        revision: Option<u64>,
    ) -> Result<Option<Value>, String> {
        let history = self.history(kind, id)?;
        let Some(head) = history.first() else {
            return Ok(None);
        };
        let rev = revision.unwrap_or(*head);
        if !history.contains(&rev) {
            return Err("Unknown revision".into());
        }
        let file = self.path(kind, id)?.join(format!("r{rev}/record.json"));
        if fs::symlink_metadata(&file)
            .map_err(|e| e.to_string())?
            .file_type()
            .is_symlink()
        {
            return Err("Record symlink refused".into());
        }
        let bytes = fs::read(file).map_err(|e| e.to_string())?;
        if bytes.len() > 4 * 1024 * 1024 {
            return Err("Record exceeds size limit".into());
        }
        Ok(Some(
            serde_json::from_slice(&bytes).map_err(|e| e.to_string())?,
        ))
    }
    pub fn page(
        &self,
        kind: &str,
        offset: usize,
        limit: usize,
        query: &str,
    ) -> Result<Value, String> {
        self.path(kind, "validation")?;
        if limit == 0 || limit > 100 || query.len() > 80 {
            return Err("Invalid page bounds".into());
        }
        let dir = self.root.join(kind);
        let mut ids = vec![];
        if dir.exists() {
            for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
                let name = entry
                    .map_err(|e| e.to_string())?
                    .file_name()
                    .to_string_lossy()
                    .into_owned();
                if valid_id(&name) && name.contains(query) {
                    ids.push(name)
                }
            }
        }
        ids.sort();
        let mut items = vec![];
        for id in ids.iter().skip(offset).take(limit) {
            if let Some(record) = self.read(kind, id, None)? {
                items.push(json!({"id":id,"revision":record["revision"],"updated":record["updated"],"description":record["data"]["description"],"category":record["data"]["category"],"tags":record["data"]["tags"],"title":record["data"]["title"].as_str().or(record["data"]["name"].as_str()).or(record["data"]["working"]["title"].as_str()).unwrap_or(id)}))
            }
        }
        Ok(
            json!({"items":items,"total_count":ids.len(),"has_more":offset.saturating_add(limit)<ids.len(),"next_offset":if offset.saturating_add(limit)<ids.len(){Some(offset+limit)}else{None}}),
        )
    }
    pub fn save_project(
        &self,
        id: &str,
        expected: u64,
        mut data: Value,
        actor: &str,
    ) -> Result<Value, String> {
        domain("validate", &data["working"])?;
        domain("validate", &data["baseline"])?;
        if data["working"]["id"] != id {
            return Err("Project ID mismatch".into());
        }
        let previous = self.read("projects", id, None)?;
        if actor != "human" {
            let human = |value: &Value| value["working"]["inputs"]["decisions"].as_array().map(|items|items.iter().filter(|d|d["origin"]=="human").cloned().collect::<Vec<Value>>()).unwrap_or_default();
            if human(&previous.as_ref().map(|p|p["data"].clone()).unwrap_or(Value::Null)) != human(&data) {
                return Err("Only human commands may create or change human decisions".into());
            }
        }
        if let Some(previous) = previous {
            if previous["data"]["baseline"] != data["baseline"] {
                return Err("Imported baseline is immutable".into());
            }
        }
        let positions = data["editor"]["positions"]
            .as_object()
            .ok_or("Missing editor positions")?;
        let screens = data["working"]["screens"]
            .as_array()
            .ok_or("Missing screens")?;
        if positions.len() > screens.len() {
            return Err("Unknown frame positions".into());
        }
        for (key, point) in positions {
            if !screens.iter().any(|s| s["id"] == key.as_str())
                || !["x", "y"].iter().all(|axis| {
                    point[axis]
                        .as_f64()
                        .is_some_and(|n| n.is_finite() && n.abs() <= 100000.0)
                })
            {
                return Err("Invalid frame position".into());
            }
        }
        if expected >= 9007199254740991 {
            return Err("Revision exhausted".into());
        }
        let selection = domain(
            "selection",
            &json!({"working":data["working"],"selection":data["editor"]["selection"]}),
        )?;
        let asset_bindings = crate::assets::bindings(&data)?;
        data["editor"] = json!({"positions":data["editor"]["positions"],"space":"frames-v1","assets":asset_bindings});
        if !selection.is_null() {
            data["editor"]["selection"] = selection;
        }
        data["revision"] = json!(expected + 1);
        self.write("projects", id, expected, data, actor, "project.save")
    }
    pub fn command_project(&self, id: &str, mut command: Value, actor: &str) -> Result<Value, String> {
        let record = self
            .read("projects", id, None)?
            .ok_or("Project not found")?;
        let mut current = record["data"].clone();
        current["revision"] = record["revision"].clone();
        command["origin"] = json!(if actor == "human" { "human" } else { "assistant" });
        let next = domain("command", &json!({"current":current,"command":command}))?;
        if next["readOnly"] == true { return Ok(next); }
        current["working"] = next["working"].clone();
        current["editor"] = next["editor"].clone();
        self.save_project(
            id,
            command["expectedRevision"]
                .as_u64()
                .ok_or("Expected revision required")?,
            current,
            actor,
        )
    }
    pub fn apply(&self, operation: &str, payload: Value, actor: &str) -> Result<Value, String> {
        let id = payload["id"].as_str().ok_or("ID required")?;
        match operation {
            "preset.save" => self.save_preset(
                id,
                payload["expectedRevision"]
                    .as_u64()
                    .ok_or("Expected revision required")?,
                payload["data"].clone(),
                actor,
            ),
            "skill.save" => self.save_skill(
                id,
                payload["expectedRevision"]
                    .as_u64()
                    .ok_or("Expected revision required")?,
                payload["data"].clone(),
                actor,
            ),
            "project.command" => self.command_project(id, payload["command"].clone(), actor),
            _ => Err("Unsupported proposed operation".into()),
        }
    }
    pub fn propose(&self, data: Value, actor: &str) -> Result<Value, String> {
        if !["skill.save", "preset.save", "project.command"]
            .contains(&data["operation"].as_str().unwrap_or(""))
            || data["summary"].as_str().is_none_or(|s| s.len() > 300)
        {
            return Err("Invalid proposal".into());
        }
        if self.page("proposals", 0, 100, "")?["total_count"]
            .as_u64()
            .unwrap_or(0)
            >= 100
        {
            return Err("Proposal limit reached".into());
        }
        let mut value = data;
        value["status"] = json!("pending");
        self.write(
            "proposals",
            &format!("p-{}", uuid::Uuid::new_v4()),
            0,
            value,
            actor,
            "proposal.create",
        )
    }
    pub fn apply_proposal(&self, id: &str, expected: u64, actor: &str) -> Result<Value, String> {
        let proposal = self
            .read("proposals", id, None)?
            .ok_or("Proposal not found")?;
        if proposal["revision"].as_u64() != Some(expected) {
            return Err(
                "Proposal revision conflict. Review the latest proposal before applying.".into(),
            );
        }
        if proposal["data"]["status"] != "pending" {
            return Err("Proposal not pending".into());
        }
        let applied = self.apply(
            proposal["data"]["operation"]
                .as_str()
                .ok_or("Missing operation")?,
            proposal["data"]["payload"].clone(),
            actor,
        )?;
        let mut data = proposal["data"].clone();
        data["status"] = json!("applied");
        data["resultRevision"] = applied["revision"].clone();
        self.write(
            "proposals",
            id,
            proposal["revision"].as_u64().ok_or("Missing revision")?,
            data,
            actor,
            "proposal.apply",
        )?;
        Ok(applied)
    }
    pub fn review_proposal(
        &self,
        id: &str,
        expected: u64,
        decision: &str,
        payload: Value,
        actor: &str,
    ) -> Result<Value, String> {
        let record = self
            .read("proposals", id, None)?
            .ok_or("Proposal not found")?;
        if record["revision"].as_u64() != Some(expected) {
            return Err("Proposal revision conflict. Refresh before reviewing.".into());
        }
        let mut data = record["data"].clone();
        if !["pending", "awaiting_agent"].contains(&data["status"].as_str().unwrap_or("")) {
            return Err("Proposal is already resolved".into());
        }
        match decision {
            "reject" => data["status"] = json!("rejected"),
            "revise" => {
                if data["status"] != "pending"
                    || data["operation"] != "project.command"
                    || payload["id"] != data["payload"]["id"]
                    || payload["command"]["type"] != "elements.append"
                {
                    return Err("Only pending element proposals can be refined".into());
                }
                let project = self
                    .read(
                        "projects",
                        payload["id"].as_str().ok_or("Project ID required")?,
                        None,
                    )?
                    .ok_or("Project not found")?;
                let mut current = project["data"].clone();
                current["revision"] = project["revision"].clone();
                domain(
                    "command",
                    &json!({"current":current,"command":payload["command"]}),
                )?;
                data["payload"] = payload;
            }
            _ => return Err("Choose revise or reject".into()),
        }
        self.write("proposals", id, expected, data, actor, "proposal.review")
    }
    pub fn save_preset(
        &self,
        id: &str,
        expected: u64,
        data: Value,
        actor: &str,
    ) -> Result<Value, String> {
        let value = domain("preset", &data)?;
        if value["id"] != id {
            return Err("Preset ID is immutable".into());
        }
        self.write("presets", id, expected, value, actor, "preset.save")
    }
    pub fn save_skill(
        &self,
        id: &str,
        expected: u64,
        data: Value,
        actor: &str,
    ) -> Result<Value, String> {
        if data["id"] != id {
            return Err("Skill ID is immutable".into());
        }
        let data = domain("skill", &data)?;
        self.write("skills", id, expected, data, actor, "skill.save")
    }
    pub(crate) fn write(
        &self,
        kind: &str,
        id: &str,
        expected: u64,
        data: Value,
        actor: &str,
        operation: &str,
    ) -> Result<Value, String> {
        if expected >= 9007199254740991 {
            return Err("Revision exhausted".into());
        }
        let _guard = self.gate.lock().map_err(|_| "Storage lock unavailable")?;
        let previous = self.read(kind, id, None)?;
        if previous
            .as_ref()
            .and_then(|v| v["revision"].as_u64())
            .unwrap_or(0)
            != expected
        {
            return Err("Revision conflict. Reload before retrying.".into());
        }
        let revision = expected.checked_add(1).ok_or("Revision exhausted")?;
        let base = self.path(kind, id)?;
        fs::create_dir_all(&base).map_err(|e| e.to_string())?;
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos();
        let temp = base.join(format!("tmp-{}-{nonce}", std::process::id()));
        fs::create_dir(&temp).map_err(|e| e.to_string())?;
        let record = json!({"id":id,"revision":revision,"updated":time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339).map_err(|e|e.to_string())?,"actor":actor,"operation":operation,"data":data});
        let work = || -> Result<(), String> {
            write_file(
                &temp.join("record.json"),
                &serde_json::to_vec_pretty(&record).map_err(|e| e.to_string())?,
            )?;
            if kind == "skills" {
                write_file(
                    &temp.join("SKILL.md"),
                    data["markdown"]
                        .as_str()
                        .ok_or("Missing markdown")?
                        .as_bytes(),
                )?;
                write_file(&temp.join("metadata.json"),&serde_json::to_vec_pretty(&json!({"id":id,"title":data["title"],"description":data["description"],"license":data["license"],"provenance":data["provenance"],"category":data["category"],"tags":data["tags"]})).map_err(|e|e.to_string())?)?;
                for (name, text) in data["resources"].as_object().ok_or("Missing resources")? {
                    let file = temp.join(name);
                    if let Some(parent) = file.parent() {
                        fs::create_dir_all(parent).map_err(|e| e.to_string())?
                    }
                    write_file(&file, text.as_str().ok_or("Non-text resource")?.as_bytes())?;
                }
            }
            fs::rename(&temp, base.join(format!("r{revision}"))).map_err(|e| e.to_string())?;
            Ok(())
        };
        if let Err(error) = work() {
            if temp.starts_with(&self.root) {
                let _ = fs::remove_dir_all(temp);
            }
            return Err(error);
        }
        Ok(record)
    }
}
fn write_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_skill_validation_conflict_and_reopen() {
        let path = std::env::temp_dir().join(format!(
            "turboui-rust-store-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let store = Store::open(&path).unwrap();
        assert!(Store::open(&path).is_err());
        let data = json!({"id":"shared-skill","title":"Shared","description":"Check","license":"private","provenance":"test","markdown":"---\nname: shared-skill\ndescription: Test\n---\n# Skill","resources":{"references/example.template.md":"hello"}});
        assert_eq!(
            store
                .save_skill("shared-skill", 0, data.clone(), "test")
                .unwrap()["revision"],
            1
        );
        assert!(store
            .save_skill("shared-skill", 0, data.clone(), "test")
            .unwrap_err()
            .contains("conflict"));
        drop(store);
        let reopened = Store::open(&path).unwrap();
        assert_eq!(
            reopened
                .read("skills", "shared-skill", None)
                .unwrap()
                .unwrap()["data"],
            data
        );
        assert!(reopened.read("skills", "../escape", None).is_err());
        assert!(path.starts_with(std::env::temp_dir()));
        drop(reopened);
        fs::remove_dir_all(path).unwrap();
    }
}
