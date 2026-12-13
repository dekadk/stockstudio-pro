# TASK G-G3.2A — Release Pipeline Audit & Execution Readiness Report

**Project:** StockStudio Pro  
**Target Version:** `v0.2.0`  
**Repository:** https://github.com/dekadk/stockstudio-pro  
**Local Workspace:** `E:\2. Microstock\TOOL\flowpilot-main\flowpilot-main`  
**Date:** 2026-11-22  
**Audit Mode:** Strictly Read-Only (no code, workflow, Git, secret, or infrastructure modifications)

---

## 1. Executive Summary & Area Verdicts

| Audit Area | Verdict | Summary |
|---|---|---|
| **Phase A — Repository Baseline** | **PASS** | Clean working tree (`0` staged, `0` modified tracked); `main` == `origin/main` == `2f5020b718a6939a3aa5c69b2438d56849c40626`; `0` tags, `0` releases, `0` workflow runs. |
| **Phase B — GitHub Actions Audit** | **FAIL (for non-release dry-run) / CONDITIONAL (for release)** | All 7 fail-fast gates are properly ordered and `workflow_dispatch`-only, **but** the final step has `releaseDraft: false` and no `upload-artifact` / dry-run path — running it with secrets immediately publishes a live public GitHub Release. |
| **Phase C — Updater Signing Readiness** | **BLOCKED** | `tauri.conf.json` (`pubkey` ID `161D6624BEE2416D`, endpoint `dekadk/stockstudio-pro`) and workflow secret references are valid and cleanly separated from the production license key (`sspro-ed25519-prod-01`), **but** `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` are not yet uploaded to GitHub Actions Secrets. |
| **Phase D — Windows Distribution Readiness** | **PASS (with known risks)** | Version `0.2.0` is consistent across all 6 desktop/crate/worker manifests; NSIS hooks, static-CRT NMH PE checks, and Chrome Extension ID pinning are verified. Known distribution gaps: no Windows Authenticode code-signing cert (SmartScreen warning), Chrome Extension is not zipped as a release asset, and default API URL uses `workers.dev` (ISP-blocked in parts of Indonesia). |
| **Phase E — Safe Test Plan** | **READY FOR G-G3.2B** | Current `.github/workflows/release.yml` cannot safely perform a non-release CI build test. Smallest safe adjustment defined below for `G-G3.2B`. |

---

## 2. Phase A — Repository Baseline (`PASS`)

Verified locally and against the public GitHub REST API (`https://api.github.com/repos/dekadk/stockstudio-pro`):

- **Branch & Tracking:** `* main 2f5020b [origin/main]`
- **Local HEAD:** `2f5020b718a6939a3aa5c69b2438d56849c40626`
- **Remote `origin/main`:** `2f5020b718a6939a3aa5c69b2438d56849c40626` (exact match)
- **Latest Commit:** `feat: prepare StockStudio Pro v0.2.0 unified licensing, Chrome extension, and public release pipeline`
- **Staged Files:** `0`
- **Modified Tracked Files:** `0`
- **Untracked Local Internal Reports:** `53` (none staged; all excluded from public repo)
- **Git Tags (Local & GitHub):** `0`
- **GitHub Releases:** `0`
- **Active GitHub Workflows:** `1` — `Release StockStudio Pro` (`.github/workflows/release.yml`, state: `active`)
- **Historical Workflow Runs:** `0`

---

## 3. Phase B — GitHub Actions Audit (`.github/workflows/release.yml`)

### 3.1 Workflow Triggers & Permissions
- **Triggers:** `workflow_dispatch` only (manual trigger) with required input `tag` (default: `v0.2.0`).
- **Automatic triggers (`push`, `pull_request`, `tags`):** **None.** Pushing commits will not accidentally trigger a build or release.
- **Permissions:** `contents: write` at workflow level (needed by `tauri-apps/tauri-action@v0.6` to create releases/tags and upload assets).
- **Runner:** `windows-latest`, Node.js `20` (with npm cache), `dtolnay/rust-toolchain@stable` (`rustfmt`), PowerShell (`pwsh`) for gate scripts.

### 3.2 All 7 Release Gates & Execution Order

| Step | Execution Order | What It Verifies | Safe Without Publishing? |
|---|:---:|---|:---:|
| Setup (`checkout`, `setup-node`, `rust-toolchain`, `npm ci`) | 0 | Clean repo checkout and lockfile-pinned desktop + worker dependencies | Yes |
| **Gate 1** | 1 | `STOCKSTUDIO_LICENSE_API_URL` is HTTPS and non-staging/flowpilot/localhost; `STOCKSTUDIO_EXTENSION_ID` matches `^[a-p]{32}$`; `config.rs` embeds `sspro-ed25519-prod-01` (`uy1Hyu3NEm9K1SLIdh2P7CEckfAjKBC8/Cn334jygjc=`) | Yes |
| **Gate 2** | 2 | `npm run typecheck` (`tsc --noEmit`) + `npm run build` (`tsc -b && vite build`) | Yes |
| **Gate 3** | 3 | `cargo fmt --all -- --check`, `cargo test --workspace` (debug), `cargo test --release -p stockstudio-license-core` | Yes |
| **Gate 4** | 4 | `workers/license-api` TypeScript check + Vitest/Miniflare D1 test suite | Yes |
| **Gate 5** | 5 | `scripts/prepare-nmh-bundle.mjs` (static-CRT `stockstudio-nmh.exe` + PE import check + `extension-id.nsh`), Chrome Extension `manifest.json` JSON parse, `node --check` on 5 MV3 JS files, `scripts/test-extension-license-client.mjs` | Yes |
| **Gate 6** | 6 | `scripts/test-e2e-unified-licensing.mjs` (full Desktop + NMH + Extension + Worker E2E) | Yes |
| **Gate 7** | 7 | Rejects legacy `masplangga/flowpilot` in `tauri.conf.json`; requires both `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to be non-empty | Yes (guard only; blocks if secrets missing) |
| **Build & Publish** | 8 | `tauri-apps/tauri-action@v0.6` builds NSIS installer, signs updater artifacts, creates tag `inputs.tag`, and **immediately publishes a live public GitHub Release** (`releaseDraft: false`, `prerelease: false`, `includeUpdaterJson: true`) | **NO — PUBLISHES LIVE RELEASE** |

### 3.3 Key Audit Findings in `.github/workflows/release.yml`
1. **No Non-Publishing Build Path (CRITICAL for testing):** `tauri-apps/tauri-action@v0.6` is configured with `releaseDraft: false` and `prerelease: false`. There is no `dry_run` flag and no `actions/upload-artifact` step.
   - If secrets are **not** uploaded yet: running the workflow stops at **Gate 7** (Gates 1–6 run, but NSIS installer packaging is never tested).
   - If secrets **are** uploaded: running the workflow immediately creates tag `v0.2.0`, creates a public GitHub Release, uploads the installer + `.sig`, and publishes `latest.json` live to `/releases/latest/download/latest.json`.
2. **No Chrome Extension Packaging Step:** Gate 5 validates and tests `chrome-extension/vectorize-ai-download`, but no step zips or attaches the Chrome Extension as an artifact.
3. **Minor Redundant Build Step (Non-blocking):** `tauri.conf.json`'s `beforeBuildCommand` (`npm run build && node scripts/prepare-nmh-bundle.mjs`) re-runs frontend + NMH builds already executed in Gates 2 and 5. Harmless (~10–20s extra) and guarantees fresh staging before `tauri build`.
4. **Gate 7 Check Could Be Stricter (Non-blocking):** Gate 7 blocks `masplangga/flowpilot` rather than positively asserting `github.com/dekadk/stockstudio-pro/releases/latest/download/latest.json` and key ID `161D6624BEE2416D`. Currently safe because `tauri.conf.json` already has the migrated values.

---

## 4. Phase C — Updater Signing Readiness (`BLOCKED`)

### 4.1 Configuration & Workflow References
- **`src-tauri/tauri.conf.json`:**
  - `plugins.updater.pubkey`: Migrated to StockStudio Pro Minisign public key (Key ID `161D6624BEE2416D`).
  - `plugins.updater.endpoints`: `["https://github.com/dekadk/stockstudio-pro/releases/latest/download/latest.json"]`.
  - `plugins.updater.windows.installMode`: `"passive"`.
  - `bundle.createUpdaterArtifacts`: `true`.
- **`.github/workflows/release.yml`:**
  - `secrets.TAURI_SIGNING_PRIVATE_KEY`: Referenced in Gate 7 (L109, non-empty check) and Build & Publish (L126).
  - `secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: Referenced in Gate 7 (L110, non-empty check) and Build & Publish (L127).
  - Neither secret is printed, echoed, or exposed in logs.

### 4.2 GitHub Actions Secret Availability
- Public GitHub API cannot enumerate repository secret names (requires repo admin authentication).
- Per prior task records (`G-G3.1C.4B` and `G-G3.1C.5B`), `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` have **not yet been uploaded** to `dekadk/stockstudio-pro` → **Settings → Secrets and variables → Actions**.
- **Verdict:** **BLOCKED** for signed release builds until both secrets are uploaded by the operator.

### 4.3 Signing Key Boundary Verification (`PASS`)
| Key Purpose | Algorithm / Format | Key Identifier | Private Key Location | Public Key Location |
|---|---|---|---|---|
| **Tauri Desktop Auto-Updater** | Minisign | `161D6624BEE2416D` | Local `%USERPROFILE%\.tauri\stockstudio-pro-updater.key` (+ future GitHub Secret `TAURI_SIGNING_PRIVATE_KEY`) | `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`) |
| **Production License Verification** | Ed25519 | `sspro-ed25519-prod-01` | Cloudflare Worker Production Secret (`LICENSE_SIGNING_PRIVATE_KEY_BASE64`) — **never in GitHub Actions** | `src-tauri/crates/stockstudio-license-core/src/config.rs` (`EMBEDDED_PROD_VERIFYING_KEYS`) |

Zero key overlap or confusion exists between updater signing and license signing.

---

## 5. Phase D — Windows Distribution Readiness (`PASS WITH RISKS`)

### 5.1 Version Consistency (`PASS`)
| Manifest / Config | Version | Status |
|---|---|---|
| `package.json` | `0.2.0` | Match |
| `src-tauri/tauri.conf.json` | `0.2.0` | Match |
| `src-tauri/Cargo.toml` | `0.2.0` | Match |
| `src-tauri/crates/stockstudio-license-core/Cargo.toml` | `0.2.0` | Match |
| `src-tauri/crates/stockstudio-nmh/Cargo.toml` | `0.2.0` | Match |
| `workers/license-api/package.json` | `0.2.0` | Match |
| `.github/workflows/release.yml` (`inputs.tag` default) | `v0.2.0` | Match |
| `chrome-extension/vectorize-ai-download/manifest.json` | `1.0.0` | Independent MV3 extension version (expected) |

### 5.2 Tauri Bundle, NSIS Hooks, NMH & Runtime Dependencies
- **Bundle Configuration (`src-tauri/tauri.conf.json`):** `targets: "nsis"`, `createUpdaterArtifacts: true`, `externalBin: ["binaries/stockstudio-nmh"]`, `icon: ["icons/icon.ico"]`, `installerHooks: "installer-hooks.nsh"`.
- **NSIS Install & Uninstall Hooks (`src-tauri/installer-hooks.nsh`):**
  - Includes `native-messaging/extension-id.nsh` (`STOCKSTUDIO_EXTENSION_ID = "ejcjoljemplfeenipjehlhhclbkpialk"`).
  - `NSIS_HOOK_POSTINSTALL`: Creates Start Menu & Desktop shortcuts with AppUserModelId; writes JSON-escaped `com.stockstudiopro.license.json` into `$INSTDIR\native-messaging\` and registers `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.stockstudiopro.license` (per-user, no elevation required).
  - `NSIS_HOOK_PREUNINSTALL`: Wrapped in `${If} $UpdateMode <> 1` (safe for passive auto-updates), removes only StockStudio Pro's HKCU key/manifest, and uses `/SD IDNO` on the account-data prompt so silent uninstalls never hang.
- **Native Messaging Host (`scripts/prepare-nmh-bundle.mjs`):**
  - Compiles `stockstudio-nmh.exe` with `-C target-feature=+crt-static` and validates its PE import table to guarantee **0** dynamic VC++ CRT DLLs (`VCRUNTIME140.dll`, `VCRUNTIME140_1.dll`, `MSVCP140.dll`).
- **Chrome Extension Integration:** Pinned public key in `manifest.json` yields deterministic Extension ID `ejcjoljemplfeenipjehlhhclbkpialk`, matching `release.yml`, `extension-id.nsh`, and Gate 1/5/6 tests.
- **Updater Output Artifacts:** `createUpdaterArtifacts: true` + `tauri-action@v0.6` (`includeUpdaterJson: true`) produces `StockStudio Pro_0.2.0_x64-setup.exe`, `StockStudio Pro_0.2.0_x64-setup.exe.sig`, and `latest.json`.

### 5.3 Identified Risks & Missing Prerequisites for Public Windows Distribution

| # | Risk / Missing Prerequisite | Severity | Impact |
|---|---|---|---|
| 1 | **`releaseDraft: false` in `release.yml`** | **High** | Any successful workflow run immediately publishes a public release and `latest.json` without a human review step. |
| 2 | **GitHub Actions updater secrets not uploaded** | **High (Blocker for signed release)** | Gate 7 blocks signed builds until `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` are configured in GitHub Secrets. |
| 3 | **Default `STOCKSTUDIO_LICENSE_API_URL` uses `workers.dev`** | **High (Regional)** | `stockstudio-pro-license-api-prod.dekadk00.workers.dev` is DNS-blocked by Indonesian ISP `xlaxiata.id`. Shipping `v0.2.0` before migrating `vars.STOCKSTUDIO_LICENSE_API_URL` to a custom HTTPS domain will break activation for affected users. |
| 4 | **No Windows Authenticode Code Signing Certificate** | **Medium** | `tauri.conf.json` has no `certificateThumbprint` / `signCommand`. Unsigned NSIS installers will trigger Windows Defender SmartScreen warnings on external machines. |
| 5 | **Chrome Extension not packaged into CI/Release artifacts** | **Low–Medium** | Extension is tested in CI but not zipped for distribution or Chrome Web Store upload. |
| 6 | **Updater private key offline backup unverified as encrypted vault** | **Medium (Ops)** | Accepted by operator at `E:\2. Microstock\TOOL\Data Penting StockStudio Pro`, not independently verified as encrypted/removable storage. |

---

## 6. Phase E — Safe Test Plan (No Public Release)

### 6.1 Why the Current Workflow Cannot Safely Run a Build Test
Running `.github/workflows/release.yml` today cannot test the full Windows NSIS build without publishing a live public GitHub Release (if secrets are present) or stopping before `tauri build` at Gate 7 (if secrets are absent).

### 6.2 Smallest Safe Adjustment (Design Only — Not Implemented Here)

Recommended approach for the next task (**G-G3.2B**):

1. **Add a dedicated non-publishing CI workflow `.github/workflows/ci-windows-build.yml`** (`permissions: contents: read`, triggered by `workflow_dispatch`):
   - Runs **Gates 1–6** identically to `release.yml` on `windows-latest`.
   - Builds the unsigned Windows NSIS installer via `npx tauri build --bundles nsis --config '{"bundle":{"createUpdaterArtifacts":false}}'` (no updater signing secrets required, zero GitHub Releases or tags created).
   - Uploads `src-tauri/target/release/bundle/nsis/*.exe` via `actions/upload-artifact@v4` (`retention-days: 7`) for download and Windows Sandbox verification.
2. **Harden `.github/workflows/release.yml`** (small 1-line safety improvement):
   - Change `releaseDraft: false` → `releaseDraft: true` so even future signed production release runs create a **Draft Release** first, allowing inspection of `StockStudio Pro_0.2.0_x64-setup.exe`, `.sig`, and `latest.json` before manually clicking **Publish release**.

### 6.3 Safety Guarantees of This Plan
- **0** public GitHub Releases created.
- **0** Git tags created.
- **0** production `latest.json` updates published.
- **0** changes to Cloudflare Workers, D1, or production license signing keys.
- **0** signing key rotations or secret uploads required just to verify CI + NSIS packaging.

---

## 7. Recommended Next Task: `G-G3.2B`

**TASK G-G3.2B — Non-Publishing Windows CI Build & Draft-Release Hardening**
1. Add `.github/workflows/ci-windows-build.yml` (read-only `contents: read`, Gates 1–6 + unsigned NSIS build + `upload-artifact`).
2. Change `releaseDraft: false` → `releaseDraft: true` in `.github/workflows/release.yml`.
3. Commit and push the workflow change to `main`.
4. Trigger `ci-windows-build.yml` via `workflow_dispatch` on GitHub Actions, confirm all 6 gates + NSIS installer build pass on `windows-latest`, and verify **0** GitHub Releases / tags were created.

*(Separate prerequisite before a public `v0.2.0` release: configure a custom HTTPS domain for `STOCKSTUDIO_LICENSE_API_URL` and upload `TAURI_SIGNING_PRIVATE_KEY` + `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to GitHub Actions Secrets.)*
