import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import {
  captureRealPresetPoster,
  startDirectHoverPreview,
} from "../motion/hover-preview-engine"
import {
  CPP_3D_STYLES_ATLAS_URL,
  MOTION_STUDIO_HUB_CARDS,
  MotionHubCardId,
} from "../motion/hub-cards"
import { MOTION_CHARACTER_PRESETS } from "../motion/presets"
import {
  getMotionSession,
  MotionAiMode,
  patchMotionSession,
  ThreeDSubView,
} from "../motion/session-store"
import {
  buildMotionSkillPrompt,
  extractMotionCodeFromAiResponse,
  looksLikeNonJsAnswer,
  parseAtlasCopiedRecipe,
} from "../motion/skill-prompt"
import {
  Cpp3dStyleRecipe,
  MotionAnnotationNote,
  MotionAspectId,
  MotionCharacterPreset,
  MotionCheckReport,
  MotionDimension,
  MotionExportFormat,
  MotionParamControl,
  MotionParamValues,
  MotionProjectConfig,
  MotionResolutionId,
  ParentToSandboxMessage,
  resolveCanvasDimensions,
  SandboxToParentMessage,
} from "../motion/types"

type GalleryFilter = "all" | MotionDimension | "recipes"
type InspectorTab = "ai" | "controls" | "code" | "export"

export interface MotionWebAccountItem {
  id: string
  name: string
  providerName: string
}

interface ExternalToolInfo {
  id: string
  name: string
  purpose: string
  installed: boolean
  path: string | null
  source: string
  version: string
  target_version: string
}

interface DepProgressPayload {
  tool_id: string
  status: string
  percent: number
  detail: string
  error: string | null
}

interface MotionExportSessionInfo {
  session_id: string
  output_path: string
  format: string
}

interface MotionExportResult {
  output_path: string
  bytes: number
  frames_encoded: number
  elapsed_ms: number
}

interface MotionAiProviderStatus {
  id: string
  name: string
  key_count: number
  default_model: string
}

interface MotionAiBootstrap {
  active_provider: string
  active_model: string
  custom_base_url: string
  providers: MotionAiProviderStatus[]
}

interface MotionAiGenerateResp {
  code: string
  raw_response: string
  provider_used: string
  model_used: string
}

interface Cpp3dCatalogRecipeDetail {
  mood?: string
  scale?: string
  camera?: string
  movement?: string
  light?: string
  signature?: string
  form?: string
  surface?: string
  optics?: string
  timing?: string
  action?: string
  mechanism?: string
  check?: string
  bypass?: string
}

interface Cpp3dCatalogEntry {
  id: string
  number?: number
  name: string
  style?: string
  look: string
  subjects: string[]
  terms: string[]
  cues: string[]
  palette?: string[]
  brightness?: number
  tile?: string
  recipe?: Cpp3dCatalogRecipeDetail
}

function catalogEntryToRecipe(entry: Cpp3dCatalogEntry): Cpp3dStyleRecipe {
  const pal =
    Array.isArray(entry.palette) && entry.palette.length >= 3
      ? entry.palette
      : ["#181b22", "#fe9300", "#38bdf8", "#e5e7eb"]
  const r = entry.recipe
  const tilePath = entry.tile || `tiles/${entry.id}.webp`
  return {
    id: entry.id,
    number: entry.number,
    style: entry.style ? `${entry.name} (${entry.style})` : entry.name,
    collection: entry.look,
    mood: r?.mood || entry.terms.slice(1, 3).join(" · ") || entry.look,
    scale: r?.scale || undefined,
    camera: r?.camera || "Cinematic procedural framing",
    movement: r?.movement || "Smooth harmonic seamless loop",
    light: r?.light || "Directional key + atmospheric rim",
    signature: r?.signature || entry.cues[0] || undefined,
    form: r?.form || entry.terms.join(", "),
    surface: r?.surface || entry.cues[0] || entry.terms.join(", "),
    optics: r?.optics || entry.cues.slice(1).join(" · ") || "Physical lighting with soft shadows",
    timing: r?.timing || "Continuous periodic motion across api.progress * api.tau",
    mechanism: r?.mechanism || undefined,
    referenceAction: r?.action || undefined,
    qualityCheck: r?.check || undefined,
    avoidBypass: r?.bypass || undefined,
    brightness: entry.brightness,
    tileUrl: `${CPP_3D_STYLES_ATLAS_URL.replace(/\/$/, "")}/${tilePath.replace(/^\//, "")}`,
    palette: pal,
  }
}

function buildCatalogStarterSceneCode(recipe: Cpp3dStyleRecipe): string {
  const bg = recipe.palette[0] || "#1a1d24"
  const c1 = recipe.palette[1] || "#fe9300"
  const c2 = recipe.palette[2] || "#38bdf8"
  const c3 = recipe.palette[3] || c1
  const c4 = recipe.palette[4] || c2
  const isBright = (recipe.brightness ?? 45) >= 62 || /transmit|backlit/i.test(recipe.light)
  return `export const params = [
  { key: "fieldColor", label: "Field / Background", type: "color", default: "${bg}" },
  { key: "primaryStain", label: "Primary Tone", type: "color", default: "${c1}" },
  { key: "secondaryStain", label: "Secondary Tone", type: "color", default: "${c2}" },
  { key: "accentTone", label: "Accent Tone", type: "color", default: "${c4}" },
  { key: "reliefStrength", label: "Optical Relief", type: "number", default: 1.0, min: 0.2, max: 2.0, step: 0.05 }
];

export function setup(api) {
  const THREE = api.THREE;
  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const uniforms = {
    uPhase: { value: 0 },
    uAspect: { value: api.width / Math.max(1, api.height) },
    uField: { value: new THREE.Color("${bg}") },
    uC1: { value: new THREE.Color("${c1}") },
    uC2: { value: new THREE.Color("${c2}") },
    uC3: { value: new THREE.Color("${c3}") },
    uAccent: { value: new THREE.Color("${c4}") },
    uRelief: { value: 1.0 },
    uBright: { value: ${isBright ? "1.0" : "0.0"} },
    uAlpha: { value: api.transparentBg ? 1.0 : 0.0 }
  };
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    uniforms,
    vertexShader: \`
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    \`,
    fragmentShader: \`
      varying vec2 vUv;
      uniform float uPhase;
      uniform float uAspect;
      uniform vec3 uField;
      uniform vec3 uC1;
      uniform vec3 uC2;
      uniform vec3 uC3;
      uniform vec3 uAccent;
      uniform float uRelief;
      uniform float uBright;
      uniform float uAlpha;

      float blobField(vec2 p, float ph) {
        vec2 cA = vec2(-0.34 * cos(ph), 0.14 * sin(ph * 2.0));
        vec2 cB = vec2(0.34 * cos(ph), -0.14 * sin(ph * 2.0));
        vec2 cC = vec2(0.08 * sin(ph), 0.22 * cos(ph));
        float dA = exp(-dot(p - cA, p - cA) * 7.5);
        float dB = exp(-dot(p - cB, p - cB) * 7.5);
        float dC = 0.55 * exp(-dot(p - cC, p - cC) * 14.0);
        float wave = 0.06 * sin(p.x * 16.0 - ph * 2.0) * cos(p.y * 14.0 + ph);
        return dA + dB + dC + wave * (dA + dB);
      }

      void main() {
        vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0) * 1.65;
        float eps = 0.012;
        float f0 = blobField(p, uPhase);
        float fx = blobField(p + vec2(eps, 0.0), uPhase) - f0;
        float fy = blobField(p + vec2(0.0, eps), uPhase) - f0;
        float nomarski = (fx * 0.75 - fy * 0.66) / eps * 0.085 * uRelief;

        float mask = smoothstep(0.16, 0.85, f0);
        float core = smoothstep(0.58, 1.12, f0);
        vec3 stain = mix(uC1, uC2, smoothstep(-0.5, 0.5, p.x));
        stain = mix(stain, uAccent, core * 0.72);

        vec3 base = mix(uField, uC3, 0.14 * (1.0 - length(p) * 0.45));
        vec3 col = mix(base, stain, mask * (uBright > 0.5 ? 0.78 : 0.88));
        col += nomarski * (uBright > 0.5 ? vec3(0.95, 0.93, 0.86) : uAccent * 0.9);
        float rim = smoothstep(0.28, 0.36, f0) * (1.0 - smoothstep(0.36, 0.48, f0));
        col = mix(col, uAccent, rim * 0.35);

        float outAlpha = uAlpha > 0.5 ? clamp(mask + rim, 0.0, 1.0) : 1.0;
        gl_FragColor = vec4(clamp(col, 0.0, 1.0), outAlpha);
      }
    \`
  });
  const quad = new THREE.Mesh(quadGeo, mat);
  quad.frustumCulled = false;
  api.scene.add(quad);
  return { uniforms };
}

export function renderAt(t, api) {
  const THREE = api.THREE;
  const u = api.state.uniforms;
  const p = api.params || {};
  u.uPhase.value = api.progress * api.tau;
  u.uAspect.value = api.width / Math.max(1, api.height);
  if (p.fieldColor) u.uField.value.set(p.fieldColor);
  if (p.primaryStain) u.uC1.value.set(p.primaryStain);
  if (p.secondaryStain) u.uC2.value.set(p.secondaryStain);
  if (p.accentTone) u.uAccent.value.set(p.accentTone);
  u.uRelief.value = Number(p.reliefStrength ?? 1.0);
  u.uAlpha.value = api.transparentBg ? 1.0 : 0.0;
  api.scene.background = api.transparentBg ? null : new THREE.Color(p.fieldColor || "${bg}");
}
`
}

function buildCatalogVirtualPreset(
  entry: Cpp3dCatalogEntry,
  recipeOverride?: Cpp3dStyleRecipe | null
): MotionCharacterPreset {
  const recipe = recipeOverride ?? catalogEntryToRecipe(entry)
  return {
    id: `atlas-${entry.id}`,
    dimension: "3d",
    badge: `3D · ATLAS #${entry.id.toUpperCase()}`,
    name: `#${entry.id} · ${entry.name}`,
    description: recipe.signature || entry.cues[0] || entry.look,
    recommendedExport: "mp4",
    defaultConfig: {
      aspect: "16:9",
      resolution: "1080p",
      fps: 30,
      durationSec: 6,
      seamlessLoop: true,
      transparentBg: false,
    },
    recipe3d: recipe,
    promptHint: `Tulis subjek animasi Anda dalam gaya "${entry.name}" (contoh: pembelahan sel, tetesan cairan, logo produk)…`,
    starterCode: buildCatalogStarterSceneCode(recipe),
  }
}

function exportFormatLabel(fmt: MotionExportFormat): string {
  switch (fmt) {
    case "mp4":
      return ".MP4 (H.264)"
    case "mov":
      return ".MOV (ProRes 422)"
    case "mov_alpha":
      return ".MOV Alpha (Transparent)"
    case "gif":
      return ".GIF (256-Color Loop)"
  }
}

// -----------------------------------------------------------------------------
// Instant Poster + Single-Active Hover-to-Play Style Preview Component
// -----------------------------------------------------------------------------

function StylePreviewThumbnail({
  preset,
  isHovered,
  compact = false,
  paramOverrides,
  cacheKey,
}: {
  preset: MotionCharacterPreset
  isHovered: boolean
  compact?: boolean
  paramOverrides?: MotionParamValues
  cacheKey?: string
}) {
  const [posterUrl, setPosterUrl] = useState<string>("")
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [liveLoaded, setLiveLoaded] = useState(false)

  // Capture a 100% real frame directly from `preset.starterCode` (`renderAt`)
  useEffect(() => {
    let active = true
    void captureRealPresetPoster(preset, paramOverrides, cacheKey).then((url) => {
      if (active && url) {
        setPosterUrl(url)
      }
    })
    return () => {
      active = false
    }
  }, [preset, paramOverrides, cacheKey])

  useEffect(() => {
    if (!isHovered || !canvasRef.current) {
      setLiveLoaded(false)
      return
    }
    const controller = startDirectHoverPreview(
      canvasRef.current,
      preset,
      {
        onReady: () => setLiveLoaded(true),
        onError: () => setLiveLoaded(false),
      },
      paramOverrides
    )
    return () => {
      controller.stop()
      setLiveLoaded(false)
    }
  }, [isHovered, preset, paramOverrides])

  return (
    <div
      className={`ms-preview-thumb ${
        preset.defaultConfig.transparentBg ? "is-checker" : ""
      }`}
    >
      {posterUrl && (
        <img
          src={posterUrl}
          alt={`${preset.name} style preview`}
          className={`ms-preview-poster ${isHovered && liveLoaded ? "is-hidden" : ""}`}
        />
      )}
      {isHovered && (
        <canvas
          ref={canvasRef}
          className="ms-preview-live-canvas"
          aria-label={`${preset.name} live preview`}
        />
      )}
      {!compact && (
        <span className={`ms-preview-pill ${isHovered && liveLoaded ? "is-live" : ""}`}>
          {isHovered ? (liveLoaded ? "● LIVE PREVIEW" : "STARTING…") : "HOVER TO PLAY"}
        </span>
      )}
    </div>
  )
}

// -----------------------------------------------------------------------------
// Main Motion Studio Panel
// -----------------------------------------------------------------------------

export default function MotionStudioPanel({
  webAiAccounts = [],
  onOpenWebAiAccount,
  onAddWebAiAccount,
}: {
  webAiAccounts?: MotionWebAccountItem[]
  onOpenWebAiAccount?: (accountId: string) => void
  onAddWebAiAccount?: () => void
}) {
  const initial = useMemo(() => getMotionSession(), [])

  const [activeHubCard, setActiveHubCard] = useState<MotionHubCardId | null>(
    initial.activeHubCard
  )
  const [threeDSubView, setThreeDSubView] = useState<ThreeDSubView>(
    initial.threeDSubView
  )
  const [atlasPickInput, setAtlasPickInput] = useState<string>("")
  const [galleryFilter, setGalleryFilter] = useState<GalleryFilter>("all")
  const [hoveredCardId, setHoveredCardId] = useState<string | null>(null)
  const [miniPreviewHovered, setMiniPreviewHovered] = useState(false)

  const [activePreset, setActivePreset] = useState<MotionCharacterPreset | null>(
    initial.activePreset
  )
  const [dimension, setDimension] = useState<MotionDimension>(initial.dimension)
  const [config, setConfig] = useState<MotionProjectConfig>(initial.config)
  const [codeDraft, setCodeDraft] = useState<string>(initial.codeDraft)
  const [activeCode, setActiveCode] = useState<string>(initial.activeCode)
  const [paramSchema, setParamSchema] = useState<MotionParamControl[]>([])
  const [paramValues, setParamValues] = useState<MotionParamValues>(initial.paramValues)
  const [refImageDataUrl, setRefImageDataUrl] = useState<string | null>(
    initial.refImageDataUrl
  )
  const [refImageName, setRefImageName] = useState<string>(initial.refImageName)

  // AI Co-Pilot & Revision Notes State
  const [aiMode, setAiMode] = useState<MotionAiMode>(initial.aiMode)
  const [aiPrompt, setAiPrompt] = useState<string>(initial.aiPrompt)
  const [aiProviders, setAiProviders] = useState<MotionAiProviderStatus[]>([])
  const [selectedProvider, setSelectedProvider] = useState<string>(
    initial.selectedProvider
  )
  const [selectedModel, setSelectedModel] = useState<string>(initial.selectedModel)
  const [inlineApiKey, setInlineApiKey] = useState<string>("")
  const [savingApiKey, setSavingApiKey] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)
  const [selectedWebAccountId, setSelectedWebAccountId] = useState<string>(
    initial.selectedWebAccountId || webAiAccounts[0]?.id || ""
  )
  const [pinMode, setPinMode] = useState<boolean>(false)
  const [revisionNotes, setRevisionNotes] = useState<MotionAnnotationNote[]>(
    initial.revisionNotes
  )
  const [catalogEntries, setCatalogEntries] = useState<Cpp3dCatalogEntry[]>([])
  const [catalogQuery, setCatalogQuery] = useState<string>("")
  const [catalogLook, setCatalogLook] = useState<string>("all")
  const [catalogPage, setCatalogPage] = useState<number>(0)
  const [atlasThumbFailed, setAtlasThumbFailed] = useState(false)
  const [awaitingClipboardApply, setAwaitingClipboardApply] = useState<boolean>(() =>
    Boolean(getMotionSession().pendingClipboardAutoApply && getMotionSession().activePreset)
  )
  const [selectedCatalogEntry, setSelectedCatalogEntry] = useState<Cpp3dCatalogEntry | null>(
    initial.selectedCatalogEntry
  )
  const [atlasRecipeOverride, setAtlasRecipeOverride] = useState<Cpp3dStyleRecipe | null>(
    initial.atlasRecipeOverride
  )

  // Playback, Diagnostics & Export State
  const [sandboxReady, setSandboxReady] = useState(false)
  const [isPlaying, setIsPlaying] = useState(true)
  const [currentTime, setCurrentTime] = useState(0)
  const [currentFrame, setCurrentFrame] = useState(0)
  const [sceneError, setSceneError] = useState<string | null>(null)
  const [checkReport, setCheckReport] = useState<MotionCheckReport | null>(null)
  const [checking, setChecking] = useState(false)
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("ai")
  const [exportFormat, setExportFormat] = useState<MotionExportFormat>(
    initial.exportFormat
  )
  const [supersample, setSupersample] = useState<boolean>(true)
  const [ffmpegInfo, setFfmpegInfo] = useState<ExternalToolInfo | null>(null)
  const [ffmpegInstalling, setFfmpegInstalling] = useState(false)
  const [ffmpegInstallProgress, setFfmpegInstallProgress] = useState<{
    percent: number
    detail: string
  } | null>(null)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportProgress, setExportProgress] = useState<{
    frame: number
    total: number
    stage: string
  } | null>(null)
  const [lastExportResult, setLastExportResult] = useState<MotionExportResult | null>(
    null
  )
  const [exportError, setExportError] = useState<string | null>(null)
  const [toastMsg, setToastMsg] = useState<string | null>(null)

  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const reqSeqRef = useRef(0)
  const pendingCaptureMapRef = useRef<
    Map<string, { resolve: (dataUrl: string) => void; reject: (err: Error) => void }>
  >(new Map())
  const cancelExportRef = useRef(false)

  // Keep session store synchronized so jumping to Web Account and back never loses work
  useEffect(() => {
    patchMotionSession({
      activeHubCard,
      threeDSubView,
      activePreset,
      dimension,
      config,
      codeDraft,
      activeCode,
      paramValues,
      refImageDataUrl,
      refImageName,
      exportFormat,
      aiMode,
      aiPrompt,
      selectedProvider,
      selectedModel,
      selectedWebAccountId,
      revisionNotes,
      selectedCatalogEntry,
      atlasRecipeOverride,
    })
  }, [
    selectedCatalogEntry,
    atlasRecipeOverride,
    activeHubCard,
    threeDSubView,
    activePreset,
    dimension,
    config,
    codeDraft,
    activeCode,
    paramValues,
    refImageDataUrl,
    refImageName,
    exportFormat,
    aiMode,
    aiPrompt,
    selectedProvider,
    selectedModel,
    selectedWebAccountId,
    revisionNotes,
  ])

  useEffect(() => {
    if (!selectedWebAccountId && webAiAccounts.length > 0) {
      setSelectedWebAccountId(webAiAccounts[0].id)
    }
  }, [selectedWebAccountId, webAiAccounts])

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg)
    window.setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr))
    }, 3000)
  }, [])

  const postToSandbox = useCallback((msg: ParentToSandboxMessage) => {
    const win = iframeRef.current?.contentWindow
    if (!win) return
    win.postMessage(msg, "*")
  }, [])

  // Load saved AI provider keyring status
  const refreshAiProviders = useCallback(async () => {
    try {
      const boot = await invoke<MotionAiBootstrap>("motion_ai_get_providers_status")
      setAiProviders(boot.providers)
      if (!getMotionSession().selectedProvider && boot.active_provider) {
        setSelectedProvider(boot.active_provider)
      }
      const hasAnyApiKey = boot.providers.some((p) => p.key_count > 0)
      if (hasAnyApiKey && webAiAccounts.length === 0) {
        setAiMode("api_key")
      }
    } catch {
      // Browser preview fallback
    }
  }, [webAiAccounts.length])

  useEffect(() => {
    void refreshAiProviders()
  }, [refreshAiProviders])

  // Lazy-load 630 official cpp-3d-styles recipes when 3D Style card is opened
  useEffect(() => {
    if ((activeHubCard !== "3d-style" && galleryFilter !== "recipes") || catalogEntries.length > 0) {
      return
    }
    void import("../motion/cpp3d-catalog.json").then((mod) => {
      const list = (mod.default ?? mod) as unknown as Cpp3dCatalogEntry[]
      if (Array.isArray(list)) setCatalogEntries(list)
    })
  }, [activeHubCard, galleryFilter, catalogEntries.length])

  const catalogLooks = useMemo(() => {
    const s = new Set<string>()
    for (const item of catalogEntries) {
      if (item.look) s.add(item.look)
    }
    return Array.from(s).sort()
  }, [catalogEntries])

  const filteredCatalogAll = useMemo(() => {
    const q = catalogQuery.trim().toLowerCase()
    return catalogEntries.filter((item) => {
      if (catalogLook !== "all" && item.look !== catalogLook) return false
      if (!q) return true
      return (
        item.id.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.look.toLowerCase().includes(q) ||
        item.terms.some((t) => t.toLowerCase().includes(q)) ||
        item.cues.some((c) => c.toLowerCase().includes(q))
      )
    })
  }, [catalogEntries, catalogLook, catalogQuery])

  const RECIPES_PER_PAGE = 18
  const totalCatalogPages = Math.max(1, Math.ceil(filteredCatalogAll.length / RECIPES_PER_PAGE))
  const pagedCatalog = useMemo(() => {
    const safePage = Math.min(catalogPage, totalCatalogPages - 1)
    const start = safePage * RECIPES_PER_PAGE
    return filteredCatalogAll.slice(start, start + RECIPES_PER_PAGE)
  }, [filteredCatalogAll, catalogPage, totalCatalogPages])

  const openCatalogRecipe = useCallback(
    (entry: Cpp3dCatalogEntry, recipeOverride: Cpp3dStyleRecipe | null = null) => {
      const virtualPreset = buildCatalogVirtualPreset(entry, recipeOverride)
      setHoveredCardId(null)
      setAtlasThumbFailed(false)
      setSandboxReady(false)
      setSelectedCatalogEntry(entry)
      setAtlasRecipeOverride(recipeOverride)
      setActivePreset(virtualPreset)
      setDimension("3d")
      setConfig({ ...virtualPreset.defaultConfig })
      setCodeDraft(virtualPreset.starterCode)
      setActiveCode(virtualPreset.starterCode)
      setExportFormat(virtualPreset.recommendedExport)
      setParamSchema([])
      setParamValues({})
      setRevisionNotes([])
      setPinMode(false)
      setSceneError(null)
      setAiError(null)
      setCheckReport(null)
      setCurrentTime(0)
      setCurrentFrame(0)
      setIsPlaying(true)
      setInspectorTab("ai")
    },
    []
  )

  // Auto-apply code from clipboard if returning from Web Account Co-Pilot Bridge!
  const tryApplyClipboardScene = useCallback(
    async (silentIfNoCode = false) => {
      // WebView2 may not hand focus back immediately after the AI window closes,
      // so retry the clipboard read a few times before giving up.
      let raw: string | null = null
      for (let attempt = 0; attempt < 8 && raw === null; attempt++) {
        try {
          window.focus()
          raw = await navigator.clipboard.readText()
        } catch {
          await new Promise((r) => window.setTimeout(r, 250))
        }
      }
      if (raw === null) {
        showToast("Gagal membaca clipboard otomatis — klik 'Paste AI Code' atau tempel manual di tab Code.")
        return false
      }
      const extracted = extractMotionCodeFromAiResponse(raw)
      if (!extracted) {
        if (looksLikeNonJsAnswer(raw)) {
          showToast(
            "AI menjawab dengan C++/Python. Kirim ulang lewat tombol 'Kirim Prompt' agar AI menulis JavaScript Three.js."
          )
        } else if (!silentIfNoCode) {
          showToast(
            "Belum ditemukan fungsi `renderAt(t, api)` di clipboard. Klik 'Copy code' pada jawaban AI terlebih dahulu."
          )
        }
        return false
      }
      setCodeDraft(extracted)
      setActiveCode(extracted)
      setCheckReport(null)
      setAiError(null)
      setInspectorTab("controls")
      showToast("⚡ Kode animasi AI berhasil diterapkan ke Motion Studio!")
      return true
    },
    [showToast]
  )

  useEffect(() => {
    if (getMotionSession().pendingClipboardAutoApply && activePreset) {
      patchMotionSession({ pendingClipboardAutoApply: false })
      setAwaitingClipboardApply(true)
      void tryApplyClipboardScene(true).finally(() => {
        setAwaitingClipboardApply(false)
      })
    } else {
      setAwaitingClipboardApply(false)
    }
  }, [activePreset, tryApplyClipboardScene])

  const openCharacter = useCallback((preset: MotionCharacterPreset) => {
    setHoveredCardId(null)
    setSandboxReady(false)
    setSelectedCatalogEntry(null)
    setAtlasRecipeOverride(null)
    setActivePreset(preset)
    setDimension(preset.dimension)
    setConfig({ ...preset.defaultConfig })
    setCodeDraft(preset.starterCode)
    setActiveCode(preset.starterCode)
    setExportFormat(preset.recommendedExport)
    setParamSchema([])
    setParamValues({})
    setRevisionNotes([])
    setPinMode(false)
    setSceneError(null)
    setAiError(null)
    setCheckReport(null)
    setCurrentTime(0)
    setCurrentFrame(0)
    setIsPlaying(true)
    setInspectorTab("ai")
  }, [])

  const dims = useMemo(
    () => resolveCanvasDimensions(config.aspect, config.resolution),
    [config.aspect, config.resolution]
  )

  useEffect(() => {
    if (!activePreset || !sandboxReady || !activeCode.trim() || awaitingClipboardApply) return
    const reqId = `load_${++reqSeqRef.current}`
    setSceneError(null)
    postToSandbox({
      type: "MOTION_LOAD_SCENE",
      requestId: reqId,
      dimension,
      code: activeCode,
      width: dims.width,
      height: dims.height,
      fps: config.fps,
      durationSec: config.durationSec,
      seamlessLoop: config.seamlessLoop,
      transparentBg: config.transparentBg,
      params: paramValues,
      referenceImageDataUrl: refImageDataUrl,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activePreset,
    sandboxReady,
    activeCode,
    awaitingClipboardApply,
    dimension,
    dims.width,
    dims.height,
    refImageDataUrl,
    postToSandbox,
  ])

  useEffect(() => {
    if (!activePreset || !sandboxReady) return
    postToSandbox({
      type: "MOTION_UPDATE_PARAMS",
      params: paramValues,
      transparentBg: config.transparentBg,
      durationSec: config.durationSec,
      fps: config.fps,
      seamlessLoop: config.seamlessLoop,
    })
  }, [
    activePreset,
    sandboxReady,
    paramValues,
    config.transparentBg,
    config.durationSec,
    config.fps,
    config.seamlessLoop,
    postToSandbox,
  ])

  useEffect(() => {
    const onMessage = (event: MessageEvent<SandboxToParentMessage>) => {
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) {
        return
      }
      const msg = event.data
      if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return

      switch (msg.type) {
        case "MOTION_SANDBOX_READY":
          setSandboxReady(true)
          break

        case "MOTION_SCENE_LOADED":
          if (!msg.ok) {
            setSceneError(msg.error || "Failed to compile motion scene.")
            setIsPlaying(false)
          } else {
            setSceneError(null)
            setParamSchema(msg.discoveredParams)
            setParamValues((prev) => {
              const next: MotionParamValues = {}
              for (const p of msg.discoveredParams) {
                next[p.key] = prev[p.key] !== undefined ? prev[p.key] : p.default
              }
              return next
            })
            setIsPlaying(true)
          }
          break

        case "MOTION_TIME_TICK":
          setCurrentTime(msg.timeSec)
          setCurrentFrame(msg.frameIndex)
          break

        case "MOTION_RUNTIME_ERROR":
          setSceneError(msg.error)
          setIsPlaying(false)
          break

        case "MOTION_CHECK_RESULT":
          setChecking(false)
          setCheckReport(msg.report)
          break

        case "MOTION_FRAME_CAPTURED": {
          const pending = pendingCaptureMapRef.current.get(msg.requestId)
          if (pending) {
            pendingCaptureMapRef.current.delete(msg.requestId)
            if (msg.ok && msg.dataUrl) {
              pending.resolve(msg.dataUrl)
            } else {
              pending.reject(new Error(msg.error || "Frame capture failed."))
            }
            break
          }
          if (msg.ok && msg.dataUrl) {
            const a = document.createElement("a")
            a.href = msg.dataUrl
            a.download = `${activePreset?.id || "motion"}-frame-${msg.frameIndex}.png`
            a.click()
            showToast(`Saved PNG snapshot (${dims.width}×${dims.height})`)
          } else {
            showToast(msg.error || "Unable to capture frame.")
          }
          break
        }
      }
    }

    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [activePreset?.id, dims.height, dims.width, showToast])

  const filteredPresets = useMemo(() => {
    if (galleryFilter === "all" || galleryFilter === "recipes") return MOTION_CHARACTER_PRESETS
    return MOTION_CHARACTER_PRESETS.filter((p) => p.dimension === galleryFilter)
  }, [galleryFilter])

  const totalFrames = Math.max(1, Math.round(config.durationSec * config.fps))

  const togglePlay = () => {
    const next = !isPlaying
    setIsPlaying(next)
    postToSandbox({ type: "MOTION_PLAY_STATE", playing: next })
  }

  const seekTo = (nextSec: number, keepPlaying = false) => {
    const clamped = Math.max(0, Math.min(config.durationSec, nextSec))
    setIsPlaying(keepPlaying)
    setCurrentTime(clamped)
    setCurrentFrame(Math.floor(clamped * config.fps))
    postToSandbox({ type: "MOTION_SEEK", timeSec: clamped, playing: keepPlaying })
  }

  const stepFrames = (deltaFrames: number) => {
    const frameDur = 1 / config.fps
    seekTo(currentTime + deltaFrames * frameDur, false)
  }

  const triggerMotionCheck = () => {
    setChecking(true)
    postToSandbox({
      type: "MOTION_RUN_CHECK",
      requestId: `chk_${++reqSeqRef.current}`,
      samples: 16,
    })
  }

  const triggerSnapshotPng = () => {
    postToSandbox({
      type: "MOTION_CAPTURE_FRAME",
      requestId: `snap_${++reqSeqRef.current}`,
      frameIndex: currentFrame,
      timeSec: currentTime,
      supersample,
      mimeType: "image/png",
    })
  }

  // ---------------------------------------------------------------------------
  // AI Generation (Direct API Key Mode + Free Web Account Bridge Mode)
  // ---------------------------------------------------------------------------

  const activeProviderMeta = useMemo(
    () =>
      aiProviders.find(
        (p) => p.name.toLowerCase() === selectedProvider.toLowerCase() || p.id === selectedProvider.toLowerCase()
      ) ?? null,
    [aiProviders, selectedProvider]
  )

  const handleSaveInlineApiKey = async () => {
    if (!inlineApiKey.trim()) return
    setSavingApiKey(true)
    try {
      await invoke("metadata_save_provider_keys", {
        provider: selectedProvider,
        keysText: inlineApiKey.trim(),
      })
      setInlineApiKey("")
      await refreshAiProviders()
      showToast(`API Key ${selectedProvider} tersimpan aman di Windows Keyring!`)
    } catch (err) {
      setAiError(typeof err === "string" ? err : "Gagal menyimpan API Key.")
    } finally {
      setSavingApiKey(false)
    }
  }

  const compileCurrentSkillPrompt = (overrideBrief?: string) => {
    const effectiveRecipe =
      atlasRecipeOverride ??
      (selectedCatalogEntry
        ? catalogEntryToRecipe(selectedCatalogEntry)
        : activePreset?.recipe3d ?? null)
    return buildMotionSkillPrompt({
      userPrompt:
        overrideBrief ??
        (aiPrompt.trim() || activePreset?.promptHint || "Create a smooth microstock animation loop"),
      dimension,
      config,
      recipe3d: effectiveRecipe,
      hasReferenceImage: Boolean(refImageDataUrl),
      existingCode: activeCode,
      revisionNotes,
      runtimeError: sceneError,
      checkReport,
    })
  }

  const handleGenerateViaApiKey = async (overrideBrief?: string) => {
    if (aiBusy) return
    setAiBusy(true)
    setAiError(null)
    try {
      const compiledSkillPrompt = compileCurrentSkillPrompt(overrideBrief)
      const res = await invoke<MotionAiGenerateResp>("motion_ai_generate_scene", {
        req: {
          provider: selectedProvider,
          model: selectedModel,
          inline_api_key: inlineApiKey.trim() || null,
          compiled_skill_prompt: compiledSkillPrompt,
          reference_image_data_url: refImageDataUrl,
        },
      })
      setCodeDraft(res.code)
      setActiveCode(res.code)
      setRevisionNotes([])
      setPinMode(false)
      setCheckReport(null)
      showToast(`✨ Generated via ${res.provider_used} (${res.model_used})!`)
      setInspectorTab("controls")
    } catch (err) {
      setAiError(typeof err === "string" ? err : "AI generation failed.")
    } finally {
      setAiBusy(false)
    }
  }

  const handleLaunchWebAccountBridge = async (overrideBrief?: string) => {
    setAiError(null)
    const compiled = compileCurrentSkillPrompt(overrideBrief)
    try {
      await navigator.clipboard.writeText(compiled)
    } catch {
      setAiError("Gagal menyalin Skill Prompt ke clipboard.")
      return
    }

    if (!selectedWebAccountId || !onOpenWebAiAccount) {
      showToast("Skill Prompt tersalin ke clipboard! Tempel (Ctrl+V) di ChatGPT/Claude/Gemini Anda.")
      return
    }

    patchMotionSession({ pendingClipboardAutoApply: true })
    showToast("Prompt Skill tersalin! Tekan Ctrl+V di AI lalu klik 'Copy code' & kembali ke Motion Studio.")
    onOpenWebAiAccount(selectedWebAccountId)
  }

  const handleStagePinClick = (ev: React.MouseEvent<HTMLDivElement>) => {
    if (!pinMode) return
    const rect = ev.currentTarget.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const xNorm = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width))
    const yNorm = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height))
    setIsPlaying(false)
    postToSandbox({ type: "MOTION_PLAY_STATE", playing: false })
    const newNote: MotionAnnotationNote = {
      id: `pin_${Date.now()}`,
      timeSec: currentTime,
      xNorm,
      yNorm,
      note: "",
    }
    setRevisionNotes((prev) => [...prev, newNote])
    setInspectorTab("ai")
  }

  // ---------------------------------------------------------------------------
  // FFmpeg & Video Export Handlers
  // ---------------------------------------------------------------------------

  const refreshFfmpegStatus = useCallback(async () => {
    try {
      const info = await invoke<ExternalToolInfo>("motion_get_ffmpeg_status")
      setFfmpegInfo(info)
    } catch {}
  }, [])

  useEffect(() => {
    void refreshFfmpegStatus()
    let unlisten: (() => void) | undefined
    void listen<DepProgressPayload>("stockstudio-metadata-dep-progress", (ev) => {
      if (ev.payload?.tool_id === "ffmpeg") {
        setFfmpegInstallProgress({
          percent: ev.payload.percent,
          detail: ev.payload.detail,
        })
      }
    })
      .then((fn) => {
        unlisten = fn
      })
      .catch(() => {})
    return () => {
      if (unlisten) unlisten()
    }
  }, [refreshFfmpegStatus])

  const handleInstallFfmpeg = async () => {
    setFfmpegInstalling(true)
    setExportError(null)
    setFfmpegInstallProgress({ percent: 2, detail: "Connecting to verified FFmpeg release…" })
    try {
      const info = await invoke<ExternalToolInfo>("motion_install_ffmpeg")
      setFfmpegInfo(info)
      showToast(`FFmpeg v${info.version || info.target_version} ready!`)
    } catch (err) {
      setExportError(typeof err === "string" ? err : "Failed installing FFmpeg.")
    } finally {
      setFfmpegInstalling(false)
      setFfmpegInstallProgress(null)
    }
  }

  const requestSandboxFrame = (frameIdx: number, timeSec: number, useSsaa: boolean) => {
    return new Promise<string>((resolve, reject) => {
      const reqId = `vframe_${++reqSeqRef.current}_${frameIdx}`
      const timer = window.setTimeout(() => {
        pendingCaptureMapRef.current.delete(reqId)
        reject(new Error(`Timed out rendering frame ${frameIdx}.`))
      }, 15000)

      pendingCaptureMapRef.current.set(reqId, {
        resolve: (dataUrl) => {
          window.clearTimeout(timer)
          resolve(dataUrl)
        },
        reject: (err) => {
          window.clearTimeout(timer)
          reject(err)
        },
      })

      postToSandbox({
        type: "MOTION_CAPTURE_FRAME",
        requestId: reqId,
        frameIndex: frameIdx,
        timeSec,
        supersample: useSsaa,
        mimeType: "image/png",
      })
    })
  }

  const handleRenderVideo = async () => {
    if (exportBusy || !activePreset) return
    setExportError(null)
    setLastExportResult(null)

    const defaultStem = `${activePreset.id}-${dims.width}x${dims.height}-${config.fps}fps`
    let pickedPath: string | null = null
    try {
      pickedPath = await invoke<string | null>("motion_pick_save_path", {
        defaultName: defaultStem,
        format: exportFormat,
      })
    } catch (err) {
      setExportError(typeof err === "string" ? err : "Unable to open Save dialog.")
      return
    }
    if (!pickedPath) return

    const wasPlayingBefore = isPlaying
    setIsPlaying(false)
    postToSandbox({ type: "MOTION_PLAY_STATE", playing: false })

    cancelExportRef.current = false
    setExportBusy(true)
    setExportProgress({ frame: 0, total: totalFrames, stage: "Starting FFmpeg encoder…" })

    let sessionId: string | null = null
    try {
      const effectiveAlpha = config.transparentBg || exportFormat === "mov_alpha"
      const session = await invoke<MotionExportSessionInfo>("motion_export_start", {
        req: {
          format: exportFormat,
          output_path: pickedPath,
          width: dims.width,
          height: dims.height,
          fps: config.fps,
          total_frames: totalFrames,
          transparent_bg: effectiveAlpha,
        },
      })
      sessionId = session.session_id

      const useSsaa = supersample && Math.max(dims.width, dims.height) <= 2160
      for (let f = 0; f < totalFrames; f++) {
        if (cancelExportRef.current) {
          await invoke("motion_export_cancel", { sessionId })
          sessionId = null
          showToast("Video export canceled.")
          return
        }

        const tSec = f / config.fps
        setCurrentTime(tSec)
        setCurrentFrame(f)
        setExportProgress({
          frame: f + 1,
          total: totalFrames,
          stage: `Rendering frame ${f + 1} / ${totalFrames}`,
        })

        const pngDataUrl = await requestSandboxFrame(f, tSec, useSsaa)
        await invoke("motion_export_push_frame", {
          sessionId,
          frameIndex: f,
          pngBase64: pngDataUrl,
        })
      }

      setExportProgress({
        frame: totalFrames,
        total: totalFrames,
        stage:
          exportFormat === "gif"
            ? "Building 256-color dithered GIF palette…"
            : "Finalizing video container…",
      })

      const res = await invoke<MotionExportResult>("motion_export_finalize", {
        sessionId,
      })
      sessionId = null
      setLastExportResult(res)
      showToast(`Export complete (${(res.bytes / (1024 * 1024)).toFixed(2)} MB)!`)
    } catch (err) {
      if (sessionId) {
        try {
          await invoke("motion_export_cancel", { sessionId })
        } catch {}
      }
      const msg =
        typeof err === "string" ? err : err instanceof Error ? err.message : "Export failed."
      setExportError(msg)
      void refreshFfmpegStatus()
    } finally {
      setExportBusy(false)
      setExportProgress(null)
      if (wasPlayingBefore && !cancelExportRef.current) {
        setIsPlaying(true)
        postToSandbox({ type: "MOTION_PLAY_STATE", playing: true })
      }
    }
  }

  // ---------------------------------------------------------------------------
  // VIEW 0: MOTION STUDIO MODULAR HUB CARDS (3D STYLE & 2D STYLE)
  // ---------------------------------------------------------------------------
  const findCatalogEntryMatch = (rawIdOrName: string, styleHint?: string): Cpp3dCatalogEntry | null => {
    const clean = rawIdOrName.trim().replace(/^#/, "").toLowerCase()
    const asNum = /^\d+$/.test(clean) ? Number(clean) : NaN
    const hintLower = (styleHint || "").trim().toLowerCase()
    return (
      catalogEntries.find((e) => e.id.toLowerCase() === clean) ??
      (!Number.isNaN(asNum) ? catalogEntries.find((e) => e.number === asNum) : undefined) ??
      (hintLower
        ? catalogEntries.find(
            (e) =>
              (e.style && e.style.toLowerCase() === hintLower) ||
              e.name.toLowerCase() === hintLower
          )
        : undefined) ??
      catalogEntries.find(
        (e) =>
          `${e.id} - ${e.name}`.toLowerCase() === clean ||
          (e.number !== undefined &&
            `#${String(e.number).padStart(3, "0")} (${e.id}) - ${e.name}`.toLowerCase() === clean) ||
          (e.style && e.style.toLowerCase() === clean) ||
          e.name.toLowerCase() === clean
      ) ??
      catalogEntries.find(
        (e) =>
          e.id.toLowerCase().startsWith(clean) ||
          e.name.toLowerCase().includes(clean) ||
          (e.style && e.style.toLowerCase().includes(clean)) ||
          e.terms.some((t) => t.toLowerCase().includes(clean))
      ) ??
      null
    )
  }

  const handlePickFromAtlasInput = () => {
    const raw = atlasPickInput.trim().replace(/^#/, "")
    if (!raw) {
      showToast("Ketik ID, nomor, atau nama style dari Atlas (contoh: 18b, 059, DIC Microscopy).")
      return
    }
    const exactId = findCatalogEntryMatch(raw)
    if (!exactId) {
      showToast(`Style "${raw}" tidak ditemukan di katalog 630 cpp-3d-styles.`)
      return
    }
    openCatalogRecipe(exactId)
    showToast(`Resep #${exactId.id} (${exactId.name}) siap digunakan di 3D Studio!`)
  }

  // ---------------------------------------------------------------------------
  // Atlas bridge: "Copy recipe" (C++ brief) -> Three.js skill prompt -> Web AI -> apply
  // ---------------------------------------------------------------------------
  const handleAtlasSendToWebAi = async () => {
    let raw = ""
    try {
      raw = await navigator.clipboard.readText()
    } catch {
      raw = ""
    }
    const parsed = parseAtlasCopiedRecipe(raw)
    let entry: Cpp3dCatalogEntry | null = parsed
      ? findCatalogEntryMatch(parsed.id, parsed.style)
      : null
    if (!entry && !parsed) entry = selectedCatalogEntry
    if (!entry && !parsed) {
      showToast(
        "Di Atlas: klik sebuah style → tombol 'Copy recipe', lalu klik tombol ini. (Atau pilih ID di kolom atas.)"
      )
      return
    }
    if (!entry && parsed) {
      entry = {
        id: parsed.id,
        name: parsed.style,
        style: parsed.style,
        look: "Atlas",
        subjects: [],
        terms: [parsed.style],
        cues: [],
      }
    }
    if (!entry) return

    const baseRecipe = catalogEntryToRecipe(entry)
    const recipe: Cpp3dStyleRecipe = parsed
      ? {
          ...baseRecipe,
          style: baseRecipe.style || parsed.style,
          signature: parsed.signature || baseRecipe.signature,
          form: parsed.form || baseRecipe.form,
          surface: parsed.surface || baseRecipe.surface,
          optics: parsed.optics || baseRecipe.optics,
          timing: parsed.timing || baseRecipe.timing,
          referenceAction: parsed.referenceScene || baseRecipe.referenceAction,
        }
      : baseRecipe

    const virtualPreset = buildCatalogVirtualPreset(entry, recipe)
    const skillPrompt = buildMotionSkillPrompt({
      userPrompt:
        aiPrompt.trim() ||
        (parsed?.referenceScene
          ? `Create a seamless looping animation in the "${recipe.style}" visual style`
          : `Create a seamless looping animation in the "${recipe.style}" visual style`),
      dimension: "3d",
      config: virtualPreset.defaultConfig,
      recipe3d: recipe,
      hasReferenceImage: Boolean(refImageDataUrl),
      existingCode: null,
    })

    try {
      await navigator.clipboard.writeText(skillPrompt)
    } catch {
      showToast("Gagal menyalin Skill Prompt ke clipboard.")
      return
    }

    openCatalogRecipe(entry, recipe)
    const webId = selectedWebAccountId || webAiAccounts[0]?.id || ""
    patchMotionSession({
      activeHubCard: "3d-style",
      activePreset: virtualPreset,
      dimension: "3d",
      config: { ...virtualPreset.defaultConfig },
      codeDraft: virtualPreset.starterCode,
      activeCode: virtualPreset.starterCode,
      paramValues: {},
      selectedCatalogEntry: entry,
      atlasRecipeOverride: recipe,
      pendingClipboardAutoApply: Boolean(webId && onOpenWebAiAccount),
    })

    if (!webId || !onOpenWebAiAccount) {
      showToast(
        `Resep #${entry.id} diterjemahkan ke prompt Three.js & tersalin. Tempel di ChatGPT/Claude/Gemini, lalu klik 'Terapkan Kode AI'.`
      )
      return
    }
    showToast("Prompt Three.js tersalin! Tekan Ctrl+V di AI, 'Copy code', lalu klik 'Terapkan Kode'.")
    onOpenWebAiAccount(webId)
  }

  const handleAtlasApplyClipboardCode = async () => {
    let raw = ""
    try {
      raw = await navigator.clipboard.readText()
    } catch {
      showToast("Gagal membaca clipboard — izinkan akses clipboard lalu coba lagi.")
      return
    }
    const code = extractMotionCodeFromAiResponse(raw)
    if (!code) {
      showToast(
        looksLikeNonJsAnswer(raw)
          ? "AI menjawab dengan C++/Python. Gunakan tombol 'Kirim Resep ke Web AI' agar AI menulis JavaScript Three.js."
          : "Belum ada kode `renderAt(t, api)` di clipboard. Klik 'Copy code' pada jawaban AI dulu."
      )
      return
    }
    if (selectedCatalogEntry) {
      openCatalogRecipe(selectedCatalogEntry, atlasRecipeOverride)
    } else {
      const fallback = MOTION_CHARACTER_PRESETS.find((p) => p.dimension === "3d")
      if (!fallback) return
      openCharacter(fallback)
    }
    setCodeDraft(code)
    setActiveCode(code)
    setInspectorTab("controls")
    showToast("⚡ Kode AI diterapkan ke Motion Studio!")
  }

  if (!activePreset && !activeHubCard) {
    return (
      <div className="grid">
        {MOTION_STUDIO_HUB_CARDS.map((card) => (
          <article className="card uniform-feature-card" key={card.id}>
            <div className="card-top is-end">
              <span className="badge badge-accent">{card.badge}</span>
            </div>
            <div className="avatar large feature-emblem">
              {card.iconKind === "cube-3d" ? (
                <svg
                  className="sidebar-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                  <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
                  <line x1="12" y1="22.08" x2="12" y2="12" />
                </svg>
              ) : (
                <svg
                  className="sidebar-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polygon points="12 2 2 7 12 12 22 7 12 2" />
                  <polyline points="2 17 12 22 22 17" />
                  <polyline points="2 12 12 17 22 12" />
                </svg>
              )}
            </div>
            <h2>{card.name}</h2>
            <p className="feature-card-desc">{card.description}</p>
            <button
              type="button"
              className="primary wide"
              onClick={() => {
                setActiveHubCard(card.id)
                if (card.id === "2d-style") {
                  setGalleryFilter("2d")
                } else {
                  setThreeDSubView("atlas")
                }
              }}
            >
              {card.cta}
            </button>
          </article>
        ))}
      </div>
    )
  }

  // ---------------------------------------------------------------------------
  // VIEW 1A: 3D STYLE CARD -> INTERACTIVE 630 ATLAS (GLOBE / BUBBLES / DRIFT)
  // ---------------------------------------------------------------------------
  if (!activePreset && activeHubCard === "3d-style") {
    const presets3d = MOTION_CHARACTER_PRESETS.filter((p) => p.dimension === "3d")

    return (
      <div className="ms-wrap">
        {toastMsg && <div className="mi-copy-toast">{toastMsg}</div>}

        <div className="ms-gallery-bar">
          <div className="ms-filter-pills">
            <button
              type="button"
              className="ms-check-btn"
              onClick={() => setActiveHubCard(null)}
            >
              ‹ Motion Studio
            </button>
            <button
              type="button"
              className={`ms-pill ${threeDSubView === "atlas" ? "is-active" : ""}`}
              onClick={() => setThreeDSubView("atlas")}
            >
              🌐 Interactive 3D Atlas (630 Styles)
            </button>
            <button
              type="button"
              className={`ms-pill ${threeDSubView === "templates" ? "is-active" : ""}`}
              onClick={() => setThreeDSubView("templates")}
            >
              🧊 3D Starter Templates ({presets3d.length})
            </button>
          </div>

          <div className="ms-atlas-picker-row">
            <input
              type="text"
              list="cpp3d-atlas-datalist"
              className="ms-atlas-id-input"
              value={atlasPickInput}
              onChange={(e) => setAtlasPickInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handlePickFromAtlasInput()
              }}
              placeholder="Pilih/ketik style dari Atlas (contoh: 01a, 07a, claymation)…"
            />
            <datalist id="cpp3d-atlas-datalist">
              {catalogEntries.map((item) => (
                <option key={item.id} value={`${item.id} - ${item.name}`}>
                  {item.number ? `#${String(item.number).padStart(3, "0")} · ` : ""}
                  {item.style ? `${item.style} · ` : ""}
                  {item.look}
                </option>
              ))}
            </datalist>
            <button
              type="button"
              className="ms-btn-orange"
              onClick={handlePickFromAtlasInput}
            >
              ✨ Gunakan Style Ini →
            </button>
            <button
              type="button"
              className="ms-btn-orange"
              onClick={() => void handleAtlasSendToWebAi()}
              title="Setelah klik 'Copy recipe' di Atlas: terjemahkan resep C++ menjadi prompt Three.js dan kirim ke akun AI web"
            >
              🚀 Kirim Resep ke Web AI
            </button>
            <button
              type="button"
              className="ms-btn-ghost"
              onClick={() => void handleAtlasApplyClipboardCode()}
              title="Tempel kode renderAt() hasil Web AI langsung ke Motion Studio"
            >
              ⚡ Terapkan Kode AI
            </button>
          </div>
        </div>

        {threeDSubView === "atlas" ? (
          <div className="ms-atlas-stage">
            <iframe
              className="ms-atlas-iframe"
              src={CPP_3D_STYLES_ATLAS_URL}
              title="C++ 3D Styles Interactive Atlas (630 Styles)"
              allow="fullscreen; clipboard-write"
            />
          </div>
        ) : (
          <div className="ms-card-grid">
            {presets3d.map((preset) => (
              <article
                className="ms-char-card"
                key={preset.id}
                onMouseEnter={() => setHoveredCardId(preset.id)}
                onMouseLeave={() =>
                  setHoveredCardId((curr) => (curr === preset.id ? null : curr))
                }
              >
                <StylePreviewThumbnail
                  preset={preset}
                  isHovered={hoveredCardId === preset.id}
                />
                <div className="ms-char-top">
                  <span className="ms-dim-badge is-3d">{preset.badge}</span>
                  <span className="ms-export-tag">
                    {exportFormatLabel(preset.recommendedExport)}
                  </span>
                </div>
                <h3>{preset.name}</h3>
                <p>{preset.description}</p>
                {preset.recipe3d && (
                  <div className="ms-palette-strip">
                    {preset.recipe3d.palette.map((hex) => (
                      <span
                        key={hex}
                        className="ms-palette-dot"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                    <span className="ms-palette-label">
                      {preset.recipe3d.collection} · {preset.recipe3d.mood}
                    </span>
                  </div>
                )}
                <button
                  type="button"
                  className="ms-open-btn"
                  onClick={() => openCharacter(preset)}
                >
                  Open 3D Template <span>→</span>
                </button>
              </article>
            ))}
          </div>
        )}
      </div>
    )
  }

  // ---------------------------------------------------------------------------
  // VIEW 1B: 2D STYLE CARD -> 2D / FLAT MOTION TEMPLATES GALLERY
  // ---------------------------------------------------------------------------
  if (!activePreset) {
    const presets2d = MOTION_CHARACTER_PRESETS.filter((p) => p.dimension === "2d")

    return (
      <div className="ms-wrap">
        <div className="ms-gallery-bar">
          <div className="ms-filter-pills">
            <button
              type="button"
              className="ms-check-btn"
              onClick={() => setActiveHubCard(null)}
            >
              ‹ Motion Studio
            </button>
            <span className="ms-pill is-active">
              2D / Flat Motion ({presets2d.length})
            </span>
          </div>
          <span className="ms-gallery-hint">
            Hover kartu untuk melihat Live Motion Preview · Klik untuk berkreasi dengan AI
          </span>
        </div>

        <div className="ms-card-grid">
          {presets2d.map((preset) => (
            <article
              className="ms-char-card"
              key={preset.id}
              onMouseEnter={() => setHoveredCardId(preset.id)}
              onMouseLeave={() =>
                setHoveredCardId((curr) => (curr === preset.id ? null : curr))
              }
            >
              <StylePreviewThumbnail
                preset={preset}
                isHovered={hoveredCardId === preset.id}
              />

              <div className="ms-char-top">
                <span className="ms-dim-badge">{preset.badge}</span>
                <span className="ms-export-tag">
                  {exportFormatLabel(preset.recommendedExport)}
                </span>
              </div>

              <h3>{preset.name}</h3>
              <p>{preset.description}</p>

              <button
                type="button"
                className="ms-open-btn"
                onClick={() => openCharacter(preset)}
              >
                Create with 2D Style <span>→</span>
              </button>
            </article>
          ))}
        </div>
      </div>
    )
  }

  // ---------------------------------------------------------------------------
  // VIEW 2: LIVE MOTION STUDIO WORKSPACE + AI CO-PILOT
  // ---------------------------------------------------------------------------
  // Recipe actually driving the AI prompt (Atlas pick > catalog pick > preset default)
  const shownRecipe: Cpp3dStyleRecipe | null =
    atlasRecipeOverride ??
    (selectedCatalogEntry
      ? catalogEntryToRecipe(selectedCatalogEntry)
      : activePreset.recipe3d ?? null)
  const activeProjectLabel = selectedCatalogEntry
    ? `#${selectedCatalogEntry.id} · ${selectedCatalogEntry.name}`
    : activePreset.name
  return (
    <div className="ms-wrap">
      {toastMsg && <div className="mi-copy-toast">{toastMsg}</div>}

      {/* Hidden shared file input for Reference Image */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="ms-hidden-input"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (!f) return
          const reader = new FileReader()
          reader.onload = () => {
            if (typeof reader.result === "string") {
              setRefImageDataUrl(reader.result)
              setRefImageName(f.name)
            }
          }
          reader.readAsDataURL(f)
        }}
      />

      {/* Top Studio Configuration Bar */}
      <div className="ms-studio-toolbar">
        <div className="ms-toolbar-group">
          <button
            type="button"
            className="ms-check-btn"
            onClick={() => {
              setIsPlaying(false)
              setActiveHubCard(dimension === "3d" ? "3d-style" : "2d-style")
              setActivePreset(null)
            }}
          >
            ‹ {dimension === "3d" ? "3D Style" : "2D Style"}
          </button>

          <select
            className="ms-select"
            aria-label="Active motion character"
            value={selectedCatalogEntry ? `catalog:${selectedCatalogEntry.id}` : activePreset.id}
            onChange={(e) => {
              const found = MOTION_CHARACTER_PRESETS.find((p) => p.id === e.target.value)
              if (found) openCharacter(found)
            }}
          >
            {selectedCatalogEntry && (
              <option value={`catalog:${selectedCatalogEntry.id}`}>
                [3D] Atlas #{selectedCatalogEntry.id} · {selectedCatalogEntry.name}
              </option>
            )}
            {MOTION_CHARACTER_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                [{p.dimension.toUpperCase()}] {p.name}
              </option>
            ))}
          </select>

          <select
            className="ms-select"
            aria-label="Scene engine dimension"
            value={dimension}
            onChange={(e) => setDimension(e.target.value as MotionDimension)}
          >
            <option value="2d">2D Canvas</option>
            <option value="3d">3D WebGL2</option>
          </select>
        </div>

        <div className="ms-toolbar-group">
          <select
            className="ms-select"
            aria-label="Aspect ratio"
            value={config.aspect}
            onChange={(e) =>
              setConfig((c) => ({ ...c, aspect: e.target.value as MotionAspectId }))
            }
          >
            <option value="16:9">16:9</option>
            <option value="9:16">9:16</option>
            <option value="1:1">1:1</option>
          </select>

          <select
            className="ms-select"
            aria-label="Render resolution"
            value={config.resolution}
            onChange={(e) =>
              setConfig((c) => ({ ...c, resolution: e.target.value as MotionResolutionId }))
            }
          >
            <option value="720p">720p</option>
            <option value="1080p">1080p</option>
            <option value="4k">4K UHD</option>
          </select>

          <select
            className="ms-select"
            aria-label="Frame rate"
            value={config.fps}
            onChange={(e) =>
              setConfig((c) => ({ ...c, fps: Number(e.target.value) as 24 | 30 | 60 }))
            }
          >
            <option value={24}>24 FPS</option>
            <option value={30}>30 FPS</option>
            <option value={60}>60 FPS</option>
          </select>

          <select
            className="ms-select"
            aria-label="Clip duration"
            value={config.durationSec}
            onChange={(e) =>
              setConfig((c) => ({ ...c, durationSec: Number(e.target.value) }))
            }
          >
            <option value={3}>3s</option>
            <option value={4}>4s</option>
            <option value={5}>5s</option>
            <option value={6}>6s</option>
            <option value={8}>8s</option>
            <option value={10}>10s</option>
            <option value={12}>12s</option>
          </select>

          <button
            type="button"
            className={`ms-toggle-chip ${config.seamlessLoop ? "is-on" : ""}`}
            onClick={() => setConfig((c) => ({ ...c, seamlessLoop: !c.seamlessLoop }))}
          >
            ∞ Loop
          </button>

          <button
            type="button"
            className={`ms-toggle-chip ${config.transparentBg ? "is-on" : ""}`}
            onClick={() => setConfig((c) => ({ ...c, transparentBg: !c.transparentBg }))}
          >
            Alpha BG
          </button>

          <button
            type="button"
            className={`ms-toggle-chip ${pinMode ? "is-on" : ""}`}
            onClick={() => setPinMode((p) => !p)}
            title="Klik di atas frame video untuk menandai titik revisi AI (gaya motlab)"
          >
            📌 Pin Note ({revisionNotes.length})
          </button>

          <button
            type="button"
            className="ms-check-btn"
            onClick={triggerMotionCheck}
            disabled={checking}
          >
            {checking ? "Checking…" : "✓ Check"}
          </button>
        </div>
      </div>

      {/* Full-Frame Split Stage + Right Inspector */}
      <div className="ms-workspace-split">
        <div className="ms-stage-card">
          <div className={`ms-viewport-shell ${config.transparentBg ? "is-checker" : ""}`}>
            <iframe
              ref={iframeRef}
              className="ms-sandbox-iframe"
              sandbox="allow-scripts allow-same-origin"
              src="/motion-sandbox.html"
              title="Isolated Motion Studio Canvas Sandbox"
              onLoad={() => postToSandbox({ type: "MOTION_PING" })}
            />

            {(pinMode || revisionNotes.length > 0) && (
              <div
                className="ms-pin-layer"
                onClick={handleStagePinClick}
                title={pinMode ? "Klik pada posisi yang ingin direvisi AI" : undefined}
              >
                {revisionNotes.map((n, idx) => (
                  <button
                    key={n.id}
                    type="button"
                    className="ms-pin-marker"
                    style={{
                      left: `${n.xNorm * 100}%`,
                      top: `${n.yNorm * 100}%`,
                    }}
                    title={`#${idx + 1} @ ${n.timeSec.toFixed(2)}s: ${n.note || "(isi catatan di panel kanan)"}`}
                    onClick={(ev) => {
                      ev.stopPropagation()
                      seekTo(n.timeSec, false)
                      setInspectorTab("ai")
                    }}
                  >
                    {idx + 1}
                  </button>
                ))}
              </div>
            )}

            <div className="ms-hud-badge">
              {dimension.toUpperCase()} · {dims.width}×{dims.height} · {config.fps}fps
              {config.transparentBg ? " · ALPHA" : ""}
              {pinMode ? " · 📌 CLICK FRAME TO PIN NOTE" : ""}
            </div>

            {sceneError && (
              <div className="ms-error-overlay" role="alert">
                <div>
                  <strong>Scene Runtime Error:</strong> {sceneError}
                </div>
                <div className="ms-btn-row">
                  <button
                    type="button"
                    className="ms-btn-orange"
                    onClick={() => {
                      setInspectorTab("ai")
                      if (aiMode === "api_key") {
                        void handleGenerateViaApiKey("Fix the runtime error in the current scene.")
                      } else {
                        void handleLaunchWebAccountBridge(
                          "Fix the runtime error in the current scene."
                        )
                      }
                    }}
                  >
                    🔧 Auto-Fix Error with AI
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Frame-by-Frame Scrubber & Transport */}
          <div className="ms-timeline-bar">
            <input
              type="range"
              className="ms-scrubber"
              aria-label="Timeline scrubber"
              min={0}
              max={config.durationSec}
              step={1 / config.fps}
              value={Math.min(currentTime, config.durationSec)}
              onChange={(e) => seekTo(Number(e.target.value), false)}
            />
            <div className="ms-transport-row">
              <div className="ms-transport-btns">
                <button
                  type="button"
                  className="ms-tbtn"
                  title="Jump to start (0.00s)"
                  onClick={() => seekTo(0, false)}
                >
                  ⏮
                </button>
                <button
                  type="button"
                  className="ms-tbtn"
                  title="Previous frame"
                  onClick={() => stepFrames(-1)}
                >
                  -1f
                </button>
                <button
                  type="button"
                  className="ms-tbtn is-play"
                  onClick={togglePlay}
                >
                  {isPlaying ? "⏸ Pause" : "▶ Play"}
                </button>
                <button
                  type="button"
                  className="ms-tbtn"
                  title="Next frame"
                  onClick={() => stepFrames(1)}
                >
                  +1f
                </button>
              </div>
              <div className="ms-time-readout">
                {currentTime.toFixed(2)}s / {config.durationSec.toFixed(2)}s · Frame{" "}
                {currentFrame} / {totalFrames}
              </div>
            </div>
          </div>

          {checkReport && (
            <div className="ms-check-report">
              <div className="ms-check-head">
                <span>
                  Motion Check ({checkReport.sampledFrames} frames ·{" "}
                  {Math.round(checkReport.movingRatio * 100)}% active motion)
                </span>
                <button
                  type="button"
                  className="mi-icon-action"
                  onClick={() => setCheckReport(null)}
                  aria-label="Close motion check report"
                >
                  ✕
                </button>
              </div>
              {checkReport.findings.map((f, idx) => (
                <div key={idx} className={`ms-finding is-${f.level}`}>
                  <span>{f.level === "pass" ? "✓" : f.level === "warn" ? "⚠" : "✕"}</span>
                  <span>{f.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right Inspector Dock (4 Tabs: AI Create, Controls, Code, Export) */}
        <section className="ms-inspector-card" aria-label="Motion scene inspector">
          <div className="ms-inspector-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === "ai"}
              className={`ms-itab ${inspectorTab === "ai" ? "is-active" : ""}`}
              onClick={() => setInspectorTab("ai")}
            >
              ✨ AI Create
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === "controls"}
              className={`ms-itab ${inspectorTab === "controls" ? "is-active" : ""}`}
              onClick={() => setInspectorTab("controls")}
            >
              Controls ({paramSchema.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === "code"}
              className={`ms-itab ${inspectorTab === "code" ? "is-active" : ""}`}
              onClick={() => setInspectorTab("code")}
            >
              Code
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inspectorTab === "export"}
              className={`ms-itab ${inspectorTab === "export" ? "is-active" : ""}`}
              onClick={() => setInspectorTab("export")}
            >
              Export
            </button>
          </div>

          {/* TAB 1: AI CODE-TO-VIDEO CO-PILOT */}
          {inspectorTab === "ai" && (
            <div className="ms-control-list">
              {/* Visual Style Preview Card (Hover to animate!) */}
              <div
                className="ms-style-mini-card"
                onMouseEnter={() => setMiniPreviewHovered(true)}
                onMouseLeave={() => setMiniPreviewHovered(false)}
              >
                {shownRecipe?.tileUrl && !atlasThumbFailed ? (
                  <div className="ms-preview-thumb">
                    <img
                      src={shownRecipe.tileUrl}
                      alt={`${activeProjectLabel} official Atlas preview`}
                      className="ms-preview-poster"
                      onError={() => setAtlasThumbFailed(true)}
                    />
                  </div>
                ) : (
                  <StylePreviewThumbnail
                    preset={activePreset}
                    isHovered={miniPreviewHovered}
                    compact
                  />
                )}
                <div className="ms-style-mini-meta">
                  <strong>{activeProjectLabel}</strong>
                  <span>
                    {shownRecipe
                      ? `cpp-3d #${shownRecipe.id} · ${shownRecipe.collection}`
                      : `${activePreset.badge} · Hover thumbnail to preview`}
                  </span>
                  {shownRecipe && (
                    <div className="ms-palette-strip">
                      {shownRecipe.palette.map((hex) => (
                        <span
                          key={hex}
                          className="ms-palette-dot"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Dual Engine Selector: Free Web AI Accounts vs Direct API Key */}
              <div className="ms-mode-switch" role="tablist" aria-label="AI connection mode">
                <button
                  type="button"
                  className={`ms-mode-btn ${aiMode === "web_account" ? "is-active" : ""}`}
                  onClick={() => setAiMode("web_account")}
                >
                  🌐 Akun Web Gratis
                </button>
                <button
                  type="button"
                  className={`ms-mode-btn ${aiMode === "api_key" ? "is-active" : ""}`}
                  onClick={() => setAiMode("api_key")}
                >
                  🔑 API Key (1-Klik)
                </button>
              </div>

              {aiMode === "web_account" ? (
                <div className="ms-field">
                  <div className="ms-field-top">
                    <span>Akun AI Web (ChatGPT / Claude / Gemini)</span>
                  </div>
                  {webAiAccounts.length > 0 ? (
                    <select
                      className="ms-select"
                      value={selectedWebAccountId}
                      onChange={(e) => setSelectedWebAccountId(e.target.value)}
                    >
                      {webAiAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          [{acc.providerName}] {acc.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="ms-recipe-box">
                      <span>
                        Belum ada akun ChatGPT / Claude / Gemini di menu Accounts. Anda tetap bisa
                        menyalin Skill Prompt otomatis atau tambah akun gratis sekarang:
                      </span>
                      {onAddWebAiAccount && (
                        <button
                          type="button"
                          className="ms-btn-ghost"
                          onClick={onAddWebAiAccount}
                        >
                          ＋ Tambah Akun AI Gratis
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <div className="ms-btn-row">
                    <select
                      className="ms-select"
                      value={selectedProvider}
                      onChange={(e) => {
                        const prov = e.target.value
                        setSelectedProvider(prov)
                        const meta = aiProviders.find((p) => p.name === prov)
                        if (meta) setSelectedModel(meta.default_model)
                      }}
                    >
                      {(aiProviders.length > 0
                        ? aiProviders
                        : [
                            {
                              id: "gemini",
                              name: "Gemini",
                              key_count: 0,
                              default_model: "gemini-2.5-flash",
                            },
                            {
                              id: "openai",
                              name: "OpenAI",
                              key_count: 0,
                              default_model: "gpt-4o",
                            },
                            {
                              id: "openrouter",
                              name: "OpenRouter",
                              key_count: 0,
                              default_model: "google/gemini-2.5-flash",
                            },
                          ]
                      ).map((p) => (
                        <option key={p.id} value={p.name}>
                          {p.name} ({p.key_count > 0 ? `${p.key_count} key` : "belum ada key"})
                        </option>
                      ))}
                    </select>

                    <input
                      type="text"
                      className="ms-select"
                      value={selectedModel}
                      onChange={(e) => setSelectedModel(e.target.value)}
                      placeholder="Model ID (e.g. gemini-2.5-flash)"
                    />
                  </div>

                  {(!activeProviderMeta || activeProviderMeta.key_count === 0) && (
                    <div className="ms-btn-row">
                      <input
                        type="password"
                        className="ms-select"
                        value={inlineApiKey}
                        onChange={(e) => setInlineApiKey(e.target.value)}
                        placeholder={`Masukkan ${selectedProvider} API Key…`}
                      />
                      <button
                        type="button"
                        className="ms-btn-ghost"
                        disabled={savingApiKey || !inlineApiKey.trim()}
                        onClick={() => void handleSaveInlineApiKey()}
                      >
                        Simpan Key
                      </button>
                    </div>
                  )}
                </>
              )}

              {/* Reference Image Attachment */}
              <div className="ms-ref-box">
                <div className="ms-ref-info">
                  {refImageDataUrl && (
                    <img
                      src={refImageDataUrl}
                      alt="Reference"
                      className="ms-ref-thumb"
                    />
                  )}
                  <div className="ms-ref-text">
                    <strong>Reference Image</strong>
                    <span>
                      {refImageName || "Upload gambar untuk ditiru gaya/asetnya"}
                    </span>
                  </div>
                </div>
                <div className="ms-ref-actions">
                  <button
                    type="button"
                    className="ms-btn-ghost"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {refImageDataUrl ? "Ganti" : "Upload"}
                  </button>
                  {refImageDataUrl && (
                    <button
                      type="button"
                      className="ms-btn-ghost"
                      onClick={() => {
                        setRefImageDataUrl(null)
                        setRefImageName("")
                      }}
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>

              {/* Active 630 cpp-3d-styles Recipe Banner -> Jump back to Interactive 3D Atlas */}
              {dimension === "3d" && (
                <div className="ms-btn-row">
                  <button
                    type="button"
                    className={`ms-toggle-chip ${selectedCatalogEntry ? "is-on" : ""}`}
                    onClick={() => {
                      setIsPlaying(false)
                      setActiveHubCard("3d-style")
                      setThreeDSubView("atlas")
                      setActivePreset(null)
                    }}
                  >
                    🌐{" "}
                    {selectedCatalogEntry
                      ? `Style #${selectedCatalogEntry.id}: ${selectedCatalogEntry.name} (Ganti di 3D Atlas)`
                      : "Buka 3D Style Atlas (630 Styles) →"}
                  </button>
                  {selectedCatalogEntry && (
                    <button
                      type="button"
                      className="ms-btn-ghost"
                      title="Reset ke resep bawaan karakter"
                      onClick={() => {
                        setSelectedCatalogEntry(null)
                        setAtlasRecipeOverride(null)
                      }}
                    >
                      ✕
                    </button>
                  )}
                </div>
              )}

              {/* Prompt Textarea */}
              <div className="ms-field">
                <div className="ms-field-top">
                  <span>Ide Animasi / Instruksi Revisi</span>
                </div>
                <textarea
                  className="ms-prompt-area"
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  placeholder={`Contoh: ${activePreset.promptHint}`}
                />
              </div>

              {/* motlab Frame Revision Pins */}
              {revisionNotes.length > 0 && (
                <div className="ms-notes-list">
                  <div className="ms-field-top">
                    <span>Catatan Titik Revisi Frame ({revisionNotes.length})</span>
                    <button
                      type="button"
                      className="mi-icon-action"
                      onClick={() => setRevisionNotes([])}
                      title="Hapus semua pin"
                    >
                      ✕
                    </button>
                  </div>
                  {revisionNotes.map((n, idx) => (
                    <div className="ms-note-row" key={n.id}>
                      <span className="ms-note-badge">
                        #{idx + 1} @{n.timeSec.toFixed(1)}s
                      </span>
                      <input
                        type="text"
                        className="ms-note-input"
                        placeholder="Tulis perubahan di titik ini…"
                        value={n.note}
                        onChange={(e) => {
                          const val = e.target.value
                          setRevisionNotes((prev) =>
                            prev.map((item) =>
                              item.id === n.id ? { ...item, note: val } : item
                            )
                          )
                        }}
                      />
                      <button
                        type="button"
                        className="mi-icon-action"
                        onClick={() =>
                          setRevisionNotes((prev) =>
                            prev.filter((item) => item.id !== n.id)
                          )
                        }
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {aiError && (
                <div className="ms-recipe-box" role="alert">
                  <div className="ms-finding is-error">
                    <span>✕</span>
                    <span>{aiError}</span>
                  </div>
                </div>
              )}

              {aiMode === "web_account" ? (
                <div className="ms-control-list">
                  <button
                    type="button"
                    className="ms-btn-orange"
                    onClick={() => void handleLaunchWebAccountBridge()}
                  >
                    🚀 Kirim Prompt ke Akun AI Gratis →
                  </button>
                  <button
                    type="button"
                    className="ms-btn-ghost"
                    onClick={() => void tryApplyClipboardScene(false)}
                  >
                    ⚡ Terapkan Kode AI dari Clipboard
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="ms-btn-orange"
                  disabled={aiBusy}
                  onClick={() => void handleGenerateViaApiKey()}
                >
                  {aiBusy
                    ? "✨ AI Sedang Menulis Scene…"
                    : revisionNotes.length > 0
                    ? `✨ Revisi Scene (${revisionNotes.length} Catatan)`
                    : "✨ Generate Animasi (1-Klik)"}
                </button>
              )}
            </div>
          )}

          {/* TAB 2: QUICK PARAMETER CONTROLS */}
          {inspectorTab === "controls" && (
            <div className="ms-control-list">
              {paramSchema.length === 0 ? (
                <p className="ms-empty-note">
                  Export <code>const params = [...]</code> inside your scene code to
                  auto-generate sliders and color pickers here.
                </p>
              ) : (
                paramSchema.map((ctrl) => {
                  const val = paramValues[ctrl.key] ?? ctrl.default
                  return (
                    <div className="ms-field" key={ctrl.key}>
                      <div className="ms-field-top">
                        <span>{ctrl.label}</span>
                        <span className="ms-field-val">{String(val)}</span>
                      </div>

                      {ctrl.type === "number" && (
                        <input
                          type="range"
                          className="ms-scrubber"
                          min={ctrl.min}
                          max={ctrl.max}
                          step={ctrl.step ?? 0.01}
                          value={Number(val)}
                          onChange={(e) =>
                            setParamValues((p) => ({
                              ...p,
                              [ctrl.key]: Number(e.target.value),
                            }))
                          }
                        />
                      )}

                      {ctrl.type === "color" && (
                        <div className="ms-color-row">
                          <input
                            type="color"
                            value={String(val)}
                            onChange={(e) =>
                              setParamValues((p) => ({
                                ...p,
                                [ctrl.key]: e.target.value,
                              }))
                            }
                          />
                          <input
                            type="text"
                            value={String(val)}
                            onChange={(e) =>
                              setParamValues((p) => ({
                                ...p,
                                [ctrl.key]: e.target.value,
                              }))
                            }
                          />
                        </div>
                      )}

                      {ctrl.type === "text" && (
                        <input
                          type="text"
                          value={String(val)}
                          onChange={(e) =>
                            setParamValues((p) => ({
                              ...p,
                              [ctrl.key]: e.target.value,
                            }))
                          }
                        />
                      )}

                      {ctrl.type === "boolean" && (
                        <button
                          type="button"
                          className={`ms-toggle-chip ${val ? "is-on" : ""}`}
                          onClick={() =>
                            setParamValues((p) => ({
                              ...p,
                              [ctrl.key]: !val,
                            }))
                          }
                        >
                          {val ? "Enabled" : "Disabled"}
                        </button>
                      )}
                    </div>
                  )
                })
              )}

              {shownRecipe && (
                <div className="ms-recipe-box">
                  <div className="ms-recipe-title">
                    cpp-3d-styles Recipe #{shownRecipe?.id} ·{" "}
                    {shownRecipe?.style}
                  </div>
                  <div>
                    <strong>Form:</strong> {shownRecipe?.form}
                  </div>
                  <div>
                    <strong>Surface:</strong> {shownRecipe?.surface}
                  </div>
                  <div>
                    <strong>Optics:</strong> {shownRecipe?.optics}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: RAW SCENE CODE EDITOR */}
          {inspectorTab === "code" && (
            <div className="ms-control-list">
              <div className="ms-btn-row">
                <button
                  type="button"
                  className="ms-btn-orange"
                  onClick={() => {
                    setActiveCode(codeDraft)
                    setCheckReport(null)
                    showToast("Scene compiled & applied!")
                  }}
                >
                  ▶ Apply &amp; Run
                </button>
                <button
                  type="button"
                  className="ms-btn-ghost"
                  onClick={() => void tryApplyClipboardScene(false)}
                >
                  📋 Paste AI Code
                </button>
                <button
                  type="button"
                  className="ms-btn-ghost"
                  onClick={() => {
                    setCodeDraft(activePreset.starterCode)
                    setActiveCode(activePreset.starterCode)
                    setParamValues({})
                    setCheckReport(null)
                  }}
                >
                  Reset
                </button>
              </div>

              <textarea
                className="ms-code-editor"
                spellCheck={false}
                value={codeDraft}
                onChange={(e) => setCodeDraft(e.target.value)}
              />
            </div>
          )}

          {/* TAB 4: DETERMINISTIC VIDEO EXPORT */}
          {inspectorTab === "export" && (
            <div className="ms-control-list">
              <div
                className={`ms-ffmpeg-card ${
                  ffmpegInfo?.installed ? "is-ready" : "is-missing"
                }`}
              >
                <div className="ms-ffmpeg-head">
                  <strong>FFmpeg Video Engine</strong>
                  <span
                    className={`ms-status-pill ${
                      ffmpegInfo?.installed ? "is-ok" : "is-warn"
                    }`}
                  >
                    {ffmpegInfo?.installed
                      ? `✓ Ready (${ffmpegInfo.version || ffmpegInfo.source})`
                      : "Setup Required"}
                  </span>
                </div>

                {!ffmpegInfo?.installed && (
                  <>
                    <span>
                      Unduh otomatis FFmpeg resmi terverifikasi SHA-256 ke folder lokal
                      aplikasi (cukup 1×, mendukung H.264, ProRes 4444 Alpha, &amp; GIF
                      Palette).
                    </span>
                    {ffmpegInstallProgress && (
                      <div className="ms-progress-wrap">
                        <div className="ms-progress-track">
                          <div
                            className="ms-progress-fill"
                            style={{ width: `${ffmpegInstallProgress.percent}%` }}
                          />
                        </div>
                        <div className="ms-progress-meta">
                          <span>{ffmpegInstallProgress.detail}</span>
                          <span>{ffmpegInstallProgress.percent}%</span>
                        </div>
                      </div>
                    )}
                    <button
                      type="button"
                      className="ms-btn-orange"
                      disabled={ffmpegInstalling}
                      onClick={() => void handleInstallFfmpeg()}
                    >
                      {ffmpegInstalling
                        ? "Installing FFmpeg Engine…"
                        : "⬇ Install FFmpeg Engine (1-Click Auto)"}
                    </button>
                  </>
                )}
              </div>

              <div className="ms-field">
                <div className="ms-field-top">
                  <span>Target Format</span>
                </div>
                <select
                  className="ms-select"
                  disabled={exportBusy}
                  value={exportFormat}
                  onChange={(e) => {
                    const fmt = e.target.value as MotionExportFormat
                    setExportFormat(fmt)
                    if (fmt === "mov_alpha") {
                      setConfig((c) => ({ ...c, transparentBg: true }))
                    } else if (fmt === "mp4" || fmt === "mov") {
                      setConfig((c) => ({ ...c, transparentBg: false }))
                    }
                  }}
                >
                  <option value="mp4">.MP4 — H.264 High Profile (Adobe Stock / Freepik)</option>
                  <option value="mov">.MOV — Apple ProRes 422 HQ (Shutterstock / Pond5)</option>
                  <option value="mov_alpha">.MOV Alpha — ProRes 4444 Transparent BG</option>
                  <option value="gif">.GIF — 256-Color Palette Dithered Loop</option>
                </select>
              </div>

              {Math.max(dims.width, dims.height) <= 2160 && (
                <div className="ms-field">
                  <div className="ms-field-top">
                    <span>Anti-Aliasing Quality</span>
                  </div>
                  <button
                    type="button"
                    disabled={exportBusy}
                    className={`ms-toggle-chip ${supersample ? "is-on" : ""}`}
                    onClick={() => setSupersample((s) => !s)}
                  >
                    {supersample
                      ? "✓ 2× Supersampling (Cinema Sharp Edges)"
                      : "1× Native Resolution (Faster)"}
                  </button>
                </div>
              )}

              <div className="ms-export-summary">
                <div className="ms-export-row">
                  <span>Dimensions</span>
                  <strong>
                    {dims.width} × {dims.height} ({config.aspect})
                  </strong>
                </div>
                <div className="ms-export-row">
                  <span>Frame Sequence</span>
                  <strong>
                    {totalFrames} frames @ {config.fps} FPS ({config.durationSec}s)
                  </strong>
                </div>
                <div className="ms-export-row">
                  <span>Color / Alpha</span>
                  <strong>
                    {exportFormat === "mov_alpha" ||
                    (exportFormat === "gif" && config.transparentBg)
                      ? "Transparent RGBA"
                      : "Solid Broadcast RGB"}
                  </strong>
                </div>
              </div>

              {exportProgress && (
                <div className="ms-ffmpeg-card">
                  <div className="ms-progress-wrap">
                    <div className="ms-progress-track">
                      <div
                        className="ms-progress-fill"
                        style={{
                          width: `${Math.round(
                            (exportProgress.frame / Math.max(1, exportProgress.total)) * 100
                          )}%`,
                        }}
                      />
                    </div>
                    <div className="ms-progress-meta">
                      <span>{exportProgress.stage}</span>
                      <span>
                        {Math.round(
                          (exportProgress.frame / Math.max(1, exportProgress.total)) * 100
                        )}
                        %
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {exportError && (
                <div className="ms-recipe-box" role="alert">
                  <div className="ms-finding is-error">
                    <span>✕</span>
                    <span>{exportError}</span>
                  </div>
                </div>
              )}

              {lastExportResult && (
                <div className="ms-done-card">
                  <strong>
                    ✓ Exported {lastExportResult.frames_encoded} frames (
                    {(lastExportResult.bytes / (1024 * 1024)).toFixed(2)} MB in{" "}
                    {(lastExportResult.elapsed_ms / 1000).toFixed(1)}s)
                  </strong>
                  <div className="ms-done-path">{lastExportResult.output_path}</div>
                  <button
                    type="button"
                    className="ms-btn-ghost"
                    onClick={() =>
                      void invoke("motion_reveal_file", {
                        path: lastExportResult.output_path,
                      })
                    }
                  >
                    📂 Show in Windows Explorer
                  </button>
                </div>
              )}

              <div className="ms-btn-row">
                {exportBusy ? (
                  <button
                    type="button"
                    className="ms-btn-ghost"
                    onClick={() => {
                      cancelExportRef.current = true
                    }}
                  >
                    ✕ Cancel Video Render
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ms-btn-orange"
                    disabled={!ffmpegInfo?.installed || ffmpegInstalling}
                    onClick={() => void handleRenderVideo()}
                  >
                    🎬 Render &amp; Export {exportFormatLabel(exportFormat)}
                  </button>
                )}
              </div>

              <button
                type="button"
                className="ms-btn-ghost"
                disabled={exportBusy}
                onClick={triggerSnapshotPng}
              >
                📸 Snapshot Current Frame (.PNG {dims.width}×{dims.height})
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
