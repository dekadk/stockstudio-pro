// =============================================================================
// StockStudio Pro License API — 1x 7-Day Free Trial Engine (Uninstall-Proof)
//
// Security & Anti-Abuse Invariants:
// - Enforces strictly ONE 7-day trial per physical machine (`device_fingerprint`
//   AND optional SMBIOS/hardware UUID `hardware_fingerprint`) in `trial_consumptions`.
// - Uninstalling & reinstalling StockStudio Pro within the original 7-day window
//   restores the SAME trial license with its ORIGINAL `expires_at` (never resets
//   the 7-day countdown!).
// - Once the 7-day window expires, neither self-serve trial claim NOR entering
//   a brand-new `trial_7d` license key can activate on that physical device.
// =============================================================================

import {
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
  ActivationRow,
  Env,
  LicenseEntitlements,
  LicenseRow,
  RequestContext,
  TrialConsumptionRow,
} from "./types";
import {
  buildSignedLeasePayload,
  checkRateLimit,
  DEFAULT_ENTITLEMENTS,
  formatLicenseSummary,
  getExpectedProductId,
  isSubscriptionExpired,
  parseJsonBody,
  prepareLicenseEventStatement,
  validateClientHeaders,
  validateDeviceInput,
} from "./utils";

export const TRIAL_PLAN_CODE = "trial_7d";
export const TRIAL_PLAN_NAME = "Trial 7 Hari";
export const TRIAL_DURATION_DAYS = 7;
export const TRIAL_DURATION_MS = TRIAL_DURATION_DAYS * 24 * 60 * 60 * 1000;

export const TRIAL_ALREADY_USED_MESSAGE =
  "Perangkat ini sudah pernah menggunakan Trial Gratis 7 Hari. Silakan pilih paket 3 Bulan, 1 Tahun, atau Lifetime untuk melanjutkan.";

export async function hashTrialEmail(rawEmail: string): Promise<string> {
  const clean = rawEmail.trim().toLowerCase();
  return sha256Hex(`StockStudioPro:trial-email:v1:${clean}`);
}

export async function findTrialConsumptionForDevice(
  db: D1Database,
  deviceFingerprint: string,
  hardwareFingerprint: string | null
): Promise<TrialConsumptionRow | null> {
  if (hardwareFingerprint) {
    return await db
      .prepare(
        `SELECT * FROM trial_consumptions
         WHERE device_fingerprint = ?1 OR hardware_fingerprint = ?2
         ORDER BY CASE WHEN device_fingerprint = ?1 THEN 0 ELSE 1 END ASC
         LIMIT 1`
      )
      .bind(deviceFingerprint, hardwareFingerprint)
      .first<TrialConsumptionRow>();
  }

  return await db
    .prepare(
      `SELECT * FROM trial_consumptions
       WHERE device_fingerprint = ?1
       LIMIT 1`
    )
    .bind(deviceFingerprint)
    .first<TrialConsumptionRow>();
}

/**
 * POST /v1/licenses/trial
 * Claims the 1x 7-day full-feature trial for this physical device, or restores
 * remaining time on the original trial if reinstalled before day 7.
 */
export async function handleClaimFreeTrial(
  request: Request,
  env: Env,
  ctx: RequestContext
): Promise<Response> {
  validateClientHeaders(request, env, ctx);
  const nowEpochSec = Math.floor(ctx.now.getTime() / 1000);

  // Per-IP rate limit: max 10 trial claim attempts per hour
  await checkRateLimit({
    db: env.DB,
    bucketKey: `trial_ip:${ctx.ipHash}`,
    nowEpochSec,
    windowSeconds: 3600,
    maxAttempts: 10,
  });

  const body = await parseJsonBody<{
    device?: unknown;
    customer_email?: unknown;
    customer_name?: unknown;
  }>(request);

  const device = validateDeviceInput(body.device, true);

  let customerEmail: string | null = null;
  let emailHash: string | null = null;
  if (
    typeof body.customer_email === "string" &&
    body.customer_email.trim().length > 0
  ) {
    const cleanEmail = body.customer_email.trim().toLowerCase();
    if (!cleanEmail.includes("@") || !cleanEmail.includes(".") || cleanEmail.length > 160) {
      throw new ApiError({
        code: "INVALID_REQUEST",
        status: 400,
        message: "Format alamat email tidak valid.",
      });
    }
    customerEmail = cleanEmail;
    emailHash = await hashTrialEmail(cleanEmail);
  }

  const customerName =
    typeof body.customer_name === "string" && body.customer_name.trim().length > 0
      ? body.customer_name.trim().slice(0, 120)
      : null;

  // Upsert physical device metadata
  await env.DB.prepare(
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
  )
    .bind(
      device.deviceId,
      device.deviceFingerprint,
      device.deviceName,
      device.platform,
      device.osVersion,
      device.arch,
      device.appVersion,
      ctx.nowIso
    )
    .run();

  // Check permanent hardware trial ledger
  const existingTrial = await findTrialConsumptionForDevice(
    env.DB,
    device.deviceFingerprint,
    device.hardwareFingerprint
  );

  if (existingTrial) {
    const existingLicense = await env.DB.prepare(
      "SELECT * FROM licenses WHERE id = ?1"
    )
      .bind(existingTrial.license_id)
      .first<LicenseRow>();

    // Honest reinstall within the ORIGINAL 7-day window: restore remaining hours/days without resetting clock!
    if (
      existingLicense &&
      existingLicense.status !== "revoked" &&
      existingLicense.status !== "suspended" &&
      existingLicense.status !== "expired" &&
      !isSubscriptionExpired(existingLicense, ctx.now)
    ) {
      const existingAct = await env.DB.prepare(
        `SELECT * FROM activations
         WHERE license_id = ?1 AND status = 'active'
         ORDER BY activated_at ASC
         LIMIT 1`
      )
        .bind(existingLicense.id)
        .first<ActivationRow>();

      const activationId =
        existingAct?.id ?? generatePrefixedId("act", ctx.now.getTime());
      const { activationToken, tokenPrefix } = generateActivationToken(activationId);
      const tokenHash = await hashActivationToken(activationToken);

      const activeLicense: LicenseRow = {
        ...existingLicense,
        status: "active",
        active_devices_count: 1,
      };

      const leasePayload = buildSignedLeasePayload({
        env,
        now: ctx.now,
        license: activeLicense,
        activationId,
        deviceId: device.deviceId,
        deviceFingerprint: device.deviceFingerprint,
      });
      const leaseToken = await signEntitlementLease(
        leasePayload,
        env.LICENSE_SIGNING_PRIVATE_KEY_JWK
      );

      const batchStmts: D1PreparedStatement[] = [];
      if (existingAct) {
        batchStmts.push(
          env.DB.prepare(
            `UPDATE activations
             SET device_id = ?2,
                 device_fingerprint = ?3,
                 device_name_snapshot = ?4,
                 app_version_snapshot = ?5,
                 token_prefix = ?6,
                 token_hash = ?7,
                 last_lease_jti = ?8,
                 last_lease_issued_at = ?9,
                 last_lease_expires_at = ?10,
                 last_validated_at = ?9,
                 last_seen_ip_hash = ?11,
                 updated_at = ?9
             WHERE id = ?1`
          ).bind(
            existingAct.id,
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
          )
        );
      } else {
        batchStmts.push(
          env.DB.prepare(
            `UPDATE licenses
             SET status = 'active',
                 active_devices_count = 1,
                 updated_at = ?2
             WHERE id = ?1`
          ).bind(existingLicense.id, ctx.nowIso),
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
            existingLicense.id,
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
          )
        );
      }

      if (device.hardwareFingerprint && !existingTrial.hardware_fingerprint) {
        batchStmts.push(
          env.DB.prepare(
            `UPDATE trial_consumptions
             SET hardware_fingerprint = ?2
             WHERE id = ?1 AND hardware_fingerprint IS NULL`
          ).bind(existingTrial.id, device.hardwareFingerprint)
        );
      }

      batchStmts.push(
        prepareLicenseEventStatement(env.DB, {
          now: ctx.now,
          nowIso: ctx.nowIso,
          licenseId: existingLicense.id,
          activationId,
          deviceId: device.deviceId,
          eventType: "license.rebound_on_reinstall",
          actorType: "client",
          actorId: device.deviceId,
          previousStatus: existingLicense.status,
          newStatus: "active",
          ipHash: ctx.ipHash,
          userAgent: ctx.userAgent,
          metadata: {
            trial_restored_without_reset: true,
            original_expires_at: existingLicense.expires_at,
            device_name: device.deviceName,
          },
        })
      );

      await env.DB.batch(batchStmts);

      return jsonResponse(
        {
          ok: true,
          restored_existing_trial: true,
          activation_id: activationId,
          activation_token: activationToken,
          license: formatLicenseSummary(activeLicense),
          lease: leasePayload,
          lease_token: leaseToken,
          server_time: ctx.nowIso,
        },
        200,
        { "X-Request-Id": ctx.requestId }
      );
    }

    // Trial already expired / revoked / suspended -> permanently block 2nd trial on this machine!
    if (
      existingLicense &&
      existingLicense.status !== "expired" &&
      existingLicense.status !== "revoked" &&
      isSubscriptionExpired(existingLicense, ctx.now)
    ) {
      await env.DB.prepare(
        "UPDATE licenses SET status = 'expired', updated_at = ?2 WHERE id = ?1"
      )
        .bind(existingLicense.id, ctx.nowIso)
        .run();
    }

    throw new ApiError({
      code: "TRIAL_ALREADY_USED",
      status: 403,
      message: TRIAL_ALREADY_USED_MESSAGE,
      retryable: false,
      details: {
        claimed_at: existingTrial.activated_at,
        expired_at: existingTrial.expires_at,
      },
    });
  }

  // If email provided, verify that the same email wasn't already used on another trial machine
  if (emailHash) {
    const emailUsed = await env.DB.prepare(
      "SELECT id, expires_at FROM trial_consumptions WHERE email_hash = ?1 LIMIT 1"
    )
      .bind(emailHash)
      .first<{ id: string; expires_at: string }>();

    if (emailUsed) {
      throw new ApiError({
        code: "TRIAL_ALREADY_USED",
        status: 403,
        message:
          "Email ini sudah pernah digunakan untuk klaim Trial Gratis 7 Hari. Silakan pilih paket berbayar untuk melanjutkan.",
        retryable: false,
      });
    }
  }

  // Brand-new device -> issue & activate 1x 7-day full-feature trial atomically
  const licenseId = generatePrefixedId("lic", ctx.now.getTime());
  const activationId = generatePrefixedId("act", ctx.now.getTime());
  const trialLedgerId = generatePrefixedId("trl", ctx.now.getTime());

  const { licenseKey, keyPrefix } = generateLicenseKey();
  const keyHash = await hashLicenseKey(env.LICENSE_KEY_PEPPER, licenseKey);
  const pepperVersion = Number.parseInt(env.LICENSE_KEY_PEPPER_VERSION ?? "1", 10);

  const { activationToken, tokenPrefix } = generateActivationToken(activationId);
  const tokenHash = await hashActivationToken(activationToken);

  const expiresIso = new Date(ctx.now.getTime() + TRIAL_DURATION_MS)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");

  const fullEntitlements: LicenseEntitlements = {
    products: ["desktop", "vectorizer_extension"],
    features: [...DEFAULT_ENTITLEMENTS.features],
    max_accounts: null,
    updates_until: null,
    max_app_version: null,
  };

  const newLicense: LicenseRow = {
    id: licenseId,
    product_id: getExpectedProductId(env),
    key_prefix: keyPrefix,
    key_hash: keyHash,
    key_pepper_version: Number.isFinite(pepperVersion) ? pepperVersion : 1,
    plan_code: TRIAL_PLAN_CODE,
    plan_name: TRIAL_PLAN_NAME,
    license_type: "subscription",
    billing_interval: "monthly",
    status: "active",
    device_limit: 1,
    active_devices_count: 1,
    issued_at: ctx.nowIso,
    activated_at: ctx.nowIso,
    current_period_start: ctx.nowIso,
    current_period_end: expiresIso,
    expires_at: expiresIso,
    grace_until: null,
    cancel_at_period_end: 1,
    canceled_at: null,
    updates_until: null,
    max_app_version: null,
    entitlements_json: JSON.stringify(fullEntitlements),
    customer_email: customerEmail,
    customer_name: customerName,
    external_customer_id: null,
    external_order_id: null,
    suspended_at: null,
    suspension_reason: null,
    revoked_at: null,
    revocation_reason: null,
    notes: "Self-serve 1x 7-day trial",
    idempotency_key: `trial_fp_${device.deviceFingerprint}`,
    created_by: "system:trial_engine",
    created_at: ctx.nowIso,
    updated_at: ctx.nowIso,
  };

  const leasePayload = buildSignedLeasePayload({
    env,
    now: ctx.now,
    license: newLicense,
    activationId,
    deviceId: device.deviceId,
    deviceFingerprint: device.deviceFingerprint,
  });
  const leaseToken = await signEntitlementLease(
    leasePayload,
    env.LICENSE_SIGNING_PRIVATE_KEY_JWK
  );

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO licenses (
         id, product_id, key_prefix, key_hash, key_pepper_version,
         plan_code, plan_name, license_type, billing_interval,
         status, device_limit, active_devices_count,
         issued_at, activated_at, current_period_start, current_period_end, expires_at,
         cancel_at_period_end, updates_until, max_app_version, entitlements_json,
         customer_email, customer_name, notes, idempotency_key,
         created_by, created_at, updated_at
       ) VALUES (
         ?1, ?2, ?3, ?4, ?5,
         ?6, ?7, 'subscription', 'monthly',
         'active', 1, 1,
         ?8, ?8, ?8, ?9, ?9,
         1, NULL, NULL, ?10,
         ?11, ?12, ?13, ?14,
         'system:trial_engine', ?8, ?8
       )`
    ).bind(
      newLicense.id,
      newLicense.product_id,
      newLicense.key_prefix,
      newLicense.key_hash,
      newLicense.key_pepper_version,
      newLicense.plan_code,
      newLicense.plan_name,
      ctx.nowIso,
      expiresIso,
      newLicense.entitlements_json,
      customerEmail,
      customerName,
      newLicense.notes,
      newLicense.idempotency_key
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
      newLicense.id,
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
    env.DB.prepare(
      `INSERT INTO trial_consumptions (
         id, device_fingerprint, hardware_fingerprint, email_hash, ip_hash,
         license_id, device_id, device_name, platform,
         claimed_via, activated_at, expires_at, created_at
       ) VALUES (
         ?1, ?2, ?3, ?4, ?5,
         ?6, ?7, ?8, ?9,
         'app_self_serve', ?10, ?11, ?10
       )`
    ).bind(
      trialLedgerId,
      device.deviceFingerprint,
      device.hardwareFingerprint,
      emailHash,
      ctx.ipHash,
      newLicense.id,
      device.deviceId,
      device.deviceName,
      device.platform,
      ctx.nowIso,
      expiresIso
    ),
    prepareLicenseEventStatement(env.DB, {
      now: ctx.now,
      nowIso: ctx.nowIso,
      licenseId: newLicense.id,
      activationId,
      deviceId: device.deviceId,
      eventType: "license.issued",
      actorType: "system",
      actorId: "trial_engine",
      previousStatus: null,
      newStatus: "active",
      ipHash: ctx.ipHash,
      userAgent: ctx.userAgent,
      metadata: {
        plan_code: TRIAL_PLAN_CODE,
        claimed_via: "app_self_serve",
        expires_at: expiresIso,
      },
    }),
    prepareLicenseEventStatement(env.DB, {
      now: ctx.now,
      nowIso: ctx.nowIso,
      licenseId: newLicense.id,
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
        plan_code: TRIAL_PLAN_CODE,
        device_name: device.deviceName,
        platform: device.platform,
        has_hardware_fp: device.hardwareFingerprint !== null,
      },
    }),
  ]);

  return jsonResponse(
    {
      ok: true,
      restored_existing_trial: false,
      license_key: licenseKey,
      activation_id: activationId,
      activation_token: activationToken,
      license: formatLicenseSummary(newLicense),
      lease: leasePayload,
      lease_token: leaseToken,
      server_time: ctx.nowIso,
    },
    201,
    { "X-Request-Id": ctx.requestId }
  );
}
