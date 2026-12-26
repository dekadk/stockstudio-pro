use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::Serialize;
use tauri::path::BaseDirectory;
use tauri::webview::{DownloadEvent, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl};

const GOOGLE_FLOW_URL: &str = "https://flow.google";
const WEBVIEW_LABEL_PREFIX: &str = "google-flow";
const MAX_CACHED_WEBVIEWS: usize = 16;
const NAV_STATE_EVENT: &str = "stockstudio-webview-nav-state";

/// Injected into child WebViews to present Gemini Canvas shared apps (`share.gemini.google/*`
/// and `gemini.google.com/share/*`) cleanly full-bleed inside StockStudio Pro without the outer
/// Gemini wrapper chrome (top Gemini logo bar, bottom "Report unsafe content", and "Try Gemini
/// Canvas" CTA). Strictly scoped to top-level Gemini Share pages; no-op on Google Flow, OAuth,
/// or inside the embedded app iframe itself.
const GEMINI_SHARE_CHROME_CLEANUP_SCRIPT: &str = r#"(function () {
  if (window !== window.top) return;

  function isGeminiSharePage() {
    var host = (window.location.hostname || "").toLowerCase();
    var path = (window.location.pathname || "").toLowerCase();
    if (host === "share.gemini.google") return true;
    if (host === "gemini.google.com" && /^\/(u\/\d+\/)?share\//.test(path)) return true;
    return false;
  }

  if (!isGeminiSharePage()) return;

  var STYLE_ID = "stockstudio-gemini-clean-style";
  var CSS_TEXT = [
    "html[data-stockstudio-gemini-clean='1'],",
    "html[data-stockstudio-gemini-clean='1'] body {",
    "  overflow: hidden !important;",
    "  margin: 0 !important;",
    "  padding: 0 !important;",
    "  width: 100vw !important;",
    "  height: 100vh !important;",
    "  background: #0f1115 !important;",
    "}",
    "[data-stockstudio-gemini-chrome='1'] {",
    "  display: none !important;",
    "  visibility: hidden !important;",
    "  opacity: 0 !important;",
    "  pointer-events: none !important;",
    "}",
    "[data-stockstudio-canvas-ancestor='1'] {",
    "  transform: none !important;",
    "  filter: none !important;",
    "  perspective: none !important;",
    "  contain: none !important;",
    "  overflow: visible !important;",
    "  margin: 0 !important;",
    "  padding: 0 !important;",
    "  border: 0 !important;",
    "  border-radius: 0 !important;",
    "  max-width: 100vw !important;",
    "  max-height: 100vh !important;",
    "  width: 100vw !important;",
    "  height: 100vh !important;",
    "}",
    "iframe[data-stockstudio-canvas-frame='1'] {",
    "  position: fixed !important;",
    "  inset: 0 !important;",
    "  top: 0 !important;",
    "  left: 0 !important;",
    "  right: 0 !important;",
    "  bottom: 0 !important;",
    "  width: 100vw !important;",
    "  height: 100vh !important;",
    "  max-width: 100vw !important;",
    "  max-height: 100vh !important;",
    "  margin: 0 !important;",
    "  padding: 0 !important;",
    "  border: 0 !important;",
    "  border-radius: 0 !important;",
    "  z-index: 2147483647 !important;",
    "  background: #0f1115 !important;",
    "}"
  ].join("\n");

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var target = document.head || document.documentElement;
    if (!target) return;
    var style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = CSS_TEXT;
    target.appendChild(style);
  }

  function isIgnoredIframe(iframe) {
    var src = (iframe.getAttribute("src") || "").toLowerCase();
    if (
      src.indexOf("googletagmanager.com") !== -1 ||
      src.indexOf("doubleclick.net") !== -1 ||
      src.indexOf("google-analytics.com") !== -1 ||
      src.indexOf("accounts.google.com") !== -1
    ) {
      return true;
    }
    var wAttr = (iframe.getAttribute("width") || "").trim();
    var hAttr = (iframe.getAttribute("height") || "").trim();
    if (wAttr === "0" || hAttr === "0") return true;
    try {
      var cs = window.getComputedStyle(iframe);
      if (cs.display === "none" || cs.visibility === "hidden") return true;
    } catch (_) {}
    return false;
  }

  function collectIframes(root, out) {
    if (!root || !root.querySelectorAll) return;
    var frames = root.querySelectorAll("iframe");
    for (var i = 0; i < frames.length; i++) {
      out.push(frames[i]);
    }
    var all = root.querySelectorAll("*");
    for (var j = 0; j < all.length; j++) {
      if (all[j].shadowRoot) {
        collectIframes(all[j].shadowRoot, out);
      }
    }
  }

  function findCanvasIframe() {
    var iframes = [];
    collectIframes(document, iframes);
    var best = null;
    var bestScore = 0;
    for (var i = 0; i < iframes.length; i++) {
      var iframe = iframes[i];
      if (isIgnoredIframe(iframe)) continue;
      var rect = iframe.getBoundingClientRect();
      var area = Math.max(0, rect.width) * Math.max(0, rect.height);
      var src = (iframe.getAttribute("src") || "").toLowerCase();
      var isCanvasHint =
        iframe.hasAttribute("srcdoc") ||
        src.indexOf("usercontent.goog") !== -1 ||
        src.indexOf("googleusercontent.com") !== -1 ||
        src.indexOf("blob:") === 0;
      if (rect.width >= 200 && rect.height >= 150) {
        var score = area + (isCanvasHint ? 1000000 : 0);
        if (score > bestScore) {
          bestScore = score;
          best = iframe;
        }
      } else if (isCanvasHint && !best) {
        best = iframe;
        bestScore = 1;
      }
    }
    return best;
  }

  function isNonVisualTag(el) {
    var tag = (el.tagName || "").toUpperCase();
    return tag === "STYLE" || tag === "SCRIPT" || tag === "LINK" || tag === "META" || tag === "TITLE";
  }

  function applyCleanup() {
    try {
      if (!isGeminiSharePage()) return;
      ensureStyle();
      var frame = findCanvasIframe();
      if (!frame) return;

      document.documentElement.setAttribute("data-stockstudio-gemini-clean", "1");
      frame.setAttribute("data-stockstudio-canvas-frame", "1");
      frame.removeAttribute("data-stockstudio-gemini-chrome");

      var current = frame;
      while (current && current !== document.body && current !== document.documentElement) {
        var parent = current.parentElement;
        if (!parent) {
          var rootNode = current.getRootNode && current.getRootNode();
          if (rootNode && rootNode.host) {
            current = rootNode.host;
            continue;
          }
          break;
        }

        var siblings = parent.children;
        for (var i = 0; i < siblings.length; i++) {
          var sib = siblings[i];
          if (sib === current || isNonVisualTag(sib)) continue;
          sib.setAttribute("data-stockstudio-gemini-chrome", "1");
        }

        if (parent !== document.body && parent !== document.documentElement) {
          parent.setAttribute("data-stockstudio-canvas-ancestor", "1");
          parent.removeAttribute("data-stockstudio-gemini-chrome");
        }
        current = parent;
      }
    } catch (_) {}
  }

  var scheduled = false;
  function scheduleCleanup() {
    if (scheduled) return;
    scheduled = true;
    (window.requestAnimationFrame || setTimeout)(function () {
      scheduled = false;
      applyCleanup();
    }, 16);
  }

  function startObserver() {
    applyCleanup();
    if (!document.documentElement) return;
    var observer = new MutationObserver(scheduleCleanup);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener("load", scheduleCleanup, { passive: true });
    window.addEventListener("resize", scheduleCleanup, { passive: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startObserver, { once: true });
  } else {
    startObserver();
  }
})();"#;

/// Hosts the child WebView may navigate to (exact match or a dot-bounded subdomain).
/// Includes Google Flow, Google Gemini, OpenAI ChatGPT, Anthropic Claude, and official
/// SSO / OAuth / challenge hosts (Google, Microsoft, Apple, Auth0, Cloudflare) required
/// for independent per-account login inside isolated WebView2 profiles.
const ALLOWED_NAVIGATION_HOSTS: &[&str] = &[
    // Google Flow & Gemini
    "flow.google",
    "flow.google.com",
    "labs.google",
    "share.gemini.google",
    "gemini.google.com",
    "gemini.google",
    "aistudio.google.com",
    "bard.google.com",
    "g.co",
    "accounts.google.com",
    "accounts.youtube.com",
    "myaccount.google.com",
    "gds.google.com",
    "consent.google.com",
    "ogs.google.com",
    "www.google.com",
    "google.com",
    "gstatic.com",
    "googleusercontent.com",
    "googleapis.com",
    // OpenAI ChatGPT
    "chatgpt.com",
    "chat.openai.com",
    "openai.com",
    "auth.openai.com",
    "auth0.openai.com",
    "platform.openai.com",
    "oaistatic.com",
    "oaiusercontent.com",
    "arkoselabs.com",
    // Anthropic Claude
    "claude.ai",
    "anthropic.com",
    "claudeusercontent.com",
    "stytch.com",
    // Official Cross-Provider SSO & Verification Widgets (Microsoft, Apple, Cloudflare, Stripe)
    "login.microsoftonline.com",
    "login.live.com",
    "account.live.com",
    "account.microsoft.com",
    "msauth.net",
    "msftauth.net",
    "gfx.ms",
    "appleid.apple.com",
    "idmsa.apple.com",
    "icloud.com",
    "challenges.cloudflare.com",
    "cloudflare.com",
    "hcaptcha.com",
    "recaptcha.net",
    "intercom.io",
    "intercomcdn.com",
    "stripe.com",
];

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct NavigationState {
    pub account_id: String,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub is_loading: bool,
    pub current_url: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct WorkspaceSessionInfo {
    pub account_id: String,
    pub tool_id: String,
    pub current_url: String,
    pub is_visible: bool,
    pub reused: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub is_loading: bool,
}

#[derive(Clone, Debug)]
struct CachedSession {
    account_id: String,
    tool_id: String,
    initial_url: String,
    history: Vec<String>,
    history_index: usize,
    is_loading: bool,
    #[allow(dead_code)]
    last_used: u64,
}

impl CachedSession {
    fn new(account_id: String, tool_id: String, initial_url: String, last_used: u64) -> Self {
        Self {
            account_id,
            tool_id,
            history: vec![initial_url.clone()],
            history_index: 0,
            initial_url,
            is_loading: true,
            last_used,
        }
    }

    fn current_url(&self) -> String {
        self.history
            .get(self.history_index)
            .cloned()
            .unwrap_or_else(|| self.initial_url.clone())
    }

    fn can_go_back(&self) -> bool {
        self.history_index > 0
    }

    fn can_go_forward(&self) -> bool {
        self.history_index + 1 < self.history.len()
    }

    fn record_url(&mut self, url: String) {
        if self.history.get(self.history_index).map(String::as_str) == Some(url.as_str()) {
            return;
        }
        // If user clicked Back/Forward, WebView2 loads the adjacent history entry:
        if self.history_index > 0
            && self.history.get(self.history_index - 1).map(String::as_str) == Some(url.as_str())
        {
            self.history_index -= 1;
            return;
        }
        if self.history_index + 1 < self.history.len()
            && self.history.get(self.history_index + 1).map(String::as_str) == Some(url.as_str())
        {
            self.history_index += 1;
            return;
        }
        // Otherwise normal forward navigation: truncate forward stack and push
        self.history.truncate(self.history_index + 1);
        self.history.push(url);
        self.history_index = self.history.len() - 1;
    }

    fn to_nav_state(&self) -> NavigationState {
        NavigationState {
            account_id: self.account_id.clone(),
            can_go_back: self.can_go_back(),
            can_go_forward: self.can_go_forward(),
            is_loading: self.is_loading,
            current_url: self.current_url(),
        }
    }
}

pub fn is_allowed_navigation_url(url: &url::Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let host = match url.host() {
        Some(url::Host::Domain(domain)) => domain.to_ascii_lowercase(),
        _ => return false,
    };
    let host = host.trim_end_matches('.');
    if host.is_empty() {
        return false;
    }
    ALLOWED_NAVIGATION_HOSTS.iter().any(|allowed| {
        host == *allowed
            || host
                .strip_suffix(allowed)
                .map_or(false, |prefix| prefix.ends_with('.') && prefix.len() > 1)
    })
}

/// Whether closing `requested` should mark the manager as hidden.
fn should_mark_hidden(active: Option<&str>, requested: Option<&str>) -> bool {
    match active {
        Some(active_id) => requested.map_or(true, |requested_id| requested_id == active_id),
        None => false,
    }
}

/// Whether an initialization/page-load callback for `loaded_account_id` should
/// re-assert WebView visibility (only when that account is still active and visible).
fn should_ensure_visible_on_page_load(
    active: Option<&str>,
    is_visible: bool,
    loaded_account_id: &str,
) -> bool {
    is_visible && active == Some(loaded_account_id)
}

pub struct WebviewManager {
    active_account_id: Mutex<Option<String>>,
    visible: Mutex<bool>,
    cached_sessions: Mutex<HashMap<String, CachedSession>>,
    usage_counter: Mutex<u64>,
    operation: Mutex<()>,
}

impl Default for WebviewManager {
    fn default() -> Self {
        Self {
            active_account_id: Mutex::new(None),
            visible: Mutex::new(false),
            cached_sessions: Mutex::new(HashMap::new()),
            usage_counter: Mutex::new(0),
            operation: Mutex::new(()),
        }
    }
}

fn webview_label(account_id: &str) -> String {
    format!("{WEBVIEW_LABEL_PREFIX}-{account_id}")
}

fn normalize_tool_id(tool_id: Option<&str>) -> String {
    match tool_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id)
            if id.len() <= 64
                && id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') =>
        {
            id.to_ascii_lowercase()
        }
        _ => "default".to_string(),
    }
}

fn touch_session(
    state: &WebviewManager,
    account_id: &str,
    tool_id: String,
    initial_url: String,
    navigated: bool,
) -> Result<NavigationState, String> {
    let mut counter = state
        .usage_counter
        .lock()
        .map_err(|_| "webview state unavailable")?;
    *counter = counter.wrapping_add(1);
    let mut cached = state
        .cached_sessions
        .lock()
        .map_err(|_| "webview state unavailable")?;
    let entry = cached
        .entry(account_id.to_string())
        .and_modify(|existing| {
            existing.tool_id = tool_id.clone();
            existing.initial_url = initial_url.clone();
            existing.last_used = *counter;
            if navigated {
                existing.is_loading = true;
                existing.record_url(initial_url.clone());
            }
        })
        .or_insert_with(|| {
            CachedSession::new(account_id.to_string(), tool_id, initial_url, *counter)
        });
    Ok(entry.to_nav_state())
}

fn validate_account_id(account_id: &str) -> Result<(), String> {
    if account_id.is_empty()
        || account_id.len() > 128
        || !account_id.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '-' || character == '_'
        })
    {
        return Err("invalid account id".to_string());
    }
    Ok(())
}

fn profile_path<R: Runtime>(app: &AppHandle<R>, account_id: &str) -> Result<PathBuf, String> {
    let root = app
        .path()
        .resolve("webview-profiles", BaseDirectory::AppLocalData)
        .map_err(|e| e.to_string())?;
    let profile = root.join(account_id);
    if profile.parent() != Some(root.as_path()) {
        return Err("invalid account profile path".to_string());
    }
    Ok(profile)
}

fn validate_bounds(x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    if ![x, y, width, height].iter().all(|value| value.is_finite())
        || x < 0.0
        || y < 0.0
        || width <= 0.0
        || height <= 0.0
    {
        return Err("invalid WebView bounds".to_string());
    }
    Ok(())
}

fn resolve_target_flow_url(target_url: Option<&str>) -> Result<url::Url, String> {
    let raw = target_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(GOOGLE_FLOW_URL);
    let parsed = url::Url::parse(raw).map_err(|_| "invalid Google Flow URL".to_string())?;
    if !is_allowed_navigation_url(&parsed) {
        return Err("unsupported Google Flow URL".to_string());
    }
    Ok(parsed)
}

/// Determines whether an already-running child WebView for `account_id` should
/// navigate to `requested_url` or be shown as-is without forcing a reload.
///
/// Key rule (TASK F-C): Returning to a running workspace or switching between
/// accounts MUST NOT force a reload when the existing session already matches
/// the requested tool/URL, or when no explicit tool URL change is requested.
fn should_navigate_existing_session(
    existing_tool_id: Option<&str>,
    existing_initial_url: Option<&str>,
    requested_tool_id: &str,
    explicit_target_url: Option<&str>,
) -> bool {
    let Some(target) = explicit_target_url.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    match (existing_tool_id, existing_initial_url) {
        (Some(prev_tool), Some(prev_url))
            if prev_tool == requested_tool_id && prev_url == target =>
        {
            false
        }
        _ => true,
    }
}

pub fn open<R: Runtime>(
    app: &AppHandle<R>,
    account_id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    target_url: Option<String>,
    tool_id: Option<String>,
) -> Result<WorkspaceSessionInfo, String> {
    let resolved_url = resolve_target_flow_url(target_url.as_deref())?;
    let normalized_tool = normalize_tool_id(tool_id.as_deref());
    let state = app.state::<WebviewManager>();
    let operation = state
        .operation
        .lock()
        .map_err(|_| "webview state unavailable")?;
    validate_account_id(&account_id)?;
    validate_bounds(x, y, width, height)?;
    let window = app
        .get_window("main")
        .ok_or_else(|| "main window not found".to_string())?;

    let requested_label = webview_label(&account_id);
    let active_account = state
        .active_account_id
        .lock()
        .map_err(|_| "webview state unavailable")?
        .clone();

    // Update active target BEFORE hiding siblings so any in-flight `on_page_load`
    // callback from the previous account cannot re-show the old WebView2.
    *state
        .active_account_id
        .lock()
        .map_err(|_| "webview state unavailable")? = Some(account_id.clone());
    *state
        .visible
        .lock()
        .map_err(|_| "webview state unavailable")? = true;

    // Defensively hide EVERY non-target live WebView2 sibling (not just the
    // single recorded active_account) WITHOUT closing or reloading it.
    let mut sibling_ids: Vec<String> = state
        .cached_sessions
        .lock()
        .map_err(|_| "webview state unavailable")?
        .keys()
        .filter(|id| id.as_str() != account_id.as_str())
        .cloned()
        .collect();
    if let Some(prev_id) = active_account.as_deref() {
        if prev_id != account_id && !sibling_ids.iter().any(|id| id == prev_id) {
            sibling_ids.push(prev_id.to_string());
        }
    }
    for other_id in sibling_ids {
        if let Some(webview) = app.get_webview(&webview_label(&other_id)) {
            let _ = webview.hide();
        }
    }

    // Reuse existing live WebView for this account (1:1 account <-> WebView2 user-data dir).
    if let Some(webview) = app.get_webview(&requested_label) {
        let existing_meta = state
            .cached_sessions
            .lock()
            .map_err(|_| "webview state unavailable")?
            .get(&account_id)
            .cloned();

        let should_nav = should_navigate_existing_session(
            existing_meta.as_ref().map(|s| s.tool_id.as_str()),
            existing_meta.as_ref().map(|s| s.initial_url.as_str()),
            &normalized_tool,
            target_url.as_deref(),
        );

        let effective_url = if should_nav {
            if let Err(err) = webview.navigate(resolved_url.clone()) {
                if let Ok(mut vis) = state.visible.lock() {
                    *vis = false;
                }
                return Err(err.to_string());
            }
            resolved_url.as_str().to_string()
        } else {
            existing_meta
                .as_ref()
                .map(|s| s.initial_url.clone())
                .unwrap_or_else(|| resolved_url.as_str().to_string())
        };

        let effective_tool = if should_nav || existing_meta.is_none() {
            normalized_tool
        } else {
            existing_meta.map(|s| s.tool_id).unwrap_or(normalized_tool)
        };

        if let Err(err) = webview
            .set_position(tauri::LogicalPosition::new(x, y))
            .and_then(|_| webview.set_size(tauri::LogicalSize::new(width, height)))
            .and_then(|_| webview.show())
        {
            if let Ok(mut vis) = state.visible.lock() {
                *vis = false;
            }
            return Err(err.to_string());
        }
        let _ = webview.set_focus();

        let nav_state = touch_session(
            &state,
            &account_id,
            effective_tool.clone(),
            effective_url.clone(),
            should_nav,
        )?;
        let _ = app.emit(NAV_STATE_EVENT, nav_state.clone());
        drop(operation);

        return Ok(WorkspaceSessionInfo {
            account_id,
            tool_id: effective_tool,
            current_url: nav_state.current_url,
            is_visible: true,
            reused: !should_nav,
            can_go_back: nav_state.can_go_back,
            can_go_forward: nav_state.can_go_forward,
            is_loading: nav_state.is_loading,
        });
    }

    // Unlimited accounts LRU safeguard: when MAX_CACHED_WEBVIEWS live WebView2 instances
    // are already in memory, evict the least-recently-used hidden background WebView
    // (while keeping its isolated login cookies safely persisted on disk).
    {
        let evict_id = {
            let cached = state
                .cached_sessions
                .lock()
                .map_err(|_| "webview state unavailable")?;
            if cached.len() >= MAX_CACHED_WEBVIEWS {
                cached
                    .values()
                    .filter(|s| active_account.as_deref() != Some(s.account_id.as_str()))
                    .min_by_key(|s| s.last_used)
                    .map(|s| s.account_id.clone())
            } else {
                None
            }
        };
        if let Some(old_id) = evict_id {
            if let Some(old_wv) = app.get_webview(&webview_label(&old_id)) {
                let _ = old_wv.close();
            }
            if let Ok(mut cached) = state.cached_sessions.lock() {
                cached.remove(&old_id);
            }
        }
    }

    let profile = profile_path(app, &account_id)?;
    let url_str = resolved_url.as_str().to_string();
    let url = WebviewUrl::External(resolved_url);
    let load_app = app.clone();
    let load_account_id = account_id.clone();
    let dl_app = app.clone();
    let dl_account_id = account_id.clone();
    let builder = WebviewBuilder::new(requested_label, url)
        .data_directory(profile)
        .initialization_script(GEMINI_SHARE_CHROME_CLEANUP_SCRIPT)
        .on_navigation(|url| {
            let allowed = is_allowed_navigation_url(url);
            if !allowed && cfg!(debug_assertions) {
                // Log scheme and host only: never the path, query, or credentials.
                eprintln!(
                    "[stockstudio-webview] blocked navigation scheme={} host={}",
                    url.scheme(),
                    url.host_str().unwrap_or("<none>")
                );
            }
            allowed
        })
        .on_download(move |_webview, event| {
            let active_tool_id = {
                let state = dl_app.state::<WebviewManager>();
                state
                    .cached_sessions
                    .lock()
                    .ok()
                    .and_then(|cached| cached.get(&dl_account_id).map(|s| s.tool_id.clone()))
                    .unwrap_or_else(|| "default".to_string())
            };
            match event {
                DownloadEvent::Requested { url, destination } => {
                    // Preserve original destination path and file name untouched.
                    let key = format!("{}{}", url.origin().ascii_serialization(), url.path());
                    crate::download_manager::handle_download_requested(
                        &dl_app,
                        &dl_account_id,
                        &active_tool_id,
                        &key,
                        destination.as_path(),
                    );
                }
                DownloadEvent::Finished { url, path, success } => {
                    let key = format!("{}{}", url.origin().ascii_serialization(), url.path());
                    crate::download_manager::handle_download_finished(
                        &dl_app,
                        &dl_account_id,
                        &active_tool_id,
                        &key,
                        path.as_deref(),
                        success,
                    );
                }
                _ => {}
            }
            true
        })
        .on_page_load(move |webview, payload| {
            let state = load_app.state::<WebviewManager>();
            let ensure_visible = {
                let active = state
                    .active_account_id
                    .lock()
                    .ok()
                    .and_then(|guard| guard.clone());
                let visible = state.visible.lock().map(|guard| *guard).unwrap_or(false);
                should_ensure_visible_on_page_load(active.as_deref(), visible, &load_account_id)
            };
            if ensure_visible {
                let _ = webview.show();
            }
            let nav_update = if let Ok(mut cached) = state.cached_sessions.lock() {
                if let Some(session) = cached.get_mut(&load_account_id) {
                    match payload.event() {
                        PageLoadEvent::Started => {
                            session.is_loading = true;
                        }
                        PageLoadEvent::Finished => {
                            session.is_loading = false;
                            session.record_url(payload.url().as_str().to_string());
                        }
                    }
                    Some(session.to_nav_state())
                } else {
                    None
                }
            } else {
                None
            };
            if let Some(nav_state) = nav_update {
                let _ = load_app.emit(NAV_STATE_EVENT, nav_state);
            }
        })
        .on_new_window(|url, _features| {
            // Allow OAuth / SSO popup windows (e.g. "Continue with Google / Microsoft / Apple"
            // on ChatGPT & Claude) within the same isolated WebView2 profile while blocking
            // unlisted external hosts.
            if is_allowed_navigation_url(&url) {
                tauri::webview::NewWindowResponse::Allow
            } else {
                tauri::webview::NewWindowResponse::Deny
            }
        });

    let child_webview = match window.add_child(
        builder,
        tauri::LogicalPosition::new(x, y),
        tauri::LogicalSize::new(width, height),
    ) {
        Ok(wv) => wv,
        Err(err) => {
            if let Ok(mut vis) = state.visible.lock() {
                *vis = false;
            }
            if let Ok(mut active) = state.active_account_id.lock() {
                *active = active_account;
            }
            return Err(err.to_string());
        }
    };
    if let Err(err) = child_webview
        .set_position(tauri::LogicalPosition::new(x, y))
        .and_then(|_| child_webview.set_size(tauri::LogicalSize::new(width, height)))
        .and_then(|_| child_webview.show())
    {
        if let Ok(mut vis) = state.visible.lock() {
            *vis = false;
        }
        return Err(err.to_string());
    }
    let _ = child_webview.set_focus();

    let nav_state = touch_session(
        &state,
        &account_id,
        normalized_tool.clone(),
        url_str.clone(),
        true,
    )?;
    drop(operation);

    Ok(WorkspaceSessionInfo {
        account_id,
        tool_id: normalized_tool,
        current_url: nav_state.current_url,
        is_visible: true,
        reused: false,
        can_go_back: nav_state.can_go_back,
        can_go_forward: nav_state.can_go_forward,
        is_loading: nav_state.is_loading,
    })
}

pub fn close<R: Runtime>(app: &AppHandle<R>, account_id: Option<String>) -> Result<(), String> {
    let state = app.state::<WebviewManager>();
    let operation = state
        .operation
        .lock()
        .map_err(|_| "webview state unavailable")?;
    let active_account = state
        .active_account_id
        .lock()
        .map_err(|_| "webview state unavailable")?
        .clone();
    if should_mark_hidden(active_account.as_deref(), account_id.as_deref()) {
        if let Some(active_id) = active_account.as_deref() {
            if let Some(webview) = app.get_webview(&webview_label(active_id)) {
                webview.hide().map_err(|e| e.to_string())?;
            }
        }
        *state
            .visible
            .lock()
            .map_err(|_| "webview state unavailable")? = false;
    }
    drop(operation);
    Ok(())
}

/// Temporarily hides or restores visibility of ONLY the currently active account's
/// WebView2 instance (e.g., while an in-app overlay dropdown is open) without ever
/// destroying, recreating, reloading, navigating, or affecting background account sessions.
pub fn set_visible<R: Runtime>(
    app: &AppHandle<R>,
    account_id: String,
    visible: bool,
) -> Result<(), String> {
    validate_account_id(&account_id)?;
    let state = app.state::<WebviewManager>();
    let _operation = state
        .operation
        .lock()
        .map_err(|_| "webview state unavailable")?;
    let active_account = state
        .active_account_id
        .lock()
        .map_err(|_| "webview state unavailable")?
        .clone();
    if active_account.as_deref() != Some(account_id.as_str()) {
        return Ok(());
    }
    if let Some(webview) = app.get_webview(&webview_label(&account_id)) {
        if visible {
            webview.show().map_err(|e| e.to_string())?;
            let _ = webview.set_focus();
        } else {
            webview.hide().map_err(|e| e.to_string())?;
        }
        *state
            .visible
            .lock()
            .map_err(|_| "webview state unavailable")? = visible;
    }
    Ok(())
}

pub fn resize<R: Runtime>(
    app: &AppHandle<R>,
    account_id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    validate_bounds(x, y, width, height)?;
    let state = app.state::<WebviewManager>();
    let _operation = state
        .operation
        .lock()
        .map_err(|_| "webview state unavailable")?;
    let active_account = state
        .active_account_id
        .lock()
        .map_err(|_| "webview state unavailable")?
        .clone();
    if active_account.as_deref() != Some(account_id.as_str()) {
        return Ok(());
    }
    if let Some(webview) = app.get_webview(&webview_label(&account_id)) {
        webview
            .set_position(tauri::LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
        webview
            .set_size(tauri::LogicalSize::new(width, height))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Lists all currently live (in-memory) Google Flow account sessions so the UI
/// can display running indicators without disturbing background WebViews.
pub fn list_sessions<R: Runtime>(app: &AppHandle<R>) -> Result<Vec<WorkspaceSessionInfo>, String> {
    let state = app.state::<WebviewManager>();
    let _operation = state
        .operation
        .lock()
        .map_err(|_| "webview state unavailable")?;
    let active_account = state
        .active_account_id
        .lock()
        .map_err(|_| "webview state unavailable")?
        .clone();
    let visible = *state
        .visible
        .lock()
        .map_err(|_| "webview state unavailable")?;
    let cached = state
        .cached_sessions
        .lock()
        .map_err(|_| "webview state unavailable")?;

    let mut sessions: Vec<WorkspaceSessionInfo> = cached
        .values()
        .map(|entry| WorkspaceSessionInfo {
            account_id: entry.account_id.clone(),
            tool_id: entry.tool_id.clone(),
            current_url: entry.current_url(),
            is_visible: visible && active_account.as_deref() == Some(entry.account_id.as_str()),
            reused: true,
            can_go_back: entry.can_go_back(),
            can_go_forward: entry.can_go_forward(),
            is_loading: entry.is_loading,
        })
        .collect();
    sessions.sort_by(|a, b| a.account_id.cmp(&b.account_id));
    Ok(sessions)
}

/// Navigates the currently active account's WebView back, forward, or reloads it
/// in-place without ever recreating, clearing, or interrupting other accounts' sessions.
pub fn navigate_action<R: Runtime>(
    app: &AppHandle<R>,
    account_id: String,
    action: String,
) -> Result<NavigationState, String> {
    validate_account_id(&account_id)?;
    let state = app.state::<WebviewManager>();
    let _operation = state
        .operation
        .lock()
        .map_err(|_| "webview state unavailable")?;
    let active_account = state
        .active_account_id
        .lock()
        .map_err(|_| "webview state unavailable")?
        .clone();
    if active_account.as_deref() != Some(account_id.as_str()) {
        return Err("target account session is not currently active".to_string());
    }
    let webview = app
        .get_webview(&webview_label(&account_id))
        .ok_or_else(|| "active WebView session not found".to_string())?;

    let nav_state = {
        let mut cached = state
            .cached_sessions
            .lock()
            .map_err(|_| "webview state unavailable")?;
        let session = cached
            .get_mut(&account_id)
            .ok_or_else(|| "session metadata unavailable".to_string())?;

        match action.as_str() {
            "back" => {
                if !session.can_go_back() {
                    return Err("cannot navigate back".to_string());
                }
                session.is_loading = true;
                webview
                    .eval("window.history.back()")
                    .map_err(|e| e.to_string())?;
            }
            "forward" => {
                if !session.can_go_forward() {
                    return Err("cannot navigate forward".to_string());
                }
                session.is_loading = true;
                webview
                    .eval("window.history.forward()")
                    .map_err(|e| e.to_string())?;
            }
            "reload" => {
                session.is_loading = true;
                webview.reload().map_err(|e| e.to_string())?;
            }
            _ => return Err("unsupported navigation action".to_string()),
        }
        session.to_nav_state()
    };

    let _ = webview.set_focus();
    let _ = app.emit(NAV_STATE_EVENT, nav_state.clone());
    Ok(nav_state)
}

/// Explicitly terminates and clears ONLY the specified account's WebView session
/// and isolated user-data profile directory (used for account logout or removal).
/// Never affects any other account's running session.
pub fn remove<R: Runtime>(app: &AppHandle<R>, account_id: String) -> Result<bool, String> {
    validate_account_id(&account_id)?;
    let state = app.state::<WebviewManager>();
    let _operation = state
        .operation
        .lock()
        .map_err(|_| "webview state unavailable")?;
    let label = webview_label(&account_id);

    if let Some(webview) = app.get_webview(&label) {
        webview.close().map_err(|e| e.to_string())?;
    }
    {
        let mut cached = state
            .cached_sessions
            .lock()
            .map_err(|_| "webview state unavailable")?;
        cached.remove(&account_id);
    }
    {
        let mut active = state
            .active_account_id
            .lock()
            .map_err(|_| "webview state unavailable")?;
        if active.as_deref() == Some(account_id.as_str()) {
            *active = None;
            *state
                .visible
                .lock()
                .map_err(|_| "webview state unavailable")? = false;
        }
    }

    let profile = profile_path(app, &account_id)?;
    if !profile.exists() {
        return Ok(true);
    }
    match std::fs::remove_dir_all(&profile) {
        Ok(()) => Ok(true),
        Err(error) => {
            eprintln!(
                "[stockstudio-webview] profile cleanup pending account={account_id}: {error}"
            );
            Ok(false)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        is_allowed_navigation_url, normalize_tool_id, resolve_target_flow_url, should_mark_hidden,
        should_navigate_existing_session, validate_account_id,
    };

    fn allowed(raw: &str) -> bool {
        url::Url::parse(raw)
            .map(|u| is_allowed_navigation_url(&u))
            .unwrap_or(false)
    }

    #[test]
    fn accepts_primary_flow_and_google_signin_hosts() {
        assert!(allowed("https://flow.google"));
        assert!(allowed("https://flow.google/fx/tools/flow"));
        assert!(allowed(
            "https://flow.google.com/shared/tool/91cce113-c49e-4021-81f3-0e2f3d2035c0"
        ));
        assert!(allowed("https://labs.google"));
        assert!(allowed("https://labs.google/fx"));
        assert!(allowed("https://accounts.google.com/ServiceLogin"));
        assert!(allowed("https://accounts.youtube.com/accounts/SetSID"));
    }

    #[test]
    fn accepts_dot_bounded_subdomains_of_allowed_hosts() {
        assert!(allowed("https://www.flow.google"));
        assert!(allowed("https://a.b.labs.google/path"));
        assert!(allowed("https://FLOW.GOOGLE/"));
    }

    #[test]
    fn rejects_domain_spoofing() {
        assert!(!allowed("https://flow.google.evil.com"));
        assert!(!allowed("https://notflow.google"));
        assert!(!allowed("https://evil-googleusercontent.com"));
        assert!(!allowed("https://evil-labs.google"));
        assert!(!allowed("https://accounts.google.com.evil.com"));
        assert!(!allowed("https://flow.google@evil.com"));
        assert!(!allowed("https://evil.com/flow.google"));
        assert!(!allowed("https://evil.com/?u=https://flow.google"));
    }

    #[test]
    fn rejects_unlisted_hosts() {
        assert!(!allowed("https://example.com"));
        assert!(!allowed("https://evil-google.com"));
        assert!(!allowed("https://phishing.gemini.evil.com"));
    }

    #[test]
    fn accepts_google_onboarding_and_redirect_hosts() {
        assert!(allowed("https://www.google.com/"));
        assert!(allowed("https://consent.google.com/m"));
        assert!(allowed("https://gds.google.com/web/homeaddress"));
        assert!(allowed("https://myaccount.google.com/"));
    }

    #[test]
    fn tracks_navigation_history_back_and_forward_state() {
        let mut session = super::CachedSession::new(
            "acc-1".to_string(),
            "background".to_string(),
            "https://flow.google.com/shared/tool/91cce113-c49e-4021-81f3-0e2f3d2035c0".to_string(),
            1,
        );
        assert!(!session.can_go_back());
        assert!(!session.can_go_forward());

        session.record_url("https://accounts.google.com/ServiceLogin".to_string());
        assert!(session.can_go_back());
        assert!(!session.can_go_forward());

        // Simulating Back navigation
        session.record_url(
            "https://flow.google.com/shared/tool/91cce113-c49e-4021-81f3-0e2f3d2035c0".to_string(),
        );
        assert!(!session.can_go_back());
        assert!(session.can_go_forward());

        // Simulating Forward navigation
        session.record_url("https://accounts.google.com/ServiceLogin".to_string());
        assert!(session.can_go_back());
        assert!(!session.can_go_forward());
    }

    #[test]
    fn rejects_http_and_non_https_schemes() {
        assert!(!allowed("http://flow.google"));
        assert!(!allowed("ftp://flow.google"));
        assert!(!allowed("file:///C:/Windows/win.ini"));
        assert!(!allowed("javascript:alert(1)"));
        assert!(!allowed("about:blank"));
        assert!(!allowed("data:text/html,hi"));
        assert!(!allowed("blob:https://flow.google/abc"));
    }

    #[test]
    fn rejects_credentials_ip_hosts_and_malformed_urls() {
        assert!(!allowed("https://user:pass@flow.google"));
        assert!(!allowed("https://user@flow.google"));
        assert!(!allowed("https://127.0.0.1"));
        assert!(!allowed("https://[::1]/"));
        assert!(!allowed("https://"));
        assert!(!allowed(""));
        assert!(!allowed("not a url"));
        assert!(!allowed("https://.flow.google"));
    }

    #[test]
    fn close_only_hides_when_requested_id_is_active() {
        assert!(should_mark_hidden(Some("a"), Some("a")));
        assert!(should_mark_hidden(Some("a"), None));
        assert!(!should_mark_hidden(Some("a"), Some("b")));
        assert!(!should_mark_hidden(None, Some("a")));
        assert!(!should_mark_hidden(None, None));
    }

    #[test]
    fn ensures_visibility_on_page_load_only_for_active_visible_account() {
        assert!(super::should_ensure_visible_on_page_load(
            Some("acc-a"),
            true,
            "acc-a"
        ));
        assert!(!super::should_ensure_visible_on_page_load(
            Some("acc-a"),
            false,
            "acc-a"
        ));
        assert!(!super::should_ensure_visible_on_page_load(
            Some("acc-b"),
            true,
            "acc-a"
        ));
        assert!(!super::should_ensure_visible_on_page_load(
            None, true, "acc-a"
        ));
    }

    #[test]
    fn preserves_running_session_without_reloading_same_tool() {
        let bg_url = "https://flow.google.com/shared/tool/91cce113-c49e-4021-81f3-0e2f3d2035c0";
        let mascot_url = "https://flow.google.com/shared/tool/26646271-d332-4385-b06d-a6f2758e9c54";

        // Returning to same account + same tool -> do NOT reload
        assert!(!should_navigate_existing_session(
            Some("background"),
            Some(bg_url),
            "background",
            Some(bg_url),
        ));
        // Opening account workspace with no explicit target_url -> do NOT reload
        assert!(!should_navigate_existing_session(
            Some("background"),
            Some(bg_url),
            "default",
            None,
        ));
        // Switching same account to a different tool URL -> DO navigate
        assert!(should_navigate_existing_session(
            Some("background"),
            Some(bg_url),
            "mascot",
            Some(mascot_url),
        ));
    }

    #[test]
    fn validates_account_ids_and_tool_ids() {
        assert!(validate_account_id("abc-123_X").is_ok());
        assert!(validate_account_id("").is_err());
        assert!(validate_account_id("../evil").is_err());
        assert!(validate_account_id("a/b").is_err());
        assert!(validate_account_id(&"a".repeat(129)).is_err());

        assert_eq!(normalize_tool_id(Some("Background")), "background");
        assert_eq!(normalize_tool_id(Some("aio-metadata")), "aio-metadata");
        assert_eq!(normalize_tool_id(Some("../bad")), "default");
        assert_eq!(normalize_tool_id(None), "default");
        assert!(resolve_target_flow_url(Some("https://example.com")).is_err());
        assert!(resolve_target_flow_url(Some("https://share.gemini.google/CwUs3ZQJlnrk")).is_ok());
    }

    #[test]
    fn allows_aio_metadata_gemini_share_and_app_hosts() {
        let share_url = url::Url::parse("https://share.gemini.google/CwUs3ZQJlnrk").unwrap();
        let gemini_url = url::Url::parse("https://gemini.google.com/app/test").unwrap();
        let http_share = url::Url::parse("http://share.gemini.google/CwUs3ZQJlnrk").unwrap();
        let evil_url = url::Url::parse("https://share.gemini.google.evil.com/phish").unwrap();

        assert!(is_allowed_navigation_url(&share_url));
        assert!(is_allowed_navigation_url(&gemini_url));
        assert!(!is_allowed_navigation_url(&http_share));
        assert!(!is_allowed_navigation_url(&evil_url));
    }

    #[test]
    fn allows_chatgpt_claude_and_sso_provider_hosts() {
        assert!(allowed("https://chatgpt.com/"));
        assert!(allowed("https://auth.openai.com/authorize"));
        assert!(allowed("https://claude.ai/new"));
        assert!(allowed(
            "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"
        ));
        assert!(allowed("https://appleid.apple.com/auth/authorize"));
        assert!(!allowed("https://chatgpt.com.evil.test/"));
        assert!(!allowed("https://claude.ai.evil.test/"));
    }

    #[test]
    fn gemini_share_chrome_cleanup_script_is_scoped_and_safe() {
        let script = super::GEMINI_SHARE_CHROME_CLEANUP_SCRIPT;
        assert!(script.contains("window !== window.top"));
        assert!(script.contains("share.gemini.google"));
        assert!(script.contains("gemini.google.com"));
        assert!(script.contains("googletagmanager.com"));
        assert!(script.contains("data-stockstudio-canvas-frame"));
    }

    #[test]
    fn touch_session_updates_loading_and_url_only_when_navigated() {
        let state = super::WebviewManager::default();
        let url_a = "https://flow.google.com/shared/tool/0494668f-51da-4477-a91d-ab458c7848a7";
        let url_b = "https://flow.google.com/shared/tool/9dd1fc22-e199-496b-ae51-bd6332a27ec1";

        let initial = super::touch_session(
            &state,
            "acc-1",
            "photostock-pro".to_string(),
            url_a.to_string(),
            true,
        )
        .unwrap();
        assert_eq!(initial.current_url, url_a);
        assert!(initial.is_loading);

        // Simulate page finish
        if let Ok(mut cached) = state.cached_sessions.lock() {
            cached.get_mut("acc-1").unwrap().is_loading = false;
        }

        // Resuming the same live account without navigation keeps is_loading=false
        let reused = super::touch_session(
            &state,
            "acc-1",
            "photostock-pro".to_string(),
            url_a.to_string(),
            false,
        )
        .unwrap();
        assert_eq!(reused.current_url, url_a);
        assert!(!reused.is_loading);

        // Switching the live account to a different tool URL sets is_loading=true & records URL
        let switched = super::touch_session(
            &state,
            "acc-1",
            "groundstock-pro".to_string(),
            url_b.to_string(),
            true,
        )
        .unwrap();
        assert_eq!(switched.current_url, url_b);
        assert!(switched.is_loading);
        assert!(switched.can_go_back);
    }
}
