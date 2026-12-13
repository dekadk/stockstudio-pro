//! Scene IR (Intermediate Representation) for Original Vector Studio.
//!
//! Acts as the deterministic contract between AI visual planning (or interactive
//! user edits) and the Native Rust Constructive Vector Engine.

use std::collections::HashSet;

use serde::{Deserialize, Deserializer, Serialize};

fn default_true() -> bool {
    true
}

fn default_one() -> f64 {
    1.0
}

fn default_doc_size() -> f64 {
    1024.0
}

fn default_unit() -> String {
    "px".to_string()
}

fn default_tension() -> f64 {
    0.5
}

fn default_fill() -> String {
    "none".to_string()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum VectorArchetype {
    #[serde(alias = "icon_set", alias = "icons", alias = "ui-icon")]
    Icon,
    #[serde(alias = "emblem", alias = "badge", alias = "logo-emblem")]
    Logo,
    #[default]
    #[serde(
        alias = "illustration",
        alias = "character",
        alias = "sticker",
        alias = "mascot-illustration"
    )]
    Mascot,
    #[serde(alias = "seamless-pattern", alias = "seamless_pattern", alias = "tile")]
    Pattern,
    #[serde(alias = "banner", alias = "abstract-background")]
    Background,
}

impl VectorArchetype {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Icon => "icon",
            Self::Logo => "logo",
            Self::Mascot => "mascot",
            Self::Pattern => "pattern",
            Self::Background => "background",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Icon => "Icon & UI",
            Self::Logo => "Logo & Emblem",
            Self::Mascot => "Mascot & Illustration",
            Self::Pattern => "Seamless Pattern",
            Self::Background => "Background & Scene",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DocumentSpec {
    #[serde(default = "default_title")]
    pub title: String,
    #[serde(default = "default_doc_size")]
    pub width: f64,
    #[serde(default = "default_doc_size")]
    pub height: f64,
    #[serde(default = "default_unit")]
    pub unit: String,
    #[serde(default = "default_bg")]
    pub background: String,
    #[serde(default)]
    pub archetype: VectorArchetype,
    #[serde(default = "default_style_id")]
    pub style_id: String,
    #[serde(default)]
    pub palette: Vec<String>,
    #[serde(default)]
    pub design_plan: Option<String>,
}

fn default_title() -> String {
    "Untitled Vector Artwork".to_string()
}

fn default_bg() -> String {
    "transparent".to_string()
}

fn default_style_id() -> String {
    "flat-geometric".to_string()
}

impl Default for DocumentSpec {
    fn default() -> Self {
        Self {
            title: default_title(),
            width: 1024.0,
            height: 1024.0,
            unit: default_unit(),
            background: default_bg(),
            archetype: VectorArchetype::Mascot,
            style_id: default_style_id(),
            palette: vec![
                "#0F172A".to_string(),
                "#F97316".to_string(),
                "#FDBA74".to_string(),
                "#F8FAFC".to_string(),
            ],
            design_plan: None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GradientKind {
    #[default]
    Linear,
    Radial,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GradientStop {
    pub offset: f64,
    pub color: String,
    #[serde(default = "default_one")]
    pub opacity: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GradientDef {
    pub id: String,
    #[serde(default)]
    pub kind: GradientKind,
    #[serde(default)]
    pub angle_deg: f64,
    #[serde(default)]
    pub stops: Vec<GradientStop>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Point2D {
    pub x: f64,
    pub y: f64,
}

impl<'de> Deserialize<'de> for Point2D {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Repr {
            Map { x: f64, y: f64 },
            Tuple([f64; 2]),
        }
        match Repr::deserialize(deserializer)? {
            Repr::Map { x, y } => Ok(Self { x, y }),
            Repr::Tuple([x, y]) => Ok(Self { x, y }),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct SplineAnchor {
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub sharp: bool,
}

impl<'de> Deserialize<'de> for SplineAnchor {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Repr {
            Map {
                x: f64,
                y: f64,
                #[serde(default)]
                sharp: bool,
            },
            Tuple2([f64; 2]),
            Tuple3((f64, f64, bool)),
        }
        match Repr::deserialize(deserializer)? {
            Repr::Map { x, y, sharp } => Ok(Self { x, y, sharp }),
            Repr::Tuple2([x, y]) => Ok(Self {
                x,
                y,
                sharp: false,
            }),
            Repr::Tuple3((x, y, sharp)) => Ok(Self { x, y, sharp }),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BooleanOpKind {
    #[default]
    #[serde(alias = "weld", alias = "add", alias = "merge")]
    Union,
    #[serde(alias = "trim", alias = "difference", alias = "minus", alias = "cut")]
    Subtract,
    #[serde(alias = "and", alias = "clip")]
    Intersect,
    #[serde(alias = "xor")]
    Exclude,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineCapStyle {
    #[default]
    Round,
    Butt,
    Square,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineJoinStyle {
    #[default]
    Round,
    Miter,
    Bevel,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StrokeSpec {
    #[serde(default = "default_fill")]
    pub color: String,
    #[serde(default)]
    pub width: f64,
    #[serde(default)]
    pub cap: LineCapStyle,
    #[serde(default)]
    pub join: LineJoinStyle,
    #[serde(default)]
    pub dash: Vec<f64>,
}

impl Default for StrokeSpec {
    fn default() -> Self {
        Self {
            color: "none".to_string(),
            width: 0.0,
            cap: LineCapStyle::Round,
            join: LineJoinStyle::Round,
            dash: Vec::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct ObjectTransform {
    #[serde(default)]
    pub translate_x: f64,
    #[serde(default)]
    pub translate_y: f64,
    #[serde(default)]
    pub rotate_deg: f64,
    #[serde(default = "default_one")]
    pub scale_x: f64,
    #[serde(default = "default_one")]
    pub scale_y: f64,
    #[serde(default)]
    pub origin_x: Option<f64>,
    #[serde(default)]
    pub origin_y: Option<f64>,
}

impl Default for ObjectTransform {
    fn default() -> Self {
        Self {
            translate_x: 0.0,
            translate_y: 0.0,
            rotate_deg: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            origin_x: None,
            origin_y: None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct RadialRepeat {
    pub count: u32,
    pub center_x: f64,
    pub center_y: f64,
    #[serde(default)]
    pub start_angle_deg: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct GridRepeat {
    pub rows: u32,
    pub cols: u32,
    pub step_x: f64,
    pub step_y: f64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ObjectModifiers {
    /// Mirror across vertical axis X (e.g. `512.0` on a 1024 canvas).
    #[serde(default)]
    pub mirror_x: Option<f64>,
    /// Mirror across horizontal axis Y.
    #[serde(default)]
    pub mirror_y: Option<f64>,
    /// Polar / radial array around a center point.
    #[serde(default)]
    pub radial_repeat: Option<RadialRepeat>,
    /// Rectangular array repeat.
    #[serde(default)]
    pub grid_repeat: Option<GridRepeat>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ObjectGeometry {
    #[serde(alias = "rectangle")]
    Rect {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        #[serde(default)]
        rx: f64,
        #[serde(default)]
        ry: f64,
    },
    Circle {
        cx: f64,
        cy: f64,
        r: f64,
    },
    Ellipse {
        cx: f64,
        cy: f64,
        rx: f64,
        ry: f64,
    },
    Line {
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
    },
    Polygon {
        points: Vec<Point2D>,
        #[serde(default)]
        corner_radius: f64,
    },
    Polyline {
        points: Vec<Point2D>,
    },
    Star {
        cx: f64,
        cy: f64,
        outer_r: f64,
        inner_r: f64,
        #[serde(default = "default_star_points")]
        points: u32,
        #[serde(default)]
        rotation_deg: f64,
    },
    #[serde(alias = "spline", alias = "organic_curve", alias = "smooth_curve")]
    SmoothSpline {
        points: Vec<SplineAnchor>,
        #[serde(default = "default_true")]
        closed: bool,
        #[serde(default = "default_tension")]
        tension: f64,
    },
    Path {
        d: String,
    },
    #[serde(alias = "boolean_op", alias = "pathfinder")]
    Boolean {
        op: BooleanOpKind,
        operands: Vec<SceneObject>,
    },
    Group {
        children: Vec<SceneObject>,
        /// Draw-Inside mode: children[0] acts as the base silhouette (drawn normally AND
        /// used as the clipping boundary for children[1..] such as shadows & highlights).
        #[serde(default)]
        clip_to_first: bool,
    },
}

fn default_star_points() -> u32 {
    5
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SceneObject {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_true")]
    pub visible: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(flatten)]
    pub geometry: ObjectGeometry,
    #[serde(default = "default_fill")]
    pub fill: String,
    #[serde(default)]
    pub stroke: Option<StrokeSpec>,
    #[serde(default = "default_one")]
    pub opacity: f64,
    #[serde(default)]
    pub transform: ObjectTransform,
    #[serde(default)]
    pub modifiers: ObjectModifiers,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SceneLayer {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default = "default_true")]
    pub visible: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default = "default_one")]
    pub opacity: f64,
    #[serde(default)]
    pub objects: Vec<SceneObject>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SceneDefs {
    #[serde(default)]
    pub gradients: Vec<GradientDef>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SceneIrDocument {
    #[serde(default)]
    pub document: DocumentSpec,
    #[serde(default)]
    pub defs: SceneDefs,
    #[serde(default)]
    pub layers: Vec<SceneLayer>,
}

impl SceneIrDocument {
    /// Normalizes IDs, clamps numeric bounds, and ensures structural invariants
    /// so untrusted AI JSON or user edits can never panic the geometry engine.
    pub fn sanitize(&mut self) {
        if !self.document.width.is_finite() || self.document.width <= 0.0 {
            self.document.width = 1024.0;
        }
        if !self.document.height.is_finite() || self.document.height <= 0.0 {
            self.document.height = 1024.0;
        }
        self.document.width = self.document.width.clamp(64.0, 8192.0);
        self.document.height = self.document.height.clamp(64.0, 8192.0);
        if self.document.title.trim().is_empty() {
            self.document.title = default_title();
        }
        self.document.background = normalize_paint_token(&self.document.background, true);
        self.document.palette = self
            .document
            .palette
            .iter()
            .map(|c| normalize_paint_token(c, false))
            .filter(|c| c != "none" && c != "transparent")
            .collect();

        let mut seen_grad_ids = HashSet::new();
        for (idx, grad) in self.defs.gradients.iter_mut().enumerate() {
            if grad.id.trim().is_empty() || !seen_grad_ids.insert(grad.id.clone()) {
                grad.id = format!("grad_{:02}", idx + 1);
                seen_grad_ids.insert(grad.id.clone());
            }
            if !grad.angle_deg.is_finite() {
                grad.angle_deg = 45.0;
            }
            for stop in &mut grad.stops {
                stop.offset = if stop.offset.is_finite() {
                    stop.offset.clamp(0.0, 1.0)
                } else {
                    0.0
                };
                stop.opacity = if stop.opacity.is_finite() {
                    stop.opacity.clamp(0.0, 1.0)
                } else {
                    1.0
                };
                stop.color = normalize_paint_token(&stop.color, false);
            }
            grad.stops
                .sort_by(|a, b| a.offset.partial_cmp(&b.offset).unwrap_or(std::cmp::Ordering::Equal));
            if grad.stops.len() == 1 {
                let single = grad.stops[0].clone();
                grad.stops.push(GradientStop {
                    offset: 1.0,
                    ..single
                });
            }
        }

        if self.layers.is_empty() {
            self.layers.push(SceneLayer {
                id: "layer_01".to_string(),
                name: "Artwork".to_string(),
                role: Some("main".to_string()),
                visible: true,
                locked: false,
                opacity: 1.0,
                objects: Vec::new(),
            });
        }

        let mut seen_layer_ids = HashSet::new();
        let mut seen_object_ids = HashSet::new();
        let mut obj_counter = 1usize;

        for (l_idx, layer) in self.layers.iter_mut().enumerate() {
            let candidate_id = sanitize_xml_id(&layer.id);
            if candidate_id.is_empty() || !seen_layer_ids.insert(candidate_id.clone()) {
                let fallback = format!("layer_{:02}", l_idx + 1);
                seen_layer_ids.insert(fallback.clone());
                layer.id = fallback;
            } else {
                layer.id = candidate_id;
            }
            if layer.name.trim().is_empty() {
                layer.name = format!("Layer {}", l_idx + 1);
            }
            layer.opacity = if layer.opacity.is_finite() {
                layer.opacity.clamp(0.0, 1.0)
            } else {
                1.0
            };
            for obj in &mut layer.objects {
                sanitize_object(obj, &mut seen_object_ids, &mut obj_counter);
            }
        }
    }
}

fn sanitize_object(
    obj: &mut SceneObject,
    seen_ids: &mut HashSet<String>,
    counter: &mut usize,
) {
    let candidate = sanitize_xml_id(&obj.id);
    if candidate.is_empty() || !seen_ids.insert(candidate.clone()) {
        let generated = format!("obj_{:03}", *counter);
        *counter += 1;
        seen_ids.insert(generated.clone());
        obj.id = generated;
    } else {
        obj.id = candidate;
        *counter += 1;
    }

    if obj.name.trim().is_empty() {
        obj.name = match &obj.geometry {
            ObjectGeometry::Rect { .. } => "Rectangle".to_string(),
            ObjectGeometry::Circle { .. } => "Circle".to_string(),
            ObjectGeometry::Ellipse { .. } => "Ellipse".to_string(),
            ObjectGeometry::Line { .. } => "Line".to_string(),
            ObjectGeometry::Polygon { .. } => "Polygon".to_string(),
            ObjectGeometry::Polyline { .. } => "Polyline".to_string(),
            ObjectGeometry::Star { .. } => "Star".to_string(),
            ObjectGeometry::SmoothSpline { .. } => "Smooth Curve".to_string(),
            ObjectGeometry::Path { .. } => "Vector Path".to_string(),
            ObjectGeometry::Boolean { .. } => "Compound Shape".to_string(),
            ObjectGeometry::Group { .. } => "Group".to_string(),
        };
    }

    obj.fill = normalize_paint_token(&obj.fill, false);
    obj.opacity = if obj.opacity.is_finite() {
        obj.opacity.clamp(0.0, 1.0)
    } else {
        1.0
    };

    if let Some(stroke) = &mut obj.stroke {
        stroke.color = normalize_paint_token(&stroke.color, false);
        if !stroke.width.is_finite() || stroke.width < 0.0 {
            stroke.width = 0.0;
        } else {
            stroke.width = stroke.width.min(500.0);
        }
        stroke.dash.retain(|d| d.is_finite() && *d > 0.0);
    }

    if !obj.transform.translate_x.is_finite() {
        obj.transform.translate_x = 0.0;
    }
    if !obj.transform.translate_y.is_finite() {
        obj.transform.translate_y = 0.0;
    }
    if !obj.transform.rotate_deg.is_finite() {
        obj.transform.rotate_deg = 0.0;
    }
    if !obj.transform.scale_x.is_finite() || obj.transform.scale_x.abs() < 1e-4 {
        obj.transform.scale_x = 1.0;
    }
    if !obj.transform.scale_y.is_finite() || obj.transform.scale_y.abs() < 1e-4 {
        obj.transform.scale_y = 1.0;
    }

    if let Some(rad) = &mut obj.modifiers.radial_repeat {
        rad.count = rad.count.clamp(1, 64);
    }
    if let Some(grid) = &mut obj.modifiers.grid_repeat {
        grid.rows = grid.rows.clamp(1, 24);
        grid.cols = grid.cols.clamp(1, 24);
    }

    match &mut obj.geometry {
        ObjectGeometry::Group { children, .. } => {
            for child in children {
                sanitize_object(child, seen_ids, counter);
            }
        }
        ObjectGeometry::Boolean { operands, .. } => {
            for operand in operands {
                sanitize_object(operand, seen_ids, counter);
            }
        }
        ObjectGeometry::Star { points, .. } => {
            *points = (*points).clamp(3, 64);
        }
        ObjectGeometry::SmoothSpline { tension, .. } => {
            if !tension.is_finite() {
                *tension = 0.5;
            } else {
                *tension = tension.clamp(0.0, 1.0);
            }
        }
        _ => {}
    }
}

pub fn sanitize_xml_id(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for (idx, ch) in raw.trim().chars().enumerate() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            if idx == 0 && !ch.is_ascii_alphabetic() && ch != '_' {
                out.push('v');
            }
            out.push(ch);
        } else if ch.is_whitespace() {
            out.push('_');
        }
    }
    out
}

pub fn normalize_paint_token(raw: &str, allow_transparent: bool) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("none") {
        return "none".to_string();
    }
    if trimmed.eq_ignore_ascii_case("transparent") {
        return if allow_transparent {
            "transparent".to_string()
        } else {
            "none".to_string()
        };
    }
    if let Some(inner) = trimmed
        .strip_prefix("url(#")
        .and_then(|s| s.strip_suffix(')'))
    {
        return format!("url(#{})", sanitize_xml_id(inner));
    }
    if let Some(grad_id) = trimmed.strip_prefix("gradient:") {
        return format!("url(#{})", sanitize_xml_id(grad_id));
    }
    if let Some((r, g, b)) = parse_hex_rgb(trimmed) {
        return format!("#{r:02X}{g:02X}{b:02X}");
    }
    "#000000".to_string()
}

pub fn parse_hex_rgb(raw: &str) -> Option<(u8, u8, u8)> {
    let s = raw.trim().strip_prefix('#').unwrap_or(raw.trim());
    match s.len() {
        3 => {
            let r = u8::from_str_radix(&s[0..1], 16).ok()? * 17;
            let g = u8::from_str_radix(&s[1..2], 16).ok()? * 17;
            let b = u8::from_str_radix(&s[2..3], 16).ok()? * 17;
            Some((r, g, b))
        }
        6 | 8 => {
            let r = u8::from_str_radix(&s[0..2], 16).ok()?;
            let g = u8::from_str_radix(&s[2..4], 16).ok()?;
            let b = u8::from_str_radix(&s[4..6], 16).ok()?;
            Some((r, g, b))
        }
        _ => None,
    }
}
