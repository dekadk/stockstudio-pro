import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type WheelEvent as ReactWheelEvent,
} from "react"
import {
  cancelActiveVectorJob,
  clearProviderApiKey,
  commitSceneMutation,
  deleteObjectFromScene,
  ensureVectorStudioBootstrap,
  exportCurrentScene,
  findObjectAndLayer,
  initVectorStudioListeners,
  loadStarterTemplate,
  openSavedProject,
  redoVectorScene,
  refreshProviderModels,
  removeSavedProject,
  saveCurrentProjectManual,
  saveCustomStylePreset,
  saveProviderApiKey,
  triggerSelectiveAiEdit,
  triggerVectorGeneration,
  undoVectorScene,
  updateObjectInScene,
  updateVectorStudioDraft,
  useVectorStudio,
} from "../services/vector-studio-store"
import type {
  AiProviderId,
  EpsProfile,
  SceneLayer,
  SceneObject,
  VectorArchetype,
} from "../types/vector-studio"
import "../styles/vector-studio.css"

export default function VectorStudioPanel() {
  const snap = useVectorStudio()

  const [leftOpen, setLeftOpen] = useState(true)
  const [rightOpen, setRightOpen] = useState(true)
  const [leftTab, setLeftTab] = useState<"create" | "templates" | "history">("create")
  const [zoom, setZoom] = useState(0.58)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [isPanning, setIsPanning] = useState(false)
  const panStartRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null)

  const [backdropMode, setBackdropMode] = useState<"checker" | "dark" | "light">("checker")
  const [wireframe, setWireframe] = useState(false)
  const [tilePreview, setTilePreview] = useState(false)

  const [showAiModal, setShowAiModal] = useState(false)
  const [showExportModal, setShowExportModal] = useState(false)
  const [showQcModal, setShowQcModal] = useState(false)
  const [showCustomStyleModal, setShowCustomStyleModal] = useState(false)

  const [geminiKeyInput, setGeminiKeyInput] = useState("")
  const [openrouterKeyInput, setOpenrouterKeyInput] = useState("")
  const [epsProfile, setEpsProfile] = useState<EpsProfile>("microstock-strict")
  const [selectivePrompt, setSelectivePrompt] = useState("")

  // Custom Style creator state
  const [customStyleName, setCustomStyleName] = useState("")
  const [customStyleDesc, setCustomStyleDesc] = useState("")
  const [customStyleDirectives, setCustomStyleDirectives] = useState("")
  const [customStyleColors, setCustomStyleColors] = useState("#0F172A, #F97316, #38BDF8, #FFFFFF")

  useEffect(() => {
    void initVectorStudioListeners()
    void ensureVectorStudioBootstrap()
  }, [])

  // Keyboard shortcuts for Undo / Redo / Delete / Wireframe
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      if (inInput) return

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault()
        if (e.shiftKey) {
          void redoVectorScene()
        } else {
          void undoVectorScene()
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault()
        void redoVectorScene()
      } else if (e.key === "Delete" && snap.selectedObjectId && snap.scene) {
        e.preventDefault()
        const found = findObjectAndLayer(snap.scene, snap.selectedObjectId)
        if (found && !found.layer.locked && !found.object.locked) {
          const next = deleteObjectFromScene(snap.scene, snap.selectedObjectId)
          updateVectorStudioDraft({ selectedObjectId: null })
          void commitSceneMutation(next)
        }
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [snap.scene, snap.selectedObjectId])

  const activeKeyStatus = useMemo(() => {
    return snap.bootstrap?.key_statuses.find((k) => k.provider === snap.provider)
  }, [snap.bootstrap, snap.provider])

  const providerModels = useMemo(() => {
    return (snap.bootstrap?.models || []).filter((m) => m.provider === snap.provider)
  }, [snap.bootstrap, snap.provider])

  const selectedContext = useMemo(
    () => findObjectAndLayer(snap.scene, snap.selectedObjectId),
    [snap.scene, snap.selectedObjectId]
  )

  const selectedLayer: SceneLayer | null = useMemo(() => {
    if (!snap.scene) return null
    if (selectedContext) return selectedContext.layer
    return (
      snap.scene.layers.find((l) => l.id === snap.selectedLayerId) ||
      snap.scene.layers[0] ||
      null
    )
  }, [snap.scene, snap.selectedLayerId, selectedContext])

  const selectionBBox = snap.selectedObjectId
    ? snap.objectBounds[snap.selectedObjectId]
    : undefined

  const docW = snap.scene?.document.width ?? 1024
  const docH = snap.scene?.document.height ?? 1024

  // Canvas Pan / Zoom / Hit-Testing
  const handleWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    e.preventDefault()
    const factor = e.deltaY < 0 ? 1.1 : 0.9
    setZoom((z) => Math.min(4.0, Math.max(0.15, Number((z * factor).toFixed(3)))))
  }

  const handleStageMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement
    const hitObj = el.closest("[data-vs-object-id]") as HTMLElement | null
    const hitLayer = el.closest("[data-vs-layer-id]") as HTMLElement | null

    if (e.button === 1 || (!hitObj && e.button === 0)) {
      if (!hitObj && e.button === 0) {
        updateVectorStudioDraft({ selectedObjectId: null })
      }
      setIsPanning(true)
      panStartRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }
      return
    }

    if (hitObj && e.button === 0) {
      e.stopPropagation()
      const objId = hitObj.getAttribute("data-vs-object-id")
      const layerId = hitLayer?.getAttribute("data-vs-layer-id") ?? snap.selectedLayerId
      updateVectorStudioDraft({
        selectedObjectId: objId,
        selectedLayerId: layerId,
      })
    }
  }

  const handleStageMouseMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!isPanning || !panStartRef.current) return
    const dx = e.clientX - panStartRef.current.x
    const dy = e.clientY - panStartRef.current.y
    setPan({ x: panStartRef.current.px + dx, y: panStartRef.current.py + dy })
  }

  const stopPanning = () => {
    setIsPanning(false)
    panStartRef.current = null
  }

  const resetView = () => {
    setZoom(tilePreview ? 0.28 : 0.58)
    setPan({ x: 0, y: 0 })
  }

  // Layer CRUD Actions
  const handleAddLayer = () => {
    if (!snap.scene) return
    const idx = snap.scene.layers.length + 1
    const newLayer: SceneLayer = {
      id: `layer_custom_${Date.now()}`,
      name: `Layer ${idx}`,
      role: "custom",
      visible: true,
      locked: false,
      opacity: 1,
      objects: [],
    }
    const next = { ...snap.scene, layers: [...snap.scene.layers, newLayer] }
    updateVectorStudioDraft({ selectedLayerId: newLayer.id, selectedObjectId: null })
    void commitSceneMutation(next)
  }

  const handleToggleLayerVisibility = (layerId: string) => {
    if (!snap.scene) return
    const next = {
      ...snap.scene,
      layers: snap.scene.layers.map((l) =>
        l.id === layerId ? { ...l, visible: !l.visible } : l
      ),
    }
    void commitSceneMutation(next)
  }

  const handleToggleLayerLock = (layerId: string) => {
    if (!snap.scene) return
    const next = {
      ...snap.scene,
      layers: snap.scene.layers.map((l) =>
        l.id === layerId ? { ...l, locked: !l.locked } : l
      ),
    }
    void commitSceneMutation(next)
  }

  const handleMoveLayer = (index: number, dir: -1 | 1) => {
    if (!snap.scene) return
    const target = index + dir
    if (target < 0 || target >= snap.scene.layers.length) return
    const copy = [...snap.scene.layers]
    const [moved] = copy.splice(index, 1)
    copy.splice(target, 0, moved)
    void commitSceneMutation({ ...snap.scene, layers: copy })
  }

  const handleDeleteLayer = (layerId: string) => {
    if (!snap.scene || snap.scene.layers.length <= 1) return
    const remaining = snap.scene.layers.filter((l) => l.id !== layerId)
    updateVectorStudioDraft({
      selectedLayerId: remaining[0]?.id ?? null,
      selectedObjectId: null,
    })
    void commitSceneMutation({ ...snap.scene, layers: remaining })
  }

  const handleGroupLayerObjects = (layer: SceneLayer) => {
    if (!snap.scene || layer.locked || layer.objects.length < 2) return
    const grouped: SceneObject = {
      id: `grp_${Date.now()}`,
      name: `${layer.name} Group`,
      visible: true,
      locked: false,
      type: "group",
      fill: "none",
      opacity: 1,
      transform: { translate_x: 0, translate_y: 0, rotate_deg: 0, scale_x: 1, scale_y: 1 },
      modifiers: {},
      children: layer.objects,
      clip_to_first: false,
    }
    const next = {
      ...snap.scene,
      layers: snap.scene.layers.map((l) =>
        l.id === layer.id ? { ...l, objects: [grouped] } : l
      ),
    }
    updateVectorStudioDraft({ selectedObjectId: grouped.id })
    void commitSceneMutation(next)
  }

  const handleUngroupObject = (layerId: string, obj: SceneObject) => {
    if (!snap.scene || obj.type !== "group" || !obj.children?.length) return
    const next = {
      ...snap.scene,
      layers: snap.scene.layers.map((l) => {
        if (l.id !== layerId) return l
        const expanded: SceneObject[] = []
        for (const item of l.objects) {
          if (item.id === obj.id && item.children) {
            expanded.push(...item.children)
          } else {
            expanded.push(item)
          }
        }
        return { ...l, objects: expanded }
      }),
    }
    updateVectorStudioDraft({ selectedObjectId: null })
    void commitSceneMutation(next)
  }

  const handleMoveObjectOrder = (layerId: string, objIndex: number, dir: -1 | 1) => {
    if (!snap.scene) return
    const next = {
      ...snap.scene,
      layers: snap.scene.layers.map((l) => {
        if (l.id !== layerId) return l
        const target = objIndex + dir
        if (target < 0 || target >= l.objects.length) return l
        const copy = [...l.objects]
        const [moved] = copy.splice(objIndex, 1)
        copy.splice(target, 0, moved)
        return { ...l, objects: copy }
      }),
    }
    void commitSceneMutation(next)
  }

  const handleAddQuickPrimitive = (kind: "circle" | "rect" | "star") => {
    if (!snap.scene || !selectedLayer || selectedLayer.locked) return
    const cx = Math.round(docW / 2)
    const cy = Math.round(docH / 2)
    const accent = snap.scene.document.palette[1] || "#F97316"
    const base: SceneObject =
      kind === "circle"
        ? {
            id: `circle_${Date.now()}`,
            name: "New Circle",
            visible: true,
            locked: false,
            type: "circle",
            cx,
            cy,
            r: Math.round(Math.min(docW, docH) * 0.14),
            fill: accent,
            opacity: 1,
            transform: { translate_x: 0, translate_y: 0, rotate_deg: 0, scale_x: 1, scale_y: 1 },
            modifiers: {},
          }
        : kind === "rect"
        ? {
            id: `rect_${Date.now()}`,
            name: "Rounded Box",
            visible: true,
            locked: false,
            type: "rect",
            x: cx - 140,
            y: cy - 100,
            width: 280,
            height: 200,
            rx: 28,
            ry: 28,
            fill: accent,
            opacity: 1,
            transform: { translate_x: 0, translate_y: 0, rotate_deg: 0, scale_x: 1, scale_y: 1 },
            modifiers: {},
          }
        : {
            id: `star_${Date.now()}`,
            name: "Accent Star",
            visible: true,
            locked: false,
            type: "star",
            cx,
            cy,
            outer_r: 120,
            inner_r: 52,
            points: 5,
            rotation_deg: 0,
            fill: accent,
            opacity: 1,
            transform: { translate_x: 0, translate_y: 0, rotate_deg: 0, scale_x: 1, scale_y: 1 },
            modifiers: {},
          }

    const next = {
      ...snap.scene,
      layers: snap.scene.layers.map((l) =>
        l.id === selectedLayer.id ? { ...l, objects: [...l.objects, base] } : l
      ),
    }
    updateVectorStudioDraft({ selectedObjectId: base.id })
    void commitSceneMutation(next)
  }

  const activeModelValue =
    snap.provider === "openrouter" ? snap.openrouterModel : snap.geminiModel

  return (
    <div className="vs-shell">
      {/* Top Studio Bar */}
      <div className="vs-topbar">
        <div className="vs-topbar-group">
          <button
            type="button"
            className={`vs-icon-btn ${leftOpen ? "is-active" : ""}`}
            onClick={() => setLeftOpen((v) => !v)}
            title="Toggle Create & History Dock"
          >
            ☰ Studio
          </button>
          {snap.scene && (
            <>
              <input
                className="vs-title-input"
                value={snap.scene.document.title}
                onChange={(e) => {
                  const title = e.target.value
                  void commitSceneMutation(
                    {
                      ...snap.scene!,
                      document: { ...snap.scene!.document, title },
                    },
                    false
                  )
                }}
                aria-label="Document Title"
              />
              <span className="vs-dim-badge">
                {Math.round(docW)}×{Math.round(docH)} · {snap.scene.document.archetype.toUpperCase()}
              </span>
            </>
          )}
        </div>

        <div className="vs-topbar-group">
          <button
            type="button"
            className="vs-icon-btn"
            disabled={snap.undoStack.length === 0}
            onClick={() => void undoVectorScene()}
            title="Undo (Ctrl+Z)"
          >
            ↶
          </button>
          <button
            type="button"
            className="vs-icon-btn"
            disabled={snap.redoStack.length === 0}
            onClick={() => void redoVectorScene()}
            title="Redo (Ctrl+Y)"
          >
            ↷
          </button>
          <button
            type="button"
            className="vs-icon-btn"
            onClick={() => setZoom((z) => Math.max(0.15, Number((z - 0.1).toFixed(2))))}
            title="Zoom Out"
          >
            −
          </button>
          <button
            type="button"
            className="vs-icon-btn"
            onClick={resetView}
            title="Reset Canvas Zoom & Pan"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className="vs-icon-btn"
            onClick={() => setZoom((z) => Math.min(4.0, Number((z + 0.1).toFixed(2))))}
            title="Zoom In"
          >
            +
          </button>
          <button
            type="button"
            className={`vs-icon-btn ${wireframe ? "is-active" : ""}`}
            onClick={() => setWireframe((w) => !w)}
            title="Toggle Vector Wireframe / Outline Inspection"
          >
            Wireframe
          </button>
          <button
            type="button"
            className={`vs-icon-btn ${tilePreview ? "is-active" : ""}`}
            onClick={() => {
              setTilePreview((t) => {
                const next = !t
                setZoom(next ? 0.28 : 0.58)
                setPan({ x: 0, y: 0 })
                return next
              })
            }}
            title="Preview 3x3 Seamless Pattern Repeat"
          >
            3×3 Tile
          </button>
          <button
            type="button"
            className="vs-icon-btn"
            onClick={() =>
              setBackdropMode((m) =>
                m === "checker" ? "dark" : m === "dark" ? "light" : "checker"
              )
            }
            title="Cycle Canvas Backdrop (Checker / Dark / Light)"
          >
            BG: {backdropMode}
          </button>
        </div>

        <div className="vs-topbar-group">
          {snap.qc && (
            <button
              type="button"
              className={`vs-qc-pill ${snap.qc.score < 88 || !snap.qc.passed ? "is-warn" : ""}`}
              onClick={() => setShowQcModal(true)}
              title="Inspect Vector Quality Control Report"
            >
              <span>QC {snap.qc.score}/100</span>
              <span>{snap.qc.passed ? "✓" : "!"}</span>
            </button>
          )}
          <button
            type="button"
            className="vs-icon-btn"
            onClick={() => setShowAiModal(true)}
            title="Configure Gemini & OpenRouter API Keys"
          >
            <span className={`vs-key-dot ${activeKeyStatus?.configured ? "is-ok" : ""}`} />
            <span>{snap.provider === "openrouter" ? "OpenRouter" : "Gemini"} Key</span>
          </button>
          <button
            type="button"
            className="vs-icon-btn"
            disabled={!snap.scene}
            onClick={() => void saveCurrentProjectManual()}
            title="Save to Local Studio History"
          >
            Save
          </button>
          <button
            type="button"
            className="vs-primary-btn"
            disabled={!snap.scene}
            onClick={() => setShowExportModal(true)}
          >
            Export SVG / EPS / PDF
          </button>
          <button
            type="button"
            className={`vs-icon-btn ${rightOpen ? "is-active" : ""}`}
            onClick={() => setRightOpen((v) => !v)}
            title="Toggle Layers & Inspector Dock"
          >
            Layers ☰
          </button>
        </div>
      </div>

      {/* Main 3-Pane Studio Workspace */}
      <div className="vs-body">
        {leftOpen && (
          <aside className="vs-left-dock">
            <div className="vs-dock-tabs">
              <button
                type="button"
                className={`vs-dock-tab ${leftTab === "create" ? "is-active" : ""}`}
                onClick={() => setLeftTab("create")}
              >
                Create
              </button>
              <button
                type="button"
                className={`vs-dock-tab ${leftTab === "templates" ? "is-active" : ""}`}
                onClick={() => setLeftTab("templates")}
              >
                Templates
              </button>
              <button
                type="button"
                className={`vs-dock-tab ${leftTab === "history" ? "is-active" : ""}`}
                onClick={() => setLeftTab("history")}
              >
                History ({snap.recentProjects.length})
              </button>
            </div>

            {leftTab === "create" ? (
              <>
                <div className="vs-dock-scroll">
                  {/* AI Provider & Model */}
                  <div className="vs-field-block">
                    <div className="vs-label-row">
                      <span>AI Provider</span>
                      <button
                        type="button"
                        className="vs-link-btn"
                        onClick={() => setShowAiModal(true)}
                      >
                        {activeKeyStatus?.configured
                          ? `Key ${activeKeyStatus.masked_hint || "Ready"}`
                          : "+ Set API Key"}
                      </button>
                    </div>
                    <div className="vs-segmented">
                      {(["gemini", "openrouter"] as AiProviderId[]).map((prov) => (
                        <button
                          key={prov}
                          type="button"
                          className={`vs-seg-btn ${snap.provider === prov ? "is-active" : ""}`}
                          onClick={() => updateVectorStudioDraft({ provider: prov })}
                        >
                          {prov === "gemini" ? "Google Gemini" : "OpenRouter"}
                        </button>
                      ))}
                    </div>
                    <div className="vs-label-row" style={{ marginTop: 2 }}>
                      <span>Model</span>
                      <button
                        type="button"
                        className="vs-link-btn"
                        onClick={() => void refreshProviderModels(snap.provider, false)}
                        title="Fetch live available models from provider API"
                      >
                        ↻ Sync Models
                      </button>
                    </div>
                    <select
                      className="vs-select"
                      value={
                        providerModels.some((m) => m.id === activeModelValue)
                          ? activeModelValue
                          : "__custom__"
                      }
                      onChange={(e) => {
                        const val = e.target.value
                        if (val === "__custom__") return
                        if (snap.provider === "openrouter") {
                          updateVectorStudioDraft({ openrouterModel: val })
                        } else {
                          updateVectorStudioDraft({ geminiModel: val })
                        }
                      }}
                    >
                      {providerModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          [{m.badge}] {m.label}
                        </option>
                      ))}
                      <option value="__custom__">Custom Model ID (Type Below)</option>
                    </select>
                    <input
                      className="vs-input"
                      value={activeModelValue}
                      placeholder={
                        snap.provider === "openrouter"
                          ? "e.g. deepseek/deepseek-v4.1-flash"
                          : "e.g. gemini-3.1-pro-preview"
                      }
                      onChange={(e) => {
                        const val = e.target.value
                        if (snap.provider === "openrouter") {
                          updateVectorStudioDraft({ openrouterModel: val })
                        } else {
                          updateVectorStudioDraft({ geminiModel: val })
                        }
                      }}
                      title="Active Model Identifier"
                    />
                  </div>

                  {/* Prompt */}
                  <div className="vs-field-block">
                    <div className="vs-label-row">
                      <span>Vector Design Prompt</span>
                    </div>
                    <textarea
                      className="vs-textarea"
                      placeholder="Describe subject, composition & details (e.g. 'Symmetrical astronaut corgi mascot helmet badge, bold vibrant sticker style')..."
                      value={snap.prompt}
                      onChange={(e) => updateVectorStudioDraft({ prompt: e.target.value })}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !snap.running) {
                          e.preventDefault()
                          void triggerVectorGeneration()
                        }
                      }}
                    />
                  </div>

                  {/* Archetype */}
                  <div className="vs-field-block">
                    <div className="vs-label-row">
                      <span>Domain Archetype</span>
                    </div>
                    <div className="vs-archetype-grid">
                      {(snap.bootstrap?.archetypes || []).map((arch) => (
                        <button
                          key={arch.id}
                          type="button"
                          className={`vs-chip-btn ${
                            snap.archetype === arch.id ? "is-active" : ""
                          }`}
                          onClick={() =>
                            updateVectorStudioDraft({
                              archetype: arch.id as VectorArchetype,
                              aspectRatio:
                                arch.id === "background" ? "16:9" : snap.aspectRatio,
                            })
                          }
                          title={arch.description}
                        >
                          <span>{arch.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Style Library */}
                  <div className="vs-field-block">
                    <div className="vs-label-row">
                      <span>Style Library</span>
                      <button
                        type="button"
                        className="vs-link-btn"
                        onClick={() => setShowCustomStyleModal(true)}
                      >
                        + Add Style
                      </button>
                    </div>
                    <div className="vs-style-list">
                      {(snap.bootstrap?.styles || []).map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          className={`vs-style-card ${
                            snap.styleId === st.id ? "is-active" : ""
                          }`}
                          onClick={() => updateVectorStudioDraft({ styleId: st.id })}
                        >
                          <div className="vs-style-head">
                            <span className="vs-style-name">{st.name}</span>
                            <div className="vs-swatches">
                              {st.recommended_palette.slice(0, 5).map((hex, idx) => (
                                <span
                                  key={`${st.id}_${idx}`}
                                  className="vs-swatch-dot"
                                  style={{ background: hex }}
                                />
                              ))}
                            </div>
                          </div>
                          <span className="vs-style-desc">{st.description}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Aspect Ratio & Vision Self-Refine */}
                  <div className="vs-field-block">
                    <div className="vs-label-row">
                      <span>Artboard Aspect Ratio</span>
                    </div>
                    <div className="vs-aspect-row">
                      {(["1:1", "16:9", "9:16", "4:3"] as const).map((ar) => (
                        <button
                          key={ar}
                          type="button"
                          className={`vs-chip-btn ${
                            snap.aspectRatio === ar ? "is-active" : ""
                          }`}
                          style={{ justifyContent: "center" }}
                          onClick={() => updateVectorStudioDraft({ aspectRatio: ar })}
                        >
                          {ar}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="vs-toggle-row">
                    <span>Auto Vision + QC Self-Refinement</span>
                    <input
                      type="checkbox"
                      checked={snap.visionRefine}
                      onChange={(e) =>
                        updateVectorStudioDraft({ visionRefine: e.target.checked })
                      }
                    />
                  </label>
                </div>

                {/* Generate Action Footer */}
                <div className="vs-generate-footer">
                  {snap.running ? (
                    <>
                      <div className="vs-progress-box">
                        <div className="vs-progress-track">
                          <div
                            className="vs-progress-fill"
                            style={{ width: `${Math.max(6, snap.progressPercent)}%` }}
                          />
                        </div>
                        <div className="vs-progress-label">
                          <span>{snap.stageText || "Generating vector scene..."}</span>
                          <span>{snap.progressPercent}%</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="vs-icon-btn"
                        style={{ width: "100%", height: 34 }}
                        onClick={() => void cancelActiveVectorJob()}
                      >
                        Cancel Generation
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="vs-primary-btn vs-generate-btn"
                      onClick={() => void triggerVectorGeneration()}
                    >
                      ✦ Generate Native Vector
                    </button>
                  )}
                </div>
              </>
            ) : leftTab === "templates" ? (
              <div className="vs-dock-scroll">
                <div className="vs-label-row">
                  <span>Constructive Starter Blueprints</span>
                </div>
                {(snap.bootstrap?.starter_templates || []).map((tpl) => (
                  <div key={tpl.id} className="vs-style-card" style={{ cursor: "default" }}>
                    <div className="vs-style-head">
                      <span className="vs-style-name">{tpl.name}</span>
                      <span className="vs-dim-badge">{tpl.archetype.toUpperCase()}</span>
                    </div>
                    <span className="vs-style-desc">{tpl.description}</span>
                    <button
                      type="button"
                      className="vs-icon-btn"
                      style={{ marginTop: 6, width: "100%" }}
                      onClick={() => void loadStarterTemplate(tpl.id)}
                    >
                      Load into Canvas
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="vs-dock-scroll">
                <div className="vs-label-row">
                  <span>Autosaved Local Projects</span>
                </div>
                {snap.recentProjects.length === 0 ? (
                  <div className="vs-style-desc">
                    Generated and saved vector projects appear here automatically.
                  </div>
                ) : (
                  snap.recentProjects.map((proj) => (
                    <div key={proj.id} className="vs-history-card">
                      {proj.thumbnail_data_url ? (
                        <img
                          src={proj.thumbnail_data_url}
                          alt={proj.title}
                          className="vs-history-thumb"
                        />
                      ) : (
                        <div className="vs-history-thumb" />
                      )}
                      <div className="vs-history-meta">
                        <div
                          className="vs-style-name"
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {proj.title}
                        </div>
                        <div className="vs-style-desc">
                          {proj.shape_count} shapes · {proj.provider}
                        </div>
                        <div style={{ display: "flex", gap: 4, marginTop: 4 }}>
                          <button
                            type="button"
                            className="vs-icon-btn"
                            style={{ height: 24, fontSize: 11 }}
                            onClick={() => void openSavedProject(proj.id)}
                          >
                            Open
                          </button>
                          <button
                            type="button"
                            className="vs-icon-btn"
                            style={{ height: 24, fontSize: 11 }}
                            onClick={() => void removeSavedProject(proj.id)}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </aside>
        )}

        {/* Center Interactive Vector Canvas */}
        <div
          className={`vs-canvas-stage ${isPanning ? "is-panning" : ""}`}
          onWheel={handleWheel}
          onMouseDown={handleStageMouseDown}
          onMouseMove={handleStageMouseMove}
          onMouseUp={stopPanning}
          onMouseLeave={stopPanning}
        >
          {snap.interactiveSvg && (
            <div
              className={`vs-artboard-wrap bg-${backdropMode}`}
              style={{
                width: tilePreview ? docW * 3 : docW,
                height: tilePreview ? docH * 3 : docH,
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              }}
            >
              {tilePreview ? (
                <div className="vs-tile-grid-3x3" style={{ width: docW * 3, height: docH * 3 }}>
                  {Array.from({ length: 9 }).map((_, idx) => (
                    <div
                      key={idx}
                      className={`vs-svg-mount ${wireframe ? "is-wireframe" : ""}`}
                      style={{ width: docW, height: docH }}
                      dangerouslySetInnerHTML={{ __html: snap.interactiveSvg }}
                    />
                  ))}
                </div>
              ) : (
                <div
                  className={`vs-svg-mount ${wireframe ? "is-wireframe" : ""}`}
                  style={{ width: docW, height: docH }}
                  dangerouslySetInnerHTML={{ __html: snap.interactiveSvg }}
                />
              )}

              {!tilePreview && selectionBBox && (
                <div
                  className="vs-selection-box"
                  style={{
                    left: selectionBBox.x,
                    top: selectionBBox.y,
                    width: Math.max(4, selectionBBox.width),
                    height: Math.max(4, selectionBBox.height),
                  }}
                >
                  <span className="vs-selection-handle" style={{ left: -4, top: -4 }} />
                  <span className="vs-selection-handle" style={{ right: -4, top: -4 }} />
                  <span className="vs-selection-handle" style={{ left: -4, bottom: -4 }} />
                  <span className="vs-selection-handle" style={{ right: -4, bottom: -4 }} />
                </div>
              )}
            </div>
          )}

          {(snap.lastError || snap.lastStatusNote) && (
            <div className={`vs-status-toast ${snap.lastError ? "is-error" : ""}`}>
              <span>{snap.lastError || snap.lastStatusNote}</span>
              <button
                type="button"
                className="vs-mini-btn"
                onClick={() =>
                  updateVectorStudioDraft({ lastError: null, lastStatusNote: null })
                }
              >
                ✕
              </button>
            </div>
          )}
        </div>

        {/* Right Dock: Layer & Object Manager + Property Inspector */}
        {rightOpen && snap.scene && (
          <aside className="vs-right-dock">
            <div className="vs-pane-header">
              <span>Layers & Objects ({snap.scene.layers.length})</span>
              <div style={{ display: "flex", gap: 4 }}>
                <button
                  type="button"
                  className="vs-icon-btn"
                  style={{ height: 22, padding: "0 7px", fontSize: 11 }}
                  onClick={() => handleAddQuickPrimitive("circle")}
                  title="Add Circle to Selected Layer"
                >
                  +◯
                </button>
                <button
                  type="button"
                  className="vs-icon-btn"
                  style={{ height: 22, padding: "0 7px", fontSize: 11 }}
                  onClick={() => handleAddQuickPrimitive("rect")}
                  title="Add Rounded Rect to Selected Layer"
                >
                  +▢
                </button>
                <button
                  type="button"
                  className="vs-icon-btn"
                  style={{ height: 22, padding: "0 7px", fontSize: 11 }}
                  onClick={() => handleAddQuickPrimitive("star")}
                  title="Add Star to Selected Layer"
                >
                  +★
                </button>
                <button
                  type="button"
                  className="vs-icon-btn"
                  style={{ height: 22, padding: "0 7px", fontSize: 11 }}
                  onClick={handleAddLayer}
                  title="Create New Layer"
                >
                  + Layer
                </button>
              </div>
            </div>

            {/* Layer Hierarchy Tree (Displayed top-to-bottom visually: reverse Z-order) */}
            <div className="vs-layer-tree">
              {[...snap.scene.layers]
                .map((layer, idx) => ({ layer, idx }))
                .reverse()
                .map(({ layer, idx }) => {
                  const isLayerSelected = selectedLayer?.id === layer.id
                  return (
                    <div
                      key={layer.id}
                      className={`vs-layer-card ${isLayerSelected ? "is-selected" : ""}`}
                    >
                      <div
                        className="vs-layer-row"
                        onClick={() =>
                          updateVectorStudioDraft({
                            selectedLayerId: layer.id,
                            selectedObjectId: null,
                          })
                        }
                      >
                        <button
                          type="button"
                          className="vs-mini-btn"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleToggleLayerVisibility(layer.id)
                          }}
                          title={layer.visible ? "Hide Layer" : "Show Layer"}
                        >
                          {layer.visible ? "👁" : "—"}
                        </button>
                        <button
                          type="button"
                          className="vs-mini-btn"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleToggleLayerLock(layer.id)
                          }}
                          title={layer.locked ? "Unlock Layer" : "Lock Layer"}
                        >
                          {layer.locked ? "🔒" : "🔓"}
                        </button>
                        <span
                          style={{
                            flex: 1,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {layer.name}
                        </span>
                        {layer.objects.length >= 2 && (
                          <button
                            type="button"
                            className="vs-mini-btn"
                            onClick={(e) => {
                              e.stopPropagation()
                              handleGroupLayerObjects(layer)
                            }}
                            title="Group Layer Objects"
                          >
                            ⊞
                          </button>
                        )}
                        <button
                          type="button"
                          className="vs-mini-btn"
                          disabled={idx === snap.scene!.layers.length - 1}
                          onClick={(e) => {
                            e.stopPropagation()
                            handleMoveLayer(idx, 1)
                          }}
                          title="Move Layer Forward (Up)"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="vs-mini-btn"
                          disabled={idx === 0}
                          onClick={(e) => {
                            e.stopPropagation()
                            handleMoveLayer(idx, -1)
                          }}
                          title="Move Layer Backward (Down)"
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="vs-mini-btn"
                          disabled={snap.scene!.layers.length <= 1}
                          onClick={(e) => {
                            e.stopPropagation()
                            handleDeleteLayer(layer.id)
                          }}
                          title="Delete Layer"
                        >
                          🗑
                        </button>
                      </div>

                      {layer.objects.length > 0 && (
                        <div className="vs-obj-list">
                          {layer.objects.map((obj, oIdx) => (
                            <div
                              key={obj.id}
                              className={`vs-obj-row ${
                                snap.selectedObjectId === obj.id ? "is-selected" : ""
                              }`}
                              onClick={() =>
                                updateVectorStudioDraft({
                                  selectedLayerId: layer.id,
                                  selectedObjectId: obj.id,
                                })
                              }
                            >
                              <span
                                style={{
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                  opacity: obj.visible ? 1 : 0.45,
                                }}
                              >
                                {obj.type === "group"
                                  ? "▸ "
                                  : obj.type === "boolean"
                                  ? "◈ "
                                  : "• "}
                                {obj.name}
                              </span>
                              <div style={{ display: "flex", gap: 2 }}>
                                {obj.type === "group" && (
                                  <button
                                    type="button"
                                    className="vs-mini-btn"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      handleUngroupObject(layer.id, obj)
                                    }}
                                    title="Ungroup"
                                  >
                                    ⊟
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="vs-mini-btn"
                                  disabled={oIdx === layer.objects.length - 1}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    handleMoveObjectOrder(layer.id, oIdx, 1)
                                  }}
                                  title="Bring Forward"
                                >
                                  ↑
                                </button>
                                <button
                                  type="button"
                                  className="vs-mini-btn"
                                  disabled={oIdx === 0}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    handleMoveObjectOrder(layer.id, oIdx, -1)
                                  }}
                                  title="Send Backward"
                                >
                                  ↓
                                </button>
                                <button
                                  type="button"
                                  className="vs-mini-btn"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    const next = updateObjectInScene(
                                      snap.scene!,
                                      obj.id,
                                      (curr) => ({ ...curr, visible: !curr.visible })
                                    )
                                    void commitSceneMutation(next)
                                  }}
                                  title={obj.visible ? "Hide Object" : "Show Object"}
                                >
                                  {obj.visible ? "👁" : "—"}
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}
            </div>

            {/* Inspector + Selective AI Refine */}
            <div className="vs-pane-header">
              <span>
                {selectedContext
                  ? `Object: ${selectedContext.object.type.toUpperCase()}`
                  : selectedLayer
                  ? `Layer: ${selectedLayer.name}`
                  : "Document Inspector"}
              </span>
              {selectedContext && (
                <button
                  type="button"
                  className="vs-link-btn"
                  onClick={() => {
                    const next = deleteObjectFromScene(
                      snap.scene!,
                      selectedContext.object.id
                    )
                    updateVectorStudioDraft({ selectedObjectId: null })
                    void commitSceneMutation(next)
                  }}
                >
                  Delete Object
                </button>
              )}
            </div>

            <div className="vs-inspector-scroll">
              {selectedContext ? (
                <>
                  {/* Object Name */}
                  <div className="vs-field-block">
                    <div className="vs-label-row">
                      <span>Object Name</span>
                    </div>
                    <input
                      className="vs-input"
                      value={selectedContext.object.name}
                      onChange={(e) => {
                        const val = e.target.value
                        const next = updateObjectInScene(
                          snap.scene!,
                          selectedContext.object.id,
                          (o) => ({ ...o, name: val })
                        )
                        void commitSceneMutation(next, false)
                      }}
                    />
                  </div>

                  {/* Fill Paint */}
                  <div className="vs-field-block">
                    <div className="vs-label-row">
                      <span>Fill Paint</span>
                      <button
                        type="button"
                        className="vs-link-btn"
                        onClick={() => {
                          const next = updateObjectInScene(
                            snap.scene!,
                            selectedContext.object.id,
                            (o) => ({
                              ...o,
                              fill: o.fill === "none" ? "#F97316" : "none",
                            })
                          )
                          void commitSceneMutation(next)
                        }}
                      >
                        {selectedContext.object.fill === "none" ? "Enable Fill" : "Set None"}
                      </button>
                    </div>
                    <div className="vs-color-row">
                      <input
                        type="color"
                        className="vs-color-picker"
                        value={
                          selectedContext.object.fill.startsWith("#") &&
                          selectedContext.object.fill.length === 7
                            ? selectedContext.object.fill
                            : "#f97316"
                        }
                        onChange={(e) => {
                          const hex = e.target.value.toUpperCase()
                          const next = updateObjectInScene(
                            snap.scene!,
                            selectedContext.object.id,
                            (o) => ({ ...o, fill: hex })
                          )
                          void commitSceneMutation(next)
                        }}
                      />
                      <input
                        className="vs-input"
                        value={selectedContext.object.fill}
                        onChange={(e) => {
                          const raw = e.target.value
                          const next = updateObjectInScene(
                            snap.scene!,
                            selectedContext.object.id,
                            (o) => ({ ...o, fill: raw })
                          )
                          void commitSceneMutation(next)
                        }}
                      />
                    </div>
                    {snap.scene.document.palette.length > 0 && (
                      <div className="vs-swatches" style={{ marginTop: 3 }}>
                        {snap.scene.document.palette.map((sw, idx) => (
                          <button
                            key={`${sw}_${idx}`}
                            type="button"
                            className="vs-swatch-dot"
                            style={{
                              background: sw,
                              width: 18,
                              height: 18,
                              cursor: "pointer",
                            }}
                            onClick={() => {
                              const next = updateObjectInScene(
                                snap.scene!,
                                selectedContext.object.id,
                                (o) => ({ ...o, fill: sw })
                              )
                              void commitSceneMutation(next)
                            }}
                            title={`Apply ${sw}`}
                          />
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Stroke */}
                  <div className="vs-field-block">
                    <div className="vs-label-row">
                      <span>Stroke Outline</span>
                      <button
                        type="button"
                        className="vs-link-btn"
                        onClick={() => {
                          const has =
                            selectedContext.object.stroke &&
                            selectedContext.object.stroke.color !== "none" &&
                            selectedContext.object.stroke.width > 0
                          const next = updateObjectInScene(
                            snap.scene!,
                            selectedContext.object.id,
                            (o) => ({
                              ...o,
                              stroke: has
                                ? {
                                    color: "none",
                                    width: 0,
                                    cap: "round",
                                    join: "round",
                                    dash: [],
                                  }
                                : {
                                    color: "#0F172A",
                                    width: 10,
                                    cap: "round",
                                    join: "round",
                                    dash: [],
                                  },
                            })
                          )
                          void commitSceneMutation(next)
                        }}
                      >
                        {selectedContext.object.stroke &&
                        selectedContext.object.stroke.color !== "none" &&
                        selectedContext.object.stroke.width > 0
                          ? "Remove Stroke"
                          : "+ Add Stroke"}
                      </button>
                    </div>
                    {selectedContext.object.stroke &&
                      selectedContext.object.stroke.color !== "none" && (
                        <div className="vs-color-row">
                          <input
                            type="color"
                            className="vs-color-picker"
                            value={
                              selectedContext.object.stroke.color.startsWith("#")
                                ? selectedContext.object.stroke.color
                                : "#0f172a"
                            }
                            onChange={(e) => {
                              const color = e.target.value.toUpperCase()
                              const next = updateObjectInScene(
                                snap.scene!,
                                selectedContext.object.id,
                                (o) => ({
                                  ...o,
                                  stroke: {
                                    ...(o.stroke || {
                                      width: 8,
                                      cap: "round",
                                      join: "round",
                                      dash: [],
                                    }),
                                    color,
                                  },
                                })
                              )
                              void commitSceneMutation(next)
                            }}
                          />
                          <input
                            type="number"
                            min={0}
                            max={200}
                            step={1}
                            className="vs-input"
                            value={selectedContext.object.stroke.width}
                            onChange={(e) => {
                              const width = Number(e.target.value) || 0
                              const next = updateObjectInScene(
                                snap.scene!,
                                selectedContext.object.id,
                                (o) => ({
                                  ...o,
                                  stroke: {
                                    ...(o.stroke || {
                                      color: "#0F172A",
                                      cap: "round",
                                      join: "round",
                                      dash: [],
                                    }),
                                    width,
                                  },
                                })
                              )
                              void commitSceneMutation(next)
                            }}
                            title="Stroke Width (px)"
                          />
                        </div>
                      )}
                  </div>

                  {/* Transform & Symmetry */}
                  <div className="vs-field-block">
                    <div className="vs-label-row">
                      <span>Transform & Symmetry</span>
                    </div>
                    <div className="vs-prop-grid">
                      <div>
                        <span className="vs-style-desc">Move X</span>
                        <input
                          type="number"
                          className="vs-input"
                          value={selectedContext.object.transform.translate_x}
                          onChange={(e) => {
                            const translate_x = Number(e.target.value) || 0
                            const next = updateObjectInScene(
                              snap.scene!,
                              selectedContext.object.id,
                              (o) => ({
                                ...o,
                                transform: { ...o.transform, translate_x },
                              })
                            )
                            void commitSceneMutation(next)
                          }}
                        />
                      </div>
                      <div>
                        <span className="vs-style-desc">Move Y</span>
                        <input
                          type="number"
                          className="vs-input"
                          value={selectedContext.object.transform.translate_y}
                          onChange={(e) => {
                            const translate_y = Number(e.target.value) || 0
                            const next = updateObjectInScene(
                              snap.scene!,
                              selectedContext.object.id,
                              (o) => ({
                                ...o,
                                transform: { ...o.transform, translate_y },
                              })
                            )
                            void commitSceneMutation(next)
                          }}
                        />
                      </div>
                      <div>
                        <span className="vs-style-desc">Rotate (°)</span>
                        <input
                          type="number"
                          className="vs-input"
                          value={selectedContext.object.transform.rotate_deg}
                          onChange={(e) => {
                            const rotate_deg = Number(e.target.value) || 0
                            const next = updateObjectInScene(
                              snap.scene!,
                              selectedContext.object.id,
                              (o) => ({
                                ...o,
                                transform: { ...o.transform, rotate_deg },
                              })
                            )
                            void commitSceneMutation(next)
                          }}
                        />
                      </div>
                      <div>
                        <span className="vs-style-desc">Scale</span>
                        <input
                          type="number"
                          step={0.05}
                          className="vs-input"
                          value={selectedContext.object.transform.scale_x}
                          onChange={(e) => {
                            const sc = Number(e.target.value) || 1
                            const next = updateObjectInScene(
                              snap.scene!,
                              selectedContext.object.id,
                              (o) => ({
                                ...o,
                                transform: { ...o.transform, scale_x: sc, scale_y: sc },
                              })
                            )
                            void commitSceneMutation(next)
                          }}
                        />
                      </div>
                    </div>

                    <label className="vs-toggle-row" style={{ marginTop: 4 }}>
                      <span>Mirror Symmetry (Center X)</span>
                      <input
                        type="checkbox"
                        checked={selectedContext.object.modifiers?.mirror_x != null}
                        onChange={(e) => {
                          const on = e.target.checked
                          const next = updateObjectInScene(
                            snap.scene!,
                            selectedContext.object.id,
                            (o) => ({
                              ...o,
                              modifiers: {
                                ...o.modifiers,
                                mirror_x: on ? docW / 2 : null,
                              },
                            })
                          )
                          void commitSceneMutation(next)
                        }}
                      />
                    </label>
                  </div>
                </>
              ) : (
                <>
                  {/* Layer & Document Properties */}
                  {selectedLayer && (
                    <div className="vs-field-block">
                      <div className="vs-label-row">
                        <span>Layer Name</span>
                      </div>
                      <input
                        className="vs-input"
                        value={selectedLayer.name}
                        onChange={(e) => {
                          const name = e.target.value
                          const next = {
                            ...snap.scene!,
                            layers: snap.scene!.layers.map((l) =>
                              l.id === selectedLayer.id ? { ...l, name } : l
                            ),
                          }
                          void commitSceneMutation(next, false)
                        }}
                      />
                    </div>
                  )}

                  <div className="vs-field-block">
                    <div className="vs-label-row">
                      <span>Artboard Background</span>
                      <button
                        type="button"
                        className="vs-link-btn"
                        onClick={() => {
                          const isTrans = snap.scene!.document.background === "transparent"
                          void commitSceneMutation({
                            ...snap.scene!,
                            document: {
                              ...snap.scene!.document,
                              background: isTrans ? "#0F172A" : "transparent",
                            },
                          })
                        }}
                      >
                        {snap.scene.document.background === "transparent"
                          ? "Set Solid Color"
                          : "Make Transparent"}
                      </button>
                    </div>
                    {snap.scene.document.background !== "transparent" && (
                      <div className="vs-color-row">
                        <input
                          type="color"
                          className="vs-color-picker"
                          value={
                            snap.scene.document.background.startsWith("#")
                              ? snap.scene.document.background
                              : "#0f172a"
                          }
                          onChange={(e) =>
                            void commitSceneMutation({
                              ...snap.scene!,
                              document: {
                                ...snap.scene!.document,
                                background: e.target.value.toUpperCase(),
                              },
                            })
                          }
                        />
                        <input
                          className="vs-input"
                          value={snap.scene.document.background}
                          onChange={(e) =>
                            void commitSceneMutation({
                              ...snap.scene!,
                              document: {
                                ...snap.scene!.document,
                                background: e.target.value,
                              },
                            })
                          }
                        />
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Selective AI Edit Box */}
              <div className="vs-ai-edit-card">
                <div className="vs-label-row" style={{ color: "#fdba74" }}>
                  <span>
                    ✦ Selective AI Refine (
                    {selectedContext
                      ? selectedContext.object.name
                      : selectedLayer?.name || "Scene"}
                    )
                  </span>
                </div>
                <textarea
                  className="vs-textarea"
                  style={{ minHeight: 62 }}
                  placeholder={
                    selectedContext
                      ? `Modify only '${selectedContext.object.name}' (e.g. 'Make it sharper and add golden rim highlight')...`
                      : "Ask AI to refine this layer or adjust colors/details..."
                  }
                  value={selectivePrompt}
                  onChange={(e) => setSelectivePrompt(e.target.value)}
                />
                <button
                  type="button"
                  className="vs-primary-btn"
                  disabled={snap.running || !selectivePrompt.trim()}
                  onClick={() => {
                    const targetId =
                      selectedContext?.object.id ?? selectedLayer?.id ?? null
                    void triggerSelectiveAiEdit(selectivePrompt, targetId)
                    setSelectivePrompt("")
                  }}
                >
                  Apply AI Edit
                </button>
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* Modal 1: AI Provider API Key Configuration (Gemini + OpenRouter) */}
      {showAiModal && (
        <div className="vs-modal-backdrop" onClick={() => setShowAiModal(false)}>
          <div className="vs-modal" onClick={(e) => e.stopPropagation()}>
            <div className="vs-modal-head">
              <h3>AI Provider Keys (Windows Credential Manager)</h3>
              <button
                type="button"
                className="vs-mini-btn"
                onClick={() => setShowAiModal(false)}
              >
                ✕
              </button>
            </div>
            <div className="vs-modal-body">
              <div className="vs-style-desc">
                Your API keys are stored encrypted inside Windows Credential Manager on your
                PC and invoked exclusively from the native Rust backend.
              </div>

              {/* Google Gemini */}
              <div className="vs-field-block">
                <div className="vs-label-row">
                  <span>Google Gemini API Key</span>
                  <span style={{ color: "#6ee7b7" }}>
                    {snap.bootstrap?.key_statuses.find((k) => k.provider === "gemini")
                      ?.masked_hint || "Not Configured"}
                  </span>
                </div>
                <div className="vs-color-row">
                  <input
                    type="password"
                    className="vs-input"
                    placeholder="AIzaSy..."
                    value={geminiKeyInput}
                    onChange={(e) => setGeminiKeyInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className="vs-primary-btn"
                    disabled={!geminiKeyInput.trim()}
                    onClick={() => {
                      void saveProviderApiKey("gemini", geminiKeyInput)
                      setGeminiKeyInput("")
                    }}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="vs-icon-btn"
                    onClick={() => void clearProviderApiKey("gemini")}
                  >
                    Clear
                  </button>
                </div>
              </div>

              {/* OpenRouter */}
              <div className="vs-field-block">
                <div className="vs-label-row">
                  <span>OpenRouter API Key</span>
                  <span style={{ color: "#6ee7b7" }}>
                    {snap.bootstrap?.key_statuses.find((k) => k.provider === "openrouter")
                      ?.masked_hint || "Not Configured"}
                  </span>
                </div>
                <div className="vs-color-row">
                  <input
                    type="password"
                    className="vs-input"
                    placeholder="sk-or-v1-..."
                    value={openrouterKeyInput}
                    onChange={(e) => setOpenrouterKeyInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className="vs-primary-btn"
                    disabled={!openrouterKeyInput.trim()}
                    onClick={() => {
                      void saveProviderApiKey("openrouter", openrouterKeyInput)
                      setOpenrouterKeyInput("")
                    }}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="vs-icon-btn"
                    onClick={() => void clearProviderApiKey("openrouter")}
                  >
                    Clear
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal 2: Export Engine (SVG / EPS / PDF) */}
      {showExportModal && (
        <div className="vs-modal-backdrop" onClick={() => setShowExportModal(false)}>
          <div className="vs-modal" onClick={(e) => e.stopPropagation()}>
            <div className="vs-modal-head">
              <h3>Export Native Vector Artwork</h3>
              <button
                type="button"
                className="vs-mini-btn"
                onClick={() => setShowExportModal(false)}
              >
                ✕
              </button>
            </div>
            <div className="vs-modal-body">
              <div className="vs-export-option">
                <div>
                  <div className="vs-style-name">Master Editable SVG (.svg)</div>
                  <div className="vs-style-desc">
                    Preserves true named Layers, object groups, live strokes, and gradients
                    for CorelDRAW, Adobe Illustrator & Inkscape.
                  </div>
                </div>
                <button
                  type="button"
                  className="vs-primary-btn"
                  onClick={() => {
                    setShowExportModal(false)
                    void exportCurrentScene("svg")
                  }}
                >
                  Export SVG
                </button>
              </div>

              <div className="vs-export-option" style={{ flexDirection: "column", alignItems: "stretch" }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center" }}>
                  <div>
                    <div className="vs-style-name">Encapsulated PostScript (.eps)</div>
                    <div className="vs-style-desc">
                      Choose Microstock Strict (2100pt, expanded outlines, closed paths, zero
                      transparency) or Standard Compatibility.
                    </div>
                  </div>
                  <button
                    type="button"
                    className="vs-primary-btn"
                    onClick={() => {
                      setShowExportModal(false)
                      void exportCurrentScene("eps", epsProfile)
                    }}
                  >
                    Export EPS
                  </button>
                </div>
                <select
                  className="vs-select"
                  value={epsProfile}
                  onChange={(e) => setEpsProfile(e.target.value as EpsProfile)}
                >
                  <option value="microstock-strict">
                    Microstock EPS-10 Strict (8-Step Curator · Min 2100 pt)
                  </option>
                  <option value="editable-compatibility">
                    Standard Compatibility EPS (Preserve Individual Objects)
                  </option>
                </select>
              </div>

              <div className="vs-export-option">
                <div>
                  <div className="vs-style-name">Native Vector PDF (.pdf)</div>
                  <div className="vs-style-desc">
                    High-precision vector PDF 1.4 interchange file with crisp curves and
                    fountain shadings.
                  </div>
                </div>
                <button
                  type="button"
                  className="vs-primary-btn"
                  onClick={() => {
                    setShowExportModal(false)
                    void exportCurrentScene("pdf")
                  }}
                >
                  Export PDF
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal 3: Vector Quality Control Report */}
      {showQcModal && snap.qc && (
        <div className="vs-modal-backdrop" onClick={() => setShowQcModal(false)}>
          <div className="vs-modal" onClick={(e) => e.stopPropagation()}>
            <div className="vs-modal-head">
              <h3>Vector Quality Control Report — {snap.qc.score}/100</h3>
              <button
                type="button"
                className="vs-mini-btn"
                onClick={() => setShowQcModal(false)}
              >
                ✕
              </button>
            </div>
            <div className="vs-modal-body">
              <div className="vs-style-name">{snap.qc.summary}</div>
              <div className="vs-prop-grid">
                <div className="vs-toggle-row">
                  <span>Layers</span>
                  <strong>{snap.qc.layer_count}</strong>
                </div>
                <div className="vs-toggle-row">
                  <span>Drawable Shapes</span>
                  <strong>{snap.qc.visible_shape_count}</strong>
                </div>
                <div className="vs-toggle-row">
                  <span>Bezier Nodes</span>
                  <strong>{snap.qc.total_node_count}</strong>
                </div>
                <div className="vs-toggle-row">
                  <span>Active Colors</span>
                  <strong>{snap.qc.palette_count}</strong>
                </div>
              </div>
              {snap.qc.issues.length === 0 ? (
                <div className="vs-style-desc" style={{ color: "#6ee7b7" }}>
                  Zero structural or curatorial warnings detected.
                </div>
              ) : (
                snap.qc.issues.map((iss, i) => (
                  <div key={`${iss.code}_${i}`} className="vs-style-card" style={{ cursor: "default" }}>
                    <div className="vs-style-head">
                      <span className="vs-style-name">{iss.code}</span>
                      <span className="vs-dim-badge">{iss.severity.toUpperCase()}</span>
                    </div>
                    <div className="vs-style-desc">{iss.message}</div>
                    <div className="vs-style-desc" style={{ color: "#cbd5e1" }}>
                      Tip: {iss.suggestion}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal 4: Expandable Custom Style Preset Creator */}
      {showCustomStyleModal && (
        <div className="vs-modal-backdrop" onClick={() => setShowCustomStyleModal(false)}>
          <div className="vs-modal" onClick={(e) => e.stopPropagation()}>
            <div className="vs-modal-head">
              <h3>Add Custom Style to Library</h3>
              <button
                type="button"
                className="vs-mini-btn"
                onClick={() => setShowCustomStyleModal(false)}
              >
                ✕
              </button>
            </div>
            <div className="vs-modal-body">
              <div className="vs-field-block">
                <div className="vs-label-row">
                  <span>Style Name</span>
                </div>
                <input
                  className="vs-input"
                  placeholder="e.g. Neon Cyberpunk Sticker"
                  value={customStyleName}
                  onChange={(e) => setCustomStyleName(e.target.value)}
                />
              </div>
              <div className="vs-field-block">
                <div className="vs-label-row">
                  <span>Short Description</span>
                </div>
                <input
                  className="vs-input"
                  placeholder="High-contrast dark outlines with electric cyan & magenta accents"
                  value={customStyleDesc}
                  onChange={(e) => setCustomStyleDesc(e.target.value)}
                />
              </div>
              <div className="vs-field-block">
                <div className="vs-label-row">
                  <span>Shape, Stroke & Shading Directives</span>
                </div>
                <textarea
                  className="vs-textarea"
                  placeholder="Use angular geometric bevels, 12px dark #09090B stroke, and glowing cyan/magenta rim highlights..."
                  value={customStyleDirectives}
                  onChange={(e) => setCustomStyleDirectives(e.target.value)}
                />
              </div>
              <div className="vs-field-block">
                <div className="vs-label-row">
                  <span>Palette Hex Colors (Comma Separated)</span>
                </div>
                <input
                  className="vs-input"
                  value={customStyleColors}
                  onChange={(e) => setCustomStyleColors(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="vs-primary-btn"
                disabled={!customStyleName.trim() || !customStyleDirectives.trim()}
                onClick={() => {
                  const palette = customStyleColors
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean)
                  void saveCustomStylePreset({
                    id: `custom_${Date.now()}`,
                    name: customStyleName.trim(),
                    category: "Custom",
                    description: customStyleDesc.trim() || "Custom user vector style",
                    shape_language: customStyleDirectives.trim(),
                    stroke_policy: "Defined by custom directives",
                    shading_technique: "Defined by custom directives",
                    recommended_palette:
                      palette.length > 0 ? palette : ["#0F172A", "#F97316", "#FFFFFF"],
                    prompt_directives: customStyleDirectives.trim(),
                    is_custom: true,
                  })
                  setCustomStyleName("")
                  setCustomStyleDesc("")
                  setCustomStyleDirectives("")
                  setShowCustomStyleModal(false)
                }}
              >
                Save Style Preset
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
