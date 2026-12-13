// =============================================================================
// StockStudio Pro — Persistent Background Tool Job Store
//
// Keeps live state & Tauri event listeners alive across view switches for:
//   - SVG -> EPS Converter
//   - AI Image Upscaler
//   - AI Background Remover
// Switching to Dashboard, Google Flow, AIO Metadata, or Settings NEVER loses
// active download/processing progress or completion results.
// =============================================================================

import { useSyncExternalStore } from "react"
import { listen } from "@tauri-apps/api/event"

export interface VectorOptimizeStats {
  width_pt: number
  height_pt: number
  shapes_before: number
  shapes_after: number
  nodes_before: number
  nodes_after: number
  stray_removed: number
  duplicates_removed: number
  open_paths_closed: number
  colors_before?: number
  colors_count: number
  background_solidified?: boolean
}

export interface OptimizedFileRecord {
  file_name: string
  input_path: string
  output_path: string
  stats: VectorOptimizeStats
}

export type VectorOptimizerMode = "logo-mascot" | "pattern"
export type AutoTraceMode = "logo-mascot" | "illustration" | "line-art" | "pattern"
export type ColorMergePreset = "smart" | "medium" | "strong"

export interface ConverterJobSummary {
  total: number
  succeeded: number
  failed: number
  skipped: number
  cancelled: boolean
  output_dir: string
  total_ms: number
  shapes_before?: number
  shapes_after?: number
  nodes_before?: number
  nodes_after?: number
  stray_removed?: number
  duplicates_removed?: number
  open_paths_closed?: number
  colors_before?: number
  colors_after?: number
  backgrounds_solidified?: number
  mode?: VectorOptimizerMode
  color_merge?: ColorMergePreset
  last_error?: string | null
  files?: OptimizedFileRecord[]
}

export type ConverterItemStatus =
  | "queued"
  | "running"
  | "completed"
  | "skipped"
  | "failed"
  | "cancelled"

export interface ConverterQueueItem {
  id: string
  path: string
  fileName: string
  fileSize: number
  status: ConverterItemStatus
  message: string
  outputPath?: string | null
  outputSize?: number | null
  stats?: VectorOptimizeStats | null
  error?: string | null
  version: number
}

export interface ConverterJobState {
  selectedFiles: string[]
  items: ConverterQueueItem[]
  sourceLabel: string
  inputDir: string | null
  outputDir: string
  mode: VectorOptimizerMode
  colorMerge: ColorMergePreset
  upSize: boolean
  removeOutlines: boolean
  combineByColor: boolean
  recursive: boolean
  preserveStructure: boolean
  overwriteExisting: boolean
  moveOriginals: boolean
  running: boolean
  progress: { current: number; total: number; fileName: string }
  summary: ConverterJobSummary | null
  error: string | null
}

export interface AutoTraceJobSummary {
  total: number
  succeeded: number
  failed: number
  skipped: number
  cancelled: boolean
  output_dir: string
  total_ms: number
  shapes_after?: number
  nodes_after?: number
  colors_after?: number
  backgrounds_solidified?: number
  mode?: AutoTraceMode
  color_merge?: ColorMergePreset
  remove_bg?: boolean
  ai_enhance?: boolean
  last_error?: string | null
  files?: OptimizedFileRecord[]
}

export type AutoTraceItemStatus =
  | "queued"
  | "running"
  | "completed"
  | "skipped"
  | "failed"
  | "cancelled"

export interface AutoTraceQueueItem {
  id: string
  path: string
  fileName: string
  extension: string
  width: number
  height: number
  fileSize: number
  status: AutoTraceItemStatus
  message: string
  outputPath?: string | null
  outputSize?: number | null
  stats?: VectorOptimizeStats | null
  error?: string | null
  version: number
}

export interface AutoTraceJobState {
  selectedFiles: string[]
  items: AutoTraceQueueItem[]
  sourceLabel: string
  inputDir: string | null
  outputDir: string
  mode: AutoTraceMode
  colorMerge: ColorMergePreset
  tracerEngine: string
  removeBg: boolean
  aiEnhance: boolean
  recursive: boolean
  preserveStructure: boolean
  overwriteExisting: boolean
  moveOriginals: boolean
  running: boolean
  progress: { current: number; total: number; fileName: string }
  summary: AutoTraceJobSummary | null
  error: string | null
}

export interface UpscalerJobSummary {
  total: number
  succeeded: number
  skipped?: number
  failed: number
  cancelled: boolean
  output_dir: string
  total_ms: number
}

export type UpscalerItemStatus =
  | "queued"
  | "running"
  | "completed"
  | "skipped"
  | "failed"
  | "cancelled"

export interface UpscalerQueueItem {
  id: string
  path: string
  fileName: string
  extension: string
  width: number
  height: number
  fileSize: number
  status: UpscalerItemStatus
  message: string
  outputPath?: string | null
  outputWidth?: number | null
  outputHeight?: number | null
  outputSize?: number | null
  error?: string | null
}

export interface UpscalerJobState {
  selectedFiles: string[]
  items: UpscalerQueueItem[]
  singleFileName: string
  inputDir: string | null
  outputDir: string
  modelId: string
  scaleFactor: 1 | 2 | 3 | 4
  recursive: boolean
  preserveStructure: boolean
  moveOriginals: boolean
  running: boolean
  stage: "downloading" | "upscaling"
  progress: { current: number; total: number; percent: number; detail: string }
  summary: UpscalerJobSummary | null
  error: string | null
}

export interface BgRemoverJobSummary {
  total: number
  succeeded: number
  failed: number
  cancelled: boolean
  output_dir: string
  total_ms: number
  last_error?: string | null
}

export type BgColorMode = "auto" | "custom" | "off"

export type BgRemoverItemStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"

export interface BgRemoverQueueItem {
  id: string
  path: string
  fileName: string
  extension: string
  width: number
  height: number
  fileSize: number
  status: BgRemoverItemStatus
  message: string
  outputPath?: string | null
  outputSize?: number | null
  outputVersion: number
  error?: string | null
}

export interface BgRemoverJobState {
  selectedFiles: string[]
  items: BgRemoverQueueItem[]
  singleFileName: string
  inputDir: string | null
  outputDir: string
  modelId: string
  colorMode: BgColorMode
  customColor: string
  colorTolerance: number
  edgeChokePx: number
  edgeSmoothPx: number
  contiguousOnly: boolean
  recursive: boolean
  preserveStructure: boolean
  moveOriginals: boolean
  running: boolean
  stage: "downloading" | "loading" | "processing"
  progress: { current: number; total: number; percent: number; detail: string }
  summary: BgRemoverJobSummary | null
  error: string | null
}

export interface ToolJobsSnapshot {
  converter: ConverterJobState
  autoTrace: AutoTraceJobState
  upscaler: UpscalerJobState
  bgRemover: BgRemoverJobState
}

let state: ToolJobsSnapshot = {
  converter: {
    selectedFiles: [],
    items: [],
    sourceLabel: "",
    inputDir: null,
    outputDir: "",
    mode: "logo-mascot",
    colorMerge: "smart",
    upSize: true,
    removeOutlines: true,
    combineByColor: true,
    recursive: true,
    preserveStructure: true,
    overwriteExisting: true,
    moveOriginals: false,
    running: false,
    progress: { current: 0, total: 0, fileName: "" },
    summary: null,
    error: null,
  },
  autoTrace: {
    selectedFiles: [],
    items: [],
    sourceLabel: "",
    inputDir: null,
    outputDir: "",
    mode: "logo-mascot",
    colorMerge: "smart",
    tracerEngine: "subpixel-local",
    removeBg: false,
    aiEnhance: true,
    recursive: true,
    preserveStructure: true,
    overwriteExisting: true,
    moveOriginals: false,
    running: false,
    progress: { current: 0, total: 0, fileName: "" },
    summary: null,
    error: null,
  },
  upscaler: {
    selectedFiles: [],
    items: [],
    singleFileName: "",
    inputDir: null,
    outputDir: "",
    modelId: "auto",
    scaleFactor: 4,
    recursive: true,
    preserveStructure: true,
    moveOriginals: false,
    running: false,
    stage: "upscaling",
    progress: { current: 0, total: 0, percent: 0, detail: "" },
    summary: null,
    error: null,
  },
  bgRemover: {
    selectedFiles: [],
    items: [],
    singleFileName: "",
    inputDir: null,
    outputDir: "",
    modelId: "auto",
    colorMode: "auto",
    customColor: "#FFFFFF",
    colorTolerance: 22,
    edgeChokePx: 1,
    edgeSmoothPx: 1.6,
    contiguousOnly: true,
    recursive: true,
    preserveStructure: true,
    moveOriginals: false,
    running: false,
    stage: "processing",
    progress: { current: 0, total: 0, percent: 0, detail: "" },
    summary: null,
    error: null,
  },
}

const listeners = new Set<() => void>()
let initialized = false

function emitChange() {
  listeners.forEach((fn) => fn())
}

export function updateConverterJob(
  updater: (prev: ConverterJobState) => ConverterJobState
) {
  state = { ...state, converter: updater(state.converter) }
  emitChange()
}

export function updateAutoTraceJob(
  updater: (prev: AutoTraceJobState) => AutoTraceJobState
) {
  state = { ...state, autoTrace: updater(state.autoTrace) }
  emitChange()
}

export function updateUpscalerJob(
  updater: (prev: UpscalerJobState) => UpscalerJobState
) {
  state = { ...state, upscaler: updater(state.upscaler) }
  emitChange()
}

export function updateBgRemoverJob(
  updater: (prev: BgRemoverJobState) => BgRemoverJobState
) {
  state = { ...state, bgRemover: updater(state.bgRemover) }
  emitChange()
}

export function initToolJobListeners() {
  if (initialized) return
  initialized = true

  void listen<{
    current: number
    total: number
    source_path?: string
    file_name: string
    output_path?: string | null
    output_size?: number | null
    status: "processing" | "ok" | "skipped" | "error"
    message: string
    duration_ms?: number
    stats?: VectorOptimizeStats | null
  }>("stockstudio-converter-progress", (event) => {
    const p = event.payload
    const srcNorm = (p.source_path || "").toLowerCase()
    updateConverterJob((prev) => {
      let nextItems = prev.items
      if (srcNorm && prev.items.length > 0) {
        nextItems = prev.items.map((item) => {
          if (item.path.toLowerCase() !== srcNorm) return item
          if (p.status === "processing") {
            return {
              ...item,
              status: "running",
              message: p.message || "Optimizing vector…",
              error: null,
            }
          }
          if (p.status === "ok") {
            return {
              ...item,
              status: "completed",
              message: p.message || "Optimized",
              outputPath: p.output_path ?? item.outputPath,
              outputSize: p.output_size ?? item.outputSize,
              stats: p.stats ?? item.stats,
              version: item.version + 1,
              error: null,
            }
          }
          if (p.status === "skipped") {
            return {
              ...item,
              status: "skipped",
              message: p.message || "Skipped",
              outputPath: p.output_path ?? item.outputPath,
              outputSize: p.output_size ?? item.outputSize,
              error: null,
            }
          }
          return {
            ...item,
            status: "failed",
            message: p.message || "Optimization failed",
            error: p.message || "Optimization failed",
          }
        })
      }
      return {
        ...prev,
        items: nextItems,
        running: true,
        progress: { current: p.current, total: p.total, fileName: p.file_name },
        error: p.status === "error" ? p.message : prev.error,
      }
    })
  })

  void listen<ConverterJobSummary>("stockstudio-converter-done", (event) => {
    const p = event.payload
    updateConverterJob((prev) => {
      const nextItems = prev.items.map((item) => {
        if (item.status === "running") {
          return {
            ...item,
            status: p.cancelled ? ("cancelled" as const) : ("queued" as const),
            message: p.cancelled ? "Cancelled" : item.message,
          }
        }
        return item
      })
      return {
        ...prev,
        items: nextItems,
        running: false,
        summary: p,
        error: p.last_error ?? prev.error,
        outputDir: p.output_dir || prev.outputDir,
      }
    })
  })

  void listen<{
    current: number
    total: number
    source_path?: string
    file_name: string
    output_path?: string | null
    output_size?: number | null
    status: "info" | "processing" | "ok" | "skipped" | "error"
    message: string
    duration_ms?: number
    stats?: VectorOptimizeStats | null
  }>("stockstudio-autotrace-progress", (event) => {
    const p = event.payload
    const srcNorm = (p.source_path || "").toLowerCase()
    updateAutoTraceJob((prev) => {
      let nextItems = prev.items
      if (srcNorm && prev.items.length > 0) {
        nextItems = prev.items.map((item) => {
          if (item.path.toLowerCase() !== srcNorm) return item
          if (p.status === "processing" || p.status === "info") {
            return {
              ...item,
              status: "running",
              message: p.message || "Tracing…",
              error: null,
            }
          }
          if (p.status === "ok") {
            return {
              ...item,
              status: "completed",
              message: p.message || "Traced to EPS",
              outputPath: p.output_path ?? item.outputPath,
              outputSize: p.output_size ?? item.outputSize,
              stats: p.stats ?? item.stats,
              version: item.version + 1,
              error: null,
            }
          }
          if (p.status === "skipped") {
            return {
              ...item,
              status: "skipped",
              message: p.message || "Skipped",
              outputPath: p.output_path ?? item.outputPath,
              outputSize: p.output_size ?? item.outputSize,
              error: null,
            }
          }
          return {
            ...item,
            status: "failed",
            message: p.message || "Auto-trace failed",
            error: p.message || "Auto-trace failed",
          }
        })
      }
      return {
        ...prev,
        items: nextItems,
        running: true,
        progress: { current: p.current, total: p.total, fileName: p.file_name },
        error: p.status === "error" ? p.message : prev.error,
      }
    })
  })

  void listen<AutoTraceJobSummary>("stockstudio-autotrace-done", (event) => {
    const p = event.payload
    updateAutoTraceJob((prev) => {
      const nextItems = prev.items.map((item) => {
        if (item.status === "running") {
          return {
            ...item,
            status: p.cancelled ? ("cancelled" as const) : ("queued" as const),
            message: p.cancelled ? "Cancelled" : item.message,
          }
        }
        return item
      })
      return {
        ...prev,
        items: nextItems,
        running: false,
        summary: p,
        error: p.last_error ?? prev.error,
        outputDir: p.output_dir || prev.outputDir,
      }
    })
  })

  void listen<{
    stage: "downloading" | "upscaling"
    current: number
    total: number
    percent: number
    source_path?: string
    file_name: string
    status: "ok" | "skipped" | "error" | "info"
    message: string
    output_path?: string | null
    output_width?: number | null
    output_height?: number | null
    output_size?: number | null
  }>("stockstudio-upscaler-progress", (event) => {
    const p = event.payload
    updateUpscalerJob((prev) => {
      const targetKey = (p.source_path || "").toLowerCase()
      const nextItems =
        p.stage === "upscaling" && targetKey
          ? prev.items.map((it) => {
              if (it.path.toLowerCase() !== targetKey) return it
              if (p.status === "info") {
                return { ...it, status: "running" as const, message: p.message, error: null }
              }
              if (p.status === "ok") {
                return {
                  ...it,
                  status: "completed" as const,
                  message: p.message,
                  outputPath: p.output_path ?? it.outputPath,
                  outputWidth: p.output_width ?? it.outputWidth,
                  outputHeight: p.output_height ?? it.outputHeight,
                  outputSize: p.output_size ?? it.outputSize,
                  error: null,
                }
              }
              if (p.status === "skipped") {
                return { ...it, status: "skipped" as const, message: p.message, error: null }
              }
              return { ...it, status: "failed" as const, message: p.message, error: p.message }
            })
          : prev.items
      return {
        ...prev,
        running: true,
        stage: p.stage,
        items: nextItems,
        error: p.status === "error" ? p.message : prev.error,
        progress: {
          current: p.current,
          total: p.total,
          percent: p.percent,
          detail: p.stage === "downloading" ? p.message : p.file_name,
        },
      }
    })
  })

  void listen<UpscalerJobSummary>("stockstudio-upscaler-done", (event) => {
    const p = event.payload
    updateUpscalerJob((prev) => ({
      ...prev,
      running: false,
      summary: p,
      outputDir: p.output_dir || prev.outputDir,
      items: prev.items.map((it) => {
        if (p.cancelled && (it.status === "running" || it.status === "queued")) {
          return { ...it, status: "cancelled" as const, message: "Cancelled" }
        }
        if (it.status === "running") {
          return { ...it, status: p.failed > 0 ? ("failed" as const) : ("completed" as const) }
        }
        return it
      }),
    }))
  })

  void listen<{
    stage: "downloading" | "loading" | "processing"
    current: number
    total: number
    percent: number
    source_path?: string
    file_name: string
    status: "ok" | "error" | "info"
    message: string
    output_path?: string | null
    output_size?: number | null
  }>("stockstudio-bgremover-progress", (event) => {
    const p = event.payload
    updateBgRemoverJob((prev) => {
      const targetKey = (p.source_path || "").toLowerCase()
      const nextItems =
        p.stage === "processing" && targetKey
          ? prev.items.map((it) => {
              if (it.path.toLowerCase() !== targetKey) return it
              if (p.status === "info") {
                return { ...it, status: "running" as const, message: p.message, error: null }
              }
              if (p.status === "ok") {
                return {
                  ...it,
                  status: "completed" as const,
                  message: "Transparent PNG ready",
                  outputPath: p.output_path ?? it.outputPath,
                  outputSize: p.output_size ?? it.outputSize,
                  outputVersion: it.outputVersion + 1,
                  error: null,
                }
              }
              return { ...it, status: "failed" as const, message: p.message, error: p.message }
            })
          : prev.items
      return {
        ...prev,
        running: true,
        stage: p.stage,
        items: nextItems,
        error: p.status === "error" ? p.message : prev.error,
        progress: {
          current: p.current,
          total: p.total,
          percent: p.percent,
          detail: p.stage === "processing" ? p.file_name : p.message,
        },
      }
    })
  })

  void listen<BgRemoverJobSummary>("stockstudio-bgremover-done", (event) => {
    const p = event.payload
    updateBgRemoverJob((prev) => ({
      ...prev,
      running: false,
      summary: p,
      error: p.last_error ?? prev.error,
      outputDir: p.output_dir || prev.outputDir,
      items: prev.items.map((it) => {
        if (p.cancelled && (it.status === "running" || it.status === "queued")) {
          return { ...it, status: "cancelled" as const, message: "Cancelled" }
        }
        if (it.status === "running") {
          return { ...it, status: p.failed > 0 ? ("failed" as const) : ("completed" as const) }
        }
        return it
      }),
    }))
  })
}

export function useToolJobs(): ToolJobsSnapshot {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => state,
    () => state
  )
}
