// =============================================================================
// StockStudio Pro — Direct Canvas Hover-to-Play Engine (0ms Boot, 100% WYSIWYG)
// =============================================================================

import { createRealismKit } from "./fx"
import type { MotionParamValues, MotionPreviewableSpec } from "./types"

type ThreeModule = typeof import("three")

interface CompiledPreviewModule {
  params: MotionParamValues
  setup?: (api: Record<string, unknown>) => unknown
  renderAt: (t: number, api: Record<string, unknown>) => void
}

let cachedThreePromise: Promise<ThreeModule> | null = null
let cachedThreeCompat: Record<string, unknown> | null = null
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

function buildPreviewThreeCompat(THREE: ThreeModule): Record<string, unknown> {
  if (cachedThreeCompat) return cachedThreeCompat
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
        const pos = this.attributes.position as import("three").BufferAttribute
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
  cachedThreeCompat = compat
  return compat
}

function createPreviewStudioEnv(
  THREE: ThreeModule,
  renderer: import("three").WebGLRenderer
): import("three").WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer)
  const envScene = new THREE.Scene()
  envScene.background = new THREE.Color(0x1b212c)

  const panelGeo = new THREE.BoxGeometry(1, 1, 1)
  const panels: Array<{ pos: [number, number, number]; scale: [number, number, number]; color: number }> = [
    { pos: [0, 8, 2], scale: [14, 0.4, 8], color: 0xffe4c4 },
    { pos: [-9, 4, -4], scale: [0.4, 7, 10], color: 0x9ec5ff },
    { pos: [9, 3, 5], scale: [0.4, 6, 9], color: 0xffd199 },
  ]
  const panelMats: import("three").MeshBasicMaterial[] = []
  for (const p of panels) {
    const mat = new THREE.MeshBasicMaterial({ color: p.color })
    panelMats.push(mat)
    const mesh = new THREE.Mesh(panelGeo, mat)
    mesh.position.set(p.pos[0], p.pos[1], p.pos[2])
    mesh.scale.set(p.scale[0], p.scale[1], p.scale[2])
    envScene.add(mesh)
  }

  const target = pmrem.fromScene(envScene, 0.04)
  panelGeo.dispose()
  for (const m of panelMats) m.dispose()
  pmrem.dispose()
  return target
}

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
function hash2(x: number, y: number): number {
  return hash3(x, y, 0.5)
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
  hash2,
  noise2D,
  noise3D,
  fbm3D,
}

function createPreviewLayerFn(
  dimension: "2d" | "3d",
  getCtx2d: () => CanvasRenderingContext2D | null,
  getThree: () => ThreeModule | null,
  getScene: () => import("three").Scene | null
) {
  const groups3d = new Map<string, import("three").Group>()
  return (rawId: string, ...rest: unknown[]) => {
    const cleanId = String(rawId || "layer").trim().toLowerCase() || "layer"
    let drawFn: ((target: unknown) => void) | null = null
    for (const arg of rest) {
      if (typeof arg === "function") {
        drawFn = arg as (target: unknown) => void
      }
    }

    if (dimension === "3d") {
      const THREE = getThree()
      const scene = getScene()
      if (!THREE || !scene) return null
      const existing = groups3d.get(cleanId)
      if (existing) {
        if (existing.parent !== scene) scene.add(existing)
        return existing
      }
      const group = new THREE.Group()
      group.name = cleanId
      scene.add(group)
      groups3d.set(cleanId, group)
      if (drawFn) drawFn(group)
      return group
    }

    const ctx2d = getCtx2d()
    if (ctx2d && drawFn) {
      ctx2d.save()
      try {
        drawFn(ctx2d)
      } finally {
        ctx2d.restore()
      }
    }
    return null
  }
}

async function compilePresetModule(
  spec: MotionPreviewableSpec,
  threeCompat: Record<string, unknown> | null
): Promise<CompiledPreviewModule> {
  const existing = compiledPresetCache.get(spec.id)
  if (existing) return existing

  const promise = (async () => {
    if (threeCompat) {
      ;(globalThis as unknown as Record<string, unknown>).THREE = threeCompat
    }
    const esm = `${spec.starterCode}`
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
        throw new Error(`Style '${spec.id}' missing renderAt(t, api).`)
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

  compiledPresetCache.set(spec.id, promise)
  promise.catch(() => compiledPresetCache.delete(spec.id))
  return promise
}

export interface HoverPreviewController {
  stop: () => void
}

export function startDirectHoverPreview(
  canvas: HTMLCanvasElement,
  spec: MotionPreviewableSpec,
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
  let glEnvTarget: import("three").WebGLRenderTarget | null = null
  const realism = createRealismKit()
  let sceneRendering = false

  const width = 400
  const height = 225
  canvas.width = width
  canvas.height = height

  void (async () => {
    try {
      const THREE = spec.dimension === "3d" ? await loadThreeLazy() : null
      if (stopped) return

      const threeCompat = THREE ? buildPreviewThreeCompat(THREE) : null
      const compiled = await compilePresetModule(spec, threeCompat)
      if (stopped) return

      const duration = Math.max(1, spec.defaultConfig.durationSec)
      const fps = spec.defaultConfig.fps
      const transparentBg = spec.defaultConfig.transparentBg

      let ctx2d: CanvasRenderingContext2D | null = null
      let glCamera: import("three").PerspectiveCamera | null = null

      if (spec.dimension === "2d") {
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
        glEnvTarget = createPreviewStudioEnv(THREE, glRenderer)
        glScene.environment = glEnvTarget.texture
        glCamera = new THREE.PerspectiveCamera(45, width / height, 0.1, 200)
        glCamera.position.set(0, 2.2, 6.5)
        glCamera.lookAt(0, 0, 0)
      }

      const previewLayerFn = createPreviewLayerFn(
        spec.dimension,
        () => ctx2d,
        () => THREE,
        () => glScene
      )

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
          fx: {
            ...realism.api({
              scene: glScene,
              transparentBg,
              isRendering: () => sceneRendering,
            }),
          },
          layer: previewLayerFn,
          ctx: ctx2d,
          canvas,
          THREE: threeCompat,
          renderer: glRenderer,
          scene: glScene,
          camera: glCamera,
          state: stateVal,
          refImage: null,
          refTexture: null,
          refImages: [],
          refTextures: [],
        }
      }

      const userState = compiled.setup ? compiled.setup(makeApi(0, undefined)) : undefined
      if (stopped) return

      let elapsed = duration * 0.12
      let lastNow = performance.now()
      let notifiedReady = false

      const step = (now: number) => {
        if (stopped) return
        const dt = Math.min(0.08, Math.max(0, (now - lastNow) / 1000))
        lastNow = now
        elapsed = (elapsed + dt) % duration

        const api = makeApi(elapsed, userState)
        if (spec.dimension === "2d" && ctx2d) {
          ctx2d.save()
          ctx2d.setTransform(1, 0, 0, 1, 0, 0)
          ctx2d.clearRect(0, 0, width, height)
          sceneRendering = true
          try {
            compiled.renderAt(api.t, api)
          } finally {
            sceneRendering = false
          }
          ctx2d.restore()
        } else if (spec.dimension === "3d" && glRenderer && glScene && glCamera) {
          if (transparentBg) {
            glScene.background = null
            glRenderer.setClearColor(0x000000, 0)
          }
          sceneRendering = true
          try {
            compiled.renderAt(api.t, api)
          } finally {
            sceneRendering = false
          }
          realism.beforeRender(glRenderer, glScene, api.progress * Math.PI * 2)
          glRenderer.render(glScene, glCamera)
          realism.afterRender(glRenderer, glScene, glCamera)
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
      realism.reset()
      if (glEnvTarget) {
        glEnvTarget.dispose()
        glEnvTarget = null
      }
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

export function captureRealPresetPoster(
  spec: MotionPreviewableSpec,
  paramOverrides?: MotionParamValues,
  cacheKey?: string
): Promise<string> {
  const key = cacheKey ? `${spec.id}::${cacheKey}` : spec.id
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
        let glEnvTarget: import("three").WebGLRenderTarget | null = null
        const realism = createRealismKit()
        let sceneRendering = false

        try {
          const THREE = spec.dimension === "3d" ? await loadThreeLazy() : null
          const threeCompat = THREE ? buildPreviewThreeCompat(THREE) : null
          const compiled = await compilePresetModule(spec, threeCompat)

          const duration = Math.max(1, spec.defaultConfig.durationSec)
          const fps = spec.defaultConfig.fps
          const transparentBg = spec.defaultConfig.transparentBg
          const posterTime = duration * 0.32

          let ctx2d: CanvasRenderingContext2D | null = null
          let glCamera: import("three").PerspectiveCamera | null = null

          if (spec.dimension === "2d") {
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
            glEnvTarget = createPreviewStudioEnv(THREE, glRenderer)
            glScene.environment = glEnvTarget.texture
            glCamera = new THREE.PerspectiveCamera(45, width / height, 0.1, 200)
            glCamera.position.set(0, 2.2, 6.5)
            glCamera.lookAt(0, 0, 0)
          }

          const effectiveParams = paramOverrides
            ? { ...compiled.params, ...paramOverrides }
            : compiled.params

          const previewLayerFn = createPreviewLayerFn(
            spec.dimension,
            () => ctx2d,
            () => THREE,
            () => glScene
          )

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
            fx: {
              ...realism.api({
                scene: glScene,
                transparentBg,
                isRendering: () => sceneRendering,
              }),
            },
            layer: previewLayerFn,
            ctx: ctx2d,
            canvas,
            THREE: threeCompat,
            renderer: glRenderer,
            scene: glScene,
            camera: glCamera,
            state: stateVal,
            refImage: null,
            refTexture: null,
            refImages: [],
            refTextures: [],
          })

          const userState = compiled.setup ? compiled.setup(makeApi(0, undefined)) : undefined
          const api = makeApi(posterTime, userState)

          if (spec.dimension === "2d" && ctx2d) {
            ctx2d.save()
            ctx2d.setTransform(1, 0, 0, 1, 0, 0)
            ctx2d.clearRect(0, 0, width, height)
            sceneRendering = true
            try {
              compiled.renderAt(posterTime, api)
            } finally {
              sceneRendering = false
            }
            ctx2d.restore()
          } else if (spec.dimension === "3d" && glRenderer && glScene && glCamera) {
            if (transparentBg) {
              glScene.background = null
              glRenderer.setClearColor(0x000000, 0)
            }
            sceneRendering = true
            try {
              compiled.renderAt(posterTime, api)
            } finally {
              sceneRendering = false
            }
            realism.beforeRender(glRenderer, glScene, api.progress * Math.PI * 2)
            glRenderer.render(glScene, glCamera)
            realism.afterRender(glRenderer, glScene, glCamera)
          }

          const dataUrl = canvas.toDataURL("image/png")
          realPosterCache.set(key, dataUrl)
          resolve(dataUrl)
        } catch {
          resolve("")
        } finally {
          realism.reset()
          if (glEnvTarget) {
            glEnvTarget.dispose()
            glEnvTarget = null
          }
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
