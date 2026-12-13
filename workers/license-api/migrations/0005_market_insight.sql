-- =============================================================================
-- StockStudio Pro — Migration 0005: Market Insight Agencies, Categories & Snapshots
-- Additive schema ONLY (zero mutations to existing license/admin/studio_tools tables).
-- Stores Agency + Category hierarchy, pre-computed batch audit metadata, and
-- gzip-compressed dataset snapshot chunks so desktop clients sync in 1 query.
-- =============================================================================

CREATE TABLE IF NOT EXISTS market_agencies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  logo_data_url TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_market_agencies_sort
  ON market_agencies (sort_order ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS market_categories (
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
);

CREATE INDEX IF NOT EXISTS idx_market_categories_agency_sort
  ON market_categories (agency_id, sort_order ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS market_batches (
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
);

CREATE INDEX IF NOT EXISTS idx_market_batches_category
  ON market_batches (category_id, published_at DESC);

CREATE TABLE IF NOT EXISTS market_batch_chunks (
  batch_id TEXT NOT NULL REFERENCES market_batches(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  payload_base64 TEXT NOT NULL,
  PRIMARY KEY (batch_id, chunk_index)
);

