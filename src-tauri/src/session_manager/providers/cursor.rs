//! Cursor（IDE 的 Agent 与 cursor-agent CLI）把对话写在
//! `~/.cursor/projects/<编码后的工作区路径>/agent-transcripts/<id>/<id>.jsonl`。
//! 记录里没有时间戳，时间取文件的创建 / 修改时间；工作区路径的 `/`、空格、`.` 都被编码成了 `-`，
//! 只能对照文件系统还原。
use super::blocks::{assign_turn_ids, tool_call_block, ToolSource};
use super::utils::{truncate_summary, FileParseCache, ScanStatus, TITLE_MAX_CHARS};
use crate::session_manager::model::SessionBlock;
use crate::session_manager::{SessionMessage, SessionMeta};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{self, BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

static PARSE_CACHE: LazyLock<FileParseCache> = LazyLock::new(FileParseCache::new);
static PROJECT_DIRS: LazyLock<Mutex<HashMap<String, Option<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn projects_root() -> PathBuf {
    crate::config::get_home_dir().join(".cursor").join("projects")
}

pub fn session_roots() -> Vec<PathBuf> {
    vec![projects_root()]
}

pub fn scan_sessions() -> Vec<SessionMeta> {
    scan_sessions_with_status(&mut ScanStatus::default())
}

pub(crate) fn scan_sessions_with_status(status: &mut ScanStatus) -> Vec<SessionMeta> {
    let root = projects_root();
    let mut files = Vec::new();
    for project in status.entries(&root) {
        let transcripts = project.path().join("agent-transcripts");
        for entry in status.entries(&transcripts) {
            let path = entry.path();
            if path.extension().is_some_and(|ext| ext == "jsonl") {
                files.push(path);
                continue;
            }
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                let nested = path.join(format!("{name}.jsonl"));
                if nested.is_file() {
                    files.push(nested);
                }
            }
        }
    }
    PARSE_CACHE.scan_with_status(files, parse_session, status)
}

fn parse_session(path: &Path) -> io::Result<Option<SessionMeta>> {
    let session_id = match path.file_stem().and_then(|s| s.to_str()) {
        Some(id) => id.to_string(),
        None => return Ok(None),
    };
    let Some(project_key) = path
        .ancestors()
        .find(|p| p.file_name().is_some_and(|n| n == "agent-transcripts"))
        .and_then(Path::parent)
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
    else {
        return Ok(None);
    };

    let meta = std::fs::metadata(path)?;
    let file = std::fs::File::open(path)?;
    let mut title = None;
    let mut has_message = false;
    for line in BufReader::new(file).lines().take(200) {
        let line = line?;
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if value.get("role").is_none() {
            continue;
        }
        has_message = true;
        if value["role"] == "user" {
            let text = user_text(&value["message"]["content"]);
            if !text.is_empty() {
                title = Some(truncate_summary(&text, TITLE_MAX_CHARS));
                break;
            }
        }
    }
    if !has_message {
        return Ok(None);
    }

    let to_ms = |time: io::Result<SystemTime>| {
        time.ok()
            .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
    };
    let last_active_at = to_ms(meta.modified());
    let resume_command = session_id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-')
        .then(|| format!("cursor-agent --resume {session_id}"));

    Ok(Some(SessionMeta {
        provider_id: "cursor".into(),
        title,
        summary: None,
        project_dir: resolve_project_dir(project_key),
        created_at: to_ms(meta.created()).or(last_active_at),
        last_active_at,
        source_path: Some(path.to_string_lossy().into_owned()),
        resume_command,
        session_id,
    }))
}

/// 用户消息外面包着 `<user_query>`，前后可能还有 `<attached_files>` 等上下文块。
fn user_text(content: &Value) -> String {
    let raw = super::utils::extract_text(content);
    if let (Some(start), Some(end)) = (raw.find("<user_query>"), raw.rfind("</user_query>")) {
        let inner = &raw[start + "<user_query>".len()..];
        if end > start {
            return raw[start + "<user_query>".len()..end].trim().to_string();
        }
        return inner.trim().to_string();
    }
    raw.trim().to_string()
}

/// `Users-alice-My-Project` → `/Users/alice/My Project`：
/// 逐段尝试把若干个 `-` 片段拼成一个目录名（连接符依次试 `-`、空格、`_`、`.`），
/// 存在才往下走；还原不出来时退回到把 `-` 全部当成 `/`。
fn resolve_project_dir(key: &str) -> Option<String> {
    if let Some(hit) = PROJECT_DIRS.lock().ok()?.get(key) {
        return hit.clone();
    }
    let parts: Vec<&str> = key.split('-').collect();
    let resolved = decode(Path::new(root_prefix()), &parts)
        .map(|p| p.to_string_lossy().into_owned())
        .or_else(|| {
            let naive = format!("{}{}", root_prefix(), key.replace('-', "/"));
            (key != "empty-window").then_some(naive)
        });
    if let Ok(mut map) = PROJECT_DIRS.lock() {
        map.insert(key.to_string(), resolved.clone());
    }
    resolved
}

#[cfg(not(windows))]
fn root_prefix() -> &'static str {
    "/"
}

#[cfg(windows)]
fn root_prefix() -> &'static str {
    ""
}

fn decode(base: &Path, parts: &[&str]) -> Option<PathBuf> {
    if parts.is_empty() {
        return Some(base.to_path_buf());
    }
    #[cfg(windows)]
    if base.as_os_str().is_empty() {
        let drive = format!("{}:\\", parts[0]);
        return decode(Path::new(&drive), &parts[1..]);
    }
    for take in (1..=parts.len()).rev() {
        let group = &parts[..take];
        let mut names: Vec<String> = ["-", " ", "_", "."]
            .iter()
            .map(|sep| group.join(sep))
            .collect();
        // `--cursor` 这类空片段来自以 `.` 开头的目录名
        if group.len() > 1 && group[0].is_empty() {
            names.push(format!(".{}", group[1..].join("-")));
        }
        names.dedup();
        for name in names {
            if name.is_empty() {
                continue;
            }
            let candidate = base.join(&name);
            if candidate.is_dir() {
                if let Some(found) = decode(&candidate, &parts[take..]) {
                    return Some(found);
                }
            }
        }
    }
    None
}

pub fn load_messages(path: &Path) -> Result<Vec<SessionMessage>, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut messages = Vec::new();
    for (line_no, line) in BufReader::new(file).lines().enumerate() {
        let line = line.map_err(|e| e.to_string())?;
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(role) = value.get("role").and_then(Value::as_str) else {
            continue;
        };
        let content = &value["message"]["content"];
        let mut blocks = Vec::new();
        if role == "user" {
            let text = user_text(content);
            if !text.is_empty() {
                blocks.push(SessionBlock::text(text));
            }
        } else if let Some(items) = content.as_array() {
            for (index, item) in items.iter().enumerate() {
                match item.get("type").and_then(Value::as_str) {
                    Some("text") => {
                        let text = item["text"].as_str().unwrap_or_default();
                        let text = text.replace("[REDACTED]", "");
                        if !text.trim().is_empty() {
                            blocks.push(SessionBlock::text(text.trim().to_string()));
                        }
                    }
                    Some("tool_use") => {
                        let name = item["name"].as_str().unwrap_or("tool");
                        blocks.push(tool_call_block(
                            ToolSource::Generic,
                            format!("{line_no}-{index}"),
                            name,
                            &item["input"],
                            || None,
                        ));
                    }
                    _ => {}
                }
            }
        }
        let message = SessionMessage::from_blocks(role.to_string(), None, blocks);
        if !message.is_empty() {
            messages.push(message);
        }
    }
    assign_turn_ids(&mut messages);
    Ok(messages)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_query_is_unwrapped() {
        let content = serde_json::json!([{
            "type": "text",
            "text": "<attached_files>x</attached_files>\n<user_query>\n修一下\n</user_query>"
        }]);
        assert_eq!(user_text(&content), "修一下");
    }

    #[test]
    fn decodes_paths_with_spaces() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("alice/Agent Sessions/sub-dir")).unwrap();
        let found = decode(root.path(), &["alice", "Agent", "Sessions", "sub", "dir"]).unwrap();
        assert_eq!(found, root.path().join("alice/Agent Sessions/sub-dir"));
    }
}
