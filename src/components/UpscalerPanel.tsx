// =============================================================================
// StockStudio Pro — AI Image Upscaler Studio Panel
//
// Adopts the Split Studio HUD layout, live SVG laser perimeter loading glow,
// status-filtered Clear, and 3-section collapsible right HUD from Metadata
// while preserving 100% of Real-ESRGAN NCNN Vulkan upscaling functionality.
// =============================================================================

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { invoke } from "@tauri-apps/api/core"
import { getCurrentWebview } from "@tauri-apps/api/webview"
import { useFitLayout } from "../hooks/use-fit-layout"
import {
  updateUpscalerJob,
  useToolJobs,
  type UpscalerQueueItem,
} from "../services/tool-job-store"
import {
  ensureMetadataThumbnail,
  formatByteSize,
  useMetadataStore,
} from "../services/metadata-store"

interface UpscaleItemMeta {
  path: string
  file_name: string
  extension: string
  width: number
  height: number
  file_size: number
}

interface UpscaleScanResult {
  files: string[]
  items?: UpscaleItemMeta[]
  total: number
  default_output_dir: string | null
}

interface ToastMessage {
  id: string
  text: string
  tone: "info" | "success" | "warning" | "error"
}

const MODEL_OPTIONS = [
  {
    id: "auto",
    label: "Auto (Recommended)",
    desc: "Automatically uses Real-ESRGAN x4+ balanced for photos & illustrations.",
  },
  {
    id: "realesrgan-x4plus",
    label: "Standard (Real-ESRGAN x4)",
    desc: "Clean general-purpose 4x upscaling with crisp microstock detail.",
  },
  {
    id: "4x_NMKD-Siax_200k",
    label: "4x NMKD Siax 200k",
    desc: "Natural texture preservation with minimal over-sharpening.",
  },
  {
    id: "4x_NMKD-Superscale-SP_178000_G",
    label: "4x NMKD Superscale SP",
    desc: "High clarity detail recovery for soft or compressed images.",
  },
] as const

function estimateScaledDimensions(
  srcW: number,
  srcH: number,
  scaleFactor: number
): { w: number; h: number } | null {
  if (!srcW || !srcH) return null
  const f = Math.max(1, Math.min(4, scaleFactor))
  return { w: srcW * f, h: srcH * f }
}

function StatusBadge({ status, label }: { status: string; label?: string }) {
  const s = (status || "").toLowerCase()
  let tone = ""
  let fallback = status || "Queued"
  if (s === "running") {
    tone = "md-status-badge--running"
    fallback = "Upscaling…"
  } else if (s === "completed") {
    tone = "md-status-badge--green"
    fallback = "Completed"
  } else if (s === "failed") {
    tone = "md-status-badge--red"
    fallback = "Failed"
  } else if (s === "skipped" || s === "cancelled") {
    tone = "md-status-badge--amber"
    fallback = s.charAt(0).toUpperCase() + s.slice(1)
  } else {
    fallback = "Queued"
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

function ImageThumb({
  sourcePath,
  thumbnails,
}: {
  sourcePath: string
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
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="m21 15-5-5L5 21" />
    </svg>
  )
}

function scanResultToQueueItems(res: UpscaleScanResult): UpscalerQueueItem[] {
  if (res.items && res.items.length > 0) {
    return res.items.map((m) => ({
      id: m.path.toLowerCase(),
      path: m.path,
      fileName: m.file_name || m.path.split(/[\\/]/).pop() || m.path,
      extension: m.extension || "",
      width: m.width || 0,
      height: m.height || 0,
      fileSize: m.file_size || 0,
      status: "queued",
      message: "Queued",
    }))
  }
  return res.files.map((p) => {
    const fname = p.split(/[\\/]/).pop() || p
    const ext = fname.includes(".") ? fname.split(".").pop()!.toLowerCase() : ""
    return {
      id: p.toLowerCase(),
      path: p,
      fileName: fname,
      extension: ext,
      width: 0,
      height: 0,
      fileSize: 0,
      status: "queued",
      message: "Queued",
    }
  })
}

export default function UpscalerPanel() {
  const { upscaler: job } = useToolJobs()
  const metadataStore = useMetadataStore()
  const thumbnails = metadataStore.thumbnails

  const {
    items,
    inputDir,
    outputDir,
    modelId,
    scaleFactor,
    recursive,
    preserveStructure,
    moveOriginals,
    running,
    stage,
    progress,
    error,
  } = job

  const [isDragOver, setIsDragOver] = useState(false)
  const [viewMode, setViewMode] = useState<"list" | "grid">("list")
  const [search, setSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState("")
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [page, setPage] = useState(1)
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null)
  const fit = useFitLayout(stageEl, viewMode, 66, setPage)
  const pageSize = fit.pageSize
  const [previewItem, setPreviewItem] = useState<UpscalerQueueItem | null>(null)
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  const [confirmCleanupOpen, setConfirmCleanupOpen] = useState(false)

  const [openSections, setOpenSections] = useState({
    output: true,
    engine: true,
    pipeline: false,
  })

  const runningRef = useRef(running)
  runningRef.current = running
  const recursiveRef = useRef(recursive)
  recursiveRef.current = recursive

  const pushToast = (text: string, tone: ToastMessage["tone"] = "info") => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    setToasts((prev) => [...prev.slice(-3), { id, text, tone }])
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 3400)
  }

  const mergeIncomingItems = (
    res: UpscaleScanResult,
    nextInputDir: string | null,
    replaceExisting: boolean
  ) => {
    const incoming = scanResultToQueueItems(res)
    updateUpscalerJob((prev) => {
      const merged = replaceExisting
        ? incoming
        : (() => {
            const seen = new Set(prev.items.map((i) => i.id))
            const next = [...prev.items]
            for (const it of incoming) {
              if (!seen.has(it.id)) {
                seen.add(it.id)
                next.push(it)
              }
            }
            return next
          })()
      return {
        ...prev,
        items: merged,
        selectedFiles: merged.map((i) => i.path),
        inputDir: nextInputDir,
        singleFileName: merged.length === 1 ? merged[0].fileName : "",
        outputDir: prev.outputDir || res.default_output_dir || "",
        error: null,
        summary: null,
      }
    })
  }

  useEffect(() => {
    let mounted = true
    let unlistenDrop: (() => void) | null = null

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (!mounted || runningRef.current) return
        if (event.payload.type === "enter" || event.payload.type === "over") {
          setIsDragOver(true)
        } else if (event.payload.type === "leave") {
          setIsDragOver(false)
        } else if (event.payload.type === "drop") {
          setIsDragOver(false)
          const droppedPaths = event.payload.paths ?? []
          if (droppedPaths.length === 0) return
          void invoke<UpscaleScanResult>("resolve_dropped_upscaler_paths", {
            paths: droppedPaths,
            recursive: recursiveRef.current,
          })
            .then((res) => {
              if (!mounted) return
              if (res.total === 0) {
                pushToast("No supported images (.png, .jpg, .webp) found.", "warning")
                return
              }
              mergeIncomingItems(res, null, false)
              pushToast(`Added ${res.total} image(s) to queue.`, "success")
            })
            .catch((err) => {
              if (!mounted) return
              pushToast(typeof err === "string" ? err : "Unable to read dropped images.", "error")
            })
        }
      })
      .then((fn) => {
        if (mounted) unlistenDrop = fn
        else fn()
      })
      .catch(() => {})

    return () => {
      mounted = false
      if (unlistenDrop) unlistenDrop()
    }
  }, [])

  // Keep preview modal synced with live item updates
  const activePreviewItem = useMemo(() => {
    if (!previewItem) return null
    return items.find((i) => i.id === previewItem.id) || previewItem
  }, [previewItem, items])

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase()
    return items.filter((it) => {
      if (statusFilter && it.status !== statusFilter) return false
      if (q) {
        return (
          it.fileName.toLowerCase().includes(q) ||
          it.path.toLowerCase().includes(q) ||
          it.message.toLowerCase().includes(q)
        )
      }
      return true
    })
  }, [items, search, statusFilter])

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / pageSize))
  const safePage = Math.min(page, totalPages)
  const pageItems = useMemo(() => {
    const start = (safePage - 1) * pageSize
    return filteredItems.slice(start, start + pageSize)
  }, [filteredItems, safePage, pageSize])

  const statusClearableCount = useMemo(() => {
    if (!statusFilter) return items.length
    return items.filter((it) => it.status === statusFilter).length
  }, [items, statusFilter])

  const retryableCount = useMemo(
    () => items.filter((it) => it.status === "failed" || it.status === "cancelled").length,
    [items]
  )

  // Sample image for live dimension preview in the right sidebar
  const samplePreviewItem = useMemo(() => {
    if (selectedIds.size > 0) {
      const firstSelected = items.find((it) => selectedIds.has(it.id) && it.width > 0)
      if (firstSelected) return firstSelected
    }
    return items.find((it) => it.width > 0 && it.height > 0) || null
  }, [items, selectedIds])

  const sampleEstimated = useMemo(() => {
    const w = samplePreviewItem?.width || 1024
    const h = samplePreviewItem?.height || 1024
    return {
      isSampleReal: Boolean(samplePreviewItem),
      sampleName: samplePreviewItem?.fileName || "Example 1024×1024",
      srcW: w,
      srcH: h,
      target: estimateScaledDimensions(w, h, scaleFactor),
    }
  }, [samplePreviewItem, scaleFactor])

  const selectedModelMeta =
    MODEL_OPTIONS.find((m) => m.id === modelId) || MODEL_OPTIONS[0]

  const toggleSelection = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleAddFiles = async () => {
    try {
      const res = await invoke<UpscaleScanResult>("pick_upscaler_files")
      if (res.total === 0) return
      mergeIncomingItems(res, null, false)
      pushToast(`Added ${res.total} image(s) to queue.`, "success")
    } catch (err) {
      pushToast(typeof err === "string" ? err : "Unable to select images.", "error")
    }
  }

  const handleLoadFolder = async () => {
    try {
      const folder = await invoke<string | null>("pick_converter_folder", {
        title: "Select Folder with Images",
      })
      if (!folder) return
      const res = await invoke<UpscaleScanResult>("scan_upscaler_images", {
        inputDir: folder,
        recursive,
      })
      if (res.total === 0) {
        pushToast("No supported images (.png, .jpg, .webp) found in that folder.", "warning")
        return
      }
      mergeIncomingItems(res, folder, true)
      setSelectedIds(new Set())
      setPage(1)
      pushToast(`Loaded ${res.total} image(s) from folder.`, "success")
    } catch (err) {
      pushToast(typeof err === "string" ? err : "Unable to scan folder.", "error")
    }
  }

  const handlePickOutput = async () => {
    try {
      const folder = await invoke<string | null>("pick_converter_folder", {
        title: "Select Output Folder",
      })
      if (folder) {
        updateUpscalerJob((prev) => ({ ...prev, outputDir: folder }))
      }
    } catch {}
  }

  const handleOpenFolder = async (folder: string) => {
    if (!folder.trim()) {
      pushToast("Select an output folder first.", "warning")
      return
    }
    try {
      await invoke("open_converter_folder", { path: folder.trim() })
    } catch (err) {
      pushToast(typeof err === "string" ? err : "Unable to open folder.", "error")
    }
  }

  const handleRemoveSelected = () => {
    if (selectedIds.size === 0) return
    const count = selectedIds.size
    updateUpscalerJob((prev) => {
      const remaining = prev.items.filter((it) => !selectedIds.has(it.id))
      return {
        ...prev,
        items: remaining,
        selectedFiles: remaining.map((i) => i.path),
        singleFileName: remaining.length === 1 ? remaining[0].fileName : "",
      }
    })
    setSelectedIds(new Set())
    pushToast(`Removed ${count} image(s) from queue.`, "info")
  }

  const handleClearByStatus = () => {
    const count = statusClearableCount
    if (count === 0) return
    updateUpscalerJob((prev) => {
      const remaining = statusFilter
        ? prev.items.filter((it) => it.status !== statusFilter)
        : []
      return {
        ...prev,
        items: remaining,
        selectedFiles: remaining.map((i) => i.path),
        singleFileName: remaining.length === 1 ? remaining[0].fileName : "",
        summary: remaining.length === 0 ? null : prev.summary,
        error: remaining.length === 0 ? null : prev.error,
      }
    })
    setSelectedIds(new Set())
    setPage(1)
    if (statusFilter) {
      pushToast(`Cleared ${count} "${statusFilter}" image(s).`, "info")
    } else {
      pushToast(`Cleared all ${count} image(s).`, "info")
    }
  }

  const launchUpscaleForItems = async (targetItems: UpscalerQueueItem[]) => {
    if (targetItems.length === 0) return
    const targetIdSet = new Set(targetItems.map((i) => i.id))
    updateUpscalerJob((prev) => ({
      ...prev,
      error: null,
      summary: null,
      stage: "upscaling",
      progress: { current: 0, total: targetItems.length, percent: 0, detail: "" },
      items: prev.items.map((it) =>
        targetIdSet.has(it.id)
          ? { ...it, status: "queued" as const, message: "Queued", error: null }
          : it
      ),
    }))
    try {
      const res = await invoke<{ total_files: number; output_dir: string }>(
        "start_upscale_batch",
        {
          request: {
            files: targetItems.map((i) => i.path),
            input_dir: inputDir,
            output_dir: outputDir,
            model_id: modelId,
            recursive,
            scale_mode: "scale",
            scale_factor: scaleFactor,
            min_shortest_px: 0,
            preserve_structure: preserveStructure,
            skip_if_gte_target: false,
            move_originals: moveOriginals,
          },
        }
      )
      updateUpscalerJob((prev) => ({
        ...prev,
        outputDir: res.output_dir,
        running: true,
      }))
      pushToast(`Started upscaling ${res.total_files} image(s).`, "info")
    } catch (err) {
      updateUpscalerJob((prev) => ({
        ...prev,
        running: false,
        error: typeof err === "string" ? err : "Upscale failed to start.",
      }))
      pushToast(typeof err === "string" ? err : "Upscale failed to start.", "error")
    }
  }

  const handleStart = async () => {
    const targets =
      selectedIds.size > 0
        ? items.filter((it) => selectedIds.has(it.id))
        : items.filter((it) => it.status !== "completed")
    const finalTargets = targets.length > 0 ? targets : items
    await launchUpscaleForItems(finalTargets)
  }

  const handleRetryFailed = async () => {
    const failedItems = items.filter(
      (it) => it.status === "failed" || it.status === "cancelled"
    )
    await launchUpscaleForItems(failedItems)
  }

  const handleCancel = async () => {
    try {
      await invoke("cancel_upscale_batch")
      pushToast("Stopping after current image finishes…", "warning")
    } catch {}
  }

  return (
    <div className="md-shell">
      <div className="md-workspace-layout">
        {/* LEFT STAGE: TOOLBAR + QUEUE/GRID + PAGINATION */}
        <div className={`md-workspace-left ${isDragOver ? "is-drag-over" : ""}`}>
          <div className="md-toolbar">
            <div className="md-toolbar-group">
              <button
                type="button"
                className="md-btn md-btn--sm md-btn--soft"
                onClick={() => void handleAddFiles()}
                disabled={running}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 5v14M5 12h14" />
                </svg>
                <span>Add Files</span>
              </button>
              <button
                type="button"
                className="md-btn md-btn--sm"
                onClick={() => void handleLoadFolder()}
                disabled={running}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                </svg>
                <span>Load Folder</span>
              </button>
              {selectedIds.size > 0 && !running && (
                <>
                  <span className="md-toolbar-sep" />
                  <button
                    type="button"
                    className="md-btn md-btn--sm md-btn--danger"
                    onClick={handleRemoveSelected}
                  >
                    Remove ({selectedIds.size})
                  </button>
                  <button
                    type="button"
                    className="md-btn md-btn--sm md-btn--ghost"
                    onClick={() => setSelectedIds(new Set())}
                  >
                    Clear Selection
                  </button>
                </>
              )}
              {statusClearableCount > 0 && !running && selectedIds.size === 0 && (
                <button
                  type="button"
                  className="md-btn md-btn--sm md-btn--ghost"
                  onClick={handleClearByStatus}
                  title={
                    statusFilter
                      ? `Clear ${statusClearableCount} ${statusFilter} item(s)`
                      : `Clear all ${statusClearableCount} item(s)`
                  }
                >
                  Clear
                  {statusFilter
                    ? ` ${statusFilter.charAt(0).toUpperCase() + statusFilter.slice(1)}`
                    : ""}{" "}
                  ({statusClearableCount})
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
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value)
                    setPage(1)
                  }}
                />
              </div>
              <select
                className="md-select"
                style={{ width: 112, height: 27 }}
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value)
                  setPage(1)
                }}
              >
                <option value="">All Status</option>
                <option value="queued">Queued</option>
                <option value="running">Running</option>
                <option value="completed">Completed</option>
                <option value="skipped">Skipped</option>
                <option value="failed">Failed</option>
                <option value="cancelled">Cancelled</option>
              </select>
              <div className="md-segmented">
                <button
                  type="button"
                  className={`md-seg-btn md-seg-btn--icon ${viewMode === "list" ? "is-active" : ""}`}
                  onClick={() => setViewMode("list")}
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
                  className={`md-seg-btn md-seg-btn--icon ${viewMode === "grid" ? "is-active" : ""}`}
                  onClick={() => setViewMode("grid")}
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
            className={`md-stage-scroll ${
              pageItems.length > 0
                ? viewMode === "grid"
                  ? "is-fit is-fit-grid"
                  : "is-fit is-fit-list"
                : ""
            }`}
            ref={setStageEl}
            style={
              {
                ["--fit-rows" as string]: fit.rows,
                ["--fit-cols" as string]: fit.cols,
              } as CSSProperties
            }
          >
            {pageItems.length === 0 ? (
              <div className="md-empty-stage">
                <div className="md-empty-icon">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                  </svg>
                </div>
                <div className="md-empty-title">
                  {items.length === 0
                    ? "Drop images or folder to upscale"
                    : "No images match the active filter"}
                </div>
                <div className="md-empty-sub">
                  Supports <strong>.png, .jpg, .jpeg, .webp</strong>. Choose{" "}
                  <strong>1x · 2x · 3x · 4x</strong> scale on the right, then click{" "}
                  <strong>Start Upscale</strong>.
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
                    onClick={() => void handleLoadFolder()}
                  >
                    Load Folder
                  </button>
                </div>
              </div>
            ) : viewMode === "list" ? (
              pageItems.map((item) => {
                const isRunning = item.status === "running"
                const isSelected = selectedIds.has(item.id)
                const est = estimateScaledDimensions(item.width, item.height, scaleFactor)
                const dimText =
                  item.status === "completed" && item.outputWidth && item.outputHeight
                    ? `${item.width}×${item.height} → ${item.outputWidth}×${item.outputHeight} px${
                        item.outputSize ? ` · ${formatByteSize(item.outputSize)}` : ""
                      }`
                    : item.error
                    ? item.error
                    : est
                    ? `${item.width}×${item.height} → est. ${est.w}×${est.h} px · ${formatByteSize(
                        item.fileSize
                      )}`
                    : item.path

                return (
                  <div
                    key={item.id}
                    className={`md-queue-row ${isRunning ? "is-running" : ""} ${
                      isSelected ? "is-selected" : ""
                    }`}
                    onClick={() => toggleSelection(item.id)}
                    onDoubleClick={() => setPreviewItem(item)}
                  >
                    <RowBorderGlow />
                    <input
                      type="checkbox"
                      className="md-checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelection(item.id)}
                      onClick={(e) => e.stopPropagation()}
                    />
                    <div className="md-thumb-box">
                      <ImageThumb sourcePath={item.path} thumbnails={thumbnails} />
                    </div>
                    <div className="md-row-info">
                      <div className="md-row-name">{item.fileName}</div>
                      <div className="md-row-path tabular-nums">{dimText}</div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <StatusBadge
                        status={item.status}
                        label={
                          isRunning
                            ? stage === "downloading"
                              ? "Downloading AI…"
                              : "Upscaling…"
                            : undefined
                        }
                      />
                    </div>
                  </div>
                )
              })
            ) : (
              <div className="md-card-grid is-fit">
                {pageItems.map((item) => {
                  const isRunning = item.status === "running"
                  const isSelected = selectedIds.has(item.id)
                  const est = estimateScaledDimensions(item.width, item.height, scaleFactor)
                  const dimText =
                    item.status === "completed" && item.outputWidth && item.outputHeight
                      ? `${item.width}×${item.height} → ${item.outputWidth}×${item.outputHeight} px`
                      : item.error
                      ? item.error
                      : est
                      ? `${item.width}×${item.height} → ${est.w}×${est.h} px`
                      : item.path

                  return (
                    <div
                      key={item.id}
                      className={`md-grid-card ${isRunning ? "is-running" : ""} ${
                        isSelected ? "is-selected" : ""
                      }`}
                      onClick={() => toggleSelection(item.id)}
                      onDoubleClick={() => setPreviewItem(item)}
                    >
                      <RowBorderGlow />
                      <div className="md-grid-thumb">
                        <ImageThumb sourcePath={item.path} thumbnails={thumbnails} />
                        <span
                          className="md-grid-check"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            className="md-checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelection(item.id)}
                          />
                        </span>
                        <span className="md-grid-badge">
                          <StatusBadge status={item.status} />
                        </span>
                      </div>
                      <div className="md-grid-body">
                        <div className="md-grid-title">{item.fileName}</div>
                        <div className="md-grid-sub tabular-nums">{dimText}</div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {filteredItems.length > 0 && (
            <div className="md-pagination">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="tabular-nums">
                  Showing {(safePage - 1) * pageSize + 1}–
                  {Math.min(safePage * pageSize, filteredItems.length)} of {filteredItems.length}
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                <button
                  type="button"
                  className="md-btn md-btn--sm"
                  disabled={safePage <= 1}
                  onClick={() => setPage(1)}
                >
                  «
                </button>
                <button
                  type="button"
                  className="md-btn md-btn--sm"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  ‹
                </button>
                <span className="tabular-nums" style={{ padding: "0 6px" }}>
                  Page {safePage} of {totalPages}
                </span>
                <button
                  type="button"
                  className="md-btn md-btn--sm"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  ›
                </button>
                <button
                  type="button"
                  className="md-btn md-btn--sm"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage(totalPages)}
                >
                  »
                </button>
              </div>
            </div>
          )}
        </div>

        {/* RIGHT 370px HUD SIDEBAR: 3 CONTAINER BOXES */}
        <div className="md-hud-sidebar">
          <div className="md-hud-scroll">
            {/* BOX 1: OUTPUT SETTING */}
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
                        <span className="md-field-hint">Auto-filled</span>
                      </label>
                      <div className="md-path-row">
                        <input
                          type="text"
                          className="md-input"
                          placeholder="Select output directory..."
                          value={outputDir}
                          onChange={(e) =>
                            updateUpscalerJob((prev) => ({ ...prev, outputDir: e.target.value }))
                          }
                        />
                        <button
                          type="button"
                          className="md-btn md-btn--sm md-btn--icon"
                          title="Browse output folder"
                          onClick={() => void handlePickOutput()}
                        >
                          …
                        </button>
                        <button
                          type="button"
                          className="md-btn md-btn--sm md-btn--icon"
                          title="Open output folder"
                          onClick={() => void handleOpenFolder(outputDir)}
                        >
                          ↗
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* BOX 2: AI UPSCALE ENGINE */}
            <div className={`md-hud-section ${openSections.engine ? "is-open" : ""}`}>
              <button
                type="button"
                className="md-hud-section-head"
                onClick={() =>
                  setOpenSections((prev) => ({ ...prev, engine: !prev.engine }))
                }
              >
                <span className="md-hud-section-title">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="4" y="4" width="16" height="16" rx="2" />
                    <rect x="9" y="9" width="6" height="6" />
                  </svg>
                  AI Upscale Engine
                </span>
                <span className="md-hud-chevron">›</span>
              </button>
              <div className="md-hud-collapse">
                <div className="md-hud-body">
                  <div className="md-hud-body-inner">
                    <div className="md-field-group">
                      <span className="md-field-label">AI Model</span>
                      <select
                        className="md-select"
                        disabled={running}
                        value={modelId}
                        onChange={(e) =>
                          updateUpscalerJob((prev) => ({ ...prev, modelId: e.target.value }))
                        }
                      >
                        {MODEL_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                      <span className="md-field-hint">{selectedModelMeta.desc}</span>
                    </div>

                    {/* SCALE FACTOR: 1x · 2x · 3x · 4x HORIZONTAL BUTTONS */}
                    <div className="md-field-group">
                      <span className="md-field-label">
                        <span>Upscale Scale</span>
                        <span style={{ color: "var(--md-accent-bright)", fontWeight: 700 }}>
                          {scaleFactor}x
                        </span>
                      </span>
                      <div className="md-preset-group" role="radiogroup" aria-label="Upscale Scale">
                        {([1, 2, 3, 4] as const).map((factor) => (
                          <button
                            key={factor}
                            type="button"
                            role="radio"
                            aria-checked={scaleFactor === factor}
                            disabled={running}
                            className={`md-preset-btn ${scaleFactor === factor ? "is-active" : ""}`}
                            onClick={() =>
                              updateUpscalerJob((prev) => ({ ...prev, scaleFactor: factor }))
                            }
                          >
                            {factor}x
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* LIVE DIMENSION PREVIEW INFO */}
                    {sampleEstimated.target && (() => {
                      const mp = (sampleEstimated.target.w * sampleEstimated.target.h) / 1_000_000
                      const isMicrostockReady = mp >= 4.0
                      return (
                        <div className="md-size-preview-box tabular-nums">
                          <div className="md-size-preview-row">
                            <span className="md-size-preview-label">
                              {sampleEstimated.isSampleReal ? "Selected / First Image" : "Size Preview"}
                            </span>
                            <span
                              className="md-size-preview-val"
                              style={{
                                maxWidth: 160,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {sampleEstimated.sampleName}
                            </span>
                          </div>
                          <div className="md-size-preview-row">
                            <span className="md-size-preview-label">Original</span>
                            <span className="md-size-preview-val">
                              {sampleEstimated.srcW} × {sampleEstimated.srcH} px
                            </span>
                          </div>
                          <div className="md-size-preview-row">
                            <span className="md-size-preview-label">Output ({scaleFactor}x)</span>
                            <span
                              className="md-size-preview-val"
                              style={{ color: "var(--md-accent-bright)" }}
                            >
                              {sampleEstimated.target.w} × {sampleEstimated.target.h} px ({mp.toFixed(1)} MP)
                            </span>
                          </div>
                          <div className="md-size-preview-row">
                            <span className="md-size-preview-label">Microstock Standard</span>
                            <span
                              style={{
                                fontWeight: 600,
                                color: isMicrostockReady ? "var(--md-green)" : "var(--md-amber)",
                              }}
                            >
                              {isMicrostockReady ? "✓ Ready (≥ 4 MP)" : "< 4 MP (use 3x–4x)"}
                            </span>
                          </div>
                        </div>
                      )
                    })()}
                  </div>
                </div>
              </div>
            </div>

            {/* BOX 3: PIPELINE & OPTIONS */}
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
                  Pipeline &amp; Options
                </span>
                <span className="md-hud-chevron">›</span>
              </button>
              <div className="md-hud-collapse">
                <div className="md-hud-body">
                  <div className="md-hud-body-inner">
                    <div className="md-switch-row">
                      <span>Include Subfolders (Recursive Scan)</span>
                      <button
                        type="button"
                        className={`md-switch ${recursive ? "is-on" : ""}`}
                        disabled={running}
                        onClick={() =>
                          updateUpscalerJob((prev) => ({ ...prev, recursive: !prev.recursive }))
                        }
                      />
                    </div>

                    <div className="md-switch-row">
                      <span>Preserve Folder Structure</span>
                      <button
                        type="button"
                        className={`md-switch ${preserveStructure ? "is-on" : ""}`}
                        disabled={running}
                        onClick={() =>
                          updateUpscalerJob((prev) => ({
                            ...prev,
                            preserveStructure: !prev.preserveStructure,
                          }))
                        }
                      />
                    </div>

                    <div className="md-switch-row">
                      <span>Move / Delete Source Originals</span>
                      <button
                        type="button"
                        className={`md-switch ${moveOriginals ? "is-on" : ""}`}
                        disabled={running}
                        onClick={() => {
                          if (moveOriginals) {
                            updateUpscalerJob((prev) => ({ ...prev, moveOriginals: false }))
                          } else {
                            setConfirmCleanupOpen(true)
                          }
                        }}
                      />
                    </div>

                    {moveOriginals && (
                      <div className="md-inline-warn">
                        <span>⚠</span>
                        <span>
                          Source cleanup active: originals are removed only after each upscaled output file is verified saved.
                        </span>
                      </div>
                    )}

                    <span className="md-field-hint">
                      Format output otomatis: gambar transparan disimpan sebagai{" "}
                      <strong>PNG</strong>, gambar solid disimpan sebagai{" "}
                      <strong>JPG (Quality 95%)</strong> siap upload microstock.
                    </span>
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
            status={running ? "running" : error ? "failed" : "completed"}
            label={
              running
                ? stage === "downloading"
                  ? progress.detail || "Downloading AI model…"
                  : `Upscaling ${progress.current}/${progress.total}`
                : `${items.length} image${items.length === 1 ? "" : "s"} in queue`
            }
          />
          {running && (
            <div className="md-progress-wrap">
              <div className="md-progress-track">
                <div className="md-progress-fill" style={{ width: `${progress.percent}%` }} />
              </div>
              <span className="tabular-nums" style={{ fontSize: 11, color: "var(--md-text-muted)" }}>
                {progress.percent}%
              </span>
            </div>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {!running && retryableCount > 0 && (
            <button
              type="button"
              className="md-btn"
              onClick={() => void handleRetryFailed()}
            >
              Retry Failed ({retryableCount})
            </button>
          )}
          {outputDir.trim() && (
            <button
              type="button"
              className="md-btn md-btn--soft"
              onClick={() => void handleOpenFolder(outputDir)}
            >
              Open Output
            </button>
          )}
          {running ? (
            <button
              type="button"
              className="md-btn md-btn--danger"
              onClick={() => void handleCancel()}
            >
              Stop Upscale
            </button>
          ) : (
            <button
              type="button"
              className="md-btn md-btn--accent"
              disabled={items.length === 0}
              onClick={() => void handleStart()}
            >
              <svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13">
                <polygon points="5 3 19 12 5 21 5 3" />
              </svg>
              <span>
                {selectedIds.size > 0
                  ? `Upscale Selected (${selectedIds.size})`
                  : "Start Upscale"}
              </span>
            </button>
          )}
        </div>
      </footer>

      {/* DOUBLE-CLICK IMAGE PREVIEW MODAL */}
      {activePreviewItem && (
        <div className="md-modal-backdrop" onClick={() => setPreviewItem(null)}>
          <div
            className="md-modal-dialog md-modal-dialog--narrow"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="md-modal-head">
              <div style={{ minWidth: 0 }}>
                <strong style={{ fontSize: 14 }}>{activePreviewItem.fileName}</strong>
                <div className="md-field-hint mono" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {activePreviewItem.outputPath || activePreviewItem.path}
                </div>
              </div>
              <button
                type="button"
                className="md-btn md-btn--sm md-btn--ghost"
                onClick={() => setPreviewItem(null)}
              >
                ✕
              </button>
            </div>
            <div className="md-modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div className="md-preview-box">
                <ImageThumb sourcePath={activePreviewItem.path} thumbnails={thumbnails} />
              </div>
              <div className="md-settings-panel" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 6 }}>
                <div className="md-switch-row">
                  <span>Status</span>
                  <StatusBadge status={activePreviewItem.status} />
                </div>
                <div className="md-switch-row">
                  <span>Original Size</span>
                  <span className="mono tabular-nums" style={{ fontSize: 11.5 }}>
                    {activePreviewItem.width} × {activePreviewItem.height} px ·{" "}
                    {formatByteSize(activePreviewItem.fileSize)}
                  </span>
                </div>
                {activePreviewItem.outputWidth && activePreviewItem.outputHeight && (
                  <div className="md-switch-row">
                    <span>Upscaled Output</span>
                    <span
                      className="mono tabular-nums"
                      style={{ fontSize: 11.5, color: "var(--md-accent-bright)", fontWeight: 600 }}
                    >
                      {activePreviewItem.outputWidth} × {activePreviewItem.outputHeight} px
                      {activePreviewItem.outputSize
                        ? ` · ${formatByteSize(activePreviewItem.outputSize)}`
                        : ""}
                    </span>
                  </div>
                )}
                {activePreviewItem.error && (
                  <div style={{ color: "var(--md-red)", fontSize: 11.5 }}>
                    {activePreviewItem.error}
                  </div>
                )}
              </div>
            </div>
            <div className="md-modal-foot">
              <button
                type="button"
                className="md-btn md-btn--soft"
                onClick={() =>
                  void handleOpenFolder(
                    outputDir || activePreviewItem.path.replace(/[\\/][^\\/]+$/, "")
                  )
                }
              >
                Open Output Folder
              </button>
              <button
                type="button"
                className="md-btn"
                onClick={() => setPreviewItem(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CONFIRM DESTRUCTIVE SOURCE CLEANUP MODAL */}
      {confirmCleanupOpen && (
        <div className="md-modal-backdrop" onClick={() => setConfirmCleanupOpen(false)}>
          <div
            className="md-modal-dialog md-modal-dialog--narrow"
            style={{ maxWidth: 460 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="md-modal-head">
              <strong style={{ fontSize: 14 }}>Enable Source Originals Cleanup?</strong>
              <button
                type="button"
                className="md-btn md-btn--sm md-btn--ghost"
                onClick={() => setConfirmCleanupOpen(false)}
              >
                ✕
              </button>
            </div>
            <div
              className="md-modal-body"
              style={{ fontSize: 12.5, color: "var(--md-text-secondary)", lineHeight: 1.5 }}
            >
              Original source images will be permanently removed right after each upscaled output file is verified saved on disk. Deletion is skipped if you click Stop.
            </div>
            <div className="md-modal-foot">
              <div />
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="md-btn"
                  onClick={() => setConfirmCleanupOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="md-btn md-btn--danger"
                  onClick={() => {
                    updateUpscalerJob((prev) => ({ ...prev, moveOriginals: true }))
                    setConfirmCleanupOpen(false)
                  }}
                >
                  Enable Cleanup
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TOASTS */}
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
