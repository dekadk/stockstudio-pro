# TASK VEC-A: Technical Spike — Hybrid Runtime & Platform Feasibility

**Project:** StockStudio Pro (v0.3.0+)  
**Platform:** Windows 10/11 (Tauri `2.11.5`, WebView2, Rust, React 18)  
**Purpose:** Evaluate all 10 technical spike areas, document concrete platform constraints, and separate verified capabilities from assumptions.

---

## 1. Tauri 2 Background Task Architecture
- **Verified Capability:** Tauri 2 exposes `tauri::async_runtime` (backed by Tokio) which runs independently of the main UI thread and independently of which React route/view is mounted.
- **Design Pattern:** Store `VectorizerEngine` in `tauri::Builder::manage(...)` using `Arc<Mutex<EngineState>>` + a `tokio::sync::watch` / `tokio_util`-free atomic/notify cancellation signal (zero extra crates needed — `tokio::sync::Notify` + `std::sync::atomic::AtomicBool` or `tokio::sync::watch` are already available via `tauri::async_runtime` / `std`).
- **Workspace Persistence:** Because the task lives in Rust managed state, switching from Vectorizer Studio to Background Studio, Mascot Studio, Pattern Studio, or Dashboard has **zero effect** on active jobs.

## 2. Rust Async Job Management & Cancellation
- **Verified Capability:** `reqwest 0.12` (`rustls-tls`) is already in `src-tauri/Cargo.toml`. Enabling the `multipart` feature on `reqwest` allows streaming/uploading local bitmap files directly to Mode A Official API endpoints.
- **Cancellation Strategy:**
  - Use a per-run `Arc<AtomicBool>` + `tokio::sync::Notify` (or `tokio::sync::watch::channel<RunSignal>`).
  - Inter-job configurable delay uses `tokio::select! { _ = sleep(delay) => {}, _ = cancel_notify.notified() => break }` for immediate Pause/Stop responsiveness.
  - In-flight HTTP requests are wrapped in `tokio::select!` so clicking **Stop** aborts the future cleanly without waiting for an HTTP timeout.

## 3. Tauri Event Communication Between Engine & React
- **Verified Capability:** `app.emit_to("main", event_name, payload)` is already proven in StockStudio Pro (`stockstudio-webview-nav-state`, `stockstudio-downloads-updated`).
- **Throttling Rule:** Emit state/job updates on transitions (Queued -> Preparing -> Uploading -> Processing -> Completed/Failed) rather than tight loops; keep log buffer bounded (`MAX_LOGS = 500`) to prevent React memory growth during large batches.

## 4. WebView2 Hidden/Visible Lifecycle (Tauri 2 Evaluation)
- **Verified Findings from `webview_manager.rs` (FIX 1–FIX 8):**
  - Child WebViews (`window.add_child(...)`) share the `"main"` window HWND and have strict Win32 HWND airspace rules (native WebView2 always paints over main DOM) and require careful StrictMode/visibility synchronization.
  - Standalone `WebviewWindow` instances (`WebviewWindowBuilder::new(...)`) run cleanly in their own window without affecting `"main"`'s child WebViews (`google-flow-{account_id}`), provided they are created from `async fn` commands (never inside `run_on_main_thread` on Windows!).
  - **Limitation of Hidden WebView2:** A hidden (`visible(false)`) WebView2 still spawns Chromium renderer/GPU processes (~150–300 MB RAM), may throttle timers/rendering under Windows occlusion heuristics, and **cannot** be used to scrape or automate undocumented website internals without violating provider Terms of Service.
  - **Recommendation:** Do **NOT** use a hidden WebView2 for background processing. Use pure Rust HTTP (`reqwest`) for **Hidden Mode (Mode A Official API)**, and reserve an isolated standalone `WebviewWindow` (`vectorizer-browser`, separate `vectorizer-profile/` directory) strictly for **on-demand Visible Debug / Mode B Manual-Assisted Mode**.

## 5. Separate Browser Process Feasibility (Playwright / Chromium / Edge CDP)
| Criterion | Pure Rust Engine + Optional Tauri `WebviewWindow` (Recommended) | Bundled Headless Chromium / Playwright / Puppeteer |
| :--- | :--- | :--- |
| Installer Size Impact | **0 MB** (uses OS WebView2 already required by Tauri) | **+150–300 MB** bundled browser + Node/driver runtime |
| Memory Footprint (Hidden Mode) | **< 20 MB** (Rust async + `reqwest`) | **200–500 MB** per browser context |
| Antivirus / Defender Friction | Minimal (single signed Rust binary) | High (spawning external browser/CDP debuggers triggers heuristics) |
| Terms of Service Compliance | High (Mode A Official API; Mode B user-driven) | High risk if used for automated web scraping |
| Maintenance & Breakage | Low (stable OpenAPI v1 contract) | High (breaks whenever website DOM/auth/CAPTCHA changes) |

**Decision:** Reject bundled external browser automation processes. Adopt **Rust Background Engine + Optional Isolated Tauri `WebviewWindow`**.

## 6. Persistent Job State & Crash Recovery
- **Verified Pattern:** Matches existing `account_store.rs` and `download_manager.rs` (`BaseDirectory::AppLocalData`).
- **File:** `%LOCALAPPDATA%\com.stockstudiopro.desktop\vectorizer-jobs.json` (metadata only — never stores image binaries, SVG contents, or API credentials).
- **Atomic Persistence:** Write to `vectorizer-jobs.json.tmp` and `fs::rename` to `vectorizer-jobs.json`.
- **Crash Recovery:** On startup load, any job persisted in `Preparing`, `Uploading`, `Processing`, or `Saving` is transitioned to `Failed` (or `Queued` with recovery note `"Interrupted by previous app exit — ready to retry"`) and any orphaned `.tmp` output files are cleaned up.

## 7. Windows Folder Selection & File Watching
- **Current Gap (Verified in `Cargo.toml` & `package.json`):** Neither `tauri-plugin-dialog` nor a filesystem watcher crate (`notify`) is currently installed.
- **Minimal Required Additions (Deferred to VEC-B / VEC-D / VEC-E):**
  - `tauri-plugin-dialog = "2"` (and `@tauri-apps/plugin-dialog`) for native Windows file & folder picker dialogs (needed in VEC-D).
  - For Mode B Manual-Assisted watching (VEC-E): either lightweight `notify = "6"` (Win32 `ReadDirectoryChangesW`) or Tauri's `on_download` hook on `vectorizer-browser` (already proven in `download_manager.rs` — requires **zero** extra crates if downloads originate inside `vectorizer-browser`!).

## 8. SVG Validation & Safe Preview Rendering
- **Security Threat:** Untrusted SVGs can embed `<script>`, inline event handlers (`onload`, `onerror`), `<foreignObject>`, or external entity/resource references.
- **Validation (Rust):** Verify UTF-8 text, root `<svg ...>` element presence, reject `<!DOCTYPE` / `<!ENTITY` (XXE defense), reject `<script` / `javascript:` / `on[a-z]+=` attributes before marking a file valid, and extract safe stats (`viewBox`, `width`, `height`, `<path>` count, byte size).
- **Safe Preview Rendering (React):** Render preview via `<img src="data:image/svg+xml;base64,..." />` (already permitted by `tauri.conf.json` CSP `img-src 'self' data:`). Browsers strictly disable script execution and external subresource loads inside `<img>`-rendered SVGs — zero CSP weakening required!

## 9. Concurrent Processing & Resource Limits
- **Limits:**
  - Max input file size check before queuing/uploading (e.g., 30 MB default guard, matching typical vectorization API limits).
  - Supported input extensions strictly validated: `.png`, `.jpg`, `.jpeg`, `.webp` (plus magic-byte header verification in Rust).
  - Default `concurrency = 1` (sequential queue with configurable delay) to avoid API `429` throttling and memory spikes; bounded queue history (e.g., 200 items).

## 10. Safe Shutdown Behavior
- **Mechanism:** Hook `tauri::RunEvent::ExitRequested` / main window `WindowEvent::CloseRequested`:
  - Signal engine cancellation token.
  - Abort pending delay timers / in-flight uploads cleanly.
  - Flush `vectorizer-jobs.json` synchronously before exit.
  - Close `vectorizer-browser` if open without touching Google Flow WebView profiles.

---

## Verified Capabilities vs. Assumptions Matrix

| Item | Status | Notes |
| :--- | :--- | :--- |
| Rust async background execution via `tauri::async_runtime` | **Verified** | Already used across `lib.rs`, `license_store.rs`, `download_manager.rs` |
| Windows Credential Manager storage via `keyring` v3 | **Verified** | Already used in `license_store.rs` (`StockStudioPro` service) |
| Safe Explorer reveal via `tauri_plugin_opener::reveal_item_in_dir` | **Verified** | Already used in `download_manager.rs` |
| `img-src 'self' data:` CSP for safe `<img data:image/svg+xml>` preview | **Verified** | Present in `src-tauri/tauri.conf.json` line 7 |
| Isolated standalone `WebviewWindow` (`async fn` creation) | **Verified** | Proven in `lib.rs` (`account-switcher-popover`, `download-toast-popover`) |
| `reqwest` multipart upload feature | **Requires VEC-C config** | `reqwest 0.12` is present, needs `"multipart"` feature added in `Cargo.toml` |
| Native Windows file/folder dialog (`tauri-plugin-dialog`) | **Requires VEC-D addition** | Not yet in `Cargo.toml` / `package.json` |
| Provider API rate limits & exact max file size for user's tier | **Unverified / Assumed** | Must be confirmed against live `https://vectorizer.ai/api/openapi.json` and user's API account tier before VEC-C |
