# TASK VEC-E: Vectorizer.ai Public SVG Preview Feasibility Analysis

**Project:** StockStudio Pro (v0.3.0+)  
**Related Report:** [VEC-E-public-dom-inspection.md](VEC-E-public-dom-inspection.md)  
**Scope:** Feasibility assessment only — no application code, queue logic, Rust compiler, adapter, Google Flow, Download Manager, or licensing files were modified.

---

## 1. Feasibility Questions & Evidence Matrix

| # | Feasibility Question | Assessment | Evidence Classification |
| :--- | :--- | :--- | :--- |
| **1** | **Is there a real SVG element in the user-visible DOM?** | **Unverified live (likely No).** Live DOM inspection was blocked because the `chrome_devtools` MCP server was unavailable. Indirect evidence from public docs (interactive pan/zoom canvas) and the reference extension (which bypassed the DOM entirely to intercept private in-memory `VectorImage` objects) strongly indicates the artwork is rendered on an interactive canvas rather than as a standalone DOM `<svg>`. | **Unavailable live** (MCP blocked); **Indirectly indicated** by extension & public docs |
| **2** | **If yes, is it an ordinary public preview element or merely an internal rendering representation?** | **Internal rendering representation (if any vector surface exists).** Even if any vector rendering surface is present, Vectorizer.ai's product design treats the interactive viewport strictly as an inspection preview, not a public SVG export artifact. | **Verified** (product model) / **Unavailable live** (DOM attributes) |
| **3** | **Can a user save it through a normal browser-supported interaction?** | **No for SVG.** A normal browser interaction on a canvas (`Save image as...`, if enabled) only saves a rasterized PNG screenshot of the current viewport, not an SVG vector file. Saving an SVG of a user-uploaded image is restricted to Vectorizer.ai's paid download flow. | **Verified** (official Vectorizer.ai pricing & product model) |
| **4** | **Does the preview contain the complete vector geometry or only a reduced preview?** | **Unavailable via permitted inspection.** Inspecting internal geometry fidelity requires either live DOM inspection (blocked) or reading private JavaScript runtime models (explicitly prohibited by TASK VEC-E Section 3). | **Unavailable** (prohibited internal inspection + blocked live DOM) |
| **5** | **Does the official interface provide a documented way to export that preview?** | **No.** Vectorizer.ai documents free interactive previewing and free downloads only for its own pre-loaded example images. Exporting SVG/EPS/PDF/DXF for user-uploaded images requires a paid Web App subscription (or separate API credits). | **Verified** (official Vectorizer.ai documentation) |
| **6** | **Can StockStudio Pro integrate with that supported workflow without accessing restricted internal data?** | **Only for authorized/subscribed official downloads (already implemented in VEC-B/VEC-D), NOT for unauthenticated free-preview SVG extraction.** StockStudio Pro cannot legitimately extract an SVG from the free preview without either (a) a publicly exposed, permitted SVG export path from Vectorizer.ai, or (b) an authorized integration channel feeding `VectorizerModelProvider`. | **Verified** |
| **7** | **Can the workflow operate without login?** | **Previewing: Yes. Downloading SVG for user images: No.** Uploading and previewing work without login, but downloading the resulting SVG for user-uploaded images requires an active Vectorizer.ai account and paid subscription. | **Verified** (official Vectorizer.ai documentation) |
| **8** | **Which functions remain subscription-gated?** | Downloading production vector outputs (`SVG`, `EPS`, `PDF`, `DXF`) for user-uploaded images via the web interface, as well as programmatic API vectorization (credit-based). | **Verified** (official Vectorizer.ai documentation) |

---

## 2. Impact on StockStudio Pro Architecture

- **Existing VEC-B / VEC-D Implementation Remains Valid:** StockStudio Pro's isolated `vectorizer-browser` WebView2 with native `on_download` capture (for users with a valid Vectorizer.ai subscription) and the isolated `VectorizerModelProvider` adapter boundary in [vectorizer_adapter.rs](file:///e:/2.%20Microstock/TOOL/flowpilot-main/flowpilot-main/src-tauri/src/vectorizer_adapter.rs) remain the correct, compliant architecture.
- **No Undocumented Extraction Added:** StockStudio Pro will not attempt to scrape, hook, or reconstruct SVGs from Vectorizer.ai's preview viewport.
- **No Engine Substitution:** In accordance with TASK VEC-E, no alternative vectorization engine (such as VTracer) or API/BYOK layer was introduced.

---

## 3. Final Decision

> ### **Outcome D — The available evidence is insufficient to determine feasibility (for live DOM verification), with strong verified evidence pointing to Outcome C.**

### Why Outcome D (and not A, B, or definitive C yet):
1. **Why NOT Outcome A:** Official Vectorizer.ai documentation confirms that SVG export for user-uploaded images is subscription-gated and no publicly documented preview-to-SVG export mechanism exists.
2. **Why NOT definitive Outcome B or C:** Live browser DOM inspection of `https://vectorizer.ai/` could not be performed in this session because the `chrome_devtools` MCP server was unavailable. Without directly observing the live post-vectorization DOM in a real browser session, we cannot state with 100% direct observational certainty whether the viewport renders solely via `<canvas>` (Outcome **C**) or renders a restricted internal `<svg>` element (Outcome **B**).
3. **Strongest Expectation Once Live Browser Inspection Runs:** All available public documentation and read-only structural evidence from `Vectorize.ai Download v1` strongly indicate **Outcome C** (*no usable public SVG representation is exposed*), and confirm that **no permitted zero-login SVG export path exists** on Vectorizer.ai for user-uploaded images.
4. **Next Step to Close the Live-DOM Gap:** Reconnect Chrome with remote debugging enabled (`chrome://inspect/#remote-debugging`) so the `chrome_devtools` MCP server is available, then re-run only the live visible-DOM check on `https://vectorizer.ai/` to confirm Outcome **C** vs. Outcome **B** with direct screenshots and element inspection.
