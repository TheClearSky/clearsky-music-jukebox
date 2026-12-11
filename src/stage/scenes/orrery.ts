import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { SceneFactory } from '../engine';
import { COLORS, counts, dimUnderText, gridMotion, textBandHeight, idleOrbitCamera, mixInto, moteRise, motes, nightGrid, seeded, smokeSphere, stageLook, starfield } from './shared';
import { particleField } from './particles';

/**
 * A · The Orrery (clockwork sky): a gold armillary of five rings, one per band (sub, bass, low-mid, mid, high).
 * Ring speed follows its band (MOTION); the sun swells with bass (<= 8 %); brightness only rises on a rate-limited
 * accent (<= 1/s, PSE). Ring strokes are hand-drawn imperfect: slight ovals, varying width, small breaks
 * (the hellscape rulings: "0 perfect circles", "some half circles", "some always fully drawn and powerful").
 *
 * M3-R3t variants (variants.ts): A classic gold; B every other ring in cover-coloured enamel with gold between, the
 * armillary rocking on the kick; C the cover as a dim nebula sky; D per-star cover tones drifting, the planets wearing
 * the tones; E an eclipse: dark-mirror rings, a black sun inside a ring of the cover's colour.
 */
const RINGS = [
  { r: 1.15, tilt: [0.2, 0, 0.1], arcs: [[0, 1]], width: 0.032, speed: 0.07 },
  { r: 1.55, tilt: [1.15, 0.3, 0], arcs: [[0, 0.46], [0.5, 0.97]], width: 0.024, speed: -0.05 },
  { r: 1.95, tilt: [0.55, -0.6, 0.35], arcs: [[0, 1]], width: 0.028, speed: 0.035 },
  { r: 2.35, tilt: [1.45, 0.9, -0.2], arcs: [[0.02, 0.31], [0.36, 0.62], [0.66, 0.95]], width: 0.018, speed: -0.025 },
  { r: 2.8, tilt: [0.08, 0, 0], arcs: [[0, 1]], width: 0.022, speed: 0.015 },
] as const;

function ringGeometry(radius: number, width: number, from: number, to: number, seed: number): THREE.TubeGeometry {
  const rnd = seeded(seed);
  const wob = [rnd() * 6.28, rnd() * 6.28];
  const oval = 1 + (rnd() - 0.5) * 0.08;
  const pts: THREE.Vector3[] = [];
  const steps = Math.max(24, Math.round((to - from) * 180));
  for (let i = 0; i <= steps; i++) {
    const a = (from + ((to - from) * i) / steps) * Math.PI * 2;
    const rr = radius * (1 + Math.sin(a * 3 + wob[0]) * 0.008 + Math.sin(a * 7 + wob[1]) * 0.004);
    pts.push(new THREE.Vector3(Math.cos(a) * rr * oval, 0, Math.sin(a) * rr));
  }
  const curve = new THREE.CatmullRomCurve3(pts, to - from >= 0.999);
  return new THREE.TubeGeometry(curve, steps, width, 6, to - from >= 0.999);
}

export const createOrrery: SceneFactory = ({ tier, canvas, renderer, reducedMotion, variant, invalidate }) => {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(COLORS.night);
  scene.fog = new THREE.FogExp2(COLORS.night, 0.045);
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 200);

  // Image-based light for the gold (RoomEnvironment is part of three.js, MIT), built on the stage's own renderer
  // (no extra WebGL contexts: phones allow only a few).
  const gen = new THREE.PMREMGenerator(renderer);
  const env = gen.fromScene(new RoomEnvironment(), 0.04).texture;
  gen.dispose();
  scene.environment = env;
  scene.environmentIntensity = 0.55;
  const hemi = new THREE.HemisphereLight(COLORS.spell, COLORS.indigo, 0.35);
  scene.add(hemi);
  const sunLight = new THREE.PointLight(COLORS.goldLight, 6, 12, 1.6);
  scene.add(sunLight);

  const look = stageLook(variant, reducedMotion, { accent: COLORS.crystal, accent2: COLORS.lilac, deep: COLORS.indigo }, { tier });
  const M = look.motion;
  scene.add(look.dome);
  // R3u2: Constellation's smoke all round the scene (look.profile.smokeSphere).
  const smoke = look.profile.smokeSphere ? smokeSphere(tier) : null;
  if (smoke) scene.add(smoke.mesh);
  look.onTexture(invalidate ?? null);

  const c = counts(tier);
  const stars = starfield(c.stars, 60);
  scene.add(stars);
  const grid = nightGrid(60);
  grid.position.y = -2.4;
  scene.add(grid);
  const moveGrid = gridMotion(grid, look);
  const dust = motes(c.motes, 14);
  dust.position.y = -2.4;
  // R3u: a particle field follows the layer hits (kick / snare / hats); it replaces the drifting motes.
  const field = look.profile.particles ? particleField(look.profile.particles, c.field, { inner: 3.6, outer: 8.5, height: 4 }, 17) : null;
  if (field) {
    field.points.position.y = -2.4;
    // The shock disc lies in the hero's own plane (round the record / under the sun), not on the far floor.
    if (look.profile.particles === 'shock') field.points.position.y = -0.7;
    scene.add(field.points);
    dust.visible = false;
  }
  scene.add(dust);
  const rise = moteRise();

  // Rings (gold, or enamel / dark mirror per variant), ticks and planets have their own materials.
  const goldMat = new THREE.MeshStandardMaterial({ color: COLORS.gold, metalness: 0.95, roughness: 0.28, emissive: new THREE.Color(COLORS.gold), emissiveIntensity: 0.12 });
  const ringMatB = new THREE.MeshStandardMaterial({ color: COLORS.gold, metalness: 0.95, roughness: 0.28, emissive: new THREE.Color(COLORS.gold), emissiveIntensity: 0.12 });
  const tickMat = new THREE.MeshStandardMaterial({ color: COLORS.gold, metalness: 0.95, roughness: 0.28, emissive: new THREE.Color(COLORS.gold), emissiveIntensity: 0.12 });
  // TXT-03: the big rings swing down into the Now Playing strip; dim them there (screen-space) so paper stays >= 7:1.
  [goldMat, ringMatB, tickMat].forEach(dimUnderText);
  const crystalMat = new THREE.MeshStandardMaterial({ color: COLORS.crystal, metalness: 0.2, roughness: 0.15, emissive: new THREE.Color(COLORS.crystal), emissiveIntensity: 0.9 });

  const rig = new THREE.Group();
  scene.add(rig);
  const planetMats: THREE.MeshStandardMaterial[] = [];
  const rings = RINGS.map((spec, i) => {
    const holder = new THREE.Group();
    holder.rotation.set(spec.tilt[0], spec.tilt[1], spec.tilt[2]);
    const spin = new THREE.Group();
    holder.add(spin);
    const mat = i % 2 ? ringMatB : goldMat;
    spec.arcs.forEach(([a, b], j) => spin.add(new THREE.Mesh(ringGeometry(spec.r, spec.width * (j % 2 ? 0.8 : 1), a, b, 100 + i * 7 + j), mat)));
    // Rune ticks on the outer ring.
    if (i === RINGS.length - 1) {
      const tick = new THREE.BoxGeometry(0.012, 0.012, 0.11);
      const n = 48;
      const inst = new THREE.InstancedMesh(tick, tickMat, n);
      const m = new THREE.Matrix4();
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2;
        m.makeRotationY(-a).setPosition(Math.cos(a) * (spec.r + 0.09), 0, Math.sin(a) * (spec.r + 0.09));
        inst.setMatrixAt(k, m);
      }
      spin.add(inst);
    }
    // A planet rides each ring; the crystal one is "now playing".
    const pm = i === 2 ? crystalMat : new THREE.MeshStandardMaterial({ color: COLORS.gold, metalness: 0.95, roughness: 0.28, emissive: new THREE.Color(COLORS.gold), emissiveIntensity: 0.12 });
    if (i !== 2) planetMats.push(pm);
    const planet = new THREE.Mesh(new THREE.SphereGeometry(i === 2 ? 0.09 : 0.06, 24, 16), pm);
    planet.position.set(spec.r, 0, 0);
    spin.add(planet);
    rig.add(holder);
    return { spin, spec, target: 0 };
  });

  // The sun: an emissive core and a soft halo sprite.
  const sunMat = new THREE.MeshStandardMaterial({ color: COLORS.goldLight, emissive: new THREE.Color(0xffd98a), emissiveIntensity: 2.2, roughness: 0.5 });
  const sun = new THREE.Mesh(new THREE.SphereGeometry(0.32, 48, 32), sunMat);
  rig.add(sun);
  const haloTex = (() => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const g = cv.getContext('2d')!;
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,226,160,0.55)');
    grad.addColorStop(0.35, 'rgba(217,169,60,0.18)');
    grad.addColorStop(1, 'rgba(217,169,60,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(cv);
  })();
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  halo.scale.setScalar(2.6);
  rig.add(halo);
  // Eclipse corona: a thin ring sprite around the darkened sun (only drawn in the Eclipse look).
  const coronaTex = (() => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const g = cv.getContext('2d')!;
    const grad = g.createRadialGradient(64, 64, 18, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.12, 'rgba(255,255,255,0.9)');
    grad.addColorStop(0.3, 'rgba(255,255,255,0.22)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(cv);
  })();
  const corona = new THREE.Sprite(new THREE.SpriteMaterial({ map: coronaTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 }));
  corona.scale.setScalar(1.5);
  rig.add(corona);

  const cam = idleOrbitCamera(camera, canvas, new THREE.Vector3(0, 0.1, 0), 7.2, 0.32);
  let accentGlow = 0, camT = 0, wob = 0, coronaSpin = 0;
  const C = (h: number) => new THREE.Color().setHex(h, THREE.SRGBColorSpace);
  const crystalC = C(COLORS.crystal), goldL = C(COLORS.goldLight), goldC = C(COLORS.gold), spell = C(COLORS.spell), white = new THREE.Color(1, 1, 1);
  const chrome = C(0x16161f), sunCore = C(0xffd98a), black = C(0x05050a);
  const starBase = new THREE.Color(0.85, 0.88, 1.0), gridBase = new THREE.Color(0.51, 0.42, 0.72), moteBase = new THREE.Color(1.0, 0.82, 0.45);
  const pr = Math.min(devicePixelRatio, tier === 'high' ? 1.75 : tier === 'medium' ? 1.25 : 1);

  return {
    scene,
    camera,
    update(t, dt, f) {
      look.update(dt, f);
      smoke?.update(dt, f, look, canvas.height);
      const A = look.amount;
      const L = look.look;
      const d = f.drive;
      const R = look.react, rx = look.rx;
      textBandHeight.value = canvas.height || 1;
      // Motion from the (music-aware, perceptual) bands: beats move things; they never flash the frame.
      const pace = (1 + (look.energy - 0.3) * 0.4 * A) * (1 + look.val(M.spin, f) * 0.8) * look.swellBoost;
      rings.forEach((r, i) => {
        if (R) r.target += rx.stepNow * (i % 2 ? -1 : 1); // R3u2: the snare steps the rings
        else if (M.starStep && d.step) r.target += 0.05 * (i % 2 ? -1 : 1) * (0.5 + d.stepAmt);
        const stepped = r.target * (1 - Math.exp(-dt / 0.25));
        r.target -= stepped;
        r.spin.rotation.y += dt * (r.spec.speed * pace + (R ? 0 : f.bands[i] * 0.5) * Math.sign(r.spec.speed || 1)) + stepped;
      });
      // Ring materials per look: gold; alternate enamel rings (vinyl); dark mirror (eclipse).
      if (L === 'vinyl') {
        ringMatB.color.copy(goldC).lerp(look.enamel, A);
        ringMatB.emissive.copy(goldC).lerp(look.enamel, A);
        ringMatB.metalness = 0.95 - 0.6 * A;
        ringMatB.roughness = 0.28 + 0.07 * A;
      } else if (L === 'eclipse') {
        goldMat.color.copy(goldC).lerp(chrome, A);
        goldMat.emissive.copy(goldC).lerp(black, A);
        ringMatB.color.copy(goldMat.color);
        ringMatB.emissive.copy(goldMat.emissive);
        goldMat.roughness = ringMatB.roughness = 0.28 - 0.12 * A;
      }
      if (L === 'drift')
        planetMats.forEach((pm, i) => {
          pm.color.copy(goldC).lerp(look.tones[i], A);
          pm.emissive.copy(pm.color);
        });
      mixInto(crystalMat.color, crystalC, L === 'drift' ? look.drift : look.accent, A);
      mixInto(crystalMat.emissive, crystalC, L === 'drift' ? look.drift : look.accent, A);
      // The sun: warm gold; in the Eclipse look it goes dark inside a ring of the cover's colour (steady per song).
      const eclipse = L === 'eclipse' ? A : 0;
      sunMat.color.copy(goldL).lerp(black, eclipse);
      sunMat.emissive.copy(sunCore).lerp(black, eclipse);
      mixInto(sunLight.color, goldL, look.lightAccent, (0.3 + 0.5 * eclipse) * A);
      sunLight.intensity = (6 + d.pace * 3) * (1 - 0.6 * eclipse); // pace is slow (seconds), never a beat
      mixInto((halo.material as THREE.SpriteMaterial).color, white, look.accent, 0.35 * A);
      (halo.material as THREE.SpriteMaterial).opacity = 1 - 0.75 * eclipse;
      (corona.material as THREE.SpriteMaterial).color.copy(look.accent);
      (corona.material as THREE.SpriteMaterial).opacity = 0.85 * eclipse;
      coronaSpin += dt * 0.05 * (0.3 + look.val(M.swirl, f));
      (corona.material as THREE.SpriteMaterial).rotation = coronaSpin;
      mixInto(hemi.color, spell, look.lightAccent2, 0.35 * A);
      (scene.fog as THREE.FogExp2).color.copy(look.sky.horizon);
      const gridTo = L === 'drift' ? look.drift : L === 'vinyl' ? look.accent : look.accent2;
      mixInto((grid.material as THREE.ShaderMaterial).uniforms.uTint.value, gridBase, gridTo, 0.8 * A);
      moveGrid(dt, f);
      look.applyTones(grid.material as THREE.ShaderMaterial, L === 'drift' ? A : 0);
      const sm = stars.material as THREE.ShaderMaterial;
      mixInto(sm.uniforms.uTint.value, starBase, L === 'eclipse' ? white : look.accent, 0.35 * A);
      look.applyTones(sm, L === 'drift' ? 0.85 * A : 0);
      const dm = dust.material as THREE.ShaderMaterial;
      mixInto(dm.uniforms.uTint.value, moteBase, L === 'vinyl' ? look.accent2 : look.accent, 0.8 * A);
      look.applyTones(dm, L === 'drift' ? A : 0);
      // Swell: the sun (<= 8 %) and its halo; the corona breathes with it.
      const sw = look.val(M.swell, f);
      sun.scale.setScalar(1 + sw * 0.08);
      halo.scale.setScalar(2.6 * (1 + sw * 0.15));
      corona.scale.setScalar(1.5 * (1 + look.val(M.wobble, f) * 0.06));
      // The only brightness change: a rate-limited accent (<= 1/s), decaying over ~0.5 s.
      if (f.accent) accentGlow = 1;
      accentGlow *= Math.exp(-dt / 0.18);
      goldMat.emissiveIntensity = ringMatB.emissiveIntensity = tickMat.emissiveIntensity = (0.12 + accentGlow * 0.35) * (1 - 0.8 * eclipse);
      sm.uniforms.uTime.value = t;
      sm.uniforms.uHigh.value = look.val(M.sparkle, f);
      sm.uniforms.uPr.value = pr;
      dm.uniforms.uTime.value = t;
      rise(dm, dt * look.swellBoost, look.val(M.moteLift, f));
      dm.uniforms.uLift.value = R ? rx.kick * R.kickLift : 0;
      dm.uniforms.uGather.value = R ? rx.gather * R.gather : 0;
      field?.update(dt, f, look, reducedMotion, pr);
      dm.uniforms.uPr.value = pr;
      // Wobble: the armillary rocks with the kick (motion).
      if (R) {
        // R3u2: each kick tips the armillary by react.tilt degrees; it settles in react.settle s.
        const tl = rx.kick * R.tilt * (Math.PI / 180);
        rig.rotation.z = Math.sin(t * 0.06) * 0.04 - 0.4 * tl;
        rig.rotation.x = tl;
      } else {
        wob += (look.val(M.wobble, f) - wob) * (1 - Math.exp(-dt / 0.1));
        rig.rotation.z = Math.sin(t * 0.06) * 0.04 + Math.sin(t * 2.3) * 0.05 * wob;
        rig.rotation.x = Math.cos(t * 1.9) * 0.05 * wob;
      }
      camT += dt * (1 + look.val(M.camera, f) * 0.8);
      cam.update(camT, dt, R ? rx.kick * 0.5 : d.pulse);
    },
    dispose() {
      cam.dispose();
      look.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat?.dispose();
      });
      env.dispose();
      haloTex.dispose();
      coronaTex.dispose();
    },
  };
};
