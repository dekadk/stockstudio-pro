# TASK G-G3.3D.7 — Unified Licensing Staging Cleanup & Final Validation Report

**Project:** StockStudio Pro v0.2.0  
**Environment Audited & Cleaned:** Staging ONLY (`https://stockstudio-pro-license-api-staging.dekadk00.workers.dev`)  
**Staging D1 Database:** `stockstudio-pro-licenses-staging` (`870f9578-82ab-4516-b45f-5300ed3f5e29`)  
**Staging Signing Key ID:** `sspro-ed25519-staging-01`  
**Date:** 2026-11-23  
**Status:** **PASS — STAGING UNIFIED LICENSING VALIDATED & CLEANED UP (ZERO PRODUCTION IMPACT)**

---

## 1. Unified Licensing Validation Summary

### 1.1 Operator-Confirmed Interactive GUI Results (Windows Sandbox Staging)
- **Scenario B (Desktop-only — `lic_01M7XGXW6QFKXY6ERGWBSB1778`):** **PASS (Operator-Confirmed)** — Desktop activates and unlocks while Chrome Extension (`ejcjoljemplfeenipjehlhhclbkpialk`) remains unauthorized (`PRODUCT_NOT_ENTITLED`).
- **Scenario A (Dual-entitlement — `lic_01M843WVE5J4CK3MK3RR2HHE02`):** **PASS (Operator-Confirmed)** — Both Desktop and Chrome Extension become authorized using one shared device activation.

### 1.2 Automated Staging & Security Validation References
- **G-G3.3D.5 (`docs/release/G-G3.3D.5-staging-license-scenario-validation-report.md`):** Automated live staging API, Ed25519 lease verification (`sspro-ed25519-staging-01`), staging D1 entitlement verification, extension client verification (`0` `chrome.storage.local` writes, `0` secrets exposed), and negative/isolation checks (including rejection of staging-signed leases by installed production `stockstudio-nmh.exe`).
- **G-G3.3D.4 (`docs/release/G-G3.3D.4-sandbox-staging-package-report.md`):** Isolated Windows Sandbox staging package (`dist-staging-sandbox/StockStudioPro-Staging.wsb`), binary-audited with `0` production keys/URLs and `0` dynamic VC++ CRT imports in `stockstudio-nmh.exe`.

---

## 2. Phase A & B — Staging Cleanup Results

Both staging test licenses were audited and cleaned exclusively via the supported staging Admin API (`DELETE /v1/admin/licenses/:licenseId/devices/:activationId`), then verified directly against remote staging D1:

| License ID | Scenario | Status (Preserved) | Device Limit | Entitlements (`products`) | Active Devices Before Cleanup | Deactivated Test Activation ID | Active Devices After Cleanup |
|---|---|---|---:|---|---:|---|---:|
| `lic_01M7XGXW6QFKXY6ERGWBSB1778` | Scenario B (Desktop-only) | `active` | `2` | `[]` *(legacy Desktop-only, unchanged)* | `1` | `act_01M7XM2YTYVRAE9ERXKAXAK2JA` (`HTTP 200`) | **`0`** (`2/2` slots free) |
| `lic_01M843WVE5J4CK3MK3RR2HHE02` | Scenario A (Dual-entitlement) | `active` | `2` | `["desktop", "vectorizer_extension"]` *(unchanged)* | `1` | `act_01M8455T025QFPEV2Y2S1EV2C8` (`HTTP 200`) | **`0`** (`2/2` slots free) |

### Staging Worker Health & Consistency
- **Health Endpoint:** `GET https://stockstudio-pro-license-api-staging.dekadk00.workers.dev/health` → `HTTP 200` (`version: "0.2.0"`, `signing_kid: "sspro-ed25519-staging-01"`, Version ID `939220bc-5e12-4dad-a75e-15585086f42b`).
- **Consistency:** Staging Admin API and remote staging D1 (`870f9578-82ab-4516-b45f-5300ed3f5e29`) agree 100%: both test licenses remain preserved, active, and available for future regression tests with **`0`** active test devices.

---

## 3. Phase C — Production & Host Isolation Verification

| Isolation Check | Result | Evidence |
|---|---|---|
| Production Worker, D1 & Signing Keys (`sspro-ed25519-prod-01`) | **UNTOUCHED** | Zero production API calls, zero production D1 queries/mutations, zero secret/key changes |
| Installed Host Production App | **UNTOUCHED** | `C:\Users\ok\AppData\Local\StockStudio Pro\stockstudio-nmh.exe` unchanged (`2026-11-22 12:11:20`) |
| Host Windows HKCU NMH Registry | **UNTOUCHED** | `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.stockstudiopro.license` → `C:\Users\ok\AppData\Local\StockStudio Pro\native-messaging\com.stockstudiopro.license.json` |
| Host Production Credential Manager | **UNTOUCHED** | No host Credential Manager entries created, modified, or read |
| Git Repository State | **UNTOUCHED** | Branch `main`, HEAD `37c9df9cd259fffccd9c54f135a1060226af7f10`, `0` staged, `0` modified tracked files |
| Secret Redaction | **PASS** | Zero license keys, activation tokens, lease tokens, admin tokens, or private keys appear in logs or reports |

---

## 4. Remaining Limitations & Recommended Next Project Phase

### Remaining Pre-Release Limitations
1. **Production Custom HTTPS Domain:** `stockstudio-pro-license-api-prod.dekadk00.workers.dev` remains DNS-blocked by Indonesian ISP `xlaxiata.id`. A dedicated custom HTTPS domain (e.g., `license.<yourdomain>`) is required before shipping `v0.2.0` to external users.
2. **Release Workflow NMH Build-Order Sync (`.github/workflows/release.yml`):** Apply the same `Stage static-CRT NMH binary` step before Gate 3 (already verified in `ci-windows-build.yml`) prior to the first signed draft release run.
3. **GitHub Actions Updater Secrets & Optional Windows Authenticode Cert:** Confirm `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` are uploaded in GitHub Actions Secrets before triggering a draft signed release; note that unsigned Windows installers will show SmartScreen warnings until an Authenticode certificate is configured.

### Recommended Next Project Phase
**Phase G-G3.4 — Production Domain & Signed Draft Release Preparation:**
1. Provision a custom HTTPS domain route for `stockstudio-pro-license-api-prod` and configure `vars.STOCKSTUDIO_LICENSE_API_URL` in GitHub Actions Variables.
2. Mirror the Gate 3 NMH staging fix from `ci-windows-build.yml` into `.github/workflows/release.yml`.
3. Execute a **Draft** signed release build via `release.yml` (`releaseDraft: true`) to verify `StockStudio Pro_0.2.0_x64-setup.exe`, `.sig`, and `latest.json` before any public publication.
