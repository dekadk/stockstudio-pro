# TASK G-G3.2C.3 — Chrome Extension Path Mismatch Diagnosis & Fix Report

**Project:** StockStudio Pro  
**Workflow Run Diagnosed:** GitHub Actions Run `#2` — `CI Windows Build (No Release)` (`.github/workflows/ci-windows-build.yml`), Gate 5  
**Reported Error:** `Error: Cannot find module 'chrome-extension\vectorize-ai-download\background\license-client.js'`  
**Caller:** `scripts/test-extension-license-client.mjs`  
**Date:** 2026-11-22  
**Status:** **PASS — ROOT CAUSE REPRODUCED, MINIMAL FIX APPLIED, LOCAL VALIDATION PASSED**

---

## 1. Actual Chrome Extension Structure

The Chrome Extension directory `chrome-extension/vectorize-ai-download/` is intact (**15** files) and `background/license-client.js` **exists at its expected path**:

- **Actual License Client Path:** `chrome-extension/vectorize-ai-download/background/license-client.js`
- **Manifest:** `chrome-extension/vectorize-ai-download/manifest.json` (pinned Extension ID `ejcjoljemplfeenipjehlhhclbkpialk`, `nativeMessaging` permission intact)
- **Full File List:** `Design.md`, `manifest.json`, `README.md`, `background/license-client.js`, `background/service-worker.js`, `content/content.css`, `content/content.js`, `icons/icon16.png`, `icons/icon32.png`, `icons/icon48.png`, `icons/icon128.png`, `injected/inject.js`, `popup/popup.css`, `popup/popup.html`, `popup/popup.js`.

---

## 2. Root Cause

The failure was a **Node.js CommonJS `require()` relative-path resolution bug** when `STOCKSTUDIO_EXTENSION_DIR` is set to a relative path:

1. Locally, `STOCKSTUDIO_EXTENSION_DIR` was unset, so `EXT_DIR` fell back to `path.join(REPO_ROOT, "chrome-extension", "vectorize-ai-download")` — an **absolute** path.
2. In GitHub Actions (`.github/workflows/ci-windows-build.yml` and `.github/workflows/release.yml`), Gates 5 and 6 set:
   ```yaml
   STOCKSTUDIO_EXTENSION_DIR: ${{ vars.STOCKSTUDIO_EXTENSION_DIR || 'chrome-extension/vectorize-ai-download' }}
   ```
   which is a **relative** path without a leading `./`.
3. `scripts/test-extension-license-client.mjs` (line 32) called:
   ```js
   const licenseClient = require(path.join(EXT_DIR, "background", "license-client.js"))
   ```
   With `EXT_DIR = "chrome-extension/vectorize-ai-download"`, `path.join(...)` produced `'chrome-extension\vectorize-ai-download\background\license-client.js'`. Because this string is neither absolute nor prefixed with `./` or `../`, Node's CJS resolver treated it as a **bare `node_modules` package specifier** instead of a filesystem path and threw `MODULE_NOT_FOUND`.
4. **Reproduced locally:** Setting `$env:STOCKSTUDIO_EXTENSION_DIR = "chrome-extension/vectorize-ai-download"` and running `node scripts/test-extension-license-client.mjs` reproduced the exact error (`Error: Cannot find module 'chrome-extension\vectorize-ai-download\background\license-client.js'`, exit code `1`).
5. **Identical latent bug in Gate 6:** `scripts/test-e2e-unified-licensing.mjs` (lines 21–27) had the exact same `EXT_DIR` + `require(path.join(EXT_DIR, ...))` pattern and would have failed immediately in Gate 6 once Gate 5 passed.

---

## 3. Minimal Fix Applied

Resolved `STOCKSTUDIO_EXTENSION_DIR` against `REPO_ROOT` using `path.resolve(REPO_ROOT, rawExtDir)` in both test scripts:

- **`scripts/test-extension-license-client.mjs`** (lines 27–30)
- **`scripts/test-e2e-unified-licensing.mjs`** (lines 21–24)

```js
const rawExtDir = process.env.STOCKSTUDIO_EXTENSION_DIR?.trim()
const EXT_DIR = rawExtDir
  ? path.resolve(REPO_ROOT, rawExtDir)
  : path.join(REPO_ROOT, "chrome-extension", "vectorize-ai-download")
```

### Why This Fix Is Correct
- `path.resolve(REPO_ROOT, rawExtDir)` produces an absolute path for **relative** inputs (such as CI's `chrome-extension/vectorize-ai-download`) while returning **absolute** inputs unchanged (if a custom `vars.STOCKSTUDIO_EXTENSION_DIR` is configured).
- Preserves the existing Chrome Extension architecture, pinned Extension ID (`ejcjoljemplfeenipjehlhhclbkpialk`), all license validation behavior, and all Gate 5 & Gate 6 checks without modifying workflows or duplicating files.

---

## 4. Local Validation Results

| Validation Check | Result | Details |
|---|---|---|
| Chrome Extension static validation | **PASS** | `manifest.json` JSON parse + `node --check` on all 5 MV3 JS files (`background/license-client.js`, `background/service-worker.js`, `content/content.js`, `injected/inject.js`, `popup/popup.js`) |
| **CI Mode** (`STOCKSTUDIO_EXTENSION_DIR="chrome-extension/vectorize-ai-download"`) — Extension License Client | **PASS** | All **7/7** tests executed and passed (`ALL_PHASE_4_EXTENSION_TESTS_PASSED`), confirming `background/license-client.js` was loaded and tested |
| **CI Mode** (`STOCKSTUDIO_EXTENSION_DIR="chrome-extension/vectorize-ai-download"`) — Unified Licensing E2E | **PASS** | `ALL_TASK_GF_E2E_CHECKS_PASSED` |
| **Unset `STOCKSTUDIO_EXTENSION_DIR`** (default fallback) | **PASS** | All **7/7** tests passed |
| **Absolute `STOCKSTUDIO_EXTENSION_DIR`** | **PASS** | All **7/7** tests passed |

---

## 5. Files Changed & Git State

- **Branch:** `main`
- **HEAD:** `725b3e2f80d8e24d07ea194dc87e8f52f03f217b` (unchanged)
- **Staged files:** `0`
- **Modified tracked files (`2` files, `+8 / -6` lines):**
  - `scripts/test-extension-license-client.mjs`
  - `scripts/test-e2e-unified-licensing.mjs`
- **Untracked internal report:** `docs/release/G-G3.2C.3-extension-path-fix-report.md`

No commit, push, GitHub Actions rerun, tag, release, or production infrastructure change was performed.
