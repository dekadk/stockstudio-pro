# TASK G-G3.4C.1 — Cloudflare Pages + Service Binding Staging POC Report

**Project:** StockStudio Pro v0.2.0  
**Mode:** Strictly Staging-Only POC (Zero Production Changes)  
**Pages Project:** `stockstudio-pro-license-staging`  
**Public Staging Gateway Hostname:** `https://stockstudio-pro-license-staging.pages.dev`  
**Deployment URL:** `https://d0f9e4df.stockstudio-pro-license-staging.pages.dev`  
**Bound Target Worker:** `stockstudio-pro-license-api-staging` (Service Binding `LICENSE_API`)  
**Date:** 2026-11-23  
**Final Verdict:** **PASS**

---

## 1. Architecture Implemented

```
Client (Desktop / Automated Test)
        |
        | HTTPS (TLS verified)
        v
Cloudflare Pages Staging (stockstudio-pro-license-staging.pages.dev)
        |
        | _routes.json (include: ["/*"], exclude: [])
        v
Pages Function (workers/license-api/pages-staging/functions/[[path]].ts)
        |
        | Cloudflare Service Binding: context.env.LICENSE_API.fetch(context.request)
        v
Existing Staging License Worker (stockstudio-pro-license-api-staging)
        |
        v
Staging D1 (stockstudio-pro-licenses-staging) + Staging Key (sspro-ed25519-staging-01)
```

The Pages Function is a 10-line transparent passthrough:
- Preserves HTTP method, path, query string, headers, request body, response status, response headers, and response body.
- Holds **zero** secrets, **zero** signing keys, **zero** D1 bindings, and **zero** production references.
- Never parses, logs, or stores license keys or request bodies.

---

## 2. Files Created (Untracked, Staging-Only)

- `workers/license-api/pages-staging/wrangler.toml` — Pages project config (`name = "stockstudio-pro-license-staging"`, `[[services]]` binding `LICENSE_API` → `stockstudio-pro-license-api-staging`).
- `workers/license-api/pages-staging/functions/[[path]].ts` — Transparent `onRequest` gateway calling `context.env.LICENSE_API.fetch(context.request)`.
- `workers/license-api/pages-staging/public/_routes.json` — Routes all paths (`/*`) through Pages Functions.
- `workers/license-api/pages-staging/public/robots.txt` — Static placeholder asset (`Disallow: /`).

*(Zero tracked files were modified during this task; `.github/workflows/release.yml` retains only the pre-existing uncommitted G-G3.4B edit.)*

---

## 3. Pages Project, Hostname & Service Binding Configuration

- **Pages Project Name:** `stockstudio-pro-license-staging` (`--production-branch main`)
- **Primary Hostname:** `https://stockstudio-pro-license-staging.pages.dev`
- **Service Binding:** `LICENSE_API` → `stockstudio-pro-license-api-staging` (staging Worker ONLY; zero production Worker or D1 references)

---

## 4. DNS, TLS & ISP Accessibility Results (From User's Actual ISP Network)

| Check | Result | Observed Evidence |
|---|---|---|
| **DNS A Resolution (`stockstudio-pro-license-staging.pages.dev`)** | **PASS** | Resolved to genuine Cloudflare edge IPs: **`172.66.45.45`**, **`172.66.46.211`** (not hijacked, unlike `stockstudio-pro-license-api-prod.dekadk00.workers.dev` which resolved to `108.137.176.189`) |
| **TLS Certificate Validation** | **PASS** | `curl` `ssl_verify=0` (valid TLS chain), `remote_ip=172.66.45.45`, response time `0.97s` |
| **HTTPS `GET /health`** | **PASS** | `HTTP 200`, `X-Request-Id: req_01M846BTHNVVH1DJTM6T82P17T`, `signing_kid: "sspro-ed25519-staging-01"`, `public_key_base64: "s82p+o4cwF90SFxmqAdodHW/iwjJ+hddSiTZufN7H14="` |

---

## 5. GET & POST Integrity Results

| Test | Result | Evidence |
|---|---|---|
| **`GET /health` Direct vs. Pages Parity** | **PASS** | Identical `HTTP 200`, `product_id`, `signing_kid`, and `public_key_base64` |
| **Harmless Invalid-Key `POST /v1/licenses/activate` Direct vs. Pages Parity** | **PASS** | Both returned `HTTP 401`, `error.code: "INVALID_LICENSE_KEY"` (`req_01M846BTNDFDW3T4B24WJJF6V9` direct vs `req_01M846BTWWJD85WJT7PSK1QNFS` via Pages) |
| **Valid Staging `POST /v1/licenses/activate` via Pages** | **PASS** | `HTTP 200` (`req_01M846BV7R391DE7432TQA28ZF`), valid Ed25519 lease signed by `sspro-ed25519-staging-01` |
| **Valid Staging `POST /v1/licenses/deactivate` via Pages** | **PASS** | `HTTP 200` (`req_01M846BVN0WT777FXN5TY9EF49`), cleanly released device slot (`devices_used: 1 → 0`) |

---

## 6. Client IP Preservation Findings (`CF-Connecting-IP`) — **PASS (Cryptographically Verified)**

Without adding any public diagnostic endpoint or exposing any raw IP address, Client IP preservation was verified directly via staging D1's HMAC-SHA256 `rate_limit_buckets` (`ip_hash` computed exclusively from `CF-Connecting-IP` under `IP_HASH_SALT`):

- Within the same 60-second rate-limit window (`window_start = 1795437180`), **3** `POST /v1/licenses/activate` requests were sent back-to-back from the user's workstation:
  1. **1 Direct request** to `https://stockstudio-pro-license-api-staging.dekadk00.workers.dev` (`req_01M846BTNDFDW3T4B24WJJF6V9`)
  2. **2 Gateway requests** through `https://stockstudio-pro-license-staging.pages.dev` (`req_01M846BTWWJD85WJT7PSK1QNFS` & `req_01M846BV7R391DE7432TQA28ZF`)
- **Staging D1 `rate_limit_buckets` Result:**
  - `bucket_key`: `act_ip:f38b0796166d98250be155a712f86f84ebc4e5e54940d20a4eed5abd6366d457`
  - **`attempt_count: 3`** (all 3 requests — direct AND via Pages Service Binding — hashed to the **exact same `ip_hash`**!)
- Furthermore, earlier requests on the same UTC day from a prior dynamic ISP IP hashed to a different value (`20f4603f...63e0`), confirming the hash reflects the live client `CF-Connecting-IP` rather than a static fallback/internal IP.
- **Conclusion:** Cloudflare Pages Functions → Service Binding preserves the true client `CF-Connecting-IP` intact, keeping per-IP rate limiting and `admin_api_keys.allowed_ips_json` 100% functional.

---

## 7. Staging Worker, D1 Isolation & Licensing Compatibility Results

- **Staging Licensing Round-Trip via `https://stockstudio-pro-license-staging.pages.dev`:**
  - Activated dual-entitlement staging license `lic_01M843WVE5J4CK3MK3RR2HHE02` (`HTTP 200`, `devices_used: 1/2`).
  - Ed25519 signature verified against `sspro-ed25519-staging-01` (`ok: true`), `entitlements.products = ["desktop", "vectorizer_extension"]`.
  - Chrome Extension `license-client.js` accepted the verdict (`authorized: true`, `0` secrets exposed).
  - Deactivated cleanly through `https://stockstudio-pro-license-staging.pages.dev/v1/licenses/deactivate` (`HTTP 200`, `devices_used: 0/2`).
- **Post-Test Staging D1 Verification (`870f9578-82ab-4516-b45f-5300ed3f5e29`):**
  - `lic_01M7XGXW6QFKXY6ERGWBSB1778`: `status: "active"`, `active_devices: 0`
  - `lic_01M843WVE5J4CK3MK3RR2HHE02`: `status: "active"`, `active_devices: 0`
- **Production Isolation Confirmed:**
  - Zero production Workers, D1 databases, signing keys, DNS/domains, GitHub release variables, Desktop/Extension configs, or Git commits/pushes were modified.

---

## 8. Remaining Risks

1. **Shared Public Domain Policy Risk:** `*.pages.dev` works cleanly on the user's Indonesian ISP today, but as a shared Cloudflare domain it could still be subject to future ISP/Kominfo filtering. A dedicated custom domain remains the best long-term upgrade once revenue/distribution warrants it.
2. **Multi-ISP Coverage:** Accessibility was empirically verified from the operator's ISP (`xlaxiata.id`); testing from additional Indonesian ISPs (e.g., Telkomsel/IndiHome) is recommended as a low-cost sanity check when convenient.
3. **Free Plan Daily Quota:** Account-wide `100,000` req/day shared pool on Workers Free tier (sufficient for v0.2.0 launch; monitor Cloudflare Analytics as usage scales).

---

## 9. Final Verdict: **PASS**

All critical acceptance criteria are satisfied:
- Public ISP reachability, DNS, and TLS: **PASS**
- GET & POST forwarding parity: **PASS**
- Service Binding execution on staging Worker: **PASS**
- Cryptographically verified `CF-Connecting-IP` preservation: **PASS**
- Staging signing, D1 isolation, and unified licensing compatibility: **PASS**
- Zero production modifications: **PASS**

Stopping here — awaiting separate authorization before any production Pages gateway creation, GitHub variable updates, commits, or pushes.
