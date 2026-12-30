// =============================================================================
// StockStudio Pro — Isolated Motion Sandbox Runtime (`motion-sandbox.html`)
//
// Executes deterministic `renderAt(t, api)` scenes in 2D Canvas or 3D WebGL2
// (Three.js + GLSL), runs automated Motion Check frame-by-frame motion QA,
// and captures 2x SSAA frames for deterministic export.
// =============================================================================

import * as THREE from "three"
import {
  resolveBottomToTopLayerOrder,
  type MotionCheckFinding,
  type MotionCheckReport,
  type MotionDimension,
  type MotionLayerBoundsNorm,
  type MotionLayerDescriptor,
  type MotionLayerKind,
  type MotionLayerOverride,
  type MotionLayerOverridesMap,
  type MotionParamControl,
  type MotionParamValues,
  type MotionRefAsset,
  type ParentToSandboxMessage,
  type SandboxToParentMessage,
} from "./types"
import { buildFullscreenFragment, createRealismKit } from "./fx"

// Scrub any Tauri IPC globals before any dynamic scene module runs
try {
  const g = globalThis as unknown as Record<string, unknown>
  delete g.__TAURI__
  delete g.__TAURI_INTERNALS__
  delete g.__TAURI_IPC__
} catch {
  // Ignore non-configurable properties
}

// -----------------------------------------------------------------------------
// Three.js compatibility layer for Web AI generated code
// -----------------------------------------------------------------------------
function buildThreeCompat(): Record<string, unknown> {
  const compat: Record<string, unknown> = { ...(THREE as unknown as Record<string, unknown>) }
  for (const key of Object.keys(compat)) {
    if (key.endsWith("Geometry") && key !== "BufferGeometry") {
      const legacy = `${key.slice(0, -8)}BufferGeometry`
      if (compat[legacy] === undefined) compat[legacy] = compat[key]
    }
  }
  if (compat.sRGBEncoding === undefined) compat.sRGBEncoding = 3001
  if (compat.LinearEncoding === undefined) compat.LinearEncoding = 3000

  if (compat.RoundedBoxGeometry === undefined) {
    class RoundedBoxGeometryCompat extends THREE.BoxGeometry {
      constructor(w = 1, h = 1, d = 1, segments = 4, radius = 0.1) {
        const s = Math.max(1, Math.floor(segments)) * 2
        super(w, h, d, s, s, s)
        const r = Math.max(0, Math.min(radius, Math.min(w, h, d) / 2))
        const pos = this.attributes.position as THREE.BufferAttribute
        const inner = new THREE.Vector3(w / 2 - r, h / 2 - r, d / 2 - r)
        const negInner = inner.clone().negate()
        const v = new THREE.Vector3()
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i)
          const c = v.clone().clamp(negInner, inner)
          const dir = v.clone().sub(c)
          if (dir.lengthSq() > 0) {
            dir.normalize().multiplyScalar(r)
            v.copy(c).add(dir)
          }
          pos.setXYZ(i, v.x, v.y, v.z)
        }
        this.computeVertexNormals()
      }
    }
    compat.RoundedBoxGeometry = RoundedBoxGeometryCompat
  }
  return compat
}

const THREE_COMPAT = buildThreeCompat()
;(globalThis as unknown as Record<string, unknown>).THREE = THREE_COMPAT

function postToParent(msg: SandboxToParentMessage, transfer?: Transferable[]) {
  if (transfer && transfer.length > 0) {
    window.parent.postMessage(msg, "*", transfer)
  } else {
    window.parent.postMessage(msg, "*")
  }
}

// -----------------------------------------------------------------------------
// Deterministic Procedural Math, Easing & Noise toolkit
// -----------------------------------------------------------------------------

function fract(x: number): number {
  return x - Math.floor(x)
}

function hash3(x: number, y: number, z: number): number {
  const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123
  return fract(h)
}

function hash2(x: number, y: number): number {
  return hash3(x, y, 0.5)
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0 || 1e-6), 0, 1)
  return t * t * (3 - 2 * t)
}

function remap(v: number, inMin: number, inMax: number, outMin: number, outMax: number): number {
  const t = clamp((v - inMin) / (inMax - inMin || 1e-6), 0, 1)
  return lerp(outMin, outMax, t)
}

function easeOutCubic(x: number): number {
  const t = clamp(x, 0, 1)
  return 1 - Math.pow(1 - t, 3)
}

function easeInOutCubic(x: number): number {
  const t = clamp(x, 0, 1)
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

function easeOutQuint(x: number): number {
  const t = clamp(x, 0, 1)
  return 1 - Math.pow(1 - t, 5)
}

function easeInOutQuint(x: number): number {
  const t = clamp(x, 0, 1)
  return t < 0.5 ? 16 * t * t * t * t * t : 1 - Math.pow(-2 * t + 2, 5) / 2
}

function easeOutBack(x: number): number {
  const t = clamp(x, 0, 1)
  const c1 = 1.70158
  const c3 = c1 + 1
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2)
}

function spring(x: number, damping = 6, freq = 10): number {
  const t = clamp(x, 0, 1)
  return 1 - Math.exp(-damping * t) * Math.cos(freq * t)
}

function noise3D(x: number, y: number, z: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const iz = Math.floor(z)
  const fx = x - ix
  const fy = y - iy
  const fz = z - iz
  const ux = fx * fx * (3 - 2 * fx)
  const uy = fy * fy * (3 - 2 * fy)
  const uz = fz * fz * (3 - 2 * fz)

  const n000 = hash3(ix, iy, iz)
  const n100 = hash3(ix + 1, iy, iz)
  const n010 = hash3(ix, iy + 1, iz)
  const n110 = hash3(ix + 1, iy + 1, iz)
  const n001 = hash3(ix, iy, iz + 1)
  const n101 = hash3(ix + 1, iy, iz + 1)
  const n011 = hash3(ix, iy + 1, iz + 1)
  const n111 = hash3(ix + 1, iy + 1, iz + 1)

  const nx00 = lerp(n000, n100, ux)
  const nx10 = lerp(n010, n110, ux)
  const nx01 = lerp(n001, n101, ux)
  const nx11 = lerp(n011, n111, ux)
  const nxy0 = lerp(nx00, nx10, uy)
  const nxy1 = lerp(nx01, nx11, uy)
  return lerp(nxy0, nxy1, uz) * 2 - 1
}

function noise2D(x: number, y: number): number {
  return noise3D(x, y, 0)
}

function fbm3D(x: number, y: number, z: number, octaves = 4): number {
  let value = 0
  let amp = 0.5
  let freq = 1
  for (let i = 0; i < octaves; i++) {
    value += amp * noise3D(x * freq, y * freq, z * freq)
    freq *= 2.02
    amp *= 0.5
  }
  return value
}

const MATH_HELPERS = {
  clamp,
  lerp,
  smoothstep,
  remap,
  easeOutCubic,
  easeInOutCubic,
  easeOutQuint,
  easeInOutQuint,
  easeOutBack,
  spring,
  hash2,
  hash3,
  noise2D,
  noise3D,
  fbm3D,
}

// -----------------------------------------------------------------------------
// Active Scene Runtime State
// -----------------------------------------------------------------------------

interface CompiledSceneModule {
  params: MotionParamControl[]
  setup?: (api: Record<string, unknown>) => unknown
  renderAt: (t: number, api: Record<string, unknown>) => void
}

let stageCanvas = document.getElementById("stage-canvas") as HTMLCanvasElement
let activeDimension: MotionDimension = "2d"
let canvasWidth = 1920
let canvasHeight = 1080
let fps = 30
let durationSec = 6
let seamlessLoop = true
let transparentBg = false
let paramValues: MotionParamValues = {}

let ctx2d: CanvasRenderingContext2D | null = null
let glRenderer: THREE.WebGLRenderer | null = null
let glScene: THREE.Scene | null = null
let glCamera: THREE.PerspectiveCamera | null = null
let glEnvRenderTarget: THREE.WebGLRenderTarget | null = null
let userState: unknown = undefined

let refImageEls: HTMLImageElement[] = []
let refTextures: THREE.Texture[] = []
let refAssetNames: string[] = []
// Same images for custom shaders, sampled as raw sRGB so colours match the upload
let refShaderTextures: THREE.Texture[] = []

const realism = createRealismKit()
let sceneRendering = false

let activeModule: CompiledSceneModule | null = null
let isPlaying = true
let currentTimeSec = 0
let lastPerfNow = 0
let lastReportedTickMs = 0
let activeBlobUrl: string | null = null

// Semantic Layer Engine State (2D + 3D Whole-Object Drag & Timeline Overrides)
interface SsLayerMeta3d {
  id: string
  label: string
  kind: MotionLayerKind
  lockedByDefault: boolean
  isClipSpace?: boolean
}

interface Frame2dLayerEntry {
  id: string
  label: string
  kind: MotionLayerKind
  lockedByDefault: boolean
  minX: number
  minY: number
  maxX: number
  maxY: number
  hasBounds: boolean
}

const knownSceneLayersOrder: string[] = []
const knownSceneLayersMeta = new Map<
  string,
  { id: string; label: string; kind: MotionLayerKind; lockedByDefault: boolean }
>()

function mergeWithKnownSceneLayers(
  frameDescriptors: MotionLayerDescriptor[]
): MotionLayerDescriptor[] {
  const liveById = new Map<string, MotionLayerDescriptor>()
  for (const d of frameDescriptors) {
    liveById.set(d.id, d)
    if (!knownSceneLayersMeta.has(d.id)) {
      knownSceneLayersMeta.set(d.id, {
        id: d.id,
        label: d.label,
        kind: d.kind,
        lockedByDefault: Boolean(d.lockedByDefault),
      })
      knownSceneLayersOrder.push(d.id)
    } else {
      const existing = knownSceneLayersMeta.get(d.id)!
      if (d.label && d.label !== existing.label) {
        existing.label = d.label
      }
    }
  }
  return knownSceneLayersOrder.map((id) => {
    const live = liveById.get(id)
    if (live) return live
    const meta = knownSceneLayersMeta.get(id)!
    return {
      id: meta.id,
      label: meta.label,
      kind: meta.kind,
      lockedByDefault: meta.lockedByDefault,
      boundsNorm: null,
    }
  })
}

let layerOverrides: MotionLayerOverridesMap = {}
let layerOrder: string[] = []
let latestLayerDescriptors: MotionLayerDescriptor[] = []
let lastLayersReportMs = 0
let inInternalPostFx = false
let inCompositorBlit = false
let currentExplicit2dLayerId: string | null = null
let currentRenderTimeSec = 0
let currentRenderSafeDur = 6
let currentScaleFactor = 1

const offscreen2dPool = new Map<
  string,
  { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }
>()
const active2dCompositorOrder: string[] = []
let postFx2dDirty = false

function is2dCompositorActive(): boolean {
  return activeDimension === "2d" && layerOrder.length > 0
}

function getOffscreen2dLayerCtx(layerId: string): CanvasRenderingContext2D {
  let entry = offscreen2dPool.get(layerId)
  if (!entry) {
    const canvas = document.createElement("canvas")
    canvas.width = stageCanvas.width
    canvas.height = stageCanvas.height
    const ctx = canvas.getContext("2d", { alpha: true })!
    entry = { canvas, ctx }
    offscreen2dPool.set(layerId, entry)
  } else if (
    entry.canvas.width !== stageCanvas.width ||
    entry.canvas.height !== stageCanvas.height
  ) {
    entry.canvas.width = stageCanvas.width
    entry.canvas.height = stageCanvas.height
  }

  if (layerId === "__postfx__") {
    if (!postFx2dDirty) {
      entry.ctx.save()
      entry.ctx.setTransform(1, 0, 0, 1, 0, 0)
      entry.ctx.clearRect(0, 0, entry.canvas.width, entry.canvas.height)
      entry.ctx.restore()
      postFx2dDirty = true
    }
  } else if (!active2dCompositorOrder.includes(layerId)) {
    entry.ctx.save()
    entry.ctx.setTransform(1, 0, 0, 1, 0, 0)
    entry.ctx.clearRect(0, 0, entry.canvas.width, entry.canvas.height)
    entry.ctx.restore()
    active2dCompositorOrder.push(layerId)
  }

  return entry.ctx
}

function sync2dDrawState(
  src: CanvasRenderingContext2D,
  dst: CanvasRenderingContext2D,
  alphaMul: number,
  dxPx: number,
  dyPx: number
) {
  const m = src.getTransform()
  dst.setTransform(m.a, m.b, m.c, m.d, m.e + dxPx, m.f + dyPx)
  dst.globalAlpha = clamp(src.globalAlpha * alphaMul, 0, 1)
  dst.globalCompositeOperation = src.globalCompositeOperation
  dst.fillStyle = src.fillStyle
  dst.strokeStyle = src.strokeStyle
  dst.lineWidth = src.lineWidth
  dst.lineCap = src.lineCap
  dst.lineJoin = src.lineJoin
  dst.miterLimit = src.miterLimit
  dst.lineDashOffset = src.lineDashOffset
  dst.setLineDash(src.getLineDash())
  dst.shadowColor = src.shadowColor
  dst.shadowBlur = src.shadowBlur
  dst.shadowOffsetX = src.shadowOffsetX
  dst.shadowOffsetY = src.shadowOffsetY
  dst.font = src.font
  dst.textAlign = src.textAlign
  dst.textBaseline = src.textBaseline
  dst.direction = src.direction
  dst.filter = src.filter
  dst.imageSmoothingEnabled = src.imageSmoothingEnabled
  dst.imageSmoothingQuality = src.imageSmoothingQuality
}

const explicit3dLayers = new Map<
  string,
  { group: THREE.Group; label: string; kind: MotionLayerKind; lockedByDefault: boolean }
>()
const auto3dLayerCache = new WeakMap<THREE.Object3D, SsLayerMeta3d>()

const frame2dLayersOrder: string[] = []
const frame2dLayersMeta = new Map<string, Frame2dLayerEntry>()
let autoTextCounter = 0
let lastTextKey = ""
let lastTextLayerId = ""
let lastTextBounds: MotionLayerBoundsNorm | null = null

function sanitizeLayerId(raw: string): string {
  const clean = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return clean || "layer"
}

function computeLayerTimeAlpha(
  tSec: number,
  safeDur: number,
  override?: MotionLayerOverride
): number {
  if (override?.visible === false) return 0
  const inSec =
    typeof override?.inSec === "number" ? clamp(override.inSec, 0, safeDur) : 0
  const outSec =
    typeof override?.outSec === "number"
      ? clamp(override.outSec, 0, safeDur)
      : safeDur
  if (outSec <= inSec + 0.001) return 0
  if (inSec <= 0.001 && outSec >= safeDur - 0.001) return 1
  if (tSec < inSec || tSec > outSec) return 0

  const fade = Math.min(0.2, (outSec - inSec) * 0.25)
  let alpha = 1
  if (inSec > 0.001 && tSec - inSec < fade) {
    alpha *= smoothstep(0, fade, tSec - inSec)
  }
  if (outSec < safeDur - 0.001 && outSec - tSec < fade) {
    alpha *= smoothstep(0, fade, outSec - tSec)
  }
  return clamp(alpha, 0, 1)
}

function ensureFrame2dLayer(
  id: string,
  label: string,
  kind: MotionLayerKind,
  lockedByDefault: boolean
): Frame2dLayerEntry {
  let entry = frame2dLayersMeta.get(id)
  if (!entry) {
    entry = {
      id,
      label,
      kind,
      lockedByDefault,
      minX: Infinity,
      minY: Infinity,
      maxX: -Infinity,
      maxY: -Infinity,
      hasBounds: false,
    }
    frame2dLayersMeta.set(id, entry)
    frame2dLayersOrder.push(id)
  }
  return entry
}

function expandFrame2dLayerBounds(
  entry: Frame2dLayerEntry,
  x0: number,
  y0: number,
  x1: number,
  y1: number
) {
  if (
    !Number.isFinite(x0) ||
    !Number.isFinite(y0) ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y1)
  ) {
    return
  }
  entry.minX = Math.min(entry.minX, x0, x1)
  entry.minY = Math.min(entry.minY, y0, y1)
  entry.maxX = Math.max(entry.maxX, x0, x1)
  entry.maxY = Math.max(entry.maxY, y0, y1)
  entry.hasBounds = true
}

function buildDescriptorsFromFrame2d(): MotionLayerDescriptor[] {
  const out: MotionLayerDescriptor[] = []
  for (const id of frame2dLayersOrder) {
    const entry = frame2dLayersMeta.get(id)
    if (!entry) continue
    let boundsNorm: MotionLayerBoundsNorm | null = null
    if (entry.hasBounds) {
      const x = clamp(entry.minX, 0, 1)
      const y = clamp(entry.minY, 0, 1)
      const x2 = clamp(entry.maxX, 0, 1)
      const y2 = clamp(entry.maxY, 0, 1)
      if (x2 > x + 0.002 && y2 > y + 0.002) {
        boundsNorm = {
          x,
          y,
          w: Math.max(0.03, x2 - x),
          h: Math.max(0.03, y2 - y),
        }
      }
    }
    out.push({
      id: entry.id,
      label: entry.label,
      kind: entry.kind,
      lockedByDefault: entry.lockedByDefault,
      boundsNorm,
    })
  }
  return out
}

function parseFontPx(fontStr: string): number {
  const m = /(\d+(?:\.\d+)?)px/i.exec(fontStr || "")
  if (m) return Math.max(6, Number(m[1]))
  return 24
}

function mapPointByTransform(
  m: DOMMatrix,
  px: number,
  py: number
): { x: number; y: number } {
  return {
    x: m.a * px + m.c * py + m.e,
    y: m.b * px + m.d * py + m.f,
  }
}

function rectToNormBounds(
  m: DOMMatrix,
  x: number,
  y: number,
  w: number,
  h: number
): { minX: number; minY: number; maxX: number; maxY: number } {
  const denomW = Math.max(1, canvasWidth * currentScaleFactor)
  const denomH = Math.max(1, canvasHeight * currentScaleFactor)
  const p1 = mapPointByTransform(m, x, y)
  const p2 = mapPointByTransform(m, x + w, y)
  const p3 = mapPointByTransform(m, x, y + h)
  const p4 = mapPointByTransform(m, x + w, y + h)
  return {
    minX: Math.min(p1.x, p2.x, p3.x, p4.x) / denomW,
    minY: Math.min(p1.y, p2.y, p3.y, p4.y) / denomH,
    maxX: Math.max(p1.x, p2.x, p3.x, p4.x) / denomW,
    maxY: Math.max(p1.y, p2.y, p3.y, p4.y) / denomH,
  }
}

function instrument2dContext(ctx: CanvasRenderingContext2D) {
  const origSave = ctx.save.bind(ctx)
  const origRestore = ctx.restore.bind(ctx)
  const origClip = ctx.clip.bind(ctx)
  const origClearRect = ctx.clearRect.bind(ctx)
  const origBeginPath = ctx.beginPath.bind(ctx)
  const origClosePath = ctx.closePath.bind(ctx)
  const origMoveTo = ctx.moveTo.bind(ctx)
  const origLineTo = ctx.lineTo.bind(ctx)
  const origQuadraticCurveTo = ctx.quadraticCurveTo.bind(ctx)
  const origBezierCurveTo = ctx.bezierCurveTo.bind(ctx)
  const origRect = ctx.rect.bind(ctx)
  const origRoundRect =
    typeof ctx.roundRect === "function" ? ctx.roundRect.bind(ctx) : null
  const origArc = ctx.arc.bind(ctx)
  const origArcTo = ctx.arcTo.bind(ctx)
  const origEllipse = ctx.ellipse.bind(ctx)
  const origFill = ctx.fill.bind(ctx)
  const origStroke = ctx.stroke.bind(ctx)
  const origFillRect = ctx.fillRect.bind(ctx)
  const origStrokeRect = ctx.strokeRect.bind(ctx)
  const origDrawImage = ctx.drawImage.bind(ctx)
  const origFillText = ctx.fillText.bind(ctx)
  const origStrokeText = ctx.strokeText.bind(ctx)

  type PathOp = (target: CanvasRenderingContext2D, dxPx: number, dyPx: number) => void
  type ClipEntry =
    | { kind: "ops"; ops: PathOp[]; rule?: CanvasFillRule }
    | { kind: "path2d"; path: Path2D; matrix: DOMMatrix; rule?: CanvasFillRule }

  let pathOps: PathOp[] = []
  let clipStack: ClipEntry[][] = [[]]

  const pushPathOp = (
    fn: (target: CanvasRenderingContext2D) => void
  ) => {
    const m = ctx.getTransform()
    pathOps.push((target, dxPx, dyPx) => {
      target.setTransform(m.a, m.b, m.c, m.d, m.e + dxPx, m.f + dyPx)
      fn(target)
    })
  }

  const applyClipStack = (
    target: CanvasRenderingContext2D,
    dxPx: number,
    dyPx: number
  ) => {
    const activeClips = clipStack[clipStack.length - 1]
    if (!activeClips || activeClips.length === 0) return
    for (const c of activeClips) {
      if (c.kind === "path2d") {
        target.setTransform(
          c.matrix.a,
          c.matrix.b,
          c.matrix.c,
          c.matrix.d,
          c.matrix.e + dxPx,
          c.matrix.f + dyPx
        )
        if (c.rule) target.clip(c.path, c.rule)
        else target.clip(c.path)
      } else {
        target.beginPath()
        for (const op of c.ops) op(target, dxPx, dyPx)
        if (c.rule) target.clip(c.rule)
        else target.clip()
      }
    }
  }

  const runOnLayerCanvas = (
    layerId: string,
    alphaMul: number,
    dxPx: number,
    dyPx: number,
    drawOnTarget: (target: CanvasRenderingContext2D) => void
  ) => {
    const lctx = getOffscreen2dLayerCtx(layerId)
    lctx.save()
    try {
      applyClipStack(lctx, dxPx, dyPx)
      sync2dDrawState(ctx, lctx, alphaMul, dxPx, dyPx)
      drawOnTarget(lctx)
    } finally {
      lctx.restore()
    }
  }

  ctx.save = () => {
    const top = clipStack[clipStack.length - 1] || []
    clipStack.push(top.slice())
    origSave()
  }

  ctx.restore = () => {
    if (clipStack.length > 1) clipStack.pop()
    origRestore()
  }

  ctx.clip = ((...args: unknown[]) => {
    if (clipStack.length === 0) clipStack.push([])
    const currentClips = clipStack[clipStack.length - 1]
    if (args[0] instanceof Path2D) {
      currentClips.push({
        kind: "path2d",
        path: args[0],
        matrix: ctx.getTransform(),
        rule: args[1] as CanvasFillRule | undefined,
      })
    } else if (pathOps.length > 0) {
      currentClips.push({
        kind: "ops",
        ops: pathOps.slice(),
        rule: args[0] as CanvasFillRule | undefined,
      })
    }
    return (origClip as (...a: unknown[]) => void)(...args)
  }) as CanvasRenderingContext2D["clip"]

  ctx.clearRect = (x: number, y: number, w: number, h: number) => {
    if (inCompositorBlit || !is2dCompositorActive()) {
      origClearRect(x, y, w, h)
      return
    }
    if (currentExplicit2dLayerId) {
      runOnLayerCanvas(currentExplicit2dLayerId, 1, 0, 0, (t) =>
        t.clearRect(x, y, w, h)
      )
    } else if (w >= canvasWidth * 0.85 && h >= canvasHeight * 0.85) {
      for (const id of active2dCompositorOrder) {
        const entry = offscreen2dPool.get(id)
        if (!entry) continue
        entry.ctx.save()
        entry.ctx.setTransform(1, 0, 0, 1, 0, 0)
        entry.ctx.clearRect(0, 0, entry.canvas.width, entry.canvas.height)
        entry.ctx.restore()
      }
      if (postFx2dDirty) {
        const pfx = offscreen2dPool.get("__postfx__")
        if (pfx) {
          pfx.ctx.save()
          pfx.ctx.setTransform(1, 0, 0, 1, 0, 0)
          pfx.ctx.clearRect(0, 0, pfx.canvas.width, pfx.canvas.height)
          pfx.ctx.restore()
        }
      }
    }
    origClearRect(x, y, w, h)
  }

  const pathBox = {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    empty: true,
  }

  const resetPathBox = () => {
    pathBox.minX = Infinity
    pathBox.minY = Infinity
    pathBox.maxX = -Infinity
    pathBox.maxY = -Infinity
    pathBox.empty = true
    pathOps = []
  }

  const addPathPoint = (px: number, py: number) => {
    const m = ctx.getTransform()
    const pt = mapPointByTransform(m, px, py)
    const nx = pt.x / Math.max(1, canvasWidth * currentScaleFactor)
    const ny = pt.y / Math.max(1, canvasHeight * currentScaleFactor)
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return
    pathBox.minX = Math.min(pathBox.minX, nx)
    pathBox.minY = Math.min(pathBox.minY, ny)
    pathBox.maxX = Math.max(pathBox.maxX, nx)
    pathBox.maxY = Math.max(pathBox.maxY, ny)
    pathBox.empty = false
  }

  const addPathRect = (x: number, y: number, w: number, h: number) => {
    addPathPoint(x, y)
    addPathPoint(x + w, y)
    addPathPoint(x, y + h)
    addPathPoint(x + w, y + h)
  }

  const withScreenOffset = (
    layerId: string,
    drawCall: () => void,
    drawOnLayer?: (target: CanvasRenderingContext2D) => void
  ): boolean => {
    const ov = layerOverrides[layerId]
    const alpha = computeLayerTimeAlpha(currentRenderTimeSec, currentRenderSafeDur, ov)
    if (alpha <= 0.001) return false
    const dxPx = (ov?.dxNorm ?? 0) * canvasWidth * currentScaleFactor
    const dyPx = (ov?.dyNorm ?? 0) * canvasHeight * currentScaleFactor
    if (is2dCompositorActive() && drawOnLayer) {
      runOnLayerCanvas(layerId, alpha, dxPx, dyPx, drawOnLayer)
      return true
    }
    if (dxPx === 0 && dyPx === 0 && alpha >= 0.999) {
      drawCall()
      return true
    }
    const prevAlpha = ctx.globalAlpha
    const m = ctx.getTransform()
    ctx.globalAlpha = prevAlpha * alpha
    ctx.setTransform(m.a, m.b, m.c, m.d, m.e + dxPx, m.f + dyPx)
    try {
      drawCall()
    } finally {
      ctx.setTransform(m)
      ctx.globalAlpha = prevAlpha
    }
    return true
  }

  const shiftNormBounds = (
    layerId: string,
    b: { minX: number; minY: number; maxX: number; maxY: number }
  ) => {
    const ov = layerOverrides[layerId]
    const dx = ov?.dxNorm ?? 0
    const dy = ov?.dyNorm ?? 0
    return {
      minX: b.minX + dx,
      minY: b.minY + dy,
      maxX: b.maxX + dx,
      maxY: b.maxY + dy,
    }
  }

  const handleBoxDraw = (
    rawBounds: { minX: number; minY: number; maxX: number; maxY: number },
    drawCall: () => void,
    drawOnLayer?: (target: CanvasRenderingContext2D) => void
  ) => {
    if (inCompositorBlit) {
      drawCall()
      return
    }
    if (inInternalPostFx) {
      if (is2dCompositorActive() && drawOnLayer) {
        runOnLayerCanvas("__postfx__", 1, 0, 0, drawOnLayer)
      } else {
        drawCall()
      }
      return
    }
    if (currentExplicit2dLayerId) {
      const entry = frame2dLayersMeta.get(currentExplicit2dLayerId)
      if (entry) {
        const sb = shiftNormBounds(currentExplicit2dLayerId, rawBounds)
        expandFrame2dLayerBounds(entry, sb.minX, sb.minY, sb.maxX, sb.maxY)
      }
      if (is2dCompositorActive() && drawOnLayer) {
        // Explicit api.layer already applied CTM offset & alpha on ctx2d
        runOnLayerCanvas(currentExplicit2dLayerId, 1, 0, 0, drawOnLayer)
      } else {
        drawCall()
      }
      return
    }

    const wNorm = rawBounds.maxX - rawBounds.minX
    const hNorm = rawBounds.maxY - rawBounds.minY
    const isFullBg = wNorm >= 0.85 && hNorm >= 0.85
    if (isFullBg) {
      const entry = ensureFrame2dLayer("auto-bg-2d", "Background", "background", true)
      entry.minX = 0
      entry.minY = 0
      entry.maxX = 1
      entry.maxY = 1
      entry.hasBounds = true
      const alpha = computeLayerTimeAlpha(
        currentRenderTimeSec,
        currentRenderSafeDur,
        layerOverrides["auto-bg-2d"]
      )
      if (alpha > 0.001) {
        if (is2dCompositorActive() && drawOnLayer) {
          runOnLayerCanvas("auto-bg-2d", alpha, 0, 0, drawOnLayer)
        } else {
          const prevAlpha = ctx.globalAlpha
          ctx.globalAlpha = prevAlpha * alpha
          try {
            drawCall()
          } finally {
            ctx.globalAlpha = prevAlpha
          }
        }
      }
      return
    }

    const entry = ensureFrame2dLayer("auto-fg-2d", "Main Graphic", "hero", false)
    if (withScreenOffset("auto-fg-2d", drawCall, drawOnLayer)) {
      const sb = shiftNormBounds("auto-fg-2d", rawBounds)
      expandFrame2dLayerBounds(entry, sb.minX, sb.minY, sb.maxX, sb.maxY)
    }
  }

  ctx.beginPath = () => {
    resetPathBox()
    origBeginPath()
  }
  ctx.closePath = () => {
    pushPathOp((t) => t.closePath())
    origClosePath()
  }
  ctx.moveTo = (x, y) => {
    addPathPoint(x, y)
    pushPathOp((t) => t.moveTo(x, y))
    origMoveTo(x, y)
  }
  ctx.lineTo = (x, y) => {
    addPathPoint(x, y)
    pushPathOp((t) => t.lineTo(x, y))
    origLineTo(x, y)
  }
  ctx.quadraticCurveTo = (cpx, cpy, x, y) => {
    addPathPoint(cpx, cpy)
    addPathPoint(x, y)
    pushPathOp((t) => t.quadraticCurveTo(cpx, cpy, x, y))
    origQuadraticCurveTo(cpx, cpy, x, y)
  }
  ctx.bezierCurveTo = (cp1x, cp1y, cp2x, cp2y, x, y) => {
    addPathPoint(cp1x, cp1y)
    addPathPoint(cp2x, cp2y)
    addPathPoint(x, y)
    pushPathOp((t) => t.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x, y))
    origBezierCurveTo(cp1x, cp1y, cp2x, cp2y, x, y)
  }
  ctx.rect = (x, y, w, h) => {
    addPathRect(x, y, w, h)
    pushPathOp((t) => t.rect(x, y, w, h))
    origRect(x, y, w, h)
  }
  if (origRoundRect) {
    ctx.roundRect = ((x: number, y: number, w: number, h: number, radii?: number | DOMPointInit | Iterable<number | DOMPointInit>) => {
      addPathRect(x, y, w, h)
      pushPathOp((t) => {
        if (typeof t.roundRect === "function") {
          t.roundRect(x, y, w, h, radii as number)
        } else {
          t.rect(x, y, w, h)
        }
      })
      return origRoundRect(x, y, w, h, radii as number)
    }) as CanvasRenderingContext2D["roundRect"]
  }
  ctx.arc = (x, y, r, sa, ea, ccw) => {
    addPathRect(x - r, y - r, r * 2, r * 2)
    pushPathOp((t) => t.arc(x, y, r, sa, ea, ccw))
    origArc(x, y, r, sa, ea, ccw)
  }
  ctx.arcTo = (x1, y1, x2, y2, radius) => {
    addPathPoint(x1, y1)
    addPathPoint(x2, y2)
    pushPathOp((t) => t.arcTo(x1, y1, x2, y2, radius))
    origArcTo(x1, y1, x2, y2, radius)
  }
  ctx.ellipse = (x, y, rx, ry, rot, sa, ea, ccw) => {
    const rad = Math.max(rx, ry)
    addPathRect(x - rad, y - rad, rad * 2, rad * 2)
    pushPathOp((t) => t.ellipse(x, y, rx, ry, rot, sa, ea, ccw))
    origEllipse(x, y, rx, ry, rot, sa, ea, ccw)
  }

  const replayOpsAndInvoke = (
    target: CanvasRenderingContext2D,
    method: "fill" | "stroke",
    args: unknown[],
    dxPx: number,
    dyPx: number
  ) => {
    if (args[0] instanceof Path2D) {
      ;(target[method] as (...a: unknown[]) => void)(...args)
      return
    }
    const savedTransform = target.getTransform()
    target.beginPath()
    for (const op of pathOps) op(target, dxPx, dyPx)
    target.setTransform(savedTransform)
    ;(target[method] as (...a: unknown[]) => void)(...args)
  }

  ctx.fill = ((...args: unknown[]) => {
    const isPath2d = args[0] instanceof Path2D
    if (!isPath2d && pathBox.empty) {
      return (origFill as (...a: unknown[]) => void)(...args)
    }
    const snapshot = isPath2d
      ? { minX: 0.05, minY: 0.05, maxX: 0.95, maxY: 0.95 }
      : {
          minX: pathBox.minX,
          minY: pathBox.minY,
          maxX: pathBox.maxX,
          maxY: pathBox.maxY,
        }
    const drawOnTarget = (t: CanvasRenderingContext2D) => {
      const m = ctx.getTransform()
      const tm = t.getTransform()
      replayOpsAndInvoke(t, "fill", args, tm.e - m.e, tm.f - m.f)
    }
    handleBoxDraw(
      snapshot,
      () => (origFill as (...a: unknown[]) => void)(...args),
      drawOnTarget
    )
  }) as CanvasRenderingContext2D["fill"]

  ctx.stroke = ((...args: unknown[]) => {
    const isPath2d = args[0] instanceof Path2D
    if (!isPath2d && pathBox.empty) {
      return (origStroke as (...a: unknown[]) => void)(...args)
    }
    const snapshot = isPath2d
      ? { minX: 0.05, minY: 0.05, maxX: 0.95, maxY: 0.95 }
      : {
          minX: pathBox.minX,
          minY: pathBox.minY,
          maxX: pathBox.maxX,
          maxY: pathBox.maxY,
        }
    const drawOnTarget = (t: CanvasRenderingContext2D) => {
      const m = ctx.getTransform()
      const tm = t.getTransform()
      replayOpsAndInvoke(t, "stroke", args, tm.e - m.e, tm.f - m.f)
    }
    handleBoxDraw(
      snapshot,
      () => (origStroke as (...a: unknown[]) => void)(...args),
      drawOnTarget
    )
  }) as CanvasRenderingContext2D["stroke"]

  ctx.fillRect = (x, y, w, h) => {
    const b = rectToNormBounds(ctx.getTransform(), x, y, w, h)
    handleBoxDraw(
      b,
      () => origFillRect(x, y, w, h),
      (t) => t.fillRect(x, y, w, h)
    )
  }

  ctx.strokeRect = (x, y, w, h) => {
    const b = rectToNormBounds(ctx.getTransform(), x, y, w, h)
    handleBoxDraw(
      b,
      () => origStrokeRect(x, y, w, h),
      (t) => t.strokeRect(x, y, w, h)
    )
  }

  ctx.drawImage = ((...args: unknown[]) => {
    if (inCompositorBlit) {
      return (origDrawImage as (...a: unknown[]) => void)(...args)
    }
    let dx = 0
    let dy = 0
    let dw = canvasWidth
    let dh = canvasHeight
    const img = args[0] as { naturalWidth?: number; width?: number; naturalHeight?: number; height?: number }
    if (args.length === 3) {
      dx = Number(args[1]) || 0
      dy = Number(args[2]) || 0
      dw = Number(img?.naturalWidth ?? img?.width ?? 0)
      dh = Number(img?.naturalHeight ?? img?.height ?? 0)
    } else if (args.length === 5) {
      dx = Number(args[1]) || 0
      dy = Number(args[2]) || 0
      dw = Number(args[3]) || 0
      dh = Number(args[4]) || 0
    } else if (args.length >= 9) {
      dx = Number(args[5]) || 0
      dy = Number(args[6]) || 0
      dw = Number(args[7]) || 0
      dh = Number(args[8]) || 0
    }
    const b = rectToNormBounds(ctx.getTransform(), dx, dy, dw, dh)
    handleBoxDraw(
      b,
      () => (origDrawImage as (...a: unknown[]) => void)(...args),
      (t) => (t.drawImage as (...a: unknown[]) => void)(...args)
    )
  }) as CanvasRenderingContext2D["drawImage"]

  const measureTextBounds = (text: string, x: number, y: number) => {
    const metrics = ctx.measureText(text)
    const w = Math.max(8, metrics.width || String(text).length * 10)
    const h = parseFontPx(ctx.font)
    const align = ctx.textAlign
    let tx = x
    if (align === "center") tx -= w * 0.5
    else if (align === "right" || align === "end") tx -= w
    const baseline = ctx.textBaseline
    let ty = y - h * 0.82
    if (baseline === "top" || baseline === "hanging") ty = y
    else if (baseline === "middle") ty = y - h * 0.5
    else if (baseline === "bottom" || baseline === "ideographic") ty = y - h
    return rectToNormBounds(ctx.getTransform(), tx, ty, w, h * 1.15)
  }

  const handleTextDraw = (
    text: string,
    x: number,
    y: number,
    drawCall: () => void,
    drawOnLayer: (target: CanvasRenderingContext2D) => void
  ) => {
    if (inCompositorBlit) {
      drawCall()
      return
    }
    if (inInternalPostFx) {
      if (is2dCompositorActive()) {
        runOnLayerCanvas("__postfx__", 1, 0, 0, drawOnLayer)
      } else {
        drawCall()
      }
      return
    }
    const cleanText = String(text ?? "").trim()
    if (!cleanText) {
      drawCall()
      return
    }
    const rawBounds = measureTextBounds(text, x, y)
    if (currentExplicit2dLayerId) {
      const entry = frame2dLayersMeta.get(currentExplicit2dLayerId)
      if (entry) {
        const sb = shiftNormBounds(currentExplicit2dLayerId, rawBounds)
        expandFrame2dLayerBounds(entry, sb.minX, sb.minY, sb.maxX, sb.maxY)
      }
      if (is2dCompositorActive()) {
        runOnLayerCanvas(currentExplicit2dLayerId, 1, 0, 0, drawOnLayer)
      } else {
        drawCall()
      }
      return
    }

    const dedupeKey = `${cleanText}|${Math.round(x * 2)}|${Math.round(y * 2)}`
    let layerId: string
    if (dedupeKey === lastTextKey && lastTextLayerId) {
      layerId = lastTextLayerId
    } else {
      layerId = `auto-text-${autoTextCounter++}`
      lastTextKey = dedupeKey
      lastTextLayerId = layerId
      lastTextBounds = null
    }
    const label = `Text: "${cleanText.slice(0, 20)}"`
    const entry = ensureFrame2dLayer(layerId, label, "text", false)
    if (withScreenOffset(layerId, drawCall, drawOnLayer)) {
      const sb = shiftNormBounds(layerId, rawBounds)
      expandFrame2dLayerBounds(entry, sb.minX, sb.minY, sb.maxX, sb.maxY)
      lastTextBounds = {
        x: sb.minX,
        y: sb.minY,
        w: Math.max(0.03, sb.maxX - sb.minX),
        h: Math.max(0.03, sb.maxY - sb.minY),
      }
    } else if (lastTextBounds && !entry.hasBounds) {
      expandFrame2dLayerBounds(
        entry,
        lastTextBounds.x,
        lastTextBounds.y,
        lastTextBounds.x + lastTextBounds.w,
        lastTextBounds.y + lastTextBounds.h
      )
    }
  }

  ctx.fillText = (text: string, x: number, y: number, maxWidth?: number) => {
    handleTextDraw(
      text,
      x,
      y,
      () =>
        maxWidth !== undefined
          ? origFillText(text, x, y, maxWidth)
          : origFillText(text, x, y),
      (t) =>
        maxWidth !== undefined
          ? t.fillText(text, x, y, maxWidth)
          : t.fillText(text, x, y)
    )
  }

  ctx.strokeText = (text: string, x: number, y: number, maxWidth?: number) => {
    handleTextDraw(
      text,
      x,
      y,
      () =>
        maxWidth !== undefined
          ? origStrokeText(text, x, y, maxWidth)
          : origStrokeText(text, x, y),
      (t) =>
        maxWidth !== undefined
          ? t.strokeText(text, x, y, maxWidth)
          : t.strokeText(text, x, y)
    )
  }
}

function classifyAuto3dObject(
  obj: THREE.Object3D,
  idx: number,
  heroCounter: { value: number }
): SsLayerMeta3d {
  const existing = (obj.userData?.__ssLayer as SsLayerMeta3d | undefined) ?? auto3dLayerCache.get(obj)
  if (existing) return existing

  const nm = obj.name || ""
  const asMesh = obj as THREE.Mesh
  const geomParams = (asMesh.geometry as { parameters?: { width?: number; height?: number } } | undefined)
    ?.parameters
  const isLargePlane =
    Boolean(asMesh.isMesh) &&
    Boolean(geomParams && ((geomParams.width ?? 0) >= 20 || (geomParams.height ?? 0) >= 20))
  const isBgName = /floor|ground|bg|backdrop|sky|horizon|wall/i.test(nm)
  const isFxObj =
    Boolean((obj as THREE.Points).isPoints) ||
    Boolean((obj as THREE.LineSegments).isLineSegments) ||
    (obj.children.length > 24 &&
      obj.children.every(
        (c) => Boolean((c as THREE.Line).isLine) || Boolean((c as THREE.Points).isPoints)
      ))

  let meta: SsLayerMeta3d
  if (isLargePlane || isBgName) {
    meta = {
      id: `auto-bg-${idx}`,
      label: nm || "Background / Stage",
      kind: "background",
      lockedByDefault: true,
    }
  } else if (isFxObj) {
    meta = {
      id: `auto-fx-${idx}`,
      label: nm || "Particles & FX",
      kind: "fx",
      lockedByDefault: false,
    }
  } else {
    heroCounter.value += 1
    meta = {
      id: `auto-hero-${heroCounter.value}`,
      label: nm || (heroCounter.value === 1 ? "Main Object" : `Object ${heroCounter.value}`),
      kind: "hero",
      lockedByDefault: false,
    }
  }
  auto3dLayerCache.set(obj, meta)
  return meta
}

function apply3dLayersAndCollectBounds(
  tSec: number,
  safeDur: number
): {
  descriptors: MotionLayerDescriptor[]
  buckets: Array<{
    id: string
    kind: MotionLayerKind
    objects: THREE.Object3D[]
    active: boolean
  }>
  restore: () => void
} {
  const descriptors: MotionLayerDescriptor[] = []
  const outBuckets: Array<{
    id: string
    kind: MotionLayerKind
    objects: THREE.Object3D[]
    active: boolean
  }> = []
  const saved: Array<{
    obj: THREE.Object3D
    pos: THREE.Vector3
    scale: THREE.Vector3
    visible: boolean
  }> = []

  if (!glScene || !glCamera) {
    return { descriptors, buckets: outBuckets, restore: () => {} }
  }

  glScene.updateMatrixWorld(true)
  glCamera.updateMatrixWorld(true)

  const camPos = new THREE.Vector3().setFromMatrixPosition(glCamera.matrixWorld)
  const camRight = new THREE.Vector3().setFromMatrixColumn(glCamera.matrixWorld, 0).normalize()
  const camUp = new THREE.Vector3().setFromMatrixColumn(glCamera.matrixWorld, 1).normalize()
  const camFwd = new THREE.Vector3().setFromMatrixColumn(glCamera.matrixWorld, 2).multiplyScalar(-1).normalize()

  interface LayerBucket {
    id: string
    label: string
    kind: MotionLayerKind
    lockedByDefault: boolean
    isClipSpace: boolean
    objects: THREE.Object3D[]
  }

  const explicitBucketsMap = new Map<string, LayerBucket>()
  const explicitBucketsOrder: string[] = []
  const bgObjects: THREE.Object3D[] = []
  const fxObjects: THREE.Object3D[] = []
  const heroObjects: THREE.Object3D[] = []

  const topChildren = [...glScene.children]
  for (let i = 0; i < topChildren.length; i++) {
    const obj = topChildren[i]
    if ((obj as THREE.Light).isLight || (obj as THREE.Camera).isCamera) continue

    const explicitMeta = obj.userData?.__ssLayer as SsLayerMeta3d | undefined
    if (explicitMeta) {
      let bucket = explicitBucketsMap.get(explicitMeta.id)
      if (!bucket) {
        bucket = {
          id: explicitMeta.id,
          label: explicitMeta.label,
          kind: explicitMeta.kind,
          lockedByDefault: explicitMeta.lockedByDefault,
          isClipSpace: Boolean(explicitMeta.isClipSpace),
          objects: [],
        }
        explicitBucketsMap.set(explicitMeta.id, bucket)
        explicitBucketsOrder.push(explicitMeta.id)
      }
      bucket.objects.push(obj)
      continue
    }

    const nm = obj.name || ""
    const asMesh = obj as THREE.Mesh
    const geomParams = (asMesh.geometry as { parameters?: { width?: number; height?: number } } | undefined)
      ?.parameters
    const isLargePlane =
      Boolean(asMesh.isMesh) &&
      Boolean(geomParams && ((geomParams.width ?? 0) >= 20 || (geomParams.height ?? 0) >= 20))
    const isBgName = /floor|ground|bg|backdrop|sky|horizon|wall/i.test(nm)
    const isFxObj =
      Boolean((obj as THREE.Points).isPoints) ||
      Boolean((obj as THREE.LineSegments).isLineSegments) ||
      Boolean((obj as THREE.Line).isLine) ||
      (obj.children.length > 24 &&
        obj.children.every(
          (c) => Boolean((c as THREE.Line).isLine) || Boolean((c as THREE.Points).isPoints)
        ))

    if (isLargePlane || isBgName) {
      bgObjects.push(obj)
    } else if (isFxObj) {
      fxObjects.push(obj)
    } else {
      heroObjects.push(obj)
    }
  }

  const buckets: LayerBucket[] = explicitBucketsOrder.map((id) => explicitBucketsMap.get(id)!)

  if (bgObjects.length > 0) {
    const firstNamed = bgObjects.find((o) => o.name)?.name
    buckets.push({
      id: "auto-bg-3d",
      label: bgObjects.length === 1 && firstNamed ? firstNamed : "Background Stage",
      kind: "background",
      lockedByDefault: true,
      isClipSpace: false,
      objects: bgObjects,
    })
  }

  if (fxObjects.length > 0) {
    const firstNamed = fxObjects.find((o) => o.name)?.name
    buckets.push({
      id: "auto-fx-3d",
      label: fxObjects.length === 1 && firstNamed ? firstNamed : "Particles & FX",
      kind: "fx",
      lockedByDefault: false,
      isClipSpace: false,
      objects: fxObjects,
    })
  }

  if (heroObjects.length > 0) {
    if (heroObjects.length <= 3) {
      heroObjects.forEach((obj, idx) => {
        buckets.push({
          id: `auto-hero-${idx + 1}`,
          label: obj.name || (idx === 0 ? "Main Object" : `Object ${idx + 1}`),
          kind: "hero",
          lockedByDefault: false,
          isClipSpace: false,
          objects: [obj],
        })
      })
    } else {
      // Collapse multi-mesh swarms (e.g. 16 hearts / 100 flowers added directly to scene)
      const heroGroups = heroObjects.filter((o) => (o as THREE.Group).isGroup)
      const looseMeshes = heroObjects.filter((o) => !(o as THREE.Group).isGroup)
      if (heroGroups.length >= 1 && heroGroups.length <= 2 && looseMeshes.length > 0) {
        heroGroups.forEach((g, idx) => {
          buckets.push({
            id: `auto-hero-g${idx + 1}`,
            label: g.name || (idx === 0 ? "Main Object" : "Secondary Group"),
            kind: "hero",
            lockedByDefault: false,
            isClipSpace: false,
            objects: [g],
          })
        })
        buckets.push({
          id: "auto-hero-swarm",
          label: "Scene Objects",
          kind: "hero",
          lockedByDefault: false,
          isClipSpace: false,
          objects: looseMeshes,
        })
      } else {
        buckets.push({
          id: "auto-hero-1",
          label: "Main Object",
          kind: "hero",
          lockedByDefault: false,
          isClipSpace: false,
          objects: heroObjects,
        })
      }
    }
  }

  for (const bucket of buckets) {
    const ov = layerOverrides[bucket.id]
    const alpha = computeLayerTimeAlpha(tSec, safeDur, ov)

    for (const obj of bucket.objects) {
      saved.push({
        obj,
        pos: obj.position.clone(),
        scale: obj.scale.clone(),
        visible: obj.visible,
      })
    }

    if (alpha <= 0.001) {
      for (const obj of bucket.objects) {
        obj.visible = false
      }
      outBuckets.push({
        id: bucket.id,
        kind: bucket.kind,
        objects: bucket.objects,
        active: false,
      })
      descriptors.push({
        id: bucket.id,
        label: bucket.label,
        kind: bucket.kind,
        lockedByDefault: bucket.lockedByDefault,
        boundsNorm: null,
      })
      continue
    }

    outBuckets.push({
      id: bucket.id,
      kind: bucket.kind,
      objects: bucket.objects,
      active: true,
    })

    if (alpha < 0.999) {
      const sFactor = 0.92 + 0.08 * easeOutCubic(alpha)
      for (const obj of bucket.objects) {
        obj.scale.multiplyScalar(sFactor)
      }
    }

    if (bucket.isClipSpace) {
      descriptors.push({
        id: bucket.id,
        label: bucket.label,
        kind: bucket.kind,
        lockedByDefault: bucket.lockedByDefault,
        boundsNorm: { x: 0, y: 0, w: 1, h: 1 },
      })
      continue
    }

    const box = new THREE.Box3()
    for (const obj of bucket.objects) {
      box.expandByObject(obj)
    }

    const dxNorm = ov?.dxNorm ?? 0
    const dyNorm = ov?.dyNorm ?? 0
    if (dxNorm !== 0 || dyNorm !== 0) {
      const center = box.isEmpty()
        ? bucket.objects[0].getWorldPosition(new THREE.Vector3())
        : box.getCenter(new THREE.Vector3())
      const dist = Math.max(0.25, camFwd.dot(center.clone().sub(camPos)))
      const visH = 2 * dist * Math.tan((glCamera.fov * Math.PI) / 360)
      const visW = visH * glCamera.aspect
      const shift = camRight
        .clone()
        .multiplyScalar(dxNorm * visW)
        .addScaledVector(camUp, -dyNorm * visH)
      for (const obj of bucket.objects) {
        obj.position.add(shift)
        obj.updateMatrixWorld(true)
      }
      if (!box.isEmpty()) {
        box.translate(shift)
      }
    }

    let boundsNorm: MotionLayerBoundsNorm | null = null
    if (!box.isEmpty()) {
      const corners = [
        new THREE.Vector3(box.min.x, box.min.y, box.min.z),
        new THREE.Vector3(box.min.x, box.min.y, box.max.z),
        new THREE.Vector3(box.min.x, box.max.y, box.min.z),
        new THREE.Vector3(box.min.x, box.max.y, box.max.z),
        new THREE.Vector3(box.max.x, box.min.y, box.min.z),
        new THREE.Vector3(box.max.x, box.min.y, box.max.z),
        new THREE.Vector3(box.max.x, box.max.y, box.min.z),
        new THREE.Vector3(box.max.x, box.max.y, box.max.z),
      ]
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      let visibleCorners = 0
      for (const c of corners) {
        const ndc = c.project(glCamera)
        if (ndc.z <= 1.05) {
          visibleCorners++
          const sx = (ndc.x + 1) * 0.5
          const sy = (1 - ndc.y) * 0.5
          minX = Math.min(minX, sx)
          minY = Math.min(minY, sy)
          maxX = Math.max(maxX, sx)
          maxY = Math.max(maxY, sy)
        }
      }
      if (visibleCorners > 0 && Number.isFinite(minX)) {
        const x = clamp(minX, 0, 1)
        const y = clamp(minY, 0, 1)
        const x2 = clamp(maxX, 0, 1)
        const y2 = clamp(maxY, 0, 1)
        if (x2 > x + 0.002 || y2 > y + 0.002) {
          boundsNorm = {
            x,
            y,
            w: Math.max(0.04, x2 - x),
            h: Math.max(0.04, y2 - y),
          }
        }
      }
    }

    descriptors.push({
      id: bucket.id,
      label: bucket.label,
      kind: bucket.kind,
      lockedByDefault: bucket.lockedByDefault,
      boundsNorm,
    })
  }

  return {
    descriptors,
    buckets: outBuckets,
    restore: () => {
      for (const s of saved) {
        s.obj.position.copy(s.pos)
        s.obj.scale.copy(s.scale)
        s.obj.visible = s.visible
      }
      glScene?.updateMatrixWorld(true)
    },
  }
}

function recreateCanvasElement(): HTMLCanvasElement {
  const wrap = document.getElementById("stage-wrap")!
  const fresh = document.createElement("canvas")
  fresh.id = "stage-canvas"
  fresh.width = canvasWidth
  fresh.height = canvasHeight
  wrap.replaceChildren(fresh)
  stageCanvas = fresh
  return fresh
}

function disposeThreeResources() {
  realism.reset()
  for (const tex of refShaderTextures) tex.dispose()
  refShaderTextures = []
  for (const tex of refTextures) {
    tex.dispose()
  }
  refTextures = []
  refImageEls = []
  refAssetNames = []

  if (glEnvRenderTarget) {
    glEnvRenderTarget.dispose()
    glEnvRenderTarget = null
  }
  if (glScene) {
    glScene.environment = null
    glScene.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (mesh.geometry) mesh.geometry.dispose()
      if (mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        for (const m of mats) m.dispose()
      }
    })
  }
  if (glRenderer) {
    glRenderer.dispose()
    glRenderer = null
  }
  glScene = null
  glCamera = null
}

async function fetchImageElement(dataUrl: string | null): Promise<HTMLImageElement | null> {
  if (!dataUrl) return null
  return await new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = dataUrl
  })
}

async function fetchReferenceAssetImages(
  assets: MotionRefAsset[] | undefined,
  fallbackSingleUrl: string | null
): Promise<Array<{ name: string; img: HTMLImageElement }>> {
  const list: Array<{ name: string; dataUrl: string }> =
    assets && assets.length > 0
      ? assets.map((a) => ({ name: a.name, dataUrl: a.dataUrl }))
      : fallbackSingleUrl
      ? [{ name: "reference", dataUrl: fallbackSingleUrl }]
      : []

  const results = await Promise.all(
    list.map(async (entry) => {
      const img = await fetchImageElement(entry.dataUrl)
      return img ? { name: entry.name, img } : null
    })
  )
  return results.filter((r): r is { name: string; img: HTMLImageElement } => r !== null)
}

function rewriteThreeImports(src: string): string {
  const destructure = (names: string) =>
    `const { ${names.replace(/\s+as\s+/g, ": ")} } = globalThis.THREE;`
  return src
    .replace(
      /^[ \t]*import\s+\*\s+as\s+(\w+)\s+from\s+['"]three(?:\/[^'"]*)?['"];?[ \t]*$/gm,
      (_m, n: string) => (n === "THREE" ? "" : `const ${n} = globalThis.THREE;`)
    )
    .replace(
      /^[ \t]*import\s+(\w+)\s+from\s+['"]three['"];?[ \t]*$/gm,
      (_m, n: string) => (n === "THREE" ? "" : `const ${n} = globalThis.THREE;`)
    )
    .replace(
      /^[ \t]*import\s*\{([^}]*)\}\s*from\s*['"]three(?:\/[^'"]*)?['"];?[ \t]*$/gm,
      (_m, names: string) => destructure(names)
    )
    .replace(/^[ \t]*import\s+[^;\n]*from\s+['"]three\/[^'"]*['"];?[ \t]*$/gm, "")
    .replace(/^[ \t]*import\s+['"]three[^'"]*['"];?[ \t]*$/gm, "")
}

function normalizeSourceToEsm(rawCode: string): string {
  const trimmed = rawCode.trim()
  const unfenced = rewriteThreeImports(
    trimmed.replace(/^```(?:javascript|js|typescript|ts)?\s*/i, "").replace(/\s*```$/i, "")
  )
  const declaresTopThree = /^[ \t]*(?:const|let|var)\s+THREE\b/m.test(unfenced)
  const header = declaresTopThree ? "" : `const THREE = globalThis.THREE;\n`

  if (/\bexport\s+/.test(unfenced)) {
    return header + unfenced
  }
  return (
    header +
    unfenced +
    `\nexport const params = typeof __params !== "undefined" ? __params : (typeof SCENE_PARAMS !== "undefined" ? SCENE_PARAMS : undefined);` +
    `\nexport const __autoSetup = typeof setup === "function" ? setup : undefined;` +
    `\nexport const __autoRenderAt = typeof renderAt === "function" ? renderAt : undefined;\n`
  )
}

function sanitizeDiscoveredParams(raw: unknown): MotionParamControl[] {
  if (!Array.isArray(raw)) return []
  const out: MotionParamControl[] = []
  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const key = typeof rec.key === "string" ? rec.key.trim() : ""
    const label = typeof rec.label === "string" ? rec.label.trim() : key
    const type = rec.type
    if (!key) continue
    if (type === "number") {
      const def = typeof rec.default === "number" ? rec.default : 0
      const min = typeof rec.min === "number" ? rec.min : 0
      const max = typeof rec.max === "number" ? rec.max : 100
      const step = typeof rec.step === "number" ? rec.step : undefined
      out.push({ key, label, type: "number", default: def, min, max, step })
    } else if (type === "color") {
      const def = typeof rec.default === "string" ? rec.default : "#FE9300"
      out.push({ key, label, type: "color", default: def })
    } else if (type === "text") {
      const def = typeof rec.default === "string" ? rec.default : ""
      out.push({ key, label, type: "text", default: def })
    } else if (type === "boolean") {
      const def = typeof rec.default === "boolean" ? rec.default : false
      out.push({ key, label, type: "boolean", default: def })
    }
  }
  return out
}

function buildCamera2dHelper(c: CanvasRenderingContext2D | null, tSec: number) {
  return {
    apply(opts: { zoom?: number; panX?: number; panY?: number; shake?: number; rotation?: number } = {}) {
      if (!c) return
      const zoom = opts.zoom ?? 1
      const shakeAmp = (opts.shake ?? 0) * Math.min(canvasWidth, canvasHeight) * 0.012
      const sx = shakeAmp ? noise2D(tSec * 14.3, 1.7) * shakeAmp : 0
      const sy = shakeAmp ? noise2D(3.1, tSec * 14.3) * shakeAmp : 0
      c.save()
      c.translate(canvasWidth * 0.5 + (opts.panX ?? 0) + sx, canvasHeight * 0.5 + (opts.panY ?? 0) + sy)
      if (opts.rotation) c.rotate(opts.rotation)
      c.scale(zoom, zoom)
      c.translate(-canvasWidth * 0.5, -canvasHeight * 0.5)
    },
    restore() {
      if (!c) return
      c.restore()
    },
  }
}

// -----------------------------------------------------------------------------
// Studio HDRI PMREM Environment & `api.fx` High-Detail Shader/Canvas Toolkit
// -----------------------------------------------------------------------------

function createStudioEnvironmentMap(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer)
  pmrem.compileEquirectangularShader()

  const envScene = new THREE.Scene()
  // Soft atmospheric dome gradient via interior sphere
  const domeGeo = new THREE.SphereGeometry(28, 32, 16)
  const domePos = domeGeo.attributes.position as THREE.BufferAttribute
  const domeColors = new Float32Array(domePos.count * 3)
  const topCol = new THREE.Color(0x2d3b55)
  const midCol = new THREE.Color(0x181c26)
  const botCol = new THREE.Color(0x0c0e13)
  const tmpCol = new THREE.Color()
  for (let i = 0; i < domePos.count; i++) {
    const ny = clamp(domePos.getY(i) / 28, -1, 1)
    if (ny >= 0) {
      tmpCol.copy(midCol).lerp(topCol, Math.pow(ny, 0.7))
    } else {
      tmpCol.copy(midCol).lerp(botCol, Math.pow(-ny, 0.8))
    }
    domeColors[i * 3] = tmpCol.r
    domeColors[i * 3 + 1] = tmpCol.g
    domeColors[i * 3 + 2] = tmpCol.b
  }
  domeGeo.setAttribute("color", new THREE.BufferAttribute(domeColors, 3))
  const domeMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.BackSide,
  })
  const domeMesh = new THREE.Mesh(domeGeo, domeMat)
  envScene.add(domeMesh)

  const addLightPanel = (
    w: number,
    h: number,
    colorHex: number,
    intensity: number,
    pos: [number, number, number]
  ) => {
    const g = new THREE.PlaneGeometry(w, h)
    const c = new THREE.Color(colorHex).multiplyScalar(intensity)
    const m = new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide })
    const mesh = new THREE.Mesh(g, m)
    mesh.position.set(pos[0], pos[1], pos[2])
    mesh.lookAt(0, 0, 0)
    envScene.add(mesh)
  }

  // Warm key softbox, cool sky fill, crisp overhead strip, and subtle warm bounce
  addLightPanel(12, 8, 0xfff3e2, 4.2, [10, 8, 10])
  addLightPanel(14, 9, 0x7cb8ff, 2.6, [-12, 5, 6])
  addLightPanel(16, 4, 0xffffff, 5.0, [0, 14, -4])
  addLightPanel(10, 6, 0xffaa55, 1.8, [6, -7, -10])

  const rt = pmrem.fromScene(envScene, 0.035)
  envScene.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (mesh.geometry) mesh.geometry.dispose()
    if (mesh.material) (mesh.material as THREE.Material).dispose()
  })
  pmrem.dispose()
  return rt
}

const GLSL_NOISE_LIB = `
precision highp float;
float ssHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float ssNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(ssHash21(i + vec2(0.0, 0.0)), ssHash21(i + vec2(1.0, 0.0)), u.x),
    mix(ssHash21(i + vec2(0.0, 1.0)), ssHash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float ssFbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 6; i++) {
    v += a * ssNoise2(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}
float ssDomainWarp(vec2 p, float phase, out vec2 q, out vec2 r) {
  vec2 cyc = vec2(cos(phase), sin(phase)) * 0.45;
  q = vec2(ssFbm(p + cyc), ssFbm(p + vec2(5.2, 1.3) - cyc));
  r = vec2(
    ssFbm(p + 3.6 * q + vec2(1.7, 9.2) + cyc * 0.7),
    ssFbm(p + 3.6 * q + vec2(8.3, 2.8) - cyc * 0.7)
  );
  return ssFbm(p + 3.8 * r);
}
vec2 ssCoverUv(vec2 uv, float texAspect, float viewAspect) {
  vec2 c = uv - 0.5;
  if (viewAspect > texAspect) {
    c.y *= texAspect / max(0.001, viewAspect);
  } else {
    c.x *= viewAspect / max(0.001, texAspect);
  }
  return c + 0.5;
}
vec3 ssAcesFilm(vec3 x) {
  float a = 2.51;
  float b = 0.03;
  float c = 2.43;
  float d = 0.59;
  float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
float ssBayer4(vec2 fragCoord) {
  ivec2 p = ivec2(mod(fragCoord, 4.0));
  int idx = p.y * 4 + p.x;
  float m[16];
  m[0]=0.0;  m[1]=8.0;  m[2]=2.0;  m[3]=10.0;
  m[4]=12.0; m[5]=4.0;  m[6]=14.0; m[7]=6.0;
  m[8]=3.0;  m[9]=11.0; m[10]=1.0; m[11]=9.0;
  m[12]=15.0;m[13]=7.0; m[14]=13.0;m[15]=5.0;
  for (int i = 0; i < 16; i++) {
    if (i == idx) return (m[i] + 0.5) / 16.0 - 0.5;
  }
  return 0.0;
}
`

let cachedGrainTile: HTMLCanvasElement | null = null

function ensureGrainTile(): HTMLCanvasElement {
  if (cachedGrainTile) return cachedGrainTile
  const tile = document.createElement("canvas")
  tile.width = 128
  tile.height = 128
  const gctx = tile.getContext("2d")
  if (gctx) {
    const imgData = gctx.createImageData(128, 128)
    const d = imgData.data
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const idx = (y * 128 + x) * 4
        const n = Math.floor(hash2(x * 1.37, y * 2.91) * 255)
        d[idx] = n
        d[idx + 1] = n
        d[idx + 2] = n
        d[idx + 3] = 255
      }
    }
    gctx.putImageData(imgData, 0, 0)
  }
  cachedGrainTile = tile
  return tile
}

function buildFxToolkit(tSec: number, progress: number) {
  const phase = progress * Math.PI * 2
  const texAspectOf = (idx: number) => {
    const img = refImageEls[idx]
    return img && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 16 / 9
  }

  return {
    glslNoise: GLSL_NOISE_LIB,
    ...realism.api({ scene: glScene, transparentBg, isRendering: () => sceneRendering }),

    /**
     * Creates a clip-space full-screen WebGL2 GLSL shader quad in `dimension = "3d"`.
     * Automatically injects `ssFbm`, `ssDomainWarp`, `ssCoverUv`, `ssAcesFilm`, `ssBayer4`,
     * and binds `uTime`, `uProgress`, `uPhase`, `uResolution`, `uAspect`, `uRefTex0..3`,
     * `uRefAspect0..3`, `uHasRef0..3`.
     */
    createFullscreenShader(opts: {
      fragmentShader: string
      uniforms?: Record<string, { value: unknown }>
      depthBackground?: boolean
    }) {
      const uniforms: Record<string, { value: unknown }> = {
        uTime: { value: tSec },
        uProgress: { value: progress },
        uPhase: { value: phase },
        uResolution: { value: new THREE.Vector2(canvasWidth, canvasHeight) },
        uAspect: { value: canvasWidth / Math.max(1, canvasHeight) },
        uRefTex0: { value: refShaderTextures[0] ?? null },
        uRefTex1: { value: refShaderTextures[1] ?? null },
        uRefTex2: { value: refShaderTextures[2] ?? null },
        uRefTex3: { value: refShaderTextures[3] ?? null },
        uRefAspect0: { value: texAspectOf(0) },
        uRefAspect1: { value: texAspectOf(1) },
        uRefAspect2: { value: texAspectOf(2) },
        uRefAspect3: { value: texAspectOf(3) },
        uHasRef0: { value: refTextures[0] ? 1.0 : 0.0 },
        uHasRef1: { value: refTextures[1] ? 1.0 : 0.0 },
        uHasRef2: { value: refTextures[2] ? 1.0 : 0.0 },
        uHasRef3: { value: refTextures[3] ? 1.0 : 0.0 },
      }
      if (opts.uniforms) {
        for (const [k, v] of Object.entries(opts.uniforms)) {
          uniforms[k] = v && typeof v === "object" && "value" in v ? v : { value: v }
        }
      }

      const fragSource = buildFullscreenFragment(opts.fragmentShader || "", GLSL_NOISE_LIB)

      const isBg = opts.depthBackground !== false
      const material = new THREE.ShaderMaterial({
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = vec4(position.xy, ${isBg ? "0.9999" : "0.0"}, 1.0);
          }
        `,
        fragmentShader: fragSource,
        uniforms,
        depthWrite: false,
        depthTest: false,
        transparent: !isBg,
        blending: isBg ? THREE.CustomBlending : THREE.NormalBlending,
        blendSrcAlpha: THREE.OneFactor,
      })

      const geo = new THREE.PlaneGeometry(2, 2)
      const mesh = new THREE.Mesh(geo, material)
      mesh.frustumCulled = false
      mesh.renderOrder = isBg ? -1000 : 1000
      mesh.userData.__ssLayer = {
        id: isBg ? "bg-shader" : "fg-shader",
        label: isBg ? "Background" : "Shader FX",
        kind: isBg ? "background" : "fx",
        lockedByDefault: isBg,
        isClipSpace: true,
      } satisfies SsLayerMeta3d
      if (glScene) glScene.add(mesh)

      return {
        mesh,
        material,
        uniforms,
        update(
          liveApi: Record<string, unknown>,
          extraValues?: Record<string, unknown>
        ) {
          const liveT = typeof liveApi.t === "number" ? liveApi.t : 0
          const liveProg = typeof liveApi.progress === "number" ? liveApi.progress : 0
          const liveW = typeof liveApi.width === "number" ? liveApi.width : canvasWidth
          const liveH = typeof liveApi.height === "number" ? liveApi.height : canvasHeight
          const scale =
            typeof liveApi.pixelRatio === "number" && liveApi.pixelRatio > 0
              ? liveApi.pixelRatio
              : 1
          uniforms.uTime.value = liveT
          uniforms.uProgress.value = liveProg
          uniforms.uPhase.value = liveProg * Math.PI * 2
          ;(uniforms.uResolution.value as THREE.Vector2).set(liveW * scale, liveH * scale)
          uniforms.uAspect.value = liveW / Math.max(1, liveH)
          if (extraValues) {
            for (const [k, val] of Object.entries(extraValues)) {
              if (uniforms[k]) uniforms[k].value = val
            }
          }
        },
      }
    },

    /**
     * Builds a 2.5D Living Artwork Shader Plane in 3D scene from `api.refTextures[texIndex]`,
     * preserving full artwork detail while adding subtle wind/water motion, sun-rays, and parallax.
     */
    createLivingArtworkPlane(
      texIndex = 0,
      opts: {
        width?: number
        height?: number
        z?: number
        windStrength?: number
        sunPos?: [number, number]
        sunIntensity?: number
      } = {}
    ) {
      const tex = refShaderTextures[texIndex] ?? null
      const aspect = texAspectOf(texIndex)
      const h = opts.height ?? 5.4
      const w = opts.width ?? h * aspect
      const sun = opts.sunPos ?? [0.46, 0.72]

      const uniforms: Record<string, { value: unknown }> = {
        uTex: { value: tex },
        uHasTex: { value: tex ? 1.0 : 0.0 },
        uPhase: { value: phase },
        uWind: { value: opts.windStrength ?? 0.0045 },
        uSunPos: { value: new THREE.Vector2(sun[0], sun[1]) },
        uSunIntensity: { value: opts.sunIntensity ?? 0.22 },
        uTint: { value: new THREE.Color("#ffffff") },
      }

      const mat = new THREE.ShaderMaterial({
        transparent: true,
        uniforms,
        vertexShader: `
          varying vec2 vUv;
          uniform float uPhase;
          uniform float uWind;
          void main() {
            vUv = uv;
            vec3 p = position;
            p.z += sin(uPhase + p.x * 1.4 + p.y * 1.1) * (uWind * 8.0);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
          }
        `,
        fragmentShader: `
          ${GLSL_NOISE_LIB}
          uniform sampler2D uTex;
          uniform float uHasTex;
          uniform float uPhase;
          uniform float uWind;
          uniform vec2 uSunPos;
          uniform float uSunIntensity;
          uniform vec3 uTint;
          varying vec2 vUv;
          void main() {
            if (uHasTex < 0.5) {
              discard;
            }
            vec2 cyc = vec2(cos(uPhase), sin(uPhase));
            float swayMask = smoothstep(0.02, 0.85, 1.0 - abs(vUv.y - 0.35));
            vec2 warp = vec2(
              ssNoise2(vUv * 12.0 + cyc * 1.4) - 0.5,
              ssNoise2(vUv * 10.0 - cyc * 1.2 + 7.3) - 0.5
            ) * uWind * swayMask;
            vec4 texel = texture2D(uTex, clamp(vUv + warp, 0.001, 0.999));
            vec2 toSun = vUv - uSunPos;
            float dist = length(toSun);
            float angle = atan(toSun.y, toSun.x);
            float rays = 0.5 + 0.5 * sin(angle * 16.0 + sin(uPhase) * 1.5);
            float godRay = exp(-dist * 2.6) * (0.65 + 0.35 * rays) * uSunIntensity * (0.85 + 0.15 * sin(uPhase * 2.0));
            vec3 col = texel.rgb * uTint + vec3(1.0, 0.93, 0.75) * godRay;
            gl_FragColor = vec4(col, texel.a);
          }
        `,
      })

      const geo = new THREE.PlaneGeometry(w, h, 32, 32)
      const mesh = new THREE.Mesh(geo, mat)
      mesh.position.z = opts.z ?? 0
      mesh.userData.__ssLayer = {
        id: `artwork-${texIndex}`,
        label: texIndex === 0 ? "Artwork Base" : `Artwork Layer ${texIndex + 1}`,
        kind: texIndex === 0 ? "background" : "hero",
        lockedByDefault: false,
      } satisfies SsLayerMeta3d
      if (glScene) glScene.add(mesh)

      return {
        mesh,
        material: mat,
        uniforms,
        update(
          liveApi: Record<string, unknown>,
          extra?: { wind?: number; sunIntensity?: number; tint?: string }
        ) {
          const prog = typeof liveApi.progress === "number" ? liveApi.progress : 0
          uniforms.uPhase.value = prog * Math.PI * 2
          if (extra?.wind !== undefined) uniforms.uWind.value = extra.wind
          if (extra?.sunIntensity !== undefined)
            uniforms.uSunIntensity.value = extra.sunIntensity
          if (extra?.tint) (uniforms.uTint.value as THREE.Color).set(extra.tint)
        },
      }
    },

    /**
     * Aspect-preserving high-quality `cover` image renderer for 2D Canvas.
     */
    drawImageCover(
      c: CanvasRenderingContext2D | null,
      img: HTMLImageElement | null | undefined,
      x = 0,
      y = 0,
      w = canvasWidth,
      h = canvasHeight,
      opts: { zoom?: number; panX?: number; panY?: number; alpha?: number } = {}
    ) {
      if (!c || !img || !img.naturalWidth || !img.naturalHeight) return
      const zoom = Math.max(1, opts.zoom ?? 1.04)
      const imgAspect = img.naturalWidth / img.naturalHeight
      const boxAspect = w / Math.max(1, h)
      let drawW = w * zoom
      let drawH = h * zoom
      if (boxAspect > imgAspect) {
        drawH = drawW / imgAspect
      } else {
        drawW = drawH * imgAspect
      }
      const dx = x + (w - drawW) * 0.5 + (opts.panX ?? 0)
      const dy = y + (h - drawH) * 0.5 + (opts.panY ?? 0)
      c.save()
      c.imageSmoothingEnabled = true
      c.imageSmoothingQuality = "high"
      if (opts.alpha !== undefined) c.globalAlpha = opts.alpha
      c.drawImage(img, dx, dy, drawW, drawH)
      c.restore()
    },

    /**
     * Aspect-preserving `contain` sprite/cutout renderer for 2D Canvas.
     */
    drawImageContain(
      c: CanvasRenderingContext2D | null,
      img: HTMLImageElement | null | undefined,
      cx: number,
      cy: number,
      maxW: number,
      maxH: number,
      opts: { rotation?: number; alpha?: number; flipX?: boolean } = {}
    ) {
      if (!c || !img || !img.naturalWidth || !img.naturalHeight) return
      const ratio = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight)
      const dw = img.naturalWidth * ratio
      const dh = img.naturalHeight * ratio
      c.save()
      c.imageSmoothingEnabled = true
      c.imageSmoothingQuality = "high"
      if (opts.alpha !== undefined) c.globalAlpha = opts.alpha
      c.translate(cx, cy)
      if (opts.rotation) c.rotate(opts.rotation)
      if (opts.flipX) c.scale(-1, 1)
      c.drawImage(img, -dw * 0.5, -dh * 0.5, dw, dh)
      c.restore()
    },

    /**
     * Multi-lobe 4-tone shaded volumetric cloud cluster for 2D Canvas (replaces flat white circles).
     */
    shadedCloud(
      c: CanvasRenderingContext2D | null,
      cx: number,
      cy: number,
      scale: number,
      opts: {
        highlight?: string
        midtone?: string
        shadow?: string
        outline?: string
        seed?: number
      } = {}
    ) {
      if (!c) return
      const hi = opts.highlight || "#FFFFFF"
      const mid = opts.midtone || "#DCE9F7"
      const sh = opts.shadow || "#A7C1DE"
      const sd = opts.seed ?? 1.0

      const puffs: Array<[number, number, number]> = [
        [-0.95, 0.16, 0.44],
        [-0.55, -0.05, 0.58],
        [-0.08, -0.22, 0.72],
        [0.45, -0.08, 0.6],
        [0.9, 0.14, 0.46],
        [-0.3, 0.18, 0.52],
        [0.25, 0.18, 0.54],
      ]

      c.save()
      // 1. Deep underside shadow base
      c.fillStyle = sh
      for (const [ox, oy, r] of puffs) {
        const jx = (hash2(ox * 13 + sd, oy * 7) - 0.5) * 0.1
        c.beginPath()
        c.arc(cx + (ox + jx) * scale, cy + (oy + 0.13) * scale, r * scale, 0, Math.PI * 2)
        c.fill()
      }
      // 2. Soft midtone body
      c.fillStyle = mid
      for (const [ox, oy, r] of puffs) {
        const jx = (hash2(ox * 13 + sd, oy * 7) - 0.5) * 0.1
        c.beginPath()
        c.arc(cx + (ox + jx) * scale, cy + (oy + 0.04) * scale, r * 0.96 * scale, 0, Math.PI * 2)
        c.fill()
      }
      // 3. Sunlit top silver-lining puffs
      c.fillStyle = hi
      for (const [ox, oy, r] of puffs) {
        const jx = (hash2(ox * 13 + sd, oy * 7) - 0.5) * 0.1
        c.beginPath()
        c.arc(cx + (ox + jx - 0.04) * scale, cy + (oy - 0.05) * scale, r * 0.86 * scale, 0, Math.PI * 2)
        c.fill()
      }
      if (opts.outline) {
        c.strokeStyle = opts.outline
        c.lineWidth = Math.max(1.2, scale * 0.03)
        c.beginPath()
        c.ellipse(cx, cy + 0.12 * scale, 1.32 * scale, 0.42 * scale, 0, 0.15, Math.PI - 0.15)
        c.stroke()
      }
      c.restore()
    },

    /**
     * Volumetric additive sunburst / atmospheric god-rays for 2D Canvas.
     */
    sunburst(
      c: CanvasRenderingContext2D | null,
      cx: number,
      cy: number,
      radius: number,
      color = "#FFE494",
      rays = 20,
      animPhase = phase,
      opacity = 0.28
    ) {
      if (!c) return
      c.save()
      c.globalCompositeOperation = "screen"
      c.globalAlpha = opacity
      const grad = c.createRadialGradient(cx, cy, 0, cx, cy, radius)
      grad.addColorStop(0, color)
      grad.addColorStop(0.45, color + "66")
      grad.addColorStop(1, "rgba(255,255,255,0)")
      c.fillStyle = grad
      c.beginPath()
      c.arc(cx, cy, radius, 0, Math.PI * 2)
      c.fill()

      c.translate(cx, cy)
      c.rotate(Math.sin(animPhase) * 0.08)
      for (let i = 0; i < rays; i++) {
        const a = (i / rays) * Math.PI * 2
        const w = (Math.PI / rays) * (0.35 + 0.2 * Math.sin(animPhase * 2 + i * 1.7))
        c.beginPath()
        c.moveTo(0, 0)
        c.arc(0, 0, radius * 1.15, a - w, a + w)
        c.closePath()
        c.fill()
      }
      c.restore()
    },

    /**
     * Smooth optical lens vignette for 2D Canvas.
     */
    vignette(c: CanvasRenderingContext2D | null, strength = 0.34, color = "#05070C") {
      if (!c || transparentBg) return
      inInternalPostFx = true
      try {
        const r = Math.hypot(canvasWidth, canvasHeight) * 0.55
        const g = c.createRadialGradient(
          canvasWidth * 0.5,
          canvasHeight * 0.5,
          r * 0.38,
          canvasWidth * 0.5,
          canvasHeight * 0.5,
          r
        )
        g.addColorStop(0, "rgba(0,0,0,0)")
        g.addColorStop(1, color)
        c.save()
        c.globalAlpha = clamp(strength, 0, 1)
        c.fillStyle = g
        c.fillRect(0, 0, canvasWidth, canvasHeight)
        c.restore()
      } finally {
        inInternalPostFx = false
      }
    },

    /**
     * Subtle organic film/paper micro-grain overlay to eliminate flat digital banding.
     */
    filmGrain(c: CanvasRenderingContext2D | null, amount = 0.035, animPhase = phase) {
      if (!c || transparentBg || amount <= 0) return
      inInternalPostFx = true
      try {
        const tile = ensureGrainTile()
        const pat = c.createPattern(tile, "repeat")
        if (!pat) return
        const stepIdx = Math.floor(((animPhase / (Math.PI * 2)) * 24) % 24)
        const ox = (stepIdx * 37) % 128
        const oy = (stepIdx * 53) % 128
        c.save()
        c.globalCompositeOperation = "overlay"
        c.globalAlpha = clamp(amount, 0, 0.25)
        c.translate(-ox, -oy)
        c.fillStyle = pat
        c.fillRect(0, 0, canvasWidth + 128, canvasHeight + 128)
        c.restore()
      } finally {
        inInternalPostFx = false
      }
    },
  }
}

function buildApiObject(t: number, scaleFactor = 1): Record<string, unknown> {
  const safeDur = Math.max(0.1, durationSec)
  const clampedT = seamlessLoop
    ? ((t % safeDur) + safeDur) % safeDur
    : clamp(t, 0, safeDur)
  const progress = clampedT / safeDur

  const assetsByName: Record<string, { name: string; image: HTMLImageElement; texture: THREE.Texture | null }> = {}
  for (let i = 0; i < refImageEls.length; i++) {
    const nm = refAssetNames[i] || `asset_${i}`
    assetsByName[nm] = {
      name: nm,
      image: refImageEls[i],
      texture: refTextures[i] ?? null,
    }
  }

  return {
    t: clampedT,
    progress,
    tau: Math.PI * 2,
    width: canvasWidth,
    height: canvasHeight,
    pixelRatio: scaleFactor,
    aspect: canvasWidth / Math.max(1, canvasHeight),
    fps,
    duration: safeDur,
    seamlessLoop,
    transparentBg,
    params: paramValues,
    math: MATH_HELPERS,
    fx: buildFxToolkit(clampedT, progress),
    camera2d: buildCamera2dHelper(ctx2d, clampedT),
    layer(rawId: string, ...rest: unknown[]) {
      const cleanId = sanitizeLayerId(rawId)
      let opts: { label?: string; kind?: MotionLayerKind; locked?: boolean } = {}
      let drawFn: ((target: unknown) => void) | null = null

      const isLayerKind = (val: unknown): val is MotionLayerKind =>
        val === "background" || val === "hero" || val === "text" || val === "fx"

      for (const arg of rest) {
        if (typeof arg === "function") {
          drawFn = arg as (target: unknown) => void
        } else if (typeof arg === "string") {
          if (opts.label && !opts.kind && isLayerKind(arg)) {
            opts.kind = arg
          } else if (!opts.label) {
            opts.label = arg
          }
        } else if (arg && typeof arg === "object") {
          const rec = arg as {
            label?: unknown
            kind?: unknown
            locked?: unknown
          }
          if (typeof rec.label === "string" && rec.label.trim()) {
            opts.label = rec.label
          }
          if (isLayerKind(rec.kind)) {
            opts.kind = rec.kind
          }
          if (typeof rec.locked === "boolean") {
            opts.locked = rec.locked
          }
        }
      }

      const label = (opts.label || rawId || cleanId).trim()
      const inferKind = (): MotionLayerKind => {
        const probe = `${cleanId} ${label}`
        if (/^(bg|background|backdrop|sky|floor|stage|ground|paper)\b/i.test(probe)) {
          return "background"
        }
        if (/\b(text|title|headline|subtitle|caption|word|quote|greeting|syntax)\b/i.test(probe)) {
          return "text"
        }
        if (/\b(fx|particle|sparkle|bokeh|dust|petal|ray|beam|scanline|portal|spotlight|glow|ring)\b/i.test(probe)) {
          return "fx"
        }
        return "hero"
      }
      const kind: MotionLayerKind = opts.kind || inferKind()
      const lockedByDefault = Boolean(opts.locked ?? kind === "background")

      if (activeDimension === "3d") {
        const existing = explicit3dLayers.get(cleanId)
        if (existing) {
          if (glScene && existing.group.parent !== glScene) {
            glScene.add(existing.group)
          }
          return existing.group
        }
        const group = new THREE.Group()
        group.name = label
        group.userData.__ssLayer = {
          id: cleanId,
          label,
          kind,
          lockedByDefault,
        } satisfies SsLayerMeta3d
        if (glScene) glScene.add(group)
        explicit3dLayers.set(cleanId, { group, label, kind, lockedByDefault })
        if (drawFn) {
          drawFn(group)
        }
        return group
      }

      if (activeDimension === "2d" && ctx2d && drawFn) {
        ensureFrame2dLayer(cleanId, label, kind, lockedByDefault)
        const ov = layerOverrides[cleanId]
        const alpha = computeLayerTimeAlpha(clampedT, safeDur, ov)
        if (alpha <= 0.001) return null
        const prevExplicit = currentExplicit2dLayerId
        const dxPx = (ov?.dxNorm ?? 0) * canvasWidth * scaleFactor
        const dyPx = (ov?.dyNorm ?? 0) * canvasHeight * scaleFactor
        ctx2d.save()
        ctx2d.globalAlpha *= alpha
        const m = ctx2d.getTransform()
        ctx2d.setTransform(m.a, m.b, m.c, m.d, m.e + dxPx, m.f + dyPx)
        currentExplicit2dLayerId = cleanId
        try {
          drawFn(ctx2d)
        } finally {
          currentExplicit2dLayerId = prevExplicit
          ctx2d.restore()
        }
      }
      return null
    },
    ctx: ctx2d,
    canvas: stageCanvas,
    THREE: THREE_COMPAT,
    renderer: glRenderer,
    scene: glScene,
    camera: glCamera,
    state: userState,
    refImage: refImageEls[0] ?? null,
    refTexture: refTextures[0] ?? null,
    refImages: refImageEls,
    refTextures,
    assets: assetsByName,
  }
}

function renderSingleFrame(timeSec: number, scaleFactor = 1): boolean {
  if (!activeModule) return false
  try {
    const safeDur = Math.max(0.1, durationSec)
    currentRenderTimeSec = seamlessLoop
      ? ((timeSec % safeDur) + safeDur) % safeDur
      : clamp(timeSec, 0, safeDur)
    currentRenderSafeDur = safeDur
    currentScaleFactor = scaleFactor
    frame2dLayersOrder.length = 0
    frame2dLayersMeta.clear()
    active2dCompositorOrder.length = 0
    postFx2dDirty = false
    autoTextCounter = 0
    lastTextKey = ""
    lastTextLayerId = ""
    lastTextBounds = null
    currentExplicit2dLayerId = null
    inInternalPostFx = false
    inCompositorBlit = false

    const api = buildApiObject(timeSec, scaleFactor)
    if (activeDimension === "2d" && ctx2d) {
      const useCompositor = is2dCompositorActive()
      ctx2d.save()
      ctx2d.setTransform(scaleFactor, 0, 0, scaleFactor, 0, 0)
      inCompositorBlit = true
      ctx2d.clearRect(0, 0, canvasWidth, canvasHeight)
      inCompositorBlit = false
      activeModule.renderAt(api.t as number, api)
      ctx2d.restore()
      latestLayerDescriptors = mergeWithKnownSceneLayers(buildDescriptorsFromFrame2d())

      if (useCompositor) {
        const orderedBottomToTop = resolveBottomToTopLayerOrder(
          latestLayerDescriptors,
          layerOrder
        )
        const blitted = new Set<string>()
        inCompositorBlit = true
        ctx2d.save()
        try {
          ctx2d.setTransform(1, 0, 0, 1, 0, 0)
          ctx2d.globalAlpha = 1
          ctx2d.globalCompositeOperation = "source-over"
          ctx2d.clearRect(0, 0, stageCanvas.width, stageCanvas.height)
          for (const desc of orderedBottomToTop) {
            if (!active2dCompositorOrder.includes(desc.id)) continue
            const layerBuf = offscreen2dPool.get(desc.id)
            if (layerBuf) {
              ctx2d.drawImage(layerBuf.canvas, 0, 0)
              blitted.add(desc.id)
            }
          }
          for (const id of active2dCompositorOrder) {
            if (blitted.has(id)) continue
            const layerBuf = offscreen2dPool.get(id)
            if (layerBuf) ctx2d.drawImage(layerBuf.canvas, 0, 0)
          }
          if (postFx2dDirty) {
            const pfx = offscreen2dPool.get("__postfx__")
            if (pfx) ctx2d.drawImage(pfx.canvas, 0, 0)
          }
        } finally {
          ctx2d.restore()
          inCompositorBlit = false
        }
      }
    } else if (activeDimension === "3d" && glRenderer && glScene && glCamera) {
      if (transparentBg) {
        glScene.background = null
        glRenderer.setClearColor(0x000000, 0)
      }
      sceneRendering = true
      try {
        activeModule.renderAt(api.t as number, api)
      } finally {
        sceneRendering = false
      }
      const layerPass = apply3dLayersAndCollectBounds(api.t as number, safeDur)
      latestLayerDescriptors = mergeWithKnownSceneLayers(layerPass.descriptors)
      try {
        realism.beforeRender(glRenderer, glScene, (api.progress as number) * Math.PI * 2)
        // Separate passes drop cross-layer shadows, reflections and depth, so use
        // them only when the user really reordered the tracks.
        const stackKey = (order?: string[]) =>
          resolveBottomToTopLayerOrder(layerPass.buckets, order).map((b) => b.id).join("|")
        if (layerOrder.length > 0 && layerPass.buckets.length > 1 && stackKey(layerOrder) !== stackKey()) {
          const orderedBuckets = resolveBottomToTopLayerOrder(
            layerPass.buckets,
            layerOrder
          )
          const activeBuckets = orderedBuckets.filter(
            (b) => b.active && b.objects.length > 0
          )
          const prevAutoClear = glRenderer.autoClear
          const savedSceneBg = glScene.background
          const prePassVis = new Map<THREE.Object3D, boolean>()
          for (const b of layerPass.buckets) {
            for (const obj of b.objects) prePassVis.set(obj, obj.visible)
          }

          glRenderer.autoClear = false
          glRenderer.clear(true, true, true)
          try {
            if (activeBuckets.length === 0) {
              glRenderer.render(glScene, glCamera)
            } else {
              for (let p = 0; p < activeBuckets.length; p++) {
                const targetBucket = activeBuckets[p]
                glScene.background = p === 0 ? savedSceneBg : null
                for (const b of layerPass.buckets) {
                  const isTarget = b === targetBucket
                  for (const obj of b.objects) {
                    obj.visible = isTarget ? (prePassVis.get(obj) ?? true) : false
                  }
                }
                if (p > 0) glRenderer.clearDepth()
                glRenderer.render(glScene, glCamera)
              }
            }
          } finally {
            prePassVis.forEach((visible, obj) => {
              obj.visible = visible
            })
            glScene.background = savedSceneBg
            glRenderer.autoClear = prevAutoClear
          }
        } else {
          glRenderer.render(glScene, glCamera)
        }
        realism.afterRender(glRenderer, glScene, glCamera)
      } finally {
        layerPass.restore()
      }
    }
    return true
  } catch (err) {
    isPlaying = false
    const message = err instanceof Error ? err.message : String(err)
    postToParent({ type: "MOTION_RUNTIME_ERROR", error: message })
    return false
  }
}

let downsampleCanvas: HTMLCanvasElement | null = null
let downsampleCtx: CanvasRenderingContext2D | null = null

async function captureDeterministicFrameDataUrl(
  timeSec: number,
  supersample: boolean,
  mimeType: "image/png" | "image/webp",
  overrideDurSec?: number,
  overrideFps?: number,
  opaqueBg?: boolean
): Promise<string> {
  const savedDur = durationSec
  const savedFps = fps
  if (typeof overrideDurSec === "number" && overrideDurSec > 0) {
    durationSec = overrideDurSec
  }
  if (typeof overrideFps === "number" && overrideFps > 0) {
    fps = overrideFps
  }

  const canSupersample = supersample && Math.max(canvasWidth, canvasHeight) * 2 <= 4320
  const factor = canSupersample ? 2 : 1
  const forceOpaqueBlit = Boolean(opaqueBg && transparentBg)
  const needsBlit = factor === 2 || forceOpaqueBlit

  let ok = false
  let targetCanvas: HTMLCanvasElement = stageCanvas
  try {
    if (factor === 2) {
      if (activeDimension === "2d") {
        stageCanvas.width = canvasWidth * 2
        stageCanvas.height = canvasHeight * 2
      } else if (glRenderer) {
        glRenderer.setSize(canvasWidth * 2, canvasHeight * 2, false)
      }
    }

    ok = renderSingleFrame(timeSec, factor)

    if (ok && needsBlit) {
      if (!downsampleCanvas) {
        downsampleCanvas = document.createElement("canvas")
        downsampleCtx = downsampleCanvas.getContext("2d")
      }
      if (downsampleCanvas && downsampleCtx) {
        downsampleCanvas.width = canvasWidth
        downsampleCanvas.height = canvasHeight
        if (forceOpaqueBlit) {
          downsampleCtx.fillStyle = "#000000"
          downsampleCtx.fillRect(0, 0, canvasWidth, canvasHeight)
        } else {
          downsampleCtx.clearRect(0, 0, canvasWidth, canvasHeight)
        }
        downsampleCtx.imageSmoothingEnabled = true
        downsampleCtx.imageSmoothingQuality = "high"
        downsampleCtx.drawImage(stageCanvas, 0, 0, canvasWidth, canvasHeight)
        targetCanvas = downsampleCanvas
      }
    }
  } finally {
    if (factor === 2) {
      if (activeDimension === "2d") {
        stageCanvas.width = canvasWidth
        stageCanvas.height = canvasHeight
      } else if (glRenderer) {
        glRenderer.setSize(canvasWidth, canvasHeight, false)
      }
    }
    durationSec = savedDur
    fps = savedFps
  }

  if (!ok) {
    throw new Error("Deterministic frame render failed.")
  }

  return await new Promise<string>((resolve, reject) => {
    targetCanvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("Canvas toBlob returned null."))
          return
        }
        const reader = new FileReader()
        reader.onload = () => {
          if (typeof reader.result === "string") resolve(reader.result)
          else reject(new Error("Invalid DataURL output."))
        }
        reader.onerror = () => reject(new Error("Failed reading PNG frame blob."))
        reader.readAsDataURL(blob)
      },
      mimeType
    )
  })
}

// -----------------------------------------------------------------------------
// Fast GPU WebCodecs H.264 High-Profile Annex-B Encoder
// -----------------------------------------------------------------------------

interface WebCodecsChunkLike {
  readonly byteLength: number
  readonly timestamp: number
  readonly duration?: number | null
  readonly type: "key" | "delta"
  copyTo(destination: BufferSource): void
}

interface WebCodecsChunkMetaLike {
  decoderConfig?: {
    description?: ArrayBuffer | ArrayBufferView
    colorSpace?: {
      fullRange?: boolean | null
    }
  }
}

interface WebCodecsEncoderConfigLike {
  codec: string
  width: number
  height: number
  bitrate: number
  bitrateMode?: "variable" | "constant"
  framerate: number
  latencyMode?: "quality" | "realtime"
  hardwareAcceleration?: "prefer-hardware" | "prefer-software" | "no-preference"
  avc?: { format: "annexb" | "avc" }
}

interface WebCodecsVideoFrameLike {
  close(): void
}

interface WebCodecsVideoEncoderLike {
  readonly state: "unconfigured" | "configured" | "closed"
  readonly encodeQueueSize: number
  ondequeue: (() => void) | null
  configure(config: WebCodecsEncoderConfigLike): void
  encode(frame: WebCodecsVideoFrameLike, options?: { keyFrame?: boolean }): void
  flush(): Promise<void>
  close(): void
}

interface WebCodecsVideoEncoderCtor {
  new (init: {
    output: (chunk: WebCodecsChunkLike, meta?: WebCodecsChunkMetaLike) => void
    error: (err: Error) => void
  }): WebCodecsVideoEncoderLike
  isConfigSupported(
    config: WebCodecsEncoderConfigLike
  ): Promise<{ supported?: boolean; config?: WebCodecsEncoderConfigLike }>
}

interface WebCodecsVideoFrameCtor {
  new (
    source: HTMLCanvasElement,
    init: { timestamp: number; duration?: number }
  ): WebCodecsVideoFrameLike
}

// ITU-T H.264 Table A-1 levels (High Profile `avc1.6400xx`)
const AVC_LEVELS: ReadonlyArray<readonly [number, number, number, number]> = [
  [31, 3600, 108000, 14_000_000],
  [32, 5120, 216000, 20_000_000],
  [40, 8192, 245760, 25_000_000],
  [41, 8192, 245760, 62_500_000],
  [42, 8704, 522240, 62_500_000],
  [50, 22080, 589824, 168_750_000],
  [51, 36864, 983040, 300_000_000],
  [52, 36864, 2073600, 300_000_000],
  [60, 139264, 4177920, 300_000_000],
  [61, 139264, 8355840, 600_000_000],
  [62, 139264, 16711680, 1_000_000_000],
]

function defaultH264Bitrate(width: number, height: number, targetFps: number): number {
  const areaRatio = Math.max(0.15, (width * height) / (1920 * 1080))
  const fpsRatio = Math.max(0.5, targetFps / 30)
  return Math.round(24_000_000 * Math.pow(areaRatio, 0.75) * Math.sqrt(fpsRatio))
}

function h264CodecString(
  width: number,
  height: number,
  targetFps: number,
  bitrate: number
): string {
  const mbs = Math.ceil(width / 16) * Math.ceil(height / 16)
  const mbps = mbs * targetFps
  for (let i = 0; i < AVC_LEVELS.length; i++) {
    const [idc, maxFs, maxMbps, maxBr] = AVC_LEVELS[i]
    if (mbs <= maxFs && mbps <= maxMbps && bitrate <= maxBr) {
      return `avc1.6400${idc.toString(16).padStart(2, "0")}`
    }
  }
  return "avc1.64003e" // Level 6.2 fallback
}

// -----------------------------------------------------------------------------
// Zero-Dependency ISO-BMFF (`avc1` + `avcC`) Constant-Frame-Rate MP4 Builder
// Preserves exact per-frame WebCodecs PTS/DTS & B-frame `ctts` offsets so
// GPU hardware VUI clocks (90kHz / 1MHz) never cause `00:00` MP4 durations.
// -----------------------------------------------------------------------------

interface EncodedAvcSample {
  data: Uint8Array
  timestampUs: number
  isKey: boolean
}

function mp4U16(v: number): Uint8Array {
  const b = new Uint8Array(2)
  new DataView(b.buffer).setUint16(0, v & 0xffff, false)
  return b
}

function mp4U32(v: number): Uint8Array {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, v >>> 0, false)
  return b
}

function mp4I32(v: number): Uint8Array {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setInt32(0, v | 0, false)
  return b
}

function mp4U64(v: number): Uint8Array {
  const b = new Uint8Array(8)
  const dv = new DataView(b.buffer)
  const hi = Math.floor(v / 0x100000000)
  const lo = v >>> 0
  dv.setUint32(0, hi >>> 0, false)
  dv.setUint32(4, lo, false)
  return b
}

function mp4Ascii(s: string): Uint8Array {
  const b = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff
  return b
}

function mp4Concat(parts: Uint8Array[]): Uint8Array {
  let total = 0
  for (let i = 0; i < parts.length; i++) total += parts[i].byteLength
  const out = new Uint8Array(total)
  let off = 0
  for (let i = 0; i < parts.length; i++) {
    out.set(parts[i], off)
    off += parts[i].byteLength
  }
  return out
}

function mp4Box(type: string, ...payloads: Uint8Array[]): Uint8Array {
  let bodyLen = 0
  for (let i = 0; i < payloads.length; i++) bodyLen += payloads[i].byteLength
  const out = new Uint8Array(8 + bodyLen)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, (8 + bodyLen) >>> 0, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i) & 0xff
  let off = 8
  for (let i = 0; i < payloads.length; i++) {
    out.set(payloads[i], off)
    off += payloads[i].byteLength
  }
  return out
}

function mp4FullBox(
  type: string,
  version: number,
  flags: number,
  ...payloads: Uint8Array[]
): Uint8Array {
  const vf = new Uint8Array([
    version & 0xff,
    (flags >> 16) & 0xff,
    (flags >> 8) & 0xff,
    flags & 0xff,
  ])
  return mp4Box(type, vf, ...payloads)
}

function buildIsoAvcMp4Container(
  samples: EncodedAvcSample[],
  avcCDesc: Uint8Array,
  width: number,
  height: number,
  targetFps: number
): Uint8Array {
  const n = samples.length
  const mediaTimescale = targetFps * 1000
  const sampleDelta = 1000
  const mediaDuration = n * sampleDelta
  const movieTimescale = 1000
  const movieDuration = Math.max(1, Math.round((n * 1000) / targetFps))

  const rawOffsets = new Int32Array(n)
  let minOffset = 0
  let hasReorder = false
  for (let i = 0; i < n; i++) {
    const ptsIdx = Math.max(0, Math.round((samples[i].timestampUs * targetFps) / 1_000_000))
    const off = (ptsIdx - i) * sampleDelta
    rawOffsets[i] = off
    if (off !== 0) hasReorder = true
    if (off < minOffset) minOffset = off
  }

  const ftyp = mp4Box(
    "ftyp",
    mp4Ascii("isom"),
    mp4U32(512),
    mp4Ascii("isomiso2avc1mp41")
  )

  const matrix = new Uint8Array(36)
  const mdv = new DataView(matrix.buffer)
  mdv.setUint32(0, 0x00010000, false)
  mdv.setUint32(16, 0x00010000, false)
  mdv.setUint32(32, 0x40000000, false)

  const mvhd = mp4FullBox(
    "mvhd",
    0,
    0,
    mp4U32(0),
    mp4U32(0),
    mp4U32(movieTimescale),
    mp4U32(movieDuration),
    mp4U32(0x00010000),
    mp4U16(0x0100),
    new Uint8Array(10),
    matrix,
    new Uint8Array(24),
    mp4U32(2)
  )

  const tkhd = mp4FullBox(
    "tkhd",
    0,
    3,
    mp4U32(0),
    mp4U32(0),
    mp4U32(1),
    mp4U32(0),
    mp4U32(movieDuration),
    new Uint8Array(8),
    mp4U16(0),
    mp4U16(0),
    mp4U16(0),
    mp4U16(0),
    matrix,
    mp4U32((width & 0xffff) << 16),
    mp4U32((height & 0xffff) << 16)
  )

  const edts =
    minOffset < 0
      ? mp4Box(
          "edts",
          mp4FullBox(
            "elst",
            0,
            0,
            mp4U32(1),
            mp4U32(movieDuration),
            mp4I32(-minOffset),
            mp4U32(0x00010000)
          )
        )
      : new Uint8Array(0)

  const mdhd = mp4FullBox(
    "mdhd",
    0,
    0,
    mp4U32(0),
    mp4U32(0),
    mp4U32(mediaTimescale),
    mp4U32(mediaDuration),
    mp4U16(0x55c4),
    mp4U16(0)
  )

  const hdlr = mp4FullBox(
    "hdlr",
    0,
    0,
    mp4U32(0),
    mp4Ascii("vide"),
    new Uint8Array(12),
    mp4Ascii("VideoHandler\0")
  )
  const vmhd = mp4FullBox("vmhd", 0, 1, new Uint8Array(8))
  const dinf = mp4Box("dinf", mp4FullBox("dref", 0, 0, mp4U32(1), mp4FullBox("url ", 0, 1)))

  const avcCBox = mp4Box("avcC", avcCDesc)
  const avc1 = mp4Box(
    "avc1",
    new Uint8Array(6),
    mp4U16(1),
    new Uint8Array(16),
    mp4U16(width),
    mp4U16(height),
    mp4U32(0x00480000),
    mp4U32(0x00480000),
    mp4U32(0),
    mp4U16(1),
    new Uint8Array(32),
    mp4U16(0x0018),
    mp4U16(0xffff),
    avcCBox
  )
  const stsd = mp4FullBox("stsd", 0, 0, mp4U32(1), avc1)
  const stts = mp4FullBox("stts", 0, 0, mp4U32(1), mp4U32(n), mp4U32(sampleDelta))

  let ctts = new Uint8Array(0)
  if (hasReorder) {
    const entries = new Uint8Array(n * 8)
    const cdv = new DataView(entries.buffer)
    for (let i = 0; i < n; i++) {
      cdv.setUint32(i * 8, 1, false)
      cdv.setUint32(i * 8 + 4, (rawOffsets[i] - minOffset) >>> 0, false)
    }
    ctts = mp4FullBox("ctts", 0, 0, mp4U32(n), entries)
  }

  const keyIndices: number[] = []
  for (let i = 0; i < n; i++) {
    if (samples[i].isKey) keyIndices.push(i + 1)
  }
  const stssBody = new Uint8Array(4 + keyIndices.length * 4)
  const sdv = new DataView(stssBody.buffer)
  sdv.setUint32(0, keyIndices.length, false)
  for (let i = 0; i < keyIndices.length; i++) {
    sdv.setUint32(4 + i * 4, keyIndices[i], false)
  }
  const stss = mp4FullBox("stss", 0, 0, stssBody)

  const stsc = mp4FullBox("stsc", 0, 0, mp4U32(1), mp4U32(1), mp4U32(n), mp4U32(1))

  const stszBody = new Uint8Array(8 + n * 4)
  const szdv = new DataView(stszBody.buffer)
  szdv.setUint32(0, 0, false)
  szdv.setUint32(4, n, false)
  let mdatPayloadBytes = 0
  for (let i = 0; i < n; i++) {
    const len = samples[i].data.byteLength
    szdv.setUint32(8 + i * 4, len >>> 0, false)
    mdatPayloadBytes += len
  }
  const stsz = mp4FullBox("stsz", 0, 0, stszBody)

  const buildMoov = (mdatDataOffset: number) => {
    const co64 = mp4FullBox("co64", 0, 0, mp4U32(1), mp4U64(mdatDataOffset))
    const stbl = mp4Box("stbl", stsd, stts, ctts, stss, stsc, stsz, co64)
    const minf = mp4Box("minf", vmhd, dinf, stbl)
    const mdia = mp4Box("mdia", mdhd, hdlr, minf)
    const trak = mp4Box("trak", tkhd, edts, mdia)
    return mp4Box("moov", mvhd, trak)
  }

  const use64Mdat = 8 + mdatPayloadBytes > 0xffffffff
  const mdatHeadLen = use64Mdat ? 16 : 8
  const dummyMoov = buildMoov(0)
  const realMoov = buildMoov(ftyp.byteLength + dummyMoov.byteLength + mdatHeadLen)

  let mdatHeader: Uint8Array
  if (use64Mdat) {
    mdatHeader = mp4Concat([mp4U32(1), mp4Ascii("mdat"), mp4U64(16 + mdatPayloadBytes)])
  } else {
    mdatHeader = mp4Concat([mp4U32(8 + mdatPayloadBytes), mp4Ascii("mdat")])
  }

  const totalOutBytes =
    ftyp.byteLength + realMoov.byteLength + mdatHeader.byteLength + mdatPayloadBytes
  const out = new Uint8Array(totalOutBytes)
  let cursor = 0
  out.set(ftyp, cursor)
  cursor += ftyp.byteLength
  out.set(realMoov, cursor)
  cursor += realMoov.byteLength
  out.set(mdatHeader, cursor)
  cursor += mdatHeader.byteLength
  for (let i = 0; i < n; i++) {
    out.set(samples[i].data, cursor)
    cursor += samples[i].data.byteLength
  }
  return out
}

let webCodecsAborted = false

async function encodeWebCodecsH264(
  msg: Extract<ParentToSandboxMessage, { type: "MOTION_WEBCODECS_ENCODE" }>
) {
  if (!activeModule) {
    postToParent({
      type: "MOTION_WEBCODECS_DONE",
      requestId: msg.requestId,
      ok: false,
      error: "WEBCODECS_UNAVAILABLE: No compiled scene loaded in sandbox.",
    })
    return
  }

  const g = globalThis as unknown as {
    VideoEncoder?: WebCodecsVideoEncoderCtor
    VideoFrame?: WebCodecsVideoFrameCtor
  }
  const VideoEncoderCtor = g.VideoEncoder
  const VideoFrameCtor = g.VideoFrame

  if (typeof VideoEncoderCtor !== "function" || typeof VideoFrameCtor !== "function") {
    postToParent({
      type: "MOTION_WEBCODECS_DONE",
      requestId: msg.requestId,
      ok: false,
      error: "WEBCODECS_UNAVAILABLE: VideoEncoder API is not available in this WebView.",
    })
    return
  }

  const encW = Math.max(64, Math.round(msg.width) & ~1)
  const encH = Math.max(64, Math.round(msg.height) & ~1)
  const encFps = Math.max(1, Math.round(msg.fps))
  const totalFrames = Math.max(1, Math.round(msg.totalFrames))
  const exportDurationSec =
    typeof msg.durationSec === "number" && msg.durationSec > 0
      ? msg.durationSec
      : totalFrames / encFps
  const bitrate = defaultH264Bitrate(encW, encH, encFps)
  const codec = h264CodecString(encW, encH, encFps, bitrate)

  let selectedConfig: WebCodecsEncoderConfigLike | null = null
  let encoderMode: "hardware" | "software" = "hardware"
  let selectedAvcFormat: "avc" | "annexb" = "avc"

  // Prefer ISO-BMFF `"avc"` format so exact per-frame PTS/DTS & `avcC` are preserved
  outerProbe: for (const avcFmt of ["avc", "annexb"] as const) {
    for (const accel of ["prefer-hardware", "prefer-software"] as const) {
      try {
        const candidate: WebCodecsEncoderConfigLike = {
          codec,
          width: encW,
          height: encH,
          bitrate,
          bitrateMode: "variable",
          framerate: encFps,
          latencyMode: "quality",
          hardwareAcceleration: accel,
          avc: { format: avcFmt },
        }
        const res = await VideoEncoderCtor.isConfigSupported(candidate)
        if (res?.supported) {
          selectedConfig = candidate
          encoderMode = accel === "prefer-hardware" ? "hardware" : "software"
          selectedAvcFormat = avcFmt
          break outerProbe
        }
      } catch {
        // Try next configuration
      }
    }
  }

  if (!selectedConfig) {
    postToParent({
      type: "MOTION_WEBCODECS_DONE",
      requestId: msg.requestId,
      ok: false,
      error: `WEBCODECS_UNSUPPORTED_CONFIG: ${codec} (${encW}x${encH}@${encFps}fps) is not supported.`,
    })
    return
  }

  webCodecsAborted = false
  const wasPlaying = isPlaying
  const savedTime = currentTimeSec
  const savedDur = durationSec
  const savedFps = fps
  isPlaying = false
  durationSec = exportDurationSec
  fps = encFps

  const canSupersample = Boolean(msg.supersample) && Math.max(encW, encH) * 2 <= 4320
  const factor = canSupersample ? 2 : 1
  const forceOpaqueBlit = Boolean(msg.opaqueBg && transparentBg)
  const needsResizeBlit =
    factor === 2 || forceOpaqueBlit || canvasWidth !== encW || canvasHeight !== encH

  const samples: EncodedAvcSample[] = []
  let avcCDescription: Uint8Array | null = null
  let totalBytes = 0
  let fullRange = false
  let asyncEncoderErr: Error | null = null
  let encoder: WebCodecsVideoEncoderLike | null = null

  try {
    encoder = new VideoEncoderCtor({
      output: (chunk, meta) => {
        if (typeof meta?.decoderConfig?.colorSpace?.fullRange === "boolean") {
          fullRange = meta.decoderConfig.colorSpace.fullRange
        }
        const desc = meta?.decoderConfig?.description
        if (desc && !avcCDescription) {
          if (desc instanceof ArrayBuffer) {
            avcCDescription = new Uint8Array(desc.slice(0))
          } else if (ArrayBuffer.isView(desc)) {
            avcCDescription = new Uint8Array(
              desc.buffer.slice(desc.byteOffset, desc.byteOffset + desc.byteLength)
            )
          }
        }
        const bytes = new Uint8Array(chunk.byteLength)
        chunk.copyTo(bytes)
        samples.push({
          data: bytes,
          timestampUs: typeof chunk.timestamp === "number" ? chunk.timestamp : 0,
          isKey: chunk.type === "key",
        })
        totalBytes += bytes.byteLength
      },
      error: (err) => {
        asyncEncoderErr = err instanceof Error ? err : new Error(String(err))
      },
    })
    encoder.configure(selectedConfig)

    if (factor === 2) {
      if (activeDimension === "2d") {
        stageCanvas.width = canvasWidth * 2
        stageCanvas.height = canvasHeight * 2
      } else if (glRenderer) {
        glRenderer.setSize(canvasWidth * 2, canvasHeight * 2, false)
      }
    }

    if (needsResizeBlit && !downsampleCanvas) {
      downsampleCanvas = document.createElement("canvas")
      downsampleCtx = downsampleCanvas.getContext("2d")
    }
    if (needsResizeBlit && downsampleCanvas) {
      downsampleCanvas.width = encW
      downsampleCanvas.height = encH
    }

    const frameDurUs = Math.round(1_000_000 / encFps)
    const keyframeInterval = Math.max(1, encFps * 2)

    for (let f = 0; f < totalFrames; f++) {
      if (webCodecsAborted) {
        throw new Error("EXPORT_ABORTED")
      }
      if (asyncEncoderErr) {
        throw asyncEncoderErr
      }

      const tSec = f / encFps
      if (!renderSingleFrame(tSec, factor)) {
        throw new Error(`Scene renderAt failed at frame ${f} (t=${tSec.toFixed(3)}s).`)
      }

      let sourceCanvas: HTMLCanvasElement = stageCanvas
      if (needsResizeBlit && downsampleCanvas && downsampleCtx) {
        if (forceOpaqueBlit) {
          downsampleCtx.fillStyle = "#000000"
          downsampleCtx.fillRect(0, 0, encW, encH)
        } else {
          downsampleCtx.clearRect(0, 0, encW, encH)
        }
        downsampleCtx.imageSmoothingEnabled = true
        downsampleCtx.imageSmoothingQuality = "high"
        downsampleCtx.drawImage(stageCanvas, 0, 0, encW, encH)
        sourceCanvas = downsampleCanvas
      }

      const vf = new VideoFrameCtor(sourceCanvas, {
        timestamp: Math.round((f * 1_000_000) / encFps),
        duration: frameDurUs,
      })
      try {
        encoder.encode(vf, { keyFrame: f % keyframeInterval === 0 })
      } finally {
        vf.close()
      }

      // Apply encoder backpressure so VRAM / frame queue stays bounded
      while (encoder.encodeQueueSize > 8 && !webCodecsAborted && !asyncEncoderErr) {
        await new Promise<void>((resolve) => {
          let settled = false
          const finish = () => {
            if (!settled) {
              settled = true
              if (encoder) encoder.ondequeue = null
              resolve()
            }
          }
          if (encoder) encoder.ondequeue = finish
          window.setTimeout(finish, 12)
        })
      }

      if (f === 0 || (f + 1) % 5 === 0 || f + 1 === totalFrames) {
        postToParent({
          type: "MOTION_WEBCODECS_PROGRESS",
          requestId: msg.requestId,
          frame: f + 1,
          totalFrames,
          encoderMode,
        })
        await new Promise<void>((r) => window.setTimeout(r, 0))
      }
    }

    if (webCodecsAborted) {
      throw new Error("EXPORT_ABORTED")
    }
    await encoder.flush()
    if (asyncEncoderErr) {
      throw asyncEncoderErr
    }
    encoder.close()

    if (totalBytes === 0 || samples.length === 0) {
      throw new Error("WEBCODECS_EMPTY_OUTPUT: VideoEncoder produced 0 encoded bytes.")
    }

    let finalBytes: Uint8Array
    let containerFormat: "mp4" | "annexb"
    const capturedAvcC = avcCDescription as Uint8Array | null
    if (selectedAvcFormat === "avc" && capturedAvcC && capturedAvcC.byteLength >= 7) {
      finalBytes = buildIsoAvcMp4Container(
        samples,
        capturedAvcC,
        encW,
        encH,
        encFps
      )
      containerFormat = "mp4"
    } else {
      finalBytes = new Uint8Array(totalBytes)
      let offset = 0
      for (let i = 0; i < samples.length; i++) {
        finalBytes.set(samples[i].data, offset)
        offset += samples[i].data.byteLength
      }
      containerFormat = "annexb"
    }

    postToParent(
      {
        type: "MOTION_WEBCODECS_DONE",
        requestId: msg.requestId,
        ok: true,
        containerBuffer: finalBytes.buffer as ArrayBuffer,
        containerFormat,
        fullRange,
        encoderMode,
      },
      [finalBytes.buffer as ArrayBuffer]
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    postToParent({
      type: "MOTION_WEBCODECS_DONE",
      requestId: msg.requestId,
      ok: false,
      error: message,
    })
  } finally {
    try {
      if (encoder && encoder.state !== "closed") {
        encoder.close()
      }
    } catch {
      // Ignore close error on aborted encoder
    }
    if (factor === 2) {
      if (activeDimension === "2d") {
        stageCanvas.width = canvasWidth
        stageCanvas.height = canvasHeight
      } else if (glRenderer) {
        glRenderer.setSize(canvasWidth, canvasHeight, false)
      }
    }
    durationSec = savedDur
    fps = savedFps
    currentTimeSec = savedTime
    renderSingleFrame(currentTimeSec)
    isPlaying = wasPlaying
    lastPerfNow = performance.now()
  }
}

// -----------------------------------------------------------------------------
// Motion Check — Automated Frame-by-Frame Motion, Easing & Loop QA
// -----------------------------------------------------------------------------

function runMotionHealthCheck(sampleCount = 20): MotionCheckReport {
  const findings: MotionCheckFinding[] = []
  if (!activeModule) {
    return {
      ok: false,
      sampledFrames: 0,
      movingRatio: 0,
      loopDeltaPercent: null,
      findings: [{ level: "error", message: "No active compiled scene to inspect." }],
    }
  }

  const probeW = 48
  const probeH = 27
  const probeCanvas = document.createElement("canvas")
  probeCanvas.width = probeW
  probeCanvas.height = probeH
  const probeCtx = probeCanvas.getContext("2d", { willReadFrequently: true })!

  const wasPlaying = isPlaying
  const savedTime = currentTimeSec
  isPlaying = false

  const frames: Uint8ClampedArray[] = []
  const timestamps: number[] = []
  const n = Math.max(8, Math.min(32, sampleCount))
  const frameStep = durationSec / n
  let nonEmptyFrames = 0

  for (let i = 0; i < n; i++) {
    const t = i * frameStep
    timestamps.push(t)
    if (!renderSingleFrame(t)) {
      return {
        ok: false,
        sampledFrames: i,
        movingRatio: 0,
        loopDeltaPercent: null,
        findings: [{ level: "error", message: `Runtime error at t = ${t.toFixed(2)}s.` }],
      }
    }
    probeCtx.clearRect(0, 0, probeW, probeH)
    probeCtx.drawImage(stageCanvas, 0, 0, probeW, probeH)
    const data = new Uint8ClampedArray(probeCtx.getImageData(0, 0, probeW, probeH).data)
    frames.push(data)

    let visiblePixels = 0
    for (let p = 3; p < data.length; p += 4) {
      if (data[p] > 8) visiblePixels++
    }
    if (visiblePixels > 8) nonEmptyFrames++
  }

  let loopDeltaPercent: number | null = null
  if (seamlessLoop && frames.length > 0) {
    const endT = Math.max(0, durationSec - 1 / Math.max(1, fps))
    if (renderSingleFrame(endT)) {
      probeCtx.clearRect(0, 0, probeW, probeH)
      probeCtx.drawImage(stageCanvas, 0, 0, probeW, probeH)
      const endData = probeCtx.getImageData(0, 0, probeW, probeH).data
      const startData = frames[0]
      let diffSum = 0
      for (let p = 0; p < startData.length; p++) {
        diffSum += Math.abs(startData[p] - endData[p])
      }
      loopDeltaPercent = Number(((diffSum / (startData.length * 255)) * 100).toFixed(2))
    }
  }

  const intervalDeltasPct: number[] = []
  let movingPairs = 0
  let deadHoldStart: number | null = null
  const deadSpans: string[] = []
  let maxJumpPct = 0
  let maxJumpAtSec = 0

  for (let i = 1; i < frames.length; i++) {
    const prev = frames[i - 1]
    const curr = frames[i]
    let diff = 0
    for (let p = 0; p < curr.length; p++) {
      diff += Math.abs(curr[p] - prev[p])
    }
    const avgChannelDiff = diff / curr.length
    const pct = (avgChannelDiff / 255) * 100
    intervalDeltasPct.push(pct)

    if (avgChannelDiff > 0.35) {
      movingPairs++
      if (deadHoldStart !== null) {
        if (timestamps[i - 1] - deadHoldStart >= frameStep * 2) {
          deadSpans.push(`${deadHoldStart.toFixed(1)}s–${timestamps[i - 1].toFixed(1)}s`)
        }
        deadHoldStart = null
      }
    } else if (deadHoldStart === null) {
      deadHoldStart = timestamps[i - 1]
    }

    if (pct > maxJumpPct) {
      maxJumpPct = pct
      maxJumpAtSec = timestamps[i]
    }
  }
  if (deadHoldStart !== null && durationSec - deadHoldStart >= frameStep * 2) {
    deadSpans.push(`${deadHoldStart.toFixed(1)}s–${durationSec.toFixed(1)}s`)
  }

  const movingRatio = frames.length > 1 ? movingPairs / (frames.length - 1) : 0

  // 1. Visibility check
  if (nonEmptyFrames === 0) {
    findings.push({
      level: "error",
      message: "Canvas is blank across all sampled timestamps — check camera position or colors.",
    })
  } else {
    findings.push({
      level: "pass",
      message: `Rendered ${n} timestamps (${canvasWidth}×${canvasHeight}) cleanly.`,
    })
  }

  // 2. Dead holds / static intervals check
  if (movingRatio < 0.25) {
    findings.push({
      level: "warn",
      message: `Static hold detected (${Math.round(movingRatio * 100)}% active motion)${
        deadSpans.length > 0 ? ` around ${deadSpans.slice(0, 2).join(", ")}` : ""
      }.`,
    })
  } else if (deadSpans.length > 0 && movingRatio < 0.85) {
    findings.push({
      level: "warn",
      message: `Motion stops dead around ${deadSpans.slice(0, 2).join(", ")} — add subtle secondary motion or smoother easing.`,
    })
  } else {
    findings.push({
      level: "pass",
      message: `Continuous motion verified (${Math.round(movingRatio * 100)}% active intervals).`,
    })
  }

  // 3. Sudden frame jump / glitch check
  if (maxJumpPct > 38) {
    findings.push({
      level: "warn",
      message: `Abrupt visual jump (${maxJumpPct.toFixed(1)}% delta) around t=${maxJumpAtSec.toFixed(2)}s.`,
    })
  }

  // 4.Seamless loop boundary check
  if (loopDeltaPercent !== null) {
    if (loopDeltaPercent <= 4.5) {
      findings.push({
        level: "pass",
        message: `Seamless loop boundary clean (seam delta ${loopDeltaPercent}%).`,
      })
    } else {
      findings.push({
        level: "warn",
        message: `Loop jump at seam (${loopDeltaPercent}% delta between start & end). Use periodic \`api.progress * api.tau\`.`,
      })
    }
  }

  currentTimeSec = savedTime
  renderSingleFrame(currentTimeSec)
  isPlaying = wasPlaying
  lastPerfNow = performance.now()

  return {
    ok: nonEmptyFrames > 0,
    sampledFrames: n,
    movingRatio,
    loopDeltaPercent,
    findings,
  }
}

// -----------------------------------------------------------------------------
// Atomic Scene Compiler & Loader (Zero Ghost-Scene Race Conditions)
// -----------------------------------------------------------------------------

let activeLoadSeq = 0

async function compileAndInitScene(msg: Extract<ParentToSandboxMessage, { type: "MOTION_LOAD_SCENE" }>) {
  const myLoadSeq = ++activeLoadSeq
  isPlaying = false

  const loadedAssets = await fetchReferenceAssetImages(
    msg.referenceAssets,
    msg.referenceImageDataUrl
  )
  if (myLoadSeq !== activeLoadSeq) return

  let mod: Record<string, unknown>
  let localBlobUrl: string | null = null
  try {
    const esmSource = normalizeSourceToEsm(msg.code)
    const blob = new Blob([esmSource], { type: "text/javascript" })
    localBlobUrl = URL.createObjectURL(blob)
    mod = (await import(/* @vite-ignore */ localBlobUrl)) as Record<string, unknown>
  } catch (err) {
    if (localBlobUrl) URL.revokeObjectURL(localBlobUrl)
    if (myLoadSeq !== activeLoadSeq) return
    const message = err instanceof Error ? err.message : String(err)
    postToParent({
      type: "MOTION_SCENE_LOADED",
      requestId: msg.requestId,
      ok: false,
      error: message,
      discoveredParams: [],
    })
    return
  }

  if (myLoadSeq !== activeLoadSeq) {
    if (localBlobUrl) URL.revokeObjectURL(localBlobUrl)
    return
  }

  disposeThreeResources()
  explicit3dLayers.clear()
  knownSceneLayersOrder.length = 0
  knownSceneLayersMeta.clear()
  latestLayerDescriptors = []
  layerOverrides = msg.layerOverrides ? { ...msg.layerOverrides } : {}
  layerOrder = Array.isArray(msg.layerOrder) ? [...msg.layerOrder] : []
  ctx2d = null
  userState = undefined
  activeModule = null
  if (activeBlobUrl) {
    URL.revokeObjectURL(activeBlobUrl)
    activeBlobUrl = null
  }
  activeBlobUrl = localBlobUrl

  activeDimension = msg.dimension
  canvasWidth = Math.max(64, Math.round(msg.width))
  canvasHeight = Math.max(64, Math.round(msg.height))
  fps = Math.max(1, msg.fps)
  durationSec = Math.max(0.5, msg.durationSec)
  seamlessLoop = msg.seamlessLoop
  transparentBg = msg.transparentBg

  recreateCanvasElement()

  refImageEls = loadedAssets.map((a) => a.img)
  refAssetNames = loadedAssets.map((a) => a.name)
  refTextures = loadedAssets.map((a) => {
    const tex = new THREE.Texture(a.img)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.needsUpdate = true
    return tex
  })

  refShaderTextures = loadedAssets.map((a) => {
    const tex = new THREE.Texture(a.img)
    tex.colorSpace = THREE.NoColorSpace
    tex.needsUpdate = true
    return tex
  })

  if (activeDimension === "2d") {
    ctx2d = stageCanvas.getContext("2d", { alpha: true, willReadFrequently: false })
    if (!ctx2d) {
      postToParent({
        type: "MOTION_SCENE_LOADED",
        requestId: msg.requestId,
        ok: false,
        error: "Unable to initialize 2D Canvas context.",
        discoveredParams: [],
      })
      return
    }
    instrument2dContext(ctx2d)
  } else {
    try {
      glRenderer = new THREE.WebGLRenderer({
        canvas: stageCanvas,
        alpha: true,
        antialias: true,
        preserveDrawingBuffer: true,
        powerPreference: "high-performance",
      })
      glRenderer.setSize(canvasWidth, canvasHeight, false)
      glRenderer.setPixelRatio(1)
      glRenderer.shadowMap.enabled = true
      glRenderer.shadowMap.type = THREE.PCFSoftShadowMap
      glRenderer.toneMapping = THREE.ACESFilmicToneMapping
      glRenderer.toneMappingExposure = 1.12
      glRenderer.outputColorSpace = THREE.SRGBColorSpace

      const maxAniso = Math.min(8, glRenderer.capabilities.getMaxAnisotropy())
      for (const tex of [...refTextures, ...refShaderTextures]) {
        tex.anisotropy = maxAniso
        tex.needsUpdate = true
      }

      glScene = new THREE.Scene()
      glEnvRenderTarget = createStudioEnvironmentMap(glRenderer)
      glScene.environment = glEnvRenderTarget.texture
      glCamera = new THREE.PerspectiveCamera(45, canvasWidth / canvasHeight, 0.1, 200)
      glCamera.position.set(0, 2.2, 6.5)
      glCamera.lookAt(0, 0, 0)
    } catch (err) {
      postToParent({
        type: "MOTION_SCENE_LOADED",
        requestId: msg.requestId,
        ok: false,
        error: err instanceof Error ? err.message : "WebGL2 initialization failed.",
        discoveredParams: [],
      })
      return
    }
  }

  try {
    const discoveredParams = sanitizeDiscoveredParams(mod.params)
    const mergedParams: MotionParamValues = {}
    for (const p of discoveredParams) {
      mergedParams[p.key] = p.default
    }
    for (const [k, v] of Object.entries(msg.params || {})) {
      if (v !== undefined) mergedParams[k] = v
    }
    paramValues = mergedParams

    const setupFn =
      typeof mod.setup === "function"
        ? (mod.setup as (api: Record<string, unknown>) => unknown)
        : typeof mod.__autoSetup === "function"
        ? (mod.__autoSetup as (api: Record<string, unknown>) => unknown)
        : undefined
    const renderFn =
      typeof mod.renderAt === "function"
        ? (mod.renderAt as (t: number, api: Record<string, unknown>) => void)
        : typeof mod.__autoRenderAt === "function"
        ? (mod.__autoRenderAt as (t: number, api: Record<string, unknown>) => void)
        : typeof mod.default === "function"
        ? (mod.default as (t: number, api: Record<string, unknown>) => void)
        : null

    if (!renderFn) {
      throw new Error(
        "Scene code must define `export function renderAt(t, api) { ... }`."
      )
    }

    activeModule = {
      params: discoveredParams,
      setup: setupFn,
      renderAt: renderFn,
    }

    if (activeModule.setup) {
      const setupApi = buildApiObject(0)
      const returnedState = activeModule.setup(setupApi)
      if (returnedState !== undefined) {
        userState = returnedState
      }
    }

    currentTimeSec = 0
    const okFirstFrame = renderSingleFrame(0)
    if (!okFirstFrame) return

    const autoCheckReport = msg.autoRunCheck ? runMotionHealthCheck(16) : undefined

    isPlaying = true
    lastPerfNow = performance.now()

    postToParent({
      type: "MOTION_SCENE_LOADED",
      requestId: msg.requestId,
      ok: true,
      discoveredParams,
      discoveredLayers: latestLayerDescriptors,
      autoCheckReport,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    postToParent({
      type: "MOTION_SCENE_LOADED",
      requestId: msg.requestId,
      ok: false,
      error: message,
      discoveredParams: [],
    })
  }
}

// -----------------------------------------------------------------------------
// Animation Loop & PostMessage Listener
// -----------------------------------------------------------------------------

function tick(now: number) {
  requestAnimationFrame(tick)
  if (!isPlaying || !activeModule) return

  const dt = Math.min(0.1, Math.max(0, (now - lastPerfNow) / 1000))
  lastPerfNow = now
  currentTimeSec += dt

  if (currentTimeSec >= durationSec) {
    if (seamlessLoop) {
      currentTimeSec = currentTimeSec % durationSec
    } else {
      currentTimeSec = durationSec
      isPlaying = false
    }
  }

  renderSingleFrame(currentTimeSec)

  if (now - lastReportedTickMs >= 50 || !isPlaying) {
    lastReportedTickMs = now
    postToParent({
      type: "MOTION_TIME_TICK",
      timeSec: currentTimeSec,
      frameIndex: Math.floor(currentTimeSec * fps),
    })
  }
  if (now - lastLayersReportMs >= 120 || !isPlaying) {
    lastLayersReportMs = now
    postToParent({
      type: "MOTION_LAYERS_SNAPSHOT",
      layers: latestLayerDescriptors,
    })
  }
}

window.addEventListener("message", (event: MessageEvent<ParentToSandboxMessage>) => {
  const msg = event.data
  if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return

  switch (msg.type) {
    case "MOTION_PING":
      postToParent({ type: "MOTION_SANDBOX_READY" })
      break

    case "MOTION_LOAD_SCENE":
      void compileAndInitScene(msg)
      break

    case "MOTION_UPDATE_PARAMS":
      paramValues = { ...paramValues, ...msg.params }
      if (msg.layerOverrides) {
        layerOverrides = msg.layerOverrides
      }
      if (Array.isArray(msg.layerOrder)) {
        layerOrder = [...msg.layerOrder]
      }
      transparentBg = msg.transparentBg
      durationSec = Math.max(0.5, msg.durationSec)
      fps = Math.max(1, msg.fps)
      seamlessLoop = msg.seamlessLoop
      if (!isPlaying) {
        renderSingleFrame(currentTimeSec)
        postToParent({
          type: "MOTION_LAYERS_SNAPSHOT",
          layers: latestLayerDescriptors,
        })
      }
      break

    case "MOTION_UPDATE_LAYERS":
      layerOverrides = msg.layerOverrides || {}
      if (Array.isArray(msg.layerOrder)) {
        layerOrder = [...msg.layerOrder]
      }
      renderSingleFrame(currentTimeSec)
      postToParent({
        type: "MOTION_LAYERS_SNAPSHOT",
        layers: latestLayerDescriptors,
      })
      break

    case "MOTION_SEEK":
      isPlaying = msg.playing
      currentTimeSec = clamp(msg.timeSec, 0, durationSec)
      lastPerfNow = performance.now()
      renderSingleFrame(currentTimeSec)
      postToParent({
        type: "MOTION_TIME_TICK",
        timeSec: currentTimeSec,
        frameIndex: Math.floor(currentTimeSec * fps),
      })
      postToParent({
        type: "MOTION_LAYERS_SNAPSHOT",
        layers: latestLayerDescriptors,
      })
      break

    case "MOTION_PLAY_STATE":
      if (typeof msg.timeSec === "number") {
        currentTimeSec = clamp(msg.timeSec, 0, durationSec)
      } else if (msg.playing && !seamlessLoop && currentTimeSec >= durationSec) {
        currentTimeSec = 0
      }
      isPlaying = msg.playing
      lastPerfNow = performance.now()
      if (!isPlaying) {
        renderSingleFrame(currentTimeSec)
      }
      break

    case "MOTION_RUN_CHECK": {
      const report = runMotionHealthCheck(msg.samples ?? 20)
      postToParent({
        type: "MOTION_CHECK_RESULT",
        requestId: msg.requestId,
        report,
      })
      break
    }

    case "MOTION_CAPTURE_FRAME":
      void captureDeterministicFrameDataUrl(
        msg.timeSec,
        Boolean(msg.supersample),
        msg.mimeType || "image/png",
        msg.durationSec,
        msg.fps,
        msg.opaqueBg
      )
        .then((dataUrl) => {
          postToParent({
            type: "MOTION_FRAME_CAPTURED",
            requestId: msg.requestId,
            frameIndex: msg.frameIndex,
            ok: true,
            dataUrl,
          })
        })
        .catch((err) => {
          postToParent({
            type: "MOTION_FRAME_CAPTURED",
            requestId: msg.requestId,
            frameIndex: msg.frameIndex,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        })
      break

    case "MOTION_WEBCODECS_ENCODE":
      void encodeWebCodecsH264(msg)
      break

    case "MOTION_WEBCODECS_ABORT":
      webCodecsAborted = true
      break
  }
})

requestAnimationFrame(tick)
postToParent({ type: "MOTION_SANDBOX_READY" })
