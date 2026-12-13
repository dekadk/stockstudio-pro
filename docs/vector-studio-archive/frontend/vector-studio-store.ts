// =============================================================================
// Original Vector Studio — Persistent Reactive Workspace Store + Undo/Redo
// =============================================================================
// Persists active vector scene, selection, Undo/Redo stack, and background AI
// generation progress across StockStudio Pro navigation views.

import { useSyncExternalStore } from "react"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import type {
  AiModelPreset,
  AiProviderId,
  AiWorkspacePreferences,
  BBox,
  CompiledScenePayload,
  EpsProfile,
  ExportFormat,
  ExportResult,
  ProviderKeyStatus,
  SavedVectorProject,
  SavedVectorProjectMeta,
  SceneIrDocument,
  SceneLayer,
  SceneObject,
  VectorArchetype,
  VectorQcReport,
  VectorStudioBootstrap,
  VectorStylePreset,
} from "../types/vector-studio"

const MAX_UNDO_STEPS = 30

export interface VectorStudioSnapshot {
  initialized: boolean
  bootstrap: VectorStudioBootstrap | null
  projectId: string | null
  prompt: string
  archetype: VectorArchetype
  styleId: string
  aspectRatio: "1:1" | "16:9" | "9:16" | "4:3"
  provider: AiProviderId
  geminiModel: string
  openrouterModel: string
  visionRefine: boolean
  running: boolean
  stageText: string
  progressPercent: number
  lastError: string | null
  lastStatusNote: string | null
  scene: SceneIrDocument | null
  interactiveSvg: string
  objectBounds: Record<string, BBox>
  qc: VectorQcReport | null
  selectedLayerId: string | null
  selectedObjectId: string | null
  undoStack: SceneIrDocument[]
  redoStack: SceneIrDocument[]
  recentProjects: SavedVectorProjectMeta[]
}

const ASPECT_DIMENSIONS: Record<VectorStudioSnapshot["aspectRatio"], { width: number; height: number }> = {
  "1:1": { width: 1024, height: 1024 },
  "16:9": { width: 1408, height: 792 },
  "9:16": { width: 792, height: 1408 },
  "4:3": { width: 1200, height: 900 },
}

let state: VectorStudioSnapshot = {
  initialized: false,
  bootstrap: null,
  projectId: null,
  prompt: "",
  archetype: "mascot",
  styleId: "bold-mascot",
  aspectRatio: "1:1",
  provider: "gemini",
  geminiModel: "gemini-3.1-pro-preview",
  openrouterModel: "deepseek/deepseek-v4.1-flash",
  visionRefine: true,
  running: false,
  stageText: "",
  progressPercent: 0,
  lastError: null,
  lastStatusNote: null,
  scene: null,
  interactiveSvg: "",
  objectBounds: {},
  qc: null,
  selectedLayerId: null,
  selectedObjectId: null,
  undoStack: [],
  redoStack: [],
  recentProjects: [],
}

const listeners = new Set<() => void>()
let listenersBound = false

function emit() {
  listeners.forEach((fn) => fn())
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

function getSnapshot(): VectorStudioSnapshot {
  return state
}

export function useVectorStudio(): VectorStudioSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function getDimensionsForAspect(aspect: VectorStudioSnapshot["aspectRatio"]) {
  return ASPECT_DIMENSIONS[aspect] || ASPECT_DIMENSIONS["1:1"]
}

export async function initVectorStudioListeners(): Promise<void> {
  if (listenersBound) return
  listenersBound = true

  await listen<{ stage: string; percent: number }>(
    "stockstudio-vector-studio-progress",
    (ev) => {
      state = {
        ...state,
        running: true,
        stageText: ev.payload.stage,
        progressPercent: ev.payload.percent,
        lastError: null,
      }
      emit()
    }
  )

  await listen<{
    ok: boolean
    cancelled: boolean
    error: string | null
    project_id: string | null
    prompt: string | null
    compiled: CompiledScenePayload | null
    recent_projects: SavedVectorProjectMeta[]
  }>("stockstudio-vector-studio-done", (ev) => {
    const p = ev.payload
    if (p.ok && p.compiled) {
      const nextUndo = state.scene
        ? [...state.undoStack.slice(-(MAX_UNDO_STEPS - 1)), state.scene]
        : state.undoStack
      const firstLayer = p.compiled.scene.layers[0]?.id ?? null
      state = {
        ...state,
        running: false,
        stageText: "",
        progressPercent: 100,
        lastError: null,
        lastStatusNote: `Artwork ready — ${p.compiled.qc.summary}`,
        projectId: p.project_id ?? state.projectId,
        scene: p.compiled.scene,
        interactiveSvg: p.compiled.interactive_svg,
        objectBounds: p.compiled.object_bounds,
        qc: p.compiled.qc,
        selectedLayerId: firstLayer,
        selectedObjectId: null,
        undoStack: nextUndo,
        redoStack: [],
        recentProjects: p.recent_projects,
      }
    } else {
      state = {
        ...state,
        running: false,
        stageText: "",
        progressPercent: 0,
        lastError: p.cancelled ? null : p.error || "Vector generation failed.",
        lastStatusNote: p.cancelled ? "Generation cancelled." : null,
        recentProjects: p.recent_projects.length > 0 ? p.recent_projects : state.recentProjects,
      }
    }
    emit()
  })
}

export async function ensureVectorStudioBootstrap(): Promise<void> {
  if (state.initialized && state.bootstrap) return
  try {
    const boot = await invoke<VectorStudioBootstrap>("get_vector_studio_bootstrap")
    const prefs = boot.preferences
    state = {
      ...state,
      initialized: true,
      bootstrap: boot,
      provider: (prefs.active_provider as AiProviderId) || "gemini",
      geminiModel: prefs.gemini_model || "gemini-3.1-pro-preview",
      openrouterModel: prefs.openrouter_model || "deepseek/deepseek-v4.1-flash",
      visionRefine: prefs.auto_vision_refine ?? true,
      recentProjects: boot.recent_projects,
    }
    emit()

    // Auto-discover live available models in the background
    void refreshProviderModels("openrouter", true)
    if (boot.key_statuses.find((k) => k.provider === "gemini")?.configured) {
      void refreshProviderModels("gemini", true)
    }

    // Load default constructive starter template if workspace has no active document yet
    if (!state.scene) {
      await loadStarterTemplate("kitsune-mascot", false)
    }
  } catch (err) {
    state = {
      ...state,
      initialized: true,
      lastError: String(err),
    }
    emit()
  }
}

export function updateVectorStudioDraft(patch: Partial<Pick<
  VectorStudioSnapshot,
  | "prompt"
  | "archetype"
  | "styleId"
  | "aspectRatio"
  | "provider"
  | "geminiModel"
  | "openrouterModel"
  | "visionRefine"
  | "selectedLayerId"
  | "selectedObjectId"
  | "lastError"
  | "lastStatusNote"
>>) {
  state = { ...state, ...patch }
  emit()

  if (
    patch.provider !== undefined ||
    patch.geminiModel !== undefined ||
    patch.openrouterModel !== undefined ||
    patch.visionRefine !== undefined
  ) {
    const prefs: AiWorkspacePreferences = {
      active_provider: state.provider,
      gemini_model: state.geminiModel,
      openrouter_model: state.openrouterModel,
      auto_vision_refine: state.visionRefine,
    }
    void invoke("save_vector_studio_preferences", { preferences: prefs }).catch(() => {})
  }
}

export async function refreshProviderModels(
  provider: AiProviderId,
  silent = false
): Promise<void> {
  try {
    const liveModels = await invoke<AiModelPreset[]>("refresh_vector_studio_models", {
      provider,
    })
    if (state.bootstrap && liveModels.length > 0) {
      const otherModels = state.bootstrap.models.filter((m) => m.provider !== provider)
      const merged = [...otherModels, ...liveModels]
      const patch: Partial<VectorStudioSnapshot> = {
        bootstrap: { ...state.bootstrap, models: merged },
      }
      if (
        provider === "gemini" &&
        !liveModels.some((m) => m.id === state.geminiModel)
      ) {
        patch.geminiModel = liveModels[0].id
      }
      if (!silent) {
        patch.lastStatusNote = `Loaded ${liveModels.length} live models from ${
          provider === "openrouter" ? "OpenRouter" : "Google Gemini"
        }.`
      }
      state = { ...state, ...patch }
      emit()
    }
  } catch (err) {
    if (!silent) {
      state = { ...state, lastError: String(err) }
      emit()
    }
  }
}

export async function saveProviderApiKey(
  provider: AiProviderId,
  apiKey: string
): Promise<ProviderKeyStatus> {
  const status = await invoke<ProviderKeyStatus>("save_vector_studio_api_key", {
    provider,
    apiKey,
  })
  if (state.bootstrap) {
    const nextStatuses = state.bootstrap.key_statuses.map((k) =>
      k.provider === provider ? status : k
    )
    state = {
      ...state,
      bootstrap: { ...state.bootstrap, key_statuses: nextStatuses },
      lastStatusNote: `${provider === "openrouter" ? "OpenRouter" : "Gemini"} API key saved securely to Windows Credential Manager.`,
      lastError: null,
    }
    emit()
    void refreshProviderModels(provider, true)
  }
  return status
}

export async function clearProviderApiKey(provider: AiProviderId): Promise<void> {
  const status = await invoke<ProviderKeyStatus>("clear_vector_studio_api_key", { provider })
  if (state.bootstrap) {
    const nextStatuses = state.bootstrap.key_statuses.map((k) =>
      k.provider === provider ? status : k
    )
    state = {
      ...state,
      bootstrap: { ...state.bootstrap, key_statuses: nextStatuses },
      lastStatusNote: `${provider === "openrouter" ? "OpenRouter" : "Gemini"} API key removed.`,
    }
    emit()
  }
}

export async function saveCustomStylePreset(preset: VectorStylePreset): Promise<void> {
  const styles = await invoke<VectorStylePreset[]>("save_vector_studio_custom_style", {
    preset,
  })
  if (state.bootstrap) {
    state = {
      ...state,
      styleId: preset.id,
      bootstrap: { ...state.bootstrap, styles },
      lastStatusNote: `Custom style '${preset.name}' added to Style Library.`,
    }
    emit()
  }
}

export async function loadStarterTemplate(
  templateId: string,
  recordUndo = true
): Promise<void> {
  const compiled = await invoke<CompiledScenePayload>("load_vector_starter_template", {
    templateId,
  })
  const undoStack =
    recordUndo && state.scene
      ? [...state.undoStack.slice(-(MAX_UNDO_STEPS - 1)), state.scene]
      : state.undoStack
  state = {
    ...state,
    projectId: null,
    archetype: compiled.scene.document.archetype,
    styleId: compiled.scene.document.style_id,
    scene: compiled.scene,
    interactiveSvg: compiled.interactive_svg,
    objectBounds: compiled.object_bounds,
    qc: compiled.qc,
    selectedLayerId: compiled.scene.layers[0]?.id ?? null,
    selectedObjectId: null,
    undoStack,
    redoStack: [],
    lastError: null,
    lastStatusNote: `Loaded native vector template: ${compiled.scene.document.title}`,
  }
  emit()
}

export async function commitSceneMutation(
  nextScene: SceneIrDocument,
  pushUndo = true
): Promise<void> {
  const prevScene = state.scene
  const compiled = await invoke<CompiledScenePayload>("compile_vector_scene_ir", {
    scene: nextScene,
  })
  const undoStack =
    pushUndo && prevScene
      ? [...state.undoStack.slice(-(MAX_UNDO_STEPS - 1)), prevScene]
      : state.undoStack

  state = {
    ...state,
    scene: compiled.scene,
    interactiveSvg: compiled.interactive_svg,
    objectBounds: compiled.object_bounds,
    qc: compiled.qc,
    undoStack,
    redoStack: pushUndo ? [] : state.redoStack,
    lastError: null,
  }
  emit()
}

export async function undoVectorScene(): Promise<void> {
  if (state.undoStack.length === 0 || !state.scene) return
  const previous = state.undoStack[state.undoStack.length - 1]
  const nextUndo = state.undoStack.slice(0, -1)
  const nextRedo = [...state.redoStack, state.scene]
  const compiled = await invoke<CompiledScenePayload>("compile_vector_scene_ir", {
    scene: previous,
  })
  state = {
    ...state,
    scene: compiled.scene,
    interactiveSvg: compiled.interactive_svg,
    objectBounds: compiled.object_bounds,
    qc: compiled.qc,
    undoStack: nextUndo,
    redoStack: nextRedo,
  }
  emit()
}

export async function redoVectorScene(): Promise<void> {
  if (state.redoStack.length === 0 || !state.scene) return
  const next = state.redoStack[state.redoStack.length - 1]
  const nextRedo = state.redoStack.slice(0, -1)
  const nextUndo = [...state.undoStack.slice(-(MAX_UNDO_STEPS - 1)), state.scene]
  const compiled = await invoke<CompiledScenePayload>("compile_vector_scene_ir", {
    scene: next,
  })
  state = {
    ...state,
    scene: compiled.scene,
    interactiveSvg: compiled.interactive_svg,
    objectBounds: compiled.object_bounds,
    qc: compiled.qc,
    undoStack: nextUndo,
    redoStack: nextRedo,
  }
  emit()
}

export async function triggerVectorGeneration(): Promise<void> {
  const activeModel =
    state.provider === "openrouter" ? state.openrouterModel : state.geminiModel
  const { width, height } = getDimensionsForAspect(state.aspectRatio)
  state = {
    ...state,
    running: true,
    stageText: "Preparing constructive design request...",
    progressPercent: 4,
    lastError: null,
    lastStatusNote: null,
  }
  emit()

  try {
    await invoke("start_vector_studio_generation", {
      request: {
        prompt: state.prompt,
        provider: state.provider,
        model: activeModel,
        archetype: state.archetype,
        style_id: state.styleId,
        width,
        height,
        vision_refine: state.visionRefine,
        project_id: null,
      },
    })
  } catch (err) {
    state = {
      ...state,
      running: false,
      stageText: "",
      progressPercent: 0,
      lastError: String(err),
    }
    emit()
  }
}

export async function triggerSelectiveAiEdit(
  instruction: string,
  targetId: string | null
): Promise<void> {
  if (!state.scene) return
  const activeModel =
    state.provider === "openrouter" ? state.openrouterModel : state.geminiModel
  state = {
    ...state,
    running: true,
    stageText: "Applying AI vector modification...",
    progressPercent: 15,
    lastError: null,
  }
  emit()

  try {
    await invoke("start_vector_studio_selective_edit", {
      request: {
        instruction,
        provider: state.provider,
        model: activeModel,
        scene: state.scene,
        target_id: targetId,
        project_id: state.projectId,
      },
    })
  } catch (err) {
    state = {
      ...state,
      running: false,
      stageText: "",
      progressPercent: 0,
      lastError: String(err),
    }
    emit()
  }
}

export async function cancelActiveVectorJob(): Promise<void> {
  await invoke("cancel_vector_studio_job")
}

export async function saveCurrentProjectManual(): Promise<void> {
  if (!state.scene) return
  const activeModel =
    state.provider === "openrouter" ? state.openrouterModel : state.geminiModel
  const saved = await invoke<SavedVectorProject>("save_vector_studio_project", {
    projectId: state.projectId,
    prompt: state.prompt || state.scene.document.title,
    provider: state.provider,
    model: activeModel,
    scene: state.scene,
  })
  const boot = await invoke<VectorStudioBootstrap>("get_vector_studio_bootstrap")
  state = {
    ...state,
    projectId: saved.meta.id,
    recentProjects: boot.recent_projects,
    lastStatusNote: `Saved project '${saved.meta.title}'.`,
  }
  emit()
}

export async function openSavedProject(projectId: string): Promise<void> {
  const [saved, compiled] = await invoke<[SavedVectorProject, CompiledScenePayload]>(
    "open_vector_studio_project",
    { projectId }
  )
  state = {
    ...state,
    projectId: saved.meta.id,
    prompt: saved.meta.prompt,
    archetype: compiled.scene.document.archetype,
    styleId: compiled.scene.document.style_id,
    scene: compiled.scene,
    interactiveSvg: compiled.interactive_svg,
    objectBounds: compiled.object_bounds,
    qc: compiled.qc,
    selectedLayerId: compiled.scene.layers[0]?.id ?? null,
    selectedObjectId: null,
    undoStack: [],
    redoStack: [],
    lastError: null,
    lastStatusNote: `Opened '${saved.meta.title}'.`,
  }
  emit()
}

export async function removeSavedProject(projectId: string): Promise<void> {
  const recentProjects = await invoke<SavedVectorProjectMeta[]>(
    "delete_vector_studio_project",
    { projectId }
  )
  state = {
    ...state,
    projectId: state.projectId === projectId ? null : state.projectId,
    recentProjects,
  }
  emit()
}

export async function exportCurrentScene(
  format: ExportFormat,
  epsProfile: EpsProfile = "microstock-strict"
): Promise<ExportResult | null> {
  if (!state.scene) return null
  try {
    const res = await invoke<ExportResult>("export_vector_studio_document", {
      request: {
        scene: state.scene,
        format,
        eps_profile: epsProfile,
        output_path: null,
      },
    })
    state = {
      ...state,
      lastStatusNote: `${res.details} → ${res.output_path}`,
      lastError: null,
    }
    emit()
    return res
  } catch (err) {
    const msg = String(err)
    if (msg.includes("EXPORT_CANCELLED")) {
      return null
    }
    state = { ...state, lastError: msg }
    emit()
    return null
  }
}

// =============================================================================
// Tree Lookup & Mutation Helpers for Layer & Object Manager
// =============================================================================

export function findObjectAndLayer(
  scene: SceneIrDocument | null,
  objectId: string | null
): { layer: SceneLayer; object: SceneObject } | null {
  if (!scene || !objectId) return null
  function searchList(list: SceneObject[]): SceneObject | null {
    for (const item of list) {
      if (item.id === objectId) return item
      if (item.children) {
        const found = searchList(item.children)
        if (found) return found
      }
    }
    return null
  }
  for (const layer of scene.layers) {
    const found = searchList(layer.objects)
    if (found) return { layer, object: found }
  }
  return null
}

export function updateObjectInScene(
  scene: SceneIrDocument,
  objectId: string,
  updater: (obj: SceneObject) => SceneObject
): SceneIrDocument {
  function mapList(list: SceneObject[]): SceneObject[] {
    return list.map((item) => {
      if (item.id === objectId) {
        return updater({ ...item })
      }
      if (item.children) {
        return { ...item, children: mapList(item.children) }
      }
      return item
    })
  }
  return {
    ...scene,
    layers: scene.layers.map((l) => ({
      ...l,
      objects: mapList(l.objects),
    })),
  }
}

export function deleteObjectFromScene(
  scene: SceneIrDocument,
  objectId: string
): SceneIrDocument {
  function filterList(list: SceneObject[]): SceneObject[] {
    return list
      .filter((item) => item.id !== objectId)
      .map((item) =>
        item.children ? { ...item, children: filterList(item.children) } : item
      )
  }
  return {
    ...scene,
    layers: scene.layers.map((l) => ({
      ...l,
      objects: filterList(l.objects),
    })),
  }
}
