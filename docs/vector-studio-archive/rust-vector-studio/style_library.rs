//! Expandable Style Library & Domain Archetype Rules for Original Vector Studio.
//!
//! Styles define shape language, stroke weights, curve discipline, shading techniques,
//! and color palettes—not merely color presets.

use serde::{Deserialize, Serialize};

use super::scene_ir::VectorArchetype;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct VectorStylePreset {
    pub id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub shape_language: String,
    pub stroke_policy: String,
    pub shading_technique: String,
    pub recommended_palette: Vec<String>,
    pub prompt_directives: String,
    #[serde(default)]
    pub is_custom: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct ArchetypeBlueprint {
    pub id: String,
    pub label: String,
    pub description: String,
    pub default_aspect_ratio: String,
    pub layer_structure_guide: String,
    pub geometry_rules: String,
}

pub fn builtin_styles() -> Vec<VectorStylePreset> {
    vec![
        VectorStylePreset {
            id: "flat-geometric".to_string(),
            name: "Flat Geometric Pro".to_string(),
            category: "Commercial Stock".to_string(),
            description: "Crisp modern geometric silhouettes with Draw-Inside tonal shadows and zero messy outlines.".to_string(),
            shape_language: "Constructive circles, rounded rectangles, clean boolean cutouts, and disciplined smooth splines.".to_string(),
            stroke_policy: "Fill-driven (stroke: none on main shapes; optional crisp accent lines only).".to_string(),
            shading_technique: "Flat two-tone cel shading clipped inside base silhouettes (clip_to_first: true).".to_string(),
            recommended_palette: vec![
                "#0F172A".to_string(),
                "#F97316".to_string(),
                "#FB923C".to_string(),
                "#38BDF8".to_string(),
                "#F8FAFC".to_string(),
            ],
            prompt_directives: "Use clean geometric construction, bold readable silhouettes, zero stroke on base fills, and group base shapes with clip_to_first=true to place crisp crescent shadows and highlights cleanly inside.".to_string(),
            is_custom: false,
        },
        VectorStylePreset {
            id: "bold-mascot".to_string(),
            name: "Bold Mascot & Sticker".to_string(),
            category: "Character & Branding".to_string(),
            description: "Expressive esports/brand mascot & sticker aesthetic with confident dark outlines and cel highlights.".to_string(),
            shape_language: "Symmetric head/body construction (mirror_x), bold expressive eyes, layered armor/accessories.".to_string(),
            stroke_policy: "Consistent bold round-cap dark stroke (10-16 px on 1024 canvas) framing major forms.".to_string(),
            shading_technique: "High-contrast cel shadow + glossy rim highlight clipped inside each body part.".to_string(),
            recommended_palette: vec![
                "#111827".to_string(),
                "#EF4444".to_string(),
                "#F59E0B".to_string(),
                "#FEF3C7".to_string(),
                "#FFFFFF".to_string(),
            ],
            prompt_directives: "Build a bold symmetrical character/mascot using mirror_x=512 for paired features (ears, eyes, cheeks, wings), strong #111827 round-join outlines, vibrant base colors, and clipped cel-shading.".to_string(),
            is_custom: false,
        },
        VectorStylePreset {
            id: "monoline-duotone".to_string(),
            name: "Monoline Duotone Icon".to_string(),
            category: "UI & Iconography".to_string(),
            description: "Uniform stroke-weight vector iconography paired with offset soft duotone color blocks.".to_string(),
            shape_language: "Grid-aligned geometric primitives, 45/90-degree angles, uniform corner radii.".to_string(),
            stroke_policy: "Strict uniform stroke width (e.g. 24 px on 1024 canvas) with round caps and round joins.".to_string(),
            shading_technique: "Offset secondary accent fill layer behind clean unfilled monoline foreground linework.".to_string(),
            recommended_palette: vec![
                "#1E293B".to_string(),
                "#6366F1".to_string(),
                "#C7D2FE".to_string(),
                "#EEF2FF".to_string(),
            ],
            prompt_directives: "Maintain one exact stroke width across every line/shape on the Linework layer, round caps/joins, and place soft duotone accent shapes on a separate Fill Accent layer underneath.".to_string(),
            is_custom: false,
        },
        VectorStylePreset {
            id: "minimal-emblem".to_string(),
            name: "Minimal Logo & Emblem".to_string(),
            category: "Brand Identity".to_string(),
            description: "Timeless negative-space logo marks built from boolean pathfinder geometry and symmetry.".to_string(),
            shape_language: "Golden-ratio circles, sharp boolean subtract cutouts, radial/mirror symmetry, strong negative space.".to_string(),
            stroke_policy: "Pure solid filled compound shapes (boolean union/subtract) with zero fragile hairlines.".to_string(),
            shading_technique: "Pure 1-to-3 solid spot colors; works at both 32px favicon and billboard scale.".to_string(),
            recommended_palette: vec![
                "#09090B".to_string(),
                "#EA580C".to_string(),
                "#FAFAFA".to_string(),
            ],
            prompt_directives: "Construct an iconic, memorable logo mark using boolean union/subtract operations, exact geometric alignment, radial_repeat or mirror_x symmetry, and 2-3 high-contrast solid colors.".to_string(),
            is_custom: false,
        },
        VectorStylePreset {
            id: "gradient-modern".to_string(),
            name: "Modern Silk Gradient".to_string(),
            category: "SaaS & Editorial".to_string(),
            description: "Sleek dimensional vector artwork driven by smooth multi-stop linear and radial gradients.".to_string(),
            shape_language: "Fluid rounded forms, overlapping translucent/gradient planes, subtle glowing orbs.".to_string(),
            stroke_policy: "Stroke-free smooth gradient surfaces with crisp edge contrast.".to_string(),
            shading_technique: "Define rich linear & radial gradients in defs.gradients and reference via url(#grad_id).".to_string(),
            recommended_palette: vec![
                "#0F172A".to_string(),
                "#7C3AED".to_string(),
                "#EC4899".to_string(),
                "#06B6D4".to_string(),
                "#F8FAFC".to_string(),
            ],
            prompt_directives: "Define 3-5 harmonious linear/radial gradients in defs.gradients and apply them across layered overlapping geometric & smooth_spline forms to create luminous 3D-like vector depth.".to_string(),
            is_custom: false,
        },
        VectorStylePreset {
            id: "retro-badge".to_string(),
            name: "Vintage Mid-Century".to_string(),
            category: "Print & Apparel".to_string(),
            description: "Warm mid-century modern palette with starbursts, geometric badges, and screenprint charm.".to_string(),
            shape_language: "4-point sparkles, sunburst radial repeats, bold arches, scalloped/stepped frames.".to_string(),
            stroke_policy: "Optional chunky ink outlines (#1C1917) or clean flat screenprint color plates.".to_string(),
            shading_technique: "Solid flat ink blocks with warm cream/terracotta/teal contrast.".to_string(),
            recommended_palette: vec![
                "#1C1917".to_string(),
                "#D97706".to_string(),
                "#DC2626".to_string(),
                "#0D9488".to_string(),
                "#FEF3C7".to_string(),
            ],
            prompt_directives: "Use warm mid-century colors, sharp 4-point stars, radial sunbursts, arched frames, and bold screenprint-ready color separation.".to_string(),
            is_custom: false,
        },
        VectorStylePreset {
            id: "botanical-organic".to_string(),
            name: "Organic Botanical".to_string(),
            category: "Surface & Decor".to_string(),
            description: "Flowing leaves, petals, and natural motifs built with smooth splines and delicate veins.".to_string(),
            shape_language: "Graceful smooth_spline curves, tapered leaf silhouettes, radial floral arrangements.".to_string(),
            stroke_policy: "Soft stem/vein strokes paired with rich layered petal and foliage fills.".to_string(),
            shading_technique: "Layered tonal botanical greens, terracottas, and soft botanical highlights.".to_string(),
            recommended_palette: vec![
                "#14532D".to_string(),
                "#15803D".to_string(),
                "#86EFAC".to_string(),
                "#F43F5E".to_string(),
                "#FFFBEB".to_string(),
            ],
            prompt_directives: "Use smooth_spline with carefully placed landmark anchors (marking leaf tips sharp=true and sides sharp=false) plus radial_repeat for flowers and layered botanical depth.".to_string(),
            is_custom: false,
        },
    ]
}

pub fn archetype_blueprints() -> Vec<ArchetypeBlueprint> {
    vec![
        ArchetypeBlueprint {
            id: VectorArchetype::Icon.as_str().to_string(),
            label: VectorArchetype::Icon.label().to_string(),
            description: "Crisp scalable UI & microstock icons centered on a padded safety grid.".to_string(),
            default_aspect_ratio: "1:1".to_string(),
            layer_structure_guide: "Layers: [1] Accent Base / Badge -> [2] Main Icon Geometry -> [3] Highlights / Linework".to_string(),
            geometry_rules: "Keep all elements inside a 12% outer margin (128..896 on 1024px). Limit to 6-18 crisp primitives/booleans so the icon stays legible at 24px.".to_string(),
        },
        ArchetypeBlueprint {
            id: VectorArchetype::Logo.as_str().to_string(),
            label: VectorArchetype::Logo.label().to_string(),
            description: "Balanced brand symbols, monograms, shields, and geometric emblems.".to_string(),
            default_aspect_ratio: "1:1".to_string(),
            layer_structure_guide: "Layers: [1] Background Plate (optional) -> [2] Emblem Frame -> [3] Core Symbol Mark -> [4] Accent Details".to_string(),
            geometry_rules: "Prioritize boolean subtract/union for crisp negative space, mirror_x or radial_repeat symmetry, centered focal balance, and 2-4 decisive colors.".to_string(),
        },
        ArchetypeBlueprint {
            id: VectorArchetype::Mascot.as_str().to_string(),
            label: VectorArchetype::Mascot.label().to_string(),
            description: "Multi-layered characters, stickers, and hero spot illustrations.".to_string(),
            default_aspect_ratio: "1:1".to_string(),
            layer_structure_guide: "Layers: [1] Backdrop / Aura -> [2] Body & Limbs -> [3] Head & Clipped Shading -> [4] Facial Features & Expressions -> [5] Foreground Props / Highlights".to_string(),
            geometry_rules: "Build anatomy from back to front. Use mirror_x for symmetrical paired anatomy (ears, eyes, brows, cheeks). Use Group with clip_to_first=true so shadows/highlights hug the head & body silhouette cleanly.".to_string(),
        },
        ArchetypeBlueprint {
            id: VectorArchetype::Pattern.as_str().to_string(),
            label: VectorArchetype::Pattern.label().to_string(),
            description: "Mathematically tileable repeating vector surface patterns.".to_string(),
            default_aspect_ratio: "1:1".to_string(),
            layer_structure_guide: "Layers: [1] Seamless Tile Ground -> [2] Primary Motifs -> [3] Secondary Filler Motifs -> [4] Micro Accents".to_string(),
            geometry_rules: "Set a solid document.background color for the tile ground. Distribute motifs evenly across (0..width, 0..height), including motifs intentionally crossing x=0/y=0 edges—our engine automatically wraps edge-crossing motifs across all 9 tile boundaries for 100% mathematical seamless repeat!".to_string(),
        },
        ArchetypeBlueprint {
            id: VectorArchetype::Background.as_str().to_string(),
            label: VectorArchetype::Background.label().to_string(),
            description: "Commercial banners, abstract geometric backdrops, and copy-space scenes.".to_string(),
            default_aspect_ratio: "16:9".to_string(),
            layer_structure_guide: "Layers: [1] Base Sky / Gradient Ground -> [2] Far Horizon / Large Waves -> [3] Midground Shapes -> [4] Foreground Framing Accents".to_string(),
            geometry_rules: "Fill the entire canvas edge-to-edge (clip or extend waves cleanly to 0..width, 0..height) while preserving a clean breathing/copy-space zone in the center or left third for commercial buyers.".to_string(),
        },
    ]
}

pub fn find_archetype_blueprint(archetype: VectorArchetype) -> ArchetypeBlueprint {
    let target = archetype.as_str();
    archetype_blueprints()
        .into_iter()
        .find(|b| b.id == target)
        .unwrap_or_else(|| archetype_blueprints().remove(2))
}
