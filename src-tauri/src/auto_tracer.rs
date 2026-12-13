//! Native Rust Microstock Auto-Tracer (PNG / JPG / WEBP → Clean EPS-10)
//!
//! Hybrid Local AI + Sub-Pixel Geometric Vectorizer (Option A — 100% Free Local Execution):
//! 1. Stage 0 (`ai_enhance`): Local Vulkan GPU 2D Illustration Restoration (`realesrgan-x4plus-anime`)
//!    strips JPEG 8×8 compression blocks & AI diffusion grain into clean flats and reconstructs
//!    razor-sharp outlines & acute corners before tracing (with toroidal wrap padding for Patterns).
//! 2. Stage 1: Edge-Preserving Plus-Median Denoise + Run-Safe Median-Cut + 6-Round K-Means Palette
//!    + 6-Step Gradient-Climb `Edges` + Fringe Dissolution + `join_shades` + `CIEDE2000` Merge.
//! 3. Stage 2: Clean Exterior Background Separation (pure 4-node Layer 0 Solid BG vs foreground
//!    white highlights like eye stars & fangs) + Monotonic Sub-Pixel Grid Refinement.
//! 4. Stage 3 (`faithful_fit`): Continuous Sub-Pixel Normal Ray-Casting (`Picture::refine`),
//!    Algebraic Circle/Ellipse/Tangent-Arc Primitive Recognition (`Oval`, `fit_arc`, `touching_arc`),
//!    Dynamic-Programming Minimum-Node Curve/Line Solver (`fit_gap`), Sharp Line-Intersection
//!    Corner Recovery (`corners_of` + `sharpen_bends`), `0°/90°` Axis Leveling (`level_lines`),
//!    and Bidirectional Hausdorff Self-Verification (`stray`).
//! 5. Stage 4: Proper Y-Up Page Transform + Direct In-Memory 8-Step Microstock Vector Optimizer (`2100 pt` EPS).

use std::collections::HashMap;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use base64::Engine as _;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageFormat, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tracedraw_core::document::{Shape, ShapeKind};
use tracedraw_core::geometry::{
    Affine, BezPath, CubicBez, ParamCurve, ParamCurveDeriv, PathEl, Point, Size, Vec2,
};
use tracedraw_core::id::IdSource;
use tracedraw_core::shaping::FillRule;
use tracedraw_core::{Color, Document, Fill, ShapeId};

use crate::eps_converter::{
    ciede2000_rgb, extract_doc_node_points, optimize_vector_shapes_with_options, ColorMergePreset,
    OptimizedFileRecord, VectorOptimizeStats, VectorOptimizerMode, DEFAULT_MIN_SIZE_PT,
};
use crate::image_upscaler::{
    ai_clean_illustration_for_autotrace, ensure_autotrace_illustration_engine,
    find_installed_autotrace_illustration_engine,
};

pub const AUTOTRACE_PROGRESS_EVENT: &str = "stockstudio-autotrace-progress";
pub const AUTOTRACE_DONE_EVENT: &str = "stockstudio-autotrace-done";

const LABEL_NONE: usize = usize::MAX;
const PT_TO_MM: f64 = 25.4 / 72.0;
const CANCEL_EVERY: usize = 4096;

pub struct AutoTraceState {
    running: Arc<AtomicBool>,
    cancel_requested: Arc<AtomicBool>,
}

impl Default for AutoTraceState {
    fn default() -> Self {
        Self {
            running: Arc::new(AtomicBool::new(false)),
            cancel_requested: Arc::new(AtomicBool::new(false)),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum AutoTraceMode {
    #[default]
    LogoMascot,
    Illustration,
    LineArt,
    Pattern,
}

impl AutoTraceMode {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "illustration" | "flat-illustration" => Self::Illustration,
            "line-art" | "lineart" | "silhouette" => Self::LineArt,
            "pattern" | "seamless-pattern" => Self::Pattern,
            _ => Self::LogoMascot,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::LogoMascot => "logo-mascot",
            Self::Illustration => "illustration",
            Self::LineArt => "line-art",
            Self::Pattern => "pattern",
        }
    }

    fn optimizer_mode(self) -> VectorOptimizerMode {
        match self {
            Self::Pattern => VectorOptimizerMode::Pattern,
            Self::LogoMascot | Self::Illustration | Self::LineArt => {
                VectorOptimizerMode::LogoMascot
            }
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct ModeTraceParams {
    ai_target_dim: u32,
    direct_max_dim: u32,
    max_colors: usize,
    detail: f64,
    corner_deg: f64,
    faithful_tolerance_px: f64,
    toroidal: bool,
    underfill_holes: bool,
}

impl ModeTraceParams {
    fn for_mode(mode: AutoTraceMode) -> Self {
        match mode {
            AutoTraceMode::LogoMascot => Self {
                ai_target_dim: 1536,
                direct_max_dim: 1536,
                max_colors: 32,
                detail: 76.0,
                corner_deg: 34.0,
                faithful_tolerance_px: 0.48,
                toroidal: false,
                underfill_holes: true,
            },
            AutoTraceMode::Illustration => Self {
                ai_target_dim: 1664,
                direct_max_dim: 1792,
                max_colors: 48,
                detail: 82.0,
                corner_deg: 36.0,
                faithful_tolerance_px: 0.44,
                toroidal: false,
                underfill_holes: true,
            },
            AutoTraceMode::LineArt => Self {
                ai_target_dim: 1600,
                direct_max_dim: 1792,
                max_colors: 2,
                detail: 75.0,
                corner_deg: 33.0,
                faithful_tolerance_px: 0.46,
                toroidal: false,
                underfill_holes: true,
            },
            AutoTraceMode::Pattern => Self {
                ai_target_dim: 1536,
                direct_max_dim: 1536,
                max_colors: 32,
                detail: 78.0,
                corner_deg: 35.0,
                faithful_tolerance_px: 0.46,
                toroidal: true,
                underfill_holes: false,
            },
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct AutoTraceBatchRequest {
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub input_dir: Option<String>,
    pub output_dir: String,
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default = "default_color_merge")]
    pub color_merge: String,
    #[serde(default = "default_tracer_engine")]
    pub tracer_engine: String,
    #[serde(default)]
    pub remove_bg: bool,
    #[serde(default = "default_true")]
    pub ai_enhance: bool,
    #[serde(default = "default_true")]
    pub recursive: bool,
    #[serde(default = "default_min_size_pt")]
    pub min_size_pt: f64,
    #[serde(default = "default_true")]
    pub overwrite_existing: bool,
    #[serde(default = "default_true")]
    pub preserve_structure: bool,
    #[serde(default)]
    pub move_originals: bool,
}

fn default_tracer_engine() -> String {
    "subpixel-local".to_string()
}

fn default_mode() -> String {
    "logo-mascot".to_string()
}

fn default_color_merge() -> String {
    "smart".to_string()
}

fn default_true() -> bool {
    true
}

fn default_min_size_pt() -> f64 {
    DEFAULT_MIN_SIZE_PT
}

#[derive(Clone, Debug, Serialize)]
pub struct AutoTraceStartResponse {
    pub total_files: usize,
    pub output_dir: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct AutoTraceProgressEvent {
    pub current: usize,
    pub total: usize,
    pub source_path: String,
    pub file_name: String,
    pub output_path: Option<String>,
    pub output_size: Option<u64>,
    pub status: String,
    pub message: String,
    pub duration_ms: u64,
    pub stats: Option<VectorOptimizeStats>,
}

#[derive(Clone, Debug, Serialize)]
pub struct AutoTraceItemMeta {
    pub path: String,
    pub file_name: String,
    pub extension: String,
    pub width: u32,
    pub height: u32,
    pub file_size: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct AutoTraceScanResult {
    pub files: Vec<String>,
    pub items: Vec<AutoTraceItemMeta>,
    pub total: usize,
    pub default_output_dir: Option<String>,
}

fn inspect_auto_trace_meta(path: &Path) -> AutoTraceItemMeta {
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned());
    let extension = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let file_size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let (width, height) = image::image_dimensions(path).unwrap_or((0, 0));
    AutoTraceItemMeta {
        path: path.to_string_lossy().into_owned(),
        file_name,
        extension,
        width,
        height,
        file_size,
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct AutoTraceDoneEvent {
    pub total: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub skipped: usize,
    pub cancelled: bool,
    pub output_dir: String,
    pub total_ms: u64,
    pub shapes_after: usize,
    pub nodes_after: usize,
    pub colors_after: usize,
    pub backgrounds_solidified: usize,
    pub mode: String,
    pub color_merge: String,
    pub remove_bg: bool,
    pub ai_enhance: bool,
    pub last_error: Option<String>,
    pub files: Vec<OptimizedFileRecord>,
}

#[derive(Clone, Debug, Serialize)]
pub struct AutoTraceAuditPreview {
    pub file_name: String,
    pub before_data_url: String,
    pub before_width: u32,
    pub before_height: u32,
    pub after_svg: String,
    pub after_viewbox: [f64; 2],
    pub after_nodes: Vec<[f64; 2]>,
    /// Normalized `[x, y, w, h]` in `0..1` (SVG top-down space) locating the traced vector
    /// artboard inside the original raster frame so `Before ⇄ After` and `Wireframe on Original`
    /// align 1:1 even when `remove_bg` crops outer margins.
    pub align_box: [f64; 4],
    pub stats: VectorOptimizeStats,
}

fn is_supported_raster(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|e| e.to_str())
            .map(|ext| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "png" | "jpg" | "jpeg" | "webp"
                )
            })
            .unwrap_or(false)
}

fn collect_rasters_recursive(dir: &Path, recursive: bool, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if recursive {
                collect_rasters_recursive(&path, true, out);
            }
        } else if is_supported_raster(&path) {
            out.push(path);
        }
    }
}

fn expand_paths_to_rasters(raw_paths: &[String], recursive: bool) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for raw in raw_paths {
        let p = PathBuf::from(raw.trim());
        if p.is_dir() {
            collect_rasters_recursive(&p, recursive, &mut files);
        } else if is_supported_raster(&p) {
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

#[inline]
fn cancelled(cancel: Option<&AtomicBool>) -> bool {
    cancel.is_some_and(|c| c.load(Ordering::Relaxed))
}

#[inline]
fn distance2(a: [u8; 3], b: [u8; 3]) -> u32 {
    let dr = a[0] as i32 - b[0] as i32;
    let dg = a[1] as i32 - b[1] as i32;
    let db = a[2] as i32 - b[2] as i32;
    (dr * dr + dg * dg + db * db) as u32
}

#[inline]
fn dist2_f32(a: [f32; 3], b: [u8; 3]) -> f32 {
    (0..3).map(|c| (a[c] - b[c] as f32).powi(2)).sum()
}

#[inline]
fn luma_rgb(rgb: [u8; 3]) -> f32 {
    0.299 * rgb[0] as f32 + 0.587 * rgb[1] as f32 + 0.114 * rgb[2] as f32
}

#[inline]
fn nearest(palette: &[[u8; 3]], c: [u8; 3]) -> usize {
    let mut best = (u32::MAX, 0usize);
    for (i, &p) in palette.iter().enumerate() {
        let d = distance2(p, c);
        if d < best.0 {
            best = (d, i);
        }
    }
    best.1
}

fn par_chunks<T: Send>(out: &mut [T], chunk: usize, f: impl Fn(usize, &mut [T]) + Sync) {
    let chunk = chunk.max(1);
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get());
    if threads > 1 && out.len() > chunk {
        let workers = threads.min(out.len().div_ceil(chunk));
        let parts = std::sync::Mutex::new(out.chunks_mut(chunk).enumerate());
        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    let next = parts.lock().unwrap_or_else(|e| e.into_inner()).next();
                    let Some((i, part)) = next else {
                        return;
                    };
                    f(i * chunk, part);
                });
            }
        });
        return;
    }
    for (i, part) in out.chunks_mut(chunk).enumerate() {
        f(i * chunk, part);
    }
}

fn normalize_direct_rgba(orig: &DynamicImage, max_dim: u32) -> (RgbaImage, f64) {
    let (w, h) = orig.dimensions();
    let longest = w.max(h);
    if longest > max_dim && max_dim >= 256 {
        let scale = max_dim as f64 / longest as f64;
        let nw = ((w as f64 * scale).round() as u32).max(16);
        let nh = ((h as f64 * scale).round() as u32).max(16);
        (
            orig.resize_exact(nw, nh, FilterType::Triangle).to_rgba8(),
            1.0,
        )
    } else {
        (orig.to_rgba8(), 1.0)
    }
}

// =============================================================================
// Stage 1: Plus-Window Median Denoise, Palette Extraction & Fringe Cleaning
// =============================================================================

const FLAT_NOISE: u32 = 24;
const FLAT_SHARE: f64 = 0.30;
const UNEXPLAINED: u32 = 56;
const SNAP_REACH: u32 = 16;
const SPLIT_REACH: f64 = 40.0;
const FLAT_ART_COLORS: usize = 12;
const FLAT_ART_SHARE: f64 = 0.82;
const INTERLEAVED: f64 = 0.6;
const FRINGE_FLAT_SHARE: u32 = 8;
const EDGE_JOIN: u32 = 48;
const EDGE_REACH: usize = 4;
const EDGE_CONTRAST: u32 = 64;
const FRINGE_WIDTH: f64 = 5.0;
const SMOOTH_PASSES: usize = 2;
const SMOOTH_MAJORITY: u32 = 5;
const DOT_CONTRAST: u32 = 64;
const GLINT_CONTRAST: u32 = 160;
const GLINT_AREA: usize = 4;
const GAP_CONTRAST: u32 = 120;
const GAP_OPEN_AREA: usize = 40;
const GAP_OPEN_NEAR: u32 = 48;
const SHADE_AREA: usize = 18;
const SHADE_NEAR: u32 = 48;
const END_TRUE: u32 = 48;
const END_ALIKE: u32 = 24;
const THIN_SHARE: f64 = 0.30;
const BACKGROUND_NEAR: u32 = 56;
const BACKGROUND_STEP: u32 = 10;
const MUTUAL_RATIO: usize = 4;
const BLOTS_SHARE: usize = 20;

fn denoise_plus(img: &RgbaImage, toroidal: bool, cancel: Option<&AtomicBool>) -> Option<RgbaImage> {
    let (w, h) = (img.width(), img.height());
    let mut out = img.clone();
    if w < 3 || h < 3 {
        return Some(out);
    }
    for y in 0..h {
        if y % 32 == 0 && cancelled(cancel) {
            return None;
        }
        for x in 0..w {
            let at = |dx: i64, dy: i64| -> Rgba<u8> {
                let (px, py) = if toroidal {
                    (
                        (x as i64 + dx).rem_euclid(w as i64) as u32,
                        (y as i64 + dy).rem_euclid(h as i64) as u32,
                    )
                } else {
                    (
                        (x as i64 + dx).clamp(0, w as i64 - 1) as u32,
                        (y as i64 + dy).clamp(0, h as i64 - 1) as u32,
                    )
                };
                *img.get_pixel(px, py)
            };
            let mut p = *img.get_pixel(x, y);
            if p[3] < 128 {
                continue;
            }
            let mut window = [p; 5];
            let mut n = 1usize;
            for q in [at(-1, 0), at(1, 0), at(0, -1), at(0, 1)] {
                if q[3] >= 128 {
                    window[n] = q;
                    n += 1;
                }
            }
            for k in 0..3 {
                let mut v = [0u8; 5];
                for (slot, q) in v.iter_mut().zip(&window[..n]) {
                    *slot = q[k];
                }
                let slice = &mut v[..n];
                slice.sort_unstable();
                p[k] = slice[n / 2];
            }
            out.put_pixel(x, y, p);
        }
    }
    Some(out)
}

fn otsu_luma_threshold(colors: &[[u8; 3]], alpha: &[u8]) -> f32 {
    let mut hist = [0u64; 256];
    let mut total = 0u64;
    for (&c, &a) in colors.iter().zip(alpha.iter()) {
        if a >= 128 {
            let l = luma_rgb(c).round().clamp(0.0, 255.0) as usize;
            hist[l] += 1;
            total += 1;
        }
    }
    if total == 0 {
        return 140.0;
    }
    let mut sum_all = 0.0f64;
    for (i, &cnt) in hist.iter().enumerate() {
        sum_all += (i as f64) * (cnt as f64);
    }
    let mut w_bg = 0u64;
    let mut sum_bg = 0.0f64;
    let mut best_var = -1.0f64;
    let mut best_t = 140usize;
    for (t, &cnt) in hist.iter().enumerate() {
        w_bg += cnt;
        if w_bg == 0 {
            continue;
        }
        let w_fg = total - w_bg;
        if w_fg == 0 {
            break;
        }
        sum_bg += (t as f64) * (cnt as f64);
        let m_bg = sum_bg / (w_bg as f64);
        let m_fg = (sum_all - sum_bg) / (w_fg as f64);
        let diff = m_bg - m_fg;
        let between = (w_bg as f64) * (w_fg as f64) * diff * diff;
        if between > best_var {
            best_var = between;
            best_t = t;
        }
    }
    (best_t as f32).clamp(45.0, 225.0)
}

fn off_segment(c: [u8; 3], a: [u8; 3], b: [u8; 3]) -> Option<(f64, f64)> {
    let f = |v: [u8; 3]| [v[0] as f64, v[1] as f64, v[2] as f64];
    let (c, a, b) = (f(c), f(a), f(b));
    let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let len2 = ab.iter().map(|v| v * v).sum::<f64>();
    if len2 < 1.0 {
        return None;
    }
    let t = (ab.iter().zip(&ac).map(|(p, q)| p * q).sum::<f64>() / len2).clamp(0.0, 1.0);
    let d2 = (0..3).map(|k| (ac[k] - t * ab[k]).powi(2)).sum::<f64>();
    let slack = (0.08 * len2.sqrt()).max(12.0);
    Some((d2.sqrt(), slack))
}

fn between(c: [u8; 3], a: [u8; 3], b: [u8; 3]) -> bool {
    off_segment(c, a, b).is_some_and(|(d, slack)| d <= slack)
}

fn between_loosely(c: [u8; 3], a: [u8; 3], b: [u8; 3], loose: f64) -> bool {
    off_segment(c, a, b).is_some_and(|(d, slack)| d <= slack * loose)
}

fn within_blend(c: [u8; 3], a: [u8; 3], b: [u8; 3]) -> bool {
    let Some((_, slack)) = off_segment(c, a, b) else {
        return false;
    };
    let yc = |v: [u8; 3]| {
        let y = 0.299 * v[0] as f64 + 0.587 * v[1] as f64 + 0.114 * v[2] as f64;
        [y, v[2] as f64 - y, v[0] as f64 - y]
    };
    let (c, a, b) = (yc(c), yc(a), yc(b));
    (0..3).all(|k| c[k] >= a[k].min(b[k]) - slack && c[k] <= a[k].max(b[k]) + slack)
}

fn nearer_first(c: [u8; 3], a: [u8; 3], b: [u8; 3]) -> bool {
    let ab: [i32; 3] = std::array::from_fn(|k| b[k] as i32 - a[k] as i32);
    let ac: [i32; 3] = std::array::from_fn(|k| c[k] as i32 - a[k] as i32);
    let dot: i32 = (0..3).map(|k| ab[k] * ac[k]).sum();
    let len2: i32 = (0..3).map(|k| ab[k] * ab[k]).sum();
    2 * dot < len2
}

fn unexplained(c: [u8; 3], palette: &[[u8; 3]]) -> bool {
    let mut best = [(u32::MAX, 0usize); 2];
    for (i, &p) in palette.iter().enumerate() {
        let d = distance2(c, p);
        if d < best[0].0 {
            best[1] = best[0];
            best[0] = (d, i);
        } else if d < best[1].0 {
            best[1] = (d, i);
        }
    }
    if best[0].0 <= UNEXPLAINED * UNEXPLAINED {
        return false;
    }
    match (palette.get(best[0].1), palette.get(best[1].1)) {
        (Some(a), Some(b)) if best[1].0 != u32::MAX => !between(c, *a, *b),
        _ => true,
    }
}

fn refine_kmeans(
    pixels: &[[u8; 3]],
    mut palette: Vec<[u8; 3]>,
    cancel: Option<&AtomicBool>,
) -> Option<Vec<[u8; 3]>> {
    for _ in 0..6 {
        if cancelled(cancel) {
            return None;
        }
        let mut sums = vec![[0u64; 4]; palette.len()];
        for &p in pixels {
            let i = nearest(&palette, p);
            for k in 0..3 {
                sums[i][k] += p[k] as u64;
            }
            sums[i][3] += 1;
        }
        let mut moved = false;
        for (c, s) in palette.iter_mut().zip(&sums) {
            if s[3] == 0 {
                continue;
            }
            let m = [
                (s[0] / s[3]) as u8,
                (s[1] / s[3]) as u8,
                (s[2] / s[3]) as u8,
            ];
            moved |= m != *c;
            *c = m;
        }
        if !moved {
            break;
        }
    }
    palette.dedup();
    Some(palette)
}

fn median_cut_of(
    mut pixels: Vec<[u8; 3]>,
    n: usize,
    cancel: Option<&AtomicBool>,
) -> Option<Vec<[u8; 3]>> {
    if pixels.is_empty() {
        return Some(vec![[0, 0, 0]]);
    }
    if pixels.len() > 200_000 {
        let step = pixels.len() / 200_000 + 1;
        pixels = pixels.into_iter().step_by(step).collect();
    }
    let mut buckets: Vec<Vec<[u8; 3]>> = vec![pixels.clone()];
    while buckets.len() < n {
        if cancelled(cancel) {
            return None;
        }
        let mut best: Option<(usize, usize, i32)> = None;
        for (bi, b) in buckets.iter().enumerate() {
            if b.len() < 2 {
                continue;
            }
            for ch in 0..3 {
                let (mn, mx) = b.iter().fold((255i32, 0i32), |(mn, mx), p| {
                    (mn.min(p[ch] as i32), mx.max(p[ch] as i32))
                });
                let r = mx - mn;
                if best.map(|prev| r > prev.2).unwrap_or(true) {
                    best = Some((bi, ch, r));
                }
            }
        }
        let Some((bi, ch, r)) = best else {
            break;
        };
        if r == 0 {
            break;
        }
        let mut b = buckets.remove(bi);
        b.sort_by_key(|p| p[ch]);
        let v = b[b.len() / 2][ch];
        let mut mid = b.partition_point(|p| p[ch] < v);
        if mid == 0 {
            mid = b.partition_point(|p| p[ch] <= v);
        }
        if mid == 0 || mid >= b.len() {
            mid = b.len() / 2;
        }
        let hi = b.split_off(mid);
        buckets.push(b);
        buckets.push(hi);
    }

    let start: Vec<[u8; 3]> = buckets
        .iter()
        .filter(|b| !b.is_empty())
        .map(|b| {
            let cnt = b.len() as u64;
            let s = b.iter().fold([0u64; 3], |acc, p| {
                [
                    acc[0] + p[0] as u64,
                    acc[1] + p[1] as u64,
                    acc[2] + p[2] as u64,
                ]
            });
            [(s[0] / cnt) as u8, (s[1] / cnt) as u8, (s[2] / cnt) as u8]
        })
        .collect();
    refine_kmeans(&pixels, start, cancel)
}

fn art_palette(img: &RgbaImage, n: usize, cancel: Option<&AtomicBool>) -> Option<Vec<[u8; 3]>> {
    let (w, h) = (img.width() as usize, img.height() as usize);
    let raw = img.as_raw();
    let at = |i: usize| [raw[i * 4], raw[i * 4 + 1], raw[i * 4 + 2]];
    let opaque = |i: usize| raw[i * 4 + 3] >= 128;
    let mut flat: Vec<[u8; 3]> = Vec::new();
    let mut all_px: Vec<[u8; 3]> = Vec::new();

    for y in 0..h {
        if y % 64 == 0 && cancelled(cancel) {
            return None;
        }
        for x in 0..w {
            let i = y * w + x;
            if !opaque(i) {
                continue;
            }
            let c = at(i);
            all_px.push(c);
            if x == 0 || y == 0 || x + 1 == w || y + 1 == h {
                continue;
            }
            let inside = (y - 1..=y + 1).all(|v| {
                (x - 1..=x + 1).all(|u| {
                    let j = v * w + u;
                    opaque(j) && distance2(at(j), c) <= FLAT_NOISE * FLAT_NOISE
                })
            });
            if inside {
                flat.push(c);
            }
        }
    }

    let every = median_cut_of(all_px, n, cancel)?;
    if flat.is_empty() || (flat.len() as f64) < FLAT_SHARE * (w * h).max(1) as f64 {
        return Some(every);
    }

    let base = median_cut_of(flat.clone(), n, cancel)?;
    let extra: Vec<[u8; 3]> = every
        .into_iter()
        .filter(|c| unexplained(*c, &base))
        .take(n / 4)
        .collect();
    if extra.is_empty() {
        return Some(base);
    }
    let mut palette = median_cut_of(flat, n - extra.len(), cancel)?;
    palette.extend(extra);
    Some(palette)
}

// =============================================================================
// Stage 2: Gradient-Climb Edge Finder (`Edges`), Fringe Dissolution & Despeckle
// =============================================================================

const CLIMB: usize = 6;
const EDGE_APART: f32 = 48.0;
const RISE: i32 = 5000;
const CHANNEL_OVER: f64 = 1.5;
const HARD_SHARE: f64 = 0.70;
const FAINT: f32 = 0.75;
const FULL: f32 = 56.0;
const SOFT_FROM: f64 = 0.80;
const SOFT_FULL: f64 = 1.25;
const SHARPEN_MOST: f32 = 0.42;
const BLUR_WEIGHTS: [f32; 3] = [0.3012, 0.1238, 0.0509];

struct Edges {
    of: Vec<(u32, u32, f32)>,
}

impl Edges {
    fn none(len: usize) -> Self {
        Self {
            of: vec![(u32::MAX, u32::MAX, 0.0); len],
        }
    }

    #[inline]
    fn at(&self, i: usize) -> Option<(usize, usize, f32)> {
        let (lo, hi, t) = *self.of.get(i)?;
        (lo != u32::MAX).then_some((lo as usize, hi as usize, t))
    }

    fn find(
        colors: &[[u8; 3]],
        alpha: &[u8],
        w: usize,
        h: usize,
        cancel: Option<&AtomicBool>,
    ) -> Option<Self> {
        let n = w * h;
        let mut out = Self::none(n);
        if colors.len() != n || alpha.len() != n || w < 3 || h < 3 {
            return Some(out);
        }
        let value = |j: usize, by: usize| -> i32 {
            let c = colors[j];
            match by {
                0 => c[0] as i32 * 299 + c[1] as i32 * 587 + c[2] as i32 * 114,
                k => c[k - 1] as i32 * 1000,
            }
        };
        let around = |i: usize| {
            let (x, y) = (i % w, i / w);
            (y.saturating_sub(1)..=(y + 1).min(h - 1))
                .flat_map(move |v| {
                    (x.saturating_sub(1)..=(x + 1).min(w - 1)).map(move |u| v * w + u)
                })
                .filter(|j| alpha[*j] >= 128)
        };
        let measure = |i: usize| -> usize {
            let mut range = [0i32; 4];
            for (by, r) in range.iter_mut().enumerate() {
                let (mut lo, mut hi) = (i32::MAX, i32::MIN);
                for j in around(i) {
                    let v = value(j, by);
                    lo = lo.min(v);
                    hi = hi.max(v);
                }
                *r = hi - lo;
            }
            let best = (1..4).max_by_key(|by| range[*by]).unwrap_or(0);
            if range[best] as f64 > CHANNEL_OVER * range[0] as f64 {
                best
            } else {
                0
            }
        };
        let end = |start: usize, by: usize, up: bool| -> Option<usize> {
            let mut i = start;
            for _ in 0..=CLIMB {
                let here = value(i, by);
                let (mut best, mut next) = (here, i);
                for j in around(i) {
                    let v = value(j, by);
                    if up && v > best && v >= here + RISE || !up && v < best && v <= here - RISE {
                        best = v;
                        next = j;
                    }
                }
                if next == i {
                    return Some(i);
                }
                i = next;
            }
            None
        };
        let edge_of = |i: usize| -> Option<(u32, u32, f32)> {
            if alpha[i] < 128 {
                return None;
            }
            let by = measure(i);
            let (hi, lo) = (end(i, by, true)?, end(i, by, false)?);
            if hi == lo {
                return None;
            }
            let f = |c: [u8; 3]| [c[0] as f32, c[1] as f32, c[2] as f32];
            let (a, b, c) = (f(colors[lo]), f(colors[hi]), f(colors[i]));
            let ab: [f32; 3] = std::array::from_fn(|k| b[k] - a[k]);
            let ac: [f32; 3] = std::array::from_fn(|k| c[k] - a[k]);
            let len2: f32 = ab.iter().map(|v| v * v).sum();
            if len2 < EDGE_APART * EDGE_APART {
                return None;
            }
            let t = (ab.iter().zip(&ac).map(|(p, q)| p * q).sum::<f32>() / len2).clamp(0.0, 1.0);
            let off2: f32 = (0..3).map(|k| (ac[k] - t * ab[k]).powi(2)).sum();
            let slack = (0.12 * len2.sqrt()).max(16.0);
            if off2 > slack * slack {
                return None;
            }
            Some((lo as u32, hi as u32, t))
        };

        par_chunks(&mut out.of, w * 64, |start, part| {
            for (k, at) in part.iter_mut().enumerate() {
                if k % 4096 == 0 && cancelled(cancel) {
                    return;
                }
                if let Some(e) = edge_of(start + k) {
                    *at = e;
                }
            }
        });
        if cancelled(cancel) {
            return None;
        }
        Some(out)
    }
}

fn edge_share(lo: [u8; 3], hi: [u8; 3], pa: [u8; 3], pb: [u8; 3], t: f32) -> f32 {
    let ab: [f32; 3] = std::array::from_fn(|k| pb[k] as f32 - pa[k] as f32);
    let len2: f32 = ab.iter().map(|v| v * v).sum();
    if len2 < 1.0 {
        return t;
    }
    let place = |x: [u8; 3]| -> f32 {
        (0..3)
            .map(|k| (x[k] as f32 - pa[k] as f32) * ab[k])
            .sum::<f32>()
            / len2
    };
    let from = if dist2_f32(pa.map(|v| v as f32), lo) <= FULL * FULL {
        0.0
    } else {
        place(lo).clamp(0.0, 1.0 - FAINT)
    };
    let to = if dist2_f32(pb.map(|v| v as f32), hi) <= FULL * FULL {
        1.0
    } else {
        place(hi).clamp(FAINT, 1.0)
    };
    (from + t * (to - from)).clamp(0.0, 1.0)
}

fn settle_on_ends(
    labels: &mut [usize],
    edges: &Edges,
    colors: &[[u8; 3]],
    palette: &[[u8; 3]],
    label_of: impl Fn(usize, usize) -> usize,
) {
    for (i, l) in labels.iter_mut().enumerate() {
        if *l == LABEL_NONE {
            continue;
        }
        if let Some((lo, hi, t)) = edges.at(i) {
            let (la, lb) = (label_of(lo, hi), label_of(hi, lo));
            let t = match (palette.get(la), palette.get(lb)) {
                (Some(pa), Some(pb)) => edge_share(colors[lo], colors[hi], *pa, *pb, t),
                _ => t,
            };
            *l = if t >= 0.5 { lb } else { la };
        }
    }
}

fn shared_edges(labels: &[usize], w: usize, h: usize, n: usize) -> Vec<u32> {
    let mut shared = vec![0u32; n * n];
    if labels.len() != w * h {
        return shared;
    }
    for y in 0..h {
        for x in 0..w {
            let a = labels[y * w + x];
            for b in [
                (x + 1 < w).then(|| labels[y * w + x + 1]),
                (y + 1 < h).then(|| labels[(y + 1) * w + x]),
            ]
            .into_iter()
            .flatten()
            {
                if a != b && a < n && b < n {
                    shared[a * n + b] += 1;
                    shared[b * n + a] += 1;
                }
            }
        }
    }
    shared
}

fn flat_pixels(labels: &[usize], w: usize, h: usize) -> Vec<bool> {
    (0..w * h)
        .map(|i| {
            let (x, y) = (i % w, i / w);
            let l = labels[i];
            l != LABEL_NONE
                && x > 0
                && y > 0
                && x + 1 < w
                && y + 1 < h
                && (y - 1..=y + 1).all(|v| (x - 1..=x + 1).all(|u| labels[v * w + u] == l))
        })
        .collect()
}

fn solid_colors(labels: &[usize], w: usize, h: usize, n: usize) -> Vec<bool> {
    let mut count = vec![(0u32, 0u32); n];
    if labels.len() == w * h {
        for (l, f) in labels.iter().zip(flat_pixels(labels, w, h)) {
            if let Some(c) = count.get_mut(*l) {
                c.0 += 1;
                c.1 += f as u32;
            }
        }
    }
    count
        .iter()
        .map(|(all, f)| *all > 0 && 2 * f >= *all)
        .collect()
}

fn colors_of_their_own(
    labels: &[usize],
    flat: &[bool],
    w: usize,
    h: usize,
    n: usize,
) -> (Vec<bool>, Vec<bool>) {
    let mut count = vec![(0u32, 0u32, false); n];
    for (i, (l, f)) in labels.iter().zip(flat).enumerate() {
        let Some(c) = count.get_mut(*l) else {
            continue;
        };
        c.0 += 1;
        c.1 += *f as u32;
        if *f && !c.2 {
            let (x, y) = (i % w, i / w);
            c.2 = x > 0
                && y > 0
                && x + 1 < w
                && y + 1 < h
                && (y - 1..=y + 1).all(|v| (x - 1..=x + 1).all(|u| flat[v * w + u]));
        }
    }
    let own = count
        .iter()
        .map(|(all, f, core)| *all > 0 && (2 * f >= *all || *core))
        .collect();
    let fringe = count
        .iter()
        .map(|(all, f, _)| *all > 0 && f * FRINGE_FLAT_SHARE < *all)
        .collect();
    (own, fringe)
}

fn band_regions(labels: &[usize], real: &[bool], w: usize, h: usize) -> Vec<bool> {
    let mut band = vec![false; w * h];
    let mut seen = vec![false; w * h];
    let mut stack: Vec<usize> = Vec::new();
    let mut region: Vec<usize> = Vec::new();
    let is_real = |l: usize| real.get(l).copied().unwrap_or(true);
    for start in 0..w * h {
        if seen[start] || is_real(labels[start]) {
            continue;
        }
        seen[start] = true;
        stack.push(start);
        region.clear();
        let mut edges = 0u32;
        let mut touches: Vec<(usize, u32)> = Vec::new();
        while let Some(i) = stack.pop() {
            region.push(i);
            let (x, y) = (i % w, i / w);
            let near = [
                (x > 0).then(|| i - 1),
                (x + 1 < w).then(|| i + 1),
                (y > 0).then(|| i - w),
                (y + 1 < h).then(|| i + w),
            ];
            for j in near.into_iter().flatten() {
                let m = labels[j];
                if !is_real(m) {
                    if !seen[j] {
                        seen[j] = true;
                        stack.push(j);
                    }
                    continue;
                }
                edges += 1;
                if m == LABEL_NONE {
                    continue;
                }
                match touches.iter_mut().find(|(k, _)| *k == m) {
                    Some((_, n)) => *n += 1,
                    None => touches.push((m, 1)),
                }
            }
        }
        touches.sort_by_key(|(_, n)| std::cmp::Reverse(*n));
        if touches.len() >= 2 && 10 * touches[1].1 >= edges {
            for &i in &region {
                band[i] = true;
            }
        }
    }
    band
}

fn merge_split_colors(
    labels: &mut [usize],
    w: usize,
    h: usize,
    mut palette: Vec<[u8; 3]>,
    colors: &[[u8; 3]],
) -> Vec<[u8; 3]> {
    let n = palette.len();
    if labels.len() != colors.len() || labels.len() != w * h || n < 2 {
        return palette;
    }
    let mut count = vec![0f64; n];
    let mut sum = vec![[0f64; 3]; n];
    let mut spread = vec![0f64; n];
    for (l, c) in labels.iter().zip(colors) {
        if let (Some(k), Some(p)) = (count.get_mut(*l), palette.get(*l)) {
            *k += 1.0;
            for d in 0..3 {
                sum[*l][d] += c[d] as f64;
            }
            spread[*l] += distance2(*c, *p) as f64;
        }
    }
    for l in 0..n {
        if count[l] > 0.0 {
            spread[l] = (spread[l] / count[l]).sqrt();
        }
    }
    let mut root: Vec<usize> = (0..n).collect();
    fn find(root: &mut [usize], mut i: usize) -> usize {
        while root[i] != i {
            root[i] = root[root[i]];
            i = root[i];
        }
        i
    }
    let shared = shared_edges(labels, w, h, n);
    let mut pairs: Vec<(f64, usize, usize)> = Vec::new();
    for a in 0..n {
        for b in a + 1..n {
            if count[a] == 0.0 || count[b] == 0.0 {
                continue;
            }
            let d = (distance2(palette[a], palette[b]) as f64).sqrt();
            let mixed = shared[a * n + b] as f64 >= INTERLEAVED * count[a].min(count[b]);
            if d < SPLIT_REACH && (d < spread[a] + spread[b] || mixed) {
                pairs.push((d, a, b));
            }
        }
    }
    if pairs.is_empty() {
        return palette;
    }
    pairs.sort_by(|p, q| p.0.total_cmp(&q.0));
    let mut total: Vec<(f64, [f64; 3])> = (0..n).map(|l| (count[l], sum[l])).collect();
    let mean = |t: &(f64, [f64; 3])| -> [f64; 3] { std::array::from_fn(|d| t.1[d] / t.0) };
    let mut members: Vec<Vec<usize>> = (0..n).map(|l| vec![l]).collect();
    for (_, a, b) in pairs {
        let (ra, rb) = (find(&mut root, a), find(&mut root, b));
        if ra == rb {
            continue;
        }
        let (ma, mb) = (mean(&total[ra]), mean(&total[rb]));
        let d2: f64 = (0..3).map(|d| (ma[d] - mb[d]).powi(2)).sum();
        let near = |p: &usize, q: &usize| {
            (distance2(palette[*p], palette[*q]) as f64) < SPLIT_REACH * SPLIT_REACH
        };
        if d2 >= SPLIT_REACH * SPLIT_REACH
            || !members[ra]
                .iter()
                .all(|p| members[rb].iter().all(|q| near(p, q)))
        {
            continue;
        }
        root[rb] = ra;
        let t = total[rb];
        total[ra].0 += t.0;
        for d in 0..3 {
            total[ra].1[d] += t.1[d];
        }
        let moved = std::mem::take(&mut members[rb]);
        members[ra].extend(moved);
    }
    let mut groups: Vec<f64> = (0..n)
        .filter(|&r| root[r] == r)
        .map(|r| total[r].0)
        .collect();
    groups.sort_by(|a, b| b.total_cmp(a));
    let all: f64 = groups.iter().sum();
    let few: f64 = groups.iter().take(FLAT_ART_COLORS).sum();
    if all <= 0.0 || few < FLAT_ART_SHARE * all {
        return palette;
    }
    for (r, (k, s)) in total.iter().enumerate() {
        if *k > 0.0 && root[r] == r {
            palette[r] = std::array::from_fn(|d| (s[d] / k).round().clamp(0.0, 255.0) as u8);
        }
    }
    for l in labels.iter_mut() {
        if *l < n {
            *l = find(&mut root, *l);
        }
    }
    palette
}

fn near_reach(detail: f64) -> f64 {
    if detail >= 95.0 {
        0.0
    } else {
        10.0 + (100.0 - detail.clamp(0.0, 100.0)) * 0.5
    }
}

fn merge_near_colors(
    labels: &mut [usize],
    w: usize,
    h: usize,
    palette: Vec<[u8; 3]>,
    colors: &[[u8; 3]],
    reach: f64,
) -> Vec<[u8; 3]> {
    let n = palette.len();
    if labels.len() != colors.len() || n < 2 || reach <= 0.0 {
        return palette;
    }
    let mut total = vec![(0f64, [0f64; 3]); n];
    for (l, c) in labels.iter().zip(colors) {
        if let Some(t) = total.get_mut(*l) {
            t.0 += 1.0;
            for (sum, v) in t.1.iter_mut().zip(c) {
                *sum += *v as f64;
            }
        }
    }
    let solid = solid_colors(labels, w, h, n);
    let shared = shared_edges(labels, w, h, n);
    let mut pairs: Vec<(f64, usize, usize)> = Vec::new();
    for a in 0..n {
        for b in a + 1..n {
            let d = (distance2(palette[a], palette[b]) as f64).sqrt();
            let fewer = total[a].0.min(total[b].0);
            let mixed = fewer > 0.0 && shared[a * n + b] as f64 >= INTERLEAVED * fewer;
            if d < reach && (solid[a] != solid[b] || mixed) && fewer > 0.0 {
                pairs.push((d, a, b));
            }
        }
    }
    if pairs.is_empty() {
        return palette;
    }
    pairs.sort_by(|p, q| p.0.total_cmp(&q.0));
    let mut root: Vec<usize> = (0..n).collect();
    fn find(root: &mut [usize], mut i: usize) -> usize {
        while root[i] != i {
            root[i] = root[root[i]];
            i = root[i];
        }
        i
    }
    let mean = |t: &(f64, [f64; 3])| -> [f64; 3] { std::array::from_fn(|d| t.1[d] / t.0) };
    let mut has_solid = solid;
    let mut size = vec![1usize; n];
    for (_, a, b) in pairs {
        let (ra, rb) = (find(&mut root, a), find(&mut root, b));
        if ra == rb {
            continue;
        }
        let (ma, mb) = (mean(&total[ra]), mean(&total[rb]));
        let d2: f64 = (0..3).map(|d| (ma[d] - mb[d]).powi(2)).sum();
        let grown = size[ra] > 1 || size[rb] > 1;
        if (grown && d2 >= reach * reach) || (has_solid[ra] && has_solid[rb]) {
            continue;
        }
        size[ra] += size[rb];
        let (keep, gone) = if has_solid[ra] || (!has_solid[rb] && total[ra].0 >= total[rb].0) {
            (ra, rb)
        } else {
            (rb, ra)
        };
        has_solid[keep] |= has_solid[gone];
        root[gone] = keep;
        let t = total[gone];
        total[keep].0 += t.0;
        for d in 0..3 {
            total[keep].1[d] += t.1[d];
        }
    }
    for l in labels.iter_mut() {
        if *l < n {
            *l = find(&mut root, *l);
        }
    }
    palette
}

fn snap_to_commonest(labels: &[usize], colors: &[[u8; 3]], palette: &mut [[u8; 3]]) {
    let mut counts: Vec<HashMap<[u8; 3], u32>> = vec![HashMap::new(); palette.len()];
    for (l, c) in labels.iter().zip(colors).step_by(2) {
        if let Some(m) = counts.get_mut(*l) {
            *m.entry(*c).or_default() += 1;
        }
    }
    for (p, m) in palette.iter_mut().zip(&counts) {
        if let Some((best, _)) = m.iter().max_by_key(|(k, n)| (**n, **k)) {
            if distance2(*best, *p) <= SNAP_REACH * SNAP_REACH {
                *p = *best;
            }
        }
    }
}

fn compact_palette(labels: &mut [usize], palette: Vec<[u8; 3]>) -> Vec<[u8; 3]> {
    let mut used = vec![false; palette.len()];
    for &l in labels.iter() {
        if let Some(u) = used.get_mut(l) {
            *u = true;
        }
    }
    if used.iter().all(|&u| u) {
        return palette;
    }
    let mut to = vec![LABEL_NONE; palette.len()];
    let mut kept = Vec::new();
    for (i, c) in palette.into_iter().enumerate() {
        if used[i] {
            to[i] = kept.len();
            kept.push(c);
        }
    }
    for l in labels.iter_mut() {
        if let Some(&t) = to.get(*l) {
            *l = t;
        }
    }
    kept
}

fn settle_edges(
    labels: &mut [usize],
    w: usize,
    h: usize,
    palette: &[[u8; 3]],
    colors: &[[u8; 3]],
    cancel: Option<&AtomicBool>,
) {
    if labels.len() != w * h || colors.len() != w * h || w < 3 || h < 3 {
        return;
    }
    let flat = flat_pixels(labels, w, h);
    let (real, fringes) = colors_of_their_own(labels, &flat, w, h, palette.len());
    let banded = band_regions(labels, &real, w, h);
    let mut changes: Vec<(usize, usize)> = Vec::new();
    let mut near: Vec<usize> = Vec::new();
    for i in 0..w * h {
        if i % CANCEL_EVERY == 0 && cancelled(cancel) {
            return;
        }
        let own = labels[i];
        if own == LABEL_NONE || (flat[i] && real.get(own).copied().unwrap_or(true)) {
            continue;
        }
        let (x, y) = (i % w, i / w);
        let fringe = banded[i] && fringes.get(own).copied().unwrap_or(false);
        let reach = if fringe { 2 * EDGE_REACH } else { EDGE_REACH };
        near.clear();
        for v in y.saturating_sub(reach)..=(y + reach).min(h - 1) {
            for u in x.saturating_sub(reach)..=(x + reach).min(w - 1) {
                let j = v * w + u;
                if flat[j] && real[labels[j]] && !near.contains(&labels[j]) {
                    near.push(labels[j]);
                }
            }
        }
        if near.is_empty() || near.contains(&own) {
            continue;
        }
        let c = colors[i];
        let edge_of = |col: [u8; 3], blend: bool| -> Option<(usize, usize)> {
            let mut best: Option<(f64, usize, usize)> = None;
            for (k, &a) in near.iter().enumerate() {
                for &b in &near[k + 1..] {
                    let (Some(&pa), Some(&pb)) = (palette.get(a), palette.get(b)) else {
                        continue;
                    };
                    if let Some((d, slack)) = off_segment(col, pa, pb) {
                        let fits = if blend {
                            d <= 2.0 * slack || within_blend(col, pa, pb)
                        } else {
                            d <= slack
                        };
                        if fits && best.is_none_or(|(bd, _, _)| d < bd) {
                            best = Some((d, a, b));
                        }
                    }
                }
            }
            best.map(|(_, a, b)| (a, b))
        };
        let side = |(a, b): (usize, usize)| {
            if nearer_first(c, palette[a], palette[b]) {
                a
            } else {
                b
            }
        };
        let nearest_within = |col: [u8; 3], within: u32| -> Option<usize> {
            near.iter()
                .filter_map(|l| palette.get(*l).map(|p| (distance2(col, *p), *l)))
                .min()
                .filter(|(d, _)| *d < within * within)
                .map(|(_, l)| l)
        };
        let to = edge_of(c, false)
            .map(side)
            .or_else(|| nearest_within(c, EDGE_JOIN))
            .or_else(|| {
                let po = palette.get(own).copied().filter(|_| fringe)?;
                edge_of(po, true)
                    .map(side)
                    .or_else(|| nearest_within(po, EDGE_CONTRAST))
            });
        if let Some(to) = to {
            changes.push((i, to));
        }
    }
    for (i, to) in changes {
        labels[i] = to;
    }
}

struct Patches {
    of: Vec<u32>,
    label: Vec<usize>,
    area: Vec<u32>,
    edges: Vec<u32>,
    touches: Vec<Vec<(usize, u32, u32)>>,
}

fn label_patches(
    labels: &[usize],
    solid: &[bool],
    w: usize,
    h: usize,
    cancel: Option<&AtomicBool>,
) -> Option<Patches> {
    let mut p = Patches {
        of: vec![u32::MAX; w * h],
        label: Vec::new(),
        area: Vec::new(),
        edges: Vec::new(),
        touches: Vec::new(),
    };
    let mut stack: Vec<usize> = Vec::new();
    for start in 0..w * h {
        if start % CANCEL_EVERY == 0 && cancelled(cancel) {
            return None;
        }
        if p.of[start] != u32::MAX || labels[start] == LABEL_NONE {
            continue;
        }
        let l = labels[start];
        let id = p.label.len() as u32;
        let (mut area, mut edges) = (0u32, 0u32);
        let mut touches: Vec<(usize, u32, u32)> = Vec::new();
        p.of[start] = id;
        stack.push(start);
        while let Some(i) = stack.pop() {
            area += 1;
            let (x, y) = (i % w, i / w);
            let near = [
                (x > 0).then(|| i - 1),
                (x + 1 < w).then(|| i + 1),
                (y > 0).then(|| i - w),
                (y + 1 < h).then(|| i + w),
            ];
            for j in near.into_iter().flatten() {
                let m = labels[j];
                if m == l {
                    if p.of[j] == u32::MAX {
                        p.of[j] = id;
                        stack.push(j);
                    }
                    continue;
                }
                edges += 1;
                if m != LABEL_NONE {
                    let f = solid[j] as u32;
                    match touches.iter_mut().find(|(k, _, _)| *k == m) {
                        Some((_, n, nf)) => {
                            *n += 1;
                            *nf += f;
                        }
                        None => touches.push((m, 1, f)),
                    }
                }
            }
        }
        touches.sort_by_key(|(k, n, _)| (u32::MAX - *n, *k));
        p.label.push(l);
        p.area.push(area);
        p.edges.push(edges);
        p.touches.push(touches);
    }
    Some(p)
}

fn dissolve_fringes_of(
    labels: &mut [usize],
    w: usize,
    h: usize,
    palette: &[[u8; 3]],
    colors: &[[u8; 3]],
    width: f64,
    cancel: Option<&AtomicBool>,
) -> Option<()> {
    if labels.len() != w * h || colors.len() != w * h || w < 3 || h < 3 {
        return Some(());
    }
    let flat = flat_pixels(labels, w, h);
    let solid: Vec<bool> = (0..w * h)
        .map(|i| {
            let (x, y) = (i % w, i / w);
            let l = labels[i];
            flat[i]
                || (l != LABEL_NONE
                    && (y.saturating_sub(1)..=(y + 1).min(h - 1)).any(|v| {
                        (x.saturating_sub(1)..=(x + 1).min(w - 1))
                            .any(|u| flat[v * w + u] && labels[v * w + u] == l)
                    }))
        })
        .collect();
    let p = label_patches(labels, &solid, w, h, cancel)?;
    let mut to: Vec<Option<(usize, usize)>> = vec![None; p.label.len()];
    for (k, t) in to.iter_mut().enumerate() {
        let (area, edges) = (p.area[k] as f64, p.edges[k] as f64);
        let touch = &p.touches[k];
        if edges <= 0.0 || touch.len() < 2 || 2.0 * area / edges > width {
            continue;
        }
        let ((a, na, sa), (b, nb, sb)) = (touch[0], touch[1]);
        let (Some(&ca), Some(&cb), Some(&cl)) =
            (palette.get(a), palette.get(b), palette.get(p.label[k]))
        else {
            continue;
        };
        let explained = between_loosely(cl, ca, cb, 2.0)
            || within_blend(cl, ca, cb)
            || distance2(cl, ca) < EDGE_CONTRAST * EDGE_CONTRAST
            || distance2(cl, cb) < EDGE_CONTRAST * EDGE_CONTRAST;
        if (nb as f64) < 0.1 * edges
            || 2 * sa < na
            || 2 * sb < nb
            || distance2(ca, cb) < EDGE_CONTRAST * EDGE_CONTRAST
            || !explained
        {
            continue;
        }
        *t = Some((a, b));
    }
    if cancelled(cancel) {
        return None;
    }
    for i in 0..w * h {
        let Some((a, b)) = to.get(p.of[i] as usize).copied().flatten() else {
            continue;
        };
        labels[i] = if nearer_first(colors[i], palette[a], palette[b]) {
            a
        } else {
            b
        };
    }
    Some(())
}

/// Merges small transitional shade patches (`<= most` px) beside a larger patch of a near shade
/// (`RGB <= 48`), eliminating micro-blotches inside enlarged letters, scales, and armor plates!
fn join_shades(
    labels: &mut [usize],
    w: usize,
    h: usize,
    palette: &[[u8; 3]],
    colors: &[[u8; 3]],
    most: usize,
    cancel: Option<&AtomicBool>,
) -> Option<()> {
    if labels.len() != w * h || colors.len() != w * h || w < 3 || h < 3 || most == 0 {
        return Some(());
    }
    let solid = vec![false; w * h];
    for _ in 0..3 {
        let p = label_patches(labels, &solid, w, h, cancel)?;
        let mut sums = vec![[0u64; 3]; p.label.len()];
        for (i, c) in colors.iter().enumerate() {
            if let Some(at) = p.of.get(i).and_then(|k| sums.get_mut(*k as usize)) {
                for q in 0..3 {
                    at[q] += c[q] as u64;
                }
            }
        }
        let mean = |k: usize| -> Option<[u8; 3]> {
            let (sum, n) = (sums.get(k)?, (*p.area.get(k)? as u64).max(1));
            Some(std::array::from_fn(|q| (sum[q] / n).min(255) as u8))
        };
        let mut to: Vec<Option<u32>> = vec![None; p.label.len()];
        let mut offer = |k: u32, j: u32| {
            if k == j || k == u32::MAX || j == u32::MAX {
                return;
            }
            let (k, ju) = (k as usize, j as usize);
            if p.area[k] as usize > most || p.area[ju] <= p.area[k] {
                return;
            }
            if palette.get(p.label[k]).is_none() || palette.get(p.label[ju]).is_none() {
                return;
            }
            let (Some(a), Some(b)) = (mean(k), mean(ju)) else {
                return;
            };
            if distance2(a, b) > SHADE_NEAR * SHADE_NEAR {
                return;
            }
            if to[k].is_none_or(|t| p.area[t as usize] < p.area[ju]) {
                to[k] = Some(j);
            }
        };
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                if x + 1 < w {
                    offer(p.of[i], p.of[i + 1]);
                    offer(p.of[i + 1], p.of[i]);
                }
                if y + 1 < h {
                    offer(p.of[i], p.of[i + w]);
                    offer(p.of[i + w], p.of[i]);
                }
            }
        }
        let mut changed = false;
        for (i, l) in labels.iter_mut().enumerate() {
            if let Some(Some(j)) = to.get(p.of[i] as usize) {
                *l = p.label[*j as usize];
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    Some(())
}

fn speck_area(detail: f64) -> usize {
    if detail >= 99.5 {
        return 1;
    }
    let k = (100.0 - detail.clamp(0.0, 100.0)) / 100.0 * 10.0;
    (k * k).round().max(2.0) as usize
}

fn dot_area(detail: f64) -> usize {
    (speck_area(detail) / 4).max(2)
}

fn join_tiny_colors(labels: &mut [usize], min_area: usize, palette: &[[u8; 3]]) {
    let n = palette.len();
    let mut count = vec![0usize; n];
    for &l in labels.iter() {
        if let Some(c) = count.get_mut(l) {
            *c += 1;
        }
    }
    let tiny: Vec<usize> = (0..n)
        .filter(|&a| count[a] > 0 && count[a] < min_area)
        .collect();
    let tiny_reach = 2.0 * SPLIT_REACH;
    let mut pairs: Vec<(u32, usize, usize)> = Vec::new();
    for (k, &a) in tiny.iter().enumerate() {
        for &b in &tiny[k + 1..] {
            let d = distance2(palette[a], palette[b]);
            if d < (tiny_reach * tiny_reach) as u32 {
                pairs.push((d, a, b));
            }
        }
    }
    if pairs.is_empty() {
        return;
    }
    pairs.sort_unstable();
    let mut root: Vec<usize> = (0..n).collect();
    fn find(root: &mut [usize], mut i: usize) -> usize {
        while root[i] != i {
            root[i] = root[root[i]];
            i = root[i];
        }
        i
    }
    for (_, a, b) in pairs {
        let (ra, rb) = (find(&mut root, a), find(&mut root, b));
        if ra == rb {
            continue;
        }
        let (keep, gone) = if count[ra] >= count[rb] {
            (ra, rb)
        } else {
            (rb, ra)
        };
        root[gone] = keep;
        count[keep] += count[gone];
    }
    for l in labels.iter_mut() {
        if *l < n {
            *l = find(&mut root, *l);
        }
    }
}

fn reaches_by_corners(labels: &[usize], w: usize, h: usize, start: usize, area: usize) -> bool {
    let l = labels[start];
    let mut found = vec![start];
    let mut next = 0;
    while next < found.len() && found.len() < area {
        let i = found[next];
        next += 1;
        let (x, y) = (i % w, i / w);
        for v in y.saturating_sub(1)..=(y + 1).min(h - 1) {
            for u in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                let j = v * w + u;
                if labels[j] == l && !found.contains(&j) {
                    found.push(j);
                }
            }
        }
    }
    found.len() >= area
}

#[allow(clippy::too_many_arguments)]
fn despeckle_pass(
    labels: &mut [usize],
    w: usize,
    h: usize,
    min_area: usize,
    keep_area: usize,
    unit: usize,
    palette: &[[u8; 3]],
    cancel: Option<&AtomicBool>,
) -> bool {
    let mut changed = false;
    let mut seen = vec![false; w * h];
    let mut gathered = vec![LABEL_NONE; w * h];
    let mut patch: Vec<usize> = Vec::new();
    let mut stack: Vec<usize> = Vec::new();
    let mut counts: HashMap<usize, usize> = HashMap::new();

    for start in 0..w * h {
        if start % CANCEL_EVERY == 0 && cancelled(cancel) {
            return false;
        }
        if seen[start] || labels[start] == LABEL_NONE {
            continue;
        }
        let l = labels[start];
        patch.clear();
        counts.clear();
        stack.push(start);
        seen[start] = true;
        gathered[start] = start;
        while let Some(i) = stack.pop() {
            patch.push(i);
            let (x, y) = (i % w, i / w);
            let near = [
                (x > 0).then(|| i - 1),
                (x + 1 < w).then(|| i + 1),
                (y > 0).then(|| i - w),
                (y + 1 < h).then(|| i + w),
            ];
            for j in near.into_iter().flatten() {
                if labels[j] == l {
                    if gathered[j] != start {
                        seen[j] = true;
                        gathered[j] = start;
                        stack.push(j);
                    }
                } else if labels[j] != LABEL_NONE && patch.len() < min_area {
                    *counts.entry(labels[j]).or_default() += 1;
                }
            }
        }
        if patch.len() < min_area {
            let own = palette.get(l).copied();
            let far = |k: usize| match (own, palette.get(k)) {
                (Some(a), Some(b)) => distance2(a, *b),
                _ => u32::MAX,
            };
            let reach = (SPLIT_REACH * SPLIT_REACH) as u32;
            let near = counts
                .iter()
                .filter(|(k, _)| far(**k) < reach)
                .min_by_key(|(k, c)| (far(**k), usize::MAX - **c, **k));
            let most = || counts.iter().max_by_key(|(k, c)| (**c, usize::MAX - **k));
            let side = || {
                let own = own?;
                let mut by: Vec<(&usize, &usize)> = counts.iter().collect();
                by.sort_by_key(|(k, c)| (usize::MAX - **c, **k));
                by.iter()
                    .enumerate()
                    .flat_map(|(n, a)| by[n + 1..].iter().map(move |b| (*a, *b)))
                    .find_map(|((a, _), (b, _))| {
                        let (pa, pb) = (*palette.get(*a)?, *palette.get(*b)?);
                        (distance2(pa, pb) >= EDGE_CONTRAST * EDGE_CONTRAST && between(own, pa, pb))
                            .then_some(if nearer_first(own, pa, pb) { a } else { b })
                    })
                    .map(|k| (k, k))
            };
            let stands_out = || {
                let own = own?;
                let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0, 0);
                for &i in &patch {
                    let (x, y) = (i % w, i / w);
                    (x0, y0, x1, y1) = (x0.min(x), y0.min(y), x1.max(x), y1.max(y));
                }
                let contrast = counts
                    .keys()
                    .map(|k| palette.get(*k).map_or(0, |p| distance2(own, *p)))
                    .min()
                    .unwrap_or(0);
                let big_enough = patch.len() >= keep_area
                    || (patch.len() >= GLINT_AREA * unit
                        && contrast >= GLINT_CONTRAST * GLINT_CONTRAST);
                let gap = patch.len() >= (unit / 2).max(2)
                    && counts.len() == 1
                    && contrast >= GAP_CONTRAST * GAP_CONTRAST;
                (gap || big_enough && x1 > x0 && y1 > y0 && contrast >= DOT_CONTRAST * DOT_CONTRAST)
                    .then_some(())
            };
            if near.is_none() && side().is_none() && stands_out().is_some() {
                continue;
            }
            let line = || {
                let own = own?;
                let contrast = counts
                    .keys()
                    .map(|k| palette.get(*k).map_or(0, |p| distance2(own, *p)))
                    .min()?;
                (contrast >= DOT_CONTRAST * DOT_CONTRAST
                    && reaches_by_corners(labels, w, h, start, min_area))
                .then_some(())
            };
            if near.is_none() && side().is_none() && line().is_some() {
                continue;
            }
            let nearest_nbr = || {
                let (k, c) = counts
                    .iter()
                    .min_by_key(|(k, c)| (far(**k), usize::MAX - **c, **k))?;
                let (m, _) = most()?;
                (k != m && far(*k).saturating_mul(4) < far(*m)).then_some((k, c))
            };
            if let Some((&to, _)) = near.or_else(side).or_else(nearest_nbr).or_else(most) {
                for &i in &patch {
                    labels[i] = to;
                }
                changed = true;
            }
        }
    }
    changed
}

fn despeckle_of(
    labels: &mut [usize],
    w: usize,
    h: usize,
    min_area: usize,
    keep_area: usize,
    unit: usize,
    palette: &[[u8; 3]],
    cancel: Option<&AtomicBool>,
) {
    if min_area <= 1 || labels.len() != w * h {
        return;
    }
    join_tiny_colors(labels, min_area, palette);
    for _ in 0..4 {
        if !despeckle_pass(labels, w, h, min_area, keep_area, unit, palette, cancel)
            || cancelled(cancel)
        {
            break;
        }
    }
}

fn open_gaps(
    labels: &mut [usize],
    w: usize,
    h: usize,
    palette: &[[u8; 3]],
    most: usize,
    cancel: Option<&AtomicBool>,
) -> Option<()> {
    if labels.len() != w * h || w < 3 || h < 3 {
        return Some(());
    }
    let solid = vec![false; w * h];
    let p = label_patches(labels, &solid, w, h, cancel)?;
    let mut to: Vec<Option<usize>> = vec![None; p.label.len()];
    for k in 0..p.label.len() {
        if p.area[k] as usize > most {
            continue;
        }
        let Some(&own) = palette.get(p.label[k]) else {
            continue;
        };
        let touch = &p.touches[k];
        let Some(&(around, _, _)) = touch.first() else {
            continue;
        };
        if !palette
            .get(around)
            .is_some_and(|c| distance2(*c, own) >= GAP_CONTRAST * GAP_CONTRAST)
        {
            continue;
        }
        to[k] = touch
            .iter()
            .skip(1)
            .map(|t| t.0)
            .filter(|l| {
                palette
                    .get(*l)
                    .is_some_and(|c| distance2(*c, own) <= GAP_OPEN_NEAR * GAP_OPEN_NEAR)
            })
            .min_by_key(|l| distance2(palette[*l], own));
    }
    for (i, l) in labels.iter_mut().enumerate() {
        if let Some(Some(b)) = to.get(p.of[i] as usize) {
            *l = *b;
        }
    }
    Some(())
}

fn smooth_labels(
    labels: &mut [usize],
    w: usize,
    h: usize,
    cancel: Option<&AtomicBool>,
) -> Option<()> {
    if labels.len() != w * h || w < 3 || h < 3 {
        return Some(());
    }
    let ring: [isize; 8] = {
        let w = w as isize;
        [-w - 1, -w, -w + 1, 1, w + 1, w, w - 1, -1]
    };
    for _ in 0..SMOOTH_PASSES {
        let prev = labels.to_vec();
        let mut changed = false;
        for y in 1..h - 1 {
            if (y - 1) % 64 == 0 && cancelled(cancel) {
                return None;
            }
            for x in 1..w - 1 {
                let i = y * w + x;
                let own = prev[i];
                if own == LABEL_NONE {
                    continue;
                }
                let mut around = [LABEL_NONE; 8];
                let mut mine = 0u8;
                for (k, d) in ring.iter().enumerate() {
                    let m = prev[(i as isize + d) as usize];
                    around[k] = m;
                    if m == own {
                        mine |= 1 << k;
                    }
                }
                if ![0b0000_0111u8, 0b0001_1100, 0b0111_0000, 0b1100_0001].contains(&mine) {
                    continue;
                }
                let mut best = (0u32, LABEL_NONE);
                for m in around {
                    if m == own || m == LABEL_NONE {
                        continue;
                    }
                    let c = around.iter().filter(|o| **o == m).count() as u32;
                    if c > best.0 || (c == best.0 && m < best.1) {
                        best = (c, m);
                    }
                }
                if best.0 >= SMOOTH_MAJORITY {
                    labels[i] = best.1;
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }
    Some(())
}

fn flat_art(img: &RgbaImage) -> bool {
    let (w, h) = (img.width() as usize, img.height() as usize);
    let raw = img.as_raw();
    let at = |i: usize| [raw[i * 4], raw[i * 4 + 1], raw[i * 4 + 2]];
    let opaque = |i: usize| raw[i * 4 + 3] >= 128;
    let (mut all, mut flat) = (0usize, 0usize);
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            if !opaque(i) {
                continue;
            }
            all += 1;
            if x == 0 || y == 0 || x + 1 == w || y + 1 == h {
                continue;
            }
            let c = at(i);
            flat += (y - 1..=y + 1).all(|v| {
                (x - 1..=x + 1).all(|u| {
                    let j = v * w + u;
                    opaque(j) && distance2(at(j), c) <= FLAT_NOISE * FLAT_NOISE
                })
            }) as usize;
        }
    }
    all > 0 && flat as f64 >= FLAT_SHARE * all as f64
}

fn full_thin_colors(labels: &mut [usize], w: usize, h: usize, palette: &[[u8; 3]]) {
    let n = palette.len();
    if labels.len() != w * h || n < 3 {
        return;
    }
    let flat = flat_pixels(labels, w, h);
    let mut has_flat = vec![false; n];
    for (l, f) in labels.iter().zip(&flat) {
        if let Some(v) = has_flat.get_mut(*l) {
            *v |= *f;
        }
    }
    let shared = shared_edges(labels, w, h, n);
    let mut alias: Vec<usize> = (0..n).collect();
    for g in 0..n {
        if has_flat[g] {
            continue;
        }
        let Some((around, _)) = (0..n)
            .filter(|a| *a != g && has_flat[*a])
            .map(|a| (a, shared[g * n + a]))
            .filter(|(_, e)| *e > 0)
            .max_by_key(|(a, e)| (*e, usize::MAX - *a))
        else {
            continue;
        };
        let (pg, pa) = (palette[g], palette[around]);
        let mut best: Option<(f64, usize)> = None;
        for b in (0..n).filter(|b| *b != g && *b != around && has_flat[*b]) {
            let pb = palette[b];
            let Some((d, slack)) = off_segment(pg, pa, pb) else {
                continue;
            };
            let len2 = distance2(pa, pb) as f64;
            let t = (0..3)
                .map(|k| (pg[k] as f64 - pa[k] as f64) * (pb[k] as f64 - pa[k] as f64))
                .sum::<f64>()
                / len2.max(1.0);
            if d <= 2.0 * slack && t >= THIN_SHARE && best.is_none_or(|(bd, _)| d < bd) {
                best = Some((d, b));
            }
        }
        if let Some((_, b)) = best {
            alias[g] = b;
        }
    }
    for l in labels.iter_mut() {
        if let Some(&a) = alias.get(*l) {
            *l = a;
        }
    }
}

fn consolidate_ciede2000_labels(
    labels: &mut [usize],
    palette: Vec<[u8; 3]>,
    max_delta_e: f64,
) -> Vec<[u8; 3]> {
    let n = palette.len();
    if n < 2 || max_delta_e <= 0.0 {
        return palette;
    }
    let mut counts = vec![0usize; n];
    for &l in labels.iter() {
        if let Some(c) = counts.get_mut(l) {
            *c += 1;
        }
    }
    let mut order: Vec<usize> = (0..n).filter(|&i| counts[i] > 0).collect();
    order.sort_by(|&a, &b| counts[b].cmp(&counts[a]).then_with(|| a.cmp(&b)));

    let mut anchors: Vec<usize> = Vec::new();
    let mut remap: Vec<usize> = (0..n).collect();

    for idx in order {
        let rgb = palette[idx];
        let mut best_anc: Option<(f64, usize)> = None;
        for &anc in &anchors {
            let de = ciede2000_rgb(rgb, palette[anc]);
            if de <= max_delta_e && best_anc.map_or(true, |(prev, _)| de < prev) {
                best_anc = Some((de, anc));
            }
        }
        if let Some((_, anc)) = best_anc {
            remap[idx] = anc;
        } else {
            anchors.push(idx);
        }
    }

    for l in labels.iter_mut() {
        if let Some(&r) = remap.get(*l) {
            *l = r;
        }
    }
    compact_palette(labels, palette)
}

fn spread_background(
    labels: &mut [usize],
    w: usize,
    h: usize,
    bg: usize,
    palette: &[[u8; 3]],
    colors: &[[u8; 3]],
    edges: &Edges,
) {
    let Some(&paper) = palette.get(bg) else {
        return;
    };
    if labels.len() != w * h || colors.len() != w * h {
        return;
    }
    let mut seen = vec![false; w * h];
    let mut stack: Vec<usize> = Vec::new();
    let border = (0..w)
        .flat_map(|x| [x, (h - 1) * w + x])
        .chain((0..h).flat_map(|y| [y * w, y * w + w - 1]));
    for i in border {
        if labels[i] == bg && !seen[i] {
            seen[i] = true;
            stack.push(i);
        }
    }
    let near = |j: usize, i: usize| {
        [
            (j % w > 0).then(|| j - 1),
            (j % w + 1 < w).then(|| j + 1),
            (j >= w).then(|| j - w),
            (j + w < w * h).then(|| j + w),
        ]
        .into_iter()
        .flatten()
        .filter(move |n| *n != i)
    };
    let was = labels.to_vec();
    let mut reached: Vec<usize> = Vec::new();
    while let Some(i) = stack.pop() {
        reached.push(i);
        for j in near(i, LABEL_NONE) {
            if seen[j] || labels[j] == LABEL_NONE {
                continue;
            }
            let soft = edges.at(j).is_none()
                && distance2(colors[j], paper) <= BACKGROUND_NEAR * BACKGROUND_NEAR
                && distance2(colors[j], colors[i]) <= BACKGROUND_STEP * BACKGROUND_STEP;
            if labels[j] == bg || soft {
                seen[j] = true;
                labels[j] = bg;
                stack.push(j);
            }
        }
    }
    let mut flat = vec![false; palette.len()];
    for (i, &l) in labels.iter().enumerate() {
        if edges.at(i).is_none() {
            if let Some(f) = flat.get_mut(l) {
                *f = true;
            }
        }
    }
    let gone = |l: usize| {
        l != bg
            && flat.get(l) == Some(&false)
            && palette
                .get(l)
                .is_some_and(|c| distance2(*c, paper) <= BACKGROUND_NEAR * BACKGROUND_NEAR)
    };
    let rim = |j: usize, i: usize| {
        edges.at(j).is_some()
            && was[j] != bg
            && was[j] == was[i]
            && palette
                .get(was[j])
                .is_some_and(|c| distance2(*c, paper) <= BACKGROUND_NEAR * BACKGROUND_NEAR)
    };
    while let Some(i) = reached.pop() {
        for j in near(i, LABEL_NONE) {
            if !seen[j] && (gone(labels[j]) || rim(j, i)) {
                seen[j] = true;
                labels[j] = bg;
                reached.push(j);
            }
        }
    }
}

fn clear_border_region(labels: &mut [usize], w: usize, h: usize, bg: usize) {
    if labels.len() != w * h || w == 0 || h == 0 {
        return;
    }
    let mut stack: Vec<usize> = Vec::new();
    let push = |i: usize, labels: &mut [usize], stack: &mut Vec<usize>| {
        if labels[i] == bg {
            labels[i] = LABEL_NONE;
            stack.push(i);
        }
    };
    for x in 0..w {
        push(x, labels, &mut stack);
        push((h - 1) * w + x, labels, &mut stack);
    }
    for y in 0..h {
        push(y * w, labels, &mut stack);
        push(y * w + w - 1, labels, &mut stack);
    }
    while let Some(i) = stack.pop() {
        let (x, y) = (i % w, i / w);
        if x > 0 {
            push(i - 1, labels, &mut stack);
        }
        if x + 1 < w {
            push(i + 1, labels, &mut stack);
        }
        if y > 0 {
            push(i - w, labels, &mut stack);
        }
        if y + 1 < h {
            push(i + w, labels, &mut stack);
        }
    }
}

// =============================================================================
// Stage 3: Monotonic Sub-Pixel Grid Refinement
// =============================================================================

const FINE_PIXELS: usize = 6_000_000;

fn scale_for(w: usize, h: usize, enlarged: f64, toroidal: bool) -> usize {
    if toroidal || enlarged > 1.25 {
        return 2;
    }
    let k = ((FINE_PIXELS as f64) / ((w * h).max(1) as f64))
        .sqrt()
        .floor() as usize;
    k.clamp(2, 4)
}

fn hard_edges(labels: &[usize], edges: &Edges, w: usize, h: usize) -> bool {
    if labels.len() != w * h {
        return false;
    }
    let full = |i: usize| {
        edges
            .at(i)
            .is_none_or(|(_, _, t)| !(0.1..=0.9).contains(&t))
    };
    let (mut borders, mut hard) = (0usize, 0usize);
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            for j in [(x + 1 < w).then(|| i + 1), (y + 1 < h).then(|| i + w)]
                .into_iter()
                .flatten()
            {
                if labels[i] != labels[j] && labels[i] != LABEL_NONE && labels[j] != LABEL_NONE {
                    borders += 1;
                    hard += (full(i) && full(j)) as usize;
                }
            }
        }
    }
    borders > 0 && hard as f64 >= HARD_SHARE * borders as f64
}

fn softness(labels: &[usize], edges: &Edges, w: usize, h: usize) -> f64 {
    if labels.len() != w * h {
        return 0.0;
    }
    let (mut borders, mut mixed) = (0usize, 0usize);
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            if labels[i] == LABEL_NONE {
                continue;
            }
            if edges
                .at(i)
                .is_some_and(|(_, _, t)| (0.1..=0.9).contains(&t))
            {
                mixed += 1;
            }
            for j in [(x + 1 < w).then(|| i + 1), (y + 1 < h).then(|| i + w)]
                .into_iter()
                .flatten()
            {
                borders += (labels[i] != labels[j] && labels[j] != LABEL_NONE) as usize;
            }
        }
    }
    mixed as f64 / borders.max(1) as f64
}

fn soft_share(soft: f64) -> f64 {
    ((soft - SOFT_FROM) / (SOFT_FULL - SOFT_FROM)).clamp(0.0, 1.0)
}

fn stand_ins(
    labels: &[usize],
    colors: &[[u8; 3]],
    edges: &Edges,
    palette: &[[u8; 3]],
    w: usize,
    h: usize,
) -> Vec<[f32; 3]> {
    let own = |i: usize| -> [f32; 3] { std::array::from_fn(|c| colors[i][c] as f32) };
    let mut out: Vec<[f32; 3]> = (0..w * h).map(own).collect();
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            let l = labels[i];
            let around = (y.saturating_sub(1)..=(y + 1).min(h - 1))
                .flat_map(|v| (x.saturating_sub(1)..=(x + 1).min(w - 1)).map(move |u| v * w + u));
            if l == LABEL_NONE {
                let (mut sum, mut n) = ([0f32; 3], 0f32);
                for j in around {
                    if labels[j] != LABEL_NONE {
                        for c in 0..3 {
                            sum[c] += colors[j][c] as f32;
                        }
                        n += 1.0;
                    }
                }
                if n > 0.0 {
                    out[i] = sum.map(|v| v / n);
                }
                continue;
            }
            let Some(&mine) = palette.get(l) else {
                continue;
            };
            let full: [f32; 3] = std::array::from_fn(|c| mine[c] as f32);
            if let Some((lo, hi, t)) = edges.at(i) {
                let (la, lb) = (labels[lo], labels[hi]);
                if la != lb && (l == la || l == lb) {
                    if let (Some(pa), Some(pb)) = (palette.get(la), palette.get(lb)) {
                        let t = edge_share(colors[lo], colors[hi], *pa, *pb, t);
                        let t = if l == lb { t.max(0.52) } else { t.min(0.48) };
                        out[i] =
                            std::array::from_fn(|c| pa[c] as f32 * (1.0 - t) + pb[c] as f32 * t);
                        continue;
                    }
                }
            }
            let c = own(i);
            let mut best = (dist2_f32(c, mine), l);
            for j in around {
                let m = labels[j];
                if m == l || m == LABEL_NONE {
                    continue;
                }
                if let Some(p) = palette.get(m) {
                    let d = dist2_f32(c, *p);
                    if d < best.0 {
                        best = (d, m);
                    }
                }
            }
            if best.1 == l {
                continue;
            }
            let other = palette[best.1];
            out[i] = std::array::from_fn(|c| 0.6 * full[c] + 0.4 * other[c] as f32);
        }
    }
    out
}

fn sharpen_gentle(stand: &mut [[f32; 3]], w: usize, h: usize, amount: f32) {
    if amount <= 0.0 || stand.len() != w * h || w < 3 || h < 3 {
        return;
    }
    let src = stand.to_vec();
    for y in 0..h {
        for x in 0..w {
            let mut blur = [0f32; 3];
            for dy in -1i32..=1 {
                for dx in -1i32..=1 {
                    let u = (x as i32 + dx).clamp(0, w as i32 - 1) as usize;
                    let v = (y as i32 + dy).clamp(0, h as i32 - 1) as usize;
                    let weight = BLUR_WEIGHTS[(dx.abs() + dy.abs()) as usize];
                    for (b, c) in blur.iter_mut().zip(src[v * w + u]) {
                        *b += weight * c;
                    }
                }
            }
            let i = y * w + x;
            for k in 0..3 {
                stand[i][k] = (src[i][k] + amount * (src[i][k] - blur[k])).clamp(0.0, 255.0);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn finer_labels_monotonic(
    labels: &[usize],
    colors: &[[u8; 3]],
    alpha: &[u8],
    edges: &Edges,
    palette: &[[u8; 3]],
    w: usize,
    h: usize,
    k: usize,
    soft: f64,
    toroidal: bool,
    cancel: Option<&AtomicBool>,
) -> Option<Vec<usize>> {
    if k <= 1 || labels.len() != w * h || colors.len() != w * h || alpha.len() != w * h {
        return Some(labels.to_vec());
    }
    let mut stand = stand_ins(labels, colors, edges, palette, w, h);
    sharpen_gentle(&mut stand, w, h, soft as f32 * SHARPEN_MOST);

    let (fw, fh) = (w * k, h * k);
    let mut out = vec![LABEL_NONE; fw * fh];
    let place = |q: usize, n: usize| -> (usize, usize, f32) {
        let u = (q as f32 + 0.5) / k as f32 - 0.5;
        if toroidal {
            let f = u.floor();
            let a = (f as isize).rem_euclid(n as isize) as usize;
            let b = ((f as isize) + 1).rem_euclid(n as isize) as usize;
            let t = u - f;
            (a, b, t * t * (3.0 - 2.0 * t))
        } else {
            let clamped = u.clamp(0.0, (n - 1) as f32);
            let f = clamped.floor();
            let a = (f as usize).min(n - 1);
            let b = (a + 1).min(n - 1);
            let t = clamped - f;
            (a, b, t * t * (3.0 - 2.0 * t))
        }
    };

    let cols: Vec<(usize, usize, f32)> = (0..fw).map(|q| place(q, w)).collect();
    for fy in 0..fh {
        if fy % 64 == 0 && cancelled(cancel) {
            return None;
        }
        let (y0, y1, sy) = place(fy, h);
        for (fx, &(x0, x1, sx)) in cols.iter().enumerate() {
            let i00 = y0 * w + x0;
            let i10 = y0 * w + x1;
            let i01 = y1 * w + x0;
            let i11 = y1 * w + x1;
            let cell = [labels[i00], labels[i10], labels[i01], labels[i11]];
            let o = fy * fw + fx;
            if cell[0] == cell[1] && cell[0] == cell[2] && cell[0] == cell[3] {
                out[o] = cell[0];
                continue;
            }
            if cell.contains(&LABEL_NONE) {
                let top = alpha[i00] as f32 * (1.0 - sx) + alpha[i10] as f32 * sx;
                let bot = alpha[i01] as f32 * (1.0 - sx) + alpha[i11] as f32 * sx;
                if top * (1.0 - sy) + bot * sy < 128.0 {
                    continue;
                }
            }
            let mut c = [0f32; 3];
            for ch in 0..3 {
                let top = stand[i00][ch] * (1.0 - sx) + stand[i10][ch] * sx;
                let bot = stand[i01][ch] * (1.0 - sx) + stand[i11][ch] * sx;
                c[ch] = top * (1.0 - sy) + bot * sy;
            }
            let mut best = (f32::MAX, LABEL_NONE);
            for l in cell {
                if let Some(p) = palette.get(l) {
                    let d = dist2_f32(c, *p);
                    if d < best.0 || (d == best.0 && l < best.1) {
                        best = (d, l);
                    }
                }
            }
            out[o] = best.1;
        }
    }
    Some(out)
}

// =============================================================================
// Stage 4 (`faithful_fit`): Continuous Sub-Pixel Normal Ray-Casting + Circle/Oval
// & Tangent-Arc Primitives + Dynamic Programming Minimum-Node Curve/Line Solver
// =============================================================================

mod faithful_fit {
    use super::{BezPath, CubicBez, ParamCurve, ParamCurveDeriv, PathEl, Point, Vec2};
    use std::collections::HashMap;

    #[derive(Debug, Clone, Copy)]
    pub(crate) struct Faithful {
        pub k: f64,
        pub tolerance: f64,
        pub corner: f64,
        pub scale: f64,
    }

    #[derive(Clone, Copy)]
    pub(crate) struct Picture<'a> {
        pub colors: &'a [[u8; 3]],
        pub w: usize,
        pub h: usize,
        pub a: Option<[f32; 3]>,
        pub b: Option<[f32; 3]>,
        pub a_less: Option<bool>,
    }

    impl Picture<'_> {
        fn at(&self, p: Point) -> [f32; 3] {
            let (x, y) = (
                (p.x - 0.5).clamp(0.0, (self.w - 1) as f64),
                (p.y - 0.5).clamp(0.0, (self.h - 1) as f64),
            );
            let (x0, y0) = (x.floor() as usize, y.floor() as usize);
            let (x1, y1) = ((x0 + 1).min(self.w - 1), (y0 + 1).min(self.h - 1));
            let (tx, ty) = ((x - x0 as f64) as f32, (y - y0 as f64) as f32);
            let c = |x: usize, y: usize| self.colors[y * self.w + x];
            std::array::from_fn(|k| {
                let top = c(x0, y0)[k] as f32 * (1.0 - tx) + c(x1, y0)[k] as f32 * tx;
                let bottom = c(x0, y1)[k] as f32 * (1.0 - tx) + c(x1, y1)[k] as f32 * tx;
                top * (1.0 - ty) + bottom * ty
            })
        }
    }

    const EDGE_REACH: f64 = 1.5;
    const EDGE_STEP: f64 = 0.25;
    const EDGE_INTO: f64 = 3.0;
    const EDGE_SIDE: f32 = 0.30;
    const EDGE_FOUND: f64 = 0.78;
    const EDGE_CONTRAST: f32 = 40.0;

    const ARC_SLACK: f64 = 1.32;
    const ARC_LEAST: f64 = 0.90;
    const ARC_LEAST_OVAL: f64 = 2.00;
    const ARC_JOIN: f64 = 0.20;
    const ARC_PART: f64 = 1.95;
    const ARC_END: f64 = 2.00;
    const OVAL_FLAT: f64 = 0.30;
    const OVAL_ROUND: f64 = 0.03;
    const OVAL_NEAR: f64 = 0.50;

    const TURN_NEAR: f64 = 1.65;
    const TURN_FAR: f64 = 3.30;
    const TURN_MOST: f64 = 1.55;
    const TURN_LEAST: f64 = 0.68;
    const ROUND_MOST: f64 = 2.15;
    const STANDS_OUT: f64 = 2.15;
    const SHARP_MOST: f64 = 1.65;
    const END_MOST: f64 = 1.60;
    const END_SIDES: f64 = 2.60;
    const END_SQUARE: f64 = 0.80;
    const END_LEVEL: f64 = 0.45;
    const BEND_MOST: f64 = 10.5;
    const SIDE_STRAIGHT: f64 = 0.24;
    const AXIS_OFF: f64 = 0.30;
    const AXIS_TURN: f64 = 0.035;
    const LEVEL_LEAST: f64 = 2.5;
    const LEVEL_TURN: f64 = 0.09;
    const LEVEL_MOVE: f64 = 0.80;
    const CURVE_LENGTH: f64 = 1e-4;
    const CUBIC_TURN: f64 = 1.95;
    const JOIN_TURN: f64 = 0.11;
    const LINE_SLACK: f64 = 1.65;
    const CHECK_SLACK: f64 = 0.35;
    const CAP_WIDE: f64 = 2.0;
    const CAP_TURN: f64 = 2.6;
    const CAP_LONG: f64 = 2.4;
    const CAP_FLANK: f64 = 0.3;
    const CAP_BACK: f64 = 0.1;
    const RUN_LEAST: f64 = 14.0;
    const RUN_OFF: f64 = 0.32;
    const RUN_OFF_SHORT: f64 = 0.22;
    const RUN_PAST_SHORT: (f64, f64) = (1.0, 4.5);
    const RUN_TURN: f64 = 0.25;
    const RUN_PAST: (f64, f64) = (2.0, 8.0);
    const RUN_SHORT: f64 = 6.0;
    const RUN_TURN_SHORT: f64 = 0.60;
    const STRICTER: [f64; 3] = [1.0, 0.60, 0.35];

    #[inline]
    fn unit(v: Vec2) -> Vec2 {
        let l = v.hypot();
        if l > 1e-12 && l.is_finite() {
            v / l
        } else {
            Vec2::ZERO
        }
    }

    #[inline]
    fn angle(a: Vec2, b: Vec2) -> f64 {
        a.cross(b).atan2(a.dot(b))
    }

    fn smooth(pts: &[Point], passes: usize, closed: bool) -> Vec<Point> {
        let n = pts.len();
        let mut cur = pts.to_vec();
        if n < 3 {
            return cur;
        }
        let mut prev = cur.clone();
        for _ in 0..passes {
            std::mem::swap(&mut cur, &mut prev);
            for i in 0..n {
                let (a, c) = if closed {
                    (prev[(i + n - 1) % n], prev[(i + 1) % n])
                } else if i == 0 || i == n - 1 {
                    cur[i] = prev[i];
                    continue;
                } else {
                    (prev[i - 1], prev[i + 1])
                };
                cur[i] = Point::new(
                    (a.x + 2.0 * prev[i].x + c.x) * 0.25,
                    (a.y + 2.0 * prev[i].y + c.y) * 0.25,
                );
            }
        }
        cur
    }

    /// Continuous Sub-Pixel Normal Ray-Casting: moves every border midpoint perpendicular across
    /// the continuous RGB field to the exact `0.5` color share between both sides!
    fn refine(mids: &[Point], closed: bool, pic: &Picture, k: f64) -> Vec<Point> {
        let n = mids.len();
        if n < 6 || pic.w < 2 || pic.h < 2 || pic.colors.len() != pic.w * pic.h {
            return mids.to_vec();
        }
        let light = smooth(mids, 2, closed);
        let across: Vec<Vec2> = (0..n)
            .map(|i| {
                let (a, b) = if closed {
                    (light[(i + n - 2) % n], light[(i + 2) % n])
                } else {
                    (light[i.saturating_sub(2)], light[(i + 2).min(n - 1)])
                };
                let t = unit(b - a);
                Vec2::new(t.y, -t.x)
            })
            .collect();
        let place = |i: usize, off: f64| Point::new(mids[i].x / k, mids[i].y / k) + across[i] * off;
        let side = |given: Option<[f32; 3]>, way: f64| -> [f32; 3] {
            given.unwrap_or_else(|| {
                let step = (n / 64).max(1);
                let mut seen: Vec<[f32; 3]> = (0..n)
                    .step_by(step)
                    .map(|i| pic.at(place(i, way * EDGE_INTO)))
                    .collect();
                std::array::from_fn(|c| {
                    seen.sort_by(|x, y| x[c].total_cmp(&y[c]));
                    seen[seen.len() / 2][c]
                })
            })
        };
        let (ca, cb) = (side(pic.a, -1.0), side(pic.b, 1.0));
        let ab: [f32; 3] = std::array::from_fn(|c| cb[c] - ca[c]);
        let len2: f32 = ab.iter().map(|v| v * v).sum();
        if len2 < EDGE_CONTRAST * EDGE_CONTRAST {
            return mids.to_vec();
        }
        let share = |p: Point| -> f32 {
            let c = pic.at(p);
            ((0..3).map(|q| (c[q] - ca[q]) * ab[q]).sum::<f32>() / len2).clamp(0.0, 1.0)
        };
        let steps = (2.0 * EDGE_REACH / EDGE_STEP).round() as usize;
        let mut found = 0usize;
        let mut off: Vec<f64> = (0..n)
            .map(|i| {
                let mut best: Option<f64> = None;
                let mut before = share(place(i, -EDGE_REACH));
                if before > EDGE_SIDE || share(place(i, EDGE_REACH)) < 1.0 - EDGE_SIDE {
                    return 0.0;
                }
                for j in 1..=steps {
                    let o = -EDGE_REACH + j as f64 * EDGE_STEP;
                    let here = share(place(i, o));
                    if before < 0.5 && here >= 0.5 {
                        let cut =
                            o - EDGE_STEP + EDGE_STEP * ((0.5 - before) / (here - before)) as f64;
                        if best.is_none_or(|b| cut.abs() < b.abs()) {
                            best = Some(cut);
                        }
                    }
                    before = here;
                }
                found += usize::from(best.is_some());
                best.unwrap_or(0.0)
            })
            .collect();
        if (found as f64) < EDGE_FOUND * n as f64 {
            return mids.to_vec();
        }
        let raw = off.clone();
        for i in 0..n {
            let (a, b) = if closed {
                (raw[(i + n - 1) % n], raw[(i + 1) % n])
            } else if i == 0 || i == n - 1 {
                continue;
            } else {
                (raw[i - 1], raw[i + 1])
            };
            let mut three = [a, raw[i], b];
            three.sort_by(|x, y| x.total_cmp(y));
            off[i] = three[1];
        }
        (0..n)
            .map(|i| {
                let ease = if closed {
                    1.0
                } else {
                    (i.min(n - 1 - i) as f64 / (2.0 * k).max(1.0)).min(1.0)
                };
                mids[i] + across[i] * (off[i] * ease * k)
            })
            .collect()
    }

    struct Line<'a> {
        p: &'a [Point],
        closed: bool,
        total: f64,
    }

    impl Line<'_> {
        fn n(&self) -> usize {
            self.p.len()
        }

        fn next(&self, i: usize, forwards: bool) -> Option<usize> {
            let n = self.n();
            if self.closed {
                Some(if forwards {
                    (i + 1) % n
                } else {
                    (i + n - 1) % n
                })
            } else if forwards {
                (i + 1 < n).then_some(i + 1)
            } else {
                i.checked_sub(1)
            }
        }

        fn along(&self, i: usize, d: f64, forwards: bool) -> Option<(usize, usize)> {
            let (mut at, mut gone, mut count) = (i, 0.0, 0usize);
            while gone < d {
                let j = self.next(at, forwards)?;
                gone += (self.p[j] - self.p[at]).hypot();
                at = j;
                count += 1;
                if count >= self.n() {
                    return None;
                }
            }
            Some((at, count))
        }

        fn turn(&self, i: usize, d: f64) -> Option<f64> {
            let (a, _) = self.along(i, d, false)?;
            let (b, _) = self.along(i, d, true)?;
            Some(angle(self.p[i] - self.p[a], self.p[b] - self.p[i]))
        }
    }

    fn line_through(pts: &[Point]) -> Option<(Point, Vec2, f64)> {
        let n = pts.len();
        if n < 2 {
            return None;
        }
        let count = n as f64;
        let (mut cx, mut cy) = (0.0, 0.0);
        for q in pts {
            cx += q.x;
            cy += q.y;
        }
        let c = Point::new(cx / count, cy / count);
        let (mut xx, mut xy, mut yy) = (0.0, 0.0, 0.0);
        for q in pts {
            let d = *q - c;
            xx += d.x * d.x;
            xy += d.x * d.y;
            yy += d.y * d.y;
        }
        let chord = pts[n - 1] - pts[0];
        let mut dir = if n >= 3 {
            let a = 0.5 * (2.0 * xy).atan2(xx - yy);
            Vec2::new(a.cos(), a.sin())
        } else {
            unit(chord)
        };
        if dir == Vec2::ZERO {
            return None;
        }
        if dir.dot(chord) < 0.0 {
            dir = -dir;
        }
        let off = pts
            .iter()
            .map(|q| (*q - c).cross(dir).abs())
            .fold(0.0, f64::max);
        Some((c, dir, off))
    }

    fn crossing(a: (Point, Vec2), b: (Point, Vec2)) -> Option<Point> {
        let det = a.1.cross(b.1);
        if det.abs() < 0.15 {
            return None;
        }
        let s = (b.0 - a.0).cross(b.1) / det;
        let x = a.0 + a.1 * s;
        (x.x.is_finite() && x.y.is_finite()).then_some(x)
    }

    #[derive(Clone, Copy)]
    struct Side {
        line: (Point, Vec2),
        trim: usize,
        len: f64,
    }

    fn side_of(l: &Line, c: usize, forwards: bool, most: usize, f: &Faithful) -> Option<Side> {
        let (first, trim) = l.along(c, TURN_NEAR * f.k, forwards)?;
        if trim >= most {
            return None;
        }
        let mut pts = vec![l.p[first]];
        let mut at = first;
        let room = (most - trim).min((40.0 * f.k) as usize);
        let mut lens = vec![0.0];
        for _ in 0..room {
            let Some(j) = l.next(at, forwards) else {
                break;
            };
            let d = (l.p[j] - l.p[at]).hypot();
            pts.push(l.p[j]);
            lens.push(lens[lens.len() - 1] + d);
            at = j;
        }
        let upto = |d: f64| lens.iter().position(|v| *v >= d).unwrap_or(lens.len() - 1);
        let mut span = TURN_FAR * f.k;
        let mut best: Option<(Point, Vec2, f64)> = None;
        loop {
            let m = upto(span);
            if m < 2 {
                break;
            }
            let Some(found) = line_through(&pts[..=m]) else {
                break;
            };
            if found.2 > SIDE_STRAIGHT * f.k {
                break;
            }
            best = Some((found.0, found.1, lens[m]));
            if m + 1 >= pts.len() {
                break;
            }
            span *= 1.6;
        }
        let side = match best {
            Some((point, dir, len)) => {
                let near = |off: f64| off.abs() * len <= AXIS_OFF * f.k || off.abs() <= AXIS_TURN;
                let dir = if near(dir.y) && dir.x.abs() > 0.9 {
                    Vec2::new(dir.x.signum(), 0.0)
                } else if near(dir.x) && dir.y.abs() > 0.9 {
                    Vec2::new(0.0, dir.y.signum())
                } else {
                    dir
                };
                Side {
                    line: (point, dir),
                    trim,
                    len,
                }
            }
            None => {
                let m = upto(TURN_NEAR * f.k).max(1).min(pts.len() - 1);
                let dir = unit(pts[m] - pts[0]);
                if dir == Vec2::ZERO {
                    return None;
                }
                Side {
                    line: (pts[0], dir),
                    trim,
                    len: TURN_NEAR * f.k,
                }
            }
        };
        Some(if forwards {
            side
        } else {
            Side {
                line: (side.line.0, -side.line.1),
                ..side
            }
        })
    }

    #[derive(Clone, Copy)]
    struct Stop {
        at: usize,
        node: Point,
        back: usize,
        fwd: usize,
        arrive: Vec2,
        leave: Vec2,
        sharp: bool,
    }

    fn corners_of(l: &Line, f: &Faithful, round_most: f64) -> Vec<Stop> {
        let n = l.n();
        let mut out: Vec<Stop> = Vec::new();
        let reach = if l.closed { l.total / 8.0 } else { f64::MAX };
        let far = (TURN_FAR * f.k).min(reach);
        let near = far * TURN_NEAR / TURN_FAR;
        if n < 8 || far < 1.5 {
            return out;
        }
        let turns: Vec<f64> = (0..n).map(|i| l.turn(i, near).unwrap_or(0.0)).collect();
        let mut found: Vec<usize> = Vec::new();
        for i in 0..n {
            let t = turns[i].abs();
            if t < f.corner {
                continue;
            }
            let mut top = true;
            for forwards in [false, true] {
                let (mut at, mut gone) = (i, 0.0);
                while gone < near && top {
                    let Some(j) = l.next(at, forwards) else {
                        break;
                    };
                    gone += (l.p[j] - l.p[at]).hypot();
                    at = j;
                    let other = turns[j].abs();
                    if other > t || (other == t && j < i) {
                        top = false;
                    }
                }
            }
            if !top {
                continue;
            }
            let Some(wide) = l.turn(i, far) else {
                continue;
            };
            if wide * turns[i] <= 0.0 {
                continue;
            }
            let ratio = wide.abs() / t;
            if !(TURN_LEAST..=TURN_MOST).contains(&ratio) {
                continue;
            }
            found.push(i);
        }
        let count = found.len();
        for (q, &c) in found.iter().enumerate() {
            let gap = |a: usize, b: usize| {
                if l.closed {
                    (b + n - a) % n
                } else {
                    b.saturating_sub(a)
                }
            };
            let before = if count > 1 || !l.closed {
                if q == 0 && !l.closed {
                    c
                } else {
                    gap(found[(q + count - 1) % count], c)
                }
            } else {
                n
            };
            let after = if count > 1 || !l.closed {
                if q + 1 == count && !l.closed {
                    n - 1 - c
                } else {
                    gap(c, found[(q + 1) % count])
                }
            } else {
                n
            };
            let before = if before == 0 { n } else { before };
            let after = if after == 0 { n } else { after };
            let apex = l.p[c];
            let plain = |arrive: Vec2, leave: Vec2| Stop {
                at: c,
                node: apex,
                back: 0,
                fwd: 0,
                arrive,
                leave,
                sharp: false,
            };
            let short = |forwards: bool| -> Vec2 {
                match l.along(c, near, forwards) {
                    Some((j, _)) if forwards => unit(l.p[j] - apex),
                    Some((j, _)) => unit(apex - l.p[j]),
                    None => Vec2::ZERO,
                }
            };
            let (sa, sb) = (
                side_of(l, c, false, before / 2 + 1, f),
                side_of(l, c, true, after / 2 + 1, f),
            );
            let stop = match (sa, sb) {
                (Some(a), Some(b)) if round_most > 0.0 => {
                    let total = angle(a.line.1, b.line.1).abs();
                    if total * (TURN_NEAR * f.k + a.len.min(b.len)) < STANDS_OUT * f.k {
                        continue;
                    }
                    let half = (total / 2.0).cos().max(0.2);
                    let most =
                        (round_most * f.k * (1.0 / half - 1.0) + 0.30 * f.k).min(SHARP_MOST * f.k);
                    let first_after = l.along(c, near, true).map(|x| l.p[x.0]);
                    let last_before = l.along(c, near, false).map(|x| l.p[x.0]);
                    let x = crossing(a.line, b.line).filter(|x| {
                        (*x - apex).hypot() <= most
                            && first_after.is_some_and(|q| (q - *x).dot(b.line.1) > 0.0)
                            && last_before.is_some_and(|q| (*x - q).dot(a.line.1) > 0.0)
                    });
                    match x {
                        Some(x) => Stop {
                            at: c,
                            node: x,
                            back: a.trim,
                            fwd: b.trim,
                            arrive: a.line.1,
                            leave: b.line.1,
                            sharp: true,
                        },
                        None => continue,
                    }
                }
                (Some(_), Some(_)) => continue,
                _ => plain(short(false), short(true)),
            };
            if stop.arrive == Vec2::ZERO || stop.leave == Vec2::ZERO {
                continue;
            }
            out.push(stop);
        }
        out
    }

    fn cubic_through(pts: &[Point], t1: Vec2, t2: Vec2) -> (CubicBez, f64) {
        let n = pts.len();
        let (p0, p3) = (pts[0], pts[n - 1]);
        let dist = (p3 - p0).hypot();
        let third = CubicBez::new(p0, p0 + t1 * (dist / 3.0), p3 + t2 * (dist / 3.0), p3);
        if n <= 2 {
            return (third, 0.0);
        }
        let mut u = vec![0.0; n];
        for i in 1..n {
            u[i] = u[i - 1] + (pts[i] - pts[i - 1]).hypot();
        }
        let total = u[n - 1];
        if total < 1e-12 {
            return (third, 0.0);
        }
        for v in u.iter_mut() {
            *v /= total;
        }
        let generate = |u_param: &[f64]| -> CubicBez {
            let (mut c00, mut c01, mut c11, mut x0, mut x1) = (0.0, 0.0, 0.0, 0.0, 0.0);
            for (p, &t) in pts.iter().zip(u_param) {
                let mt = 1.0 - t;
                let b0 = mt * mt * mt;
                let b1 = 3.0 * t * mt * mt;
                let b2 = 3.0 * t * t * mt;
                let b3 = t * t * t;
                let a1 = t1 * b1;
                let a2 = t2 * b2;
                c00 += a1.dot(a1);
                c01 += a1.dot(a2);
                c11 += a2.dot(a2);
                let tmp = p.to_vec2() - (p0.to_vec2() * (b0 + b1) + p3.to_vec2() * (b2 + b3));
                x0 += a1.dot(tmp);
                x1 += a2.dot(tmp);
            }
            let det = c00 * c11 - c01 * c01;
            let (mut l1, mut l2) = if det.abs() > 1e-12 {
                ((x0 * c11 - x1 * c01) / det, (c00 * x1 - c01 * x0) / det)
            } else {
                (0.0, 0.0)
            };
            let eps = 1e-3 * dist;
            if !(l1.is_finite() && l2.is_finite())
                || l1 < eps
                || l2 < eps
                || l1.max(l2) > 1.35 * total
            {
                l1 = dist / 3.0;
                l2 = dist / 3.0;
            }
            CubicBez::new(p0, p0 + t1 * l1, p3 + t2 * l2, p3)
        };
        let worst = |c: &CubicBez, u_param: &[f64]| -> f64 {
            (1..n - 1)
                .map(|i| (c.eval(u_param[i]) - pts[i]).hypot2())
                .fold(0.0, f64::max)
                .sqrt()
        };
        let mut curve = generate(&u);
        let mut err = worst(&curve, &u);
        for _ in 0..4 {
            if err < 1e-3 {
                break;
            }
            let d1 = curve.deriv();
            let d2 = d1.deriv();
            for i in 1..n - 1 {
                let t = u[i];
                let diff = curve.eval(t) - pts[i];
                let q1 = d1.eval(t).to_vec2();
                let q2 = d2.eval(t).to_vec2();
                let den = q1.dot(q1) + diff.dot(q2);
                if den.abs() > 1e-12 {
                    u[i] = (t - diff.dot(q1) / den).clamp(0.0, 1.0);
                }
            }
            let next = generate(&u);
            let e = worst(&next, &u);
            if e < err {
                (curve, err) = (next, e);
            } else {
                break;
            }
        }
        (curve, err)
    }

    #[derive(Clone, Copy)]
    enum Piece {
        Line(Point),
        Cubic(Point, Point, Point),
    }

    impl Piece {
        fn to(&self) -> Point {
            match *self {
                Piece::Line(p) | Piece::Cubic(_, _, p) => p,
            }
        }
    }

    fn candidates(d: &[Point], f: &Faithful) -> (Vec<usize>, Vec<f64>) {
        let m = d.len();
        let mut s = vec![0.0; m];
        for i in 1..m {
            s[i] = s[i - 1] + (d[i] - d[i - 1]).hypot();
        }
        let mut cand: Vec<usize> = vec![0];
        let gap = (f.k * f.scale.sqrt().clamp(1.0, 1.6)).max(1.0);
        for i in 1..m.saturating_sub(1) {
            if s[i] - s[cand[cand.len() - 1]] >= gap && s[m - 1] - s[i] >= gap {
                cand.push(i);
            }
        }
        if m > 1 {
            cand.push(m - 1);
        }
        (cand, s)
    }

    fn furthest(a: usize, q: usize, ok: &dyn Fn(usize, usize) -> bool) -> usize {
        if a + 1 >= q || !ok(a, a + 1) {
            return a;
        }
        let (mut good, mut step) = (a + 1, 1usize);
        let mut bad = q;
        while good + step < q {
            if ok(a, good + step) {
                good += step;
                step *= 2;
            } else {
                bad = good + step;
                break;
            }
        }
        if bad == q && good < q - 1 {
            if ok(a, q - 1) {
                return q - 1;
            }
            bad = q - 1;
        }
        while bad - good > 1 {
            let mid = (good + bad) / 2;
            if ok(a, mid) {
                good = mid;
            } else {
                bad = mid;
            }
        }
        good
    }

    fn off_chord(d: &[Point], a: usize, b: usize) -> f64 {
        let chord = d[b] - d[a];
        let len = chord.hypot();
        if len < 1e-9 {
            return d[a..=b]
                .iter()
                .map(|q| (*q - d[a]).hypot())
                .fold(0.0, f64::max);
        }
        d[a + 1..b]
            .iter()
            .map(|q| ((*q - d[a]).cross(chord) / len).abs())
            .fold(0.0, f64::max)
    }

    fn fit_gap(
        d: &[Point],
        leave: Vec2,
        arrive: Vec2,
        smooth_ends: (bool, bool),
        tol: f64,
        f: &Faithful,
        out: &mut Vec<Piece>,
    ) {
        let m = d.len();
        if m < 2 {
            return;
        }
        let line_tol = tol * LINE_SLACK;
        let off_chord = |a: usize, b: usize| off_chord(d, a, b);
        if m == 2 || (off_chord(0, m - 1) <= line_tol && !(smooth_ends.0 && smooth_ends.1)) {
            let chord = unit(d[m - 1] - d[0]);
            let joins = |smooth: bool, t: Vec2| !smooth || angle(chord, t).abs() <= JOIN_TURN;
            if m == 2 || (joins(smooth_ends.0, leave) && joins(smooth_ends.1, arrive)) {
                out.push(Piece::Line(d[m - 1]));
                return;
            }
        }
        let (cand, s) = candidates(d, f);
        let q = cand.len();
        let reach = 1.8 * f.k;
        let tan: Vec<Vec2> = (0..q)
            .map(|c| {
                if c == 0 {
                    return leave;
                }
                if c == q - 1 {
                    return arrive;
                }
                let i = cand[c];
                let (mut a, mut b) = (i, i);
                while a > 0 && s[i] - s[a] < reach {
                    a -= 1;
                }
                while b < m - 1 && s[b] - s[i] < reach {
                    b += 1;
                }
                unit(d[b] - d[a])
            })
            .collect();
        let mut bend = vec![0.0; q];
        for c in 1..q {
            bend[c] = bend[c - 1] + angle(tan[c - 1], tan[c]).abs();
        }
        let line_ok = |a: usize, b: usize| off_chord(cand[a], cand[b]) <= line_tol;
        let cubic_ok = |a: usize, b: usize| {
            bend[b] - bend[a] <= CUBIC_TURN
                && cubic_through(&d[cand[a]..=cand[b]], tan[a], -tan[b]).1 <= tol
        };
        let reach_line: Vec<usize> = (0..q).map(|a| furthest(a, q, &line_ok)).collect();
        let reach_cubic: Vec<usize> = (0..q).map(|a| furthest(a, q, &cubic_ok)).collect();

        let joins = |a: usize, b: usize, at: usize| -> bool {
            if (at == 0 && !smooth_ends.0) || (at == q - 1 && !smooth_ends.1) {
                return true;
            }
            angle(unit(d[cand[b]] - d[cand[a]]), tan[at]).abs() <= JOIN_TURN
        };
        const KINDS: usize = 3;
        const NONE: f64 = f64::MAX;
        let mut best = vec![[NONE; KINDS]; q];
        let mut from = vec![[(0usize, 0usize); KINDS]; q];
        best[0] = [0.0, NONE, NONE];

        for a in 0..q {
            for kind in 0..KINDS {
                let base = best[a][kind];
                if base == NONE {
                    continue;
                }
                if kind != 2 {
                    for b in a + 1..=reach_cubic[a] {
                        let long = (s[cand[b]] - s[cand[a]]) / f.k;
                        let cost = base + 1.0 + (CURVE_LENGTH * long).min(0.4);
                        if cost < best[b][0] {
                            best[b][0] = cost;
                            from[b][0] = (a, kind);
                        }
                    }
                }
                for b in a + 1..=reach_line[a] {
                    let start_joins = joins(a, b, a);
                    if kind == 0 && a > 0 && !start_joins {
                        continue;
                    }
                    let turn = if kind != 0 && !start_joins { 0.25 } else { 0.0 };
                    let to = if joins(a, b, b) { 1 } else { 2 };
                    let cost = base + 0.98 + turn;
                    if cost < best[b][to] {
                        best[b][to] = cost;
                        from[b][to] = (a, kind);
                    }
                }
            }
        }
        let last = q - 1;
        let Some(mut kind) = (0..KINDS)
            .filter(|k| best[last][*k] != NONE)
            .min_by(|x, y| best[last][*x].total_cmp(&best[last][*y]))
        else {
            for p in &d[1..] {
                out.push(Piece::Line(*p));
            }
            return;
        };
        let mut cuts: Vec<(usize, usize, bool)> = Vec::new();
        let mut b = last;
        while b > 0 {
            let (a, before) = from[b][kind];
            cuts.push((a, b, kind != 0));
            b = a;
            kind = before;
        }
        cuts.reverse();
        for (i, &(a, b, line)) in cuts.iter().enumerate() {
            if line {
                out.push(Piece::Line(d[cand[b]]));
                continue;
            }
            let beside = |j: Option<&(usize, usize, bool)>, own: Vec2| -> Vec2 {
                match j {
                    Some(&(x, y, true)) => {
                        let t = unit(d[cand[y]] - d[cand[x]]);
                        if t != Vec2::ZERO && angle(t, own).abs() <= 2.0 * JOIN_TURN {
                            t
                        } else {
                            own
                        }
                    }
                    _ => own,
                }
            };
            let t1 = beside(i.checked_sub(1).and_then(|j| cuts.get(j)), tan[a]);
            let t2 = beside(cuts.get(i + 1), tan[b]);
            let pts = &d[cand[a]..=cand[b]];
            let (mut c, err) = cubic_through(pts, t1, -t2);
            if err > tol * 1.25 {
                c = cubic_through(pts, tan[a], -tan[b]).0;
            }
            out.push(Piece::Cubic(c.p1, c.p2, c.p3));
        }
    }

    fn plain(pts: &[Point], eps: f64, out: &mut Vec<Piece>) {
        let n = pts.len();
        if n < 2 {
            return;
        }
        let mut keep = vec![false; n];
        keep[n - 1] = true;
        let mut stack = vec![(0usize, n - 1)];
        while let Some((a, b)) = stack.pop() {
            let chord = pts[b] - pts[a];
            let len = chord.hypot();
            let mut worst = (eps, None);
            for j in a + 1..b {
                let d = pts[j] - pts[a];
                let off = if len > 1e-9 {
                    let t = (d.dot(chord) / (len * len)).clamp(0.0, 1.0);
                    (d - chord * t).hypot()
                } else {
                    d.hypot()
                };
                if off > worst.0 {
                    worst = (off, Some(j));
                }
            }
            if let Some(j) = worst.1 {
                keep[j] = true;
                stack.push((a, j));
                stack.push((j, b));
            }
        }
        for i in 1..n {
            if keep[i] {
                out.push(Piece::Line(pts[i]));
            }
        }
    }

    fn path_of(start: Point, pieces: &[Piece], closed: bool) -> BezPath {
        let mut path = BezPath::new();
        path.move_to(start);
        for p in pieces {
            match *p {
                Piece::Line(to) => path.line_to(to),
                Piece::Cubic(c1, c2, to) => path.curve_to(c1, c2, to),
            }
        }
        if closed {
            path.close_path();
        }
        path
    }

    fn sharpen_bends(
        start: Point,
        mut pieces: Vec<Piece>,
        closed: bool,
        f: &Faithful,
    ) -> (Point, Vec<Piece>) {
        let long_lines = |start: Point, pieces: &[Piece]| -> Vec<bool> {
            let mut at = start;
            pieces
                .iter()
                .map(|p| {
                    let from = at;
                    at = p.to();
                    matches!(p, Piece::Line(_)) && (at - from).hypot() >= LEVEL_LEAST * f.k
                })
                .collect()
        };
        let mut start = start;
        if closed {
            let Some(first) = long_lines(start, &pieces).iter().position(|l| *l) else {
                return (start, pieces);
            };
            if first > 0 {
                start = pieces[first - 1].to();
                pieces.rotate_left(first);
            }
        }
        let long = long_lines(start, &pieces);
        let is_line = |q: usize| long[q];
        let m = pieces.len();
        let node = |i: usize| if i == 0 { start } else { pieces[i - 1].to() };
        let mut made: Vec<(usize, usize, Point, Option<Point>)> = Vec::new();
        let mut i = 1;
        while i < m {
            if is_line(i) || !is_line(i - 1) {
                i += 1;
                continue;
            }
            let mut j = i;
            while j + 1 < m && !is_line(j + 1) {
                j += 1;
            }
            let after = if j + 1 < m {
                Some((node(j + 1), pieces[j + 1].to()))
            } else if closed {
                Some((node(0), pieces[0].to()))
            } else {
                None
            };
            let run = (i, j);
            i = j + 1;
            let Some((b0, b1)) = after else {
                continue;
            };
            let (a0, a1) = (node(run.0 - 1), node(run.0));
            let (da, db) = (unit(a1 - a0), unit(b1 - b0));
            if da == Vec2::ZERO || db == Vec2::ZERO {
                continue;
            }
            let mut pts: Vec<Point> = vec![a1];
            let mut len = 0.0;
            for q in run.0..=run.1 {
                let c = match pieces[q] {
                    Piece::Cubic(c1, c2, to) => CubicBez::new(node(q), c1, c2, to),
                    Piece::Line(to) => {
                        let from = node(q);
                        CubicBez::new(from, from.lerp(to, 1.0 / 3.0), from.lerp(to, 2.0 / 3.0), to)
                    }
                };
                for t in 1..=12 {
                    let p = c.eval(t as f64 / 12.0);
                    len += (p - pts[pts.len() - 1]).hypot();
                    pts.push(p);
                }
            }
            if len > BEND_MOST * f.k {
                continue;
            }
            let near = |x: Point| {
                pts.iter()
                    .map(|q| (*q - x).hypot())
                    .fold(f64::MAX, f64::min)
            };
            let most = SHARP_MOST * f.k;
            let turn = angle(da, db).abs();
            let fits = |x: Point, y: Point| {
                (x - a0).dot(da) > 0.5 * f.k
                    && (b1 - y).dot(db) > 0.5 * f.k
                    && near(x) <= most
                    && near(y) <= most
            };
            if (0.5..=2.5).contains(&turn) {
                if let Some(x) = crossing((a1, da), (b0, db)).filter(|x| fits(*x, *x)) {
                    made.push((run.0, run.1, x, None));
                    continue;
                }
            }
            if turn >= 1.9 {
                let out_dir = unit(da - db);
                let (lo, hi) = (pts.len() * 3 / 10, pts.len() * 7 / 10);
                let Some((_, dir, _)) = line_through(&pts[lo..=hi.max(lo + 1).min(pts.len() - 1)])
                else {
                    continue;
                };
                let Some(tip) = pts.iter().copied().max_by(|x, y| {
                    x.to_vec2()
                        .dot(out_dir)
                        .total_cmp(&y.to_vec2().dot(out_dir))
                }) else {
                    continue;
                };
                let across = Vec2::new(-out_dir.y, out_dir.x);
                let across = if across.dot(dir) < 0.0 {
                    -across
                } else {
                    across
                };
                let dir = if turn >= END_SIDES && angle(across, dir).abs() <= END_SQUARE {
                    across
                } else {
                    dir
                };
                let dir = if dir.y.abs() <= END_LEVEL {
                    Vec2::new(dir.x.signum(), 0.0)
                } else if dir.x.abs() <= END_LEVEL {
                    Vec2::new(0.0, dir.y.signum())
                } else {
                    dir
                };
                let end_most = END_MOST * f.k;
                let fits_end = |x: Point, y: Point| {
                    (x - a0).dot(da) > 0.5 * f.k
                        && (b1 - y).dot(db) > 0.5 * f.k
                        && near(x) <= end_most
                        && near(y) <= end_most
                };
                let (Some(x), Some(y)) = (
                    crossing((a1, da), (tip, dir)),
                    crossing((tip, dir), (b0, db)),
                ) else {
                    continue;
                };
                if fits_end(x, y) && (y - x).dot(dir) > 0.5 * f.k {
                    made.push((run.0, run.1, x, Some(y)));
                }
            }
        }
        if made.is_empty() {
            return (start, pieces);
        }
        let mut out: Vec<Piece> = Vec::with_capacity(m);
        let mut next = made.iter().peekable();
        let mut q = 0;
        while q < m {
            match next.peek() {
                Some(&&(first, last, x, y)) if q + 1 == first => {
                    out.push(Piece::Line(x));
                    if let Some(y) = y {
                        out.push(Piece::Line(y));
                    }
                    q = last + 1;
                    next.next();
                }
                _ => {
                    out.push(pieces[q]);
                    q += 1;
                }
            }
        }
        if closed {
            if let Some(last) = out.last() {
                start = last.to();
            }
        }
        (start, out)
    }

    fn level_lines(start: Point, pieces: &mut [Piece], closed: bool, f: &Faithful) -> Point {
        let m = pieces.len();
        if m == 0 {
            return start;
        }
        let node = |i: usize, pieces: &[Piece]| if i == 0 { start } else { pieces[i - 1].to() };
        let slot = |i: usize| if closed && i == m { 0 } else { i };
        let count = if closed { m } else { m + 1 };
        let fixed = |i: usize| !closed && (i == 0 || i == m);
        let mut want: Vec<(Option<f64>, Option<f64>)> = vec![(None, None); count];
        for i in 0..m {
            if !matches!(pieces[i], Piece::Line(_)) {
                continue;
            }
            let (a, b) = (node(i, pieces), node(i + 1, pieces));
            let d = b - a;
            let (ia, ib) = (slot(i), slot(i + 1));
            let near = |off: f64, len: f64| {
                len >= LEVEL_LEAST * f.k
                    && off.abs() <= 2.0 * LEVEL_MOVE * f.k
                    && off.abs() <= LEVEL_TURN * len
            };
            if near(d.y, d.x.abs()) {
                let y = match (fixed(ia), fixed(ib)) {
                    (true, _) => a.y,
                    (_, true) => b.y,
                    _ => (a.y + b.y) * 0.5,
                };
                for j in [ia, ib] {
                    want[j].1 = Some(match want[j].1 {
                        Some(v) => (v + y) * 0.5,
                        None => y,
                    });
                }
            } else if near(d.x, d.y.abs()) {
                let x = match (fixed(ia), fixed(ib)) {
                    (true, _) => a.x,
                    (_, true) => b.x,
                    _ => (a.x + b.x) * 0.5,
                };
                for j in [ia, ib] {
                    want[j].0 = Some(match want[j].0 {
                        Some(v) => (v + x) * 0.5,
                        None => x,
                    });
                }
            }
        }
        let moved: Vec<Vec2> = (0..count)
            .map(|j| {
                if fixed(j) {
                    return Vec2::ZERO;
                }
                let at = node(j, pieces);
                Vec2::new(
                    want[j].0.map_or(0.0, |x| x - at.x),
                    want[j].1.map_or(0.0, |y| y - at.y),
                )
            })
            .collect();
        for i in 0..m {
            let (from, to) = (moved[slot(i)], moved[slot(i + 1)]);
            pieces[i] = match pieces[i] {
                Piece::Line(p) => Piece::Line(p + to),
                Piece::Cubic(c1, c2, p) => Piece::Cubic(c1 + from, c2 + to, p + to),
            };
        }
        start + moved[0]
    }

    #[derive(Clone, Copy)]
    struct Run {
        a: usize,
        b: usize,
        from: Point,
        to: Point,
        dir: Vec2,
    }

    fn furthest_from(a: usize, m: usize, ok: &dyn Fn(usize, usize) -> bool) -> usize {
        let mut good = a + 1;
        let mut step = 2usize;
        let mut bad = m;
        while good + step < m {
            if ok(a, good + step) {
                good += step;
                step *= 2;
            } else {
                bad = good + step;
                break;
            }
        }
        if bad == m {
            if ok(a, m - 1) {
                return m - 1;
            }
            bad = m - 1;
        }
        while bad - good > 1 {
            let mid = (good + bad) / 2;
            if ok(a, mid) {
                good = mid;
            } else {
                bad = mid;
            }
        }
        good
    }

    fn straight_runs(d: &[Point], corner: (bool, bool), f: &Faithful) -> Vec<Run> {
        let m = d.len();
        let mut runs = Vec::new();
        if m < 3 {
            return runs;
        }
        let mut s = vec![0.0; m];
        for i in 1..m {
            s[i] = s[i - 1] + (d[i] - d[i - 1]).hypot();
        }
        let off = RUN_OFF * f.k;
        let ok = |a: usize, b: usize| line_through(&d[a..=b]).is_some_and(|l| l.2 <= off);
        let turn_past = |e: usize, dir: Vec2, forwards: bool, past: (f64, f64)| -> Option<f64> {
            let (near, far) = (past.0 * f.k, past.1 * f.k);
            let gone = |i: usize| (s[i] - s[e]).abs();
            let step = |i: usize| -> Option<usize> {
                if forwards {
                    (i + 1 < m).then_some(i + 1)
                } else {
                    i.checked_sub(1)
                }
            };
            let mut p = e;
            while gone(p) < near {
                p = step(p)?;
            }
            let mut q = p;
            while gone(q) < far {
                match step(q) {
                    Some(j) => q = j,
                    None => break,
                }
            }
            if q == p {
                return None;
            }
            let way = if forwards { d[q] - d[p] } else { d[p] - d[q] };
            Some(angle(dir, way).abs())
        };
        let mut a = 0;
        while a + 2 < m {
            let b = furthest_from(a, m, &ok);
            if s[b] - s[a] < RUN_SHORT * f.k {
                a += 1;
                continue;
            }
            let (lo, hi) = (a + (b - a) / 5, b - (b - a) / 5);
            let Some((c, dir, _)) = line_through(&d[lo..=hi]) else {
                a += 1;
                continue;
            };
            let on = |i: usize| (d[i] - c).cross(dir).abs() <= 0.8 * off;
            let (mut x, mut y) = (lo, hi);
            while x > 0 && on(x - 1) {
                x -= 1;
            }
            while y + 1 < m && on(y + 1) {
                y += 1;
            }
            let reach = RUN_PAST.0 * f.k;
            if corner.0 && s[x] <= reach {
                x = 0;
            }
            if corner.1 && s[m - 1] - s[y] <= reach {
                y = m - 1;
            }
            let long = (s[y] - s[x]) / f.k;
            let turns = |least: f64, past: (f64, f64)| {
                let at = |e: usize, end: usize, is_corner: bool, forwards: bool| {
                    (e == end && is_corner)
                        || turn_past(e, dir, forwards, past).is_some_and(|t| t >= least)
                };
                at(x, 0, corner.0, false) && at(y, m - 1, corner.1, true)
            };
            let tight = (x..=y).all(|i| (d[i] - c).cross(dir).abs() <= RUN_OFF_SHORT * f.k);
            if (long >= RUN_LEAST && turns(RUN_TURN, RUN_PAST))
                || (long >= RUN_SHORT && tight && turns(RUN_TURN_SHORT, RUN_PAST_SHORT))
            {
                let foot = |q: Point| c + dir * (q - c).dot(dir);
                let from = if x == 0 { d[0] } else { foot(d[x]) };
                let to = if y == m - 1 { d[m - 1] } else { foot(d[y]) };
                let dir = unit(to - from);
                if dir != Vec2::ZERO {
                    runs.push(Run {
                        a: x,
                        b: y,
                        from,
                        to,
                        dir,
                    });
                }
                a = y.max(a + 1);
            } else {
                a = (a + ((b - a) / 4).max(1)).min(m);
            }
        }
        runs
    }

    #[derive(Debug, Clone, Copy)]
    struct Oval {
        c: Point,
        rx: f64,
        ry: f64,
    }

    fn solve<const N: usize>(mut m: [[f64; N]; N], mut v: [f64; N]) -> Option<[f64; N]> {
        for i in 0..N {
            let p = (i..N).max_by(|a, b| m[*a][i].abs().total_cmp(&m[*b][i].abs()))?;
            if m[p][i].abs() < 1e-12 || !m[p][i].is_finite() {
                return None;
            }
            m.swap(i, p);
            v.swap(i, p);
            for r in i + 1..N {
                let g = m[r][i] / m[i][i];
                for c in i..N {
                    m[r][c] -= g * m[i][c];
                }
                v[r] -= g * v[i];
            }
        }
        let mut x = [0.0; N];
        for i in (0..N).rev() {
            let mut s = v[i];
            for c in i + 1..N {
                s -= m[i][c] * x[c];
            }
            x[i] = s / m[i][i];
        }
        x.iter().all(|a| a.is_finite()).then_some(x)
    }

    impl Oval {
        fn through(pts: &[Point], round: bool) -> Option<Oval> {
            let n = pts.len();
            if n < 6 {
                return None;
            }
            let mut g = Vec2::ZERO;
            for p in pts {
                g += p.to_vec2();
            }
            g /= n as f64;
            let s = pts
                .iter()
                .map(|p| (p.to_vec2() - g).hypot())
                .fold(0.0, f64::max);
            if s < 1e-9 || !s.is_finite() {
                return None;
            }
            let local = |p: &Point| ((p.x - g.x) / s, (p.y - g.y) / s);
            let (cx, cy, rx, ry) = if round {
                let (mut m, mut v) = ([[0.0; 3]; 3], [0.0; 3]);
                for p in pts {
                    let (x, y) = local(p);
                    let (row, rhs) = ([x, y, 1.0], x * x + y * y);
                    for i in 0..3 {
                        for j in 0..3 {
                            m[i][j] += row[i] * row[j];
                        }
                        v[i] += row[i] * rhs;
                    }
                }
                let [a, b, c] = solve(m, v)?;
                let (cx, cy) = (a * 0.5, b * 0.5);
                let r2 = c + cx * cx + cy * cy;
                if r2 <= 0.0 {
                    return None;
                }
                (cx, cy, r2.sqrt(), r2.sqrt())
            } else {
                let (mut m, mut v) = ([[0.0; 4]; 4], [0.0; 4]);
                for q in pts {
                    let (x, y) = local(q);
                    let (row, rhs) = ([-y * y, x, y, 1.0], x * x);
                    for i in 0..4 {
                        for j in 0..4 {
                            m[i][j] += row[i] * row[j];
                        }
                        v[i] += row[i] * rhs;
                    }
                }
                let [p, a, b, c] = solve(m, v)?;
                if !(OVAL_FLAT * OVAL_FLAT..=1.0 / (OVAL_FLAT * OVAL_FLAT)).contains(&p) {
                    return None;
                }
                let (cx, cy) = (a * 0.5, b / (2.0 * p));
                let r2 = c + cx * cx + p * cy * cy;
                if r2 <= 0.0 {
                    return None;
                }
                (cx, cy, r2.sqrt(), (r2 / p).sqrt())
            };
            let o = Oval {
                c: Point::new(g.x + cx * s, g.y + cy * s),
                rx: rx * s,
                ry: ry * s,
            };
            (o.rx.is_finite() && o.ry.is_finite() && o.rx > 1e-6 && o.ry > 1e-6).then_some(o)
        }

        fn off(&self, q: Point) -> f64 {
            let v = q - self.c;
            let rho = (v.x / self.rx).hypot(v.y / self.ry);
            if rho < 1e-9 {
                return self.rx.min(self.ry);
            }
            (1.0 - 1.0 / rho).abs() * v.hypot()
        }

        fn worst(&self, pts: &[Point]) -> f64 {
            pts.iter().map(|q| self.off(*q)).fold(0.0, f64::max)
        }

        fn angle_of(&self, q: Point) -> f64 {
            ((q.y - self.c.y) / self.ry).atan2((q.x - self.c.x) / self.rx)
        }

        fn at(&self, a: f64) -> Point {
            Point::new(self.c.x + self.rx * a.cos(), self.c.y + self.ry * a.sin())
        }

        fn way(&self, a: f64) -> Vec2 {
            Vec2::new(-self.rx * a.sin(), self.ry * a.cos())
        }

        fn arc(&self, a0: f64, sweep: f64, most: f64, out: &mut Vec<Piece>) {
            let parts = ((sweep.abs() / most).ceil() as usize).max(1);
            let step = sweep / parts as f64;
            let h = 4.0 / 3.0 * (step / 4.0).tan();
            for i in 0..parts {
                let (a, b) = (a0 + step * i as f64, a0 + step * (i + 1) as f64);
                out.push(Piece::Cubic(
                    self.at(a) + self.way(a) * h,
                    self.at(b) - self.way(b) * h,
                    self.at(b),
                ));
            }
        }
    }

    fn whole_oval(light: &[Point], most: f64) -> Option<(Point, Vec<Piece>)> {
        let mut o = Oval::through(light, false)?;
        if (o.rx - o.ry).abs() <= OVAL_ROUND * o.rx.max(o.ry) {
            if let Some(c) = Oval::through(light, true).filter(|c| c.worst(light) <= most) {
                o = c;
            }
        }
        if o.worst(light) > most {
            return None;
        }
        let n = light.len();
        let mut round = 0.0;
        for i in 0..n {
            round += angle(light[i] - o.c, light[(i + 1) % n] - o.c);
        }
        if (round.abs() - std::f64::consts::TAU).abs() > 0.5 {
            return None;
        }
        let mut pieces = Vec::with_capacity(4);
        o.arc(
            0.0,
            std::f64::consts::TAU.copysign(round),
            std::f64::consts::FRAC_PI_2 + 1e-9,
            &mut pieces,
        );
        Some((o.at(0.0), pieces))
    }

    fn fit_arc(
        d: &[Point],
        leave: Vec2,
        arrive: Vec2,
        smooth_ends: (bool, bool),
        most: f64,
        out: &mut Vec<Piece>,
    ) -> bool {
        let m = d.len();
        if m < 8 {
            return false;
        }
        let tried = |round: bool| -> Option<(Oval, f64, f64)> {
            let inner = &d[1..m - 1];
            let o = Oval::through(inner, round)?;
            if o.worst(inner) > if round { most } else { most * OVAL_NEAR } {
                return None;
            }
            let (mut sweep, mut back) = (0.0f64, 0.0f64);
            let mut last = o.angle_of(d[0]);
            let a0 = last;
            for q in &d[1..] {
                let a = o.angle_of(*q);
                let mut step = a - last;
                if step > std::f64::consts::PI {
                    step -= std::f64::consts::TAU;
                } else if step < -std::f64::consts::PI {
                    step += std::f64::consts::TAU;
                }
                sweep += step;
                last = a;
                back = back.max(-step * sweep.signum());
            }
            let least = if round { ARC_LEAST } else { ARC_LEAST_OVAL };
            if back > 0.08 || sweep.abs() < least || sweep.abs() > std::f64::consts::TAU - 0.3 {
                return None;
            }
            Some((o, a0, sweep))
        };
        let Some((o, a0, sweep)) = tried(true).or_else(|| tried(false)) else {
            return false;
        };
        let dir = sweep.signum();
        let (t0, t1) = (unit(o.way(a0) * dir), unit(o.way(a0 + sweep) * dir));
        if smooth_ends.0 && angle(t0, leave).abs() > ARC_JOIN {
            return false;
        }
        if smooth_ends.1 && angle(t1, arrive).abs() > ARC_JOIN {
            return false;
        }
        let (e0, e1) = (d[0] - o.at(a0), d[m - 1] - o.at(a0 + sweep));
        if e0.hypot() > ARC_END * most || e1.hypot() > ARC_END * most {
            return false;
        }
        let first = out.len();
        o.arc(a0, sweep, ARC_PART, out);
        let parts = out.len() - first;
        let mut from = d[0];
        for (i, piece) in out[first..].iter_mut().enumerate() {
            if let Piece::Cubic(c1, c2, to) = piece {
                if i == 0 {
                    *c1 += e0;
                    if smooth_ends.0 {
                        *c1 = from + unit(leave) * (*c1 - from).hypot();
                    }
                }
                if i + 1 == parts {
                    *c2 += e1;
                    *to = d[m - 1];
                    if smooth_ends.1 {
                        *c2 = *to - unit(arrive) * (*to - *c2).hypot();
                    }
                }
                from = *to;
            }
        }
        true
    }

    fn touching_arc(
        g: &[Point],
        before: &Run,
        after: &Run,
        most: f64,
    ) -> Option<(Point, Vec<Piece>)> {
        let m = g.len();
        if m < 6 {
            return None;
        }
        let o = Oval::through(&g[1..m - 1], true)?;
        let (d0, d1) = (before.dir, after.dir);
        let (n0, n1) = (Vec2::new(-d0.y, d0.x), Vec2::new(-d1.y, d1.x));
        let (s0, s1) = ((o.c - before.to).dot(n0), (o.c - after.from).dot(n1));
        if s0 * s1 <= 0.0 || (s0.abs() - o.rx).abs() > most || (s1.abs() - o.rx).abs() > most {
            return None;
        }
        let side = s0.signum();
        let r = (s0.abs() + s1.abs()) * 0.5;
        let c = match crossing(
            (before.to + n0 * (r * side), d0),
            (after.from + n1 * (r * side), d1),
        ) {
            Some(c) if d0.cross(d1).abs() > 0.05 => c,
            _ => o.c - n0 * (s0 - r * side),
        };
        let (from, to) = (c - n0 * (r * side), c - n1 * (r * side));
        let kept = |a: Point, b: Point, d: Vec2, whole: f64| (b - a).dot(d) >= 0.3 * whole;
        if !kept(before.from, from, d0, (before.to - before.from).hypot())
            || !kept(to, after.to, d1, (after.to - after.from).hypot())
        {
            return None;
        }
        let near = |p: &Point| {
            ((*p - c).hypot() - r).abs() <= most
                || (*p - from).cross(d0).abs() <= most
                || (*p - to).cross(d1).abs() <= most
        };
        if !g.iter().all(near) {
            return None;
        }
        let mut sweep = d0.cross(d1).atan2(d0.dot(d1));
        if sweep * side < 0.0 {
            sweep += side * std::f64::consts::TAU;
        }
        if !(0.3..=5.0).contains(&sweep.abs()) {
            return None;
        }
        let round = Oval { c, rx: r, ry: r };
        let mut pieces = Vec::new();
        round.arc(round.angle_of(from), sweep, ARC_PART, &mut pieces);
        if let Some(Piece::Cubic(_, _, end)) = pieces.last_mut() {
            *end = to;
        }
        Some((from, pieces))
    }

    fn fit_bend(
        d: &[Point],
        leave: Vec2,
        arrive: Vec2,
        smooth_ends: (bool, bool),
        tol: f64,
        f: &Faithful,
        out: &mut Vec<Piece>,
    ) {
        let straight = d.len() < 2 || off_chord(d, 0, d.len() - 1) <= tol * LINE_SLACK;
        if !straight && fit_arc(d, leave, arrive, smooth_ends, tol * ARC_SLACK, out) {
            return;
        }
        fit_gap(d, leave, arrive, smooth_ends, tol, f, out);
    }

    #[allow(clippy::too_many_arguments)]
    fn fit_stretch(
        d: &[Point],
        runs: &[Run],
        leave: Vec2,
        arrive: Vec2,
        smooth_ends: (bool, bool),
        tol: f64,
        f: &Faithful,
        out: &mut Vec<Piece>,
    ) {
        if runs.is_empty() {
            fit_bend(d, leave, arrive, smooth_ends, tol, f, out);
            return;
        }
        let bent = d.len() >= 2 && off_chord(d, 0, d.len() - 1) > tol * LINE_SLACK;
        if bent && fit_arc(d, leave, arrive, smooth_ends, tol * ARC_SLACK, out) {
            return;
        }
        let mut pts = d.to_vec();
        for r in runs {
            pts[r.a] = r.from;
            pts[r.b] = r.to;
        }
        let (mut at, mut way, mut smooth) = (0usize, leave, smooth_ends.0);
        for (i, r) in runs.iter().enumerate() {
            let round = if i > 0 && r.a > at {
                touching_arc(&pts[at..=r.a], &runs[i - 1], r, tol * ARC_SLACK)
            } else {
                None
            };
            if let Some((from, arc)) = round {
                if let Some(Piece::Line(to)) = out.last_mut() {
                    *to = from;
                }
                out.extend(arc);
            } else if r.a > at {
                fit_bend(&pts[at..=r.a], way, r.dir, (smooth, true), tol, f, out);
            }
            out.push(Piece::Line(r.to));
            at = r.b;
            way = r.dir;
            smooth = true;
        }
        if at + 1 < pts.len() {
            fit_bend(
                &pts[at..],
                way,
                arrive,
                (smooth, smooth_ends.1),
                tol,
                f,
                out,
            );
        }
    }

    fn square_ends(mids: Vec<Point>, closed: bool, shape_right: bool, f: &Faithful) -> Vec<Point> {
        let n = mids.len();
        let wide = CAP_WIDE * f.scale * f.k;
        if !closed || n < 24 || wide <= 0.0 {
            return mids;
        }
        let mut s = vec![0.0; n + 1];
        for i in 0..n {
            s[i + 1] = s[i] + (mids[(i + 1) % n] - mids[i]).hypot();
        }
        let total = s[n];
        let reach = (0.75 * wide).max(2.0 * f.k);
        if total < 4.0 * reach + wide {
            return mids;
        }
        let flank = |i: usize, forwards: bool| -> Option<Vec2> {
            let mut pts = vec![mids[i]];
            let (mut at, mut gone) = (i, 0.0);
            while gone < reach && pts.len() < n {
                let j = if forwards {
                    (at + 1) % n
                } else {
                    (at + n - 1) % n
                };
                gone += (mids[j] - mids[at]).hypot();
                pts.push(mids[j]);
                at = j;
            }
            if !forwards {
                pts.reverse();
            }
            line_through(&pts)
                .filter(|l| l.2 <= CAP_FLANK * f.k)
                .map(|l| l.1)
        };
        let before: Vec<Option<Vec2>> = (0..n).map(|i| flank(i, false)).collect();
        let after: Vec<Option<Vec2>> = (0..n).map(|i| flank(i, true)).collect();
        let mut found: Vec<(f64, usize, usize, Point, Point)> = Vec::new();
        for i in 0..n {
            let Some(t_in) = before[i] else {
                continue;
            };
            let mut j = i;
            let mut steps = 0;
            loop {
                j = (j + 1) % n;
                steps += 1;
                let long = if j > i {
                    s[j] - s[i]
                } else {
                    total - s[i] + s[j]
                };
                if long > CAP_LONG * wide || steps + 2 >= n {
                    break;
                }
                let Some(t_out) = after[j] else {
                    continue;
                };
                let turn = angle(t_in, t_out);
                if turn.abs() < CAP_TURN || (turn > 0.0) != shape_right {
                    continue;
                }
                let across_w = (mids[j] - mids[i]).hypot();
                if across_w > wide
                    || across_w < f.k
                    || long > CAP_LONG * across_w
                    || long < across_w
                {
                    continue;
                }
                let out_dir = unit(t_in - t_out);
                if out_dir == Vec2::ZERO {
                    break;
                }
                let mut tip = f64::MIN;
                for q in 0..=steps {
                    tip = tip.max(mids[(i + q) % n].to_vec2().dot(out_dir));
                }
                let end = mids[i]
                    + out_dir * (tip - mids[i].to_vec2().dot(out_dir) - CAP_BACK * across_w);
                let mut dir = Vec2::new(-out_dir.y, out_dir.x);
                if dir.dot(mids[j] - mids[i]) < 0.0 {
                    dir = -dir;
                }
                if dir.y.abs() <= END_LEVEL {
                    dir = Vec2::new(dir.x.signum(), 0.0);
                } else if dir.x.abs() <= END_LEVEL {
                    dir = Vec2::new(0.0, dir.y.signum());
                }
                let (Some(x), Some(y)) = (
                    crossing((mids[i], t_in), (end, dir)),
                    crossing((end, dir), (mids[j], t_out)),
                ) else {
                    break;
                };
                let most = 0.25 * across_w + 0.5 * f.k;
                let near = |c: Point| {
                    (0..=steps)
                        .map(|q| (mids[(i + q) % n] - c).hypot())
                        .fold(f64::MAX, f64::min)
                };
                if (x - mids[i]).dot(t_in) >= 0.0
                    && (mids[j] - y).dot(t_out) >= 0.0
                    && (y - x).dot(dir) > 0.5 * f.k
                    && near(x) <= most
                    && near(y) <= most
                {
                    found.push((long, i, steps, x, y));
                }
                break;
            }
        }
        if found.is_empty() {
            return mids;
        }
        found.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut taken = vec![false; n];
        let mut put: Vec<Option<Point>> = vec![None; n];
        for (_, i, steps, x, y) in found {
            if (0..=steps).any(|q| taken[(i + q) % n]) {
                continue;
            }
            let (a, b) = (mids[i], mids[(i + steps) % n]);
            let legs = [(a - x).hypot(), (y - x).hypot(), (b - y).hypot()];
            let whole: f64 = legs.iter().sum();
            for q in 0..=steps {
                let k = (i + q) % n;
                taken[k] = true;
                let at = whole * q as f64 / steps as f64;
                put[k] = Some(if at <= legs[0] {
                    a.lerp(x, if legs[0] > 0.0 { at / legs[0] } else { 1.0 })
                } else if at <= legs[0] + legs[1] {
                    x.lerp(y, (at - legs[0]) / legs[1].max(1e-9))
                } else {
                    y.lerp(b, ((at - legs[0] - legs[1]) / legs[2].max(1e-9)).min(1.0))
                });
            }
        }
        mids.iter()
            .zip(&put)
            .map(|(p, q)| q.unwrap_or(*p))
            .collect()
    }

    fn sampled(path: &BezPath) -> Vec<Point> {
        let mut out = Vec::new();
        let (mut at, mut start) = (Point::ZERO, Point::ZERO);
        let line = |a: Point, b: Point, out: &mut Vec<Point>| {
            let steps = ((b - a).hypot() / 0.85).ceil().max(1.0) as usize;
            for s in 1..=steps {
                out.push(a + (b - a) * (s as f64 / steps as f64));
            }
        };
        for el in path.elements() {
            match *el {
                PathEl::MoveTo(p) => {
                    out.push(p);
                    (at, start) = (p, p);
                }
                PathEl::LineTo(p) => {
                    line(at, p, &mut out);
                    at = p;
                }
                PathEl::QuadTo(c, p) => {
                    line(at, c, &mut out);
                    line(c, p, &mut out);
                    at = p;
                }
                PathEl::CurveTo(c1, c2, p) => {
                    let c = CubicBez::new(at, c1, c2, p);
                    let len = (c1 - at).hypot() + (c2 - c1).hypot() + (p - c2).hypot();
                    let steps = (len / 0.85).ceil().max(1.0) as usize;
                    for s in 1..=steps {
                        out.push(c.eval(s as f64 / steps as f64));
                    }
                    at = p;
                }
                PathEl::ClosePath => {
                    if at != start {
                        line(at, start, &mut out);
                    }
                    at = start;
                }
            }
        }
        out
    }

    struct Near<'a> {
        p: &'a [Point],
        cell: f64,
        cells: HashMap<(i64, i64), Vec<u32>>,
    }

    impl<'a> Near<'a> {
        fn new(p: &'a [Point], cell: f64) -> Near<'a> {
            let mut cells: HashMap<(i64, i64), Vec<u32>> = HashMap::new();
            for (i, q) in p.iter().enumerate() {
                cells
                    .entry(((q.x / cell).floor() as i64, (q.y / cell).floor() as i64))
                    .or_default()
                    .push(i as u32);
            }
            Near { p, cell, cells }
        }

        fn distance(&self, q: Point) -> f64 {
            let (cx, cy) = (
                (q.x / self.cell).floor() as i64,
                (q.y / self.cell).floor() as i64,
            );
            let mut best = self.cell;
            let piece = |a: Point, b: Point| -> f64 {
                let ab = b - a;
                let len2 = ab.hypot2();
                let t = if len2 > 1e-12 {
                    ((q - a).dot(ab) / len2).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                (q - (a + ab * t)).hypot()
            };
            for dy in -1..=1 {
                for dx in -1..=1 {
                    let Some(list) = self.cells.get(&(cx + dx, cy + dy)) else {
                        continue;
                    };
                    for &i in list {
                        let i = i as usize;
                        if i > 0 {
                            best = best.min(piece(self.p[i - 1], self.p[i]));
                        }
                        if i + 1 < self.p.len() {
                            best = best.min(piece(self.p[i], self.p[i + 1]));
                        }
                        if self.p.len() == 1 {
                            best = best.min((q - self.p[i]).hypot());
                        }
                    }
                }
            }
            best
        }
    }

    fn stray(
        border: &[Point],
        path: &BezPath,
        sharp: &[(Point, Point)],
        allowed: f64,
        f: &Faithful,
    ) -> (f64, f64) {
        let drawn = sampled(path);
        let cell = 3.0 * f.k + 2.0 + allowed;
        let (near_border, near_drawn) = (Near::new(border, cell), Near::new(&drawn, cell));
        let room = |q: Point| -> f64 {
            let mut most = allowed;
            for (apex, node) in sharp {
                let reach = (*node - *apex).hypot();
                if (q - *apex).hypot() <= reach + TURN_FAR * f.k {
                    most = most.max(allowed + reach);
                }
            }
            most
        };
        let mut worst = (0.0, 0.0);
        for q in &drawn {
            let d = near_border.distance(*q);
            let share = d / room(*q);
            if share > worst.0 {
                worst = (share, d);
            }
        }
        for q in border {
            let d = near_drawn.distance(*q);
            let share = d / room(*q);
            if share > worst.0 {
                worst = (share, d);
            }
        }
        worst
    }

    fn attempt(mids: &[Point], closed: bool, f: &Faithful) -> Option<BezPath> {
        let n = mids.len();
        let sigma = (0.68 * f.k).max(0.85);
        let passes = ((2.0 * sigma * sigma).round() as usize).max(1);
        let light = smooth(mids, passes, closed);
        let mut total = 0.0;
        for i in 1..n {
            total += (light[i] - light[i - 1]).hypot();
        }
        if closed {
            total += (light[0] - light[n - 1]).hypot();
        }
        let l = Line {
            p: &light,
            closed,
            total,
        };
        let tol = f.tolerance * f.k;
        let allowed = (f.tolerance * LINE_SLACK + CHECK_SLACK) * f.k;
        let mut stops = corners_of(&l, f, ROUND_MOST);
        let mut smooth_start = false;
        if closed && stops.is_empty() {
            if let Some((start, pieces)) = whole_oval(&light, tol * ARC_SLACK) {
                let path = path_of(start, &pieces, true);
                let (off, _) = stray(mids, &path, &[], allowed, f);
                if off <= 1.0 {
                    return Some(path);
                }
            }
            let far = (TURN_FAR * f.k).min(total / 8.0);
            let start = (0..n)
                .max_by(|a, b| {
                    let t = |i: usize| l.turn(i, far).unwrap_or(0.0).abs();
                    t(*a).total_cmp(&t(*b))
                })
                .unwrap_or(0);
            let (a, _) = l.along(start, 1.5 * f.k, false)?;
            let (b, _) = l.along(start, 1.5 * f.k, true)?;
            let t = unit(light[b] - light[a]);
            if t == Vec2::ZERO {
                return None;
            }
            stops.push(Stop {
                at: start,
                node: light[start],
                back: 0,
                fwd: 0,
                arrive: t,
                leave: t,
                sharp: false,
            });
            smooth_start = true;
        }
        if !closed {
            let reach = |i: usize, forwards: bool| l.along(i, 1.5 * f.k, forwards).map(|x| x.0);
            let first = reach(0, true).map_or(Vec2::ZERO, |j| unit(light[j] - light[0]));
            let last = reach(n - 1, false).map_or(Vec2::ZERO, |j| unit(light[n - 1] - light[j]));
            let chord = unit(mids[n - 1] - mids[0]);
            let end = |at: usize, t: Vec2| Stop {
                at,
                node: mids[at],
                back: 0,
                fwd: 0,
                arrive: if t == Vec2::ZERO { chord } else { t },
                leave: if t == Vec2::ZERO { chord } else { t },
                sharp: false,
            };
            stops.retain(|s| s.at > s.back + 1 && s.at + s.fwd + 1 < n - 1);
            stops.insert(0, end(0, first));
            stops.push(end(n - 1, last));
        }
        let count = stops.len();
        let mut pieces: Vec<Piece> = Vec::new();
        let stretches = if closed { count } else { count - 1 };
        let (mut data, mut border, mut local) = (Vec::new(), Vec::new(), Vec::new());

        for q in 0..stretches {
            let (a, b) = (stops[q], stops[(q + 1) % count]);
            let len = if closed {
                let d = (b.at + n - a.at) % n;
                if d == 0 {
                    n
                } else {
                    d
                }
            } else {
                b.at - a.at
            };
            data.clear();
            data.push(a.node);
            if len > a.fwd + b.back {
                let (lo, hi) = (a.fwd.max(1), len - b.back.max(1));
                for j in lo..=hi {
                    data.push(light[(a.at + j) % n]);
                }
            }
            data.push(b.node);
            border.clear();
            border.extend((0..=len).map(|j| mids[(a.at + j) % n]));
            let sharp: Vec<(Point, Point)> = [a, b]
                .iter()
                .filter(|s| s.sharp)
                .map(|s| (mids[s.at], s.node))
                .collect();
            let ends = (smooth_start, smooth_start);
            let runs = straight_runs(&data, (!smooth_start, !smooth_start), f);
            let mut passed = false;
            for share in &STRICTER {
                local.clear();
                fit_stretch(
                    &data,
                    &runs,
                    a.leave,
                    b.arrive,
                    ends,
                    tol * *share,
                    f,
                    &mut local,
                );
                let drawn = path_of(a.node, &local, false);
                let (off, _) = stray(&border, &drawn, &sharp, allowed, f);
                if off <= 1.0 {
                    passed = true;
                    break;
                }
            }
            if !passed {
                local.clear();
                plain(&data, 0.35, &mut local);
            }
            pieces.extend(local.iter().copied());
        }
        if pieces.is_empty() {
            return None;
        }
        let (start, mut pieces) = sharpen_bends(stops[0].node, pieces, closed, f);
        let start = level_lines(start, &mut pieces, closed, f);
        Some(path_of(start, &pieces, closed))
    }

    pub(crate) fn fit_border(
        corners: &[Point],
        closed: bool,
        on_frame: bool,
        fw: usize,
        fh: usize,
        f: &Faithful,
        picture: Option<&Picture>,
    ) -> BezPath {
        let mut path = BezPath::new();
        let n_raw = corners.len();
        if n_raw == 0 {
            return path;
        }
        if on_frame {
            let p0 = corners[0];
            let p_last = *corners.last().unwrap_or(&p0);
            path.move_to(p0);
            for &pt in &corners[1..n_raw.saturating_sub(1)] {
                let is_canvas_corner =
                    (pt.x == 0.0 || pt.x == fw as f64) && (pt.y == 0.0 || pt.y == fh as f64);
                if is_canvas_corner {
                    path.line_to(pt);
                }
            }
            path.line_to(p_last);
            return path;
        }

        let mut mids: Vec<Point> = Vec::with_capacity(n_raw + 2);
        if closed {
            for i in 0..n_raw {
                mids.push(corners[i].midpoint(corners[(i + 1) % n_raw]));
            }
        } else {
            mids.push(corners[0]);
            for e in corners.windows(2) {
                mids.push(e[0].midpoint(e[1]));
            }
            mids.push(corners[n_raw - 1]);
        }
        let n = mids.len();
        if closed && n < 4 {
            return path;
        }
        if !closed && n < 6 {
            path.move_to(mids[0]);
            path.line_to(mids[n - 1]);
            return path;
        }
        let mids = match picture {
            Some(pic) => refine(&mids, closed, pic, f.k),
            None => mids,
        };
        let mids = match picture.and_then(|pic| pic.a_less) {
            Some(a_less) => square_ends(mids, closed, a_less, f),
            None => mids,
        };
        if let Some(found) = attempt(&mids, closed, f) {
            return found;
        }
        let mut light = smooth(&mids, 1, closed);
        if closed {
            light.push(light[0]);
        } else {
            light[0] = mids[0];
            light[n - 1] = mids[n - 1];
        }
        let mut pieces = Vec::new();
        let half = light.len() / 2;
        plain(&light[..=half], 0.35, &mut pieces);
        plain(&light[half..], 0.35, &mut pieces);
        path_of(light[0], &pieces, closed)
    }
}

// =============================================================================
// Stage 5: Topological Shared Borders & Hole-Aware Region Stacking
// =============================================================================

const STEPS: [(i64, i64); 4] = [(1, 0), (0, 1), (-1, 0), (0, -1)];
const BORDER_TILE: i64 = 64;

#[inline]
fn step_sides(x: i64, y: i64, d: u8) -> ((i64, i64), (i64, i64)) {
    match d {
        0 => ((x, y), (x, y - 1)),
        1 => ((x - 1, y), (x, y)),
        2 => ((x - 1, y - 1), (x - 1, y)),
        _ => ((x, y - 1), (x - 1, y - 1)),
    }
}

struct Border {
    start: (i64, i64),
    end: (i64, i64),
    steps: Vec<u8>,
    closed: bool,
    a: Option<usize>,
    b: Option<usize>,
}

impl Border {
    fn corners(&self) -> Vec<Point> {
        let mut out = Vec::with_capacity(self.steps.len() + 1);
        let (mut x, mut y) = self.start;
        out.push(Point::new(x as f64, y as f64));
        for &d in &self.steps {
            let (dx, dy) = STEPS[(d & 3) as usize];
            x += dx;
            y += dy;
            out.push(Point::new(x as f64, y as f64));
        }
        out
    }

    fn lies_on_canvas_frame(&self, fw: usize, fh: usize) -> bool {
        if self.closed {
            return false;
        }
        let (fw_i, fh_i) = (fw as i64, fh as i64);
        let (mut x, mut y) = self.start;
        let on_frame = |px: i64, py: i64| px == 0 || px == fw_i || py == 0 || py == fh_i;
        if !on_frame(x, y) {
            return false;
        }
        for &d in &self.steps {
            let (dx, dy) = STEPS[(d & 3) as usize];
            x += dx;
            y += dy;
            if !on_frame(x, y) {
                return false;
            }
        }
        true
    }
}

fn extract_borders(
    labels: &[usize],
    w: usize,
    h: usize,
    cancel: Option<&AtomicBool>,
) -> Option<Vec<Border>> {
    let mut out = Vec::new();
    if labels.len() != w * h || w == 0 || h == 0 {
        return Some(out);
    }
    let pw = w + 2;
    let mut framed = vec![LABEL_NONE; pw * (h + 2)];
    for y in 0..h {
        framed[(y + 1) * pw + 1..(y + 1) * pw + 1 + w].copy_from_slice(&labels[y * w..(y + 1) * w]);
    }
    const JUNCTION: u8 = 1 << 4;
    let cw = w + 1;
    let mut info = vec![0u8; cw * (h + 1)];
    for y in 0..=h {
        if y % 64 == 0 && cancelled(cancel) {
            return None;
        }
        let (r0, r1) = (y * pw, (y + 1) * pw);
        for x in 0..=w {
            let (tl, tr, bl, br) = (
                framed[r0 + x],
                framed[r0 + x + 1],
                framed[r1 + x],
                framed[r1 + x + 1],
            );
            if tl == tr && tl == bl && tl == br {
                continue;
            }
            let outs = (br < tr) as u8
                | (((bl < br) as u8) << 1)
                | (((tl < bl) as u8) << 2)
                | (((tr < tl) as u8) << 3);
            let distinct = 1
                + (tr != tl) as usize
                + (bl != tl && bl != tr) as usize
                + (br != tl && br != tr && br != bl) as usize;
            let junction = distinct >= 3 || (distinct == 2 && tl == br && tr == bl);
            info[y * cw + x] = outs | if junction { JUNCTION } else { 0 };
        }
    }
    let pixel = |(x, y): (i64, i64)| -> Option<usize> {
        (x >= 0 && y >= 0 && x < w as i64 && y < h as i64).then(|| y as usize * w + x as usize)
    };
    let corner = |x: i64, y: i64| y as usize * cw + x as usize;
    let mut used = vec![0u8; cw * (h + 1)];
    let limit = 4 * cw * (h + 1);
    let walk = |x0: i64, y0: i64, d0: u8, used: &mut [u8]| -> Border {
        let (a, b) = step_sides(x0, y0, d0);
        let mut steps = vec![d0];
        used[corner(x0, y0)] |= 1 << d0;
        let (mut x, mut y) = (x0 + STEPS[d0 as usize].0, y0 + STEPS[d0 as usize].1);
        let mut closed = false;
        while steps.len() <= limit {
            let here = info[corner(x, y)];
            if (x, y) == (x0, y0) {
                closed = (here & JUNCTION) == 0;
                break;
            }
            if (here & JUNCTION) != 0 {
                break;
            }
            let free = here & 0xF & !used[corner(x, y)];
            if free == 0 {
                break;
            }
            let d = free.trailing_zeros() as u8;
            used[corner(x, y)] |= 1 << d;
            steps.push(d);
            x += STEPS[d as usize].0;
            y += STEPS[d as usize].1;
        }
        Border {
            start: (x0, y0),
            end: (x, y),
            steps,
            closed,
            a: pixel(a),
            b: pixel(b),
        }
    };
    for pass in 0..2 {
        for y in 0..=h {
            if y % 64 == 0 && cancelled(cancel) {
                return None;
            }
            for x in 0..=w {
                let i = y * cw + x;
                if info[i] == 0 || (pass == 0 && (info[i] & JUNCTION) == 0) {
                    continue;
                }
                loop {
                    let free = info[i] & 0xF & !used[i];
                    if free == 0 {
                        break;
                    }
                    let d = free.trailing_zeros() as u8;
                    out.push(walk(x as i64, y as i64, d, &mut used));
                }
            }
        }
    }
    Some(out)
}

struct SharedBorders {
    w: usize,
    borders: Vec<Border>,
    curves: Vec<BezPath>,
    tiles: Vec<Vec<u32>>,
    tiles_across: usize,
}

impl SharedBorders {
    #[allow(clippy::too_many_arguments)]
    fn build(
        labels: &[usize],
        w: usize,
        h: usize,
        faithful: &faithful_fit::Faithful,
        raw_colors: &[[u8; 3]],
        pic_w: usize,
        pic_h: usize,
        flat_palette: &[Option<[f32; 3]>],
        covers: &[usize],
        keep_frame_straight: bool,
        cancel: Option<&AtomicBool>,
    ) -> Option<Self> {
        let borders = extract_borders(labels, w, h, cancel)?;
        let mut curves = vec![BezPath::new(); borders.len()];

        par_chunks(&mut curves, 64, |start, chunk| {
            if cancelled(cancel) {
                return;
            }
            for (offset, slot) in chunk.iter_mut().enumerate() {
                if offset % 16 == 0 && cancelled(cancel) {
                    return;
                }
                let b = &borders[start + offset];
                let mut pts = b.corners();
                if b.closed {
                    pts.pop();
                }
                let on_frame = keep_frame_straight && b.lies_on_canvas_frame(w, h);
                let side_col = |pixel: Option<usize>| {
                    pixel
                        .and_then(|i| labels.get(i))
                        .and_then(|l| flat_palette.get(*l).copied().flatten())
                };
                let side_cov = |pixel: Option<usize>| {
                    pixel
                        .and_then(|i| labels.get(i))
                        .and_then(|l| covers.get(*l).copied())
                };
                let a_less = match (side_cov(b.a), side_cov(b.b)) {
                    (Some(x), Some(y)) => Some(x < y),
                    (None, Some(_)) => Some(false),
                    (Some(_), None) => Some(true),
                    (None, None) => None,
                };
                let pic = faithful_fit::Picture {
                    colors: raw_colors,
                    w: pic_w,
                    h: pic_h,
                    a: side_col(b.a),
                    b: side_col(b.b),
                    a_less,
                };
                *slot =
                    faithful_fit::fit_border(&pts, b.closed, on_frame, w, h, faithful, Some(&pic));
            }
        });

        if cancelled(cancel) {
            return None;
        }

        let tiles_across = w / BORDER_TILE as usize + 1;
        let mut tiles = vec![Vec::new(); tiles_across * (h / BORDER_TILE as usize + 1)];
        for (k, b) in borders.iter().enumerate() {
            let t = (b.start.1 / BORDER_TILE) as usize * tiles_across
                + (b.start.0 / BORDER_TILE) as usize;
            if let Some(v) = tiles.get_mut(t) {
                v.push(k as u32);
            }
        }
        Some(Self {
            w,
            borders,
            curves,
            tiles,
            tiles_across,
        })
    }

    fn rings(
        &self,
        mask: &[bool],
        (ox, oy): (usize, usize),
        mw: usize,
        mh: usize,
        cancel: Option<&AtomicBool>,
    ) -> Option<BezPath> {
        let w = self.w;
        let inside = |p: Option<usize>| {
            p.is_some_and(|p| {
                let (x, y) = (p % w, p / w);
                x >= ox
                    && y >= oy
                    && x < ox + mw
                    && y < oy + mh
                    && mask.get((y - oy) * mw + (x - ox)).copied().unwrap_or(false)
            })
        };
        let mut open: Vec<(usize, bool)> = Vec::new();
        let mut path = BezPath::new();
        let (x0, y0) = (ox as i64, oy as i64);
        let (x1, y1) = ((ox + mw) as i64, (oy + mh) as i64);
        for ty in (y0 / BORDER_TILE)..=(y1 / BORDER_TILE) {
            for tx in (x0 / BORDER_TILE)..=(x1 / BORDER_TILE) {
                let Some(list) = self
                    .tiles
                    .get(ty as usize * self.tiles_across + tx as usize)
                else {
                    continue;
                };
                for &k in list {
                    let b = &self.borders[k as usize];
                    let (sx, sy) = b.start;
                    if sx < x0 || sy < y0 || sx > x1 || sy > y1 {
                        continue;
                    }
                    let (ia, ib) = (inside(b.a), inside(b.b));
                    if ia == ib {
                        continue;
                    }
                    if b.closed {
                        append_curve(&mut path, &self.curves[k as usize], ia, true);
                    } else {
                        open.push((k as usize, ia));
                    }
                }
            }
        }
        if cancelled(cancel) {
            return None;
        }
        let ends = |(k, fwd): (usize, bool)| -> ((i64, i64), (i64, i64), u8, u8) {
            let b = &self.borders[k];
            let (first, last) = (
                b.steps.first().copied().unwrap_or(0),
                b.steps.last().copied().unwrap_or(0),
            );
            if fwd {
                (b.start, b.end, first, last)
            } else {
                (b.end, b.start, (last + 2) % 4, (first + 2) % 4)
            }
        };
        let mut from: HashMap<(i64, i64), Vec<usize>> = HashMap::with_capacity(open.len());
        for (i, o) in open.iter().enumerate() {
            from.entry(ends(*o).0).or_default().push(i);
        }
        let mut taken = vec![false; open.len()];
        for first in 0..open.len() {
            if taken[first] {
                continue;
            }
            taken[first] = true;
            let (ring_start, mut at, _, mut dir) = ends(open[first]);
            path.move_to(Point::new(ring_start.0 as f64, ring_start.1 as f64));
            append_curve(&mut path, &self.curves[open[first].0], open[first].1, false);
            let mut guard = open.len();
            while at != ring_start && guard > 0 {
                guard -= 1;
                let Some(next) = from.get(&at).and_then(|c| {
                    let free = || c.iter().copied().filter(|i| !taken[*i]);
                    let turning = |t: u8| free().find(|i| ends(open[*i]).2 == t);
                    turning((dir + 1) % 4)
                        .or_else(|| turning(dir))
                        .or_else(|| free().next())
                }) else {
                    break;
                };
                taken[next] = true;
                append_curve(&mut path, &self.curves[open[next].0], open[next].1, false);
                let (_, e, _, l) = ends(open[next]);
                at = e;
                dir = l;
            }
            path.close_path();
        }
        Some(path)
    }
}

fn append_curve(path: &mut BezPath, curve: &BezPath, forwards: bool, closed: bool) {
    let els = curve.elements();
    let Some(PathEl::MoveTo(p0)) = els.first().copied() else {
        return;
    };
    if forwards {
        let body = if closed { els } else { &els[1..] };
        path.extend(body.iter().copied());
        return;
    }
    let mut pieces: Vec<(Point, PathEl)> = Vec::with_capacity(els.len());
    let mut at = p0;
    for el in &els[1..] {
        match *el {
            PathEl::LineTo(p) | PathEl::QuadTo(_, p) | PathEl::CurveTo(_, _, p) => {
                pieces.push((at, *el));
                at = p;
            }
            PathEl::ClosePath => {
                if at != p0 {
                    pieces.push((at, PathEl::LineTo(p0)));
                    at = p0;
                }
            }
            PathEl::MoveTo(_) => {}
        }
    }
    if closed {
        path.move_to(at);
    }
    for (start, el) in pieces.into_iter().rev() {
        match el {
            PathEl::LineTo(_) => path.line_to(start),
            PathEl::QuadTo(c, _) => path.quad_to(c, start),
            PathEl::CurveTo(c1, c2, _) => path.curve_to(c2, c1, start),
            _ => {}
        }
    }
    if closed {
        path.close_path();
    }
}

fn for_each_hole(mask: &[bool], w: usize, h: usize, mut f: impl FnMut(&[usize])) {
    if mask.len() != w * h || w < 3 || h < 3 {
        return;
    }
    let mut seen = vec![false; w * h];
    let mut stack: Vec<usize> = Vec::new();
    let mut patch: Vec<usize> = Vec::new();
    for start in 0..w * h {
        if seen[start] || mask[start] {
            continue;
        }
        seen[start] = true;
        stack.push(start);
        patch.clear();
        let mut edge = false;
        while let Some(i) = stack.pop() {
            patch.push(i);
            let (x, y) = (i % w, i / w);
            edge |= x == 0 || y == 0 || x + 1 == w || y + 1 == h;
            let near = [
                (x > 0).then(|| i - 1),
                (x + 1 < w).then(|| i + 1),
                (y > 0).then(|| i - w),
                (y + 1 < h).then(|| i + w),
            ];
            for j in near.into_iter().flatten() {
                if !mask[j] && !seen[j] {
                    seen[j] = true;
                    stack.push(j);
                }
            }
        }
        if !edge {
            f(&patch);
        }
    }
}

fn stacking_order(inside: &[Vec<bool>], luma: &[u32]) -> Vec<usize> {
    let n = luma.len();
    let mut below = vec![0usize; n];
    for (a, row) in inside.iter().enumerate() {
        for (b, &v) in row.iter().enumerate() {
            if v && a != b && b < n {
                below[b] += 1;
            }
        }
    }
    let mut placed = vec![false; n];
    let mut order = Vec::with_capacity(n);
    while order.len() < n {
        let free = (0..n)
            .filter(|&i| !placed[i] && below[i] == 0)
            .min_by_key(|&i| (luma[i], i));
        let Some(next) =
            free.or_else(|| (0..n).filter(|&i| !placed[i]).min_by_key(|&i| (luma[i], i)))
        else {
            break;
        };
        placed[next] = true;
        order.push(next);
        if let Some(row) = inside.get(next) {
            for (b, &v) in row.iter().enumerate() {
                if v && b != next && b < n && !placed[b] {
                    below[b] = below[b].saturating_sub(1);
                }
            }
        }
    }
    order
}

// =============================================================================
// Stage 6: End-to-End Hybrid AI + Sub-Pixel Auto-Trace → Microstock Optimizer
// =============================================================================

#[allow(clippy::too_many_arguments)]
fn auto_trace_image_to_document_with_align(
    orig: &DynamicImage,
    mode: AutoTraceMode,
    color_merge: ColorMergePreset,
    remove_bg: bool,
    ai_enhance: bool,
    ai_engine: Option<&(PathBuf, PathBuf)>,
    min_size_pt: f64,
    cancel: Option<&AtomicBool>,
) -> Result<(Document, VectorOptimizeStats, [f64; 4]), String> {
    let params = ModeTraceParams::for_mode(mode);

    let (working, enlarged) = if ai_enhance {
        ai_clean_illustration_for_autotrace(ai_engine, orig, params.ai_target_dim, params.toroidal)
    } else {
        normalize_direct_rgba(orig, params.direct_max_dim)
    };

    if cancelled(cancel) {
        return Err("Auto-trace cancelled.".to_string());
    }

    let src = denoise_plus(&working, params.toroidal, cancel)
        .ok_or_else(|| "Auto-trace cancelled.".to_string())?;

    let (w, h) = (src.width() as usize, src.height() as usize);
    if w == 0 || h == 0 {
        return Err("Empty input image.".to_string());
    }
    let n = w * h;
    let colors: Vec<[u8; 3]> = src.pixels().map(|p| [p[0], p[1], p[2]]).collect();
    let raw_colors: Vec<[u8; 3]> = working.pixels().map(|p| [p[0], p[1], p[2]]).collect();
    let alpha: Vec<u8> = working.pixels().map(|p| p[3]).collect();

    let edges = Edges::find(&raw_colors, &alpha, w, h, cancel)
        .ok_or_else(|| "Auto-trace cancelled.".to_string())?;

    let black_white = mode == AutoTraceMode::LineArt;
    let bw_thresh = if black_white {
        otsu_luma_threshold(&colors, &alpha)
    } else {
        128.0
    };

    let mut palette: Vec<[u8; 3]> = if black_white {
        vec![[0, 0, 0], [255, 255, 255]]
    } else {
        art_palette(&src, params.max_colors, cancel)
            .ok_or_else(|| "Auto-trace cancelled.".to_string())?
    };

    let mut labels = vec![LABEL_NONE; n];
    par_chunks(&mut labels, w * 32, |start, part| {
        if cancelled(cancel) {
            return;
        }
        for (k, at) in part.iter_mut().enumerate() {
            let idx = start + k;
            if alpha[idx] < 128 {
                *at = LABEL_NONE;
            } else if black_white {
                *at = if luma_rgb(colors[idx]) <= bw_thresh {
                    0
                } else {
                    1
                };
            } else {
                *at = nearest(&palette, colors[idx]);
            }
        }
    });

    if cancelled(cancel) {
        return Err("Auto-trace cancelled.".to_string());
    }

    if !black_white {
        palette = merge_split_colors(&mut labels, w, h, palette, &colors);
        for _ in 0..4 {
            let before = labels.clone();
            palette = merge_near_colors(
                &mut labels,
                w,
                h,
                palette,
                &colors,
                near_reach(params.detail),
            );
            if labels == before || cancelled(cancel) {
                break;
            }
        }
        snap_to_commonest(&labels, &colors, &mut palette);
    }

    let palette = compact_palette(&mut labels, palette);
    settle_edges(&mut labels, w, h, &palette, &colors, cancel);
    dissolve_fringes_of(
        &mut labels,
        w,
        h,
        &palette,
        &colors,
        FRINGE_WIDTH * enlarged,
        cancel,
    )
    .ok_or_else(|| "Auto-trace cancelled.".to_string())?;

    {
        let mut used = vec![false; palette.len()];
        for &l in &labels {
            if let Some(u) = used.get_mut(l) {
                *u = true;
            }
        }
        let cleaned = labels.clone();
        settle_on_ends(&mut labels, &edges, &raw_colors, &palette, |end, other| {
            let c = raw_colors[end];
            if black_white {
                return (luma_rgb(c) > bw_thresh) as usize;
            }
            let kept = cleaned[end];
            let true_end = palette
                .get(kept)
                .is_some_and(|p| distance2(*p, c) <= END_TRUE * END_TRUE);
            let (x, y) = (end % w, end / w);
            let alike = (y.saturating_sub(1)..=(y + 1).min(h - 1))
                .flat_map(|v| (x.saturating_sub(1)..=(x + 1).min(w - 1)).map(move |u| v * w + u))
                .filter(|j| *j != end && distance2(raw_colors[*j], c) <= END_ALIKE * END_ALIKE)
                .count();
            if true_end && alike >= 2 {
                return kept;
            }
            if enlarged > 1.0 && alike >= 2 && cleaned[other] != kept {
                if let (Some(k), Some(a)) = (palette.get(kept), palette.get(cleaned[other])) {
                    if between(*k, *a, c) {
                        return kept;
                    }
                }
            }
            let around = palette.get(cleaned[other]).copied();
            let on_the_way = |p: [u8; 3]| {
                let Some(a) = around else {
                    return false;
                };
                let Some((d, slack)) = off_segment(c, a, p) else {
                    return false;
                };
                let t = (0..3)
                    .map(|k| (c[k] as f64 - a[k] as f64) * (p[k] as f64 - a[k] as f64))
                    .sum::<f64>()
                    / (distance2(a, p) as f64).max(1.0);
                d <= 2.0 * slack && t >= THIN_SHARE
            };
            let pick_nearest = |way: bool| {
                palette
                    .iter()
                    .enumerate()
                    .filter(|(i, p)| {
                        used[*i]
                            && (!way
                                || (*i != cleaned[other]
                                    && !(true_end && *i == kept)
                                    && on_the_way(**p)))
                    })
                    .min_by_key(|(_, p)| distance2(**p, c))
                    .map(|(i, _)| i)
            };
            pick_nearest(true)
                .or_else(|| true_end.then_some(kept))
                .or_else(|| pick_nearest(false))
                .unwrap_or(kept)
        });
    }

    let area_unit = (enlarged * enlarged).round().max(1.0) as usize;
    let scale_area = |a: usize| {
        if a <= 1 {
            a
        } else {
            (a as f64 * enlarged * enlarged).round().max(2.0) as usize
        }
    };

    despeckle_of(
        &mut labels,
        w,
        h,
        scale_area(speck_area(params.detail)),
        scale_area(dot_area(params.detail)),
        area_unit,
        &palette,
        cancel,
    );
    if cancelled(cancel) {
        return Err("Auto-trace cancelled.".to_string());
    }

    open_gaps(
        &mut labels,
        w,
        h,
        &palette,
        scale_area(GAP_OPEN_AREA),
        cancel,
    )
    .ok_or_else(|| "Auto-trace cancelled.".to_string())?;

    if !black_white && enlarged > 1.05 {
        join_shades(
            &mut labels,
            w,
            h,
            &palette,
            &raw_colors,
            scale_area(SHADE_AREA),
            cancel,
        )
        .ok_or_else(|| "Auto-trace cancelled.".to_string())?;
    }

    if speck_area(params.detail) > 1 {
        smooth_labels(&mut labels, w, h, cancel)
            .ok_or_else(|| "Auto-trace cancelled.".to_string())?;
    }
    if !black_white && flat_art(&working) {
        full_thin_colors(&mut labels, w, h, &palette);
    }

    let palette = if !black_white {
        consolidate_ciede2000_labels(&mut labels, palette, color_merge.delta_e_threshold())
    } else {
        compact_palette(&mut labels, palette)
    };

    let mut border_counts = vec![0usize; palette.len()];
    let mut border_clear = 0usize;
    for x in 0..w {
        for y in [0, h - 1] {
            let l = labels[y * w + x];
            if l != LABEL_NONE {
                border_counts[l] += 1;
            } else {
                border_clear += 1;
            }
        }
    }
    for y in 0..h {
        for x in [0, w - 1] {
            let l = labels[y * w + x];
            if l != LABEL_NONE {
                border_counts[l] += 1;
            } else {
                border_clear += 1;
            }
        }
    }
    let perimeter_total = 2 * w + 2 * h;
    let exterior_bg: Option<(usize, [u8; 3])> = if mode == AutoTraceMode::Pattern {
        None
    } else {
        border_counts
            .iter()
            .enumerate()
            .filter(|(_, &cnt)| cnt > border_clear && cnt * 5 >= perimeter_total * 2)
            .max_by_key(|(_, &cnt)| cnt)
            .and_then(|(idx, _)| palette.get(idx).copied().map(|rgb| (idx, rgb)))
    };

    if let Some((bg_idx, _)) = exterior_bg {
        spread_background(&mut labels, w, h, bg_idx, &palette, &raw_colors, &edges);
    }

    let hard = hard_edges(&labels, &edges, w, h);
    let soft = if hard {
        0.0
    } else {
        soft_share(softness(&labels, &edges, w, h))
    };
    let fine = scale_for(w, h, enlarged, params.toroidal);
    let mut fine_labels = finer_labels_monotonic(
        &labels,
        &raw_colors,
        &alpha,
        &edges,
        &palette,
        w,
        h,
        fine,
        soft,
        params.toroidal,
        cancel,
    )
    .ok_or_else(|| "Auto-trace cancelled.".to_string())?;

    let (fw, fh) = (w * fine, h * fine);
    if let Some((bg_idx, _)) = exterior_bg {
        clear_border_region(&mut fine_labels, fw, fh, bg_idx);
    }

    let mut boxes = vec![(fw, fh, 0usize, 0usize); palette.len()];
    let mut covers = vec![0usize; palette.len()];
    for (i, &l) in fine_labels.iter().enumerate() {
        if let Some(b) = boxes.get_mut(l) {
            let (x, y) = (i % fw, i / fw);
            *b = (b.0.min(x), b.1.min(y), b.2.max(x), b.3.max(y));
            covers[l] += 1;
        }
    }
    let present: Vec<bool> = boxes.iter().map(|b| b.0 <= b.2).collect();

    let luma: Vec<u32> = palette
        .iter()
        .map(|c| (c[0] as u32 * 299 + c[1] as u32 * 587 + c[2] as u32 * 114) / 1000)
        .collect();

    let mut holes: Vec<Vec<(Vec<u32>, Vec<(usize, usize)>)>> = vec![Vec::new(); palette.len()];
    let order = if !params.underfill_holes {
        let mut ord: Vec<usize> = (0..palette.len()).collect();
        ord.sort_by_key(|&i| luma[i]);
        ord
    } else {
        let mut weight: Vec<Vec<usize>> = vec![vec![0; palette.len()]; palette.len()];
        let mut seen = vec![0usize; palette.len()];
        let min_hole = 2 * fine * fine;
        for ci in 0..palette.len() {
            if !present[ci] {
                continue;
            }
            if cancelled(cancel) {
                return Err("Auto-trace cancelled.".to_string());
            }
            let (x0, y0, x1, y1) = boxes[ci];
            let (cw, ch) = (x1 - x0 + 1, y1 - y0 + 1);
            let label_at = |i: usize| fine_labels[(y0 + i / cw) * fw + x0 + i % cw];
            let own: Vec<bool> = (0..cw * ch).map(|i| label_at(i) == ci).collect();
            for_each_hole(&own, cw, ch, |hole| {
                seen.fill(0);
                for &i in hole {
                    match seen.get_mut(label_at(i)) {
                        Some(v) => *v += 1,
                        None => return,
                    }
                }
                let inner_colours: Vec<(usize, usize)> = if hole.len() < min_hole {
                    Vec::new()
                } else {
                    (0..seen.len())
                        .filter(|&l| seen[l] > 0)
                        .map(|l| (l, seen[l]))
                        .collect()
                };
                for &(l, cnt) in &inner_colours {
                    weight[ci][l] += cnt;
                }
                holes[ci].push((hole.iter().map(|&i| i as u32).collect(), inner_colours));
            });
        }
        let np = palette.len();
        let mut inside: Vec<Vec<bool>> = vec![vec![false; np]; np];
        for a in 0..np {
            for b in 0..np {
                let (ab, ba) = (weight[a][b], weight[b][a]);
                inside[a][b] = ab > 0 && ab * MUTUAL_RATIO > ba;
            }
        }
        stacking_order(&inside, &luma)
    };

    let mut rank = vec![0usize; palette.len()];
    for (k, &ci) in order.iter().enumerate() {
        rank[ci] = k;
    }

    let flat_palette: Vec<Option<[f32; 3]>> = palette
        .iter()
        .map(|c| Some([c[0] as f32, c[1] as f32, c[2] as f32]))
        .collect();

    let faithful = faithful_fit::Faithful {
        k: fine as f64,
        tolerance: params.faithful_tolerance_px,
        corner: params.corner_deg.to_radians(),
        scale: enlarged.max(1.0),
    };

    let keep_frame_straight = mode == AutoTraceMode::Pattern || !remove_bg;
    let shared = SharedBorders::build(
        &fine_labels,
        fw,
        fh,
        &faithful,
        &raw_colors,
        w,
        h,
        &flat_palette,
        &covers,
        keep_frame_straight,
        cancel,
    )
    .ok_or_else(|| "Auto-trace cancelled.".to_string())?;

    // Map fine pixel coordinates (Y down) into Document page mm space (Y UP, origin bottom-left)
    let px_to_mm = PT_TO_MM / (fine as f64);
    let page_w_mm = (fw as f64) * px_to_mm;
    let page_h_mm = (fh as f64) * px_to_mm;
    let to_mm = Affine::new([px_to_mm, 0.0, 0.0, -px_to_mm, 0.0, page_h_mm]);
    let declared_size = Size::new(page_w_mm, page_h_mm);

    let mut ids = IdSource::default();
    let mut traced_shapes: Vec<Shape> = Vec::new();

    if !remove_bg {
        if let Some((_, bg_rgb)) = exterior_bg {
            let mut bg_rect = BezPath::new();
            bg_rect.move_to(Point::new(0.0, 0.0));
            bg_rect.line_to(Point::new(page_w_mm, 0.0));
            bg_rect.line_to(Point::new(page_w_mm, page_h_mm));
            bg_rect.line_to(Point::new(0.0, page_h_mm));
            bg_rect.close_path();

            let mut bg_shape = Shape::new(
                ShapeId(ids.next()),
                ShapeKind::Path {
                    path: bg_rect,
                    closed: true,
                },
            );
            bg_shape.fill = Fill::Solid(Color::rgb8(bg_rgb[0], bg_rgb[1], bg_rgb[2]));
            bg_shape.stroke = None;
            bg_shape.opacity = 1.0;
            bg_shape.fill_rule = FillRule::NonZero;
            traced_shapes.push(bg_shape);
        }
    }

    for ci in order {
        if !present[ci] {
            continue;
        }
        if cancelled(cancel) {
            return Err("Auto-trace cancelled.".to_string());
        }
        let (x0, y0, x1, y1) = boxes[ci];
        let (cw, ch) = (x1 - x0 + 1, y1 - y0 + 1);
        let label_at = |i: usize| fine_labels[(y0 + i / cw) * fw + x0 + i % cw];
        let mut mask: Vec<bool> = (0..cw * ch).map(|i| label_at(i) == ci).collect();

        if params.underfill_holes {
            for (pixels, inner_colours) in &holes[ci] {
                let below: usize = inner_colours
                    .iter()
                    .filter(|(l, _)| rank[*l] <= rank[ci])
                    .map(|(_, cnt)| *cnt)
                    .sum();
                if below * BLOTS_SHARE <= pixels.len() {
                    for &i in pixels {
                        mask[i as usize] = true;
                    }
                }
            }
        }

        let path = shared
            .rings(&mask, (x0, y0), cw, ch, cancel)
            .ok_or_else(|| "Auto-trace cancelled.".to_string())?;
        if path.elements().is_empty() {
            continue;
        }

        let mm_path = to_mm * path;
        let rgb = palette[ci];
        let mut shape = Shape::new(
            ShapeId(ids.next()),
            ShapeKind::Path {
                path: mm_path,
                closed: true,
            },
        );
        shape.fill = Fill::Solid(Color::rgb8(rgb[0], rgb[1], rgb[2]));
        shape.stroke = None;
        shape.opacity = 1.0;
        shape.fill_rule = FillRule::EvenOdd;
        traced_shapes.push(shape);
    }

    if traced_shapes.is_empty() {
        return Err("No vector shapes could be traced from image.".to_string());
    }

    let align_box =
        if remove_bg && mode != AutoTraceMode::Pattern && page_w_mm > 0.0 && page_h_mm > 0.0 {
            let union_bounds = traced_shapes
                .iter()
                .map(|s| s.bounds())
                .filter(|b| {
                    b.width().is_finite()
                        && b.height().is_finite()
                        && (b.width() > 0.0 || b.height() > 0.0)
                })
                .reduce(|a, b| a.union(b));
            if let Some(bb) = union_bounds {
                let nx = (bb.x0 / page_w_mm).clamp(0.0, 1.0);
                let ny = ((page_h_mm - bb.y1) / page_h_mm).clamp(0.0, 1.0);
                let nw = (bb.width() / page_w_mm).clamp(0.01, 1.0 - nx);
                let nh = (bb.height() / page_h_mm).clamp(0.01, 1.0 - ny);
                [nx, ny, nw, nh]
            } else {
                [0.0, 0.0, 1.0, 1.0]
            }
        } else {
            [0.0, 0.0, 1.0, 1.0]
        };

    let (doc, stats) = optimize_vector_shapes_with_options(
        traced_shapes,
        declared_size,
        mode.optimizer_mode(),
        color_merge,
        true,
        min_size_pt,
        true,
        true,
        &mut ids,
    )?;
    Ok((doc, stats, align_box))
}

#[allow(clippy::too_many_arguments)]
pub fn auto_trace_image_to_document_with_engine(
    orig: &DynamicImage,
    mode: AutoTraceMode,
    color_merge: ColorMergePreset,
    remove_bg: bool,
    ai_enhance: bool,
    ai_engine: Option<&(PathBuf, PathBuf)>,
    min_size_pt: f64,
    cancel: Option<&AtomicBool>,
) -> Result<(Document, VectorOptimizeStats), String> {
    let (doc, stats, _) = auto_trace_image_to_document_with_align(
        orig,
        mode,
        color_merge,
        remove_bg,
        ai_enhance,
        ai_engine,
        min_size_pt,
        cancel,
    )?;
    Ok((doc, stats))
}

#[allow(clippy::too_many_arguments)]
fn trace_single_raster_to_eps(
    input_path: &Path,
    eps_path: &Path,
    mode: AutoTraceMode,
    color_merge: ColorMergePreset,
    remove_bg: bool,
    ai_enhance: bool,
    ai_engine: Option<&(PathBuf, PathBuf)>,
    min_size_pt: f64,
    cancel: Option<&AtomicBool>,
) -> Result<VectorOptimizeStats, String> {
    let orig = image::open(input_path).map_err(|e| format!("Open image failed: {e}"))?;
    let (doc, stats) = auto_trace_image_to_document_with_engine(
        &orig,
        mode,
        color_merge,
        remove_bg,
        ai_enhance,
        ai_engine,
        min_size_pt,
        cancel,
    )?;

    let eps_content = tracedraw_io::eps::page_to_eps(&doc, 0);
    if eps_content.trim().is_empty() {
        return Err("Empty EPS output generated.".to_string());
    }

    if let Some(parent) = eps_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Create output dir failed: {e}"))?;
    }
    let tmp_path = eps_path.with_extension("eps.tmp");
    std::fs::write(&tmp_path, eps_content.as_bytes())
        .map_err(|e| format!("Write EPS failed: {e}"))?;
    std::fs::rename(&tmp_path, eps_path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        format!("Finalize EPS failed: {e}")
    })?;

    Ok(stats)
}

fn encode_before_preview_data_url_full_res(
    path: &Path,
    orig: &DynamicImage,
) -> Result<String, String> {
    let (w, h) = orig.dimensions();
    if w <= 4096 && h <= 4096 {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let mime = match ext.as_str() {
            "png" => Some("image/png"),
            "jpg" | "jpeg" => Some("image/jpeg"),
            "webp" => Some("image/webp"),
            _ => None,
        };
        if let Some(mime_type) = mime {
            if let Ok(raw) = std::fs::read(path) {
                let b64 = base64::engine::general_purpose::STANDARD.encode(&raw);
                return Ok(format!("data:{mime_type};base64,{b64}"));
            }
        }
    }
    let preview = if w.max(h) > 4096 {
        orig.resize(4096, 4096, FilterType::Triangle)
    } else {
        orig.clone()
    };
    let mut png_bytes = Vec::new();
    preview
        .write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
        .map_err(|e| format!("Encode preview failed: {e}"))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&png_bytes);
    Ok(format!("data:image/png;base64,{b64}"))
}

// =============================================================================
// Tauri Commands
// =============================================================================

#[tauri::command]
pub fn pick_auto_trace_files() -> Result<AutoTraceScanResult, String> {
    let picked = rfd::FileDialog::new()
        .set_title("Select Images to Auto-Trace to EPS")
        .add_filter("Raster Images", &["png", "jpg", "jpeg", "webp"])
        .pick_files()
        .unwrap_or_default();

    let supported: Vec<&PathBuf> = picked.iter().filter(|p| is_supported_raster(p)).collect();
    let files: Vec<String> = supported
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let items: Vec<AutoTraceItemMeta> = supported
        .iter()
        .map(|p| inspect_auto_trace_meta(p))
        .collect();

    let default_output_dir = supported
        .first()
        .and_then(|p| p.parent())
        .map(|parent| parent.join("AutoTrace_EPS").to_string_lossy().into_owned());

    let total = files.len();
    Ok(AutoTraceScanResult {
        files,
        items,
        total,
        default_output_dir,
    })
}

#[tauri::command]
pub fn resolve_dropped_auto_trace_paths(
    paths: Vec<String>,
    recursive: bool,
) -> Result<AutoTraceScanResult, String> {
    let resolved = expand_paths_to_rasters(&paths, recursive);
    let default_output_dir = paths.first().and_then(|first| {
        let p = PathBuf::from(first.trim());
        if p.is_dir() {
            Some(p.join("AutoTrace_EPS").to_string_lossy().into_owned())
        } else {
            p.parent()
                .map(|parent| parent.join("AutoTrace_EPS").to_string_lossy().into_owned())
        }
    });
    let total = resolved.len();
    let items: Vec<AutoTraceItemMeta> = resolved
        .iter()
        .map(|p| inspect_auto_trace_meta(p))
        .collect();
    let files = resolved
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    Ok(AutoTraceScanResult {
        files,
        items,
        total,
        default_output_dir,
    })
}

#[tauri::command]
pub fn scan_auto_trace_images(
    input_dir: String,
    recursive: bool,
) -> Result<AutoTraceScanResult, String> {
    let dir = PathBuf::from(input_dir.trim());
    if !dir.is_dir() {
        return Err("Input folder does not exist.".to_string());
    }
    let mut paths = Vec::new();
    collect_rasters_recursive(&dir, recursive, &mut paths);
    paths.sort_by(|a, b| {
        a.to_string_lossy()
            .to_ascii_lowercase()
            .cmp(&b.to_string_lossy().to_ascii_lowercase())
    });
    let total = paths.len();
    let items: Vec<AutoTraceItemMeta> = paths.iter().map(|p| inspect_auto_trace_meta(p)).collect();
    let files = paths
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let default_output_dir = Some(dir.join("AutoTrace_EPS").to_string_lossy().into_owned());
    Ok(AutoTraceScanResult {
        files,
        items,
        total,
        default_output_dir,
    })
}

#[tauri::command]
pub fn cancel_auto_trace_batch<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let state = app.state::<AutoTraceState>();
    state.cancel_requested.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn preview_auto_trace_audit<R: Runtime>(
    app: AppHandle<R>,
    input_path: String,
    mode: Option<String>,
    color_merge: Option<String>,
    remove_bg: Option<bool>,
    ai_enhance: Option<bool>,
    tracer_engine: Option<String>,
) -> Result<AutoTraceAuditPreview, String> {
    let _engine_id = tracer_engine.unwrap_or_else(default_tracer_engine);
    tauri::async_runtime::spawn_blocking(move || {
        let path = PathBuf::from(input_path.trim());
        if !is_supported_raster(&path) {
            return Err("Selected file is not a supported raster image.".to_string());
        }
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "image.png".to_string());

        let parsed_mode = AutoTraceMode::from_str_lossy(mode.as_deref().unwrap_or("logo-mascot"));
        let parsed_merge =
            ColorMergePreset::from_str_lossy(color_merge.as_deref().unwrap_or("smart"));
        let parsed_remove_bg = remove_bg.unwrap_or(false);
        let parsed_ai_enhance = ai_enhance.unwrap_or(true);

        let cancel_dummy = AtomicBool::new(false);
        let engine = if parsed_ai_enhance {
            ensure_autotrace_illustration_engine(&app, &cancel_dummy)
                .ok()
                .or_else(find_installed_autotrace_illustration_engine)
        } else {
            None
        };

        let orig = image::open(&path).map_err(|e| format!("Open image failed: {e}"))?;
        let (before_width, before_height) = orig.dimensions();
        let before_data_url = encode_before_preview_data_url_full_res(&path, &orig)?;
        let (after_doc, stats, align_box) = auto_trace_image_to_document_with_align(
            &orig,
            parsed_mode,
            parsed_merge,
            parsed_remove_bg,
            parsed_ai_enhance,
            engine.as_ref(),
            DEFAULT_MIN_SIZE_PT,
            None,
        )?;
        let after_svg = tracedraw_io::svg::page_to_svg(&after_doc, 0);
        let (after_viewbox, after_nodes) = extract_doc_node_points(&after_doc);

        Ok(AutoTraceAuditPreview {
            file_name,
            before_data_url,
            before_width,
            before_height,
            after_svg,
            after_viewbox,
            after_nodes,
            align_box,
            stats,
        })
    })
    .await
    .map_err(|e| format!("Auto-trace preview task failed: {e}"))?
}

#[tauri::command]
pub fn start_auto_trace_batch<R: Runtime>(
    app: AppHandle<R>,
    request: AutoTraceBatchRequest,
) -> Result<AutoTraceStartResponse, String> {
    let input_dir_opt = request
        .input_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    let files: Vec<PathBuf> = if !request.files.is_empty() {
        expand_paths_to_rasters(&request.files, request.recursive)
    } else if let Some(ref dir) = input_dir_opt {
        if !dir.is_dir() {
            return Err("Input folder does not exist.".to_string());
        }
        let mut found = Vec::new();
        collect_rasters_recursive(dir, request.recursive, &mut found);
        found.sort_by(|a, b| {
            a.to_string_lossy()
                .to_ascii_lowercase()
                .cmp(&b.to_string_lossy().to_ascii_lowercase())
        });
        found
    } else {
        return Err("Please select at least one image file or folder.".to_string());
    };

    if files.is_empty() {
        return Err("No supported images (.png, .jpg, .webp) found.".to_string());
    }

    let output_dir = if !request.output_dir.trim().is_empty() {
        PathBuf::from(request.output_dir.trim())
    } else if let Some(ref dir) = input_dir_opt {
        dir.join("AutoTrace_EPS")
    } else if let Some(parent) = files[0].parent() {
        parent.join("AutoTrace_EPS")
    } else {
        return Err("Output folder is required.".to_string());
    };

    std::fs::create_dir_all(&output_dir)
        .map_err(|e| format!("Cannot create output folder: {e}"))?;

    let state = app.state::<AutoTraceState>();
    if state
        .running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("An auto-trace batch is already running.".to_string());
    }
    state.cancel_requested.store(false, Ordering::SeqCst);

    let total_files = files.len();
    let mode = AutoTraceMode::from_str_lossy(&request.mode);
    let color_merge = ColorMergePreset::from_str_lossy(&request.color_merge);
    let _tracer_engine = request.tracer_engine.clone();
    let remove_bg = request.remove_bg;
    let ai_enhance = request.ai_enhance;
    let output_dir_str = output_dir.to_string_lossy().into_owned();
    let running_flag = Arc::clone(&state.running);
    let cancel_flag = Arc::clone(&state.cancel_requested);
    let app_handle = app.clone();

    std::thread::spawn(move || {
        let batch_start = Instant::now();
        let mut succeeded = 0usize;
        let mut failed = 0usize;
        let mut skipped = 0usize;
        let mut is_cancelled = false;
        let mut last_error: Option<String> = None;

        let mut agg_shapes_after = 0usize;
        let mut agg_nodes_after = 0usize;
        let mut agg_colors_after = 0usize;
        let mut agg_backgrounds_solidified = 0usize;
        let mut processed_files: Vec<OptimizedFileRecord> = Vec::new();

        let ai_engine = if ai_enhance {
            let _ = app_handle.emit(
                AUTOTRACE_PROGRESS_EVENT,
                AutoTraceProgressEvent {
                    current: 0,
                    total: total_files,
                    source_path: String::new(),
                    file_name: "Preparing AI Illustration Cleaner…".to_string(),
                    output_path: None,
                    output_size: None,
                    status: "info".to_string(),
                    message: "Preparing AI Illustration Cleaner…".to_string(),
                    duration_ms: 0,
                    stats: None,
                },
            );
            ensure_autotrace_illustration_engine(&app_handle, &cancel_flag)
                .ok()
                .or_else(find_installed_autotrace_illustration_engine)
        } else {
            None
        };

        for (idx, img_path) in files.iter().enumerate() {
            if cancel_flag.load(Ordering::SeqCst) {
                is_cancelled = true;
                break;
            }

            let file_start = Instant::now();
            let rel = if request.preserve_structure {
                input_dir_opt
                    .as_ref()
                    .and_then(|dir| img_path.strip_prefix(dir).ok())
                    .unwrap_or_else(|| Path::new(img_path.file_name().unwrap_or_default()))
            } else {
                Path::new(img_path.file_name().unwrap_or_default())
            };
            let mut eps_path = output_dir.join(rel);
            eps_path.set_extension("eps");

            let source_path_str = img_path.to_string_lossy().into_owned();
            let display_name = rel.to_string_lossy().into_owned();

            if !request.overwrite_existing && eps_path.exists() {
                skipped += 1;
                let existing_size = std::fs::metadata(&eps_path).map(|m| m.len()).ok();
                let _ = app_handle.emit(
                    AUTOTRACE_PROGRESS_EVENT,
                    AutoTraceProgressEvent {
                        current: idx + 1,
                        total: total_files,
                        source_path: source_path_str,
                        file_name: display_name,
                        output_path: Some(eps_path.to_string_lossy().into_owned()),
                        output_size: existing_size,
                        status: "skipped".to_string(),
                        message: "Skipped (EPS exists)".to_string(),
                        duration_ms: file_start.elapsed().as_millis() as u64,
                        stats: None,
                    },
                );
                continue;
            }

            let _ = app_handle.emit(
                AUTOTRACE_PROGRESS_EVENT,
                AutoTraceProgressEvent {
                    current: idx,
                    total: total_files,
                    source_path: source_path_str.clone(),
                    file_name: if ai_enhance {
                        format!("{display_name} (AI Clean + Sub-Pixel Fit)")
                    } else {
                        display_name.clone()
                    },
                    output_path: None,
                    output_size: None,
                    status: "processing".to_string(),
                    message: "Tracing…".to_string(),
                    duration_ms: 0,
                    stats: None,
                },
            );

            match trace_single_raster_to_eps(
                img_path,
                &eps_path,
                mode,
                color_merge,
                remove_bg,
                ai_enhance,
                ai_engine.as_ref(),
                request.min_size_pt,
                Some(&cancel_flag),
            ) {
                Ok(stats) => {
                    succeeded += 1;
                    agg_shapes_after += stats.shapes_after;
                    agg_nodes_after += stats.nodes_after;
                    agg_colors_after += stats.colors_count;
                    if stats.background_solidified {
                        agg_backgrounds_solidified += 1;
                    }

                    let out_size = std::fs::metadata(&eps_path).map(|m| m.len()).ok();
                    if request.move_originals
                        && !cancel_flag.load(Ordering::SeqCst)
                        && eps_path != *img_path
                        && eps_path.is_file()
                    {
                        let _ = std::fs::remove_file(img_path);
                    }

                    let msg = format!(
                        "{:.0}×{:.0} pt · {} colors · {} nodes",
                        stats.width_pt, stats.height_pt, stats.colors_count, stats.nodes_after
                    );
                    processed_files.push(OptimizedFileRecord {
                        file_name: display_name.clone(),
                        input_path: source_path_str.clone(),
                        output_path: eps_path.to_string_lossy().into_owned(),
                        stats: stats.clone(),
                    });
                    let _ = app_handle.emit(
                        AUTOTRACE_PROGRESS_EVENT,
                        AutoTraceProgressEvent {
                            current: idx + 1,
                            total: total_files,
                            source_path: source_path_str,
                            file_name: display_name,
                            output_path: Some(eps_path.to_string_lossy().into_owned()),
                            output_size: out_size,
                            status: "ok".to_string(),
                            message: msg,
                            duration_ms: file_start.elapsed().as_millis() as u64,
                            stats: Some(stats),
                        },
                    );
                }
                Err(err) => {
                    if cancel_flag.load(Ordering::SeqCst) {
                        is_cancelled = true;
                        break;
                    }
                    failed += 1;
                    last_error = Some(err.clone());
                    let _ = app_handle.emit(
                        AUTOTRACE_PROGRESS_EVENT,
                        AutoTraceProgressEvent {
                            current: idx + 1,
                            total: total_files,
                            source_path: source_path_str,
                            file_name: display_name,
                            output_path: None,
                            output_size: None,
                            status: "error".to_string(),
                            message: err,
                            duration_ms: file_start.elapsed().as_millis() as u64,
                            stats: None,
                        },
                    );
                }
            }
        }

        running_flag.store(false, Ordering::SeqCst);
        let _ = app_handle.emit(
            AUTOTRACE_DONE_EVENT,
            AutoTraceDoneEvent {
                total: total_files,
                succeeded,
                failed,
                skipped,
                cancelled: is_cancelled,
                output_dir: output_dir.to_string_lossy().into_owned(),
                total_ms: batch_start.elapsed().as_millis() as u64,
                shapes_after: agg_shapes_after,
                nodes_after: agg_nodes_after,
                colors_after: agg_colors_after,
                backgrounds_solidified: agg_backgrounds_solidified,
                mode: mode.as_str().to_string(),
                color_merge: color_merge.as_str().to_string(),
                remove_bg,
                ai_enhance,
                last_error,
                files: processed_files,
            },
        );
    });

    Ok(AutoTraceStartResponse {
        total_files,
        output_dir: output_dir_str,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn render_doc_to_rgba(doc: &Document, out_w: u32) -> RgbaImage {
        let page = &doc.pages[0];
        let pw_mm = page.size.width.max(1e-3);
        let ph_mm = page.size.height.max(1e-3);
        let out_h = ((out_w as f64 * ph_mm / pw_mm).round() as u32).max(1);
        let ss = 2usize;
        let sw = out_w as usize * ss;
        let sh = out_h as usize * ss;
        let sx = sw as f64 / pw_mm;
        let sy = sh as f64 / ph_mm;

        let mut buf = vec![[0u8; 4]; sw * sh];
        let mut edges: Vec<(f64, f64, f64, f64, i32)> = Vec::new();
        let mut xs: Vec<(f64, i32)> = Vec::new();

        for shape in &page.layers[0].shapes {
            let ShapeKind::Path { path, .. } = &shape.kind else {
                continue;
            };
            let Fill::Solid(color) = shape.fill else {
                continue;
            };
            let [cr, cg, cb] = color.to_rgb8();
            let even_odd = shape.fill_rule == FillRule::EvenOdd;

            let mapped = Affine::new([sx, 0.0, 0.0, -sy, 0.0, sh as f64]) * path.clone();
            edges.clear();
            let mut cur = Point::ZERO;
            let mut start = Point::ZERO;
            let mut y_min = sh as f64;
            let mut y_max = 0.0f64;

            let mut push_seg = |a: Point, b: Point| {
                if (a.y - b.y).abs() < 1e-9 {
                    return;
                }
                y_min = y_min.min(a.y.min(b.y));
                y_max = y_max.max(a.y.max(b.y));
                if a.y < b.y {
                    edges.push((a.y, b.y, a.x, (b.x - a.x) / (b.y - a.y), 1));
                } else {
                    edges.push((b.y, a.y, b.x, (a.x - b.x) / (a.y - b.y), -1));
                }
            };

            tracedraw_core::geometry::flatten(&mapped, 0.25, &mut |el| match el {
                PathEl::MoveTo(p) => {
                    cur = p;
                    start = p;
                }
                PathEl::LineTo(p) => {
                    push_seg(cur, p);
                    cur = p;
                }
                PathEl::ClosePath => {
                    push_seg(cur, start);
                    cur = start;
                }
                _ => {}
            });

            if edges.is_empty() {
                continue;
            }
            let r0 = (y_min.floor().max(0.0) as usize).min(sh);
            let r1 = (y_max.ceil().max(0.0) as usize).min(sh);
            for ry in r0..r1 {
                let y = ry as f64 + 0.5;
                xs.clear();
                for &(y0, y1, x0, inv_m, dir) in &edges {
                    if y >= y0 && y < y1 {
                        xs.push((x0 + (y - y0) * inv_m, dir));
                    }
                }
                if xs.len() < 2 {
                    continue;
                }
                xs.sort_by(|a, b| a.0.total_cmp(&b.0));
                if even_odd {
                    for pair in xs.chunks_exact(2) {
                        let c0 = (pair[0].0.round().max(0.0) as usize).min(sw);
                        let c1 = (pair[1].0.round().max(0.0) as usize).min(sw);
                        let row = ry * sw;
                        for cx in c0..c1 {
                            buf[row + cx] = [cr, cg, cb, 255];
                        }
                    }
                } else {
                    let mut w_acc = 0i32;
                    let mut span_start = 0.0f64;
                    for &(x, dir) in &xs {
                        let was_in = w_acc != 0;
                        w_acc += dir;
                        let now_in = w_acc != 0;
                        if !was_in && now_in {
                            span_start = x;
                        } else if was_in && !now_in {
                            let c0 = (span_start.round().max(0.0) as usize).min(sw);
                            let c1 = (x.round().max(0.0) as usize).min(sw);
                            let row = ry * sw;
                            for cx in c0..c1 {
                                buf[row + cx] = [cr, cg, cb, 255];
                            }
                        }
                    }
                }
            }
        }

        let mut img = RgbaImage::new(out_w, out_h);
        for y in 0..out_h as usize {
            for x in 0..out_w as usize {
                let mut sum = [0u32; 4];
                for dy in 0..ss {
                    for dx in 0..ss {
                        let p = buf[(y * ss + dy) * sw + (x * ss + dx)];
                        for c in 0..4 {
                            sum[c] += p[c] as u32;
                        }
                    }
                }
                let div = (ss * ss) as u32;
                img.put_pixel(
                    x as u32,
                    y as u32,
                    Rgba([
                        (sum[0] / div) as u8,
                        (sum[1] / div) as u8,
                        (sum[2] / div) as u8,
                        (sum[3] / div) as u8,
                    ]),
                );
            }
        }
        img
    }

    #[test]
    fn traces_logo_mascot_right_side_up_with_clean_edges_and_unified_colors() {
        let mut img = RgbaImage::from_pixel(120, 120, Rgba([255, 255, 255, 255]));
        for y in 12..26 {
            for x in 45..75 {
                img.put_pixel(x, y, Rgba([220, 25, 35, 255]));
            }
        }
        for y in 34..104 {
            for x in 20..70 {
                img.put_pixel(x, y, Rgba([0x00, 0x01, 0xC8, 255]));
            }
            for x in 70..100 {
                img.put_pixel(x, y, Rgba([0x00, 0x01, 0xAF, 255]));
            }
        }
        for y in 52..86 {
            for x in 40..65 {
                img.put_pixel(x, y, Rgba([0xFE, 0xC6, 0x00, 255]));
            }
            for x in 65..80 {
                img.put_pixel(x, y, Rgba([0xFD, 0xD3, 0x00, 255]));
            }
        }

        let dyn_img = DynamicImage::ImageRgba8(img);
        let (doc, stats) = auto_trace_image_to_document_with_engine(
            &dyn_img,
            AutoTraceMode::LogoMascot,
            ColorMergePreset::Smart,
            false,
            false,
            None,
            DEFAULT_MIN_SIZE_PT,
            None,
        )
        .expect("Auto-trace LogoMascot should succeed");

        let eps = tracedraw_io::eps::page_to_eps(&doc, 0);
        assert!(eps.starts_with("%!PS-Adobe-"));
        assert!(stats.width_pt >= DEFAULT_MIN_SIZE_PT && stats.height_pt >= DEFAULT_MIN_SIZE_PT);
        assert!(stats.background_solidified);
        assert_eq!(stats.colors_count, 4);
        assert_eq!(stats.shapes_after, 4);
        assert!(
            stats.nodes_after <= 24,
            "Faithful DP solver must fit crisp 4-node rectangles, got {} nodes",
            stats.nodes_after
        );

        let rendered = render_doc_to_rgba(&doc, 120);
        let top_crown = rendered.get_pixel(60, 18);
        assert!(top_crown[0] > 190 && top_crown[1] < 60 && top_crown[2] < 60);
        let bottom_shield = rendered.get_pixel(60, 96);
        assert!(bottom_shield[2] > 150 && bottom_shield[0] < 40);
    }

    #[test]
    fn traces_circles_as_exact_four_segment_ovals_and_handles_modes() {
        // Verify algebraic `whole_oval` primitive fits an anti-aliased disc into <= 8 nodes!
        let disc = RgbaImage::from_fn(140, 140, |x, y| {
            let mut cov = 0.0f32;
            for sy in 0..4 {
                for sx in 0..4 {
                    let px = x as f32 + (sx as f32 + 0.5) * 0.25 - 70.0;
                    let py = y as f32 + (sy as f32 + 0.5) * 0.25 - 70.0;
                    if px * px + py * py < 45.0 * 45.0 {
                        cov += 1.0 / 16.0;
                    }
                }
            }
            let v = (255.0 * (1.0 - cov)).round() as u8;
            Rgba([v, v, v, 255])
        });
        let (_disc_doc, disc_stats) = auto_trace_image_to_document_with_engine(
            &DynamicImage::ImageRgba8(disc),
            AutoTraceMode::LineArt,
            ColorMergePreset::Smart,
            true,
            false,
            None,
            DEFAULT_MIN_SIZE_PT,
            None,
        )
        .expect("Circle trace should succeed");
        assert_eq!(disc_stats.shapes_after, 1);
        assert!(
            disc_stats.nodes_after <= 8,
            "Circle must be recognized as a clean 4-node geometric oval, got {} nodes",
            disc_stats.nodes_after
        );

        let mut pat_img = RgbaImage::from_pixel(100, 100, Rgba([245, 239, 230, 255]));
        for y in 15..45 {
            for x in 15..45 {
                pat_img.put_pixel(x, y, Rgba([34, 85, 51, 255]));
            }
        }
        for y in 60..85 {
            for x in 60..85 {
                pat_img.put_pixel(x, y, Rgba([204, 68, 34, 255]));
            }
        }
        let (_pat_doc, pat_stats) = auto_trace_image_to_document_with_engine(
            &DynamicImage::ImageRgba8(pat_img),
            AutoTraceMode::Pattern,
            ColorMergePreset::Smart,
            false,
            false,
            None,
            DEFAULT_MIN_SIZE_PT,
            None,
        )
        .expect("Pattern auto-trace should succeed");
        assert!(!pat_stats.background_solidified);
        assert_eq!(pat_stats.colors_count, 3);
        assert_eq!(pat_stats.shapes_after, 3);
    }

    #[test]
    fn preserves_interior_white_highlights_above_dark_outlines() {
        let mut img = RgbaImage::from_pixel(160, 160, Rgba([255, 255, 255, 255]));
        for y in 24..136 {
            for x in 24..136 {
                img.put_pixel(x, y, Rgba([10, 6, 14, 255]));
            }
        }
        for y in 44..116 {
            for x in 44..116 {
                img.put_pixel(x, y, Rgba([154, 43, 226, 255]));
            }
        }
        for y in 70..90 {
            for x in 70..90 {
                img.put_pixel(x, y, Rgba([255, 255, 255, 255]));
            }
        }

        let (doc, stats) = auto_trace_image_to_document_with_engine(
            &DynamicImage::ImageRgba8(img),
            AutoTraceMode::LogoMascot,
            ColorMergePreset::Smart,
            false,
            false,
            None,
            DEFAULT_MIN_SIZE_PT,
            None,
        )
        .expect("Nested mascot eye highlight should trace cleanly");

        assert!(stats.background_solidified);
        let rendered = render_doc_to_rgba(&doc, 160);
        let eye_star = rendered.get_pixel(80, 80);
        assert!(eye_star[0] > 240 && eye_star[1] > 240 && eye_star[2] > 240);
    }
}
