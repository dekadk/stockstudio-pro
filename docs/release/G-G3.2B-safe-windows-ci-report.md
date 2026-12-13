# TASK G-G3.2B — Safe Windows CI Build Pipeline Report

**Project:** StockStudio Pro  
**Target Version:** `v0.2.0`  
**Repository:** https://github.com/dekadk/stockstudio-pro  
**Local Workspace:** `E:\2. Microstock\TOOL\flowpilot-main\flowpilot-main`  
**Date:** 2026-11-22  
**Status:** **PASS — LOCAL IMPLEMENTATION & VALIDATION COMPLETE (NOT YET COMMITTED/PUSHED OR RUN ON GITHUB ACTIONS)**

---

## 1. Executive Summary

Implemented a dedicated, read-only Windows CI build workflow (`.github/workflows/ci-windows-build.yml`) that validates Gates 1–6, packages the Chrome Extension ZIP, builds an unsigned Windows NSIS installer with `createUpdaterArtifacts: false`, and uploads both to a GitHub Actions workflow artifact (`stockstudio-pro-v0.2.0-windows-ci`) without creating any GitHub Release, tag, updater signature, or `latest.json`.

Additionally hardened `.github/workflows/release.yml` by changing `releaseDraft: false` to `releaseDraft: true` while preserving all 7 fail-fast release gates, the updater readiness guard, and production signing requirements.

All local validations (YAML syntax, static workflow safety assertions, TypeScript typecheck/build, Rust fmt/workspace/release tests, Worker API typecheck/tests, Chrome Extension checks, and Unified Licensing E2E tests) passed. **No real GitHub Actions run has executed yet**, and no commit, push, tag, GitHub Release, or production deployment occurred.

---

## 2. Phase A — GitHub Secrets Name Verification

Checked visibility of repository secret names (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) without accessing or exposing any values:

| Check Method | Result |
|---|---|
| `gh` CLI availability (`Get-Command gh`) | `False` (`gh` CLI is not installed on this workstation) |
| Unauthenticated GitHub REST API (`GET /repos/dekadk/stockstudio-pro/actions/secrets`) | **`HTTP/1.1 401 Unauthorized`** |

### Explanation of Discrepancy with G-G3.2A
- GitHub requires an authenticated repository-admin token (`actions:read` / `secrets:read`) even to enumerate secret **names** via API; unauthenticated callers always receive `401 Unauthorized`.
- Therefore, from this workstation (without `gh` CLI or a GitHub PAT), the existence of `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in GitHub Actions is **UNVERIFIABLE_UNAUTHENTICATED** — it does **not** contradict operator confirmation if the operator already uploaded them via the GitHub Web UI.
- Per Phase A requirements, this does **not** block the unsigned Windows CI build workflow (`ci-windows-build.yml`), which never references or requires updater signing secrets.

---

## 3. Phase B — New Safe CI Workflow Details

**File created:** `.github/workflows/ci-windows-build.yml` (`CI Windows Build (No Release)`)

| Property | Configuration |
|---|---|
| **Triggers** | `workflow_dispatch`, `pull_request` (`branches: [main]`) |
| **Permissions** | `contents: read` (strictly read-only — cannot create releases, tags, or push commits) |
| **Runner** | `windows-latest` (Node.js 20 with npm cache, stable Rust + `rustfmt`) |
| **Gates Included** | Gates 1–6 (production config check, frontend typecheck/build, Rust fmt + debug workspace + release `stockstudio-license-core` tests, Worker API typecheck + Vitest tests, static-CRT NMH build + Chrome Extension manifest/JS/license-client tests, Unified Licensing E2E test) |
| **Chrome Extension Packaging** | `Compress-Archive` packages `chrome-extension/vectorize-ai-download/*` into `dist-artifacts/stockstudio-pro-chrome-extension-v0.2.0.zip` and verifies non-zero size |
| **Windows NSIS Build** | Writes temporary `$RUNNER_TEMP\tauri-ci-override.json` containing `{"bundle":{"createUpdaterArtifacts":false}}`, runs `npx tauri build --bundles nsis --config $overridePath`, verifies `.exe` exists and **0** `.sig` files are generated |
| **Artifact Upload** | `actions/upload-artifact@v4` |
| **Artifact Name** | `stockstudio-pro-v0.2.0-windows-ci` |
| **Artifact Paths** | `src-tauri/target/release/bundle/nsis/*.exe` and `dist-artifacts/stockstudio-pro-chrome-extension-v0.2.0.zip` |
| **Artifact Retention** | `14` days (`if-no-files-found: error`) |
| **Forbidden Actions Absent** | Verified `0` references to `tauri-action`, `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, `gh release`, `latest.json`, or `releaseDraft` |

---

## 4. Phase C — Production Release Workflow Hardening

**File modified:** `.github/workflows/release.yml` (1-line diff: `+1 / -1`)

- **Change:** Line 134 changed from `releaseDraft: false` → `releaseDraft: true`.
- **Preserved intact:**
  - All 7 fail-fast release gates (`Gate 1` through `Gate 7`).
  - Gate 7 updater migration & signing secret readiness guard (`TAURI_SIGNING_PRIVATE_KEY` & `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` required).
  - `includeUpdaterJson: true` and all existing security checks.
- **Draft-Release Publication Safety Analysis:**
  - With `releaseDraft: true`, `tauri-apps/tauri-action@v0.6` creates a **Draft** GitHub Release and uploads the signed NSIS installer, `.sig`, and `latest.json` exclusively to that draft release.
  - Draft releases are invisible to public users and are **never** returned by GitHub's `/releases/latest/download/latest.json` endpoint.
  - Nothing is published to end users or auto-updaters until an authorized maintainer inspects the draft assets and manually clicks **Publish release** in GitHub.
- **Execution status:** Workflow was **not** triggered.

---

## 5. Phase D — Local Validation Results

> **Note:** All checks below were executed locally on Windows. **No real GitHub Actions workflow run has been executed yet.**

| Validation Check | Result | Details |
|---|---|---|
| YAML syntax parsing (`./node_modules/yaml`) | **PASS** | Both `.github/workflows/ci-windows-build.yml` and `.github/workflows/release.yml` parsed cleanly |
| Static CI safety assertions | **PASS** | `permissions: {"contents":"read"}`, `triggers: workflow_dispatch, pull_request`, `runs-on: windows-latest`, `createUpdaterArtifacts: false`, `upload-artifact@v4`, `0` release/signing references |
| Static release workflow assertions | **PASS** | All `7` gates present, `releaseDraft: true`, `includeUpdaterJson: true`, signing secret references preserved |
| Frontend typecheck & build (`npm run typecheck`, `npm run build`) | **PASS** | `tsc --noEmit` + Vite production build (`1.10s`) |
| Rust fmt & workspace tests | **PASS** | `cargo fmt --check`, `cargo test --workspace`, `cargo test --release -p stockstudio-license-core` (`8/8` release tests including embedded prod Ed25519 key check) |
| Worker API typecheck & tests | **PASS** | `tsc --noEmit` + Vitest `2/2` test files (`18/18` tests) |
| Chrome Extension validation & tests | **PASS** | `manifest.json` JSON parse, 5 MV3 JS `node --check`, `scripts/test-extension-license-client.mjs` (`7/7` PASS) |
| Unified Licensing E2E tests | **PASS** | `scripts/test-e2e-unified-licensing.mjs` (`ALL_TASK_GF_E2E_CHECKS_PASSED`) |

---

## 6. Files Changed, Git Status & Production Boundary Confirmation

### Files Changed
- **Added (untracked):** `.github/workflows/ci-windows-build.yml`
- **Modified (unstaged):** `.github/workflows/release.yml` (`+1 / -1` line: `releaseDraft: true`)
- **Report (untracked internal):** `docs/release/G-G3.2B-safe-windows-ci-report.md`

### Git Status & HEAD
- **Branch:** `main`
- **HEAD:** `2f5020b718a6939a3aa5c69b2438d56849c40626` (unchanged)
- **Staged files:** `0`
- **Modified tracked files:** `1` (`.github/workflows/release.yml`)

### Confirmation of Zero Side Effects
- **No** commits or pushes were performed.
- **No** Git tags or GitHub Releases were created.
- **No** production release workflow was triggered.
- **No** secrets were read, logged, or modified.
- **No** changes were made to application code, production license keys, Cloudflare Workers, or D1.
