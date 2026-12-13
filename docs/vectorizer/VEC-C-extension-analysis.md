# TASK VEC-C: Analysis of `Vectorize.ai Download v1` Chrome Extension

**Inspected Directory:** `E:\2. Microstock\TOOL\Chrome Extension\Vectorize.ai Download v1`  
**Analysis Type:** Static source inspection (read-only; no code copied or implemented)

---

## 1. Exact Source Files Inspected

| File | Size | Role |
| :--- | ---: | :--- |
| `manifest.json` | 1,786 B | Manifest V3 config, permissions, host matches, `MAIN` + `ISOLATED` content scripts |
| `background/service-worker.js` | 2,621 B | Default settings init, context menu (`Open Vectorizer.ai`), extension badge status, error log storage messages |
| `injected/inject.js` | 21,771 B | Runs in `world: "MAIN"` at `document_start`; hooks `Object.prototype`, extracts internal `VectorImage` geometry from memory, synthesizes `.svg` / `.png` Blobs |
| `content/content.js` | 59,907 B | Runs in `ISOLATED` world at `document_start`; renders floating overlay widget, DOM button auto-clickers (Vectorize, Pre-Crop OK, Error Retry), batch queue engine, `postMessage` bridge, error logger |
| `popup/popup.js` | 8,178 B | Extension toolbar popup UI; queries active tab / `chrome.storage.local`, renders SVG preview via `innerHTML`, triggers local Blob SVG/PNG downloads |
| `README.md` | 5,506 B | Author documentation explicitly describing client-side memory extraction from free previews |

*(Supporting static assets not containing business logic: `content/content.css`, `popup/popup.html`, `popup/popup.css`, `Design.md`, `icons/*.png`.)*

---

## 2. Manifest & Permissions

- **Manifest Version:** `3`
- **Description:** *"Export and download vector graphics (SVG/PNG) directly from Vectorize.ai and Vectorizer.ai free previews."*
- **Permissions:** `storage`, `activeTab`, `contextMenus`
- **Host Permissions & Content Script Matches:**
  - `*://vectorizer.ai/*`, `*://*.vectorizer.ai/*`, `*://vectorize.ai/*`, `*://*.vectorize.ai/*`
- **Dual-World Injection:**
  1. `injected/inject.js` injected at `document_start` in `world: "MAIN"` (same JS context as Vectorizer.ai's own application code).
  2. `content/content.js` + `content/content.css` injected at `document_start` in the default `ISOLATED` world (with fallback `<script>` tag injection of `injected/inject.js` via `web_accessible_resources`).

---

## 3. Actual Execution Flow (Traced Through Source Code)

1. **Page Detection & Boot (`content.js` lines 1383–1397):**
   - Triggered automatically on matching `vectorizer.ai` / `vectorize.ai` URLs.
   - `inject.js` installs `Object.prototype` property traps (`setFileReceiver`, `isReady`, `nextResult`) **before** Vectorizer.ai's scripts execute (`run_at: "document_start"`).
   - `content.js` mounts the floating overlay widget (`#vectorize-ai-download-container`), installs persistent `MutationObserver` + `500ms` interval watchers for the Pre-Crop dialog and Error modal, and after `1200ms` (`AUTO_CLICK_DELAY_MS`) attempts to click `button.btn.btn-primary.btn-lg.vk-dropzone-button` (`"Vectorize image"`).
2. **Source Image Selection & Upload (`content.js` lines 690–813, `inject.js` lines 49–122):**
   - **Single-file mode:** User selects/drops/pastes an image on the page; `inject.js` captures the filename via `Object.prototype.setFileReceiver`, `<input type="file">` `change`, and document `drop` listeners.
   - **Batch folder/multi-file mode:** User selects files via the extension's own hidden `<input type="file" webkitdirectory>` / `<input type="file" multiple>`. `content.js` filters `.png/.jpg/.jpeg/.webp/.bmp/.gif`, sorts naturally, and feeds each `File` directly into Vectorizer.ai's internal in-page message receiver via **`window.postMessage({ file: file }, '*')`** (line 799) — without reloading the page or clicking the site's file picker.
3. **Pre-Crop & Error/Rate-Limit Handling (`content.js` lines 173–593):**
   - **Pre-Crop (`> 3 MP` images):** Watches `.PreCrop-Sidebar-body` / `#PreCrop-Sidebar-Container` / `#PreCrop-Inner`; when visible, dispatches `mousedown`, `mouseup`, and `.click()` on `#PreCrop-Sidebar-ButtonBar .PreCrop-Sidebar-crop_button` (`"Ok"`) after a `350ms` delay (`1500ms` cooldown).
   - **Error / Rate-Limit Modal:** Watches `#App-Error-Message` and `#App-Error-RetryButton` (`"Retry"`). Implements progressive backoff (`attempt * 10s`: `10s`, `20s`, `30s`, ...), pauses the 90-second batch safety timeout while counting down, clicks `"Retry"`, and re-checks after `1500ms`.
4. **Processing Completion Detection (`inject.js` lines 332–463):**
   - **Does NOT observe the DOM for completion.**
   - Instead, `Object.prototype.isReady` setter catches when Vectorizer.ai's internal `VectorImage` instance sets `this.isReady = true` (verifying `this.vectorShapes && this.vectorLoops && this.userPalette`). A secondary trap on `Object.prototype.nextResult` wraps `val.commit()` as fallback.
5. **SVG Generation & Download (`inject.js` lines 137–327, 468–565; `content.js` lines 818–935):**
   - **Does NOT click Vectorizer.ai's official Download button and does NOT receive a server-downloaded SVG file.**
   - `convertModelToSvg()` reads internal client-side preview geometry (`imageWidth`, `imageHeight`, `vectorShapes`, `vectorLoops`, `curveLoop.curves`, `userPalette.getMutRgba`, `vectorInterfaces`) directly from JS memory and constructs an `<svg>` XML string locally (lines, quadratic/cubic Béziers, circular/elliptical arcs, `fill-rule="evenodd"`).
   - Posts `VECTORIZE_AI_RESULT_READY` with `{ name, width, height, shapesCount, loopsCount, paletteCount, svgString }` to `content.js`.
   - `content.js` posts `VECTORIZE_AI_TRIGGER_DOWNLOAD` back to `inject.js`, which creates a `new Blob([svgString], { type: 'image/svg+xml' })` and triggers `<a href="blob:..." download="<cleanName>.svg">.click()` (with a `1000ms` duplicate-download guard).
   - In batch mode, waits `500ms`, increments `batchState.currentIndex`, counts down `batchState.delaySeconds` (default `3s`, persisted in `chrome.storage.local`), and sends the next `window.postMessage({ file }, '*')`. In single-file mode, navigates back to `https://vectorizer.ai/` after `1800ms`.
6. **Queue, Pause/Resume/Stop, Timeout & Logging (`content.js` lines 19–64, 600–886):**
   - In-memory `batchState` (`files`, `currentIndex`, `status`, `delaySeconds`, `countdownTimer`, `timeoutTimer`); **not** persisted across browser restarts.
   - Supports Pause (clears timers, keeps `currentIndex`), Resume (resumes at `currentIndex`), Stop (clears queue & resets timers), and a `90s` per-file safety timeout that skips stalled files.
   - Maintains a 200-entry ring buffer (`errorLog`) with the last 50 entries mirrored to `chrome.storage.local` (`vaiErrorLog`).

---

## 4. Mechanism Classification

### A. Visible Website Interaction (DOM-Based)
| Mechanism | Source Location | Purpose |
| :--- | :--- | :--- |
| Auto-click `"Vectorize image"` button (`button.btn.btn-primary.btn-lg.vk-dropzone-button`) | `content.js:117–161` | Open upload flow on landing page |
| Pre-Crop dialog detection & `"Ok"` click (`.PreCrop-Sidebar-body`, `.PreCrop-Sidebar-crop_button`) | `content.js:173–376` | Dismiss 3 MP crop prompt |
| Error modal detection & progressive `"Retry"` click (`#App-Error-Message`, `#App-Error-RetryButton`) | `content.js:393–593` | Back off and retry rate-limit errors |
| File input / drag-drop / paste event listeners | `inject.js:89–122`, `content.js:1282–1307` | Observe user-initiated uploads |

### B. Internal / Undocumented Mechanisms (CRITICAL)
| Mechanism | Source Location | Risk / Compliance Classification |
| :--- | :--- | :--- |
| **`Object.prototype.isReady` & `Object.prototype.nextResult` monkey-patching** | `inject.js:385–463` | **Undocumented internal memory interception** — relies on private `VectorImage` class fields (`vectorShapes`, `vectorLoops`, `userPalette`, `commit()`) |
| **`Object.prototype.setFileReceiver` monkey-patching** | `inject.js:49–83` | **Undocumented internal callback hook** |
| **Client-side SVG synthesis from free preview memory (`convertModelToSvg`)** | `inject.js:137–327`, `520–565` | **Paywall / subscription bypass** — reconstructs downloadable SVGs from free preview memory instead of using Vectorizer.ai's paid download flow |
| **In-page `window.postMessage({ file }, '*')` file injection** | `content.js:798–800` | **Undocumented internal SPA message channel** |

---

## 5. Compliance & Authorization Conclusion
The existing extension's core completion detection, batch file injection, and SVG export **depend entirely on Category B undocumented internal mechanisms and bypass Vectorizer.ai's paid download paywall**. Those mechanisms **MUST NOT** be reproduced in StockStudio Pro without explicit written authorization from Vectorizer.ai.
