import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { MOTION_CHARACTER_PRESETS } from "../motion/presets"
import {
  MotionAspectId,
  MotionCharacterPreset,
  MotionCheckReport,
  MotionDimension,
  MotionExportFormat,
  MotionParamControl,
  MotionParamValues,
  MotionProjectConfig,
  MotionResolutionId,
  ParentToSandboxMessage,
  resolveCanvasDimensions,
  SandboxToParentMessage,
} from "../motion/types"

type GalleryFilter = "all" | MotionDimension
type InspectorTab = "controls" | "code" | "export"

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

function exportFormatLabel(fmt: MotionExportFormat): string {
  switch (fmt) {
    case "mp4":
      return ".MP4 (H.264)"
    case "mov":
      return ".MOV (ProRes 422)"
    case "mov_alpha":
      return ".MOV Alpha (Transparent)"
    case "gif":
      return ".GIF (256-Color Loop)"
  }
}

export default function MotionStudioPanel() {
  const [galleryFilter, setGalleryFilter] = useState<GalleryFilter>("all")
  const [activePreset, setActivePreset] = useState<MotionCharacterPreset | null>(null)

  // Active workspace project state
  const [dimension, setDimension] = useState<MotionDimension>("2d")
  const [config, setConfig] = useState<MotionProjectConfig>({
    aspect: "16:9",
    resolution: "1080p",
    fps: 30,
    durationSec: 6,
    seamlessLoop: true,
    transparentBg: false,
  })
  const [codeDraft, setCodeDraft] = useState<string>("")
  const [activeCode, setActiveCode] = useState<string>("")
  const [paramSchema, setParamSchema] = useState<MotionParamControl[]>([])
  const [paramValues, setParamValues] = useState<MotionParamValues>({})
  const [refImageDataUrl, setRefImageDataUrl] = useState<string | null>(null)
  const [refImageName, setRefImageName] = useState<string>("")

  // Playback & diagnostics state
  const [sandboxReady, setSandboxReady] = useState(false)
  const [isPlaying, setIsPlaying] = useState(true)
  const [currentTime, setCurrentTime] = useState(0)
  const [currentFrame, setCurrentFrame] = useState(0)
  const [sceneError, setSceneError] = useState<string | null>(null)
  const [checkReport, setCheckReport] = useState<MotionCheckReport | null>(null)
  const [checking, setChecking] = useState(false)
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("controls")
  const [exportFormat, setExportFormat] = useState<MotionExportFormat>("mp4")
  const [supersample, setSupersample] = useState<boolean>(true)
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
  const [lastExportResult, setLastExportResult] = useState<MotionExportResult | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const [toastMsg, setToastMsg] = useState<string | null>(null)

  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const reqSeqRef = useRef(0)
  const pendingCaptureMapRef = useRef<
    Map<string, { resolve: (dataUrl: string) => void; reject: (err: Error) => void }>
  >(new Map())
  const cancelExportRef = useRef(false)
  const activeSessionIdRef = useRef<string | null>(null)

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg)
    window.setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr))
    }, 2800)
  }, [])

  const postToSandbox = useCallback((msg: ParentToSandboxMessage) => {
    const win = iframeRef.current?.contentWindow
    if (!win) return
    win.postMessage(msg, "*")
  }, [])

  const openCharacter = useCallback((preset: MotionCharacterPreset) => {
    setSandboxReady(false)
    setActivePreset(preset)
    setDimension(preset.dimension)
    setConfig({ ...preset.defaultConfig })
    setCodeDraft(preset.starterCode)
    setActiveCode(preset.starterCode)
    setExportFormat(preset.recommendedExport)
    setParamSchema([])
    setParamValues({})
    setSceneError(null)
    setCheckReport(null)
    setCurrentTime(0)
    setCurrentFrame(0)
    setIsPlaying(true)
    setInspectorTab("controls")
  }, [])

  // Push scene into isolated sandbox whenever ready or core scene definition changes
  const dims = useMemo(
    () => resolveCanvasDimensions(config.aspect, config.resolution),
    [config.aspect, config.resolution]
  )

  useEffect(() => {
    if (!activePreset || !sandboxReady || !activeCode.trim()) return
    const reqId = `load_${++reqSeqRef.current}`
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
      referenceImageDataUrl: refImageDataUrl,
    })
    // Intentionally exclude paramValues from full reload; live param updates use MOTION_UPDATE_PARAMS
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activePreset,
    sandboxReady,
    activeCode,
    dimension,
    dims.width,
    dims.height,
    refImageDataUrl,
    postToSandbox,
  ])

  // Live reactive parameter & timeline config updates without recreating WebGL context
  useEffect(() => {
    if (!activePreset || !sandboxReady) return
    postToSandbox({
      type: "MOTION_UPDATE_PARAMS",
      params: paramValues,
      transparentBg: config.transparentBg,
      durationSec: config.durationSec,
      fps: config.fps,
      seamlessLoop: config.seamlessLoop,
    })
  }, [
    activePreset,
    sandboxReady,
    paramValues,
    config.transparentBg,
    config.durationSec,
    config.fps,
    config.seamlessLoop,
    postToSandbox,
  ])

  // Listen to messages from isolated sandbox iframe
  useEffect(() => {
    const onMessage = (event: MessageEvent<SandboxToParentMessage>) => {
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) {
        return
      }
      const msg = event.data
      if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return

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
          break

        case "MOTION_FRAME_CAPTURED": {
          const pending = pendingCaptureMapRef.current.get(msg.requestId)
          if (pending) {
            pendingCaptureMapRef.current.delete(msg.requestId)
            if (msg.ok && msg.dataUrl) {
              pending.resolve(msg.dataUrl)
            } else {
              pending.reject(new Error(msg.error || "Frame capture failed."))
            }
            break
          }
          if (msg.ok && msg.dataUrl) {
            const a = document.createElement("a")
            a.href = msg.dataUrl
            a.download = `${activePreset?.id || "motion"}-frame-${msg.frameIndex}.png`
            a.click()
            showToast(`Saved PNG snapshot (${dims.width}×${dims.height})`)
          } else {
            showToast(msg.error || "Unable to capture frame.")
          }
          break
        }
      }
    }

    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [activePreset?.id, dims.height, dims.width, showToast])

  const filteredPresets = useMemo(() => {
    if (galleryFilter === "all") return MOTION_CHARACTER_PRESETS
    return MOTION_CHARACTER_PRESETS.filter((p) => p.dimension === galleryFilter)
  }, [galleryFilter])

  const totalFrames = Math.max(1, Math.round(config.durationSec * config.fps))

  const togglePlay = () => {
    const next = !isPlaying
    setIsPlaying(next)
    postToSandbox({ type: "MOTION_PLAY_STATE", playing: next })
  }

  const seekTo = (nextSec: number, keepPlaying = false) => {
    const clamped = Math.max(0, Math.min(config.durationSec, nextSec))
    setIsPlaying(keepPlaying)
    setCurrentTime(clamped)
    setCurrentFrame(Math.floor(clamped * config.fps))
    postToSandbox({ type: "MOTION_SEEK", timeSec: clamped, playing: keepPlaying })
  }

  const stepFrames = (deltaFrames: number) => {
    const frameDur = 1 / config.fps
    seekTo(currentTime + deltaFrames * frameDur, false)
  }

  const triggerMotionCheck = () => {
    setChecking(true)
    postToSandbox({
      type: "MOTION_RUN_CHECK",
      requestId: `chk_${++reqSeqRef.current}`,
      samples: 16,
    })
  }

  const triggerSnapshotPng = () => {
    postToSandbox({
      type: "MOTION_CAPTURE_FRAME",
      requestId: `snap_${++reqSeqRef.current}`,
      frameIndex: currentFrame,
      timeSec: currentTime,
      supersample,
      mimeType: "image/png",
    })
  }

  // Probe FFmpeg engine status & listen to on-demand installer progress
  const refreshFfmpegStatus = useCallback(async () => {
    try {
      const info = await invoke<ExternalToolInfo>("motion_get_ffmpeg_status")
      setFfmpegInfo(info)
    } catch {
      // Non-Tauri browser preview fallback
    }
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
    setFfmpegInstallProgress({ percent: 2, detail: "Connecting to verified FFmpeg release…" })
    try {
      const info = await invoke<ExternalToolInfo>("motion_install_ffmpeg")
      setFfmpegInfo(info)
      showToast(`FFmpeg v${info.version || info.target_version} ready!`)
    } catch (err) {
      setExportError(typeof err === "string" ? err : "Failed installing FFmpeg.")
    } finally {
      setFfmpegInstalling(false)
      setFfmpegInstallProgress(null)
    }
  }

  const requestSandboxFrame = (frameIdx: number, timeSec: number, useSsaa: boolean) => {
    return new Promise<string>((resolve, reject) => {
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
  }

  const handleRenderVideo = async () => {
    if (exportBusy || !activePreset) return
    setExportError(null)
    setLastExportResult(null)

    const defaultStem = `${activePreset.id}-${dims.width}x${dims.height}-${config.fps}fps`
    let pickedPath: string | null = null
    try {
      pickedPath = await invoke<string | null>("motion_pick_save_path", {
        defaultName: defaultStem,
        format: exportFormat,
      })
    } catch (err) {
      setExportError(typeof err === "string" ? err : "Unable to open Save dialog.")
      return
    }
    if (!pickedPath) return

    const wasPlayingBefore = isPlaying
    setIsPlaying(false)
    postToSandbox({ type: "MOTION_PLAY_STATE", playing: false })

    cancelExportRef.current = false
    setExportBusy(true)
    setExportProgress({ frame: 0, total: totalFrames, stage: "Starting FFmpeg encoder…" })

    let sessionId: string | null = null
    try {
      const effectiveAlpha = config.transparentBg || exportFormat === "mov_alpha"
      const session = await invoke<MotionExportSessionInfo>("motion_export_start", {
        req: {
          format: exportFormat,
          output_path: pickedPath,
          width: dims.width,
          height: dims.height,
          fps: config.fps,
          total_frames: totalFrames,
          transparent_bg: effectiveAlpha,
        },
      })
      sessionId = session.session_id
      activeSessionIdRef.current = sessionId

      const useSsaa = supersample && Math.max(dims.width, dims.height) <= 2160
      for (let f = 0; f < totalFrames; f++) {
        if (cancelExportRef.current) {
          await invoke("motion_export_cancel", { sessionId })
          sessionId = null
          activeSessionIdRef.current = null
          showToast("Video export canceled.")
          return
        }

        const tSec = f / config.fps
        setCurrentTime(tSec)
        setCurrentFrame(f)
        setExportProgress({
          frame: f + 1,
          total: totalFrames,
          stage: `Rendering frame ${f + 1} / ${totalFrames}`,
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
            ? "Building 256-color dithered GIF palette…"
            : "Finalizing video container…",
      })

      const res = await invoke<MotionExportResult>("motion_export_finalize", {
        sessionId,
      })
      sessionId = null
      activeSessionIdRef.current = null
      setLastExportResult(res)
      showToast(`Export complete (${(res.bytes / (1024 * 1024)).toFixed(2)} MB)!`)
    } catch (err) {
      if (sessionId) {
        try {
          await invoke("motion_export_cancel", { sessionId })
        } catch {}
      }
      activeSessionIdRef.current = null
      const msg = typeof err === "string" ? err : err instanceof Error ? err.message : "Export failed."
      setExportError(msg)
      void refreshFfmpegStatus()
    } finally {
      setExportBusy(false)
      setExportProgress(null)
      if (wasPlayingBefore && !cancelExportRef.current) {
        setIsPlaying(true)
        postToSandbox({ type: "MOTION_PLAY_STATE", playing: true })
      }
    }
  }

  const handleCancelRender = () => {
    cancelExportRef.current = true
  }

  const handlePasteCodeFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (!text || !text.trim()) {
        showToast("Clipboard kosong.")
        return
      }
      setCodeDraft(text)
      setActiveCode(text)
      setCheckReport(null)
      showToast("Scene code dari clipboard langsung dijalankan!")
    } catch {
      showToast("Tidak dapat membaca clipboard secara otomatis — gunakan Ctrl+V di editor.")
    }
  }

  // ---------------------------------------------------------------------------
  // VIEW 1: CHARACTER GALLERY (ASSET-CREATOR-STYLE)
  // ---------------------------------------------------------------------------
  if (!activePreset) {
    const count2d = MOTION_CHARACTER_PRESETS.filter((p) => p.dimension === "2d").length
    const count3d = MOTION_CHARACTER_PRESETS.filter((p) => p.dimension === "3d").length

    return (
      <div className="ms-wrap">
        <div className="ms-gallery-bar">
          <div className="ms-filter-pills" role="tablist" aria-label="Motion character categories">
            <button
              type="button"
              className={`ms-pill ${galleryFilter === "all" ? "is-active" : ""}`}
              onClick={() => setGalleryFilter("all")}
            >
              All Characters ({MOTION_CHARACTER_PRESETS.length})
            </button>
            <button
              type="button"
              className={`ms-pill ${galleryFilter === "2d" ? "is-active" : ""}`}
              onClick={() => setGalleryFilter("2d")}
            >
              2D / Flat Motion ({count2d})
            </button>
            <button
              type="button"
              className={`ms-pill ${galleryFilter === "3d" ? "is-active" : ""}`}
              onClick={() => setGalleryFilter("3d")}
            >
              3D Styles · cpp-3d ({count3d})
            </button>
          </div>
          <span className="ms-gallery-hint">
            Deterministic Code-to-Video Engine · 1080p &amp; 4K · .MP4 / .MOV Alpha / .GIF
          </span>
        </div>

        <div className="ms-card-grid">
          {filteredPresets.map((preset) => (
            <article className="ms-char-card" key={preset.id}>
              <div className="ms-char-top">
                <span className={`ms-dim-badge ${preset.dimension === "3d" ? "is-3d" : ""}`}>
                  {preset.badge}
                </span>
                <span className="ms-export-tag">{exportFormatLabel(preset.recommendedExport)}</span>
              </div>

              <h3>{preset.name}</h3>
              <p>{preset.description}</p>

              {preset.recipe3d && (
                <div className="ms-palette-strip" title={`Recipe: ${preset.recipe3d.style}`}>
                  {preset.recipe3d.palette.map((hex) => (
                    <span
                      key={hex}
                      className="ms-palette-dot"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                  <span className="ms-palette-label">
                    {preset.recipe3d.collection} · {preset.recipe3d.mood}
                  </span>
                </div>
              )}

              <button
                type="button"
                className="ms-open-btn"
                onClick={() => openCharacter(preset)}
              >
                Open Character Studio <span>→</span>
              </button>
            </article>
          ))}
        </div>
      </div>
    )
  }

  // ---------------------------------------------------------------------------
  // VIEW 2: LIVE MOTION STUDIO WORKSPACE
  // ---------------------------------------------------------------------------
  return (
    <div className="ms-wrap">
      {toastMsg && <div className="mi-copy-toast">{toastMsg}</div>}

      {/* Top Studio Configuration Bar */}
      <div className="ms-studio-toolbar">
        <div className="ms-toolbar-group">
          <button
            type="button"
            className="ms-check-btn"
            onClick={() => {
              setIsPlaying(false)
              setActivePreset(null)
            }}
          >
            ← Characters
          </button>

          <select
            className="ms-select"
            aria-label="Active motion character"
            value={activePreset.id}
            onChange={(e) => {
              const found = MOTION_CHARACTER_PRESETS.find((p) => p.id === e.target.value)
              if (found) openCharacter(found)
            }}
          >
            {MOTION_CHARACTER_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                [{p.dimension.toUpperCase()}] {p.name}
              </option>
            ))}
          </select>

          <select
            className="ms-select"
            aria-label="Scene engine dimension"
            value={dimension}
            onChange={(e) => setDimension(e.target.value as MotionDimension)}
          >
            <option value="2d">Engine: 2D Canvas</option>
            <option value="3d">Engine: 3D WebGL2 (Three.js)</option>
          </select>
        </div>

        <div className="ms-toolbar-group">
          <select
            className="ms-select"
            aria-label="Aspect ratio"
            value={config.aspect}
            onChange={(e) =>
              setConfig((c) => ({ ...c, aspect: e.target.value as MotionAspectId }))
            }
          >
            <option value="16:9">16:9 Landscape</option>
            <option value="9:16">9:16 Vertical</option>
            <option value="1:1">1:1 Square</option>
          </select>

          <select
            className="ms-select"
            aria-label="Render resolution"
            value={config.resolution}
            onChange={(e) =>
              setConfig((c) => ({ ...c, resolution: e.target.value as MotionResolutionId }))
            }
          >
            <option value="720p">720p Preview</option>
            <option value="1080p">1080p Full HD</option>
            <option value="4k">4K UHD (3840×2160)</option>
          </select>

          <select
            className="ms-select"
            aria-label="Frame rate"
            value={config.fps}
            onChange={(e) =>
              setConfig((c) => ({ ...c, fps: Number(e.target.value) as 24 | 30 | 60 }))
            }
          >
            <option value={24}>24 FPS</option>
            <option value={30}>30 FPS</option>
            <option value={60}>60 FPS</option>
          </select>

          <select
            className="ms-select"
            aria-label="Clip duration"
            value={config.durationSec}
            onChange={(e) =>
              setConfig((c) => ({ ...c, durationSec: Number(e.target.value) }))
            }
          >
            <option value={3}>3 sec</option>
            <option value={4}>4 sec</option>
            <option value={5}>5 sec</option>
            <option value={6}>6 sec</option>
            <option value={8}>8 sec</option>
            <option value={10}>10 sec</option>
            <option value={12}>12 sec</option>
          </select>

          <button
            type="button"
            className={`ms-toggle-chip ${config.seamlessLoop ? "is-on" : ""}`}
            onClick={() => setConfig((c) => ({ ...c, seamlessLoop: !c.seamlessLoop }))}
          >
            ∞ Loop
          </button>

          <button
            type="button"
            className={`ms-toggle-chip ${config.transparentBg ? "is-on" : ""}`}
            onClick={() => setConfig((c) => ({ ...c, transparentBg: !c.transparentBg }))}
          >
            Alpha BG
          </button>

          <button
            type="button"
            className="ms-check-btn"
            onClick={triggerMotionCheck}
            disabled={checking}
          >
            {checking ? "Checking…" : "✓ Motion Check"}
          </button>
        </div>
      </div>

      {/* Full-Frame Split Stage + Right Inspector */}
      <div className="ms-workspace-split">
        <div className="ms-stage-card">
          <div className={`ms-viewport-shell ${config.transparentBg ? "is-checker" : ""}`}>
            <iframe
              ref={iframeRef}
              className="ms-sandbox-iframe"
              sandbox="allow-scripts"
              src="/motion-sandbox.html"
              title="Isolated Motion Studio Canvas Sandbox"
            />
            <div className="ms-hud-badge">
              {dimension.toUpperCase()} · {dims.width}×{dims.height} · {config.fps}fps
              {config.transparentBg ? " · ALPHA" : ""}
            </div>
            {sceneError && (
              <div className="ms-error-overlay" role="alert">
                <strong>Scene Runtime Error:</strong> {sceneError}
              </div>
            )}
          </div>

          {/* Frame-by-Frame Scrubber & Transport */}
          <div className="ms-timeline-bar">
            <input
              type="range"
              className="ms-scrubber"
              aria-label="Timeline scrubber"
              min={0}
              max={config.durationSec}
              step={1 / config.fps}
              value={Math.min(currentTime, config.durationSec)}
              onChange={(e) => seekTo(Number(e.target.value), false)}
            />
            <div className="ms-transport-row">
              <div className="ms-transport-btns">
                <button
                  type="button"
                  className="ms-tbtn"
                  title="Jump to start (0.00s)"
                  onClick={() => seekTo(0, false)}
                >
                  ⏮
                </button>
                <button
                  type="button"
                  className="ms-tbtn"
                  title="Previous frame"
                  onClick={() => stepFrames(-1)}
                >
                  -1f
                </button>
                <button
                  type="button"
                  className="ms-tbtn is-play"
                  onClick={togglePlay}
                >
                  {isPlaying ? "⏸ Pause" : "▶ Play"}
                </button>
                <button
                  type="button"
                  className="ms-tbtn"
                  title="Next frame"
                  onClick={() => stepFrames(1)}
                >
                  +1f
                </button>
              </div>
              <div className="ms-time-readout">
                {currentTime.toFixed(2)}s / {config.durationSec.toFixed(2)}s · Frame{" "}
                {currentFrame} / {totalFrames}
              </div>
            </div>
          </div>

          {/* motlab-style Motion Check Diagnostics */}
          {checkReport && (
            <div className="ms-check-report">
              <div className="ms-check-head">
                <span>
                  Motion Check ({checkReport.sampledFrames} frames sampled ·{" "}
                  {Math.round(checkReport.movingRatio * 100)}% active motion)
                </span>
                <button
                  type="button"
                  className="mi-icon-action"
                  onClick={() => setCheckReport(null)}
                  aria-label="Close motion check report"
                >
                  ✕
                </button>
              </div>
              {checkReport.findings.map((f, idx) => (
                <div key={idx} className={`ms-finding is-${f.level}`}>
                  <span>{f.level === "pass" ? "✓" : f.level === "warn" ? "⚠" : "✕"}</span>
                  <span>{f.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right Inspector Dock */}
        <section className="ms-inspector-card" aria-label="Motion scene inspector">
          <div className="ms-inspector-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === "controls"}
              className={`ms-itab ${inspectorTab === "controls" ? "is-active" : ""}`}
              onClick={() => setInspectorTab("controls")}
            >
              Controls ({paramSchema.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === "code"}
              className={`ms-itab ${inspectorTab === "code" ? "is-active" : ""}`}
              onClick={() => setInspectorTab("code")}
            >
              Scene Code
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === "export"}
              className={`ms-itab ${inspectorTab === "export" ? "is-active" : ""}`}
              onClick={() => setInspectorTab("export")}
            >
              Export
            </button>
          </div>

          {inspectorTab === "controls" && (
            <div className="ms-control-list">
              {/* Reference Image Slot (accessible in scene via api.refImage / api.refTexture) */}
              <div className="ms-ref-box">
                <div className="ms-ref-info">
                  {refImageDataUrl && (
                    <img
                      src={refImageDataUrl}
                      alt="Reference"
                      className="ms-ref-thumb"
                    />
                  )}
                  <div className="ms-ref-text">
                    <strong>Reference Image</strong>
                    <span>{refImageName || "Optional asset / style reference"}</span>
                  </div>
                </div>
                <div className="ms-ref-actions">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="ms-hidden-input"
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      if (!f) return
                      const reader = new FileReader()
                      reader.onload = () => {
                        if (typeof reader.result === "string") {
                          setRefImageDataUrl(reader.result)
                          setRefImageName(f.name)
                        }
                      }
                      reader.readAsDataURL(f)
                    }}
                  />
                  <button
                    type="button"
                    className="ms-btn-ghost"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {refImageDataUrl ? "Replace" : "Upload"}
                  </button>
                  {refImageDataUrl && (
                    <button
                      type="button"
                      className="ms-btn-ghost"
                      onClick={() => {
                        setRefImageDataUrl(null)
                        setRefImageName("")
                      }}
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>

              {paramSchema.length === 0 ? (
                <p className="ms-empty-note">
                  Export <code>const params = [...]</code> inside your scene code to auto-generate sliders and color pickers here.
                </p>
              ) : (
                paramSchema.map((ctrl) => {
                  const val = paramValues[ctrl.key] ?? ctrl.default
                  return (
                    <div className="ms-field" key={ctrl.key}>
                      <div className="ms-field-top">
                        <span>{ctrl.label}</span>
                        <span className="ms-field-val">{String(val)}</span>
                      </div>

                      {ctrl.type === "number" && (
                        <input
                          type="range"
                          className="ms-scrubber"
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
                        <div className="ms-color-row">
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
                        <button
                          type="button"
                          className={`ms-toggle-chip ${val ? "is-on" : ""}`}
                          onClick={() =>
                            setParamValues((p) => ({
                              ...p,
                              [ctrl.key]: !val,
                            }))
                          }
                        >
                          {val ? "Enabled" : "Disabled"}
                        </button>
                      )}
                    </div>
                  )
                })
              )}

              {/* cpp-3d-styles Recipe Reference Card */}
              {activePreset.recipe3d && (
                <div className="ms-recipe-box">
                  <div className="ms-recipe-title">
                    cpp-3d-styles Recipe #{activePreset.recipe3d.id} · {activePreset.recipe3d.style}
                  </div>
                  <div>
                    <strong>Form:</strong> {activePreset.recipe3d.form}
                  </div>
                  <div>
                    <strong>Surface:</strong> {activePreset.recipe3d.surface}
                  </div>
                  <div>
                    <strong>Optics:</strong> {activePreset.recipe3d.optics}
                  </div>
                  <div className="ms-palette-strip">
                    {activePreset.recipe3d.palette.map((hex) => (
                      <span
                        key={hex}
                        className="ms-palette-dot"
                        style={{ backgroundColor: hex }}
                        title={hex}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {inspectorTab === "code" && (
            <div className="ms-control-list">
              <div className="ms-btn-row">
                <button
                  type="button"
                  className="ms-btn-orange"
                  onClick={() => {
                    setActiveCode(codeDraft)
                    setCheckReport(null)
                    showToast("Scene compiled & applied!")
                  }}
                >
                  ▶ Apply &amp; Run Scene
                </button>
                <button
                  type="button"
                  className="ms-btn-ghost"
                  onClick={() => void handlePasteCodeFromClipboard()}
                  title="Paste & run renderAt(t) code directly from clipboard"
                >
                  📋 Paste &amp; Run
                </button>
                <button
                  type="button"
                  className="ms-btn-ghost"
                  onClick={() => {
                    setCodeDraft(activePreset.starterCode)
                    setActiveCode(activePreset.starterCode)
                    setParamValues({})
                    setCheckReport(null)
                  }}
                >
                  Reset
                </button>
              </div>

              <textarea
                className="ms-code-editor"
                spellCheck={false}
                value={codeDraft}
                onChange={(e) => setCodeDraft(e.target.value)}
              />
            </div>
          )}

          {inspectorTab === "export" && (
            <div className="ms-control-list">
              {/* FFmpeg On-Demand Engine Status */}
              <div
                className={`ms-ffmpeg-card ${
                  ffmpegInfo?.installed ? "is-ready" : "is-missing"
                }`}
              >
                <div className="ms-ffmpeg-head">
                  <strong>FFmpeg Video Engine</strong>
                  <span
                    className={`ms-status-pill ${
                      ffmpegInfo?.installed ? "is-ok" : "is-warn"
                    }`}
                  >
                    {ffmpegInfo?.installed
                      ? `✓ Ready (${ffmpegInfo.version || ffmpegInfo.source})`
                      : "Setup Required"}
                  </span>
                </div>

                {!ffmpegInfo?.installed && (
                  <>
                    <span>
                      Unduh otomatis FFmpeg resmi terverifikasi SHA-256 ke folder lokal aplikasi
                      (cukup 1×, mendukung H.264, ProRes 4444 Alpha, &amp; GIF Palette).
                    </span>
                    {ffmpegInstallProgress && (
                      <div className="ms-progress-wrap">
                        <div className="ms-progress-track">
                          <div
                            className="ms-progress-fill"
                            style={{ width: `${ffmpegInstallProgress.percent}%` }}
                          />
                        </div>
                        <div className="ms-progress-meta">
                          <span>{ffmpegInstallProgress.detail}</span>
                          <span>{ffmpegInstallProgress.percent}%</span>
                        </div>
                      </div>
                    )}
                    <button
                      type="button"
                      className="ms-btn-orange"
                      disabled={ffmpegInstalling}
                      onClick={() => void handleInstallFfmpeg()}
                    >
                      {ffmpegInstalling
                        ? "Installing FFmpeg Engine…"
                        : "⬇ Install FFmpeg Engine (1-Click Auto)"}
                    </button>
                  </>
                )}
              </div>

              <div className="ms-field">
                <div className="ms-field-top">
                  <span>Target Format</span>
                </div>
                <select
                  className="ms-select"
                  disabled={exportBusy}
                  value={exportFormat}
                  onChange={(e) => {
                    const fmt = e.target.value as MotionExportFormat
                    setExportFormat(fmt)
                    if (fmt === "mov_alpha") {
                      setConfig((c) => ({ ...c, transparentBg: true }))
                    } else if (fmt === "mp4" || fmt === "mov") {
                      setConfig((c) => ({ ...c, transparentBg: false }))
                    }
                  }}
                >
                  <option value="mp4">.MP4 — H.264 High Profile (Adobe Stock / Freepik)</option>
                  <option value="mov">.MOV — Apple ProRes 422 HQ (Shutterstock / Pond5)</option>
                  <option value="mov_alpha">.MOV Alpha — ProRes 4444 Transparent BG</option>
                  <option value="gif">.GIF — 256-Color Palette Dithered Loop</option>
                </select>
              </div>

              {Math.max(dims.width, dims.height) <= 2160 && (
                <div className="ms-field">
                  <div className="ms-field-top">
                    <span>Anti-Aliasing Quality</span>
                  </div>
                  <button
                    type="button"
                    disabled={exportBusy}
                    className={`ms-toggle-chip ${supersample ? "is-on" : ""}`}
                    onClick={() => setSupersample((s) => !s)}
                  >
                    {supersample
                      ? "✓ 2× Supersampling (Cinema Sharp Edges)"
                      : "1× Native Resolution (Faster)"}
                  </button>
                </div>
              )}

              <div className="ms-export-summary">
                <div className="ms-export-row">
                  <span>Dimensions</span>
                  <strong>
                    {dims.width} × {dims.height} ({config.aspect})
                  </strong>
                </div>
                <div className="ms-export-row">
                  <span>Frame Sequence</span>
                  <strong>
                    {totalFrames} frames @ {config.fps} FPS ({config.durationSec}s)
                  </strong>
                </div>
                <div className="ms-export-row">
                  <span>Color / Alpha</span>
                  <strong>
                    {exportFormat === "mov_alpha" ||
                    (exportFormat === "gif" && config.transparentBg)
                      ? "Transparent RGBA"
                      : "Solid Broadcast RGB"}
                  </strong>
                </div>
              </div>

              {exportProgress && (
                <div className="ms-ffmpeg-card">
                  <div className="ms-progress-wrap">
                    <div className="ms-progress-track">
                      <div
                        className="ms-progress-fill"
                        style={{
                          width: `${Math.round(
                            (exportProgress.frame / Math.max(1, exportProgress.total)) * 100
                          )}%`,
                        }}
                      />
                    </div>
                    <div className="ms-progress-meta">
                      <span>{exportProgress.stage}</span>
                      <span>
                        {Math.round(
                          (exportProgress.frame / Math.max(1, exportProgress.total)) * 100
                        )}
                        %
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {exportError && (
                <div className="ms-recipe-box" role="alert">
                  <div className="ms-finding is-error">
                    <span>✕</span>
                    <span>{exportError}</span>
                  </div>
                </div>
              )}

              {lastExportResult && (
                <div className="ms-done-card">
                  <strong>
                    ✓ Exported {lastExportResult.frames_encoded} frames (
                    {(lastExportResult.bytes / (1024 * 1024)).toFixed(2)} MB in{" "}
                    {(lastExportResult.elapsed_ms / 1000).toFixed(1)}s)
                  </strong>
                  <div className="ms-done-path">{lastExportResult.output_path}</div>
                  <button
                    type="button"
                    className="ms-btn-ghost"
                    onClick={() =>
                      void invoke("motion_reveal_file", {
                        path: lastExportResult.output_path,
                      })
                    }
                  >
                    📂 Show in Windows Explorer
                  </button>
                </div>
              )}

              <div className="ms-btn-row">
                {exportBusy ? (
                  <button
                    type="button"
                    className="ms-btn-ghost"
                    onClick={handleCancelRender}
                  >
                    ✕ Cancel Video Render
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ms-btn-orange"
                    disabled={!ffmpegInfo?.installed || ffmpegInstalling}
                    onClick={() => void handleRenderVideo()}
                  >
                    🎬 Render &amp; Export {exportFormatLabel(exportFormat)}
                  </button>
                )}
              </div>

              <button
                type="button"
                className="ms-btn-ghost"
                disabled={exportBusy}
                onClick={triggerSnapshotPng}
              >
                📸 Snapshot Current Frame (.PNG {dims.width}×{dims.height})
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
