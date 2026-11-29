//! 模型价格：内置价格表（`pricing_data.rs`）+ 用户自定义价格（`~/.agent-sessions/model-pricing.json`）。
//!
//! 用户价格与内置价格同名时覆盖内置价格。两者合并成一份匹配目录，保存后重建；
//! 价格变了用量缓存里估算的费用就过期了，保存时一并清掉用量缓存。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex, RwLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::pricing_data::MODEL_PRICING;
use crate::sync_utils::MutexExt;

/// 输入、输出、缓存命中、缓存写入，美元 / 百万 Token
pub(crate) type Price = (f64, f64, f64, f64);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomPrice {
    pub model_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    pub input: f64,
    pub output: f64,
    pub cache_read: f64,
    pub cache_write: f64,
}

impl CustomPrice {
    fn price(&self) -> Price {
        (self.input, self.output, self.cache_read, self.cache_write)
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PricingFile {
    #[serde(default)]
    models: Vec<CustomPrice>,
}

/// 价格表里的一行：builtin = 内置，custom = 用户新增，modified = 用户改过的内置价格
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PricingRow {
    pub model_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    pub input: f64,
    pub output: f64,
    pub cache_read: f64,
    pub cache_write: f64,
    pub source: &'static str,
    /// 改过的内置价格原来的值，给「恢复默认」前对照
    #[serde(skip_serializing_if = "Option::is_none")]
    pub builtin: Option<[f64; 4]>,
}

fn pricing_path() -> PathBuf {
    crate::config::get_app_config_dir().join("model-pricing.json")
}

static CUSTOM: LazyLock<RwLock<Vec<CustomPrice>>> = LazyLock::new(|| {
    let loaded = std::fs::read_to_string(pricing_path())
        .ok()
        .and_then(|text| serde_json::from_str::<PricingFile>(&text).ok())
        .map(|file| file.models)
        .unwrap_or_default();
    RwLock::new(loaded)
});

struct Catalog {
    exact: HashMap<String, Price>,
    /// 模型 id 在每个 `-` 处截出的前缀 → 最短的那个模型的价格
    prefixes: HashMap<String, Price>,
}

static CATALOG: LazyLock<RwLock<Catalog>> =
    LazyLock::new(|| RwLock::new(build_catalog(&custom_prices())));

fn custom_prices() -> Vec<CustomPrice> {
    CUSTOM.read().map(|list| list.clone()).unwrap_or_default()
}

fn build_catalog(custom: &[CustomPrice]) -> Catalog {
    let mut rows: Vec<(String, Price)> = custom
        .iter()
        .map(|item| (item.model_id.clone(), item.price()))
        .collect();
    for &(model, pi, po, pr, pw) in MODEL_PRICING {
        if !custom.iter().any(|item| item.model_id == model) {
            rows.push((model.to_string(), (pi, po, pr, pw)));
        }
    }
    // 自定义价格排在同长度的内置价格前面，前缀冲突时用户的赢
    rows.sort_by_key(|row| row.0.len());
    let mut catalog = Catalog {
        exact: HashMap::new(),
        prefixes: HashMap::new(),
    };
    for (model, price) in rows {
        for (at, _) in model.match_indices('-') {
            catalog
                .prefixes
                .entry(model[..at].to_string())
                .or_insert(price);
        }
        catalog.exact.entry(model).or_insert(price);
    }
    catalog
}

pub(crate) fn price_for(model: &str) -> Option<Price> {
    let lower = model.trim().to_ascii_lowercase();
    if lower.ends_with(":free") || lower.ends_with("-free") {
        return Some((0.0, 0.0, 0.0, 0.0));
    }
    let catalog = CATALOG.read().ok()?;
    pricing_candidates(model).into_iter().find_map(|candidate| {
        catalog
            .exact
            .get(candidate.as_str())
            .or_else(|| catalog.prefixes.get(&candidate))
            .copied()
    })
}

/// 用户填的模型 id 按匹配时的写法存：去掉 `provider/` 前缀和 `:tag`、小写
pub(crate) fn normalize_model_id(model: &str) -> Option<String> {
    pricing_candidates(model).into_iter().next()
}

/// 把会话里记的模型名还原成价格表的写法：去掉 `provider/` 前缀和 `:tag`，
/// 再依次尝试 Claude 点号转短横线、去掉日期后缀、去掉推理强度后缀
fn pricing_candidates(model: &str) -> Vec<String> {
    let cleaned = model
        .rsplit_once('/')
        .map_or(model, |(_, rest)| rest)
        .split(':')
        .next()
        .unwrap_or_default()
        .trim()
        .replace('@', "-")
        .to_ascii_lowercase()
        .trim_end_matches("[1m]")
        .trim()
        .to_string();
    if cleaned.is_empty() || matches!(cleaned.as_str(), "unknown" | "null" | "none") {
        return Vec::new();
    }
    let mut candidates = vec![cleaned];
    let mut index = 0;
    while index < candidates.len() {
        let current = candidates[index].clone();
        index += 1;
        let mut derived = Vec::new();
        if let Some(pos) = current.rfind("claude-").filter(|pos| *pos > 0) {
            derived.push(current[pos..].to_string());
        }
        if current.starts_with("claude-") && current.contains('.') {
            derived.push(current.replace('.', "-"));
        }
        if let Some(stripped) = strip_date_suffix(&current) {
            derived.push(stripped);
        }
        for suffix in ["-thinking", "-minimal", "-low", "-medium", "-high", "-xhigh"] {
            if let Some(stripped) = current.strip_suffix(suffix) {
                derived.push(stripped.to_string());
            }
        }
        for item in derived {
            if !item.is_empty() && !candidates.contains(&item) {
                candidates.push(item);
            }
        }
    }
    candidates
}

/// `-20250514` / `-2025-05-14`
fn strip_date_suffix(model: &str) -> Option<String> {
    let all_digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if let Some((head, tail)) = model.rsplit_once('-') {
        if tail.len() == 8 && all_digits(tail) {
            return Some(head.to_string());
        }
    }
    let bytes = model.as_bytes();
    if bytes.len() > 11 {
        let tail = &model[model.len() - 11..];
        let parts: Vec<&str> = tail[1..].split('-').collect();
        if tail.starts_with('-')
            && parts.len() == 3
            && parts[0].len() == 4
            && parts[1].len() == 2
            && parts[2].len() == 2
            && parts.iter().all(|p| all_digits(p))
        {
            return Some(model[..model.len() - 11].to_string());
        }
    }
    None
}

// ─── 价格表管理 ───────────────────────────────────────────────────────────

pub fn list() -> Vec<PricingRow> {
    let custom = custom_prices();
    let builtin: HashMap<&str, [f64; 4]> = MODEL_PRICING
        .iter()
        .map(|&(model, pi, po, pr, pw)| (model, [pi, po, pr, pw]))
        .collect();
    let mut rows: Vec<PricingRow> = custom
        .iter()
        .map(|item| {
            let original = builtin.get(item.model_id.as_str()).copied();
            PricingRow {
                model_id: item.model_id.clone(),
                display_name: item.display_name.clone(),
                input: item.input,
                output: item.output,
                cache_read: item.cache_read,
                cache_write: item.cache_write,
                source: if original.is_some() { "modified" } else { "custom" },
                builtin: original,
            }
        })
        .collect();
    for &(model, pi, po, pr, pw) in MODEL_PRICING {
        if !custom.iter().any(|item| item.model_id == model) {
            rows.push(PricingRow {
                model_id: model.to_string(),
                display_name: None,
                input: pi,
                output: po,
                cache_read: pr,
                cache_write: pw,
                source: "builtin",
                builtin: None,
            });
        }
    }
    rows.sort_by(|a, b| a.model_id.cmp(&b.model_id));
    rows
}

fn store(custom: Vec<CustomPrice>) -> Result<(), String> {
    let text = serde_json::to_string_pretty(&PricingFile {
        models: custom.clone(),
    })
    .map_err(|e| e.to_string())?;
    crate::config::write_text_file(&pricing_path(), &text).map_err(|e| e.to_string())?;
    let catalog = build_catalog(&custom);
    if let Ok(mut guard) = CUSTOM.write() {
        *guard = custom;
    }
    if let Ok(mut guard) = CATALOG.write() {
        *guard = catalog;
    }
    super::usage::invalidate();
    Ok(())
}

/// 新增或修改一条自定义价格；`previous_id` 是改名前的 id（改名时删掉旧的那条）
pub fn save(mut entry: CustomPrice, previous_id: Option<&str>) -> Result<(), String> {
    entry.model_id = normalize_model_id(&entry.model_id).ok_or("模型 ID 不能为空")?;
    let prices = [entry.input, entry.output, entry.cache_read, entry.cache_write];
    if prices.iter().any(|p| !p.is_finite() || *p < 0.0) {
        return Err("价格必须是非负数".into());
    }
    entry.display_name = entry
        .display_name
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty());
    let mut custom = custom_prices();
    custom.retain(|item| item.model_id != entry.model_id && Some(item.model_id.as_str()) != previous_id);
    custom.push(entry);
    store(custom)
}

/// 批量导入（models.dev）：同名的覆盖
pub fn save_many(entries: Vec<CustomPrice>) -> Result<usize, String> {
    let mut custom = custom_prices();
    let mut count = 0;
    for mut entry in entries {
        let Some(id) = normalize_model_id(&entry.model_id) else {
            continue;
        };
        let prices = [entry.input, entry.output, entry.cache_read, entry.cache_write];
        if prices.iter().any(|p| !p.is_finite() || *p < 0.0) {
            continue;
        }
        entry.model_id = id;
        custom.retain(|item| item.model_id != entry.model_id);
        custom.push(entry);
        count += 1;
    }
    store(custom)?;
    Ok(count)
}

/// 删掉一条自定义价格；改过的内置价格因此恢复默认
pub fn remove(model_id: &str) -> Result<(), String> {
    let mut custom = custom_prices();
    let before = custom.len();
    custom.retain(|item| item.model_id != model_id);
    if custom.len() == before {
        return Ok(());
    }
    store(custom)
}

// ─── models.dev ───────────────────────────────────────────────────────────

const MODELS_DEV_URL: &str = "https://models.dev/api.json";
const MODELS_DEV_TTL: Duration = Duration::from_secs(3600);
const MODELS_DEV_MAX_BYTES: usize = 32 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsDevEntry {
    pub provider_id: String,
    pub provider_name: String,
    pub model_id: String,
    pub name: String,
    pub release_date: String,
    pub input: f64,
    pub output: f64,
    pub cache_read: f64,
    pub cache_write: f64,
}

static MODELS_DEV: LazyLock<Mutex<Option<(Instant, Vec<ModelsDevEntry>)>>> =
    LazyLock::new(|| Mutex::new(None));

/// 拉取 models.dev 的价格（一小时内复用上次结果）。用系统自带的 curl，免得为此引入 HTTP 客户端。
pub fn models_dev() -> Result<Vec<ModelsDevEntry>, String> {
    if let Some((at, entries)) = MODELS_DEV.lock_recover().as_ref() {
        if at.elapsed() < MODELS_DEV_TTL {
            return Ok(entries.clone());
        }
    }
    let mut command = std::process::Command::new("curl");
    command.args(["-fsSL", "--max-time", "30", MODELS_DEV_URL]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let output = command
        .output()
        .map_err(|e| format!("无法运行 curl：{e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("下载 models.dev 失败：{}", stderr.trim()));
    }
    if output.stdout.len() > MODELS_DEV_MAX_BYTES {
        return Err("models.dev 返回的数据过大".into());
    }
    let data: serde_json::Value =
        serde_json::from_slice(&output.stdout).map_err(|e| format!("models.dev 数据无法解析：{e}"))?;
    let entries = flatten_models_dev(&data);
    *MODELS_DEV.lock_recover() = Some((Instant::now(), entries.clone()));
    Ok(entries)
}

const NON_TEXT_MARKERS: [&str; 9] = [
    "audio",
    "deprecated",
    "embedding",
    "image",
    "moderation",
    "realtime",
    "transcribe",
    "tts",
    "video",
];

/// 只留有输入 / 输出价格的文本模型，按发布日期从新到旧
fn flatten_models_dev(data: &serde_json::Value) -> Vec<ModelsDevEntry> {
    let mut entries = Vec::new();
    let Some(providers) = data.as_object() else {
        return entries;
    };
    for (provider_id, provider) in providers {
        let provider_name = provider["name"].as_str().unwrap_or(provider_id).to_string();
        let Some(models) = provider["models"].as_object() else {
            continue;
        };
        for (model_id, model) in models {
            if model["status"].as_str() == Some("deprecated") {
                continue;
            }
            let name = model["name"].as_str().unwrap_or(model_id).to_string();
            let searchable = format!("{model_id} {name}").to_ascii_lowercase();
            if NON_TEXT_MARKERS.iter().any(|m| searchable.contains(m)) {
                continue;
            }
            let outputs: Vec<&str> = model["modalities"]["output"]
                .as_array()
                .map(|list| list.iter().filter_map(|v| v.as_str()).collect())
                .unwrap_or_default();
            if !outputs.is_empty() && (!outputs.contains(&"text") || outputs.len() > 1) {
                continue;
            }
            let cost = &model["cost"];
            let (Some(input), Some(output)) = (cost["input"].as_f64(), cost["output"].as_f64())
            else {
                continue;
            };
            entries.push(ModelsDevEntry {
                provider_id: provider_id.clone(),
                provider_name: provider_name.clone(),
                model_id: model_id.clone(),
                name,
                release_date: model["release_date"].as_str().unwrap_or_default().to_string(),
                input,
                output,
                cache_read: cost["cache_read"].as_f64().unwrap_or(0.0),
                cache_write: cost["cache_write"].as_f64().unwrap_or(0.0),
            });
        }
    }
    entries.sort_by(|a, b| {
        b.release_date
            .cmp(&a.release_date)
            .then_with(|| a.name.cmp(&b.name))
    });
    entries
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prices_common_model_spellings() {
        assert!(price_for("claude-opus-5-5").is_some());
        assert_eq!(price_for("anthropic/claude-opus-5-5"), price_for("claude-opus-5-5"));
        assert_eq!(price_for("claude-opus-5.5"), price_for("claude-opus-5-5"));
        assert_eq!(price_for("gpt-5.6-sol-high"), price_for("gpt-5.6-sol"));
        assert!(price_for("claude-sonnet-4-20250514").is_some());
        assert_eq!(price_for("nvidia/nemotron-3.5-lightning:free"), Some((0.0, 0.0, 0.0, 0.0)));
        assert_eq!(price_for(""), None);
        assert_eq!(price_for("totally-unknown-model"), None);
    }

    #[test]
    fn custom_prices_override_builtin_and_add_new_models() {
        let custom = vec![
            CustomPrice {
                model_id: "claude-opus-5-5".into(),
                display_name: None,
                input: 1.0,
                output: 2.0,
                cache_read: 0.1,
                cache_write: 1.5,
            },
            CustomPrice {
                model_id: "my-model".into(),
                display_name: Some("Mine".into()),
                input: 3.0,
                output: 4.0,
                cache_read: 0.0,
                cache_write: 0.0,
            },
        ];
        let catalog = build_catalog(&custom);
        assert_eq!(catalog.exact.get("claude-opus-5-5"), Some(&(1.0, 2.0, 0.1, 1.5)));
        assert_eq!(catalog.exact.get("my-model"), Some(&(3.0, 4.0, 0.0, 0.0)));
        assert_eq!(catalog.prefixes.get("my"), Some(&(3.0, 4.0, 0.0, 0.0)));
        assert!(catalog.exact.contains_key("gpt-5.6-sol"));
    }

    #[test]
    fn normalizes_user_model_ids_like_session_model_names() {
        assert_eq!(normalize_model_id(" zai/GLM-5.1:cloud ").as_deref(), Some("glm-5.1"));
        assert_eq!(normalize_model_id("  "), None);
    }

    #[test]
    fn flattens_models_dev_text_models_with_prices() {
        let data = serde_json::json!({
            "zai": {"name": "Z.AI", "models": {
                "glm-5.1": {"name": "GLM-5.1", "release_date": "2026-04-01",
                    "cost": {"input": 1.0, "output": 3.2, "cache_read": 0.2},
                    "modalities": {"output": ["text"]}},
                "glm-image": {"name": "GLM Image", "cost": {"input": 1.0, "output": 1.0}},
                "glm-free": {"name": "GLM Free"}
            }}
        });
        let entries = flatten_models_dev(&data);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].model_id, "glm-5.1");
        assert_eq!(entries[0].provider_name, "Z.AI");
        assert_eq!(entries[0].cache_read, 0.2);
        assert_eq!(entries[0].cache_write, 0.0);
    }
}
