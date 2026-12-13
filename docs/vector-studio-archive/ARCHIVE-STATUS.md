# Archive Status — Original Vector Studio (`docs/vector-studio-archive/`)

**Status:** Archived / Deferred Prior to Release (2026-11-28)

- **Archived from Active Application:** Original Vector Studio has been cleanly detached from the StockStudio Pro desktop application (`src/App.tsx`, `src-tauri/src/lib.rs`, `src-tauri/Cargo.toml`) so the production binary and sidebar remain lean.
- **Preserved Implementation Snapshot:**
  - `rust-vector-studio/` — Full Rust native constructive geometry engine (`scene_ir.rs`, `engine.rs`, `style_library.rs`, `qc.rs`, `exporter.rs`, `ai_provider.rs`, `storage.rs`, `mod.rs`).
  - `frontend/` — React 3-pane workspace (`VectorStudioPanel.tsx`, `vector-studio-store.ts`, `vector-studio.ts`, `vector-studio.css`).
  - `ORIGINAL-VECTOR-STUDIO-HANDOVER.md` & `ORIGINAL-VECTOR-STUDIO-VS01-AUDIT.md` — Original handover specification and `VS-01` repository audit report.
