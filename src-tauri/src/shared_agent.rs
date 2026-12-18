use super::{allowed_agent_path, AgentFileInput, AGENT_MAX_FILES, AGENT_MAX_FILE_BYTES};
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;

const CONFIG: &str = "shared-agent.json";
const SCOPE: &str = "shared-notes";
static PUBLISH_LOCK: Mutex<()> = Mutex::new(());

fn message(error: io::Error) -> String {
    format!("无法访问只读笔记快照：{error}")
}

fn overlaps(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    fs::create_dir_all(&data).map_err(message)?;
    fs::canonicalize(data).map_err(message)
}

#[derive(serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Config {
    access_controls_enabled: bool,
    legacy_data_dir: Option<PathBuf>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            access_controls_enabled: true,
            legacy_data_dir: None,
        }
    }
}

fn config(data: &Path) -> Result<Config, String> {
    match fs::read_to_string(data.join(CONFIG)) {
        Ok(text) => serde_json::from_str(&text).map_err(|_| "只读快照配置格式无效".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Config::default()),
        Err(error) => Err(message(error)),
    }
}

fn legacy_root(data: &Path, configured: &Path) -> Result<PathBuf, String> {
    if !configured.is_absolute() {
        return Err("旧只读快照必须使用绝对路径".into());
    }
    let root = fs::canonicalize(configured).map_err(message)?;
    if data.starts_with(&root)
        || overlaps(&root, &data.join("agent"))
        || overlaps(&root, &data.join("agent-shared"))
    {
        return Err("旧只读快照目录必须独立于应用智能体快照".into());
    }
    verify_root(&root)?;
    Ok(root)
}

fn verify_root(root: &Path) -> Result<(), String> {
    match fs::symlink_metadata(root) {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => return Err("只读快照目录必须是实际目录".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(message(error)),
    }
    // Never replace an unrelated directory or traverse symlinks in a configured directory.
    for entry in fs::read_dir(root).map_err(message)? {
        let entry = entry.map_err(message)?;
        let name = entry.file_name();
        let kind = entry.file_type().map_err(message)?;
        let allowed = match name.to_str() {
            Some("notes") if kind.is_dir() => {
                for note in fs::read_dir(entry.path()).map_err(message)? {
                    let note = note.map_err(message)?;
                    if !note.file_type().map_err(message)?.is_file()
                        || allowed_agent_path(&format!(
                            "notes/{}",
                            note.file_name().to_string_lossy()
                        ))
                        .is_err()
                    {
                        return Err("只读快照中存在意外的笔记文件".into());
                    }
                }
                true
            }
            Some(
                "manifest.json" | "notes.index.json" | "tags.json" | "tasks.jsonl" | "AGENTS.md",
            ) => kind.is_file(),
            _ => false,
        };
        if !allowed {
            return Err("只读快照目录中存在非快照文件".into());
        }
    }
    Ok(())
}

fn read_optional(path: &Path) -> Result<Option<String>, String> {
    match fs::metadata(path) {
        Ok(meta) if meta.len() <= AGENT_MAX_FILE_BYTES as u64 => {
            fs::read_to_string(path).map(Some).map_err(message)
        }
        Ok(_) => Err("只读快照文件过大".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(message(error)),
    }
}

#[derive(Serialize)]
struct LegacyNote {
    id: String,
    markdown: String,
}

fn legacy_notes(root: &Path) -> Result<Vec<LegacyNote>, String> {
    let Some(manifest) = read_optional(&root.join("manifest.json"))? else {
        return Ok(vec![]);
    };
    let manifest: Value = serde_json::from_str(&manifest).map_err(|_| "只读快照清单无效")?;
    if manifest.get("scope").is_some() {
        return Ok(vec![]);
    }
    if manifest.get("app").and_then(Value::as_str) != Some("lafei")
        || manifest.get("schemaVersion").and_then(Value::as_u64) != Some(2)
        || manifest.pointer("/writer/enabled").and_then(Value::as_bool) != Some(false)
        || manifest.pointer("/counts/tasks").and_then(Value::as_u64) != Some(0)
        || read_optional(&root.join("tasks.jsonl"))?.is_some_and(|tasks| !tasks.trim().is_empty())
    {
        return Err("现有目录不是可迁移的只读笔记快照".into());
    }
    let index = read_optional(&root.join("notes.index.json"))?.ok_or("只读快照缺少笔记索引")?;
    let index: Vec<Value> = serde_json::from_str(&index).map_err(|_| "只读快照笔记索引无效")?;
    if index.len() > AGENT_MAX_FILES {
        return Err("只读快照笔记数量过多".into());
    }
    let mut seen = std::collections::HashSet::new();
    let mut notes = Vec::new();
    for item in index {
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .ok_or("只读快照笔记缺少 ID")?;
        if !seen.insert(id.to_owned()) {
            return Err("只读快照笔记 ID 重复".into());
        }
        let file = item
            .get("file")
            .and_then(Value::as_str)
            .ok_or("只读快照笔记缺少文件名")?;
        let relative = allowed_agent_path(file)?;
        if !relative.starts_with("notes") {
            return Err("只读快照笔记路径无效".into());
        }
        if let Some(markdown) = read_optional(&root.join(relative))? {
            notes.push(LegacyNote {
                id: id.to_owned(),
                markdown,
            });
        }
    }
    Ok(notes)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LegacySnapshot {
    app_version: String,
    access_controls_enabled: bool,
    notes: Vec<LegacyNote>,
}

#[tauri::command]
pub(crate) async fn shared_agent_legacy(
    app: tauri::AppHandle,
    check_legacy: bool,
) -> Result<LegacySnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = PUBLISH_LOCK.lock().map_err(|_| "只读快照暂时不可用")?;
        let data = data_dir(&app)?;
        let config = config(&data)?;
        let notes = match config.legacy_data_dir.filter(|_| check_legacy) {
            Some(path) => legacy_notes(&legacy_root(&data, &path)?)?,
            None => vec![],
        };
        Ok(LegacySnapshot {
            app_version: app.package_info().version.to_string(),
            access_controls_enabled: config.access_controls_enabled,
            notes,
        })
    })
    .await
    .map_err(|_| "无法读取只读快照")?
}

fn private_dir(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)
}

fn remove_dir(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => fs::remove_dir_all(path),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid snapshot staging directory",
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

fn publish(root: &Path, files: Vec<AgentFileInput>) -> Result<(), String> {
    verify_root(root)?;
    let name = root
        .file_name()
        .ok_or("只读快照目录无效")?
        .to_string_lossy();
    let stage = root.with_file_name(format!(".{name}.lafei-stage"));
    let retired = root.with_file_name(format!(".{name}.lafei-retired"));
    verify_root(&stage)?;
    verify_root(&retired)?;
    remove_dir(&stage).map_err(message)?;
    remove_dir(&retired).map_err(message)?;
    private_dir(&stage).map_err(message)?;
    let result = (|| {
        if files.len() > AGENT_MAX_FILES {
            return Err("只读快照文件数量过多".into());
        }
        let mut written = std::collections::HashSet::new();
        for file in files {
            let path = allowed_agent_path(&file.path)?;
            if file.contents.len() > AGENT_MAX_FILE_BYTES || !written.insert(path.clone()) {
                return Err("只读快照包含过大或重复的文件".into());
            }
            if file.path == "tasks.jsonl" && !file.contents.is_empty() {
                return Err("只读快照不能包含任务".into());
            }
            if file.path == "manifest.json" {
                let manifest: Value =
                    serde_json::from_str(&file.contents).map_err(|_| "只读快照清单无效")?;
                if manifest.get("scope").and_then(Value::as_str) != Some(SCOPE)
                    || manifest.pointer("/writer/enabled").and_then(Value::as_bool) != Some(false)
                {
                    return Err("只读快照的访问范围无效".into());
                }
            }
            let target = stage.join(path);
            fs::create_dir_all(target.parent().ok_or("只读快照文件路径无效")?).map_err(message)?;
            fs::write(target, file.contents).map_err(message)?;
        }
        for required in [
            "manifest.json",
            "notes.index.json",
            "tags.json",
            "tasks.jsonl",
            "AGENTS.md",
        ] {
            if !written.contains(Path::new(required)) {
                return Err("只读快照缺少必要文件".into());
            }
        }
        if root.is_dir() {
            fs::rename(root, &retired).map_err(message)?;
        }
        // If replacement fails after withdrawal, readers see no snapshot. A retry
        // rebuilds from IndexedDB instead of restoring the retired snapshot.
        fs::rename(&stage, root).map_err(message)?;
        remove_dir(&retired).map_err(message)
    })();
    if result.is_err() {
        let _ = remove_dir(&stage);
    }
    result
}

#[tauri::command]
pub(crate) async fn write_shared_agent_snapshot(
    app: tauri::AppHandle,
    files: Vec<AgentFileInput>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = PUBLISH_LOCK.lock().map_err(|_| "只读快照暂时不可用")?;
        publish(&data_dir(&app)?.join("agent-shared"), files)
    })
    .await
    .map_err(|_| "无法写入只读快照")?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(note: bool) -> Vec<AgentFileInput> {
        let mut values = vec![
            (
                "manifest.json",
                r#"{"scope":"shared-notes","writer":{"enabled":false}}"#,
            ),
            ("tasks.jsonl", ""),
            (
                "notes.index.json",
                if note {
                    r#"[{"id":"one","file":"notes/one.md"}]"#
                } else {
                    "[]"
                },
            ),
            (
                "tags.json",
                if note { r#"[{"tag":"sample"}]"# } else { "[]" },
            ),
            ("AGENTS.md", "Shared notes"),
        ];
        if note {
            values.push(("notes/one.md", "sample note"));
        }
        values
            .into_iter()
            .map(|(path, contents)| AgentFileInput {
                path: path.into(),
                contents: contents.into(),
            })
            .collect()
    }

    #[test]
    fn shared_publication_replaces_all_derivatives_and_recovers_after_failure() {
        let base = std::env::temp_dir().join(format!(
            "lafei-share-test-{}-{}",
            std::process::id(),
            super::super::now_ms()
        ));
        fs::create_dir(&base).unwrap();
        let root = base.join("shared");
        publish(&root, snapshot(true)).unwrap();
        assert!(root.join("notes/one.md").exists());
        let mut invalid = snapshot(false);
        invalid.push(AgentFileInput {
            path: "tasks.jsonl".into(),
            contents: "private task".into(),
        });
        assert!(publish(&root, invalid).is_err());
        publish(&root, snapshot(false)).unwrap();
        assert!(!root.join("notes/one.md").exists());
        assert_eq!(
            fs::read_to_string(root.join("notes.index.json")).unwrap(),
            "[]"
        );
        assert_eq!(fs::read_to_string(root.join("tags.json")).unwrap(), "[]");
        assert_eq!(fs::read_dir(&base).unwrap().count(), 1);
        fs::remove_dir_all(base).unwrap();
    }
}
