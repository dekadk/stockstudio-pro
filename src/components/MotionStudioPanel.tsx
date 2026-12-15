// =============================================================================
// StockStudio Pro — Motion Studio v2 (Split Studio HUD + Full `motlab` Engine)
//
// Adopts the unified Split Studio HUD layout (`.md-shell` / `.md-workspace-layout`
// / `.md-hud-sidebar` / `.md-hud-footer`) shared with Upscaler, Remove BG, and
// Metadata, while maximizing `motlab` Code-to-Video capabilities:
// - Direct Theme/Keyword input + Auto/Manual Style Dropdown + `[⊞]` Style Preview Pop-up
// - Zero-API-Key Free Web AI Bridge (ChatGPT / Claude / Gemini Web) + optional API Key
// - Non-destructive Version History (`v1`, `v2`, `v3`... + Synchronized Split Compare)
// - Visual Frame Annotator (`● Pin`, `▢ Box Region`, `✎ Directional Pencil Stroke`)
// - Automated `motlab check` Frame-by-Frame Motion & Loop QA
// - Multi-Asset Reference Images/Logos + Deterministic 2x SSAA Video Export
// =============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import {
  captureRealPresetPoster,
  startDirectHoverPreview,
} from "../motion/hover-preview-engine"
import {
  getMotionSession,
  MotionAiMode,
  patchMotionSession,
} from "../motion/session-store"
import {
  buildMotionSkillPrompt,
  extractMotionCodeFromAiResponse,
  inferDimensionFromSceneCode,
  looksLikeNonJsAnswer,
} from "../motion/skill-prompt"
import { getMotionStyleById, MOTION_STYLES } from "../motion/styles-catalog"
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
  MotionParamControl,
  MotionParamValues,
  MotionPreviewableSpec,
  MotionProjectConfig,
  MotionRefAsset,
  MotionResolutionId,
  ParentToSandboxMessage,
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

interface MotionAiProviderStatus {
  id: string
  name: string
  key_count: number
  default_model: string
}

interface MotionAiBootstrap {
  active_provider: string
  active_model: string
  custom_base_url: string
  providers: MotionAiProviderStatus[]
}

interface MotionAiGenerateResp {
  code: string
  raw_response: string
  provider_used: string
  model_used: string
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

function exportFormatLabel(fmt: MotionExportFormat): string {
  switch (fmt) {
    case "mp4":
      return ".MP4 (H.264)"
    case "mov":
      return ".MOV (ProRes 422)"
    case "mov_alpha":
      return ".MOV Alpha (4444)"
    case "gif":
      return ".GIF Loop"
  }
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
  webAiAccounts = [],
  onOpenWebAiAccount,
  onAddWebAiAccount,
}: {
  webAiAccounts?: MotionWebAccountItem[]
  onOpenWebAiAccount?: (accountId: string) => void
  onAddWebAiAccount?: () => void
}) {
  const initial = useMemo(() => getMotionSession(), [])

  // Core Creative Brief, Style & Versioning State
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
  const [codeDraft, setCodeDraft] = useState<string>(initial.codeDraft)
  const [activeCode, setActiveCode] = useState<string>(initial.activeCode)
  const [paramSchema, setParamSchema] = useState<MotionParamControl[]>([])
  const [paramValues, setParamValues] = useState<MotionParamValues>(initial.paramValues)
  const [refAssets, setRefAssets] = useState<MotionRefAsset[]>(initial.refAssets)
  const [backdropMode, setBackdropMode] = useState<MotionBackdropMode>(
    initial.backdropMode
  )

  // `motlab` Frame Annotator (`pin` | `box` | `pencil`)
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

  // AI Co-Pilot State (Free Web AI Default + Optional API Key)
  const [aiMode, setAiMode] = useState<MotionAiMode>(initial.aiMode)
  const [aiProviders, setAiProviders] = useState<MotionAiProviderStatus[]>([])
  const [selectedProvider, setSelectedProvider] = useState<string>(
    initial.selectedProvider
  )
  const [selectedModel, setSelectedModel] = useState<string>(initial.selectedModel)
  const [inlineApiKey, setInlineApiKey] = useState<string>("")
  const [savingApiKey, setSavingApiKey] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)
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
    output: true,
  })
  const [styleModalOpen, setStyleModalOpen] = useState(false)
  const [styleSearch, setStyleSearch] = useState("")
  const [styleCategoryFilter, setStyleCategoryFilter] = useState<string>("All")
  const [hoveredStyleCardId, setHoveredStyleCardId] = useState<string | null>(null)
  const [codeModalOpen, setCodeModalOpen] = useState(false)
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
  const reqSeqRef = useRef(0)
  const pendingCaptureMapRef = useRef<
    Map<string, { resolve: (dataUrl: string) => void; reject: (err: Error) => void }>
  >(new Map())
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

  // Persist workspace state across navigation to Free Web AI accounts
  useEffect(() => {
    patchMotionSession({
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
      refAssets,
      outputDir,
      exportFormat,
      supersample,
      backdropMode,
      aiMode,
      selectedProvider,
      selectedModel,
      selectedWebAccountId,
      annotatorTool,
      revisionNotes,
    })
  }, [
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
    refAssets,
    outputDir,
    exportFormat,
    supersample,
    backdropMode,
    aiMode,
    selectedProvider,
    selectedModel,
    selectedWebAccountId,
    annotatorTool,
    revisionNotes,
  ])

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

  // Register a brand-new `motlab` version (`v1`, `v2`, `v3`...) non-destructively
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
      setRevisionNotes([])
      setAnnotatorTool("none")
      setSceneError(null)
      setAiError(null)
      setCheckReport(null)
      setCurrentTime(0)
      setCurrentFrame(0)
      setIsPlaying(true)

      setVersions((prev) => {
        const nextNum = prev.length > 0 ? prev[prev.length - 1].versionNumber + 1 : 1
        const newVer: MotionCutVersion = {
          id: `cut_v${nextNum}_${Date.now()}`,
          versionNumber: nextNum,
          createdAt: Date.now(),
          briefSummary: (summaryHint || themePrompt || selectedStyle.name).slice(0, 64),
          styleId,
          dimension: detectedDim,
          code: newCode,
          paramValues: {},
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
    setCheckReport(ver.checkReport)
    setSceneError(null)
    setCurrentTime(0)
    setCurrentFrame(0)
    setIsPlaying(true)
  }

  // Load saved AI provider keyring status
  const refreshAiProviders = useCallback(async () => {
    try {
      const boot = await invoke<MotionAiBootstrap>("motion_ai_get_providers_status")
      setAiProviders(boot.providers)
      if (!getMotionSession().selectedProvider && boot.active_provider) {
        setSelectedProvider(boot.active_provider)
      }
    } catch {
      // Browser preview fallback
    }
  }, [])

  useEffect(() => {
    void refreshAiProviders()
  }, [refreshAiProviders])

  // Auto-apply AI code from clipboard when returning from Web AI account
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
            "Gagal membaca clipboard otomatis — buka '</> Code' lalu tempel manual."
          )
        }
        return false
      }
      const extracted = extractMotionCodeFromAiResponse(raw)
      if (!extracted) {
        if (looksLikeNonJsAnswer(raw)) {
          showToast(
            "Clipboard berisi kode C++/Python. Gunakan tombol 'Kirim ke AI Gratis' agar AI menulis format motlab JS."
          )
        } else if (!silentIfNoCode) {
          showToast(
            "Belum ditemukan fungsi `renderAt(t, api)` di clipboard. Klik 'Copy code' di jawaban AI terlebih dahulu."
          )
        }
        return false
      }
      commitNewSceneVersion(extracted)
      showToast("⚡ Kode AI diterapkan sebagai versi baru & dicek otomatis oleh motlab check!")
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
      transparentBg: config.transparentBg,
      durationSec: config.durationSec,
      fps: config.fps,
      seamlessLoop: config.seamlessLoop,
    })
    if (activeVersionId) {
      setVersions((prev) =>
        prev.map((v) => (v.id === activeVersionId ? { ...v, paramValues } : v))
      )
    }
  }, [
    sandboxReady,
    activeCode,
    activeVersionId,
    paramValues,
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
          }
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
            showToast(`PNG frame tersimpan (${dims.width}×${dims.height})`)
          } else {
            showToast(msg.error || "Gagal mengambil snapshot frame.")
          }
          break
        }
      }
    }

    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [activeVersionId, dims.height, dims.width, showToast, themePrompt])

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

  const handleResetProject = () => {
    setIsPlaying(false)
    setVersions([])
    setActiveVersionId(null)
    setCompareVersionId(null)
    setActiveCode("")
    setCodeDraft("")
    setParamSchema([])
    setParamValues({})
    setRevisionNotes([])
    setAnnotatorTool("none")
    setCheckReport(null)
    setCheckDrawerOpen(false)
    setSceneError(null)
    setAiError(null)
    setLastExportResult(null)
    setSandboxReady(false)
    setCompareSandboxReady(false)
    showToast("Workspace di-reset untuk proyek baru.")
  }

  // ---------------------------------------------------------------------------
  // `motlab` Frame Annotator Pointer Handlers (`pin` | `box` | `pencil`)
  // ---------------------------------------------------------------------------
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
    if (annotatorTool === "none") return
    const pt = getNormalizedPoint(ev)
    if (!pt) return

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
    if (!draftDraw) return
    const pt = getNormalizedPoint(ev)
    if (!pt) return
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
  // AI Generation (Free Web Account Bridge + Optional Direct API Key)
  // ---------------------------------------------------------------------------
  const activeProviderMeta = useMemo(
    () =>
      aiProviders.find(
        (p) =>
          p.name.toLowerCase() === selectedProvider.toLowerCase() ||
          p.id === selectedProvider.toLowerCase()
      ) ?? null,
    [aiProviders, selectedProvider]
  )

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
      existingCode: activeCode.trim() ? activeCode : null,
      revisionNotes,
      runtimeError: sceneError,
      checkReport,
    })
  }

  const handleLaunchWebAccountBridge = async (overrideBrief?: string) => {
    setAiError(null)
    const compiled = compileSkillPrompt(overrideBrief)

    // Capture annotated frame snapshot if user drew revision notes on an active scene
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
          setAiError("Gagal menyalin ke clipboard.")
          return
        }
      }
    } else {
      try {
        await navigator.clipboard.writeText(compiled)
      } catch {
        setAiError("Gagal menyalin prompt motlab ke clipboard.")
        return
      }
    }

    if (!selectedWebAccountId || !onOpenWebAiAccount) {
      showToast(
        bridgeImg
          ? "Gambar Referensi tersalin ke clipboard! Tempel di AI Web, atau tambah Akun AI di menu Accounts."
          : "Prompt motlab tersalin ke clipboard! Tempel (Ctrl+V) di ChatGPT/Claude/Gemini Anda."
      )
      return
    }

    patchMotionSession({ pendingClipboardAutoApply: true })
    showToast(
      bridgeImg
        ? "① Gambar siap di-Ctrl+V ke chat AI → lalu klik '② Copy Prompt' di bar atas!"
        : "Prompt motlab tersalin! Tekan Ctrl+V di AI, klik 'Copy code', lalu kembali ke Motion Studio."
    )
    onOpenWebAiAccount(selectedWebAccountId)
  }

  const handleSaveInlineApiKey = async () => {
    if (!inlineApiKey.trim()) return
    setSavingApiKey(true)
    try {
      await invoke("metadata_save_provider_keys", {
        provider: selectedProvider,
        keysText: inlineApiKey.trim(),
      })
      setInlineApiKey("")
      await refreshAiProviders()
      showToast(`API Key ${selectedProvider} tersimpan di Windows Keyring.`)
    } catch (err) {
      setAiError(typeof err === "string" ? err : "Gagal menyimpan API Key.")
    } finally {
      setSavingApiKey(false)
    }
  }

  const handleGenerateViaApiKey = async (overrideBrief?: string) => {
    if (aiBusy) return
    setAiBusy(true)
    setAiError(null)
    try {
      const compiledSkillPrompt = compileSkillPrompt(overrideBrief)
      const res = await invoke<MotionAiGenerateResp>("motion_ai_generate_scene", {
        req: {
          provider: selectedProvider,
          model: selectedModel,
          inline_api_key: inlineApiKey.trim() || null,
          compiled_skill_prompt: compiledSkillPrompt,
          reference_image_data_url: refAssets[0]?.dataUrl ?? null,
        },
      })
      commitNewSceneVersion(res.code, overrideBrief || themePrompt)
      showToast(`✨ Scene dibuat via ${res.provider_used} (${res.model_used})!`)
    } catch (err) {
      setAiError(typeof err === "string" ? err : "AI generation failed.")
    } finally {
      setAiBusy(false)
    }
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

  const handleOpenFolder = async (folder: string) => {
    if (!folder.trim()) return
    try {
      await invoke("open_converter_folder", { path: folder.trim() })
    } catch {
      showToast("Gagal membuka folder output.")
    }
  }

  const requestSandboxFrame = (frameIdx: number, timeSec: number, useSsaa: boolean) =>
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
        supersample: useSsaa,
        mimeType: "image/png",
      })
    })

  const handleRenderVideo = async () => {
    if (exportBusy || !activeCode.trim()) return
    if (!ffmpegInfo?.installed) {
      setOpenSections((s) => ({ ...s, output: true }))
      showToast("Instal FFmpeg terlebih dahulu di bagian Output & Export Setting.")
      return
    }

    setExportError(null)
    setLastExportResult(null)

    const verLabel = activeVersion ? `v${activeVersion.versionNumber}` : "v1"
    const defaultStem = `${slugifyStem(themePrompt)}-${verLabel}-${dims.width}x${dims.height}-${config.fps}fps`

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
    setExportProgress({ frame: 0, total: totalFrames, stage: "Starting FFmpeg…" })

    let sessionId: string | null = null
    try {
      const effectiveAlpha = config.transparentBg || exportFormat === "mov_alpha"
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

      const useSsaa = supersample && Math.max(dims.width, dims.height) <= 2160
      for (let f = 0; f < totalFrames; f++) {
        if (cancelExportRef.current) {
          await invoke("motion_export_cancel", { sessionId })
          sessionId = null
          showToast("Export video dibatalkan.")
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
        const pngDataUrl = await requestSandboxFrame(f, tSec, useSsaa)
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
      showToast(`✓ Export selesai (${(res.bytes / (1024 * 1024)).toFixed(2)} MB)!`)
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

  // Filtered styles for the `[⊞]` Style Preview Pop-up Modal
  const filteredModalStyles = useMemo(() => {
    const q = styleSearch.trim().toLowerCase()
    return MOTION_STYLES.filter((s) => {
      if (styleCategoryFilter !== "All" && s.category !== styleCategoryFilter) {
        return false
      }
      if (!q) return true
      return (
        s.name.toLowerCase().includes(q) ||
        s.summary.toLowerCase().includes(q) ||
        s.tags.some((t) => t.toLowerCase().includes(q))
      )
    })
  }, [styleCategoryFilter, styleSearch])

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
    <div className="md-shell">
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
                onClick={handleResetProject}
                disabled={exportBusy}
                title="Mulai scene baru yang bersih"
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
                className="md-btn md-btn--sm"
                onClick={() => refAssetInputRef.current?.click()}
                disabled={exportBusy}
                title="Tambahkan gambar referensi / logo PNG (motlab reference assets)"
              >
                <svg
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
                  Ref Asset{refAssets.length > 0 ? ` (${refAssets.length})` : ""}
                </span>
              </button>

              {versions.length > 0 && (
                <>
                  <span className="md-toolbar-sep" />
                  <div className="md-segmented" role="tablist" aria-label="Cut versions">
                    {versions.map((ver) => (
                      <button
                        key={ver.id}
                        type="button"
                        role="tab"
                        aria-selected={ver.id === activeVersionId}
                        className={`md-seg-btn ${
                          ver.id === activeVersionId ? "is-active" : ""
                        }`}
                        onClick={() => switchToVersion(ver)}
                        title={`v${ver.versionNumber}: ${ver.briefSummary} (${ver.dimension.toUpperCase()})`}
                      >
                        v{ver.versionNumber}
                      </button>
                    ))}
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
                      title="Bandingkan versi saat ini berdampingan dengan versi sebelumnya (motlab side-by-side)"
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
                  title="Jalankan / lihat diagnosa otomatis motlab check"
                >
                  <span>
                    {checking
                      ? "Checking…"
                      : checkReport
                      ? checkWarningsCount === 0
                        ? "✓ motlab check"
                        : `⚠ Check (${checkWarningsCount})`
                      : "✓ motlab check"}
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
                    Tulis Tema / Keyword di kanan, lalu buat animasi dengan AI Gratis
                  </div>
                  <div className="md-empty-sub">
                    Mesin <strong>motlab</strong> merender kode animasi menjadi video tajam{" "}
                    <strong>.MP4, .MOV ProRes 4444 Alpha, &amp; .GIF</strong> hingga{" "}
                    <strong>4K 60fps</strong> lengkap dengan coretan revisi langsung di atas
                    frame.
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap", justifyContent: "center" }}>
                    <button
                      type="button"
                      className="md-btn md-btn--accent"
                      onClick={() => void handleLaunchWebAccountBridge()}
                    >
                      🚀 Kirim Tema ke AI Gratis
                    </button>
                    <button
                      type="button"
                      className="md-btn"
                      onClick={() => void tryApplyClipboardScene(false)}
                    >
                      ⚡ Terapkan Kode AI dari Clipboard
                    </button>
                    <button
                      type="button"
                      className="md-btn md-btn--ghost"
                      onClick={() =>
                        commitNewSceneVersion(
                          selectedStyle.previewSpec.starterCode,
                          `Contoh: ${selectedStyle.name}`
                        )
                      }
                    >
                      ▶ Muat Contoh Preview
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <>
                <div
                  className={`ms2-viewport-area ${
                    effectiveBackdrop === "checkerboard"
                      ? "is-checker"
                      : effectiveBackdrop === "light"
                      ? "is-light"
                      : ""
                  }`}
                >
                  {/* Floating `motlab` Frame Annotator Bar */}
                  <div
                    className="ms2-annotator-bar"
                    role="toolbar"
                    aria-label="motlab frame annotation tools"
                  >
                    {(
                      [
                        { id: "none", label: "Cursor" },
                        { id: "pin", label: "● Pin" },
                        { id: "box", label: "▢ Box" },
                        { id: "pencil", label: "✎ Pensil" },
                      ] as const
                    ).map((tool) => (
                      <button
                        key={tool.id}
                        type="button"
                        className={`ms2-tool-btn ${
                          annotatorTool === tool.id ? "is-active" : ""
                        }`}
                        onClick={() => setAnnotatorTool(tool.id)}
                      >
                        {tool.label}
                      </button>
                    ))}
                    {revisionNotes.length > 0 && (
                      <button
                        type="button"
                        className="ms2-tool-btn"
                        onClick={() => setRevisionNotes([])}
                        title="Hapus semua coretan/catatan revisi"
                      >
                        ✕ ({revisionNotes.length})
                      </button>
                    )}
                  </div>

                  {/* Single or Side-by-Side Synchronized Version Compare */}
                  <div
                    className={`ms2-compare-grid ${
                      compareVersion ? "" : "is-single"
                    }`}
                  >
                    {compareVersion && (
                      <div className="ms2-frame-pane">
                        <iframe
                          ref={compareIframeRef}
                          className="ms2-sandbox-iframe"
                          sandbox="allow-scripts allow-same-origin"
                          src="/motion-sandbox.html"
                          title="Motion Studio Comparison Sandbox"
                          onLoad={() => postToCompareSandbox({ type: "MOTION_PING" })}
                        />
                        <span className="ms2-pane-tag">
                          v{compareVersion.versionNumber} ( pembanding )
                        </span>
                      </div>
                    )}

                    <div className="ms2-frame-pane">
                      <iframe
                        ref={iframeRef}
                        className="ms2-sandbox-iframe"
                        sandbox="allow-scripts allow-same-origin"
                        src="/motion-sandbox.html"
                        title="Motion Studio Primary Sandbox"
                        onLoad={() => postToSandbox({ type: "MOTION_PING" })}
                      />

                      {/* Interactive SVG Overlay for Pin, Box & Directional Pencil */}
                      <div
                        className={`ms2-annotator-overlay ${
                          annotatorTool !== "none" ? "is-drawing" : ""
                        }`}
                        onPointerDown={handleAnnotatorPointerDown}
                        onPointerMove={handleAnnotatorPointerMove}
                        onPointerUp={handleAnnotatorPointerUp}
                      >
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
                        {activeVersion ? `v${activeVersion.versionNumber} · ` : ""}
                        {dimension.toUpperCase()} · {dims.width}×{dims.height} ·{" "}
                        {config.fps}fps
                        {config.transparentBg ? " · ALPHA" : ""}
                      </span>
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
                        onClick={() => {
                          const fixMsg = "Fix the runtime error in the current scene."
                          if (aiMode === "api_key") {
                            void handleGenerateViaApiKey(fixMsg)
                          } else {
                            void handleLaunchWebAccountBridge(fixMsg)
                          }
                        }}
                      >
                        🔧 Perbaiki Error via AI →
                      </button>
                    </div>
                  )}
                </div>

                {/* Collapsible `motlab check` QA Diagnostic Drawer */}
                {checkDrawerOpen && checkReport && (
                  <div className="ms2-check-drawer">
                    <div className="ms2-check-head">
                      <span>
                        motlab check ({checkReport.sampledFrames} sampled frames ·{" "}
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
                            onClick={() => {
                              const fixMsg =
                                "Improve motion smoothness, easing, and resolve all motlab check warnings."
                              if (aiMode === "api_key") {
                                void handleGenerateViaApiKey(fixMsg)
                              } else {
                                void handleLaunchWebAccountBridge(fixMsg)
                              }
                            }}
                          >
                            ✨ Perbaiki Temuan via AI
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

                {/* Frame-by-Frame Timeline Scrubber & Transport */}
                <div className="ms2-timeline-bar">
                  <div className="ms2-scrubber-wrap">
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
                    {revisionNotes.map((n, idx) => (
                      <button
                        key={n.id}
                        type="button"
                        className="ms2-timeline-pin-tick"
                        style={{
                          left: `${Math.min(
                            100,
                            Math.max(0, (n.timeSec / Math.max(0.1, config.durationSec)) * 100)
                          )}%`,
                        }}
                        title={`#${idx + 1} @ ${n.timeSec.toFixed(2)}s`}
                        onClick={() => seekTo(n.timeSec, false)}
                      >
                        {idx + 1}
                      </button>
                    ))}
                  </div>

                  <div className="ms2-transport-row">
                    <div className="ms2-transport-left">
                      <button
                        type="button"
                        className="md-btn md-btn--sm"
                        title="Ke frame 0 (0.00s)"
                        onClick={() => seekTo(0, false)}
                      >
                        ⏮
                      </button>
                      <button
                        type="button"
                        className="md-btn md-btn--sm"
                        title="Mundur 1 frame"
                        onClick={() => stepFrames(-1)}
                      >
                        -1f
                      </button>
                      <button
                        type="button"
                        className="md-btn md-btn--sm md-btn--accent"
                        onClick={togglePlay}
                      >
                        {isPlaying ? "⏸ Pause" : "▶ Play"}
                      </button>
                      <button
                        type="button"
                        className="md-btn md-btn--sm"
                        title="Maju 1 frame"
                        onClick={() => stepFrames(1)}
                      >
                        +1f
                      </button>
                      <button
                        type="button"
                        className="md-btn md-btn--sm md-btn--ghost"
                        title="Simpan frame saat ini sebagai PNG"
                        onClick={triggerSnapshotPng}
                      >
                        📸 PNG
                      </button>
                    </div>

                    <div className="ms2-time-readout tabular-nums">
                      {currentTime.toFixed(2)}s / {config.durationSec.toFixed(2)}s · Frame{" "}
                      {currentFrame} / {totalFrames}
                    </div>
                  </div>
                </div>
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
                        <span>Tema / Keyword</span>
                        <span className="md-field-hint">
                          {hasScene && revisionNotes.length > 0
                            ? "Mode Revisi"
                            : "Brief Animasi"}
                        </span>
                      </label>
                      <textarea
                        className="ms2-textarea"
                        placeholder="Contoh: Lentera emas Ramadan seamless loop, ikon roket startup transparan, atau grafik pertumbuhan bisnis…"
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
                        <span className="md-field-hint">{selectedStyle.category}</span>
                      </div>

                      <select
                        className="md-select"
                        value={styleId}
                        onChange={(e) => setStyleId(e.target.value)}
                      >
                        {MOTION_STYLES.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.name}
                          </option>
                        ))}
                      </select>
                      <span className="md-field-hint">{selectedStyle.summary}</span>
                    </div>

                    {/* UPLOADED REFERENCE ASSETS STRIP */}
                    {refAssets.length > 0 && (
                      <div className="md-field-group">
                        <div className="md-field-label">
                          <span>Reference Assets ({refAssets.length})</span>
                          <button
                            type="button"
                            className="md-btn md-btn--sm md-btn--ghost"
                            style={{ height: 20, padding: "0 6px", fontSize: 10.5 }}
                            onClick={() => setRefAssets([])}
                          >
                            Clear
                          </button>
                        </div>
                        <div className="ms2-asset-strip">
                          {refAssets.map((asset) => (
                            <span
                              className="ms2-asset-chip"
                              key={asset.id}
                              title={
                                asset.visualMeta
                                  ? `${asset.name} · ${asset.visualMeta.width}×${asset.visualMeta.height} (${
                                      asset.visualMeta.hasAlphaTransparency ? "Alpha PNG" : "Opaque"
                                    }) · Palette: ${asset.visualMeta.dominantPalette.join(", ")}`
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
                      </div>
                    )}

                    {/* `motlab` FRAME REVISION NOTES */}
                    {revisionNotes.length > 0 && (
                      <div className="ms2-notes-box">
                        <div className="md-field-label">
                          <span>Catatan Coretan Frame ({revisionNotes.length})</span>
                          <button
                            type="button"
                            className="md-btn md-btn--sm md-btn--ghost"
                            style={{ height: 20, padding: "0 6px", fontSize: 10.5 }}
                            onClick={() => setRevisionNotes([])}
                          >
                            Hapus Semua
                          </button>
                        </div>
                        {revisionNotes.map((n, idx) => (
                          <div className="ms2-note-row" key={n.id}>
                            <button
                              type="button"
                              className="ms2-note-pill tabular-nums"
                              onClick={() => seekTo(n.timeSec, false)}
                              title="Lompat ke detik catatan ini"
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
                              placeholder="Apa yang diubah di sini?…"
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

                    {/* AI MODE SWITCH: FREE WEB AI (DEFAULT) vs API KEY */}
                    <div className="md-field-group">
                      <div className="md-field-label">
                        <span>AI Generator</span>
                        <div className="md-segmented">
                          <button
                            type="button"
                            className={`md-seg-btn ${
                              aiMode === "web_account" ? "is-active" : ""
                            }`}
                            onClick={() => setAiMode("web_account")}
                          >
                            🌐 AI Gratis
                          </button>
                          <button
                            type="button"
                            className={`md-seg-btn ${
                              aiMode === "api_key" ? "is-active" : ""
                            }`}
                            onClick={() => setAiMode("api_key")}
                          >
                            🔑 API Key
                          </button>
                        </div>
                      </div>

                      {aiMode === "web_account" ? (
                        <>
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
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                              }}
                            >
                              <span className="md-field-hint">
                                Belum ada akun AI di menu Accounts (tetap bisa Copy
                                Prompt ke browser).
                              </span>
                              {onAddWebAiAccount && (
                                <button
                                  type="button"
                                  className="md-btn md-btn--sm"
                                  onClick={onAddWebAiAccount}
                                >
                                  + Akun
                                </button>
                              )}
                            </div>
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
                                ? `🚀 Kirim Revisi (${revisionNotes.length} Catatan) ke AI Gratis →`
                                : "🚀 Kirim ke AI Gratis →"}
                            </button>
                            <button
                              type="button"
                              className="md-btn md-btn--soft"
                              style={{ width: "100%", justifyContent: "center" }}
                              onClick={() => void tryApplyClipboardScene(false)}
                            >
                              ⚡ Terapkan Hasil AI dari Clipboard
                            </button>
                          </div>
                        </>
                      ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                            <select
                              className="md-select"
                              value={selectedProvider}
                              onChange={(e) => {
                                const prov = e.target.value
                                setSelectedProvider(prov)
                                const meta = aiProviders.find((p) => p.name === prov)
                                if (meta) setSelectedModel(meta.default_model)
                              }}
                            >
                              {(aiProviders.length > 0
                                ? aiProviders
                                : [
                                    {
                                      id: "gemini",
                                      name: "Gemini",
                                      key_count: 0,
                                      default_model: "gemini-2.5-flash",
                                    },
                                    {
                                      id: "openai",
                                      name: "OpenAI",
                                      key_count: 0,
                                      default_model: "gpt-4o",
                                    },
                                    {
                                      id: "openrouter",
                                      name: "OpenRouter",
                                      key_count: 0,
                                      default_model: "google/gemini-2.5-flash",
                                    },
                                  ]
                              ).map((p) => (
                                <option key={p.id} value={p.name}>
                                  {p.name} ({p.key_count} key)
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              className="md-input"
                              value={selectedModel}
                              onChange={(e) => setSelectedModel(e.target.value)}
                              placeholder="Model ID"
                            />
                          </div>

                          {(!activeProviderMeta || activeProviderMeta.key_count === 0) && (
                            <div className="md-path-row">
                              <input
                                type="password"
                                className="md-input"
                                placeholder={`${selectedProvider} API Key…`}
                                value={inlineApiKey}
                                onChange={(e) => setInlineApiKey(e.target.value)}
                              />
                              <button
                                type="button"
                                className="md-btn md-btn--sm"
                                disabled={savingApiKey || !inlineApiKey.trim()}
                                onClick={() => void handleSaveInlineApiKey()}
                              >
                                Save
                              </button>
                            </div>
                          )}

                          <button
                            type="button"
                            className="md-btn md-btn--accent"
                            style={{ width: "100%", justifyContent: "center" }}
                            disabled={aiBusy}
                            onClick={() => void handleGenerateViaApiKey()}
                          >
                            {aiBusy
                              ? "✨ Menulis Scene…"
                              : revisionNotes.length > 0
                              ? `✨ Revisi Scene (${revisionNotes.length} Catatan)`
                              : "✨ Generate Animasi (1-Klik)"}
                          </button>
                        </div>
                      )}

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
                      <div className="md-preset-group" role="radiogroup">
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
                      <div className="md-preset-group" role="radiogroup">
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
                        <select
                          className="md-select"
                          value={config.durationSec}
                          onChange={(e) =>
                            setConfig((c) => ({
                              ...c,
                              durationSec: Number(e.target.value),
                            }))
                          }
                        >
                          {[3, 4, 5, 6, 8, 10, 12].map((sec) => (
                            <option key={sec} value={sec}>
                              {sec} Seconds
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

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

            {/* SECTION 3: OUTPUT & EXPORT SETTING (MATCHES UPSCALER / REMOVE BG) */}
            <div className={`md-hud-section ${openSections.output ? "is-open" : ""}`}>
              <button
                type="button"
                className="md-hud-section-head"
                onClick={() =>
                  setOpenSections((prev) => ({ ...prev, output: !prev.output }))
                }
              >
                <span className="md-hud-section-title">
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                  </svg>
                  Output &amp; Export Setting
                </span>
                <span className="md-hud-chevron">›</span>
              </button>

              <div className="md-hud-collapse">
                <div className="md-hud-body">
                  <div className="md-hud-body-inner">
                    <div className="md-field-group">
                      <label className="md-field-label">
                        <span>Output Folder</span>
                        <span className="md-field-hint">
                          {outputDir.trim() ? "1-Click Save" : "Ask on Export"}
                        </span>
                      </label>
                      <div className="md-path-row">
                        <input
                          type="text"
                          className="md-input"
                          placeholder="Pilih folder (atau kosongkan untuk Save As)…"
                          value={outputDir}
                          onChange={(e) => setOutputDir(e.target.value)}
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
                          disabled={!outputDir.trim()}
                          onClick={() => void handleOpenFolder(outputDir)}
                        >
                          ↗
                        </button>
                      </div>
                    </div>

                    <div className="md-field-group">
                      <span className="md-field-label">Video Format</span>
                      <select
                        className="md-select"
                        disabled={exportBusy}
                        value={exportFormat}
                        onChange={(e) => {
                          const fmt = e.target.value as MotionExportFormat
                          setExportFormat(fmt)
                          if (fmt === "mov_alpha") {
                            setConfig((c) => ({ ...c, transparentBg: true }))
                            setBackdropMode("checkerboard")
                          } else if (fmt === "mp4" || fmt === "mov") {
                            setConfig((c) => ({ ...c, transparentBg: false }))
                          }
                        }}
                      >
                        <option value="mp4">.MP4 — H.264 High Profile (Microstock)</option>
                        <option value="mov">.MOV — Apple ProRes 422 HQ</option>
                        <option value="mov_alpha">
                          .MOV Alpha — ProRes 4444 Transparent
                        </option>
                        <option value="gif">.GIF — 256-Color Dithered Loop</option>
                      </select>
                    </div>

                    {Math.max(dims.width, dims.height) <= 2160 && (
                      <div className="md-switch-row">
                        <span>2× Supersampling Anti-Aliasing</span>
                        <button
                          type="button"
                          className={`md-switch ${supersample ? "is-on" : ""}`}
                          disabled={exportBusy}
                          onClick={() => setSupersample((s) => !s)}
                        />
                      </div>
                    )}

                    {/* FFmpeg Engine Readiness */}
                    <div className="md-size-preview-box tabular-nums">
                      <div className="md-size-preview-row">
                        <span className="md-size-preview-label">FFmpeg Engine</span>
                        <span
                          style={{
                            fontWeight: 600,
                            color: ffmpegInfo?.installed
                              ? "var(--md-green)"
                              : "var(--md-amber)",
                          }}
                        >
                          {ffmpegInfo?.installed
                            ? `✓ Ready (${ffmpegInfo.version || ffmpegInfo.source})`
                            : "Setup Required"}
                        </span>
                      </div>
                      <div className="md-size-preview-row">
                        <span className="md-size-preview-label">Target Clip</span>
                        <span className="md-size-preview-val">
                          {totalFrames} frames · {dims.width}×{dims.height}
                        </span>
                      </div>
                    </div>

                    {!ffmpegInfo?.installed && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {ffmpegInstallProgress && (
                          <span className="md-field-hint tabular-nums">
                            {ffmpegInstallProgress.detail} ({ffmpegInstallProgress.percent}
                            %)
                          </span>
                        )}
                        <button
                          type="button"
                          className="md-btn md-btn--accent"
                          style={{ width: "100%", justifyContent: "center" }}
                          disabled={ffmpegInstalling}
                          onClick={() => void handleInstallFfmpeg()}
                        >
                          {ffmpegInstalling
                            ? "Installing FFmpeg…"
                            : "⬇ Install FFmpeg Engine (1-Click)"}
                        </button>
                      </div>
                    )}

                    {exportError && (
                      <div className="md-inline-warn" style={{ color: "var(--md-red)" }}>
                        <span>✕</span>
                        <span>{exportError}</span>
                      </div>
                    )}

                    {lastExportResult && (
                      <div className="md-size-preview-box">
                        <div
                          style={{
                            fontSize: 11.5,
                            fontWeight: 600,
                            color: "var(--md-green)",
                            marginBottom: 4,
                          }}
                        >
                          ✓ Tersimpan ({(lastExportResult.bytes / (1024 * 1024)).toFixed(2)}{" "}
                          MB · {(lastExportResult.elapsed_ms / 1000).toFixed(1)}s)
                        </div>
                        <button
                          type="button"
                          className="md-btn md-btn--sm"
                          style={{ width: "100%", justifyContent: "center" }}
                          onClick={() =>
                            void invoke("motion_reveal_file", {
                              path: lastExportResult.output_path,
                            })
                          }
                        >
                          📂 Tampilkan di Windows Explorer
                        </button>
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
          DOCKED HUD FOOTER (IDENTICAL TO UPSCALER & REMOVE BG)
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
                    activeVersion ? `v${activeVersion.versionNumber} · ` : ""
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
                  void invoke("motion_reveal_file", {
                    path: lastExportResult.output_path,
                  })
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
              }}
            >
              Stop Export
            </button>
          ) : (
            <button
              type="button"
              className="md-btn md-btn--accent"
              disabled={!hasScene || ffmpegInstalling}
              onClick={() => void handleRenderVideo()}
            >
              <svg viewBox="0 0 24 24" fill="currentColor" width="13" height="13">
                <polygon points="5 3 19 12 5 21 5 3" />
              </svg>
              <span>Export {exportFormatLabel(exportFormat)}</span>
            </button>
          )}
        </div>
      </footer>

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
                <strong style={{ fontSize: 15 }}>Pilih Style Motion Studio</strong>
                <div className="md-field-hint">
                  Hover kartu untuk melihat animasi live · Klik kartu untuk memilih style
                </div>
              </div>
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

            <div className="md-modal-body" style={{ overflowY: "auto" }}>
              <div className="ms2-style-toolbar">
                <div className="md-segmented">
                  {["All", "Auto", "2D Motion", "3D & Shader"].map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      className={`md-seg-btn ${
                        styleCategoryFilter === cat ? "is-active" : ""
                      }`}
                      onClick={() => setStyleCategoryFilter(cat)}
                    >
                      {cat}
                    </button>
                  ))}
                </div>

                <div className="md-search-wrap" style={{ width: 240 }}>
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
                    placeholder="Cari style…"
                    value={styleSearch}
                    onChange={(e) => setStyleSearch(e.target.value)}
                  />
                </div>
              </div>

              <div className="ms2-style-grid">
                {filteredModalStyles.map((st) => {
                  const isSelected = st.id === styleId
                  return (
                    <button
                      key={st.id}
                      type="button"
                      className={`ms2-style-card ${isSelected ? "is-selected" : ""}`}
                      onMouseEnter={() => setHoveredStyleCardId(st.id)}
                      onMouseLeave={() =>
                        setHoveredStyleCardId((curr) => (curr === st.id ? null : curr))
                      }
                      onClick={() => {
                        setStyleId(st.id)
                        setHoveredStyleCardId(null)
                        setStyleModalOpen(false)
                        showToast(`Style dipilih: ${st.name}`)
                      }}
                    >
                      <StylePreviewThumbnail
                        spec={st.previewSpec}
                        label={st.name}
                        isHovered={hoveredStyleCardId === st.id}
                      />
                      <div className="ms2-style-card-head">
                        <span className="ms2-style-card-title">{st.name}</span>
                        {isSelected && (
                          <span className="md-status-badge md-status-badge--green">
                            Dipilih
                          </span>
                        )}
                      </div>
                      <p className="ms2-style-card-desc">{st.summary}</p>
                      <div className="ms2-tag-row">
                        <span className="ms2-tag">{st.category}</span>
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
                <strong style={{ fontSize: 14 }}>motlab Scene Code (`renderAt`)</strong>
                <div className="md-field-hint">
                  Engine aktif: {dimension.toUpperCase()} · Perubahan disimpan sebagai
                  versi baru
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
                  📋 Paste dari Clipboard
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
    </div>
  )
}
