//! StockStudio Pro — Motion Studio Native AI Code-to-Video Generator (Tahap 3).
//!
//! Shares the encrypted Windows Keyring (`StockStudioPro-Metadata`) and provider
//! presets (`Gemini`, `OpenAI`, `OpenRouter`, `KoboiLLM`, `Aivene`, `Custom`),
//! supports automatic multi-key failover on HTTP 429/5xx, and passes uploaded
//! Reference Images via multimodal Vision content blocks.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;

use crate::metadata::presets::{
    list_provider_presets, normalize_provider_name, resolve_provider_base_url,
};
use crate::metadata::{parse_api_keys_list, read_provider_keys_raw, MetadataState};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MotionAiProviderStatus {
    pub id: String,
    pub name: String,
    pub key_count: usize,
    pub default_model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MotionAiBootstrap {
    pub active_provider: String,
    pub active_model: String,
    pub custom_base_url: String,
    pub providers: Vec<MotionAiProviderStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MotionAiGenerateReq {
    pub provider: String,
    pub model: String,
    pub custom_base_url: Option<String>,
    pub inline_api_key: Option<String>,
    pub compiled_skill_prompt: String,
    pub reference_image_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MotionAiGenerateResp {
    pub code: String,
    pub raw_response: String,
    pub provider_used: String,
    pub model_used: String,
}

fn default_code_model_for_provider(provider_id: &str) -> &'static str {
    match provider_id {
        "gemini" => "gemini-2.5-flash",
        "openai" => "gpt-4o",
        "openrouter" => "google/gemini-2.5-flash",
        _ => "gemini-2.5-flash",
    }
}

/// Strips `<think>...</think>` reasoning blocks and extracts the executable JS scene
/// containing `renderAt` from fenced or raw LLM output.
pub fn extract_scene_code_from_llm(raw: &str) -> Result<String, String> {
    let mut cleaned = raw.trim().to_string();
    while let Some(start) = cleaned.find("<think>") {
        if let Some(end_rel) = cleaned[start..].find("</think>") {
            let end = start + end_rel + "</think>".len();
            cleaned.replace_range(start..end, "");
        } else {
            break;
        }
    }
    let trimmed = cleaned.trim();

    // Scan fenced code blocks first
    let mut cursor = 0usize;
    while let Some(open_rel) = trimmed[cursor..].find("```") {
        let open_idx = cursor + open_rel;
        let after_ticks = open_idx + 3;
        let Some(newline_rel) = trimmed[after_ticks..].find('\n') else {
            break;
        };
        let body_start = after_ticks + newline_rel + 1;
        let Some(close_rel) = trimmed[body_start..].find("```") else {
            break;
        };
        let body_end = body_start + close_rel;
        let candidate = trimmed[body_start..body_end].trim();
        if candidate.contains("renderAt") {
            return Ok(candidate.to_string());
        }
        cursor = body_end + 3;
    }

    if trimmed.contains("function renderAt") || trimmed.contains("renderAt") {
        return Ok(trimmed
            .trim_start_matches("```javascript")
            .trim_start_matches("```js")
            .trim_start_matches("```")
            .trim_end_matches("```")
            .trim()
            .to_string());
    }

    Err("AI response did not include a valid `renderAt(t, api)` scene function.".to_string())
}

#[tauri::command]
pub fn motion_ai_get_providers_status(
    meta_state: State<'_, MetadataState>,
) -> Result<MotionAiBootstrap, String> {
    let (active_provider, active_model, custom_base_url) = {
        let guard = meta_state
            .inner
            .lock()
            .map_err(|_| "Metadata settings lock poisoned.".to_string())?;
        (
            normalize_provider_name(&guard.settings.provider),
            guard.settings.model.clone(),
            guard.settings.custom_base_url.clone(),
        )
    };

    let presets = list_provider_presets();
    let mut providers = Vec::with_capacity(presets.len());
    for p in presets {
        let raw_keys = read_provider_keys_raw(&p.name);
        let key_count = parse_api_keys_list(&raw_keys).len();
        providers.push(MotionAiProviderStatus {
            default_model: default_code_model_for_provider(&p.id).to_string(),
            id: p.id,
            name: p.name,
            key_count,
        });
    }

    Ok(MotionAiBootstrap {
        active_provider,
        active_model,
        custom_base_url,
        providers,
    })
}

#[tauri::command]
pub async fn motion_ai_generate_scene(
    meta_state: State<'_, MetadataState>,
    req: MotionAiGenerateReq,
) -> Result<MotionAiGenerateResp, String> {
    let saved_custom_url = {
        let guard = meta_state
            .inner
            .lock()
            .map_err(|_| "Metadata settings lock poisoned.".to_string())?;
        guard.settings.custom_base_url.clone()
    };

    tauri::async_runtime::spawn_blocking(move || {
        let provider_name = normalize_provider_name(&req.provider);
        let custom_url = req
            .custom_base_url
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&saved_custom_url);
        let base_url = resolve_provider_base_url(&provider_name, custom_url)?;

        let mut keys = Vec::new();
        if let Some(inline) = req.inline_api_key.as_deref() {
            for k in parse_api_keys_list(inline) {
                keys.push(k);
            }
        }
        for k in parse_api_keys_list(&read_provider_keys_raw(&provider_name)) {
            if !keys.contains(&k) {
                keys.push(k);
            }
        }

        let is_custom = provider_name.eq_ignore_ascii_case("Custom");
        if keys.is_empty() && !is_custom {
            return Err(format!(
                "NO_API_KEY: Belum ada API Key untuk {provider_name}. Masukkan API Key atau gunakan mode 'Akun Web Gratis (ChatGPT / Claude / Gemini)'."
            ));
        }
        if keys.is_empty() {
            keys.push(String::new());
        }

        let model_id = if req.model.trim().is_empty() {
            default_code_model_for_provider(&provider_name.to_lowercase()).to_string()
        } else {
            req.model.trim().to_string()
        };

        let user_content: Value = if let Some(img_url) = req
            .reference_image_data_url
            .as_deref()
            .filter(|s| s.starts_with("data:image/"))
        {
            json!([
                { "type": "text", "text": req.compiled_skill_prompt },
                { "type": "image_url", "image_url": { "url": img_url } }
            ])
        } else {
            Value::String(req.compiled_skill_prompt.clone())
        };

        let payload = json!({
            "model": model_id,
            "temperature": 0.35,
            "messages": [
                {
                    "role": "system",
                    "content": "You write deterministic JavaScript canvas and Three.js animations (`renderAt(t, api)`) for StockStudio Pro Motion Studio. Output only valid JavaScript inside one ```javascript code block."
                },
                {
                    "role": "user",
                    "content": user_content
                }
            ]
        });

        let endpoint = format!("{}/chat/completions", base_url.trim_end_matches('/'));
        let client = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(95))
            .build()
            .map_err(|e| format!("HTTP client init failed: {e}"))?;

        let mut last_err = String::new();
        for key in &keys {
            let mut builder = client
                .post(&endpoint)
                .header("Content-Type", "application/json");
            if !key.is_empty() {
                builder = builder.bearer_auth(key);
            }
            match builder.json(&payload).send() {
                Ok(resp) => {
                    let status = resp.status();
                    let text = resp.text().unwrap_or_default();
                    if status.is_success() {
                        let parsed: Value = serde_json::from_str(&text)
                            .map_err(|e| format!("Malformed AI JSON response: {e}"))?;
                        let content = parsed["choices"][0]["message"]["content"]
                            .as_str()
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        if content.is_empty() {
                            last_err = "AI returned an empty message content.".to_string();
                            continue;
                        }
                        let code = extract_scene_code_from_llm(&content)?;
                        return Ok(MotionAiGenerateResp {
                            code,
                            raw_response: content,
                            provider_used: provider_name,
                            model_used: model_id,
                        });
                    }

                    // Retry next key on rate-limit / quota / transient server error
                    let code_num = status.as_u16();
                    let snippet: String = text.chars().take(240).collect();
                    last_err = format!("{provider_name} HTTP {code_num}: {snippet}");
                    if code_num == 429 || code_num >= 500 {
                        continue;
                    } else {
                        break;
                    }
                }
                Err(e) => {
                    last_err = format!("Network error contacting {provider_name}: {e}");
                    continue;
                }
            }
        }

        Err(last_err)
    })
    .await
    .map_err(|e| format!("AI generation task join error: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_fenced_and_reasoning_wrapped_render_at_code() {
        let sample = r#"<think>Planning smooth 60fps loop...</think>
Here is the scene:
```javascript
export const params = [{ key: "speed", label: "Speed", type: "number", default: 1, min: 0, max: 3 }];
export function renderAt(t, api) {
  api.ctx.fillRect(0, 0, 100, 100);
}
```
Enjoy!"#;
        let code = extract_scene_code_from_llm(sample).expect("should extract JS block");
        assert!(code.starts_with("export const params"));
        assert!(code.contains("export function renderAt"));
        assert!(!code.contains("<think>"));
        assert!(!code.contains("```"));
    }

    #[test]
    fn rejects_response_without_render_at() {
        let invalid = "```javascript\nconsole.log('hello world');\n```";
        assert!(extract_scene_code_from_llm(invalid).is_err());
    }
}
