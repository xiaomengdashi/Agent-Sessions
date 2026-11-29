use serde::{Deserialize, Serialize};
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
}

fn settings_path() -> PathBuf {
    crate::config::get_app_config_dir().join("settings.json")
}

static SETTINGS: LazyLock<RwLock<AppSettings>> = LazyLock::new(|| {
    let loaded = std::fs::read_to_string(settings_path())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    RwLock::new(loaded)
});

pub fn get_settings() -> AppSettings {
    SETTINGS.read().map(|s| s.clone()).unwrap_or_default()
}

pub fn save_settings(settings: AppSettings) -> Result<(), String> {
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    crate::config::write_text_file(&settings_path(), &text)?;
    if let Ok(mut guard) = SETTINGS.write() {
        *guard = settings;
    }
    Ok(())
}

pub fn get_preferred_terminal() -> Option<String> {
    get_settings().preferred_terminal
}

pub fn get_zcode_override_dir() -> Option<PathBuf> {
    None
}
