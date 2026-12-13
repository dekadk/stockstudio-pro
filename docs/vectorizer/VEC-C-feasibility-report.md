# TASK VEC-C: Technical Feasibility & Compatibility Report

**Project:** StockStudio Pro (v0.3.0)  
**Target Stack:** Tauri `2.11.5` + WebView2 (Windows) + Rust + React 18  
**Reference:** `Vectorize.ai Download v1` Chrome Extension

---

## 1. Direct Answer to Core Feasibility Question

> **Can the existing Chrome extension's workflow be adapted to StockStudio Pro without relying on undocumented internal mechanisms?**

**No — not as an unattended automated extraction workflow.**
- The existing extension's core mechanism (`injected/inject.js`) **does not** interact with Vectorizer.ai's official SVG download flow; it monkey-patches `Object.prototype` (`isReady`, `nextResult`, `setFileReceiver`) in `world: "MAIN"` to extract private client-side preview geometry from memory and synthesize free SVGs locally, bypassing Vectorizer.ai's paid download paywall.
- Its batch file upload (`content.js:799`) also relies on an undocumented internal SPA receiver (`window.postMessage({ file }, '*')`).
- **What IS feasible and compliant without undocumented mechanisms:** A **User-Driven / Manual-Assisted Website Workflow** inside an isolated Tauri `WebviewWindow` (`vectorizer-browser`) paired with a paid Vectorizer.ai user account, native Tauri `on_download` interception, VEC-B queue/naming/output-folder management, and Rust SVG validation + safe preview.

---

## 2. Chrome Extension APIs vs. Tauri 2 / WebView2 Comparison

| Capability | Chrome Extension (MV3) | Tauri 2 + WebView2 (`2.11.5`) | Feasibility |
| :--- | :--- | :--- | :--- |
| Script injection in `world: "MAIN"` at `document_start` | Native (`manifest.json` `world: "MAIN"`) | `WebviewWindowBuilder::initialization_script(...)` | Technically possible, **but blocked by compliance** for undocumented memory hooks |
| Isolated world content script + overlay widget | Native (`content_scripts`) | Not needed — StockStudio Pro already has a native React GUI (`VectorizerStudio.tsx`) | **Better in Tauri** (native GUI) |
| Persistent browser session / cookies | Shared Chrome profile | Dedicated `data_directory("vectorizer-profile")` on `WebviewWindowBuilder` | **Fully supported & isolated** from Google Flow |
| Download interception & destination control | `chrome.downloads` / Blob `<a download>` | Native `WebviewBuilder::on_download` (`DownloadEvent::Requested { destination: &mut PathBuf }` & `Finished`) | **Fully supported** (superior to extension: direct save to VEC-B `output_dir` with exact naming!) |
| Programmatic file upload (`<input type="file">`) | Extension used undocumented `window.postMessage({ file })`; native picker requires user gesture | Browser security blocks opening native file picker without user gesture; setting `input.files` requires JS injection + IPC file transfer | **Restricted** (user-driven upload is reliable; automated upload is fragile + ToS-restricted) |
| Hidden background execution | Requires open Chrome tab (background tabs throttle timers) | Hidden `WebviewWindow` (`visible(false)`) keeps session alive, **but** SPAs/CAPTCHAs/login/file uploads require visible interaction | **Visible window required** for login & user-driven steps |
| Persistent storage across restarts | `chrome.storage.local` (extension did NOT persist batch queue!) | Atomic `vectorizer-queue.json` in `AppLocalData` (already built in VEC-B!) | **Better in Tauri** |

---

## 3. Component Reuse Matrix

| Extension Component | Reuse Status | StockStudio Pro Equivalent |
| :--- | :--- | :--- |
| `injected/inject.js` (`Object.prototype` hooks, `convertModelToSvg`) | **DO NOT REUSE (Prohibited)** | Replaced by official Vectorizer.ai download + Tauri `on_download` |
| `content.js` `window.postMessage({ file })` | **DO NOT REUSE (Undocumented)** | Replaced by user-directed upload in isolated `vectorizer-browser` |
| `content.js` batch queue, delay, pause/resume/stop, 90s timeout | **Reuse Conceptually** | Implemented cleanly in Rust (`vectorizer_store.rs`) |
| `content.js` ring-buffer error log (`vaiErrorLog`) | **Reuse Conceptually** | Structured Rust -> React event log (`stockstudio-vectorizer-log`) |
| `content.js` DOM watchers (Pre-Crop / Error Retry) | **Deferred / Compliance-Gated** | Only if explicit provider authorization is obtained; otherwise user handles directly in visible `vectorizer-browser` |
| `popup/popup.js` `previewViewport.innerHTML = svg` | **DO NOT REUSE (XSS Risk)** | Replace with Rust SVG sanitization + `<img src="data:image/svg+xml;base64,...">` |

---

## 4. Technical Blockers & Compliance Risks

1. **Compliance / Paywall Blocker (Critical):** Reproducing `inject.js` would bypass Vectorizer.ai's paid download model and violate their Terms of Service. **Resolution:** Do not reproduce `inject.js`; require legitimate user account downloads.
2. **Hidden Execution Limitation (High):** `vectorizer.ai` requires authentication for paid SVG downloads and may present CAPTCHAs, Pre-Crop dialogs, or rate-limit modals. Hidden-only browser automation cannot be assumed to work reliably. **Resolution:** Keep `vectorizer-browser` toggleable (`Show Browser` / `Hide Browser`) and default to visible when user interaction is needed.
3. **DOM Fragility (Medium):** Any CSS selector (`button.btn.btn-primary.btn-lg.vk-dropzone-button`, `.PreCrop-Sidebar-crop_button`, `#App-Error-RetryButton`) can break silently on any Vectorizer.ai frontend deployment. **Resolution:** Rely on native `on_download` events (which are DOM-independent) rather than fragile DOM scraping.
4. **Google Flow Session Safety (Verified Safe):** By creating `vectorizer-browser` as a separate standalone `WebviewWindow` with its own `vectorizer-profile/` directory and **never** touching `webview_manager.rs`, all Google Flow multi-account sessions, Download Manager toasts, and License/Cloudflare logic remain 100% unaffected.

---

## 5. Recommended Implementation Sequence (Compliant Path)

1. **VEC-D (Isolated Vectorizer Browser + Native `on_download` Capture):**
   - Implement standalone `vectorizer-browser` window (`vectorizer-profile/`, strict HTTPS allowlist, `Show/Hide Browser` toggle).
   - Wire `WebviewWindowBuilder::on_download` to save official `.svg` downloads directly to VEC-B's `output_dir` using VEC-B's `naming_pattern`, validate SVG XML, and auto-advance the VEC-B queue (`WaitingForUser` -> `Downloading` -> `Completed`).
2. **VEC-E (Safe SVG Preview, Activity Log & Queue Polish):**
   - Add Rust SVG validator & metadata parser (`viewBox`, dimensions, `<path>` count, byte size).
   - Add safe `<img src="data:image/svg+xml;base64,...">` preview panel, **Show in Folder** button, and live ring-buffer activity log in `VectorizerStudio.tsx`.
3. **VEC-F (End-to-End Windows Testing & Hardening):**
   - Verify multi-file sequential workflow, Pause/Resume/Stop/Retry, restart recovery, missing-file resilience, and zero regression on Google Flow workspaces.
