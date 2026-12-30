export const dimension = "3d";

export const params = [
  { key: "bulbColor", label: "Warm Bulbs", type: "color", default: "#ff8a24" },
  { key: "accentColor", label: "Teal Bulbs", type: "color", default: "#22d3e8" },
  { key: "skyColor", label: "Night Sky", type: "color", default: "#0a6a86" },
  { key: "wheelSpeed", label: "Ride Speed", type: "number", default: 1, min: 0, max: 3, step: 1 },
  { key: "glow", label: "Light Glow", type: "number", default: 1, min: 0.2, max: 2, step: 0.05 },
  { key: "bokeh", label: "Lens Blur", type: "number", default: 1, min: 0, max: 2, step: 0.05 }
];

const TAU = Math.PI * 2;
const FOCUS = 18;

export function setup(api) {
  const THREE = api.THREE;
  let seed = 2612;
  const R = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const V = (x, y, z) => new THREE.Vector3(x, y, z);

  // ---- sky ----
  const skyColor = new THREE.Vector3(0.04, 0.42, 0.53);
  let bg = null;
  if (!api.transparentBg) {
    bg = api.fx.createFullscreenShader({
      depthBackground: true,
      uniforms: { uSky: { value: skyColor } },
      fragmentShader: `
        uniform vec3 uSky;
        void main() {
          vec2 p = vec2(vUv.x * uAspect, vUv.y);
          vec2 drift = vec2(cos(uPhase), sin(uPhase)) * 0.08;
          float warp = ssFbm(p * 2.2 + drift);
          float c1 = ssFbm(p * vec2(2.2, 3.6) + warp * 2.4 - drift);
          float c2 = ssFbm(p * 6.0 + c1 * 2.0 + drift);
          float cloud = c1 * 0.72 + c2 * 0.28;
          float high = smoothstep(0.3, 1.0, vUv.y);
          vec3 col = mix(uSky * 1.05, uSky * vec3(0.16, 0.26, 0.42), high);
          col = mix(col, uSky * vec3(0.06, 0.13, 0.22), smoothstep(0.44, 0.66, cloud) * smoothstep(0.32, 0.6, vUv.y));
          col += uSky * 0.8 * smoothstep(0.5, 0.26, cloud) * (1.0 - high * 0.4);
          col += uSky * 0.45 * smoothstep(0.55, 0.8, c2) * (1.0 - smoothstep(0.44, 0.66, cloud));
          col += vec3(0.5, 0.22, 0.09) * exp(-pow((vUv.y - 0.27) * 9.0, 2.0)) * exp(-pow((vUv.x - 0.55) * 2.0, 2.0));
          col *= 1.0 - 0.42 * pow(length((vUv - 0.5) * vec2(1.15, 1.0)), 2.0);
          col += (ssHash21(gl_FragCoord.xy) - 0.5) * 0.012;
          gl_FragColor = vec4(col, 1.0);
        }`
    });
  }

  const ground = api.layer("ground", { label: "Wet Asphalt & Reflections", kind: "background" });
  const midway = api.layer("midway", { label: "Stalls, Market & Crowd", kind: "background" });
  const wheel = api.layer("wheel", { label: "Ferris Wheel", kind: "hero" });
  const carousel = api.layer("carousel", { label: "Carousel & Marquee", kind: "hero" });
  const strings = api.layer("strings", { label: "String Lights & Pennants", kind: "fx" });
  const bokehGroup = api.layer("bokeh", { label: "Bokeh Atmosphere", kind: "fx" });

  api.scene.environmentIntensity = 0.3;
  api.fx.fog({ color: "#0d4459", near: 24, far: 80 });
  const sun = api.fx.sun({ azimuth: 145, elevation: 30, area: 18, color: "#8fc4ff", intensity: 0.7 });
  api.scene.add(new THREE.HemisphereLight("#2f8fb4", "#2a1206", 0.6));
  [[-4.7, 3.2, -1.5, "#ff8a2a", 26], [6.5, 2.6, 1.4, "#ff9030", 24], [-9, 2.6, -0.5, "#ff5030", 20],
   [1.5, 3, -12, "#ffb050", 40], [-2, 1.2, -6, "#22c8ee", 8], [9, 5, 0, "#22c8ee", 10]]
    .forEach(([x, y, z, color, power]) => {
      const l = new THREE.PointLight(color, power, 18, 2);
      l.position.set(x, y, z);
      api.scene.add(l);
    });

  const std = (color, roughness = 0.6, metalness = 0.15) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness, envMapIntensity: 0.3 });
  const lit = (color, power) =>
    new THREE.MeshStandardMaterial({ color: "#000000", emissive: color, emissiveIntensity: power });
  const steel = std("#7a3020", 0.35, 0.65), maroon = std("#54121a"), cream = std("#e8c4a4"),
    teal = std("#0b4a63", 0.45, 0.25), navy = std("#0d2438"), dark = std("#0c070b", 0.9, 0);
  const amberGlass = lit("#ff8a1c", 1.3), redGlass = lit("#ff2a18", 1.1), tealGlass = lit("#10c4e4", 0.9),
    paleGlass = lit("#ffc77a", 0.8);

  const mesh = (geo, mat, parent, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };
  const box = (w, h, d, mat, parent, x, y, z) => mesh(new THREE.BoxGeometry(w, h, d), mat, parent, x, y, z);
  const beam = (a, b, r, mat, parent) => {
    const dir = b.clone().sub(a);
    const m = mesh(new THREE.CylinderGeometry(r, r, dir.length(), 8), mat, parent);
    m.position.copy(a).addScaledVector(dir, 0.5);
    m.quaternion.setFromUnitVectors(V(0, 1, 0), dir.normalize());
    return m;
  };

  // ---- lamps: solid instanced bulbs, bloomed by the host ----
  const bulbSets = [];
  const bulbGeo = new THREE.SphereGeometry(1, 8, 6);
  const bulbs = (list, parent) => {
    const im = new THREE.InstancedMesh(bulbGeo, new THREE.MeshBasicMaterial({ color: "#ffffff" }), list.length);
    const o = new THREE.Object3D(), c = new THREE.Color(1, 0.5, 0.1);
    list.forEach((b, i) => {
      o.position.copy(b.p);
      o.scale.setScalar(b.r);
      o.updateMatrix();
      im.setMatrixAt(i, o.matrix);
      im.setColorAt(i, c);
    });
    im.frustumCulled = false;
    im.userData.ssNoShadow = true;
    api.fx.glow(im, { strength: 0.34, spread: 0.8 });
    parent.add(im);
    bulbSets.push({ im, list });
  };

  // ---- soft halos and bokeh discs: camera-facing quads (same size at any resolution) ----
  const U = {
    uPhase: { value: 0 }, uGain: { value: 1 },
    uC0: { value: new THREE.Vector3(1, 0.5, 0.1) }, uC1: { value: new THREE.Vector3(0.13, 0.83, 0.91) },
    uC2: { value: new THREE.Vector3(1, 0.86, 0.66) }, uC3: { value: new THREE.Vector3(1, 0.16, 0.1) }
  };
  const discGain = { value: 1 };
  const sprites = (list, parent, disc, gain) => {
    const quad = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = quad.index;
    geo.setAttribute("position", quad.getAttribute("position"));
    geo.setAttribute("uv", quad.getAttribute("uv"));
    const attr = (name, get, size) => geo.setAttribute(name,
      new THREE.InstancedBufferAttribute(new Float32Array(list.flatMap(get)), size));
    attr("iPos", (g) => [g.p.x, g.p.y, g.p.z], 3);
    attr("iData", (g) => [g.s, g.c, g.a, R()], 4);
    geo.instanceCount = list.length;
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { ...U, uDisc: { value: disc }, uMul: gain || { value: 1 } },
      vertexShader: `
        attribute vec3 iPos; attribute vec4 iData;
        uniform float uPhase, uDisc;
        uniform vec3 uC0, uC1, uC2, uC3;
        varying vec3 vC; varying float vA; varying vec2 vQ;
        void main() {
          vec3 p = iPos;
          float s = iData.w * 43.0;
          p.x += sin(uPhase + s) * 0.12 * uDisc;
          p.y += cos(uPhase + s * 1.7) * 0.09 * uDisc;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          mv.xy += position.xy * iData.x;
          gl_Position = projectionMatrix * mv;
          vQ = uv - 0.5;
          vC = iData.y < 0.5 ? uC0 : iData.y < 1.5 ? uC1 : iData.y < 2.5 ? uC2 : uC3;
          vA = iData.z * (0.82 + 0.18 * sin(uPhase * (1.0 + floor(iData.w * 3.0)) + s));
        }`,
      fragmentShader: `
        uniform float uGain, uDisc, uMul;
        varying vec3 vC; varying float vA; varying vec2 vQ;
        void main() {
          float d = length(vQ) * 2.0;
          if (d > 1.0) discard;
          float halo = pow(1.0 - d, 2.2);
          float disc = smoothstep(1.0, 0.86, d) * (0.75 + 0.25 * smoothstep(0.5, 0.92, d));
          gl_FragColor = vec4(vC, mix(halo, disc, uDisc) * vA * uGain * uMul);
        }`
    });
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    // discs already look out of focus, so the lens blur must not wash them out
    if (disc) m.userData.ssAfterDof = true;
    parent.add(m);
  };
  const halos = (list, parent, size, alpha) =>
    sprites(list.map((b) => ({ p: b.p, s: b.r * size, c: b.c, a: alpha })), parent, 0);

  // ---- ground: wet asphalt ----
  const asphalt = api.fx.surface("stone", { color: "#0e1620", repeat: 30, seed: 7, bump: 0.8, roughness: 0.5, wetness: 0.65 });
  const floor = mesh(new THREE.PlaneGeometry(120, 90), asphalt, ground, 0, 0, -20);
  floor.rotation.x = -Math.PI / 2;
  const water = api.fx.puddle({ size: [60, 44], y: 0.004, coverage: 0.8, smear: 0.065, ripple: 0.006, strength: 0.6, tint: "#0c141c", seed: 1.7 });
  water.position.z = -6;
  ground.add(water);

  // ---- ferris wheel ----
  const HUB = 6.85, RAD = 3.8, N = 12;
  const root = new THREE.Group();
  root.position.set(-4.7, 0, -4);
  wheel.add(root);
  const legs = new THREE.Group();
  root.add(legs);
  [-0.8, 0.8].forEach((z) => {
    [-2.3, 2.3].forEach((x) => beam(V(x, 0.15, z * 1.6), V(0, HUB, z), 0.11, steel, legs));
    beam(V(-1.35, 2.9, z * 1.34), V(1.35, 2.9, z * 1.34), 0.06, steel, legs);
    box(5.4, 0.3, 0.5, maroon, legs, 0, 0.15, z * 1.6);
  });
  const rotor = new THREE.Group();
  rotor.position.y = HUB;
  root.add(rotor);
  [-0.35, 0.35].forEach((z) => {
    [RAD, RAD * 0.9, RAD * 0.3].forEach((r) => mesh(new THREE.TorusGeometry(r, 0.04, 8, 96), steel, rotor, 0, 0, z));
  });
  mesh(new THREE.TorusGeometry(RAD + 0.05, 0.035, 8, 128), amberGlass, rotor, 0, 0, 0.4);
  const wheelBulbs = [];
  for (let i = 0; i < N; i++) {
    const a = i / N * TAU, c = Math.cos(a), s = Math.sin(a), b = a + TAU / N;
    [-0.35, 0.35].forEach((z) => beam(V(0, 0, z), V(c * RAD, s * RAD, z), 0.03, steel, rotor));
    beam(V(c * RAD, s * RAD, -0.35), V(c * RAD, s * RAD, 0.35), 0.05, steel, rotor);
    beam(V(c * RAD * 0.9, s * RAD * 0.9, 0.35), V(Math.cos(b) * RAD, Math.sin(b) * RAD, 0.35), 0.022, steel, rotor);
    for (let k = 4; k <= 22; k++) {
      const r = RAD * k / 23;
      [-0.1, 0, 0.1].forEach((o) => wheelBulbs.push({
        p: V(c * r - s * o * (0.5 + r / RAD), s * r + c * o * (0.5 + r / RAD), 0.45),
        r: 0.038, c: 0, k: r * 2.6, col: o === 0 && k % 2 ? 2 : 0
      }));
    }
  }
  for (let i = 0; i < 150; i++) {
    const a = i / 150 * TAU;
    wheelBulbs.push({ p: V(Math.cos(a) * RAD, Math.sin(a) * RAD, 0.47), r: 0.05, c: 0, k: (i % 6) * TAU / 6 });
  }
  api.fx.rim(legs, { color: "#ffb070", power: 3, strength: 0.7 });
  bulbs(wheelBulbs, rotor);
  halos(wheelBulbs.filter((_, i) => i % 3 === 0), rotor, 9, 0.16);

  mesh(new THREE.CylinderGeometry(0.6, 0.6, 1.1, 32), maroon, rotor).rotation.x = Math.PI / 2;
  const hubLamp = mesh(new THREE.TorusGeometry(0.46, 0.1, 12, 48), lit("#ff6a12", 2.6), rotor, 0, 0, 0.62);
  api.fx.glow(hubLamp);
  mesh(new THREE.CircleGeometry(0.36, 32), lit("#b01c08", 1.2), rotor, 0, 0, 0.62);

  const gondolas = [];
  for (let i = 0; i < N; i++) {
    const g = new THREE.Group();
    const paint = i % 2 ? maroon : std("#7a1c14", 0.4, 0.3);
    beam(V(0, 0, 0), V(0, -0.22, 0), 0.03, steel, g);
    mesh(new THREE.ConeGeometry(0.4, 0.22, 10), paint, g, 0, -0.3, 0);
    box(0.6, 0.34, 0.5, paint, g, 0, -0.66, 0);
    box(0.5, 0.1, 0.52, amberGlass, g, 0, -0.45, 0);
    root.add(g);
    gondolas.push(g);
  }
  api.fx.contactShadow(root, { y: 0.01, size: 6, parent: ground });

  // ---- carousel and the two marquee rings ----
  const car = new THREE.Group();
  car.position.set(7.4, 0, -2);
  carousel.add(car);
  mesh(new THREE.CylinderGeometry(3, 3.15, 0.45, 48), maroon, car, 0, 0.22, 0);
  mesh(new THREE.CylinderGeometry(0.85, 0.85, 2.8, 24), amberGlass, car, 0, 1.85, 0).scale.set(0.8, 1, 0.8);
  for (let i = 0; i < 16; i++) {
    const roof = mesh(new THREE.ConeGeometry(3.15, 1.15, 4, 1, true, i / 16 * TAU, TAU / 16),
      std(i % 2 ? "#8d1a20" : "#d8b090"), car, 0, 3.95, 0);
    roof.material.side = THREE.DoubleSide;
    mesh(new THREE.CylinderGeometry(3.12, 3.12, 0.42, 3, 1, true, i / 16 * TAU, TAU / 16),
      i % 2 ? redGlass : amberGlass, car, 0, 3.2, 0).material.side = THREE.DoubleSide;
  }
  const rideBulbs = [];
  for (let i = 0; i < 96; i++) {
    const a = i / 96 * TAU;
    [3.45, 3.2, 2.95].forEach((y, j) => rideBulbs.push({
      p: V(Math.sin(a) * 3.2, y, Math.cos(a) * 3.2), r: j === 1 ? 0.04 : 0.065, c: j === 1 ? 2 : 0, k: (i % 4) * TAU / 4
    }));
  }
  const spin = new THREE.Group();
  car.add(spin);
  const seats = [];
  for (let i = 0; i < N; i++) {
    const a = i / N * TAU;
    const pole = new THREE.Group();
    pole.position.set(Math.sin(a) * 2.35, 0, Math.cos(a) * 2.35);
    pole.rotation.y = a;
    beam(V(0, 0.45, 0), V(0, 3.1, 0), 0.035, cream, pole);
    const seat = new THREE.Group();
    mesh(new THREE.SphereGeometry(0.34, 16, 10, 0, TAU, Math.PI / 2, Math.PI / 2), i % 2 ? teal : maroon, seat);
    mesh(new THREE.TorusGeometry(0.34, 0.035, 8, 28), cream, seat).rotation.x = Math.PI / 2;
    pole.add(seat);
    spin.add(pole);
    seats.push(seat);
  }
  const marquee = (x, y, z, r, face, ringMat, c, n, size) => {
    const disc = mesh(new THREE.CircleGeometry(r * 0.66, 40), face, car, x, y, z);
    mesh(new THREE.TorusGeometry(r * 0.78, r * 0.13, 12, 56), ringMat, car, x, y, z + 0.04);
    mesh(new THREE.TorusGeometry(r * 1.02, 0.07, 10, 56), maroon, car, x, y, z);
    for (let i = 0; i < n; i++) {
      const a = i / n * TAU;
      rideBulbs.push({ p: V(x + Math.cos(a) * r * 1.12, y + Math.sin(a) * r * 1.12, z + 0.1), r: size, c, k: (i % 3) * TAU / 3 });
    }
    return disc;
  };
  marquee(-1.55, 5.45, 0.9, 1.0, paleGlass, amberGlass, 0, 30, 0.075);
  marquee(0.9, 5.95, 0.2, 1.25, lit("#8a1220", 0.8), tealGlass, 1, 30, 0.11);
  mesh(new THREE.CircleGeometry(0.34, 32), paleGlass, car, 0.9, 5.95, 0.3);
  beam(V(-1.55, 3.9, 0.7), V(-1.55, 4.4, 0.8), 0.12, steel, car);
  beam(V(0.9, 4.2, 0), V(0.9, 4.7, 0.1), 0.12, steel, car);
  bulbs(rideBulbs, car);
  halos(rideBulbs.filter((_, i) => i % 2 === 0), car, 8, 0.18);
  api.fx.rim(spin, { color: "#ffc58a", power: 3, strength: 0.8 });
  api.fx.contactShadow(car, { y: 0.01, size: 7, parent: ground });

  // ---- left arcade: two lit storeys, round signs, awning ----
  const stallBulbs = [];
  const arcade = new THREE.Group();
  arcade.position.set(-11.2, 0, -3.2);
  arcade.rotation.y = 0.35;
  midway.add(arcade);
  box(5.6, 5.4, 1.6, navy, arcade, 0, 2.7, -0.5);
  box(5.8, 0.22, 2, maroon, arcade, 0, 5.45, -0.4);
  box(5.8, 0.16, 2.2, maroon, arcade, 0, 2.95, -0.2);
  for (let i = 0; i < 6; i++) {
    const x = -2.3 + i * 0.92;
    box(0.62, 1.05, 0.1, i % 3 === 1 ? tealGlass : amberGlass, arcade, x, 3.72, 0.34);
    box(0.78, 1.25, 0.1, i % 2 ? redGlass : amberGlass, arcade, x, 0.95, 0.34);
    box(0.1, 1.3, 0.14, dark, arcade, x, 0.95, 0.42);
    box(0.92, 0.1, 1.1, i % 2 ? maroon : cream, arcade, x, 2.05, 0.75).rotation.x = 0.4;
  }
  const toWorld = (x, y, z) => V(x, y, z).applyAxisAngle(V(0, 1, 0), 0.35).add(arcade.position);
  [-0.5, 1.75].forEach((sx) => {
    mesh(new THREE.CircleGeometry(0.46, 32), paleGlass, arcade, sx, 4.45, 0.48);
    mesh(new THREE.TorusGeometry(0.52, 0.09, 10, 40), redGlass, arcade, sx, 4.45, 0.5);
    for (let i = 0; i < 18; i++) {
      const a = i / 18 * TAU;
      stallBulbs.push({ p: toWorld(sx + Math.cos(a) * 0.72, 4.45 + Math.sin(a) * 0.72, 0.55), r: 0.05, c: 0, k: (i % 3) * TAU / 3 });
    }
  });
  for (let i = 0; i <= 34; i++) {
    const x = -2.85 + i * 0.168;
    [5.6, 5.3, 3.02, 1.75].forEach((y, j) => stallBulbs.push({
      p: toWorld(x, y, j === 3 ? 1.35 : 0.95), r: j === 3 ? 0.04 : 0.055, c: i % 6 === 2 ? 2 : 0, k: (i % 4) * TAU / 4 + j
    }));
  }
  api.fx.contactShadow(arcade, { y: 0.01, size: 8, parent: ground });

  // ---- market: rows of small stalls with lit counters and many lamps ----
  const market = [], marketDiscs = [];
  const hues = [0, 0, 0, 0, 2, 2, 1, 3];
  const awnings = [amberGlass, redGlass, paleGlass, amberGlass, tealGlass];
  for (let i = 0; i < 30; i++) {
    const x = -9 + (i % 10) * 2.35 + R() * 1.1;
    const z = -11 - Math.floor(i / 10) * 6.5 - R() * 2.5;
    const w = 1.5 + R() * 0.9, h = 1.3 + R() * 0.7;
    box(w, h, 1.2, i % 2 ? maroon : teal, midway, x, h / 2, z);
    box(w * 0.82, h * 0.5, 0.08, awnings[i % 5], midway, x, h * 0.45, z + 0.64);
    const roof = mesh(new THREE.ConeGeometry(w * 0.78, 0.8 + R() * 0.7, 4), i % 3 ? cream : steel, midway, x, h + 0.45, z);
    roof.rotation.y = Math.PI / 4;
    const hue = hues[Math.floor(R() * hues.length)];
    for (let k = 0; k <= 9; k++) {
      market.push({ p: V(x - w / 2 + k * w / 9, h + 0.04, z + 0.72), r: 0.07, c: hue, k: k + i });
    }
    for (let k = 0; k < 7; k++) {
      marketDiscs.push({
        p: V(x + (R() - 0.5) * 2.6, 0.5 + Math.pow(R(), 1.6) * 3.2, z + 0.8 + R() * 2),
        s: 0.2 + R() * 0.34, c: hues[Math.floor(R() * hues.length)], a: 0.3 + R() * 0.45
      });
    }
  }
  bulbs(market, midway);
  bulbs(stallBulbs, midway);
  halos(stallBulbs.filter((_, i) => i % 3 === 0), midway, 9, 0.2);
  halos(market.filter((_, i) => i % 2 === 0), midway, 11, 0.24);

  // ---- distant tents ----
  for (let i = 0; i < 16; i++) {
    const x = -30 + i * 4 + R() * 2, z = -32 - R() * 14, h = 1.8 + R() * 1.8, r = 1.4 + R();
    mesh(new THREE.CylinderGeometry(r * 0.85, r * 0.85, h, 14), i % 2 ? maroon : teal, midway, x, h / 2, z);
    mesh(new THREE.ConeGeometry(r, 1.4 + R(), 14), i % 3 ? cream : steel, midway, x, h + 0.8, z);
  }

  // ---- crowd silhouettes ----
  const coat = new THREE.LatheGeometry(
    [[0, 0.55], [0.2, 0.56], [0.23, 0.8], [0.19, 1.05], [0.24, 1.32], [0.15, 1.45], [0, 1.47]]
      .map(([x, y]) => new THREE.Vector2(x, y)), 12);
  const head = new THREE.SphereGeometry(0.14, 12, 8);
  const rimWarm = std("#0c070b", 0.9, 0), rimCool = std("#070a10", 0.9, 0);
  api.fx.rim(rimWarm, { color: "#ff9a4a", power: 3.2, strength: 0.6 });
  api.fx.rim(rimCool, { color: "#36b8dc", power: 3.2, strength: 0.5 });
  const people = [];
  for (let i = 0; i < 46; i++) {
    const g = new THREE.Group();
    const x = i < 26 ? -11 + R() * 5.2 : -3 + R() * 9;
    const z = i < 26 ? 0.2 - R() * 5 : -7 - R() * 3;
    g.position.set(x, 0, z);
    g.scale.setScalar(0.82 + R() * 0.3);
    const m = i % 2 ? rimWarm : rimCool;
    mesh(coat, m, g);
    mesh(head, m, g, 0, 1.62, 0);
    [-0.09, 0.09].forEach((lx) => beam(V(lx * 1.3, 0, 0), V(lx, 0.62, 0), 0.065, m, g));
    midway.add(g);
    people.push({ g, x, o: R() * TAU });
  }

  // ---- overhead strings and pennants ----
  const lineMat = new THREE.LineBasicMaterial({ color: "#140a10" });
  const stringBulbs = [];
  const flagMats = [["#c4323a", "#ff6a48"], ["#e8a64a", "#ffd27a"], ["#167a94", "#4fe0f0"]]
    .map(([color, glowColor]) => {
      const m = api.fx.leafMaterial({ color, glowColor, strength: 0.6 });
      m.side = THREE.DoubleSide;
      return m;
    });
  const tri = new THREE.Shape();
  tri.moveTo(-0.17, 0); tri.lineTo(0.17, 0); tri.lineTo(0, -0.46);
  const flagGeo = new THREE.ShapeGeometry(tri);
  const flags = [];
  const span = (a, b, sag, n, withFlags, size = 0.07) => {
    const at = (u) => a.clone().lerp(b, u).add(V(0, -sag * 4 * u * (1 - u), 0));
    const pts = [];
    for (let i = 0; i <= n; i++) {
      pts.push(at(i / n));
      if (withFlags) {
        const f = mesh(flagGeo, flagMats[i % 3], strings);
        f.position.copy(at(i / n));
        flags.push({ f, o: i * 0.7 });
      } else {
        stringBulbs.push({ p: at(i / n).add(V(0, -0.1, 0)), r: size, c: i % 7 === 3 ? 2 : 0, k: i * 0.8 });
      }
    }
    strings.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat));
  };
  span(V(2.4, 11.4, 0), V(0.4, 2.6, -26), 1.5, 26, false, 0.1);
  span(V(5.4, 11.2, -1), V(1.8, 2.8, -26), 1.9, 24, false, 0.1);
  span(V(8.4, 10.4, -2), V(2.8, 2.8, -28), 1.7, 22, false, 0.09);
  span(V(13, 9, -4), V(4, 2.6, -28), 1.4, 20, false, 0.09);
  span(V(-1.4, 3.4, -9), V(5.4, 5, -8), 0.9, 26);
  span(V(-9, 3.6, -7), V(-1, 3, -13), 0.8, 30);
  span(V(-10.5, 5.6, -2), V(-6.6, 3.2, -8), 0.7, 16, true);
  bulbs(stringBulbs, strings);
  sprites(stringBulbs.map((b) => ({ p: b.p, s: b.r * 5.5, c: b.c, a: 0.34 })), strings, 1);

  // ---- bokeh: horizon carpet, rising trails and a few near orbs ----
  const far = [], trail = [];
  for (let i = 0; i < 330; i++) {
    far.push({
      p: V(-13 + R() * 30, 0.35 + Math.pow(R(), 2.4) * 3.2, -16 - R() * 18),
      s: 0.2 + R() * 0.46, c: hues[Math.floor(R() * hues.length)], a: 0.18 + R() * 0.42
    });
  }
  for (let i = 0; i < 130; i++) {
    const u = R(), side = R() - 0.5;
    trail.push({
      p: V(0.6 + u * 5 + side * 5.5 * u, 2.6 + u * u * 9 + (R() - 0.5) * 1.6, -20 + u * 18 + (R() - 0.5) * 3),
      s: 0.16 + R() * 0.3, c: R() < 0.82 ? 0 : 2, a: 0.22 + R() * 0.55
    });
  }
  const low = [];
  for (let i = 0; i < 60; i++) {
    const left = i < 34;
    low.push({
      p: V((left ? -10.5 : 3.5) + R() * (left ? 6 : 9), 0.28 + R() * 0.7, (left ? -2.5 : -5) - R() * 6),
      s: 0.16 + R() * 0.26, c: R() < 0.45 ? 3 : R() < 0.8 ? 0 : 1, a: 0.4 + R() * 0.45
    });
  }
  sprites(low, bokehGroup, 1, discGain);
  sprites(far, bokehGroup, 1, discGain);
  sprites(marketDiscs, bokehGroup, 1, discGain);
  sprites(trail, bokehGroup, 1, discGain);

  const lens = api.fx.dof({ focus: FOCUS, strength: 1.9, blur: 0.017, highlight: 6 });
  return { bg, skyColor, sun, U, discGain, lens, bulbSets, rotor, gondolas, spin, seats, people, flags, HUB, RAD, N };
}

export function renderAt(t, api) {
  const s = api.state, THREE = api.THREE, P = api.params;
  const phase = api.progress * api.tau;
  const hex = (h) => new THREE.Color(h).convertLinearToSRGB();

  const sky = hex(P.skyColor);
  s.skyColor.set(sky.r, sky.g, sky.b);
  if (s.bg) s.bg.update(api);

  // low camera, tilted up: horizon sits about three quarters down the frame
  const cam = api.camera;
  const baseTan = Math.tan(21 * Math.PI / 180);
  // portrait and square crop in on the wheel instead of shrinking the whole fair
  const portrait = api.aspect < 1, square = !portrait && api.aspect < 1.4;
  const fit = Math.min(portrait ? 1.9 : square ? 1.4 : 2, Math.max(1, (16 / 9) / api.aspect));
  const pan = portrait ? -3.6 : square ? -1.2 : 0;
  cam.aspect = api.aspect;
  cam.fov = 2 * Math.atan(baseTan * fit) * 180 / Math.PI;
  const x = Math.sin(phase) * 0.55;
  cam.position.set(x + pan, 1.45 + Math.sin(phase * 2) * 0.04, 14 - (1 - Math.cos(phase)) * 0.35);
  cam.lookAt(x * 0.3 + pan, 1.45 + 14 * 0.18 * fit, 0);
  cam.updateProjectionMatrix();

  s.U.uPhase.value = phase;
  s.U.uGain.value = P.glow;
  s.discGain.value = Math.min(1.4, P.bokeh);
  s.lens.blur = 0.017 * P.bokeh;
  s.lens.focus = FOCUS - (1 - Math.cos(phase)) * 0.35;

  const warm = hex(P.bulbColor), cool = hex(P.accentColor);
  s.U.uC0.value.set(warm.r, warm.g, warm.b);
  s.U.uC1.value.set(cool.r, cool.g, cool.b);

  const turn = api.progress * Math.round(P.wheelSpeed) * 2 * api.tau / s.N;
  s.rotor.rotation.z = turn;
  s.gondolas.forEach((g, i) => {
    const a = i / s.N * api.tau + turn;
    g.position.set(Math.cos(a) * s.RAD, s.HUB + Math.sin(a) * s.RAD, 0);
    g.rotation.z = Math.sin(phase * 2 + (i % 2) * Math.PI) * 0.07;
  });
  s.spin.rotation.y = turn;
  s.seats.forEach((seat, i) => { seat.position.y = 1.3 + Math.sin(phase * 3 + (i % 2) * Math.PI) * 0.25; });
  s.people.forEach((p) => {
    p.g.position.x = p.x + Math.sin(phase + p.o) * 0.12;
    p.g.position.y = Math.abs(Math.sin(phase * 4 + p.o)) * 0.025;
  });
  s.flags.forEach(({ f, o }) => {
    f.rotation.x = Math.sin(phase * 3 - o) * 0.35;
    f.rotation.z = Math.sin(phase * 2 - o) * 0.12;
  });

  const palette = [
    new THREE.Color(P.bulbColor), new THREE.Color(P.accentColor),
    new THREE.Color("#ffd9a8"), new THREE.Color("#ff2a1c")
  ];
  const col = new THREE.Color();
  s.bulbSets.forEach(({ im, list }) => {
    list.forEach((b, i) => {
      const chase = 0.5 + 0.5 * Math.sin(phase * 6 - b.k);
      col.copy(palette[b.col === undefined ? b.c : b.col]).multiplyScalar((1.4 + chase * 2.2) * (0.7 + 0.3 * P.glow));
      im.setColorAt(i, col);
    });
    im.instanceColor.needsUpdate = true;
  });
}
