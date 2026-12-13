# TASK G-G3.2C.5 — NMH Binary Staging & Tauri Resource Integration Fix Report

**Project:** StockStudio Pro  
**Workflow Run Diagnosed:** GitHub Actions Run `#3` (`44987291651`) — `CI Windows Build (No Release)` (`.github/workflows/ci-windows-build.yml`)  
**Baseline Commit:** `11f47f88648f5f7a4f8e59a39b53b9924f19f578`  
**Date:** 2026-11-22  
**Status:** **PASS — BOTH DISTINCT ROOT CAUSES IDENTIFIED, MINIMAL FIX APPLIED, LOCAL VALIDATION PASSED**

---

## 1. Root Cause Analysis (Two Distinct Root Causes)

### Root Cause A — Missing Tauri ExternalBin Resource During Gate 3 (`resource path binaries\stockstudio-nmh-x86_64-pc-windows-msvc.exe doesn't exist`)
1. `src-tauri/tauri.conf.json` configures `"externalBin": ["binaries/stockstudio-nmh"]`, which Tauri v2 (`src-tauri/build.rs` → `tauri_build::build()`) validates on Windows x64 at `src-tauri/binaries/stockstudio-nmh-x86_64-pc-windows-msvc.exe`.
2. `src-tauri/binaries/*.exe` is gitignored (built dynamically during CI — never committed).
3. In `.github/workflows/ci-windows-build.yml`, **Gate 3** (`cargo test --workspace`) executed **before** **Gate 5** (`node scripts/prepare-nmh-bundle.mjs`).
4. On a fresh GitHub Actions runner, when Gate 3 compiled `stockstudio-pro`, `src-tauri/build.rs` ran `tauri_build::build()` before `prepare-nmh-bundle.mjs` had compiled and staged `src-tauri/binaries/stockstudio-nmh-x86_64-pc-windows-msvc.exe`, producing the missing-resource diagnostic.

### Root Cause B — Gate 5 Assertion Failure (`ERR_ASSERTION: actual: null, expected: 0, operator: strictEqual`)
1. `scripts/prepare-nmh-bundle.mjs` compiles `stockstudio-nmh` with `--target x86_64-pc-windows-msvc`:
   - Compiled artifact: `src-tauri/target/x86_64-pc-windows-msvc/release/stockstudio-nmh.exe`
   - PE-verified staged artifact: **`src-tauri/binaries/stockstudio-nmh-x86_64-pc-windows-msvc.exe`**
2. `scripts/test-extension-license-client.mjs` (line 242) hardcoded a different, non-target-triple path:
   ```js
   const nmhExe = path.resolve("src-tauri", "target", "release", "stockstudio-nmh.exe")
   ```
3. Locally, a leftover `src-tauri/target/release/stockstudio-nmh.exe` happened to exist from an older build without `--target`, masking the bug.
4. On a fresh GitHub Actions runner, `src-tauri/target/release/stockstudio-nmh.exe` does **not** exist. Therefore `spawnSync(nmhExe, ...)` failed with `ENOENT` and returned `proc.status === null`, causing line 259 (`assert.equal(proc.status, 0, ...)`) to throw `ERR_ASSERTION: actual: null, expected: 0`.
5. Note: `scripts/test-e2e-unified-licensing.mjs` (line 25) already used the correct staged path `src-tauri/binaries/stockstudio-nmh-x86_64-pc-windows-msvc.exe`.

---

## 2. Before / After Resource & Build Ordering

### NMH Binary Path in `scripts/test-extension-license-client.mjs`
- **Before (line 242):** `src-tauri/target/release/stockstudio-nmh.exe` (did not exist on clean CI runners; risked testing a stale non-static-CRT binary locally)
- **After (lines 242–248):** `src-tauri/binaries/stockstudio-nmh-${arch}-pc-windows-msvc.exe` (always tests the exact PE-verified static-CRT binary staged by `prepare-nmh-bundle.mjs` for Tauri)

### Build Ordering in `.github/workflows/ci-windows-build.yml`
- **Before:** Gate 1 → Gate 2 → **Gate 3 (`cargo test --workspace`, triggers `build.rs` before binary exists)** → Gate 4 → **Gate 5 (`prepare-nmh-bundle.mjs`)** → Gate 6 → NSIS build
- **After:** Gate 1 → Gate 2 → **Stage static-CRT NMH binary (`node scripts/prepare-nmh-bundle.mjs`)** → **Gate 3 (`cargo test --workspace` sees verified binary)** → Gate 4 → **Gate 5 (re-verifies NMH + Extension tests + ZIP)** → Gate 6 → NSIS build

---

## 3. Exact Files Changed (`2` files, `+11 / -2` lines)

1. **`scripts/test-extension-license-client.mjs`** (`+8 / -2` lines) — Updated Test 7 `nmhExe` to use `path.join(REPO_ROOT, "src-tauri", "binaries", \`stockstudio-nmh-${arch}-pc-windows-msvc.exe\`)`.
2. **`.github/workflows/ci-windows-build.yml`** (`+3 / -0` lines) — Added `Stage static-CRT NMH binary for Tauri resource validation` (`node scripts/prepare-nmh-bundle.mjs`) immediately before Gate 3.

No changes to `release.yml`, application code, Chrome Extension source, NSIS hooks, or PE import checks.

---

## 4. Local Validation Results

| Validation Check | Result | Details |
|---|---|---|
| YAML syntax & build-order check | **PASS** | `Stage static-CRT NMH` (step 8) executes before Gate 3 (step 9) and Gate 5 (step 11); `permissions.contents == "read"`, zero release/signing refs |
| `node scripts/prepare-nmh-bundle.mjs` | **PASS** | Compiled `stockstudio-nmh.exe` (`x86_64-pc-windows-msvc`, `+crt-static`), PE check passed (`5` OS imports, `0` dynamic VC++ CRT DLLs), staged `src-tauri/binaries/stockstudio-nmh-x86_64-pc-windows-msvc.exe` |
| Tauri `build.rs` resource validation (`cargo check --manifest-path src-tauri/Cargo.toml`) | **PASS** | Finished in `0.52s` with `0` missing-resource warnings/errors |
| Gate 5 — Extension static checks + `scripts/test-extension-license-client.mjs` (exact CI mode `STOCKSTUDIO_EXTENSION_DIR="chrome-extension/vectorize-ai-download"`) | **PASS** | All **7/7** tests passed against staged `src-tauri/binaries/stockstudio-nmh-x86_64-pc-windows-msvc.exe` |
| Gate 6 — `scripts/test-e2e-unified-licensing.mjs` (exact CI mode) | **PASS** | `ALL_TASK_GF_E2E_CHECKS_PASSED` |

---

## 5. Remaining Risks & Notes

1. **Same Gate 3 → Gate 5 ordering exists in `.github/workflows/release.yml`:** Left untouched in this task to keep scope minimal; should receive the same `Stage static-CRT NMH binary` step before Gate 3 prior to the first signed production release run.
2. **Clean-runner NSIS packaging step:** Full clean-runner execution of `ci-windows-build.yml` (including Gate 6 and `npx tauri build --bundles nsis` on `windows-latest`) can only be verified once these two fixes are committed, pushed, and run on GitHub Actions.

---

## 6. Git Status & HEAD

- **Branch:** `main`
- **HEAD:** `11f47f88648f5f7a4f8e59a39b53b9924f19f578` (unchanged)
- **Staged files:** `0`
- **Modified tracked files (`2`):** `.github/workflows/ci-windows-build.yml`, `scripts/test-extension-license-client.mjs`
- **Untracked internal report:** `docs/release/G-G3.2C.5-nmh-tauri-resource-fix-report.md`

No commit, push, GitHub Actions trigger, tag, release, or production infrastructure change occurred.
