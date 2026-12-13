//! Original Vector Studio — Integrated Native Vector Generation Module for StockStudio Pro.

pub mod ai_provider;
pub mod engine;
pub mod exporter;
pub mod qc;
pub mod scene_ir;
pub mod storage;
pub mod style_library;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime, State};

use self::ai_provider::{
    builtin_model_presets, clear_api_key, fetch_live_models_for_provider, generate_vector_scene,
    get_key_status, read_api_key, refine_existing_scene, save_api_key, AiModelPreset,
    AiProviderKind, GenerationContext, ProviderKeyStatus,
};
use self::engine::{compile_scene, render_svg, BBox, SvgRenderOptions};
use self::exporter::{
    export_scene_bytes, pick_save_export_path, sanitize_filename, write_export_atomic,
    ExportRequest, ExportResult,
};
use self::qc::{evaluate_vector_qc, VectorQcReport};
use self::scene_ir::{SceneIrDocument, VectorArchetype};
use self::storage::{
    delete_saved_project, list_saved_projects, load_ai_preferences, load_custom_styles,
    load_saved_project, save_ai_preferences, save_custom_style, save_project_to_disk,
    AiWorkspacePreferences, SavedVectorProject, SavedVectorProjectMeta,
};
use self::style_library::{archetype_blueprints, builtin_styles, ArchetypeBlueprint, VectorStylePreset};

pub const VECTOR_STUDIO_PROGRESS_EVENT: &str = "stockstudio-vector-studio-progress";
pub const VECTOR_STUDIO_DONE_EVENT: &str = "stockstudio-vector-studio-done";

pub struct VectorStudioState {
    running: Arc<AtomicBool>,
    cancel_requested: Arc<AtomicBool>,
}

impl Default for VectorStudioState {
    fn default() -> Self {
        Self {
            running: Arc::new(AtomicBool::new(false)),
            cancel_requested: Arc::new(AtomicBool::new(false)),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct StarterTemplateInfo {
    pub id: String,
    pub name: String,
    pub archetype: String,
    pub description: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct VectorStudioBootstrap {
    pub styles: Vec<VectorStylePreset>,
    pub archetypes: Vec<ArchetypeBlueprint>,
    pub models: Vec<AiModelPreset>,
    pub key_statuses: Vec<ProviderKeyStatus>,
    pub preferences: AiWorkspacePreferences,
    pub starter_templates: Vec<StarterTemplateInfo>,
    pub recent_projects: Vec<SavedVectorProjectMeta>,
}

#[derive(Clone, Debug, Serialize)]
pub struct CompiledScenePayload {
    pub scene: SceneIrDocument,
    pub interactive_svg: String,
    pub object_bounds: HashMap<String, BBox>,
    pub qc: VectorQcReport,
}

#[derive(Clone, Debug, Deserialize)]
pub struct StartVectorGenerationRequest {
    pub prompt: String,
    pub provider: String,
    pub model: String,
    pub archetype: VectorArchetype,
    pub style_id: String,
    pub width: f64,
    pub height: f64,
    #[serde(default = "default_true")]
    pub vision_refine: bool,
    #[serde(default)]
    pub project_id: Option<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Deserialize)]
pub struct StartSelectiveEditRequest {
    pub instruction: String,
    pub provider: String,
    pub model: String,
    pub scene: SceneIrDocument,
    #[serde(default)]
    pub target_id: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct VectorJobProgressPayload {
    pub stage: String,
    pub percent: u8,
}

#[derive(Clone, Debug, Serialize)]
pub struct VectorJobDonePayload {
    pub ok: bool,
    pub cancelled: bool,
    pub error: Option<String>,
    pub project_id: Option<String>,
    pub prompt: Option<String>,
    pub compiled: Option<CompiledScenePayload>,
    pub recent_projects: Vec<SavedVectorProjectMeta>,
}

pub fn build_compiled_payload(mut scene: SceneIrDocument) -> CompiledScenePayload {
    scene.sanitize();
    let compiled = compile_scene(&scene);
    let interactive_svg = render_svg(&compiled, SvgRenderOptions::INTERACTIVE);
    let qc = evaluate_vector_qc(&scene, &compiled);
    CompiledScenePayload {
        scene,
        interactive_svg,
        object_bounds: compiled.object_bounds,
        qc,
    }
}

fn all_styles<R: Runtime>(app: &AppHandle<R>) -> Vec<VectorStylePreset> {
    let mut list = builtin_styles();
    if let Ok(custom) = load_custom_styles(app) {
        list.extend(custom);
    }
    list
}

#[tauri::command]
pub fn get_vector_studio_bootstrap<R: Runtime>(
    app: AppHandle<R>,
) -> Result<VectorStudioBootstrap, String> {
    let styles = all_styles(&app);
    let archetypes = archetype_blueprints();
    let models = builtin_model_presets();
    let key_statuses = vec![
        get_key_status(AiProviderKind::Gemini),
        get_key_status(AiProviderKind::OpenRouter),
    ];
    let preferences = load_ai_preferences(&app);
    let recent_projects = list_saved_projects(&app).unwrap_or_default();
    let starter_templates = starter_template_catalog();

    Ok(VectorStudioBootstrap {
        styles,
        archetypes,
        models,
        key_statuses,
        preferences,
        starter_templates,
        recent_projects,
    })
}

#[tauri::command]
pub fn save_vector_studio_api_key(
    provider: String,
    api_key: String,
) -> Result<ProviderKeyStatus, String> {
    let kind = AiProviderKind::from_str_lossy(&provider);
    save_api_key(kind, &api_key)
}

#[tauri::command]
pub fn clear_vector_studio_api_key(provider: String) -> Result<ProviderKeyStatus, String> {
    let kind = AiProviderKind::from_str_lossy(&provider);
    clear_api_key(kind)
}

#[tauri::command]
pub fn refresh_vector_studio_models(provider: String) -> Result<Vec<AiModelPreset>, String> {
    let kind = AiProviderKind::from_str_lossy(&provider);
    fetch_live_models_for_provider(kind)
}

#[tauri::command]
pub fn save_vector_studio_preferences<R: Runtime>(
    app: AppHandle<R>,
    preferences: AiWorkspacePreferences,
) -> Result<(), String> {
    save_ai_preferences(&app, &preferences)
}

#[tauri::command]
pub fn save_vector_studio_custom_style<R: Runtime>(
    app: AppHandle<R>,
    preset: VectorStylePreset,
) -> Result<Vec<VectorStylePreset>, String> {
    let _ = save_custom_style(&app, preset)?;
    Ok(all_styles(&app))
}

#[tauri::command]
pub fn compile_vector_scene_ir(scene: SceneIrDocument) -> Result<CompiledScenePayload, String> {
    Ok(build_compiled_payload(scene))
}

#[tauri::command]
pub fn load_vector_starter_template(template_id: String) -> Result<CompiledScenePayload, String> {
    let scene = build_starter_template_scene(&template_id)?;
    Ok(build_compiled_payload(scene))
}

#[tauri::command]
pub fn save_vector_studio_project<R: Runtime>(
    app: AppHandle<R>,
    project_id: Option<String>,
    prompt: String,
    provider: String,
    model: String,
    scene: SceneIrDocument,
) -> Result<SavedVectorProject, String> {
    save_project_to_disk(&app, project_id, &prompt, &provider, &model, scene)
}

#[tauri::command]
pub fn open_vector_studio_project<R: Runtime>(
    app: AppHandle<R>,
    project_id: String,
) -> Result<(SavedVectorProject, CompiledScenePayload), String> {
    let saved = load_saved_project(&app, &project_id)?;
    let compiled = build_compiled_payload(saved.scene.clone());
    Ok((saved, compiled))
}

#[tauri::command]
pub fn delete_vector_studio_project<R: Runtime>(
    app: AppHandle<R>,
    project_id: String,
) -> Result<Vec<SavedVectorProjectMeta>, String> {
    delete_saved_project(&app, &project_id)?;
    list_saved_projects(&app)
}

#[tauri::command]
pub fn start_vector_studio_generation<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, VectorStudioState>,
    request: StartVectorGenerationRequest,
) -> Result<(), String> {
    if request.prompt.trim().is_empty() {
        return Err("Please enter a design prompt before generating.".to_string());
    }
    let provider = AiProviderKind::from_str_lossy(&request.provider);
    let api_key = read_api_key(provider).ok_or_else(|| {
        format!(
            "No {} API key configured. Open AI Settings in Vector Studio to paste your key.",
            if provider == AiProviderKind::OpenRouter {
                "OpenRouter"
            } else {
                "Google Gemini"
            }
        )
    })?;

    if state
        .running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("A Vector Studio generation is already running.".to_string());
    }
    state.cancel_requested.store(false, Ordering::SeqCst);

    let styles = all_styles(&app);
    let style = styles
        .iter()
        .find(|s| s.id == request.style_id)
        .cloned()
        .unwrap_or_else(|| styles[0].clone());

    let running = Arc::clone(&state.running);
    let cancel_flag = Arc::clone(&state.cancel_requested);
    let app_clone = app.clone();

    std::thread::spawn(move || {
        let emit_progress = |stage: &str, percent: u8| {
            let _ = app_clone.emit(
                VECTOR_STUDIO_PROGRESS_EVENT,
                VectorJobProgressPayload {
                    stage: stage.to_string(),
                    percent,
                },
            );
        };

        emit_progress("Connecting to AI Vector Architect...", 6);

        let ctx = GenerationContext {
            provider,
            model: &request.model,
            api_key: &api_key,
            prompt: &request.prompt,
            archetype: request.archetype,
            style: &style,
            width: request.width.clamp(256.0, 4096.0),
            height: request.height.clamp(256.0, 4096.0),
            vision_refine: request.vision_refine,
            cancel_flag: &cancel_flag,
        };

        let outcome = generate_vector_scene(&ctx, |stage, pct| emit_progress(stage, pct));
        running.store(false, Ordering::SeqCst);

        match outcome {
            Ok((scene, _qc)) => {
                let saved = save_project_to_disk(
                    &app_clone,
                    request.project_id.clone(),
                    &request.prompt,
                    provider.as_str(),
                    &request.model,
                    scene.clone(),
                )
                .ok();
                let compiled = build_compiled_payload(scene);
                let recent_projects = list_saved_projects(&app_clone).unwrap_or_default();
                let _ = app_clone.emit(
                    VECTOR_STUDIO_DONE_EVENT,
                    VectorJobDonePayload {
                        ok: true,
                        cancelled: false,
                        error: None,
                        project_id: saved.map(|s| s.meta.id),
                        prompt: Some(request.prompt),
                        compiled: Some(compiled),
                        recent_projects,
                    },
                );
            }
            Err(err) => {
                let cancelled = cancel_flag.load(Ordering::Relaxed)
                    || err.to_ascii_lowercase().contains("cancelled");
                let recent_projects = list_saved_projects(&app_clone).unwrap_or_default();
                let _ = app_clone.emit(
                    VECTOR_STUDIO_DONE_EVENT,
                    VectorJobDonePayload {
                        ok: false,
                        cancelled,
                        error: Some(err),
                        project_id: request.project_id,
                        prompt: Some(request.prompt),
                        compiled: None,
                        recent_projects,
                    },
                );
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub fn start_vector_studio_selective_edit<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, VectorStudioState>,
    request: StartSelectiveEditRequest,
) -> Result<(), String> {
    if request.instruction.trim().is_empty() {
        return Err("Please enter an edit instruction.".to_string());
    }
    let provider = AiProviderKind::from_str_lossy(&request.provider);
    let api_key = read_api_key(provider).ok_or_else(|| {
        format!(
            "No {} API key configured. Open AI Settings to paste your key.",
            if provider == AiProviderKind::OpenRouter {
                "OpenRouter"
            } else {
                "Google Gemini"
            }
        )
    })?;

    if state
        .running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("Another AI operation is currently running.".to_string());
    }
    state.cancel_requested.store(false, Ordering::SeqCst);

    let styles = all_styles(&app);
    let style = styles
        .iter()
        .find(|s| s.id == request.scene.document.style_id)
        .cloned()
        .unwrap_or_else(|| styles[0].clone());

    let running = Arc::clone(&state.running);
    let app_clone = app.clone();

    std::thread::spawn(move || {
        let _ = app_clone.emit(
            VECTOR_STUDIO_PROGRESS_EVENT,
            VectorJobProgressPayload {
                stage: "Applying targeted vector modification...".to_string(),
                percent: 38,
            },
        );

        let result = refine_existing_scene(
            provider,
            &request.model,
            &api_key,
            &request.scene,
            &style,
            request.target_id.as_deref(),
            &request.instruction,
        );
        running.store(false, Ordering::SeqCst);

        match result {
            Ok((updated_scene, _qc)) => {
                let saved = save_project_to_disk(
                    &app_clone,
                    request.project_id.clone(),
                    &request.instruction,
                    provider.as_str(),
                    &request.model,
                    updated_scene.clone(),
                )
                .ok();
                let compiled = build_compiled_payload(updated_scene);
                let recent_projects = list_saved_projects(&app_clone).unwrap_or_default();
                let _ = app_clone.emit(
                    VECTOR_STUDIO_DONE_EVENT,
                    VectorJobDonePayload {
                        ok: true,
                        cancelled: false,
                        error: None,
                        project_id: saved.map(|s| s.meta.id),
                        prompt: None,
                        compiled: Some(compiled),
                        recent_projects,
                    },
                );
            }
            Err(err) => {
                let recent_projects = list_saved_projects(&app_clone).unwrap_or_default();
                let _ = app_clone.emit(
                    VECTOR_STUDIO_DONE_EVENT,
                    VectorJobDonePayload {
                        ok: false,
                        cancelled: false,
                        error: Some(err),
                        project_id: request.project_id,
                        prompt: None,
                        compiled: None,
                        recent_projects,
                    },
                );
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub fn cancel_vector_studio_job(state: State<'_, VectorStudioState>) -> Result<(), String> {
    state.cancel_requested.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub fn export_vector_studio_document(request: ExportRequest) -> Result<ExportResult, String> {
    let (bytes, details) =
        export_scene_bytes(&request.scene, request.format, request.eps_profile)?;
    let out_path = match request
        .output_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(explicit) => PathBuf::from(explicit),
        None => {
            let stem = sanitize_filename(&request.scene.document.title);
            pick_save_export_path(&stem, request.format)
                .ok_or_else(|| "EXPORT_CANCELLED".to_string())?
        }
    };
    write_export_atomic(&out_path, &bytes)?;
    Ok(ExportResult {
        format: request.format,
        output_path: out_path.to_string_lossy().to_string(),
        bytes_written: bytes.len(),
        details,
    })
}

fn starter_template_catalog() -> Vec<StarterTemplateInfo> {
    vec![
        StarterTemplateInfo {
            id: "kitsune-mascot".to_string(),
            name: "Cyber Fox Mascot".to_string(),
            archetype: "mascot".to_string(),
            description: "Symmetrical mascot with Draw-Inside cel shading, mirror_x ears/eyes, and bold sticker linework.".to_string(),
        },
        StarterTemplateInfo {
            id: "apex-emblem".to_string(),
            name: "Apex Peak Emblem".to_string(),
            archetype: "logo".to_string(),
            description: "Negative-space mountain & sunburst brand mark built with Pathfinder boolean subtract.".to_string(),
        },
        StarterTemplateInfo {
            id: "citrus-pattern".to_string(),
            name: "Seamless Botanical Tile".to_string(),
            archetype: "pattern".to_string(),
            description: "Mathematically seamless repeating surface pattern with automatic 9-tile border wrapping.".to_string(),
        },
        StarterTemplateInfo {
            id: "shield-icon".to_string(),
            name: "Security Vault Duotone".to_string(),
            archetype: "icon".to_string(),
            description: "Grid-aligned monoline & duotone fintech shield icon with uniform round-cap strokes.".to_string(),
        },
    ]
}

pub fn build_starter_template_scene(template_id: &str) -> Result<SceneIrDocument, String> {
    let raw = match template_id.trim() {
        "apex-emblem" => APEX_EMBLEM_JSON,
        "citrus-pattern" => CITRUS_PATTERN_JSON,
        "shield-icon" => SHIELD_ICON_JSON,
        _ => KITSUNE_MASCOT_JSON,
    };
    let mut doc: SceneIrDocument =
        serde_json::from_str(raw).map_err(|e| format!("Template parse error: {e}"))?;
    doc.sanitize();
    Ok(doc)
}

const KITSUNE_MASCOT_JSON: &str = r##"{
  "document": {
    "title": "Cyber Kitsune Mascot",
    "width": 1024,
    "height": 1024,
    "unit": "px",
    "background": "transparent",
    "archetype": "mascot",
    "style_id": "bold-mascot",
    "palette": ["#0F172A", "#F97316", "#FB923C", "#FDE68A", "#38BDF8", "#FFFFFF"],
    "design_plan": "Symmetrical fox mascot built with mirror_x=512 ears/eyes/cheeks and Draw-Inside clipped head shading."
  },
  "defs": {
    "gradients": [
      {
        "id": "grad_badge",
        "kind": "linear",
        "angle_deg": 135,
        "stops": [
          { "offset": 0.0, "color": "#1E293B", "opacity": 1.0 },
          { "offset": 1.0, "color": "#0F172A", "opacity": 1.0 }
        ]
      }
    ]
  },
  "layers": [
    {
      "id": "layer_aura",
      "name": "Backdrop Emblem",
      "role": "background",
      "visible": true,
      "locked": false,
      "opacity": 1.0,
      "objects": [
        {
          "id": "aura_outer",
          "name": "Badge Circle",
          "type": "circle",
          "cx": 512,
          "cy": 540,
          "r": 370,
          "fill": "url(#grad_badge)",
          "stroke": { "color": "#F97316", "width": 14, "cap": "round", "join": "round" }
        },
        {
          "id": "aura_ring",
          "name": "Inner Tech Ring",
          "type": "circle",
          "cx": 512,
          "cy": 540,
          "r": 332,
          "fill": "none",
          "stroke": { "color": "#38BDF8", "width": 5, "cap": "round", "join": "round", "dash": [26, 18] }
        }
      ]
    },
    {
      "id": "layer_ears",
      "name": "Fox Ears",
      "role": "anatomy",
      "visible": true,
      "locked": false,
      "opacity": 1.0,
      "objects": [
        {
          "id": "ears_outer",
          "name": "Outer Ears (Mirrored)",
          "type": "smooth_spline",
          "closed": true,
          "tension": 0.45,
          "points": [
            { "x": 235, "y": 155, "sharp": true },
            { "x": 425, "y": 285, "sharp": false },
            { "x": 270, "y": 430, "sharp": false }
          ],
          "fill": "#F97316",
          "stroke": { "color": "#0F172A", "width": 16, "cap": "round", "join": "round" },
          "modifiers": { "mirror_x": 512 }
        },
        {
          "id": "ears_inner",
          "name": "Inner Ear Tuft (Mirrored)",
          "type": "polygon",
          "corner_radius": 16,
          "points": [
            { "x": 268, "y": 215 },
            { "x": 382, "y": 308 },
            { "x": 292, "y": 388 }
          ],
          "fill": "#FDE68A",
          "modifiers": { "mirror_x": 512 }
        }
      ]
    },
    {
      "id": "layer_head",
      "name": "Head & Clipped Shading",
      "role": "main",
      "visible": true,
      "locked": false,
      "opacity": 1.0,
      "objects": [
        {
          "id": "head_clipped_group",
          "name": "Head Silhouette (Draw-Inside)",
          "type": "group",
          "clip_to_first": true,
          "children": [
            {
              "id": "head_base",
              "name": "Head Base",
              "type": "smooth_spline",
              "closed": true,
              "tension": 0.5,
              "points": [
                { "x": 512, "y": 255, "sharp": false },
                { "x": 748, "y": 410, "sharp": false },
                { "x": 790, "y": 575, "sharp": true },
                { "x": 512, "y": 790, "sharp": true },
                { "x": 234, "y": 575, "sharp": true },
                { "x": 276, "y": 410, "sharp": false }
              ],
              "fill": "#F97316",
              "stroke": { "color": "#0F172A", "width": 16, "cap": "round", "join": "round" }
            },
            {
              "id": "cheek_cream_left",
              "name": "Cream Fur Cheeks",
              "type": "smooth_spline",
              "closed": true,
              "tension": 0.45,
              "points": [
                { "x": 512, "y": 575, "sharp": true },
                { "x": 395, "y": 530, "sharp": false },
                { "x": 220, "y": 575, "sharp": false },
                { "x": 512, "y": 815, "sharp": true }
              ],
              "fill": "#FFFBEB",
              "modifiers": { "mirror_x": 512 }
            },
            {
              "id": "crown_shadow",
              "name": "Forehead Tonal Shadow",
              "type": "ellipse",
              "cx": 512,
              "cy": 265,
              "rx": 210,
              "ry": 95,
              "fill": "#EA580C"
            }
          ]
        }
      ]
    },
    {
      "id": "layer_face",
      "name": "Cyber Visor & Facial Details",
      "role": "details",
      "visible": true,
      "locked": false,
      "opacity": 1.0,
      "objects": [
        {
          "id": "cyber_eyes",
          "name": "Glowing Eyes (Mirrored)",
          "type": "polygon",
          "corner_radius": 10,
          "points": [
            { "x": 355, "y": 475 },
            { "x": 452, "y": 502 },
            { "x": 428, "y": 546 },
            { "x": 342, "y": 518 }
          ],
          "fill": "#38BDF8",
          "stroke": { "color": "#0F172A", "width": 10, "cap": "round", "join": "round" },
          "modifiers": { "mirror_x": 512 }
        },
        {
          "id": "eye_spark",
          "name": "Specular Eye Glint",
          "type": "circle",
          "cx": 378,
          "cy": 498,
          "r": 10,
          "fill": "#FFFFFF",
          "modifiers": { "mirror_x": 512 }
        },
        {
          "id": "fox_nose",
          "name": "Nose",
          "type": "polygon",
          "corner_radius": 12,
          "points": [
            { "x": 474, "y": 625 },
            { "x": 550, "y": 625 },
            { "x": 512, "y": 672 }
          ],
          "fill": "#0F172A"
        },
        {
          "id": "forehead_gem",
          "name": "Forehead Crest Star",
          "type": "star",
          "cx": 512,
          "cy": 372,
          "outer_r": 42,
          "inner_r": 18,
          "points": 4,
          "rotation_deg": 0,
          "fill": "#FDE68A",
          "stroke": { "color": "#0F172A", "width": 8, "cap": "round", "join": "round" }
        }
      ]
    }
  ]
}"##;

const APEX_EMBLEM_JSON: &str = r##"{
  "document": {
    "title": "Apex Peak Geometric Emblem",
    "width": 1024,
    "height": 1024,
    "unit": "px",
    "background": "transparent",
    "archetype": "logo",
    "style_id": "minimal-emblem",
    "palette": ["#09090B", "#EA580C", "#FDBA74"],
    "design_plan": "Negative-space geometric emblem combining radial sunburst rays and boolean-subtracted mountain peak."
  },
  "defs": { "gradients": [] },
  "layers": [
    {
      "id": "layer_frame",
      "name": "Emblem Ring",
      "role": "frame",
      "visible": true,
      "locked": false,
      "opacity": 1.0,
      "objects": [
        {
          "id": "outer_badge_ring",
          "name": "Hollow Emblem Ring",
          "type": "boolean",
          "op": "subtract",
          "fill": "#09090B",
          "operands": [
            { "id": "ring_out", "type": "circle", "cx": 512, "cy": 512, "r": 380, "fill": "#09090B" },
            { "id": "ring_in", "type": "circle", "cx": 512, "cy": 512, "r": 334, "fill": "#09090B" }
          ]
        }
      ]
    },
    {
      "id": "layer_mark",
      "name": "Core Mountain Symbol",
      "role": "main",
      "visible": true,
      "locked": false,
      "opacity": 1.0,
      "objects": [
        {
          "id": "sun_disc",
          "name": "Rising Sun Crescent",
          "type": "boolean",
          "op": "subtract",
          "fill": "#EA580C",
          "operands": [
            { "id": "sun_a", "type": "circle", "cx": 512, "cy": 420, "r": 150, "fill": "#EA580C" },
            { "id": "sun_cut", "type": "polygon", "points": [{"x": 220, "y": 690}, {"x": 512, "y": 330}, {"x": 804, "y": 690}], "corner_radius": 8, "fill": "#000000" }
          ]
        },
        {
          "id": "mountain_cutout",
          "name": "Twin Peak Negative Space",
          "type": "boolean",
          "op": "subtract",
          "fill": "#09090B",
          "operands": [
            {
              "id": "mtn_main",
              "type": "polygon",
              "corner_radius": 14,
              "points": [
                { "x": 236, "y": 685 },
                { "x": 465, "y": 365 },
                { "x": 565, "y": 495 },
                { "x": 642, "y": 405 },
                { "x": 788, "y": 685 }
              ],
              "fill": "#09090B"
            },
            {
              "id": "mtn_trail",
              "type": "polygon",
              "corner_radius": 4,
              "points": [
                { "x": 445, "y": 695 },
                { "x": 488, "y": 515 },
                { "x": 532, "y": 695 }
              ],
              "fill": "#09090B"
            }
          ]
        }
      ]
    }
  ]
}"##;

const CITRUS_PATTERN_JSON: &str = r##"{
  "document": {
    "title": "Seamless Botanical Tile",
    "width": 1000,
    "height": 1000,
    "unit": "px",
    "background": "#FFFBEB",
    "archetype": "pattern",
    "style_id": "botanical-organic",
    "palette": ["#14532D", "#15803D", "#F97316", "#FDE68A", "#FFFBEB"],
    "design_plan": "Mathematical seamless tile with edge-crossing floral and citrus motifs wrapped across all 9 borders."
  },
  "defs": { "gradients": [] },
  "layers": [
    {
      "id": "layer_foliage",
      "name": "Botanical Leaves",
      "role": "motifs",
      "visible": true,
      "locked": false,
      "opacity": 1.0,
      "objects": [
        {
          "id": "corner_leaf_cluster",
          "name": "Edge-Wrapped Corner Rosette",
          "type": "smooth_spline",
          "closed": true,
          "tension": 0.45,
          "points": [
            { "x": 0, "y": -135, "sharp": true },
            { "x": 48, "y": -55, "sharp": false },
            { "x": 0, "y": 0, "sharp": true },
            { "x": -48, "y": -55, "sharp": false }
          ],
          "fill": "#15803D",
          "modifiers": {
            "radial_repeat": { "count": 6, "center_x": 0, "center_y": 0, "start_angle_deg": 15 }
          }
        },
        {
          "id": "center_rosette_leaves",
          "name": "Center Leaf Ring",
          "type": "smooth_spline",
          "closed": true,
          "tension": 0.45,
          "points": [
            { "x": 500, "y": 310, "sharp": true },
            { "x": 555, "y": 415, "sharp": false },
            { "x": 500, "y": 500, "sharp": true },
            { "x": 445, "y": 415, "sharp": false }
          ],
          "fill": "#14532D",
          "modifiers": {
            "radial_repeat": { "count": 8, "center_x": 500, "center_y": 500, "start_angle_deg": 0 }
          }
        },
        {
          "id": "edge_horizontal_leaf",
          "name": "Left-Right Seam Leaf",
          "type": "smooth_spline",
          "closed": true,
          "tension": 0.5,
          "points": [
            { "x": -95, "y": 500, "sharp": true },
            { "x": 0, "y": 445, "sharp": false },
            { "x": 95, "y": 500, "sharp": true },
            { "x": 0, "y": 555, "sharp": false }
          ],
          "fill": "#15803D"
        }
      ]
    },
    {
      "id": "layer_blooms",
      "name": "Citrus Blooms & Accents",
      "role": "accents",
      "visible": true,
      "locked": false,
      "opacity": 1.0,
      "objects": [
        {
          "id": "center_citrus",
          "name": "Center Citrus Sun",
          "type": "circle",
          "cx": 500,
          "cy": 500,
          "r": 88,
          "fill": "#F97316"
        },
        {
          "id": "center_citrus_core",
          "name": "Center Citrus Core",
          "type": "star",
          "cx": 500,
          "cy": 500,
          "outer_r": 52,
          "inner_r": 22,
          "points": 8,
          "rotation_deg": 22.5,
          "fill": "#FDE68A"
        },
        {
          "id": "top_edge_bloom",
          "name": "Top-Bottom Seam Bloom",
          "type": "circle",
          "cx": 500,
          "cy": 0,
          "r": 74,
          "fill": "#F97316"
        },
        {
          "id": "quadrant_sparkles",
          "name": "Quadrant Sparkle Stars",
          "type": "star",
          "cx": 250,
          "cy": 250,
          "outer_r": 42,
          "inner_r": 15,
          "points": 4,
          "rotation_deg": 0,
          "fill": "#F97316",
          "modifiers": {
            "grid_repeat": { "rows": 2, "cols": 2, "step_x": 500, "step_y": 500 }
          }
        }
      ]
    }
  ]
}"##;

const SHIELD_ICON_JSON: &str = r##"{
  "document": {
    "title": "Security Vault Duotone Icon",
    "width": 1024,
    "height": 1024,
    "unit": "px",
    "background": "transparent",
    "archetype": "icon",
    "style_id": "monoline-duotone",
    "palette": ["#1E293B", "#6366F1", "#C7D2FE", "#EEF2FF"],
    "design_plan": "Clean duotone fintech security icon with offset soft accent layer and uniform 28px round-cap linework."
  },
  "defs": { "gradients": [] },
  "layers": [
    {
      "id": "layer_duotone_fill",
      "name": "Duotone Accent Fill",
      "role": "fill",
      "visible": true,
      "locked": false,
      "opacity": 1.0,
      "objects": [
        {
          "id": "shield_soft_bg",
          "name": "Offset Shield Fill",
          "type": "smooth_spline",
          "closed": true,
          "tension": 0.45,
          "points": [
            { "x": 536, "y": 190, "sharp": true },
            { "x": 810, "y": 290, "sharp": true },
            { "x": 780, "y": 615, "sharp": false },
            { "x": 536, "y": 865, "sharp": true },
            { "x": 292, "y": 615, "sharp": false },
            { "x": 262, "y": 290, "sharp": true }
          ],
          "fill": "#C7D2FE"
        },
        {
          "id": "check_badge_fill",
          "name": "Inner Core Circle",
          "type": "circle",
          "cx": 512,
          "cy": 515,
          "r": 135,
          "fill": "#6366F1"
        }
      ]
    },
    {
      "id": "layer_linework",
      "name": "Uniform Monoline",
      "role": "linework",
      "visible": true,
      "locked": false,
      "opacity": 1.0,
      "objects": [
        {
          "id": "shield_outline",
          "name": "Shield Outline",
          "type": "smooth_spline",
          "closed": true,
          "tension": 0.45,
          "points": [
            { "x": 512, "y": 166, "sharp": true },
            { "x": 786, "y": 266, "sharp": true },
            { "x": 756, "y": 595, "sharp": false },
            { "x": 512, "y": 845, "sharp": true },
            { "x": 268, "y": 595, "sharp": false },
            { "x": 238, "y": 266, "sharp": true }
          ],
          "fill": "none",
          "stroke": { "color": "#1E293B", "width": 28, "cap": "round", "join": "round" }
        },
        {
          "id": "checkmark_path",
          "name": "Verification Checkmark",
          "type": "polyline",
          "points": [
            { "x": 448, "y": 518 },
            { "x": 496, "y": 566 },
            { "x": 584, "y": 468 }
          ],
          "fill": "none",
          "stroke": { "color": "#EEF2FF", "width": 28, "cap": "round", "join": "round" }
        }
      ]
    }
  ]
}"##;

#[cfg(test)]
mod tests {
    use super::ai_provider::parse_scene_ir_json;
    use super::engine::{compile_scene, render_svg, SvgRenderOptions};
    use super::exporter::{export_scene_bytes, render_scene_png_bytes, EpsProfile, ExportFormat};
    use super::qc::evaluate_vector_qc;
    use super::{
        APEX_EMBLEM_JSON, CITRUS_PATTERN_JSON, KITSUNE_MASCOT_JSON, SHIELD_ICON_JSON,
    };

    #[test]
    fn compiles_all_starter_templates_with_clean_qc() {
        for raw in [
            KITSUNE_MASCOT_JSON,
            APEX_EMBLEM_JSON,
            CITRUS_PATTERN_JSON,
            SHIELD_ICON_JSON,
        ] {
            let mut doc = parse_scene_ir_json(raw).expect("valid template JSON");
            doc.sanitize();
            let compiled = compile_scene(&doc);
            assert!(compiled.total_shapes >= 3, "must compile drawable shapes");
            assert!(compiled.total_nodes >= 12, "must compile Bezier nodes");

            let qc = evaluate_vector_qc(&doc, &compiled);
            assert!(qc.passed, "QC failed: {:?}", qc.issues);

            let master_svg = render_svg(&compiled, SvgRenderOptions::MASTER_EXPORT);
            assert!(master_svg.contains("inkscape:groupmode=\"layer\""));
            assert!(!master_svg.contains("data-vs-object-id"));

            let interactive_svg = render_svg(&compiled, SvgRenderOptions::INTERACTIVE);
            assert!(interactive_svg.contains("data-vs-object-id="));
        }
    }

    #[test]
    fn exports_svg_pdf_and_microstock_eps10_bytes() {
        let mut mascot = parse_scene_ir_json(KITSUNE_MASCOT_JSON).unwrap();
        mascot.sanitize();

        let (svg_bytes, _) =
            export_scene_bytes(&mascot, ExportFormat::Svg, EpsProfile::MicrostockStrict).unwrap();
        assert!(String::from_utf8_lossy(&svg_bytes).contains("<svg"));

        let (pdf_bytes, _) =
            export_scene_bytes(&mascot, ExportFormat::Pdf, EpsProfile::MicrostockStrict).unwrap();
        assert!(pdf_bytes.starts_with(b"%PDF-"));

        let (eps_bytes, details) =
            export_scene_bytes(&mascot, ExportFormat::Eps, EpsProfile::MicrostockStrict).unwrap();
        let eps_str = String::from_utf8_lossy(&eps_bytes);
        assert!(eps_str.starts_with("%!PS-Adobe"));
        assert!(details.contains("2100"), "must scale to >= 2100 pt: {details}");

        let compiled = compile_scene(&mascot);
        let png = render_scene_png_bytes(&compiled, 512.0).expect("CPU PNG snapshot");
        assert!(png.starts_with(&[0x89, b'P', b'N', b'G']));
    }

    #[test]
    fn seamless_pattern_wraps_edge_crossing_motifs_and_exports_eps() {
        let mut pat = parse_scene_ir_json(CITRUS_PATTERN_JSON).unwrap();
        pat.sanitize();
        let compiled = compile_scene(&pat);
        // Edge-crossing motifs at (0,0) and (500,0) expand into wrapped tile instances.
        assert!(compiled.total_shapes > 10);

        let (eps_bytes, _) =
            export_scene_bytes(&pat, ExportFormat::Eps, EpsProfile::MicrostockStrict).unwrap();
        assert!(eps_bytes.starts_with(b"%!PS-Adobe"));
    }

    #[test]
    fn parses_markdown_fenced_and_trailing_comma_ai_json() {
        let fenced = r##"Here is the Scene IR:
```json
{
  "document": { "title": "Test", "width": 512, "height": 512, },
  "layers": [
    {
      "id": "l1",
      "name": "Main",
      "objects": [
        { "id": "c1", "type": "circle", "cx": 256, "cy": 256, "r": 120, "fill": "#FF5500", },
      ],
    },
  ],
}
```"##;
        let mut parsed = parse_scene_ir_json(fenced).expect("must repair fences & trailing commas");
        parsed.sanitize();
        assert_eq!(parsed.layers.len(), 1);
        assert_eq!(parsed.layers[0].objects.len(), 1);
    }

    #[test]
    fn extracts_openrouter_affordable_tokens_and_gemini_recommended_model() {
        let or_err = "This request requires more credits, or fewer max_tokens. You requested up to 65536 tokens, but can only afford 3888. To increase, visit https://openrouter.ai";
        assert_eq!(
            super::ai_provider::parse_openrouter_affordable_tokens(or_err),
            Some(3888)
        );

        let gem_err = "This model models/gemini-2.5-pro is no longer available to new users. Please update your code to use models/gemini-3.1-pro-preview for the latest features and improvements.";
        assert_eq!(
            super::ai_provider::extract_gemini_recommended_model(gem_err).as_deref(),
            Some("gemini-3.1-pro-preview")
        );
    }
}
