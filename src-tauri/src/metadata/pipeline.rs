//! Native Rust AI Vision Metadata Generation Pipeline.
//!
//! Features:
//! - Multi-key round-robin rotation with automatic failover on 429 / quota / 5xx errors
//! - Vision image preparation (resize to `vision_max_edge`, JPEG quality, alpha -> white)
//! - Native SVG/EPS vector rendering via TraceDraw/usvg/tiny-skia + Ghostscript fallback
//! - FFmpeg multi-frame sampling for video assets
//! - Output copy + optional safe filename rename (decoupled from CSV Title)
//! - Optional ExifTool IPTC/XMP embedding & automatic 6-platform CSV export
//! - Real-time Tauri event stream (`stockstudio-metadata-event`)

use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, GenericImageView, ImageBuffer, Rgb};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Runtime};

use super::csv_export::export_platform_csvs;
use super::deps::{
    embed_metadata_with_exiftool, extract_video_frames_with_ffmpeg, rasterize_eps_with_ghostscript,
};
use super::presets::{
    build_metadata_prompt, extract_smart_filename_context, resolve_prompt_bounds,
    resolve_provider_base_url, PromptConfig,
};
use super::sanitizer::{parse_ai_metadata_response, smart_clamp};
use super::{
    default_platform_meta_for_item, persist_state_snapshot, MetadataItem, MetadataJob,
    MetadataLogEntry, MetadataSettings, MetadataStoreInner,
};

pub const METADATA_EVENT: &str = "stockstudio-metadata-event";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetadataEventPayload {
    pub kind: String, // "item_update" | "job_update" | "log" | "job_done"
    pub job_id: String,
    pub item: Option<MetadataItem>,
    pub job: Option<MetadataJob>,
    pub log: Option<MetadataLogEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KeyVerifyItemResult {
    pub index: usize,
    pub masked_key: String,
    pub ok: bool,
    pub status: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelOption {
    pub id: String,
    pub label: String,
    pub is_vision: bool,
}

pub fn mask_api_key(key: &str) -> String {
    let trimmed = key.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 10 {
        return "••••••".to_string();
    }
    let head: String = chars.iter().take(6).collect();
    let tail: String = chars.iter().rev().take(4).rev().collect();
    format!("{}…{}", head, tail)
}

fn is_likely_vision_model(id: &str) -> bool {
    let l = id.to_lowercase();
    if l.contains("embedding")
        || l.contains("tts")
        || l.contains("whisper")
        || l.contains("audio")
        || l.contains("moderation")
        || l.contains("dall-e")
        || l.contains("imagen")
        || l.contains("veo")
        || l.contains("aqa")
        || l.contains("rerank")
    {
        return false;
    }
    l.contains("gemini")
        || l.contains("gpt-4o")
        || l.contains("gpt-4.1")
        || l.contains("gpt-4-turbo")
        || l.contains("gpt-5")
        || l.contains("o1")
        || l.contains("o3")
        || l.contains("o4")
        || l.contains("vision")
        || l.contains("vl")
        || l.contains("claude-3")
        || l.contains("claude-sonnet-4")
        || l.contains("claude-opus-4")
        || l.contains("pixtral")
        || l.contains("llama-4")
        || l.contains("qwen2.5-vl")
        || l.contains("qwen-vl")
        || l.contains("internvl")
        || l.contains("gemma-3")
}

pub fn fetch_provider_models(
    provider: &str,
    custom_base_url: &str,
    api_key: &str,
) -> Result<Vec<ModelOption>, String> {
    let base = resolve_provider_base_url(provider, custom_base_url)?;
    let url = format!("{}/models", base.trim_end_matches('/'));

    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let mut req = client.get(&url);
    if !api_key.trim().is_empty() {
        req = req.bearer_auth(api_key.trim());
    }
    let resp = req
        .send()
        .map_err(|e| format!("Failed connecting to model endpoint: {}", e))?;

    let status = resp.status();
    let body_text = resp
        .text()
        .map_err(|e| format!("Failed reading models response: {}", e))?;

    if !status.is_success() {
        return Err(format!(
            "HTTP {} while fetching models: {}",
            status.as_u16(),
            body_text.chars().take(240).collect::<String>()
        ));
    }

    let parsed: Value = serde_json::from_str(&body_text)
        .map_err(|e| format!("Invalid JSON from /models: {}", e))?;

    let arr = parsed
        .get("data")
        .and_then(|v| v.as_array())
        .or_else(|| parsed.get("models").and_then(|v| v.as_array()))
        .ok_or_else(|| "Endpoint /models returned no model list.".to_string())?;

    let mut out = Vec::new();
    for entry in arr {
        let raw_id = entry
            .get("id")
            .or_else(|| entry.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if raw_id.is_empty() {
            continue;
        }
        let clean_id = raw_id.strip_prefix("models/").unwrap_or(raw_id).to_string();
        let label = entry
            .get("name")
            .and_then(|v| v.as_str())
            .map(|s| s.strip_prefix("models/").unwrap_or(s).to_string())
            .unwrap_or_else(|| clean_id.clone());
        out.push(ModelOption {
            is_vision: is_likely_vision_model(&clean_id),
            id: clean_id,
            label,
        });
    }

    out.sort_by(|a, b| b.is_vision.cmp(&a.is_vision).then_with(|| a.id.cmp(&b.id)));
    out.dedup_by(|a, b| a.id == b.id);
    Ok(out)
}

pub fn verify_api_keys(
    provider: &str,
    custom_base_url: &str,
    keys: &[String],
) -> Result<Vec<KeyVerifyItemResult>, String> {
    let base = resolve_provider_base_url(provider, custom_base_url)?;
    let url = format!("{}/models", base.trim_end_matches('/'));
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let mut results = Vec::with_capacity(keys.len());
    for (idx, raw_key) in keys.iter().enumerate() {
        let k = raw_key.trim();
        if k.is_empty() {
            continue;
        }
        let masked = mask_api_key(k);
        match client.get(&url).bearer_auth(k).send() {
            Ok(resp) => {
                let code = resp.status().as_u16();
                if resp.status().is_success() {
                    results.push(KeyVerifyItemResult {
                        index: idx + 1,
                        masked_key: masked,
                        ok: true,
                        status: "valid".to_string(),
                        message: "Active & authorized".to_string(),
                    });
                } else if code == 401 || code == 403 {
                    results.push(KeyVerifyItemResult {
                        index: idx + 1,
                        masked_key: masked,
                        ok: false,
                        status: "invalid".to_string(),
                        message: format!("Unauthorized (HTTP {})", code),
                    });
                } else if code == 429 {
                    results.push(KeyVerifyItemResult {
                        index: idx + 1,
                        masked_key: masked,
                        ok: true,
                        status: "rate_limited".to_string(),
                        message: "Valid key (currently rate-limited HTTP 429)".to_string(),
                    });
                } else {
                    results.push(KeyVerifyItemResult {
                        index: idx + 1,
                        masked_key: masked,
                        ok: false,
                        status: "error".to_string(),
                        message: format!("HTTP {}", code),
                    });
                }
            }
            Err(err) => {
                results.push(KeyVerifyItemResult {
                    index: idx + 1,
                    masked_key: masked,
                    ok: false,
                    status: "network_error".to_string(),
                    message: err.to_string(),
                });
            }
        }
    }
    Ok(results)
}

/// Composite transparent images over pure white and encode resized JPEG bytes.
fn encode_image_to_jpeg(img: DynamicImage, max_edge: u32, quality: u8) -> Result<Vec<u8>, String> {
    let (w, h) = img.dimensions();
    let resized = if w > max_edge || h > max_edge {
        img.resize(max_edge, max_edge, image::imageops::FilterType::Triangle)
    } else {
        img
    };

    let rgba = resized.to_rgba8();
    let (rw, rh) = rgba.dimensions();
    let mut rgb_buf: ImageBuffer<Rgb<u8>, Vec<u8>> = ImageBuffer::new(rw, rh);
    for (x, y, px) in rgba.enumerate_pixels() {
        let a = px[3] as u32;
        let inv = 255 - a;
        let r = ((px[0] as u32 * a + 255 * inv) / 255) as u8;
        let g = ((px[1] as u32 * a + 255 * inv) / 255) as u8;
        let b = ((px[2] as u32 * a + 255 * inv) / 255) as u8;
        rgb_buf.put_pixel(x, y, Rgb([r, g, b]));
    }

    let mut bytes = Vec::new();
    let mut cursor = Cursor::new(&mut bytes);
    let mut enc = JpegEncoder::new_with_quality(&mut cursor, quality.clamp(50, 95));
    enc.encode_image(&DynamicImage::ImageRgb8(rgb_buf))
        .map_err(|e| format!("JPEG encode failed: {}", e))?;
    Ok(bytes)
}

fn collect_svg_shapes(
    shapes: Vec<tracedraw_core::document::Shape>,
    parent_transform: tracedraw_core::geometry::Affine,
    out: &mut Vec<(tracedraw_core::geometry::BezPath, [u8; 3])>,
) {
    use tracedraw_core::document::ShapeKind;
    use tracedraw_core::geometry::Affine;
    use tracedraw_core::Fill;

    for mut shape in shapes {
        match shape.kind {
            ShapeKind::Group { children } => {
                let xform = parent_transform * shape.transform;
                collect_svg_shapes(children, xform, out);
            }
            ShapeKind::ClipFrame { contents, .. } => {
                let xform = parent_transform * shape.transform;
                collect_svg_shapes(contents, xform, out);
            }
            ShapeKind::Bitmap { .. } => {}
            _ => {
                let rgb = match shape.fill {
                    Fill::Solid(c) => {
                        let [r, g, b] = c.to_rgb8();
                        [r, g, b]
                    }
                    Fill::None => continue,
                    _ => [120, 120, 120],
                };
                if parent_transform != Affine::IDENTITY {
                    shape.transform_by(parent_transform);
                }
                let path = shape.page_path();
                if !path.elements().is_empty() {
                    out.push((path, rgb));
                }
            }
        }
    }
}

/// Render an SVG string natively to resized JPEG bytes using TraceDraw's SVG parser
/// + scanline polygon rasterizer (zero external Ghostscript/Inkscape needed).
fn render_svg_text_to_jpeg(svg_text: &str, max_edge: u32, quality: u8) -> Result<Vec<u8>, String> {
    use tracedraw_core::geometry::{flatten, Affine, PathEl, Shape as KurboShape};
    use tracedraw_core::id::IdSource;

    let mut ids = IdSource::default();
    let imported = tracedraw_io::svg_import::parse(svg_text, &mut ids)
        .map_err(|e| format!("Native SVG parse failed: {}", e))?;

    let mut paths_with_rgb = Vec::new();
    collect_svg_shapes(imported.shapes, Affine::IDENTITY, &mut paths_with_rgb);

    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut flattened_shapes: Vec<(Vec<Vec<(f64, f64)>>, [u8; 3])> = Vec::new();

    for (path, rgb) in paths_with_rgb {
        let bbox = path.bounding_box();
        if !bbox.x0.is_finite() || !bbox.y0.is_finite() {
            continue;
        }
        min_x = min_x.min(bbox.x0);
        min_y = min_y.min(bbox.y0);
        max_x = max_x.max(bbox.x1);
        max_y = max_y.max(bbox.y1);

        let mut rings: Vec<Vec<(f64, f64)>> = Vec::new();
        let mut cur: Vec<(f64, f64)> = Vec::new();
        flatten(&path, 0.6, &mut |el| match el {
            PathEl::MoveTo(p) => {
                if cur.len() >= 3 {
                    rings.push(std::mem::take(&mut cur));
                } else {
                    cur.clear();
                }
                cur.push((p.x, p.y));
            }
            PathEl::LineTo(p) => cur.push((p.x, p.y)),
            PathEl::ClosePath => {
                if cur.len() >= 3 {
                    rings.push(std::mem::take(&mut cur));
                } else {
                    cur.clear();
                }
            }
            _ => {}
        });
        if cur.len() >= 3 {
            rings.push(cur);
        }
        if !rings.is_empty() {
            flattened_shapes.push((rings, rgb));
        }
    }

    if !min_x.is_finite() || max_x <= min_x || max_y <= min_y {
        return Err("SVG file contains no visible vector shapes.".to_string());
    }

    let doc_w = max_x - min_x;
    let doc_h = max_y - min_y;
    let target = max_edge.clamp(256, 1024) as f64;
    let pad = 16.0;
    let scale = ((target - pad * 2.0) / doc_w.max(doc_h)).max(0.01);
    let img_w = ((doc_w * scale + pad * 2.0).ceil() as u32).clamp(64, max_edge.max(256));
    let img_h = ((doc_h * scale + pad * 2.0).ceil() as u32).clamp(64, max_edge.max(256));

    let mut canvas: ImageBuffer<Rgb<u8>, Vec<u8>> =
        ImageBuffer::from_pixel(img_w, img_h, Rgb([255, 255, 255]));

    for (rings, rgb) in &flattened_shapes {
        let mut sy_min = img_h as i32;
        let mut sy_max = 0i32;
        let scaled_rings: Vec<Vec<(f64, f64)>> = rings
            .iter()
            .map(|r| {
                r.iter()
                    .map(|&(x, y)| {
                        let px = (x - min_x) * scale + pad;
                        let py = (y - min_y) * scale + pad;
                        sy_min = sy_min.min(py.floor() as i32);
                        sy_max = sy_max.max(py.ceil() as i32);
                        (px, py)
                    })
                    .collect()
            })
            .collect();

        let y0 = sy_min.clamp(0, img_h as i32 - 1);
        let y1 = sy_max.clamp(0, img_h as i32 - 1);
        let mut xs: Vec<f64> = Vec::new();
        for y in y0..=y1 {
            let yf = y as f64 + 0.5;
            xs.clear();
            for ring in &scaled_rings {
                let n = ring.len();
                for i in 0..n {
                    let (x1, y1p) = ring[i];
                    let (x2, y2p) = ring[(i + 1) % n];
                    if (y1p <= yf && y2p > yf) || (y2p <= yf && y1p > yf) {
                        let t = (yf - y1p) / (y2p - y1p);
                        xs.push(x1 + t * (x2 - x1));
                    }
                }
            }
            xs.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            for pair in xs.chunks_exact(2) {
                let xa = (pair[0].ceil() as i32).clamp(0, img_w as i32 - 1);
                let xb = (pair[1].floor() as i32).clamp(0, img_w as i32 - 1);
                for x in xa..=xb {
                    canvas.put_pixel(x as u32, y as u32, Rgb(*rgb));
                }
            }
        }
    }

    encode_image_to_jpeg(DynamicImage::ImageRgb8(canvas), max_edge, quality)
}

/// Extract embedded JPEG thumbnail inside EPS/AI binary header if present.
fn extract_embedded_jpeg_from_bytes(raw: &[u8]) -> Option<Vec<u8>> {
    let start = raw.windows(3).position(|w| w == [0xFF, 0xD8, 0xFF])?;
    let tail = &raw[start..];
    let end = tail.windows(2).rposition(|w| w == [0xFF, 0xD9])?;
    if end > 64 {
        Some(tail[..=end + 1].to_vec())
    } else {
        None
    }
}

/// Prepare 1..N base64-encoded JPEG data URLs for AI Vision.
pub fn prepare_vision_data_urls(
    source_path: &Path,
    ext: &str,
    max_edge: u32,
    jpeg_quality: u8,
) -> Result<Vec<String>, String> {
    let e = ext.trim_start_matches('.').to_lowercase();
    let edge = max_edge.clamp(512, 2048);
    let q = jpeg_quality.clamp(50, 95);

    if matches!(
        e.as_str(),
        "mp4" | "mov" | "avi" | "wmv" | "mpg" | "mpeg" | "m2ts"
    ) {
        let tmp = std::env::temp_dir().join("StockStudioPro_frames");
        let _ = fs::create_dir_all(&tmp);
        let frames = extract_video_frames_with_ffmpeg(source_path, edge, &tmp)?;
        let mut urls = Vec::new();
        for fp in frames {
            if let Ok(bytes) = fs::read(&fp) {
                urls.push(format!("data:image/jpeg;base64,{}", BASE64.encode(&bytes)));
            }
            let _ = fs::remove_file(&fp);
        }
        if urls.is_empty() {
            return Err("Could not read extracted video frames.".to_string());
        }
        return Ok(urls);
    }

    if e == "svg" {
        let svg_text = fs::read_to_string(source_path)
            .map_err(|err| format!("Failed reading SVG '{}': {}", source_path.display(), err))?;
        let jpeg = render_svg_text_to_jpeg(&svg_text, edge, q)?;
        return Ok(vec![format!(
            "data:image/jpeg;base64,{}",
            BASE64.encode(&jpeg)
        )]);
    }

    if matches!(e.as_str(), "eps" | "ai") {
        // 1. Prefer Ghostscript if installed (pixel-perfect PostScript/AI rendering)
        let tmp_jpg = std::env::temp_dir().join(format!("ss_eps_{}.jpg", uuid::Uuid::new_v4()));
        if rasterize_eps_with_ghostscript(source_path, &tmp_jpg).is_ok() {
            let loaded = image::open(&tmp_jpg);
            let _ = fs::remove_file(&tmp_jpg);
            if let Ok(img) = loaded {
                let jpeg = encode_image_to_jpeg(img, edge, q)?;
                return Ok(vec![format!(
                    "data:image/jpeg;base64,{}",
                    BASE64.encode(&jpeg)
                )]);
            }
        }
        // 2. Fallback: extract embedded JPEG preview if present inside EPS/AI binary
        if let Ok(raw_bytes) = fs::read(source_path) {
            if let Some(embedded_jpg) = extract_embedded_jpeg_from_bytes(&raw_bytes) {
                if let Ok(img) = image::load_from_memory(&embedded_jpg) {
                    let jpeg = encode_image_to_jpeg(img, edge, q)?;
                    return Ok(vec![format!(
                        "data:image/jpeg;base64,{}",
                        BASE64.encode(&jpeg)
                    )]);
                }
            }
        }
        return Err(
            "Ghostscript is required to rasterize this EPS/AI file. Click Download Ghostscript in Metadata -> Settings."
                .to_string(),
        );
    }

    // Standard raster image (JPG, JPEG, PNG, WebP)
    let img = image::open(source_path)
        .map_err(|err| format!("Failed decoding image '{}': {}", source_path.display(), err))?;
    let jpeg = encode_image_to_jpeg(img, edge, q)?;
    Ok(vec![format!(
        "data:image/jpeg;base64,{}",
        BASE64.encode(&jpeg)
    )])
}

/// Generate a cached 560px thumbnail data URL for the Workspace / Gallery UI.
pub fn generate_thumbnail_data_url(
    source_path: &Path,
    thumb_cache_dir: &Path,
) -> Result<String, String> {
    let ext = source_path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();

    // Direct SVG data URL is crystal-sharp in WebView2 and instant
    if ext == "svg" {
        let bytes = fs::read(source_path).map_err(|e| format!("Failed reading SVG: {}", e))?;
        return Ok(format!(
            "data:image/svg+xml;base64,{}",
            BASE64.encode(&bytes)
        ));
    }

    // Cache key based on path + mtime
    let meta = fs::metadata(source_path).map_err(|e| format!("File metadata error: {}", e))?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let hash_input = format!("{}|{}|{}", source_path.to_string_lossy(), meta.len(), mtime);
    use sha2::{Digest, Sha256};
    let hash = format!("{:x}", Sha256::digest(hash_input.as_bytes()));
    let cached_path = thumb_cache_dir.join(format!("{}.jpg", &hash[..24]));

    if cached_path.is_file() {
        if let Ok(bytes) = fs::read(&cached_path) {
            return Ok(format!("data:image/jpeg;base64,{}", BASE64.encode(&bytes)));
        }
    }

    let _ = fs::create_dir_all(thumb_cache_dir);
    let urls = prepare_vision_data_urls(source_path, &ext, 560, 82)?;
    let first = urls
        .into_iter()
        .next()
        .ok_or_else(|| "No thumbnail generated.".to_string())?;
    if let Some(b64) = first.strip_prefix("data:image/jpeg;base64,") {
        if let Ok(raw) = BASE64.decode(b64) {
            let _ = fs::write(&cached_path, raw);
        }
    }
    Ok(first)
}

fn call_vision_chat_completion(
    base_url: &str,
    api_key: &str,
    model: &str,
    system_prompt: &str,
    user_prompt: &str,
    image_data_urls: &[String],
) -> Result<String, (u16, String)> {
    let endpoint = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let mut user_content: Vec<Value> = vec![json!({
        "type": "text",
        "text": user_prompt
    })];
    for url in image_data_urls {
        user_content.push(json!({
            "type": "image_url",
            "image_url": {
                "url": url,
                "detail": "high"
            }
        }));
    }

    let payload = json!({
        "model": model,
        "temperature": 0.35,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_content }
        ]
    });

    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|e| (0u16, format!("HTTP client error: {}", e)))?;

    let mut req = client.post(&endpoint).json(&payload);
    if !api_key.trim().is_empty() {
        req = req.bearer_auth(api_key.trim());
    }

    let resp = req
        .send()
        .map_err(|e| (0u16, format!("Network request failed: {}", e)))?;
    let status = resp.status().as_u16();
    let body = resp
        .text()
        .map_err(|e| (status, format!("Failed reading response body: {}", e)))?;

    if !(200..300).contains(&status) {
        let preview: String = body.chars().take(280).collect();
        return Err((status, format!("HTTP {}: {}", status, preview)));
    }

    let parsed: Value = serde_json::from_str(&body).map_err(|e| {
        (
            status,
            format!("Invalid JSON response from provider: {}", e),
        )
    })?;

    let content = parsed
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|c| {
            if let Some(s) = c.as_str() {
                Some(s.to_string())
            } else if let Some(arr) = c.as_array() {
                let joined = arr
                    .iter()
                    .filter_map(|part| part.get("text").and_then(|t| t.as_str()))
                    .collect::<Vec<_>>()
                    .join("\n");
                if joined.is_empty() {
                    None
                } else {
                    Some(joined)
                }
            } else {
                None
            }
        })
        .ok_or_else(|| {
            (
                status,
                "Provider response contained empty message content.".to_string(),
            )
        })?;

    Ok(content)
}

fn sanitize_filename_stem(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == ' ' || c == '-' {
                c
            } else {
                ' '
            }
        })
        .collect();
    let compact = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let clamped = smart_clamp(&compact, 85, false)
        .trim_end_matches('.')
        .trim()
        .to_string();
    if clamped.is_empty() {
        "asset".to_string()
    } else {
        clamped
    }
}

fn unique_output_path(dir: &Path, desired_stem: &str, ext: &str) -> PathBuf {
    let ext_clean = ext.trim_start_matches('.');
    let first = dir.join(format!("{}.{}", desired_stem, ext_clean));
    if !first.exists() {
        return first;
    }
    for n in 1..10_000 {
        let cand = dir.join(format!("{} ({}).{}", desired_stem, n, ext_clean));
        if !cand.exists() {
            return cand;
        }
    }
    dir.join(format!(
        "{}_{}.{}",
        desired_stem,
        uuid::Uuid::new_v4(),
        ext_clean
    ))
}

fn push_log<R: Runtime>(
    app: &AppHandle<R>,
    store: &Arc<std::sync::Mutex<MetadataStoreInner>>,
    job_id: &str,
    level: &str,
    message: String,
) {
    let entry = MetadataLogEntry {
        id: uuid::Uuid::new_v4().to_string(),
        job_id: job_id.to_string(),
        timestamp: chrono::Local::now()
            .format("%Y-%m-%d %H:%M:%S%.3f")
            .to_string(),
        level: level.to_string(),
        message,
    };
    if let Ok(mut guard) = store.lock() {
        guard.logs.push(entry.clone());
        if guard.logs.len() > 2500 {
            let drain_count = guard.logs.len() - 2500;
            guard.logs.drain(0..drain_count);
        }
    }
    let _ = app.emit(
        METADATA_EVENT,
        MetadataEventPayload {
            kind: "log".to_string(),
            job_id: job_id.to_string(),
            item: None,
            job: None,
            log: Some(entry),
        },
    );
}

fn emit_item_and_job<R: Runtime>(
    app: &AppHandle<R>,
    store: &Arc<std::sync::Mutex<MetadataStoreInner>>,
    job_id: &str,
    updated_item: &MetadataItem,
) {
    let job_snap = if let Ok(mut guard) = store.lock() {
        if let Some(job) = guard.jobs.iter_mut().find(|j| j.id == job_id) {
            if let Some(slot) = job.items.iter_mut().find(|it| it.id == updated_item.id) {
                *slot = updated_item.clone();
            }
            job.completed_count = job.items.iter().filter(|i| i.status == "completed").count();
            job.failed_count = job.items.iter().filter(|i| i.status == "failed").count();
            job.skipped_count = job.items.iter().filter(|i| i.status == "skipped").count();
            Some(job.clone())
        } else {
            None
        }
    } else {
        None
    };

    let _ = app.emit(
        METADATA_EVENT,
        MetadataEventPayload {
            kind: "item_update".to_string(),
            job_id: job_id.to_string(),
            item: Some(updated_item.clone()),
            job: job_snap,
            log: None,
        },
    );
}

fn sleep_cancellable(duration: Duration, cancel_flag: &AtomicBool) {
    let total_ms = duration.as_millis() as u64;
    let mut elapsed = 0u64;
    while elapsed < total_ms {
        if cancel_flag.load(Ordering::Relaxed) {
            return;
        }
        let step = (total_ms - elapsed).min(100);
        std::thread::sleep(Duration::from_millis(step));
        elapsed += step;
    }
}

fn subfolder_for_media_type(media_type: &str) -> &'static str {
    match media_type {
        "vector" => "Vectors",
        "video" => "Videos",
        _ => "Images",
    }
}

pub fn run_metadata_job_worker<R: Runtime>(
    app: AppHandle<R>,
    store: Arc<Mutex<MetadataStoreInner>>,
    cancel_flag: Arc<AtomicBool>,
    running_flag: Arc<AtomicBool>,
    job_id: String,
    settings: MetadataSettings,
    api_keys: Vec<String>,
) {
    let result_base_url = resolve_provider_base_url(&settings.provider, &settings.custom_base_url);
    let base_url = match result_base_url {
        Ok(u) => u,
        Err(err) => {
            push_log(&app, &store, &job_id, "error", err);
            finish_job(&app, &store, &running_flag, &job_id, "failed");
            return;
        }
    };

    let out_dir = PathBuf::from(settings.output_dir.trim());
    if let Err(err) = fs::create_dir_all(&out_dir) {
        push_log(
            &app,
            &store,
            &job_id,
            "error",
            format!(
                "Failed creating output folder '{}': {}",
                out_dir.display(),
                err
            ),
        );
        finish_job(&app, &store, &running_flag, &job_id, "failed");
        return;
    }

    let items_snapshot: Vec<MetadataItem> = store
        .lock()
        .ok()
        .and_then(|g| {
            g.jobs
                .iter()
                .find(|j| j.id == job_id)
                .map(|j| j.items.clone())
        })
        .unwrap_or_default();

    let pending_items: Vec<MetadataItem> = items_snapshot
        .into_iter()
        .filter(|it| it.status != "completed")
        .collect();

    let worker_count = settings
        .workers
        .clamp(1, 100)
        .min(pending_items.len().max(1));
    let delay_dur = if settings.delay_seconds.is_finite() && settings.delay_seconds > 0.0 {
        Duration::from_secs_f64(settings.delay_seconds.clamp(0.0, 120.0))
    } else {
        Duration::ZERO
    };

    push_log(
        &app,
        &store,
        &job_id,
        "info",
        format!(
            "Started metadata job ({} pending items, {} worker{}, {:.1}s delay) using {} / {}",
            pending_items.len(),
            worker_count,
            if worker_count == 1 { "" } else { "s" },
            delay_dur.as_secs_f64(),
            settings.provider,
            settings.model
        ),
    );

    let key_pool: Vec<String> = if api_keys.is_empty() {
        vec![String::new()]
    } else {
        api_keys
    };

    let work_cursor = AtomicUsize::new(0);
    let key_cursor = AtomicUsize::new(0);
    let output_copy_lock = Mutex::new(());

    std::thread::scope(|s| {
        for _ in 0..worker_count {
            let app_ref = &app;
            let store_ref = &store;
            let cancel_ref = &cancel_flag;
            let job_id_ref = &job_id;
            let settings_ref = &settings;
            let base_url_ref = &base_url;
            let out_dir_ref = &out_dir;
            let key_pool_ref = &key_pool;
            let pending_ref = &pending_items;
            let work_cursor_ref = &work_cursor;
            let key_cursor_ref = &key_cursor;
            let copy_lock_ref = &output_copy_lock;

            s.spawn(move || loop {
                let idx = work_cursor_ref.fetch_add(1, Ordering::SeqCst);
                if idx >= pending_ref.len() {
                    break;
                }

                let mut item = pending_ref[idx].clone();

                if cancel_ref.load(Ordering::Relaxed) {
                    if item.status == "queued" || item.status == "pending" {
                        item.status = "cancelled".to_string();
                        item.pipeline_step = "Cancelled".to_string();
                        emit_item_and_job(app_ref, store_ref, job_id_ref, &item);
                    }
                    continue;
                }

                if idx >= worker_count && !delay_dur.is_zero() {
                    item.status = "running".to_string();
                    item.pipeline_step = format!("Delay {:.1}s...", delay_dur.as_secs_f64());
                    emit_item_and_job(app_ref, store_ref, job_id_ref, &item);
                    sleep_cancellable(delay_dur, cancel_ref);
                    if cancel_ref.load(Ordering::Relaxed) {
                        item.status = "cancelled".to_string();
                        item.pipeline_step = "Cancelled".to_string();
                        emit_item_and_job(app_ref, store_ref, job_id_ref, &item);
                        continue;
                    }
                }

                // Step 1: Preparing media
                item.status = "running".to_string();
                item.pipeline_step = "Preparing image...".to_string();
                item.error = None;
                emit_item_and_job(app_ref, store_ref, job_id_ref, &item);

                let src_path = PathBuf::from(&item.source_path);
                let data_urls = match prepare_vision_data_urls(
                    &src_path,
                    &item.extension,
                    settings_ref.vision_max_edge,
                    settings_ref.vision_jpeg_quality,
                ) {
                    Ok(urls) => urls,
                    Err(err) => {
                        item.status = "failed".to_string();
                        item.pipeline_step = "Prep failed".to_string();
                        item.error = Some(err.clone());
                        emit_item_and_job(app_ref, store_ref, job_id_ref, &item);
                        push_log(
                            app_ref,
                            store_ref,
                            job_id_ref,
                            "error",
                            format!("{}: {}", item.filename, err),
                        );
                        continue;
                    }
                };

                if cancel_ref.load(Ordering::Relaxed) {
                    item.status = "cancelled".to_string();
                    item.pipeline_step = "Cancelled".to_string();
                    emit_item_and_job(app_ref, store_ref, job_id_ref, &item);
                    continue;
                }

                // Step 2: AI Vision generation with multi-key rotation & optional auto-retry
                item.pipeline_step = "Generating metadata...".to_string();
                emit_item_and_job(app_ref, store_ref, job_id_ref, &item);

                let ext_l = item.extension.to_lowercase();
                let prompt_cfg = PromptConfig {
                    priority: settings_ref.priority.clone(),
                    title_min_words: settings_ref.custom_title_min,
                    title_max_chars: settings_ref.custom_title_max,
                    desc_min_words: settings_ref.custom_desc_min,
                    desc_max_chars: settings_ref.custom_desc_max,
                    keyword_count: settings_ref.keyword_count,
                    custom_instruction: settings_ref.custom_instruction.clone(),
                    inject_keywords: settings_ref.inject_keywords.clone(),
                    filename_context: if settings_ref.use_filename_context {
                        extract_smart_filename_context(&item.filename)
                    } else {
                        None
                    },
                    is_png: ext_l == "png",
                    is_video: item.media_type == "video",
                    is_vector: item.media_type == "vector",
                    auto_category: settings_ref.auto_category,
                    auto_detect_mature_nudity: settings_ref.auto_detect_mature_nudity,
                    language: settings_ref.language.clone(),
                };
                let bounds = resolve_prompt_bounds(&prompt_cfg);
                let (sys_prompt, usr_prompt) = build_metadata_prompt(&prompt_cfg);

                let max_attempts = if settings_ref.auto_retry {
                    (key_pool_ref.len() * 2).clamp(2, 6)
                } else {
                    1
                };
                let mut raw_ai_text: Option<String> = None;
                let mut last_err = String::new();

                for attempt in 0..max_attempts {
                    if cancel_ref.load(Ordering::Relaxed) {
                        break;
                    }
                    let k_idx = key_cursor_ref.fetch_add(1, Ordering::Relaxed);
                    let active_key = &key_pool_ref[k_idx % key_pool_ref.len()];

                    match call_vision_chat_completion(
                        base_url_ref,
                        active_key,
                        &settings_ref.model,
                        &sys_prompt,
                        &usr_prompt,
                        &data_urls,
                    ) {
                        Ok(text) => {
                            raw_ai_text = Some(text);
                            break;
                        }
                        Err((status, msg)) => {
                            last_err = msg.clone();
                            push_log(
                                app_ref,
                                store_ref,
                                job_id_ref,
                                "warning",
                                format!(
                                    "{} attempt {}/{} failed: {}",
                                    item.filename,
                                    attempt + 1,
                                    max_attempts,
                                    msg
                                ),
                            );
                            if status == 400 || status == 404 {
                                break;
                            }
                            if attempt + 1 < max_attempts {
                                sleep_cancellable(
                                    Duration::from_millis(900 * (attempt as u64 + 1)),
                                    cancel_ref,
                                );
                            }
                        }
                    }
                }

                if cancel_ref.load(Ordering::Relaxed) {
                    item.status = "cancelled".to_string();
                    item.pipeline_step = "Cancelled".to_string();
                    emit_item_and_job(app_ref, store_ref, job_id_ref, &item);
                    continue;
                }

                let Some(raw_text) = raw_ai_text else {
                    item.status = "failed".to_string();
                    item.pipeline_step = "AI error".to_string();
                    item.error = Some(last_err.clone());
                    emit_item_and_job(app_ref, store_ref, job_id_ref, &item);
                    push_log(
                        app_ref,
                        store_ref,
                        job_id_ref,
                        "error",
                        format!("{}: {}", item.filename, last_err),
                    );
                    continue;
                };

                let parsed = match parse_ai_metadata_response(
                    &raw_text,
                    bounds.title_max_chars,
                    bounds.desc_max_chars,
                    settings_ref.keyword_count,
                    &settings_ref.inject_keywords,
                    item.media_type == "video",
                    settings_ref.auto_category,
                ) {
                    Ok(p) => p,
                    Err(err) => {
                        item.status = "failed".to_string();
                        item.pipeline_step = "Parse error".to_string();
                        item.error = Some(err.clone());
                        emit_item_and_job(app_ref, store_ref, job_id_ref, &item);
                        push_log(
                            app_ref,
                            store_ref,
                            job_id_ref,
                            "error",
                            format!("{}: {}", item.filename, err),
                        );
                        continue;
                    }
                };

                item.title = parsed.title;
                item.description = parsed.description;
                item.keywords = parsed.keywords;

                let mut pmeta = default_platform_meta_for_item(&item.extension, settings_ref);
                if !parsed.adobe_stock_category.is_empty() {
                    pmeta.adobe_stock_category = parsed.adobe_stock_category;
                }
                if !parsed.shutterstock_category.is_empty() {
                    pmeta.shutterstock_category = parsed.shutterstock_category;
                }
                if settings_ref.auto_detect_mature_nudity {
                    if let Some(m) = parsed.is_mature_content {
                        pmeta.shutterstock_mature = if m { "yes" } else { "no" }.to_string();
                    }
                    if let Some(n) = parsed.is_nudity {
                        pmeta.depositphotos_nudity = if n { "yes" } else { "no" }.to_string();
                    }
                }
                item.platform_meta = pmeta;

                // Step 3: Thread-safe Copy & optional Auto-Foldering + Rename
                let target_out_path = if settings_ref.copy_to_output {
                    let target_folder = if settings_ref.auto_foldering {
                        out_dir_ref.join(subfolder_for_media_type(&item.media_type))
                    } else {
                        out_dir_ref.clone()
                    };
                    let _ = fs::create_dir_all(&target_folder);
                    let desired_stem = if settings_ref.rename_by_title {
                        sanitize_filename_stem(&item.title)
                    } else {
                        Path::new(&item.filename)
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or("asset")
                            .to_string()
                    };

                    let copy_res = {
                        let _guard = copy_lock_ref.lock().unwrap_or_else(|e| e.into_inner());
                        let dest =
                            unique_output_path(&target_folder, &desired_stem, &item.extension);
                        fs::copy(&src_path, &dest).map(|_| dest)
                    };

                    match copy_res {
                        Ok(dest) => {
                            item.output_path = dest.to_string_lossy().to_string();
                            item.output_filename = dest
                                .file_name()
                                .and_then(|s| s.to_str())
                                .unwrap_or(&item.filename)
                                .to_string();
                            Some(dest)
                        }
                        Err(err) => {
                            push_log(
                                app_ref,
                                store_ref,
                                job_id_ref,
                                "warning",
                                format!("Could not copy '{}' to output: {}", item.filename, err),
                            );
                            item.output_path = item.source_path.clone();
                            item.output_filename = item.filename.clone();
                            None
                        }
                    }
                } else {
                    item.output_path = item.source_path.clone();
                    item.output_filename = item.filename.clone();
                    None
                };

                // Step 4: Optional ExifTool embedding (respecting embed_png_xmp)
                let should_embed =
                    settings_ref.embed_exif && !(ext_l == "png" && !settings_ref.embed_png_xmp);
                if should_embed {
                    item.pipeline_step = "Embedding EXIF...".to_string();
                    emit_item_and_job(app_ref, store_ref, job_id_ref, &item);
                    let embed_target = target_out_path.as_deref().unwrap_or(&src_path);
                    match embed_metadata_with_exiftool(
                        embed_target,
                        &item.title,
                        &item.description,
                        &item.keywords,
                    ) {
                        Ok(()) => {
                            item.exif_status = "embedded".to_string();
                        }
                        Err(err) => {
                            item.exif_status = "exif_failed".to_string();
                            push_log(
                                app_ref,
                                store_ref,
                                job_id_ref,
                                "warning",
                                format!("{} EXIF: {}", item.filename, err),
                            );
                        }
                    }
                } else {
                    item.exif_status = "skipped".to_string();
                }

                item.status = "completed".to_string();
                item.pipeline_step = "Completed".to_string();
                emit_item_and_job(app_ref, store_ref, job_id_ref, &item);
                push_log(
                    app_ref,
                    store_ref,
                    job_id_ref,
                    "success",
                    format!(
                        "Completed {} ({} keywords)",
                        item.output_filename,
                        item.keywords.len()
                    ),
                );
            });
        }
    });

    // Step 5: Auto-export CSVs & optional verified source cleanup
    let final_items: Vec<MetadataItem> = store
        .lock()
        .ok()
        .and_then(|g| {
            g.jobs
                .iter()
                .find(|j| j.id == job_id)
                .map(|j| j.items.clone())
        })
        .unwrap_or_default();

    let completed_total = final_items
        .iter()
        .filter(|i| i.status == "completed")
        .count();
    let was_cancelled = cancel_flag.load(Ordering::Relaxed);
    let mut csv_verified_ok = !settings.auto_export_csv || settings.export_platforms.is_empty();

    if completed_total > 0 && settings.auto_export_csv && !settings.export_platforms.is_empty() {
        match export_platform_csvs(&final_items, &settings, &settings.export_platforms, None) {
            Ok(summary) => {
                csv_verified_ok = summary.errors.is_empty() && summary.total_files_written > 0;
                push_log(
                    &app,
                    &store,
                    &job_id,
                    "success",
                    format!(
                        "Exported {} platform CSV file(s) to {}",
                        summary.total_files_written, summary.output_dir
                    ),
                );
                for err in summary.errors {
                    push_log(&app, &store, &job_id, "warning", err);
                }
            }
            Err(err) => {
                csv_verified_ok = false;
                push_log(
                    &app,
                    &store,
                    &job_id,
                    "warning",
                    format!("CSV export warning: {}", err),
                );
            }
        }
    }

    // Verified destructive source cleanup (skipped on Stop/Cancel or if copy/EXIF/CSV failed)
    if settings.move_processed_originals
        && settings.copy_to_output
        && !was_cancelled
        && csv_verified_ok
    {
        let mut removed_sources = 0usize;
        for it in &final_items {
            if it.status != "completed" {
                continue;
            }
            if settings.embed_exif && it.exif_status == "exif_failed" {
                continue;
            }
            let src = Path::new(&it.source_path);
            let dst = Path::new(&it.output_path);
            if !it.output_path.is_empty() && src != dst && dst.is_file() && src.is_file() {
                if fs::remove_file(src).is_ok() {
                    removed_sources += 1;
                }
            }
        }
        if removed_sources > 0 {
            push_log(
                &app,
                &store,
                &job_id,
                "info",
                format!("Cleaned up {} verified source file(s).", removed_sources),
            );
        }
    }

    let final_status = if was_cancelled {
        "cancelled"
    } else {
        "completed"
    };
    finish_job(&app, &store, &running_flag, &job_id, final_status);
}

fn finish_job<R: Runtime>(
    app: &AppHandle<R>,
    store: &Arc<std::sync::Mutex<MetadataStoreInner>>,
    running_flag: &Arc<AtomicBool>,
    job_id: &str,
    status: &str,
) {
    let job_snap = if let Ok(mut guard) = store.lock() {
        if let Some(job) = guard.jobs.iter_mut().find(|j| j.id == job_id) {
            job.status = status.to_string();
            job.finished_at = Some(chrono::Utc::now().to_rfc3339());
            job.completed_count = job.items.iter().filter(|i| i.status == "completed").count();
            job.failed_count = job.items.iter().filter(|i| i.status == "failed").count();
            job.skipped_count = job.items.iter().filter(|i| i.status == "skipped").count();
            let snap = job.clone();
            let _ = persist_state_snapshot(&guard);
            Some(snap)
        } else {
            None
        }
    } else {
        None
    };

    running_flag.store(false, Ordering::SeqCst);

    let _ = app.emit(
        METADATA_EVENT,
        MetadataEventPayload {
            kind: "job_done".to_string(),
            job_id: job_id.to_string(),
            item: None,
            job: job_snap,
            log: None,
        },
    );
}
