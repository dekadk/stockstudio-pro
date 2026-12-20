// =============================================================================
// StockStudio Pro — Metadata Studio Panel
//
// 4-tab native microstock metadata engine:
//   - Workspace : Split Queue/Grid + SVG laser perimeter loading glow + 360px HUD
//   - Results   : Gallery (Grid/List) + CSV Preview (6 platforms) + Modals
//   - Logs      : Live timestamped stream with level filtering
//   - Settings  : Vision Prep + 1-Click On-Demand CLI Dependencies + Maintenance
//
// Zero external Python/FastAPI dependencies. Cleanly branded for StockStudio Pro.
// =============================================================================

import { useEffect, useMemo, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import {
  ADOBE_STOCK_CATEGORIES,
  bootstrapMetadataStore,
  COMMON_123RF_COUNTRIES,
  ensureMetadataThumbnail,
  EXPORT_PLATFORMS,
  formatByteSize,
  formatShutterstockEditorialPreview,
  isExtensionSupportedForPlatform,
  MIRICANVAS_CONTENT_TYPES,
  patchMetadataClientState,
  SHUTTERSTOCK_IMAGE_CATEGORIES,
  SHUTTERSTOCK_VIDEO_CATEGORIES,
  useMetadataStore,
  VECTEEZY_LICENSES,
  type CsvExportSummary,
  type ExternalToolInfo,
  type KeyVerifyItemResult,
  type MetadataItem,
  type MetadataJob,
  type MetadataSettings,
  type MetadataSubView,
  type ModelOption,
  type PlatformMeta,
} from "../services/metadata-store"

interface MetadataPanelProps {
  activeTab: MetadataSubView
  onChangeTab: (tab: MetadataSubView) => void
}

interface ToastMessage {
  id: string
  text: string
  tone: "info" | "success" | "warning" | "error"
}

function StatusBadge({ status, label }: { status: string; label?: string }) {
  const s = (status || "").toLowerCase()
  let tone = ""
  let fallback = status || "Queued"
  if (s === "running" || s === "preparing" || s === "generating" || s === "embedding") {
    tone = "md-status-badge--running"
    fallback = "Running"
  } else if (s === "completed" || s === "embedded" || s === "installed") {
    tone = "md-status-badge--green"
    fallback = s === "embedded" ? "Embedded" : s === "installed" ? "Installed" : "Completed"
  } else if (s === "failed" || s === "exif_failed" || s === "error") {
    tone = "md-status-badge--red"
    fallback = s === "exif_failed" ? "EXIF Failed" : "Failed"
  } else if (s === "skipped" || s === "cancelled" || s === "missing") {
    tone = "md-status-badge--amber"
    fallback = s.charAt(0).toUpperCase() + s.slice(1)
  }
  return <span className={`md-status-badge ${tone}`}>{label || fallback}</span>
}

function RowBorderGlow() {
  return (
    <span className="md-row-border-glow" aria-hidden="true">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        <rect
          className="md-glow-blur"
          x="0.5"
          y="0.5"
          width="99"
          height="99"
          rx="4"
          ry="4"
          pathLength={100}
          vectorEffect="non-scaling-stroke"
        />
        <rect
          className="md-glow-sharp"
          x="0.5"
          y="0.5"
          width="99"
          height="99"
          rx="4"
          ry="4"
          pathLength={100}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </span>
  )
}

function MediaPlaceholderIcon({ mediaType }: { mediaType: string }) {
  if (mediaType === "video") {
    return (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="4" width="20" height="16" rx="2" />
        <path d="m10 9 5 3-5 3V9Z" />
      </svg>
    )
  }
  if (mediaType === "vector") {
    return (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 19l7-7 3 3-7 7-3-3z" />
        <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
      </svg>
    )
  }
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="m21 15-5-5L5 21" />
    </svg>
  )
}

function AssetThumb({
  sourcePath,
  mediaType,
  thumbnails,
}: {
  sourcePath: string
  mediaType: string
  thumbnails: Record<string, string>
}) {
  const src = thumbnails[sourcePath]
  useEffect(() => {
    if (!src && sourcePath) {
      void ensureMetadataThumbnail(sourcePath)
    }
  }, [src, sourcePath])

  if (src) {
    return <img src={src} alt="" loading="lazy" />
  }
  return <MediaPlaceholderIcon mediaType={mediaType} />
}

interface FitLayout {
  pageSize: number
  cols: number
  rows: number
}

/**
 * Auto-fit pagination: measures the real stage viewport and returns exactly how many
 * list rows (or grid cards) fit WITHOUT scrolling, so no manual "per page" is needed.
 * Rows/cards are then stretched to fill the stage proportionally.
 */
function useFitLayout(
  el: HTMLElement | null,
  mode: "list" | "grid",
  gridBodyPx: number
): FitLayout {
  const [layout, setLayout] = useState<FitLayout>({ pageSize: 12, cols: 1, rows: 12 })

  useEffect(() => {
    if (!el) return
    const LIST_ROW_MIN = 54
    const LIST_GAP = 8
    const GRID_GAP = 11
    const GRID_MIN_COL = 210

    const compute = () => {
      const cs = window.getComputedStyle(el)
      const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
      const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)
      const availW = el.clientWidth - padX
      const availH = el.clientHeight - padY
      if (availW <= 0 || availH <= 0) return

      let next: FitLayout
      if (mode === "list") {
        const rows = Math.max(1, Math.floor((availH + LIST_GAP) / (LIST_ROW_MIN + LIST_GAP)))
        next = { pageSize: rows, cols: 1, rows }
      } else {
        const cols = Math.max(1, Math.floor((availW + GRID_GAP) / (GRID_MIN_COL + GRID_GAP)))
        const cardW = (availW - (cols - 1) * GRID_GAP) / cols
        const cardMinH = Math.max(120, (cardW * 10) / 16) * 0.78 + gridBodyPx
        const rows = Math.max(1, Math.floor((availH + GRID_GAP) / (cardMinH + GRID_GAP)))
        next = { pageSize: rows * cols, cols, rows }
      }
      setLayout((prev) =>
        prev.pageSize === next.pageSize && prev.cols === next.cols && prev.rows === next.rows
          ? prev
          : next
      )
    }

    compute()
    const ro = new ResizeObserver(() => compute())
    ro.observe(el)
    return () => ro.disconnect()
  }, [el, mode, gridBodyPx])

  return layout
}

export default function MetadataPanel({ activeTab, onChangeTab }: MetadataPanelProps) {
  const store = useMetadataStore()

  // Local transient UI states
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  const [autosaveStatus, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle")
  const [wsViewMode, setWsViewMode] = useState<"list" | "grid">("list")
  const [wsSearch, setWsSearch] = useState("")
  const [wsStatusFilter, setWsStatusFilter] = useState("")
  const [wsSelectedIds, setWsSelectedIds] = useState<Set<string>>(() => new Set())
  const [wsPage, setWsPage] = useState(1)
  const [wsStageEl, setWsStageEl] = useState<HTMLDivElement | null>(null)
  const wsFit = useFitLayout(wsStageEl, wsViewMode, 66)
  const wsPageSize = wsFit.pageSize

  // HUD Accordion sections (5 canonical sections)
  const [openSections, setOpenSections] = useState({
    output: true,
    ai: true,
    prompt: false,
    pipeline: false,
    csv: false,
  })

  // AI Engine controls
  const [showKeys, setShowKeys] = useState(false)
  const [verifyingKeys, setVerifyingKeys] = useState(false)
  const [verifyResults, setVerifyResults] = useState<KeyVerifyItemResult[]>([])
  const [models, setModels] = useState<ModelOption[]>([])
  const [showAllModels, setShowAllModels] = useState(false)
  const [fetchingModels, setFetchingModels] = useState(false)

  // Results state
  const [resMode, setResMode] = useState<"gallery" | "csv">("gallery")
  const [resGalleryView, setResGalleryView] = useState<"grid" | "list">("grid")
  const [resSearch, setResSearch] = useState("")
  const [resStatusFilter, setResStatusFilter] = useState("")
  const [resMediaFilter, setResMediaFilter] = useState("")
  const [resSelectedIds, setResSelectedIds] = useState<Set<string>>(() => new Set())
  const [resPage, setResPage] = useState(1)
  const [resStageEl, setResStageEl] = useState<HTMLDivElement | null>(null)
  const resFit = useFitLayout(resStageEl, resGalleryView, 82)
  const resPageSize = resFit.pageSize

  // Keep the first visible item in view when the auto-fit page size changes (resize / view toggle)
  const wsPrevSizeRef = useRef(wsPageSize)
  useEffect(() => {
    const prev = wsPrevSizeRef.current
    if (prev !== wsPageSize) {
      setWsPage((p) => Math.floor(((p - 1) * prev) / wsPageSize) + 1)
      wsPrevSizeRef.current = wsPageSize
    }
  }, [wsPageSize])
  const resPrevSizeRef = useRef(resPageSize)
  useEffect(() => {
    const prev = resPrevSizeRef.current
    if (prev !== resPageSize) {
      setResPage((p) => Math.floor(((p - 1) * prev) / resPageSize) + 1)
      resPrevSizeRef.current = resPageSize
    }
  }, [resPageSize])
  const [activeCsvPlatform, setActiveCsvPlatform] = useState("adobe_stock")
  const [exportingCsv, setExportingCsv] = useState(false)

  // Modals
  const [editingItem, setEditingItem] = useState<MetadataItem | null>(null)
  const [bulkModalOpen, setBulkModalOpen] = useState(false)
  const [confirmAction, setConfirmAction] = useState<null | {
    title: string
    message: string
    danger?: boolean
    confirmLabel: string
    onConfirm: () => Promise<void>
  }>(null)

  // Logs filter
  const [logLevelFilter, setLogLevelFilter] = useState("")
  const [logSearch, setLogSearch] = useState("")
  const [logJobFilter, setLogJobFilter] = useState("")

  // Settings dep download state
  const [installingToolId, setInstallingToolId] = useState<string | null>(null)
  const [refreshingDeps, setRefreshingDeps] = useState(false)

  const saveTimerRef = useRef<number | null>(null)
  const autosaveHideRef = useRef<number | null>(null)

  const pushToast = (text: string, tone: ToastMessage["tone"] = "info") => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    setToasts((prev) => [...prev.slice(-3), { id, text, tone }])
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 3600)
  }

  useEffect(() => {
    void bootstrapMetadataStore()
  }, [])

  const settings = store.settings
  const activeProviderKeysRaw = store.apiKeysByProvider[settings.provider] || ""
  const activeKeyCount = useMemo(
    () =>
      activeProviderKeysRaw
        .split(/[\r\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean).length,
    [activeProviderKeysRaw]
  )

  const updateSettings = (patch: Partial<MetadataSettings>) => {
    const next: MetadataSettings = { ...store.settings, ...patch }
    patchMetadataClientState((prev) => ({ ...prev, settings: next }))
    setAutosaveStatus("saving")
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(async () => {
      try {
        const saved = await invoke<MetadataSettings>("metadata_save_settings", { settings: next })
        patchMetadataClientState((prev) => ({ ...prev, settings: saved }))
        setAutosaveStatus("saved")
        if (autosaveHideRef.current) window.clearTimeout(autosaveHideRef.current)
        autosaveHideRef.current = window.setTimeout(() => setAutosaveStatus("idle"), 1600)
      } catch (err) {
        setAutosaveStatus("error")
        pushToast(`Failed saving settings: ${String(err)}`, "error")
      }
    }, 320)
  }

  const updateProviderKeys = (providerName: string, rawKeys: string) => {
    patchMetadataClientState((prev) => ({
      ...prev,
      apiKeysByProvider: {
        ...prev.apiKeysByProvider,
        [providerName]: rawKeys,
      },
    }))
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(async () => {
      try {
        await invoke("metadata_save_provider_keys", {
          provider: providerName,
          rawKeys,
        })
      } catch (err) {
        pushToast(`Failed sealing API keys: ${String(err)}`, "error")
      }
    }, 350)
  }

  // Active running job or queue overlay for Workspace
  const activeJob: MetadataJob | null = useMemo(() => {
    if (!store.activeJobId) return null
    return store.jobs.find((j) => j.id === store.activeJobId) || null
  }, [store.jobs, store.activeJobId])

  const workspaceItems: MetadataItem[] = useMemo(() => {
    if (store.isRunning && activeJob) {
      return activeJob.items
    }
    // Overlay activeJob live status onto queue items matching by source_path
    if (activeJob && activeJob.items.length > 0 && store.queue.length > 0) {
      const byPath = new Map<string, MetadataItem>()
      for (const it of activeJob.items) {
        byPath.set(it.source_path.toLowerCase(), it)
      }
      return store.queue.map((q) => byPath.get(q.source_path.toLowerCase()) || q)
    }
    return store.queue
  }, [store.isRunning, activeJob, store.queue])

  const statusClearableCount = useMemo(() => {
    if (!wsStatusFilter) return workspaceItems.length
    return workspaceItems.filter((it) => it.status === wsStatusFilter).length
  }, [workspaceItems, wsStatusFilter])

  const retryableFailedCount = useMemo(
    () =>
      workspaceItems.filter((it) => it.status === "failed" || it.status === "cancelled")
        .length,
    [workspaceItems]
  )

  const filteredWorkspaceItems = useMemo(() => {
    const q = wsSearch.trim().toLowerCase()
    return workspaceItems.filter((it) => {
      if (wsStatusFilter && it.status !== wsStatusFilter) return false
      if (q) {
        return (
          it.filename.toLowerCase().includes(q) ||
          it.source_path.toLowerCase().includes(q) ||
          it.title.toLowerCase().includes(q)
        )
      }
      return true
    })
  }, [workspaceItems, wsSearch, wsStatusFilter])

  const wsTotalPages = Math.max(1, Math.ceil(filteredWorkspaceItems.length / wsPageSize))
  const wsSafePage = Math.min(wsPage, wsTotalPages)
  const wsPageItems = useMemo(() => {
    const start = (wsSafePage - 1) * wsPageSize
    return filteredWorkspaceItems.slice(start, start + wsPageSize)
  }, [filteredWorkspaceItems, wsSafePage, wsPageSize])

  // Results job selection
  const selectedResultsJob: MetadataJob | null = useMemo(() => {
    if (store.jobs.length === 0) return null
    if (store.selectedResultsJobId) {
      const found = store.jobs.find((j) => j.id === store.selectedResultsJobId)
      if (found) return found
    }
    return store.jobs[0] || null
  }, [store.jobs, store.selectedResultsJobId])

  const filteredResultItems = useMemo(() => {
    const items = selectedResultsJob?.items || []
    const q = resSearch.trim().toLowerCase()
    return items.filter((it) => {
      if (resStatusFilter && it.status !== resStatusFilter) return false
      if (resMediaFilter && it.media_type !== resMediaFilter) return false
      if (q) {
        return (
          it.filename.toLowerCase().includes(q) ||
          it.output_filename.toLowerCase().includes(q) ||
          it.title.toLowerCase().includes(q) ||
          it.keywords.some((k) => k.toLowerCase().includes(q))
        )
      }
      return true
    })
  }, [selectedResultsJob, resSearch, resStatusFilter, resMediaFilter])

  const resTotalPages = Math.max(1, Math.ceil(filteredResultItems.length / resPageSize))
  const resSafePage = Math.min(resPage, resTotalPages)
  const resPageItems = useMemo(() => {
    const start = (resSafePage - 1) * resPageSize
    return filteredResultItems.slice(start, start + resPageSize)
  }, [filteredResultItems, resSafePage, resPageSize])

  // Workspace progress calculation
  const jobProgress = useMemo(() => {
    if (!activeJob || activeJob.total_count === 0) {
      return { done: 0, total: workspaceItems.length, percent: 0 }
    }
    const done = activeJob.completed_count + activeJob.failed_count + activeJob.skipped_count
    const percent = Math.min(100, Math.round((done / activeJob.total_count) * 100))
    return { done, total: activeJob.total_count, percent }
  }, [activeJob, workspaceItems.length])

  // Handlers
  const handleAddFiles = async () => {
    try {
      const files = await invoke<string[]>("metadata_pick_files")
      if (!files.length) return
      const nextQueue = await invoke<MetadataItem[]>("metadata_add_files_to_queue", { paths: files })
      const refreshed = await bootstrapMetadataStore(true)
      patchMetadataClientState((prev) => ({ ...prev, queue: nextQueue, settings: refreshed.settings }))
      pushToast(`Added ${files.length} file(s) to queue.`, "success")
    } catch (err) {
      pushToast(String(err), "error")
    }
  }

  const handlePickInputFolder = async () => {
    try {
      const dir = await invoke<string | null>("metadata_pick_folder", {
        title: "Select Input Media Folder",
      })
      if (!dir) return
      const scanned = await invoke<MetadataItem[]>("metadata_scan_input_folder", {
        folderPath: dir,
        replaceQueue: true,
      })
      const refreshed = await bootstrapMetadataStore(true)
      patchMetadataClientState((prev) => ({
        ...prev,
        queue: scanned,
        settings: refreshed.settings,
      }))
      setWsSelectedIds(new Set())
      pushToast(`Loaded ${scanned.length} media file(s) from folder.`, "success")
    } catch (err) {
      pushToast(String(err), "error")
    }
  }

  const handlePickOutputFolder = async () => {
    try {
      const dir = await invoke<string | null>("metadata_pick_folder", {
        title: "Select Output Directory",
      })
      if (!dir) return
      updateSettings({ output_dir: dir })
    } catch (err) {
      pushToast(String(err), "error")
    }
  }

  const handleOpenFolder = async (folder: string) => {
    if (!folder.trim()) {
      pushToast("Select a folder path first.", "warning")
      return
    }
    try {
      await invoke("metadata_open_folder", { path: folder })
    } catch (err) {
      pushToast(String(err), "error")
    }
  }

  const handleRemoveSelectedQueue = async () => {
    const ids = Array.from(wsSelectedIds)
    if (!ids.length) return
    try {
      const nextQueue = await invoke<MetadataItem[]>("metadata_remove_queue_items", { itemIds: ids })
      patchMetadataClientState((prev) => ({ ...prev, queue: nextQueue }))
      setWsSelectedIds(new Set())
      pushToast(`Removed ${ids.length} item(s) from queue.`, "info")
    } catch (err) {
      pushToast(String(err), "error")
    }
  }

  const handleClearByStatus = async () => {
    const targetFilter = wsStatusFilter || null
    const removedEstimate = statusClearableCount
    try {
      const nextQueue = await invoke<MetadataItem[]>("metadata_clear_queue", {
        statusFilter: targetFilter,
      })
      patchMetadataClientState((prev) => ({
        ...prev,
        queue: nextQueue,
        activeJobId: nextQueue.length === 0 ? null : prev.activeJobId,
      }))
      setWsSelectedIds(new Set())
      setWsPage(1)
      if (targetFilter) {
        pushToast(`Cleared ${removedEstimate} "${targetFilter}" item(s).`, "info")
      } else {
        pushToast(`Cleared all ${removedEstimate} item(s) from Workspace.`, "info")
      }
    } catch (err) {
      pushToast(String(err), "error")
    }
  }

  const handleRetryFailed = async () => {
    try {
      await invoke("metadata_save_settings", { settings })
      await invoke("metadata_save_provider_keys", {
        provider: settings.provider,
        rawKeys: activeProviderKeysRaw,
      })
      const job = await invoke<MetadataJob>("metadata_retry_failed")
      patchMetadataClientState((prev) => ({
        ...prev,
        isRunning: true,
        activeJobId: job.id,
        selectedResultsJobId: job.id,
        jobs: prev.jobs.map((j) => (j.id === job.id ? job : j)),
      }))
      pushToast("Retrying failed/cancelled items...", "info")
    } catch (err) {
      pushToast(String(err), "error")
    }
  }

  const handleImportKeysTxt = async () => {
    try {
      const content = await invoke<string | null>("metadata_import_keys_txt")
      if (!content) return
      const merged = activeProviderKeysRaw.trim()
        ? `${activeProviderKeysRaw.trim()}\n${content.trim()}`
        : content.trim()
      updateProviderKeys(settings.provider, merged)
      pushToast("Imported API keys from .txt file.", "success")
    } catch (err) {
      pushToast(String(err), "error")
    }
  }

  const handleVerifyKeys = async () => {
    if (!activeProviderKeysRaw.trim()) {
      pushToast("Paste at least one API key first.", "warning")
      return
    }
    setVerifyingKeys(true)
    setVerifyResults([])
    try {
      const res = await invoke<KeyVerifyItemResult[]>("metadata_verify_keys", {
        provider: settings.provider,
        customBaseUrl: settings.custom_base_url,
        rawKeys: activeProviderKeysRaw,
      })
      setVerifyResults(res)
      const validCount = res.filter((r) => r.ok).length
      pushToast(
        `${validCount} / ${res.length} API key(s) verified active.`,
        validCount > 0 ? "success" : "warning"
      )
    } catch (err) {
      pushToast(String(err), "error")
    } finally {
      setVerifyingKeys(false)
    }
  }

  const handleFetchModels = async () => {
    setFetchingModels(true)
    try {
      const list = await invoke<ModelOption[]>("metadata_fetch_models", {
        provider: settings.provider,
        customBaseUrl: settings.custom_base_url,
        rawKeys: activeProviderKeysRaw,
      })
      setModels(list)
      if (list.length > 0 && !list.some((m) => m.id === settings.model)) {
        const preferred =
          list.find((m) => m.id.includes("gemini-2.5-flash")) ||
          list.find((m) => m.id.includes("gpt-4o-mini")) ||
          list.find((m) => m.is_vision) ||
          list[0]
        if (preferred) {
          updateSettings({ model: preferred.id })
        }
      }
      pushToast(`Loaded ${list.length} model(s) from ${settings.provider}.`, "success")
    } catch (err) {
      pushToast(String(err), "error")
    } finally {
      setFetchingModels(false)
    }
  }

  const handleStartJob = async () => {
    try {
      // Flush pending settings & keys immediately before launching
      await invoke("metadata_save_settings", { settings })
      await invoke("metadata_save_provider_keys", {
        provider: settings.provider,
        rawKeys: activeProviderKeysRaw,
      })
      const selectedList = wsSelectedIds.size > 0 ? Array.from(wsSelectedIds) : null
      const job = await invoke<MetadataJob>("metadata_start_job", {
        itemIds: selectedList,
      })
      patchMetadataClientState((prev) => ({
        ...prev,
        isRunning: true,
        activeJobId: job.id,
        selectedResultsJobId: job.id,
        jobs: [job, ...prev.jobs.filter((j) => j.id !== job.id)],
        lastCompletionJobId: null,
      }))
      pushToast(`Started batch (${job.total_count} asset${job.total_count === 1 ? "" : "s"}).`, "info")
    } catch (err) {
      pushToast(String(err), "error")
    }
  }

  const handleStopJob = async () => {
    try {
      await invoke("metadata_stop_job")
      pushToast("Stopping after current asset finishes...", "warning")
    } catch (err) {
      pushToast(String(err), "error")
    }
  }

  const handleExportCsvs = async (platforms?: string[]) => {
    if (!selectedResultsJob) return
    const targetPlatforms = platforms && platforms.length > 0 ? platforms : settings.export_platforms
    if (!targetPlatforms.length) {
      pushToast("Select at least one export platform.", "warning")
      return
    }
    setExportingCsv(true)
    try {
      const summary = await invoke<CsvExportSummary>("metadata_export_csvs", {
        jobId: selectedResultsJob.id,
        platforms: targetPlatforms,
        outputDirOverride: null,
      })
      if (summary.errors.length > 0) {
        pushToast(summary.errors[0], "warning")
      } else {
        pushToast(
          `Exported ${summary.total_files_written} CSV file(s) to ${summary.output_dir}`,
          "success"
        )
      }
    } catch (err) {
      pushToast(String(err), "error")
    } finally {
      setExportingCsv(false)
    }
  }

  const handleDeleteResultItems = async (ids: string[]) => {
    if (!selectedResultsJob || !ids.length) return
    try {
      const updatedJob = await invoke<MetadataJob>("metadata_delete_job_items", {
        jobId: selectedResultsJob.id,
        itemIds: ids,
      })
      patchMetadataClientState((prev) => ({
        ...prev,
        jobs: prev.jobs.map((j) => (j.id === updatedJob.id ? updatedJob : j)),
      }))
      setResSelectedIds(new Set())
      pushToast(`Deleted ${ids.length} item(s).`, "info")
    } catch (err) {
      pushToast(String(err), "error")
    }
  }

  const handleDeleteJob = async (jobId: string) => {
    try {
      const nextJobs = await invoke<MetadataJob[]>("metadata_delete_job", { jobId })
      patchMetadataClientState((prev) => ({
        ...prev,
        jobs: nextJobs,
        selectedResultsJobId: nextJobs[0]?.id || null,
        activeJobId: prev.activeJobId === jobId ? nextJobs[0]?.id || null : prev.activeJobId,
      }))
      setResSelectedIds(new Set())
      pushToast("Batch deleted.", "info")
    } catch (err) {
      pushToast(String(err), "error")
    }
  }

  const handleRefreshDeps = async () => {
    setRefreshingDeps(true)
    try {
      const deps = await invoke<ExternalToolInfo[]>("metadata_refresh_dependencies")
      patchMetadataClientState((prev) => ({ ...prev, dependencies: deps }))
    } catch (err) {
      pushToast(String(err), "error")
    } finally {
      setRefreshingDeps(false)
    }
  }

  const handleInstallDep = async (toolId: string) => {
    if (installingToolId) return
    setInstallingToolId(toolId)
    try {
      const installed = await invoke<ExternalToolInfo>("metadata_install_dependency", { toolId })
      patchMetadataClientState((prev) => ({
        ...prev,
        dependencies: prev.dependencies.map((d) => (d.id === installed.id ? installed : d)),
      }))
      pushToast(`${installed.name} ${installed.version} installed and ready.`, "success")
    } catch (err) {
      pushToast(String(err), "error")
    } finally {
      setInstallingToolId(null)
    }
  }

  const visibleModels = useMemo(() => {
    if (showAllModels) return models
    const visionOnly = models.filter((m) => m.is_vision)
    return visionOnly.length > 0 ? visionOnly : models
  }, [models, showAllModels])

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase()
    return store.logs.filter((l) => {
      if (logJobFilter && l.job_id !== logJobFilter) return false
      if (logLevelFilter && l.level !== logLevelFilter) return false
      if (q && !l.message.toLowerCase().includes(q)) return false
      return true
    })
  }, [store.logs, logJobFilter, logLevelFilter, logSearch])

  const installedDepsCount = store.dependencies.filter((d) => d.installed).length

  const togglePlatformExport = (pid: string) => {
    const current = new Set(settings.export_platforms)
    if (current.has(pid)) current.delete(pid)
    else current.add(pid)
    updateSettings({ export_platforms: Array.from(current) })
  }

  const toggleWsSelection = (id: string) => {
    setWsSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleResSelection = (id: string) => {
    setResSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const activePreset = store.presets.find((p) => p.name === settings.provider)

  return (
    <div className="md-shell">
      {/* =====================================================================
          TAB 1: WORKSPACE
         ===================================================================== */}
      {activeTab === "workspace" && (
        <>
          <div className="md-workspace-layout">
            {/* LEFT STAGE */}
            <div className="md-workspace-left">
              <div className="md-toolbar">
                <div className="md-toolbar-group">
                  <button
                    type="button"
                    className="md-btn md-btn--sm md-btn--soft"
                    onClick={() => void handleAddFiles()}
                    disabled={store.isRunning}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                    <span>Add Files</span>
                  </button>
                  <button
                    type="button"
                    className="md-btn md-btn--sm"
                    onClick={() => void handlePickInputFolder()}
                    disabled={store.isRunning}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                    </svg>
                    <span>Load Folder</span>
                  </button>
                  {wsSelectedIds.size > 0 && !store.isRunning && (
                    <>
                      <span className="md-toolbar-sep" />
                      <button
                        type="button"
                        className="md-btn md-btn--sm md-btn--danger"
                        onClick={() => void handleRemoveSelectedQueue()}
                      >
                        Remove ({wsSelectedIds.size})
                      </button>
                      <button
                        type="button"
                        className="md-btn md-btn--sm md-btn--ghost"
                        onClick={() => setWsSelectedIds(new Set())}
                      >
                        Clear Selection
                      </button>
                    </>
                  )}
                  {statusClearableCount > 0 && !store.isRunning && wsSelectedIds.size === 0 && (
                    <button
                      type="button"
                      className="md-btn md-btn--sm md-btn--ghost"
                      onClick={() => void handleClearByStatus()}
                      title={
                        wsStatusFilter
                          ? `Clear ${statusClearableCount} ${wsStatusFilter} item(s)`
                          : `Clear all ${statusClearableCount} item(s)`
                      }
                    >
                      Clear{wsStatusFilter ? ` ${wsStatusFilter.charAt(0).toUpperCase() + wsStatusFilter.slice(1)}` : ""} ({statusClearableCount})
                    </button>
                  )}
                </div>

                <div className="md-toolbar-group">
                  <div className="md-search-wrap">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="11" cy="11" r="8" />
                      <path d="m21 21-4.3-4.3" />
                    </svg>
                    <input
                      type="text"
                      className="md-input"
                      placeholder="Filter queue..."
                      value={wsSearch}
                      onChange={(e) => {
                        setWsSearch(e.target.value)
                        setWsPage(1)
                      }}
                    />
                  </div>
                  <select
                    className="md-select"
                    style={{ width: 112, height: 27 }}
                    value={wsStatusFilter}
                    onChange={(e) => {
                      setWsStatusFilter(e.target.value)
                      setWsPage(1)
                    }}
                  >
                    <option value="">All Status</option>
                    <option value="queued">Queued</option>
                    <option value="running">Running</option>
                    <option value="completed">Completed</option>
                    <option value="failed">Failed</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                  <div className="md-segmented">
                    <button
                      type="button"
                      className={`md-seg-btn md-seg-btn--icon ${wsViewMode === "list" ? "is-active" : ""}`}
                      onClick={() => setWsViewMode("list")}
                      title="List view"
                      aria-label="List view"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <line x1="8" y1="6" x2="21" y2="6" />
                        <line x1="8" y1="12" x2="21" y2="12" />
                        <line x1="8" y1="18" x2="21" y2="18" />
                        <line x1="3" y1="6" x2="3.01" y2="6" />
                        <line x1="3" y1="12" x2="3.01" y2="12" />
                        <line x1="3" y1="18" x2="3.01" y2="18" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className={`md-seg-btn md-seg-btn--icon ${wsViewMode === "grid" ? "is-active" : ""}`}
                      onClick={() => setWsViewMode("grid")}
                      title="Grid view"
                      aria-label="Grid view"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <rect x="3" y="3" width="7" height="7" rx="1" />
                        <rect x="14" y="3" width="7" height="7" rx="1" />
                        <rect x="14" y="14" width="7" height="7" rx="1" />
                        <rect x="3" y="14" width="7" height="7" rx="1" />
                      </svg>
                    </button>
                  </div>
                </div>
              </div>

              <div
                className={`md-stage-scroll ${wsPageItems.length > 0 ? "is-fit" : ""} ${
                  wsViewMode === "grid" ? "is-fit-grid" : "is-fit-list"
                }`}
                ref={setWsStageEl}
                style={
                  {
                    ["--fit-rows" as string]: wsFit.rows,
                    ["--fit-cols" as string]: wsFit.cols,
                  } as React.CSSProperties
                }
              >
                {wsPageItems.length === 0 ? (
                  <div className="md-empty-stage">
                    <div className="md-empty-icon">
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <polyline points="17 8 12 3 7 8" />
                        <line x1="12" y1="3" x2="12" y2="15" />
                      </svg>
                    </div>
                    <div className="md-empty-title">No media assets in queue</div>
                    <div className="md-empty-sub">
                      Add stock images, vectors (SVG, EPS, AI), or videos (MP4, MOV) using{" "}
                      <strong>Add Files</strong> or <strong>Load Folder</strong>, configure your AI Vision model on the right, then click{" "}
                      <strong>Start Generation</strong>.
                    </div>
                    <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                      <button
                        type="button"
                        className="md-btn md-btn--accent"
                        onClick={() => void handleAddFiles()}
                      >
                        Add Files
                      </button>
                      <button
                        type="button"
                        className="md-btn"
                        onClick={() => void handlePickInputFolder()}
                      >
                        Load Folder
                      </button>
                    </div>
                  </div>
                ) : wsViewMode === "list" ? (
                  wsPageItems.map((item) => {
                    const isRunning = item.status === "running"
                    const isSelected = wsSelectedIds.has(item.id)
                    return (
                      <div
                        key={item.id}
                        className={`md-queue-row ${isRunning ? "is-running" : ""} ${
                          isSelected ? "is-selected" : ""
                        }`}
                        onClick={() => toggleWsSelection(item.id)}
                        onDoubleClick={() => {
                          if (activeJob && item.status === "completed") {
                            setEditingItem(item)
                          }
                        }}
                      >
                        <RowBorderGlow />
                        <input
                          type="checkbox"
                          className="md-checkbox"
                          checked={isSelected}
                          onChange={() => toggleWsSelection(item.id)}
                          onClick={(e) => e.stopPropagation()}
                        />
                        <div className="md-thumb-box">
                          <AssetThumb
                            sourcePath={item.source_path}
                            mediaType={item.media_type}
                            thumbnails={store.thumbnails}
                          />
                        </div>
                        <div className="md-row-info">
                          <div className="md-row-name">{item.filename}</div>
                          <div className="md-row-path">
                            {item.error
                              ? item.error
                              : item.title
                              ? item.title
                              : item.source_path}
                          </div>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <StatusBadge
                            status={item.status}
                            label={isRunning ? item.pipeline_step : undefined}
                          />
                        </div>
                      </div>
                    )
                  })
                ) : (
                  <div className="md-card-grid is-fit">
                    {wsPageItems.map((item) => {
                      const isRunning = item.status === "running"
                      const isSelected = wsSelectedIds.has(item.id)
                      return (
                        <div
                          key={item.id}
                          className={`md-grid-card ${isRunning ? "is-running" : ""} ${
                            isSelected ? "is-selected" : ""
                          }`}
                          onClick={() => toggleWsSelection(item.id)}
                          onDoubleClick={() => {
                            if (activeJob && item.status === "completed") {
                              setEditingItem(item)
                            }
                          }}
                        >
                          <RowBorderGlow />
                          <div className="md-grid-thumb">
                            <AssetThumb
                              sourcePath={item.source_path}
                              mediaType={item.media_type}
                              thumbnails={store.thumbnails}
                            />
                            <span
                              className="md-grid-check"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                className="md-checkbox"
                                checked={isSelected}
                                onChange={() => toggleWsSelection(item.id)}
                              />
                            </span>
                            <span className="md-grid-badge">
                              <StatusBadge
                                status={item.status}
                                label={isRunning ? item.pipeline_step : undefined}
                              />
                            </span>
                          </div>
                          <div className="md-grid-body">
                            <div className="md-grid-title">{item.filename}</div>
                            <div className="md-grid-sub">
                              {item.error || item.title || item.source_path}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* PAGINATION */}
              {filteredWorkspaceItems.length > 0 && (
                <div className="md-pagination">
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className="tabular-nums">
                      Showing {(wsSafePage - 1) * wsPageSize + 1}–
                      {Math.min(wsSafePage * wsPageSize, filteredWorkspaceItems.length)} of{" "}
                      {filteredWorkspaceItems.length}
                    </span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                    <button
                      type="button"
                      className="md-btn md-btn--sm"
                      disabled={wsSafePage <= 1}
                      onClick={() => setWsPage(1)}
                    >
                      «
                    </button>
                    <button
                      type="button"
                      className="md-btn md-btn--sm"
                      disabled={wsSafePage <= 1}
                      onClick={() => setWsPage((p) => Math.max(1, p - 1))}
                    >
                      ‹
                    </button>
                    <span className="tabular-nums" style={{ padding: "0 6px" }}>
                      Page {wsSafePage} of {wsTotalPages}
                    </span>
                    <button
                      type="button"
                      className="md-btn md-btn--sm"
                      disabled={wsSafePage >= wsTotalPages}
                      onClick={() => setWsPage((p) => Math.min(wsTotalPages, p + 1))}
                    >
                      ›
                    </button>
                    <button
                      type="button"
                      className="md-btn md-btn--sm"
                      disabled={wsSafePage >= wsTotalPages}
                      onClick={() => setWsPage(wsTotalPages)}
                    >
                      »
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* RIGHT 370px COLLAPSIBLE HUD SIDEBAR */}
            <div className="md-hud-sidebar">
              <div className="md-hud-scroll">
                {/* SECTION 1: OUTPUT SETTING */}
                <div className={`md-hud-section ${openSections.output ? "is-open" : ""}`}>
                  <button
                    type="button"
                    className="md-hud-section-head"
                    onClick={() =>
                      setOpenSections((prev) => ({ ...prev, output: !prev.output }))
                    }
                  >
                    <span className="md-hud-section-title">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                      </svg>
                      Output Setting
                    </span>
                    <span className="md-hud-chevron">›</span>
                  </button>
                  <div className="md-hud-collapse">
                    <div className="md-hud-body">
                      <div className="md-hud-body-inner">
                        <div className="md-field-group">
                          <label className="md-field-label">
                            <span>Output Folder</span>
                            <span className="md-field-hint">Required</span>
                          </label>
                          <div className="md-path-row">
                            <input
                              type="text"
                              className="md-input"
                              placeholder="Select output directory..."
                              value={settings.output_dir}
                              onChange={(e) => updateSettings({ output_dir: e.target.value })}
                            />
                            <button
                              type="button"
                              className="md-btn md-btn--sm md-btn--icon"
                              title="Browse output folder"
                              onClick={() => void handlePickOutputFolder()}
                            >
                              …
                            </button>
                            <button
                              type="button"
                              className="md-btn md-btn--sm md-btn--icon"
                              title="Open output folder"
                              onClick={() => void handleOpenFolder(settings.output_dir)}
                            >
                              ↗
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* SECTION 2: AI ENGINE */}
                <div className={`md-hud-section ${openSections.ai ? "is-open" : ""}`}>
                  <button
                    type="button"
                    className="md-hud-section-head"
                    onClick={() =>
                      setOpenSections((prev) => ({ ...prev, ai: !prev.ai }))
                    }
                  >
                    <span className="md-hud-section-title">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <rect x="4" y="4" width="16" height="16" rx="2" />
                        <rect x="9" y="9" width="6" height="6" />
                      </svg>
                      AI Engine
                    </span>
                    <span className="md-hud-chevron">›</span>
                  </button>
                  <div className="md-hud-collapse">
                    <div className="md-hud-body">
                      <div className="md-hud-body-inner">
                        <div className="md-two-col">
                          <div className="md-field-group">
                            <span className="md-field-label">Provider Preset</span>
                            <select
                              className="md-select"
                              value={settings.provider}
                              onChange={(e) => {
                                updateSettings({ provider: e.target.value })
                                setVerifyResults([])
                                setModels([])
                              }}
                            >
                              {(store.presets.length > 0
                                ? store.presets
                                : [
                                    { id: "gemini", name: "Gemini" },
                                    { id: "openai", name: "OpenAI" },
                                    { id: "openrouter", name: "OpenRouter" },
                                    { id: "koboillm", name: "KoboiLLM" },
                                    { id: "aivene", name: "Aivene" },
                                    { id: "custom", name: "Custom" },
                                  ]
                              ).map((p) => (
                                <option key={p.id} value={p.name}>
                                  {p.name}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="md-field-group">
                            <span className="md-field-label">Endpoint Base URL</span>
                            <input
                              type="text"
                              className="md-input"
                              disabled={!activePreset?.is_custom && settings.provider !== "Custom"}
                              placeholder="https://api.example.com/v1"
                              value={
                                settings.provider === "Custom"
                                  ? settings.custom_base_url
                                  : activePreset?.base_url || ""
                              }
                              onChange={(e) =>
                                updateSettings({ custom_base_url: e.target.value })
                              }
                            />
                          </div>
                        </div>

                        <div className="md-field-group">
                          <div className="md-field-label">
                            <span>API Keys ({activeKeyCount})</span>
                            <div style={{ display: "flex", gap: 4 }}>
                              <button
                                type="button"
                                className="md-btn md-btn--sm md-btn--ghost"
                                onClick={() => setShowKeys((v) => !v)}
                                title={showKeys ? "Hide keys" : "Show keys"}
                              >
                                {showKeys ? "Hide" : "Show"}
                              </button>
                              <button
                                type="button"
                                className="md-btn md-btn--sm"
                                onClick={() => void handleImportKeysTxt()}
                              >
                                .txt
                              </button>
                              <button
                                type="button"
                                className="md-btn md-btn--sm"
                                disabled={verifyingKeys}
                                onClick={() => void handleVerifyKeys()}
                              >
                                {verifyingKeys ? "..." : "Verify"}
                              </button>
                            </div>
                          </div>
                          <textarea
                            className="md-textarea mono"
                            rows={2}
                            spellCheck={false}
                            style={
                              showKeys
                                ? undefined
                                : ({ WebkitTextSecurity: "disc" } as React.CSSProperties)
                            }
                            placeholder="Paste API key(s) one per line or comma-separated..."
                            value={activeProviderKeysRaw}
                            onChange={(e) =>
                              updateProviderKeys(settings.provider, e.target.value)
                            }
                          />
                          {verifyResults.length > 0 && (
                            <div className="md-key-verify-list">
                              {verifyResults.map((vr) => (
                                <div key={vr.index} className="md-key-verify-row">
                                  <span className="mono">
                                    #{vr.index} {vr.masked_key}
                                  </span>
                                  <span
                                    style={{
                                      color: vr.ok ? "var(--md-green)" : "var(--md-red)",
                                      fontWeight: 600,
                                    }}
                                  >
                                    {vr.message}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="md-field-group">
                          <div className="md-field-label">
                            <span>Select Vision Model</span>
                            <button
                              type="button"
                              className="md-btn-link"
                              onClick={() => setShowAllModels((v) => !v)}
                            >
                              {showAllModels ? "Vision only" : "Show all"}
                            </button>
                          </div>
                          <div className="md-path-row">
                            {visibleModels.length > 0 ? (
                              <select
                                className="md-select"
                                value={settings.model}
                                onChange={(e) => updateSettings({ model: e.target.value })}
                              >
                                {!visibleModels.some((m) => m.id === settings.model) &&
                                  settings.model && (
                                    <option value={settings.model}>{settings.model}</option>
                                  )}
                                {visibleModels.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.id}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type="text"
                                className="md-input"
                                placeholder="Click Refresh or enter model ID (e.g. gemini-2.5-flash)"
                                value={settings.model}
                                onChange={(e) => updateSettings({ model: e.target.value })}
                              />
                            )}
                            <button
                              type="button"
                              className="md-btn md-btn--sm md-btn--icon"
                              style={{ height: 31, width: 31 }}
                              title="Fetch available models"
                              disabled={fetchingModels}
                              onClick={() => void handleFetchModels()}
                            >
                              <svg
                                className={fetchingModels ? "md-is-spinning" : ""}
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              >
                                <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
                                <path d="M21 3v5h-5" />
                              </svg>
                            </button>
                          </div>
                          <span className="md-field-hint">
                            {models.length > 0
                              ? `${visibleModels.length} model(s) shown (${models.length} total).`
                              : "Click Refresh after entering API keys to load models."}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* SECTION 3: PROMPT & LENGTH BOUNDS */}
                <div className={`md-hud-section ${openSections.prompt ? "is-open" : ""}`}>
                  <button
                    type="button"
                    className="md-hud-section-head"
                    onClick={() =>
                      setOpenSections((prev) => ({ ...prev, prompt: !prev.prompt }))
                    }
                  >
                    <span className="md-hud-section-title">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z" />
                      </svg>
                      Prompt &amp; Length Bounds
                    </span>
                    <span className="md-hud-chevron">›</span>
                  </button>
                  <div className="md-hud-collapse">
                    <div className="md-hud-body">
                      <div className="md-hud-body-inner">
                        <div className="md-field-group">
                          <span className="md-field-label">
                            <span>Style Preset</span>
                            <span className="md-field-hint">
                              {settings.priority === "Detailed"
                                ? "180 chars"
                                : settings.priority === "Balanced"
                                ? "165 chars"
                                : settings.priority === "Less"
                                ? "150 chars"
                                : "Custom"}
                            </span>
                          </span>
                          <div className="md-preset-group" role="radiogroup" aria-label="Style Preset">
                            {(
                              [
                                { value: "Detailed", label: "Detailed" },
                                { value: "Balanced", label: "Balanced" },
                                { value: "Less", label: "Less" },
                                { value: "Custom", label: "Custom" },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                role="radio"
                                aria-checked={settings.priority === opt.value}
                                className={`md-preset-btn ${
                                  settings.priority === opt.value ? "is-active" : ""
                                }`}
                                onClick={() => updateSettings({ priority: opt.value })}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="md-field-group">
                          <span className="md-field-label">Keywords (5–50)</span>
                          <input
                            type="number"
                            min={5}
                            max={50}
                            className="md-input tabular-nums"
                            value={settings.keyword_count}
                            onChange={(e) =>
                              updateSettings({
                                keyword_count: Math.max(
                                  5,
                                  Math.min(50, Number(e.target.value) || 49)
                                ),
                              })
                            }
                          />
                        </div>

                        {settings.priority === "Custom" && (
                          <div className="md-two-col">
                            <div className="md-field-group">
                              <span className="md-field-label">Title Min Words</span>
                              <input
                                type="number"
                                min={3}
                                max={20}
                                className="md-input tabular-nums"
                                value={settings.custom_title_min}
                                onChange={(e) =>
                                  updateSettings({ custom_title_min: Number(e.target.value) || 6 })
                                }
                              />
                            </div>
                            <div className="md-field-group">
                              <span className="md-field-label">Title Max Chars</span>
                              <input
                                type="number"
                                min={50}
                                max={200}
                                className="md-input tabular-nums"
                                value={settings.custom_title_max}
                                onChange={(e) =>
                                  updateSettings({ custom_title_max: Number(e.target.value) || 180 })
                                }
                              />
                            </div>
                            <div className="md-field-group">
                              <span className="md-field-label">Desc Min Words</span>
                              <input
                                type="number"
                                min={3}
                                max={30}
                                className="md-input tabular-nums"
                                value={settings.custom_desc_min}
                                onChange={(e) =>
                                  updateSettings({ custom_desc_min: Number(e.target.value) || 6 })
                                }
                              />
                            </div>
                            <div className="md-field-group">
                              <span className="md-field-label">Desc Max Chars</span>
                              <input
                                type="number"
                                min={60}
                                max={500}
                                className="md-input tabular-nums"
                                value={settings.custom_desc_max}
                                onChange={(e) =>
                                  updateSettings({ custom_desc_max: Number(e.target.value) || 180 })
                                }
                              />
                            </div>
                          </div>
                        )}

                        <div className="md-field-group">
                          <span className="md-field-label">Inject Fixed Keywords</span>
                          <input
                            type="text"
                            className="md-input"
                            placeholder="Comma-separated priority tags..."
                            value={settings.inject_keywords}
                            onChange={(e) => updateSettings({ inject_keywords: e.target.value })}
                          />
                        </div>

                        <div className="md-field-group">
                          <span className="md-field-label">AI Guidance</span>
                          <textarea
                            className="md-textarea"
                            rows={2}
                            placeholder="Optional context, style, or extra instructions for the AI..."
                            value={settings.custom_instruction}
                            onChange={(e) =>
                              updateSettings({ custom_instruction: e.target.value })
                            }
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* SECTION 4: PIPELINE & CONCURRENCY */}
                <div className={`md-hud-section ${openSections.pipeline ? "is-open" : ""}`}>
                  <button
                    type="button"
                    className="md-hud-section-head"
                    onClick={() =>
                      setOpenSections((prev) => ({ ...prev, pipeline: !prev.pipeline }))
                    }
                  >
                    <span className="md-hud-section-title">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="4" y1="21" x2="4" y2="14" />
                        <line x1="4" y1="10" x2="4" y2="3" />
                        <line x1="12" y1="21" x2="12" y2="12" />
                        <line x1="12" y1="8" x2="12" y2="3" />
                        <line x1="20" y1="21" x2="20" y2="16" />
                        <line x1="20" y1="12" x2="20" y2="3" />
                        <line x1="1" y1="14" x2="7" y2="14" />
                        <line x1="9" y1="8" x2="15" y2="8" />
                        <line x1="17" y1="16" x2="23" y2="16" />
                      </svg>
                      Pipeline &amp; Concurrency
                    </span>
                    <span className="md-hud-chevron">›</span>
                  </button>
                  <div className="md-hud-collapse">
                    <div className="md-hud-body">
                      <div className="md-hud-body-inner">
                        <div className="md-two-col">
                          <div className="md-field-group">
                            <span className="md-field-label">Workers (1–100)</span>
                            <input
                              type="number"
                              min={1}
                              max={100}
                              className="md-input tabular-nums"
                              value={settings.workers}
                              onChange={(e) =>
                                updateSettings({
                                  workers: Math.max(
                                    1,
                                    Math.min(100, Number(e.target.value) || 1)
                                  ),
                                })
                              }
                            />
                          </div>
                          <div className="md-field-group">
                            <span className="md-field-label">Delay (s)</span>
                            <input
                              type="number"
                              min={0}
                              max={120}
                              step={0.5}
                              className="md-input tabular-nums"
                              value={settings.delay_seconds}
                              onChange={(e) =>
                                updateSettings({
                                  delay_seconds: Math.max(
                                    0,
                                    Math.min(120, Number(e.target.value) || 0)
                                  ),
                                })
                              }
                            />
                          </div>
                        </div>

                        <div className="md-switch-row">
                          <span>Filename Context (Smart)</span>
                          <button
                            type="button"
                            className={`md-switch ${settings.use_filename_context ? "is-on" : ""}`}
                            onClick={() =>
                              updateSettings({
                                use_filename_context: !settings.use_filename_context,
                              })
                            }
                          />
                        </div>

                        <div className="md-switch-row">
                          <span>Copy Assets to Output Folder</span>
                          <button
                            type="button"
                            className={`md-switch ${settings.copy_to_output ? "is-on" : ""}`}
                            onClick={() =>
                              updateSettings({ copy_to_output: !settings.copy_to_output })
                            }
                          />
                        </div>

                        <div className="md-switch-row">
                          <span>Embed Metadata (ExifTool)</span>
                          <button
                            type="button"
                            className={`md-switch ${settings.embed_exif ? "is-on" : ""}`}
                            onClick={() => updateSettings({ embed_exif: !settings.embed_exif })}
                          />
                        </div>

                        <div className="md-switch-row">
                          <span>Embed PNG XMP Sidecar/Tags</span>
                          <button
                            type="button"
                            className={`md-switch ${settings.embed_png_xmp ? "is-on" : ""}`}
                            onClick={() =>
                              updateSettings({ embed_png_xmp: !settings.embed_png_xmp })
                            }
                          />
                        </div>

                        <div className="md-switch-row">
                          <span>Auto Categorization</span>
                          <button
                            type="button"
                            className={`md-switch ${settings.auto_category ? "is-on" : ""}`}
                            onClick={() =>
                              updateSettings({ auto_category: !settings.auto_category })
                            }
                          />
                        </div>

                        <div className="md-switch-row">
                          <span>Auto Foldering (Images / Vectors / Videos)</span>
                          <button
                            type="button"
                            className={`md-switch ${settings.auto_foldering ? "is-on" : ""}`}
                            onClick={() =>
                              updateSettings({ auto_foldering: !settings.auto_foldering })
                            }
                          />
                        </div>

                        <div className="md-switch-row">
                          <span>Auto Retry Failed Files</span>
                          <button
                            type="button"
                            className={`md-switch ${settings.auto_retry ? "is-on" : ""}`}
                            onClick={() =>
                              updateSettings({ auto_retry: !settings.auto_retry })
                            }
                          />
                        </div>

                        <div className="md-switch-row">
                          <span>Rename Output by AI Title</span>
                          <button
                            type="button"
                            className={`md-switch ${settings.rename_by_title ? "is-on" : ""}`}
                            onClick={() =>
                              updateSettings({ rename_by_title: !settings.rename_by_title })
                            }
                          />
                        </div>

                        <div className="md-switch-row">
                          <span>Move / Delete Source Originals</span>
                          <button
                            type="button"
                            className={`md-switch ${
                              settings.move_processed_originals ? "is-on" : ""
                            }`}
                            onClick={() => {
                              if (settings.move_processed_originals) {
                                updateSettings({ move_processed_originals: false })
                              } else {
                                setConfirmAction({
                                  title: "Enable Destructive Source Cleanup?",
                                  message:
                                    "Original source files will be removed only after output copy, EXIF embedding (if enabled), and CSV verification succeed. Source deletion is skipped if Stop is clicked.",
                                  danger: true,
                                  confirmLabel: "Enable Cleanup",
                                  onConfirm: async () => {
                                    updateSettings({ move_processed_originals: true })
                                  },
                                })
                              }
                            }}
                          />
                        </div>

                        {settings.move_processed_originals && (
                          <div className="md-inline-warn">
                            <span>⚠</span>
                            <span>
                              Source cleanup active: originals are removed only after verified copy &amp; CSV export succeed.
                            </span>
                          </div>
                        )}

                        <div className="md-switch-row">
                          <span>Auto-Detect Mature / Nudity</span>
                          <button
                            type="button"
                            className={`md-switch ${
                              settings.auto_detect_mature_nudity ? "is-on" : ""
                            }`}
                            onClick={() =>
                              updateSettings({
                                auto_detect_mature_nudity: !settings.auto_detect_mature_nudity,
                              })
                            }
                          />
                        </div>

                        <div className="md-switch-row">
                          <span>Editorial Content</span>
                          <button
                            type="button"
                            className={`md-switch ${settings.editorial_default ? "is-on" : ""}`}
                            onClick={() =>
                              updateSettings({ editorial_default: !settings.editorial_default })
                            }
                          />
                        </div>

                        {settings.editorial_default && (
                          <div className="md-two-col">
                            <div className="md-field-group">
                              <span className="md-field-label">City, State / Country</span>
                              <input
                                type="text"
                                className="md-input"
                                placeholder="Jakarta, Indonesia"
                                value={settings.editorial_location}
                                onChange={(e) =>
                                  updateSettings({ editorial_location: e.target.value })
                                }
                              />
                            </div>
                            <div className="md-field-group">
                              <span className="md-field-label">Editorial Date</span>
                              <input
                                type="date"
                                className="md-input"
                                value={settings.editorial_date}
                                onChange={(e) =>
                                  updateSettings({ editorial_date: e.target.value })
                                }
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* SECTION 5: CSV SETTINGS */}
                <div className={`md-hud-section ${openSections.csv ? "is-open" : ""}`}>
                  <button
                    type="button"
                    className="md-hud-section-head"
                    onClick={() =>
                      setOpenSections((prev) => ({ ...prev, csv: !prev.csv }))
                    }
                  >
                    <span className="md-hud-section-title">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="3" width="18" height="18" rx="2" />
                        <line x1="3" y1="9" x2="21" y2="9" />
                        <line x1="3" y1="15" x2="21" y2="15" />
                        <line x1="9" y1="3" x2="9" y2="21" />
                      </svg>
                      CSV Settings
                    </span>
                    <span className="md-hud-chevron">›</span>
                  </button>
                  <div className="md-hud-collapse">
                    <div className="md-hud-body">
                      <div className="md-hud-body-inner">
                        <div className="md-switch-row">
                          <span>Auto-Export Platform CSVs</span>
                          <button
                            type="button"
                            className={`md-switch ${settings.auto_export_csv ? "is-on" : ""}`}
                            onClick={() =>
                              updateSettings({ auto_export_csv: !settings.auto_export_csv })
                            }
                          />
                        </div>

                        {settings.auto_export_csv && (
                          <div className="md-field-group">
                            <span className="md-field-label">
                              Platforms ({settings.export_platforms.length}/6)
                            </span>
                            <div className="md-platform-pills">
                              {EXPORT_PLATFORMS.map((p) => {
                                const active = settings.export_platforms.includes(p.id)
                                return (
                                  <button
                                    key={p.id}
                                    type="button"
                                    className={`md-platform-pill ${active ? "is-active" : ""}`}
                                    onClick={() => togglePlatformExport(p.id)}
                                  >
                                    {p.label}
                                  </button>
                                )
                              })}
                            </div>
                          </div>
                        )}

                        <div className="md-two-col">
                          <div className="md-field-group">
                            <span className="md-field-label">123RF Country</span>
                            <select
                              className="md-select"
                              value={settings.default_country_123rf}
                              onChange={(e) =>
                                updateSettings({ default_country_123rf: e.target.value })
                              }
                            >
                              {COMMON_123RF_COUNTRIES.map((c) => (
                                <option key={c.code} value={c.code}>
                                  {c.name}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="md-field-group">
                            <span className="md-field-label">Vecteezy License</span>
                            <select
                              className="md-select"
                              value={settings.default_vecteezy_license}
                              onChange={(e) =>
                                updateSettings({ default_vecteezy_license: e.target.value })
                              }
                            >
                              {VECTEEZY_LICENSES.map((lic) => (
                                <option key={lic} value={lic}>
                                  {lic}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* DOCKED HUD FOOTER */}
          <footer className="md-hud-footer">
            <div className="md-footer-meta">
              <StatusBadge
                status={store.isRunning ? "running" : "completed"}
                label={
                  store.isRunning
                    ? `Processing ${jobProgress.done}/${jobProgress.total}`
                    : `${workspaceItems.length} item${workspaceItems.length === 1 ? "" : "s"} ready`
                }
              />
              {store.isRunning && (
                <div className="md-progress-wrap">
                  <div className="md-progress-track">
                    <div
                      className="md-progress-fill"
                      style={{ width: `${jobProgress.percent}%` }}
                    />
                  </div>
                  <span className="tabular-nums" style={{ fontSize: 11, color: "var(--md-text-muted)" }}>
                    {jobProgress.percent}%
                  </span>
                </div>
              )}
              {autosaveStatus !== "idle" && (
                <span style={{ fontSize: 11, color: "var(--md-text-muted)" }}>
                  {autosaveStatus === "saving"
                    ? "Saving..."
                    : autosaveStatus === "saved"
                    ? "Saved"
                    : "Save error"}
                </span>
              )}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {!store.isRunning && retryableFailedCount > 0 && (
                <button
                  type="button"
                  className="md-btn"
                  onClick={() => void handleRetryFailed()}
                >
                  Retry Failed ({retryableFailedCount})
                </button>
              )}
              {store.jobs.length > 0 && (
                <button
                  type="button"
                  className="md-btn md-btn--soft"
                  onClick={() => onChangeTab("results")}
                >
                  Show in Results
                </button>
              )}
              {store.isRunning ? (
                <button
                  type="button"
                  className="md-btn md-btn--danger"
                  onClick={() => void handleStopJob()}
                >
                  Stop Generation
                </button>
              ) : (
                <button
                  type="button"
                  className="md-btn md-btn--accent"
                  disabled={store.queue.length === 0}
                  onClick={() => void handleStartJob()}
                >
                  <svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13">
                    <polygon points="5 3 19 12 5 21 5 3" />
                  </svg>
                  <span>
                    {wsSelectedIds.size > 0
                      ? `Start Selected (${wsSelectedIds.size})`
                      : "Start Generation"}
                  </span>
                </button>
              )}
            </div>
          </footer>
        </>
      )}

      {/* =====================================================================
          TAB 2: RESULTS (GALLERY + 6-PLATFORM CSV PREVIEW)
         ===================================================================== */}
      {activeTab === "results" && (
        <>
          <div className="md-toolbar">
            <div className="md-toolbar-group">
              <div className="md-segmented">
                <button
                  type="button"
                  className={`md-seg-btn ${resMode === "gallery" ? "is-active" : ""}`}
                  onClick={() => setResMode("gallery")}
                >
                  Gallery
                </button>
                <button
                  type="button"
                  className={`md-seg-btn ${resMode === "csv" ? "is-active" : ""}`}
                  onClick={() => setResMode("csv")}
                >
                  CSV Export
                </button>
              </div>

              <select
                className="md-select"
                style={{ width: 220, height: 27 }}
                value={selectedResultsJob?.id || ""}
                onChange={(e) => {
                  patchMetadataClientState((prev) => ({
                    ...prev,
                    selectedResultsJobId: e.target.value || null,
                  }))
                  setResSelectedIds(new Set())
                  setResPage(1)
                }}
              >
                {store.jobs.length === 0 && <option value="">No batches yet</option>}
                {store.jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.name} — {j.completed_count}/{j.total_count}
                  </option>
                ))}
              </select>

              {selectedResultsJob && !store.isRunning && (
                <button
                  type="button"
                  className="md-btn md-btn--sm md-btn--ghost"
                  title="Delete this batch"
                  onClick={() =>
                    setConfirmAction({
                      title: "Delete Batch",
                      message: `Delete "${selectedResultsJob.name}" from local history? Output files on disk will NOT be deleted.`,
                      danger: true,
                      confirmLabel: "Delete Batch",
                      onConfirm: async () => handleDeleteJob(selectedResultsJob.id),
                    })
                  }
                >
                  Delete Batch
                </button>
              )}

              {resSelectedIds.size > 0 && (
                <>
                  <span className="md-toolbar-sep" />
                  <button
                    type="button"
                    className="md-btn md-btn--sm md-btn--soft"
                    onClick={() => setBulkModalOpen(true)}
                  >
                    Bulk Edit ({resSelectedIds.size})
                  </button>
                  <button
                    type="button"
                    className="md-btn md-btn--sm md-btn--danger"
                    onClick={() => void handleDeleteResultItems(Array.from(resSelectedIds))}
                  >
                    Delete ({resSelectedIds.size})
                  </button>
                  <button
                    type="button"
                    className="md-btn md-btn--sm md-btn--ghost"
                    onClick={() => setResSelectedIds(new Set())}
                  >
                    Clear
                  </button>
                </>
              )}
            </div>

            {resMode === "gallery" && (
              <div className="md-toolbar-group">
                <div className="md-search-wrap">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                  <input
                    type="text"
                    className="md-input"
                    placeholder="Search title / keywords..."
                    value={resSearch}
                    onChange={(e) => {
                      setResSearch(e.target.value)
                      setResPage(1)
                    }}
                  />
                </div>
                <select
                  className="md-select"
                  style={{ width: 112, height: 27 }}
                  value={resStatusFilter}
                  onChange={(e) => {
                    setResStatusFilter(e.target.value)
                    setResPage(1)
                  }}
                >
                  <option value="">All Status</option>
                  <option value="completed">Completed</option>
                  <option value="failed">Failed</option>
                  <option value="cancelled">Cancelled</option>
                </select>
                <select
                  className="md-select"
                  style={{ width: 96, height: 27 }}
                  value={resMediaFilter}
                  onChange={(e) => {
                    setResMediaFilter(e.target.value)
                    setResPage(1)
                  }}
                >
                  <option value="">All Media</option>
                  <option value="image">Image</option>
                  <option value="vector">Vector</option>
                  <option value="video">Video</option>
                </select>
                <div className="md-segmented">
                  <button
                    type="button"
                    className={`md-seg-btn md-seg-btn--icon ${resGalleryView === "grid" ? "is-active" : ""}`}
                    onClick={() => setResGalleryView("grid")}
                    title="Grid view"
                    aria-label="Grid view"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="3" y="3" width="7" height="7" rx="1" />
                      <rect x="14" y="3" width="7" height="7" rx="1" />
                      <rect x="14" y="14" width="7" height="7" rx="1" />
                      <rect x="3" y="14" width="7" height="7" rx="1" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className={`md-seg-btn md-seg-btn--icon ${resGalleryView === "list" ? "is-active" : ""}`}
                    onClick={() => setResGalleryView("list")}
                    title="List view"
                    aria-label="List view"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <line x1="8" y1="6" x2="21" y2="6" />
                      <line x1="8" y1="12" x2="21" y2="12" />
                      <line x1="8" y1="18" x2="21" y2="18" />
                      <line x1="3" y1="6" x2="3.01" y2="6" />
                      <line x1="3" y1="12" x2="3.01" y2="12" />
                      <line x1="3" y1="18" x2="3.01" y2="18" />
                    </svg>
                  </button>
                </div>
              </div>
            )}
          </div>

          {!selectedResultsJob ? (
            <div className="md-stage-scroll">
              <div className="md-empty-stage">
                <div className="md-empty-title">No generated results yet</div>
                <div className="md-empty-sub">
                  Run a metadata batch from the <strong>Workspace</strong> tab to inspect titles, edit keywords, embed EXIF, and export 6-platform microstock CSVs.
                </div>
                <button
                  type="button"
                  className="md-btn md-btn--accent"
                  onClick={() => onChangeTab("workspace")}
                >
                  Go to Workspace
                </button>
              </div>
            </div>
          ) : resMode === "gallery" ? (
            <>
              <div
                className={`md-stage-scroll ${filteredResultItems.length > 0 ? "is-fit" : ""} ${
                  resGalleryView === "grid" ? "is-fit-grid" : "is-fit-list"
                }`}
                ref={setResStageEl}
                style={
                  {
                    ["--fit-rows" as string]: resFit.rows,
                    ["--fit-cols" as string]: resFit.cols,
                  } as React.CSSProperties
                }
              >
                {resGalleryView === "grid" ? (
                  <div className="md-card-grid is-fit">
                    {resPageItems.map((item) => {
                      const checked = resSelectedIds.has(item.id)
                      return (
                        <div
                          key={item.id}
                          className={`md-grid-card ${checked ? "is-selected" : ""}`}
                          onClick={() => setEditingItem(item)}
                        >
                          <div className="md-grid-thumb">
                            <AssetThumb
                              sourcePath={item.source_path}
                              mediaType={item.media_type}
                              thumbnails={store.thumbnails}
                            />
                            <span
                              className="md-grid-check"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                className="md-checkbox"
                                checked={checked}
                                onChange={() => toggleResSelection(item.id)}
                              />
                            </span>
                            <span className="md-grid-badge">
                              <StatusBadge status={item.status} />
                            </span>
                          </div>
                          <div className="md-grid-body">
                            <div className="md-grid-title">
                              {item.output_filename || item.filename}
                            </div>
                            <div className="md-grid-sub">
                              {item.title || item.error || "No title generated"}
                            </div>
                            <div style={{ fontSize: 10.5, color: "var(--md-text-muted)", marginTop: 2 }}>
                              {item.keywords.length} keywords
                              {item.exif_status === "embedded" ? " · EXIF embedded" : ""}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  resPageItems.map((item) => {
                    const checked = resSelectedIds.has(item.id)
                    return (
                      <div
                        key={item.id}
                        className={`md-queue-row ${checked ? "is-selected" : ""}`}
                        onClick={() => setEditingItem(item)}
                      >
                        <input
                          type="checkbox"
                          className="md-checkbox"
                          checked={checked}
                          onChange={() => toggleResSelection(item.id)}
                          onClick={(e) => e.stopPropagation()}
                        />
                        <div className="md-thumb-box">
                          <AssetThumb
                            sourcePath={item.source_path}
                            mediaType={item.media_type}
                            thumbnails={store.thumbnails}
                          />
                        </div>
                        <div className="md-row-info">
                          <div className="md-row-name">
                            {item.output_filename || item.filename}
                          </div>
                          <div className="md-row-path">
                            {item.title || item.error || "No title"} — {item.keywords.slice(0, 8).join(", ")}
                          </div>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <StatusBadge status={item.status} />
                          <button
                            type="button"
                            className="md-btn md-btn--sm"
                            onClick={(e) => {
                              e.stopPropagation()
                              setEditingItem(item)
                            }}
                          >
                            Edit
                          </button>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>

              {filteredResultItems.length > 0 && (
                <div className="md-pagination">
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <button
                      type="button"
                      className="md-btn md-btn--sm"
                      onClick={() => {
                        if (resSelectedIds.size === filteredResultItems.length) {
                          setResSelectedIds(new Set())
                        } else {
                          setResSelectedIds(new Set(filteredResultItems.map((i) => i.id)))
                        }
                      }}
                    >
                      {resSelectedIds.size === filteredResultItems.length
                        ? "Deselect All"
                        : "Select All"}
                    </button>
                    <span className="tabular-nums">
                      Showing {(resSafePage - 1) * resPageSize + 1}–
                      {Math.min(resSafePage * resPageSize, filteredResultItems.length)} of{" "}
                      {filteredResultItems.length}
                    </span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                    <button
                      type="button"
                      className="md-btn md-btn--sm"
                      disabled={resSafePage <= 1}
                      onClick={() => setResPage((p) => Math.max(1, p - 1))}
                    >
                      ‹
                    </button>
                    <span className="tabular-nums">
                      Page {resSafePage} of {resTotalPages}
                    </span>
                    <button
                      type="button"
                      className="md-btn md-btn--sm"
                      disabled={resSafePage >= resTotalPages}
                      onClick={() => setResPage((p) => Math.min(resTotalPages, p + 1))}
                    >
                      ›
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            /* CSV PREVIEW + 6-PLATFORM EXPORT SIDEBAR */
            <div className="md-csv-layout">
              <div className="md-csv-table-wrap">
                <CsvPreviewTable
                  platformId={activeCsvPlatform}
                  items={selectedResultsJob.items.filter(
                    (it) =>
                      it.status === "completed" &&
                      isExtensionSupportedForPlatform(activeCsvPlatform, it.extension)
                  )}
                  settings={settings}
                  onEditItem={(it) => setEditingItem(it)}
                />
              </div>

              <div className="md-csv-sidebar">
                <div className="md-csv-sidebar-scroll">
                  <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--md-text-muted)" }}>
                    Export Platforms (Click card to preview)
                  </div>
                  {EXPORT_PLATFORMS.map((p) => {
                    const eligibleCount = selectedResultsJob.items.filter(
                      (it) =>
                        it.status === "completed" &&
                        isExtensionSupportedForPlatform(p.id, it.extension)
                    ).length
                    const enabled = settings.export_platforms.includes(p.id)
                    const isViewing = activeCsvPlatform === p.id
                    return (
                      <div
                        key={p.id}
                        className={`md-platform-card ${isViewing ? "is-viewing" : ""}`}
                        onClick={() => setActiveCsvPlatform(p.id)}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div className="md-platform-card-name">{p.label}</div>
                          <div className="md-platform-card-compat">{p.compat}</div>
                          <div className="md-platform-card-file mono">{p.filename}</div>
                        </div>
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "flex-end",
                            gap: 6,
                            flexShrink: 0,
                          }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            className={`md-switch ${enabled ? "is-on" : ""}`}
                            onClick={() => togglePlatformExport(p.id)}
                          />
                          <span className="md-status-badge tabular-nums">
                            {eligibleCount} row{eligibleCount === 1 ? "" : "s"}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </div>
                <div className="md-hud-footer">
                  <button
                    type="button"
                    className="md-btn md-btn--sm"
                    onClick={() =>
                      void handleOpenFolder(
                        `${selectedResultsJob.output_dir || settings.output_dir}\\output_csv`
                      )
                    }
                  >
                    Open CSV Folder
                  </button>
                  <button
                    type="button"
                    className="md-btn md-btn--accent"
                    disabled={exportingCsv}
                    onClick={() => void handleExportCsvs()}
                  >
                    {exportingCsv ? "Exporting..." : "Export Selected CSVs"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* =====================================================================
          TAB 3: LOGS
         ===================================================================== */}
      {activeTab === "logs" && (
        <>
          <div className="md-toolbar">
            <div className="md-toolbar-group">
              <select
                className="md-select"
                style={{ width: 210, height: 27 }}
                value={logJobFilter}
                onChange={(e) => setLogJobFilter(e.target.value)}
              >
                <option value="">All Batches</option>
                {store.jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.name}
                  </option>
                ))}
              </select>
              <select
                className="md-select"
                style={{ width: 112, height: 27 }}
                value={logLevelFilter}
                onChange={(e) => setLogLevelFilter(e.target.value)}
              >
                <option value="">All Levels</option>
                <option value="info">Info</option>
                <option value="success">Success</option>
                <option value="warning">Warning</option>
                <option value="error">Error</option>
              </select>
              <div className="md-search-wrap">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
                <input
                  type="text"
                  className="md-input"
                  placeholder="Filter logs..."
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                />
              </div>
            </div>
            <div className="md-toolbar-group">
              <button
                type="button"
                className="md-btn md-btn--sm"
                onClick={() => {
                  const text = filteredLogs
                    .map((l) => `[${l.timestamp}] ${l.message}`)
                    .join("\n")
                  void navigator.clipboard.writeText(text)
                  pushToast("Copied log entries to clipboard.", "success")
                }}
              >
                Copy Logs
              </button>
              <button
                type="button"
                className="md-btn md-btn--sm md-btn--danger"
                onClick={async () => {
                  await invoke("metadata_clear_logs", { jobId: logJobFilter || null })
                  patchMetadataClientState((prev) => ({
                    ...prev,
                    logs: logJobFilter
                      ? prev.logs.filter((l) => l.job_id !== logJobFilter)
                      : [],
                  }))
                  pushToast("Logs cleared.", "info")
                }}
              >
                Clear
              </button>
            </div>
          </div>

          <div className="md-logs-viewport">
            {filteredLogs.length === 0 ? (
              <div style={{ color: "var(--md-text-muted)", padding: 24, textAlign: "center" }}>
                No log entries yet. Start a batch in Workspace to stream live activity here.
              </div>
            ) : (
              filteredLogs.map((entry) => (
                <div key={entry.id} className="md-log-line">
                  <span className="md-log-ts">[{entry.timestamp}]</span>
                  <span className={`md-log-msg--${entry.level}`}>{entry.message}</span>
                </div>
              ))
            )}
          </div>
        </>
      )}

      {/* =====================================================================
          TAB 4: SETTINGS (VISION PREP + ON-DEMAND CLI DEPENDENCIES + RESET)
         ===================================================================== */}
      {activeTab === "settings" && (
        <>
          <div className="md-settings-scroll">
            <div className="md-settings-pane">
              <section className="md-settings-section">
                <div className="md-settings-head">
                  <div>
                    <div className="md-settings-title">Vision Media Prep &amp; Global Defaults</div>
                    <div className="md-settings-desc">Changes autosave automatically</div>
                  </div>
                </div>
                <div className="md-settings-panel">
                  <div className="md-settings-row">
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>Vision Max Edge (px)</div>
                      <div className="md-settings-desc">
                        Longest edge resize cap sent to AI vision models (512–2048 px)
                      </div>
                    </div>
                    <input
                      type="number"
                      min={512}
                      max={2048}
                      step={64}
                      className="md-input tabular-nums"
                      style={{ width: 120 }}
                      value={settings.vision_max_edge}
                      onChange={(e) =>
                        updateSettings({
                          vision_max_edge: Math.max(
                            512,
                            Math.min(2048, Number(e.target.value) || 1024)
                          ),
                        })
                      }
                    />
                  </div>
                  <div className="md-settings-row">
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>Vision JPEG Quality</div>
                      <div className="md-settings-desc">
                        Encoding quality for AI vision frame preparation (50–95)
                      </div>
                    </div>
                    <input
                      type="number"
                      min={50}
                      max={95}
                      className="md-input tabular-nums"
                      style={{ width: 120 }}
                      value={settings.vision_jpeg_quality}
                      onChange={(e) =>
                        updateSettings({
                          vision_jpeg_quality: Math.max(
                            50,
                            Math.min(95, Number(e.target.value) || 82)
                          ),
                        })
                      }
                    />
                  </div>
                </div>
              </section>

              <section className="md-settings-section">
                <div className="md-settings-head">
                  <div>
                    <div className="md-settings-title">External CLI Dependencies (On-Demand)</div>
                    <div className="md-settings-desc">
                      Optional local tools installed into{" "}
                      <span className="mono">%LOCALAPPDATA%\StockStudioPro\tools\</span> (SHA-256 verified)
                    </div>
                  </div>
                  <button
                    type="button"
                    className="md-btn md-btn--sm"
                    disabled={refreshingDeps}
                    onClick={() => void handleRefreshDeps()}
                  >
                    {refreshingDeps ? "Checking..." : "Refresh Status"}
                  </button>
                </div>
                <div className="md-settings-panel">
                  <table className="md-dep-table">
                    <thead>
                      <tr>
                        <th style={{ width: "48%" }}>Tool</th>
                        <th style={{ width: "16%" }}>Version</th>
                        <th style={{ width: "18%" }}>Status</th>
                        <th style={{ width: "18%", textAlign: "right" }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {store.dependencies.map((dep) => {
                        const prog = store.depProgress[dep.id]
                        const busy = installingToolId === dep.id
                        return (
                          <tr key={dep.id}>
                            <td>
                              <div style={{ fontWeight: 600 }}>{dep.name}</div>
                              <div className="md-settings-desc">{dep.purpose}</div>
                              {busy && prog && (
                                <div style={{ fontSize: 10.5, color: "var(--md-accent-bright)", marginTop: 3 }}>
                                  {prog.detail}
                                </div>
                              )}
                            </td>
                            <td className="mono" style={{ fontSize: 11.5 }}>
                              {dep.version || `v${dep.target_version}`}
                            </td>
                            <td>
                              <StatusBadge
                                status={busy ? "running" : dep.installed ? "installed" : "missing"}
                                label={
                                  busy
                                    ? `${prog?.percent ?? 0}%`
                                    : dep.installed
                                    ? `Ready (${dep.source})`
                                    : "Not installed"
                                }
                              />
                            </td>
                            <td style={{ textAlign: "right" }}>
                              {dep.installed ? (
                                <span style={{ color: "var(--md-green)", fontWeight: 700, fontSize: 13 }}>
                                  ✓
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="md-btn md-btn--sm md-btn--soft"
                                  disabled={Boolean(installingToolId)}
                                  onClick={() => void handleInstallDep(dep.id)}
                                >
                                  {busy ? `${prog?.percent ?? 0}%` : "Download"}
                                </button>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="md-settings-section">
                <div className="md-settings-head">
                  <div>
                    <div className="md-settings-title">Maintenance &amp; Reset</div>
                    <div className="md-settings-desc">
                      Open local metadata logs or restore default Metadata configuration
                    </div>
                  </div>
                </div>
                <div className="md-settings-panel">
                  <div className="md-settings-row">
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>Diagnostic Logs Directory</div>
                      <div className="md-settings-desc mono">{store.logsDir}</div>
                    </div>
                    <button
                      type="button"
                      className="md-btn md-btn--sm"
                      onClick={() => void handleOpenFolder(store.logsDir)}
                    >
                      Open Logs Folder
                    </button>
                  </div>
                  <div className="md-settings-row">
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>Reset Settings</div>
                      <div className="md-settings-desc">
                        Restore AI provider, API keys, Workspace parameters, and Vision defaults
                      </div>
                    </div>
                    <button
                      type="button"
                      className="md-btn md-btn--sm"
                      onClick={() =>
                        setConfirmAction({
                          title: "Reset Metadata Settings",
                          message:
                            "Reset AI provider, API keys, prompt bounds, and Vision settings back to defaults?",
                          confirmLabel: "Reset Settings",
                          onConfirm: async () => {
                            const reset = await invoke<MetadataSettings>("metadata_reset_settings")
                            patchMetadataClientState((prev) => ({
                              ...prev,
                              settings: reset,
                              apiKeysByProvider: {},
                            }))
                            pushToast("Metadata settings restored to defaults.", "success")
                          },
                        })
                      }
                    >
                      Reset Settings
                    </button>
                  </div>
                  <div className="md-settings-row">
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>Factory Reset</div>
                      <div className="md-settings-desc">
                        Wipe all Metadata batches, logs, caches, keys, and downloaded tools (keeps your source &amp; output media folders)
                      </div>
                    </div>
                    <button
                      type="button"
                      className="md-btn md-btn--sm md-btn--danger"
                      onClick={() =>
                        setConfirmAction({
                          title: "Factory Reset Metadata Studio",
                          message:
                            "This clears all local Metadata batches, logs, cached thumbnails, API keys, and downloaded CLI tools. Source and output asset folders remain untouched.",
                          danger: true,
                          confirmLabel: "Factory Reset",
                          onConfirm: async () => {
                            await invoke("metadata_factory_reset")
                            await bootstrapMetadataStore(true)
                            pushToast("Metadata Studio factory reset completed.", "info")
                          },
                        })
                      }
                    >
                      Factory Reset
                    </button>
                  </div>
                </div>
              </section>
            </div>
          </div>

          <footer className="md-hud-footer">
            <div className="md-footer-meta">
              <StatusBadge
                status={installedDepsCount === 3 ? "completed" : "queued"}
                label={`${installedDepsCount} / ${store.dependencies.length || 3} external tools ready`}
              />
            </div>
          </footer>
        </>
      )}

      {/* =====================================================================
          MODALS: SINGLE ITEM EDITOR, BULK EDITOR, CONFIRMATION DIALOG
         ===================================================================== */}
      {editingItem && (selectedResultsJob || activeJob) && (
        <ItemDetailModal
          item={editingItem}
          jobId={(selectedResultsJob || activeJob)!.id}
          thumbnails={store.thumbnails}
          onClose={() => setEditingItem(null)}
          onUpdated={(updated) => {
            const targetJobId = (selectedResultsJob || activeJob)!.id
            patchMetadataClientState((prev) => ({
              ...prev,
              jobs: prev.jobs.map((j) =>
                j.id === targetJobId
                  ? { ...j, items: j.items.map((it) => (it.id === updated.id ? updated : it)) }
                  : j
              ),
            }))
            setEditingItem(updated)
          }}
          onNotify={pushToast}
        />
      )}

      {bulkModalOpen && selectedResultsJob && (
        <BulkEditModal
          jobId={selectedResultsJob.id}
          itemIds={Array.from(resSelectedIds)}
          onClose={() => setBulkModalOpen(false)}
          onApplied={(updatedJob) => {
            patchMetadataClientState((prev) => ({
              ...prev,
              jobs: prev.jobs.map((j) => (j.id === updatedJob.id ? updatedJob : j)),
            }))
            setBulkModalOpen(false)
            pushToast(`Updated ${resSelectedIds.size} selected item(s).`, "success")
          }}
          onNotify={pushToast}
        />
      )}

      {confirmAction && (
        <div className="md-modal-backdrop" onClick={() => setConfirmAction(null)}>
          <div
            className="md-modal-dialog md-modal-dialog--narrow"
            style={{ maxWidth: 460 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="md-modal-head">
              <strong style={{ fontSize: 14 }}>{confirmAction.title}</strong>
              <button
                type="button"
                className="md-btn md-btn--sm md-btn--ghost"
                onClick={() => setConfirmAction(null)}
              >
                ✕
              </button>
            </div>
            <div className="md-modal-body" style={{ fontSize: 12.5, color: "var(--md-text-secondary)", lineHeight: 1.5 }}>
              {confirmAction.message}
            </div>
            <div className="md-modal-foot">
              <div />
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="md-btn"
                  onClick={() => setConfirmAction(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={`md-btn ${confirmAction.danger ? "md-btn--danger" : "md-btn--accent"}`}
                  onClick={async () => {
                    const action = confirmAction
                    setConfirmAction(null)
                    try {
                      await action.onConfirm()
                    } catch (err) {
                      pushToast(String(err), "error")
                    }
                  }}
                >
                  {confirmAction.confirmLabel}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TOAST NOTIFICATIONS */}
      {toasts.length > 0 && (
        <div className="md-toast-bar">
          {toasts.map((t) => (
            <div key={t.id} className={`md-toast md-toast--${t.tone}`}>
              <span>{t.text}</span>
              <button
                type="button"
                className="md-btn md-btn--sm md-btn--ghost"
                style={{ height: 20, padding: "0 4px" }}
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/* =============================================================================
   Subcomponent: Platform CSV Preview Table
   ============================================================================= */

function CsvPreviewTable({
  platformId,
  items,
  settings,
  onEditItem,
}: {
  platformId: string
  items: MetadataItem[]
  settings: MetadataSettings
  onEditItem: (item: MetadataItem) => void
}) {
  if (items.length === 0) {
    return (
      <div className="md-empty-stage" style={{ minHeight: 220 }}>
        <div className="md-empty-title">No compatible completed assets for this platform</div>
        <div className="md-empty-sub">
          Only completed assets whose file extension is accepted by this microstock agency appear in its CSV export.
        </div>
      </div>
    )
  }

  return (
    <table className="md-csv-table">
      <thead>
        <tr>
          <th style={{ width: "17%" }}>
            {platformId === "123rf"
              ? "oldfilename"
              : platformId === "miricanvas"
              ? "fileName"
              : "Filename"}
          </th>
          {platformId === "adobe_stock" && (
            <>
              <th style={{ width: "26%" }}>Title</th>
              <th style={{ width: "28%" }}>Keywords</th>
              <th style={{ width: "11%" }}>Category</th>
              <th style={{ width: "10%" }}>Releases</th>
            </>
          )}
          {platformId === "shutterstock" && (
            <>
              <th style={{ width: "24%" }}>Description</th>
              <th style={{ width: "22%" }}>Keywords</th>
              <th style={{ width: "13%" }}>Categories</th>
              <th style={{ width: "8%" }}>Editorial</th>
              <th style={{ width: "8%" }}>Illus.</th>
            </>
          )}
          {platformId === "123rf" && (
            <>
              <th style={{ width: "33%" }}>description</th>
              <th style={{ width: "32%" }}>keywords</th>
              <th style={{ width: "10%" }}>country</th>
            </>
          )}
          {platformId === "vecteezy" && (
            <>
              <th style={{ width: "22%" }}>Title</th>
              <th style={{ width: "23%" }}>Description</th>
              <th style={{ width: "21%" }}>Keywords</th>
              <th style={{ width: "9%" }}>License</th>
            </>
          )}
          {platformId === "depositphotos" && (
            <>
              <th style={{ width: "29%" }}>description</th>
              <th style={{ width: "28%" }}>Keywords</th>
              <th style={{ width: "9%" }}>Nudity</th>
              <th style={{ width: "9%" }}>Editorial</th>
            </>
          )}
          {platformId === "miricanvas" && (
            <>
              <th style={{ width: "26%" }}>elementName</th>
              <th style={{ width: "26%" }}>keywords</th>
              <th style={{ width: "10%" }}>tier</th>
              <th style={{ width: "13%" }}>contentType</th>
            </>
          )}
          <th style={{ width: "8%" }}>Action</th>
        </tr>
      </thead>
      <tbody>
        {items.map((it) => {
          const fname = it.output_filename || it.filename
          const stem = fname.replace(/\.[^.]+$/, "")
          const kws = it.keywords.join(", ")
          const ssDesc = formatShutterstockEditorialPreview(
            it.description || it.title,
            it.platform_meta.shutterstock_editorial,
            it.platform_meta.shutterstock_editorial_location || settings.editorial_location,
            it.platform_meta.shutterstock_editorial_date || settings.editorial_date
          )
          return (
            <tr key={it.id}>
              <td className="mono" title={fname}>
                {platformId === "miricanvas" ? stem : fname}
              </td>
              {platformId === "adobe_stock" && (
                <>
                  <td title={it.title}>{it.title}</td>
                  <td title={kws}>{kws}</td>
                  <td>{it.platform_meta.adobe_stock_category || "—"}</td>
                  <td>{it.platform_meta.adobe_releases || "—"}</td>
                </>
              )}
              {platformId === "shutterstock" && (
                <>
                  <td title={ssDesc}>{ssDesc}</td>
                  <td title={kws}>{kws}</td>
                  <td>{it.platform_meta.shutterstock_category || "—"}</td>
                  <td>{it.platform_meta.shutterstock_editorial || "no"}</td>
                  <td>{it.platform_meta.shutterstock_illustration || "no"}</td>
                </>
              )}
              {platformId === "123rf" && (
                <>
                  <td title={it.description || it.title}>{it.description || it.title}</td>
                  <td title={kws}>{kws}</td>
                  <td>{it.platform_meta.country_123rf || settings.default_country_123rf}</td>
                </>
              )}
              {platformId === "vecteezy" && (
                <>
                  <td title={it.title}>{it.title}</td>
                  <td title={it.description}>{it.description}</td>
                  <td title={kws}>{kws}</td>
                  <td>{it.platform_meta.vecteezy_license || "pro"}</td>
                </>
              )}
              {platformId === "depositphotos" && (
                <>
                  <td title={it.description || it.title}>{it.description || it.title}</td>
                  <td title={kws}>{kws}</td>
                  <td>{it.platform_meta.depositphotos_nudity || "no"}</td>
                  <td>{it.platform_meta.depositphotos_editorial || "no"}</td>
                </>
              )}
              {platformId === "miricanvas" && (
                <>
                  <td title={it.title}>{it.title.slice(0, 100)}</td>
                  <td title={kws}>{it.keywords.slice(0, 25).join(", ")}</td>
                  <td>{it.platform_meta.miricanvas_tier || "Premium"}</td>
                  <td>{it.platform_meta.miricanvas_content_type || "Photo"}</td>
                </>
              )}
              <td>
                <button
                  type="button"
                  className="md-btn md-btn--sm"
                  onClick={() => onEditItem(it)}
                >
                  Edit
                </button>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/* =============================================================================
   Subcomponent: Split Two-Pane Item Detail & 6-Platform Metadata Editor Modal
   ============================================================================= */

function ItemDetailModal({
  item,
  jobId,
  thumbnails,
  onClose,
  onUpdated,
  onNotify,
}: {
  item: MetadataItem
  jobId: string
  thumbnails: Record<string, string>
  onClose: () => void
  onUpdated: (updated: MetadataItem) => void
  onNotify: (msg: string, tone: ToastMessage["tone"]) => void
}) {
  const [title, setTitle] = useState(item.title)
  const [description, setDescription] = useState(item.description)
  const [keywords, setKeywords] = useState<string[]>(item.keywords)
  const [kwInput, setKwInput] = useState("")
  const [kwMode, setKwMode] = useState<"chips" | "text">("chips")
  const [pmeta, setPmeta] = useState<PlatformMeta>({ ...item.platform_meta })
  const [saving, setSaving] = useState(false)
  const [reEmbedding, setReEmbedding] = useState(false)

  const isVideo = item.media_type === "video"
  const ssCats = isVideo ? SHUTTERSTOCK_VIDEO_CATEGORIES : SHUTTERSTOCK_IMAGE_CATEGORIES

  const addKeywordsFromText = (raw: string) => {
    const parts = raw
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!parts.length) return
    const seen = new Set(keywords.map((k) => k.toLowerCase()))
    const next = [...keywords]
    for (const p of parts) {
      if (next.length >= 50) break
      if (!seen.has(p.toLowerCase())) {
        seen.add(p.toLowerCase())
        next.push(p)
      }
    }
    setKeywords(next)
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const updated = await invoke<MetadataItem>("metadata_update_item", {
        jobId,
        itemId: item.id,
        patch: {
          title,
          description,
          keywords,
          platform_meta: pmeta,
        },
      })
      onUpdated(updated)
      onNotify("Metadata changes saved.", "success")
    } catch (err) {
      onNotify(String(err), "error")
    } finally {
      setSaving(false)
    }
  }

  const handleReEmbed = async () => {
    setReEmbedding(true)
    try {
      await handleSave()
      const updated = await invoke<MetadataItem>("metadata_reembed_item", {
        jobId,
        itemId: item.id,
      })
      onUpdated(updated)
      onNotify("EXIF/IPTC metadata embedded into file.", "success")
    } catch (err) {
      onNotify(String(err), "error")
    } finally {
      setReEmbedding(false)
    }
  }

  return (
    <div className="md-modal-backdrop" onClick={onClose}>
      <div className="md-modal-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="md-modal-head">
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {item.output_filename || item.filename}
            </div>
            <div style={{ fontSize: 11, color: "var(--md-text-muted)" }} className="mono">
              {item.output_path || item.source_path}
            </div>
          </div>
          <button type="button" className="md-btn md-btn--sm md-btn--ghost" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="md-modal-body">
          <div className="md-modal-split">
            {/* LEFT PREVIEW & DETAILS */}
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="md-preview-box">
                <AssetThumb
                  sourcePath={item.source_path}
                  mediaType={item.media_type}
                  thumbnails={thumbnails}
                />
              </div>
              <div className="md-settings-panel" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: "0.07em", color: "var(--md-text-muted)", textTransform: "uppercase" }}>
                  Asset Details
                </div>
                <div className="md-switch-row">
                  <span>Asset Status</span>
                  <StatusBadge status={item.status} />
                </div>
                <div className="md-switch-row">
                  <span>EXIF Status</span>
                  <StatusBadge status={item.exif_status} />
                </div>
                <div className="md-switch-row">
                  <span>Format &amp; Size</span>
                  <span className="mono" style={{ fontSize: 11 }}>
                    .{item.extension.toUpperCase()} · {formatByteSize(item.file_size)}
                  </span>
                </div>
              </div>
            </div>

            {/* RIGHT METADATA & 6-PLATFORM CONTROLS */}
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="md-field-group">
                <label className="md-field-label">
                  <span>Title</span>
                  <span className="tabular-nums md-field-hint">{title.length} / 200 chars</span>
                </label>
                <input
                  type="text"
                  className="md-input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>

              <div className="md-field-group">
                <label className="md-field-label">
                  <span>Description</span>
                  <span className="tabular-nums md-field-hint">{description.length} chars</span>
                </label>
                <textarea
                  className="md-textarea"
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>

              <div className="md-field-group">
                <div className="md-field-label">
                  <span>Keywords ({keywords.length} / 50)</span>
                  <div className="md-segmented">
                    <button
                      type="button"
                      className={`md-seg-btn ${kwMode === "chips" ? "is-active" : ""}`}
                      onClick={() => setKwMode("chips")}
                    >
                      Chips
                    </button>
                    <button
                      type="button"
                      className={`md-seg-btn ${kwMode === "text" ? "is-active" : ""}`}
                      onClick={() => setKwMode("text")}
                    >
                      Text
                    </button>
                  </div>
                </div>
                {kwMode === "chips" ? (
                  <>
                    <div className="md-kw-chips-wrap">
                      {keywords.map((kw) => (
                        <span key={kw} className="md-kw-chip">
                          <span>{kw}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setKeywords((prev) => prev.filter((k) => k !== kw))
                            }
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                    <div className="md-path-row">
                      <input
                        type="text"
                        className="md-input"
                        placeholder="Add keyword(s) separated by comma, press Enter..."
                        value={kwInput}
                        onChange={(e) => setKwInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault()
                            addKeywordsFromText(kwInput)
                            setKwInput("")
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="md-btn md-btn--sm"
                        onClick={() => {
                          addKeywordsFromText(kwInput)
                          setKwInput("")
                        }}
                      >
                        Add
                      </button>
                    </div>
                  </>
                ) : (
                  <textarea
                    className="md-textarea"
                    rows={4}
                    value={keywords.join(", ")}
                    onChange={(e) =>
                      setKeywords(
                        e.target.value
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean)
                          .slice(0, 50)
                      )
                    }
                  />
                )}
              </div>

              {/* PLATFORM-SPECIFIC METADATA */}
              <div className="md-settings-panel" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: "0.07em", color: "var(--md-text-muted)", textTransform: "uppercase" }}>
                  Platform Metadata (6 Agencies)
                </div>

                <div className="md-platform-meta-grid">
                  <div className="md-field-group">
                    <span className="md-field-label">Adobe Stock Category</span>
                    <select
                      className="md-select"
                      value={pmeta.adobe_stock_category}
                      onChange={(e) =>
                        setPmeta({ ...pmeta, adobe_stock_category: e.target.value })
                      }
                    >
                      <option value="">— None —</option>
                      {ADOBE_STOCK_CATEGORIES.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="md-field-group">
                    <span className="md-field-label">Adobe Releases</span>
                    <input
                      type="text"
                      className="md-input"
                      placeholder="Optional release name..."
                      value={pmeta.adobe_releases}
                      onChange={(e) => setPmeta({ ...pmeta, adobe_releases: e.target.value })}
                    />
                  </div>
                  <div className="md-field-group">
                    <span className="md-field-label">123RF Country</span>
                    <select
                      className="md-select"
                      value={pmeta.country_123rf}
                      onChange={(e) => setPmeta({ ...pmeta, country_123rf: e.target.value })}
                    >
                      {COMMON_123RF_COUNTRIES.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="md-field-group">
                    <span className="md-field-label">Shutterstock Category</span>
                    <select
                      className="md-select"
                      value={pmeta.shutterstock_category}
                      onChange={(e) =>
                        setPmeta({ ...pmeta, shutterstock_category: e.target.value })
                      }
                    >
                      <option value="">— None —</option>
                      {ssCats.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="md-field-group">
                    <span className="md-field-label">SS Mature Content</span>
                    <select
                      className="md-select"
                      value={pmeta.shutterstock_mature}
                      onChange={(e) =>
                        setPmeta({ ...pmeta, shutterstock_mature: e.target.value })
                      }
                    >
                      <option value="no">no</option>
                      <option value="yes">yes</option>
                    </select>
                  </div>
                  <div className="md-field-group">
                    <span className="md-field-label">SS Illustration</span>
                    <select
                      className="md-select"
                      value={pmeta.shutterstock_illustration}
                      onChange={(e) =>
                        setPmeta({ ...pmeta, shutterstock_illustration: e.target.value })
                      }
                    >
                      <option value="no">no</option>
                      <option value="yes">yes</option>
                    </select>
                  </div>

                  <div className="md-field-group">
                    <span className="md-field-label">SS Editorial</span>
                    <select
                      className="md-select"
                      value={pmeta.shutterstock_editorial}
                      onChange={(e) =>
                        setPmeta({ ...pmeta, shutterstock_editorial: e.target.value })
                      }
                    >
                      <option value="no">no</option>
                      <option value="yes">yes</option>
                    </select>
                  </div>
                  <div className="md-field-group">
                    <span className="md-field-label">Editorial City / Country</span>
                    <input
                      type="text"
                      className="md-input"
                      disabled={pmeta.shutterstock_editorial !== "yes"}
                      placeholder="City, Country"
                      value={pmeta.shutterstock_editorial_location}
                      onChange={(e) =>
                        setPmeta({ ...pmeta, shutterstock_editorial_location: e.target.value })
                      }
                    />
                  </div>
                  <div className="md-field-group">
                    <span className="md-field-label">Editorial Date</span>
                    <input
                      type="date"
                      className="md-input"
                      disabled={pmeta.shutterstock_editorial !== "yes"}
                      value={pmeta.shutterstock_editorial_date}
                      onChange={(e) =>
                        setPmeta({ ...pmeta, shutterstock_editorial_date: e.target.value })
                      }
                    />
                  </div>

                  <div className="md-field-group">
                    <span className="md-field-label">Vecteezy License</span>
                    <select
                      className="md-select"
                      value={pmeta.vecteezy_license}
                      onChange={(e) => setPmeta({ ...pmeta, vecteezy_license: e.target.value })}
                    >
                      {VECTEEZY_LICENSES.map((l) => (
                        <option key={l} value={l}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="md-field-group">
                    <span className="md-field-label">Miri Canvas Tier</span>
                    <select
                      className="md-select"
                      value={pmeta.miricanvas_tier}
                      onChange={(e) => setPmeta({ ...pmeta, miricanvas_tier: e.target.value })}
                    >
                      <option value="Premium">Premium</option>
                      <option value="Standard">Standard</option>
                    </select>
                  </div>
                  <div className="md-field-group">
                    <span className="md-field-label">Miri Content Type</span>
                    <select
                      className="md-select"
                      value={pmeta.miricanvas_content_type}
                      onChange={(e) =>
                        setPmeta({ ...pmeta, miricanvas_content_type: e.target.value })
                      }
                    >
                      {MIRICANVAS_CONTENT_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="md-modal-foot">
          <button
            type="button"
            className="md-btn md-btn--soft"
            disabled={reEmbedding}
            onClick={() => void handleReEmbed()}
          >
            {reEmbedding ? "Embedding EXIF..." : "Re-Embed EXIF"}
          </button>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="md-btn" onClick={onClose}>
              Close
            </button>
            <button
              type="button"
              className="md-btn md-btn--accent"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/* =============================================================================
   Subcomponent: Bulk Edit Modal
   ============================================================================= */

function BulkEditModal({
  jobId,
  itemIds,
  onClose,
  onApplied,
  onNotify,
}: {
  jobId: string
  itemIds: string[]
  onClose: () => void
  onApplied: (job: MetadataJob) => void
  onNotify: (msg: string, tone: ToastMessage["tone"]) => void
}) {
  const [addKws, setAddKws] = useState("")
  const [removeKws, setRemoveKws] = useState("")
  const [adobeCat, setAdobeCat] = useState("")
  const [ssCat, setSsCat] = useState("")
  const [vecteezyLic, setVecteezyLic] = useState("")
  const [miriTier, setMiriTier] = useState("")
  const [applying, setApplying] = useState(false)

  const handleApply = async () => {
    setApplying(true)
    try {
      const patch: Record<string, string> = {}
      if (adobeCat) patch.adobe_stock_category = adobeCat
      if (ssCat) patch.shutterstock_category = ssCat
      if (vecteezyLic) patch.vecteezy_license = vecteezyLic
      if (miriTier) patch.miricanvas_tier = miriTier

      const updated = await invoke<MetadataJob>("metadata_bulk_update_items", {
        jobId,
        itemIds,
        addKeywords: addKws
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        removeKeywords: removeKws
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        platformMetaPatch: patch,
      })
      onApplied(updated)
    } catch (err) {
      onNotify(String(err), "error")
    } finally {
      setApplying(false)
    }
  }

  return (
    <div className="md-modal-backdrop" onClick={onClose}>
      <div className="md-modal-dialog md-modal-dialog--narrow" onClick={(e) => e.stopPropagation()}>
        <div className="md-modal-head">
          <strong style={{ fontSize: 14 }}>Bulk Edit ({itemIds.length} Selected Items)</strong>
          <button type="button" className="md-btn md-btn--sm md-btn--ghost" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="md-modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="md-field-group">
            <span className="md-field-label">Add Keywords to All Selected (comma-separated)</span>
            <input
              type="text"
              className="md-input"
              placeholder="e.g. modern banner, commercial background"
              value={addKws}
              onChange={(e) => setAddKws(e.target.value)}
            />
          </div>
          <div className="md-field-group">
            <span className="md-field-label">Remove Keywords from All Selected (comma-separated)</span>
            <input
              type="text"
              className="md-input"
              placeholder="e.g. unwanted tag"
              value={removeKws}
              onChange={(e) => setRemoveKws(e.target.value)}
            />
          </div>
          <div className="md-two-col">
            <div className="md-field-group">
              <span className="md-field-label">Set Adobe Stock Category</span>
              <select
                className="md-select"
                value={adobeCat}
                onChange={(e) => setAdobeCat(e.target.value)}
              >
                <option value="">— Keep existing —</option>
                {ADOBE_STOCK_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="md-field-group">
              <span className="md-field-label">Set Shutterstock Category</span>
              <select
                className="md-select"
                value={ssCat}
                onChange={(e) => setSsCat(e.target.value)}
              >
                <option value="">— Keep existing —</option>
                {SHUTTERSTOCK_IMAGE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="md-field-group">
              <span className="md-field-label">Set Vecteezy License</span>
              <select
                className="md-select"
                value={vecteezyLic}
                onChange={(e) => setVecteezyLic(e.target.value)}
              >
                <option value="">— Keep existing —</option>
                {VECTEEZY_LICENSES.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
            <div className="md-field-group">
              <span className="md-field-label">Set Miri Canvas Tier</span>
              <select
                className="md-select"
                value={miriTier}
                onChange={(e) => setMiriTier(e.target.value)}
              >
                <option value="">— Keep existing —</option>
                <option value="Premium">Premium</option>
                <option value="Standard">Standard</option>
              </select>
            </div>
          </div>
        </div>
        <div className="md-modal-foot">
          <span className="md-field-hint">Only filled fields will be updated.</span>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="md-btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="md-btn md-btn--accent"
              disabled={applying}
              onClick={() => void handleApply()}
            >
              {applying ? "Applying..." : `Apply to ${itemIds.length} Items`}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
