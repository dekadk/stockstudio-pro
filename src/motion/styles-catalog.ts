// =============================================================================
// StockStudio Pro — 16 Curated Master Motion Styles
//
// Curated canonical templates and craft guides (zero external Blender/Audio
// runtime dependencies, with 16 distinct live WYSIWYG preview scenes).
// =============================================================================

import type { MotionStyleDefinition } from "./types"

export const MOTION_STYLES: MotionStyleDefinition[] = [
  // 1. AUTO (SMART MOTION COMPOSER)
  {
    id: "auto",
    name: "Auto (Recommended)",
    category: "Auto",
    enginePreference: "auto",
    summary:
      "Automatically composes the ideal surface, easing grammar, and lighting rig (2D, 2.5D, or 3D/GLSL) for your theme.",
    tags: ["Smart Stack", "2D & 3D", "Anti-Slop Timing"],
    styleDirective: `STOCKSTUDIO AUTO DIRECTOR STACK:
- Select the strongest medium for the user's brief (crisp 2D vector morph, 2.5D multiplane parallax, kinetic editorial typography, procedural 3D Three.js stage, or WebGL2 GLSL shader).
- Enforce the studio direction bar: every single frame must work as a standalone poster; zero dead holds, zero un-eased linear slides, zero popping; layer primary focal action + subtle secondary follow-through; maintain crisp contrast and balanced negative space.`,
    previewSpec: {
      id: "motion-preview-auto",
      dimension: "2d",
      defaultConfig: { durationSec: 5, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "2d";
export function renderAt(t, api) {
  const { width, height, progress, tau, layer, transparentBg } = api;
  const cx = width * 0.5, cy = height * 0.5, u = Math.min(width, height);
  const ph = progress * tau;
  const pulse = 1 + Math.sin(ph * 2) * 0.065;

  layer("bg", { label: "Background", kind: "background" }, (ctx) => {
    if (transparentBg) return;
    const grad = ctx.createRadialGradient(cx, cy, u * 0.04, cx, cy, u * 0.72);
    grad.addColorStop(0, "#232834");
    grad.addColorStop(1, "#101216");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  });

  layer("orbital-rings", { label: "Orbital Rings", kind: "fx" }, (ctx) => {
    for (let i = 0; i < 4; i++) {
      const r = u * (0.15 + i * 0.072);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(ph * (i % 2 === 0 ? 1 : -1) + i * 0.65);
      ctx.strokeStyle = i % 2 === 0 ? "rgba(254,147,0,0.6)" : "rgba(56,189,248,0.45)";
      ctx.lineWidth = u * 0.009;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 1.32);
      ctx.stroke();
      ctx.restore();
    }
  });

  layer("hero-pill", { label: "Brand Capsule", kind: "hero" }, (ctx) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(pulse, pulse);
    ctx.fillStyle = "#FE9300";
    ctx.beginPath();
    ctx.roundRect(-u * 0.14, -u * 0.068, u * 0.28, u * 0.136, u * 0.068);
    ctx.fill();
    ctx.restore();
  });

  layer("title-auto", { label: 'Text: "AUTO"', kind: "text" }, (ctx) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(pulse, pulse);
    ctx.fillStyle = "#111316";
    ctx.font = \`800 \${Math.round(u * 0.052)}px Inter, Segoe UI, sans-serif\`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("AUTO", 0, 1);
    ctx.restore();
  });
}`,
    },
  },

  // 2. AD MORPH & BRAND SHAPE REVEAL (`ad-morph-2d.html` / `ad-morph.md`)
  {
    id: "ad-morph",
    name: "Ad Morph & Brand Shape Reveal",
    category: "2D Motion",
    enginePreference: "2d",
    summary:
      "Bold flat brand color fields where geometric shapes expand into seamless full-frame portals with hard offset shadows.",
    tags: ["Brand Motion", "Shape Morph", "Flat Brand"],
    styleDirective: `MOTION STYLE — AD MORPH (ad-morph-2d):
- Medium: Bold flat illustrated color fields with crisp geometric vector silhouettes and hard flat offset shadows (4–8px at 1080p, zero muddy blur).
- Choreography: Transition focal shapes smoothly via expanding circular/rounded-rect clip portals; stagger hero elements by 60–110ms using quintic/back overshoot (\`easeOutBack\` / \`easeInOutQuint\`).
- Framing: Keep 1 dominant hero silhouette centered in generous breathing room (safe margin >= 10% of frame).`,
    previewSpec: {
      id: "motion-preview-admorph",
      dimension: "2d",
      defaultConfig: { durationSec: 5, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "2d";
export function renderAt(t, api) {
  const { width, height, progress, tau, math, layer, transparentBg } = api;
  const cx = width * 0.5, cy = height * 0.5, u = Math.min(width, height);
  const cycle = (progress * 2) % 1;
  const secondHalf = progress >= 0.5;
  const bgA = secondHalf ? "#F4EFE6" : "#161B26";
  const bgB = secondHalf ? "#161B26" : "#F4EFE6";
  const accA = secondHalf ? "#E05A37" : "#FE9300";
  const accB = secondHalf ? "#FE9300" : "#E05A37";

  const drawHero = (ctx, accent, darkText, ph) => {
    const bob = Math.sin(ph) * u * 0.025;
    const sz = u * 0.28;
    ctx.fillStyle = "rgba(0,0,0,0.22)";
    ctx.beginPath();
    ctx.roundRect(cx - sz * 0.5 + u * 0.02, cy - sz * 0.5 + bob + u * 0.02, sz, sz, sz * 0.26);
    ctx.fill();
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.roundRect(cx - sz * 0.5, cy - sz * 0.5 + bob, sz, sz, sz * 0.26);
    ctx.fill();
    ctx.fillStyle = darkText ? "#111316" : "#FFFFFF";
    ctx.beginPath();
    ctx.arc(cx, cy + bob, sz * 0.22, 0, tau);
    ctx.fill();
  };

  layer("bg", { label: "Color Field Backdrop", kind: "background" }, (ctx) => {
    if (transparentBg) return;
    ctx.fillStyle = bgA;
    ctx.fillRect(0, 0, width, height);
  });

  layer("hero-shape", { label: "Brand Morph Shape", kind: "hero" }, (ctx) => {
    drawHero(ctx, accA, !secondHalf, progress * tau);
  });

  const portalT = math.easeInOutQuint(math.clamp((cycle - 0.52) / 0.44, 0, 1));
  layer("portal-reveal", { label: "Portal Reveal Cut", kind: "fx" }, (ctx) => {
    if (portalT <= 0.001) return;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, portalT * Math.hypot(width, height) * 0.6, 0, tau);
    ctx.clip();
    if (!transparentBg) {
      ctx.fillStyle = bgB;
      ctx.fillRect(0, 0, width, height);
    }
    drawHero(ctx, accB, secondHalf, progress * tau + 1.2);
    ctx.restore();
  });
}`,
    },
  },

  // 3. KINETIC REEL & BROADCAST TYPE (`kinetic-reel-2d.html` / `kinetic-reel.md`)
  {
    id: "kinetic-reel",
    name: "Kinetic Reel & Broadcast Type",
    category: "2D Motion",
    enginePreference: "2d",
    summary:
      "High-energy masked word-by-word reveals, editorial lower-thirds, and rhythmic accent rules with crisp readability.",
    tags: ["Typography", "Lower-Third", "Editorial"],
    styleDirective: `MOTION STYLE — KINETIC REEL (kinetic-reel-2d):
- Typography: Bold geometric display headlines paired with tracked uppercase micro-labels; reveal words from behind invisible baseline clip masks (\`easeOutQuint\`, 70ms per-word stagger).
- Timing Bar: Minimum hold time 1.4s per phrase so text can be read twice comfortably; pair text reveals with crisp expanding accent rules or kinetic framing brackets.`,
    previewSpec: {
      id: "motion-preview-kinetic",
      dimension: "2d",
      defaultConfig: { durationSec: 5, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "2d";
export function renderAt(t, api) {
  const { width, height, progress, tau, math, layer, transparentBg } = api;
  const u = Math.min(width, height);
  const inT = math.easeOutQuint(math.clamp(progress * 3.4, 0, 1));
  const outT = math.easeInOutCubic(math.clamp((progress - 0.8) / 0.2, 0, 1));
  const env = inT * (1 - outT);
  const x0 = width * 0.12, y0 = height * 0.34;

  layer("bg", { label: "Studio Backdrop", kind: "background" }, (ctx) => {
    if (transparentBg) return;
    ctx.fillStyle = "#101319";
    ctx.fillRect(0, 0, width, height);
  });

  layer("accent-rules", { label: "Kinetic Rules & Bar", kind: "fx" }, (ctx) => {
    ctx.fillStyle = "#FE9300";
    ctx.fillRect(x0, y0, u * 0.022, u * 0.28 * env);
    ctx.fillStyle = "rgba(255,255,255,0.12)";
    ctx.fillRect(x0, height * 0.74, width * 0.76, u * 0.014);
    ctx.fillStyle = "#38BDF8";
    ctx.fillRect(x0, height * 0.74, width * 0.76 * (0.2 + 0.75 * (0.5 + 0.5 * Math.sin(progress * tau))), u * 0.014);
  });

  layer("word-kinetic", { label: 'Text: "KINETIC"', kind: "text" }, (ctx) => {
    const wEnv = math.easeOutQuint(math.clamp(progress * 3.6, 0, 1)) * (1 - outT);
    const wy = y0;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0 + u * 0.045, wy - u * 0.02, width * 0.76, u * 0.14);
    ctx.clip();
    ctx.fillStyle = "#FFFFFF";
    ctx.font = \`800 \${Math.round(u * 0.115)}px Inter, Segoe UI, sans-serif\`;
    ctx.fillText("KINETIC", x0 + u * 0.05, wy + u * 0.105 + (1 - wEnv) * u * 0.13);
    ctx.restore();
  });

  layer("word-studio", { label: 'Text: "STUDIO"', kind: "text" }, (ctx) => {
    const wEnv = math.easeOutQuint(math.clamp((progress - 0.07) * 3.6, 0, 1)) * (1 - outT);
    const wy = y0 + u * 0.135;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0 + u * 0.045, wy - u * 0.02, width * 0.76, u * 0.14);
    ctx.clip();
    ctx.fillStyle = "#FE9300";
    ctx.font = \`800 \${Math.round(u * 0.115)}px Inter, Segoe UI, sans-serif\`;
    ctx.fillText("STUDIO", x0 + u * 0.05, wy + u * 0.105 + (1 - wEnv) * u * 0.13);
    ctx.restore();
  });
}`,
    },
  },

  // 4. LIQUID GLASS & GLSL SHADER FX (`shader-fx-webgl.html` / `03-shaders-transitions`)
  {
    id: "liquid-glass-shader",
    name: "Liquid Glass & GLSL Shader FX",
    category: "3D & Shader",
    enginePreference: "3d",
    summary:
      "Procedural WebGL2 GLSL shaders featuring refractive liquid glass, chrome mercury caustics, and silky optical gradients.",
    tags: ["GLSL Shader", "Liquid Glass", "WebGL2"],
    styleDirective: `MOTION STYLE — LIQUID GLASS & GLSL SHADERS (shader-fx-webgl):
- Engine: Build a custom GLSL \`THREE.ShaderMaterial\` (fullscreen quad or high-subdivision refractive surface) computing smooth SDF/domain-warped FBM liquid normals, Fresnel rim dispersion, and specular highlights.
- Quality Bar: Avoid harsh banding by adding subtle dither/smoothstep anti-aliasing; ensure all wave phases use integer multiples of \`api.progress * api.tau\` for a 100% seamless loop.`,
    previewSpec: {
      id: "motion-preview-glsl",
      dimension: "3d",
      defaultConfig: { durationSec: 6, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "3d";
export function setup(api) {
  const THREE = api.THREE;
  const uniforms = {
    uPhase: { value: 0 },
    uAspect: { value: api.width / Math.max(1, api.height) }
  };
  const mat = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms,
    vertexShader: \`varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }\`,
    fragmentShader: \`
      varying vec2 vUv;
      uniform float uPhase;
      uniform float uAspect;
      void main() {
        vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0) * 2.2;
        for (int i = 1; i < 5; i++) {
          float fi = float(i);
          p.x += 0.32 / fi * sin(fi * 2.4 * p.y + uPhase);
          p.y += 0.32 / fi * cos(fi * 2.4 * p.x + uPhase);
        }
        float caustic = 0.5 + 0.5 * sin(p.x * 2.8 + p.y * 2.2);
        float spec = pow(max(0.0, sin(p.x * 3.5) * cos(p.y * 3.5)), 5.0);
        vec3 deep = vec3(0.05, 0.08, 0.14);
        vec3 cyan = vec3(0.20, 0.72, 0.96);
        vec3 amber = vec3(0.99, 0.58, 0.05);
        vec3 col = mix(deep, cyan, caustic * 0.72);
        col = mix(col, amber, smoothstep(0.55, 0.98, caustic) * 0.68);
        col += vec3(0.95, 0.98, 1.0) * spec * 0.55;
        gl_FragColor = vec4(col, 1.0);
      }
    \`
  });
  const bgGroup = api.layer("liquid-caustics", { label: "Liquid Glass Shader", kind: "background" });
  if (bgGroup && bgGroup.userData && bgGroup.userData.__ssLayer) {
    bgGroup.userData.__ssLayer.isClipSpace = true;
  }
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  (bgGroup || api.scene).add(quad);
  return { uniforms };
}
export function renderAt(t, api) {
  api.state.uniforms.uPhase.value = api.progress * api.tau;
  api.state.uniforms.uAspect.value = api.width / Math.max(1, api.height);
}`,
    },
  },

  // 5. FLUID SWIRL & AMBIENT PARTICLES (`particles-fluid-2d.html` / `04-particles-fluid-bg`)
  {
    id: "fluid-particles-bg",
    name: "Fluid Swirl & Ambient Particles",
    category: "2D Motion",
    enginePreference: "2d",
    summary:
      "Luminous curl-flow vector ribbons, bokeh particles, and atmospheric trails designed for 4K seamless stock backdrops.",
    tags: ["Particles", "Vector Flow", "4K Backdrop"],
    styleDirective: `MOTION STYLE — PARTICLES & FLUID FLOW (particles-fluid-2d):
- Field Architecture: Drive 150–600 deterministic particles or multi-strand silk ribbons using curl/simplex flow fields (\`api.math.noise3D\`) layered with depth-scaled bokeh blur/opacity and additive glow accents.
- Loop Math: Blend dual-phase or circular noise coordinates \`(cos(phase), sin(phase))\` so every particle trajectory loops seamlessly without sudden resets.`,
    previewSpec: {
      id: "motion-preview-particles",
      dimension: "2d",
      defaultConfig: { durationSec: 6, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "2d";
export function renderAt(t, api) {
  const { width, height, progress, tau, layer, transparentBg } = api;
  const ph = progress * tau, u = Math.min(width, height);

  layer("bg", { label: "Deep Space Backdrop", kind: "background" }, (ctx) => {
    if (transparentBg) return;
    const bg = ctx.createLinearGradient(0, 0, width, height);
    bg.addColorStop(0, "#070B14");
    bg.addColorStop(1, "#151026");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
  });

  layer("silk-ribbons", { label: "Curl Flow Ribbons", kind: "hero" }, (ctx) => {
    ctx.globalCompositeOperation = "lighter";
    for (let s = 0; s < 6; s++) {
      ctx.beginPath();
      for (let x = 0; x <= width; x += 10) {
        const nx = x / width;
        const y = height * (0.26 + s * 0.09) +
          Math.sin(nx * 5.2 + ph + s * 0.7) * u * 0.085 +
          Math.cos(nx * 9.0 - ph * 2 + s) * u * 0.03;
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = s % 2 === 0 ? "rgba(56,189,248,0.38)" : "rgba(254,147,0,0.36)";
      ctx.lineWidth = u * 0.012;
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
  });

  layer("bokeh-particles", { label: "Bokeh Particles", kind: "fx" }, (ctx) => {
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < 36; i++) {
      const seed = i * 19.31;
      const x = ((Math.sin(seed) * 0.5 + 0.5 + progress) % 1) * width;
      const y = (0.15 + 0.7 * (Math.cos(seed * 1.7) * 0.5 + 0.5)) * height + Math.sin(ph * 2 + seed) * u * 0.04;
      const r = u * (0.008 + (i % 4) * 0.006);
      ctx.fillStyle = i % 3 === 0 ? "rgba(254,147,0,0.55)" : "rgba(125,211,252,0.45)";
      ctx.beginPath();
      ctx.arc(x, y, r, 0, tau);
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
  });
}`,
    },
  },

  // 6. CINEMA 3D STAGE & PBR LOOKDEV (`cinema-3d-three.html` / `13-3d-cinematography-lookdev`)
  {
    id: "cinema-3d-lookdev",
    name: "Cinema 3D Stage & PBR Lookdev",
    category: "3D & Shader",
    enginePreference: "3d",
    summary:
      "Studio-lit Three.js 3D hero stage with motivated three-point lighting, physical clearcoat/anisotropic materials, and dolly camera.",
    tags: ["Three.js 3D", "PBR Lighting", "Product Stage"],
    styleDirective: `MOTION STYLE — CINEMA 3D STAGE & PBR LOOKDEV (cinema-3d-three):
- Lighting Rig: Motivated 3-point cinematography — warm directional key light with soft PCF shadows, cool atmospheric fill, and a crisp specular rim light separating the silhouette from the backdrop.
- Materials: Rich \`THREE.MeshPhysicalMaterial\` (calibrated roughness 0.15–0.55, metalness, clearcoat, sheen) — never flat unlit plastic.
- Camera: Smooth orbital arc or subtle push-in dolly with gentle focal breathing (35mm–50mm equivalent FOV).`,
    previewSpec: {
      id: "motion-preview-cinema3d",
      dimension: "3d",
      defaultConfig: { durationSec: 6, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "3d";
export function setup(api) {
  const THREE = api.THREE;
  api.scene.background = new THREE.Color("#14171F");
  api.scene.add(new THREE.AmbientLight("#94A3B8", 0.9));
  const key = new THREE.DirectionalLight("#FFF3DB", 3.0);
  key.position.set(4, 6, 5);
  const rim = new THREE.PointLight("#38BDF8", 45, 16);
  rim.position.set(-3.5, 2.5, -2.5);
  const warm = new THREE.PointLight("#FE9300", 35, 14);
  warm.position.set(3, -1.5, 2.5);
  api.scene.add(key, rim, warm);

  const stageGroup = api.layer("stage-pedestal", { label: "Studio Pedestal", kind: "background" });
  const ped = new THREE.Mesh(
    new THREE.CylinderGeometry(1.7, 1.85, 0.35, 64),
    new THREE.MeshPhysicalMaterial({ color: "#1F2430", roughness: 0.35, metalness: 0.4, clearcoat: 0.5 })
  );
  ped.position.y = -1.15;
  (stageGroup || api.scene).add(ped);

  const heroGroup = api.layer("golden-knot", { label: "Golden Torus Sculpture", kind: "hero" });
  const knot = new THREE.Mesh(
    new THREE.TorusKnotGeometry(0.78, 0.25, 140, 28),
    new THREE.MeshPhysicalMaterial({ color: "#F59E0B", roughness: 0.18, metalness: 0.78, clearcoat: 1.0 })
  );
  knot.position.y = 0.2;
  (heroGroup || api.scene).add(knot);

  api.camera.fov = 38;
  api.camera.updateProjectionMatrix();
  return { knot };
}
export function renderAt(t, api) {
  const ph = api.progress * api.tau;
  api.state.knot.rotation.y = ph;
  api.state.knot.rotation.x = Math.sin(ph) * 0.28;
  api.state.knot.position.y = 0.22 + Math.sin(ph * 2) * 0.1;
  api.camera.position.set(Math.sin(ph) * 0.5, 1.1, 5.2);
  api.camera.lookAt(0, 0.05, 0);
}`,
    },
  },

  // 7. 2.5D MULTIPLANE CAMERA PARALLAX (`cinema-25d-stage.html` / `13-3d-cinematography-lookdev`)
  {
    id: "cinema-25d-parallax",
    name: "2.5D Multiplane Camera Parallax",
    category: "2D Motion",
    enginePreference: "2d",
    summary:
      "Optical multiplane depth layers with foreground/midground/background parallax drift and volumetric window light shafts.",
    tags: ["2.5D Parallax", "Depth Layers", "Cinematic"],
    styleDirective: `MOTION STYLE — 2.5D MULTIPLANE CAMERA STAGE (cinema-25d-stage):
- Staging: Construct 4 to 6 distinct Z-depth planes (far sky/backdrop, distant silhouettes, hero midground stage, crisp foreground framing elements, atmospheric light shafts).
- Parallax Physics: Drive a virtual camera \`(camX, camY, camZoom)\` and displace each layer proportionally to \`1 / depth\` with atmospheric haze/desaturation on distant layers.`,
    previewSpec: {
      id: "motion-preview-25d",
      dimension: "2d",
      defaultConfig: { durationSec: 6, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "2d";
export function renderAt(t, api) {
  const { width, height, progress, tau, layer, transparentBg } = api;
  const ph = progress * tau, camX = Math.sin(ph) * width * 0.08;

  const drawRidge = (ctx, L, idx) => {
    ctx.fillStyle = L.col;
    ctx.beginPath();
    ctx.moveTo(0, height);
    for (let x = -40; x <= width + 40; x += 14) {
      const wx = (x + camX * L.factor) / width;
      const y = height * L.yBase - Math.abs(Math.sin(wx * L.freq + idx)) * height * L.amp - Math.cos(wx * L.freq * 2.1) * height * 0.03;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(width, height);
    ctx.closePath();
    ctx.fill();
  };

  layer("sky", { label: "Sunset Sky", kind: "background" }, (ctx) => {
    if (transparentBg) return;
    const sky = ctx.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, "#1A2438");
    sky.addColorStop(0.65, "#33415C");
    sky.addColorStop(1, "#F59E0B");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
  });

  layer("sun-disc", { label: "Golden Sun", kind: "fx" }, (ctx) => {
    ctx.fillStyle = "#FDE68A";
    ctx.beginPath();
    ctx.arc(width * 0.5 - camX * 0.15, height * 0.36, Math.min(width, height) * 0.13, 0, tau);
    ctx.fill();
  });

  layer("far-mountains", { label: "Distant Ridge", kind: "hero" }, (ctx) => {
    drawRidge(ctx, { factor: 0.3, yBase: 0.56, amp: 0.09, freq: 3.2, col: "#26324A" }, 0);
    drawRidge(ctx, { factor: 0.65, yBase: 0.68, amp: 0.08, freq: 4.1, col: "#1B2335" }, 1);
  });

  layer("near-mountains", { label: "Foreground Ridge", kind: "hero" }, (ctx) => {
    drawRidge(ctx, { factor: 1.15, yBase: 0.8, amp: 0.07, freq: 5.0, col: "#0F141F" }, 2);
  });
}`,
    },
  },

  // 8. STYLIZED ISOMETRIC & VOXEL 3D (`isometric-3d-2d.html` / `08-stylized-3d-isometric`)
  {
    id: "stylized-isometric-3d",
    name: "Stylized Isometric & Voxel 3D",
    category: "3D & Shader",
    enginePreference: "2d",
    summary:
      "Clean true-isometric architectural blocks, Zdog-style rounded dioramas, and harmonic wave grids with crisp 3-tone shading.",
    tags: ["Isometric", "Voxel Grid", "Tech & SaaS"],
    styleDirective: `MOTION STYLE — STYLIZED ISOMETRIC & VOXEL DIORAMA (isometric-3d-2d):
- Projection: Use true 2:1 / 30° isometric projection (either crisp 2D isometric polygon faces with distinct Top/Left/Right lightness values, or Three.js \`OrthographicCamera\` isometric rig).
- Choreography: Animate elevation, cutaways, and modular assembly in staggered radial or diagonal waves with smooth spring/sine timing.`,
    previewSpec: {
      id: "motion-preview-iso",
      dimension: "2d",
      defaultConfig: { durationSec: 5, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "2d";
export function renderAt(t, api) {
  const { width, height, progress, tau, layer, transparentBg } = api;
  const ph = progress * tau, u = Math.min(width, height);
  const tw = u * 0.095, th = tw * 0.52;
  const cx = width * 0.5, cy = height * 0.44;

  const drawIsoBox = (ctx, gx, gy, hVal, accent) => {
    const sx = cx + (gx - gy) * tw;
    const sy = cy + (gx + gy) * th - hVal;
    const bh = u * 0.16 + hVal;
    ctx.beginPath();
    ctx.moveTo(sx, sy - th); ctx.lineTo(sx + tw, sy); ctx.lineTo(sx, sy + th); ctx.lineTo(sx - tw, sy); ctx.closePath();
    ctx.fillStyle = accent ? "#FFB340" : "#4B5568"; ctx.fill();
    ctx.beginPath();
    ctx.moveTo(sx - tw, sy); ctx.lineTo(sx, sy + th); ctx.lineTo(sx, sy + th + bh); ctx.lineTo(sx - tw, sy + bh); ctx.closePath();
    ctx.fillStyle = accent ? "#E07D00" : "#2D3442"; ctx.fill();
    ctx.beginPath();
    ctx.moveTo(sx + tw, sy); ctx.lineTo(sx, sy + th); ctx.lineTo(sx, sy + th + bh); ctx.lineTo(sx + tw, sy + bh); ctx.closePath();
    ctx.fillStyle = accent ? "#B86200" : "#1F2430"; ctx.fill();
  };

  layer("bg", { label: "Isometric Stage", kind: "background" }, (ctx) => {
    if (transparentBg) return;
    ctx.fillStyle = "#12151C";
    ctx.fillRect(0, 0, width, height);
  });

  layer("iso-outer", { label: "Outer Voxel Grid", kind: "hero" }, (ctx) => {
    for (let gx = -2; gx <= 2; gx++) {
      for (let gy = -2; gy <= 2; gy++) {
        const dist = Math.hypot(gx, gy);
        if (dist < 1.1) continue;
        const lift = (Math.sin(ph - dist * 0.85) * 0.5 + 0.5) * u * 0.12;
        drawIsoBox(ctx, gx, gy, lift, false);
      }
    }
  });

  layer("iso-core", { label: "Accent Core Blocks", kind: "fx" }, (ctx) => {
    for (let gx = -2; gx <= 2; gx++) {
      for (let gy = -2; gy <= 2; gy++) {
        const dist = Math.hypot(gx, gy);
        if (dist >= 1.1) continue;
        const lift = (Math.sin(ph - dist * 0.85) * 0.5 + 0.5) * u * 0.12;
        drawIsoBox(ctx, gx, gy, lift, true);
      }
    }
  });
}`,
    },
  },

  // 9. DATAVIZ, KPI & MANIM GEOMETRY (`dataviz-explainer-2d.html` / `11-dataviz-math-diagrams`)
  {
    id: "dataviz-manim-explainer",
    name: "DataViz, KPI & Manim Geometry",
    category: "2D Motion",
    enginePreference: "2d",
    summary:
      "3Blue1Brown-inspired mathematical vector diagrams, animated chart morphs, and spring-driven business KPI counters.",
    tags: ["DataViz", "Infographic", "Manim Math"],
    styleDirective: `MOTION STYLE — DATAVIZ & MANIM EXPLAINER (dataviz-explainer-2d):
- Visual Clarity: Deep slate/obsidian analytical canvas with crisp subtle coordinate gridlines, luminous cyan/gold/emerald vector strokes, glowing tangent indicators, and tabular numeric KPI readouts.
- Animation: Progressive path drawing, smooth chart value interpolation, and clear visual cause-and-effect connections.`,
    previewSpec: {
      id: "motion-preview-dataviz",
      dimension: "2d",
      defaultConfig: { durationSec: 6, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "2d";
export function renderAt(t, api) {
  const { width, height, progress, tau, layer, transparentBg } = api;
  const ph = progress * tau, u = Math.min(width, height);
  const cx = width * 0.28, cy = height * 0.5, r = u * 0.22;
  const px = cx + Math.cos(ph) * r, py = cy + Math.sin(ph) * r;
  const waveX0 = width * 0.52, waveW = width * 0.38;

  layer("grid-bg", { label: "Coordinate Grid", kind: "background" }, (ctx) => {
    if (!transparentBg) {
      ctx.fillStyle = "#0D1117";
      ctx.fillRect(0, 0, width, height);
    }
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 1;
    const step = u * 0.12;
    for (let x = 0; x < width; x += step) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke(); }
    for (let y = 0; y < height; y += step) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke(); }
  });

  layer("unit-circle", { label: "Unit Circle & Vector", kind: "hero" }, (ctx) => {
    ctx.strokeStyle = "#38BDF8";
    ctx.lineWidth = u * 0.012;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, tau); ctx.stroke();
    ctx.strokeStyle = "#FE9300";
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(px, py); ctx.stroke();
    ctx.fillStyle = "#FE9300";
    ctx.beginPath(); ctx.arc(px, py, u * 0.025, 0, tau); ctx.fill();
  });

  layer("harmonic-wave", { label: "Sine Wave Projection", kind: "fx" }, (ctx) => {
    ctx.strokeStyle = "#00D395";
    ctx.lineWidth = u * 0.012;
    ctx.beginPath();
    for (let i = 0; i <= 60; i++) {
      const f = i / 60;
      const wx = waveX0 + f * waveW;
      const wy = cy + Math.sin(ph - f * tau) * r;
      if (i === 0) ctx.moveTo(wx, wy); else ctx.lineTo(wx, wy);
    }
    ctx.stroke();

    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = "rgba(254,147,0,0.55)";
    ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(waveX0, py); ctx.stroke();
    ctx.setLineDash([]);
  });
}`,
    },
  },

  // 10. MODERN BENTO UI & SAAS MOTION (`ui-bento-motion-2d.html` / `09-ui-microinteractions`)
  {
    id: "bento-ui-motion",
    name: "Modern Bento UI & SaaS Motion",
    category: "2D Motion",
    enginePreference: "2d",
    summary:
      "Sleek SaaS Bento cards with orbiting glowing border beams, animated UI micro-interactions, and live dashboard widgets.",
    tags: ["Bento UI", "SaaS Product", "Border Beam"],
    styleDirective: `MOTION STYLE — MODERN BENTO UI & SAAS MOTION (ui-bento-motion-2d):
- Surface: Dark frosted bento cards (\`#171A21\`, 1px hairline border, subtle inner highlight) accented by an animated perimeter laser/border beam and crisp interactive pills/charts.
- Motion: Snappy spring micro-interactions, smooth metric sparklines, and clean modular grid alignment.`,
    previewSpec: {
      id: "motion-preview-bento",
      dimension: "2d",
      defaultConfig: { durationSec: 5, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "2d";
export function renderAt(t, api) {
  const { width, height, progress, tau, layer, transparentBg } = api;
  const ph = progress * tau, u = Math.min(width, height);
  const cw = width * 0.72, ch = height * 0.62;
  const x0 = (width - cw) * 0.5, y0 = (height - ch) * 0.5, rad = u * 0.05;

  layer("bg", { label: "SaaS Dark Backdrop", kind: "background" }, (ctx) => {
    if (transparentBg) return;
    ctx.fillStyle = "#0E1015";
    ctx.fillRect(0, 0, width, height);
  });

  layer("bento-card", { label: "Frosted Bento Card", kind: "hero" }, (ctx) => {
    ctx.fillStyle = "#171B22";
    ctx.strokeStyle = "rgba(255,255,255,0.1)";
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.roundRect(x0, y0, cw, ch, rad); ctx.fill(); ctx.stroke();
  });

  layer("metric-bars", { label: "Live Metric Bars", kind: "hero" }, (ctx) => {
    for (let i = 0; i < 5; i++) {
      const bw = cw * 0.11;
      const bxBar = x0 + cw * 0.12 + i * (bw + cw * 0.055);
      const hFrac = 0.35 + 0.45 * (0.5 + 0.5 * Math.sin(ph + i * 0.8));
      const bhBar = ch * 0.55 * hFrac;
      ctx.fillStyle = i === 3 ? "#FE9300" : "#2B3240";
      ctx.beginPath();
      ctx.roundRect(bxBar, y0 + ch * 0.82 - bhBar, bw, bhBar, 4);
      ctx.fill();
    }
  });

  layer("border-beam", { label: "Perimeter Laser Beam", kind: "fx" }, (ctx) => {
    const bx = x0 + cw * (0.5 + 0.5 * Math.cos(ph));
    const by = y0 + ch * (0.5 + 0.5 * Math.sin(ph));
    const glow = ctx.createRadialGradient(bx, by, 2, bx, by, u * 0.25);
    glow.addColorStop(0, "rgba(254,147,0,0.85)");
    glow.addColorStop(1, "rgba(254,147,0,0)");
    ctx.strokeStyle = glow;
    ctx.lineWidth = 3.5;
    ctx.beginPath(); ctx.roundRect(x0, y0, cw, ch, rad); ctx.stroke();
  });
}`,
    },
  },

  // 11. HAND-DRAWN, PAPER-CUT & RISOGRAPH (`handdrawn-paper-2d.html` / `06-handdrawn-paper-riso`)
  {
    id: "handdrawn-risograph",
    name: "Hand-Drawn, Paper-Cut & Risograph",
    category: "Retro & Craft",
    enginePreference: "2d",
    summary:
      "Warm textured paper stock with Risograph spot-ink overprint registration, halftone grain, and stop-motion collage charm.",
    tags: ["Risograph", "Paper-Cut", "Editorial Craft"],
    styleDirective: `MOTION STYLE — HAND-DRAWN, PAPER-CUT & RISOGRAPH (handdrawn-paper-2d):
- Surface: Warm uncoated paper ground (\`#F5EFE2\`) with bold limited-ink Risograph spot colors (fluorescent coral, cobalt blue, mustard, forest ink) using multiply/screen overprint registration offsets (2–4px) and subtle halftone/paper grain.
- Timing: Optional held-pose stop-motion charm (12 poses/sec on character/collage cuts while keeping camera pans smooth) and layered paper drop shadows.`,
    previewSpec: {
      id: "motion-preview-riso",
      dimension: "2d",
      defaultConfig: { durationSec: 5, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "2d";
export function renderAt(t, api) {
  const { width, height, progress, tau, layer, transparentBg } = api;
  const u = Math.min(width, height);
  const steppedT = Math.floor(progress * 24) / 24;
  const ph = steppedT * tau;
  const cx = width * 0.5, cy = height * 0.5;

  layer("paper-stock", { label: "Paper & Halftone Grain", kind: "background" }, (ctx) => {
    if (!transparentBg) {
      ctx.fillStyle = "#F4EDE0";
      ctx.fillRect(0, 0, width, height);
    }
    ctx.fillStyle = "rgba(25,35,60,0.07)";
    for (let x = 12; x < width; x += 18) {
      for (let y = 12; y < height; y += 18) {
        ctx.beginPath(); ctx.arc(x, y, 1.3, 0, tau); ctx.fill();
      }
    }
  });

  layer("riso-circles", { label: "Overprint Spot Circles", kind: "hero" }, (ctx) => {
    ctx.save();
    ctx.globalCompositeOperation = "multiply";
    ctx.globalAlpha = 0.88;
    ctx.fillStyle = "#2563EB";
    ctx.beginPath();
    ctx.arc(cx - u * 0.08 + Math.cos(ph) * u * 0.04, cy, u * 0.23, 0, tau);
    ctx.fill();

    ctx.fillStyle = "#F43F5E";
    ctx.beginPath();
    ctx.arc(cx + u * 0.08 - Math.cos(ph) * u * 0.04, cy + Math.sin(ph) * u * 0.03, u * 0.23, 0, tau);
    ctx.fill();
    ctx.restore();
  });

  layer("mustard-stamp", { label: "Mustard Collage Block", kind: "fx" }, (ctx) => {
    ctx.save();
    ctx.globalCompositeOperation = "multiply";
    ctx.globalAlpha = 0.88;
    ctx.fillStyle = "#F59E0B";
    ctx.beginPath();
    ctx.roundRect(cx - u * 0.16, cy + u * 0.12, u * 0.32, u * 0.12, 6);
    ctx.fill();
    ctx.restore();
  });
}`,
    },
  },

  // 12. CODE DECK & TERMINAL WALKTHROUGH (`kinetic-type-code-2d.html` / `07-kinetic-type-code`)
  {
    id: "code-terminal-deck",
    name: "Code Deck & Terminal Walkthrough",
    category: "2D Motion",
    enginePreference: "2d",
    summary:
      "Developer presentation window with syntax-highlighted magic-move lines, active spotlight focus bar, and crisp terminal typing.",
    tags: ["Code Deck", "Tech Tutorial", "Syntax Highlight"],
    styleDirective: `MOTION STYLE — CODE DECK & TERMINAL WALKTHROUGH (kinetic-type-code-2d):
- Framing: Polished macOS/studio code editor card with window controls, monospace syntax highlighting, animated line-focus spotlight dimming non-active lines, and smooth token reveals.`,
    previewSpec: {
      id: "motion-preview-codedeck",
      dimension: "2d",
      defaultConfig: { durationSec: 5, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "2d";
export function renderAt(t, api) {
  const { width, height, progress, layer, transparentBg } = api;
  const u = Math.min(width, height);
  const wx = width * 0.12, wy = height * 0.16, ww = width * 0.76, wh = height * 0.68;
  const activeRow = Math.floor(progress * 4) % 4;
  const rowY0 = wy + u * 0.15, rowH = u * 0.105;

  layer("bg", { label: "Terminal Backdrop", kind: "background" }, (ctx) => {
    if (transparentBg) return;
    ctx.fillStyle = "#0B0E14";
    ctx.fillRect(0, 0, width, height);
  });

  layer("window-frame", { label: "Code Window Frame", kind: "hero" }, (ctx) => {
    ctx.fillStyle = "#151922";
    ctx.strokeStyle = "#2A303E";
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.roundRect(wx, wy, ww, wh, u * 0.04); ctx.fill(); ctx.stroke();

    ["#EF4444", "#F59E0B", "#10B981"].forEach((c, i) => {
      ctx.fillStyle = c;
      ctx.beginPath(); ctx.arc(wx + u * 0.06 + i * u * 0.045, wy + u * 0.06, u * 0.015, 0, Math.PI * 2); ctx.fill();
    });
  });

  layer("focus-bar", { label: "Active Line Spotlight", kind: "fx" }, (ctx) => {
    ctx.fillStyle = "rgba(254,147,0,0.14)";
    ctx.fillRect(wx + 4, rowY0 + activeRow * rowH - u * 0.02, ww - 8, rowH * 0.85);
  });

  layer("code-lines", { label: "Syntax Code Tokens", kind: "text" }, (ctx) => {
    const lines = [
      [["#C084FC", 0.16], ["#38BDF8", 0.28], ["#E5E7EB", 0.14]],
      [["#94A3B8", 0.08], ["#FE9300", 0.24], ["#00D395", 0.22]],
      [["#94A3B8", 0.08], ["#38BDF8", 0.18], ["#F472B6", 0.26]],
      [["#C084FC", 0.14], ["#00D395", 0.2]]
    ];
    lines.forEach((segs, r) => {
      let cx = wx + u * 0.06;
      const cy = rowY0 + r * rowH;
      segs.forEach(([col, wFrac]) => {
        ctx.fillStyle = col;
        ctx.globalAlpha = r === activeRow ? 1 : 0.45;
        ctx.beginPath(); ctx.roundRect(cx, cy, ww * wFrac, u * 0.036, 4); ctx.fill();
        cx += ww * wFrac + u * 0.03;
      });
    });
    ctx.globalAlpha = 1;
  });
}`,
    },
  },

  // 13. PIXEL ART & 2.5D SPRITE STACK (`pixel-art-2d.html` / `pixel-art.md`)
  {
    id: "pixel-art-spritestack",
    name: "Pixel Art & 2.5D Sprite Stack",
    category: "Retro & Craft",
    enginePreference: "2d",
    summary:
      "Authentic low-res pixel grid upscaled with nearest-neighbor sharpness, whole-pixel steps, and 2.5D stacked voxel rotation.",
    tags: ["Pixel Art", "Sprite Stack", "8-Bit / 16-Bit"],
    styleDirective: `MOTION STYLE — PIXEL ART & SPRITE STACK (pixel-art-2d):
- Strict Pixel Bar: Render onto a coarse logical grid (e.g. 160×90 or 240×135 virtual pixels) or snap EVERY coordinate to integer pixel steps with \`ctx.imageSmoothingEnabled = false\`; NEVER apply subpixel blur or soft gradients.
- Palette: Tight curated 8–16 color ramp with hue-shifted shadows and crisp 1-pixel specular glints.`,
    previewSpec: {
      id: "motion-preview-pixel",
      dimension: "2d",
      defaultConfig: { durationSec: 4, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "2d";
export function renderAt(t, api) {
  const { width, height, progress, tau, layer, transparentBg } = api;
  const ph = progress * tau;
  const pxSize = Math.max(4, Math.floor(Math.min(width, height) / 36));
  const cols = Math.ceil(width / pxSize), rows = Math.ceil(height / pxSize);

  layer("bg", { label: "Retro Pixel Backdrop", kind: "background" }, (ctx) => {
    if (transparentBg) return;
    ctx.fillStyle = "#181425";
    ctx.fillRect(0, 0, width, height);
  });

  layer("sprite-stack", { label: "2.5D Stacked Voxel Gem", kind: "hero" }, (ctx) => {
    const cx = Math.floor(cols * 0.5), cy = Math.floor(rows * 0.52);
    for (let layerIdx = 0; layerIdx < 9; layerIdx++) {
      const rad = layerIdx < 2 || layerIdx > 6 ? 4 : 6;
      const yOff = cy + 4 - layerIdx + Math.round(Math.sin(ph) * 1.5);
      for (let dx = -rad; dx <= rad; dx++) {
        for (let dy = -rad; dy <= rad; dy++) {
          const rx = dx * Math.cos(ph) - dy * Math.sin(ph);
          const ry = dx * Math.sin(ph) + dy * Math.cos(ph);
          if (Math.abs(rx) + Math.abs(ry) <= rad) {
            ctx.fillStyle = layerIdx >= 7 ? "#FFE066" : layerIdx >= 4 ? "#FE9300" : "#B45309";
            ctx.fillRect((cx + dx) * pxSize, (yOff + Math.round(dy * 0.5)) * pxSize, pxSize, pxSize);
          }
        }
      }
    }
  });
}`,
    },
  },

  // 14. RETRO CRT, BAYER DITHER & VHS (`retro-crt-ascii-2d.html` / `05-pixel-retro-crt-ascii`)
  {
    id: "retro-crt-dither",
    name: "Retro CRT, Bayer Dither & VHS",
    category: "Retro & Craft",
    enginePreference: "2d",
    summary:
      "Phosphor CRT electron scanlines, subtle RGB chromatic separation, ordered dithering, and retro vector oscilloscope visuals.",
    tags: ["CRT Scanlines", "Retro Sci-Fi", "Oscilloscope"],
    styleDirective: `MOTION STYLE — RETRO CRT, PHOSPHOR & DITHER (retro-crt-ascii-2d):
- Optics: Deep cathode dark backing (\`#070B09\`), luminous phosphor green/amber/cyan vector beams with subtle bloom, horizontal scanline modulation, and slight RGB channel offset on high-energy peaks.`,
    previewSpec: {
      id: "motion-preview-crt",
      dimension: "2d",
      defaultConfig: { durationSec: 5, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "2d";
export function renderAt(t, api) {
  const { width, height, progress, tau, layer, transparentBg } = api;
  const ph = progress * tau, u = Math.min(width, height);

  layer("bg", { label: "CRT Phosphor Backing", kind: "background" }, (ctx) => {
    if (transparentBg) return;
    ctx.fillStyle = "#060D0A";
    ctx.fillRect(0, 0, width, height);
  });

  layer("rgb-beam", { label: "Chromatic Wave Beam", kind: "hero" }, (ctx) => {
    const drawWave = (offX, col) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = u * 0.014;
      ctx.beginPath();
      for (let x = 0; x <= width; x += 6) {
        const nx = (x / width) * 2 - 1;
        const env = Math.exp(-nx * nx * 2.5);
        const y = height * 0.5 + Math.sin(nx * 10 - ph * 2) * height * 0.24 * env;
        if (x === 0) ctx.moveTo(x + offX, y); else ctx.lineTo(x + offX, y);
      }
      ctx.stroke();
    };
    ctx.globalCompositeOperation = "lighter";
    drawWave(-2.5, "rgba(255,60,80,0.45)");
    drawWave(0, "rgba(0,235,155,0.92)");
    drawWave(2.5, "rgba(56,189,248,0.45)");
    ctx.globalCompositeOperation = "source-over";
  });

  layer("scanlines", { label: "CRT Scanlines", kind: "fx" }, (ctx) => {
    ctx.fillStyle = "rgba(0,0,0,0.32)";
    for (let y = 0; y < height; y += 4) {
      ctx.fillRect(0, y, width, 2);
    }
  });
}`,
    },
  },

  // 15. GEOMETRIC LOOP & ALPHA LOADER MOTIFS (`10-loaders-loop-motifs`)
  {
    id: "geometric-alpha-loop",
    name: "Geometric Loop & Alpha Icon Motifs",
    category: "2D Motion",
    enginePreference: "2d",
    summary:
      "Transparent-background looping emblems, orbital badges, and symmetrical geometric motifs ready for .MOV Alpha & .GIF packs.",
    tags: ["Alpha Transparent", "Sticker Pack", "Seamless Motif"],
    styleDirective: `MOTION STYLE — GEOMETRIC LOOP & ALPHA MOTIFS (10-loaders-loop-motifs):
- Transparency: Respect \`api.transparentBg\` (keep background transparent when enabled) and design crisp self-contained vector emblems/icons with clean silhouettes that read against both dark and light editors.
- Symmetry & Timing: Strictly periodic phase choreography (\`api.progress * api.tau\`) with phase-offset harmonic rings, morphing strokes, and elastic pulse accents.`,
    previewSpec: {
      id: "motion-preview-alphaloop",
      dimension: "2d",
      defaultConfig: { durationSec: 4, fps: 30, transparentBg: true },
      starterCode: `export const dimension = "2d";
export function renderAt(t, api) {
  const { width, height, progress, tau, layer } = api;
  const cx = width * 0.5, cy = height * 0.5, u = Math.min(width, height);
  const ph = progress * tau;

  layer("orbit-ring", { label: "Harmonic Orbit Dots", kind: "fx" }, (ctx) => {
    for (let i = 0; i < 8; i++) {
      const a = ph + (i / 8) * tau;
      const dist = u * (0.24 + 0.05 * Math.sin(ph * 2 + i));
      ctx.fillStyle = i % 2 === 0 ? "#FE9300" : "#00D395";
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * dist, cy + Math.sin(a) * dist, u * 0.026, 0, tau);
      ctx.fill();
    }
  });

  layer("core-emblem", { label: "Rotating Squircle Emblem", kind: "hero" }, (ctx) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-ph * 0.5);
    ctx.strokeStyle = "#38BDF8";
    ctx.lineWidth = u * 0.018;
    const s = u * 0.22;
    ctx.beginPath();
    ctx.roundRect(-s * 0.5, -s * 0.5, s, s, s * 0.28);
    ctx.stroke();
    ctx.restore();
  });
}`,
    },
  },
  // 16. GOLDEN HOUR REALISM (named effects showcase)
  {
    id: "golden-hour-realism",
    name: "Golden Hour Realism",
    category: "3D & Shader",
    enginePreference: "3d",
    summary:
      "Low sun from behind, wet paving with a mirror puddle, backlit leaves, glowing lamps and soft distance fog.",
    tags: ["Realism", "Reflection", "Three.js 3D"],
    styleDirective: `MOTION STYLE — GOLDEN HOUR REALISM:
- Name the effects and build each one: procedural noise, bump, roughness (wet/dry), contact AO, one directional sun shadow from behind, leaf translucency, planar reflection, Fresnel rim, distance fog, emissive bloom, ACES.
- Keep one hero object on the ground, something translucent against the sun, and something far away for the fog to soften.`,
    previewSpec: {
      id: "motion-preview-goldenhour",
      dimension: "3d",
      defaultConfig: { durationSec: 6, fps: 30, transparentBg: false },
      starterCode: `export const dimension = "3d";
export const params = [
  { key: "bodyColor", label: "Body Colour", type: "color", default: "#1f8a8a" },
  { key: "sunColor", label: "Sun Colour", type: "color", default: "#ffbe73" },
  { key: "sunPower", label: "Sun Power", type: "number", default: 5, min: 1, max: 6, step: 0.1 },
  { key: "lampPower", label: "Lamp Power", type: "number", default: 4, min: 0, max: 8, step: 0.1 },
  { key: "cameraSway", label: "Camera Sway", type: "number", default: 0.45, min: 0, max: 1.2, step: 0.05 }
];

export function setup(api) {
  const THREE = api.THREE;
  const rnd = (i, k) => api.math.hash2(i * 1.73 + 0.11, k * 3.19 + 0.57);

  const sky = document.createElement("canvas");
  sky.width = 4; sky.height = 256;
  const sg = sky.getContext("2d");
  const grad = sg.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, "#41618f"); grad.addColorStop(0.3, "#e0a878"); grad.addColorStop(1, "#b98f74");
  sg.fillStyle = grad; sg.fillRect(0, 0, 4, 256);
  if (!api.transparentBg) {
    api.scene.background = new THREE.CanvasTexture(sky);
    api.scene.background.colorSpace = THREE.SRGBColorSpace;
  }

  api.scene.environmentIntensity = 0.45;

  const ground = api.layer("ground", { label: "Wet Street", kind: "background" });
  const world = api.layer("street", { label: "Wall, Crate & Lamp", kind: "background" });
  const hero = api.layer("scooter", { label: "Scooter", kind: "hero" });
  const leaves = api.layer("leaves", { label: "Backlit Leaves", kind: "fx" });

  api.scene.add(new THREE.HemisphereLight("#bcd0ff", "#5a4030", 0.7));
  const fill = new THREE.DirectionalLight("#9fb8ff", 0.5);
  fill.position.set(3, 4, 8);
  api.scene.add(fill);
  const sun = api.fx.sun({ azimuth: 222, elevation: 24, area: 7 });

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 60),
    api.fx.surface("paving", { color: "#8b8279", repeat: 22, bump: 1.6, wetness: 0.3, seed: 4 }));
  floor.name = "ground";
  floor.rotation.x = -Math.PI / 2;
  ground.add(floor);
  const water = api.fx.puddle({ size: [5.6, 3.6], y: 0, coverage: 0.55, seed: 2.4 });
  water.position.x = -1.1; water.position.z = 1.3;
  ground.add(water);

  const stone = api.fx.surface("stone", { color: "#9a8f80", repeat: 1, bump: 1.8, seed: 12 });
  for (let i = 0; i < 11; i++) {
    const block = new THREE.Mesh(new THREE.RoundedBoxGeometry(1.1, 0.7, 0.6, 3, 0.07), stone);
    block.position.set(-6 + (i % 6) * 1.14 + (i > 5 ? 0.55 : 0), i > 5 ? 1.08 : 0.36, -3.2);
    world.add(block);
  }
  const wood = api.fx.surface("wood", { color: "#96602f", bump: 1.2, seed: 21 });
  const crate = new THREE.Mesh(new THREE.RoundedBoxGeometry(0.85, 0.85, 0.85, 3, 0.04), wood);
  crate.position.set(-2.35, 0.43, -0.9); crate.rotation.y = 0.45;
  world.add(crate);

  const metal = new THREE.MeshStandardMaterial({ color: "#2b2f36", metalness: 0.7, roughness: 0.4 });
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 2.9, 20), metal);
  post.position.set(2.5, 1.45, -1.6);
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.17, 32, 20),
    new THREE.MeshStandardMaterial({ color: "#fff1d0", emissive: "#ffb347", emissiveIntensity: 4 }));
  bulb.position.set(2.5, 3.05, -1.6);
  api.fx.glow(bulb, { strength: 0.5 });
  world.add(post, bulb);

  for (let i = 0; i < 16; i++) {
    const h = 2.5 + rnd(i, 1) * 6;
    const tower = new THREE.Mesh(new THREE.BoxGeometry(2 + rnd(i, 2), h, 2),
      new THREE.MeshStandardMaterial({ color: "#4a5268", roughness: 0.9 }));
    tower.position.set(-24 + i * 3.1, h / 2, -17 - rnd(i, 3) * 12);
    tower.userData.ssNoShadow = true;
    world.add(tower);
  }

  // Generic scooter built from primitives (deliberately not a real model).
  const paint = new THREE.MeshPhysicalMaterial({ color: "#1f8a8a", roughness: 0.28, metalness: 0.2, clearcoat: 1 });
  const rubber = new THREE.MeshStandardMaterial({ color: "#14161a", roughness: 0.85 });
  const chrome = new THREE.MeshStandardMaterial({ color: "#9aa0a8", metalness: 0.8, roughness: 0.38 });
  const part = (geo, mat, x, y, z, rz) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z); m.rotation.z = rz || 0;
    hero.add(m);
    return m;
  };
  for (const x of [-0.78, 0.82]) {
    part(new THREE.TorusGeometry(0.27, 0.11, 20, 48), rubber, x, 0.38, 0);
    part(new THREE.CylinderGeometry(0.17, 0.17, 0.14, 32), chrome, x, 0.38, 0).rotation.x = Math.PI / 2;
  }
  part(new THREE.RoundedBoxGeometry(1.05, 0.52, 0.52, 5, 0.24), paint, -0.62, 0.79, 0);
  part(new THREE.RoundedBoxGeometry(0.85, 0.14, 0.44, 4, 0.07), paint, 0.18, 0.44, 0);
  part(new THREE.RoundedBoxGeometry(0.2, 0.95, 0.56, 4, 0.09), paint, 0.66, 0.84, 0, 0.22);
  part(new THREE.RoundedBoxGeometry(0.8, 0.14, 0.4, 4, 0.07), rubber, -0.66, 1.11, 0);
  part(new THREE.CylinderGeometry(0.045, 0.045, 0.62, 16), chrome, 0.58, 1.34, 0, 0.22);
  part(new THREE.CylinderGeometry(0.035, 0.035, 0.66, 16), metal, 0.5, 1.64, 0).rotation.x = Math.PI / 2;
  const headlamp = part(new THREE.SphereGeometry(0.11, 24, 16),
    new THREE.MeshStandardMaterial({ color: "#ffffff", emissive: "#fff0c0", emissiveIntensity: 3 }), 0.66, 1.56, 0);
  api.fx.glow(headlamp);
  const tail = part(new THREE.SphereGeometry(0.06, 16, 12),
    new THREE.MeshStandardMaterial({ color: "#ff3b30", emissive: "#ff2a1a", emissiveIntensity: 4 }), -1.16, 0.84, 0);
  api.fx.glow(tail);
  api.fx.rim(paint, { color: "#ffd39a", power: 2.6, strength: 0.9 });
  hero.rotation.y = -0.38;
  api.fx.contactShadow(hero, { y: 0, size: 4, reach: 0.9, opacity: 0.92, parent: ground });
  api.fx.contactShadow(crate, { y: 0, size: 2, reach: 0.6, parent: ground });

  const bark = new THREE.MeshStandardMaterial({ color: "#4a3324", roughness: 0.9 });
  const branch = (pts, r) => {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
    leaves.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 24, r, 8, false), bark));
  };
  branch([[-5.6, 3.5, -0.5], [-4.0, 3.15, -0.4], [-2.6, 3.0, -0.25], [-1.3, 2.55, -0.2]], 0.055);
  branch([[-3.5, 3.1, -0.35], [-2.8, 2.65, 0], [-2.2, 2.3, 0.1]], 0.028);

  const leafGeo = api.fx.leafGeometry(0.46, 0.27);
  const leafMat = api.fx.leafMaterial({ color: "#3e7a24", glowColor: "#e8ff7a", strength: 0.6 });
  const sprigs = [];
  for (let i = 0; i < 90; i++) {
    const leaf = new THREE.Mesh(leafGeo, leafMat);
    leaf.position.set(-3.1 + rnd(i, 4) * 2.1, 2.25 + rnd(i, 5) * 1.0 - rnd(i, 4) * 0.45, -0.6 + rnd(i, 6) * 0.8);
    leaf.rotation.set((rnd(i, 7) - 0.5) * 1.4, (rnd(i, 8) - 0.5) * 1.6, 2.2 + (rnd(i, 9) - 0.5) * 2.2);
    leaves.add(leaf);
    sprigs.push({ leaf, base: leaf.rotation.z, off: rnd(i, 10) * 6.28 });
  }

  api.fx.fog({ color: "#c79a7c", near: 9, far: 36 });
  api.camera.fov = 36;
  api.camera.updateProjectionMatrix();
  return { sun, bulb, paint, sprigs };
}

export function renderAt(t, api) {
  const ph = api.progress * api.tau;
  const s = api.state;
  s.paint.color.set(api.params.bodyColor);
  s.sun.color.set(api.params.sunColor);
  s.sun.intensity = api.params.sunPower;
  s.bulb.material.emissiveIntensity = api.params.lampPower;
  for (const l of s.sprigs) l.leaf.rotation.z = l.base + Math.sin(ph * 2 + l.off) * 0.12;
  api.camera.position.set(1.0 + Math.sin(ph) * api.params.cameraSway, 2.15, 6.6);
  api.camera.lookAt(-0.2, 1.15, -0.4);
}`,
    },
  },
]

export function getMotionStyleById(id: string): MotionStyleDefinition {
  return MOTION_STYLES.find((s) => s.id === id) ?? MOTION_STYLES[0]
}

/**
 * Smart bilingual (Indonesian + English) style matcher.
 * Enriches `Auto` mode with domain-specific craft guidance when the user's brief
 * clearly points to a specialized visual domain.
 */
export function resolveAutoMotionCraftHint(brief: string): string {
  const q = (brief || "").toLowerCase()
  if (!q.trim()) return ""

  if (/\b(chart|grafik|data|kpi|saham|statistik|diagram|math|angka|infograf)/i.test(q)) {
    return getMotionStyleById("dataviz-manim-explainer").styleDirective
  }
  if (/\b(glass|kaca|kristal|crystal|liquid|cair|chrome|krom|shader|caustic)/i.test(q)) {
    return getMotionStyleById("liquid-glass-shader").styleDirective
  }
  if (/\b(realistis|realistic|photoreal|golden hour|genangan|puddle|wet street)/i.test(q)) {
    return getMotionStyleById("golden-hour-realism").styleDirective
  }
  if (/\b(3d|produk|product|clay|panggung|pedestal|luxury|emas|gold|metallic)/i.test(q)) {
    return getMotionStyleById("cinema-3d-lookdev").styleDirective
  }
  if (/\b(isometr|voxel|blok|cube|cutaway|gedung|city)/i.test(q)) {
    return getMotionStyleById("stylized-isometric-3d").styleDirective
  }
  if (/\b(parallax|landscape|pemandangan|gunung|sunset|depth|multiplane)/i.test(q)) {
    return getMotionStyleById("cinema-25d-parallax").styleDirective
  }
  if (/\b(pixel|8-bit|16-bit|retro game|arcade|voxel sprite)/i.test(q)) {
    return getMotionStyleById("pixel-art-spritestack").styleDirective
  }
  if (/\b(crt|vhs|glitch|terminal|radar|hacker|matrix|cyberpunk|scanline)/i.test(q)) {
    return getMotionStyleById("retro-crt-dither").styleDirective
  }
  if (/\b(code|koding|coding|programming|ide|javascript|python)/i.test(q)) {
    return getMotionStyleById("code-terminal-deck").styleDirective
  }
  if (/\b(kertas|paper|riso|risograph|sketch|sketsa|hand-drawn|kolase|collage)/i.test(q)) {
    return getMotionStyleById("handdrawn-risograph").styleDirective
  }
  if (/\b(ui|bento|dashboard|saas|widget|app card)/i.test(q)) {
    return getMotionStyleById("bento-ui-motion").styleDirective
  }
  if (/\b(partikel|particle|bokeh|fluid|wave|gelombang|abstract|background|latar)/i.test(q)) {
    return getMotionStyleById("fluid-particles-bg").styleDirective
  }
  if (/\b(title|judul|text|teks|lower-third|promo|headline|quote)/i.test(q)) {
    return getMotionStyleById("kinetic-reel").styleDirective
  }
  if (/\b(icon|ikon|sticker|stiker|badge|loader|spinner|alpha|transparan)/i.test(q)) {
    return getMotionStyleById("geometric-alpha-loop").styleDirective
  }
  return ""
}
