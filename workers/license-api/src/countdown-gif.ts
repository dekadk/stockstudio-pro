// =============================================================================
// StockStudio Pro — Live Animated GIF89a Pre-Release Countdown Endpoint
//
// Zero-dependency pure TypeScript GIF89a generator rendered with analytic SDF
// rounded cards & geometric sans-serif glyphs into a 32-color anti-aliased
// palette. Uses partial-frame delta rectangles so 60 frames (1s/frame) encode
// in a few milliseconds and stay lightweight (~15–35 KB).
// =============================================================================

const DEFAULT_TARGET_ISO = "2027-01-25T00:00:00+07:00";
const DEFAULT_TARGET_MS = Date.parse(DEFAULT_TARGET_ISO);
const DEFAULT_FRAMES = 60;
const MIN_FRAMES = 1;
const MAX_FRAMES = 60;
const FRAME_DELAY_CS = 100; // 100 * 10ms = 1.00 second per frame

const WIDTH = 560;
const HEIGHT = 124;

// 4 symmetrical rounded tiles across 560px:
// 2 + 130 + 12 + 130 + 12 + 130 + 12 + 130 + 2 = 560
const TILE_W = 130;
const TILE_H = 116;
const TILE_Y = 4;
const TILE_RADIUS = 14;
const TILE_XS = [2, 144, 286, 428] as const;

// Digit inner bounding box relative to each tile (covers both 2-digit & 3-digit)
const DIGIT_BOX_OFFSET_X = 12;
const DIGIT_BOX_W = 106; // centered inside 130px tile (12px padding each side)
const DIGIT_BOX_OFFSET_Y = 18;
const DIGIT_BOX_H = 56; // global Y: 22..77

// Label vertical placement (centered inside each tile below digits)
const LABEL_CENTER_Y = 92;
const LABELS = ["HARI", "JAM", "MENIT", "DETIK"] as const;

// =============================================================================
// 32-Color Global Palette (5-bit, minCodeSize = 5)
//   0      : #FFF8EE (outer cream backdrop matching pre-release card)
//   1      : #FFFFFF (inner tile fill)
//   2      : #F6CF92 (1px tile border)
//   3..5   : border AA blends (3: cream->border, 4: white->border light, 5: white->border mid)
//   6..13  : 8-step ramp #FFFFFF -> #111316 (digits: HARI, JAM, MENIT)
//   14..21 : 8-step ramp #FFFFFF -> #FE9300 (digits: DETIK, and all 4 when launched)
//   22..29 : 8-step ramp #FFFFFF -> #B86B00 (labels: HARI, JAM, MENIT, DETIK)
//   30..31 : spare (#FFFFFF, #FFF8EE)
// =============================================================================
const MIN_CODE_SIZE = 5;
const CLEAR_CODE = 1 << MIN_CODE_SIZE; // 32
const EOI_CODE = CLEAR_CODE + 1; // 33

const PALETTE_IDX_CREAM = 0;
const PALETTE_IDX_WHITE = 1;
const PALETTE_IDX_BORDER = 2;
const PALETTE_IDX_CREAM_BORDER_AA = 3;
const PALETTE_IDX_WHITE_BORDER_LIGHT = 4;
const PALETTE_IDX_WHITE_BORDER_MID = 5;
const RAMP_DARK_START = 6; // 6..13 (8 levels)
const RAMP_ORANGE_START = 14; // 14..21 (8 levels)
const RAMP_LABEL_START = 22; // 22..29 (8 levels)
const RAMP_STEPS = 8;

type RGB = readonly [number, number, number];

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  const c = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * c),
    Math.round(a[1] + (b[1] - a[1]) * c),
    Math.round(a[2] + (b[2] - a[2]) * c),
  ];
}

function buildGlobalColorTable(): Uint8Array {
  const cream: RGB = [0xff, 0xf8, 0xee];
  const white: RGB = [0xff, 0xff, 0xff];
  const border: RGB = [0xf6, 0xcf, 0x92];
  const dark: RGB = [0x11, 0x13, 0x16];
  const orange: RGB = [0xfe, 0x93, 0x00];
  const label: RGB = [0xb8, 0x6b, 0x00];

  const colors: RGB[] = new Array(32);
  colors[PALETTE_IDX_CREAM] = cream;
  colors[PALETTE_IDX_WHITE] = white;
  colors[PALETTE_IDX_BORDER] = border;
  colors[PALETTE_IDX_CREAM_BORDER_AA] = mixRgb(cream, border, 0.55);
  colors[PALETTE_IDX_WHITE_BORDER_LIGHT] = mixRgb(white, border, 0.35);
  colors[PALETTE_IDX_WHITE_BORDER_MID] = mixRgb(white, border, 0.7);

  for (let i = 0; i < RAMP_STEPS; i++) {
    const t = i / (RAMP_STEPS - 1);
    colors[RAMP_DARK_START + i] = mixRgb(white, dark, t);
    colors[RAMP_ORANGE_START + i] = mixRgb(white, orange, t);
    colors[RAMP_LABEL_START + i] = mixRgb(white, label, t);
  }
  colors[30] = white;
  colors[31] = cream;

  const gct = new Uint8Array(32 * 3);
  for (let i = 0; i < 32; i++) {
    gct[i * 3] = colors[i][0];
    gct[i * 3 + 1] = colors[i][1];
    gct[i * 3 + 2] = colors[i][2];
  }
  return gct;
}

const GLOBAL_COLOR_TABLE = buildGlobalColorTable();

// =============================================================================
// Analytic 2D SDF Primitives
// =============================================================================

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sdRoundedBox(
  px: number,
  py: number,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  r: number
): number {
  const qx = Math.abs(px - cx) - (halfW - r);
  const qy = Math.abs(py - cy) - (halfH - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom > 0 ? clamp01((pax * bax + pay * bay) / denom) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h);
}

/**
 * Signed distance to a circular arc stroke centered at (cx, cy) with radius r,
 * spanning from angle aStart to aEnd (radians, screen coords where +Y is down,
 * so 0 = right, PI/2 = down, -PI/2 = up, PI = left).
 */
function sdArc(
  px: number,
  py: number,
  cx: number,
  cy: number,
  r: number,
  aStart: number,
  aEnd: number
): number {
  const dx = px - cx;
  const dy = py - cy;
  const distToCenter = Math.hypot(dx, dy);
  let angle = Math.atan2(dy, dx);

  // Normalize angle difference into [0, 2*PI) from aStart
  const twoPi = Math.PI * 2;
  const span = ((aEnd - aStart) % twoPi + twoPi) % twoPi;
  const rel = ((angle - aStart) % twoPi + twoPi) % twoPi;

  if (rel <= span || span === 0) {
    return Math.abs(distToCenter - r);
  }
  const ex1 = cx + Math.cos(aStart) * r;
  const ey1 = cy + Math.sin(aStart) * r;
  const ex2 = cx + Math.cos(aEnd) * r;
  const ey2 = cy + Math.sin(aEnd) * r;
  return Math.min(Math.hypot(px - ex1, py - ey1), Math.hypot(px - ex2, py - ey2));
}

// =============================================================================
// Vector Glyph Definitions (normalized coordinate space: x in [0, w], y in [0, 1])
// where y = 0 is top of cap height and y = 1 is baseline.
// =============================================================================

type StrokePrimitive =
  | { t: "seg"; x1: number; y1: number; x2: number; y2: number }
  | { t: "arc"; cx: number; cy: number; r: number; a0: number; a1: number }
  | {
      t: "ell";
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      a0: number;
      a1: number;
    };

function evalStrokePrimitive(
  p: StrokePrimitive,
  x: number,
  y: number
): number {
  if (p.t === "seg") {
    return sdSegment(x, y, p.x1, p.y1, p.x2, p.y2);
  }
  if (p.t === "arc") {
    return sdArc(x, y, p.cx, p.cy, p.r, p.a0, p.a1);
  }
  // Approximate ellipse arc distance by sampling 16 segments for clean uniform stroke width
  const steps = 16;
  const twoPi = Math.PI * 2;
  const span = ((p.a1 - p.a0) % twoPi + twoPi) % twoPi || twoPi;
  let best = 1e9;
  let prevX = p.cx + Math.cos(p.a0) * p.rx;
  let prevY = p.cy + Math.sin(p.a0) * p.ry;
  for (let i = 1; i <= steps; i++) {
    const a = p.a0 + (span * i) / steps;
    const curX = p.cx + Math.cos(a) * p.rx;
    const curY = p.cy + Math.sin(a) * p.ry;
    const d = sdSegment(x, y, prevX, prevY, curX, curY);
    if (d < best) best = d;
    prevX = curX;
    prevY = curY;
  }
  return best;
}

interface GlyphDef {
  /** Nominal advance width in units where cap height = 1.0 */
  width: number;
  prims: StrokePrimitive[];
}

const PI = Math.PI;

// Geometric modern bold digits (Inter / Space Grotesk proportions)
// Coordinates in [0..0.68] x [0..1.0], stroke radius applied in pixel space.
const DIGIT_GLYPHS: Record<string, GlyphDef> = {
  "0": {
    width: 0.66,
    prims: [
      { t: "ell", cx: 0.33, cy: 0.29, rx: 0.25, ry: 0.23, a0: PI, a1: 0 },
      { t: "ell", cx: 0.33, cy: 0.71, rx: 0.25, ry: 0.23, a0: 0, a1: PI },
      { t: "seg", x1: 0.08, y1: 0.29, x2: 0.08, y2: 0.71 },
      { t: "seg", x1: 0.58, y1: 0.29, x2: 0.58, y2: 0.71 },
    ],
  },
  "1": {
    width: 0.52,
    prims: [
      { t: "seg", x1: 0.13, y1: 0.21, x2: 0.31, y2: 0.06 },
      { t: "seg", x1: 0.31, y1: 0.06, x2: 0.31, y2: 0.94 },
      { t: "seg", x1: 0.14, y1: 0.94, x2: 0.48, y2: 0.94 },
    ],
  },
  "2": {
    width: 0.64,
    prims: [
      {
        t: "ell",
        cx: 0.32,
        cy: 0.27,
        rx: 0.24,
        ry: 0.21,
        a0: PI * 1.05,
        a1: PI * 0.16,
      },
      { t: "seg", x1: 0.53, y1: 0.37, x2: 0.09, y2: 0.94 },
      { t: "seg", x1: 0.09, y1: 0.94, x2: 0.57, y2: 0.94 },
    ],
  },
  "3": {
    width: 0.64,
    prims: [
      {
        t: "ell",
        cx: 0.31,
        cy: 0.27,
        rx: 0.24,
        ry: 0.21,
        a0: PI * 1.08,
        a1: PI * 0.52,
      },
      { t: "seg", x1: 0.24, y1: 0.48, x2: 0.33, y2: 0.48 },
      {
        t: "ell",
        cx: 0.32,
        cy: 0.71,
        rx: 0.25,
        ry: 0.23,
        a0: PI * 1.48,
        a1: PI * 0.92,
      },
    ],
  },
  "4": {
    width: 0.66,
    prims: [
      { t: "seg", x1: 0.46, y1: 0.94, x2: 0.46, y2: 0.07 },
      { t: "seg", x1: 0.46, y1: 0.07, x2: 0.07, y2: 0.68 },
      { t: "seg", x1: 0.07, y1: 0.68, x2: 0.6, y2: 0.68 },
    ],
  },
  "5": {
    width: 0.64,
    prims: [
      { t: "seg", x1: 0.54, y1: 0.07, x2: 0.13, y2: 0.07 },
      { t: "seg", x1: 0.13, y1: 0.07, x2: 0.1, y2: 0.46 },
      {
        t: "ell",
        cx: 0.32,
        cy: 0.67,
        rx: 0.25,
        ry: 0.27,
        a0: PI * 1.28,
        a1: PI * 0.88,
      },
    ],
  },
  "6": {
    width: 0.65,
    prims: [
      {
        t: "ell",
        cx: 0.35,
        cy: 0.32,
        rx: 0.25,
        ry: 0.26,
        a0: PI * 1.0,
        a1: PI * 1.72,
      },
      { t: "seg", x1: 0.09, y1: 0.32, x2: 0.09, y2: 0.69 },
      {
        t: "ell",
        cx: 0.33,
        cy: 0.69,
        rx: 0.24,
        ry: 0.25,
        a0: 0,
        a1: PI * 2,
      },
    ],
  },
  "7": {
    width: 0.62,
    prims: [
      { t: "seg", x1: 0.08, y1: 0.07, x2: 0.56, y2: 0.07 },
      { t: "seg", x1: 0.56, y1: 0.07, x2: 0.23, y2: 0.94 },
    ],
  },
  "8": {
    width: 0.65,
    prims: [
      {
        t: "ell",
        cx: 0.325,
        cy: 0.27,
        rx: 0.215,
        ry: 0.21,
        a0: 0,
        a1: PI * 2,
      },
      {
        t: "ell",
        cx: 0.325,
        cy: 0.71,
        rx: 0.245,
        ry: 0.23,
        a0: 0,
        a1: PI * 2,
      },
    ],
  },
  "9": {
    width: 0.65,
    prims: [
      {
        t: "ell",
        cx: 0.32,
        cy: 0.31,
        rx: 0.24,
        ry: 0.25,
        a0: 0,
        a1: PI * 2,
      },
      { t: "seg", x1: 0.56, y1: 0.31, x2: 0.56, y2: 0.68 },
      {
        t: "ell",
        cx: 0.31,
        cy: 0.68,
        rx: 0.25,
        ry: 0.26,
        a0: 0,
        a1: PI * 0.72,
      },
    ],
  },
};

// Uppercase label glyphs: H, A, R, I, J, M, E, N, T, D, K
const LABEL_GLYPHS: Record<string, GlyphDef> = {
  H: {
    width: 0.66,
    prims: [
      { t: "seg", x1: 0.09, y1: 0.06, x2: 0.09, y2: 0.94 },
      { t: "seg", x1: 0.57, y1: 0.06, x2: 0.57, y2: 0.94 },
      { t: "seg", x1: 0.09, y1: 0.5, x2: 0.57, y2: 0.5 },
    ],
  },
  A: {
    width: 0.72,
    prims: [
      { t: "seg", x1: 0.07, y1: 0.94, x2: 0.36, y2: 0.06 },
      { t: "seg", x1: 0.36, y1: 0.06, x2: 0.65, y2: 0.94 },
      { t: "seg", x1: 0.17, y1: 0.66, x2: 0.55, y2: 0.66 },
    ],
  },
  R: {
    width: 0.66,
    prims: [
      { t: "seg", x1: 0.09, y1: 0.06, x2: 0.09, y2: 0.94 },
      { t: "seg", x1: 0.09, y1: 0.06, x2: 0.36, y2: 0.06 },
      { t: "seg", x1: 0.09, y1: 0.52, x2: 0.36, y2: 0.52 },
      {
        t: "ell",
        cx: 0.36,
        cy: 0.29,
        rx: 0.21,
        ry: 0.23,
        a0: -PI / 2,
        a1: PI / 2,
      },
      { t: "seg", x1: 0.36, y1: 0.52, x2: 0.58, y2: 0.94 },
    ],
  },
  I: {
    width: 0.26,
    prims: [{ t: "seg", x1: 0.13, y1: 0.06, x2: 0.13, y2: 0.94 }],
  },
  J: {
    width: 0.56,
    prims: [
      { t: "seg", x1: 0.44, y1: 0.06, x2: 0.44, y2: 0.69 },
      {
        t: "ell",
        cx: 0.25,
        cy: 0.69,
        rx: 0.19,
        ry: 0.25,
        a0: 0,
        a1: PI * 0.92,
      },
    ],
  },
  M: {
    width: 0.84,
    prims: [
      { t: "seg", x1: 0.09, y1: 0.94, x2: 0.09, y2: 0.06 },
      { t: "seg", x1: 0.09, y1: 0.06, x2: 0.42, y2: 0.68 },
      { t: "seg", x1: 0.42, y1: 0.68, x2: 0.75, y2: 0.06 },
      { t: "seg", x1: 0.75, y1: 0.06, x2: 0.75, y2: 0.94 },
    ],
  },
  E: {
    width: 0.6,
    prims: [
      { t: "seg", x1: 0.09, y1: 0.06, x2: 0.09, y2: 0.94 },
      { t: "seg", x1: 0.09, y1: 0.06, x2: 0.52, y2: 0.06 },
      { t: "seg", x1: 0.09, y1: 0.49, x2: 0.47, y2: 0.49 },
      { t: "seg", x1: 0.09, y1: 0.94, x2: 0.52, y2: 0.94 },
    ],
  },
  N: {
    width: 0.68,
    prims: [
      { t: "seg", x1: 0.09, y1: 0.94, x2: 0.09, y2: 0.06 },
      { t: "seg", x1: 0.09, y1: 0.06, x2: 0.59, y2: 0.94 },
      { t: "seg", x1: 0.59, y1: 0.94, x2: 0.59, y2: 0.06 },
    ],
  },
  T: {
    width: 0.64,
    prims: [
      { t: "seg", x1: 0.05, y1: 0.06, x2: 0.59, y2: 0.06 },
      { t: "seg", x1: 0.32, y1: 0.06, x2: 0.32, y2: 0.94 },
    ],
  },
  D: {
    width: 0.68,
    prims: [
      { t: "seg", x1: 0.09, y1: 0.06, x2: 0.09, y2: 0.94 },
      { t: "seg", x1: 0.09, y1: 0.06, x2: 0.28, y2: 0.06 },
      { t: "seg", x1: 0.09, y1: 0.94, x2: 0.28, y2: 0.94 },
      {
        t: "ell",
        cx: 0.28,
        cy: 0.5,
        rx: 0.32,
        ry: 0.44,
        a0: -PI / 2,
        a1: PI / 2,
      },
    ],
  },
  K: {
    width: 0.66,
    prims: [
      { t: "seg", x1: 0.09, y1: 0.06, x2: 0.09, y2: 0.94 },
      { t: "seg", x1: 0.57, y1: 0.06, x2: 0.09, y2: 0.56 },
      { t: "seg", x1: 0.25, y1: 0.42, x2: 0.59, y2: 0.94 },
    ],
  },
};

function rasterizeGlyph(
  def: GlyphDef,
  glyphHeight: number,
  strokeRadiusPx: number,
  scaleX = 1
): { w: number; h: number; cov: Uint8Array } {
  const pad = Math.ceil(strokeRadiusPx + 2);
  const innerW = Math.ceil(def.width * glyphHeight * scaleX);
  const innerH = Math.ceil(glyphHeight);
  const w = innerW + pad * 2;
  const h = innerH + pad * 2;
  const cov = new Uint8Array(w * h);

  const unitX = 1 / (glyphHeight * scaleX);
  const unitY = 1 / glyphHeight;
  const strokeUnitRef = Math.min(glyphHeight * scaleX, glyphHeight);
  const aaPx = 1.15;

  for (let py = 0; py < h; py++) {
    const ny = (py + 0.5 - pad) * unitY;
    for (let px = 0; px < w; px++) {
      const nx = (px + 0.5 - pad) * unitX;
      let minDistUnit = 1e9;
      for (let i = 0; i < def.prims.length; i++) {
        const d = evalStrokePrimitive(def.prims[i], nx, ny);
        if (d < minDistUnit) minDistUnit = d;
      }
      const distPx = minDistUnit * strokeUnitRef - strokeRadiusPx;
      const alpha = clamp01(0.5 - distPx / aaPx);
      if (alpha > 0) {
        const level = Math.round(alpha * (RAMP_STEPS - 1));
        cov[py * w + px] = level;
      }
    }
  }
  return { w, h, cov };
}

interface GlyphBitmap {
  w: number;
  h: number;
  pad: number;
  advance: number;
  cov: Uint8Array;
}

interface CachedAssets {
  baseCanvas: Uint8Array;
  digits2: Record<string, GlyphBitmap>;
  digits3: Record<string, GlyphBitmap>;
  labels: Record<string, GlyphBitmap>;
}

let cachedAssets: CachedAssets | null = null;

function buildDigitMap(
  glyphHeight: number,
  strokeRadiusPx: number,
  scaleX: number,
  extraTracking: number
): Record<string, GlyphBitmap> {
  const pad = Math.ceil(strokeRadiusPx + 2);
  const map: Record<string, GlyphBitmap> = {};
  for (let d = 0; d <= 9; d++) {
    const ch = String(d);
    const def = DIGIT_GLYPHS[ch];
    const bmp = rasterizeGlyph(def, glyphHeight, strokeRadiusPx, scaleX);
    map[ch] = {
      w: bmp.w,
      h: bmp.h,
      pad,
      advance: def.width * glyphHeight * scaleX + extraTracking,
      cov: bmp.cov,
    };
  }
  return map;
}

function getAssets(): CachedAssets {
  if (cachedAssets) return cachedAssets;

  // 1. Pre-render base canvas with 4 crisp rounded tiles
  const baseCanvas = new Uint8Array(WIDTH * HEIGHT);
  baseCanvas.fill(PALETTE_IDX_CREAM);

  const borderHalf = 0.55;
  const tileHalfW = TILE_W / 2;
  const tileHalfH = TILE_H / 2;
  const tileCy = TILE_Y + tileHalfH;

  for (let t = 0; t < TILE_XS.length; t++) {
    const tileX0 = TILE_XS[t];
    const tileCx = tileX0 + tileHalfW;
    const xStart = Math.max(0, tileX0 - 2);
    const xEnd = Math.min(WIDTH - 1, tileX0 + TILE_W + 1);
    const yStart = Math.max(0, TILE_Y - 2);
    const yEnd = Math.min(HEIGHT - 1, TILE_Y + TILE_H + 1);

    for (let y = yStart; y <= yEnd; y++) {
      for (let x = xStart; x <= xEnd; x++) {
        const d = sdRoundedBox(
          x + 0.5,
          y + 0.5,
          tileCx,
          tileCy,
          tileHalfW - borderHalf,
          tileHalfH - borderHalf,
          TILE_RADIUS - borderHalf
        );
        const idx = y * WIDTH + x;
        if (d < -1.1) {
          baseCanvas[idx] = PALETTE_IDX_WHITE;
        } else if (d < -0.55) {
          baseCanvas[idx] = PALETTE_IDX_WHITE_BORDER_LIGHT;
        } else if (d < -0.25) {
          baseCanvas[idx] = PALETTE_IDX_WHITE_BORDER_MID;
        } else if (d <= 0.55) {
          baseCanvas[idx] = PALETTE_IDX_BORDER;
        } else if (d < 1.15) {
          baseCanvas[idx] = PALETTE_IDX_CREAM_BORDER_AA;
        }
      }
    }
  }

  // 2. Pre-rasterize digits (2-digit crisp bold & 3-digit compact for >=100 days)
  const digits2 = buildDigitMap(40, 3.05, 0.98, 6.2);
  const digits3 = buildDigitMap(35, 2.65, 0.92, 4.4);

  // 3. Pre-rasterize uppercase label glyphs
  const labelHeight = 11.5;
  const labelStroke = 0.95;
  const labelPad = Math.ceil(labelStroke + 2);
  const labelTracking = 2.6;
  const labels: Record<string, GlyphBitmap> = {};
  for (const [ch, def] of Object.entries(LABEL_GLYPHS)) {
    const bmp = rasterizeGlyph(def, labelHeight, labelStroke, 1.0);
    labels[ch] = {
      w: bmp.w,
      h: bmp.h,
      pad: labelPad,
      advance: def.width * labelHeight + labelTracking,
      cov: bmp.cov,
    };
  }

  // 4. Stamp static labels ("HARI", "JAM", "MENIT", "DETIK") onto base canvas
  for (let t = 0; t < LABELS.length; t++) {
    const word = LABELS[t];
    let totalW = 0;
    for (let i = 0; i < word.length; i++) {
      totalW += labels[word[i]].advance;
    }
    totalW -= labelTracking; // no trailing tracking
    const tileCx = TILE_XS[t] + TILE_W / 2;
    let cursorX = tileCx - totalW / 2;
    const topY = Math.round(LABEL_CENTER_Y - labelHeight / 2);

    for (let i = 0; i < word.length; i++) {
      const g = labels[word[i]];
      blitGlyph(
        baseCanvas,
        g,
        Math.round(cursorX - g.pad),
        topY - g.pad,
        RAMP_LABEL_START
      );
      cursorX += g.advance;
    }
  }

  cachedAssets = { baseCanvas, digits2, digits3, labels };
  return cachedAssets;
}

function blitGlyph(
  canvas: Uint8Array,
  glyph: GlyphBitmap,
  dstX: number,
  dstY: number,
  rampStart: number
): void {
  const { w, h, cov } = glyph;
  for (let gy = 0; gy < h; gy++) {
    const py = dstY + gy;
    if (py < 0 || py >= HEIGHT) continue;
    const rowOff = py * WIDTH;
    const gRowOff = gy * w;
    for (let gx = 0; gx < w; gx++) {
      const level = cov[gRowOff + gx];
      if (level === 0) continue;
      const px = dstX + gx;
      if (px < 0 || px >= WIDTH) continue;
      // Keep darkest/strongest coverage when glyphs slightly overlap at pads
      const existing = canvas[rowOff + px];
      const target = rampStart + level;
      if (
        existing === PALETTE_IDX_WHITE ||
        (existing >= rampStart && existing < rampStart + RAMP_STEPS && target > existing)
      ) {
        canvas[rowOff + px] = target;
      }
    }
  }
}

function clearDigitSlot(canvas: Uint8Array, tileIndex: number): void {
  const x0 = TILE_XS[tileIndex] + DIGIT_BOX_OFFSET_X;
  const x1 = x0 + DIGIT_BOX_W;
  const y0 = TILE_Y + DIGIT_BOX_OFFSET_Y;
  const y1 = y0 + DIGIT_BOX_H;
  for (let y = y0; y < y1; y++) {
    const row = y * WIDTH;
    for (let x = x0; x < x1; x++) {
      canvas[row + x] = PALETTE_IDX_WHITE;
    }
  }
}

function drawDigitString(
  canvas: Uint8Array,
  assets: CachedAssets,
  tileIndex: number,
  text: string,
  useOrange: boolean
): void {
  const isCompact = text.length >= 3;
  const glyphMap = isCompact ? assets.digits3 : assets.digits2;
  const tracking = isCompact ? 4.4 : 6.2;
  const glyphHeight = isCompact ? 35 : 40;
  const rampStart = useOrange ? RAMP_ORANGE_START : RAMP_DARK_START;

  let totalW = 0;
  for (let i = 0; i < text.length; i++) {
    totalW += glyphMap[text[i]].advance;
  }
  totalW -= tracking;

  const tileCx = TILE_XS[tileIndex] + TILE_W / 2;
  const slotCy = TILE_Y + DIGIT_BOX_OFFSET_Y + DIGIT_BOX_H / 2;
  let cursorX = tileCx - totalW / 2;
  const topY = Math.round(slotCy - glyphHeight / 2);

  for (let i = 0; i < text.length; i++) {
    const g = glyphMap[text[i]];
    blitGlyph(
      canvas,
      g,
      Math.round(cursorX - g.pad),
      topY - g.pad,
      rampStart
    );
    cursorX += g.advance;
  }
}

// =============================================================================
// GIF89a + Exact LZW Bit-Stream Encoder
// =============================================================================

class ByteWriter {
  private chunks: Uint8Array[] = [];
  private buf = new Uint8Array(4096);
  private pos = 0;

  writeByte(b: number): void {
    if (this.pos >= this.buf.length) {
      this.flushChunk();
    }
    this.buf[this.pos++] = b & 0xff;
  }

  writeU16LE(v: number): void {
    this.writeByte(v & 0xff);
    this.writeByte((v >> 8) & 0xff);
  }

  writeBytes(data: ArrayLike<number>): void {
    for (let i = 0; i < data.length; i++) {
      this.writeByte(data[i]);
    }
  }

  writeAscii(text: string): void {
    for (let i = 0; i < text.length; i++) {
      this.writeByte(text.charCodeAt(i));
    }
  }

  private flushChunk(): void {
    if (this.pos > 0) {
      this.chunks.push(this.buf.slice(0, this.pos));
      this.pos = 0;
    }
  }

  toUint8Array(): Uint8Array {
    this.flushChunk();
    let total = 0;
    for (const c of this.chunks) total += c.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of this.chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }
}

/**
 * Encodes an indexed pixel array into GIF LZW data sub-blocks.
 * Uses a flat Int32Array hash table (prefix << 8 | k) for fast, GC-free compression
 * with strict GIF bit-width synchronization (`nextCode > (1 << codeSize)`).
 */
function encodeLzwSubBlocks(writer: ByteWriter, pixels: Uint8Array): void {
  writer.writeByte(MIN_CODE_SIZE);

  // Open-addressing hash table sized 8192 (load factor <= 0.5 for max 4096 entries)
  const TABLE_SIZE = 8192;
  const TABLE_MASK = TABLE_SIZE - 1;
  const hashKeys = new Int32Array(TABLE_SIZE);
  const hashVals = new Int16Array(TABLE_SIZE);
  hashKeys.fill(-1);

  let codeSize = MIN_CODE_SIZE + 1; // 6 bits initially
  let nextCode = EOI_CODE + 1; // 34

  let bitBuf = 0;
  let bitCount = 0;
  const subBlock = new Uint8Array(255);
  let subLen = 0;

  const flushSubBlock = (): void => {
    if (subLen > 0) {
      writer.writeByte(subLen);
      for (let i = 0; i < subLen; i++) {
        writer.writeByte(subBlock[i]);
      }
      subLen = 0;
    }
  };

  const emitCode = (code: number): void => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      subBlock[subLen++] = bitBuf & 0xff;
      if (subLen === 255) flushSubBlock();
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  };

  const resetTable = (): void => {
    hashKeys.fill(-1);
    codeSize = MIN_CODE_SIZE + 1;
    nextCode = EOI_CODE + 1;
  };

  emitCode(CLEAR_CODE);

  if (pixels.length > 0) {
    let prefix = pixels[0];
    for (let i = 1; i < pixels.length; i++) {
      const k = pixels[i];
      const key = (prefix << 8) | k;
      let slot = ((key * 2654435761) >>> 19) & TABLE_MASK;
      let found = -1;

      while (true) {
        const stored = hashKeys[slot];
        if (stored === -1) break;
        if (stored === key) {
          found = hashVals[slot];
          break;
        }
        slot = (slot + 1) & TABLE_MASK;
      }

      if (found !== -1) {
        prefix = found;
      } else {
        emitCode(prefix);

        if (nextCode < 4096) {
          hashKeys[slot] = key;
          hashVals[slot] = nextCode;
          nextCode++;
          // Strict GIF89a rule: widen ONLY after adding code === (1 << codeSize)
          if (nextCode > 1 << codeSize && codeSize < 12) {
            codeSize++;
          }
        } else {
          emitCode(CLEAR_CODE);
          resetTable();
        }
        prefix = k;
      }
    }
    emitCode(prefix);
  }

  emitCode(EOI_CODE);

  if (bitCount > 0) {
    subBlock[subLen++] = bitBuf & 0xff;
  }
  flushSubBlock();
  writer.writeByte(0); // block terminator
}

function writeGraphicControlExtension(
  writer: ByteWriter,
  delayCs: number,
  disposal: number
): void {
  writer.writeByte(0x21); // Extension introducer
  writer.writeByte(0xf9); // Graphic Control Label
  writer.writeByte(0x04); // Block size
  writer.writeByte((disposal & 0x07) << 2);
  writer.writeU16LE(delayCs);
  writer.writeByte(0x00); // Transparent color index (unused)
  writer.writeByte(0x00); // Block terminator
}

function writeImageFrame(
  writer: ByteWriter,
  left: number,
  top: number,
  w: number,
  h: number,
  pixels: Uint8Array,
  delayCs: number
): void {
  writeGraphicControlExtension(writer, delayCs, 1); // disposal 1 = do not dispose
  writer.writeByte(0x2c); // Image Descriptor
  writer.writeU16LE(left);
  writer.writeU16LE(top);
  writer.writeU16LE(w);
  writer.writeU16LE(h);
  writer.writeByte(0x00); // Use Global Color Table, non-interlaced
  encodeLzwSubBlocks(writer, pixels);
}

// =============================================================================
// Public API Helpers
// =============================================================================

export function parseCountdownTargetMs(rawTarget: string | null): number {
  if (!rawTarget) return DEFAULT_TARGET_MS;
  // Recover `+` turned into space by URL query decoding before timezone offset
  const normalized = rawTarget.trim().replace(/ (\d{2}:\d{2})$/, "+$1");
  if (!normalized) return DEFAULT_TARGET_MS;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : DEFAULT_TARGET_MS;
}

export function parseFrameCount(rawFrames: string | null): number {
  if (!rawFrames) return DEFAULT_FRAMES;
  const parsed = Number.parseInt(rawFrames, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_FRAMES;
  return Math.max(MIN_FRAMES, Math.min(MAX_FRAMES, parsed));
}

function pad2(n: number): string {
  return n < 10 ? "0" + n : String(n);
}

function splitParts(totalSeconds: number): [string, string, string, string] {
  const s = Math.max(0, totalSeconds);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  return [pad2(days), pad2(hours), pad2(mins), pad2(secs)];
}

function extractRect(
  canvas: Uint8Array,
  left: number,
  top: number,
  w: number,
  h: number
): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const srcOff = (top + y) * WIDTH + left;
    out.set(canvas.subarray(srcOff, srcOff + w), y * w);
  }
  return out;
}

export interface GenerateCountdownGifOptions {
  targetMs: number;
  nowMs: number;
  requestedFrames?: number;
}

export interface GeneratedCountdownGif {
  bytes: Uint8Array;
  frameCount: number;
  launched: boolean;
}

export function generateCountdownGif(
  options: GenerateCountdownGifOptions
): GeneratedCountdownGif {
  const assets = getAssets();
  const requestedFrames = Math.max(
    MIN_FRAMES,
    Math.min(MAX_FRAMES, Math.floor(options.requestedFrames ?? DEFAULT_FRAMES))
  );

  const diffMs = options.targetMs - options.nowMs;
  const launched = diffMs <= 0;
  const remainingSeconds = launched ? 0 : Math.floor(diffMs / 1000);
  const frameCount = launched
    ? 1
    : Math.min(requestedFrames, Math.max(1, remainingSeconds + 1));

  const writer = new ByteWriter();

  // GIF89a Header
  writer.writeAscii("GIF89a");

  // Logical Screen Descriptor
  writer.writeU16LE(WIDTH);
  writer.writeU16LE(HEIGHT);
  // Global Color Table Flag (1) | Color Res (7 -> 8-bit) | Sort (0) | Size (4 -> 2^(4+1)=32)
  writer.writeByte(0xf4);
  writer.writeByte(PALETTE_IDX_CREAM); // Background color index
  writer.writeByte(0x00); // Pixel aspect ratio

  // Global Color Table (32 * 3 = 96 bytes)
  writer.writeBytes(GLOBAL_COLOR_TABLE);

  // NETSCAPE2.0 looping extension only when animated (> 1 frame)
  if (frameCount > 1) {
    writer.writeByte(0x21); // Extension Introducer
    writer.writeByte(0xff); // Application Extension Label
    writer.writeByte(0x0b); // Block size (11)
    writer.writeAscii("NETSCAPE2.0");
    writer.writeByte(0x03); // Sub-block size
    writer.writeByte(0x01); // Loop sub-block ID
    writer.writeU16LE(0); // 0 = infinite loop
    writer.writeByte(0x00); // Block terminator
  }

  // Working canvas initialized from cached base tiles + labels
  const canvas = assets.baseCanvas.slice();
  let prevParts: [string, string, string, string] | null = null;

  for (let frameIdx = 0; frameIdx < frameCount; frameIdx++) {
    const secLeft = Math.max(0, remainingSeconds - frameIdx);
    const frameIsZero = secLeft === 0;
    const parts = splitParts(secLeft);

    if (frameIdx === 0 || prevParts === null) {
      for (let t = 0; t < 4; t++) {
        clearDigitSlot(canvas, t);
        drawDigitString(canvas, assets, t, parts[t], frameIsZero || t === 3);
      }
      writeImageFrame(writer, 0, 0, WIDTH, HEIGHT, canvas, FRAME_DELAY_CS);
    } else {
      let minTile = 4;
      let maxTile = -1;
      for (let t = 0; t < 4; t++) {
        if (parts[t] !== prevParts[t] || (frameIsZero && t < 3)) {
          clearDigitSlot(canvas, t);
          drawDigitString(canvas, assets, t, parts[t], frameIsZero || t === 3);
          if (t < minTile) minTile = t;
          if (t > maxTile) maxTile = t;
        }
      }

      if (maxTile >= minTile) {
        const left = TILE_XS[minTile] + DIGIT_BOX_OFFSET_X;
        const right = TILE_XS[maxTile] + DIGIT_BOX_OFFSET_X + DIGIT_BOX_W;
        const top = TILE_Y + DIGIT_BOX_OFFSET_Y;
        const rectW = right - left;
        const rectH = DIGIT_BOX_H;
        const rectPixels = extractRect(canvas, left, top, rectW, rectH);
        writeImageFrame(
          writer,
          left,
          top,
          rectW,
          rectH,
          rectPixels,
          FRAME_DELAY_CS
        );
      }
    }

    prevParts = parts;
  }

  // GIF Trailer
  writer.writeByte(0x3b);

  return {
    bytes: writer.toUint8Array(),
    frameCount,
    launched,
  };
}

export function handlePublicCountdownGif(
  request: Request,
  now: Date,
  requestId: string
): Response {
  const url = new URL(request.url);
  const targetMs = parseCountdownTargetMs(url.searchParams.get("target"));
  const requestedFrames = parseFrameCount(url.searchParams.get("frames"));

  const headers: Record<string, string> = {
    "Content-Type": "image/gif",
    "Cache-Control":
      "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0",
    "CDN-Cache-Control": "no-store",
    "Cloudflare-CDN-Cache-Control": "no-store",
    Pragma: "no-cache",
    Expires: "0",
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": "*",
    "X-Request-Id": requestId,
  };

  if (request.method.toUpperCase() === "HEAD") {
    return new Response(null, { status: 200, headers });
  }

  const result = generateCountdownGif({
    targetMs,
    nowMs: now.getTime(),
    requestedFrames,
  });

  headers["Content-Length"] = String(result.bytes.byteLength);
  headers["X-Countdown-Frames"] = String(result.frameCount);

  return new Response(result.bytes, {
    status: 200,
    headers,
  });
}
