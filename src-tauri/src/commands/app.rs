use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::Serialize;

use crate::agent_paths::*;
use crate::config::get_home_dir;
use crate::settings::AppSettings;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    pub id: &'static str,
    pub name: &'static str,
    /// CLI 可执行文件所在路径；未找到为空
    #[serde(skip_serializing_if = "Option::is_none")]
    pub binary_path: Option<String>,
    /// 会话数据目录（不一定存在）
    pub data_dir: String,
    pub data_dir_exists: bool,
}

struct AgentDef {
    id: &'static str,
    name: &'static str,
    binaries: &'static [&'static str],
    data_dir: fn() -> PathBuf,
}

const AGENTS: &[AgentDef] = &[
    AgentDef { id: "claude", name: "Claude Code", binaries: &["claude"], data_dir: || crate::config::get_claude_config_dir().join("projects") },
    AgentDef { id: "codex", name: "Codex", binaries: &["codex"], data_dir: || codex_config::get_codex_config_dir().join("sessions") },
    AgentDef { id: "gemini", name: "Gemini CLI", binaries: &["gemini"], data_dir: || gemini_config::get_gemini_dir().join("tmp") },
    AgentDef { id: "opencode", name: "OpenCode", binaries: &["opencode"], data_dir: opencode_config::get_opencode_data_dir },
    AgentDef { id: "agy", name: "Antigravity", binaries: &["agy"], data_dir: agy_config::agy_dir },
    AgentDef { id: "copilot", name: "GitHub Copilot CLI", binaries: &["copilot"], data_dir: copilot_config::session_state_dir },
    AgentDef { id: "grokbuild", name: "Grok Build", binaries: &["grok"], data_dir: grok_config::get_grok_config_dir },
    AgentDef { id: "pi", name: "Pi", binaries: &["pi"], data_dir: || pi_config::get_pi_agent_dir().unwrap_or_else(|_| get_home_dir().join(".pi/agent")).join("sessions") },
    AgentDef { id: "omp", name: "Oh My Pi", binaries: &["omp"], data_dir: || omp_config::get_omp_agent_dir().unwrap_or_else(|_| get_home_dir().join(".omp/agent")) },
    AgentDef { id: "openclaw", name: "OpenClaw", binaries: &["openclaw"], data_dir: || openclaw_config::get_openclaw_dir().join("agents") },
    AgentDef { id: "hermes", name: "Hermes Agent", binaries: &["hermes"], data_dir: hermes_config::get_hermes_dir },
    AgentDef { id: "kimi", name: "Kimi Code", binaries: &["kimi"], data_dir: kimi_config::data_dir },
    AgentDef { id: "dsh", name: "DeepSeek Harness", binaries: &["dsh"], data_dir: dsh_config::data_dir },
    AgentDef { id: "mcode", name: "MiniMax Code", binaries: &["mcode"], data_dir: mcode_config::data_dir },
    AgentDef { id: "codebuddy", name: "CodeBuddy", binaries: &["codebuddy", "cbc"], data_dir: codebuddy_config::data_dir },
    AgentDef { id: "workbuddy", name: "WorkBuddy", binaries: &["workbuddy"], data_dir: workbuddy_config::data_dir },
    AgentDef { id: "zcode", name: "ZCode", binaries: &["zcode"], data_dir: zcode_config::get_zcode_dir },
    AgentDef { id: "cursor", name: "Cursor", binaries: &["cursor-agent"], data_dir: crate::session_manager::providers::cursor::projects_root },
    AgentDef { id: "qoder", name: "Qoder", binaries: &["qodercli"], data_dir: crate::session_manager::providers::qoder::projects_root },
    AgentDef { id: "cline", name: "Cline", binaries: &["cline"], data_dir: crate::session_manager::providers::cline::data_dir },
];

/// GUI 进程继承不到 shell 里配置的 PATH，这里取一次登录 shell 的 PATH 再拼上常见安装位置。
fn search_dirs() -> &'static Vec<PathBuf> {
    static DIRS: OnceLock<Vec<PathBuf>> = OnceLock::new();
    DIRS.get_or_init(|| {
        let mut dirs: Vec<PathBuf> = Vec::new();
        #[cfg(unix)]
        {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
            if let Ok(output) = std::process::Command::new(shell)
                .args(["-lic", "printf %s \"$PATH\""])
                .stdin(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .output()
            {
                let text = String::from_utf8_lossy(&output.stdout);
                // 交互 shell 的启动输出可能混在前面，PATH 在最后一行
                if let Some(line) = text.lines().last() {
                    dirs.extend(std::env::split_paths(line.trim()));
                }
            }
        }
        if let Some(path) = std::env::var_os("PATH") {
            dirs.extend(std::env::split_paths(&path));
        }
        let home = get_home_dir();
        for rel in [".local/bin", ".bun/bin", ".npm-global/bin", ".cargo/bin", ".opencode/bin", ".grok/bin", ".volta/bin", "bin"] {
            dirs.push(home.join(rel));
        }
        #[cfg(unix)]
        for abs in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
            dirs.push(PathBuf::from(abs));
        }
        #[cfg(windows)]
        if let Some(appdata) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(appdata).join("npm"));
        }
        let mut seen = std::collections::HashSet::new();
        dirs.retain(|dir| seen.insert(dir.clone()));
        dirs
    })
}

fn find_binary(names: &[&str]) -> Option<PathBuf> {
    #[cfg(windows)]
    const EXTS: &[&str] = &["exe", "cmd", "bat", "ps1"];
    for dir in search_dirs() {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
            #[cfg(windows)]
            for ext in EXTS {
                let candidate = dir.join(format!("{name}.{ext}"));
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

#[tauri::command]
pub async fn list_agents() -> Result<Vec<AgentInfo>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        AGENTS
            .iter()
            .map(|def| {
                let data_dir = (def.data_dir)();
                AgentInfo {
                    id: def.id,
                    name: def.name,
                    binary_path: find_binary(def.binaries).map(|p| p.display().to_string()),
                    data_dir_exists: data_dir.exists(),
                    data_dir: data_dir.display().to_string(),
                }
            })
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_settings() -> AppSettings {
    crate::settings::get_settings()
}

#[tauri::command]
pub fn save_settings(settings: AppSettings) -> Result<AppSettings, String> {
    crate::settings::save_settings(settings.clone())?;
    Ok(settings)
}

#[tauri::command]
pub fn get_platform() -> &'static str {
    std::env::consts::OS
}

#[tauri::command]
pub fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

/// 重建已被删除的项目目录（恢复会话前），只接受绝对路径
#[tauri::command]
pub fn create_directory(path: String) -> Result<(), String> {
    let path = Path::new(&path);
    if !path.is_absolute() {
        return Err("只能创建绝对路径".to_string());
    }
    std::fs::create_dir_all(path).map_err(|e| format!("无法创建目录 {}：{e}", path.display()))
}
