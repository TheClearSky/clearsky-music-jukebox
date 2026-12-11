import * as THREE from 'three';
import type { Features } from '../audioBands';
import type { ParticleMode } from '../variants';
import { seeded, type StageLook } from './shared';

/**
 * R3u particle fields (Deepak 2026-12-12: "particles are still not vibing correctly ... see where loudness changes
 * sharply and it should also depend on apparent loudness, layers etc"). Driven by the layer hits of audioBands.ts:
 * every kick / snare / hat onset is an IMPULSE (its strength = how sharply that layer's loudness rose x how loud it
 * sounds), sustained instruments set a slow flow, the beat tracker lets the heavy motes gather just before a beat.
 *
 *  swarm  - three groups, one per layer: heavy motes low (kick: a damped jump), a middle ring (snare: bursts outward),
 *           fine dust high (hats: a shiver). Each group answers only its own layer.
 *  shock  - a flat disc of dust in rings round the hero; each kick / snare sends a ring wave out through it (lift + push),
 *           its height the hit's strength. The disc turns with the sustained instruments (inner rings faster).
 *  stream - dust streaming round the hero along wavy lanes, drawn as trails (8 dots each): the sustained instruments set
 *           the speed (and so the trail length), hits surge it, the snare swells the waves, the beat sways the lanes.
 *
 * Stage rules: hits MOVE particles, never brighten them (alpha is fixed per particle; only the hat layer's size
 * shivers, as the starfield's sparkle does); colours ease with the look (>= 1 s); nothing under the Now Playing text
 * (alpha fades out in the lower fifth of the frame and near the camera). All motion is computed in the vertex shader
 * from a few uniforms: no per-frame allocation, no per-particle CPU work.
 */
export type FieldFrame = {
  /** Radii (local units) of the free ring round the hero, and the field's height. */
  inner: number;
  outer: number;
  height: number;
  /** Face the camera (Constellation: the field stands up behind the figure) instead of lying on the floor. */
  upright?: boolean;
};

const TRAIL = 8;
const WAVES = 6;

/** A damped spring per layer: an onset kicks its velocity, it rings out (ω, ζ per layer). */
type Spring = { x: number; v: number; w: number; z: number };
const spring = (hz: number, z: number): Spring => ({ x: 0, v: 0, w: 2 * Math.PI * hz, z });
function stepSpring(s: Spring, dt: number) {
  const n = Math.max(1, Math.ceil(dt / (1 / 240)));
  const h = dt / n;
  for (let i = 0; i < n; i++) {
    s.v += (-s.w * s.w * s.x - 2 * s.z * s.w * s.v) * h;
    s.x += s.v * h;
  }
}

export function particleField(mode: ParticleMode, count: number, frame: FieldFrame, seed = 5) {
  const r = seeded(seed);
  const pts = mode === 'stream' ? Math.round(count * 0.45) : count;
  const per = mode === 'stream' ? TRAIL : 1;
  const n = pts * per;
  const aSeed = new Float32Array(n * 4);
  const aLayer = new Float32Array(n);
  const aTrail = new Float32Array(n);
  const pos = new Float32Array(n * 3); // unused by the shader (positions come from aSeed): bounds only
  for (let p = 0; p < pts; p++) {
    const s0 = r(), s1 = r(), s2 = r(), s3 = r();
    const u = r();
    const layer = mode === 'swarm' ? (u < 0.05 ? 0 : u < 0.4 ? 1 : 2) : mode === 'shock' ? (u < 0.5 ? 0 : u < 0.8 ? 1 : 2) : u < 0.3 ? 0 : u < 0.65 ? 1 : 2;
    for (let k = 0; k < per; k++) {
      const i = p * per + k;
      aSeed.set([s0, s1, s2, s3], i * 4);
      aLayer[i] = layer;
      aTrail[i] = k / TRAIL;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new THREE.BufferAttribute(aSeed, 4));
  g.setAttribute('aLayer', new THREE.BufferAttribute(aLayer, 1));
  g.setAttribute('aTrail', new THREE.BufferAttribute(aTrail, 1));
  const waves = Array.from({ length: WAVES }, () => new THREE.Vector2(99, 0));
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    defines: { MODE: mode === 'swarm' ? 0 : mode === 'shock' ? 1 : 2, WAVES },
    uniforms: {
      uPr: { value: 1 },
      uInner: { value: frame.inner },
      uOuter: { value: frame.outer },
      uHeight: { value: frame.height },
      uSpin: { value: 0 },
      uFlow: { value: 0 },
      uTrailLen: { value: 0.25 },
      uSway: { value: 0 },
      uLow: { value: 0 },
      uMid: { value: 0 },
      uHigh: { value: 0 },
      uPre: { value: 0 },
      uWaves: { value: waves },
      uCol: { value: [new THREE.Color(1, 0.8, 0.5), new THREE.Color(0.7, 0.6, 1), new THREE.Color(1, 0.9, 0.7)] },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aSeed; attribute float aLayer; attribute float aTrail;
      uniform float uPr; uniform float uInner; uniform float uOuter; uniform float uHeight;
      uniform float uSpin; uniform float uFlow; uniform float uTrailLen; uniform float uSway;
      uniform float uLow; uniform float uMid; uniform float uHigh; uniform float uPre;
      uniform vec2 uWaves[WAVES];
      uniform vec3 uCol[3];
      varying vec3 vCol; varying float vA;
      void main(){
        float L = aLayer;
        vec3 p = vec3(0.0); float size = 1.0; float alpha = 0.55;
        float span = uOuter - uInner;
      #if MODE == 0
        // Swarm: three groups with three shapes, each answering its own layer's spring. Kick: a few big orbs on a low
        // ring (they jump). Snare: a tight halo, tilted, at mid height (it bursts outward). Hats: a fine dust dome
        // above (it shivers).
        float ang = aSeed.x * 6.28318 + uSpin * (L == 1.0 ? -0.5 : 0.35 + 0.3 * aSeed.w);
        if (L == 0.0) {
          float rad = uInner + span * (0.18 + 0.04 * (aSeed.y - 0.5));
          float y = uHeight * 0.12 + uLow * uHeight * (0.45 + 0.4 * aSeed.w) - uPre * uHeight * 0.05;
          rad *= 1.0 + 0.05 * uLow;
          p = vec3(cos(ang) * rad, y, sin(ang) * rad);
          size = 3.4;
          alpha = 0.75;
        } else if (L == 1.0) {
          float rad = (uInner + span * (0.42 + 0.03 * (aSeed.y - 0.5))) * (1.0 + uMid * (0.2 + 0.15 * aSeed.w));
          vec3 q = vec3(cos(ang) * rad, uHeight * 0.03 * (aSeed.z - 0.5), sin(ang) * rad);
          // Tilted ~18 deg about x, lifted to mid height.
          p = vec3(q.x, q.y * 0.95 - q.z * 0.31, q.y * 0.31 + q.z * 0.95) + vec3(0.0, uHeight * 0.5, 0.0);
          p.y += uMid * uHeight * 0.1 * (aSeed.z - 0.5);
          size = 1.25;
          alpha = 0.6;
        } else {
          float th = aSeed.y * 1.2;
          float rad = (uOuter * 0.95) * sin(0.25 + th);
          float y = uHeight * (0.35 + 0.75 * cos(0.25 + th));
          vec3 j = vec3(aSeed.z - 0.5, aSeed.w - 0.5, fract(aSeed.x * 7.3) - 0.5);
          p = vec3(cos(ang) * rad, y, sin(ang) * rad) + j * uHigh * 0.5;
          size = 0.75 * (1.0 + 0.3 * uHigh * aSeed.w);
          alpha = 0.4;
        }
      #elif MODE == 1
        // Shock disc: dust in nine rings (plus a loose scatter), Keplerian turning, ring waves from the hits.
        float ringI = floor(aSeed.y * 7.0);
        float t = aSeed.z < 0.92 ? (ringI + 0.5 + 0.07 * (aSeed.w - 0.5)) / 7.0 : aSeed.y;
        float rad = uInner + span * t;
        float ang = aSeed.x * 6.28318 + uSpin * 1.6 * pow(uInner / rad, 1.5);
        float lift = 0.0, push = 0.0;
        for (int i = 0; i < WAVES; i++) {
          vec2 wv = uWaves[i];
          float front = uInner + wv.x * span * 0.55;
          float d = (rad - front) / (0.12 * span);
          float e = wv.y * exp(-d * d) * exp(-wv.x / 1.6);
          lift += e;
          push += e * sign(rad - front);
        }
        rad += push * 0.06 * span;
        float y = 0.02 + 0.03 * (aSeed.w - 0.5) + lift * uHeight * 0.22;
        p = vec3(cos(ang) * rad, y, sin(ang) * rad);
        size = 1.5;
        alpha = 0.6;
        L = mod(ringI, 2.0); // rings alternate the cover's two light colours
      #else
        // Streams: lanes circling the hero, each particle a trail of 8 dots behind its head.
        float rad0 = uInner * 0.95 + span * aSeed.y;
        float speed = 0.55 + 0.45 * aSeed.w;
        float ang = aSeed.x * 6.28318 + uFlow * speed * pow(uInner / rad0, 0.5) - aTrail * uTrailLen * speed;
        float lane = aSeed.z;
        float amp = uHeight * (0.08 + 0.1 * uMid);
        float y = uHeight * (0.12 + 0.8 * lane) + amp * sin(3.0 * ang + lane * 17.0 + uSway);
        float rad = rad0 + 0.06 * span * sin(2.0 * ang + aSeed.x * 11.0) + uLow * 0.08 * span * (1.0 - aTrail);
        p = vec3(cos(ang) * rad, y, sin(ang) * rad);
        size = (1.6 - aTrail * 1.1) * (L == 2.0 ? 0.8 : 1.0);
        alpha = 0.6 * (1.0 - aTrail * 0.85);
      #endif
        vCol = uCol[int(L)];
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vec4 cp = projectionMatrix * mv;
        // Keep clear of the Now Playing text (the lower fifth of the frame) and of the camera.
        float ndcY = cp.y / cp.w;
        vA = min(1.0, alpha * 1.35) * smoothstep(-0.78, -0.4, ndcY) * smoothstep(1.5, 4.5, -mv.z);
        gl_PointSize = clamp(size * 5.0 * uPr * (7.0 / -mv.z), 2.0 * uPr, 12.0 * uPr);
        gl_Position = cp;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vCol; varying float vA;
      void main(){ float d = length(gl_PointCoord - 0.5); float c = smoothstep(0.5, 0.08, d);
        gl_FragColor = vec4(vCol * c, c * vA); }`,
  });
  const points = new THREE.Points(g, mat);
  points.frustumCulled = false;
  if (frame.upright) points.rotation.x = Math.PI / 2;

  const sLow = spring(2.2, 0.42), sMid = spring(3, 0.4), sHigh = spring(6, 0.5);
  let spin = 1.3, flow = 1.3, sway = 0, nextWave = 0;
  const u = mat.uniforms;
  const col = u.uCol.value as THREE.Color[];
  const goldL = new THREE.Color().setHex(0xf4e2a6, THREE.SRGBColorSpace);

  return {
    points,
    update(dt: number, f: Features, look: StageLook, reduced: boolean, pr: number) {
      u.uPr.value = pr;
      // Colours: the kick group in the cover's light accent, the snare group in its second hue, the hats gold-light.
      col[0].copy(look.lightAccent);
      col[1].copy(look.lightAccent2);
      col[2].copy(goldL);
      if (reduced) {
        // A still frame: the field at rest, trails at their resting length.
        u.uSpin.value = spin;
        u.uFlow.value = flow;
        return;
      }
      const d = f.drive;
      if (d.hit.low > 0) sLow.v += d.hit.low * sLow.w * 0.9;
      if (d.hit.mid > 0) sMid.v += d.hit.mid * sMid.w * 0.9;
      if (d.hit.high > 0) sHigh.v += d.hit.high * sHigh.w * 0.7;
      stepSpring(sLow, dt);
      stepSpring(sMid, dt);
      stepSpring(sHigh, dt);
      u.uLow.value = sLow.x;
      u.uMid.value = sMid.x;
      u.uHigh.value = sHigh.x;
      // The heavy motes gather a little just before a predicted beat (only with a confident tempo).
      const ph = d.beat.phase;
      u.uPre.value = d.beat.conf * Math.max(0, (ph - 0.8) / 0.2) ** 2;
      // Sustained instruments set the flow; a surge (a sharp loudness rise) speeds it for a moment.
      const speed = 0.06 + 0.3 * d.flow + 0.5 * d.surge + 0.25 * (d.low + d.mid);
      spin += dt * speed;
      flow += dt * (0.12 + 0.6 * d.flow + 1.1 * d.surge + 0.6 * d.low + 0.3 * d.mid);
      u.uSpin.value = spin % 10000;
      u.uFlow.value = flow % 10000;
      u.uTrailLen.value = 0.12 + 0.55 * Math.min(1, d.flow + 0.8 * d.surge + 0.5 * d.low);
      sway += dt * (0.4 + 0.8 * d.pace);
      u.uSway.value = sway % 10000;
      // Ring waves: a kick or a snare starts one (age 0, height = the hit's strength); the rest age out.
      const amp = Math.max(d.hit.low, d.hit.mid * 0.75);
      if (amp > 0) {
        waves[nextWave].set(0, amp);
        nextWave = (nextWave + 1) % WAVES;
      }
      for (const w of waves) w.x = Math.min(99, w.x + dt);
    },
    dispose() {
      g.dispose();
      mat.dispose();
    },
  };
}
export type ParticleField = ReturnType<typeof particleField>;
