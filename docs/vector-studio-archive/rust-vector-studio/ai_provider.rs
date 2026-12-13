//! Multi-Provider AI Adapter (Google Gemini API + OpenRouter API) with Secure Keyring
//! Storage, Constructive Design Planning, Vision Self-Correction Loop, and Selective
//! Layer/Object Regeneration.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use base64::Engine as _;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::engine::compile_scene;
use super::exporter::render_scene_png_bytes;
use super::qc::{evaluate_vector_qc, VectorQcReport};
use super::scene_ir::{SceneIrDocument, VectorArchetype};
use super::style_library::{find_archetype_blueprint, VectorStylePreset};

const KEYRING_SERVICE: &str = "StockStudioPro.VectorStudio";
const GEMINI_KEY_ACCOUNT: &str = "gemini_api_key";
const OPENROUTER_KEY_ACCOUNT: &str = "openrouter_api_key";

static SESSION_KEY_FALLBACK: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn session_fallback() -> &'static Mutex<HashMap<String, String>> {
    SESSION_KEY_FALLBACK.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AiProviderKind {
    Gemini,
    OpenRouter,
}

impl AiProviderKind {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "openrouter" | "open-router" => Self::OpenRouter,
            _ => Self::Gemini,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Gemini => "gemini",
            Self::OpenRouter => "openrouter",
        }
    }

    fn keyring_account(self) -> &'static str {
        match self {
            Self::Gemini => GEMINI_KEY_ACCOUNT,
            Self::OpenRouter => OPENROUTER_KEY_ACCOUNT,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct ProviderKeyStatus {
    pub provider: String,
    pub configured: bool,
    pub masked_hint: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct AiModelPreset {
    pub provider: String,
    pub id: String,
    pub label: String,
    pub supports_vision: bool,
    pub badge: String,
}

pub fn builtin_model_presets() -> Vec<AiModelPreset> {
    vec![
        AiModelPreset {
            provider: "gemini".to_string(),
            id: "gemini-3.1-pro-preview".to_string(),
            label: "Gemini 3.1 Pro Preview (Best Constructive Geometry)".to_string(),
            supports_vision: true,
            badge: "PRO".to_string(),
        },
        AiModelPreset {
            provider: "gemini".to_string(),
            id: "gemini-3-flash-preview".to_string(),
            label: "Gemini 3 Flash Preview (Fast Next-Gen)".to_string(),
            supports_vision: true,
            badge: "FAST".to_string(),
        },
        AiModelPreset {
            provider: "gemini".to_string(),
            id: "gemini-2.5-flash".to_string(),
            label: "Gemini 2.5 Flash (Compatible)".to_string(),
            supports_vision: true,
            badge: "STABLE".to_string(),
        },
        AiModelPreset {
            provider: "openrouter".to_string(),
            id: "deepseek/deepseek-v4.1-flash".to_string(),
            label: "DeepSeek: V4.1 Flash (Ultra Low Credit Usage)".to_string(),
            supports_vision: false,
            badge: "VALUE".to_string(),
        },
        AiModelPreset {
            provider: "openrouter".to_string(),
            id: "google/gemini-3.8-flash".to_string(),
            label: "Google: Gemini 3.8 Flash (Fast & Multimodal)".to_string(),
            supports_vision: true,
            badge: "FAST".to_string(),
        },
        AiModelPreset {
            provider: "openrouter".to_string(),
            id: "anthropic/claude-sonnet-5.5".to_string(),
            label: "Anthropic: Claude Sonnet 5.5 (Precision Vector)".to_string(),
            supports_vision: true,
            badge: "TOP".to_string(),
        },
        AiModelPreset {
            provider: "openrouter".to_string(),
            id: "openai/gpt-5.6-luna".to_string(),
            label: "OpenAI: GPT-5.6 Luna (Structured Design)".to_string(),
            supports_vision: true,
            badge: "PRO".to_string(),
        },
        AiModelPreset {
            provider: "openrouter".to_string(),
            id: "google/gemini-2.5-flash".to_string(),
            label: "Google: Gemini 2.5 Flash (Low Cost)".to_string(),
            supports_vision: true,
            badge: "LITE".to_string(),
        },
    ]
}

/// Queries live available models from Google Gemini (`GET /v1beta/models`) or OpenRouter
/// (`GET /api/v1/models`) so newly released or account-specific models appear automatically.
pub fn fetch_live_models_for_provider(provider: AiProviderKind) -> Result<Vec<AiModelPreset>, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;

    match provider {
        AiProviderKind::Gemini => {
            let key = read_api_key(AiProviderKind::Gemini)
                .ok_or_else(|| "Save your Google Gemini API key first to load live models.".to_string())?;
            fetch_live_gemini_models(&client, &key)
        }
        AiProviderKind::OpenRouter => fetch_live_openrouter_models(&client),
    }
}

fn fetch_live_gemini_models(client: &Client, api_key: &str) -> Result<Vec<AiModelPreset>, String> {
    let resp = client
        .get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=100")
        .header("x-goog-api-key", api_key)
        .send()
        .map_err(|e| format!("Failed to fetch Gemini models: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().unwrap_or_default();
        return Err(format!(
            "Gemini models check failed ({status}): {}",
            extract_api_error_message(&body)
        ));
    }

    let val: Value = resp.json().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Some(models) = val["models"].as_array() {
        for m in models {
            let raw_name = m["name"].as_str().unwrap_or_default();
            let id = raw_name.strip_prefix("models/").unwrap_or(raw_name);
            let supports_gen = m["supportedGenerationMethods"]
                .as_array()
                .map(|arr| arr.iter().any(|x| x.as_str() == Some("generateContent")))
                .unwrap_or(false);
            let lower = id.to_ascii_lowercase();
            let excluded = lower.contains("embedding")
                || lower.contains("tts")
                || lower.contains("audio")
                || lower.contains("imagen")
                || lower.contains("veo")
                || lower.contains("aqa")
                || lower.contains("bisheng")
                || lower.contains("robotics")
                || lower.contains("computer-use");
            if !supports_gen || !lower.starts_with("gemini-") || excluded {
                continue;
            }
            let display = m["displayName"].as_str().unwrap_or(id);
            let badge = if lower.contains("pro") {
                "PRO"
            } else if lower.contains("lite") {
                "LITE"
            } else {
                "FAST"
            };
            out.push(AiModelPreset {
                provider: "gemini".to_string(),
                id: id.to_string(),
                label: format!("{display} ({id})"),
                supports_vision: true,
                badge: badge.to_string(),
            });
        }
    }
    // Sort newest Gemini versions (e.g. 3.x / 4.x) to the top
    out.sort_by(|a, b| b.id.cmp(&a.id));
    if out.is_empty() {
        Ok(builtin_model_presets()
            .into_iter()
            .filter(|m| m.provider == "gemini")
            .collect())
    } else {
        Ok(out)
    }
}

fn fetch_live_openrouter_models(client: &Client) -> Result<Vec<AiModelPreset>, String> {
    let resp = client
        .get("https://openrouter.ai/api/v1/models")
        .send()
        .map_err(|e| format!("Failed to fetch OpenRouter models: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("OpenRouter catalog returned {}", resp.status()));
    }
    let val: Value = resp.json().map_err(|e| e.to_string())?;
    let mut out = builtin_model_presets()
        .into_iter()
        .filter(|m| m.provider == "openrouter")
        .collect::<Vec<_>>();
    let mut seen: std::collections::HashSet<String> = out.iter().map(|m| m.id.clone()).collect();

    if let Some(arr) = val["data"].as_array() {
        for item in arr.iter().take(120) {
            let id = item["id"].as_str().unwrap_or_default();
            if id.is_empty() || id.ends_with(":batch") || seen.contains(id) {
                continue;
            }
            if !(id.starts_with("google/gemini")
                || id.starts_with("anthropic/claude")
                || id.starts_with("openai/gpt")
                || id.starts_with("deepseek/deepseek")
                || id.starts_with("qwen/qwen"))
            {
                continue;
            }
            let name = item["name"].as_str().unwrap_or(id);
            let supports_vision = item["architecture"]["input_modalities"]
                .as_array()
                .map(|m| m.iter().any(|v| v.as_str() == Some("image")))
                .unwrap_or(false);
            seen.insert(id.to_string());
            out.push(AiModelPreset {
                provider: "openrouter".to_string(),
                id: id.to_string(),
                label: name.to_string(),
                supports_vision,
                badge: if id.contains(":free") { "FREE" } else { "LIVE" }.to_string(),
            });
            if out.len() >= 35 {
                break;
            }
        }
    }
    Ok(out)
}

pub fn save_api_key(provider: AiProviderKind, raw_key: &str) -> Result<ProviderKeyStatus, String> {
    let trimmed = raw_key.trim();
    if trimmed.is_empty() {
        return clear_api_key(provider);
    }
    if trimmed.len() < 12 {
        return Err("API key appears too short. Please paste a valid API key.".to_string());
    }

    if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, provider.keyring_account()) {
        let _ = entry.set_password(trimmed);
    }
    if let Ok(mut map) = session_fallback().lock() {
        map.insert(provider.keyring_account().to_string(), trimmed.to_string());
    }

    Ok(ProviderKeyStatus {
        provider: provider.as_str().to_string(),
        configured: true,
        masked_hint: Some(mask_secret(trimmed)),
    })
}

pub fn clear_api_key(provider: AiProviderKind) -> Result<ProviderKeyStatus, String> {
    if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, provider.keyring_account()) {
        let _ = entry.delete_credential();
    }
    if let Ok(mut map) = session_fallback().lock() {
        map.remove(provider.keyring_account());
    }
    Ok(ProviderKeyStatus {
        provider: provider.as_str().to_string(),
        configured: false,
        masked_hint: None,
    })
}

pub fn read_api_key(provider: AiProviderKind) -> Option<String> {
    if let Ok(map) = session_fallback().lock() {
        if let Some(k) = map.get(provider.keyring_account()) {
            if !k.trim().is_empty() {
                return Some(k.clone());
            }
        }
    }
    if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, provider.keyring_account()) {
        if let Ok(secret) = entry.get_password() {
            let trimmed = secret.trim().to_string();
            if !trimmed.is_empty() {
                if let Ok(mut map) = session_fallback().lock() {
                    map.insert(provider.keyring_account().to_string(), trimmed.clone());
                }
                return Some(trimmed);
            }
        }
    }
    None
}

pub fn get_key_status(provider: AiProviderKind) -> ProviderKeyStatus {
    match read_api_key(provider) {
        Some(secret) => ProviderKeyStatus {
            provider: provider.as_str().to_string(),
            configured: true,
            masked_hint: Some(mask_secret(&secret)),
        },
        None => ProviderKeyStatus {
            provider: provider.as_str().to_string(),
            configured: false,
            masked_hint: None,
        },
    }
}

fn mask_secret(secret: &str) -> String {
    let chars: Vec<char> = secret.chars().collect();
    if chars.len() <= 6 {
        return "••••••••".to_string();
    }
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("••••••••{tail}")
}

pub struct GenerationContext<'a> {
    pub provider: AiProviderKind,
    pub model: &'a str,
    pub api_key: &'a str,
    pub prompt: &'a str,
    pub archetype: VectorArchetype,
    pub style: &'a VectorStylePreset,
    pub width: f64,
    pub height: f64,
    pub vision_refine: bool,
    pub cancel_flag: &'a AtomicBool,
}

/// Runs the full Text-to-Vector Constructive Pipeline:
/// Stage 1: Design Planning + Constructive Scene IR Synthesis
/// Stage 2: Deterministic Geometry Compilation + Vector QC Audit
/// Stage 3 (Optional): Multimodal Vision + QC Self-Correction Pass
pub fn generate_vector_scene<F>(
    ctx: &GenerationContext<'_>,
    mut on_stage: F,
) -> Result<(SceneIrDocument, VectorQcReport), String>
where
    F: FnMut(&str, u8),
{
    if ctx.cancel_flag.load(Ordering::Relaxed) {
        return Err("Generation cancelled.".to_string());
    }

    on_stage("Planning composition & constructive vector hierarchy...", 18);
    let system_prompt = build_architect_system_prompt(ctx.archetype, ctx.style, ctx.width, ctx.height);
    let user_prompt = format!(
        "Create a complete, professional, editable native vector artwork for this request:\n\
         USER PROMPT: \"{}\"\n\n\
         Canvas Dimensions: {:.0} x {:.0} px (center is ({:.1}, {:.1})).\n\
         Target Archetype: {} ({})\n\
         Target Style: {} — {}\n\
         Recommended Palette (adapt harmoniously if prompt specifies colors): {:?}\n\n\
         Return ONLY a single valid JSON object conforming strictly to the SceneIrDocument schema.",
        ctx.prompt.trim(),
        ctx.width,
        ctx.height,
        ctx.width * 0.5,
        ctx.height * 0.5,
        ctx.archetype.label(),
        ctx.archetype.as_str(),
        ctx.style.name,
        ctx.style.prompt_directives,
        ctx.style.recommended_palette,
    );

    let client = build_http_client()?;
    let raw_draft = call_ai_model(
        &client,
        ctx.provider,
        ctx.model,
        ctx.api_key,
        &system_prompt,
        &user_prompt,
        None,
    )?;

    if ctx.cancel_flag.load(Ordering::Relaxed) {
        return Err("Generation cancelled.".to_string());
    }

    on_stage("Compiling constructive curves, booleans & layers...", 55);
    let mut scene = parse_scene_ir_json(&raw_draft)?;
    scene.document.width = ctx.width;
    scene.document.height = ctx.height;
    scene.document.archetype = ctx.archetype;
    scene.document.style_id = ctx.style.id.clone();
    scene.sanitize();

    let compiled = compile_scene(&scene);
    let mut qc = evaluate_vector_qc(&scene, &compiled);

    let needs_refine = ctx.vision_refine || !qc.passed || qc.score < 85;
    if needs_refine && !ctx.cancel_flag.load(Ordering::Relaxed) {
        on_stage("Running Vision & Vector QC self-refinement pass...", 76);
        let png_snapshot = render_scene_png_bytes(&compiled, 768.0);
        let qc_summary_json = serde_json::to_string_pretty(&qc).unwrap_or_default();
        let current_ir_json = serde_json::to_string(&scene).unwrap_or_default();

        let refine_prompt = format!(
            "Review your rendered first-pass vector artwork against the original prompt: \"{}\".\n\n\
             DETERMINISTIC VECTOR QC REPORT:\n{}\n\n\
             CURRENT SCENE IR JSON:\n{}\n\n\
             REFINEMENT INSTRUCTIONS:\n\
             1. Inspect visual proportions, alignment, silhouette clarity, color contrast, and hierarchy.\n\
             2. Fix any detached anatomy, awkward overlaps, out-of-bounds shapes, or missing focal details.\n\
             3. Enhance visual polish (e.g., crisp clipped highlights/shadows via clip_to_first, balanced symmetry, expressive details) while keeping clean editable layers.\n\
             4. Return ONLY the improved complete SceneIrDocument JSON.",
            ctx.prompt.trim(),
            qc_summary_json,
            current_ir_json
        );

        if let Ok(refined_raw) = call_ai_model(
            &client,
            ctx.provider,
            ctx.model,
            ctx.api_key,
            &system_prompt,
            &refine_prompt,
            png_snapshot.as_deref(),
        ) {
            if let Ok(mut refined_scene) = parse_scene_ir_json(&refined_raw) {
                refined_scene.document.width = ctx.width;
                refined_scene.document.height = ctx.height;
                refined_scene.document.archetype = ctx.archetype;
                refined_scene.document.style_id = ctx.style.id.clone();
                refined_scene.sanitize();
                let refined_compiled = compile_scene(&refined_scene);
                if refined_compiled.total_shapes > 0 {
                    let refined_qc = evaluate_vector_qc(&refined_scene, &refined_compiled);
                    scene = refined_scene;
                    qc = refined_qc;
                }
            }
        }
    }

    on_stage("Finalizing native SVG & QC verification...", 96);
    Ok((scene, qc))
}

/// Selective AI Edit: modifies a targeted Layer or Object inside an existing `SceneIrDocument`
/// (or applies a global restyle when `target_id` is `None`) without regenerating from scratch.
pub fn refine_existing_scene(
    provider: AiProviderKind,
    model: &str,
    api_key: &str,
    current_scene: &SceneIrDocument,
    style: &VectorStylePreset,
    target_id: Option<&str>,
    instruction: &str,
) -> Result<(SceneIrDocument, VectorQcReport), String> {
    let client = build_http_client()?;
    let system_prompt = build_architect_system_prompt(
        current_scene.document.archetype,
        style,
        current_scene.document.width,
        current_scene.document.height,
    );
    let compiled_before = compile_scene(current_scene);
    let png_snapshot = render_scene_png_bytes(&compiled_before, 768.0);
    let scene_json = serde_json::to_string_pretty(current_scene).map_err(|e| e.to_string())?;

    let scope_note = match target_id.filter(|s| !s.trim().is_empty()) {
        Some(tid) => format!(
            "TARGETED EDIT SCOPE: Modify ONLY the layer or object with id=\"{tid}\" (and its children if needed). \
             Keep all other layers and unrelated objects intact at their exact coordinates and IDs!"
        ),
        None => "GLOBAL SCENE EDIT: Apply the requested modification harmoniously across the scene while preserving clean layer organization.".to_string(),
    };

    let user_prompt = format!(
        "{scope_note}\n\n\
         USER EDIT INSTRUCTION: \"{}\"\n\n\
         EXISTING SCENE IR JSON:\n{}\n\n\
         Return ONLY the updated complete SceneIrDocument JSON.",
        instruction.trim(),
        scene_json
    );

    let raw = call_ai_model(
        &client,
        provider,
        model,
        api_key,
        &system_prompt,
        &user_prompt,
        png_snapshot.as_deref(),
    )?;

    let mut updated = parse_scene_ir_json(&raw)?;
    updated.document.width = current_scene.document.width;
    updated.document.height = current_scene.document.height;
    updated.sanitize();

    let compiled = compile_scene(&updated);
    if compiled.total_shapes == 0 {
        return Err("AI edit produced an empty scene; original artwork kept safe.".to_string());
    }
    let qc = evaluate_vector_qc(&updated, &compiled);
    Ok((updated, qc))
}

fn build_http_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(150))
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("Failed to initialize secure HTTP client: {e}"))
}

fn call_ai_model(
    client: &Client,
    provider: AiProviderKind,
    model: &str,
    api_key: &str,
    system_prompt: &str,
    user_prompt: &str,
    vision_png: Option<&[u8]>,
) -> Result<String, String> {
    match provider {
        AiProviderKind::Gemini => {
            call_gemini_api(client, model, api_key, system_prompt, user_prompt, vision_png)
        }
        AiProviderKind::OpenRouter => {
            call_openrouter_api(client, model, api_key, system_prompt, user_prompt, vision_png)
        }
    }
}

fn normalize_gemini_model_id(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        "gemini-3.1-pro-preview"
    } else {
        trimmed.strip_prefix("models/").unwrap_or(trimmed)
    }
}

/// Extracts replacement model ID when Gemini returns a deprecation 404 such as:
/// `"This model models/gemini-2.5-pro is no longer available... Please update your code to use models/gemini-3.1-pro-preview..."`
pub fn extract_gemini_recommended_model(err_msg: &str) -> Option<String> {
    let marker = "use models/";
    let idx = err_msg.find(marker)?;
    let rest = &err_msg[idx + marker.len()..];
    let candidate: String = rest
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '.' || *c == '_')
        .collect();
    let cleaned = candidate.trim_end_matches('.');
    if cleaned.starts_with("gemini-") {
        Some(cleaned.to_string())
    } else {
        None
    }
}

/// Extracts affordable max_tokens limit when OpenRouter returns 402 Payment Required:
/// `"You requested up to 65536 tokens, but can only afford 3888."`
pub fn parse_openrouter_affordable_tokens(err_msg: &str) -> Option<u32> {
    let marker = "can only afford ";
    let idx = err_msg.find(marker)?;
    let rest = &err_msg[idx + marker.len()..];
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse::<u32>().ok()
}

fn call_gemini_api(
    client: &Client,
    model: &str,
    api_key: &str,
    system_prompt: &str,
    user_prompt: &str,
    vision_png: Option<&[u8]>,
) -> Result<String, String> {
    let primary_model = normalize_gemini_model_id(model);
    match send_gemini_request_once(
        client,
        primary_model,
        api_key,
        system_prompt,
        user_prompt,
        vision_png,
    ) {
        Ok(text) => Ok(text),
        Err((status_code, detail)) => {
            if status_code == 404 {
                // 1) If Google's 404 response explicitly recommends a successor model, retry automatically!
                if let Some(recommended) = extract_gemini_recommended_model(&detail) {
                    if recommended != primary_model {
                        if let Ok(text) = send_gemini_request_once(
                            client,
                            &recommended,
                            api_key,
                            system_prompt,
                            user_prompt,
                            vision_png,
                        ) {
                            return Ok(text);
                        }
                    }
                }
                // 2) Otherwise discover the user's live permitted Gemini models and retry with the top match!
                if let Ok(live_models) = fetch_live_gemini_models(client, api_key) {
                    let wants_pro = primary_model.contains("pro");
                    let fallback = live_models
                        .iter()
                        .find(|m| wants_pro && m.id.contains("pro") && m.id != primary_model)
                        .or_else(|| live_models.iter().find(|m| m.id != primary_model));
                    if let Some(fb) = fallback {
                        if let Ok(text) = send_gemini_request_once(
                            client,
                            &fb.id,
                            api_key,
                            system_prompt,
                            user_prompt,
                            vision_png,
                        ) {
                            return Ok(text);
                        }
                    }
                }
            }
            Err(format!("Gemini API error ({status_code}): {detail}"))
        }
    }
}

fn send_gemini_request_once(
    client: &Client,
    model_id: &str,
    api_key: &str,
    system_prompt: &str,
    user_prompt: &str,
    vision_png: Option<&[u8]>,
) -> Result<String, (u16, String)> {
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{model_id}:generateContent"
    );

    let mut parts = vec![json!({ "text": user_prompt })];
    if let Some(png_bytes) = vision_png {
        let b64 = base64::engine::general_purpose::STANDARD.encode(png_bytes);
        parts.push(json!({
            "inline_data": {
                "mime_type": "image/png",
                "data": b64
            }
        }));
    }

    let payload = json!({
        "system_instruction": {
            "parts": [{ "text": system_prompt }]
        },
        "contents": [{
            "role": "user",
            "parts": parts
        }],
        "generationConfig": {
            "temperature": 0.45,
            "maxOutputTokens": 8192,
            "responseMimeType": "application/json"
        }
    });

    let resp = client
        .post(&url)
        .header("x-goog-api-key", api_key)
        .header("Content-Type", "application/json")
        .json(&payload)
        .send()
        .map_err(|e| (0u16, format!("Gemini network request failed: {e}")))?;

    let status = resp.status();
    let body_text = resp
        .text()
        .map_err(|e| (status.as_u16(), format!("Failed reading Gemini response: {e}")))?;

    if !status.is_success() {
        let detail = extract_api_error_message(&body_text);
        return Err((status.as_u16(), detail));
    }

    let parsed: Value = serde_json::from_str(&body_text)
        .map_err(|e| (status.as_u16(), format!("Invalid Gemini JSON envelope: {e}")))?;

    // Skip internal `thought: true` reasoning parts emitted by Gemini 3.x thinking models
    // so only the clean SceneIrDocument JSON response is parsed.
    let text = parsed["candidates"]
        .as_array()
        .and_then(|c| c.first())
        .and_then(|c| c["content"]["parts"].as_array())
        .and_then(|parts| {
            let non_thought: String = parts
                .iter()
                .filter(|p| p["thought"].as_bool() != Some(true))
                .filter_map(|p| p["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            if !non_thought.trim().is_empty() {
                return Some(non_thought);
            }
            let all_text: String = parts
                .iter()
                .filter_map(|p| p["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            if all_text.trim().is_empty() {
                None
            } else {
                Some(all_text)
            }
        })
        .ok_or_else(|| (status.as_u16(), "Gemini returned no text candidates.".to_string()))?;

    Ok(text)
}

const DEFAULT_OPENROUTER_MAX_TOKENS: u32 = 6144;

fn call_openrouter_api(
    client: &Client,
    model: &str,
    api_key: &str,
    system_prompt: &str,
    user_prompt: &str,
    vision_png: Option<&[u8]>,
) -> Result<String, String> {
    let model_id = if model.trim().is_empty() {
        "deepseek/deepseek-v4.1-flash"
    } else {
        model.trim()
    };

    // If an image snapshot is provided, try multimodal first; if the chosen OpenRouter model
    // is text-only and returns 400/422, automatically retry without the image!
    if let Some(png_bytes) = vision_png {
        let b64 = base64::engine::general_purpose::STANDARD.encode(png_bytes);
        let user_content = json!([
            { "type": "text", "text": user_prompt },
            {
                "type": "image_url",
                "image_url": { "url": format!("data:image/png;base64,{b64}") }
            }
        ]);
        match send_openrouter_with_budget_retry(
            client,
            model_id,
            api_key,
            system_prompt,
            user_content,
            DEFAULT_OPENROUTER_MAX_TOKENS,
        ) {
            Ok(out) => return Ok(out),
            Err((status, detail)) if status == 401 || status == 402 || status == 403 => {
                return Err(format!("OpenRouter API error ({status}): {detail}"));
            }
            Err(_) => {
                // Graceful fallback to text-only prompt for non-vision models
            }
        }
    }

    send_openrouter_with_budget_retry(
        client,
        model_id,
        api_key,
        system_prompt,
        json!(user_prompt),
        DEFAULT_OPENROUTER_MAX_TOKENS,
    )
    .map_err(|(status, detail)| format!("OpenRouter API error ({status}): {detail}"))
}

fn send_openrouter_with_budget_retry(
    client: &Client,
    model_id: &str,
    api_key: &str,
    system_prompt: &str,
    user_content: Value,
    initial_max_tokens: u32,
) -> Result<String, (u16, String)> {
    match send_openrouter_request(
        client,
        model_id,
        api_key,
        system_prompt,
        user_content.clone(),
        initial_max_tokens,
    ) {
        Ok(res) => Ok(res),
        Err((402, detail)) => {
            // If OpenRouter says "You requested up to 65536/6144 tokens, but can only afford 3888",
            // automatically scale max_tokens to fit the user's remaining credit limit!
            if let Some(affordable) = parse_openrouter_affordable_tokens(&detail) {
                if affordable >= 1200 {
                    let fitted_tokens = affordable.saturating_sub(128).max(1024);
                    if fitted_tokens < initial_max_tokens {
                        return send_openrouter_request(
                            client,
                            model_id,
                            api_key,
                            system_prompt,
                            user_content,
                            fitted_tokens,
                        );
                    }
                } else {
                    return Err((
                        402,
                        format!(
                            "Insufficient OpenRouter credit balance for '{model_id}' (only {affordable} tokens affordable; ~1,500+ needed). Switch to a lower-cost model such as 'deepseek/deepseek-v4.1-flash' or top up your OpenRouter key limit."
                        ),
                    ));
                }
            }
            Err((402, detail))
        }
        Err(other) => Err(other),
    }
}

fn send_openrouter_request(
    client: &Client,
    model_id: &str,
    api_key: &str,
    system_prompt: &str,
    user_content: Value,
    max_tokens: u32,
) -> Result<String, (u16, String)> {
    let payload = json!({
        "model": model_id,
        "temperature": 0.45,
        "max_tokens": max_tokens,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_content }
        ]
    });

    let resp = client
        .post("https://openrouter.ai/api/v1/chat/completions")
        .header("Authorization", format!("Bearer {api_key}"))
        .header("HTTP-Referer", "https://stockstudiopro.app")
        .header("X-Title", "StockStudio Pro - Original Vector Studio")
        .header("Content-Type", "application/json")
        .json(&payload)
        .send()
        .map_err(|e| (0u16, format!("OpenRouter network request failed: {e}")))?;

    let status = resp.status();
    let body_text = resp
        .text()
        .map_err(|e| (status.as_u16(), format!("Failed reading OpenRouter response: {e}")))?;

    if !status.is_success() {
        let detail = extract_api_error_message(&body_text);
        return Err((status.as_u16(), detail));
    }

    let parsed: Value = serde_json::from_str(&body_text)
        .map_err(|e| (status.as_u16(), format!("Invalid OpenRouter JSON envelope: {e}")))?;

    let content = &parsed["choices"][0]["message"]["content"];
    if let Some(s) = content.as_str() {
        if !s.trim().is_empty() {
            return Ok(s.to_string());
        }
    }
    if let Some(arr) = content.as_array() {
        let joined: String = arr
            .iter()
            .filter_map(|item| item["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n");
        if !joined.trim().is_empty() {
            return Ok(joined);
        }
    }

    Err((status.as_u16(), "OpenRouter returned an empty completion.".to_string()))
}

fn extract_api_error_message(raw_body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(raw_body) {
        if let Some(msg) = v["error"]["message"].as_str() {
            return msg.to_string();
        }
    }
    raw_body.chars().take(240).collect()
}

/// Robustly extracts and parses `SceneIrDocument` from LLM output even if wrapped in
/// markdown code fences or preceded by brief reasoning text.
pub fn parse_scene_ir_json(raw: &str) -> Result<SceneIrDocument, String> {
    let trimmed = raw.trim();
    if let Ok(doc) = serde_json::from_str::<SceneIrDocument>(trimmed) {
        return Ok(doc);
    }

    let start = trimmed
        .find('{')
        .ok_or_else(|| "AI response did not contain a Scene IR JSON object.".to_string())?;
    let end = trimmed
        .rfind('}')
        .ok_or_else(|| "AI response contained an incomplete JSON object.".to_string())?;
    if end <= start {
        return Err("Malformed JSON braces in AI response.".to_string());
    }

    let slice = &trimmed[start..=end];
    if let Ok(doc) = serde_json::from_str::<SceneIrDocument>(slice) {
        return Ok(doc);
    }

    // Strip common trailing commas `,}` / `,]` produced occasionally by LLMs.
    let repaired = strip_trailing_json_commas(slice);
    serde_json::from_str::<SceneIrDocument>(&repaired)
        .map_err(|e| format!("Failed to parse Scene IR JSON: {e}"))
}

fn strip_trailing_json_commas(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let chars: Vec<char> = input.chars().collect();
    let mut in_string = false;
    let mut escape = false;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if in_string {
            out.push(c);
            if escape {
                escape = false;
            } else if c == '\\' {
                escape = true;
            } else if c == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if c == '"' {
            in_string = true;
            out.push(c);
            i += 1;
            continue;
        }
        if c == ',' {
            let mut j = i + 1;
            while j < chars.len() && chars[j].is_whitespace() {
                j += 1;
            }
            if j < chars.len() && (chars[j] == '}' || chars[j] == ']') {
                i += 1;
                continue;
            }
        }
        out.push(c);
        i += 1;
    }
    out
}

fn build_architect_system_prompt(
    archetype: VectorArchetype,
    style: &VectorStylePreset,
    width: f64,
    height: f64,
) -> String {
    let blueprint = find_archetype_blueprint(archetype);
    let cx = width * 0.5;
    let cy = height * 0.5;

    format!(
        r##"You are the Principal Vector Design Architect of Original Vector Studio inside StockStudio Pro.
Your mission is to design commercial-grade, Adobe Illustrator & CorelDRAW editable native vector artwork by outputting ONLY a valid `SceneIrDocument` JSON object.

NEVER output raw HTML, raster images, or prose explanations. Output ONLY valid JSON.

=====================================================================
1. CONSTRUCTIVE VECTOR THINKING (HOW GREAT ILLUSTRATORS WORK)
=====================================================================
Do NOT draw shaky manual `<path>` coordinates when constructive geometry is cleaner!
Our deterministic Rust CAD engine compiles your `SceneIrDocument` using real curve math:
1. `smooth_spline` — For organic silhouettes (heads, leaves, tails, flames, hair, waves, clouds). Provide 4–14 landmark anchor points `{{"x": 512, "y": 240, "sharp": false}}` (set `"sharp": true` at crisp tips/corners and `"sharp": false` on smooth curves). Rust computes flawless G1 cubic Bezier tangents!
2. `boolean` — True Pathfinder constructive geometry (`"op": "union" | "subtract" | "intersect" | "exclude"`). Build crescents, shields, gears, keyholes, negative-space logos, mouths, and cutouts with mathematical perfection!
3. `group` with `"clip_to_first": true` — Professional **Draw-Inside** Cel Shading! Put the base shape as `children[0]` (with its fill AND optional stroke), then put shadow & highlight shapes as `children[1..]`. Rust clips `children[1..]` strictly inside `children[0]` AND renders `children[0]`'s outline cleanly on top!
4. `modifiers.mirror_x`: `{cx:.1}` — For symmetrical paired features (left/right ears, eyes, brows, cheeks, wings, horns, badge sides), define ONLY the left feature and set `"modifiers": {{"mirror_x": {cx:.1}}}` for 100% mathematical symmetry!
5. `modifiers.radial_repeat`: `{{"count": 8, "center_x": {cx:.1}, "center_y": {cy:.1}, "start_angle_deg": 0}}` — For petals, gears, sunbursts, badges, and stars.

=====================================================================
2. ACTIVE ARCHETYPE & STYLE DIRECTIVES
=====================================================================
- Canvas: {width:.0} x {height:.0} px (Top-left is (0,0), Center is ({cx:.1}, {cy:.1}), Bottom-right is ({width:.0}, {height:.0})).
- Archetype: {arch_label}
  * Layer Plan: {layer_guide}
  * Geometry Rules: {geom_rules}
- Style: {style_name}
  * Shape Language: {shape_lang}
  * Stroke Policy: {stroke_pol}
  * Shading Technique: {shading_tech}
  * Directives: {style_dir}

=====================================================================
3. EXACT `SceneIrDocument` JSON SCHEMA
=====================================================================
{{
  "document": {{
    "title": "Descriptive Artwork Title",
    "width": {width:.0},
    "height": {height:.0},
    "unit": "px",
    "background": "transparent" | "#HEXRGB",
    "archetype": "{arch_id}",
    "style_id": "{style_id}",
    "palette": ["#0F172A", "#F97316", "#FDBA74", "#FFFFFF"],
    "design_plan": "Brief 1-2 sentence composition & construction summary"
  }},
  "defs": {{
    "gradients": [
      {{
        "id": "grad_main",
        "kind": "linear" | "radial",
        "angle_deg": 45,
        "stops": [
          {{ "offset": 0.0, "color": "#F97316", "opacity": 1.0 }},
          {{ "offset": 1.0, "color": "#FB923C", "opacity": 1.0 }}
        ]
      }}
    ]
  }},
  "layers": [
    {{
      "id": "layer_bg",
      "name": "Background Elements",
      "role": "background",
      "visible": true,
      "locked": false,
      "opacity": 1.0,
      "objects": [ /* SceneObject items ordered back-to-front */ ]
    }}
  ]
}}

Each `SceneObject` has common properties PLUS one `type` geometry variant:
Common fields on every `SceneObject`:
- `"id"`: unique snake_case ID (e.g. `"head_group"`, `"left_eye"`)
- `"name"`: clean human-readable name for Illustrator Layers panel (e.g. `"Head & Shading"`, `"Eyes"`)
- `"fill"`: `"#RRGGBB"`, `"url(#grad_main)"`, or `"none"`
- `"stroke"`: `{{ "color": "#111827", "width": 12, "cap": "round", "join": "round", "dash": [] }}` (or omit / `"color": "none"` if unstroked)
- `"opacity"`: `1.0` (prefer solid tonal palette colors over raw opacity so microstock EPS stays crisp!)
- `"transform"`: `{{ "translate_x": 0, "translate_y": 0, "rotate_deg": 0, "scale_x": 1, "scale_y": 1 }}`
- `"modifiers"`: `{{ "mirror_x": {cx:.1}, "mirror_y": null, "radial_repeat": null, "grid_repeat": null }}`

Allowed `type` variants on `SceneObject`:
1. `"type": "rect"`, `"x": 200, "y": 200, "width": 624, "height": 624, "rx": 48, "ry": 48`
2. `"type": "circle"`, `"cx": {cx:.1}, "cy": {cy:.1}, "r": 220`
3. `"type": "ellipse"`, `"cx": {cx:.1}, "cy": {cy:.1}, "rx": 240, "ry": 190`
4. `"type": "polygon"`, `"points": [{{"x": 512, "y": 180}}, {{"x": 760, "y": 680}}, {{"x": 264, "y": 680}}], "corner_radius": 24`
5. `"type": "star"`, `"cx": {cx:.1}, "cy": {cy:.1}, "outer_r": 180, "inner_r": 85, "points": 5, "rotation_deg": 0`
6. `"type": "line"`, `"x1": 300, "y1": 500, "x2": 724, "y2": 500`
7. `"type": "polyline"`, `"points": [{{"x": 300, "y": 500}}, {{"x": 400, "y": 540}}, {{"x": 500, "y": 500}}]`
8. `"type": "smooth_spline"`, `"closed": true, "tension": 0.5, "points": [{{"x": 512, "y": 200, "sharp": true}}, {{"x": 690, "y": 390, "sharp": false}}, {{"x": 512, "y": 620, "sharp": false}}, {{"x": 334, "y": 390, "sharp": false}}]`
9. `"type": "path"`, `"d": "M 420 520 Q 512 590 604 520"` (for simple expressive arcs/smiles)
10. `"type": "boolean"`, `"op": "union" | "subtract" | "intersect" | "exclude"`, `"operands": [ SceneObject, SceneObject ]`
11. `"type": "group"`, `"clip_to_first": true | false`, `"children": [ SceneObject, ... ]`

QUALITY STANDARDS:
- Organize into 3 to 6 semantic layers with meaningful names.
- Richness: Include 12 to 45 well-proportioned, purposeful objects (base forms, secondary anatomy/details, clipped shadows, specular highlights, crisp focal accents). Never deliver a lazy 3-circle stick figure!
- Double-check all coordinates relative to ({cx:.1}, {cy:.1}) so eyes, mouths, badges, and details sit accurately on their parent forms."##,
        cx = cx,
        cy = cy,
        width = width,
        height = height,
        arch_label = blueprint.label,
        arch_id = archetype.as_str(),
        layer_guide = blueprint.layer_structure_guide,
        geom_rules = blueprint.geometry_rules,
        style_id = style.id,
        style_name = style.name,
        shape_lang = style.shape_language,
        stroke_pol = style.stroke_policy,
        shading_tech = style.shading_technique,
        style_dir = style.prompt_directives,
    )
}
