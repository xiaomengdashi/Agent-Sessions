//! 用量统计：逐个会话汇总消息上记录的 token 与费用，按（小时，模型）分桶。
//!
//! 结果按会话源的指纹（修改时间 + 长度）缓存在内存，并落盘到
//! `~/.agent-sessions/usage-cache.json`，之后只重算变过的会话。
//! 会话里没记录费用的消息，用内置价格表按模型估算。

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use super::model::SessionMessage;
use super::pricing_data::MODEL_PRICING;
use super::{cache, content, SessionMeta};
use crate::sync_utils::MutexExt;

/// 价格表或统计口径变了就作废旧缓存
const CACHE_VERSION: u32 = 2;
const HOUR_MS: i64 = 3_600_000;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageBucket {
    /// 所在小时的起点（毫秒时间戳）
    pub hour: i64,
    /// 模型名；会话没记录时为空串
    pub model: String,
    /// 带用量的回复条数
    pub requests: u64,
    /// 新增输入（不含缓存命中）
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    /// 会话记录的费用 + 按价格表估算的费用
    pub cost_usd: f64,
    /// 既没有记录费用、价格表里也找不到模型的回复条数
    pub unpriced_requests: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionUsage {
    pub provider_id: String,
    pub session_id: String,
    pub source_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_dir: Option<String>,
    pub buckets: Vec<UsageBucket>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct StoredFingerprint {
    modified_ms: Option<u64>,
    len: u64,
}

impl From<cache::Fingerprint> for StoredFingerprint {
    fn from(fp: cache::Fingerprint) -> Self {
        Self {
            modified_ms: fp
                .modified
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64),
            len: fp.len,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CacheEntry {
    fingerprint: StoredFingerprint,
    buckets: Vec<UsageBucket>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct CacheFile {
    version: u32,
    entries: HashMap<String, CacheEntry>,
}

static CACHE: LazyLock<Mutex<Option<CacheFile>>> = LazyLock::new(|| Mutex::new(None));

fn cache_path() -> PathBuf {
    crate::config::get_app_config_dir().join("usage-cache.json")
}

fn load_cache_file() -> CacheFile {
    std::fs::read_to_string(cache_path())
        .ok()
        .and_then(|text| serde_json::from_str::<CacheFile>(&text).ok())
        .filter(|file| file.version == CACHE_VERSION)
        .unwrap_or_else(|| CacheFile {
            version: CACHE_VERSION,
            entries: HashMap::new(),
        })
}

fn cache_key(provider_id: &str, source_path: &str) -> String {
    format!("{provider_id}\t{source_path}")
}

/// 统计全部会话的用量。同一时间只跑一次，后到的调用等前一次跑完再用它的缓存。
pub fn collect(sessions: &[SessionMeta]) -> Vec<SessionUsage> {
    let mut guard = CACHE.lock_recover();
    let cache = guard.get_or_insert_with(load_cache_file);

    struct Job<'a> {
        session: &'a SessionMeta,
        source_path: &'a str,
        key: String,
        fingerprint: Option<StoredFingerprint>,
    }

    let mut jobs = Vec::new();
    let mut ready: HashMap<String, Vec<UsageBucket>> = HashMap::new();
    for session in sessions {
        let Some(source_path) = session.source_path.as_deref() else {
            continue;
        };
        let key = cache_key(&session.provider_id, source_path);
        let fingerprint = content::validate_source(&session.provider_id, source_path)
            .ok()
            .and_then(|source| cache::source_fingerprint(&source).ok())
            .map(StoredFingerprint::from);
        match (cache.entries.get(&key), &fingerprint) {
            (Some(entry), Some(fp)) if entry.fingerprint == *fp => {
                ready.insert(key, entry.buckets.clone());
            }
            _ => jobs.push(Job {
                session,
                source_path,
                key,
                fingerprint,
            }),
        }
    }

    let computed: Mutex<Vec<(usize, Vec<UsageBucket>)>> = Mutex::new(Vec::new());
    let next = AtomicUsize::new(0);
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(1, 8)
        .min(jobs.len().max(1));
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let index = next.fetch_add(1, Ordering::Relaxed);
                let Some(job) = jobs.get(index) else { break };
                let Ok(source) =
                    content::validate_source(&job.session.provider_id, job.source_path)
                else {
                    continue;
                };
                let Ok(messages) =
                    super::load_messages(&source.provider_id, &source.load_path())
                else {
                    continue;
                };
                let fallback = job.session.last_active_at.or(job.session.created_at);
                let buckets = summarize(&job.session.provider_id, &messages, fallback);
                computed.lock_recover().push((index, buckets));
            });
        }
    });

    let mut changed = false;
    for (index, buckets) in computed.into_inner().unwrap_or_default() {
        let job = &jobs[index];
        if let Some(fingerprint) = job.fingerprint.clone() {
            cache.entries.insert(
                job.key.clone(),
                CacheEntry {
                    fingerprint,
                    buckets: buckets.clone(),
                },
            );
            changed = true;
        }
        ready.insert(job.key.clone(), buckets);
    }

    let live: HashSet<&String> = ready.keys().collect();
    let before = cache.entries.len();
    cache.entries.retain(|key, _| live.contains(key));
    changed |= cache.entries.len() != before;
    if changed {
        if let Ok(text) = serde_json::to_string(&*cache) {
            let _ = crate::config::write_text_file(&cache_path(), &text);
        }
    }
    drop(guard);

    sessions
        .iter()
        .filter_map(|session| {
            let source_path = session.source_path.as_deref()?;
            let buckets = ready.remove(&cache_key(&session.provider_id, source_path))?;
            (!buckets.is_empty()).then(|| SessionUsage {
                provider_id: session.provider_id.clone(),
                session_id: session.session_id.clone(),
                source_path: source_path.to_string(),
                title: session.title.clone().or_else(|| session.summary.clone()),
                project_dir: session.project_dir.clone(),
                buckets,
            })
        })
        .collect()
}

/// Codex / Gemini 记录的输入 token 包含缓存命中（OpenAI 口径），其余 Agent 不包含
fn input_includes_cache(provider_id: &str) -> bool {
    matches!(provider_id, "codex" | "gemini")
}

/// Gemini 的思考 token 不计入输出，但按输出价收费
fn reasoning_billed_separately(provider_id: &str) -> bool {
    provider_id == "gemini"
}

pub(crate) fn summarize(
    provider_id: &str,
    messages: &[SessionMessage],
    fallback_ts: Option<i64>,
) -> Vec<UsageBucket> {
    let mut buckets: HashMap<(i64, String), UsageBucket> = HashMap::new();
    for message in messages {
        let Some(meta) = &message.meta else { continue };
        let cache_read = meta.cache_read_tokens.unwrap_or(0);
        let cache_write = meta.cache_write_tokens.unwrap_or(0);
        let mut input = meta.input_tokens.unwrap_or(0);
        if input_includes_cache(provider_id) {
            input = input.saturating_sub(cache_read);
        }
        let mut output = meta.output_tokens.unwrap_or(0);
        if reasoning_billed_separately(provider_id) {
            output += meta.reasoning_tokens.unwrap_or(0);
        }
        if input + output + cache_read + cache_write == 0 && meta.cost_usd.is_none() {
            continue;
        }
        let Some(ts) = message.ts.or(fallback_ts) else {
            continue;
        };
        let hour = ts - ts.rem_euclid(HOUR_MS);
        let model = meta.model.clone().unwrap_or_default();
        let bucket = buckets
            .entry((hour, model.clone()))
            .or_insert_with(|| UsageBucket {
                hour,
                model: model.clone(),
                ..UsageBucket::default()
            });
        bucket.requests += 1;
        bucket.input_tokens += input;
        bucket.output_tokens += output;
        bucket.cache_read_tokens += cache_read;
        bucket.cache_write_tokens += cache_write;
        match meta.cost_usd {
            Some(cost) => bucket.cost_usd += cost,
            None => match price_for(&model) {
                Some((pi, po, pr, pw)) => {
                    bucket.cost_usd += (input as f64 * pi
                        + output as f64 * po
                        + cache_read as f64 * pr
                        + cache_write as f64 * pw)
                        / 1_000_000.0;
                }
                None => bucket.unpriced_requests += 1,
            },
        }
    }
    let mut list: Vec<UsageBucket> = buckets.into_values().collect();
    list.sort_by(|a, b| a.hour.cmp(&b.hour).then_with(|| a.model.cmp(&b.model)));
    list
}

// ─── 价格匹配 ─────────────────────────────────────────────────────────────

type Price = (f64, f64, f64, f64);

struct Catalog {
    exact: HashMap<&'static str, Price>,
    /// 表里模型 id 在每个 `-` 处截出的前缀 → 最短的那个模型的价格
    prefixes: HashMap<String, Price>,
}

static CATALOG: LazyLock<Catalog> = LazyLock::new(|| {
    let mut rows: Vec<_> = MODEL_PRICING.iter().collect();
    rows.sort_by_key(|row| row.0.len());
    let mut catalog = Catalog {
        exact: HashMap::new(),
        prefixes: HashMap::new(),
    };
    for &&(model, pi, po, pr, pw) in &rows {
        let price = (pi, po, pr, pw);
        catalog.exact.entry(model).or_insert(price);
        for (at, _) in model.match_indices('-') {
            catalog
                .prefixes
                .entry(model[..at].to_string())
                .or_insert(price);
        }
    }
    catalog
});

pub(crate) fn price_for(model: &str) -> Option<Price> {
    let lower = model.trim().to_ascii_lowercase();
    if lower.ends_with(":free") || lower.ends_with("-free") {
        return Some((0.0, 0.0, 0.0, 0.0));
    }
    let catalog = &*CATALOG;
    pricing_candidates(model).into_iter().find_map(|candidate| {
        catalog
            .exact
            .get(candidate.as_str())
            .or_else(|| catalog.prefixes.get(&candidate))
            .copied()
    })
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session_manager::model::MessageMeta;

    fn assistant(ts: i64, meta: MessageMeta) -> SessionMessage {
        SessionMessage {
            role: "assistant".into(),
            ts: Some(ts),
            meta: Some(meta),
            ..SessionMessage::default()
        }
    }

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
    fn buckets_by_hour_and_model_and_estimates_cost() {
        let base = 1_790_000_000_000_i64 - 1_790_000_000_000_i64.rem_euclid(HOUR_MS);
        let messages = vec![
            assistant(
                base + 1_000,
                MessageMeta {
                    model: Some("claude-opus-5-5".into()),
                    input_tokens: Some(1_000_000),
                    output_tokens: Some(1_000_000),
                    ..MessageMeta::default()
                },
            ),
            assistant(
                base + 2_000,
                MessageMeta {
                    model: Some("claude-opus-5-5".into()),
                    output_tokens: Some(10),
                    cost_usd: Some(0.5),
                    ..MessageMeta::default()
                },
            ),
            assistant(
                base + HOUR_MS,
                MessageMeta {
                    model: Some("mystery".into()),
                    output_tokens: Some(5),
                    ..MessageMeta::default()
                },
            ),
        ];
        let buckets = summarize("claude", &messages, None);
        assert_eq!(buckets.len(), 2);
        let (pi, po, _, _) = price_for("claude-opus-5-5").unwrap();
        assert_eq!(buckets[0].hour, base);
        assert_eq!(buckets[0].requests, 2);
        assert!((buckets[0].cost_usd - (pi + po + 0.5)).abs() < 1e-9);
        assert_eq!(buckets[1].unpriced_requests, 1);
    }

    #[test]
    fn openai_style_input_excludes_cache_hits() {
        let messages = vec![assistant(
            1_000,
            MessageMeta {
                model: Some("gpt-5.6-sol".into()),
                input_tokens: Some(100),
                cache_read_tokens: Some(80),
                output_tokens: Some(1),
                ..MessageMeta::default()
            },
        )];
        assert_eq!(summarize("codex", &messages, None)[0].input_tokens, 20);
        assert_eq!(summarize("claude", &messages, None)[0].input_tokens, 100);
    }
}
