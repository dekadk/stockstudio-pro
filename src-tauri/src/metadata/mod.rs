//! StockStudio Pro — Native Rust Metadata Studio Module.
//!
//! Zero Python/FastAPI sidecars. Stores settings/jobs in `%LOCALAPPDATA%\StockStudioPro\metadata\`,
//! seals API keys in Windows Keyring (`StockStudioPro-Metadata`), and manages on-demand CLI tools
//! inside `%LOCALAPPDATA%\StockStudioPro\tools\`.

pub mod csv_export;
pub mod deps;
pub mod pipeline;
pub mod presets;
pub mod sanitizer;

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime, State};

use self::csv_export::{export_platform_csvs, CsvExportSummary};
use self::deps::{
    embed_metadata_with_exiftool, install_external_tool, list_external_tools_status,
    tools_root_dir, ExternalToolInfo,
};
use self::pipeline::{
    fetch_provider_models, generate_thumbnail_data_url, run_metadata_job_worker, verify_api_keys,
    KeyVerifyItemResult, ModelOption,
};
use self::presets::{list_provider_presets, normalize_provider_name, ProviderPreset};

const KEYRING_SERVICE: &str = "StockStudioPro-Metadata";

const SUPPORTED_MEDIA_EXTS: &[&str] = &[
    "jpg", "jpeg", "png", "webp", "tif", "tiff", "gif", "psd", "svg", "eps", "ai", "mp4", "mov",
    "avi", "wmv", "mpg", "mpeg", "m2ts",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct MetadataSettings {
    pub input_dir: String,
    pub output_dir: String,
    pub provider: String,
    pub custom_base_url: String,
    pub model: String,
    pub priority: String, // Detailed | Balanced | Less | Custom
    pub custom_title_min: usize,
    pub custom_title_max: usize,
    pub custom_desc_min: usize,
    pub custom_desc_max: usize,
    pub keyword_count: usize,
    pub custom_instruction: String,
    pub inject_keywords: String,
    pub language: String,
    pub auto_category: bool,
    pub auto_detect_mature_nudity: bool,
    pub use_filename_context: bool,
    pub workers: usize,
    pub delay_seconds: f64,
    pub copy_to_output: bool,
    pub auto_foldering: bool,
    pub auto_retry: bool,
    pub rename_by_title: bool,
    pub embed_exif: bool,
    pub embed_png_xmp: bool,
    pub move_processed_originals: bool,
    pub editorial_default: bool,
    pub editorial_location: String,
    pub editorial_date: String,
    pub default_country_123rf: String,
    pub default_vecteezy_license: String,
    pub default_miricanvas_tier: String,
    pub auto_export_csv: bool,
    pub export_platforms: Vec<String>,
    pub vision_max_edge: u32,
    pub vision_jpeg_quality: u8,
}

impl Default for MetadataSettings {
    fn default() -> Self {
        Self {
            input_dir: String::new(),
            output_dir: String::new(),
            provider: "Gemini".to_string(),
            custom_base_url: String::new(),
            model: String::new(),
            priority: "Detailed".to_string(),
            custom_title_min: 6,
            custom_title_max: 180,
            custom_desc_min: 6,
            custom_desc_max: 180,
            keyword_count: 49,
            custom_instruction: String::new(),
            inject_keywords: String::new(),
            language: "en".to_string(),
            auto_category: true,
            auto_detect_mature_nudity: false,
            use_filename_context: true,
            workers: 3,
            delay_seconds: 0.0,
            copy_to_output: true,
            auto_foldering: false,
            auto_retry: true,
            rename_by_title: false,
            embed_exif: false,
            embed_png_xmp: false,
            move_processed_originals: false,
            editorial_default: false,
            editorial_location: String::new(),
            editorial_date: String::new(),
            default_country_123rf: "ID".to_string(),
            default_vecteezy_license: "pro".to_string(),
            default_miricanvas_tier: "Premium".to_string(),
            auto_export_csv: true,
            export_platforms: vec![
                "adobe_stock".to_string(),
                "shutterstock".to_string(),
                "123rf".to_string(),
                "vecteezy".to_string(),
                "depositphotos".to_string(),
                "miricanvas".to_string(),
            ],
            vision_max_edge: 1024,
            vision_jpeg_quality: 82,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct PlatformMeta {
    pub adobe_stock_category: String,
    pub adobe_releases: String,
    pub shutterstock_category: String,
    pub shutterstock_editorial: String,
    pub shutterstock_editorial_location: String,
    pub shutterstock_editorial_date: String,
    pub shutterstock_mature: String,
    pub shutterstock_illustration: String,
    pub country_123rf: String,
    pub vecteezy_license: String,
    pub depositphotos_nudity: String,
    pub depositphotos_editorial: String,
    pub miricanvas_tier: String,
    pub miricanvas_content_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct MetadataItem {
    pub id: String,
    pub filename: String,
    pub output_filename: String,
    pub source_path: String,
    pub output_path: String,
    pub extension: String,
    pub media_type: String, // image | vector | video
    pub file_size: u64,
    pub status: String, // queued | running | completed | failed | skipped | cancelled
    pub pipeline_step: String,
    pub exif_status: String, // pending | embedded | exif_failed | skipped
    pub title: String,
    pub description: String,
    pub keywords: Vec<String>,
    pub platform_meta: PlatformMeta,
    pub error: Option<String>,
}

impl Default for MetadataItem {
    fn default() -> Self {
        Self {
            id: String::new(),
            filename: String::new(),
            output_filename: String::new(),
            source_path: String::new(),
            output_path: String::new(),
            extension: String::new(),
            media_type: "image".to_string(),
            file_size: 0,
            status: "queued".to_string(),
            pipeline_step: "Queued".to_string(),
            exif_status: "pending".to_string(),
            title: String::new(),
            description: String::new(),
            keywords: Vec::new(),
            platform_meta: PlatformMeta::default(),
            error: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct MetadataJob {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub finished_at: Option<String>,
    pub status: String, // idle | running | completed | cancelled | failed
    pub provider: String,
    pub model: String,
    pub output_dir: String,
    pub total_count: usize,
    pub completed_count: usize,
    pub failed_count: usize,
    pub skipped_count: usize,
    pub items: Vec<MetadataItem>,
}

impl Default for MetadataJob {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            created_at: String::new(),
            finished_at: None,
            status: "idle".to_string(),
            provider: "Gemini".to_string(),
            model: String::new(),
            output_dir: String::new(),
            total_count: 0,
            completed_count: 0,
            failed_count: 0,
            skipped_count: 0,
            items: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetadataLogEntry {
    pub id: String,
    pub job_id: String,
    pub timestamp: String,
    pub level: String, // info | success | warning | error
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct MetadataStoreInner {
    pub settings: MetadataSettings,
    pub queue: Vec<MetadataItem>,
    pub jobs: Vec<MetadataJob>,
    pub logs: Vec<MetadataLogEntry>,
    pub active_job_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetadataBootstrapPayload {
    pub settings: MetadataSettings,
    pub presets: Vec<ProviderPreset>,
    pub api_keys_by_provider: HashMap<String, String>,
    pub queue: Vec<MetadataItem>,
    pub jobs: Vec<MetadataJob>,
    pub logs: Vec<MetadataLogEntry>,
    pub active_job_id: Option<String>,
    pub is_running: bool,
    pub dependencies: Vec<ExternalToolInfo>,
    pub logs_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ItemPatchPayload {
    pub title: Option<String>,
    pub description: Option<String>,
    pub keywords: Option<Vec<String>>,
    pub platform_meta: Option<PlatformMeta>,
}

pub struct MetadataState {
    pub inner: Arc<Mutex<MetadataStoreInner>>,
    pub running: Arc<AtomicBool>,
    pub cancel_requested: Arc<AtomicBool>,
}

impl Default for MetadataState {
    fn default() -> Self {
        let loaded = load_state_snapshot().unwrap_or_default();
        Self {
            inner: Arc::new(Mutex::new(loaded)),
            running: Arc::new(AtomicBool::new(false)),
            cancel_requested: Arc::new(AtomicBool::new(false)),
        }
    }
}

pub fn metadata_root_dir() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let dir = PathBuf::from(local).join("StockStudioPro").join("metadata");
        let _ = fs::create_dir_all(&dir);
        return dir;
    }
    let fallback = std::env::temp_dir().join("StockStudioPro").join("metadata");
    let _ = fs::create_dir_all(&fallback);
    fallback
}

fn state_file_path() -> PathBuf {
    metadata_root_dir().join("state.json")
}

pub fn thumb_cache_dir() -> PathBuf {
    metadata_root_dir().join("thumbs")
}

pub fn logs_dir() -> PathBuf {
    let dir = metadata_root_dir().join("logs");
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn persist_state_snapshot(inner: &MetadataStoreInner) -> Result<(), String> {
    let path = state_file_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating metadata dir: {}", e))?;
    }
    let json =
        serde_json::to_string_pretty(inner).map_err(|e| format!("Serialize error: {}", e))?;
    fs::write(&path, json).map_err(|e| format!("Failed saving metadata state: {}", e))?;
    Ok(())
}

fn load_state_snapshot() -> Option<MetadataStoreInner> {
    let path = state_file_path();
    let raw = fs::read_to_string(path).ok()?;
    let mut parsed: MetadataStoreInner = serde_json::from_str(&raw).ok()?;
    // Recover cleanly if app closed mid-job
    for job in &mut parsed.jobs {
        if job.status == "running" {
            job.status = "cancelled".to_string();
        }
        for item in &mut job.items {
            if item.status == "running" {
                item.status = "cancelled".to_string();
                item.pipeline_step = "Interrupted".to_string();
            }
        }
    }
    Some(parsed)
}

fn keyring_account_for_provider(provider: &str) -> String {
    format!(
        "api-keys:{}",
        normalize_provider_name(provider).to_lowercase()
    )
}

pub(crate) fn read_provider_keys_raw(provider: &str) -> String {
    let acct = keyring_account_for_provider(provider);
    keyring::Entry::new(KEYRING_SERVICE, &acct)
        .ok()
        .and_then(|e| e.get_password().ok())
        .unwrap_or_default()
}

fn write_provider_keys_raw(provider: &str, raw_text: &str) -> Result<(), String> {
    let acct = keyring_account_for_provider(provider);
    let entry = keyring::Entry::new(KEYRING_SERVICE, &acct)
        .map_err(|e| format!("Windows Keyring error: {}", e))?;
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        let _ = entry.delete_credential();
        Ok(())
    } else {
        entry
            .set_password(trimmed)
            .map_err(|e| format!("Failed storing API key in Windows Keyring: {}", e))
    }
}

pub fn parse_api_keys_list(raw: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for line in raw.split(|c| c == '\n' || c == '\r' || c == ',') {
        let k = line.trim();
        if !k.is_empty() && seen.insert(k.to_string()) {
            out.push(k.to_string());
        }
    }
    out
}

pub fn classify_media_type(ext: &str) -> &'static str {
    match ext.trim_start_matches('.').to_lowercase().as_str() {
        "svg" | "eps" | "ai" => "vector",
        "mp4" | "mov" | "avi" | "wmv" | "mpg" | "mpeg" | "m2ts" => "video",
        _ => "image",
    }
}

pub fn default_platform_meta_for_item(ext: &str, settings: &MetadataSettings) -> PlatformMeta {
    let media_type = classify_media_type(ext);
    let is_vector = media_type == "vector";
    let editorial = if settings.editorial_default {
        "yes"
    } else {
        "no"
    };
    let miri_type = match ext.trim_start_matches('.').to_lowercase().as_str() {
        "svg" => "SVG element",
        "png" => "PNG element",
        "mp4" | "mov" => "Video",
        _ => "Photo",
    };

    PlatformMeta {
        adobe_stock_category: String::new(),
        adobe_releases: String::new(),
        shutterstock_category: String::new(),
        shutterstock_editorial: editorial.to_string(),
        shutterstock_editorial_location: settings.editorial_location.clone(),
        shutterstock_editorial_date: settings.editorial_date.clone(),
        shutterstock_mature: "no".to_string(),
        shutterstock_illustration: if is_vector { "yes" } else { "no" }.to_string(),
        country_123rf: if settings.default_country_123rf.trim().is_empty() {
            "ID".to_string()
        } else {
            settings.default_country_123rf.clone()
        },
        vecteezy_license: if settings.default_vecteezy_license.trim().is_empty() {
            "pro".to_string()
        } else {
            settings.default_vecteezy_license.clone()
        },
        depositphotos_nudity: "no".to_string(),
        depositphotos_editorial: editorial.to_string(),
        miricanvas_tier: if settings.default_miricanvas_tier.trim().is_empty() {
            "Premium".to_string()
        } else {
            settings.default_miricanvas_tier.clone()
        },
        miricanvas_content_type: miri_type.to_string(),
    }
}

fn build_queue_item_from_path(path: &Path, settings: &MetadataSettings) -> Option<MetadataItem> {
    if !path.is_file() {
        return None;
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_lowercase())?;
    if !SUPPORTED_MEDIA_EXTS.contains(&ext.as_str()) {
        return None;
    }
    let filename = path.file_name()?.to_string_lossy().to_string();
    let file_size = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let media_type = classify_media_type(&ext).to_string();

    Some(MetadataItem {
        id: uuid::Uuid::new_v4().to_string(),
        filename: filename.clone(),
        output_filename: filename,
        source_path: path.to_string_lossy().to_string(),
        output_path: String::new(),
        extension: ext.clone(),
        media_type,
        file_size,
        status: "queued".to_string(),
        pipeline_step: "Queued".to_string(),
        exif_status: "pending".to_string(),
        title: String::new(),
        description: String::new(),
        keywords: Vec::new(),
        platform_meta: default_platform_meta_for_item(&ext, settings),
        error: None,
    })
}

fn scan_directory_media(dir: &Path, settings: &MetadataSettings) -> Vec<MetadataItem> {
    let mut found = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return found;
    };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for p in paths {
        if let Some(item) = build_queue_item_from_path(&p, settings) {
            found.push(item);
        }
    }
    found
}

#[tauri::command]
pub async fn metadata_bootstrap(
    state: State<'_, MetadataState>,
) -> Result<MetadataBootstrapPayload, String> {
    let inner_snap = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?
        .clone();

    let presets = list_provider_presets();
    let mut api_keys_by_provider = HashMap::new();
    for p in &presets {
        let raw = read_provider_keys_raw(&p.name);
        api_keys_by_provider.insert(p.name.clone(), raw);
    }

    let dependencies = tauri::async_runtime::spawn_blocking(list_external_tools_status)
        .await
        .map_err(|e| format!("Dependency probe failed: {}", e))?;

    Ok(MetadataBootstrapPayload {
        settings: inner_snap.settings,
        presets,
        api_keys_by_provider,
        queue: inner_snap.queue,
        jobs: inner_snap.jobs,
        logs: inner_snap.logs,
        active_job_id: inner_snap.active_job_id,
        is_running: state.running.load(Ordering::Relaxed),
        dependencies,
        logs_dir: logs_dir().to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn metadata_save_settings(
    state: State<'_, MetadataState>,
    settings: MetadataSettings,
) -> Result<MetadataSettings, String> {
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?;
    let mut cleaned = settings;
    cleaned.provider = normalize_provider_name(&cleaned.provider);
    cleaned.keyword_count = cleaned.keyword_count.clamp(5, 50);
    cleaned.workers = cleaned.workers.clamp(1, 100);
    cleaned.delay_seconds = if cleaned.delay_seconds.is_finite() {
        cleaned.delay_seconds.clamp(0.0, 120.0)
    } else {
        0.0
    };
    cleaned.vision_max_edge = cleaned.vision_max_edge.clamp(512, 2048);
    cleaned.vision_jpeg_quality = cleaned.vision_jpeg_quality.clamp(50, 95);
    guard.settings = cleaned.clone();
    persist_state_snapshot(&guard)?;
    Ok(cleaned)
}

#[tauri::command]
pub fn metadata_save_provider_keys(provider: String, raw_keys: String) -> Result<usize, String> {
    let norm = normalize_provider_name(&provider);
    write_provider_keys_raw(&norm, &raw_keys)?;
    Ok(parse_api_keys_list(&raw_keys).len())
}

#[tauri::command]
pub async fn metadata_verify_keys(
    provider: String,
    custom_base_url: String,
    raw_keys: String,
) -> Result<Vec<KeyVerifyItemResult>, String> {
    let keys = parse_api_keys_list(&raw_keys);
    if keys.is_empty() {
        return Err("Enter at least one API key to verify.".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        verify_api_keys(&provider, &custom_base_url, &keys)
    })
    .await
    .map_err(|e| format!("Key verification task failed: {}", e))?
}

#[tauri::command]
pub async fn metadata_fetch_models(
    provider: String,
    custom_base_url: String,
    raw_keys: String,
) -> Result<Vec<ModelOption>, String> {
    let first_key = parse_api_keys_list(&raw_keys)
        .into_iter()
        .next()
        .unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        fetch_provider_models(&provider, &custom_base_url, &first_key)
    })
    .await
    .map_err(|e| format!("Model fetch task failed: {}", e))?
}

#[tauri::command]
pub async fn metadata_pick_folder(title: Option<String>) -> Result<Option<String>, String> {
    let dialog_title = title.unwrap_or_else(|| "Select Folder".to_string());
    tauri::async_runtime::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title(&dialog_title)
            .pick_folder()
            .map(|p| p.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Folder picker error: {}", e))
}

#[tauri::command]
pub async fn metadata_pick_files() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title("Select Media Assets")
            .add_filter(
                "Supported Stock Assets",
                &[
                    "jpg", "jpeg", "png", "webp", "svg", "eps", "ai", "tif", "tiff", "psd", "gif",
                    "mp4", "mov", "avi", "wmv", "mpg", "mpeg",
                ],
            )
            .pick_files()
            .unwrap_or_default()
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect()
    })
    .await
    .map_err(|e| format!("File picker error: {}", e))
}

#[tauri::command]
pub async fn metadata_import_keys_txt() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = rfd::FileDialog::new()
            .set_title("Import API Keys (.txt)")
            .add_filter("Text files", &["txt"])
            .pick_file()
        else {
            return Ok(None);
        };
        let content =
            fs::read_to_string(path).map_err(|e| format!("Failed reading .txt: {}", e))?;
        Ok(Some(content))
    })
    .await
    .map_err(|e| format!("Key import dialog error: {}", e))?
}

#[tauri::command]
pub fn metadata_add_files_to_queue(
    state: State<'_, MetadataState>,
    paths: Vec<String>,
) -> Result<Vec<MetadataItem>, String> {
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?;
    let settings = guard.settings.clone();
    let existing: HashSet<String> = guard
        .queue
        .iter()
        .map(|i| i.source_path.to_lowercase())
        .collect();
    let mut added_seen = existing;

    for raw in paths {
        let p = PathBuf::from(raw.trim());
        if p.is_dir() {
            for item in scan_directory_media(&p, &settings) {
                if added_seen.insert(item.source_path.to_lowercase()) {
                    guard.queue.push(item);
                }
            }
        } else if let Some(item) = build_queue_item_from_path(&p, &settings) {
            if added_seen.insert(item.source_path.to_lowercase()) {
                guard.queue.push(item);
            }
        }
    }

    // Auto-default output_dir to <first_file_parent>\output if empty
    if guard.settings.output_dir.trim().is_empty() {
        if let Some(first) = guard.queue.first() {
            if let Some(parent) = Path::new(&first.source_path).parent() {
                guard.settings.output_dir = parent.join("output").to_string_lossy().to_string();
            }
        }
    }

    let snap = guard.queue.clone();
    persist_state_snapshot(&guard)?;
    Ok(snap)
}

#[tauri::command]
pub fn metadata_scan_input_folder(
    state: State<'_, MetadataState>,
    folder_path: String,
    replace_queue: bool,
) -> Result<Vec<MetadataItem>, String> {
    let dir = PathBuf::from(folder_path.trim());
    if !dir.is_dir() {
        return Err(format!("Input folder does not exist: {}", folder_path));
    }
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?;
    guard.settings.input_dir = folder_path.trim().to_string();
    if guard.settings.output_dir.trim().is_empty() {
        guard.settings.output_dir = dir.join("output").to_string_lossy().to_string();
    }
    let settings = guard.settings.clone();
    let scanned = scan_directory_media(&dir, &settings);

    if replace_queue {
        guard.queue = scanned;
    } else {
        let mut seen: HashSet<String> = guard
            .queue
            .iter()
            .map(|i| i.source_path.to_lowercase())
            .collect();
        for item in scanned {
            if seen.insert(item.source_path.to_lowercase()) {
                guard.queue.push(item);
            }
        }
    }

    let snap = guard.queue.clone();
    persist_state_snapshot(&guard)?;
    Ok(snap)
}

#[tauri::command]
pub fn metadata_remove_queue_items(
    state: State<'_, MetadataState>,
    item_ids: Vec<String>,
) -> Result<Vec<MetadataItem>, String> {
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?;
    let drop_set: HashSet<String> = item_ids.into_iter().collect();
    guard.queue.retain(|i| !drop_set.contains(&i.id));
    let snap = guard.queue.clone();
    persist_state_snapshot(&guard)?;
    Ok(snap)
}

#[tauri::command]
pub fn metadata_clear_queue(
    state: State<'_, MetadataState>,
    status_filter: Option<String>,
) -> Result<Vec<MetadataItem>, String> {
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?;

    let filter_norm = status_filter.unwrap_or_default().trim().to_lowercase();

    if filter_norm.is_empty() {
        guard.queue.clear();
        guard.active_job_id = None;
    } else {
        // Resolve effective workspace status per queue item using active_job overlay if present
        let mut status_by_path: HashMap<String, String> = HashMap::new();
        if let Some(active_id) = guard.active_job_id.as_deref() {
            if let Some(job) = guard.jobs.iter().find(|j| j.id == active_id) {
                for it in &job.items {
                    status_by_path.insert(it.source_path.to_lowercase(), it.status.to_lowercase());
                }
            }
        }
        guard.queue.retain(|q| {
            let eff = status_by_path
                .get(&q.source_path.to_lowercase())
                .map(String::as_str)
                .unwrap_or_else(|| q.status.as_str());
            !eff.eq_ignore_ascii_case(&filter_norm)
        });
        if guard.queue.is_empty() {
            guard.active_job_id = None;
        }
    }

    let snap = guard.queue.clone();
    persist_state_snapshot(&guard)?;
    Ok(snap)
}

#[tauri::command]
pub fn metadata_retry_failed<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, MetadataState>,
) -> Result<MetadataJob, String> {
    if state
        .running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("A metadata generation job is already running.".to_string());
    }

    let (job, settings, api_keys) = {
        let mut guard = state
            .inner
            .lock()
            .map_err(|_| "Metadata state lock failed".to_string())?;
        let settings = guard.settings.clone();
        let active_id = guard
            .active_job_id
            .clone()
            .or_else(|| guard.jobs.first().map(|j| j.id.clone()))
            .ok_or_else(|| {
                state.running.store(false, Ordering::SeqCst);
                "No batch found to retry.".to_string()
            })?;

        let raw_keys = read_provider_keys_raw(&settings.provider);
        let api_keys = parse_api_keys_list(&raw_keys);
        if settings.provider != "Custom" && api_keys.is_empty() {
            state.running.store(false, Ordering::SeqCst);
            return Err(format!(
                "At least one API key is required for {}.",
                settings.provider
            ));
        }

        let job_mut = guard
            .jobs
            .iter_mut()
            .find(|j| j.id == active_id)
            .ok_or_else(|| {
                state.running.store(false, Ordering::SeqCst);
                "Batch not found.".to_string()
            })?;

        let mut retry_count = 0usize;
        for it in &mut job_mut.items {
            if it.status == "failed" || it.status == "cancelled" {
                it.status = "queued".to_string();
                it.pipeline_step = "Queued".to_string();
                it.error = None;
                retry_count += 1;
            }
        }
        if retry_count == 0 {
            state.running.store(false, Ordering::SeqCst);
            return Err("No failed or cancelled items to retry in this batch.".to_string());
        }

        job_mut.status = "running".to_string();
        job_mut.finished_at = None;
        job_mut.failed_count = job_mut
            .items
            .iter()
            .filter(|i| i.status == "failed")
            .count();
        let job_clone = job_mut.clone();
        guard.active_job_id = Some(job_clone.id.clone());
        persist_state_snapshot(&guard)?;
        (job_clone, settings, api_keys)
    };

    state.cancel_requested.store(false, Ordering::SeqCst);
    let inner_arc = Arc::clone(&state.inner);
    let cancel_arc = Arc::clone(&state.cancel_requested);
    let running_arc = Arc::clone(&state.running);
    let job_id = job.id.clone();

    std::thread::spawn(move || {
        run_metadata_job_worker(
            app,
            inner_arc,
            cancel_arc,
            running_arc,
            job_id,
            settings,
            api_keys,
        );
    });

    Ok(job)
}

#[tauri::command]
pub async fn metadata_get_thumbnail(source_path: String) -> Result<String, String> {
    let path = PathBuf::from(source_path);
    let cache_dir = thumb_cache_dir();
    tauri::async_runtime::spawn_blocking(move || generate_thumbnail_data_url(&path, &cache_dir))
        .await
        .map_err(|e| format!("Thumbnail worker error: {}", e))?
}

#[tauri::command]
pub fn metadata_start_job<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, MetadataState>,
    item_ids: Option<Vec<String>>,
) -> Result<MetadataJob, String> {
    if state
        .running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("A metadata generation job is already running.".to_string());
    }

    let (job, settings, api_keys) = {
        let mut guard = state
            .inner
            .lock()
            .map_err(|_| "Metadata state lock failed".to_string())?;
        let settings = guard.settings.clone();

        if settings.output_dir.trim().is_empty() {
            state.running.store(false, Ordering::SeqCst);
            return Err("Output directory is required before starting.".to_string());
        }
        if settings.model.trim().is_empty() {
            state.running.store(false, Ordering::SeqCst);
            return Err("Please select an AI Vision model first (click Refresh).".to_string());
        }

        let raw_keys = read_provider_keys_raw(&settings.provider);
        let api_keys = parse_api_keys_list(&raw_keys);
        if settings.provider != "Custom" && api_keys.is_empty() {
            state.running.store(false, Ordering::SeqCst);
            return Err(format!(
                "At least one API key is required for {}.",
                settings.provider
            ));
        }

        let selected_set: Option<HashSet<String>> = item_ids.map(|ids| ids.into_iter().collect());

        let mut job_items: Vec<MetadataItem> = guard
            .queue
            .iter()
            .filter(|it| {
                selected_set
                    .as_ref()
                    .map_or(true, |set| set.contains(&it.id))
            })
            .cloned()
            .map(|mut it| {
                it.status = "queued".to_string();
                it.pipeline_step = "Queued".to_string();
                it.exif_status = "pending".to_string();
                it.error = None;
                it
            })
            .collect();

        if job_items.is_empty() {
            state.running.store(false, Ordering::SeqCst);
            return Err("Queue is empty. Add files or select an input folder first.".to_string());
        }

        let job_id = uuid::Uuid::new_v4().to_string();
        let now_label = chrono::Local::now().format("%b %d, %H:%M").to_string();
        let total = job_items.len();
        for it in &mut job_items {
            it.platform_meta = default_platform_meta_for_item(&it.extension, &settings);
        }

        let job = MetadataJob {
            id: job_id.clone(),
            name: format!("Batch {} ({} files)", now_label, total),
            created_at: chrono::Utc::now().to_rfc3339(),
            finished_at: None,
            status: "running".to_string(),
            provider: settings.provider.clone(),
            model: settings.model.clone(),
            output_dir: settings.output_dir.clone(),
            total_count: total,
            completed_count: 0,
            failed_count: 0,
            skipped_count: 0,
            items: job_items,
        };

        guard.jobs.insert(0, job.clone());
        if guard.jobs.len() > 25 {
            guard.jobs.truncate(25);
        }
        guard.active_job_id = Some(job_id);
        persist_state_snapshot(&guard)?;
        (job, settings, api_keys)
    };

    state.cancel_requested.store(false, Ordering::SeqCst);
    let inner_arc = Arc::clone(&state.inner);
    let cancel_arc = Arc::clone(&state.cancel_requested);
    let running_arc = Arc::clone(&state.running);
    let job_id = job.id.clone();

    std::thread::spawn(move || {
        run_metadata_job_worker(
            app,
            inner_arc,
            cancel_arc,
            running_arc,
            job_id,
            settings,
            api_keys,
        );
    });

    Ok(job)
}

#[tauri::command]
pub fn metadata_stop_job(state: State<'_, MetadataState>) -> Result<(), String> {
    state.cancel_requested.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub fn metadata_update_item(
    state: State<'_, MetadataState>,
    job_id: String,
    item_id: String,
    patch: ItemPatchPayload,
) -> Result<MetadataItem, String> {
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?;
    let job = guard
        .jobs
        .iter_mut()
        .find(|j| j.id == job_id)
        .ok_or_else(|| "Job not found".to_string())?;
    let item = job
        .items
        .iter_mut()
        .find(|i| i.id == item_id)
        .ok_or_else(|| "Item not found".to_string())?;

    if let Some(title) = patch.title {
        item.title = title;
    }
    if let Some(desc) = patch.description {
        item.description = desc;
    }
    if let Some(kws) = patch.keywords {
        item.keywords = kws;
    }
    if let Some(pmeta) = patch.platform_meta {
        item.platform_meta = pmeta;
    }

    let updated = item.clone();
    persist_state_snapshot(&guard)?;
    Ok(updated)
}

#[tauri::command]
pub fn metadata_bulk_update_items(
    state: State<'_, MetadataState>,
    job_id: String,
    item_ids: Vec<String>,
    add_keywords: Vec<String>,
    remove_keywords: Vec<String>,
    platform_meta_patch: HashMap<String, String>,
) -> Result<MetadataJob, String> {
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?;
    let job = guard
        .jobs
        .iter_mut()
        .find(|j| j.id == job_id)
        .ok_or_else(|| "Job not found".to_string())?;

    let target_set: HashSet<String> = item_ids.into_iter().collect();
    let remove_lower: HashSet<String> = remove_keywords
        .into_iter()
        .map(|k| k.trim().to_lowercase())
        .filter(|k| !k.is_empty())
        .collect();

    for item in &mut job.items {
        if !target_set.contains(&item.id) {
            continue;
        }
        if !remove_lower.is_empty() {
            item.keywords
                .retain(|k| !remove_lower.contains(&k.to_lowercase()));
        }
        if !add_keywords.is_empty() {
            let mut seen: HashSet<String> =
                item.keywords.iter().map(|k| k.to_lowercase()).collect();
            for add in &add_keywords {
                let trimmed = add.trim();
                if !trimmed.is_empty() && seen.insert(trimmed.to_lowercase()) {
                    item.keywords.push(trimmed.to_string());
                }
            }
            item.keywords.truncate(50);
        }

        for (k, v) in &platform_meta_patch {
            match k.as_str() {
                "adobe_stock_category" => item.platform_meta.adobe_stock_category = v.clone(),
                "adobe_releases" => item.platform_meta.adobe_releases = v.clone(),
                "shutterstock_category" => item.platform_meta.shutterstock_category = v.clone(),
                "shutterstock_editorial" => item.platform_meta.shutterstock_editorial = v.clone(),
                "shutterstock_editorial_location" => {
                    item.platform_meta.shutterstock_editorial_location = v.clone()
                }
                "shutterstock_editorial_date" => {
                    item.platform_meta.shutterstock_editorial_date = v.clone()
                }
                "shutterstock_mature" => item.platform_meta.shutterstock_mature = v.clone(),
                "shutterstock_illustration" => {
                    item.platform_meta.shutterstock_illustration = v.clone()
                }
                "country_123rf" => item.platform_meta.country_123rf = v.clone(),
                "vecteezy_license" => item.platform_meta.vecteezy_license = v.clone(),
                "depositphotos_nudity" => item.platform_meta.depositphotos_nudity = v.clone(),
                "depositphotos_editorial" => item.platform_meta.depositphotos_editorial = v.clone(),
                "miricanvas_tier" => item.platform_meta.miricanvas_tier = v.clone(),
                "miricanvas_content_type" => item.platform_meta.miricanvas_content_type = v.clone(),
                _ => {}
            }
        }
    }

    let snap = job.clone();
    persist_state_snapshot(&guard)?;
    Ok(snap)
}

#[tauri::command]
pub fn metadata_delete_job_items(
    state: State<'_, MetadataState>,
    job_id: String,
    item_ids: Vec<String>,
) -> Result<MetadataJob, String> {
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?;
    let job = guard
        .jobs
        .iter_mut()
        .find(|j| j.id == job_id)
        .ok_or_else(|| "Job not found".to_string())?;
    let drop_set: HashSet<String> = item_ids.into_iter().collect();
    job.items.retain(|i| !drop_set.contains(&i.id));
    job.total_count = job.items.len();
    job.completed_count = job.items.iter().filter(|i| i.status == "completed").count();
    job.failed_count = job.items.iter().filter(|i| i.status == "failed").count();
    job.skipped_count = job.items.iter().filter(|i| i.status == "skipped").count();
    let snap = job.clone();
    persist_state_snapshot(&guard)?;
    Ok(snap)
}

#[tauri::command]
pub fn metadata_delete_job(
    state: State<'_, MetadataState>,
    job_id: String,
) -> Result<Vec<MetadataJob>, String> {
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?;
    guard.jobs.retain(|j| j.id != job_id);
    guard.logs.retain(|l| l.job_id != job_id);
    if guard.active_job_id.as_deref() == Some(job_id.as_str()) {
        guard.active_job_id = guard.jobs.first().map(|j| j.id.clone());
    }
    let snap = guard.jobs.clone();
    persist_state_snapshot(&guard)?;
    Ok(snap)
}

#[tauri::command]
pub async fn metadata_reembed_item(
    state: State<'_, MetadataState>,
    job_id: String,
    item_id: String,
) -> Result<MetadataItem, String> {
    let (target_path, title, desc, kws) = {
        let guard = state
            .inner
            .lock()
            .map_err(|_| "Metadata state lock failed".to_string())?;
        let job = guard
            .jobs
            .iter()
            .find(|j| j.id == job_id)
            .ok_or_else(|| "Job not found".to_string())?;
        let item = job
            .items
            .iter()
            .find(|i| i.id == item_id)
            .ok_or_else(|| "Item not found".to_string())?;
        let p = if !item.output_path.trim().is_empty() && Path::new(&item.output_path).is_file() {
            PathBuf::from(&item.output_path)
        } else {
            PathBuf::from(&item.source_path)
        };
        (
            p,
            item.title.clone(),
            item.description.clone(),
            item.keywords.clone(),
        )
    };

    let embed_res = tauri::async_runtime::spawn_blocking(move || {
        embed_metadata_with_exiftool(&target_path, &title, &desc, &kws)
    })
    .await
    .map_err(|e| format!("Re-embed task error: {}", e))?;

    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?;
    let job = guard
        .jobs
        .iter_mut()
        .find(|j| j.id == job_id)
        .ok_or_else(|| "Job not found".to_string())?;
    let item = job
        .items
        .iter_mut()
        .find(|i| i.id == item_id)
        .ok_or_else(|| "Item not found".to_string())?;

    match embed_res {
        Ok(()) => {
            item.exif_status = "embedded".to_string();
            let updated = item.clone();
            persist_state_snapshot(&guard)?;
            Ok(updated)
        }
        Err(err) => {
            item.exif_status = "exif_failed".to_string();
            let _ = persist_state_snapshot(&guard);
            Err(err)
        }
    }
}

#[tauri::command]
pub fn metadata_export_csvs(
    state: State<'_, MetadataState>,
    job_id: String,
    platforms: Vec<String>,
    output_dir_override: Option<String>,
) -> Result<CsvExportSummary, String> {
    let guard = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?;
    let job = guard
        .jobs
        .iter()
        .find(|j| j.id == job_id)
        .ok_or_else(|| "Job not found".to_string())?;

    let mut effective_settings = guard.settings.clone();
    if effective_settings.output_dir.trim().is_empty() && !job.output_dir.trim().is_empty() {
        effective_settings.output_dir = job.output_dir.clone();
    }

    export_platform_csvs(
        &job.items,
        &effective_settings,
        &platforms,
        output_dir_override.as_deref(),
    )
}

#[tauri::command]
pub async fn metadata_refresh_dependencies() -> Result<Vec<ExternalToolInfo>, String> {
    tauri::async_runtime::spawn_blocking(list_external_tools_status)
        .await
        .map_err(|e| format!("Failed checking tools: {}", e))
}

#[tauri::command]
pub async fn metadata_install_dependency<R: Runtime>(
    app: AppHandle<R>,
    tool_id: String,
) -> Result<ExternalToolInfo, String> {
    tauri::async_runtime::spawn_blocking(move || install_external_tool(&app, &tool_id))
        .await
        .map_err(|e| format!("Dependency install task error: {}", e))?
}

#[tauri::command]
pub fn metadata_clear_logs(
    state: State<'_, MetadataState>,
    job_id: Option<String>,
) -> Result<(), String> {
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?;
    if let Some(jid) = job_id {
        guard.logs.retain(|l| l.job_id != jid);
    } else {
        guard.logs.clear();
    }
    persist_state_snapshot(&guard)
}

#[tauri::command]
pub fn metadata_reset_settings(
    state: State<'_, MetadataState>,
) -> Result<MetadataSettings, String> {
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?;
    guard.settings = MetadataSettings::default();
    for p in list_provider_presets() {
        let _ = write_provider_keys_raw(&p.name, "");
    }
    persist_state_snapshot(&guard)?;
    Ok(guard.settings.clone())
}

#[tauri::command]
pub fn metadata_factory_reset(state: State<'_, MetadataState>) -> Result<(), String> {
    if state.running.load(Ordering::Relaxed) {
        return Err("Stop the active job before running Factory Reset.".to_string());
    }
    let mut guard = state
        .inner
        .lock()
        .map_err(|_| "Metadata state lock failed".to_string())?;
    *guard = MetadataStoreInner::default();
    for p in list_provider_presets() {
        let _ = write_provider_keys_raw(&p.name, "");
    }
    let _ = fs::remove_dir_all(thumb_cache_dir());
    let _ = fs::remove_dir_all(tools_root_dir());
    persist_state_snapshot(&guard)?;
    Ok(())
}

#[tauri::command]
pub fn metadata_open_folder(path: String) -> Result<(), String> {
    let p = PathBuf::from(path.trim());
    if !p.exists() {
        fs::create_dir_all(&p).map_err(|e| format!("Could not open or create folder: {}", e))?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&p)
            .spawn()
            .map_err(|e| format!("Failed opening Explorer: {}", e))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::csv_export::{export_platform_csvs, format_shutterstock_description};
    use super::presets::{build_metadata_prompt, resolve_provider_base_url, PromptConfig};
    use super::sanitizer::{
        extract_json_object, parse_ai_metadata_response, resolve_adobe_stock_category,
        resolve_shutterstock_category, sanitize_keywords, smart_clamp,
    };
    use super::*;

    #[test]
    fn extracts_json_through_reasoning_and_fences() {
        let raw = "<think>analyzing scene</think>\n```json\n{\"title\":\"Golden sunset beach\",\"description\":\"Warm golden sunset over calm ocean waves.\",\"keywords\":[\"sunset\",\"ocean\",\"beach\"]}\n```";
        let obj = extract_json_object(raw).expect("must extract JSON");
        assert_eq!(obj["title"], "Golden sunset beach");
    }

    #[test]
    fn sanitizes_keywords_and_filters_trademarks_preserving_spaces() {
        let raw = vec![
            "railway station".to_string(),
            "Nike".to_string(),
            "isolated".to_string(),
            "vector".to_string(),
            "hot coffee".to_string(),
            "Railway Station".to_string(),
        ];
        let clean = sanitize_keywords(&raw, "editorial street, cafe", 10);
        assert_eq!(
            clean,
            vec!["editorial street", "cafe", "railway station", "hot coffee"]
        );
    }

    #[test]
    fn smart_clamp_respects_word_boundaries_and_period() {
        let clamped = smart_clamp(
            "Modern minimalist geometric pattern background for business presentation",
            42,
            true,
        );
        assert!(clamped.ends_with('.'));
        assert!(clamped.chars().count() <= 42);
        assert!(!clamped.contains("backgro."));
    }

    #[test]
    fn normalizes_adobe_dom_and_shutterstock_categories() {
        assert_eq!(resolve_adobe_stock_category("10432", "", "", &[]), "8");
        assert_eq!(
            resolve_shutterstock_category("The Arts", "", "", &[], false),
            "Arts"
        );
        // Video excludes Abstract -> falls back to allowed video category
        let video_cat = resolve_shutterstock_category(
            "Abstract",
            "Mountain forest aerial view",
            "Scenic nature landscape",
            &["nature".to_string(), "forest".to_string()],
            true,
        );
        assert_eq!(video_cat, "Nature");
    }

    #[test]
    fn parses_full_ai_metadata_payload() {
        let raw = r#"{"title":"Abstract orange wave background","description":"Vibrant geometric wave pattern for modern commercial branding.","keywords":["abstract","orange wave","modern design","apple"],"adobe_stock_category":"8","shutterstock_category":"Backgrounds/Textures"}"#;
        let parsed =
            parse_ai_metadata_response(raw, 180, 180, 49, "", false, true).expect("must parse");
        assert!(parsed.title.ends_with('.'));
        assert_eq!(parsed.adobe_stock_category, "8");
        assert_eq!(parsed.shutterstock_category, "Backgrounds/Textures");
        assert!(!parsed
            .keywords
            .iter()
            .any(|k| k.eq_ignore_ascii_case("apple")));
    }

    #[test]
    fn formats_shutterstock_editorial_dateline_idempotently() {
        let once = format_shutterstock_description(
            "Busy pedestrian crossing in downtown district.",
            true,
            "Tokyo, Japan",
            "2026-04-12",
        );
        assert_eq!(
            once,
            "Tokyo, Japan - April 12 2026: Busy pedestrian crossing in downtown district."
        );
        let twice = format_shutterstock_description(&once, true, "Tokyo, Japan", "2026-04-12");
        assert_eq!(once, twice);
    }

    #[test]
    fn exports_all_six_platform_csvs_with_exact_headers() {
        let tmp = std::env::temp_dir().join(format!("ss_csv_test_{}", uuid::Uuid::new_v4()));
        let settings = MetadataSettings {
            output_dir: tmp.to_string_lossy().to_string(),
            ..MetadataSettings::default()
        };
        let mut item = MetadataItem {
            id: "1".to_string(),
            filename: "sample_art.jpg".to_string(),
            output_filename: "sample_art.jpg".to_string(),
            source_path: "sample_art.jpg".to_string(),
            output_path: "sample_art.jpg".to_string(),
            extension: "jpg".to_string(),
            media_type: "image".to_string(),
            status: "completed".to_string(),
            title: "Warm geometric banner.".to_string(),
            description: "Warm orange geometric design banner.".to_string(),
            keywords: vec!["geometric".to_string(), "warm banner".to_string()],
            platform_meta: default_platform_meta_for_item("jpg", &settings),
            ..MetadataItem::default()
        };
        item.platform_meta.adobe_stock_category = "8".to_string();
        item.platform_meta.shutterstock_category = "Backgrounds/Textures".to_string();

        let summary = export_platform_csvs(&[item], &settings, &settings.export_platforms, None)
            .expect("CSV export must succeed");
        assert_eq!(summary.total_files_written, 6);
        assert!(summary.errors.is_empty());

        let adobe =
            fs::read_to_string(tmp.join("output_csv").join("adobe_stock_export.csv")).unwrap();
        assert!(adobe.starts_with("Filename,Title,Keywords,Category,Releases"));

        let miri =
            fs::read_to_string(tmp.join("output_csv").join("miri_canvas_export.csv")).unwrap();
        assert!(miri.starts_with(
            "fileName,\"uniqueId\",\"elementName\",\"keywords\",\"tier\",\"contentType\""
        ));
        assert!(miri.contains("sample_art,\"\""));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn resolves_provider_base_urls_strictly() {
        assert!(resolve_provider_base_url("Gemini", "")
            .unwrap()
            .contains("generativelanguage.googleapis.com"));
        assert!(resolve_provider_base_url("Custom", "").is_err());
        assert_eq!(
            resolve_provider_base_url("Custom", "https://my.local/v1/").unwrap(),
            "https://my.local/v1"
        );
        let (sys, usr) = build_metadata_prompt(&PromptConfig {
            priority: "Balanced".to_string(),
            title_min_words: 0,
            title_max_chars: 0,
            desc_min_words: 0,
            desc_max_chars: 0,
            keyword_count: 35,
            custom_instruction: String::new(),
            inject_keywords: String::new(),
            filename_context: super::presets::extract_smart_filename_context(
                "2026-11_pattern_abstract-leaf-shapes_01.svg",
            ),
            is_png: false,
            is_video: false,
            is_vector: false,
            auto_category: true,
            auto_detect_mature_nudity: false,
            language: "en".to_string(),
        });
        assert!(sys.contains("40 unique tags"));
        assert!(usr.contains("adobe_stock_category"));
        assert!(usr.contains("pattern abstract leaf shapes"));
        assert!(super::presets::extract_smart_filename_context("IMG_20261105_0042.jpg").is_none());
    }
}
