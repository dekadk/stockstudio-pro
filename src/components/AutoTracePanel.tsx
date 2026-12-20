// =============================================================================
// StockStudio Pro — Auto-Trace Studio Panel (PNG/JPG/WEBP → Microstock EPS)
//
// Engine-agnostic Split Studio HUD matching Metadata, Upscaler, Remove BG, and
// Vector Optimizer 1:1. Includes interactive Before (Full-Res Raster) ⇄ After
// (True Vector viewBox Camera + Retina Anchor Nodes) Compare Modal with
// Scroll Zoom (100%–2000%), Drag Pan, and Wireframe-on-Original inspection.
// =============================================================================

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { invoke } from "@tauri-apps/api/core"
import { getCurrentWebview } from "@tauri-apps/api/webview"
import { useFitLayout } from "../hooks/use-fit-layout"
import {
  type AutoTraceMode,
  type AutoTraceQueueItem,
  type ColorMergePreset,
  updateAutoTraceJob,
  useToolJobs,
  type VectorOptimizeStats,
} from "../services/tool-job-store"
import { formatByteSize } from "../services/metadata-store"

interface AutoTraceItemMeta {
  path: string
  file_name: string
  extension: string
  width: number
  height: number
  file_size: number
}

interface AutoTraceScanResult {
  files: string[]
  items?: AutoTraceItemMeta[]
  total: number
  default_output_dir: string | null
}

interface AutoTraceAuditPreview {
  file_name: string
  before_data_url: string
  before_width: number
  before_height: number
  after_svg: string
  after_viewbox?: [number, number]
  after_nodes?: [number, number][]
  align_box?: [number, number, number, number]
  stats: VectorOptimizeStats
}

interface ToastMessage {
  id: string
  text: string
  tone: "info" | "success" | "error"
}

type TraceVisMode = "vector-nodes" | "wireframe" | "overlay-orig" | "clean"
type TraceCompareLayout = "split" | "side-by-side" | "after"

const AUTO_TRACE_MODES: ReadonlyArray<{
  id: AutoTraceMode
  label: string
  desc: string
}> = [
  {
    id: "logo-mascot",
    label: "Logo / Mascot",
    desc: "Clean flat shapes, sharp corners, up to 32 colors, and Layer 0 solid background.",
  },
  {
    id: "illustration",
    label: "Flat Illustration",
    desc: "Higher detail & up to 48 palette colors for richer editorial illustrations.",
  },
  {
    id: "line-art",
    label: "Line Art",
    desc: "High-contrast 2-color monochrome silhouette & ink tracing with outer BG removed.",
  },
  {
    id: "pattern",
    label: "Seamless Pattern",
    desc: "Toroidal wrap-safe tracing that locks tile edges for seamless microstock repeats.",
  },
]

const COLOR_MERGE_OPTIONS: ReadonlyArray<{
  id: ColorMergePreset
  label: string
  desc: string
}> = [
  { id: "smart", label: "Smart", desc: "ΔE₀₀ 5.5 — merges visually indistinguishable shades safely." },
  { id: "medium", label: "Medium", desc: "ΔE₀₀ 8.5 — smooths subtle raster shading into flat fills." },
  { id: "strong", label: "Strong", desc: "ΔE₀₀ 12.5 — aggressively simplifies into a minimal flat palette." },
]

const TRACER_ENGINES: ReadonlyArray<{ id: string; label: string; desc: string }> = [
  {
    id: "subpixel-local",
    label: "Sub-Pixel Geometric + TraceDraw (Local)",
    desc: "100% offline local engine with sub-pixel curve fitting & 8-step EPS-10 curator.",
  },
]

function StatusBadge({ status, label }: { status: string; label?: string }) {
  const s = (status || "").toLowerCase()
  let tone = ""
  let fallback = status || "Queued"
  if (s === "running") {
    tone = "md-status-badge--running"
    fallback = "Tracing…"
  } else if (s === "completed") {
    tone = "md-status-badge--green"
    fallback = "Traced"
  } else if (s === "skipped") {
    tone = "md-status-badge--amber"
    fallback = "Skipped"
  } else if (s === "failed") {
    tone = "md-status-badge--red"
    fallback = "Failed"
  } else if (s === "cancelled") {
    tone = "md-status-badge--amber"
    fallback = "Cancelled"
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

function scanResultToQueueItems(res: AutoTraceScanResult): AutoTraceQueueItem[] {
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
      version: 0,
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
      version: 0,
    }
  })
}

function RasterThumb({
  filePath,
  cache,
  onRequestLoad,
}: {
  filePath: string
  cache: Record<string, string>
  onRequestLoad: (path: string) => void
}) {
  const src = cache[filePath]
  useEffect(() => {
    if (!src && filePath) {
      onRequestLoad(filePath)
    }
  }, [src, filePath, onRequestLoad])

  if (src) {
    return <img src={src} alt="" loading="lazy" />
  }
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <path d="m21 15-5-5L5 21" />
    </svg>
  )
}

export default function AutoTracePanel() {
  const { autoTrace: job } = useToolJobs()
  const {
    items,
    inputDir,
    outputDir,
    mode,
    colorMerge,
    tracerEngine,
    removeBg,
    aiEnhance,
    recursive,
    preserveStructure,
    overwriteExisting,
    moveOriginals,
    running,
    progress,
    summary,
    error,
  } = job

  const [isDragOver, setIsDragOver] = useState(false)
  const [viewMode, setViewMode] = useState<"list" | "grid">("grid")
  const [search, setSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState("")
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [page, setPage] = useState(1)
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null)
  const fit = useFitLayout(stageEl, viewMode, 66, setPage)
  const pageSize = fit.pageSize
  const [previewItemId, setPreviewItemId] = useState<string | null>(null)
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  const [confirmCleanupOpen, setConfirmCleanupOpen] = useState(false)

  // Fast thumbnail cache via existing native RGBA preview command
  const [thumbCache, setThumbCache] = useState<Record<string, string>>({})
  const inflightThumbsRef = useRef<Set<string>>(new Set())

  const [openSections, setOpenSections] = useState({
    output: true,
    engine: true,
    palette: true,
    pipeline: false,
  })

  const runningRef = useRef(running)
  runningRef.current = running
  const recursiveRef = useRef(recursive)
  recursiveRef.current = recursive

  const pushToast = useCallback((text: string, tone: ToastMessage["tone"] = "info") => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    setToasts((prev) => [...prev.slice(-3), { id, text, tone }])
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 3400)
  }, [])

  const requestThumb = useCallback((path: string) => {
    if (!path || inflightThumbsRef.current.has(path)) return
    inflightThumbsRef.current.add(path)
    void invoke<string>("get_bg_remover_preview_data_url", { path, maxEdge: 380 })
      .then((dataUrl) => {
        if (dataUrl) {
          setThumbCache((prev) => ({ ...prev, [path]: dataUrl }))
        }
      })
      .catch(() => {})
      .finally(() => {
        inflightThumbsRef.current.delete(path)
      })
  }, [])

  const mergeIncomingItems = useCallback(
    (res: AutoTraceScanResult, nextInputDir: string | null, replaceExisting: boolean) => {
      const incoming = scanResultToQueueItems(res)
      updateAutoTraceJob((prev) => {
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
          inputDir: replaceExisting ? nextInputDir : prev.inputDir ?? nextInputDir,
          sourceLabel:
            merged.length === 1
              ? merged[0].fileName
              : `${merged.length} image${merged.length === 1 ? "" : "s"}`,
          outputDir: prev.outputDir.trim()
            ? prev.outputDir
            : res.default_output_dir || prev.outputDir,
          error: null,
          summary: null,
        }
      })
    },
    []
  )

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
          void invoke<AutoTraceScanResult>("resolve_dropped_auto_trace_paths", {
            paths: droppedPaths,
            recursive: recursiveRef.current,
          })
            .then((res) => {
              if (!mounted) return
              if (res.total === 0) {
                pushToast("No supported images (.png, .jpg, .webp) found.", "error")
                return
              }
              mergeIncomingItems(res, null, false)
              pushToast(`Added ${res.total} image${res.total === 1 ? "" : "s"} to queue`, "success")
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
  }, [mergeIncomingItems, pushToast])

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase()
    return items.filter((it) => {
      if (statusFilter && it.status !== statusFilter) return false
      if (q && !it.fileName.toLowerCase().includes(q) && !it.path.toLowerCase().includes(q)) {
        return false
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
    if (!statusFilter) return items.filter((i) => i.status !== "running").length
    return items.filter((i) => i.status === statusFilter && i.status !== "running").length
  }, [items, statusFilter])

  const retryableCount = useMemo(
    () => items.filter((i) => i.status === "failed" || i.status === "cancelled").length,
    [items]
  )

  const toggleSelection = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleSelectMode = (nextMode: AutoTraceMode) => {
    if (running || nextMode === mode) return
    updateAutoTraceJob((prev) => ({
      ...prev,
      mode: nextMode,
      removeBg:
        nextMode === "line-art"
          ? true
          : nextMode === "pattern"
          ? false
          : prev.mode === "line-art"
          ? false
          : prev.removeBg,
      error: null,
    }))
  }

  const handleAddFiles = async () => {
    try {
      const res = await invoke<AutoTraceScanResult>("pick_auto_trace_files")
      if (res.total === 0) return
      mergeIncomingItems(res, null, false)
      pushToast(`Added ${res.total} image${res.total === 1 ? "" : "s"}`, "success")
    } catch (err) {
      pushToast(typeof err === "string" ? err : "Unable to select images.", "error")
    }
  }

  const handleLoadFolder = async () => {
    try {
      const folder = await invoke<string | null>("pick_converter_folder", {
        title: "Select Folder with Images to Auto-Trace",
      })
      if (!folder) return
      const res = await invoke<AutoTraceScanResult>("scan_auto_trace_images", {
        inputDir: folder,
        recursive,
      })
      if (res.total === 0) {
        pushToast("No supported images (.png, .jpg, .webp) found in that folder.", "error")
        return
      }
      mergeIncomingItems(res, folder, true)
      setSelectedIds(new Set())
      setPage(1)
      pushToast(`Loaded ${res.total} image${res.total === 1 ? "" : "s"}`, "success")
    } catch (err) {
      pushToast(typeof err === "string" ? err : "Unable to scan folder.", "error")
    }
  }

  const handlePickOutput = async () => {
    try {
      const folder = await invoke<string | null>("pick_converter_folder", {
        title: "Select EPS Output Folder",
      })
      if (folder) {
        updateAutoTraceJob((prev) => ({ ...prev, outputDir: folder }))
      }
    } catch {}
  }

  const handleOpenFolder = async (targetPath: string) => {
    const trimmed = targetPath.trim()
    if (!trimmed) {
      pushToast("Output folder is not set yet.", "error")
      return
    }
    try {
      await invoke("open_converter_folder", { path: trimmed })
    } catch (err) {
      pushToast(typeof err === "string" ? err : "Unable to open folder.", "error")
    }
  }

  const handleRemoveSelected = () => {
    if (selectedIds.size === 0 || running) return
    const removed = selectedIds.size
    updateAutoTraceJob((prev) => {
      const next = prev.items.filter((it) => !selectedIds.has(it.id))
      return {
        ...prev,
        items: next,
        selectedFiles: next.map((i) => i.path),
        inputDir: next.length === 0 ? null : prev.inputDir,
      }
    })
    setSelectedIds(new Set())
    pushToast(`Removed ${removed} item${removed === 1 ? "" : "s"}`, "info")
  }

  const handleClearByStatus = () => {
    if (running || statusClearableCount === 0) return
    const label = statusFilter || "all"
    updateAutoTraceJob((prev) => {
      const next = prev.items.filter((it) => {
        if (it.status === "running") return true
        if (!statusFilter) return false
        return it.status !== statusFilter
      })
      return {
        ...prev,
        items: next,
        selectedFiles: next.map((i) => i.path),
        inputDir: next.length === 0 ? null : prev.inputDir,
        summary: next.length === 0 ? null : prev.summary,
        error: null,
      }
    })
    setSelectedIds(new Set())
    pushToast(`Cleared ${statusClearableCount} ${label} item(s)`, "info")
  }

  const launchTraceForItems = async (targets: AutoTraceQueueItem[]) => {
    if (targets.length === 0 || running) return
    const targetPaths = targets.map((t) => t.path)
    const targetSet = new Set(targets.map((t) => t.id))
    updateAutoTraceJob((prev) => ({
      ...prev,
      error: null,
      summary: null,
      items: prev.items.map((it) =>
        targetSet.has(it.id)
          ? { ...it, status: "queued", message: "Queued", error: null }
          : it
      ),
      progress: { current: 0, total: targetPaths.length, fileName: "" },
    }))
    try {
      const res = await invoke<{ total_files: number; output_dir: string }>(
        "start_auto_trace_batch",
        {
          request: {
            files: targetPaths,
            input_dir: inputDir,
            output_dir: outputDir,
            mode,
            color_merge: colorMerge,
            tracer_engine: tracerEngine,
            remove_bg: mode === "pattern" ? false : removeBg,
            ai_enhance: aiEnhance,
            recursive,
            min_size_pt: 2100,
            overwrite_existing: overwriteExisting,
            preserve_structure: preserveStructure,
            move_originals: moveOriginals,
          },
        }
      )
      updateAutoTraceJob((prev) => ({
        ...prev,
        outputDir: res.output_dir,
        running: true,
        progress: { current: 0, total: res.total_files, fileName: "" },
      }))
    } catch (err) {
      const msg = typeof err === "string" ? err : "Auto-trace failed to start."
      updateAutoTraceJob((prev) => ({ ...prev, running: false, error: msg }))
      pushToast(msg, "error")
    }
  }

  const handleStart = async () => {
    if (items.length === 0) {
      pushToast("Add images or load a folder first.", "error")
      return
    }
    const chosen =
      selectedIds.size > 0
        ? items.filter((i) => selectedIds.has(i.id))
        : items.filter((i) => i.status !== "completed")
    const targets = chosen.length > 0 ? chosen : items
    await launchTraceForItems(targets)
  }

  const handleRetryFailed = async () => {
    const failedItems = items.filter(
      (it) => it.status === "failed" || it.status === "cancelled"
    )
    await launchTraceForItems(failedItems)
  }

  const handleCancel = async () => {
    try {
      await invoke("cancel_auto_trace_batch")
      pushToast("Stopping after current image…", "info")
    } catch {}
  }

  const percent =
    progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0
  const displayError = error || summary?.last_error || null
  const activeModeMeta = AUTO_TRACE_MODES.find((m) => m.id === mode) ?? AUTO_TRACE_MODES[0]
  const activeMergeMeta =
    COLOR_MERGE_OPTIONS.find((m) => m.id === colorMerge) ?? COLOR_MERGE_OPTIONS[0]
  const activeEngineMeta =
    TRACER_ENGINES.find((e) => e.id === tracerEngine) ?? TRACER_ENGINES[0]

  const previewIndex = useMemo(() => {
    if (!previewItemId) return -1
    return filteredItems.findIndex((i) => i.id === previewItemId)
  }, [previewItemId, filteredItems])

  const activePreviewItem = previewIndex >= 0 ? filteredItems[previewIndex] : null

  return (
    <div className="md-shell">
      <div className="md-workspace-layout">
        {/* LEFT STAGE: TOOLBAR + QUEUE LIST/GRID + PAGINATION */}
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
                style={{ width: 116, height: 27 }}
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
                    <path d="m15 4 5 5L8 21l-5-5L15 4Z" />
                    <path d="m12 7 5 5" />
                    <path d="M5 3v3M3.5 4.5h3" />
                  </svg>
                </div>
                <div className="md-empty-title">
                  {items.length === 0
                    ? "Drop raster images or folder to Auto-Trace"
                    : "No images match the active filter"}
                </div>
                <div className="md-empty-sub">
                  Converts <strong>.png, .jpg, .webp</strong> into clean{" "}
                  <strong>2100 pt Microstock EPS-10</strong> vectors. Click any item to compare{" "}
                  <strong>Raster Before ⇄ Vector After</strong> with live nodes &amp; 2000% zoom.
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

                return (
                  <div
                    key={item.id}
                    className={`md-queue-row ${isRunning ? "is-running" : ""} ${
                      isSelected ? "is-selected" : ""
                    }`}
                    onClick={() => toggleSelection(item.id)}
                    onDoubleClick={() => setPreviewItemId(item.id)}
                  >
                    <RowBorderGlow />
                    <input
                      type="checkbox"
                      className="md-checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelection(item.id)}
                      onClick={(e) => e.stopPropagation()}
                    />
                    <div className="md-thumb-box md-checkerboard is-transparent">
                      <RasterThumb
                        filePath={item.path}
                        cache={thumbCache}
                        onRequestLoad={requestThumb}
                      />
                    </div>
                    <div className="md-row-info">
                      <div className="md-row-name">{item.fileName}</div>
                      <div className="md-row-path tabular-nums">
                        {item.error
                          ? item.error
                          : item.stats
                          ? `${item.stats.nodes_after.toLocaleString()} nodes · ${
                              item.stats.shapes_after
                            } obj · ${item.stats.colors_count} colors · ${Math.round(
                              item.stats.width_pt
                            )}×${Math.round(item.stats.height_pt)} pt${
                              item.outputSize ? ` · EPS ${formatByteSize(item.outputSize)}` : ""
                            }`
                          : item.width > 0
                          ? `${item.width}×${item.height} px · ${formatByteSize(item.fileSize)}`
                          : item.path}
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <button
                        type="button"
                        className="md-btn md-btn--sm md-btn--soft"
                        onClick={(e) => {
                          e.stopPropagation()
                          setPreviewItemId(item.id)
                        }}
                      >
                        Preview Trace
                      </button>
                      <StatusBadge
                        status={item.status}
                        label={item.status === "completed" ? "EPS Ready" : undefined}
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

                  return (
                    <div
                      key={item.id}
                      className={`md-grid-card ${isRunning ? "is-running" : ""} ${
                        isSelected ? "is-selected" : ""
                      }`}
                      onClick={() => setPreviewItemId(item.id)}
                      onDoubleClick={() => setPreviewItemId(item.id)}
                    >
                      <RowBorderGlow />
                      <div className="md-grid-thumb md-checkerboard is-transparent">
                        <RasterThumb
                          filePath={item.path}
                          cache={thumbCache}
                          onRequestLoad={requestThumb}
                        />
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
                          <StatusBadge
                            status={item.status}
                            label={item.status === "completed" ? "EPS Ready" : undefined}
                          />
                        </span>
                      </div>
                      <div className="md-grid-body">
                        <div className="md-grid-title">{item.fileName}</div>
                        <div className="md-grid-sub tabular-nums">
                          {item.error
                            ? item.error
                            : item.stats
                            ? `${item.stats.nodes_after.toLocaleString()} nodes · ${
                                item.stats.colors_count
                              } colors · ${item.stats.shapes_after} obj`
                            : item.width > 0
                            ? `${item.width}×${item.height} px · Click to preview trace`
                            : `Click to preview trace · ${formatByteSize(item.fileSize)}`}
                        </div>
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

        {/* RIGHT 370px HUD SIDEBAR: 4 CONTAINER BOXES */}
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
                        <span className="md-field-hint">2100 pt EPS-10</span>
                      </label>
                      <div className="md-path-row">
                        <input
                          type="text"
                          className="md-input"
                          placeholder="Select output directory..."
                          value={outputDir}
                          disabled={running}
                          onChange={(e) =>
                            updateAutoTraceJob((prev) => ({ ...prev, outputDir: e.target.value }))
                          }
                        />
                        <button
                          type="button"
                          className="md-btn md-btn--sm md-btn--icon"
                          title="Browse output folder"
                          disabled={running}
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

            {/* BOX 2: TRACE MODE & ENGINE */}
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
                    <path d="m15 4 5 5L8 21l-5-5L15 4Z" />
                    <path d="m12 7 5 5" />
                  </svg>
                  Trace Mode &amp; Engine
                </span>
                <span className="md-hud-chevron">›</span>
              </button>
              <div className="md-hud-collapse">
                <div className="md-hud-body">
                  <div className="md-hud-body-inner">
                    <div className="md-field-group">
                      <span className="md-field-label">Artwork Preset</span>
                      <div
                        className="md-preset-group"
                        style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}
                      >
                        {AUTO_TRACE_MODES.map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            disabled={running}
                            className={`md-preset-btn ${mode === m.id ? "is-active" : ""}`}
                            onClick={() => handleSelectMode(m.id)}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                      <span className="md-field-hint">{activeModeMeta.desc}</span>
                    </div>

                    <div className="md-field-group">
                      <span className="md-field-label">Vectorization Engine</span>
                      <select
                        className="md-select"
                        disabled={running}
                        value={tracerEngine}
                        onChange={(e) =>
                          updateAutoTraceJob((prev) => ({
                            ...prev,
                            tracerEngine: e.target.value,
                          }))
                        }
                      >
                        {TRACER_ENGINES.map((eng) => (
                          <option key={eng.id} value={eng.id}>
                            {eng.label}
                          </option>
                        ))}
                      </select>
                      <span className="md-field-hint">{activeEngineMeta.desc}</span>
                    </div>

                    <div className="md-switch-row">
                      <span>AI Illustration Cleaner (GPU)</span>
                      <button
                        type="button"
                        className={`md-switch ${aiEnhance ? "is-on" : ""}`}
                        disabled={running}
                        onClick={() =>
                          updateAutoTraceJob((prev) => ({ ...prev, aiEnhance: !prev.aiEnhance }))
                        }
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* BOX 3: PALETTE & BACKGROUND */}
            <div className={`md-hud-section ${openSections.palette ? "is-open" : ""}`}>
              <button
                type="button"
                className="md-hud-section-head"
                onClick={() =>
                  setOpenSections((prev) => ({ ...prev, palette: !prev.palette }))
                }
              >
                <span className="md-hud-section-title">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z" />
                  </svg>
                  Palette &amp; Background
                </span>
                <span className="md-hud-chevron">›</span>
              </button>
              <div className="md-hud-collapse">
                <div className="md-hud-body">
                  <div className="md-hud-body-inner">
                    {mode !== "line-art" && (
                      <div className="md-field-group">
                        <span className="md-field-label">Color Merge (CIEDE2000)</span>
                        <div
                          className="md-preset-group"
                          style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}
                        >
                          {COLOR_MERGE_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              disabled={running}
                              className={`md-preset-btn ${
                                colorMerge === opt.id ? "is-active" : ""
                              }`}
                              onClick={() =>
                                updateAutoTraceJob((prev) => ({ ...prev, colorMerge: opt.id }))
                              }
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                        <span className="md-field-hint">{activeMergeMeta.desc}</span>
                      </div>
                    )}

                    {mode !== "pattern" ? (
                      <div className="md-field-group">
                        <span className="md-field-label">Background Handling</span>
                        <div
                          className="md-preset-group"
                          style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}
                        >
                          <button
                            type="button"
                            disabled={running}
                            className={`md-preset-btn ${!removeBg ? "is-active" : ""}`}
                            onClick={() =>
                              updateAutoTraceJob((prev) => ({ ...prev, removeBg: false }))
                            }
                          >
                            Keep Solid BG
                          </button>
                          <button
                            type="button"
                            disabled={running}
                            className={`md-preset-btn ${removeBg ? "is-active" : ""}`}
                            onClick={() =>
                              updateAutoTraceJob((prev) => ({ ...prev, removeBg: true }))
                            }
                          >
                            Remove Outer BG
                          </button>
                        </div>
                        <span className="md-field-hint">
                          {removeBg
                            ? "Strips outer background color to output an isolated transparent vector."
                            : "Preserves a clean 4-node solid Layer 0 background for full-bleed EPS."}
                        </span>
                      </div>
                    ) : (
                      <div className="md-field-hint">
                        Seamless Pattern mode automatically preserves the full tile background so
                        repeat borders stay locked.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* BOX 4: PIPELINE & OPTIONS */}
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
                          updateAutoTraceJob((prev) => ({ ...prev, recursive: !prev.recursive }))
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
                          updateAutoTraceJob((prev) => ({
                            ...prev,
                            preserveStructure: !prev.preserveStructure,
                          }))
                        }
                      />
                    </div>
                    <div className="md-switch-row">
                      <span>Overwrite Existing EPS</span>
                      <button
                        type="button"
                        className={`md-switch ${overwriteExisting ? "is-on" : ""}`}
                        disabled={running}
                        onClick={() =>
                          updateAutoTraceJob((prev) => ({
                            ...prev,
                            overwriteExisting: !prev.overwriteExisting,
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
                            updateAutoTraceJob((prev) => ({ ...prev, moveOriginals: false }))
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
                          Source cleanup active: original raster images are removed only after each
                          EPS-10 file is verified saved.
                        </span>
                      </div>
                    )}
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
            status={running ? "running" : displayError ? "failed" : "completed"}
            label={
              running
                ? `Tracing ${progress.current}/${progress.total}${
                    progress.fileName ? ` · ${progress.fileName}` : ""
                  }`
                : displayError
                ? displayError
                : summary && summary.succeeded > 0
                ? `${summary.succeeded} traced · ${(summary.nodes_after ?? 0).toLocaleString()} nodes · ${
                    summary.colors_after ?? 0
                  } colors`
                : `${items.length} image${items.length === 1 ? "" : "s"} in queue`
            }
          />
          {running && (
            <div className="md-progress-wrap">
              <div className="md-progress-track">
                <div className="md-progress-fill" style={{ width: `${percent}%` }} />
              </div>
              <span className="tabular-nums" style={{ fontSize: 11, color: "var(--md-text-muted)" }}>
                {percent}%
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
          {filteredItems.length > 0 && (
            <button
              type="button"
              className="md-btn"
              onClick={() => setPreviewItemId(filteredItems[0].id)}
            >
              Preview Trace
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
              Stop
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
                  ? `Auto-Trace (${selectedIds.size})`
                  : "Start Auto-Trace"}
              </span>
            </button>
          )}
        </div>
      </footer>

      {/* RASTER BEFORE ⇄ VECTOR AFTER COMPARE & NODE ZOOM MODAL */}
      {activePreviewItem && (
        <AutoTraceCompareModal
          item={activePreviewItem}
          index={previewIndex}
          total={filteredItems.length}
          mode={mode}
          colorMerge={colorMerge}
          tracerEngine={tracerEngine}
          removeBg={mode === "pattern" ? false : removeBg}
          aiEnhance={aiEnhance}
          running={running}
          onPrev={() => {
            if (filteredItems.length <= 1) return
            const nextIdx = previewIndex > 0 ? previewIndex - 1 : filteredItems.length - 1
            setPreviewItemId(filteredItems[nextIdx].id)
          }}
          onNext={() => {
            if (filteredItems.length <= 1) return
            const nextIdx = (previewIndex + 1) % filteredItems.length
            setPreviewItemId(filteredItems[nextIdx].id)
          }}
          onRetrace={() => void launchTraceForItems([activePreviewItem])}
          onOpenOutput={() =>
            void handleOpenFolder(
              outputDir || activePreviewItem.path.replace(/[\\/][^\\/]+$/, "")
            )
          }
          onClose={() => setPreviewItemId(null)}
        />
      )}

      {/* DELETE ORIGINALS CONFIRMATION MODAL */}
      {confirmCleanupOpen && (
        <div className="md-modal-backdrop" onClick={() => setConfirmCleanupOpen(false)}>
          <div
            className="md-modal-dialog"
            style={{ maxWidth: 440 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="md-modal-head">
              <strong>Delete Source Raster Originals?</strong>
              <button
                type="button"
                className="md-btn md-btn--sm md-btn--ghost"
                onClick={() => setConfirmCleanupOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="md-modal-body" style={{ fontSize: 13, lineHeight: 1.55 }}>
              Enabling this option permanently removes each source raster image after its traced{" "}
              <code>.eps</code> vector is verified saved. Keep this OFF if you want to retain your
              original images.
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
                    updateAutoTraceJob((prev) => ({ ...prev, moveOriginals: true }))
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

/* =============================================================================
   Subcomponent: Synchronized Full-Res Raster Camera Canvas (Before Layer)
   ============================================================================= */

type CameraSubscriber = (zoom: number, panX: number, panY: number) => void

function parseSvgViewBox(svgEl: SVGSVGElement | null, fallback?: [number, number]) {
  if (svgEl) {
    const raw = svgEl.getAttribute("viewBox")
    if (raw) {
      const nums = raw
        .trim()
        .split(/[\s,]+/)
        .map(Number)
      if (nums.length === 4 && nums.every((n) => Number.isFinite(n)) && nums[2] > 0 && nums[3] > 0) {
        return { minX: nums[0], minY: nums[1], width: nums[2], height: nums[3] }
      }
    }
  }
  return {
    minX: 0,
    minY: 0,
    width: Math.max(1e-3, fallback?.[0] ?? 100),
    height: Math.max(1e-3, fallback?.[1] ?? 100),
  }
}

function RasterCameraPane({
  dataUrl,
  imgWidth,
  imgHeight,
  opacity = 1,
  getCamera,
  subscribeCamera,
}: {
  dataUrl: string
  imgWidth: number
  imgHeight: number
  opacity?: number
  getCamera: () => { zoom: number; x: number; y: number }
  subscribeCamera: (fn: CameraSubscriber) => () => void
}) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const dimsRef = useRef({ w: Math.max(1, imgWidth), h: Math.max(1, imgHeight), opacity })
  dimsRef.current = { w: Math.max(1, imgWidth), h: Math.max(1, imgHeight), opacity }

  const redraw = useCallback((zoom: number, panX: number, panY: number) => {
    const host = hostRef.current
    const canvas = canvasRef.current
    const img = imgRef.current
    if (!host || !canvas) return
    const cw = host.clientWidth
    const ch = host.clientHeight
    if (cw <= 0 || ch <= 0) return

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const targetW = Math.max(1, Math.round(cw * dpr))
    const targetH = Math.max(1, Math.round(ch * dpr))
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW
      canvas.height = targetH
    }
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, cw, ch)
    if (!img || !img.complete || img.naturalWidth === 0) return

    const origW = dimsRef.current.w || img.naturalWidth
    const origH = dimsRef.current.h || img.naturalHeight
    const pad = 24
    const baseScale = Math.min(
      Math.max(1, cw - pad) / origW,
      Math.max(1, ch - pad) / origH
    )
    const scale = baseScale * zoom
    const drawW = origW * scale
    const drawH = origH * scale
    const left = cw * 0.5 + panX - drawW * 0.5
    const top = ch * 0.5 + panY - drawH * 0.5

    // Show authentic raster pixels when zoomed >= 400% so pixel vs vector contrast is crystal clear
    ctx.imageSmoothingEnabled = zoom < 4
    ctx.globalAlpha = dimsRef.current.opacity
    ctx.drawImage(img, left, top, drawW, drawH)
    ctx.globalAlpha = 1
  }, [])

  useEffect(() => {
    const img = new Image()
    img.onload = () => {
      imgRef.current = img
      const cam = getCamera()
      redraw(cam.zoom, cam.x, cam.y)
    }
    img.src = dataUrl
    return () => {
      img.onload = null
    }
  }, [dataUrl, getCamera, redraw])

  useEffect(() => {
    const cam = getCamera()
    redraw(cam.zoom, cam.x, cam.y)
  }, [opacity, getCamera, redraw])

  useEffect(() => {
    const unsub = subscribeCamera(redraw)
    const host = hostRef.current
    if (!host || typeof ResizeObserver === "undefined") return unsub
    const ro = new ResizeObserver(() => {
      const cam = getCamera()
      redraw(cam.zoom, cam.x, cam.y)
    })
    ro.observe(host)
    return () => {
      unsub()
      ro.disconnect()
    }
  }, [subscribeCamera, getCamera, redraw])

  return (
    <div ref={hostRef} className="md-vector-svg-host">
      <canvas ref={canvasRef} className="md-vector-node-canvas" />
    </div>
  )
}

/* =============================================================================
   Subcomponent: Aligned True-Vector Camera Pane (After Layer + Retina Nodes)
   ============================================================================= */

function TracedVectorCameraPane({
  svgHtml,
  nodes,
  viewbox,
  origWidth,
  origHeight,
  alignBox,
  visMode,
  getCamera,
  subscribeCamera,
}: {
  svgHtml: string
  nodes?: [number, number][]
  viewbox?: [number, number]
  origWidth: number
  origHeight: number
  alignBox?: [number, number, number, number]
  visMode: TraceVisMode
  getCamera: () => { zoom: number; x: number; y: number }
  subscribeCamera: (fn: CameraSubscriber) => () => void
}) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const artWrapRef = useRef<HTMLDivElement | null>(null)
  const svgElRef = useRef<SVGSVGElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const vbMetaRef = useRef({
    minX: 0,
    minY: 0,
    width: Math.max(1e-3, viewbox?.[0] ?? 100),
    height: Math.max(1e-3, viewbox?.[1] ?? 100),
  })

  const showNodes = visMode !== "clean" && Boolean(nodes && nodes.length > 0)
  const stateRef = useRef({
    showNodes,
    nodes,
    origW: Math.max(1, origWidth),
    origH: Math.max(1, origHeight),
    align: alignBox ?? [0, 0, 1, 1],
  })
  stateRef.current = {
    showNodes,
    nodes,
    origW: Math.max(1, origWidth),
    origH: Math.max(1, origHeight),
    align: alignBox ?? [0, 0, 1, 1],
  }

  const redrawCamera = useCallback((zoom: number, panX: number, panY: number) => {
    const host = hostRef.current
    if (!host) return
    const cw = host.clientWidth
    const ch = host.clientHeight
    if (cw <= 0 || ch <= 0) return

    const { origW, origH, align } = stateRef.current
    const [ax, ay, aw, ah] = align
    const { minX, minY, width: docW, height: docH } = vbMetaRef.current

    // Match the exact screen-space frame of the original raster image,
    // then map the traced vector into its exact normalized align_box [ax, ay, aw, ah]
    const pad = 24
    const baseImgScale = Math.min(
      Math.max(1, cw - pad) / origW,
      Math.max(1, ch - pad) / origH
    )
    const imgScale = baseImgScale * zoom
    const imgLeft = cw * 0.5 + panX - origW * 0.5 * imgScale
    const imgTop = ch * 0.5 + panY - origH * 0.5 * imgScale

    const vecLeft = imgLeft + ax * origW * imgScale
    const vecTop = imgTop + ay * origH * imgScale
    const vecWpx = Math.max(1e-3, aw * origW * imgScale)
    const vecHpx = Math.max(1e-3, ah * origH * imgScale)

    const scaleX = vecWpx / docW
    const scaleY = vecHpx / docH

    // 1. Update SVG viewBox natively (zero CSS scale, crisp vector up to 2000%+)
    const svgEl = svgElRef.current
    if (svgEl) {
      const vbX = minX - vecLeft / scaleX
      const vbY = minY - vecTop / scaleY
      const vbW = cw / scaleX
      const vbH = ch / scaleY
      svgEl.setAttribute("viewBox", `${vbX} ${vbY} ${vbW} ${vbH}`)
    }

    // 2. Draw crisp Retina anchor node squares with viewport culling
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const targetW = Math.max(1, Math.round(cw * dpr))
    const targetH = Math.max(1, Math.round(ch * dpr))
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW
      canvas.height = targetH
    }
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, cw, ch)

    const { showNodes: drawNodes, nodes: pts } = stateRef.current
    if (!drawNodes || !pts || pts.length === 0) return

    const half = 2.4
    const size = half * 2
    ctx.beginPath()
    for (let i = 0; i < pts.length; i++) {
      const sx = vecLeft + (pts[i][0] - minX) * scaleX
      if (sx < -6 || sx > cw + 6) continue
      const sy = vecTop + (pts[i][1] - minY) * scaleY
      if (sy < -6 || sy > ch + 6) continue
      ctx.rect(sx - half, sy - half, size, size)
    }
    ctx.strokeStyle = "#0d0f12"
    ctx.lineWidth = 1.6
    ctx.stroke()
    ctx.fillStyle = "#00e5a0"
    ctx.fill()
  }, [])

  useEffect(() => {
    const wrap = artWrapRef.current
    if (!wrap) return
    wrap.innerHTML = svgHtml
    const svgEl = wrap.querySelector("svg")
    svgElRef.current = svgEl
    vbMetaRef.current = parseSvgViewBox(svgEl, viewbox)
    if (svgEl) {
      svgEl.removeAttribute("width")
      svgEl.removeAttribute("height")
      svgEl.setAttribute("preserveAspectRatio", "none")
    }
    const cam = getCamera()
    redrawCamera(cam.zoom, cam.x, cam.y)
  }, [svgHtml, viewbox, getCamera, redrawCamera])

  useEffect(() => {
    const cam = getCamera()
    redrawCamera(cam.zoom, cam.x, cam.y)
  }, [visMode, nodes, getCamera, redrawCamera])

  useEffect(() => {
    const unsub = subscribeCamera(redrawCamera)
    const host = hostRef.current
    if (!host || typeof ResizeObserver === "undefined") return unsub
    const ro = new ResizeObserver(() => {
      const cam = getCamera()
      redrawCamera(cam.zoom, cam.x, cam.y)
    })
    ro.observe(host)
    return () => {
      unsub()
      ro.disconnect()
    }
  }, [subscribeCamera, getCamera, redrawCamera])

  const visClass =
    visMode === "wireframe" || visMode === "overlay-orig"
      ? "is-vis-wireframe"
      : visMode === "clean"
      ? "is-vis-clean"
      : "is-vis-artwork-nodes"

  return (
    <div ref={hostRef} className="md-vector-svg-host">
      <div ref={artWrapRef} className={`md-vector-artwork-svg ${visClass}`} />
      <canvas ref={canvasRef} className="md-vector-node-canvas" />
    </div>
  )
}

/* =============================================================================
   Subcomponent: Interactive Raster-to-Vector Before ⇄ After Compare Modal
   ============================================================================= */

function AutoTraceCompareModal({
  item,
  index,
  total,
  mode,
  colorMerge,
  tracerEngine,
  removeBg,
  aiEnhance,
  running,
  onPrev,
  onNext,
  onRetrace,
  onOpenOutput,
  onClose,
}: {
  item: AutoTraceQueueItem
  index: number
  total: number
  mode: AutoTraceMode
  colorMerge: ColorMergePreset
  tracerEngine: string
  removeBg: boolean
  aiEnhance: boolean
  running: boolean
  onPrev: () => void
  onNext: () => void
  onRetrace: () => void
  onOpenOutput: () => void
  onClose: () => void
}) {
  const MIN_ZOOM = 1
  const MAX_ZOOM = 20

  const [layout, setLayout] = useState<TraceCompareLayout>("split")
  const [visMode, setVisMode] = useState<TraceVisMode>("vector-nodes")
  const [splitPos, setSplitPos] = useState(50)
  const [zoomPercent, setZoomPercent] = useState(100)
  const [isZoomed, setIsZoomed] = useState(false)
  const [atMaxZoom, setAtMaxZoom] = useState(false)
  const [isPanning, setIsPanning] = useState(false)
  const [isDraggingSplit, setIsDraggingSplit] = useState(false)

  const [loading, setLoading] = useState(true)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [preview, setPreview] = useState<AutoTraceAuditPreview | null>(null)

  const stageRef = useRef<HTMLDivElement | null>(null)
  const zoomRef = useRef(1)
  const panRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  const layoutRef = useRef<TraceCompareLayout>(layout)
  layoutRef.current = layout
  const subscribersRef = useRef<Set<CameraSubscriber>>(new Set())
  const rafRef = useRef<number | null>(null)

  const getCamera = useCallback(
    () => ({ zoom: zoomRef.current, x: panRef.current.x, y: panRef.current.y }),
    []
  )

  const subscribeCamera = useCallback((fn: CameraSubscriber) => {
    subscribersRef.current.add(fn)
    return () => {
      subscribersRef.current.delete(fn)
    }
  }, [])

  const flushCameraNow = useCallback(() => {
    if (rafRef.current != null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    const z = zoomRef.current
    const { x, y } = panRef.current
    subscribersRef.current.forEach((fn) => fn(z, x, y))
    const pct = Math.round(z * 100)
    const zoomedNow = z > 1.001
    const maxNow = z >= MAX_ZOOM - 0.01
    setZoomPercent((prev) => (prev !== pct ? pct : prev))
    setIsZoomed((prev) => (prev !== zoomedNow ? zoomedNow : prev))
    setAtMaxZoom((prev) => (prev !== maxNow ? maxNow : prev))
  }, [])

  const scheduleCameraFlush = useCallback(() => {
    if (rafRef.current != null) return
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null
      flushCameraNow()
    })
  }, [flushCameraNow])

  useEffect(() => {
    return () => {
      if (rafRef.current != null) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    let active = true
    setLoading(true)
    setPreviewError(null)
    void invoke<AutoTraceAuditPreview>("preview_auto_trace_audit", {
      inputPath: item.path,
      mode,
      colorMerge,
      removeBg,
      aiEnhance,
      tracerEngine,
    })
      .then((res) => {
        if (!active) return
        setPreview(res)
      })
      .catch((err) => {
        if (!active) return
        setPreview(null)
        setPreviewError(typeof err === "string" ? err : "Unable to trace preview.")
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [item.path, item.version, mode, colorMerge, removeBg, aiEnhance, tracerEngine])

  const clampPan = useCallback((x: number, y: number, scale: number) => {
    if (scale <= 1.001) return { x: 0, y: 0 }
    const rect = stageRef.current?.getBoundingClientRect()
    const paneW =
      layoutRef.current === "side-by-side" ? (rect?.width ?? 900) * 0.5 : rect?.width ?? 900
    const paneH = rect?.height ?? 450
    const maxX = (paneW * (scale - 1)) / 2 + 120
    const maxY = (paneH * (scale - 1)) / 2 + 120
    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    }
  }, [])

  const resetZoom = useCallback(() => {
    zoomRef.current = 1
    panRef.current = { x: 0, y: 0 }
    flushCameraNow()
  }, [flushCameraNow])

  useEffect(() => {
    resetZoom()
  }, [item.id, resetZoom])

  const applyZoomAt = useCallback(
    (targetZoom: number, clientX?: number, clientY?: number, immediate = true) => {
      const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetZoom))
      if (clamped <= 1.001) {
        resetZoom()
        return
      }
      const prevZoom = zoomRef.current
      const prevPan = panRef.current
      const ratio = clamped / prevZoom
      let nextX = prevPan.x * ratio
      let nextY = prevPan.y * ratio

      if (clientX != null && clientY != null && stageRef.current) {
        const rect = stageRef.current.getBoundingClientRect()
        let relX = clientX - (rect.left + rect.width / 2)
        const relY = clientY - (rect.top + rect.height / 2)
        if (layoutRef.current === "side-by-side") {
          const halfW = rect.width / 2
          const inRight = clientX > rect.left + halfW
          const paneCenterX = rect.left + (inRight ? halfW * 1.5 : halfW * 0.5)
          relX = clientX - paneCenterX
        }
        nextX = relX - (relX - prevPan.x) * ratio
        nextY = relY - (relY - prevPan.y) * ratio
      }

      zoomRef.current = clamped
      panRef.current = clampPan(nextX, nextY, clamped)
      if (immediate) {
        flushCameraNow()
      } else {
        scheduleCameraFlush()
      }
    },
    [clampPan, resetZoom, flushCameraNow, scheduleCameraFlush]
  )

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const factor = Math.exp(-e.deltaY * 0.0018)
      applyZoomAt(zoomRef.current * factor, e.clientX, e.clientY, false)
    }
    el.addEventListener("wheel", handleWheel, { passive: false })
    return () => el.removeEventListener("wheel", handleWheel)
  }, [applyZoomAt])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose()
      } else if (e.key.toLowerCase() === "y" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        setVisMode((m) => (m === "wireframe" ? "vector-nodes" : "wireframe"))
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault()
        applyZoomAt(zoomRef.current * 1.3)
      } else if (e.key === "-") {
        e.preventDefault()
        applyZoomAt(zoomRef.current / 1.3)
      } else if (e.key === "0") {
        e.preventDefault()
        resetZoom()
      } else if (e.key === "ArrowLeft" && total > 1) {
        onPrev()
      } else if (e.key === "ArrowRight" && total > 1) {
        onNext()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [applyZoomAt, resetZoom, onClose, onPrev, onNext, total])

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || zoomRef.current <= 1.001) return
    e.preventDefault()
    const startX = e.clientX
    const startY = e.clientY
    const startPan = panRef.current
    setIsPanning(true)

    const onMove = (ev: PointerEvent) => {
      panRef.current = clampPan(
        startPan.x + (ev.clientX - startX),
        startPan.y + (ev.clientY - startY),
        zoomRef.current
      )
      scheduleCameraFlush()
    }
    const onUp = () => {
      setIsPanning(false)
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onUp)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onUp)
  }

  const handleSplitPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    setIsDraggingSplit(true)

    const updateSplit = (clientX: number) => {
      const rect = stageRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0) return
      const pct = ((clientX - rect.left) / rect.width) * 100
      setSplitPos(Math.max(0, Math.min(100, pct)))
    }
    updateSplit(e.clientX)

    const onMove = (ev: PointerEvent) => updateSplit(ev.clientX)
    const onUp = () => {
      setIsDraggingSplit(false)
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onUp)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onUp)
  }

  const handleStageDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (zoomRef.current > 1.01) {
      resetZoom()
    } else {
      applyZoomAt(3.5, e.clientX, e.clientY)
    }
  }

  const stats = preview?.stats ?? item.stats ?? null
  const origW = preview?.before_width || item.width || 1000
  const origH = preview?.before_height || item.height || 1000

  return (
    <div className="md-modal-backdrop" onClick={onClose}>
      <div
        className="md-modal-dialog"
        style={{ maxWidth: 1040 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="md-modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            {total > 1 && (
              <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <button
                  type="button"
                  className="md-btn md-btn--sm"
                  onClick={onPrev}
                  title="Previous Image (←)"
                >
                  ‹
                </button>
                <span className="md-field-hint mono tabular-nums">
                  {index + 1}/{total}
                </span>
                <button
                  type="button"
                  className="md-btn md-btn--sm"
                  onClick={onNext}
                  title="Next Image (→)"
                >
                  ›
                </button>
              </div>
            )}
            <div style={{ minWidth: 0 }}>
              <strong style={{ fontSize: 14 }}>{item.fileName}</strong>
              <div
                className="md-field-hint mono"
                style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
              >
                {item.outputPath || item.path}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="md-btn md-btn--sm md-btn--ghost"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="md-modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="md-compare-toolbar">
            <div className="md-segmented">
              <button
                type="button"
                className={`md-seg-btn ${layout === "split" ? "is-active" : ""}`}
                onClick={() => setLayout("split")}
              >
                Before ⇄ After
              </button>
              <button
                type="button"
                className={`md-seg-btn ${layout === "side-by-side" ? "is-active" : ""}`}
                onClick={() => setLayout("side-by-side")}
              >
                Side-by-Side
              </button>
              <button
                type="button"
                className={`md-seg-btn ${layout === "after" ? "is-active" : ""}`}
                onClick={() => setLayout("after")}
              >
                Traced EPS
              </button>
            </div>

            <div className="md-backdrop-pills" role="group" aria-label="Vector overlay mode">
              <button
                type="button"
                className={`md-backdrop-pill ${visMode === "vector-nodes" ? "is-active" : ""}`}
                onClick={() => setVisMode("vector-nodes")}
              >
                <span>Vector + Nodes</span>
              </button>
              <button
                type="button"
                className={`md-backdrop-pill ${visMode === "wireframe" ? "is-active" : ""}`}
                onClick={() => setVisMode("wireframe")}
                title="Wireframe & Nodes (Ctrl+Y)"
              >
                <span>Wireframe + Nodes</span>
              </button>
              <button
                type="button"
                className={`md-backdrop-pill ${visMode === "overlay-orig" ? "is-active" : ""}`}
                onClick={() => setVisMode("overlay-orig")}
                title="Overlay traced vector wireframe directly on original raster image"
              >
                <span>Wireframe on Original</span>
              </button>
              <button
                type="button"
                className={`md-backdrop-pill ${visMode === "clean" ? "is-active" : ""}`}
                onClick={() => setVisMode("clean")}
              >
                <span>Clean Vector</span>
              </button>
            </div>
          </div>

          <div
            ref={stageRef}
            className={`md-compare-stage md-checkerboard ${
              visMode === "wireframe" ? "is-vector-wireframe" : ""
            } ${isZoomed ? (isPanning ? "is-panning" : "is-zoomed") : ""}`}
            style={{ height: 455 }}
            onPointerDown={handleStagePointerDown}
            onDoubleClick={handleStageDoubleClick}
          >
            {loading ? (
              <span className="md-field-hint">
                {aiEnhance
                  ? "Running AI Illustration Cleaner & Sub-Pixel Vector Fit…"
                  : "Running Sub-Pixel Vector Fit…"}
              </span>
            ) : previewError ? (
              <span style={{ color: "var(--md-red)", fontSize: 12.5 }}>{previewError}</span>
            ) : preview && layout === "split" ? (
              <>
                <span className="md-compare-label md-compare-label--left">
                  Before · Raster ({origW}×{origH} px)
                </span>
                <span className="md-compare-label md-compare-label--right">
                  <span className="md-node-legend-dot md-node-legend-dot--after" />
                  After · Vector ({preview.stats.nodes_after.toLocaleString()} nodes)
                </span>

                {/* Bottom Layer: AFTER (Traced True Vector + Optional Original Underlay in Overlay Mode) */}
                <div className="md-compare-layer">
                  {visMode === "overlay-orig" && (
                    <RasterCameraPane
                      dataUrl={preview.before_data_url}
                      imgWidth={origW}
                      imgHeight={origH}
                      opacity={0.78}
                      getCamera={getCamera}
                      subscribeCamera={subscribeCamera}
                    />
                  )}
                  <TracedVectorCameraPane
                    svgHtml={preview.after_svg}
                    nodes={preview.after_nodes}
                    viewbox={preview.after_viewbox}
                    origWidth={origW}
                    origHeight={origH}
                    alignBox={preview.align_box}
                    visMode={visMode}
                    getCamera={getCamera}
                    subscribeCamera={subscribeCamera}
                  />
                </div>

                {/* Top Clipped Layer: BEFORE (Original Full-Res Raster) */}
                <div
                  className="md-compare-layer"
                  style={{
                    clipPath: `inset(0 ${100 - splitPos}% 0 0)`,
                    background: "#181b20",
                  }}
                >
                  <RasterCameraPane
                    dataUrl={preview.before_data_url}
                    imgWidth={origW}
                    imgHeight={origH}
                    getCamera={getCamera}
                    subscribeCamera={subscribeCamera}
                  />
                </div>

                {/* Interactive Split Divider & Handle */}
                <div
                  className={`md-compare-divider ${isDraggingSplit ? "is-dragging" : ""}`}
                  style={{ left: `${splitPos}%` }}
                  role="slider"
                  aria-label="Before and after split position"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(splitPos)}
                  onPointerDown={handleSplitPointerDown}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    setSplitPos(50)
                  }}
                >
                  <div className="md-compare-handle" title="Drag to compare Raster / Vector">
                    ⇄
                  </div>
                </div>
              </>
            ) : preview && layout === "side-by-side" ? (
              <div className="md-vector-sidebyside">
                <div className="md-vector-side-pane md-checkerboard">
                  <span className="md-compare-label md-compare-label--left">
                    Before · Raster ({origW}×{origH} px)
                  </span>
                  <div className="md-compare-layer">
                    <RasterCameraPane
                      dataUrl={preview.before_data_url}
                      imgWidth={origW}
                      imgHeight={origH}
                      getCamera={getCamera}
                      subscribeCamera={subscribeCamera}
                    />
                  </div>
                </div>

                <div
                  className={`md-vector-side-pane ${
                    visMode === "wireframe" ? "" : "md-checkerboard"
                  }`}
                >
                  <span className="md-compare-label md-compare-label--left">
                    <span className="md-node-legend-dot md-node-legend-dot--after" />
                    After · Vector ({preview.stats.nodes_after.toLocaleString()} nodes)
                  </span>
                  <div className="md-compare-layer">
                    {visMode === "overlay-orig" && (
                      <RasterCameraPane
                        dataUrl={preview.before_data_url}
                        imgWidth={origW}
                        imgHeight={origH}
                        opacity={0.78}
                        getCamera={getCamera}
                        subscribeCamera={subscribeCamera}
                      />
                    )}
                    <TracedVectorCameraPane
                      svgHtml={preview.after_svg}
                      nodes={preview.after_nodes}
                      viewbox={preview.after_viewbox}
                      origWidth={origW}
                      origHeight={origH}
                      alignBox={preview.align_box}
                      visMode={visMode}
                      getCamera={getCamera}
                      subscribeCamera={subscribeCamera}
                    />
                  </div>
                </div>
              </div>
            ) : preview ? (
              <>
                <span className="md-compare-label md-compare-label--left">
                  <span className="md-node-legend-dot md-node-legend-dot--after" />
                  Traced EPS · {preview.stats.nodes_after.toLocaleString()} nodes
                </span>
                <div className="md-compare-layer">
                  {visMode === "overlay-orig" && (
                    <RasterCameraPane
                      dataUrl={preview.before_data_url}
                      imgWidth={origW}
                      imgHeight={origH}
                      opacity={0.78}
                      getCamera={getCamera}
                      subscribeCamera={subscribeCamera}
                    />
                  )}
                  <TracedVectorCameraPane
                    svgHtml={preview.after_svg}
                    nodes={preview.after_nodes}
                    viewbox={preview.after_viewbox}
                    origWidth={origW}
                    origHeight={origH}
                    alignBox={preview.align_box}
                    visMode={visMode}
                    getCamera={getCamera}
                    subscribeCamera={subscribeCamera}
                  />
                </div>
              </>
            ) : null}

            {/* Floating Zoom HUD */}
            <div
              className="md-zoom-hud"
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <span className="md-zoom-hint">
                {isZoomed
                  ? "Pixel vs True Vector · Drag to pan"
                  : "Scroll to zoom (up to 2000%) · Ctrl+Y Wireframe"}
              </span>
              <div className="md-zoom-controls">
                <button
                  type="button"
                  className="md-zoom-btn"
                  title="Zoom Out (-)"
                  disabled={!isZoomed}
                  onClick={() => applyZoomAt(zoomRef.current / 1.35)}
                >
                  −
                </button>
                <button
                  type="button"
                  className="md-zoom-readout mono tabular-nums"
                  title="Reset to 100% Fit (0)"
                  onClick={resetZoom}
                >
                  {zoomPercent}%
                </button>
                <button
                  type="button"
                  className="md-zoom-btn"
                  title="Zoom In (+)"
                  disabled={atMaxZoom}
                  onClick={() => applyZoomAt(zoomRef.current * 1.35)}
                >
                  +
                </button>
                {isZoomed && (
                  <button
                    type="button"
                    className="md-zoom-btn md-zoom-btn--reset"
                    title="Reset Zoom (0)"
                    onClick={resetZoom}
                  >
                    Fit
                  </button>
                )}
              </div>
            </div>
          </div>

          {stats && (
            <div
              className="md-settings-panel"
              style={{
                padding: "9px 12px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                flexWrap: "wrap",
                fontSize: 11.5,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <StatusBadge status={item.status} />
                <span className="mono tabular-nums" style={{ color: "var(--md-text-primary)" }}>
                  <strong style={{ color: "var(--md-green)" }}>
                    {stats.nodes_after.toLocaleString()}
                  </strong>{" "}
                  nodes · {stats.shapes_after} objects · {stats.colors_count} colors ·{" "}
                  {Math.round(stats.width_pt)}×{Math.round(stats.height_pt)} pt
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <StatusBadge status="completed" label="✓ EPS-10 Ready" />
                {stats.background_solidified && (
                  <StatusBadge status="completed" label="✓ Solid BG" />
                )}
                {removeBg && <StatusBadge status="queued" label="Isolated BG" />}
              </div>
            </div>
          )}
        </div>

        <div className="md-modal-foot">
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="md-btn md-btn--soft"
              disabled={running}
              onClick={onRetrace}
            >
              {running ? "Tracing…" : "Trace / Re-Export This Image"}
            </button>
            <button type="button" className="md-btn" onClick={onOpenOutput}>
              Open Output Folder
            </button>
          </div>
          <button type="button" className="md-btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
