export const dimension = "3d";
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
}
