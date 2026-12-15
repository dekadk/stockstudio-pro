// =============================================================================
// StockStudio Pro — Motion Studio Core Contract (motlab `renderAt(t)` + cpp-3d-styles)
// =============================================================================

export type MotionDimension = "2d" | "3d"

export type MotionAspectId = "16:9" | "9:16" | "1:1"

export type MotionResolutionId = "720p" | "1080p" | "4k"

export type MotionExportFormat = "mp4" | "mov" | "mov_alpha" | "gif"

export type MotionParamControl =
  | {
      key: string
      label: string
      type: "number"
      default: number
      min: number
      max: number
      step?: number
    }
  | {
      key: string
      label: string
      type: "color"
      default: string
    }
  | {
      key: string
      label: string
      type: "text"
      default: string
    }
  | {
      key: string
      label: string
      type: "boolean"
      default: boolean
    }

export type MotionParamValues = Record<string, number | string | boolean>

/**
 * Structured cinematic recipe metadata adapted from `petergpt/cpp-3d-styles`.
 */
export interface Cpp3dStyleRecipe {
  id: string
  number?: number
  style: string
  collection: string
  mood: string
  scale?: string
  camera: string
  movement: string
  light: string
  signature?: string
  form: string
  surface: string
  optics: string
  timing: string
  mechanism?: string
  referenceAction?: string
  qualityCheck?: string
  avoidBypass?: string
  brightness?: number
  tileUrl?: string
  palette: string[]
}

export interface MotionProjectConfig {
  aspect: MotionAspectId
  resolution: MotionResolutionId
  fps: 24 | 30 | 60
  durationSec: number
  seamlessLoop: boolean
  transparentBg: boolean
}

export interface MotionCharacterPreset {
  id: string
  dimension: MotionDimension
  badge: string
  name: string
  description: string
  recommendedExport: MotionExportFormat
  defaultConfig: MotionProjectConfig
  recipe3d?: Cpp3dStyleRecipe
  promptHint: string
  starterCode: string
}

export interface MotionCheckFinding {
  level: "pass" | "warn" | "error"
  message: string
}

export interface MotionCheckReport {
  ok: boolean
  sampledFrames: number
  movingRatio: number
  loopDeltaPercent: number | null
  findings: MotionCheckFinding[]
}

export interface MotionAnnotationNote {
  id: string
  timeSec: number
  xNorm: number
  yNorm: number
  note: string
}

export function resolveCanvasDimensions(
  aspect: MotionAspectId,
  resolution: MotionResolutionId
): { width: number; height: number } {
  const baseShort =
    resolution === "4k" ? 2160 : resolution === "1080p" ? 1080 : 720
  if (aspect === "1:1") {
    return { width: baseShort, height: baseShort }
  }
  const baseLong = Math.round((baseShort * 16) / 9)
  return aspect === "16:9"
    ? { width: baseLong, height: baseShort }
    : { width: baseShort, height: baseLong }
}

// -----------------------------------------------------------------------------
// Parent <-> Isolated Sandbox Iframe PostMessage Protocol
// -----------------------------------------------------------------------------

export type ParentToSandboxMessage =
  | {
      type: "MOTION_PING"
    }
  | {
      type: "MOTION_LOAD_SCENE"
      requestId: string
      dimension: MotionDimension
      code: string
      width: number
      height: number
      fps: number
      durationSec: number
      seamlessLoop: boolean
      transparentBg: boolean
      params: MotionParamValues
      referenceImageDataUrl: string | null
    }
  | {
      type: "MOTION_UPDATE_PARAMS"
      params: MotionParamValues
      transparentBg: boolean
      durationSec: number
      fps: number
      seamlessLoop: boolean
    }
  | {
      type: "MOTION_SEEK"
      timeSec: number
      playing: boolean
    }
  | {
      type: "MOTION_PLAY_STATE"
      playing: boolean
      timeSec?: number
    }
  | {
      type: "MOTION_RUN_CHECK"
      requestId: string
      samples?: number
    }
  | {
      type: "MOTION_CAPTURE_FRAME"
      requestId: string
      frameIndex: number
      timeSec: number
      supersample?: boolean
      mimeType?: "image/png" | "image/webp"
    }

export type SandboxToParentMessage =
  | {
      type: "MOTION_SANDBOX_READY"
    }
  | {
      type: "MOTION_SCENE_LOADED"
      requestId: string
      ok: boolean
      error?: string
      discoveredParams: MotionParamControl[]
    }
  | {
      type: "MOTION_TIME_TICK"
      timeSec: number
      frameIndex: number
    }
  | {
      type: "MOTION_RUNTIME_ERROR"
      error: string
    }
  | {
      type: "MOTION_CHECK_RESULT"
      requestId: string
      report: MotionCheckReport
    }
  | {
      type: "MOTION_FRAME_CAPTURED"
      requestId: string
      frameIndex: number
      ok: boolean
      dataUrl?: string
      error?: string
    }
