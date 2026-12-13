# TASK G-G3.3C.1 — Installed Native Messaging Host Diagnostic Report

**Project:** StockStudio Pro v0.2.0  
**Chrome Extension:** Vectorize.ai Download (`ejcjoljemplfeenipjehlhhclbkpialk`)  
**Diagnostic Mode:** Strictly Read-Only (no code, installer, registry, or license changes)  
**Date:** 2026-11-22  
**Status:** **ROOT CAUSE IDENTIFIED — INSTALLATION & REGISTRATION HEALTHY (INCORRECT HOST NAME USED IN MANUAL TEST)**

---

## 1. Executive Summary

The StockStudio Pro v0.2.0 Windows NSIS installer registered the Native Messaging Host **correctly and completely**.

The `Specified native messaging host not found.` error occurred **solely because the manual DevTools test used the guessed host name `com.stockstudio.pro`**. The actual configured and registered host name is **`com.stockstudiopro.license`**.

No application, extension, installer, or Windows Registry fixes are required.

---

## 2. Phase A — Source Configuration

| Component | Source File | Configured Value |
|---|---|---|
| **Native Host Name (NSIS)** | `src-tauri/installer-hooks.nsh:3` | `com.stockstudiopro.license` |
| **Registry Key (NSIS)** | `src-tauri/installer-hooks.nsh:4, 53` | `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.stockstudiopro.license` |
| **Native Host Name (Extension)** | `chrome-extension/vectorize-ai-download/background/license-client.js:19` | `com.stockstudiopro.license` |
| **Template Manifest Name** | `src-tauri/native-messaging/com.stockstudiopro.license.template.json:2` | `com.stockstudiopro.license` |
| **Pinned Extension ID** | `src-tauri/native-messaging/extension-id.nsh:2` | `ejcjoljemplfeenipjehlhhclbkpialk` |
| **Allowed Origin** | `src-tauri/installer-hooks.nsh:48` | `chrome-extension://ejcjoljemplfeenipjehlhhclbkpialk/` |
| **Protocol Command & Product** | `src-tauri/crates/stockstudio-nmh/src/protocol.rs` & `license-client.js:20-21` | `command: "get_license_status"`, `product: "vectorizer_extension"`, `request_id: "<alphanumeric/._->"` |

---

## 3. Phase B — Installed Windows Configuration (Read-Only Inspection)

| Check | Expected | Observed on Installed System | Result |
|---|---|---|---|
| `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.stockstudiopro.license` | Exists | **Exists (`True`)** | **PASS** |
| `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.stockstudio.pro` | Not used | Does not exist (`False`) | Expected |
| Registry `(default)` manifest path | `$INSTDIR\native-messaging\com.stockstudiopro.license.json` | `C:\Users\ok\AppData\Local\StockStudio Pro\native-messaging\com.stockstudiopro.license.json` | **PASS** |
| Manifest file exists & valid JSON | Exists, valid JSON | **Exists (`True`)**, **Valid JSON (`True`)** | **PASS** |
| Manifest `name` | `com.stockstudiopro.license` | `com.stockstudiopro.license` | **PASS** |
| Manifest `type` | `stdio` | `stdio` | **PASS** |
| Manifest `path` | `$INSTDIR\stockstudio-nmh.exe` | `C:\Users\ok\AppData\Local\StockStudio Pro\stockstudio-nmh.exe` | **PASS** |
| NMH executable exists | Exists | **Exists (`True`)** (`797,184` bytes, built `2026-11-22 12:11:20`) | **PASS** |
| Manifest `allowed_origins` | `chrome-extension://ejcjoljemplfeenipjehlhhclbkpialk/` | `["chrome-extension://ejcjoljemplfeenipjehlhhclbkpialk/"]` | **PASS** |
| `HKLM` registration | Not required (per-user HKCU install) | Not present (`False`) | Expected |

### Installed Manifest JSON (`com.stockstudiopro.license.json`)
```json
{
  "name": "com.stockstudiopro.license",
  "description": "StockStudio Pro Unified License Verification Host",
  "path": "C:\\Users\\ok\\AppData\\Local\\StockStudio Pro\\stockstudio-nmh.exe",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://ejcjoljemplfeenipjehlhhclbkpialk/"
  ]
}
```

---

## 4. Phase C — Root Cause & Recommended Minimal Correction

- **Root Cause:** **Incorrect host name in the manual DevTools test** (`com.stockstudio.pro` instead of `com.stockstudiopro.license`). Every installed component (HKCU registry key, manifest JSON, JSON-escaped path, `stockstudio-nmh.exe` binary, and `allowed_origins`) matches the source configuration exactly.
- **Recommended Minimal Correction:** No code, installer, or registry modification is needed. Re-run the manual DevTools test inside the `Vectorize.ai Download` extension's Service Worker DevTools console using the actual host name and request schema:

```js
chrome.runtime.sendNativeMessage(
  'com.stockstudiopro.license',
  {
    request_id: 'devtools_test_01',
    command: 'get_license_status',
    product: 'vectorizer_extension'
  },
  (resp) => console.log('NMH response:', resp, 'lastError:', chrome.runtime.lastError)
);
```

*(With no active desktop license on the machine, a healthy round-trip returns a sanitized JSON verdict with `request_id: "devtools_test_01"`, `authorized: false`, and `error_code: "NOT_ACTIVATED"`, with `chrome.runtime.lastError` undefined.)*

---

## 5. Restrictions Confirmed

- Strictly read-only diagnostic: no reinstall, no registry edits, no source file modifications, no license activation, no commits, and no pushes were performed.
