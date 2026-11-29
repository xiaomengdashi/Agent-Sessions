//! Cline CLI / Desktop sessions: `<data>/sessions/<id>/<id>.json` is the session
//! manifest (`session_id`, `cwd`, `started_at`, `ended_at`, `prompt`,
//! `metadata.title`, `messages_path`, ...) and `<id>.messages.json` holds
//! `{ messages: [{ id, role, content, modelInfo, metrics }] }` with Anthropic-style
//! content blocks (`text`, `thinking`, `tool_use`, `tool_result`, `image`).
//! Subagent transcripts share the root session's directory under other file stems.
//! `<data>` is `$CLINE_DATA_DIR`, else `~/.cline/data`; `$CLINE_SESSION_DATA_DIR`
//! overrides the sessions directory itself.
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::config::get_home_dir;
use crate::session_manager::model::{MessageMeta, SessionBlock, ToolStatus};
use crate::session_manager::{SessionMessage, SessionMeta};

use super::blocks::{
    assign_turn_ids, thinking_block, tool_call_block, tool_result_block, ToolSource,
};
use super::utils::{parse_timestamp_to_ms, truncate_summary, TITLE_MAX_CHARS};

const PROVIDER_ID: &str = "cline";

fn env_dir(key: &str) -> Option<PathBuf> {
    std::env::var(key)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

/// Cline creates `<data>/sessions` only with its first session, so installs are
/// detected by the data directory itself.
pub(crate) fn data_dir() -> PathBuf {
    env_dir("CLINE_DATA_DIR").unwrap_or_else(|| get_home_dir().join(".cline").join("data"))
}

pub(crate) fn sessions_dir() -> PathBuf {
    env_dir("CLINE_SESSION_DATA_DIR").unwrap_or_else(|| data_dir().join("sessions"))
}

pub(crate) fn session_roots() -> Vec<PathBuf> {
    vec![sessions_dir()]
}

pub fn scan_sessions() -> Vec<SessionMeta> {
    scan(&sessions_dir())
}

fn scan(root: &Path) -> Vec<SessionMeta> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().trim().to_string();
            parse_session(&entry.path().join(format!("{name}.json")))
        })
        .collect()
}

fn str_field<'v>(value: &'v Value, key: &str) -> Option<&'v str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn parse_session(manifest_path: &Path) -> Option<SessionMeta> {
    let manifest: Value = serde_json::from_slice(&fs::read(manifest_path).ok()?).ok()?;
    let session_id = str_field(&manifest, "session_id")?.to_string();
    let dir = manifest_path.parent()?;
    let messages_path = str_field(&manifest, "messages_path")
        .map(PathBuf::from)
        .filter(|path| path.is_file())
        .unwrap_or_else(|| dir.join(format!("{session_id}.messages.json")));

    let prompt = str_field(&manifest, "prompt")
        .map(str::to_string)
        .or_else(|| first_user_text(&messages_path));
    let title = manifest
        .pointer("/metadata/title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .map(str::to_string)
        .or_else(|| {
            prompt
                .as_deref()
                .map(|text| text.lines().next().unwrap_or_default().to_string())
        });

    let created_at = manifest.get("started_at").and_then(parse_timestamp_to_ms);
    let modified = fs::metadata(&messages_path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_millis() as i64);
    let last_active_at = modified
        .or_else(|| manifest.get("ended_at").and_then(parse_timestamp_to_ms))
        .or(created_at);
    let project_dir = str_field(&manifest, "cwd")
        .or_else(|| str_field(&manifest, "workspace_root"))
        .map(str::to_string);
    let source = if messages_path.is_file() {
        messages_path
    } else {
        manifest_path.to_path_buf()
    };

    Some(SessionMeta {
        provider_id: PROVIDER_ID.to_string(),
        resume_command: resume_command(&session_id),
        session_id,
        title: title.map(|title| truncate_summary(&title, TITLE_MAX_CHARS)),
        summary: prompt.map(|text| truncate_summary(&text, 200)),
        project_dir,
        created_at,
        last_active_at,
        source_path: Some(source.to_string_lossy().into_owned()),
    })
}

fn resume_command(id: &str) -> Option<String> {
    let safe = !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    safe.then(|| format!("cline --id {id}"))
}

fn read_messages(path: &Path) -> Result<Vec<Value>, String> {
    let bytes = fs::read(path).map_err(|e| format!("Failed to open session file: {e}"))?;
    let mut root: Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("Failed to parse session file: {e}"))?;
    match root.get_mut("messages").map(Value::take) {
        Some(Value::Array(messages)) => Ok(messages),
        _ => Ok(Vec::new()),
    }
}

fn first_user_text(path: &Path) -> Option<String> {
    read_messages(path).ok()?.iter().find_map(|message| {
        (message.get("role").and_then(Value::as_str) == Some("user"))
            .then(|| content_text(message.get("content")?))
            .flatten()
    })
}

/// Plain text of a message: a bare string or the `text` blocks joined.
fn content_text(content: &Value) -> Option<String> {
    let text = match content {
        Value::String(text) => text.clone(),
        Value::Array(items) => items
            .iter()
            .filter(|item| item.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|item| item.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => return None,
    };
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

fn tool_result_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| match item {
                Value::String(text) => Some(text.clone()),
                _ => item.get("text").and_then(Value::as_str).map(str::to_string),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    }
}

fn usage_meta(message: &Value) -> Option<MessageMeta> {
    let metrics = message.get("metrics");
    let count = |key: &str| {
        metrics
            .and_then(|m| m.get(key))
            .and_then(Value::as_u64)
            .filter(|n| *n > 0)
    };
    let meta = MessageMeta {
        model: message
            .pointer("/modelInfo/id")
            .and_then(Value::as_str)
            .map(str::to_string),
        input_tokens: count("inputTokens"),
        output_tokens: count("outputTokens"),
        cache_read_tokens: count("cacheReadTokens"),
        cache_write_tokens: count("cacheWriteTokens"),
        ..MessageMeta::default()
    };
    (meta != MessageMeta::default()).then_some(meta)
}

pub fn load_messages(path: &Path) -> Result<Vec<SessionMessage>, String> {
    let mut messages = Vec::new();
    for record in read_messages(path)? {
        let role = record.get("role").and_then(Value::as_str).unwrap_or("");
        if !matches!(role, "user" | "assistant") {
            continue;
        }
        if record.pointer("/metadata/displayOnly").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let ts = record.get("ts").and_then(parse_timestamp_to_ms);
        let id = record.get("id").and_then(Value::as_str).map(str::to_string);

        let mut blocks = Vec::new();
        let mut results = Vec::new();
        match record.get("content") {
            Some(Value::String(text)) if !text.trim().is_empty() => {
                blocks.push(SessionBlock::text(text.clone()));
            }
            Some(Value::Array(items)) => {
                for item in items {
                    match item.get("type").and_then(Value::as_str) {
                        Some("text") => {
                            if let Some(text) = item.get("text").and_then(Value::as_str) {
                                if !text.trim().is_empty() {
                                    blocks.push(SessionBlock::text(text.to_string()));
                                }
                            }
                        }
                        Some("thinking") => {
                            let text = item.get("thinking").and_then(Value::as_str).unwrap_or("");
                            if !text.trim().is_empty() {
                                blocks.push(thinking_block(text, None, None, || None));
                            }
                        }
                        Some("tool_use") => {
                            let name = item.get("name").and_then(Value::as_str).unwrap_or("tool");
                            let call_id = item.get("id").and_then(Value::as_str).unwrap_or("");
                            let input = item.get("input").cloned().unwrap_or(Value::Null);
                            blocks.push(tool_call_block(
                                ToolSource::Generic,
                                call_id,
                                name,
                                &input,
                                || None,
                            ));
                        }
                        Some("tool_result") => {
                            let call_id =
                                item.get("tool_use_id").and_then(Value::as_str).unwrap_or("");
                            let status = if item.get("is_error").and_then(Value::as_bool)
                                == Some(true)
                            {
                                ToolStatus::Error
                            } else {
                                ToolStatus::Success
                            };
                            let text = tool_result_text(item.get("content"));
                            results.push(tool_result_block(call_id, status, &text, || None));
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }

        if !results.is_empty() {
            let mut message = SessionMessage::from_blocks("tool", ts, results);
            message.id = id.clone();
            messages.push(message);
        }
        let meta = (role == "assistant").then(|| usage_meta(&record)).flatten();
        if blocks.is_empty() && meta.is_none() {
            continue;
        }
        let mut message = SessionMessage::from_blocks(role, ts, blocks);
        message.id = id;
        message.meta = meta;
        messages.push(message);
    }
    assign_turn_ids(&mut messages);
    Ok(messages)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MANIFEST: &str = r#"{"version":1,"session_id":"sess_1","source":"cli","pid":1,"started_at":"2026-11-28T09:00:00.000Z","ended_at":"2026-11-28T09:05:00.000Z","status":"completed","interactive":true,"provider":"cline","model":"claude-sonnet","cwd":"/work/demo","workspace_root":"/work/demo","enable_tools":true,"enable_spawn":false,"enable_teams":false,"prompt":"列出 txt 文件\n第二行","metadata":{"title":"列出文本文件"}}"#;

    const MESSAGES: &str = r#"{"version":1,"updated_at":"2026-11-28T09:05:00.000Z","sessionId":"sess_1","messages":[
{"id":"m1","role":"user","content":[{"type":"text","text":"列出 txt 文件"}]},
{"id":"m2","role":"assistant","content":[{"type":"thinking","thinking":"用 ls"},{"type":"tool_use","id":"call_1","name":"run_commands","input":{"commands":["ls *.txt"]}}],"modelInfo":{"id":"claude-sonnet","provider":"cline"},"metrics":{"inputTokens":120,"outputTokens":30}},
{"id":"m3","role":"user","content":[{"type":"tool_result","tool_use_id":"call_1","content":[{"type":"text","text":"a.txt"}]}]},
{"id":"m4","role":"assistant","content":"找到 a.txt"}
]}"#;

    fn write_session(root: &Path) {
        let dir = root.join("sess_1");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("sess_1.json"), MANIFEST).unwrap();
        fs::write(dir.join("sess_1.messages.json"), MESSAGES).unwrap();
        fs::write(dir.join("sub-agent-1.messages.json"), MESSAGES).unwrap();
    }

    #[test]
    fn cline_scan_reads_manifest() {
        let temp = tempfile::tempdir().unwrap();
        write_session(temp.path());
        fs::create_dir_all(temp.path().join("broken")).unwrap();

        let sessions = scan(temp.path());
        assert_eq!(sessions.len(), 1);
        let meta = &sessions[0];
        assert_eq!(meta.provider_id, "cline");
        assert_eq!(meta.session_id, "sess_1");
        assert_eq!(meta.title.as_deref(), Some("列出文本文件"));
        assert_eq!(meta.project_dir.as_deref(), Some("/work/demo"));
        assert_eq!(meta.resume_command.as_deref(), Some("cline --id sess_1"));
        assert!(meta
            .source_path
            .as_deref()
            .unwrap()
            .ends_with("sess_1.messages.json"));
    }

    #[test]
    fn cline_messages_pair_tools_and_usage() {
        let temp = tempfile::tempdir().unwrap();
        write_session(temp.path());
        let messages = load_messages(&temp.path().join("sess_1/sess_1.messages.json")).unwrap();
        let roles: Vec<&str> = messages.iter().map(|m| m.role.as_str()).collect();
        assert_eq!(roles, ["user", "assistant", "tool", "assistant"]);
        assert_eq!(messages[1].blocks.len(), 2);
        let meta = messages[1].meta.as_ref().unwrap();
        assert_eq!(meta.model.as_deref(), Some("claude-sonnet"));
        assert_eq!(meta.input_tokens, Some(120));
        assert!(matches!(
            messages[2].blocks[0],
            SessionBlock::ToolResult { status: ToolStatus::Success, .. }
        ));
    }
}
