//! Local Project Persistence, Autosave & Custom Style Storage (`AppLocalData/vector-studio`).

use std::fs;
use std::path::PathBuf;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use tauri::{path::BaseDirectory, AppHandle, Manager, Runtime};

use super::engine::{compile_scene, render_svg, SvgRenderOptions};
use super::exporter::render_scene_png_data_url;
use super::scene_ir::SceneIrDocument;
use super::style_library::VectorStylePreset;

const MAX_HISTORY_PROJECTS: usize = 40;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SavedVectorProjectMeta {
    pub id: String,
    pub title: String,
    pub prompt: String,
    pub archetype: String,
    pub style_id: String,
    pub provider: String,
    pub model: String,
    pub updated_at: String,
    pub shape_count: usize,
    pub thumbnail_data_url: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SavedVectorProject {
    pub meta: SavedVectorProjectMeta,
    pub scene: SceneIrDocument,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct AiWorkspacePreferences {
    #[serde(default = "default_provider")]
    pub active_provider: String,
    #[serde(default = "default_gemini_model")]
    pub gemini_model: String,
    #[serde(default = "default_openrouter_model")]
    pub openrouter_model: String,
    #[serde(default = "default_true")]
    pub auto_vision_refine: bool,
}

fn default_provider() -> String {
    "gemini".to_string()
}

fn default_gemini_model() -> String {
    "gemini-3.1-pro-preview".to_string()
}

fn default_openrouter_model() -> String {
    "deepseek/deepseek-v4.1-flash".to_string()
}

fn default_true() -> bool {
    true
}

fn studio_root<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .resolve("vector-studio", BaseDirectory::AppLocalData)
        .map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn projects_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = studio_root(app)?.join("projects");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

pub fn save_project_to_disk<R: Runtime>(
    app: &AppHandle<R>,
    project_id: Option<String>,
    prompt: &str,
    provider: &str,
    model: &str,
    mut scene: SceneIrDocument,
) -> Result<SavedVectorProject, String> {
    scene.sanitize();
    let compiled = compile_scene(&scene);
    let id = project_id
        .filter(|s| !s.trim().is_empty())
        .map(|s| sanitize_id(&s))
        .unwrap_or_else(|| format!("vs_{}", uuid::Uuid::new_v4().simple()));

    let thumb = render_scene_png_data_url(&compiled, 280.0);
    let meta = SavedVectorProjectMeta {
        id: id.clone(),
        title: scene.document.title.clone(),
        prompt: prompt.trim().to_string(),
        archetype: scene.document.archetype.as_str().to_string(),
        style_id: scene.document.style_id.clone(),
        provider: provider.to_string(),
        model: model.to_string(),
        updated_at: Utc::now().to_rfc3339(),
        shape_count: compiled.total_shapes,
        thumbnail_data_url: thumb,
    };

    let record = SavedVectorProject {
        meta,
        scene: scene.clone(),
    };

    let dir = projects_dir(app)?;
    let json_path = dir.join(format!("{id}.ovstudio.json"));
    let svg_path = dir.join(format!("{id}.master.svg"));

    let json_bytes = serde_json::to_vec_pretty(&record).map_err(|e| e.to_string())?;
    fs::write(&json_path, json_bytes).map_err(|e| e.to_string())?;

    let master_svg = render_svg(&compiled, SvgRenderOptions::MASTER_EXPORT);
    let _ = fs::write(&svg_path, master_svg.as_bytes());

    prune_old_projects(&dir);
    Ok(record)
}

pub fn list_saved_projects<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<Vec<SavedVectorProjectMeta>, String> {
    let dir = projects_dir(app)?;
    let mut metas = Vec::new();
    let entries = fs::read_dir(&dir).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path
            .file_name()
            .and_then(|s| s.to_str())
            .map(|n| n.ends_with(".ovstudio.json"))
            .unwrap_or(false)
        {
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(proj) = serde_json::from_str::<SavedVectorProject>(&raw) {
                    metas.push(proj.meta);
                }
            }
        }
    }
    metas.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(metas)
}

pub fn load_saved_project<R: Runtime>(
    app: &AppHandle<R>,
    project_id: &str,
) -> Result<SavedVectorProject, String> {
    let id = sanitize_id(project_id);
    let path = projects_dir(app)?.join(format!("{id}.ovstudio.json"));
    let raw = fs::read_to_string(&path).map_err(|_| "Saved project not found.".to_string())?;
    serde_json::from_str(&raw).map_err(|e| format!("Corrupted project file: {e}"))
}

pub fn delete_saved_project<R: Runtime>(app: &AppHandle<R>, project_id: &str) -> Result<(), String> {
    let id = sanitize_id(project_id);
    let dir = projects_dir(app)?;
    let _ = fs::remove_file(dir.join(format!("{id}.ovstudio.json")));
    let _ = fs::remove_file(dir.join(format!("{id}.master.svg")));
    Ok(())
}

fn prune_old_projects(dir: &PathBuf) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut items: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if p.file_name()
            .and_then(|s| s.to_str())
            .map(|n| n.ends_with(".ovstudio.json"))
            .unwrap_or(false)
        {
            if let Ok(raw) = fs::read_to_string(&p) {
                if let Ok(proj) = serde_json::from_str::<SavedVectorProject>(&raw) {
                    items.push((proj.meta.updated_at, p));
                }
            }
        }
    }
    items.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, old_json) in items.into_iter().skip(MAX_HISTORY_PROJECTS) {
        if let Some(stem) = old_json
            .file_name()
            .and_then(|s| s.to_str())
            .and_then(|s| s.strip_suffix(".ovstudio.json"))
        {
            let _ = fs::remove_file(dir.join(format!("{stem}.master.svg")));
        }
        let _ = fs::remove_file(old_json);
    }
}

pub fn load_custom_styles<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<Vec<VectorStylePreset>, String> {
    let path = studio_root(app)?.join("custom-styles.json");
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    serde_json::from_str(&raw).map_err(|e| e.to_string())
}

pub fn save_custom_style<R: Runtime>(
    app: &AppHandle<R>,
    mut preset: VectorStylePreset,
) -> Result<Vec<VectorStylePreset>, String> {
    preset.is_custom = true;
    if preset.id.trim().is_empty() {
        preset.id = format!("custom_{}", uuid::Uuid::new_v4().simple());
    }
    let mut existing = load_custom_styles(app).unwrap_or_default();
    existing.retain(|s| s.id != preset.id);
    existing.push(preset);
    let path = studio_root(app)?.join("custom-styles.json");
    fs::write(&path, serde_json::to_vec_pretty(&existing).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    Ok(existing)
}

pub fn load_ai_preferences<R: Runtime>(app: &AppHandle<R>) -> AiWorkspacePreferences {
    let Ok(root) = studio_root(app) else {
        return AiWorkspacePreferences::default();
    };
    let path = root.join("preferences.json");
    let mut prefs: AiWorkspacePreferences = fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    // Migrate deprecated 2025 model IDs saved in preferences automatically
    if prefs.gemini_model == "gemini-2.5-pro" || prefs.gemini_model.trim().is_empty() {
        prefs.gemini_model = default_gemini_model();
    }
    if prefs.openrouter_model == "google/gemini-2.5-pro"
        || prefs.openrouter_model == "anthropic/claude-sonnet-4"
        || prefs.openrouter_model == "openai/gpt-4.1"
        || prefs.openrouter_model == "deepseek/deepseek-chat-v3-0324"
        || prefs.openrouter_model.trim().is_empty()
    {
        prefs.openrouter_model = default_openrouter_model();
    }
    prefs
}

pub fn save_ai_preferences<R: Runtime>(
    app: &AppHandle<R>,
    prefs: &AiWorkspacePreferences,
) -> Result<(), String> {
    let path = studio_root(app)?.join("preferences.json");
    fs::write(&path, serde_json::to_vec_pretty(prefs).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

fn sanitize_id(raw: &str) -> String {
    raw.trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(64)
        .collect()
}
