// =============================================================================
// StockStudio Pro — Centralized Studio Tool Registry (Dynamic + Offline Defaults)
//
// Built-in defaults are used as fallback before first sync or when offline.
// Live tool definitions (URL, name, badge, ON/OFF, newly added tools) are synced
// from the StockStudio Pro License API (`GET /v1/tools`) managed via License Manager.
// =============================================================================

export type ToolLaunchMode = "google-flow-webview" | "external-browser"

export type StudioToolId = string

export type StudioToolIconId =
  | "background"
  | "mascot"
  | "pattern"
  | "tag"
  | "sparkles"
  | "wand"
  | "palette"
  | "layers"
  | "camera"
  | "video"
  | "type"
  | "grid"
  | "bot"
  | "rocket"
  | "folder"
  | "wrench"
  | "brush"
  | "pen"
  | "scissors"
  | "eraser"
  | "crop"
  | "maximize"
  | "box"
  | "shapes"
  | "sticker"
  | "frame"
  | "shirt"
  | "gift"
  | "leaf"
  | "flame"
  | "star"
  | "heart"
  | "crown"
  | "zap"
  | "cpu"
  | "brain"
  | "file-text"
  | "table"
  | "music"
  | "globe"

export interface StudioToolDefinition {
  id: StudioToolId
  name: string
  category: string
  description: string
  url: string
  launchMode: ToolLaunchMode
  badge: string
  icon?: StudioToolIconId
  enabled?: boolean
  sortOrder?: number
  thumbnails?: string[]
  youtubeUrl?: string | null
  youtubeVideoId?: string | null
  helpDescription?: string
}

export interface RemoteStudioToolPayload {
  id: string
  name: string
  category: string
  description: string
  url: string
  badge: string
  icon?: string
  enabled?: boolean
  sort_order?: number
  thumbnails?: string[]
  youtube_url?: string | null
  help_description?: string
}

export const STUDIO_TOOLS: readonly StudioToolDefinition[] = [
  {
    id: "background",
    name: "Background",
    category: "Google Flow Tool",
    description: "Generate clean microstock-ready backgrounds directly inside Google Flow.",
    url: "https://flow.google.com/shared/tool/91cce113-c49e-4021-81f3-0e2f3d2035c0",
    launchMode: "google-flow-webview",
    badge: "FLOW",
    enabled: true,
    sortOrder: 10,
  },
  {
    id: "mascot",
    name: "Mascot",
    category: "Google Flow Tool",
    description: "Design consistent character and mascot illustrations with Google Flow.",
    url: "https://flow.google.com/shared/tool/26646271-d332-4385-b06d-a6f2758e9c54",
    launchMode: "google-flow-webview",
    badge: "FLOW",
    enabled: true,
    sortOrder: 20,
  },
  {
    id: "pattern",
    name: "Pattern",
    category: "Google Flow Tool",
    description: "Create seamless repeating patterns and surface designs in Google Flow.",
    url: "https://flow.google.com/shared/tool/a3c286ba-7b8a-4b03-ac29-02bcc12d2281",
    launchMode: "google-flow-webview",
    badge: "FLOW",
    enabled: true,
    sortOrder: 30,
  },
] as const

export const BACKGROUND_TOOL: StudioToolDefinition = STUDIO_TOOLS[0]
export const MASCOT_TOOL: StudioToolDefinition = STUDIO_TOOLS[1]
export const PATTERN_TOOL: StudioToolDefinition = STUDIO_TOOLS[2]

const VALID_TOOL_ICONS = new Set<StudioToolIconId>([
  "background",
  "mascot",
  "pattern",
  "tag",
  "sparkles",
  "wand",
  "palette",
  "layers",
  "camera",
  "video",
  "type",
  "grid",
  "bot",
  "rocket",
  "folder",
  "wrench",
  "brush",
  "pen",
  "scissors",
  "eraser",
  "crop",
  "maximize",
  "box",
  "shapes",
  "sticker",
  "frame",
  "shirt",
  "gift",
  "leaf",
  "flame",
  "star",
  "heart",
  "crown",
  "zap",
  "cpu",
  "brain",
  "file-text",
  "table",
  "music",
  "globe",
])

function resolveToolIcon(id: string, badge: string, rawIcon?: string): StudioToolIconId {
  const normalized = (rawIcon || "").trim().toLowerCase() as StudioToolIconId
  if (VALID_TOOL_ICONS.has(normalized)) return normalized
  if (id === "background") return "background"
  if (id === "mascot") return "mascot"
  if (id === "pattern") return "pattern"
  if (id === "aio-metadata") return "tag"
  if (badge === "GEMINI") return "sparkles"
  return "wand"
}

const ALLOWED_YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
])
const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/
const MAX_TOOL_THUMBNAILS = 3
const MAX_TOOL_THUMBNAIL_LEN = 250_000
const THUMBNAIL_PREFIXES = [
  "data:image/webp;base64,",
  "data:image/jpeg;base64,",
  "data:image/jpg;base64,",
]

export function extractYoutubeVideoId(raw?: string | null): string | null {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null
  if (parsed.username || parsed.password) return null
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "")
  if (!ALLOWED_YOUTUBE_HOSTS.has(host)) return null
  const segments = parsed.pathname.split("/").filter(Boolean)
  let candidate: string | null = null
  if (host === "youtu.be") {
    candidate = segments[0] ?? null
  } else if (parsed.pathname === "/watch" || parsed.pathname === "/watch/") {
    candidate = parsed.searchParams.get("v")
  } else if (
    segments.length >= 2 &&
    ["embed", "shorts", "live", "v"].includes(segments[0].toLowerCase())
  ) {
    candidate = segments[1] ?? null
  }
  return candidate && YOUTUBE_VIDEO_ID_RE.test(candidate) ? candidate : null
}

function sanitizeToolThumbnails(raw?: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== "string") continue
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > MAX_TOOL_THUMBNAIL_LEN) continue
    const lower = trimmed.toLowerCase()
    if (THUMBNAIL_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
      out.push(trimmed)
      if (out.length >= MAX_TOOL_THUMBNAILS) break
    }
  }
  return out
}

export function normalizeRemoteStudioTools(
  remote: RemoteStudioToolPayload[]
): StudioToolDefinition[] {
  return remote
    .filter(
      (item) =>
        item &&
        item.enabled !== false &&
        Boolean(item.id?.trim()) &&
        Boolean(item.url?.trim()) &&
        item.id.trim().toLowerCase() !== "aio-metadata" &&
        !item.category?.toLowerCase().includes("metadata")
    )
    .map((item) => {
      const id = item.id.trim().toLowerCase()
      const badge = (item.badge?.trim() || "FLOW").toUpperCase()
      const youtubeVideoId = extractYoutubeVideoId(item.youtube_url)
      return {
        id,
        name: item.name.trim(),
        category: item.category?.trim() || "Studio Tool",
        description: item.description?.trim() || "",
        url: item.url.trim(),
        launchMode: "google-flow-webview" as const,
        badge,
        icon: resolveToolIcon(id, badge, item.icon),
        enabled: true,
        sortOrder: typeof item.sort_order === "number" ? item.sort_order : 100,
        thumbnails: sanitizeToolThumbnails(item.thumbnails),
        youtubeUrl: youtubeVideoId ? item.youtube_url?.trim() ?? null : null,
        youtubeVideoId,
        helpDescription: item.help_description?.trim() || "",
      }
    })
    .sort((a, b) => (a.sortOrder ?? 100) - (b.sortOrder ?? 100))
}

export function getStudioToolById(
  id: StudioToolId,
  tools: readonly StudioToolDefinition[] = STUDIO_TOOLS
): StudioToolDefinition | undefined {
  return tools.find((tool) => tool.id === id)
}
