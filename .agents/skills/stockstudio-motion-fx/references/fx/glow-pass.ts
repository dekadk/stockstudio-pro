// Effect 10 (emissive bloom). Only objects marked with api.fx.glow() bloom.
// The base image is untouched: the halo is screened on top, keeping alpha.
// Blur targets have a fixed height, so preview and 4K export look the same.
import * as THREE from "three"

const BASE_H = 540
const LEVELS = 5

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`
const DOWN = /* glsl */ `
  uniform sampler2D tSrc; uniform vec2 uTexel; varying vec2 vUv;
  void main() {
    vec4 s = texture2D(tSrc, vUv) * 4.0;
    s += texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0));
    s += texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0));
    s += texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0));
    s += texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0));
    gl_FragColor = s / 8.0;
  }
`
const UP = /* glsl */ `
  uniform sampler2D tSrc; uniform sampler2D tAdd; uniform vec2 uTexel; uniform float uSpread; varying vec2 vUv;
  void main() {
    vec4 s = vec4(0.0);
    for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
      float w = (x == 0 ? 2.0 : 1.0) * (y == 0 ? 2.0 : 1.0);
      s += texture2D(tSrc, vUv + uTexel * vec2(float(x), float(y))) * w;
    }
    gl_FragColor = texture2D(tAdd, vUv) + s / 16.0 * uSpread;
  }
`
const COMPOSITE = /* glsl */ `
  uniform sampler2D tSrc; uniform float uStrength; varying vec2 vUv;
  vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
  void main() {
    vec3 c = pow(aces(texture2D(tSrc, vUv).rgb * uStrength), vec3(1.0 / 2.2));
    gl_FragColor = vec4(c, max(c.r, max(c.g, c.b)));
  }
`

export class GlowPass {
  strength = 0.45
  spread = 0.85
  private source: THREE.WebGLRenderTarget | null = null
  private down: THREE.WebGLRenderTarget[] = []
  private up: THREE.WebGLRenderTarget[] = []
  private aspect = 0
  private quadScene = new THREE.Scene()
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2))
  private black = new THREE.MeshBasicMaterial({ color: 0x000000, fog: false, side: THREE.DoubleSide })
  private mats: { down: THREE.ShaderMaterial; up: THREE.ShaderMaterial; comp: THREE.ShaderMaterial }

  constructor() {
    const make = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
      new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false })
    this.mats = {
      down: make(DOWN, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } }),
      up: make(UP, { tSrc: { value: null }, tAdd: { value: null }, uTexel: { value: new THREE.Vector2() }, uSpread: { value: 1 } }),
      comp: make(COMPOSITE, { tSrc: { value: null }, uStrength: { value: 1 } }),
    }
    const c = this.mats.comp
    c.transparent = true
    c.blending = THREE.CustomBlending
    c.blendSrc = THREE.OneFactor
    c.blendDst = THREE.OneMinusSrcColorFactor
    c.blendSrcAlpha = THREE.OneFactor
    c.blendDstAlpha = THREE.OneMinusSrcAlphaFactor
    this.quad.frustumCulled = false
    this.quadScene.add(this.quad)
  }

  private resize(aspect: number) {
    if (this.source && Math.abs(aspect - this.aspect) < 1e-4) return
    this.disposeTargets()
    this.aspect = aspect
    const make = (w: number, h: number, depth: boolean) =>
      new THREE.WebGLRenderTarget(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)), {
        type: THREE.HalfFloatType,
        depthBuffer: depth,
      })
    const w = BASE_H * aspect
    this.source = make(w, BASE_H, true)
    for (let i = 0; i < LEVELS; i++) {
      const k = 2 << i
      this.down.push(make(w / k, BASE_H / k, false))
      this.up.push(make(w / k, BASE_H / k, false))
    }
  }

  private blit(renderer: THREE.WebGLRenderer, mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = mat
    renderer.setRenderTarget(target)
    renderer.render(this.quadScene, this.quadCam)
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    let hasGlow = false
    scene.traverseVisible((o) => {
      if (o.userData.ssGlow) hasGlow = true
    })
    if (!hasGlow) return
    this.resize(camera.aspect)

    const swapped: Array<[THREE.Mesh, THREE.Material | THREE.Material[]]> = []
    const hidden: THREE.Object3D[] = []
    const visit = (o: THREE.Object3D, glowing: boolean) => {
      if (!o.visible) return
      const glow = glowing || Boolean(o.userData.ssGlow)
      const mesh = o as THREE.Mesh
      const drawable = mesh.isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine || (o as THREE.Sprite).isSprite
      if (drawable && (o.userData.ssNoBloom || !glow)) {
        const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.Material
        // opaque meshes still have to occlude lamps behind them
        if (mesh.isMesh && !o.userData.ssNoBloom && !mat.transparent && mat.depthWrite) {
          swapped.push([mesh, mesh.material])
          mesh.material = this.black
        } else {
          hidden.push(o)
          o.visible = false
          return
        }
      }
      for (const child of o.children) visit(child, glow)
    }
    for (const child of scene.children) visit(child, false)

    const prevTarget = renderer.getRenderTarget()
    const prevColor = renderer.getClearColor(new THREE.Color())
    const prevAlpha = renderer.getClearAlpha()
    const prevAuto = renderer.autoClear
    const prevShadow = renderer.shadowMap.autoUpdate
    const prevBg = scene.background
    const prevFog = scene.fog
    try {
      scene.background = null
      scene.fog = null
      renderer.shadowMap.autoUpdate = false
      renderer.autoClear = true
      renderer.setClearColor(0x000000, 0)
      renderer.setRenderTarget(this.source)
      renderer.render(scene, camera)

      let src = this.source!
      for (let i = 0; i < LEVELS; i++) {
        this.mats.down.uniforms.tSrc.value = src.texture
        this.mats.down.uniforms.uTexel.value.set(1 / src.width, 1 / src.height)
        this.blit(renderer, this.mats.down, this.down[i])
        src = this.down[i]
      }
      for (let i = LEVELS - 2; i >= 0; i--) {
        this.mats.up.uniforms.tSrc.value = src.texture
        this.mats.up.uniforms.tAdd.value = this.down[i].texture
        this.mats.up.uniforms.uTexel.value.set(1 / src.width, 1 / src.height)
        this.mats.up.uniforms.uSpread.value = this.spread
        this.blit(renderer, this.mats.up, this.up[i])
        src = this.up[i]
      }
      this.mats.comp.uniforms.tSrc.value = src.texture
      this.mats.comp.uniforms.uStrength.value = this.strength
      renderer.autoClear = false
      this.blit(renderer, this.mats.comp, prevTarget)
    } finally {
      for (const [mesh, mat] of swapped) mesh.material = mat
      for (const o of hidden) o.visible = true
      scene.background = prevBg
      scene.fog = prevFog
      renderer.shadowMap.autoUpdate = prevShadow
      renderer.autoClear = prevAuto
      renderer.setClearColor(prevColor, prevAlpha)
      renderer.setRenderTarget(prevTarget)
    }
  }

  private disposeTargets() {
    this.source?.dispose()
    for (const t of [...this.down, ...this.up]) t.dispose()
    this.source = null
    this.down = []
    this.up = []
  }

  /** call when the renderer is thrown away */
  dispose() {
    this.disposeTargets()
    this.strength = 0.45
    this.spread = 0.85
  }
}
