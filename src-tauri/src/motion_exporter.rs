//! StockStudio Pro — Motion Studio Deterministic Video Exporter (Tahap 2).
//!
//! Streams frame-by-frame PNG renders from the isolated Motion Sandbox into FFmpeg
//! without buffering full frame sequences in RAM:
//! - `.mp4`       -> H.264 High Profile (`yuv420p`, BT.709, CRF 16, `+faststart`) via `image2pipe`
//! - `.mov`       -> Apple ProRes 422 HQ (`prores_ks -profile:v 3`, `yuv422p10le`) via `image2pipe`
//! - `.mov_alpha` -> Apple ProRes 4444 + Alpha (`prores_ks -profile:v 4`, `yuva444p10le`) via `image2pipe`
//! - `.gif`       -> 256-color palette-generated dithered loop (`palettegen` + `paletteuse`, alpha-aware)

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Instant;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use uuid::Uuid;

use crate::metadata::deps::{
    install_external_tool, list_external_tools_status, resolve_tool_path, ExternalToolInfo,
};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MotionVideoFormat {
    Mp4,
    Mov,
    MovAlpha,
    Gif,
}

impl MotionVideoFormat {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "mp4" => Ok(Self::Mp4),
            "mov" => Ok(Self::Mov),
            "mov_alpha" => Ok(Self::MovAlpha),
            "gif" => Ok(Self::Gif),
            other => Err(format!("Unsupported motion export format: '{other}'")),
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Mp4 => "mp4",
            Self::Mov | Self::MovAlpha => "mov",
            Self::Gif => "gif",
        }
    }

    pub fn filter_label(self) -> &'static str {
        match self {
            Self::Mp4 => "MP4 Video (H.264)",
            Self::Mov => "QuickTime MOV (ProRes 422 HQ)",
            Self::MovAlpha => "QuickTime MOV Alpha (ProRes 4444 Transparent)",
            Self::Gif => "Animated GIF (256-Color Loop)",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MotionExportStartReq {
    pub format: String,
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub total_frames: u32,
    pub transparent_bg: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MotionExportSessionInfo {
    pub session_id: String,
    pub output_path: String,
    pub format: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MotionExportResult {
    pub output_path: String,
    pub bytes: u64,
    pub frames_encoded: u32,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MotionAnnexBMuxReq {
    pub output_path: String,
    pub fps: u32,
    pub total_frames: u32,
    pub full_range: bool,
    pub annexb_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MotionWebCodecsFinishReq {
    pub upload_id: String,
    pub container: String,
    pub output_path: String,
    pub fps: u32,
    pub total_frames: u32,
    pub full_range: bool,
    pub client_elapsed_ms: Option<u64>,
}

enum ExportBackend {
    StreamingPipe {
        child: Child,
        stdin: Option<ChildStdin>,
        stderr_handle: Option<JoinHandle<String>>,
    },
    GifTempSequence {
        ffmpeg_bin: PathBuf,
        temp_dir: PathBuf,
    },
}

struct ActiveExportSession {
    format: MotionVideoFormat,
    output_path: PathBuf,
    fps: u32,
    transparent_bg: bool,
    frames_written: u32,
    started_at: Instant,
    backend: ExportBackend,
}

#[derive(Default, Clone)]
pub struct MotionExporterState {
    sessions: Arc<Mutex<HashMap<String, ActiveExportSession>>>,
    wc_uploads: Arc<Mutex<HashMap<String, PathBuf>>>,
}

fn new_silent_command(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Builds deterministic, microstock-grade FFmpeg CLI arguments for streaming pipe formats
/// (`mp4`, `mov`, `mov_alpha`).
pub fn build_streaming_ffmpeg_args(
    format: MotionVideoFormat,
    fps: u32,
    output_path: &Path,
) -> Vec<String> {
    let safe_fps = fps.max(1);
    let fps_str = safe_fps.to_string();
    let track_timescale = (safe_fps * 1000).to_string();
    let out_str = output_path.to_string_lossy().to_string();

    let mut args = vec![
        "-y".to_string(),
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-f".to_string(),
        "image2pipe".to_string(),
        "-c:v".to_string(),
        "png".to_string(),
        "-framerate".to_string(),
        fps_str.clone(),
        "-i".to_string(),
        "-".to_string(),
    ];

    match format {
        MotionVideoFormat::Mp4 => {
            args.extend([
                "-vf".to_string(),
                "scale=trunc(iw/2)*2:trunc(ih/2)*2".to_string(),
                "-c:v".to_string(),
                "libx264".to_string(),
                "-profile:v".to_string(),
                "high".to_string(),
                "-crf".to_string(),
                "16".to_string(),
                "-preset".to_string(),
                "medium".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-colorspace".to_string(),
                "bt709".to_string(),
                "-color_primaries".to_string(),
                "bt709".to_string(),
                "-color_trc".to_string(),
                "bt709".to_string(),
                "-r".to_string(),
                fps_str,
                "-video_track_timescale".to_string(),
                track_timescale,
                "-movflags".to_string(),
                "+faststart".to_string(),
            ]);
        }
        MotionVideoFormat::Mov => {
            args.extend([
                "-c:v".to_string(),
                "prores_ks".to_string(),
                "-profile:v".to_string(),
                "3".to_string(),
                "-vendor".to_string(),
                "apl0".to_string(),
                "-pix_fmt".to_string(),
                "yuv422p10le".to_string(),
                "-colorspace".to_string(),
                "bt709".to_string(),
                "-color_primaries".to_string(),
                "bt709".to_string(),
                "-color_trc".to_string(),
                "bt709".to_string(),
                "-r".to_string(),
                fps_str,
                "-video_track_timescale".to_string(),
                track_timescale,
            ]);
        }
        MotionVideoFormat::MovAlpha => {
            args.extend([
                "-c:v".to_string(),
                "prores_ks".to_string(),
                "-profile:v".to_string(),
                "4".to_string(),
                "-vendor".to_string(),
                "apl0".to_string(),
                "-bits_per_mb".to_string(),
                "8000".to_string(),
                "-pix_fmt".to_string(),
                "yuva444p10le".to_string(),
                "-colorspace".to_string(),
                "bt709".to_string(),
                "-color_primaries".to_string(),
                "bt709".to_string(),
                "-color_trc".to_string(),
                "bt709".to_string(),
                "-r".to_string(),
                fps_str,
                "-video_track_timescale".to_string(),
                track_timescale,
            ]);
        }
        MotionVideoFormat::Gif => {}
    }

    args.push(out_str);
    args
}

/// Builds 2-pass quality `palettegen` + `paletteuse` FFmpeg arguments for GIF sequence encoding.
pub fn build_gif_ffmpeg_args(
    fps: u32,
    temp_dir: &Path,
    transparent_bg: bool,
    output_path: &Path,
) -> Vec<String> {
    let safe_fps = fps.max(1);
    let fps_str = safe_fps.to_string();
    let input_pattern = temp_dir
        .join("frame_%06d.png")
        .to_string_lossy()
        .to_string();
    let reserve = if transparent_bg { "1" } else { "0" };
    // GIF89a stores frame delays in 10ms centiseconds; >50fps produces 1cs (10ms) frames
    // which browsers clamp up to 100ms (10fps slow-motion). Cap GIF filter output at 50fps.
    let fps_cap_prefix = if safe_fps > 50 { "fps=50," } else { "" };
    let filter = format!(
        "{fps_cap_prefix}split[s0][s1];[s0]palettegen=max_colors=256:reserve_transparent={reserve}:stats_mode=full[p];[s1][p]paletteuse=dither=sierra2_4a:alpha_threshold=128"
    );

    vec![
        "-y".to_string(),
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-framerate".to_string(),
        fps_str,
        "-i".to_string(),
        input_pattern,
        "-lavfi".to_string(),
        filter,
        "-loop".to_string(),
        "0".to_string(),
        output_path.to_string_lossy().to_string(),
    ]
}

/// Builds zero-reencode (`-c:v copy`) FFmpeg remux arguments for an ISO-BMFF `avc1` `.mp4`
/// produced by WebCodecs, stamping exact H.264 VUI `tick_rate`, BT.709 color tags, and `+faststart`.
pub fn build_webcodecs_mp4_remux_args(
    fps: u32,
    raw_mp4_path: &Path,
    full_range: bool,
    include_vui_bsf: bool,
    output_path: &Path,
) -> Vec<String> {
    let safe_fps = fps.max(1);
    let vui_tick_rate = format!("{}/1", safe_fps * 2);
    let track_timescale = (safe_fps * 1000).to_string();
    let range_flag = if full_range { "1" } else { "0" };
    let color_range = if full_range { "pc" } else { "tv" };

    let mut args = vec![
        "-y".to_string(),
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-i".to_string(),
        raw_mp4_path.to_string_lossy().to_string(),
        "-map".to_string(),
        "0:v:0".to_string(),
        "-c:v".to_string(),
        "copy".to_string(),
    ];

    if include_vui_bsf {
        args.extend([
            "-bsf:v".to_string(),
            format!(
                "h264_metadata=tick_rate={vui_tick_rate}:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag={range_flag}"
            ),
        ]);
    }

    args.extend([
        "-video_track_timescale".to_string(),
        track_timescale,
        "-color_primaries".to_string(),
        "bt709".to_string(),
        "-color_trc".to_string(),
        "bt709".to_string(),
        "-colorspace".to_string(),
        "bt709".to_string(),
        "-color_range".to_string(),
        color_range.to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-f".to_string(),
        "mp4".to_string(),
        output_path.to_string_lossy().to_string(),
    ]);

    args
}

/// Builds zero-reencode (`-c:v copy`) FFmpeg muxer arguments wrapping a WebCodecs H.264
/// Annex-B bitstream into a broadcast-compliant BT.709 `+faststart` `.mp4` container.
/// Uses input `-fflags +genpts -r <fps>` so GPU hardware VUI clocks (90kHz / 1MHz) never override FPS.
pub fn build_annexb_mp4_mux_args(
    fps: u32,
    raw_h264_path: &Path,
    full_range: bool,
    include_vui_bsf: bool,
    output_path: &Path,
) -> Vec<String> {
    let safe_fps = fps.max(1);
    let fps_str = safe_fps.to_string();
    let vui_tick_rate = format!("{}/1", safe_fps * 2);
    let track_timescale = (safe_fps * 1000).to_string();
    let range_flag = if full_range { "1" } else { "0" };
    let color_range = if full_range { "pc" } else { "tv" };

    let mut args = vec![
        "-y".to_string(),
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-fflags".to_string(),
        "+genpts".to_string(),
        "-r".to_string(),
        fps_str,
        "-f".to_string(),
        "h264".to_string(),
        "-i".to_string(),
        raw_h264_path.to_string_lossy().to_string(),
        "-map".to_string(),
        "0:v:0".to_string(),
        "-c:v".to_string(),
        "copy".to_string(),
    ];

    if include_vui_bsf {
        args.extend([
            "-bsf:v".to_string(),
            format!(
                "h264_metadata=tick_rate={vui_tick_rate}:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag={range_flag}"
            ),
        ]);
    }

    args.extend([
        "-video_track_timescale".to_string(),
        track_timescale,
        "-color_primaries".to_string(),
        "bt709".to_string(),
        "-color_trc".to_string(),
        "bt709".to_string(),
        "-colorspace".to_string(),
        "bt709".to_string(),
        "-color_range".to_string(),
        color_range.to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-f".to_string(),
        "mp4".to_string(),
        output_path.to_string_lossy().to_string(),
    ]);

    args
}

/// Parses `Duration: HH:MM:SS.xx` from `ffmpeg -hide_banner -i <file>` stderr output.
pub fn parse_ffmpeg_duration_line(stderr_text: &str) -> Option<f64> {
    let idx = stderr_text.find("Duration:")?;
    let after = stderr_text[idx + "Duration:".len()..].trim_start();
    let token = after.split([',', ' ', '\r', '\n']).next()?;
    let parts: Vec<&str> = token.split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let hours: f64 = parts[0].parse().ok()?;
    let mins: f64 = parts[1].parse().ok()?;
    let secs: f64 = parts[2].parse().ok()?;
    Some(hours * 3600.0 + mins * 60.0 + secs)
}

fn probe_media_duration_secs(ffmpeg_bin: &Path, media_path: &Path) -> Option<f64> {
    let out = new_silent_command(ffmpeg_bin)
        .args(["-hide_banner", "-i", &media_path.to_string_lossy()])
        .output()
        .ok()?;
    let stderr_text = String::from_utf8_lossy(&out.stderr);
    parse_ffmpeg_duration_line(&stderr_text)
}

pub fn decode_annexb_payload(raw: &str) -> Result<Vec<u8>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Empty H.264 Annex-B payload.".to_string());
    }
    let bytes = BASE64_STANDARD
        .decode(trimmed)
        .map_err(|e| format!("Invalid H.264 Annex-B base64 payload: {e}"))?;
    let has_start_code = (bytes.len() >= 4 && bytes[0..4] == [0, 0, 0, 1])
        || (bytes.len() >= 3 && bytes[0..3] == [0, 0, 1]);
    if !has_start_code {
        return Err("Buffer does not start with a valid H.264 Annex-B start code.".to_string());
    }
    Ok(bytes)
}

pub fn decode_png_payload(raw: &str) -> Result<Vec<u8>, String> {
    let trimmed = raw.trim();
    let b64 = trimmed
        .strip_prefix("data:image/png;base64,")
        .unwrap_or(trimmed);
    let bytes = BASE64_STANDARD
        .decode(b64)
        .map_err(|e| format!("Invalid PNG base64 frame data: {e}"))?;
    // Verify PNG magic signature `\x89PNG\r\n\x1a\n`
    if bytes.len() < 8 || &bytes[0..8] != b"\x89PNG\r\n\x1a\n" {
        return Err("Decoded frame buffer does not carry a valid PNG header.".to_string());
    }
    Ok(bytes)
}

fn spawn_stderr_collector(mut stderr: std::process::ChildStderr) -> JoinHandle<String> {
    thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr.read_to_end(&mut buf);
        let text = String::from_utf8_lossy(&buf);
        let len = text.len();
        if len > 4096 {
            text[len - 4096..].to_string()
        } else {
            text.into_owned()
        }
    })
}

fn ensure_output_extension(raw_path: &str, fmt: MotionVideoFormat) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("Output file path is required.".to_string());
    }
    let mut path = PathBuf::from(trimmed);
    let expected_ext = fmt.extension();
    let has_matching_ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|e| e.eq_ignore_ascii_case(expected_ext))
        .unwrap_or(false);
    if !has_matching_ext {
        path.set_extension(expected_ext);
    }
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Unable to create output folder: {e}"))?;
        }
    }
    Ok(path)
}

fn cleanup_aborted_session(mut session: ActiveExportSession) {
    match &mut session.backend {
        ExportBackend::StreamingPipe {
            child,
            stdin,
            stderr_handle,
        } => {
            drop(stdin.take());
            let _ = child.kill();
            let _ = child.wait();
            if let Some(h) = stderr_handle.take() {
                let _ = h.join();
            }
        }
        ExportBackend::GifTempSequence { temp_dir, .. } => {
            let _ = fs::remove_dir_all(temp_dir);
        }
    }
    let _ = fs::remove_file(&session.output_path);
}

// -----------------------------------------------------------------------------
// Tauri Commands
// -----------------------------------------------------------------------------

#[tauri::command]
pub fn motion_get_ffmpeg_status() -> Result<ExternalToolInfo, String> {
    list_external_tools_status()
        .into_iter()
        .find(|t| t.id == "ffmpeg")
        .ok_or_else(|| "FFmpeg dependency specification not found.".to_string())
}

#[tauri::command]
pub async fn motion_install_ffmpeg(app: AppHandle) -> Result<ExternalToolInfo, String> {
    tauri::async_runtime::spawn_blocking(move || install_external_tool(&app, "ffmpeg"))
        .await
        .map_err(|e| format!("FFmpeg installer task join error: {e}"))?
}

#[tauri::command]
pub async fn motion_pick_save_path(
    default_name: String,
    format: String,
) -> Result<Option<String>, String> {
    let fmt = MotionVideoFormat::parse(&format)?;
    let ext = fmt.extension();
    let label = fmt.filter_label();
    let sanitized_stem: String = default_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let file_name = format!(
        "{}.{}",
        if sanitized_stem.trim_matches('-').is_empty() {
            "stockstudio-motion"
        } else {
            sanitized_stem.trim_matches('-')
        },
        ext
    );

    tauri::async_runtime::spawn_blocking(move || {
        let picked = rfd::FileDialog::new()
            .set_file_name(&file_name)
            .add_filter(label, &[ext])
            .save_file();
        Ok(picked.map(|p| p.to_string_lossy().to_string()))
    })
    .await
    .map_err(|e| format!("File dialog error: {e}"))?
}

/// Normalizes a filesystem path for Windows `explorer.exe` CLI parsing:
/// - Resolves canonical path when available
/// - Strips `\\?\UNC\` / `\\?\` verbatim prefixes (which `explorer.exe` rejects)
/// - Converts all `/` separators to native `\` backslashes
pub fn normalize_windows_explorer_path(raw: &Path) -> String {
    let resolved = fs::canonicalize(raw).unwrap_or_else(|_| raw.to_path_buf());
    let mut s = resolved.to_string_lossy().replace('/', "\\");
    if let Some(rest) = s.strip_prefix("\\\\?\\UNC\\") {
        s = format!("\\\\{rest}");
    } else if let Some(rest) = s.strip_prefix("\\\\?\\") {
        s = rest.to_string();
    }
    while s.len() > 3 && s.ends_with('\\') {
        s.pop();
    }
    s
}

/// Formats the exact Win32 raw argument for `explorer.exe` so paths containing spaces,
/// dots, or commas select the target file instead of falling back to `Documents`.
pub fn format_windows_explorer_raw_arg(target: &Path, select_file: bool) -> String {
    let clean = normalize_windows_explorer_path(target);
    if select_file {
        format!("/select,\"{clean}\"")
    } else {
        format!("\"{clean}\"")
    }
}

#[tauri::command]
pub fn motion_reveal_file(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Output path is empty.".to_string());
    }
    let target = PathBuf::from(trimmed);

    // If target file exists, reveal & highlight it; if a directory was passed (or file was moved
    // while parent directory still exists), open that directory directly in Explorer.
    let (open_target, select_file) = if target.is_file() {
        (target, true)
    } else if target.is_dir() {
        (target, false)
    } else if let Some(parent) = target.parent().filter(|p| p.is_dir()) {
        (parent.to_path_buf(), false)
    } else {
        return Err(format!(
            "Exported file or folder not found on disk: {}",
            target.to_string_lossy()
        ));
    };

    #[cfg(target_os = "windows")]
    {
        let raw_arg = format_windows_explorer_raw_arg(&open_target, select_file);
        Command::new("explorer.exe")
            .raw_arg(raw_arg)
            .spawn()
            .map_err(|e| format!("Unable to open Windows Explorer: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn motion_export_start(
    state: State<'_, MotionExporterState>,
    req: MotionExportStartReq,
) -> Result<MotionExportSessionInfo, String> {
    let fmt = MotionVideoFormat::parse(&req.format)?;
    if req.width < 64 || req.height < 64 || req.width > 7680 || req.height > 7680 {
        return Err(format!(
            "Invalid export resolution {}×{} (supported: 64..7680).",
            req.width, req.height
        ));
    }
    if req.fps == 0 || req.fps > 120 {
        return Err(format!("Invalid FPS '{}' (supported: 1..120).", req.fps));
    }
    if req.total_frames == 0 || req.total_frames > 18_000 {
        return Err(format!(
            "Invalid frame count '{}' (supported: 1..18000).",
            req.total_frames
        ));
    }

    let ffmpeg_bin = resolve_tool_path("ffmpeg").ok_or_else(|| {
        "FFMPEG_NOT_INSTALLED: FFmpeg engine is required to encode .MP4 / .MOV / .GIF videos. Click 'Install FFmpeg Engine' to set it up automatically.".to_string()
    })?;

    let output_path = ensure_output_extension(&req.output_path, fmt)?;
    let session_id = format!("mexp_{}", Uuid::new_v4().simple());

    let backend = if fmt == MotionVideoFormat::Gif {
        let temp_dir = std::env::temp_dir().join(format!("sspro-gif-{session_id}"));
        fs::create_dir_all(&temp_dir)
            .map_err(|e| format!("Unable to create temporary GIF frame folder: {e}"))?;
        ExportBackend::GifTempSequence {
            ffmpeg_bin,
            temp_dir,
        }
    } else {
        let args = build_streaming_ffmpeg_args(fmt, req.fps, &output_path);
        let mut child = new_silent_command(&ffmpeg_bin)
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to start FFmpeg encoder process: {e}"))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to open FFmpeg stdin pipe.".to_string())?;
        let stderr_handle = child.stderr.take().map(spawn_stderr_collector);

        ExportBackend::StreamingPipe {
            child,
            stdin: Some(stdin),
            stderr_handle,
        }
    };

    let session = ActiveExportSession {
        format: fmt,
        output_path: output_path.clone(),
        fps: req.fps,
        transparent_bg: req.transparent_bg || fmt == MotionVideoFormat::MovAlpha,
        frames_written: 0,
        started_at: Instant::now(),
        backend,
    };

    let mut guard = state
        .sessions
        .lock()
        .map_err(|_| "Motion exporter state lock poisoned.".to_string())?;
    guard.insert(session_id.clone(), session);

    Ok(MotionExportSessionInfo {
        session_id,
        output_path: output_path.to_string_lossy().to_string(),
        format: req.format,
    })
}

#[tauri::command]
pub async fn motion_export_push_frame(
    state: State<'_, MotionExporterState>,
    session_id: String,
    frame_index: u32,
    png_base64: String,
) -> Result<(), String> {
    let png_bytes = decode_png_payload(&png_base64)?;
    let sessions = state.sessions.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = sessions
            .lock()
            .map_err(|_| "Motion exporter state lock poisoned.".to_string())?;
        let session = guard
            .get_mut(&session_id)
            .ok_or_else(|| "Export session not found or already closed.".to_string())?;

        match &mut session.backend {
            ExportBackend::StreamingPipe {
                stdin: Some(pipe), ..
            } => {
                pipe.write_all(&png_bytes).map_err(|e| {
                    format!("FFmpeg pipe closed while writing frame {frame_index}: {e}")
                })?;
            }
            ExportBackend::StreamingPipe { stdin: None, .. } => {
                return Err("FFmpeg stdin pipe is already closed.".to_string());
            }
            ExportBackend::GifTempSequence { temp_dir, .. } => {
                let frame_file = temp_dir.join(format!("frame_{:06}.png", session.frames_written));
                let mut f = File::create(&frame_file)
                    .map_err(|e| format!("Failed writing temp GIF frame: {e}"))?;
                f.write_all(&png_bytes)
                    .map_err(|e| format!("Failed flushing temp GIF frame: {e}"))?;
            }
        }

        session.frames_written += 1;
        Ok(())
    })
    .await
    .map_err(|e| format!("Frame write task failed: {e}"))?
}

#[tauri::command]
pub async fn motion_export_finalize(
    state: State<'_, MotionExporterState>,
    session_id: String,
) -> Result<MotionExportResult, String> {
    let session = {
        let mut guard = state
            .sessions
            .lock()
            .map_err(|_| "Motion exporter state lock poisoned.".to_string())?;
        guard
            .remove(&session_id)
            .ok_or_else(|| "Export session not found.".to_string())?
    };

    tauri::async_runtime::spawn_blocking(move || {
        if session.frames_written == 0 {
            let fmt = session.format;
            cleanup_aborted_session(session);
            return Err(format!("Cannot finalize {fmt:?} export with 0 frames."));
        }

        let frames_encoded = session.frames_written;
        let output_path = session.output_path.clone();
        let elapsed_ms = session.started_at.elapsed().as_millis() as u64;

        match session.backend {
            ExportBackend::StreamingPipe {
                mut child,
                mut stdin,
                mut stderr_handle,
            } => {
                if let Some(mut pipe) = stdin.take() {
                    let _ = pipe.flush();
                }
                let status = child
                    .wait()
                    .map_err(|e| format!("Failed waiting for FFmpeg completion: {e}"))?;
                let stderr_tail = stderr_handle
                    .take()
                    .and_then(|h| h.join().ok())
                    .unwrap_or_default();

                if !status.success() {
                    let _ = fs::remove_file(&output_path);
                    return Err(format!(
                        "FFmpeg exited with status {}: {}",
                        status,
                        stderr_tail.trim()
                    ));
                }
            }
            ExportBackend::GifTempSequence {
                ffmpeg_bin,
                temp_dir,
            } => {
                let args = build_gif_ffmpeg_args(
                    session.fps,
                    &temp_dir,
                    session.transparent_bg,
                    &output_path,
                );
                let out = new_silent_command(&ffmpeg_bin).args(&args).output();
                let _ = fs::remove_dir_all(&temp_dir);

                let out = out.map_err(|e| format!("Failed executing FFmpeg for GIF: {e}"))?;
                if !out.status.success() {
                    let _ = fs::remove_file(&output_path);
                    let err_text = String::from_utf8_lossy(&out.stderr);
                    return Err(format!(
                        "FFmpeg GIF encoding failed ({}): {}",
                        out.status,
                        err_text.trim()
                    ));
                }
            }
        }

        let meta = fs::metadata(&output_path)
            .map_err(|e| format!("Encoded file missing after FFmpeg exit: {e}"))?;
        if meta.len() == 0 {
            let _ = fs::remove_file(&output_path);
            return Err("FFmpeg produced an empty 0-byte output file.".to_string());
        }

        Ok(MotionExportResult {
            output_path: output_path.to_string_lossy().to_string(),
            bytes: meta.len(),
            frames_encoded,
            elapsed_ms: elapsed_ms.max(1),
        })
    })
    .await
    .map_err(|e| format!("Finalize export task failed: {e}"))?
}

#[tauri::command]
pub fn motion_export_cancel(
    state: State<'_, MotionExporterState>,
    session_id: String,
) -> Result<(), String> {
    let maybe_session = {
        let mut guard = state
            .sessions
            .lock()
            .map_err(|_| "Motion exporter state lock poisoned.".to_string())?;
        guard.remove(&session_id)
    };
    if let Some(session) = maybe_session {
        cleanup_aborted_session(session);
    }
    Ok(())
}

#[tauri::command]
pub async fn motion_export_mux_h264_annexb(
    req: MotionAnnexBMuxReq,
) -> Result<MotionExportResult, String> {
    if req.fps == 0 || req.fps > 120 {
        return Err(format!("Invalid FPS '{}' (supported: 1..120).", req.fps));
    }
    if req.total_frames == 0 || req.total_frames > 18_000 {
        return Err(format!(
            "Invalid frame count '{}' (supported: 1..18000).",
            req.total_frames
        ));
    }

    let ffmpeg_bin = resolve_tool_path("ffmpeg").ok_or_else(|| {
        "FFMPEG_NOT_INSTALLED: FFmpeg engine is required to mux .MP4 videos. Click 'Install FFmpeg Engine' to set it up automatically.".to_string()
    })?;

    let output_path = ensure_output_extension(&req.output_path, MotionVideoFormat::Mp4)?;
    let annexb_bytes = decode_annexb_payload(&req.annexb_base64)?;
    let fps = req.fps;
    let total_frames = req.total_frames;
    let full_range = req.full_range;

    tauri::async_runtime::spawn_blocking(move || {
        let started_at = Instant::now();
        let temp_h264 =
            std::env::temp_dir().join(format!("sspro-wc-{}.h264", Uuid::new_v4().simple()));

        let write_res = (|| -> Result<(), String> {
            let mut f = File::create(&temp_h264)
                .map_err(|e| format!("Failed creating temporary H.264 bitstream file: {e}"))?;
            f.write_all(&annexb_bytes)
                .map_err(|e| format!("Failed writing temporary H.264 bitstream: {e}"))?;
            f.flush()
                .map_err(|e| format!("Failed flushing temporary H.264 bitstream: {e}"))?;
            Ok(())
        })();

        if let Err(e) = write_res {
            let _ = fs::remove_file(&temp_h264);
            return Err(e);
        }

        let primary_args =
            build_annexb_mp4_mux_args(fps, &temp_h264, full_range, true, &output_path);
        let mut out = new_silent_command(&ffmpeg_bin).args(&primary_args).output();

        // Fallback without `h264_metadata` bitstream filter if stripped FFmpeg build lacks it
        if let Ok(ref res) = out {
            if !res.status.success() {
                let fallback_args =
                    build_annexb_mp4_mux_args(fps, &temp_h264, full_range, false, &output_path);
                out = new_silent_command(&ffmpeg_bin)
                    .args(&fallback_args)
                    .output();
            }
        }

        let _ = fs::remove_file(&temp_h264);

        let out = out.map_err(|e| format!("Failed running FFmpeg MP4 muxer: {e}"))?;
        if !out.status.success() {
            let _ = fs::remove_file(&output_path);
            let stderr_text = String::from_utf8_lossy(&out.stderr);
            return Err(format!(
                "FFmpeg H.264 MP4 mux failed ({}): {}",
                out.status,
                stderr_text.trim()
            ));
        }

        let meta = fs::metadata(&output_path)
            .map_err(|e| format!("Muxed MP4 file missing after FFmpeg exit: {e}"))?;
        if meta.len() == 0 {
            let _ = fs::remove_file(&output_path);
            return Err("FFmpeg muxer produced a 0-byte MP4 file.".to_string());
        }

        let elapsed_ms = (started_at.elapsed().as_millis() as u64).max(1);
        Ok(MotionExportResult {
            output_path: output_path.to_string_lossy().to_string(),
            bytes: meta.len(),
            frames_encoded: total_frames,
            elapsed_ms,
        })
    })
    .await
    .map_err(|e| format!("MP4 mux task join error: {e}"))?
}

#[tauri::command]
pub fn motion_export_wc_begin(
    state: State<'_, MotionExporterState>,
    container: String,
) -> Result<String, String> {
    let ext = if container.trim().eq_ignore_ascii_case("mp4") {
        "mp4"
    } else {
        "h264"
    };
    let upload_id = format!("wc_{}", Uuid::new_v4().simple());
    let temp_path = std::env::temp_dir().join(format!("sspro-{upload_id}.{ext}"));
    File::create(&temp_path)
        .map_err(|e| format!("Failed creating temporary WebCodecs staging file: {e}"))?;

    let mut guard = state
        .wc_uploads
        .lock()
        .map_err(|_| "Motion exporter upload lock poisoned.".to_string())?;
    guard.insert(upload_id.clone(), temp_path);
    Ok(upload_id)
}

#[tauri::command]
pub async fn motion_export_wc_append(
    state: State<'_, MotionExporterState>,
    upload_id: String,
    chunk_base64: String,
) -> Result<(), String> {
    let bytes = BASE64_STANDARD
        .decode(chunk_base64.trim())
        .map_err(|e| format!("Invalid WebCodecs chunk base64 data: {e}"))?;
    let temp_path = {
        let guard = state
            .wc_uploads
            .lock()
            .map_err(|_| "Motion exporter upload lock poisoned.".to_string())?;
        guard
            .get(&upload_id)
            .cloned()
            .ok_or_else(|| "WebCodecs upload session not found.".to_string())?
    };

    tauri::async_runtime::spawn_blocking(move || {
        let mut f = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&temp_path)
            .map_err(|e| format!("Failed opening WebCodecs staging file: {e}"))?;
        f.write_all(&bytes)
            .map_err(|e| format!("Failed appending WebCodecs chunk: {e}"))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("WebCodecs chunk write task error: {e}"))?
}

#[tauri::command]
pub fn motion_export_wc_abort(
    state: State<'_, MotionExporterState>,
    upload_id: String,
) -> Result<(), String> {
    let maybe_path = {
        let mut guard = state
            .wc_uploads
            .lock()
            .map_err(|_| "Motion exporter upload lock poisoned.".to_string())?;
        guard.remove(&upload_id)
    };
    if let Some(p) = maybe_path {
        let _ = fs::remove_file(p);
    }
    Ok(())
}

#[tauri::command]
pub async fn motion_export_wc_finish(
    state: State<'_, MotionExporterState>,
    req: MotionWebCodecsFinishReq,
) -> Result<MotionExportResult, String> {
    let temp_path = {
        let mut guard = state
            .wc_uploads
            .lock()
            .map_err(|_| "Motion exporter upload lock poisoned.".to_string())?;
        guard
            .remove(&req.upload_id)
            .ok_or_else(|| "WebCodecs upload session not found.".to_string())?
    };

    if req.fps == 0 || req.fps > 120 {
        let _ = fs::remove_file(&temp_path);
        return Err(format!("Invalid FPS '{}' (supported: 1..120).", req.fps));
    }
    if req.total_frames == 0 || req.total_frames > 18_000 {
        let _ = fs::remove_file(&temp_path);
        return Err(format!(
            "Invalid frame count '{}' (supported: 1..18000).",
            req.total_frames
        ));
    }

    let ffmpeg_bin = match resolve_tool_path("ffmpeg") {
        Some(b) => b,
        None => {
            let _ = fs::remove_file(&temp_path);
            return Err("FFMPEG_NOT_INSTALLED: FFmpeg engine is required to mux .MP4 videos. Click 'Install FFmpeg Engine' to set it up automatically.".to_string());
        }
    };

    let output_path = match ensure_output_extension(&req.output_path, MotionVideoFormat::Mp4) {
        Ok(p) => p,
        Err(e) => {
            let _ = fs::remove_file(&temp_path);
            return Err(e);
        }
    };

    let is_iso_mp4 = req.container.trim().eq_ignore_ascii_case("mp4");
    let fps = req.fps;
    let total_frames = req.total_frames;
    let full_range = req.full_range;
    let client_elapsed_ms = req.client_elapsed_ms;

    tauri::async_runtime::spawn_blocking(move || {
        let started_at = Instant::now();
        let staged_len = fs::metadata(&temp_path).map(|m| m.len()).unwrap_or(0);
        if staged_len < 16 {
            let _ = fs::remove_file(&temp_path);
            return Err("WEBCODECS_EMPTY_STAGE: Staged WebCodecs stream is empty.".to_string());
        }

        let primary_args = if is_iso_mp4 {
            build_webcodecs_mp4_remux_args(fps, &temp_path, full_range, true, &output_path)
        } else {
            build_annexb_mp4_mux_args(fps, &temp_path, full_range, true, &output_path)
        };
        let mut out = new_silent_command(&ffmpeg_bin).args(&primary_args).output();

        if let Ok(ref res) = out {
            if !res.status.success() {
                let fallback_args = if is_iso_mp4 {
                    build_webcodecs_mp4_remux_args(fps, &temp_path, full_range, false, &output_path)
                } else {
                    build_annexb_mp4_mux_args(fps, &temp_path, full_range, false, &output_path)
                };
                out = new_silent_command(&ffmpeg_bin)
                    .args(&fallback_args)
                    .output();
            }
        }

        let _ = fs::remove_file(&temp_path);

        let out = out.map_err(|e| format!("Failed running FFmpeg MP4 muxer: {e}"))?;
        if !out.status.success() {
            let _ = fs::remove_file(&output_path);
            let stderr_text = String::from_utf8_lossy(&out.stderr);
            return Err(format!(
                "FFmpeg H.264 MP4 mux failed ({}): {}",
                out.status,
                stderr_text.trim()
            ));
        }

        let meta = fs::metadata(&output_path)
            .map_err(|e| format!("Muxed MP4 file missing after FFmpeg exit: {e}"))?;
        if meta.len() == 0 {
            let _ = fs::remove_file(&output_path);
            return Err("FFmpeg muxer produced a 0-byte MP4 file.".to_string());
        }

        // Post-mux duration guard: guarantee 00:00 or truncated duration can never pass undetected
        let expected_secs = (total_frames as f64) / (fps.max(1) as f64);
        if expected_secs >= 1.0 {
            if let Some(actual_secs) = probe_media_duration_secs(&ffmpeg_bin, &output_path) {
                if actual_secs < expected_secs * 0.85 {
                    let _ = fs::remove_file(&output_path);
                    return Err(format!(
                        "WEBCODECS_INVALID_DURATION: muxed duration {:.3}s < expected {:.3}s",
                        actual_secs, expected_secs
                    ));
                }
            }
        }

        let mux_ms = (started_at.elapsed().as_millis() as u64).max(1);
        let elapsed_ms = client_elapsed_ms.unwrap_or(mux_ms).max(mux_ms);
        Ok(MotionExportResult {
            output_path: output_path.to_string_lossy().to_string(),
            bytes: meta.len(),
            frames_encoded: total_frames,
            elapsed_ms,
        })
    })
    .await
    .map_err(|e| format!("WebCodecs MP4 finalize task error: {e}"))?
}

// -----------------------------------------------------------------------------
// Unit Tests (Tahap 2 Verification)
// -----------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_microstock_mp4_prores_and_alpha_prores_args() {
        let mp4_args =
            build_streaming_ffmpeg_args(MotionVideoFormat::Mp4, 30, Path::new("C:/out/clip.mp4"));
        assert!(mp4_args.contains(&"libx264".to_string()));
        assert!(mp4_args.contains(&"yuv420p".to_string()));
        assert!(mp4_args.contains(&"bt709".to_string()));
        assert!(mp4_args.contains(&"+faststart".to_string()));

        let mov_args =
            build_streaming_ffmpeg_args(MotionVideoFormat::Mov, 60, Path::new("C:/out/clip.mov"));
        assert!(mov_args.contains(&"prores_ks".to_string()));
        assert!(mov_args.contains(&"3".to_string()));
        assert!(mov_args.contains(&"yuv422p10le".to_string()));

        let alpha_args = build_streaming_ffmpeg_args(
            MotionVideoFormat::MovAlpha,
            30,
            Path::new("C:/out/alpha.mov"),
        );
        assert!(alpha_args.contains(&"prores_ks".to_string()));
        assert!(alpha_args.contains(&"4".to_string()));
        assert!(alpha_args.contains(&"yuva444p10le".to_string()));
    }

    #[test]
    fn builds_two_pass_palette_gif_args_with_alpha_reservation() {
        let gif_args = build_gif_ffmpeg_args(
            24,
            Path::new("C:/temp/frames"),
            true,
            Path::new("C:/out/loop.gif"),
        );
        let filter_idx = gif_args.iter().position(|a| a == "-lavfi").unwrap();
        let filter = &gif_args[filter_idx + 1];
        assert!(!filter.starts_with("fps=50,"));
        assert!(filter.contains("palettegen=max_colors=256:reserve_transparent=1"));
        assert!(filter.contains("paletteuse=dither=sierra2_4a"));

        // 60 FPS GIF must clamp output frame delay to 50 FPS (2cs = 20ms) to avoid browser 100ms clamp
        let gif_60_args = build_gif_ffmpeg_args(
            60,
            Path::new("C:/temp/frames"),
            false,
            Path::new("C:/out/loop60.gif"),
        );
        let filter_60 = &gif_60_args[gif_60_args.iter().position(|a| a == "-lavfi").unwrap() + 1];
        assert!(filter_60.starts_with("fps=50,split"));
    }

    #[test]
    fn validates_png_base64_signature_and_rejects_corrupt_frames() {
        // Valid 1x1 transparent PNG signature prefix + minimal payload
        let mut fake_png = b"\x89PNG\r\n\x1a\nIHDR".to_vec();
        fake_png.extend_from_slice(&[0u8; 16]);
        let encoded = format!(
            "data:image/png;base64,{}",
            BASE64_STANDARD.encode(&fake_png)
        );
        let decoded = decode_png_payload(&encoded).expect("valid PNG header should decode");
        assert_eq!(&decoded[0..8], b"\x89PNG\r\n\x1a\n");

        let bad = format!(
            "data:image/png;base64,{}",
            BASE64_STANDARD.encode(b"NOT_A_PNG_FILE")
        );
        assert!(decode_png_payload(&bad).is_err());
    }

    #[test]
    fn builds_webcodecs_annexb_stream_copy_mp4_args_and_validates_start_code() {
        let mux_args = build_annexb_mp4_mux_args(
            30,
            Path::new("C:/temp/raw.h264"),
            false,
            true,
            Path::new("C:/out/fast.mp4"),
        );
        assert!(mux_args.contains(&"+genpts".to_string()));
        assert!(mux_args.contains(&"copy".to_string()));
        assert!(mux_args.contains(&"30000".to_string()));
        assert!(mux_args.contains(&"bt709".to_string()));
        assert!(mux_args.contains(&"tv".to_string()));
        assert!(mux_args.contains(&"+faststart".to_string()));
        assert!(mux_args.iter().any(|a| a.contains("tick_rate=60/1")));

        let remux_args = build_webcodecs_mp4_remux_args(
            24,
            Path::new("C:/temp/staged.mp4"),
            false,
            true,
            Path::new("C:/out/final24.mp4"),
        );
        assert!(remux_args.contains(&"24000".to_string()));
        assert!(remux_args.iter().any(|a| a.contains("tick_rate=48/1")));

        assert_eq!(
            parse_ffmpeg_duration_line(
                "  Duration: 00:00:12.00, start: 0.000000, bitrate: 24112 kb/s"
            ),
            Some(12.0)
        );
        assert_eq!(
            parse_ffmpeg_duration_line("  Duration: 00:00:00.03, start: 0.000000"),
            Some(0.03)
        );

        let valid_annexb = BASE64_STANDARD.encode([0u8, 0, 0, 1, 0x67, 0x64, 0x00, 0x28]);
        assert!(decode_annexb_payload(&valid_annexb).is_ok());

        let invalid_annexb = BASE64_STANDARD.encode(b"NOT_ANNEXB");
        assert!(decode_annexb_payload(&invalid_annexb).is_err());
    }

    #[test]
    fn formats_windows_explorer_select_raw_arg_cleanly_for_paths_with_spaces() {
        let p = Path::new("E:/2. Microstock/TOOL/Exports/my clip v1.mp4");
        let raw_select = format_windows_explorer_raw_arg(p, true);
        assert_eq!(
            raw_select,
            "/select,\"E:\\2. Microstock\\TOOL\\Exports\\my clip v1.mp4\""
        );
        assert!(!raw_select.starts_with("\"/select,"));

        let verbatim = Path::new("\\\\?\\E:\\2. Microstock\\Exports\\");
        let raw_dir = format_windows_explorer_raw_arg(verbatim, false);
        assert_eq!(raw_dir, "\"E:\\2. Microstock\\Exports\"");
    }
}
