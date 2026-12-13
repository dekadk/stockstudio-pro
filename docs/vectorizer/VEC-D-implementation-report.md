# TASK VEC-D: Adapting `Vectorize.ai Download v1` into StockStudio Pro — Implementation Report

**Project:** StockStudio Pro (v0.3.0+)  
**Target Platform:** Windows Desktop (Tauri 2 + React 18 + TypeScript + Rust)  
**Reference Extension:** `E:\2. Microstock\TOOL\Chrome Extension\Vectorize.ai Download v1`  
**Status:** Permitted Components Implemented; Blocked Model Extraction Isolated Behind `VectorizerModelProvider` Adapter Boundary

---

## 1. Source-Traced Analysis of the Original Chrome Extension

Every file in `Vectorize.ai Download v1` was inspected directly from source:

| File | Execution Context | Traced Responsibilities |
| :--- | :--- | :--- |
| `manifest.json` | Chrome MV3 manifest | Declares `storage`, `activeTab`, `contextMenus` permissions and host matches for `vectorizer.ai` / `vectorize.ai`. Injects `injected/inject.js` in `world: "MAIN"` at `document_start`, and `content/content.js` + `content/content.css` in the `ISOLATED` world at `document_start`. |
| `background/service-worker.js` | Extension Service Worker | Initializes `DEFAULT_SETTINGS` (`precision: 3`, `includeBackground: false`, `backgroundColor: '#ffffff'`, `includeGapFillers: false`), registers context menu (`Open Vectorizer.ai`), updates extension badge (`SVG` green when `lastVectorData` changes), and relays `SET_BADGE_STATUS`, `GET_ERROR_LOG`, `CLEAR_ERROR_LOG`. |
| `injected/inject.js` | Page `MAIN` world | 1) Monkey-patches `Object.prototype.setFileReceiver`, `Object.prototype.isReady`, and `Object.prototype.nextResult` to intercept Vectorizer.ai's internal `VectorImage` object when `commit()` finishes.<br>2) Captures upload filenames via `setFileReceiver` wrapper, `<input type="file">` change listener, and `drop` listener.<br>3) Runs `convertModelToSvg(vectorImage, options)` over `vectorShapes`, `vectorLoops`, `userPalette`, and `vectorInterfaces` to emit an SVG string with `fill-rule="evenodd"`, lines (`L`), quadratic Béziers (`Q`), cubic Béziers (`C`), elliptical/circular arcs (`A`), configurable decimal precision, optional background `<rect>`, and optional gap fillers.<br>4) Exposes `window.__vectorizeAiExporter` (`downloadSvg`, `downloadPng` via Canvas, `copySvgCode`) and posts `VECTORIZE_AI_RESULT_READY` to `content.js`. |
| `content/content.js` | Page `ISOLATED` world | 1) Maintains a 200-entry ring buffer error/activity log persisted to `chrome.storage.local` (`vaiErrorLog`).<br>2) Renders the floating on-page glassmorphism widget with live stats, export actions, auto-download toggle, batch folder controls, and log viewer.<br>3) Implements the sequential **Batch Folder Engine** (`batchState`: multi-file & `webkitdirectory` folder picker, natural numeric filename sorting, configurable delay in seconds, Start/Pause/Resume/Stop, 90s per-item timeout, and in-page SPA upload via `window.postMessage({ file }, '*')`).<br>4) Runs DOM watchers for auto-clicking `.vk-dropzone-button`, dismissing the >3 MP Pre-Crop dialog (`.PreCrop-Sidebar-crop_button`), and progressive auto-retry (`+10s` per loop) on `#App-Error-RetryButton`. |
| `popup/popup.js` | Extension Action Popup | Queries active Vectorizer.ai tab (`GET_VECTOR_DATA`), renders SVG preview, displays 4 stats (dimensions, shapes, loops, palette colors), and provides Download SVG, PNG 1x / 2x / 4x (offscreen `<canvas>`), and Copy Raw SVG Code. |
| `README.md` | Documentation | Documents microstock-ready defaults (transparent background, `fill-rule="evenodd"`, configurable 2/3/4 decimal precision, EPS 10 downstream workflow). |

---

## 2. Architecture Migration Mapping (Chrome Extension → StockStudio Pro)

The extension's separation of responsibilities was ported into StockStudio Pro's native desktop architecture **without** introducing API/BYOK credentials or substituting VTracer or any third-party vector engine:

| Original Extension Layer | StockStudio Pro Equivalent | Implementation Path |
| :--- | :--- | :--- |
| `background/service-worker.js` + `chrome.storage.local` | Rust persistent state & background orchestration (`VectorizerStore`, `vectorizer-queue.json`) | [vectorizer_store.rs](file:///e:/2.%20Microstock/TOOL/flowpilot-main/flowpilot-main/src-tauri/src/vectorizer_store.rs) |
| `content/content.js` Batch Engine & Activity Ring Buffer (200 entries) | Rust persistent sequential queue, natural numeric folder sorting, configurable delay, Start / Pause / Resume / Stop / Skip / Retry, 200-entry structured log ring buffer | [vectorizer_store.rs](file:///e:/2.%20Microstock/TOOL/flowpilot-main/flowpilot-main/src-tauri/src/vectorizer_store.rs) |
| `injected/inject.js` `convertModelToSvg()` & `DEFAULT_SETTINGS` | Pure Rust geometry-to-SVG compiler (`render_vector_model_to_svg`) & `VectorExportOptions` (`precision: 2..=4`, `include_background`, `background_color`, `include_gap_fillers`) | [vectorizer_adapter.rs](file:///e:/2.%20Microstock/TOOL/flowpilot-main/flowpilot-main/src-tauri/src/vectorizer_adapter.rs) |
| `injected/inject.js` `Object.prototype` hooks | **Isolated behind `VectorizerModelProvider` trait** (`PendingAuthorizedVectorizerAdapter`) | [vectorizer_adapter.rs](file:///e:/2.%20Microstock/TOOL/flowpilot-main/flowpilot-main/src-tauri/src/vectorizer_adapter.rs) |
| Chrome Tab on `vectorizer.ai` | Isolated Tauri `WebviewWindow` (`vectorizer-browser`, separate `vectorizer-profile/`, strict HTTPS allowlist, native `on_download` SVG capture) | [vectorizer_store.rs](file:///e:/2.%20Microstock/TOOL/flowpilot-main/flowpilot-main/src-tauri/src/vectorizer_store.rs) |
| `popup/popup.js` & On-page Widget | Native React `VectorizerStudio` workspace (`DESIGN.md` compliant) with queue table, live logs, safe `<img src="data:image/svg+xml;base64,...">` preview, 4 SVG stats (dimensions, shapes, loops, colors), Copy SVG, and PNG 1x / 2x / 4x export | [VectorizerStudio.tsx](file:///e:/2.%20Microstock/TOOL/flowpilot-main/flowpilot-main/src/components/VectorizerStudio.tsx) |
| `window.postMessage` / `chrome.runtime` messages | Typed Tauri commands (`vectorizer_*`) + `stockstudio-vectorizer-snapshot` event + TypeScript types | [lib.rs](file:///e:/2.%20Microstock/TOOL/flowpilot-main/flowpilot-main/src-tauri/src/lib.rs), [vectorizer.ts](file:///e:/2.%20Microstock/TOOL/flowpilot-main/flowpilot-main/src/types/vectorizer.ts) |

---

## 3. Ported & Permitted Components (Implemented and Active)

All independently usable and compliant components from `Vectorize.ai Download v1` are now implemented in StockStudio Pro:

1. **Multi-File & Folder Batch Intake with Natural Sorting**: Native Tauri file/folder pickers (`PNG`, `JPG`, `JPEG`, `WebP`), duplicate prevention, and natural numeric sorting (`img_1.png`, `img_2.png`, `img_10.png`).
2. **Persistent Sequential Queue & Lifecycle**: Survives app restarts via atomic `vectorizer-queue.json` persistence; resets interrupted jobs cleanly to `Queued`; supports Start, Pause, Resume, Stop, Skip, Reorder, Retry Failed, Clear Completed, and missing-file detection.
3. **Configurable Inter-Job Delay & Filename Preservation**: Configurable delay between jobs (`0`–`60000` ms, default `3000` ms matching the extension's 3-second default), original filename preservation (`{name}.svg` or custom naming pattern), and non-colliding output naming.
4. **Isolated Vectorizer.ai Browser Runtime**: Standalone `vectorizer-browser` WebView2 with dedicated `vectorizer-profile/` (completely isolated from Google Flow multi-account sessions and the Download Manager), strict HTTPS host allowlist, and native `on_download` SVG interception into the configured output folder.
5. **SVG Validation, Safe Preview & Full Extension-Parity Statistics**: Validates `<svg>` structure, rejects `<script>`, `<!ENTITY`, and `javascript:` payloads, renders via script-isolated base64 `<img src="data:image/svg+xml;base64,...">`, and reports **Dimensions**, **Shapes**, **Loops (subpaths)**, **Colors (palette)**, and **File Size**.
6. **PNG 1x / 2x / 4x Export & Copy SVG**: Client-side high-resolution Canvas rasterization from validated SVGs saved natively to the output folder via `vectorizer_save_png_export` (with PNG magic-header validation and non-colliding filenames).
7. **Pure Rust Model-to-SVG Compiler & Export Preferences**: `render_vector_model_to_svg()` in `vectorizer_adapter.rs` implements all 5 curve types (`Line`, `QuadraticBezier`, `CubicBezier`, `EllipticalArc`, `CircularArc`), `fill-rule="evenodd"`, configurable 2/3/4 decimal precision, optional solid background plate, and optional gap fillers, all persisted in `VectorizerSettings.export_options`.
8. **Activity & Error Log Ring Buffer**: 200-entry structured backend log displayed live in the Vectorizer Studio UI.

---

## 4. Integration & Authorization Boundary (Awaiting Authorized Access)

The original extension achieves zero-login, zero-paywall SVG export by injecting `injected/inject.js` into Vectorizer.ai's `MAIN` JavaScript world and intercepting undocumented internal objects. StockStudio Pro **explicitly does not implement or reproduce** these mechanisms.

### Isolated Components Awaiting Authorized Access

| Component | Original Extension Mechanism | Status in StockStudio Pro |
| :--- | :--- | :--- |
| **Internal `VectorImage` Memory Capture** | Monkey-patching `Object.prototype.isReady` and `Object.prototype.nextResult` to read `vectorShapes`, `vectorLoops`, `userPalette`, and `vectorInterfaces` from client-side preview memory | **Blocked & Isolated** behind `VectorizerModelProvider::extract_model()` (`PendingAuthorizedVectorizerAdapter`) |
| **Free-Preview Paywall Bypass Export** | Reconstructing downloadable SVGs directly from free preview memory without using Vectorizer.ai's authorized download flow | **Blocked & Isolated** — StockStudio Pro never fabricates SVG output and never marks a job `Completed` without an actual validated SVG |
| **Undocumented In-Page File Injection** | Dispatching `window.postMessage({ file }, '*')` into Vectorizer.ai's internal `setFileReceiver` callback | **Blocked & Isolated** — requires an authorized integration channel |

### Specific Authorization / Supported-Access Requirement

To activate automated `Model-to-SVG` processing in StockStudio Pro without modifying the UI, queue, persistence, or SVG compiler:

1. Obtain an **authorized Vectorizer.ai integration channel** (e.g., partner/vendor-authorized SDK, documented export contract, or explicit permission from Vectorizer.ai) that supplies structured vector geometry matching `VectorModelInput` (`image_width`, `image_height`, `shapes`, `palette_count`, `interfaces`).
2. Implement the `VectorizerModelProvider` trait in [vectorizer_adapter.rs](file:///e:/2.%20Microstock/TOOL/flowpilot-main/flowpilot-main/src-tauri/src/vectorizer_adapter.rs) to populate `VectorModelInput` and pass it directly into `render_vector_model_to_svg(&model, &settings.export_options)`.
3. No changes to `VectorizerStudio.tsx`, `vectorizer_store.rs` queue state machine, or SVG preview validation are required.

---

## 5. Strict Project Preservation Checklist

- Google Flow multi-account sessions (`webview_manager.rs`, `account_store.rs`): **Untouched**.
- Existing Download Manager (`download_manager.rs`, `DownloadsPanel.tsx`): **Untouched**.
- License & Cloudflare Worker infrastructure (`license_store.rs`, `workers/license-api/`): **Untouched**.
- No VTracer or alternative local vectorization engine introduced.
- No API key / BYOK workflow introduced.
- `DESIGN.md` tokens and layout strictly preserved.
