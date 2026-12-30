// Builds the fragment source for api.fx.createFullscreenShader.
// Injects only what the AI-written shader has not declared itself, so it can
// call ssFbm()/ssNoise2()/... and may or may not declare `vUv` and uniforms.

const LIB_FUNCTIONS = [
  "ssHash21",
  "ssNoise2",
  "ssFbm",
  "ssDomainWarp",
  "ssCoverUv",
  "ssAcesFilm",
  "ssBayer4",
]

const STD_UNIFORMS: ReadonlyArray<readonly [string, string]> = [
  ["float", "uTime"],
  ["float", "uProgress"],
  ["float", "uPhase"],
  ["vec2", "uResolution"],
  ["float", "uAspect"],
  ...[0, 1, 2, 3].flatMap((i) => [
    ["sampler2D", `uRefTex${i}`] as const,
    ["float", `uRefAspect${i}`] as const,
    ["float", `uHasRef${i}`] as const,
  ]),
]

function declares(src: string, qualifier: string, name: string): boolean {
  // matches "uniform float a, uTime;" as well as "uniform highp float uTime;"
  return new RegExp(`\\b${qualifier}\\b[^;(){}]*\\b${name}\\b[^;(){}]*;`).test(src)
}

export function buildFullscreenFragment(rawFrag: string, noiseLib: string): string {
  const code = rawFrag.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")
  let lib = noiseLib
  for (const fn of LIB_FUNCTIONS) {
    // The shader brings its own version: rename ours so both can coexist.
    if (new RegExp(`\\b(?:float|vec2|vec3|vec4)\\s+${fn}\\s*\\(`).test(code)) {
      lib = lib.replace(new RegExp(`\\b${fn}\\b`, "g"), `${fn}_lib`)
    }
  }
  const decls = STD_UNIFORMS.filter(([, n]) => !declares(code, "uniform", n)).map(
    ([t, n]) => `uniform ${t} ${n};`
  )
  if (!declares(code, "varying", "vUv")) decls.push("varying vec2 vUv;")
  return `${lib}\n${decls.join("\n")}\n${rawFrag}`
}
