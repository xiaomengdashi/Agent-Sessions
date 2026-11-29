use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use crate::error::AppError;

pub(crate) fn test_home_override() -> Option<PathBuf> {
    std::env::var_os("AGENT_SESSIONS_TEST_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

pub fn get_home_dir() -> PathBuf {
    if let Some(home) = test_home_override() {
        return home;
    }
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

pub fn get_claude_config_dir() -> PathBuf {
    env_dir("CLAUDE_CONFIG_DIR").unwrap_or_else(|| get_home_dir().join(".claude"))
}

/// 本应用自己的数据目录（正文搜索索引、设置）。
pub fn get_app_config_dir() -> PathBuf {
    get_home_dir().join(".agent-sessions")
}

pub(crate) fn is_wsl_path(path: &Path) -> bool {
    use std::path::Prefix;
    if let Some(Component::Prefix(prefix)) = path.components().next() {
        match prefix.kind() {
            Prefix::UNC(server, _) | Prefix::VerbatimUNC(server, _) => {
                let s = server.to_string_lossy();
                s.eq_ignore_ascii_case("wsl$") || s.eq_ignore_ascii_case("wsl.localhost")
            }
            _ => false,
        }
    } else {
        false
    }
}

pub(crate) fn sqlite_unsupported_in_temp_dir() -> bool {
    is_wsl_path(&std::env::temp_dir())
}

pub fn atomic_write(path: &Path, data: &[u8]) -> Result<(), AppError> {
    atomic_write_with_unix_mode(path, data, None)
}

pub fn atomic_write_private(path: &Path, data: &[u8]) -> Result<(), AppError> {
    atomic_write_with_unix_mode(path, data, Some(0o600))
}

fn atomic_write_with_unix_mode(
    path: &Path,
    data: &[u8],
    #[allow(unused_variables)] unix_mode: Option<u32>,
) -> Result<(), AppError> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|e| AppError::io(parent, e))?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| AppError::io(parent, e))?;
    tmp.write_all(data).map_err(|e| AppError::io(path, e))?;
    tmp.as_file().sync_all().map_err(|e| AppError::io(path, e))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = unix_mode.unwrap_or_else(|| {
            fs::metadata(path)
                .map(|m| m.permissions().mode() & 0o777)
                .unwrap_or(0o644)
        });
        let _ = fs::set_permissions(tmp.path(), fs::Permissions::from_mode(mode));
    }
    tmp.persist(path)
        .map_err(|e| AppError::io(path, e.error))?;
    Ok(())
}

pub fn write_json_file<T: serde::Serialize>(path: &Path, data: &T) -> Result<(), AppError> {
    let contents = serde_json::to_vec_pretty(data)
        .map_err(|e| AppError::Message(format!("JSON 序列化失败: {e}")))?;
    atomic_write(path, &contents)
}

pub fn write_text_file(path: &Path, data: &str) -> Result<(), AppError> {
    atomic_write(path, data.as_bytes())
}
