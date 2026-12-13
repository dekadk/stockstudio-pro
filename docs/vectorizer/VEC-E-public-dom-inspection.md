# TASK VEC-E: Vectorizer.ai Public DOM Inspection Report

**Project:** StockStudio Pro (v0.3.0+)  
**Inspection Target:** `https://vectorizer.ai/` (Public User-Visible Interface)  
**Reference Extension (UX Comparison Only):** `E:\2. Microstock\TOOL\Chrome Extension\Vectorize.ai Download v1`  
**Scope:** Inspection and feasibility analysis only — zero application source code modified.

---

## 1. Inspection Status & Environment Boundary

### Live Browser Inspection: **BLOCKED**
- **Reason:** The `chrome_devtools` MCP server was unavailable in the browser subagent session (no Chrome DevTools / remote-debugging connection attached).
- **Compliance Adhered To:** In accordance with TASK VEC-E Section 3 and environment guidelines:
  - No `curl`, `wget`, Python HTTP clients, or headless scraping scripts were used to fetch or probe `https://vectorizer.ai/`.
  - No internal JavaScript objects (`VectorImage`), `Object.prototype` hooks, network request interception, or undocumented endpoints were inspected or invoked.
  - No CAPTCHA, anti-bot gate, login, or paywall mechanism was bypassed.

To enable direct live-DOM verification in a follow-up session, connect Chrome DevTools remote debugging (`chrome://inspect/#remote-debugging`) and verify the `chrome_devtools` MCP server is attached.

---

## 2. Verified Facts vs. Indirect Evidence vs. Unavailable Data

### A. Verified Facts (Official Public Documentation & Product Model)
From Vectorizer.ai's publicly available documentation and web pages (`vectorizer.ai`):
1. **Free Upload & Interactive Preview:** Users can upload raster images (`PNG`, `JPG`, `WebP`, `BMP`, `GIF`) and view an interactive split-view / pan-and-zoom comparison preview ("Pixels" vs. "Vectors") without paying or logging in.
2. **Subscription-Gated Vector Downloads:** Downloading production vector files (`SVG`, `EPS`, `PDF`, `DXF`) for user-uploaded images explicitly requires a paid Web App subscription (flat monthly plan) or separate API credits.
3. **Free Downloads Limited to Pre-Loaded Examples:** Only Vectorizer.ai's built-in sample/example images are available for free download.
4. **No Documented Public Preview-to-SVG Export:** Vectorizer.ai does not document or expose a free, browser-supported "Save Preview as SVG" button or public export endpoint for user-uploaded images.

### B. Verified Structural Evidence from Reference Extension (Read-Only Analysis)
Inspecting `E:\2. Microstock\TOOL\Chrome Extension\Vectorize.ai Download v1` (`injected/inject.js`, `content/content.js`, `README.md`) solely to understand the historical UX and technical constraints:
1. **No DOM `<svg>` Extraction Exists in the Extension:** The extension does **not** query or serialize a visible `<svg>` element from the DOM (e.g., it never calls `document.querySelector('svg')`).
2. **Why the Extension Used Private Memory Hooks:** `injected/inject.js` monkey-patched `Object.prototype.isReady` and `Object.prototype.nextResult` in `world: "MAIN"` to capture an internal in-memory `VectorImage` object (`vectorShapes`, `vectorLoops`, `userPalette`, `vectorInterfaces`) and reconstruct an SVG document from scratch (`convertModelToSvg()`).
3. **Visible DOM Elements Referenced by `content/content.js`:** The only normal DOM elements referenced by the extension are standard UI controls:
   - Upload dropzone button (`button.btn.btn-primary.btn-lg.vk-dropzone-button`)
   - Native `<input type="file">`
   - >3 MP Pre-Crop confirmation modal (`.PreCrop-Sidebar-body`, `.PreCrop-Sidebar-crop_button`)
   - Rate-limit / error modal (`#App-Error-Message`, `#App-Error-RetryButton`)

### C. Unavailable Information (Requires Live Browser Session)
Because live browser inspection could not connect to `chrome_devtools`, the following items **cannot be claimed as directly observed in today's live DOM**:
- Exact HTML tag(s) currently rendering the post-vectorization interactive comparison viewport (e.g., `<canvas>` 2D/WebGL vs. an internal non-exportable `<svg>` overlay).
- Exact DOM attributes, right-click context menu behavior (`Save image as...` vs. disabled/canvas-only), and exact wording of the current paywall/subscription dialog when clicking Download while logged out.
- Whether the current live UI renders any reduced-resolution or watermarked preview element vs. full-resolution canvas tiles.

---

## 3. Summary of Public DOM Boundaries

| Inspection Dimension | Directly Observed Live? | Evidence Summary |
| :--- | :--- | :--- |
| Public upload & interactive preview without login | No (blocked by MCP) | Verified via official public documentation (`vectorizer.ai`): upload and interactive preview are free. |
| Presence of a real, user-visible `<svg>` element for the artwork | No (blocked by MCP) | Indirectly contradicted by both public docs (interactive pan/zoom canvas) and the reference extension (which had to intercept private JS memory rather than reading DOM `<svg>`). Requires live DOM confirmation. |
| Browser-supported "Save Preview as SVG" action | No (blocked by MCP) | Verified via official public documentation: no free SVG export exists for user-uploaded images; production SVG download is subscription-gated. |
| Official Download button behavior when logged out | No (blocked by MCP) | Verified via official public documentation: prompts for paid Web App subscription for user-uploaded images. |
