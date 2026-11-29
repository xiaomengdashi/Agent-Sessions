//! 会话解析器用到的用量统计纯函数（耗时校验、token 计数）。

pub mod session_usage {
    const MIN_PLAUSIBLE_LATENCY_MS: i64 = 100;
    const MAX_PLAUSIBLE_LATENCY_MS: i64 = 60 * 60 * 1000;

    pub(crate) fn estimated_latency_ms(start_ms: i64, end_ms: i64) -> Option<i64> {
        let latency = end_ms.checked_sub(start_ms)?;
        (MIN_PLAUSIBLE_LATENCY_MS..=MAX_PLAUSIBLE_LATENCY_MS)
            .contains(&latency)
            .then_some(latency)
    }
}

pub mod session_usage_codebuddy {
    use serde_json::Value;

    #[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
    pub(crate) struct TokenCounts {
        pub input: u64,
        pub output: u64,
        pub cache_read: u64,
        pub cache_write: u64,
        pub reasoning: u64,
    }

    fn number(value: &Value, pointer: &str) -> u64 {
        value.pointer(pointer).and_then(Value::as_u64).unwrap_or(0)
    }

    pub(crate) fn token_counts(provider_data: &Value) -> Option<TokenCounts> {
        if let Some(raw) = provider_data.get("rawUsage").filter(|v| v.is_object()) {
            let prompt = number(raw, "/prompt_tokens");
            let cache_read = [
                "/prompt_cache_hit_tokens",
                "/cache_read_input_tokens",
                "/cached_tokens",
                "/prompt_tokens_details/cached_tokens",
            ]
            .iter()
            .map(|pointer| number(raw, pointer))
            .max()
            .unwrap_or(0);
            let cache_write = number(raw, "/prompt_cache_write_tokens")
                .max(number(raw, "/cache_creation_input_tokens"));
            let reasoning = number(raw, "/completion_thinking_tokens")
                .max(number(raw, "/completion_tokens_details/reasoning_tokens"));
            return Some(TokenCounts {
                input: prompt.saturating_sub(cache_read.saturating_add(cache_write)),
                output: number(raw, "/completion_tokens"),
                cache_read,
                cache_write,
                reasoning,
            });
        }
        let usage = provider_data.get("usage").filter(|v| v.is_object())?;
        let prompt = number(usage, "/inputTokens");
        let cache_read = usage
            .get("inputTokensDetails")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|detail| number(detail, "/cached_tokens"))
            .sum::<u64>();
        let reasoning = usage
            .get("outputTokensDetails")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|detail| number(detail, "/reasoning_tokens"))
            .sum::<u64>();
        Some(TokenCounts {
            input: prompt.saturating_sub(cache_read),
            output: number(usage, "/outputTokens"),
            cache_read,
            cache_write: 0,
            reasoning,
        })
    }

    fn strip_custom_prefix(model: &str) -> &str {
        match model.split_once(':') {
            Some((prefix, id)) if prefix.starts_with("custom-") && !id.trim().is_empty() => {
                id.trim()
            }
            _ => model,
        }
    }

    pub(crate) fn request_model(provider_data: &Value) -> Option<String> {
        ["requestModelId", "model"]
            .iter()
            .find_map(|key| provider_data.get(*key).and_then(Value::as_str))
            .map(|model| strip_custom_prefix(model.trim()))
            .filter(|model| !model.is_empty())
            .map(str::to_string)
    }
}
