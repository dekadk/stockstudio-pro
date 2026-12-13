# TASK G-G3.4B — Release Workflow Hardening & Chrome Extension Packaging Report

**Project:** StockStudio Pro v0.2.0  
**Target File Updated:** `.github/workflows/release.yml`  
**Date:** 2026-11-23  
**Status:** **PASS — RELEASE WORKFLOW HARDENED & ALL LOCAL VALIDATIONS PASSED (NOT YET COMMITTED/PUSHED)**

---

## 1. Summary of Changes (`.github/workflows/release.yml`, `+63 / -1` lines)

1. **Phase B — NMH Build-Order Fix (Pre-Gate-3 Staging):**
   - Added `Stage static-CRT NMH binary for Tauri resource validation` (`node scripts/prepare-nmh-bundle.mjs`) immediately before **Gate 3** (`cargo test --workspace`), matching the validated `ci-windows-build.yml` Run `#4` ordering so `src-tauri/binaries/stockstudio-nmh-x86_64-pc-windows-msvc.exe` exists before `src-tauri/build.rs` runs Tauri resource validation.
2. **Phase C — Clean Chrome Extension Runtime ZIP Packaging (in Gate 5):**
   - Packages only the **13** Chrome Extension runtime files (`manifest.json`, `background/`, `content/`, `icons/`, `injected/`, `popup/`) from `chrome-extension/vectorize-ai-download/` into `dist-artifacts/stockstudio-pro-chrome-extension-v0.2.0.zip`.
   - Explicitly excludes documentation/dev-only files (`Design.md`, `README.md`), temporary files, and secrets; verifies root `manifest.json` presence and `0` disallowed entries (`*.md`, `.env*`, `*.key`, `*.pem`, `*.log`, `*.tmp`) using `System.IO.Compression.ZipFile`.
   - Preserves `chrome-extension/vectorize-ai-download/` intact so it remains directly loadable as an unpacked extension (`ejcjoljemplfeenipjehlhhclbkpialk`).
3. **Phase D — Draft Release Artifacts & Preservation of All Gates:**
   - Added `id: tauri_release` to `tauri-apps/tauri-action@v0.6` (keeping `releaseDraft: true`, `prerelease: false`, `includeUpdaterJson: true` so the Windows NSIS installer, `.sig`, and `latest.json` upload exclusively to a **Draft Release**).
   - Added `Upload Chrome Extension ZIP to Draft Release` using `steps.tauri_release.outputs.releaseUploadUrl` + `secrets.GITHUB_TOKEN` to attach `stockstudio-pro-chrome-extension-v0.2.0.zip` directly to that exact Draft Release without publishing it.
   - Added `Upload Chrome Extension ZIP workflow artifact` (`actions/upload-artifact@v4`, name `stockstudio-pro-chrome-extension-v0.2.0`, `retention-days: 14`).
   - Preserved all **7** fail-fast release gates, Gate 1 production config check, Gate 7 updater readiness guard, and all updater signing secret requirements.

---

## 2. Phase E — Individual Local Validation Results

| # | Validation Check | Result | Details |
|---:|---|---|---|
| 1 | YAML syntax & workflow structure (`./node_modules/yaml`) | **PASS** | Valid YAML; Stage NMH (step 8) runs before Gate 3 (step 9); 7 gates intact; `releaseDraft: true`; `includeUpdaterJson: true`; `id: tauri_release`; Draft ZIP upload + artifact upload + updater signing secrets verified |
| 2 | NMH staging & PE import check (`node scripts/prepare-nmh-bundle.mjs`) | **PASS** | Compiled `stockstudio-nmh.exe` (`x86_64-pc-windows-msvc`, `+crt-static`), `5` OS imports, `0` dynamic VC++ CRT DLLs, staged `src-tauri/binaries/stockstudio-nmh-x86_64-pc-windows-msvc.exe` |
| 3 | Tauri resource validation (`cargo check --manifest-path src-tauri/Cargo.toml`) | **PASS** | Passed in `6.82s` with `0` missing-resource warnings |
| 4 | Clean Chrome Extension ZIP packaging & inspection | **PASS** | `13` runtime entries (`51,686` bytes), root `manifest.json` present, `0` `.md`/dev/secret/temp files (`Design.md` & `README.md` excluded) |
| 5 | Extension static validation (`manifest.json` + 5 MV3 JS `node --check`) | **PASS** | All 6 files parsed cleanly |
| 6 | Extension License Client tests (`scripts/test-extension-license-client.mjs`, CI mode) | **PASS** | **7/7** tests passed (`ALL_PHASE_4_EXTENSION_TESTS_PASSED`) |
| 7 | Unified Licensing E2E (`scripts/test-e2e-unified-licensing.mjs`, CI mode) | **PASS** | `ALL_TASK_GF_E2E_CHECKS_PASSED` |
| 8 | Frontend typecheck & build (`npm run typecheck`, `npm run build`) | **PASS** | `tsc --noEmit` + Vite production build passed |
| 9 | Rust formatting & workspace/release tests | **PASS** | `cargo fmt --check` **PASS**; `cargo test --workspace` **PASS** (`37` desktop + `7` license-core + `5` nmh); `cargo test --release -p stockstudio-license-core` **PASS** (`8/8` including `release_build_embeds_verified_production_ed25519_key`) |

*(Note: No real GitHub Actions run of `release.yml` was triggered in this task.)*

---

## 3. Exact Changed Files & Git Status

- **Branch:** `main`
- **HEAD:** `37c9df9cd259fffccd9c54f135a1060226af7f10` (unchanged)
- **Staged files:** `0`
- **Modified tracked files (`1` file only):**
  - `.github/workflows/release.yml` (`+63 / -1` lines)
- **Untracked internal report:** `docs/release/G-G3.4B-release-workflow-hardening-report.md`

---

## 4. Strict Boundaries Confirmed

- No production or staging Worker/D1 changes.
- No license signing keys, updater keypair, or secrets modified.
- No GitHub Actions workflow triggered; no release, tag, commit, or push performed.
