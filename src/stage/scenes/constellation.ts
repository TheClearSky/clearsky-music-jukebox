import * as THREE from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { playerStore } from '@/player/player';
import type { SceneFactory } from '../engine';
import { COLORS, TONE_GLSL, counts, idleOrbitCamera, mixInto, moteRise, motes, seeded, smokeSphere, stageLook, starfield, toneUniforms } from './shared';
import { particleField } from './particles';

/**
 * C · Constellation weaver: each song gets its own seeded constellation (seed = the song's identity, so the same song
 * always draws the same figure). Stars light in order and a crystal line draws between them as the song plays; the
 * figure completes at the end of the song. A shooting star crosses now and then. Points + lines: the cheapest stage,
 * a good phone default. Music drives MOTION (star pulse, figure sway); only the rate-limited accent brightens.
 *
 * M3-R3t variants (variants.ts): A classic; B the figure pressed in the cover's colours under a twilight sky, swaying on
 * the kick, hopping toward you on drum hits; C the cover as a dim nebula sky; D stars in the cover's own tones, the
 * lines and nebula drifting through them; E black sky, paper-white figure, a horizon ring in the cover's colour.
 */
const N_MAX = 22;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A figure: a meandering walk with a minimum spacing and the odd branch, inside a 7 x 4 box. */
function figure(seed: number): THREE.Vector3[] {
  const r = seeded(seed);
  const n = 14 + Math.floor(r() * (N_MAX - 14));
  const pts: THREE.Vector3[] = [new THREE.Vector3((r() - 0.5) * 2, (r() - 0.5) * 1.2, 0)];
  let dir = r() * Math.PI * 2;
  while (pts.length < n) {
    const from = r() < 0.18 ? pts[Math.floor(r() * pts.length)] : pts[pts.length - 1];
    dir += (r() - 0.5) * 1.6;
    const step = 0.7 + r() * 0.8;
    const p = new THREE.Vector3(from.x + Math.cos(dir) * step, from.y + Math.sin(dir) * step * 0.7, (r() - 0.5) * 0.8);
    if (Math.abs(p.x) > 3.6 || Math.abs(p.y) > 2.1) {
      dir += Math.PI * 0.8;
      continue;
    }
    if (pts.some((q) => q.distanceTo(p) < 0.55)) {
      dir += 0.9;
      continue;
    }
    pts.push(p);
  }
  return pts;
}

export const createConstellation: SceneFactory = ({ tier, canvas, reducedMotion, variant, invalidate }) => {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(COLORS.night);
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 300);
  const look = stageLook(variant, reducedMotion, { accent: COLORS.crystal, accent2: COLORS.lilac, deep: COLORS.indigo }, { smoke: false, tier, mirror: false });
  const M = look.motion;
  scene.add(look.dome);
  look.onTexture(invalidate ?? null);
  const c = counts(tier);
  const sky = starfield(Math.round(c.stars * 1.4), 80, 23);
  scene.add(sky);
  const dust = motes(Math.round(c.motes * 0.5), 16, 29);
  dust.position.set(0, -4, 0);
  // R3u: a particle field follows the layer hits (kick / snare / hats); it replaces the drifting motes.
  const field = look.profile.particles ? particleField(look.profile.particles, c.field, { inner: 2.2, outer: 9, height: 2.5, upright: true }, 17) : null;
  if (field) {
    field.points.position.set(0, 0, -4);
    scene.add(field.points);
    dust.visible = false;
  }
  scene.add(dust);
  const rise = moteRise();

  // Nebula: a big plane behind the figure with soft noise clouds in indigo/violet and a faint gold rim.
  const nebula = new THREE.Mesh(
    new THREE.PlaneGeometry(60, 34),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uTime: { value: 0 }, uBright: { value: 0 }, uAlpha: { value: 1 }, uOctaves: { value: tier === 'low' ? 3 : 5 }, uViolet: { value: new THREE.Color(0.42, 0.31, 0.82) }, uGold: { value: new THREE.Color(0.85, 0.66, 0.24) } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: /* glsl */ `
        varying vec2 vUv; uniform float uTime; uniform float uBright; uniform float uAlpha; uniform int uOctaves; uniform vec3 uViolet; uniform vec3 uGold;
        float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
        float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
          return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
        float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 6; i++){ if (i >= uOctaves) break; s += a * n(p); p *= 2.03; a *= 0.5; } return s; }
        void main(){
          vec2 p = vUv * vec2(3.2, 1.8);
          float q = fbm(p + vec2(uTime * 0.008, -uTime * 0.005));
          float m = fbm(p * 1.7 + q * 1.4 - vec2(uTime * 0.004, 0.0));
          vec3 indigo = vec3(0.10, 0.08, 0.31), violet = uViolet, gold = uGold;
          vec3 col = mix(indigo, violet, smoothstep(0.45, 0.85, m));
          col += gold * smoothstep(0.78, 0.95, m) * (0.25 + 0.2 * uBright);
          float edge = smoothstep(0.0, 0.25, vUv.x) * smoothstep(1.0, 0.75, vUv.x) * smoothstep(0.0, 0.3, vUv.y) * smoothstep(1.0, 0.7, vUv.y);
          // Kept faint: ClearSky grounds are black or night, never "big glowing violet boards".
          gl_FragColor = vec4(col * 0.8, smoothstep(0.5, 0.95, m) * 0.22 * edge * uAlpha);
        }`,
    }),
  );
  nebula.position.z = -14;
  scene.add(nebula);
  // R3u2: the same smoke on a full sphere (look.profile.smokeSphere) replaces the plane.
  const smoke = look.profile.smokeSphere ? smokeSphere(tier) : null;
  if (smoke) {
    scene.add(smoke.mesh);
    nebula.visible = false;
  }

  // Figure stars: lit state per star (0 dim violet -> 1 gold), pulse on the bands.
  const starGeo = new THREE.BufferGeometry();
  const starPos = new Float32Array(N_MAX * 3);
  const starLit = new Float32Array(N_MAX);
  const starSize = new Float32Array(N_MAX);
  const starTone = Float32Array.from({ length: N_MAX }, (_, i) => (i * 3) % 4); // Swatch Drift: each star its own tone
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  starGeo.setAttribute('aTone', new THREE.BufferAttribute(starTone, 1));
  starGeo.setAttribute('aLit', new THREE.BufferAttribute(starLit, 1));
  starGeo.setAttribute('aSize', new THREE.BufferAttribute(starSize, 1));
  const starMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uPulse: { value: 0 }, uPr: { value: 1 }, uAccent: { value: 0 }, uDim: { value: new THREE.Color(0.51, 0.42, 0.72) }, uLit: { value: new THREE.Color(1.0, 0.86, 0.55) }, ...toneUniforms() },
    vertexShader: /* glsl */ `
      attribute float aLit; attribute float aSize; attribute float aTone; uniform float uPulse; uniform float uPr; varying float vLit; varying vec3 vTone;
      ${TONE_GLSL}
      void main(){ vLit = aLit; vTone = toneOf(aTone); vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = max(4.0, (aSize * (0.9 + 0.6 * aLit) * (1.0 + uPulse * 0.25)) * uPr * (14.0 / -mv.z));
        gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `
      varying float vLit; varying vec3 vTone; uniform float uAccent; uniform vec3 uDim; uniform vec3 uLit; uniform float uToneAmt;
      void main(){ float d = length(gl_PointCoord - 0.5);
        float core = smoothstep(0.24, 0.02, d), halo = smoothstep(0.5, 0.0, d) * (0.3 + 0.35 * vLit);
        vec3 dim = mix(uDim, vTone * 0.7, uToneAmt), lit = mix(uLit, vTone, uToneAmt);
        vec3 col = mix(dim, lit, vLit) * (core + halo) * (1.0 + uAccent * 0.35 * vLit);
        gl_FragColor = vec4(col, (core + halo) * (0.6 + 0.4 * vLit)); }`,
  });
  const stars = new THREE.Points(starGeo, starMat);
  stars.frustumCulled = false;

  const lineMat = new LineMaterial({ color: COLORS.crystal, linewidth: 2.2, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending });
  const lineGeo = new LineSegmentsGeometry();
  const lines = new LineSegments2(lineGeo, lineMat);
  lines.frustumCulled = false;
  // The whole figure as faint DOTTED starlight from the first second (the ClearSky line language: a line starts
  // dotted, then goes solid); the song lights it into solid crystal as it plays.
  const ghostMat = new LineMaterial({ color: COLORS.lilac, linewidth: 1.4, transparent: true, opacity: 0.4, dashed: true, dashSize: 0.06, gapSize: 0.09, depthWrite: false });
  const ghostGeo = new LineSegmentsGeometry();
  const ghost = new LineSegments2(ghostGeo, ghostMat);
  ghost.frustumCulled = false;
  const figureGroup = new THREE.Group();
  figureGroup.add(ghost, lines, stars);
  scene.add(figureGroup);

  // Shooting star: a short streak crossing the sky every 18-32 s (seeded), motion only.
  const streak = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 0.025), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
  streak.position.z = -6;
  scene.add(streak);
  let nextStreak = 8, streakT = -1;
  // The playing cover: lines in its accent, the dotted ghost and dim stars in its second hue, the nebula's light parts
  // and lit stars warm toward it, the sky dome takes the variant's wash. Dark ground kept.
  const C = (h: number) => new THREE.Color().setHex(h, THREE.SRGBColorSpace);
  const crystalC = C(COLORS.crystal), lilacC = C(COLORS.lilac), paper = C(0xf4f1e8), white = new THREE.Color(1, 1, 1);
  const dimBase = new THREE.Color(0.51, 0.42, 0.72), litBase = new THREE.Color(1.0, 0.86, 0.55), violetBase = new THREE.Color(0.42, 0.31, 0.82), goldBase = new THREE.Color(0.85, 0.66, 0.24);
  const starBase = new THREE.Color(0.85, 0.88, 1.0), moteBase = new THREE.Color(1.0, 0.82, 0.45);
  const sr = seeded(99);

  let key = '';
  let pts: THREE.Vector3[] = [];
  let edges: [number, number][] = [];
  let formT = 0; // 0..1 fade-in of a new figure
  const build = (trackKey: string) => {
    key = trackKey;
    pts = figure(hash(trackKey || 'silence'));
    // Edges: each star joins its nearest earlier star (a tree), so the figure reads as one constellation.
    edges = pts.slice(1).map((p, i) => {
      let best = 0, bd = Infinity;
      for (let j = 0; j <= i; j++) {
        const d = p.distanceTo(pts[j]);
        if (d < bd) (bd = d), (best = j);
      }
      return [best, i + 1] as [number, number];
    });
    starPos.fill(0);
    starLit.fill(0);
    pts.forEach((p, i) => {
      starPos.set([p.x, p.y, p.z], i * 3);
      starSize[i] = 6 + (hash(`${trackKey}${i}`) % 100) / 22;
    });
    starGeo.setDrawRange(0, pts.length);
    starGeo.attributes.position.needsUpdate = true;
    starGeo.attributes.aSize.needsUpdate = true;
    ghostGeo.setPositions(edges.flatMap(([a, b]) => [pts[a].x, pts[a].y, pts[a].z, pts[b].x, pts[b].y, pts[b].z]));
    ghost.computeLineDistances();
    formT = 0;
  };
  build('');

  const cam = idleOrbitCamera(camera, canvas, new THREE.Vector3(0, 0, 0), 9.5, 0.08, 4.4);
  const pr = Math.min(devicePixelRatio, tier === 'high' ? 1.75 : tier === 'medium' ? 1.25 : 1);
  let accentGlow = 0;
  let nebT = 0, camT = 0, wob = 0, yawTarget = 0, yaw = 0, hop = 0;
  const segPos: number[] = [];

  return {
    scene,
    camera,
    resize(w, h) {
      lineMat.resolution.set(w, h);
      ghostMat.resolution.set(w, h);
    },
    update(t, dt, f) {
      const ps = playerStore.get();
      const k = ps.track?.trackKey ?? '';
      if (k !== key) build(k);
      formT = reducedMotion ? 1 : Math.min(1, formT + dt / 1.2); // reduced motion: dt is 0, show the figure at once
      const progress = ps.duration > 0 ? Math.min(1, ps.position / ps.duration) : 0.35;

      // Stars light in order with progress; the next star "breathes" in.
      const litCount = progress * pts.length;
      for (let i = 0; i < pts.length; i++) starLit[i] = Math.max(0, Math.min(1, litCount - i + 0.5)) * formT;
      starGeo.attributes.aLit.needsUpdate = true;

      // Lines draw along the edges with progress (the last one partially).
      const drawn = progress * edges.length;
      segPos.length = 0;
      edges.forEach(([a, b], i) => {
        const frac = Math.max(0, Math.min(1, drawn - i));
        if (frac <= 0) return;
        const pa = pts[a], pb = pts[b];
        segPos.push(pa.x, pa.y, pa.z, pa.x + (pb.x - pa.x) * frac, pa.y + (pb.y - pa.y) * frac, pa.z + (pb.z - pa.z) * frac);
      });
      if (segPos.length) lineGeo.setPositions(segPos);
      lines.visible = segPos.length > 0;
      look.update(dt, f);
      const A = look.amount;
      const L = look.look;
      const d = f.drive;
      // Line opacity follows the slow pace (seconds), never a beat.
      lineMat.opacity = (0.55 + d.pace * 0.25) * formT;
      ghostMat.opacity = 0.4 * formT;

      // Colours per look.
      const lineTo = L === 'drift' ? look.drift : L === 'eclipse' ? paper : look.accent;
      mixInto(lineMat.color, crystalC, lineTo, A);
      mixInto(ghostMat.color, lilacC, L === 'drift' ? look.tones[1] : look.accent2, A);
      const su = starMat.uniforms;
      if (L === 'vinyl') {
        mixInto(su.uDim.value, dimBase, look.vinyl, A);
        mixInto(su.uLit.value, litBase, look.accent, 0.8 * A);
      } else if (L === 'eclipse') {
        mixInto(su.uDim.value, dimBase, look.accent2, 0.6 * A);
        mixInto(su.uLit.value, litBase, paper, A);
      } else if (L === 'drift') {
        mixInto(su.uDim.value, dimBase, look.tones[2], 0.6 * A);
        mixInto(su.uLit.value, litBase, look.drift, 0.6 * A);
      } else {
        mixInto(su.uDim.value, dimBase, look.accent2, 0.6 * A);
        mixInto(su.uLit.value, litBase, look.accent, 0.45 * A);
      }
      look.applyTones(starMat, L === 'drift' ? A : 0);
      const nm = nebula.material as THREE.ShaderMaterial;
      mixInto(nm.uniforms.uViolet.value, violetBase, L === 'drift' ? look.drift : L === 'vinyl' ? look.enamel : look.accent2, 0.6 * A);
      mixInto(nm.uniforms.uGold.value, goldBase, look.accent, 0.5 * A);
      // The cover nebula (C) and the eclipse sky (E) replace most of the procedural nebula.
      nm.uniforms.uAlpha.value = 1 - (L === 'nebula' ? 0.6 : L === 'eclipse' ? 0.75 : 0) * A;
      const sm = sky.material as THREE.ShaderMaterial;
      mixInto(sm.uniforms.uTint.value, starBase, L === 'eclipse' ? white : look.accent, 0.35 * A);
      look.applyTones(sm, L === 'drift' ? 0.85 * A : 0);
      const dm = dust.material as THREE.ShaderMaterial;
      mixInto(dm.uniforms.uTint.value, moteBase, L === 'vinyl' ? look.accent2 : look.accent, 0.8 * A);
      look.applyTones(dm, L === 'drift' ? A : 0);
      if (f.accent) accentGlow = 1;
      accentGlow *= Math.exp(-dt / 0.18);
      starMat.uniforms.uPulse.value = look.val(M.swell, f) + look.val(M.sparkle, f) * 0.4;
      starMat.uniforms.uPr.value = pr;
      starMat.uniforms.uAccent.value = accentGlow;
      // Motion: the figure sways (wobble), steps round on onsets (starStep), hops toward you on drum hits (ring).
      // R3u2 (look.react): the snare turns the figure a step, kicks and snares bring it toward you, the kick tips it.
      const R = look.react, rx = look.rx;
      if (!R) wob += (look.val(M.wobble, f) - wob) * (1 - Math.exp(-dt / 0.1));
      if (R) yawTarget += rx.stepNow * 0.5 * (Math.floor(t / 8) % 2 ? -1 : 1);
      else if (M.starStep && d.step) yawTarget += 0.025 * (0.5 + d.stepAmt) * (Math.floor(t / 8) % 2 ? -1 : 1);
      yaw += (yawTarget - yaw) * (1 - Math.exp(-dt / 0.3));
      if (R) {
        if (rx.ringNow > 0) hop = Math.max(hop, R.ring * (0.5 + 0.5 * rx.ringNow));
      } else if (M.rippleOnStep && d.step) hop = Math.max(hop, 0.5 + 0.5 * d.stepAmt);
      hop *= Math.exp(-dt / (R ? R.settle / 3 : 0.35));
      figureGroup.rotation.y = Math.sin(t * 0.05) * 0.18 + yaw;
      if (R) {
        const tl = rx.kick * R.tilt * (Math.PI / 180);
        figureGroup.rotation.z = -0.4 * tl;
        figureGroup.rotation.x = tl;
      } else {
        figureGroup.rotation.z = Math.sin(t * 2.2) * 0.03 * wob;
        figureGroup.rotation.x = Math.cos(t * 1.8) * 0.025 * wob;
      }
      figureGroup.position.y = Math.sin(t * 0.08) * 0.08;
      figureGroup.position.z = hop * 0.35;
      // The nebula drifts faster with the `ripple` drive (constellation has no grid).
      nebT += dt * (1 + look.val(M.ripple, f) * 3);
      nm.uniforms.uTime.value = nebT;
      smoke?.update(dt, f, look, canvas.height);
      nm.uniforms.uBright.value += (f.bright - nm.uniforms.uBright.value) * (1 - Math.exp(-dt / 1.0));
      sm.uniforms.uTime.value = t;
      sm.uniforms.uHigh.value = look.val(M.sparkle, f);
      sm.uniforms.uPr.value = pr;
      dm.uniforms.uTime.value = t;
      rise(dm, dt * look.swellBoost, look.val(M.moteLift, f));
      dm.uniforms.uLift.value = R ? rx.kick * R.kickLift : 0;
      dm.uniforms.uGather.value = R ? rx.gather * R.gather : 0;
      field?.update(dt, f, look, reducedMotion, pr);
      dm.uniforms.uPr.value = pr;

      // Shooting star.
      if (streakT < 0 && t > nextStreak) {
        streakT = 0;
        streak.position.set(-9 + sr() * 4, 2 + sr() * 3, -6);
        streak.rotation.z = -0.35 - sr() * 0.2;
      }
      if (streakT >= 0) {
        streakT += dt / 1.1;
        streak.position.x += dt * 14;
        streak.position.y -= dt * 5;
        (streak.material as THREE.MeshBasicMaterial).opacity = Math.sin(Math.min(1, streakT) * Math.PI) * 0.8;
        if (streakT >= 1) {
          streakT = -1;
          nextStreak = t + 18 + sr() * 14;
        }
      }
      camT += dt * (1 + look.val(M.camera, f) * 0.8);
      cam.update(camT, dt, R ? rx.kick * 0.5 : d.pulse);
    },
    dispose() {
      cam.dispose();
      look.dispose();
      lineGeo.dispose();
      lineMat.dispose();
      ghostGeo.dispose();
      ghostMat.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat?.dispose();
      });
    },
  };
};
