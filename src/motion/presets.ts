// =============================================================================
// StockStudio Pro — Motion Studio Character Presets (2D Flat & 3D cpp-3d-styles)
// =============================================================================

import type { MotionCharacterPreset } from "./types"

export const MOTION_CHARACTER_PRESETS: MotionCharacterPreset[] = [
  // ===========================================================================
  // 2D / FLAT MOTION CHARACTERS
  // ===========================================================================
  {
    id: "flat-icon-sticker",
    dimension: "2d",
    badge: "2D ALPHA STICKER",
    name: "Animated Icon & Badge Loop",
    description:
      "Crisp flat vector emblem with orbital accents and elastic pulse — ideal for transparent .MOV Alpha & .GIF microstock packs.",
    recommendedExport: "mov_alpha",
    defaultConfig: {
      aspect: "1:1",
      resolution: "1080p",
      fps: 30,
      durationSec: 4,
      seamlessLoop: true,
      transparentBg: true,
    },
    promptHint:
      "Create a clean flat animated rocket/coin/check icon with seamless 4-second loop and transparent background",
    starterCode: `export const params = [
  { key: "accentColor", label: "Primary Accent", type: "color", default: "#FE9300" },
  { key: "secondaryColor", label: "Orbit Accent", type: "color", default: "#38BDF8" },
  { key: "ringCount", label: "Orbit Nodes", type: "number", default: 6, min: 3, max: 12, step: 1 },
  { key: "pulseScale", label: "Pulse Intensity", type: "number", default: 0.08, min: 0.0, max: 0.25, step: 0.01 },
  { key: "badgeLabel", label: "Center Symbol", type: "text", default: "PRO" }
];

export function renderAt(t, api) {
  const { ctx, width, height, progress, tau, params, transparentBg } = api;
  const cx = width * 0.5;
  const cy = height * 0.5;
  const unit = Math.min(width, height);

  if (!transparentBg) {
    ctx.fillStyle = "#111316";
    ctx.fillRect(0, 0, width, height);
  }

  const phase = progress * tau;
  const pulse = 1 + Math.sin(phase) * Number(params.pulseScale || 0.08);
  const outerR = unit * 0.31;

  // Outer dashed orbit ring
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(phase);
  ctx.strokeStyle = String(params.secondaryColor || "#38BDF8");
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = unit * 0.008;
  ctx.setLineDash([unit * 0.03, unit * 0.025]);
  ctx.beginPath();
  ctx.arc(0, 0, outerR, 0, tau);
  ctx.stroke();
  ctx.restore();

  // Orbiting satellite nodes
  const count = Math.max(3, Math.round(Number(params.ringCount || 6)));
  for (let i = 0; i < count; i++) {
    const angle = phase + (i / count) * tau;
    const wobble = Math.sin(phase * 2 + i) * unit * 0.014;
    const x = cx + Math.cos(angle) * (outerR + wobble);
    const y = cy + Math.sin(angle) * (outerR + wobble);
    const dotR = unit * (0.018 + 0.005 * Math.sin(phase + i));

    ctx.fillStyle = i % 2 === 0 ? String(params.accentColor) : String(params.secondaryColor);
    ctx.beginPath();
    ctx.arc(x, y, dotR, 0, tau);
    ctx.fill();
  }

  // Core floating rounded octagon / badge
  ctx.save();
  ctx.translate(cx, cy + Math.sin(phase) * unit * 0.015);
  ctx.scale(pulse, pulse);

  const cardSize = unit * 0.34;
  const rad = cardSize * 0.26;
  ctx.fillStyle = "#1B1F26";
  ctx.strokeStyle = String(params.accentColor || "#FE9300");
  ctx.lineWidth = unit * 0.016;

  ctx.beginPath();
  ctx.roundRect(-cardSize * 0.5, -cardSize * 0.5, cardSize, cardSize, rad);
  ctx.fill();
  ctx.stroke();

  // Inner glowing core pill
  ctx.fillStyle = String(params.accentColor || "#FE9300");
  ctx.beginPath();
  ctx.arc(0, -cardSize * 0.14, cardSize * 0.11, 0, tau);
  ctx.fill();

  ctx.fillStyle = "#FFFFFF";
  ctx.font = \`800 \${Math.round(unit * 0.075)}px Inter, Segoe UI, sans-serif\`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(params.badgeLabel || "PRO"), 0, cardSize * 0.15);
  ctx.restore();
}
`,
  },

  {
    id: "flat-seamless-geo",
    dimension: "2d",
    badge: "2D SEAMLESS LOOP",
    name: "Seamless Abstract Motion BG",
    description:
      "High-demand 16:9 looping geometric wave backdrop built for 4K Adobe Stock & Shutterstock motion background portfolios.",
    recommendedExport: "mp4",
    defaultConfig: {
      aspect: "16:9",
      resolution: "1080p",
      fps: 30,
      durationSec: 6,
      seamlessLoop: true,
      transparentBg: false,
    },
    promptHint:
      "Smooth dark luxury geometric wave ribbons flowing seamlessly in warm gold and deep slate",
    starterCode: `export const params = [
  { key: "bgDark", label: "Canvas Base", type: "color", default: "#0E1116" },
  { key: "wavePrimary", label: "Ribbon Gold", type: "color", default: "#FE9300" },
  { key: "waveSecondary", label: "Ribbon Cyan", type: "color", default: "#0EA5E9" },
  { key: "ribbonCount", label: "Ribbon Layers", type: "number", default: 11, min: 4, max: 22, step: 1 },
  { key: "amplitude", label: "Wave Height", type: "number", default: 0.16, min: 0.04, max: 0.35, step: 0.01 }
];

export function renderAt(t, api) {
  const { ctx, width, height, progress, tau, params } = api;
  const phase = progress * tau;

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, String(params.bgDark || "#0E1116"));
  grad.addColorStop(1, "#171C24");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  const layers = Math.max(4, Math.round(Number(params.ribbonCount || 11)));
  const amp = height * Number(params.amplitude || 0.16);

  for (let i = 0; i < layers; i++) {
    const ratio = i / (layers - 1);
    const baseY = height * (0.2 + ratio * 0.65);
    const layerPhase = phase + ratio * Math.PI * 1.4;

    ctx.save();
    ctx.strokeStyle = i % 2 === 0 ? String(params.wavePrimary) : String(params.waveSecondary);
    ctx.globalAlpha = 0.16 + (1 - Math.abs(ratio - 0.5) * 1.5) * 0.52;
    ctx.lineWidth = Math.max(2, height * (0.003 + (1 - ratio) * 0.005));

    ctx.beginPath();
    const steps = 64;
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      const x = u * width;
      const y =
        baseY +
        Math.sin(u * tau * 1.5 + layerPhase) * amp * 0.65 +
        Math.cos(u * tau - phase * 2 + ratio * 3) * amp * 0.35;
      if (s === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }
}
`,
  },

  {
    id: "flat-kinetic-lowerthird",
    dimension: "2d",
    badge: "2D BROADCAST ALPHA",
    name: "Kinetic Typography & Lower-Third",
    description:
      "Clean broadcast title & lower-third overlay with smooth quintic reveal-in and reveal-out on transparent alpha.",
    recommendedExport: "mov_alpha",
    defaultConfig: {
      aspect: "16:9",
      resolution: "1080p",
      fps: 30,
      durationSec: 5,
      seamlessLoop: true,
      transparentBg: true,
    },
    promptHint:
      "Modern corporate lower-third title card with sliding accent bar and smooth reveal in/out",
    starterCode: `export const params = [
  { key: "headline", label: "Headline Text", type: "text", default: "STOCKSTUDIO MOTION" },
  { key: "subline", label: "Subtitle Text", type: "text", default: "4K ALPHA BROADCAST GRAPHICS" },
  { key: "accentColor", label: "Brand Accent", type: "color", default: "#FE9300" },
  { key: "panelColor", label: "Card Surface", type: "color", default: "#14171D" }
];

export function renderAt(t, api) {
  const { ctx, width, height, progress, params, math, transparentBg } = api;

  if (!transparentBg) {
    ctx.fillStyle = "#0F1217";
    ctx.fillRect(0, 0, width, height);
  }

  // Smooth enter (0..0.22), hold (0.22..0.78), exit (0.78..1.0)
  const enter = math.easeOutQuint(math.remap(progress, 0.02, 0.24, 0, 1));
  const exit = 1 - math.easeInOutCubic(math.remap(progress, 0.76, 0.98, 0, 1));
  const vis = Math.min(enter, exit);
  if (vis <= 0.001) return;

  const boxX = width * 0.08;
  const boxY = height * 0.72;
  const boxW = width * 0.52 * vis;
  const boxH = height * 0.15;

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, Math.max(8, boxW), boxH, height * 0.016);
  ctx.clip();

  ctx.fillStyle = String(params.panelColor || "#14171D");
  ctx.globalAlpha = 0.94;
  ctx.fillRect(boxX, boxY, boxW, boxH);

  // Left brand bar
  ctx.globalAlpha = 1;
  ctx.fillStyle = String(params.accentColor || "#FE9300");
  ctx.fillRect(boxX, boxY, width * 0.01, boxH);

  const textSlide = (1 - vis) * width * 0.04;
  ctx.fillStyle = "#FFFFFF";
  ctx.font = \`800 \${Math.round(height * 0.046)}px Inter, Segoe UI, sans-serif\`;
  ctx.textBaseline = "middle";
  ctx.fillText(String(params.headline || ""), boxX + width * 0.028 - textSlide, boxY + boxH * 0.39);

  ctx.fillStyle = String(params.accentColor || "#FE9300");
  ctx.font = \`700 \${Math.round(height * 0.022)}px Inter, Segoe UI, sans-serif\`;
  ctx.fillText(String(params.subline || ""), boxX + width * 0.029 - textSlide * 0.6, boxY + boxH * 0.73);
  ctx.restore();
}
`,
  },

  // ===========================================================================
  // 3D STYLES (ADAPTED FROM `petergpt/cpp-3d-styles` RECIPES)
  // ===========================================================================
  {
    id: "cpp3d-brass-marquetry",
    dimension: "3d",
    badge: "3D · CPP-STYLE #01A",
    name: "Chased Brass & Velvet Marquetry",
    description:
      "Adapted from cpp-3d-styles #01a: streamlined gold ribs and dark forest arches swept by warm reflected headlamp optics.",
    recommendedExport: "mp4",
    defaultConfig: {
      aspect: "16:9",
      resolution: "1080p",
      fps: 30,
      durationSec: 6,
      seamlessLoop: true,
      transparentBg: false,
    },
    recipe3d: {
      id: "01a",
      style: "Chased brass marquetry",
      collection: "Craft",
      mood: "Elegant",
      camera: "Pull back",
      movement: "Reveal",
      light: "Reflected",
      form: "Stack curved horizontal sections and repeat trim radius in arched rings.",
      surface: "Brushed metallic gold bevels over deep forest satin veneer.",
      optics: "Sweep warm reflection across metal normals while breathing FOV smoothly.",
      timing: "Continuous orbital glide with harmonic headlamp sweep.",
      palette: ["#2d3c34", "#6f5736", "#bf904c", "#b7aa73", "#da5938"],
    },
    promptHint:
      "Art-deco brass and emerald marquetry architectural arches with warm gliding light reflections",
    starterCode: `export const params = [
  { key: "brassColor", label: "Chased Brass", type: "color", default: "#BF904C" },
  { key: "forestColor", label: "Emerald Veneer", type: "color", default: "#2D3C34" },
  { key: "emberColor", label: "Lamp Glow", type: "color", default: "#DA5938" },
  { key: "archCount", label: "Vault Ribs", type: "number", default: 7, min: 4, max: 12, step: 1 },
  { key: "cameraSway", label: "Camera Glide", type: "number", default: 1.1, min: 0.2, max: 2.5, step: 0.1 }
];

export function setup(api) {
  const { THREE, scene, params } = api;
  scene.fog = new THREE.FogExp2(0x141c18, 0.065);

  const ambient = new THREE.AmbientLight(0xb7aa73, 0.55);
  scene.add(ambient);

  const keyLight = new THREE.DirectionalLight(0xffe2b0, 2.4);
  keyLight.position.set(4, 7, 5);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  scene.add(keyLight);

  const sweepLight = new THREE.PointLight(0xda5938, 6, 18);
  scene.add(sweepLight);

  const brassMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(params.brassColor || "#BF904C"),
    metalness: 0.86,
    roughness: 0.24,
  });

  const veneerMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(params.forestColor || "#2D3C34"),
    metalness: 0.18,
    roughness: 0.62,
  });

  // Floor marquetry stage
  const floor = new THREE.Mesh(new THREE.BoxGeometry(22, 0.3, 24), veneerMat);
  floor.position.y = -1.65;
  floor.receiveShadow = true;
  scene.add(floor);

  // Brass inlay rails
  const railGeo = new THREE.BoxGeometry(0.12, 0.05, 22);
  for (const xOff of [-1.4, -0.45, 0.45, 1.4]) {
    const rail = new THREE.Mesh(railGeo, brassMat);
    rail.position.set(xOff, -1.48, 0);
    scene.add(rail);
  }

  // Streamlined centerpiece sculpture
  const coreGroup = new THREE.Group();
  for (let i = 0; i < 6; i++) {
    const band = new THREE.Mesh(
      new THREE.CylinderGeometry(0.55 - i * 0.05, 0.65 - i * 0.05, 0.2, 32),
      i % 2 === 0 ? brassMat : veneerMat
    );
    band.position.y = -0.9 + i * 0.28;
    band.castShadow = true;
    band.receiveShadow = true;
    coreGroup.add(band);
  }
  scene.add(coreGroup);

  // Arched vault ribs
  const arches = [];
  const count = 12;
  for (let i = 0; i < count; i++) {
    const torus = new THREE.Mesh(
      new THREE.TorusGeometry(2.7, 0.085, 20, 64, Math.PI * 1.18),
      brassMat
    );
    torus.rotation.z = -Math.PI * 0.09;
    torus.castShadow = true;
    scene.add(torus);
    arches.push(torus);
  }

  return { brassMat, veneerMat, sweepLight, coreGroup, arches };
}

export function renderAt(t, api) {
  const { THREE, scene, camera, progress, tau, params, state, transparentBg } = api;
  const phase = progress * tau;

  if (!transparentBg) {
    scene.background = new THREE.Color("#141C18");
  }

  state.brassMat.color.set(String(params.brassColor || "#BF904C"));
  state.veneerMat.color.set(String(params.forestColor || "#2D3C34"));
  state.sweepLight.color.set(String(params.emberColor || "#DA5938"));

  const activeArches = Math.max(4, Math.min(12, Math.round(Number(params.archCount || 7))));
  state.arches.forEach((arch, idx) => {
    arch.visible = idx < activeArches;
    const zPos = -5.5 + idx * (11 / Math.max(1, activeArches - 1));
    arch.position.set(0, -0.4 + Math.sin(phase + idx * 0.55) * 0.08, zPos);
  });

  state.coreGroup.rotation.y = phase;
  state.coreGroup.position.y = Math.sin(phase * 2) * 0.1;

  state.sweepLight.position.set(
    Math.sin(phase) * 2.6,
    1.1 + Math.cos(phase * 2) * 0.5,
    Math.cos(phase) * 3.8
  );

  const sway = Number(params.cameraSway || 1.1);
  camera.fov = 44 + Math.sin(phase) * 3.5;
  camera.updateProjectionMatrix();
  camera.position.set(
    Math.sin(phase) * sway,
    0.85 + Math.cos(phase) * 0.25,
    6.2 + Math.cos(phase) * 0.65
  );
  camera.lookAt(0, -0.1, 0);
}
`,
  },

  {
    id: "cpp3d-tactile-clay",
    dimension: "3d",
    badge: "3D · TACTILE CLAY",
    name: "Soft Matte Clay & Isometric Studio",
    description:
      "Warm architectural clay forms with soft contact shadows and harmonic levitation — inspired by WWDC & cpp-3d-styles clay studies.",
    recommendedExport: "mp4",
    defaultConfig: {
      aspect: "16:9",
      resolution: "1080p",
      fps: 30,
      durationSec: 5,
      seamlessLoop: true,
      transparentBg: false,
    },
    recipe3d: {
      id: "clay-04",
      style: "Architectural matte clay",
      collection: "Sculptural",
      mood: "Warm & Minimal",
      camera: "Isometric orbit",
      movement: "Harmonic wave",
      light: "Soft key + cool fill",
      form: "Rounded modular blocks and floating spheres over a stepped plinth.",
      surface: "Chalky matte clay roughness (0.82) with subtle subsurface warmth.",
      optics: "Soft shadow cascades with gentle warm/cool bounce separation.",
      timing: "Phase-shifted vertical wave completing one exact cycle.",
      palette: ["#F4EFE6", "#E07A5F", "#3D405B", "#81B29A", "#F2CC8F"],
    },
    promptHint:
      "Minimalist warm matte clay geometric blocks and floating spheres in soft studio light",
    starterCode: `export const params = [
  { key: "terracotta", label: "Clay Coral", type: "color", default: "#E07A5F" },
  { key: "sage", label: "Clay Sage", type: "color", default: "#81B29A" },
  { key: "sand", label: "Studio Plinth", type: "color", default: "#F2CC8F" },
  { key: "waveHeight", label: "Float Height", type: "number", default: 0.55, min: 0.1, max: 1.2, step: 0.05 }
];

export function setup(api) {
  const { THREE, scene } = api;

  const hemi = new THREE.HemisphereLight(0xfff7ed, 0x2b3040, 1.35);
  scene.add(hemi);

  const dir = new THREE.DirectionalLight(0xfff1dc, 2.0);
  dir.position.set(5, 9, 6);
  dir.castShadow = true;
  dir.shadow.mapSize.set(1024, 1024);
  scene.add(dir);

  const matCoral = new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0.04 });
  const matSage = new THREE.MeshStandardMaterial({ roughness: 0.84, metalness: 0.04 });
  const matSand = new THREE.MeshStandardMaterial({ roughness: 0.88, metalness: 0.02 });

  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.6, 0.45, 48), matSand);
  plinth.position.y = -1.25;
  plinth.receiveShadow = true;
  scene.add(plinth);

  const items = [];
  const grid = [-1.25, 0, 1.25];
  let idx = 0;
  for (const gx of grid) {
    for (const gz of grid) {
      const isCenter = gx === 0 && gz === 0;
      const geo = isCenter
        ? new THREE.SphereGeometry(0.56, 36, 36)
        : (idx % 2 === 0
            ? new THREE.CylinderGeometry(0.36, 0.36, 0.9, 28)
            : new THREE.TorusGeometry(0.34, 0.14, 20, 40));
      const mesh = new THREE.Mesh(geo, idx % 2 === 0 ? matCoral : matSage);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
      items.push({ mesh, gx, gz, idx, isCenter });
      idx++;
    }
  }

  return { matCoral, matSage, matSand, items };
}

export function renderAt(t, api) {
  const { THREE, scene, camera, progress, tau, params, state, transparentBg } = api;
  const phase = progress * tau;

  if (!transparentBg) {
    scene.background = new THREE.Color("#1C1F26");
  }

  state.matCoral.color.set(String(params.terracotta || "#E07A5F"));
  state.matSage.color.set(String(params.sage || "#81B29A"));
  state.matSand.color.set(String(params.sand || "#F2CC8F"));

  const amp = Number(params.waveHeight || 0.55);
  for (const item of state.items) {
    const offset = item.idx * 0.65;
    const lift = Math.sin(phase + offset) * amp;
    item.mesh.position.set(item.gx, -0.25 + lift * 0.55, item.gz);
    item.mesh.rotation.y = phase + offset * 0.5;
    if (!item.isCenter) {
      item.mesh.rotation.x = Math.sin(phase + offset) * 0.35;
    }
  }

  camera.position.set(Math.sin(phase) * 1.4 + 4.6, 3.6, Math.cos(phase) * 1.4 + 4.8);
  camera.lookAt(0, -0.2, 0);
}
`,
  },

  {
    id: "cpp3d-prismatic-glass",
    dimension: "3d",
    badge: "3D · CRYSTAL OPTICS",
    name: "Prismatic Crystal & Neon Optics",
    description:
      "Layered crystal icosahedron with orbiting neon rim lights and floating light motes — ready for 4K loop or Alpha .MOV export.",
    recommendedExport: "mov_alpha",
    defaultConfig: {
      aspect: "16:9",
      resolution: "1080p",
      fps: 30,
      durationSec: 6,
      seamlessLoop: true,
      transparentBg: false,
    },
    recipe3d: {
      id: "crystal-19",
      style: "Layered crystal optics",
      collection: "Optics",
      mood: "Futuristic",
      camera: "Slow push orbit",
      movement: "Counter-rotating facets",
      light: "Dual chromatic rim lights",
      form: "Faceted outer crystal shell enclosing a warm emissive core.",
      surface: "Polished physical clearcoat & specular sheen.",
      optics: "Opposing warm amber and electric cyan point lights sweeping facet normals.",
      timing: "Exact 1:2 harmonic rotation between inner core and outer shell.",
      palette: ["#0B0E14", "#FE9300", "#38BDF8", "#E2E8F0", "#818CF8"],
    },
    promptHint:
      "Glowing futuristic faceted crystal core with warm orange and cyan rim lighting in dark space",
    starterCode: `export const params = [
  { key: "warmLight", label: "Amber Rim Light", type: "color", default: "#FE9300" },
  { key: "coolLight", label: "Cyan Rim Light", type: "color", default: "#38BDF8" },
  { key: "crystalTint", label: "Crystal Tint", type: "color", default: "#E2E8F0" },
  { key: "moteCount", label: "Light Motes", type: "number", default: 28, min: 8, max: 60, step: 2 }
];

export function setup(api) {
  const { THREE, scene } = api;

  scene.add(new THREE.AmbientLight(0x334155, 0.9));

  const lightA = new THREE.PointLight(0xfe9300, 14, 20);
  const lightB = new THREE.PointLight(0x38bdf8, 14, 20);
  scene.add(lightA, lightB);

  const crystalMat = new THREE.MeshPhysicalMaterial({
    color: 0xe2e8f0,
    metalness: 0.12,
    roughness: 0.08,
    transmission: 0.72,
    thickness: 1.4,
    ior: 1.48,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    flatShading: true,
  });

  const coreMat = new THREE.MeshStandardMaterial({
    color: 0xfe9300,
    emissive: 0xfe9300,
    emissiveIntensity: 1.4,
    roughness: 0.25,
    metalness: 0.6,
  });

  const shell = new THREE.Mesh(new THREE.IcosahedronGeometry(1.45, 1), crystalMat);
  const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.62, 0), coreMat);
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(2.15, 0.03, 16, 96),
    new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.9, roughness: 0.2 })
  );
  scene.add(shell, core, ring);

  const motes = [];
  const moteGeo = new THREE.SphereGeometry(0.045, 12, 12);
  for (let i = 0; i < 60; i++) {
    const m = new THREE.Mesh(
      moteGeo,
      new THREE.MeshBasicMaterial({ color: i % 2 === 0 ? 0xfe9300 : 0x38bdf8 })
    );
    scene.add(m);
    motes.push(m);
  }

  return { lightA, lightB, crystalMat, coreMat, shell, core, ring, motes };
}

export function renderAt(t, api) {
  const { THREE, scene, camera, progress, tau, params, state, transparentBg } = api;
  const phase = progress * tau;

  if (!transparentBg) {
    scene.background = new THREE.Color("#0B0E14");
  }

  state.lightA.color.set(String(params.warmLight || "#FE9300"));
  state.lightB.color.set(String(params.coolLight || "#38BDF8"));
  state.crystalMat.color.set(String(params.crystalTint || "#E2E8F0"));
  state.coreMat.color.set(String(params.warmLight || "#FE9300"));
  state.coreMat.emissive.set(String(params.warmLight || "#FE9300"));

  state.shell.rotation.y = phase;
  state.shell.rotation.x = Math.sin(phase) * 0.35;

  state.core.rotation.y = -phase * 2;
  state.core.rotation.z = phase;
  const coreScale = 1 + Math.sin(phase * 2) * 0.1;
  state.core.scale.setScalar(coreScale);

  state.ring.rotation.x = Math.PI * 0.38 + Math.sin(phase) * 0.22;
  state.ring.rotation.y = phase;

  state.lightA.position.set(Math.cos(phase) * 3.8, Math.sin(phase * 2) * 1.6, Math.sin(phase) * 3.8);
  state.lightB.position.set(Math.cos(phase + Math.PI) * 3.8, -Math.sin(phase * 2) * 1.6, Math.sin(phase + Math.PI) * 3.8);

  const count = Math.max(8, Math.min(60, Math.round(Number(params.moteCount || 28))));
  state.motes.forEach((m, i) => {
    m.visible = i < count;
    const r = 2.4 + (i % 5) * 0.38;
    const a = phase + i * 0.47;
    m.position.set(
      Math.cos(a) * r,
      Math.sin(phase * 2 + i * 0.7) * 1.15,
      Math.sin(a) * r
    );
  });

  camera.position.set(Math.sin(phase) * 0.6, 0.35 + Math.cos(phase) * 0.25, 5.6);
  camera.lookAt(0, 0, 0);
}
`,
  },
]
