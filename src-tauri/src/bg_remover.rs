//! Native Rust AI + PhotoCraft Hybrid Background Removal:
//! - `BiRefNet-general-lite` (Auto / Recommended, 1024×1024, ~214 MB)
//! - `BEN2_Base` (Sharp Cutout, 1024×1024, ~213 MB)
//! - `BiRefNet_HR-matting` (Ultra HD Matting, 2048×2048, ~1.05 GB)
//! - `Solid Color Eraser` (Instant PhotoCraft Color-Key, 0 MB download, pure Rust CPU)
//!
//! Integrates Apache-2.0 PhotoCraft selection & matting algorithms:
//! 1. Auto/Manual Solid Background Border Detection & 8-Connected Sharp Concavity Flood-Carving
//! 2. Sub-Pixel Bounded Euclidean Distance Choke (`edt_bounded` inward pixel depth contraction)
//! 3. PhotoCraft `color_to_alpha` Boundary Color Unmixing + Photoroom `FB_blur_fusion`

use std::collections::VecDeque;
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageBuffer, Rgba};
use ort::environment::Environment;
use ort::ep::{DirectML, CPU};
use ort::session::Session;
use ort::value::Tensor;
use serde::{Deserialize, Serialize};
use tauri::{path::BaseDirectory, AppHandle, Emitter, Manager, Runtime};

pub const BGREMOVER_PROGRESS_EVENT: &str = "stockstudio-bgremover-progress";
pub const BGREMOVER_DONE_EVENT: &str = "stockstudio-bgremover-done";

const ORT_DIRECTML_NUPKG_URL: &str =
    "https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime.directml/1.24.4/microsoft.ml.onnxruntime.directml.1.24.4.nupkg";
const DIRECTML_NUPKG_URL: &str =
    "https://api.nuget.org/v3-flatcontainer/microsoft.ai.directml/1.15.4/microsoft.ai.directml.1.15.4.nupkg";

const BIREFNET_LITE_URL: &str =
    "https://github.com/danielgatis/rembg/releases/download/v0.0.0/BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx";
const BEN2_BASE_URL: &str = "https://huggingface.co/PramaLLC/BEN2/resolve/main/BEN2_Base.onnx";
const BIREFNET_HR_MATTING_URL: &str =
    "https://github.com/danielgatis/rembg/releases/download/v0.0.0/BiRefNet_HR-matting-epoch_135.onnx";

const IMAGENET_MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const IMAGENET_STD: [f32; 3] = [0.229, 0.224, 0.225];

static ORT_ENV: OnceLock<Result<Environment, String>> = OnceLock::new();

pub struct BgRemoverState {
    running: Arc<AtomicBool>,
    cancel_requested: Arc<AtomicBool>,
}

impl Default for BgRemoverState {
    fn default() -> Self {
        Self {
            running: Arc::new(AtomicBool::new(false)),
            cancel_requested: Arc::new(AtomicBool::new(false)),
        }
    }
}

#[derive(Clone, Debug)]
pub struct BgModelSpec {
    #[allow(dead_code)]
    pub id: &'static str,
    pub display_name: &'static str,
    pub file_name: &'static str,
    pub download_url: &'static str,
    pub default_size: u32,
}

pub fn resolve_bg_model(model_id: &str) -> BgModelSpec {
    match model_id.trim().to_ascii_lowercase().as_str() {
        "solid-color" | "color-key" => BgModelSpec {
            id: "solid-color",
            display_name: "Solid Color Eraser (PhotoCraft)",
            file_name: "",
            download_url: "",
            default_size: 0,
        },
        "ben2" => BgModelSpec {
            id: "ben2",
            display_name: "BEN2 (Sharp Cutout)",
            file_name: "BEN2_Base.onnx",
            download_url: BEN2_BASE_URL,
            default_size: 1024,
        },
        "birefnet-hr" => BgModelSpec {
            id: "birefnet-hr",
            display_name: "BiRefNet HR Matting",
            file_name: "BiRefNet_HR-matting-epoch_135.onnx",
            download_url: BIREFNET_HR_MATTING_URL,
            default_size: 2048,
        },
        _ => BgModelSpec {
            id: "birefnet-lite",
            display_name: "BiRefNet Lite",
            file_name: "BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx",
            download_url: BIREFNET_LITE_URL,
            default_size: 1024,
        },
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct BgRemoveBatchRequest {
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub input_dir: Option<String>,
    pub output_dir: String,
    #[serde(default = "default_model")]
    pub model_id: String,
    #[serde(default = "default_true")]
    pub recursive: bool,
    /// `"auto"` (detect dominant frame color), `"custom"` (use `custom_color`), or `"off"`.
    #[serde(default = "default_color_mode")]
    pub color_mode: String,
    /// Hex color such as `"#FFFFFF"` when `color_mode == "custom"`.
    #[serde(default = "default_custom_color")]
    pub custom_color: String,
    /// Color matching tolerance `0..=100` (default `22.0`).
    #[serde(default = "default_color_tolerance")]
    pub color_tolerance: f32,
    /// Inward sub-pixel Euclidean edge contraction depth in pixels `0.0..=6.0` (default `1.0`).
    #[serde(default = "default_edge_choke_px")]
    pub edge_choke_px: f32,
    /// Isotropic Signed-Distance contour smoothing radius `0.0..=5.0` (default `1.6`) to eliminate stair-stepping.
    #[serde(default = "default_edge_smooth_px")]
    pub edge_smooth_px: f32,
    /// Keep enclosed interior regions of the same color (e.g. white eyes inside dark outline).
    #[serde(default = "default_true")]
    pub contiguous_only: bool,
    #[serde(default = "default_true")]
    pub preserve_structure: bool,
    #[serde(default)]
    pub move_originals: bool,
}

#[derive(Clone, Copy, Debug)]
pub struct PhotocraftEdgeConfig {
    pub color_mode: BgColorMode,
    pub custom_color: [u8; 3],
    pub color_tolerance: f32,
    pub edge_choke_px: f32,
    pub edge_smooth_px: f32,
    pub contiguous_only: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BgColorMode {
    Auto,
    Custom,
    Off,
}

impl PhotocraftEdgeConfig {
    pub fn from_request(req: &BgRemoveBatchRequest) -> Self {
        let color_mode = match req.color_mode.trim().to_ascii_lowercase().as_str() {
            "custom" | "manual" => BgColorMode::Custom,
            "off" | "none" => BgColorMode::Off,
            _ => BgColorMode::Auto,
        };
        let custom_color = parse_hex_color(&req.custom_color).unwrap_or([255, 255, 255]);
        let color_tolerance = if req.color_tolerance.is_finite() {
            req.color_tolerance.clamp(1.0, 100.0)
        } else {
            22.0
        };
        let edge_choke_px = if req.edge_choke_px.is_finite() {
            req.edge_choke_px.clamp(0.0, 6.0)
        } else {
            1.0
        };
        let edge_smooth_px = if req.edge_smooth_px.is_finite() {
            req.edge_smooth_px.clamp(0.0, 5.0)
        } else {
            1.6
        };
        Self {
            color_mode,
            custom_color,
            color_tolerance,
            edge_choke_px,
            edge_smooth_px,
            contiguous_only: req.contiguous_only,
        }
    }
}

pub fn parse_hex_color(raw: &str) -> Option<[u8; 3]> {
    let s = raw.trim().strip_prefix('#').unwrap_or(raw.trim());
    match s.len() {
        3 => {
            let r = u8::from_str_radix(&s[0..1], 16).ok()? * 17;
            let g = u8::from_str_radix(&s[1..2], 16).ok()? * 17;
            let b = u8::from_str_radix(&s[2..3], 16).ok()? * 17;
            Some([r, g, b])
        }
        6 | 8 => {
            let r = u8::from_str_radix(&s[0..2], 16).ok()?;
            let g = u8::from_str_radix(&s[2..4], 16).ok()?;
            let b = u8::from_str_radix(&s[4..6], 16).ok()?;
            Some([r, g, b])
        }
        _ => None,
    }
}

fn default_color_mode() -> String {
    "auto".to_string()
}

fn default_custom_color() -> String {
    "#FFFFFF".to_string()
}

fn default_color_tolerance() -> f32 {
    22.0
}

fn default_edge_choke_px() -> f32 {
    1.0
}

fn default_edge_smooth_px() -> f32 {
    1.6
}

fn default_model() -> String {
    "auto".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Serialize)]
pub struct BgItemMeta {
    pub path: String,
    pub file_name: String,
    pub extension: String,
    pub width: u32,
    pub height: u32,
    pub file_size: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct BgScanResult {
    pub files: Vec<String>,
    pub items: Vec<BgItemMeta>,
    pub total: usize,
    pub default_output_dir: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct BgStartResponse {
    pub total_files: usize,
    pub output_dir: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct BgProgressEvent {
    pub stage: String, // "downloading" | "loading" | "processing"
    pub current: usize,
    pub total: usize,
    pub percent: u8,
    pub source_path: String,
    pub file_name: String,
    pub status: String,
    pub message: String,
    pub output_path: Option<String>,
    pub output_size: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct BgDoneEvent {
    pub total: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub cancelled: bool,
    pub output_dir: String,
    pub total_ms: u64,
    pub last_error: Option<String>,
}

fn is_supported_image(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|e| e.to_str())
            .map(|ext| {
                ext.eq_ignore_ascii_case("png")
                    || ext.eq_ignore_ascii_case("jpg")
                    || ext.eq_ignore_ascii_case("jpeg")
                    || ext.eq_ignore_ascii_case("webp")
            })
            .unwrap_or(false)
}

fn collect_images_recursive(dir: &Path, recursive: bool, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if recursive {
                collect_images_recursive(&path, true, out);
            }
        } else if is_supported_image(&path) {
            out.push(path);
        }
    }
}

fn expand_paths_to_images(raw_paths: &[String], recursive: bool) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for raw in raw_paths {
        let p = PathBuf::from(raw.trim());
        if p.is_dir() {
            collect_images_recursive(&p, recursive, &mut files);
        } else if is_supported_image(&p) {
            files.push(p);
        }
    }
    files.sort_by(|a, b| {
        a.to_string_lossy()
            .to_ascii_lowercase()
            .cmp(&b.to_string_lossy().to_ascii_lowercase())
    });
    files.dedup();
    files
}

fn bg_remover_root_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .resolve("bg-remover", BaseDirectory::AppLocalData)
        .map_err(|e| e.to_string())
}

fn download_with_progress<R: Runtime>(
    app: &AppHandle<R>,
    url: &str,
    dest: &Path,
    label: &str,
    cancel_flag: &AtomicBool,
) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Create dir failed: {e}"))?;
    }

    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(1200))
        .user_agent("StockStudioPro-BgRemover")
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let mut resp = client
        .get(url)
        .send()
        .map_err(|e| format!("Download failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "Download server returned HTTP {}",
            resp.status().as_u16()
        ));
    }

    let total_bytes = resp.content_length().unwrap_or(0);
    let tmp_path = dest.with_extension("download.tmp");
    let mut file = File::create(&tmp_path).map_err(|e| format!("Create temp file failed: {e}"))?;

    let mut downloaded: u64 = 0;
    let mut last_pct: u8 = 255;
    let mut buf = [0u8; 64 * 1024];

    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            drop(file);
            let _ = std::fs::remove_file(&tmp_path);
            return Err("Download cancelled.".to_string());
        }
        let n = resp
            .read(&mut buf)
            .map_err(|e| format!("Read stream failed: {e}"))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n])
            .map_err(|e| format!("Write failed: {e}"))?;
        downloaded += n as u64;
        if total_bytes > 0 {
            let pct = ((downloaded * 100) / total_bytes).min(100) as u8;
            if pct != last_pct {
                last_pct = pct;
                let _ = app.emit(
                    BGREMOVER_PROGRESS_EVENT,
                    BgProgressEvent {
                        stage: "downloading".to_string(),
                        current: 0,
                        total: 100,
                        percent: pct,
                        source_path: String::new(),
                        file_name: label.to_string(),
                        status: "info".to_string(),
                        message: format!("Downloading {label}… {pct}%"),
                        output_path: None,
                        output_size: None,
                    },
                );
            }
        }
    }

    file.flush().map_err(|e| format!("Flush failed: {e}"))?;
    drop(file);
    std::fs::rename(&tmp_path, dest).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        format!("Finalize download failed: {e}")
    })?;
    Ok(())
}

fn extract_dlls_from_nupkg(
    nupkg_path: &Path,
    dest_dir: &Path,
    prefix_filter: &str,
) -> Result<(), String> {
    std::fs::create_dir_all(dest_dir).map_err(|e| format!("Create runtime dir failed: {e}"))?;
    let zip_file =
        File::open(nupkg_path).map_err(|e| format!("Open runtime package failed: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(zip_file).map_err(|e| format!("Invalid runtime package: {e}"))?;

    let prefix_lower = prefix_filter.to_ascii_lowercase();
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Read package entry failed: {e}"))?;
        let Some(enclosed) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            continue;
        };
        let norm = enclosed
            .to_string_lossy()
            .replace('\\', "/")
            .to_ascii_lowercase();
        if entry.is_dir() || !norm.starts_with(&prefix_lower) || !norm.ends_with(".dll") {
            continue;
        }
        let Some(file_name) = enclosed.file_name() else {
            continue;
        };
        let out_path = dest_dir.join(file_name);
        let mut out_file =
            File::create(&out_path).map_err(|e| format!("Extract DLL failed: {e}"))?;
        std::io::copy(&mut entry, &mut out_file).map_err(|e| format!("Copy DLL failed: {e}"))?;
    }
    Ok(())
}

fn ensure_runtime_and_model<R: Runtime>(
    app: &AppHandle<R>,
    root_dir: &Path,
    spec: &BgModelSpec,
    cancel_flag: &AtomicBool,
) -> Result<(PathBuf, PathBuf), String> {
    let runtime_dir = root_dir.join("runtime");
    let ort_dll = runtime_dir.join("onnxruntime.dll");
    let dml_dll = runtime_dir.join("DirectML.dll");

    if !ort_dll.exists() {
        let nupkg = root_dir.join("ort-directml.nupkg");
        download_with_progress(
            app,
            ORT_DIRECTML_NUPKG_URL,
            &nupkg,
            "AI Runtime (ONNX DirectML)",
            cancel_flag,
        )?;
        extract_dlls_from_nupkg(&nupkg, &runtime_dir, "runtimes/win-x64/native/")?;
        let _ = std::fs::remove_file(&nupkg);
        if !ort_dll.exists() {
            return Err("onnxruntime.dll missing after extraction.".to_string());
        }
    }

    if !dml_dll.exists() {
        let nupkg = root_dir.join("directml.nupkg");
        if download_with_progress(
            app,
            DIRECTML_NUPKG_URL,
            &nupkg,
            "DirectML GPU Driver",
            cancel_flag,
        )
        .is_ok()
        {
            let _ = extract_dlls_from_nupkg(&nupkg, &runtime_dir, "bin/x64-win/");
            let _ = std::fs::remove_file(&nupkg);
        }
    }

    let model_path = root_dir.join("models").join(spec.file_name);
    if !model_path.exists() {
        download_with_progress(
            app,
            spec.download_url,
            &model_path,
            spec.display_name,
            cancel_flag,
        )?;
    }

    Ok((ort_dll, model_path))
}

fn ensure_ort_env(ort_dll: &Path) -> Result<Environment, String> {
    let res = ORT_ENV.get_or_init(|| {
        let builder =
            ort::init_from(ort_dll).map_err(|e| format!("Failed to load ONNX Runtime DLL: {e}"))?;
        builder
            .with_name("stockstudio-pro")
            .build()
            .map_err(|e| format!("Failed to initialize ONNX Runtime environment: {e}"))
    });
    res.clone()
}

fn create_cpu_session(env: &Environment, model_path: &Path) -> Result<Session, String> {
    let threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 8))
        .unwrap_or(4);
    let mut builder = Session::builder(env)
        .map_err(|e| format!("Session builder error: {e}"))?
        .with_intra_threads(threads)
        .map_err(|e| format!("CPU thread config error: {e}"))?
        .with_execution_providers([CPU::default().build()])
        .map_err(|e| format!("CPU provider setup failed: {e}"))?;
    builder
        .commit_from_file(model_path)
        .map_err(|e| format!("Failed to load AI model on CPU: {e}"))
}

fn create_inference_session(
    env: &Environment,
    model_path: &Path,
) -> Result<(Session, bool), String> {
    // Prefer Windows DirectML GPU acceleration with memory_pattern disabled
    // (required by DirectML to prevent 0x8007000E VRAM arena OOM on 2-4GB/iGPUs).
    if let Ok(builder) = Session::builder(env) {
        if let Ok(builder) = builder.with_memory_pattern(false) {
            if let Ok(builder) = builder.with_parallel_execution(false) {
                if let Ok(mut builder) = builder
                    .with_execution_providers([DirectML::default().build(), CPU::default().build()])
                {
                    if let Ok(session) = builder.commit_from_file(model_path) {
                        return Ok((session, true));
                    }
                }
            }
        }
    }

    create_cpu_session(env, model_path).map(|s| (s, false))
}

fn normalize_rgb_to_nchw(img: &DynamicImage, target_w: u32, target_h: u32) -> Vec<f32> {
    let resized = img
        .resize_exact(target_w, target_h, FilterType::Triangle)
        .to_rgb8();
    let plane = (target_w as usize) * (target_h as usize);
    let mut tensor = vec![0.0f32; 3 * plane];
    let raw = resized.as_raw();

    for i in 0..plane {
        let r = raw[i * 3] as f32 / 255.0;
        let g = raw[i * 3 + 1] as f32 / 255.0;
        let b = raw[i * 3 + 2] as f32 / 255.0;
        tensor[i] = (r - IMAGENET_MEAN[0]) / IMAGENET_STD[0];
        tensor[plane + i] = (g - IMAGENET_MEAN[1]) / IMAGENET_STD[1];
        tensor[2 * plane + i] = (b - IMAGENET_MEAN[2]) / IMAGENET_STD[2];
    }
    tensor
}

/// Converts raw model output (either logits or already-sigmoided probabilities) into [0..1] alpha.
pub fn normalize_mask_probabilities(raw: &[f32]) -> Vec<f32> {
    if raw.is_empty() {
        return Vec::new();
    }
    let mut min_raw = f32::INFINITY;
    let mut max_raw = f32::NEG_INFINITY;
    for &v in raw {
        if v.is_finite() {
            if v < min_raw {
                min_raw = v;
            }
            if v > max_raw {
                max_raw = v;
            }
        }
    }

    let needs_sigmoid = min_raw < -0.05 || max_raw > 1.05;
    let mut probs = Vec::with_capacity(raw.len());
    let mut min_p = f32::INFINITY;
    let mut max_p = f32::NEG_INFINITY;

    for &v in raw {
        let p = if !v.is_finite() {
            0.0
        } else if needs_sigmoid {
            1.0 / (1.0 + (-v.clamp(-30.0, 30.0)).exp())
        } else {
            v.clamp(0.0, 1.0)
        };
        if p < min_p {
            min_p = p;
        }
        if p > max_p {
            max_p = p;
        }
        probs.push(p);
    }

    let span = max_p - min_p;
    if span > 1e-5 {
        for p in &mut probs {
            *p = ((*p - min_p) / span).clamp(0.0, 1.0);
        }
    }
    probs
}

/// O(W*H) separable box blur on a single-channel f32 buffer (replicated edge padding).
fn box_blur_plane(src: &[f32], w: usize, h: usize, radius: usize) -> Vec<f32> {
    if radius == 0 || w == 0 || h == 0 {
        return src.to_vec();
    }
    let win = (2 * radius + 1) as f32;
    let mut horiz = vec![0.0f32; w * h];

    // Horizontal pass
    for y in 0..h {
        let row = y * w;
        let mut sum = 0.0f32;
        for dx in -(radius as isize)..=(radius as isize) {
            let sx = dx.clamp(0, (w - 1) as isize) as usize;
            sum += src[row + sx];
        }
        horiz[row] = sum / win;
        for x in 1..w {
            let add_x = (x + radius).min(w - 1);
            let sub_x = x.saturating_sub(radius + 1);
            sum += src[row + add_x] - src[row + sub_x];
            horiz[row + x] = sum / win;
        }
    }

    // Vertical pass
    let mut out = vec![0.0f32; w * h];
    for x in 0..w {
        let mut sum = 0.0f32;
        for dy in -(radius as isize)..=(radius as isize) {
            let sy = dy.clamp(0, (h - 1) as isize) as usize;
            sum += horiz[sy * w + x];
        }
        out[x] = sum / win;
        for y in 1..h {
            let add_y = (y + radius).min(h - 1);
            let sub_y = y.saturating_sub(radius + 1);
            sum += horiz[add_y * w + x] - horiz[sub_y * w + x];
            out[y * w + x] = sum / win;
        }
    }
    out
}

/// Photoroom `FB_blur_fusion_foreground_estimator_2` color decontamination pass:
/// removes background color bleed/halos along semi-transparent edges (hair, fur, glass).
fn fb_blur_fusion_step(
    img: &[Vec<f32>; 3],
    fg: &[Vec<f32>; 3],
    bg: &[Vec<f32>; 3],
    alpha: &[f32],
    w: usize,
    h: usize,
    radius: usize,
) -> ([Vec<f32>; 3], [Vec<f32>; 3]) {
    let n = w * h;
    let blurred_a = box_blur_plane(alpha, w, h, radius);
    let mut out_f = [vec![0.0f32; n], vec![0.0f32; n], vec![0.0f32; n]];
    let mut out_b = [vec![0.0f32; n], vec![0.0f32; n], vec![0.0f32; n]];

    for c in 0..3 {
        let mut fa = vec![0.0f32; n];
        let mut b1a = vec![0.0f32; n];
        for i in 0..n {
            let a = alpha[i];
            fa[i] = fg[c][i] * a;
            b1a[i] = bg[c][i] * (1.0 - a);
        }
        let blur_fa = box_blur_plane(&fa, w, h, radius);
        let blur_b1a = box_blur_plane(&b1a, w, h, radius);

        for i in 0..n {
            let ba = blurred_a[i];
            let bf = blur_fa[i] / (ba + 1e-5);
            let bb = blur_b1a[i] / ((1.0 - ba) + 1e-5);
            let a = alpha[i];
            let f_val = bf + a * (img[c][i] - a * bf - (1.0 - a) * bb);
            out_f[c][i] = f_val.clamp(0.0, 1.0);
            out_b[c][i] = bb.clamp(0.0, 1.0);
        }
    }
    (out_f, out_b)
}

/// RMS per-channel RGB distance in `0.0..=255.0` so `tolerance = 20` maps intuitively
/// to ~20 RGB levels per channel.
#[inline]
pub fn rgb_rms_distance(a: [u8; 3], b: [u8; 3]) -> f32 {
    let dr = a[0] as f32 - b[0] as f32;
    let dg = a[1] as f32 - b[1] as f32;
    let db = a[2] as f32 - b[2] as f32;
    ((dr * dr + dg * dg + db * db) / 3.0).sqrt()
}

/// Samples perimeter frame pixels to detect the dominant background color `[R, G, B]`
/// and its frame uniformity ratio (`0.0..=1.0`).
pub fn detect_border_background_color(
    raw_rgb: &[u8],
    w: usize,
    h: usize,
) -> Option<([u8; 3], f32)> {
    if w < 2 || h < 2 || raw_rgb.len() < w * h * 3 {
        return None;
    }
    let step_x = (w / 180).max(1);
    let step_y = (h / 180).max(1);
    let mut samples: Vec<[u8; 3]> = Vec::with_capacity(800);

    for x in (0..w).step_by(step_x) {
        let top = (x) * 3;
        let bot = ((h - 1) * w + x) * 3;
        samples.push([raw_rgb[top], raw_rgb[top + 1], raw_rgb[top + 2]]);
        samples.push([raw_rgb[bot], raw_rgb[bot + 1], raw_rgb[bot + 2]]);
    }
    for y in (1..h.saturating_sub(1)).step_by(step_y) {
        let left = (y * w) * 3;
        let right = (y * w + (w - 1)) * 3;
        samples.push([raw_rgb[left], raw_rgb[left + 1], raw_rgb[left + 2]]);
        samples.push([raw_rgb[right], raw_rgb[right + 1], raw_rgb[right + 2]]);
    }

    if samples.is_empty() {
        return None;
    }

    // 16x16x16 color histogram with 3x3x3 neighborhood smoothing so slight compression noise merges
    let mut bins = vec![0u32; 4096];
    for &[r, g, b] in &samples {
        let idx = ((r as usize >> 4) << 8) | ((g as usize >> 4) << 4) | (b as usize >> 4);
        bins[idx] += 1;
    }

    let mut best_bin = 0usize;
    let mut best_score = 0u32;
    for r_b in 0..16isize {
        for g_b in 0..16isize {
            for b_b in 0..16isize {
                let center = ((r_b as usize) << 8) | ((g_b as usize) << 4) | (b_b as usize);
                if bins[center] == 0 {
                    continue;
                }
                let mut neighborhood = 0u32;
                for dr in -1..=1 {
                    for dg in -1..=1 {
                        for db in -1..=1 {
                            let nr = r_b + dr;
                            let ng = g_b + dg;
                            let nb = b_b + db;
                            if (0..16).contains(&nr)
                                && (0..16).contains(&ng)
                                && (0..16).contains(&nb)
                            {
                                neighborhood += bins
                                    [((nr as usize) << 8) | ((ng as usize) << 4) | (nb as usize)];
                            }
                        }
                    }
                }
                if neighborhood > best_score {
                    best_score = neighborhood;
                    best_bin = center;
                }
            }
        }
    }

    let approx = [
        (((best_bin >> 8) & 0xF) as u8) * 16 + 8,
        (((best_bin >> 4) & 0xF) as u8) * 16 + 8,
        ((best_bin & 0xF) as u8) * 16 + 8,
    ];

    let mut sum_r = 0u64;
    let mut sum_g = 0u64;
    let mut sum_b = 0u64;
    let mut matched = 0u64;
    for &px in &samples {
        if rgb_rms_distance(px, approx) <= 26.0 {
            sum_r += px[0] as u64;
            sum_g += px[1] as u64;
            sum_b += px[2] as u64;
            matched += 1;
        }
    }

    if matched == 0 {
        return None;
    }

    let refined = [
        (sum_r / matched) as u8,
        (sum_g / matched) as u8,
        (sum_b / matched) as u8,
    ];
    let uniformity = (matched as f32) / (samples.len() as f32);
    Some((refined, uniformity))
}

/// PhotoCraft `color_to_alpha::opacity` (`Apache-2.0`): minimum physically valid alpha
/// `a` (`0..=1`) such that `pixel = a * fg + (1 - a) * key` keeps `fg` within `0..=1`.
#[inline]
pub fn photocraft_color_to_alpha_opacity(colour: [f32; 3], key: [f32; 3]) -> f32 {
    let mut a = 0.0f32;
    for i in 0..3 {
        let p = colour[i];
        let c = key[i];
        let ai = if p > c {
            if c < 1.0 - 1e-5 {
                (p - c) / (1.0 - c)
            } else {
                1.0
            }
        } else if p < c {
            if c > 1e-5 {
                (c - p) / c
            } else {
                1.0
            }
        } else {
            0.0
        };
        if ai.is_finite() {
            a = a.max(ai);
        }
    }
    a.clamp(0.0, 1.0)
}

/// PhotoCraft `color_to_alpha::unmix` (`Apache-2.0`): strips `key` color cast from edge pixel
/// and returns its unmixed alpha factor (`0..=1`).
#[inline]
pub fn photocraft_unmix_pixel(
    colour: &mut [f32; 3],
    key: [f32; 3],
    transparency_floor: f32,
    opacity_ceil: f32,
) -> f32 {
    let raw_a = photocraft_color_to_alpha_opacity(*colour, key);
    let a = if raw_a <= transparency_floor {
        0.0
    } else if raw_a >= opacity_ceil {
        1.0
    } else {
        ((raw_a - transparency_floor) / (opacity_ceil - transparency_floor).max(1e-5))
            .clamp(0.0, 1.0)
    };
    if a >= 1.0 {
        return 1.0;
    }
    if a <= 1e-4 {
        return 0.0;
    }
    for i in 0..3 {
        colour[i] = (key[i] + (colour[i] - key[i]) / a).clamp(0.0, 1.0);
    }
    a
}

/// PhotoCraft `selection/distance.rs::edt_bounded` (`Apache-2.0`): exact Euclidean distances
/// within `reach` (up to 7 px) using two vertical sweeps and a bounded horizontal stencil.
pub fn photocraft_edt_bounded(seeds: &[bool], w: usize, h: usize, reach: f32) -> Vec<f32> {
    const EMPTY_DIST: f32 = 1e6;
    let n = w * h;
    if w == 0 || h == 0 || seeds.len() != n || reach <= 0.0 {
        return vec![0.0; n];
    }
    if !seeds.iter().any(|&s| s) {
        return vec![EMPTY_DIST; n];
    }
    if seeds.iter().all(|&s| s) {
        return vec![0.0; n];
    }

    let radius = reach.ceil().clamp(1.0, 8.0) as usize;
    let cap = (radius + 1) as u8;
    let mut vertical: Vec<u8> = seeds.iter().map(|&s| if s { 0 } else { cap }).collect();

    for y in 1..h {
        let prev_row = (y - 1) * w;
        let curr_row = y * w;
        for x in 0..w {
            let cand = vertical[prev_row + x].saturating_add(1);
            if cand < vertical[curr_row + x] {
                vertical[curr_row + x] = cand;
            }
        }
    }
    for y in (0..h - 1).rev() {
        let next_row = (y + 1) * w;
        let curr_row = y * w;
        for x in 0..w {
            let cand = vertical[next_row + x].saturating_add(1);
            if cand < vertical[curr_row + x] {
                vertical[curr_row + x] = cand;
            }
        }
    }

    let max_sq = (radius + 1) * (radius + 1);
    let mut out = vec![EMPTY_DIST; n];
    for y in 0..h {
        let row_off = y * w;
        let row = &vertical[row_off..row_off + w];
        if row.iter().all(|&d| d == cap) {
            continue;
        }
        for x in 0..w {
            if row[x] == 0 {
                out[row_off + x] = 0.0;
                continue;
            }
            let left = x.saturating_sub(radius);
            let right = (x + radius + 1).min(w);
            let mut best = max_sq;
            for (ix, &dy) in row[left..right].iter().enumerate() {
                let dx = (left + ix).abs_diff(x);
                let sq = dx * dx + (dy as usize) * (dy as usize);
                if sq < best {
                    best = sq;
                    if best == 1 {
                        break;
                    }
                }
            }
            let dist = (best as f32).sqrt();
            if dist <= reach {
                out[row_off + x] = dist;
            }
        }
    }
    out
}

#[inline]
fn smoothstep_f32(edge0: f32, edge1: f32, x: f32) -> f32 {
    let span = edge1 - edge0;
    if span.abs() < 1e-6 {
        return if x >= edge1 { 1.0 } else { 0.0 };
    }
    let t = ((x - edge0) / span).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// 100% rotationally isotropic separable 1D Gaussian blur (`O(W*H*R)`) with replicated border padding.
/// Eliminates directional X/Y staircase bias on diagonal and curved contours.
pub fn gaussian_blur_plane(src: &[f32], w: usize, h: usize, sigma: f32) -> Vec<f32> {
    if sigma <= 0.05 || w == 0 || h == 0 || src.len() != w * h {
        return src.to_vec();
    }
    let radius = (sigma * 3.0).ceil().clamp(1.0, 16.0) as isize;
    let inv_two_sigma_sq = 1.0 / (2.0 * sigma * sigma);
    let mut weights = Vec::with_capacity((2 * radius + 1) as usize);
    let mut w_sum = 0.0f32;
    for k in -radius..=radius {
        let wt = (-(k as f32 * k as f32) * inv_two_sigma_sq).exp();
        weights.push(wt);
        w_sum += wt;
    }
    for wt in &mut weights {
        *wt /= w_sum;
    }

    let mut horiz = vec![0.0f32; w * h];
    let max_x = (w - 1) as isize;
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let mut acc = 0.0f32;
            let xi = x as isize;
            for (ki, k) in (-radius..=radius).enumerate() {
                let sx = (xi + k).clamp(0, max_x) as usize;
                acc += src[row + sx] * weights[ki];
            }
            horiz[row + x] = acc;
        }
    }

    let mut out = vec![0.0f32; w * h];
    let max_y = (h - 1) as isize;
    for y in 0..h {
        let yi = y as isize;
        let row = y * w;
        for x in 0..w {
            let mut acc = 0.0f32;
            for (ki, k) in (-radius..=radius).enumerate() {
                let sy = (yi + k).clamp(0, max_y) as usize;
                acc += horiz[sy * w + x] * weights[ki];
            }
            out[row + x] = acc;
        }
    }
    out
}

/// Upsamples a floating-point `[0..1]` AI probability mask directly to `(dst_w, dst_h)` without
/// intermediate 8-bit quantization or Lanczos negative ringing, applying scale-proportional
/// isotropic Gaussian anti-aliasing to dissolve low-res model grid blocks.
fn upsample_mask_f32(
    src: &[f32],
    src_w: usize,
    src_h: usize,
    dst_w: usize,
    dst_h: usize,
) -> Vec<f32> {
    if src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 {
        return vec![0.0; dst_w * dst_h];
    }
    if src_w == dst_w && src_h == dst_h {
        return src.to_vec();
    }

    let scale_x = src_w as f32 / dst_w as f32;
    let scale_y = src_h as f32 / dst_h as f32;
    let max_sx = (src_w - 1) as f32;
    let max_sy = (src_h - 1) as f32;

    let mut out = vec![0.0f32; dst_w * dst_h];
    for dy in 0..dst_h {
        let fy = ((dy as f32 + 0.5) * scale_y - 0.5).clamp(0.0, max_sy);
        let y0 = fy.floor() as usize;
        let y1 = (y0 + 1).min(src_h - 1);
        let wy = fy - y0 as f32;
        let row0 = y0 * src_w;
        let row1 = y1 * src_w;
        let dst_row = dy * dst_w;

        for dx in 0..dst_w {
            let fx = ((dx as f32 + 0.5) * scale_x - 0.5).clamp(0.0, max_sx);
            let x0 = fx.floor() as usize;
            let x1 = (x0 + 1).min(src_w - 1);
            let wx = fx - x0 as f32;

            let top = src[row0 + x0] * (1.0 - wx) + src[row0 + x1] * wx;
            let bot = src[row1 + x0] * (1.0 - wx) + src[row1 + x1] * wx;
            out[dst_row + dx] = (top * (1.0 - wy) + bot * wy).clamp(0.0, 1.0);
        }
    }

    let mag = (dst_w as f32 / src_w as f32).max(dst_h as f32 / src_h as f32);
    if mag > 1.15 {
        let pre_sigma = ((mag - 1.0) * 0.52).clamp(0.35, 2.4);
        out = gaussian_blur_plane(&out, dst_w, dst_h, pre_sigma);
    }
    out
}

/// Fast `O(W*H)` Multi-Channel Collinear RGB-Guided Alpha Matting Filter (He et al.).
/// Aligns coarse AI or flood-carved alpha masks onto the exact sub-pixel anti-aliased edges
/// of the native full-resolution RGB image while preserving wispy hair & semi-transparency.
fn guided_filter_rgb_alpha(
    img: &[Vec<f32>; 3],
    p: &[f32],
    w: usize,
    h: usize,
    radius: usize,
    eps: f32,
) -> Vec<f32> {
    let n = w * h;
    if radius == 0 || n == 0 || p.len() != n {
        return p.to_vec();
    }

    let mean_p = box_blur_plane(p, w, h, radius);
    let mut mean_i = [vec![0.0f32; n], vec![0.0f32; n], vec![0.0f32; n]];
    let mut cov_ip = [vec![0.0f32; n], vec![0.0f32; n], vec![0.0f32; n]];
    let mut total_var = vec![eps; n];
    let mut tmp = vec![0.0f32; n];

    for c in 0..3 {
        mean_i[c] = box_blur_plane(&img[c], w, h, radius);

        for i in 0..n {
            tmp[i] = img[c][i] * img[c][i];
        }
        let mean_ii = box_blur_plane(&tmp, w, h, radius);
        for i in 0..n {
            let var_c = (mean_ii[i] - mean_i[c][i] * mean_i[c][i]).max(0.0);
            total_var[i] += var_c;
            tmp[i] = img[c][i] * p[i];
        }

        let mean_ip = box_blur_plane(&tmp, w, h, radius);
        for i in 0..n {
            cov_ip[c][i] = mean_ip[i] - mean_i[c][i] * mean_p[i];
        }
    }

    let mut a_planes = [vec![0.0f32; n], vec![0.0f32; n], vec![0.0f32; n]];
    let mut b_plane = vec![0.0f32; n];
    for i in 0..n {
        let inv_denom = 1.0 / total_var[i];
        let ar = cov_ip[0][i] * inv_denom;
        let ag = cov_ip[1][i] * inv_denom;
        let ab = cov_ip[2][i] * inv_denom;
        a_planes[0][i] = ar;
        a_planes[1][i] = ag;
        a_planes[2][i] = ab;
        b_plane[i] = mean_p[i] - (ar * mean_i[0][i] + ag * mean_i[1][i] + ab * mean_i[2][i]);
    }

    let mean_ar = box_blur_plane(&a_planes[0], w, h, radius);
    let mean_ag = box_blur_plane(&a_planes[1], w, h, radius);
    let mean_ab = box_blur_plane(&a_planes[2], w, h, radius);
    let mean_b = box_blur_plane(&b_plane, w, h, radius);

    let mut q = vec![0.0f32; n];
    for i in 0..n {
        let val =
            mean_ar[i] * img[0][i] + mean_ag[i] * img[1][i] + mean_ab[i] * img[2][i] + mean_b[i];
        q[i] = val.clamp(0.0, 1.0);
    }
    q
}

/// Exact 1D Felzenszwalb-Huttenlocher squared Euclidean distance transform (`O(N)`).
fn edt_1d_sq(f: &[f32], d: &mut [f32], v: &mut [usize], z: &mut [f32], n: usize) {
    const INF: f32 = 1e12;
    if n == 0 {
        return;
    }
    let mut k = 0usize;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;

    for q in 1..n {
        let fq = f[q];
        let q_f = q as f32;
        let q_sq = q_f * q_f;
        let mut s;
        loop {
            let vk = v[k];
            let vk_f = vk as f32;
            s = ((fq + q_sq) - (f[vk] + vk_f * vk_f)) / (2.0 * (q_f - vk_f));
            if s > z[k] || k == 0 {
                break;
            }
            k -= 1;
        }
        if s <= z[k] && k == 0 {
            v[0] = q;
            z[0] = -INF;
            z[1] = INF;
        } else {
            k += 1;
            v[k] = q;
            z[k] = s;
            z[k + 1] = INF;
        }
    }

    k = 0;
    for q in 0..n {
        let q_f = q as f32;
        while z[k + 1] < q_f {
            k += 1;
        }
        let dx = q_f - v[k] as f32;
        d[q] = (dx * dx + f[v[k]]).min(INF);
    }
}

/// Exact `O(W*H)` 2D Euclidean Distance Transform via separable parabola envelopes.
pub fn edt_2d_exact(seeds: &[bool], w: usize, h: usize) -> Vec<f32> {
    const INF: f32 = 1e12;
    let n = w * h;
    if w == 0 || h == 0 || seeds.len() != n {
        return vec![0.0; n];
    }
    if !seeds.iter().any(|&s| s) {
        return vec![1e6; n];
    }
    if seeds.iter().all(|&s| s) {
        return vec![0.0; n];
    }

    let mut grid: Vec<f32> = seeds.iter().map(|&s| if s { 0.0 } else { INF }).collect();
    let max_dim = w.max(h);
    let mut f_buf = vec![0.0f32; max_dim];
    let mut d_buf = vec![0.0f32; max_dim];
    let mut v_buf = vec![0usize; max_dim];
    let mut z_buf = vec![0.0f32; max_dim + 2];

    // Pass 1: Columns (Y)
    for x in 0..w {
        for y in 0..h {
            f_buf[y] = grid[y * w + x];
        }
        edt_1d_sq(
            &f_buf[..h],
            &mut d_buf[..h],
            &mut v_buf[..h],
            &mut z_buf[..h + 2],
            h,
        );
        for y in 0..h {
            grid[y * w + x] = d_buf[y];
        }
    }

    // Pass 2: Rows (X) + sqrt
    for y in 0..h {
        let row = y * w;
        f_buf[..w].copy_from_slice(&grid[row..row + w]);
        edt_1d_sq(
            &f_buf[..w],
            &mut d_buf[..w],
            &mut v_buf[..w],
            &mut z_buf[..w + 2],
            w,
        );
        for x in 0..w {
            grid[row + x] = d_buf[x].max(0.0).sqrt();
        }
    }
    grid
}

/// Smooths pixel-grid stair-stepping (`gerigi`) and contracts foreground inward by `depth_px`
/// using an Isotropic Gaussian-Smoothed Sub-Pixel Signed Distance Field (SDF), while protecting
/// 1px sharp V-concavities (`cekungan tajam`) and wispy semi-transparent matting regions.
pub fn smooth_and_choke_alpha_sdf(
    alpha: &[f32],
    w: usize,
    h: usize,
    depth_px: f32,
    smooth_px: f32,
    preserve_soft_matting: bool,
) -> Vec<f32> {
    let n = w * h;
    if w == 0 || h == 0 || alpha.len() != n {
        return alpha.to_vec();
    }
    let choke = depth_px.clamp(0.0, 6.0);
    let sigma = smooth_px.clamp(0.0, 5.0);
    if choke <= 1e-4 && sigma <= 0.05 {
        return alpha.to_vec();
    }

    let fg_mask: Vec<bool> = alpha.iter().map(|&a| a >= 0.5).collect();
    if !fg_mask.iter().any(|&f| f) || fg_mask.iter().all(|&f| f) {
        return alpha.to_vec();
    }
    let bg_mask: Vec<bool> = fg_mask.iter().map(|&f| !f).collect();

    let d_to_bg = edt_2d_exact(&bg_mask, w, h);
    let d_to_fg = edt_2d_exact(&fg_mask, w, h);

    // Construct continuous Sub-Pixel Signed Distance Field (+ inside foreground, - outside)
    let mut sdf_raw = vec![0.0f32; n];
    for i in 0..n {
        let a = alpha[i].clamp(0.0, 1.0);
        sdf_raw[i] = if fg_mask[i] {
            if d_to_bg[i] <= 1.45 {
                let frac = ((a - 0.5) * 2.0).clamp(0.0, 1.0);
                frac * (d_to_bg[i] - 0.5).max(0.5)
            } else {
                d_to_bg[i] - 0.5
            }
        } else if d_to_fg[i] <= 1.45 {
            let frac = ((0.5 - a) * 2.0).clamp(0.0, 1.0);
            -frac * (d_to_fg[i] - 0.5).max(0.5)
        } else {
            -(d_to_fg[i] - 0.5)
        };
    }

    // Smooth the linear SDF isotropically: removes staircase ripples (`gerigi`) along contours
    // while keeping perpendicular slope |∇sdf| = 1.0 (crisp, non-blurry anti-aliased edges!).
    let mut sdf_smooth = if sigma > 0.05 {
        gaussian_blur_plane(&sdf_raw, w, h, sigma)
    } else {
        sdf_raw.clone()
    };

    // Pinched Crevice Guard: never allow SDF smoothing to bridge across 1-2px narrow background
    // slots (`cekungan tajam`) that have foreground walls on two opposite 180-degree sides.
    for y in 1..h.saturating_sub(1) {
        let row = y * w;
        for x in 1..w.saturating_sub(1) {
            let i = row + x;
            if alpha[i] < 0.15 {
                let opp_h = fg_mask[i - 1] && fg_mask[i + 1];
                let opp_v = fg_mask[i - w] && fg_mask[i + w];
                let opp_d1 = fg_mask[i - w - 1] && fg_mask[i + w + 1];
                let opp_d2 = fg_mask[i - w + 1] && fg_mask[i + w - 1];
                if opp_h || opp_v || opp_d1 || opp_d2 {
                    sdf_smooth[i] = sdf_smooth[i].min(sdf_raw[i]);
                }
            }
        }
    }

    // Sub-pixel anti-aliasing half-width (~0.64 px default => ~1.28 px crisp Skia/vector-grade AA ramp)
    let aa_half = (0.64 + (sigma - 1.6).max(0.0) * 0.25).clamp(0.55, 1.75);

    let alpha_soft = if preserve_soft_matting {
        Some(gaussian_blur_plane(
            alpha,
            w,
            h,
            (0.60 + sigma * 0.18).clamp(0.45, 1.35),
        ))
    } else {
        None
    };

    let mut out = vec![0.0f32; n];
    for y in 0..h {
        let y0 = y.saturating_sub(1);
        let y1 = (y + 1).min(h - 1);
        let row = y * w;

        for x in 0..w {
            let i = row + x;
            let s_shifted = sdf_smooth[i] - choke;
            let a_sdf = smoothstep_f32(-aa_half, aa_half, s_shifted);

            if let Some(ref soft_plane) = alpha_soft {
                // Measure local 3x3 contrast: steep silhouette edges use smooth SDF anti-aliasing
                // (healing both outward & inward jaggies), while broad wispy hair/smoke keeps soft matting.
                let x0 = x.saturating_sub(1);
                let x1 = (x + 1).min(w - 1);
                let mut min_a = 1.0f32;
                let mut max_a = 0.0f32;
                for ny in y0..=y1 {
                    let nr = ny * w;
                    for nx in x0..=x1 {
                        let v = alpha[nr + nx];
                        if v < min_a {
                            min_a = v;
                        }
                        if v > max_a {
                            max_a = v;
                        }
                    }
                }
                let local_span = max_a - min_a;
                let contour_w = smoothstep_f32(0.14, 0.42, local_span);
                let soft_attenuated = if choke > 1e-4 {
                    let fringe_gate = smoothstep_f32(-aa_half - 0.85, aa_half + 0.85, s_shifted);
                    soft_plane[i] * fringe_gate
                } else {
                    soft_plane[i]
                };
                out[i] = (contour_w * a_sdf + (1.0 - contour_w) * soft_attenuated).clamp(0.0, 1.0);
            } else {
                out[i] = a_sdf;
            }
        }
    }
    out
}

/// Carves trapped solid background inside sharp concavities (`cekungan tajam`) via 8-connected
/// flood-fill from exterior background seeds, with a proportional sub-pixel soft transition
/// collar on neighboring boundary pixels so edges never suffer binary stair-stepping.
pub fn carve_solid_background_concavities(
    raw_rgb: &[u8],
    alpha_f: &mut [f32],
    w: usize,
    h: usize,
    key_rgb: [u8; 3],
    tolerance: f32,
    contiguous_only: bool,
    has_ai_prior: bool,
) -> Vec<bool> {
    let n = w * h;
    if n == 0 || raw_rgb.len() < n * 3 || alpha_f.len() != n {
        return vec![false; n];
    }
    let hard_tol = tolerance.clamp(2.0, 100.0);
    let key_f = [
        key_rgb[0] as f32 / 255.0,
        key_rgb[1] as f32 / 255.0,
        key_rgb[2] as f32 / 255.0,
    ];
    let mut carved = vec![false; n];

    if !has_ai_prior && !contiguous_only {
        // Global Color-Key mode with smooth proportional ramp beyond `hard_tol`
        let soft_outer = (hard_tol * 1.85).max(hard_tol + 10.0);
        let c2a_floor = (hard_tol * 0.70 / 255.0).clamp(0.01, 0.45);
        let c2a_ceil = (hard_tol * 2.10 / 255.0).clamp(c2a_floor + 0.06, 0.95);
        for i in 0..n {
            let px = [raw_rgb[i * 3], raw_rgb[i * 3 + 1], raw_rgb[i * 3 + 2]];
            let dist = rgb_rms_distance(px, key_rgb);
            if dist <= hard_tol {
                alpha_f[i] = 0.0;
                carved[i] = true;
            } else if dist < soft_outer {
                let px_f = [
                    px[0] as f32 / 255.0,
                    px[1] as f32 / 255.0,
                    px[2] as f32 / 255.0,
                ];
                let c2a = photocraft_color_to_alpha_opacity(px_f, key_f);
                let ramp_d = smoothstep_f32(hard_tol, soft_outer, dist);
                let ramp_c = smoothstep_f32(c2a_floor, c2a_ceil, c2a);
                alpha_f[i] = alpha_f[i].min(ramp_d.max(ramp_c));
            }
        }
        return carved;
    }

    let mut visited = vec![false; n];
    let mut queue: VecDeque<usize> = VecDeque::with_capacity(w * 4);

    let try_seed = |idx: usize, visited: &mut [bool], queue: &mut VecDeque<usize>| {
        if visited[idx] {
            return;
        }
        let px = [raw_rgb[idx * 3], raw_rgb[idx * 3 + 1], raw_rgb[idx * 3 + 2]];
        if rgb_rms_distance(px, key_rgb) <= hard_tol {
            visited[idx] = true;
            queue.push_back(idx);
        }
    };

    // Seed from all 4 outer image borders
    for x in 0..w {
        try_seed(x, &mut visited, &mut queue);
        try_seed((h - 1) * w + x, &mut visited, &mut queue);
    }
    for y in 1..h.saturating_sub(1) {
        try_seed(y * w, &mut visited, &mut queue);
        try_seed(y * w + (w - 1), &mut visited, &mut queue);
    }

    // When AI mask is present, also seed from confident exterior AI background (`alpha < 0.16`)
    if has_ai_prior {
        for i in 0..n {
            if alpha_f[i] < 0.16 {
                try_seed(i, &mut visited, &mut queue);
            }
        }
    }

    // 8-connected BFS flood into every sharp concavity & crevice matching `key_rgb`
    while let Some(curr) = queue.pop_front() {
        let cx = curr % w;
        let cy = curr / w;
        let y0 = cy.saturating_sub(1);
        let y1 = (cy + 1).min(h - 1);
        let x0 = cx.saturating_sub(1);
        let x1 = (cx + 1).min(w - 1);

        for ny in y0..=y1 {
            let row = ny * w;
            for nx in x0..=x1 {
                let ni = row + nx;
                if visited[ni] {
                    continue;
                }
                let px = [raw_rgb[ni * 3], raw_rgb[ni * 3 + 1], raw_rgb[ni * 3 + 2]];
                if rgb_rms_distance(px, key_rgb) <= hard_tol {
                    visited[ni] = true;
                    queue.push_back(ni);
                }
            }
        }
    }

    if has_ai_prior {
        // Safety valve for borderless white-on-white photos: if flood-carving would erase >34%
        // of the AI foreground subject, restrict carving to pixels where AI was not >0.90 certain.
        let mut fg_total = 0usize;
        let mut fg_carved = 0usize;
        for i in 0..n {
            if alpha_f[i] >= 0.5 {
                fg_total += 1;
                if visited[i] {
                    fg_carved += 1;
                }
            }
        }
        let borderless_same_color_subject = fg_total > 64 && (fg_carved * 100 > fg_total * 34);
        for i in 0..n {
            if visited[i] && (!borderless_same_color_subject || alpha_f[i] < 0.90) {
                alpha_f[i] = 0.0;
                carved[i] = true;
            } else if alpha_f[i] < 0.55 {
                // Also clean enclosed semi-transparent interior holes matching background color
                let px = [raw_rgb[i * 3], raw_rgb[i * 3 + 1], raw_rgb[i * 3 + 2]];
                if rgb_rms_distance(px, key_rgb) <= hard_tol * 0.85 {
                    alpha_f[i] = 0.0;
                    carved[i] = true;
                }
            }
        }
    } else {
        for i in 0..n {
            if visited[i] {
                alpha_f[i] = 0.0;
                carved[i] = true;
            }
        }
    }

    // Soft sub-pixel anti-aliasing ramp on immediate boundary pixels touching `carved` background
    // so curved/angled color-key edges preserve their true sub-pixel fractional coverage.
    let soft_outer = (hard_tol * 1.90).max(hard_tol + 12.0);
    let c2a_floor = (hard_tol * 0.65 / 255.0).clamp(0.01, 0.42);
    let c2a_ceil = (hard_tol * 2.15 / 255.0).clamp(c2a_floor + 0.06, 0.95);

    for y in 0..h {
        let y0 = y.saturating_sub(1);
        let y1 = (y + 1).min(h - 1);
        let row = y * w;
        for x in 0..w {
            let i = row + x;
            if carved[i] || alpha_f[i] <= 0.01 {
                continue;
            }
            let x0 = x.saturating_sub(1);
            let x1 = (x + 1).min(w - 1);
            let mut touches_carved = false;
            'nbr: for ny in y0..=y1 {
                let nr = ny * w;
                for nx in x0..=x1 {
                    if carved[nr + nx] {
                        touches_carved = true;
                        break 'nbr;
                    }
                }
            }
            if touches_carved {
                let px = [raw_rgb[i * 3], raw_rgb[i * 3 + 1], raw_rgb[i * 3 + 2]];
                let dist = rgb_rms_distance(px, key_rgb);
                if dist < soft_outer {
                    let px_f = [
                        px[0] as f32 / 255.0,
                        px[1] as f32 / 255.0,
                        px[2] as f32 / 255.0,
                    ];
                    let c2a = photocraft_color_to_alpha_opacity(px_f, key_f);
                    let ramp_d = smoothstep_f32(hard_tol * 0.85, soft_outer, dist);
                    let ramp_c = smoothstep_f32(c2a_floor, c2a_ceil, c2a);
                    alpha_f[i] = alpha_f[i].min(ramp_d.max(ramp_c));
                }
            }
        }
    }

    carved
}

fn compose_decontaminated_rgba(
    orig: &DynamicImage,
    alpha_probs: Option<&[f32]>,
    edge_cfg: &PhotocraftEdgeConfig,
) -> ImageBuffer<Rgba<u8>, Vec<u8>> {
    let rgb = orig.to_rgb8();
    let (w_u32, h_u32) = rgb.dimensions();
    let (w, h) = (w_u32 as usize, h_u32 as usize);
    let n = w * h;

    let raw_rgb = rgb.as_raw();
    let has_ai_prior = alpha_probs.is_some();

    let mut img_planes = [vec![0.0f32; n], vec![0.0f32; n], vec![0.0f32; n]];
    let mut alpha_f = vec![1.0f32; n];
    for i in 0..n {
        img_planes[0][i] = raw_rgb[i * 3] as f32 / 255.0;
        img_planes[1][i] = raw_rgb[i * 3 + 1] as f32 / 255.0;
        img_planes[2][i] = raw_rgb[i * 3 + 2] as f32 / 255.0;
        if let Some(mask) = alpha_probs {
            alpha_f[i] = mask[i].clamp(0.0, 1.0);
        }
    }

    // Step 1: Resolve solid background key color (Auto border cluster vs Manual custom hex)
    let resolved_key: Option<[u8; 3]> = match edge_cfg.color_mode {
        BgColorMode::Off => None,
        BgColorMode::Custom => Some(edge_cfg.custom_color),
        BgColorMode::Auto => match detect_border_background_color(raw_rgb, w, h) {
            Some((detected, uniformity)) if !has_ai_prior || uniformity >= 0.30 => Some(detected),
            _ => None,
        },
    };

    // Step 2: Carve trapped solid background in sharp concavities (`cekungan tajam`) with soft ramp
    let carved_mask = if let Some(key_u8) = resolved_key {
        Some(carve_solid_background_concavities(
            raw_rgb,
            &mut alpha_f,
            w,
            h,
            key_u8,
            edge_cfg.color_tolerance,
            edge_cfg.contiguous_only,
            has_ai_prior,
        ))
    } else {
        None
    };

    // Step 3: Full-resolution Multi-Channel RGB-Guided Alpha Matting
    // Snaps upsampled AI masks & flood-carved edges onto the native full-res anti-aliased RGB curves!
    if w >= 16 && h >= 16 {
        let gf_radius = (w.max(h) / 380).clamp(2, 6);
        let mut guided = guided_filter_rgb_alpha(&img_planes, &alpha_f, w, h, gf_radius, 1.5e-3);
        if let (Some(ref carved), Some(key_u8)) = (&carved_mask, resolved_key) {
            let strict_tol = edge_cfg.color_tolerance * 0.75;
            for i in 0..n {
                if carved[i] {
                    let px = [raw_rgb[i * 3], raw_rgb[i * 3 + 1], raw_rgb[i * 3 + 2]];
                    if rgb_rms_distance(px, key_u8) <= strict_tol {
                        guided[i] = 0.0;
                    } else {
                        guided[i] = guided[i].min(0.15);
                    }
                }
            }
        }
        alpha_f = guided;
    }

    // Step 4: Continuous PhotoCraft `color_to_alpha` collar unmixing BEFORE SDF contour smoothing
    // (strips background tint from RGB and gently attenuates halo alpha without creating jagged steps)
    if let Some(key_u8) = resolved_key {
        let key_f = [
            key_u8[0] as f32 / 255.0,
            key_u8[1] as f32 / 255.0,
            key_u8[2] as f32 / 255.0,
        ];
        let bg_seeds: Vec<bool> = alpha_f.iter().map(|&a| a < 0.08).collect();
        let rim_dist = photocraft_edt_bounded(&bg_seeds, w, h, 4.5);
        let trans_floor = (edge_cfg.color_tolerance * 0.38 / 255.0).clamp(0.01, 0.24);
        let op_ceil = (0.34 + edge_cfg.color_tolerance / 125.0).clamp(0.34, 0.92);

        for i in 0..n {
            if alpha_f[i] > 0.0 && rim_dist[i] <= 4.0 {
                let orig_px = [img_planes[0][i], img_planes[1][i], img_planes[2][i]];
                let mut unmixed_px = orig_px;
                let unmixed_a =
                    photocraft_unmix_pixel(&mut unmixed_px, key_f, trans_floor, op_ceil);
                let color_w = (1.0 - smoothstep_f32(1.5, 4.0, rim_dist[i])).clamp(0.0, 1.0);
                for c in 0..3 {
                    img_planes[c][i] = orig_px[c] * (1.0 - color_w) + unmixed_px[c] * color_w;
                }
                // Smoothly blend halo alpha reduction across [0.8..2.8 px] so there is zero hard step
                let alpha_w = (1.0 - smoothstep_f32(0.8, 2.8, rim_dist[i])) * 0.75;
                if alpha_w > 1e-4 && unmixed_a < alpha_f[i] {
                    alpha_f[i] = alpha_f[i] * (1.0 - alpha_w) + unmixed_a * alpha_w;
                }
            }
        }
    }

    // Step 5: Isotropic Smoothed Signed-Distance Field (SDF) Anti-Aliasing & Inward Edge Choke
    // Runs AFTER carving, guided matting, and color unmixing so EVERY mode outputs silky-smooth edges!
    alpha_f = smooth_and_choke_alpha_sdf(
        &alpha_f,
        w,
        h,
        edge_cfg.edge_choke_px,
        edge_cfg.edge_smooth_px,
        has_ai_prior,
    );

    // Step 5: Photoroom `FB_blur_fusion` foreground decontamination pass for smooth natural edges
    let r1 = ((w.max(h) / 36).clamp(12, 42)) as usize;
    let r2 = 3usize;
    let (fg1, bg1) = fb_blur_fusion_step(&img_planes, &img_planes, &img_planes, &alpha_f, w, h, r1);
    let (fg2, _) = fb_blur_fusion_step(&img_planes, &fg1, &bg1, &alpha_f, w, h, r2);

    let mut out = ImageBuffer::<Rgba<u8>, Vec<u8>>::new(w_u32, h_u32);
    for (i, pixel) in out.pixels_mut().enumerate() {
        let a_u8 = (alpha_f[i] * 255.0).round().clamp(0.0, 255.0) as u8;
        if a_u8 == 0 {
            *pixel = Rgba([0, 0, 0, 0]);
        } else if a_u8 == 255 {
            let r = (img_planes[0][i] * 255.0).round().clamp(0.0, 255.0) as u8;
            let g = (img_planes[1][i] * 255.0).round().clamp(0.0, 255.0) as u8;
            let b = (img_planes[2][i] * 255.0).round().clamp(0.0, 255.0) as u8;
            *pixel = Rgba([r, g, b, 255]);
        } else {
            let r = (fg2[0][i] * 255.0).round().clamp(0.0, 255.0) as u8;
            let g = (fg2[1][i] * 255.0).round().clamp(0.0, 255.0) as u8;
            let b = (fg2[2][i] * 255.0).round().clamp(0.0, 255.0) as u8;
            *pixel = Rgba([r, g, b, a_u8]);
        }
    }
    out
}

fn save_rgba_png_atomic(
    rgba: &ImageBuffer<Rgba<u8>, Vec<u8>>,
    output_dir: &Path,
    rel_path: &Path,
) -> Result<(), String> {
    let mut final_path = output_dir.join(rel_path);
    final_path.set_extension("png");
    if let Some(parent) = final_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Create output dir failed: {e}"))?;
    }

    let tmp_path = final_path.with_extension("png.tmp");
    rgba.save_with_format(&tmp_path, image::ImageFormat::Png)
        .map_err(|e| format!("Save PNG failed: {e}"))?;
    std::fs::rename(&tmp_path, &final_path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        format!("Finalize PNG failed: {e}")
    })
}

fn remove_bg_solid_color_only(
    input_path: &Path,
    output_dir: &Path,
    rel_path: &Path,
    edge_cfg: &PhotocraftEdgeConfig,
) -> Result<(), String> {
    let orig = image::open(input_path).map_err(|e| format!("Open image failed: {e}"))?;
    let mut effective_cfg = *edge_cfg;
    if effective_cfg.color_mode == BgColorMode::Off {
        effective_cfg.color_mode = BgColorMode::Auto;
    }
    let rgba = compose_decontaminated_rgba(&orig, None, &effective_cfg);
    save_rgba_png_atomic(&rgba, output_dir, rel_path)
}

fn remove_bg_single_image(
    session: &mut Session,
    spec: &BgModelSpec,
    input_path: &Path,
    output_dir: &Path,
    rel_path: &Path,
    edge_cfg: &PhotocraftEdgeConfig,
) -> Result<(), String> {
    let orig = image::open(input_path).map_err(|e| format!("Open image failed: {e}"))?;
    let (orig_w, orig_h) = orig.dimensions();

    let target = spec.default_size;
    let input_data = normalize_rgb_to_nchw(&orig, target, target);
    let input_tensor =
        Tensor::<f32>::from_array(([1usize, 3, target as usize, target as usize], input_data))
            .map_err(|e| format!("Create input tensor failed: {e}"))?;

    let input_name = session
        .inputs()
        .first()
        .map(|i| i.name().to_string())
        .unwrap_or_else(|| "input_image".to_string());

    let outputs = session
        .run(ort::inputs![input_name.as_str() => input_tensor])
        .map_err(|e| format!("AI inference failed: {e}"))?;

    let (_, first_output) = outputs
        .iter()
        .next()
        .ok_or_else(|| "AI model produced no output tensor.".to_string())?;
    let (shape, raw_slice) = first_output
        .try_extract_tensor::<f32>()
        .map_err(|e| format!("Extract mask tensor failed: {e}"))?;

    // Output shape is typically [1, 1, H, W] or [1, H, W]
    let dims: Vec<usize> = shape.iter().map(|&d| d.max(1) as usize).collect();
    let (mask_h, mask_w) = if dims.len() >= 2 {
        (dims[dims.len() - 2], dims[dims.len() - 1])
    } else {
        (target as usize, target as usize)
    };
    let mask_len = mask_h * mask_w;
    if raw_slice.len() < mask_len {
        return Err("AI output mask dimensions mismatch.".to_string());
    }

    let probs = normalize_mask_probabilities(&raw_slice[..mask_len]);
    let full_mask_f32 = upsample_mask_f32(&probs, mask_w, mask_h, orig_w as usize, orig_h as usize);

    let rgba = compose_decontaminated_rgba(&orig, Some(&full_mask_f32), edge_cfg);
    save_rgba_png_atomic(&rgba, output_dir, rel_path)
}

fn inspect_bg_image_meta(path: &Path) -> BgItemMeta {
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let extension = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    let file_size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let (width, height) = image::image_dimensions(path).unwrap_or((0, 0));
    BgItemMeta {
        path: path.to_string_lossy().into_owned(),
        file_name,
        extension,
        width,
        height,
        file_size,
    }
}

#[tauri::command]
pub async fn get_bg_remover_preview_data_url(
    path: String,
    max_edge: Option<u32>,
) -> Result<String, String> {
    let full_res = matches!(max_edge, Some(0));
    let target_edge = if full_res {
        4096
    } else {
        max_edge.unwrap_or(720).clamp(180, 4096)
    };
    tauri::async_runtime::spawn_blocking(move || {
        use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
        let p = PathBuf::from(path.trim());

        // Fast-path for full-resolution preview when image fits within 4096px:
        // stream raw bytes directly without re-decoding/re-encoding PNG.
        if full_res {
            if let Ok((w, h)) = image::image_dimensions(&p) {
                if w <= target_edge && h <= target_edge {
                    let ext = p
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    let mime = match ext.as_str() {
                        "png" => Some("image/png"),
                        "jpg" | "jpeg" => Some("image/jpeg"),
                        "webp" => Some("image/webp"),
                        _ => None,
                    };
                    if let Some(mime_type) = mime {
                        if let Ok(raw_bytes) = std::fs::read(&p) {
                            return Ok(format!(
                                "data:{};base64,{}",
                                mime_type,
                                BASE64.encode(&raw_bytes)
                            ));
                        }
                    }
                }
            }
        }

        let img = image::open(&p).map_err(|e| format!("Failed opening preview image: {e}"))?;
        let (w, h) = img.dimensions();
        let resized = if w > target_edge || h > target_edge {
            img.resize(target_edge, target_edge, FilterType::Triangle)
        } else {
            img
        };
        let mut bytes: Vec<u8> = Vec::new();
        let mut cursor = std::io::Cursor::new(&mut bytes);
        resized
            .write_to(&mut cursor, image::ImageFormat::Png)
            .map_err(|e| format!("Failed encoding transparent PNG preview: {e}"))?;
        Ok(format!("data:image/png;base64,{}", BASE64.encode(&bytes)))
    })
    .await
    .map_err(|e| format!("Preview task failed: {e}"))?
}

#[tauri::command]
pub fn pick_bg_remover_files() -> Result<BgScanResult, String> {
    let picked = rfd::FileDialog::new()
        .set_title("Select Images for Background Removal")
        .add_filter("Image Files", &["png", "jpg", "jpeg", "webp"])
        .pick_files()
        .unwrap_or_default();

    let supported: Vec<&PathBuf> = picked.iter().filter(|p| is_supported_image(p)).collect();
    let files: Vec<String> = supported
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let items: Vec<BgItemMeta> = supported.iter().map(|p| inspect_bg_image_meta(p)).collect();

    let default_output_dir = supported
        .first()
        .and_then(|p| p.parent())
        .map(|parent| parent.join("NoBG_Output").to_string_lossy().into_owned());

    let total = files.len();
    Ok(BgScanResult {
        files,
        items,
        total,
        default_output_dir,
    })
}

#[tauri::command]
pub fn resolve_dropped_bg_remover_paths(
    paths: Vec<String>,
    recursive: bool,
) -> Result<BgScanResult, String> {
    let resolved = expand_paths_to_images(&paths, recursive);
    let default_output_dir = paths.first().and_then(|first| {
        let p = PathBuf::from(first.trim());
        if p.is_dir() {
            Some(p.join("NoBG_Output").to_string_lossy().into_owned())
        } else {
            p.parent()
                .map(|parent| parent.join("NoBG_Output").to_string_lossy().into_owned())
        }
    });
    let total = resolved.len();
    let items: Vec<BgItemMeta> = resolved.iter().map(|p| inspect_bg_image_meta(p)).collect();
    let files = resolved
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    Ok(BgScanResult {
        files,
        items,
        total,
        default_output_dir,
    })
}

#[tauri::command]
pub fn scan_bg_remover_images(input_dir: String, recursive: bool) -> Result<BgScanResult, String> {
    let dir = PathBuf::from(input_dir.trim());
    if !dir.is_dir() {
        return Err("Input folder does not exist.".to_string());
    }
    let mut paths = Vec::new();
    collect_images_recursive(&dir, recursive, &mut paths);
    paths.sort_by(|a, b| {
        a.to_string_lossy()
            .to_ascii_lowercase()
            .cmp(&b.to_string_lossy().to_ascii_lowercase())
    });
    let total = paths.len();
    let items: Vec<BgItemMeta> = paths.iter().map(|p| inspect_bg_image_meta(p)).collect();
    let files = paths
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let default_output_dir = Some(dir.join("NoBG_Output").to_string_lossy().into_owned());
    Ok(BgScanResult {
        files,
        items,
        total,
        default_output_dir,
    })
}

#[tauri::command]
pub fn cancel_bg_remove_batch<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let state = app.state::<BgRemoverState>();
    state.cancel_requested.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub fn start_bg_remove_batch<R: Runtime>(
    app: AppHandle<R>,
    request: BgRemoveBatchRequest,
) -> Result<BgStartResponse, String> {
    let input_dir_opt = request
        .input_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    let files: Vec<PathBuf> = if !request.files.is_empty() {
        expand_paths_to_images(&request.files, request.recursive)
    } else if let Some(ref dir) = input_dir_opt {
        if !dir.is_dir() {
            return Err("Input folder does not exist.".to_string());
        }
        let mut found = Vec::new();
        collect_images_recursive(dir, request.recursive, &mut found);
        found.sort();
        found
    } else {
        return Err("Please select at least one image or folder.".to_string());
    };

    if files.is_empty() {
        return Err("No supported images (.png, .jpg, .webp) found.".to_string());
    }

    let output_dir = if !request.output_dir.trim().is_empty() {
        PathBuf::from(request.output_dir.trim())
    } else if let Some(ref dir) = input_dir_opt {
        dir.join("NoBG_Output")
    } else if let Some(parent) = files[0].parent() {
        parent.join("NoBG_Output")
    } else {
        return Err("Output folder is required.".to_string());
    };

    std::fs::create_dir_all(&output_dir)
        .map_err(|e| format!("Cannot create output folder: {e}"))?;

    let root_dir = bg_remover_root_dir(&app)?;
    let spec = resolve_bg_model(&request.model_id);
    let edge_cfg = PhotocraftEdgeConfig::from_request(&request);
    let preserve_structure = request.preserve_structure;
    let move_originals = request.move_originals;

    let state = app.state::<BgRemoverState>();
    if state
        .running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("Background removal is already running.".to_string());
    }
    state.cancel_requested.store(false, Ordering::SeqCst);

    let total_files = files.len();
    let output_dir_str = output_dir.to_string_lossy().into_owned();
    let running_flag = Arc::clone(&state.running);
    let cancel_flag = Arc::clone(&state.cancel_requested);
    let app_handle = app.clone();

    std::thread::spawn(move || {
        let batch_start = Instant::now();
        let mut succeeded = 0usize;
        let mut failed = 0usize;
        let mut cancelled = false;
        let mut last_error: Option<String> = None;

        if spec.id == "solid-color" {
            for (idx, img_path) in files.iter().enumerate() {
                if cancel_flag.load(Ordering::SeqCst) {
                    cancelled = true;
                    break;
                }
                let rel = if preserve_structure {
                    input_dir_opt
                        .as_ref()
                        .and_then(|dir| img_path.strip_prefix(dir).ok())
                        .unwrap_or_else(|| Path::new(img_path.file_name().unwrap_or_default()))
                } else {
                    Path::new(img_path.file_name().unwrap_or_default())
                };
                let display_name = rel.to_string_lossy().into_owned();
                let source_path_str = img_path.to_string_lossy().into_owned();

                let _ = app_handle.emit(
                    BGREMOVER_PROGRESS_EVENT,
                    BgProgressEvent {
                        stage: "processing".to_string(),
                        current: idx,
                        total: total_files,
                        percent: ((idx * 100) / total_files) as u8,
                        source_path: source_path_str.clone(),
                        file_name: display_name.clone(),
                        status: "info".to_string(),
                        message: "Isolating solid background color…".to_string(),
                        output_path: None,
                        output_size: None,
                    },
                );

                match remove_bg_solid_color_only(img_path, &output_dir, rel, &edge_cfg) {
                    Ok(()) => {
                        succeeded += 1;
                        let out_png = output_dir.join(rel).with_extension("png");
                        let out_size = std::fs::metadata(&out_png).map(|m| m.len()).ok();
                        if move_originals
                            && !cancel_flag.load(Ordering::SeqCst)
                            && out_png != *img_path
                            && out_png.is_file()
                        {
                            let _ = std::fs::remove_file(img_path);
                        }
                        let _ = app_handle.emit(
                            BGREMOVER_PROGRESS_EVENT,
                            BgProgressEvent {
                                stage: "processing".to_string(),
                                current: idx + 1,
                                total: total_files,
                                percent: (((idx + 1) * 100) / total_files) as u8,
                                source_path: source_path_str,
                                file_name: display_name,
                                status: "ok".to_string(),
                                message: "Done".to_string(),
                                output_path: Some(out_png.to_string_lossy().into_owned()),
                                output_size: out_size,
                            },
                        );
                    }
                    Err(err) => {
                        failed += 1;
                        last_error = Some(err.clone());
                        let _ = app_handle.emit(
                            BGREMOVER_PROGRESS_EVENT,
                            BgProgressEvent {
                                stage: "processing".to_string(),
                                current: idx + 1,
                                total: total_files,
                                percent: (((idx + 1) * 100) / total_files) as u8,
                                source_path: source_path_str,
                                file_name: display_name,
                                status: "error".to_string(),
                                message: err,
                                output_path: None,
                                output_size: None,
                            },
                        );
                    }
                }
            }
            running_flag.store(false, Ordering::SeqCst);
            let _ = app_handle.emit(
                BGREMOVER_DONE_EVENT,
                BgDoneEvent {
                    total: total_files,
                    succeeded,
                    failed,
                    cancelled,
                    output_dir: output_dir.to_string_lossy().into_owned(),
                    total_ms: batch_start.elapsed().as_millis() as u64,
                    last_error,
                },
            );
            return;
        }

        let setup = ensure_runtime_and_model(&app_handle, &root_dir, &spec, &cancel_flag).and_then(
            |(ort_dll, model_path)| {
                let _ = app_handle.emit(
                    BGREMOVER_PROGRESS_EVENT,
                    BgProgressEvent {
                        stage: "loading".to_string(),
                        current: 0,
                        total: total_files,
                        percent: 0,
                        source_path: String::new(),
                        file_name: spec.display_name.to_string(),
                        status: "info".to_string(),
                        message: format!("Loading {}…", spec.display_name),
                        output_path: None,
                        output_size: None,
                    },
                );
                let env = ensure_ort_env(&ort_dll)?;
                let (session, using_dml) = create_inference_session(&env, &model_path)?;
                Ok((env, model_path, session, using_dml))
            },
        );

        match setup {
            Ok((env, model_path, initial_session, mut using_dml)) => {
                let mut session_opt = Some(initial_session);
                for (idx, img_path) in files.iter().enumerate() {
                    if cancel_flag.load(Ordering::SeqCst) {
                        cancelled = true;
                        break;
                    }
                    let rel = if preserve_structure {
                        input_dir_opt
                            .as_ref()
                            .and_then(|dir| img_path.strip_prefix(dir).ok())
                            .unwrap_or_else(|| Path::new(img_path.file_name().unwrap_or_default()))
                    } else {
                        Path::new(img_path.file_name().unwrap_or_default())
                    };
                    let display_name = rel.to_string_lossy().into_owned();
                    let source_path_str = img_path.to_string_lossy().into_owned();

                    let _ = app_handle.emit(
                        BGREMOVER_PROGRESS_EVENT,
                        BgProgressEvent {
                            stage: "processing".to_string(),
                            current: idx,
                            total: total_files,
                            percent: ((idx * 100) / total_files) as u8,
                            source_path: source_path_str.clone(),
                            file_name: display_name.clone(),
                            status: "info".to_string(),
                            message: "Removing background…".to_string(),
                            output_path: None,
                            output_size: None,
                        },
                    );

                    let mut attempt = match session_opt.as_mut() {
                        Some(session) => remove_bg_single_image(
                            session,
                            &spec,
                            img_path,
                            &output_dir,
                            rel,
                            &edge_cfg,
                        ),
                        None => Err("AI session unavailable.".to_string()),
                    };

                    if attempt.is_err() && using_dml {
                        let _ = app_handle.emit(
                            BGREMOVER_PROGRESS_EVENT,
                            BgProgressEvent {
                                stage: "loading".to_string(),
                                current: idx,
                                total: total_files,
                                percent: ((idx * 100) / total_files) as u8,
                                source_path: source_path_str.clone(),
                                file_name: display_name.clone(),
                                status: "info".to_string(),
                                message: "GPU memory limit reached — switching to CPU mode…"
                                    .to_string(),
                                output_path: None,
                                output_size: None,
                            },
                        );
                        session_opt = None;
                        using_dml = false;
                        match create_cpu_session(&env, &model_path) {
                            Ok(cpu_session) => {
                                session_opt = Some(cpu_session);
                                let _ = app_handle.emit(
                                    BGREMOVER_PROGRESS_EVENT,
                                    BgProgressEvent {
                                        stage: "processing".to_string(),
                                        current: idx,
                                        total: total_files,
                                        percent: ((idx * 100) / total_files) as u8,
                                        source_path: source_path_str.clone(),
                                        file_name: display_name.clone(),
                                        status: "info".to_string(),
                                        message: "Removing background (CPU)…".to_string(),
                                        output_path: None,
                                        output_size: None,
                                    },
                                );
                                if let Some(session) = session_opt.as_mut() {
                                    attempt = remove_bg_single_image(
                                        session,
                                        &spec,
                                        img_path,
                                        &output_dir,
                                        rel,
                                        &edge_cfg,
                                    );
                                }
                            }
                            Err(cpu_err) => {
                                attempt = Err(cpu_err);
                            }
                        }
                    }

                    match attempt {
                        Ok(()) => {
                            succeeded += 1;
                            let out_png = output_dir.join(rel).with_extension("png");
                            let out_size = std::fs::metadata(&out_png).map(|m| m.len()).ok();
                            if move_originals
                                && !cancel_flag.load(Ordering::SeqCst)
                                && out_png != *img_path
                                && out_png.is_file()
                            {
                                let _ = std::fs::remove_file(img_path);
                            }
                            let _ = app_handle.emit(
                                BGREMOVER_PROGRESS_EVENT,
                                BgProgressEvent {
                                    stage: "processing".to_string(),
                                    current: idx + 1,
                                    total: total_files,
                                    percent: (((idx + 1) * 100) / total_files) as u8,
                                    source_path: source_path_str,
                                    file_name: display_name,
                                    status: "ok".to_string(),
                                    message: "Done".to_string(),
                                    output_path: Some(out_png.to_string_lossy().into_owned()),
                                    output_size: out_size,
                                },
                            );
                        }
                        Err(err) => {
                            failed += 1;
                            last_error = Some(err.clone());
                            let _ = app_handle.emit(
                                BGREMOVER_PROGRESS_EVENT,
                                BgProgressEvent {
                                    stage: "processing".to_string(),
                                    current: idx + 1,
                                    total: total_files,
                                    percent: (((idx + 1) * 100) / total_files) as u8,
                                    source_path: source_path_str,
                                    file_name: display_name,
                                    status: "error".to_string(),
                                    message: err,
                                    output_path: None,
                                    output_size: None,
                                },
                            );
                        }
                    }
                }
            }
            Err(err) => {
                if cancel_flag.load(Ordering::SeqCst) {
                    cancelled = true;
                } else {
                    failed = total_files;
                    last_error = Some(err.clone());
                    let _ = app_handle.emit(
                        BGREMOVER_PROGRESS_EVENT,
                        BgProgressEvent {
                            stage: "downloading".to_string(),
                            current: 0,
                            total: total_files,
                            percent: 0,
                            source_path: String::new(),
                            file_name: String::new(),
                            status: "error".to_string(),
                            message: err,
                            output_path: None,
                            output_size: None,
                        },
                    );
                }
            }
        }

        running_flag.store(false, Ordering::SeqCst);
        let _ = app_handle.emit(
            BGREMOVER_DONE_EVENT,
            BgDoneEvent {
                total: total_files,
                succeeded,
                failed,
                cancelled,
                output_dir: output_dir.to_string_lossy().into_owned(),
                total_ms: batch_start.elapsed().as_millis() as u64,
                last_error,
            },
        );
    });

    Ok(BgStartResponse {
        total_files,
        output_dir: output_dir_str,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_birefnet_and_ben2_model_specs() {
        let auto = resolve_bg_model("auto");
        assert_eq!(auto.id, "birefnet-lite");
        assert_eq!(auto.default_size, 1024);

        let ben2 = resolve_bg_model("ben2");
        assert_eq!(ben2.id, "ben2");
        assert_eq!(ben2.default_size, 1024);

        let hr = resolve_bg_model("birefnet-hr");
        assert_eq!(hr.id, "birefnet-hr");
        assert_eq!(hr.default_size, 2048);
    }

    #[test]
    fn normalizes_both_logits_and_probabilities_to_unit_range() {
        let logits = normalize_mask_probabilities(&[-8.0, 0.0, 8.0]);
        assert!(logits[0] < 0.01);
        assert!((logits[1] - 0.5).abs() < 0.05);
        assert!(logits[2] > 0.99);

        let probs = normalize_mask_probabilities(&[0.0, 0.5, 1.0]);
        assert!((probs[0] - 0.0).abs() < 1e-5);
        assert!((probs[1] - 0.5).abs() < 1e-5);
        assert!((probs[2] - 1.0).abs() < 1e-5);
    }

    #[test]
    fn separable_box_blur_preserves_constant_plane() {
        let src = vec![0.75f32; 16 * 16];
        let blurred = box_blur_plane(&src, 16, 16, 3);
        for v in blurred {
            assert!((v - 0.75).abs() < 1e-4);
        }
    }

    #[test]
    fn photocraft_carves_sharp_v_concavity_while_preserving_enclosed_white_eye() {
        // 24x24 white background (#FFFFFF) with a dark-outlined mascot containing:
        // 1) A narrow 1px-wide sharp V-concavity at x=12, y=2..10 connected to the top white border
        //    where an AI mask falsely predicted alpha=1.0!
        // 2) An enclosed white eye (#FFFFFF) at (12, 16) completely surrounded by dark outline (#111827).
        let (w, h) = (24usize, 24usize);
        let mut raw_rgb = vec![255u8; w * h * 3];
        let mut alpha_f = vec![0.0f32; w * h];

        for y in 4..20 {
            for x in 4..20 {
                let idx = y * w + x;
                alpha_f[idx] = 1.0; // Simulated AI mask fills the entire bounding block (including V-notch!)
                raw_rgb[idx * 3] = 20;
                raw_rgb[idx * 3 + 1] = 28;
                raw_rgb[idx * 3 + 2] = 45;
            }
        }

        // Carve a sharp 1px-wide V-notch of pure white background from top border y=0 down to y=10 at x=12
        for y in 0..=10 {
            let idx = y * w + 12;
            raw_rgb[idx * 3] = 255;
            raw_rgb[idx * 3 + 1] = 255;
            raw_rgb[idx * 3 + 2] = 255;
        }

        // Put an enclosed pure-white eye inside the dark body at (12, 16)
        let eye_idx = 16 * w + 12;
        raw_rgb[eye_idx * 3] = 255;
        raw_rgb[eye_idx * 3 + 1] = 255;
        raw_rgb[eye_idx * 3 + 2] = 255;

        let (detected, uniformity) =
            detect_border_background_color(&raw_rgb, w, h).expect("must detect white border");
        assert_eq!(detected, [255, 255, 255]);
        assert!(uniformity > 0.9);

        carve_solid_background_concavities(
            &raw_rgb,
            &mut alpha_f,
            w,
            h,
            detected,
            22.0,
            true,
            true,
        );

        // Deepest tip of the sharp V-concavity (12, 10) MUST be carved to 0.0 transparency!
        assert_eq!(alpha_f[10 * w + 12], 0.0);
        // Enclosed white eye (12, 16) inside the dark outline MUST remain 1.0 opaque!
        assert_eq!(alpha_f[eye_idx], 1.0);
    }

    #[test]
    fn photocraft_unmix_and_subpixel_edt_choke_behave_accurately() {
        // 50% orange (#F97316) + 50% white (#FFFFFF) blended edge pixel -> unmixes back to orange
        let mut blended = [
            (249.0 / 255.0) * 0.5 + 0.5,
            (115.0 / 255.0) * 0.5 + 0.5,
            (22.0 / 255.0) * 0.5 + 0.5,
        ];
        let a = photocraft_unmix_pixel(&mut blended, [1.0, 1.0, 1.0], 0.02, 0.98);
        assert!(a > 0.40 && a < 0.65, "unmixed alpha={a}");
        assert!(
            blended[2] < 0.20,
            "blue channel should lose white cast: {}",
            blended[2]
        );

        // Sub-pixel EDT choke of 1.0 px shrinks a 10x10 square cleanly around its perimeter
        let (w, h) = (16usize, 16usize);
        let mut mask = vec![0.0f32; w * h];
        for y in 3..13 {
            for x in 3..13 {
                mask[y * w + x] = 1.0;
            }
        }
        let contracted = smooth_and_choke_alpha_sdf(&mask, w, h, 1.0, 1.2, false);
        // Outer perimeter pixel (3, 7) is at distance 1.0 from background -> choked to < 0.05
        assert!(contracted[7 * w + 3] < 0.05);
        // Interior pixel (7, 7) remains 1.0 opaque
        assert!((contracted[7 * w + 7] - 1.0).abs() < 1e-5);
    }

    #[test]
    fn sdf_contour_smoothing_eliminates_diagonal_staircase_jaggies() {
        // Construct a 48x48 binary mask with a hard 1:3 slope staircase (`gerigi`):
        // y_step = 16 + x / 3 produces abrupt 3-pixel horizontal shelves with 1-pixel jumps.
        let (w, h) = (48usize, 48usize);
        let mut jagged = vec![0.0f32; w * h];
        for y in 0..h {
            for x in 0..w {
                let edge_y = 16 + x / 3;
                if y >= edge_y {
                    jagged[y * w + x] = 1.0;
                }
            }
        }

        let smoothed = smooth_and_choke_alpha_sdf(&jagged, w, h, 0.0, 1.8, false);

        // Along horizontal row y = 22 (crosses the 1:3 slope around x = 18..21),
        // the binary input had 0 intermediate anti-aliased pixels, whereas the smoothed SDF
        // must produce smooth fractional anti-aliasing (`0.08 < alpha < 0.92`) and monotonic rise!
        let row_slice: Vec<f32> = (12..26).map(|x| smoothed[22 * w + x]).collect();
        let fractional_count = row_slice.iter().filter(|&&a| a > 0.08 && a < 0.92).count();
        assert!(
            fractional_count >= 2,
            "expected multi-pixel sub-pixel anti-aliasing along shallow slope, got {row_slice:?}"
        );
        for pair in row_slice.windows(2) {
            assert!(
                pair[0] + 1e-4 >= pair[1],
                "expected monotonic smooth transition without sawtooth, got {row_slice:?}"
            );
        }
    }
}
