# TASK G-G3.3D.1 — Unified License Integration Test Preparation Report

**Project:** StockStudio Pro v0.2.0  
**Target Platform:** Windows (Installed Desktop + Chrome Extension `ejcjoljemplfeenipjehlhhclbkpialk` + NMH `com.stockstudiopro.license`)  
**Mode:** Strictly Read-Only Preparation (no activation, no secret exposure, no code/registry/infrastructure changes)  
**Date:** 2026-11-22  
**Status:** **PREPARATION COMPLETE — TWO PREREQUISITE BLOCKERS IDENTIFIED BEFORE LIVE ACTIVATION**

---

## 1. Executive Summary

The local licensing architecture and test resources were audited for unified Desktop + Chrome Extension testing on Windows:

1. **Dedicated Staging Environment Exists & Is Reachable:** `stockstudio-pro-license-api-staging` (`https://stockstudio-pro-license-api-staging.dekadk00.workers.dev`) responded **`HTTP 200`** on `/health` and uses an isolated D1 database (`stockstudio-pro-licenses-staging`) and staging Ed25519 key (`sspro-ed25519-staging-01`).
2. **Production Worker Endpoint Unreachable from Current ISP:** `https://stockstudio-pro-license-api-prod.dekadk00.workers.dev/health` returned **`HTTP 000`** (blocked/unreachable on current network, consistent with the known Indonesian ISP `xlaxiata.id` block on `*.workers.dev`).
3. **Existing Staging Test License Lacks Extension Entitlement:** `workers/license-api/staging-test-license.json` (`lic_01M7XGXW6QFKXY6ERGWBSB1778`, `lifetime`, `pending_activation`) was issued before native `entitlements.products` support. It is suitable for **Scenario B (Desktop-only, Extension denied)**, but **not** for **Scenario A (Desktop + `vectorizer_extension`)**.
4. **Release-Binary vs. Staging-Key Isolation (Key Architectural Constraint):** The installed StockStudio Pro v0.2.0 Windows installer ships **release (`!debug_assertions`)** binaries of both `StockStudio Pro.exe` and `stockstudio-nmh.exe`, which **strictly embed only `sspro-ed25519-prod-01`** and never inherit `sspro-ed25519-staging-01`. Therefore, staging keys cannot be verified by the installed release binaries unless either tested in a **dev/staging build** or via a controlled **production test license** once a reachable custom HTTPS production domain is configured.

---

## 2. Phase A — Existing Test Infrastructure & Architecture

### 2.1 Available Environments

| Environment | Worker URL | D1 Database | Signing Key ID | Reachability Now |
|---|---|---|---|---|
| **Staging** | `https://stockstudio-pro-license-api-staging.dekadk00.workers.dev` | `stockstudio-pro-licenses-staging` (`870f9578-82ab-4516-b45f-5300ed3f5e29`) | `sspro-ed25519-staging-01` | **HTTP 200 (Reachable)** |
| **Production** | `https://stockstudio-pro-license-api-prod.dekadk00.workers.dev` | `stockstudio-pro-licenses-prod` (`e2356bb7-53dc-4412-b7f4-2c255115d6bd`) | `sspro-ed25519-prod-01` | **HTTP 000 (Blocked/Unreachable on current network)** |

### 2.2 Existing Safe Staging Test License Metadata (Redacted)
- **File:** `workers/license-api/staging-test-license.json` (gitignored, local only; all key/token fields redacted)
- **License ID:** `lic_01M7XGXW6QFKXY6ERGWBSB1778`
- **Environment / Key ID:** `staging` / `sspro-ed25519-staging-01`
- **Plan / Type / Status:** `lifetime` / `perpetual` / `pending_activation` (`device_limit: 2`, `devices_used: 0`)
- **`vectorizer_extension` Entitlement:** **NOT PRESENT** (legacy staging license; fails closed for extension with `PRODUCT_NOT_ENTITLED`, ideal for Scenario B).

### 2.3 How Activation Is Shared Safely (Desktop ↔ Credential Manager ↔ NMH ↔ Extension)
1. **Desktop Activation:** `StockStudio Pro.exe` activates against the License API, stores `device_id` and `activation_token` in **Windows Credential Manager** under per-user service `StockStudioPro`, and writes the Ed25519-signed offline lease atomically to `%LOCALAPPDATA%\com.stockstudiopro.desktop\license-state.json`.
2. **NMH Offline Verification (`stockstudio-nmh.exe`):** When Chrome launches `com.stockstudiopro.license`, `stockstudio-nmh.exe` reads the same Windows Credential Manager `StockStudioPro` `device_id`, computes the identical `MachineGuid` + architecture `device_fingerprint`, reads `%LOCALAPPDATA%\com.stockstudiopro.desktop\license-state.json`, and locally verifies the Ed25519 signature, device binding, expiry, 7-day offline grace window, and `vectorizer_extension` product entitlement — **even when Desktop is closed**.
3. **Zero Secret Exposure to Chrome Extension:** `stockstudio-nmh.exe` returns **only** a sanitized JSON verdict (`request_id`, `authorized`, `license_status`, `plan_name`, `expires_at`, `offline_grace_until`, `products`, `error_code`). It never transmits `license_key`, `activation_token`, `lease_token`, `device_fingerprint`, or Credential Manager secrets. The extension caches the verdict strictly in volatile memory + `chrome.storage.session` (TTL ≤ 5 min, capped by `expires_at` / `offline_grace_until`) and never writes to `chrome.storage.local`.

---

## 3. Phase B — Unified Licensing Test Scenarios

### Scenario A — Valid License WITH `vectorizer_extension` Entitlement
- **Prerequisite:** A test license in the target environment whose `entitlements.products` includes both `"desktop"` and `"vectorizer_extension"`.
- **Procedure:**
  1. Open StockStudio Pro Desktop and activate the test license key in the Desktop License UI.
  2. Confirm Desktop shows **Active** status and unlocks Desktop tools.
  3. Close Desktop (or leave running) and run the sanitized NMH probe in the Chrome Extension Service Worker DevTools console:
     ```js
     chrome.runtime.sendNativeMessage(
       'com.stockstudiopro.license',
       { request_id: 'scenario_a_01', command: 'get_license_status', product: 'vectorizer_extension' },
       (r) => console.log('Scenario A NMH:', r, 'err:', chrome.runtime.lastError)
     );
     ```
  4. Verify NMH returns `authorized: true`, `license_status: "active"`, `products` containing `"vectorizer_extension"`, `error_code: null`, and **zero** secret fields.
  5. Open the `Vectorize.ai Download` extension popup and confirm it shows authorized status and enables export/download controls; verify `chrome.storage.local` contains no license verdict keys.

### Scenario B — Valid License WITHOUT `vectorizer_extension` Entitlement (Desktop-Only)
- **Prerequisite:** A test license whose `entitlements.products` is `["desktop"]` (or legacy license without `vectorizer_extension`, such as `lic_01M7XGXW6QFKXY6ERGWBSB1778` in staging).
- **Procedure:**
  1. Deactivate any previous license in Desktop, then activate the Desktop-only test license.
  2. Verify Desktop remains **Active / Authorized**.
  3. Run the NMH probe in Service Worker DevTools (`request_id: 'scenario_b_01'`).
  4. Verify NMH returns `authorized: false`, `error_code: "PRODUCT_NOT_ENTITLED"`, and `products` does not contain `"vectorizer_extension"`.
  5. Confirm the Chrome Extension popup denies extension usage and clears `chrome.storage.session`.

### Scenario C — No License (Baseline — Already Verified in G-G3.3C.1)
- **Procedure:**
  1. Ensure no license is active in Desktop (deactivate if previously activated).
  2. Confirm Desktop prompts for license activation and locks gated features.
  3. Run the NMH probe in Service Worker DevTools (`request_id: 'scenario_c_01'`).
  4. Verify NMH returns `authorized: false`, `license_status: "unauthorized"`, `error_code: "NOT_ACTIVATED"`, `chrome.runtime.lastError` undefined.
  5. Confirm the Chrome Extension denies export/download actions cleanly.

### Scenario D — Revoked or Expired License
- **Prerequisite:** Staging test license revoked or expired via staging Admin API (never production customer licenses).
- **Procedure:**
  1. Revoke or expire the dedicated test license in the test environment and trigger Desktop license refresh/validation (or restart Desktop).
  2. Verify Desktop transitions to denied (`revoked` / `expired`) and updates/clears `%LOCALAPPDATA%\com.stockstudiopro.desktop\license-state.json`.
  3. Run the NMH probe in Service Worker DevTools (`request_id: 'scenario_d_01'`).
  4. Verify NMH returns `authorized: false` with `error_code: "LICENSE_REVOKED"` or `"LICENSE_EXPIRED"` (or `"NOT_ACTIVATED"` if state was cleared).
  5. Confirm the Chrome Extension immediately denies access (and clears any cached `chrome.storage.session` verdict on refresh/browser restart).

---

## 4. Blockers & Recommended Safe Execution Path

### Identified Blockers / Missing Prerequisites

| # | Blocker / Gap | Impact | Safe Resolution |
|---|---|---|---|
| 1 | **Installed release binaries only trust `sspro-ed25519-prod-01`** | Installed `StockStudio Pro.exe` and `stockstudio-nmh.exe` (`!debug_assertions`) will reject staging leases signed by `sspro-ed25519-staging-01`. | Choose **Track 1 (Staging via dev build)** OR **Track 2 (Production via custom HTTPS domain)** below — do not mix staging keys into the installed release binary without understanding key isolation. |
| 2 | **Production `*.workers.dev` URL returns `HTTP 000` on current ISP** | Installed release `StockStudio Pro.exe` (compiled with `stockstudio-pro-license-api-prod.dekadk00.workers.dev`) cannot reach the production API directly on this ISP without a custom HTTPS domain or alternate network. | Provision a custom HTTPS domain for `stockstudio-pro-license-api-prod` (and rebuild/set `vars.STOCKSTUDIO_LICENSE_API_URL`) before end-to-end production release testing. |
| 3 | **No staging test license currently has `vectorizer_extension` entitlement** | `staging-test-license.json` (`lic_01M7XGXW6QFKXY6ERGWBSB1778`) covers Scenario B only, not Scenario A. | Issue (or PATCH) a dedicated staging test license with `entitlements.products: ["desktop", "vectorizer_extension"]` in staging D1 using a staging-only admin key. |

### Recommended Safe Execution Options (For Next Authorized Task)
- **Track 1 — Safe Staging Unified Test (Zero Production Touch):**
  - Run Scenarios A, B, C, D against `stockstudio-pro-license-api-staging` (already HTTP 200) using a staging-enabled debug build (`npm run tauri dev`) + staging-compiled NMH (or automated E2E harness), using only staging test licenses (`lic_01M7XGXW6QFKXY6ERGWBSB1778` for Scenario B + one staging license with `["desktop", "vectorizer_extension"]` for Scenarios A & D).
- **Track 2 — Installed Release Binary Verification (After Custom HTTPS Domain):**
  - Once the production custom HTTPS domain is live and baked into a release build, execute a single controlled, revocable internal test license activation in production (outside Super Admin Key usage where possible, immediately revoked & verified clean afterward).

---

## 5. Safety Confirmation

- **No** license was activated.
- **No** Super Admin Key was used or accessed.
- **No** license keys, tokens, fingerprints, or private credentials were printed or exposed.
- **No** changes were made to source code, Windows Registry, Cloudflare Workers, D1, or signing keys.
