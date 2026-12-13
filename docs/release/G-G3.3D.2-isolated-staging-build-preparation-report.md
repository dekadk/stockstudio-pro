# TASK G-G3.3D.2 — Isolated Staging Build Preparation Report

**Project:** StockStudio Pro v0.2.0  
**Target Staging API:** `https://stockstudio-pro-license-api-staging.dekadk00.workers.dev`  
**Target Staging Key ID:** `sspro-ed25519-staging-01`  
**Existing Staging Test License:** `lic_01M7XGXW6QFKXY6ERGWBSB1778` (Desktop-only, Scenario B)  
**Date:** 2026-11-22  
**Status:** **PASS — ISOLATED STAGING BUILD ARCHITECTURE PREPARED & VALIDATED (ZERO PRODUCTION CHANGES)**

---

## 1. Executive Summary

StockStudio Pro's Rust licensing core (`stockstudio-license-core`) **already provides built-in compile-time isolation** between debug (staging) builds and release (production) builds via `#[cfg(debug_assertions)]` vs `#[cfg(not(debug_assertions))]`:

- **No source code changes are needed** to produce an isolated Windows staging build.
- Running the **uninstalled debug profile** (`npm run tauri dev` for Desktop + `src-tauri/target/debug/stockstudio-nmh.exe` for NMH) automatically targets `https://stockstudio-pro-license-api-staging.dekadk00.workers.dev` and verifies `sspro-ed25519-staging-01`, while leaving the installed production v0.2.0 app (`C:\Users\ok\AppData\Local\StockStudio Pro\`) and production release configuration **100% untouched**.

---

## 2. Recommended Isolated Staging Build Architecture

### 2.1 Production vs. Staging Separation Matrix

| Dimension | Installed Production Release (`!debug_assertions`) | Isolated Staging Build (`debug_assertions`) |
|---|---|---|
| **Binary Location** | `C:\Users\ok\AppData\Local\StockStudio Pro\StockStudio Pro.exe` & `stockstudio-nmh.exe` | Uninstalled workspace `npm run tauri dev` & `src-tauri\target\debug\stockstudio-nmh.exe` |
| **API Base URL** | Compiled `STOCKSTUDIO_LICENSE_API_URL` (production) | `DEFAULT_DEV_API_BASE_URL` = `https://stockstudio-pro-license-api-staging.dekadk00.workers.dev` (`config.rs:9-10`) |
| **Embedded Ed25519 Verifying Key** | `sspro-ed25519-prod-01` ONLY (`config.rs:25-28`) | `sspro-ed25519-staging-01` (`config.rs:17-20`) |
| **Can Staging Key Leak to Prod?** | **Impossible** — enforced by `#[cfg(not(debug_assertions))]` + release unit test `production_mode_never_inherits_staging_keys` | N/A |
| **App Data / License State Path** | `%LOCALAPPDATA%\com.stockstudiopro.desktop\license-state.json` | Isolated when launched with custom `$env:LOCALAPPDATA` (or `$env:STOCKSTUDIO_NMH_STATE_PATH` in debug NMH, `host.rs:46-52`) |
| **Windows Credential Manager** | Service `StockStudioPro` (`lib.rs:15`) | Shares service `StockStudioPro` per-user (safe while no production license is activated on this dev machine; deactivate after staging test to leave clean) |
| **Chrome Extension ID** | `ejcjoljemplfeenipjehlhhclbkpialk` (unchanged) | `ejcjoljemplfeenipjehlhhclbkpialk` (unchanged) |
| **Chrome HKCU NMH Registry** | `HKCU\...\com.stockstudiopro.license` → `C:\Users\ok\AppData\Local\StockStudio Pro\native-messaging\com.stockstudiopro.license.json` (**UNTOUCHED**) | **Option 1 (Zero Registry Touch):** Probe `src-tauri\target\debug\stockstudio-nmh.exe` directly via framed stdio.<br>**Option 2 (Live Chrome UI):** Temporarily point HKCU default value to a local staging manifest JSON pointing to `src-tauri\target\debug\stockstudio-nmh.exe`, then restore the production path immediately after testing. |

### 2.2 Exact Files / Configuration Inspected (None Modified)
- `src-tauri/crates/stockstudio-license-core/src/config.rs` — `DEFAULT_DEV_API_BASE_URL`, `EMBEDDED_DEV_VERIFYING_KEYS`, `EMBEDDED_PROD_VERIFYING_KEYS`, `resolve_api_base_url`, `resolve_verifying_keys`
- `src-tauri/crates/stockstudio-license-core/src/lib.rs` — `KEYRING_SERVICE = "StockStudioPro"`, `PRODUCT_DESKTOP`, `PRODUCT_VECTORIZER_EXTENSION`
- `src-tauri/crates/stockstudio-nmh/src/host.rs` — `default_desktop_state_path()` (supports `STOCKSTUDIO_NMH_STATE_PATH` in debug builds only), `KeyringSecretStore`, `handle_request_json()`
- `src-tauri/tauri.conf.json` — Production bundle & updater config (unchanged)
- `workers/license-api/staging-test-license.json` — Existing staging test license (`lic_01M7XGXW6QFKXY6ERGWBSB1778`, `sspro-ed25519-staging-01`, no `vectorizer_extension` entitlement)

---

## 3. Phase C — Scenario B Execution Procedure (Ready When Authorized)

**Goal:** Activate `lic_01M7XGXW6QFKXY6ERGWBSB1778` (staging, Desktop-only) → Desktop authorized, Extension denied (`PRODUCT_NOT_ENTITLED`), NMH returns sanitized JSON only.

1. **Confirm Production App Is Closed** (so `StockStudio Pro.exe` does not contend on `license-state.json`).
2. **Launch Isolated Staging Desktop:**
   ```powershell
   npm run tauri dev
   ```
   *(Automatically connects to `https://stockstudio-pro-license-api-staging.dekadk00.workers.dev` and verifies `sspro-ed25519-staging-01` without touching `C:\Users\ok\AppData\Local\StockStudio Pro\`.)*
3. **Activate Staging License in Desktop UI:**
   - Enter the staging key from `workers/license-api/staging-test-license.json` (locally only; never paste into logs/chat).
   - Verify Desktop displays **Active** (`Lifetime`) and unlocks Desktop workspace.
4. **Verify Staging NMH Verdict (Zero Registry Mutation or Live Chrome):**
   - **Direct framed-stdio check against `src-tauri\target\debug\stockstudio-nmh.exe`** (or temporarily point `HKCU\...\com.stockstudiopro.license` to a staging manifest JSON pointing at `src-tauri\target\debug\stockstudio-nmh.exe` for live Chrome DevTools / popup verification):
     - Request: `{"request_id":"scenario_b_01","command":"get_license_status","product":"vectorizer_extension"}`
     - Expected sanitized response:
       - `authorized: false`
       - `license_status: "active"`
       - `plan_name: "Lifetime"`
       - `products: ["desktop"]` (no `"vectorizer_extension"`)
       - `error_code: "PRODUCT_NOT_ENTITLED"`
       - **Zero** secret fields (`license_key`, `activation_token`, `lease_token`, `device_fingerprint` absent).
5. **Cleanup After Test:** Deactivate the staging license inside the staging Desktop UI (frees the staging device slot and clears local state), and if HKCU registry was temporarily swapped for live Chrome testing, restore it to `C:\Users\ok\AppData\Local\StockStudio Pro\native-messaging\com.stockstudiopro.license.json`.

---

## 4. Phase D — Scenario A License Requirements (Staging Only — Do Not Issue Yet)

To execute **Scenario A** (Desktop + Extension both authorized), obtain a **staging-only** test license whose `entitlements.products` includes both `"desktop"` and `"vectorizer_extension"` via the **staging** Admin API (`https://stockstudio-pro-license-api-staging.dekadk00.workers.dev`) using a **staging-only** admin token (never the production Super Admin Key):

- **Option A1 (Create New Staging Test License):**
  - Endpoint: `POST https://stockstudio-pro-license-api-staging.dekadk00.workers.dev/v1/admin/licenses`
  - Headers: `Authorization: Bearer <STAGING_ADMIN_TOKEN>`, `Idempotency-Key: <unique-uuid>`, `Content-Type: application/json`
  - Body:
    ```json
    {
      "plan_code": "lifetime",
      "plan_name": "Lifetime",
      "license_type": "perpetual",
      "device_limit": 2,
      "customer_email": "staging-unified-test@stockstudiopro.local",
      "entitlements": {
        "products": ["desktop", "vectorizer_extension"]
      }
    }
    ```
- **Option A2 (Update Existing Staging License `lic_01M7XGXW6QFKXY6ERGWBSB1778` After Scenario B):**
  - Endpoint: `PATCH https://stockstudio-pro-license-api-staging.dekadk00.workers.dev/v1/admin/licenses/lic_01M7XGXW6QFKXY6ERGWBSB1778`
  - Body: `{ "entitlements": { "products": ["desktop", "vectorizer_extension"] } }`
  - Then re-validate/re-activate in staging Desktop so a fresh staging lease with both products is issued.

---

## 5. Phase E — Local Validation Results

| Validation Check | Result | Details |
|---|---|---|
| Build isolated debug staging NMH (`cargo build -p stockstudio-nmh --bin stockstudio-nmh`) | **PASS** | Built `src-tauri\target\debug\stockstudio-nmh.exe` (`1,485,824` bytes) in `5.14s` with `debug_assertions` (`sspro-ed25519-staging-01`) |
| `stockstudio-license-core` debug tests | **PASS** | `7/7` passed (including `production_mode_never_inherits_staging_keys`) |
| `stockstudio-license-core` release tests | **PASS** | `8/8` passed (including `production_mode_never_inherits_staging_keys` and `release_build_embeds_verified_production_ed25519_key`) |
| `stockstudio-nmh` tests | **PASS** | `5/5` passed |
| Installed production v0.2.0 app untouched | **PASS** | `C:\Users\ok\AppData\Local\StockStudio Pro\stockstudio-nmh.exe` unchanged (`797,184` bytes, `2026-11-22 12:11:20`) |
| HKCU Native Messaging Host registry untouched | **PASS** | Still points to `C:\Users\ok\AppData\Local\StockStudio Pro\native-messaging\com.stockstudiopro.license.json` |
| Git & production config untouched | **PASS** | Branch `main`, HEAD `37c9df9cd259fffccd9c54f135a1060226af7f10`, `0` staged, `0` modified tracked files |

---

## 6. Remaining Blockers / Limitations

1. **Shared Credential Manager Service Name (`StockStudioPro`):** Debug and release builds share the per-user Windows Credential Manager service name `StockStudioPro` (`lib.rs:15`). This is safe on this dev workstation because no production license is currently activated, provided the staging test license is deactivated afterward.
2. **Single Chrome Native Host Registry Pointer:** Chrome resolves `com.stockstudiopro.license` from one HKCU key. Live Chrome browser testing against staging requires a temporary, reversible HKCU swap to a staging manifest JSON pointing to `src-tauri\target\debug\stockstudio-nmh.exe` (while framed-stdio verification requires zero registry changes).
3. **Scenario A Entitlement:** Still requires issuing or patching a staging test license with `entitlements.products: ["desktop", "vectorizer_extension"]` in a future authorized step.

---

## 7. Restrictions Confirmed

- No license activated or issued.
- No production installation, registry, source file, secret, Worker, or D1 modified.
- No commit, push, or release performed.
