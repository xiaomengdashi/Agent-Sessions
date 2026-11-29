//! 各 agent 的数据目录与恢复命令：只认各 agent 自己的环境变量与默认位置。

use std::path::{Path, PathBuf};

use crate::config::get_home_dir;
use crate::error::AppError;

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

pub mod codex_config {
    use super::*;

    pub fn get_codex_config_dir() -> PathBuf {
        env_path("CODEX_HOME").unwrap_or_else(|| get_home_dir().join(".codex"))
    }

    pub fn read_codex_config_text() -> Result<String, AppError> {
        let path = get_codex_config_dir().join("config.toml");
        if path.exists() {
            std::fs::read_to_string(&path).map_err(|e| AppError::io(&path, e))
        } else {
            Ok(String::new())
        }
    }
}

pub mod gemini_config {
    use super::*;

    pub fn get_gemini_dir() -> PathBuf {
        get_home_dir().join(".gemini")
    }
}

pub mod hermes_config {
    use super::*;

    pub fn get_hermes_dir() -> PathBuf {
        if let Some(dir) = env_path("HERMES_HOME") {
            return dir;
        }
        #[cfg(windows)]
        {
            env_path("LOCALAPPDATA")
                .unwrap_or_else(|| get_home_dir().join("AppData").join("Local"))
                .join("hermes")
        }
        #[cfg(not(windows))]
        {
            get_home_dir().join(".hermes")
        }
    }
}

pub mod opencode_config {
    use super::*;

    pub fn get_opencode_data_dir() -> PathBuf {
        if let Some(xdg) = env_path("XDG_DATA_HOME") {
            return xdg.join("opencode");
        }
        get_home_dir().join(".local").join("share").join("opencode")
    }

    pub fn get_opencode_db_path() -> PathBuf {
        if let Some(custom) = env_path("OPENCODE_DB") {
            if custom.is_absolute() {
                return custom;
            }
            return get_opencode_data_dir().join(custom);
        }
        get_opencode_data_dir().join("opencode.db")
    }
}

pub mod openclaw_config {
    use super::*;

    pub fn get_openclaw_dir() -> PathBuf {
        get_home_dir().join(".openclaw")
    }
}

pub mod mcode_config {
    use super::*;

    pub(crate) fn data_dir() -> PathBuf {
        env_path("MINIMAX_DATA_DIR")
            .or_else(|| env_path("MAVIS_DATA_DIR"))
            .unwrap_or_else(|| get_home_dir().join(".minimax"))
    }
}

pub mod kimi_config {
    use super::*;

    pub(crate) fn data_dir() -> PathBuf {
        env_path("KIMI_CODE_HOME").unwrap_or_else(|| get_home_dir().join(".kimi-code"))
    }
}

pub mod copilot_config {
    use super::*;

    pub fn copilot_dir() -> PathBuf {
        env_path("COPILOT_HOME").unwrap_or_else(|| get_home_dir().join(".copilot"))
    }

    pub fn session_state_dir() -> PathBuf {
        copilot_dir().join("session-state")
    }

    pub fn resume_command(session_id: &str) -> String {
        format!("copilot --resume={session_id}")
    }
}

pub mod agy_config {
    use super::*;

    pub fn resume_command(conversation: &str) -> String {
        format!("agy --conversation={conversation}")
    }

    pub fn agy_dir() -> PathBuf {
        get_home_dir().join(".gemini").join("antigravity-cli")
    }
}

pub mod zcode_config {
    use super::*;

    pub fn get_zcode_dir() -> PathBuf {
        crate::settings::get_zcode_override_dir().unwrap_or_else(|| get_home_dir().join(".zcode"))
    }

    pub fn get_zcode_usage_db_path() -> PathBuf {
        get_zcode_dir().join("cli").join("db").join("db.sqlite")
    }
}

pub mod workbuddy_config {
    use super::*;

    pub(crate) fn data_dir() -> PathBuf {
        env_path("WORKBUDDY_CONFIG_DIR").unwrap_or_else(|| get_home_dir().join(".workbuddy"))
    }
}

pub mod codebuddy_config {
    use super::*;

    pub(crate) fn data_dir() -> PathBuf {
        env_path("CODEBUDDY_CONFIG_DIR").unwrap_or_else(|| get_home_dir().join(".codebuddy"))
    }
}

pub mod grok_config {
    use super::*;

    pub fn get_grok_config_dir() -> PathBuf {
        get_home_dir().join(".grok")
    }
}

pub mod dsh_config {
    use super::*;

    pub(crate) fn data_dir() -> PathBuf {
        env_path("DSH_HOME").unwrap_or_else(|| get_home_dir().join(".dsh"))
    }
}

pub mod pi_config {
    use super::*;
    use serde_json::{Map, Value};

    #[derive(Debug, Clone, Default)]
    pub(crate) struct PiNativeDefaults {
        pub default_provider: Option<String>,
        pub default_model: Option<String>,
        pub session_dir: Option<String>,
    }

    pub(crate) fn get_pi_agent_dir() -> Result<PathBuf, AppError> {
        let path = env_path("PI_CODING_AGENT_DIR")
            .unwrap_or_else(|| get_home_dir().join(".pi").join("agent"));
        if !path.is_absolute() {
            return Err(AppError::InvalidInput(format!(
                "PI_CODING_AGENT_DIR must resolve to an absolute directory: {}",
                path.display()
            )));
        }
        Ok(path)
    }

    fn optional_string(object: &Map<String, Value>, key: &str) -> Option<String> {
        object.get(key).and_then(Value::as_str).map(str::to_string)
    }

    pub(crate) fn read_pi_native_defaults() -> Result<PiNativeDefaults, AppError> {
        let path = get_pi_agent_dir()?.join("settings.json");
        if !path.exists() {
            return Ok(PiNativeDefaults::default());
        }
        let text = std::fs::read_to_string(&path).map_err(|e| AppError::io(&path, e))?;
        let value: Value = json5::from_str(&text)
            .map_err(|e| AppError::Config(format!("Pi settings {}: {e}", path.display())))?;
        let object = value.as_object().ok_or_else(|| {
            AppError::Config(format!(
                "Pi settings root must be an object: {}",
                path.display()
            ))
        })?;
        Ok(PiNativeDefaults {
            default_provider: optional_string(object, "defaultProvider"),
            default_model: optional_string(object, "defaultModel"),
            session_dir: optional_string(object, "sessionDir"),
        })
    }
}

pub mod omp_config {
    use super::*;

    fn normalize_profile(raw: Option<&str>) -> Result<Option<String>, AppError> {
        let name = raw.unwrap_or_default().trim();
        if name.is_empty() || name == "default" {
            return Ok(None);
        }
        let valid = name.len() <= 64
            && (name.as_bytes()[0].is_ascii_lowercase() || name.as_bytes()[0].is_ascii_digit())
            && name
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"._-".contains(&c))
            && !name.ends_with('.');
        if !valid {
            return Err(AppError::Config(format!("Invalid Oh My Pi profile: {name}")));
        }
        Ok(Some(name.to_string()))
    }

    pub(crate) fn get_omp_active_profile() -> Result<Option<String>, AppError> {
        let selected = std::env::var_os("OMP_PROFILE").or_else(|| std::env::var_os("PI_PROFILE"));
        normalize_profile(
            selected
                .as_deref()
                .map(|name| name.to_string_lossy())
                .as_deref(),
        )
    }

    fn native_agent_dir(
        home: &Path,
        config_dir: Option<&str>,
        profile: Option<&str>,
        inherited_profile: Option<&str>,
        agent_dir: Option<&Path>,
    ) -> Result<PathBuf, AppError> {
        let config_dir = config_dir.filter(|name| !name.is_empty()).unwrap_or(".omp");
        let root = home.join(config_dir.trim_start_matches(std::path::MAIN_SEPARATOR));
        if let Some(profile) = profile {
            return Ok(root.join("profiles").join(profile).join("agent"));
        }
        let agent_dir = agent_dir.filter(|agent| {
            inherited_profile
                .is_none_or(|profile| *agent != root.join("profiles").join(profile).join("agent"))
        });
        if let Some(agent) = agent_dir.filter(|path| !path.as_os_str().is_empty()) {
            return if agent.is_absolute() {
                Ok(agent.to_path_buf())
            } else {
                std::env::current_dir()
                    .map(|cwd| cwd.join(agent))
                    .map_err(|error| {
                        AppError::Config(format!(
                            "Cannot resolve Oh My Pi agent directory: {error}"
                        ))
                    })
            };
        }
        Ok(root.join("agent"))
    }

    pub(crate) fn get_omp_native_agent_dir() -> Result<PathBuf, AppError> {
        let profile = get_omp_active_profile()?;
        let config_dir = std::env::var("PI_CONFIG_DIR").ok();
        let agent_dir = std::env::var_os("PI_CODING_AGENT_DIR").map(PathBuf::from);
        let inherited_profile = normalize_profile(std::env::var("PI_PROFILE").ok().as_deref())
            .ok()
            .flatten();
        native_agent_dir(
            &get_home_dir(),
            config_dir.as_deref(),
            profile.as_deref(),
            inherited_profile.as_deref(),
            agent_dir.as_deref(),
        )
    }

    #[cfg(test)]
    static TEST_AGENT_DIR: std::sync::Mutex<Option<PathBuf>> = std::sync::Mutex::new(None);

    pub(crate) fn get_omp_agent_dir() -> Result<PathBuf, AppError> {
        #[cfg(test)]
        if let Some(path) = TEST_AGENT_DIR.lock().expect("lock omp test dir").clone() {
            return Ok(path);
        }
        get_omp_native_agent_dir()
    }

    #[cfg(test)]
    pub(crate) mod test_support {
        use std::path::PathBuf;

        pub(crate) struct TestAgentDir {
            _dir: tempfile::TempDir,
            previous: Option<PathBuf>,
        }

        impl TestAgentDir {
            pub(crate) fn new() -> Self {
                let dir = tempfile::tempdir().expect("create omp test dir");
                let agent_dir = dir.path().join("agent");
                std::fs::create_dir_all(&agent_dir).expect("create omp agent dir");
                let previous = super::TEST_AGENT_DIR
                    .lock()
                    .expect("lock omp test dir")
                    .replace(agent_dir);
                Self { _dir: dir, previous }
            }
        }

        impl Drop for TestAgentDir {
            fn drop(&mut self) {
                *super::TEST_AGENT_DIR.lock().expect("lock omp test dir") = self.previous.take();
            }
        }
    }

    pub(crate) fn get_omp_data_dir() -> Result<PathBuf, AppError> {
        let agent = get_omp_agent_dir()?;
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        {
            let profile = get_omp_active_profile()?;
            let config_dir = std::env::var("PI_CONFIG_DIR").ok();
            let default_agent = native_agent_dir(
                &get_home_dir(),
                config_dir.as_deref(),
                profile.as_deref(),
                None,
                None,
            )?;
            if agent == default_agent {
                if let Some(xdg) = env_path("XDG_DATA_HOME") {
                    let mut root = xdg.join("omp");
                    if let Some(profile) = profile.as_deref() {
                        root = root.join("profiles").join(profile);
                    }
                    if root.exists() {
                        return Ok(root);
                    }
                }
            }
            Ok(agent)
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        Ok(agent)
    }
}
