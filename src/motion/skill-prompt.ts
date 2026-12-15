// =============================================================================
// StockStudio Pro — motlab Code-to-Video Skill Prompt Compiler
//
// Shared by:
// 1. Free Web AI Co-Pilot Bridge (ChatGPT / Claude / Gemini Web — Zero API Key)
// 2. Direct API Key Generator (`motion_ai_generate_scene` in Rust)
// =============================================================================

import { resolveAutoMotlabCraftHint } from "./styles-catalog"
import type {
  MotionAnnotationNote,
  MotionCheckReport,
  MotionDimension,
  MotionProjectConfig,
  MotionRefAsset,
  MotionStyleDefinition,
} from "./types"
import { resolveCanvasDimensions } from "./types"

export interface BuildMotionSkillPromptInput {
  userPrompt: string
  style: MotionStyleDefinition
  preferredDimension: "auto" | MotionDimension
  config: MotionProjectConfig
  refAssets?: MotionRefAsset[]
  existingCode?: string | null
  revisionNotes?: MotionAnnotationNote[]
  runtimeError?: string | null
  checkReport?: MotionCheckReport | null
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
- Best for: crisp flat vector motion, animated icons/stickers, kinetic typography, infographics, HUD overlays, & seamless abstract wave/bokeh backgrounds.
- \`api.ctx\` (CanvasRenderingContext2D — cleared automatically before each frame)
- \`api.camera2d.apply({ zoom, panX, panY, shake, rotation })\` & \`api.camera2d.restore()\` for smooth 2D camera choreography
- \`api.refImage\` (primary uploaded HTMLImageElement | null) & \`api.refImages\` (array of all uploaded reference images/logos)`

  const spec3d = `OPTION B — 3D WebGL2 Three.js + GLSL Shaders (\`export const dimension = "3d";\`):
- Best for: tactile 3D product/clay dioramas, prismatic glass & caustics, camera flythroughs, depth parallax, & custom GLSL \`THREE.ShaderMaterial\` optical/fluid visuals.
- Global \`THREE\` and \`api.THREE\` are pre-loaded (DO NOT write external \`import\` URLs).
- Define \`export function setup(api)\` to build meshes, lights, or custom GLSL \`THREE.ShaderMaterial\` on \`api.scene\` and return a state object \`{ ... }\` (accessible as \`api.state\` inside \`renderAt\`).
- Host calls \`renderer.render(scene, camera)\` automatically after \`renderAt(t, api)\`.
- \`api.refTexture\` (primary uploaded THREE.Texture | null) & \`api.refTextures\` (array of uploaded textures)`

  const engineSection =
    targetMode === "2d"
      ? `SELECTED ENGINE: 2D HTML5 Canvas (\`export const dimension = "2d";\`)\n${spec2d}`
      : targetMode === "3d"
      ? `SELECTED ENGINE: 3D WebGL2 Three.js (\`export const dimension = "3d";\`)\n${spec3d}`
      : `ENGINE SELECTION (AUTO — pick the best engine for the brief and declare \`export const dimension = "2d";\` OR \`export const dimension = "3d";\` at the top of your code):\n${spec2d}\n\n${spec3d}`

  const autoDomainHint =
    input.style.id === "auto" ? resolveAutoMotlabCraftHint(input.userPrompt) : ""
  const effectiveStyleDirective = autoDomainHint
    ? `${input.style.styleDirective}\n\nAUTO-MATCHED DOMAIN CRAFT GUIDE:\n${autoDomainHint}`
    : input.style.styleDirective

  const loopRule = input.config.seamlessLoop
    ? `- SEAMLESS LOOP REQUIRED: Every motion, wave, rotation, and camera move MUST be strictly periodic over \`phase = api.progress * api.tau\` (integer multiples of \`phase\`, or smooth enter+exit returning to the exact frame-0 state at \`progress = 1.0\`) with ZERO seam jump.`
    : `- Timeline plays from \`t = 0\` to \`t = ${input.config.durationSec}s\` with expressive choreographed easing (no dead static holds or robotic linear speed).`

  const assets = input.refAssets || []
  const refSection =
    assets.length > 0
      ? `\nUPLOADED REFERENCE ASSETS (${assets.length} file(s) — ALSO AVAILABLE IN RUNTIME AS \`api.refImages[i]\` / \`api.refTextures[i]\`):
${assets
  .map((a, idx) => {
    const m = a.visualMeta
    const metaDesc = m
      ? `${m.width}×${m.height}px (${m.aspectLabel}), ${
          m.hasAlphaTransparency
            ? "Transparent PNG Cutout/Logo"
            : "Opaque Full-Frame Image"
        }, Dominant Brand Hex Palette: [${m.dominantPalette.join(", ")}]`
      : "Image asset loaded in sandbox"
    return `  • [${idx}] "${a.name}" — ${metaDesc}`
  })
  .join("\n")}
- VISUAL ASSET INTEGRATION: Match the exact Dominant Brand Hex Palette above (and inspect the attached reference image if pasted in chat). Draw/animate the uploaded asset(s) via \`api.refImages[i]\` (2D \`ctx.drawImage\`, preserving its aspect ratio!) or \`api.refTextures[i]\` (3D textured plane/material with \`transparent: true\` when PNG cutout), always guarding against null so the scene never crashes.`
      : ""

  const notesBlock = hasNotes
    ? `\nMOTLAB FRAME REVISION NOTES (selection.json — if an Annotated Revision Frame image is attached in chat, the orange numbered markers #1..#${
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
      ? `\nMOTLAB CHECK QA WARNINGS TO RESOLVE:\n` +
        input.checkReport.findings
          .filter((f) => f.level !== "pass")
          .map((f) => `- [${f.level.toUpperCase()}] ${f.message}`)
          .join("\n")
      : ""

  const existingCodeBlock =
    isRevision && input.existingCode
      ? `\nCURRENT SCENE CODE TO REVISE (produce the updated complete module):\n\`\`\`javascript\n${input.existingCode.trim()}\n\`\`\``
      : ""

  return `You are a Principal Motion Graphics Director using the motlab deterministic \`renderAt(t, api)\` engine inside StockStudio Pro Motion Studio.

THEME / CREATIVE BRIEF:
"${input.userPrompt.trim() || "Create a captivating commercial microstock motion graphic loop."}"

VISUAL STYLE DIRECTION (${input.style.name}):
${effectiveStyleDirective}

${engineSection}

SHARED \`api\` CONTRACT IN \`renderAt(t, api)\`:
- Canvas: \`api.width\` (${dims.width}), \`api.height\` (${dims.height}), \`api.aspect\`, \`api.duration\` (${input.config.durationSec}s), \`api.fps\` (${input.config.fps})
- Phase: \`t\` (seconds), \`api.progress\` (0.0 -> 1.0), \`api.tau\` (Math.PI * 2)
- Alpha: \`api.transparentBg\` (${input.config.transparentBg}) — when \`true\`, DO NOT paint a solid full-frame background so transparent alpha is preserved for .MOV ProRes 4444 Alpha / .GIF!
- Interactive Controls: Define \`export const params = [...]\` with 4 to 6 live user controls (\`{ key, label, type: "color" | "number" | "text" | "boolean", default, min?, max?, step? }\`) and read them via \`api.params.<key>\`.
- Procedural Math & Easing: \`api.math\` provides \`clamp, lerp, smoothstep, remap, easeOutCubic, easeInOutCubic, easeOutQuint, easeInOutQuint, easeOutBack, spring, noise2D, noise3D, fbm3D\`.
${refSection}

MOTLAB MOTION QUALITY RULES (verified automatically by \`motlab check\`):
1. Pure deterministic function of \`t\` / \`api.progress\`: NEVER use \`requestAnimationFrame\`, \`setInterval\`, \`Date.now()\`, or unseeded \`Math.random()\` inside \`renderAt\`!
2. Expressive Motion & Secondary Overlap: Layer anticipation, follow-through, and secondary ambient motion so no interval freezes dead or moves linearly like a robot.
3. Resolution-Independent Scaling: Scale all geometry, strokes, and typography proportionally to \`Math.min(api.width, api.height)\` for crisp 1080p & 4K export; keep any text legible and well-contrasted.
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
