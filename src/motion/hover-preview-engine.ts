// =============================================================================
// StockStudio Pro — Direct Canvas Hover-to-Play Engine (0ms Boot, 100% WYSIWYG)
//
// Runs the EXACT `preset.starterCode` (`setup` + `renderAt`) directly on a
// lightweight 384x216 card `<canvas>` when hovered (max 1 active at a time):
// - Zero iframe cold-boot delay or `Origin: null` CORS issues
// - Lazy-loads `three` once on first 3D hover (keeps initial app bundle small)
// - Cleanly disposes WebGL resources on mouse-leave (0 idle GPU load)
// =============================================================================

import type { MotionCharacterPreset, MotionParamValues } from "./types"

type ThreeModule = typeof import("three")

interface CompiledPreviewModule {
  params: MotionParamValues
  setup?: (api: Record<string, unknown>) => unknown
  renderAt: (t: number, api: Record<string, unknown>) => void
}

let cachedThreePromise: Promise<ThreeModule> | null = null
const compiledPresetCache = new Map<string, Promise<CompiledPreviewModule>>()
const realPosterCache = new Map<string, string>()
const realPosterPending = new Map<string, Promise<string>>()
let posterQueue: Promise<void> = Promise.resolve()

function loadThreeLazy(): Promise<ThreeModule> {
  if (!cachedThreePromise) {
    cachedThreePromise = import("three")
  }
  return cachedThreePromise
}

// Deterministic math helpers identical to `sandbox-runtime.ts`
function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}
function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}
function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0 || 1e-6), 0, 1)
  return t * t * (3 - 2 * t)
}
function remap(v: number, inMin: number, inMax: number, outMin: number, outMax: number): number {
  const t = clamp((v - inMin) / (inMax - inMin || 1e-6), 0, 1)
  return lerp(outMin, outMax, t)
}
function easeOutCubic(x: number): number {
  return 1 - Math.pow(1 - clamp(x, 0, 1), 3)
}
function easeInOutCubic(x: number): number {
  const t = clamp(x, 0, 1)
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}
function easeOutQuint(x: number): number {
  return 1 - Math.pow(1 - clamp(x, 0, 1), 5)
}
function easeInOutQuint(x: number): number {
  const t = clamp(x, 0, 1)
  return t < 0.5 ? 16 * t * t * t * t * t : 1 - Math.pow(-2 * t + 2, 5) / 2
}
function easeOutBack(x: number): number {
  const t = clamp(x, 0, 1)
  const c1 = 1.70158
  return 1 + (c1 + 1) * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2)
}
function spring(x: number, damping = 6, freq = 10): number {
  const t = clamp(x, 0, 1)
  return 1 - Math.exp(-damping * t) * Math.cos(freq * t)
}
function fract(x: number): number {
  return x - Math.floor(x)
}
function hash3(x: number, y: number, z: number): number {
  return fract(Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123)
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
  const nx00 = lerp(hash3(ix, iy, iz), hash3(ix + 1, iy, iz), ux)
  const nx10 = lerp(hash3(ix, iy + 1, iz), hash3(ix + 1, iy + 1, iz), ux)
  const nx01 = lerp(hash3(ix, iy, iz + 1), hash3(ix + 1, iy, iz + 1), ux)
  const nx11 = lerp(hash3(ix, iy + 1, iz + 1), hash3(ix + 1, iy + 1, iz + 1), ux)
  return lerp(lerp(nx00, nx10, uy), lerp(nx01, nx11, uy), uz) * 2 - 1
}
function noise2D(x: number, y: number): number {
  return noise3D(x, y, 0)
}
function fbm3D(x: number, y: number, z: number, octaves = 4): number {
  let val = 0
  let amp = 0.5
  let freq = 1
  for (let i = 0; i < octaves; i++) {
    val += amp * noise3D(x * freq, y * freq, z * freq)
    freq *= 2.02
    amp *= 0.5
  }
  return val
}

const PREVIEW_MATH = {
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

async function compilePresetModule(
  preset: MotionCharacterPreset,
  threeMod: ThreeModule | null
): Promise<CompiledPreviewModule> {
  const existing = compiledPresetCache.get(preset.id)
  if (existing) return existing

  const promise = (async () => {
    if (threeMod) {
      ;(globalThis as unknown as Record<string, unknown>).THREE = threeMod
    }
    const esm = `const THREE = globalThis.THREE;\n${preset.starterCode}`
    const blob = new Blob([esm], { type: "text/javascript" })
    const url = URL.createObjectURL(blob)
    try {
      const mod = await import(/* @vite-ignore */ url)
      const params: MotionParamValues = {}
      if (Array.isArray(mod.params)) {
        for (const p of mod.params) {
          if (p && typeof p.key === "string") {
            params[p.key] = p.default
          }
        }
      }
      if (typeof mod.renderAt !== "function") {
        throw new Error(`Preset '${preset.id}' missing renderAt(t, api).`)
      }
      return {
        params,
        setup: typeof mod.setup === "function" ? mod.setup : undefined,
        renderAt: mod.renderAt,
      }
    } finally {
      URL.revokeObjectURL(url)
    }
  })()

  compiledPresetCache.set(preset.id, promise)
  promise.catch(() => compiledPresetCache.delete(preset.id))
  return promise
}

export interface HoverPreviewController {
  stop: () => void
}

/**
 * Starts a direct 60fps hover preview on `canvas` using the preset's exact
 * `setup` and `renderAt` implementation. Returns a `stop()` disposer.
 */
export function startDirectHoverPreview(
  canvas: HTMLCanvasElement,
  preset: MotionCharacterPreset,
  callbacks: {
    onReady?: () => void
    onError?: (err: string) => void
  } = {},
  paramOverrides?: MotionParamValues
): HoverPreviewController {
  let stopped = false
  let rafId = 0
  let glRenderer: import("three").WebGLRenderer | null = null
  let glScene: import("three").Scene | null = null

  const width = 400
  const height = 225
  canvas.width = width
  canvas.height = height

  void (async () => {
    try {
      const THREE = preset.dimension === "3d" ? await loadThreeLazy() : null
      if (stopped) return

      const compiled = await compilePresetModule(preset, THREE)
      if (stopped) return

      const duration = Math.max(1, preset.defaultConfig.durationSec)
      const fps = preset.defaultConfig.fps
      const transparentBg = preset.defaultConfig.transparentBg

      let ctx2d: CanvasRenderingContext2D | null = null
      let glCamera: import("three").PerspectiveCamera | null = null

      if (preset.dimension === "2d") {
        ctx2d = canvas.getContext("2d", { alpha: true })
        if (!ctx2d) throw new Error("2D canvas context unavailable.")
      } else if (THREE) {
        glRenderer = new THREE.WebGLRenderer({
          canvas,
          alpha: true,
          antialias: true,
          powerPreference: "high-performance",
        })
        glRenderer.setSize(width, height, false)
        glRenderer.setPixelRatio(1)
        glRenderer.shadowMap.enabled = true
        glRenderer.shadowMap.type = THREE.PCFSoftShadowMap
        glRenderer.toneMapping = THREE.ACESFilmicToneMapping
        glRenderer.toneMappingExposure = 1.08
        glRenderer.outputColorSpace = THREE.SRGBColorSpace

        glScene = new THREE.Scene()
        glCamera = new THREE.PerspectiveCamera(45, width / height, 0.1, 200)
        glCamera.position.set(0, 2.2, 6.5)
        glCamera.lookAt(0, 0, 0)
      }

      const makeApi = (t: number, stateVal: unknown) => {
        const clampedT = ((t % duration) + duration) % duration
        const effectiveParams = paramOverrides
          ? { ...compiled.params, ...paramOverrides }
          : compiled.params
        return {
          t: clampedT,
          progress: clampedT / duration,
          tau: Math.PI * 2,
          width,
          height,
          aspect: width / height,
          fps,
          duration,
          seamlessLoop: true,
          transparentBg,
          params: effectiveParams,
          math: PREVIEW_MATH,
          ctx: ctx2d,
          canvas,
          THREE,
          renderer: glRenderer,
          scene: glScene,
          camera: glCamera,
          state: stateVal,
          refImage: null,
          refTexture: null,
        }
      }

      const userState = compiled.setup ? compiled.setup(makeApi(0, undefined)) : undefined
      if (stopped) return

      let elapsed = duration * 0.12 // start slightly into motion for instant visual punch
      let lastNow = performance.now()
      let notifiedReady = false

      const step = (now: number) => {
        if (stopped) return
        const dt = Math.min(0.08, Math.max(0, (now - lastNow) / 1000))
        lastNow = now
        elapsed = (elapsed + dt) % duration

        const api = makeApi(elapsed, userState)
        if (preset.dimension === "2d" && ctx2d) {
          ctx2d.save()
          ctx2d.setTransform(1, 0, 0, 1, 0, 0)
          ctx2d.clearRect(0, 0, width, height)
          compiled.renderAt(api.t, api)
          ctx2d.restore()
        } else if (preset.dimension === "3d" && glRenderer && glScene && glCamera) {
          if (transparentBg) {
            glScene.background = null
            glRenderer.setClearColor(0x000000, 0)
          }
          compiled.renderAt(api.t, api)
          glRenderer.render(glScene, glCamera)
        }

        if (!notifiedReady) {
          notifiedReady = true
          callbacks.onReady?.()
        }
        rafId = requestAnimationFrame(step)
      }

      rafId = requestAnimationFrame(step)
    } catch (err) {
      if (!stopped) {
        callbacks.onError?.(err instanceof Error ? err.message : String(err))
      }
    }
  })()

  return {
    stop() {
      stopped = true
      if (rafId) cancelAnimationFrame(rafId)
      if (glScene) {
        glScene.traverse((obj) => {
          const mesh = obj as import("three").Mesh
          if (mesh.geometry) mesh.geometry.dispose()
          if (mesh.material) {
            const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
            for (const m of mats) m.dispose()
          }
        })
        glScene = null
      }
      if (glRenderer) {
        glRenderer.dispose()
        glRenderer = null
      }
    },
  }
}

/**
 * Captures a 100% real WYSIWYG thumbnail frame directly from `preset.starterCode`
 * (`setup` + `renderAt(posterTime)`). Runs sequentially through a single shared
 * queue so at most 1 offscreen WebGL context is ever created, then immediately
 * disposes GPU resources and caches the resulting PNG DataURL in memory.
 */
export function captureRealPresetPoster(
  preset: MotionCharacterPreset,
  paramOverrides?: MotionParamValues,
  cacheKey?: string
): Promise<string> {
  const key = cacheKey ? `${preset.id}::${cacheKey}` : preset.id
  const cached = realPosterCache.get(key)
  if (cached) return Promise.resolve(cached)

  const inFlight = realPosterPending.get(key)
  if (inFlight) return inFlight

  const task = new Promise<string>((resolve) => {
    posterQueue = posterQueue
      .catch(() => {})
      .then(async () => {
        const already = realPosterCache.get(key)
        if (already) {
          resolve(already)
          return
        }

        const width = 400
        const height = 225
        const canvas = document.createElement("canvas")
        canvas.width = width
        canvas.height = height

        let glRenderer: import("three").WebGLRenderer | null = null
        let glScene: import("three").Scene | null = null

        try {
          const THREE = preset.dimension === "3d" ? await loadThreeLazy() : null
          const compiled = await compilePresetModule(preset, THREE)

          const duration = Math.max(1, preset.defaultConfig.durationSec)
          const fps = preset.defaultConfig.fps
          const transparentBg = preset.defaultConfig.transparentBg
          const posterTime = duration * 0.32

          let ctx2d: CanvasRenderingContext2D | null = null
          let glCamera: import("three").PerspectiveCamera | null = null

          if (preset.dimension === "2d") {
            ctx2d = canvas.getContext("2d", { alpha: true })
            if (!ctx2d) throw new Error("2D canvas unavailable")
          } else if (THREE) {
            glRenderer = new THREE.WebGLRenderer({
              canvas,
              alpha: true,
              antialias: true,
              preserveDrawingBuffer: true,
              powerPreference: "high-performance",
            })
            glRenderer.setSize(width, height, false)
            glRenderer.setPixelRatio(1)
            glRenderer.shadowMap.enabled = true
            glRenderer.shadowMap.type = THREE.PCFSoftShadowMap
            glRenderer.toneMapping = THREE.ACESFilmicToneMapping
            glRenderer.toneMappingExposure = 1.08
            glRenderer.outputColorSpace = THREE.SRGBColorSpace

            glScene = new THREE.Scene()
            glCamera = new THREE.PerspectiveCamera(45, width / height, 0.1, 200)
            glCamera.position.set(0, 2.2, 6.5)
            glCamera.lookAt(0, 0, 0)
          }

          const effectiveParams = paramOverrides
            ? { ...compiled.params, ...paramOverrides }
            : compiled.params

          const makeApi = (t: number, stateVal: unknown) => ({
            t,
            progress: t / duration,
            tau: Math.PI * 2,
            width,
            height,
            aspect: width / height,
            fps,
            duration,
            seamlessLoop: true,
            transparentBg,
            params: effectiveParams,
            math: PREVIEW_MATH,
            ctx: ctx2d,
            canvas,
            THREE,
            renderer: glRenderer,
            scene: glScene,
            camera: glCamera,
            state: stateVal,
            refImage: null,
            refTexture: null,
          })

          const userState = compiled.setup ? compiled.setup(makeApi(0, undefined)) : undefined
          const api = makeApi(posterTime, userState)

          if (preset.dimension === "2d" && ctx2d) {
            ctx2d.save()
            ctx2d.setTransform(1, 0, 0, 1, 0, 0)
            ctx2d.clearRect(0, 0, width, height)
            compiled.renderAt(posterTime, api)
            ctx2d.restore()
          } else if (preset.dimension === "3d" && glRenderer && glScene && glCamera) {
            if (transparentBg) {
              glScene.background = null
              glRenderer.setClearColor(0x000000, 0)
            }
            compiled.renderAt(posterTime, api)
            glRenderer.render(glScene, glCamera)
          }

          const dataUrl = canvas.toDataURL("image/png")
          realPosterCache.set(key, dataUrl)
          resolve(dataUrl)
        } catch {
          resolve("")
        } finally {
          if (glScene) {
            glScene.traverse((obj) => {
              const mesh = obj as import("three").Mesh
              if (mesh.geometry) mesh.geometry.dispose()
              if (mesh.material) {
                const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
                for (const m of mats) m.dispose()
              }
            })
            glScene = null
          }
          if (glRenderer) {
            glRenderer.dispose()
            glRenderer = null
          }
          realPosterPending.delete(key)
        }
      })
  })

  realPosterPending.set(key, task)
  return task
}
