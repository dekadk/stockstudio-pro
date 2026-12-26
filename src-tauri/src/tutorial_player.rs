use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Mutex;
use std::time::Duration;

use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::window::Color;
use tauri::{AppHandle, Manager, Runtime, WebviewUrl};
use url::Url;

const TUTORIAL_PLAYER_LABEL: &str = "tool-tutorial-player";
const ALLOWED_YOUTUBE_HOSTS: &[&str] = &[
    "youtube.com",
    "youtube-nocookie.com",
    "youtu.be",
    "googlevideo.com",
    "ytimg.com",
    "ggpht.com",
    "googleusercontent.com",
    "google.com",
    "gstatic.com",
];

#[derive(Default)]
pub struct TutorialPlayerState {
    operation: Mutex<()>,
    server_port: Mutex<Option<u16>>,
}

fn validate_bounds(x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    if !x.is_finite()
        || !y.is_finite()
        || !width.is_finite()
        || !height.is_finite()
        || width <= 0.0
        || height <= 0.0
    {
        return Err("invalid tutorial player viewport bounds".to_string());
    }
    Ok(())
}

pub fn validate_youtube_video_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.len() == 11
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        Ok(trimmed.to_string())
    } else {
        Err("ID video YouTube tidak valid.".to_string())
    }
}

fn is_allowed_youtube_host(host: &str) -> bool {
    let clean = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if clean.is_empty() {
        return false;
    }
    ALLOWED_YOUTUBE_HOSTS
        .iter()
        .any(|allowed| clean == *allowed || clean.ends_with(&format!(".{allowed}")))
}

pub fn is_allowed_tutorial_navigation(url: &Url, allowed_port: u16) -> bool {
    match url.scheme() {
        "about" | "blob" | "data" => true,
        "http" => {
            url.username().is_empty()
                && url.password().is_none()
                && url.host_str() == Some("127.0.0.1")
                && url.port() == Some(allowed_port)
                && url.path().starts_with("/player")
        }
        "https" => {
            url.username().is_empty()
                && url.password().is_none()
                && url.host_str().map(is_allowed_youtube_host).unwrap_or(false)
        }
        _ => false,
    }
}

fn build_player_html(video_id: &str, port: u16) -> String {
    format!(
        r#"<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="referrer" content="origin" />
  <style>
    html, body {{ margin: 0; padding: 0; width: 100%; height: 100%; background: #0d0f13; overflow: hidden; }}
    iframe {{ position: fixed; inset: 0; width: 100%; height: 100%; border: 0; background: #0d0f13; }}
  </style>
</head>
<body>
  <iframe
    src="https://www.youtube.com/embed/{video_id}?autoplay=1&rel=0&modestbranding=1&playsinline=1&origin=http%3A%2F%2F127.0.0.1%3A{port}"
    referrerpolicy="origin"
    allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
    allowfullscreen
  ></iframe>
</body>
</html>"#
    )
}

fn handle_loopback_client(mut stream: TcpStream, port: u16) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));

    let mut buffer = [0u8; 4096];
    let bytes_read = match stream.read(&mut buffer) {
        Ok(n) if n > 0 => n,
        _ => return,
    };

    let request = String::from_utf8_lossy(&buffer[..bytes_read]);
    let first_line = request.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path_and_query = parts.next().unwrap_or("");

    if method != "GET" && method != "HEAD" {
        let resp =
            "HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        let _ = stream.write_all(resp.as_bytes());
        return;
    }

    let parsed = Url::parse(&format!("http://127.0.0.1:{port}{path_and_query}"));
    let valid_id = parsed
        .ok()
        .filter(|u| u.path() == "/player")
        .and_then(|u| {
            u.query_pairs()
                .find(|(k, _)| k == "v")
                .map(|(_, v)| v.into_owned())
        })
        .and_then(|raw| validate_youtube_video_id(&raw).ok());

    let Some(video_id) = valid_id else {
        let resp = "HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: 15\r\nConnection: close\r\n\r\nInvalid request";
        let _ = stream.write_all(resp.as_bytes());
        return;
    };

    let body = build_player_html(&video_id, port);
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: origin\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    if method == "GET" {
        let _ = stream.write_all(body.as_bytes());
    }
    let _ = stream.flush();
}

fn ensure_embed_loopback_server(state: &TutorialPlayerState) -> Result<u16, String> {
    let mut guard = state
        .server_port
        .lock()
        .map_err(|_| "tutorial player server state unavailable".to_string())?;
    if let Some(port) = *guard {
        return Ok(port);
    }

    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("Gagal memulai server pemutar tutorial lokal: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Gagal membaca port pemutar tutorial lokal: {e}"))?
        .port();

    std::thread::spawn(move || {
        for incoming in listener.incoming() {
            if let Ok(stream) = incoming {
                handle_loopback_client(stream, port);
            }
        }
    });

    *guard = Some(port);
    Ok(port)
}

pub fn open<R: Runtime>(
    app: &AppHandle<R>,
    video_id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    validate_bounds(x, y, width, height)?;
    let valid_id = validate_youtube_video_id(&video_id)?;

    let state = app.state::<TutorialPlayerState>();
    let _op = state
        .operation
        .lock()
        .map_err(|_| "tutorial player state unavailable".to_string())?;

    let port = ensure_embed_loopback_server(&state)?;
    let target_str = format!("http://127.0.0.1:{port}/player?v={valid_id}");
    let target_url =
        Url::parse(&target_str).map_err(|e| format!("URL pemutar tutorial tidak valid: {e}"))?;

    if let Some(existing) = app.get_webview(TUTORIAL_PLAYER_LABEL) {
        let current_live = existing.url().ok().map(|u| u.as_str().to_string());
        if current_live.as_deref() != Some(target_str.as_str()) {
            existing
                .navigate(target_url)
                .map_err(|e| format!("Gagal memuat video tutorial: {e}"))?;
        }
        existing
            .set_position(tauri::LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
        existing
            .set_size(tauri::LogicalSize::new(width, height))
            .map_err(|e| e.to_string())?;
        existing.show().map_err(|e| e.to_string())?;
        return Ok(());
    }

    let window = app
        .get_window("main")
        .ok_or_else(|| "main window not found".to_string())?;

    let mut builder = WebviewBuilder::new(TUTORIAL_PLAYER_LABEL, WebviewUrl::External(target_url))
        .background_color(Color(13, 15, 19, 255))
        .on_navigation(move |nav_url| is_allowed_tutorial_navigation(nav_url, port))
        .on_new_window(|_, _| NewWindowResponse::Deny);

    if let Ok(local_dir) = app.path().app_local_data_dir() {
        let profile_dir = local_dir.join("tutorial-player-webview");
        if std::fs::create_dir_all(&profile_dir).is_ok() {
            builder = builder.data_directory(profile_dir);
        }
    }

    let child = window
        .add_child(
            builder,
            tauri::LogicalPosition::new(x, y),
            tauri::LogicalSize::new(width, height),
        )
        .map_err(|e| format!("Gagal menginisialisasi pemutar video tutorial: {e}"))?;
    child
        .set_position(tauri::LogicalPosition::new(x, y))
        .map_err(|e| e.to_string())?;
    child
        .set_size(tauri::LogicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    child.show().map_err(|e| e.to_string())?;
    Ok(())
}

pub fn resize<R: Runtime>(
    app: &AppHandle<R>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    validate_bounds(x, y, width, height)?;
    let state = app.state::<TutorialPlayerState>();
    let _op = state
        .operation
        .lock()
        .map_err(|_| "tutorial player state unavailable".to_string())?;

    if let Some(existing) = app.get_webview(TUTORIAL_PLAYER_LABEL) {
        existing
            .set_position(tauri::LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
        existing
            .set_size(tauri::LogicalSize::new(width, height))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn close<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let state = app.state::<TutorialPlayerState>();
    let _op = state
        .operation
        .lock()
        .map_err(|_| "tutorial player state unavailable".to_string())?;

    if let Some(existing) = app.get_webview(TUTORIAL_PLAYER_LABEL) {
        let _ = existing.hide();
        if let Ok(blank) = Url::parse("about:blank") {
            let _ = existing.navigate(blank);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        ensure_embed_loopback_server, is_allowed_tutorial_navigation, validate_youtube_video_id,
        TutorialPlayerState,
    };
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use url::Url;

    #[test]
    fn validates_youtube_video_ids_strictly() {
        assert_eq!(
            validate_youtube_video_id("dQw4w9WgXcQ").as_deref(),
            Ok("dQw4w9WgXcQ")
        );
        assert_eq!(
            validate_youtube_video_id("  abc_123-XYZ  ").as_deref(),
            Ok("abc_123-XYZ")
        );
        for bad in [
            "",
            "short",
            "too_long_video_id",
            "bad/id12345",
            "bad?id12345",
        ] {
            assert!(validate_youtube_video_id(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn enforces_tutorial_player_navigation_allowlist() {
        let port = 43210;
        for allowed in [
            "http://127.0.0.1:43210/player?v=dQw4w9WgXcQ",
            "https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1",
            "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
            "https://rr1---sn-test.googlevideo.com/videoplayback",
            "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
            "about:blank",
        ] {
            let parsed = Url::parse(allowed).unwrap();
            assert!(is_allowed_tutorial_navigation(&parsed, port), "{allowed}");
        }

        for blocked in [
            "http://127.0.0.1:9999/player?v=dQw4w9WgXcQ",
            "http://127.0.0.1:43210/other",
            "https://evil.example.com/embed/dQw4w9WgXcQ",
            "https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ",
            "file:///C:/Windows/System32/cmd.exe",
            "javascript:alert(1)",
            "ipc://localhost/test",
            "tauri://localhost/index.html",
        ] {
            let parsed = Url::parse(blocked).unwrap();
            assert!(!is_allowed_tutorial_navigation(&parsed, port), "{blocked}");
        }
    }

    #[test]
    fn serves_loopback_embed_html_and_rejects_invalid_video_id() {
        let state = TutorialPlayerState::default();
        let port = ensure_embed_loopback_server(&state).expect("starts loopback server");

        let mut ok_stream = TcpStream::connect(("127.0.0.1", port)).expect("connects ok");
        ok_stream
            .write_all(b"GET /player?v=dQw4w9WgXcQ HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .unwrap();
        let mut ok_resp = String::new();
        ok_stream.read_to_string(&mut ok_resp).unwrap();
        assert!(ok_resp.starts_with("HTTP/1.1 200 OK"), "{ok_resp}");
        assert!(ok_resp.contains("https://www.youtube.com/embed/dQw4w9WgXcQ?"));
        assert!(ok_resp.contains("referrerpolicy=\"origin\""));

        let mut bad_stream = TcpStream::connect(("127.0.0.1", port)).expect("connects bad");
        bad_stream
            .write_all(b"GET /player?v=invalid HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .unwrap();
        let mut bad_resp = String::new();
        bad_stream.read_to_string(&mut bad_resp).unwrap();
        assert!(
            bad_resp.starts_with("HTTP/1.1 400 Bad Request"),
            "{bad_resp}"
        );
    }
}
