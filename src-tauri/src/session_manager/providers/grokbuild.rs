use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::Value;

use crate::session_manager::model::{MessageMeta, SessionBlock, ToolStatus};
use crate::session_manager::{SessionMessage, SessionMeta};

use super::blocks::{assign_turn_ids, openai_tool_calls, tool_result_block};
use super::utils::{
    extract_text, for_each_jsonl_value, parse_timestamp_to_ms, truncate_summary, ScanStatus,
    TITLE_MAX_CHARS,
};

#[derive(Debug, Deserialize)]
struct GrokSessionInfo {
    id: String,
    #[serde(default)]
    cwd: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GrokSessionSummary {
    info: GrokSessionInfo,
    #[serde(default)]
    session_summary: Option<String>,
    #[serde(default)]
    generated_title: Option<String>,
    #[serde(default)]
    created_at: Option<Value>,
    #[serde(default)]
    updated_at: Option<Value>,
    #[serde(default)]
    last_active_at: Option<Value>,
    /// `headless` 是 Grok 自己跑的计划任务，`grok sessions list` 不列出，也删不掉
    #[serde(default)]
    session_kind: Option<String>,
}

pub fn session_roots() -> Vec<PathBuf> {
    let config_dir = crate::grok_config::get_grok_config_dir();
    vec![
        config_dir.join("sessions"),
        config_dir.join("archived_sessions"),
    ]
}

pub fn scan_sessions() -> Vec<SessionMeta> {
    scan_sessions_with_status(&mut ScanStatus::default())
}

pub(crate) fn scan_sessions_with_status(status: &mut ScanStatus) -> Vec<SessionMeta> {
    let mut summaries = Vec::new();
    for root in session_roots() {
        collect_summary_files_with_status(&root, &mut summaries, status);
    }
    summaries
        .into_iter()
        .filter_map(|path| parse_summary_with_status(&path, status))
        .collect()
}

/// `chat_history.jsonl`：`type ∈ {system, user, assistant, tool}`。
///
/// 会话的 sourcePath 是同目录的 `summary.json`；大内容的 Jsonl 引用指向 chat_history.jsonl
/// 的行（`content::resolve_content_ref` 对 grokbuild 固定改读该文件）。`tool` 记录的配对字段与
/// assistant 的 `tool_calls` 都是按 OpenAI 形状推断（待核实），缺失时 `callId` 为空串。
pub fn load_messages(path: &Path) -> Result<Vec<SessionMessage>, String> {
    let session_dir = path
        .parent()
        .ok_or_else(|| format!("Invalid Grok Build session path: {}", path.display()))?;
    let chat_path = session_dir.join("chat_history.jsonl");
    // headless 会话和刚建好还没说话的会话没有这个文件，打开时应是空对话
    if !chat_path.is_file() {
        return Ok(Vec::new());
    }
    let mut messages = Vec::new();

    for_each_jsonl_value(&chat_path, |span, value| {
        let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
        let role = match kind {
            "system" | "user" | "assistant" => kind,
            // 工具结果的类型是 tool_result；早期记录里写的是 tool，两种都认
            "tool" | "tool_result" => "tool",
            // reasoning 是加密的内部状态，backend_tool_call 是后端自己发起的调用，
            // 都不在 Grok 自己的历史视图里
            _ => return Ok(()),
        };
        let text = value.get("content").map(extract_text).unwrap_or_default();
        let blocks = match role {
            "tool" => vec![tool_result_block(
                value
                    .get("tool_call_id")
                    .or_else(|| value.get("call_id"))
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
                ToolStatus::Unknown,
                &text,
                || Some(span.content_ref("/content")),
            )],
            "assistant" => {
                let mut blocks = Vec::new();
                if !text.trim().is_empty() {
                    blocks.push(SessionBlock::text(text));
                }
                blocks.extend(openai_tool_calls(value.get("tool_calls"), |pointer| {
                    Some(span.content_ref(format!("/tool_calls{pointer}")))
                }));
                blocks
            }
            _ if text.trim().is_empty() => Vec::new(),
            _ => vec![SessionBlock::text(text)],
        };
        let ts = value
            .get("timestamp")
            .or_else(|| value.get("ts"))
            .and_then(parse_timestamp_to_ms);
        let mut message = SessionMessage::from_blocks(role, ts, blocks);
        if message.is_empty() {
            return Ok(());
        }
        // system prompt 属于注入内容，默认隐藏
        message.injected = role == "system";
        messages.push(message);
        Ok(())
    })?;

    assign_turn_ids(&mut messages);
    Ok(messages)
}

pub fn delete_session(root: &Path, path: &Path, session_id: &str) -> Result<bool, String> {
    if !path.starts_with(root) {
        return Err(format!(
            "Grok Build session source is outside the session root: {}",
            path.display()
        ));
    }
    if path.file_name().and_then(|name| name.to_str()) != Some("summary.json") {
        return Err(format!(
            "Unexpected Grok Build session source: {}",
            path.display()
        ));
    }
    let summary = read_summary(path)?;
    if summary.info.id != session_id {
        return Err(format!(
            "Grok Build session ID mismatch: expected {session_id}, found {}",
            summary.info.id
        ));
    }
    let session_dir = path
        .parent()
        .ok_or_else(|| format!("Invalid Grok Build session path: {}", path.display()))?;
    if session_dir == root || !session_dir.starts_with(root) {
        return Err(format!(
            "Refusing to delete Grok Build session directory outside its root: {}",
            session_dir.display()
        ));
    }
    if session_dir.file_name().and_then(|name| name.to_str()) != Some(session_id) {
        return Err(format!(
            "Grok Build session directory does not match session ID: {}",
            session_dir.display()
        ));
    }
    std::fs::remove_dir_all(session_dir).map_err(|e| {
        format!(
            "Failed to delete Grok Build session directory {}: {e}",
            session_dir.display()
        )
    })?;
    Ok(true)
}

/// 用量不在 chat_history 里：读同目录 `updates.jsonl` 的 `turn_completed` 事件（每轮一条），
/// 老版本没有这些事件时退回 `usage.json` 的 `turns`。按模型拆开，每条返回一个只带 meta 的 assistant 消息。
///
/// `inputTokens` 含缓存命中（同 OpenAI 口径）；`costUsdTicks` 的单位是 10⁻¹⁰ 美元。
pub fn load_usage(path: &Path) -> Result<Vec<SessionMessage>, String> {
    let dir = path
        .parent()
        .ok_or_else(|| format!("Invalid Grok Build session path: {}", path.display()))?;
    let mut messages = Vec::new();
    let updates = dir.join("updates.jsonl");
    if updates.is_file() {
        for_each_jsonl_value(&updates, |_, value| {
            let update = &value["params"]["update"];
            if update["sessionUpdate"].as_str() != Some("turn_completed") {
                return Ok(());
            }
            let ts = value
                .pointer("/params/_meta/agentTimestampMs")
                .or_else(|| value.get("timestamp"))
                .and_then(parse_timestamp_to_ms);
            push_turn_usage(&mut messages, &update["usage"], ts);
            Ok(())
        })?;
    }
    if messages.is_empty() {
        if let Ok(text) = std::fs::read_to_string(dir.join("usage.json")) {
            let usage: Value = serde_json::from_str(&text).unwrap_or_default();
            for turn in usage["turns"].as_array().into_iter().flatten() {
                let ts = turn.get("endedAt").and_then(parse_timestamp_to_ms);
                push_turn_usage(&mut messages, turn, ts);
            }
        }
    }
    Ok(messages)
}

fn push_turn_usage(messages: &mut Vec<SessionMessage>, usage: &Value, ts: Option<i64>) {
    let per_model: Vec<(Option<&str>, &Value)> = match usage["modelUsage"].as_object() {
        Some(models) if !models.is_empty() => models
            .iter()
            .map(|(model, u)| (Some(model.as_str()), u))
            .collect(),
        _ if usage.is_object() => vec![(usage["primaryModelId"].as_str(), usage)],
        _ => Vec::new(),
    };
    for (model, u) in per_model {
        let count = |key: &str| u[key].as_u64().filter(|n| *n > 0);
        let meta = MessageMeta {
            model: model.map(str::to_string),
            input_tokens: count("inputTokens"),
            output_tokens: count("outputTokens"),
            cache_read_tokens: count("cachedReadTokens"),
            cache_write_tokens: count("cacheCreationTokens"),
            reasoning_tokens: count("reasoningTokens"),
            cost_usd: u["costUsdTicks"]
                .as_f64()
                .filter(|ticks| *ticks > 0.0)
                .map(|ticks| ticks / 1e10),
            ..MessageMeta::default()
        };
        messages.push(SessionMessage {
            role: "assistant".into(),
            ts,
            meta: Some(meta),
            ..SessionMessage::default()
        });
    }
}

#[cfg(test)]
fn collect_summary_files(root: &Path, files: &mut Vec<PathBuf>) {
    collect_summary_files_with_status(root, files, &mut ScanStatus::default());
}

fn collect_summary_files_with_status(
    root: &Path,
    files: &mut Vec<PathBuf>,
    status: &mut ScanStatus,
) {
    for entry in status.entries(root) {
        let path = entry.path();
        if status.is_dir(&path) {
            collect_summary_files_with_status(&path, files, status);
        } else if path.file_name().and_then(|name| name.to_str()) == Some("summary.json") {
            files.push(path);
        }
    }
}

fn read_summary(path: &Path) -> Result<GrokSessionSummary, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read Grok Build session summary: {e}"))?;
    serde_json::from_str(&text)
        .map_err(|e| format!("Failed to parse Grok Build session summary: {e}"))
}

#[cfg(test)]
fn parse_summary(path: &Path) -> Option<SessionMeta> {
    parse_summary_with_status(path, &mut ScanStatus::default())
}

fn parse_summary_with_status(path: &Path, status: &mut ScanStatus) -> Option<SessionMeta> {
    let text = status.record(std::fs::read_to_string(path))?;
    let summary: GrokSessionSummary = serde_json::from_str(&text).ok()?;
    // headless 会话没有对话，Grok 自己的会话列表排除它们。
    // 删不掉（Grok 的删除只作用于它列出的会话），刷新后会一直留在列表里。
    if summary.session_kind.as_deref() == Some("headless") {
        return None;
    }
    let session_id = summary.info.id;
    let title = summary
        .generated_title
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            summary
                .session_summary
                .as_deref()
                .filter(|value| !value.trim().is_empty())
        })
        .map(|value| truncate_summary(value, TITLE_MAX_CHARS));
    let session_summary = summary
        .session_summary
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .map(|value| truncate_summary(value, 160));
    let created_at = summary.created_at.as_ref().and_then(parse_timestamp_to_ms);
    let last_active_at = summary
        .last_active_at
        .as_ref()
        .or(summary.updated_at.as_ref())
        .and_then(parse_timestamp_to_ms);

    Some(SessionMeta {
        provider_id: "grokbuild".to_string(),
        session_id: session_id.clone(),
        title,
        summary: session_summary,
        project_dir: summary.info.cwd,
        created_at,
        last_active_at,
        source_path: Some(path.to_string_lossy().to_string()),
        resume_command: Some(format!("grok --resume {session_id}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn scans_native_grokbuild_session_layout() {
        let temp = tempdir().expect("tempdir");
        let sessions_dir = temp.path().join("sessions");
        let session_id = "019f6af2-18b0-7673-958e-d25be650e172";
        let session_dir = sessions_dir.join("encoded-project").join(session_id);
        std::fs::create_dir_all(&session_dir).expect("create session dir");
        std::fs::write(
            session_dir.join("summary.json"),
            format!(
                r#"{{"info":{{"id":"{session_id}","cwd":"C:/work"}},"session_summary":"hello grok","generated_title":"Grok session","created_at":"2026-07-16T12:00:00Z","last_active_at":"2026-07-16T12:00:01Z"}}"#
            ),
        )
        .expect("write summary");
        let mut files = Vec::new();
        collect_summary_files(&sessions_dir, &mut files);
        let sessions = files
            .iter()
            .filter_map(|path| parse_summary(path))
            .collect::<Vec<_>>();

        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].provider_id, "grokbuild");
        assert_eq!(sessions[0].session_id, session_id);
        assert_eq!(sessions[0].title.as_deref(), Some("Grok session"));
        let expected_resume = format!("grok --resume {session_id}");
        assert_eq!(
            sessions[0].resume_command.as_deref(),
            Some(expected_resume.as_str())
        );
    }

    #[test]
    fn loads_native_grokbuild_chat_history() {
        let temp = tempdir().expect("tempdir");
        let summary_path = temp.path().join("summary.json");
        std::fs::write(&summary_path, "{}").expect("write summary placeholder");
        std::fs::write(
            temp.path().join("chat_history.jsonl"),
            concat!(
                "{\"type\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"hello\"}]}\n",
                "{\"type\":\"reasoning\",\"summary\":[{\"type\":\"summary_text\",\"text\":\"private\"}]}\n",
                "{\"type\":\"assistant\",\"content\":\"Hi there\"}\n"
            ),
        )
        .expect("write chat history");

        let messages = load_messages(&summary_path).expect("load messages");
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[0].content, "hello");
        assert_eq!(messages[1].content, "Hi there");
    }

    #[test]
    fn delete_session_removes_only_the_matching_session_directory() {
        let temp = tempdir().expect("tempdir");
        let root = temp.path().join("sessions");
        let session_id = "session-to-delete";
        let session_dir = root.join("project").join(session_id);
        let sibling_dir = root.join("project").join("session-to-keep");
        std::fs::create_dir_all(&session_dir).expect("create session directory");
        std::fs::create_dir_all(&sibling_dir).expect("create sibling directory");
        let summary_path = session_dir.join("summary.json");
        std::fs::write(
            &summary_path,
            format!(r#"{{"info":{{"id":"{session_id}"}}}}"#),
        )
        .expect("write summary");
        std::fs::write(sibling_dir.join("keep.txt"), "keep").expect("write sibling file");

        let deleted = delete_session(&root, &summary_path, session_id).expect("delete session");

        assert!(deleted);
        assert!(!session_dir.exists());
        assert!(sibling_dir.exists());
    }

    #[test]
    fn delete_session_rejects_remove_dir_all_target_outside_root() {
        let temp = tempdir().expect("tempdir");
        let root = temp.path().join("sessions");
        let outside_dir = temp.path().join("outside").join("session-outside");
        std::fs::create_dir_all(&root).expect("create root");
        std::fs::create_dir_all(&outside_dir).expect("create outside directory");
        let summary_path = outside_dir.join("summary.json");
        std::fs::write(&summary_path, r#"{"info":{"id":"session-outside"}}"#)
            .expect("write summary");

        let error = delete_session(&root, &summary_path, "session-outside")
            .expect_err("outside path must be rejected");

        assert!(error.contains("outside the session root"));
        assert!(outside_dir.exists());
    }

    #[test]
    fn headless_sessions_are_not_listed() {
        let dir = tempdir().unwrap();
        let summary = dir.path().join("summary.json");
        std::fs::write(
            &summary,
            r#"{"info":{"id":"01a1b6c2"},"session_kind":"headless","num_chat_messages":0}"#,
        )
        .unwrap();
        assert!(parse_summary(&summary).is_none());

        std::fs::write(
            &summary,
            r#"{"info":{"id":"01a1d9f1"},"session_summary":"hi"}"#,
        )
        .unwrap();
        assert!(parse_summary(&summary).is_some());
    }

    #[test]
    fn missing_chat_history_is_an_empty_session() {
        let dir = tempdir().unwrap();
        let summary = dir.path().join("summary.json");
        std::fs::write(&summary, "{}").unwrap();
        assert!(load_messages(&summary).unwrap().is_empty());
    }

    #[test]
    fn grokbuild_tool_records_become_results() {
        let temp = tempdir().expect("tempdir");
        let summary_path = temp.path().join("summary.json");
        std::fs::write(&summary_path, "{}").expect("write summary placeholder");
        std::fs::write(
            temp.path().join("chat_history.jsonl"),
            concat!(
                "{\"type\":\"system\",\"content\":\"You are Grok.\"}\n",
                "{\"type\":\"user\",\"content\":\"clean journal\"}\n",
                "{\"type\":\"assistant\",\"content\":\"\",\"tool_calls\":[{\"id\":\"call_1\",\"type\":\"function\",\"function\":{\"name\":\"run_terminal_cmd\",\"arguments\":\"{\\\"command\\\":\\\"journalctl --vacuum-time=3d\\\"}\"}}]}\n",
                "{\"type\":\"tool_result\",\"tool_call_id\":\"call_1\",\"content\":\"Vacuuming done\"}\n",
                "{\"type\":\"tool_result\",\"content\":\"unpaired output\"}\n",
                "{\"type\":\"assistant\",\"content\":\"freed 2.1G\"}\n"
            ),
        )
        .expect("write chat history");

        let messages = load_messages(&summary_path).expect("load messages");
        assert_eq!(messages.len(), 6);
        assert!(messages[0].injected);
        assert_eq!(messages[0].turn_id.as_deref(), Some("t0"));
        assert_eq!(
            messages[2].content,
            "[Tool: run_terminal_cmd] journalctl --vacuum-time=3d"
        );
        let result = |i: usize| match &messages[i].blocks[0] {
            SessionBlock::ToolResult {
                call_id, status, ..
            } => (call_id.clone(), *status),
            other => panic!("{other:?}"),
        };
        assert_eq!(result(3), ("call_1".into(), ToolStatus::Unknown));
        assert_eq!(result(4), (String::new(), ToolStatus::Unknown));
        assert_eq!(messages[4].role, "tool");
        assert_eq!(messages[5].turn_id.as_deref(), Some("t1"));
    }

    #[test]
    fn load_messages_pairs_tool_results() {
        let dir = tempdir().unwrap();
        let summary = dir.path().join("summary.json");
        std::fs::write(&summary, "{}").unwrap();
        std::fs::write(
            dir.path().join("chat_history.jsonl"),
            r#"{"type":"user","content":[{"type":"text","text":"看一下这个文件"}]}
{"type":"reasoning","id":"r1","summary":[],"encrypted_content":"...","status":"done"}
{"type":"assistant","content":"我读一下。","tool_calls":[{"id":"call-1","name":"read_file","arguments":"{\"target_file\":\"a.txt\"}"}]}
{"type":"tool_result","tool_call_id":"call-1","content":"文件内容"}
{"type":"backend_tool_call","kind":{"tool_type":"web_search"}}
{"type":"assistant","content":"读完了。"}
"#,
        )
        .unwrap();

        let messages = load_messages(&summary).unwrap();
        let roles: Vec<_> = messages.iter().map(|m| m.role.as_str()).collect();
        assert_eq!(roles, ["user", "assistant", "tool", "assistant"]);
        let tool = &messages[2];
        assert_eq!(tool.blocks.len(), 1);
        assert!(format!("{:?}", tool.blocks[0]).contains("文件内容"));
    }

    #[test]
    fn load_usage_reads_turn_completed_per_model() {
        let dir = tempdir().unwrap();
        let summary = dir.path().join("summary.json");
        std::fs::write(&summary, "{}").unwrap();
        std::fs::write(
            dir.path().join("updates.jsonl"),
            r#"{"timestamp":1794657800,"params":{"update":{"sessionUpdate":"agent_message_chunk"}}}
{"timestamp":1794657838,"params":{"update":{"sessionUpdate":"turn_completed","usage":{"inputTokens":30,"modelUsage":{"grok-a":{"inputTokens":20,"outputTokens":5,"cachedReadTokens":10,"costUsdTicks":2500000000},"grok-b":{"inputTokens":10,"outputTokens":1}}}},"_meta":{"agentTimestampMs":1794657838032}}}
{"timestamp":1794657900,"params":{"update":{"sessionUpdate":"turn_completed"}}}
"#,
        )
        .unwrap();
        // updates.jsonl 有用量时不读 usage.json
        std::fs::write(
            dir.path().join("usage.json"),
            r#"{"turns":[{"inputTokens":999,"primaryModelId":"grok-a"}]}"#,
        )
        .unwrap();

        let messages = load_usage(&summary).unwrap();
        assert_eq!(messages.len(), 2);
        let a = messages[0].meta.as_ref().unwrap();
        assert_eq!(a.model.as_deref(), Some("grok-a"));
        assert_eq!(
            (a.input_tokens, a.output_tokens, a.cache_read_tokens),
            (Some(20), Some(5), Some(10))
        );
        assert_eq!(a.cost_usd, Some(0.25));
        assert_eq!(messages[0].ts, Some(1794657838032));
        assert_eq!(messages[1].meta.as_ref().unwrap().cost_usd, None);
    }

    #[test]
    fn load_usage_falls_back_to_usage_json() {
        let dir = tempdir().unwrap();
        let summary = dir.path().join("summary.json");
        std::fs::write(&summary, "{}").unwrap();
        std::fs::write(
            dir.path().join("usage.json"),
            r#"{"turns":[{"endedAt":"2026-11-01T00:00:00Z","inputTokens":7,"outputTokens":3,"primaryModelId":"grok-a","modelUsage":{}}]}"#,
        )
        .unwrap();

        let messages = load_usage(&summary).unwrap();
        assert_eq!(messages.len(), 1);
        let meta = messages[0].meta.as_ref().unwrap();
        assert_eq!(meta.model.as_deref(), Some("grok-a"));
        assert_eq!((meta.input_tokens, meta.output_tokens), (Some(7), Some(3)));
        assert!(messages[0].ts.is_some());
    }
}
