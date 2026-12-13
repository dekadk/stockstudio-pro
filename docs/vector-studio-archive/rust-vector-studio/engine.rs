//! Native Constructive Vector Geometry Engine for Original Vector Studio.
//!
//! Deterministically compiles `SceneIrDocument` into:
//! 1. Exact `kurbo::BezPath` hierarchy (evaluating primitives, smooth Catmull-Rom splines,
//!    boolean pathfinder operations, mirror/radial/grid modifiers, Draw-Inside clipping,
//!    and 9-tile mathematical seamless pattern wrapping).
//! 2. Interactive Workspace SVG (with `data-vs-layer-id` & `data-vs-object-id` hit-test hooks
//!    plus exact object bounding boxes for the React selection overlay).
//! 3. Clean Editable Master SVG (preserving real named layers for Adobe Illustrator,
//!    CorelDRAW, and Inkscape).
//! 4. Native `tracedraw_core::Document` (for pure-Rust Vector PDF, PNG Vision snapshots,
//!    and Microstock EPS-10 export).

use std::collections::HashMap;
use std::f64::consts::{FRAC_PI_2, TAU};
use std::fmt::Write as _;

use kurbo::{
    Affine, BezPath, Circle, Ellipse, PathEl, Point, Rect, RoundedRect, Shape as KurboShape,
    Stroke as KurboStroke, StrokeOpts, Vec2,
};
use serde::Serialize;
use tracedraw_core::document::{Layer as TdLayer, Shape as TdShape, ShapeKind as TdShapeKind};
use tracedraw_core::geometry::Size as TdSize;
use tracedraw_core::id::{IdSource, LayerId, ShapeId};
use tracedraw_core::shaping::{self, FillRule, Op};
use tracedraw_core::{
    Color as TdColor, Document as TdDocument, Fill as TdFill, Fountain, FountainKind,
    LineCap as TdLineCap, LineJoin as TdLineJoin, Stop as TdStop, Stroke as TdStroke,
};

use super::scene_ir::{
    parse_hex_rgb, BooleanOpKind, GradientDef, GradientKind, LineCapStyle, LineJoinStyle,
    ObjectGeometry, ObjectModifiers, ObjectTransform, Point2D, SceneIrDocument,
    SceneObject, SplineAnchor, StrokeSpec, VectorArchetype,
};

const PX_TO_MM: f64 = 25.4 / 72.0;

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct BBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl BBox {
    pub fn from_rect(r: Rect) -> Option<Self> {
        let w = r.width();
        let h = r.height();
        if !r.x0.is_finite() || !r.y0.is_finite() || !w.is_finite() || !h.is_finite() {
            return None;
        }
        if w < 1e-6 && h < 1e-6 {
            return None;
        }
        Some(Self {
            x: r.x0,
            y: r.y0,
            width: w.max(0.0),
            height: h.max(0.0),
        })
    }

    pub fn union(self, other: Self) -> Self {
        let x0 = self.x.min(other.x);
        let y0 = self.y.min(other.y);
        let x1 = (self.x + self.width).max(other.x + other.width);
        let y1 = (self.y + self.height).max(other.y + other.height);
        Self {
            x: x0,
            y: y0,
            width: (x1 - x0).max(0.0),
            height: (y1 - y0).max(0.0),
        }
    }
}

#[derive(Clone, Debug)]
pub enum CompiledNodeKind {
    Leaf {
        path: BezPath,
        closed: bool,
    },
    Group {
        children: Vec<CompiledNode>,
        clip_path: Option<BezPath>,
    },
}

#[derive(Clone, Debug)]
pub struct CompiledNode {
    pub id: String,
    pub name: String,
    pub visible: bool,
    pub locked: bool,
    pub fill: String,
    pub stroke: Option<StrokeSpec>,
    pub opacity: f64,
    pub kind: CompiledNodeKind,
    pub bbox: Option<BBox>,
    pub node_count: usize,
}

#[derive(Clone, Debug)]
pub struct CompiledLayer {
    pub id: String,
    pub name: String,
    pub visible: bool,
    pub locked: bool,
    pub opacity: f64,
    pub nodes: Vec<CompiledNode>,
}

#[derive(Clone, Debug)]
pub struct CompiledScene {
    pub width: f64,
    pub height: f64,
    pub title: String,
    pub background: String,
    pub archetype: VectorArchetype,
    pub gradients: Vec<GradientDef>,
    pub layers: Vec<CompiledLayer>,
    pub object_bounds: HashMap<String, BBox>,
    pub total_nodes: usize,
    pub total_shapes: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct SvgRenderOptions {
    /// Emit `data-vs-layer-id` & `data-vs-object-id` for workspace canvas hit-testing.
    pub interactive_ids: bool,
    /// Emit Inkscape/Illustrator/CorelDRAW layer attributes on top-level `<g>`.
    pub authoring_layers: bool,
}

impl SvgRenderOptions {
    pub const INTERACTIVE: Self = Self {
        interactive_ids: true,
        authoring_layers: false,
    };

    pub const MASTER_EXPORT: Self = Self {
        interactive_ids: false,
        authoring_layers: true,
    };
}

pub fn compile_scene(ir: &SceneIrDocument) -> CompiledScene {
    let mut sanitized = ir.clone();
    sanitized.sanitize();

    let w = sanitized.document.width;
    let h = sanitized.document.height;
    let is_pattern = sanitized.document.archetype == VectorArchetype::Pattern;

    let mut object_bounds = HashMap::new();
    let mut total_nodes = 0usize;
    let mut total_shapes = 0usize;
    let mut compiled_layers = Vec::with_capacity(sanitized.layers.len());

    for layer in &sanitized.layers {
        let mut nodes = Vec::new();
        for obj in &layer.objects {
            if let Some(mut node) = compile_object(obj, &mut object_bounds) {
                if is_pattern {
                    node = apply_pattern_seamless_wrap(node, w, h);
                    if let Some(b) = node.bbox {
                        object_bounds.insert(node.id.clone(), b);
                    }
                }
                count_stats(&node, &mut total_shapes, &mut total_nodes);
                nodes.push(node);
            }
        }
        compiled_layers.push(CompiledLayer {
            id: layer.id.clone(),
            name: layer.name.clone(),
            visible: layer.visible,
            locked: layer.locked,
            opacity: layer.opacity,
            nodes,
        });
    }

    CompiledScene {
        width: w,
        height: h,
        title: sanitized.document.title,
        background: sanitized.document.background,
        archetype: sanitized.document.archetype,
        gradients: sanitized.defs.gradients,
        layers: compiled_layers,
        object_bounds,
        total_nodes,
        total_shapes,
    }
}

fn count_stats(node: &CompiledNode, shapes: &mut usize, nodes: &mut usize) {
    if !node.visible {
        return;
    }
    match &node.kind {
        CompiledNodeKind::Leaf { .. } => {
            *shapes += 1;
            *nodes += node.node_count;
        }
        CompiledNodeKind::Group { children, .. } => {
            for child in children {
                count_stats(child, shapes, nodes);
            }
        }
    }
}

fn compile_object(
    obj: &SceneObject,
    bounds_map: &mut HashMap<String, BBox>,
) -> Option<CompiledNode> {
    match &obj.geometry {
        ObjectGeometry::Group {
            children,
            clip_to_first,
        } => {
            let mut compiled_children = Vec::new();
            for child in children {
                if let Some(c) = compile_object(child, bounds_map) {
                    compiled_children.push(c);
                }
            }
            if compiled_children.is_empty() {
                return None;
            }
            let local_bbox = merge_child_bboxes(&compiled_children);
            let tf = build_transform_affine(&obj.transform, local_bbox);

            for child in &mut compiled_children {
                transform_compiled_node(child, tf, bounds_map);
            }

            let clip_path = if *clip_to_first {
                extract_union_path(&compiled_children[0])
            } else {
                None
            };

            let mut base_group = CompiledNode {
                id: obj.id.clone(),
                name: obj.name.clone(),
                visible: obj.visible,
                locked: obj.locked,
                fill: obj.fill.clone(),
                stroke: obj.stroke.clone(),
                opacity: obj.opacity,
                bbox: merge_child_bboxes(&compiled_children),
                node_count: compiled_children.iter().map(|c| c.node_count).sum(),
                kind: CompiledNodeKind::Group {
                    children: compiled_children,
                    clip_path,
                },
            };

            base_group = apply_modifiers_to_node(base_group, &obj.modifiers);
            if let Some(b) = base_group.bbox {
                bounds_map.insert(obj.id.clone(), b);
            }
            Some(base_group)
        }
        ObjectGeometry::Boolean { op, operands } => {
            let mut operand_paths: Vec<BezPath> = Vec::new();
            let mut inherited_fill = obj.fill.clone();
            for (idx, operand) in operands.iter().enumerate() {
                if let Some(compiled) = compile_object(operand, bounds_map) {
                    if idx == 0 && (inherited_fill == "none" || inherited_fill.is_empty()) {
                        inherited_fill = compiled.fill.clone();
                    }
                    if let Some(p) = extract_union_path(&compiled) {
                        if !p.elements().is_empty() {
                            operand_paths.push(p);
                        }
                    }
                }
            }
            if operand_paths.is_empty() {
                return None;
            }
            let td_op = match op {
                BooleanOpKind::Union => Op::Weld,
                BooleanOpKind::Subtract => Op::Trim,
                BooleanOpKind::Intersect => Op::Intersect,
                BooleanOpKind::Exclude => Op::Exclude,
            };
            let mut acc = operand_paths[0].clone();
            for next in operand_paths.iter().skip(1) {
                let combined = shaping::overlay_with(&acc, next, td_op, FillRule::NonZero);
                if !combined.elements().is_empty() {
                    acc = combined;
                } else if matches!(op, BooleanOpKind::Subtract | BooleanOpKind::Intersect) {
                    acc = BezPath::new();
                    break;
                }
            }
            finalize_leaf_object(obj, inherited_fill, acc, true, bounds_map)
        }
        _ => {
            let (raw_path, closed) = primitive_to_bezpath(&obj.geometry)?;
            finalize_leaf_object(obj, obj.fill.clone(), raw_path, closed, bounds_map)
        }
    }
}

fn finalize_leaf_object(
    obj: &SceneObject,
    fill: String,
    mut path: BezPath,
    closed: bool,
    bounds_map: &mut HashMap<String, BBox>,
) -> Option<CompiledNode> {
    if path.elements().is_empty() {
        return None;
    }
    let raw_bbox = BBox::from_rect(path.bounding_box());
    let tf = build_transform_affine(&obj.transform, raw_bbox);
    path.apply_affine(tf);

    let stroke_pad = obj
        .stroke
        .as_ref()
        .filter(|s| s.color != "none" && s.width > 0.0)
        .map(|s| s.width * 0.5)
        .unwrap_or(0.0);

    let bbox = compute_padded_bbox(&path, stroke_pad);
    let node_count = count_bezpath_nodes(&path);

    let mut leaf = CompiledNode {
        id: obj.id.clone(),
        name: obj.name.clone(),
        visible: obj.visible,
        locked: obj.locked,
        fill,
        stroke: obj.stroke.clone(),
        opacity: obj.opacity,
        kind: CompiledNodeKind::Leaf { path, closed },
        bbox,
        node_count,
    };

    leaf = apply_modifiers_to_node(leaf, &obj.modifiers);
    if let Some(b) = leaf.bbox {
        bounds_map.insert(obj.id.clone(), b);
    }
    Some(leaf)
}

fn primitive_to_bezpath(geom: &ObjectGeometry) -> Option<(BezPath, bool)> {
    match geom {
        ObjectGeometry::Rect {
            x,
            y,
            width,
            height,
            rx,
            ry,
        } => {
            if *width <= 0.0 || *height <= 0.0 {
                return None;
            }
            let rect = Rect::new(*x, *y, x + width, y + height);
            let r = rx.max(*ry).max(0.0).min(width.min(*height) * 0.5);
            let path = if r > 1e-4 {
                RoundedRect::from_rect(rect, r).to_path(0.1)
            } else {
                rect.to_path(0.1)
            };
            Some((path, true))
        }
        ObjectGeometry::Circle { cx, cy, r } => {
            if *r <= 0.0 {
                return None;
            }
            Some((Circle::new((*cx, *cy), *r).to_path(0.1), true))
        }
        ObjectGeometry::Ellipse { cx, cy, rx, ry } => {
            if *rx <= 0.0 || *ry <= 0.0 {
                return None;
            }
            Some((
                Ellipse::new((*cx, *cy), (*rx, *ry), 0.0).to_path(0.1),
                true,
            ))
        }
        ObjectGeometry::Line { x1, y1, x2, y2 } => {
            if (*x2 - *x1).hypot(*y2 - *y1) < 1e-4 {
                return None;
            }
            let mut p = BezPath::new();
            p.move_to((*x1, *y1));
            p.line_to((*x2, *y2));
            Some((p, false))
        }
        ObjectGeometry::Polyline { points } => {
            if points.len() < 2 {
                return None;
            }
            let mut p = BezPath::new();
            p.move_to((points[0].x, points[0].y));
            for pt in points.iter().skip(1) {
                p.line_to((pt.x, pt.y));
            }
            Some((p, false))
        }
        ObjectGeometry::Polygon {
            points,
            corner_radius,
        } => {
            if points.len() < 3 {
                return None;
            }
            Some((build_rounded_polygon(points, *corner_radius), true))
        }
        ObjectGeometry::Star {
            cx,
            cy,
            outer_r,
            inner_r,
            points,
            rotation_deg,
        } => {
            let n = (*points).clamp(3, 64) as usize;
            if *outer_r <= 0.0 || *inner_r <= 0.0 {
                return None;
            }
            let mut path = BezPath::new();
            let base_rot = rotation_deg.to_radians() - FRAC_PI_2;
            let total = n * 2;
            for i in 0..total {
                let r = if i % 2 == 0 { *outer_r } else { *inner_r };
                let angle = base_rot + (i as f64) * TAU / (total as f64);
                let pt = Point::new(cx + r * angle.cos(), cy + r * angle.sin());
                if i == 0 {
                    path.move_to(pt);
                } else {
                    path.line_to(pt);
                }
            }
            path.close_path();
            Some((path, true))
        }
        ObjectGeometry::SmoothSpline {
            points,
            closed,
            tension,
        } => {
            let path = build_catmull_rom_spline(points, *closed, *tension)?;
            Some((path, *closed))
        }
        ObjectGeometry::Path { d } => {
            let path = BezPath::from_svg(d.trim()).ok()?;
            if path.elements().is_empty() {
                return None;
            }
            let closed = path
                .elements()
                .iter()
                .any(|el| matches!(el, PathEl::ClosePath));
            Some((path, closed))
        }
        ObjectGeometry::Boolean { .. } | ObjectGeometry::Group { .. } => None,
    }
}

fn build_rounded_polygon(pts: &[Point2D], corner_radius: f64) -> BezPath {
    let n = pts.len();
    let mut path = BezPath::new();
    if corner_radius <= 1e-3 {
        path.move_to((pts[0].x, pts[0].y));
        for pt in pts.iter().skip(1) {
            path.line_to((pt.x, pt.y));
        }
        path.close_path();
        return path;
    }

    for i in 0..n {
        let prev = Point::new(pts[(i + n - 1) % n].x, pts[(i + n - 1) % n].y);
        let curr = Point::new(pts[i].x, pts[i].y);
        let next = Point::new(pts[(i + 1) % n].x, pts[(i + 1) % n].y);

        let v_prev = prev - curr;
        let v_next = next - curr;
        let len_prev = v_prev.hypot();
        let len_next = v_next.hypot();
        if len_prev < 1e-4 || len_next < 1e-4 {
            continue;
        }
        let r = corner_radius.min(len_prev * 0.45).min(len_next * 0.45);
        let p_in = curr + v_prev * (r / len_prev);
        let p_out = curr + v_next * (r / len_next);

        if path.elements().is_empty() {
            path.move_to(p_in);
        } else {
            path.line_to(p_in);
        }
        let c1 = p_in + (curr - p_in) * 0.55228475;
        let c2 = p_out + (curr - p_out) * 0.55228475;
        path.curve_to(c1, c2, p_out);
    }
    path.close_path();
    path
}

/// Converts landmark anchor points into smooth G1 cubic Bezier curves using
/// centripetal/cardinal Catmull-Rom tangents while honoring explicit `sharp` corners.
fn build_catmull_rom_spline(
    anchors: &[SplineAnchor],
    closed: bool,
    tension: f64,
) -> Option<BezPath> {
    let min_pts = if closed { 3 } else { 2 };
    if anchors.len() < min_pts {
        return None;
    }
    let n = anchors.len();
    let mut path = BezPath::new();
    path.move_to((anchors[0].x, anchors[0].y));

    if n == 2 && !closed {
        path.line_to((anchors[1].x, anchors[1].y));
        return Some(path);
    }

    // Smoothness factor (0.5 default => 1/6 Catmull-Rom handle scale).
    let scale = (1.0 - tension * 0.5).clamp(0.15, 0.95) / 3.0;
    let seg_count = if closed { n } else { n - 1 };

    for i in 0..seg_count {
        let p0 = if i == 0 {
            if closed {
                anchors[n - 1]
            } else {
                anchors[0]
            }
        } else {
            anchors[i - 1]
        };
        let p1 = anchors[i];
        let p2 = anchors[(i + 1) % n];
        let p3 = if i + 2 < n {
            anchors[i + 2]
        } else if closed {
            anchors[(i + 2) % n]
        } else {
            anchors[n - 1]
        };

        let pt1 = Point::new(p1.x, p1.y);
        let pt2 = Point::new(p2.x, p2.y);

        if p1.sharp && p2.sharp {
            path.line_to(pt2);
            continue;
        }

        let c1 = if p1.sharp {
            pt1
        } else {
            let t1 = Vec2::new(p2.x - p0.x, p2.y - p0.y) * scale;
            pt1 + t1
        };
        let c2 = if p2.sharp {
            pt2
        } else {
            let t2 = Vec2::new(p3.x - p1.x, p3.y - p1.y) * scale;
            pt2 - t2
        };
        path.curve_to(c1, c2, pt2);
    }

    if closed {
        path.close_path();
    }
    Some(path)
}

fn build_transform_affine(tf: &ObjectTransform, bbox: Option<BBox>) -> Affine {
    let is_identity = tf.translate_x.abs() < 1e-6
        && tf.translate_y.abs() < 1e-6
        && tf.rotate_deg.abs() < 1e-6
        && (tf.scale_x - 1.0).abs() < 1e-6
        && (tf.scale_y - 1.0).abs() < 1e-6;
    if is_identity {
        return Affine::IDENTITY;
    }

    let (ox, oy) = match (tf.origin_x, tf.origin_y, bbox) {
        (Some(x), Some(y), _) => (x, y),
        (_, _, Some(b)) => (b.x + b.width * 0.5, b.y + b.height * 0.5),
        _ => (0.0, 0.0),
    };

    Affine::translate((tf.translate_x, tf.translate_y))
        * Affine::translate((ox, oy))
        * Affine::rotate(tf.rotate_deg.to_radians())
        * Affine::scale_non_uniform(tf.scale_x, tf.scale_y)
        * Affine::translate((-ox, -oy))
}

fn transform_compiled_node(
    node: &mut CompiledNode,
    tf: Affine,
    bounds_map: &mut HashMap<String, BBox>,
) {
    if tf == Affine::IDENTITY {
        return;
    }
    let pad = node
        .stroke
        .as_ref()
        .filter(|s| s.color != "none" && s.width > 0.0)
        .map(|s| s.width * 0.5)
        .unwrap_or(0.0);

    match &mut node.kind {
        CompiledNodeKind::Leaf { path, .. } => {
            path.apply_affine(tf);
            node.bbox = compute_padded_bbox(path, pad);
        }
        CompiledNodeKind::Group {
            children,
            clip_path,
        } => {
            if let Some(cp) = clip_path {
                cp.apply_affine(tf);
            }
            for child in children.iter_mut() {
                transform_compiled_node(child, tf, bounds_map);
            }
            node.bbox = merge_child_bboxes(children);
        }
    }
    if let Some(b) = node.bbox {
        bounds_map.insert(node.id.clone(), b);
    }
}

fn clone_with_affine(node: &CompiledNode, tf: Affine, suffix: &str) -> CompiledNode {
    let mut copy = node.clone();
    copy.id = format!("{}_{}", node.id, suffix);
    let mut dummy = HashMap::new();
    transform_compiled_node(&mut copy, tf, &mut dummy);
    copy
}

fn apply_modifiers_to_node(node: CompiledNode, mods: &ObjectModifiers) -> CompiledNode {
    let has_any = mods.mirror_x.is_some()
        || mods.mirror_y.is_some()
        || mods.radial_repeat.is_some()
        || mods.grid_repeat.is_some();
    if !has_any {
        return node;
    }

    let mut instances = vec![node.clone()];

    if let Some(axis_x) = mods.mirror_x.filter(|v| v.is_finite()) {
        let mirror_tf = Affine::translate((axis_x, 0.0))
            * Affine::scale_non_uniform(-1.0, 1.0)
            * Affine::translate((-axis_x, 0.0));
        let added: Vec<CompiledNode> = instances
            .iter()
            .enumerate()
            .map(|(i, inst)| clone_with_affine(inst, mirror_tf, &format!("mx{i}")))
            .collect();
        instances.extend(added);
    }

    if let Some(axis_y) = mods.mirror_y.filter(|v| v.is_finite()) {
        let mirror_tf = Affine::translate((0.0, axis_y))
            * Affine::scale_non_uniform(1.0, -1.0)
            * Affine::translate((0.0, -axis_y));
        let added: Vec<CompiledNode> = instances
            .iter()
            .enumerate()
            .map(|(i, inst)| clone_with_affine(inst, mirror_tf, &format!("my{i}")))
            .collect();
        instances.extend(added);
    }

    if let Some(rad) = mods.radial_repeat.filter(|r| r.count > 1) {
        let count = rad.count.min(64);
        let base_set = instances;
        instances = Vec::with_capacity(base_set.len() * count as usize);
        for k in 0..count {
            let deg = rad.start_angle_deg + (k as f64) * 360.0 / (count as f64);
            let rot_tf = Affine::translate((rad.center_x, rad.center_y))
                * Affine::rotate(deg.to_radians())
                * Affine::translate((-rad.center_x, -rad.center_y));
            for (idx, item) in base_set.iter().enumerate() {
                if k == 0 && rad.start_angle_deg.abs() < 1e-6 {
                    instances.push(item.clone());
                } else {
                    instances.push(clone_with_affine(item, rot_tf, &format!("r{k}_{idx}")));
                }
            }
        }
    }

    if let Some(grid) = mods.grid_repeat.filter(|g| g.rows > 1 || g.cols > 1) {
        let rows = grid.rows.min(24);
        let cols = grid.cols.min(24);
        let base_set = instances;
        instances = Vec::with_capacity(base_set.len() * (rows * cols) as usize);
        for r in 0..rows {
            for c in 0..cols {
                let tf = Affine::translate((c as f64 * grid.step_x, r as f64 * grid.step_y));
                for (idx, item) in base_set.iter().enumerate() {
                    if r == 0 && c == 0 {
                        instances.push(item.clone());
                    } else {
                        instances.push(clone_with_affine(
                            item,
                            tf,
                            &format!("g{r}_{c}_{idx}"),
                        ));
                    }
                }
            }
        }
    }

    if instances.len() == 1 {
        return instances.remove(0);
    }

    let bbox = merge_child_bboxes(&instances);
    let node_count = instances.iter().map(|c| c.node_count).sum();
    CompiledNode {
        id: node.id,
        name: node.name,
        visible: node.visible,
        locked: node.locked,
        fill: node.fill,
        stroke: node.stroke,
        opacity: 1.0,
        bbox,
        node_count,
        kind: CompiledNodeKind::Group {
            children: instances,
            clip_path: None,
        },
    }
}

/// Automatically duplicates motifs crossing tile borders into matching opposite borders
/// (`[-w, 0, +w] x [-h, 0, +h]`) so Pattern archetype tiles repeat seamlessly.
fn apply_pattern_seamless_wrap(node: CompiledNode, tile_w: f64, tile_h: f64) -> CompiledNode {
    let Some(b) = node.bbox else {
        return node;
    };
    // Skip full-canvas background plates so we don't duplicate the ground 9x.
    if b.width >= tile_w * 0.96 && b.height >= tile_h * 0.96 {
        return node;
    }

    let crosses_left = b.x < 0.0 && (b.x + b.width) > 0.0;
    let crosses_right = b.x < tile_w && (b.x + b.width) > tile_w;
    let crosses_top = b.y < 0.0 && (b.y + b.height) > 0.0;
    let crosses_bottom = b.y < tile_h && (b.y + b.height) > tile_h;

    if !(crosses_left || crosses_right || crosses_top || crosses_bottom) {
        return node;
    }

    let mut dxs = vec![0.0];
    if crosses_left {
        dxs.push(tile_w);
    }
    if crosses_right {
        dxs.push(-tile_w);
    }
    let mut dys = vec![0.0];
    if crosses_top {
        dys.push(tile_h);
    }
    if crosses_bottom {
        dys.push(-tile_h);
    }

    let mut copies = Vec::new();
    for (ix, &dx) in dxs.iter().enumerate() {
        for (iy, &dy) in dys.iter().enumerate() {
            if dx == 0.0 && dy == 0.0 {
                copies.push(node.clone());
            } else {
                copies.push(clone_with_affine(
                    &node,
                    Affine::translate((dx, dy)),
                    &format!("wrap_{ix}_{iy}"),
                ));
            }
        }
    }

    let tile_clip = Rect::new(0.0, 0.0, tile_w, tile_h).to_path(0.1);
    let bbox = merge_child_bboxes(&copies);
    let node_count = copies.iter().map(|c| c.node_count).sum();
    CompiledNode {
        id: node.id,
        name: node.name,
        visible: node.visible,
        locked: node.locked,
        fill: node.fill,
        stroke: node.stroke,
        opacity: 1.0,
        bbox,
        node_count,
        kind: CompiledNodeKind::Group {
            children: copies,
            clip_path: Some(tile_clip),
        },
    }
}

fn extract_union_path(node: &CompiledNode) -> Option<BezPath> {
    match &node.kind {
        CompiledNodeKind::Leaf { path, .. } => Some(path.clone()),
        CompiledNodeKind::Group { children, .. } => {
            let mut acc: Option<BezPath> = None;
            for child in children {
                if let Some(p) = extract_union_path(child) {
                    acc = Some(match acc {
                        None => p,
                        Some(prev) => shaping::overlay_with(&prev, &p, Op::Weld, FillRule::NonZero),
                    });
                }
            }
            acc
        }
    }
}

fn merge_child_bboxes(children: &[CompiledNode]) -> Option<BBox> {
    let mut acc: Option<BBox> = None;
    for child in children {
        if !child.visible {
            continue;
        }
        if let Some(b) = child.bbox {
            acc = Some(match acc {
                None => b,
                Some(prev) => prev.union(b),
            });
        }
    }
    acc
}

fn compute_padded_bbox(path: &BezPath, pad: f64) -> Option<BBox> {
    let mut b = BBox::from_rect(path.bounding_box())?;
    if pad > 0.0 {
        b.x -= pad;
        b.y -= pad;
        b.width += pad * 2.0;
        b.height += pad * 2.0;
    }
    Some(b)
}

pub fn count_bezpath_nodes(path: &BezPath) -> usize {
    path.elements()
        .iter()
        .filter(|el| {
            matches!(
                el,
                PathEl::MoveTo(_) | PathEl::LineTo(_) | PathEl::QuadTo(_, _) | PathEl::CurveTo(_, _, _)
            )
        })
        .count()
}

/// Renders a `CompiledScene` to standards-compliant SVG 1.1.
pub fn render_svg(scene: &CompiledScene, opts: SvgRenderOptions) -> String {
    let w = scene.width;
    let h = scene.height;
    let mut out = String::with_capacity(8192);
    if opts.authoring_layers {
        let _ = writeln!(
            out,
            "<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:inkscape=\"http://www.inkscape.org/namespaces/inkscape\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\">"
        );
    } else {
        let _ = writeln!(
            out,
            "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\">"
        );
    }
    let _ = writeln!(out, "  <title>{}</title>", xml_escape(&scene.title));

    let mut clip_defs = String::new();
    let mut clip_counter = 0usize;
    let mut body = String::new();

    if scene.background != "transparent" && scene.background != "none" {
        let _ = writeln!(
            body,
            "  <rect id=\"artboard_background\" data-name=\"Background\" x=\"0\" y=\"0\" width=\"{w}\" height=\"{h}\" fill=\"{}\" />",
            xml_escape(&scene.background)
        );
    }

    for layer in &scene.layers {
        if !layer.visible {
            continue;
        }
        let mut attrs = format!(
            "id=\"{}\" data-name=\"{}\"",
            xml_escape(&layer.id),
            xml_escape(&layer.name)
        );
        if opts.authoring_layers {
            let _ = write!(
                attrs,
                " inkscape:groupmode=\"layer\" inkscape:label=\"{}\"",
                xml_escape(&layer.name)
            );
        }
        if opts.interactive_ids {
            let _ = write!(attrs, " data-vs-layer-id=\"{}\"", xml_escape(&layer.id));
        }
        if (layer.opacity - 1.0).abs() > 1e-4 {
            let _ = write!(attrs, " opacity=\"{:.3}\"", layer.opacity);
        }
        let _ = writeln!(body, "  <g {attrs}>");
        for node in &layer.nodes {
            write_svg_node(
                node,
                &mut body,
                &mut clip_defs,
                &mut clip_counter,
                opts,
                true,
                4,
            );
        }
        let _ = writeln!(body, "  </g>");
    }

    if !scene.gradients.is_empty() || !clip_defs.is_empty() {
        let _ = writeln!(out, "  <defs>");
        for grad in &scene.gradients {
            write_svg_gradient(grad, &mut out);
        }
        out.push_str(&clip_defs);
        let _ = writeln!(out, "  </defs>");
    }

    out.push_str(&body);
    out.push_str("</svg>\n");
    out
}

fn write_svg_gradient(grad: &GradientDef, out: &mut String) {
    match grad.kind {
        GradientKind::Linear => {
            let rad = grad.angle_deg.to_radians();
            let x1 = 50.0 - rad.cos() * 50.0;
            let y1 = 50.0 - rad.sin() * 50.0;
            let x2 = 50.0 + rad.cos() * 50.0;
            let y2 = 50.0 + rad.sin() * 50.0;
            let _ = writeln!(
                out,
                "    <linearGradient id=\"{}\" x1=\"{x1:.2}%\" y1=\"{y1:.2}%\" x2=\"{x2:.2}%\" y2=\"{y2:.2}%\">",
                xml_escape(&grad.id)
            );
            for stop in &grad.stops {
                let _ = writeln!(
                    out,
                    "      <stop offset=\"{:.1}%\" stop-color=\"{}\" stop-opacity=\"{:.3}\" />",
                    stop.offset * 100.0,
                    xml_escape(&stop.color),
                    stop.opacity
                );
            }
            let _ = writeln!(out, "    </linearGradient>");
        }
        GradientKind::Radial => {
            let _ = writeln!(
                out,
                "    <radialGradient id=\"{}\" cx=\"50%\" cy=\"50%\" r=\"50%\">",
                xml_escape(&grad.id)
            );
            for stop in &grad.stops {
                let _ = writeln!(
                    out,
                    "      <stop offset=\"{:.1}%\" stop-color=\"{}\" stop-opacity=\"{:.3}\" />",
                    stop.offset * 100.0,
                    xml_escape(&stop.color),
                    stop.opacity
                );
            }
            let _ = writeln!(out, "    </radialGradient>");
        }
    }
}

fn write_svg_node(
    node: &CompiledNode,
    body: &mut String,
    clip_defs: &mut String,
    clip_counter: &mut usize,
    opts: SvgRenderOptions,
    is_top_object: bool,
    indent: usize,
) {
    if !node.visible {
        return;
    }
    let pad = " ".repeat(indent);
    match &node.kind {
        CompiledNodeKind::Leaf { path, .. } => {
            let d = format_bezpath_svg(path);
            if d.is_empty() {
                return;
            }
            let mut attrs = format!(
                "id=\"{}\" data-name=\"{}\"",
                xml_escape(&node.id),
                xml_escape(&node.name)
            );
            if opts.interactive_ids && is_top_object {
                let _ = write!(attrs, " data-vs-object-id=\"{}\"", xml_escape(&node.id));
            }
            let _ = write!(attrs, " fill=\"{}\"", xml_escape(&node.fill));
            if let Some(stroke) = &node.stroke {
                if stroke.color != "none" && stroke.width > 0.0 {
                    let cap = match stroke.cap {
                        LineCapStyle::Round => "round",
                        LineCapStyle::Butt => "butt",
                        LineCapStyle::Square => "square",
                    };
                    let join = match stroke.join {
                        LineJoinStyle::Round => "round",
                        LineJoinStyle::Miter => "miter",
                        LineJoinStyle::Bevel => "bevel",
                    };
                    let _ = write!(
                        attrs,
                        " stroke=\"{}\" stroke-width=\"{:.2}\" stroke-linecap=\"{cap}\" stroke-linejoin=\"{join}\"",
                        xml_escape(&stroke.color),
                        stroke.width
                    );
                    if !stroke.dash.is_empty() {
                        let dash_str = stroke
                            .dash
                            .iter()
                            .map(|v| format!("{v:.1}"))
                            .collect::<Vec<_>>()
                            .join(" ");
                        let _ = write!(attrs, " stroke-dasharray=\"{dash_str}\"");
                    }
                }
            }
            if (node.opacity - 1.0).abs() > 1e-4 {
                let _ = write!(attrs, " opacity=\"{:.3}\"", node.opacity);
            }
            let _ = writeln!(body, "{pad}<path {attrs} d=\"{d}\" />");
        }
        CompiledNodeKind::Group {
            children,
            clip_path,
        } => {
            let mut attrs = format!(
                "id=\"{}\" data-name=\"{}\"",
                xml_escape(&node.id),
                xml_escape(&node.name)
            );
            if opts.interactive_ids && is_top_object {
                let _ = write!(attrs, " data-vs-object-id=\"{}\"", xml_escape(&node.id));
            }
            if (node.opacity - 1.0).abs() > 1e-4 {
                let _ = write!(attrs, " opacity=\"{:.3}\"", node.opacity);
            }

            if let Some(cp) = clip_path {
                let cp_d = format_bezpath_svg(cp);
                if !cp_d.is_empty() && children.len() > 1 {
                    *clip_counter += 1;
                    let clip_id = format!("vs_clip_{:03}", *clip_counter);
                    let _ = writeln!(
                        clip_defs,
                        "    <clipPath id=\"{clip_id}\"><path d=\"{cp_d}\" /></clipPath>"
                    );
                    let _ = writeln!(body, "{pad}<g {attrs}>");
                    // Draw base silhouette unclipped first (unless it's a pure tile clip where all children clip)
                    let is_tile_wrap = node.children_are_wrapped();
                    if is_tile_wrap {
                        let _ = writeln!(body, "{pad}  <g clip-path=\"url(#{clip_id})\">");
                        for child in children {
                            write_svg_node(
                                child,
                                body,
                                clip_defs,
                                clip_counter,
                                opts,
                                false,
                                indent + 4,
                            );
                        }
                        let _ = writeln!(body, "{pad}  </g>");
                    } else {
                        // Draw-Inside: child[0] is base shape, child[1..] clipped inside child[0],
                        // and if child[0] has a stroke, re-draw stroke outline on top so shading never covers outline!
                        let mut base_fill_only = children[0].clone();
                        let saved_stroke = base_fill_only.stroke.take();
                        write_svg_node(
                            &base_fill_only,
                            body,
                            clip_defs,
                            clip_counter,
                            opts,
                            false,
                            indent + 2,
                        );
                        let _ = writeln!(body, "{pad}  <g clip-path=\"url(#{clip_id})\">");
                        for child in children.iter().skip(1) {
                            write_svg_node(
                                child,
                                body,
                                clip_defs,
                                clip_counter,
                                opts,
                                false,
                                indent + 4,
                            );
                        }
                        let _ = writeln!(body, "{pad}  </g>");
                        if let Some(st) = saved_stroke.filter(|s| s.color != "none" && s.width > 0.0) {
                            let mut outline_top = children[0].clone();
                            outline_top.id = format!("{}_outline", children[0].id);
                            outline_top.fill = "none".to_string();
                            outline_top.stroke = Some(st);
                            write_svg_node(
                                &outline_top,
                                body,
                                clip_defs,
                                clip_counter,
                                opts,
                                false,
                                indent + 2,
                            );
                        }
                    }
                    let _ = writeln!(body, "{pad}</g>");
                    return;
                }
            }

            let _ = writeln!(body, "{pad}<g {attrs}>");
            for child in children {
                write_svg_node(child, body, clip_defs, clip_counter, opts, false, indent + 2);
            }
            let _ = writeln!(body, "{pad}</g>");
        }
    }
}

impl CompiledNode {
    fn children_are_wrapped(&self) -> bool {
        match &self.kind {
            CompiledNodeKind::Group { children, .. } => {
                children.iter().any(|c| c.id.contains("_wrap_"))
            }
            _ => false,
        }
    }
}

/// Converts a `CompiledScene` into a native `tracedraw_core::Document`.
/// When `expand_for_microstock` is true, strokes are expanded to closed filled curves
/// (`kurbo::stroke`), Draw-Inside clips are boolean-intersected (`Op::Intersect`), and
/// gradients/colors are mapped cleanly for pure-vector EPS-10 / PDF output.
pub fn build_tracedraw_document(scene: &CompiledScene, expand_for_microstock: bool) -> TdDocument {
    let w_mm = scene.width * PX_TO_MM;
    let h_mm = scene.height * PX_TO_MM;
    let flip_to_mm = Affine::new([PX_TO_MM, 0.0, 0.0, -PX_TO_MM, 0.0, h_mm]);

    let grad_map: HashMap<&str, &GradientDef> = scene
        .gradients
        .iter()
        .map(|g| (g.id.as_str(), g))
        .collect();

    let mut ids = IdSource::default();
    let mut doc = TdDocument::new(&scene.title, TdSize::new(w_mm, h_mm));
    doc.pages[0].layers.clear();

    if scene.background != "transparent" && scene.background != "none" {
        let mut bg_rect = Rect::new(0.0, 0.0, scene.width, scene.height).to_path(0.1);
        bg_rect.apply_affine(flip_to_mm);
        let mut bg_shape = TdShape::new(
            ShapeId(ids.next()),
            TdShapeKind::Path {
                path: bg_rect,
                closed: true,
            },
        );
        bg_shape.name = Some("Background".to_string());
        bg_shape.fill = resolve_td_fill(&scene.background, &grad_map, expand_for_microstock);
        doc.pages[0].layers.push(TdLayer {
            id: LayerId(ids.next()),
            name: "Background".to_string(),
            visible: true,
            printable: true,
            locked: false,
            shapes: vec![bg_shape],
            scope: Default::default(),
            in_front: false,
            desktop: false,
        });
    }

    for layer in &scene.layers {
        let mut td_shapes = Vec::new();
        for node in &layer.nodes {
            compile_td_shapes(
                node,
                flip_to_mm,
                &grad_map,
                expand_for_microstock,
                None,
                &mut ids,
                &mut td_shapes,
            );
        }
        doc.pages[0].layers.push(TdLayer {
            id: LayerId(ids.next()),
            name: layer.name.clone(),
            visible: layer.visible,
            printable: true,
            locked: layer.locked,
            shapes: td_shapes,
            scope: Default::default(),
            in_front: false,
            desktop: false,
        });
    }

    if doc.pages[0].layers.is_empty() {
        doc.pages[0].layers.push(TdLayer {
            id: LayerId(ids.next()),
            name: "Artwork".to_string(),
            visible: true,
            printable: true,
            locked: false,
            shapes: Vec::new(),
            scope: Default::default(),
            in_front: false,
            desktop: false,
        });
    }

    doc
}

fn compile_td_shapes(
    node: &CompiledNode,
    flip_to_mm: Affine,
    grad_map: &HashMap<&str, &GradientDef>,
    expand_for_microstock: bool,
    active_clip_px: Option<&BezPath>,
    ids: &mut IdSource,
    out: &mut Vec<TdShape>,
) {
    if !node.visible {
        return;
    }
    match &node.kind {
        CompiledNodeKind::Leaf { path, closed } => {
            let has_fill = node.fill != "none" && node.fill != "transparent";
            let active_stroke = node
                .stroke
                .as_ref()
                .filter(|s| s.color != "none" && s.width > 0.0);

            if expand_for_microstock {
                if has_fill && !path.elements().is_empty() {
                    let mut fill_px = path.clone();
                    if !*closed {
                        fill_px.close_path();
                    }
                    if let Some(clip) = active_clip_px {
                        fill_px =
                            shaping::overlay_with(&fill_px, clip, Op::Intersect, FillRule::NonZero);
                    }
                    if !fill_px.elements().is_empty() {
                        fill_px.apply_affine(flip_to_mm);
                        let mut s = TdShape::new(
                            ShapeId(ids.next()),
                            TdShapeKind::Path {
                                path: fill_px,
                                closed: true,
                            },
                        );
                        s.name = Some(node.name.clone());
                        s.fill = resolve_td_fill(&node.fill, grad_map, true);
                        s.fill_rule = FillRule::NonZero;
                        out.push(s);
                    }
                }
                if let Some(st) = active_stroke {
                    let mut stroke_outline = expand_stroke_to_bezpath(path, st);
                    if let Some(clip) = active_clip_px {
                        stroke_outline = shaping::overlay_with(
                            &stroke_outline,
                            clip,
                            Op::Intersect,
                            FillRule::NonZero,
                        );
                    }
                    if !stroke_outline.elements().is_empty() {
                        stroke_outline.apply_affine(flip_to_mm);
                        let mut s = TdShape::new(
                            ShapeId(ids.next()),
                            TdShapeKind::Path {
                                path: stroke_outline,
                                closed: true,
                            },
                        );
                        s.name = Some(format!("{} Outline", node.name));
                        s.fill = resolve_td_fill(&st.color, grad_map, true);
                        s.fill_rule = FillRule::NonZero;
                        out.push(s);
                    }
                }
            } else {
                let mut target_px = path.clone();
                if let Some(clip) = active_clip_px {
                    if *closed {
                        target_px = shaping::overlay_with(
                            &target_px,
                            clip,
                            Op::Intersect,
                            FillRule::NonZero,
                        );
                    }
                }
                if target_px.elements().is_empty() {
                    return;
                }
                target_px.apply_affine(flip_to_mm);
                let mut s = TdShape::new(
                    ShapeId(ids.next()),
                    TdShapeKind::Path {
                        path: target_px,
                        closed: *closed,
                    },
                );
                s.name = Some(node.name.clone());
                s.fill = if has_fill {
                    resolve_td_fill(&node.fill, grad_map, false)
                } else {
                    TdFill::None
                };
                s.fill_rule = FillRule::NonZero;
                if let Some(st) = active_stroke {
                    s.stroke = Some(resolve_td_stroke(st));
                }
                out.push(s);
            }
        }
        CompiledNodeKind::Group {
            children,
            clip_path,
        } => {
            if let Some(cp) = clip_path {
                let combined_clip = match active_clip_px {
                    Some(parent_cp) => {
                        shaping::overlay_with(parent_cp, cp, Op::Intersect, FillRule::NonZero)
                    }
                    None => cp.clone(),
                };
                if node.children_are_wrapped() {
                    for child in children {
                        compile_td_shapes(
                            child,
                            flip_to_mm,
                            grad_map,
                            expand_for_microstock,
                            Some(&combined_clip),
                            ids,
                            out,
                        );
                    }
                } else if !children.is_empty() {
                    let mut base_no_stroke = children[0].clone();
                    let saved_stroke = base_no_stroke.stroke.take();
                    compile_td_shapes(
                        &base_no_stroke,
                        flip_to_mm,
                        grad_map,
                        expand_for_microstock,
                        active_clip_px,
                        ids,
                        out,
                    );
                    for child in children.iter().skip(1) {
                        compile_td_shapes(
                            child,
                            flip_to_mm,
                            grad_map,
                            expand_for_microstock,
                            Some(&combined_clip),
                            ids,
                            out,
                        );
                    }
                    if let Some(st) = saved_stroke.filter(|s| s.color != "none" && s.width > 0.0) {
                        let mut top_outline = children[0].clone();
                        top_outline.fill = "none".to_string();
                        top_outline.stroke = Some(st);
                        compile_td_shapes(
                            &top_outline,
                            flip_to_mm,
                            grad_map,
                            expand_for_microstock,
                            active_clip_px,
                            ids,
                            out,
                        );
                    }
                }
                return;
            }

            let mut group_children = Vec::new();
            for child in children {
                compile_td_shapes(
                    child,
                    flip_to_mm,
                    grad_map,
                    expand_for_microstock,
                    active_clip_px,
                    ids,
                    &mut group_children,
                );
            }
            if !group_children.is_empty() {
                if expand_for_microstock {
                    out.extend(group_children);
                } else {
                    let mut g = TdShape::new(
                        ShapeId(ids.next()),
                        TdShapeKind::Group {
                            children: group_children,
                        },
                    );
                    g.name = Some(node.name.clone());
                    out.push(g);
                }
            }
        }
    }
}

pub fn expand_stroke_to_bezpath(path: &BezPath, stroke: &StrokeSpec) -> BezPath {
    let mut style = KurboStroke::new(stroke.width.max(0.1));
    style = match stroke.cap {
        LineCapStyle::Round => style.with_caps(kurbo::Cap::Round),
        LineCapStyle::Butt => style.with_caps(kurbo::Cap::Butt),
        LineCapStyle::Square => style.with_caps(kurbo::Cap::Square),
    };
    style = match stroke.join {
        LineJoinStyle::Round => style.with_join(kurbo::Join::Round),
        LineJoinStyle::Miter => style.with_join(kurbo::Join::Miter),
        LineJoinStyle::Bevel => style.with_join(kurbo::Join::Bevel),
    };
    if !stroke.dash.is_empty() {
        style = style.with_dashes(0.0, stroke.dash.clone());
    }
    kurbo::stroke(path.elements().iter().copied(), &style, &StrokeOpts::default(), 0.15)
}

fn resolve_td_fill(
    token: &str,
    grad_map: &HashMap<&str, &GradientDef>,
    flatten_gradients_for_eps: bool,
) -> TdFill {
    if token == "none" || token == "transparent" {
        return TdFill::None;
    }
    if let Some(grad_id) = token.strip_prefix("url(#").and_then(|s| s.strip_suffix(')')) {
        if let Some(grad) = grad_map.get(grad_id) {
            if flatten_gradients_for_eps {
                // EPS-10 stock safety: represent gradient with rich midpoint average color
                // or keep Fountain when exporting PDF/SVG.
                if grad.stops.len() >= 2 {
                    let (r1, g1, b1) = parse_hex_rgb(&grad.stops[0].color).unwrap_or((120, 120, 120));
                    let last = &grad.stops[grad.stops.len() - 1];
                    let (r2, g2, b2) = parse_hex_rgb(&last.color).unwrap_or((180, 180, 180));
                    return TdFill::Solid(TdColor::rgb8(
                        ((u16::from(r1) + u16::from(r2)) / 2) as u8,
                        ((u16::from(g1) + u16::from(g2)) / 2) as u8,
                        ((u16::from(b1) + u16::from(b2)) / 2) as u8,
                    ));
                }
            }
            let stops: Vec<TdStop> = grad
                .stops
                .iter()
                .map(|st| {
                    let (r, g, b) = parse_hex_rgb(&st.color).unwrap_or((0, 0, 0));
                    let mut s = TdStop::new(st.offset.clamp(0.0, 1.0), TdColor::rgb8(r, g, b));
                    s.opacity = st.opacity as f32;
                    s
                })
                .collect();
            if stops.len() >= 2 {
                return TdFill::Fountain(Fountain {
                    kind: match grad.kind {
                        GradientKind::Linear => FountainKind::Linear,
                        GradientKind::Radial => FountainKind::Radial,
                    },
                    stops,
                    angle: -grad.angle_deg,
                    offset: Point::ZERO,
                    edge_pad: 0.0,
                    repeat: Default::default(),
                    repeats: 1,
                    bilinear: false,
                    invert: false,
                    blend_direction: Default::default(),
                    steps: 256,
                    smooth: false,
                    acceleration: 0,
                    handles: None,
                    dither: false,
                    points: Vec::new(),
                    spreads: Vec::new(),
                });
            }
        }
    }
    let (r, g, b) = parse_hex_rgb(token).unwrap_or((0, 0, 0));
    TdFill::Solid(TdColor::rgb8(r, g, b))
}

fn resolve_td_stroke(st: &StrokeSpec) -> TdStroke {
    let (r, g, b) = parse_hex_rgb(&st.color).unwrap_or((0, 0, 0));
    let mut td = TdStroke::new(TdColor::rgb8(r, g, b), st.width * PX_TO_MM);
    td.cap = match st.cap {
        LineCapStyle::Round => TdLineCap::Round,
        LineCapStyle::Butt => TdLineCap::Butt,
        LineCapStyle::Square => TdLineCap::Square,
    };
    td.join = match st.join {
        LineJoinStyle::Round => TdLineJoin::Round,
        LineJoinStyle::Miter => TdLineJoin::Miter,
        LineJoinStyle::Bevel => TdLineJoin::Bevel,
    };
    td
}

fn format_bezpath_svg(path: &BezPath) -> String {
    let mut out = String::new();
    for el in path.elements() {
        if !out.is_empty() {
            out.push(' ');
        }
        match el {
            PathEl::MoveTo(p) => {
                let _ = write!(out, "M{:.2} {:.2}", p.x, p.y);
            }
            PathEl::LineTo(p) => {
                let _ = write!(out, "L{:.2} {:.2}", p.x, p.y);
            }
            PathEl::QuadTo(p1, p2) => {
                let _ = write!(out, "Q{:.2} {:.2} {:.2} {:.2}", p1.x, p1.y, p2.x, p2.y);
            }
            PathEl::CurveTo(p1, p2, p3) => {
                let _ = write!(
                    out,
                    "C{:.2} {:.2} {:.2} {:.2} {:.2} {:.2}",
                    p1.x, p1.y, p2.x, p2.y, p3.x, p3.y
                );
            }
            PathEl::ClosePath => {
                out.push('Z');
            }
        }
    }
    out
}

pub fn xml_escape(raw: &str) -> String {
    let mut escaped = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&apos;"),
            _ => escaped.push(ch),
        }
    }
    escaped
}
