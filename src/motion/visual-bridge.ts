// =============================================================================
// StockStudio Pro — Multimodal Visual Bridge for Zero-API-Key Web AI
//
// 1. `analyzeImageVisualFingerprint`: Locally extracts dimensions, aspect ratio,
//    alpha transparency status, and 5 dominant brand Hex colors in <10ms.
// 2. `composeWebAiBridgeImage`: Renders a single paste-ready PNG (`image/png`)
//    combining Annotated Revision Frames (`● Pin`, `▢ Box`, `✎ Arrow Stroke`)
//    and/or multiple Reference Assets (`[0]`, `[1]`, ...) into one crisp sheet.
// 3. `copyPngDataUrlToClipboard`: Synchronously builds `Blob("image/png")` to
//    preserve Chromium/WebView2 user-gesture activation for `Ctrl+V` into
//    ChatGPT, Claude, and Gemini Web.
// =============================================================================

import type {
  MotionAnnotationNote,
  MotionRefAsset,
  MotionRefVisualMeta,
} from "./types"

function rgbToHex(r: number, g: number, b: number): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0")
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase()
}

function formatAspectLabel(w: number, h: number): string {
  if (!w || !h) return "1:1"
  const ratio = w / h
  if (Math.abs(ratio - 1) < 0.06) return "1:1"
  if (Math.abs(ratio - 16 / 9) < 0.08) return "16:9"
  if (Math.abs(ratio - 9 / 16) < 0.08) return "9:16"
  if (Math.abs(ratio - 4 / 3) < 0.08) return "4:3"
  if (Math.abs(ratio - 3 / 4) < 0.08) return "3:4"
  return `${ratio.toFixed(2)}:1`
}

function loadImg(dataUrl: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = dataUrl
  })
}

/**
 * Extracts dimensions, transparency, and 5 dominant Hex colors locally (<10ms).
 */
export async function analyzeImageVisualFingerprint(
  dataUrl: string
): Promise<MotionRefVisualMeta | undefined> {
  const img = await loadImg(dataUrl)
  if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) return undefined

  const srcW = img.naturalWidth
  const srcH = img.naturalHeight
  const sampleSize = 72
  const canvas = document.createElement("canvas")
  canvas.width = sampleSize
  canvas.height = sampleSize
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  if (!ctx) return undefined

  ctx.clearRect(0, 0, sampleSize, sampleSize)
  ctx.drawImage(img, 0, 0, sampleSize, sampleSize)
  const { data } = ctx.getImageData(0, 0, sampleSize, sampleSize)

  const totalPixels = sampleSize * sampleSize
  let transparentCount = 0
  const buckets = new Map<
    string,
    { count: number; rSum: number; gSum: number; bSum: number }
  >()

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3]
    if (a < 235) {
      transparentCount++
      if (a < 64) continue
    }
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    // Quantize into 24-step RGB buckets for clean brand color clustering
    const qr = Math.floor(r / 28)
    const qg = Math.floor(g / 28)
    const qb = Math.floor(b / 28)
    const key = `${qr}:${qg}:${qb}`
    const prev = buckets.get(key)
    if (prev) {
      prev.count++
      prev.rSum += r
      prev.gSum += g
      prev.bSum += b
    } else {
      buckets.set(key, { count: 1, rSum: r, gSum: g, bSum: b })
    }
  }

  const sorted = Array.from(buckets.values()).sort((a, b) => b.count - a.count)
  const chosen: Array<{ r: number; g: number; b: number; hex: string }> = []

  for (const b of sorted) {
    if (chosen.length >= 5) break
    const r = b.rSum / b.count
    const g = b.gSum / b.count
    const bl = b.bSum / b.count
    // Skip near-duplicates so all 5 colors give distinct palette signal
    const tooClose = chosen.some(
      (c) => (c.r - r) ** 2 + (c.g - g) ** 2 + (c.b - bl) ** 2 < 38 * 38
    )
    if (!tooClose) {
      chosen.push({ r, g, b: bl, hex: rgbToHex(r, g, bl) })
    }
  }

  return {
    width: srcW,
    height: srcH,
    aspectLabel: formatAspectLabel(srcW, srcH),
    hasAlphaTransparency: transparentCount / totalPixels >= 0.03,
    dominantPalette: chosen.map((c) => c.hex),
  }
}

function drawCheckerboardRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  cell = 14
) {
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, w, h)
  ctx.clip()
  ctx.fillStyle = "#181B22"
  ctx.fillRect(x, y, w, h)
  ctx.fillStyle = "#242934"
  for (let row = 0; row * cell < h; row++) {
    for (let col = 0; col * cell < w; col++) {
      if ((row + col) % 2 === 0) {
        ctx.fillRect(x + col * cell, y + row * cell, cell, cell)
      }
    }
  }
  ctx.restore()
}

function drawAnnotationsOnFrame(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  w: number,
  h: number,
  notes: MotionAnnotationNote[]
) {
  notes.forEach((n, idx) => {
    ctx.save()
    if (n.kind === "box") {
      const bx = x0 + n.xNorm * w
      const by = y0 + n.yNorm * h
      const bw = (n.wNorm ?? 0.1) * w
      const bh = (n.hNorm ?? 0.1) * h
      ctx.fillStyle = "rgba(254, 147, 0, 0.16)"
      ctx.fillRect(bx, by, bw, bh)
      ctx.strokeStyle = "#FE9300"
      ctx.lineWidth = 3.5
      ctx.setLineDash([10, 6])
      ctx.strokeRect(bx, by, bw, bh)
    } else if (n.kind === "pencil" && n.points && n.points.length >= 2) {
      ctx.strokeStyle = "#FE9300"
      ctx.lineWidth = 4.5
      ctx.lineCap = "round"
      ctx.lineJoin = "round"
      ctx.beginPath()
      n.points.forEach((pt, i) => {
        const px = x0 + pt.x * w
        const py = y0 + pt.y * h
        if (i === 0) ctx.moveTo(px, py)
        else ctx.lineTo(px, py)
      })
      ctx.stroke()

      // Draw directional arrowhead at final point
      const last = n.points[n.points.length - 1]
      const prev = n.points[Math.max(0, n.points.length - 3)]
      const lx = x0 + last.x * w
      const ly = y0 + last.y * h
      const angle = Math.atan2(ly - (y0 + prev.y * h), lx - (x0 + prev.x * w))
      const headLen = 16
      ctx.fillStyle = "#FE9300"
      ctx.beginPath()
      ctx.moveTo(lx, ly)
      ctx.lineTo(
        lx - headLen * Math.cos(angle - Math.PI / 6),
        ly - headLen * Math.sin(angle - Math.PI / 6)
      )
      ctx.lineTo(
        lx - headLen * Math.cos(angle + Math.PI / 6),
        ly - headLen * Math.sin(angle + Math.PI / 6)
      )
      ctx.closePath()
      ctx.fill()
    }
    ctx.restore()

    // Draw numbered badge `#1`, `#2`, ...
    const cx = x0 + n.xNorm * w
    const cy = y0 + n.yNorm * h
    ctx.save()
    ctx.fillStyle = "#FE9300"
    ctx.strokeStyle = "#111316"
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.arc(cx, cy, 14, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = "#111316"
    ctx.font = "800 13px Inter, Segoe UI, sans-serif"
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.fillText(String(idx + 1), cx, cy + 0.5)
    ctx.restore()
  })
}

/**
 * Builds a single paste-ready PNG DataURL combining:
 * - Annotated Revision Frame (if `annotatedFrameDataUrl` & `revisionNotes` exist), and/or
 * - Uploaded Reference Assets (`[0]`, `[1]`, ...).
 */
export async function composeWebAiBridgeImage(opts: {
  refAssets: MotionRefAsset[]
  annotatedFrameDataUrl?: string | null
  revisionNotes?: MotionAnnotationNote[]
}): Promise<{ pngDataUrl: string; label: string } | null> {
  const notes = opts.revisionNotes || []
  const hasAnnotatedFrame = Boolean(opts.annotatedFrameDataUrl && notes.length > 0)
  const assets = opts.refAssets || []

  if (!hasAnnotatedFrame && assets.length === 0) return null

  const loadedRefs = (
    await Promise.all(
      assets.map(async (a, idx) => {
        const img = await loadImg(a.dataUrl)
        return img ? { idx, name: a.name, img } : null
      })
    )
  ).filter((x): x is { idx: number; name: string; img: HTMLImageElement } => x !== null)

  const frameImg =
    hasAnnotatedFrame && opts.annotatedFrameDataUrl
      ? await loadImg(opts.annotatedFrameDataUrl)
      : null

  // Case 1: Single reference image only -> clean direct PNG (max 1280px)
  if (!frameImg && loadedRefs.length === 1) {
    const { img, name } = loadedRefs[0]
    const maxSide = 1280
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight))
    const w = Math.max(1, Math.round(img.naturalWidth * scale))
    const h = Math.max(1, Math.round(img.naturalHeight * scale))
    const c = document.createElement("canvas")
    c.width = w
    c.height = h
    const ctx = c.getContext("2d")
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, w, h)
    return {
      pngDataUrl: c.toDataURL("image/png"),
      label: `Gambar Ref (${name.slice(0, 16)})`,
    }
  }

  // Case 2: Composite Visual Sheet (Annotated Frame +/or Multi-Reference Grid)
  const sheetW = 1280
  const pad = 24
  let cursorY = pad

  const frameBoxH = frameImg
    ? Math.round(((sheetW - pad * 2) * frameImg.naturalHeight) / Math.max(1, frameImg.naturalWidth))
    : 0
  const headerH = frameImg ? 30 : 0

  const cols = Math.min(3, Math.max(1, loadedRefs.length))
  const rows = loadedRefs.length > 0 ? Math.ceil(loadedRefs.length / cols) : 0
  const cardGap = 16
  const cardW =
    loadedRefs.length > 0
      ? Math.floor((sheetW - pad * 2 - cardGap * (cols - 1)) / cols)
      : 0
  const cardH = loadedRefs.length > 0 ? Math.round(cardW * 0.68) : 0
  const refsSectionH =
    rows > 0 ? 32 + rows * (cardH + 30) + (rows - 1) * cardGap : 0

  const totalH =
    pad * 2 +
    (frameImg ? headerH + frameBoxH + (rows > 0 ? 24 : 0) : 0) +
    refsSectionH

  const canvas = document.createElement("canvas")
  canvas.width = sheetW
  canvas.height = Math.max(200, totalH)
  const ctx = canvas.getContext("2d")
  if (!ctx) return null

  ctx.fillStyle = "#111316"
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  if (frameImg) {
    ctx.fillStyle = "#FE9300"
    ctx.font = "700 15px Inter, Segoe UI, sans-serif"
    ctx.fillText(
      `MOTLAB ANNOTATED REVISION FRAME (${notes.length} marked note${notes.length > 1 ? "s" : ""})`,
      pad,
      cursorY + 18
    )
    cursorY += headerH

    const fw = sheetW - pad * 2
    drawCheckerboardRect(ctx, pad, cursorY, fw, frameBoxH, 16)
    ctx.drawImage(frameImg, pad, cursorY, fw, frameBoxH)
    drawAnnotationsOnFrame(ctx, pad, cursorY, fw, frameBoxH, notes)

    ctx.strokeStyle = "rgba(254, 147, 0, 0.55)"
    ctx.lineWidth = 2
    ctx.strokeRect(pad, cursorY, fw, frameBoxH)
    cursorY += frameBoxH + 24
  }

  if (loadedRefs.length > 0) {
    ctx.fillStyle = "#FFFFFF"
    ctx.font = "700 15px Inter, Segoe UI, sans-serif"
    ctx.fillText(
      `REFERENCE ASSETS (${loadedRefs.length} image${loadedRefs.length > 1 ? "s" : ""})`,
      pad,
      cursorY + 18
    )
    cursorY += 32

    loadedRefs.forEach((item, i) => {
      const col = i % cols
      const row = Math.floor(i / cols)
      const x = pad + col * (cardW + cardGap)
      const y = cursorY + row * (cardH + 30 + cardGap)

      drawCheckerboardRect(ctx, x, y, cardW, cardH, 12)

      // Fit image preserving aspect ratio inside card
      const scale = Math.min(
        (cardW - 16) / Math.max(1, item.img.naturalWidth),
        (cardH - 16) / Math.max(1, item.img.naturalHeight)
      )
      const dw = item.img.naturalWidth * scale
      const dh = item.img.naturalHeight * scale
      ctx.drawImage(
        item.img,
        x + (cardW - dw) * 0.5,
        y + (cardH - dh) * 0.5,
        dw,
        dh
      )

      ctx.strokeStyle = "#2C2F36"
      ctx.lineWidth = 1.5
      ctx.strokeRect(x, y, cardW, cardH)

      ctx.fillStyle = "#FE9300"
      ctx.font = "700 12px Inter, Segoe UI, sans-serif"
      ctx.fillText(`[${item.idx}] ${item.name.slice(0, 28)}`, x + 4, y + cardH + 18)
    })
  }

  const label =
    frameImg && loadedRefs.length > 0
      ? `Frame Revisi + ${loadedRefs.length} Ref`
      : frameImg
      ? `Frame Revisi (#${notes.length})`
      : `${loadedRefs.length} Gambar Ref`

  return {
    pngDataUrl: canvas.toDataURL("image/png"),
    label,
  }
}

function dataUrlToPngBlobSync(dataUrl: string): Blob | null {
  const commaIdx = dataUrl.indexOf(",")
  if (commaIdx === -1) return null
  const b64 = dataUrl.slice(commaIdx + 1)
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i)
  }
  return new Blob([bytes], { type: "image/png" })
}

/**
 * Copies a PNG DataURL directly to the OS Clipboard as `image/png` so the user
 * can press `Ctrl+V` inside ChatGPT, Claude, or Gemini Web.
 */
export async function copyPngDataUrlToClipboard(pngDataUrl: string): Promise<boolean> {
  try {
    if (!pngDataUrl || typeof ClipboardItem === "undefined") return false
    const blob = dataUrlToPngBlobSync(pngDataUrl)
    if (!blob) return false
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })])
    return true
  } catch {
    return false
  }
}
