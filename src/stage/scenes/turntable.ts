import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { coverUrl } from '@/library/store';
import { playerStore } from '@/player/player';
import type { SceneFactory } from '../engine';
import { COLORS, counts, gridMotion, idleOrbitCamera, mixInto, moteRise, motes, nightGrid, seeded, smokeSphere, stageLook, starfield } from './shared';
import { particleField } from './particles';
import { tonearmAngle } from './tonearm';

/**
 * E · Celestial turntable (the "object hero", closest to Nodestra's praised piano): a gold record on a dark platter above
 * the night grid. The album art is the label. 33 1/3 rpm while playing, a spin-down when paused; light sweeps the grooves
 * with the highs; a tonearm rides the track progress from the outer groove inward; stars orbit the disc and STEP forward
 * on onsets (motion, never a flash). No anisotropic shading (watch-together's NaN lesson); grooves are a bump map.
 *
 * M3-R3t variants (variants.ts) change the whole scene's colour and which part of the music moves what: A classic gold;
 * B the record pressed in the cover's colour (gold trim) and the deck rocking on the kick; C the cover as a dim nebula
 * sky; D per-star cover tones drifting; E a dark-mirror record under a black sky with a horizon ring.
 */
const RPM = 100 / 3;

function grooveBump(size: number): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#808080';
  g.fillRect(0, 0, size, size);
  const c = size / 2;
  const r = seeded(5);
  for (let rad = c * 0.36; rad < c * 0.985; rad += 1.6) {
    const v = 110 + Math.floor(r() * 50);
    g.strokeStyle = `rgb(${v},${v},${v})`;
    g.lineWidth = 0.9;
    g.beginPath();
    g.arc(c, c, rad, 0, Math.PI * 2);
    g.stroke();
  }
  // Two quiet bands between "tracks", as on a real record.
  for (const f of [0.62, 0.8]) {
    g.strokeStyle = '#9a9a9a';
    g.lineWidth = 5;
    g.beginPath();
    g.arc(c, c, c * f, 0, Math.PI * 2);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

function labelPlaceholder(): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const g = cv.getContext('2d')!;
  const grad = g.createRadialGradient(128, 128, 10, 128, 128, 128);
  grad.addColorStop(0, '#34235e');
  grad.addColorStop(1, '#0a0826');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = '#d9a93c';
  g.lineWidth = 3;
  g.beginPath();
  g.arc(128, 128, 96, 0, Math.PI * 2);
  g.stroke();
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export const createTurntable: SceneFactory = ({ tier, canvas, renderer, reducedMotion, variant, invalidate }) => {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(COLORS.night);
  scene.fog = new THREE.FogExp2(COLORS.night, 0.04);
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200);
  const gen = new THREE.PMREMGenerator(renderer);
  const env = gen.fromScene(new RoomEnvironment(), 0.04).texture;
  gen.dispose();
  scene.environment = env;
  scene.environmentIntensity = 0.6;
  const hemi = new THREE.HemisphereLight(COLORS.spell, COLORS.indigo, 0.3);
  scene.add(hemi);
  const key = new THREE.SpotLight(0xfff1d0, 22, 20, 0.55, 0.8, 1.4);
  key.position.set(2.5, 6, 3);
  scene.add(key, key.target);
  // A soft lavender back light (NOT crystal: cyan on gold reads green, and green is banned in the ClearSky palette).
  const rim = new THREE.PointLight(COLORS.spell, 1.6, 12, 1.6);
  rim.position.set(-2.5, 2.2, -5);
  scene.add(rim);

  // The playing cover reaches the whole scene: sky dome, fog, lights, grid, stars, dust, record (per variant).
  const look = stageLook(variant, reducedMotion, { accent: COLORS.crystal, accent2: COLORS.goldLight, deep: COLORS.indigo }, { tier });
  const M = look.motion;
  scene.add(look.dome);
  // R3u2: Constellation's smoke all round the scene (look.profile.smokeSphere).
  const smoke = look.profile.smokeSphere ? smokeSphere(tier) : null;
  if (smoke) scene.add(smoke.mesh);
  look.onTexture(invalidate ?? null);

  const c = counts(tier);
  const sky = starfield(c.stars, 70, 41);
  scene.add(sky);
  const grid = nightGrid(60);
  grid.position.y = -1.2;
  (grid.material as THREE.ShaderMaterial).uniforms.uStrength.value = 0.5; // the grid is close to the camera here
  scene.add(grid);
  const moveGrid = gridMotion(grid, look);
  const dust = motes(c.motes, 14, 43);
  dust.position.y = -1.2;
  // R3u: a particle field follows the layer hits (kick / snare / hats); it replaces the drifting motes.
  const field = look.profile.particles ? particleField(look.profile.particles, c.field, { inner: 3.4, outer: 8, height: 3 }, 17) : null;
  if (field) {
    field.points.position.y = -1.2;
    // The shock disc lies in the hero's own plane (round the record / under the sun), not on the far floor.
    if (look.profile.particles === 'shock') field.points.position.y = -0.3;
    scene.add(field.points);
    dust.visible = false;
  }
  scene.add(dust);
  const rise = moteRise();

  // Soft contact shadow under the platter (a radial gradient, not a shadow map).
  const shadowTex = (() => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const g = cv.getContext('2d')!;
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(0,0,0,0.75)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(cv);
  })();
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = -1.19;
  scene.add(shadow);

  const deck = new THREE.Group();
  scene.add(deck);
  // Platter: dark lacquer with a gold rim.
  const platterMat = new THREE.MeshStandardMaterial({ color: 0x0a0826, metalness: 0.4, roughness: 0.35 });
  const platter = new THREE.Mesh(new THREE.CylinderGeometry(2.75, 2.8, 0.22, 96), platterMat);
  platter.position.y = -0.15;
  deck.add(platter);
  const rimRing = new THREE.Mesh(new THREE.TorusGeometry(2.79, 0.025, 12, 160), new THREE.MeshStandardMaterial({ color: COLORS.gold, metalness: 0.95, roughness: 0.25 }));
  rimRing.rotation.x = Math.PI / 2;
  rimRing.position.y = -0.04;
  deck.add(rimRing);

  // The record: gold, with grooves as a bump map and a quiet emissive that only the accent raises.
  const bump = grooveBump(tier === 'high' ? 2048 : 1024);
  const discMat = new THREE.MeshStandardMaterial({ color: 0xc8952f, metalness: 1, roughness: 0.26, bumpMap: bump, bumpScale: 1.1, emissive: new THREE.Color(COLORS.gold), emissiveIntensity: 0.03 });
  const disc = new THREE.Group();
  disc.position.y = 0;
  deck.add(disc);
  const discTop = new THREE.Mesh(new THREE.CircleGeometry(2.6, 128), discMat);
  discTop.rotation.x = -Math.PI / 2;
  disc.add(discTop);
  // The edge stays gold in every variant: the "gold trim" of a coloured pressing.
  const discEdge = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.6, 0.03, 128, 1, true), new THREE.MeshStandardMaterial({ color: 0xb8892d, metalness: 0.9, roughness: 0.4 }));
  discEdge.position.y = -0.015;
  disc.add(discEdge);
  const trim = new THREE.Mesh(new THREE.RingGeometry(2.56, 2.6, 128), new THREE.MeshStandardMaterial({ color: COLORS.gold, metalness: 1, roughness: 0.3 }));
  trim.rotation.x = -Math.PI / 2;
  trim.position.y = 0.001;
  disc.add(trim);
  // Groove glint: a thin additive sector that sweeps with the highs (a light, not a flash).
  const glintMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uAngle: { value: 0 }, uAmt: { value: 0 }, uCol: { value: new THREE.Color(1.0, 0.92, 0.75) } },
    vertexShader: 'varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: /* glsl */ `
      varying vec2 vP; uniform float uAngle; uniform float uAmt; uniform vec3 uCol;
      void main(){
        float r = length(vP); float a = atan(vP.y, vP.x);
        float d = abs(mod(a - uAngle + 3.14159, 6.28318) - 3.14159);
        float band = smoothstep(0.35, 0.0, d) * smoothstep(0.92, 1.0, r / 2.6 + 0.08) * smoothstep(0.95, 0.4, r / 2.6) ;
        float grooves = 0.6 + 0.4 * sin(r * 160.0);
        gl_FragColor = vec4(uCol * band * grooves * (0.08 + uAmt * 0.3), 1.0);
      }`,
  });
  const glint = new THREE.Mesh(new THREE.CircleGeometry(2.6, 96), glintMat);
  glint.rotation.x = -Math.PI / 2;
  glint.position.y = 0.002;
  deck.add(glint);

  // Label = the album art.
  let labelTex: THREE.Texture = labelPlaceholder();
  const labelMat = new THREE.MeshStandardMaterial({ map: labelTex, roughness: 0.6, metalness: 0.05 });
  const label = new THREE.Mesh(new THREE.CircleGeometry(0.9, 96), labelMat);
  label.rotation.x = -Math.PI / 2;
  label.position.y = 0.004;
  disc.add(label);
  const spindle = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.22, 24), new THREE.MeshStandardMaterial({ color: COLORS.goldLight, metalness: 1, roughness: 0.2 }));
  spindle.position.y = 0.09;
  deck.add(spindle);

  // Tonearm: pivot outside the platter; swings from the outer groove (0) to the inner (1) with progress.
  const armMat = new THREE.MeshStandardMaterial({ color: COLORS.goldLight, metalness: 0.95, roughness: 0.22 });
  const pivot = new THREE.Group();
  pivot.position.set(3.1, 0.25, -2.0);
  deck.add(pivot);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 0.5, 32), new THREE.MeshStandardMaterial({ color: 0x1a1450, metalness: 0.6, roughness: 0.3 }));
  base.position.y = -0.25;
  pivot.add(base);
  const armLen = 3.45;
  const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, armLen, 16), armMat);
  arm.rotation.z = Math.PI / 2;
  arm.position.x = -armLen / 2;
  const armGroup = new THREE.Group();
  armGroup.add(arm);
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.07, 0.16), armMat);
  head.position.set(-armLen, -0.04, 0);
  armGroup.add(head);
  pivot.add(armGroup);
  // One-branch tonearm geometry (see tonearm.ts; unit-tested).
  const angleFor = (radius: number) => tonearmAngle(pivot.position.x, pivot.position.z, armLen, radius);
  const aOuter = angleFor(2.45), aInner = angleFor(1.05), aRest = angleFor(3.4);

  // Orbiting stars in three rings, stepping on onsets.
  const ringCount = tier === 'low' ? 60 : 140;
  const orbit = new THREE.Group();
  scene.add(orbit);
  const orbits = [3.4, 3.9, 4.5].map((rad, i) => {
    const r = seeded(70 + i);
    const pos = new Float32Array(ringCount * 3);
    for (let k = 0; k < ringCount; k++) {
      const a = (k / ringCount) * Math.PI * 2 + r() * 0.05;
      pos.set([Math.cos(a) * rad, (r() - 0.5) * 0.12 + i * 0.05, Math.sin(a) * rad], k * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const p = new THREE.Points(g, new THREE.PointsMaterial({ color: i === 1 ? COLORS.crystal : COLORS.goldLight, size: 0.035, sizeAttenuation: true, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending }));
    orbit.add(p);
    return { p, target: 0, angle: 0, dir: i % 2 ? -1 : 1 };
  });

  const cam = idleOrbitCamera(camera, canvas, new THREE.Vector3(0, -0.2, 0), 8.4, 0.5, 4.8);
  const C = (h: number) => new THREE.Color().setHex(h, THREE.SRGBColorSpace);
  const spell = C(COLORS.spell), goldL = C(COLORS.goldLight), goldC = C(COLORS.gold), crystalC = C(COLORS.crystal), discGold = C(0xc8952f), lacquer = C(0x0a0826);
  const chrome = C(0x16161f), paper = C(0xf4f1e8), white = new THREE.Color(1, 1, 1);
  const starBase = new THREE.Color(0.85, 0.88, 1.0), gridBase = new THREE.Color(0.51, 0.42, 0.72), moteBase = new THREE.Color(1.0, 0.82, 0.45), glintBase = new THREE.Color(1.0, 0.92, 0.75);
  let spin = 0; // rad/s
  let discAngle = 0;
  let accentGlow = 0;
  // The still frame (reduced motion) uses a camera time off the key light's mirror angle (t = 0 caught a glare on the gold).
  let camT = reducedMotion ? 9 : 0, wob = 0, skyStep = 0, skyAngle = 0;
  let coverKey: string | null = null;
  const loader = new THREE.TextureLoader();
  const pr = Math.min(devicePixelRatio, tier === 'high' ? 1.75 : tier === 'medium' ? 1.25 : 1);

  const setLabel = (coverId: string | null) => {
    coverKey = coverId;
    if (!coverId) {
      labelTex.dispose();
      labelMat.map = labelTex = labelPlaceholder();
      labelMat.needsUpdate = true;
      return;
    }
    void coverUrl(coverId).then((url) => {
      if (!url || coverKey !== coverId) return;
      loader.load(url, (tex) => {
        if (coverKey !== coverId) return tex.dispose();
        tex.colorSpace = THREE.SRGBColorSpace;
        // Square-crop to a circle label: the CircleGeometry UVs map the square texture; centre it.
        labelTex.dispose();
        labelMat.map = labelTex = tex;
        labelMat.needsUpdate = true;
        invalidate?.();
      });
    });
  };

  return {
    scene,
    camera,
    update(t, dt, f) {
      const ps = playerStore.get();
      const cid = ps.track?.coverId ?? null;
      if (cid !== coverKey) setLabel(cid);
      // Spin up to 33 1/3 rpm while playing; spin down (~2 s) when paused.
      const targetSpin = ps.playing ? (RPM / 60) * Math.PI * 2 : 0;
      spin += (targetSpin - spin) * (1 - Math.exp(-dt / (ps.playing ? 0.6 : 0.9)));
      discAngle -= spin * dt;
      disc.rotation.y = discAngle;
      // Tonearm: rests outside when nothing is loaded; otherwise follows progress outer -> inner.
      const progress = ps.duration > 0 ? Math.min(1, ps.position / ps.duration) : 0;
      const armTarget = ps.track ? aOuter + (aInner - aOuter) * progress : aRest;
      armGroup.rotation.y += (armTarget - armGroup.rotation.y) * (reducedMotion ? 1 : 1 - Math.exp(-dt / 0.5)); // still frame: at once
      look.update(dt, f);
      smoke?.update(dt, f, look, canvas.height);
      const A = look.amount;
      const L = look.look;
      const d = f.drive;
      const R = look.react, rx = look.rx;
      // Glint sweeps opposite the spin; its strength follows the highs slowly (a light, never a beat flash).
      glintMat.uniforms.uAngle.value = t * 0.35;
      glintMat.uniforms.uAmt.value += ((R ? rx.activity : d.shimmer) - glintMat.uniforms.uAmt.value) * (1 - Math.exp(-dt / 0.8));
      mixInto(glintMat.uniforms.uCol.value, glintBase, look.accent, (L === 'vinyl' || L === 'eclipse' ? 0.6 : 0.2) * A);
      // Orbits: steady drift (faster with `spin`), plus a step on each onset (motion only); `swell` breathes them.
      const drift = (0.7 + look.energy * 0.6) * (1 + look.val(M.spin, f) * 1.2) * look.swellBoost;
      const swell = 1 + look.val(M.swell, f) * 0.3;
      orbits.forEach((o, i) => {
        if (R) o.target += rx.stepNow * (0.7 + 0.3 * i) * o.dir; // R3u2: the snare steps the stars
        else if (M.starStep && d.step) o.target += 0.08 * (i + 1) * o.dir * (0.6 + 0.6 * d.stepAmt);
        o.target += dt * 0.04 * o.dir * drift;
        const pm = o.p.material as THREE.PointsMaterial;
        if (L === 'drift') mixInto(pm.color, i === 1 ? crystalC : goldL, look.tones[i], A);
        else if (L === 'eclipse') mixInto(pm.color, i === 1 ? crystalC : goldL, i === 1 ? look.accent : paper, A);
        else mixInto(pm.color, i === 1 ? crystalC : goldL, i === 1 ? look.accent : look.accent2, 0.8 * A);
        o.angle += (o.target - o.angle) * (1 - Math.exp(-dt / 0.25));
        o.p.rotation.y = o.angle;
        pm.size = 0.035 * swell * (1 + look.val(M.sparkle, f) * 0.25);
      });
      orbit.scale.setScalar(L === 'drift' ? 1 + look.val(M.swell, f) * 0.04 : 1);
      // The record: gold (A, C, D), pressed in the cover's colour with gold trim (B), a dark mirror (E).
      if (L === 'vinyl') {
        discMat.color.copy(discGold).lerp(look.vinyl, A);
        discMat.metalness = 1 - 0.8 * A;
        discMat.roughness = 0.26 + 0.06 * A;
        platterMat.color.copy(lacquer).lerp(look.deep, 0.6 * A);
      } else if (L === 'eclipse') {
        discMat.color.copy(discGold).lerp(chrome, A);
        discMat.roughness = 0.26 - 0.1 * A;
        platterMat.color.copy(lacquer).lerp(chrome, 0.8 * A);
      }
      if (f.accent) accentGlow = 1;
      accentGlow *= Math.exp(-dt / 0.18);
      discMat.emissiveIntensity = 0.04 + accentGlow * 0.12;
      mixInto(discMat.emissive, goldC, look.accent, 0.5 * accentGlow * A); // accents flash in the cover's colour
      // Lights: never cyan on gold (lightAccent); steady per song (beats move things, never flash light).
      mixInto(rim.color, spell, L === 'drift' ? look.drift : look.lightAccent, (L === 'eclipse' ? 0.9 : 0.6) * A);
      rim.intensity = 1.6 + A * look.energy * 0.8 + (L === 'eclipse' ? 1.4 * A : 0);
      mixInto(hemi.color, spell, look.lightAccent2, 0.35 * A);
      hemi.intensity = 0.3 * (1 - (L === 'eclipse' ? 0.5 * A : 0));
      key.intensity = 22 * (1 - (L === 'eclipse' ? 0.35 * A : 0));
      (scene.fog as THREE.FogExp2).color.copy(look.sky.horizon);
      const gu = (grid.material as THREE.ShaderMaterial).uniforms;
      const gridTo = L === 'drift' ? look.drift : L === 'vinyl' ? look.accent : look.accent2;
      mixInto(gu.uTint.value, gridBase, gridTo, 0.8 * A);
      moveGrid(dt, f);
      look.applyTones(grid.material as THREE.ShaderMaterial, L === 'drift' ? A : 0);
      // The deck rocks with the `wobble` drive (a physical sway, never a flash).
      if (R) {
        // R3u2: each kick dips the deck toward you by react.tilt degrees; it settles in react.settle s.
        const tl = rx.kick * R.tilt * (Math.PI / 180);
        deck.rotation.x = tl;
        deck.rotation.z = -0.35 * tl;
        deck.position.y = Math.sin(t * 0.5) * 0.015;
      } else {
        wob += (look.val(M.wobble, f) - wob) * (1 - Math.exp(-dt / 0.1));
        deck.rotation.x = Math.sin(t * 2.1) * 0.035 * wob;
        deck.rotation.z = Math.cos(t * 1.7) * 0.035 * wob;
        deck.position.y = Math.sin(t * 0.5) * 0.015 * (1 + d.pulse) + (M.wobble ? wob * 0.04 : 0);
      }
      const sm = sky.material as THREE.ShaderMaterial;
      sm.uniforms.uTime.value = t;
      sm.uniforms.uHigh.value = look.val(M.sparkle, f);
      sm.uniforms.uPr.value = pr;
      mixInto(sm.uniforms.uTint.value, starBase, L === 'eclipse' ? white : look.accent, 0.35 * A);
      look.applyTones(sm, L === 'drift' ? 0.85 * A : 0);
      // The whole star sphere takes a small step on onsets (starStep variants).
      if (!R && M.starStep && d.step) skyStep += 0.006 * (0.5 + d.stepAmt);
      skyAngle += (skyStep - skyAngle) * (1 - Math.exp(-dt / 0.3));
      sky.rotation.y = skyAngle;
      const dm = dust.material as THREE.ShaderMaterial;
      dm.uniforms.uTime.value = t;
      rise(dm, dt * look.swellBoost, look.val(M.moteLift, f));
      dm.uniforms.uLift.value = R ? rx.kick * R.kickLift : 0;
      dm.uniforms.uGather.value = R ? rx.gather * R.gather : 0;
      field?.update(dt, f, look, reducedMotion, pr);
      dm.uniforms.uPr.value = pr;
      mixInto(dm.uniforms.uTint.value, moteBase, L === 'vinyl' ? look.accent2 : look.accent, 0.8 * A);
      look.applyTones(dm, L === 'drift' ? A : 0);
      camT += dt * (1 + look.val(M.camera, f) * 0.8);
      cam.update(camT, dt, R ? rx.kick * 0.5 : d.pulse);
    },
    dispose() {
      cam.dispose();
      look.dispose();
      coverKey = '__disposed__';
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat?.dispose();
      });
      labelTex.dispose();
      bump.dispose();
      shadowTex.dispose();
      env.dispose();
    },
  };
};
