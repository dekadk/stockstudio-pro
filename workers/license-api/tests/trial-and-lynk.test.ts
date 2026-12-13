// =============================================================================
// StockStudio Pro License API — 1x 7-Day Trial & Lynk.id Webhook Test Suite
//
// Executes against a real local Cloudflare D1 SQLite instance via Miniflare
// with migrations 0001..0006 applied.
// =============================================================================

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  generateAdminApiKey,
  generatePrefixedId,
  hashAdminApiKey,
  sha256Hex,
  verifyEntitlementLease,
} from "../src/crypto";
import { handleRequest } from "../src/index";
import { Env } from "../src/types";

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrations = [
  "0001_initial_license_schema.sql",
  "0002_admin_listing_indexes.sql",
  "0003_studio_tools.sql",
  "0004_studio_tools_icon.sql",
  "0005_market_insight.sql",
  "0006_trial_and_lynk_webhook.sql",
].map((name) => readFileSync(resolve(__dirname, "..", "migrations", name), "utf8"));

function splitSqlStatements(sql: string): string[] {
  return sql
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((stmt) => stmt.trim())
    .filter((stmt) => stmt.length > 0);
}

function randomHex(bytes = 32): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("1x 7-Day Trial Anti-Reset & Lynk.id Direct Webhook Automation", () => {
  let mf: Miniflare;
  let db: D1Database;
  let env: Env;
  let publicKeyBase64: string;
  let superAdminToken: string;
  const lynkMerchantKey = "lynk_mkey_test_99887766554433221100";

  const day0 = new Date("2026-12-11T12:00:00Z");
  const day3 = new Date("2026-12-14T12:00:00Z");
  const day8 = new Date("2026-12-19T13:00:00Z");
  const day25 = new Date("2027-01-05T12:00:00Z");

  const hwFpPc1 =
    "f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1";

  const pc1InstallA = {
    device_id: "d290f1ee-6c54-4b01-90e6-d701748f0851",
    device_fingerprint:
      "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
    hardware_fingerprint: hwFpPc1,
    device_name: "CREATOR-PC-01",
    platform: "windows",
    os_version: "10.0.26200",
    arch: "x86_64",
    app_version: "0.2.4",
  };

  // Same physical PC after uninstall & reinstall (new random device_id, same fingerprints)
  const pc1AfterReinstall = {
    ...pc1InstallA,
    device_id: "550e8400-e29b-41d4-a716-446655440000",
  };

  // Same physical PC where user even altered MachineGuid in Registry, but motherboard SMBIOS hardware_fingerprint matches!
  const pc1EditedRegedit = {
    ...pc1AfterReinstall,
    device_id: "6ba7b810-9dad-41d1-80b4-00c04fd430c8",
    device_fingerprint:
      "9999999999999999999999999999999999999999999999999999999999999999",
    hardware_fingerprint: hwFpPc1,
  };

  const pc2Fresh = {
    device_id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
    device_fingerprint:
      "b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1",
    hardware_fingerprint:
      "e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2",
    device_name: "LAPTOP-02",
    platform: "windows",
    os_version: "10.0.22631",
    arch: "x86_64",
    app_version: "0.2.4",
  };

  function clientHeaders(now = day0) {
    return {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "StockStudioPro/0.2.4 (windows; x86_64)",
      "X-Client-Product": "com.stockstudiopro.desktop",
      "X-Client-Version": "0.2.4",
      "X-Request-Timestamp": String(Math.floor(now.getTime() / 1000)),
      "X-Request-Nonce": crypto.randomUUID(),
    };
  }

  function adminHeaders() {
    return {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${superAdminToken}`,
    };
  }

  async function callApi(path: string, init: RequestInit = {}, now = day0) {
    const req = new Request(`https://license-api.test${path}`, init);
    const res = await handleRequest(req, env, now);
    const body = (await res.json()) as Record<string, any>;
    return { status: res.status, body };
  }

  async function signLynkPayload(amount: number | string, refId: string, messageId: string) {
    return sha256Hex(`${amount}${refId}${messageId}${lynkMerchantKey}`);
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response('ok'); } }",
      d1Databases: { DB: "test-trial-lynk-d1" },
    });
    db = await mf.getD1Database("DB");

    for (const sql of migrations) {
      for (const stmt of splitSqlStatements(sql)) {
        await db.prepare(stmt).run();
      }
    }

    const keyPair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const privJwk = await crypto.subtle.exportKey("jwk", keyPair.privateKey);
    const rawPub = new Uint8Array(
      (await crypto.subtle.exportKey("raw", keyPair.publicKey)) as ArrayBuffer
    );
    publicKeyBase64 = btoa(String.fromCharCode(...rawPub));

    const adminPepper = randomHex(32);
    const adminId = generatePrefixedId("adm", day0.getTime());
    const generatedAdmin = generateAdminApiKey(adminId);
    superAdminToken = generatedAdmin.adminApiKey;
    const adminHash = await hashAdminApiKey(adminPepper, superAdminToken);

    await db
      .prepare(
        `INSERT INTO signing_keys (kid, algorithm, public_key_base64, status, created_at)
         VALUES ('sspro-ed25519-test-01', 'Ed25519', ?1, 'active', ?2)`
      )
      .bind(publicKeyBase64, day0.toISOString())
      .run();

    await db
      .prepare(
        `INSERT INTO admin_api_keys (id, name, key_prefix, key_hash, role, status, created_at)
         VALUES (?1, 'Root Admin', ?2, ?3, 'super_admin', 'active', ?4)`
      )
      .bind(adminId, generatedAdmin.keyPrefix, adminHash, day0.toISOString())
      .run();

    env = {
      DB: db,
      ENVIRONMENT: "staging",
      PRODUCT_ID: "com.stockstudiopro.desktop",
      ISSUER: "stockstudiopro-license-server",
      DEFAULT_DEVICE_LIMIT: "2",
      LEASE_TTL_DAYS: "7",
      MAX_CLOCK_SKEW_SECONDS: "300",
      LICENSE_KEY_PEPPER_VERSION: "1",
      LICENSE_SIGNING_KID: "sspro-ed25519-test-01",
      LICENSE_KEY_PEPPER: randomHex(32),
      ADMIN_TOKEN_PEPPER: adminPepper,
      IP_HASH_SALT: randomHex(32),
      LICENSE_SIGNING_PRIVATE_KEY_JWK: JSON.stringify(privJwk),
      LICENSE_SIGNING_PUBLIC_KEY_BASE64: publicKeyBase64,
      LYNK_MERCHANT_KEY: lynkMerchantKey,
    };
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it("enforces 1x 7-day trial across uninstall/reinstall, MachineGuid edits, and fresh admin trial keys", async () => {
    // 1. Fresh PC claims 7-day trial
    const claim1 = await callApi(
      "/v1/licenses/trial",
      {
        method: "POST",
        headers: clientHeaders(day0),
        body: JSON.stringify({ device: pc1InstallA }),
      },
      day0
    );
    expect(claim1.status).toBe(201);
    expect(claim1.body.ok).toBe(true);
    expect(claim1.body.restored_existing_trial).toBe(false);
    expect(claim1.body.license.plan_code).toBe("trial_7d");
    expect(claim1.body.license.device_limit).toBe(1);
    expect(claim1.body.license.entitlements.products).toEqual([
      "desktop",
      "vectorizer_extension",
    ]);

    const originalExpiresAt = claim1.body.license.expires_at;
    expect(originalExpiresAt).toBe("2026-12-18T12:00:00Z");

    const verified = await verifyEntitlementLease(
      claim1.body.lease_token,
      publicKeyBase64
    );
    expect(verified.valid).toBe(true);
    expect(verified.payload?.plan_code).toBe("trial_7d");

    // 2. Honest user uninstalls & reinstalls on Day 3 -> restores remaining 4 days WITHOUT resetting expires_at!
    const claimReinstallDay3 = await callApi(
      "/v1/licenses/trial",
      {
        method: "POST",
        headers: clientHeaders(day3),
        body: JSON.stringify({ device: pc1AfterReinstall }),
      },
      day3
    );
    expect(claimReinstallDay3.status).toBe(200);
    expect(claimReinstallDay3.body.restored_existing_trial).toBe(true);
    expect(claimReinstallDay3.body.license.expires_at).toBe(originalExpiresAt);

    // 3. Day 8 (after 7 days elapsed) -> self-serve trial blocked permanently
    const claimDay8 = await callApi(
      "/v1/licenses/trial",
      {
        method: "POST",
        headers: clientHeaders(day8),
        body: JSON.stringify({ device: pc1AfterReinstall }),
      },
      day8
    );
    expect(claimDay8.status).toBe(403);
    expect(claimDay8.body.error.code).toBe("TRIAL_ALREADY_USED");

    // 4. Power user edits MachineGuid in regedit, keeps same motherboard SMBIOS hardware_fingerprint -> STILL blocked!
    const claimEditedGuid = await callApi(
      "/v1/licenses/trial",
      {
        method: "POST",
        headers: clientHeaders(day8),
        body: JSON.stringify({ device: pc1EditedRegedit }),
      },
      day8
    );
    expect(claimEditedGuid.status).toBe(403);
    expect(claimEditedGuid.body.error.code).toBe("TRIAL_ALREADY_USED");

    // 5. Cara C: Admin issues a brand-new `trial_7d` license key
    const issuedAdminTrial = await callApi(
      "/v1/admin/licenses",
      {
        method: "POST",
        headers: adminHeaders(),
        body: JSON.stringify({
          plan_code: "trial_7d",
          plan_name: "Trial 7 Hari",
          license_type: "subscription",
          billing_interval: "monthly",
          device_limit: 1,
          current_period_start: "2026-12-11T00:00:00Z",
          current_period_end: "2026-12-18T00:00:00Z",
          entitlements: { products: ["desktop", "vectorizer_extension"] },
        }),
      },
      day0
    );
    expect(issuedAdminTrial.status).toBe(201);
    const adminTrialKey = issuedAdminTrial.body.license_key as string;

    // PC1 (which already used a trial) CANNOT activate even a brand-new admin-issued trial key!
    const pc1TrySecondTrialKey = await callApi(
      "/v1/licenses/activate",
      {
        method: "POST",
        headers: clientHeaders(day8),
        body: JSON.stringify({
          license_key: adminTrialKey,
          device: pc1AfterReinstall,
        }),
      },
      day8
    );
    expect(pc1TrySecondTrialKey.status).toBe(403);
    expect(pc1TrySecondTrialKey.body.error.code).toBe("TRIAL_ALREADY_USED");

    // Fresh PC2 CAN activate that admin trial key even on Day 25, and gets a full 7x24h anchored from Day 25!
    const pc2ActivateTrialKey = await callApi(
      "/v1/licenses/activate",
      {
        method: "POST",
        headers: clientHeaders(day25),
        body: JSON.stringify({
          license_key: adminTrialKey,
          device: pc2Fresh,
        }),
      },
      day25
    );
    expect(pc2ActivateTrialKey.status).toBe(200);
    expect(pc2ActivateTrialKey.body.license.expires_at).toBe("2027-01-12T12:00:00Z");
  });

  it("verifies Lynk.id SHA-256 webhook signature, maps 3-tier plans, ignores other store items, and supports self-serve Ref ID claim", async () => {
    const refLifetime = "13f8d23beeb2aacbbc01c94060cc88d7";
    const msgId1 = "API_CALL_1744270275143115_4624014";
    const amountLifetime = 257000;

    const lifetimePayload = {
      event: "payment.received",
      data: {
        message_action: "SUCCESS",
        message_code: "0",
        message_id: msgId1,
        message_data: {
          createdAt: "2026-12-11T19:00:00",
          customer: {
            email: "buyer.lifetime@example.com",
            name: "Budi Microstock",
            phone: "081234567890",
          },
          items: [
            {
              title: "StockStudio Pro - Lifetime",
              uuid: "63cfd869524d15196a557388-lifetime-001",
              price: amountLifetime,
              qty: 1,
            },
          ],
          refId: refLifetime,
          totals: {
            grandTotal: amountLifetime,
          },
        },
      },
    };

    // 1. Tampered signature must be rejected with 401
    const badSigRes = await callApi(
      "/v1/billing/webhooks/lynk",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Lynk-Signature": "0".repeat(64),
        },
        body: JSON.stringify(lifetimePayload),
      },
      day0
    );
    expect(badSigRes.status).toBe(401);
    expect(badSigRes.body.error.code).toBe("INVALID_WEBHOOK_SIGNATURE");

    // 2. Valid signature issues Lifetime Pro (perpetual, 2 devices, unlimited updates)
    const validSig = await signLynkPayload(amountLifetime, refLifetime, msgId1);
    const okRes = await callApi(
      "/v1/billing/webhooks/lynk",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Lynk-Signature": validSig,
        },
        body: JSON.stringify(lifetimePayload),
      },
      day0
    );
    expect(okRes.status).toBe(200);
    expect(okRes.body.order_status).toBe("issued");
    expect(okRes.body.plan_code).toBe("lifetime");
    expect(okRes.body.device_limit).toBe(2);
    const issuedLicenseId = okRes.body.license_id as string;

    // 3. Duplicate webhook delivery with same refId is idempotent (no duplicate license)
    const replayRes = await callApi(
      "/v1/billing/webhooks/lynk",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Lynk-Signature": validSig,
        },
        body: JSON.stringify(lifetimePayload),
      },
      day0
    );
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.idempotent_replay).toBe(true);
    expect(replayRes.body.license_id).toBe(issuedLicenseId);

    // 4. Non-StockStudio product on the same Lynk store is safely ignored with HTTP 200
    const refOther = "aa99bb88cc77dd66ee55ff4433221100";
    const msgOther = "API_CALL_OTHER_001";
    const sigOther = await signLynkPayload(50000, refOther, msgOther);
    const otherRes = await callApi(
      "/v1/billing/webhooks/lynk",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Lynk-Signature": sigOther,
        },
        body: JSON.stringify({
          event: "payment.received",
          data: {
            message_action: "SUCCESS",
            message_id: msgOther,
            message_data: {
              customer: { email: "ebook@example.com", name: "Sari" },
              items: [{ title: "E-Book Panduan Microstock Pemula", uuid: "uuid-ebook-99" }],
              refId: refOther,
              totals: { grandTotal: 50000 },
            },
          },
        }),
      },
      day0
    );
    expect(otherRes.status).toBe(200);
    expect(otherRes.body.order_status).toBe("ignored_non_stockstudio");

    // 5. Buyer self-serve claim via `(email + refId)` activates device1 (even though device1 previously finished its trial!)
    const claimOrderRes = await callApi(
      "/v1/licenses/claim-order",
      {
        method: "POST",
        headers: clientHeaders(day8),
        body: JSON.stringify({
          email: "buyer.lifetime@example.com",
          ref_id: refLifetime,
          device: pc1AfterReinstall,
        }),
      },
      day8
    );
    expect(claimOrderRes.status).toBe(200);
    expect(claimOrderRes.body.activated).toBe(true);
    expect(claimOrderRes.body.license.lifetime).toBe(true);
    expect(claimOrderRes.body.license.device_limit).toBe(2);
    expect(claimOrderRes.body.license.entitlements.updates_until).toBeNull();
    expect(claimOrderRes.body.license.entitlements.max_app_version).toBeNull();
    expect(claimOrderRes.body.license_key).toMatch(/^SSPRO-/);

    // 6. Second claim attempt after license is already active is blocked to prevent key hijacking
    const secondClaim = await callApi(
      "/v1/licenses/claim-order",
      {
        method: "POST",
        headers: clientHeaders(day8),
        body: JSON.stringify({
          email: "buyer.lifetime@example.com",
          ref_id: refLifetime,
          device: pc2Fresh,
        }),
      },
      day8
    );
    expect(secondClaim.status).toBe(409);
    expect(secondClaim.body.error.code).toBe("ORDER_NOT_CLAIMABLE");
  });
});
