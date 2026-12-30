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
  MotionLayerOverridesMap,
  MotionParamValues,
  MotionProjectConfig,
  MotionRefAsset,
  MotionRefAssetMode,
} from "./types"

export interface PersistedMotionSession {
  projectId: string | null
  projectTitle: string
  projectIsCustomTitle: boolean
  projectPinned: boolean
  projectCreatedAt: number
  projectExportedAt: number | null
  projectLastExportedVersionId: string | null
  projectLastExportPath: string | null
  projectThumbnailDataUrl: string | null
  hydratedFromIndexedDb: boolean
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
  layerOverrides: MotionLayerOverridesMap
  layerOrder: string[]
  refAssets: MotionRefAsset[]
  refAssetMode: MotionRefAssetMode
  outputDir: string
  exportFormat: MotionExportFormat
  supersample: boolean
  backdropMode: MotionBackdropMode
  selectedWebAccountId: string
  annotatorTool: MotionAnnotationTool
  revisionNotes: MotionAnnotationNote[]
  pendingClipboardAutoApply: boolean
  bridgePromptText: string
  bridgeImageDataUrl: string | null
  bridgeImageLabel: string
}

let sessionSnapshot: PersistedMotionSession = {
  projectId: null,
  projectTitle: "",
  projectIsCustomTitle: false,
  projectPinned: false,
  projectCreatedAt: 0,
  projectExportedAt: null,
  projectLastExportedVersionId: null,
  projectLastExportPath: null,
  projectThumbnailDataUrl: null,
  hydratedFromIndexedDb: false,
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
    durationSec: 10,
    seamlessLoop: true,
    transparentBg: false,
  },
  codeDraft: "",
  activeCode: "",
  paramValues: {},
  layerOverrides: {},
  layerOrder: [],
  refAssets: [],
  refAssetMode: "animate_artwork",
  outputDir: "",
  exportFormat: "mp4",
  supersample: true,
  backdropMode: "dark",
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
