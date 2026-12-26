// =============================================================================
// StockStudio Pro Desktop — Market Insight Local Sync, Query & Bookmark Store
//
// Features:
// 1. Syncs published Agency + Category catalog from `/v1/market/catalog` with
//    offline fallback to `market-insight/catalog-cache.json`.
// 2. Downloads compressed category snapshots (`/v1/market/datasets/:id`) ONLY
//    when `batch_id` changes (`?known_batch_id=...`), verifies SHA-256 integrity,
//    stores `market-insight/datasets/<category_id>.json.gz` atomically, and
//    indexes datasets in memory for sub-millisecond filtering & sorting.
// 3. Persists user-local Starred / Saved Keywords (`market-insight/bookmarks.json`).
// =============================================================================

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use chrono::{Datelike, Utc};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use stockstudio_license_core::PRODUCT_ID;
use tauri::{path::BaseDirectory, AppHandle, Manager, Runtime};

const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

const MARKET_BLOCKED_EXACT_TOKENS: &[&str] = &[
    "teen", "teens", "female", "females", "lesbian", "lesbians", "hot", "mom", "moms",
];

fn is_blocked_market_keyword(keyword: &str, source_url: Option<&str>) -> bool {
    let combined = match source_url {
        Some(url) if !url.trim().is_empty() => {
            format!(
                "{} {}",
                keyword.to_ascii_lowercase(),
                url.to_ascii_lowercase()
            )
        }
        _ => keyword.to_ascii_lowercase(),
    };
    let cleaned: String = combined
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect();
    cleaned
        .split_whitespace()
        .any(|tok| MARKET_BLOCKED_EXACT_TOKENS.contains(&tok))
}

fn sanitize_blocked_keywords(snapshot: &mut MarketDatasetSnapshot) {
    let before = snapshot.keywords.len();
    snapshot
        .keywords
        .retain(|kw| !is_blocked_market_keyword(&kw.keyword, kw.source_url.as_deref()));

    for kw in &mut snapshot.keywords {
        kw.related_keywords
            .retain(|rel| !is_blocked_market_keyword(rel, None));
    }

    for topic in &mut snapshot.topics {
        topic
            .top_keywords
            .retain(|kw| !is_blocked_market_keyword(kw, None));
    }

    for fm in &mut snapshot.forecast_3m {
        fm.top_csv_picks
            .retain(|pk| !is_blocked_market_keyword(&pk.keyword, pk.source_url.as_deref()));
    }

    if snapshot.keywords.len() != before {
        snapshot.overview.total_keywords = snapshot.keywords.len();
        snapshot.overview.hidden_gem_count = snapshot
            .keywords
            .iter()
            .filter(|k| k.provider_classification.as_deref() == Some("Hidden Gem"))
            .count();
        snapshot.overview.high_traffic_count = snapshot
            .keywords
            .iter()
            .filter(|k| k.provider_classification.as_deref() == Some("High Traffic"))
            .count();
        snapshot.overview.build_now_count = snapshot
            .keywords
            .iter()
            .filter(|k| matches!(k.action_verdict.as_str(), "build_now" | "upcoming_peak"))
            .count();
    }
}

#[derive(Default)]
pub struct MarketInsightState {
    datasets: Mutex<HashMap<String, Arc<MarketDatasetSnapshot>>>,
}

// =============================================================================
// Shared Snapshot & Catalog DTOs
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketAgencyRemote {
    pub id: String,
    pub name: String,
    pub slug: String,
    pub logo_data_url: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketCategoryRemote {
    pub id: String,
    pub agency_id: String,
    pub name: String,
    pub slug: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub sort_order: i64,
    pub active_batch_id: Option<String>,
    #[serde(default)]
    pub keyword_count: usize,
    #[serde(default)]
    pub hidden_gem_count: usize,
    #[serde(default)]
    pub high_traffic_count: usize,
    #[serde(default)]
    pub topic_count: usize,
    #[serde(default)]
    pub ai_enriched_count: usize,
    pub sha256_hex: Option<String>,
    pub published_at: Option<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketCatalogCache {
    pub agencies: Vec<MarketAgencyRemote>,
    pub categories: Vec<MarketCategoryRemote>,
    pub synced_at: String,
    #[serde(default)]
    pub is_offline_cache: bool,
}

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
    #[serde(default)]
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
    #[serde(default)]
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

// =============================================================================
// View DTOs & Bookmark Types
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketBookmarkItem {
    /// Composite key: `<category_id>::<keyword_id>`
    pub key: String,
    pub keyword_id: String,
    pub keyword: String,
    #[serde(default)]
    pub source_url: Option<String>,
    pub agency_id: String,
    pub agency_name: String,
    pub category_id: String,
    pub category_name: String,
    pub provider_classification: Option<String>,
    pub traffic_raw: Option<String>,
    pub opportunity_score: u8,
    pub topic_name: String,
    pub saved_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ToggleBookmarkInput {
    pub category_id: String,
    pub keyword_id: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MarketCategoryDashboardDto {
    pub batch_id: String,
    pub agency_id: String,
    pub agency_name: String,
    pub category_id: String,
    pub category_name: String,
    pub published_at: String,
    pub ai_model_used: Option<String>,
    pub is_offline_cached: bool,
    pub overview: MarketDatasetOverview,
    pub topics: Vec<MarketTopicCluster>,
    pub forecast_3m: Vec<MarketMonthlyForecast>,
    pub top_opportunities: Vec<MarketKeywordItem>,
    pub top_hidden_gems: Vec<MarketKeywordItem>,
    pub available_classifications: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MarketKeywordQueryInput {
    pub category_id: String,
    #[serde(default)]
    pub search: String,
    pub topic_id: Option<String>,
    pub classification: Option<String>,
    pub seasonality: Option<String>,
    pub action_filter: Option<String>,
    pub peak_month: Option<u8>,
    pub recommended_tool_id: Option<String>,
    #[serde(default)]
    pub multi_batch_only: bool,
    #[serde(default)]
    pub bookmarked_only: bool,
    #[serde(default)]
    pub hide_trademark_risk: bool,
    #[serde(default)]
    pub sort_by: Option<String>,
    #[serde(default = "default_page")]
    pub page: usize,
    #[serde(default = "default_page_size")]
    pub page_size: usize,
}

fn default_page() -> usize {
    1
}

fn default_page_size() -> usize {
    50
}

#[derive(Debug, Clone, Serialize)]
pub struct MarketKeywordQueryResponse {
    pub items: Vec<MarketKeywordItem>,
    pub total_filtered: usize,
    pub page: usize,
    pub page_size: usize,
    pub total_pages: usize,
}

// =============================================================================
// Remote Wire Envelopes
// =============================================================================

#[derive(Deserialize)]
struct ApiMarketCatalogEnvelope {
    #[allow(dead_code)]
    ok: bool,
    #[serde(default)]
    agencies: Vec<MarketAgencyRemote>,
    #[serde(default)]
    categories: Vec<MarketCategoryRemote>,
}

#[derive(Deserialize)]
struct ApiMarketDatasetEnvelope {
    #[allow(dead_code)]
    ok: bool,
    #[serde(default)]
    up_to_date: bool,
    batch_id: String,
    sha256_hex: Option<String>,
    #[serde(default)]
    gzip_base64: Option<String>,
}

// =============================================================================
// Local Filesystem Helpers
// =============================================================================

fn sanitize_file_token(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 96
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("Invalid category identifier.".to_string());
    }
    Ok(trimmed.to_string())
}

fn market_root_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .resolve("market-insight", BaseDirectory::AppLocalData)
        .map_err(|e| e.to_string())
}

fn catalog_cache_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(market_root_dir(app)?.join("catalog-cache.json"))
}

fn bookmarks_file_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(market_root_dir(app)?.join("bookmarks.json"))
}

fn dataset_gz_path<R: Runtime>(app: &AppHandle<R>, category_id: &str) -> Result<PathBuf, String> {
    let safe_id = sanitize_file_token(category_id)?;
    Ok(market_root_dir(app)?
        .join("datasets")
        .join(format!("{safe_id}.json.gz")))
}

fn write_bytes_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = target.with_extension("tmp");
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, target).map_err(|e| e.to_string())
}

fn read_catalog_cache(path: &Path) -> Option<MarketCatalogCache> {
    let raw = std::fs::read_to_string(path).ok()?;
    let mut parsed: MarketCatalogCache = serde_json::from_str(&raw).ok()?;
    parsed.is_offline_cache = true;
    Some(parsed)
}

fn read_bookmarks_from_disk(path: &Path) -> Vec<MarketBookmarkItem> {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<MarketBookmarkItem>>(&raw).unwrap_or_default()
}

fn write_bookmarks_to_disk(path: &Path, items: &[MarketBookmarkItem]) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(items).map_err(|e| e.to_string())?;
    write_bytes_atomic(path, &bytes)
}

pub fn decode_and_verify_gzip_snapshot(
    gz_bytes: &[u8],
    expected_sha256: Option<&str>,
) -> Result<MarketDatasetSnapshot, String> {
    if let Some(expected) = expected_sha256.map(str::trim).filter(|s| !s.is_empty()) {
        let mut hasher = Sha256::new();
        hasher.update(gz_bytes);
        let actual_hex = format!("{:x}", hasher.finalize());
        if !actual_hex.eq_ignore_ascii_case(expected) {
            return Err("Snapshot integrity check failed (SHA-256 mismatch).".to_string());
        }
    }

    let mut decoder = GzDecoder::new(gz_bytes);
    let mut json_bytes = Vec::new();
    decoder
        .read_to_end(&mut json_bytes)
        .map_err(|e| format!("Failed to decompress Market Insight snapshot: {e}"))?;

    let mut snapshot: MarketDatasetSnapshot = serde_json::from_slice(&json_bytes)
        .map_err(|e| format!("Malformed Market Insight snapshot payload: {e}"))?;
    if snapshot.schema_version != 1 {
        return Err(format!(
            "Unsupported Market Insight snapshot schema v{}. Please update StockStudio Pro.",
            snapshot.schema_version
        ));
    }

    sanitize_blocked_keywords(&mut snapshot);

    // Dynamically refresh seasonal timing against the user's live current month!
    let cur_month = Utc::now().month().clamp(1, 12) as i32;
    for kw in &mut snapshot.keywords {
        if !kw.trademark_risk && !kw.peak_months.is_empty() {
            let min_ahead = kw
                .peak_months
                .iter()
                .map(|&pm| {
                    let d = (pm as i32) - cur_month;
                    if d < 0 {
                        d + 12
                    } else {
                        d
                    }
                })
                .min()
                .unwrap_or(6);
            if (1..=3).contains(&min_ahead) {
                kw.action_verdict = "upcoming_peak".to_string();
                kw.action_label = "Upcoming Peak — Build Now".to_string();
            } else if min_ahead == 0 {
                kw.action_verdict = "build_now".to_string();
                kw.action_label = "In Peak Window — Fast Upload".to_string();
            } else if min_ahead >= 8 {
                kw.action_verdict = "off_season_hold".to_string();
                kw.action_label = "Hold — Season Just Passed".to_string();
            }
        }
    }
    if snapshot.overview.build_now_count == 0 {
        snapshot.overview.build_now_count = snapshot
            .keywords
            .iter()
            .filter(|k| matches!(k.action_verdict.as_str(), "build_now" | "upcoming_peak"))
            .count();
    }
    Ok(snapshot)
}

fn load_cached_snapshot_from_disk(gz_path: &Path) -> Option<MarketDatasetSnapshot> {
    let bytes = std::fs::read(gz_path).ok()?;
    decode_and_verify_gzip_snapshot(&bytes, None).ok()
}

async fn ensure_dataset_loaded<R: Runtime>(
    app: &AppHandle<R>,
    state: &MarketInsightState,
    category_id: &str,
    force_refresh: bool,
) -> Result<(Arc<MarketDatasetSnapshot>, bool), String> {
    let safe_id = sanitize_file_token(category_id)?;
    let gz_path = dataset_gz_path(app, &safe_id)?;

    // Check memory cache first when not forcing a remote refresh
    let cached_mem: Option<Arc<MarketDatasetSnapshot>> = {
        let guard = state
            .datasets
            .lock()
            .map_err(|_| "Market Insight state lock unavailable.".to_string())?;
        guard.get(&safe_id).cloned()
    };

    if let Some(mem) = &cached_mem {
        if !force_refresh {
            return Ok((Arc::clone(mem), false));
        }
    }

    let disk_snapshot = if cached_mem.is_none() {
        load_cached_snapshot_from_disk(&gz_path).map(Arc::new)
    } else {
        cached_mem.clone()
    };

    let known_batch_id = disk_snapshot.as_ref().map(|s| s.batch_id.clone());

    let creds = crate::license_store::get_authenticated_client_credentials();
    let Ok((api_base_url, token, _timeout)) = creds else {
        if let Some(local) = disk_snapshot {
            let mut guard = state.datasets.lock().unwrap();
            guard.insert(safe_id, Arc::clone(&local));
            return Ok((local, true));
        }
        return Err(creds.unwrap_err());
    };

    let mut endpoint = format!(
        "{}/v1/market/datasets/{}",
        api_base_url.trim_end_matches('/'),
        safe_id
    );
    if let Some(ref batch) = known_batch_id {
        endpoint.push_str(&format!("?known_batch_id={batch}"));
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|e| e.to_string())?;

    let response = client
        .get(&endpoint)
        .header("Authorization", format!("Bearer {token}"))
        .header("X-Product-Id", PRODUCT_ID)
        .header("X-App-Version", APP_VERSION)
        .header("Accept", "application/json")
        .send()
        .await;

    match response {
        Ok(resp) if resp.status().is_success() => {
            let env = resp
                .json::<ApiMarketDatasetEnvelope>()
                .await
                .map_err(|e| e.to_string())?;

            if env.up_to_date {
                if let Some(local) = disk_snapshot {
                    if local.batch_id == env.batch_id {
                        let mut guard = state.datasets.lock().unwrap();
                        guard.insert(safe_id, Arc::clone(&local));
                        return Ok((local, false));
                    }
                }
            }

            let b64 = env
                .gzip_base64
                .ok_or_else(|| "Server returned an empty dataset payload.".to_string())?;
            let gz_bytes = BASE64_STD
                .decode(b64.trim())
                .map_err(|e| format!("Invalid base64 dataset payload: {e}"))?;

            let parsed = decode_and_verify_gzip_snapshot(&gz_bytes, env.sha256_hex.as_deref())?;
            let _ = write_bytes_atomic(&gz_path, &gz_bytes);

            let arc = Arc::new(parsed);
            {
                let mut guard = state.datasets.lock().unwrap();
                guard.insert(safe_id, Arc::clone(&arc));
            }
            Ok((arc, false))
        }
        Ok(resp) => {
            if let Some(local) = disk_snapshot {
                let mut guard = state.datasets.lock().unwrap();
                guard.insert(safe_id, Arc::clone(&local));
                return Ok((local, true));
            }
            Err(format!(
                "Failed to load Market Insight dataset (HTTP {}).",
                resp.status().as_u16()
            ))
        }
        Err(err) => {
            if let Some(local) = disk_snapshot {
                let mut guard = state.datasets.lock().unwrap();
                guard.insert(safe_id, Arc::clone(&local));
                return Ok((local, true));
            }
            Err(format!("Unable to reach Market Insight server: {err}"))
        }
    }
}

// =============================================================================
// Tauri Commands Exposed to StockStudio Pro React UI
// =============================================================================

#[tauri::command]
pub async fn fetch_market_insight_catalog<R: Runtime>(
    app: AppHandle<R>,
) -> Result<MarketCatalogCache, String> {
    let cache_path = catalog_cache_path(&app)?;
    let creds = crate::license_store::get_authenticated_client_credentials();
    let Ok((api_base_url, token, timeout)) = creds else {
        if let Some(cached) = read_catalog_cache(&cache_path) {
            return Ok(cached);
        }
        return Err(creds.unwrap_err());
    };

    let endpoint = format!("{}/v1/market/catalog", api_base_url.trim_end_matches('/'));
    let client = reqwest::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|e| e.to_string())?;

    match client
        .get(&endpoint)
        .header("Authorization", format!("Bearer {token}"))
        .header("X-Product-Id", PRODUCT_ID)
        .header("X-App-Version", APP_VERSION)
        .header("Accept", "application/json")
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => {
            let body = resp
                .json::<ApiMarketCatalogEnvelope>()
                .await
                .map_err(|e| e.to_string())?;
            let catalog = MarketCatalogCache {
                agencies: body.agencies.into_iter().filter(|a| a.enabled).collect(),
                categories: body
                    .categories
                    .into_iter()
                    .filter(|c| c.enabled && c.active_batch_id.is_some())
                    .collect(),
                synced_at: Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
                is_offline_cache: false,
            };
            if let Ok(bytes) = serde_json::to_vec_pretty(&catalog) {
                let _ = write_bytes_atomic(&cache_path, &bytes);
            }
            Ok(catalog)
        }
        Ok(resp) => {
            if let Some(cached) = read_catalog_cache(&cache_path) {
                return Ok(cached);
            }
            Err(format!(
                "Failed to sync Market Insight catalog (HTTP {}).",
                resp.status().as_u16()
            ))
        }
        Err(err) => {
            if let Some(cached) = read_catalog_cache(&cache_path) {
                return Ok(cached);
            }
            Err(format!("Unable to reach Market Insight server: {err}"))
        }
    }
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

fn detect_live_peak_months(kw: &str) -> Vec<u8> {
    let lower = kw.to_ascii_lowercase();
    let mut months: Vec<u8> = Vec::new();
    if contains_any_word_or_phrase(
        &lower,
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
        &lower,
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
        &lower,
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
        &lower,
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
        &lower,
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
        &lower,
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
        &lower,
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
        &lower,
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
        &lower,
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
        &lower,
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
        &lower,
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
        &lower,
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

fn keyword_matches_peak_month(item: &MarketKeywordItem, month: u8) -> bool {
    if item.peak_months.contains(&month) {
        return true;
    }
    detect_live_peak_months(&item.keyword).contains(&month)
}

fn calendar_events_for_month(month: u8) -> (&'static str, &'static [&'static str]) {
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

fn build_live_three_month_forecast(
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
                && detect_live_peak_months(&k.keyword).is_empty()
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
            .filter(|k| !k.trademark_risk && keyword_matches_peak_month(k, target_month))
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
        let demand_score =
            (avg_top_opp + window_bonus + volume_bonus + gem_bonus).clamp(60, 98) as u8;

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

#[tauri::command]
pub async fn load_market_category_dashboard<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, MarketInsightState>,
    category_id: String,
    force_refresh: Option<bool>,
) -> Result<MarketCategoryDashboardDto, String> {
    let (snapshot, is_offline_cached) =
        ensure_dataset_loaded(&app, &state, &category_id, force_refresh.unwrap_or(false)).await?;

    let now = Utc::now();
    let expected_next_m0 = ((now.month().clamp(1, 12) - 1) as i32) + 1;
    let expected_m1_year = now.year() + (expected_next_m0 / 12);
    let expected_m1_month = ((expected_next_m0 % 12) + 1) as u8;

    let forecast_3m = match snapshot.forecast_3m.first() {
        Some(first)
            if snapshot.forecast_3m.len() == 3
                && first.target_year == expected_m1_year
                && first.target_month == expected_m1_month =>
        {
            snapshot.forecast_3m.clone()
        }
        _ => build_live_three_month_forecast(&snapshot.keywords, now.year(), now.month()),
    };

    let mut overview = snapshot.overview.clone();
    if overview.upcoming_peak_count == 0 {
        let m_set: Vec<u8> = forecast_3m.iter().map(|f| f.target_month).collect();
        overview.upcoming_peak_count = snapshot
            .keywords
            .iter()
            .filter(|k| {
                !k.trademark_risk
                    && (k.action_verdict == "upcoming_peak"
                        || m_set.iter().any(|&m| keyword_matches_peak_month(k, m)))
            })
            .count();
    }

    let top_opportunities: Vec<MarketKeywordItem> = snapshot
        .keywords
        .iter()
        .filter(|k| !k.trademark_risk && k.action_verdict != "off_season_hold")
        .take(8)
        .cloned()
        .collect();

    let top_hidden_gems: Vec<MarketKeywordItem> = snapshot
        .keywords
        .iter()
        .filter(|k| {
            !k.trademark_risk
                && k.action_verdict != "off_season_hold"
                && k.provider_classification.as_deref() == Some("Hidden Gem")
        })
        .take(8)
        .cloned()
        .collect();

    let mut class_set: Vec<String> = snapshot
        .keywords
        .iter()
        .filter_map(|k| k.provider_classification.clone())
        .collect();
    class_set.sort();
    class_set.dedup();

    Ok(MarketCategoryDashboardDto {
        batch_id: snapshot.batch_id.clone(),
        agency_id: snapshot.agency_id.clone(),
        agency_name: snapshot.agency_name.clone(),
        category_id: snapshot.category_id.clone(),
        category_name: snapshot.category_name.clone(),
        published_at: snapshot.published_at.clone(),
        ai_model_used: snapshot.ai_model_used.clone(),
        is_offline_cached,
        overview,
        topics: snapshot.topics.clone(),
        forecast_3m,
        top_opportunities,
        top_hidden_gems,
        available_classifications: class_set,
    })
}

#[tauri::command]
pub async fn query_market_keywords<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, MarketInsightState>,
    query: MarketKeywordQueryInput,
) -> Result<MarketKeywordQueryResponse, String> {
    let (snapshot, _) = ensure_dataset_loaded(&app, &state, &query.category_id, false).await?;

    let bookmarked_ids: HashSet<String> = if query.bookmarked_only {
        let bm_path = bookmarks_file_path(&app)?;
        read_bookmarks_from_disk(&bm_path)
            .into_iter()
            .filter(|b| b.category_id == query.category_id)
            .map(|b| b.keyword_id)
            .collect()
    } else {
        HashSet::new()
    };

    let search_norm = query.search.trim().to_ascii_lowercase();
    let topic_filter = query
        .topic_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all");
    let class_filter = query
        .classification
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all");
    let season_filter = query
        .seasonality
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all");
    let action_filter = query
        .action_filter
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all");
    let tool_filter = query
        .recommended_tool_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all");

    let peak_month_filter = query.peak_month.filter(|m| (1..=12).contains(m));
    let now_for_forecast = Utc::now();
    let next_3_months: [u8; 3] = [
        (((now_for_forecast.month().clamp(1, 12)) % 12) + 1) as u8,
        (((now_for_forecast.month().clamp(1, 12) + 1) % 12) + 1) as u8,
        (((now_for_forecast.month().clamp(1, 12) + 2) % 12) + 1) as u8,
    ];

    let mut filtered: Vec<&MarketKeywordItem> = snapshot
        .keywords
        .iter()
        .filter(|item| {
            if query.bookmarked_only && !bookmarked_ids.contains(&item.id) {
                return false;
            }
            if query.multi_batch_only && item.batch_appearances < 2 {
                return false;
            }
            if query.hide_trademark_risk && item.trademark_risk {
                return false;
            }
            if let Some(pm) = peak_month_filter {
                if item.trademark_risk || !keyword_matches_peak_month(item, pm) {
                    return false;
                }
            }
            if let Some(af) = action_filter {
                if af == "build_now" {
                    if !matches!(item.action_verdict.as_str(), "build_now" | "upcoming_peak") {
                        return false;
                    }
                } else if af == "upcoming_peak" {
                    let is_3m = item.action_verdict == "upcoming_peak"
                        || (!item.trademark_risk
                            && next_3_months
                                .iter()
                                .any(|&m| keyword_matches_peak_month(item, m)));
                    if !is_3m {
                        return false;
                    }
                } else if item.action_verdict != af {
                    return false;
                }
            }
            if let Some(tlf) = tool_filter {
                if item.recommended_tool_id.as_deref() != Some(tlf) {
                    return false;
                }
            }
            if let Some(tf) = topic_filter {
                if item.topic_id != tf {
                    return false;
                }
            }
            if let Some(cf) = class_filter {
                if item.provider_classification.as_deref() != Some(cf) {
                    return false;
                }
            }
            if let Some(sf) = season_filter {
                if !item.seasonality.eq_ignore_ascii_case(sf) {
                    return false;
                }
            }
            if !search_norm.is_empty() {
                let in_kw = item.keyword.to_ascii_lowercase().contains(&search_norm);
                let in_topic = item.topic_name.to_ascii_lowercase().contains(&search_norm);
                if !in_kw && !in_topic {
                    return false;
                }
            }
            true
        })
        .collect();

    match query.sort_by.as_deref().unwrap_or("opportunity_desc") {
        "traffic_desc" => {
            filtered.sort_by(|a, b| {
                b.traffic_value
                    .unwrap_or(-1.0)
                    .partial_cmp(&a.traffic_value.unwrap_or(-1.0))
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| b.opportunity_score.cmp(&a.opportunity_score))
            });
        }
        "confidence_desc" => {
            filtered.sort_by(|a, b| {
                b.confidence_score
                    .cmp(&a.confidence_score)
                    .then_with(|| b.opportunity_score.cmp(&a.opportunity_score))
            });
        }
        "keyword_asc" => {
            filtered.sort_by(|a, b| a.keyword.cmp(&b.keyword));
        }
        _ => {
            filtered.sort_by(|a, b| {
                b.opportunity_score.cmp(&a.opportunity_score).then_with(|| {
                    b.traffic_value
                        .unwrap_or(-1.0)
                        .partial_cmp(&a.traffic_value.unwrap_or(-1.0))
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
            });
        }
    }

    let total_filtered = filtered.len();
    let page_size = query.page_size.clamp(10, 200);
    let total_pages = (total_filtered + page_size - 1).max(1) / page_size;
    let page = query.page.max(1).min(total_pages.max(1));
    let start = (page - 1) * page_size;

    let items: Vec<MarketKeywordItem> = filtered
        .into_iter()
        .skip(start)
        .take(page_size)
        .cloned()
        .collect();

    Ok(MarketKeywordQueryResponse {
        items,
        total_filtered,
        page,
        page_size,
        total_pages: total_pages.max(1),
    })
}

#[tauri::command]
pub fn list_market_bookmarks<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<MarketBookmarkItem>, String> {
    let path = bookmarks_file_path(&app)?;
    Ok(read_bookmarks_from_disk(&path)
        .into_iter()
        .filter(|b| !is_blocked_market_keyword(&b.keyword, b.source_url.as_deref()))
        .collect())
}

#[tauri::command]
pub async fn toggle_market_bookmark<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, MarketInsightState>,
    input: ToggleBookmarkInput,
) -> Result<Vec<MarketBookmarkItem>, String> {
    let bm_path = bookmarks_file_path(&app)?;
    let mut bookmarks = read_bookmarks_from_disk(&bm_path);
    let composite_key = format!("{}::{}", input.category_id.trim(), input.keyword_id.trim());

    if let Some(pos) = bookmarks.iter().position(|b| b.key == composite_key) {
        bookmarks.remove(pos);
        write_bookmarks_to_disk(&bm_path, &bookmarks)?;
        return Ok(bookmarks);
    }

    let (snapshot, _) = ensure_dataset_loaded(&app, &state, &input.category_id, false).await?;
    let kw = snapshot
        .keywords
        .iter()
        .find(|k| k.id == input.keyword_id)
        .ok_or_else(|| "Keyword not found in active dataset.".to_string())?;

    bookmarks.insert(
        0,
        MarketBookmarkItem {
            key: composite_key,
            keyword_id: kw.id.clone(),
            keyword: kw.keyword.clone(),
            source_url: kw.source_url.clone(),
            agency_id: snapshot.agency_id.clone(),
            agency_name: snapshot.agency_name.clone(),
            category_id: snapshot.category_id.clone(),
            category_name: snapshot.category_name.clone(),
            provider_classification: kw.provider_classification.clone(),
            traffic_raw: kw.traffic_raw.clone(),
            opportunity_score: kw.opportunity_score,
            topic_name: kw.topic_name.clone(),
            saved_at: Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
        },
    );

    write_bookmarks_to_disk(&bm_path, &bookmarks)?;
    Ok(bookmarks)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use std::io::Write;

    #[test]
    fn verifies_sha256_and_decodes_gzipped_market_snapshot() {
        let sample = MarketDatasetSnapshot {
            schema_version: 1,
            batch_id: "mbat_test_01".to_string(),
            agency_id: "adobe-stock".to_string(),
            agency_name: "Adobe Stock".to_string(),
            category_id: "adobe-stock__vector".to_string(),
            category_name: "Vector".to_string(),
            published_at: "2026-12-03T15:00:00Z".to_string(),
            ai_model_used: None,
            audit: MarketDatasetAudit {
                source_file_count: 1,
                raw_row_count: 2,
                blocked_adult_count: 0,
                invalid_row_count: 0,
                deduplicated_count: 0,
                final_keyword_count: 1,
                ai_enriched_count: 0,
                retained_historical_count: 0,
                multi_batch_verified_count: 0,
            },
            overview: MarketDatasetOverview {
                total_keywords: 1,
                hidden_gem_count: 1,
                high_traffic_count: 0,
                measured_traffic_count: 0,
                trademark_risk_count: 0,
                seasonal_count: 1,
                evergreen_count: 0,
                topic_count: 1,
                cumulative_batches: 1,
                data_lag_months: 3,
                multi_batch_verified_count: 0,
                build_now_count: 1,
                upcoming_peak_count: 0,
                market_summary: "Summary".to_string(),
                recommended_focus: "Focus".to_string(),
                caution_area: "Caution".to_string(),
            },
            topics: vec![],
            forecast_3m: vec![],
            keywords: vec![],
        };

        let json_bytes = serde_json::to_vec(&sample).unwrap();
        let mut enc = GzEncoder::new(Vec::new(), Compression::default());
        enc.write_all(&json_bytes).unwrap();
        let gz = enc.finish().unwrap();

        let mut hasher = Sha256::new();
        hasher.update(&gz);
        let valid_sha = format!("{:x}", hasher.finalize());

        let decoded = decode_and_verify_gzip_snapshot(&gz, Some(&valid_sha))
            .expect("valid sha256 must decode cleanly");
        assert_eq!(decoded.batch_id, "mbat_test_01");

        let tampered = decode_and_verify_gzip_snapshot(
            &gz,
            Some("0000000000000000000000000000000000000000000000000000000000000000"),
        );
        assert!(tampered.is_err());
    }

    #[test]
    fn filters_blocked_market_keywords_without_false_positives() {
        for blocked in [
            "teen fashion",
            "female silhouette",
            "lesbian pride",
            "lesbians flag",
            "hot drink icon",
            "best mom card",
        ] {
            assert!(is_blocked_market_keyword(blocked, None), "{blocked}");
        }
        assert!(is_blocked_market_keyword(
            "summer icon",
            Some("https://stock.adobe.com/search?k=hot+summer")
        ));
        assert!(!is_blocked_market_keyword("photo studio", None));
        assert!(!is_blocked_market_keyword("happy moment card", None));
    }
}
