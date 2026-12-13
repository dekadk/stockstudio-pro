# TASK VEC-A: Integration Compliance & Reference Analysis

**Project:** StockStudio Pro (v0.3.0+)  
**Scope:** UX Reference Evaluation (`Vectorize.ai Download v1`) & Compliant Integration Path Selection

---

## 1. UX Reference Analysis (`Vectorize.ai Download v1`)

> **Note on Repository Artifacts:** No source code or PRD file for `Vectorize.ai Download v1` is stored inside this repository. The UX patterns below are documented strictly from the user-facing product requirements established in `TASK VEC-A` (Section 3 & Section 6) as **UX inspiration only**.

### Approved UX & Workflow Patterns to Carry Forward
| Area | UX Behavior to Preserve in StockStudio Pro |
| :--- | :--- |
| **Input Intake** | Single/multi-file selection and folder import supporting `PNG`, `JPG`, `JPEG`, `WebP`. |
| **Queue Behavior** | Ordered batch queue with per-item progress/status, global Start / Pause / Resume / Stop, per-item and batch Retry, and configurable inter-job delay. |
| **Status Model** | Clear per-file lifecycle states (`Queued`, `Preparing`, `Uploading`/`Processing`, `Completed`, `Failed`, `Cancelled`) plus structured activity log stream. |
| **File Naming** | Deterministic source-based naming (`<original_name>.svg`) with safe collision handling. |
| **Output Organization** | Dedicated user-configured output folder with one-click **Show in Folder** (Windows File Explorer selection). |
| **Preview & Metadata** | Safe inline SVG preview and basic statistics (file size, `viewBox` dimensions, path count) derived solely from the legitimately retrieved SVG file. |
| **Deferred Optional Scope** | Multi-scale PNG export and advanced vector precision controls are intentionally deferred until the core workflow is complete and verified. |

### Explicitly Prohibited Mechanisms (Hard Compliance Gate)
StockStudio Pro **MUST NOT** implement, copy, or reverse-engineer any of the following:
- Reading or extracting undocumented client-side vector model data from browser memory or JavaScript globals.
- Calling undocumented/private web-app endpoints using browser session cookies.
- Injecting automated click/upload/download scripts into third-party websites without explicit written authorization from the service provider.
- Proxying, reselling, or sharing a single API key across multiple StockStudio Pro users.
- Bypassing CAPTCHAs, anti-bot gates, rate limits, or subscription boundaries.

---

## 2. Evaluation of Supported Integration Paths

### Mode A: Official API (`https://vectorizer.ai/api/v1/...`)
**Verified Facts (from public Vectorizer.AI developer documentation):**
- **OpenAPI Spec:** `https://vectorizer.ai/api/openapi.json`
- **Core Endpoints:**
  - `POST https://vectorizer.ai/api/v1/vectorize` — multipart bitmap upload (`PNG`, `JPG`, `WebP`, etc.) returning vector output (`SVG`, etc.).
  - `GET https://vectorizer.ai/api/v1/account` — subscription status & remaining API credits.
  - `POST /api/v1/download` & `POST /api/v1/delete` — retrieval/cleanup of retained results.
- **Authentication:** Standard HTTP Basic Auth (`API_ID:API_SECRET`) supplied directly by the end user (BYOK — Bring Your Own Key), stored locally in Windows Credential Manager (`keyring`).
- **Pricing & Subscription Separation:** Official API access uses a **paid API credit tier** and is **separate** from web-app-only unlimited subscriptions; web subscriptions cannot authenticate API requests.
- **Terms & Restrictions:** Prohibits proxying/multiplexing API access for third parties or circumventing rate limits; server-side retention is temporary (~24 hours).

**Compliance Assessment:** **APPROVED for Hidden Mode background processing** under a strict **BYOK (Bring Your Own Key)** model where each user supplies their own Vectorizer.AI API credentials and uses StockStudio Pro strictly as a local desktop client for their own account.

### Mode B: Manual-Assisted Workflow
- **How It Works:**
  1. User manages their local image queue and output folder inside StockStudio Pro.
  2. User opens the official website manually (either in the optional **Visible Debug/Manual Browser** window or their default system browser) and performs uploads/downloads themselves under their own web subscription.
  3. StockStudio Pro detects downloaded `.svg` files (via `on_download` on `vectorizer-browser` or user-approved folder observation), matches them to queued source filenames, validates the SVG, organizes outputs into the dedicated export directory, and displays safe SVG preview + stats.
- **Compliance Assessment:** **APPROVED as a non-automated fallback** because the user directly operates the website with zero automated DOM interaction or undocumented data extraction.

---

## 3. Verified Facts vs. Assumptions & Unresolved Permissions

| Category | Item | Status | Required Action Before Implementation |
| :--- | :--- | :--- | :--- |
| **Verified** | Vectorizer.AI offers a documented REST API (`POST /api/v1/vectorize`, `GET /api/v1/account`) with HTTP Basic Auth | Confirmed via public docs | Fetch & pin exact OpenAPI schema (`openapi.json`) at start of VEC-C |
| **Verified** | Web-app subscriptions cannot be used for API calls; automated scraping is prohibited | Confirmed via public docs/terms | Enforce strict BYOK for Mode A and zero automation in Mode B |
| **Unresolved / Requires Owner Decision** | Does the target StockStudio Pro user base have paid Vectorizer.AI API credits (Mode A), or do most users only hold web-app subscriptions (requiring Mode B)? | **Open Product Decision** | Product owner to confirm primary launch mode (Mode A first, Mode B first, or both) before VEC-C |
| **Unresolved / Requires Verification** | Exact current rate limits, max image dimensions/megapixels, and error payload schema on `/api/v1/vectorize` | **Pending Live Schema Check** | Verify directly against `https://vectorizer.ai/api/openapi.json` during VEC-C |
| **Unresolved / Optional Future Path** | Whether an offline local open-source vectorizer engine (e.g., `vtracer` Rust crate, MIT/Apache-2.0) should also be offered as a zero-cost local Mode C | **Out of Scope for VEC-A** | Optional future proposal if users want free unlimited local vectorization without external API credits |

---

## 4. Compliance Checklist for VEC-B through VEC-F
1. No undocumented endpoints, no memory/DOM extraction, no automated browser clicks.
2. User API credentials stored strictly in Windows Credential Manager (`keyring`), never in JSON/logs/localStorage.
3. All external requests strictly HTTPS with explicit timeout and `429` backoff handling.
4. Isolated `vectorizer-browser` window (`vectorizer-profile/`) never shares cookies, profiles, or state with Google Flow (`webview_manager.rs`).
5. No changes to StockStudio Pro's license system, Cloudflare Worker, or CSP security posture.
