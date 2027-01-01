// =============================================================================
// StockStudio Pro — Motion Studio v2 (Split Studio HUD + Procedural Engine)
//
// Adopts the unified Split Studio HUD layout (`.md-shell` / `.md-workspace-layout`
// / `.md-hud-sidebar` / `.md-hud-footer`) shared with Upscaler, Remove BG, and
// Metadata, while maximizing Code-to-Video capabilities:
// - Direct Theme/Keyword input + Auto/Manual Style Dropdown + `[⊞]` Style Preview Pop-up
// - Zero-API-Key Free Web AI Bridge (ChatGPT / Claude / Gemini Web) + optional API Key
// - Non-destructive Version History (`v1`, `v2`, `v3`... + Synchronized Split Compare)
// - Visual Frame Annotator (`● Pin`, `▢ Box Region`, `✎ Directional Pencil Stroke`)
// - Automated Motion Check Frame-by-Frame Motion & Loop QA
// - Multi-Asset Reference Images/Logos + Deterministic 2x SSAA Video Export
// =============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import "../styles/motion-studio.css"
import "../styles/motion-timeline.css"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import {
  captureRealPresetPoster,
  startDirectHoverPreview,
} from "../motion/hover-preview-engine"
import {
  clearExportedUnpinnedMotionProjects,
  deleteMotionProject,
  deriveMotionProjectTitle,
  downscaleThumbnailDataUrl,
  duplicateMotionProject,
  generateMotionProjectId,
  getLastActiveMotionProjectId,
  isMotionProjectExported,
  listMotionProjects,
  MAX_AUTO_UNPINNED_PROJECTS,
  MotionSavedProject,
  renameMotionProject,
  setLastActiveMotionProjectId,
  togglePinMotionProject,
  upsertMotionProject,
} from "../motion/project-store"
import {
  getMotionSession,
  patchMotionSession,
} from "../motion/session-store"
import {
  buildMotionSkillPrompt,
  extractMotionCodeFromAiResponse,
  inferDimensionFromSceneCode,
  looksLikeNonJsAnswer,
} from "../motion/skill-prompt"
import { MarketLangSwitch } from "./MarketInsightPanel"
import {
  loadMarketLang,
  saveMarketLang,
  type MarketLang,
} from "../market/market-i18n"
import {
  getMotionStyleGuidance,
  getPurposeLabel,
  MOTION_STYLE_OPTGROUP_PURPOSES,
  MOTION_STYLE_PURPOSE_TABS,
  MOTION_STYLE_UI_TEXT,
  recommendMotionStyles,
  type MotionStylePurposeId,
} from "../motion/style-guidance"
import {
  formatMotionVersionStyleBadge,
  getMotionStyleById,
  MOTION_STYLES,
} from "../motion/styles-catalog"
import {
  analyzeImageVisualFingerprint,
  composeWebAiBridgeImage,
  copyPngDataUrlToClipboard,
} from "../motion/visual-bridge"
import {
  MotionAnnotationNote,
  MotionAnnotationTool,
  MotionAspectId,
  MotionBackdropMode,
  MotionCheckReport,
  MotionCutVersion,
  MotionDimension,
  MotionExportFormat,
  MotionLayerDescriptor,
  MotionLayerOverridesMap,
  MotionParamControl,
  MotionParamValues,
  MotionPreviewableSpec,
  MotionProjectConfig,
  MotionRefAsset,
  MotionRefAssetMode,
  MotionResolutionId,
  ParentToSandboxMessage,
  resolveBottomToTopLayerOrder,
  resolveCanvasDimensions,
  SandboxToParentMessage,
} from "../motion/types"

export interface MotionWebAccountItem {
  id: string
  name: string
  providerName: string
}

interface ExternalToolInfo {
  id: string
  name: string
  purpose: string
  installed: boolean
  path: string | null
  source: string
  version: string
  target_version: string
}

interface DepProgressPayload {
  tool_id: string
  status: string
  percent: number
  detail: string
  error: string | null
}

interface MotionExportSessionInfo {
  session_id: string
  output_path: string
  format: string
}

interface MotionExportResult {
  output_path: string
  bytes: number
  frames_encoded: number
  elapsed_ms: number
}

function StatusBadge({ status, label }: { status: string; label?: string }) {
  const s = (status || "").toLowerCase()
  let tone = ""
  let fallback = status || "Ready"
  if (s === "running") {
    tone = "md-status-badge--running"
    fallback = "Rendering…"
  } else if (s === "completed" || s === "ready") {
    tone = "md-status-badge--green"
    fallback = "Ready"
  } else if (s === "failed" || s === "error") {
    tone = "md-status-badge--red"
    fallback = "Error"
  } else if (s === "warn" || s === "idle") {
    tone = "md-status-badge--amber"
    fallback = "Idle"
  }
  return <span className={`md-status-badge ${tone}`}>{label || fallback}</span>
}

function exportFormatExt(fmt: MotionExportFormat): string {
  switch (fmt) {
    case "mp4":
      return "mp4"
    case "mov":
    case "mov_alpha":
      return "mov"
    case "gif":
      return "gif"
  }
}

function slugifyStem(raw: string): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 38)
  return s || "motion-scene"
}

function sanitizeFileNameStem(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/\.(mp4|mov|gif)$/i, "")
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, "-")
    .replace(/\.+$/g, "")
    .trim()
  return cleaned || fallback
}

const MOTION_DURATION_PRESETS = [8, 10, 12, 15, 20] as const
const MOTION_DURATION_MIN_SEC = 3
const MOTION_DURATION_MAX_SEC = 60

function formatRelativeProjectTime(ts: number): string {
  if (!ts) return ""
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return "Just now"
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay < 7) return `${diffDay}d ago`
  try {
    return new Date(ts).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    })
  } catch {
    return ""
  }
}

function formatDurationHMS(durationSec: number): string {
  const total = Math.max(0, Math.round(durationSec))
  const hrs = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  return [hrs, mins, secs].map((v) => String(v).padStart(2, "0")).join(":")
}

function estimateExportSizeMb(
  fmt: MotionExportFormat,
  width: number,
  height: number,
  fps: number,
  durationSec: number
): string {
  const pxRatio = (width * height) / (1920 * 1080)
  const fpsRatio = fps / 30
  let mb = 8
  if (fmt === "mp4") {
    mb = (14 / 8) * pxRatio * Math.pow(fpsRatio, 0.75) * durationSec
  } else if (fmt === "mov") {
    mb = (185 / 8) * pxRatio * fpsRatio * durationSec
  } else if (fmt === "mov_alpha") {
    mb = (275 / 8) * pxRatio * fpsRatio * durationSec
  } else {
    mb = 5.2 * Math.pow(pxRatio, 0.8) * (Math.min(50, fps) / 30) * durationSec
  }
  return Math.max(0.4, mb).toFixed(1)
}

function StylePreviewThumbnail({
  spec,
  label,
  isHovered,
}: {
  spec: MotionPreviewableSpec
  label: string
  isHovered: boolean
}) {
  const [posterUrl, setPosterUrl] = useState<string>("")
  const [liveLoaded, setLiveLoaded] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    let active = true
    void captureRealPresetPoster(spec).then((url) => {
      if (active && url) setPosterUrl(url)
    })
    return () => {
      active = false
    }
  }, [spec])

  useEffect(() => {
    if (!isHovered || !canvasRef.current) {
      setLiveLoaded(false)
      return
    }
    const controller = startDirectHoverPreview(canvasRef.current, spec, {
      onReady: () => setLiveLoaded(true),
      onError: () => setLiveLoaded(false),
    })
    return () => {
      controller.stop()
      setLiveLoaded(false)
    }
  }, [isHovered, spec])

  return (
    <div
      className={`ms2-preview-thumb ${
        spec.defaultConfig.transparentBg ? "is-checker" : ""
      }`}
    >
      {posterUrl && (
        <img
          src={posterUrl}
          alt={`${label} preview`}
          className={`ms2-preview-img ${isHovered && liveLoaded ? "is-hidden" : ""}`}
        />
      )}
      {isHovered && (
        <canvas
          ref={canvasRef}
          className="ms2-preview-canvas"
          aria-label={`${label} live preview`}
        />
      )}
      <span className={`ms2-preview-badge ${isHovered && liveLoaded ? "is-live" : ""}`}>
        {isHovered ? (liveLoaded ? "● LIVE" : "…") : "HOVER PREVIEW"}
      </span>
    </div>
  )
}

export default function MotionStudioPanel({
  lang,
  onChangeLang,
  webAiAccounts = [],
  onOpenWebAiAccount,
  onAddWebAiAccount,
}: {
  lang?: MarketLang
  onChangeLang?: (next: MarketLang) => void
  webAiAccounts?: MotionWebAccountItem[]
  onOpenWebAiAccount?: (accountId: string) => void
  onAddWebAiAccount?: () => void
}) {
  const [localLang, setLocalLang] = useState<MarketLang>(() => loadMarketLang())
  const uiLang: MarketLang = lang ?? localLang
  const handleUiLangChange = useCallback(
    (next: MarketLang) => {
      if (onChangeLang) {
        onChangeLang(next)
      } else {
        setLocalLang(next)
        saveMarketLang(next)
      }
    },
    [onChangeLang]
  )
  const uiText = MOTION_STYLE_UI_TEXT[uiLang]
  const initial = useMemo(() => getMotionSession(), [])

  // Core Creative Brief, Style & Versioning State
  const [projectId, setProjectId] = useState<string | null>(initial.projectId)
  const [projectTitle, setProjectTitle] = useState<string>(initial.projectTitle)
  const [projectIsCustomTitle, setProjectIsCustomTitle] = useState<boolean>(
    initial.projectIsCustomTitle
  )
  const [projectPinned, setProjectPinned] = useState<boolean>(initial.projectPinned)
  const [projectCreatedAt, setProjectCreatedAt] = useState<number>(
    initial.projectCreatedAt
  )
  const [projectExportedAt, setProjectExportedAt] = useState<number | null>(
    initial.projectExportedAt
  )
  const [projectLastExportedVersionId, setProjectLastExportedVersionId] = useState<
    string | null
  >(initial.projectLastExportedVersionId)
  const [projectLastExportPath, setProjectLastExportPath] = useState<string | null>(
    initial.projectLastExportPath
  )
  const [projectThumbnailDataUrl, setProjectThumbnailDataUrl] = useState<string | null>(
    initial.projectThumbnailDataUrl
  )
  const [savedProjects, setSavedProjects] = useState<MotionSavedProject[]>([])
  const [projectsModalOpen, setProjectsModalOpen] = useState(false)
  const [projectsFilter, setProjectsFilter] = useState<
    "all" | "unexported" | "exported" | "pinned"
  >("all")
  const [projectsSearch, setProjectsSearch] = useState("")
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null)
  const [editingProjectTitle, setEditingProjectTitle] = useState("")
  const [confirmDeleteProjectId, setConfirmDeleteProjectId] = useState<string | null>(
    null
  )
  const [confirmClearExported, setConfirmClearExported] = useState(false)

  const [themePrompt, setThemePrompt] = useState<string>(initial.themePrompt)
  const [styleId, setStyleId] = useState<string>(initial.styleId || "auto")
  const [versions, setVersions] = useState<MotionCutVersion[]>(initial.versions)
  const [activeVersionId, setActiveVersionId] = useState<string | null>(
    initial.activeVersionId
  )
  const [compareVersionId, setCompareVersionId] = useState<string | null>(
    initial.compareVersionId
  )

  // Engine & Canvas Configuration
  const [dimension, setDimension] = useState<MotionDimension>(initial.dimension)
  const [config, setConfig] = useState<MotionProjectConfig>(initial.config)
  const [customDurationMode, setCustomDurationMode] = useState<boolean>(
    () =>
      !(MOTION_DURATION_PRESETS as readonly number[]).includes(
        initial.config.durationSec
      )
  )
  const [customDurationInput, setCustomDurationInput] = useState<string>(() =>
    String(initial.config.durationSec)
  )
  const commitCustomDuration = useCallback(
    (raw: string) => {
      const parsed = Number.parseFloat(raw.trim())
      if (!Number.isFinite(parsed)) {
        setCustomDurationInput(String(config.durationSec))
        return
      }
      const clamped = Math.min(
        MOTION_DURATION_MAX_SEC,
        Math.max(MOTION_DURATION_MIN_SEC, Math.round(parsed))
      )
      setConfig((c) => ({ ...c, durationSec: clamped }))
      setCustomDurationInput(String(clamped))
    },
    [config.durationSec]
  )
  const [codeDraft, setCodeDraft] = useState<string>(initial.codeDraft)
  const [activeCode, setActiveCode] = useState<string>(initial.activeCode)
  const [paramSchema, setParamSchema] = useState<MotionParamControl[]>([])
  const [paramValues, setParamValues] = useState<MotionParamValues>(initial.paramValues)
  const [refAssets, setRefAssets] = useState<MotionRefAsset[]>(initial.refAssets)
  const [refAssetMode, setRefAssetMode] = useState<MotionRefAssetMode>(
    initial.refAssetMode || "animate_artwork"
  )
  const [backdropMode, setBackdropMode] = useState<MotionBackdropMode>(
    initial.backdropMode
  )

  // Semantic Layers & Interactive On-Canvas Hold-to-Drag State
  const [discoveredLayers, setDiscoveredLayers] = useState<MotionLayerDescriptor[]>([])
  const [layerOverrides, setLayerOverrides] = useState<MotionLayerOverridesMap>(
    () => initial.layerOverrides || {}
  )
  const [layerOrder, setLayerOrder] = useState<string[]>(
    () => initial.layerOrder || []
  )
  const layerOrderRef = useRef<string[]>(layerOrder)
  const latestOverridesRef = useRef<MotionLayerOverridesMap>(layerOverrides)
  useEffect(() => {
    layerOrderRef.current = layerOrder
  }, [layerOrder])
  useEffect(() => {
    latestOverridesRef.current = layerOverrides
  }, [layerOverrides])
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null)
  const [hoveredLayerId, setHoveredLayerId] = useState<string | null>(null)
  const [isDraggingLayer, setIsDraggingLayer] = useState(false)
  const dragLayerRef = useRef<{
    layerId: string
    startX: number
    startY: number
    origDx: number
    origDy: number
  } | null>(null)
  const rafLayerSyncRef = useRef<number | null>(null)
  const pendingLayerSyncRef = useRef<{
    layerOverrides: MotionLayerOverridesMap
    layerOrder: string[]
  } | null>(null)
  const [timelineCollapsed, setTimelineCollapsed] = useState(false)
  const rulerLaneRef = useRef<HTMLDivElement | null>(null)
  const tracksScrollRef = useRef<HTMLDivElement | null>(null)
  const scrubbingRulerRef = useRef(false)
  const clipDragRef = useRef<{
    mode: "trim-in" | "trim-out" | "move" | "reorder-track"
    layerId: string
    sourceIdx: number
    startClientX: number
    startClientY: number
    laneWidth: number
    origIn: number
    origOut: number
    verticalDragActive: boolean
    previewBottomToTop: string[] | null
  } | null>(null)
  const [activeClipDragId, setActiveClipDragId] = useState<string | null>(null)
  const [clipDragOffsetY, setClipDragOffsetY] = useState(0)
  const [isReorderingTrack, setIsReorderingTrack] = useState(false)
  const [dropIndicator, setDropIndicator] = useState<{
    topPx: number
    targetTrackNum: number
  } | null>(null)

  // Frame Annotator (`pin` | `box` | `pencil`)
  const [annotatorTool, setAnnotatorTool] = useState<MotionAnnotationTool>(
    initial.annotatorTool
  )
  const [revisionNotes, setRevisionNotes] = useState<MotionAnnotationNote[]>(
    initial.revisionNotes
  )
  const [draftDraw, setDraftDraw] = useState<{
    kind: "box" | "pencil"
    startX: number
    startY: number
    currX: number
    currY: number
    points: Array<{ x: number; y: number }>
  } | null>(null)

  // AI Account State
  const [aiError, setAiError] = useState<string | null>(null)
  const [selectedWebAccountId, setSelectedWebAccountId] = useState<string>(
    initial.selectedWebAccountId || webAiAccounts[0]?.id || ""
  )

  // Output & Export State
  const [outputDir, setOutputDir] = useState<string>(initial.outputDir)
  const [exportFormat, setExportFormat] = useState<MotionExportFormat>(
    initial.exportFormat
  )
  const [supersample, setSupersample] = useState<boolean>(initial.supersample)
  const [ffmpegInfo, setFfmpegInfo] = useState<ExternalToolInfo | null>(null)
  const [ffmpegInstalling, setFfmpegInstalling] = useState(false)
  const [ffmpegInstallProgress, setFfmpegInstallProgress] = useState<{
    percent: number
    detail: string
  } | null>(null)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportProgress, setExportProgress] = useState<{
    frame: number
    total: number
    stage: string
  } | null>(null)
  const [lastExportResult, setLastExportResult] = useState<MotionExportResult | null>(
    null
  )
  const [exportError, setExportError] = useState<string | null>(null)

  // HUD Collapsible Sections & Modals
  const [openSections, setOpenSections] = useState({
    brief: true,
    controls: true,
  })
  const [styleModalOpen, setStyleModalOpen] = useState(false)
  const [styleSearch, setStyleSearch] = useState("")
  const [styleCategoryFilter, setStyleCategoryFilter] =
    useState<MotionStylePurposeId>("all")
  const [hoveredStyleCardId, setHoveredStyleCardId] = useState<string | null>(null)
  const [codeModalOpen, setCodeModalOpen] = useState(false)
  const [exportModalOpen, setExportModalOpen] = useState(false)
  const [exportFileName, setExportFileName] = useState("")
  const [checkDrawerOpen, setCheckDrawerOpen] = useState(false)

  // Sandbox Playback & QA State
  const [sandboxReady, setSandboxReady] = useState(false)
  const [compareSandboxReady, setCompareSandboxReady] = useState(false)
  const [awaitingClipboardApply, setAwaitingClipboardApply] = useState<boolean>(() =>
    Boolean(getMotionSession().pendingClipboardAutoApply)
  )
  const [autoCheckNextLoad, setAutoCheckNextLoad] = useState(false)
  const [isPlaying, setIsPlaying] = useState(true)
  const [currentTime, setCurrentTime] = useState(0)
  const [currentFrame, setCurrentFrame] = useState(0)
  const [sceneError, setSceneError] = useState<string | null>(null)
  const [checkReport, setCheckReport] = useState<MotionCheckReport | null>(null)
  const [checking, setChecking] = useState(false)
  const [toastMsg, setToastMsg] = useState<string | null>(null)

  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const compareIframeRef = useRef<HTMLIFrameElement | null>(null)
  const refAssetInputRef = useRef<HTMLInputElement | null>(null)
  const latestUnsavedSnapshotRef = useRef<MotionSavedProject | null>(null)
  const currentTimeRef = useRef(0)
  const exportBusyRef = useRef(false)
  const thumbCaptureTimerRef = useRef<number | null>(null)
  const autoSaveTimerRef = useRef<number | null>(null)
  const requestSandboxFrameRef = useRef<
    (
      frameIdx: number,
      timeSec: number,
      useSsaa: boolean,
      opaqueBg?: boolean
    ) => Promise<string>
  >(async () => "")

  const reqSeqRef = useRef(0)
  const pendingCaptureMapRef = useRef<
    Map<string, { resolve: (dataUrl: string) => void; reject: (err: Error) => void }>
  >(new Map())
  const pendingWebCodecsRef = useRef<{
    requestId: string
    resolve: (res: {
      containerBuffer: ArrayBuffer
      containerFormat: "mp4" | "annexb"
      fullRange: boolean
      encoderMode: "hardware" | "software"
    }) => void
    reject: (err: Error) => void
  } | null>(null)
  const cancelExportRef = useRef(false)

  const selectedStyle = useMemo(() => getMotionStyleById(styleId), [styleId])
  const activeVersion = useMemo(
    () => versions.find((v) => v.id === activeVersionId) ?? null,
    [versions, activeVersionId]
  )
  const compareVersion = useMemo(
    () =>
      compareVersionId && compareVersionId !== activeVersionId
        ? versions.find((v) => v.id === compareVersionId) ?? null
        : null,
    [versions, compareVersionId, activeVersionId]
  )
  const activeVersionStyle = useMemo(
    () =>
      activeVersion
        ? formatMotionVersionStyleBadge(
            activeVersion.styleId,
            activeVersion.resolvedStyleId
          )
        : null,
    [activeVersion]
  )
  const compareVersionStyle = useMemo(
    () =>
      compareVersion
        ? formatMotionVersionStyleBadge(
            compareVersion.styleId,
            compareVersion.resolvedStyleId
          )
        : null,
    [compareVersion]
  )

  // Persist workspace state across navigation to Free Web AI accounts
  useEffect(() => {
    patchMotionSession({
      projectId,
      projectTitle,
      projectIsCustomTitle,
      projectPinned,
      projectCreatedAt,
      projectExportedAt,
      projectLastExportedVersionId,
      projectLastExportPath,
      projectThumbnailDataUrl,
      themePrompt,
      styleId,
      versions,
      activeVersionId,
      compareVersionId,
      dimension,
      config,
      codeDraft,
      activeCode,
      paramValues,
      layerOverrides,
      layerOrder,
      refAssets,
      refAssetMode,
      outputDir,
      exportFormat,
      supersample,
      backdropMode,
      selectedWebAccountId,
      annotatorTool,
      revisionNotes,
    })
  }, [
    projectId,
    projectTitle,
    projectIsCustomTitle,
    projectPinned,
    projectCreatedAt,
    projectExportedAt,
    projectLastExportedVersionId,
    projectLastExportPath,
    projectThumbnailDataUrl,
    themePrompt,
    styleId,
    versions,
    activeVersionId,
    compareVersionId,
    dimension,
    config,
    codeDraft,
    activeCode,
    paramValues,
    layerOverrides,
    layerOrder,
    refAssets,
    refAssetMode,
    outputDir,
    exportFormat,
    supersample,
    backdropMode,
    selectedWebAccountId,
    annotatorTool,
    revisionNotes,
  ])

  useEffect(() => {
    currentTimeRef.current = currentTime
  }, [currentTime])

  useEffect(() => {
    exportBusyRef.current = exportBusy
  }, [exportBusy])

  const loadSavedProjectIntoWorkspace = useCallback(
    (proj: MotionSavedProject, opts?: { silent?: boolean }) => {
      setIsPlaying(false)
      setProjectId(proj.id)
      setProjectTitle(proj.title)
      setProjectIsCustomTitle(Boolean(proj.isCustomTitle))
      setProjectPinned(Boolean(proj.pinned))
      setProjectCreatedAt(proj.createdAt)
      setProjectExportedAt(proj.exportedAt ?? null)
      setProjectLastExportedVersionId(proj.lastExportedVersionId ?? null)
      setProjectLastExportPath(proj.lastExportPath ?? null)
      setProjectThumbnailDataUrl(proj.thumbnailDataUrl ?? null)

      setThemePrompt(proj.themePrompt || "")
      setStyleId(proj.styleId || "auto")
      setDimension(proj.dimension || "2d")
      setConfig(proj.config)
      setCustomDurationMode(
        !(MOTION_DURATION_PRESETS as readonly number[]).includes(
          proj.config.durationSec
        )
      )
      setCustomDurationInput(String(proj.config.durationSec))
      setVersions(Array.isArray(proj.versions) ? proj.versions : [])
      setActiveVersionId(proj.activeVersionId ?? null)
      setCompareVersionId(null)
      setActiveCode(proj.activeCode || "")
      setCodeDraft(proj.codeDraft || proj.activeCode || "")
      setParamSchema([])
      setParamValues(proj.paramValues || {})
      setDiscoveredLayers([])
      setLayerOverrides(proj.layerOverrides || {})
      setLayerOrder(Array.isArray(proj.layerOrder) ? proj.layerOrder : [])
      setRefAssets(Array.isArray(proj.refAssets) ? proj.refAssets : [])
      setRefAssetMode(proj.refAssetMode || "animate_artwork")
      setRevisionNotes(Array.isArray(proj.revisionNotes) ? proj.revisionNotes : [])
      setSelectedLayerId(null)
      setHoveredLayerId(null)
      setAnnotatorTool("none")
      setCheckReport(null)
      setCheckDrawerOpen(false)
      setSceneError(null)
      setAiError(null)
      setLastExportResult(null)
      setCurrentTime(0)
      setCurrentFrame(0)
      setIsPlaying(Boolean((proj.activeCode || "").trim()))
      void setLastActiveMotionProjectId(proj.id)
      if (!opts?.silent) {
        setToastMsg(`Loaded project: ${proj.title}`)
        window.setTimeout(() => {
          setToastMsg((curr) => (curr === `Loaded project: ${proj.title}` ? null : curr))
        }, 2800)
      }
    },
    []
  )

  // Hydrate saved projects list & restore last active project on cold app start
  useEffect(() => {
    let alive = true
    void (async () => {
      const list = await listMotionProjects()
      if (!alive) return
      setSavedProjects(list)
      if (!getMotionSession().hydratedFromIndexedDb) {
        patchMotionSession({ hydratedFromIndexedDb: true })
        if (!initial.activeCode.trim()) {
          const lastId = await getLastActiveMotionProjectId()
          if (!alive || !lastId) return
          const found = list.find((p) => p.id === lastId)
          if (found) {
            loadSavedProjectIntoWorkspace(found, { silent: true })
          }
        }
      }
    })()
    return () => {
      alive = false
    }
  }, [initial.activeCode, loadSavedProjectIntoWorkspace])

  // Keep latest project snapshot updated & debounced auto-save to IndexedDB
  useEffect(() => {
    if (!activeCode.trim()) {
      latestUnsavedSnapshotRef.current = null
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
      return
    }

    const now = Date.now()
    const effectiveId = projectId || generateMotionProjectId()
    const effectiveCreatedAt = projectCreatedAt || now
    if (!projectId) {
      setProjectId(effectiveId)
      setProjectCreatedAt(effectiveCreatedAt)
    }

    const effectiveTitle =
      projectIsCustomTitle && projectTitle.trim()
        ? projectTitle.trim()
        : deriveMotionProjectTitle(themePrompt, versions, selectedStyle.name)

    const snapshot: MotionSavedProject = {
      id: effectiveId,
      title: effectiveTitle,
      isCustomTitle: projectIsCustomTitle,
      pinned: projectPinned,
      createdAt: effectiveCreatedAt,
      updatedAt: now,
      exportedAt: projectExportedAt,
      lastExportedVersionId: projectLastExportedVersionId,
      lastExportPath: projectLastExportPath,
      thumbnailDataUrl: projectThumbnailDataUrl,
      themePrompt,
      styleId,
      dimension,
      config,
      versions,
      activeVersionId,
      activeCode,
      codeDraft,
      paramValues,
      layerOverrides,
      layerOrder,
      refAssets,
      refAssetMode,
      revisionNotes,
    }

    latestUnsavedSnapshotRef.current = snapshot

    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current)
    }
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null
      void upsertMotionProject(snapshot).then((list) => {
        setSavedProjects(list)
      })
    }, 450)

    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
    }
  }, [
    projectId,
    projectTitle,
    projectIsCustomTitle,
    projectPinned,
    projectCreatedAt,
    projectExportedAt,
    projectLastExportedVersionId,
    projectLastExportPath,
    projectThumbnailDataUrl,
    themePrompt,
    styleId,
    selectedStyle.name,
    dimension,
    config,
    versions,
    activeVersionId,
    activeCode,
    codeDraft,
    paramValues,
    layerOverrides,
    layerOrder,
    refAssets,
    refAssetMode,
    revisionNotes,
  ])

  // Flush any pending auto-save snapshot and clean up thumbnail timer on unmount
  useEffect(() => {
    return () => {
      if (thumbCaptureTimerRef.current !== null) {
        window.clearTimeout(thumbCaptureTimerRef.current)
        thumbCaptureTimerRef.current = null
      }
      if (latestUnsavedSnapshotRef.current) {
        void upsertMotionProject(latestUnsavedSnapshotRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (!selectedWebAccountId && webAiAccounts.length > 0) {
      setSelectedWebAccountId(webAiAccounts[0].id)
    }
  }, [selectedWebAccountId, webAiAccounts])

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg)
    window.setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr))
    }, 3200)
  }, [])

  const postToSandbox = useCallback((msg: ParentToSandboxMessage) => {
    iframeRef.current?.contentWindow?.postMessage(msg, "*")
  }, [])

  const postToCompareSandbox = useCallback((msg: ParentToSandboxMessage) => {
    compareIframeRef.current?.contentWindow?.postMessage(msg, "*")
  }, [])

  const postToAllSandboxes = useCallback(
    (msg: ParentToSandboxMessage) => {
      postToSandbox(msg)
      if (compareVersion) postToCompareSandbox(msg)
    },
    [compareVersion, postToCompareSandbox, postToSandbox]
  )

  // Register a brand-new scene version (`v1`, `v2`, `v3`...) non-destructively
  const commitNewSceneVersion = useCallback(
    (newCode: string, summaryHint?: string) => {
      const detectedDim = inferDimensionFromSceneCode(
        newCode,
        selectedStyle.enginePreference === "auto"
          ? dimension
          : selectedStyle.enginePreference
      )
      setAutoCheckNextLoad(true)
      setDimension(detectedDim)
      setCodeDraft(newCode)
      setActiveCode(newCode)
      setParamSchema([])
      setParamValues({})
      setDiscoveredLayers([])
      setLayerOverrides({})
      setLayerOrder([])
      setSelectedLayerId(null)
      setHoveredLayerId(null)
      setRevisionNotes([])
      setAnnotatorTool("none")
      setSceneError(null)
      setAiError(null)
      setCheckReport(null)
      setCurrentTime(0)
      setCurrentFrame(0)
      setIsPlaying(true)

      const resolvedStyleId =
        styleId === "auto"
          ? recommendMotionStyles(themePrompt).primaryId ?? undefined
          : undefined

      setVersions((prev) => {
        const nextNum = prev.length > 0 ? prev[prev.length - 1].versionNumber + 1 : 1
        const newVer: MotionCutVersion = {
          id: `cut_v${nextNum}_${Date.now()}`,
          versionNumber: nextNum,
          createdAt: Date.now(),
          briefSummary: (summaryHint || themePrompt || selectedStyle.name).slice(0, 64),
          styleId,
          resolvedStyleId,
          dimension: detectedDim,
          code: newCode,
          paramValues: {},
          layerOverrides: {},
          layerOrder: [],
          checkReport: null,
        }
        setActiveVersionId(newVer.id)
        return [...prev, newVer]
      })
    },
    [dimension, selectedStyle.enginePreference, selectedStyle.name, styleId, themePrompt]
  )

  const switchToVersion = (ver: MotionCutVersion) => {
    setActiveVersionId(ver.id)
    if (compareVersionId === ver.id) {
      setCompareVersionId(null)
    }
    setDimension(ver.dimension)
    setCodeDraft(ver.code)
    setActiveCode(ver.code)
    setParamValues(ver.paramValues)
    setLayerOverrides(ver.layerOverrides || {})
    setLayerOrder(ver.layerOrder || [])
    setSelectedLayerId(null)
    setHoveredLayerId(null)
    setCheckReport(ver.checkReport)
    setSceneError(null)
    setCurrentTime(0)
    setCurrentFrame(0)
    setIsPlaying(true)
  }

  // Auto-apply AI code from clipboard when returning from AI account session
  const tryApplyClipboardScene = useCallback(
    async (silentIfNoCode = false) => {
      let raw: string | null = null
      for (let attempt = 0; attempt < 8 && raw === null; attempt++) {
        try {
          window.focus()
          raw = await navigator.clipboard.readText()
        } catch {
          await new Promise((r) => window.setTimeout(r, 220))
        }
      }
      if (raw === null) {
        if (!silentIfNoCode) {
          showToast(
            "Unable to read clipboard automatically — open '</> Code' to paste manually."
          )
        }
        return false
      }
      const extracted = extractMotionCodeFromAiResponse(raw)
      if (!extracted) {
        if (looksLikeNonJsAnswer(raw)) {
          showToast(
            "Clipboard contains C++/Python code. Click 'Generate Code' to create a valid motion scene."
          )
        } else if (!silentIfNoCode) {
          showToast(
            "No `renderAt(t, api)` scene code found in clipboard. Click 'Copy code' in the AI response first."
          )
        }
        return false
      }
      commitNewSceneVersion(extracted)
      showToast("Scene code applied as a new version and verified by Motion Check.")
      return true
    },
    [commitNewSceneVersion, showToast]
  )

  useEffect(() => {
    if (getMotionSession().pendingClipboardAutoApply) {
      patchMotionSession({ pendingClipboardAutoApply: false })
      setAwaitingClipboardApply(true)
      void tryApplyClipboardScene(true).finally(() => {
        setAwaitingClipboardApply(false)
      })
    } else {
      setAwaitingClipboardApply(false)
    }
  }, [tryApplyClipboardScene])

  const dims = useMemo(
    () => resolveCanvasDimensions(config.aspect, config.resolution),
    [config.aspect, config.resolution]
  )

  // Dispatch active scene to primary sandbox
  useEffect(() => {
    if (!sandboxReady || !activeCode.trim() || awaitingClipboardApply) return
    const reqId = `load_${++reqSeqRef.current}`
    const shouldAutoCheck = autoCheckNextLoad
    if (autoCheckNextLoad) setAutoCheckNextLoad(false)
    setSceneError(null)
    postToSandbox({
      type: "MOTION_LOAD_SCENE",
      requestId: reqId,
      dimension,
      code: activeCode,
      width: dims.width,
      height: dims.height,
      fps: config.fps,
      durationSec: config.durationSec,
      seamlessLoop: config.seamlessLoop,
      transparentBg: config.transparentBg,
      params: paramValues,
      layerOverrides,
      layerOrder,
      referenceImageDataUrl: refAssets[0]?.dataUrl ?? null,
      referenceAssets: refAssets,
      autoRunCheck: shouldAutoCheck,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    sandboxReady,
    activeCode,
    awaitingClipboardApply,
    dimension,
    dims.width,
    dims.height,
    refAssets,
    postToSandbox,
  ])

  // Dispatch comparison version to secondary side-by-side sandbox
  useEffect(() => {
    if (!compareVersion || !compareSandboxReady) return
    postToCompareSandbox({
      type: "MOTION_LOAD_SCENE",
      requestId: `cmp_${++reqSeqRef.current}`,
      dimension: compareVersion.dimension,
      code: compareVersion.code,
      width: dims.width,
      height: dims.height,
      fps: config.fps,
      durationSec: config.durationSec,
      seamlessLoop: config.seamlessLoop,
      transparentBg: config.transparentBg,
      params: compareVersion.paramValues,
      layerOverrides: compareVersion.layerOverrides || {},
      layerOrder: compareVersion.layerOrder || [],
      referenceImageDataUrl: refAssets[0]?.dataUrl ?? null,
      referenceAssets: refAssets,
    })
  }, [
    compareVersion,
    compareSandboxReady,
    dims.width,
    dims.height,
    config.fps,
    config.durationSec,
    config.seamlessLoop,
    config.transparentBg,
    refAssets,
    postToCompareSandbox,
  ])

  // Live param & timeline config updates without recompiling scene
  useEffect(() => {
    if (!sandboxReady || !activeCode.trim()) return
    postToSandbox({
      type: "MOTION_UPDATE_PARAMS",
      params: paramValues,
      layerOverrides,
      layerOrder,
      transparentBg: config.transparentBg,
      durationSec: config.durationSec,
      fps: config.fps,
      seamlessLoop: config.seamlessLoop,
    })
    if (activeVersionId) {
      setVersions((prev) =>
        prev.map((v) =>
          v.id === activeVersionId
            ? { ...v, paramValues, layerOverrides, layerOrder }
            : v
        )
      )
    }
  }, [
    sandboxReady,
    activeCode,
    activeVersionId,
    paramValues,
    layerOverrides,
    layerOrder,
    config.transparentBg,
    config.durationSec,
    config.fps,
    config.seamlessLoop,
    postToSandbox,
  ])

  // Listen to messages from primary & compare sandboxes
  useEffect(() => {
    const onMessage = (event: MessageEvent<SandboxToParentMessage>) => {
      const isPrimary =
        iframeRef.current && event.source === iframeRef.current.contentWindow
      const isCompare =
        compareIframeRef.current &&
        event.source === compareIframeRef.current.contentWindow
      if (!isPrimary && !isCompare) return

      const msg = event.data
      if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return

      if (isCompare) {
        if (msg.type === "MOTION_SANDBOX_READY") {
          setCompareSandboxReady(true)
        }
        return
      }

      switch (msg.type) {
        case "MOTION_SANDBOX_READY":
          setSandboxReady(true)
          break

        case "MOTION_SCENE_LOADED":
          if (!msg.ok) {
            setSceneError(msg.error || "Failed to compile motion scene.")
            setIsPlaying(false)
          } else {
            setSceneError(null)
            setParamSchema(msg.discoveredParams)
            if (Array.isArray(msg.discoveredLayers)) {
              setDiscoveredLayers(msg.discoveredLayers)
            }
            setParamValues((prev) => {
              const next: MotionParamValues = {}
              for (const p of msg.discoveredParams) {
                next[p.key] = prev[p.key] !== undefined ? prev[p.key] : p.default
              }
              return next
            })
            if (msg.autoCheckReport) {
              setCheckReport(msg.autoCheckReport)
              if (activeVersionId) {
                setVersions((prev) =>
                  prev.map((v) =>
                    v.id === activeVersionId
                      ? { ...v, checkReport: msg.autoCheckReport! }
                      : v
                  )
                )
              }
            }
            setIsPlaying(true)
            if (thumbCaptureTimerRef.current !== null) {
              window.clearTimeout(thumbCaptureTimerRef.current)
            }
            thumbCaptureTimerRef.current = window.setTimeout(() => {
              thumbCaptureTimerRef.current = null
              if (exportBusyRef.current) return
              void requestSandboxFrameRef
                .current(0, currentTimeRef.current, false, false)
                .then((rawUrl) => downscaleThumbnailDataUrl(rawUrl, 320, 180))
                .then((thumb) => {
                  if (thumb) setProjectThumbnailDataUrl(thumb)
                })
                .catch(() => {})
            }, 450)
          }
          break

        case "MOTION_LAYERS_SNAPSHOT":
          setDiscoveredLayers(msg.layers || [])
          break

        case "MOTION_TIME_TICK":
          setCurrentTime(msg.timeSec)
          setCurrentFrame(msg.frameIndex)
          break

        case "MOTION_RUNTIME_ERROR":
          setSceneError(msg.error)
          setIsPlaying(false)
          break

        case "MOTION_CHECK_RESULT":
          setChecking(false)
          setCheckReport(msg.report)
          setCheckDrawerOpen(true)
          if (activeVersionId) {
            setVersions((prev) =>
              prev.map((v) =>
                v.id === activeVersionId ? { ...v, checkReport: msg.report } : v
              )
            )
          }
          break

        case "MOTION_FRAME_CAPTURED": {
          const pending = pendingCaptureMapRef.current.get(msg.requestId)
          if (pending) {
            pendingCaptureMapRef.current.delete(msg.requestId)
            if (msg.ok && msg.dataUrl) pending.resolve(msg.dataUrl)
            else pending.reject(new Error(msg.error || "Frame capture failed."))
            break
          }
          if (msg.ok && msg.dataUrl) {
            const a = document.createElement("a")
            a.href = msg.dataUrl
            a.download = `${slugifyStem(themePrompt)}-f${msg.frameIndex}.png`
            a.click()
            showToast(`Saved PNG snapshot (${dims.width}×${dims.height})`)
          } else {
            showToast(msg.error || "Unable to capture frame snapshot.")
          }
          break
        }

        case "MOTION_WEBCODECS_PROGRESS": {
          if (pendingWebCodecsRef.current?.requestId === msg.requestId) {
            const fIdx = Math.max(0, msg.frame - 1)
            setCurrentFrame(fIdx)
            setCurrentTime(fIdx / Math.max(1, config.fps))
            setExportProgress({
              frame: msg.frame,
              total: msg.totalFrames,
              stage: `Encoding frame ${msg.frame}/${msg.totalFrames} (${
                msg.encoderMode === "hardware" ? "GPU WebCodecs" : "WebCodecs"
              })`,
            })
          }
          break
        }

        case "MOTION_WEBCODECS_DONE": {
          const pendingWc = pendingWebCodecsRef.current
          if (pendingWc && pendingWc.requestId === msg.requestId) {
            pendingWebCodecsRef.current = null
            if (msg.ok && msg.containerBuffer) {
              pendingWc.resolve({
                containerBuffer: msg.containerBuffer,
                containerFormat: msg.containerFormat || "mp4",
                fullRange: Boolean(msg.fullRange),
                encoderMode: msg.encoderMode || "hardware",
              })
            } else {
              pendingWc.reject(new Error(msg.error || "WebCodecs H.264 encode failed."))
            }
          }
          break
        }
      }
    }

    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [activeVersionId, config.fps, dims.height, dims.width, showToast, themePrompt])

  const totalFrames = Math.max(1, Math.round(config.durationSec * config.fps))

  const togglePlay = () => {
    const next = !isPlaying
    setIsPlaying(next)
    postToAllSandboxes({ type: "MOTION_PLAY_STATE", playing: next })
  }

  const seekTo = (nextSec: number, keepPlaying = false) => {
    const clamped = Math.max(0, Math.min(config.durationSec, nextSec))
    setIsPlaying(keepPlaying)
    setCurrentTime(clamped)
    setCurrentFrame(Math.floor(clamped * config.fps))
    postToAllSandboxes({ type: "MOTION_SEEK", timeSec: clamped, playing: keepPlaying })
  }

  const stepFrames = (deltaFrames: number) => {
    seekTo(currentTime + deltaFrames * (1 / config.fps), false)
  }

  const triggerMotionCheck = () => {
    if (!activeCode.trim()) return
    setChecking(true)
    postToSandbox({
      type: "MOTION_RUN_CHECK",
      requestId: `chk_${++reqSeqRef.current}`,
      samples: 20,
    })
  }

  const triggerSnapshotPng = () => {
    if (!activeCode.trim()) return
    postToSandbox({
      type: "MOTION_CAPTURE_FRAME",
      requestId: `snap_${++reqSeqRef.current}`,
      frameIndex: currentFrame,
      timeSec: currentTime,
      supersample,
      mimeType: "image/png",
    })
  }

  const clearWorkspaceToNew = useCallback(() => {
    latestUnsavedSnapshotRef.current = null
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    if (thumbCaptureTimerRef.current !== null) {
      window.clearTimeout(thumbCaptureTimerRef.current)
      thumbCaptureTimerRef.current = null
    }
    setIsPlaying(false)
    setProjectId(null)
    setProjectTitle("")
    setProjectIsCustomTitle(false)
    setProjectPinned(false)
    setProjectCreatedAt(0)
    setProjectExportedAt(null)
    setProjectLastExportedVersionId(null)
    setProjectLastExportPath(null)
    setProjectThumbnailDataUrl(null)
    setThemePrompt("")
    setRefAssets([])
    setVersions([])
    setActiveVersionId(null)
    setCompareVersionId(null)
    setActiveCode("")
    setCodeDraft("")
    setParamSchema([])
    setParamValues({})
    setDiscoveredLayers([])
    setLayerOverrides({})
    setLayerOrder([])
    setSelectedLayerId(null)
    setHoveredLayerId(null)
    setRevisionNotes([])
    setAnnotatorTool("none")
    setCheckReport(null)
    setCheckDrawerOpen(false)
    setSceneError(null)
    setAiError(null)
    setLastExportResult(null)
    setCurrentTime(0)
    setCurrentFrame(0)
    setSandboxReady(false)
    setCompareSandboxReady(false)
  }, [])

  const handleResetProject = async () => {
    const hadScene = Boolean(latestUnsavedSnapshotRef.current)
    if (latestUnsavedSnapshotRef.current) {
      const updated = await upsertMotionProject(latestUnsavedSnapshotRef.current)
      setSavedProjects(updated)
    }
    await setLastActiveMotionProjectId(null)
    clearWorkspaceToNew()
    showToast(
      hadScene
        ? "Project otomatis tersimpan di Projects · Siap membuat scene baru."
        : "Workspace reset for a new motion scene."
    )
  }

  // ---------------------------------------------------------------------------
  // Semantic Layer Helpers & On-Canvas Hold-to-Drag + Frame Annotator
  // ---------------------------------------------------------------------------
  const isLayerLocked = useCallback(
    (layer: MotionLayerDescriptor): boolean => {
      const ov = layerOverrides[layer.id]
      return ov?.locked !== undefined ? ov.locked : Boolean(layer.lockedByDefault)
    },
    [layerOverrides]
  )

  const isLayerVisible = useCallback(
    (layer: MotionLayerDescriptor): boolean =>
      layerOverrides[layer.id]?.visible !== false,
    [layerOverrides]
  )

  const orderedBottomToTop = useMemo(
    () => resolveBottomToTopLayerOrder(discoveredLayers, layerOrder),
    [discoveredLayers, layerOrder]
  )

  const orderedTimelineTracks = useMemo(
    () => [...orderedBottomToTop].reverse(),
    [orderedBottomToTop]
  )

  const getLayerTiming = useCallback(
    (
      layer: MotionLayerDescriptor
    ): { inSec: number; outSec: number; isTrimmed: boolean } => {
      const dur = Math.max(0.5, config.durationSec)
      const minSpan = Math.min(dur, Math.max(0.2, 2 / config.fps))
      const rawIn = layerOverrides[layer.id]?.inSec
      const rawOut = layerOverrides[layer.id]?.outSec
      const outSec =
        typeof rawOut === "number"
          ? Math.max(minSpan, Math.min(dur, rawOut))
          : dur
      const inSec =
        typeof rawIn === "number"
          ? Math.max(0, Math.min(outSec - minSpan, rawIn))
          : 0
      const isTrimmed = inSec > 0.005 || outSec < dur - 0.005
      return { inSec, outSec, isTrimmed }
    },
    [config.durationSec, config.fps, layerOverrides]
  )

  const formatRulerTick = (sec: number): string => {
    const s = Math.max(0, Math.round(sec))
    const hrs = Math.floor(s / 3600)
    const mins = Math.floor((s % 3600) / 60)
    const rem = s % 60
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(
      2,
      "0"
    )}:${String(rem).padStart(2, "0")}`
  }

  const toggleLayerVisibility = useCallback(
    (layer: MotionLayerDescriptor) => {
      const nextVisible = !isLayerVisible(layer)
      setLayerOverrides((prev) => {
        const cur = { ...(prev[layer.id] || {}) }
        if (nextVisible) delete cur.visible
        else cur.visible = false
        const next: MotionLayerOverridesMap = { ...prev }
        if (Object.keys(cur).length === 0) delete next[layer.id]
        else next[layer.id] = cur
        postToSandbox({
          type: "MOTION_UPDATE_LAYERS",
          layerOverrides: next,
          layerOrder: layerOrderRef.current,
        })
        return next
      })
      if (!nextVisible && hoveredLayerId === layer.id) {
        setHoveredLayerId(null)
      }
    },
    [hoveredLayerId, isLayerVisible, postToSandbox]
  )

  const toggleLayerLock = useCallback(
    (layer: MotionLayerDescriptor) => {
      const nextLocked = !isLayerLocked(layer)
      setLayerOverrides((prev) => {
        const cur = { ...(prev[layer.id] || {}) }
        if (nextLocked === Boolean(layer.lockedByDefault)) delete cur.locked
        else cur.locked = nextLocked
        const next: MotionLayerOverridesMap = { ...prev }
        if (Object.keys(cur).length === 0) delete next[layer.id]
        else next[layer.id] = cur
        postToSandbox({
          type: "MOTION_UPDATE_LAYERS",
          layerOverrides: next,
          layerOrder: layerOrderRef.current,
        })
        return next
      })
      if (nextLocked && selectedLayerId === layer.id) {
        setSelectedLayerId(null)
      }
    },
    [isLayerLocked, postToSandbox, selectedLayerId]
  )

  const resetLayerTiming = useCallback(
    (layerId: string) => {
      setLayerOverrides((prev) => {
        const cur = { ...(prev[layerId] || {}) }
        delete cur.inSec
        delete cur.outSec
        const next: MotionLayerOverridesMap = { ...prev }
        if (Object.keys(cur).length === 0) delete next[layerId]
        else next[layerId] = cur
        postToSandbox({
          type: "MOTION_UPDATE_LAYERS",
          layerOverrides: next,
          layerOrder: layerOrderRef.current,
        })
        return next
      })
      showToast("Durasi layer dikembalikan ke penuh.")
    },
    [postToSandbox, showToast]
  )

  const timeFromLaneClientX = useCallback(
    (clientX: number): number => {
      const el = rulerLaneRef.current
      if (!el) return currentTime
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0) return currentTime
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
      return Math.round(ratio * config.durationSec * config.fps) / config.fps
    },
    [config.durationSec, config.fps, currentTime]
  )

  const handleRulerPointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    ev.currentTarget.setPointerCapture(ev.pointerId)
    scrubbingRulerRef.current = true
    seekTo(timeFromLaneClientX(ev.clientX), false)
  }

  const handleRulerPointerMove = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRulerRef.current) return
    seekTo(timeFromLaneClientX(ev.clientX), false)
  }

  const handleRulerPointerUp = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRulerRef.current) return
    try {
      ev.currentTarget.releasePointerCapture(ev.pointerId)
    } catch {}
    scrubbingRulerRef.current = false
  }

  const computeTrackDropTarget = useCallback(
    (
      clientY: number,
      sourceIdx: number
    ): {
      insertIdx: number
      topPx: number
      targetTrackNum: number
      nextBottomToTop: string[]
      changed: boolean
    } | null => {
      const scrollEl = tracksScrollRef.current
      if (!scrollEl) return null
      const rows = Array.from(
        scrollEl.querySelectorAll<HTMLElement>(".ms2-nle-row")
      )
      if (rows.length <= 1) return null

      let insertIdx = rows.length
      for (let i = 0; i < rows.length; i++) {
        const rect = rows[i].getBoundingClientRect()
        if (clientY < rect.top + rect.height * 0.5) {
          insertIdx = i
          break
        }
      }

      // Smart guard: keep locked Background pinned at bottom Track 1 so dragged
      // content lands right ABOVE Background (Track 2) instead of disappearing behind it.
      const bottomLayer = orderedTimelineTracks[orderedTimelineTracks.length - 1]
      if (
        bottomLayer &&
        bottomLayer.kind === "background" &&
        isLayerLocked(bottomLayer) &&
        sourceIdx !== orderedTimelineTracks.length - 1
      ) {
        insertIdx = Math.min(insertIdx, orderedTimelineTracks.length - 1)
      }

      const containerRect = scrollEl.getBoundingClientRect()
      let topPx: number
      if (insertIdx <= 0) {
        topPx = rows[0].getBoundingClientRect().top - containerRect.top + scrollEl.scrollTop
      } else if (insertIdx >= rows.length) {
        topPx =
          rows[rows.length - 1].getBoundingClientRect().bottom -
          containerRect.top +
          scrollEl.scrollTop
      } else {
        topPx =
          rows[insertIdx].getBoundingClientRect().top - containerRect.top + scrollEl.scrollTop
      }

      const ids = orderedTimelineTracks.map((l) => l.id)
      const [moved] = ids.splice(sourceIdx, 1)
      const adjustedInsert = insertIdx > sourceIdx ? insertIdx - 1 : insertIdx
      ids.splice(adjustedInsert, 0, moved)

      const nextBottomToTop = [...ids].reverse()
      const origTopToBottom = orderedTimelineTracks.map((l) => l.id)
      const changed = ids.some((id, i) => id !== origTopToBottom[i])
      const targetTrackNum = orderedTimelineTracks.length - adjustedInsert

      return { insertIdx, topPx, targetTrackNum, nextBottomToTop, changed }
    },
    [isLayerLocked, orderedTimelineTracks]
  )

  const handleTrackSlotPointerDown = (
    ev: React.PointerEvent<HTMLButtonElement>,
    layer: MotionLayerDescriptor,
    sourceIdx: number
  ) => {
    ev.stopPropagation()
    const locked = isLayerLocked(layer)
    if (locked) {
      setAnnotatorTool("none")
      return
    }
    const { inSec, outSec } = getLayerTiming(layer)
    ev.currentTarget.setPointerCapture(ev.pointerId)
    clipDragRef.current = {
      mode: "reorder-track",
      layerId: layer.id,
      sourceIdx,
      startClientX: ev.clientX,
      startClientY: ev.clientY,
      laneWidth: 1,
      origIn: inSec,
      origOut: outSec,
      verticalDragActive: false,
      previewBottomToTop: null,
    }
    setActiveClipDragId(layer.id)
    setClipDragOffsetY(0)
    setIsReorderingTrack(false)
    setDropIndicator(null)
  }

  const handleClipPointerDown = (
    ev: React.PointerEvent<HTMLDivElement>,
    layer: MotionLayerDescriptor,
    sourceIdx: number,
    mode: "trim-in" | "trim-out" | "move"
  ) => {
    if (isLayerLocked(layer)) return
    ev.stopPropagation()
    const laneEl = ev.currentTarget.closest(".ms2-nle-track-lane") as HTMLElement | null
    const laneWidth = laneEl?.getBoundingClientRect().width ?? 0
    if (laneWidth <= 0) return
    const { inSec, outSec } = getLayerTiming(layer)
    setSelectedLayerId(layer.id)
    setAnnotatorTool("none")
    const captureTarget =
      (ev.currentTarget.closest(".ms2-nle-clip") as HTMLElement | null) ?? ev.currentTarget
    captureTarget.setPointerCapture(ev.pointerId)
    clipDragRef.current = {
      mode,
      layerId: layer.id,
      sourceIdx,
      startClientX: ev.clientX,
      startClientY: ev.clientY,
      laneWidth,
      origIn: inSec,
      origOut: outSec,
      verticalDragActive: false,
      previewBottomToTop: null,
    }
    setActiveClipDragId(layer.id)
    setClipDragOffsetY(0)
    setIsReorderingTrack(false)
    setDropIndicator(null)
  }

  const handleClipPointerMove = (
    ev: React.PointerEvent<HTMLDivElement | HTMLButtonElement>
  ) => {
    const drag = clipDragRef.current
    if (!drag) return
    ev.stopPropagation()

    // Vertical drag-to-reorder across layer tracks
    if (drag.mode === "move" || drag.mode === "reorder-track") {
      const dy = ev.clientY - drag.startClientY
      if (!drag.verticalDragActive && Math.abs(dy) > 10) {
        drag.verticalDragActive = true
        setIsReorderingTrack(true)
        setSelectedLayerId(drag.layerId)
        setAnnotatorTool("none")
      }
      if (drag.verticalDragActive) {
        setClipDragOffsetY(dy)
        const drop = computeTrackDropTarget(ev.clientY, drag.sourceIdx)
        if (drop) {
          drag.previewBottomToTop = drop.changed ? drop.nextBottomToTop : null
          setDropIndicator(
            drop.changed
              ? { topPx: drop.topPx, targetTrackNum: drop.targetTrackNum }
              : null
          )
          scheduleLayerSyncToSandbox(
            latestOverridesRef.current,
            drop.changed ? drop.nextBottomToTop : layerOrderRef.current
          )
        }
      }
      if (drag.mode === "reorder-track") return
    }

    const dur = Math.max(0.5, config.durationSec)
    const minSpan = Math.min(dur, Math.max(0.2, 2 / config.fps))
    const dt = ((ev.clientX - drag.startClientX) / Math.max(1, drag.laneWidth)) * dur
    const snap = (val: number) => {
      if (Math.abs(val) < 0.07) return 0
      if (Math.abs(val - dur) < 0.07) return dur
      if (Math.abs(val - currentTime) < 0.07) return currentTime
      return Math.round(val * config.fps) / config.fps
    }

    if (drag.mode === "move" && drag.verticalDragActive) {
      return
    }

    let nextIn = drag.origIn
    let nextOut = drag.origOut
    if (drag.mode === "trim-in") {
      nextOut = drag.origOut
      nextIn = Math.max(0, Math.min(nextOut - minSpan, snap(drag.origIn + dt)))
    } else if (drag.mode === "trim-out") {
      nextIn = drag.origIn
      nextOut = Math.min(dur, Math.max(nextIn + minSpan, snap(drag.origOut + dt)))
    } else {
      const span = drag.origOut - drag.origIn
      if (span >= dur - 0.005) return
      const rawIn = Math.max(0, Math.min(dur - span, drag.origIn + dt))
      nextIn = Math.round(rawIn * config.fps) / config.fps
      nextOut = Math.min(dur, nextIn + span)
    }

    setLayerOverrides((prev) => {
      const cur = { ...(prev[drag.layerId] || {}) }
      if (nextIn <= 0.005 && nextOut >= dur - 0.005) {
        delete cur.inSec
        delete cur.outSec
      } else {
        cur.inSec = nextIn
        cur.outSec = nextOut
      }
      const next: MotionLayerOverridesMap = { ...prev }
      if (Object.keys(cur).length === 0) delete next[drag.layerId]
      else next[drag.layerId] = cur
      scheduleLayerSyncToSandbox(next, layerOrderRef.current)
      return next
    })
  }

  const handleClipPointerUp = (
    ev: React.PointerEvent<HTMLDivElement | HTMLButtonElement>
  ) => {
    const drag = clipDragRef.current
    if (!drag) return
    ev.stopPropagation()
    try {
      ev.currentTarget.releasePointerCapture(ev.pointerId)
    } catch {}

    if (drag.verticalDragActive) {
      if (drag.previewBottomToTop) {
        const committedOrder = drag.previewBottomToTop
        setLayerOrder(committedOrder)
        layerOrderRef.current = committedOrder
        postToSandbox({
          type: "MOTION_UPDATE_LAYERS",
          layerOverrides: latestOverridesRef.current,
          layerOrder: committedOrder,
        })
        showToast("Urutan layer track diperbarui.")
      } else {
        postToSandbox({
          type: "MOTION_UPDATE_LAYERS",
          layerOverrides: latestOverridesRef.current,
          layerOrder: layerOrderRef.current,
        })
      }
    } else if (drag.mode === "reorder-track") {
      setAnnotatorTool("none")
      setSelectedLayerId((prev) => (prev === drag.layerId ? null : drag.layerId))
    }

    clipDragRef.current = null
    setActiveClipDragId(null)
    setClipDragOffsetY(0)
    setIsReorderingTrack(false)
    setDropIndicator(null)
  }

  const rulerMajorTicks = useMemo(() => {
    const dur = Math.max(0.5, config.durationSec)
    const step =
      dur <= 8 ? 1 : dur <= 12 ? 2 : dur <= 16 ? 3 : dur <= 24 ? 4 : dur <= 35 ? 5 : 10
    const ticks: number[] = []
    for (let s = 0; s <= dur + 0.001; s += step) {
      ticks.push(Math.min(dur, Number(s.toFixed(2))))
    }
    if (ticks[ticks.length - 1] < dur - 0.25) {
      ticks.push(dur)
    }
    return ticks
  }, [config.durationSec])

  const formatTimecode = (sec: number): string => {
    const safe = Math.max(0, sec)
    const mins = Math.floor(safe / 60)
    const rem = safe - mins * 60
    const whole = Math.floor(rem)
    const hundredths = Math.floor((rem - whole) * 100)
    return `${String(mins).padStart(2, "0")}:${String(whole).padStart(
      2,
      "0"
    )}.${String(hundredths).padStart(2, "0")}`
  }

  const getLayerGlyph = (kind: MotionLayerDescriptor["kind"]): string => {
    if (kind === "text") return "T"
    if (kind === "background") return "▣"
    if (kind === "fx") return "✦"
    return "◈"
  }

  const scheduleLayerSyncToSandbox = useCallback(
    (nextOverrides: MotionLayerOverridesMap, nextOrder?: string[]) => {
      pendingLayerSyncRef.current = {
        layerOverrides: nextOverrides,
        layerOrder: nextOrder ?? layerOrderRef.current,
      }
      if (rafLayerSyncRef.current !== null) return
      rafLayerSyncRef.current = window.requestAnimationFrame(() => {
        rafLayerSyncRef.current = null
        const payload = pendingLayerSyncRef.current
        pendingLayerSyncRef.current = null
        if (payload) {
          postToSandbox({
            type: "MOTION_UPDATE_LAYERS",
            layerOverrides: payload.layerOverrides,
            layerOrder: payload.layerOrder,
          })
        }
      })
    },
    [postToSandbox]
  )

  const resetLayerPosition = useCallback(
    (layerId?: string) => {
      setLayerOverrides((prev) => {
        const next: MotionLayerOverridesMap = { ...prev }
        if (layerId) {
          const cur = { ...(next[layerId] || {}) }
          delete cur.dxNorm
          delete cur.dyNorm
          if (Object.keys(cur).length === 0) delete next[layerId]
          else next[layerId] = cur
        } else {
          for (const key of Object.keys(next)) {
            const cur = { ...(next[key] || {}) }
            delete cur.dxNorm
            delete cur.dyNorm
            if (Object.keys(cur).length === 0) delete next[key]
            else next[key] = cur
          }
        }
        postToSandbox({
          type: "MOTION_UPDATE_LAYERS",
          layerOverrides: next,
          layerOrder: layerOrderRef.current,
        })
        return next
      })
      showToast(layerId ? "Layer position reset." : "All layer positions reset.")
    },
    [postToSandbox, showToast]
  )

  const hasAnyMovedLayer = useMemo(
    () =>
      Object.values(layerOverrides).some(
        (ov) =>
          (typeof ov?.dxNorm === "number" && Math.abs(ov.dxNorm) > 0.001) ||
          (typeof ov?.dyNorm === "number" && Math.abs(ov.dyNorm) > 0.001)
      ),
    [layerOverrides]
  )

  const hitTestLayerAtPoint = useCallback(
    (pt: { x: number; y: number }): MotionLayerDescriptor | null => {
      const pad = 0.015
      const candidates = discoveredLayers.filter((layer) => {
        if (layerOverrides[layer.id]?.visible === false) return false
        if (isLayerLocked(layer)) return false
        const b = layer.boundsNorm
        if (!b) return false
        return (
          pt.x >= b.x - pad &&
          pt.x <= b.x + b.w + pad &&
          pt.y >= b.y - pad &&
          pt.y <= b.y + b.h + pad
        )
      })
      if (candidates.length === 0) return null
      const stackRank = new Map<string, number>()
      orderedTimelineTracks.forEach((l, i) => stackRank.set(l.id, i))
      candidates.sort((a, b) => {
        const rankA = stackRank.get(a.id) ?? 999
        const rankB = stackRank.get(b.id) ?? 999
        if (rankA !== rankB) return rankA - rankB
        const areaA = (a.boundsNorm?.w ?? 1) * (a.boundsNorm?.h ?? 1)
        const areaB = (b.boundsNorm?.w ?? 1) * (b.boundsNorm?.h ?? 1)
        return areaA - areaB
      })
      return candidates[0]
    },
    [discoveredLayers, isLayerLocked, layerOverrides, orderedTimelineTracks]
  )

  const selectedLayerObj = useMemo(
    () => discoveredLayers.find((l) => l.id === selectedLayerId) ?? null,
    [discoveredLayers, selectedLayerId]
  )
  const hoveredLayerObj = useMemo(
    () =>
      hoveredLayerId && hoveredLayerId !== selectedLayerId
        ? discoveredLayers.find((l) => l.id === hoveredLayerId) ?? null
        : null,
    [discoveredLayers, hoveredLayerId, selectedLayerId]
  )

  const getNormalizedPoint = (
    ev: React.PointerEvent<HTMLDivElement>
  ): { x: number; y: number } | null => {
    const rect = ev.currentTarget.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return {
      x: Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)),
    }
  }

  const handleAnnotatorPointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    const pt = getNormalizedPoint(ev)
    if (!pt) return

    if (annotatorTool === "none") {
      const hit = hitTestLayerAtPoint(pt)
      if (hit) {
        setSelectedLayerId(hit.id)
        setIsDraggingLayer(true)
        ev.currentTarget.setPointerCapture(ev.pointerId)
        dragLayerRef.current = {
          layerId: hit.id,
          startX: pt.x,
          startY: pt.y,
          origDx: layerOverrides[hit.id]?.dxNorm ?? 0,
          origDy: layerOverrides[hit.id]?.dyNorm ?? 0,
        }
      } else {
        setSelectedLayerId(null)
      }
      return
    }

    setIsPlaying(false)
    postToAllSandboxes({ type: "MOTION_PLAY_STATE", playing: false })

    if (annotatorTool === "pin") {
      const note: MotionAnnotationNote = {
        id: `note_${Date.now()}`,
        kind: "pin",
        timeSec: currentTime,
        xNorm: pt.x,
        yNorm: pt.y,
        note: "",
      }
      setRevisionNotes((prev) => [...prev, note])
      setOpenSections((s) => ({ ...s, brief: true }))
      return
    }

    ev.currentTarget.setPointerCapture(ev.pointerId)
    setDraftDraw({
      kind: annotatorTool,
      startX: pt.x,
      startY: pt.y,
      currX: pt.x,
      currY: pt.y,
      points: [pt],
    })
  }

  const handleAnnotatorPointerMove = (ev: React.PointerEvent<HTMLDivElement>) => {
    const pt = getNormalizedPoint(ev)
    if (!pt) return

    if (annotatorTool === "none") {
      const drag = dragLayerRef.current
      if (drag) {
        const nextDx = Math.max(-0.95, Math.min(0.95, drag.origDx + (pt.x - drag.startX)))
        const nextDy = Math.max(-0.95, Math.min(0.95, drag.origDy + (pt.y - drag.startY)))
        setLayerOverrides((prev) => {
          const next: MotionLayerOverridesMap = {
            ...prev,
            [drag.layerId]: {
              ...(prev[drag.layerId] || {}),
              dxNorm: nextDx,
              dyNorm: nextDy,
            },
          }
          scheduleLayerSyncToSandbox(next)
          return next
        })
      } else {
        const hit = hitTestLayerAtPoint(pt)
        setHoveredLayerId(hit?.id ?? null)
      }
      return
    }

    if (!draftDraw) return
    setDraftDraw((prev) => {
      if (!prev) return null
      if (prev.kind === "pencil") {
        const last = prev.points[prev.points.length - 1]
        const distSq = (pt.x - last.x) ** 2 + (pt.y - last.y) ** 2
        const nextPts = distSq > 0.00025 ? [...prev.points, pt] : prev.points
        return { ...prev, currX: pt.x, currY: pt.y, points: nextPts }
      }
      return { ...prev, currX: pt.x, currY: pt.y }
    })
  }

  const handleAnnotatorPointerUp = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (dragLayerRef.current) {
      try {
        ev.currentTarget.releasePointerCapture(ev.pointerId)
      } catch {}
      dragLayerRef.current = null
      setIsDraggingLayer(false)
      return
    }
    if (!draftDraw) return
    try {
      ev.currentTarget.releasePointerCapture(ev.pointerId)
    } catch {}

    if (draftDraw.kind === "box") {
      const x = Math.min(draftDraw.startX, draftDraw.currX)
      const y = Math.min(draftDraw.startY, draftDraw.currY)
      const w = Math.max(0.03, Math.abs(draftDraw.currX - draftDraw.startX))
      const h = Math.max(0.03, Math.abs(draftDraw.currY - draftDraw.startY))
      setRevisionNotes((prev) => [
        ...prev,
        {
          id: `note_${Date.now()}`,
          kind: "box",
          timeSec: currentTime,
          xNorm: x,
          yNorm: y,
          wNorm: w,
          hNorm: h,
          note: "",
        },
      ])
    } else if (draftDraw.kind === "pencil") {
      const pts =
        draftDraw.points.length >= 2
          ? draftDraw.points
          : [
              { x: draftDraw.startX, y: draftDraw.startY },
              { x: Math.min(1, draftDraw.startX + 0.06), y: draftDraw.startY },
            ]
      setRevisionNotes((prev) => [
        ...prev,
        {
          id: `note_${Date.now()}`,
          kind: "pencil",
          timeSec: currentTime,
          xNorm: pts[0].x,
          yNorm: pts[0].y,
          points: pts,
          note: "",
        },
      ])
    }

    setDraftDraw(null)
    setOpenSections((s) => ({ ...s, brief: true }))
  }

  // ---------------------------------------------------------------------------
  // AI Code Generation via Connected AI Account
  // ---------------------------------------------------------------------------
  const compileSkillPrompt = (overrideBrief?: string) => {
    const preferredDim: "auto" | MotionDimension =
      activeCode.trim() && (revisionNotes.length > 0 || sceneError)
        ? dimension
        : selectedStyle.enginePreference
    return buildMotionSkillPrompt({
      userPrompt:
        overrideBrief ??
        (themePrompt.trim() ||
          "Create a clean, captivating commercial microstock motion graphic loop"),
      style: selectedStyle,
      preferredDimension: preferredDim,
      config,
      refAssets,
      refAssetMode,
      existingCode: activeCode.trim() ? activeCode : null,
      revisionNotes,
      runtimeError: sceneError,
      checkReport,
    })
  }

  const handleLaunchWebAccountBridge = async (overrideBrief?: string) => {
    setAiError(null)
    const compiled = compileSkillPrompt(overrideBrief)

    let annotatedFrameUrl: string | null = null
    if (activeCode.trim() && revisionNotes.length > 0 && sandboxReady) {
      try {
        annotatedFrameUrl = await requestSandboxFrame(currentFrame, currentTime, false)
      } catch {
        annotatedFrameUrl = null
      }
    }

    const bridgeImg = await composeWebAiBridgeImage({
      refAssets,
      annotatedFrameDataUrl: annotatedFrameUrl,
      revisionNotes,
    })

    patchMotionSession({
      bridgePromptText: compiled,
      bridgeImageDataUrl: bridgeImg?.pngDataUrl ?? null,
      bridgeImageLabel: bridgeImg?.label ?? "",
    })

    if (bridgeImg) {
      const imgCopied = await copyPngDataUrlToClipboard(bridgeImg.pngDataUrl)
      if (!imgCopied) {
        try {
          await navigator.clipboard.writeText(compiled)
        } catch {
          setAiError("Unable to copy prompt to clipboard.")
          return
        }
      }
    } else {
      try {
        await navigator.clipboard.writeText(compiled)
      } catch {
        setAiError("Unable to copy motion prompt to clipboard.")
        return
      }
    }

    if (!selectedWebAccountId || !onOpenWebAiAccount) {
      showToast(
        bridgeImg
          ? "Reference image copied to clipboard. Paste into your AI session or add an AI Account in Accounts."
          : "Scene prompt copied to clipboard. Paste (Ctrl+V) into your AI session, then click 'Apply Code from Clipboard'."
      )
      return
    }

    patchMotionSession({ pendingClipboardAutoApply: true })
    showToast(
      bridgeImg
        ? "Step 1: Paste image (Ctrl+V) in chat → Step 2: Click 'Copy Prompt' in the top bar."
        : "Scene prompt copied! Press Ctrl+V in chat, copy the generated code, and click 'Apply Code to Studio'."
    )
    onOpenWebAiAccount(selectedWebAccountId)
  }

  // ---------------------------------------------------------------------------
  // Output Folder & FFmpeg Deterministic Video Export
  // ---------------------------------------------------------------------------
  const refreshFfmpegStatus = useCallback(async () => {
    try {
      const info = await invoke<ExternalToolInfo>("motion_get_ffmpeg_status")
      setFfmpegInfo(info)
    } catch {}
  }, [])

  useEffect(() => {
    void refreshFfmpegStatus()
    let unlisten: (() => void) | undefined
    void listen<DepProgressPayload>("stockstudio-metadata-dep-progress", (ev) => {
      if (ev.payload?.tool_id === "ffmpeg") {
        setFfmpegInstallProgress({
          percent: ev.payload.percent,
          detail: ev.payload.detail,
        })
      }
    })
      .then((fn) => {
        unlisten = fn
      })
      .catch(() => {})
    return () => {
      if (unlisten) unlisten()
    }
  }, [refreshFfmpegStatus])

  const handleInstallFfmpeg = async () => {
    setFfmpegInstalling(true)
    setExportError(null)
    setFfmpegInstallProgress({ percent: 2, detail: "Downloading verified FFmpeg…" })
    try {
      const info = await invoke<ExternalToolInfo>("motion_install_ffmpeg")
      setFfmpegInfo(info)
      showToast(`FFmpeg v${info.version || info.target_version} siap digunakan!`)
    } catch (err) {
      setExportError(typeof err === "string" ? err : "Gagal menginstal FFmpeg.")
    } finally {
      setFfmpegInstalling(false)
      setFfmpegInstallProgress(null)
    }
  }

  const handlePickOutputFolder = async () => {
    try {
      const folder = await invoke<string | null>("pick_converter_folder", {
        title: "Select Motion Studio Output Folder",
      })
      if (folder) setOutputDir(folder)
    } catch {}
  }

  const handleRevealPath = async (targetPath: string) => {
    const clean = targetPath.trim()
    if (!clean) return
    try {
      await invoke("motion_reveal_file", { path: clean })
    } catch (err) {
      showToast(
        typeof err === "string" ? err : "Unable to open output location in Explorer."
      )
    }
  }

  const handleOpenFolder = async (folder: string) => {
    await handleRevealPath(folder)
  }

  const requestSandboxFrame = (
    frameIdx: number,
    timeSec: number,
    useSsaa: boolean,
    opaqueBg = false
  ) =>
    new Promise<string>((resolve, reject) => {
      const reqId = `vframe_${++reqSeqRef.current}_${frameIdx}`
      const timer = window.setTimeout(() => {
        pendingCaptureMapRef.current.delete(reqId)
        reject(new Error(`Timed out rendering frame ${frameIdx}.`))
      }, 15000)

      pendingCaptureMapRef.current.set(reqId, {
        resolve: (dataUrl) => {
          window.clearTimeout(timer)
          resolve(dataUrl)
        },
        reject: (err) => {
          window.clearTimeout(timer)
          reject(err)
        },
      })

      postToSandbox({
        type: "MOTION_CAPTURE_FRAME",
        requestId: reqId,
        frameIndex: frameIdx,
        timeSec,
        durationSec: config.durationSec,
        fps: config.fps,
        supersample: useSsaa,
        opaqueBg,
        mimeType: "image/png",
      })
    })
  requestSandboxFrameRef.current = requestSandboxFrame

  const uint8SliceToBase64 = (bytes: Uint8Array): string => {
    const chunkSize = 0x8000
    const parts: string[] = []
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
      let chunkStr = ""
      for (let j = 0; j < slice.length; j++) {
        chunkStr += String.fromCharCode(slice[j])
      }
      parts.push(chunkStr)
    }
    return window.btoa(parts.join(""))
  }

  const requestWebCodecsH264 = (
    width: number,
    height: number,
    fpsVal: number,
    durationVal: number,
    framesTotal: number,
    useSsaa: boolean,
    opaqueBg: boolean
  ): Promise<{
    containerBuffer: ArrayBuffer
    containerFormat: "mp4" | "annexb"
    fullRange: boolean
    encoderMode: "hardware" | "software"
  }> =>
    new Promise((resolve, reject) => {
      const reqId = `wc_${++reqSeqRef.current}`
      const timeoutMs = Math.max(60_000, framesTotal * 1200)
      const timer = window.setTimeout(() => {
        if (pendingWebCodecsRef.current?.requestId === reqId) {
          pendingWebCodecsRef.current = null
        }
        postToSandbox({ type: "MOTION_WEBCODECS_ABORT" })
        reject(new Error("Timed out encoding video via WebCodecs."))
      }, timeoutMs)

      pendingWebCodecsRef.current = {
        requestId: reqId,
        resolve: (res) => {
          window.clearTimeout(timer)
          resolve(res)
        },
        reject: (err) => {
          window.clearTimeout(timer)
          reject(err)
        },
      }

      postToSandbox({
        type: "MOTION_WEBCODECS_ENCODE",
        requestId: reqId,
        width,
        height,
        fps: fpsVal,
        durationSec: durationVal,
        totalFrames: framesTotal,
        supersample: useSsaa,
        opaqueBg,
      })
    })

  const openExportModal = () => {
    const verLabel = activeVersion ? `v${activeVersion.versionNumber}` : "v1"
    const suggested = `${slugifyStem(themePrompt)}-${verLabel}`
    setExportFileName((prev) => (prev.trim() ? prev : suggested))
    setExportError(null)
    setExportModalOpen(true)
  }

  const handleRenderVideo = async (customName?: string) => {
    if (exportBusy || !activeCode.trim()) return
    if (!ffmpegInfo?.installed) {
      setExportModalOpen(true)
      showToast("Install FFmpeg Engine first in the Export dialog.")
      return
    }

    setExportError(null)
    setLastExportResult(null)

    const verLabel = activeVersion ? `v${activeVersion.versionNumber}` : "v1"
    const fallbackStem = `${slugifyStem(themePrompt)}-${verLabel}-${dims.width}x${dims.height}-${config.fps}fps`
    const defaultStem = sanitizeFileNameStem(customName ?? exportFileName, fallbackStem)

    let targetPath: string | null = null
    if (outputDir.trim()) {
      const sep = outputDir.includes("/") ? "/" : "\\"
      const cleanDir = outputDir.trim().replace(/[\\/]+$/, "")
      targetPath = `${cleanDir}${sep}${defaultStem}.${exportFormatExt(exportFormat)}`
    } else {
      try {
        targetPath = await invoke<string | null>("motion_pick_save_path", {
          defaultName: defaultStem,
          format: exportFormat,
        })
      } catch (err) {
        setExportError(typeof err === "string" ? err : "Unable to open Save dialog.")
        return
      }
    }
    if (!targetPath) return

    const wasPlayingBefore = isPlaying
    setIsPlaying(false)
    postToAllSandboxes({ type: "MOTION_PLAY_STATE", playing: false })

    cancelExportRef.current = false
    setExportBusy(true)
    const exportStartedAt = performance.now()
    const useSsaa = supersample && config.resolution !== "4k"
    const needsOpaqueBg = exportFormat === "mp4" || exportFormat === "mov"

    let sessionId: string | null = null
    try {
      // Fast Path (WebCodecs GPU H.264 -> ISO-BMFF CFR MP4 -> FFmpeg `-c:v copy` mux)
      if (exportFormat === "mp4") {
        setExportProgress({
          frame: 0,
          total: totalFrames,
          stage: "Starting GPU WebCodecs H.264 encoder…",
        })
        let wcUploadId: string | null = null
        try {
          const wcOut = await requestWebCodecsH264(
            dims.width,
            dims.height,
            config.fps,
            config.durationSec,
            totalFrames,
            useSsaa,
            needsOpaqueBg
          )
          if (cancelExportRef.current) {
            showToast("Video export cancelled.")
            return
          }
          setExportProgress({
            frame: totalFrames,
            total: totalFrames,
            stage: "Muxing fast-start MP4 container…",
          })

          wcUploadId = await invoke<string>("motion_export_wc_begin", {
            container: wcOut.containerFormat,
          })

          // Stream encoded container in bounded 4 MB chunks to avoid huge IPC JSON spikes
          const fullBytes = new Uint8Array(wcOut.containerBuffer)
          const ipcChunkBytes = 4 * 1024 * 1024
          for (let offset = 0; offset < fullBytes.byteLength; offset += ipcChunkBytes) {
            if (cancelExportRef.current) {
              await invoke("motion_export_wc_abort", { uploadId: wcUploadId })
              wcUploadId = null
              showToast("Video export cancelled.")
              return
            }
            const slice = fullBytes.subarray(
              offset,
              Math.min(offset + ipcChunkBytes, fullBytes.byteLength)
            )
            await invoke("motion_export_wc_append", {
              uploadId: wcUploadId,
              chunkBase64: uint8SliceToBase64(slice),
            })
          }

          const totalClientElapsedMs = Math.max(
            1,
            Math.round(performance.now() - exportStartedAt)
          )
          const finishUploadId = wcUploadId
          wcUploadId = null
          const res = await invoke<MotionExportResult>("motion_export_wc_finish", {
            req: {
              upload_id: finishUploadId,
              container: wcOut.containerFormat,
              output_path: targetPath,
              fps: config.fps,
              total_frames: totalFrames,
              full_range: wcOut.fullRange,
              client_elapsed_ms: totalClientElapsedMs,
            },
          })
          setLastExportResult(res)
          setProjectExportedAt(Date.now())
          setProjectLastExportedVersionId(activeVersionId)
          setProjectLastExportPath(res.output_path)
          showToast(
            `✓ MP4 exported (${(res.bytes / (1024 * 1024)).toFixed(2)} MB · ${
              wcOut.encoderMode === "hardware" ? "GPU WebCodecs" : "WebCodecs"
            })`
          )
          return
        } catch (wcErr) {
          if (wcUploadId) {
            try {
              await invoke("motion_export_wc_abort", { uploadId: wcUploadId })
            } catch {}
          }
          const wcMsg = wcErr instanceof Error ? wcErr.message : String(wcErr)
          if (cancelExportRef.current || wcMsg.includes("EXPORT_ABORTED")) {
            showToast("Video export cancelled.")
            return
          }
          // Fall through seamlessly to deterministic PNG -> FFmpeg libx264 pipe
        }
      }

      setExportProgress({ frame: 0, total: totalFrames, stage: "Starting FFmpeg…" })
      const effectiveAlpha =
        !needsOpaqueBg && (config.transparentBg || exportFormat === "mov_alpha")
      const session = await invoke<MotionExportSessionInfo>("motion_export_start", {
        req: {
          format: exportFormat,
          output_path: targetPath,
          width: dims.width,
          height: dims.height,
          fps: config.fps,
          total_frames: totalFrames,
          transparent_bg: effectiveAlpha,
        },
      })
      sessionId = session.session_id

      for (let f = 0; f < totalFrames; f++) {
        if (cancelExportRef.current) {
          await invoke("motion_export_cancel", { sessionId })
          sessionId = null
          showToast("Video export cancelled.")
          return
        }
        const tSec = f / config.fps
        setCurrentTime(tSec)
        setCurrentFrame(f)
        setExportProgress({
          frame: f + 1,
          total: totalFrames,
          stage: `Rendering frame ${f + 1}/${totalFrames}`,
        })
        const pngDataUrl = await requestSandboxFrame(f, tSec, useSsaa, needsOpaqueBg)
        await invoke("motion_export_push_frame", {
          sessionId,
          frameIndex: f,
          pngBase64: pngDataUrl,
        })
      }

      setExportProgress({
        frame: totalFrames,
        total: totalFrames,
        stage:
          exportFormat === "gif"
            ? "Building 256-color GIF palette…"
            : "Finalizing video container…",
      })
      const res = await invoke<MotionExportResult>("motion_export_finalize", {
        sessionId,
      })
      sessionId = null
      setLastExportResult(res)
      setProjectExportedAt(Date.now())
      setProjectLastExportedVersionId(activeVersionId)
      setProjectLastExportPath(res.output_path)
      showToast(`✓ Export complete (${(res.bytes / (1024 * 1024)).toFixed(2)} MB)`)
    } catch (err) {
      if (sessionId) {
        try {
          await invoke("motion_export_cancel", { sessionId })
        } catch {}
      }
      setExportError(
        typeof err === "string"
          ? err
          : err instanceof Error
          ? err.message
          : "Export gagal."
      )
      void refreshFfmpegStatus()
    } finally {
      setExportBusy(false)
      setExportProgress(null)
      if (wasPlayingBefore && !cancelExportRef.current) {
        setIsPlaying(true)
        postToAllSandboxes({ type: "MOTION_PLAY_STATE", playing: true })
      }
    }
  }

  // Live zero-latency bilingual style recommendation synced with `resolveAutoMotionCraftHint`
  const styleRecommendation = useMemo(
    () =>
      recommendMotionStyles(themePrompt, {
        hasRefAssets: refAssets.length > 0,
        transparentBg: config.transparentBg,
      }),
    [themePrompt, refAssets.length, config.transparentBg]
  )
  const recommendedPrimaryStyle = useMemo(
    () =>
      styleRecommendation.primaryId
        ? getMotionStyleById(styleRecommendation.primaryId)
        : null,
    [styleRecommendation.primaryId]
  )

  // Filtered styles for the `[⊞]` Style Preview Pop-up Modal
  const filteredModalStyles = useMemo(() => {
    const q = styleSearch.trim().toLowerCase()
    const recRank = new Map<string, number>()
    styleRecommendation.recommendedIds.forEach((id, idx) => recRank.set(id, idx))

    const filtered = MOTION_STYLES.filter((s) => {
      const guidance = getMotionStyleGuidance(s.id)
      if (
        styleCategoryFilter !== "all" &&
        !guidance.purposes.includes(styleCategoryFilter)
      ) {
        return false
      }
      if (!q) return true
      return (
        s.name.toLowerCase().includes(q) ||
        guidance.summary.id.toLowerCase().includes(q) ||
        guidance.summary.en.toLowerCase().includes(q) ||
        guidance.bestFor.id.toLowerCase().includes(q) ||
        guidance.bestFor.en.toLowerCase().includes(q) ||
        s.tags.some((t) => t.toLowerCase().includes(q))
      )
    })

    if (recRank.size === 0) return filtered
    return [...filtered].sort((a, b) => {
      const ra = recRank.has(a.id) ? recRank.get(a.id)! : 999
      const rb = recRank.has(b.id) ? recRank.get(b.id)! : 999
      if (ra !== rb) return ra - rb
      return 0
    })
  }, [styleCategoryFilter, styleSearch, styleRecommendation.recommendedIds])

  const unexportedProjectsCount = useMemo(
    () => savedProjects.filter((p) => !isMotionProjectExported(p)).length,
    [savedProjects]
  )
  const pinnedProjectsCount = useMemo(
    () => savedProjects.filter((p) => p.pinned).length,
    [savedProjects]
  )
  const clearableExportedCount = useMemo(
    () =>
      savedProjects.filter(
        (p) => !p.pinned && isMotionProjectExported(p) && p.id !== projectId
      ).length,
    [savedProjects, projectId]
  )
  const filteredSavedProjects = useMemo(() => {
    const q = projectsSearch.trim().toLowerCase()
    return savedProjects.filter((p) => {
      if (projectsFilter === "unexported" && isMotionProjectExported(p)) {
        return false
      }
      if (projectsFilter === "exported" && !isMotionProjectExported(p)) {
        return false
      }
      if (projectsFilter === "pinned" && !p.pinned) return false
      if (!q) return true
      return (
        p.title.toLowerCase().includes(q) ||
        p.themePrompt.toLowerCase().includes(q) ||
        p.styleId.toLowerCase().includes(q)
      )
    })
  }, [savedProjects, projectsFilter, projectsSearch])

  const checkWarningsCount = useMemo(
    () =>
      checkReport
        ? checkReport.findings.filter((f) => f.level !== "pass").length
        : 0,
    [checkReport]
  )

  const hasScene = Boolean(activeCode.trim())
  const effectiveBackdrop: MotionBackdropMode = config.transparentBg
    ? "checkerboard"
    : backdropMode

  const exportPercent = exportProgress
    ? Math.round((exportProgress.frame / Math.max(1, exportProgress.total)) * 100)
    : 0

  return (
    <div className="md-shell ms2-shell">
      {toastMsg && <div className="mi-copy-toast">{toastMsg}</div>}

      {/* Hidden Multi-Asset Reference File Input */}
      <input
        ref={refAssetInputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          const files = Array.from(e.target.files || [])
          if (files.length === 0) return
          files.forEach((f) => {
            const reader = new FileReader()
            reader.onload = () => {
              if (typeof reader.result === "string") {
                const dataUrl = reader.result
                void analyzeImageVisualFingerprint(dataUrl).then((visualMeta) => {
                  setRefAssets((prev) => [
                    ...prev,
                    {
                      id: `asset_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                      name: f.name,
                      dataUrl,
                      visualMeta,
                    },
                  ])
                })
              }
            }
            reader.readAsDataURL(f)
          })
          e.target.value = ""
        }}
      />

      <div className="md-workspace-layout">
        {/* ===================================================================
            LEFT PANE: TOP TOOLBAR + LIVE VIEWPORT + ANNOTATOR + TIMELINE
            =================================================================== */}
        <div className="md-workspace-left">
          <div className="md-toolbar">
            <div className="md-toolbar-group">
              <button
                type="button"
                className="md-btn md-btn--sm md-btn--soft"
                onClick={() => void handleResetProject()}
                disabled={exportBusy}
                title="Simpan otomatis project aktif & mulai scene baru"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
                <span>New</span>
              </button>

              <button
                type="button"
                className="md-btn md-btn--sm ms2-projects-btn"
                onClick={() => {
                  setConfirmDeleteProjectId(null)
                  setConfirmClearExported(false)
                  setEditingProjectId(null)
                  setProjectsModalOpen(true)
                }}
                disabled={exportBusy}
                title={
                  unexportedProjectsCount > 0
                    ? `${unexportedProjectsCount} project belum di-export`
                    : "Buka galeri project tersimpan otomatis"
                }
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                </svg>
                <span>
                  Projects{savedProjects.length > 0 ? ` (${savedProjects.length})` : ""}
                </span>
                {unexportedProjectsCount > 0 && (
                  <span className="ms2-projects-dot" aria-hidden="true" />
                )}
              </button>

              {versions.length > 0 && (
                <>
                  <span className="md-toolbar-sep" />
                  <div
                    className="md-segmented ms2-version-tabs"
                    role="tablist"
                    aria-label="Cut versions"
                  >
                    {versions.map((ver) => {
                      const isActive = ver.id === activeVersionId
                      const verStyle = formatMotionVersionStyleBadge(
                        ver.styleId,
                        ver.resolvedStyleId
                      )
                      return (
                        <button
                          key={ver.id}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          className={`md-seg-btn ms2-ver-tab ${
                            isActive ? "is-active" : ""
                          }`}
                          onClick={() => switchToVersion(ver)}
                          title={`v${ver.versionNumber} · ${verStyle.full} · ${ver.dimension.toUpperCase()} — ${ver.briefSummary}`}
                        >
                          <span className="ms2-ver-num">v{ver.versionNumber}</span>
                          {isActive && (
                            <span className="ms2-ver-style">· {verStyle.short}</span>
                          )}
                        </button>
                      )
                    })}
                  </div>

                  {versions.length >= 2 && (
                    <button
                      type="button"
                      className={`md-btn md-btn--sm ${
                        compareVersion ? "md-btn--accent" : ""
                      }`}
                      onClick={() => {
                        if (compareVersion) {
                          setCompareVersionId(null)
                          setCompareSandboxReady(false)
                        } else {
                          const other =
                            [...versions]
                              .reverse()
                              .find((v) => v.id !== activeVersionId) ?? null
                          if (other) {
                            setCompareSandboxReady(false)
                            setCompareVersionId(other.id)
                          }
                        }
                      }}
                      title="Bandingkan versi saat ini berdampingan dengan versi sebelumnya (side-by-side)"
                    >
                      Compare
                    </button>
                  )}
                </>
              )}
            </div>

            <div className="md-toolbar-group">
              {hasScene && (
                <button
                  type="button"
                  className={`md-btn md-btn--sm ${
                    checkReport
                      ? checkWarningsCount === 0
                        ? "md-btn--soft"
                        : ""
                      : ""
                  }`}
                  onClick={() => {
                    if (checkReport) setCheckDrawerOpen((o) => !o)
                    else triggerMotionCheck()
                  }}
                  disabled={checking}
                  title="Jalankan / lihat diagnosa kualitas gerakan (Motion Check)"
                >
                  <span>
                    {checking
                      ? "Checking…"
                      : checkReport
                      ? checkWarningsCount === 0
                        ? "✓ Motion Check"
                        : `⚠ Check (${checkWarningsCount})`
                      : "✓ Motion Check"}
                  </span>
                </button>
              )}

              <div className="md-segmented" aria-label="Viewport backdrop">
                {(
                  [
                    { id: "dark", label: "Dark" },
                    { id: "checkerboard", label: "Alpha" },
                    { id: "light", label: "Light" },
                  ] as const
                ).map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    className={`md-seg-btn ${
                      effectiveBackdrop === b.id ? "is-active" : ""
                    }`}
                    onClick={() => {
                      setBackdropMode(b.id)
                      if (b.id === "checkerboard") {
                        setConfig((c) => ({ ...c, transparentBg: true }))
                      } else if (config.transparentBg) {
                        setConfig((c) => ({ ...c, transparentBg: false }))
                      }
                    }}
                  >
                    {b.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                className="md-btn md-btn--sm"
                onClick={() => {
                  setCodeDraft(activeCode)
                  setCodeModalOpen(true)
                }}
                title="Lihat atau tempel kode scene JavaScript secara manual"
              >
                &lt;/&gt; Code
              </button>
            </div>
          </div>

          {/* MAIN VIEWER STAGE */}
          <div className="ms2-stage-body">
            {!hasScene ? (
              <div className="md-stage-scroll">
                <div className="md-empty-stage">
                  <div className="md-empty-icon">
                    <svg
                      width="22"
                      height="22"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                  </div>
                  <div className="md-empty-title">
                    Enter a Theme / Keyword on the right, then click Generate Code
                  </div>
                  <div className="md-empty-sub">
                    Renders procedural scene code into crisp{" "}
                    <strong>.MP4, .MOV ProRes 4444 Alpha, &amp; .GIF</strong> up to{" "}
                    <strong>4K 60fps</strong> with visual on-frame revision annotations.
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap", justifyContent: "center" }}>
                    <button
                      type="button"
                      className="md-btn md-btn--accent"
                      onClick={() => void handleLaunchWebAccountBridge()}
                    >
                      Generate Code
                    </button>
                    <button
                      type="button"
                      className="md-btn"
                      onClick={() => void tryApplyClipboardScene(false)}
                    >
                      Apply Code from Clipboard
                    </button>
                    <button
                      type="button"
                      className="md-btn md-btn--ghost"
                      onClick={() =>
                        commitNewSceneVersion(
                          selectedStyle.previewSpec.starterCode,
                          `Sample: ${selectedStyle.name}`
                        )
                      }
                    >
                      ▶ Load Style Sample
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <>
                <div className="ms2-viewport-area">
                  {/* Single or Side-by-Side Synchronized Version Compare (Static Proportional Frame) */}
                  <div
                    className={`ms2-compare-grid ${
                      compareVersion ? "" : "is-single"
                    }`}
                    style={{
                      ["--ms2-aspect-num" as string]: String(
                        dims.width / Math.max(1, dims.height)
                      ),
                    }}
                  >
                    {compareVersion && (
                      <div className="ms2-pane-slot">
                        <div
                          className={`ms2-frame-pane ${
                            effectiveBackdrop === "checkerboard"
                              ? "is-checker"
                              : effectiveBackdrop === "light"
                              ? "is-light"
                              : ""
                          }`}
                        >
                          <iframe
                            ref={compareIframeRef}
                            className="ms2-sandbox-iframe"
                            sandbox="allow-scripts allow-same-origin"
                            src="/motion-sandbox.html"
                            title="Motion Studio Comparison Sandbox"
                            onLoad={() => postToCompareSandbox({ type: "MOTION_PING" })}
                          />
                          <span className="ms2-pane-tag">
                            v{compareVersion.versionNumber}
                            {compareVersionStyle
                              ? ` · ${compareVersionStyle.full}`
                              : ""}{" "}
                            (Compare)
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="ms2-pane-slot">
                      <div
                        className={`ms2-frame-pane ${
                          effectiveBackdrop === "checkerboard"
                            ? "is-checker"
                            : effectiveBackdrop === "light"
                            ? "is-light"
                            : ""
                        }`}
                      >
                        <iframe
                          ref={iframeRef}
                          className="ms2-sandbox-iframe"
                          sandbox="allow-scripts allow-same-origin"
                          src="/motion-sandbox.html"
                          title="Motion Studio Primary Sandbox"
                          onLoad={() => postToSandbox({ type: "MOTION_PING" })}
                        />

                      {/* Interactive Overlay: Whole-Object Hold-to-Drag (Select) & Pin/Box/Pencil Annotator */}
                      <div
                        className={`ms2-annotator-overlay ${
                          annotatorTool !== "none"
                            ? "is-drawing"
                            : isDraggingLayer
                            ? "is-dragging-layer"
                            : hoveredLayerObj
                            ? "is-hovering-layer"
                            : "is-selecting"
                        }`}
                        onPointerDown={handleAnnotatorPointerDown}
                        onPointerMove={handleAnnotatorPointerMove}
                        onPointerUp={handleAnnotatorPointerUp}
                        onPointerLeave={() => {
                          if (!dragLayerRef.current) setHoveredLayerId(null)
                        }}
                      >
                        {annotatorTool === "none" && hoveredLayerObj?.boundsNorm && (
                          <div
                            className="ms2-layer-hover-box"
                            style={{
                              left: `${hoveredLayerObj.boundsNorm.x * 100}%`,
                              top: `${hoveredLayerObj.boundsNorm.y * 100}%`,
                              width: `${hoveredLayerObj.boundsNorm.w * 100}%`,
                              height: `${hoveredLayerObj.boundsNorm.h * 100}%`,
                            }}
                          >
                            <span className="ms2-layer-box-tag">
                              {getLayerGlyph(hoveredLayerObj.kind)} {hoveredLayerObj.label}
                            </span>
                          </div>
                        )}

                        {annotatorTool === "none" && selectedLayerObj?.boundsNorm && (
                          <div
                            className="ms2-layer-select-box"
                            style={{
                              left: `${selectedLayerObj.boundsNorm.x * 100}%`,
                              top: `${selectedLayerObj.boundsNorm.y * 100}%`,
                              width: `${selectedLayerObj.boundsNorm.w * 100}%`,
                              height: `${selectedLayerObj.boundsNorm.h * 100}%`,
                            }}
                          >
                            <span className="ms2-layer-corner is-tl" />
                            <span className="ms2-layer-corner is-tr" />
                            <span className="ms2-layer-corner is-bl" />
                            <span className="ms2-layer-corner is-br" />
                            <div className="ms2-layer-box-tag is-selected">
                              <span>
                                {getLayerGlyph(selectedLayerObj.kind)} {selectedLayerObj.label}
                              </span>
                              {(Math.abs(layerOverrides[selectedLayerObj.id]?.dxNorm ?? 0) >
                                0.001 ||
                                Math.abs(layerOverrides[selectedLayerObj.id]?.dyNorm ?? 0) >
                                  0.001) && (
                                <button
                                  type="button"
                                  className="ms2-layer-reset-inline"
                                  title="Reset posisi layer ini"
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    resetLayerPosition(selectedLayerObj.id)
                                  }}
                                >
                                  ↺
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                        <svg
                          className="ms2-annotator-svg"
                          viewBox="0 0 1000 1000"
                          preserveAspectRatio="none"
                        >
                          <defs>
                            <marker
                              id="ms2-arrowhead"
                              markerWidth="8"
                              markerHeight="8"
                              refX="6"
                              refY="4"
                              orient="auto"
                            >
                              <path d="M0,0 L8,4 L0,8 Z" fill="#FE9300" />
                            </marker>
                          </defs>

                          {revisionNotes.map((n) => {
                            if (n.kind === "box") {
                              return (
                                <rect
                                  key={n.id}
                                  x={n.xNorm * 1000}
                                  y={n.yNorm * 1000}
                                  width={(n.wNorm ?? 0.1) * 1000}
                                  height={(n.hNorm ?? 0.1) * 1000}
                                  fill="rgba(254, 147, 0, 0.12)"
                                  stroke="#FE9300"
                                  strokeWidth="3"
                                  strokeDasharray="10 6"
                                  rx="6"
                                />
                              )
                            }
                            if (
                              n.kind === "pencil" &&
                              n.points &&
                              n.points.length >= 2
                            ) {
                              const d = n.points
                                .map(
                                  (p, i) =>
                                    `${i === 0 ? "M" : "L"}${(p.x * 1000).toFixed(
                                      1
                                    )},${(p.y * 1000).toFixed(1)}`
                                )
                                .join(" ")
                              return (
                                <path
                                  key={n.id}
                                  d={d}
                                  fill="none"
                                  stroke="#FE9300"
                                  strokeWidth="4"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  markerEnd="url(#ms2-arrowhead)"
                                />
                              )
                            }
                            return null
                          })}

                          {/* Live in-progress drag preview */}
                          {draftDraw && draftDraw.kind === "box" && (
                            <rect
                              x={Math.min(draftDraw.startX, draftDraw.currX) * 1000}
                              y={Math.min(draftDraw.startY, draftDraw.currY) * 1000}
                              width={
                                Math.abs(draftDraw.currX - draftDraw.startX) * 1000
                              }
                              height={
                                Math.abs(draftDraw.currY - draftDraw.startY) * 1000
                              }
                              fill="rgba(254, 147, 0, 0.16)"
                              stroke="#FE9300"
                              strokeWidth="3"
                              strokeDasharray="8 5"
                            />
                          )}
                          {draftDraw &&
                            draftDraw.kind === "pencil" &&
                            draftDraw.points.length >= 2 && (
                              <path
                                d={draftDraw.points
                                  .map(
                                    (p, i) =>
                                      `${i === 0 ? "M" : "L"}${(p.x * 1000).toFixed(
                                        1
                                      )},${(p.y * 1000).toFixed(1)}`
                                  )
                                  .join(" ")}
                                fill="none"
                                stroke="#FE9300"
                                strokeWidth="4"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                markerEnd="url(#ms2-arrowhead)"
                              />
                            )}
                        </svg>

                        {revisionNotes.map((n, idx) => (
                          <button
                            key={n.id}
                            type="button"
                            className="ms2-note-badge-pin"
                            style={{
                              left: `${n.xNorm * 100}%`,
                              top: `${n.yNorm * 100}%`,
                            }}
                            title={`#${idx + 1} (${n.kind.toUpperCase()}) @ ${n.timeSec.toFixed(
                              2
                            )}s: ${n.note || "(isi catatan di kanan)"}`}
                            onClick={(ev) => {
                              ev.stopPropagation()
                              seekTo(n.timeSec, false)
                              setOpenSections((s) => ({ ...s, brief: true }))
                            }}
                          >
                            {idx + 1}
                          </button>
                        ))}
                      </div>

                      <span className="ms2-pane-tag">
                        {activeVersion
                          ? `v${activeVersion.versionNumber}${
                              activeVersionStyle
                                ? ` · ${activeVersionStyle.full}`
                                : ""
                            } · `
                          : ""}
                        {dimension.toUpperCase()} · {dims.width}×{dims.height} ·{" "}
                        {config.fps}fps
                        {config.transparentBg ? " · ALPHA" : ""}
                      </span>
                      </div>
                    </div>
                  </div>

                  {sceneError && (
                    <div className="ms2-error-overlay" role="alert">
                      <div>
                        <strong>Scene Runtime Error:</strong> {sceneError}
                      </div>
                      <button
                        type="button"
                        className="md-btn md-btn--sm md-btn--accent"
                        onClick={() =>
                          void handleLaunchWebAccountBridge(
                            "Fix the runtime error in the current scene."
                          )
                        }
                      >
                        Fix Code with AI →
                      </button>
                    </div>
                  )}
                </div>

                {/* Collapsible Motion Check QA Diagnostic Drawer */}
                {checkDrawerOpen && checkReport && (
                  <div className="ms2-check-drawer">
                    <div className="ms2-check-head">
                      <span>
                        Motion Check ({checkReport.sampledFrames} sampled frames ·{" "}
                        {Math.round(checkReport.movingRatio * 100)}% active motion)
                      </span>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <button
                          type="button"
                          className="md-btn md-btn--sm"
                          onClick={triggerMotionCheck}
                          disabled={checking}
                        >
                          Re-check
                        </button>
                        {checkWarningsCount > 0 && (
                          <button
                            type="button"
                            className="md-btn md-btn--sm md-btn--accent"
                            onClick={() =>
                              void handleLaunchWebAccountBridge(
                                "Improve motion smoothness, easing, and resolve all Motion Check warnings."
                              )
                            }
                          >
                            Fix Findings with AI →
                          </button>
                        )}
                        <button
                          type="button"
                          className="md-btn md-btn--sm md-btn--ghost"
                          onClick={() => setCheckDrawerOpen(false)}
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                    {checkReport.findings.map((f, idx) => (
                      <div key={idx} className={`ms2-check-item is-${f.level}`}>
                        <span>
                          {f.level === "pass" ? "✓" : f.level === "warn" ? "⚠" : "✕"}
                        </span>
                        <span>{f.message}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Floating Center Player & Edit Tool Islands */}
                <div className="ms2-center-dock">
                  <div className="ms2-dock-pill is-player">
                    <button
                      type="button"
                      className="ms2-dock-btn"
                      title="Jump to start (00:00)"
                      aria-label="Jump to start"
                      onClick={() => seekTo(0, false)}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <rect x="4" y="5" width="2.4" height="14" rx="1" />
                        <polygon points="18 19 8.5 12 18 5 18 19" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="ms2-dock-btn"
                      title="Previous frame (-1f)"
                      aria-label="Previous frame"
                      onClick={() => stepFrames(-1)}
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <polygon points="16 19 7 12 16 5 16 19" />
                        <rect x="17.5" y="5" width="2.2" height="14" rx="1" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="ms2-dock-btn is-play"
                      title={isPlaying ? "Pause" : "Play"}
                      aria-label={isPlaying ? "Pause" : "Play"}
                      onClick={togglePlay}
                    >
                      {isPlaying ? (
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <rect x="6" y="4" width="4.2" height="16" rx="1.2" />
                          <rect x="13.8" y="4" width="4.2" height="16" rx="1.2" />
                        </svg>
                      ) : (
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <polygon points="6.5 4 19.5 12 6.5 20 6.5 4" />
                        </svg>
                      )}
                    </button>
                    <button
                      type="button"
                      className="ms2-dock-btn"
                      title="Next frame (+1f)"
                      aria-label="Next frame"
                      onClick={() => stepFrames(1)}
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <rect x="4.3" y="5" width="2.2" height="14" rx="1" />
                        <polygon points="8 5 17 12 8 19 8 5" />
                      </svg>
                    </button>

                    <span className="ms2-dock-time tabular-nums">
                      <strong>{formatTimecode(currentTime)}</strong>
                      <span> / {formatTimecode(config.durationSec)}</span>
                    </span>

                    <span className="ms2-dock-sep" />

                    <button
                      type="button"
                      className={`ms2-dock-btn ${hasAnyMovedLayer ? "is-dirty" : ""}`}
                      title={
                        selectedLayerId && hasAnyMovedLayer
                          ? "Reset posisi layer terpilih"
                          : "Reset semua posisi layer yang digeser"
                      }
                      aria-label="Reset position"
                      disabled={!hasAnyMovedLayer}
                      onClick={() =>
                        resetLayerPosition(
                          selectedLayerId &&
                            (Math.abs(layerOverrides[selectedLayerId]?.dxNorm ?? 0) > 0.001 ||
                              Math.abs(layerOverrides[selectedLayerId]?.dyNorm ?? 0) > 0.001)
                            ? selectedLayerId
                            : undefined
                        )
                      }
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                        <path d="M3 3v5h5" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="ms2-dock-btn"
                      title="Save current frame as PNG"
                      aria-label="Save frame as PNG"
                      onClick={triggerSnapshotPng}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
                        <circle cx="12" cy="13" r="3" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className={`ms2-dock-btn ${!timelineCollapsed ? "is-active" : ""}`}
                      title={
                        timelineCollapsed
                          ? "Tampilkan Multi-Track Timeline"
                          : "Sembunyikan Multi-Track Timeline"
                      }
                      aria-label="Toggle multi-track timeline"
                      onClick={() => setTimelineCollapsed((prev) => !prev)}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <rect x="3" y="4" width="18" height="16" rx="2.5" />
                        <line x1="3" y1="14" x2="21" y2="14" />
                        <line x1="9" y1="14" x2="9" y2="20" />
                      </svg>
                    </button>
                  </div>

                  <div className="ms2-dock-pill is-tools" role="toolbar" aria-label="Canvas edit tools">
                    <button
                      type="button"
                      className={`ms2-dock-btn ${annotatorTool === "none" ? "is-active" : ""}`}
                      title="Select & Drag Object / Text"
                      aria-label="Select and drag layer"
                      onClick={() => setAnnotatorTool("none")}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M4 4l7.07 16.97 2.51-7.39 7.39-2.51L4 4z" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className={`ms2-dock-btn ${annotatorTool === "pin" ? "is-active" : ""}`}
                      title="Pin Revision Note"
                      aria-label="Pin revision note"
                      onClick={() => setAnnotatorTool("pin")}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="4" fill="currentColor" />
                        <circle cx="12" cy="12" r="9" opacity="0.4" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className={`ms2-dock-btn ${annotatorTool === "box" ? "is-active" : ""}`}
                      title="Box Region Note"
                      aria-label="Box region note"
                      onClick={() => setAnnotatorTool("box")}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <rect x="4" y="4" width="16" height="16" rx="3" strokeDasharray="4 2" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className={`ms2-dock-btn ${annotatorTool === "pencil" ? "is-active" : ""}`}
                      title="Pencil Directional Note"
                      aria-label="Pencil directional note"
                      onClick={() => setAnnotatorTool("pencil")}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z" />
                      </svg>
                    </button>
                    {revisionNotes.length > 0 && (
                      <button
                        type="button"
                        className="ms2-dock-btn is-clear"
                        title="Hapus semua catatan revisi"
                        onClick={() => setRevisionNotes([])}
                      >
                        ✕ {revisionNotes.length}
                      </button>
                    )}
                  </div>
                </div>

                {/* Filmora-Style Multi-Track Layer Timeline */}
                {timelineCollapsed ? (
                  <div className="ms2-timeline-collapsed-bar">
                    <div className="ms2-scrubber-wrap" style={{ flex: 1 }}>
                      <input
                        type="range"
                        className="ms2-scrubber"
                        aria-label="Timeline scrubber"
                        min={0}
                        max={config.durationSec}
                        step={1 / config.fps}
                        value={Math.min(currentTime, config.durationSec)}
                        onChange={(e) => seekTo(Number(e.target.value), false)}
                      />
                    </div>
                    <span className="ms2-time-readout tabular-nums">
                      Frame {currentFrame} / {totalFrames}
                    </span>
                    <button
                      type="button"
                      className="ms2-nle-expand-btn"
                      onClick={() => setTimelineCollapsed(false)}
                    >
                      Tracks ({orderedTimelineTracks.length}) ▴
                    </button>
                  </div>
                ) : (
                  <div className="ms2-nle-timeline">
                    <div className="ms2-nle-board">
                      {/* Header Row: Track Count + Filmora Graduated Timecode Ruler */}
                      <div className="ms2-nle-top-row">
                        <div className="ms2-nle-corner" title={`${orderedTimelineTracks.length} Layer Tracks · Frame ${currentFrame}/${totalFrames}`}>
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <rect x="3" y="4" width="18" height="16" rx="2" />
                            <line x1="8" y1="4" x2="8" y2="20" />
                            <line x1="3" y1="10" x2="21" y2="10" />
                            <line x1="3" y1="15" x2="21" y2="15" />
                          </svg>
                          <span>{orderedTimelineTracks.length} Tracks</span>
                        </div>
                        <div
                          ref={rulerLaneRef}
                          className="ms2-nle-ruler"
                          onPointerDown={handleRulerPointerDown}
                          onPointerMove={handleRulerPointerMove}
                          onPointerUp={handleRulerPointerUp}
                          onPointerCancel={handleRulerPointerUp}
                          title="Klik atau geser untuk pindah waktu / frame"
                        >
                          <div className="ms2-nle-active-range-bar" aria-hidden="true" />
                          {(() => {
                            const dur = Math.max(0.5, config.durationSec)
                            const minorTicks: number[] = []
                            for (let i = 0; i < rulerMajorTicks.length - 1; i++) {
                              const a = rulerMajorTicks[i]
                              const b = rulerMajorTicks[i + 1]
                              for (let sub = 1; sub < 5; sub++) {
                                minorTicks.push(a + ((b - a) * sub) / 5)
                              }
                            }
                            return minorTicks.map((t, idx) => (
                              <span
                                key={`sub-${idx}`}
                                className="ms2-nle-subtick"
                                style={{ left: `${(t / dur) * 100}%` }}
                                aria-hidden="true"
                              />
                            ))
                          })()}
                          {rulerMajorTicks.map((sec) => {
                            const pct =
                              (sec / Math.max(0.5, config.durationSec)) * 100
                            return (
                              <span
                                key={`tick-${sec}`}
                                className={`ms2-nle-tick ${
                                  pct > 96 ? "is-end" : pct < 2 ? "is-start" : ""
                                }`}
                                style={{ left: `${pct}%` }}
                              >
                                <span className="ms2-nle-tick-label tabular-nums">
                                  {formatRulerTick(sec)}
                                </span>
                                <span className="ms2-nle-tick-mark" />
                              </span>
                            )
                          })}

                          {revisionNotes.map((n, idx) => (
                            <button
                              key={n.id}
                              type="button"
                              className="ms2-nle-note-tick"
                              style={{
                                left: `${Math.min(
                                  100,
                                  Math.max(
                                    0,
                                    (n.timeSec / Math.max(0.1, config.durationSec)) * 100
                                  )
                                )}%`,
                              }}
                              title={`Catatan #${idx + 1} @ ${n.timeSec.toFixed(2)}s`}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation()
                                seekTo(n.timeSec, false)
                              }}
                            >
                              {idx + 1}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Track Rows Body */}
                      <div ref={tracksScrollRef} className="ms2-nle-tracks-scroll">
                        {dropIndicator && (
                          <div
                            className="ms2-nle-drop-indicator"
                            style={{ top: `${dropIndicator.topPx}px` }}
                            aria-hidden="true"
                          >
                            <span className="ms2-nle-drop-tag">
                              Track {dropIndicator.targetTrackNum}
                            </span>
                          </div>
                        )}
                        {orderedTimelineTracks.length === 0 ? (
                          <div className="ms2-nle-empty">
                            Belum ada layer terdeteksi — putar scene atau arahkan kursor ke kanvas.
                          </div>
                        ) : (
                          orderedTimelineTracks.map((layer, idx) => {
                            const trackNum = orderedTimelineTracks.length - idx
                            const locked = isLayerLocked(layer)
                            const visible = isLayerVisible(layer)
                            const isSelected = selectedLayerId === layer.id
                            const { inSec, outSec, isTrimmed } = getLayerTiming(layer)
                            const dur = Math.max(0.5, config.durationSec)
                            const leftPct = (inSec / dur) * 100
                            const widthPct = Math.max(
                              3,
                              ((outSec - inSec) / dur) * 100
                            )
                            const isDragging = activeClipDragId === layer.id
                            const isRowReordering = isDragging && isReorderingTrack

                            return (
                              <div
                                key={layer.id}
                                data-layer-id={layer.id}
                                className={`ms2-nle-row ${
                                  isSelected ? "is-selected" : ""
                                } ${!visible ? "is-hidden" : ""} ${
                                  isRowReordering ? "is-reorder-source" : ""
                                }`}
                              >
                                {/* Smooth Flat-Matte Track Header (No Stiff Rectangles) */}
                                <div className="ms2-nle-track-head">
                                  <button
                                    type="button"
                                    className={`ms2-nle-track-slot kind-${layer.kind} ${
                                      isSelected ? "is-selected" : ""
                                    } ${locked ? "is-locked" : ""} ${
                                      isDragging ? "is-dragging" : ""
                                    }`}
                                    onPointerDown={(e) =>
                                      handleTrackSlotPointerDown(e, layer, idx)
                                    }
                                    onPointerMove={handleClipPointerMove}
                                    onPointerUp={handleClipPointerUp}
                                    onPointerCancel={handleClipPointerUp}
                                    title={
                                      locked
                                        ? `Track ${trackNum}: ${layer.label} (terkunci)`
                                        : `Track ${trackNum}: ${layer.label} · Tahan & geser atas/bawah untuk pindah urutan layer`
                                    }
                                  >
                                    <span className="ms2-nle-track-icon" aria-hidden="true">
                                      {layer.kind === "text" ? (
                                        <svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                                          <path d="M5 6h14" />
                                          <path d="M12 6v12" />
                                          <path d="M9 18h6" />
                                        </svg>
                                      ) : layer.kind === "fx" ? (
                                        <svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="currentColor" stroke="none">
                                          <path d="M12 3.5c.6 4.2 2.3 5.9 6.5 6.5-4.2.6-5.9 2.3-6.5 6.5-.6-4.2-2.3-5.9-6.5-6.5 4.2-.6 5.9-2.3 6.5-6.5z" />
                                        </svg>
                                      ) : layer.kind === "background" ? (
                                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                                          <path d="m12 4.5 7.5 4-7.5 4-7.5-4L12 4.5z" />
                                          <path d="m4.5 13 7.5 4 7.5-4" />
                                        </svg>
                                      ) : (
                                        <svg width="11.5" height="11.5" viewBox="0 0 24 24" fill="currentColor" stroke="none">
                                          <path d="M7.5 6.4c0-1.1 1.2-1.7 2.1-1.1l7.8 5.1c.8.5.8 1.7 0 2.2l-7.8 5.1c-.9.6-2.1 0-2.1-1.1V6.4z" />
                                        </svg>
                                      )}
                                    </span>
                                    <span className="ms2-nle-track-num">{trackNum}</span>
                                  </button>

                                  <button
                                    type="button"
                                    className={`ms2-nle-icon-btn ${
                                      locked ? "is-active-lock" : ""
                                    }`}
                                    onClick={() => toggleLayerLock(layer)}
                                    title={
                                      locked
                                        ? "Buka kunci layer"
                                        : "Kunci layer (agar tidak tergeser)"
                                    }
                                    aria-label={locked ? "Unlock layer" : "Lock layer"}
                                  >
                                    {locked ? (
                                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                                        <rect x="4" y="11" width="16" height="10" rx="2" />
                                        <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                                      </svg>
                                    ) : (
                                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                        <rect x="4" y="11" width="16" height="10" rx="2" />
                                        <path d="M8 11V7a4 4 0 0 1 7.6-1.7" />
                                      </svg>
                                    )}
                                  </button>

                                  <button
                                    type="button"
                                    className={`ms2-nle-icon-btn ${
                                      !visible ? "is-active-hide" : ""
                                    }`}
                                    onClick={() => toggleLayerVisibility(layer)}
                                    title={
                                      visible
                                        ? "Sembunyikan layer (Hide)"
                                        : "Tampilkan layer (Show)"
                                    }
                                    aria-label={visible ? "Hide layer" : "Show layer"}
                                  >
                                    {visible ? (
                                      <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z" />
                                        <circle cx="12" cy="12" r="2.6" />
                                      </svg>
                                    ) : (
                                      <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M17.94 17.94A10.9 10.9 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.06-5.94" />
                                        <path d="M9.9 4.24A10.9 10.9 0 0 1 12 4c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19" />
                                        <line x1="2" y1="2" x2="22" y2="22" />
                                      </svg>
                                    )}
                                  </button>
                                </div>

                                {/* Filmora Two-Tone Clip Track Lane */}
                                <div
                                  className="ms2-nle-track-lane"
                                  onPointerDown={handleRulerPointerDown}
                                  onPointerMove={handleRulerPointerMove}
                                  onPointerUp={handleRulerPointerUp}
                                  onPointerCancel={handleRulerPointerUp}
                                >
                                  <div
                                    className={`ms2-nle-clip kind-${layer.kind} ${
                                      isSelected ? "is-selected" : ""
                                    } ${locked ? "is-locked" : ""} ${
                                      !visible ? "is-hidden" : ""
                                    } ${isTrimmed ? "is-trimmed" : ""} ${
                                      isDragging ? "is-dragging" : ""
                                    } ${isRowReordering ? "is-reordering" : ""}`}
                                    style={{
                                      left: `${leftPct}%`,
                                      width: `${widthPct}%`,
                                      ...(isRowReordering
                                        ? {
                                            ["--ms2-drag-dy" as string]: `${clipDragOffsetY}px`,
                                          }
                                        : {}),
                                    }}
                                    onPointerMove={handleClipPointerMove}
                                    onPointerUp={handleClipPointerUp}
                                    onPointerCancel={handleClipPointerUp}
                                    onDoubleClick={(e) => {
                                      e.stopPropagation()
                                      if (!locked && isTrimmed) {
                                        resetLayerTiming(layer.id)
                                      }
                                    }}
                                  >
                                    {!locked && (
                                      <div
                                        className="ms2-clip-handle is-left"
                                        title="Tarik untuk memotong awal (Trim In)"
                                        onPointerDown={(e) =>
                                          handleClipPointerDown(e, layer, idx, "trim-in")
                                        }
                                      />
                                    )}
                                    <div
                                      className="ms2-clip-inner"
                                      title={
                                        locked
                                          ? `${layer.label} (terkunci)`
                                          : `${layer.label} (${inSec.toFixed(
                                              1
                                            )}s – ${outSec.toFixed(
                                              1
                                            )}s) · Geser atas/bawah untuk pindah layer · Tarik tepi untuk trim`
                                      }
                                      onPointerDown={(e) =>
                                        handleClipPointerDown(e, layer, idx, "move")
                                      }
                                    >
                                      <div className="ms2-clip-top">
                                        <span className="ms2-clip-type-badge" aria-hidden="true">
                                          {layer.kind === "text"
                                            ? "T"
                                            : layer.kind === "fx"
                                            ? "✦"
                                            : layer.kind === "background"
                                            ? "▤"
                                            : "▶"}
                                        </span>
                                        <span className="ms2-clip-label">
                                          {layer.label}
                                        </span>
                                        {(isTrimmed || isDragging) && (
                                          <span className="ms2-clip-time tabular-nums">
                                            {inSec.toFixed(1)}s–{outSec.toFixed(1)}s
                                          </span>
                                        )}
                                      </div>
                                      <div className="ms2-clip-accent-band" aria-hidden="true" />
                                    </div>
                                    {!locked && (
                                      <div
                                        className="ms2-clip-handle is-right"
                                        title="Tarik untuk memotong akhir (Trim Out)"
                                        onPointerDown={(e) =>
                                          handleClipPointerDown(e, layer, idx, "trim-out")
                                        }
                                      />
                                    )}
                                  </div>
                                </div>
                              </div>
                            )
                          })
                        )}
                      </div>

                      {/* Continuous Vertical Playhead Line */}
                      <div className="ms2-nle-playhead-rail" aria-hidden="true">
                        <div
                          className="ms2-nle-playhead-line"
                          style={{
                            left: `${Math.min(
                              100,
                              Math.max(
                                0,
                                (currentTime / Math.max(0.5, config.durationSec)) * 100
                              )
                            )}%`,
                          }}
                        >
                          <span className="ms2-nle-playhead-cap" />
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* ===================================================================
            RIGHT 370px HUD SIDEBAR: 3 COLLAPSIBLE SECTIONS (UPSCALER LAYOUT)
            =================================================================== */}
        <div className="md-hud-sidebar">
          <div className="md-hud-scroll">
            {/* SECTION 1: CREATIVE BRIEF, STYLE (+ POPUP ICON) & FREE AI BRIDGE */}
            <div className={`md-hud-section ${openSections.brief ? "is-open" : ""}`}>
              <button
                type="button"
                className="md-hud-section-head"
                onClick={() =>
                  setOpenSections((prev) => ({ ...prev, brief: !prev.brief }))
                }
              >
                <span className="md-hud-section-title">
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M12 3l1.9 5.8H20l-4.9 3.6 1.9 5.8L12 14.6l-5 3.6 1.9-5.8L4 8.8h6.1L12 3z" />
                  </svg>
                  Creative Brief &amp; Style
                </span>
                <span className="md-hud-chevron">›</span>
              </button>

              <div className="md-hud-collapse">
                <div className="md-hud-body">
                  <div className="md-hud-body-inner">
                    {/* THEME / KEYWORD INPUT */}
                    <div className="md-field-group">
                      <label className="md-field-label">
                        <span>Theme / Keyword</span>
                        <span className="md-field-hint">
                          {hasScene && revisionNotes.length > 0
                            ? "Revision Mode"
                            : "Motion Brief"}
                        </span>
                      </label>
                      <textarea
                        className="ms2-textarea"
                        placeholder="e.g. Golden Ramadan lantern seamless loop, transparent startup rocket icon, or business KPI chart…"
                        value={themePrompt}
                        onChange={(e) => setThemePrompt(e.target.value)}
                      />
                    </div>

                    {/* STYLE DROPDOWN + `[⊞]` PREVIEW POP-UP BUTTON NEXT TO "Style" */}
                    <div className="md-field-group">
                      <div className="md-field-label">
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 7,
                          }}
                        >
                          <span>Style</span>
                          <button
                            type="button"
                            className="ms2-style-icon-btn"
                            onClick={() => setStyleModalOpen(true)}
                            title="Buka Pop-up Thumbnail & Live Preview Semua Style"
                            aria-label="Preview semua style dalam pop-up"
                          >
                            <svg
                              width="13"
                              height="13"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.1"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <rect x="3" y="3" width="7" height="7" rx="1.5" />
                              <rect x="14" y="3" width="7" height="7" rx="1.5" />
                              <rect x="14" y="14" width="7" height="7" rx="1.5" />
                              <rect x="3" y="14" width="7" height="7" rx="1.5" />
                            </svg>
                          </button>
                        </span>
                        <span
                          className={`md-field-hint ${
                            styleId === "auto" && recommendedPrimaryStyle
                              ? "ms2-style-rec-hint"
                              : ""
                          }`}
                        >
                          {styleId === "auto" && recommendedPrimaryStyle
                            ? `★ ${getPurposeLabel(
                                getMotionStyleGuidance(recommendedPrimaryStyle.id)
                                  .primaryPurpose,
                                uiLang
                              )}`
                            : getPurposeLabel(
                                getMotionStyleGuidance(selectedStyle.id).primaryPurpose,
                                uiLang
                              )}
                        </span>
                      </div>

                      <select
                        className="md-select"
                        value={styleId}
                        onChange={(e) => setStyleId(e.target.value)}
                      >
                        <option value="auto">
                          {recommendedPrimaryStyle
                            ? `Auto → ${recommendedPrimaryStyle.name}`
                            : uiText.autoOptionDefault}
                        </option>
                        {styleRecommendation.recommendedIds.length > 0 && (
                          <optgroup label={uiText.optgroupRecommended}>
                            {styleRecommendation.recommendedIds.map((recId) => {
                              const recStyle = getMotionStyleById(recId)
                              return (
                                <option key={`rec-${recStyle.id}`} value={recStyle.id}>
                                  ★ {recStyle.name}
                                </option>
                              )
                            })}
                          </optgroup>
                        )}
                        {MOTION_STYLE_OPTGROUP_PURPOSES.map((group) => {
                          const items = MOTION_STYLES.filter(
                            (st) =>
                              st.id !== "auto" &&
                              getMotionStyleGuidance(st.id).primaryPurpose === group.id &&
                              !styleRecommendation.recommendedIds.includes(st.id)
                          )
                          if (items.length === 0) return null
                          return (
                            <optgroup key={group.id} label={group.label[uiLang]}>
                              {items.map((st) => (
                                <option key={st.id} value={st.id}>
                                  {st.name}
                                </option>
                              ))}
                            </optgroup>
                          )
                        })}
                      </select>
                      <span className="md-field-hint">
                        {styleId === "auto" && recommendedPrimaryStyle
                          ? `★ ${uiText.bestForPrefix} ${
                              getMotionStyleGuidance(recommendedPrimaryStyle.id).bestFor[
                                uiLang
                              ]
                            }`
                          : styleId === "auto"
                          ? getMotionStyleGuidance("auto").bestFor[uiLang]
                          : `${uiText.bestForPrefix} ${
                              getMotionStyleGuidance(selectedStyle.id).bestFor[uiLang]
                            }`}
                      </span>
                    </div>

                    {/* REFERENCE ASSET UPLOAD BUTTON & STRIP */}
                    <div className="md-field-group">
                      <div className="md-field-label">
                        <span>
                          Reference Asset
                          {refAssets.length > 0 ? ` (${refAssets.length})` : ""}
                        </span>
                        {refAssets.length > 0 && (
                          <button
                            type="button"
                            className="md-btn md-btn--sm md-btn--ghost"
                            style={{ height: 20, padding: "0 6px", fontSize: 10.5 }}
                            onClick={() => setRefAssets([])}
                          >
                            Clear
                          </button>
                        )}
                      </div>

                      <button
                        type="button"
                        className="md-btn md-btn--sm ms2-ref-upload-btn"
                        onClick={() => refAssetInputRef.current?.click()}
                        disabled={exportBusy}
                        title="Tambahkan gambar referensi / layer PNG transparan"
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.9"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <rect x="3" y="3" width="18" height="18" rx="2" />
                          <circle cx="8.5" cy="8.5" r="1.5" />
                          <path d="m21 15-5-5L5 21" />
                        </svg>
                        <span>
                          {refAssets.length > 0
                            ? "+ Add Reference Image"
                            : "+ Ref Asset (PNG / JPG / WebP)"}
                        </span>
                      </button>

                      {refAssets.length > 0 && (
                        <>
                          <div className="ms2-asset-strip" style={{ marginTop: 6 }}>
                            {refAssets.map((asset) => (
                              <span
                                className="ms2-asset-chip"
                                key={asset.id}
                                title={
                                  asset.visualMeta
                                    ? `${asset.name} · ${asset.visualMeta.width}×${asset.visualMeta.height} (${
                                        asset.visualMeta.hasAlphaTransparency
                                          ? "Alpha PNG"
                                          : "Opaque"
                                      }) · Palette: ${asset.visualMeta.dominantPalette.join(
                                        ", "
                                      )}`
                                    : asset.name
                                }
                              >
                                <img src={asset.dataUrl} alt={asset.name} />
                                <span>{asset.name}</span>
                                <button
                                  type="button"
                                  className="ms2-asset-remove"
                                  onClick={() =>
                                    setRefAssets((prev) =>
                                      prev.filter((a) => a.id !== asset.id)
                                    )
                                  }
                                  aria-label={`Remove ${asset.name}`}
                                >
                                  ✕
                                </button>
                              </span>
                            ))}
                          </div>

                          <div
                            className="md-preset-group ms2-preset-2col"
                            style={{ marginTop: 6 }}
                          >
                            <button
                              type="button"
                              className={`md-preset-btn ${
                                refAssetMode === "animate_artwork" ? "is-active" : ""
                              }`}
                              onClick={() => setRefAssetMode("animate_artwork")}
                              title="Render the actual high-detail uploaded artwork/layers as living 2.5D footage"
                            >
                              Animate Artwork (2.5D)
                            </button>
                            <button
                              type="button"
                              className={`md-preset-btn ${
                                refAssetMode === "style_reference" ? "is-active" : ""
                              }`}
                              onClick={() => setRefAssetMode("style_reference")}
                              title="Use uploaded image only as palette & style inspiration for a new procedural scene"
                            >
                              Style Reference
                            </button>
                          </div>
                          <span className="md-field-hint">
                            {refAssetMode === "animate_artwork"
                              ? "Preserves 100% original image pixels with 2.5D parallax, shader motion & atmosphere."
                              : "Builds a new procedural shader/3D scene inspired by this image's palette & mood."}
                          </span>
                        </>
                      )}
                    </div>

                    {/* FRAME REVISION NOTES */}
                    {revisionNotes.length > 0 && (
                      <div className="ms2-notes-box">
                        <div className="md-field-label">
                          <span>Frame Revision Notes ({revisionNotes.length})</span>
                          <button
                            type="button"
                            className="md-btn md-btn--sm md-btn--ghost"
                            style={{ height: 20, padding: "0 6px", fontSize: 10.5 }}
                            onClick={() => setRevisionNotes([])}
                          >
                            Clear All
                          </button>
                        </div>
                        {revisionNotes.map((n, idx) => (
                          <div className="ms2-note-row" key={n.id}>
                            <button
                              type="button"
                              className="ms2-note-pill tabular-nums"
                              onClick={() => seekTo(n.timeSec, false)}
                              title="Jump to this note's frame"
                            >
                              #{idx + 1}{" "}
                              {n.kind === "box"
                                ? "▢"
                                : n.kind === "pencil"
                                ? "✎"
                                : "●"}{" "}
                              {n.timeSec.toFixed(1)}s
                            </button>
                            <input
                              type="text"
                              className="md-input"
                              style={{ height: 28, fontSize: 11.5 }}
                              placeholder="Describe the adjustment here…"
                              value={n.note}
                              onChange={(e) => {
                                const val = e.target.value
                                setRevisionNotes((prev) =>
                                  prev.map((item) =>
                                    item.id === n.id ? { ...item, note: val } : item
                                  )
                                )
                              }}
                            />
                            <button
                              type="button"
                              className="ms2-asset-remove"
                              onClick={() =>
                                setRevisionNotes((prev) =>
                                  prev.filter((item) => item.id !== n.id)
                                )
                              }
                            >
                              ✕
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* AI ACCOUNT SELECTOR & GENERATE CODE ACTIONS (OPTION B) */}
                    <div className="md-field-group">
                      <div className="md-field-label">
                        <span>AI Account</span>
                        {onAddWebAiAccount && (
                          <button
                            type="button"
                            className="md-btn md-btn--sm md-btn--ghost"
                            style={{ height: 20, padding: "0 6px", fontSize: 10.5 }}
                            onClick={onAddWebAiAccount}
                          >
                            + Add Account
                          </button>
                        )}
                      </div>

                      {webAiAccounts.length > 0 ? (
                        <select
                          className="md-select"
                          value={selectedWebAccountId}
                          onChange={(e) => setSelectedWebAccountId(e.target.value)}
                        >
                          {webAiAccounts.map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              [{acc.providerName}] {acc.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="md-field-hint">
                          Connect a ChatGPT, Claude, or Gemini session in Accounts (or copy
                          the generated prompt directly to clipboard).
                        </span>
                      )}

                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 7,
                          marginTop: 4,
                        }}
                      >
                        <button
                          type="button"
                          className="md-btn md-btn--accent"
                          style={{ width: "100%", justifyContent: "center" }}
                          onClick={() => void handleLaunchWebAccountBridge()}
                        >
                          {revisionNotes.length > 0
                            ? `Revise Code (${revisionNotes.length} Note${
                                revisionNotes.length > 1 ? "s" : ""
                              }) →`
                            : "Generate Code"}
                        </button>
                        <button
                          type="button"
                          className="md-btn md-btn--soft"
                          style={{ width: "100%", justifyContent: "center" }}
                          onClick={() => void tryApplyClipboardScene(false)}
                        >
                          Apply Code from Clipboard
                        </button>
                      </div>

                      {aiError && (
                        <div className="md-inline-warn" style={{ color: "var(--md-red)" }}>
                          <span>✕</span>
                          <span>{aiError}</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* SECTION 2: CANVAS FORMAT & AUTO-DISCOVERED LIVE SCENE CONTROLS */}
            <div className={`md-hud-section ${openSections.controls ? "is-open" : ""}`}>
              <button
                type="button"
                className="md-hud-section-head"
                onClick={() =>
                  setOpenSections((prev) => ({ ...prev, controls: !prev.controls }))
                }
              >
                <span className="md-hud-section-title">
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <rect x="3" y="4" width="18" height="16" rx="2" />
                    <line x1="8" y1="10" x2="16" y2="10" />
                    <line x1="8" y1="14" x2="13" y2="14" />
                  </svg>
                  Canvas &amp; Live Controls
                  {paramSchema.length > 0 ? ` (${paramSchema.length})` : ""}
                </span>
                <span className="md-hud-chevron">›</span>
              </button>

              <div className="md-hud-collapse">
                <div className="md-hud-body">
                  <div className="md-hud-body-inner">
                    <div className="md-field-group">
                      <span className="md-field-label">
                        <span>Aspect Ratio</span>
                        <span className="tabular-nums" style={{ color: "var(--md-accent-bright)", fontWeight: 700 }}>
                          {dims.width} × {dims.height}
                        </span>
                      </span>
                      <div className="md-preset-group ms2-preset-3col" role="radiogroup">
                        {(["16:9", "9:16", "1:1"] as MotionAspectId[]).map((asp) => (
                          <button
                            key={asp}
                            type="button"
                            className={`md-preset-btn ${
                              config.aspect === asp ? "is-active" : ""
                            }`}
                            onClick={() => setConfig((c) => ({ ...c, aspect: asp }))}
                          >
                            {asp}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="md-field-group">
                      <span className="md-field-label">Resolution</span>
                      <div className="md-preset-group ms2-preset-3col" role="radiogroup">
                        {(
                          [
                            { id: "720p", label: "720p" },
                            { id: "1080p", label: "1080p" },
                            { id: "4k", label: "4K UHD" },
                          ] as Array<{ id: MotionResolutionId; label: string }>
                        ).map((r) => (
                          <button
                            key={r.id}
                            type="button"
                            className={`md-preset-btn ${
                              config.resolution === r.id ? "is-active" : ""
                            }`}
                            onClick={() =>
                              setConfig((c) => ({ ...c, resolution: r.id }))
                            }
                          >
                            {r.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                      <div className="md-field-group">
                        <span className="md-field-label">Frame Rate</span>
                        <select
                          className="md-select"
                          value={config.fps}
                          onChange={(e) =>
                            setConfig((c) => ({
                              ...c,
                              fps: Number(e.target.value) as 24 | 30 | 60,
                            }))
                          }
                        >
                          <option value={24}>24 FPS</option>
                          <option value={30}>30 FPS</option>
                          <option value={60}>60 FPS</option>
                        </select>
                      </div>

                      <div className="md-field-group">
                        <span className="md-field-label">Duration</span>
                        {(() => {
                          const isPresetDuration = (
                            MOTION_DURATION_PRESETS as readonly number[]
                          ).includes(config.durationSec)
                          const showCustomDuration =
                            customDurationMode || !isPresetDuration
                          return (
                            <select
                              className="md-select"
                              value={
                                showCustomDuration
                                  ? "custom"
                                  : String(config.durationSec)
                              }
                              onChange={(e) => {
                                if (e.target.value === "custom") {
                                  setCustomDurationMode(true)
                                  setCustomDurationInput(String(config.durationSec))
                                } else {
                                  const next = Number(e.target.value)
                                  setCustomDurationMode(false)
                                  setCustomDurationInput(String(next))
                                  setConfig((c) => ({ ...c, durationSec: next }))
                                }
                              }}
                            >
                              {MOTION_DURATION_PRESETS.map((sec) => (
                                <option key={sec} value={sec}>
                                  {sec} Seconds
                                </option>
                              ))}
                              <option value="custom">Custom…</option>
                            </select>
                          )
                        })()}
                      </div>
                    </div>

                    {(customDurationMode ||
                      !(MOTION_DURATION_PRESETS as readonly number[]).includes(
                        config.durationSec
                      )) && (
                      <div className="md-field-group">
                        <div className="md-field-label">
                          <span>Custom Duration</span>
                          <span className="md-field-hint">
                            {MOTION_DURATION_MIN_SEC}–{MOTION_DURATION_MAX_SEC}s
                          </span>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <input
                            type="number"
                            className="md-input tabular-nums"
                            min={MOTION_DURATION_MIN_SEC}
                            max={MOTION_DURATION_MAX_SEC}
                            step={1}
                            value={customDurationInput}
                            onChange={(e) => {
                              const raw = e.target.value
                              setCustomDurationInput(raw)
                              if (raw.trim() === "") return
                              const parsed = Number.parseFloat(raw)
                              if (
                                Number.isFinite(parsed) &&
                                parsed >= MOTION_DURATION_MIN_SEC &&
                                parsed <= MOTION_DURATION_MAX_SEC
                              ) {
                                setConfig((c) => ({
                                  ...c,
                                  durationSec: Math.round(parsed),
                                }))
                              }
                            }}
                            onBlur={() => commitCustomDuration(customDurationInput)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                commitCustomDuration(customDurationInput)
                                e.currentTarget.blur()
                              }
                            }}
                          />
                          <span
                            className="md-field-hint"
                            style={{ whiteSpace: "nowrap" }}
                          >
                            Seconds
                          </span>
                        </div>
                        {config.durationSec < 5 ? (
                          <span
                            className="md-field-hint"
                            style={{ color: "var(--md-amber)" }}
                          >
                            Adobe Stock &amp; Shutterstock require at least 5s for stock
                            video (&lt;5s is best for GIF/icons).
                          </span>
                        ) : (
                          <span className="md-field-hint">
                            Microstock standard: 5–60s (commercial sweet spot: 8–20s).
                          </span>
                        )}
                      </div>
                    )}

                    <div className="md-switch-row">
                      <span>Seamless Loop (∞)</span>
                      <button
                        type="button"
                        className={`md-switch ${config.seamlessLoop ? "is-on" : ""}`}
                        onClick={() =>
                          setConfig((c) => ({ ...c, seamlessLoop: !c.seamlessLoop }))
                        }
                      />
                    </div>

                    <div className="md-switch-row">
                      <span>Transparent Background (Alpha)</span>
                      <button
                        type="button"
                        className={`md-switch ${config.transparentBg ? "is-on" : ""}`}
                        onClick={() =>
                          setConfig((c) => {
                            const nextAlpha = !c.transparentBg
                            if (nextAlpha) setBackdropMode("checkerboard")
                            else if (backdropMode === "checkerboard") setBackdropMode("dark")
                            return { ...c, transparentBg: nextAlpha }
                          })
                        }
                      />
                    </div>
                    {config.transparentBg &&
                      (exportFormat === "mp4" || exportFormat === "mov") && (
                        <span className="md-field-hint" style={{ color: "var(--md-amber)" }}>
                          Alpha channel requires .MOV Alpha (ProRes 4444) or .GIF format.
                        </span>
                      )}

                    {/* Auto-Generated Interactive Scene Controls */}
                    {paramSchema.length > 0 && (
                      <div
                        style={{
                          borderTop: "1px solid var(--md-border-subtle)",
                          paddingTop: 10,
                          marginTop: 4,
                          display: "flex",
                          flexDirection: "column",
                          gap: 10,
                        }}
                      >
                        {paramSchema.map((ctrl) => {
                          const val = paramValues[ctrl.key] ?? ctrl.default
                          return (
                            <div className="md-field-group" key={ctrl.key}>
                              <span className="md-field-label">
                                <span>{ctrl.label}</span>
                                <span className="md-field-hint tabular-nums">
                                  {String(val)}
                                </span>
                              </span>

                              {ctrl.type === "number" && (
                                <input
                                  type="range"
                                  className="ms2-scrubber"
                                  min={ctrl.min}
                                  max={ctrl.max}
                                  step={ctrl.step ?? 0.01}
                                  value={Number(val)}
                                  onChange={(e) =>
                                    setParamValues((p) => ({
                                      ...p,
                                      [ctrl.key]: Number(e.target.value),
                                    }))
                                  }
                                />
                              )}

                              {ctrl.type === "color" && (
                                <div className="ms2-color-row">
                                  <input
                                    type="color"
                                    value={String(val)}
                                    onChange={(e) =>
                                      setParamValues((p) => ({
                                        ...p,
                                        [ctrl.key]: e.target.value,
                                      }))
                                    }
                                  />
                                  <input
                                    type="text"
                                    className="md-input"
                                    value={String(val)}
                                    onChange={(e) =>
                                      setParamValues((p) => ({
                                        ...p,
                                        [ctrl.key]: e.target.value,
                                      }))
                                    }
                                  />
                                </div>
                              )}

                              {ctrl.type === "text" && (
                                <input
                                  type="text"
                                  className="md-input"
                                  value={String(val)}
                                  onChange={(e) =>
                                    setParamValues((p) => ({
                                      ...p,
                                      [ctrl.key]: e.target.value,
                                    }))
                                  }
                                />
                              )}

                              {ctrl.type === "boolean" && (
                                <div className="md-switch-row">
                                  <span>{val ? "Enabled" : "Disabled"}</span>
                                  <button
                                    type="button"
                                    className={`md-switch ${val ? "is-on" : ""}`}
                                    onClick={() =>
                                      setParamValues((p) => ({
                                        ...p,
                                        [ctrl.key]: !val,
                                      }))
                                    }
                                  />
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* =====================================================================
          DOCKED HUD FOOTER (CLEAN "Export" POP-UP TRIGGER)
          ===================================================================== */}
      <footer className="md-hud-footer">
        <div className="md-footer-meta">
          <StatusBadge
            status={
              exportBusy
                ? "running"
                : sceneError || exportError
                ? "failed"
                : hasScene
                ? "ready"
                : "idle"
            }
            label={
              exportBusy
                ? exportProgress?.stage || "Exporting video…"
                : sceneError
                ? "Scene Runtime Error"
                : hasScene
                ? `Ready · ${
                    activeVersion
                      ? `v${activeVersion.versionNumber}${
                          activeVersionStyle
                            ? ` · ${activeVersionStyle.short}`
                            : ""
                        } · `
                      : ""
                  }${dims.width}×${dims.height} @ ${config.fps}fps`
                : "Waiting for Theme / AI Scene"
            }
          />

          {exportBusy && (
            <div className="md-progress-wrap">
              <div className="md-progress-track">
                <div
                  className="md-progress-fill"
                  style={{ width: `${exportPercent}%` }}
                />
              </div>
              <span
                className="tabular-nums"
                style={{ fontSize: 11, color: "var(--md-text-muted)" }}
              >
                {exportPercent}%
              </span>
            </div>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {(outputDir.trim() || lastExportResult) && (
            <button
              type="button"
              className="md-btn md-btn--soft"
              onClick={() => {
                if (lastExportResult) {
                  void handleRevealPath(lastExportResult.output_path)
                } else {
                  void handleOpenFolder(outputDir)
                }
              }}
            >
              Open Output
            </button>
          )}

          {exportBusy ? (
            <button
              type="button"
              className="md-btn md-btn--danger"
              onClick={() => {
                cancelExportRef.current = true
                postToSandbox({ type: "MOTION_WEBCODECS_ABORT" })
              }}
            >
              Stop Export
            </button>
          ) : (
            <button
              type="button"
              className="md-btn md-btn--accent"
              disabled={!hasScene || ffmpegInstalling}
              onClick={openExportModal}
            >
              Export
            </button>
          )}
        </div>
      </footer>

      {/* =====================================================================
          POP-UP MODAL 0: AUTO-SAVED MOTION PROJECTS GALLERY
          ===================================================================== */}
      {projectsModalOpen && (
        <div
          className="md-modal-backdrop"
          onClick={() => {
            setConfirmDeleteProjectId(null)
            setConfirmClearExported(false)
            setEditingProjectId(null)
            setProjectsModalOpen(false)
          }}
        >
          <div
            className="md-modal-dialog ms2-style-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="md-modal-head">
              <div>
                <strong style={{ fontSize: 15 }}>Motion Projects</strong>
                <div className="md-field-hint">
                  Auto-saved locally (max {MAX_AUTO_UNPINNED_PROJECTS} unpinned · ★ Pinned
                  projects never auto-delete)
                </div>
              </div>
              <button
                type="button"
                className="md-btn md-btn--sm md-btn--ghost"
                onClick={() => {
                  setConfirmDeleteProjectId(null)
                  setConfirmClearExported(false)
                  setEditingProjectId(null)
                  setProjectsModalOpen(false)
                }}
              >
                ✕
              </button>
            </div>

            <div className="md-modal-body" style={{ overflowY: "auto" }}>
              <div className="ms2-style-toolbar">
                <div className="md-segmented">
                  {(
                    [
                      { id: "all", label: `All (${savedProjects.length})` },
                      {
                        id: "unexported",
                        label: `Not Exported (${unexportedProjectsCount})`,
                      },
                      {
                        id: "exported",
                        label: `Exported (${savedProjects.length - unexportedProjectsCount})`,
                      },
                      { id: "pinned", label: `Pinned ★ (${pinnedProjectsCount})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      className={`md-seg-btn ${
                        projectsFilter === tab.id ? "is-active" : ""
                      }`}
                      onClick={() => {
                        setProjectsFilter(tab.id)
                        setConfirmDeleteProjectId(null)
                      }}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div className="md-search-wrap" style={{ width: 200 }}>
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <circle cx="11" cy="11" r="8" />
                      <path d="m21 21-4.3-4.3" />
                    </svg>
                    <input
                      type="text"
                      className="md-input"
                      placeholder="Search projects…"
                      value={projectsSearch}
                      onChange={(e) => setProjectsSearch(e.target.value)}
                    />
                  </div>

                  {clearableExportedCount > 0 &&
                    (confirmClearExported ? (
                      <>
                        <button
                          type="button"
                          className="md-btn md-btn--sm md-btn--danger"
                          onClick={async () => {
                            const { list, deletedCount } =
                              await clearExportedUnpinnedMotionProjects(projectId)
                            setSavedProjects(list)
                            setConfirmClearExported(false)
                            showToast(
                              `Cleared ${deletedCount} exported project${
                                deletedCount === 1 ? "" : "s"
                              }.`
                            )
                          }}
                        >
                          Confirm Clear ({clearableExportedCount})?
                        </button>
                        <button
                          type="button"
                          className="md-btn md-btn--sm"
                          onClick={() => setConfirmClearExported(false)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="md-btn md-btn--sm"
                        onClick={() => setConfirmClearExported(true)}
                        title="Hapus semua project yang sudah di-export (project ★ Pinned tetap aman)"
                      >
                        Clear Exported ({clearableExportedCount})
                      </button>
                    ))}
                </div>
              </div>

              {filteredSavedProjects.length === 0 ? (
                <div className="ms2-projects-empty">
                  {savedProjects.length === 0
                    ? "Belum ada project tersimpan. Begitu scene berhasil dimuat, project akan otomatis tersimpan di sini."
                    : "Tidak ada project yang cocok dengan filter atau pencarian ini."}
                </div>
              ) : (
                <div className="ms2-projects-grid">
                  {filteredSavedProjects.map((proj) => {
                    const isCurrent = proj.id === projectId
                    const isExported = isMotionProjectExported(proj)
                    const latestVer =
                      proj.versions.length > 0
                        ? proj.versions[proj.versions.length - 1].versionNumber
                        : 1
                    const isEditing = editingProjectId === proj.id
                    const isConfirmDelete = confirmDeleteProjectId === proj.id

                    return (
                      <article
                        key={proj.id}
                        className={`ms2-project-card ${isCurrent ? "is-selected" : ""}`}
                      >
                        <div className="ms2-preview-thumb">
                          {proj.thumbnailDataUrl ? (
                            <img src={proj.thumbnailDataUrl} alt={proj.title} />
                          ) : (
                            <div className="ms2-proj-thumb-fallback">
                              {proj.dimension.toUpperCase()} Scene
                            </div>
                          )}

                          <div className="ms2-proj-thumb-badges">
                            {isCurrent && (
                              <span className="ms2-proj-pill is-current">ACTIVE</span>
                            )}
                            <span className="ms2-proj-pill">
                              {proj.dimension.toUpperCase()}
                            </span>
                          </div>

                          <button
                            type="button"
                            className={`ms2-proj-pin-btn ${
                              proj.pinned ? "is-pinned" : ""
                            }`}
                            title={
                              proj.pinned
                                ? "Unpin project (izinkan auto-clean)"
                                : "Pin project (aman dari auto-delete & Clear Exported)"
                            }
                            onClick={async () => {
                              const list = await togglePinMotionProject(proj.id)
                              setSavedProjects(list)
                              if (proj.id === projectId) {
                                setProjectPinned((v) => !v)
                              }
                            }}
                          >
                            {proj.pinned ? "★" : "☆"}
                          </button>

                          <span
                            className={`ms2-proj-status ${
                              isExported ? "is-exported" : "is-unexported"
                            }`}
                          >
                            {isExported ? "✓ Exported" : "● Not Exported"}
                          </span>
                        </div>

                        <div className="ms2-project-title-row">
                          {isEditing ? (
                            <input
                              type="text"
                              className="md-input"
                              style={{ height: 26, fontSize: 12 }}
                              autoFocus
                              value={editingProjectTitle}
                              onChange={(e) => setEditingProjectTitle(e.target.value)}
                              onBlur={async () => {
                                const trimmed = editingProjectTitle.trim()
                                setEditingProjectId(null)
                                if (trimmed && trimmed !== proj.title) {
                                  const list = await renameMotionProject(proj.id, trimmed)
                                  setSavedProjects(list)
                                  if (proj.id === projectId) {
                                    setProjectTitle(trimmed)
                                    setProjectIsCustomTitle(true)
                                  }
                                }
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.currentTarget.blur()
                                } else if (e.key === "Escape") {
                                  setEditingProjectId(null)
                                }
                              }}
                            />
                          ) : (
                            <>
                              <span
                                className="ms2-project-title"
                                title={proj.title}
                              >
                                {proj.title}
                              </span>
                              <button
                                type="button"
                                className="ms2-project-icon-btn"
                                title="Rename project"
                                onClick={() => {
                                  setEditingProjectId(proj.id)
                                  setEditingProjectTitle(proj.title)
                                }}
                              >
                                <svg
                                  width="12"
                                  height="12"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                >
                                  <path d="M12 20h9" />
                                  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                                </svg>
                              </button>
                            </>
                          )}
                        </div>

                        <div className="ms2-project-meta tabular-nums">
                          <span>
                            {proj.config.aspect} ·{" "}
                            {proj.config.resolution.toUpperCase()} ·{" "}
                            {proj.config.durationSec}s · {proj.config.fps}fps · v
                            {latestVer}
                          </span>
                          <span>{formatRelativeProjectTime(proj.updatedAt)}</span>
                        </div>

                        {isConfirmDelete ? (
                          <div className="ms2-project-confirm-row">
                            <span>Hapus project?</span>
                            <button
                              type="button"
                              className="md-btn md-btn--sm md-btn--danger"
                              onClick={async () => {
                                if (proj.id === projectId) {
                                  latestUnsavedSnapshotRef.current = null
                                  if (autoSaveTimerRef.current !== null) {
                                    window.clearTimeout(autoSaveTimerRef.current)
                                    autoSaveTimerRef.current = null
                                  }
                                }
                                const list = await deleteMotionProject(proj.id)
                                setSavedProjects(list)
                                setConfirmDeleteProjectId(null)
                                if (proj.id === projectId) {
                                  clearWorkspaceToNew()
                                }
                                showToast(`Deleted project: ${proj.title}`)
                              }}
                            >
                              Hapus
                            </button>
                            <button
                              type="button"
                              className="md-btn md-btn--sm"
                              onClick={() => setConfirmDeleteProjectId(null)}
                            >
                              Batal
                            </button>
                          </div>
                        ) : (
                          <div className="ms2-project-actions">
                            <button
                              type="button"
                              className={`md-btn md-btn--sm ms2-proj-open-btn ${
                                isCurrent ? "md-btn--soft" : "md-btn--accent"
                              }`}
                              disabled={isCurrent}
                              onClick={async () => {
                                if (latestUnsavedSnapshotRef.current) {
                                  const flushed = await upsertMotionProject(
                                    latestUnsavedSnapshotRef.current
                                  )
                                  setSavedProjects(flushed)
                                }
                                loadSavedProjectIntoWorkspace(proj)
                                setProjectsModalOpen(false)
                              }}
                            >
                              {isCurrent ? "Active" : "Open"}
                            </button>
                            <button
                              type="button"
                              className="md-btn md-btn--sm"
                              title="Duplicate project untuk variasi rasio / warna"
                              onClick={async () => {
                                const { duplicated, list } =
                                  await duplicateMotionProject(proj.id)
                                setSavedProjects(list)
                                if (duplicated) {
                                  showToast(`Duplicated: ${duplicated.title}`)
                                }
                              }}
                            >
                              Duplicate
                            </button>
                            <button
                              type="button"
                              className="md-btn md-btn--sm md-btn--ghost ms2-proj-del-btn"
                              title="Delete project"
                              aria-label={`Delete ${proj.title}`}
                              onClick={() => setConfirmDeleteProjectId(proj.id)}
                            >
                              <svg
                                width="13"
                                height="13"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.9"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              >
                                <polyline points="3 6 5 6 21 6" />
                                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                                <path d="M10 11v6M14 11v6" />
                                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                              </svg>
                            </button>
                          </div>
                        )}
                      </article>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          POP-UP MODAL 1: STYLE THUMBNAIL & LIVE PREVIEW PICKER (`[⊞]` BUTTON)
          ===================================================================== */}
      {styleModalOpen && (
        <div
          className="md-modal-backdrop"
          onClick={() => {
            setHoveredStyleCardId(null)
            setStyleModalOpen(false)
          }}
        >
          <div
            className="md-modal-dialog ms2-style-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="md-modal-head">
              <div>
                <strong style={{ fontSize: 15 }}>{uiText.modalTitle}</strong>
                <div className="md-field-hint">{uiText.modalSubtitle}</div>
              </div>
              <div className="ms2-style-modal-head-actions">
                <MarketLangSwitch lang={uiLang} onChange={handleUiLangChange} />
                <button
                  type="button"
                  className="md-btn md-btn--sm md-btn--ghost"
                  onClick={() => {
                    setHoveredStyleCardId(null)
                    setStyleModalOpen(false)
                  }}
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="md-modal-body" style={{ overflowY: "auto" }}>
              <div className="ms2-style-toolbar">
                <div className="md-segmented">
                  {MOTION_STYLE_PURPOSE_TABS.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      className={`md-seg-btn ${
                        styleCategoryFilter === tab.id ? "is-active" : ""
                      }`}
                      onClick={() => setStyleCategoryFilter(tab.id)}
                    >
                      {tab.label[uiLang]}
                    </button>
                  ))}
                </div>

                <div className="md-search-wrap" style={{ width: 250 }}>
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                  <input
                    type="text"
                    className="md-input"
                    placeholder={uiText.searchPlaceholder}
                    value={styleSearch}
                    onChange={(e) => setStyleSearch(e.target.value)}
                  />
                </div>
              </div>

              {filteredModalStyles.length === 0 ? (
                <div className="ms2-projects-empty">{uiText.emptySearch}</div>
              ) : (
                <div className="ms2-style-grid">
                  {filteredModalStyles.map((st) => {
                    const isSelected = st.id === styleId
                    const isRecommended = styleRecommendation.recommendedIds.includes(
                      st.id
                    )
                    const guidance = getMotionStyleGuidance(st.id)
                    return (
                      <button
                        key={st.id}
                        type="button"
                        className={`ms2-style-card ${isSelected ? "is-selected" : ""} ${
                          isRecommended && !isSelected ? "is-recommended" : ""
                        }`}
                        onMouseEnter={() => setHoveredStyleCardId(st.id)}
                        onMouseLeave={() =>
                          setHoveredStyleCardId((curr) => (curr === st.id ? null : curr))
                        }
                        onClick={() => {
                          setStyleId(st.id)
                          setHoveredStyleCardId(null)
                          setStyleModalOpen(false)
                          showToast(`${uiText.toastSelectedPrefix} ${st.name}`)
                        }}
                      >
                        <StylePreviewThumbnail
                          spec={st.previewSpec}
                          label={st.name}
                          isHovered={hoveredStyleCardId === st.id}
                        />
                        <div className="ms2-style-card-head">
                          <span className="ms2-style-card-title">{st.name}</span>
                          <span className="ms2-style-card-badges">
                            {isRecommended && (
                              <span className="ms2-style-rec-badge">
                                {uiText.recommendedBadge}
                              </span>
                            )}
                            {isSelected && (
                              <span className="md-status-badge md-status-badge--green">
                                {uiText.selectedBadge}
                              </span>
                            )}
                          </span>
                        </div>
                        <p className="ms2-style-card-desc">{guidance.summary[uiLang]}</p>
                        <p className="ms2-style-bestfor">
                          <strong>{uiText.bestForPrefix}</strong>{" "}
                          {guidance.bestFor[uiLang]}
                        </p>
                        <div className="ms2-tag-row">
                          <span className="ms2-tag">
                            {guidance.practicalBadge[uiLang]}
                          </span>
                          {st.tags.map((tg) => (
                            <span className="ms2-tag" key={tg}>
                              {tg}
                            </span>
                          ))}
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          POP-UP MODAL 2: RAW SCENE CODE DRAWER (`</> Code`)
          ===================================================================== */}
      {codeModalOpen && (
        <div className="md-modal-backdrop" onClick={() => setCodeModalOpen(false)}>
          <div
            className="md-modal-dialog"
            style={{ width: "min(780px, calc(100vw - 48px))" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="md-modal-head">
              <div>
                <strong style={{ fontSize: 14 }}>Motion Scene Code (`renderAt`)</strong>
                <div className="md-field-hint">
                  Active engine: {dimension.toUpperCase()} · Edits save as a new non-destructive version
                </div>
              </div>
              <button
                type="button"
                className="md-btn md-btn--sm md-btn--ghost"
                onClick={() => setCodeModalOpen(false)}
              >
                ✕
              </button>
            </div>
            <div
              className="md-modal-body"
              style={{ display: "flex", flexDirection: "column", gap: 10 }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button
                  type="button"
                  className="md-btn md-btn--accent"
                  onClick={() => {
                    if (!codeDraft.trim()) return
                    commitNewSceneVersion(codeDraft, "Manual Code Edit")
                    setCodeModalOpen(false)
                    showToast("Kode scene dikompilasi sebagai versi baru!")
                  }}
                >
                  ▶ Apply &amp; Save New Version
                </button>
                <button
                  type="button"
                  className="md-btn"
                  onClick={async () => {
                    const ok = await tryApplyClipboardScene(false)
                    if (ok) setCodeModalOpen(false)
                  }}
                >
                  Paste Code from Clipboard
                </button>
              </div>
              <textarea
                className="ms2-code-editor mono"
                spellCheck={false}
                placeholder="export function renderAt(t, api) { ... }"
                value={codeDraft}
                onChange={(e) => setCodeDraft(e.target.value)}
              />
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          POP-UP MODAL 3: FILMORA-STYLE OUTPUT & EXPORT SETTINGS DIALOG
          ===================================================================== */}
      {exportModalOpen && (
        <div
          className="md-modal-backdrop"
          onClick={() => {
            if (!exportBusy) setExportModalOpen(false)
          }}
        >
          <div
            className="md-modal-dialog ms2-export-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Export Settings"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Top Dialog Title Bar */}
            <div className="ms2-export-head">
              <strong>Export</strong>
              <button
                type="button"
                className="ms2-export-close"
                aria-label="Close export dialog"
                onClick={() => setExportModalOpen(false)}
              >
                ✕
              </button>
            </div>

            {/* Inner 2-Column Split Card (Left Format Rail | Right Output Settings) */}
            <div className="ms2-export-panel">
              <div
                className="ms2-export-formats"
                role="tablist"
                aria-label="Video export format"
              >
                {(
                  [
                    { id: "mp4", name: "MP4", sub: "H.264 High Profile" },
                    { id: "mov", name: "MOV", sub: "ProRes 422 HQ" },
                    { id: "mov_alpha", name: "MOV Alpha", sub: "ProRes 4444 RGBA" },
                    { id: "gif", name: "GIF", sub: "256-Color Loop" },
                  ] as Array<{ id: MotionExportFormat; name: string; sub: string }>
                ).map((fmt) => {
                  const active = exportFormat === fmt.id
                  return (
                    <button
                      key={fmt.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      disabled={exportBusy}
                      className={`ms2-export-fmt-btn ${active ? "is-active" : ""}`}
                      onClick={() => {
                        setExportFormat(fmt.id)
                        if (fmt.id === "mov_alpha") {
                          setConfig((c) => ({ ...c, transparentBg: true }))
                          setBackdropMode("checkerboard")
                        } else if (fmt.id === "mp4" || fmt.id === "mov") {
                          setConfig((c) => ({ ...c, transparentBg: false }))
                        }
                      }}
                    >
                      <span className="ms2-export-fmt-name">{fmt.name}</span>
                      <span className="ms2-export-fmt-sub">{fmt.sub}</span>
                    </button>
                  )
                })}
              </div>

              <div className="ms2-export-settings">
                <div className="ms2-export-section-title">Output Settings</div>

                {/* Row: Name */}
                <div className="ms2-export-row">
                  <label className="ms2-export-label" htmlFor="ms2-export-name">
                    Name
                  </label>
                  <div className="ms2-export-name-wrap">
                    <input
                      id="ms2-export-name"
                      type="text"
                      className="md-input ms2-export-name-input"
                      disabled={exportBusy}
                      value={exportFileName}
                      placeholder="motion-scene-v1"
                      onChange={(e) => setExportFileName(e.target.value)}
                    />
                    <span className="ms2-export-ext-tag">
                      .{exportFormatExt(exportFormat)}
                    </span>
                  </div>
                </div>

                {/* Row: Save to */}
                <div className="ms2-export-row">
                  <label className="ms2-export-label" htmlFor="ms2-export-dir">
                    Save to
                  </label>
                  <div className="ms2-export-path-wrap">
                    <input
                      id="ms2-export-dir"
                      type="text"
                      className="md-input"
                      disabled={exportBusy}
                      placeholder="Ask on Export (Save As dialog)…"
                      value={outputDir}
                      onChange={(e) => setOutputDir(e.target.value)}
                    />
                    <button
                      type="button"
                      className="ms2-export-folder-btn"
                      disabled={exportBusy}
                      title="Browse output folder"
                      onClick={() => void handlePickOutputFolder()}
                    >
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                      </svg>
                    </button>
                    {outputDir.trim() && (
                      <button
                        type="button"
                        className="ms2-export-folder-btn"
                        title="Open output folder in Explorer"
                        onClick={() => void handleOpenFolder(outputDir)}
                      >
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M15 3h6v6" />
                          <path d="M10 14 21 3" />
                          <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                        </svg>
                      </button>
                    )}
                  </div>
                </div>

                <div className="ms2-export-divider" />

                {/* Row: Quality */}
                <div className="ms2-export-row">
                  <span className="ms2-export-label">Quality</span>
                  {config.resolution === "4k" ? (
                    <div className="ms2-export-radios">
                      <span className="ms2-export-radio is-checked">
                        <span className="ms2-export-radio-dot" />
                        <span>Native 4K UHD</span>
                      </span>
                    </div>
                  ) : (
                    <div className="ms2-export-radios" role="radiogroup" aria-label="Render quality">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={!supersample}
                        disabled={exportBusy}
                        className={`ms2-export-radio ${!supersample ? "is-checked" : ""}`}
                        onClick={() => setSupersample(false)}
                      >
                        <span className="ms2-export-radio-dot" />
                        <span>Standard (1×)</span>
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={supersample}
                        disabled={exportBusy}
                        className={`ms2-export-radio ${supersample ? "is-checked" : ""}`}
                        onClick={() => setSupersample(true)}
                      >
                        <span className="ms2-export-radio-dot" />
                        <span>Higher (2× SSAA)</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Row: Resolution */}
                <div className="ms2-export-row">
                  <label className="ms2-export-label" htmlFor="ms2-export-res">
                    Resolution
                  </label>
                  <select
                    id="ms2-export-res"
                    className="md-select"
                    disabled={exportBusy}
                    value={config.resolution}
                    onChange={(e) =>
                      setConfig((c) => ({
                        ...c,
                        resolution: e.target.value as MotionResolutionId,
                      }))
                    }
                  >
                    {(["720p", "1080p", "4k"] as MotionResolutionId[]).map((resId) => {
                      const d = resolveCanvasDimensions(config.aspect, resId)
                      const tag =
                        resId === "4k" ? "4K UHD" : resId === "1080p" ? "Full HD" : "HD"
                      return (
                        <option key={resId} value={resId}>
                          {d.width}×{d.height} ({tag})
                        </option>
                      )
                    })}
                  </select>
                </div>

                {/* Row: Frame Rate */}
                <div className="ms2-export-row">
                  <label className="ms2-export-label" htmlFor="ms2-export-fps">
                    Frame Rate
                  </label>
                  <select
                    id="ms2-export-fps"
                    className="md-select"
                    disabled={exportBusy}
                    value={config.fps}
                    onChange={(e) =>
                      setConfig((c) => ({
                        ...c,
                        fps: Number(e.target.value) as 24 | 30 | 60,
                      }))
                    }
                  >
                    <option value={24}>24 fps</option>
                    <option value={30}>30 fps</option>
                    <option value={60}>60 fps</option>
                  </select>
                </div>

                <div className="ms2-export-divider" />

                {/* Row: Alpha Transparency Toggle */}
                <div className="ms2-export-row">
                  <span className="ms2-export-label">Alpha Channel</span>
                  <div className="ms2-export-switch-line">
                    <button
                      type="button"
                      className={`md-switch ${config.transparentBg ? "is-on" : ""}`}
                      disabled={exportBusy || exportFormat === "mov_alpha"}
                      onClick={() => {
                        const nextAlpha = !config.transparentBg
                        if (nextAlpha) {
                          setBackdropMode("checkerboard")
                          if (exportFormat === "mp4" || exportFormat === "mov") {
                            setExportFormat("mov_alpha")
                          }
                        } else if (backdropMode === "checkerboard") {
                          setBackdropMode("dark")
                        }
                        setConfig((c) => ({ ...c, transparentBg: nextAlpha }))
                      }}
                    />
                    <span className="ms2-export-switch-caption">
                      {exportFormat === "mov_alpha"
                        ? "Transparent RGBA active (ProRes 4444)"
                        : config.transparentBg
                        ? "Transparent background active"
                        : "Opaque scene background"}
                    </span>
                  </div>
                </div>

                {/* FFmpeg Readiness / 1-Click Installer when missing */}
                {!ffmpegInfo?.installed && (
                  <div className="ms2-export-notice is-warn">
                    <div className="ms2-export-notice-text">
                      <strong>FFmpeg Engine Required</strong>
                      <span>
                        {ffmpegInstallProgress
                          ? `${ffmpegInstallProgress.detail} (${ffmpegInstallProgress.percent}%)`
                          : "Install the local FFmpeg mastering engine once to enable video export."}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="md-btn md-btn--accent"
                      disabled={ffmpegInstalling}
                      onClick={() => void handleInstallFfmpeg()}
                    >
                      {ffmpegInstalling ? "Installing…" : "Install FFmpeg"}
                    </button>
                  </div>
                )}

                {/* Live Encoding Progress Inside Modal */}
                {exportBusy && (
                  <div className="ms2-export-progress-box">
                    <div className="ms2-export-progress-head tabular-nums">
                      <span>{exportProgress?.stage || "Encoding video…"}</span>
                      <strong>{exportPercent}%</strong>
                    </div>
                    <div className="md-progress-track">
                      <div
                        className="md-progress-fill"
                        style={{ width: `${exportPercent}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* Error Notice */}
                {exportError && (
                  <div className="md-inline-warn" style={{ color: "var(--md-red)" }}>
                    <span>✕</span>
                    <span>{exportError}</span>
                  </div>
                )}

                {/* Saved Output Result Inside Modal */}
                {lastExportResult && !exportBusy && (
                  <div className="ms2-export-notice is-done">
                    <div className="ms2-export-notice-text">
                      <strong>
                        ✓ Exported ({(lastExportResult.bytes / (1024 * 1024)).toFixed(2)} MB ·{" "}
                        {(lastExportResult.elapsed_ms / 1000).toFixed(1)}s)
                      </strong>
                      <span>{lastExportResult.output_path}</span>
                    </div>
                    <button
                      type="button"
                      className="md-btn md-btn--sm"
                      onClick={() => void handleRevealPath(lastExportResult.output_path)}
                    >
                      Show in Explorer
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Summary & Action Bar (Filmora-inspired footer) */}
            <div className="ms2-export-foot">
              <div className="ms2-export-foot-left">
                <span className="ms2-export-gpu-check" aria-hidden="true">
                  ✓
                </span>
                <span>
                  {exportFormat === "mp4"
                    ? "GPU accelerated video encoding (WebCodecs H.264)"
                    : exportFormat === "gif"
                    ? "2-Pass adaptive palette GIF encoding"
                    : "Apple ProRes studio mastering pipeline"}
                </span>
              </div>

              <div className="ms2-export-foot-right tabular-nums">
                <span className="ms2-export-stat">
                  Duration: <strong>{formatDurationHMS(config.durationSec)}</strong>
                </span>
                <span className="ms2-export-stat">
                  Size:{" "}
                  <strong>
                    ~
                    {estimateExportSizeMb(
                      exportFormat,
                      dims.width,
                      dims.height,
                      config.fps,
                      config.durationSec
                    )}{" "}
                    MB
                  </strong>{" "}
                  (Estimated)
                </span>

                {exportBusy ? (
                  <button
                    type="button"
                    className="md-btn md-btn--danger ms2-export-submit-btn"
                    onClick={() => {
                      cancelExportRef.current = true
                      postToSandbox({ type: "MOTION_WEBCODECS_ABORT" })
                    }}
                  >
                    Stop Export
                  </button>
                ) : (
                  <button
                    type="button"
                    className="md-btn md-btn--accent ms2-export-submit-btn"
                    disabled={!hasScene || ffmpegInstalling}
                    onClick={() => void handleRenderVideo(exportFileName)}
                  >
                    Export
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
