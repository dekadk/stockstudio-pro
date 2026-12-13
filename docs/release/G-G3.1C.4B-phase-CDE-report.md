# TASK G-G3.1C.4B — Phase C, D & E Report: Updater Configuration & GitHub Actions Readiness

**Project:** StockStudio Pro (`0.2.0`)  
**Target Repository:** `https://github.com/dekadk/stockstudio-pro`  
**Final Verdict:** **`READY FOR OPERATOR SECRET CONFIGURATION`**

---

## 1. Phase C — Tauri Updater Configuration Changes

Updated ONLY `plugins.updater.pubkey` and `plugins.updater.endpoints` in `src-tauri/tauri.conf.json`:
- **`plugins.updater.pubkey`:** Replaced legacy Flowpilot key (`9883364C90076B4B`) with exact public key from `%USERPROFILE%\.tauri\stockstudio-pro-updater.key.pub` (Minisign Key ID **`161D6624BEE2416D`**).
- **`plugins.updater.endpoints`:** Updated from `https://github.com/masplangga/flowpilot/releases/latest/download/latest.json` to **`https://github.com/dekadk/stockstudio-pro/releases/latest/download/latest.json`**.
- All unrelated settings, formatting, and production license signing configuration (`sspro-ed25519-prod-01`) remain completely untouched. No private key was copied into the repository.

---

## 2. Phase D — Manual GitHub Actions Secrets Instructions (`PENDING_OPERATOR_ACTION`)

> **Status:** **`PENDING_OPERATOR_ACTION`** — No GitHub secrets were created automatically. Never paste either secret into Antigravity, ChatGPT, logs, or screenshots.

### Step-by-Step Setup in GitHub Web UI
1. Open **`https://github.com/dekadk/stockstudio-pro/settings/secrets/actions`** (or navigate to **Settings → Secrets and variables → Actions**).
2. Click **New repository secret** to add **`TAURI_SIGNING_PRIVATE_KEY`**:
   - **Name:** `TAURI_SIGNING_PRIVATE_KEY`
   - **How to copy the private key locally without printing it to screen/logs:** Run this one-liner in your local PowerShell to copy the file contents directly to your clipboard (nothing is printed to the terminal):
     ```powershell
     Get-Content -Raw "$env:USERPROFILE\.tauri\stockstudio-pro-updater.key" | Set-Clipboard
     ```
   - Paste directly into the GitHub **Secret** box, click **Add secret**, then immediately clear your clipboard (`Set-Clipboard ""`).
3. Click **New repository secret** to add **`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`**:
   - **Name:** `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
   - **Secret:** Type or paste your private updater key passphrase directly from your password vault, then click **Add secret** (and clear clipboard if pasted).

---

## 3. Phase E — Validation Results

| Check | Result | Actual Evidence |
| --- | :---: | :--- |
| `src-tauri/tauri.conf.json` JSON parse & endpoint check | **PASS** | `https://github.com/dekadk/stockstudio-pro/releases/latest/download/latest.json` (`flowpilot` absent: `False`) |
| Public key byte-for-byte match with `.key.pub` | **PASS** | Exact match (`True`); decoded minisign header: `untrusted comment: minisign public key: 161D6624BEE2416D` |
| `.github/workflows/release.yml` Gate 7 readiness guard | **PASS** | Gate 7 present (`True`); `tauri.conf.json` passes the `masplangga/flowpilot` check (`True`) |
| `npm run typecheck` | **PASS** | `tsc --noEmit --incremental false` exited `0` |
| `cargo check --workspace --manifest-path src-tauri/Cargo.toml` | **PASS** | `Finished dev profile` in `7.54s` (0 errors, 0 warnings) |

---

## 4. Backup & Operational Notes

- **Offline Backup Note:** The operator reported backing up the updater key to a local folder (`E:\2. Microstock\TOOL\Data Penting StockStudio Pro`) and explicitly authorized proceeding. This backup was **accepted by the operator** but **not independently verified as encrypted or offline/removable**; migrating a copy into an encrypted offline vault/removable medium is still recommended before public release.
- **Prior Live Signing Test (Phase B):** Confirmed `PASS` by operator (`untrusted comment: signature from tauri secret key`).

---

## 5. Files Changed & Git Safety Status

- **Modified:** `src-tauri/tauri.conf.json` (updater `pubkey` + `endpoints` only)
- **Created:** `docs/release/G-G3.1C.4B-phase-CDE-report.md` (this report)
- **Git State:**
  - **Branch:** `main`
  - **HEAD:** `f398e578ae5a42f08fae58d2f3ffaed160d202de`
  - **Original Commits:** `9` (intact)
  - **Git Remotes:** `0`
  - **Staged Files:** `0`
- **Confirmed:** No commit, no push, no remote added, no GitHub release created, no secrets uploaded, and zero changes to production license signing keys (`sspro-ed25519-prod-01`), Cloudflare Workers, or D1.
