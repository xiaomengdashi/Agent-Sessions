//! MCode TUI and desktop share the local runtime database.
use super::blocks::assign_turn_ids;
use super::utils::ScanStatus;
use crate::session_manager::model::{MessageMeta, SessionBlock};
use crate::session_manager::{SessionMessage, SessionMeta};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub(crate) fn database_path() -> PathBuf {
    crate::mcode_config::data_dir().join("v2/sqlite/runtime-state.sqlite")
}

pub(crate) fn open_database() -> rusqlite::Result<Connection> {
    Connection::open_with_flags(database_path(), OpenFlags::SQLITE_OPEN_READ_ONLY)
}

pub fn scan_sessions() -> Vec<SessionMeta> {
    scan_sessions_with_status(&mut ScanStatus::default())
}

pub(crate) fn scan_sessions_with_status(status: &mut ScanStatus) -> Vec<SessionMeta> {
    let Some(data_dir) = status.record(std::path::absolute(crate::mcode_config::data_dir())) else {
        return vec![];
    };
    let database = data_dir.join("v2/sqlite/runtime-state.sqlite");
    if status.metadata(&database).is_none() {
        return vec![];
    }
    match Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .and_then(|conn| scan(&conn, &data_dir))
    {
        Ok(sessions) => sessions,
        Err(error) => {
            status.incomplete = true;
            log::warn!("Cannot read MCode sessions: {error}");
            vec![]
        }
    }
}

fn scan(conn: &Connection, data_dir: &Path) -> rusqlite::Result<Vec<SessionMeta>> {
    #[cfg(not(windows))]
    let command = format!(
        "env MINIMAX_DATA_DIR={} mcode",
        crate::session_manager::terminal::shell_escape(&data_dir.to_string_lossy())
    );
    #[cfg(windows)]
    let command = format!(
        "$env:MINIMAX_DATA_DIR = '{}'; mcode",
        data_dir.to_string_lossy().replace('\'', "''")
    );
    let mut query = conn.prepare(
        "SELECT session_id, title, workspace_dir, created_at_ms, updated_at_ms
         FROM local_runtime_sessions WHERE visibility <> 'hidden' AND archived = 0
         AND parent_session_id IS NULL AND session_kind NOT IN ('peek', 'channel', 'cron')
         ORDER BY updated_at_ms DESC",
    )?;
    let rows = query.query_map([], |row| {
        let id: String = row.get(0)?;
        Ok(SessionMeta {
            provider_id: "mcode".into(),
            source_path: Some(format!("mcode:{id}")),
            resume_command: id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
                .then(|| format!("{command} --session {id}")),
            session_id: id,
            title: row.get(1)?,
            summary: None,
            project_dir: row.get(2)?,
            created_at: row.get(3)?,
            last_active_at: row.get(4)?,
        })
    })?;
    rows.collect()
}

pub fn load_messages(source: &str) -> Result<Vec<SessionMessage>, String> {
    let id = source
        .strip_prefix("mcode:")
        .ok_or("Invalid MCode session source")?;
    let conn = open_database().map_err(|e| e.to_string())?;
    read_messages(&conn, id).map_err(|e| e.to_string())
}

fn read_messages(conn: &Connection, id: &str) -> rusqlite::Result<Vec<SessionMessage>> {
    let mut query = conn.prepare(
        "WITH migrated AS (
            SELECT 1 FROM local_runtime_message_row_migrations WHERE session_id = ?1
         ), display AS (
            SELECT role, data_json, created_at_ms, id AS sequence
            FROM local_runtime_message_rows
            WHERE session_id = ?1 AND EXISTS (SELECT 1 FROM migrated)
            UNION ALL
            SELECT json_extract(message.value, '$.role'), message.value, NULL, message.key
            FROM local_runtime_messages, json_each(display_messages_json) AS message
            WHERE session_id = ?1 AND NOT EXISTS (SELECT 1 FROM migrated)
         )
         SELECT role, data_json, created_at_ms FROM display
         WHERE role IN ('user', 'assistant') ORDER BY sequence",
    )?;
    let rows = query.query_map([id], |row| {
        let data: String = row.get(1)?;
        let value: Value = serde_json::from_str(&data).unwrap_or_default();
        let ts = row.get::<_, Option<i64>>(2)?.or_else(|| {
            let time = value
                .get("timestamp")
                .filter(|v| !v.is_null())
                .or_else(|| value.get("created_at"))?;
            time.as_f64()
                .or_else(|| time.as_str()?.parse::<f64>().ok())
                .filter(|time| time.is_finite())
                .map(|time| time.floor() as i64)
        });
        // 只暴露展示行，没有执行过程：只有 Text
        let text = super::utils::extract_text(&value["msg_content"]);
        let blocks = if text.trim().is_empty() {
            Vec::new()
        } else {
            vec![SessionBlock::text(text)]
        };
        Ok(SessionMessage::from_blocks(
            row.get::<_, String>(0)?,
            ts,
            blocks,
        ))
    })?;
    let mut messages = rows
        .filter_map(|r| match r {
            Ok(m) if m.is_empty() => None,
            other => Some(other),
        })
        .collect::<rusqlite::Result<Vec<_>>>()?;
    assign_turn_ids(&mut messages);
    Ok(messages)
}

/// 每次模型调用一行 `local_runtime_token_usage`；子任务会话不在列表里，用量算进根会话。
/// `cost_usd` 在套餐计费下恒为 0，此时交给价格表估算。
pub fn load_usage(source: &str) -> Result<Vec<SessionMessage>, String> {
    let id = source
        .strip_prefix("mcode:")
        .ok_or("Invalid MCode session source")?;
    let conn = open_database().map_err(|e| e.to_string())?;
    read_usage(&conn, id).map_err(|e| e.to_string())
}

fn read_usage(conn: &Connection, id: &str) -> rusqlite::Result<Vec<SessionMessage>> {
    let mut query = conn.prepare(
        "WITH RECURSIVE tree(session_id) AS (
            SELECT ?1
            UNION SELECT s.session_id FROM local_runtime_sessions s
            JOIN tree ON s.parent_session_id = tree.session_id
         )
         SELECT model, ts, input_tokens, output_tokens, reasoning_tokens,
                cache_read_tokens, cache_write_tokens, cost_usd
         FROM local_runtime_token_usage WHERE session_id IN tree ORDER BY ts, id",
    )?;
    let rows = query.query_map([id], |row| {
        let count = |i: usize| -> rusqlite::Result<Option<u64>> {
            Ok(row
                .get::<_, Option<i64>>(i)?
                .filter(|n| *n > 0)
                .map(|n| n as u64))
        };
        let meta = MessageMeta {
            model: row.get::<_, Option<String>>(0)?.filter(|m| !m.is_empty()),
            input_tokens: count(2)?,
            output_tokens: count(3)?,
            reasoning_tokens: count(4)?,
            cache_read_tokens: count(5)?,
            cache_write_tokens: count(6)?,
            cost_usd: row.get::<_, Option<f64>>(7)?.filter(|c| *c > 0.0),
            ..MessageMeta::default()
        };
        Ok(SessionMessage {
            role: "assistant".into(),
            ts: row.get(1)?,
            meta: Some(meta),
            ..SessionMessage::default()
        })
    })?;
    rows.collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mcode_history_uses_visible_roots_and_display_messages() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE local_runtime_sessions (
            session_id TEXT, title TEXT, workspace_dir TEXT, created_at_ms INTEGER,
            updated_at_ms INTEGER, visibility TEXT, parent_session_id TEXT, session_kind TEXT, archived INTEGER);
            INSERT INTO local_runtime_sessions VALUES
            ('mvs_public','Project','/work',100,200,'visible',NULL,'conversation',0),
            ('mvs_child','Child','/work',100,200,'visible','mvs_public','task',0),
            ('mvs_hidden','Hidden','/work',100,200,'hidden',NULL,'conversation',0),
            ('mvs_archived','Archived','/work',100,200,'visible',NULL,'conversation',1);
            CREATE TABLE local_runtime_messages (session_id TEXT, display_messages_json TEXT);
            CREATE TABLE local_runtime_message_row_migrations (session_id TEXT);
            INSERT INTO local_runtime_message_row_migrations VALUES ('mvs_public');
            CREATE TABLE local_runtime_message_rows (id INTEGER, session_id TEXT, role TEXT, data_json TEXT, created_at_ms INTEGER);
            INSERT INTO local_runtime_message_rows VALUES
            (1,'mvs_public','user','{\"msg_content\":\"Fix this project\"}',100),
            (2,'mvs_public','assistant','{\"msg_content\":\"Tests passed\"}',200);").unwrap();
        let data_dir = Path::new("/tmp/MiniMax Code's $(printf expanded)");
        let sessions = scan(&conn, data_dir).unwrap();
        assert_eq!(sessions.len(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let bin = tempfile::tempdir().unwrap();
            let executable = bin.path().join("mcode");
            std::fs::write(
                &executable,
                "#!/bin/sh\nprintf '%s\\n' \"$MINIMAX_DATA_DIR\" \"$@\"\n",
            )
            .unwrap();
            std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755)).unwrap();
            let output = std::process::Command::new("sh")
                .arg("-c")
                .arg(sessions[0].resume_command.as_ref().unwrap())
                .env("PATH", format!("{}:/usr/bin:/bin", bin.path().display()))
                .output()
                .unwrap();
            assert!(output.status.success());
            assert_eq!(
                String::from_utf8(output.stdout).unwrap(),
                format!("{}\n--session\nmvs_public\n", data_dir.display())
            );
        }
        #[cfg(windows)]
        assert_eq!(sessions[0].resume_command.as_deref(),
            Some("$env:MINIMAX_DATA_DIR = '/tmp/MiniMax Code''s $(printf expanded)'; mcode --session mvs_public"));
        let messages = read_messages(&conn, "mvs_public").unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[1].content, "Tests passed");
        assert_eq!(messages[1].ts, Some(200));
        assert_eq!(messages[1].blocks, vec![SessionBlock::text("Tests passed")]);
        assert_eq!(messages[1].turn_id.as_deref(), Some("t1"));

        let legacy = serde_json::json!([
            {"role":"user", "msg_content":"Legacy question", "timestamp":"100"},
            {"role":"assistant", "msg_content":"Legacy answer", "created_at":200},
            {"role":"tool", "msg_content":"Hidden tool output"}
        ])
        .to_string();
        conn.execute(
            "INSERT INTO local_runtime_messages VALUES (?1, ?2)",
            ["mvs_public", &legacy],
        )
        .unwrap();
        // A migrated session must ignore its legacy blob, even if it remains.
        assert_eq!(read_messages(&conn, "mvs_public").unwrap().len(), 2);
        conn.execute("DELETE FROM local_runtime_message_row_migrations", [])
            .unwrap();
        let messages = read_messages(&conn, "mvs_public").unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].content, "Legacy question");
        assert_eq!(messages[0].ts, Some(100));
        assert_eq!(messages[1].content, "Legacy answer");
        assert_eq!(messages[1].ts, Some(200));
        assert_eq!(
            conn.query_row(
                "SELECT display_messages_json FROM local_runtime_messages",
                [],
                |row| row.get::<_, String>(0)
            )
            .unwrap(),
            legacy
        );
    }

    #[test]
    fn mcode_usage_includes_child_tasks() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE local_runtime_sessions (session_id TEXT, parent_session_id TEXT);
            INSERT INTO local_runtime_sessions VALUES
            ('root',NULL),('child','root'),('grandchild','child'),('other',NULL);
            CREATE TABLE local_runtime_token_usage (id INTEGER, session_id TEXT, model TEXT,
                ts INTEGER, input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
                cache_read_tokens INTEGER, cache_write_tokens INTEGER, cost_usd REAL);
            INSERT INTO local_runtime_token_usage VALUES
            (1,'root','minimax/MiniMax-M3',300,10,2,0,5,0,0.0),
            (2,'child','',100,7,1,0,0,0,0.5),
            (3,'grandchild',NULL,200,3,1,0,0,0,NULL),
            (4,'other','x',100,99,9,0,0,0,0.0);",
        )
        .unwrap();
        let messages = read_usage(&conn, "root").unwrap();
        assert_eq!(
            messages.iter().map(|m| m.ts).collect::<Vec<_>>(),
            [Some(100), Some(200), Some(300)]
        );
        let child = messages[0].meta.as_ref().unwrap();
        assert_eq!((child.model.as_deref(), child.cost_usd), (None, Some(0.5)));
        let root = messages[2].meta.as_ref().unwrap();
        assert_eq!(root.model.as_deref(), Some("minimax/MiniMax-M3"));
        assert_eq!(
            (root.input_tokens, root.cache_read_tokens, root.cost_usd),
            (Some(10), Some(5), None)
        );
    }
}
