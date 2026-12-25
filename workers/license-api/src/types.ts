// =============================================================================
// StockStudio Pro License API (v0.2.0) — Type Definitions & Domain Contracts
// =============================================================================

export interface Env {
  DB: D1Database;

  // Public environment variables (from wrangler.toml [vars])
  ENVIRONMENT?: string;
  PRODUCT_ID?: string;
  ISSUER?: string;
  DEFAULT_DEVICE_LIMIT?: string;
  LEASE_TTL_DAYS?: string;
  MAX_CLOCK_SKEW_SECONDS?: string;
  LICENSE_KEY_PEPPER_VERSION?: string;
  LICENSE_SIGNING_KID?: string;

  // Server-side secrets (from Cloudflare Secrets / .dev.vars)
  LICENSE_KEY_PEPPER: string;
  ADMIN_TOKEN_PEPPER: string;
  IP_HASH_SALT: string;
  LICENSE_SIGNING_PRIVATE_KEY_JWK: string;
  LICENSE_SIGNING_PUBLIC_KEY_BASE64?: string;
  BILLING_WEBHOOK_SECRETS_JSON?: string;
  LYNK_MERCHANT_KEY?: string;
  RESEND_API_KEY?: string;
  BREVO_API_KEY?: string;
  EMAIL_FROM?: string;
  EMAIL_FROM_NAME?: string;
  APP_DOWNLOAD_URL?: string;
}

export type ProductEntitlementId = "desktop" | "vectorizer_extension";
export const SUPPORTED_PRODUCT_ENTITLEMENTS: readonly ProductEntitlementId[] = [
  "desktop",
  "vectorizer_extension",
] as const;

export type LicenseType = "perpetual" | "subscription";
export type BillingInterval = "lifetime" | "monthly" | "yearly";
export type LicenseStatus =
  | "pending_activation"
  | "active"
  | "past_due"
  | "expired"
  | "suspended"
  | "revoked";
export type ActivationStatus = "active" | "deactivated" | "revoked" | "expired";
export type AdminRole = "super_admin" | "support_admin" | "billing_system" | "read_only";
export type PlatformType = "windows" | "macos" | "linux";

export type CanonicalBillingEventType =
  | "payment.succeeded"
  | "payment.failed"
  | "subscription.created"
  | "subscription.renewed"
  | "subscription.canceled"
  | "payment.refunded"
  | "payment.chargeback";

export type LicenseEventType =
  | "license.issued"
  | "license.activated"
  | "license.rebound_on_reinstall"
  | "license.validated"
  | "license.validation_failed"
  | "license.device_limit_rejected"
  | "license.deactivated"
  | "license.expired"
  | "license.past_due"
  | "license.renewed"
  | "license.suspended"
  | "license.reinstated"
  | "license.revoked"
  | "license.updated";

export interface LicenseEntitlements {
  products?: ProductEntitlementId[];
  features: string[];
  max_accounts: number | null;
  updates_until: string | null;
  max_app_version: string | null;
}

export interface SignedLeasePayload {
  ver: 1;
  kid: string;
  jti: string;
  iss: string;
  aud: string;
  iat: string;
  exp: string;
  offline_grace_until: string;
  license_id: string;
  activation_id: string;
  device_id: string;
  device_fingerprint: string;
  plan_code: string;
  plan_name: string;
  license_type: LicenseType;
  billing_interval: BillingInterval;
  status: LicenseStatus;
  lifetime: boolean;
  expires_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  device_limit: number;
  devices_used: number;
  entitlements: LicenseEntitlements;
}

export interface LicenseRow {
  id: string;
  product_id: string;
  key_prefix: string;
  key_hash: string;
  key_pepper_version: number;
  plan_code: string;
  plan_name: string;
  license_type: LicenseType;
  billing_interval: BillingInterval;
  status: LicenseStatus;
  device_limit: number;
  active_devices_count: number;
  issued_at: string;
  activated_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  expires_at: string | null;
  grace_until: string | null;
  cancel_at_period_end: number;
  canceled_at: string | null;
  updates_until: string | null;
  max_app_version: string | null;
  entitlements_json: string;
  customer_email: string | null;
  customer_name: string | null;
  external_customer_id: string | null;
  external_order_id: string | null;
  suspended_at: string | null;
  suspension_reason: string | null;
  revoked_at: string | null;
  revocation_reason: string | null;
  notes: string | null;
  idempotency_key: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ActivationRow {
  id: string;
  license_id: string;
  device_id: string;
  device_fingerprint: string;
  device_name_snapshot: string;
  app_version_snapshot: string;
  token_prefix: string;
  token_hash: string;
  status: ActivationStatus;
  last_lease_jti: string | null;
  last_lease_issued_at: string;
  last_lease_expires_at: string;
  activated_at: string;
  last_validated_at: string;
  last_seen_ip_hash: string | null;
  deactivated_at: string | null;
  deactivated_by: string | null;
  deactivation_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface DeviceRow {
  id: string;
  device_fingerprint: string;
  device_name: string;
  platform: PlatformType;
  os_version: string | null;
  arch: string | null;
  last_app_version: string | null;
  first_seen_at: string;
  last_seen_at: string;
  updated_at: string;
}

export interface AdminApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  role: AdminRole;
  status: "active" | "revoked";
  allowed_ips_json: string | null;
  last_used_at: string | null;
  expires_at: string | null;
  created_by: string | null;
  created_at: string;
  revoked_at: string | null;
}

export interface BillingSubscriptionRow {
  id: string;
  license_id: string;
  provider: string;
  external_customer_id: string | null;
  external_subscription_id: string;
  external_plan_id: string | null;
  billing_interval: "monthly" | "yearly";
  provider_status: string;
  currency: string | null;
  unit_amount_minor: number | null;
  current_period_start: string;
  current_period_end: string;
  cancel_at_period_end: number;
  canceled_at: string | null;
  last_payment_event_id: string | null;
  last_payment_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface BillingEventRow {
  id: string;
  provider: string;
  provider_event_id: string;
  canonical_event_type: CanonicalBillingEventType;
  license_id: string | null;
  billing_subscription_id: string | null;
  external_invoice_id: string | null;
  amount_minor: number | null;
  currency: string | null;
  period_start_granted: string | null;
  period_end_granted: string | null;
  processing_status: "processed" | "ignored" | "failed";
  payload_sha256: string;
  error_message: string | null;
  occurred_at: string;
  processed_at: string;
}

export interface StudioToolRow {
  id: string;
  name: string;
  category: string;
  description: string;
  url: string;
  badge: string;
  icon: string;
  enabled: number;
  sort_order: number;
  thumbnails_json?: string | null;
  youtube_url?: string | null;
  help_description?: string | null;
  created_at: string;
  updated_at: string;
}

export interface MarketAgencyRow {
  id: string;
  name: string;
  slug: string;
  logo_data_url: string | null;
  enabled: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface MarketCategoryRow {
  id: string;
  agency_id: string;
  name: string;
  slug: string;
  enabled: number;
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

export interface MarketBatchRow {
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
  summary_json: string;
  published_at: string;
}

export interface MarketBatchChunkRow {
  batch_id: string;
  chunk_index: number;
  payload_base64: string;
}

export interface RequestContext {
  requestId: string;
  now: Date;
  nowIso: string;
  clientIp: string | null;
  ipHash: string;
  userAgent: string;
}

export interface TrialConsumptionRow {
  id: string;
  device_fingerprint: string;
  hardware_fingerprint: string | null;
  email_hash: string | null;
  ip_hash: string | null;
  license_id: string;
  device_id: string;
  device_name: string;
  platform: PlatformType;
  claimed_via: "app_self_serve" | "license_key";
  activated_at: string;
  expires_at: string;
  created_at: string;
}

export interface LynkProductMappingRow {
  id: string;
  lynk_product_uuid: string | null;
  product_title_match: string;
  plan_code: string;
  plan_name: string;
  license_type: LicenseType;
  billing_interval: BillingInterval;
  duration_days: number | null;
  default_device_limit: number;
  min_expected_amount_idr: number;
  enabled: number;
  created_at: string;
  updated_at: string;
}

export type LynkOrderStatus =
  | "issued"
  | "ignored_non_stockstudio"
  | "needs_review"
  | "email_failed";

export type LynkEmailDeliveryStatus =
  | "not_sent"
  | "sent"
  | "failed"
  | "skipped_no_provider";

export interface LynkWebhookOrderRow {
  id: string;
  ref_id: string;
  message_id: string;
  event_name: string;
  status: LynkOrderStatus;
  status_reason: string | null;
  customer_email: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  product_uuid: string | null;
  product_title: string | null;
  grand_total: number;
  voucher_code: string | null;
  plan_code: string | null;
  license_id: string | null;
  email_delivery_status: LynkEmailDeliveryStatus;
  email_provider: string | null;
  email_sent_at: string | null;
  email_error: string | null;
  payload_json: string;
  occurred_at: string;
  created_at: string;
  updated_at: string;
}
