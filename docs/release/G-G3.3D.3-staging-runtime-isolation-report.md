# TASK G-G3.3D.3 — Staging Runtime Isolation & Native Host Routing Report

**Project:** StockStudio Pro v0.2.0  
**Mode:** Strictly Read-Only Diagnostic (no activation, no registry/credential/code/infrastructure changes)  
**Date:** 2026-11-22  
**Safety Verdict:** **STOP — CREDENTIAL & LICENSE-STATE ISOLATION CANNOT BE GUARANTEED ON THE SAME WINDOWS USER PROFILE**

---

## 1. Executive Summary

A read-only audit of the actual Rust Desktop (`src-tauri/src/license_store.rs`), Shared Core (`src-tauri/crates/stockstudio-license-core/src/lib.rs`), Native Messaging Host (`src-tauri/crates/stockstudio-nmh/src/host.rs`), and current Windows user profile confirms that **staging (debug) and production (release) builds share the exact same Windows Credential Manager targets, license state file, and application data directory**:

| Isolation Surface | Shared Between Staging & Production? | Current Host State | Isolation Verdict |
|---|:---:|---|---|
| **Windows Credential Manager Target (`KEYRING_SERVICE`)** | **YES — SHARED (`StockStudioPro`)** | All 4 entries exist (`device-id`, `activation-token`, `license-key`, `clock-anchor`) | **FAIL — NOT ISOLATED** |
| **License State File (`license-state.json`)** | **YES — SHARED** | Exists (`%LOCALAPPDATA%\com.stockstudiopro.desktop\license-state.json`, `2,049` bytes) | **FAIL — NOT ISOLATED** |
| **Application Identifier (`tauri.conf.json`)** | **YES — SHARED** | `com.stockstudiopro.desktop` | **FAIL — NOT ISOLATED** |
| **Cache & Profile Directories** | **YES — SHARED** | `EBWebView`, `webview-profiles`, `vectorizer-profile`, `accounts.json`, `downloads.json` | **FAIL — NOT ISOLATED** |
| **Executable Install Path** | **NO — SEPARATE** | Prod: `C:\Users\ok\AppData\Local\StockStudio Pro\` vs Debug: `src-tauri\target\debug\` | **PASS** |
| **Ed25519 Verifying Keys & API URL** | **NO — SEPARATE** | Prod: `sspro-ed25519-prod-01` vs Debug: `sspro-ed25519-staging-01` + staging URL | **PASS** |
| **Chrome HKCU NMH Registry Entry** | **SINGLE POINTER** | Points to installed production manifest (`C:\Users\ok\AppData\Local\StockStudio Pro\native-messaging\com.stockstudiopro.license.json`) | **REQUIRES TEMP SWAP + ROLLBACK** |

Per Phase D safety criteria: **Because running staging Desktop on this Windows user profile WILL read and overwrite the shared `StockStudioPro` Credential Manager targets and `%LOCALAPPDATA%\com.stockstudiopro.desktop\license-state.json`, staging activation MUST NOT be run directly under the primary Windows user profile without an isolated boundary.**

---

## 2. Phase A — Credential & State Isolation Findings

1. **Windows Credential Manager (`KEYRING_SERVICE`):**
   - `src-tauri/crates/stockstudio-license-core/src/lib.rs:15` defines `pub const KEYRING_SERVICE: &str = "StockStudioPro";` unconditionally (not gated by `#[cfg(debug_assertions)]`).
   - Both `src-tauri/src/license_store.rs:96,105,110` and `src-tauri/crates/stockstudio-nmh/src/host.rs:21,30,35` store and read `device-id`, `license-key`, `activation-token`, and `clock-anchor` under `StockStudioPro`.
   - Read-only `cmdkey /list` (target names only, zero values accessed) confirms all 4 targets already exist on this user profile:
     - `LegacyGeneric:target=device-id.StockStudioPro`
     - `LegacyGeneric:target=activation-token.StockStudioPro`
     - `LegacyGeneric:target=license-key.StockStudioPro`
     - `LegacyGeneric:target=clock-anchor.StockStudioPro`
2. **License State & App Data Directory:**
   - `src-tauri/src/license_store.rs:135` resolves `BaseDirectory::AppLocalData` → `C:\Users\ok\AppData\Local\com.stockstudiopro.desktop\license-state.json`.
   - `src-tauri/crates/stockstudio-nmh/src/host.rs:54-61` resolves `%LOCALAPPDATA%\com.stockstudiopro.desktop\license-state.json` (with debug-only `STOCKSTUDIO_NMH_STATE_PATH` override).
   - `C:\Users\ok\AppData\Local\com.stockstudiopro.desktop\license-state.json` (`2,049` bytes, `2026-11-21 9:14:57 PM`) and user data (`accounts.json`, `downloads.json`, `EBWebView`, `webview-profiles`) already exist.
   - **Risk:** Launching staging Desktop (`npm run tauri dev`) under the same Windows user profile will directly read/overwrite `license-state.json` and the `StockStudioPro` Credential Manager entries.

---

## 3. Phase B — Native Messaging Host Routing

- **Current HKCU Registry Key:** `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.stockstudiopro.license`
- **Current Registry Value (Unchanged):** `C:\Users\ok\AppData\Local\StockStudio Pro\native-messaging\com.stockstudiopro.license.json`
- **Production NMH Executable:** `C:\Users\ok\AppData\Local\StockStudio Pro\stockstudio-nmh.exe` (`Exists: True`)
- **Debug/Staging NMH Executable:** `E:\2. Microstock\TOOL\flowpilot-main\flowpilot-main\src-tauri\target\debug\stockstudio-nmh.exe` (`Exists: True`)
- **Extension Native Host Name:** `com.stockstudiopro.license` (`chrome-extension/vectorize-ai-download/background/license-client.js:19`)

Because Chrome resolves `com.stockstudiopro.license` from that single HKCU key, routing live Chrome to the staging NMH requires a temporary, reversible manifest/registry redirect (only inside an isolated environment or with explicit rollback).

---

## 4. Recommended Safer Test Architectures (Phase D Stop Recommendation)

### Option 1 (Recommended — Strongest Isolation, Zero Code Changes): **Windows Sandbox**
- Launch a clean Windows Sandbox session (networking enabled, read-only folder mapping for staging binaries + extension).
- Inside Sandbox:
  - 100% fresh, isolated Windows Credential Manager (`StockStudioPro`).
  - 100% fresh `%LOCALAPPDATA%\com.stockstudiopro.desktop\`.
  - 100% fresh `HKCU\Software\Google\Chrome\NativeMessagingHosts\`.
  - Automatic full cleanup when Sandbox closes; host production app, credentials, and registry are **never touched**.

### Option 2 (Recommended for Full Interactive Chrome Testing, Zero Code Changes): **Dedicated Local Windows User Account (e.g., `StockStudioStaging`)**
- Because Windows Credential Manager (`StockStudioPro`), `%LOCALAPPDATA%\com.stockstudiopro.desktop\`, and `HKCU\Software\Google\Chrome\NativeMessagingHosts\` are all strictly per-user, running staging Desktop + staging NMH + Chrome Extension under a separate local Windows user account guarantees 100% OS-enforced isolation from the primary user's production install and credentials.

### Option 3 (Future Code Enhancement — If Side-by-Side Same-User Testing Is Required)
- Gate `KEYRING_SERVICE` and the default AppLocalData state directory on `#[cfg(debug_assertions)]` (e.g., `"StockStudioPro-Staging"` and `com.stockstudiopro.desktop.staging`) in both Desktop and NMH, while keeping release (`!debug_assertions`) 100% unchanged. *(Not implemented in this read-only task.)*

---

## 5. Phase C — Exact Operator Commands & Rollback Procedure (For Isolated Environment Only)

> **Important:** Execute these steps ONLY inside an isolated Windows Sandbox or dedicated local staging Windows user account — **NOT** on a Windows user profile that holds live production credentials.

### 5.1 Staging Runtime & NMH Routing Commands (Inside Isolated User / Sandbox)
1. **Start Staging Desktop (automatically uses `sspro-ed25519-staging-01` & staging API URL):**
   ```powershell
   npm run tauri dev
   ```
2. **Create Temporary Staging NMH Manifest (`$env:TEMP\com.stockstudiopro.license.staging.json`):**
   ```powershell
   $stagingNmh = "E:\2. Microstock\TOOL\flowpilot-main\flowpilot-main\src-tauri\target\debug\stockstudio-nmh.exe"
   $stagingManifest = Join-Path $env:TEMP "com.stockstudiopro.license.staging.json"
   @{
     name = "com.stockstudiopro.license"
     description = "StockStudio Pro Staging License Verification Host"
     path = $stagingNmh
     type = "stdio"
     allowed_origins = @("chrome-extension://ejcjoljemplfeenipjehlhhclbkpialk/")
   } | ConvertTo-Json | Set-Content -Path $stagingManifest -Encoding ascii
   ```
3. **Backup Current HKCU Value & Point to Staging Manifest:**
   ```powershell
   $regKey = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.stockstudiopro.license"
   $backupPath = (Get-ItemProperty -Path $regKey -ErrorAction SilentlyContinue).'(default)'
   Write-Output "Saved production manifest path: $backupPath"
   New-Item -Path $regKey -Force | Out-Null
   Set-ItemProperty -Path $regKey -Name "(default)" -Value $stagingManifest
   ```
4. **Verify Chrome Extension Communicates with Staging NMH (Extension Service Worker DevTools):**
   ```js
   chrome.runtime.sendNativeMessage(
     'com.stockstudiopro.license',
     { request_id: 'staging_route_01', command: 'get_license_status', product: 'vectorizer_extension' },
     (r) => console.log('Staging NMH response:', r, 'err:', chrome.runtime.lastError)
   );
   ```
   *(A staging-signed lease verified cleanly by `stockstudio-nmh.exe` confirms the staging binary is active, because the production release binary rejects `sspro-ed25519-staging-01`.)*

### 5.2 Exact Rollback Procedure (Restore Production NMH Registration)
```powershell
$regKey = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.stockstudiopro.license"
$prodManifest = "C:\Users\ok\AppData\Local\StockStudio Pro\native-messaging\com.stockstudiopro.license.json"
Set-ItemProperty -Path $regKey -Name "(default)" -Value $prodManifest
Remove-Item -Path (Join-Path $env:TEMP "com.stockstudiopro.license.staging.json") -Force -ErrorAction SilentlyContinue
# Verify rollback:
(Get-ItemProperty -Path $regKey).'(default)'
```

---

## 6. Remaining Risks & Safety Confirmation

- **Remaining Risk:** Running `npm run tauri dev` on the primary Windows user profile without Option 1, 2, or 3 will overwrite `StockStudioPro` Credential Manager targets and `%LOCALAPPDATA%\com.stockstudiopro.desktop\license-state.json`.
- **Restrictions Confirmed:** Strictly read-only diagnostic; no license activated, no Registry modified, no Credential Manager values accessed or changed, no source code modified, no production API contacted, no commit or push performed.
