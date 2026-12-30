// Effects 01 (procedural noise), 02 (bump), 03 (wet/dry roughness) and the
// baked half of 04 (crevice AO). Seeded and tileable: same seed, same pixels.
import * as THREE from "three"

export type SurfaceKind = "stone" | "wood" | "paving"

export interface SurfaceOptions {
  color?: string
  groutColor?: string
  /** texture tiling across the mesh UVs */
  repeat?: number | [number, number]
  /** bump depth, 0..2 */
  bump?: number
  /** dry roughness, 0..1 */
  roughness?: number
  /** fraction of the surface that is wet, 0..1 */
  wetness?: number
  seed?: number
}

const SIZE = 512

function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 1442695041)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}

/** value noise that wraps after `px` x `py` cells */
function noise(u: number, v: number, px: number, py: number, seed: number): number {
  const x = u * px
  const y = v * py
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  const at = (i: number, j: number) => hash(((i % px) + px) % px, ((j % py) + py) % py, seed)
  const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx
  const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx
  return a + (b - a) * sy
}

function fbm(u: number, v: number, px: number, py: number, seed: number, octaves = 5): number {
  let sum = 0
  let amp = 0.5
  let norm = 0
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise(u, v, px << i, py << i, seed + i * 101)
    norm += amp
    amp *= 0.5
  }
  return sum / norm
}

const sstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

function blurWrap(src: Float32Array, radius: number): Float32Array {
  const tmp = new Float32Array(src.length)
  const out = new Float32Array(src.length)
  const pass = (a: Float32Array, b: Float32Array, horizontal: boolean) => {
    for (let line = 0; line < SIZE; line++) {
      const idx = (i: number) => {
        const w = ((i % SIZE) + SIZE) % SIZE
        return horizontal ? line * SIZE + w : w * SIZE + line
      }
      let sum = 0
      for (let i = -radius; i <= radius; i++) sum += a[idx(i)]
      for (let i = 0; i < SIZE; i++) {
        b[idx(i)] = sum / (radius * 2 + 1)
        sum += a[idx(i + radius + 1)] - a[idx(i - radius)]
      }
    }
  }
  pass(src, tmp, true)
  pass(tmp, out, false)
  return out
}

function dataTexture(data: Uint8Array, srgb: boolean, repeat: [number, number]): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(repeat[0], repeat[1])
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 8
  tex.needsUpdate = true
  return tex
}

export function createSurfaceMaterial(
  kind: SurfaceKind,
  opts: SurfaceOptions = {}
): { material: THREE.MeshPhysicalMaterial; textures: THREE.Texture[] } {
  const seed = opts.seed ?? 7
  const bump = opts.bump ?? 1
  const dryRough = opts.roughness ?? (kind === "wood" ? 0.6 : 0.85)
  const wetness = Math.min(1, Math.max(0, opts.wetness ?? 0))
  const rep = opts.repeat ?? 1
  const repeat: [number, number] = typeof rep === "number" ? [rep, rep] : rep
  // Hex colours are meant as display (sRGB) values: write them back as sRGB.
  const toRgb = (hex: string) => {
    const c = new THREE.Color(hex).convertLinearToSRGB()
    return [c.r * 255, c.g * 255, c.b * 255]
  }
  const base = toRgb(opts.color ?? (kind === "wood" ? "#8a5a32" : "#8d877d"))
  const grout = toRgb(opts.groutColor ?? "#4a463f")

  const height = new Float32Array(SIZE * SIZE)
  const tone = new Float32Array(SIZE * SIZE)
  const groutMask = new Float32Array(SIZE * SIZE)

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x
      const u = x / SIZE
      const v = y / SIZE
      if (kind === "wood") {
        const warp = fbm(u, v, 3, 6, seed, 4)
        const ring = 0.5 + 0.5 * Math.sin((v * 14 + warp * 4) * Math.PI * 2)
        const grain = noise(u, v, 8, 256, seed + 5)
        height[i] = ring * 0.35 + grain * 0.25
        tone[i] = 0.72 + ring * 0.34 + (grain - 0.5) * 0.3
      } else if (kind === "stone") {
        const n = fbm(u, v, 6, 6, seed)
        const pit = sstep(0.62, 0.8, fbm(u, v, 24, 24, seed + 9, 3))
        height[i] = n - pit * 0.35
        tone[i] = 0.6 + n * 0.8 - pit * 0.2
      } else {
        const rows = 4
        const cols = 4
        const row = Math.floor(v * rows)
        const su = u * cols + (row % 2) * 0.5
        const col = Math.floor(su) % cols
        const du = Math.min(su - Math.floor(su), 1 - (su - Math.floor(su))) / cols
        const dv = Math.min(v * rows - row, 1 - (v * rows - row)) / rows
        const edge = Math.min(du, dv) + (noise(u, v, 40, 40, seed + 3) - 0.5) * 0.008
        const tile = sstep(0.004, 0.016, edge)
        const n = fbm(u, v, 12, 12, seed)
        height[i] = tile * (0.7 + n * 0.3) + (1 - tile) * (n * 0.12)
        tone[i] = 0.75 + hash(col, row, seed) * 0.35 + (n - 0.5) * 0.5
        groutMask[i] = 1 - tile
      }
    }
  }

  const blurred = blurWrap(height, 10)
  const colorData = new Uint8Array(SIZE * SIZE * 4)
  const normalData = new Uint8Array(SIZE * SIZE * 4)
  const ormData = new Uint8Array(SIZE * SIZE * 4)
  const slope = bump * (kind === "wood" ? 2.5 : 7)

  // wetness is a coverage fraction: pick the threshold from the noise histogram
  const wetNoise = new Float32Array(SIZE * SIZE)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x
      // low areas (grout, pits) fill with water first
      wetNoise[i] = fbm(x / SIZE, y / SIZE, 4, 4, seed + 77, 4) - (height[i] - blurred[i]) * 0.15
    }
  }
  const sorted = Float32Array.from(wetNoise).sort()
  const threshold = sorted[Math.min(sorted.length - 1, Math.floor(wetness * sorted.length))]

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x
      const p = i * 4
      const wet = wetness <= 0 ? 0 : 1 - sstep(threshold - 0.02, threshold + 0.02, wetNoise[i])
      const g = groutMask[i]
      const darken = 1 - wet * 0.42
      for (let c = 0; c < 3; c++) {
        colorData[p + c] = Math.min(255, Math.max(0, (base[c] * (1 - g) + grout[c] * g) * tone[i] * darken))
      }
      colorData[p + 3] = 255

      const xl = y * SIZE + ((x - 1 + SIZE) % SIZE)
      const xr = y * SIZE + ((x + 1) % SIZE)
      const yd = ((y - 1 + SIZE) % SIZE) * SIZE + x
      const yu = ((y + 1) % SIZE) * SIZE + x
      const flat = 1 - wet * 0.85
      const nx = (height[xl] - height[xr]) * slope * flat
      const ny = (height[yd] - height[yu]) * slope * flat
      const len = Math.hypot(nx, ny, 1)
      normalData[p] = (nx / len) * 127.5 + 127.5
      normalData[p + 1] = (ny / len) * 127.5 + 127.5
      normalData[p + 2] = (1 / len) * 127.5 + 127.5
      normalData[p + 3] = 255

      const ao = Math.min(1, Math.max(0.15, 1 - Math.max(0, blurred[i] - height[i]) * 2.6))
      ormData[p] = ao * 255 // aoMap reads R
      ormData[p + 1] = (dryRough * (1 - wet) + 0.05 * wet) * 255 // roughnessMap reads G
      ormData[p + 2] = 0
      ormData[p + 3] = 255
    }
  }

  const map = dataTexture(colorData, true, repeat)
  const normalMap = dataTexture(normalData, false, repeat)
  const orm = dataTexture(ormData, false, repeat)
  const material = new THREE.MeshPhysicalMaterial({
    map,
    normalMap,
    roughnessMap: orm,
    aoMap: orm,
    roughness: 1,
    metalness: 0,
  })
  return { material, textures: [map, normalMap, orm] }
}
