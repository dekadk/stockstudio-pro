//! Deterministic Vector Quality Control (QC) Engine for Original Vector Studio.
//!
//! Inspects both `SceneIrDocument` and `CompiledScene` for mathematical, visual,
//! structural, and microstock-curatorial compliance—returning a human-readable
//! report and structured critique hints for the AI Vision Self-Correction Loop.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use super::engine::{BBox, CompiledNode, CompiledNodeKind, CompiledScene};
use super::scene_ir::{SceneIrDocument, VectorArchetype};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QcSeverity {
    Pass,
    Info,
    Warning,
    Error,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct QcIssue {
    pub code: String,
    pub severity: QcSeverity,
    pub message: String,
    #[serde(default)]
    pub target_id: Option<String>,
    pub suggestion: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct VectorQcReport {
    pub passed: bool,
    pub microstock_eps_ready: bool,
    pub score: u8,
    pub summary: String,
    pub layer_count: usize,
    pub visible_shape_count: usize,
    pub total_node_count: usize,
    pub palette_count: usize,
    pub has_gradients: bool,
    pub has_strokes: bool,
    pub has_transparency: bool,
    pub out_of_bounds_count: usize,
    pub empty_or_invisible_count: usize,
    pub issues: Vec<QcIssue>,
}

pub fn evaluate_vector_qc(ir: &SceneIrDocument, compiled: &CompiledScene) -> VectorQcReport {
    let mut issues: Vec<QcIssue> = Vec::new();
    let mut score: i32 = 100;

    let visible_layers: Vec<_> = compiled.layers.iter().filter(|l| l.visible).collect();
    if visible_layers.is_empty() {
        issues.push(QcIssue {
            code: "NO_VISIBLE_LAYERS".to_string(),
            severity: QcSeverity::Error,
            message: "No visible layers exist in the artwork.".to_string(),
            target_id: None,
            suggestion: "Enable visibility on at least one artwork layer.".to_string(),
        });
        score -= 50;
    }

    if compiled.total_shapes == 0 {
        issues.push(QcIssue {
            code: "EMPTY_ARTWORK".to_string(),
            severity: QcSeverity::Error,
            message: "Document contains zero drawable vector shapes.".to_string(),
            target_id: None,
            suggestion: "Generate or add vector objects to the scene.".to_string(),
        });
        score -= 60;
    }

    let grad_ids: HashSet<&str> = ir.defs.gradients.iter().map(|g| g.id.as_str()).collect();
    let mut colors_used: HashSet<String> = HashSet::new();
    if compiled.background != "transparent" && compiled.background != "none" {
        colors_used.insert(compiled.background.clone());
    }

    let mut has_strokes = false;
    let mut has_transparency = false;
    let mut out_of_bounds_count = 0usize;
    let mut empty_or_invisible_count = 0usize;
    let mut tiny_debris_count = 0usize;
    let mut seen_signatures: HashSet<String> = HashSet::new();
    let mut duplicate_count = 0usize;

    for layer in &compiled.layers {
        if !layer.visible {
            continue;
        }
        if (layer.opacity - 1.0).abs() > 1e-3 {
            has_transparency = true;
        }
        if layer.nodes.is_empty() {
            issues.push(QcIssue {
                code: "EMPTY_LAYER".to_string(),
                severity: QcSeverity::Info,
                message: format!("Layer '{}' has no vector objects.", layer.name),
                target_id: Some(layer.id.clone()),
                suggestion: "Remove unused empty layers before final delivery.".to_string(),
            });
        }
        for node in &layer.nodes {
            inspect_node(
                node,
                compiled.width,
                compiled.height,
                compiled.archetype,
                &grad_ids,
                &mut colors_used,
                &mut has_strokes,
                &mut has_transparency,
                &mut out_of_bounds_count,
                &mut empty_or_invisible_count,
                &mut tiny_debris_count,
                &mut seen_signatures,
                &mut duplicate_count,
                &mut issues,
            );
        }
    }

    if out_of_bounds_count > 0 && compiled.archetype != VectorArchetype::Pattern {
        issues.push(QcIssue {
            code: "OUT_OF_CANVAS_BOUNDS".to_string(),
            severity: QcSeverity::Warning,
            message: format!(
                "{out_of_bounds_count} object(s) extend significantly outside the {:.0}×{:.0} artboard.",
                compiled.width, compiled.height
            ),
            target_id: None,
            suggestion: "Reposition or clip protruding shapes inside the artboard margin.".to_string(),
        });
        score -= (out_of_bounds_count as i32 * 4).min(18);
    }

    if empty_or_invisible_count > 0 {
        issues.push(QcIssue {
            code: "INVISIBLE_PAINT_OBJECTS".to_string(),
            severity: QcSeverity::Warning,
            message: format!(
                "{empty_or_invisible_count} object(s) have neither visible fill nor stroke."
            ),
            target_id: None,
            suggestion: "Assign a solid/gradient fill or delete ghost shapes.".to_string(),
        });
        score -= (empty_or_invisible_count as i32 * 5).min(15);
    }

    if tiny_debris_count > 0 {
        issues.push(QcIssue {
            code: "MICRO_STRAY_SHAPES".to_string(),
            severity: QcSeverity::Warning,
            message: format!(
                "{tiny_debris_count} micro-object(s) are smaller than 2 px and may be flagged as stray points."
            ),
            target_id: None,
            suggestion: "Microstock EPS export will automatically strip micro-debris < 1.5 pt.".to_string(),
        });
        score -= 4;
    }

    if duplicate_count > 0 {
        issues.push(QcIssue {
            code: "DUPLICATE_GEOMETRY".to_string(),
            severity: QcSeverity::Warning,
            message: format!("{duplicate_count} stacked identical object(s) detected."),
            target_id: None,
            suggestion: "Remove stacked duplicates to keep artwork clean for Illustrator/CorelDRAW.".to_string(),
        });
        score -= (duplicate_count as i32 * 3).min(12);
    }

    if compiled.total_nodes > 6000 {
        issues.push(QcIssue {
            code: "HIGH_NODE_COMPLEXITY".to_string(),
            severity: QcSeverity::Warning,
            message: format!(
                "High anchor complexity ({} nodes across {} shapes).",
                compiled.total_nodes, compiled.total_shapes
            ),
            target_id: None,
            suggestion: "Simplify splines or reduce repeat counts for smoother editing.".to_string(),
        });
        score -= 8;
    }

    let has_gradients = !ir.defs.gradients.is_empty();
    if has_transparency || has_gradients || has_strokes {
        issues.push(QcIssue {
            code: "EPS10_AUTO_CURATOR_NOTE".to_string(),
            severity: QcSeverity::Info,
            message: "Live strokes, gradients, or opacity detected: preserved in Master SVG/PDF and automatically expanded/flattened to solid closed paths during Microstock EPS-10 export.".to_string(),
            target_id: None,
            suggestion: "Export SVG for full layer/stroke editability and EPS (Microstock Strict) for stock agency submission.".to_string(),
        });
    }

    let has_blocking_error = issues.iter().any(|i| i.severity == QcSeverity::Error);
    let clamped_score = score.clamp(0, 100) as u8;
    let passed = !has_blocking_error && compiled.total_shapes > 0;

    let summary = if !passed {
        "QC Failed — Artwork requires structural fixes before export.".to_string()
    } else if clamped_score >= 90 {
        format!(
            "QC Passed ({clamped_score}/100) — Clean native vector hierarchy ({} shapes, {} nodes).",
            compiled.total_shapes, compiled.total_nodes
        )
    } else {
        format!(
            "QC Passed with warnings ({clamped_score}/100) — Review {} advisory item(s).",
            issues
                .iter()
                .filter(|i| matches!(i.severity, QcSeverity::Warning | QcSeverity::Error))
                .count()
        )
    };

    VectorQcReport {
        passed,
        microstock_eps_ready: passed,
        score: clamped_score,
        summary,
        layer_count: compiled.layers.len(),
        visible_shape_count: compiled.total_shapes,
        total_node_count: compiled.total_nodes,
        palette_count: colors_used.len(),
        has_gradients,
        has_strokes,
        has_transparency,
        out_of_bounds_count,
        empty_or_invisible_count,
        issues,
    }
}

#[allow(clippy::too_many_arguments)]
fn inspect_node(
    node: &CompiledNode,
    canvas_w: f64,
    canvas_h: f64,
    archetype: VectorArchetype,
    grad_ids: &HashSet<&str>,
    colors_used: &mut HashSet<String>,
    has_strokes: &mut bool,
    has_transparency: &mut bool,
    out_of_bounds_count: &mut usize,
    empty_or_invisible_count: &mut usize,
    tiny_debris_count: &mut usize,
    seen_signatures: &mut HashSet<String>,
    duplicate_count: &mut usize,
    issues: &mut Vec<QcIssue>,
) {
    if !node.visible {
        return;
    }
    if (node.opacity - 1.0).abs() > 1e-3 {
        *has_transparency = true;
    }
    if node.opacity <= 0.01 {
        *empty_or_invisible_count += 1;
    }

    match &node.kind {
        CompiledNodeKind::Leaf { .. } => {
            let has_fill = node.fill != "none" && node.fill != "transparent";
            let stroke_active = node
                .stroke
                .as_ref()
                .map(|s| s.color != "none" && s.width > 0.0)
                .unwrap_or(false);
            if stroke_active {
                *has_strokes = true;
                if let Some(st) = &node.stroke {
                    colors_used.insert(st.color.clone());
                }
            }
            if has_fill {
                if let Some(gid) = node
                    .fill
                    .strip_prefix("url(#")
                    .and_then(|s| s.strip_suffix(')'))
                {
                    if !grad_ids.contains(gid) {
                        issues.push(QcIssue {
                            code: "MISSING_GRADIENT_DEF".to_string(),
                            severity: QcSeverity::Warning,
                            message: format!(
                                "Object '{}' references undefined gradient '#{gid}'.",
                                node.name
                            ),
                            target_id: Some(node.id.clone()),
                            suggestion: "Define the gradient in defs.gradients or switch to a solid hex color.".to_string(),
                        });
                    }
                } else {
                    colors_used.insert(node.fill.clone());
                }
            }
            if !has_fill && !stroke_active {
                *empty_or_invisible_count += 1;
            }

            if let Some(b) = node.bbox {
                if b.width < 2.0 && b.height < 2.0 {
                    *tiny_debris_count += 1;
                }
                if archetype != VectorArchetype::Background && is_significantly_outside(b, canvas_w, canvas_h) {
                    *out_of_bounds_count += 1;
                }
                let sig = format!(
                    "{}|{}|{:.1}|{:.1}|{:.1}|{:.1}|{}",
                    node.fill,
                    node.stroke
                        .as_ref()
                        .map(|s| format!("{}:{:.1}", s.color, s.width))
                        .unwrap_or_default(),
                    b.x,
                    b.y,
                    b.width,
                    b.height,
                    node.node_count
                );
                if !seen_signatures.insert(sig) {
                    *duplicate_count += 1;
                }
            }
        }
        CompiledNodeKind::Group { children, .. } => {
            for child in children {
                inspect_node(
                    child,
                    canvas_w,
                    canvas_h,
                    archetype,
                    grad_ids,
                    colors_used,
                    has_strokes,
                    has_transparency,
                    out_of_bounds_count,
                    empty_or_invisible_count,
                    tiny_debris_count,
                    seen_signatures,
                    duplicate_count,
                    issues,
                );
            }
        }
    }
}

fn is_significantly_outside(b: BBox, canvas_w: f64, canvas_h: f64) -> bool {
    let margin_x = canvas_w * 0.08;
    let margin_y = canvas_h * 0.08;
    b.x < -margin_x
        || b.y < -margin_y
        || (b.x + b.width) > (canvas_w + margin_x)
        || (b.y + b.height) > (canvas_h + margin_y)
}
