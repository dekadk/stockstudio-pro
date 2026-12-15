// =============================================================================
// StockStudio Pro — Motion Studio Code-to-Video Skill Prompt Compiler
//
// Shared by:
// 1. Direct API Key Generator (`motion_generate_scene_ai` in Rust)
// 2. Free Web Account Co-Pilot Bridge (ChatGPT / Claude / Gemini Web sessions)
// =============================================================================

import type {
  Cpp3dStyleRecipe,
  MotionAnnotationNote,
  MotionCheckReport,
  MotionDimension,
  MotionProjectConfig,
  resolveCanvasDimensions as ResolveDimsType,
} from "./types"
import { resolveCanvasDimensions } from "./types"

export interface BuildMotionSkillPromptInput {
  userPrompt: string
  dimension: MotionDimension
  config: MotionProjectConfig
  recipe3d?: Cpp3dStyleRecipe | null
  hasReferenceImage: boolean
  existingCode?: string | null
  revisionNotes?: MotionAnnotationNote[]
  runtimeError?: string | null
  checkReport?: MotionCheckReport | null
}

export function buildMotionSkillPrompt(input: BuildMotionSkillPromptInput): string {
  const dims: ReturnType<typeof ResolveDimsType> = resolveCanvasDimensions(
    input.config.aspect,
    input.config.resolution
  )
  const isRevision = Boolean(
    (input.existingCode && input.existingCode.trim()) &&
      ((input.revisionNotes && input.revisionNotes.length > 0) ||
        input.runtimeError ||
        input.userPrompt.trim().toLowerCase().startsWith("revisi") ||
        input.userPrompt.trim().toLowerCase().startsWith("ubah") ||
        input.userPrompt.trim().toLowerCase().startsWith("perbaiki"))
  )

  const engineContract2d = `ENGINE: 2D HTML5 Canvas (\`dimension = "2d"\`)
- Define \`export const params = [...]\` with 3 to 6 user-friendly interactive controls (\`type: "color" | "number" | "text" | "boolean"\`).
- Define \`export function renderAt(t, api)\` which draws the exact frame at timestamp \`t\`.
- \`api\` provides:
  • \`api.ctx\` (CanvasRenderingContext2D — already cleared before each frame)
  • \`api.width\` (${dims.width}), \`api.height\` (${dims.height}), \`api.duration\` (${input.config.durationSec}s), \`api.fps\` (${input.config.fps})
  • \`api.progress\` (0.0 -> 1.0 normalized timeline phase), \`api.tau\` (Math.PI * 2)
  • \`api.transparentBg\` (${input.config.transparentBg}) — when true, DO NOT paint a solid full-canvas background so alpha transparency is preserved for .MOV Alpha / .GIF!
  • \`api.params\` (live values matching keys in \`params\`)
  • \`api.refImage\` (HTMLImageElement | null — uploaded reference image if provided)
  • \`api.math\` (\`clamp, lerp, smoothstep, remap, easeOutCubic, easeInOutCubic, easeOutQuint, easeInOutQuint, easeOutBack, spring, noise2D, noise3D, fbm3D\`)`

  const engineContract3d = `ENGINE: 3D WebGL2 Three.js + Custom GLSL Shaders (\`dimension = "3d"\`)
- Global \`THREE\` and \`api.THREE\` are pre-loaded (DO NOT write \`import * as THREE from 'three'\` or any external URL imports!).
- Define \`export const params = [...]\` with 4 to 6 interactive controls (\`type: "color" | "number" | "boolean"\`).
- Define \`export function setup(api)\` to build the scene on \`api.scene\` and return a state object \`{ ... }\`. You have FULL access to:
  • Custom GLSL \`THREE.ShaderMaterial\` (fullscreen optical/raymarching/fluid/microscopy/painterly shaders OR custom per-pixel surface relief/refraction/subsurface/toon shaders — write standard GLSL ES 1.0 \`varying\`/\`gl_FragColor\`, or set \`glslVersion: THREE.GLSL3\` if using \`in\`/\`out\`)
  • Procedural \`THREE.BufferGeometry\`, \`THREE.InstancedMesh\`, \`THREE.CatmullRomCurve3\`, \`THREE.TubeGeometry\`, \`THREE.ExtrudeGeometry\`, \`THREE.LatheGeometry\`
  • \`THREE.MeshPhysicalMaterial\` (transmission, thickness, ior, iridescence, clearcoat, sheen, attenuationColor)
- Define \`export function renderAt(t, api)\` to update shader uniforms, procedural vertex/instance transforms, camera choreography, lights, and live \`api.params\` values using \`api.state\`. (The host calls \`renderer.render(scene, camera)\` automatically after \`renderAt\`).
- \`api\` provides:
  • \`api.THREE\`, \`api.scene\`, \`api.camera\` (PerspectiveCamera), \`api.renderer\` (ACESFilmicToneMapping + PCFSoftShadowMap enabled)
  • \`api.state\` (the object returned from \`setup(api)\`)
  • \`api.width\` (${dims.width}), \`api.height\` (${dims.height}), \`api.duration\` (${input.config.durationSec}s), \`api.fps\` (${input.config.fps})
  • \`api.progress\` (0.0 -> 1.0 normalized phase), \`api.tau\` (Math.PI * 2)
  • \`api.transparentBg\` (${input.config.transparentBg}) — if \`!api.transparentBg\`, set \`api.scene.background = new THREE.Color(...)\`; if \`api.transparentBg\`, keep \`api.scene.background = null\`.
  • \`api.refTexture\` (THREE.Texture | null — uploaded reference image texture if provided)
  • \`api.math\` (\`clamp, lerp, smoothstep, remap, easeOutCubic, easeInOutCubic, easeOutQuint, easeInOutQuint, easeOutBack, spring, noise2D, noise3D, fbm3D\`)`

  const r3 = input.dimension === "3d" ? input.recipe3d : null
  const isBrightOrTransmittedField = Boolean(
    r3 &&
      ((typeof r3.brightness === "number" && r3.brightness >= 62) ||
        /transmit|backlit|bright|daylight|overcast|paper|slide/i.test(
          `${r3.light} ${r3.signature || ""} ${r3.optics}`
        ))
  )
  const primaryBgHex = r3?.palette?.[0] || "#14171f"
  const accentHexes = r3?.palette?.slice(1) || []

  const recipeSection = r3
    ? `\nAUTHENTIC 3D VISUAL RECIPE (from cpp-3d-styles #${
        r3.number ? `${String(r3.number).padStart(3, "0")} / ` : ""
      }${r3.id} — "${r3.style}"):
- Collection / Mood / Scale: ${r3.collection} · ${r3.mood}${r3.scale ? ` · Scale: ${r3.scale}` : ""}
${r3.signature ? `- Visual Signature (MUST LOOK LIKE THIS): ${r3.signature}\n` : ""}${
        r3.mechanism ? `- Core Optical / Physical Mechanism: ${r3.mechanism}\n` : ""
      }- Form Construction: ${r3.form}
- Surface & Material Behavior: ${r3.surface}
- Optics, Camera & Lighting: ${r3.optics} (Camera: ${r3.camera}, Light: ${r3.light})
- Movement & Timing Choreography: ${r3.timing}
${
  r3.referenceAction
    ? `- Original Reference Study (transfer the VISUAL TECHNIQUE above to the user's subject, do not copy the old subject): ${r3.referenceAction}\n`
    : ""
}${r3.qualityCheck ? `- Visual Self-Check: ${r3.qualityCheck}\n` : ""}${
        r3.avoidBypass
          ? `- FORBIDDEN CHEAP SHORTCUT (DO NOT DO THIS): Never settle for "${r3.avoidBypass}" or generic lit 3D balls floating in dark space!\n`
          : ""
      }- MANDATORY AUTHENTIC COLOR PALETTE (use these EXACT hex colors as defaults in \`export const params\` — DO NOT invent neon/dark space colors!):
  • Primary Field / Background Color: ${primaryBgHex} (${
        isBrightOrTransmittedField
          ? "BRIGHT / TRANSMITTED FIELD — keep the background bright/luminous like paper, glass slide, or daylight; DO NOT add a dark space backdrop or dark stage floor shadows!"
          : "Use this exact base field tone for the environment/background"
      })
  • Subject & Optical Stain / Accent Colors: ${accentHexes.join(", ") || primaryBgHex}
- RENDERING FIDELITY DIRECTIVE:
  Reproduce the exact look of this style! Whenever the mechanism involves optical path difference (DIC/Nomarski directional relief), refraction/dispersion, implicit metaballs/fluid, watercolour/impasto pigment, X-ray/interference, or custom cel/hatching relief, implement a custom GLSL \`THREE.ShaderMaterial\` (fullscreen analytical/raymarched optical field or custom per-pixel optical surface shader) so the rendered frames genuinely match the "${
    r3.style
  }" aesthetic in the Atlas rather than generic standard-lit polygons.`
    : ""

  const loopRule = input.config.seamlessLoop
    ? `- SEAMLESS LOOP REQUIRED: Every motion, rotation, wave, and camera orbit MUST be strictly periodic over \`phase = api.progress * api.tau\` (integer multiples of \`phase\`, or smooth enter+exit returning to exact initial state at \`progress = 1.0\`) so \`frame(0)\` and \`frame(end)\` connect with ZERO jump!`
    : `- Timeline runs once from \`t = 0\` to \`t = ${input.config.durationSec}\` seconds with expressive easing.`

  const refRule = input.hasReferenceImage
    ? `- REFERENCE IMAGE ATTACHED: Match its color mood/subject, and if appropriate integrate \`api.refImage\` (2D) or \`api.refTexture\` (3D plane/billboard/displacement/material) gracefully with a fallback if null.`
    : ""

  const notesBlock =
    input.revisionNotes && input.revisionNotes.length > 0
      ? `\nFRAME REVISION NOTES (motlab selection notes — address EVERY numbered note while keeping approved work intact):\n` +
        input.revisionNotes
          .map(
            (n, i) =>
              `#${i + 1} @ t=${n.timeSec.toFixed(2)}s (frame position x=${Math.round(
                n.xNorm * 100
              )}%, y=${Math.round(n.yNorm * 100)}%): ${n.note}`
          )
          .join("\n")
      : ""

  const errorBlock = input.runtimeError
    ? `\nCRITICAL RUNTIME ERROR TO FIX IMMEDIATELY:\n\`\`\`\n${input.runtimeError}\n\`\`\`\nFix the bug cleanly while preserving the visual design.`
    : ""

  const checkWarnings =
    input.checkReport && input.checkReport.findings.some((f) => f.level !== "pass")
      ? `\nMOTION CHECK DIAGNOSTICS TO IMPROVE:\n` +
        input.checkReport.findings
          .filter((f) => f.level !== "pass")
          .map((f) => `- [${f.level.toUpperCase()}] ${f.message}`)
          .join("\n")
      : ""

  const existingCodeBlock =
    (isRevision || input.runtimeError || (input.revisionNotes && input.revisionNotes.length > 0)) &&
    input.existingCode
      ? `\nCURRENT SCENE CODE TO REVISE:\n\`\`\`javascript\n${input.existingCode.trim()}\n\`\`\``
      : ""

  return `You are a Principal Motion Graphics & Procedural 3D Shader Director creating commercial microstock animations for StockStudio Pro Motion Studio.

USER CREATIVE BRIEF:
"${input.userPrompt.trim() || "Create a captivating commercial microstock motion graphic loop."}"

TECHNICAL SPECIFICATION:
${input.dimension === "3d" ? engineContract3d : engineContract2d}
${recipeSection}

STRICT QUALITY & SAFETY RULES:
1. Pure deterministic function of \`t\` / \`api.progress\`: NEVER use \`requestAnimationFrame\`, \`setInterval\`, \`Date.now()\`, or unseeded \`Math.random()\` inside \`renderAt\`! Any randomness in \`setup\` MUST use a deterministic formula (e.g. \`Math.sin(i * 127.1) * 43758.5453\`).
2. ZERO external \`import\` statements — everything runs offline inside StockStudio Pro's sandbox.
3. Scale all sizes/typography proportionally to \`Math.min(api.width, api.height)\` so the scene renders crisply at both 1080p and 4K.
${loopRule}
${refRule}
${errorBlock}${checkWarnings}${notesBlock}${existingCodeBlock}

OUTPUT FORMAT:
Return ONLY ONE clean \`\`\`javascript code block containing \`export const params = [...]\`${
    input.dimension === "3d" ? ", `export function setup(api) { ... }`," : ""
  } and \`export function renderAt(t, api) { ... }\`. Do not include prose outside the code block.`
}

export interface ParsedAtlasRecipe {
  id: string
  style: string
  signature: string
  form: string
  surface: string
  optics: string
  timing: string
  referenceScene: string
}

/**
 * Parses the text produced by the "Copy recipe" button of the official
 * cpp-3d-styles Atlas (a C++ oriented brief) so it can be re-targeted to the
 * Motion Studio Three.js / WebGL2 skill prompt.
 */
export function parseAtlasCopiedRecipe(raw: string): ParsedAtlasRecipe | null {
  if (!raw || typeof raw !== "string") return null
  const head = /visual language of\s+(.+?)\s+\(C\+\+ 3D Styles #([0-9a-z]+)\)/i.exec(raw)
  if (!head) return null
  const pick = (label: string): string => {
    const m = new RegExp(`^${label}\\s+[\\u2014\\u2013-]\\s+(.+)$`, "im").exec(raw)
    return m ? m[1].trim() : ""
  }
  const lines = raw.split(/\r?\n/)
  return {
    style: head[1].trim(),
    id: head[2].trim().toLowerCase(),
    signature: (lines[1] ?? "").trim(),
    form: pick("Form"),
    surface: pick("Surface"),
    optics: pick("Light and camera"),
    timing: pick("Movement"),
    referenceScene: pick("Reference scene"),
  }
}

/** True when an AI answered in C++/Python instead of JavaScript scene code. */
export function looksLikeNonJsAnswer(raw: string): boolean {
  return /#include\s*[<"]|int\s+main\s*\(|std::|^\s*import\s+numpy|^\s*def\s+\w+\(/m.test(raw || "")
}

/**
 * Extracts executable scene JavaScript from an AI response (API or Web Account clipboard).
 */
export function extractMotionCodeFromAiResponse(raw: string): string | null {
  if (!raw || typeof raw !== "string") return null
  const trimmed = raw.trim()

  // Prefer fenced code block containing `renderAt`
  const fenceRegex = /```(?:javascript|js|typescript|ts)?\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const candidate = match[1].trim()
    if (/\brenderAt\s*\(/.test(candidate)) {
      return candidate
    }
  }

  // Fallback: raw code directly containing `function renderAt` or `renderAt =`
  if (
    /\b(?:export\s+function\s+renderAt|function\s+renderAt|const\s+renderAt)\b/.test(trimmed)
  ) {
    return trimmed
  }

  return null
}
