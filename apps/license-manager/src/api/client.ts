import { invoke } from "@tauri-apps/api/core";
import type {
  AdminEventsResponse,
  AdminLicenseDetailResponse,
  AdminLicensesResponse,
  AdminMeResponse,
  AdminStatsResponse,
  AdminStudioToolDeleteResponse,
  AdminStudioToolMutationResponse,
  AdminStudioToolsResponse,
  AdminMarketAgencyMutationResponse,
  AdminMarketCatalogResponse,
  AdminMarketCategoryMutationResponse,
  AdminMarketDeleteResponse,
  AdminMarketPublishResponse,
  CreateMarketAgencyCommandInput,
  CreateMarketCategoryCommandInput,
  CreateStudioToolCommandInput,
  DeleteMarketAgencyCommandInput,
  DeleteMarketCategoryCommandInput,
  DeleteStudioToolCommandInput,
  Environment,
  ForceDeactivateDeviceCommandInput,
  GeminiKeyPoolStatus,
  IssueLicenseCommandInput,
  IssueLicenseResult,
  LifecycleMutationResult,
  ListEventsQuery,
  ListLicensesQuery,
  MarketBatchPreview,
  OllamaStatus,
  ProcessMarketBatchCommandInput,
  PublishPreparedBatchCommandInput,
  ReasonMutationCommandInput,
  RenewSubscriptionCommandInput,
  RevokeLicenseCommandInput,
  SessionStatus,
  UpdateLicenseCommandInput,
  UpdateMarketAgencyCommandInput,
  UpdateMarketCategoryCommandInput,
  UpdateStudioToolCommandInput,
} from "../types/api";

/**
 * Strictly typed IPC boundary between React and the Rust Tauri core.
 * React NEVER attaches Authorization headers, NEVER receives the Admin API key,
 * and NEVER makes direct external HTTP calls.
 */
export interface AdminBackendClient {
  getSessionStatus(): Promise<SessionStatus>;
  setEnvironment(environment: Environment): Promise<SessionStatus>;
  setIdleTimeout(timeoutSecs: number): Promise<SessionStatus>;
  unlockWithKey(
    apiKey: string,
    rememberInKeyring: boolean
  ): Promise<SessionStatus>;
  unlockFromKeyring(): Promise<SessionStatus>;
  lockSession(): Promise<SessionStatus>;
  forgetStoredCredential(): Promise<SessionStatus>;
  touchActivity(): Promise<SessionStatus>;
  fetchAdminMe(): Promise<AdminMeResponse>;
  fetchDashboardStats(): Promise<AdminStatsResponse>;
  fetchLicenses(params?: ListLicensesQuery): Promise<AdminLicensesResponse>;
  fetchLicenseDetails(licenseId: string): Promise<AdminLicenseDetailResponse>;
  fetchEvents(params?: ListEventsQuery): Promise<AdminEventsResponse>;
  issueLicense(input: IssueLicenseCommandInput): Promise<IssueLicenseResult>;
  copyOneTimeKeyToClipboard(licenseId: string): Promise<number>;
  exportOneTimeKeyVault(
    licenseId: string,
    targetPath: string,
    passphrase: string
  ): Promise<string>;
  dismissOneTimeKey(): Promise<void>;
  revokeLicense(
    input: RevokeLicenseCommandInput
  ): Promise<LifecycleMutationResult>;
  forceDeactivateDevice(
    input: ForceDeactivateDeviceCommandInput
  ): Promise<LifecycleMutationResult>;
  updateLicense(
    input: UpdateLicenseCommandInput
  ): Promise<LifecycleMutationResult>;
  suspendLicense(
    input: ReasonMutationCommandInput
  ): Promise<LifecycleMutationResult>;
  reinstateLicense(
    input: ReasonMutationCommandInput
  ): Promise<LifecycleMutationResult>;
  renewSubscription(
    input: RenewSubscriptionCommandInput
  ): Promise<LifecycleMutationResult>;
  fetchStudioTools?(): Promise<AdminStudioToolsResponse>;
  createStudioTool?(
    input: CreateStudioToolCommandInput
  ): Promise<AdminStudioToolMutationResponse>;
  updateStudioTool?(
    input: UpdateStudioToolCommandInput
  ): Promise<AdminStudioToolMutationResponse>;
  deleteStudioTool?(
    input: DeleteStudioToolCommandInput
  ): Promise<AdminStudioToolDeleteResponse>;
  fetchMarketCatalog?(): Promise<AdminMarketCatalogResponse>;
  createMarketAgency?(
    input: CreateMarketAgencyCommandInput
  ): Promise<AdminMarketAgencyMutationResponse>;
  updateMarketAgency?(
    input: UpdateMarketAgencyCommandInput
  ): Promise<AdminMarketAgencyMutationResponse>;
  deleteMarketAgency?(
    input: DeleteMarketAgencyCommandInput
  ): Promise<AdminMarketDeleteResponse>;
  createMarketCategory?(
    input: CreateMarketCategoryCommandInput
  ): Promise<AdminMarketCategoryMutationResponse>;
  updateMarketCategory?(
    input: UpdateMarketCategoryCommandInput
  ): Promise<AdminMarketCategoryMutationResponse>;
  deleteMarketCategory?(
    input: DeleteMarketCategoryCommandInput
  ): Promise<AdminMarketDeleteResponse>;
  checkMarketOllamaStatus?(baseUrl?: string): Promise<OllamaStatus>;
  getMarketGeminiKeysStatus?(): Promise<GeminiKeyPoolStatus>;
  saveMarketGeminiKeys?(rawKeys: string): Promise<GeminiKeyPoolStatus>;
  pickMarketCsvFiles?(): Promise<string[]>;
  processMarketCsvBatch?(
    input: ProcessMarketBatchCommandInput
  ): Promise<MarketBatchPreview>;
  publishPreparedMarketBatch?(
    input: PublishPreparedBatchCommandInput
  ): Promise<AdminMarketPublishResponse>;
}

export const tauriAdminClient: AdminBackendClient = {
  getSessionStatus: () => invoke<SessionStatus>("get_session_status"),
  setEnvironment: (environment) =>
    invoke<SessionStatus>("set_environment", { environment }),
  setIdleTimeout: (timeoutSecs) =>
    invoke<SessionStatus>("set_idle_timeout", { timeoutSecs }),
  unlockWithKey: (apiKey, rememberInKeyring) =>
    invoke<SessionStatus>("unlock_with_key", { apiKey, rememberInKeyring }),
  unlockFromKeyring: () => invoke<SessionStatus>("unlock_from_keyring"),
  lockSession: () => invoke<SessionStatus>("lock_session"),
  forgetStoredCredential: () =>
    invoke<SessionStatus>("forget_stored_credential"),
  touchActivity: () => invoke<SessionStatus>("touch_activity"),
  fetchAdminMe: () => invoke<AdminMeResponse>("fetch_admin_me"),
  fetchDashboardStats: () => invoke<AdminStatsResponse>("fetch_dashboard_stats"),
  fetchLicenses: (params) =>
    invoke<AdminLicensesResponse>("fetch_licenses", { params: params ?? {} }),
  fetchLicenseDetails: (licenseId) =>
    invoke<AdminLicenseDetailResponse>("fetch_license_details", { licenseId }),
  fetchEvents: (params) =>
    invoke<AdminEventsResponse>("fetch_events", { params: params ?? {} }),
  issueLicense: (input) =>
    invoke<IssueLicenseResult>("issue_license", { input }),
  copyOneTimeKeyToClipboard: (licenseId) =>
    invoke<number>("copy_one_time_key_to_clipboard", { licenseId }),
  exportOneTimeKeyVault: (licenseId, targetPath, passphrase) =>
    invoke<string>("export_one_time_key_vault", {
      licenseId,
      targetPath,
      passphrase,
    }),
  dismissOneTimeKey: () => invoke<void>("dismiss_one_time_key"),
  revokeLicense: (input) =>
    invoke<LifecycleMutationResult>("revoke_license", { input }),
  forceDeactivateDevice: (input) =>
    invoke<LifecycleMutationResult>("force_deactivate_device", { input }),
  updateLicense: (input) =>
    invoke<LifecycleMutationResult>("update_license", { input }),
  suspendLicense: (input) =>
    invoke<LifecycleMutationResult>("suspend_license", { input }),
  reinstateLicense: (input) =>
    invoke<LifecycleMutationResult>("reinstate_license", { input }),
  renewSubscription: (input) =>
    invoke<LifecycleMutationResult>("renew_subscription", { input }),
  fetchStudioTools: () => invoke<AdminStudioToolsResponse>("fetch_studio_tools"),
  createStudioTool: (input) =>
    invoke<AdminStudioToolMutationResponse>("create_studio_tool", { input }),
  updateStudioTool: (input) =>
    invoke<AdminStudioToolMutationResponse>("update_studio_tool", { input }),
  deleteStudioTool: (input) =>
    invoke<AdminStudioToolDeleteResponse>("delete_studio_tool", { input }),
  fetchMarketCatalog: () =>
    invoke<AdminMarketCatalogResponse>("fetch_market_catalog"),
  createMarketAgency: (input) =>
    invoke<AdminMarketAgencyMutationResponse>("create_market_agency", { input }),
  updateMarketAgency: (input) =>
    invoke<AdminMarketAgencyMutationResponse>("update_market_agency", { input }),
  deleteMarketAgency: (input) =>
    invoke<AdminMarketDeleteResponse>("delete_market_agency", { input }),
  createMarketCategory: (input) =>
    invoke<AdminMarketCategoryMutationResponse>("create_market_category", {
      input,
    }),
  updateMarketCategory: (input) =>
    invoke<AdminMarketCategoryMutationResponse>("update_market_category", {
      input,
    }),
  deleteMarketCategory: (input) =>
    invoke<AdminMarketDeleteResponse>("delete_market_category", { input }),
  checkMarketOllamaStatus: (baseUrl) =>
    invoke<OllamaStatus>("check_market_ollama_status", { baseUrl }),
  getMarketGeminiKeysStatus: () =>
    invoke<GeminiKeyPoolStatus>("get_market_gemini_keys_status"),
  saveMarketGeminiKeys: (rawKeys) =>
    invoke<GeminiKeyPoolStatus>("save_market_gemini_keys", { rawKeys }),
  pickMarketCsvFiles: () => invoke<string[]>("pick_market_csv_files"),
  processMarketCsvBatch: (input) =>
    invoke<MarketBatchPreview>("process_market_csv_batch", { input }),
  publishPreparedMarketBatch: (input) =>
    invoke<AdminMarketPublishResponse>("publish_prepared_market_batch", {
      input,
    }),
};

export function normalizeError(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return "An unexpected error occurred while communicating with the Rust backend.";
}
