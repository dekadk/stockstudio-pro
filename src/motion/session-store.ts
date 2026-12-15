// =============================================================================
// StockStudio Pro — Persistent Motion Studio Workspace Session Store
//
// Preserves active preset, scene code, parameters, AI prompt, reference image,
// and frame revision notes when jumping between Motion Studio and Web Accounts
// (ChatGPT / Claude / Gemini Web Co-Pilot Bridge) or other sidebar tools.
// =============================================================================

import type { MotionHubCardId } from "./hub-cards"
import type {
  Cpp3dStyleRecipe,
  MotionAnnotationNote,
  MotionCharacterPreset,
  MotionDimension,
  MotionExportFormat,
  MotionParamValues,
  MotionProjectConfig,
} from "./types"

export type MotionAiMode = "api_key" | "web_account"
export type ThreeDSubView = "atlas" | "templates"

export interface PersistedCatalogRecipeDetail {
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

export interface PersistedCatalogEntry {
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
  recipe?: PersistedCatalogRecipeDetail
}

export interface PersistedMotionSession {
  selectedCatalogEntry: PersistedCatalogEntry | null
  atlasRecipeOverride: Cpp3dStyleRecipe | null
  activeHubCard: MotionHubCardId | null
  threeDSubView: ThreeDSubView
  activePreset: MotionCharacterPreset | null
  dimension: MotionDimension
  config: MotionProjectConfig
  codeDraft: string
  activeCode: string
  paramValues: MotionParamValues
  refImageDataUrl: string | null
  refImageName: string
  exportFormat: MotionExportFormat
  aiMode: MotionAiMode
  aiPrompt: string
  selectedProvider: string
  selectedModel: string
  selectedWebAccountId: string
  revisionNotes: MotionAnnotationNote[]
  pendingClipboardAutoApply: boolean
}

let sessionSnapshot: PersistedMotionSession = {
  selectedCatalogEntry: null,
  atlasRecipeOverride: null,
  activeHubCard: null,
  threeDSubView: "atlas",
  activePreset: null,
  dimension: "2d",
  config: {
    aspect: "16:9",
    resolution: "1080p",
    fps: 30,
    durationSec: 6,
    seamlessLoop: true,
    transparentBg: false,
  },
  codeDraft: "",
  activeCode: "",
  paramValues: {},
  refImageDataUrl: null,
  refImageName: "",
  exportFormat: "mp4",
  aiMode: "web_account",
  aiPrompt: "",
  selectedProvider: "Gemini",
  selectedModel: "gemini-2.5-flash",
  selectedWebAccountId: "",
  revisionNotes: [],
  pendingClipboardAutoApply: false,
}

export function getMotionSession(): PersistedMotionSession {
  return sessionSnapshot
}

export function patchMotionSession(patch: Partial<PersistedMotionSession>) {
  sessionSnapshot = { ...sessionSnapshot, ...patch }
}
