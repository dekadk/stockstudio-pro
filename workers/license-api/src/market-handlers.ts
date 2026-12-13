// =============================================================================
// StockStudio Pro License API — Market Insight Catalog & Compressed Dataset Sync
// Endpoints:
//   Client (Active desktop license Bearer ssact_..., all active license plans):
//     - GET /v1/market/catalog
//     - GET /v1/market/datasets/:category_id?known_batch_id=...
//   Admin (License Manager Bearer ssadm_...):
//     - GET    /v1/admin/market/catalog
//     - POST   /v1/admin/market/agencies
//     - PATCH  /v1/admin/market/agencies/:agency_id
//     - DELETE /v1/admin/market/agencies/:agency_id
//     - POST   /v1/admin/market/categories
//     - PATCH  /v1/admin/market/categories/:category_id
//     - DELETE /v1/admin/market/categories/:category_id
//     - GET    /v1/admin/market/categories/:category_id/dataset
//     - POST   /v1/admin/market/categories/:category_id/publish
// =============================================================================

import { authenticateAdmin } from "./admin-handlers";
import {
  constantTimeEqual,
  generatePrefixedId,
  hashActivationToken,
} from "./crypto";
import { ApiError, jsonResponse } from "./errors";
import {
  ActivationRow,
  Env,
  LicenseRow,
  MarketAgencyRow,
  MarketBatchChunkRow,
  MarketBatchRow,
  MarketCategoryRow,
  RequestContext,
} from "./types";
import { parseJsonBody } from "./utils";

const MAX_LOGO_DATA_URL_LEN = 380_000; // ~260 KB binary SVG/PNG/WebP encoded as Data URL
const MAX_CHUNK_BASE64_LEN = 420_000; // Safely below D1's 1 MB SQL statement limit
const MAX_CHUNKS_PER_BATCH = 32;

const ALLOWED_LOGO_PREFIXES = [
  "data:image/svg+xml;base64,",
  "data:image/svg+xml;utf8,",
  "data:image/png;base64,",
  "data:image/webp;base64,",
];

let schemaInitializedForDb: WeakSet<D1Database> = new WeakSet();

async function ensureMarketSchema(db: D1Database): Promise<void> {
  if (schemaInitializedForDb.has(db)) {
    return;
  }
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS market_agencies (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        logo_data_url TEXT,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE INDEX IF NOT EXISTS idx_market_agencies_sort
        ON market_agencies (sort_order ASC, created_at ASC)`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS market_categories (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL REFERENCES market_agencies(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        slug TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        sort_order INTEGER NOT NULL DEFAULT 0,
        active_batch_id TEXT,
        keyword_count INTEGER NOT NULL DEFAULT 0,
        hidden_gem_count INTEGER NOT NULL DEFAULT 0,
        high_traffic_count INTEGER NOT NULL DEFAULT 0,
        topic_count INTEGER NOT NULL DEFAULT 0,
        ai_enriched_count INTEGER NOT NULL DEFAULT 0,
        sha256_hex TEXT,
        published_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (agency_id, slug)
      )`
    ),
    db.prepare(
      `CREATE INDEX IF NOT EXISTS idx_market_categories_agency_sort
        ON market_categories (agency_id, sort_order ASC, created_at ASC)`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS market_batches (
        id TEXT PRIMARY KEY,
        agency_id TEXT NOT NULL,
        category_id TEXT NOT NULL REFERENCES market_categories(id) ON DELETE CASCADE,
        source_file_count INTEGER NOT NULL DEFAULT 0,
        raw_row_count INTEGER NOT NULL DEFAULT 0,
        blocked_adult_count INTEGER NOT NULL DEFAULT 0,
        invalid_row_count INTEGER NOT NULL DEFAULT 0,
        deduplicated_count INTEGER NOT NULL DEFAULT 0,
        final_keyword_count INTEGER NOT NULL DEFAULT 0,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        compressed_bytes INTEGER NOT NULL DEFAULT 0,
        sha256_hex TEXT NOT NULL,
        ai_model_used TEXT,
        summary_json TEXT NOT NULL DEFAULT '{}',
        published_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS market_batch_chunks (
        batch_id TEXT NOT NULL REFERENCES market_batches(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        payload_base64 TEXT NOT NULL,
        PRIMARY KEY (batch_id, chunk_index)
      )`
    ),
  ]);
  schemaInitializedForDb.add(db);
}

export interface MarketAgencyDto {
  id: string;
  name: string;
  slug: string;
  logo_data_url: string | null;
  enabled: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface MarketCategoryDto {
  id: string;
  agency_id: string;
  name: string;
  slug: string;
  enabled: boolean;
  sort_order: number;
  active_batch_id: string | null;
  keyword_count: number;
  hidden_gem_count: number;
  high_traffic_count: number;
  topic_count: number;
  ai_enriched_count: number;
  sha256_hex: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MarketBatchAuditDto {
  id: string;
  agency_id: string;
  category_id: string;
  source_file_count: number;
  raw_row_count: number;
  blocked_adult_count: number;
  invalid_row_count: number;
  deduplicated_count: number;
  final_keyword_count: number;
  chunk_count: number;
  compressed_bytes: number;
  sha256_hex: string;
  ai_model_used: string | null;
  published_at: string;
}

function formatAgency(row: MarketAgencyRow): MarketAgencyDto {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    logo_data_url: row.logo_data_url ?? null,
    enabled: row.enabled === 1,
    sort_order: row.sort_order,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function formatCategory(row: MarketCategoryRow): MarketCategoryDto {
  return {
    id: row.id,
    agency_id: row.agency_id,
    name: row.name,
    slug: row.slug,
    enabled: row.enabled === 1,
    sort_order: row.sort_order,
    active_batch_id: row.active_batch_id ?? null,
    keyword_count: row.keyword_count ?? 0,
    hidden_gem_count: row.hidden_gem_count ?? 0,
    high_traffic_count: row.high_traffic_count ?? 0,
    topic_count: row.topic_count ?? 0,
    ai_enriched_count: row.ai_enriched_count ?? 0,
    sha256_hex: row.sha256_hex ?? null,
    published_at: row.published_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function formatBatchAudit(row: MarketBatchRow): MarketBatchAuditDto {
  return {
    id: row.id,
    agency_id: row.agency_id,
    category_id: row.category_id,
    source_file_count: row.source_file_count,
    raw_row_count: row.raw_row_count,
    blocked_adult_count: row.blocked_adult_count,
    invalid_row_count: row.invalid_row_count,
    deduplicated_count: row.deduplicated_count,
    final_keyword_count: row.final_keyword_count,
    chunk_count: row.chunk_count,
    compressed_bytes: row.compressed_bytes,
    sha256_hex: row.sha256_hex,
    ai_model_used: row.ai_model_used ?? null,
    published_at: row.published_at,
  };
}

function extractBearerToken(request: Request): string | null {
  const header = request.headers.get("Authorization")?.trim();
  if (!header || !header.toLowerCase().startsWith("bearer ")) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

async function authenticateActiveClient(
  request: Request,
  env: Env,
  ctx: RequestContext
): Promise<void> {
  const bearerToken = extractBearerToken(request);
  if (!bearerToken || !bearerToken.startsWith("ssact_")) {
    throw new ApiError({
      code: "UNAUTHORIZED_TOKEN",
      status: 401,
      message: "Missing or invalid Bearer activation token.",
    });
  }

  const tokenHash = await hashActivationToken(bearerToken);
  const activation = await env.DB.prepare(
    "SELECT * FROM activations WHERE token_hash = ?1"
  )
    .bind(tokenHash)
    .first<ActivationRow>();

  if (
    !activation ||
    !constantTimeEqual(activation.token_hash, tokenHash) ||
    activation.status !== "active"
  ) {
    throw new ApiError({
      code: "UNAUTHORIZED_TOKEN",
      status: 401,
      message: "Activation session is not active.",
    });
  }

  const license = await env.DB.prepare("SELECT * FROM licenses WHERE id = ?1")
    .bind(activation.license_id)
    .first<LicenseRow>();

  if (!license || (license.status !== "active" && license.status !== "past_due")) {
    throw new ApiError({
      code: "INVALID_LICENSE_KEY",
      status: 403,
      message: "License is not active.",
    });
  }

  if (
    license.license_type === "subscription" &&
    license.expires_at &&
    new Date(license.expires_at).getTime() <= ctx.now.getTime()
  ) {
    throw new ApiError({
      code: "LICENSE_EXPIRED",
      status: 403,
      message: "License has expired.",
    });
  }
}

function normalizeSlug(raw: unknown, fallbackName: string, label: string): string {
  const source =
    typeof raw === "string" && raw.trim().length > 0
      ? raw.trim().toLowerCase()
      : fallbackName
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "");

  if (!source || source.length > 64 || !/^[a-z0-9][a-z0-9_-]*$/.test(source)) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: `${label} slug must be 1–64 lowercase letters, digits, hyphens, or underscores.`,
    });
  }
  return source;
}

function validateRequiredString(
  raw: unknown,
  field: string,
  maxLen: number
): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: `${field} is required.`,
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length > maxLen) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: `${field} must be at most ${maxLen} characters.`,
    });
  }
  return trimmed;
}

function validateLogoDataUrl(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") {
    return null;
  }
  if (typeof raw !== "string") {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "Logo must be a valid SVG, PNG, or WebP Data URL.",
    });
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_LOGO_DATA_URL_LEN) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "Agency logo exceeds maximum size (approx. 256 KB).",
    });
  }
  const lower = trimmed.slice(0, 40).toLowerCase();
  const allowed = ALLOWED_LOGO_PREFIXES.some((prefix) => lower.startsWith(prefix));
  if (!allowed) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "Only SVG, PNG, and WebP agency logos are supported.",
    });
  }
  // Block embedded scripts inside SVG Data URLs
  if (lower.startsWith("data:image/svg+xml")) {
    const commaIdx = trimmed.indexOf(",");
    if (commaIdx > 0) {
      const payload = trimmed.slice(commaIdx + 1);
      try {
        const decoded = lower.includes(";base64,")
          ? atob(payload)
          : decodeURIComponent(payload);
        if (/<script\b|onload\s*=|onerror\s*=|javascript:/i.test(decoded)) {
          throw new ApiError({
            code: "INVALID_REQUEST",
            status: 400,
            message: "SVG logo must not contain executable scripts or event handlers.",
          });
        }
      } catch (err) {
        if (err instanceof ApiError) throw err;
        throw new ApiError({
          code: "INVALID_REQUEST",
          status: 400,
          message: "Malformed SVG logo encoding.",
        });
      }
    }
  }
  return trimmed;
}

function clampNonNegativeInt(raw: unknown, fallback = 0, max = 10_000_000): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.max(0, Math.min(max, Math.trunc(raw)));
}

// =============================================================================
// Client Endpoints (StockStudio Pro Desktop)
// =============================================================================

export async function handleClientGetMarketCatalog(
  request: Request,
  env: Env,
  ctx: RequestContext
): Promise<Response> {
  await authenticateActiveClient(request, env, ctx);
  await ensureMarketSchema(env.DB);

  const [agenciesRes, categoriesRes] = await Promise.all([
    env.DB.prepare(
      "SELECT * FROM market_agencies WHERE enabled = 1 ORDER BY sort_order ASC, created_at ASC"
    ).all<MarketAgencyRow>(),
    env.DB.prepare(
      `SELECT c.*
         FROM market_categories c
         JOIN market_agencies a ON a.id = c.agency_id
        WHERE a.enabled = 1
          AND c.enabled = 1
          AND c.active_batch_id IS NOT NULL
        ORDER BY c.sort_order ASC, c.created_at ASC`
    ).all<MarketCategoryRow>(),
  ]);

  const categories = (categoriesRes.results ?? []).map(formatCategory);
  const activeAgencyIds = new Set(categories.map((c) => c.agency_id));
  const agencies = (agenciesRes.results ?? [])
    .map(formatAgency)
    .filter((a) => activeAgencyIds.has(a.id));

  return jsonResponse(
    {
      ok: true,
      agencies,
      categories,
      server_time: ctx.nowIso,
    },
    200,
    { "X-Request-Id": ctx.requestId }
  );
}

export async function handleClientGetMarketDataset(
  request: Request,
  env: Env,
  ctx: RequestContext,
  categoryId: string
): Promise<Response> {
  await authenticateActiveClient(request, env, ctx);
  await ensureMarketSchema(env.DB);

  const category = await env.DB.prepare(
    `SELECT c.*
       FROM market_categories c
       JOIN market_agencies a ON a.id = c.agency_id
      WHERE c.id = ?1
        AND c.enabled = 1
        AND a.enabled = 1`
  )
    .bind(categoryId)
    .first<MarketCategoryRow>();

  if (!category || !category.active_batch_id) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 404,
      message: "Published Market Insight dataset not found for this category.",
    });
  }

  const url = new URL(request.url);
  const knownBatchId = url.searchParams.get("known_batch_id")?.trim() ?? "";
  if (knownBatchId && knownBatchId === category.active_batch_id) {
    return jsonResponse(
      {
        ok: true,
        up_to_date: true,
        category_id: category.id,
        batch_id: category.active_batch_id,
        sha256_hex: category.sha256_hex,
        published_at: category.published_at,
        server_time: ctx.nowIso,
      },
      200,
      { "X-Request-Id": ctx.requestId }
    );
  }

  const chunksRes = await env.DB.prepare(
    `SELECT batch_id, chunk_index, payload_base64
       FROM market_batch_chunks
      WHERE batch_id = ?1
      ORDER BY chunk_index ASC`
  )
    .bind(category.active_batch_id)
    .all<MarketBatchChunkRow>();

  const chunks = chunksRes.results ?? [];
  if (chunks.length === 0) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 404,
      message: "Dataset snapshot payload is unavailable.",
    });
  }

  const gzipBase64 = chunks.map((c) => c.payload_base64).join("");

  return jsonResponse(
    {
      ok: true,
      up_to_date: false,
      category_id: category.id,
      batch_id: category.active_batch_id,
      sha256_hex: category.sha256_hex,
      published_at: category.published_at,
      gzip_base64: gzipBase64,
      server_time: ctx.nowIso,
    },
    200,
    { "X-Request-Id": ctx.requestId }
  );
}

// =============================================================================
// Administrative Endpoints (License Manager)
// =============================================================================

export async function handleAdminGetMarketCatalog(
  request: Request,
  env: Env,
  ctx: RequestContext
): Promise<Response> {
  await authenticateAdmin(request, env, ctx, [
    "super_admin",
    "support_admin",
    "read_only",
  ]);
  await ensureMarketSchema(env.DB);

  const [agenciesRes, categoriesRes, batchesRes] = await Promise.all([
    env.DB.prepare(
      "SELECT * FROM market_agencies ORDER BY sort_order ASC, created_at ASC"
    ).all<MarketAgencyRow>(),
    env.DB.prepare(
      "SELECT * FROM market_categories ORDER BY sort_order ASC, created_at ASC"
    ).all<MarketCategoryRow>(),
    env.DB.prepare(
      "SELECT * FROM market_batches ORDER BY published_at DESC LIMIT 100"
    ).all<MarketBatchRow>(),
  ]);

  return jsonResponse(
    {
      ok: true,
      agencies: (agenciesRes.results ?? []).map(formatAgency),
      categories: (categoriesRes.results ?? []).map(formatCategory),
      recent_batches: (batchesRes.results ?? []).map(formatBatchAudit),
      server_time: ctx.nowIso,
    },
    200,
    { "X-Request-Id": ctx.requestId }
  );
}

export async function handleAdminCreateMarketAgency(
  request: Request,
  env: Env,
  ctx: RequestContext
): Promise<Response> {
  await authenticateAdmin(request, env, ctx, ["super_admin", "support_admin"]);
  await ensureMarketSchema(env.DB);

  const body = await parseJsonBody<{
    id?: unknown;
    name?: unknown;
    slug?: unknown;
    logo_data_url?: unknown;
    enabled?: unknown;
    sort_order?: unknown;
  }>(request);

  const name = validateRequiredString(body.name, "Agency name", 64);
  const slug = normalizeSlug(body.slug ?? body.id, name, "Agency");
  const id = slug;
  const logoDataUrl = validateLogoDataUrl(body.logo_data_url);
  const enabled = body.enabled === undefined ? true : Boolean(body.enabled);

  let sortOrder: number;
  if (typeof body.sort_order === "number" && Number.isFinite(body.sort_order)) {
    sortOrder = clampNonNegativeInt(body.sort_order, 10, 10000);
  } else {
    const maxRow = await env.DB.prepare(
      "SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM market_agencies"
    ).first<{ max_order: number }>();
    sortOrder = (maxRow?.max_order ?? 0) + 10;
  }

  const existing = await env.DB.prepare(
    "SELECT id FROM market_agencies WHERE id = ?1 OR slug = ?2"
  )
    .bind(id, slug)
    .first<{ id: string }>();
  if (existing) {
    throw new ApiError({
      code: "IDEMPOTENCY_CONFLICT",
      status: 409,
      message: `Market agency '${slug}' already exists.`,
    });
  }

  await env.DB.prepare(
    `INSERT INTO market_agencies (
       id, name, slug, logo_data_url, enabled, sort_order, created_at, updated_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)`
  )
    .bind(
      id,
      name,
      slug,
      logoDataUrl,
      enabled ? 1 : 0,
      sortOrder,
      ctx.nowIso
    )
    .run();

  const created = await env.DB.prepare(
    "SELECT * FROM market_agencies WHERE id = ?1"
  )
    .bind(id)
    .first<MarketAgencyRow>();

  return jsonResponse(
    {
      ok: true,
      agency: created ? formatAgency(created) : null,
      server_time: ctx.nowIso,
    },
    201,
    { "X-Request-Id": ctx.requestId }
  );
}

export async function handleAdminUpdateMarketAgency(
  request: Request,
  env: Env,
  ctx: RequestContext,
  agencyId: string
): Promise<Response> {
  await authenticateAdmin(request, env, ctx, ["super_admin", "support_admin"]);
  await ensureMarketSchema(env.DB);

  const existing = await env.DB.prepare(
    "SELECT * FROM market_agencies WHERE id = ?1"
  )
    .bind(agencyId)
    .first<MarketAgencyRow>();
  if (!existing) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 404,
      message: `Market agency '${agencyId}' not found.`,
    });
  }

  const body = await parseJsonBody<{
    name?: unknown;
    logo_data_url?: unknown;
    enabled?: unknown;
    sort_order?: unknown;
  }>(request);

  const name =
    body.name !== undefined
      ? validateRequiredString(body.name, "Agency name", 64)
      : existing.name;
  const logoDataUrl =
    body.logo_data_url !== undefined
      ? validateLogoDataUrl(body.logo_data_url)
      : existing.logo_data_url;
  const enabled =
    body.enabled !== undefined
      ? Boolean(body.enabled)
        ? 1
        : 0
      : existing.enabled;
  const sortOrder =
    body.sort_order !== undefined
      ? clampNonNegativeInt(body.sort_order, existing.sort_order, 10000)
      : existing.sort_order;

  await env.DB.prepare(
    `UPDATE market_agencies
        SET name = ?2,
            logo_data_url = ?3,
            enabled = ?4,
            sort_order = ?5,
            updated_at = ?6
      WHERE id = ?1`
  )
    .bind(agencyId, name, logoDataUrl, enabled, sortOrder, ctx.nowIso)
    .run();

  const updated = await env.DB.prepare(
    "SELECT * FROM market_agencies WHERE id = ?1"
  )
    .bind(agencyId)
    .first<MarketAgencyRow>();

  return jsonResponse(
    {
      ok: true,
      agency: updated ? formatAgency(updated) : null,
      server_time: ctx.nowIso,
    },
    200,
    { "X-Request-Id": ctx.requestId }
  );
}

export async function handleAdminDeleteMarketAgency(
  request: Request,
  env: Env,
  ctx: RequestContext,
  agencyId: string
): Promise<Response> {
  await authenticateAdmin(request, env, ctx, ["super_admin"]);
  await ensureMarketSchema(env.DB);

  const existing = await env.DB.prepare(
    "SELECT id FROM market_agencies WHERE id = ?1"
  )
    .bind(agencyId)
    .first<{ id: string }>();
  if (!existing) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 404,
      message: `Market agency '${agencyId}' not found.`,
    });
  }

  // Cascade delete chunks -> batches -> categories -> agency cleanly
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM market_batch_chunks
        WHERE batch_id IN (SELECT id FROM market_batches WHERE agency_id = ?1)`
    ).bind(agencyId),
    env.DB.prepare("DELETE FROM market_batches WHERE agency_id = ?1").bind(
      agencyId
    ),
    env.DB.prepare("DELETE FROM market_categories WHERE agency_id = ?1").bind(
      agencyId
    ),
    env.DB.prepare("DELETE FROM market_agencies WHERE id = ?1").bind(agencyId),
  ]);

  return jsonResponse(
    {
      ok: true,
      deleted_id: agencyId,
      server_time: ctx.nowIso,
    },
    200,
    { "X-Request-Id": ctx.requestId }
  );
}

export async function handleAdminCreateMarketCategory(
  request: Request,
  env: Env,
  ctx: RequestContext
): Promise<Response> {
  await authenticateAdmin(request, env, ctx, ["super_admin", "support_admin"]);
  await ensureMarketSchema(env.DB);

  const body = await parseJsonBody<{
    agency_id?: unknown;
    name?: unknown;
    slug?: unknown;
    enabled?: unknown;
    sort_order?: unknown;
  }>(request);

  const agencyId = validateRequiredString(body.agency_id, "Agency ID", 64);
  const agency = await env.DB.prepare(
    "SELECT id FROM market_agencies WHERE id = ?1"
  )
    .bind(agencyId)
    .first<{ id: string }>();
  if (!agency) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 404,
      message: `Market agency '${agencyId}' does not exist.`,
    });
  }

  const name = validateRequiredString(body.name, "Category name", 64);
  const slug = normalizeSlug(body.slug, name, "Category");
  const id = `${agencyId}__${slug}`;
  const enabled = body.enabled === undefined ? true : Boolean(body.enabled);

  let sortOrder: number;
  if (typeof body.sort_order === "number" && Number.isFinite(body.sort_order)) {
    sortOrder = clampNonNegativeInt(body.sort_order, 10, 10000);
  } else {
    const maxRow = await env.DB.prepare(
      "SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM market_categories WHERE agency_id = ?1"
    )
      .bind(agencyId)
      .first<{ max_order: number }>();
    sortOrder = (maxRow?.max_order ?? 0) + 10;
  }

  const existing = await env.DB.prepare(
    "SELECT id FROM market_categories WHERE id = ?1 OR (agency_id = ?2 AND slug = ?3)"
  )
    .bind(id, agencyId, slug)
    .first<{ id: string }>();
  if (existing) {
    throw new ApiError({
      code: "IDEMPOTENCY_CONFLICT",
      status: 409,
      message: `Category '${name}' already exists under this agency.`,
    });
  }

  await env.DB.prepare(
    `INSERT INTO market_categories (
       id, agency_id, name, slug, enabled, sort_order, created_at, updated_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)`
  )
    .bind(id, agencyId, name, slug, enabled ? 1 : 0, sortOrder, ctx.nowIso)
    .run();

  const created = await env.DB.prepare(
    "SELECT * FROM market_categories WHERE id = ?1"
  )
    .bind(id)
    .first<MarketCategoryRow>();

  return jsonResponse(
    {
      ok: true,
      category: created ? formatCategory(created) : null,
      server_time: ctx.nowIso,
    },
    201,
    { "X-Request-Id": ctx.requestId }
  );
}

export async function handleAdminUpdateMarketCategory(
  request: Request,
  env: Env,
  ctx: RequestContext,
  categoryId: string
): Promise<Response> {
  await authenticateAdmin(request, env, ctx, ["super_admin", "support_admin"]);
  await ensureMarketSchema(env.DB);

  const existing = await env.DB.prepare(
    "SELECT * FROM market_categories WHERE id = ?1"
  )
    .bind(categoryId)
    .first<MarketCategoryRow>();
  if (!existing) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 404,
      message: `Market category '${categoryId}' not found.`,
    });
  }

  const body = await parseJsonBody<{
    name?: unknown;
    enabled?: unknown;
    sort_order?: unknown;
  }>(request);

  const name =
    body.name !== undefined
      ? validateRequiredString(body.name, "Category name", 64)
      : existing.name;
  const enabled =
    body.enabled !== undefined
      ? Boolean(body.enabled)
        ? 1
        : 0
      : existing.enabled;
  const sortOrder =
    body.sort_order !== undefined
      ? clampNonNegativeInt(body.sort_order, existing.sort_order, 10000)
      : existing.sort_order;

  await env.DB.prepare(
    `UPDATE market_categories
        SET name = ?2,
            enabled = ?3,
            sort_order = ?4,
            updated_at = ?5
      WHERE id = ?1`
  )
    .bind(categoryId, name, enabled, sortOrder, ctx.nowIso)
    .run();

  const updated = await env.DB.prepare(
    "SELECT * FROM market_categories WHERE id = ?1"
  )
    .bind(categoryId)
    .first<MarketCategoryRow>();

  return jsonResponse(
    {
      ok: true,
      category: updated ? formatCategory(updated) : null,
      server_time: ctx.nowIso,
    },
    200,
    { "X-Request-Id": ctx.requestId }
  );
}

export async function handleAdminDeleteMarketCategory(
  request: Request,
  env: Env,
  ctx: RequestContext,
  categoryId: string
): Promise<Response> {
  await authenticateAdmin(request, env, ctx, ["super_admin"]);
  await ensureMarketSchema(env.DB);

  const existing = await env.DB.prepare(
    "SELECT id FROM market_categories WHERE id = ?1"
  )
    .bind(categoryId)
    .first<{ id: string }>();
  if (!existing) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 404,
      message: `Market category '${categoryId}' not found.`,
    });
  }

  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM market_batch_chunks
        WHERE batch_id IN (SELECT id FROM market_batches WHERE category_id = ?1)`
    ).bind(categoryId),
    env.DB.prepare("DELETE FROM market_batches WHERE category_id = ?1").bind(
      categoryId
    ),
    env.DB.prepare("DELETE FROM market_categories WHERE id = ?1").bind(
      categoryId
    ),
  ]);

  return jsonResponse(
    {
      ok: true,
      deleted_id: categoryId,
      server_time: ctx.nowIso,
    },
    200,
    { "X-Request-Id": ctx.requestId }
  );
}

export async function handleAdminGetMarketDataset(
  request: Request,
  env: Env,
  ctx: RequestContext,
  categoryId: string
): Promise<Response> {
  await authenticateAdmin(request, env, ctx, [
    "super_admin",
    "support_admin",
    "read_only",
  ]);
  await ensureMarketSchema(env.DB);

  const category = await env.DB.prepare(
    "SELECT * FROM market_categories WHERE id = ?1"
  )
    .bind(categoryId)
    .first<MarketCategoryRow>();
  if (!category) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 404,
      message: `Market category '${categoryId}' not found.`,
    });
  }

  if (!category.active_batch_id) {
    return jsonResponse(
      {
        ok: true,
        has_dataset: false,
        category_id: category.id,
        batch_id: null,
        sha256_hex: null,
        gzip_base64: null,
        server_time: ctx.nowIso,
      },
      200,
      { "X-Request-Id": ctx.requestId }
    );
  }

  const chunksRes = await env.DB.prepare(
    `SELECT batch_id, chunk_index, payload_base64
       FROM market_batch_chunks
      WHERE batch_id = ?1
      ORDER BY chunk_index ASC`
  )
    .bind(category.active_batch_id)
    .all<MarketBatchChunkRow>();

  const chunks = chunksRes.results ?? [];
  if (chunks.length === 0) {
    return jsonResponse(
      {
        ok: true,
        has_dataset: false,
        category_id: category.id,
        batch_id: null,
        sha256_hex: null,
        gzip_base64: null,
        server_time: ctx.nowIso,
      },
      200,
      { "X-Request-Id": ctx.requestId }
    );
  }

  return jsonResponse(
    {
      ok: true,
      has_dataset: true,
      category_id: category.id,
      batch_id: category.active_batch_id,
      sha256_hex: category.sha256_hex,
      published_at: category.published_at,
      gzip_base64: chunks.map((c) => c.payload_base64).join(""),
      server_time: ctx.nowIso,
    },
    200,
    { "X-Request-Id": ctx.requestId }
  );
}

export async function handleAdminPublishMarketDataset(
  request: Request,
  env: Env,
  ctx: RequestContext,
  categoryId: string
): Promise<Response> {
  await authenticateAdmin(request, env, ctx, ["super_admin", "support_admin"]);
  await ensureMarketSchema(env.DB);

  const category = await env.DB.prepare(
    "SELECT * FROM market_categories WHERE id = ?1"
  )
    .bind(categoryId)
    .first<MarketCategoryRow>();
  if (!category) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 404,
      message: `Market category '${categoryId}' not found.`,
    });
  }

  const body = await parseJsonBody<{
    batch_id?: unknown;
    sha256_hex?: unknown;
    compressed_bytes?: unknown;
    source_file_count?: unknown;
    raw_row_count?: unknown;
    blocked_adult_count?: unknown;
    invalid_row_count?: unknown;
    deduplicated_count?: unknown;
    final_keyword_count?: unknown;
    hidden_gem_count?: unknown;
    high_traffic_count?: unknown;
    topic_count?: unknown;
    ai_enriched_count?: unknown;
    ai_model_used?: unknown;
    chunks?: unknown;
  }>(request);

  const sha256Hex = validateRequiredString(body.sha256_hex, "sha256_hex", 128)
    .toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha256Hex)) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "sha256_hex must be a valid 64-char SHA-256 hex digest.",
    });
  }

  if (!Array.isArray(body.chunks) || body.chunks.length === 0) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "Dataset snapshot chunks cannot be empty.",
    });
  }
  if (body.chunks.length > MAX_CHUNKS_PER_BATCH) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: `Dataset snapshot exceeds maximum chunk count (${MAX_CHUNKS_PER_BATCH}).`,
    });
  }

  const chunks: string[] = body.chunks.map((c, idx) => {
    if (typeof c !== "string" || !c.trim()) {
      throw new ApiError({
        code: "INVALID_REQUEST",
        status: 400,
        message: `Chunk ${idx} must be a non-empty base64 string.`,
      });
    }
    const trimmed = c.trim();
    if (trimmed.length > MAX_CHUNK_BASE64_LEN) {
      throw new ApiError({
        code: "INVALID_REQUEST",
        status: 400,
        message: `Chunk ${idx} exceeds max size (${MAX_CHUNK_BASE64_LEN} chars).`,
      });
    }
    return trimmed;
  });

  const batchId =
    typeof body.batch_id === "string" &&
    /^mbat_[A-Za-z0-9_-]{8,64}$/.test(body.batch_id.trim())
      ? body.batch_id.trim()
      : generatePrefixedId("mbat", ctx.now.getTime());

  const sourceFileCount = clampNonNegativeInt(body.source_file_count, 1, 1000);
  const rawRowCount = clampNonNegativeInt(body.raw_row_count, 0);
  const blockedAdultCount = clampNonNegativeInt(body.blocked_adult_count, 0);
  const invalidRowCount = clampNonNegativeInt(body.invalid_row_count, 0);
  const deduplicatedCount = clampNonNegativeInt(body.deduplicated_count, 0);
  const finalKeywordCount = clampNonNegativeInt(body.final_keyword_count, 0);
  const hiddenGemCount = clampNonNegativeInt(body.hidden_gem_count, 0);
  const highTrafficCount = clampNonNegativeInt(body.high_traffic_count, 0);
  const topicCount = clampNonNegativeInt(body.topic_count, 0);
  const aiEnrichedCount = clampNonNegativeInt(body.ai_enriched_count, 0);
  const compressedBytes = clampNonNegativeInt(body.compressed_bytes, 0);
  const aiModelUsed =
    typeof body.ai_model_used === "string" && body.ai_model_used.trim()
      ? body.ai_model_used.trim().slice(0, 80)
      : null;

  if (finalKeywordCount === 0) {
    throw new ApiError({
      code: "INVALID_REQUEST",
      status: 400,
      message: "Cannot publish an empty Market Insight dataset (0 safe keywords).",
    });
  }

  // Prune previous batch chunk payloads for this category so D1 storage stays compact,
  // while keeping the lightweight audit rows in market_batches (last 5 runs).
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `DELETE FROM market_batch_chunks
        WHERE batch_id IN (SELECT id FROM market_batches WHERE category_id = ?1)`
    ).bind(categoryId),
    env.DB.prepare(
      `INSERT INTO market_batches (
         id, agency_id, category_id, source_file_count, raw_row_count,
         blocked_adult_count, invalid_row_count, deduplicated_count,
         final_keyword_count, chunk_count, compressed_bytes, sha256_hex,
         ai_model_used, summary_json, published_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`
    ).bind(
      batchId,
      category.agency_id,
      categoryId,
      sourceFileCount,
      rawRowCount,
      blockedAdultCount,
      invalidRowCount,
      deduplicatedCount,
      finalKeywordCount,
      chunks.length,
      compressedBytes,
      sha256Hex,
      aiModelUsed,
      JSON.stringify({
        hidden_gem_count: hiddenGemCount,
        high_traffic_count: highTrafficCount,
        topic_count: topicCount,
        ai_enriched_count: aiEnrichedCount,
      }),
      ctx.nowIso
    ),
  ];

  chunks.forEach((chunkPayload, index) => {
    statements.push(
      env.DB.prepare(
        `INSERT INTO market_batch_chunks (batch_id, chunk_index, payload_base64)
         VALUES (?1, ?2, ?3)`
      ).bind(batchId, index, chunkPayload)
    );
  });

  statements.push(
    env.DB.prepare(
      `UPDATE market_categories
          SET active_batch_id = ?2,
              keyword_count = ?3,
              hidden_gem_count = ?4,
              high_traffic_count = ?5,
              topic_count = ?6,
              ai_enriched_count = ?7,
              sha256_hex = ?8,
              published_at = ?9,
              updated_at = ?9
        WHERE id = ?1`
    ).bind(
      categoryId,
      batchId,
      finalKeywordCount,
      hiddenGemCount,
      highTrafficCount,
      topicCount,
      aiEnrichedCount,
      sha256Hex,
      ctx.nowIso
    )
  );

  await env.DB.batch(statements);

  const [updatedCategory, createdBatch] = await Promise.all([
    env.DB.prepare("SELECT * FROM market_categories WHERE id = ?1")
      .bind(categoryId)
      .first<MarketCategoryRow>(),
    env.DB.prepare("SELECT * FROM market_batches WHERE id = ?1")
      .bind(batchId)
      .first<MarketBatchRow>(),
  ]);

  return jsonResponse(
    {
      ok: true,
      category: updatedCategory ? formatCategory(updatedCategory) : null,
      batch: createdBatch ? formatBatchAudit(createdBatch) : null,
      server_time: ctx.nowIso,
    },
    201,
    { "X-Request-Id": ctx.requestId }
  );
}

