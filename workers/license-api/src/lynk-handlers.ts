// =============================================================================
// StockStudio Pro License API — Lynk.id Direct Webhook & Order Claim Engine
//
// Official Lynk.id Webhook Contract (Postman Collection 43601478/2sBXc8o3kn):
//   - Header: `X-Lynk-Signature`
//   - Formula: `SHA256(String(grandTotal) + String(refId) + String(message_id) + merchantKey)`
//   - Event: `payment.received` (`data.message_action === "SUCCESS"`)
//
// Features:
//   1. Direct Worker ingestion (`POST /v1/billing/webhooks/lynk`) — zero third-party
//      Sharelink subscription fees; Merchant Key stays strictly in Cloudflare Secrets.
//   2. 3-Layer Product Resolution:
//      a) Primary: `items[].uuid` === `lynk_product_mappings.lynk_product_uuid`
//      b) Fallback: Normalized `items[].title` match against `product_title_match`
//      c) Non-StockStudio products on the same Lynk store -> safely logged as
//         `ignored_non_stockstudio` (HTTP 200) without issuing false licenses.
//   3. Zero-Cost Transactional Email Delivery (Resend OR Brevo free tier via fetch).
//   4. Self-Serve Buyer Order Claim (`POST /v1/licenses/claim-order`) using
//      `(customer_email + Lynk refId)` so buyers can activate immediately even if
//      an email lands in Spam or before an email provider is configured.
//   5. Admin Mappings & Review Queue Endpoints (`/v1/admin/lynk/*`).
// =============================================================================

import { authenticateAdmin } from "./admin-handlers";
import {
  constantTimeEqual,
  generateActivationToken,
  generateLicenseKey,
  generatePrefixedId,
  hashActivationToken,
  hashLicenseKey,
  sha256Hex,
  signEntitlementLease,
} from "./crypto";
import { ApiError, jsonResponse } from "./errors";
import {
  BillingInterval,
  Env,
  LicenseEntitlements,
  LicenseRow,
  LicenseType,
  LynkEmailDeliveryStatus,
  LynkProductMappingRow,
  LynkWebhookOrderRow,
  RequestContext,
} from "./types";
import {
  buildSignedLeasePayload,
  checkRateLimit,
  DEFAULT_ENTITLEMENTS,
  formatLicenseSummary,
  getExpectedProductId,
  parseJsonBody,
  prepareLicenseEventStatement,
  validateClientHeaders,
  validateDeviceInput,
} from "./utils";

/**
 * Normalizes a Lynk.id product title for resilient matching:
 * converts unicode dashes to `-`, strips non-alphanumeric punctuation except `-`,
 * lowercases, and collapses whitespace.
 */
export function normalizeLynkProductTitle(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .toLowerCase()
    .replace(/[\u2012\u2013\u2014\u2015]/g, "-")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s*-\s*/g, " - ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Verifies Lynk.id's official token-based SHA-256 webhook signature:
 * `SHA256(String(amount) + String(refId) + String(messageId) + merchantKey)`
 */
export async function verifyLynkWebhookSignature(params: {
  amount: string;
  refId: string;
  messageId: string;
  receivedSignature: string;
  merchantKey: string;
}): Promise<boolean> {
  const received = params.receivedSignature.trim().toLowerCase();
  if (!received || received.length !== 64 || !/^[0-9a-f]{64}$/.test(received)) {
    return false;
  }
  const raw = `${params.amount}${params.refId}${params.messageId}${params.merchantKey}`;
  const calculated = (await sha256Hex(raw)).toLowerCase();
  return constantTimeEqual(calculated, received);
}

function resolveLynkMerchantKey(env: Env): string | null {
  if (typeof env.LYNK_MERCHANT_KEY === "string" && env.LYNK_MERCHANT_KEY.trim().length > 0) {
    return env.LYNK_MERCHANT_KEY.trim();
  }
  if (env.BILLING_WEBHOOK_SECRETS_JSON) {
    try {
      const parsed = JSON.parse(env.BILLING_WEBHOOK_SECRETS_JSON) as Record<string, unknown>;
      if (typeof parsed?.lynk === "string" && parsed.lynk.trim().length > 0) {
        return parsed.lynk.trim();
      }
    } catch {
      return null;
    }
  }
  return null;
}

interface EmailSendOutcome {
  status: LynkEmailDeliveryStatus;
  provider: string | null;
  error: string | null;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildLicenseEmailContent(params: {
  customerName: string | null;
  licenseKey: string;
  planName: string;
  deviceLimit: number;
  expiresAt: string | null;
  refId: string;
  downloadUrl?: string;
}): { subject: string; html: string; text: string } {
  const greetingName = params.customerName?.trim() || "Kreator Microstock";
  const validityLabel = params.expiresAt
    ? `Aktif hingga ${params.expiresAt.slice(0, 10)}`
    : "Aktif Selamanya (Lifetime — Tanpa Kedaluwarsa)";
  const downloadLine = params.downloadUrl
    ? `<p style="margin:16px 0 0;font-size:13px;color:#cbd5e1;">Unduh aplikasi: <a href="${escapeHtml(params.downloadUrl)}" style="color:#FE9300;">${escapeHtml(params.downloadUrl)}</a></p>`
    : "";

  const subject = `Lisensi StockStudio Pro Anda (${params.planName})`;

  const html = `
  <div style="background:#0d0f12;color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:28px;border-radius:14px;max-width:560px;margin:0 auto;border:1px solid #262a30;">
    <div style="font-size:12px;font-weight:700;letter-spacing:0.12em;color:#FE9300;text-transform:uppercase;">StockStudio Pro</div>
    <h2 style="margin:8px 0 12px;color:#ffffff;font-size:20px;">Terima kasih, ${escapeHtml(greetingName)}!</h2>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#cbd5e1;">
      Pembayaran Anda telah terverifikasi otomatis. Berikut adalah <strong>License Key</strong> resmi Anda:
    </p>
    <div style="background:#16191e;border:1px solid #FE9300;border-radius:10px;padding:16px;text-align:center;margin:0 0 18px;">
      <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.1em;margin-bottom:6px;">License Key (Simpan Baik-Baik)</div>
      <div style="font-family:ui-monospace,Consolas,monospace;font-size:18px;font-weight:700;color:#FE9300;letter-spacing:0.06em;">${escapeHtml(params.licenseKey)}</div>
    </div>
    <table style="width:100%;font-size:13px;color:#cbd5e1;border-collapse:collapse;">
      <tr><td style="padding:5px 0;color:#94a3b8;">Paket</td><td style="padding:5px 0;font-weight:600;color:#ffffff;">${escapeHtml(params.planName)}</td></tr>
      <tr><td style="padding:5px 0;color:#94a3b8;">Masa Aktif</td><td style="padding:5px 0;">${escapeHtml(validityLabel)}</td></tr>
      <tr><td style="padding:5px 0;color:#94a3b8;">Kuota Perangkat</td><td style="padding:5px 0;">${params.deviceLimit} Perangkat</td></tr>
      <tr><td style="padding:5px 0;color:#94a3b8;">Ref ID Lynk.id</td><td style="padding:5px 0;font-family:monospace;">${escapeHtml(params.refId)}</td></tr>
    </table>
    ${downloadLine}
    <hr style="border:0;border-top:1px solid #262a30;margin:20px 0;">
    <p style="margin:0;font-size:12px;line-height:1.6;color:#94a3b8;">
      Buka aplikasi <strong>StockStudio Pro</strong>, tempel License Key di atas pada kolom aktivasi, lalu klik <strong>Activate</strong>.
    </p>
  </div>`;

  const text = [
    `Terima kasih, ${greetingName}!`,
    ``,
    `Pembayaran StockStudio Pro Anda telah berhasil diverifikasi.`,
    `License Key: ${params.licenseKey}`,
    `Paket: ${params.planName}`,
    `Masa Aktif: ${validityLabel}`,
    `Kuota Perangkat: ${params.deviceLimit} Perangkat`,
    `Ref ID Lynk.id: ${params.refId}`,
    params.downloadUrl ? `Unduh Aplikasi: ${params.downloadUrl}` : "",
    ``,
    `Buka aplikasi StockStudio Pro, masukkan License Key di atas, lalu klik Activate.`,
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}

/**
 * Sends license delivery email via zero-subscription-cost transactional API:
 * - Priority 1: Resend (`RESEND_API_KEY` + `EMAIL_FROM`)
 * - Priority 2: Brevo (`BREVO_API_KEY` + `EMAIL_FROM`)
 * - Fallback: gracefully returns `skipped_no_provider` so webhook still succeeds
 *   and buyer can self-claim via `Ref ID` inside the desktop app.
 */
export async function sendLicenseDeliveryEmail(
  env: Env,
  params: {
    toEmail: string;
    toName: string | null;
    licenseKey: string;
    planName: string;
    deviceLimit: number;
    expiresAt: string | null;
    refId: string;
  }
): Promise<EmailSendOutcome> {
  const fromEmail = env.EMAIL_FROM?.trim() || "";
  const fromName = env.EMAIL_FROM_NAME?.trim() || "StockStudio Pro";
  const content = buildLicenseEmailContent({
    customerName: params.toName,
    licenseKey: params.licenseKey,
    planName: params.planName,
    deviceLimit: params.deviceLimit,
    expiresAt: params.expiresAt,
    refId: params.refId,
    downloadUrl: env.APP_DOWNLOAD_URL?.trim() || undefined,
  });

  if (env.RESEND_API_KEY?.trim() && fromEmail) {
    try {
      const fromHeader = fromEmail.includes("<")
        ? fromEmail
        : `${fromName} <${fromEmail}>`;
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY.trim()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: fromHeader,
          to: [params.toEmail],
          subject: content.subject,
          html: content.html,
          text: content.text,
        }),
      });
      if (res.ok) {
        return { status: "sent", provider: "resend", error: null };
      }
      const errBody = (await res.text()).slice(0, 300);
      return {
        status: "failed",
        provider: "resend",
        error: `Resend HTTP ${res.status}: ${errBody}`,
      };
    } catch (err) {
      return {
        status: "failed",
        provider: "resend",
        error: err instanceof Error ? err.message.slice(0, 240) : "Resend network error",
      };
    }
  }

  if (env.BREVO_API_KEY?.trim() && fromEmail) {
    try {
      const res = await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: {
          "api-key": env.BREVO_API_KEY.trim(),
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          sender: { name: fromName, email: fromEmail },
          to: [
            {
              email: params.toEmail,
              ...(params.toName ? { name: params.toName } : {}),
            },
          ],
          subject: content.subject,
          htmlContent: content.html,
          textContent: content.text,
        }),
      });
      if (res.ok) {
        return { status: "sent", provider: "brevo", error: null };
      }
      const errBody = (await res.text()).slice(0, 300);
      return {
        status: "failed",
        provider: "brevo",
        error: `Brevo HTTP ${res.status}: ${errBody}`,
      };
    } catch (err) {
      return {
        status: "failed",
        provider: "brevo",
        error: err instanceof Error ? err.message.slice(0, 240) : "Brevo network error",
      };
    }
  }

  return {
    status: "skipped_no_provider",
    provider: null,
    error: null,
  };
}

function matchLynkItemToMapping(
  items: Array<{ uuid: string | null; title: string | null }>,
  mappings: LynkProductMappingRow[]
): {
  mapping: LynkProductMappingRow | null;
  matchedItem: { uuid: string | null; title: string | null } | null;
  isStockStudioTitle: boolean;
} {
  // 1. Primary key: exact Lynk product UUID match
  for (const item of items) {
    if (!item.uuid) continue;
    const byUuid = mappings.find(
      (m) =>
        m.enabled === 1 &&
        m.lynk_product_uuid &&
        m.lynk_product_uuid.trim().toLowerCase() === item.uuid!.trim().toLowerCase()
    );
    if (byUuid) {
      return { mapping: byUuid, matchedItem: item, isStockStudioTitle: true };
    }
  }

  // 2. Fallback: normalized product title match (exact or prefix match, longest pattern first)
  const sortedByTitleLen = [...mappings]
    .filter((m) => m.enabled === 1)
    .sort((a, b) => b.product_title_match.length - a.product_title_match.length);

  let sawStockStudioTitle = false;
  for (const item of items) {
    const normTitle = normalizeLynkProductTitle(item.title);
    if (!normTitle) continue;
    if (normTitle.includes("stockstudio")) {
      sawStockStudioTitle = true;
    }
    for (const m of sortedByTitleLen) {
      const target = normalizeLynkProductTitle(m.product_title_match);
      if (
        target.length > 0 &&
        (normTitle === target || normTitle.startsWith(`${target} `) || normTitle.startsWith(`${target} -`))
      ) {
        return { mapping: m, matchedItem: item, isStockStudioTitle: true };
      }
    }
  }

  return {
    mapping: null,
    matchedItem: items[0] ?? null,
    isStockStudioTitle: sawStockStudioTitle,
  };
}

async function issueLicenseForLynkMapping(params: {
  env: Env;
  ctx: RequestContext;
  mapping: LynkProductMappingRow;
  refId: string;
  customerEmail: string;
  customerName: string | null;
  grandTotal: number;
  actorType: "billing_webhook" | "admin";
  actorId: string;
}): Promise<{ license: LicenseRow; licenseKey: string }> {
  const { env, ctx, mapping, refId, customerEmail, customerName, grandTotal } = params;

  const licenseId = generatePrefixedId("lic", ctx.now.getTime());
  const { licenseKey, keyPrefix } = generateLicenseKey();
  const keyHash = await hashLicenseKey(env.LICENSE_KEY_PEPPER, licenseKey);
  const pepperVersion = Number.parseInt(env.LICENSE_KEY_PEPPER_VERSION ?? "1", 10);

  const isPerpetual = mapping.license_type === "perpetual";
  const durationDays = isPerpetual ? null : Math.max(1, mapping.duration_days ?? 90);
  const periodStart = isPerpetual ? null : ctx.nowIso;
  const periodEnd =
    isPerpetual || !durationDays
      ? null
      : new Date(ctx.now.getTime() + durationDays * 24 * 60 * 60 * 1000)
          .toISOString()
          .replace(/\.\d{3}Z$/, "Z");

  // Unlimited lifetime updates (`updates_until: null, max_app_version: null`) + full products
  const entitlements: LicenseEntitlements = {
    products: ["desktop", "vectorizer_extension"],
    features: [...DEFAULT_ENTITLEMENTS.features],
    max_accounts: null,
    updates_until: null,
    max_app_version: null,
  };

  const licenseRow: LicenseRow = {
    id: licenseId,
    product_id: getExpectedProductId(env),
    key_prefix: keyPrefix,
    key_hash: keyHash,
    key_pepper_version: Number.isFinite(pepperVersion) ? pepperVersion : 1,
    plan_code: mapping.plan_code,
    plan_name: mapping.plan_name,
    license_type: mapping.license_type,
    billing_interval: mapping.billing_interval,
    status: "pending_activation",
    device_limit: mapping.default_device_limit,
    active_devices_count: 0,
    issued_at: ctx.nowIso,
    activated_at: null,
    current_period_start: periodStart,
    current_period_end: periodEnd,
    expires_at: periodEnd,
    grace_until: null,
    cancel_at_period_end: isPerpetual ? 0 : 1,
    canceled_at: null,
    updates_until: null,
    max_app_version: null,
    entitlements_json: JSON.stringify(entitlements),
    customer_email: customerEmail,
    customer_name: customerName,
    external_customer_id: customerEmail,
    external_order_id: refId,
    suspended_at: null,
    suspension_reason: null,
    revoked_at: null,
    revocation_reason: null,
    notes: `Lynk.id Order ${refId} (IDR ${grandTotal})`,
    idempotency_key: `lynk_ref_${refId}`,
    created_by: params.actorId,
    created_at: ctx.nowIso,
    updated_at: ctx.nowIso,
  };

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO licenses (
         id, product_id, key_prefix, key_hash, key_pepper_version,
         plan_code, plan_name, license_type, billing_interval,
         status, device_limit, active_devices_count,
         issued_at, current_period_start, current_period_end, expires_at,
         cancel_at_period_end, updates_until, max_app_version, entitlements_json,
         customer_email, customer_name, external_customer_id, external_order_id,
         notes, idempotency_key, created_by, created_at, updated_at
       ) VALUES (
         ?1, ?2, ?3, ?4, ?5,
         ?6, ?7, ?8, ?9,
         'pending_activation', ?10, 0,
         ?11, ?12, ?13, ?14,
         ?15, NULL, NULL, ?16,
         ?17, ?18, ?19, ?20,
         ?21, ?22, ?23, ?11, ?11
       )`
    ).bind(
      licenseRow.id,
      licenseRow.product_id,
      licenseRow.key_prefix,
      licenseRow.key_hash,
      licenseRow.key_pepper_version,
      licenseRow.plan_code,
      licenseRow.plan_name,
      licenseRow.license_type,
      licenseRow.billing_interval,
      licenseRow.device_limit,
      ctx.nowIso,
      periodStart,
      periodEnd,
      periodEnd,
      licenseRow.cancel_at_period_end,
      licenseRow.entitlements_json,
      customerEmail,
      customerName,
      customerEmail,
      refId,
      licenseRow.notes,
      licenseRow.idempotency_key,
      params.actorId
    ),
    prepareLicenseEventStatement(env.DB, {
      now: ctx.now,
      nowIso: ctx.nowIso,
      licenseId: licenseRow.id,
      eventType: "license.issued",
      actorType: params.actorType,
      actorId: params.actorId,
      previousStatus: null,
      newStatus: "pending_activation",
      ipHash: ctx.ipHash,
      userAgent: ctx.userAgent,
      metadata: {
        provider: "lynk",
        ref_id: refId,
        plan_code: mapping.plan_code,
        device_limit: mapping.default_device_limit,
        grand_total_idr: grandTotal,
      },
    }),
  ];

  if (!isPerpetual && periodStart && periodEnd) {
    const subId = generatePrefixedId("sub", ctx.now.getTime());
    stmts.push(
      env.DB.prepare(
        `INSERT INTO billing_subscriptions (
           id, license_id, provider, external_customer_id,
           external_subscription_id, external_plan_id, billing_interval,
           provider_status, currency, unit_amount_minor,
           current_period_start, current_period_end,
           cancel_at_period_end, last_payment_at, created_at, updated_at
         ) VALUES (
           ?1, ?2, 'lynk', ?3,
           ?4, ?5, ?6,
           'active', 'IDR', ?7,
           ?8, ?9,
           1, ?10, ?10, ?10
         )`
      ).bind(
        subId,
        licenseRow.id,
        customerEmail,
        `lynk_sub_${refId}`,
        mapping.plan_code,
        mapping.billing_interval,
        grandTotal,
        periodStart,
        periodEnd,
        ctx.nowIso
      )
    );
  }

  await env.DB.batch(stmts);
  return { license: licenseRow, licenseKey };
}

/**
 * POST /v1/billing/webhooks/lynk
 * Direct Lynk.id `payment.received` webhook receiver.
 */
export async function handleLynkWebhook(
  request: Request,
  env: Env,
  ctx: RequestContext
): Promise<Response> {
  const merchantKey = resolveLynkMerchantKey(env);
  if (!merchantKey) {
    throw new ApiError({
      code: "SERVICE_UNAVAILABLE",
      status: 503,
      message: "Lynk.id webhook merchant key is not configured on this server.",
      retryable: false,
    });
  }

  const signatureHeader = request.headers.get("X-Lynk-Signature")?.trim() ?? "";
  if (!signatureHeader) {
    throw new ApiError({
      code: "INVALID_WEBHOOK_SIGNATURE",
      status: 401,
      message: "Missing X-Lynk-Signature header.",
      retryable: false,
    });
  }

  const rawText = await request.text();
  let parsed: Record<string, unknown>;
  try {
    const json = JSON.parse(rawText);
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      throw new Error("Invalid root object");
    }
    parsed = json as Record<string, unknown>;
  } catch {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "Malformed Lynk.id webhook JSON payload.",
      retryable: false,
    });
  }

  const eventName = typeof parsed.event === "string" ? parsed.event.trim() : "";
  const dataObj =
    parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)
      ? (parsed.data as Record<string, unknown>)
      : null;
  const messageId =
    dataObj && typeof dataObj.message_id === "string" ? dataObj.message_id.trim() : "";
  const messageAction =
    dataObj && typeof dataObj.message_action === "string"
      ? dataObj.message_action.trim().toUpperCase()
      : "";
  const msgData =
    dataObj?.message_data &&
    typeof dataObj.message_data === "object" &&
    !Array.isArray(dataObj.message_data)
      ? (dataObj.message_data as Record<string, unknown>)
      : null;

  const refId =
    msgData && typeof msgData.refId === "string" ? msgData.refId.trim() : "";
  const totalsObj =
    msgData?.totals && typeof msgData.totals === "object" && !Array.isArray(msgData.totals)
      ? (msgData.totals as Record<string, unknown>)
      : null;
  const rawGrandTotal = totalsObj?.grandTotal;
  const amountStr =
    typeof rawGrandTotal === "number" && Number.isFinite(rawGrandTotal)
      ? String(Math.trunc(rawGrandTotal))
      : typeof rawGrandTotal === "string" && rawGrandTotal.trim().length > 0
      ? rawGrandTotal.trim()
      : "";

  if (!refId || !messageId || !amountStr) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "Missing required Lynk.id signature fields (refId, message_id, or totals.grandTotal).",
      retryable: false,
    });
  }

  const isSigValid = await verifyLynkWebhookSignature({
    amount: amountStr,
    refId,
    messageId,
    receivedSignature: signatureHeader,
    merchantKey,
  });

  if (!isSigValid) {
    throw new ApiError({
      code: "INVALID_WEBHOOK_SIGNATURE",
      status: 401,
      message: "Invalid X-Lynk-Signature digest.",
      retryable: false,
    });
  }

  // Idempotency guard: if `refId` was already processed, acknowledge 200 immediately
  const existingOrder = await env.DB.prepare(
    "SELECT * FROM lynk_webhook_orders WHERE ref_id = ?1 LIMIT 1"
  )
    .bind(refId)
    .first<LynkWebhookOrderRow>();

  if (existingOrder) {
    return jsonResponse(
      {
        ok: true,
        idempotent_replay: true,
        ref_id: refId,
        order_status: existingOrder.status,
        license_id: existingOrder.license_id,
      },
      200,
      { "X-Request-Id": ctx.requestId }
    );
  }

  // Ignore non-payment or non-SUCCESS events gracefully with 200
  if (eventName !== "payment.received" || (messageAction && messageAction !== "SUCCESS")) {
    return jsonResponse(
      {
        ok: true,
        ignored_event: eventName || "unknown",
        message_action: messageAction,
      },
      200,
      { "X-Request-Id": ctx.requestId }
    );
  }

  const grandTotal = Number.parseInt(amountStr, 10) || 0;
  const customerObj =
    msgData?.customer && typeof msgData.customer === "object" && !Array.isArray(msgData.customer)
      ? (msgData.customer as Record<string, unknown>)
      : null;
  const customerEmail =
    customerObj && typeof customerObj.email === "string" && customerObj.email.trim().length > 0
      ? customerObj.email.trim().toLowerCase()
      : null;
  const customerName =
    customerObj && typeof customerObj.name === "string" && customerObj.name.trim().length > 0
      ? customerObj.name.trim().slice(0, 120)
      : null;
  const customerPhone =
    customerObj && typeof customerObj.phone === "string" && customerObj.phone.trim().length > 0
      ? customerObj.phone.trim().slice(0, 40)
      : null;
  const voucherCode =
    msgData && typeof msgData.voucherCode === "string" && msgData.voucherCode.trim().length > 0
      ? msgData.voucherCode.trim().slice(0, 64)
      : null;
  const occurredAt =
    msgData && typeof msgData.createdAt === "string" && msgData.createdAt.trim().length > 0
      ? msgData.createdAt.trim()
      : ctx.nowIso;

  const rawItems = Array.isArray(msgData?.items) ? msgData!.items : [];
  const extractedItems: Array<{ uuid: string | null; title: string | null }> = rawItems.map(
    (entry) => {
      const obj =
        entry && typeof entry === "object" && !Array.isArray(entry)
          ? (entry as Record<string, unknown>)
          : {};
      return {
        uuid: typeof obj.uuid === "string" && obj.uuid.trim() ? obj.uuid.trim() : null,
        title: typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : null,
      };
    }
  );

  const mappingsRes = await env.DB.prepare(
    "SELECT * FROM lynk_product_mappings WHERE enabled = 1 ORDER BY created_at ASC"
  ).all<LynkProductMappingRow>();
  const mappings = mappingsRes.results ?? [];

  const { mapping, matchedItem, isStockStudioTitle } = matchLynkItemToMapping(
    extractedItems,
    mappings
  );

  const orderId = generatePrefixedId("lko", ctx.now.getTime());

  // Case 1: Product on the same Lynk.id account unrelated to StockStudio Pro
  if (!mapping && !isStockStudioTitle) {
    await env.DB.prepare(
      `INSERT INTO lynk_webhook_orders (
         id, ref_id, message_id, event_name, status, status_reason,
         customer_email, customer_name, customer_phone,
         product_uuid, product_title, grand_total, voucher_code,
         payload_json, occurred_at, created_at, updated_at
       ) VALUES (
         ?1, ?2, ?3, ?4, 'ignored_non_stockstudio', ?5,
         ?6, ?7, ?8,
         ?9, ?10, ?11, ?12,
         ?13, ?14, ?15, ?15
       )`
    )
      .bind(
        orderId,
        refId,
        messageId,
        eventName,
        "Product UUID and title do not belong to StockStudio Pro mappings.",
        customerEmail,
        customerName,
        customerPhone,
        matchedItem?.uuid ?? null,
        matchedItem?.title ?? null,
        grandTotal,
        voucherCode,
        rawText,
        occurredAt,
        ctx.nowIso
      )
      .run();

    return jsonResponse(
      {
        ok: true,
        order_status: "ignored_non_stockstudio",
        ref_id: refId,
      },
      200,
      { "X-Request-Id": ctx.requestId }
    );
  }

  // Case 2: StockStudio title detected, but unmapped UUID/title OR invalid email OR suspicious underpayment
  let reviewReason: string | null = null;
  if (!mapping) {
    reviewReason = `Unmapped StockStudio product: '${matchedItem?.title ?? "unknown"}' (UUID: ${matchedItem?.uuid ?? "none"}).`;
  } else if (!customerEmail || !customerEmail.includes("@")) {
    reviewReason = "Missing or invalid customer email in Lynk.id checkout payload.";
  } else if (grandTotal < mapping.min_expected_amount_idr) {
    reviewReason = `Grand total IDR ${grandTotal} is below minimum safety threshold IDR ${mapping.min_expected_amount_idr} for '${mapping.plan_name}'.`;
  }

  if (!mapping || reviewReason || !customerEmail) {
    await env.DB.prepare(
      `INSERT INTO lynk_webhook_orders (
         id, ref_id, message_id, event_name, status, status_reason,
         customer_email, customer_name, customer_phone,
         product_uuid, product_title, grand_total, voucher_code, plan_code,
         payload_json, occurred_at, created_at, updated_at
       ) VALUES (
         ?1, ?2, ?3, ?4, 'needs_review', ?5,
         ?6, ?7, ?8,
         ?9, ?10, ?11, ?12, ?13,
         ?14, ?15, ?16, ?16
       )`
    )
      .bind(
        orderId,
        refId,
        messageId,
        eventName,
        reviewReason ?? "Manual review required.",
        customerEmail,
        customerName,
        customerPhone,
        matchedItem?.uuid ?? null,
        matchedItem?.title ?? null,
        grandTotal,
        voucherCode,
        mapping?.plan_code ?? null,
        rawText,
        occurredAt,
        ctx.nowIso
      )
      .run();

    return jsonResponse(
      {
        ok: true,
        order_status: "needs_review",
        reason: reviewReason,
        ref_id: refId,
      },
      200,
      { "X-Request-Id": ctx.requestId }
    );
  }

  // Auto-bind Lynk product UUID onto pre-seeded mapping if matched by normalized title for the first time
  if (!mapping.lynk_product_uuid && matchedItem?.uuid) {
    await env.DB.prepare(
      `UPDATE lynk_product_mappings
       SET lynk_product_uuid = ?2, updated_at = ?3
       WHERE id = ?1 AND lynk_product_uuid IS NULL`
    )
      .bind(mapping.id, matchedItem.uuid, ctx.nowIso)
      .run()
      .catch(() => undefined);
  }

  // Case 3: Issue license automatically & send transactional email
  const { license, licenseKey } = await issueLicenseForLynkMapping({
    env,
    ctx,
    mapping,
    refId,
    customerEmail,
    customerName,
    grandTotal,
    actorType: "billing_webhook",
    actorId: "lynk_webhook",
  });

  const emailRes = await sendLicenseDeliveryEmail(env, {
    toEmail: customerEmail,
    toName: customerName,
    licenseKey,
    planName: license.plan_name,
    deviceLimit: license.device_limit,
    expiresAt: license.expires_at,
    refId,
  });

  const finalOrderStatus = emailRes.status === "failed" ? "email_failed" : "issued";

  await env.DB.prepare(
    `INSERT INTO lynk_webhook_orders (
       id, ref_id, message_id, event_name, status, status_reason,
       customer_email, customer_name, customer_phone,
       product_uuid, product_title, grand_total, voucher_code,
       plan_code, license_id,
       email_delivery_status, email_provider, email_sent_at, email_error,
       payload_json, occurred_at, created_at, updated_at
     ) VALUES (
       ?1, ?2, ?3, ?4, ?5, ?6,
       ?7, ?8, ?9,
       ?10, ?11, ?12, ?13,
       ?14, ?15,
       ?16, ?17, ?18, ?19,
       ?20, ?21, ?22, ?22
     )`
  )
    .bind(
      orderId,
      refId,
      messageId,
      eventName,
      finalOrderStatus,
      emailRes.error,
      customerEmail,
      customerName,
      customerPhone,
      matchedItem?.uuid ?? null,
      matchedItem?.title ?? null,
      grandTotal,
      voucherCode,
      mapping.plan_code,
      license.id,
      emailRes.status,
      emailRes.provider,
      emailRes.status === "sent" ? ctx.nowIso : null,
      emailRes.error,
      rawText,
      occurredAt,
      ctx.nowIso
    )
    .run();

  return jsonResponse(
    {
      ok: true,
      order_status: finalOrderStatus,
      ref_id: refId,
      license_id: license.id,
      plan_code: license.plan_code,
      device_limit: license.device_limit,
      email_delivery_status: emailRes.status,
    },
    200,
    { "X-Request-Id": ctx.requestId }
  );
}

/**
 * POST /v1/licenses/claim-order
 * Self-serve buyer recovery & instant desktop activation using `(email + Lynk refId)`.
 * Security: Only rotates & reveals/activates when the issued license has NOT yet been
 * activated on any device (`status === 'pending_activation' && active_devices_count === 0`),
 * preventing anyone from hijacking an already-active license.
 */
export async function handleClaimLynkOrder(
  request: Request,
  env: Env,
  ctx: RequestContext
): Promise<Response> {
  validateClientHeaders(request, env, ctx);
  const nowEpochSec = Math.floor(ctx.now.getTime() / 1000);

  await checkRateLimit({
    db: env.DB,
    bucketKey: `claim_order_ip:${ctx.ipHash}`,
    nowEpochSec,
    windowSeconds: 900,
    maxAttempts: 10,
    lockoutSeconds: 900,
  });

  const body = await parseJsonBody<{
    email?: unknown;
    ref_id?: unknown;
    device?: unknown;
  }>(request);

  const email =
    typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const refId =
    typeof body.ref_id === "string" ? body.ref_id.trim() : "";

  if (!email || !email.includes("@") || !refId || refId.length < 8) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "Masukkan Email pembelian dan Ref ID transaksi Lynk.id yang valid.",
    });
  }

  const order = await env.DB.prepare(
    `SELECT * FROM lynk_webhook_orders
     WHERE ref_id = ?1 AND LOWER(customer_email) = ?2
     LIMIT 1`
  )
    .bind(refId, email)
    .first<LynkWebhookOrderRow>();

  if (!order || !order.license_id) {
    throw new ApiError({
      code: "ORDER_NOT_CLAIMABLE",
      status: 404,
      message:
        "Pesanan tidak ditemukan atau masih dalam peninjauan. Pastikan Email dan Ref ID transaksi Lynk.id sudah benar.",
      retryable: false,
    });
  }

  const license = await env.DB.prepare("SELECT * FROM licenses WHERE id = ?1")
    .bind(order.license_id)
    .first<LicenseRow>();

  if (!license || license.status === "revoked" || license.status === "suspended") {
    throw new ApiError({
      code: "ORDER_NOT_CLAIMABLE",
      status: 403,
      message: "Lisensi untuk pesanan ini tidak aktif atau telah dicabut.",
      retryable: false,
    });
  }

  if (license.status !== "pending_activation" || license.active_devices_count > 0) {
    throw new ApiError({
      code: "ORDER_NOT_CLAIMABLE",
      status: 409,
      message:
        "Lisensi pesanan ini sudah pernah diaktifkan. Gunakan License Key yang sudah Anda simpan atau hubungi Admin jika ingin pindah perangkat.",
      retryable: false,
    });
  }

  // Rotate one-time key safely while still unactivated (`active_devices_count === 0`)
  const { licenseKey, keyPrefix } = generateLicenseKey();
  const keyHash = await hashLicenseKey(env.LICENSE_KEY_PEPPER, licenseKey);

  // If `device` is supplied (direct claim inside StockStudio Pro Desktop!), activate immediately
  if (body.device !== undefined && body.device !== null) {
    const device = validateDeviceInput(body.device, true);
    const activationId = generatePrefixedId("act", ctx.now.getTime());
    const { activationToken, tokenPrefix } = generateActivationToken(activationId);
    const tokenHash = await hashActivationToken(activationToken);

    const updatedLicense: LicenseRow = {
      ...license,
      key_prefix: keyPrefix,
      key_hash: keyHash,
      status: "active",
      activated_at: ctx.nowIso,
      active_devices_count: 1,
      updated_at: ctx.nowIso,
    };

    const leasePayload = buildSignedLeasePayload({
      env,
      now: ctx.now,
      license: updatedLicense,
      activationId,
      deviceId: device.deviceId,
      deviceFingerprint: device.deviceFingerprint,
    });
    const leaseToken = await signEntitlementLease(
      leasePayload,
      env.LICENSE_SIGNING_PRIVATE_KEY_JWK
    );

    const rotateAndClaim = await env.DB.prepare(
      `UPDATE licenses
       SET key_prefix = ?2,
           key_hash = ?3,
           status = 'active',
           activated_at = ?4,
           active_devices_count = 1,
           updated_at = ?4
       WHERE id = ?1
         AND status = 'pending_activation'
         AND active_devices_count = 0`
    )
      .bind(license.id, keyPrefix, keyHash, ctx.nowIso)
      .run();

    if ((rotateAndClaim.meta?.changes ?? 0) === 0) {
      throw new ApiError({
        code: "ORDER_NOT_CLAIMABLE",
        status: 409,
        message: "Pesanan ini baru saja diaktifkan di perangkat lain.",
        retryable: false,
      });
    }

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO devices (
           id, device_fingerprint, device_name, platform, os_version, arch,
           last_app_version, first_seen_at, last_seen_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?8)
         ON CONFLICT(id) DO UPDATE SET
           device_fingerprint = excluded.device_fingerprint,
           device_name = excluded.device_name,
           platform = excluded.platform,
           os_version = excluded.os_version,
           arch = excluded.arch,
           last_app_version = excluded.last_app_version,
           last_seen_at = excluded.last_seen_at,
           updated_at = excluded.updated_at`
      ).bind(
        device.deviceId,
        device.deviceFingerprint,
        device.deviceName,
        device.platform,
        device.osVersion,
        device.arch,
        device.appVersion,
        ctx.nowIso
      ),
      env.DB.prepare(
        `INSERT INTO activations (
           id, license_id, device_id, device_fingerprint,
           device_name_snapshot, app_version_snapshot,
           token_prefix, token_hash, status,
           last_lease_jti, last_lease_issued_at, last_lease_expires_at,
           activated_at, last_validated_at, last_seen_ip_hash,
           created_at, updated_at
         ) VALUES (
           ?1, ?2, ?3, ?4,
           ?5, ?6,
           ?7, ?8, 'active',
           ?9, ?10, ?11,
           ?10, ?10, ?12,
           ?10, ?10
         )`
      ).bind(
        activationId,
        updatedLicense.id,
        device.deviceId,
        device.deviceFingerprint,
        device.deviceName,
        device.appVersion,
        tokenPrefix,
        tokenHash,
        leasePayload.jti,
        ctx.nowIso,
        leasePayload.exp,
        ctx.ipHash
      ),
      prepareLicenseEventStatement(env.DB, {
        now: ctx.now,
        nowIso: ctx.nowIso,
        licenseId: updatedLicense.id,
        activationId,
        deviceId: device.deviceId,
        eventType: "license.activated",
        actorType: "client",
        actorId: device.deviceId,
        previousStatus: "pending_activation",
        newStatus: "active",
        ipHash: ctx.ipHash,
        userAgent: ctx.userAgent,
        metadata: {
          claimed_via_lynk_ref_id: refId,
          device_name: device.deviceName,
        },
      }),
    ]);

    return jsonResponse(
      {
        ok: true,
        activated: true,
        license_key: licenseKey,
        activation_id: activationId,
        activation_token: activationToken,
        license: formatLicenseSummary(updatedLicense),
        lease: leasePayload,
        lease_token: leaseToken,
        server_time: ctx.nowIso,
      },
      200,
      { "X-Request-Id": ctx.requestId }
    );
  }

  // Web / resend-only claim without `device`
  await env.DB.prepare(
    `UPDATE licenses
     SET key_prefix = ?2, key_hash = ?3, updated_at = ?4
     WHERE id = ?1 AND status = 'pending_activation' AND active_devices_count = 0`
  )
    .bind(license.id, keyPrefix, keyHash, ctx.nowIso)
    .run();

  const emailRes = await sendLicenseDeliveryEmail(env, {
    toEmail: email,
    toName: order.customer_name,
    licenseKey,
    planName: license.plan_name,
    deviceLimit: license.device_limit,
    expiresAt: license.expires_at,
    refId,
  });

  if (emailRes.status === "sent") {
    await env.DB.prepare(
      `UPDATE lynk_webhook_orders
       SET status = 'issued',
           email_delivery_status = 'sent',
           email_provider = ?2,
           email_sent_at = ?3,
           email_error = NULL,
           updated_at = ?3
       WHERE id = ?1`
    )
      .bind(order.id, emailRes.provider, ctx.nowIso)
      .run();
  }

  return jsonResponse(
    {
      ok: true,
      activated: false,
      license_key: licenseKey,
      email_delivery_status: emailRes.status,
      license: formatLicenseSummary({
        ...license,
        key_prefix: keyPrefix,
      }),
      server_time: ctx.nowIso,
    },
    200,
    { "X-Request-Id": ctx.requestId }
  );
}

// =============================================================================
// Admin Endpoints for Lynk.id Product Mappings & Webhook Order Review Queue
// =============================================================================

export async function handleAdminListLynkMappings(
  request: Request,
  env: Env,
  ctx: RequestContext
): Promise<Response> {
  await authenticateAdmin(request, env, ctx, [
    "super_admin",
    "support_admin",
    "billing_system",
    "read_only",
  ]);

  const rows = await env.DB.prepare(
    "SELECT * FROM lynk_product_mappings ORDER BY created_at ASC"
  ).all<LynkProductMappingRow>();

  return jsonResponse(
    {
      ok: true,
      items: rows.results ?? [],
      server_time: ctx.nowIso,
    },
    200,
    { "X-Request-Id": ctx.requestId }
  );
}

export async function handleAdminUpsertLynkMapping(
  request: Request,
  env: Env,
  ctx: RequestContext,
  mappingId?: string
): Promise<Response> {
  await authenticateAdmin(request, env, ctx, ["super_admin", "billing_system"]);

  const body = await parseJsonBody<{
    lynk_product_uuid?: unknown;
    product_title_match?: unknown;
    plan_code?: unknown;
    plan_name?: unknown;
    license_type?: unknown;
    billing_interval?: unknown;
    duration_days?: unknown;
    default_device_limit?: unknown;
    min_expected_amount_idr?: unknown;
    enabled?: unknown;
  }>(request);

  const titleMatch = normalizeLynkProductTitle(body.product_title_match);
  const planCode = typeof body.plan_code === "string" ? body.plan_code.trim() : "";
  const planName = typeof body.plan_name === "string" ? body.plan_name.trim() : "";
  const licenseType = body.license_type as LicenseType;
  const billingInterval = body.billing_interval as BillingInterval;

  if (!titleMatch || !planCode || !planName) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "'product_title_match', 'plan_code', and 'plan_name' are required.",
    });
  }
  if (licenseType !== "perpetual" && licenseType !== "subscription") {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "'license_type' must be 'perpetual' or 'subscription'.",
    });
  }
  if (
    billingInterval !== "lifetime" &&
    billingInterval !== "monthly" &&
    billingInterval !== "yearly"
  ) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "'billing_interval' must be 'lifetime', 'monthly', or 'yearly'.",
    });
  }

  const lynkUuid =
    typeof body.lynk_product_uuid === "string" && body.lynk_product_uuid.trim().length > 0
      ? body.lynk_product_uuid.trim()
      : null;
  const durationDays =
    licenseType === "perpetual"
      ? null
      : Math.max(1, Number(body.duration_days) || 90);
  const deviceLimit = Math.min(100, Math.max(1, Math.trunc(Number(body.default_device_limit) || 1)));
  const minAmount = Math.max(0, Math.trunc(Number(body.min_expected_amount_idr) || 0));
  const enabled = body.enabled === false || body.enabled === 0 ? 0 : 1;

  const id = mappingId ?? generatePrefixedId("lmap", ctx.now.getTime());

  await env.DB.prepare(
    `INSERT INTO lynk_product_mappings (
       id, lynk_product_uuid, product_title_match, plan_code, plan_name,
       license_type, billing_interval, duration_days, default_device_limit,
       min_expected_amount_idr, enabled, created_at, updated_at
     ) VALUES (
       ?1, ?2, ?3, ?4, ?5,
       ?6, ?7, ?8, ?9,
       ?10, ?11, ?12, ?12
     )
     ON CONFLICT(id) DO UPDATE SET
       lynk_product_uuid = excluded.lynk_product_uuid,
       product_title_match = excluded.product_title_match,
       plan_code = excluded.plan_code,
       plan_name = excluded.plan_name,
       license_type = excluded.license_type,
       billing_interval = excluded.billing_interval,
       duration_days = excluded.duration_days,
       default_device_limit = excluded.default_device_limit,
       min_expected_amount_idr = excluded.min_expected_amount_idr,
       enabled = excluded.enabled,
       updated_at = excluded.updated_at`
  )
    .bind(
      id,
      lynkUuid,
      titleMatch,
      planCode,
      planName,
      licenseType,
      billingInterval,
      durationDays,
      deviceLimit,
      minAmount,
      enabled,
      ctx.nowIso
    )
    .run();

  const saved = await env.DB.prepare(
    "SELECT * FROM lynk_product_mappings WHERE id = ?1"
  )
    .bind(id)
    .first<LynkProductMappingRow>();

  return jsonResponse(
    {
      ok: true,
      mapping: saved,
      server_time: ctx.nowIso,
    },
    mappingId ? 200 : 201,
    { "X-Request-Id": ctx.requestId }
  );
}

export async function handleAdminListLynkOrders(
  request: Request,
  env: Env,
  ctx: RequestContext
): Promise<Response> {
  await authenticateAdmin(request, env, ctx, [
    "super_admin",
    "support_admin",
    "billing_system",
    "read_only",
  ]);

  const url = new URL(request.url);
  const statusFilter = url.searchParams.get("status")?.trim() || null;

  const rows = statusFilter
    ? await env.DB.prepare(
        `SELECT * FROM lynk_webhook_orders
         WHERE status = ?1
         ORDER BY created_at DESC
         LIMIT 100`
      )
        .bind(statusFilter)
        .all<LynkWebhookOrderRow>()
    : await env.DB.prepare(
        `SELECT * FROM lynk_webhook_orders
         ORDER BY created_at DESC
         LIMIT 100`
      ).all<LynkWebhookOrderRow>();

  return jsonResponse(
    {
      ok: true,
      items: (rows.results ?? []).map((r) => ({
        ...r,
        payload_json: undefined,
      })),
      server_time: ctx.nowIso,
    },
    200,
    { "X-Request-Id": ctx.requestId }
  );
}

export async function handleAdminFulfillLynkOrder(
  request: Request,
  env: Env,
  ctx: RequestContext,
  orderId: string
): Promise<Response> {
  const admin = await authenticateAdmin(request, env, ctx, [
    "super_admin",
    "billing_system",
  ]);

  const order = await env.DB.prepare(
    "SELECT * FROM lynk_webhook_orders WHERE id = ?1 LIMIT 1"
  )
    .bind(orderId)
    .first<LynkWebhookOrderRow>();

  if (!order) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 404,
      message: "Lynk.id webhook order not found.",
    });
  }

  const body = await parseJsonBody<{
    mapping_id?: unknown;
    customer_email?: unknown;
  }>(request);

  const targetEmail =
    typeof body.customer_email === "string" && body.customer_email.trim().includes("@")
      ? body.customer_email.trim().toLowerCase()
      : order.customer_email;

  if (!targetEmail || !targetEmail.includes("@")) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "A valid customer_email is required to fulfill this order.",
    });
  }

  // If no license issued yet (`needs_review`), issue now using selected `mapping_id` or order's `plan_code`
  if (!order.license_id) {
    const mapping =
      typeof body.mapping_id === "string" && body.mapping_id.trim()
        ? await env.DB.prepare("SELECT * FROM lynk_product_mappings WHERE id = ?1")
            .bind(body.mapping_id.trim())
            .first<LynkProductMappingRow>()
        : order.plan_code
        ? await env.DB.prepare(
            "SELECT * FROM lynk_product_mappings WHERE plan_code = ?1 LIMIT 1"
          )
            .bind(order.plan_code)
            .first<LynkProductMappingRow>()
        : null;

    if (!mapping) {
      throw new ApiError({
        code: "INVALID_REQUEST",
        status: 400,
        message: "Select a valid 'mapping_id' to fulfill this unmapped Lynk.id order.",
      });
    }

    const { license, licenseKey } = await issueLicenseForLynkMapping({
      env,
      ctx,
      mapping,
      refId: order.ref_id,
      customerEmail: targetEmail,
      customerName: order.customer_name,
      grandTotal: order.grand_total,
      actorType: "admin",
      actorId: admin.id,
    });

    const emailRes = await sendLicenseDeliveryEmail(env, {
      toEmail: targetEmail,
      toName: order.customer_name,
      licenseKey,
      planName: license.plan_name,
      deviceLimit: license.device_limit,
      expiresAt: license.expires_at,
      refId: order.ref_id,
    });

    const nextStatus = emailRes.status === "failed" ? "email_failed" : "issued";
    await env.DB.prepare(
      `UPDATE lynk_webhook_orders
       SET status = ?2,
           status_reason = NULL,
           customer_email = ?3,
           plan_code = ?4,
           license_id = ?5,
           email_delivery_status = ?6,
           email_provider = ?7,
           email_sent_at = ?8,
           email_error = ?9,
           updated_at = ?10
       WHERE id = ?1`
    )
      .bind(
        order.id,
        nextStatus,
        targetEmail,
        mapping.plan_code,
        license.id,
        emailRes.status,
        emailRes.provider,
        emailRes.status === "sent" ? ctx.nowIso : null,
        emailRes.error,
        ctx.nowIso
      )
      .run();

    return jsonResponse(
      {
        ok: true,
        order_status: nextStatus,
        license_id: license.id,
        one_time_license_key: licenseKey,
        email_delivery_status: emailRes.status,
        server_time: ctx.nowIso,
      },
      200,
      { "X-Request-Id": ctx.requestId }
    );
  }

  throw new ApiError({
    code: "IDEMPOTENCY_CONFLICT",
    status: 409,
    message: "A license has already been issued for this Lynk.id order.",
    details: { license_id: order.license_id },
  });
}
