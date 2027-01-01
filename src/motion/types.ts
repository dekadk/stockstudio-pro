// =============================================================================
// StockStudio Pro — Motion Studio v2 Core Contract (`renderAt(t)` Engine)
// =============================================================================

export type MotionDimension = "2d" | "3d"

export type MotionAspectId = "16:9" | "9:16" | "1:1"

export type MotionResolutionId = "720p" | "1080p" | "4k"

export type MotionExportFormat = "mp4" | "mov" | "mov_alpha" | "gif"

export type MotionBackdropMode = "dark" | "checkerboard" | "light"

export type MotionAnnotationTool = "none" | "pin" | "box" | "pencil"

export type MotionLayerKind = "background" | "hero" | "text" | "fx"

export interface MotionLayerBoundsNorm {
  x: number
  y: number
  w: number
  h: number
}

export interface MotionLayerDescriptor {
  id: string
  label: string
  kind: MotionLayerKind
  lockedByDefault?: boolean
  boundsNorm?: MotionLayerBoundsNorm | null
}

export interface MotionLayerOverride {
  dxNorm?: number
  dyNorm?: number
  visible?: boolean
  locked?: boolean
  inSec?: number
  outSec?: number
}

export type MotionLayerOverridesMap = Record<string, MotionLayerOverride>

const DEFAULT_LAYER_KIND_RANK: Record<MotionLayerKind, number> = {
  background: 0,
  hero: 1,
  fx: 2,
  text: 3,
}

/**
 * Deterministic bottom-to-top layer Z-order resolver shared by both the
 * multi-track Timeline UI and the 2D/3D sandbox compositor.
 * - Index 0 = bottom Track 1 (rendered first / behind)
 * - Last index = top Track N (rendered last / in front)
 */
export function resolveBottomToTopLayerOrder<
  T extends { id: string; kind: MotionLayerKind }
>(layers: T[], customBottomToTop?: string[]): T[] {
  if (layers.length <= 1) return [...layers]

  const naturalSorted = layers
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const rankDiff =
        DEFAULT_LAYER_KIND_RANK[a.item.kind] -
        DEFAULT_LAYER_KIND_RANK[b.item.kind]
      if (rankDiff !== 0) return rankDiff
      return a.idx - b.idx
    })
    .map((e) => e.item)

  if (!customBottomToTop || customBottomToTop.length === 0) {
    return naturalSorted
  }

  const byId = new Map<string, T>()
  for (const l of layers) byId.set(l.id, l)

  const seen = new Set<string>()
  const result: T[] = []
  for (const id of customBottomToTop) {
    if (seen.has(id)) continue
    const item = byId.get(id)
    if (item) {
      result.push(item)
      seen.add(id)
    }
  }

  // Insert any newly discovered layer not yet in customBottomToTop at its default kind slot
  for (const extra of naturalSorted) {
    if (seen.has(extra.id)) continue
    seen.add(extra.id)
    const extraRank = DEFAULT_LAYER_KIND_RANK[extra.kind]
    if (extra.kind === "background") {
      result.unshift(extra)
    } else if (extra.kind === "text") {
      result.push(extra)
    } else {
      let insertAt = result.length
      for (let i = 0; i < result.length; i++) {
        if (DEFAULT_LAYER_KIND_RANK[result[i].kind] > extraRank) {
          insertAt = i
          break
        }
      }
      result.splice(insertAt, 0, extra)
    }
  }

  return result
}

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

export interface MotionProjectConfig {
  aspect: MotionAspectId
  resolution: MotionResolutionId
  fps: 24 | 30 | 60
  durationSec: number
  seamlessLoop: boolean
  transparentBg: boolean
}

export interface MotionPreviewableSpec {
  id: string
  dimension: MotionDimension
  starterCode: string
  defaultConfig: {
    durationSec: number
    fps: number
    transparentBg: boolean
  }
}

/**
 * Modular Style Registry Entry (used by the Style dropdown + `[⊞]` Preview Pop-up).
 * Ready to be expanded with the final curated style collection in Phase 3.
 */
export type MotionStyleCategory =
  | "Auto"
  | "2D Motion"
  | "3D & Shader"
  | "Retro & Craft"

export interface MotionStyleDefinition {
  id: string
  name: string
  category: MotionStyleCategory
  enginePreference: "auto" | MotionDimension
  summary: string
  tags: string[]
  styleDirective: string
  previewSpec: MotionPreviewableSpec
}

export interface MotionRefVisualMeta {
  width: number
  height: number
  aspectLabel: string
  hasAlphaTransparency: boolean
  dominantPalette: string[]
}

export type MotionRefAssetMode = "animate_artwork" | "style_reference"

export interface MotionRefAsset {
  id: string
  name: string
  dataUrl: string
  visualMeta?: MotionRefVisualMeta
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

/**
 * Visual frame annotation:
 * - `pin`: single point marker `(xNorm, yNorm)`
 * - `box`: rectangular region `(xNorm, yNorm, wNorm, hNorm)`
 * - `pencil`: freehand directional stroke (`points` from start -> arrow head)
 */
export interface MotionAnnotationNote {
  id: string
  kind: "pin" | "box" | "pencil"
  timeSec: number
  xNorm: number
  yNorm: number
  wNorm?: number
  hNorm?: number
  points?: Array<{ x: number; y: number }>
  note: string
}

/**
 * Non-destructive version history (`v1`, `v2`, `v3`... side-by-side).
 */
export interface MotionCutVersion {
  id: string
  versionNumber: number
  createdAt: number
  briefSummary: string
  styleId: string
  resolvedStyleId?: string
  dimension: MotionDimension
  code: string
  paramValues: MotionParamValues
  layerOverrides?: MotionLayerOverridesMap
  layerOrder?: string[]
  checkReport: MotionCheckReport | null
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
      layerOverrides?: MotionLayerOverridesMap
      layerOrder?: string[]
      referenceImageDataUrl: string | null
      referenceAssets?: MotionRefAsset[]
      autoRunCheck?: boolean
    }
  | {
      type: "MOTION_UPDATE_PARAMS"
      params: MotionParamValues
      layerOverrides?: MotionLayerOverridesMap
      layerOrder?: string[]
      transparentBg: boolean
      durationSec: number
      fps: number
      seamlessLoop: boolean
    }
  | {
      type: "MOTION_UPDATE_LAYERS"
      layerOverrides: MotionLayerOverridesMap
      layerOrder?: string[]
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
      durationSec?: number
      fps?: number
      supersample?: boolean
      opaqueBg?: boolean
      mimeType?: "image/png" | "image/webp"
    }
  | {
      type: "MOTION_WEBCODECS_ENCODE"
      requestId: string
      width: number
      height: number
      fps: number
      durationSec: number
      totalFrames: number
      supersample: boolean
      opaqueBg: boolean
    }
  | {
      type: "MOTION_WEBCODECS_ABORT"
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
      discoveredLayers?: MotionLayerDescriptor[]
      autoCheckReport?: MotionCheckReport
    }
  | {
      type: "MOTION_LAYERS_SNAPSHOT"
      layers: MotionLayerDescriptor[]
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
  | {
      type: "MOTION_WEBCODECS_PROGRESS"
      requestId: string
      frame: number
      totalFrames: number
      encoderMode: "hardware" | "software"
    }
  | {
      type: "MOTION_WEBCODECS_DONE"
      requestId: string
      ok: boolean
      containerBuffer?: ArrayBuffer
      containerFormat?: "mp4" | "annexb"
      fullRange?: boolean
      encoderMode?: "hardware" | "software"
      error?: string
    }
