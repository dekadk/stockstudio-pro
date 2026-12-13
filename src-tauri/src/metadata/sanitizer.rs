//! Resilient LLM JSON extraction, keyword sanitization, smart clamping,
//! and Adobe Stock / Shutterstock category resolution.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::presets::{
    ADOBE_STOCK_CATEGORIES, ADOBE_STOCK_DOM_TO_CSV_ID, SHUTTERSTOCK_IMAGE_CATEGORIES,
    SHUTTERSTOCK_VIDEO_CATEGORIES,
};

const BANNED_TRADEMARK_KEYWORDS: &[&str] = &[
    "apple",
    "iphone",
    "ipad",
    "nike",
    "adidas",
    "disney",
    "lego",
    "coca-cola",
    "coca cola",
    "pepsi",
    "google",
    "microsoft",
];

const BANNED_GENERAL_KEYWORDS: &[&str] = &[
    "isolated",
    "white background",
    "no people",
    "copy space",
    "copyspace",
    "best",
    "top",
    "high quality",
    "trademark",
    "brand",
];

const BANNED_FILETYPE_KEYWORDS: &[&str] = &[
    "vector",
    "vectors",
    "eps",
    "svg",
    "jpg",
    "jpeg",
    "png",
    "video",
    "footage",
    "photo",
    "image",
    "images",
    "clipart",
    "illustration",
];

const ABBREVIATIONS: &[&str] = &[
    "dr", "mr", "mrs", "ms", "prof", "sr", "jr", "st", "no", "vs", "inc", "ltd", "co", "corp",
    "fig", "vol", "approx", "etc", "e.g", "i.e",
];

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ParsedAiMetadata {
    pub title: String,
    pub description: String,
    pub keywords: Vec<String>,
    pub adobe_stock_category: String,
    pub shutterstock_category: String,
    pub is_mature_content: Option<bool>,
    pub is_nudity: Option<bool>,
}

/// Strip `<think>...</think>` / `<reasoning>...</reasoning>` blocks and markdown fences,
/// then parse the first balanced JSON object.
pub fn extract_json_object(raw: &str) -> Result<Value, String> {
    let mut cleaned = strip_tag_block(raw, "think");
    cleaned = strip_tag_block(&cleaned, "reasoning");
    let trimmed = cleaned.trim();

    // Strip markdown fences if present
    let unfenced = if trimmed.starts_with("```") {
        let without_open = trimmed
            .trim_start_matches("```json")
            .trim_start_matches("```JSON")
            .trim_start_matches("```")
            .trim_start();
        without_open
            .strip_suffix("```")
            .unwrap_or(without_open)
            .trim()
    } else {
        trimmed
    };

    if let Ok(val) = serde_json::from_str::<Value>(unfenced) {
        if val.is_object() {
            return Ok(val);
        }
    }

    // Balanced brace scan for embedded JSON
    if let Some(start) = unfenced.find('{') {
        let mut depth: i32 = 0;
        let mut in_string = false;
        let mut escaped = false;
        for (offset, ch) in unfenced[start..].char_indices() {
            if escaped {
                escaped = false;
                continue;
            }
            if ch == '\\' && in_string {
                escaped = true;
                continue;
            }
            if ch == '"' {
                in_string = !in_string;
                continue;
            }
            if !in_string {
                if ch == '{' {
                    depth += 1;
                } else if ch == '}' {
                    depth -= 1;
                    if depth == 0 {
                        let slice = &unfenced[start..=start + offset];
                        if let Ok(val) = serde_json::from_str::<Value>(slice) {
                            if val.is_object() {
                                return Ok(val);
                            }
                        }
                        break;
                    }
                }
            }
        }
    }

    Err("AI response did not contain a valid JSON metadata object.".to_string())
}

fn strip_tag_block(input: &str, tag: &str) -> String {
    let open = format!("<{}", tag);
    let close = format!("</{}>", tag);
    let mut out = input.to_string();
    loop {
        let lower = out.to_lowercase();
        let Some(start) = lower.find(&open) else {
            break;
        };
        if let Some(rel_end) = lower[start..].find(&close) {
            let end = start + rel_end + close.len();
            out.replace_range(start..end, "");
        } else {
            break;
        }
    }
    out
}

fn lookup_ci<'a>(obj: &'a serde_json::Map<String, Value>, aliases: &[&str]) -> Option<&'a Value> {
    for alias in aliases {
        for (k, v) in obj {
            if k.trim().eq_ignore_ascii_case(alias) {
                return Some(v);
            }
        }
    }
    None
}

fn value_to_bool(val: &Value) -> Option<bool> {
    match val {
        Value::Bool(b) => Some(*b),
        Value::Number(n) => n.as_i64().map(|v| v != 0),
        Value::String(s) => match s.trim().to_lowercase().as_str() {
            "true" | "yes" | "y" | "1" => Some(true),
            "false" | "no" | "n" | "0" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

pub fn normalize_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Clamp text cleanly at a sentence or word boundary without mid-word truncation.
pub fn smart_clamp(text: &str, max_limit: usize, ensure_trailing_period: bool) -> String {
    let cleaned = normalize_whitespace(text);
    if cleaned.is_empty() || max_limit == 0 {
        return String::new();
    }

    if ensure_trailing_period {
        if cleaned.ends_with('.') {
            if cleaned.chars().count() <= max_limit {
                return cleaned;
            }
        } else if cleaned.chars().count() + 1 <= max_limit {
            return format!("{}.", cleaned);
        }
    } else if cleaned.chars().count() <= max_limit {
        return cleaned;
    }

    let budget = if ensure_trailing_period {
        max_limit.saturating_sub(1)
    } else {
        max_limit
    };
    if budget == 0 {
        return String::new();
    }

    let prefix: String = cleaned.chars().take(budget).collect();

    // Try sentence boundary >= 60% of budget
    let min_sentence = (budget * 3) / 5;
    if let Some(pos) = prefix.rfind('.') {
        let char_len = prefix[..=pos].chars().count();
        if char_len >= min_sentence && !is_abbreviation(&prefix[..pos]) {
            let candidate = prefix[..=pos].trim().to_string();
            return if ensure_trailing_period && !candidate.ends_with('.') {
                format!("{}.", candidate)
            } else {
                candidate
            };
        }
    }

    // Fall back to last word boundary
    let cut = match prefix.rfind(char::is_whitespace) {
        Some(idx) if idx > 0 => {
            prefix[..idx].trim_end_matches(|c: char| matches!(c, ',' | ';' | ':' | '-' | ' '))
        }
        _ => prefix.trim_end_matches(|c: char| matches!(c, ',' | ';' | ':' | '-' | ' ')),
    };

    let final_str = cut.trim();
    if final_str.is_empty() {
        return String::new();
    }
    if ensure_trailing_period && !final_str.ends_with('.') {
        format!("{}.", final_str)
    } else {
        final_str.to_string()
    }
}

fn is_abbreviation(before_dot: &str) -> bool {
    let token = before_dot
        .rsplit(|c: char| !c.is_ascii_alphabetic() && c != '.')
        .next()
        .unwrap_or("")
        .to_lowercase();
    if token.len() == 1 {
        return true;
    }
    ABBREVIATIONS.contains(&token.as_str())
}

pub fn sanitize_title(raw: &str, max_chars: usize) -> String {
    let cleaned = raw
        .replace(['\r', '\n', '\t'], " ")
        .replace('"', "")
        .replace('*', "");
    smart_clamp(&cleaned, max_chars.clamp(40, 200), true)
}

pub fn sanitize_description(raw: &str, max_chars: usize) -> String {
    let cleaned = raw
        .replace(['\r', '\n', '\t'], " ")
        .replace('"', "")
        .replace('*', "");
    smart_clamp(&cleaned, max_chars.clamp(40, 2000), false)
}

fn contains_banned_term(tag_lower: &str, banned: &[&str]) -> bool {
    for term in banned {
        if tag_lower == *term {
            return true;
        }
        // Check word-boundary presence
        let words: Vec<&str> = tag_lower.split_whitespace().collect();
        if !term.contains(' ') && !term.contains('-') {
            if words.iter().any(|w| w.trim_matches('-') == *term) {
                return true;
            }
        } else if tag_lower.contains(term) {
            return true;
        }
    }
    false
}

/// Sanitize, deduplicate (case-insensitive preserving first-seen casing & spaces),
/// prepend contributor `inject_keywords`, and cap to `target_count`.
pub fn sanitize_keywords(
    raw_keywords: &[String],
    inject_keywords: &str,
    target_count: usize,
) -> Vec<String> {
    let cap = target_count.clamp(1, 50);
    let mut seen: HashSet<String> = HashSet::new();
    let mut result: Vec<String> = Vec::with_capacity(cap);

    let mut push_tag = |raw: &str, allow_filetype: bool| {
        if result.len() >= cap {
            return;
        }
        let cleaned: String = raw
            .chars()
            .map(|c| {
                if c.is_alphanumeric() || c == ' ' || c == '-' {
                    c
                } else {
                    ' '
                }
            })
            .collect();
        let norm = normalize_whitespace(&cleaned);
        if norm.len() < 2 || norm.len() > 64 {
            return;
        }
        let lower = norm.to_lowercase();
        if contains_banned_term(&lower, BANNED_TRADEMARK_KEYWORDS) {
            return;
        }
        if !allow_filetype
            && (contains_banned_term(&lower, BANNED_GENERAL_KEYWORDS)
                || contains_banned_term(&lower, BANNED_FILETYPE_KEYWORDS))
        {
            return;
        }
        if seen.insert(lower) {
            result.push(norm);
        }
    };

    // Priority injected keywords first (contributor-explicit)
    for part in inject_keywords.split(|c| c == ',' || c == ';' || c == '\n') {
        let trimmed = part.trim();
        if !trimmed.is_empty() {
            push_tag(trimmed, true);
        }
    }

    for kw in raw_keywords {
        for part in kw.split(',') {
            let trimmed = part.trim();
            if !trimmed.is_empty() {
                push_tag(trimmed, false);
            }
        }
    }

    result
}

pub fn parse_ai_metadata_response(
    raw_response: &str,
    title_max_chars: usize,
    desc_max_chars: usize,
    keyword_count: usize,
    inject_keywords: &str,
    is_video: bool,
    auto_category: bool,
) -> Result<ParsedAiMetadata, String> {
    let val = extract_json_object(raw_response)?;
    let obj = val
        .as_object()
        .ok_or_else(|| "Metadata JSON root must be an object.".to_string())?;

    let raw_title = lookup_ci(obj, &["title", "headline", "objectname"])
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let raw_desc = lookup_ci(obj, &["description", "caption", "desc"])
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let mut raw_kws: Vec<String> = Vec::new();
    if let Some(kw_val) = lookup_ci(obj, &["keywords", "tags", "tag_list"]) {
        match kw_val {
            Value::Array(arr) => {
                for item in arr {
                    if let Some(s) = item.as_str() {
                        raw_kws.push(s.to_string());
                    }
                }
            }
            Value::String(s) => {
                for part in s.split(',') {
                    if !part.trim().is_empty() {
                        raw_kws.push(part.trim().to_string());
                    }
                }
            }
            _ => {}
        }
    }

    let title = sanitize_title(
        if raw_title.trim().is_empty() {
            raw_desc
        } else {
            raw_title
        },
        title_max_chars,
    );
    let description = sanitize_description(
        if raw_desc.trim().is_empty() {
            &title
        } else {
            raw_desc
        },
        desc_max_chars,
    );
    let keywords = sanitize_keywords(&raw_kws, inject_keywords, keyword_count);

    if title.is_empty() && keywords.is_empty() {
        return Err("AI returned empty title and keywords.".to_string());
    }

    let raw_adobe = lookup_ci(
        obj,
        &[
            "adobe_stock_category",
            "as_category",
            "adobestock_category",
            "category",
        ],
    )
    .map(|v| match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    })
    .unwrap_or_default();

    let raw_ss = lookup_ci(obj, &["shutterstock_category", "ss_category", "category_1"])
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let adobe_stock_category = if auto_category {
        resolve_adobe_stock_category(&raw_adobe, &title, &description, &keywords)
    } else {
        String::new()
    };
    let shutterstock_category = if auto_category {
        resolve_shutterstock_category(raw_ss, &title, &description, &keywords, is_video)
    } else {
        String::new()
    };

    let is_mature_content = lookup_ci(
        obj,
        &[
            "is_mature_content",
            "mature_content",
            "shutterstock_mature",
            "is_mature",
        ],
    )
    .and_then(value_to_bool);

    let is_nudity =
        lookup_ci(obj, &["is_nudity", "nudity", "depositphotos_nudity"]).and_then(value_to_bool);

    Ok(ParsedAiMetadata {
        title,
        description,
        keywords,
        adobe_stock_category,
        shutterstock_category,
        is_mature_content,
        is_nudity,
    })
}

pub fn normalize_adobe_stock_category(raw: &str) -> String {
    let text = raw.trim();
    if text.is_empty() {
        return String::new();
    }
    if ADOBE_STOCK_CATEGORIES.iter().any(|(id, _)| *id == text) {
        return text.to_string();
    }
    if let Some((_, csv_id)) = ADOBE_STOCK_DOM_TO_CSV_ID
        .iter()
        .find(|(dom, _)| *dom == text)
    {
        return (*csv_id).to_string();
    }
    let lower = text.to_lowercase();
    for (id, label) in ADOBE_STOCK_CATEGORIES {
        let lbl = label.to_lowercase();
        if lower == lbl || lower == lbl.replace(" and ", " & ") {
            return (*id).to_string();
        }
    }
    // Leading numeric prefix like "8 - Graphic Resources"
    let leading_digits: String = text.chars().take_while(|c| c.is_ascii_digit()).collect();
    if !leading_digits.is_empty() {
        if ADOBE_STOCK_CATEGORIES
            .iter()
            .any(|(id, _)| *id == leading_digits)
        {
            return leading_digits;
        }
        if let Some((_, csv_id)) = ADOBE_STOCK_DOM_TO_CSV_ID
            .iter()
            .find(|(dom, _)| *dom == leading_digits)
        {
            return (*csv_id).to_string();
        }
    }
    String::new()
}

pub fn resolve_adobe_stock_category(
    ai_raw: &str,
    title: &str,
    description: &str,
    keywords: &[String],
) -> String {
    let norm = normalize_adobe_stock_category(ai_raw);
    if !norm.is_empty() {
        return norm;
    }

    const SEEDS: &[(&str, &[&str])] = &[
        (
            "1",
            &[
                "animal", "wildlife", "pet", "dog", "cat", "bird", "fish", "insect",
            ],
        ),
        (
            "2",
            &[
                "building",
                "architecture",
                "house",
                "skyscraper",
                "tower",
                "bridge",
            ],
        ),
        (
            "3",
            &[
                "business",
                "office",
                "work",
                "corporate",
                "meeting",
                "finance",
            ],
        ),
        (
            "4",
            &[
                "drink", "beverage", "cocktail", "coffee", "tea", "wine", "juice",
            ],
        ),
        (
            "5",
            &[
                "environment",
                "nature",
                "ecology",
                "sustainability",
                "climate",
            ],
        ),
        (
            "6",
            &["mind", "emotion", "feeling", "psychology", "mental", "mood"],
        ),
        (
            "7",
            &[
                "food",
                "meal",
                "cuisine",
                "dish",
                "cooking",
                "restaurant",
                "chef",
            ],
        ),
        (
            "8",
            &[
                "graphic",
                "design",
                "abstract",
                "pattern",
                "texture",
                "background",
                "wallpaper",
            ],
        ),
        (
            "9",
            &[
                "hobby",
                "leisure",
                "recreation",
                "entertainment",
                "game",
                "fun",
            ],
        ),
        (
            "10",
            &[
                "industry",
                "factory",
                "manufacturing",
                "machinery",
                "industrial",
            ],
        ),
        (
            "11",
            &[
                "landscape",
                "scenery",
                "mountain",
                "sea",
                "beach",
                "sky",
                "panorama",
            ],
        ),
        (
            "12",
            &["lifestyle", "living", "home", "family", "domestic", "daily"],
        ),
        (
            "13",
            &[
                "people", "person", "human", "man", "woman", "child", "portrait",
            ],
        ),
        (
            "14",
            &[
                "plant",
                "flower",
                "tree",
                "garden",
                "botanical",
                "floral",
                "leaf",
                "forest",
            ],
        ),
        (
            "15",
            &[
                "culture",
                "religion",
                "tradition",
                "ritual",
                "ceremony",
                "faith",
            ],
        ),
        (
            "16",
            &[
                "science",
                "research",
                "laboratory",
                "experiment",
                "innovation",
            ],
        ),
        (
            "17",
            &["social", "issue", "society", "community", "political"],
        ),
        (
            "18",
            &["sport", "athletic", "fitness", "exercise", "competition"],
        ),
        (
            "19",
            &[
                "technology",
                "digital",
                "computer",
                "electronic",
                "device",
                "tech",
            ],
        ),
        (
            "20",
            &[
                "transport",
                "vehicle",
                "car",
                "train",
                "airplane",
                "ship",
                "traffic",
            ],
        ),
        (
            "21",
            &[
                "travel",
                "tourism",
                "vacation",
                "holiday",
                "trip",
                "destination",
            ],
        ),
    ];

    score_weighted(SEEDS, title, description, keywords, "8")
}

pub fn normalize_shutterstock_category(raw: &str, is_video: bool) -> String {
    let text = raw.trim();
    if text.is_empty() {
        return String::new();
    }
    let lower = text.to_lowercase();
    let canonical = match lower.as_str() {
        "the arts" => "arts",
        "sports/recreaction" => "sports/recreation",
        other => other,
    };
    let list = if is_video {
        SHUTTERSTOCK_VIDEO_CATEGORIES
    } else {
        SHUTTERSTOCK_IMAGE_CATEGORIES
    };
    for cat in list {
        if cat.eq_ignore_ascii_case(canonical) {
            return (*cat).to_string();
        }
    }
    String::new()
}

pub fn resolve_shutterstock_category(
    ai_raw: &str,
    title: &str,
    description: &str,
    keywords: &[String],
    is_video: bool,
) -> String {
    let norm = normalize_shutterstock_category(ai_raw, is_video);
    if !norm.is_empty() {
        return norm;
    }

    const SEEDS: &[(&str, &[&str])] = &[
        ("Abstract", &["abstract", "geometric", "minimal", "shape"]),
        (
            "Animals/Wildlife",
            &["animal", "wildlife", "pet", "dog", "cat", "bird", "fish"],
        ),
        (
            "Arts",
            &[
                "art",
                "painting",
                "drawing",
                "sculpture",
                "artistic",
                "creative",
            ],
        ),
        (
            "Backgrounds/Textures",
            &["background", "texture", "pattern", "surface", "wallpaper"],
        ),
        (
            "Beauty/Fashion",
            &["beauty", "fashion", "cosmetic", "makeup", "model", "style"],
        ),
        (
            "Buildings/Landmarks",
            &["building", "landmark", "architecture", "monument", "tower"],
        ),
        (
            "Business/Finance",
            &["business", "finance", "office", "corporate", "meeting"],
        ),
        ("Celebrities", &["celebrity", "famous", "star", "performer"]),
        (
            "Education",
            &["education", "school", "classroom", "student", "learning"],
        ),
        (
            "Food and drink",
            &["food", "drink", "meal", "beverage", "coffee", "cooking"],
        ),
        (
            "Healthcare/Medical",
            &["health", "medical", "doctor", "hospital", "medicine"],
        ),
        (
            "Holidays",
            &["holiday", "celebration", "festival", "christmas", "party"],
        ),
        (
            "Industrial",
            &[
                "industrial",
                "industry",
                "factory",
                "machinery",
                "construction",
            ],
        ),
        (
            "Interiors",
            &["interior", "room", "furniture", "house", "apartment"],
        ),
        (
            "Nature",
            &[
                "nature",
                "natural",
                "landscape",
                "scenic",
                "mountain",
                "forest",
                "flower",
            ],
        ),
        (
            "Objects",
            &["object", "item", "product", "tool", "equipment"],
        ),
        ("Parks/Outdoor", &["park", "outdoor", "garden", "lawn"]),
        (
            "People",
            &[
                "people", "person", "human", "man", "woman", "child", "portrait",
            ],
        ),
        (
            "Religion",
            &["religion", "religious", "faith", "spiritual", "ceremony"],
        ),
        (
            "Science",
            &[
                "science",
                "scientific",
                "research",
                "laboratory",
                "chemistry",
            ],
        ),
        (
            "Signs/Symbols",
            &["sign", "symbol", "icon", "emblem", "badge"],
        ),
        (
            "Sports/Recreation",
            &["sport", "recreation", "fitness", "exercise", "athlete"],
        ),
        (
            "Technology",
            &["technology", "tech", "digital", "computer", "electronic"],
        ),
        (
            "Transportation",
            &["transportation", "vehicle", "car", "train", "airplane"],
        ),
        (
            "Vintage",
            &["vintage", "retro", "antique", "classic", "nostalgic"],
        ),
    ];

    let allowed = if is_video {
        SHUTTERSTOCK_VIDEO_CATEGORIES
    } else {
        SHUTTERSTOCK_IMAGE_CATEGORIES
    };
    let filtered: Vec<(&str, &[&str])> = SEEDS
        .iter()
        .copied()
        .filter(|(cat, _)| allowed.contains(cat))
        .collect();
    let fallback = if is_video {
        "Nature"
    } else {
        "Backgrounds/Textures"
    };
    score_weighted(&filtered, title, description, keywords, fallback)
}

fn score_weighted(
    candidates: &[(&str, &[&str])],
    title: &str,
    description: &str,
    keywords: &[String],
    fallback: &str,
) -> String {
    let title_l = title.to_lowercase();
    let desc_l = description.to_lowercase();
    let kws_l: Vec<String> = keywords.iter().map(|k| k.to_lowercase()).collect();

    let mut best_cat = fallback;
    let mut best_score = 0usize;

    for (cat, seeds) in candidates {
        let mut score = 0usize;
        for kw in &kws_l {
            if seeds.iter().any(|s| kw.contains(s)) {
                score += 3;
            }
        }
        if seeds.iter().any(|s| title_l.contains(s)) {
            score += 5;
        }
        if seeds.iter().any(|s| desc_l.contains(s)) {
            score += 1;
        }
        if score > best_score {
            best_score = score;
            best_cat = cat;
        }
    }

    best_cat.to_string()
}
