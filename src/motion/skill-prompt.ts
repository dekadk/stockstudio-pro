// =============================================================================
// StockStudio Pro — Motion Studio Code-to-Video Skill Prompt Compiler
//
// Shared by:
// 1. Free Web AI Co-Pilot Bridge (ChatGPT / Claude / Gemini Web — Zero API Key)
// 2. Direct API Key Generator (`motion_ai_generate_scene` in Rust)
// =============================================================================

import { buildEffectsBlock, type MotionEffectId } from "./effects-catalog"
import { resolveAutoMotionCraftHint } from "./styles-catalog"
import type {
  MotionAnnotationNote,
  MotionCheckReport,
  MotionDimension,
  MotionProjectConfig,
  MotionRefAsset,
  MotionRefAssetMode,
  MotionStyleDefinition,
} from "./types"
import { resolveCanvasDimensions } from "./types"

export interface BuildMotionSkillPromptInput {
  userPrompt: string
  style: MotionStyleDefinition
  preferredDimension: "auto" | MotionDimension
  config: MotionProjectConfig
  refAssets?: MotionRefAsset[]
  refAssetMode?: MotionRefAssetMode
  existingCode?: string | null
  revisionNotes?: MotionAnnotationNote[]
  runtimeError?: string | null
  checkReport?: MotionCheckReport | null
  /** effects ticked by the user; empty = the model picks what the brief needs */
  effects?: MotionEffectId[]
}

function formatAnnotationNote(n: MotionAnnotationNote, index: number): string {
  const pct = (v: number) => `${Math.round(v * 100)}%`
  const tStr = `t=${n.timeSec.toFixed(2)}s`
  const text = n.note.trim() || "(apply visual adjustment indicated here)"

  if (n.kind === "box") {
    const x1 = pct(n.xNorm)
    const y1 = pct(n.yNorm)
    const x2 = pct(Math.min(1, n.xNorm + (n.wNorm ?? 0.1)))
    const y2 = pct(Math.min(1, n.yNorm + (n.hNorm ?? 0.1)))
    return `#${index + 1} [REGION BOX @ ${tStr}, bounds x=${x1}..${x2}, y=${y1}..${y2}]: ${text}`
  }

  if (n.kind === "pencil" && n.points && n.points.length >= 2) {
    const first = n.points[0]
    const mid = n.points[Math.floor(n.points.length / 2)]
    const last = n.points[n.points.length - 1]
    return `#${index + 1} [DIRECTIONAL STROKE @ ${tStr}, start=(${pct(first.x)}, ${pct(
      first.y
    )}) -> mid=(${pct(mid.x)}, ${pct(mid.y)}) -> arrow_end=(${pct(last.x)}, ${pct(
      last.y
    )})]: ${text}`
  }

  return `#${index + 1} [POINT PIN @ ${tStr}, pos=(${pct(n.xNorm)}, ${pct(n.yNorm)})]: ${text}`
}

export function buildMotionSkillPrompt(input: BuildMotionSkillPromptInput): string {
  const dims = resolveCanvasDimensions(input.config.aspect, input.config.resolution)
  const hasNotes = Boolean(input.revisionNotes && input.revisionNotes.length > 0)
  const isRevision = Boolean(
    input.existingCode &&
      input.existingCode.trim() &&
      (hasNotes ||
        Boolean(input.runtimeError) ||
        /^(?:revisi|ubah|ganti|perbaiki|tambah|kurangi|geser|buat lebih|fix|update|change|make it)/i.test(
          input.userPrompt.trim()
        ))
  )

  const targetMode =
    input.preferredDimension !== "auto"
      ? input.preferredDimension
      : input.style.enginePreference

  const spec2d = `OPTION A — 2D HTML5 Canvas (\`export const dimension = "2d";\`):
- Best for: kinetic typography, data-viz charts, bento SaaS UI cards, editorial collage, & vector alpha icon badges.
- \`api.ctx\` (CanvasRenderingContext2D — cleared automatically before each frame)
- \`api.camera2d.apply({ zoom, panX, panY, shake, rotation })\` & \`api.camera2d.restore()\`
- \`api.refImage\` / \`api.refImages[i]\` (uploaded HTMLImageElement assets)
- **Semantic Multi-Track Layers (\`api.layer\`) — REQUIRED for interactive drag, trim & Z-order:**
  • Wrap each logical visual group in \`api.layer(id, { label, kind }, (ctx) => { ... })\` where \`kind\` is \`"background" | "hero" | "fx" | "text"\`:
    1. \`api.layer("bg", { label: "Background", kind: "background" }, (ctx) => { if (!api.transparentBg) { /* backdrop */ } })\`
    2. \`api.layer("hero", { label: "Hero Graphic", kind: "hero" }, (ctx) => { /* ALL sub-parts of one cohesive object (e.g. every rose forming 1 heart wreath) stay inside ONE api.layer — NEVER call api.layer inside a for-loop! */ })\`
    3. \`api.layer("fx", { label: "Ambient Particles & Light", kind: "fx" }, (ctx) => { /* sparkles, petals, dust, light rays */ })\`
    4. \`api.layer("title-1", { label: 'Title: "..."', kind: "text" }, (ctx) => { /* put each independent headline/text line in its own "text" layer so users can drag, trim, or move it behind/in front of hero graphics on the timeline! */ })\`
- \`api.fx\` 2D High-Detail Helpers:
  • \`api.fx.drawImageCover(ctx, img, x, y, w, h, { zoom, panX, panY, alpha })\`
  • \`api.fx.drawImageContain(ctx, img, cx, cy, maxW, maxH, { rotation, alpha, flipX })\`
  • \`api.fx.shadedCloud(ctx, cx, cy, scale, { highlight, midtone, shadow, outline, seed })\` (4-tone volumetric cloud)
  • \`api.fx.sunburst(ctx, cx, cy, radius, color, rays, phase, opacity)\` (volumetric god-rays)
  • \`api.fx.vignette(ctx, strength, color)\` & \`api.fx.filmGrain(ctx, amount, phase)\``

  const spec3d = `OPTION B — 3D WebGL2 Three.js + Studio HDRI + GLSL Shaders (\`export const dimension = "3d";\`):
- Best for: living 2.5D footage, landscapes/skies/water/clouds, pixel-art worlds (via quantized GLSL shader + Bayer dither), photorealistic 3D products, glass/caustics, & volumetric particle scenes.
- Global \`THREE\` & \`api.THREE\` are pre-loaded (NO external \`import\` URLs). \`api.scene.environment\` is PRE-LOADED with a 4-light Studio HDRI PMREM map so \`MeshPhysicalMaterial\` / \`MeshStandardMaterial\` render realistic reflections immediately!
- Define \`export function setup(api)\` returning state \`{ ... }\` (read via \`api.state\` in \`renderAt\`). Host calls \`renderer.render(scene, camera)\` after \`renderAt(t, api)\`.
- **Semantic Multi-Track Layers (\`api.layer\`) in \`setup(api)\` — REQUIRED for interactive 3D Timeline:**
  • \`const stageGroup = api.layer("stage", { label: "Stage & Pedestal", kind: "background" });\`
  • \`const heroGroup = api.layer("hero", { label: "Main 3D Object", kind: "hero" });\`
  • \`const fxGroup = api.layer("fx", { label: "Floating Particles", kind: "fx" });\`
  • Each call creates & mounts a \`THREE.Group\` on \`api.scene\` and registers a draggable, trimmable, Z-reorderable Timeline track.
  • Add ALL sub-meshes of one cohesive 3D object into its single \`heroGroup.add(...)\` (use 2–3 separate \`hero\` groups only for genuinely distinct objects; NEVER call \`api.layer\` inside a clone/particle \`for\`-loop!).
  • Keep \`THREE.Light\` objects directly on \`api.scene.add(...)\` so lighting illuminates every layer pass.
  • \`api.fx.createFullscreenShader\` and \`api.fx.createLivingArtworkPlane\` auto-register their own Timeline track — do NOT re-parent their \`.mesh\` into another \`api.layer\` group.
- \`api.fx\` 3D & GLSL Shader Power-Toolkit:
  • \`const bg = api.fx.createFullscreenShader({ fragmentShader, uniforms, depthBackground: true })\` — mounts a clip-space WebGL2 shader quad with pre-injected GLSL functions (\`ssHash21(p)\`, \`ssNoise2(p)\`, 6-octave \`ssFbm(p)\`, \`ssDomainWarp(p, uPhase, q, r)\`, \`ssCoverUv(vUv, uRefAspect0, uAspect)\`, \`ssAcesFilm(rgb)\`, \`ssBayer4(gl_FragCoord.xy)\`) AND pre-declared uniforms (\`uTime, uProgress, uPhase, uResolution, uAspect, uRefTex0..3, uRefAspect0..3, uHasRef0..3, varying vec2 vUv\`). Call \`bg.update(api, { myUniform: val })\` inside \`renderAt\`! You can ALSO place 3D meshes, lights, & particle systems in front of this background shader!
  • \`const layer = api.fx.createLivingArtworkPlane(texIndex, { height, z, windStrength, sunPos, sunIntensity })\` — turns \`api.refTextures[texIndex]\` into a 2.5D living mesh; call \`layer.update(api, { wind, sunIntensity })\` in \`renderAt\`.`

  const assets = input.refAssets || []
  const assetMode: MotionRefAssetMode = input.refAssetMode || "animate_artwork"
  const force3dForLivingArtwork =
    assets.length > 0 &&
    assetMode === "animate_artwork" &&
    input.preferredDimension === "auto"

  const effectiveTargetMode = force3dForLivingArtwork ? "3d" : targetMode

  const engineSection =
    effectiveTargetMode === "2d"
      ? `SELECTED ENGINE: 2D HTML5 Canvas (\`export const dimension = "2d";\`)\n${spec2d}`
      : effectiveTargetMode === "3d"
      ? `SELECTED ENGINE: 3D WebGL2 Three.js + GLSL Shaders (\`export const dimension = "3d";\`)\n${spec3d}`
      : `ENGINE SELECTION (AUTO — for landscapes, skies, nature, pixel-art worlds, fluids, lighting, or 3D objects PREFER \`dimension = "3d"\` with GLSL shaders + 3D depth; use \`dimension = "2d"\` only for typography, charts, UI cards, or flat vector icons):\n${spec3d}\n\n${spec2d}`

  const effectsBlock = buildEffectsBlock(input.effects, effectiveTargetMode, input.style.id)

  const autoDomainHint =
    input.style.id === "auto" ? resolveAutoMotionCraftHint(input.userPrompt) : ""
  const effectiveStyleDirective = autoDomainHint
    ? `${input.style.styleDirective}\n\nAUTO-MATCHED DOMAIN CRAFT GUIDE:\n${autoDomainHint}`
    : input.style.styleDirective

  const loopRule = input.config.seamlessLoop
    ? `- SEAMLESS LOOP REQUIRED: Every motion, wave, shader distortion, rotation, and camera move MUST be strictly periodic over \`phase = api.progress * api.tau\` (integer multiples of \`phase\`, e.g. \`vec2(cos(phase), sin(phase))\`) with ZERO seam jump.`
    : `- Timeline plays from \`t = 0\` to \`t = ${input.config.durationSec}s\` with expressive choreographed easing (no dead static holds or robotic linear speed).`

  const assetLines = assets
    .map((a, idx) => {
      const m = a.visualMeta
      const metaDesc = m
        ? `${m.width}×${m.height}px (${m.aspectLabel}), ${
            m.hasAlphaTransparency
              ? "Transparent PNG Cutout/Layer"
              : "Opaque Full-Frame Artwork"
          }, Dominant Hex Palette: [${m.dominantPalette.join(", ")}]`
        : "Image asset loaded in sandbox"
      return `  • [${idx}] "${a.name}" — ${metaDesc}`
    })
    .join("\n")

  const refSection =
    assets.length > 0
      ? assetMode === "animate_artwork"
        ? `\nUPLOADED ARTWORK / LAYERS (${assets.length} file(s) — MODE: **ANIMATE UPLOADED ARTWORK / LIVING 2.5D FOOTAGE**):
${assetLines}
- CRITICAL LIVING-FOOTAGE DIRECTIVE (DO NOT REDRAW CARTOON SHAPES!):
  1. The user wants the ACTUAL high-detail pixels of the uploaded artwork brought to life as commercial footage — NEVER replace the uploaded image with primitive geometric circles/rectangles!
  2. Render \`uRefTex0\` (via \`api.fx.createFullscreenShader\` using \`ssCoverUv(vUv, uRefAspect0, uAspect)\` or \`api.fx.createLivingArtworkPlane(0, ...)\` in 3D, or \`api.fx.drawImageCover(ctx, api.refImages[0], ...)\` in 2D) so 100% of the fine illustration/photo detail is preserved! (Always guard \`uHasRef0 > 0.5\` / \`if (api.refImage)\` with a rich procedural fallback).
  3. Add organic living motion layered seamlessly over the artwork: subtle periodic UV wind/foliage/cloud/water domain-warping tailored to image regions, warm volumetric sun-rays / atmospheric light breathing, 3D floating particles/sparkles/pollen/bokeh drifting across the foreground, and smooth 2.5D cinematic camera drift (\`zoom 1.03..1.07\` + gentle parallax pan). If multiple PNG layers are uploaded (\`uRefTex0..3\` / \`api.refTextures[i]\`), stage them at distinct 3D Z-depths for true multi-plane parallax!`
        : `\nUPLOADED STYLE & PALETTE REFERENCE (${assets.length} file(s) — MODE: **INSPIRE ORIGINAL PROCEDURAL SCENE ONLY**):
${assetLines}
- STYLE REFERENCE DIRECTIVE: Do NOT render \`api.refImages\` / \`uRefTex0\` directly onto the canvas. Create a 100% ORIGINAL high-detail procedural scene matching the exact Dominant Hex Palette, lighting mood, composition depth, and aesthetic craft of the reference.`
      : ""

  const notesBlock = hasNotes
    ? `\nFRAME REVISION NOTES (if an Annotated Revision Frame image is attached in chat, the orange numbered markers #1..#${
        input.revisionNotes!.length
      } correspond directly to these instructions; apply EVERY note accurately while keeping approved work intact):\n` +
      input.revisionNotes!.map((n, i) => formatAnnotationNote(n, i)).join("\n")
    : ""

  const errorBlock = input.runtimeError
    ? `\nCRITICAL RUNTIME ERROR TO FIX IMMEDIATELY:\n\`\`\`\n${input.runtimeError}\n\`\`\`\nFix this error cleanly while preserving the visual design.`
    : ""

  const checkBlock =
    isRevision &&
    input.checkReport &&
    input.checkReport.findings.some((f) => f.level !== "pass")
      ? `\nMOTION CHECK QA WARNINGS TO RESOLVE:\n` +
        input.checkReport.findings
          .filter((f) => f.level !== "pass")
          .map((f) => `- [${f.level.toUpperCase()}] ${f.message}`)
          .join("\n")
      : ""

  const existingCodeBlock =
    isRevision && input.existingCode
      ? `\nCURRENT SCENE CODE TO REVISE (produce the updated complete module):\n\`\`\`javascript\n${input.existingCode.trim()}\n\`\`\``
      : ""

  return `You are a Principal Motion Graphics Director creating deterministic \`renderAt(t, api)\` scenes for StockStudio Pro Motion Studio.

THEME / CREATIVE BRIEF:
"${input.userPrompt.trim() || "Create a captivating commercial microstock motion graphic loop."}"

VISUAL STYLE DIRECTION (${input.style.name}):
${effectiveStyleDirective}

${engineSection}
${effectsBlock}

SHARED \`api\` CONTRACT IN \`renderAt(t, api)\`:
- Canvas: \`api.width\` (${dims.width}), \`api.height\` (${dims.height}), \`api.aspect\`, \`api.duration\` (${input.config.durationSec}s), \`api.fps\` (${input.config.fps})
- Phase: \`t\` (seconds), \`api.progress\` (0.0 -> 1.0), \`api.tau\` (Math.PI * 2)
- Alpha: \`api.transparentBg\` (${input.config.transparentBg}) — when \`true\`, DO NOT paint a solid full-frame background so transparent alpha is preserved for .MOV ProRes 4444 Alpha / .GIF!
- Interactive Controls: Define \`export const params = [...]\` with 4 to 6 live user controls (\`{ key, label, type: "color" | "number" | "text" | "boolean", default, min?, max?, step? }\`) and read them via \`api.params.<key>\`.
- Procedural Math & Easing: \`api.math\` provides \`clamp, lerp, smoothstep, remap, easeOutCubic, easeInOutCubic, easeOutQuint, easeInOutQuint, easeOutBack, spring, noise2D, noise3D, fbm3D\`.
- Semantic Timeline Layers: \`api.layer(id, { label, kind }, drawFn?)\` registers editable multi-track layers (\`kind\`: \`"background" | "hero" | "fx" | "text"\`). In 2D it wraps drawing calls; in 3D it returns a mounted \`THREE.Group\`.
${refSection}

COMMERCIAL ART DIRECTION & QUALITY RULES (verified by Motion Check):
1. ZERO "PROGRAMMER ART" (STRICT): NEVER draw childish flat geometric caricatures (e.g. NEVER draw trees as plain green circles on brown rectangles, clouds as 3 flat white circles, or mountains as flat grey blocks).
   - For skies, clouds, water, nature, pixel-art worlds, cosmic/fluid backdrops, or realistic atmospheres, use \`api.fx.createFullscreenShader\` with multi-octave \`ssFbm\` / \`ssDomainWarp\` volumetric shading (and \`ssBayer4\` pixel quantization for 16-bit pixel art!) combined with detailed 3D meshes/particles.
   - Every visual form MUST feature at least 4 tonal shading values (ambient shadow, core body, lit midtone, specular rim highlight) and micro-texture detail across 4 depth layers (far sky + light rays, hazy horizon, detailed hero midground, foreground particles/vignette/grain).
2. Pure deterministic function of \`t\` / \`api.progress\`: NEVER use \`requestAnimationFrame\`, \`setInterval\`, \`Date.now()\`, or unseeded \`Math.random()\` inside \`renderAt\`!
3. Expressive Motion & Secondary Overlap: Layer anticipation, follow-through, gentle camera drift, and ambient particle/light motion so no interval freezes dead or moves linearly.
4. Resolution-Independent Scaling: Scale all geometry, strokes, and typography proportionally to \`Math.min(api.width, api.height)\` for crisp 1080p & 4K export.
5. SEMANTIC MULTI-TRACK TIMELINE LAYERS (STRICT 3–7 TRACKS):
   - Organize every scene into **3 to 7 clean, human-readable \`api.layer(...)\` tracks** using \`kind: "background" | "hero" | "fx" | "text"\`.
   - Group all sub-components of a composite object into **1 cohesive layer** (so dragging moves the whole object together, never a single tiny petal, brick, or bar), while keeping independent headlines, foreground FX/particles, and distinct hero objects on separate tracks.
   - Never call \`api.layer(...)\` inside a loop. When revising existing code, preserve existing \`api.layer\` IDs for unchanged elements so non-destructive timeline edits stay intact.
${loopRule}
${errorBlock}${checkBlock}${notesBlock}${existingCodeBlock}

OUTPUT FORMAT:
Return ONLY ONE clean \`\`\`javascript code block exporting \`dimension\` (\`"2d"\` or \`"3d"\`), \`params\`, optional \`setup(api)\` (for 3D), and \`renderAt(t, api)\`. Do not include explanation outside the code block.`
}

/**
 * Automatically detects whether AI scene code targets `"2d"` Canvas or `"3d"` Three.js.
 */
export function inferDimensionFromSceneCode(
  code: string,
  fallback: MotionDimension = "2d"
): MotionDimension {
  const explicit = /\bexport\s+const\s+dimension\s*=\s*["'](2d|3d)["']/i.exec(code)
  if (explicit) {
    return explicit[1].toLowerCase() === "3d" ? "3d" : "2d"
  }
  const has3d =
    /\b(?:api\.THREE|THREE\.|api\.scene\b|ShaderMaterial|MeshPhysicalMaterial|MeshStandardMaterial|PerspectiveCamera)\b/.test(
      code
    )
  const has2d = /\b(?:api\.ctx\b|ctx\.(?:beginPath|fillRect|strokeRect|arc|roundRect|fillText|createLinearGradient|createRadialGradient))\b/.test(
    code
  )
  if (has3d && !has2d) return "3d"
  if (has2d && !has3d) return "2d"
  if (has3d) return "3d"
  return fallback
}

export function looksLikeNonJsAnswer(raw: string): boolean {
  return /#include\s*[<"]|int\s+main\s*\(|std::|^\s*import\s+numpy|^\s*def\s+\w+\(/m.test(
    raw || ""
  )
}

export function extractMotionCodeFromAiResponse(raw: string): string | null {
  if (!raw || typeof raw !== "string") return null
  const trimmed = raw.trim()

  const fenceRegex = /```(?:javascript|js|typescript|ts)?\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const candidate = match[1].trim()
    if (/\brenderAt\s*\(/.test(candidate)) {
      return candidate
    }
  }

  if (
    /\b(?:export\s+function\s+renderAt|function\s+renderAt|const\s+renderAt)\b/.test(trimmed)
  ) {
    return trimmed
  }

  return null
}
