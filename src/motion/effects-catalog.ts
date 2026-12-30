// The 12 named realism effects. The prompt compiler names them one by one
// instead of asking the model to "make it realistic".
import type { MotionDimension } from "./types"

export type MotionEffectId =
  | "noise"
  | "bump"
  | "roughness"
  | "ao"
  | "shadow"
  | "sss"
  | "reflection"
  | "rim"
  | "fog"
  | "bloom"
  | "aces"
  | "dof"

export interface MotionEffect {
  id: MotionEffectId
  name: string
  /** UI label (Indonesian) */
  label: string
  use3d: string
  use2d: string
}

export const MOTION_EFFECTS: MotionEffect[] = [
  {
    id: "noise",
    name: "Procedural Noise",
    label: "Tekstur batu & kayu",
    use3d: '`api.fx.surface("stone"|"wood"|"paving", { color, repeat, seed })` returns a textured material',
    use2d: "seeded noise speckle and grain clipped inside each shape (`api.math.noise2D`)",
  },
  {
    id: "bump",
    name: "Bump Mapping",
    label: "Nat & permukaan timbul",
    use3d: '`bump: 1..2` on `api.fx.surface` (use `"paving"` for deep grout lines)',
    use2d: "1–3 px light edge on the sun side and dark edge on the far side of every seam",
  },
  {
    id: "roughness",
    name: "Roughness Map",
    label: "Basah & kering",
    use3d: "`wetness: 0.2..0.6` on `api.fx.surface` (patchy wet and dry)",
    use2d: "a few irregular darker patches with a soft bright streak (wet) beside matte areas (dry)",
  },
  {
    id: "ao",
    name: "Ambient Occlusion",
    label: "Celah & kolong gelap",
    use3d: "`api.fx.contactShadow(heroObject, { y: groundY, size })` for every object standing on the ground (crevice AO inside `api.fx.surface` is automatic)",
    use2d: "a soft dark radial ellipse under every object and darker inner corners",
  },
  {
    id: "shadow",
    name: "Directional Shadow",
    label: "Bayangan matahari",
    use3d: "`api.fx.sun({ azimuth: 145, elevation: 22, area })` = one low warm sun from behind; it sets cast/receive shadow on opaque meshes. Add no other shadow-casting light",
    use2d: "skewed, blurred copies of silhouettes on the ground, all pointing away from one sun",
  },
  {
    id: "sss",
    name: "Subsurface Scattering",
    label: "Daun tembus cahaya",
    use3d: "`api.fx.leafGeometry(length, width)` + `api.fx.leafMaterial({ color, glowColor, strength })`, sun behind the leaves",
    use2d: "leaves filled with a gradient that turns yellow-green toward the sun, veins darker",
  },
  {
    id: "reflection",
    name: "Planar Reflection",
    label: "Pantulan genangan",
    use3d: '`const p = api.fx.puddle({ size: [w, d], y: groundY, coverage: 0.5 }); groundGroup.add(p);` (one puddle per scene, on the "background" layer; `smear: 0.06` gives wet-asphalt light streaks)',
    use2d: "a flipped copy of the object clipped inside the puddle shape, lower alpha, rippled with `phase`",
  },
  {
    id: "rim",
    name: "Fresnel Rim",
    label: "Tepi bodi menyala",
    use3d: "`api.fx.rim(heroGroup, { color, power: 3, strength: 0.8 })`",
    use2d: "a thin bright stroke clipped to the sun-facing edge of the hero silhouette",
  },
  {
    id: "fog",
    name: "Distance Fog",
    label: "Kabut kejauhan",
    use3d: "`api.fx.fog({ color, near, far })`, with far objects actually placed far away",
    use2d: "distant layers lighter, less saturated and blended toward the sky colour",
  },
  {
    id: "bloom",
    name: "Emissive Bloom",
    label: "Glow lampu",
    use3d: "give the lamp `emissive` + `emissiveIntensity: 3..6`, then `api.fx.glow(lampMesh, { strength: 0.45 })`. Never mark large surfaces",
    use2d: 'a radial gradient halo drawn with `globalCompositeOperation = "lighter"` around light sources',
  },
  {
    id: "aces",
    name: "ACES Tone Mapping",
    label: "Tone filmic",
    use3d: "already on in the host for three.js materials: do not set `renderer.toneMapping`. In your own ShaderMaterial end with `col = ssAcesFilm(col)`",
    use2d: "one shared grade: warm highlights, cool lifted shadows, no pure #000 or #FFF",
  },
  {
    id: "dof",
    name: "Depth of Field",
    label: "Blur kedalaman (bokeh)",
    use3d: '`const lens = api.fx.dof({ focus, strength: 1.9, blur: 0.017, highlight: 6 })` with `focus` = distance to the hero; you may change `lens.focus` in renderAt. Set `userData.ssAfterDof = true` on ready-made bokeh discs so they stay crisp',
    use2d: 'draw far and very near layers with `ctx.filter = "blur(Npx)"` (N scaled to the frame height), keep the hero sharp, add round bokeh discs',
  },
]

/** Flat styles: realism effects would fight the look, so only on request. */
const FLAT_STYLES = new Set([
  "ad-morph",
  "kinetic-reel",
  "fluid-particles-bg",
  "stylized-isometric-3d",
  "dataviz-manim-explainer",
  "bento-ui-motion",
  "handdrawn-risograph",
  "code-terminal-deck",
  "pixel-art-spritestack",
  "retro-crt-dither",
  "geometric-alpha-loop",
])

export function buildEffectsBlock(
  selected: MotionEffectId[] | undefined,
  mode: "auto" | MotionDimension,
  styleId: string
): string {
  const picked = MOTION_EFFECTS.filter((e) => selected?.includes(e.id))
  if (picked.length === 0 && FLAT_STYLES.has(styleId)) return ""
  const list = picked.length > 0 ? picked : MOTION_EFFECTS
  const lines = list.map((e, i) => {
    const parts = [mode !== "2d" ? `3D: ${e.use3d}` : "", mode !== "3d" ? `2D: ${e.use2d}` : ""]
    return `${i + 1}. ${e.name} — ${parts.filter(Boolean).join(" | ")}`
  })
  const intro =
    picked.length > 0
      ? "The user selected these effects. Implement EVERY one so it is clearly visible:"
      : "Do not aim for a vague \"realistic\" look. If the brief is a physical scene, pick the effects it needs from this list (usually 4–7) and implement each one; if it is flat/graphic, use none:"
  const rules = [
    mode !== "2d" ? "- The 3D `api.fx` effect helpers are called ONCE inside `setup(api)`, never in `renderAt`." : "",
    "- Microstock safety: invent generic designs; no real brands, logos, or recognisable product shapes.",
  ].filter(Boolean)
  return `\nNAMED REALISM EFFECTS:\n${intro}\n${lines.join("\n")}\n${rules.join("\n")}`
}
