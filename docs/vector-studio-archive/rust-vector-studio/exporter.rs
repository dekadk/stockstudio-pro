//! Multi-Format Native Vector Exporter & CPU Vision Snapshot Renderer.
//!
//! Supports:
//! 1. `SVG` — Editable Master Document (true named layers, live strokes, gradients, groups).
//! 2. `EPS` — Dual Profile:
//!    - `MicrostockStrict` (Default): Expands live strokes to closed filled paths, resolves
//!      Draw-Inside clips via exact boolean intersection, flattens gradients/opacity, scales
//!      shortest side >= 2100 pt, strips micro-debris, and welds by color via `eps_converter`.
//!    - `EditableCompatibility`: Direct multi-shape EPS from `tracedraw_io::eps`.
//! 3. `PDF` — Pure Vector PDF 1.4 / PDF-X output via `tracedraw_io::pdf`.
//! 4. In-memory PNG rasterization via `tracedraw_render` (`tiny-skia`) for the AI Vision
//!    Self-Correction Loop and local project history thumbnails.

use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde::{Deserialize, Serialize};

use crate::eps_converter::{self, VectorOptimizerMode, DEFAULT_MIN_SIZE_PT};

use super::engine::{
    build_tracedraw_document, compile_scene, render_svg, CompiledScene, SvgRenderOptions,
};
use super::scene_ir::{SceneIrDocument, VectorArchetype};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Svg,
    Eps,
    Pdf,
}

impl ExportFormat {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Svg => "svg",
            Self::Eps => "eps",
            Self::Pdf => "pdf",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EpsProfile {
    #[default]
    MicrostockStrict,
    EditableCompatibility,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ExportRequest {
    pub scene: SceneIrDocument,
    pub format: ExportFormat,
    #[serde(default)]
    pub eps_profile: EpsProfile,
    #[serde(default)]
    pub output_path: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ExportResult {
    pub format: ExportFormat,
    pub output_path: String,
    pub bytes_written: usize,
    pub details: String,
}

pub fn export_scene_bytes(
    ir: &SceneIrDocument,
    format: ExportFormat,
    eps_profile: EpsProfile,
) -> Result<(Vec<u8>, String), String> {
    let compiled = compile_scene(ir);
    if compiled.total_shapes == 0 {
        return Err("Cannot export an empty vector document.".to_string());
    }

    match format {
        ExportFormat::Svg => {
            let svg = render_svg(&compiled, SvgRenderOptions::MASTER_EXPORT);
            let info = format!(
                "Editable Master SVG ({} layers, {} vector shapes)",
                compiled.layers.len(),
                compiled.total_shapes
            );
            Ok((svg.into_bytes(), info))
        }
        ExportFormat::Pdf => {
            let td_doc = build_tracedraw_document(&compiled, false);
            let pdf_bytes = tracedraw_io::pdf::document_to_pdf(&td_doc);
            if pdf_bytes.is_empty() {
                return Err("PDF writer returned empty output.".to_string());
            }
            let info = format!(
                "Native Vector PDF ({:.0}×{:.0} pt, {} layers)",
                compiled.width,
                compiled.height,
                compiled.layers.len()
            );
            Ok((pdf_bytes, info))
        }
        ExportFormat::Eps => match eps_profile {
            EpsProfile::MicrostockStrict => {
                // First build an expanded, clip-resolved, solid-color TraceDraw document,
                // serialize to clean SVG, then pass through the battle-tested 8-step
                // Microstock Curator (`LogoMascot` vs `Pattern`) at >= 2100 pt!
                let pre_expanded_doc = build_tracedraw_document(&compiled, true);
                let expanded_svg = tracedraw_io::svg::page_to_svg(&pre_expanded_doc, 0);
                let optimizer_mode = if compiled.archetype == VectorArchetype::Pattern {
                    VectorOptimizerMode::Pattern
                } else {
                    VectorOptimizerMode::LogoMascot
                };
                let (eps_str, stats) = eps_converter::convert_svg_string_to_eps(
                    &expanded_svg,
                    optimizer_mode,
                    true,
                    DEFAULT_MIN_SIZE_PT,
                    true,
                    true,
                )?;
                let info = format!(
                    "Microstock EPS-10 Ready ({:.0}×{:.0} pt, {} clean color objects, {} nodes)",
                    stats.width_pt, stats.height_pt, stats.shapes_after, stats.nodes_after
                );
                Ok((eps_str.into_bytes(), info))
            }
            EpsProfile::EditableCompatibility => {
                let td_doc = build_tracedraw_document(&compiled, false);
                let eps_str = tracedraw_io::eps::page_to_eps(&td_doc, 0);
                if eps_str.trim().is_empty() {
                    return Err("EPS writer returned empty output.".to_string());
                }
                let info = format!(
                    "Compatibility EPS ({} shapes preserved)",
                    compiled.total_shapes
                );
                Ok((eps_str.into_bytes(), info))
            }
        },
    }
}

pub fn write_export_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Failed to create folder: {e}"))?;
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("out");
    let tmp = path.with_extension(format!("{ext}.tmp"));
    std::fs::write(&tmp, bytes).map_err(|e| format!("Failed to write export file: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Failed to finalize export file: {e}")
    })
}

pub fn pick_save_export_path(default_stem: &str, format: ExportFormat) -> Option<PathBuf> {
    let ext = format.extension();
    let filter_label = match format {
        ExportFormat::Svg => "Scalable Vector Graphics (*.svg)",
        ExportFormat::Eps => "Encapsulated PostScript (*.eps)",
        ExportFormat::Pdf => "Adobe PDF Vector Document (*.pdf)",
    };
    let safe_stem = sanitize_filename(default_stem);
    rfd::FileDialog::new()
        .set_file_name(format!("{safe_stem}.{ext}"))
        .add_filter(filter_label, &[ext])
        .save_file()
}

/// Renders the compiled vector scene into an in-memory PNG byte buffer (`long_px` max side)
/// using pure-Rust `tracedraw_render` (`tiny-skia`), used for AI Vision Self-Correction
/// and crisp project history thumbnails.
pub fn render_scene_png_bytes(compiled: &CompiledScene, long_px: f64) -> Option<Vec<u8>> {
    let mut snapshot_scene = compiled.clone();
    // Ensure transparent canvases sit on a neutral light studio backdrop during Vision inspection
    // so dark strokes/silhouettes remain clearly visible to multimodal models.
    if snapshot_scene.background == "transparent" || snapshot_scene.background == "none" {
        snapshot_scene.background = "#F8FAFC".to_string();
    }
    let td_doc = build_tracedraw_document(&snapshot_scene, false);
    let page_id = td_doc.pages.first()?.id;
    let pixmap = tracedraw_render::render_whole_page_image(&td_doc, page_id, long_px)?;
    pixmap.encode_png().ok()
}

pub fn render_scene_png_data_url(compiled: &CompiledScene, long_px: f64) -> Option<String> {
    let png = render_scene_png_bytes(compiled, long_px)?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(png);
    Some(format!("data:image/png;base64,{encoded}"))
}

pub fn sanitize_filename(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ' ' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let compact = cleaned
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
        .trim_matches('-')
        .to_lowercase();
    if compact.is_empty() {
        "vector-studio-artwork".to_string()
    } else {
        compact.chars().take(64).collect()
    }
}
