# TASK G-G3.4A — StockStudio Pro v0.2.0 Final Release Readiness Audit Report

**Project:** StockStudio Pro v0.2.0  
**Repository:** https://github.com/dekadk/stockstudio-pro  
**Local Workspace:** `E:\2. Microstock\TOOL\flowpilot-main\flowpilot-main`  
**Audit Mode:** Strictly Read-Only (no code/config changes, no commits/pushes, no tags/releases, no workflow triggers, no deployments, no secret exposure)  
**Date:** 2026-11-23

---

## 1. Overall Release Readiness Verdict

### Verdict: **BLOCKED FOR PUBLIC RELEASE** *(Ready for Final Pre-Release Hardening & Draft Build)*

All core engineering milestones — unified Desktop + Chrome Extension licensing, static-CRT Native Messaging Host, Windows NSIS installer/upgrade/uninstall hooks, public GitHub repository sanitization, Windows CI build (`Run #4` PASS), and Windows Sandbox staging GUI validation (Scenarios A & B) — are **complete and verified**.

Public release is currently **BLOCKED** by **1 hard distribution blocker** (production License API `workers.dev` ISP DNS block requiring a custom HTTPS domain) plus **1 unverified release prerequisite** (GitHub Actions updater signing secrets cannot be verified without authenticated GitHub admin access) and **1 small release-workflow parity fix** (`release.yml` needs the Gate 3 NMH staging step already proven in `ci-windows-build.yml`).

---

## 2. Area-by-Area Classification Summary

| Audit Area | Classification | Primary Evidence |
|---|---|---|
| **Phase A — Git & Repository Baseline** | **PASS** | `main` == `origin/main` == GitHub `main` == `37c9df9cd259fffccd9c54f135a1060226af7f10` (`14` commits, `0` staged, `0` modified, `0` tags, `0` releases, `0` leaked secrets/reports in `196` tracked files). |
| **Phase B — GitHub Actions** | **PASS WITH LIMITATIONS** | `ci-windows-build.yml` Run `#4` (`44988183887`) **PASS** with `3,917,996`-byte artifact `stockstudio-pro-v0.2.0-windows-ci`. `release.yml` retains all 7 gates + `releaseDraft: true`, **but** lacks the Gate 3 NMH pre-staging step and Chrome Extension ZIP packaging. Secret names are `NOT VERIFIED` (`HTTP 401`). |
| **Phase C — Tauri Updater** | **PASS WITH LIMITATIONS** *(GitHub Secrets: **NOT VERIFIED**)* | Fresh keypair (`161D6624BEE2416D`), NTFS ACLs, live signing test, and `tauri.conf.json` (`pubkey` + `dekadk/stockstudio-pro` `latest.json` endpoint) all **PASS**. Offline backup exists at operator-accepted folder (not independently verified as encrypted removable vault); GitHub Actions secret presence is `NOT VERIFIED` (`HTTP 401`). |
| **Phase D — Unified Licensing** | **BLOCKED** *(for public release)* | Production Worker/D1/Ed25519 key (`sspro-ed25519-prod-01`) provisioned & smoke-tested; staging Scenarios A & B validated (automated + Sandbox GUI) and cleaned up (`0` active devices). **BLOCKER:** `https://stockstudio-pro-license-api-prod.dekadk00.workers.dev/health` returns **`HTTP 000`** on current Indonesian ISP (`xlaxiata.id`). |
| **Phase E — Windows Distribution** | **PASS WITH LIMITATIONS** | NSIS installer, HKCU NMH hooks, upgrade/silent-uninstall safety, static-CRT NMH (`0` dynamic VC++ DLLs), WebView2 bootstrapper, and CI artifact install/NMH round-trip all **PASS**. **Limitations:** No Windows Authenticode certificate (SmartScreen warning); Chrome Extension ZIP not yet attached by `release.yml`. |

---

## 3. Detailed Phase Findings & Evidence

### Phase A — Git & Repository Baseline (`PASS`)
- **Branch & Sync:** `* main 37c9df9 [origin/main]`, matching GitHub API `commits/main` (`37c9df9cd259fffccd9c54f135a1060226af7f10`).
- **History & Cleanliness:** `14` commits total (all 9 original commits preserved); `0` staged files; `0` modified tracked files; `0` local/GitHub tags; `0` GitHub Releases.
- **Tracked File Safety (`196` tracked files):** `0` private keys (`.key`, `.pem`), `0` `.dev.vars` / `.env`, `0` staging license JSONs (`staging-test-license*.json`), `0` `dist-staging-sandbox/`, and `0` internal `docs/release/G-G3.*` / `docs/licensing/` / `docs/vectorizer/` reports tracked.

### Phase B — GitHub Actions (`PASS WITH LIMITATIONS`)
- **Active Workflows (`2`):**
  1. `CI Windows Build (No Release)` (`.github/workflows/ci-windows-build.yml`, `active`) — **Run `#4` (`44988183887`, commit `37c9df9`) SUCCEEDED** (`https://github.com/dekadk/stockstudio-pro/actions/runs/44988183887`), producing non-expired artifact `stockstudio-pro-v0.2.0-windows-ci` (`3,917,996` bytes).
  2. `Release StockStudio Pro` (`.github/workflows/release.yml`, `active`) — `0` runs executed; all 7 gates intact; `releaseDraft: true` verified; Gate 7 updater readiness guard intact.
- **Identified Gaps in `release.yml`:**
  1. Missing `Stage static-CRT NMH binary for Tauri resource validation` step before Gate 3 (present in `ci-windows-build.yml`, absent in `release.yml`).
  2. Does not zip/package `chrome-extension/vectorize-ai-download` as a release/workflow artifact.
- **GitHub Secret-Name Visibility (`NOT VERIFIED`):** `gh` CLI is not installed and unauthenticated `GET /repos/dekadk/stockstudio-pro/actions/secrets` returns `HTTP 401`.

### Phase C — Tauri Updater (`PASS WITH LIMITATIONS` / Secrets `NOT VERIFIED`)
- **Local Keypair:** `%USERPROFILE%\.tauri\stockstudio-pro-updater.key` (`Exists: True`) and `.pub` (`Exists: True`), Minisign Key ID **`161D6624BEE2416D`**, Windows NTFS ACL restricted, live signing test **PASS** (G-G3.1C.4B).
- **`src-tauri/tauri.conf.json`:** `version: "0.2.0"`, `bundle.createUpdaterArtifacts: true`, `plugins.updater.pubkey` = `161D6624BEE2416D`, `plugins.updater.endpoints` = `["https://github.com/dekadk/stockstudio-pro/releases/latest/download/latest.json"]`.
- **Offline Backup:** `E:\2. Microstock\TOOL\Data Penting StockStudio Pro` (`Exists: True`, operator-accepted in G-G3.1C.4B; not independently verified as encrypted removable offline storage).
- **GitHub Actions Secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`):** **`NOT VERIFIED`** from this workstation (`HTTP 401`).

### Phase D — Unified Licensing (`BLOCKED` for Public Release)
- **Production Infrastructure:** Production Worker (`stockstudio-pro-license-api-prod`) & production D1 (`e2356bb7-53dc-4412-b7f4-2c255115d6bd`) provisioned, bootstrapped (`sspro-ed25519-prod-01`), and smoke-tested 9/9 with clean D1 verification (G-G2.4).
- **Key Separation (`PASS`):** Production Ed25519 license signing key (`sspro-ed25519-prod-01`, private key in Cloudflare Worker secrets only) is 100% separate from Tauri Minisign updater key (`161D6624BEE2416D`).
- **Unified Enforcement & Staging Validation (`PASS`):** Automated tests (G-G3.3D.5) and operator-confirmed Windows Sandbox GUI tests (G-G3.3D.6A/B) verified Scenario B (Desktop-only, Extension denied) and Scenario A (Desktop + `vectorizer_extension` under 1 shared device activation); staging test activations cleaned to `0` active devices (G-G3.3D.7).
- **Hard Blocker (`BLOCKED`):** Live read-only probe of `https://stockstudio-pro-license-api-prod.dekadk00.workers.dev/health` returned **`HTTP 000`** (ISP DNS block on `*.workers.dev`). Public `v0.2.0` must not ship with `workers.dev` compiled in.

### Phase E — Windows Distribution (`PASS WITH LIMITATIONS`)
- **NSIS Installer & Hooks (`PASS`):** `src-tauri/installer-hooks.nsh` registers HKCU `com.stockstudiopro.license` for pinned Extension ID `ejcjoljemplfeenipjehlhhclbkpialk`, guards uninstall with `$UpdateMode <> 1` (safe auto-update), and uses `/SD IDNO` (safe silent uninstall). Verified in Windows Sandbox (`0.1.9 → 0.2.0 → silent uninstall`, G-G1D) and real Windows install (`G-G3.3C.1`).
- **Static CRT & Dependencies (`PASS`):** `stockstudio-nmh.exe` links statically (`0` dynamic VC++ CRT DLLs, enforced by PE import check). WebView2 uses Tauri v2 Evergreen bootstrapper (pre-installed on Windows 11).
- **Limitations:**
  1. **Windows Authenticode Code Signing:** Not configured (`certificateThumbprint` / `signCommand` absent) → SmartScreen warning for external users.
  2. **Chrome Extension Packaging:** Zipped in `ci-windows-build.yml`, not yet packaged in `release.yml`.

---

## 4. Phase F — Exact Remaining Blockers & Prioritized Next Tasks

### 4.1 Exact Remaining Blockers
1. **[HARD BLOCKER — External/Operator] Production Custom HTTPS Domain:** Provision a custom HTTPS domain route for `stockstudio-pro-license-api-prod` (e.g., `https://license.<yourdomain>`) and set GitHub Actions Repository Variable `STOCKSTUDIO_LICENSE_API_URL` so Indonesian and global users are unaffected by `workers.dev` ISP blocks.
2. **[RELEASE BLOCKER — External/Operator] GitHub Actions Updater Signing Secrets:** Confirm `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` are configured in GitHub **Settings → Secrets and variables → Actions** (required by Gate 7 and `tauri-action`).
3. **[WORKFLOW PARITY FIX — Local/Code] `release.yml` Pre-Gate-3 NMH Staging:** Mirror `Stage static-CRT NMH binary for Tauri resource validation` before Gate 3 in `.github/workflows/release.yml` (and optionally package Chrome Extension ZIP).

### 4.2 Tasks Completable Without External Credentials or User Intervention
1. **Task G-G3.4B (Local Code/Workflow):** Update `.github/workflows/release.yml` to add `Stage static-CRT NMH binary for Tauri resource validation` before Gate 3 (matching `ci-windows-build.yml`), optionally package the Chrome Extension ZIP in `release.yml`, and validate YAML + local checks. *(Commit/push requires operator approval.)*

### 4.3 Tasks Requiring Operator Action / External Credentials
1. **Cloudflare Custom Domain:** Attach a custom HTTPS domain to `stockstudio-pro-license-api-prod` in Cloudflare Dashboard and verify `GET https://<custom-domain>/health` returns `HTTP 200` on Indonesian ISP (`xlaxiata.id`).
2. **GitHub Settings:** Set Repository Variable `STOCKSTUDIO_LICENSE_API_URL=https://<custom-domain>` and verify Secrets `TAURI_SIGNING_PRIVATE_KEY` & `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in GitHub Web UI.
3. **Optional (Recommended for Public Distribution):** Acquire/configure a Windows Authenticode code-signing certificate (or explicitly accept SmartScreen warning for `v0.2.0` initial release) and verify encrypted removable offline backup of `stockstudio-pro-updater.key`.

### 4.4 Recommended Sequence to Reach `v0.2.0` Public Release
1. **G-G3.4B:** Sync `release.yml` with `ci-windows-build.yml` (NMH staging before Gate 3 + optional Chrome Extension ZIP artifact) and push to `main`.
2. **G-G3.4C:** Provision Cloudflare custom HTTPS domain for `stockstudio-pro-license-api-prod`, verify `HTTP 200` on local ISP, and set GitHub Repository Variable `STOCKSTUDIO_LICENSE_API_URL`.
3. **G-G3.4D:** Verify GitHub Actions updater secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) and trigger `Release StockStudio Pro` (`release.yml`, `tag: v0.2.0`) to produce a **Draft Release** (`releaseDraft: true`).
4. **G-G3.4E:** Download and inspect the Draft Release assets (`StockStudio Pro_0.2.0_x64-setup.exe`, `.sig`, `latest.json`), verify updater signature + Windows Sandbox clean install + custom-domain `/health` reachability, then manually click **Publish release** in GitHub UI.
