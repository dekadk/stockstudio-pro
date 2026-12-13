-- =============================================================================
-- StockStudio Pro — Migration 0006: 1x 7-Day Trial Ledger & Lynk.id Webhook
-- Engine: Cloudflare D1 (SQLite 3 compatible)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. TABLE: trial_consumptions
-- Permanent, append-only hardware & device fingerprint ledger enforcing strictly
-- ONE 7-day trial per physical device across uninstalls, reinstalls, and fresh
-- trial license keys.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS trial_consumptions (
    id                      TEXT PRIMARY KEY,
    device_fingerprint      TEXT NOT NULL UNIQUE,
    hardware_fingerprint    TEXT,
    email_hash              TEXT,
    ip_hash                 TEXT,
    license_id              TEXT NOT NULL
                            REFERENCES licenses(id) ON DELETE RESTRICT,
    device_id               TEXT NOT NULL,
    device_name             TEXT NOT NULL,
    platform                TEXT NOT NULL DEFAULT 'windows',
    claimed_via             TEXT NOT NULL
                            CHECK (claimed_via IN ('app_self_serve', 'license_key')),
    activated_at            TEXT NOT NULL,
    expires_at              TEXT NOT NULL,
    created_at              TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trial_consumptions_hw_fp
    ON trial_consumptions (hardware_fingerprint);

CREATE INDEX IF NOT EXISTS idx_trial_consumptions_email
    ON trial_consumptions (email_hash);

CREATE INDEX IF NOT EXISTS idx_trial_consumptions_license
    ON trial_consumptions (license_id);

-- -----------------------------------------------------------------------------
-- 2. TABLE: lynk_product_mappings
-- Maps Lynk.id products (primary: items[].uuid, fallback: normalized product
-- title) to StockStudio Pro license plans, durations, and default device limits.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lynk_product_mappings (
    id                      TEXT PRIMARY KEY,
    lynk_product_uuid       TEXT UNIQUE,
    product_title_match     TEXT NOT NULL,
    plan_code               TEXT NOT NULL,
    plan_name               TEXT NOT NULL,
    license_type            TEXT NOT NULL
                            CHECK (license_type IN ('perpetual', 'subscription')),
    billing_interval        TEXT NOT NULL
                            CHECK (billing_interval IN ('lifetime', 'monthly', 'yearly')),
    duration_days           INTEGER,
    default_device_limit    INTEGER NOT NULL DEFAULT 1
                            CHECK (default_device_limit >= 1 AND default_device_limit <= 100),
    min_expected_amount_idr INTEGER NOT NULL DEFAULT 0
                            CHECK (min_expected_amount_idr >= 0),
    enabled                 INTEGER NOT NULL DEFAULT 1
                            CHECK (enabled IN (0, 1)),
    created_at              TEXT NOT NULL,
    updated_at              TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_lynk_product_mappings_enabled
    ON lynk_product_mappings (enabled);

-- Seed default StockStudio Pro 3-tier decoy pricing products
INSERT OR IGNORE INTO lynk_product_mappings (
    id, lynk_product_uuid, product_title_match, plan_code, plan_name,
    license_type, billing_interval, duration_days, default_device_limit,
    min_expected_amount_idr, enabled, created_at, updated_at
) VALUES
    (
        'lmap_quarterly',
        NULL,
        'stockstudio pro - 3 bulan',
        'pro_quarterly',
        'Pro 3 Bulan',
        'subscription',
        'monthly',
        90,
        1,
        45000,
        1,
        '2026-01-01T00:00:00Z',
        '2026-01-01T00:00:00Z'
    ),
    (
        'lmap_yearly',
        NULL,
        'stockstudio pro - 1 tahun',
        'pro_yearly',
        'Pro 1 Tahun',
        'subscription',
        'yearly',
        365,
        1,
        100000,
        1,
        '2026-01-01T00:00:00Z',
        '2026-01-01T00:00:00Z'
    ),
    (
        'lmap_lifetime',
        NULL,
        'stockstudio pro - lifetime',
        'lifetime',
        'Lifetime Pro',
        'perpetual',
        'lifetime',
        NULL,
        2,
        120000,
        1,
        '2026-01-01T00:00:00Z',
        '2026-01-01T00:00:00Z'
    );

-- -----------------------------------------------------------------------------
-- 3. TABLE: lynk_webhook_orders
-- Idempotent ledger & review queue for incoming Lynk.id `payment.received`
-- webhook notifications (`ref_id` unique) + self-serve buyer claim/resend.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lynk_webhook_orders (
    id                      TEXT PRIMARY KEY,
    ref_id                  TEXT NOT NULL UNIQUE,
    message_id              TEXT NOT NULL,
    event_name              TEXT NOT NULL,
    status                  TEXT NOT NULL
                            CHECK (status IN (
                                'issued',
                                'ignored_non_stockstudio',
                                'needs_review',
                                'email_failed'
                            )),
    status_reason           TEXT,
    customer_email          TEXT,
    customer_name           TEXT,
    customer_phone          TEXT,
    product_uuid            TEXT,
    product_title           TEXT,
    grand_total             INTEGER NOT NULL DEFAULT 0,
    voucher_code            TEXT,
    plan_code               TEXT,
    license_id              TEXT
                            REFERENCES licenses(id) ON DELETE SET NULL,
    email_delivery_status   TEXT NOT NULL DEFAULT 'not_sent'
                            CHECK (email_delivery_status IN (
                                'not_sent',
                                'sent',
                                'failed',
                                'skipped_no_provider'
                            )),
    email_provider          TEXT,
    email_sent_at           TEXT,
    email_error             TEXT,
    payload_json            TEXT NOT NULL,
    occurred_at             TEXT NOT NULL,
    created_at              TEXT NOT NULL,
    updated_at              TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_lynk_webhook_orders_status
    ON lynk_webhook_orders (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_lynk_webhook_orders_email
    ON lynk_webhook_orders (customer_email, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_lynk_webhook_orders_license
    ON lynk_webhook_orders (license_id);
