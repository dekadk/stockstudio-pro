//! Authoritative provider presets, microstock category tables, and prompt builder
//! for StockStudio Pro Metadata.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderPreset {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub requires_api_key: bool,
    pub supports_custom_url: bool,
    pub is_custom: bool,
}

pub fn list_provider_presets() -> Vec<ProviderPreset> {
    vec![
        ProviderPreset {
            id: "gemini".to_string(),
            name: "Gemini".to_string(),
            base_url: "https://generativelanguage.googleapis.com/v1beta/openai/".to_string(),
            requires_api_key: true,
            supports_custom_url: false,
            is_custom: false,
        },
        ProviderPreset {
            id: "openai".to_string(),
            name: "OpenAI".to_string(),
            base_url: "https://api.openai.com/v1".to_string(),
            requires_api_key: true,
            supports_custom_url: false,
            is_custom: false,
        },
        ProviderPreset {
            id: "openrouter".to_string(),
            name: "OpenRouter".to_string(),
            base_url: "https://openrouter.ai/api/v1".to_string(),
            requires_api_key: true,
            supports_custom_url: false,
            is_custom: false,
        },
        ProviderPreset {
            id: "koboillm".to_string(),
            name: "KoboiLLM".to_string(),
            base_url: "https://api.koboillm.com/v1".to_string(),
            requires_api_key: true,
            supports_custom_url: false,
            is_custom: false,
        },
        ProviderPreset {
            id: "aivene".to_string(),
            name: "Aivene".to_string(),
            base_url: "https://api.aivene.com/v1".to_string(),
            requires_api_key: true,
            supports_custom_url: false,
            is_custom: false,
        },
        ProviderPreset {
            id: "custom".to_string(),
            name: "Custom".to_string(),
            base_url: String::new(),
            requires_api_key: false,
            supports_custom_url: true,
            is_custom: true,
        },
    ]
}

pub fn resolve_provider_base_url(provider: &str, custom_base_url: &str) -> Result<String, String> {
    let key = provider.trim().to_lowercase();
    for preset in list_provider_presets() {
        if preset.id == key || preset.name.to_lowercase() == key {
            if preset.is_custom {
                let cleaned = custom_base_url.trim();
                if cleaned.is_empty() {
                    return Err("Custom provider requires a valid Endpoint Base URL.".to_string());
                }
                return Ok(cleaned.trim_end_matches('/').to_string());
            }
            return Ok(preset.base_url.trim_end_matches('/').to_string());
        }
    }
    Err(format!("Unsupported AI provider '{}'.", provider))
}

pub fn normalize_provider_name(provider: &str) -> String {
    let key = provider.trim().to_lowercase();
    for preset in list_provider_presets() {
        if preset.id == key || preset.name.to_lowercase() == key {
            return preset.name;
        }
    }
    "Gemini".to_string()
}

/// Authoritative Adobe Stock CSV category IDs (1..21).
pub const ADOBE_STOCK_CATEGORIES: &[(&str, &str)] = &[
    ("1", "Animals"),
    ("2", "Buildings and Architecture"),
    ("3", "Business"),
    ("4", "Drinks"),
    ("5", "The Environment"),
    ("6", "States of Mind"),
    ("7", "Food"),
    ("8", "Graphic Resources"),
    ("9", "Hobbies and Leisure"),
    ("10", "Industry"),
    ("11", "Landscapes"),
    ("12", "Lifestyle"),
    ("13", "People"),
    ("14", "Plants and Flowers"),
    ("15", "Culture and Religion"),
    ("16", "Science"),
    ("17", "Social Issues"),
    ("18", "Sports"),
    ("19", "Technology"),
    ("20", "Transport"),
    ("21", "Travel"),
];

pub const ADOBE_STOCK_DOM_TO_CSV_ID: &[(&str, &str)] = &[
    ("10001", "1"),
    ("10092", "2"),
    ("10162", "3"),
    ("10209", "4"),
    ("10235", "5"),
    ("10255", "6"),
    ("10283", "7"),
    ("10432", "8"),
    ("10486", "9"),
    ("10556", "10"),
    ("10584", "11"),
    ("10631", "12"),
    ("10683", "13"),
    ("10733", "14"),
    ("10778", "15"),
    ("10797", "16"),
    ("10834", "17"),
    ("10868", "18"),
    ("10927", "19"),
    ("10958", "20"),
    ("10988", "21"),
];

pub const SHUTTERSTOCK_IMAGE_CATEGORIES: &[&str] = &[
    "Abstract",
    "Animals/Wildlife",
    "Arts",
    "Backgrounds/Textures",
    "Beauty/Fashion",
    "Buildings/Landmarks",
    "Business/Finance",
    "Celebrities",
    "Education",
    "Food and drink",
    "Healthcare/Medical",
    "Holidays",
    "Industrial",
    "Interiors",
    "Miscellaneous",
    "Nature",
    "Objects",
    "Parks/Outdoor",
    "People",
    "Religion",
    "Science",
    "Signs/Symbols",
    "Sports/Recreation",
    "Technology",
    "Transportation",
    "Vintage",
];

pub const SHUTTERSTOCK_VIDEO_CATEGORIES: &[&str] = &[
    "Animals/Wildlife",
    "Arts",
    "Backgrounds/Textures",
    "Buildings/Landmarks",
    "Business/Finance",
    "Education",
    "Food and drink",
    "Healthcare/Medical",
    "Holidays",
    "Industrial",
    "Nature",
    "Objects",
    "People",
    "Religion",
    "Science",
    "Signs/Symbols",
    "Sports/Recreation",
    "Technology",
    "Transportation",
];

pub const FORBIDDEN_KEYWORDS: &[&str] = &[
    "best",
    "top",
    "isolated",
    "white background",
    "no people",
    "copy space",
    "copyspace",
    "trademark",
    "brand",
];

#[derive(Debug, Clone)]
pub struct PromptBounds {
    pub title_min_words: usize,
    pub title_max_chars: usize,
    pub desc_min_words: usize,
    pub desc_max_chars: usize,
}

#[derive(Debug, Clone)]
pub struct PromptConfig {
    pub priority: String,
    pub title_min_words: usize,
    pub title_max_chars: usize,
    pub desc_min_words: usize,
    pub desc_max_chars: usize,
    pub keyword_count: usize,
    pub custom_instruction: String,
    pub inject_keywords: String,
    pub filename_context: Option<String>,
    pub is_png: bool,
    pub is_video: bool,
    pub is_vector: bool,
    pub auto_category: bool,
    pub auto_detect_mature_nudity: bool,
    pub language: String,
}

pub fn normalize_priority(priority: &str) -> &'static str {
    match priority.trim().to_lowercase().as_str() {
        "balanced" => "Balanced",
        "less" | "fast" => "Less",
        "custom" => "Custom",
        _ => "Detailed",
    }
}

/// Extract human-readable descriptive context from a filename while skipping
/// meaningless camera prefixes, dates, copy counters, and random hashes.
pub fn extract_smart_filename_context(filename: &str) -> Option<String> {
    let stem = std::path::Path::new(filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(filename);

    const NOISE_TOKENS: &[&str] = &[
        "img",
        "dsc",
        "dcim",
        "pxl",
        "vid",
        "mov",
        "pic",
        "photo",
        "image",
        "file",
        "asset",
        "copy",
        "final",
        "edit",
        "edited",
        "export",
        "output",
        "untitled",
        "whatsapp",
        "screenshot",
        "screen",
        "shot",
        "adobe",
        "stock",
        "vector",
        "eps",
        "svg",
        "png",
        "jpg",
        "jpeg",
        "mp4",
    ];

    let mut meaningful = Vec::new();
    for raw_tok in stem.split(|c: char| !c.is_alphanumeric()) {
        let tok = raw_tok.trim();
        if tok.len() < 2 {
            continue;
        }
        // Skip pure numeric tokens (dates, counters, timestamps)
        if tok.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        // Skip hex-looking hashes >= 6 chars with digits
        let has_digit = tok.chars().any(|c| c.is_ascii_digit());
        if tok.len() >= 6 && has_digit && tok.chars().all(|c| c.is_ascii_hexdigit()) {
            continue;
        }
        let lower = tok.to_lowercase();
        if NOISE_TOKENS.contains(&lower.as_str()) {
            continue;
        }
        // Skip camera-like prefix+digits e.g. "img1234", "dsc0045", "v01"
        let alpha_prefix: String = lower
            .chars()
            .take_while(|c| c.is_ascii_alphabetic())
            .collect();
        let rest = &lower[alpha_prefix.len()..];
        if !rest.is_empty()
            && rest.chars().all(|c| c.is_ascii_digit())
            && (alpha_prefix.len() <= 3 || NOISE_TOKENS.contains(&alpha_prefix.as_str()))
        {
            continue;
        }
        meaningful.push(tok.to_string());
    }

    if meaningful.is_empty() {
        return None;
    }
    let joined = meaningful.join(" ");
    if joined.len() < 3 {
        None
    } else {
        Some(joined)
    }
}

pub fn resolve_prompt_bounds(cfg: &PromptConfig) -> PromptBounds {
    let norm = normalize_priority(&cfg.priority);
    let (def_tmin, def_tmax, def_dmin, def_dmax) = match norm {
        "Balanced" => (5, 165, 5, 165),
        "Less" => (4, 150, 4, 150),
        _ => (6, 180, 6, 180),
    };
    if norm == "Custom" {
        PromptBounds {
            title_min_words: if cfg.title_min_words > 0 {
                cfg.title_min_words
            } else {
                def_tmin
            },
            title_max_chars: if cfg.title_max_chars > 0 {
                cfg.title_max_chars
            } else {
                def_tmax
            },
            desc_min_words: if cfg.desc_min_words > 0 {
                cfg.desc_min_words
            } else {
                def_dmin
            },
            desc_max_chars: if cfg.desc_max_chars > 0 {
                cfg.desc_max_chars
            } else {
                def_dmax
            },
        }
    } else {
        PromptBounds {
            title_min_words: def_tmin,
            title_max_chars: def_tmax,
            desc_min_words: def_dmin,
            desc_max_chars: def_dmax,
        }
    }
}

pub fn build_metadata_prompt(cfg: &PromptConfig) -> (String, String) {
    let bounds = resolve_prompt_bounds(cfg);
    let target_kw = cfg.keyword_count.clamp(5, 50);
    let request_kw = target_kw + 5;
    let forbidden_list = FORBIDDEN_KEYWORDS
        .iter()
        .map(|k| format!("\"{}\"", k))
        .collect::<Vec<_>>()
        .join(", ");

    let lang = cfg.language.trim();
    let lang_rule = if !lang.is_empty() && !lang.eq_ignore_ascii_case("en") {
        format!(
            "\n6. TARGET LANGUAGE: Generate title, description, and keywords strictly in language '{}'.",
            lang
        )
    } else {
        String::new()
    };

    let system_prompt = format!(
        "You are a world-class microstock contributor SEO specialist and commercial metadata optimizer.\n\
        Your objective is to generate accurate, commercially viable, and high-converting stock metadata.\n\n\
        Universal Microstock Rules:\n\
        1. COMMERCIAL VIABILITY: Focus on commercial buyers, searchable concepts, and precise visual details.\n\
        2. KEYWORDS COUNT: Generate approximately {request_kw} unique tags (aim for at least {target_kw} distinct usable keywords), \
        ordered strictly from most specific primary subject to broader contextual and conceptual tags.\n\
        3. KEYWORD DIVERSITY & BALANCE: Provide a balanced mix of single-word keywords and concise 2-word phrases \
        (e.g. \"railway station\", \"hot beverage\"). No tag may exceed 2 words, and avoid punctuation or symbols inside tags.\n\
        4. FORBIDDEN KEYWORDS: NEVER include spammy or prohibited terms such as {forbidden_list}, \
        or registered trademarks and brand names.\n\
        5. FORMATTING: Return strictly valid JSON matching the requested schema. \
        Do not wrap the response in markdown code fences or include explanatory prose.{lang_rule}"
    );

    let (asset_label, intro, ss_categories) = if cfg.is_video {
        (
            "VIDEO",
            "Analyze all provided video frames comprehensively as a continuous scene and produce commercial video metadata.",
            SHUTTERSTOCK_VIDEO_CATEGORIES,
        )
    } else if cfg.is_png {
        (
            "PNG",
            "Analyze ONLY the main isolated subject of this image (ignore the plain or transparent background).",
            SHUTTERSTOCK_IMAGE_CATEGORIES,
        )
    } else if cfg.is_vector {
        (
            "VECTOR",
            "Analyze this vector artwork/illustration and produce commercial microstock metadata describing subject, style, and concept.",
            SHUTTERSTOCK_IMAGE_CATEGORIES,
        )
    } else {
        (
            "IMAGE",
            "Analyze the entire image accurately and produce production-ready commercial stock metadata.",
            SHUTTERSTOCK_IMAGE_CATEGORIES,
        )
    };

    let mut guidance_parts = Vec::new();
    let custom_text = cfg.custom_instruction.trim();
    if !custom_text.is_empty() {
        guidance_parts.push(format!(
            "AI Guidance (prioritize user context and instructions while keeping the JSON schema intact):\n\"{}\"",
            custom_text
        ));
    }
    let inject_text = cfg.inject_keywords.trim();
    if !inject_text.is_empty() {
        guidance_parts.push(format!(
            "Contributor priority keywords (align concept and avoid redundant variants of these): {}",
            inject_text
        ));
    }
    if let Some(fname_hint) = cfg
        .filename_context
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        guidance_parts.push(format!(
            "Filename context hint (use ONLY if it matches what is visually present in the asset; never copy camera codes or file extensions): \"{}\"",
            fname_hint
        ));
    }
    let guidance_section = if guidance_parts.is_empty() {
        String::new()
    } else {
        format!("\n\n{}", guidance_parts.join("\n\n"))
    };

    let category_rules = if cfg.auto_category {
        let adobe_list = ADOBE_STOCK_CATEGORIES
            .iter()
            .map(|(id, label)| format!("{}={}", id, label))
            .collect::<Vec<_>>()
            .join(", ");
        let ss_list = ss_categories.join(", ");
        format!(
            "\n- adobe_stock_category: Pick the single best Adobe Stock numeric ID from: {adobe_list}.\n\
             - shutterstock_category: Pick the single best exact Shutterstock category from: {ss_list}."
        )
    } else {
        String::new()
    };

    let safety_rules = if cfg.auto_detect_mature_nudity {
        "\n- is_mature_content: boolean (true only if the asset contains sexually suggestive, sensual, lingerie, or adult-oriented content).\n\
         - is_nudity: boolean (true only if the asset contains nudity or explicit exposed anatomy)."
    } else {
        ""
    };

    let mut schema_fields = vec![
        "  \"title\": \"Clear commercial title ending with a period.\"".to_string(),
        "  \"description\": \"Detailed commercial description of subject, style, mood, and concept.\"".to_string(),
        "  \"keywords\": [\"primary subject\", \"concept\", \"style\"]".to_string(),
    ];
    if cfg.auto_category {
        schema_fields.push("  \"adobe_stock_category\": \"8\"".to_string());
        schema_fields.push("  \"shutterstock_category\": \"Backgrounds/Textures\"".to_string());
    }
    if cfg.auto_detect_mature_nudity {
        schema_fields.push("  \"is_mature_content\": false".to_string());
        schema_fields.push("  \"is_nudity\": false".to_string());
    }

    let user_prompt = format!(
        "Asset Type: {asset_label}\n{intro}{guidance_section}\n\n\
        Strict Output Constraints:\n\
        - title: Minimum {tmin} words, maximum {tmax} characters (including spaces and trailing period). Must be descriptive, natural, and free of file extensions or spam words.\n\
        - description: Minimum {dmin} words, maximum {dmax} characters. Expand on visual details, composition, colors, and commercial use cases.\n\
        - keywords: Array of ~{request_kw} unique lowercase/natural strings (at least {target_kw} usable tags), max 2 words each, no commas or punctuation inside tags.{category_rules}{safety_rules}\n\n\
        Respond ONLY with raw JSON matching this schema:\n{{\n{}\n}}",
        schema_fields.join(",\n"),
        tmin = bounds.title_min_words,
        tmax = bounds.title_max_chars,
        dmin = bounds.desc_min_words,
        dmax = bounds.desc_max_chars,
    );

    (system_prompt, user_prompt)
}
