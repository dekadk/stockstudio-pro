//! On-demand external CLI tool discovery, verified installation, and execution
//! for StockStudio Pro Metadata (`ExifTool`, `Ghostscript`, `FFmpeg`).
//!
//! All managed binaries are stored strictly inside:
//! `%LOCALAPPDATA%\StockStudioPro\tools\<tool>\`

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Runtime};

use super::sanitizer::smart_clamp;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const METADATA_DEP_PROGRESS_EVENT: &str = "stockstudio-metadata-dep-progress";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExternalToolInfo {
    pub id: String,
    pub name: String,
    pub purpose: String,
    pub installed: bool,
    pub path: Option<String>,
    pub source: String,
    pub version: String,
    pub target_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DepProgressPayload {
    pub tool_id: String,
    pub status: String, // connecting | downloading | verifying | extracting | installed | error
    pub percent: u8,
    pub detail: String,
    pub error: Option<String>,
}

struct ToolDownloadSpec {
    id: &'static str,
    name: &'static str,
    purpose: &'static str,
    version: &'static str,
    url: &'static str,
    expected_sha256: &'static str,
    archive_type: &'static str, // "zip" | "exe"
}

const TOOL_SPECS: &[ToolDownloadSpec] = &[
    ToolDownloadSpec {
        id: "exiftool",
        name: "ExifTool",
        purpose: "IPTC/XMP embedding for JPG, PNG, PSD, EPS, MP4, MOV",
        version: "13.64",
        url: "https://sourceforge.net/projects/exiftool/files/exiftool-13.64_64.zip/download",
        expected_sha256: "72c29c44d1e860eebcaefa71692d979af9858fe9a6d7d791a5e7f1dac77804af",
        archive_type: "zip",
    },
    ToolDownloadSpec {
        id: "ghostscript",
        name: "Ghostscript",
        purpose: "High-fidelity EPS & Adobe Illustrator (-dSAFER) rasterizer",
        version: "10.08.0",
        url: "https://github.com/ArtifexSoftware/ghostpdl-downloads/releases/download/gs10080/gs10080w64.exe",
        expected_sha256: "52a91b8bf09298788d7a57b9206127026c23eacd75405f0a131e26dc381dce50",
        archive_type: "exe",
    },
    ToolDownloadSpec {
        id: "ffmpeg",
        name: "FFmpeg",
        purpose: "Uniform multi-frame video sampler for MP4/MOV/AVI",
        version: "9.1",
        url: "https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip",
        expected_sha256: "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd",
        archive_type: "zip",
    },
];

pub fn tools_root_dir() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let base = PathBuf::from(local).join("StockStudioPro").join("tools");
        let _ = fs::create_dir_all(&base);
        return base;
    }
    let fallback = std::env::temp_dir().join("StockStudioPro").join("tools");
    let _ = fs::create_dir_all(&fallback);
    fallback
}

pub fn tool_dir(tool_id: &str) -> PathBuf {
    tools_root_dir().join(tool_id)
}

fn new_silent_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn find_in_path(names: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn find_recursive(root: &Path, targets: &[&str], max_depth: usize) -> Option<PathBuf> {
    if !root.exists() {
        return None;
    }
    let entries = fs::read_dir(root).ok()?;
    let mut subdirs = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_file() {
            if let Some(fname) = p.file_name().and_then(|s| s.to_str()) {
                if targets.iter().any(|t| fname.eq_ignore_ascii_case(t)) {
                    return Some(p);
                }
            }
        } else if p.is_dir() && max_depth > 0 {
            subdirs.push(p);
        }
    }
    for sub in subdirs {
        if let Some(found) = find_recursive(&sub, targets, max_depth - 1) {
            return Some(found);
        }
    }
    None
}

fn discover_tool_binary(tool_id: &str) -> (Option<PathBuf>, String) {
    let managed_dir = tool_dir(tool_id);
    match tool_id {
        "exiftool" => {
            if let Some(p) = find_recursive(&managed_dir, &["exiftool.exe", "exiftool(-k).exe"], 3)
            {
                return (Some(p), "managed".to_string());
            }
            if let Some(p) = find_in_path(&["exiftool.exe", "exiftool"]) {
                return (Some(p), "system".to_string());
            }
            (None, "missing".to_string())
        }
        "ghostscript" => {
            if let Some(p) =
                find_recursive(&managed_dir, &["gswin64c.exe", "gswin32c.exe", "gs"], 3)
            {
                return (Some(p), "managed".to_string());
            }
            if let Some(p) = find_in_path(&["gswin64c.exe", "gswin32c.exe", "gs"]) {
                return (Some(p), "system".to_string());
            }
            // Common Windows Ghostscript install paths
            for base in [r"C:\Program Files\gs", r"C:\Program Files (x86)\gs"] {
                if let Some(p) =
                    find_recursive(Path::new(base), &["gswin64c.exe", "gswin32c.exe"], 3)
                {
                    return (Some(p), "system".to_string());
                }
            }
            (None, "missing".to_string())
        }
        "ffmpeg" => {
            if let Some(p) = find_recursive(&managed_dir, &["ffmpeg.exe", "ffmpeg"], 3) {
                return (Some(p), "managed".to_string());
            }
            if let Some(p) = find_in_path(&["ffmpeg.exe", "ffmpeg"]) {
                return (Some(p), "system".to_string());
            }
            (None, "missing".to_string())
        }
        _ => (None, "missing".to_string()),
    }
}

pub fn resolve_tool_path(tool_id: &str) -> Option<PathBuf> {
    discover_tool_binary(tool_id).0
}

pub fn resolve_ffprobe_path() -> Option<PathBuf> {
    let managed_dir = tool_dir("ffmpeg");
    if let Some(p) = find_recursive(&managed_dir, &["ffprobe.exe", "ffprobe"], 3) {
        return Some(p);
    }
    find_in_path(&["ffprobe.exe", "ffprobe"])
}

fn probe_version(tool_id: &str, binary: &Path) -> String {
    let arg = match tool_id {
        "exiftool" => "-ver",
        "ghostscript" => "--version",
        "ffmpeg" => "-version",
        _ => return String::new(),
    };
    let Ok(out) = new_silent_command(&binary.to_string_lossy())
        .arg(arg)
        .output()
    else {
        return String::new();
    };
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let first = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    if tool_id == "ffmpeg" {
        if let Some(rest) = first.to_lowercase().strip_prefix("ffmpeg version ") {
            return rest
                .split_whitespace()
                .next()
                .unwrap_or("")
                .chars()
                .take(20)
                .collect();
        }
    }
    first.chars().take(20).collect()
}

pub fn list_external_tools_status() -> Vec<ExternalToolInfo> {
    TOOL_SPECS
        .iter()
        .map(|spec| {
            let (path_opt, source) = discover_tool_binary(spec.id);
            let version = path_opt
                .as_ref()
                .map(|p| probe_version(spec.id, p))
                .unwrap_or_default();
            ExternalToolInfo {
                id: spec.id.to_string(),
                name: spec.name.to_string(),
                purpose: spec.purpose.to_string(),
                installed: path_opt.is_some(),
                path: path_opt.map(|p| p.to_string_lossy().to_string()),
                source,
                version,
                target_version: spec.version.to_string(),
            }
        })
        .collect()
}

fn emit_dep_progress<R: Runtime>(
    app: &AppHandle<R>,
    tool_id: &str,
    status: &str,
    percent: u8,
    detail: &str,
    error: Option<String>,
) {
    let _ = app.emit(
        METADATA_DEP_PROGRESS_EVENT,
        DepProgressPayload {
            tool_id: tool_id.to_string(),
            status: status.to_string(),
            percent,
            detail: detail.to_string(),
            error,
        },
    );
}

fn safe_extract_zip(archive_path: &Path, extract_root: &Path) -> Result<(), String> {
    fs::create_dir_all(extract_root)
        .map_err(|e| format!("Failed to create extract directory: {}", e))?;
    let file = File::open(archive_path)
        .map_err(|e| format!("Failed to open downloaded archive: {}", e))?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| format!("Invalid ZIP archive: {}", e))?;

    for i in 0..zip.len() {
        let mut entry = zip
            .by_index(i)
            .map_err(|e| format!("Failed reading ZIP entry: {}", e))?;
        let Some(enclosed) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            return Err("Blocked unsafe path traversal entry in ZIP archive.".to_string());
        };
        let dest = extract_root.join(enclosed);
        if entry.is_dir() {
            fs::create_dir_all(&dest).map_err(|e| format!("Failed creating dir: {}", e))?;
        } else {
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed creating parent dir: {}", e))?;
            }
            let mut out_file = File::create(&dest)
                .map_err(|e| format!("Failed creating extracted file: {}", e))?;
            std::io::copy(&mut entry, &mut out_file)
                .map_err(|e| format!("Failed extracting file: {}", e))?;
        }
    }
    Ok(())
}

pub fn install_external_tool<R: Runtime>(
    app: &AppHandle<R>,
    tool_id: &str,
) -> Result<ExternalToolInfo, String> {
    let spec = TOOL_SPECS
        .iter()
        .find(|s| s.id == tool_id)
        .ok_or_else(|| format!("Unknown external tool '{}'.", tool_id))?;

    emit_dep_progress(
        app,
        spec.id,
        "connecting",
        2,
        &format!("Connecting to official {} mirror...", spec.name),
        None,
    );

    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(300))
        .user_agent("StockStudioPro/0.2")
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let mut resp = client
        .get(spec.url)
        .send()
        .map_err(|e| format!("Download failed for {}: {}", spec.name, e))?;

    if !resp.status().is_success() {
        let msg = format!("Server returned HTTP {} for {}", resp.status(), spec.name);
        emit_dep_progress(app, spec.id, "error", 0, &msg, Some(msg.clone()));
        return Err(msg);
    }

    let total_bytes = resp.content_length().unwrap_or(0);
    let tmp_dir = tools_root_dir().join("_downloads");
    let _ = fs::create_dir_all(&tmp_dir);
    let tmp_file_path = tmp_dir.join(format!(
        "{}-{}.{}",
        spec.id, spec.version, spec.archive_type
    ));

    let mut out_file = File::create(&tmp_file_path)
        .map_err(|e| format!("Failed to create temp download file: {}", e))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    let mut downloaded: u64 = 0;
    let mut last_pct: u8 = 0;

    loop {
        let n = resp
            .read(&mut buf)
            .map_err(|e| format!("Network read error while downloading {}: {}", spec.name, e))?;
        if n == 0 {
            break;
        }
        out_file
            .write_all(&buf[..n])
            .map_err(|e| format!("Disk write error: {}", e))?;
        hasher.update(&buf[..n]);
        downloaded += n as u64;
        if total_bytes > 0 {
            let pct = ((downloaded.saturating_mul(80)) / total_bytes).min(80) as u8;
            if pct >= last_pct + 2 || pct == 80 {
                last_pct = pct;
                emit_dep_progress(
                    app,
                    spec.id,
                    "downloading",
                    pct.max(5),
                    &format!(
                        "Downloading {} ({:.1} / {:.1} MB)",
                        spec.name,
                        downloaded as f64 / 1_048_576.0,
                        total_bytes as f64 / 1_048_576.0
                    ),
                    None,
                );
            }
        }
    }
    drop(out_file);

    emit_dep_progress(
        app,
        spec.id,
        "verifying",
        85,
        &format!("Verifying SHA-256 checksum for {}...", spec.name),
        None,
    );

    let actual_hash = format!("{:x}", hasher.finalize());
    if !actual_hash.eq_ignore_ascii_case(spec.expected_sha256) {
        let _ = fs::remove_file(&tmp_file_path);
        let msg = format!(
            "Checksum verification failed for {} (expected {}, got {}).",
            spec.name, spec.expected_sha256, actual_hash
        );
        emit_dep_progress(app, spec.id, "error", 0, &msg, Some(msg.clone()));
        return Err(msg);
    }

    let dest_dir = tool_dir(spec.id);
    if dest_dir.exists() {
        let _ = fs::remove_dir_all(&dest_dir);
    }
    fs::create_dir_all(&dest_dir).map_err(|e| format!("Failed creating tool folder: {}", e))?;

    emit_dep_progress(
        app,
        spec.id,
        "extracting",
        92,
        &format!("Installing {} into local tools folder...", spec.name),
        None,
    );

    if spec.archive_type == "zip" {
        safe_extract_zip(&tmp_file_path, &dest_dir)?;
        // Normalize exiftool(-k).exe -> exiftool.exe so it never pauses for keypress
        if spec.id == "exiftool" {
            if let Some(k_exe) = find_recursive(&dest_dir, &["exiftool(-k).exe"], 3) {
                let target_exe = k_exe.with_file_name("exiftool.exe");
                let _ = fs::rename(&k_exe, &target_exe);
            }
        }
    } else if spec.id == "ghostscript" {
        // Silent NSIS install directly into %LOCALAPPDATA%\StockStudioPro\tools\ghostscript
        let d_arg = format!("/D={}", dest_dir.to_string_lossy());
        let status = new_silent_command(&tmp_file_path.to_string_lossy())
            .arg("/S")
            .arg(&d_arg)
            .status()
            .map_err(|e| format!("Failed running Ghostscript installer: {}", e))?;
        if !status.success() {
            let msg = format!("Ghostscript silent install exited with status {}", status);
            emit_dep_progress(app, spec.id, "error", 0, &msg, Some(msg.clone()));
            return Err(msg);
        }
    }

    let _ = fs::remove_file(&tmp_file_path);

    let (path_opt, source) = discover_tool_binary(spec.id);
    if path_opt.is_none() {
        let msg = format!(
            "{} finished extracting, but executable was not found.",
            spec.name
        );
        emit_dep_progress(app, spec.id, "error", 0, &msg, Some(msg.clone()));
        return Err(msg);
    }

    let version = path_opt
        .as_ref()
        .map(|p| probe_version(spec.id, p))
        .unwrap_or_else(|| spec.version.to_string());

    emit_dep_progress(
        app,
        spec.id,
        "installed",
        100,
        &format!("{} {} ready", spec.name, version),
        None,
    );

    Ok(ExternalToolInfo {
        id: spec.id.to_string(),
        name: spec.name.to_string(),
        purpose: spec.purpose.to_string(),
        installed: true,
        path: path_opt.map(|p| p.to_string_lossy().to_string()),
        source,
        version,
        target_version: spec.version.to_string(),
    })
}

/// Embed IPTC/XMP/EXIF metadata directly into an asset using ExifTool.
pub fn embed_metadata_with_exiftool(
    file_path: &Path,
    title: &str,
    description: &str,
    keywords: &[String],
) -> Result<(), String> {
    let Some(exiftool) = resolve_tool_path("exiftool") else {
        return Err("ExifTool is not installed. Download it in Metadata -> Settings.".to_string());
    };

    let ext = file_path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();

    // Formats ExifTool can reliably write XMP/IPTC into
    let is_video = matches!(ext.as_str(), "mp4" | "mov" | "m4v" | "mpg" | "mpeg");
    let supported = matches!(
        ext.as_str(),
        "jpg"
            | "jpeg"
            | "png"
            | "tif"
            | "tiff"
            | "psd"
            | "eps"
            | "ai"
            | "pdf"
            | "webp"
            | "mp4"
            | "mov"
            | "m4v"
    );
    if !supported {
        return Err(format!(
            "EXIF embedding is not supported for .{} files.",
            ext
        ));
    }

    let clean_title = smart_clamp(
        &title.replace(':', " -").replace(['\r', '\n', '\t'], " "),
        200,
        true,
    );
    let clean_desc = smart_clamp(
        &description
            .replace(':', " -")
            .replace(['\r', '\n', '\t'], " "),
        2000,
        false,
    );

    // Use UTF-8 argfile so Unicode characters and Windows command-line limits never break
    let argfile_path =
        std::env::temp_dir().join(format!("stockstudio_exif_{}.txt", uuid::Uuid::new_v4()));

    let mut args_lines = vec![
        "-charset".to_string(),
        "filename=utf8".to_string(),
        "-charset".to_string(),
        "iptc=utf8".to_string(),
        "-overwrite_original".to_string(),
        "-m".to_string(),
    ];

    if is_video {
        if !clean_title.is_empty() {
            args_lines.push(format!("-XMP:Title={}", clean_title));
            args_lines.push(format!("-QuickTime:Title={}", clean_title));
        }
        if !clean_desc.is_empty() {
            args_lines.push(format!("-XMP:Description={}", clean_desc));
            args_lines.push(format!("-QuickTime:Description={}", clean_desc));
        }
        args_lines.push("-XMP:Subject=".to_string());
        for kw in keywords.iter().take(50) {
            let trimmed = kw.trim();
            if !trimmed.is_empty() {
                args_lines.push(format!("-XMP:Subject+={}", trimmed));
            }
        }
    } else {
        if !clean_title.is_empty() {
            args_lines.push(format!("-XMP:Title={}", clean_title));
            args_lines.push(format!("-IPTC:ObjectName={}", clean_title));
            args_lines.push(format!("-IPTC:Headline={}", clean_title));
        }
        if !clean_desc.is_empty() {
            args_lines.push(format!("-XMP:Description={}", clean_desc));
            args_lines.push(format!("-IPTC:Caption-Abstract={}", clean_desc));
            args_lines.push(format!("-EXIF:ImageDescription={}", clean_desc));
        }
        args_lines.push("-XMP:Subject=".to_string());
        args_lines.push("-IPTC:Keywords=".to_string());
        for kw in keywords.iter().take(50) {
            let trimmed = kw.trim();
            if !trimmed.is_empty() {
                args_lines.push(format!("-XMP:Subject+={}", trimmed));
                args_lines.push(format!("-IPTC:Keywords+={}", trimmed));
            }
        }
    }

    args_lines.push(file_path.to_string_lossy().to_string());

    fs::write(&argfile_path, args_lines.join("\n").as_bytes())
        .map_err(|e| format!("Failed writing ExifTool argfile: {}", e))?;

    let output = new_silent_command(&exiftool.to_string_lossy())
        .arg("-@")
        .arg(&argfile_path)
        .output();

    let _ = fs::remove_file(&argfile_path);

    let out = output.map_err(|e| format!("Failed running ExifTool: {}", e))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(format!("ExifTool error: {}", detail));
    }
    Ok(())
}

/// Rasterize EPS/AI/PDF to JPEG using Ghostscript `-dSAFER`.
pub fn rasterize_eps_with_ghostscript(
    source_path: &Path,
    out_jpeg_path: &Path,
) -> Result<(), String> {
    let Some(gs) = resolve_tool_path("ghostscript") else {
        return Err("Ghostscript is not installed.".to_string());
    };
    let out = new_silent_command(&gs.to_string_lossy())
        .args([
            "-dSAFER",
            "-dBATCH",
            "-dNOPAUSE",
            "-dEPSCrop",
            "-dFirstPage=1",
            "-dLastPage=1",
            "-sDEVICE=jpeg",
            "-dJPEGQ=88",
            "-r150",
        ])
        .arg(format!("-sOutputFile={}", out_jpeg_path.to_string_lossy()))
        .arg(source_path)
        .output()
        .map_err(|e| format!("Failed running Ghostscript: {}", e))?;

    if !out.status.success() || !out_jpeg_path.is_file() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(format!("Ghostscript rasterization failed: {}", stderr));
    }
    Ok(())
}

/// Extract up to 4 uniform JPEG frames from a video using FFmpeg.
pub fn extract_video_frames_with_ffmpeg(
    video_path: &Path,
    max_edge: u32,
    temp_dir: &Path,
) -> Result<Vec<PathBuf>, String> {
    let Some(ffmpeg) = resolve_tool_path("ffmpeg") else {
        return Err(
            "FFmpeg is required to analyze video files. Click Download in Metadata -> Settings."
                .to_string(),
        );
    };

    // Probe duration with ffprobe if available
    let mut duration_sec: f64 = 0.0;
    if let Some(ffprobe) = resolve_ffprobe_path() {
        if let Ok(out) = new_silent_command(&ffprobe.to_string_lossy())
            .args([
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
            ])
            .arg(video_path)
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Ok(parsed) = text.trim().parse::<f64>() {
                if parsed.is_finite() && parsed > 0.0 {
                    duration_sec = parsed;
                }
            }
        }
    }

    let timestamps: Vec<f64> = if duration_sec >= 2.0 {
        vec![
            duration_sec * 0.15,
            duration_sec * 0.40,
            duration_sec * 0.65,
            duration_sec * 0.85,
        ]
    } else {
        vec![0.0]
    };

    let scale_filter = format!(
        "scale='min({},iw)':'min({},ih)':force_original_aspect_ratio=decrease",
        max_edge, max_edge
    );
    let mut frames = Vec::new();
    for (idx, ts) in timestamps.iter().enumerate() {
        let frame_path = temp_dir.join(format!("frame_{}_{}.jpg", uuid::Uuid::new_v4(), idx));
        let status = new_silent_command(&ffmpeg.to_string_lossy())
            .args(["-y", "-ss", &format!("{:.2}", ts), "-i"])
            .arg(video_path)
            .args(["-frames:v", "1", "-vf", &scale_filter, "-q:v", "4"])
            .arg(&frame_path)
            .output();
        if let Ok(out) = status {
            if out.status.success() && frame_path.is_file() {
                frames.push(frame_path);
            }
        }
    }

    if frames.is_empty() {
        return Err("FFmpeg could not extract any video frames from this file.".to_string());
    }
    Ok(frames)
}
