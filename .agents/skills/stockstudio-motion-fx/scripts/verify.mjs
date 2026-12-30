// Runs the real sandbox runtime in an installed Chrome or Edge and checks the
// behaviour the realism kit promises. Run from the project root.
// Needs: npm i -D esbuild playwright-core
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = process.cwd()
const need = createRequire(path.join(root, "package.json"))
const load = async (name) => {
  const m = await import(pathToFileURL(need.resolve(name)).href)
  return m.default ?? m
}
const esbuild = await load("esbuild")
const { chromium } = await load("playwright-core")
const refs = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "references")
const scene = fs.readFileSync(path.join(refs, "golden-hour.scene.js"), "utf8")
const outDir = path.join(root, "motion-fx-verify")
fs.mkdirSync(outDir, { recursive: true })

const built = await esbuild.build({ entryPoints: [path.join(root, "src/motion/sandbox-runtime.ts")], bundle: true, format: "esm", write: false })
const args = ["--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"]
let browser
for (const opt of [{ channel: "chrome" }, { channel: "msedge" }]) {
  try { browser = await chromium.launch({ ...opt, args }); break } catch {}
}
if (!browser) throw new Error("No installed Chrome or Edge found.")
const page = await browser.newPage()
const logs = []
page.on("console", (m) => { if (m.type() === "error") logs.push(m.text()) })
page.on("pageerror", (e) => logs.push(e.message))
await page.route("http://ss.test/**", (r) => r.request().url().endsWith("/bundle.js")
  ? r.fulfill({ contentType: "text/javascript", body: built.outputFiles[0].text })
  : r.fulfill({ contentType: "text/html", body: '<div id="stage-wrap"><canvas id="stage-canvas"></canvas></div><script type="module" src="/bundle.js"></script>' }))
await page.addInitScript(() => { window.__in = []; addEventListener("message", (e) => window.__in.push(e.data)) })
await page.goto("http://ss.test/")
await page.waitForFunction(() => window.__in.some((m) => m.type === "MOTION_SANDBOX_READY"))

let n = 0
const rpc = (msg, type) => page.evaluate(async ([msg, type]) => {
  postMessage(msg, "*")
  for (;;) {
    const i = window.__in.findIndex((m) => (m.type === type && m.requestId === msg.requestId) || m.type === "MOTION_RUNTIME_ERROR")
    if (i >= 0) return window.__in.splice(i, 1)[0]
    await new Promise((r) => setTimeout(r, 10))
  }
}, [msg, type])
async function loadScene(code, extra = {}) {
  logs.length = 0
  const r = await rpc({ type: "MOTION_LOAD_SCENE", requestId: "L" + ++n, dimension: "3d", code, width: 960, height: 540, fps: 30, durationSec: 6, seamlessLoop: true, transparentBg: false, params: {}, referenceImageDataUrl: null, ...extra }, "MOTION_SCENE_LOADED")
  await page.evaluate(() => postMessage({ type: "MOTION_PLAY_STATE", playing: false, timeSec: 0 }, "*"))
  if (r.ok === false || r.type === "MOTION_RUNTIME_ERROR") throw new Error(r.error)
}
async function frame(t, name, point = [0.5, 0.5]) {
  const r = await rpc({ type: "MOTION_CAPTURE_FRAME", requestId: "C" + ++n, frameIndex: 0, timeSec: t }, "MOTION_FRAME_CAPTURED")
  if (!r.ok) throw new Error(r.error)
  if (name) fs.writeFileSync(path.join(outDir, name), Buffer.from(r.dataUrl.split(",")[1], "base64"))
  const px = await page.evaluate(async ([url, [x, y]]) => {
    const img = new Image(); img.src = url; await img.decode()
    const c = new OffscreenCanvas(img.width, img.height).getContext("2d"); c.drawImage(img, 0, 0)
    return Array.from(c.getImageData(Math.round(x * (img.width - 1)), Math.round(y * (img.height - 1)), 1, 1).data)
  }, [r.dataUrl, point])
  return { url: r.dataUrl, px }
}
let failures = 0
const check = (label, ok, note = "") => {
  if (!ok) failures++
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${note ? "  (" + note + ")" : ""}`)
}
const shaderErrors = () => logs.filter((l) => /Shader Error/.test(l))
const quad = (frag) => `export const dimension="3d";
export function setup(api){ api.fx.createFullscreenShader({ fragmentShader: ${JSON.stringify(frag)} }); return {} }
export function renderAt(){}`

await loadScene(quad("void main(){ gl_FragColor = vec4(vec3(ssFbm(vUv*4.0)),1.0); }"))
await frame(0)
check("shader that calls ssFbm compiles", !shaderErrors().length)
await loadScene(quad("varying vec2 vUv; void main(){ gl_FragColor = vec4(vUv, sin(uTime), 1.0); }"))
await frame(0)
check("shader that declares vUv compiles", !shaderErrors().length)

const grey = await page.evaluate(() => { const c = document.createElement("canvas"); c.width = c.height = 64; const x = c.getContext("2d"); x.fillStyle = "rgb(128,128,128)"; x.fillRect(0, 0, 64, 64); return c.toDataURL() })
await loadScene(quad("void main(){ gl_FragColor = texture2D(uRefTex0, vUv); }"), { referenceImageDataUrl: grey })
const g = (await frame(0)).px
check("uploaded artwork keeps its colour", Math.abs(g[0] - 128) <= 2, "128 -> " + g[0])

await loadScene(`export const dimension="3d";
export function setup(api){ const T=api.THREE;
  api.fx.createFullscreenShader({ depthBackground: true, fragmentShader: "void main(){ gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0); }" });
  api.scene.add(new T.Mesh(new T.BoxGeometry(2,2,2), new T.MeshBasicMaterial({color:"#00ff00", toneMapped:false})));
  api.camera.position.set(0,0,6); api.camera.lookAt(0,0,0); return {} }
export function renderAt(){}`)
const box = (await frame(0, "background.png")).px
check("background shader stays behind solid objects", box[1] > 200 && box[0] < 60, "centre rgb " + box.slice(0, 3))

const lensScene = (on) => `export const dimension="3d";
export function setup(api){ const T=api.THREE; api.scene.background=new T.Color("#000000");
  const card=(x,z,w)=>{ const m=new T.Mesh(new T.PlaneGeometry(w,4), new T.MeshBasicMaterial({color:"#ffffff", toneMapped:false})); m.position.set(x,0,z); api.scene.add(m) };
  card(-1.5, 0, 2); card(9, -30, 12);
  api.camera.position.set(0,0,8); api.camera.lookAt(0,0,0);
  ${on ? "api.fx.dof({ focus: 8, strength: 2, blur: 0.02 });" : ""} return {} }
export function renderAt(){}`
// brightness profile along the middle row: how many pixels are neither black nor white
const soft = async () => {
  const url = (await frame(0)).url
  return page.evaluate(async (url) => {
    const img = new Image(); img.src = url; await img.decode()
    const c = new OffscreenCanvas(img.width, img.height).getContext("2d"); c.drawImage(img, 0, 0)
    const d = c.getImageData(0, img.height >> 1, img.width, 1).data
    const count = (from, to) => { let n = 0; for (let x = from; x < to; x++) if (d[x * 4] > 25 && d[x * 4] < 230) n++; return n }
    return { near: count(0, img.width * 0.45 | 0), far: count(img.width * 0.55 | 0, img.width) }
  }, url)
}
await loadScene(lensScene(false)); const sharp = await soft()
await loadScene(lensScene(true)); const lens = await soft()
check("depth of field blurs the far edge", lens.far > sharp.far + 8, `${sharp.far} -> ${lens.far} soft pixels`)
check("depth of field keeps the focused edge sharp", lens.near <= sharp.near + 3, `${sharp.near} -> ${lens.near}`)

const shadowScene = `export const dimension="3d";
export function setup(api){ const T=api.THREE; api.scene.environment=null;
  const stage=api.layer("stage",{kind:"background"}), hero=api.layer("hero",{kind:"hero"});
  const sun=new T.DirectionalLight(0xffffff,3); sun.position.set(0,8,0.01); sun.castShadow=true; api.scene.add(sun, new T.AmbientLight(0xffffff,0.4));
  const floor=new T.Mesh(new T.PlaneGeometry(12,12),new T.MeshStandardMaterial({color:"#bbbbbb"})); floor.rotation.x=-Math.PI/2; floor.receiveShadow=true; stage.add(floor);
  const box=new T.Mesh(new T.BoxGeometry(2,0.3,2),new T.MeshStandardMaterial()); box.position.y=2; box.castShadow=true; hero.add(box);
  api.camera.position.set(0,5,8); api.camera.lookAt(0,0.5,0); return {} }
export function renderAt(){}`
await loadScene(shadowScene, { layerOrder: ["stage", "hero"] })
const s = (await frame(0, "shadow.png", [0.5, 0.56])).px
check("cross-layer shadow survives the default Z-order", s[0] < 120, "brightness " + s[0])

const t0 = Date.now()
await loadScene(scene)
const a = await frame(1.7, "golden-hour.png")
check("golden hour preset renders without shader errors", !shaderErrors().length, `${Date.now() - t0} ms to load`)
await frame(4.1)
const b = await frame(1.7)
check("same time gives the same pixels", a.url === b.url)
await loadScene(scene, { transparentBg: true })
check("transparent export keeps alpha", (await frame(0, "alpha.png", [0.5, 0.02])).px[3] < 40)
await loadScene(scene, { width: 3840, height: 2160 })
await frame(1.7, "golden-hour-4k.png")
check("renders at 4K", !shaderErrors().length)

const fair = fs.readFileSync(path.join(refs, "pasar-malam.scene.js"), "utf8")
await loadScene(fair, { durationSec: 12 })
await frame(4.34, "pasar-malam.png")
check("night fair scene renders without shader errors", !shaderErrors().length)

await browser.close()
console.log(failures ? `\n${failures} check(s) failed.` : `\nAll checks passed. Frames are in ${outDir}`)
process.exit(failures ? 1 : 0)
