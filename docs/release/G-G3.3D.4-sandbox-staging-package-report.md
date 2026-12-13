# TASK G-G3.3D.4 — Portable Windows Sandbox Staging Package Report

**Project:** StockStudio Pro v0.2.0  
**Package Location:** `E:\2. Microstock\TOOL\flowpilot-main\flowpilot-main\dist-staging-sandbox\stockstudio-pro-v0.2.0-staging-sandbox\`  
**Windows Sandbox Launcher:** `E:\2. Microstock\TOOL\flowpilot-main\flowpilot-main\dist-staging-sandbox\StockStudioPro-Staging.wsb`  
**Date:** 2026-11-22  
**Status:** **PASS — SELF-CONTAINED STAGING SANDBOX PACKAGE BUILT, AUDITED & READY**

---

## 1. Binary & Security Verification Results

Both staging binaries were compiled fresh in `debug` (`debug_assertions`) mode and audited at the binary level:

| Binary | Build Profile | Size | SHA-256 | Staging KID (`sspro-ed25519-staging-01`) | Staging API URL (`stockstudio-pro-license-api-staging.dekadk00.workers.dev`) | Production Key / URL Present? | Dynamic VC++ CRT DLLs |
|---|---|---:|---|:---:|:---:|:---:|---|
| `stockstudio-pro.exe` | `debug` + `--features custom-protocol` (embeds `dist/` frontend) | `22,703,104` bytes | `07D787C4323D35D8CF34D31E5EF9EC37EE2B9CB4BCE398AB56F0511B820810B5` | **YES** | **YES** | **NO (`0`)** | `VCRUNTIME140.dll`, `VCRUNTIME140_1.dll` |
| `stockstudio-nmh.exe` | `debug` + `-C target-feature=+crt-static` | `1,567,232` bytes | `1FEEBBC39CEB6A170E5E62D73C04C44589FDB91772E3B66A3025A24CD59410B1` | **YES** | N/A (offline verifier by design) | **NO (`0`)** | **None (`0`, 5 pure Windows OS DLLs)** |

### Security & Exclusion Audit
- **Production signing keys (`sspro-ed25519-prod-01`), production credentials, or production license data in package:** **`0`**
- **Secret files (`.key`, `.pem`, `.dev.vars`, `staging-test-license.json`, `bootstrap-*.json`, `.env`) in package:** **`0`**
- **Installed host production app (`C:\Users\ok\AppData\Local\StockStudio Pro\`) & HKCU registry:** **100% UNTOUCHED**
- **Git state:** `main` @ `37c9df9cd259fffccd9c54f135a1060226af7f10`, `0` staged, `0` modified tracked files.

---

## 2. Package Contents (`20` files)

Location: `E:\2. Microstock\TOOL\flowpilot-main\flowpilot-main\dist-staging-sandbox\stockstudio-pro-v0.2.0-staging-sandbox\`

- `stockstudio-pro.exe` — Standalone staging Desktop binary (embeds built frontend via `custom-protocol` — no Node.js or Vite server required inside Sandbox)
- `stockstudio-nmh.exe` — Static-CRT staging Native Messaging Host binary
- `chrome-extension\vectorize-ai-download\` — Complete unpacked MV3 Chrome Extension (`15` files, pinned Extension ID `ejcjoljemplfeenipjehlhhclbkpialk`)
- `setup-sandbox-staging.ps1` — In-sandbox setup script (includes a safety prompt if accidentally run outside Windows Sandbox `WDAGUtilityAccount`; copies binaries to `%LOCALAPPDATA%\StockStudioPro-Staging\`, writes `com.stockstudiopro.license.json`, and registers `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.stockstudiopro.license` inside Sandbox)
- `cleanup-sandbox-staging.ps1` — In-sandbox reset/cleanup script (clears staging dir, `%LOCALAPPDATA%\com.stockstudiopro.desktop`, HKCU NMH key, and `StockStudioPro` Credential Manager targets inside Sandbox)
- `README-SANDBOX.txt` — Quick reference instructions
- **Launcher:** `E:\2. Microstock\TOOL\flowpilot-main\flowpilot-main\dist-staging-sandbox\StockStudioPro-Staging.wsb` — Maps the package folder **Read-Only** (`<ReadOnly>true</ReadOnly>`) to `C:\Users\WDAGUtilityAccount\Desktop\StockStudioStaging` with `<Networking>Enable</Networking>`

---

## 3. Runtime Dependencies Inside Clean Windows Sandbox

1. **Microsoft Visual C++ 2015–2022 Redistributable (x64)** — required by `stockstudio-pro.exe` (`VCRUNTIME140.dll`, `VCRUNTIME140_1.dll`) if not present in the Sandbox image. *(Note: `stockstudio-nmh.exe` is statically linked and requires zero VC++ runtime.)*
2. **Microsoft Edge WebView2 Runtime** — pre-installed on Windows 11 Sandbox (Evergreen Bootstrapper if absent).
3. **Google Chrome** — required inside Sandbox to load the unpacked Chrome Extension and test `com.stockstudiopro.license` Native Messaging.

---

## 4. Transfer, Installation & Launch Procedure (Windows Sandbox)

1. **Transfer / Launch Sandbox (Read-Only Mapped Folder):**
   - Double-click `E:\2. Microstock\TOOL\flowpilot-main\flowpilot-main\dist-staging-sandbox\StockStudioPro-Staging.wsb` on the host.
   - Windows Sandbox boots cleanly with the package mapped **Read-Only** at `C:\Users\WDAGUtilityAccount\Desktop\StockStudioStaging`.
   - *(Alternatively, if starting Windows Sandbox manually, copy the folder `stockstudio-pro-v0.2.0-staging-sandbox` onto the Sandbox Desktop.)*
2. **Run Sandbox Setup (Inside Windows Sandbox PowerShell):**
   ```powershell
   powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\Desktop\StockStudioStaging\setup-sandbox-staging.ps1"
   ```
3. **Install Prerequisites Inside Sandbox (if not already present):**
   - Install Google Chrome (and VC++ 2015–2022 x64 Redistributable if `stockstudio-pro.exe` reports missing `VCRUNTIME140.dll`).
4. **Load Unpacked Chrome Extension Inside Sandbox:**
   - Open Chrome → `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select `C:\Users\WDAGUtilityAccount\Desktop\StockStudioStaging\chrome-extension\vectorize-ai-download`.
   - Confirm Extension ID is `ejcjoljemplfeenipjehlhhclbkpialk`.
5. **Launch Staging Desktop Inside Sandbox:**
   ```powershell
   & "$env:LOCALAPPDATA\StockStudioPro-Staging\stockstudio-pro.exe"
   ```
6. **Verify Baseline NMH Round-Trip (Extension Service Worker DevTools inside Sandbox):**
   ```js
   chrome.runtime.sendNativeMessage(
     'com.stockstudiopro.license',
     { request_id: 'sandbox_base_01', command: 'get_license_status', product: 'vectorizer_extension' },
     (r) => console.log('Sandbox NMH:', r, 'err:', chrome.runtime.lastError)
   );
   ```

---

## 5. Cleanup Procedure

- **Full Automatic Teardown:** Close the Windows Sandbox window — Windows automatically discards all files, registry keys, Chrome profile data, and Credential Manager entries inside Sandbox.
- **Reset Between Scenarios Inside Sandbox:** Run:
  ```powershell
  powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\Desktop\StockStudioStaging\cleanup-sandbox-staging.ps1"
  ```
- **Remove Host Staging Package (Optional After Testing):** Delete `E:\2. Microstock\TOOL\flowpilot-main\flowpilot-main\dist-staging-sandbox\` on the host.

---

## 6. Restrictions Confirmed

- No commit or push performed.
- No license activated or issued.
- No production installation, registry, credentials, or Cloudflare/D1 infrastructure modified.
