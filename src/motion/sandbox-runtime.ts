// =============================================================================
// StockStudio Pro — Isolated motlab Sandbox Runtime (`motion-sandbox.html`)
//
// Executes deterministic `renderAt(t, api)` scenes in 2D Canvas or 3D WebGL2
// (Three.js + GLSL), runs automated `motlab check` frame-by-frame motion QA,
// and captures 2x SSAA frames for deterministic export.
// =============================================================================

import * as THREE from "three"
import type {
  MotionCheckFinding,
  MotionCheckReport,
  MotionDimension,
  MotionParamControl,
  MotionParamValues,
  MotionRefAsset,
  ParentToSandboxMessage,
  SandboxToParentMessage,
} from "./types"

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
// Deterministic Procedural Math, Easing & Noise (`motlab` toolkit)
// -----------------------------------------------------------------------------

function fract(x: number): number {
  return x - Math.floor(x)
}

function hash3(x: number, y: number, z: number): number {
  const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123
  return fract(h)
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
let userState: unknown = undefined

let refImageEls: HTMLImageElement[] = []
let refTextures: THREE.Texture[] = []
let refAssetNames: string[] = []

let activeModule: CompiledSceneModule | null = null
let isPlaying = true
let currentTimeSec = 0
let lastPerfNow = 0
let lastReportedTickMs = 0
let activeBlobUrl: string | null = null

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
  for (const tex of refTextures) {
    tex.dispose()
  }
  refTextures = []
  refImageEls = []
  refAssetNames = []

  if (glScene) {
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

function buildApiObject(t: number): Record<string, unknown> {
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
    aspect: canvasWidth / Math.max(1, canvasHeight),
    fps,
    duration: safeDur,
    seamlessLoop,
    transparentBg,
    params: paramValues,
    math: MATH_HELPERS,
    camera2d: buildCamera2dHelper(ctx2d, clampedT),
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
    const api = buildApiObject(timeSec)
    if (activeDimension === "2d" && ctx2d) {
      ctx2d.save()
      ctx2d.setTransform(scaleFactor, 0, 0, scaleFactor, 0, 0)
      ctx2d.clearRect(0, 0, canvasWidth, canvasHeight)
      activeModule.renderAt(api.t as number, api)
      ctx2d.restore()
    } else if (activeDimension === "3d" && glRenderer && glScene && glCamera) {
      if (transparentBg) {
        glScene.background = null
        glRenderer.setClearColor(0x000000, 0)
      }
      activeModule.renderAt(api.t as number, api)
      glRenderer.render(glScene, glCamera)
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
  mimeType: "image/png" | "image/webp"
): Promise<string> {
  const canSupersample = supersample && Math.max(canvasWidth, canvasHeight) * 2 <= 4320
  const factor = canSupersample ? 2 : 1

  if (factor === 2) {
    if (activeDimension === "2d") {
      stageCanvas.width = canvasWidth * 2
      stageCanvas.height = canvasHeight * 2
    } else if (glRenderer) {
      glRenderer.setSize(canvasWidth * 2, canvasHeight * 2, false)
    }
  }

  const ok = renderSingleFrame(timeSec, factor)

  let targetCanvas: HTMLCanvasElement = stageCanvas
  if (ok && factor === 2) {
    if (!downsampleCanvas) {
      downsampleCanvas = document.createElement("canvas")
      downsampleCtx = downsampleCanvas.getContext("2d")
    }
    if (downsampleCanvas && downsampleCtx) {
      downsampleCanvas.width = canvasWidth
      downsampleCanvas.height = canvasHeight
      downsampleCtx.clearRect(0, 0, canvasWidth, canvasHeight)
      downsampleCtx.imageSmoothingEnabled = true
      downsampleCtx.imageSmoothingQuality = "high"
      downsampleCtx.drawImage(stageCanvas, 0, 0, canvasWidth, canvasHeight)
      targetCanvas = downsampleCanvas
    }
  }

  if (factor === 2) {
    if (activeDimension === "2d") {
      stageCanvas.width = canvasWidth
      stageCanvas.height = canvasHeight
    } else if (glRenderer) {
      glRenderer.setSize(canvasWidth, canvasHeight, false)
    }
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
// `motlab` Fast GPU WebCodecs H.264 High-Profile Annex-B Encoder
// -----------------------------------------------------------------------------

interface WebCodecsChunkLike {
  readonly byteLength: number
  copyTo(destination: BufferSource): void
}

interface WebCodecsChunkMetaLike {
  decoderConfig?: {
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

// ITU-T H.264 Table A-1 levels (High Profile `avc1.6400xx`) matching `motlab/src/codecs.js`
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
  const bitrate = defaultH264Bitrate(encW, encH, encFps)
  const codec = h264CodecString(encW, encH, encFps, bitrate)

  const baseConfig: Omit<WebCodecsEncoderConfigLike, "hardwareAcceleration"> = {
    codec,
    width: encW,
    height: encH,
    bitrate,
    bitrateMode: "variable",
    framerate: encFps,
    latencyMode: "quality",
    avc: { format: "annexb" },
  }

  let selectedConfig: WebCodecsEncoderConfigLike | null = null
  let encoderMode: "hardware" | "software" = "hardware"

  for (const accel of ["prefer-hardware", "prefer-software"] as const) {
    try {
      const candidate: WebCodecsEncoderConfigLike = {
        ...baseConfig,
        hardwareAcceleration: accel,
      }
      const res = await VideoEncoderCtor.isConfigSupported(candidate)
      if (res?.supported) {
        selectedConfig = candidate
        encoderMode = accel === "prefer-hardware" ? "hardware" : "software"
        break
      }
    } catch {
      // Try next acceleration mode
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
  isPlaying = false

  const canSupersample = Boolean(msg.supersample) && Math.max(encW, encH) * 2 <= 4320
  const factor = canSupersample ? 2 : 1
  const needsResizeBlit = factor === 2 || canvasWidth !== encW || canvasHeight !== encH

  const chunks: Uint8Array[] = []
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
        const bytes = new Uint8Array(chunk.byteLength)
        chunk.copyTo(bytes)
        chunks.push(bytes)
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
        downsampleCtx.clearRect(0, 0, encW, encH)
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

    if (totalBytes === 0 || chunks.length === 0) {
      throw new Error("WEBCODECS_EMPTY_OUTPUT: VideoEncoder produced 0 Annex-B bytes.")
    }

    const merged = new Uint8Array(totalBytes)
    let offset = 0
    for (let i = 0; i < chunks.length; i++) {
      merged.set(chunks[i], offset)
      offset += chunks[i].byteLength
    }

    postToParent(
      {
        type: "MOTION_WEBCODECS_DONE",
        requestId: msg.requestId,
        ok: true,
        annexBBuffer: merged.buffer,
        fullRange,
        encoderMode,
      },
      [merged.buffer]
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
    currentTimeSec = savedTime
    renderSingleFrame(currentTimeSec)
    isPlaying = wasPlaying
    lastPerfNow = performance.now()
  }
}

// -----------------------------------------------------------------------------
// `motlab check` — Automated Frame-by-Frame Motion, Easing & Loop QA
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
      glRenderer.toneMappingExposure = 1.08
      glRenderer.outputColorSpace = THREE.SRGBColorSpace

      glScene = new THREE.Scene()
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
      transparentBg = msg.transparentBg
      durationSec = Math.max(0.5, msg.durationSec)
      fps = Math.max(1, msg.fps)
      seamlessLoop = msg.seamlessLoop
      if (!isPlaying) {
        renderSingleFrame(currentTimeSec)
      }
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
        msg.mimeType || "image/png"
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
