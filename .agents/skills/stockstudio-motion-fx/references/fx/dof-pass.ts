// Effect 12 (depth of field). The finished frame is copied from the canvas, a
// depth-only view is rendered beside it, and a disc blur is mixed back where the
// lens is out of focus. The blur runs at a fixed height so preview and 4K match.
import * as THREE from "three"

const BLUR_H = 720
/** objects with userData.ssAfterDof sit on this three.js layer and are drawn after the blur */
export const OVERLAY_LAYER = 1
const SAMPLES = 110

export interface DofSettings {
  /** distance from the camera (along the view axis) that stays sharp */
  focus: number
  /** how fast things blur away from the focus distance; 1..3 */
  strength: number
  /** largest blur radius as a fraction of the frame height; 0 switches it off */
  blur: number
  /** how strongly bright lamps spread into round bokeh; 0..10 */
  highlight: number
}

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`
const COC = /* glsl */ `
  uniform sampler2D tDepth; uniform float uNear, uFar, uFocus, uStrength;
  float viewZ(vec2 uv) { return uNear * uFar / (uFar - texture2D(tDepth, uv).x * (uFar - uNear)); }
  float cocAt(float z) { return clamp((abs(1.0 - uFocus / z) - 0.06) * uStrength, 0.0, 1.0); }
`
const GATHER = /* glsl */ `
  ${COC}
  uniform sampler2D tColor; uniform vec2 uTexel; uniform float uRadius, uHighlight; varying vec2 vUv;
  void main() {
    float cz = viewZ(vUv);
    float cr = cocAt(cz) * uRadius;
    vec4 c = texture2D(tColor, vUv);
    float w0 = 1.0 + uHighlight * pow(max(c.r, max(c.g, c.b)), 6.0);
    vec4 sum = c * w0;
    float total = w0;
    for (int i = 0; i < ${SAMPLES}; i++) {
      float r = sqrt((float(i) + 0.5) / float(${SAMPLES})) * uRadius;
      float a = float(i) * 2.39996323;
      vec2 uv = vUv + vec2(cos(a), sin(a)) * r * uTexel;
      vec4 s = texture2D(tColor, uv);
      float sz = viewZ(uv);
      float sr = cocAt(sz) * uRadius;
      // a blurry background must not smear over a sharper object in front of it
      if (sz > cz) sr = min(sr, cr * 2.0);
      float w = smoothstep(r - 1.0, r + 1.0, sr)
        * (1.0 + uHighlight * pow(max(s.r, max(s.g, s.b)), 6.0));
      sum += s * w;
      total += w;
    }
    gl_FragColor = sum / total;
  }
`
const COMPOSITE = /* glsl */ `
  ${COC}
  uniform sampler2D tSharp; uniform sampler2D tBlur; uniform vec2 uTexel; uniform float uRadius; varying vec2 vUv;
  void main() {
    vec4 soft = 0.25 * (
      texture2D(tBlur, vUv + uTexel * vec2(0.8, 0.4)) + texture2D(tBlur, vUv + uTexel * vec2(-0.4, 0.8)) +
      texture2D(tBlur, vUv + uTexel * vec2(-0.8, -0.4)) + texture2D(tBlur, vUv + uTexel * vec2(0.4, -0.8)));
    float k = smoothstep(0.6, 2.2, cocAt(viewZ(vUv)) * uRadius);
    gl_FragColor = mix(texture2D(tSharp, vUv), soft, k);
  }
`

export class DofPass {
  settings: DofSettings | null = null
  private frame: THREE.FramebufferTexture | null = null
  private depth: THREE.WebGLRenderTarget | null = null
  private blurred: THREE.WebGLRenderTarget | null = null
  private quadScene = new THREE.Scene()
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2))
  private gather: THREE.ShaderMaterial
  private composite: THREE.ShaderMaterial

  constructor() {
    const shared = () => ({
      tDepth: { value: null as THREE.Texture | null },
      uNear: { value: 0.1 },
      uFar: { value: 1000 },
      uFocus: { value: 10 },
      uStrength: { value: 1.6 },
      uTexel: { value: new THREE.Vector2() },
      uRadius: { value: 12 },
    })
    const make = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
      new THREE.ShaderMaterial({
        vertexShader: VERT,
        fragmentShader,
        uniforms,
        depthTest: false,
        depthWrite: false,
        blending: THREE.NoBlending,
      })
    this.gather = make(GATHER, { ...shared(), tColor: { value: null }, uHighlight: { value: 5 } })
    this.composite = make(COMPOSITE, { ...shared(), tSharp: { value: null }, tBlur: { value: null } })
    this.quad.frustumCulled = false
    this.quadScene.add(this.quad)
  }

  /** call before the beauty render */
  prepare(scene: THREE.Scene) {
    const on = Boolean(this.settings && this.settings.blur > 0)
    scene.traverse((o) => {
      if (o.userData.ssAfterDof) o.layers.set(on ? OVERLAY_LAYER : 0)
    })
  }

  /** things that are already bokeh (discs) stay crisp: draw them over the blurred frame */
  private overlay(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const mask = camera.layers.mask
    const background = scene.background
    const auto = renderer.autoClear
    camera.layers.set(OVERLAY_LAYER)
    scene.background = null
    renderer.autoClear = false
    renderer.render(scene, camera)
    renderer.autoClear = auto
    scene.background = background
    camera.layers.mask = mask
  }

  private resize(width: number, height: number) {
    if (this.frame && this.frame.image.width === width && this.frame.image.height === height) return
    this.disposeTargets()
    this.frame = new THREE.FramebufferTexture(width, height)
    this.frame.minFilter = this.frame.magFilter = THREE.LinearFilter
    const w = Math.max(1, Math.round((BLUR_H * width) / height))
    this.depth = new THREE.WebGLRenderTarget(w, BLUR_H, { depthTexture: new THREE.DepthTexture(w, BLUR_H) })
    this.blurred = new THREE.WebGLRenderTarget(w, BLUR_H, { depthBuffer: false })
  }

  private blit(renderer: THREE.WebGLRenderer, mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = mat
    renderer.setRenderTarget(target)
    renderer.render(this.quadScene, this.quadCam)
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const s = this.settings
    if (!s || !(s.blur > 0) || renderer.getRenderTarget()) return
    const size = renderer.getDrawingBufferSize(new THREE.Vector2())
    this.resize(size.x, size.y)

    // the signature changed in r165
    const copy = renderer as unknown as { copyFramebufferToTexture: (...args: unknown[]) => void }
    if (Number(THREE.REVISION.replace(/\D/g, "")) >= 165) copy.copyFramebufferToTexture(this.frame)
    else copy.copyFramebufferToTexture(new THREE.Vector2(), this.frame)

    const hidden: THREE.Object3D[] = []
    scene.traverseVisible((o) => {
      // the puddle would redraw its reflection; the floor below supplies its depth
      if (o.userData.ssNoDepth) hidden.push(o)
    })
    for (const o of hidden) o.visible = false
    const prevShadow = renderer.shadowMap.autoUpdate
    const prevAuto = renderer.autoClear
    try {
      renderer.shadowMap.autoUpdate = false
      renderer.autoClear = true
      renderer.setRenderTarget(this.depth)
      renderer.render(scene, camera)

      for (const mat of [this.gather, this.composite]) {
        const u = mat.uniforms
        u.tDepth.value = this.depth!.depthTexture
        u.uNear.value = camera.near
        u.uFar.value = camera.far
        u.uFocus.value = s.focus
        u.uStrength.value = s.strength
        u.uRadius.value = s.blur * BLUR_H
        u.uTexel.value.set(1 / this.blurred!.width, 1 / this.blurred!.height)
      }
      this.gather.uniforms.tColor.value = this.frame
      this.gather.uniforms.uHighlight.value = s.highlight
      this.blit(renderer, this.gather, this.blurred)
      this.composite.uniforms.tSharp.value = this.frame
      this.composite.uniforms.tBlur.value = this.blurred!.texture
      this.blit(renderer, this.composite, null)
      for (const o of hidden) o.visible = true
      this.overlay(renderer, scene, camera)
    } finally {
      for (const o of hidden) o.visible = true
      renderer.shadowMap.autoUpdate = prevShadow
      renderer.autoClear = prevAuto
      renderer.setRenderTarget(null)
    }
  }

  private disposeTargets() {
    this.frame?.dispose()
    this.depth?.depthTexture?.dispose()
    this.depth?.dispose()
    this.blurred?.dispose()
    this.frame = this.depth = this.blurred = null
  }

  /** call when the renderer is thrown away */
  dispose() {
    this.disposeTargets()
    this.settings = null
  }
}
