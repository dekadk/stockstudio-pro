// =============================================================================
// StockStudio Pro — Extensible Motion Studio Hub Cards Registry
//
// Add future Motion Studio cards (e.g. Kinetic Typography, Audio Visualizer,
// Lottie UI) directly to `MOTION_STUDIO_HUB_CARDS`.
// =============================================================================

export type MotionHubCardId = "3d-style" | "2d-style"

export interface MotionHubCardDefinition {
  id: MotionHubCardId
  badge: string
  name: string
  description: string
  cta: string
  iconKind: "cube-3d" | "layers-2d"
}

export const CPP_3D_STYLES_ATLAS_URL = "https://cpp-3d-styles.petergostev.chatgpt.site/"

export const MOTION_STUDIO_HUB_CARDS: readonly MotionHubCardDefinition[] = [
  {
    id: "3d-style",
    badge: "630 STYLES · ATLAS",
    name: "3D Style",
    description:
      "Explore 630 interactive 3D animation styles (Globe, Bubbles & Drift Atlas) and generate 4K procedural 3D scenes with AI.",
    cta: "Open 3D Style →",
    iconKind: "cube-3d",
  },
  {
    id: "2d-style",
    badge: "FLAT & ALPHA",
    name: "2D Style",
    description:
      "Create flat vector icons, transparent Alpha stickers, lower-thirds, corporate infographics, and seamless 2D motion loops.",
    cta: "Open 2D Style →",
    iconKind: "layers-2d",
  },
]
