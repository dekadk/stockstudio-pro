// Effects 06 (translucent leaf) and 08 (Fresnel rim), injected into three's
// lit materials so lights, shadows, fog and tone mapping keep working.
import * as THREE from "three"

interface Patch {
  key: string
  uniforms: Record<string, THREE.IUniform>
  declarations: string
  body: string
}

function addPatch(material: THREE.Material, patch: Patch) {
  const list = (material.userData.__ssPatches ?? []) as Patch[]
  const at = list.findIndex((p) => p.key === patch.key)
  if (at >= 0) {
    for (const k of Object.keys(patch.uniforms)) list[at].uniforms[k].value = patch.uniforms[k].value
    return
  }
  list.push(patch)
  // non-enumerable in clones/JSON: the functions below read from this array
  material.userData.__ssPatches = list
  material.onBeforeCompile = (shader) => {
    for (const p of list) {
      Object.assign(shader.uniforms, p.uniforms)
      shader.fragmentShader = `${p.declarations}\n${shader.fragmentShader}`.replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>\n${p.body}`
      )
    }
  }
  material.customProgramCacheKey = () => list.map((p) => p.key).join("+")
  material.needsUpdate = true
}

export interface RimOptions {
  color?: string
  power?: number
  strength?: number
}

/** Accepts a material, a mesh or a group. Lit materials only. */
export function applyFresnelRim(target: THREE.Object3D | THREE.Material, opts: RimOptions = {}) {
  const materials = new Set<THREE.Material>()
  if (target instanceof THREE.Material) materials.add(target)
  else {
    target.traverse((o) => {
      const m = (o as THREE.Mesh).material
      if (m) for (const one of Array.isArray(m) ? m : [m]) materials.add(one)
    })
  }
  for (const m of Array.from(materials)) {
    const lit = m as THREE.MeshStandardMaterial & { isMeshPhongMaterial?: boolean; isMeshLambertMaterial?: boolean }
    if (!lit.isMeshStandardMaterial && !lit.isMeshPhongMaterial && !lit.isMeshLambertMaterial) continue
    addPatch(m, {
      key: "ss-rim",
      uniforms: {
        uRimColor: { value: new THREE.Color(opts.color ?? "#ffd9a0") },
        uRimPower: { value: opts.power ?? 3 },
        uRimStrength: { value: opts.strength ?? 0.9 },
      },
      declarations: "uniform vec3 uRimColor; uniform float uRimPower; uniform float uRimStrength;",
      body: "totalEmissiveRadiance += uRimColor * uRimStrength * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), uRimPower);",
    })
  }
}

export interface LeafOptions {
  color?: string
  glowColor?: string
  strength?: number
}

export function createLeafMaterial(opts: LeafOptions = {}): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(opts.color ?? "#3f7d2c"),
    roughness: 0.6,
    side: THREE.DoubleSide,
  })
  material.defines = { ...material.defines, USE_UV: "" }
  addPatch(material, {
    key: "ss-leaf",
    uniforms: {
      uLeafGlow: { value: new THREE.Color(opts.glowColor ?? "#c8ff5a") },
      uLeafStrength: { value: opts.strength ?? 0.55 },
    },
    declarations: "uniform vec3 uLeafGlow; uniform float uLeafStrength;",
    body: /* glsl */ `
      {
        float midrib = 1.0 - smoothstep(0.0, 0.035, abs(vUv.x - 0.5));
        float side = 1.0 - smoothstep(0.0, 0.12, abs(fract(vUv.y * 7.0 - abs(vUv.x - 0.5) * 4.0) - 0.5));
        float thin = clamp(1.0 - midrib * 0.8 - side * 0.3, 0.0, 1.0);
        diffuseColor.rgb *= 0.85 + thin * 0.15;
        #if NUM_DIR_LIGHTS > 0
          // every directional light: only the ones behind the leaf contribute
          for (int ssI = 0; ssI < NUM_DIR_LIGHTS; ssI++) {
            vec3 ssL = directionalLights[ssI].direction;
            float ssBack = saturate(dot(-normal, ssL));
            float ssThrough = pow(saturate(dot(normalize(vViewPosition), ssL * -1.0)), 3.0);
            reflectedLight.directDiffuse += directionalLights[ssI].color * uLeafGlow * diffuseColor.rgb
              * (ssBack * 0.8 + ssThrough) * uLeafStrength * thin;
          }
        #endif
      }
    `,
  })
  return material
}

/** Pointed, slightly cupped leaf along +Y with clean 0..1 UVs. */
export function createLeafGeometry(length = 1, width = 0.55): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(1, 1, 8, 16)
  const pos = geo.attributes.position as THREE.BufferAttribute
  const uv = geo.attributes.uv as THREE.BufferAttribute
  for (let i = 0; i < pos.count; i++) {
    const v = uv.getY(i)
    const w = width * Math.pow(Math.max(0, Math.sin(Math.PI * Math.pow(v, 0.8))), 0.85)
    const x = (uv.getX(i) - 0.5) * w
    pos.setXYZ(i, x, (v - 0.5) * length, x * x * 0.9 + (v - 0.5) * (v - 0.5) * length * 0.25)
  }
  geo.computeVertexNormals()
  return geo
}
