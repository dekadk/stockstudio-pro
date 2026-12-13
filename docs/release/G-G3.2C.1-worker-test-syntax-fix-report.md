# TASK G-G3.2C.1 — Worker Test Syntax Error Diagnosis & Fix Report

**Project:** StockStudio Pro  
**Workflow Run Diagnosed:** GitHub Actions Run `#1` (`44984435048`) — `CI Windows Build (No Release)` (`.github/workflows/ci-windows-build.yml`), Gate 4  
**Reported Error:** `SyntaxError: Invalid or unexpected token` at `workers/license-api/tests/production-scripts.test.ts` line 2, column 31  
**Date:** 2026-11-22  
**Status:** **PASS — ROOT CAUSE REPRODUCED, MINIMAL FIX APPLIED, LOCAL VALIDATION PASSED**

---

## 1. Root Cause Analysis

`workers/license-api/tests/production-scripts.test.ts` itself had **zero** syntax or encoding errors (local copy and Git `HEAD` blob `6cc58dc6` were byte-for-byte identical).

The failure was caused by a **CRLF (`\r\n`) + Shebang (`#!/usr/bin/env node`) bug in Vite `5.4.21` SSR transform** triggered specifically on GitHub Actions `windows-latest`:

1. **Line Ending Difference (Local LF vs. GitHub Actions Windows CRLF):**
   - Locally, `workers/license-api/scripts/bootstrap-production.mjs` and `workers/license-api/scripts/migrate-production.mjs` were saved with **LF (`\n`)** line endings.
   - On GitHub Actions `windows-latest`, `actions/checkout@v4` checks out tracked text files with **CRLF (`\r\n`)** line endings (`core.autocrlf = true`).
2. **Exact Vite `5.4.21` SSR Transform Bug (`vite/dist/node/chunks/dep-BK3b2jBa.js:52411`):**
   - Vite's `ssrTransform` skips leading shebangs before hoisting SSR imports using:
     ```js
     const hashbangRE = /^#!.*\n/;
     const hoistIndex = hashbangRE.exec(code)?.[0].length ?? 0;
     ```
   - In JavaScript regex, `.` does **not** match `\r`. When `bootstrap-production.mjs` starts with `#!/usr/bin/env node\r\n`, `hashbangRE.exec(code)` returns **`null`**, so `hoistIndex` becomes `0`.
   - Vite then hoists the 5 `const __vite_ssr_import_*__ = await __vite_ssr_import__(...)` lines **above** `#!/usr/bin/env node`, pushing the `#!` shebang down to **line 6**:
     ```js
     L1: const __vite_ssr_import_0__ = await __vite_ssr_import__("node:child_process", ...);
     ...
     L5: const __vite_ssr_import_4__ = await __vite_ssr_import__("node:crypto", ...);
     L6: #!/usr/bin/env node
     ```
   - `vite-node/dist/client.mjs:379` only strips a shebang at start-of-file (`/^#!.*/`), leaving `#!/usr/bin/env node` on line 6 intact.
   - When Node.js compiles the transformed module via `AsyncFunction`, it throws **`SyntaxError: Invalid or unexpected token`** on `#!`, and the stack frame points to **line 2, column 31** of the SSR-transformed `production-scripts.test.ts`:
     ```js
     L2: const __vite_ssr_import_1__ = await __vite_ssr_import__("/scripts/bootstrap-production.mjs", ...);
                                       ^ (col 31)
     ```
3. **Reproduction Verified Locally:** Running `server.ssrTransform` + `vite-node`'s shebang strip + `new AsyncFunction(...)` against a CRLF copy of `bootstrap-production.mjs` reproduced the exact error: `SyntaxError: Invalid or unexpected token`.
4. **Identical Latent Bug in Sibling Script:** `workers/license-api/scripts/migrate-production.mjs` (imported on line 3 of `production-scripts.test.ts`) also began with `#!/usr/bin/env node` and exhibited the exact same CRLF failure.

---

## 2. Minimal Fix Applied

Both operational scripts are always invoked explicitly via Node (`npm run prod:bootstrap` → `node scripts/bootstrap-production.mjs`, `npm run db:migrate:prod` → `node scripts/migrate-production.mjs`) and never executed directly via Unix shebang. Removing the unnecessary `#!/usr/bin/env node` line eliminates the Vite CRLF shebang bug permanently across both LF and CRLF checkouts without altering any runtime or test logic.

### Exact Files & Lines Changed

1. **`workers/license-api/scripts/bootstrap-production.mjs` — Line 1 (`-1` line)**
   - **Before:** Line 1 was `#!/usr/bin/env node` followed by the `// ===...` header comment.
   - **After:** Line 1 removed; file starts cleanly with the `// ===...` header comment.
2. **`workers/license-api/scripts/migrate-production.mjs` — Line 1 (`-1` line)**
   - **Before:** Line 1 was `#!/usr/bin/env node` followed by the `// ===...` header comment.
   - **After:** Line 1 removed; file starts cleanly with the `// ===...` header comment.

Zero changes to `production-scripts.test.ts`, production Worker source (`workers/license-api/src/*`), workflows, or application code.

---

## 3. Local Validation Results

| Check | Result | Details |
|---|---|---|
| CRLF Vite `ssrTransform` + `AsyncFunction` reproduction test | **PASS** | Both `scripts/bootstrap-production.mjs` and `scripts/migrate-production.mjs` compiled cleanly after converting to `\r\n` |
| Worker API Typecheck (`npm --prefix workers/license-api run typecheck`) | **PASS** | `tsc --noEmit` exited `0` |
| Worker API Vitest (`npm --prefix workers/license-api test -- --reporter=verbose`) | **PASS** | `2/2` test files, **`18/18` tests executed and passed** (`6/6` in `tests/production-scripts.test.ts`, `12/12` in `tests/license-api.test.ts`) |
| Chrome Extension License Client Tests (`scripts/test-extension-license-client.mjs`) | **PASS** | `7/7` PASS (`ALL_PHASE_4_EXTENSION_TESTS_PASSED`) |
| Unified Licensing E2E Tests (`scripts/test-e2e-unified-licensing.mjs`) | **PASS** | `ALL_TASK_GF_E2E_CHECKS_PASSED` |

### Executed `production-scripts.test.ts` Cases (Confirmed Not Skipped)
1. `✓ 1. Aborts before uploading any secrets when D1 already contains signing_keys`
2. `✓ 2. Aborts before uploading any secrets when D1 contains admin_api_keys or licenses`
3. `✓ 3. Aborts before uploading when ANY protected production secret already exists`
4. `✓ 4. Handles partial upload failure safely and blocks rerun from overwriting uploaded secrets`
5. `✓ 5. Never leaks secrets in logs or errors and produces a decryptable AES-256-GCM recovery bundle`
6. `✓ 6. Rejects placeholder, staging, dev, wrong confirmation ID, and wrong environment arguments`

---

## 4. Files Modified & Git State

- **Branch:** `main`
- **HEAD:** `f031522fc39ffc1a8543ed524c5b49503b6e3a96` (unchanged)
- **Staged files:** `0`
- **Modified tracked files (`2` files, `-2` lines total):**
  - `workers/license-api/scripts/bootstrap-production.mjs`
  - `workers/license-api/scripts/migrate-production.mjs`
- **Untracked internal report:** `docs/release/G-G3.2C.1-worker-test-syntax-fix-report.md`

No commit, push, GitHub Actions rerun, tag, release, or production infrastructure change was performed.
