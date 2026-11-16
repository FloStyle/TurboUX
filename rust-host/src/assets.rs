//! Bounded content-addressed local assets. No URL fetching or arbitrary filesystem paths.
use crate::store::Store;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    path::PathBuf,
};
pub const MAX_ASSET: usize = 16 * 1024 * 1024;
pub const MAX_BUNDLE: usize = 64 * 1024 * 1024;
pub fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn text<'a>(v: &'a Value, key: &str, max: usize) -> Result<&'a str, String> {
    let s = v[key].as_str().ok_or(format!("Missing {key}"))?;
    if s.is_empty() || s.len() > max || s.contains('\0') {
        return Err(format!("Invalid {key}"));
    }
    Ok(s)
}
fn format(bytes: &[u8]) -> Result<(&'static str, &'static str), String> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Ok(("image/png", "png"))
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Ok(("image/jpeg", "jpg"))
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Ok(("image/webp", "webp"))
    } else if bytes.starts_with(b"wOF2") {
        Ok(("font/woff2", "woff2"))
    } else if bytes.starts_with(b"wOFF") {
        Ok(("font/woff", "woff"))
    } else if bytes.starts_with(b"OTTO") {
        Ok(("font/otf", "otf"))
    } else if bytes.starts_with(b"\0\x01\0\0") {
        Ok(("font/ttf", "ttf"))
    } else if bytes.starts_with(b"glTF") && bytes.get(4..8) == Some(&[2, 0, 0, 0]) {
        Ok(("model/gltf-binary", "glb"))
    } else {
        Err("Supported binary assets: PNG, JPEG, WebP, WOFF/WOFF2, TTF/OTF, GLB2. SVG/script formats refused.".into())
    }
}
pub fn validate(meta: &Value, bytes: &[u8]) -> Result<Value, String> {
    if bytes.is_empty() || bytes.len() > MAX_ASSET {
        return Err("Asset must be 1 byte–16 MiB".into());
    }
    let object = meta.as_object().ok_or("Asset metadata required")?;
    if object.keys().any(|k| {
        ![
            "name",
            "kind",
            "source",
            "license",
            "fontFamily",
            "unicodeRange",
            "capture",
        ]
        .contains(&k.as_str())
    }) {
        return Err("Unknown asset metadata field".into());
    }
    text(meta, "name", 160)?;
    text(meta, "source", 2000)?;
    text(meta, "license", 50000)?;
    let kind = text(meta, "kind", 20)?;
    let (mime, ext) = format(bytes)?;
    if !["image", "texture", "font", "model", "capture"].contains(&kind)
        || ((kind == "font") != mime.starts_with("font/"))
        || ((kind == "model") != mime.starts_with("model/"))
    {
        return Err("Asset kind does not match binary".into());
    }
    if let Some(f) = meta.get("fontFamily") {
        let s = f.as_str().ok_or("Invalid fontFamily")?;
        if kind != "font"
            || s.is_empty()
            || s.len() > 100
            || !s
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || " -".contains(c))
        {
            return Err("Invalid fontFamily".into());
        }
    }
    if let Some(r) = meta.get("unicodeRange") {
        let s = r.as_str().ok_or("Invalid unicodeRange")?;
        if s.len() > 2000
            || !s
                .bytes()
                .all(|c| c.is_ascii_hexdigit() || b"Uu+?,- ".contains(&c))
        {
            return Err("Invalid unicodeRange".into());
        }
    }
    if let Some(c) = meta.get("capture") {
        let obj = c.as_object().ok_or("Capture metadata must be an object")?;
        if obj.keys().any(|k| {
            ![
                "projectId",
                "screenId",
                "sceneId",
                "revision",
                "width",
                "height",
                "renderer",
            ]
            .contains(&k.as_str())
        }) || serde_json::to_vec(c).unwrap().len() > 2000
        {
            return Err("Invalid capture metadata".into());
        }
    }
    let sha = hash(bytes);
    let mut identity = serde_json::to_vec(meta).unwrap();
    identity.extend_from_slice(sha.as_bytes());
    let id = format!("a-{}", hash(&identity));
    Ok(
        json!({"id":id,"sha256":sha,"bytes":bytes.len(),"mediaType":mime,"extension":ext,"metadata":meta}),
    )
}
impl Store {
    fn asset_dir(&self, id: &str) -> Result<PathBuf, String> {
        if id.len() != 66
            || !id.starts_with("a-")
            || !id[2..]
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err("Invalid asset ID".into());
        }
        let base = self.root.join("binary-assets");
        for p in [&base, &base.join(id)] {
            if p.exists()
                && (fs::symlink_metadata(p)
                    .map_err(|e| e.to_string())?
                    .file_type()
                    .is_symlink()
                    || !fs::canonicalize(p)
                        .map_err(|e| e.to_string())?
                        .starts_with(&self.root))
            {
                return Err("Asset symlink/path refused".into());
            }
        }
        Ok(base.join(id))
    }
    pub fn asset_import(&self, payload: &Value) -> Result<Value, String> {
        let encoded = text(payload, "base64", MAX_ASSET * 4 / 3 + 4)?;
        let bytes = STANDARD.decode(encoded).map_err(|_| "Invalid base64")?;
        self.asset_put(&payload["metadata"], &bytes)
    }
    pub fn asset_put(&self, meta: &Value, bytes: &[u8]) -> Result<Value, String> {
        let record = validate(meta, bytes)?;
        let id = record["id"].as_str().unwrap();
        let dir = self.asset_dir(id)?;
        if dir.exists() {
            return self.asset_read(id, false, 0, 0);
        }
        let base = dir.parent().unwrap();
        fs::create_dir_all(base).map_err(|e| e.to_string())?;
        let stage = base.join(format!(".stage-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&stage).map_err(|e| e.to_string())?;
        let result = (|| {
            fs::write(stage.join("blob"), bytes).map_err(|e| e.to_string())?;
            fs::write(
                stage.join("metadata.json"),
                serde_json::to_vec(&record).unwrap(),
            )
            .map_err(|e| e.to_string())?;
            fs::rename(&stage, &dir).map_err(|e| e.to_string())?;
            Ok(record)
        })();
        if result.is_err() {
            let _ = fs::remove_file(stage.join("blob"));
            let _ = fs::remove_file(stage.join("metadata.json"));
            let _ = fs::remove_dir(stage);
        }
        result
    }
    pub fn asset_bytes(&self, id: &str) -> Result<(Value, Vec<u8>), String> {
        let dir = self.asset_dir(id)?;
        for name in ["blob", "metadata.json"] {
            let p = dir.join(name);
            if fs::symlink_metadata(&p)
                .map_err(|e| e.to_string())?
                .file_type()
                .is_symlink()
            {
                return Err("Asset file symlink refused".into());
            }
        }
        let meta = fs::read(dir.join("metadata.json")).map_err(|e| e.to_string())?;
        if meta.len() > 60000 {
            return Err("Asset metadata too large".into());
        }
        let record: Value = serde_json::from_slice(&meta).map_err(|e| e.to_string())?;
        let file = fs::File::open(dir.join("blob")).map_err(|e| e.to_string())?;
        let mut bytes = Vec::new();
        file.take((MAX_ASSET + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if validate(&record["metadata"], &bytes)? != record || record["id"] != id {
            return Err("Asset integrity mismatch".into());
        }
        Ok((record, bytes))
    }
    pub fn asset_read(
        &self,
        id: &str,
        include: bool,
        offset: usize,
        limit: usize,
    ) -> Result<Value, String> {
        let (mut record, bytes) = self.asset_bytes(id)?;
        if include {
            if limit == 0 || limit > 256 * 1024 || offset > bytes.len() {
                return Err("Read chunk limit is 1–262144 bytes".into());
            }
            let end = bytes.len().min(offset.saturating_add(limit));
            record["base64"] = json!(STANDARD.encode(&bytes[offset..end]));
            record["nextOffset"] = if end < bytes.len() {
                json!(end)
            } else {
                Value::Null
            };
        }
        Ok(record)
    }
    pub fn asset_list(&self, offset: usize, limit: usize) -> Result<Value, String> {
        if limit == 0 || limit > 100 {
            return Err("Asset list limit is 1–100".into());
        }
        let base = self.root.join("binary-assets");
        self.asset_dir(&format!("a-{}", "0".repeat(64)))?;
        let mut ids = Vec::new();
        if base.exists() {
            for e in fs::read_dir(base).map_err(|e| e.to_string())? {
                let e = e.map_err(|e| e.to_string())?;
                let id = e.file_name().to_string_lossy().to_string();
                if id.starts_with("a-") {
                    ids.push(id);
                }
            }
        }
        ids.sort();
        let mut records = Vec::new();
        for id in ids.iter().skip(offset).take(limit) {
            records.push(self.asset_read(id, false, 0, 0)?);
        }
        Ok(
            json!({"items":records,"total_count":ids.len(),"nextOffset":if offset+limit<ids.len(){Some(offset+limit)}else{None}}),
        )
    }
}

pub fn dependencies(project: &Value) -> Vec<String> {
    fn walk(v: &Value, out: &mut Vec<String>) {
        match v {
            Value::Object(map) => {
                for (k, v) in map {
                    if ["image", "backgroundImage", "thumbnail"].contains(&k.as_str()) {
                        if let Some(s) = v.as_str() {
                            if s.starts_with("assets/") && !out.iter().any(|x| x == s) {
                                out.push(s.into());
                            }
                        }
                    }
                    if k == "fontFamily" {
                        if let Some(s) = v.as_str() {
                            if s.starts_with("g-font-") {
                                let key = format!("font:{s}");
                                if !out.contains(&key) {
                                    out.push(key);
                                }
                            }
                        }
                    }
                    walk(v, out);
                }
            }
            Value::Array(a) => {
                for v in a {
                    walk(v, out)
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    walk(&project["baseline"], &mut out);
    walk(&project["working"], &mut out);
    out.sort();
    out
}
pub fn bindings(project: &Value) -> Result<BTreeMap<String, Vec<String>>, String> {
    let value = project["editor"]
        .get("assets")
        .cloned()
        .unwrap_or(json!({}));
    let map = value.as_object().ok_or("Invalid asset bindings")?;
    if map.len() > 256 {
        return Err("Too many asset bindings".into());
    }
    let mut out = BTreeMap::new();
    for (key, ids) in map {
        if key.len() > 180
            || !(key.starts_with("assets/") || key.starts_with("font:g-font-"))
            || key.contains("..")
            || key.contains('\\')
            || key.contains(':') && !key.starts_with("font:")
        {
            return Err("Invalid dependency path".into());
        }
        let a = ids.as_array().ok_or("Asset binding must be ID array")?;
        if a.is_empty() || a.len() > 30 {
            return Err("Invalid asset binding count".into());
        }
        let mut list = Vec::new();
        for id in a {
            let id = id.as_str().ok_or("Invalid asset ID")?;
            if id.len() != 66
                || !id.starts_with("a-")
                || !id[2..]
                    .bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            {
                return Err("Invalid asset ID".into());
            }
            list.push(id.into());
        }
        out.insert(key.clone(), list);
    }
    Ok(out)
}
fn validate_project(project: &Value) -> Result<(), String> {
    let fields = project.as_object().ok_or("Project object required")?;
    if fields.keys().any(|k| {
        ![
            "format", "version", "baseline", "working", "editor", "revision",
        ]
        .contains(&k.as_str())
    }) {
        return Err("Unknown project field".into());
    }
    let editor = project["editor"]
        .as_object()
        .ok_or("Editor metadata required")?;
    if editor
        .keys()
        .any(|k| !["positions", "space", "selection", "assets"].contains(&k.as_str()))
    {
        return Err("Unknown editor metadata".into());
    }
    if project
        .get("revision")
        .is_some_and(|r| r.as_u64().is_none_or(|n| n > 9007199254740991))
    {
        return Err("Invalid project revision".into());
    }
    if editor.get("space").is_some_and(|v| v != "frames-v1") {
        return Err("Unknown editor space".into());
    }
    let positions = editor
        .get("positions")
        .and_then(Value::as_object)
        .ok_or("Positions required")?;
    for (id, point) in positions {
        if !project["working"]["screens"]
            .as_array()
            .is_some_and(|screens| screens.iter().any(|s| s["id"] == id.as_str()))
            || point.as_object().is_none_or(|p| p.len() != 2)
            || !["x", "y"].iter().all(|k| {
                point[k]
                    .as_f64()
                    .is_some_and(|n| n.is_finite() && n.abs() <= 100000.0)
            })
        {
            return Err("Invalid frame position".into());
        }
    }
    crate::domain(
        "selection",
        &json!({"working":project["working"],"selection":project["editor"]["selection"]}),
    )?;

    if serde_json::to_vec(project).unwrap().len() > 1024 * 1024 {
        return Err("Project exceeds 1 MiB".into());
    }
    if project["format"] != "turboui-project" || project["version"] != 1 {
        return Err("Unsupported project container".into());
    }
    crate::domain("validate", &project["baseline"])?;
    crate::domain("validate", &project["working"])?;
    bindings(project)?;
    Ok(())
}
impl Store {
    pub fn bundle_export(&self, project: &Value) -> Result<Vec<u8>, String> {
        validate_project(project)?;
        let bound = bindings(project)?;
        let mut missing = Vec::new();
        let mut records = BTreeMap::new();
        for dep in dependencies(project) {
            match bound.get(&dep) {
                Some(ids) => {
                    for id in ids {
                        match self.asset_bytes(id) {
                            Ok(pair) => {
                                records.insert(id.clone(), pair);
                            }
                            Err(_) => missing.push(format!("{dep}: {id}")),
                        }
                    }
                }
                None => missing.push(dep),
            }
        }
        if !missing.is_empty() {
            return Err(format!("Missing assets: {}", missing.join(", ")));
        }
        let mut portable = project.clone();
        let used = dependencies(project);
        portable["editor"]["assets"] = json!(bound
            .iter()
            .filter(|(key, _)| used.contains(key))
            .collect::<BTreeMap<_, _>>());
        let project_bytes = serde_json::to_vec(&portable).unwrap();
        let mut manifest = json!({"format":"turboui-bundle","version":1,"project":{"path":"project.json","sha256":hash(&project_bytes)},"assets":[]});
        let entries = manifest["assets"].as_array_mut().unwrap();
        let mut total = project_bytes.len();
        for (record, bytes) in records.values() {
            total += bytes.len();
            entries.push(json!({"path":format!("assets/{}.{}",record["id"].as_str().unwrap(),record["extension"].as_str().unwrap()),"record":record}));
        }
        if total > MAX_BUNDLE {
            return Err("Bundle exceeds 64 MiB".into());
        }
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        zip.start_file("project.json", options)
            .map_err(|e| e.to_string())?;
        zip.write_all(&project_bytes).map_err(|e| e.to_string())?;
        zip.start_file("manifest.json", options)
            .map_err(|e| e.to_string())?;
        zip.write_all(&serde_json::to_vec(&manifest).unwrap())
            .map_err(|e| e.to_string())?;
        for entry in manifest["assets"].as_array().unwrap() {
            zip.start_file(entry["path"].as_str().unwrap(), options)
                .map_err(|e| e.to_string())?;
            zip.write_all(&records[entry["record"]["id"].as_str().unwrap()].1)
                .map_err(|e| e.to_string())?;
        }
        let bytes = zip.finish().map_err(|e| e.to_string())?.into_inner();
        if bytes.len() > MAX_BUNDLE {
            return Err("Bundle exceeds 64 MiB".into());
        }
        Ok(bytes)
    }
    pub fn bundle_import(&self, bytes: &[u8]) -> Result<Value, String> {
        if bytes.len() > MAX_BUNDLE {
            return Err("Bundle exceeds 64 MiB".into());
        }
        let mut archive =
            zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| e.to_string())?;
        if archive.len() > 258 {
            return Err("Too many bundle entries".into());
        }
        let mut files = BTreeMap::new();
        let mut total = 0usize;
        for i in 0..archive.len() {
            let mut file = archive.by_index(i).map_err(|e| e.to_string())?;
            let name = file.name().map_err(|e| e.to_string())?.to_string();
            if name.contains("..")
                || name.contains('\\')
                || name.starts_with('/')
                || name.contains(':')
                || file.is_dir()
                || file.is_symlink()
                || file.encrypted()
                || file.size() > MAX_ASSET as u64
                || files.contains_key(&name)
            {
                return Err("Unsafe, duplicate, encrypted or oversized ZIP entry".into());
            }
            if name != "manifest.json" && name != "project.json" && !name.starts_with("assets/a-") {
                return Err("Unexpected bundle entry".into());
            }
            let mut data = Vec::new();
            file.by_ref()
                .take((MAX_ASSET + 1) as u64)
                .read_to_end(&mut data)
                .map_err(|e| e.to_string())?;
            total += data.len();
            if total > MAX_BUNDLE || data.len() > MAX_ASSET {
                return Err("Expanded bundle exceeds limits".into());
            }
            files.insert(name, data);
        }
        let manifest: Value =
            serde_json::from_slice(files.get("manifest.json").ok_or("Missing manifest")?)
                .map_err(|e| e.to_string())?;
        if manifest["format"] != "turboui-bundle" || manifest["version"] != 1 {
            return Err("Unsupported bundle version".into());
        }
        let project_bytes = files.get("project.json").ok_or("Missing project")?;
        if manifest["project"]["path"] != "project.json"
            || manifest["project"]["sha256"] != hash(project_bytes)
        {
            return Err("Project hash mismatch".into());
        }
        let project: Value = serde_json::from_slice(project_bytes).map_err(|e| e.to_string())?;
        validate_project(&project)?;
        let entries = manifest["assets"]
            .as_array()
            .ok_or("Missing asset manifest")?;
        if entries.len() + 2 != files.len() {
            return Err("Unmanifested bundle entries".into());
        }
        let mut staged = BTreeMap::new();
        for entry in entries {
            let record = &entry["record"];
            let id = record["id"].as_str().ok_or("Missing asset ID")?;
            let path = format!("assets/{id}.{}", record["extension"].as_str().unwrap_or(""));
            if entry["path"] != path || staged.contains_key(id) {
                return Err("Invalid/duplicate manifest asset".into());
            }
            let data = files.get(&path).ok_or("Missing asset file")?;
            if validate(&record["metadata"], data)? != *record {
                return Err("Asset hash/metadata mismatch".into());
            }
            staged.insert(id.to_string(), (record.clone(), data));
        }
        let bound = bindings(&project)?;
        for dep in dependencies(&project) {
            let ids = bound.get(&dep).ok_or(format!("Missing binding: {dep}"))?;
            for id in ids {
                if !staged.contains_key(id) {
                    return Err(format!("Missing bundled asset: {dep}"));
                }
            }
        }
        // All entries and dependencies validate before any library mutation. Immutable blobs may remain after I/O failure; no existing project is overwritten.
        for (record, data) in staged.values() {
            self.asset_put(&record["metadata"], data)?;
        }
        Ok(json!({"project":project,"assets":staged.len(),"saved":false}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn root() -> PathBuf {
        std::env::temp_dir().join(format!("turboui-assets-{}", uuid::Uuid::new_v4()))
    }
    fn png() -> Vec<u8> {
        STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==").unwrap()
    }
    fn meta() -> Value {
        json!({"name":"pixel","kind":"image","source":"Authored test fixture","license":"CC0"})
    }
    #[test]
    fn asset_and_portable_roundtrip_refuse_missing_and_tampered() {
        let a = root();
        let b = root();
        {
            let source = Store::open(&a).unwrap();
            let target = Store::open(&b).unwrap();
            let record = source.asset_put(&meta(), &png()).unwrap();
            assert_eq!(record, source.asset_put(&meta(), &png()).unwrap());
            assert!(source.asset_read("../escape", false, 0, 0).is_err());
            assert!(source.asset_put(&meta(), b"<svg onload='x'/>").is_err());
            let mut raw: Value =
                serde_json::from_str(include_str!("../../examples/pause-settings.json")).unwrap();
            raw["screens"][0]["controls"][0]["appearance"] = json!({"image":"assets/pixel.png"});
            for screen in raw["screens"].as_array_mut().unwrap() {
                if screen.get("reference").is_some() {
                    screen["reference"]["image"] = json!("assets/pixel.png");
                }
            }
            let project = json!({"format":"turboui-project","version":1,"baseline":raw,"working":raw,"editor":{"positions":{},"assets":{"assets/pixel.png":[record["id"]]}},"revision":0});
            let mut missing = project.clone();
            missing["editor"]["assets"] = json!({});
            assert!(source
                .bundle_export(&missing)
                .unwrap_err()
                .contains("Missing assets"));
            let archive = source.bundle_export(&project).unwrap();
            let imported = target.bundle_import(&archive).unwrap();
            assert_eq!(imported["project"], project);
            assert_eq!(imported["saved"], false);
            assert_eq!(
                target
                    .asset_bytes(record["id"].as_str().unwrap())
                    .unwrap()
                    .1,
                png()
            );
            let mut corrupt = archive.clone();
            let at = corrupt
                .windows(8)
                .position(|v| v == b"\x89PNG\r\n\x1a\n")
                .unwrap();
            corrupt[at + 9] ^= 1;
            assert!(target.bundle_import(&corrupt).is_err());
            let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
            zip.start_file("../escape", zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(b"bad").unwrap();
            assert!(target
                .bundle_import(&zip.finish().unwrap().into_inner())
                .is_err());
        }
        let _ = fs::remove_dir_all(a);
        let _ = fs::remove_dir_all(b);
    }
}
