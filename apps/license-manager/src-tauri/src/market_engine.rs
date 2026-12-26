// =============================================================================
// StockStudio Pro License Manager — Market Insight Ingestion, Cumulative Merge,
// 3-Month Lag Calendar Intelligence, Asset Creator Tool Matcher & AI Engine
//
// Capabilities:
// 1. Tolerant multi-CSV parsing (unescaped quotes & 4-column provider quirks).
// 2. Multi-agency URL keyword extraction (Adobe Stock, Vecteezy, Magnific, etc.).
// 3. Permanent multi-layer 21+ / Adult blocking (zero persistence, count-only).
// 4. Cumulative Append-Merge (`append` vs `replace`) across historical uploads:
//    tracks `batch_appearances`, `first_seen_at`, `last_seen_at`, `trend_direction`
//    (new / breakout / rising / stable / cooling / historical) with gentle time-decay.
// 5. 3-Month Lag Calendar Intelligence: prevents contributors from chasing
//    already-passed holidays captured in 3-month trailing CSVs while boosting
//    Evergreen & Upcoming Peak (6–12 weeks ahead) opportunities.
// 6. Dynamic `Asset Creator` Tool Recommendation (`Background`, `Mascot`, `Pattern`,
//    plus any live custom Studio Tools configured in License Manager).
// 7. Dual AI Provider Support: Google Gemini API (Multi-Key Free/Paid rotation)
//    AND Local Ollama (loopback), with deterministic domain fallback.
// =============================================================================

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Read, Write};
use std::path::Path;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use chrono::{Datelike, Utc};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

const MAX_CHUNK_CHARS: usize = 360_000;
const DEFAULT_OLLAMA_BASE_URL: &str = "http://127.0.0.1:11434";
const DEFAULT_GEMINI_MODEL: &str = "gemini-2.5-flash";

// =============================================================================
// Public Snapshot Schema (Backward-Compatible with v1 via #[serde(default)])
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketDatasetAudit {
    pub source_file_count: usize,
    pub raw_row_count: usize,
    pub blocked_adult_count: usize,
    pub invalid_row_count: usize,
    pub deduplicated_count: usize,
    pub final_keyword_count: usize,
    pub ai_enriched_count: usize,
    #[serde(default)]
    pub retained_historical_count: usize,
    #[serde(default)]
    pub multi_batch_verified_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketDatasetOverview {
    pub total_keywords: usize,
    pub hidden_gem_count: usize,
    pub high_traffic_count: usize,
    pub measured_traffic_count: usize,
    pub trademark_risk_count: usize,
    pub seasonal_count: usize,
    pub evergreen_count: usize,
    pub topic_count: usize,
    #[serde(default = "default_one_u32")]
    pub cumulative_batches: u32,
    #[serde(default = "default_lag_months")]
    pub data_lag_months: u8,
    #[serde(default)]
    pub multi_batch_verified_count: usize,
    #[serde(default)]
    pub build_now_count: usize,
    #[serde(default)]
    pub upcoming_peak_count: usize,
    pub market_summary: String,
    pub recommended_focus: String,
    pub caution_area: String,
}

fn default_one_u32() -> u32 {
    1
}

fn default_lag_months() -> u8 {
    3
}

fn default_trend_direction() -> String {
    "new".to_string()
}

fn default_action_verdict() -> String {
    "evergreen_safe".to_string()
}

fn default_action_label() -> String {
    "Evergreen Safe".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketTopicCluster {
    pub id: String,
    pub name: String,
    pub keyword_count: usize,
    pub hidden_gem_count: usize,
    pub avg_opportunity_score: u8,
    pub avg_traffic: Option<f64>,
    pub seasonality: String,
    pub top_keywords: Vec<String>,
    pub creative_direction: String,
    #[serde(default)]
    pub recommended_tool_id: Option<String>,
    #[serde(default)]
    pub recommended_tool_name: Option<String>,
    #[serde(default = "default_action_label")]
    pub action_label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketKeywordItem {
    pub id: String,
    pub keyword: String,
    pub source_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_url: Option<String>,
    pub provider_classification: Option<String>,
    pub traffic_raw: Option<String>,
    pub traffic_value: Option<f64>,
    pub share_hint_raw: Option<String>,
    pub demand_raw: Option<String>,
    pub demand_value: Option<f64>,
    pub supply_raw: Option<String>,
    pub supply_value: Option<f64>,
    pub source_count: u32,
    pub opportunity_score: u8,
    pub confidence_score: u8,
    pub competition_hint: String,
    pub topic_id: String,
    pub topic_name: String,
    pub intent_type: String,
    pub seasonality: String,
    pub trademark_risk: bool,
    pub why_it_matters: String,
    pub creative_angles: Vec<String>,
    pub buyer_use_case: String,
    pub recommended_asset_type: String,
    pub related_keywords: Vec<String>,
    pub risk_note: Option<String>,
    pub ai_enriched: bool,

    // Cumulative Time-Series & Zero-Interpretation Creator Action Fields
    #[serde(default = "default_one_u32")]
    pub batch_appearances: u32,
    #[serde(default)]
    pub first_seen_at: Option<String>,
    #[serde(default)]
    pub last_seen_at: Option<String>,
    #[serde(default)]
    pub previous_traffic_value: Option<f64>,
    #[serde(default = "default_trend_direction")]
    pub trend_direction: String,
    #[serde(default = "default_action_verdict")]
    pub action_verdict: String,
    #[serde(default = "default_action_label")]
    pub action_label: String,
    #[serde(default)]
    pub peak_months: Vec<u8>,
    #[serde(default)]
    pub recommended_tool_id: Option<String>,
    #[serde(default)]
    pub recommended_tool_name: Option<String>,
    #[serde(default)]
    pub recommended_tool_reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketForecastKeywordPick {
    pub keyword_id: String,
    pub keyword: String,
    pub opportunity_score: u8,
    pub batch_appearances: u32,
    pub signal_label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_url: Option<String>,
    #[serde(default)]
    pub recommended_tool_id: Option<String>,
    #[serde(default)]
    pub recommended_tool_name: Option<String>,
    #[serde(default)]
    pub is_evergreen_momentum: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketMonthlyForecast {
    pub month_offset: u8,
    pub target_year: i32,
    pub target_month: u8,
    pub month_label: String,
    pub upload_window_badge: String,
    pub lead_time_advice: String,
    pub demand_score: u8,
    pub matched_csv_count: usize,
    pub hidden_gem_count: usize,
    pub calendar_events: Vec<String>,
    pub top_csv_picks: Vec<MarketForecastKeywordPick>,
    #[serde(default)]
    pub recommended_tool_id: Option<String>,
    #[serde(default)]
    pub recommended_tool_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketDatasetSnapshot {
    pub schema_version: u32,
    pub batch_id: String,
    pub agency_id: String,
    pub agency_name: String,
    pub category_id: String,
    pub category_name: String,
    pub published_at: String,
    pub ai_model_used: Option<String>,
    pub audit: MarketDatasetAudit,
    pub overview: MarketDatasetOverview,
    pub topics: Vec<MarketTopicCluster>,
    #[serde(default)]
    pub forecast_3m: Vec<MarketMonthlyForecast>,
    pub keywords: Vec<MarketKeywordItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CsvInputSource {
    pub file_name: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudioToolBrief {
    pub id: String,
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub help_description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OllamaStatusDto {
    pub online: bool,
    pub base_url: String,
    pub models: Vec<String>,
    pub recommended_model: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeminiKeyPoolStatusDto {
    pub configured: bool,
    pub key_count: usize,
    pub masked_keys: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreparedPublishBundle {
    pub snapshot: MarketDatasetSnapshot,
    pub sha256_hex: String,
    pub compressed_bytes: usize,
    pub chunks: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ProcessCsvBatchOptions {
    pub agency_id: String,
    pub agency_name: String,
    pub category_id: String,
    pub category_name: String,
    /// `"append"` (default — accumulates with `previous_snapshot`) or `"replace"`
    pub merge_mode: String,
    /// Trailing lag of uploaded CSV data in months (default `3`)
    pub data_lag_months: u8,
    /// `"gemini"` | `"ollama"` | `"none"`
    pub ai_provider: String,
    pub gemini_api_keys: Vec<String>,
    pub gemini_model: Option<String>,
    pub ollama_base_url: Option<String>,
    pub ollama_model: Option<String>,
    pub max_ai_keywords: Option<usize>,
    pub available_tools: Vec<StudioToolBrief>,
    /// Override reference year/month for deterministic unit tests
    pub reference_year_month: Option<(i32, u32)>,
}

pub fn default_studio_tool_briefs() -> Vec<StudioToolBrief> {
    vec![
        StudioToolBrief {
            id: "photostock-pro".to_string(),
            name: "PhotoStock Pro".to_string(),
            description: "PhotoStock Pro creates realistic stock photos with Google Flow."
                .to_string(),
            help_description: "PhotoStock Pro membuat foto stok realistis dengan Google Flow."
                .to_string(),
        },
        StudioToolBrief {
            id: "groundstock-pro".to_string(),
            name: "GroundStock Pro".to_string(),
            description: "Makes themed background images for stock agencies.".to_string(),
            help_description: "Membuat gambar background bertema untuk agensi stok.".to_string(),
        },
        StudioToolBrief {
            id: "elementstock-pro".to_string(),
            name: "ElementStock Pro".to_string(),
            description: "Makes isolated design elements as transparent PNG.".to_string(),
            help_description: "Membuat elemen desain tanpa latar sebagai PNG transparan."
                .to_string(),
        },
        StudioToolBrief {
            id: "renderstock-pro".to_string(),
            name: "RenderStock Pro".to_string(),
            description: "Makes 3D style illustrations for stock agencies.".to_string(),
            help_description:
                "Membuat ilustrasi bergaya 3D untuk agensi stok, berupa adegan penuh atau benda tunggal tanpa latar."
                    .to_string(),
        },
        StudioToolBrief {
            id: "fusionstock".to_string(),
            name: "FusionStock".to_string(),
            description: "Makes photo manipulation posters for stock agencies.".to_string(),
            help_description: "Membuat poster photo manipulation untuk agensi stok.".to_string(),
        },
    ]
}

// =============================================================================
// Layer 1–3: Permanent 21+ / Adult / Pornographic Content Safety Filter
// =============================================================================

const ADULT_EXACT_TOKENS: &[&str] = &[
    "porn",
    "porno",
    "pornography",
    "pornographic",
    "xxx",
    "nsfw",
    "hentai",
    "ecchi",
    "ahegao",
    "erotic",
    "erotica",
    "sex",
    "sexual",
    "sexy",
    "sexiest",
    "nude",
    "nudes",
    "nudity",
    "naked",
    "topless",
    "bottomless",
    "cleavage",
    "boobs",
    "boob",
    "breasts",
    "tits",
    "titties",
    "nipple",
    "nipples",
    "areola",
    "buttocks",
    "booty",
    "twerk",
    "asshole",
    "vagina",
    "vulva",
    "clitoris",
    "penis",
    "phallus",
    "dildo",
    "vibrator",
    "masturbation",
    "masturbate",
    "orgasm",
    "blowjob",
    "handjob",
    "cum",
    "cumshot",
    "fetish",
    "bdsm",
    "bondage",
    "dominatrix",
    "stripper",
    "striptease",
    "escort",
    "prostitute",
    "prostitution",
    "brothel",
    "hooker",
    "camgirl",
    "onlyfans",
    "playboy",
    "milf",
    "dilf",
    "twink",
    "threesome",
    "orgy",
    "incest",
    "rape",
    "molest",
    "lolita",
    "shota",
    "lingerie",
    "underwear",
    "underpants",
    "panties",
    "thong",
    "gstring",
    "bra",
    "bras",
    "balconette",
    "corset",
    "boudoir",
    "pinup",
    "busty",
    "sensual",
    "seductive",
    "provocative",
    "kamasutra",
    "bokep",
    "bugil",
    "telanjang",
    "mesum",
    "dewasa",
    "pelacur",
    "payudara",
    "kelamin",
    "ngentot",
    "memek",
    "kontol",
    "teen",
    "teens",
    "female",
    "females",
    "lesbian",
    "lesbians",
    "hot",
    "mom",
    "moms",
];

const ADULT_PHRASES: &[&str] = &[
    "hot girl",
    "hot woman",
    "hot women",
    "hot babe",
    "bikini girl",
    "bikini model",
    "bikini woman",
    "push up bra",
    "super push up",
    "adult only",
    "18 plus",
    "21 plus",
    "red light district",
    "pole dance",
    "pole dancer",
    "lap dance",
    "sex toy",
    "sex shop",
    "love hotel",
    "one night stand",
    "sugar daddy",
    "sugar baby",
];

const INVALID_NOISE_KEYWORDS: &[&str] = &[
    "not available",
    "unavailable",
    "undefined",
    "null",
    "none",
    "n a",
    "na",
    "error",
    "404",
    "index",
    "home",
    "login",
    "sign in",
    "signup",
    "register",
    "pricing",
    "checkout",
    "account",
    "search",
];

fn normalize_leetspeak_token(token: &str) -> String {
    token
        .chars()
        .map(|ch| match ch {
            '0' => 'o',
            '1' => 'i',
            '3' => 'e',
            '4' => 'a',
            '5' => 's',
            '@' => 'a',
            '$' => 's',
            _ => ch,
        })
        .collect()
}

pub fn is_unsafe_adult_content(keyword: &str, raw_url: &str) -> bool {
    let combined = format!(
        "{} {}",
        keyword.to_ascii_lowercase(),
        raw_url.to_ascii_lowercase()
    );

    let cleaned: String = combined
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect();
    let normalized_space = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");

    for phrase in ADULT_PHRASES {
        if normalized_space.contains(phrase) {
            return true;
        }
    }

    let adult_set: HashSet<&str> = ADULT_EXACT_TOKENS.iter().copied().collect();
    for raw_tok in normalized_space.split_whitespace() {
        if adult_set.contains(raw_tok) {
            return true;
        }
        if raw_tok.chars().any(|c| c.is_ascii_digit())
            && raw_tok.chars().any(|c| c.is_ascii_alphabetic())
        {
            let de_leeted = normalize_leetspeak_token(raw_tok);
            if adult_set.contains(de_leeted.as_str()) {
                return true;
            }
        }
    }

    false
}

// =============================================================================
// Tolerant CSV Line Splitting & Multi-Agency URL Keyword Extraction
// =============================================================================

pub fn split_provider_csv_fields(line: &str) -> Vec<String> {
    let trimmed = line.trim().trim_start_matches('\u{feff}');
    if trimmed.is_empty() {
        return Vec::new();
    }

    if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.contains("\",\"") {
        let inner = &trimmed[1..trimmed.len() - 1];
        return inner
            .split("\",\"")
            .map(|field| field.replace("\"\"", "\"").trim().to_string())
            .collect();
    }

    let mut fields = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let chars: Vec<char> = trimmed.chars().collect();
    let mut idx = 0;

    while idx < chars.len() {
        let ch = chars[idx];
        if ch == '"' {
            if in_quotes && idx + 1 < chars.len() && chars[idx + 1] == '"' {
                current.push('"');
                idx += 2;
                continue;
            }
            if !in_quotes && current.is_empty() {
                in_quotes = true;
                idx += 1;
                continue;
            }
            if in_quotes && (idx + 1 == chars.len() || chars[idx + 1] == ',') {
                in_quotes = false;
                idx += 1;
                continue;
            }
            current.push(ch);
        } else if ch == ',' && !in_quotes {
            fields.push(current.trim().to_string());
            current.clear();
        } else {
            current.push(ch);
        }
        idx += 1;
    }
    fields.push(current.trim().to_string());
    fields
}

fn percent_decode_plus(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
            out.push(bytes[i]);
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

pub fn normalize_keyword_phrase(raw: &str) -> String {
    let decoded = percent_decode_plus(raw);
    let cleaned: String = decoded
        .chars()
        .map(|ch| match ch {
            '"' | '\'' | '`' | '“' | '”' | '‘' | '’' => ' ',
            '-' | '_' | '/' | '+' | '|' | ':' | ';' | ',' | '.' | '(' | ')' | '[' | ']' => ' ',
            c if c.is_alphanumeric() || c.is_whitespace() => c.to_lowercase().next().unwrap_or(c),
            _ => ' ',
        })
        .collect();

    let mut words: Vec<&str> = cleaned.split_whitespace().collect();
    if words.len() > 6 && words.ends_with(&["free", "vector"]) {
        words.truncate(words.len() - 2);
    }
    if words.len() > 16 {
        words.truncate(16);
    }
    words.join(" ")
}

fn strip_leading_numeric_id(slug: &str) -> &str {
    let trimmed = slug.trim_matches('/');
    if let Some((prefix, rest)) = trimmed.split_once('-') {
        if !prefix.is_empty() && prefix.chars().all(|c| c.is_ascii_digit()) && !rest.is_empty() {
            return rest;
        }
    }
    trimmed
}

pub fn extract_keyword_from_url_or_text(raw: &str) -> Option<(String, String)> {
    let trimmed = raw.trim().trim_matches('"').trim();
    if trimmed.is_empty() {
        return None;
    }

    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        let kw = normalize_keyword_phrase(trimmed);
        return validate_clean_keyword(kw).map(|valid| (valid, "direct_keyword".to_string()));
    }

    let sanitized_url = trimmed.replace('"', "");

    if let Ok(parsed) = Url::parse(&sanitized_url) {
        for (key, val) in parsed.query_pairs() {
            let k_lower = key.to_ascii_lowercase();
            if matches!(
                k_lower.as_str(),
                "k" | "q" | "search" | "query" | "term" | "keyword" | "words" | "prompt"
            ) {
                let candidate = normalize_keyword_phrase(&val);
                if let Some(valid) = validate_clean_keyword(candidate) {
                    return Some((valid, "search_query".to_string()));
                }
            }
        }

        let segments: Vec<&str> = parsed
            .path_segments()
            .map(|s| s.filter(|seg| !seg.is_empty()).collect())
            .unwrap_or_default();

        if segments.len() >= 2 {
            let first = segments[0].to_ascii_lowercase();
            let last_raw = segments[segments.len() - 1];
            let last_no_ext = last_raw
                .strip_suffix(".html")
                .or_else(|| last_raw.strip_suffix(".htm"))
                .unwrap_or(last_raw);

            if first == "calendar" {
                let kw = normalize_keyword_phrase(last_no_ext);
                if let Some(valid) = validate_clean_keyword(kw) {
                    return Some((valid, "calendar_event".to_string()));
                }
            }

            if first.starts_with("free-") || first == "search" || first == "tag" || first == "topic"
            {
                let kw = normalize_keyword_phrase(last_no_ext);
                if let Some(valid) = validate_clean_keyword(kw) {
                    return Some((valid, "search_query".to_string()));
                }
            }

            if matches!(
                first.as_str(),
                "vector-art"
                    | "photo"
                    | "photos"
                    | "video"
                    | "videos"
                    | "png"
                    | "illustration"
                    | "illustrations"
                    | "prompt"
                    | "prompts"
            ) {
                let without_id = strip_leading_numeric_id(last_no_ext);
                let kw = normalize_keyword_phrase(without_id);
                if let Some(valid) = validate_clean_keyword(kw) {
                    return Some((valid, "asset_slug".to_string()));
                }
            }
        }

        if let Some(last_raw) = segments.last() {
            let without_id = strip_leading_numeric_id(last_raw);
            let kw = normalize_keyword_phrase(without_id);
            if let Some(valid) = validate_clean_keyword(kw) {
                return Some((valid, "url_slug".to_string()));
            }
        }
    }

    if let Some(idx) = sanitized_url.find("?k=") {
        let rest = &sanitized_url[idx + 3..];
        let end = rest.find('&').unwrap_or(rest.len());
        let kw = normalize_keyword_phrase(&rest[..end]);
        if let Some(valid) = validate_clean_keyword(kw) {
            return Some((valid, "search_query".to_string()));
        }
    }

    None
}

fn validate_clean_keyword(kw: String) -> Option<String> {
    let trimmed = kw.trim();
    if trimmed.len() < 2 || INVALID_NOISE_KEYWORDS.contains(&trimmed) {
        return None;
    }
    if trimmed.chars().all(|c| c.is_ascii_digit()) {
        if let Ok(year) = trimmed.parse::<u32>() {
            if (2020..=2035).contains(&year) {
                return Some(trimmed.to_string());
            }
        }
        return None;
    }
    if !trimmed.chars().any(|c| c.is_alphabetic()) {
        return None;
    }
    Some(trimmed.to_string())
}

pub fn extract_clean_source_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches('"').trim();
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return None;
    }
    let sanitized = trimmed.replace('"', "");
    let parsed = Url::parse(&sanitized).ok()?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return None;
    }
    if parsed.host_str().is_none() || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    if is_unsafe_adult_content("", parsed.as_str()) {
        return None;
    }
    Some(parsed.as_str().to_string())
}

// =============================================================================
// Metric Parsing, Trademark Detection, Calendar Lag & Tool Recommendation
// =============================================================================

fn parse_numeric_metric(raw: &str) -> Option<f64> {
    let trimmed = raw.trim().trim_matches('"').trim();
    if trimmed.is_empty() || trimmed.starts_with('<') || trimmed.starts_with('>') {
        return None;
    }
    let cleaned = trimmed.replace(',', "").replace(' ', "");
    let lower = cleaned.to_ascii_lowercase();
    if let Some(k_str) = lower.strip_suffix('k') {
        return k_str.parse::<f64>().ok().map(|v| v * 1_000.0);
    }
    if let Some(m_str) = lower.strip_suffix('m') {
        return m_str.parse::<f64>().ok().map(|v| v * 1_000_000.0);
    }
    let stripped_pct = lower.strip_suffix('%').unwrap_or(&lower);
    stripped_pct
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite() && *v >= 0.0)
}

fn classify_traffic_cell(raw: &str) -> (Option<f64>, Option<String>, Option<String>) {
    let trimmed = raw.trim().trim_matches('"').trim();
    if trimmed.is_empty() || trimmed == "-" {
        return (None, None, None);
    }
    if let Some(num) = parse_numeric_metric(trimmed) {
        return (Some(num), Some(trimmed.to_string()), None);
    }
    let lower = trimmed.to_ascii_lowercase();
    let canonical_label = if lower.contains("hidden gem") || lower == "gem" {
        "Hidden Gem".to_string()
    } else if lower.contains("high traffic") || lower == "high" || lower == "very high" {
        "High Traffic".to_string()
    } else if lower.contains("trending") || lower.contains("breakout") {
        "Trending".to_string()
    } else if lower.contains("low competition") {
        "Low Competition".to_string()
    } else {
        trimmed.to_string()
    };
    (None, Some(trimmed.to_string()), Some(canonical_label))
}

const TRADEMARK_TOKENS_AND_PHRASES: &[&str] = &[
    "instagram",
    "whatsapp",
    "facebook",
    "tiktok",
    "youtube",
    "linkedin",
    "snapchat",
    "telegram",
    "pinterest",
    "twitter",
    "google",
    "apple",
    "microsoft",
    "amazon",
    "netflix",
    "spotify",
    "canva",
    "freepik",
    "vecteezy",
    "shutterstock",
    "adobe",
    "disney",
    "pixar",
    "marvel",
    "avengers",
    "spider man",
    "spiderman",
    "batman",
    "superman",
    "iron man",
    "hello kitty",
    "sanrio",
    "pokemon",
    "pikachu",
    "naruto",
    "one piece",
    "dragon ball",
    "minecraft",
    "roblox",
    "fortnite",
    "freefire",
    "free fire",
    "pubg",
    "valorant",
    "nintendo",
    "playstation",
    "xbox",
    "nike",
    "adidas",
    "puma",
    "gucci",
    "louis vuitton",
    "chanel",
    "starbucks",
    "mcdonalds",
    "coca cola",
    "pepsi",
    "ferrari",
    "lamborghini",
    "porsche",
    "bmw",
    "mercedes",
    "tesla",
    "fifa",
    "uefa",
    "olympic",
    "olympics",
    "nba",
    "ipl",
    "chennai super kings",
    "mumbai indians",
    "rcb",
    "fssai",
    "barbie",
    "lego",
    "harry potter",
    "star wars",
];

fn contains_word_bounded_ascii(haystack: &str, needle: &str) -> bool {
    let h = haystack.as_bytes();
    let n = needle.as_bytes();
    if n.is_empty() || h.len() < n.len() {
        return false;
    }
    let mut start = 0usize;
    while let Some(rel) = haystack[start..].find(needle) {
        let idx = start + rel;
        let before_ok = idx == 0 || h[idx - 1] == b' ';
        let end = idx + n.len();
        let after_ok = end == h.len() || h[end] == b' ';
        if before_ok && after_ok {
            return true;
        }
        start = idx + 1;
        if start >= h.len() {
            break;
        }
    }
    false
}

pub fn has_trademark_or_ip_risk(keyword: &str) -> bool {
    let lower = keyword.to_ascii_lowercase();
    for term in TRADEMARK_TOKENS_AND_PHRASES {
        if contains_word_bounded_ascii(&lower, term) {
            return true;
        }
    }
    false
}

fn contains_any_word_or_phrase(kw: &str, terms: &[&str]) -> bool {
    let padded = format!(" {kw} ");
    terms.iter().any(|t| {
        if t.contains(' ') {
            padded.contains(&format!(" {t} "))
        } else {
            kw.split_whitespace()
                .any(|w| w == *t || w.strip_suffix('s') == Some(*t))
        }
    })
}

/// Detects calendar peak months (`1..=12`) for global, cultural & commercial microstock events.
pub fn detect_seasonal_peak_months(kw: &str) -> Vec<u8> {
    let mut months: Vec<u8> = Vec::new();

    if contains_any_word_or_phrase(
        kw,
        &[
            "new year",
            "pongal",
            "winter sale",
            "lunar new year",
            "chinese new year",
            "imlek",
            "republic day",
        ],
    ) {
        months.push(1);
    }
    if contains_any_word_or_phrase(
        kw,
        &[
            "valentine",
            "valentines",
            "carnival",
            "chinese new year",
            "imlek",
            "black history",
        ],
    ) {
        months.push(2);
    }
    if contains_any_word_or_phrase(
        kw,
        &[
            "leprechaun",
            "patrick",
            "ramadan",
            "iftar",
            "eid",
            "lebaran",
            "holi",
            "womens day",
            "international womens",
            "spring equinox",
        ],
    ) {
        months.push(3);
    }
    if contains_any_word_or_phrase(
        kw,
        &[
            "easter",
            "good friday",
            "noboborsho",
            "earth day",
            "songkran",
            "vaisakhi",
            "cherry blossom",
            "tax season",
        ],
    ) {
        months.push(4);
    }
    if contains_any_word_or_phrase(
        kw,
        &[
            "mother mary",
            "mothers day",
            "vesak",
            "waisak",
            "cinco de mayo",
            "labor day",
            "eid al adha",
            "qurban",
            "graduation",
        ],
    ) {
        months.push(5);
    }
    if contains_any_word_or_phrase(
        kw,
        &[
            "yoga day",
            "pride",
            "lgbt",
            "fathers day",
            "environment day",
            "summer solstice",
            "summer vacation",
        ],
    ) {
        months.push(6);
    }
    if contains_any_word_or_phrase(
        kw,
        &[
            "fourth of july",
            "4th of july",
            "usa independence",
            "emoji day",
            "summer camp",
            "tropical summer",
        ],
    ) {
        months.push(7);
    }
    if contains_any_word_or_phrase(
        kw,
        &[
            "independence day india",
            "15th august",
            "17 agustus",
            "hut ri",
            "indonesia independence",
            "onam",
            "krishna",
            "back to school",
        ],
    ) {
        months.push(8);
    }
    if contains_any_word_or_phrase(
        kw,
        &[
            "ganesh",
            "ganpati",
            "mid autumn",
            "mooncake",
            "oktoberfest",
            "autumn equinox",
            "harvest festival",
            "world tourism",
        ],
    ) {
        months.push(9);
    }
    if contains_any_word_or_phrase(
        kw,
        &[
            "halloween",
            "pumpkin",
            "skeleton",
            "scary monster",
            "autumn",
            "durga",
            "navratri",
            "pink ribbon",
            "mental health",
            "cyber security",
        ],
    ) {
        months.push(10);
    }
    if contains_any_word_or_phrase(
        kw,
        &[
            "thanksgiving",
            "turkey",
            "diwali",
            "deepavali",
            "november",
            "black friday",
            "cyber monday",
            "singles day",
            "flash sale",
        ],
    ) {
        months.push(11);
    }
    if contains_any_word_or_phrase(
        kw,
        &[
            "christmas",
            "xmas",
            "santa",
            "reindeer",
            "gingerbread",
            "snowflake",
            "hanukkah",
            "new year eve",
            "winter holiday",
        ],
    ) {
        months.push(12);
    }

    months.sort_unstable();
    months.dedup();
    months
}

pub fn calendar_events_for_month(month: u8) -> (&'static str, &'static [&'static str]) {
    match month {
        1 => (
            "January",
            &[
                "New Year & Goals",
                "Lunar New Year Prep",
                "Winter Sale",
                "Pongal & Republic Day",
            ],
        ),
        2 => (
            "February",
            &[
                "Valentine's Day",
                "Chinese New Year / Imlek",
                "Carnival Season",
                "Ramadan Early Prep",
            ],
        ),
        3 => (
            "March",
            &[
                "Ramadan & Eid / Lebaran",
                "Women's Day",
                "St. Patrick's Day",
                "Holi & Spring Equinox",
            ],
        ),
        4 => (
            "April",
            &[
                "Easter & Good Friday",
                "Earth Day & Eco",
                "Cherry Blossom / Spring",
                "Songkran & Tax Season",
            ],
        ),
        5 => (
            "May",
            &[
                "Mother's Day",
                "Graduation & Wedding",
                "Eid al-Adha & Vesak",
                "Labor Day & Cinco de Mayo",
            ],
        ),
        6 => (
            "June",
            &[
                "Father's Day",
                "World Environment Day",
                "Summer Travel & Solstice",
                "International Yoga Day",
            ],
        ),
        7 => (
            "July",
            &[
                "4th of July (US)",
                "Tropical Summer & Camp",
                "World Emoji Day",
                "Back-to-School Prep",
            ],
        ),
        8 => (
            "August",
            &[
                "Back to School & Campus",
                "Indonesia 17 Agustus",
                "India Independence Day",
                "Onam & Cultural Festivals",
            ],
        ),
        9 => (
            "September",
            &[
                "Autumn & Fall Harvest",
                "Mid-Autumn / Mooncake",
                "Ganesh Chaturthi",
                "Oktoberfest & Q4 Prep",
            ],
        ),
        10 => (
            "October",
            &[
                "Halloween",
                "Pink Ribbon & Mental Health",
                "Durga Puja & Diwali Prep",
                "Cyber Security Month",
            ],
        ),
        11 => (
            "November",
            &[
                "Black Friday & 11.11 Sale",
                "Thanksgiving",
                "Diwali / Deepavali",
                "Christmas Peak Indexing",
            ],
        ),
        _ => (
            "December",
            &[
                "Christmas & Holiday",
                "Winter & Snowflake",
                "Year-End Business Report",
                "New Year's Eve Countdown",
            ],
        ),
    }
}

/// Fast `< 1 ms` 3-Month Forward Demand Forecast combining accumulated CSV signals
/// (traffic, Hidden Gems, multi-wave momentum) with the 12-month Commercial Event Calendar.
pub fn build_three_month_forecast(
    keywords: &[MarketKeywordItem],
    ref_year: i32,
    ref_month: u32,
) -> Vec<MarketMonthlyForecast> {
    let base_m0 = (ref_month.clamp(1, 12) - 1) as i32;

    let mut evergreen_pool: Vec<&MarketKeywordItem> = keywords
        .iter()
        .filter(|k| {
            !k.trademark_risk
                && k.peak_months.is_empty()
                && k.action_verdict != "off_season_hold"
                && k.action_verdict != "skip_ip_risk"
        })
        .collect();
    evergreen_pool.sort_by(|a, b| {
        let a_mom = matches!(a.trend_direction.as_str(), "breakout" | "rising");
        let b_mom = matches!(b.trend_direction.as_str(), "breakout" | "rising");
        let a_gem = a.provider_classification.as_deref() == Some("Hidden Gem");
        let b_gem = b.provider_classification.as_deref() == Some("Hidden Gem");
        b_mom
            .cmp(&a_mom)
            .then_with(|| b.batch_appearances.cmp(&a.batch_appearances))
            .then_with(|| b_gem.cmp(&a_gem))
            .then_with(|| b.opportunity_score.cmp(&a.opportunity_score))
    });

    let mut used_evergreen_ids: HashSet<&str> = HashSet::new();
    let mut forecasts = Vec::with_capacity(3);

    for offset in 1u8..=3u8 {
        let total_m = base_m0 + (offset as i32);
        let target_year = ref_year + (total_m / 12);
        let target_month = ((total_m % 12) + 1) as u8;
        let (month_name, events) = calendar_events_for_month(target_month);
        let month_label = format!("{month_name} {target_year}");

        let (upload_window_badge, lead_time_advice, window_bonus): (&str, &str, i32) = match offset
        {
            1 => (
                "+1M · Fast Turnaround",
                "Buyer demand is already active—prioritize low-competition Hidden Gems for fast indexing.",
                4,
            ),
            2 => (
                "+2M · Prime Upload Window",
                "Ideal 6–9 week agency indexing sweet spot before peak buyer campaign downloads.",
                9,
            ),
            _ => (
                "+3M · Early Head-Start",
                "Build early to secure page-1 ranking before seasonal contributor supply spikes.",
                6,
            ),
        };

        let mut seasonal_matches: Vec<&MarketKeywordItem> = keywords
            .iter()
            .filter(|k| !k.trademark_risk && k.peak_months.contains(&target_month))
            .collect();

        seasonal_matches.sort_by(|a, b| {
            let a_gem = a.provider_classification.as_deref() == Some("Hidden Gem");
            let b_gem = b.provider_classification.as_deref() == Some("Hidden Gem");
            let a_mom = matches!(a.trend_direction.as_str(), "breakout" | "rising");
            let b_mom = matches!(b.trend_direction.as_str(), "breakout" | "rising");
            b_gem
                .cmp(&a_gem)
                .then_with(|| b.batch_appearances.cmp(&a.batch_appearances))
                .then_with(|| b_mom.cmp(&a_mom))
                .then_with(|| b.opportunity_score.cmp(&a.opportunity_score))
                .then_with(|| {
                    b.traffic_value
                        .unwrap_or(-1.0)
                        .partial_cmp(&a.traffic_value.unwrap_or(-1.0))
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
        });

        let matched_csv_count = seasonal_matches.len();
        let hidden_gem_count = seasonal_matches
            .iter()
            .filter(|k| k.provider_classification.as_deref() == Some("Hidden Gem"))
            .count();

        let mut tool_votes: HashMap<(&str, &str), usize> = HashMap::new();
        for k in &seasonal_matches {
            if let (Some(tid), Some(tname)) = (
                k.recommended_tool_id.as_deref(),
                k.recommended_tool_name.as_deref(),
            ) {
                *tool_votes.entry((tid, tname)).or_insert(0) += 1;
            }
        }

        let mut top_csv_picks: Vec<MarketForecastKeywordPick> = Vec::with_capacity(5);
        for k in seasonal_matches.iter().take(5) {
            let signal_label = if k.provider_classification.as_deref() == Some("Hidden Gem") {
                if k.batch_appearances >= 2 {
                    format!("Hidden Gem · {}x", k.batch_appearances)
                } else {
                    "Hidden Gem".to_string()
                }
            } else if k.batch_appearances >= 2 {
                format!("Verified {}x", k.batch_appearances)
            } else if let Some(tv) = k.traffic_value {
                format!("{} searches", tv.round() as i64)
            } else {
                "Seasonal Match".to_string()
            };

            top_csv_picks.push(MarketForecastKeywordPick {
                keyword_id: k.id.clone(),
                keyword: k.keyword.clone(),
                opportunity_score: k.opportunity_score,
                batch_appearances: k.batch_appearances,
                signal_label,
                source_url: k.source_url.clone(),
                recommended_tool_id: k.recommended_tool_id.clone(),
                recommended_tool_name: k.recommended_tool_name.clone(),
                is_evergreen_momentum: false,
            });
        }

        if top_csv_picks.len() < 5 {
            for eg in &evergreen_pool {
                if top_csv_picks.len() >= 5 {
                    break;
                }
                if used_evergreen_ids.contains(eg.id.as_str()) {
                    continue;
                }
                used_evergreen_ids.insert(eg.id.as_str());
                if let (Some(tid), Some(tname)) = (
                    eg.recommended_tool_id.as_deref(),
                    eg.recommended_tool_name.as_deref(),
                ) {
                    *tool_votes.entry((tid, tname)).or_insert(0) += 1;
                }
                let signal_label = if eg.provider_classification.as_deref() == Some("Hidden Gem") {
                    "Evergreen Gem".to_string()
                } else if eg.batch_appearances >= 2 {
                    format!("Evergreen {}x", eg.batch_appearances)
                } else {
                    "Evergreen Momentum".to_string()
                };
                top_csv_picks.push(MarketForecastKeywordPick {
                    keyword_id: eg.id.clone(),
                    keyword: eg.keyword.clone(),
                    opportunity_score: eg.opportunity_score,
                    batch_appearances: eg.batch_appearances,
                    signal_label,
                    source_url: eg.source_url.clone(),
                    recommended_tool_id: eg.recommended_tool_id.clone(),
                    recommended_tool_name: eg.recommended_tool_name.clone(),
                    is_evergreen_momentum: true,
                });
            }
        }

        let avg_top_opp: i32 = if !seasonal_matches.is_empty() {
            let take_n = seasonal_matches.len().min(8);
            let sum: usize = seasonal_matches
                .iter()
                .take(take_n)
                .map(|k| k.opportunity_score as usize)
                .sum();
            (sum / take_n) as i32
        } else if !top_csv_picks.is_empty() {
            let sum: usize = top_csv_picks
                .iter()
                .map(|p| p.opportunity_score as usize)
                .sum();
            ((sum / top_csv_picks.len()) as i32) - 6
        } else {
            66
        };

        let volume_bonus = (matched_csv_count.min(25) as i32) / 3;
        let gem_bonus = (hidden_gem_count.min(12) as i32) / 2;
        let demand_score = (avg_top_opp + window_bonus + volume_bonus + gem_bonus).clamp(60, 98) as u8;

        let top_tool = tool_votes
            .into_iter()
            .max_by_key(|(_, c)| *c)
            .map(|((tid, tname), _)| (tid.to_string(), tname.to_string()));

        forecasts.push(MarketMonthlyForecast {
            month_offset: offset,
            target_year,
            target_month,
            month_label,
            upload_window_badge: upload_window_badge.to_string(),
            lead_time_advice: lead_time_advice.to_string(),
            demand_score,
            matched_csv_count,
            hidden_gem_count,
            calendar_events: events.iter().map(|e| (*e).to_string()).collect(),
            top_csv_picks,
            recommended_tool_id: top_tool.as_ref().map(|t| t.0.clone()),
            recommended_tool_name: top_tool.map(|t| t.1),
        });
    }

    forecasts
}

/// Exact-equivalence `O(N)` Inverted Word Index computation for `related_keywords`.
/// Produces 100% identical top-6 sibling keywords per item as a full `O(N²)` topic scan,
/// without inner-loop string allocations or repeated trademark checks.
fn compute_related_keywords_indexed(
    keywords: &[String],
    topic_ids: &[&'static str],
    trademark_flags: &[bool],
) -> Vec<Vec<String>> {
    let n = keywords.len();
    let mut results: Vec<Vec<String>> = vec![Vec::new(); n];
    if n <= 1 {
        return results;
    }

    let mut by_topic: HashMap<&'static str, Vec<usize>> = HashMap::new();
    for idx in 0..n {
        by_topic.entry(topic_ids[idx]).or_default().push(idx);
    }

    for (_topic, member_indices) in by_topic {
        let mut safe_indices: Vec<usize> = member_indices
            .iter()
            .copied()
            .filter(|&i| !trademark_flags[i])
            .collect();
        if safe_indices.is_empty() {
            continue;
        }
        safe_indices.sort_by_key(|&i| keywords[i].len());

        let mut postings: HashMap<&str, Vec<usize>> = HashMap::new();
        for (pos, &kw_idx) in safe_indices.iter().enumerate() {
            for tok in keywords[kw_idx]
                .split_whitespace()
                .filter(|w| w.len() >= 3 && *w != "vector" && *w != "free")
            {
                postings.entry(tok).or_default().push(pos);
            }
        }

        let mut counts: Vec<u16> = vec![0; safe_indices.len()];
        let mut touched: Vec<usize> = Vec::with_capacity(64);

        for &query_idx in &member_indices {
            let query_tokens: HashSet<&str> = keywords[query_idx]
                .split_whitespace()
                .filter(|w| w.len() >= 3 && *w != "vector" && *w != "free")
                .collect();

            for tok in query_tokens {
                if let Some(pos_list) = postings.get(tok) {
                    for &pos in pos_list {
                        if safe_indices[pos] == query_idx {
                            continue;
                        }
                        if counts[pos] == 0 {
                            touched.push(pos);
                        }
                        counts[pos] = counts[pos].saturating_add(1);
                    }
                }
            }

            touched.sort_unstable_by(|&a, &b| counts[b].cmp(&counts[a]).then_with(|| a.cmp(&b)));

            let mut siblings: Vec<String> = Vec::with_capacity(6);
            for &pos in touched.iter().take(6) {
                siblings.push(keywords[safe_indices[pos]].clone());
            }

            if siblings.len() < 6 {
                for (pos, &cand_idx) in safe_indices.iter().enumerate() {
                    if siblings.len() >= 6 {
                        break;
                    }
                    if cand_idx == query_idx || counts[pos] > 0 {
                        continue;
                    }
                    siblings.push(keywords[cand_idx].clone());
                }
            }

            for pos in touched.drain(..) {
                counts[pos] = 0;
            }

            siblings.dedup();
            results[query_idx] = siblings;
        }
    }

    results
}

fn contains_outdated_year(kw: &str, current_year: i32) -> Option<i32> {
    for tok in kw.split_whitespace() {
        if tok.len() == 4 && tok.chars().all(|c| c.is_ascii_digit()) {
            if let Ok(yr) = tok.parse::<i32>() {
                if yr >= 2018 && yr < current_year {
                    return Some(yr);
                }
            }
        }
    }
    None
}

/// Evaluates `(action_verdict, action_label, score_delta, timing_risk_note)`
/// accounting for `current_month`, `current_year`, and `data_lag_months` (3 months).
pub fn evaluate_action_timing(
    kw: &str,
    peak_months: &[u8],
    trademark_risk: bool,
    base_opp: i32,
    is_hidden_gem: bool,
    batch_appearances: u32,
    current_year: i32,
    current_month: u32,
    data_lag_months: u8,
) -> (String, String, i32, Option<String>) {
    if trademark_risk {
        return (
            "skip_ip_risk".to_string(),
            "Skip — IP Risk".to_string(),
            -40,
            Some(
                "Protected brand, franchise, or institutional mark. Skip direct reproduction and create generic unbranded alternatives."
                    .to_string(),
            ),
        );
    }

    if let Some(old_yr) = contains_outdated_year(kw, current_year) {
        return (
            "off_season_hold".to_string(),
            "Refresh Year First".to_string(),
            -20,
            Some(format!(
                "Contains past year '{old_yr}' from historical search data. Replace with {} or {} if producing new calendar/holiday assets.",
                current_year,
                current_year + 1
            )),
        );
    }

    if !peak_months.is_empty() {
        // Minimum forward distance (0..11 months) from `current_month` to next peak
        let cur_m = current_month.clamp(1, 12) as i32;
        let min_ahead = peak_months
            .iter()
            .map(|&pm| {
                let d = (pm as i32) - cur_m;
                if d < 0 {
                    d + 12
                } else {
                    d
                }
            })
            .min()
            .unwrap_or(6);

        if (1..=3).contains(&min_ahead) {
            return (
                "upcoming_peak".to_string(),
                "Upcoming Peak — Build Now".to_string(),
                10,
                Some(format!(
                    "Prime upload window! Peak buyer demand arrives in ~{min_ahead} month(s)—uploading now gives agency indexing maximum lead time."
                )),
            );
        }
        if min_ahead == 0 {
            return (
                "build_now".to_string(),
                "In Peak Window — Fast Upload".to_string(),
                4,
                Some(
                    "Currently in peak buyer season—upload immediately to catch active last-minute campaigns."
                        .to_string(),
                ),
            );
        }
        if min_ahead >= 8 {
            let passed_ago = 12 - min_ahead;
            return (
                "off_season_hold".to_string(),
                "Hold — Season Just Passed".to_string(),
                -18,
                Some(format!(
                    "Historical {data_lag_months}-month CSV lag notice: this seasonal peak passed ~{passed_ago} month(s) ago. Prioritize Evergreen or upcoming events first."
                )),
            );
        }
    }

    if is_hidden_gem || batch_appearances >= 2 || base_opp >= 70 {
        (
            "build_now".to_string(),
            "Build Now".to_string(),
            0,
            None,
        )
    } else {
        (
            "evergreen_safe".to_string(),
            "Evergreen Safe".to_string(),
            0,
            None,
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ToolCapability {
    Photo,
    Background,
    IsolatedElement,
    Render3D,
    CompositePoster,
    Mascot,
    Pattern,
}

fn tool_matches_capability(t: &StudioToolBrief, cap: ToolCapability) -> bool {
    let id = t.id.trim().to_ascii_lowercase();
    let name = t.name.trim().to_ascii_lowercase();
    let blob = format!("{} {} {} {}", id, name, t.description, t.help_description)
        .to_ascii_lowercase();
    match cap {
        ToolCapability::Photo => {
            blob.contains("photostock")
                || blob.contains("realistic stock photo")
                || blob.contains("foto stok")
                || blob.contains("photography")
                || blob.contains("stock photo")
        }
        ToolCapability::Background => {
            id == "background"
                || blob.contains("groundstock")
                || blob.contains("themed background")
                || blob.contains("background image")
                || blob.contains("gambar background")
                || blob.contains("backdrop")
                || blob.contains("wallpaper")
                || name.contains("background")
        }
        ToolCapability::IsolatedElement => {
            blob.contains("elementstock")
                || blob.contains("isolated design element")
                || blob.contains("transparent png")
                || blob.contains("png transparan")
                || blob.contains("tanpa latar")
                || blob.contains("cutout")
                || blob.contains("clipart")
        }
        ToolCapability::Render3D => {
            blob.contains("renderstock")
                || blob.contains("3d style")
                || blob.contains("3d illustration")
                || blob.contains("bergaya 3d")
                || blob.contains("3d render")
                || blob.contains("isometric")
        }
        ToolCapability::CompositePoster => {
            blob.contains("fusionstock")
                || blob.contains("photo manipulation")
                || blob.contains("poster")
                || blob.contains("composite")
        }
        ToolCapability::Mascot => {
            id == "mascot" || name.contains("mascot") || name.contains("character")
        }
        ToolCapability::Pattern => {
            id == "pattern" || name.contains("pattern") || blob.contains("seamless")
        }
    }
}

fn find_tool_by_caps<'a>(
    available_tools: &'a [StudioToolBrief],
    caps: &[ToolCapability],
) -> Option<(&'a StudioToolBrief, ToolCapability)> {
    for &cap in caps {
        if let Some(t) = available_tools
            .iter()
            .find(|t| tool_matches_capability(t, cap))
        {
            return Some((t, cap));
        }
    }
    None
}

fn tool_reason_for_capability(kw: &str, tool_name: &str, cap: ToolCapability) -> String {
    match cap {
        ToolCapability::Photo => format!(
            "Create realistic commercial '{kw}' stock photography in {tool_name}, then upscale to 3000px+ in Mastering → Upscaler."
        ),
        ToolCapability::Background => format!(
            "Generate clean themed '{kw}' background compositions with generous copy-space in {tool_name}, then upscale in Mastering → Upscaler."
        ),
        ToolCapability::IsolatedElement => format!(
            "Create isolated transparent PNG '{kw}' design elements in {tool_name}, then refine edges or trace in Mastering."
        ),
        ToolCapability::Render3D => format!(
            "Generate crisp 3D style '{kw}' illustrations in {tool_name}, then upscale to 3000px+ in Mastering → Upscaler."
        ),
        ToolCapability::CompositePoster => format!(
            "Build a high-impact composite poster for '{kw}' in {tool_name}, then finalize resolution in Mastering → Upscaler."
        ),
        ToolCapability::Mascot => format!(
            "Create expressive isolated '{kw}' character poses in {tool_name}, then run Remove BG or Auto-Trace in Mastering."
        ),
        ToolCapability::Pattern => format!(
            "Generate seamless tileable '{kw}' surface motifs in {tool_name}, then export clean EPS via Mastering → Vector Optimizer."
        ),
    }
}

fn extract_custom_tool_stems(t: &StudioToolBrief) -> Vec<String> {
    let generic = [
        "pro",
        "studio",
        "tool",
        "maker",
        "generator",
        "photo",
        "ground",
        "element",
        "render",
        "fusion",
        "background",
        "mascot",
        "pattern",
        "stock",
    ];
    let raw = format!("{} {}", t.id.replace('-', " "), t.name);
    let mut out = Vec::new();
    for word in raw.to_ascii_lowercase().split_whitespace() {
        let cleaned = word.trim_matches(|c: char| !c.is_ascii_alphanumeric());
        let stem = cleaned.strip_suffix("stock").unwrap_or(cleaned);
        if stem.len() >= 4 && !generic.contains(&stem) && !generic.contains(&cleaned) {
            out.push(stem.to_string());
        }
    }
    out
}

/// Maps a keyword + category + domain to the most appropriate active `Asset Creator` tool
/// (`PhotoStock Pro`, `GroundStock Pro`, `ElementStock Pro`, `RenderStock Pro`, `FusionStock`,
/// legacy `Background`/`Mascot`/`Pattern`, or any custom admin tool).
pub fn recommend_studio_tool(
    kw: &str,
    category_name: &str,
    topic_id: &str,
    trademark_risk: bool,
    available_tools: &[StudioToolBrief],
) -> (Option<String>, Option<String>, String) {
    if trademark_risk {
        return (
            None,
            None,
            "Skip branded logo creation; pivot to generic unbranded concepts first.".to_string(),
        );
    }

    let kw_lower = kw.trim().to_ascii_lowercase();
    let cat_lower = category_name.trim().to_ascii_lowercase();
    let is_icon = cat_lower.contains("icon");
    let is_photo = cat_lower.contains("photo") || cat_lower.contains("image");
    let is_vector =
        cat_lower.contains("vector") || cat_lower.contains("illustr") || cat_lower.contains("svg");
    let is_video = cat_lower.contains("video")
        || cat_lower.contains("footage")
        || cat_lower.contains("motion");

    let pick = |caps: &[ToolCapability]| -> Option<(Option<String>, Option<String>, String)> {
        find_tool_by_caps(available_tools, caps).map(|(t, cap)| {
            (
                Some(t.id.clone()),
                Some(t.name.clone()),
                tool_reason_for_capability(kw, &t.name, cap),
            )
        })
    };

    // 1. Explicit high-specificity visual modifiers
    if contains_any_word_or_phrase(
        &kw_lower,
        &[
            "3d",
            "isometric",
            "voxel",
            "clay",
            "low poly",
            "cgi",
            "podium",
            "pedestal",
            "hologram",
        ],
    ) {
        if let Some(res) = pick(&[
            ToolCapability::Render3D,
            ToolCapability::IsolatedElement,
            ToolCapability::Photo,
        ]) {
            return res;
        }
    }

    if !is_icon
        && contains_any_word_or_phrase(
            &kw_lower,
            &[
                "poster",
                "flyer",
                "brochure",
                "photo manipulation",
                "composite",
                "double exposure",
                "surreal",
                "montage",
                "cyberpunk",
                "futuristic portal",
                "fantasy scene",
                "levitating",
                "apocalypse",
            ],
        )
    {
        if let Some(res) = pick(&[
            ToolCapability::CompositePoster,
            ToolCapability::Background,
            ToolCapability::Photo,
        ]) {
            return res;
        }
    }

    if contains_any_word_or_phrase(
        &kw_lower,
        &[
            "pattern",
            "seamless",
            "tileable",
            "damask",
            "paisley",
            "polka dot",
            "plaid",
            "tartan",
            "chevron",
            "terrazzo",
            "batik",
            "arabesque",
            "mandala",
            "rangoli",
            "jali",
            "flourishes",
            "wood grain",
        ],
    ) {
        if let Some(res) = pick(&[ToolCapability::Pattern, ToolCapability::Background]) {
            return res;
        }
    }

    if contains_any_word_or_phrase(
        &kw_lower,
        &[
            "background",
            "backdrop",
            "wallpaper",
            "texture",
            "textured",
            "gradient",
            "bokeh",
            "marble",
            "concrete",
            "grunge",
            "halftone",
            "border",
            "frame",
            "banner",
            "header",
            "copy space",
            "invitation",
            "greeting card",
            "certificate",
            "template",
            "abstract",
        ],
    ) {
        if let Some(res) = pick(&[ToolCapability::Background, ToolCapability::Pattern]) {
            return res;
        }
    }

    if contains_any_word_or_phrase(
        &kw_lower,
        &[
            "icon",
            "icons",
            "isolated",
            "transparent",
            "png",
            "cutout",
            "sticker",
            "clipart",
            "badge",
            "emblem",
            "ribbon",
            "label",
            "stamp",
            "seal",
            "arrow",
            "symbol",
            "glyph",
            "pictogram",
            "ui",
            "emoji",
            "smiley",
            "silhouette",
            "doodle",
            "decal",
            "element",
        ],
    ) {
        if let Some(res) = pick(&[
            ToolCapability::IsolatedElement,
            ToolCapability::Mascot,
            ToolCapability::Background,
        ]) {
            return res;
        }
    }

    if contains_any_word_or_phrase(
        &kw_lower,
        &[
            "mascot",
            "cartoon",
            "kawaii",
            "chibi",
            "cute",
            "monster",
            "leprechaun",
            "santa",
            "gingerbread man",
            "reindeer",
            "character",
            "avatar",
        ],
    ) {
        if kw_lower.contains("photo") {
            if let Some(res) = pick(&[ToolCapability::Photo]) {
                return res;
            }
        }
        if let Some(res) = pick(&[ToolCapability::Mascot, ToolCapability::IsolatedElement]) {
            return res;
        }
    }

    if contains_any_word_or_phrase(
        &kw_lower,
        &[
            "photo",
            "photograph",
            "portrait",
            "headshot",
            "aerial",
            "drone",
            "macro",
            "close up",
            "closeup",
            "candid",
            "lifestyle",
            "dslr",
        ],
    ) {
        if let Some(res) = pick(&[ToolCapability::Photo, ToolCapability::Background]) {
            return res;
        }
    }

    // 2. Custom Admin Domain Tool Match
    for custom in available_tools {
        let cid = custom.id.to_ascii_lowercase();
        if cid == "aio-metadata" {
            continue;
        }
        let stems = extract_custom_tool_stems(custom);
        if stems
            .iter()
            .any(|stem| contains_any_word_or_phrase(&kw_lower, &[stem.as_str()]))
        {
            return (
                Some(custom.id.clone()),
                Some(custom.name.clone()),
                format!("Build '{kw}' directly inside {} in Asset Creator.", custom.name),
            );
        }
    }

    // 3. Technical Precision Guardrail (maps / diagrams / fonts / calendars)
    if (is_vector || is_icon)
        && contains_any_word_or_phrase(
            &kw_lower,
            &[
                "world map",
                "country map",
                "map of",
                "infographic",
                "flowchart",
                "anatomy",
                "circuit",
                "blueprint",
                "periodic table",
                "org chart",
                "font",
                "alphabet",
                "calendar 2026",
                "calendar 2027",
            ],
        )
    {
        return (
            None,
            None,
            "Technical vector precision required: draft clean geometry and finalize in Mastering → Vector Optimizer.".to_string(),
        );
    }

    // 4. Category + Topic Subject Routing
    if is_icon {
        if let Some(res) = pick(&[
            ToolCapability::IsolatedElement,
            ToolCapability::Mascot,
            ToolCapability::Background,
        ]) {
            return res;
        }
    }

    if is_photo {
        if topic_id == "backgrounds-surfaces" {
            if let Some(res) = pick(&[ToolCapability::Background, ToolCapability::Photo]) {
                return res;
            }
        }
        if contains_any_word_or_phrase(
            &kw_lower,
            &[
                "black friday",
                "cyber monday",
                "flash sale",
                "mega sale",
                "metaverse",
                "cyber security",
                "climate change",
                "global warming",
                "innovation",
                "artificial intelligence",
                "future",
                "magic",
            ],
        ) {
            if let Some(res) = pick(&[ToolCapability::CompositePoster, ToolCapability::Photo]) {
                return res;
            }
        }
        if kw_lower.contains("on white") || kw_lower.contains("white background") {
            if let Some(res) = pick(&[ToolCapability::IsolatedElement, ToolCapability::Photo]) {
                return res;
            }
        }
        if let Some(res) = pick(&[ToolCapability::Photo, ToolCapability::Background]) {
            return res;
        }
    }

    if is_vector {
        if matches!(topic_id, "backgrounds-surfaces" | "greetings-invitations") {
            if let Some(res) = pick(&[ToolCapability::Background, ToolCapability::IsolatedElement])
            {
                return res;
            }
        }
        if contains_any_word_or_phrase(
            &kw_lower,
            &[
                "black friday",
                "flash sale",
                "cyber monday",
                "mega sale",
                "music festival",
                "carnival",
                "concert",
                "party flyer",
            ],
        ) {
            if let Some(res) = pick(&[ToolCapability::CompositePoster, ToolCapability::Background])
            {
                return res;
            }
        }
        if kw_lower.starts_with("happy ")
            || kw_lower.starts_with("merry ")
            || kw_lower.contains("mubarak")
            || kw_lower.contains("kareem")
        {
            if let Some(res) = pick(&[ToolCapability::Background, ToolCapability::IsolatedElement])
            {
                return res;
            }
        }
        if contains_any_word_or_phrase(
            &kw_lower,
            &["metaverse", "blockchain", "crypto", "vr", "futuristic"],
        ) {
            if let Some(res) = pick(&[ToolCapability::Render3D, ToolCapability::IsolatedElement]) {
                return res;
            }
        }
        if matches!(
            topic_id,
            "education-science-medical" | "maps-skylines-travel"
        ) {
            if contains_any_word_or_phrase(
                &kw_lower,
                &["diagram", "map", "chart", "graph", "anatomy", "timeline"],
            ) {
                return (
                    None,
                    None,
                    "Technical vector precision required: draft clean geometry and finalize in Mastering → Vector Optimizer.".to_string(),
                );
            }
            if let Some(res) = pick(&[ToolCapability::IsolatedElement, ToolCapability::Mascot]) {
                return res;
            }
        }
        if topic_id == "animals-mascots" {
            if let Some(res) = pick(&[ToolCapability::Mascot, ToolCapability::IsolatedElement]) {
                return res;
            }
        }
        if let Some(res) = pick(&[
            ToolCapability::IsolatedElement,
            ToolCapability::Mascot,
            ToolCapability::Background,
        ]) {
            return res;
        }
    }

    if is_video {
        if topic_id == "backgrounds-surfaces"
            || contains_any_word_or_phrase(&kw_lower, &["loop", "particles", "particle", "bokeh"])
        {
            if let Some(res) = pick(&[ToolCapability::Background, ToolCapability::Photo]) {
                return res;
            }
        }
        if contains_any_word_or_phrase(
            &kw_lower,
            &["tech", "futuristic", "crypto", "data", "globe", "digital"],
        ) {
            if let Some(res) = pick(&[ToolCapability::Render3D, ToolCapability::Background]) {
                return res;
            }
        }
        if contains_any_word_or_phrase(
            &kw_lower,
            &["promo", "sale", "fantasy", "surreal", "explosion"],
        ) {
            if let Some(res) = pick(&[ToolCapability::CompositePoster, ToolCapability::Photo]) {
                return res;
            }
        }
        if topic_id == "icons-logos-ui"
            || contains_any_word_or_phrase(
                &kw_lower,
                &["green screen", "alpha", "lower third", "subscribe"],
            )
        {
            if let Some(res) = pick(&[
                ToolCapability::IsolatedElement,
                ToolCapability::Background,
            ]) {
                return res;
            }
        }
        if let Some(res) = pick(&[ToolCapability::Photo, ToolCapability::Background]) {
            return res;
        }
    }

    // 5. General fallback
    let fallback_caps: &[ToolCapability] = match topic_id {
        "backgrounds-surfaces" | "greetings-invitations" => &[
            ToolCapability::Background,
            ToolCapability::IsolatedElement,
            ToolCapability::Photo,
        ],
        "animals-mascots" | "icons-logos-ui" => &[
            ToolCapability::Mascot,
            ToolCapability::IsolatedElement,
            ToolCapability::Background,
        ],
        _ => &[
            ToolCapability::Photo,
            ToolCapability::IsolatedElement,
            ToolCapability::Background,
        ],
    };
    if let Some(res) = pick(fallback_caps) {
        return res;
    }

    (
        None,
        None,
        "Prepare clean commercial artwork and finalize in Mastering.".to_string(),
    )
}

struct DomainClassification {
    topic_id: &'static str,
    topic_name: &'static str,
    intent_type: &'static str,
    seasonality: &'static str,
    topic_direction: &'static str,
}

fn classify_keyword_domain(kw: &str, _category_name: &str) -> DomainClassification {
    let peaks = detect_seasonal_peak_months(kw);
    if !peaks.is_empty()
        || contains_any_word_or_phrase(kw, &["eid", "independence day", "fireworks"])
    {
        return DomainClassification {
            topic_id: "seasonal-holidays",
            topic_name: "Seasonal, Cultural & Holidays",
            intent_type: "Event & Holiday",
            seasonality: "Seasonal",
            topic_direction: "Focus on Upcoming Peak events (6–10 weeks ahead) with isolated element packs and copy-space banners.",
        };
    }

    if contains_any_word_or_phrase(
        kw,
        &[
            "birthday",
            "wedding",
            "invitation",
            "good morning",
            "happy weekend",
            "happy wednesday",
            "happy saturday",
            "friday",
            "retirement",
            "get well soon",
            "miss you",
            "free hug",
            "welcome",
            "celebrate",
            "congratulations",
            "graduation",
            "anniversary",
        ],
    ) {
        return DomainClassification {
            topic_id: "greetings-invitations",
            topic_name: "Greetings, Cards & Milestones",
            intent_type: "Greeting & Stationery",
            seasonality: "Evergreen",
            topic_direction: "Build spacious card & social templates with clean center copy-space ready for buyer text overlays.",
        };
    }

    if contains_any_word_or_phrase(
        kw,
        &[
            "background",
            "banner",
            "border",
            "frame",
            "pattern",
            "texture",
            "wood grain",
            "splatter",
            "flourishes",
            "rangoli",
            "jali",
            "victorian",
            "geometric",
            "abstract",
            "green screen",
            "wallpaper",
        ],
    ) {
        return DomainClassification {
            topic_id: "backgrounds-surfaces",
            topic_name: "Backgrounds, Borders & Surface Design",
            intent_type: "Surface & Layout",
            seasonality: "Evergreen",
            topic_direction: "Deliver harmonious color palettes, clean layering, and crisp tileable edges.",
        };
    }

    if contains_any_word_or_phrase(
        kw,
        &[
            "lion",
            "tiger",
            "rabbit",
            "fox",
            "deer",
            "whale",
            "sloth",
            "dolphin",
            "dove",
            "bird",
            "crow",
            "parrot",
            "eagle",
            "butterfly",
            "ant",
            "cricket",
            "spider",
            "bear",
            "squirrel",
            "bobcat",
            "alligator",
            "axolotl",
            "rat",
            "dog",
            "cat",
            "cow",
            "horse",
            "horses",
            "fish",
            "bass",
            "python",
            "pythons",
            "moccasin",
            "animal",
            "animals",
            "kawaii",
        ],
    ) {
        return DomainClassification {
            topic_id: "animals-mascots",
            topic_name: "Animals, Wildlife & Cute Mascots",
            intent_type: "Character & Clipart",
            seasonality: "Evergreen",
            topic_direction: "Create expressive character pose packs with clean isolated silhouettes.",
        };
    }

    if contains_any_word_or_phrase(
        kw,
        &[
            "anatomy",
            "cell",
            "bacteria",
            "nervous system",
            "body parts",
            "heartbeat",
            "doctor",
            "hospital",
            "health",
            "university",
            "school",
            "exam",
            "quiz",
            "reading",
            "writing",
            "book",
            "alphabet",
            "font",
            "calendar",
            "diagram",
            "shapes",
            "stationery",
        ],
    ) {
        return DomainClassification {
            topic_id: "education-science-medical",
            topic_name: "Education, Medical & Infographics",
            intent_type: "Educational & Infographic",
            seasonality: "Evergreen",
            topic_direction: "High repeat B2B/EdTech demand—use clear visual hierarchy and clean vector layers.",
        };
    }

    if contains_any_word_or_phrase(
        kw,
        &[
            "icon",
            "icons",
            "logo",
            "monogram",
            "logotype",
            "sign",
            "symbol",
            "arrow",
            "emoji",
            "smiley",
            "badge",
            "emblem",
            "outline",
            "silhouette",
            "rectangle",
            "circle",
            "star",
            "heart",
            "corazon",
        ],
    ) {
        return DomainClassification {
            topic_id: "icons-logos-ui",
            topic_name: "Icons, Monograms & UI Symbols",
            intent_type: "Icon & Brand Identity",
            seasonality: "Evergreen",
            topic_direction: "Deliver cohesive multi-icon sets with crisp, balanced vector geometry.",
        };
    }

    if contains_any_word_or_phrase(
        kw,
        &[
            "sustainability",
            "save the earth",
            "pollution",
            "leaf",
            "lotus",
            "rose",
            "flower",
            "cherry blossom",
            "pine tree",
            "vine",
            "grass",
            "mountain",
            "volcano",
            "tornado",
            "earthquake",
            "fire",
            "water",
            "seashell",
            "camping",
        ],
    ) {
        return DomainClassification {
            topic_id: "nature-ecology-weather",
            topic_name: "Nature, Botanicals & Environment",
            intent_type: "Botanical & Concept",
            seasonality: "Evergreen",
            topic_direction: "Combine clean botanical motifs with calm, copy-space nature compositions.",
        };
    }

    if contains_any_word_or_phrase(
        kw,
        &[
            "map",
            "skyline",
            "florida",
            "washington",
            "singapore",
            "los angeles",
            "texas",
            "brazil",
            "uae",
            "india",
            "bihar",
            "uttar pradesh",
            "castle",
            "bridge",
            "flag",
            "flags",
            "travel",
        ],
    ) {
        return DomainClassification {
            topic_id: "maps-skylines-travel",
            topic_name: "Maps, Skylines & Regional Pride",
            intent_type: "Geographic & Travel",
            seasonality: "Evergreen",
            topic_direction: "Clean city skylines and regional outlines enjoy steady year-round B2B licensing.",
        };
    }

    DomainClassification {
        topic_id: "lifestyle-commercial-concepts",
        topic_name: "Lifestyle, Objects & Commercial Concepts",
        intent_type: "Commercial Concept",
        seasonality: "Evergreen",
        topic_direction: "Turn everyday objects, tech, and activities into clean commercial visuals with clear focal subjects.",
    }
}

// =============================================================================
// Deterministic Narrative Builder
// =============================================================================

#[derive(Default)]
struct MergedRawCandidate {
    #[allow(dead_code)]
    keyword: String,
    source_type: String,
    source_url: Option<String>,
    provider_classification: Option<String>,
    traffic_raw: Option<String>,
    traffic_value: Option<f64>,
    share_hint_raw: Option<String>,
    demand_raw: Option<String>,
    demand_value: Option<f64>,
    supply_raw: Option<String>,
    supply_value: Option<f64>,
    source_files: HashSet<String>,
}

#[derive(Clone, Debug)]
struct HeaderMapping {
    expected_cols: usize,
    keyword_col: Option<usize>,
    url_col: Option<usize>,
    traffic_col: Option<usize>,
    demand_col: Option<usize>,
    supply_col: Option<usize>,
    class_col: Option<usize>,
}

impl Default for HeaderMapping {
    fn default() -> Self {
        Self {
            expected_cols: 3,
            keyword_col: None,
            url_col: Some(1),
            traffic_col: Some(2),
            demand_col: None,
            supply_col: None,
            class_col: None,
        }
    }
}

fn detect_header_indices(fields: &[String]) -> Option<HeaderMapping> {
    if fields.is_empty() {
        return None;
    }
    let lowered: Vec<String> = fields
        .iter()
        .map(|f| f.trim().to_ascii_lowercase())
        .collect();
    let has_header_word = lowered.iter().any(|h| {
        h == "no"
            || h.contains("url")
            || h.contains("link")
            || h.contains("keyword")
            || h.contains("traffic")
            || h.contains("demand")
            || h.contains("supply")
            || h.contains("query")
    });
    if !has_header_word {
        return None;
    }

    Some(HeaderMapping {
        expected_cols: fields.len(),
        keyword_col: lowered
            .iter()
            .position(|h| h == "keyword" || h == "keywords" || h == "query" || h == "search term"),
        url_col: lowered
            .iter()
            .position(|h| h.contains("url") || h.contains("link")),
        traffic_col: lowered
            .iter()
            .position(|h| h.contains("traffic") || h.contains("volume") || h == "searches"),
        demand_col: lowered.iter().position(|h| h.contains("demand")),
        supply_col: lowered
            .iter()
            .position(|h| h.contains("supply") || h.contains("competition") || h.contains("results")),
        class_col: lowered.iter().position(|h| {
            h.contains("class") || h.contains("category") || h.contains("badge") || h.contains("signal")
        }),
    })
}

fn infer_file_level_classification(file_name: &str) -> Option<String> {
    let lower = file_name.to_ascii_lowercase();
    if lower.contains("hidden_gem") || lower.contains("hidden-gem") || lower.contains("hiddengem")
    {
        Some("Hidden Gem".to_string())
    } else if lower.contains("high_traffic") || lower.contains("high-traffic") {
        Some("High Traffic".to_string())
    } else {
        None
    }
}

fn make_keyword_id(keyword: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(keyword.as_bytes());
    let hex = format!("{:x}", hasher.finalize());
    format!("kw_{}", &hex[..16])
}

fn recommend_asset_format(keyword: &str, category_name: &str, topic_id: &str) -> String {
    let cat_lower = category_name.to_ascii_lowercase();
    let kw_lower = keyword.to_ascii_lowercase();

    if cat_lower.contains("prompt") {
        return "Structured AI Prompt Pack".to_string();
    }
    if cat_lower.contains("photo") {
        return "High-Res Commercial Photo (3000px+ Copy-Space)".to_string();
    }
    if kw_lower.contains("pattern") || kw_lower.contains("wood grain") {
        return "Seamless Tileable EPS Pattern".to_string();
    }
    if kw_lower.contains("background")
        || kw_lower.contains("banner")
        || kw_lower.contains("border")
    {
        return "Layered Background / Frame EPS + High-Res JPG".to_string();
    }
    if topic_id == "icons-logos-ui" || kw_lower.contains("icon") || kw_lower.contains("outline") {
        return "Clean Isolated Vector Set (EPS 10 + SVG)".to_string();
    }
    if topic_id == "animals-mascots" || kw_lower.contains("cartoon") || kw_lower.contains("cute")
    {
        return "Isolated Mascot / Clipart Bundle (EPS + Transparent PNG)".to_string();
    }
    if topic_id == "education-science-medical" {
        return "Labeled Vector Infographic / Diagram (EPS)".to_string();
    }
    if cat_lower.contains("vector") || kw_lower.contains("vector") {
        return "Clean Isolated Commercial Vector (EPS 10)".to_string();
    }
    "Commercial Illustration / Vector Asset".to_string()
}

fn build_deterministic_narrative(
    keyword: &str,
    agency_name: &str,
    category_name: &str,
    provider_class: Option<&str>,
    traffic_val: Option<f64>,
    batch_appearances: u32,
    action_verdict: &str,
    domain: &DomainClassification,
    trademark_risk: bool,
) -> (String, Vec<String>, String) {
    if trademark_risk {
        return (
            format!(
                "High search volume on {agency_name}, but '{keyword}' references a protected brand, game, or trademarked logo."
            ),
            vec![
                "Skip official logos or characters to protect your contributor account.".to_string(),
                "Create a generic, unbranded concept serving the same functional need.".to_string(),
            ],
            "Unsafe for commercial royalty-free upload.".to_string(),
        );
    }

    let verified_prefix = if batch_appearances >= 2 {
        format!("Verified across {batch_appearances} dataset waves! ")
    } else {
        String::new()
    };

    let why = match action_verdict {
        "upcoming_peak" => format!(
            "{verified_prefix}'{keyword}' enters its prime buyer search season within the next 6–12 weeks on {agency_name} ({category_name})—ideal time to upload now."
        ),
        "off_season_hold" => format!(
            "{verified_prefix}'{keyword}' showed strong past search volume on {agency_name}, but its seasonal window recently passed in the 3-month trailing data—save for next cycle or focus on Evergreen first."
        ),
        _ => match (provider_class == Some("Hidden Gem"), traffic_val) {
            (true, Some(t)) => format!(
                "{verified_prefix}High-conviction Hidden Gem on {agency_name} combining {:.0} active searches with low competition—safe to build immediately.",
                t
            ),
            (true, None) => format!(
                "{verified_prefix}Low-competition Hidden Gem in {agency_name} ({category_name}) with steady Evergreen demand—fresh uploads can rank fast."
            ),
            (false, Some(t)) => format!(
                "{verified_prefix}Proven Evergreen buyer demand ({:.0} searches) on {agency_name}—differentiate with clean composition and multi-item value.",
                t
            ),
            _ => format!(
                "{verified_prefix}Consistent commercial search demand in {agency_name} ({category_name}) under {}.",
                domain.topic_name
            ),
        },
    };

    let angles = match domain.topic_id {
        "animals-mascots" => vec![
            format!("Create a 4–6 pose expressive '{keyword}' mascot pack on clean solid background."),
            format!("Offer a minimal geometric line-art / emblem version of '{keyword}' for logos & merch."),
            "Keep silhouettes crisp with clean, uncluttered backgrounds.".to_string(),
        ],
        "backgrounds-surfaces" | "greetings-invitations" => vec![
            format!("Design '{keyword}' with an uncluttered center area ready for designer text overlays."),
            "Provide both warm pastel and clean modern corporate color variations.".to_string(),
            "Deliver high-resolution outputs (3000px+) or clean seamless edges ready for commercial buyers.".to_string(),
        ],
        _ => vec![
            format!("Focus on instant thumbnail clarity for '{keyword}' with clean commercial styling."),
            "Bundle 6–9 cohesive isolated variations or leave generous copy-space.".to_string(),
            domain.topic_direction.to_string(),
        ],
    };

    let buyer_use_case = match domain.topic_id {
        "seasonal-holidays" => "Holiday marketing campaigns, POD merch, party invites, and social promos.",
        "greetings-invitations" => "Greeting cards, event stationery, social shares, and printable templates.",
        "backgrounds-surfaces" => "Slide decks, ad banners, packaging wraps, thumbnails, and print backdrops.",
        "animals-mascots" => "POD apparel, sticker packs, kids learning sheets, and small-business mascots.",
        "education-science-medical" => "EdTech slides, worksheets, health articles, and explainer graphics.",
        "icons-logos-ui" => "Web/app UI kits, brand templates, signage, and corporate presentations.",
        "maps-skylines-travel" => "Tourism promos, local business branding, and regional merchandise.",
        _ => "Commercial marketing ads, blog headers, social posts, and print design.",
    }
    .to_string();

    (why, angles, buyer_use_case)
}

// =============================================================================
// Google Gemini API (Multi-Key Rotation) & Local Ollama Clients
// =============================================================================

pub fn parse_and_clean_api_keys(raw: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut keys = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.len() >= 20 && !trimmed.starts_with('#') && seen.insert(trimmed.to_string()) {
            keys.push(trimmed.to_string());
        }
    }
    keys
}

pub fn mask_api_key_preview(key: &str) -> String {
    let t = key.trim();
    if t.len() <= 10 {
        return "••••••••".to_string();
    }
    format!("{}••••{}", &t[..6], &t[t.len() - 4..])
}

#[derive(Deserialize)]
struct GeminiGenerateResponse {
    #[serde(default)]
    candidates: Vec<GeminiCandidate>,
}

#[derive(Deserialize)]
struct GeminiCandidate {
    content: Option<GeminiContent>,
}

#[derive(Deserialize)]
struct GeminiContent {
    #[serde(default)]
    parts: Vec<GeminiPart>,
}

#[derive(Deserialize)]
struct GeminiPart {
    text: Option<String>,
}

#[derive(Deserialize)]
struct AiKeywordEnrichmentItem {
    keyword: String,
    action_verdict: Option<String>,
    why_it_matters: Option<String>,
    creative_angles: Option<Vec<String>>,
    buyer_use_case: Option<String>,
    risk_note: Option<String>,
}

#[derive(Deserialize)]
struct AiBatchPayload {
    #[serde(default)]
    items: Vec<AiKeywordEnrichmentItem>,
}

#[derive(Deserialize)]
struct AiOverviewPayload {
    market_summary: Option<String>,
    recommended_focus: Option<String>,
    caution_area: Option<String>,
}

async fn call_gemini_json_with_rotation(
    client: &reqwest::Client,
    model: &str,
    keys: &[String],
    cursor: &mut usize,
    prompt: &str,
) -> Result<String, String> {
    if keys.is_empty() {
        return Err("No Gemini API keys configured.".to_string());
    }

    let body = serde_json::json!({
        "contents": [{
            "role": "user",
            "parts": [{ "text": prompt }]
        }],
        "generationConfig": {
            "temperature": 0.25,
            "responseMimeType": "application/json"
        }
    });

    let mut last_err = String::from("Gemini request failed.");
    for _attempt in 0..keys.len() {
        let key_idx = *cursor % keys.len();
        *cursor = (*cursor + 1) % keys.len();
        let api_key = &keys[key_idx];

        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
        );

        match client.post(&url).json(&body).send().await {
            Ok(resp) if resp.status().is_success() => {
                let parsed = resp
                    .json::<GeminiGenerateResponse>()
                    .await
                    .map_err(|e| format!("Gemini JSON decode error: {e}"))?;
                let text = parsed
                    .candidates
                    .into_iter()
                    .next()
                    .and_then(|c| c.content)
                    .and_then(|cnt| cnt.parts.into_iter().find_map(|p| p.text))
                    .ok_or_else(|| "Gemini returned empty content.".to_string())?;
                return Ok(text);
            }
            Ok(resp) => {
                let code = resp.status().as_u16();
                last_err = format!("Gemini HTTP {code}");
                // Rotate immediately to next key on 401/403/429/5xx
                continue;
            }
            Err(err) => {
                last_err = format!("Gemini network error: {err}");
                continue;
            }
        }
    }

    Err(last_err)
}

fn action_label_for_verdict(verdict: &str) -> &'static str {
    match verdict {
        "build_now" => "Build Now",
        "upcoming_peak" => "Upcoming Peak — Build Now",
        "evergreen_safe" => "Evergreen Safe",
        "off_season_hold" => "Hold — Season Just Passed",
        "skip_ip_risk" => "Skip — IP Risk",
        _ => "Evergreen Safe",
    }
}

async fn run_gemini_enrichment(
    keys: &[String],
    model: &str,
    agency_name: &str,
    category_name: &str,
    data_lag_months: u8,
    current_date_iso: &str,
    available_tools: &[StudioToolBrief],
    keywords: &mut [MarketKeywordItem],
    overview: &mut MarketDatasetOverview,
    topics: &[MarketTopicCluster],
    forecast_3m: &[MarketMonthlyForecast],
    max_ai_keywords: usize,
) -> usize {
    if keys.is_empty() {
        return 0;
    }
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(35))
        .build()
    else {
        return 0;
    };

    let mut key_cursor: usize = rand::thread_rng().gen_range(0..keys.len());
    let _ = available_tools;

    let mut target_indices: Vec<usize> = (0..keywords.len())
        .filter(|&i| !keywords[i].trademark_risk && !keywords[i].ai_enriched)
        .collect();
    target_indices.sort_by(|&a, &b| {
        let a_gem = keywords[a].provider_classification.as_deref() == Some("Hidden Gem");
        let b_gem = keywords[b].provider_classification.as_deref() == Some("Hidden Gem");
        b_gem
            .cmp(&a_gem)
            .then_with(|| keywords[b].batch_appearances.cmp(&keywords[a].batch_appearances))
            .then_with(|| keywords[b].opportunity_score.cmp(&keywords[a].opportunity_score))
    });
    target_indices.truncate(max_ai_keywords.clamp(12, 200));

    let mut enriched_count = 0usize;

    for chunk in target_indices.chunks(35) {
        let kw_lines: Vec<String> = chunk
            .iter()
            .map(|&idx| {
                let k = &keywords[idx];
                format!(
                    "- \"{}\" | signal={} | traffic={} | verified_batches={} | initial_verdict={}",
                    k.keyword,
                    k.provider_classification.as_deref().unwrap_or("Active"),
                    k.traffic_raw.as_deref().unwrap_or("N/A"),
                    k.batch_appearances,
                    k.action_verdict
                )
            })
            .collect();

        let prompt = format!(
            "You are StockStudio Pro's Chief Microstock Strategist.\n\
Current Date: {current_date_iso}\n\
CRITICAL DATA LAG CONTEXT: These {agency_name} ({category_name}) CSV keywords reflect buyer searches from ~{data_lag_months} MONTHS AGO.\n\
- If a seasonal holiday ALREADY PASSED in the last 1–4 months relative to {current_date_iso}, set action_verdict=\"off_season_hold\" and warn the user not to chase last quarter's spike.\n\
- If a holiday peaks 1–3 months AHEAD of {current_date_iso}, set action_verdict=\"upcoming_peak\".\n\
- If Evergreen with strong Hidden Gem / repeat demand, set action_verdict=\"build_now\" or \"evergreen_safe\".\n\
- If hidden brand/IP/celebrity/franchise risk, set action_verdict=\"skip_ip_risk\".\n\n\
Keywords:\n{}\n\n\
Return STRICT JSON ONLY:\n\
{{\"items\":[{{\"keyword\":\"exact keyword\",\"action_verdict\":\"build_now|upcoming_peak|evergreen_safe|off_season_hold|skip_ip_risk\",\"why_it_matters\":\"1 plain-English creator sentence (zero jargon)\",\"creative_angles\":[\"specific idea 1\",\"specific idea 2\"],\"buyer_use_case\":\"short buyer use case\",\"risk_note\":null}}]}}",
            kw_lines.join("\n")
        );

        let Ok(raw_json) =
            call_gemini_json_with_rotation(&client, model, keys, &mut key_cursor, &prompt).await
        else {
            break;
        };

        let Ok(parsed) = serde_json::from_str::<AiBatchPayload>(&raw_json) else {
            continue;
        };

        let mut by_kw: HashMap<String, AiKeywordEnrichmentItem> = parsed
            .items
            .into_iter()
            .map(|it| (it.keyword.trim().to_ascii_lowercase(), it))
            .collect();

        for &idx in chunk {
            let key = keywords[idx].keyword.to_ascii_lowercase();
            if let Some(ai) = by_kw.remove(&key) {
                apply_ai_item_to_keyword(&mut keywords[idx], ai);
                enriched_count += 1;
            }
        }
    }

    // Executive Category Summary with 3-Month Lag Context
    let top_topics_summary: Vec<String> = topics
        .iter()
        .take(5)
        .map(|t| {
            format!(
                "{} ({} kw, {} Hidden Gems, examples: {})",
                t.name,
                t.keyword_count,
                t.hidden_gem_count,
                t.top_keywords
                    .iter()
                    .take(3)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        })
        .collect();

    let forecast_digest: Vec<String> = forecast_3m
        .iter()
        .map(|f| {
            format!(
                "- {} ({}): events=[{}], csv_matches={}, top_picks=[{}]",
                f.month_label,
                f.upload_window_badge,
                f.calendar_events.join(", "),
                f.matched_csv_count,
                f.top_csv_picks
                    .iter()
                    .take(3)
                    .map(|p| p.keyword.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        })
        .collect();

    let summary_prompt = format!(
        "You are StockStudio Pro's Chief Microstock Strategist.\n\
Current Date: {current_date_iso}. Dataset: {agency_name} — {category_name} ({total} accumulated safe keywords across {waves} upload wave(s); source CSVs have a ~{data_lag_months}-month historical lag).\n\
Top Clusters:\n{}\n\
3-Month Forward Demand Forecast (CSV + Event Calendar):\n{}\n\n\
Write plain, effortless creator guidance (no raw data jargon and do NOT recommend specific app tools!) in STRICT JSON:\n\
{{\"market_summary\":\"2 clear sentences on what buyers consistently want right now and over the next 3 months\",\"recommended_focus\":\"2 actionable sentences on upcoming 1-3 month peak and evergreen themes to prioritize today\",\"caution_area\":\"1-2 sentences warning about passed seasonal spikes from the {data_lag_months}-month lag and any IP/trademark traps\"}}",
        top_topics_summary.join("\n"),
        forecast_digest.join("\n"),
        total = overview.total_keywords,
        waves = overview.cumulative_batches
    );

    if let Ok(raw_ov) =
        call_gemini_json_with_rotation(&client, model, keys, &mut key_cursor, &summary_prompt).await
    {
        if let Ok(ai_ov) = serde_json::from_str::<AiOverviewPayload>(&raw_ov) {
            apply_ai_overview(overview, ai_ov);
        }
    }

    enriched_count
}

fn apply_ai_item_to_keyword(
    target: &mut MarketKeywordItem,
    ai: AiKeywordEnrichmentItem,
) {
    if let Some(verdict) = ai.action_verdict.as_deref().map(str::trim) {
        if matches!(
            verdict,
            "build_now" | "upcoming_peak" | "evergreen_safe" | "off_season_hold" | "skip_ip_risk"
        ) {
            if verdict == "skip_ip_risk" {
                target.trademark_risk = true;
                target.opportunity_score = target.opportunity_score.min(24);
            } else if verdict == "off_season_hold" {
                target.opportunity_score = target.opportunity_score.min(54);
            }
            target.action_verdict = verdict.to_string();
            target.action_label = action_label_for_verdict(verdict).to_string();
        }
    }

    target.recommended_tool_id = None;
    target.recommended_tool_name = None;
    target.recommended_tool_reason.clear();

    if let Some(why) = ai
        .why_it_matters
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() >= 14 && !is_unsafe_adult_content(s, ""))
    {
        target.why_it_matters = why;
    }

    if let Some(angles) = ai.creative_angles {
        let clean: Vec<String> = angles
            .into_iter()
            .map(|a| a.trim().to_string())
            .filter(|a| a.len() >= 10 && !is_unsafe_adult_content(a, ""))
            .take(3)
            .collect();
        if !clean.is_empty() {
            target.creative_angles = clean;
        }
    }

    if let Some(buyer) = ai
        .buyer_use_case
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() >= 8 && !is_unsafe_adult_content(s, ""))
    {
        target.buyer_use_case = buyer;
    }

    if let Some(risk) = ai
        .risk_note
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() >= 8 && s != "null" && !is_unsafe_adult_content(s, ""))
    {
        target.risk_note = Some(risk);
    }

    target.ai_enriched = true;
    target.confidence_score = target.confidence_score.saturating_add(6).min(98);
}

fn apply_ai_overview(overview: &mut MarketDatasetOverview, ai_ov: AiOverviewPayload) {
    if let Some(ms) = ai_ov
        .market_summary
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() >= 25 && !is_unsafe_adult_content(s, ""))
    {
        overview.market_summary = ms;
    }
    if let Some(rf) = ai_ov
        .recommended_focus
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() >= 25 && !is_unsafe_adult_content(s, ""))
    {
        overview.recommended_focus = rf;
    }
    if let Some(ca) = ai_ov
        .caution_area
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() >= 20 && !is_unsafe_adult_content(s, ""))
    {
        overview.caution_area = ca;
    }
}

fn normalize_loopback_ollama_url(raw: Option<&str>) -> Result<String, String> {
    let candidate = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_OLLAMA_BASE_URL);
    let parsed = Url::parse(candidate).map_err(|_| {
        "INVALID_OLLAMA_URL: Ollama URL must be valid http://127.0.0.1:11434.".to_string()
    })?;
    let host = parsed.host_str().unwrap_or("");
    if !matches!(host, "127.0.0.1" | "localhost" | "::1") {
        return Err(
            "SECURITY_ERROR: Ollama connection is restricted to local loopback (127.0.0.1 / localhost)."
                .to_string(),
        );
    }
    Ok(candidate.trim_end_matches('/').to_string())
}

#[derive(Deserialize)]
struct OllamaTagsResponse {
    #[serde(default)]
    models: Vec<OllamaModelTag>,
}

#[derive(Deserialize)]
struct OllamaModelTag {
    name: String,
}

pub async fn check_ollama_status(base_url_override: Option<String>) -> OllamaStatusDto {
    let base_url = match normalize_loopback_ollama_url(base_url_override.as_deref()) {
        Ok(u) => u,
        Err(err) => {
            return OllamaStatusDto {
                online: false,
                base_url: DEFAULT_OLLAMA_BASE_URL.to_string(),
                models: Vec::new(),
                recommended_model: None,
                error: Some(err),
            }
        }
    };

    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_millis(2500))
        .build()
    else {
        return OllamaStatusDto {
            online: false,
            base_url,
            models: Vec::new(),
            recommended_model: None,
            error: Some("Unable to initialize HTTP client.".to_string()),
        };
    };

    let endpoint = format!("{base_url}/api/tags");
    match client.get(&endpoint).send().await {
        Ok(resp) if resp.status().is_success() => {
            let parsed = resp
                .json::<OllamaTagsResponse>()
                .await
                .unwrap_or(OllamaTagsResponse { models: Vec::new() });
            let models: Vec<String> = parsed
                .models
                .into_iter()
                .map(|m| m.name)
                .filter(|n| !n.to_ascii_lowercase().contains("embed"))
                .collect();
            let recommended = models
                .iter()
                .find(|m| {
                    let l = m.to_ascii_lowercase();
                    l.contains("qwen")
                        || l.contains("llama3")
                        || l.contains("gemma")
                        || l.contains("mistral")
                })
                .cloned()
                .or_else(|| models.first().cloned());

            OllamaStatusDto {
                online: true,
                base_url,
                models,
                recommended_model: recommended,
                error: None,
            }
        }
        _ => OllamaStatusDto {
            online: false,
            base_url,
            models: Vec::new(),
            recommended_model: None,
            error: Some("Local Ollama is offline.".to_string()),
        },
    }
}

#[derive(Deserialize)]
struct OllamaGenerateResponse {
    response: String,
}

async fn run_ollama_enrichment(
    base_url: &str,
    model: &str,
    agency_name: &str,
    category_name: &str,
    data_lag_months: u8,
    current_date_iso: &str,
    available_tools: &[StudioToolBrief],
    keywords: &mut [MarketKeywordItem],
    overview: &mut MarketDatasetOverview,
    max_ai_keywords: usize,
) -> usize {
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
    else {
        return 0;
    };

    let _ = available_tools;
    let gen_url = format!("{base_url}/api/generate");

    let mut target_indices: Vec<usize> = (0..keywords.len())
        .filter(|&i| !keywords[i].trademark_risk && !keywords[i].ai_enriched)
        .collect();
    target_indices.truncate(max_ai_keywords.clamp(10, 80));

    let mut enriched_count = 0usize;
    for chunk in target_indices.chunks(12) {
        let prompt_list: Vec<String> = chunk
            .iter()
            .map(|&idx| format!("- \"{}\"", keywords[idx].keyword))
            .collect();
        let prompt = format!(
            "Analyze these {agency_name} ({category_name}) microstock keywords (Date: {current_date_iso}, {data_lag_months}-month lag). Do NOT recommend specific app tools. \
Return JSON: {{\"items\":[{{\"keyword\":\"...\",\"action_verdict\":\"build_now|upcoming_peak|evergreen_safe|off_season_hold\",\"why_it_matters\":\"...\",\"creative_angles\":[\"...\",\"...\"],\"buyer_use_case\":\"...\",\"risk_note\":null}}]}}\n{}",
            prompt_list.join("\n")
        );
        let req_body = serde_json::json!({
            "model": model,
            "prompt": prompt,
            "format": "json",
            "stream": false,
            "options": { "temperature": 0.25, "num_predict": 1400 }
        });
        let Ok(resp) = client.post(&gen_url).json(&req_body).send().await else {
            break;
        };
        if !resp.status().is_success() {
            break;
        }
        if let Ok(gen_data) = resp.json::<OllamaGenerateResponse>().await {
            if let Ok(parsed) = serde_json::from_str::<AiBatchPayload>(&gen_data.response) {
                let mut by_kw: HashMap<String, AiKeywordEnrichmentItem> = parsed
                    .items
                    .into_iter()
                    .map(|it| (it.keyword.trim().to_ascii_lowercase(), it))
                    .collect();
                for &idx in chunk {
                    if let Some(ai) = by_kw.remove(&keywords[idx].keyword.to_ascii_lowercase()) {
                        apply_ai_item_to_keyword(&mut keywords[idx], ai);
                        enriched_count += 1;
                    }
                }
            }
        }
    }
    let _ = overview;
    enriched_count
}

// =============================================================================
// Main Pipeline: CSV Batch + Optional Previous Snapshot -> Cumulative Bundle
// =============================================================================

pub async fn process_csv_batch_to_bundle(
    sources: &[CsvInputSource],
    previous_snapshot: Option<&MarketDatasetSnapshot>,
    options: &ProcessCsvBatchOptions,
) -> Result<PreparedPublishBundle, String> {
    if sources.is_empty() {
        return Err("INVALID_REQUEST: At least one CSV file is required.".to_string());
    }

    let now = Utc::now();
    let now_iso = now.format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let current_date_iso = now.format("%Y-%m-%d").to_string();
    let (ref_year, ref_month) = options
        .reference_year_month
        .unwrap_or_else(|| (now.year(), now.month()));
    let data_lag_months = options.data_lag_months.clamp(0, 12);

    let tools = if options.available_tools.is_empty() {
        default_studio_tool_briefs()
    } else {
        options.available_tools.clone()
    };

    let mut raw_row_count = 0usize;
    let mut blocked_adult_count = 0usize;
    let mut invalid_row_count = 0usize;
    let mut deduplicated_count = 0usize;
    let mut merged_new: BTreeMap<String, MergedRawCandidate> = BTreeMap::new();

    for src in sources {
        let file_level_class = infer_file_level_classification(&src.file_name);
        let mut header_map = HeaderMapping::default();

        for raw_line in src.content.lines() {
            let trimmed = raw_line.trim().trim_start_matches('\u{feff}');
            if trimmed.is_empty() {
                continue;
            }

            let fields = split_provider_csv_fields(trimmed);
            if fields.is_empty() {
                continue;
            }

            if let Some(detected) = detect_header_indices(&fields) {
                header_map = detected;
                continue;
            }

            raw_row_count += 1;

            let raw_url_or_kw = header_map
                .keyword_col
                .and_then(|idx| fields.get(idx))
                .filter(|s| !s.trim().is_empty())
                .or_else(|| header_map.url_col.and_then(|idx| fields.get(idx)))
                .or_else(|| fields.get(1))
                .or_else(|| fields.first())
                .map(|s| s.as_str())
                .unwrap_or("");

            if is_unsafe_adult_content("", raw_url_or_kw) {
                blocked_adult_count += 1;
                continue;
            }

            let Some((keyword, source_type)) = extract_keyword_from_url_or_text(raw_url_or_kw)
            else {
                invalid_row_count += 1;
                continue;
            };

            if is_unsafe_adult_content(&keyword, "") {
                blocked_adult_count += 1;
                continue;
            }

            let row_source_url = header_map
                .url_col
                .and_then(|idx| fields.get(idx))
                .and_then(|cell| extract_clean_source_url(cell))
                .or_else(|| extract_clean_source_url(raw_url_or_kw));

            let mut share_hint: Option<String> = None;
            let traffic_cell: Option<&str> = if fields.len() > header_map.expected_cols
                && header_map.traffic_col == Some(header_map.expected_cols.saturating_sub(1))
            {
                if fields.len() >= 4 {
                    let mid = fields[fields.len() - 2].trim();
                    if mid.starts_with('<') || mid.contains("0.0") || mid.ends_with('%') {
                        share_hint = Some(mid.to_string());
                    }
                }
                fields.last().map(|s| s.as_str())
            } else {
                header_map
                    .traffic_col
                    .and_then(|idx| fields.get(idx))
                    .or_else(|| if fields.len() >= 3 { fields.last() } else { None })
                    .map(|s| s.as_str())
            };

            let (t_val, t_raw, t_label) = traffic_cell
                .map(classify_traffic_cell)
                .unwrap_or((None, None, None));

            let explicit_class = header_map
                .class_col
                .and_then(|idx| fields.get(idx))
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .or(t_label)
                .or_else(|| file_level_class.clone());

            let demand_raw = header_map
                .demand_col
                .and_then(|idx| fields.get(idx))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let demand_value = demand_raw.as_deref().and_then(parse_numeric_metric);

            let supply_raw = header_map
                .supply_col
                .and_then(|idx| fields.get(idx))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let supply_value = supply_raw.as_deref().and_then(parse_numeric_metric);

            if let Some(existing) = merged_new.get_mut(&keyword) {
                deduplicated_count += 1;
                existing.source_files.insert(src.file_name.clone());
                if existing.source_type != "search_query" && source_type == "search_query" {
                    existing.source_type = source_type;
                    if row_source_url.is_some() {
                        existing.source_url = row_source_url;
                    }
                } else if existing.source_url.is_none() && row_source_url.is_some() {
                    existing.source_url = row_source_url;
                }
                if let Some(v) = t_val {
                    if existing.traffic_value.map_or(true, |old| v > old) {
                        existing.traffic_value = Some(v);
                        existing.traffic_raw = t_raw.clone();
                    }
                } else if existing.traffic_raw.is_none() {
                    existing.traffic_raw = t_raw;
                }
                if let Some(cls) = explicit_class {
                    if existing.provider_classification.is_none() || cls == "Hidden Gem" {
                        existing.provider_classification = Some(cls);
                    }
                }
                if existing.share_hint_raw.is_none() && share_hint.is_some() {
                    existing.share_hint_raw = share_hint;
                }
                if existing.demand_raw.is_none() && demand_raw.is_some() {
                    existing.demand_raw = demand_raw;
                    existing.demand_value = demand_value;
                }
                if existing.supply_raw.is_none() && supply_raw.is_some() {
                    existing.supply_raw = supply_raw;
                    existing.supply_value = supply_value;
                }
            } else {
                let mut source_files = HashSet::new();
                source_files.insert(src.file_name.clone());
                merged_new.insert(
                    keyword.clone(),
                    MergedRawCandidate {
                        keyword,
                        source_type,
                        source_url: row_source_url,
                        provider_classification: explicit_class,
                        traffic_raw: t_raw,
                        traffic_value: t_val,
                        share_hint_raw: share_hint,
                        demand_raw,
                        demand_value,
                        supply_raw,
                        supply_value,
                        source_files,
                    },
                );
            }
        }
    }

    let is_append = options.merge_mode != "replace" && previous_snapshot.is_some();
    let prev_map: HashMap<String, &MarketKeywordItem> = if is_append {
        previous_snapshot
            .unwrap()
            .keywords
            .iter()
            .filter(|k| !is_unsafe_adult_content(&k.keyword, ""))
            .map(|k| (k.keyword.to_ascii_lowercase(), k))
            .collect()
    } else {
        HashMap::new()
    };

    if merged_new.is_empty() && prev_map.is_empty() {
        return Err(
            "EMPTY_SAFE_DATASET: No valid, safe keywords remained after parsing and 21+ safety filtering."
                .to_string(),
        );
    }

    let cumulative_batches: u32 = if is_append {
        previous_snapshot
            .map(|p| p.overview.cumulative_batches.max(1) + 1)
            .unwrap_or(1)
    } else {
        1
    };

    // Combine all keywords (newly uploaded + historical retained) for percentile & sibling indexing
    let mut all_traffics: Vec<f64> = merged_new
        .values()
        .filter_map(|c| c.traffic_value)
        .chain(prev_map.values().filter_map(|p| p.traffic_value))
        .collect();
    all_traffics.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let max_traffic = all_traffics.last().copied().unwrap_or(1.0).max(1.0);
    let p70_traffic = if all_traffics.is_empty() {
        3000.0
    } else {
        all_traffics[(all_traffics.len() * 70 / 100).min(all_traffics.len() - 1)]
    };

    let mut all_keywords_set: BTreeMap<String, ()> = BTreeMap::new();
    for k in merged_new.keys() {
        all_keywords_set.insert(k.clone(), ());
    }
    for k in prev_map.keys() {
        all_keywords_set.insert(k.clone(), ());
    }

    let all_keywords_vec: Vec<String> = all_keywords_set.into_keys().collect();
    let total_unique = all_keywords_vec.len();

    let mut domains_vec: Vec<DomainClassification> = Vec::with_capacity(total_unique);
    let mut topic_ids_vec: Vec<&'static str> = Vec::with_capacity(total_unique);
    let mut trademark_vec: Vec<bool> = Vec::with_capacity(total_unique);
    let mut peak_months_vec: Vec<Vec<u8>> = Vec::with_capacity(total_unique);

    for kw in &all_keywords_vec {
        let dom = classify_keyword_domain(kw, &options.category_name);
        topic_ids_vec.push(dom.topic_id);
        domains_vec.push(dom);
        trademark_vec.push(has_trademark_or_ip_risk(kw));
        peak_months_vec.push(detect_seasonal_peak_months(kw));
    }

    let mut siblings_vec =
        compute_related_keywords_indexed(&all_keywords_vec, &topic_ids_vec, &trademark_vec);

    let active_tool_ids: HashSet<String> =
        tools.iter().map(|t| t.id.to_ascii_lowercase()).collect();

    let mut keyword_items: Vec<MarketKeywordItem> = Vec::with_capacity(total_unique);
    let mut retained_historical_count = 0usize;

    for (idx, kw) in all_keywords_vec.into_iter().enumerate() {
        let prev_item = prev_map.get(&kw).copied();
        let new_cand = merged_new.remove(&kw);

        let domain = &domains_vec[idx];
        let trademark_risk = trademark_vec[idx];
        let peak_months = std::mem::take(&mut peak_months_vec[idx]);
        let siblings = std::mem::take(&mut siblings_vec[idx]);
        let word_count = kw.split_whitespace().count();

        match (prev_item, new_cand) {
            // Case A & B: Present in current upload (either brand new OR corroborated with previous wave!)
            (maybe_prev, Some(cand)) => {
                let batch_appearances = maybe_prev
                    .map(|p| {
                        deduplicated_count += 1;
                        p.batch_appearances.max(1) + 1
                    })
                    .unwrap_or(1);
                let first_seen_at = maybe_prev
                    .and_then(|p| p.first_seen_at.clone())
                    .or_else(|| Some(now_iso.clone()));
                let previous_traffic_value = maybe_prev.and_then(|p| p.traffic_value);

                let traffic_value = cand.traffic_value.or(previous_traffic_value);
                let traffic_raw = cand
                    .traffic_raw
                    .or_else(|| maybe_prev.and_then(|p| p.traffic_raw.clone()));

                let provider_classification = cand
                    .provider_classification
                    .or_else(|| {
                        maybe_prev.and_then(|p| {
                            if p.provider_classification.as_deref() == Some("Hidden Gem") {
                                Some("Hidden Gem".to_string())
                            } else {
                                None
                            }
                        })
                    })
                    .or_else(|| {
                        traffic_value.and_then(|tv| {
                            if tv >= p70_traffic {
                                Some("High Traffic".to_string())
                            } else {
                                None
                            }
                        })
                    });

                let trend_direction = match maybe_prev {
                    None => "new".to_string(),
                    Some(p) => {
                        let was_gem_only = p.provider_classification.as_deref()
                            == Some("Hidden Gem")
                            && p.traffic_value.is_none();
                        if was_gem_only && cand.traffic_value.is_some() {
                            "breakout".to_string()
                        } else if let (Some(old_t), Some(new_t)) =
                            (p.traffic_value, cand.traffic_value)
                        {
                            if new_t >= old_t * 1.10 {
                                "rising".to_string()
                            } else if new_t <= old_t * 0.85 {
                                "cooling".to_string()
                            } else {
                                "stable".to_string()
                            }
                        } else {
                            "stable".to_string()
                        }
                    }
                };

                let is_hidden_gem = provider_classification.as_deref() == Some("Hidden Gem");
                let source_count = (cand.source_files.len() as u32)
                    .saturating_add(maybe_prev.map(|p| p.source_count).unwrap_or(0));

                let mut opp: i32 = match (is_hidden_gem, traffic_value) {
                    (true, Some(tv)) => 82 + ((tv / max_traffic) * 10.0).round() as i32,
                    (true, None) => 77,
                    (false, Some(tv)) => 54 + ((tv / max_traffic) * 24.0).round() as i32,
                    (false, None) => 52,
                };
                match word_count {
                    1 => opp -= 8,
                    2..=4 => opp += 8,
                    5..=7 => opp += 3,
                    8..=11 => opp -= 3,
                    _ => opp -= 9,
                }
                if batch_appearances >= 2 {
                    opp += ((batch_appearances - 1).min(3) * 4) as i32;
                }
                if trend_direction == "breakout" || trend_direction == "rising" {
                    opp += 5;
                }

                let (action_verdict, action_label, timing_delta, timing_risk) =
                    evaluate_action_timing(
                        &kw,
                        &peak_months,
                        trademark_risk,
                        opp,
                        is_hidden_gem,
                        batch_appearances,
                        ref_year,
                        ref_month,
                        data_lag_months,
                    );
                opp += timing_delta;
                if trademark_risk {
                    opp = opp.min(24);
                }
                let opportunity_score = opp.clamp(12, 98) as u8;

                let mut conf: i32 = 70;
                if traffic_value.is_some() {
                    conf += 8;
                }
                if provider_classification.is_some() {
                    conf += 6;
                }
                if batch_appearances >= 2 {
                    conf += ((batch_appearances - 1).min(3) * 6) as i32;
                }
                let confidence_score = conf.clamp(50, 98) as u8;

                let competition_hint = if trademark_risk {
                    "Brand / IP Restricted".to_string()
                } else if is_hidden_gem {
                    "Low Competition".to_string()
                } else if word_count == 1 {
                    "High Supply (Broad)".to_string()
                } else if traffic_value.map_or(false, |v| v >= p70_traffic) {
                    "Competitive / High Demand".to_string()
                } else {
                    "Moderate Competition".to_string()
                };

                let preserved_ai = maybe_prev.filter(|p| p.ai_enriched && !trademark_risk);

                let (rec_tool_id, rec_tool_name, rec_tool_reason): (
                    Option<String>,
                    Option<String>,
                    String,
                ) = (None, None, String::new());

                let (why_it_matters, creative_angles, buyer_use_case, ai_enriched) =
                    if let Some(p_ai) = preserved_ai {
                        (
                            p_ai.why_it_matters.clone(),
                            p_ai.creative_angles.clone(),
                            p_ai.buyer_use_case.clone(),
                            true,
                        )
                    } else {
                        let (w, c, b) = build_deterministic_narrative(
                            &kw,
                            &options.agency_name,
                            &options.category_name,
                            provider_classification.as_deref(),
                            traffic_value,
                            batch_appearances,
                            &action_verdict,
                            domain,
                            trademark_risk,
                        );
                        (w, c, b, false)
                    };

                let risk_note = timing_risk
                    .or_else(|| preserved_ai.and_then(|p| p.risk_note.clone()))
                    .or_else(|| {
                        if word_count == 1 && !is_hidden_gem {
                            Some("Single-word broad keyword: add a specific style, theme, or use-case modifier to rank faster.".to_string())
                        } else {
                            None
                        }
                    });

                let source_url = cand
                    .source_url
                    .or_else(|| maybe_prev.and_then(|p| p.source_url.clone()));

                keyword_items.push(MarketKeywordItem {
                    id: make_keyword_id(&kw),
                    keyword: kw.clone(),
                    source_type: cand.source_type,
                    source_url,
                    provider_classification,
                    traffic_raw,
                    traffic_value,
                    share_hint_raw: cand.share_hint_raw,
                    demand_raw: cand.demand_raw,
                    demand_value: cand.demand_value,
                    supply_raw: cand.supply_raw,
                    supply_value: cand.supply_value,
                    source_count,
                    opportunity_score,
                    confidence_score,
                    competition_hint,
                    topic_id: domain.topic_id.to_string(),
                    topic_name: domain.topic_name.to_string(),
                    intent_type: domain.intent_type.to_string(),
                    seasonality: domain.seasonality.to_string(),
                    trademark_risk,
                    why_it_matters,
                    creative_angles,
                    buyer_use_case,
                    recommended_asset_type: recommend_asset_format(
                        &kw,
                        &options.category_name,
                        domain.topic_id,
                    ),
                    related_keywords: siblings,
                    risk_note,
                    ai_enriched,
                    batch_appearances,
                    first_seen_at,
                    last_seen_at: Some(now_iso.clone()),
                    previous_traffic_value,
                    trend_direction,
                    action_verdict,
                    action_label,
                    peak_months,
                    recommended_tool_id: rec_tool_id,
                    recommended_tool_name: rec_tool_name,
                    recommended_tool_reason: rec_tool_reason,
                });
            }

            // Case C: Historical keyword from previous waves (retained with gentle time-decay & refreshed calendar timing!)
            (Some(prev), None) => {
                retained_historical_count += 1;
                let mut refreshed = prev.clone();
                refreshed.trend_direction = "historical".to_string();
                refreshed.related_keywords = siblings;
                if refreshed.peak_months.is_empty() {
                    refreshed.peak_months = peak_months.clone();
                }
                let is_gem = refreshed.provider_classification.as_deref() == Some("Hidden Gem");
                let decayed_base = (refreshed.opportunity_score as i32 - 4).max(15);
                let (verdict, label, t_delta, t_risk) = evaluate_action_timing(
                    &kw,
                    &refreshed.peak_months,
                    trademark_risk,
                    decayed_base,
                    is_gem,
                    refreshed.batch_appearances,
                    ref_year,
                    ref_month,
                    data_lag_months,
                );
                refreshed.action_verdict = verdict;
                refreshed.action_label = label;
                refreshed.opportunity_score = (decayed_base + t_delta / 2).clamp(12, 92) as u8;
                if refreshed.risk_note.is_none() {
                    refreshed.risk_note = t_risk;
                }
                refreshed.recommended_tool_id = None;
                refreshed.recommended_tool_name = None;
                refreshed.recommended_tool_reason.clear();
                keyword_items.push(refreshed);
            }

            (None, None) => {}
        }
    }

    // Sort priority: Build Now / Upcoming Peak first, then Opportunity Score DESC, Multi-Batch Appearances DESC
    keyword_items.sort_by(|a, b| {
        let rank_verdict = |v: &str| -> u8 {
            match v {
                "upcoming_peak" => 4,
                "build_now" => 4,
                "evergreen_safe" => 3,
                "off_season_hold" => 2,
                _ => 1,
            }
        };
        rank_verdict(&b.action_verdict)
            .cmp(&rank_verdict(&a.action_verdict))
            .then_with(|| b.opportunity_score.cmp(&a.opportunity_score))
            .then_with(|| b.batch_appearances.cmp(&a.batch_appearances))
            .then_with(|| {
                b.traffic_value
                    .unwrap_or(-1.0)
                    .partial_cmp(&a.traffic_value.unwrap_or(-1.0))
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });

    // Aggregate Topic Clusters with Dominant Tool Recommendation
    let mut topic_buckets: HashMap<String, Vec<&MarketKeywordItem>> = HashMap::new();
    for item in &keyword_items {
        topic_buckets
            .entry(item.topic_id.clone())
            .or_default()
            .push(item);
    }

    let mut topics: Vec<MarketTopicCluster> = topic_buckets
        .into_iter()
        .map(|(topic_id, items)| {
            let first = items[0];
            let dom = classify_keyword_domain(&first.keyword, &options.category_name);
            let count = items.len();
            let gem_count = items
                .iter()
                .filter(|k| k.provider_classification.as_deref() == Some("Hidden Gem"))
                .count();
            let sum_opp: usize = items.iter().map(|k| k.opportunity_score as usize).sum();
            let avg_opp = (sum_opp / count.max(1)) as u8;

            let traffic_vals: Vec<f64> = items.iter().filter_map(|k| k.traffic_value).collect();
            let avg_traffic = if traffic_vals.is_empty() {
                None
            } else {
                Some((traffic_vals.iter().sum::<f64>() / traffic_vals.len() as f64).round())
            };

            let top_keywords: Vec<String> = items
                .iter()
                .filter(|k| !k.trademark_risk && k.action_verdict != "off_season_hold")
                .take(5)
                .map(|k| k.keyword.clone())
                .collect();

            let build_now_in_cluster = items
                .iter()
                .filter(|k| matches!(k.action_verdict.as_str(), "build_now" | "upcoming_peak"))
                .count();
            let cluster_action = if build_now_in_cluster * 2 >= count.max(1) {
                "High Priority Cluster".to_string()
            } else {
                "Steady Evergreen".to_string()
            };

            MarketTopicCluster {
                id: topic_id,
                name: first.topic_name.clone(),
                keyword_count: count,
                hidden_gem_count: gem_count,
                avg_opportunity_score: avg_opp,
                avg_traffic,
                seasonality: dom.seasonality.to_string(),
                top_keywords,
                creative_direction: dom.topic_direction.to_string(),
                recommended_tool_id: None,
                recommended_tool_name: None,
                action_label: cluster_action,
            }
        })
        .collect();

    topics.sort_by(|a, b| {
        b.hidden_gem_count
            .cmp(&a.hidden_gem_count)
            .then_with(|| b.avg_opportunity_score.cmp(&a.avg_opportunity_score))
            .then_with(|| b.keyword_count.cmp(&a.keyword_count))
    });

    let hidden_gem_count = keyword_items
        .iter()
        .filter(|k| k.provider_classification.as_deref() == Some("Hidden Gem"))
        .count();
    let high_traffic_count = keyword_items
        .iter()
        .filter(|k| k.provider_classification.as_deref() == Some("High Traffic"))
        .count();
    let measured_traffic_count = keyword_items
        .iter()
        .filter(|k| k.traffic_value.is_some())
        .count();
    let trademark_risk_count = keyword_items.iter().filter(|k| k.trademark_risk).count();
    let seasonal_count = keyword_items
        .iter()
        .filter(|k| k.seasonality == "Seasonal")
        .count();
    let evergreen_count = keyword_items.len().saturating_sub(seasonal_count);
    let multi_batch_verified_count = keyword_items
        .iter()
        .filter(|k| k.batch_appearances >= 2)
        .count();
    let build_now_count = keyword_items
        .iter()
        .filter(|k| matches!(k.action_verdict.as_str(), "build_now" | "upcoming_peak"))
        .count();
    let upcoming_peak_count = keyword_items
        .iter()
        .filter(|k| k.action_verdict == "upcoming_peak")
        .count();
    let hold_seasonal_count = keyword_items
        .iter()
        .filter(|k| k.action_verdict == "off_season_hold")
        .count();

    let initial_forecast_3m = build_three_month_forecast(&keyword_items, ref_year, ref_month);

    let lead_topics_names = topics
        .iter()
        .take(3)
        .map(|t| t.name.as_str())
        .collect::<Vec<_>>()
        .join(", ");

    let next_prime_events = initial_forecast_3m
        .get(1)
        .or_else(|| initial_forecast_3m.first())
        .map(|f| {
            format!(
                "{} ({})",
                f.month_label,
                f.calendar_events
                    .iter()
                    .take(2)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        })
        .unwrap_or_else(|| "upcoming seasonal campaigns".to_string());

    let _ = tools;
    let _ = active_tool_ids;
    let mut overview = MarketDatasetOverview {
        total_keywords: keyword_items.len(),
        hidden_gem_count,
        high_traffic_count,
        measured_traffic_count,
        trademark_risk_count,
        seasonal_count,
        evergreen_count,
        topic_count: topics.len(),
        cumulative_batches,
        data_lag_months,
        multi_batch_verified_count,
        build_now_count,
        upcoming_peak_count,
        market_summary: format!(
            "{} ({}) now holds {} validated keywords across {} accumulated dataset wave(s), led by {}. {} keywords are ready to Build Now ({} multi-wave verified, {} peaking in the next 3 months).",
            options.agency_name,
            options.category_name,
            keyword_items.len(),
            cumulative_batches,
            if lead_topics_names.is_empty() {
                "core commercial niches"
            } else {
                &lead_topics_names
            },
            build_now_count,
            multi_batch_verified_count,
            upcoming_peak_count
        ),
        recommended_focus: format!(
            "Filter by 'Build Now' or '3-Month Forecast' ({next_prime_events}) and prioritize top Hidden Gems in {}.",
            topics.first().map(|t| t.name.as_str()).unwrap_or("top clusters")
        ),
        caution_area: format!(
            "Accounting for the {data_lag_months}-month CSV lag, {} past-peak seasonal items were automatically marked 'Hold' and {} trademark/IP terms were flagged 'Skip'.",
            hold_seasonal_count, trademark_risk_count
        ),
    };

    // AI Enrichment: Gemini (Multi-Key) or Local Ollama
    let mut ai_model_used: Option<String> = None;
    let max_ai = options.max_ai_keywords.unwrap_or(60);

    match options.ai_provider.as_str() {
        "gemini" if !options.gemini_api_keys.is_empty() => {
            let model = options
                .gemini_model
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(DEFAULT_GEMINI_MODEL);
            let newly_enriched = run_gemini_enrichment(
                &options.gemini_api_keys,
                model,
                &options.agency_name,
                &options.category_name,
                data_lag_months,
                &current_date_iso,
                &tools,
                &mut keyword_items,
                &mut overview,
                &topics,
                &initial_forecast_3m,
                max_ai,
            )
            .await;
            if newly_enriched > 0 || keyword_items.iter().any(|k| k.ai_enriched) {
                ai_model_used = Some(format!("gemini:{model}"));
            }
        }
        "ollama" => {
            if let Ok(base_url) = normalize_loopback_ollama_url(options.ollama_base_url.as_deref())
            {
                let chosen_model = match options
                    .ollama_model
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    Some(m) => Some(m.to_string()),
                    None => {
                        check_ollama_status(Some(base_url.clone()))
                            .await
                            .recommended_model
                    }
                };
                if let Some(model) = chosen_model {
                    let newly_enriched = run_ollama_enrichment(
                        &base_url,
                        &model,
                        &options.agency_name,
                        &options.category_name,
                        data_lag_months,
                        &current_date_iso,
                        &tools,
                        &mut keyword_items,
                        &mut overview,
                        max_ai,
                    )
                    .await;
                    if newly_enriched > 0 || keyword_items.iter().any(|k| k.ai_enriched) {
                        ai_model_used = Some(format!("ollama:{model}"));
                    }
                }
            }
        }
        _ => {
            if previous_snapshot.is_some() && keyword_items.iter().any(|k| k.ai_enriched) {
                ai_model_used = previous_snapshot.and_then(|p| p.ai_model_used.clone());
            }
        }
    }

    let ai_enriched_count = keyword_items.iter().filter(|k| k.ai_enriched).count();

    // Recompute counts & final 3-month forecast in case AI refined action verdicts or tool picks
    overview.build_now_count = keyword_items
        .iter()
        .filter(|k| matches!(k.action_verdict.as_str(), "build_now" | "upcoming_peak"))
        .count();
    overview.upcoming_peak_count = keyword_items
        .iter()
        .filter(|k| k.action_verdict == "upcoming_peak")
        .count();
    let forecast_3m = build_three_month_forecast(&keyword_items, ref_year, ref_month);

    let batch_id = format!(
        "mbat_{}_{}",
        now.timestamp_millis(),
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    );

    let snapshot = MarketDatasetSnapshot {
        schema_version: 1,
        batch_id,
        agency_id: options.agency_id.clone(),
        agency_name: options.agency_name.clone(),
        category_id: options.category_id.clone(),
        category_name: options.category_name.clone(),
        published_at: now_iso,
        ai_model_used,
        audit: MarketDatasetAudit {
            source_file_count: sources.len(),
            raw_row_count,
            blocked_adult_count,
            invalid_row_count,
            deduplicated_count,
            final_keyword_count: keyword_items.len(),
            ai_enriched_count,
            retained_historical_count,
            multi_batch_verified_count,
        },
        overview,
        topics,
        forecast_3m,
        keywords: keyword_items,
    };

    encode_snapshot_to_bundle(snapshot)
}

pub fn decode_gzip_base64_snapshot(
    gzip_base64: &str,
    expected_sha256: Option<&str>,
) -> Result<MarketDatasetSnapshot, String> {
    let gz_bytes = BASE64_STD
        .decode(gzip_base64.trim())
        .map_err(|e| format!("DECODE_ERROR: Invalid base64 snapshot: {e}"))?;

    if let Some(expected) = expected_sha256.map(str::trim).filter(|s| !s.is_empty()) {
        let mut hasher = Sha256::new();
        hasher.update(&gz_bytes);
        let actual = format!("{:x}", hasher.finalize());
        if !actual.eq_ignore_ascii_case(expected) {
            return Err("INTEGRITY_ERROR: Existing snapshot SHA-256 mismatch.".to_string());
        }
    }

    let mut decoder = GzDecoder::new(&gz_bytes[..]);
    let mut json_bytes = Vec::new();
    decoder
        .read_to_end(&mut json_bytes)
        .map_err(|e| format!("DECOMPRESS_ERROR: {e}"))?;

    serde_json::from_slice::<MarketDatasetSnapshot>(&json_bytes)
        .map_err(|e| format!("PARSE_ERROR: {e}"))
}

pub fn encode_snapshot_to_bundle(
    snapshot: MarketDatasetSnapshot,
) -> Result<PreparedPublishBundle, String> {
    let json_bytes = serde_json::to_vec(&snapshot)
        .map_err(|e| format!("SERIALIZATION_ERROR: Failed to serialize dataset snapshot: {e}"))?;

    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(&json_bytes)
        .map_err(|e| format!("COMPRESSION_ERROR: Failed to compress dataset snapshot: {e}"))?;
    let gz_bytes = encoder
        .finish()
        .map_err(|e| format!("COMPRESSION_ERROR: Failed to finalize gzip stream: {e}"))?;

    let mut hasher = Sha256::new();
    hasher.update(&gz_bytes);
    let sha256_hex = format!("{:x}", hasher.finalize());

    let compressed_bytes = gz_bytes.len();
    let full_b64 = BASE64_STD.encode(&gz_bytes);

    let chunks: Vec<String> = full_b64
        .as_bytes()
        .chunks(MAX_CHUNK_CHARS)
        .map(|slice| String::from_utf8_lossy(slice).to_string())
        .collect();

    Ok(PreparedPublishBundle {
        snapshot,
        sha256_hex,
        compressed_bytes,
        chunks,
    })
}

pub fn read_csv_files_from_paths(paths: &[String]) -> Result<Vec<CsvInputSource>, String> {
    if paths.is_empty() {
        return Err("INVALID_REQUEST: Please select at least one CSV file.".to_string());
    }
    let mut out = Vec::with_capacity(paths.len());
    for raw_path in paths {
        let p = Path::new(raw_path.trim());
        if !p.exists() || !p.is_file() {
            return Err(format!("FILE_NOT_FOUND: CSV file does not exist: {raw_path}"));
        }
        let ext_ok = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| matches!(e.to_ascii_lowercase().as_str(), "csv" | "tsv" | "txt"))
            .unwrap_or(false);
        if !ext_ok {
            return Err(format!(
                "INVALID_FILE_TYPE: Only .csv files are supported ({raw_path})."
            ));
        }
        let bytes = std::fs::read(p)
            .map_err(|e| format!("IO_ERROR: Failed to read CSV file '{raw_path}': {e}"))?;
        if bytes.len() > 40 * 1024 * 1024 {
            return Err(format!(
                "FILE_TOO_LARGE: CSV file '{raw_path}' exceeds 40 MB limit."
            ));
        }
        let content = String::from_utf8_lossy(&bytes).to_string();
        let file_name = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("batch.csv")
            .to_string();
        out.push(CsvInputSource { file_name, content });
    }
    Ok(out)
}

// =============================================================================
// Unit Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_adobe_stock_unescaped_quotes_and_4_column_rows_accurately() {
        let line_quirk = r#""2","https://stock.adobe.com/search?k="happy+weekend","0.01","4100""#;
        let f2 = split_provider_csv_fields(line_quirk);
        assert_eq!(f2.len(), 4);
        assert_eq!(f2[3], "4100");
        let (kw, _) = extract_keyword_from_url_or_text(&f2[1]).unwrap();
        assert_eq!(kw, "happy weekend");
    }

    #[test]
    fn extracts_adobe_calendar_free_and_vecteezy_search_and_asset_slugs() {
        assert_eq!(
            extract_keyword_from_url_or_text("https://stock.adobe.com/calendar/valentines+day"),
            Some(("valentines day".to_string(), "calendar_event".to_string()))
        );
        assert_eq!(
            extract_keyword_from_url_or_text(
                "https://www.vecteezy.com/free-vector/love-emoji?Cs3fpdG=6E9Ju9dc6&page=19"
            ),
            Some(("love emoji".to_string(), "search_query".to_string()))
        );
        assert_eq!(
            extract_keyword_from_url_or_text(
                "https://www.vecteezy.com/vector-art/55406806-diagram-of-an-animal-cell-anatomy"
            ),
            Some((
                "diagram of an animal cell anatomy".to_string(),
                "asset_slug".to_string()
            ))
        );
    }

    #[test]
    fn blocks_21_plus_and_lingerie_while_keeping_safe_wildlife_and_anatomy() {
        assert!(is_unsafe_adult_content(
            "",
            "https://www.vecteezy.com/vector-art/37446396-types-of-bras-big-vector-collection-of-lingerie-set-of-underwear"
        ));
        for blocked in [
            "teen fashion",
            "female portrait vector",
            "lesbian pride flag",
            "lesbians couple",
            "hot summer sale",
            "super mom card",
        ] {
            assert!(is_unsafe_adult_content(blocked, ""), "expected blocked: {blocked}");
        }
        assert!(!is_unsafe_adult_content("human body anatomy", ""));
        assert!(!is_unsafe_adult_content("peacock feather vector", ""));
        assert!(!is_unsafe_adult_content("photo frame mockup", ""));
        assert!(!is_unsafe_adult_content("happy moment banner", ""));
    }

    #[tokio::test]
    async fn accumulates_historical_batches_applies_3_month_lag_and_recommends_asset_creator_tools()
    {
        // Wave 1 uploaded earlier
        let wave1_csv = r#"No,Link_URL,Traffic
"1","https://stock.adobe.com/search?k="cute+fox","0.01","Hidden Gem"
"2","https://stock.adobe.com/search?k=wood+grain+vector","Hidden Gem"
"3","https://www.vecteezy.com/free-vector/blue-gray-background","3800"
"4","https://stock.adobe.com/search?k=pumpkin","4100"
"5","https://stock.adobe.com/calendar/valentines+day","1900""#;

        let base_opts = ProcessCsvBatchOptions {
            agency_id: "adobe-stock".to_string(),
            agency_name: "Adobe Stock".to_string(),
            category_id: "adobe-stock__vector".to_string(),
            category_name: "Vector".to_string(),
            merge_mode: "append".to_string(),
            data_lag_months: 3,
            ai_provider: "none".to_string(),
            gemini_api_keys: vec![],
            gemini_model: None,
            ollama_base_url: None,
            ollama_model: None,
            max_ai_keywords: None,
            available_tools: vec![
                StudioToolBrief {
                    id: "background".to_string(),
                    name: "Background".to_string(),
                    description: "Generate clean microstock-ready backgrounds.".to_string(),
                    help_description: String::new(),
                },
                StudioToolBrief {
                    id: "mascot".to_string(),
                    name: "Mascot".to_string(),
                    description: "Design consistent character and mascot illustrations."
                        .to_string(),
                    help_description: String::new(),
                },
                StudioToolBrief {
                    id: "pattern".to_string(),
                    name: "Pattern".to_string(),
                    description: "Create seamless repeating patterns.".to_string(),
                    help_description: String::new(),
                },
            ],
            reference_year_month: Some((2026, 12)), // Evaluated in December 2026!
        };

        let wave1 = process_csv_batch_to_bundle(
            &[CsvInputSource {
                file_name: "wave1.csv".to_string(),
                content: wave1_csv.to_string(),
            }],
            None,
            &base_opts,
        )
        .await
        .expect("wave 1 succeeds");

        assert_eq!(wave1.snapshot.overview.cumulative_batches, 1);
        assert_eq!(wave1.snapshot.keywords.len(), 5);

        // Verify December 3-month lag timing on Wave 1:
        // - `pumpkin` (peak Oct = 2 months ago!) -> `off_season_hold`!
        let pumpkin = wave1
            .snapshot
            .keywords
            .iter()
            .find(|k| k.keyword == "pumpkin")
            .unwrap();
        assert_eq!(pumpkin.action_verdict, "off_season_hold");

        // - `valentines day` (peak Feb = 2 months ahead!) -> `upcoming_peak`!
        let val = wave1
            .snapshot
            .keywords
            .iter()
            .find(|k| k.keyword == "valentines day")
            .unwrap();
        assert_eq!(val.action_verdict, "upcoming_peak");

        // Market Insight no longer assigns tool recommendations
        for kw in &wave1.snapshot.keywords {
            assert_eq!(kw.recommended_tool_id, None);
            assert_eq!(kw.recommended_tool_name, None);
        }

        // Wave 2: Append new CSV where `cute fox` graduates to 3200 Traffic + a brand new keyword
        let wave2_csv = r#"No,Link_URL,Traffic
"1","https://stock.adobe.com/search?k=cute+fox","3200"
"2","https://www.vecteezy.com/vector-art/5419665-ramadan-calendar-2022","3100""#;

        let wave2 = process_csv_batch_to_bundle(
            &[CsvInputSource {
                file_name: "wave2.csv".to_string(),
                content: wave2_csv.to_string(),
            }],
            Some(&wave1.snapshot),
            &base_opts,
        )
        .await
        .expect("wave 2 cumulative append succeeds");

        assert_eq!(wave2.snapshot.overview.cumulative_batches, 2);
        // 5 from Wave 1 + 1 new (`ramadan calendar 2022`), with `cute fox` merged = 6 total!
        assert_eq!(wave2.snapshot.keywords.len(), 6);
        assert_eq!(wave2.snapshot.audit.retained_historical_count, 4);
        assert_eq!(wave2.snapshot.audit.multi_batch_verified_count, 1);

        let fox2 = wave2
            .snapshot
            .keywords
            .iter()
            .find(|k| k.keyword == "cute fox")
            .unwrap();
        assert_eq!(fox2.batch_appearances, 2);
        assert_eq!(fox2.trend_direction, "breakout");
        assert_eq!(fox2.traffic_value, Some(3200.0));
        assert_eq!(fox2.provider_classification.as_deref(), Some("Hidden Gem"));
        assert_eq!(
            fox2.source_url.as_deref(),
            Some("https://stock.adobe.com/search?k=cute+fox")
        );

        let old_cal = wave2
            .snapshot
            .keywords
            .iter()
            .find(|k| k.keyword == "ramadan calendar 2022")
            .unwrap();
        assert_eq!(old_cal.action_verdict, "off_season_hold");
        assert_eq!(
            old_cal.source_url.as_deref(),
            Some("https://www.vecteezy.com/vector-art/5419665-ramadan-calendar-2022")
        );

        // Verify 3-Month Forward Demand Forecast from December 2026 -> Jan, Feb, Mar 2027
        assert_eq!(wave2.snapshot.forecast_3m.len(), 3);
        assert_eq!(wave2.snapshot.forecast_3m[0].month_label, "January 2027");
        assert_eq!(wave2.snapshot.forecast_3m[1].month_label, "February 2027");
        assert_eq!(wave2.snapshot.forecast_3m[2].month_label, "March 2027");
        assert!(wave2.snapshot.forecast_3m[1]
            .top_csv_picks
            .iter()
            .any(|p| p.keyword == "valentines day"));
    }

    #[test]
    fn indexed_related_keywords_matches_bruteforce_100_percent() {
        let keywords: Vec<String> = vec![
            "abstract blue background".to_string(),
            "abstract geometric pattern".to_string(),
            "blue floral card".to_string(),
            "blue gray background".to_string(),
            "clean minimal banner".to_string(),
            "disney castle background".to_string(),
            "floral seamless pattern".to_string(),
            "golden luxury frame".to_string(),
            "minimal blue wallpaper".to_string(),
            "wood grain texture".to_string(),
        ];
        let topics: Vec<&'static str> = vec!["backgrounds-surfaces"; keywords.len()];
        let tm_flags: Vec<bool> = keywords
            .iter()
            .map(|k| has_trademark_or_ip_risk(k))
            .collect();
        assert!(tm_flags[5]); // disney is trademarked

        let fast = compute_related_keywords_indexed(&keywords, &topics, &tm_flags);

        for (i, kw) in keywords.iter().enumerate() {
            let kw_tokens: HashSet<&str> = kw
                .split_whitespace()
                .filter(|w| w.len() >= 3 && *w != "vector" && *w != "free")
                .collect();
            let mut scored: Vec<(usize, &String)> = keywords
                .iter()
                .enumerate()
                .filter(|(j, other)| *j != i && !tm_flags[*j] && *other != kw)
                .map(|(_, other)| {
                    let overlap = other
                        .split_whitespace()
                        .filter(|t| kw_tokens.contains(t))
                        .count();
                    (overlap, other)
                })
                .collect();
            scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.len().cmp(&b.1.len())));
            let mut expected: Vec<String> =
                scored.into_iter().take(6).map(|(_, s)| s.clone()).collect();
            expected.dedup();
            assert_eq!(fast[i], expected, "mismatch for '{kw}'");
        }
    }

    #[tokio::test]
    async fn preserves_existing_ai_enriched_narratives_across_append_waves() {
        let csv1 = "No,Link_URL,Traffic\n1,https://stock.adobe.com/search?k=cute+panda+mascot,Hidden Gem";
        let opts = ProcessCsvBatchOptions {
            agency_id: "adobe-stock".to_string(),
            agency_name: "Adobe Stock".to_string(),
            category_id: "adobe-stock__vector".to_string(),
            category_name: "Vector".to_string(),
            merge_mode: "append".to_string(),
            data_lag_months: 3,
            ai_provider: "none".to_string(),
            gemini_api_keys: vec![],
            gemini_model: None,
            ollama_base_url: None,
            ollama_model: None,
            max_ai_keywords: None,
            available_tools: default_studio_tool_briefs(),
            reference_year_month: Some((2026, 12)),
        };

        let mut b1 = process_csv_batch_to_bundle(
            &[CsvInputSource {
                file_name: "w1.csv".to_string(),
                content: csv1.to_string(),
            }],
            None,
            &opts,
        )
        .await
        .unwrap();

        b1.snapshot.keywords[0].ai_enriched = true;
        b1.snapshot.keywords[0].why_it_matters = "Custom Gemini Strategic Insight".to_string();
        b1.snapshot.ai_model_used = Some("gemini:gemini-2.5-flash".to_string());

        let csv2 = "No,Link_URL,Traffic\n1,https://stock.adobe.com/search?k=cute+panda+mascot,4500";
        let b2 = process_csv_batch_to_bundle(
            &[CsvInputSource {
                file_name: "w2.csv".to_string(),
                content: csv2.to_string(),
            }],
            Some(&b1.snapshot),
            &opts,
        )
        .await
        .unwrap();

        let panda = &b2.snapshot.keywords[0];
        assert!(panda.ai_enriched);
        assert_eq!(panda.batch_appearances, 2);
        assert_eq!(panda.why_it_matters, "Custom Gemini Strategic Insight");
        assert_eq!(b2.snapshot.audit.ai_enriched_count, 1);
    }

    #[test]
    fn routes_five_live_studio_tools_accurately_across_categories() {
        let tools = default_studio_tool_briefs();

        // Photos category
        assert_eq!(
            recommend_studio_tool(
                "happy family cooking dinner",
                "Photos",
                "lifestyle-commercial-concepts",
                false,
                &tools
            )
            .0
            .as_deref(),
            Some("photostock-pro")
        );
        assert_eq!(
            recommend_studio_tool(
                "dark marble texture background",
                "Photos",
                "backgrounds-surfaces",
                false,
                &tools
            )
            .0
            .as_deref(),
            Some("groundstock-pro")
        );
        assert_eq!(
            recommend_studio_tool(
                "black friday sale neon",
                "Photos",
                "seasonal-holidays",
                false,
                &tools
            )
            .0
            .as_deref(),
            Some("fusionstock")
        );

        // Icon category
        assert_eq!(
            recommend_studio_tool("shopping cart", "Icon", "icons-logos-ui", false, &tools)
                .0
                .as_deref(),
            Some("elementstock-pro")
        );

        // Vector category
        assert_eq!(
            recommend_studio_tool("ramadan lantern", "Vector", "seasonal-holidays", false, &tools)
                .0
                .as_deref(),
            Some("elementstock-pro")
        );
        assert_eq!(
            recommend_studio_tool(
                "3d isometric rocket",
                "Vector",
                "lifestyle-commercial-concepts",
                false,
                &tools
            )
            .0
            .as_deref(),
            Some("renderstock-pro")
        );
        assert_eq!(
            recommend_studio_tool(
                "world map infographic",
                "Vector",
                "maps-skylines-travel",
                false,
                &tools
            )
            .0,
            None
        );
        assert_eq!(
            recommend_studio_tool(
                "luxury music festival poster",
                "Vector",
                "lifestyle-commercial-concepts",
                false,
                &tools
            )
            .0
            .as_deref(),
            Some("fusionstock")
        );
        assert_eq!(
            recommend_studio_tool(
                "happy birthday banner",
                "Vector",
                "greetings-invitations",
                false,
                &tools
            )
            .0
            .as_deref(),
            Some("groundstock-pro")
        );

        // Video category
        assert_eq!(
            recommend_studio_tool(
                "business team meeting office",
                "Video",
                "lifestyle-commercial-concepts",
                false,
                &tools
            )
            .0
            .as_deref(),
            Some("photostock-pro")
        );
        assert_eq!(
            recommend_studio_tool(
                "abstract glowing particles loop",
                "Video",
                "backgrounds-surfaces",
                false,
                &tools
            )
            .0
            .as_deref(),
            Some("groundstock-pro")
        );
        assert_eq!(
            recommend_studio_tool(
                "futuristic crypto data globe",
                "Video",
                "lifestyle-commercial-concepts",
                false,
                &tools
            )
            .0
            .as_deref(),
            Some("renderstock-pro")
        );
    }
}
