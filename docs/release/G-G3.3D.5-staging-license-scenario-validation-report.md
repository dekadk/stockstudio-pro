# TASK G-G3.3D.5 — Staging License Preparation & Scenario A/B Validation Report

**Project:** StockStudio Pro v0.2.0  
**Environment:** Staging ONLY (`https://stockstudio-pro-license-api-staging.dekadk00.workers.dev`)  
**Staging D1 Database:** `stockstudio-pro-licenses-staging` (`870f9578-82ab-4516-b45f-5300ed3f5e29`)  
**Staging Signing Key ID:** `sspro-ed25519-staging-01`  
**Date:** 2026-11-23  
**Status:** **PASS — SCENARIO B & SCENARIO A VALIDATED END-TO-END AGAINST LIVE STAGING API/D1 (ZERO PRODUCTION IMPACT)**

---

## 1. Executive Summary

Both staging-only unified licensing scenarios (**Scenario B: Desktop-only** and **Scenario A: Desktop + `vectorizer_extension`**) plus negative/isolation security checks were prepared and validated against the live staging Worker API and remote staging D1 database:

- **Staging Worker Drift Detected & Resolved (Staging Only):** Initial Phase B inspection revealed that `stockstudio-pro-license-api-staging` was still running a pre-G-G2A deployment that omitted `entitlements.products`. The current workspace Worker code was deployed strictly to `--env staging` (`Version ID: 939220bc-5e12-4dad-a75e-15585086f42b`), without touching production Workers, production D1, or any signing keys.
- **Scenario A License Prepared & Verified in Staging D1:** Issued dedicated staging license **`lic_01M843WVE5J4CK3MK3RR2HHE02`** with `entitlements.products = ["desktop", "vectorizer_extension"]`, verified directly in staging D1, and saved securely to gitignored `workers/license-api/staging-test-license-dual.json` (key value never printed).
- **All Automated Live Staging API, Ed25519 Lease, NMH, Extension Client & Negative Checks Passed:** Both Scenario B (Desktop authorized, Extension denied `PRODUCT_NOT_ENTITLED`) and Scenario A (Desktop + Extension authorized under 1 shared device activation) passed, and synthetic test activations were cleanly deactivated afterward so both staging licenses are ready for interactive GUI testing inside Windows Sandbox.

---

## 2. Phase A & B — Staging License Inventory & Entitlement Verification (Direct D1)

| License ID | Scenario | Plan / Limit | Local Gitignored File | D1 `entitlements_json` (`products`) | Active Devices Before | Active Devices During Test | Active Devices After Cleanup |
|---|---|---|---|---|---:|---:|---:|
| `lic_01M7XGXW6QFKXY6ERGWBSB1778` | **Scenario B** (Desktop-only) | `lifetime` / `2` | `workers/license-api/staging-test-license.json` | *(absent — legacy Desktop-only)* | `1` | `2` | `1` (`1` slot free) |
| `lic_01M843WVE5J4CK3MK3RR2HHE02` | **Scenario A** (Dual-entitlement) | `lifetime` / `2` | `workers/license-api/staging-test-license-dual.json` | `["desktop", "vectorizer_extension"]` | `0` (`pending_activation`) | `1` (`active`) | `0` (`2` slots free) |

*(All license keys, activation tokens, lease tokens, and staging admin credentials are redacted and never printed in logs or reports.)*

---

## 3. Phase C, D & E — Test Scenarios & Redacted Response Summaries

| Check | Result | Redacted Evidence |
|---|---|---|
| **Scenario B — Live Staging Activation** (`lic_01M7XGXW6QFKXY6ERGWBSB1778`) | **PASS** | `HTTP 200`, `kid: "sspro-ed25519-staging-01"`, Ed25519 verified `true`, `status: "active"`, `devices_used: 2/2`, `products_in_lease: []` (no `vectorizer_extension`) |
| **Scenario B — Extension Verdict (`license-client.js`)** | **PASS** | `authorized: false`, `license_status: "active"`, `products: ["desktop"]`, `error_code: "PRODUCT_NOT_ENTITLED"`, `cache_until_ms: 0` |
| **Scenario B — Cleanup Deactivation** | **PASS** | `HTTP 200`, `devices_used_after: 1` (verified in staging D1) |
| **Scenario A — Live Staging Activation** (`lic_01M843WVE5J4CK3MK3RR2HHE02`) | **PASS** | `HTTP 200`, `kid: "sspro-ed25519-staging-01"`, Ed25519 verified `true`, `status: "active"`, `devices_used: 1/2` (single shared activation), `products_in_lease: ["desktop", "vectorizer_extension"]` |
| **Scenario A — Extension Verdict (`license-client.js`)** | **PASS** | `authorized: true`, `license_status: "active"`, `products: ["desktop", "vectorizer_extension"]`, `error_code: null`, `chrome.storage.local` writes = `0`, zero secret fields (`license_key`, `activation_token`, `lease_token`, `device_fingerprint`) present |
| **Scenario A — Single Device Activation Check** | **PASS** | Exactly `1` activation created for Desktop; Extension/NMH verification created `0` additional activations; cleanup deactivated cleanly (`devices_used_after: 0`) |
| **Negative E1 — Non-staging / Production-format Key on Staging API** | **PASS** | Rejected with `HTTP 401`, `error_code: "INVALID_LICENSE_KEY"` |
| **Negative E2 — Staging Lease Tested Against Installed Production `stockstudio-nmh.exe`** | **PASS** | Installed `C:\Users\ok\AppData\Local\StockStudio Pro\stockstudio-nmh.exe` returned `authorized: false` (strictly isolated temp `LOCALAPPDATA`, zero host state modified) |
| **Negative E3 — Tampered Staging Lease Signature** | **PASS** | Ed25519 signature verification returned `false` |
| **Negative E4 — Expired Lease (`expires_at: 2020-01-01T00:00:00Z`)** | **PASS** | Extension client rejected with `authorized: false`, `error_code: "LICENSE_EXPIRED"` |

---

## 4. Isolation & Boundary Verification

- **Production Infrastructure:** Zero calls or changes to production Worker, production D1, production signing key (`sspro-ed25519-prod-01`), or production licenses.
- **Host Installed Application & Registry:** Untouched (`HKCU\Software\Google\Chrome\NativeMessagingHosts\com.stockstudiopro.license` still points to `C:\Users\ok\AppData\Local\StockStudio Pro\native-messaging\com.stockstudiopro.license.json`).
- **Source Code & Git State:** Zero source files modified; `HEAD` unchanged at `37c9df9cd259fffccd9c54f135a1060226af7f10`; `0` staged, `0` modified tracked files; `workers/license-api/staging-test-license-dual.json` is gitignored (`staging-test-license*.json`).

---

## 5. Remaining Interactive Step (Windows Sandbox GUI Verification)

Automated live staging API, Ed25519 verification, D1 state, extension client, and production-NMH rejection checks are all **PASS**. The remaining optional interactive GUI step (requires interactive desktop UI inside Windows Sandbox):

1. Launch `E:\2. Microstock\TOOL\flowpilot-main\flowpilot-main\dist-staging-sandbox\StockStudioPro-Staging.wsb`.
2. Run `setup-sandbox-staging.ps1`, load the unpacked Chrome Extension (`ejcjoljemplfeenipjehlhhclbkpialk`), and launch `stockstudio-pro.exe` inside Sandbox.
3. **Scenario B GUI check:** Activate the key from `workers/license-api/staging-test-license.json` (`lic_01M7XGXW6QFKXY6ERGWBSB1778`) → confirm Desktop unlocks while Extension popup remains denied (`PRODUCT_NOT_ENTITLED`), then deactivate.
4. **Scenario A GUI check:** Activate the key from `workers/license-api/staging-test-license-dual.json` (`lic_01M843WVE5J4CK3MK3RR2HHE02`) → confirm both Desktop and Extension popup become authorized under 1 device slot.
5. Close Windows Sandbox to discard all sandbox state automatically.
