// =============================================================================
// StockStudio Pro — Persistent Metadata Store & Live Event Listener
//
// Keeps live batch progress, queue, jobs, logs, thumbnails, and external tool
// download progress synchronized across view switches.
// =============================================================================

import { useSyncExternalStore } from "react"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"

export type MetadataSubView = "workspace" | "results" | "logs" | "settings"

export interface ProviderPreset {
  id: string
  name: string
  base_url: string
  requires_api_key: boolean
  supports_custom_url: boolean
  is_custom: boolean
}

export interface MetadataSettings {
  input_dir: string
  output_dir: string
  provider: string
  custom_base_url: string
  model: string
  priority: "Detailed" | "Balanced" | "Less" | "Custom" | string
  custom_title_min: number
  custom_title_max: number
  custom_desc_min: number
  custom_desc_max: number
  keyword_count: number
  custom_instruction: string
  inject_keywords: string
  language: string
  auto_category: boolean
  auto_detect_mature_nudity: boolean
  use_filename_context: boolean
  workers: number
  delay_seconds: number
  copy_to_output: boolean
  auto_foldering: boolean
  auto_retry: boolean
  rename_by_title: boolean
  embed_exif: boolean
  embed_png_xmp: boolean
  move_processed_originals: boolean
  editorial_default: boolean
  editorial_location: string
  editorial_date: string
  default_country_123rf: string
  default_vecteezy_license: string
  default_miricanvas_tier: string
  auto_export_csv: boolean
  export_platforms: string[]
  vision_max_edge: number
  vision_jpeg_quality: number
}

export interface PlatformMeta {
  adobe_stock_category: string
  adobe_releases: string
  shutterstock_category: string
  shutterstock_editorial: string
  shutterstock_editorial_location: string
  shutterstock_editorial_date: string
  shutterstock_mature: string
  shutterstock_illustration: string
  country_123rf: string
  vecteezy_license: string
  depositphotos_nudity: string
  depositphotos_editorial: string
  miricanvas_tier: string
  miricanvas_content_type: string
}

export interface MetadataItem {
  id: string
  filename: string
  output_filename: string
  source_path: string
  output_path: string
  extension: string
  media_type: "image" | "vector" | "video" | string
  file_size: number
  status: "queued" | "running" | "completed" | "failed" | "skipped" | "cancelled" | string
  pipeline_step: string
  exif_status: "pending" | "embedded" | "exif_failed" | "skipped" | string
  title: string
  description: string
  keywords: string[]
  platform_meta: PlatformMeta
  error?: string | null
}

export interface MetadataJob {
  id: string
  name: string
  created_at: string
  finished_at?: string | null
  status: "idle" | "running" | "completed" | "cancelled" | "failed" | string
  provider: string
  model: string
  output_dir: string
  total_count: number
  completed_count: number
  failed_count: number
  skipped_count: number
  items: MetadataItem[]
}

export interface MetadataLogEntry {
  id: string
  job_id: string
  timestamp: string
  level: "info" | "success" | "warning" | "error" | string
  message: string
}

export interface ExternalToolInfo {
  id: string
  name: string
  purpose: string
  installed: boolean
  path?: string | null
  source: string
  version: string
  target_version: string
}

export interface DepProgressPayload {
  tool_id: string
  status: string
  percent: number
  detail: string
  error?: string | null
}

export interface KeyVerifyItemResult {
  index: number
  masked_key: string
  ok: boolean
  status: string
  message: string
}

export interface ModelOption {
  id: string
  label: string
  is_vision: boolean
}

export interface PlatformCsvResult {
  platform_id: string
  label: string
  filename: string
  output_path: string
  row_count: number
  written: boolean
  error?: string | null
}

export interface CsvExportSummary {
  output_dir: string
  platforms: PlatformCsvResult[]
  total_files_written: number
  errors: string[]
}

export interface MetadataBootstrapPayload {
  settings: MetadataSettings
  presets: ProviderPreset[]
  api_keys_by_provider: Record<string, string>
  queue: MetadataItem[]
  jobs: MetadataJob[]
  logs: MetadataLogEntry[]
  active_job_id: string | null
  is_running: boolean
  dependencies: ExternalToolInfo[]
  logs_dir: string
}

interface MetadataEventPayload {
  kind: "item_update" | "job_update" | "log" | "job_done"
  job_id: string
  item?: MetadataItem | null
  job?: MetadataJob | null
  log?: MetadataLogEntry | null
}

export const ADOBE_STOCK_CATEGORIES: readonly { id: string; label: string }[] = [
  { id: "1", label: "1 — Animals" },
  { id: "2", label: "2 — Buildings and Architecture" },
  { id: "3", label: "3 — Business" },
  { id: "4", label: "4 — Drinks" },
  { id: "5", label: "5 — The Environment" },
  { id: "6", label: "6 — States of Mind" },
  { id: "7", label: "7 — Food" },
  { id: "8", label: "8 — Graphic Resources" },
  { id: "9", label: "9 — Hobbies and Leisure" },
  { id: "10", label: "10 — Industry" },
  { id: "11", label: "11 — Landscapes" },
  { id: "12", label: "12 — Lifestyle" },
  { id: "13", label: "13 — People" },
  { id: "14", label: "14 — Plants and Flowers" },
  { id: "15", label: "15 — Culture and Religion" },
  { id: "16", label: "16 — Science" },
  { id: "17", label: "17 — Social Issues" },
  { id: "18", label: "18 — Sports" },
  { id: "19", label: "19 — Technology" },
  { id: "20", label: "20 — Transport" },
  { id: "21", label: "21 — Travel" },
]

export const SHUTTERSTOCK_IMAGE_CATEGORIES: readonly string[] = [
  "Abstract",
  "Animals/Wildlife",
  "Arts",
  "Backgrounds/Textures",
  "Beauty/Fashion",
  "Buildings/Landmarks",
  "Business/Finance",
  "Celebrities",
  "Education",
  "Food and drink",
  "Healthcare/Medical",
  "Holidays",
  "Industrial",
  "Interiors",
  "Miscellaneous",
  "Nature",
  "Objects",
  "Parks/Outdoor",
  "People",
  "Religion",
  "Science",
  "Signs/Symbols",
  "Sports/Recreation",
  "Technology",
  "Transportation",
  "Vintage",
]

export const SHUTTERSTOCK_VIDEO_CATEGORIES: readonly string[] = [
  "Animals/Wildlife",
  "Arts",
  "Backgrounds/Textures",
  "Buildings/Landmarks",
  "Business/Finance",
  "Education",
  "Food and drink",
  "Healthcare/Medical",
  "Holidays",
  "Industrial",
  "Nature",
  "Objects",
  "People",
  "Religion",
  "Science",
  "Signs/Symbols",
  "Sports/Recreation",
  "Technology",
  "Transportation",
]

export const MIRICANVAS_CONTENT_TYPES: readonly string[] = [
  "Photo",
  "Photo (cut-out)",
  "SVG element",
  "PNG element",
  "Background",
  "Video",
  "None",
]

export const VECTEEZY_LICENSES: readonly string[] = ["pro", "free", "editorial"]

export const COMMON_123RF_COUNTRIES: readonly { code: string; name: string }[] = [
  { code: "ID", name: "ID — Indonesia" },
  { code: "US", name: "US — United States" },
  { code: "GB", name: "GB — United Kingdom" },
  { code: "AU", name: "AU — Australia" },
  { code: "CA", name: "CA — Canada" },
  { code: "DE", name: "DE — Germany" },
  { code: "FR", name: "FR — France" },
  { code: "JP", name: "JP — Japan" },
  { code: "SG", name: "SG — Singapore" },
  { code: "MY", name: "MY — Malaysia" },
  { code: "IN", name: "IN — India" },
  { code: "BR", name: "BR — Brazil" },
]

export interface ExportPlatformMeta {
  id: string
  label: string
  filename: string
  compat: string
  extensions: readonly string[]
}

export const EXPORT_PLATFORMS: readonly ExportPlatformMeta[] = [
  {
    id: "adobe_stock",
    label: "Adobe Stock",
    filename: "adobe_stock_export.csv",
    compat: "AI, EPS, SVG, JPG, PNG, MP4, MOV",
    extensions: ["ai", "eps", "svg", "jpg", "jpeg", "png", "mov", "mp4", "mpg", "mpeg"],
  },
  {
    id: "shutterstock",
    label: "Shutterstock",
    filename: "shutterstock_export.csv",
    compat: "EPS, JPG, TIFF, MP4, MOV",
    extensions: ["eps", "jpg", "jpeg", "tiff", "tif", "mov", "mp4"],
  },
  {
    id: "123rf",
    label: "123RF",
    filename: "123rf_export.csv",
    compat: "EPS, JPG, MP4, MOV, AVI, WMV",
    extensions: ["eps", "jpg", "jpeg", "mov", "mp4", "wmv", "avi", "m2ts"],
  },
  {
    id: "vecteezy",
    label: "Vecteezy",
    filename: "vecteezy_export.csv",
    compat: "EPS, JPG, PNG, PSD, MP4, MOV",
    extensions: ["eps", "jpg", "jpeg", "png", "psd", "mov", "mp4"],
  },
  {
    id: "depositphotos",
    label: "Depositphotos",
    filename: "depositphotos_export.csv",
    compat: "EPS, AI, JPG, PNG, MP4, MOV, AVI",
    extensions: [
      "eps",
      "ai",
      "jpg",
      "jpeg",
      "png",
      "mov",
      "mp4",
      "mpg",
      "mpeg",
      "avi",
      "wmv",
      "asf",
      "dv",
      "flv",
    ],
  },
  {
    id: "miricanvas",
    label: "Miri Canvas",
    filename: "miri_canvas_export.csv",
    compat: "SVG, JPG, PNG, MP4, GIF",
    extensions: ["svg", "jpg", "jpeg", "png", "mp4", "gif"],
  },
]

export function isExtensionSupportedForPlatform(platformId: string, ext: string): boolean {
  const clean = ext.replace(/^\./, "").toLowerCase()
  const entry = EXPORT_PLATFORMS.find((p) => p.id === platformId)
  return entry ? entry.extensions.includes(clean) : false
}

export function formatShutterstockEditorialPreview(
  description: string,
  editorial: string,
  location: string,
  isoDate: string
): string {
  const base = (description || "").trim()
  if (editorial.toLowerCase() !== "yes") return base
  const loc = (location || "").trim()
  if (!loc || !isoDate) return base
  const parts = isoDate.split("-")
  if (parts.length !== 3) return base
  const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ]
  const m = Number(parts[1])
  const d = Number(parts[2])
  const y = Number(parts[0])
  if (!Number.isFinite(m) || m < 1 || m > 12 || !Number.isFinite(d) || !Number.isFinite(y)) {
    return base
  }
  const prefix = `${loc} - ${months[m - 1]} ${d} ${y}: `
  if (base.toLowerCase().startsWith(prefix.toLowerCase())) return base
  return `${prefix}${base}`.slice(0, 200)
}

export function formatByteSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B"
  const units = ["B", "KB", "MB", "GB"]
  let val = bytes
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx++
  }
  return `${val < 10 && idx > 0 ? val.toFixed(1) : Math.round(val)} ${units[idx]}`
}

export interface MetadataClientState {
  bootstrapped: boolean
  loading: boolean
  settings: MetadataSettings
  presets: ProviderPreset[]
  apiKeysByProvider: Record<string, string>
  queue: MetadataItem[]
  jobs: MetadataJob[]
  logs: MetadataLogEntry[]
  activeJobId: string | null
  selectedResultsJobId: string | null
  isRunning: boolean
  dependencies: ExternalToolInfo[]
  depProgress: Record<string, DepProgressPayload>
  logsDir: string
  thumbnails: Record<string, string>
  lastCompletionJobId: string | null
}

const DEFAULT_SETTINGS: MetadataSettings = {
  input_dir: "",
  output_dir: "",
  provider: "Gemini",
  custom_base_url: "",
  model: "",
  priority: "Detailed",
  custom_title_min: 6,
  custom_title_max: 180,
  custom_desc_min: 6,
  custom_desc_max: 180,
  keyword_count: 49,
  custom_instruction: "",
  inject_keywords: "",
  language: "en",
  auto_category: true,
  auto_detect_mature_nudity: false,
  use_filename_context: true,
  workers: 3,
  delay_seconds: 0,
  copy_to_output: true,
  auto_foldering: false,
  auto_retry: true,
  rename_by_title: false,
  embed_exif: false,
  embed_png_xmp: false,
  move_processed_originals: false,
  editorial_default: false,
  editorial_location: "",
  editorial_date: "",
  default_country_123rf: "ID",
  default_vecteezy_license: "pro",
  default_miricanvas_tier: "Premium",
  auto_export_csv: true,
  export_platforms: [
    "adobe_stock",
    "shutterstock",
    "123rf",
    "vecteezy",
    "depositphotos",
    "miricanvas",
  ],
  vision_max_edge: 1024,
  vision_jpeg_quality: 82,
}

let state: MetadataClientState = {
  bootstrapped: false,
  loading: false,
  settings: { ...DEFAULT_SETTINGS },
  presets: [],
  apiKeysByProvider: {},
  queue: [],
  jobs: [],
  logs: [],
  activeJobId: null,
  selectedResultsJobId: null,
  isRunning: false,
  dependencies: [],
  depProgress: {},
  logsDir: "",
  thumbnails: {},
  lastCompletionJobId: null,
}

const listeners = new Set<() => void>()
const inflightThumbs = new Set<string>()
let eventsInitialized = false

function emitChange() {
  listeners.forEach((fn) => fn())
}

function setState(updater: (prev: MetadataClientState) => MetadataClientState) {
  state = updater(state)
  emitChange()
}

export function subscribeMetadataStore(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getMetadataSnapshot(): MetadataClientState {
  return state
}

export function useMetadataStore(): MetadataClientState {
  return useSyncExternalStore(subscribeMetadataStore, getMetadataSnapshot, getMetadataSnapshot)
}

export function initMetadataEventListeners() {
  if (eventsInitialized) return
  eventsInitialized = true

  void listen<MetadataEventPayload>("stockstudio-metadata-event", (event) => {
    const payload = event.payload
    if (!payload) return

    if (payload.kind === "log" && payload.log) {
      const logEntry = payload.log
      setState((prev) => ({
        ...prev,
        logs: [...prev.logs.slice(-1999), logEntry],
      }))
      return
    }

    if (payload.kind === "item_update" && payload.job) {
      const updatedJob = payload.job
      setState((prev) => {
        const exists = prev.jobs.some((j) => j.id === updatedJob.id)
        const nextJobs = exists
          ? prev.jobs.map((j) => (j.id === updatedJob.id ? updatedJob : j))
          : [updatedJob, ...prev.jobs]
        return {
          ...prev,
          jobs: nextJobs,
          activeJobId: updatedJob.id,
          selectedResultsJobId: prev.selectedResultsJobId || updatedJob.id,
        }
      })
      return
    }

    if (payload.kind === "job_done") {
      const doneJob = payload.job
      setState((prev) => {
        const nextJobs = doneJob
          ? prev.jobs.map((j) => (j.id === doneJob.id ? doneJob : j))
          : prev.jobs
        return {
          ...prev,
          jobs: nextJobs,
          isRunning: false,
          selectedResultsJobId: doneJob?.id || prev.selectedResultsJobId,
          lastCompletionJobId: doneJob && doneJob.status === "completed" ? doneJob.id : prev.lastCompletionJobId,
        }
      })
    }
  })

  void listen<DepProgressPayload>("stockstudio-metadata-dep-progress", (event) => {
    const p = event.payload
    if (!p) return
    setState((prev) => ({
      ...prev,
      depProgress: {
        ...prev.depProgress,
        [p.tool_id]: p,
      },
    }))
  })
}

export async function bootstrapMetadataStore(force = false): Promise<MetadataClientState> {
  initMetadataEventListeners()
  if (state.bootstrapped && !force) return state
  setState((prev) => ({ ...prev, loading: true }))
  try {
    const data = await invoke<MetadataBootstrapPayload>("metadata_bootstrap")
    setState((prev) => ({
      ...prev,
      bootstrapped: true,
      loading: false,
      settings: data.settings,
      presets: data.presets,
      apiKeysByProvider: data.api_keys_by_provider,
      queue: data.queue,
      jobs: data.jobs,
      logs: data.logs,
      activeJobId: data.active_job_id,
      selectedResultsJobId:
        prev.selectedResultsJobId && data.jobs.some((j) => j.id === prev.selectedResultsJobId)
          ? prev.selectedResultsJobId
          : data.active_job_id || data.jobs[0]?.id || null,
      isRunning: data.is_running,
      dependencies: data.dependencies,
      logsDir: data.logs_dir,
    }))
  } catch (err) {
    console.error("metadata_bootstrap failed:", err)
    setState((prev) => ({ ...prev, loading: false }))
  }
  return state
}

export function patchMetadataClientState(
  updater: (prev: MetadataClientState) => MetadataClientState
) {
  setState(updater)
}

export async function ensureMetadataThumbnail(sourcePath: string): Promise<void> {
  if (!sourcePath || state.thumbnails[sourcePath] || inflightThumbs.has(sourcePath)) return
  inflightThumbs.add(sourcePath)
  try {
    const dataUrl = await invoke<string>("metadata_get_thumbnail", { sourcePath })
    if (dataUrl) {
      setState((prev) => ({
        ...prev,
        thumbnails: {
          ...prev.thumbnails,
          [sourcePath]: dataUrl,
        },
      }))
    }
  } catch {
    // Fallback icon rendered automatically when no thumbnail is available
  } finally {
    inflightThumbs.delete(sourcePath)
  }
}
