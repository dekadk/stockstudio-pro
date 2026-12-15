// =============================================================================
// StockStudio Pro — Motion Studio Style Registry (Foundation Set for Phase 1)
//
// `auto` is the default option. Additional curated styles can be plugged into
// `MOTION_STYLES` in Phase 3 without touching any UI or engine code.
// =============================================================================

import type { MotionStyleDefinition } from "./types"

export const MOTION_STYLES: MotionStyleDefinition[] = [
  {
    id: "auto",
    name: "Auto (Recommended)",
    category: "Auto",
    enginePreference: "auto",
    summary:
      "Automatically selects the optimal 2D vector, 2.5D parallax, or 3D/GLSL motion style based on your theme and reference assets.",
    tags: ["Adaptive", "2D & 3D", "Smart Composition"],
    styleDirective:
      "AUTOMATIC DIRECTOR CHOICE: Analyze the user's theme/keyword and reference assets, then choose the strongest commercial microstock aesthetic (crisp 2D flat motion graphics, kinetic HUD/infographic, or procedural 3D/GLSL lighting) with expressive easing, rich visual hierarchy, and broadcast-grade color harmony.",
    previewSpec: {
      id: "style-preview-auto",
      dimension: "2d",
      defaultConfig: { durationSec: 5, fps: 30, transparentBg: false },
      starterCode: `export function renderAt(t, api) {
  const { ctx, width, height, progress, tau } = api;
  const cx = width * 0.5, cy = height * 0.5, u = Math.min(width, height);
  const ph = progress * tau;
  const grad = ctx.createRadialGradient(cx, cy, u * 0.04, cx, cy, u * 0.72);
  grad.addColorStop(0, "#232833");
  grad.addColorStop(1, "#111316");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  for (let i = 0; i < 4; i++) {
    const r = u * (0.14 + i * 0.075);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(ph * (i % 2 === 0 ? 1 : -1) + i * 0.6);
    ctx.strokeStyle = i % 2 === 0 ? "rgba(254,147,0,0.55)" : "rgba(56,189,248,0.42)";
    ctx.lineWidth = u * 0.009;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 1.35);
    ctx.stroke();
    ctx.restore();
  }

  const pulse = 1 + Math.sin(ph * 2) * 0.07;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(pulse, pulse);
  ctx.fillStyle = "#FE9300";
  ctx.beginPath();
  ctx.roundRect(-u * 0.13, -u * 0.065, u * 0.26, u * 0.13, u * 0.065);
  ctx.fill();
  ctx.fillStyle = "#111316";
  ctx.font = \`800 \${Math.round(u * 0.052)}px Inter, Segoe UI, sans-serif\`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("AUTO", 0, 1);
  ctx.restore();
}`,
    },
  },
  {
    id: "flat-vector-motion",
    name: "2D Flat Vector & Icon Motion",
    category: "2D Motion",
    enginePreference: "2d",
    summary:
      "Crisp flat vector motion with smooth spring/overshoot easing — ideal for transparent alpha icons, stickers, and commercial illustrations.",
    tags: ["2D Vector", "Spring Easing", "Alpha Ready"],
    styleDirective:
      "2D FLAT VECTOR MOTION: Crisp geometric shapes, clean rounded strokes, layered flat depth, expressive spring/overshoot easing (`easeOutBack` / `easeInOutQuint`), secondary orbital accents, and zero muddy gradients.",
    previewSpec: {
      id: "style-preview-flat-vector",
      dimension: "2d",
      defaultConfig: { durationSec: 4, fps: 30, transparentBg: true },
      starterCode: `export function renderAt(t, api) {
  const { ctx, width, height, progress, tau } = api;
  const cx = width * 0.5, cy = height * 0.5, u = Math.min(width, height);
  const ph = progress * tau;
  for (let i = 0; i < 6; i++) {
    const a = ph + (i / 6) * tau;
    const rad = u * 0.28 + Math.sin(ph * 2 + i) * u * 0.015;
    ctx.fillStyle = i % 2 === 0 ? "#FE9300" : "#00D395";
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad, u * 0.022, 0, tau);
    ctx.fill();
  }
  ctx.save();
  ctx.translate(cx, cy + Math.sin(ph) * u * 0.02);
  ctx.fillStyle = "#1E222A";
  ctx.strokeStyle = "#FE9300";
  ctx.lineWidth = u * 0.018;
  ctx.beginPath();
  ctx.roundRect(-u * 0.16, -u * 0.16, u * 0.32, u * 0.32, u * 0.08);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#FE9300";
  ctx.beginPath();
  ctx.moveTo(-u * 0.04, -u * 0.06);
  ctx.lineTo(u * 0.07, 0);
  ctx.lineTo(-u * 0.04, u * 0.06);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}`,
    },
  },
  {
    id: "kinetic-typography-hud",
    name: "2D Kinetic Typography & Infographic HUD",
    category: "2D Motion",
    enginePreference: "2d",
    summary:
      "Broadcast titles, lower-thirds, and clean KPI data graphics with staged quintic reveals and readable holds.",
    tags: ["Typography", "Infographic", "Broadcast"],
    styleDirective:
      "2D KINETIC TYPOGRAPHY & DATA HUD: Crisp editorial sans-serif hierarchy, masked slide-up reveals with quintic easing, animated accent bars/counters, and generous readable hold time.",
    previewSpec: {
      id: "style-preview-kinetic-hud",
      dimension: "2d",
      defaultConfig: { durationSec: 5, fps: 30, transparentBg: false },
      starterCode: `export function renderAt(t, api) {
  const { ctx, width, height, progress, tau, math } = api;
  const u = Math.min(width, height);
  ctx.fillStyle = "#12151B";
  ctx.fillRect(0, 0, width, height);
  const env = math.easeOutQuint(math.clamp(progress * 3.2, 0, 1)) * (1 - math.easeInOutCubic(math.clamp((progress - 0.78) / 0.2, 0, 1)));
  const x0 = width * 0.14;
  const y0 = height * 0.38;
  ctx.fillStyle = "#FE9300";
  ctx.fillRect(x0, y0, u * 0.022, u * 0.24 * env);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0 + u * 0.04, y0 - u * 0.02, width * 0.72 * Math.max(0.05, env), u * 0.3);
  ctx.clip();
  ctx.fillStyle = "#FFFFFF";
  ctx.font = \`800 \${Math.round(u * 0.095)}px Inter, Segoe UI, sans-serif\`;
  ctx.fillText("MOTION STUDIO", x0 + u * 0.05, y0 + u * 0.11);
  ctx.fillStyle = "#989BA2";
  ctx.font = \`600 \${Math.round(u * 0.048)}px Inter, Segoe UI, sans-serif\`;
  ctx.fillText("KINETIC BROADCAST GRAPHICS", x0 + u * 0.05, y0 + u * 0.2);
  ctx.restore();
  const barW = width * 0.72;
  ctx.fillStyle = "rgba(255,255,255,0.08)";
  ctx.fillRect(x0, height * 0.72, barW, u * 0.024);
  ctx.fillStyle = "#00D395";
  ctx.fillRect(x0, height * 0.72, barW * (0.25 + 0.65 * (0.5 + 0.5 * Math.sin(progress * tau))), u * 0.024);
}`,
    },
  },
  {
    id: "seamless-abstract-bg",
    name: "2D Seamless Abstract Background",
    category: "2D Motion",
    enginePreference: "2d",
    summary:
      "Seamless geometric ribbon waves, soft bokeh, and flowing atmospheric gradients built for 4K stock video portfolios.",
    tags: ["Background", "Seamless Loop", "4K Ready"],
    styleDirective:
      "2D SEAMLESS ABSTRACT BACKGROUND: Layered harmonic ribbon waves, soft atmospheric glow gradients, subtle floating bokeh particles, strictly periodic over `api.progress * api.tau`.",
    previewSpec: {
      id: "style-preview-abstract-bg",
      dimension: "2d",
      defaultConfig: { durationSec: 6, fps: 30, transparentBg: false },
      starterCode: `export function renderAt(t, api) {
  const { ctx, width, height, progress, tau } = api;
  const ph = progress * tau;
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, "#0F1420");
  bg.addColorStop(1, "#1C1428");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);
  for (let l = 0; l < 7; l++) {
    ctx.beginPath();
    for (let x = 0; x <= width; x += 12) {
      const nx = x / width;
      const y = height * (0.28 + l * 0.075) + Math.sin(nx * 5 + ph + l * 0.55) * height * 0.07;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = l % 2 === 0 ? "rgba(254,147,0,0.48)" : "rgba(56,189,248,0.42)";
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }
}`,
    },
  },
  {
    id: "tactile-3d-studio",
    name: "3D Tactile Clay & Soft Studio",
    category: "3D & Shader",
    enginePreference: "3d",
    summary:
      "Soft matte 3D studio diorama forms with warm directional lighting, subtle contact shadows, and smooth harmonic motion.",
    tags: ["3D Three.js", "Soft Clay", "Product Look"],
    styleDirective:
      "3D TACTILE MATTE STUDIO: Rounded sculptural Three.js forms (`MeshPhysicalMaterial` with soft matte roughness 0.55–0.75, subtle clearcoat/sheen), warm key light + cool fill light, soft contact shadows, and gentle harmonic levitation.",
    previewSpec: {
      id: "style-preview-tactile-3d",
      dimension: "3d",
      defaultConfig: { durationSec: 6, fps: 30, transparentBg: false },
      starterCode: `export function setup(api) {
  const THREE = api.THREE;
  api.scene.background = new THREE.Color("#F2ECE1");
  const amb = new THREE.AmbientLight("#FFFFFF", 1.35);
  const key = new THREE.DirectionalLight("#FFF4E0", 2.2);
  key.position.set(4, 6, 5);
  const rim = new THREE.DirectionalLight("#93C5FD", 1.1);
  rim.position.set(-4, 3, -3);
  api.scene.add(amb, key, rim);

  const group = new THREE.Group();
  const torus = new THREE.Mesh(
    new THREE.TorusGeometry(1.05, 0.36, 32, 80),
    new THREE.MeshPhysicalMaterial({ color: "#E07A5F", roughness: 0.58, clearcoat: 0.15 })
  );
  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(0.54, 40, 40),
    new THREE.MeshPhysicalMaterial({ color: "#81B29A", roughness: 0.52, clearcoat: 0.2 })
  );
  group.add(torus, sphere);
  api.scene.add(group);
  api.camera.position.set(0, 0.8, 4.6);
  api.camera.lookAt(0, 0, 0);
  return { group, torus, sphere };
}
export function renderAt(t, api) {
  const ph = api.progress * api.tau;
  api.state.torus.rotation.x = 0.55 + Math.sin(ph) * 0.35;
  api.state.torus.rotation.y = ph;
  api.state.sphere.position.y = Math.sin(ph * 2) * 0.24;
}`,
    },
  },
  {
    id: "glass-optics-shader",
    name: "3D Glass, Crystal & Optical Shader",
    category: "3D & Shader",
    enginePreference: "3d",
    summary:
      "Prismatic transmissive glass, crystal refraction, and cinematic WebGL2/GLSL optical shaders.",
    tags: ["3D WebGL2", "Glass & Light", "GLSL Shader"],
    styleDirective:
      "3D PRISMATIC GLASS & OPTICAL SHADER: Transmissive physical glass (`transmission: 0.92`, `ior: 1.48`, `thickness: 1.4`, `iridescence: 0.6`) or custom GLSL optical shaders with crisp specular rim highlights and smooth orbital camera choreography.",
    previewSpec: {
      id: "style-preview-glass-3d",
      dimension: "3d",
      defaultConfig: { durationSec: 6, fps: 30, transparentBg: false },
      starterCode: `export function setup(api) {
  const THREE = api.THREE;
  api.scene.background = new THREE.Color("#0E131D");
  api.scene.add(new THREE.AmbientLight("#64748B", 1.1));
  const l1 = new THREE.PointLight("#FE9300", 42, 16);
  l1.position.set(3, 2.5, 3);
  const l2 = new THREE.PointLight("#38BDF8", 45, 16);
  l2.position.set(-3, -2, 3);
  api.scene.add(l1, l2);

  const gem = new THREE.Mesh(
    new THREE.IcosahedronGeometry(1.25, 0),
    new THREE.MeshPhysicalMaterial({
      color: "#E0F2FE",
      roughness: 0.08,
      metalness: 0.1,
      transmission: 0.85,
      thickness: 1.5,
      ior: 1.5,
      clearcoat: 1
    })
  );
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(1.85, 0.03, 16, 100),
    new THREE.MeshBasicMaterial({ color: "#FE9300" })
  );
  ring.rotation.x = 1.15;
  api.scene.add(gem, ring);
  api.camera.position.set(0, 0.4, 4.8);
  api.camera.lookAt(0, 0, 0);
  return { gem, ring };
}
export function renderAt(t, api) {
  const ph = api.progress * api.tau;
  api.state.gem.rotation.y = ph;
  api.state.gem.rotation.x = Math.sin(ph) * 0.4;
  api.state.ring.rotation.z = -ph;
}`,
    },
  },
]

export function getMotionStyleById(id: string): MotionStyleDefinition {
  return MOTION_STYLES.find((s) => s.id === id) ?? MOTION_STYLES[0]
}
