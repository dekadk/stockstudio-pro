# TASK VEC-C: StockStudio Pro Integration Design (Compliant Website-Based Architecture)

**Project:** StockStudio Pro (v0.3.0)  
**Baseline:** Existing VEC-B Queue Manager (`src-tauri/src/vectorizer_store.rs`, `src/components/VectorizerStudio.tsx`)  
**Scope:** Integration design ONLY (no application code modified in VEC-C; no Official API / BYOK)

---

## 1. Core Architectural Decision: Strict Compliance Boundary

Because `Vectorize.ai Download v1`'s SVG extraction (`inject.js`) relies on `Object.prototype` hooks and free-preview paywall bypass, StockStudio Pro **must reject Category B mechanisms completely**:
- **NO** `Object.prototype` monkey-patching (`isReady`, `nextResult`, `setFileReceiver`).
- **NO** client-side memory scraping (`convertModelToSvg`).
- **NO** undocumented `window.postMessage({ file }, '*')` injection.
- **NO** paywall, authentication, or subscription bypass.

Instead, StockStudio Pro's website-based Vectorizer Studio must operate exclusively through **authenticated user sessions** on the official `https://vectorizer.ai` website combined with **native Tauri 2 WebView2 download interception (`WebviewBuilder::on_download`)** and **Rust background queue orchestration**.

---

## 2. Proposed Architecture (Adapting VEC-B)

```mermaid
flowchart LR
  GUI["VectorizerStudio.tsx (VEC-B)\nQueue, Controls, Settings, Logs"]
  CMD["Tauri Commands\nvectorizer_*"]
  ORCH["Rust Vectorizer Orchestrator\n(vectorizer_store.rs + runner)"]
  WV["Isolated Vectorizer WebView2\nLabel: vectorizer-browser\nProfile: vectorizer-profile/"]
  DL["Native Tauri on_download Hook\nDestination Override -> VEC-B output_dir"]
  FS["Local Disk\nvectorizer-queue.json + Output SVGs"]

  GUI <-->|invoke + events| CMD
  CMD <--> ORCH
  ORCH <--> FS
  ORCH <-->|Show/Hide, Navigate, Status| WV
  WV -->|Official DownloadEvent| DL
  DL -->|Match Active Job + Validate SVG| ORCH
```

### Component Breakdown
1. **Isolated Vectorizer Browser Runtime (`vectorizer-browser`):**
   - Separate standalone Tauri `WebviewWindow` (created via `async fn` command, never inside `run_on_main_thread`).
   - Dedicated persistent profile directory: `%LOCALAPPDATA%\com.stockstudiopro.desktop\vectorizer-profile\` — **100% isolated** from Google Flow (`webview-profiles/{account_id}`) and `webview_manager.rs`.
   - Strict HTTPS-only `on_navigation` allowlist (`vectorizer.ai`, `*.vectorizer.ai`, plus documented auth hosts only) and `on_new_window::Deny`.
   - **Visibility Policy:**
     - **Visible On Demand (Required for Login & Manual Steps):** User opens `vectorizer-browser` via a `"Show Browser"` / `"Hide Browser"` toggle in Vectorizer Studio to sign into their own paid Vectorizer.ai account, resolve CAPTCHAs/pre-crop/settings, and interact with the site.
     - **Hidden Mode Constraint:** A hidden (`visible(false)`) WebView2 can retain the signed-in session between jobs, **but cannot be assumed to complete unattended uploads/downloads** without either (a) user interaction or (b) explicit provider authorization for DOM automation.

2. **Native Download Interception & Queue Matching (Reusing StockStudio Pro's Proven `on_download` Pattern):**
   - Attach `.on_download(...)` to `vectorizer-browser` (using the same Tauri 2.11.5 `DownloadEvent::Requested` / `Finished` API already proven in `download_manager.rs`).
   - **Destination Control:** Unlike Google Flow (which preserves Windows Downloads), when `vectorizer-browser` initiates a `.svg` download while a Vectorizer queue job is active (`WaitingForUser` / `Downloading`):
     - `DownloadEvent::Requested { destination }` redirects `*destination` directly to `<settings.output_dir>/<active_job.output_file_name>` (with safe collision suffix `_1.svg`, `_2.svg` if the file already exists).
     - `DownloadEvent::Finished { path, success }` validates the downloaded SVG file on disk (non-empty, valid `<svg` root, no `<script>` / XXE), marks the active queue job `Completed`, records `output_path`, emits `stockstudio-vectorizer-snapshot` to the React GUI, and advances to the next queued item after `settings.delay_ms`!
   - If the download fails (`success == false`), marks the job `Failed` with an actionable error message so the user can click **Retry Failed**.

3. **Reusable Concepts from `Vectorize.ai Download v1` (Re-implemented Cleanly in Rust/React):**
   - Sequential queue progression with configurable inter-job delay (`settings.delay_ms`, already built in VEC-B).
   - Pause / Resume / Stop / Retry Failed controls (already scaffolded in VEC-B).
   - Per-file safety timeout (e.g., `90s` configurable) and progressive backoff on rate-limit errors.
   - Structured ring-buffer activity log panel (max 200 entries) rendered inside `VectorizerStudio.tsx`.
   - Safe SVG preview (`<img src="data:image/svg+xml;base64,...">` — never `innerHTML` as used in `popup.js`, which is vulnerable to SVG XSS) and metadata stats parsed in Rust from the legitimately downloaded `.svg` file.

---

## 3. Workflow Execution Model (Manual-Assisted Paid Web Flow — Zero Undocumented Hacks)

1. User adds PNG/JPG/JPEG/WebP files or a folder in **Vectorizer Studio** (VEC-B) and configures `output_dir`, `naming_pattern`, and `delay_ms`.
2. User clicks **Start** -> Rust transitions Job #1 to `WaitingForUser`, opens/focuses `vectorizer-browser` at `https://vectorizer.ai`, and displays a compact status banner in Vectorizer Studio showing the active source file (with a one-click **"Reveal Source File"** or drag-ready helper so the user can drop/select it in `vectorizer.ai`).
3. User signs in once (session persists in `vectorizer-profile/`), uploads the image, and clicks Vectorizer.ai's **official Download** button (SVG).
4. `vectorizer-browser`'s `on_download` hook intercepts the official SVG download, saves it directly to `<output_dir>/<source_stem>.svg`, validates the SVG, marks Job #1 `Completed`, waits `delay_ms`, and promotes Job #2 to `WaitingForUser`.
5. Navigating to Background Studio, Mascot Studio, Pattern Studio, or Dashboard never interrupts Google Flow sessions or the Vectorizer queue state.

---

## 4. What Requires Explicit Authorization Before Any DOM Automation
If unattended DOM automation (auto-clicking `"Vectorize image"`, Pre-Crop `"Ok"`, `"Retry"`, or official `"Download"`, and programmatic file input population) is ever desired in a future phase:
- **Mandatory Gate:** Explicit written permission / authorization from Vectorizer.ai confirming automated interaction with their web UI is permitted under their Terms of Service.
- Without that authorization, StockStudio Pro must remain strictly in **User-Driven / Manual-Assisted** mode for website interaction.
