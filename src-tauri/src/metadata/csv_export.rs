//! Authoritative 6-Platform Microstock CSV Exporter
//! (Adobe Stock, Shutterstock, 123RF, Vecteezy, Depositphotos, Miri Canvas).

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::sanitizer::smart_clamp;
use super::{MetadataItem, MetadataSettings};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlatformCsvResult {
    pub platform_id: String,
    pub label: String,
    pub filename: String,
    pub output_path: String,
    pub row_count: usize,
    pub written: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CsvExportSummary {
    pub output_dir: String,
    pub platforms: Vec<PlatformCsvResult>,
    pub total_files_written: usize,
    pub errors: Vec<String>,
}

pub fn platform_extension_supported(platform_id: &str, ext_no_dot: &str) -> bool {
    let e = ext_no_dot.trim_start_matches('.').to_lowercase();
    match platform_id {
        "adobe_stock" => matches!(
            e.as_str(),
            "ai" | "eps" | "svg" | "jpg" | "jpeg" | "png" | "mov" | "mp4" | "mpg" | "mpeg"
        ),
        "shutterstock" => matches!(
            e.as_str(),
            "eps" | "jpg" | "jpeg" | "tiff" | "tif" | "mov" | "mp4"
        ),
        "123rf" => matches!(
            e.as_str(),
            "eps" | "jpg" | "jpeg" | "mov" | "mp4" | "wmv" | "avi" | "m2ts"
        ),
        "vecteezy" => matches!(
            e.as_str(),
            "eps" | "jpg" | "jpeg" | "png" | "psd" | "mov" | "mp4"
        ),
        "depositphotos" => matches!(
            e.as_str(),
            "eps"
                | "ai"
                | "jpg"
                | "jpeg"
                | "png"
                | "mov"
                | "mp4"
                | "mpg"
                | "mpeg"
                | "avi"
                | "wmv"
                | "asf"
                | "dv"
                | "flv"
        ),
        "miricanvas" => matches!(e.as_str(), "svg" | "jpg" | "jpeg" | "png" | "mp4" | "gif"),
        _ => false,
    }
}

fn csv_escape_minimal(field: &str) -> String {
    let cleaned = field.replace(['\r', '\n'], " ");
    if cleaned.contains(',') || cleaned.contains('"') {
        format!("\"{}\"", cleaned.replace('"', "\"\""))
    } else {
        cleaned
    }
}

fn csv_quote_always(field: &str) -> String {
    let cleaned = field.replace(['\r', '\n'], " ");
    format!("\"{}\"", cleaned.replace('"', "\"\""))
}

fn format_shutterstock_editorial_date(iso_date: &str) -> Option<String> {
    let parts: Vec<&str> = iso_date.trim().split('-').collect();
    if parts.len() != 3 {
        return None;
    }
    let year: i32 = parts[0].parse().ok()?;
    let month: usize = parts[1].parse().ok()?;
    let day: u32 = parts[2].parse().ok()?;
    const MONTHS: &[&str] = &[
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
    ];
    let month_name = MONTHS.get(month.checked_sub(1)?)?;
    Some(format!("{} {} {}", month_name, day, year))
}

pub fn format_shutterstock_description(
    description: &str,
    editorial: bool,
    location: &str,
    iso_date: &str,
) -> String {
    let base = description.trim();
    if !editorial {
        return smart_clamp(base, 200, false);
    }
    let loc = location.trim();
    if loc.is_empty() {
        return smart_clamp(base, 200, false);
    }
    let Some(date_str) = format_shutterstock_editorial_date(iso_date) else {
        return smart_clamp(base, 200, false);
    };
    let prefix = format!("{} - {}: ", loc, date_str);
    if base.to_lowercase().starts_with(&prefix.to_lowercase()) {
        return smart_clamp(base, 200, false);
    }
    smart_clamp(&format!("{}{}", prefix, base), 200, false)
}

fn auto_miricanvas_content_type(ext: &str) -> &'static str {
    match ext.trim_start_matches('.').to_lowercase().as_str() {
        "svg" => "SVG element",
        "png" => "PNG element",
        "mp4" | "mov" => "Video",
        _ => "Photo",
    }
}

fn strip_extension(filename: &str) -> String {
    Path::new(filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(filename)
        .to_string()
}

fn item_export_filename(item: &MetadataItem) -> String {
    if !item.output_filename.trim().is_empty() {
        item.output_filename.clone()
    } else {
        item.filename.clone()
    }
}

pub fn export_platform_csvs(
    items: &[MetadataItem],
    settings: &MetadataSettings,
    selected_platforms: &[String],
    output_dir_override: Option<&str>,
) -> Result<CsvExportSummary, String> {
    let base_out = output_dir_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let root = PathBuf::from(settings.output_dir.trim());
            root.join("output_csv")
        });

    fs::create_dir_all(&base_out).map_err(|e| {
        format!(
            "Failed to create CSV output folder '{}': {}",
            base_out.display(),
            e
        )
    })?;

    let completed: Vec<&MetadataItem> =
        items.iter().filter(|it| it.status == "completed").collect();

    let platform_defs: &[(&str, &str, &str)] = &[
        ("adobe_stock", "Adobe Stock", "adobe_stock_export.csv"),
        ("shutterstock", "Shutterstock", "shutterstock_export.csv"),
        ("123rf", "123RF", "123rf_export.csv"),
        ("vecteezy", "Vecteezy", "vecteezy_export.csv"),
        ("depositphotos", "Depositphotos", "depositphotos_export.csv"),
        ("miricanvas", "Miri Canvas", "miri_canvas_export.csv"),
    ];

    let mut results = Vec::new();
    let mut errors = Vec::new();
    let mut written_count = 0usize;

    for (pid, label, filename) in platform_defs {
        if !selected_platforms.is_empty() && !selected_platforms.iter().any(|p| p == pid) {
            continue;
        }

        let eligible: Vec<&&MetadataItem> = completed
            .iter()
            .filter(|it| platform_extension_supported(pid, &it.extension))
            .collect();

        let target_path = base_out.join(filename);
        if eligible.is_empty() {
            results.push(PlatformCsvResult {
                platform_id: (*pid).to_string(),
                label: (*label).to_string(),
                filename: (*filename).to_string(),
                output_path: target_path.to_string_lossy().to_string(),
                row_count: 0,
                written: false,
                error: None,
            });
            continue;
        }

        let mut lines: Vec<String> = Vec::with_capacity(eligible.len() + 1);
        match *pid {
            "adobe_stock" => {
                lines.push("Filename,Title,Keywords,Category,Releases".to_string());
                for it in &eligible {
                    let fname = item_export_filename(it);
                    let title = smart_clamp(&it.title, 200, true);
                    let kws = it
                        .keywords
                        .iter()
                        .take(49)
                        .cloned()
                        .collect::<Vec<_>>()
                        .join(", ");
                    let cat = it.platform_meta.adobe_stock_category.clone();
                    let releases = it.platform_meta.adobe_releases.clone();
                    lines.push(format!(
                        "{},{},{},{},{}",
                        csv_escape_minimal(&fname),
                        csv_escape_minimal(&title),
                        csv_escape_minimal(&kws),
                        csv_escape_minimal(&cat),
                        csv_escape_minimal(&releases),
                    ));
                }
            }
            "shutterstock" => {
                lines.push(
                    "Filename,Description,Keywords,Categories,Editorial,Mature content,illustration"
                        .to_string(),
                );
                for it in &eligible {
                    let fname = item_export_filename(it);
                    let editorial = it
                        .platform_meta
                        .shutterstock_editorial
                        .eq_ignore_ascii_case("yes");
                    let loc = if !it
                        .platform_meta
                        .shutterstock_editorial_location
                        .trim()
                        .is_empty()
                    {
                        it.platform_meta.shutterstock_editorial_location.as_str()
                    } else {
                        settings.editorial_location.as_str()
                    };
                    let date = if !it
                        .platform_meta
                        .shutterstock_editorial_date
                        .trim()
                        .is_empty()
                    {
                        it.platform_meta.shutterstock_editorial_date.as_str()
                    } else {
                        settings.editorial_date.as_str()
                    };
                    let desc_src = if !it.description.trim().is_empty() {
                        &it.description
                    } else {
                        &it.title
                    };
                    let desc = format_shutterstock_description(desc_src, editorial, loc, date);
                    let kws = it
                        .keywords
                        .iter()
                        .take(50)
                        .cloned()
                        .collect::<Vec<_>>()
                        .join(", ");
                    let cat = it.platform_meta.shutterstock_category.clone();
                    let ed_str = if editorial { "yes" } else { "no" };
                    let mature = if it
                        .platform_meta
                        .shutterstock_mature
                        .eq_ignore_ascii_case("yes")
                    {
                        "yes"
                    } else {
                        "no"
                    };
                    let illus = if it
                        .platform_meta
                        .shutterstock_illustration
                        .eq_ignore_ascii_case("yes")
                    {
                        "yes"
                    } else {
                        "no"
                    };
                    lines.push(format!(
                        "{},{},{},{},{},{},{}",
                        csv_escape_minimal(&fname),
                        csv_escape_minimal(&desc),
                        csv_escape_minimal(&kws),
                        csv_escape_minimal(&cat),
                        ed_str,
                        mature,
                        illus,
                    ));
                }
            }
            "123rf" => {
                lines.push(
                    "oldfilename,\"123rf_filename\",\"description\",\"keywords\",\"country\""
                        .to_string(),
                );
                for it in &eligible {
                    let fname = item_export_filename(it);
                    let desc_src = if !it.description.trim().is_empty() {
                        &it.description
                    } else {
                        &it.title
                    };
                    let desc = smart_clamp(desc_src, 200, false);
                    let kws = it
                        .keywords
                        .iter()
                        .take(50)
                        .cloned()
                        .collect::<Vec<_>>()
                        .join(", ");
                    let country = if !it.platform_meta.country_123rf.trim().is_empty() {
                        it.platform_meta.country_123rf.trim()
                    } else if !settings.default_country_123rf.trim().is_empty() {
                        settings.default_country_123rf.trim()
                    } else {
                        "ID"
                    };
                    lines.push(format!(
                        "{},{},{},{},{}",
                        csv_escape_minimal(&fname),
                        csv_quote_always(""),
                        csv_quote_always(&desc),
                        csv_quote_always(&kws),
                        csv_quote_always(country),
                    ));
                }
            }
            "vecteezy" => {
                lines.push("Filename,Title,Description,Keywords,License,Id".to_string());
                for it in &eligible {
                    let fname = item_export_filename(it);
                    let title = smart_clamp(&it.title.replace(':', " -"), 200, true);
                    let desc_src = if !it.description.trim().is_empty() {
                        &it.description
                    } else {
                        &it.title
                    };
                    let desc = smart_clamp(desc_src, 200, false);
                    let kws = it
                        .keywords
                        .iter()
                        .map(|k| k.to_lowercase())
                        .filter(|k| k != "vector" && k != "vectors")
                        .take(50)
                        .collect::<Vec<_>>()
                        .join(", ");
                    let license = match it
                        .platform_meta
                        .vecteezy_license
                        .trim()
                        .to_lowercase()
                        .as_str()
                    {
                        "free" => "free",
                        "editorial" => "editorial",
                        _ => "pro",
                    };
                    lines.push(format!(
                        "{},{},{},{},{},",
                        csv_escape_minimal(&fname),
                        csv_escape_minimal(&title),
                        csv_escape_minimal(&desc),
                        csv_escape_minimal(&kws),
                        license,
                    ));
                }
            }
            "depositphotos" => {
                lines.push("Filename,description,Keywords,Nudity,Editorial".to_string());
                for it in &eligible {
                    let fname = item_export_filename(it);
                    let desc_src = if !it.description.trim().is_empty() {
                        &it.description
                    } else {
                        &it.title
                    };
                    let desc = smart_clamp(desc_src, 200, false);
                    let kws = it
                        .keywords
                        .iter()
                        .take(50)
                        .cloned()
                        .collect::<Vec<_>>()
                        .join(", ");
                    let nudity = if it
                        .platform_meta
                        .depositphotos_nudity
                        .eq_ignore_ascii_case("yes")
                    {
                        "yes"
                    } else {
                        "no"
                    };
                    let editorial = if it
                        .platform_meta
                        .depositphotos_editorial
                        .eq_ignore_ascii_case("yes")
                    {
                        "yes"
                    } else {
                        "no"
                    };
                    lines.push(format!(
                        "{},{},{},{},{}",
                        csv_escape_minimal(&fname),
                        csv_escape_minimal(&desc),
                        csv_escape_minimal(&kws),
                        nudity,
                        editorial,
                    ));
                }
            }
            "miricanvas" => {
                lines.push(
                    "fileName,\"uniqueId\",\"elementName\",\"keywords\",\"tier\",\"contentType\""
                        .to_string(),
                );
                for it in &eligible {
                    let stem = strip_extension(&item_export_filename(it));
                    let elem = smart_clamp(&it.title, 100, false);
                    let kws = it
                        .keywords
                        .iter()
                        .take(25)
                        .cloned()
                        .collect::<Vec<_>>()
                        .join(", ");
                    let tier = if it
                        .platform_meta
                        .miricanvas_tier
                        .eq_ignore_ascii_case("standard")
                    {
                        "Standard"
                    } else {
                        "Premium"
                    };
                    let ctype = if !it.platform_meta.miricanvas_content_type.trim().is_empty() {
                        it.platform_meta.miricanvas_content_type.as_str()
                    } else {
                        auto_miricanvas_content_type(&it.extension)
                    };
                    lines.push(format!(
                        "{},{},{},{},{},{}",
                        csv_escape_minimal(&stem),
                        csv_quote_always(""),
                        csv_quote_always(&elem),
                        csv_quote_always(&kws),
                        csv_quote_always(tier),
                        csv_quote_always(ctype),
                    ));
                }
            }
            _ => {}
        }

        let payload = format!("{}\r\n", lines.join("\r\n"));
        match fs::write(&target_path, payload.as_bytes()) {
            Ok(()) => {
                written_count += 1;
                results.push(PlatformCsvResult {
                    platform_id: (*pid).to_string(),
                    label: (*label).to_string(),
                    filename: (*filename).to_string(),
                    output_path: target_path.to_string_lossy().to_string(),
                    row_count: eligible.len(),
                    written: true,
                    error: None,
                });
            }
            Err(e) => {
                let msg = format!(
                    "Could not write '{}' (is it open in Excel?): {}",
                    filename, e
                );
                errors.push(msg.clone());
                results.push(PlatformCsvResult {
                    platform_id: (*pid).to_string(),
                    label: (*label).to_string(),
                    filename: (*filename).to_string(),
                    output_path: target_path.to_string_lossy().to_string(),
                    row_count: eligible.len(),
                    written: false,
                    error: Some(msg),
                });
            }
        }
    }

    Ok(CsvExportSummary {
        output_dir: base_out.to_string_lossy().to_string(),
        platforms: results,
        total_files_written: written_count,
        errors,
    })
}
