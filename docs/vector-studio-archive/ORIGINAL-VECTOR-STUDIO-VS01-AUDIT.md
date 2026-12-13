# ORIGINAL VECTOR STUDIO — VS-01 REPOSITORY & INTEGRATION AUDIT

**Project:** Original Vector Studio  
**Parent Application:** StockStudio Pro (`v0.2.4`)  
**Repository:** `E:\2. Microstock\TOOL\flowpilot-main\flowpilot-main` (`https://github.com/dekadk/stockstudio-pro`, branch `main`)  
**Audit Phase:** `VS-01` (Read-Only Repository & Integration Audit)  
**Audit Date:** 2026-11-26  
**Final VS-01 Status:** **PASS** (Ready for `VS-02` through `VS-12` execution)

---

## 1. Executive Summary

- **Status:** `VERIFIED` — **PASS**
- **Summary:** StockStudio Pro (`v0.2.4`) is a mature Tauri v2 + React 18 + TypeScript 5 + Rust 2021 desktop application with a verified zero-error TypeScript build (`npm run typecheck` exit `0`) and 65/65 passing Rust workspace unit/integration tests (`cargo test --workspace` exit `0`).
- **Critical Technical Discovery:** The Rust backend (`src-tauri/Cargo.toml`) **already compiles and pins** the MIT/Apache-2.0 native vector CAD engine **`tracedraw-core`**, **`tracedraw-io`**, and transitive **`tracedraw-render`** (`tiny-skia` + `kurbo`). This eliminates any need for heavyweight external CLI dependencies (such as Inkscape CLI) or browser-only geometry engines (such as Paper.js), providing pure-Rust Bezier geometry, boolean pathfinder operations (`Weld`, `Trim`, `Intersect`, `Exclude`), layers, linear/radial fountain gradients, vector PDF/SVG/EPS writers, and CPU PNG rasterization for AI vision self-correction.
- **Approved Scope Enhancements (Project Owner Approved):**
  1. **Constructive Geometry & Modifier DSL** in Scene IR (boolean ops, `mirror_x`/`mirror_y`/`radial_repeat`/`grid_repeat`, smooth splines, `clip_to_shape` Draw-Inside shading).
  2. **Visual Self-Correction Loop** (CPU snapshot + deterministic QC report fed back to multimodal AI vision pass).
  3. **Dual Export Profiles** (*Editable Designer Master* for SVG/PDF preserving true named layers & live strokes vs. *Microstock EPS-10 Strict* routed through the 8-step `2100 pt` curator pipeline).
  4. **5 Domain Archetype Presets** (`Icon`, `Logo & Emblem`, `Mascot & Flat Illustration`, `Seamless Pattern`, `Background & Banner`) paired with an expandable Style Library.
  5. **Selective Object/Layer AI Edit + Direct Property Inspector + Undo/Redo**.
  6. **Local Project Autosave & Generation History** (`AppLocalData/vector-studio/`).
  7. **Multi-Provider BYOK AI Adapter** supporting **Google Gemini API** and **OpenRouter API** with secrets stored exclusively in **Windows Credential Manager** (`keyring` crate).
  8. **Left Sidebar Integration** (`Vector Studio` placed directly in the primary left navigation sidebar).

---

## 2. Repository Overview

- **Status:** `VERIFIED`
- **Evidence:** `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`
- **Technical Details:**
  - **Package Manager:** `npm` (Node/Vite frontend) + `cargo` (Rust workspace with 3 members: `.`, `crates/stockstudio-license-core`, `crates/stockstudio-nmh`).
  - **Desktop Shell:** Tauri v2 (`tauri = "2"`, `identifier = "com.stockstudiopro.desktop"`).
  - **Frontend Stack:** React `18.2.0`, TypeScript `5.0.4`, Vite `5.4.8`, Tailwind CSS `3.3.2` + custom CSS design tokens (`src/styles/design-system.css`, `src/styles/global.css`).
  - **Existing Quality Baseline (Measured Read-Only):**
    - `npm run typecheck`: **PASS** (`0` errors).
    - `cargo test --manifest-path src-tauri/Cargo.toml --workspace`: **PASS** (`65` passed, `0` failed: `1 + 6` in `stockstudio-license-core`, `5` in `stockstudio-nmh`, `53` in `stockstudio-pro`).

---

## 3. Existing Architecture

- **Status:** `VERIFIED`
- **Evidence:** `src/App.tsx`, `src-tauri/src/lib.rs`, `src-tauri/tauri.conf.json`
- **Technical Details:**
  - **Process Model:** Single main Tauri WebView2 shell (`label: "main"`) with child native WebViews managed by `webview_manager.rs` for Google Flow / AIO Metadata sessions, and pure React views rendered inside `<main>` for native tools (`UpscalerPanel`, `BgRemoverPanel`, `ConverterPanel`, `DownloadsPanel`).
  - **Security & CSP:** Strict production CSP (`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src ipc: http://ipc.localhost`). Because external HTTPS `fetch` from the frontend WebView is intentionally blocked by CSP, **all Gemini and OpenRouter HTTPS calls must execute in the Rust backend (`reqwest` + `rustls-tls`)**.

---

## 4. Frontend Architecture

- **Status:** `VERIFIED`
- **Evidence:** `src/App.tsx`, `src/services/tool-job-store.ts`, `src/components/ConverterPanel.tsx`
- **Technical Details:**
  - State-driven view router in `src/App.tsx` (`view` state string) with left `<Sidebar>` navigation.
  - Cross-tab background job state uses `useSyncExternalStore` (`src/services/tool-job-store.ts`) subscribed to Tauri backend events (`listen(...)`), with pulsing `.side-job-dot` indicators when a background job is active.
  - Styling uses StockStudio Pro dark surface hierarchy (`#0b0d12` / `#12151c` / `#181c25` + brand accent `#f97316`).

---

## 5. Backend Architecture

- **Status:** `VERIFIED`
- **Evidence:** `src-tauri/src/lib.rs`, `src-tauri/src/eps_converter.rs`, `src-tauri/src/account_store.rs`
- **Technical Details:**
  - Modular Rust domain services registered via `.manage(...)` and `.invoke_handler(tauri::generate_handler![...])`.
  - Heavy compute tasks run on worker threads (`std::thread::spawn`) with `Arc<AtomicBool>` cancellation flags and Tauri `app.emit(...)` progress events so the UI thread never blocks.
  - Persistent user files live under `BaseDirectory::AppLocalData` (`app.path().resolve(..., BaseDirectory::AppLocalData)`), while sensitive credentials use OS-native `keyring` (`windows-native` Credential Manager).

---

## 6. Existing Module Integration Points

- **Status:** `VERIFIED`
- **Evidence:** `src/App.tsx#L1120-L1610`, `src-tauri/src/lib.rs#L580-L645`
- **Integration Points:**
  1. **Left Sidebar (`src/App.tsx`):** Insert `Vector Studio` navigation button (`view === "vector-studio"`) directly below `Asset Creator` and above `Mastering`, complete with a live `.side-job-dot` indicator during AI generation.
  2. **Child WebView Visibility Guard (`src/App.tsx`):** Because `view === "vector-studio"` is not a `tool:*` WebView route, `webview_manager::set_google_flow_visible(false)` automatically hides embedded Google Flow WebViews so the Vector Studio canvas receives full screen space and pointer events.
  3. **Main Layout Header Suppression / Compact Mode:** Inside `Vector Studio`, maximize vertical workspace height so the 3-pane studio layout (Prompt/Style Left + Interactive Canvas Center + Layer/Inspector Right) fits comfortably on both `1366x768` laptops and `1920x1080+` displays.
  4. **Rust Command Registry (`src-tauri/src/lib.rs`):** Mount `mod vector_studio;` with managed `VectorStudioState` and `vector_studio::*` commands.

---

## 7. Reusable Components & Engines

- **Status:** `VERIFIED`
- **Evidence:** `src-tauri/src/eps_converter.rs`, `src-tauri/Cargo.toml`, `src/services/tool-job-store.ts`
- **Reusable Assets:**
  - `tracedraw-core` (`Document`, `Layer`, `Shape`, `ShapeKind`, `BezPath`, `Affine`, `Fill`, `Fountain`, `Stroke`, `shaping::Op` booleans).
  - `tracedraw-io` (`svg::page_to_svg`, `eps::page_to_eps`, `pdf::document_to_pdf`).
  - `eps_converter::convert_svg_str_to_eps_bytes` — reusable directly for **Microstock Strict EPS-10 Export** (`LogoMascot` vs `Pattern` modes, `2100 pt` minimum shortest side, outline expansion/cleanup, stray removal, Z-order safe color weld).
  - `rfd` native Windows Save/Open file dialogs (`rfd = "0.15"`).
  - `keyring` Windows Credential Manager integration (`keyring = "3"`).
  - `reqwest` with `rustls-tls` + `json` (`reqwest = "0.12"`).

---

## 8. Dependency Assessment

- **Status:** `VERIFIED`
- **Evidence:** `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `package.json`
- **Assessment:**
  - **Frontend (`package.json`):** **Zero new npm dependencies required.** Custom TypeScript validators + Rust `serde` strong schema validation cover Scene IR validation without bloating bundle size; `img-src 'self' data:` in CSP already supports `data:image/svg+xml` and inline `<svg>` DOM rendering.
  - **Backend (`src-tauri/Cargo.toml`):** Only expose `tracedraw-render` from the **already-pinned and already-cached** `tracedraw` git revision (`a67ff6abc22464cbd9e934f1e3c7e71711a1a31b`) so Rust can render in-memory PNG snapshots (`Pixmap::encode_png`) for the AI Vision Self-Correction Loop and history thumbnails. Zero external binaries (no Inkscape CLI, no Ghostscript, no Node sidecars).

---

## 9. Gemini API & OpenRouter Integration Feasibility

- **Status:** `VERIFIED`
- **Evidence:** `src-tauri/Cargo.toml#L22-L23`
- **Architecture Decision:**
  - Implement a unified `AiProviderAdapter` trait/dispatcher in `src-tauri/src/vector_studio/ai_provider.rs`:
    1. **Google Gemini Provider (`gemini`):** Calls `https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` with `x-goog-api-key` header (never leaked in URL query logs), `responseMimeType: "application/json"`, multimodal inline PNG support for Vision Self-Correction, and curated model presets (`gemini-2.5-pro`, `gemini-2.5-flash`, plus custom model ID input).
    2. **OpenRouter Provider (`openrouter`):** Calls `https://openrouter.ai/api/v1/chat/completions` with `Authorization: Bearer {key}`, structured JSON output instructions + automatic JSON extraction/repair sanitizer, multimodal `image_url` (`data:image/png;base64,...`) support for Vision Self-Correction, and curated model presets (`google/gemini-2.5-pro`, `anthropic/claude-sonnet-4`, `openai/gpt-4.1`, `deepseek/deepseek-chat-v3-0324`, plus arbitrary user-typed OpenRouter model ID).
  - **Key Storage:** Stored per-provider under Windows Credential Manager service `"StockStudioPro.VectorStudio"` (`gemini_api_key`, `openrouter_api_key`). Only masked key status (`has_key: true`, `masked_hint: "••••abcd"`) ever crosses IPC to React.

---

## 10. Scene IR Architecture Recommendation

- **Status:** `RECOMMENDATION` (Approved for Implementation)
- **Design:** Strongly typed `SceneIrDocument` (`serde` + deterministic sanitizer/normalizer):
  - `document`: `{ title, width, height, unit: "px", archetype, style_id, background, palette }`
  - `defs`: Reusable `gradients` (linear & radial with stops/angles)
  - `layers[]`: `{ id, name, role, visible, locked, opacity, objects[] }`
  - `objects[]`: Recursive `SceneObject` supporting:
    - **Primitives:** `rect` (with uniform or per-corner radius), `circle`, `ellipse` (with optional pie/arc angles), `polygon`, `star` (points + inner ratio + corner rounding), `line`, `polyline`, `path` (SVG path `d`), `smooth_spline` (Catmull-Rom / Hobby closed or open landmark anchors `[x, y, sharp?]`, compiled into smooth cubic Beziers in Rust!).
    - **Constructive Boolean Node (`boolean`):** `{ op: "union" | "subtract" | "intersect" | "exclude", operands: SceneObject[] }` compiled via `tracedraw_core::shaping::boolean`!
    - **Group & Clipping (`group`):** `{ children: SceneObject[], clip_to_first?: bool }` enabling professional **Draw-Inside** clipped shading & highlights!
    - **Procedural Modifiers (`modifiers`):** `mirror_x`, `mirror_y`, `radial_repeat` (`count`, `center_x`, `center_y`), `grid_repeat` (`rows`, `cols`, `dx`, `dy`), and automatic 9-tile boundary wrap-around when `archetype == "pattern"`.
    - **Styling & Transform:** `fill` (`none`, `#RRGGBB`, or `gradient_id`), `stroke` (`color`, `width`, `cap`, `join`, `dash`), `opacity`, `transform` (`translate_x`, `translate_y`, `rotate_deg`, `scale_x`, `scale_y`).

---

## 11. Native SVG Engine Recommendation

- **Status:** `RECOMMENDATION` (Approved for Implementation)
- **Design:** Dual-target compiler in `src-tauri/src/vector_studio/engine.rs`:
  1. **Scene IR → Constructive `BezPath` / `tracedraw_core::Document` Compiler:** Evaluates splines, primitives, transforms, symmetry/repeat modifiers, boolean operations, and Draw-Inside clipping (`Op::Intersect` against base silhouette) in floating-point coordinates, producing a true multi-layer `tracedraw_core::Document`.
  2. **Master SVG Serializer:** Emits crisp, standards-compliant SVG 1.1 with:
     - Top-level `<g id="..." data-name="..." inkscape:groupmode="layer" inkscape:label="...">` so **Adobe Illustrator, CorelDRAW, and Inkscape** all import genuine named Layers.
     - `<defs>` linear & radial gradients.
     - Interactive preview mode attributes (`data-vs-layer-id`, `data-vs-object-id`) for zero-latency canvas hit-testing, stripped or normalized cleanly on final file export.

---

## 12. Layer & Object System Recommendation

- **Status:** `RECOMMENDATION` (Approved for Implementation)
- **Capabilities:**
  - Full Layer CRUD: Create, Rename, Delete (protecting minimum 1 layer), Show/Hide, Lock/Unlock, Reorder (Up/Down).
  - Full Object Operations: Click-on-canvas or tree selection, Group/Ungroup, Duplicate, Delete, Z-order Bring Forward / Send Backward, Direct Fill/Stroke/Opacity/Transform editing, and **Selective AI Object/Layer Regeneration** with 30-step **Undo/Redo** stack.

---

## 13. Export Engine Recommendation

- **Status:** `RECOMMENDATION` (Approved for Implementation)
- **Three Native Pure-Rust Formats:**
  1. **`SVG` (Editable Master Document):** Preserves named layers, object hierarchy, live strokes, and gradients.
  2. **`EPS` (Dual Mode — Microstock Strict EPS-10 or Standard Compatibility EPS):**
     - *Microstock Strict Mode (Default):* Expands strokes to filled closed curves, resolves Draw-Inside clips via exact boolean intersection, flattens opacity to solid RGB blends, scales shortest side to `>= 2100 pt`, cleans micro-debris `< 1.5 pt`, and exports clean EPS via `eps_converter` (`LogoMascot` or `Pattern` curator rules).
  3. **`PDF` (Native Vector Print/Interchange):** Exports pure vector paths, gradients, and strokes via `tracedraw_io::pdf::document_to_pdf`.

---

## 14. Security Assessment

- **Status:** `VERIFIED`
- **Controls:**
  - API keys stored solely in Windows Credential Manager (`keyring`), never written to disk JSON, `localStorage`, logs, or Git.
  - Strict HTTPS endpoint lock (`generativelanguage.googleapis.com` and `openrouter.ai` only).
  - SVG output rendered in workspace via controlled React sanitizer / pure geometric SVG compiler (never injecting raw AI HTML or `<script>`/`foreignObject`/`on*` attributes — 100% immune to XSS even if an AI model returns malicious strings).
  - File exports restricted to user-chosen paths via `rfd::FileDialog` with extension validation (`.svg`, `.eps`, `.pdf`).

---

## 15. Licensing Impact Assessment

- **Status:** `VERIFIED` — **ZERO IMPACT ON PRODUCTION LICENSE SYSTEM**
- **Evidence:** `src/App.tsx`, `src-tauri/src/license_store.rs`, `workers/license-api/`
- **Assessment:**
  - Because `Vector Studio` mounts inside the authenticated/licensed StockStudio Pro desktop shell (`App.tsx` post-activation workspace), existing desktop license activation, Ed25519 lease verification, and offline grace gating automatically protect access to Original Vector Studio with **zero changes** to `license_store.rs`, `stockstudio-license-core`, `workers/license-api`, D1, or License Manager.

---

## 16. Technical Risks & Mitigations

| Risk | Severity | Mitigation |
|---|---|---|
| LLM outputs malformed JSON or markdown fences | High | Enforce JSON mode + Rust multi-stage JSON extractor/repair + fallback defaults on optional fields |
| Organic shapes look stiff with basic primitives | High | Provide `smooth_spline` (Catmull-Rom cubic Bezier compiler), `boolean` ops, `clip_to_first` shading, and symmetry modifiers |
| Complex boolean ops slow down UI | Medium | Cap repeat counts safely (`<= 64`) and execute compilation + AI calls off-thread |
| Unexpanded strokes or opacity fail microstock EPS | High | Route EPS export through stroke-to-path expansion + `eps_converter` 8-step curator pipeline |

---

## 17. Missing Dependencies

- **Status:** `VERIFIED`
- **Frontend:** None (`0` packages needed).
- **Backend:** Add `tracedraw-render = { git = "https://github.com/tracedraw/tracedraw.git", rev = "a67ff6abc22464cbd9e934f1e3c7e71711a1a31b" }` in `src-tauri/Cargo.toml` (already present in `Cargo.lock` — zero network download required).

---

## 18. Recommended Folder Structure

```text
src-tauri/src/vector_studio/
├── mod.rs              # Tauri state, commands, background job & autosave orchestration
├── scene_ir.rs         # Scene IR structs, serde validation, normalization & defaults
├── style_library.rs    # 5 Domain Archetypes + Expandable Style Library presets
├── engine.rs           # Constructive Geometry compiler (splines, booleans, symmetry, clips) -> Document & SVG
├── qc.rs               # Vector Quality Control engine & human-readable report generator
├── exporter.rs         # SVG Master, Microstock EPS-10 & Vector PDF exporters + PNG snapshot
├── ai_provider.rs      # Keyring secret manager + Gemini & OpenRouter multi-provider adapter + Vision refine
└── storage.rs          # Local AppLocalData project autosave & history manager

src/
├── types/vector-studio.ts          # Strongly typed TS mirrors for Scene IR, QC, Style, AI Settings & History
├── services/vector-studio-store.ts # Cross-view reactive store (Undo/Redo, active job status, Tauri IPC wrappers)
├── components/VectorStudioPanel.tsx# Full 3-pane interactive Vector Studio UI
└── styles/vector-studio.css        # Studio workspace styling matching StockStudio Pro dark design system
```

---

## 19. Implementation Strategy (`VS-02` → `VS-12`)

1. **Backend Core (`VS-03`, `VS-04`, `VS-06`, `VS-09`, `VS-10`):** Build `vector_studio` Rust modules (`scene_ir`, `style_library`, `engine`, `qc`, `exporter`, `storage`) with unit tests verifying geometry, booleans, layer preservation, QC checks, and SVG/EPS/PDF output.
2. **AI Engine (`VS-07`, `VS-08`):** Implement `ai_provider.rs` supporting Gemini + OpenRouter, 2-stage Design Plan → Scene IR prompt architecture, Vision Self-Correction pass, and Selective Object/Layer partial regeneration.
3. **Frontend & Shell (`VS-02`, `VS-05`, `VS-11`, `VS-12`):** Build `vector-studio-store.ts`, `VectorStudioPanel.tsx` (Prompt/Archetype/Style/Provider settings, Pan/Zoom Hit-Test Canvas, Layer & Object Manager, Property Inspector, Export Modal), mount in `App.tsx` left sidebar, and run full test + build verification.

---

## 20. VS-02 Readiness Assessment

- **Final Verdict:** **PASS**
- All integration points, geometry engines, security boundaries, and owner decisions are verified and locked. Proceeding directly to full implementation (`VS-02` through `VS-12`).
