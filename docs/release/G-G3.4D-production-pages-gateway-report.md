# TASK G-G3.4D — Production Cloudflare Pages Gateway Deployment Report

**Project:** StockStudio Pro v0.2.0  
**Mode:** Controlled Production Gateway Deployment (Zero Production Worker/D1/Key/App Changes)  
**Date:** 2026-11-23  
**Final Verdict:** **PASS**

---

## 1. Executive Summary

Deployed an isolated production Cloudflare Pages gateway (`stockstudio-pro-license-production`, public HTTPS hostname **`https://stockstudio-pro-license-production.pages.dev`**) bound exclusively via Service Binding (`LICENSE_API`) to the existing production License Worker (`stockstudio-pro-license-api-prod`).

Post-deployment validation from the user's actual Indonesian ISP network confirmed:
- Clean Cloudflare DNS resolution (`172.66.47.170`, `172.66.44.86`) with valid TLS (`ssl_verify=0`, `0.32s`) — overcoming the ISP DNS hijack affecting `stockstudio-pro-license-api-prod.dekadk00.workers.dev`.
- `GET /health` returned `HTTP 200` with production signing KID **`sspro-ed25519-prod-01`** and embedded public key `uy1Hyu3NEm9K1SLIdh2P7CEckfAjKBC8/Cn334jygjc=`.
- Harmless invalid-key `POST /v1/licenses/activate` returned `HTTP 401` (`INVALID_LICENSE_KEY`) with `X-Request-Id` from the production Worker and recorded a hashed `act_ip` rate-limit bucket in production D1, with **`0`** production activation slots consumed.
- Zero changes were made to the existing production Worker, production D1, production signing keys, staging resources, Desktop/Extension configs, GitHub variables/secrets, or Git history.

---

## 2. Production Pages Project & Hostname

- **Pages Project Name:** `stockstudio-pro-license-production` (`--production-branch main`)
- **Primary Public HTTPS Hostname:** `https://stockstudio-pro-license-production.pages.dev`
- **Local Source Directory (Untracked):** `workers/license-api/pages-production/`
  - `wrangler.toml`
  - `functions/[[path]].ts` (transparent passthrough: `context.env.LICENSE_API.fetch(context.request)`)
  - `public/_routes.json` (`include: ["/*"]`, `exclude: []`)
  - `public/robots.txt` (`Disallow: /`)

---

## 3. Service Binding Target

- **Binding Name:** `LICENSE_API`
- **Target Service:** `stockstudio-pro-license-api-prod` (existing production License Worker ONLY)
- **Other Bindings / Secrets in Pages:** **None (`0`)** — no D1 binding, no Ed25519 signing keys, no peppers, no admin tokens, no staging references.

---

## 4. Deployment Version & Timestamp

- **Deployment Version ID / Preview URL:** `fcbe3ff9` (`https://fcbe3ff9.stockstudio-pro-license-production.pages.dev`)
- **Deployment Timestamp (UTC):** `2026-11-23T12:40:22Z`
- **Assets Uploaded:** `1` static file (`robots.txt`) + compiled Functions bundle (`functions/[[path]].ts`) + `_routes.json`

---

## 5. DNS & TLS Results (From User's Actual ISP Network)

| Check | Result | Evidence |
|---|---|---|
| **DNS A Resolution (`stockstudio-pro-license-production.pages.dev`)** | **PASS** | `172.66.47.170`, `172.66.44.86` (genuine Cloudflare edge IPs — no ISP hijack) |
| **TLS Certificate Validation** | **PASS** | `curl` `ssl_verify=0`, `remote_ip=172.66.44.86`, `HTTP=200`, `time=0.320s` |

---

## 6. GET & POST Results

| Request | Result | Observed Response |
|---|---|---|
| `GET https://stockstudio-pro-license-production.pages.dev/health` | **PASS** | `HTTP 200`, `X-Request-Id: req_01M846RWF49GSH0BZRR3PK35N6`, `product_id: "com.stockstudiopro.desktop"`, `signing_kid: "sspro-ed25519-prod-01"`, `public_key_base64: "uy1Hyu3NEm9K1SLIdh2P7CEckfAjKBC8/Cn334jygjc="` |
| `POST https://stockstudio-pro-license-production.pages.dev/v1/licenses/activate` *(harmless invalid key `SSPRO-0000-PROD-GATE-TEST`)* | **PASS** | `HTTP 401`, `X-Request-Id: req_01M846RWK59NMWPT8AS0TX2WJK`, `error.code: "INVALID_LICENSE_KEY"` |

*(No valid production license key was used; no real activation or deactivation was performed.)*

---

## 7. Production Worker Forwarding Evidence

1. Both `GET /health` and `POST /v1/licenses/activate` returned genuine production Worker `X-Request-Id` headers (`req_01M846RWF49GSH0BZRR3PK35N6`, `req_01M846RWK59NMWPT8AS0TX2WJK`) and `signing_kid: "sspro-ed25519-prod-01"`.
2. Read-only production D1 (`stockstudio-pro-licenses-prod`, `e2356bb7-53dc-4412-b7f4-2c255115d6bd`) telemetry confirmed `rate_limit_buckets` recorded `act_ip:99a28942908f5e808db0c1f57adc9f6f70dc1b6331c7217ecc82a9a6799c8082` (`attempt_count: 1`, `updated_at: 1795437654`, matching the exact timestamp of the harmless POST).

---

## 8. Client IP Findings

- Production Worker (`utils.ts:110-116`) trusts `CF-Connecting-IP` exclusively in production and hashes it via HMAC-SHA256 under `IP_HASH_SALT`.
- Production D1 recorded a fresh per-IP rate-limit bucket (`act_ip:99a28942...9c8082`) for the harmless POST routed through `stockstudio-pro-license-production.pages.dev`, distinct from prior historical production buckets (`act_ip:12be0ef9...becd9`).
- This matches the identical Pages + Service Binding architecture whose exact 1-to-1 `CF-Connecting-IP` preservation was cryptographically proven in `G-G3.4C.1` (`attempt_count: 3` shared bucket between direct and Pages requests).
- *Note:* A direct same-minute comparison against `stockstudio-pro-license-api-prod.dekadk00.workers.dev` from this workstation is not possible because the `workers.dev` hostname is DNS-hijacked on this ISP; no raw IP addresses were logged or exposed.

---

## 9. Security & Isolation Audit

| Security / Isolation Check | Result | Evidence |
|---|---|---|
| Production Pages has zero D1 bindings, signing keys, or admin secrets | **PASS** | Pre-deployment static audit verified `wrangler.toml` & `functions/[[path]].ts` |
| Production Worker (`stockstudio-pro-license-api-prod`) untouched | **PASS** | Not redeployed or modified |
| Production D1 (`e2356bb7-53dc-4412-b7f4-2c255115d6bd`) & signing key untouched | **PASS** | `signing_keys` = `sspro-ed25519-prod-01` (`active`); **`active_activations = 0`** |
| Staging environment (`stockstudio-pro-license-staging.pages.dev`) untouched | **PASS** | Still returns `sspro-ed25519-staging-01` (`s82p+o4cwF90SFxmqAdodHW/iwjJ+hddSiTZufN7H14=`) |
| Desktop, Extension, GitHub variables/secrets, Git repo untouched | **PASS** | `HEAD: 37c9df9cd259fffccd9c54f135a1060226af7f10`, `0` staged, `1` pre-existing modified tracked file (`.github/workflows/release.yml` from G-G3.4B) |

---

## 10. Rollback Procedure

To disable or roll back the production Pages gateway without deleting the Pages project or affecting the underlying production Worker/D1:

1. **Disable Service Binding (Immediate Traffic Cutoff):**
   - In Cloudflare Dashboard → **Workers & Pages → `stockstudio-pro-license-production` → Settings → Bindings** → remove the `LICENSE_API` Service Binding (or deploy a maintenance/503 stub to `stockstudio-pro-license-production`).
2. **Rollback Deployment Version:**
   - In Cloudflare Dashboard → **Workers & Pages → `stockstudio-pro-license-production` → Deployments** → select a prior known-good deployment and click **Rollback to this deployment**.
3. **Preserve Production Worker & D1:**
   - `stockstudio-pro-license-api-prod` and `stockstudio-pro-licenses-prod` operate completely independently and remain unaffected by any Pages rollback.
4. **Revert Client Endpoint (Only After Future Cutover):**
   - Revert GitHub Repository Variable `STOCKSTUDIO_LICENSE_API_URL` if it was previously pointed at `pages.dev`.

---

## 11. Remaining Risks

1. **Shared Public Domain Risk:** `*.pages.dev` works cleanly on the user's Indonesian ISP today, but remains a shared Cloudflare domain that could theoretically be filtered by ISPs in the future (a purchased custom domain remains the ideal long-term upgrade).
2. **Multi-ISP Testing:** Verified on the operator's ISP (`xlaxiata.id`); verifying `GET /health` from a second Indonesian ISP (e.g., Telkomsel/IndiHome) before public launch is recommended.
3. **Free Plan Shared Quota:** Shares the account's `100,000` req/day Workers Free quota (Service Binding counts as 1 request).

---

## 12. Final Verdict: **PASS**

All G-G3.4D acceptance criteria are satisfied. Stopping here — no Desktop/Extension URL changes, no GitHub variable/secret updates, no workflow triggers, and no Git commits or pushes were performed. Endpoint cutover will be handled in the next authorized phase.
