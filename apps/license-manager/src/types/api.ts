export type Environment = "staging" | "production";

export type AdminRole =
  | "super_admin"
  | "support_admin"
  | "billing_system"
  | "read_only";

export type LicenseStatus =
  | "pending_activation"
  | "active"
  | "past_due"
  | "expired"
  | "suspended"
  | "revoked";

export type LicenseType = "perpetual" | "subscription";
export type BillingInterval = "lifetime" | "monthly" | "yearly";
export type ProductCode = "desktop" | "vectorizer_extension";

export interface AdminIdentity {
  id: string;
  name: string;
  key_prefix: string;
  role: AdminRole;
  permissions: string[];
  allowed_ips_configured: boolean;
  expires_at: string | null;
  last_used_at: string | null;
}

export interface AdminMeResponse {
  ok: boolean;
  admin: AdminIdentity;
  environment: string;
  signing_kid: string;
  server_time: string;
}

export interface SessionStatus {
  unlocked: boolean;
  environment: Environment;
  api_base_url: string;
  has_stored_credential: boolean;
  idle_timeout_secs: number;
  idle_remaining_secs: number;
  credential_service: string;
  admin_me: AdminMeResponse | null;
  locked_reason: string | null;
}

export interface LicenseEntitlements {
  products: string[];
  features: string[];
  max_accounts: number | null;
  updates_until: string | null;
  max_app_version: string | null;
}

export interface LicenseSummary {
  license_id: string;
  key_prefix: string;
  plan_code: string;
  plan_name: string;
  license_type: LicenseType;
  billing_interval: BillingInterval;
  status: LicenseStatus;
  lifetime: boolean;
  expires_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  grace_until: string | null;
  cancel_at_period_end: boolean | null;
  device_limit: number;
  devices_used: number;
  entitlements: LicenseEntitlements;
  customer_email: string | null;
  customer_name: string | null;
  external_customer_id: string | null;
  external_order_id: string | null;
  issued_at: string | null;
  activated_at: string | null;
  suspended_at: string | null;
  suspension_reason: string | null;
  revoked_at: string | null;
  revocation_reason: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaginationMeta {
  limit: number;
  sort?: string | null;
  has_more: boolean;
  next_cursor: string | null;
}

export interface AdminLicensesResponse {
  ok: boolean;
  items: LicenseSummary[];
  pagination: PaginationMeta;
  server_time: string;
}

export interface ActivationSummary {
  activation_id: string;
  device_id: string;
  device_name: string | null;
  app_version: string | null;
  status: string;
  activated_at: string | null;
  last_validated_at: string | null;
  deactivated_at: string | null;
  deactivated_by: string | null;
  deactivation_reason: string | null;
}

export interface BillingSubscriptionSummary {
  id: string | null;
  provider: string | null;
  provider_status: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  last_payment_at: string | null;
}

export interface AuditEventItem {
  id: string;
  license_id: string | null;
  activation_id: string | null;
  device_id: string | null;
  event_type: string;
  actor_type: string;
  actor_id: string | null;
  previous_status: string | null;
  new_status: string | null;
  ip_hash_prefix: string | null;
  metadata: Record<string, unknown>;
  metadata_json?: string | null;
  created_at: string;
}

export interface AdminLicenseDetailResponse {
  ok: boolean;
  license: LicenseSummary;
  activations: ActivationSummary[];
  billing_subscription: BillingSubscriptionSummary | null;
  events: AuditEventItem[];
  server_time: string;
}

export interface DashboardStats {
  total_licenses: number;
  by_status: {
    pending_activation: number;
    active: number;
    past_due: number;
    expired: number;
    suspended: number;
    revoked: number;
  };
  by_license_type: {
    perpetual: number;
    subscription: number;
  };
  by_billing_interval: {
    lifetime: number;
    monthly: number;
    yearly: number;
  };
  active_device_activations: number;
  expiring_within_7d: number;
  issued_last_30d: number;
}

export interface AdminStatsResponse {
  ok: boolean;
  stats: DashboardStats;
  environment: string;
  signing_kid: string;
  server_time: string;
}

export interface AdminEventsResponse {
  ok: boolean;
  items: AuditEventItem[];
  pagination: PaginationMeta;
  server_time: string;
}

export interface ListLicensesQuery {
  limit?: number;
  cursor?: string | null;
  sort?: "created_desc" | "created_asc";
  status?: string;
  license_type?: string;
  billing_interval?: string;
  plan_code?: string;
  product?: string;
  q?: string;
}

export interface ListEventsQuery {
  limit?: number;
  cursor?: string | null;
  license_id?: string;
  event_type?: string;
  actor_type?: string;
  from?: string;
  to?: string;
}

export interface CreateLicensePayload {
  plan_code: string;
  plan_name: string;
  license_type: LicenseType;
  billing_interval: BillingInterval;
  device_limit: number;
  current_period_start?: string;
  current_period_end?: string;
  expires_at?: string;
  customer_email?: string;
  customer_name?: string;
  external_customer_id?: string;
  external_order_id?: string;
  notes?: string;
  entitlements: {
    products: ProductCode[];
  };
}

export interface IssueLicenseCommandInput {
  expected_environment: Environment;
  idempotency_key: string;
  payload: CreateLicensePayload;
}

export type IssueLicenseOutcomeKind =
  | "created"
  | "duplicate_conflict"
  | "uncertain"
  | "rejected";

export interface IssueLicenseResult {
  outcome: IssueLicenseOutcomeKind;
  license: LicenseSummary | null;
  one_time_license_key: string | null;
  audit_event_verified: boolean;
  existing_license_id: string | null;
  existing_key_prefix: string | null;
  idempotency_key: string;
  message: string | null;
}

export interface RevokeLicenseCommandInput {
  expected_environment: Environment;
  license_id: string;
  expected_key_prefix: string;
  confirm_key_prefix: string;
  reason: string;
}

export interface ForceDeactivateDeviceCommandInput {
  expected_environment: Environment;
  license_id: string;
  activation_id: string;
  expected_key_prefix: string;
  confirm_key_prefix: string;
  reason: string;
}

export interface LifecycleMutationResult {
  outcome: "completed" | "uncertain" | "rejected";
  already_applied: boolean;
  audit_event_verified: boolean;
  detail: AdminLicenseDetailResponse | null;
  message: string | null;
}

export interface StudioToolItem {
  id: string;
  name: string;
  category: string;
  description: string;
  url: string;
  badge: string;
  icon: string;
  enabled: boolean;
  sort_order: number;
  thumbnails?: string[];
  youtube_url?: string | null;
  help_description?: string;
  created_at: string;
  updated_at: string;
}

export interface AdminStudioToolsResponse {
  ok: boolean;
  tools: StudioToolItem[];
  server_time: string;
}

export interface AdminStudioToolMutationResponse {
  ok: boolean;
  tool: StudioToolItem | null;
  server_time: string;
}

export interface AdminStudioToolDeleteResponse {
  ok: boolean;
  deleted_id: string;
  server_time: string;
}

export interface CreateStudioToolCommandInput {
  expected_environment: Environment;
  payload: {
    id?: string;
    name: string;
    category?: string;
    description?: string;
    url: string;
    badge?: string;
    icon?: string;
    enabled?: boolean;
    sort_order?: number;
    thumbnails?: string[];
    youtube_url?: string;
    help_description?: string;
  };
}

export interface UpdateStudioToolCommandInput {
  expected_environment: Environment;
  tool_id: string;
  payload: {
    name?: string;
    category?: string;
    description?: string;
    url?: string;
    badge?: string;
    icon?: string;
    enabled?: boolean;
    sort_order?: number;
    thumbnails?: string[];
    youtube_url?: string;
    help_description?: string;
  };
}

export interface DeleteStudioToolCommandInput {
  expected_environment: Environment;
  tool_id: string;
}

export interface UpdateLicenseCommandInput {
  expected_environment: Environment;
  license_id: string;
  payload: {
    device_limit?: number;
    customer_email?: string;
    customer_name?: string;
    notes?: string;
    entitlements?: {
      products: ProductCode[];
    };
  };
}

export interface ReasonMutationCommandInput {
  expected_environment: Environment;
  license_id: string;
  reason: string;
}

export interface RenewSubscriptionCommandInput {
  expected_environment: Environment;
  license_id: string;
  payload: {
    billing_provider?: string;
    external_payment_id: string;
    new_period_start: string;
    new_period_end: string;
    reason?: string;
  };
}

// =============================================================================
// Market Insight Admin DTOs
// =============================================================================

export interface MarketAgencyItem {
  id: string;
  name: string;
  slug: string;
  logo_data_url: string | null;
  enabled: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface MarketCategoryItem {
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

export interface MarketBatchAuditItem {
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

export interface AdminMarketCatalogResponse {
  ok: boolean;
  agencies: MarketAgencyItem[];
  categories: MarketCategoryItem[];
  recent_batches: MarketBatchAuditItem[];
  server_time: string;
}

export interface AdminMarketAgencyMutationResponse {
  ok: boolean;
  agency: MarketAgencyItem | null;
  server_time: string;
}

export interface AdminMarketCategoryMutationResponse {
  ok: boolean;
  category: MarketCategoryItem | null;
  server_time: string;
}

export interface AdminMarketDeleteResponse {
  ok: boolean;
  deleted_id: string;
  server_time: string;
}

export interface AdminMarketPublishResponse {
  ok: boolean;
  category: MarketCategoryItem | null;
  batch: MarketBatchAuditItem | null;
  server_time: string;
}

export interface CreateMarketAgencyCommandInput {
  expected_environment: Environment;
  payload: {
    slug?: string;
    name: string;
    logo_data_url?: string | null;
    enabled?: boolean;
    sort_order?: number;
  };
}

export interface UpdateMarketAgencyCommandInput {
  expected_environment: Environment;
  agency_id: string;
  payload: {
    name?: string;
    logo_data_url?: string | null;
    enabled?: boolean;
    sort_order?: number;
  };
}

export interface DeleteMarketAgencyCommandInput {
  expected_environment: Environment;
  agency_id: string;
}

export interface CreateMarketCategoryCommandInput {
  expected_environment: Environment;
  payload: {
    agency_id: string;
    name: string;
    slug?: string;
    enabled?: boolean;
    sort_order?: number;
  };
}

export interface UpdateMarketCategoryCommandInput {
  expected_environment: Environment;
  category_id: string;
  payload: {
    name?: string;
    enabled?: boolean;
    sort_order?: number;
  };
}

export interface DeleteMarketCategoryCommandInput {
  expected_environment: Environment;
  category_id: string;
}

export interface OllamaStatus {
  online: boolean;
  base_url: string;
  models: string[];
  recommended_model: string | null;
  error: string | null;
}

export interface GeminiKeyPoolStatus {
  configured: boolean;
  key_count: number;
  masked_keys: string[];
}

export interface CsvInputSource {
  file_name: string;
  content: string;
}

export interface ProcessMarketBatchCommandInput {
  expected_environment: Environment;
  agency_id: string;
  agency_name: string;
  category_id: string;
  category_name: string;
  file_paths?: string[];
  inline_sources?: CsvInputSource[];
  merge_mode?: "append" | "replace";
  data_lag_months?: number;
  ai_provider?: "gemini" | "ollama" | "none";
  gemini_model?: string | null;
  inline_gemini_keys?: string | null;
  use_ollama?: boolean;
  ollama_base_url?: string | null;
  ollama_model?: string | null;
  max_ai_keywords?: number;
  publish_immediately?: boolean;
}

export interface MarketDatasetAudit {
  source_file_count: number;
  raw_row_count: number;
  blocked_adult_count: number;
  invalid_row_count: number;
  deduplicated_count: number;
  final_keyword_count: number;
  ai_enriched_count: number;
  retained_historical_count?: number;
  multi_batch_verified_count?: number;
}

export interface MarketDatasetOverview {
  total_keywords: number;
  hidden_gem_count: number;
  high_traffic_count: number;
  measured_traffic_count: number;
  trademark_risk_count: number;
  seasonal_count: number;
  evergreen_count: number;
  topic_count: number;
  cumulative_batches?: number;
  data_lag_months?: number;
  multi_batch_verified_count?: number;
  build_now_count?: number;
  upcoming_peak_count?: number;
  market_summary: string;
  recommended_focus: string;
  caution_area: string;
}

export interface MarketTopicCluster {
  id: string;
  name: string;
  keyword_count: number;
  hidden_gem_count: number;
  avg_opportunity_score: number;
  avg_traffic: number | null;
  seasonality: string;
  top_keywords: string[];
  creative_direction: string;
  recommended_tool_id?: string | null;
  recommended_tool_name?: string | null;
  action_label?: string;
}

export interface MarketKeywordPreviewItem {
  id: string;
  keyword: string;
  source_type: string;
  source_url?: string | null;
  provider_classification: string | null;
  traffic_raw: string | null;
  traffic_value: number | null;
  opportunity_score: number;
  confidence_score: number;
  competition_hint: string;
  topic_name: string;
  seasonality: string;
  trademark_risk: boolean;
  why_it_matters: string;
  ai_enriched: boolean;
  batch_appearances?: number;
  trend_direction?: string;
  action_verdict?: string;
  action_label?: string;
  recommended_tool_id?: string | null;
  recommended_tool_name?: string | null;
}

export interface MarketForecastKeywordPick {
  keyword_id: string;
  keyword: string;
  opportunity_score: number;
  batch_appearances: number;
  signal_label: string;
  source_url?: string | null;
  recommended_tool_id?: string | null;
  recommended_tool_name?: string | null;
  is_evergreen_momentum?: boolean;
}

export interface MarketMonthlyForecast {
  month_offset: number;
  target_year: number;
  target_month: number;
  month_label: string;
  upload_window_badge: string;
  lead_time_advice: string;
  demand_score: number;
  matched_csv_count: number;
  hidden_gem_count: number;
  calendar_events: string[];
  top_csv_picks: MarketForecastKeywordPick[];
  recommended_tool_id?: string | null;
  recommended_tool_name?: string | null;
}

export interface MarketBatchPreview {
  batch_id: string;
  agency_id: string;
  agency_name: string;
  category_id: string;
  category_name: string;
  sha256_hex: string;
  compressed_bytes: number;
  chunk_count: number;
  ai_model_used: string | null;
  audit: MarketDatasetAudit;
  overview: MarketDatasetOverview;
  topics: MarketTopicCluster[];
  forecast_3m?: MarketMonthlyForecast[];
  sample_keywords: MarketKeywordPreviewItem[];
  published: boolean;
  publish_result: AdminMarketPublishResponse | null;
}

export interface PublishPreparedBatchCommandInput {
  expected_environment: Environment;
  batch_id: string;
  category_id: string;
}
