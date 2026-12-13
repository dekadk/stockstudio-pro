# TASK VEC-A: Vectorizer Studio Architecture & Implementation Roadmap

**Project:** StockStudio Pro (v0.3.0+)  
**Target Platform:** Windows Desktop  
**Stack:** Tauri 2 + React 18 + TypeScript + Rust  
**Status:** Architecture & Design Specification (No application code modified in VEC-A)

---

## 1. Executive Recommendation: Hybrid Runtime

StockStudio Pro's **Vectorizer Studio** should be built on a **three-layer Hybrid Runtime** where **Rust owns all orchestration, persistence, and processing**, and **no hidden browser is required for normal background processing**:

| Layer | Responsibility | Key Technology |
| :--- | :--- | :--- |
| **A. Native GUI** | Workspace UI, file/folder intake, batch queue, controls (Start/Pause/Resume/Stop/Retry), live activity logs, safe SVG preview & stats, export folder actions, runtime mode badge | React 18 + TypeScript + `DESIGN.md` tokens |
| **B. Background Engine** | Persistent job queue, file validation, scheduling with configurable delay, Mode A Official API HTTP execution, Mode B Manual-Assisted local file matching, retry/backoff, crash recovery, safe shutdown | Rust (`tokio` async tasks on `tauri::async_runtime`, `reqwest`, `keyring`, `serde_json`) |
| **C. Browser Runtime** | **Hidden Mode (Default):** Zero browser process spawned; Rust executes Mode A Official API directly in the background.<br>**Visible Debug / Manual Mode (On Demand):** Isolated Tauri WebView2 (`vectorizer-browser`, separate profile `vectorizer-profile/`) opened only when the user explicitly toggles Visible Mode for official-site inspection or Mode B manual-assisted workflow. | Isolated Tauri `WebviewWindow` (zero impact on Google Flow `webview_manager.rs`) |

**Why this recommendation:**
- **Zero hidden WebView2 overhead or fragility** during normal background processing (no background Chromium memory bloat, no fragile DOM scraping, no WebView2 focus/HWND interference with Google Flow).
- **100% isolation** from `webview_manager.rs` so Google Flow multi-account sessions (`google-flow-{account_id}`) are never hidden, resized, or interrupted.
- **Full compliance** with provider Terms of Service: Hidden Mode uses only documented API endpoints with user-supplied credentials; Visible Debug Mode is user-controlled.

---

## 2. Component Responsibilities

```mermaid
flowchart LR
  UI["React GUI: VectorizerStudio\n(Queue, Controls, Logs, SVG Preview)"]
  CMD["Tauri Commands\n(src-tauri/src/vectorizer/commands.rs)"]
  ENG["Rust VectorizerEngine\n(Queue, Scheduler, State Machine, Persistence)"]
  API["Mode A: Official API Client\n(reqwest HTTPS + Basic Auth)"]
  MAN["Mode B: Manual-Assisted Watcher\n(Local Output/Downloads Matching)"]
  WV["Optional Visible Browser\n(Isolated WebviewWindow: vectorizer-browser)"]
  CRED["Windows Credential Manager\n(keyring: StockStudioPro)"]
  FS["Local Storage\n(vectorizer-jobs.json + Output Dir)"]

  UI -->|invoke| CMD
  CMD --> ENG
  ENG -->|Tauri Events| UI
  ENG --> API
  ENG --> MAN
  ENG <--> FS
  API --> CRED
  UI -->|Toggle Visible Debug Mode| WV
  MAN -.->|User-directed downloads| WV
```

### A. Native GUI (`src/components/VectorizerStudio.tsx` — planned)
- **Workspace Entry:** Dedicated sidebar item (`Vectorizer Studio`) and Dashboard launcher card following `DESIGN.md` (`#111316` canvas, `#1E2024` cards, `#FE9300` primary CTA with `#111316` dark ink, `#00D395` success, `#FACC15` warning, `#EF4444` danger).
- **Intake Controls:** Add single/multiple files (`PNG`, `JPG`, `JPEG`, `WebP`), Add folder (recursive option), drag-and-drop onto queue dropzone, clear completed/failed.
- **Queue & Controls:** Per-file row (thumbnail/ext badge, filename, dimensions/size, status badge, progress bar, error detail, Retry/Remove/Show in Folder), global Start / Pause / Resume / Stop / Retry Failed controls, configurable inter-job delay (ms/seconds), output directory picker, runtime mode indicator (`Hidden API Mode` vs. `Manual-Assisted Mode` + `Visible Debug Browser` toggle).
- **Inspection & Output:** Live scrollable activity log panel, sanitized SVG preview pane with basic metadata (file size, `viewBox` dimensions, `<path>` count when present in valid SVG), and **Show in Folder** via existing `tauri_plugin_opener::reveal_item_in_dir`.

### B. Background Engine (`src-tauri/src/vectorizer/` — planned)
- Runs on `tauri::async_runtime` independent of which React view is mounted; navigating to Dashboard, Background Studio, Mascot Studio, or Pattern Studio **never** pauses or stops active vectorization jobs.
- Enforces strict concurrency cap (`max_concurrent_jobs = 1` default for predictable rate-limit compliance, configurable up to `2` in Mode A if permitted by provider limits).
- Enforces configurable inter-job delay (`delay_ms`, e.g., `0`–`10000` ms) using cancellable `tokio::select!` sleeps so Pause/Stop responds instantaneously.
- Persists queue metadata to `%LOCALAPPDATA%\com.stockstudiopro.desktop\vectorizer-jobs.json` via atomic write-then-rename.

### C. Browser Runtime (Optional Visible Debug / Manual Window)
- **Default (`Hidden Mode`):** No browser window is created or allocated.
- **On Demand (`Visible Debug Mode`):** Creates or reveals a standalone Tauri `WebviewWindow` (`label = "vectorizer-browser"`) with:
  - Isolated `data_directory`: `%LOCALAPPDATA%\com.stockstudiopro.desktop\vectorizer-profile\` (completely separate from `webview-profiles/{account_id}`).
  - Strict HTTPS-only `on_navigation` allowlist restricted to the official provider domain (e.g., `vectorizer.ai` + documented auth hosts).
  - `on_new_window::Deny`.
  - No injected scraping scripts, no DOM automation, no memory extraction.
  - Closing the window hides or closes ONLY `vectorizer-browser` without stopping the Rust `VectorizerEngine` or touching Google Flow WebViews.

---

## 3. Job State Machine

```mermaid
stateDiagram-v2
  [*] --> Queued: File validated & added
  Queued --> Preparing: Scheduler picks next job
  Preparing --> Uploading: Mode A (API request)
  Preparing --> AwaitingManual: Mode B (User-directed)
  Uploading --> Processing: Request accepted
  Processing --> Saving: Valid SVG received
  AwaitingManual --> Saving: Matched output file detected
  Saving --> Completed: Written & SVG validated
  Preparing --> Failed: Missing/invalid source file
  Uploading --> Failed: Auth / 4xx / 5xx / timeout
  Processing --> Failed: API error / invalid SVG
  Saving --> Failed: Disk write error
  Queued --> Cancelled: User Stop / Remove
  Preparing --> Cancelled: User Stop
  Uploading --> Cancelled: User Stop
  Processing --> Cancelled: User Stop
  AwaitingManual --> Cancelled: User Stop
  Failed --> Queued: User Retry
  Cancelled --> Queued: User Retry
```

### Engine-Level Run State
- `Idle` — No active batch running.
- `Running` — Scheduler actively processing `Queued` items.
- `Paused` — In-flight item finishes cleanly (or waits); scheduler does not start next item until `Resume`.
- `Stopping` — Cancellation token triggered; in-flight HTTP request aborted cleanly, partial temp files deleted, remaining `Queued` items left `Queued` or marked `Cancelled` per user action.

---

## 4. Tauri Commands & Event Schemas

### Commands (Frontend -> Rust)
- `vectorizer_get_state() -> VectorizerSnapshot`
- `vectorizer_add_files(paths: Vec<String>) -> VectorizerSnapshot`
- `vectorizer_add_folder(folder_path: String, recursive: bool) -> VectorizerSnapshot`
- `vectorizer_remove_job(job_id: String) -> VectorizerSnapshot`
- `vectorizer_clear_finished() -> VectorizerSnapshot`
- `vectorizer_update_settings(settings: VectorizerSettings) -> VectorizerSettings`
- `vectorizer_start() -> VectorizerSnapshot`
- `vectorizer_pause() -> VectorizerSnapshot`
- `vectorizer_resume() -> VectorizerSnapshot`
- `vectorizer_stop() -> VectorizerSnapshot`
- `vectorizer_retry_job(job_id: String) -> VectorizerSnapshot`
- `vectorizer_retry_failed() -> VectorizerSnapshot`
- `vectorizer_set_api_credentials(api_id: String, api_secret: String) -> ApiCredentialStatus`
- `vectorizer_clear_api_credentials() -> ApiCredentialStatus`
- `vectorizer_test_api_credentials() -> ApiAccountStatus`
- `vectorizer_toggle_debug_browser(visible: bool) -> bool`
- `vectorizer_get_svg_preview(job_id: String) -> SvgPreviewPayload`
- `vectorizer_reveal_output(job_id: String) -> ()`

### Events (Rust -> Frontend)
| Event Name | Payload Schema | Trigger |
| :--- | :--- | :--- |
| `stockstudio-vectorizer-state` | `{ engine_status, mode, debug_browser_open, stats: { total, queued, active, completed, failed }, settings }` | Engine state or settings change |
| `stockstudio-vectorizer-job` | `VectorizerJobRecord` (`id`, `source_path`, `source_name`, `source_bytes`, `output_path`, `status`, `progress_percent`, `attempts`, `started_at`, `completed_at`, `error_code`, `error_message`, `svg_stats`) | Any individual job transition |
| `stockstudio-vectorizer-log` | `{ id, timestamp, level: "info" \| "warn" \| "error", job_id?, message }` | Structured activity log entry (bounded ring buffer, max 500 entries) |

---

## 5. Integration Boundaries, Credentials & Output Strategy

### Mode A: Official API (Primary Hidden Background Mode)
- Uses documented HTTPS endpoint `POST https://vectorizer.ai/api/v1/vectorize` with user-supplied HTTP Basic Auth (`API_ID:API_SECRET`) and `GET https://vectorizer.ai/api/v1/account` for credit/status checks.
- **Credential Storage:** Stored exclusively in Windows Credential Manager via existing `keyring` v3 (`service = "StockStudioPro"`, accounts `"vectorizer-api-id"` and `"vectorizer-api-secret"`). Never written to `vectorizer-jobs.json`, `localStorage`, or logs.
- **Rate Limits & Retries:** Respects HTTP `429 Retry-After` and `5xx` transient errors with bounded exponential backoff; never retries `401`/`402`/`403` (auth/credit exhaustion pauses batch with a clear user action message).

### Mode B: Manual-Assisted Mode (Fallback When User Has Web-Only Access)
- User opens the official website in the optional Visible Debug/Manual browser (or external browser) and downloads SVGs manually.
- StockStudio Pro manages the local input queue, watches the designated staging/Downloads folder (using explicit user-configured directory), matches newly saved `.svg` files to queued source filenames, validates the SVG, moves/organizes or records them in the dedicated output folder, and updates queue status & preview.
- Zero automated clicks, zero DOM scripting, zero undocumented endpoint calls.

### File Naming & Output Directory Strategy
- Dedicated user-selectable output directory (default: `<Documents>\StockStudio Pro\Vectorized\` or `<SourceFolder>\vectorized\`, configurable).
- Source-based output naming: `<source_stem>.svg` (collision policy: `<source_stem>_1.svg`, `_2.svg`, or overwrite when explicitly enabled).
- Atomic writes: write to `<target>.tmp` -> validate SVG XML structure -> rename to `<target>.svg` so corrupt/partial files never appear as completed outputs.

---

## 6. Security Considerations
- **SVG Sanitization for Preview:** SVGs can contain `<script>`, `onload`/`onclick` event handlers, `<foreignObject>`, or external `<image href="http://...">`. Before rendering any SVG preview in React, Rust parses and strips disallowed elements/attributes (or renders via `<img src="data:image/svg+xml;base64,...">` which browsers execute in a script-disabled, isolated image context — recommended!).
- **Path Validation:** All file paths are validated against canonicalized `PathBuf`s; `Reveal in Folder` uses `tauri_plugin_opener::reveal_item_in_dir` (never `cmd /C start`).
- **CSP & Capabilities:** Existing production CSP (`default-src 'self'`), license store, Cloudflare config, and Google Flow `webview_manager.rs` remain completely untouched.

---

## 7. Proposed Implementation Roadmap (VEC-B to VEC-F)

| Phase | Scope | Key Deliverables | Gate / Exit Criteria |
| :--- | :--- | :--- | :--- |
| **VEC-B** | Core Rust Engine & Persistence | `src-tauri/src/vectorizer/` state machine, job queue, file validation (PNG/JPG/JPEG/WebP), configurable delay, atomic `vectorizer-jobs.json` persistence, crash recovery, unit tests | All state transitions, cancellation, and recovery pass `cargo test` with mock processor |
| **VEC-C** | Mode A Official API Integration | `reqwest` multipart upload client for `POST /api/v1/vectorize` & `GET /api/v1/account`, Windows Credential Manager (`keyring`) storage, error/rate-limit handling, atomic SVG output writer | End-to-end integration tests with mock HTTPS server; zero secrets in logs/disk |
| **VEC-D** | Native GUI Workspace & Safe Preview | `VectorizerStudio.tsx` (`DESIGN.md` compliant), file/folder picker (`tauri-plugin-dialog`), queue table, Start/Pause/Resume/Stop/Retry, live logs, safe `<img data:image/svg+xml>` preview + SVG stats, Show in Folder | Full TypeScript check, production build, and desktop GUI workflow verified while switching to Google Flow workspaces |
| **VEC-E** | Optional Visible Debug Browser & Mode B Manual-Assisted | Isolated `vectorizer-browser` window (`vectorizer-profile/`), strict HTTPS allowlist, toggle button in GUI, Mode B local folder watcher & filename matcher | Verified zero interference with Google Flow multi-account sessions and downloads |
| **VEC-F** | Hardening, Stress Testing & Documentation | Large batch stress test (50–100 files), app-restart recovery test, graceful shutdown verification, user guide & release checklist | Zero regressions across License, Google Flow, Downloads, and Vectorizer suites |

---

## 8. VEC-D Architecture Update (Extension-Adapted Model & Adapter Boundary)

Following **TASK VEC-D**, Vectorizer Studio's product direction is aligned with the **`Vectorize.ai Download v1`** workflow rather than an API/BYOK client or a local VTracer replacement:

- **No Official API / BYOK layer** is included in the active implementation (`VectorizerMode` exposes `browser-capture` and `automated-model-adapter`, with backward-compatible deserialization for existing persisted VEC-B queues).
- **Pure Rust Model-to-SVG Compiler (`src-tauri/src/vectorizer_adapter.rs`)** preserves the extension's `convertModelToSvg()` geometry architecture (`Line`, `QuadraticBezier`, `CubicBezier`, `EllipticalArc`, `CircularArc`, `fill-rule="evenodd"`, configurable 2/3/4 decimal precision, transparent/solid background plate, and optional gap fillers).
- **Explicit Authorization Boundary (`VectorizerModelProvider`)** isolates internal Vectorizer.ai model extraction behind `PendingAuthorizedVectorizerAdapter`, which reports `AwaitingAuthorizedAccess` and never hooks `Object.prototype`, never bypasses access controls, and never fabricates SVG output.
- **Full Implementation Report:** See [VEC-D-implementation-report.md](VEC-D-implementation-report.md).
