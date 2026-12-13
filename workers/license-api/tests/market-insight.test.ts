// =============================================================================
// StockStudio Pro License API — Market Insight Endpoints Integration Test Suite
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
} from "../src/crypto";
import { handleRequest } from "../src/index";
import { Env } from "../src/types";

const __dirname = dirname(fileURLToPath(import.meta.url));
const migration0001 = readFileSync(
  resolve(__dirname, "..", "migrations", "0001_initial_license_schema.sql"),
  "utf8"
);
const migration0005 = readFileSync(
  resolve(__dirname, "..", "migrations", "0005_market_insight.sql"),
  "utf8"
);

function splitSqlStatements(sql: string): string[] {
  const withoutComments = sql
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  return withoutComments
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function randomHex(bytes = 32): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("Market Insight Catalog & Compressed Dataset Sync API", () => {
  let mf: Miniflare;
  let db: D1Database;
  let env: Env;
  let superAdminToken: string;
  let activationToken: string;

  const baseNow = new Date("2026-12-03T15:00:00Z");

  async function callApi(path: string, init: RequestInit = {}) {
    const req = new Request(`https://license-api.test${path}`, init);
    const res = await handleRequest(req, env, baseNow);
    const body = (await res.json()) as Record<string, any>;
    return { status: res.status, body };
  }

  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response('ok'); } }",
      d1Databases: { DB: "test-market-insight-d1" },
    });
    db = await mf.getD1Database("DB");

    for (const sql of [migration0001, migration0005]) {
      for (const stmt of splitSqlStatements(sql)) {
        await db.prepare(stmt).run();
      }
    }

    const keyPair = (await crypto.subtle.generateKey(
      { name: "Ed25519" },
      true,
      ["sign", "verify"]
    )) as CryptoKeyPair;
    const privateJwk = (await crypto.subtle.exportKey(
      "jwk",
      keyPair.privateKey
    )) as JsonWebKey;
    const publicRaw = (await crypto.subtle.exportKey(
      "raw",
      keyPair.publicKey
    )) as ArrayBuffer;
    const publicKeyBase64 = Buffer.from(new Uint8Array(publicRaw)).toString(
      "base64"
    );

    env = {
      DB: db,
      ENVIRONMENT: "development",
      PRODUCT_ID: "com.stockstudiopro.desktop",
      ISSUER: "stockstudiopro-license-server",
      DEFAULT_DEVICE_LIMIT: "2",
      LEASE_TTL_DAYS: "7",
      MAX_CLOCK_SKEW_SECONDS: "300",
      LICENSE_KEY_PEPPER_VERSION: "1",
      LICENSE_SIGNING_KID: "sspro-ed25519-test-01",
      LICENSE_KEY_PEPPER: randomHex(32),
      ADMIN_TOKEN_PEPPER: randomHex(32),
      IP_HASH_SALT: randomHex(32),
      LICENSE_SIGNING_PRIVATE_KEY_JWK: JSON.stringify(privateJwk),
      LICENSE_SIGNING_PUBLIC_KEY_BASE64: publicKeyBase64,
    };

    await db
      .prepare(
        "INSERT INTO signing_keys (kid, algorithm, public_key_base64, status, created_at) VALUES (?1, 'Ed25519', ?2, 'active', ?3)"
      )
      .bind("sspro-ed25519-test-01", publicKeyBase64, baseNow.toISOString())
      .run();

    const adminId = generatePrefixedId("adm", baseNow.getTime());
    const gen = generateAdminApiKey(adminId);
    superAdminToken = gen.adminApiKey;
    const adminHash = await hashAdminApiKey(
      env.ADMIN_TOKEN_PEPPER,
      superAdminToken
    );

    await db
      .prepare(
        `INSERT INTO admin_api_keys (id, name, key_prefix, key_hash, role, status, created_at)
         VALUES (?1, 'Super Admin', ?2, ?3, 'super_admin', 'active', ?4)`
      )
      .bind(adminId, gen.keyPrefix, adminHash, baseNow.toISOString())
      .run();

    // Issue and activate a real client license so we have a genuine ssact_... token
    const issued = await callApi("/v1/admin/licenses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${superAdminToken}`,
        "Idempotency-Key": "idem-market-test-01",
      },
      body: JSON.stringify({
        plan_code: "lifetime",
        plan_name: "Lifetime Pro",
        license_type: "perpetual",
        billing_interval: "lifetime",
        device_limit: 2,
        customer_email: "creator@example.com",
        entitlements: { products: ["desktop"] },
      }),
    });
    expect(issued.status).toBe(201);

    const activated = await callApi("/v1/licenses/activate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Client-Product": "com.stockstudiopro.desktop",
        "X-Client-Version": "0.2.4",
        "X-Request-Timestamp": String(Math.floor(baseNow.getTime() / 1000)),
        "X-Request-Nonce": crypto.randomUUID(),
      },
      body: JSON.stringify({
        license_key: issued.body.license_key,
        device: {
          device_id: "d290f1ee-6c54-4b01-90e6-d701748f0851",
          device_fingerprint: "a".repeat(64),
          device_name: "CREATOR-PC",
          platform: "windows",
          os_version: "10.0.26200",
          arch: "x86_64",
          app_version: "0.2.4",
        },
      }),
    });
    expect(activated.status).toBe(200);
    activationToken = activated.body.activation_token;
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it("manages agencies/categories, blocks unsafe SVG logos, hides empty categories, and syncs chunked snapshots", async () => {
    const adminHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${superAdminToken}`,
    };
    const clientHeaders = {
      Accept: "application/json",
      Authorization: `Bearer ${activationToken}`,
    };

    // 1. Rejects SVG logo with embedded <script>
    const badSvg = `data:image/svg+xml;base64,${Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    ).toString("base64")}`;
    const badRes = await callApi("/v1/admin/market/agencies", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ name: "Evil SVG", logo_data_url: badSvg }),
    });
    expect(badRes.status).toBe(400);

    // 2. Creates Adobe Stock agency with clean SVG logo
    const cleanSvg = `data:image/svg+xml;base64,${Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#FE9300"/></svg>'
    ).toString("base64")}`;
    const agRes = await callApi("/v1/admin/market/agencies", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        name: "Adobe Stock",
        logo_data_url: cleanSvg,
      }),
    });
    expect(agRes.status).toBe(201);
    expect(agRes.body.agency.id).toBe("adobe-stock");

    // 3. Creates Vector category (initially unpublished -> hidden from clients)
    const catRes = await callApi("/v1/admin/market/categories", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        agency_id: "adobe-stock",
        name: "Vector",
      }),
    });
    expect(catRes.status).toBe(201);
    const categoryId = catRes.body.category.id;
    expect(categoryId).toBe("adobe-stock__vector");

    const clientBeforePublish = await callApi("/v1/market/catalog", {
      method: "GET",
      headers: clientHeaders,
    });
    expect(clientBeforePublish.status).toBe(200);
    expect(clientBeforePublish.body.agencies).toHaveLength(0);
    expect(clientBeforePublish.body.categories).toHaveLength(0);

    const adminDatasetBefore = await callApi(
      `/v1/admin/market/categories/${categoryId}/dataset`,
      {
        method: "GET",
        headers: adminHeaders,
      }
    );
    expect(adminDatasetBefore.status).toBe(200);
    expect(adminDatasetBefore.body.has_dataset).toBe(false);

    // 4. Publishes multi-chunk compressed dataset snapshot
    const fakeSha = "b".repeat(64);
    const pubRes = await callApi(
      `/v1/admin/market/categories/${categoryId}/publish`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          batch_id: "mbat_20261203_testbatch1",
          sha256_hex: fakeSha,
          compressed_bytes: 1234,
          source_file_count: 2,
          raw_row_count: 150,
          blocked_adult_count: 2,
          invalid_row_count: 1,
          deduplicated_count: 5,
          final_keyword_count: 142,
          hidden_gem_count: 50,
          high_traffic_count: 40,
          topic_count: 7,
          ai_enriched_count: 24,
          ai_model_used: "qwen2.5:7b",
          chunks: ["PART_ONE_", "PART_TWO_BASE64"],
        }),
      }
    );
    expect(pubRes.status).toBe(201);
    expect(pubRes.body.category.active_batch_id).toBe("mbat_20261203_testbatch1");

    // 5. Client now sees published agency + category and downloads concatenated payload
    const clientAfterPublish = await callApi("/v1/market/catalog", {
      method: "GET",
      headers: clientHeaders,
    });
    expect(clientAfterPublish.status).toBe(200);
    expect(clientAfterPublish.body.agencies).toHaveLength(1);
    expect(clientAfterPublish.body.categories).toHaveLength(1);
    expect(clientAfterPublish.body.categories[0].hidden_gem_count).toBe(50);

    const dsRes = await callApi(`/v1/market/datasets/${categoryId}`, {
      method: "GET",
      headers: clientHeaders,
    });
    expect(dsRes.status).toBe(200);
    expect(dsRes.body.up_to_date).toBe(false);
    expect(dsRes.body.gzip_base64).toBe("PART_ONE_PART_TWO_BASE64");

    const adminDatasetAfter = await callApi(
      `/v1/admin/market/categories/${categoryId}/dataset`,
      {
        method: "GET",
        headers: adminHeaders,
      }
    );
    expect(adminDatasetAfter.status).toBe(200);
    expect(adminDatasetAfter.body.has_dataset).toBe(true);
    expect(adminDatasetAfter.body.gzip_base64).toBe("PART_ONE_PART_TWO_BASE64");

    // 6. Subsequent client check with matching known_batch_id transfers 0 chunks
    const cachedCheck = await callApi(
      `/v1/market/datasets/${categoryId}?known_batch_id=mbat_20261203_testbatch1`,
      {
        method: "GET",
        headers: clientHeaders,
      }
    );
    expect(cachedCheck.status).toBe(200);
    expect(cachedCheck.body.up_to_date).toBe(true);
    expect(cachedCheck.body.gzip_base64).toBeUndefined();
  });
});
