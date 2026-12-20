// =============================================================================
// StockStudio Pro — AI Remove Background Studio Panel
//
// Adopts the Split Studio HUD layout, live transparent PNG checkerboard
// thumbnails, SVG laser perimeter loading glow, and interactive Before/After
// split compare + backdrop tester modal.
// =============================================================================

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { invoke } from "@tauri-apps/api/core"
import { getCurrentWebview } from "@tauri-apps/api/webview"
import { useFitLayout } from "../hooks/use-fit-layout"
import {
  type BgColorMode,
  type BgRemoverQueueItem,
  updateBgRemoverJob,
  useToolJobs,
} from "../services/tool-job-store"
import { formatByteSize } from "../services/metadata-store"

interface BgItemMeta {
  path: string
  file_name: string
  extension: string
  width: number
  height: number
  file_size: number
}

interface BgScanResult {
  files: string[]
  items?: BgItemMeta[]
  total: number
  default_output_dir: string | null
}

interface ToastMessage {
  id: string
  text: string
  tone: "info" | "success" | "warning" | "error"
}

type BackdropMode = "checkerboard" | "black" | "white" | "green"

const BG_MODEL_OPTIONS = [
  {
    id: "auto",
    label: "Auto — BiRefNet Lite (Recommended)",
    desc: "Fast, accurate AI cutout + PhotoCraft edge clean (~214 MB).",
  },
  {
    id: "ben2",
    label: "BEN2 — Sharp Cutout",
    desc: "Crisp silhouettes for mascots, products, and clean illustrations.",
  },
  {
    id: "birefnet-hr",
    label: "BiRefNet HR Matting (Ultra HD)",
    desc: "2048px high-detail matting for fine hair, fur, and complex edges.",
  },
  {
    id: "solid-color",
    label: "Solid Color Eraser (No AI — Instant)",
    desc: "Instant CPU color-key removal for flat white/solid backgrounds.",
  },
] as const

const EDGE_DEPTH_OPTIONS = [
  { value: 0, label: "0 px (Off)" },
  { value: 0.5, label: "0.5 px (Subtle)" },
  { value: 1, label: "1 px (Clean — Default)" },
  { value: 1.5, label: "1.5 px (Sharp)" },
  { value: 2, label: "2 px (Deep)" },
  { value: 3, label: "3 px (Extra Deep)" },
  { value: 4, label: "4 px (Heavy)" },
  { value: 5, label: "5 px (Max)" },
] as const

const EDGE_SMOOTH_OPTIONS = [
  { value: 0.8, label: "Crisp AA (0.8)" },
  { value: 1.6, label: "Smooth Anti-Jaggies (Default)" },
  { value: 2.6, label: "Ultra Smooth (2.6)" },
  { value: 3.8, label: "Soft Feather (3.8)" },
] as const

function normalizeHexInput(raw: string): string {
  const cleaned = raw.trim().replace(/[^0-9a-fA-F#]/g, "")
  if (!cleaned) return "#FFFFFF"
  return cleaned.startsWith("#")
    ? cleaned.slice(0, 7).toUpperCase()
    : `#${cleaned.slice(0, 6).toUpperCase()}`
}

function toPickerHex(hex: string): string {
  const stripped = hex.replace(/^#/, "")
  if (/^[0-9a-fA-F]{6}$/.test(stripped)) {
    return `#${stripped.toLowerCase()}`
  }
  if (/^[0-9a-fA-F]{3}$/.test(stripped)) {
    return `#${stripped
      .split("")
      .map((c) => c + c)
      .join("")
      .toLowerCase()}`
  }
  return "#ffffff"
}

function StatusBadge({ status, label }: { status: string; label?: string }) {
  const s = (status || "").toLowerCase()
  let tone = ""
  let fallback = status || "Queued"
  if (s === "running") {
    tone = "md-status-badge--running"
    fallback = "Processing…"
  } else if (s === "completed") {
    tone = "md-status-badge--green"
    fallback = "Completed"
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

function scanResultToQueueItems(res: BgScanResult): BgRemoverQueueItem[] {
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
      outputVersion: 0,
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
      outputVersion: 0,
    }
  })
}

function AlphaThumb({
  filePath,
  versionKey,
  cache,
  onRequestLoad,
}: {
  filePath: string
  versionKey: string
  cache: Record<string, string>
  onRequestLoad: (cacheKey: string, path: string, maxEdge: number) => void
}) {
  const src = cache[versionKey]
  useEffect(() => {
    if (!src && filePath) {
      onRequestLoad(versionKey, filePath, 420)
    }
  }, [src, filePath, versionKey, onRequestLoad])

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

export default function BgRemoverPanel() {
  const { bgRemover: job } = useToolJobs()
  const {
    items,
    inputDir,
    outputDir,
    modelId,
    colorMode,
    customColor,
    colorTolerance,
    edgeChokePx,
    edgeSmoothPx,
    contiguousOnly,
    recursive,
    preserveStructure,
    moveOriginals,
    running,
    stage,
    progress,
    summary,
    error,
  } = job

  const isSolidColorOnly = modelId === "solid-color"
  const effectiveColorMode: BgColorMode =
    isSolidColorOnly && colorMode === "off" ? "auto" : colorMode

  const [isDragOver, setIsDragOver] = useState(false)
  const [viewMode, setViewMode] = useState<"list" | "grid">("grid")
  const [search, setSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState("")
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [page, setPage] = useState(1)
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null)
  const fit = useFitLayout(stageEl, viewMode, 66, setPage)
  const pageSize = fit.pageSize
  const [previewItem, setPreviewItem] = useState<BgRemoverQueueItem | null>(null)
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  const [confirmCleanupOpen, setConfirmCleanupOpen] = useState(false)

  // Transparent RGBA preview cache (keyed by `${path}|${version}|${maxEdge}`)
  const [previewCache, setPreviewCache] = useState<Record<string, string>>({})
  const inflightRef = useRef<Set<string>>(new Set())

  const [openSections, setOpenSections] = useState({
    output: true,
    engine: true,
    edge: true,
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

  const requestPreview = useRef((cacheKey: string, path: string, maxEdge: number) => {
    if (!path || inflightRef.current.has(cacheKey)) return
    inflightRef.current.add(cacheKey)
    void invoke<string>("get_bg_remover_preview_data_url", { path, maxEdge })
      .then((dataUrl) => {
        if (dataUrl) {
          setPreviewCache((prev) => ({ ...prev, [cacheKey]: dataUrl }))
        }
      })
      .catch(() => {})
      .finally(() => {
        inflightRef.current.delete(cacheKey)
      })
  }).current

  const mergeIncomingItems = (
    res: BgScanResult,
    nextInputDir: string | null,
    replaceExisting: boolean
  ) => {
    const incoming = scanResultToQueueItems(res)
    updateBgRemoverJob((prev) => {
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
          void invoke<BgScanResult>("resolve_dropped_bg_remover_paths", {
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

  const selectedModelMeta =
    BG_MODEL_OPTIONS.find((m) => m.id === modelId) || BG_MODEL_OPTIONS[0]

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
      const res = await invoke<BgScanResult>("pick_bg_remover_files")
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
      const res = await invoke<BgScanResult>("scan_bg_remover_images", {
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
        updateBgRemoverJob((prev) => ({ ...prev, outputDir: folder }))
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
    updateBgRemoverJob((prev) => {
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
    updateBgRemoverJob((prev) => {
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

  const launchRemoveBgForItems = async (targetItems: BgRemoverQueueItem[]) => {
    if (targetItems.length === 0) return
    const targetIdSet = new Set(targetItems.map((i) => i.id))
    updateBgRemoverJob((prev) => ({
      ...prev,
      error: null,
      summary: null,
      stage: "loading",
      progress: { current: 0, total: targetItems.length, percent: 0, detail: "" },
      items: prev.items.map((it) =>
        targetIdSet.has(it.id)
          ? { ...it, status: "queued" as const, message: "Queued", error: null }
          : it
      ),
    }))
    try {
      const res = await invoke<{ total_files: number; output_dir: string }>(
        "start_bg_remove_batch",
        {
          request: {
            files: targetItems.map((i) => i.path),
            input_dir: inputDir,
            output_dir: outputDir,
            model_id: modelId,
            recursive,
            color_mode: effectiveColorMode,
            custom_color: toPickerHex(customColor).toUpperCase(),
            color_tolerance: colorTolerance,
            edge_choke_px: edgeChokePx,
            edge_smooth_px: edgeSmoothPx,
            contiguous_only: contiguousOnly,
            preserve_structure: preserveStructure,
            move_originals: moveOriginals,
          },
        }
      )
      updateBgRemoverJob((prev) => ({
        ...prev,
        outputDir: res.output_dir,
        running: true,
      }))
      pushToast(`Started removing background on ${res.total_files} image(s).`, "info")
    } catch (err) {
      updateBgRemoverJob((prev) => ({
        ...prev,
        running: false,
        error: typeof err === "string" ? err : "Background removal failed to start.",
      }))
      pushToast(typeof err === "string" ? err : "Background removal failed to start.", "error")
    }
  }

  const handleStart = async () => {
    const targets =
      selectedIds.size > 0
        ? items.filter((it) => selectedIds.has(it.id))
        : items.filter((it) => it.status !== "completed")
    const finalTargets = targets.length > 0 ? targets : items
    await launchRemoveBgForItems(finalTargets)
  }

  const handleRetryFailed = async () => {
    const failedItems = items.filter(
      (it) => it.status === "failed" || it.status === "cancelled"
    )
    await launchRemoveBgForItems(failedItems)
  }

  const handleCancel = async () => {
    try {
      await invoke("cancel_bg_remove_batch")
      pushToast("Stopping after current image finishes…", "warning")
    } catch {}
  }

  const displayError = error || summary?.last_error || null

  return (
    <div className="md-shell">
      <div className="md-workspace-layout">
        {/* LEFT STAGE: TOOLBAR + LIVE TRANSPARENT QUEUE/GRID + PAGINATION */}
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
                    <circle cx="6" cy="6" r="3" />
                    <circle cx="6" cy="18" r="3" />
                    <path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12" />
                  </svg>
                </div>
                <div className="md-empty-title">
                  {items.length === 0
                    ? "Drop images or folder to remove background"
                    : "No images match the active filter"}
                </div>
                <div className="md-empty-sub">
                  Supports <strong>.png, .jpg, .jpeg, .webp</strong>. Completed cutouts automatically preview over a transparency checkerboard — click any result to inspect{" "}
                  <strong>Before ⇄ After</strong> on Black, White, or Checkerboard backdrops.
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
                const isDone = item.status === "completed" && Boolean(item.outputPath)
                const isSelected = selectedIds.has(item.id)
                const thumbPath = isDone && item.outputPath ? item.outputPath : item.path
                const thumbKey = `${thumbPath}|v${item.outputVersion}|420`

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
                    <div className={`md-thumb-box ${isDone ? "md-checkerboard is-transparent" : ""}`}>
                      <AlphaThumb
                        filePath={thumbPath}
                        versionKey={thumbKey}
                        cache={previewCache}
                        onRequestLoad={requestPreview}
                      />
                    </div>
                    <div className="md-row-info">
                      <div className="md-row-name">{item.fileName}</div>
                      <div className="md-row-path tabular-nums">
                        {item.error
                          ? item.error
                          : isDone
                          ? `Transparent PNG ready · ${item.width}×${item.height} px${
                              item.outputSize ? ` · ${formatByteSize(item.outputSize)}` : ""
                            }`
                          : item.width > 0
                          ? `${item.width}×${item.height} px · ${formatByteSize(item.fileSize)}`
                          : item.path}
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      {isDone && (
                        <button
                          type="button"
                          className="md-btn md-btn--sm md-btn--soft"
                          onClick={(e) => {
                            e.stopPropagation()
                            setPreviewItem(item)
                          }}
                        >
                          Preview
                        </button>
                      )}
                      <StatusBadge
                        status={item.status}
                        label={
                          isRunning
                            ? stage === "downloading"
                              ? "Downloading…"
                              : stage === "loading"
                              ? "Loading AI…"
                              : "Removing BG…"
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
                  const isDone = item.status === "completed" && Boolean(item.outputPath)
                  const isSelected = selectedIds.has(item.id)
                  const thumbPath = isDone && item.outputPath ? item.outputPath : item.path
                  const thumbKey = `${thumbPath}|v${item.outputVersion}|420`

                  return (
                    <div
                      key={item.id}
                      className={`md-grid-card ${isRunning ? "is-running" : ""} ${
                        isSelected ? "is-selected" : ""
                      }`}
                      onClick={() => {
                        if (isDone) setPreviewItem(item)
                        else toggleSelection(item.id)
                      }}
                      onDoubleClick={() => setPreviewItem(item)}
                    >
                      <RowBorderGlow />
                      <div
                        className={`md-grid-thumb ${
                          isDone ? "md-checkerboard is-transparent" : ""
                        }`}
                      >
                        <AlphaThumb
                          filePath={thumbPath}
                          versionKey={thumbKey}
                          cache={previewCache}
                          onRequestLoad={requestPreview}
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
                            label={isDone ? "PNG Ready" : undefined}
                          />
                        </span>
                      </div>
                      <div className="md-grid-body">
                        <div className="md-grid-title">{item.fileName}</div>
                        <div className="md-grid-sub tabular-nums">
                          {item.error
                            ? item.error
                            : isDone
                            ? `Click to compare Before ⇄ After · ${
                                item.outputSize ? formatByteSize(item.outputSize) : "PNG"
                              }`
                            : item.width > 0
                            ? `${item.width}×${item.height} px · ${formatByteSize(item.fileSize)}`
                            : item.path}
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
                        <span className="md-field-hint">Transparent PNG</span>
                      </label>
                      <div className="md-path-row">
                        <input
                          type="text"
                          className="md-input"
                          placeholder="Select output directory..."
                          value={outputDir}
                          onChange={(e) =>
                            updateBgRemoverJob((prev) => ({ ...prev, outputDir: e.target.value }))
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

            {/* BOX 2: AI CUTOUT ENGINE */}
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
                  AI Cutout Engine
                </span>
                <span className="md-hud-chevron">›</span>
              </button>
              <div className="md-hud-collapse">
                <div className="md-hud-body">
                  <div className="md-hud-body-inner">
                    <div className="md-field-group">
                      <span className="md-field-label">Cutout Model</span>
                      <select
                        className="md-select"
                        disabled={running}
                        value={modelId}
                        onChange={(e) => {
                          const nextModel = e.target.value
                          updateBgRemoverJob((prev) => ({
                            ...prev,
                            modelId: nextModel,
                            colorMode:
                              nextModel === "solid-color" && prev.colorMode === "off"
                                ? "auto"
                                : prev.colorMode,
                          }))
                        }}
                      >
                        {BG_MODEL_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                      <span className="md-field-hint">{selectedModelMeta.desc}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* BOX 3: EDGE & HALO CLEANER */}
            <div className={`md-hud-section ${openSections.edge ? "is-open" : ""}`}>
              <button
                type="button"
                className="md-hud-section-head"
                onClick={() =>
                  setOpenSections((prev) => ({ ...prev, edge: !prev.edge }))
                }
              >
                <span className="md-hud-section-title">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z" />
                  </svg>
                  Edge &amp; Halo Cleaner
                </span>
                <span className="md-hud-chevron">›</span>
              </button>
              <div className="md-hud-collapse">
                <div className="md-hud-body">
                  <div className="md-hud-body-inner">
                    <div className="md-field-group">
                      <span className="md-field-label">BG Color Detection</span>
                      <div
                        className="md-preset-group"
                        style={{
                          gridTemplateColumns: isSolidColorOnly
                            ? "repeat(2, minmax(0, 1fr))"
                            : "repeat(3, minmax(0, 1fr))",
                        }}
                      >
                        {(
                          [
                            { id: "auto", label: "Auto Border" },
                            { id: "custom", label: "Custom" },
                            ...(isSolidColorOnly ? [] : [{ id: "off", label: "Off (AI)" }]),
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={running}
                            className={`md-preset-btn ${
                              effectiveColorMode === opt.id ? "is-active" : ""
                            }`}
                            onClick={() =>
                              updateBgRemoverJob((prev) => ({
                                ...prev,
                                colorMode: opt.id as BgColorMode,
                              }))
                            }
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {effectiveColorMode === "custom" && (
                      <div className="md-field-group">
                        <span className="md-field-label">Target Background Color</span>
                        <div className="md-color-row">
                          <input
                            type="color"
                            className="md-color-swatch-input"
                            disabled={running}
                            value={toPickerHex(customColor)}
                            onChange={(e) =>
                              updateBgRemoverJob((prev) => ({
                                ...prev,
                                customColor: e.target.value.toUpperCase(),
                              }))
                            }
                          />
                          <input
                            type="text"
                            className="md-input mono"
                            disabled={running}
                            maxLength={7}
                            spellCheck={false}
                            value={customColor}
                            onChange={(e) =>
                              updateBgRemoverJob((prev) => ({
                                ...prev,
                                customColor: normalizeHexInput(e.target.value),
                              }))
                            }
                          />
                        </div>
                      </div>
                    )}

                    {effectiveColorMode !== "off" && (
                      <div className="md-field-group">
                        <div className="md-field-label">
                          <span>Color Tolerance</span>
                          <span style={{ color: "var(--md-accent-bright)", fontWeight: 700 }} className="tabular-nums">
                            {colorTolerance}
                          </span>
                        </div>
                        <input
                          type="range"
                          className="md-scale-slider"
                          disabled={running}
                          min={5}
                          max={80}
                          step={1}
                          value={colorTolerance}
                          onChange={(e) =>
                            updateBgRemoverJob((prev) => ({
                              ...prev,
                              colorTolerance: Number(e.target.value),
                            }))
                          }
                        />
                      </div>
                    )}

                    <div className="md-two-col">
                      <div className="md-field-group">
                        <span className="md-field-label">Edge Depth</span>
                        <select
                          className="md-select"
                          disabled={running}
                          value={String(edgeChokePx)}
                          onChange={(e) =>
                            updateBgRemoverJob((prev) => ({
                              ...prev,
                              edgeChokePx: Number(e.target.value),
                            }))
                          }
                        >
                          {EDGE_DEPTH_OPTIONS.map((opt) => (
                            <option key={opt.value} value={String(opt.value)}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="md-field-group">
                        <span className="md-field-label">Edge Smooth</span>
                        <select
                          className="md-select"
                          disabled={running}
                          value={String(edgeSmoothPx)}
                          onChange={(e) =>
                            updateBgRemoverJob((prev) => ({
                              ...prev,
                              edgeSmoothPx: Number(e.target.value),
                            }))
                          }
                        >
                          {EDGE_SMOOTH_OPTIONS.map((opt) => (
                            <option key={opt.value} value={String(opt.value)}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {isSolidColorOnly && (
                      <div className="md-switch-row">
                        <span>Keep Enclosed Inner Colors (Eyes/Details)</span>
                        <button
                          type="button"
                          className={`md-switch ${contiguousOnly ? "is-on" : ""}`}
                          disabled={running}
                          onClick={() =>
                            updateBgRemoverJob((prev) => ({
                              ...prev,
                              contiguousOnly: !prev.contiguousOnly,
                            }))
                          }
                        />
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
                          updateBgRemoverJob((prev) => ({ ...prev, recursive: !prev.recursive }))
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
                          updateBgRemoverJob((prev) => ({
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
                            updateBgRemoverJob((prev) => ({ ...prev, moveOriginals: false }))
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
                          Source cleanup active: originals are removed only after each transparent PNG is verified saved.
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
                ? stage === "downloading" || stage === "loading"
                  ? progress.detail || "Preparing AI model…"
                  : `Removing BG ${progress.current}/${progress.total}`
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
                  ? `Remove BG (${selectedIds.size})`
                  : "Start Remove BG"}
              </span>
            </button>
          )}
        </div>
      </footer>

      {/* INTERACTIVE BEFORE/AFTER & BACKDROP TESTER MODAL */}
      {activePreviewItem && (
        <CutoutPreviewModal
          item={activePreviewItem}
          running={running}
          cache={previewCache}
          onRequestLoad={requestPreview}
          onReprocess={() => void launchRemoveBgForItems([activePreviewItem])}
          onOpenOutput={() =>
            void handleOpenFolder(
              outputDir || activePreviewItem.path.replace(/[\\/][^\\/]+$/, "")
            )
          }
          onClose={() => setPreviewItem(null)}
        />
      )}

      {/* CONFIRM SOURCE CLEANUP MODAL */}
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
              Original source images will be permanently removed right after each transparent PNG output file is verified saved on disk. Deletion is skipped if you click Stop.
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
                    updateBgRemoverJob((prev) => ({ ...prev, moveOriginals: true }))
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
   Subcomponent: Interactive Before/After Cutout Viewer & Backdrop Tester Modal
   ============================================================================= */

function CutoutPreviewModal({
  item,
  running,
  cache,
  onRequestLoad,
  onReprocess,
  onOpenOutput,
  onClose,
}: {
  item: BgRemoverQueueItem
  running: boolean
  cache: Record<string, string>
  onRequestLoad: (cacheKey: string, path: string, maxEdge: number) => void
  onReprocess: () => void
  onOpenOutput: () => void
  onClose: () => void
}) {
  const MIN_ZOOM = 1
  const MAX_ZOOM = 8

  const hasOutput = item.status === "completed" && Boolean(item.outputPath)
  const [compareMode, setCompareMode] = useState<"split" | "result">(
    hasOutput ? "split" : "result"
  )
  const [splitPos, setSplitPos] = useState(50)
  const [backdrop, setBackdrop] = useState<BackdropMode>("checkerboard")
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [isPanning, setIsPanning] = useState(false)
  const [isDraggingSplit, setIsDraggingSplit] = useState(false)

  const stageRef = useRef<HTMLDivElement | null>(null)
  const zoomRef = useRef(1)
  const panRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })

  const origKey = `${item.path}|v0|1280`
  const outKey = item.outputPath ? `${item.outputPath}|v${item.outputVersion}|1280` : ""
  const fullOrigKey = `${item.path}|v0|0`
  const fullOutKey = item.outputPath ? `${item.outputPath}|v${item.outputVersion}|0` : ""

  const origSrc = cache[fullOrigKey] || cache[origKey]
  const outSrc = (fullOutKey && cache[fullOutKey]) || (outKey ? cache[outKey] : undefined)
  const isFullResReady = hasOutput
    ? Boolean(fullOutKey && cache[fullOutKey])
    : Boolean(cache[fullOrigKey])

  // Load fast 1280px preview immediately on open
  useEffect(() => {
    if (!cache[origKey] && item.path) {
      onRequestLoad(origKey, item.path, 1280)
    }
    if (hasOutput && item.outputPath && !cache[outKey]) {
      onRequestLoad(outKey, item.outputPath, 1280)
    }
  }, [cache, origKey, outKey, item.path, item.outputPath, hasOutput, onRequestLoad])

  // Upgrade seamlessly to full native resolution once user zooms in
  useEffect(() => {
    if (zoom <= 1.15) return
    if (!cache[fullOrigKey] && item.path) {
      onRequestLoad(fullOrigKey, item.path, 0)
    }
    if (hasOutput && item.outputPath && !cache[fullOutKey]) {
      onRequestLoad(fullOutKey, item.outputPath, 0)
    }
  }, [zoom, cache, fullOrigKey, fullOutKey, item.path, item.outputPath, hasOutput, onRequestLoad])

  // Reset zoom/pan when switching to another item
  useEffect(() => {
    zoomRef.current = 1
    panRef.current = { x: 0, y: 0 }
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [item.id])

  const clampPan = useCallback((x: number, y: number, scale: number) => {
    if (scale <= 1.001) return { x: 0, y: 0 }
    const rect = stageRef.current?.getBoundingClientRect()
    const w = rect?.width ?? 860
    const h = rect?.height ?? 430
    const maxX = (w * (scale - 1)) / 2 + 80
    const maxY = (h * (scale - 1)) / 2 + 80
    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    }
  }, [])

  const applyZoomAt = useCallback(
    (targetZoom: number, clientX?: number, clientY?: number) => {
      const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetZoom))
      if (clamped <= 1.001) {
        zoomRef.current = 1
        panRef.current = { x: 0, y: 0 }
        setZoom(1)
        setPan({ x: 0, y: 0 })
        return
      }
      const prevZoom = zoomRef.current
      const prevPan = panRef.current
      const ratio = clamped / prevZoom
      let nextX = prevPan.x * ratio
      let nextY = prevPan.y * ratio

      if (clientX != null && clientY != null && stageRef.current) {
        const rect = stageRef.current.getBoundingClientRect()
        const relX = clientX - (rect.left + rect.width / 2)
        const relY = clientY - (rect.top + rect.height / 2)
        nextX = relX - (relX - prevPan.x) * ratio
        nextY = relY - (relY - prevPan.y) * ratio
      }

      const nextPan = clampPan(nextX, nextY, clamped)
      zoomRef.current = clamped
      panRef.current = nextPan
      setZoom(clamped)
      setPan(nextPan)
    },
    [clampPan]
  )

  const resetZoom = useCallback(() => {
    zoomRef.current = 1
    panRef.current = { x: 0, y: 0 }
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [])

  // Non-passive wheel listener for smooth zoom-to-cursor without scrolling the modal
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const factor = Math.exp(-e.deltaY * 0.0018)
      applyZoomAt(zoomRef.current * factor, e.clientX, e.clientY)
    }
    el.addEventListener("wheel", handleWheel, { passive: false })
    return () => {
      el.removeEventListener("wheel", handleWheel)
    }
  }, [applyZoomAt])

  // Keyboard shortcuts while preview modal is open (+, -, 0, Escape)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose()
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault()
        applyZoomAt(zoomRef.current * 1.25)
      } else if (e.key === "-") {
        e.preventDefault()
        applyZoomAt(zoomRef.current / 1.25)
      } else if (e.key === "0") {
        e.preventDefault()
        resetZoom()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [applyZoomAt, resetZoom, onClose])

  // Click-and-drag pan on the stage when zoomed > 100%
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || zoomRef.current <= 1.001) return
    e.preventDefault()
    const startX = e.clientX
    const startY = e.clientY
    const startPan = panRef.current
    setIsPanning(true)

    const onMove = (ev: PointerEvent) => {
      const nextPan = clampPan(
        startPan.x + (ev.clientX - startX),
        startPan.y + (ev.clientY - startY),
        zoomRef.current
      )
      panRef.current = nextPan
      setPan(nextPan)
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

  // Dragging the Before/After split divider handle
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

  // Double-click toggles between 100% Fit and 250% zoom at cursor
  const handleStageDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (zoomRef.current > 1.01) {
      resetZoom()
    } else {
      applyZoomAt(2.5, e.clientX, e.clientY)
    }
  }

  const backdropClass =
    backdrop === "black"
      ? "md-backdrop--black"
      : backdrop === "white"
      ? "md-backdrop--white"
      : backdrop === "green"
      ? "md-backdrop--green"
      : "md-checkerboard"

  const isZoomed = zoom > 1.001
  const zoomPercent = Math.round(zoom * 100)
  const viewportStyle = {
    transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
  }
  const pixelCrispClass = zoom >= 5 ? "is-pixelated" : ""

  return (
    <div className="md-modal-backdrop" onClick={onClose}>
      <div className="md-modal-dialog" style={{ maxWidth: 920 }} onClick={(e) => e.stopPropagation()}>
        <div className="md-modal-head">
          <div style={{ minWidth: 0 }}>
            <strong style={{ fontSize: 14 }}>{item.fileName}</strong>
            <div
              className="md-field-hint mono"
              style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            >
              {item.outputPath || item.path}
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
                className={`md-seg-btn ${compareMode === "split" ? "is-active" : ""}`}
                disabled={!hasOutput}
                onClick={() => setCompareMode("split")}
              >
                Before ⇄ After
              </button>
              <button
                type="button"
                className={`md-seg-btn ${compareMode === "result" ? "is-active" : ""}`}
                onClick={() => setCompareMode("result")}
              >
                {hasOutput ? "Result Only" : "Original"}
              </button>
            </div>

            <div className="md-backdrop-pills" role="group" aria-label="Backdrop Tester">
              <button
                type="button"
                className={`md-backdrop-pill ${backdrop === "checkerboard" ? "is-active" : ""}`}
                onClick={() => setBackdrop("checkerboard")}
              >
                <span className="md-backdrop-swatch md-checkerboard" />
                <span>Transparent</span>
              </button>
              <button
                type="button"
                className={`md-backdrop-pill ${backdrop === "black" ? "is-active" : ""}`}
                onClick={() => setBackdrop("black")}
              >
                <span className="md-backdrop-swatch" style={{ background: "#000000" }} />
                <span>Black (Halo Check)</span>
              </button>
              <button
                type="button"
                className={`md-backdrop-pill ${backdrop === "white" ? "is-active" : ""}`}
                onClick={() => setBackdrop("white")}
              >
                <span className="md-backdrop-swatch" style={{ background: "#ffffff" }} />
                <span>White</span>
              </button>
              <button
                type="button"
                className={`md-backdrop-pill ${backdrop === "green" ? "is-active" : ""}`}
                onClick={() => setBackdrop("green")}
              >
                <span className="md-backdrop-swatch" style={{ background: "#00b140" }} />
                <span>Contrast</span>
              </button>
            </div>
          </div>

          {/* COMPARE / RESULT CANVAS WITH SCROLL ZOOM & DRAG PAN */}
          <div
            ref={stageRef}
            className={`md-compare-stage ${backdropClass} ${
              isZoomed ? (isPanning ? "is-panning" : "is-zoomed") : ""
            }`}
            onPointerDown={handleStagePointerDown}
            onDoubleClick={handleStageDoubleClick}
          >
            {hasOutput && compareMode === "split" ? (
              <>
                <span className="md-compare-label md-compare-label--left">Before</span>
                <span className="md-compare-label md-compare-label--right">After (PNG)</span>
                {/* Bottom layer: AFTER (Transparent Cutout over chosen backdrop) */}
                <div className="md-compare-layer">
                  <div className={`md-compare-viewport ${pixelCrispClass}`} style={viewportStyle}>
                    {outSrc ? (
                      <img src={outSrc} alt="Cutout Result" draggable={false} />
                    ) : (
                      <span className="md-field-hint">Loading transparent preview…</span>
                    )}
                  </div>
                </div>
                {/* Top clipped layer: BEFORE (Original) */}
                <div
                  className="md-compare-layer"
                  style={{
                    clipPath: `inset(0 ${100 - splitPos}% 0 0)`,
                    background: "#14161a",
                  }}
                >
                  <div className={`md-compare-viewport ${pixelCrispClass}`} style={viewportStyle}>
                    {origSrc ? (
                      <img src={origSrc} alt="Original" draggable={false} />
                    ) : (
                      <span className="md-field-hint">Loading original…</span>
                    )}
                  </div>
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
                  <div className="md-compare-handle" title="Drag to compare Before / After">
                    ⇄
                  </div>
                </div>
              </>
            ) : (
              <div className="md-compare-layer">
                <div className={`md-compare-viewport ${pixelCrispClass}`} style={viewportStyle}>
                  {hasOutput ? (
                    outSrc ? (
                      <img src={outSrc} alt="Cutout Result" draggable={false} />
                    ) : (
                      <span className="md-field-hint">Loading transparent preview…</span>
                    )
                  ) : origSrc ? (
                    <img src={origSrc} alt="Original" draggable={false} />
                  ) : (
                    <span className="md-field-hint">Loading preview…</span>
                  )}
                </div>
              </div>
            )}

            {/* Floating Zoom HUD */}
            <div
              className="md-zoom-hud"
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <span className="md-zoom-hint">
                {isZoomed
                  ? isFullResReady
                    ? "HD 1:1 · Drag to pan"
                    : "Loading HD…"
                  : "Scroll to zoom · Double-click"}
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
                  disabled={zoom >= MAX_ZOOM - 0.01}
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

          <div
            className="md-settings-panel"
            style={{
              padding: "9px 12px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
              fontSize: 11.5,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <StatusBadge status={item.status} />
              <span className="mono tabular-nums" style={{ color: "var(--md-text-secondary)" }}>
                {item.width} × {item.height} px · Original {formatByteSize(item.fileSize)}
                {item.outputSize ? ` → PNG ${formatByteSize(item.outputSize)}` : ""}
              </span>
            </div>
            {item.error && <span style={{ color: "var(--md-red)" }}>{item.error}</span>}
          </div>
        </div>

        <div className="md-modal-foot">
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="md-btn md-btn--soft"
              disabled={running}
              onClick={onReprocess}
            >
              {running ? "Processing…" : "Re-Process This Image"}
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
