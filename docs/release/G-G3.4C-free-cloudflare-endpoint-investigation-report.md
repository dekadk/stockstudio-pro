# TASK G-G3.4C — Free Cloudflare Endpoint Investigation (`*.pages.dev`)

**Project:** StockStudio Pro v0.2.0  
**Investigation Mode:** Strictly Read-Only Architecture & Feasibility Audit  
**Date:** 2026-11-23  
**Final Verdict:** **CONDITIONALLY RECOMMENDED** *(Option A: Cloudflare Pages Functions + Service Binding; subject to controlled POC verifying ISP reachability and `CF-Connecting-IP` preservation)*

---

## 1. Executive Summary

StockStudio Pro's current production License API hostname (`https://stockstudio-pro-license-api-prod.dekadk00.workers.dev`) is currently unreachable (`HTTP 000`) from the operator's Indonesian ISP network due to DNS hijacking (`108.137.176.189`, causing TLS `SEC_E_WRONG_PRINCIPAL`).

Evaluating Cloudflare Pages (`<project-name>.pages.dev`) as a **$0/month free public HTTPS gateway** without purchasing a domain shows:

- **Option A (Cloudflare Pages Functions + Service Binding to `stockstudio-pro-license-api-prod`)** is **technically viable**, **supported on the Cloudflare Free plan**, requires **zero private key or licensing logic duplication**, preserves **100% of existing Desktop, NMH, Chrome Extension, D1, and Ed25519 signing behavior**, and requires **zero application source-code changes** (only setting GitHub Actions Repository Variable `STOCKSTUDIO_LICENSE_API_URL`).
- **Option B (Pages Functions + Direct D1 Binding)** is **NOT RECOMMENDED** due to code/deployment duplication and exposing production signing keys and peppers to a second runtime.
- **Why `CONDITIONALLY RECOMMENDED` (not unconditional):** Two important assumptions remain unverified until a controlled staging POC is tested from the affected network:
  1. End-to-end DNS + TLS + `GET` + `POST` accessibility of a real `<project>.pages.dev` hostname from the user's Indonesian ISP (and ideally other Indonesian ISPs).
  2. Confirmation that `CF-Connecting-IP` is preserved (rather than replaced with a static internal IP) across Pages Functions → Service Binding → Target Worker, which is required for per-IP rate limiting and `admin_api_keys.allowed_ips_json`.

---

## 2. Existing Production Architecture (Repository Findings)

### 2.1 Production Worker, Wrangler Config & D1 Bindings
- **Worker Name:** `stockstudio-pro-license-api-prod` (`workers/license-api/wrangler.toml:66-84`, entry point `workers/license-api/src/index.ts`).
- **D1 Binding:** `DB` → `stockstudio-pro-licenses-prod` (`e2356bb7-53dc-4412-b7f4-2c255115d6bd`).
- **Environment Vars (`[env.production.vars]`):** `ENVIRONMENT="production"`, `PRODUCT_ID="com.stockstudiopro.desktop"`, `ISSUER="stockstudiopro-license-server"`, `DEFAULT_DEVICE_LIMIT="2"`, `LEASE_TTL_DAYS="7"`, `MAX_CLOCK_SKEW_SECONDS="300"`, `LICENSE_KEY_PEPPER_VERSION="1"`, `LICENSE_SIGNING_KID="sspro-ed25519-prod-01"`.
- **Secrets (Cloudflare Worker Secrets ONLY — never in Git or Desktop):** `LICENSE_KEY_PEPPER`, `ADMIN_TOKEN_PEPPER`, `IP_HASH_SALT`, `LICENSE_SIGNING_PRIVATE_KEY_JWK`, `LICENSE_SIGNING_PUBLIC_KEY_BASE64`, optional `BILLING_WEBHOOK_SECRETS_JSON`.
- **Staging Isolation:** Strictly separate Worker (`stockstudio-pro-license-api-staging`), separate D1 (`870f9578-82ab-4516-b45f-5300ed3f5e29`), and separate key (`sspro-ed25519-staging-01`).

### 2.2 API Routes, Validation, Security & CORS
- **Routes (`workers/license-api/src/index.ts`):**
  - `GET /health`, `GET /v1/health` (public health & public key metadata)
  - `POST /v1/licenses/activate`, `POST /v1/licenses/validate`, `POST /v1/licenses/deactivate`, `GET /v1/licenses/devices` (Desktop client endpoints; require `X-Client-Product: com.stockstudiopro.desktop`)
  - `POST /v1/admin/licenses`, `GET/PATCH /v1/admin/licenses/:id`, `POST /v1/admin/licenses/:id/(suspend|reinstate|revoke|renew)`, `DELETE /v1/admin/licenses/:id/devices/:activationId` (Bearer admin key + optional `allowed_ips_json`)
  - `POST /v1/billing/webhooks/:provider`
- **TLS & Client IP Enforcement:**
  - `enforceTlsInProduction()` (`index.ts:27-42`) requires `https:` URL or `X-Forwarded-Proto: https` in staging/production.
  - `resolveClientIp()` (`utils.ts:110-116`) trusts **`CF-Connecting-IP` EXCLUSIVELY** in production/staging (never `X-Forwarded-For`, never `127.0.0.1`).
- **CORS:** Desktop calls the API natively from Rust (`reqwest` in `src-tauri/src/license_store.rs`), not from a browser origin, and Chrome Extension communicates strictly via Native Messaging (`stockstudio-nmh.exe`), never calling the HTTP API directly.

### 2.3 API URL References Across Repository
- **Rust Core (`src-tauri/crates/stockstudio-license-core/src/config.rs:78-89`):** Reads runtime `STOCKSTUDIO_LICENSE_API_URL` or compile-time `option_env!("STOCKSTUDIO_LICENSE_API_URL")`. Validates `https://` and rejects `flowpilot` hosts (`validate_api_base_url`). **Accepts any `https://*.pages.dev` URL with zero code changes.**
- **CI & Release Workflows (`.github/workflows/ci-windows-build.yml:13`, `.github/workflows/release.yml:15`):** Both read `${{ vars.STOCKSTUDIO_LICENSE_API_URL || 'https://stockstudio-pro-license-api-prod.dekadk00.workers.dev' }}`. Gate 1 only requires `^https://` and non-`staging|flowpilot|localhost|127.0.0.1` — **already 100% compatible with `https://<project>.pages.dev`!**
- **React Frontend & Chrome Extension:** Zero hardcoded License API URLs (Desktop Rust handles all HTTP; Extension uses NMH only).

---

## 3. Option A: Cloudflare Pages Functions + Service Binding *(Preferred)*

- **Architecture:**
  ```
  Desktop Rust (HTTPS) -> https://<project>.pages.dev/*
        -> Cloudflare Pages Function (functions/[[path]].ts)
        -> Internal Service Binding (context.env.LICENSE_API.fetch(context.request))
        -> Existing Production Worker (stockstudio-pro-license-api-prod)
        -> Existing Production D1 (stockstudio-pro-licenses-prod)
  ```
- **Documented Cloudflare Capability:** Official Cloudflare documentation confirms Pages Functions run on Cloudflare Workers under the hood and support **Service Bindings** (`context.env.<BINDING_NAME>.fetch(...)`), configured via Dashboard (**Workers & Pages → Pages project → Settings → Bindings → Service binding**) or `wrangler.toml`.
- **Advantages:**
  - **Zero secret duplication:** Pages project holds **zero** signing keys, peppers, or D1 credentials.
  - **Zero licensing logic duplication:** `stockstudio-pro-license-api-prod` remains the single source of truth for Ed25519 signing, D1 queries, rate limiting, and RBAC.
  - **Transparent passthrough:** Forwarding `context.request` directly preserves HTTP method, path, query string, headers (`X-Client-Product`, `Authorization`, `Idempotency-Key`), JSON body, status codes, and response headers untouched.
  - **Zero production Worker redeployment required:** Service Binding attaches to the already-deployed `stockstudio-pro-license-api-prod`.

---

## 4. Option B: Cloudflare Pages Functions + Direct D1 Binding *(Not Recommended)*

- **Architecture:** Pages Functions re-hosts the entire License API and binds directly to `stockstudio-pro-licenses-prod` D1.
- **Why NOT Recommended:**
  - Requires duplicating all production secrets (`LICENSE_SIGNING_PRIVATE_KEY_JWK`, `LICENSE_KEY_PEPPER`, `ADMIN_TOKEN_PEPPER`, `IP_HASH_SALT`) into a second Cloudflare project — doubling secret rotation surface and operational risk.
  - Splits deployment/migration ownership between `workers/license-api` and a Pages project, creating high risk of schema or logic drift.
  - Offers zero functional benefit over Option A's Service Binding gateway.

---

## 5. Free Plan Compatibility (Documented Cloudflare Facts)

| Capability / Limit | Cloudflare Free Plan Status | Impact on StockStudio Pro Licensing API |
|---|---|---|
| `*.pages.dev` public HTTPS hostname | **Included ($0/mo)**, automatic TLS | Eliminates need to purchase a domain |
| Pages Functions + Service Bindings | **Included ($0/mo)** on Workers Free tier | Fully supports Option A gateway |
| Request quota | **100,000 requests/day** shared across account Workers & Pages Functions (resets 00:00 UTC) | Service Binding calls are counted as **1 request** (no double-billing/extra request fee); far above early desktop licensing volume (1 validation per 7-day lease or app launch) |
| CPU time limit | **10 ms CPU/invocation** (combined across caller + bound Worker; excludes D1/network I/O wait) | Thin passthrough Function adds `< 1 ms` CPU; Ed25519 + HMAC + JSON in Worker is well under `10 ms` |
| Subrequests / Memory | **50 subrequests**, **128 MB RAM** | Sufficient (1 Service Binding hop + D1 queries) |
| Paid Cloudflare products required? | **None** | $0/month |

*Assumption to verify in POC:* Combined CPU time across Pages Function + `stockstudio-pro-license-api-prod` stays well below 10 ms under live Ed25519 signing.

---

## 6. ISP Accessibility Evidence & Unknowns

### 6.1 Empirical Read-Only Observations (From User's Workstation Network, 2026-11-23)
| Hostname | DNS A Resolution | HTTPS Probe Result | Interpretation |
|---|---|---|---|
| `stockstudio-pro-license-api-prod.dekadk00.workers.dev` | `108.137.176.189` | `curl (60) SEC_E_WRONG_PRINCIPAL` / `HTTP 000` | **DNS-hijacked** by Indonesian ISP (`xlaxiata.id` / TrustPositif) |
| `stockstudio-pro-license-api-staging.dekadk00.workers.dev` | `104.21.73.11` | Real Cloudflare IP; `GET /health` returned `HTTP 200` | Currently resolves cleanly to Cloudflare |
| `pages.dev` (apex) | `104.18.21.135`, `104.18.20.135` | Real Cloudflare edge IPs | **Distinct domain from `workers.dev`**, not currently hijacked at apex |

### 6.2 Confirmed Unknowns (Must Be Tested Before Relying on `*.pages.dev`)
1. **Live `<project>.pages.dev` Subdomain Accessibility:** Apex `pages.dev` resolving to Cloudflare is encouraging, **not** proof that a newly created `<project>.pages.dev` subdomain will pass DNS, TLS, `GET /health`, and `POST /v1/licenses/activate` across the user's ISP and other Indonesian ISPs (Telkomsel/IndiHome, XL, Indosat, Biznet).
2. **Future ISP Policy Risk:** Because `*.pages.dev` is a shared public Cloudflare domain (just like `*.workers.dev`), Indonesian ISPs or Kominfo could still block `*.pages.dev` in the future. A dedicated custom domain remains the strongest long-term resilience measure.
3. **Required Evidence in POC:** From the affected ISP network (without VPN/proxy), verify: (a) `Resolve-DnsName <poc>.pages.dev` returns Cloudflare IPs, (b) `curl -i https://<poc>.pages.dev/health` succeeds with valid TLS and `HTTP 200`, and (c) a `POST` request against staging succeeds end-to-end.

---

## 7. Security & Licensing Compatibility Review (Option A)

| Security / Compatibility Requirement | Preserved by Option A? | Notes |
|---|:---:|---|
| Production license validation, Ed25519 signing & KID (`sspro-ed25519-prod-01`) | **YES** | Executed exclusively inside existing `stockstudio-pro-license-api-prod` |
| Existing D1 database, device binding, activation limits, entitlements | **YES** | Untouched; Pages has no D1 binding |
| Zero private keys or admin secrets in Pages gateway | **YES** | Pages Function holds only the Service Binding reference |
| Request/response format, Desktop & Chrome Extension compatibility | **YES** | Transparent `Request`/`Response` passthrough |
| **`CF-Connecting-IP` rate limiting & admin `allowed_ips_json`** | **VERIFY IN POC** | Cloudflare docs note cross-zone Service Bindings may substitute an internal Workers IP for `CF-Connecting-IP`. Because `utils.ts:110-116` trusts `CF-Connecting-IP` exclusively in production/staging, a staging POC **must** confirm the downstream Worker sees the true client IP (not a shared internal IP). |

---

## 8. Estimated Implementation Scope (If Approved Later — Not Executed Here)

1. **Create a minimal Pages gateway folder** (e.g., `workers/license-gateway/`):
   - `functions/[[path]].ts` (~10 lines: `export const onRequest: PagesFunction<Env> = (context) => context.env.LICENSE_API.fetch(context.request);`)
   - Minimal static placeholder `public/robots.txt` or `index.html` (or `_routes.json` routing `/*` to Functions)
2. **Create Cloudflare Pages project** (e.g., `stockstudio-pro-license-api.pages.dev`) and attach **Service Binding** `LICENSE_API` → `stockstudio-pro-license-api-prod` in Cloudflare Dashboard (or `wrangler.toml`).
3. **Set GitHub Repository Variable** `STOCKSTUDIO_LICENSE_API_URL=https://<project>.pages.dev` (zero Rust/React/Extension/workflow code changes required!).
4. **Build Draft Release** via `.github/workflows/release.yml` so the new `https://<project>.pages.dev` URL is compiled into `StockStudio Pro.exe`.

---

## 9. Risks & Rollback Considerations

- **Risk 1 (Shared Domain Blocking):** `*.pages.dev` could be blocked by an ISP in the future, just like `*.workers.dev`. Mitigation: treat `*.pages.dev` as a pragmatic $0 bridge until a custom domain is adopted.
- **Risk 2 (`CF-Connecting-IP` Substitution):** If Service Binding replaces `CF-Connecting-IP` with a fixed internal IP, all users would share one rate-limit bucket and admin `allowed_ips_json` would fail. Mitigation: verify empirically in a staging POC before production cutover.
- **Risk 3 (100k/day Free Tier Hard Stop):** Free tier returns errors once 100k/day is exceeded. Mitigation: monitor Cloudflare Analytics; upgrade to Workers Paid ($5/mo) only if user volume grows.
- **Rollback Procedure:** Simply revert GitHub Variable `STOCKSTUDIO_LICENSE_API_URL` (or delete the Pages project / Service Binding). Because `stockstudio-pro-license-api-prod` and its D1 database are never modified, rollback is instantaneous with zero data loss.

---

## 10. Final Recommendation

**Verdict: `CONDITIONALLY RECOMMENDED`**

Proceed with a **small, isolated Staging Proof-of-Concept (POC)** first (Option A: Pages project + Service Binding pointing strictly to `stockstudio-pro-license-api-staging`):
1. Verify DNS, TLS, `GET /health`, and `POST /v1/licenses/activate` reachability of `<poc>.pages.dev` from the user's affected Indonesian ISP network (no VPN).
2. Verify `CF-Connecting-IP` arrives intact at the staging Worker (confirming rate limiting and IP hashing use the real client IP).
3. Only after both POC checks pass, bind a production Pages gateway to `stockstudio-pro-license-api-prod` and configure `vars.STOCKSTUDIO_LICENSE_API_URL`.
