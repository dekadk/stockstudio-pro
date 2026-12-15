// =============================================================================
// StockStudio Pro — Persistent Motion Studio v2 Workspace Session Store
//
// Preserves Theme/Keyword, Style selection, Version History (`v1`, `v2`, ...),
// Reference Assets, Frame Annotations (`pin`, `box`, `pencil`), and Output Folder
// across view switches (such as jumping to Free Web AI Accounts and back).
// =============================================================================

import type {
  MotionAnnotationNote,
  MotionAnnotationTool,
  MotionBackdropMode,
  MotionCutVersion,
  MotionDimension,
  MotionExportFormat,
  MotionParamValues,
  MotionProjectConfig,
  MotionRefAsset,
} from "./types"

export type MotionAiMode = "web_account" | "api_key"

export interface PersistedMotionSession {
  themePrompt: string
  styleId: string
  versions: MotionCutVersion[]
  activeVersionId: string | null
  compareVersionId: string | null
  dimension: MotionDimension
  config: MotionProjectConfig
  codeDraft: string
  activeCode: string
  paramValues: MotionParamValues
  refAssets: MotionRefAsset[]
  outputDir: string
  exportFormat: MotionExportFormat
  supersample: boolean
  backdropMode: MotionBackdropMode
  aiMode: MotionAiMode
  selectedProvider: string
  selectedModel: string
  selectedWebAccountId: string
  annotatorTool: MotionAnnotationTool
  revisionNotes: MotionAnnotationNote[]
  pendingClipboardAutoApply: boolean
  bridgePromptText: string
  bridgeImageDataUrl: string | null
  bridgeImageLabel: string
}

let sessionSnapshot: PersistedMotionSession = {
  themePrompt: "",
  styleId: "auto",
  versions: [],
  activeVersionId: null,
  compareVersionId: null,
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
  refAssets: [],
  outputDir: "",
  exportFormat: "mp4",
  supersample: true,
  backdropMode: "dark",
  aiMode: "web_account",
  selectedProvider: "Gemini",
  selectedModel: "gemini-2.5-flash",
  selectedWebAccountId: "",
  annotatorTool: "none",
  revisionNotes: [],
  pendingClipboardAutoApply: false,
  bridgePromptText: "",
  bridgeImageDataUrl: null,
  bridgeImageLabel: "",
}

export function getMotionSession(): PersistedMotionSession {
  return sessionSnapshot
}

export function patchMotionSession(patch: Partial<PersistedMotionSession>) {
  sessionSnapshot = { ...sessionSnapshot, ...patch }
}
