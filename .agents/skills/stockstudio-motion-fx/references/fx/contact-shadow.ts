// Effect 04, the "object sits on the ground" half: a soft top-down occlusion
// map rendered from below the object every frame (works with drag and motion).
import * as THREE from "three"

export interface ContactShadowOptions {
  /** ground height */
  y?: number
  /** side length of the square, world units */
  size?: number
  /** how high above the ground still darkens it */
  reach?: number
  opacity?: number
  /** blur radius as a fraction of size */
  softness?: number
  /** layer group that should own the shadow plane */
  parent?: THREE.Object3D
}

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`
const BLUR = /* glsl */ `
  uniform sampler2D tSrc; uniform vec2 uStep; varying vec2 vUv;
  void main() {
    float a = 0.0; float total = 0.0;
    for (int i = -8; i <= 8; i++) {
      float w = exp(-float(i * i) / 24.0);
      a += texture2D(tSrc, vUv + uStep * float(i)).a * w; total += w;
    }
    gl_FragColor = vec4(0.0, 0.0, 0.0, a / total);
  }
`

export class ContactShadow {
  readonly mesh: THREE.Mesh
  private a = new THREE.WebGLRenderTarget(512, 512)
  private b = new THREE.WebGLRenderTarget(512, 512)
  private cam: THREE.OrthographicCamera
  private quadScene = new THREE.Scene()
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2))
  private blur = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: BLUR,
    uniforms: { tSrc: { value: null }, uStep: { value: new THREE.Vector2() } },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  })
  private depth = new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      varying float vH;
      void main() {
        #include <begin_vertex>
        #include <project_vertex>
        vH = gl_Position.z / gl_Position.w * 0.5 + 0.5;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vH;
      void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0 - vH); }
    `,
    side: THREE.DoubleSide,
    blending: THREE.NoBlending,
  })
  private softness: number
  private size: number
  private groundY = 0

  constructor(
    private target: THREE.Object3D,
    opts: ContactShadowOptions = {}
  ) {
    this.size = opts.size ?? 6
    this.softness = opts.softness ?? 0.025
    const reach = opts.reach ?? 1.2
    const half = this.size / 2
    this.cam = new THREE.OrthographicCamera(-half, half, half, -half, 0, reach)
    this.cam.rotation.x = Math.PI / 2
    this.cam.position.y = opts.y ?? 0
    const geo = new THREE.PlaneGeometry(this.size, this.size).rotateX(Math.PI / 2)
    this.mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        map: this.a.texture,
        transparent: true,
        opacity: opts.opacity ?? 0.85,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      })
    )
    this.mesh.scale.y = -1
    // above the puddle plane, so objects stay grounded on water too
    this.groundY = (opts.y ?? 0) + 0.012
    this.mesh.position.y = this.groundY
    this.mesh.renderOrder = 2
    this.mesh.name = "floor-contact-shadow"
    this.mesh.userData.ssNoBloom = true
    this.mesh.userData.ssNoShadow = true
    this.quad.frustumCulled = false
    this.quadScene.add(this.quad)
  }

  update(renderer: THREE.WebGLRenderer) {
    let shown = true
    for (let o: THREE.Object3D | null = this.target; o; o = o.parent) if (!o.visible) shown = false

    this.target.updateWorldMatrix(true, true)
    const center = new THREE.Box3().setFromObject(this.target).getCenter(new THREE.Vector3())
    this.cam.position.x = center.x
    this.cam.position.z = center.z
    this.cam.updateMatrixWorld()
    const at = new THREE.Vector3(center.x, this.groundY, center.z)
    this.mesh.parent?.worldToLocal(at)
    this.mesh.position.copy(at)

    const swapped: Array<[THREE.Mesh, THREE.Material | THREE.Material[]]> = []
    this.target.traverse((o) => {
      const m = o as THREE.Mesh
      if (m.isMesh) {
        swapped.push([m, m.material])
        m.material = this.depth
      }
    })
    const prevTarget = renderer.getRenderTarget()
    const prevColor = renderer.getClearColor(new THREE.Color())
    const prevAlpha = renderer.getClearAlpha()
    const prevAuto = renderer.autoClear
    try {
      renderer.autoClear = true
      renderer.setClearColor(0x000000, 0)
      renderer.setRenderTarget(this.a)
      renderer.clear()
      if (shown) renderer.render(this.target, this.cam)
      this.quad.material = this.blur
      // two passes, the second one tighter, to hide sampling steps
      for (const k of [1, 0.4]) {
        const step = (this.softness * k) / 8
        this.blur.uniforms.tSrc.value = this.a.texture
        this.blur.uniforms.uStep.value.set(step, 0)
        renderer.setRenderTarget(this.b)
        renderer.render(this.quadScene, this.quadCam)
        this.blur.uniforms.tSrc.value = this.b.texture
        this.blur.uniforms.uStep.value.set(0, step)
        renderer.setRenderTarget(this.a)
        renderer.render(this.quadScene, this.quadCam)
      }
    } finally {
      for (const [mesh, mat] of swapped) mesh.material = mat
      renderer.autoClear = prevAuto
      renderer.setClearColor(prevColor, prevAlpha)
      renderer.setRenderTarget(prevTarget)
    }
  }

  dispose() {
    this.a.dispose()
    this.b.dispose()
    this.blur.dispose()
    this.depth.dispose()
  }
}
