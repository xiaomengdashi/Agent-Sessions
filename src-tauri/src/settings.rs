use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{LazyLock, RwLock};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    /// terminal | iterm | ghostty | kitty | wezterm | alacritty | warp | custom …
    pub preferred_terminal: Option<String>,
    /// 自定义终端的命令模板（`preferred_terminal == "custom"` 时使用）
    pub custom_terminal_command: Option<String>,
    pub session_content_search_enabled: bool,
    /// builtin（内置终端，默认）| external（首选外部终端）
    pub resume_target: Option<String>,
    /// light | dark | system
    pub theme: Option<String>,
    /// 定时刷新会话列表和正在阅读的会话；缺省开启
    pub auto_refresh_enabled: Option<bool>,
    /// 定时刷新的间隔（秒）
    pub auto_refresh_interval_secs: Option<u32>,
    /// 设为不显示的 Agent ID 列表（侧边栏、会话、项目、接力与启动菜单隐藏，用量保留）
    pub hidden_agents: Vec<String>,
}

fn normalize_settings(mut settings: AppSettings) -> AppSettings {
    let mut seen = HashSet::new();
    settings.hidden_agents = settings
        .hidden_agents
        .into_iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty() && seen.insert(id.clone()))
        .collect();
    settings
}

fn settings_path() -> PathBuf {
    crate::config::get_app_config_dir().join("settings.json")
}

static SETTINGS: LazyLock<RwLock<AppSettings>> = LazyLock::new(|| {
    let loaded = std::fs::read_to_string(settings_path())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .map(normalize_settings)
        .unwrap_or_default();
    RwLock::new(loaded)
});

pub fn get_settings() -> AppSettings {
    SETTINGS.read().map(|s| s.clone()).unwrap_or_default()
}

pub fn save_settings(settings: AppSettings) -> Result<AppSettings, String> {
    let settings = normalize_settings(settings);
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    crate::config::write_text_file(&settings_path(), &text)?;
    if let Ok(mut guard) = SETTINGS.write() {
        *guard = settings.clone();
    }
    Ok(settings)
}

pub fn get_preferred_terminal() -> Option<String> {
    get_settings().preferred_terminal
}

pub fn get_zcode_override_dir() -> Option<PathBuf> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hidden_agents_defaults_to_empty_when_missing_in_json() {
        let parsed: AppSettings = serde_json::from_str(
            r#"{
                "preferredTerminal": "iterm",
                "sessionContentSearchEnabled": true
            }"#,
        )
        .expect("deserialize legacy settings");

        assert_eq!(parsed.preferred_terminal.as_deref(), Some("iterm"));
        assert!(parsed.session_content_search_enabled);
        assert!(parsed.hidden_agents.is_empty());
    }

    #[test]
    fn hidden_agents_round_trips_and_normalizes() {
        let raw = AppSettings {
            hidden_agents: vec![
                " codex ".to_string(),
                "".to_string(),
                "claude".to_string(),
                "codex".to_string(),
                "   ".to_string(),
            ],
            ..AppSettings::default()
        };

        let normalized = normalize_settings(raw);
        assert_eq!(normalized.hidden_agents, vec!["codex", "claude"]);

        let json = serde_json::to_string(&normalized).expect("serialize settings");
        assert!(json.contains(r#""hiddenAgents":["codex","claude"]"#));

        let round_tripped: AppSettings =
            serde_json::from_str(&json).expect("deserialize round-tripped settings");
        assert_eq!(round_tripped.hidden_agents, vec!["codex", "claude"]);
    }
}
