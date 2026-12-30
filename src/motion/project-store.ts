// =============================================================================
// StockStudio Pro — Local IndexedDB Motion Project Store
//
// Auto-saves complete Motion Studio workspaces (code, cut versions, params,
// timeline layer overrides/order, ref assets, revision notes, & thumbnail)
// 100% locally with zero server traffic and automatic pruning of old unpinned
// projects beyond MAX_AUTO_UNPINNED_PROJECTS.
// =============================================================================

import type {
  MotionAnnotationNote,
  MotionCutVersion,
  MotionDimension,
  MotionLayerOverridesMap,
  MotionParamValues,
  MotionProjectConfig,
  MotionRefAsset,
  MotionRefAssetMode,
} from "./types"

const DB_NAME = "stockstudio_motion_projects_v1"
const DB_VERSION = 1
const STORE_PROJECTS = "projects"
const STORE_META = "meta"
const META_LAST_ACTIVE_KEY = "lastActiveProjectId"

export const MAX_AUTO_UNPINNED_PROJECTS = 45

export interface MotionSavedProject {
  id: string
  title: string
  isCustomTitle: boolean
  pinned: boolean
  createdAt: number
  updatedAt: number
  exportedAt: number | null
  lastExportedVersionId: string | null
  lastExportPath: string | null
  thumbnailDataUrl: string | null
  themePrompt: string
  styleId: string
  dimension: MotionDimension
  config: MotionProjectConfig
  versions: MotionCutVersion[]
  activeVersionId: string | null
  activeCode: string
  codeDraft: string
  paramValues: MotionParamValues
  layerOverrides: MotionLayerOverridesMap
  layerOrder: string[]
  refAssets: MotionRefAsset[]
  refAssetMode: MotionRefAssetMode
  revisionNotes: MotionAnnotationNote[]
}

// In-memory fallback if IndexedDB is unavailable in the runtime environment
const memoryProjects = new Map<string, MotionSavedProject>()
let memoryLastActiveId: string | null = null
let dbPromise: Promise<IDBDatabase | null> | null = null

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null)
  }
  if (dbPromise) return dbPromise

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
          db.createObjectStore(STORE_PROJECTS, { keyPath: "id" })
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })

  return dbPromise
}

function sortByUpdatedDesc(items: MotionSavedProject[]): MotionSavedProject[] {
  return [...items].sort((a, b) => b.updatedAt - a.updatedAt)
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"))
  })
}

export function generateMotionProjectId(): string {
  return `mproj_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

export function isMotionProjectExported(
  proj: Pick<
    MotionSavedProject,
    "exportedAt" | "lastExportedVersionId" | "activeVersionId"
  >
): boolean {
  if (!proj.exportedAt) return false
  if (!proj.activeVersionId || !proj.lastExportedVersionId) return true
  return proj.lastExportedVersionId === proj.activeVersionId
}

export function deriveMotionProjectTitle(
  themePrompt: string,
  versions: MotionCutVersion[],
  styleName: string
): string {
  const firstLine = (themePrompt || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  if (firstLine) {
    return firstLine.length > 56 ? `${firstLine.slice(0, 55).trim()}…` : firstLine
  }
  const latest = versions.length > 0 ? versions[versions.length - 1] : null
  if (latest && latest.briefSummary.trim()) {
    const summary = latest.briefSummary.trim()
    return summary.length > 56 ? `${summary.slice(0, 55).trim()}…` : summary
  }
  return `${styleName} Scene`
}

export function downscaleThumbnailDataUrl(
  srcDataUrl: string,
  maxW = 320,
  maxH = 180
): Promise<string> {
  return new Promise<string>((resolve) => {
    if (!srcDataUrl) {
      resolve("")
      return
    }
    const img = new Image()
    img.onload = () => {
      try {
        const iw = img.naturalWidth || maxW
        const ih = img.naturalHeight || maxH
        const scale = Math.min(maxW / iw, maxH / ih, 1)
        const tw = Math.max(1, Math.round(iw * scale))
        const th = Math.max(1, Math.round(ih * scale))
        const canvas = document.createElement("canvas")
        canvas.width = tw
        canvas.height = th
        const ctx = canvas.getContext("2d")
        if (!ctx) {
          resolve(srcDataUrl)
          return
        }
        ctx.fillStyle = "#0e1015"
        ctx.fillRect(0, 0, tw, th)
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = "high"
        ctx.drawImage(img, 0, 0, tw, th)
        const out = canvas.toDataURL("image/webp", 0.78)
        resolve(out && out.startsWith("data:image/") ? out : srcDataUrl)
      } catch {
        resolve(srcDataUrl)
      }
    }
    img.onerror = () => resolve("")
    img.src = srcDataUrl
  })
}

async function readAllRaw(db: IDBDatabase | null): Promise<MotionSavedProject[]> {
  if (!db) {
    return Array.from(memoryProjects.values())
  }
  const tx = db.transaction(STORE_PROJECTS, "readonly")
  const store = tx.objectStore(STORE_PROJECTS)
  const items = await idbRequest<MotionSavedProject[]>(store.getAll())
  return Array.isArray(items) ? items : []
}

export async function listMotionProjects(): Promise<MotionSavedProject[]> {
  const db = await openDb()
  try {
    return sortByUpdatedDesc(await readAllRaw(db))
  } catch {
    return sortByUpdatedDesc(Array.from(memoryProjects.values()))
  }
}

export async function getLastActiveMotionProjectId(): Promise<string | null> {
  const db = await openDb()
  if (!db) return memoryLastActiveId
  try {
    const tx = db.transaction(STORE_META, "readonly")
    const rec = await idbRequest<{ key: string; value: string | null } | undefined>(
      tx.objectStore(STORE_META).get(META_LAST_ACTIVE_KEY)
    )
    return rec && typeof rec.value === "string" ? rec.value : null
  } catch {
    return memoryLastActiveId
  }
}

export async function setLastActiveMotionProjectId(id: string | null): Promise<void> {
  memoryLastActiveId = id
  const db = await openDb()
  if (!db) return
  try {
    const tx = db.transaction(STORE_META, "readwrite")
    tx.objectStore(STORE_META).put({ key: META_LAST_ACTIVE_KEY, value: id })
    await new Promise<void>((resolve) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    })
  } catch {
    // Ignore storage quota / abort errors
  }
}

export async function upsertMotionProject(
  project: MotionSavedProject
): Promise<MotionSavedProject[]> {
  memoryProjects.set(project.id, project)
  memoryLastActiveId = project.id

  const db = await openDb()
  if (!db) {
    const all = Array.from(memoryProjects.values())
    const unpinnedOthers = all.filter((p) => !p.pinned && p.id !== project.id)
    const unpinnedTotal = unpinnedOthers.length + (project.pinned ? 0 : 1)
    if (unpinnedTotal > MAX_AUTO_UNPINNED_PROJECTS) {
      const excess = unpinnedTotal - MAX_AUTO_UNPINNED_PROJECTS
      unpinnedOthers.sort((a, b) => {
        const ae = isMotionProjectExported(a)
        const be = isMotionProjectExported(b)
        if (ae !== be) return ae ? -1 : 1
        return a.updatedAt - b.updatedAt
      })
      for (let i = 0; i < excess && i < unpinnedOthers.length; i++) {
        memoryProjects.delete(unpinnedOthers[i].id)
      }
    }
    return sortByUpdatedDesc(Array.from(memoryProjects.values()))
  }

  try {
    const tx = db.transaction([STORE_PROJECTS, STORE_META], "readwrite")
    const pStore = tx.objectStore(STORE_PROJECTS)
    const mStore = tx.objectStore(STORE_META)

    pStore.put(project)
    mStore.put({ key: META_LAST_ACTIVE_KEY, value: project.id })

    const all = await idbRequest<MotionSavedProject[]>(pStore.getAll())
    const list = Array.isArray(all) ? all : []

    const unpinnedOthers = list.filter((p) => !p.pinned && p.id !== project.id)
    const unpinnedTotal = unpinnedOthers.length + (project.pinned ? 0 : 1)

    const removedIds = new Set<string>()
    if (unpinnedTotal > MAX_AUTO_UNPINNED_PROJECTS) {
      const excess = unpinnedTotal - MAX_AUTO_UNPINNED_PROJECTS
      unpinnedOthers.sort((a, b) => {
        const ae = isMotionProjectExported(a)
        const be = isMotionProjectExported(b)
        if (ae !== be) return ae ? -1 : 1
        return a.updatedAt - b.updatedAt
      })
      for (let i = 0; i < excess && i < unpinnedOthers.length; i++) {
        const targetId = unpinnedOthers[i].id
        removedIds.add(targetId)
        pStore.delete(targetId)
        memoryProjects.delete(targetId)
      }
    }

    await new Promise<void>((resolve) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    })

    return sortByUpdatedDesc(list.filter((p) => !removedIds.has(p.id)))
  } catch {
    return sortByUpdatedDesc(Array.from(memoryProjects.values()))
  }
}

export async function togglePinMotionProject(
  id: string
): Promise<MotionSavedProject[]> {
  const db = await openDb()
  const all = await readAllRaw(db)
  const target = all.find((p) => p.id === id)
  if (!target) return sortByUpdatedDesc(all)
  const updated: MotionSavedProject = {
    ...target,
    pinned: !target.pinned,
  }
  memoryProjects.set(updated.id, updated)
  if (!db) {
    return sortByUpdatedDesc(Array.from(memoryProjects.values()))
  }
  try {
    const tx = db.transaction(STORE_PROJECTS, "readwrite")
    tx.objectStore(STORE_PROJECTS).put(updated)
    await new Promise<void>((resolve) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    })
  } catch {}
  return listMotionProjects()
}

export async function renameMotionProject(
  id: string,
  newTitle: string
): Promise<MotionSavedProject[]> {
  const clean = newTitle.trim().slice(0, 80)
  const db = await openDb()
  const all = await readAllRaw(db)
  const target = all.find((p) => p.id === id)
  if (!target || !clean) return sortByUpdatedDesc(all)
  const updated: MotionSavedProject = {
    ...target,
    title: clean,
    isCustomTitle: true,
    updatedAt: Date.now(),
  }
  memoryProjects.set(updated.id, updated)
  if (!db) {
    return sortByUpdatedDesc(Array.from(memoryProjects.values()))
  }
  try {
    const tx = db.transaction(STORE_PROJECTS, "readwrite")
    tx.objectStore(STORE_PROJECTS).put(updated)
    await new Promise<void>((resolve) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    })
  } catch {}
  return listMotionProjects()
}

export async function duplicateMotionProject(id: string): Promise<{
  duplicated: MotionSavedProject | null
  list: MotionSavedProject[]
}> {
  const db = await openDb()
  const all = await readAllRaw(db)
  const orig = all.find((p) => p.id === id)
  if (!orig) {
    return { duplicated: null, list: sortByUpdatedDesc(all) }
  }
  const now = Date.now()
  const copy: MotionSavedProject = {
    ...orig,
    id: generateMotionProjectId(),
    title: `${orig.title} (Copy)`.slice(0, 80),
    isCustomTitle: true,
    pinned: false,
    createdAt: now,
    updatedAt: now,
    exportedAt: null,
    lastExportedVersionId: null,
    lastExportPath: null,
  }
  const list = await upsertMotionProject(copy)
  return { duplicated: copy, list }
}

export async function deleteMotionProject(
  id: string
): Promise<MotionSavedProject[]> {
  memoryProjects.delete(id)
  if (memoryLastActiveId === id) memoryLastActiveId = null
  const db = await openDb()
  if (!db) {
    return sortByUpdatedDesc(Array.from(memoryProjects.values()))
  }
  try {
    const tx = db.transaction([STORE_PROJECTS, STORE_META], "readwrite")
    tx.objectStore(STORE_PROJECTS).delete(id)
    const mStore = tx.objectStore(STORE_META)
    const rec = await idbRequest<{ key: string; value: string | null } | undefined>(
      mStore.get(META_LAST_ACTIVE_KEY)
    )
    if (rec && rec.value === id) {
      mStore.put({ key: META_LAST_ACTIVE_KEY, value: null })
    }
    await new Promise<void>((resolve) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    })
  } catch {}
  return listMotionProjects()
}

export async function clearExportedUnpinnedMotionProjects(
  excludeId?: string | null
): Promise<{ list: MotionSavedProject[]; deletedCount: number }> {
  const db = await openDb()
  const all = await readAllRaw(db)
  const toDelete = all.filter(
    (p) => !p.pinned && isMotionProjectExported(p) && p.id !== excludeId
  )
  if (toDelete.length === 0) {
    return { list: sortByUpdatedDesc(all), deletedCount: 0 }
  }
  for (const item of toDelete) {
    memoryProjects.delete(item.id)
  }
  if (!db) {
    return {
      list: sortByUpdatedDesc(Array.from(memoryProjects.values())),
      deletedCount: toDelete.length,
    }
  }
  try {
    const tx = db.transaction(STORE_PROJECTS, "readwrite")
    const pStore = tx.objectStore(STORE_PROJECTS)
    for (const item of toDelete) {
      pStore.delete(item.id)
    }
    await new Promise<void>((resolve) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    })
  } catch {}
  return {
    list: await listMotionProjects(),
    deletedCount: toDelete.length,
  }
}
