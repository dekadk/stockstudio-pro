// StockStudio Pro realism kit: the api.fx additions for `dimension = "3d"`
// plus the two host hooks renderSingleFrame() has to call.
import * as THREE from "three"
import { ContactShadow, type ContactShadowOptions } from "./contact-shadow"
import { DofPass, type DofSettings } from "./dof-pass"
import { GlowPass } from "./glow-pass"
import { applyFresnelRim, createLeafGeometry, createLeafMaterial, type LeafOptions, type RimOptions } from "./material-patches"
import { createPuddle, type PuddleOptions } from "./puddle"
import { createSurfaceMaterial, type SurfaceKind, type SurfaceOptions } from "./surface-maps"

export { buildFullscreenFragment } from "./shader-header"

export interface SunOptions {
  /** 0 = from the camera side, 180 = straight behind the subject */
  azimuth?: number
  /** degrees above the horizon; 15..30 reads as late afternoon */
  elevation?: number
  color?: string
  intensity?: number
  /** half-width of the shadowed area, world units */
  area?: number
}

export interface RealismContext {
  scene: THREE.Scene | null
  transparentBg: boolean
  /** true while renderAt() runs */
  isRendering: () => boolean
}

export function createRealismKit() {
  const glowPass = new GlowPass()
  const dofPass = new DofPass()
  let contacts: ContactShadow[] = []
  let puddles: THREE.Mesh[] = []
  let textures: THREE.Texture[] = []
  let autoShadows = false

  const need3d = (ctx: RealismContext, name: string): THREE.Scene => {
    if (ctx.isRendering() && name !== "fog") throw new Error(`api.fx.${name}() must be called in setup(api), not in renderAt.`)
    if (!ctx.scene) throw new Error(`api.fx.${name}() only works with \`export const dimension = "3d"\`.`)
    return ctx.scene
  }

  return {
    /** spread into api.fx */
    api(ctx: RealismContext) {
      return {
        sun(o: SunOptions = {}) {
          const scene = need3d(ctx, "sun")
          const az = THREE.MathUtils.degToRad(o.azimuth ?? 145)
          const el = THREE.MathUtils.degToRad(o.elevation ?? 24)
          const area = o.area ?? 8
          const light = new THREE.DirectionalLight(o.color ?? "#ffc98a", o.intensity ?? 3.2)
          light.position
            .set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el))
            .multiplyScalar(area * 3)
          light.castShadow = true
          light.shadow.mapSize.set(2048, 2048)
          const cam = light.shadow.camera
          cam.left = cam.bottom = -area
          cam.right = cam.top = area
          cam.near = 0.5
          cam.far = area * 7
          light.shadow.bias = -0.0002
          light.shadow.normalBias = 0.025
          light.shadow.radius = 3
          scene.add(light)
          autoShadows = true
          return light
        },
        surface(kind: SurfaceKind, o: SurfaceOptions = {}) {
          need3d(ctx, "surface")
          const built = createSurfaceMaterial(kind, o)
          textures.push(...built.textures)
          return built.material
        },
        contactShadow(object: THREE.Object3D, o: ContactShadowOptions = {}) {
          const scene = need3d(ctx, "contactShadow")
          const shadow = new ContactShadow(object, o)
          contacts.push(shadow)
          ;(o.parent ?? scene).add(shadow.mesh)
          return shadow.mesh
        },
        /** add the returned mesh to your "background" layer group */
        puddle(o: PuddleOptions = {}) {
          const scene = need3d(ctx, "puddle")
          const mesh = createPuddle(o)
          puddles.push(mesh)
          scene.add(mesh)
          return mesh
        },
        leafMaterial: (o: LeafOptions = {}) => createLeafMaterial(o),
        leafGeometry: (length?: number, width?: number) => createLeafGeometry(length, width),
        rim: (target: THREE.Object3D | THREE.Material, o: RimOptions = {}) => applyFresnelRim(target, o),
        fog(o: { color?: string; near?: number; far?: number } = {}) {
          const scene = need3d(ctx, "fog")
          // fog would paint over a transparent export
          if (ctx.transparentBg) return
          const color = new THREE.Color(o.color ?? "#c9a98a")
          scene.fog = new THREE.Fog(color, o.near ?? 8, o.far ?? 40)
          if (!scene.background) scene.background = color.clone()
        },
        /** returns the live settings; change them in renderAt to pull focus */
        dof(o: Partial<DofSettings> = {}) {
          need3d(ctx, "dof")
          dofPass.settings = { focus: 12, strength: 1.6, blur: 0.016, highlight: 5, ...o }
          return dofPass.settings
        },
        glow(object: THREE.Object3D, o: { strength?: number; spread?: number } = {}) {
          object.userData.ssGlow = true
          if (o.strength !== undefined) glowPass.strength = o.strength
          if (o.spread !== undefined) glowPass.spread = o.spread
          return object
        },
      }
    },

    /** after renderAt() and layer offsets, before renderer.render() */
    beforeRender(renderer: THREE.WebGLRenderer, scene: THREE.Scene, phase: number) {
      if (autoShadows) {
        scene.traverse((o) => {
          const mesh = o as THREE.Mesh
          if (!mesh.isMesh || o.userData.ssNoShadow) return
          const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.Material
          if ((mat as THREE.ShaderMaterial).isShaderMaterial || mat.transparent) return
          mesh.castShadow = true
          mesh.receiveShadow = true
        })
      }
      for (const p of puddles) (p.material as THREE.ShaderMaterial).uniforms.uPhase.value = phase
      for (const c of contacts) c.update(renderer)
      dofPass.prepare(scene)
    },

    /** after the beauty render(s) */
    afterRender(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
      dofPass.render(renderer, scene, camera)
      glowPass.render(renderer, scene, camera)
    },

    /** call from disposeThreeResources(), before the renderer is disposed */
    reset() {
      for (const c of contacts) c.dispose()
      for (const p of puddles) (p as unknown as { dispose?: () => void }).dispose?.()
      for (const t of textures) t.dispose()
      glowPass.dispose()
      dofPass.dispose()
      contacts = []
      puddles = []
      textures = []
      autoShadows = false
    },
  }
}
