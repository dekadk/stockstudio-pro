// Effect 07 (planar reflection) as a puddle: patchy water over any floor.
import * as THREE from "three"
import { Reflector } from "three/examples/jsm/objects/Reflector.js"

export interface PuddleOptions {
  /** side length, or [width, depth] */
  size?: number | [number, number]
  /** ground height */
  y?: number
  /** fraction of the plane that is water, 0..1 */
  coverage?: number
  ripple?: number
  strength?: number
  tint?: string
  seed?: number
  /** vertical streaking of the reflection, like lamps on wet asphalt; 0..0.08 */
  smear?: number
}

const SHADER = {
  name: "StockStudioPuddle",
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    uPhase: { value: 0 },
    uCoverage: { value: 0.5 },
    uRipple: { value: 0.006 },
    uStrength: { value: 1 },
    uSeed: { value: 0 },
    uSmear: { value: 0 },
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vProj; varying vec2 vUv2; varying vec3 vWorld;
    void main() {
      vUv2 = uv;
      vProj = textureMatrix * vec4(position, 1.0);
      vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 color; uniform sampler2D tDiffuse;
    uniform float uPhase, uCoverage, uRipple, uStrength, uSeed, uSmear;
    varying vec4 vProj; varying vec2 vUv2; varying vec3 vWorld;
    float h(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
    float n(vec2 p) {
      vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(mix(h(i), h(i + vec2(1, 0)), u.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), u.x), u.y);
    }
    void main() {
      float shape = n(vUv2 * 5.0 + uSeed) * 0.65 + n(vUv2 * 13.0 + uSeed * 2.0) * 0.35;
      float edge = smoothstep(0.0, 0.18, min(min(vUv2.x, 1.0 - vUv2.x), min(vUv2.y, 1.0 - vUv2.y)));
      float cut = mix(0.8, 0.2, uCoverage);
      float mask = smoothstep(cut - 0.035, cut + 0.035, shape) * edge;
      if (mask < 0.004) discard;
      // circular path in noise space: ripples loop without a seam
      vec2 cyc = vec2(cos(uPhase), sin(uPhase)) * 1.3;
      vec2 off = (vec2(n(vUv2 * 38.0 + cyc), n(vUv2 * 38.0 - cyc + 7.7)) - 0.5) * uRipple;
      vec2 at = vProj.xy / vProj.w + off;
      vec4 refl = texture2D(tDiffuse, at);
      if (uSmear > 0.0) {
        // streaks of uneven length break the mirror into wet-asphalt light trails
        float grain = n(vec2(vWorld.x * 9.0, vWorld.z * 2.2) + cyc * 0.6);
        float len = uSmear * (0.35 + 1.3 * grain);
        vec4 acc = refl; float total = 1.0;
        for (int i = 1; i <= 10; i++) {
          float k = float(i) / 10.0, w = 1.0 - k * 0.75;
          vec4 a = texture2D(tDiffuse, at + vec2(0.0, k * len));
          vec4 b = texture2D(tDiffuse, at - vec2(0.0, k * len));
          float wa = w * (1.0 + dot(a.rgb, a.rgb) * 1.5), wb = w * (1.0 + dot(b.rgb, b.rgb) * 1.5);
          acc += a * wa + b * wb; total += wa + wb;
        }
        refl = acc / total;
      }
      float facing = abs(normalize(cameraPosition - vWorld).y);
      float fresnel = 0.25 + 0.75 * pow(1.0 - facing, 3.0);
      vec3 water = mix(color * 0.04, refl.rgb, clamp(fresnel * uStrength * 1.6, 0.0, 1.0));
      // transparent exports: empty sky must not turn the water into a black patch
      gl_FragColor = vec4(water, mask * 0.94 * mix(0.35, 1.0, refl.a));
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `,
}

export function createPuddle(opts: PuddleOptions = {}): Reflector {
  const size = opts.size ?? 8
  const [w, d] = typeof size === "number" ? [size, size] : size
  const mesh = new Reflector(new THREE.PlaneGeometry(w, d), {
    color: new THREE.Color(opts.tint ?? "#2a3440"),
    textureWidth: 1536,
    textureHeight: 1536,
    clipBias: 0.003,
    shader: SHADER,
  })
  // The mirror still has to see what is drawn after the depth-of-field blur.
  // r165+ keeps one mirror camera per view, older versions a single one.
  const mirror = mesh as unknown as {
    getReflectionCamera?: (c: THREE.Camera) => THREE.Camera
    camera?: THREE.Camera
  }
  const reflect = mesh.onBeforeRender
  mesh.onBeforeRender = function (this: Reflector, ...args) {
    const view = mirror.getReflectionCamera ? mirror.getReflectionCamera(args[2]) : mirror.camera
    view?.layers.enable(1)
    reflect.apply(this, args)
  }
  const mat = mesh.material as THREE.ShaderMaterial
  mat.transparent = true
  mat.depthWrite = false
  mat.polygonOffset = true
  mat.polygonOffsetFactor = -1
  mat.uniforms.uCoverage.value = opts.coverage ?? 0.5
  mat.uniforms.uRipple.value = opts.ripple ?? 0.006
  mat.uniforms.uStrength.value = opts.strength ?? 1
  mat.uniforms.uSeed.value = opts.seed ?? 3.1
  mat.uniforms.uSmear.value = opts.smear ?? 0
  mesh.rotation.x = -Math.PI / 2
  mesh.position.y = (opts.y ?? 0) + 0.008
  mesh.name = "floor-puddle"
  mesh.userData.ssNoBloom = true
  mesh.userData.ssNoShadow = true
  mesh.userData.ssNoDepth = true
  return mesh
}
