//! Qoder CLI sessions: `~/.qoder/projects/<sanitized cwd>/<sessionId>.jsonl`.
//!
//! The transcript format is Claude Code's (`type` user | assistant, `message.content`
//! blocks, `cwd`, `sessionId`, sidecar directory named after the transcript), plus
//! a few bookkeeping records (`workspace-directories`, `runtime-config`,
//! `active-leaf`) the Claude parser already skips. Subagent transcripts live under
//! `<sessionId>/subagents/agent-*.jsonl` and are not sessions of their own.
use std::path::{Path, PathBuf};

use crate::config::get_home_dir;
use crate::session_manager::{SessionMessage, SessionMeta};

use super::claude;
use super::utils::ScanStatus;

const PROVIDER_ID: &str = "qoder";

pub(crate) fn data_dir() -> PathBuf {
    std::env::var_os("QODER_CONFIG_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| get_home_dir().join(".qoder"))
}

pub(crate) fn projects_root() -> PathBuf {
    data_dir().join("projects")
}

pub(crate) fn session_roots() -> Vec<PathBuf> {
    vec![projects_root()]
}

pub fn scan_sessions() -> Vec<SessionMeta> {
    scan_sessions_with_status(&mut ScanStatus::default())
}

pub(crate) fn scan_sessions_with_status(status: &mut ScanStatus) -> Vec<SessionMeta> {
    scan_root(&projects_root(), status)
}

fn scan_root(root: &Path, status: &mut ScanStatus) -> Vec<SessionMeta> {
    claude::scan_sessions_in_root(root, status)
        .into_iter()
        .map(|mut meta| {
            meta.provider_id = PROVIDER_ID.to_string();
            meta.resume_command = Some(format!("qodercli --resume {}", meta.session_id));
            meta
        })
        .collect()
}

pub fn load_messages(path: &Path) -> Result<Vec<SessionMessage>, String> {
    claude::load_messages(path)
}

pub fn delete_session(root: &Path, path: &Path, session_id: &str) -> Result<bool, String> {
    claude::delete_session(root, path, session_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    const SESSION: &str = r#"{"type":"workspace-directories","sessionId":"q-1","directories":["/work/demo"]}
{"type":"runtime-config","sessionId":"q-1","model":"auto","timestamp":1792204871266}
{"type":"user","uuid":"u1","timestamp":"2026-10-16T15:36:45.988Z","parentUuid":null,"message":{"role":"user","content":[{"type":"text","text":"保留最新 10 次提交"}]},"sessionId":"q-1","cwd":"/work/demo","entrypoint":"cli"}
{"type":"assistant","uuid":"a1","timestamp":"2026-10-16T15:36:48.836Z","parentUuid":"u1","message":{"role":"assistant","content":[{"type":"text","text":"好的"}]},"sessionId":"q-1","cwd":"/work/demo"}
"#;

    #[test]
    fn qoder_scan_reads_claude_format_with_qoder_resume() {
        let temp = tempdir().expect("tempdir");
        let project = temp.path().join("-work-demo");
        fs::create_dir_all(project.join("q-1/subagents")).unwrap();
        fs::write(project.join("q-1.jsonl"), SESSION).unwrap();
        fs::write(project.join("q-1/subagents/agent-a1.jsonl"), SESSION).unwrap();

        let sessions = scan_root(temp.path(), &mut ScanStatus::default());
        assert_eq!(sessions.len(), 1);
        let meta = &sessions[0];
        assert_eq!(meta.provider_id, "qoder");
        assert_eq!(meta.session_id, "q-1");
        assert_eq!(meta.project_dir.as_deref(), Some("/work/demo"));
        assert_eq!(meta.title.as_deref(), Some("保留最新 10 次提交"));
        assert_eq!(meta.resume_command.as_deref(), Some("qodercli --resume q-1"));

        let messages = load_messages(&project.join("q-1.jsonl")).unwrap();
        assert_eq!(messages.len(), 2);
    }
}
