// Installs the realism kit into StockStudio Pro. All anchors are checked before
// anything is written: if one is missing, the project is left untouched.
// Usage (from the project root): node <skill>/scripts/apply.mjs [--dry-run]
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const refs = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "references")
const motion = path.join(process.cwd(), "src", "motion")
const dryRun = process.argv.includes("--dry-run")
if (!fs.existsSync(path.join(motion, "sandbox-runtime.ts"))) {
  console.error("Run this from the project root (src/motion/sandbox-runtime.ts not found).")
  process.exit(1)
}

const R = "sandbox-runtime.ts"
const P = "skill-prompt.ts"
const C = "styles-catalog.ts"
const edits = []
/** find: exact string that occurs once, or [start, end] to replace a whole range */
const edit = (file, why, find, replace) => edits.push({ file, why, find, replace })

edit(R, "Import the kit", '} from "./types"\n\n// Scrub', '} from "./types"\nimport { buildFullscreenFragment, createRealismKit } from "./fx"\n\n// Scrub')
edit(R, "Kit state", "let refAssetNames: string[] = []\n",
  "let refAssetNames: string[] = []\n// Same images for custom shaders, sampled as raw sRGB so colours match the upload\nlet refShaderTextures: THREE.Texture[] = []\n\nconst realism = createRealismKit()\nlet sceneRendering = false\n")
edit(R, "Expose helpers on api.fx", "    glslNoise: GLSL_NOISE_LIB,\n",
  "    glslNoise: GLSL_NOISE_LIB,\n    ...realism.api({ scene: glScene, transparentBg, isRendering: () => sceneRendering }),\n")
for (let i = 0; i < 4; i++) {
  edit(R, `Colour-correct uRefTex${i}`, `uRefTex${i}: { value: refTextures[${i}] ?? null },`, `uRefTex${i}: { value: refShaderTextures[${i}] ?? null },`)
}
edit(R, "Fix shader header (ssFbm / varying vUv)",
  ['      const rawFrag = opts.fragmentShader || ""\n', "        : rawFrag\n"],
  '      const fragSource = buildFullscreenFragment(opts.fragmentShader || "", GLSL_NOISE_LIB)\n')
edit(R, "Colour-correct artwork plane", "      const tex = refTextures[texIndex] ?? null\n", "      const tex = refShaderTextures[texIndex] ?? null\n")
edit(R, "Dispose", "function disposeThreeResources() {\n",
  "function disposeThreeResources() {\n  realism.reset()\n  for (const tex of refShaderTextures) tex.dispose()\n  refShaderTextures = []\n")
edit(R, "Mark render phase",
  "      activeModule.renderAt(api.t as number, api)\n      const layerPass = apply3dLayersAndCollectBounds(api.t as number, safeDur)\n",
  "      sceneRendering = true\n      try {\n        activeModule.renderAt(api.t as number, api)\n      } finally {\n        sceneRendering = false\n      }\n      const layerPass = apply3dLayersAndCollectBounds(api.t as number, safeDur)\n")
edit(R, "Keep shadows with the default Z-order", "        if (layerOrder.length > 0 && layerPass.buckets.length > 1) {\n",
  '        realism.beforeRender(glRenderer, glScene, (api.progress as number) * Math.PI * 2)\n        // Separate passes drop cross-layer shadows, reflections and depth, so use\n        // them only when the user really reordered the tracks.\n        const stackKey = (order?: string[]) =>\n          resolveBottomToTopLayerOrder(layerPass.buckets, order).map((b) => b.id).join("|")\n        if (layerOrder.length > 0 && layerPass.buckets.length > 1 && stackKey(layerOrder) !== stackKey()) {\n')
edit(R, "Restore visibility before the glow pass", "          } finally {\n            glScene.background = savedSceneBg\n",
  "          } finally {\n            prePassVis.forEach((visible, obj) => {\n              obj.visible = visible\n            })\n            glScene.background = savedSceneBg\n")
edit(R, "Glow pass", "          glRenderer.render(glScene, glCamera)\n        }\n      } finally {\n        layerPass.restore()\n",
  "          glRenderer.render(glScene, glCamera)\n        }\n        realism.afterRender(glRenderer, glScene, glCamera)\n      } finally {\n        layerPass.restore()\n")
edit(R, "Load raw reference textures", '  if (activeDimension === "2d") {\n    ctx2d = stageCanvas.getContext(',
  '  refShaderTextures = loadedAssets.map((a) => {\n    const tex = new THREE.Texture(a.img)\n    tex.colorSpace = THREE.NoColorSpace\n    tex.needsUpdate = true\n    return tex\n  })\n\n  if (activeDimension === "2d") {\n    ctx2d = stageCanvas.getContext(')
edit(R, "Anisotropy", "      for (const tex of refTextures) {\n        tex.anisotropy = maxAniso", "      for (const tex of [...refTextures, ...refShaderTextures]) {\n        tex.anisotropy = maxAniso")

edit(P, "Import effects block", 'import { resolveAutoMotionCraftHint } from "./styles-catalog"\n',
  'import { buildEffectsBlock, type MotionEffectId } from "./effects-catalog"\nimport { resolveAutoMotionCraftHint } from "./styles-catalog"\n')
edit(P, "Input field", "  checkReport?: MotionCheckReport | null\n}",
  "  checkReport?: MotionCheckReport | null\n  /** effects ticked by the user; empty = the model picks what the brief needs */\n  effects?: MotionEffectId[]\n}")
edit(P, "Build the block", "  const autoDomainHint =\n",
  "  const effectsBlock = buildEffectsBlock(input.effects, effectiveTargetMode, input.style.id)\n\n  const autoDomainHint =\n")
edit(P, "Insert the block", "${engineSection}\n\nSHARED", "${engineSection}\n${effectsBlock}\n\nSHARED")

const scene = fs.readFileSync(path.join(refs, "golden-hour.scene.js"), "utf8").replace(/\r\n/g, "\n").trimEnd()
const escaped = scene.replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("${", "\\${")
const preset = `
  // 16. GOLDEN HOUR REALISM (named effects showcase)
  {
    id: "golden-hour-realism",
    name: "Golden Hour Realism",
    category: "3D & Shader",
    enginePreference: "3d",
    summary:
      "Low sun from behind, wet paving with a mirror puddle, backlit leaves, glowing lamps and soft distance fog.",
    tags: ["Realism", "Reflection", "Three.js 3D"],
    styleDirective: \`MOTION STYLE — GOLDEN HOUR REALISM:
- Name the effects and build each one: procedural noise, bump, roughness (wet/dry), contact AO, one directional sun shadow from behind, leaf translucency, planar reflection, Fresnel rim, distance fog, emissive bloom, ACES.
- Keep one hero object on the ground, something translucent against the sun, and something far away for the fog to soften.\`,
    previewSpec: {
      id: "motion-preview-goldenhour",
      dimension: "3d",
      defaultConfig: { durationSec: 6, fps: 30, transparentBg: false },
      starterCode: \`` + escaped + "`," + `
    },
  },
]

export function getMotionStyleById`
edit(C, "Add preset", "\n]\n\nexport function getMotionStyleById", preset)
edit(C, "Auto hint", "  if (/\\b(3d|produk|product|clay",
  '  if (/\\b(realistis|realistic|photoreal|golden hour|genangan|puddle|wet street)/i.test(q)) {\n    return getMotionStyleById("golden-hour-realism").styleDirective\n  }\n  if (/\\b(3d|produk|product|clay')

// Background shaders must be drawn before solid meshes. A transparent material is
// drawn after them, and with depthTest off it paints over the whole scene.
const bgFind = "        transparent: true,\n      })\n\n      const geo = new THREE.PlaneGeometry(2, 2)"
const bgFix = `        transparent: !isBg,
        blending: isBg ? THREE.CustomBlending : THREE.NormalBlending,
        blendSrcAlpha: THREE.OneFactor,
      })

      const geo = new THREE.PlaneGeometry(2, 2)`

const kitFiles = [
  ...fs.readdirSync(path.join(refs, "fx")).map((name) => path.join("fx", name)),
  "effects-catalog.ts",
]
const copyKit = () => {
  fs.mkdirSync(path.join(motion, "fx"), { recursive: true })
  for (const rel of kitFiles) fs.copyFileSync(path.join(refs, rel), path.join(motion, rel))
}

// Upgrade of an earlier install: refresh the kit files and add the background fix
if (fs.existsSync(path.join(motion, "fx", "index.ts"))) {
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n") : null)
  const stale = kitFiles.filter((rel) => read(path.join(motion, rel)) !== read(path.join(refs, rel)))
  const file = path.join(motion, R)
  const raw = fs.readFileSync(file, "utf8")
  const text = raw.replace(/\r\n/g, "\n")
  const needsBg = !text.includes("transparent: !isBg")
  if (needsBg && text.split(bgFind).length !== 2) {
    console.error("Installed, but the background fix anchor was not found. Nothing changed; apply it by hand (see SKILL.md).")
    process.exit(1)
  }
  if (!needsBg && !stale.length) {
    console.log("Already installed and up to date. Nothing changed.")
    process.exit(0)
  }
  const todo = [...(needsBg ? ["background fix in " + R] : []), ...stale]
  if (dryRun) {
    console.log("Dry run OK. Would update: " + todo.join(", "))
    process.exit(0)
  }
  if (needsBg) {
    const fixed = text.replace(bgFind, () => bgFix)
    fs.writeFileSync(file, raw.includes("\r\n") ? fixed.replaceAll("\n", "\r\n") : fixed)
  }
  copyKit()
  console.log("Updated: " + todo.join(", "))
  process.exit(0)
}
edit(R, "Draw background shaders behind solid objects", bgFind, bgFix)

const files = {}
const failed = []
for (const { file, why, find, replace } of edits) {
  if (!files[file]) {
    const raw = fs.readFileSync(path.join(motion, file), "utf8")
    files[file] = { crlf: raw.includes("\r\n"), text: raw.replace(/\r\n/g, "\n") }
  }
  const f = files[file]
  const [start, end] = Array.isArray(find) ? find : [find, null]
  const count = f.text.split(start).length - 1
  const from = f.text.indexOf(start)
  const to = end === null ? from + start.length : f.text.indexOf(end, from)
  if (count !== 1 || to < 0) {
    failed.push(`${file} — ${why} (anchor found ${count}x)`)
    continue
  }
  const stop = end === null ? to : to + end.length
  f.text = f.text.slice(0, from) + replace + f.text.slice(stop)
}
if (failed.length) {
  console.error("Nothing was written. These anchors no longer match:\n - " + failed.join("\n - "))
  process.exit(1)
}
if (dryRun) {
  console.log(`Dry run OK: ${edits.length} edits would apply.`)
  process.exit(0)
}
for (const [file, f] of Object.entries(files)) {
  fs.writeFileSync(path.join(motion, file), f.crlf ? f.text.replaceAll("\n", "\r\n") : f.text)
}
copyKit()
console.log(`Installed: ${edits.length} edits, src/motion/fx/, src/motion/effects-catalog.ts`)
