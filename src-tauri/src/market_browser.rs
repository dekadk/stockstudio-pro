use std::net::IpAddr;
use std::sync::Mutex;

use serde::Serialize;
use tauri::webview::{PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl};
use url::Url;

const MARKET_BROWSER_LABEL: &str = "market-insight-browser";
const MARKET_BROWSER_NAV_EVENT: &str = "stockstudio-market-browser-nav";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketBrowserNavState {
    pub current_url: String,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub is_loading: bool,
    pub is_visible: bool,
}

#[derive(Default)]
struct MarketBrowserInner {
    history: Vec<String>,
    cursor: usize,
    is_loading: bool,
    is_visible: bool,
}

impl MarketBrowserInner {
    fn record_url(&mut self, next_url: String) {
        if next_url.is_empty() || next_url == "about:blank" {
            return;
        }
        if let Some(idx) = self.history.iter().rposition(|u| u == &next_url) {
            self.cursor = idx;
            return;
        }
        if !self.history.is_empty() && self.cursor + 1 < self.history.len() {
            self.history.truncate(self.cursor + 1);
        }
        self.history.push(next_url);
        if self.history.len() > 64 {
            let overflow = self.history.len() - 64;
            self.history.drain(0..overflow);
        }
        self.cursor = self.history.len().saturating_sub(1);
    }

    fn current_url(&self) -> String {
        self.history
            .get(self.cursor)
            .cloned()
            .unwrap_or_default()
    }

    fn can_go_back(&self) -> bool {
        self.cursor > 0
    }

    fn can_go_forward(&self) -> bool {
        !self.history.is_empty() && self.cursor + 1 < self.history.len()
    }

    fn to_nav_state(&self) -> MarketBrowserNavState {
        MarketBrowserNavState {
            current_url: self.current_url(),
            can_go_back: self.can_go_back(),
            can_go_forward: self.can_go_forward(),
            is_loading: self.is_loading,
            is_visible: self.is_visible,
        }
    }
}

#[derive(Default)]
pub struct MarketBrowserState {
    operation: Mutex<()>,
    inner: Mutex<MarketBrowserInner>,
}

fn validate_bounds(x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    if !x.is_finite()
        || !y.is_finite()
        || !width.is_finite()
        || !height.is_finite()
        || width <= 0.0
        || height <= 0.0
    {
        return Err("invalid browser viewport bounds".to_string());
    }
    Ok(())
}

pub fn is_public_web_host(host: &str) -> bool {
    let clean = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if clean.is_empty()
        || clean == "localhost"
        || clean.ends_with(".localhost")
        || clean.ends_with(".local")
        || clean.ends_with(".internal")
    {
        return false;
    }

    if let Ok(ip) = clean.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => {
                !v4.is_loopback()
                    && !v4.is_private()
                    && !v4.is_link_local()
                    && !v4.is_unspecified()
                    && !v4.is_broadcast()
                    && !v4.is_documentation()
            }
            IpAddr::V6(v6) => {
                !v6.is_loopback()
                    && !v6.is_unspecified()
                    && (v6.segments()[0] & 0xfe00) != 0xfc00
                    && (v6.segments()[0] & 0xffc0) != 0xfe80
            }
        };
    }

    clean.contains('.')
}

pub fn normalize_and_validate_research_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Masukkan URL yang valid.".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("URL tidak valid.".to_string());
    }

    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };

    let parsed = Url::parse(&with_scheme).map_err(|_| "Format URL tidak valid.".to_string())?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return Err("Hanya URL http:// atau https:// yang didukung.".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URL tidak boleh memuat kredensial.".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "Host URL tidak ditemukan.".to_string())?;
    if !is_public_web_host(host) {
        return Err("Hanya domain website publik yang diizinkan di Market Browser.".to_string());
    }

    Ok(parsed)
}

pub fn is_allowed_research_navigation(url: &Url) -> bool {
    match url.scheme() {
        "https" | "http" => {
            url.username().is_empty()
                && url.password().is_none()
                && url.host_str().map(is_public_web_host).unwrap_or(false)
        }
        "about" | "blob" | "data" => true,
        _ => false,
    }
}

pub fn open<R: Runtime>(
    app: &AppHandle<R>,
    raw_url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<MarketBrowserNavState, String> {
    validate_bounds(x, y, width, height)?;
    let validated = normalize_and_validate_research_url(&raw_url)?;
    let target_str = validated.as_str().to_string();

    let state = app.state::<MarketBrowserState>();
    let _op = state
        .operation
        .lock()
        .map_err(|_| "market browser state unavailable".to_string())?;

    if let Some(existing) = app.get_webview(MARKET_BROWSER_LABEL) {
        let current_live = existing.url().ok().map(|u| u.as_str().to_string());
        let should_nav = current_live.as_deref() != Some(target_str.as_str());
        if should_nav {
            existing
                .navigate(validated)
                .map_err(|e| format!("Gagal membuka URL: {e}"))?;
        }
        existing
            .set_position(tauri::LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
        existing
            .set_size(tauri::LogicalSize::new(width, height))
            .map_err(|e| e.to_string())?;
        existing.show().map_err(|e| e.to_string())?;
        let _ = existing.set_focus();

        let nav_state = {
            let mut inner = state
                .inner
                .lock()
                .map_err(|_| "market browser metadata unavailable".to_string())?;
            inner.is_visible = true;
            if should_nav {
                inner.is_loading = true;
                inner.record_url(target_str);
            } else if let Some(live) = current_live {
                inner.record_url(live);
            }
            inner.to_nav_state()
        };
        let _ = app.emit(MARKET_BROWSER_NAV_EVENT, nav_state.clone());
        return Ok(nav_state);
    }

    let window = app
        .get_window("main")
        .ok_or_else(|| "main window not found".to_string())?;

    let load_app = app.clone();
    let nw_app = app.clone();
    let mut builder = WebviewBuilder::new(MARKET_BROWSER_LABEL, WebviewUrl::External(validated))
        .on_navigation(|nav_url| is_allowed_research_navigation(nav_url))
        .on_new_window(move |popup_url, _features| {
            // Redirect target="_blank" asset links directly into our single Market Browser pane
            // so the user stays in StockStudio Pro and always sees the new URL in the editable address bar.
            if is_allowed_research_navigation(&popup_url)
                && matches!(popup_url.scheme(), "https" | "http")
            {
                let redirect_app = nw_app.clone();
                let target = popup_url.clone();
                tauri::async_runtime::spawn(async move {
                    let target_str = target.as_str().to_string();
                    let inner_app = redirect_app.clone();
                    let _ = redirect_app.run_on_main_thread(move || {
                        if let Some(wv) = inner_app.get_webview(MARKET_BROWSER_LABEL) {
                            let _ = wv.navigate(target);
                        }
                        if let Ok(mut guard) = inner_app.state::<MarketBrowserState>().inner.lock()
                        {
                            guard.is_loading = true;
                            guard.record_url(target_str);
                            let _ = inner_app.emit(MARKET_BROWSER_NAV_EVENT, guard.to_nav_state());
                        }
                    });
                });
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .on_page_load(move |webview, payload| {
            let state = load_app.state::<MarketBrowserState>();
            let (ensure_visible, nav_update) = if let Ok(mut inner) = state.inner.lock() {
                match payload.event() {
                    PageLoadEvent::Started => {
                        inner.is_loading = true;
                        inner.record_url(payload.url().as_str().to_string());
                    }
                    PageLoadEvent::Finished => {
                        inner.is_loading = false;
                        inner.record_url(payload.url().as_str().to_string());
                    }
                }
                (inner.is_visible, Some(inner.to_nav_state()))
            } else {
                (false, None)
            };
            if ensure_visible {
                let _ = webview.show();
            }
            if let Some(nav_state) = nav_update {
                let _ = load_app.emit(MARKET_BROWSER_NAV_EVENT, nav_state);
            }
        });

    if let Ok(local_dir) = app.path().app_local_data_dir() {
        let profile_dir = local_dir.join("market-browser-webview");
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
        .map_err(|e| format!("Gagal menginisialisasi Market Browser: {e}"))?;
    child
        .set_position(tauri::LogicalPosition::new(x, y))
        .map_err(|e| e.to_string())?;
    child
        .set_size(tauri::LogicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    child.show().map_err(|e| e.to_string())?;
    let _ = child.set_focus();

    let nav_state = {
        let mut inner = state
            .inner
            .lock()
            .map_err(|_| "market browser metadata unavailable".to_string())?;
        inner.is_visible = true;
        inner.is_loading = true;
        inner.record_url(target_str);
        inner.to_nav_state()
    };
    let _ = app.emit(MARKET_BROWSER_NAV_EVENT, nav_state.clone());
    Ok(nav_state)
}

pub fn navigate_to_url<R: Runtime>(
    app: &AppHandle<R>,
    raw_url: String,
) -> Result<MarketBrowserNavState, String> {
    let validated = normalize_and_validate_research_url(&raw_url)?;
    let target_str = validated.as_str().to_string();

    let state = app.state::<MarketBrowserState>();
    let _op = state
        .operation
        .lock()
        .map_err(|_| "market browser state unavailable".to_string())?;

    let webview = app
        .get_webview(MARKET_BROWSER_LABEL)
        .ok_or_else(|| "Market Browser belum terbuka.".to_string())?;

    webview
        .navigate(validated)
        .map_err(|e| format!("Gagal memuat URL: {e}"))?;
    let _ = webview.set_focus();

    let nav_state = {
        let mut inner = state
            .inner
            .lock()
            .map_err(|_| "market browser metadata unavailable".to_string())?;
        inner.is_loading = true;
        inner.record_url(target_str);
        inner.to_nav_state()
    };
    let _ = app.emit(MARKET_BROWSER_NAV_EVENT, nav_state.clone());
    Ok(nav_state)
}

pub fn control<R: Runtime>(
    app: &AppHandle<R>,
    action: String,
) -> Result<MarketBrowserNavState, String> {
    let state = app.state::<MarketBrowserState>();
    let _op = state
        .operation
        .lock()
        .map_err(|_| "market browser state unavailable".to_string())?;

    let webview = app
        .get_webview(MARKET_BROWSER_LABEL)
        .ok_or_else(|| "Market Browser belum terbuka.".to_string())?;

    let nav_state = {
        let mut inner = state
            .inner
            .lock()
            .map_err(|_| "market browser metadata unavailable".to_string())?;

        match action.as_str() {
            "back" => {
                inner.is_loading = true;
                if inner.cursor > 0 {
                    inner.cursor -= 1;
                }
                webview
                    .eval("window.history.back()")
                    .map_err(|e| e.to_string())?;
            }
            "forward" => {
                inner.is_loading = true;
                if !inner.history.is_empty() && inner.cursor + 1 < inner.history.len() {
                    inner.cursor += 1;
                }
                webview
                    .eval("window.history.forward()")
                    .map_err(|e| e.to_string())?;
            }
            "reload" => {
                inner.is_loading = true;
                webview.reload().map_err(|e| e.to_string())?;
            }
            _ => return Err("unsupported browser action".to_string()),
        }
        inner.to_nav_state()
    };

    let _ = webview.set_focus();
    let _ = app.emit(MARKET_BROWSER_NAV_EVENT, nav_state.clone());
    Ok(nav_state)
}

pub fn resize<R: Runtime>(
    app: &AppHandle<R>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    validate_bounds(x, y, width, height)?;
    let state = app.state::<MarketBrowserState>();
    let _op = state
        .operation
        .lock()
        .map_err(|_| "market browser state unavailable".to_string())?;
    let is_visible = state
        .inner
        .lock()
        .map(|g| g.is_visible)
        .unwrap_or(false);
    if !is_visible {
        return Ok(());
    }
    if let Some(webview) = app.get_webview(MARKET_BROWSER_LABEL) {
        webview
            .set_position(tauri::LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
        webview
            .set_size(tauri::LogicalSize::new(width, height))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn sync_state<R: Runtime>(app: &AppHandle<R>) -> Result<MarketBrowserNavState, String> {
    let state = app.state::<MarketBrowserState>();
    let _op = state
        .operation
        .lock()
        .map_err(|_| "market browser state unavailable".to_string())?;

    let live_url = app
        .get_webview(MARKET_BROWSER_LABEL)
        .and_then(|wv| wv.url().ok())
        .map(|u| u.as_str().to_string());

    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "market browser metadata unavailable".to_string())?;
    if let Some(live) = live_url {
        if !live.is_empty() && live != inner.current_url() {
            inner.record_url(live);
        }
    }
    Ok(inner.to_nav_state())
}

pub fn close<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let state = app.state::<MarketBrowserState>();
    let _op = state
        .operation
        .lock()
        .map_err(|_| "market browser state unavailable".to_string())?;
    if let Some(webview) = app.get_webview(MARKET_BROWSER_LABEL) {
        webview.hide().map_err(|e| e.to_string())?;
    }
    if let Ok(mut inner) = state.inner.lock() {
        inner.is_visible = false;
        inner.is_loading = false;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_validates_public_research_urls() {
        let u1 = normalize_and_validate_research_url("stock.adobe.com/search?k=cute+cat")
            .expect("auto-prepends https://");
        assert_eq!(u1.as_str(), "https://stock.adobe.com/search?k=cute+cat");

        let u2 = normalize_and_validate_research_url(
            "  https://www.vecteezy.com/free-vector/ramadan-lantern  ",
        )
        .expect("trims valid https url");
        assert_eq!(
            u2.as_str(),
            "https://www.vecteezy.com/free-vector/ramadan-lantern"
        );

        for blocked in [
            "",
            "http://localhost:5173/admin",
            "http://127.0.0.1:11434/api/tags",
            "https://192.168.1.1/router",
            "https://10.0.0.5/internal",
            "file:///C:/Windows/win.ini",
            "javascript:alert(1)",
            "https://user:secret@stock.adobe.com/search",
        ] {
            assert!(
                normalize_and_validate_research_url(blocked).is_err(),
                "expected error for {blocked}"
            );
        }
    }
}
