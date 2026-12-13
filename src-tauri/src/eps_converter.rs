//! Native Rust Microstock Vector Optimizer (SVG → EPS) powered by TraceDraw (`MIT OR Apache-2.0`).
//!
//! Automated 8-step microstock curator pipeline:
//! 1. Ungroup & Convert to Curves (flattens groups/clip frames, strips hidden bitmaps, pure cubic curves)
//! 2. Remove Outlines & Ghost Paths (sets stroke = none, drops invisible/empty paths, flattens opacity for EPS-10)
//! 3. Resize Proportional to 2100 pt shortest side & fit artboard to (0, 0)
//! 4. Clean Stray Micro-Objects (< 1.5 pt W & H or degenerate zero-area subpaths) + Re-fit artboard
//! 5. Close All Open Paths (`ClosePath`) & Remove Identical Duplicate Objects
//! 6. Z-Order Safe Group, Combine & Weld by Color (prevents layer inversions & EvenOdd overlap holes)
//! 7. Standard Reduce Nodes per Color (TraceDraw Bezier tolerance fitting, preserving crisp corners)
//! 8. Export Clean EPS + On-Demand Visual Audit (Before/After SVG & Wireframe inspection)

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tracedraw_core::document::{Shape, ShapeKind};
use tracedraw_core::geometry::{
    Affine, BezPath, CubicBez, ParamCurve, PathEl, Point, Rect, Shape as KurboShape, Size, Vec2,
};
use tracedraw_core::id::IdSource;
use tracedraw_core::nodes;
use tracedraw_core::shaping::{self, FillRule, Op};
use tracedraw_core::{Color, Document, Fill};

pub const CONVERTER_PROGRESS_EVENT: &str = "stockstudio-converter-progress";
pub const CONVERTER_DONE_EVENT: &str = "stockstudio-converter-done";
pub const DEFAULT_MIN_SIZE_PT: f64 = 2100.0;
const PT_TO_MM: f64 = 25.4 / 72.0;
/// Micro-debris threshold on a 2100 pt artboard (1.5 pt ≈ 0.529 mm).
const STRAY_THRESHOLD_PT: f64 = 1.5;
/// Seam-locked deviation tolerance on a 2100 pt artboard (0.08 pt ≈ 0.028 mm, < 0.12 px at 3000 px).
/// Keeps unbacked butt-joint color boundaries locked with zero hairline gaps even at high zoom.
const REDUCE_NODES_SEAM_TOLERANCE_PT: f64 = 0.08;
/// Optimal 1-click Reduce Nodes tolerance on free & backed contours (0.50 pt ≈ 0.176 mm on 2100 pt).
/// Matches interactive "Remove nodes that barely change the curve" while preserving sharp corners.
const REDUCE_NODES_FREE_TOLERANCE_PT: f64 = 0.50;
/// Maximum control-point distance to chord (mm) for demoting a degenerate flat CubicBez to a LineTo.
const FLAT_CUBIC_TOL_MM: f64 = 0.022;
/// Micro-step fusion threshold (mm) for zero/near-zero duplicate anchor jitter.
const MICRO_SEGMENT_MM: f64 = 0.015;
/// Proximity radius (mm) for detecting shared boundaries with adjacent color shapes.
const SEAM_PROXIMITY_MM: f64 = 0.28;
/// Half-width normal probe (mm) to verify continuous overlap/underlap coverage across a boundary.
const SEAM_COVER_MARGIN_MM: f64 = 0.20;
/// Cosine of 28° deflection threshold: real corners sharper than 28° stay locked during smooth pass.
const SHARP_CORNER_COS: f64 = 0.8829476;
/// Minimum adjacent chord length (mm) to treat a sharp bend as an intentional corner rather than a jag.
const MIN_CORNER_LEG_MM: f64 = 0.42;
/// Quantization step (mm) for duplicate subpath detection (~0.14 pt).
const DUPLICATE_QUANT_MM: f64 = 0.05;
/// Guard for geometric boolean weld on dense clusters (fast with binary tree-reduction + onto_sources).
const MAX_WELD_ELEMENTS: usize = 25_000;
/// Safety padding (mm) around closed subpath bounding boxes for exact winding culling.
const SUBPATH_BBOX_EPS_MM: f64 = 1e-5;
/// Flattening tolerance (mm) for exact boundary-crossing pre-filtering before boolean Intersect.
const OVERLAP_FLAT_TOL_MM: f64 = 0.05;
/// Half-pad (mm) around flattened boundary segments (`> OVERLAP_FLAT_TOL_MM`) for 2D grid cells.
const OVERLAP_SEG_PAD_MM: f64 = 0.06;
/// Max segment-to-segment distance (`>= 2 * OVERLAP_FLAT_TOL_MM`) for candidate boundary crossings.
const OVERLAP_SEG_PROXIMITY_MM: f64 = 0.12;
/// Max butt-joint / SVG-rounding micro-gap (mm) between same-color boundaries to stitch & weld (~0.22 pt).
const SAME_COLOR_SEAM_MAX_GAP_MM: f64 = 0.08;
/// Min 1D parallel overlap span (mm) on a segment pair to flag a butt-joint seam (rejects 0-area corner touches).
const SAME_COLOR_SEAM_MIN_SEG_SPAN_MM: f64 = 0.04;
/// Min cumulative shared seam length (mm) between two same-color shapes required to weld a butt-joint seam.
const SAME_COLOR_SEAM_MIN_TOTAL_SPAN_MM: f64 = 0.12;
/// Fine flattening tolerance (mm, `<= shaping::TOL = 0.02`) used only on confirmed butt-joint seam pairs.
const SAME_COLOR_SEAM_FINE_FLAT_TOL_MM: f64 = 0.015;
/// Internal sentinel returned when a running batch is cancelled mid-file by the user.
const CANCELLED_ERR: &str = "__STOCKSTUDIO_CANCELLED__";

#[inline]
fn check_cancelled(cancel_flag: Option<&AtomicBool>) -> Result<(), String> {
    if cancel_flag.is_some_and(|f| f.load(Ordering::Relaxed)) {
        Err(CANCELLED_ERR.to_string())
    } else {
        Ok(())
    }
}

pub struct ConverterState {
    running: Arc<AtomicBool>,
    cancel_requested: Arc<AtomicBool>,
}

impl Default for ConverterState {
    fn default() -> Self {
        Self {
            running: Arc::new(AtomicBool::new(false)),
            cancel_requested: Arc::new(AtomicBool::new(false)),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum VectorOptimizerMode {
    #[default]
    LogoMascot,
    Pattern,
}

impl VectorOptimizerMode {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "pattern" => Self::Pattern,
            _ => Self::LogoMascot,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::LogoMascot => "logo-mascot",
            Self::Pattern => "pattern",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ColorMergePreset {
    #[default]
    Smart,
    Medium,
    Strong,
}

impl ColorMergePreset {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "medium" => Self::Medium,
            "strong" | "aggressive" => Self::Strong,
            _ => Self::Smart,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Smart => "smart",
            Self::Medium => "medium",
            Self::Strong => "strong",
        }
    }

    /// Perceptual CIEDE2000 (`ΔE₀₀`) threshold relative to area-dominant palette anchors.
    pub fn delta_e_threshold(self) -> f64 {
        match self {
            Self::Smart => 5.5,
            Self::Medium => 8.5,
            Self::Strong => 12.5,
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct ConvertBatchRequest {
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub input_dir: Option<String>,
    pub output_dir: String,
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default = "default_color_merge")]
    pub color_merge: String,
    #[serde(default = "default_true")]
    pub recursive: bool,
    #[serde(default = "default_true")]
    pub up_size: bool,
    #[serde(default = "default_min_size_pt")]
    pub min_size_pt: f64,
    #[serde(default = "default_true")]
    pub remove_outlines: bool,
    #[serde(default = "default_true")]
    pub combine_by_color: bool,
    #[serde(default = "default_true")]
    pub overwrite_existing: bool,
    #[serde(default = "default_true")]
    pub preserve_structure: bool,
    #[serde(default)]
    pub move_originals: bool,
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

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct VectorOptimizeStats {
    pub width_pt: f64,
    pub height_pt: f64,
    pub shapes_before: usize,
    pub shapes_after: usize,
    pub nodes_before: usize,
    pub nodes_after: usize,
    pub stray_removed: usize,
    pub duplicates_removed: usize,
    pub open_paths_closed: usize,
    pub colors_before: usize,
    pub colors_count: usize,
    pub background_solidified: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct OptimizedFileRecord {
    pub file_name: String,
    pub input_path: String,
    pub output_path: String,
    pub stats: VectorOptimizeStats,
}

#[derive(Clone, Debug, Serialize)]
pub struct VectorAuditPreview {
    pub file_name: String,
    pub before_svg: String,
    pub after_svg: String,
    pub before_viewbox: [f64; 2],
    pub after_viewbox: [f64; 2],
    pub before_nodes: Vec<[f64; 2]>,
    pub after_nodes: Vec<[f64; 2]>,
    pub stats: VectorOptimizeStats,
}

#[derive(Clone, Debug, Serialize)]
pub struct ConvertBatchStartResponse {
    pub total_files: usize,
    pub output_dir: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct ConvertProgressEvent {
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
pub struct ConvertDoneEvent {
    pub total: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub skipped: usize,
    pub cancelled: bool,
    pub output_dir: String,
    pub total_ms: u64,
    pub shapes_before: usize,
    pub shapes_after: usize,
    pub nodes_before: usize,
    pub nodes_after: usize,
    pub stray_removed: usize,
    pub duplicates_removed: usize,
    pub open_paths_closed: usize,
    pub colors_before: usize,
    pub colors_after: usize,
    pub backgrounds_solidified: usize,
    pub mode: String,
    pub color_merge: String,
    pub last_error: Option<String>,
    pub files: Vec<OptimizedFileRecord>,
}

#[derive(Clone, Debug, Serialize)]
pub struct SvgItemMeta {
    pub path: String,
    pub file_name: String,
    pub file_size: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct ScanResult {
    pub files: Vec<String>,
    pub items: Vec<SvgItemMeta>,
    pub total: usize,
    pub default_output_dir: Option<String>,
}

fn inspect_svg_meta(path: &Path) -> SvgItemMeta {
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned());
    let file_size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    SvgItemMeta {
        path: path.to_string_lossy().into_owned(),
        file_name,
        file_size,
    }
}

fn is_svg_file(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("svg"))
            .unwrap_or(false)
}

fn collect_svg_files_recursive(dir: &Path, recursive: bool, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if recursive {
                collect_svg_files_recursive(&path, true, out);
            }
        } else if is_svg_file(&path) {
            out.push(path);
        }
    }
}

pub fn scan_svg_paths(input_dir: &Path, recursive: bool) -> Vec<PathBuf> {
    let mut files = Vec::new();
    if input_dir.is_dir() {
        collect_svg_files_recursive(input_dir, recursive, &mut files);
    }
    files.sort_by(|a, b| {
        a.to_string_lossy()
            .to_ascii_lowercase()
            .cmp(&b.to_string_lossy().to_ascii_lowercase())
    });
    files
}

fn expand_paths_to_svgs(raw_paths: &[String], recursive: bool) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for raw in raw_paths {
        let p = PathBuf::from(raw.trim());
        if p.is_dir() {
            collect_svg_files_recursive(&p, recursive, &mut files);
        } else if is_svg_file(&p) {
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

fn split_subpaths(path: &BezPath) -> Vec<BezPath> {
    let mut result = Vec::new();
    let mut current: Option<BezPath> = None;

    for el in path.elements() {
        match *el {
            PathEl::MoveTo(p) => {
                if let Some(sub) = current.take() {
                    if !sub.elements().is_empty() {
                        result.push(sub);
                    }
                }
                let mut sub = BezPath::new();
                sub.move_to(p);
                current = Some(sub);
            }
            other => {
                if let Some(sub) = current.as_mut() {
                    sub.push(other);
                }
            }
        }
    }

    if let Some(sub) = current {
        if !sub.elements().is_empty() {
            result.push(sub);
        }
    }
    result
}

fn append_path(target: &mut BezPath, src: &BezPath) {
    for el in src.elements() {
        target.push(*el);
    }
}

fn count_path_nodes(path: &BezPath) -> usize {
    nodes::nodes(path).len()
}

fn subpath_distinct_point_count(sub: &BezPath) -> usize {
    let mut pts: Vec<Point> = Vec::new();
    for el in sub.elements() {
        let p = match *el {
            PathEl::MoveTo(p) | PathEl::LineTo(p) => Some(p),
            PathEl::QuadTo(_, p) | PathEl::CurveTo(_, _, p) => Some(p),
            PathEl::ClosePath => None,
        };
        if let Some(pt) = p {
            if !pts.iter().any(|prev| (*prev - pt).hypot() < 1e-4) {
                pts.push(pt);
            }
        }
    }
    pts.len()
}

fn subpath_is_closed(sub: &BezPath) -> bool {
    matches!(sub.elements().last(), Some(PathEl::ClosePath))
}

fn ensure_subpath_closed(sub: &mut BezPath) -> bool {
    if subpath_is_closed(sub) {
        false
    } else {
        sub.close_path();
        true
    }
}

fn subpath_is_stray(sub: &BezPath, stray_mm: f64) -> bool {
    let bb = sub.bounding_box();
    if !bb.width().is_finite() || !bb.height().is_finite() {
        return true;
    }
    if bb.width() < stray_mm && bb.height() < stray_mm {
        return true;
    }
    let has_curve = sub
        .elements()
        .iter()
        .any(|el| matches!(el, PathEl::CurveTo(..) | PathEl::QuadTo(..)));
    let distinct = subpath_distinct_point_count(sub);
    if !has_curve && distinct < 3 {
        return true;
    }
    if has_curve && distinct < 2 {
        return true;
    }
    false
}

#[derive(Clone, Copy, Debug)]
struct LabColor {
    l: f64,
    a: f64,
    b: f64,
}

fn srgb_to_lab(rgb: [u8; 3]) -> LabColor {
    let to_linear = |ch: u8| -> f64 {
        let u = ch as f64 / 255.0;
        if u <= 0.04045 {
            u / 12.92
        } else {
            ((u + 0.055) / 1.055).powf(2.4)
        }
    };
    let r = to_linear(rgb[0]);
    let g = to_linear(rgb[1]);
    let b = to_linear(rgb[2]);

    // sRGB -> CIE XYZ (D65 2° standard observer)
    let x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
    let y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b;
    let z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883;

    const EPS: f64 = 216.0 / 24389.0; // (6/29)^3
    const KAPPA: f64 = 841.0 / 108.0; // (1/3)*(29/6)^2
    let f = |t: f64| -> f64 {
        if t > EPS {
            t.cbrt()
        } else {
            KAPPA * t + (4.0 / 29.0)
        }
    };

    let fx = f(x);
    let fy = f(y);
    let fz = f(z);

    LabColor {
        l: 116.0 * fy - 16.0,
        a: 500.0 * (fx - fy),
        b: 200.0 * (fy - fz),
    }
}

/// Perceptual color difference `CIEDE2000` (`ΔE₀₀`, Sharma et al. 2005).
/// Accurately matches human eye sensitivity across deep blues (`#0001AF` vs `#0001C8` -> `3.27`),
/// warm yellows (`#FEC600` vs `#FDD300` -> `3.96`), and neutral grays without false merges.
pub fn ciede2000_rgb(c1: [u8; 3], c2: [u8; 3]) -> f64 {
    if c1 == c2 {
        return 0.0;
    }
    let lab1 = srgb_to_lab(c1);
    let lab2 = srgb_to_lab(c2);

    let c1_ab = (lab1.a * lab1.a + lab1.b * lab1.b).sqrt();
    let c2_ab = (lab2.a * lab2.a + lab2.b * lab2.b).sqrt();
    let c_bar = 0.5 * (c1_ab + c2_ab);
    let c_bar7 = c_bar.powi(7);
    let pow25_7 = 25.0_f64.powi(7);
    let g = 0.5 * (1.0 - (c_bar7 / (c_bar7 + pow25_7)).sqrt());

    let a1p = (1.0 + g) * lab1.a;
    let a2p = (1.0 + g) * lab2.a;
    let c1p = (a1p * a1p + lab1.b * lab1.b).sqrt();
    let c2p = (a2p * a2p + lab2.b * lab2.b).sqrt();

    let h1p = if c1p < 1e-9 {
        0.0
    } else {
        lab1.b.atan2(a1p).to_degrees().rem_euclid(360.0)
    };
    let h2p = if c2p < 1e-9 {
        0.0
    } else {
        lab2.b.atan2(a2p).to_degrees().rem_euclid(360.0)
    };

    let dl = lab2.l - lab1.l;
    let dc = c2p - c1p;
    let dhp = if c1p * c2p < 1e-9 {
        0.0
    } else {
        let diff = h2p - h1p;
        if diff.abs() <= 180.0 {
            diff
        } else if diff > 180.0 {
            diff - 360.0
        } else {
            diff + 360.0
        }
    };
    let d_big_h = 2.0 * (c1p * c2p).sqrt() * (dhp * 0.5).to_radians().sin();

    let l_bar = 0.5 * (lab1.l + lab2.l);
    let cp_bar = 0.5 * (c1p + c2p);
    let hp_bar = if c1p * c2p < 1e-9 {
        h1p + h2p
    } else if (h1p - h2p).abs() <= 180.0 {
        0.5 * (h1p + h2p)
    } else if h1p + h2p < 360.0 {
        0.5 * (h1p + h2p + 360.0)
    } else {
        0.5 * (h1p + h2p - 360.0)
    };

    let t = 1.0 - 0.17 * (hp_bar - 30.0).to_radians().cos()
        + 0.24 * (2.0 * hp_bar).to_radians().cos()
        + 0.32 * (3.0 * hp_bar + 6.0).to_radians().cos()
        - 0.20 * (4.0 * hp_bar - 63.0).to_radians().cos();

    let d_theta = 30.0 * (-(((hp_bar - 275.0) / 25.0).powi(2))).exp();
    let cp_bar7 = cp_bar.powi(7);
    let r_c = 2.0 * (cp_bar7 / (cp_bar7 + pow25_7)).sqrt();

    let l_m50_sq = (l_bar - 50.0).powi(2);
    let s_l = 1.0 + (0.015 * l_m50_sq) / (20.0 + l_m50_sq).sqrt();
    let s_c = 1.0 + 0.045 * cp_bar;
    let s_h = 1.0 + 0.015 * cp_bar * t;
    let r_t = -(2.0 * d_theta).to_radians().sin() * r_c;

    let nl = dl / s_l;
    let nc = dc / s_c;
    let nh = d_big_h / s_h;

    (nl * nl + nc * nc + nh * nh + r_t * nc * nh)
        .max(0.0)
        .sqrt()
}

/// Estimates true visual ink area (`mm²`) of a compound path (subtracting interior cutout holes
/// even when subpaths share the same winding direction under EvenOdd fill rule).
fn estimate_visual_ink_area(path: &BezPath, fill_rule: FillRule) -> f64 {
    let indexed = IndexedCompoundPath::new(path);
    if indexed.subs.is_empty() {
        return 0.0;
    }
    if indexed.subs.len() == 1 {
        return indexed.subs[0].1.area().abs();
    }
    let mut total = 0.0f64;
    for (sub_bb, sub) in &indexed.subs {
        let a = sub.area().abs();
        if a <= 1e-6 {
            continue;
        }
        let center = sub_bb.center();
        if indexed.contains_point(center, fill_rule) {
            total += a;
        } else {
            // Subpath surrounds a cutout hole: subtract hole area from outer shell
            total -= a;
        }
    }
    total.abs().max(1e-4)
}

/// Area-Weighted Dominant Palette Quantizer (`CIEDE2000`):
/// Ranks all solid colors in the SVG from largest total ink area to smallest. Each dominant
/// color becomes a locked Palette Anchor; smaller colors within `threshold_de` snap directly
/// to the closest dominant anchor (zero color drift, zero runaway chain-merging across gradients).
/// Returns `(unique_colors_before, unique_colors_after)`.
fn snap_similar_colors_to_dominant_palette(
    curves: &mut Vec<FlattenedCurve>,
    threshold_de: f64,
    duplicates_removed: &mut usize,
) -> (usize, usize) {
    let mut color_stats: HashMap<[u8; 3], (f64, usize, Color)> = HashMap::new();
    for c in curves.iter() {
        if let (Fill::Solid(col), Some(rgb)) = (&c.fill, c.solid_rgb) {
            let area = estimate_visual_ink_area(&c.path, c.fill_rule);
            let entry = color_stats.entry(rgb).or_insert((0.0, 0, *col));
            entry.0 += area;
            entry.1 += 1;
        }
    }

    let colors_before = color_stats.len();
    if colors_before <= 1 || threshold_de <= 0.0 {
        return (colors_before, colors_before);
    }

    let mut ranked: Vec<([u8; 3], f64, usize, Color)> = color_stats
        .into_iter()
        .map(|(rgb, (area, count, col))| (rgb, area, count, col))
        .collect();
    ranked.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| a.0.cmp(&b.0))
    });

    let mut anchors: Vec<([u8; 3], Color)> = Vec::new();
    let mut remap: HashMap<[u8; 3], ([u8; 3], Color)> = HashMap::with_capacity(ranked.len());

    for (rgb, _area, _count, col) in ranked {
        let mut best_match: Option<(usize, f64)> = None;
        for (idx, &(anchor_rgb, _)) in anchors.iter().enumerate() {
            let de = ciede2000_rgb(rgb, anchor_rgb);
            if de <= threshold_de {
                if best_match.map_or(true, |(_, prev_de)| de < prev_de) {
                    best_match = Some((idx, de));
                }
            }
        }

        if let Some((idx, _)) = best_match {
            let (anchor_rgb, anchor_col) = anchors[idx];
            remap.insert(rgb, (anchor_rgb, anchor_col));
        } else {
            anchors.push((rgb, col));
            remap.insert(rgb, (rgb, col));
        }
    }

    let colors_after = anchors.len();
    if colors_after == colors_before {
        return (colors_before, colors_after);
    }

    // Apply palette remap and deduplicate any identical overlapping subpaths that differed only slightly in hex
    let mut seen_after_remap: HashSet<([u8; 3], i64, i64, i64, i64, i64, usize)> = HashSet::new();
    let mut deduped: Vec<FlattenedCurve> = Vec::with_capacity(curves.len());

    for mut curve in std::mem::take(curves) {
        if let Some(orig_rgb) = curve.solid_rgb {
            if let Some(&(target_rgb, target_col)) = remap.get(&orig_rgb) {
                curve.solid_rgb = Some(target_rgb);
                curve.fill = Fill::Solid(target_col);

                let mut kept = BezPath::new();
                for sub in split_subpaths(&curve.path) {
                    let fp = duplicate_fingerprint(target_rgb, &sub);
                    if !seen_after_remap.insert(fp) {
                        *duplicates_removed += 1;
                        continue;
                    }
                    append_path(&mut kept, &sub);
                }
                if kept.elements().is_empty() {
                    continue;
                }
                curve.path = kept;
            }
        }
        deduped.push(curve);
    }
    *curves = deduped;

    (colors_before, colors_after)
}

/// Blends semi-transparent solid RGB colors over white so EPS-10 contains zero unsupported opacity.
fn flatten_solid_opacity(color: Color, opacity: f64) -> Color {
    let a = opacity.clamp(0.0, 1.0);
    if a >= 0.999 {
        return color;
    }
    let [r, g, b] = color.to_rgb8();
    let blend = |ch: u8| -> f32 {
        let v = (ch as f64 / 255.0) * a + (1.0 - a);
        v.clamp(0.0, 1.0) as f32
    };
    Color::Rgb {
        r: blend(r),
        g: blend(g),
        b: blend(b),
    }
}

struct FlattenedCurve {
    fill: Fill,
    solid_rgb: Option<[u8; 3]>,
    opacity: f64,
    fill_rule: FillRule,
    path: BezPath,
}

/// Step 1 & 2: Recursively ungroups all groups/clip-frames, strips embedded bitmaps,
/// converts every vector primitive/text into pure cubic curves, strips outlines,
/// drops ghost/invisible paths, and flattens solid opacity for EPS-10 safety.
fn ungroup_convert_and_strip(
    shapes: Vec<Shape>,
    parent_transform: Affine,
    parent_opacity: f64,
    remove_outlines: bool,
    out: &mut Vec<FlattenedCurve>,
    shapes_before: &mut usize,
    nodes_before: &mut usize,
) {
    for mut shape in shapes {
        if !shape.visible {
            continue;
        }
        let eff_opacity = (parent_opacity * shape.opacity).clamp(0.0, 1.0);
        if eff_opacity <= 0.001 {
            continue;
        }

        match shape.kind {
            ShapeKind::Group { children } => {
                let xform = parent_transform * shape.transform;
                ungroup_convert_and_strip(
                    children,
                    xform,
                    eff_opacity,
                    remove_outlines,
                    out,
                    shapes_before,
                    nodes_before,
                );
            }
            ShapeKind::ClipFrame { contents, .. } => {
                let xform = parent_transform * shape.transform;
                ungroup_convert_and_strip(
                    contents,
                    xform,
                    eff_opacity,
                    remove_outlines,
                    out,
                    shapes_before,
                    nodes_before,
                );
            }
            ShapeKind::Bitmap { .. } => {
                // Drop embedded raster bitmaps so EPS-10 remains 100% pure vector.
                continue;
            }
            _ => {
                if parent_transform != Affine::IDENTITY {
                    shape.transform_by(parent_transform);
                }
                let raw_path = nodes::normalize(&shape.page_path());
                if raw_path.elements().is_empty() {
                    continue;
                }

                *shapes_before += 1;
                *nodes_before += count_path_nodes(&raw_path);

                if remove_outlines {
                    shape.stroke = None;
                }

                // Drop ghost / invisible paths that have no fill after outline removal.
                if matches!(shape.fill, Fill::None) {
                    continue;
                }

                let (fill, solid_rgb, final_opacity) = match shape.fill {
                    Fill::Solid(c) => {
                        let flat_c = flatten_solid_opacity(c, eff_opacity);
                        let rgb = flat_c.to_rgb8();
                        (Fill::Solid(flat_c), Some(rgb), 1.0)
                    }
                    other => (other, None, eff_opacity),
                };

                out.push(FlattenedCurve {
                    fill,
                    solid_rgb,
                    opacity: final_opacity,
                    fill_rule: shape.fill_rule,
                    path: raw_path,
                });
            }
        }
    }
}

fn curves_bounding_box(curves: &[FlattenedCurve]) -> Option<Rect> {
    let mut union: Option<Rect> = None;
    for c in curves {
        let b = c.path.bounding_box();
        if b.width().is_finite() && b.height().is_finite() && (b.width() > 0.0 || b.height() > 0.0)
        {
            union = Some(match union {
                Some(acc) => acc.union(b),
                None => b,
            });
        }
    }
    union
}

/// Scales proportionally so shortest side equals `target_size_pt` (2100 pt) and aligns origin to (0, 0).
fn resize_and_fit_curves(curves: &mut [FlattenedCurve], target_size_pt: f64) -> (f64, f64) {
    let Some(bounds) = curves_bounding_box(curves) else {
        return (0.0, 0.0);
    };
    let w0 = bounds.width();
    let h0 = bounds.height();
    let shortest = w0.min(h0);
    if shortest <= 0.0 || !shortest.is_finite() {
        return (w0, h0);
    }

    let target_mm = target_size_pt.max(0.0) * PT_TO_MM;
    let scale = if target_mm > 0.0 {
        (target_mm / shortest) * 1.0002
    } else {
        1.0
    };

    let transform = Affine::scale(scale) * Affine::translate((-bounds.x0, -bounds.y0));
    for c in curves.iter_mut() {
        c.path.apply_affine(transform);
    }

    (w0 * scale, h0 * scale)
}

fn rects_overlap(a: Rect, b: Rect) -> bool {
    let inter = a.intersect(b);
    inter.width() > 1e-4 && inter.height() > 1e-4
}

#[inline]
fn rect_contains_eps(r: Rect, p: Point, eps: f64) -> bool {
    p.x >= r.x0 - eps && p.x <= r.x1 + eps && p.y >= r.y0 - eps && p.y <= r.y1 + eps
}

#[inline]
fn rects_touch_or_overlap(a: Rect, b: Rect, eps: f64) -> bool {
    a.x0 <= b.x1 + eps && a.x1 >= b.x0 - eps && a.y0 <= b.y1 + eps && a.y1 >= b.y0 - eps
}

/// Exact row-clamped grid cell rasterizer for a `pad`-thickened line segment `(a, b)`.
/// Unlike naive segment AABB insertion (where a single 45° full-canvas diagonal touches `N × N` cells),
/// this visits ONLY the `O(N)` cells within `pad` of the segment itself — zero false negatives.
fn rasterize_padded_segment_into_grid<F: FnMut(usize, usize)>(
    a: Point,
    b: Point,
    pad: f64,
    x0: f64,
    y0: f64,
    cell: f64,
    nx: usize,
    ny: usize,
    mut visit: F,
) {
    let clamp_cx = |x: f64| -> usize { (((x - x0) / cell).floor().max(0.0) as usize).min(nx - 1) };
    let clamp_cy = |y: f64| -> usize { (((y - y0) / cell).floor().max(0.0) as usize).min(ny - 1) };

    let min_y = a.y.min(b.y) - pad;
    let max_y = a.y.max(b.y) + pad;
    let cy0 = clamp_cy(min_y);
    let cy1 = clamp_cy(max_y);
    let dx = b.x - a.x;
    let dy = b.y - a.y;

    if dy.abs() <= 1e-9 {
        let cx0 = clamp_cx(a.x.min(b.x) - pad);
        let cx1 = clamp_cx(a.x.max(b.x) + pad);
        for cy in cy0..=cy1 {
            for cx in cx0..=cx1 {
                visit(cx, cy);
            }
        }
        return;
    }

    for cy in cy0..=cy1 {
        let ry0 = y0 + (cy as f64) * cell - pad;
        let ry1 = ry0 + cell + 2.0 * pad;
        let ta = ((ry0 - a.y) / dy).clamp(0.0, 1.0);
        let tb = ((ry1 - a.y) / dy).clamp(0.0, 1.0);
        let xa = a.x + dx * ta;
        let xb = a.x + dx * tb;
        let cx0 = clamp_cx(xa.min(xb) - pad);
        let cx1 = clamp_cx(xa.max(xb) + pad);
        for cx in cx0..=cx1 {
            visit(cx, cy);
        }
    }
}

fn flatten_path_segments(path: &BezPath, tol: f64) -> Vec<(Point, Point)> {
    let mut segs = Vec::new();
    let mut start = Point::ZERO;
    let mut cur = Point::ZERO;
    tracedraw_core::geometry::flatten(path, tol, &mut |el| match el {
        PathEl::MoveTo(p) => {
            start = p;
            cur = p;
        }
        PathEl::LineTo(p) => {
            if (p - cur).hypot2() > 1e-12 {
                segs.push((cur, p));
            }
            cur = p;
        }
        PathEl::ClosePath => {
            if (start - cur).hypot2() > 1e-12 {
                segs.push((cur, start));
            }
            cur = start;
        }
        _ => {}
    });
    segs
}

#[inline]
fn segments_intersect_2d(a0: Point, a1: Point, b0: Point, b1: Point) -> bool {
    let orient = |p: Point, q: Point, r: Point| -> f64 { (q - p).cross(r - p) };
    let on_seg = |p: Point, q: Point, r: Point| -> bool {
        q.x >= p.x.min(r.x) - 1e-9
            && q.x <= p.x.max(r.x) + 1e-9
            && q.y >= p.y.min(r.y) - 1e-9
            && q.y <= p.y.max(r.y) + 1e-9
    };
    let d1 = orient(a0, a1, b0);
    let d2 = orient(a0, a1, b1);
    let d3 = orient(b0, b1, a0);
    let d4 = orient(b0, b1, a1);

    if ((d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0))
        && ((d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0))
    {
        return true;
    }
    (d1.abs() <= 1e-9 && on_seg(a0, b0, a1))
        || (d2.abs() <= 1e-9 && on_seg(a0, b1, a1))
        || (d3.abs() <= 1e-9 && on_seg(b0, a0, b1))
        || (d4.abs() <= 1e-9 && on_seg(b0, a1, b1))
}

#[inline]
fn point_to_segment_dist_sq(p: Point, a: Point, b: Point) -> f64 {
    let ab = b - a;
    let len2 = ab.hypot2();
    if len2 <= 1e-24 {
        return (p - a).hypot2();
    }
    let t = ((p - a).dot(ab) / len2).clamp(0.0, 1.0);
    (p - (a + ab * t)).hypot2()
}

#[inline]
fn segments_within_dist(a0: Point, a1: Point, b0: Point, b1: Point, max_dist: f64) -> bool {
    if a0.x.min(a1.x) > b0.x.max(b1.x) + max_dist
        || a0.x.max(a1.x) < b0.x.min(b1.x) - max_dist
        || a0.y.min(a1.y) > b0.y.max(b1.y) + max_dist
        || a0.y.max(a1.y) < b0.y.min(b1.y) - max_dist
    {
        return false;
    }
    if segments_intersect_2d(a0, a1, b0, b1) {
        return true;
    }
    let max_d2 = max_dist * max_dist;
    point_to_segment_dist_sq(a0, b0, b1) <= max_d2
        || point_to_segment_dist_sq(a1, b0, b1) <= max_d2
        || point_to_segment_dist_sq(b0, a0, a1) <= max_d2
        || point_to_segment_dist_sq(b1, a0, a1) <= max_d2
}

#[inline]
fn chord_ray_winding(p0: Point, p1: Point, pt: Point) -> i32 {
    if p0.y <= pt.y {
        if p1.y > pt.y {
            let is_left = (p1.x - p0.x) * (pt.y - p0.y) - (pt.x - p0.x) * (p1.y - p0.y);
            if is_left > 0.0 {
                return 1;
            }
        }
    } else if p1.y <= pt.y {
        let is_left = (p1.x - p0.x) * (pt.y - p0.y) - (pt.x - p0.x) * (p1.y - p0.y);
        if is_left < 0.0 {
            return -1;
        }
    }
    0
}

struct YSlabWindingIndex {
    y0: f64,
    slab_h: f64,
    ny: usize,
    chords: Vec<(Point, Point)>,
    chord_slabs: Vec<Vec<u32>>,
    lobes: Vec<(Rect, BezPath)>,
    lobe_slabs: Vec<Vec<u32>>,
}

impl YSlabWindingIndex {
    fn build(subs: &[(Rect, BezPath)], total_els: usize, bbox: Rect) -> Option<Self> {
        if total_els <= 24 || bbox.height() <= 0.0 || !bbox.height().is_finite() {
            return None;
        }
        let mut chords: Vec<(Point, Point)> = Vec::with_capacity(total_els);
        let mut lobes: Vec<(Rect, BezPath)> = Vec::new();

        let mut push_chord = |a: Point, b: Point| {
            if (a.y - b.y).abs() > 0.0 {
                chords.push((a, b));
            }
        };

        for (_, sub) in subs {
            let mut start = Point::ZERO;
            let mut cur = Point::ZERO;
            let mut has_sub = false;
            let mut closed = true;

            for el in sub.elements() {
                match *el {
                    PathEl::MoveTo(p) => {
                        if has_sub && !closed && cur != start {
                            push_chord(cur, start);
                        }
                        start = p;
                        cur = p;
                        has_sub = true;
                        closed = false;
                    }
                    PathEl::LineTo(p) => {
                        push_chord(cur, p);
                        cur = p;
                    }
                    PathEl::QuadTo(c, p) => {
                        push_chord(cur, p);
                        let mut lobe = BezPath::new();
                        lobe.move_to(cur);
                        lobe.quad_to(c, p);
                        lobe.line_to(cur);
                        lobe.close_path();
                        let lbb = lobe.bounding_box();
                        if lbb.width() > 1e-9 && lbb.height() > 1e-9 {
                            lobes.push((lbb, lobe));
                        }
                        cur = p;
                    }
                    PathEl::CurveTo(c1, c2, p) => {
                        push_chord(cur, p);
                        let mut lobe = BezPath::new();
                        lobe.move_to(cur);
                        lobe.curve_to(c1, c2, p);
                        lobe.line_to(cur);
                        lobe.close_path();
                        let lbb = lobe.bounding_box();
                        if lbb.width() > 1e-9 && lbb.height() > 1e-9 {
                            lobes.push((lbb, lobe));
                        }
                        cur = p;
                    }
                    PathEl::ClosePath => {
                        if has_sub {
                            if cur != start {
                                push_chord(cur, start);
                            }
                            cur = start;
                            closed = true;
                        }
                    }
                }
            }
            if has_sub && !closed && cur != start {
                push_chord(cur, start);
            }
        }

        if chords.len() + lobes.len() <= 16 {
            return None;
        }

        let y0 = bbox.y0 - 1e-3;
        let total_h = (bbox.height() + 2e-3).max(1e-3);
        let ny = ((chords.len() + lobes.len()) / 6).clamp(8, 512);
        let slab_h = total_h / ny as f64;
        let mut chord_slabs: Vec<Vec<u32>> = vec![Vec::new(); ny];
        let mut lobe_slabs: Vec<Vec<u32>> = vec![Vec::new(); ny];
        let clamp_cy =
            |y: f64| -> usize { (((y - y0) / slab_h).floor().max(0.0) as usize).min(ny - 1) };

        for (idx, &(a, b)) in chords.iter().enumerate() {
            let cy0 = clamp_cy(a.y.min(b.y));
            let cy1 = clamp_cy(a.y.max(b.y));
            for cy in cy0..=cy1 {
                chord_slabs[cy].push(idx as u32);
            }
        }
        for (idx, &(lbb, _)) in lobes.iter().enumerate() {
            let cy0 = clamp_cy(lbb.y0 - SUBPATH_BBOX_EPS_MM);
            let cy1 = clamp_cy(lbb.y1 + SUBPATH_BBOX_EPS_MM);
            for cy in cy0..=cy1 {
                lobe_slabs[cy].push(idx as u32);
            }
        }

        Some(Self {
            y0,
            slab_h,
            ny,
            chords,
            chord_slabs,
            lobes,
            lobe_slabs,
        })
    }

    #[inline]
    fn winding(&self, pt: Point) -> i32 {
        let cy = (((pt.y - self.y0) / self.slab_h).floor().max(0.0) as usize).min(self.ny - 1);
        let mut w = 0i32;
        for &idx in &self.chord_slabs[cy] {
            let (a, b) = self.chords[idx as usize];
            w += chord_ray_winding(a, b, pt);
        }
        for &idx in &self.lobe_slabs[cy] {
            let (lbb, ref lobe) = self.lobes[idx as usize];
            if rect_contains_eps(lbb, pt, SUBPATH_BBOX_EPS_MM) {
                w += lobe.winding(pt);
            }
        }
        w
    }
}

/// Lossless Y-slab segment-indexed compound path: evaluates exact Bezier horizontal-ray winding
/// against only the `O(1)` segments straddling `pt.y` (works equally fast on 5,000-hole patterns
/// AND single-subpath 10,000-curve camo/parang labyrinths, bit-for-bit identical to `BezPath::winding`).
struct IndexedCompoundPath {
    bbox: Rect,
    subs: Vec<(Rect, BezPath)>,
    y_index: Option<YSlabWindingIndex>,
}

impl IndexedCompoundPath {
    fn new(path: &BezPath) -> Self {
        let raw_subs = split_subpaths(path);
        let mut subs = Vec::with_capacity(raw_subs.len());
        let mut union_bb: Option<Rect> = None;

        for sub in raw_subs {
            if sub.elements().is_empty() {
                continue;
            }
            let bb = sub.bounding_box();
            if bb.width().is_finite() && bb.height().is_finite() {
                union_bb = Some(match union_bb {
                    Some(acc) => acc.union(bb),
                    None => bb,
                });
                subs.push((bb, sub));
            }
        }

        let bbox = union_bb.unwrap_or_else(|| Rect::new(0.0, 0.0, 0.0, 0.0));
        let y_index = YSlabWindingIndex::build(&subs, path.elements().len(), bbox);
        Self {
            bbox,
            subs,
            y_index,
        }
    }

    fn winding(&self, pt: Point) -> i32 {
        if self.subs.is_empty() || !rect_contains_eps(self.bbox, pt, SUBPATH_BBOX_EPS_MM) {
            return 0;
        }
        if let Some(yi) = &self.y_index {
            return yi.winding(pt);
        }
        let mut w = 0i32;
        for (bb, sub) in &self.subs {
            if rect_contains_eps(*bb, pt, SUBPATH_BBOX_EPS_MM) {
                w += sub.winding(pt);
            }
        }
        w
    }

    #[inline]
    fn contains_point(&self, pt: Point, fill_rule: FillRule) -> bool {
        let w = self.winding(pt);
        match fill_rule {
            FillRule::EvenOdd => (w & 1) != 0,
            FillRule::NonZero => w != 0,
        }
    }

    /// Extracts ONLY the closed subpaths whose bounding boxes touch/overlap `query_bb`.
    /// By Jordan winding invariance (`W(S, p) == 0` outside `bbox(S)`), `A ∩ B` inside `bbox(A) ∩ bbox(B)`
    /// is 100% mathematically identical to `A_local ∩ B_local`.
    fn local_path_overlapping(&self, query_bb: Rect) -> BezPath {
        if self.subs.len() == 1 {
            return if rects_touch_or_overlap(self.subs[0].0, query_bb, SUBPATH_BBOX_EPS_MM) {
                self.subs[0].1.clone()
            } else {
                BezPath::new()
            };
        }
        let mut local = BezPath::new();
        for (bb, sub) in &self.subs {
            if rects_touch_or_overlap(*bb, query_bb, SUBPATH_BBOX_EPS_MM) {
                append_path(&mut local, sub);
            }
        }
        local
    }
}

fn duplicate_fingerprint(rgb: [u8; 3], sub: &BezPath) -> ([u8; 3], i64, i64, i64, i64, i64, usize) {
    let bb = sub.bounding_box();
    let q = |v: f64| -> i64 { (v / DUPLICATE_QUANT_MM).round() as i64 };
    let area_q = (sub.area().abs() / (DUPLICATE_QUANT_MM * DUPLICATE_QUANT_MM)).round() as i64;
    (
        rgb,
        q(bb.x0),
        q(bb.y0),
        q(bb.x1),
        q(bb.y1),
        area_q,
        sub.elements().len(),
    )
}

/// Evaluates whether a point lies inside the *filled* region of a (possibly compound) path
/// respecting its `FillRule` (so points inside an EvenOdd cutout hole return `false`!).
#[cfg(test)]
fn point_in_filled_path(path: &BezPath, pt: Point, fill_rule: FillRule) -> bool {
    if !path.bounding_box().contains(pt) {
        return false;
    }
    let w = path.winding(pt);
    match fill_rule {
        FillRule::EvenOdd => (w & 1) != 0,
        FillRule::NonZero => w != 0,
    }
}

/// Samples representative *actually filled* interior points of an indexed path (filtering out
/// EvenOdd/NonZero cutout holes AND guaranteeing a boundary-collar interior point `<= 0.04 mm`
/// from every subpath contour so thin diagonal ribbons/rings never miss interior containment).
fn sample_path_points_indexed(indexed: &IndexedCompoundPath, fill_rule: FillRule) -> Vec<Point> {
    let mut pts = Vec::new();
    for (bb, sub) in &indexed.subs {
        if bb.width().is_finite() && bb.height().is_finite() {
            let center = bb.center();
            if indexed.contains_point(center, fill_rule) {
                pts.push(center);
            }
        }
        let center = bb.center();
        let mut count = 0usize;
        for el in sub.elements() {
            if count >= 6 {
                break;
            }
            let p = match *el {
                PathEl::MoveTo(p) | PathEl::LineTo(p) => Some(p),
                PathEl::QuadTo(_, p) | PathEl::CurveTo(_, _, p) => Some(p),
                PathEl::ClosePath => None,
            };
            if let Some(pt) = p {
                let nudged = pt + (center - pt) * 0.05;
                if indexed.contains_point(nudged, fill_rule) {
                    pts.push(nudged);
                    count += 1;
                }
            }
        }

        // Boundary-collar guarantee (`d <= 0.04 mm < OVERLAP_SEG_PROXIMITY_MM`)
        let norm_sub = nodes::normalize(sub);
        let els = norm_sub.elements();
        if let Some(&PathEl::MoveTo(first_pt)) = els.first() {
            let mut cur = first_pt;
            for el in &els[1..] {
                let actual = match *el {
                    PathEl::ClosePath => PathEl::LineTo(first_pt),
                    other => other,
                };
                if let Some((mid, normal, len)) = seg_midpoint_and_normal(cur, actual) {
                    if len > 1e-4 {
                        let mut found = false;
                        for d in [0.04, 0.01, 0.002] {
                            for sign in [1.0, -1.0] {
                                let cand = mid + normal * (d * sign);
                                if indexed.contains_point(cand, fill_rule) {
                                    pts.push(cand);
                                    found = true;
                                    break;
                                }
                            }
                            if found {
                                break;
                            }
                        }
                        if found {
                            break;
                        }
                    }
                }
                match *el {
                    PathEl::MoveTo(p)
                    | PathEl::LineTo(p)
                    | PathEl::QuadTo(_, p)
                    | PathEl::CurveTo(_, _, p) => {
                        cur = p;
                    }
                    PathEl::ClosePath => {
                        cur = first_pt;
                    }
                }
            }
        }
    }
    pts
}

struct PreparedOverlapPath {
    path: BezPath,
    fill_rule: FillRule,
    indexed: IndexedCompoundPath,
    samples: Vec<Point>,
    flat_segs: Vec<(Point, Point)>,
    even_odd_source_group: Option<u32>,
}

impl PreparedOverlapPath {
    fn new(path: BezPath, fill_rule: FillRule) -> Self {
        Self::with_source_group(path, fill_rule, None)
    }

    fn with_source_group(
        path: BezPath,
        fill_rule: FillRule,
        even_odd_source_group: Option<u32>,
    ) -> Self {
        let indexed = IndexedCompoundPath::new(&path);
        let samples = sample_path_points_indexed(&indexed, fill_rule);
        let flat_segs = flatten_path_segments(&path, OVERLAP_FLAT_TOL_MM);
        Self {
            path,
            fill_rule,
            indexed,
            samples,
            flat_segs,
            even_odd_source_group,
        }
    }

    #[inline]
    fn bbox(&self) -> Rect {
        self.indexed.bbox
    }
}

/// Finds a point strictly inside a single closed subpath `sub` right next to its outer bounding-box
/// rim (`0.001–0.015 mm` inward), so an outer shell of a donut/perforated web is probed in its solid
/// rim rather than inside an interior cutout hole.
fn subpath_rim_interior_probe(sub: &BezPath, bb: Rect) -> Option<Point> {
    let norm = nodes::normalize(sub);
    let els = norm.elements();
    let Some(&PathEl::MoveTo(first_pt)) = els.first() else {
        return None;
    };

    let mut seg_candidates: Vec<(f64, Point, Vec2)> = Vec::new();
    let mut cur = first_pt;
    for el in &els[1..] {
        let actual = match *el {
            PathEl::ClosePath => PathEl::LineTo(first_pt),
            other => other,
        };
        if let Some((mid, normal, len)) = seg_midpoint_and_normal(cur, actual) {
            if len > 1e-4 {
                let rim_dist = (mid.x - bb.x0)
                    .abs()
                    .min((bb.x1 - mid.x).abs())
                    .min((mid.y - bb.y0).abs())
                    .min((bb.y1 - mid.y).abs());
                seg_candidates.push((rim_dist, mid, normal));
            }
        }
        match *el {
            PathEl::MoveTo(p)
            | PathEl::LineTo(p)
            | PathEl::QuadTo(_, p)
            | PathEl::CurveTo(_, _, p) => {
                cur = p;
            }
            PathEl::ClosePath => {
                cur = first_pt;
            }
        }
    }

    seg_candidates.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    for &(_, mid, normal) in seg_candidates.iter().take(8) {
        for d in [0.005, 0.015, 0.001] {
            for sign in [1.0, -1.0] {
                let cand = mid + normal * (d * sign);
                if point_in_subpath(sub, cand) {
                    return Some(cand);
                }
            }
        }
    }

    let center = bb.center();
    if point_in_subpath(sub, center) {
        return Some(center);
    }
    None
}

/// Decomposes multi-subpath compound `<path>` entries into independent `(positive_shell + its_direct_holes)`
/// units ONLY when a single `<path>` contains `>= 2` positive filled shells (so pre-combined butt-jointed
/// or overlapping subpaths inside one `<path>` self-weld while single-shell donuts and 100-hole perforated
/// webs remain `O(1)` untouched with 100% hole preservation).
fn decompose_prepared_paths_preserving_holes(
    prepared: Vec<PreparedOverlapPath>,
    cancel_flag: Option<&AtomicBool>,
) -> Result<Vec<PreparedOverlapPath>, String> {
    let mut out = Vec::with_capacity(prepared.len());
    let mut next_eo_group = 1u32;

    for p in prepared {
        check_cancelled(cancel_flag)?;
        if p.indexed.subs.len() <= 1 {
            out.push(p);
            continue;
        }

        let mut positives: Vec<(usize, f64, Rect, BezPath)> = Vec::new();
        let mut holes: Vec<(f64, Rect, BezPath, Point)> = Vec::new();
        let mut ambiguous = false;

        for (sub_idx, (bb, sub)) in p.indexed.subs.iter().enumerate() {
            let Some(probe) = subpath_rim_interior_probe(sub, *bb) else {
                ambiguous = true;
                break;
            };
            let area = sub.area().abs();
            if p.indexed.contains_point(probe, p.fill_rule) {
                positives.push((sub_idx, area, *bb, sub.clone()));
            } else {
                holes.push((area, *bb, sub.clone(), probe));
            }
        }

        // Fast path: 0 or 1 positive shell (e.g. standard donut or 100-hole perforated web) needs no split.
        if ambiguous || positives.len() <= 1 {
            out.push(p);
            continue;
        }

        let eo_group = if p.fill_rule == FillRule::EvenOdd {
            let g = p.even_odd_source_group.unwrap_or_else(|| {
                let id = next_eo_group;
                next_eo_group = next_eo_group.saturating_add(1);
                id
            });
            Some(g)
        } else {
            None
        };

        // Attach each cutout hole to the smallest-area enclosing positive shell (`O ⊃ H ⊃ I` safe!).
        let mut area_order: Vec<usize> = (0..positives.len()).collect();
        area_order.sort_by(|&a, &b| {
            positives[a]
                .1
                .partial_cmp(&positives[b].1)
                .unwrap_or(std::cmp::Ordering::Equal)
        });

        let mut unit_paths: Vec<BezPath> = positives.iter().map(|(_, _, _, s)| s.clone()).collect();
        let mut unattached_holes: Vec<BezPath> = Vec::new();

        for (h_area, h_bb, h_sub, h_probe) in holes {
            let mut owner: Option<usize> = None;
            for &pos_i in &area_order {
                let (_, s_area, s_bb, ref s_sub) = positives[pos_i];
                if s_area <= h_area {
                    continue;
                }
                if s_bb.x0 <= h_bb.x0 + 1e-3
                    && s_bb.y0 <= h_bb.y0 + 1e-3
                    && s_bb.x1 >= h_bb.x1 - 1e-3
                    && s_bb.y1 >= h_bb.y1 - 1e-3
                    && point_in_subpath(s_sub, h_probe)
                {
                    owner = Some(pos_i);
                    break;
                }
            }
            if let Some(pos_i) = owner {
                append_path(&mut unit_paths[pos_i], &h_sub);
            } else {
                unattached_holes.push(h_sub);
            }
        }

        if !unattached_holes.is_empty() {
            // Malformed hole outside all shells: keep original compound path intact rather than risk fill change.
            out.push(p);
            continue;
        }

        for unit in unit_paths {
            out.push(PreparedOverlapPath::with_source_group(
                unit,
                p.fill_rule,
                eo_group,
            ));
        }
    }

    Ok(out)
}

#[inline]
fn closest_point_on_seg(p: Point, a: Point, b: Point) -> Point {
    let ab = b - a;
    let len2 = ab.hypot2();
    if len2 <= 1e-24 {
        return a;
    }
    let t = ((p - a).dot(ab) / len2).clamp(0.0, 1.0);
    a + ab * t
}

/// Fast exact witness filter for two proximate flattened segments `(a0, a1) ∈ ∂A` and `(b0, b1) ∈ ∂B`:
/// Evaluates the exact cubic Bezier paths `A` and `B` on a multi-radius normal + angle-bisector fan
/// around their crossing / shared-span locus.
/// - Butt-jointed mosaic neighbors (`A` on left, `B` on right) and 0-area pinch corners have ZERO
///   shared interior (`A.contains(q) && B.contains(q)` is `false` everywhere) -> rejected in `< 1 µs`!
/// - Any genuine overlap (`area(A ∩ B) > 0.25 mm²`, from perpendicular `+` crosses down to `< 1°` wedges
///   or same-side shared edges) is guaranteed to contain at least one witness probe -> proceeds to exact `Intersect`.
fn segment_pair_has_shared_interior_witness(
    pa: &PreparedOverlapPath,
    a0: Point,
    a1: Point,
    pb: &PreparedOverlapPath,
    b0: Point,
    b1: Point,
) -> bool {
    let ab = a1 - a0;
    let cd = b1 - b0;
    let denom = ab.cross(cd);

    let mut centers = [Point::ZERO; 2];
    let mut n_centers = 1usize;

    if segments_intersect_2d(a0, a1, b0, b1) && denom.abs() > 1e-9 {
        let t = ((b0 - a0).cross(cd) / denom).clamp(0.0, 1.0);
        centers[0] = a0 + ab * t;
    } else {
        let candidates = [
            (a0, closest_point_on_seg(a0, b0, b1)),
            (a1, closest_point_on_seg(a1, b0, b1)),
            (closest_point_on_seg(b0, a0, a1), b0),
            (closest_point_on_seg(b1, a0, a1), b1),
        ];
        let (qa, qb) = candidates
            .into_iter()
            .min_by(|(p1, q1), (p2, q2)| {
                (*p1 - *q1)
                    .hypot2()
                    .partial_cmp(&(*p2 - *q2).hypot2())
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .unwrap_or((a0, b0));
        centers[0] = qa.lerp(qb, 0.5);
    }

    let ab_len2 = ab.hypot2();
    let cd_len2 = cd.hypot2();
    if ab_len2 > 1e-9 && cd_len2 > 1e-9 && denom.abs() <= 0.20 * (ab_len2 * cd_len2).sqrt() {
        let t0 = ((b0 - a0).dot(ab) / ab_len2).clamp(0.0, 1.0);
        let t1 = ((b1 - a0).dot(ab) / ab_len2).clamp(0.0, 1.0);
        let c_ov = a0 + ab * (0.5 * (t0 + t1));
        if (c_ov - centers[0]).hypot2() > 1e-4 {
            centers[1] = c_ov;
            n_centers = 2;
        }
    }

    let both_contain = |q: Point| -> bool {
        pa.indexed.contains_point(q, pa.fill_rule) && pb.indexed.contains_point(q, pb.fill_rule)
    };

    let ta = unit_vec2(ab).unwrap_or(Vec2::new(1.0, 0.0));
    let tb = unit_vec2(cd).unwrap_or(Vec2::new(0.0, 1.0));
    let normals = [
        Vec2::new(-ta.y, ta.x),
        Vec2::new(ta.y, -ta.x),
        Vec2::new(-tb.y, tb.x),
        Vec2::new(tb.y, -tb.x),
    ];
    let bisectors = [
        unit_vec2(ta + tb),
        unit_vec2(ta - tb),
        unit_vec2(-ta + tb),
        unit_vec2(-ta - tb),
    ];

    for &c in &centers[..n_centers] {
        if both_contain(c) {
            return true;
        }
        for &n in &normals {
            for r in [0.025, 0.10, 0.25] {
                if both_contain(c + n * r) {
                    return true;
                }
            }
        }
        for b_opt in bisectors {
            if let Some(b_dir) = b_opt {
                for r in [0.03, 0.14, 0.40] {
                    if both_contain(c + b_dir * r) {
                        return true;
                    }
                }
            }
        }
    }

    false
}

/// Fast exact opposite-interior witness for two same-color flattened segments `(a0, a1) ∈ ∂A` and
/// `(b0, b1) ∈ ∂B` meeting edge-to-edge along a butt-joint seam (exact touching or `<= 0.08 mm` gap):
/// - Requires parallel tangent alignment (`|ta · tb| >= 0.86`) and positive 1D shared span `>= 0.04 mm`
///   (rejecting 0-area checkerboard corner pinches in `< 1 µs`).
/// - Verifies `A` occupies one normal side of the shared seam while `B` occupies the opposite side.
fn segment_pair_has_butt_joint_seam_witness(
    pa: &PreparedOverlapPath,
    a0: Point,
    a1: Point,
    pb: &PreparedOverlapPath,
    b0: Point,
    b1: Point,
) -> bool {
    let ab = a1 - a0;
    let cd = b1 - b0;
    let len_a = ab.hypot();
    let len_b = cd.hypot();
    if len_a < SAME_COLOR_SEAM_MIN_SEG_SPAN_MM || len_b < SAME_COLOR_SEAM_MIN_SEG_SPAN_MM {
        return false;
    }
    let ta = ab / len_a;
    let tb = cd / len_b;
    if ta.dot(tb).abs() < 0.86 {
        return false;
    }

    let sb0 = (b0 - a0).dot(ta);
    let sb1 = (b1 - a0).dot(ta);
    let s_lo = sb0.min(sb1).max(0.0);
    let s_hi = sb0.max(sb1).min(len_a);
    if s_hi - s_lo < SAME_COLOR_SEAM_MIN_SEG_SPAN_MM {
        return false;
    }

    let s_mid = 0.5 * (s_lo + s_hi);
    let pa_mid = a0 + ta * s_mid;
    let pb_mid = closest_point_on_seg(pa_mid, b0, b1);
    if (pa_mid - pb_mid).hypot() > SAME_COLOR_SEAM_MAX_GAP_MM {
        return false;
    }

    let mid = pa_mid.lerp(pb_mid, 0.5);
    let n = Vec2::new(-ta.y, ta.x);
    let probes = [0.04, 0.12, 0.25];
    let a_pos = probes
        .iter()
        .any(|&d| pa.indexed.contains_point(mid + n * d, pa.fill_rule));
    let b_neg = probes
        .iter()
        .any(|&d| pb.indexed.contains_point(mid - n * d, pb.fill_rule));
    if a_pos && b_neg {
        return true;
    }
    let a_neg = probes
        .iter()
        .any(|&d| pa.indexed.contains_point(mid - n * d, pa.fill_rule));
    let b_pos = probes
        .iter()
        .any(|&d| pb.indexed.contains_point(mid + n * d, pb.fill_rule));
    a_neg && b_pos
}

/// Builds a strictly non-protruding, non-self-intersecting local seam bridge polygon across a matched
/// span of `(a0, a1) ∈ ∂A` and `(b0, b1) ∈ ∂B`. Every interior anchor is verified inside exact `A` or `B`
/// (`contains_point == true`), while outer boundary corners terminate flush on `a_lo`/`b_lo` and `a_hi`/`b_hi`.
fn build_seam_bridge_for_fine_pair(
    pa: &PreparedOverlapPath,
    a0: Point,
    a1: Point,
    pb: &PreparedOverlapPath,
    b0: Point,
    b1: Point,
) -> Option<(BezPath, f64)> {
    const MIN_FINE_SPAN_MM: f64 = 1e-4;
    const JOINT_OVERLAP_EXT_MM: f64 = 0.03;
    let ab = a1 - a0;
    let cd = b1 - b0;
    let len_a = ab.hypot();
    let len_b = cd.hypot();
    if len_a < MIN_FINE_SPAN_MM || len_b < MIN_FINE_SPAN_MM {
        return None;
    }
    let ta = ab / len_a;
    let tb = cd / len_b;
    if ta.dot(tb).abs() < 0.86 {
        return None;
    }

    let sb0 = (b0 - a0).dot(ta);
    let sb1 = (b1 - a0).dot(ta);
    let (b_first, sb_first, b_second, sb_second) = if sb0 <= sb1 {
        (b0, sb0, b1, sb1)
    } else {
        (b1, sb1, b0, sb0)
    };
    let mut s_lo = sb_first.max(0.0);
    let mut s_hi = sb_second.min(len_a);
    let span = s_hi - s_lo;
    if span < MIN_FINE_SPAN_MM {
        return None;
    }

    let pa_mid = a0 + ta * (0.5 * (s_lo + s_hi));
    let pb_mid = closest_point_on_seg(pa_mid, b0, b1);
    if (pa_mid - pb_mid).hypot() > SAME_COLOR_SEAM_MAX_GAP_MM {
        return None;
    }

    // Preserve exact vertex correspondence (`b_first` / `b_second`) when `s_lo` / `s_hi` originated
    // from `seg_b`'s endpoints so curved polyline bends never open a V-wedge across micro-gaps.
    let mut snapped_lo = false;
    let mut snapped_hi = false;
    if s_lo > 0.0
        && s_lo <= SAME_COLOR_SEAM_MAX_GAP_MM
        && (a0 - b_first).hypot() <= SAME_COLOR_SEAM_MAX_GAP_MM * 1.25
    {
        s_lo = 0.0;
        snapped_lo = true;
    }
    if s_hi < len_a
        && (len_a - s_hi) <= SAME_COLOR_SEAM_MAX_GAP_MM
        && (a1 - b_second).hypot() <= SAME_COLOR_SEAM_MAX_GAP_MM * 1.25
    {
        s_hi = len_a;
        snapped_hi = true;
    }

    let a_lo = a0 + ta * s_lo;
    let a_hi = a0 + ta * s_hi;
    let b_lo = if snapped_lo || sb_first >= 0.0 {
        b_first
    } else {
        closest_point_on_seg(a_lo, b0, b1)
    };
    let b_hi = if snapped_hi || sb_second <= len_a {
        b_second
    } else {
        closest_point_on_seg(a_hi, b0, b1)
    };
    if (a_lo - b_lo).hypot() > SAME_COLOR_SEAM_MAX_GAP_MM * 1.4
        || (a_hi - b_hi).hypot() > SAME_COLOR_SEAM_MAX_GAP_MM * 1.4
        || (b_hi - b_lo).dot(ta) < -1e-4
    {
        return None;
    }

    let mid = pa_mid.lerp(pb_mid, 0.5);
    let n_left = Vec2::new(-ta.y, ta.x);
    let probes = [0.035, 0.10, 0.22];
    let a_left = probes
        .iter()
        .any(|&d| pa.indexed.contains_point(mid + n_left * d, pa.fill_rule));
    let b_right = probes
        .iter()
        .any(|&d| pb.indexed.contains_point(mid - n_left * d, pb.fill_rule));
    let (n_a, n_b) = if a_left && b_right {
        (n_left, -n_left)
    } else {
        let a_right = probes
            .iter()
            .any(|&d| pa.indexed.contains_point(mid - n_left * d, pa.fill_rule));
        let b_left = probes
            .iter()
            .any(|&d| pb.indexed.contains_point(mid + n_left * d, pb.fill_rule));
        if a_right && b_left {
            (-n_left, n_left)
        } else {
            return None;
        }
    };

    let depths = [0.09, 0.05, 0.025, 0.010, 0.004];
    let probe_side = |prep: &PreparedOverlapPath, base: Point, dir: Vec2| -> Option<Point> {
        for d in depths {
            let cand = base + dir * d;
            if prep.indexed.contains_point(cand, prep.fill_rule) {
                return Some(cand);
            }
        }
        None
    };

    let a_in_1 = probe_side(pa, a_lo.lerp(a_hi, 0.50), n_a)?;
    let b_in_1 = probe_side(pb, b_lo.lerp(b_hi, 0.50), n_b)?;

    // Mutual interior tangential overlap (`JOINT_OVERLAP_EXT_MM`): ONLY activates at interior seam
    // joints where BOTH `A` and `B` still contain points behind `u = 0` / past `u = L`, submerging
    // curved-polyline joint wedges while staying 100% flush (`0.000 mm` protrusion) at outer rails!
    let ext_lo = match (
        probe_side(pa, a_lo - ta * JOINT_OVERLAP_EXT_MM, n_a),
        probe_side(pb, b_lo - ta * JOINT_OVERLAP_EXT_MM, n_b),
    ) {
        (Some(pa_ext), Some(pb_ext)) => Some((pa_ext, pb_ext)),
        _ => None,
    };
    let ext_hi = match (
        probe_side(pa, a_hi + ta * JOINT_OVERLAP_EXT_MM, n_a),
        probe_side(pb, b_hi + ta * JOINT_OVERLAP_EXT_MM, n_b),
    ) {
        (Some(pa_ext), Some(pb_ext)) => Some((pa_ext, pb_ext)),
        _ => None,
    };

    let mut pts: Vec<Point> = Vec::with_capacity(10);
    let push_uniq = |vec: &mut Vec<Point>, p: Point| {
        if vec.last().is_none_or(|&prev| (prev - p).hypot2() > 1e-12) {
            vec.push(p);
        }
    };

    let mut top_chain: Vec<Point> = Vec::with_capacity(4);
    let mut bot_chain: Vec<Point> = Vec::with_capacity(4);

    if let Some((pa_ext_lo, pb_ext_lo)) = ext_lo {
        push_uniq(&mut pts, pb_ext_lo);
        top_chain.push(pa_ext_lo);
    } else {
        if (a_lo - b_lo).dot(n_a) >= 0.0 {
            push_uniq(&mut pts, b_lo);
            push_uniq(&mut pts, a_lo);
        } else {
            push_uniq(&mut pts, a_lo.lerp(b_lo, 0.5));
        }
        if let Some(p) =
            probe_side(pa, a_lo, n_a).or_else(|| probe_side(pa, a_lo.lerp(a_hi, 0.20), n_a))
        {
            top_chain.push(p);
        }
        if let Some(p) =
            probe_side(pb, b_lo, n_b).or_else(|| probe_side(pb, b_lo.lerp(b_hi, 0.20), n_b))
        {
            bot_chain.push(p);
        }
    }

    top_chain.push(a_in_1);
    bot_chain.push(b_in_1);

    if let Some((pa_ext_hi, pb_ext_hi)) = ext_hi {
        top_chain.push(pa_ext_hi);
        bot_chain.push(pb_ext_hi);
    } else if let Some(p) =
        probe_side(pa, a_hi, n_a).or_else(|| probe_side(pa, a_lo.lerp(a_hi, 0.80), n_a))
    {
        top_chain.push(p);
    }

    top_chain.sort_by(|p1, p2| {
        (*p1 - a_lo)
            .dot(ta)
            .partial_cmp(&(*p2 - a_lo).dot(ta))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    for p in top_chain {
        push_uniq(&mut pts, p);
    }

    if ext_hi.is_none() {
        if (a_hi - b_hi).dot(n_a) >= 0.0 {
            push_uniq(&mut pts, a_hi);
            push_uniq(&mut pts, b_hi);
        } else {
            push_uniq(&mut pts, a_hi.lerp(b_hi, 0.5));
        }
        if let Some(p) =
            probe_side(pb, b_hi, n_b).or_else(|| probe_side(pb, b_lo.lerp(b_hi, 0.80), n_b))
        {
            bot_chain.push(p);
        }
    }

    bot_chain.sort_by(|p1, p2| {
        (*p2 - a_lo)
            .dot(ta)
            .partial_cmp(&(*p1 - a_lo).dot(ta))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    for p in bot_chain {
        push_uniq(&mut pts, p);
    }

    if pts.len() > 1 && (pts[pts.len() - 1] - pts[0]).hypot2() <= 1e-12 {
        pts.pop();
    }
    if pts.len() < 3 {
        return None;
    }

    let mut poly = BezPath::new();
    poly.move_to(pts[0]);
    for &p in &pts[1..] {
        poly.line_to(p);
    }
    poly.close_path();
    if poly.area().abs() <= 1e-9 {
        return None;
    }
    Some((poly, s_hi - s_lo))
}

/// Generates all fine-grained (`0.015 mm`) local seam bridge polygons along the shared butt-joint
/// boundary between same-color paths `pa` and `pb`, returning `(raw_bridges_path, cumulative_seam_span_mm)`.
fn build_same_color_seam_bridges(
    pa: &PreparedOverlapPath,
    pb: &PreparedOverlapPath,
) -> (BezPath, f64) {
    if !rects_touch_or_overlap(pa.bbox(), pb.bbox(), SAME_COLOR_SEAM_MAX_GAP_MM) {
        return (BezPath::new(), 0.0);
    }
    let pad = SAME_COLOR_SEAM_MAX_GAP_MM + 0.04;
    let a_local = pa
        .indexed
        .local_path_overlapping(pb.bbox().inflate(pad, pad));
    if a_local.elements().is_empty() {
        return (BezPath::new(), 0.0);
    }
    let b_local = pb
        .indexed
        .local_path_overlapping(pa.bbox().inflate(pad, pad));
    if b_local.elements().is_empty() {
        return (BezPath::new(), 0.0);
    }

    let inter_bb = pa
        .bbox()
        .inflate(pad, pad)
        .intersect(pb.bbox().inflate(pad, pad));
    let clip_segs = |path: &BezPath| -> Vec<(Point, Point)> {
        flatten_path_segments(path, SAME_COLOR_SEAM_FINE_FLAT_TOL_MM)
            .into_iter()
            .filter(|&(p0, p1)| {
                let sbb = Rect::new(
                    p0.x.min(p1.x),
                    p0.y.min(p1.y),
                    p0.x.max(p1.x),
                    p0.y.max(p1.y),
                );
                rects_touch_or_overlap(sbb, inter_bb, 0.0)
            })
            .collect()
    };

    let sa = clip_segs(&a_local);
    if sa.is_empty() {
        return (BezPath::new(), 0.0);
    }
    let sb = clip_segs(&b_local);
    if sb.is_empty() {
        return (BezPath::new(), 0.0);
    }

    let max_reach = SAME_COLOR_SEAM_MAX_GAP_MM + 0.02;
    let mut bridges = BezPath::new();
    let mut total_span = 0.0f64;

    if sa.len() * sb.len() <= 256 {
        for &(a0, a1) in &sa {
            for &(b0, b1) in &sb {
                if segments_within_dist(a0, a1, b0, b1, max_reach) {
                    if let Some((poly, span)) =
                        build_seam_bridge_for_fine_pair(pa, a0, a1, pb, b0, b1)
                    {
                        append_path(&mut bridges, &poly);
                        total_span += span;
                    }
                }
            }
        }
        return (bridges, total_span);
    }

    let bounds = inter_bb.inflate(1e-3, 1e-3);
    let side = (((sa.len() + sb.len()) as f64).sqrt().ceil() as usize).clamp(4, 128);
    let cell = (bounds.width().max(bounds.height()) / side as f64).max(max_reach * 2.0);
    let nx = ((bounds.width() / cell).ceil() as usize).max(1);
    let ny = ((bounds.height() / cell).ceil() as usize).max(1);
    let mut cells: Vec<Vec<u32>> = vec![Vec::new(); nx * ny];
    let grid_pad = max_reach * 0.6;

    for (idx, &(a0, a1)) in sa.iter().enumerate() {
        rasterize_padded_segment_into_grid(
            a0,
            a1,
            grid_pad,
            bounds.x0,
            bounds.y0,
            cell,
            nx,
            ny,
            |cx, cy| {
                cells[cy * nx + cx].push(idx as u32);
            },
        );
    }

    let mut tested_pairs: HashSet<(u32, u32)> = HashSet::new();
    for (bi, &(b0, b1)) in sb.iter().enumerate() {
        let bi_u32 = bi as u32;
        rasterize_padded_segment_into_grid(
            b0,
            b1,
            grid_pad,
            bounds.x0,
            bounds.y0,
            cell,
            nx,
            ny,
            |cx, cy| {
                for &ai_u32 in &cells[cy * nx + cx] {
                    if !tested_pairs.insert((ai_u32, bi_u32)) {
                        continue;
                    }
                    let (a0, a1) = sa[ai_u32 as usize];
                    if segments_within_dist(a0, a1, b0, b1, max_reach) {
                        if let Some((poly, span)) =
                            build_seam_bridge_for_fine_pair(pa, a0, a1, pb, b0, b1)
                        {
                            append_path(&mut bridges, &poly);
                            total_span += span;
                        }
                    }
                }
            },
        );
    }

    (bridges, total_span)
}

fn flattened_boundaries_come_close(a: &PreparedOverlapPath, b: &PreparedOverlapPath) -> bool {
    let inter = a
        .bbox()
        .intersect(b.bbox())
        .inflate(OVERLAP_SEG_PROXIMITY_MM, OVERLAP_SEG_PROXIMITY_MM);
    let filter_segs = |segs: &[(Point, Point)]| -> Vec<(Point, Point)> {
        segs.iter()
            .copied()
            .filter(|&(p0, p1)| {
                let sbb = Rect::new(
                    p0.x.min(p1.x),
                    p0.y.min(p1.y),
                    p0.x.max(p1.x),
                    p0.y.max(p1.y),
                );
                rects_touch_or_overlap(sbb, inter, 0.0)
            })
            .collect()
    };

    let sa = filter_segs(&a.flat_segs);
    if sa.is_empty() {
        return false;
    }
    let sb = filter_segs(&b.flat_segs);
    if sb.is_empty() {
        return false;
    }

    if sa.len() * sb.len() <= 256 {
        for &(a0, a1) in &sa {
            for &(b0, b1) in &sb {
                if segments_within_dist(a0, a1, b0, b1, OVERLAP_SEG_PROXIMITY_MM)
                    && segment_pair_has_shared_interior_witness(a, a0, a1, b, b0, b1)
                {
                    return true;
                }
            }
        }
        return false;
    }

    let bounds = inter.inflate(1e-3, 1e-3);
    let side = (((sa.len() + sb.len()) as f64).sqrt().ceil() as usize).clamp(4, 128);
    let cell =
        (bounds.width().max(bounds.height()) / side as f64).max(OVERLAP_SEG_PROXIMITY_MM * 2.0);
    let nx = ((bounds.width() / cell).ceil() as usize).max(1);
    let ny = ((bounds.height() / cell).ceil() as usize).max(1);
    let mut cells: Vec<Vec<u32>> = vec![Vec::new(); nx * ny];

    for (idx, &(a0, a1)) in sa.iter().enumerate() {
        rasterize_padded_segment_into_grid(
            a0,
            a1,
            OVERLAP_SEG_PAD_MM,
            bounds.x0,
            bounds.y0,
            cell,
            nx,
            ny,
            |cx, cy| {
                cells[cy * nx + cx].push(idx as u32);
            },
        );
    }

    let mut found = false;
    for &(b0, b1) in &sb {
        if found {
            break;
        }
        rasterize_padded_segment_into_grid(
            b0,
            b1,
            OVERLAP_SEG_PAD_MM,
            bounds.x0,
            bounds.y0,
            cell,
            nx,
            ny,
            |cx, cy| {
                if found {
                    return;
                }
                for &ai in &cells[cy * nx + cx] {
                    let (a0, a1) = sa[ai as usize];
                    if segments_within_dist(a0, a1, b0, b1, OVERLAP_SEG_PROXIMITY_MM)
                        && segment_pair_has_shared_interior_witness(a, a0, a1, b, b0, b1)
                    {
                        found = true;
                        return;
                    }
                }
            },
        );
    }
    found
}

/// Exact geometric interior overlap test between two pre-indexed filled paths (respecting cutout holes!).
/// Returns `true` ONLY when their actual filled interiors overlap by `> 0.25 mm²`, skipping expensive
/// boolean `Intersect` whenever interiors do not contain each other and boundaries stay disjoint.
fn paths_geometrically_overlap_prepared(a: &PreparedOverlapPath, b: &PreparedOverlapPath) -> bool {
    if !rects_overlap(a.bbox(), b.bbox()) {
        return false;
    }

    // Fast path: cached interior sample containment
    for &pt in &b.samples {
        if a.indexed.contains_point(pt, a.fill_rule) {
            return true;
        }
    }
    for &pt in &a.samples {
        if b.indexed.contains_point(pt, b.fill_rule) {
            return true;
        }
    }

    // Exact topological boundary filter: if boundaries never come within 2*flatten_tol,
    // no edge-crossing overlap can exist beyond interior containment already checked above.
    if !flattened_boundaries_come_close(a, b) {
        return false;
    }

    let a_local = a.indexed.local_path_overlapping(b.bbox());
    if a_local.elements().is_empty() {
        return false;
    }
    let b_local = b.indexed.local_path_overlapping(a.bbox());
    if b_local.elements().is_empty() {
        return false;
    }

    let total_els = a_local.elements().len() + b_local.elements().len();
    if total_els <= MAX_WELD_ELEMENTS {
        let rule = if a.fill_rule == FillRule::EvenOdd || b.fill_rule == FillRule::EvenOdd {
            FillRule::EvenOdd
        } else {
            FillRule::NonZero
        };
        let inter = shaping::overlay_with(&a_local, &b_local, Op::Intersect, rule);
        return inter.area().abs() > 0.25;
    }

    false
}

struct DisjointSet {
    parent: Vec<usize>,
    rank: Vec<u8>,
}

impl DisjointSet {
    fn new(n: usize) -> Self {
        Self {
            parent: (0..n).collect(),
            rank: vec![0; n],
        }
    }

    fn find(&mut self, mut x: usize) -> usize {
        while self.parent[x] != x {
            self.parent[x] = self.parent[self.parent[x]];
            x = self.parent[x];
        }
        x
    }

    fn union(&mut self, a: usize, b: usize) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra == rb {
            return;
        }
        if self.rank[ra] < self.rank[rb] {
            self.parent[ra] = rb;
        } else if self.rank[ra] > self.rank[rb] {
            self.parent[rb] = ra;
        } else {
            self.parent[rb] = ra;
            self.rank[ra] += 1;
        }
    }
}

/// Welds same-color paths that either overlap in filled interior area OR meet edge-to-edge along a
/// shared butt-joint seam (respecting their original `FillRule` so cutout holes are NEVER filled!),
/// while directly combining disjoint shapes and shapes sitting inside hollow cutouts in `O(K + E)` time.
fn combine_or_weld_same_color_prepared(
    prepared: Vec<PreparedOverlapPath>,
    cancel_flag: Option<&AtomicBool>,
) -> Result<(BezPath, FillRule), String> {
    if prepared.is_empty() {
        return Ok((BezPath::new(), FillRule::NonZero));
    }

    check_cancelled(cancel_flag)?;
    let prepared = decompose_prepared_paths_preserving_holes(prepared, cancel_flag)?;
    if prepared.len() == 1 {
        let single = prepared.into_iter().next().unwrap();
        return Ok((single.path, single.fill_rule));
    }

    check_cancelled(cancel_flag)?;

    let k = prepared.len();
    let out_rule = if prepared.iter().any(|p| p.fill_rule == FillRule::EvenOdd) {
        FillRule::EvenOdd
    } else {
        FillRule::NonZero
    };

    let mut global_bb: Option<Rect> = None;
    let mut total_subs = 0usize;
    let mut total_segs = 0usize;
    for p in &prepared {
        let bb = p.bbox();
        if bb.width().is_finite()
            && bb.height().is_finite()
            && (bb.width() > 0.0 || bb.height() > 0.0)
        {
            global_bb = Some(match global_bb {
                Some(acc) => acc.union(bb),
                None => bb,
            });
        }
        total_subs += p.indexed.subs.len();
        total_segs += p.flat_segs.len();
    }

    let mut uf = DisjointSet::new(k);
    let mut pair_seam_bridges: Vec<(usize, BezPath)> = Vec::new();

    if let Some(raw_bounds) = global_bb {
        let bounds = raw_bounds.inflate(1.0, 1.0);

        // Pass A: 2D Subpath BBox Grid for instant `O(1)` Sample-in-Interior containment clustering
        {
            let side = ((total_subs as f64).sqrt().ceil() as usize).clamp(4, 128);
            let cell = (bounds.width().max(bounds.height()) / side as f64).max(0.5);
            let nx = ((bounds.width() / cell).ceil() as usize).max(1);
            let ny = ((bounds.height() / cell).ceil() as usize).max(1);
            let mut sub_cells: Vec<Vec<(u32, Rect)>> = vec![Vec::new(); nx * ny];
            let mut global_path_subs: Vec<(u32, Rect)> = Vec::new();
            let global_limit = (nx * ny / 4).max(16);

            let clamp_cx = |x: f64| -> usize {
                (((x - bounds.x0) / cell).floor().max(0.0) as usize).min(nx - 1)
            };
            let clamp_cy = |y: f64| -> usize {
                (((y - bounds.y0) / cell).floor().max(0.0) as usize).min(ny - 1)
            };

            for (p_idx, p) in prepared.iter().enumerate() {
                for &(sub_bb, _) in &p.indexed.subs {
                    let cx0 = clamp_cx(sub_bb.x0 - SUBPATH_BBOX_EPS_MM);
                    let cx1 = clamp_cx(sub_bb.x1 + SUBPATH_BBOX_EPS_MM);
                    let cy0 = clamp_cy(sub_bb.y0 - SUBPATH_BBOX_EPS_MM);
                    let cy1 = clamp_cy(sub_bb.y1 + SUBPATH_BBOX_EPS_MM);
                    if (cx1 - cx0 + 1) * (cy1 - cy0 + 1) > global_limit {
                        global_path_subs.push((p_idx as u32, sub_bb));
                    } else {
                        for cy in cy0..=cy1 {
                            for cx in cx0..=cx1 {
                                sub_cells[cy * nx + cx].push((p_idx as u32, sub_bb));
                            }
                        }
                    }
                }
            }

            for (i, p_i) in prepared.iter().enumerate() {
                if (i & 63) == 0 {
                    check_cancelled(cancel_flag)?;
                }
                for &pt in &p_i.samples {
                    if !rect_contains_eps(bounds, pt, 0.0) {
                        continue;
                    }
                    let cx = clamp_cx(pt.x);
                    let cy = clamp_cy(pt.y);
                    for &(j_u32, sub_bb) in global_path_subs
                        .iter()
                        .chain(sub_cells[cy * nx + cx].iter())
                    {
                        let j = j_u32 as usize;
                        if i == j || !rect_contains_eps(sub_bb, pt, SUBPATH_BBOX_EPS_MM) {
                            continue;
                        }
                        if uf.find(i) == uf.find(j) {
                            continue;
                        }
                        if p_i.even_odd_source_group.is_some()
                            && p_i.even_odd_source_group == prepared[j].even_odd_source_group
                        {
                            continue;
                        }
                        if rects_overlap(p_i.bbox(), prepared[j].bbox())
                            && prepared[j]
                                .indexed
                                .contains_point(pt, prepared[j].fill_rule)
                        {
                            uf.union(i, j);
                        }
                    }
                }
            }
        }

        // Pass B: Row-Clamped 2D Segment Grid for exact boundary-crossing & butt-joint seam pairs
        if total_segs > 0 {
            let side = ((total_segs as f64).sqrt().ceil() as usize).clamp(8, 256);
            let cell = (bounds.width().max(bounds.height()) / side as f64)
                .max(OVERLAP_SEG_PROXIMITY_MM * 2.0);
            let nx = ((bounds.width() / cell).ceil() as usize).max(1);
            let ny = ((bounds.height() / cell).ceil() as usize).max(1);
            let mut seg_cells: Vec<Vec<(u32, Point, Point)>> = vec![Vec::new(); nx * ny];
            let mut candidate_pairs: HashSet<(u32, u32)> = HashSet::new();
            let mut seam_candidate_pairs: HashSet<(u32, u32)> = HashSet::new();

            for (p_idx, p) in prepared.iter().enumerate() {
                if (p_idx & 63) == 0 {
                    check_cancelled(cancel_flag)?;
                }
                let pi = p_idx as u32;
                for &(a0, a1) in &p.flat_segs {
                    rasterize_padded_segment_into_grid(
                        a0,
                        a1,
                        OVERLAP_SEG_PAD_MM,
                        bounds.x0,
                        bounds.y0,
                        cell,
                        nx,
                        ny,
                        |cx, cy| {
                            let bucket = &mut seg_cells[cy * nx + cx];
                            for &(pj, b0, b1) in bucket.iter() {
                                if pj == pi {
                                    continue;
                                }
                                let pair = if pj < pi { (pj, pi) } else { (pi, pj) };
                                let need_seam = !seam_candidate_pairs.contains(&pair);
                                let need_ov = !candidate_pairs.contains(&pair)
                                    && uf.find(pi as usize) != uf.find(pj as usize);
                                if !need_seam && !need_ov {
                                    continue;
                                }
                                if !segments_within_dist(a0, a1, b0, b1, OVERLAP_SEG_PROXIMITY_MM) {
                                    continue;
                                }
                                let other = &prepared[pj as usize];
                                if need_seam
                                    && segment_pair_has_butt_joint_seam_witness(
                                        p, a0, a1, other, b0, b1,
                                    )
                                {
                                    seam_candidate_pairs.insert(pair);
                                }
                                if need_ov
                                    && !(p.even_odd_source_group.is_some()
                                        && p.even_odd_source_group == other.even_odd_source_group)
                                    && segment_pair_has_shared_interior_witness(
                                        p, a0, a1, other, b0, b1,
                                    )
                                {
                                    candidate_pairs.insert(pair);
                                }
                            }
                            bucket.push((pi, a0, a1));
                        },
                    );
                }
            }

            // First resolve butt-joint seam pairs and collect their fine non-protruding seam bridges
            let mut sorted_seam_pairs: Vec<(u32, u32)> = seam_candidate_pairs.into_iter().collect();
            sorted_seam_pairs.sort_unstable();

            for (pair_idx, (i_u32, j_u32)) in sorted_seam_pairs.into_iter().enumerate() {
                if (pair_idx & 31) == 0 {
                    check_cancelled(cancel_flag)?;
                }
                let (i, j) = (i_u32 as usize, j_u32 as usize);
                let (pa, pb) = (&prepared[i], &prepared[j]);
                let (bridges, total_span) = build_same_color_seam_bridges(pa, pb);
                if !bridges.elements().is_empty() && total_span >= SAME_COLOR_SEAM_MIN_TOTAL_SPAN_MM
                {
                    uf.union(i, j);
                    pair_seam_bridges.push((i, bridges));
                }
            }

            let mut sorted_pairs: Vec<(u32, u32)> = candidate_pairs.into_iter().collect();
            sorted_pairs.sort_unstable();

            for (pair_idx, (i_u32, j_u32)) in sorted_pairs.into_iter().enumerate() {
                if (pair_idx & 31) == 0 {
                    check_cancelled(cancel_flag)?;
                }
                let (i, j) = (i_u32 as usize, j_u32 as usize);
                if uf.find(i) == uf.find(j) {
                    continue;
                }
                let (pa, pb) = (&prepared[i], &prepared[j]);
                if pa.even_odd_source_group.is_some()
                    && pa.even_odd_source_group == pb.even_odd_source_group
                {
                    continue;
                }
                if !rects_overlap(pa.bbox(), pb.bbox()) {
                    continue;
                }
                let a_local = pa.indexed.local_path_overlapping(pb.bbox());
                if a_local.elements().is_empty() {
                    continue;
                }
                let b_local = pb.indexed.local_path_overlapping(pa.bbox());
                if b_local.elements().is_empty() {
                    continue;
                }
                if a_local.elements().len() + b_local.elements().len() <= MAX_WELD_ELEMENTS {
                    let rule =
                        if pa.fill_rule == FillRule::EvenOdd || pb.fill_rule == FillRule::EvenOdd {
                            FillRule::EvenOdd
                        } else {
                            FillRule::NonZero
                        };
                    let inter = shaping::overlay_with(&a_local, &b_local, Op::Intersect, rule);
                    if inter.area().abs() > 0.005 {
                        uf.union(i, j);
                    }
                }
            }
        }
    }

    // Reconstruct deterministic clusters in original input Z-sequence
    let mut root_to_cluster: HashMap<usize, usize> = HashMap::new();
    let mut clusters: Vec<Vec<(BezPath, FillRule)>> = Vec::new();
    for (idx, item) in prepared.into_iter().enumerate() {
        let root = uf.find(idx);
        if let Some(&c_idx) = root_to_cluster.get(&root) {
            clusters[c_idx].push((item.path, item.fill_rule));
        } else {
            let c_idx = clusters.len();
            root_to_cluster.insert(root, c_idx);
            clusters.push(vec![(item.path, item.fill_rule)]);
        }
    }

    let mut cluster_seam_bridges: Vec<BezPath> = vec![BezPath::new(); clusters.len()];
    for (member_idx, bridge_path) in pair_seam_bridges {
        let root = uf.find(member_idx);
        if let Some(&c_idx) = root_to_cluster.get(&root) {
            append_path(&mut cluster_seam_bridges[c_idx], &bridge_path);
        }
    }

    let mut combined = BezPath::new();
    for (cluster, raw_bridges) in clusters.into_iter().zip(cluster_seam_bridges) {
        check_cancelled(cancel_flag)?;
        if cluster.len() == 1 {
            append_path(&mut combined, &cluster[0].0);
            continue;
        }
        let total_els: usize = cluster.iter().map(|(p, _)| p.elements().len()).sum();
        let has_even_odd = cluster.iter().any(|(_, r)| *r == FillRule::EvenOdd);
        let has_non_zero = cluster.iter().any(|(_, r)| *r == FillRule::NonZero);
        let cluster_rule = if has_even_odd {
            FillRule::EvenOdd
        } else {
            FillRule::NonZero
        };
        if total_els <= MAX_WELD_ELEMENTS {
            // Binary tree-reduction weld (`O(log K)` depth) + optional NonZero seam bridge stitch +
            // `onto_sources` curve recovery so internal overlaps & butt-joint seams dissolve completely.
            let empty_path = BezPath::new();
            let mut layer: Vec<BezPath> = cluster
                .iter()
                .map(|(p, r)| {
                    if has_even_odd && has_non_zero && *r == FillRule::NonZero {
                        let norm_nz =
                            shaping::overlay_with(p, &empty_path, Op::Weld, FillRule::NonZero);
                        if norm_nz.elements().is_empty() {
                            p.clone()
                        } else {
                            norm_nz
                        }
                    } else {
                        p.clone()
                    }
                })
                .collect();
            let mut weld_ok = true;
            while layer.len() > 1 && weld_ok {
                check_cancelled(cancel_flag)?;
                let mut next_layer = Vec::with_capacity(layer.len().div_ceil(2));
                let mut iter = layer.into_iter();
                while let Some(a) = iter.next() {
                    if let Some(b) = iter.next() {
                        let welded = shaping::overlay_with(&a, &b, Op::Weld, cluster_rule);
                        if welded.elements().is_empty() {
                            weld_ok = false;
                            break;
                        }
                        next_layer.push(welded);
                    } else {
                        next_layer.push(a);
                    }
                }
                layer = next_layer;
            }
            if weld_ok {
                if let Some(mut acc) = layer.into_iter().next() {
                    if !acc.elements().is_empty() {
                        if !raw_bridges.elements().is_empty() {
                            let solid_bridges = shaping::overlay_with(
                                &raw_bridges,
                                &empty_path,
                                Op::Weld,
                                FillRule::NonZero,
                            );
                            if !solid_bridges.elements().is_empty() {
                                let bridged = shaping::overlay_with(
                                    &acc,
                                    &solid_bridges,
                                    Op::Weld,
                                    cluster_rule,
                                );
                                if !bridged.elements().is_empty() {
                                    acc = bridged;
                                }
                            }
                        }
                        let source_refs: Vec<&BezPath> = cluster.iter().map(|(p, _)| p).collect();
                        let rejoined = shaping::onto_sources(&acc, &source_refs);
                        if !rejoined.elements().is_empty()
                            && split_subpaths(&rejoined).len() == split_subpaths(&acc).len()
                            && count_path_nodes(&rejoined) <= count_path_nodes(&acc) + 2
                        {
                            let area_acc = estimate_visual_ink_area(&acc, cluster_rule);
                            let area_rej = estimate_visual_ink_area(&rejoined, cluster_rule);
                            if (area_rej - area_acc).abs() <= area_acc * 0.01 + 0.5 {
                                acc = rejoined;
                            }
                        }
                        append_path(&mut combined, &acc);
                        continue;
                    }
                }
            }
        }
        for (p, _) in cluster {
            append_path(&mut combined, &p);
        }
    }
    Ok((combined, out_rule))
}

fn combine_or_weld_same_color(paths: Vec<(BezPath, FillRule)>) -> (BezPath, FillRule) {
    let prepared: Vec<PreparedOverlapPath> = paths
        .into_iter()
        .map(|(p, r)| PreparedOverlapPath::new(p, r))
        .collect();
    combine_or_weld_same_color_prepared(prepared, None)
        .unwrap_or_else(|_| (BezPath::new(), FillRule::NonZero))
}

fn point_to_segment_dist(p: Point, a: Point, b: Point) -> f64 {
    let ab = b - a;
    let len2 = ab.hypot2();
    if len2 <= 1e-24 {
        return (p - a).hypot();
    }
    let t = ((p - a).dot(ab) / len2).clamp(0.0, 1.0);
    (p - (a + ab * t)).hypot()
}

fn unit_vec2(v: Vec2) -> Option<Vec2> {
    let len = v.hypot();
    (len > 1e-9).then(|| v / len)
}

/// Canonicalizes a single closed subpath before & after Bezier node reduction:
/// 1) Fuses micro-duplicate steps (`< MICRO_SEGMENT_MM`) so tiny jitter doesn't corrupt tangents.
/// 2) Demotes degenerate flat `CurveTo` (`perp_dist <= flat_tol_mm`) into pure `LineTo`.
/// 3) Coalesces collinear `LineTo` runs (including across `MoveTo`/`ClosePath`) without cumulative drift.
/// 4) Rotates `MoveTo` to the sharpest corner (or leftmost extremum on smooth ovals) so `reduce_nodes`
///    never artificially pins an arbitrary mid-arc start node.
fn canonicalize_subpath_geometry(
    sub: &BezPath,
    flat_tol_mm: f64,
    collinear_tol_mm: f64,
) -> BezPath {
    #[derive(Clone)]
    enum CanonKind {
        Line(Vec<Point>),
        Cubic(Point, Point),
    }

    #[derive(Clone)]
    struct CanonSpan {
        start: Point,
        end: Point,
        kind: CanonKind,
    }

    let norm = nodes::normalize(sub);
    let els = norm.elements();
    let Some(&PathEl::MoveTo(first_pt)) = els.first() else {
        return norm;
    };

    let mut segs: Vec<CanonSpan> = Vec::new();
    let mut cur = first_pt;
    for el in &els[1..] {
        match *el {
            PathEl::LineTo(p) => {
                segs.push(CanonSpan {
                    start: cur,
                    end: p,
                    kind: CanonKind::Line(vec![p]),
                });
                cur = p;
            }
            PathEl::CurveTo(c1, c2, p) => {
                segs.push(CanonSpan {
                    start: cur,
                    end: p,
                    kind: CanonKind::Cubic(c1, c2),
                });
                cur = p;
            }
            PathEl::ClosePath => {
                if (cur - first_pt).hypot() > 1e-9 {
                    segs.push(CanonSpan {
                        start: cur,
                        end: first_pt,
                        kind: CanonKind::Line(vec![first_pt]),
                    });
                    cur = first_pt;
                }
                break;
            }
            _ => {}
        }
    }
    if (cur - first_pt).hypot() > 1e-9 {
        segs.push(CanonSpan {
            start: cur,
            end: first_pt,
            kind: CanonKind::Line(vec![first_pt]),
        });
    }
    if segs.is_empty() {
        return norm;
    }

    // 1. Fuse micro-degenerate jitter steps while maintaining exact C0 closure
    let mut i = 0usize;
    while i < segs.len() && segs.len() > 2 {
        let len = (segs[i].end - segs[i].start).hypot();
        let is_micro = match segs[i].kind {
            CanonKind::Line(_) => len < MICRO_SEGMENT_MM,
            CanonKind::Cubic(c1, c2) => {
                len < MICRO_SEGMENT_MM
                    && (c1 - segs[i].start).hypot() < flat_tol_mm
                    && (c2 - segs[i].start).hypot() < flat_tol_mm
            }
        };
        if is_micro {
            let target_end = segs[i].end;
            let prev_idx = if i == 0 { segs.len() - 1 } else { i - 1 };
            let delta = target_end - segs[prev_idx].end;
            segs[prev_idx].end = target_end;
            if let CanonKind::Cubic(_, ref mut c2) = segs[prev_idx].kind {
                *c2 += delta;
            }
            segs.remove(i);
        } else {
            i += 1;
        }
    }

    // 2. Demote flat cubics whose handles lie on the chord into pure straight lines
    for seg in &mut segs {
        if let CanonKind::Cubic(c1, c2) = seg.kind {
            if point_to_segment_dist(c1, seg.start, seg.end) <= flat_tol_mm
                && point_to_segment_dist(c2, seg.start, seg.end) <= flat_tol_mm
            {
                seg.kind = CanonKind::Line(vec![seg.end]);
            }
        }
    }

    // 3. Coalesce collinear LineTo chains (including wrap-around across index 0 and tiny seam-cap jogs) with zero drift
    let mut merged_any = true;
    while merged_any && segs.len() > 3 {
        merged_any = false;
        let n = segs.len();
        for idx in 0..n {
            let next_idx = (idx + 1) % n;
            let (a, b, c) = (segs[idx].start, segs[idx].end, segs[next_idx].end);
            if (b - a).dot(c - b) > 0.0 && (c - a).hypot() > MICRO_SEGMENT_MM {
                let can_merge = match (&segs[idx].kind, &segs[next_idx].kind) {
                    (CanonKind::Line(pts1), CanonKind::Line(pts2)) => pts1
                        .iter()
                        .chain(pts2.iter())
                        .all(|&pt| point_to_segment_dist(pt, a, c) <= collinear_tol_mm),
                    _ => false,
                };
                if can_merge {
                    let mut combined_pts = match &segs[idx].kind {
                        CanonKind::Line(p) => p.clone(),
                        _ => Vec::new(),
                    };
                    if let CanonKind::Line(p2) = &segs[next_idx].kind {
                        combined_pts.extend(p2.iter().copied());
                    }
                    segs[idx].end = c;
                    segs[idx].kind = CanonKind::Line(combined_pts);
                    segs.remove(next_idx);
                    merged_any = true;
                    break;
                }
            }

            // 3b. Collapse 3-segment collinear rail across a tiny seam-bridge cap jog (`<= 0.12 mm`)
            if n > 4 && (c - b).hypot() <= SAME_COLOR_SEAM_MAX_GAP_MM * 1.5 {
                let next2_idx = (idx + 2) % n;
                let d = segs[next2_idx].end;
                let chord = d - a;
                if chord.hypot() > MIN_CORNER_LEG_MM
                    && (b - a).dot(chord) > 0.0
                    && (d - c).dot(chord) > 0.0
                {
                    let can_merge3 =
                        match (&segs[idx].kind, &segs[next_idx].kind, &segs[next2_idx].kind) {
                            (
                                CanonKind::Line(pts1),
                                CanonKind::Line(pts2),
                                CanonKind::Line(pts3),
                            ) => pts1
                                .iter()
                                .chain(pts2.iter())
                                .chain(pts3.iter())
                                .all(|&pt| point_to_segment_dist(pt, a, d) <= collinear_tol_mm),
                            _ => false,
                        };
                    if can_merge3 {
                        let mut combined_pts = match &segs[idx].kind {
                            CanonKind::Line(p) => p.clone(),
                            _ => Vec::new(),
                        };
                        if let CanonKind::Line(p2) = &segs[next_idx].kind {
                            combined_pts.extend(p2.iter().copied());
                        }
                        if let CanonKind::Line(p3) = &segs[next2_idx].kind {
                            combined_pts.extend(p3.iter().copied());
                        }
                        segs[idx].end = d;
                        segs[idx].kind = CanonKind::Line(combined_pts);
                        if next2_idx > next_idx {
                            segs.remove(next2_idx);
                            segs.remove(next_idx);
                        } else {
                            // Wrapped around index 0 (`next_idx == n - 1, next2_idx == 0` or `next_idx == 0, next2_idx == 1`)
                            let hi = next_idx.max(next2_idx);
                            let lo = next_idx.min(next2_idx);
                            segs.remove(hi);
                            segs.remove(lo);
                        }
                        merged_any = true;
                        break;
                    }
                }
            }
        }
    }

    // 4. Rotate closed loop so MoveTo sits at the sharpest corner (or leftmost extremum on smooth ovals)
    let n = segs.len();
    if n >= 2 {
        let arrive_dir = |s: &CanonSpan| -> Vec2 {
            match s.kind {
                CanonKind::Line(_) => unit_vec2(s.end - s.start).unwrap_or(Vec2::new(1.0, 0.0)),
                CanonKind::Cubic(c1, c2) => unit_vec2(s.end - c2)
                    .or_else(|| unit_vec2(s.end - c1))
                    .or_else(|| unit_vec2(s.end - s.start))
                    .unwrap_or(Vec2::new(1.0, 0.0)),
            }
        };
        let leave_dir = |s: &CanonSpan| -> Vec2 {
            match s.kind {
                CanonKind::Line(_) => unit_vec2(s.end - s.start).unwrap_or(Vec2::new(1.0, 0.0)),
                CanonKind::Cubic(c1, c2) => unit_vec2(c1 - s.start)
                    .or_else(|| unit_vec2(c2 - s.start))
                    .or_else(|| unit_vec2(s.end - s.start))
                    .unwrap_or(Vec2::new(1.0, 0.0)),
            }
        };
        let mut best_corner: Option<(usize, f64)> = None;
        for k in 0..n {
            let prev_k = (k + n - 1) % n;
            let tin = arrive_dir(&segs[prev_k]);
            let tout = leave_dir(&segs[k]);
            let turn = tin.cross(tout).atan2(tin.dot(tout)).abs();
            if best_corner.map_or(true, |(_, bt)| turn > bt) {
                best_corner = Some((k, turn));
            }
        }
        let rot = match best_corner {
            Some((k, turn)) if turn > 0.20 => k,
            _ => (0..n)
                .min_by(|&a, &b| {
                    (segs[a].start.x, segs[a].start.y)
                        .partial_cmp(&(segs[b].start.x, segs[b].start.y))
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .unwrap_or(0),
        };
        if rot > 0 {
            segs.rotate_left(rot);
        }
    }

    let mut out = BezPath::new();
    let p0 = segs[0].start;
    out.move_to(p0);
    let last_idx = segs.len() - 1;
    for (idx, s) in segs.iter().enumerate() {
        match s.kind {
            CanonKind::Line(_) => {
                if !(idx == last_idx && (s.end - p0).hypot() < 1e-7) {
                    out.line_to(s.end);
                }
            }
            CanonKind::Cubic(c1, c2) => {
                out.curve_to(c1, c2, s.end);
            }
        }
    }
    out.close_path();
    out
}

struct SeamShapeEntry {
    indexed: IndexedCompoundPath,
    fill_rule: FillRule,
}

/// Spatial index over all color layers' boundaries to distinguish true butt-joint color seams
/// from free contours and safely backed/overlapped contours in `O(1)` average cell lookup.
struct SeamGuardOracle {
    entries: Vec<SeamShapeEntry>,
    segs: Vec<(usize, Point, Point)>,
    x0: f64,
    y0: f64,
    cell: f64,
    nx: usize,
    ny: usize,
    cells: Vec<Vec<usize>>,
    page_w: f64,
    page_h: f64,
    fg_start_idx: usize,
}

impl SeamGuardOracle {
    fn build(shapes: &[Shape], page_w: f64, page_h: f64, background_solidified: bool) -> Self {
        let mut entries = Vec::with_capacity(shapes.len());
        let mut segs: Vec<(usize, Point, Point)> = Vec::new();
        let mut global_bb: Option<Rect> = None;

        for shape in shapes.iter() {
            let ShapeKind::Path { path, .. } = &shape.kind else {
                continue;
            };
            let indexed = IndexedCompoundPath::new(path);
            let bb = indexed.bbox;
            global_bb = Some(match global_bb {
                Some(acc) => acc.union(bb),
                None => bb,
            });
            let entry_idx = entries.len();
            entries.push(SeamShapeEntry {
                indexed,
                fill_rule: shape.fill_rule,
            });

            let mut start = Point::ZERO;
            let mut cur = Point::ZERO;
            tracedraw_core::geometry::flatten(path, 0.06, &mut |el| match el {
                PathEl::MoveTo(p) => {
                    start = p;
                    cur = p;
                }
                PathEl::LineTo(p) => {
                    if (p - cur).hypot() > 1e-6 {
                        segs.push((entry_idx, cur, p));
                    }
                    cur = p;
                }
                PathEl::ClosePath => {
                    if (start - cur).hypot() > 1e-6 {
                        segs.push((entry_idx, cur, start));
                    }
                    cur = start;
                }
                _ => {}
            });
        }

        let bounds = global_bb
            .unwrap_or_else(|| Rect::new(0.0, 0.0, page_w.max(1.0), page_h.max(1.0)))
            .inflate(1.0, 1.0);
        let side = ((segs.len() as f64).sqrt().ceil() as usize).clamp(1, 256);
        let cell = (bounds.width().max(bounds.height()) / side as f64).max(SEAM_PROXIMITY_MM * 2.0);
        let nx = ((bounds.width() / cell).ceil() as usize).max(1);
        let ny = ((bounds.height() / cell).ceil() as usize).max(1);
        let mut cells = vec![Vec::new(); nx * ny];

        for (seg_idx, &(_, a, b)) in segs.iter().enumerate() {
            rasterize_padded_segment_into_grid(
                a,
                b,
                SEAM_PROXIMITY_MM,
                bounds.x0,
                bounds.y0,
                cell,
                nx,
                ny,
                |cx, cy| {
                    cells[cy * nx + cx].push(seg_idx);
                },
            );
        }

        Self {
            entries,
            segs,
            x0: bounds.x0,
            y0: bounds.y0,
            cell,
            nx,
            ny,
            cells,
            page_w,
            page_h,
            fg_start_idx: usize::from(background_solidified),
        }
    }

    fn touches_canvas_border(&self, p: Point) -> bool {
        if self.page_w <= 0.0 || self.page_h <= 0.0 {
            return false;
        }
        let m = 0.25;
        p.x <= m || p.y <= m || p.x >= self.page_w - m || p.y >= self.page_h - m
    }

    fn has_nearby_other_contour(&self, own_idx: usize, p: Point) -> bool {
        if p.x < self.x0 || p.y < self.y0 {
            return false;
        }
        let cx = ((p.x - self.x0) / self.cell).floor();
        let cy = ((p.y - self.y0) / self.cell).floor();
        if cx < 0.0 || cy < 0.0 || cx >= self.nx as f64 || cy >= self.ny as f64 {
            return false;
        }
        let bucket = &self.cells[cy as usize * self.nx + cx as usize];
        for &seg_idx in bucket {
            let (s_idx, a, b) = self.segs[seg_idx];
            if s_idx != own_idx && point_to_segment_dist(p, a, b) <= SEAM_PROXIMITY_MM {
                return true;
            }
        }
        false
    }

    /// Returns `true` when point `p` (with unit contour normal `normal`) lies on an unbacked
    /// butt-joint seam with another shape — meaning loosening deviation there could expose a gap.
    fn point_is_unbacked_seam(&self, own_idx: usize, p: Point, normal: Vec2) -> bool {
        if self.touches_canvas_border(p) {
            return true;
        }
        if !self.has_nearby_other_contour(own_idx, p) {
            return false;
        }
        let p_plus = p + normal * SEAM_COVER_MARGIN_MM;
        let p_minus = p - normal * SEAM_COVER_MARGIN_MM;

        // Safe Case 1: An upper shape completely occludes both sides of `own_idx`'s boundary here
        // (e.g. `own_idx` is tucked underneath an upper outline/layer).
        for upper_idx in (own_idx + 1)..self.entries.len() {
            let e = &self.entries[upper_idx];
            if e.indexed.contains_point(p_plus, e.fill_rule)
                && e.indexed.contains_point(p_minus, e.fill_rule)
            {
                return false;
            }
        }

        // Safe Case 2: A non-canvas-BG lower foreground shape continuously backs both sides
        // (e.g. `own_idx` sits on top of a solid dark silhouette base or underfilled neighbor).
        let start = self.fg_start_idx.min(own_idx);
        for lower_idx in start..own_idx {
            let e = &self.entries[lower_idx];
            if e.indexed.contains_point(p_plus, e.fill_rule)
                && e.indexed.contains_point(p_minus, e.fill_rule)
            {
                return false;
            }
        }

        true
    }
}

/// Extracts `(in_start, in_el, out_el)` around `node` in a normalized single closed subpath.
fn closed_subpath_incident_segments(
    norm: &BezPath,
    node: &nodes::Node,
) -> Option<(Point, PathEl, PathEl)> {
    let els = norm.elements();
    let PathEl::MoveTo(p0) = *els.first()? else {
        return None;
    };
    let elem_end = |idx: usize| -> Option<Point> {
        match *els.get(idx)? {
            PathEl::MoveTo(p) | PathEl::LineTo(p) | PathEl::CurveTo(_, _, p) => Some(p),
            PathEl::QuadTo(_, p) => Some(p),
            PathEl::ClosePath => Some(p0),
        }
    };

    let in_idx = nodes::segment_into(norm, node.index)?;
    let in_start = if in_idx > 0 {
        elem_end(in_idx - 1)?
    } else {
        p0
    };
    let in_el = match *els.get(in_idx)? {
        PathEl::ClosePath => PathEl::LineTo(p0),
        other => other,
    };

    let out_el = match *els.get(node.index + 1)? {
        PathEl::ClosePath => PathEl::LineTo(p0),
        other => other,
    };

    Some((in_start, in_el, out_el))
}

fn seg_midpoint_and_normal(start: Point, el: PathEl) -> Option<(Point, Vec2, f64)> {
    match el {
        PathEl::LineTo(end) => {
            let chord = end - start;
            let len = chord.hypot();
            let dir = unit_vec2(chord)?;
            Some((start.lerp(end, 0.5), Vec2::new(-dir.y, dir.x), len))
        }
        PathEl::CurveTo(c1, c2, end) => {
            let cb = CubicBez::new(start, c1, c2, end);
            let mid = cb.eval(0.5);
            let chord_len = (end - start).hypot();
            // Tangent of CubicBez at t = 0.5: 0.75 * ((c2 - start) + (end - c1))
            let tan = unit_vec2((c2 - start) + (end - c1)).or_else(|| unit_vec2(end - start))?;
            Some((mid, Vec2::new(-tan.y, tan.x), chord_len))
        }
        _ => None,
    }
}

fn is_protected_sharp_corner(
    in_start: Point,
    in_el: PathEl,
    node_pos: Point,
    out_el: PathEl,
) -> bool {
    let (len_in, t_in) = match in_el {
        PathEl::LineTo(p) => ((p - in_start).hypot(), unit_vec2(p - in_start)),
        PathEl::CurveTo(c1, c2, p) => (
            (p - in_start).hypot(),
            unit_vec2(p - c2)
                .or_else(|| unit_vec2(p - c1))
                .or_else(|| unit_vec2(p - in_start)),
        ),
        _ => return false,
    };
    let (len_out, t_out) = match out_el {
        PathEl::LineTo(p) => ((p - node_pos).hypot(), unit_vec2(p - node_pos)),
        PathEl::CurveTo(c1, c2, p) => (
            (p - node_pos).hypot(),
            unit_vec2(c1 - node_pos)
                .or_else(|| unit_vec2(c2 - node_pos))
                .or_else(|| unit_vec2(p - node_pos)),
        ),
        _ => return false,
    };
    if len_in < MIN_CORNER_LEG_MM || len_out < MIN_CORNER_LEG_MM {
        return false;
    }
    let (Some(ti), Some(to)) = (t_in, t_out) else {
        return false;
    };
    ti.dot(to) < SHARP_CORNER_COS
}

/// Step 7: Two-Pass Seam-Aware & Corner-Protected Reduce Nodes:
/// - Pass 1 (`seam_tol_mm` ≈ 0.16 pt): Canonicalizes degenerate flat cubics & collinear lines,
///   then removes quantization/weld micro-nodes across ALL contours (100% butt-joint seam safe).
/// - Pass 2 (`free_tol_mm` ≈ 0.48 pt): Applies optimal 1-click "Reduce Nodes" smoothing ONLY to
///   non-corner nodes (`turn <= 28°`) on free or overlap-backed contours, preventing any inter-color gaps!
fn reduce_shape_nodes_seam_aware(
    path: &BezPath,
    shape_idx: usize,
    oracle: Option<&SeamGuardOracle>,
    seam_tol_mm: f64,
    free_tol_mm: f64,
    cancel_flag: Option<&AtomicBool>,
) -> Result<BezPath, String> {
    let mut out = BezPath::new();
    let collinear_tol = (seam_tol_mm * 0.5).max(FLAT_CUBIC_TOL_MM);

    for (sub_i, sub) in split_subpaths(path).into_iter().enumerate() {
        if (sub_i & 31) == 0 {
            check_cancelled(cancel_flag)?;
        }
        let mut cur = canonicalize_subpath_geometry(&sub, FLAT_CUBIC_TOL_MM, collinear_tol);

        // Pass 1: Seam-safe universal reduction (handles >= 3-node subpaths too!)
        if count_path_nodes(&cur) >= 3 {
            let candidate = nodes::reduce_nodes(&cur, seam_tol_mm);
            if !candidate.elements().is_empty() {
                cur = canonicalize_subpath_geometry(&candidate, FLAT_CUBIC_TOL_MM, collinear_tol);
            }
        }

        // Pass 2: Optimal smooth reduction on non-corner, non-unbacked-seam nodes
        if free_tol_mm > seam_tol_mm && count_path_nodes(&cur) >= 3 {
            let norm = nodes::normalize(&cur);
            let path_nodes = nodes::nodes(&norm);
            let mut chosen: Vec<usize> = Vec::with_capacity(path_nodes.len());

            for (n_i, n) in path_nodes.iter().enumerate() {
                if (n_i & 127) == 0 {
                    check_cancelled(cancel_flag)?;
                }
                let Some((in_start, in_el, out_el)) = closed_subpath_incident_segments(&norm, n)
                else {
                    continue;
                };
                if is_protected_sharp_corner(in_start, in_el, n.pos, out_el) {
                    continue;
                }
                if let Some(guard) = oracle {
                    let Some((mid_in, norm_in, _)) = seg_midpoint_and_normal(in_start, in_el)
                    else {
                        continue;
                    };
                    let Some((mid_out, norm_out, _)) = seg_midpoint_and_normal(n.pos, out_el)
                    else {
                        continue;
                    };
                    let avg_norm = unit_vec2(norm_in + norm_out).unwrap_or(norm_in);
                    if guard.point_is_unbacked_seam(shape_idx, n.pos, avg_norm)
                        || guard.point_is_unbacked_seam(shape_idx, mid_in, norm_in)
                        || guard.point_is_unbacked_seam(shape_idx, mid_out, norm_out)
                    {
                        continue;
                    }
                }
                chosen.push(n.index);
            }

            if !chosen.is_empty() {
                let pass2 = nodes::reduce_chosen_nodes(&norm, &chosen, free_tol_mm);
                if !pass2.elements().is_empty() {
                    cur = canonicalize_subpath_geometry(&pass2, FLAT_CUBIC_TOL_MM, collinear_tol);
                }
            }
        }

        let _ = ensure_subpath_closed(&mut cur);
        append_path(&mut out, &cur);
    }
    Ok(out)
}

/// Checks whether a subpath touches any outer edge of the artboard (within 1.5% margin).
fn subpath_touches_canvas_edge(bb: Rect, page_w: f64, page_h: f64) -> bool {
    let mx = page_w * 0.015;
    let my = page_h * 0.015;
    bb.x0 <= mx || bb.y0 <= my || bb.x1 >= page_w - mx || bb.y1 >= page_h - my
}

/// Checks if a point lies inside a single closed subpath (independent fill, ignoring winding sign).
fn point_in_subpath(sub: &BezPath, pt: Point) -> bool {
    sub.bounding_box().contains(pt) && sub.winding(pt) != 0
}

/// Performs CorelDRAW-style "Combine -> Break Apart -> Weld" on a background path:
/// breaks the compound path into independent closed subpaths, then welds them together
/// so every interior cutout hole inside the outer silhouette is filled completely solid.
fn break_apart_and_weld_solid(path: &BezPath) -> BezPath {
    let subs = split_subpaths(path);
    if subs.len() <= 1 {
        return path.clone();
    }

    // Sort descending by enclosed area so the outer boundary comes first.
    let mut ranked: Vec<(f64, Rect, BezPath)> = subs
        .into_iter()
        .map(|s| (s.area().abs(), s.bounding_box(), s))
        .collect();
    ranked.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));

    // Break apart: drop any subpath strictly contained inside a larger outer boundary
    // (those are interior cutout holes), and weld any non-contained sibling pieces.
    let mut kept_outers: Vec<(Rect, BezPath)> = Vec::new();
    for (_, bb, sub) in ranked {
        let probe = bb.center();
        let inside_existing = kept_outers.iter().any(|(outer_bb, outer_path)| {
            outer_bb.x0 <= bb.x0 + 1e-3
                && outer_bb.y0 <= bb.y0 + 1e-3
                && outer_bb.x1 >= bb.x1 - 1e-3
                && outer_bb.y1 >= bb.y1 - 1e-3
                && point_in_subpath(outer_path, probe)
        });
        if !inside_existing {
            kept_outers.push((bb, sub));
        }
    }

    if kept_outers.len() == 1 {
        return kept_outers.into_iter().next().unwrap().1;
    }

    let outer_paths: Vec<(BezPath, FillRule)> = kept_outers
        .into_iter()
        .map(|(_, p)| (p, FillRule::NonZero))
        .collect();
    combine_or_weld_same_color(outer_paths).0
}

/// Scales a Pattern SVG proportionally to `target_size_pt` shortest side while locking the
/// declared tile artboard frame (when valid) so seamless repeat borders never shift.
fn resize_pattern_tile(
    curves: &mut [FlattenedCurve],
    declared_size: Size,
    target_size_pt: f64,
) -> (f64, f64) {
    let dw = declared_size.width;
    let dh = declared_size.height;
    if dw.is_finite() && dh.is_finite() && dw > 0.0 && dh > 0.0 {
        if let Some(bounds) = curves_bounding_box(curves) {
            let within_tile = bounds.x0 >= -dw * 0.25
                && bounds.y0 >= -dh * 0.25
                && bounds.x1 <= dw * 1.25
                && bounds.y1 <= dh * 1.25;
            if within_tile {
                let shortest = dw.min(dh);
                let target_mm = target_size_pt.max(0.0) * PT_TO_MM;
                let scale = if target_mm > 0.0 {
                    (target_mm / shortest) * 1.0002
                } else {
                    1.0
                };
                let transform = Affine::scale(scale);
                for c in curves.iter_mut() {
                    c.path.apply_affine(transform);
                }
                return (dw * scale, dh * scale);
            }
        }
    }
    resize_and_fit_curves(curves, target_size_pt)
}

/// Auto-detects whether a Logo/Mascot artwork has a full-canvas background (not an isolated
/// icon/wreath/frame), extracts it BEFORE foreground color combining, and solidifies it via
/// Combine -> Break Apart -> Weld so Layer 0 is 100% solid with zero cutout holes.
fn extract_and_solidify_background_curves(
    curves: &mut Vec<FlattenedCurve>,
    page_w: f64,
    page_h: f64,
    ids: &mut IdSource,
) -> Option<Shape> {
    if page_w <= 0.0 || page_h <= 0.0 {
        return None;
    }

    // Guard: an isolated single-color frame/border has no foreground shapes inside it.
    let mut distinct_colors: HashSet<[u8; 3]> = HashSet::new();
    let mut non_solid_count = 0usize;
    for c in curves.iter() {
        if let Some(rgb) = c.solid_rgb {
            distinct_colors.insert(rgb);
        } else {
            non_solid_count += 1;
        }
    }
    if distinct_colors.len() + non_solid_count < 2 {
        return None;
    }

    let canvas_area = page_w * page_h;

    // Pattern 1: Scan for a solid curve whose outer contour spans >= 92% W x >= 92% H
    // and covers >= 85% of the canvas area (rectangle or rounded-rect backdrop, never a circle ~78% or wreath),
    // even if it isn't literally at index 0 in the source SVG!
    let mut full_bg_match: Option<(usize, Color, [u8; 3])> = None;
    for (idx, curve) in curves.iter().enumerate() {
        let (Fill::Solid(bg_color), Some(bg_rgb)) = (curve.fill.clone(), curve.solid_rgb) else {
            continue;
        };
        let subs = split_subpaths(&curve.path);
        let max_outer = subs
            .iter()
            .map(|s| (s.area().abs(), s.bounding_box()))
            .max_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

        if let Some((outer_area, outer_bb)) = max_outer {
            let covers_canvas = outer_bb.width() >= page_w * 0.92
                && outer_bb.height() >= page_h * 0.92
                && outer_area >= canvas_area * 0.85;
            if covers_canvas {
                full_bg_match = Some((idx, bg_color, bg_rgb));
                break;
            }
        }
    }

    if let Some((bg_idx, bg_color, bg_rgb)) = full_bg_match {
        let removed = curves.remove(bg_idx);
        let solid = break_apart_and_weld_solid(&removed.path);

        // Also strip any other stray edge-touching pieces of the same background color
        // (while keeping interior foreground details of that same color, e.g. white eyes!).
        let mut remaining: Vec<FlattenedCurve> = Vec::with_capacity(curves.len());
        for mut curve in std::mem::take(curves) {
            if curve.solid_rgb == Some(bg_rgb) {
                let mut interior_only = BezPath::new();
                for sub in split_subpaths(&curve.path) {
                    if !subpath_touches_canvas_edge(sub.bounding_box(), page_w, page_h) {
                        append_path(&mut interior_only, &sub);
                    }
                }
                if !interior_only.elements().is_empty() {
                    curve.path = interior_only;
                    remaining.push(curve);
                }
            } else {
                remaining.push(curve);
            }
        }
        *curves = remaining;

        let mut bg_shape = Shape::new(
            tracedraw_core::ShapeId(ids.next()),
            ShapeKind::Path {
                path: solid,
                closed: true,
            },
        );
        bg_shape.fill = Fill::Solid(bg_color);
        bg_shape.stroke = None;
        bg_shape.opacity = 1.0;
        bg_shape.fill_rule = FillRule::NonZero;
        return Some(bg_shape);
    }

    // Pattern 2: Background was sliced into 2+ corner/edge pieces of the same solid color
    // by a full-bleed foreground subject crossing the canvas.
    let corners = [
        Point::new(page_w * 0.008, page_h * 0.008),
        Point::new(page_w * 0.992, page_h * 0.008),
        Point::new(page_w * 0.992, page_h * 0.992),
        Point::new(page_w * 0.008, page_h * 0.992),
    ];

    let mut corner_votes: Vec<(Color, [u8; 3], [bool; 4])> = Vec::new();
    for curve in curves.iter() {
        let (Fill::Solid(color), Some(rgb)) = (&curve.fill, curve.solid_rgb) else {
            continue;
        };
        let subs = split_subpaths(&curve.path);
        let mut hits = [false; 4];
        let mut any_hit = false;
        for (ci, &corner) in corners.iter().enumerate() {
            if subs.iter().any(|s| point_in_subpath(s, corner)) {
                hits[ci] = true;
                any_hit = true;
            }
        }
        if any_hit {
            if let Some(entry) = corner_votes.iter_mut().find(|(_, r, _)| *r == rgb) {
                for ci in 0..4 {
                    entry.2[ci] |= hits[ci];
                }
            } else {
                corner_votes.push((*color, rgb, hits));
            }
        }
    }

    let winner = corner_votes
        .into_iter()
        .find(|(_, _, hits)| hits.iter().filter(|&&h| h).count() >= 3);

    let (bg_color, bg_rgb, _) = winner?;

    // Verify edge-touching pieces of bg_rgb span >= 96% of artboard width & height
    let mut edge_union: Option<Rect> = None;
    for curve in curves.iter() {
        if curve.solid_rgb != Some(bg_rgb) {
            continue;
        }
        for sub in split_subpaths(&curve.path) {
            let bb = sub.bounding_box();
            if subpath_touches_canvas_edge(bb, page_w, page_h) {
                edge_union = Some(match edge_union {
                    Some(acc) => acc.union(bb),
                    None => bb,
                });
            }
        }
    }

    let u = edge_union?;
    if u.width() < page_w * 0.96 || u.height() < page_h * 0.96 {
        return None;
    }

    // Remove only the edge-touching background cutout pieces (keeping interior same-color
    // highlights like white eye sparkles safely in foreground!) and create a clean 4-node solid
    // full-artboard background rectangle for Layer 0.
    let mut bg_rect = BezPath::new();
    bg_rect.move_to(Point::new(0.0, 0.0));
    bg_rect.line_to(Point::new(page_w, 0.0));
    bg_rect.line_to(Point::new(page_w, page_h));
    bg_rect.line_to(Point::new(0.0, page_h));
    bg_rect.close_path();

    let mut bg_shape = Shape::new(
        tracedraw_core::ShapeId(ids.next()),
        ShapeKind::Path {
            path: bg_rect,
            closed: true,
        },
    );
    bg_shape.fill = Fill::Solid(bg_color);
    bg_shape.stroke = None;
    bg_shape.opacity = 1.0;
    bg_shape.fill_rule = FillRule::NonZero;

    let mut remaining: Vec<FlattenedCurve> = Vec::with_capacity(curves.len());
    for mut curve in std::mem::take(curves) {
        if curve.solid_rgb == Some(bg_rgb) {
            let mut interior_only = BezPath::new();
            for sub in split_subpaths(&curve.path) {
                if !subpath_touches_canvas_edge(sub.bounding_box(), page_w, page_h) {
                    append_path(&mut interior_only, &sub);
                }
            }
            if !interior_only.elements().is_empty() {
                curve.path = interior_only;
                remaining.push(curve);
            }
        } else {
            remaining.push(curve);
        }
    }
    *curves = remaining;

    Some(bg_shape)
}

/// Builds a clean, XSS-safe preview document from the original imported SVG (pre-optimization)
/// aligned consistently with the chosen optimization mode so Before vs After matches 1:1.
fn build_before_preview_doc(
    imported_shapes: Vec<Shape>,
    imported_size: Size,
    mode: VectorOptimizerMode,
) -> Document {
    let mut doc = Document::new("before", imported_size);
    doc.pages[0].layers[0].shapes = imported_shapes;

    if mode == VectorOptimizerMode::Pattern
        && imported_size.width.is_finite()
        && imported_size.height.is_finite()
        && imported_size.width > 0.0
        && imported_size.height > 0.0
    {
        return doc;
    }

    let artwork_bounds = doc.pages[0]
        .layers
        .iter()
        .flat_map(|l| l.shapes.iter())
        .map(|s| s.bounds())
        .filter(|b| {
            b.width().is_finite() && b.height().is_finite() && (b.width() > 0.0 || b.height() > 0.0)
        })
        .reduce(|a, b| a.union(b));

    if let Some(b) = artwork_bounds {
        let shift = Affine::translate((-b.x0, -b.y0));
        for layer in &mut doc.pages[0].layers {
            for shape in &mut layer.shapes {
                shape.transform_by(shift);
            }
        }
        doc.pages[0].size = Size::new(b.width().max(1.0), b.height().max(1.0));
    }
    doc
}

/// Runs the full 8-step Microstock Vector Optimizer pipeline and returns the optimized Document + stats.
#[cfg(test)]
pub fn optimize_svg_document(
    svg_text: &str,
    mode: VectorOptimizerMode,
    up_size: bool,
    min_size_pt: f64,
    remove_outlines: bool,
    combine_by_color: bool,
) -> Result<(Document, VectorOptimizeStats), String> {
    optimize_svg_document_with_options(
        svg_text,
        mode,
        ColorMergePreset::Smart,
        up_size,
        min_size_pt,
        remove_outlines,
        combine_by_color,
    )
}

/// Runs the full 8-step Microstock Vector Optimizer pipeline with configurable perceptual color merge.
pub fn optimize_svg_document_with_options(
    svg_text: &str,
    mode: VectorOptimizerMode,
    color_merge: ColorMergePreset,
    up_size: bool,
    min_size_pt: f64,
    remove_outlines: bool,
    combine_by_color: bool,
) -> Result<(Document, VectorOptimizeStats), String> {
    optimize_svg_document_cancellable(
        svg_text,
        mode,
        color_merge,
        up_size,
        min_size_pt,
        remove_outlines,
        combine_by_color,
        None,
    )
}

fn optimize_svg_document_cancellable(
    svg_text: &str,
    mode: VectorOptimizerMode,
    color_merge: ColorMergePreset,
    up_size: bool,
    min_size_pt: f64,
    remove_outlines: bool,
    combine_by_color: bool,
    cancel_flag: Option<&AtomicBool>,
) -> Result<(Document, VectorOptimizeStats), String> {
    check_cancelled(cancel_flag)?;
    let mut ids = IdSource::default();
    let imported = tracedraw_io::svg_import::parse(svg_text, &mut ids)
        .map_err(|err| format!("SVG parse error: {err}"))?;
    optimize_vector_shapes_cancellable(
        imported.shapes,
        imported.size,
        mode,
        color_merge,
        up_size,
        min_size_pt,
        remove_outlines,
        combine_by_color,
        &mut ids,
        cancel_flag,
    )
}

/// Shared 8-step Microstock Vector Optimizer engine operating directly on in-memory `Shape`s
/// (used by both SVG → EPS Optimizer and Raster → EPS Auto-Tracer with zero intermediate serialization).
pub fn optimize_vector_shapes_with_options(
    imported_shapes: Vec<Shape>,
    declared_size: Size,
    mode: VectorOptimizerMode,
    color_merge: ColorMergePreset,
    up_size: bool,
    min_size_pt: f64,
    remove_outlines: bool,
    combine_by_color: bool,
    ids_ref: &mut IdSource,
) -> Result<(Document, VectorOptimizeStats), String> {
    optimize_vector_shapes_cancellable(
        imported_shapes,
        declared_size,
        mode,
        color_merge,
        up_size,
        min_size_pt,
        remove_outlines,
        combine_by_color,
        ids_ref,
        None,
    )
}

fn optimize_vector_shapes_cancellable(
    imported_shapes: Vec<Shape>,
    declared_size: Size,
    mode: VectorOptimizerMode,
    color_merge: ColorMergePreset,
    up_size: bool,
    min_size_pt: f64,
    remove_outlines: bool,
    combine_by_color: bool,
    mut ids_ref: &mut IdSource,
    cancel_flag: Option<&AtomicBool>,
) -> Result<(Document, VectorOptimizeStats), String> {
    check_cancelled(cancel_flag)?;
    let ids = &mut ids_ref;
    let mut stats = VectorOptimizeStats::default();

    // Steps 1 & 2: Ungroup, Convert to Curves, Remove Outlines, Strip Ghost/Bitmap, Flatten Opacity
    let mut curves: Vec<FlattenedCurve> = Vec::new();
    ungroup_convert_and_strip(
        imported_shapes,
        Affine::IDENTITY,
        1.0,
        remove_outlines,
        &mut curves,
        &mut stats.shapes_before,
        &mut stats.nodes_before,
    );

    if curves.is_empty() {
        return Err("No valid vector fills found in artwork.".to_string());
    }
    check_cancelled(cancel_flag)?;

    // Step 3: Resize proportional to target shortest side (default 2100 pt)
    let target_pt = if up_size {
        if min_size_pt > 0.0 {
            min_size_pt
        } else {
            DEFAULT_MIN_SIZE_PT
        }
    } else {
        0.0
    };
    let (mut page_w_mm, mut page_h_mm) = if up_size {
        match mode {
            VectorOptimizerMode::Pattern => {
                resize_pattern_tile(&mut curves, declared_size, target_pt)
            }
            VectorOptimizerMode::LogoMascot => resize_and_fit_curves(&mut curves, target_pt),
        }
    } else {
        (declared_size.width, declared_size.height)
    };

    // Step 4 & 5: Clean stray micro-subpaths (< 1.5 pt), close open paths, remove identical duplicates
    let stray_mm = STRAY_THRESHOLD_PT * PT_TO_MM;
    let mut seen_duplicates: HashSet<([u8; 3], i64, i64, i64, i64, i64, usize)> = HashSet::new();
    let mut cleaned_curves: Vec<FlattenedCurve> = Vec::with_capacity(curves.len());

    for (c_idx, curve) in curves.into_iter().enumerate() {
        if (c_idx & 63) == 0 {
            check_cancelled(cancel_flag)?;
        }
        let mut kept_path = BezPath::new();
        for mut sub in split_subpaths(&curve.path) {
            if subpath_is_stray(&sub, stray_mm) {
                stats.stray_removed += 1;
                continue;
            }
            if ensure_subpath_closed(&mut sub) {
                stats.open_paths_closed += 1;
            }
            if let Some(rgb) = curve.solid_rgb {
                let fp = duplicate_fingerprint(rgb, &sub);
                if !seen_duplicates.insert(fp) {
                    stats.duplicates_removed += 1;
                    continue;
                }
            }
            append_path(&mut kept_path, &sub);
        }
        if !kept_path.elements().is_empty() {
            cleaned_curves.push(FlattenedCurve {
                fill: curve.fill,
                solid_rgb: curve.solid_rgb,
                opacity: curve.opacity,
                fill_rule: curve.fill_rule,
                path: kept_path,
            });
        }
    }

    if cleaned_curves.is_empty() {
        return Err("All shapes were removed as empty or micro-debris.".to_string());
    }
    check_cancelled(cancel_flag)?;

    // Re-fit artboard after stray cleanup ONLY in Logo/Mascot mode.
    // In Pattern mode, tile boundaries stay locked so seamless repeat edges never shift!
    if mode == VectorOptimizerMode::LogoMascot && up_size && stats.stray_removed > 0 {
        let (w, h) = resize_and_fit_curves(&mut cleaned_curves, target_pt);
        page_w_mm = w;
        page_h_mm = h;
    }

    // Step 5.5: Perceptual Dominant-Area Color Merge (`CIEDE2000`) BEFORE background & weld
    // Unifies visually indistinguishable tracing splits (e.g. `#0001AF` + `#0001C8`, `#FEC600` + `#FDD300`)
    // into their largest-area dominant color so adjacent pieces weld seamlessly into single curves.
    let (colors_before_merge, _) = if combine_by_color {
        snap_similar_colors_to_dominant_palette(
            &mut cleaned_curves,
            color_merge.delta_e_threshold(),
            &mut stats.duplicates_removed,
        )
    } else {
        let uniq: HashSet<[u8; 3]> = cleaned_curves.iter().filter_map(|c| c.solid_rgb).collect();
        (uniq.len(), uniq.len())
    };
    stats.colors_before = colors_before_merge;
    check_cancelled(cancel_flag)?;

    // Step 6A (Logo/Mascot only): Extract & solidify full-canvas background FIRST so its
    // full-canvas bounding box never interferes with foreground same-color combining.
    let solid_bg_shape = if mode == VectorOptimizerMode::LogoMascot {
        extract_and_solidify_background_curves(&mut cleaned_curves, page_w_mm, page_h_mm, ids)
    } else {
        None
    };
    stats.background_solidified = solid_bg_shape.is_some();
    check_cancelled(cancel_flag)?;

    // Step 6B: Group & Combine / Weld per Color according to active mode
    enum LayerSlot {
        SolidGroup {
            color: Color,
            rgb: [u8; 3],
            paths: Vec<PreparedOverlapPath>,
        },
        Passthrough {
            fill: Fill,
            solid_rgb: Option<[u8; 3]>,
            opacity: f64,
            prepared: PreparedOverlapPath,
        },
    }

    impl LayerSlot {
        fn geometrically_overlaps(&self, other: &PreparedOverlapPath) -> bool {
            match self {
                LayerSlot::SolidGroup { paths, .. } => paths
                    .iter()
                    .any(|p| paths_geometrically_overlap_prepared(p, other)),
                LayerSlot::Passthrough { prepared, .. } => {
                    paths_geometrically_overlap_prepared(prepared, other)
                }
            }
        }
    }

    let mut slots: Vec<LayerSlot> = Vec::new();

    if combine_by_color {
        match mode {
            VectorOptimizerMode::Pattern => {
                // Pattern mode: strict Full Global Combine (1 Color = 1 Object) in first-seen Z-order,
                // preserving all cutout holes (NO Solid BG, NO destructive NonZero hole filling).
                let mut color_to_slot: HashMap<[u8; 3], usize> = HashMap::new();
                for (c_idx, curve) in cleaned_curves.into_iter().enumerate() {
                    if (c_idx & 63) == 0 {
                        check_cancelled(cancel_flag)?;
                    }
                    let prep = PreparedOverlapPath::new(curve.path, curve.fill_rule);
                    if let (Fill::Solid(color), Some(rgb)) = (curve.fill.clone(), curve.solid_rgb) {
                        if let Some(&idx) = color_to_slot.get(&rgb) {
                            if let LayerSlot::SolidGroup { paths, .. } = &mut slots[idx] {
                                paths.push(prep);
                            }
                        } else {
                            let idx = slots.len();
                            color_to_slot.insert(rgb, idx);
                            slots.push(LayerSlot::SolidGroup {
                                color,
                                rgb,
                                paths: vec![prep],
                            });
                        }
                    } else {
                        slots.push(LayerSlot::Passthrough {
                            fill: curve.fill,
                            solid_rgb: curve.solid_rgb,
                            opacity: curve.opacity,
                            prepared: prep,
                        });
                    }
                }
            }
            VectorOptimizerMode::LogoMascot => {
                // Logo/Mascot mode: Bidirectional Z-Order Safe Combine (Push-Down + Pull-Up Hoist)
                for (c_idx, curve) in cleaned_curves.into_iter().enumerate() {
                    if (c_idx & 31) == 0 {
                        check_cancelled(cancel_flag)?;
                    }
                    let prep = PreparedOverlapPath::new(curve.path, curve.fill_rule);
                    if let (Fill::Solid(color), Some(rgb)) = (curve.fill.clone(), curve.solid_rgb) {
                        let mut target_idx: Option<usize> = None;

                        for idx in (0..slots.len()).rev() {
                            if let LayerSlot::SolidGroup { rgb: slot_rgb, .. } = &slots[idx] {
                                if *slot_rgb == rgb {
                                    target_idx = Some(idx);
                                    break;
                                }
                            }
                            if slots[idx].geometrically_overlaps(&prep) {
                                break;
                            }
                        }

                        if let Some(idx) = target_idx {
                            if let LayerSlot::SolidGroup { paths, .. } = &mut slots[idx] {
                                paths.push(prep);
                            }
                        } else {
                            let mut hoist_indices: Vec<usize> = Vec::new();
                            for cand_idx in 0..slots.len() {
                                let LayerSlot::SolidGroup {
                                    rgb: cand_rgb,
                                    paths: cand_paths,
                                    ..
                                } = &slots[cand_idx]
                                else {
                                    continue;
                                };
                                if *cand_rgb != rgb {
                                    continue;
                                }
                                let blocked_above =
                                    ((cand_idx + 1)..slots.len()).any(|above_idx| {
                                        if let LayerSlot::SolidGroup { rgb: above_rgb, .. } =
                                            &slots[above_idx]
                                        {
                                            if *above_rgb == rgb {
                                                return false;
                                            }
                                        }
                                        cand_paths
                                            .iter()
                                            .any(|cp| slots[above_idx].geometrically_overlaps(cp))
                                    });
                                if !blocked_above {
                                    hoist_indices.push(cand_idx);
                                }
                            }

                            let mut merged_paths: Vec<PreparedOverlapPath> = Vec::new();
                            for &h_idx in hoist_indices.iter().rev() {
                                if let LayerSlot::SolidGroup { mut paths, .. } = slots.remove(h_idx)
                                {
                                    merged_paths.append(&mut paths);
                                }
                            }
                            merged_paths.push(prep);
                            slots.push(LayerSlot::SolidGroup {
                                color,
                                rgb,
                                paths: merged_paths,
                            });
                        }
                    } else {
                        slots.push(LayerSlot::Passthrough {
                            fill: curve.fill,
                            solid_rgb: curve.solid_rgb,
                            opacity: curve.opacity,
                            prepared: prep,
                        });
                    }
                }
            }
        }
    } else {
        for curve in cleaned_curves {
            let prep = PreparedOverlapPath::new(curve.path, curve.fill_rule);
            slots.push(LayerSlot::Passthrough {
                fill: curve.fill,
                solid_rgb: curve.solid_rgb,
                opacity: curve.opacity,
                prepared: prep,
            });
        }
    }

    // Build final merged color shapes (Layer 0 = solidified background if detected, then foreground)
    let mut merged_shapes: Vec<Shape> = Vec::with_capacity(slots.len() + 1);
    let mut unique_colors: HashSet<[u8; 3]> = HashSet::new();

    if let Some(bg) = solid_bg_shape {
        if let Fill::Solid(c) = bg.fill {
            let bg_rgb = c.to_rgb8();
            if stats.colors_before == 0 {
                stats.colors_before = 1;
            }
            unique_colors.insert(bg_rgb);
        }
        merged_shapes.push(bg);
    }

    for slot in slots {
        check_cancelled(cancel_flag)?;
        match slot {
            LayerSlot::SolidGroup {
                color, rgb, paths, ..
            } => {
                unique_colors.insert(rgb);
                let (merged, merged_rule) =
                    combine_or_weld_same_color_prepared(paths, cancel_flag)?;
                if merged.elements().is_empty() {
                    continue;
                }
                let mut s = Shape::new(
                    tracedraw_core::ShapeId(ids.next()),
                    ShapeKind::Path {
                        path: merged,
                        closed: true,
                    },
                );
                s.fill = Fill::Solid(color);
                s.stroke = None;
                s.opacity = 1.0;
                s.fill_rule = merged_rule;
                merged_shapes.push(s);
            }
            LayerSlot::Passthrough {
                fill,
                solid_rgb,
                opacity,
                prepared,
            } => {
                if let Some(rgb) = solid_rgb {
                    unique_colors.insert(rgb);
                }
                if prepared.path.elements().is_empty() {
                    continue;
                }
                let mut s = Shape::new(
                    tracedraw_core::ShapeId(ids.next()),
                    ShapeKind::Path {
                        path: prepared.path,
                        closed: true,
                    },
                );
                s.fill = fill;
                s.stroke = None;
                s.opacity = opacity;
                s.fill_rule = prepared.fill_rule;
                merged_shapes.push(s);
            }
        }
    }

    // Step 7: Two-Pass Seam-Aware & Corner-Protected Reduce Nodes per Color
    check_cancelled(cancel_flag)?;
    let seam_tol_mm = REDUCE_NODES_SEAM_TOLERANCE_PT * PT_TO_MM;
    let free_tol_mm = REDUCE_NODES_FREE_TOLERANCE_PT * PT_TO_MM;
    let seam_oracle = SeamGuardOracle::build(
        &merged_shapes,
        page_w_mm,
        page_h_mm,
        stats.background_solidified,
    );

    let mut reduced_paths: Vec<Option<BezPath>> = Vec::with_capacity(merged_shapes.len());
    for (s_idx, shape) in merged_shapes.iter().enumerate() {
        check_cancelled(cancel_flag)?;
        match &shape.kind {
            ShapeKind::Path { path, .. } => {
                let reduced = reduce_shape_nodes_seam_aware(
                    path,
                    s_idx,
                    Some(&seam_oracle),
                    seam_tol_mm,
                    free_tol_mm,
                    cancel_flag,
                )?;
                reduced_paths.push((!reduced.elements().is_empty()).then_some(reduced));
            }
            _ => reduced_paths.push(None),
        }
    }

    let mut final_shapes: Vec<Shape> = Vec::with_capacity(merged_shapes.len());
    let mut nodes_after = 0usize;

    for (mut shape, reduced_opt) in merged_shapes.into_iter().zip(reduced_paths) {
        if matches!(shape.kind, ShapeKind::Path { .. }) {
            let Some(reduced) = reduced_opt else {
                continue;
            };
            nodes_after += count_path_nodes(&reduced);
            shape.kind = ShapeKind::Path {
                path: reduced,
                closed: true,
            };
        }
        final_shapes.push(shape);
    }

    let mut doc = Document::new("vector-optimized", Size::new(page_w_mm, page_h_mm));
    doc.pages[0].layers[0].shapes = final_shapes;

    stats.width_pt = page_w_mm / PT_TO_MM;
    stats.height_pt = page_h_mm / PT_TO_MM;
    stats.shapes_after = doc.pages[0].layers[0].shapes.len();
    stats.nodes_after = nodes_after;
    stats.colors_count = unique_colors.len();

    Ok((doc, stats))
}

#[cfg(test)]
pub fn convert_svg_string_to_eps(
    svg_text: &str,
    mode: VectorOptimizerMode,
    up_size: bool,
    min_size_pt: f64,
    remove_outlines: bool,
    combine_by_color: bool,
) -> Result<(String, VectorOptimizeStats), String> {
    convert_svg_string_to_eps_with_options(
        svg_text,
        mode,
        ColorMergePreset::Smart,
        up_size,
        min_size_pt,
        remove_outlines,
        combine_by_color,
    )
}

#[cfg(test)]
pub fn convert_svg_string_to_eps_with_options(
    svg_text: &str,
    mode: VectorOptimizerMode,
    color_merge: ColorMergePreset,
    up_size: bool,
    min_size_pt: f64,
    remove_outlines: bool,
    combine_by_color: bool,
) -> Result<(String, VectorOptimizeStats), String> {
    convert_svg_string_to_eps_cancellable(
        svg_text,
        mode,
        color_merge,
        up_size,
        min_size_pt,
        remove_outlines,
        combine_by_color,
        None,
    )
}

fn convert_svg_string_to_eps_cancellable(
    svg_text: &str,
    mode: VectorOptimizerMode,
    color_merge: ColorMergePreset,
    up_size: bool,
    min_size_pt: f64,
    remove_outlines: bool,
    combine_by_color: bool,
    cancel_flag: Option<&AtomicBool>,
) -> Result<(String, VectorOptimizeStats), String> {
    let (doc, stats) = optimize_svg_document_cancellable(
        svg_text,
        mode,
        color_merge,
        up_size,
        min_size_pt,
        remove_outlines,
        combine_by_color,
        cancel_flag,
    )?;

    check_cancelled(cancel_flag)?;
    let eps = tracedraw_io::eps::page_to_eps(&doc, 0);
    if eps.trim().is_empty() {
        return Err("Empty EPS output generated.".to_string());
    }
    Ok((eps, stats))
}

fn read_svg_lossy(svg_path: &Path) -> Result<String, String> {
    let bytes = std::fs::read(svg_path).map_err(|e| format!("Read failed: {e}"))?;
    Ok(match String::from_utf8(bytes) {
        Ok(s) => s,
        Err(err) => String::from_utf8_lossy(err.as_bytes()).into_owned(),
    })
}

fn sanitize_eps_dsc_title(raw_stem: &str) -> String {
    let cleaned: String = raw_stem
        .chars()
        .map(|c| {
            if c.is_ascii_graphic() || c == ' ' {
                if matches!(c, '%' | '(' | ')') {
                    '_'
                } else {
                    c
                }
            } else if c.is_alphanumeric() {
                c
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");

    if cleaned.is_empty() {
        "artwork".to_string()
    } else {
        cleaned.chars().take(180).collect()
    }
}

fn convert_single_file(
    svg_path: &Path,
    eps_path: &Path,
    mode: VectorOptimizerMode,
    color_merge: ColorMergePreset,
    up_size: bool,
    min_size_pt: f64,
    remove_outlines: bool,
    combine_by_color: bool,
    cancel_flag: Option<&AtomicBool>,
) -> Result<VectorOptimizeStats, String> {
    check_cancelled(cancel_flag)?;
    let svg_text = read_svg_lossy(svg_path)?;
    let (mut doc, stats) = optimize_svg_document_cancellable(
        &svg_text,
        mode,
        color_merge,
        up_size,
        min_size_pt,
        remove_outlines,
        combine_by_color,
        cancel_flag,
    )?;

    // Preserve the original input filename stem in EPS %%Title so microstock portals
    // (such as Adobe Stock) auto-read the real asset name instead of "vector-optimized".
    if let Some(stem) = svg_path.file_stem().and_then(|s| s.to_str()) {
        doc.title = sanitize_eps_dsc_title(stem);
    }

    check_cancelled(cancel_flag)?;
    let eps_content = tracedraw_io::eps::page_to_eps(&doc, 0);
    if eps_content.trim().is_empty() {
        return Err("Empty EPS output generated.".to_string());
    }

    check_cancelled(cancel_flag)?;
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

fn collect_shape_node_points(
    shapes: &[Shape],
    parent_xform: Affine,
    flip: Affine,
    out: &mut Vec<[f64; 2]>,
) {
    for shape in shapes {
        if !shape.visible {
            continue;
        }
        match &shape.kind {
            ShapeKind::Group { children } => {
                collect_shape_node_points(children, parent_xform * shape.transform, flip, out);
            }
            ShapeKind::ClipFrame { frame, contents } => {
                let next_xform = parent_xform * shape.transform;
                collect_shape_node_points(
                    std::slice::from_ref(frame.as_ref()),
                    next_xform,
                    flip,
                    out,
                );
                collect_shape_node_points(contents, next_xform, flip, out);
            }
            _ => {
                let mut path = shape.page_path();
                if parent_xform != Affine::IDENTITY {
                    path.apply_affine(parent_xform);
                }
                let extracted = nodes::nodes(&path);
                if !extracted.is_empty() {
                    for node in extracted {
                        let pt = flip * node.pos;
                        if pt.x.is_finite() && pt.y.is_finite() {
                            out.push([
                                (pt.x * 100.0).round() / 100.0,
                                (pt.y * 100.0).round() / 100.0,
                            ]);
                        }
                    }
                } else {
                    for el in path.elements() {
                        let p_opt = match *el {
                            PathEl::MoveTo(p) | PathEl::LineTo(p) => Some(p),
                            PathEl::QuadTo(_, p) | PathEl::CurveTo(_, _, p) => Some(p),
                            PathEl::ClosePath => None,
                        };
                        if let Some(raw_p) = p_opt {
                            let pt = flip * raw_p;
                            if pt.x.is_finite() && pt.y.is_finite() {
                                out.push([
                                    (pt.x * 100.0).round() / 100.0,
                                    (pt.y * 100.0).round() / 100.0,
                                ]);
                            }
                        }
                    }
                }
            }
        }
    }
}

/// Extracts `(viewbox_size, node_points)` in SVG top-down coordinates matching `page_to_svg(doc, 0)` 1:1.
pub(crate) fn extract_doc_node_points(doc: &Document) -> ([f64; 2], Vec<[f64; 2]>) {
    let Some(page) = doc.pages.first() else {
        return ([100.0, 100.0], Vec::new());
    };
    let w = page.size.width.max(1.0);
    let h = page.size.height.max(1.0);
    let flip = Affine::new([1.0, 0.0, 0.0, -1.0, 0.0, h]);
    let mut raw: Vec<[f64; 2]> = Vec::new();
    for layer in &page.layers {
        if !layer.visible {
            continue;
        }
        collect_shape_node_points(&layer.shapes, Affine::IDENTITY, flip, &mut raw);
    }
    let mut deduped: Vec<[f64; 2]> = Vec::with_capacity(raw.len());
    let mut prev: Option<[f64; 2]> = None;
    for pt in raw {
        if let Some(p0) = prev {
            if (pt[0] - p0[0]).abs() < 1e-3 && (pt[1] - p0[1]).abs() < 1e-3 {
                continue;
            }
        }
        prev = Some(pt);
        deduped.push(pt);
    }
    ([w, h], deduped)
}

/// Fast XSS-safe base64 SVG data URL for queue card thumbnails (`<img src={...} />`).
#[tauri::command]
pub async fn get_converter_svg_thumb(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
        let p = PathBuf::from(path.trim());
        if !is_svg_file(&p) {
            return Err("Not a valid SVG file.".to_string());
        }
        let meta = std::fs::metadata(&p).map_err(|e| format!("Read failed: {e}"))?;
        if meta.len() > 8 * 1024 * 1024 {
            return Err("SVG file is too large for inline thumbnail.".to_string());
        }
        let bytes = std::fs::read(&p).map_err(|e| format!("Read failed: {e}"))?;
        Ok(format!(
            "data:image/svg+xml;base64,{}",
            BASE64.encode(&bytes)
        ))
    })
    .await
    .map_err(|e| format!("Thumbnail task failed: {e}"))?
}

/// On-demand Visual Audit generator: returns safe Before SVG & Optimized After SVG (each with
/// exact embedded Bezier anchor node overlays) + stats without adding memory/disk overhead to batch runs.
#[tauri::command]
pub async fn preview_vector_audit(
    input_path: String,
    mode: Option<String>,
    color_merge: Option<String>,
    up_size: Option<bool>,
    remove_outlines: Option<bool>,
    combine_by_color: Option<bool>,
) -> Result<VectorAuditPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = PathBuf::from(input_path.trim());
        if !is_svg_file(&path) {
            return Err("Selected file is not a valid SVG.".to_string());
        }
        let svg_text = read_svg_lossy(&path)?;
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "vector.svg".to_string());

        let parsed_mode =
            VectorOptimizerMode::from_str_lossy(mode.as_deref().unwrap_or("logo-mascot"));
        let parsed_merge =
            ColorMergePreset::from_str_lossy(color_merge.as_deref().unwrap_or("smart"));
        let opt_up_size = up_size.unwrap_or(true);
        let opt_remove_outlines = remove_outlines.unwrap_or(true);
        let opt_combine_by_color = combine_by_color.unwrap_or(true);

        let mut before_ids = IdSource::default();
        let imported = tracedraw_io::svg_import::parse(&svg_text, &mut before_ids)
            .map_err(|err| format!("SVG parse error: {err}"))?;
        let before_doc = build_before_preview_doc(imported.shapes, imported.size, parsed_mode);
        let before_svg = tracedraw_io::svg::page_to_svg(&before_doc, 0);
        let (before_viewbox, before_nodes) = extract_doc_node_points(&before_doc);

        let (after_doc, stats) = optimize_svg_document_with_options(
            &svg_text,
            parsed_mode,
            parsed_merge,
            opt_up_size,
            DEFAULT_MIN_SIZE_PT,
            opt_remove_outlines,
            opt_combine_by_color,
        )?;
        let after_svg = tracedraw_io::svg::page_to_svg(&after_doc, 0);
        let (after_viewbox, after_nodes) = extract_doc_node_points(&after_doc);

        Ok(VectorAuditPreview {
            file_name,
            before_svg,
            after_svg,
            before_viewbox,
            after_viewbox,
            before_nodes,
            after_nodes,
            stats,
        })
    })
    .await
    .map_err(|e| format!("Preview task failed: {e}"))?
}

#[tauri::command]
pub fn pick_converter_files() -> Result<ScanResult, String> {
    let picked = rfd::FileDialog::new()
        .set_title("Select SVG Files to Optimize")
        .add_filter("SVG Vector Files", &["svg"])
        .pick_files()
        .unwrap_or_default();

    let supported: Vec<&PathBuf> = picked.iter().filter(|p| is_svg_file(p)).collect();
    let files: Vec<String> = supported
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let items: Vec<SvgItemMeta> = supported.iter().map(|p| inspect_svg_meta(p)).collect();

    let default_output_dir = supported
        .first()
        .and_then(|p| p.parent())
        .map(|parent| parent.join("EPS_Output").to_string_lossy().into_owned());

    let total = files.len();
    Ok(ScanResult {
        files,
        items,
        total,
        default_output_dir,
    })
}

#[tauri::command]
pub fn pick_converter_folder(title: Option<String>) -> Result<Option<String>, String> {
    let mut dialog = rfd::FileDialog::new();
    if let Some(t) = title.filter(|s| !s.trim().is_empty()) {
        dialog = dialog.set_title(t);
    }
    Ok(dialog
        .pick_folder()
        .map(|p| p.to_string_lossy().into_owned()))
}

#[tauri::command]
pub fn resolve_dropped_converter_paths(
    paths: Vec<String>,
    recursive: bool,
) -> Result<ScanResult, String> {
    let resolved = expand_paths_to_svgs(&paths, recursive);
    let default_output_dir = paths.first().and_then(|first| {
        let p = PathBuf::from(first.trim());
        if p.is_dir() {
            Some(p.join("EPS_Output").to_string_lossy().into_owned())
        } else {
            p.parent()
                .map(|parent| parent.join("EPS_Output").to_string_lossy().into_owned())
        }
    });
    let total = resolved.len();
    let items: Vec<SvgItemMeta> = resolved.iter().map(|p| inspect_svg_meta(p)).collect();
    let files = resolved
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    Ok(ScanResult {
        files,
        items,
        total,
        default_output_dir,
    })
}

#[tauri::command]
pub fn scan_converter_svgs(input_dir: String, recursive: bool) -> Result<ScanResult, String> {
    let dir = PathBuf::from(input_dir.trim());
    if !dir.is_dir() {
        return Err("Input folder does not exist.".to_string());
    }
    let paths = scan_svg_paths(&dir, recursive);
    let total = paths.len();
    let items: Vec<SvgItemMeta> = paths.iter().map(|p| inspect_svg_meta(p)).collect();
    let files = paths
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let default_output_dir = Some(dir.join("EPS_Output").to_string_lossy().into_owned());
    Ok(ScanResult {
        files,
        items,
        total,
        default_output_dir,
    })
}

#[tauri::command]
pub fn open_converter_folder(path: String) -> Result<(), String> {
    let dir = PathBuf::from(path.trim());
    if !dir.exists() {
        return Err("Folder does not exist.".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn cancel_svg_to_eps_batch<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let state = app.state::<ConverterState>();
    state.cancel_requested.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub fn start_svg_to_eps_batch<R: Runtime>(
    app: AppHandle<R>,
    request: ConvertBatchRequest,
) -> Result<ConvertBatchStartResponse, String> {
    let input_dir_opt = request
        .input_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    let files: Vec<PathBuf> = if !request.files.is_empty() {
        expand_paths_to_svgs(&request.files, request.recursive)
    } else if let Some(ref dir) = input_dir_opt {
        if !dir.is_dir() {
            return Err("Input folder does not exist.".to_string());
        }
        scan_svg_paths(dir, request.recursive)
    } else {
        return Err("Please select at least one SVG file or folder.".to_string());
    };

    if files.is_empty() {
        return Err("No .svg files found.".to_string());
    }

    let output_dir = if !request.output_dir.trim().is_empty() {
        PathBuf::from(request.output_dir.trim())
    } else if let Some(ref dir) = input_dir_opt {
        dir.join("EPS_Output")
    } else if let Some(parent) = files[0].parent() {
        parent.join("EPS_Output")
    } else {
        return Err("Output folder is required.".to_string());
    };

    std::fs::create_dir_all(&output_dir)
        .map_err(|e| format!("Cannot create output folder: {e}"))?;

    let state = app.state::<ConverterState>();
    if state
        .running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("A vector optimization batch is already running.".to_string());
    }
    state.cancel_requested.store(false, Ordering::SeqCst);

    let total_files = files.len();
    let mode = VectorOptimizerMode::from_str_lossy(&request.mode);
    let color_merge = ColorMergePreset::from_str_lossy(&request.color_merge);
    let output_dir_str = output_dir.to_string_lossy().into_owned();
    let running_flag = Arc::clone(&state.running);
    let cancel_flag = Arc::clone(&state.cancel_requested);
    let app_handle = app.clone();

    std::thread::spawn(move || {
        let batch_start = Instant::now();
        let mut succeeded = 0usize;
        let mut failed = 0usize;
        let mut skipped = 0usize;
        let mut cancelled = false;
        let mut last_error: Option<String> = None;

        let mut agg_shapes_before = 0usize;
        let mut agg_shapes_after = 0usize;
        let mut agg_nodes_before = 0usize;
        let mut agg_nodes_after = 0usize;
        let mut agg_stray_removed = 0usize;
        let mut agg_duplicates_removed = 0usize;
        let mut agg_open_paths_closed = 0usize;
        let mut agg_colors_before = 0usize;
        let mut agg_colors_after = 0usize;
        let mut agg_backgrounds_solidified = 0usize;
        let mut processed_files: Vec<OptimizedFileRecord> = Vec::new();

        for (idx, svg_path) in files.iter().enumerate() {
            if cancel_flag.load(Ordering::SeqCst) {
                cancelled = true;
                break;
            }

            let file_start = Instant::now();
            let rel = if request.preserve_structure {
                input_dir_opt
                    .as_ref()
                    .and_then(|dir| svg_path.strip_prefix(dir).ok())
                    .unwrap_or_else(|| Path::new(svg_path.file_name().unwrap_or_default()))
            } else {
                Path::new(svg_path.file_name().unwrap_or_default())
            };
            let mut eps_path = output_dir.join(rel);
            eps_path.set_extension("eps");

            let source_path_str = svg_path.to_string_lossy().into_owned();
            let display_name = rel.to_string_lossy().into_owned();

            if !request.overwrite_existing && eps_path.exists() {
                skipped += 1;
                let existing_size = std::fs::metadata(&eps_path).map(|m| m.len()).ok();
                let _ = app_handle.emit(
                    CONVERTER_PROGRESS_EVENT,
                    ConvertProgressEvent {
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

            // Emit live active filename immediately when starting the file (`current = idx` completed)
            // so the UI never freezes showing the previous file's name during heavy SVGs.
            let _ = app_handle.emit(
                CONVERTER_PROGRESS_EVENT,
                ConvertProgressEvent {
                    current: idx,
                    total: total_files,
                    source_path: source_path_str.clone(),
                    file_name: display_name.clone(),
                    output_path: None,
                    output_size: None,
                    status: "processing".to_string(),
                    message: "Optimizing vector…".to_string(),
                    duration_ms: 0,
                    stats: None,
                },
            );

            match convert_single_file(
                svg_path,
                &eps_path,
                mode,
                color_merge,
                request.up_size,
                request.min_size_pt,
                request.remove_outlines,
                request.combine_by_color,
                Some(cancel_flag.as_ref()),
            ) {
                Ok(stats) => {
                    succeeded += 1;
                    agg_shapes_before += stats.shapes_before;
                    agg_shapes_after += stats.shapes_after;
                    agg_nodes_before += stats.nodes_before;
                    agg_nodes_after += stats.nodes_after;
                    agg_stray_removed += stats.stray_removed;
                    agg_duplicates_removed += stats.duplicates_removed;
                    agg_open_paths_closed += stats.open_paths_closed;
                    agg_colors_before += stats.colors_before;
                    agg_colors_after += stats.colors_count;
                    if stats.background_solidified {
                        agg_backgrounds_solidified += 1;
                    }

                    let out_size = std::fs::metadata(&eps_path).map(|m| m.len()).ok();
                    if request.move_originals
                        && !cancel_flag.load(Ordering::SeqCst)
                        && eps_path != *svg_path
                        && eps_path.is_file()
                    {
                        let _ = std::fs::remove_file(svg_path);
                    }

                    let msg = format!(
                        "{:.0}×{:.0} pt · {}→{} nodes",
                        stats.width_pt, stats.height_pt, stats.nodes_before, stats.nodes_after
                    );
                    processed_files.push(OptimizedFileRecord {
                        file_name: display_name.clone(),
                        input_path: source_path_str.clone(),
                        output_path: eps_path.to_string_lossy().into_owned(),
                        stats: stats.clone(),
                    });
                    let _ = app_handle.emit(
                        CONVERTER_PROGRESS_EVENT,
                        ConvertProgressEvent {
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
                    if err == CANCELLED_ERR || cancel_flag.load(Ordering::SeqCst) {
                        cancelled = true;
                        break;
                    }
                    failed += 1;
                    last_error = Some(err.clone());
                    let _ = app_handle.emit(
                        CONVERTER_PROGRESS_EVENT,
                        ConvertProgressEvent {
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
            CONVERTER_DONE_EVENT,
            ConvertDoneEvent {
                total: total_files,
                succeeded,
                failed,
                skipped,
                cancelled,
                output_dir: output_dir.to_string_lossy().into_owned(),
                total_ms: batch_start.elapsed().as_millis() as u64,
                shapes_before: agg_shapes_before,
                shapes_after: agg_shapes_after,
                nodes_before: agg_nodes_before,
                nodes_after: agg_nodes_after,
                stray_removed: agg_stray_removed,
                duplicates_removed: agg_duplicates_removed,
                open_paths_closed: agg_open_paths_closed,
                colors_before: agg_colors_before,
                colors_after: agg_colors_after,
                backgrounds_solidified: agg_backgrounds_solidified,
                mode: mode.as_str().to_string(),
                color_merge: color_merge.as_str().to_string(),
                last_error,
                files: processed_files,
            },
        );
    });

    Ok(ConvertBatchStartResponse {
        total_files,
        output_dir: output_dir_str,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn optimizes_svg_through_all_8_curator_steps() {
        // Contains:
        // - Nested group & stroke to strip
        // - 2 identical duplicate orange squares (duplicate should be dropped)
        // - 1 tiny stray micro-debris speck (< 1.5 pt after 2100 pt scaling)
        // - 1 open path (should be closed)
        // - 1 dense wavy auto-trace polygon with many redundant collinear nodes (should reduce nodes)
        // - 1 Z-order sandwich: Black base -> White eye -> Black pupil overlapping eye (must preserve Z-order!)
        let sample_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
            <g>
                <rect x="0" y="0" width="100" height="100" fill="#111111" stroke="#ff0000" stroke-width="2"/>
                <rect x="20" y="20" width="60" height="60" fill="#ffffff"/>
                <rect x="40" y="40" width="20" height="20" fill="#111111"/>
                <rect x="5" y="5" width="10" height="10" fill="#ff6600"/>
                <rect x="5" y="5" width="10" height="10" fill="#ff6600"/>
                <rect x="90" y="90" width="0.02" height="0.02" fill="#00ff00"/>
                <path d="M 10 85 L 15 85 L 20 85 L 25 85 L 30 85 L 30 95 L 10 95" fill="#3366ff" stroke="#000000" stroke-width="1"/>
            </g>
        </svg>"##;

        let (eps, stats) = convert_svg_string_to_eps(
            sample_svg,
            VectorOptimizerMode::LogoMascot,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("Vector Optimizer should succeed");

        assert!(eps.starts_with("%!PS-Adobe-"));
        assert!(eps.contains("%%BoundingBox:"));
        assert!(
            stats.width_pt >= DEFAULT_MIN_SIZE_PT && stats.height_pt >= DEFAULT_MIN_SIZE_PT,
            "Shortest side must be >= 2100 pt, got {}x{}",
            stats.width_pt,
            stats.height_pt
        );
        assert_eq!(stats.stray_removed, 1, "Tiny micro-speck must be removed");
        assert_eq!(
            stats.duplicates_removed, 1,
            "Exact duplicate square must be removed"
        );
        assert_eq!(
            stats.open_paths_closed, 1,
            "Open path must be explicitly closed"
        );
        assert!(
            stats.nodes_after < stats.nodes_before,
            "Redundant collinear nodes must be reduced ({} -> {})",
            stats.nodes_before,
            stats.nodes_after
        );
        // Z-order safety: Black base (#111111) and Black pupil (#111111) have White eye (#ffffff)
        // overlapping between them, so Black must remain 2 separate Z-layers (NOT collapsed behind White).
        assert!(
            stats.shapes_after >= 5,
            "Z-order sandwich must stay intact, got {} shapes",
            stats.shapes_after
        );
    }

    #[test]
    fn welds_overlapping_same_color_and_combines_disjoint_same_color() {
        let sample_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
            <rect x="0" y="0" width="40" height="40" fill="#ff6600"/>
            <rect x="20" y="0" width="40" height="40" fill="#ff6600"/>
            <rect x="70" y="60" width="30" height="30" fill="#ff6600"/>
        </svg>"##;

        let (_eps, stats) = convert_svg_string_to_eps(
            sample_svg,
            VectorOptimizerMode::LogoMascot,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("Same-color weld + combine should succeed");

        assert_eq!(stats.shapes_before, 3);
        assert_eq!(
            stats.shapes_after, 1,
            "All 3 orange shapes without other colors between them must merge into 1 color object"
        );
        assert_eq!(stats.colors_count, 1);
    }

    #[test]
    fn detects_and_solidifies_background_with_cutout_holes() {
        // Background rectangle (0..100) with a punched-out hole (25..75) + foreground circle inside
        let sample_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
            <path fill="#ffffff" fill-rule="evenodd" d="M 0 0 H 100 V 100 H 0 Z M 25 25 H 75 V 75 H 25 Z"/>
            <rect x="25" y="25" width="50" height="50" fill="#ff6600"/>
        </svg>"##;

        let (doc, stats) = optimize_svg_document(
            sample_svg,
            VectorOptimizerMode::LogoMascot,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("Background solidify should succeed");

        assert!(
            stats.background_solidified,
            "Full-canvas background with cutout hole must be detected and solidified"
        );
        let bg = &doc.pages[0].layers[0].shapes[0];
        let ShapeKind::Path { path, .. } = &bg.kind else {
            panic!("Expected solidified path at layer 0");
        };
        assert_eq!(
            split_subpaths(path).len(),
            1,
            "Background must have 0 cutout holes (1 solid outer subpath)"
        );
    }

    #[test]
    fn does_not_falsely_solidify_isolated_hollow_frame_or_circle() {
        // Single-color hollow square frame on transparent background (no foreground shapes inside)
        let frame_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
            <path fill="#d4af37" fill-rule="evenodd" d="M 0 0 H 100 V 100 H 0 Z M 15 15 H 85 V 85 H 15 Z"/>
        </svg>"##;
        let (frame_doc, frame_stats) = optimize_svg_document(
            frame_svg,
            VectorOptimizerMode::LogoMascot,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("Frame optimize should succeed");
        assert!(
            !frame_stats.background_solidified,
            "Isolated hollow frame must NOT be filled solid"
        );
        if let ShapeKind::Path { path, .. } = &frame_doc.pages[0].layers[0].shapes[0].kind {
            assert_eq!(
                split_subpaths(path).len(),
                2,
                "Frame hole must be preserved"
            );
        }

        // Circular wreath/badge with foreground center on transparent background (area ~78.5% < 85%)
        let circle_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="50" fill="#1a1a1a"/>
            <circle cx="50" cy="50" r="20" fill="#ff6600"/>
        </svg>"##;
        let (_circle_doc, circle_stats) = optimize_svg_document(
            circle_svg,
            VectorOptimizerMode::LogoMascot,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("Circle badge optimize should succeed");
        assert!(
            !circle_stats.background_solidified,
            "Circular badge on transparent background must NOT be misclassified as canvas background"
        );
    }

    #[test]
    fn logo_mascot_combines_disjoint_foreground_colors_after_solid_bg() {
        // White full background + two distant blue shapes separated by a non-overlapping red middle shape
        let sample_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
            <path fill="#ffffff" fill-rule="evenodd" d="M 0 0 H 100 V 100 H 0 Z M 10 10 H 90 V 90 H 10 Z"/>
            <rect x="10" y="10" width="15" height="15" fill="#0066cc"/>
            <rect x="42" y="42" width="16" height="16" fill="#cc0000"/>
            <rect x="75" y="75" width="15" height="15" fill="#0066cc"/>
        </svg>"##;

        let (_doc, stats) = optimize_svg_document(
            sample_svg,
            VectorOptimizerMode::LogoMascot,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("Logo/Mascot foreground combine should succeed");

        assert!(stats.background_solidified);
        // 1 solid white BG + 1 combined blue foreground + 1 red foreground = 3 shapes total!
        assert_eq!(
            stats.shapes_after, 3,
            "Disjoint same-color foreground shapes after Solid BG must combine into 1 object"
        );
    }

    #[test]
    fn pattern_mode_disables_solid_bg_locks_tile_and_combines_all_same_colors() {
        // Pattern tile with full-bleed base, interleaved repeated colors, and a stray speck
        let pattern_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
            <path fill="#f5efe6" fill-rule="evenodd" d="M 0 0 H 100 V 100 H 0 Z M 20 20 H 40 V 40 H 20 Z"/>
            <rect x="15" y="15" width="20" height="20" fill="#225533"/>
            <rect x="20" y="20" width="20" height="20" fill="#cc4422"/>
            <rect x="25" y="25" width="20" height="20" fill="#225533"/>
            <rect x="65" y="65" width="20" height="20" fill="#cc4422"/>
            <rect x="2" y="2" width="0.02" height="0.02" fill="#000000"/>
        </svg>"##;

        let (doc, stats) = optimize_svg_document(
            pattern_svg,
            VectorOptimizerMode::Pattern,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("Pattern mode optimization should succeed");

        assert!(
            !stats.background_solidified,
            "Pattern mode must NEVER run Solid BG"
        );
        assert_eq!(stats.stray_removed, 1, "Stray speck must be removed");
        assert_eq!(
            stats.shapes_after, 3,
            "Pattern mode must globally combine all shapes into exactly 1 object per unique color (3 colors -> 3 shapes)"
        );
        assert!(
            (stats.width_pt - stats.height_pt).abs() < 1.0,
            "Seamless tile proportions must stay locked, got {}x{}",
            stats.width_pt,
            stats.height_pt
        );
        if let ShapeKind::Path { path, .. } = &doc.pages[0].layers[0].shapes[0].kind {
            assert_eq!(split_subpaths(path).len(), 2);
        }
    }

    #[test]
    fn logo_mascot_combines_foreground_across_hollow_ring_bbox_using_true_geometry() {
        // Big hollow red ring (outer 10..90, inner hole 25..75) sits between two blue shapes:
        // one blue dot inside the hollow center (40..60) and one blue dot outside (2..8).
        // Even though the red ring's rectangular bbox covers the inner blue dot, their actual
        // filled interiors DO NOT overlap, so both blue shapes MUST combine into 1 object!
        let sample_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
            <rect x="2" y="2" width="6" height="6" fill="#0066cc"/>
            <path fill="#cc0000" fill-rule="evenodd" d="M 10 10 H 90 V 90 H 10 Z M 25 25 H 75 V 75 H 25 Z"/>
            <rect x="40" y="40" width="20" height="20" fill="#0066cc"/>
        </svg>"##;

        let (_doc, stats) = optimize_svg_document(
            sample_svg,
            VectorOptimizerMode::LogoMascot,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("True-geometry foreground combine should succeed");

        assert_eq!(
            stats.shapes_after, 2,
            "Blue dot inside hollow ring cutout and blue dot outside have 0 real overlap with red ring and must combine into 1 blue object (2 shapes total)"
        );
    }

    #[test]
    fn logo_mascot_detects_background_even_when_not_at_index_zero() {
        // Background path sits at index 1 (not index 0), plus an extra edge cutout of same color
        let sample_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
            <rect x="35" y="35" width="30" height="30" fill="#ff6600"/>
            <path fill="#ffffff" fill-rule="evenodd" d="M 0 0 H 100 V 100 H 0 Z M 35 35 H 65 V 65 H 35 Z"/>
            <rect x="45" y="45" width="10" height="10" fill="#ffffff"/>
        </svg>"##;

        let (doc, stats) = optimize_svg_document(
            sample_svg,
            VectorOptimizerMode::LogoMascot,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("Non-zero-index background detection should succeed");

        assert!(
            stats.background_solidified,
            "Background not at index 0 must still be detected and solidified at Layer 0"
        );
        // Layer 0 must be solid white background with 1 outer subpath (0 holes)
        if let ShapeKind::Path { path, .. } = &doc.pages[0].layers[0].shapes[0].kind {
            assert_eq!(split_subpaths(path).len(), 1);
        }
        // Interior white highlight (45..55) must still survive on top of orange (total 3 shapes: BG, orange, white highlight)
        assert_eq!(stats.shapes_after, 3);
    }

    #[test]
    fn pattern_mode_preserves_cutout_holes_when_combining_same_color_dot_inside_hole() {
        // Critical regression test: Pattern base color #f5efe6 has an EvenOdd cutout hole (20..80),
        // AND a small #f5efe6 dot (45..55) sitting inside that cutout hole (on top of a dark flower).
        // Pattern mode must combine both into 1 #f5efe6 object WITHOUT filling the 20..80 hole!
        let pattern_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
            <path fill="#f5efe6" fill-rule="evenodd" d="M 0 0 H 100 V 100 H 0 Z M 20 20 H 80 V 80 H 20 Z"/>
            <rect x="20" y="20" width="60" height="60" fill="#225533"/>
            <rect x="45" y="45" width="10" height="10" fill="#f5efe6"/>
        </svg>"##;

        let (doc, stats) = optimize_svg_document(
            pattern_svg,
            VectorOptimizerMode::Pattern,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("Pattern hole-preserving combine should succeed");

        assert!(!stats.background_solidified);
        assert_eq!(
            stats.shapes_after, 2,
            "2 unique colors -> 2 combined objects"
        );
        let base_shape = &doc.pages[0].layers[0].shapes[0];
        let ShapeKind::Path { path, .. } = &base_shape.kind else {
            panic!("Expected combined base path");
        };
        assert_eq!(
            split_subpaths(path).len(),
            3,
            "Base color must preserve all 3 subpaths (outer + cutout hole + center dot) without wiping out the cutout hole"
        );
    }

    #[test]
    fn merges_perceptually_similar_emblem_blues_and_yellows_into_dominant_anchor_and_hoists_z_order(
    ) {
        // Direct verification of the exact user-reported hex pairs:
        // 1) #0001AF vs #0001C8 (Deep Royal Blue) -> CIEDE2000 < 5.5
        // 2) #FEC600 vs #FDD300 (Golden Yellow)   -> CIEDE2000 < 5.5
        let de_blue = ciede2000_rgb([0x00, 0x01, 0xAF], [0x00, 0x01, 0xC8]);
        let de_yellow = ciede2000_rgb([0xFE, 0xC6, 0x00], [0xFD, 0xD3, 0x00]);
        assert!(
            de_blue < 5.5,
            "#0001AF and #0001C8 must be perceptually close in CIEDE2000, got {de_blue}"
        );
        assert!(
            de_yellow < 5.5,
            "#FEC600 and #FDD300 must be perceptually close in CIEDE2000, got {de_yellow}"
        );

        // Simulated emblem layout (like SMP Negeri 5 Manado):
        // - Big #0001C8 blue shield base (dominant blue) + smaller #0001AF blue lettering
        // - Early #FDD300 yellow star at top (10..20, 10..20)
        // - Center #000000 black pen backing (40..60, 40..60)
        // - Larger #FEC600 yellow pen nib sitting ON TOP of black backing (42..58, 42..58) + #FEC600 rice leaf (75..90, 20..80)
        // Expected:
        // - #0001AF snaps to dominant #0001C8 -> 1 combined blue object!
        // - #FDD300 snaps to dominant #FEC600, AND early yellow star hoists above black backing
        //   to join yellow pen nib + rice leaf -> 1 combined yellow object!
        // - Intentional medium gray book (#808080) stays distinct from black (#000000) and white!
        let emblem_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
            <rect x="2" y="2" width="30" height="30" fill="#0001C8"/>
            <rect x="65" y="2" width="12" height="10" fill="#0001AF"/>
            <rect x="10" y="40" width="10" height="10" fill="#FDD300"/>
            <rect x="40" y="40" width="20" height="20" fill="#000000"/>
            <rect x="42" y="42" width="16" height="16" fill="#FEC600"/>
            <rect x="75" y="25" width="20" height="50" fill="#FEC600"/>
            <rect x="30" y="80" width="40" height="12" fill="#808080"/>
        </svg>"##;

        let (doc, stats) = optimize_svg_document_with_options(
            emblem_svg,
            VectorOptimizerMode::LogoMascot,
            ColorMergePreset::Smart,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("Emblem color merge and hoist should succeed");

        assert_eq!(stats.colors_before, 6, "Originally 6 distinct hex codes");
        assert_eq!(
            stats.colors_count, 4,
            "Must snap into 4 clean colors: #0001C8 blue, #FEC600 yellow, #000000 black, #808080 gray"
        );
        assert_eq!(
            stats.shapes_after, 4,
            "Hoist + color merge must produce exactly 1 object per color (4 shapes total)"
        );

        // Dominant anchor check: yellow must be #FEC600 (larger total area than #FDD300) and blue #0001C8
        let final_rgbs: HashSet<[u8; 3]> = doc.pages[0].layers[0]
            .shapes
            .iter()
            .filter_map(|s| match s.fill {
                Fill::Solid(c) => Some(c.to_rgb8()),
                _ => None,
            })
            .collect();
        assert!(final_rgbs.contains(&[0x00, 0x01, 0xC8]));
        assert!(final_rgbs.contains(&[0xFE, 0xC6, 0x00]));
        assert!(final_rgbs.contains(&[0x00, 0x00, 0x00]));
        assert!(final_rgbs.contains(&[0x80, 0x80, 0x80]));
    }

    #[test]
    fn seam_aware_node_reduction_matches_one_click_reduce_without_inter_color_gaps() {
        // 1) Free smooth organic badge (split into 24 short cubic segments around a circle)
        //    + 4-node triangle with a redundant midpoint node + degenerate flat cubic rectangle!
        let mut circle_d = String::new();
        let steps = 24usize;
        let cx = 50.0f64;
        let cy = 50.0f64;
        let r = 35.0f64;
        for i in 0..steps {
            let a0 = (i as f64 / steps as f64) * std::f64::consts::TAU;
            let a1 = ((i + 1) as f64 / steps as f64) * std::f64::consts::TAU;
            let k = (4.0 / 3.0) * ((a1 - a0) * 0.25).tan() * r;
            let p0 = (cx + r * a0.cos(), cy + r * a0.sin());
            let p3 = (cx + r * a1.cos(), cy + r * a1.sin());
            let c1 = (p0.0 - k * a0.sin(), p0.1 + k * a0.cos());
            let c2 = (p3.0 + k * a1.sin(), p3.1 - k * a1.cos());
            if i == 0 {
                circle_d.push_str(&format!("M {:.3} {:.3} ", p0.0, p0.1));
            }
            circle_d.push_str(&format!(
                "C {:.3} {:.3}, {:.3} {:.3}, {:.3} {:.3} ",
                c1.0, c1.1, c2.0, c2.1, p3.0, p3.1
            ));
        }
        circle_d.push('Z');

        // Triangle with redundant collinear midpoint (4 nodes -> must reduce to 3)
        // + Rectangle encoded as 4 degenerate flat cubics (must demote to pure LineTo)
        let free_svg = format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
                <path fill="#6c2bd9" d="{circle_d}"/>
                <path fill="#ffcc00" d="M 40 35 L 50 35 L 60 35 L 50 55 Z"/>
                <path fill="#111111" d="M 5 5 C 8 5, 12 5, 15 5 C 15 8, 15 12, 15 15 C 12 15, 8 15, 5 15 C 5 12, 5 8, 5 5 Z"/>
            </svg>"##
        );

        let (doc, stats) = optimize_svg_document_with_options(
            &free_svg,
            VectorOptimizerMode::LogoMascot,
            ColorMergePreset::Smart,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("Free smooth curve + flat cubic optimization should succeed");

        // 24+4+4 = 32 nodes before -> circle collapses to <= 6 nodes, triangle to 3, square to 4 (<= 14 total!)
        assert!(
            stats.nodes_after <= 14,
            "24-segment circle + 4-node collinear triangle must reduce to <= 14 nodes total, got {} -> {}",
            stats.nodes_before,
            stats.nodes_after
        );

        // Verify clicking 1x Reduce Nodes (`tol = 0.16 mm`) afterward removes 0 additional nodes on the circle & triangle!
        for s in &doc.pages[0].layers[0].shapes {
            if let ShapeKind::Path { path, .. } = &s.kind {
                let manual_one_click = nodes::reduce_nodes(path, 0.16);
                assert_eq!(
                    count_path_nodes(&manual_one_click),
                    count_path_nodes(path),
                    "Output EPS must already be optimal under 1x Reduce Nodes without extra reducible nodes"
                );
            }
        }

        // 2) Butt-joint seam safety test: two distinct colors meeting along a curved S-wave seam
        //    directly over a white full-canvas background (zero underlap!).
        //    Neither side may pull away to expose the white background along the seam!
        let mut left_d = String::from("M 0 0 L 50 0 ");
        let mut right_d = String::from("M 100 0 L 50 0 ");
        for step in 1..=20 {
            let t = step as f64 / 20.0;
            let y = t * 100.0;
            let x = 50.0 + 8.0 * (t * std::f64::consts::TAU).sin();
            left_d.push_str(&format!("L {x:.3} {y:.3} "));
            right_d.push_str(&format!("L {x:.3} {y:.3} "));
        }
        left_d.push_str("L 0 100 Z");
        right_d.push_str("L 100 100 Z");

        let seam_svg = format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
                <rect x="0" y="0" width="100" height="100" fill="#ffffff"/>
                <path fill="#d92b4b" d="{left_d}"/>
                <path fill="#1e40af" d="{right_d}"/>
            </svg>"##
        );

        let (seam_doc, seam_stats) = optimize_svg_document_with_options(
            &seam_svg,
            VectorOptimizerMode::LogoMascot,
            ColorMergePreset::Smart,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("Butt-joint seam optimization should succeed");

        assert!(seam_stats.background_solidified);
        let shapes = &seam_doc.pages[0].layers[0].shapes;
        assert_eq!(shapes.len(), 3);
        let ShapeKind::Path { path: p_left, .. } = &shapes[1].kind else {
            panic!("left shape");
        };
        let ShapeKind::Path { path: p_right, .. } = &shapes[2].kind else {
            panic!("right shape");
        };

        // Measure max seam gap between left & right shapes along all 20 seam sample heights:
        // Note: Document uses Y-up coordinates (`y_doc = page_h - y_svg * scale`).
        // Must stay tightly locked (< 0.08 mm ≈ 0.22 pt on a 740.8 mm / 2100 pt artboard)!
        let page_h = seam_doc.pages[0].size.height;
        let scale = page_h / 100.0;
        for step in 1..20 {
            let t = step as f64 / 20.0;
            let y_mm = page_h - t * 100.0 * scale;
            let x_seam = (50.0 + 8.0 * (t * std::f64::consts::TAU).sin()) * scale;
            let probe_left = Point::new(x_seam - 0.08, y_mm);
            let probe_right = Point::new(x_seam + 0.08, y_mm);
            assert!(
                point_in_filled_path(p_left, probe_left, shapes[1].fill_rule),
                "Left color pulled away from seam at step {step}"
            );
            assert!(
                point_in_filled_path(p_right, probe_right, shapes[2].fill_rule),
                "Right color pulled away from seam at step {step}"
            );
        }
    }

    #[test]
    fn pattern_mode_dense_diagonal_stripes_and_perforated_web_is_lossless_and_cancellable() {
        // Build a perforated 1000x1000 EvenOdd web with 100 cutout holes + 120 disjoint 45° diagonal
        // ribbons whose axis-aligned bounding boxes all overlap each other AND the full-canvas web.
        let mut web_d = String::from("M 0 0 H 1000 V 1000 H 0 Z ");
        let mut dots_svg = String::new();
        for gy in 0..10 {
            for gx in 0..10 {
                let x0 = 40.0 + gx as f64 * 92.0;
                let y0 = 40.0 + gy as f64 * 92.0;
                web_d.push_str(&format!(
                    "M {x0:.1} {y0:.1} H {:.1} V {:.1} H {x0:.1} Z ",
                    x0 + 28.0,
                    y0 + 28.0
                ));
                // Same-color island sitting cleanly inside the EvenOdd hole (0 overlap with web!)
                dots_svg.push_str(&format!(
                    r##"<rect x="{:.1}" y="{:.1}" width="12" height="12" fill="#1e293b"/>"##,
                    x0 + 8.0,
                    y0 + 8.0
                ));
            }
        }

        let mut stripes_svg = String::new();
        for k in 0..120 {
            let offset = -900.0 + k as f64 * 16.0;
            let color = if k % 2 == 0 { "#d97706" } else { "#f8fafc" };
            // Thin 45° diagonal band clipped inside [20..980]
            let x_a = offset.clamp(20.0, 970.0);
            let y_a = (20.0 - offset).clamp(20.0, 970.0);
            let x_b = (970.0 + offset).clamp(30.0, 980.0);
            let y_b = (970.0 - offset).clamp(30.0, 980.0);
            if (x_b - x_a).hypot(y_b - y_a) > 25.0 {
                stripes_svg.push_str(&format!(
                    r#"<path fill="{color}" d="M {x_a:.1} {y_a:.1} L {:.1} {y_a:.1} L {x_b:.1} {:.1} L {:.1} {y_b:.1} Z"/>"#,
                    x_a + 5.0,
                    y_b - 5.0,
                    x_b - 5.0
                ));
            }
        }

        let svg = format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000" viewBox="0 0 1000 1000">
                <path fill="#1e293b" fill-rule="evenodd" d="{web_d}"/>
                {dots_svg}
                {stripes_svg}
            </svg>"##
        );

        // 1) Instant mid-file cancellation check
        let pre_cancelled = AtomicBool::new(true);
        let cancel_res = convert_svg_string_to_eps_cancellable(
            &svg,
            VectorOptimizerMode::Pattern,
            ColorMergePreset::Smart,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
            Some(&pre_cancelled),
        );
        assert_eq!(cancel_res.err().as_deref(), Some(CANCELLED_ERR));

        // 2) Full optimization speed & lossless geometry check
        let t0 = Instant::now();
        let (doc, stats) = optimize_svg_document_with_options(
            &svg,
            VectorOptimizerMode::Pattern,
            ColorMergePreset::Smart,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("Dense diagonal + perforated web pattern must succeed");
        let elapsed = t0.elapsed();

        assert!(
            elapsed.as_millis() < 2_000,
            "Dense diagonal pattern took too long: {} ms",
            elapsed.as_millis()
        );
        assert_eq!(
            stats.shapes_after, 3,
            "3 unique colors must combine into 3 compound shapes"
        );
        // Layer 0 (#1e293b) must preserve 1 outer + 100 holes + 100 inner islands = 201 subpaths!
        let ShapeKind::Path {
            path: base_path, ..
        } = &doc.pages[0].layers[0].shapes[0].kind
        else {
            panic!("Expected combined base path");
        };
        assert_eq!(
            split_subpaths(base_path).len(),
            201,
            "All 100 holes and 100 inner islands must be losslessly preserved"
        );

        // Verify IndexedCompoundPath::winding is bit-for-bit identical to BezPath::winding across grid probes
        let indexed = IndexedCompoundPath::new(base_path);
        let pw = doc.pages[0].size.width;
        let ph = doc.pages[0].size.height;
        for py in 0..25 {
            for px in 0..25 {
                let pt = Point::new(
                    pw * (px as f64 + 0.37) / 25.0,
                    ph * (py as f64 + 0.61) / 25.0,
                );
                assert_eq!(
                    indexed.winding(pt),
                    base_path.winding(pt),
                    "IndexedCompoundPath winding mismatch at {pt:?}"
                );
            }
        }
    }

    #[test]
    fn eps_export_preserves_original_filename_stem_in_dsc_title() {
        let tmp_dir =
            std::env::temp_dir().join(format!("stockstudio_eps_title_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let svg_path = tmp_dir.join("2026-11_pattern_leopard-rosettes-flat_01.svg");
        let eps_path = tmp_dir.join("2026-11_pattern_leopard-rosettes-flat_01.eps");
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="0" y="0" width="100" height="100" fill="#d97706"/></svg>"##;
        std::fs::write(&svg_path, svg).unwrap();

        convert_single_file(
            &svg_path,
            &eps_path,
            VectorOptimizerMode::Pattern,
            ColorMergePreset::Smart,
            true,
            2100.0,
            true,
            true,
            None,
        )
        .expect("EPS conversion must succeed");

        let eps_text = std::fs::read_to_string(&eps_path).unwrap();
        let _ = std::fs::remove_dir_all(&tmp_dir);

        assert!(
            eps_text.contains("%%Title: 2026-11_pattern_leopard-rosettes-flat_01"),
            "Expected EPS %%Title to preserve original filename stem, got header:\n{}",
            eps_text.lines().take(12).collect::<Vec<_>>().join("\n")
        );
        assert!(
            !eps_text.contains("%%Title: vector-optimized"),
            "EPS %%Title must no longer hardcode vector-optimized"
        );
    }

    #[test]
    fn same_color_curved_diagonal_butt_joint_seam_welds_completely_without_leftover_nodes() {
        // Reproduces a 45° diagonal blue bar split across the middle by a curved CubicBez butt-joint
        // seam (both exact 0.0 mm touching with CIEDE2000 color merge AND with a ~0.031 mm SVG rounding
        // micro-gap), verifying that the internal curved seam AND both outer rail junction nodes dissolve.
        for (case_label, gap_dx, gap_dy, color_b) in [
            ("exact_touch_ciede2000_merge", 0.0, 0.0, "#001ad2"),
            ("svg_rounding_micro_gap", 0.003, -0.003, "#0018c8"),
        ] {
            let bx0 = 45.0 + gap_dx;
            let by0 = 45.0 + gap_dy;
            let bc1x = 57.0 + gap_dx;
            let bc1y = 48.0 + gap_dy;
            let bc2x = 52.0 + gap_dx;
            let bc2y = 43.0 + gap_dy;
            let bx1 = 55.0 + gap_dx;
            let by1 = 55.0 + gap_dy;

            let svg = format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
                    <rect x="0" y="0" width="100" height="100" fill="#ffffff"/>
                    <path fill="#0018c8" d="M 10 80 L 45 45 C 52 43 57 48 55 55 L 20 90 Z"/>
                    <path fill="{color_b}" d="M {bx0:.4} {by0:.4} L 80 10 L 90 20 L {bx1:.4} {by1:.4} C {bc1x:.4} {bc1y:.4} {bc2x:.4} {bc2y:.4} {bx0:.4} {by0:.4} Z"/>
                </svg>"##
            );

            let (doc, stats) = optimize_svg_document_with_options(
                &svg,
                VectorOptimizerMode::LogoMascot,
                ColorMergePreset::Smart,
                true,
                DEFAULT_MIN_SIZE_PT,
                true,
                true,
            )
            .unwrap_or_else(|e| panic!("Optimization failed for {case_label}: {e}"));

            assert!(
                stats.background_solidified,
                "{case_label}: white BG must solidify"
            );
            let shapes = &doc.pages[0].layers[0].shapes;
            assert_eq!(
                shapes.len(),
                2,
                "{case_label}: expected 1 solid BG + 1 welded blue bar"
            );

            let ShapeKind::Path {
                path: blue_path, ..
            } = &shapes[1].kind
            else {
                panic!("{case_label}: expected blue path shape");
            };
            let subs = split_subpaths(blue_path);
            assert_eq!(
                subs.len(),
                1,
                "{case_label}: curved butt-joint seam must weld into 1 continuous subpath (got {} subpaths)",
                subs.len()
            );
            let node_count = count_path_nodes(blue_path);
            assert_eq!(
                node_count, 4,
                "{case_label}: outer straight rails must dissolve junction nodes leaving 4 corner nodes (got {node_count}): {:?}",
                blue_path.elements()
            );

            // Verify seam center is solidly filled and zero protrusion exists outside the 45° outer rails
            let page_h = doc.pages[0].size.height;
            let scale = page_h / 100.0;
            let to_doc = |sx: f64, sy: f64| Point::new(sx * scale, page_h - sy * scale);

            let seam_mid = to_doc(53.0, 47.0);
            assert!(
                point_in_filled_path(blue_path, seam_mid, shapes[1].fill_rule),
                "{case_label}: former curved seam interior must be solidly filled"
            );
            // Just outside the two former junction points (45, 45) and (55, 55) perpendicular to the bar
            let outside_top_rail = to_doc(44.8, 44.8);
            let outside_bot_rail = to_doc(55.2, 55.2);
            assert!(
                !point_in_filled_path(blue_path, outside_top_rail, shapes[1].fill_rule),
                "{case_label}: seam bridge must not protrude outside top-left outer rail"
            );
            assert!(
                !point_in_filled_path(blue_path, outside_bot_rail, shapes[1].fill_rule),
                "{case_label}: seam bridge must not protrude outside bottom-right outer rail"
            );
        }
    }

    #[test]
    fn single_compound_path_butt_joint_seam_self_welds_while_preserving_cutout_holes() {
        // Two butt-jointed 45° blue pieces PLUS an interior cutout hole (25..31 x 70..76) pre-combined
        // inside a SINGLE <path> element: must self-weld the curved butt-joint seam while keeping the hole!
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">
            <rect x="0" y="0" width="100" height="100" fill="#ffffff"/>
            <path fill="#0018c8" fill-rule="evenodd" d="
                M 10 80 L 45 45 C 52 43 57 48 55 55 L 20 90 Z
                M 24 72 L 28 72 L 28 76 L 24 76 Z
                M 45 45 L 80 10 L 90 20 L 55 55 C 57 48 52 43 45 45 Z
            "/>
        </svg>"##;

        let (doc, _stats) = optimize_svg_document_with_options(
            svg,
            VectorOptimizerMode::LogoMascot,
            ColorMergePreset::Smart,
            true,
            DEFAULT_MIN_SIZE_PT,
            true,
            true,
        )
        .expect("Single compound path self-weld must succeed");

        let shapes = &doc.pages[0].layers[0].shapes;
        assert_eq!(shapes.len(), 2);
        let ShapeKind::Path {
            path: blue_path, ..
        } = &shapes[1].kind
        else {
            panic!("expected blue path");
        };

        // 2 positive halves + 1 cutout hole -> must weld into 1 outer bar contour + 1 cutout hole = 2 subpaths!
        let subs = split_subpaths(blue_path);
        assert_eq!(
            subs.len(),
            2,
            "Expected 1 welded outer contour + 1 preserved cutout hole (2 subpaths), got {}",
            subs.len()
        );

        let page_h = doc.pages[0].size.height;
        let scale = page_h / 100.0;
        let to_doc = |sx: f64, sy: f64| Point::new(sx * scale, page_h - sy * scale);

        assert!(
            point_in_filled_path(blue_path, to_doc(53.0, 47.0), shapes[1].fill_rule),
            "Seam midpoint must be solidly welded"
        );
        assert!(
            !point_in_filled_path(blue_path, to_doc(26.0, 74.0), shapes[1].fill_rule),
            "Interior cutout hole must remain hollow after self-weld"
        );
    }
}
