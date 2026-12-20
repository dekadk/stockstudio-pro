// =============================================================================
// StockStudio Pro — Vector Optimizer Studio Panel (SVG → Microstock EPS)
//
// Uses the exact shared Studio HUD markup & classes (.md-shell,
// .md-workspace-layout, .md-workspace-left, .md-hud-sidebar, .md-hud-section,
// .md-hud-footer) matching Metadata, Upscaler, and Remove BG 1:1.
// =============================================================================

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { invoke } from "@tauri-apps/api/core"
import { getCurrentWebview } from "@tauri-apps/api/webview"
import { useFitLayout } from "../hooks/use-fit-layout"
import {
  type ColorMergePreset,
  type ConverterQueueItem,
  updateConverterJob,
  useToolJobs,
  type VectorOptimizeStats,
  type VectorOptimizerMode,
} from "../services/tool-job-store"
import { formatByteSize } from "../services/metadata-store"

interface SvgItemMeta {
  path: string
  file_name: string
  file_size: number
}

interface ScanResult {
  files: string[]
  items?: SvgItemMeta[]
  total: number
  default_output_dir: string | null
}

interface VectorAuditPreview {
  file_name: string
  before_svg: string
  after_svg: string
  before_viewbox?: [number, number]
  after_viewbox?: [number, number]
  before_nodes?: [number, number][]
  after_nodes?: [number, number][]
  stats: VectorOptimizeStats
}

interface ToastMessage {
  id: string
  text: string
  tone: "info" | "success" | "error"
}

type VectorVisMode = "artwork-nodes" | "wireframe" | "clean"
type VectorCompareLayout = "split" | "side-by-side" | "after"

const VECTOR_MODES: ReadonlyArray<{
  id: VectorOptimizerMode
  label: string
  desc: string
}> = [
  {
    id: "logo-mascot",
    label: "Logo / Mascot",
    desc: "Z-order safe color combine + auto solid background + seam-locked Reduce Nodes.",
  },
  {
    id: "pattern",
    label: "Pattern",
    desc: "Locks seamless tile artboard borders so repeat edges never shift during scaling.",
  },
]

const COLOR_MERGE_OPTIONS: ReadonlyArray<{
  id: ColorMergePreset
  label: string
  desc: string
}> = [
  {
    id: "smart",
    label: "Smart",
    desc: "ΔE₀₀ 5.5 — merges visually indistinguishable shades safely (Default).",
  },
  {
    id: "medium",
    label: "Medium",
    desc: "ΔE₀₀ 8.5 — ideal for auto-traced illustrations with subtle shade variations.",
  },
  {
    id: "strong",
    label: "Strong",
    desc: "ΔE₀₀ 12.5 — flattens similar tones into a clean minimal flat palette.",
  },
]

function formatNodeDrop(before: number, after: number): string {
  if (before <= 0) return ""
  const diff = Math.round(((before - after) / before) * 100)
  if (diff > 0) return `-${diff}%`
  return ""
}

function StatusBadge({ status, label }: { status: string; label?: string }) {
  const s = (status || "").toLowerCase()
  let tone = ""
  let fallback = status || "Queued"
  if (s === "running") {
    tone = "md-status-badge--running"
    fallback = "Optimizing…"
  } else if (s === "completed") {
    tone = "md-status-badge--green"
    fallback = "Optimized"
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

function scanResultToQueueItems(res: ScanResult): ConverterQueueItem[] {
  if (res.items && res.items.length > 0) {
    return res.items.map((m) => ({
      id: m.path.toLowerCase(),
      path: m.path,
      fileName: m.file_name || m.path.split(/[\\/]/).pop() || m.path,
      fileSize: m.file_size || 0,
      status: "queued",
      message: "Queued",
      version: 0,
    }))
  }
  return res.files.map((p) => {
    const fname = p.split(/[\\/]/).pop() || p
    return {
      id: p.toLowerCase(),
      path: p,
      fileName: fname,
      fileSize: 0,
      status: "queued",
      message: "Queued",
      version: 0,
    }
  })
}

function SvgThumb({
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
      <path d="m12 2 9 5-9 5-9-5 9-5Z" />
      <path d="m3 12 9 5 9-5" />
      <path d="m3 17 9 5 9-5" />
    </svg>
  )
}

export default function ConverterPanel() {
  const { converter: job } = useToolJobs()
  const {
    items,
    inputDir,
    outputDir,
    mode,
    colorMerge,
    upSize,
    removeOutlines,
    combineByColor,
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

  // Fast base64 SVG thumbnail cache
  const [thumbCache, setThumbCache] = useState<Record<string, string>>({})
  const inflightThumbsRef = useRef<Set<string>>(new Set())

  const [openSections, setOpenSections] = useState({
    output: true,
    mode: true,
    rules: true,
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
    void invoke<string>("get_converter_svg_thumb", { path })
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
    (res: ScanResult, nextInputDir: string | null, replaceExisting: boolean) => {
      const incoming = scanResultToQueueItems(res)
      updateConverterJob((prev) => {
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
              : `${merged.length} SVG file${merged.length === 1 ? "" : "s"}`,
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

  // Tauri native drag & drop for SVG files or folders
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
          void invoke<ScanResult>("resolve_dropped_converter_paths", {
            paths: droppedPaths,
            recursive: recursiveRef.current,
          })
            .then((res) => {
              if (!mounted) return
              if (res.total === 0) {
                pushToast("No .svg files found in the dropped item.", "error")
                return
              }
              mergeIncomingItems(res, null, false)
              pushToast(
                `Added ${res.total} SVG file${res.total === 1 ? "" : "s"} to queue`,
                "success"
              )
            })
            .catch((err) => {
              if (!mounted) return
              pushToast(typeof err === "string" ? err : "Unable to read dropped SVGs.", "error")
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

  const handleAddFiles = async () => {
    try {
      const res = await invoke<ScanResult>("pick_converter_files")
      if (res.total === 0) return
      mergeIncomingItems(res, null, false)
      pushToast(`Added ${res.total} SVG file${res.total === 1 ? "" : "s"}`, "success")
    } catch (err) {
      pushToast(typeof err === "string" ? err : "Unable to select SVG files.", "error")
    }
  }

  const handleLoadFolder = async () => {
    try {
      const folder = await invoke<string | null>("pick_converter_folder", {
        title: "Select Folder with SVG Files",
      })
      if (!folder) return
      const res = await invoke<ScanResult>("scan_converter_svgs", {
        inputDir: folder,
        recursive,
      })
      if (res.total === 0) {
        pushToast("No .svg files found in that folder.", "error")
        return
      }
      mergeIncomingItems(res, folder, true)
      setSelectedIds(new Set())
      setPage(1)
      pushToast(`Loaded ${res.total} SVG file${res.total === 1 ? "" : "s"}`, "success")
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
        updateConverterJob((prev) => ({ ...prev, outputDir: folder }))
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
    updateConverterJob((prev) => {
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
    updateConverterJob((prev) => {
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

  const launchOptimizeForItems = async (targets: ConverterQueueItem[]) => {
    if (targets.length === 0 || running) return
    const targetPaths = targets.map((t) => t.path)
    const targetSet = new Set(targets.map((t) => t.id))
    updateConverterJob((prev) => ({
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
        "start_svg_to_eps_batch",
        {
          request: {
            files: targetPaths,
            input_dir: inputDir,
            output_dir: outputDir,
            mode,
            color_merge: colorMerge,
            recursive,
            up_size: upSize,
            min_size_pt: 2100,
            remove_outlines: removeOutlines,
            combine_by_color: combineByColor,
            overwrite_existing: overwriteExisting,
            preserve_structure: preserveStructure,
            move_originals: moveOriginals,
          },
        }
      )
      updateConverterJob((prev) => ({
        ...prev,
        outputDir: res.output_dir,
        running: true,
        progress: { current: 0, total: res.total_files, fileName: "" },
      }))
    } catch (err) {
      const msg = typeof err === "string" ? err : "Vector optimization failed to start."
      updateConverterJob((prev) => ({ ...prev, running: false, error: msg }))
      pushToast(msg, "error")
    }
  }

  const handleStart = async () => {
    if (items.length === 0) {
      pushToast("Add SVG files or load a folder first.", "error")
      return
    }
    const chosen =
      selectedIds.size > 0
        ? items.filter((i) => selectedIds.has(i.id))
        : items.filter((i) => i.status !== "completed")
    const targets = chosen.length > 0 ? chosen : items
    await launchOptimizeForItems(targets)
  }

  const handleRetryFailed = async () => {
    const failedItems = items.filter(
      (it) => it.status === "failed" || it.status === "cancelled"
    )
    await launchOptimizeForItems(failedItems)
  }

  const handleCancel = async () => {
    try {
      await invoke("cancel_svg_to_eps_batch")
      pushToast("Stopping after current vector…", "info")
    } catch {}
  }

  const percent =
    progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0
  const displayError = error || summary?.last_error || null
  const activeModeMeta = VECTOR_MODES.find((m) => m.id === mode) ?? VECTOR_MODES[0]
  const activeMergeMeta =
    COLOR_MERGE_OPTIONS.find((m) => m.id === colorMerge) ?? COLOR_MERGE_OPTIONS[0]

  const previewIndex = useMemo(() => {
    if (!previewItemId) return -1
    return filteredItems.findIndex((i) => i.id === previewItemId)
  }, [previewItemId, filteredItems])

  const activePreviewItem = previewIndex >= 0 ? filteredItems[previewIndex] : null

  return (
    <div className="md-shell">
      <div className="md-workspace-layout">
        {/* LEFT STAGE: TOOLBAR + LIVE SVG QUEUE/GRID + PAGINATION */}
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
                    <path d="m12 2 9 5-9 5-9-5 9-5Z" />
                    <path d="m3 12 9 5 9-5" />
                    <path d="m3 17 9 5 9-5" />
                  </svg>
                </div>
                <div className="md-empty-title">
                  {items.length === 0
                    ? "Drop SVG files or folder to optimize"
                    : "No vectors match the active filter"}
                </div>
                <div className="md-empty-sub">
                  Cleans stray points, welds same-color shapes, reduces Bezier nodes, and exports{" "}
                  <strong>Microstock EPS-10</strong>. Click any SVG to inspect{" "}
                  <strong>Before ⇄ After Nodes</strong> with zoom.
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
                const nodeDrop = item.stats
                  ? formatNodeDrop(item.stats.nodes_before, item.stats.nodes_after)
                  : ""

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
                      <SvgThumb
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
                          ? `Nodes ${item.stats.nodes_before.toLocaleString()} → ${item.stats.nodes_after.toLocaleString()}${
                              nodeDrop ? ` (${nodeDrop})` : ""
                            } · ${item.stats.shapes_before}→${item.stats.shapes_after} obj · ${
                              item.stats.colors_count
                            } colors · ${Math.round(item.stats.width_pt)}×${Math.round(
                              item.stats.height_pt
                            )} pt`
                          : `SVG · ${formatByteSize(item.fileSize)} · ${item.path}`}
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
                        Preview Nodes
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
                  const nodeDrop = item.stats
                    ? formatNodeDrop(item.stats.nodes_before, item.stats.nodes_after)
                    : ""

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
                        <SvgThumb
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
                            label={
                              item.stats && nodeDrop
                                ? `EPS ${nodeDrop}`
                                : item.status === "completed"
                                ? "EPS Ready"
                                : undefined
                            }
                          />
                        </span>
                      </div>
                      <div className="md-grid-body">
                        <div className="md-grid-title">{item.fileName}</div>
                        <div className="md-grid-sub tabular-nums">
                          {item.error
                            ? item.error
                            : item.stats
                            ? `${item.stats.nodes_before.toLocaleString()} → ${item.stats.nodes_after.toLocaleString()} nodes${
                                nodeDrop ? ` (${nodeDrop})` : ""
                              } · ${item.stats.colors_count} colors`
                            : `Click to compare nodes · ${formatByteSize(item.fileSize)}`}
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
                        <span className="md-field-hint">EPS-10 Vector</span>
                      </label>
                      <div className="md-path-row">
                        <input
                          type="text"
                          className="md-input"
                          placeholder="Select output directory..."
                          value={outputDir}
                          disabled={running}
                          onChange={(e) =>
                            updateConverterJob((prev) => ({ ...prev, outputDir: e.target.value }))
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

            {/* BOX 2: VECTOR MODE & COLOR MERGE */}
            <div className={`md-hud-section ${openSections.mode ? "is-open" : ""}`}>
              <button
                type="button"
                className="md-hud-section-head"
                onClick={() =>
                  setOpenSections((prev) => ({ ...prev, mode: !prev.mode }))
                }
              >
                <span className="md-hud-section-title">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="m12 2 9 5-9 5-9-5 9-5Z" />
                    <path d="m3 12 9 5 9-5" />
                    <path d="m3 17 9 5 9-5" />
                  </svg>
                  Vector Mode &amp; Palette
                </span>
                <span className="md-hud-chevron">›</span>
              </button>
              <div className="md-hud-collapse">
                <div className="md-hud-body">
                  <div className="md-hud-body-inner">
                    <div className="md-field-group">
                      <span className="md-field-label">Artwork Mode</span>
                      <div
                        className="md-preset-group"
                        style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}
                      >
                        {VECTOR_MODES.map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            disabled={running}
                            className={`md-preset-btn ${mode === m.id ? "is-active" : ""}`}
                            onClick={() =>
                              updateConverterJob((prev) => ({ ...prev, mode: m.id }))
                            }
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                      <span className="md-field-hint">{activeModeMeta.desc}</span>
                    </div>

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
                            className={`md-preset-btn ${colorMerge === opt.id ? "is-active" : ""}`}
                            onClick={() =>
                              updateConverterJob((prev) => ({ ...prev, colorMerge: opt.id }))
                            }
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      <span className="md-field-hint">{activeMergeMeta.desc}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* BOX 3: MICROSTOCK CURATOR RULES */}
            <div className={`md-hud-section ${openSections.rules ? "is-open" : ""}`}>
              <button
                type="button"
                className="md-hud-section-head"
                onClick={() =>
                  setOpenSections((prev) => ({ ...prev, rules: !prev.rules }))
                }
              >
                <span className="md-hud-section-title">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z" />
                  </svg>
                  Microstock Curator Rules
                </span>
                <span className="md-hud-chevron">›</span>
              </button>
              <div className="md-hud-collapse">
                <div className="md-hud-body">
                  <div className="md-hud-body-inner">
                    <div className="md-switch-row">
                      <span>Resize Shortest Side ≥ 2100 pt</span>
                      <button
                        type="button"
                        className={`md-switch ${upSize ? "is-on" : ""}`}
                        disabled={running}
                        onClick={() =>
                          updateConverterJob((prev) => ({ ...prev, upSize: !prev.upSize }))
                        }
                      />
                    </div>
                    <div className="md-switch-row">
                      <span>Remove Outlines &amp; Ghost Paths</span>
                      <button
                        type="button"
                        className={`md-switch ${removeOutlines ? "is-on" : ""}`}
                        disabled={running}
                        onClick={() =>
                          updateConverterJob((prev) => ({
                            ...prev,
                            removeOutlines: !prev.removeOutlines,
                          }))
                        }
                      />
                    </div>
                    <div className="md-switch-row">
                      <span>Combine &amp; Weld by Color</span>
                      <button
                        type="button"
                        className={`md-switch ${combineByColor ? "is-on" : ""}`}
                        disabled={running}
                        onClick={() =>
                          updateConverterJob((prev) => ({
                            ...prev,
                            combineByColor: !prev.combineByColor,
                          }))
                        }
                      />
                    </div>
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
                          updateConverterJob((prev) => ({ ...prev, recursive: !prev.recursive }))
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
                          updateConverterJob((prev) => ({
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
                          updateConverterJob((prev) => ({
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
                            updateConverterJob((prev) => ({ ...prev, moveOriginals: false }))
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
                          Source cleanup active: original SVGs are removed only after each EPS-10 file is verified saved.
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
                ? `Optimizing ${progress.current}/${progress.total}${
                    progress.fileName ? ` · ${progress.fileName}` : ""
                  }`
                : displayError
                ? displayError
                : summary && summary.nodes_before && summary.nodes_after
                ? `${items.length} SVG${items.length === 1 ? "" : "s"} · Nodes ${summary.nodes_before.toLocaleString()} → ${summary.nodes_after.toLocaleString()} (${formatNodeDrop(
                    summary.nodes_before,
                    summary.nodes_after
                  )})`
                : `${items.length} SVG${items.length === 1 ? "" : "s"} in queue`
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
              Preview Nodes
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
                  ? `Optimize (${selectedIds.size})`
                  : "Start Optimize"}
              </span>
            </button>
          )}
        </div>
      </footer>

      {/* BEFORE ⇄ AFTER VECTOR NODE INSPECTOR & ZOOM MODAL */}
      {activePreviewItem && (
        <VectorNodeCompareModal
          item={activePreviewItem}
          index={previewIndex}
          total={filteredItems.length}
          mode={mode}
          colorMerge={colorMerge}
          upSize={upSize}
          removeOutlines={removeOutlines}
          combineByColor={combineByColor}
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
          onReoptimize={() => void launchOptimizeForItems([activePreviewItem])}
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
              <strong>Delete Source SVG Originals?</strong>
              <button
                type="button"
                className="md-btn md-btn--sm md-btn--ghost"
                onClick={() => setConfirmCleanupOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="md-modal-body" style={{ fontSize: 13, lineHeight: 1.55 }}>
              Enabling this option permanently removes each source <code>.svg</code> file after its
              optimized <code>.eps</code> is verified saved. Keep this OFF if you want to retain
              your original SVG files.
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
                    updateConverterJob((prev) => ({ ...prev, moveOriginals: true }))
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
   Subcomponent: True Vector Camera Pane (Zero CSS Scale / Zero Bitmap Stretch)
   - Zooms & pans by updating SVG `viewBox` natively so Bezier curves re-render
     at 1:1 screen resolution even at 2000% zoom.
   - Draws crisp constant-size Retina anchor node squares on a lightweight 2D
     <canvas> with viewport frustum culling (< 0.1ms CPU, 0 DOM elements).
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

function VectorLayerCanvas({
  svgHtml,
  nodes,
  viewbox,
  getCamera,
  subscribeCamera,
  side,
  visMode,
}: {
  svgHtml: string
  nodes?: [number, number][]
  viewbox?: [number, number]
  getCamera: () => { zoom: number; x: number; y: number }
  subscribeCamera: (fn: CameraSubscriber) => () => void
  side: "before" | "after"
  visMode: VectorVisMode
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
  const redrawStateRef = useRef({ showNodes, nodes, side })
  redrawStateRef.current = { showNodes, nodes, side }

  const redrawCamera = useCallback((zoom: number, panX: number, panY: number) => {
    const host = hostRef.current
    if (!host) return
    const cw = host.clientWidth
    const ch = host.clientHeight
    if (cw <= 0 || ch <= 0) return

    const { minX, minY, width: docW, height: docH } = vbMetaRef.current
    const pad = 24
    const baseScale = Math.min(
      Math.max(1, cw - pad) / docW,
      Math.max(1, ch - pad) / docH
    )
    const scale = baseScale * zoom

    // 1. Update SVG viewBox camera directly — true native vector re-tessellation
    const svgEl = svgElRef.current
    if (svgEl) {
      const vbX = minX + docW * 0.5 - (cw * 0.5 + panX) / scale
      const vbY = minY + docH * 0.5 - (ch * 0.5 + panY) / scale
      const vbW = cw / scale
      const vbH = ch / scale
      svgEl.setAttribute("viewBox", `${vbX} ${vbY} ${vbW} ${vbH}`)
    }

    // 2. Draw screen-space Retina anchor node squares with viewport culling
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

    const { showNodes: drawNodes, nodes: pts, side: whichSide } = redrawStateRef.current
    if (!drawNodes || !pts || pts.length === 0) return

    const half = 2.4
    const size = half * 2
    const cx = cw * 0.5 + panX - (minX + docW * 0.5) * scale
    const cy = ch * 0.5 + panY - (minY + docH * 0.5) * scale

    ctx.beginPath()
    for (let i = 0; i < pts.length; i++) {
      const sx = cx + pts[i][0] * scale
      if (sx < -6 || sx > cw + 6) continue
      const sy = cy + pts[i][1] * scale
      if (sy < -6 || sy > ch + 6) continue
      ctx.rect(sx - half, sy - half, size, size)
    }
    ctx.strokeStyle = "#0d0f12"
    ctx.lineWidth = 1.6
    ctx.stroke()
    ctx.fillStyle = whichSide === "before" ? "#ff4d4f" : "#00e5a0"
    ctx.fill()
  }, [])

  // Mount clean SVG DOM once per file/setting change without re-parsing on zoom/mode switches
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

  // Redraw when visibility mode or nodes change without re-mounting SVG DOM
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
    visMode === "wireframe"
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
   Subcomponent: Interactive Before ⇄ After Vector Node Inspector & Zoom Modal
   ============================================================================= */

function VectorNodeCompareModal({
  item,
  index,
  total,
  mode,
  colorMerge,
  upSize,
  removeOutlines,
  combineByColor,
  running,
  onPrev,
  onNext,
  onReoptimize,
  onOpenOutput,
  onClose,
}: {
  item: ConverterQueueItem
  index: number
  total: number
  mode: VectorOptimizerMode
  colorMerge: ColorMergePreset
  upSize: boolean
  removeOutlines: boolean
  combineByColor: boolean
  running: boolean
  onPrev: () => void
  onNext: () => void
  onReoptimize: () => void
  onOpenOutput: () => void
  onClose: () => void
}) {
  const MIN_ZOOM = 1
  const MAX_ZOOM = 20

  const [layout, setLayout] = useState<VectorCompareLayout>("split")
  const [visMode, setVisMode] = useState<VectorVisMode>("artwork-nodes")
  const [splitPos, setSplitPos] = useState(50)
  const [zoomPercent, setZoomPercent] = useState(100)
  const [isZoomed, setIsZoomed] = useState(false)
  const [atMaxZoom, setAtMaxZoom] = useState(false)
  const [isPanning, setIsPanning] = useState(false)
  const [isDraggingSplit, setIsDraggingSplit] = useState(false)

  const [loading, setLoading] = useState(true)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [preview, setPreview] = useState<VectorAuditPreview | null>(null)

  const stageRef = useRef<HTMLDivElement | null>(null)
  const zoomRef = useRef(1)
  const panRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  const layoutRef = useRef<VectorCompareLayout>(layout)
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
    void invoke<VectorAuditPreview>("preview_vector_audit", {
      inputPath: item.path,
      mode,
      colorMerge,
      upSize,
      removeOutlines,
      combineByColor,
    })
      .then((res) => {
        if (!active) return
        setPreview(res)
      })
      .catch((err) => {
        if (!active) return
        setPreview(null)
        setPreviewError(typeof err === "string" ? err : "Unable to render vector node preview.")
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [item.path, item.version, mode, colorMerge, upSize, removeOutlines, combineByColor])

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
        setVisMode((m) => (m === "wireframe" ? "artwork-nodes" : "wireframe"))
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
  const nodeDrop = stats ? formatNodeDrop(stats.nodes_before, stats.nodes_after) : ""

  return (
    <div className="md-modal-backdrop" onClick={onClose}>
      <div
        className="md-modal-dialog"
        style={{ maxWidth: 1020 }}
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
                  title="Previous SVG (←)"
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
                  title="Next SVG (→)"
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
                After Only
              </button>
            </div>

            <div className="md-backdrop-pills" role="group" aria-label="Node display mode">
              <button
                type="button"
                className={`md-backdrop-pill ${visMode === "artwork-nodes" ? "is-active" : ""}`}
                onClick={() => setVisMode("artwork-nodes")}
              >
                <span>Artwork + Nodes</span>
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
                className={`md-backdrop-pill ${visMode === "clean" ? "is-active" : ""}`}
                onClick={() => setVisMode("clean")}
              >
                <span>Clean Artwork</span>
              </button>
            </div>
          </div>

          <div
            ref={stageRef}
            className={`md-compare-stage md-checkerboard ${
              visMode === "wireframe" ? "is-vector-wireframe" : ""
            } ${isZoomed ? (isPanning ? "is-panning" : "is-zoomed") : ""}`}
            style={{ height: 450 }}
            onPointerDown={handleStagePointerDown}
            onDoubleClick={handleStageDoubleClick}
          >
            {loading ? (
              <span className="md-field-hint">Analyzing vector paths &amp; anchor nodes…</span>
            ) : previewError ? (
              <span style={{ color: "var(--md-red)", fontSize: 12.5 }}>{previewError}</span>
            ) : preview && layout === "split" ? (
              <>
                <span className="md-compare-label md-compare-label--left">
                  <span className="md-node-legend-dot md-node-legend-dot--before" />
                  Before · {preview.stats.nodes_before.toLocaleString()} nodes
                </span>
                <span className="md-compare-label md-compare-label--right">
                  <span className="md-node-legend-dot md-node-legend-dot--after" />
                  After · {preview.stats.nodes_after.toLocaleString()} nodes
                  {nodeDrop ? ` (${nodeDrop})` : ""}
                </span>

                <div className="md-compare-layer">
                  <VectorLayerCanvas
                    svgHtml={preview.after_svg}
                    nodes={preview.after_nodes}
                    viewbox={preview.after_viewbox}
                    getCamera={getCamera}
                    subscribeCamera={subscribeCamera}
                    side="after"
                    visMode={visMode}
                  />
                </div>

                <div
                  className="md-compare-layer"
                  style={{
                    clipPath: `inset(0 ${100 - splitPos}% 0 0)`,
                    background: visMode === "wireframe" ? "#0d0f12" : "#24272d",
                  }}
                >
                  <VectorLayerCanvas
                    svgHtml={preview.before_svg}
                    nodes={preview.before_nodes}
                    viewbox={preview.before_viewbox}
                    getCamera={getCamera}
                    subscribeCamera={subscribeCamera}
                    side="before"
                    visMode={visMode}
                  />
                </div>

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
                  <div className="md-compare-handle" title="Drag to compare Before / After">
                    ⇄
                  </div>
                </div>
              </>
            ) : preview && layout === "side-by-side" ? (
              <div className="md-vector-sidebyside">
                <div
                  className={`md-vector-side-pane ${
                    visMode === "wireframe" ? "" : "md-checkerboard"
                  }`}
                >
                  <span className="md-compare-label md-compare-label--left">
                    <span className="md-node-legend-dot md-node-legend-dot--before" />
                    Before · {preview.stats.nodes_before.toLocaleString()} nodes
                  </span>
                  <div className="md-compare-layer">
                    <VectorLayerCanvas
                      svgHtml={preview.before_svg}
                      nodes={preview.before_nodes}
                      viewbox={preview.before_viewbox}
                      getCamera={getCamera}
                      subscribeCamera={subscribeCamera}
                      side="before"
                      visMode={visMode}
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
                    After · {preview.stats.nodes_after.toLocaleString()} nodes
                    {nodeDrop ? ` (${nodeDrop})` : ""}
                  </span>
                  <div className="md-compare-layer">
                    <VectorLayerCanvas
                      svgHtml={preview.after_svg}
                      nodes={preview.after_nodes}
                      viewbox={preview.after_viewbox}
                      getCamera={getCamera}
                      subscribeCamera={subscribeCamera}
                      side="after"
                      visMode={visMode}
                    />
                  </div>
                </div>
              </div>
            ) : preview ? (
              <>
                <span className="md-compare-label md-compare-label--left">
                  <span className="md-node-legend-dot md-node-legend-dot--after" />
                  Optimized EPS · {preview.stats.nodes_after.toLocaleString()} nodes
                  {nodeDrop ? ` (${nodeDrop})` : ""}
                </span>
                <div className="md-compare-layer">
                  <VectorLayerCanvas
                    svgHtml={preview.after_svg}
                    nodes={preview.after_nodes}
                    viewbox={preview.after_viewbox}
                    getCamera={getCamera}
                    subscribeCamera={subscribeCamera}
                    side="after"
                    visMode={visMode}
                  />
                </div>
              </>
            ) : null}

            <div
              className="md-zoom-hud"
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <span className="md-zoom-hint">
                {isZoomed
                  ? "True Vector · Drag to pan"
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
                  Nodes: {stats.nodes_before.toLocaleString()} →{" "}
                  <strong style={{ color: "var(--md-green)" }}>
                    {stats.nodes_after.toLocaleString()}
                  </strong>
                  {nodeDrop ? ` (${nodeDrop})` : ""}
                </span>
                <span className="mono tabular-nums" style={{ color: "var(--md-text-secondary)" }}>
                  · Objects: {stats.shapes_before} → {stats.shapes_after}
                </span>
                <span className="mono tabular-nums" style={{ color: "var(--md-text-secondary)" }}>
                  · Colors:{" "}
                  {stats.colors_before && stats.colors_before > stats.colors_count
                    ? `${stats.colors_before} → ${stats.colors_count}`
                    : stats.colors_count}
                </span>
                <span className="mono tabular-nums" style={{ color: "var(--md-text-secondary)" }}>
                  · {Math.round(stats.width_pt)}×{Math.round(stats.height_pt)} pt
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                {stats.stray_removed > 0 && (
                  <StatusBadge status="queued" label={`Stray -${stats.stray_removed}`} />
                )}
                {stats.duplicates_removed > 0 && (
                  <StatusBadge status="queued" label={`Dupes -${stats.duplicates_removed}`} />
                )}
                {stats.open_paths_closed > 0 && (
                  <StatusBadge status="completed" label={`Closed ${stats.open_paths_closed}`} />
                )}
                {stats.background_solidified && (
                  <StatusBadge status="completed" label="✓ Solid BG" />
                )}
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
              onClick={onReoptimize}
            >
              {running ? "Optimizing…" : "Optimize / Re-Export This SVG"}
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
