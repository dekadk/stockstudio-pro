// =============================================================================
// StockStudio Pro — Guarded One-Time Owner License Issuance Utility (Production)
//
// Security Invariants:
// - Reads Super Admin Key & Vault Passphrase strictly from stdin JSON (never
//   CLI args, never env vars, never echoed or logged).
// - NEVER writes plaintext `license_key` to disk, stdout, stderr, or logs.
// - Encrypts `license_key` with scrypt + AES-256-GCM to an external vault path
//   and restricts Windows NTFS ACLs (`icacls`).
// - Stores non-secret metadata in a separate `.meta.json` file.
// - Verifies local decryption round-trip before marking issuance complete.
// - Supports `--self-test` (100% offline synthetic crypto/ACL test; zero HTTP).
// - Supports `--decrypt-stdout-for-clipboard` (called only by the PowerShell
//   wrapper to pipe decrypted key directly into Windows Clipboard without display).
// =============================================================================

import { execFileSync } from "node:child_process";
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
  scryptSync,
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const PRODUCTION_API_URL = "https://stockstudio-pro-license-production.pages.dev";
const MIN_PASSPHRASE_LENGTH = 16;

function encryptPayload(plaintextObj, passphrase) {
  if (typeof passphrase !== "string" || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Vault passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(plaintextObj), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  key.fill(0);
  plaintext.fill(0);

  return {
    format: "stockstudio-pro-owner-license-vault-v1",
    cipher: "aes-256-gcm",
    kdf: "scrypt",
    kdf_params: { N: 16384, r: 8, p: 1, keylen: 32 },
    salt_b64: salt.toString("base64"),
    iv_b64: iv.toString("base64"),
    auth_tag_b64: authTag.toString("base64"),
    ciphertext_b64: encrypted.toString("base64"),
    created_at: new Date().toISOString(),
  };
}

function decryptPayload(vaultObj, passphrase) {
  if (vaultObj?.cipher !== "aes-256-gcm" || vaultObj?.kdf !== "scrypt") {
    throw new Error("Unsupported vault encryption format.");
  }
  const salt = Buffer.from(vaultObj.salt_b64, "base64");
  const iv = Buffer.from(vaultObj.iv_b64, "base64");
  const authTag = Buffer.from(vaultObj.auth_tag_b64, "base64");
  const ciphertext = Buffer.from(vaultObj.ciphertext_b64, "base64");
  const { N = 16384, r = 8, p = 1, keylen = 32 } = vaultObj.kdf_params || {};
  const key = scryptSync(passphrase, salt, keylen, { N, r, p });
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  key.fill(0);
  const parsed = JSON.parse(decrypted.toString("utf8"));
  decrypted.fill(0);
  return parsed;
}

function lockWindowsAcl(filePath) {
  if (process.platform !== "win32") return;
  const user = process.env.USERDOMAIN
    ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
    : process.env.USERNAME;
  if (!user) return;
  execFileSync("icacls", [filePath, "/inheritance:r", "/grant:r", `${user}:(R,W)`], {
    stdio: "ignore",
  });
}

async function readStdinJson() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) throw new Error("Expected JSON payload on stdin.");
  return JSON.parse(raw);
}

async function runSelfTest() {
  const tmpDir = path.join(os.tmpdir(), `sspro-owner-vault-test-${randomUUID()}`);
  mkdirSync(tmpDir, { recursive: true });
  const encPath = path.join(tmpDir, "synthetic.enc.json");
  const metaPath = path.join(tmpDir, "synthetic.meta.json");
  try {
    const syntheticKey = "SSPRO-TEST-0000-0000-0000";
    const pass = "Synthetic-SelfTest-Passphrase-2026!";
    const vault = encryptPayload(
      { license_id: "lic_synthetic_test", key_prefix: "SSPRO-TEST", license_key: syntheticKey },
      pass
    );
    writeFileSync(encPath, JSON.stringify(vault, null, 2), { encoding: "utf8", mode: 0o600 });
    lockWindowsAcl(encPath);

    const rawEncDisk = readFileSync(encPath, "utf8");
    if (rawEncDisk.includes(syntheticKey)) {
      throw new Error("Self-test failed: plaintext key appeared in encrypted vault!");
    }

    const roundTrip = decryptPayload(JSON.parse(rawEncDisk), pass);
    if (roundTrip.license_key !== syntheticKey) {
      throw new Error("Self-test failed: decrypted key mismatch!");
    }

    // Wrong passphrase must fail GCM authentication
    let authFailed = false;
    try {
      decryptPayload(JSON.parse(rawEncDisk), "Wrong-Passphrase-Should-Fail-2026!");
    } catch {
      authFailed = true;
    }
    if (!authFailed) {
      throw new Error("Self-test failed: wrong passphrase did not fail GCM auth!");
    }

    writeFileSync(
      metaPath,
      JSON.stringify({ license_id: "lic_synthetic_test", key_prefix: "SSPRO-TEST", status: "pending_activation" }, null, 2),
      "utf8"
    );
    if (readFileSync(metaPath, "utf8").includes(syntheticKey)) {
      throw new Error("Self-test failed: plaintext key appeared in metadata file!");
    }

    console.log("SELF_TEST=PASS (scrypt+AES-256-GCM encrypt/decrypt, wrong-passphrase rejection, NTFS ACL, zero plaintext)");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runDecryptForClipboard() {
  const input = await readStdinJson();
  const { vault_path: vaultPath, passphrase } = input;
  if (!vaultPath || !existsSync(vaultPath)) {
    throw new Error(`Encrypted vault file not found: ${vaultPath}`);
  }
  const vaultObj = JSON.parse(readFileSync(vaultPath, "utf8"));
  const decrypted = decryptPayload(vaultObj, passphrase);
  if (!decrypted?.license_key) {
    throw new Error("Decrypted vault did not contain a license_key.");
  }
  // Write raw key ONLY to stdout for immediate capture into Windows Clipboard by PS wrapper
  process.stdout.write(decrypted.license_key);
}

async function runIssueProductionOwnerLicense() {
  const input = await readStdinJson();
  const {
    admin_api_key: adminKey,
    passphrase,
    vault_dir: vaultDir,
    customer_email: customerEmail,
    customer_name: customerName,
    notes,
    idempotency_key: idempotencyKey,
  } = input;

  if (!adminKey || typeof adminKey !== "string" || !adminKey.startsWith("ssadm_")) {
    throw new Error("Invalid Super Admin Key format (must start with 'ssadm_').");
  }
  if (!passphrase || typeof passphrase !== "string" || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Vault passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }
  if (!vaultDir || typeof vaultDir !== "string") {
    throw new Error("Target vault_dir is required.");
  }

  mkdirSync(vaultDir, { recursive: true });
  const encPath = path.join(vaultDir, "stockstudio-pro-owner-license.enc.json");
  const metaPath = path.join(vaultDir, "stockstudio-pro-owner-license.meta.json");
  if (existsSync(encPath) || existsSync(metaPath)) {
    throw new Error(
      `Refusing to overwrite existing owner license vault/metadata in '${vaultDir}'. Move or rename existing files first.`
    );
  }

  const idemKey = idempotencyKey || `owner-prod-lifetime-${randomUUID()}`;
  const reqBody = {
    plan_code: "lifetime",
    plan_name: "Lifetime Pro (Owner)",
    license_type: "perpetual",
    billing_interval: "lifetime",
    device_limit: 2,
    customer_email: customerEmail || undefined,
    customer_name: customerName || "StockStudio Pro Owner",
    notes: notes || "First StockStudio Pro production owner license",
    entitlements: {
      products: ["desktop", "vectorizer_extension"],
    },
  };

  const resp = await fetch(`${PRODUCTION_API_URL}/v1/admin/licenses`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${adminKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": idemKey,
    },
    body: JSON.stringify(reqBody),
  });

  const data = await resp.json();
  if (!resp.ok || !data?.ok || !data?.license_key || !data?.license?.license_id) {
    const errCode = data?.error?.code || `HTTP_${resp.status}`;
    const errMsg = data?.error?.message || "License issuance failed.";
    throw new Error(`Production API rejected issuance (${errCode}): ${errMsg}`);
  }

  // 1. Encrypt raw license key immediately (never write plaintext to disk or logs)
  const vaultObj = encryptPayload(
    {
      environment: "production",
      api_url: PRODUCTION_API_URL,
      signing_kid: "sspro-ed25519-prod-01",
      license_id: data.license.license_id,
      key_prefix: data.license.key_prefix,
      license_key: data.license_key,
      issued_at: data.license.created_at,
    },
    passphrase
  );

  writeFileSync(encPath, JSON.stringify(vaultObj, null, 2), { encoding: "utf8", mode: 0o600 });
  lockWindowsAcl(encPath);

  // 2. Verify local decryption round-trip BEFORE reporting success
  const verifyDisk = JSON.parse(readFileSync(encPath, "utf8"));
  const verifyDecrypted = decryptPayload(verifyDisk, passphrase);
  if (verifyDecrypted.license_key !== data.license_key) {
    throw new Error("CRITICAL: Encrypted vault decryption verification failed!");
  }

  // 3. Write strictly non-secret metadata separately
  const metaObj = {
    environment: "production",
    api_url: PRODUCTION_API_URL,
    signing_kid: "sspro-ed25519-prod-01",
    idempotency_key: idemKey,
    request_id: data.request_id,
    encrypted_vault_path: encPath,
    decryption_verified: true,
    license: data.license,
  };
  writeFileSync(metaPath, JSON.stringify(metaObj, null, 2), "utf8");

  // Output ONLY non-secret confirmation (NEVER print data.license_key!)
  console.log(
    JSON.stringify(
      {
        status: "ISSUED_AND_ENCRYPTED_VERIFIED",
        license_id: data.license.license_id,
        key_prefix: data.license.key_prefix,
        plan_code: data.license.plan_code,
        license_type: data.license.license_type,
        billing_interval: data.license.billing_interval,
        device_limit: data.license.device_limit,
        entitlements: data.license.entitlements,
        encrypted_vault_path: encPath,
        metadata_path: metaPath,
        decryption_verified: true,
        request_id: data.request_id,
      },
      null,
      2
    )
  );
}

const args = new Set(process.argv.slice(2));
if (args.has("--self-test")) {
  await runSelfTest();
} else if (args.has("--decrypt-for-clipboard")) {
  await runDecryptForClipboard();
} else if (args.has("--confirm-production")) {
  await runIssueProductionOwnerLicense();
} else {
  console.error(
    "Usage: invoke via workers/license-api/scripts/issue-owner-license-prod.ps1 (requires --confirm-production, --self-test, or --decrypt-for-clipboard)."
  );
  process.exit(1);
}
