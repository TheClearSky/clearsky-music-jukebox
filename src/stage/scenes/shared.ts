import * as THREE from 'three';
import { coverUrl } from '@/library/store';
import { playerStore } from '@/player/player';
import { nowPalette } from '@/theme/nowPalette';
import { DEFAULT_PALETTE, type Palette, type RGB } from '@/theme/palette';
import type { Features } from '../audioBands';
import type { Tier } from '../engine';
import { QUIET_STAGE } from '../songLevel';
import { driftPeriod, nebulaPixel, profileOf, skyFor, stagePalette, type DriveKey, type ReactKey, type Sky, type StageVariant } from '../variants';

/** Seeded PRNG (mulberry32), so every build of a scene looks the same. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const COLORS = { night: 0x00001c, indigo: 0x1a1450, violet: 0x6a4fd0, lilac: 0x826ab7, gold: 0xd9a93c, goldLight: 0xf4e2a6, crystal: 0x6fe3ff, spell: 0xbec4f9 };

/**
 * Per-particle colours from the cover's four tones (Swatch Drift): each particle has a tone index; `uToneShift` slides
 * every particle to the next tone with a smoothstep (a slow drift, never a jump); `uToneAmt` 0 = the plain `uTint`.
 */
export const TONE_GLSL = /* glsl */ `
  uniform vec3 uTones[4]; uniform float uToneShift; uniform float uToneAmt;
  vec3 toneOf(float idx){
    float x = idx + uToneShift; float k = floor(x); float f = smoothstep(0.4, 1.0, fract(x));
    int a = int(mod(k, 4.0)); int b = int(mod(k + 1.0, 4.0));
    return mix(uTones[a], uTones[b], f);
  }`;
export const toneUniforms = () => ({ uTones: { value: [0, 1, 2, 3].map(() => new THREE.Color(1, 1, 1)) }, uToneShift: { value: 0 }, uToneAmt: { value: 0 } });

/**
 * Round stars that breathe slowly (0.05-0.2 Hz, never a twinkle strobe), never smaller than ~2 px
 * ("change the square particles to circles"; "particles sharp ... never sub-pixel"). The highs make them a little
 * BIGGER (motion), never brighter.
 */
export function starfield(count: number, radius: number, seed = 7): THREE.Points {
  const r = seeded(seed);
  const pos = new Float32Array(count * 3);
  const phase = new Float32Array(count);
  const size = new Float32Array(count);
  const tone = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const u = r() * 2 - 1, th = r() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    const rr = radius * (0.85 + r() * 0.15);
    pos.set([Math.cos(th) * s * rr, Math.abs(u) * rr * 0.9 + 1, Math.sin(th) * s * rr], i * 3);
    phase[i] = r() * 100;
    size[i] = 2 + r() * r() * 3.5;
    tone[i] = Math.floor(r() * 4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
  g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  g.setAttribute('aTone', new THREE.BufferAttribute(tone, 1));
  const m = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uHigh: { value: 0 }, uPr: { value: 1 }, uTint: { value: new THREE.Color(0.85, 0.88, 1.0) }, ...toneUniforms() },
    vertexShader: /* glsl */ `
      attribute float aPhase; attribute float aSize; attribute float aTone; uniform float uTime; uniform float uHigh; uniform float uPr; uniform vec3 uTint;
      varying float vA; varying vec3 vCol;
      ${TONE_GLSL}
      void main(){
        float breathe = 0.55 + 0.45 * sin(uTime * (0.3 + fract(aPhase) * 0.9) + aPhase);
        vA = (0.35 + 0.65 * breathe) * 0.8;
        vCol = mix(uTint, toneOf(aTone), uToneAmt);
        gl_PointSize = max(2.0, aSize * uPr * (1.0 + 0.35 * uHigh));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying float vA; varying vec3 vCol;
      void main(){
        float d = length(gl_PointCoord - 0.5);
        float core = smoothstep(0.5, 0.0, d);
        gl_FragColor = vec4(vCol * core, core * vA);
      }`,
  });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  return p;
}

/**
 * The ClearSky night grid: two 45° lattices (major + fine), fading out with distance. The music MOVES the lines:
 * continuous radial waves (`uRipAmp`, `uRipPhase`) and up to three rings sent out by onsets (`uRings` radii,
 * `uRingAmps`). Line brightness only follows the slow `uGlow` (seconds), never a beat.
 */
export function nightGrid(size: number): THREE.Mesh {
  const m = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uFade: { value: size * 0.45 },
      uGlow: { value: 0 },
      uStrength: { value: 1 },
      uTint: { value: new THREE.Color(0.51, 0.42, 0.72) },
      uRipAmp: { value: 0 },
      uRipPhase: { value: 0 },
      uRings: { value: new THREE.Vector3(-10, -10, -10) },
      uRingAmps: { value: new THREE.Vector3() },
      ...toneUniforms(),
    },
    vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: /* glsl */ `
      varying vec3 vW; uniform float uFade; uniform float uGlow; uniform float uStrength; uniform vec3 uTint;
      uniform float uRipAmp; uniform float uRipPhase; uniform vec3 uRings; uniform vec3 uRingAmps;
      ${TONE_GLSL}
      float lattice(vec2 p, float cell, float width){
        vec2 q = vec2(p.x + p.y, p.x - p.y) / cell;       // rotate 45°
        vec2 g = abs(fract(q - 0.5) - 0.5) / fwidth(q);
        return 1.0 - min(min(g.x, g.y) / width, 1.0);
      }
      float ring(float r, float at, float amp){ float x = (r - at) / 0.9; return amp * exp(-x * x); }
      void main(){
        vec2 p = vW.xz;
        float r = length(p);
        vec2 dir = p / max(r, 1e-3);
        float push = sin(r * 1.6 - uRipPhase) * uRipAmp + ring(r, uRings.x, uRingAmps.x) + ring(r, uRings.y, uRingAmps.y) + ring(r, uRings.z, uRingAmps.z);
        p += dir * push * 0.35 * smoothstep(0.0, 1.5, r);
        float major = lattice(p, 1.4, 1.0);
        float fine = lattice(p, 0.4666, 0.8) * 0.45;
        float fade = 1.0 - smoothstep(uFade * 0.25, uFade, r);
        float a = max(major, fine) * fade * (0.22 + uGlow * 0.08) * uStrength;
        // Swatch Drift: a slow wheel of the cover's tones around the centre (8 sectors, smooth between tones).
        float ang = atan(vW.z, vW.x) / 6.28318 + 0.5;
        vec3 col = mix(uTint, toneOf(ang * 8.0), uToneAmt);
        gl_FragColor = vec4(col, min(1.0, a * (1.0 + 1.4 * uToneAmt)));
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), m);
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

/** Gold motes drifting upward in slow fade cycles (no twinkle). */
export function motes(count: number, spread: number, seed = 11): THREE.Points {
  const r = seeded(seed);
  const base = new Float32Array(count * 3);
  const phase = new Float32Array(count);
  const tone = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    base.set([(r() - 0.5) * spread, r() * spread * 0.5, (r() - 0.5) * spread], i * 3);
    phase[i] = r();
    tone[i] = Math.floor(r() * 4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(base, 3));
  g.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
  g.setAttribute('aTone', new THREE.BufferAttribute(tone, 1));
  const m = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    // uRise accumulates on the CPU (speed = f(music)), so a speed change never jumps the motes.
    uniforms: { uTime: { value: 0 }, uRise: { value: 0 }, uSpread: { value: spread }, uPr: { value: 1 }, uTint: { value: new THREE.Color(1.0, 0.82, 0.45) }, uLift: { value: 0 }, uGather: { value: 0 }, ...toneUniforms() },
    vertexShader: /* glsl */ `
      attribute float aPhase; attribute float aTone; uniform float uTime; uniform float uRise; uniform float uSpread; uniform float uPr; uniform vec3 uTint;
      uniform float uLift; uniform float uGather;
      varying float vA; varying vec3 vCol;
      ${TONE_GLSL}
      void main(){
        float cyc = fract(aPhase + uRise);
        vec3 p = position;
        p.y = mod(p.y + cyc * uSpread * 0.5, uSpread * 0.5);
        p.x += sin(uTime * 0.2 + aPhase * 30.0) * 0.25;
        // R3u2: a kick lifts the motes (share of their height band, a little more for the lower ones); a coming beat
        // gathers them toward the centre. Both 0 in the R3t variants.
        p.y += uLift * uSpread * 0.5 * (1.15 - 0.3 * fract(aPhase * 7.0));
        p.xz *= 1.0 - uGather;
        vA = sin(cyc * 3.14159);
        vCol = mix(uTint, toneOf(aTone), uToneAmt);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = max(2.0, (2.6 * uPr) * (6.0 / -mv.z));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying float vA; varying vec3 vCol;
      void main(){ float d = length(gl_PointCoord - 0.5); float c = smoothstep(0.5, 0.05, d);
        gl_FragColor = vec4(vCol * c, c * vA * 0.8); }`,
  });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  return p;
}

export const counts = (tier: Tier) => ({ stars: tier === 'high' ? 2600 : tier === 'medium' ? 1400 : 600, motes: tier === 'high' ? 900 : tier === 'medium' ? 450 : 180, field: tier === 'high' ? 3200 : tier === 'medium' ? 2000 : 900 });

/**
 * Idle camera: a slow wander around the subject, plus drag to orbit (orbit-camera convention on both axes).
 * After a drag, it holds 4 s, then glides home. Never tied to the cursor position.
 */
export function idleOrbitCamera(camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement, target: THREE.Vector3, dist: number, baseElev: number, fitRadius = 3.2) {
  let dragAz = 0, dragEl = 0, lastDrag = -1e9, dragging = false, px = 0, py = 0;
  const down = (e: PointerEvent) => {
    dragging = true;
    px = e.clientX;
    py = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    if (!dragging) return;
    dragAz -= (e.clientX - px) * 0.006;
    dragEl = Math.max(-0.35, Math.min(0.6, dragEl + (e.clientY - py) * 0.004));
    px = e.clientX;
    py = e.clientY;
    lastDrag = performance.now();
  };
  const up = () => (dragging = false);
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  return {
    update(t: number, dt: number, breathe: number) {
      if (!dragging && performance.now() - lastDrag > 4000) {
        const k = 1 - Math.exp(-dt / 1.8);
        dragAz += (0 - dragAz) * k;
        dragEl += (0 - dragEl) * k;
      }
      const az = t * 0.045 + Math.sin(t * 0.07) * 0.25 + dragAz;
      const el = baseElev + Math.sin(t * 0.05) * 0.06 + dragEl;
      // Fit the subject across the WIDTH too: on a tall phone the horizontal field of view is narrow, so back off
      // until a sphere of `fitRadius` fits (otherwise portrait screens crop it into a wall of gold).
      const hHalf = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect);
      const fitDist = fitRadius / Math.sin(Math.max(0.05, hHalf));
      const d = Math.max(dist, fitDist) * (1 - breathe * 0.02) + Math.sin(t * 0.04) * 0.25;
      camera.position.set(target.x + Math.sin(az) * Math.cos(el) * d, target.y + Math.sin(el) * d, target.z + Math.cos(az) * Math.cos(el) * d);
      camera.lookAt(target);
    },
    dispose() {
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
    },
  };
}

/** Set a shader's colour uniform to a mix of two colours. */
export const mixInto = (out: THREE.Color, a: THREE.Color, b: THREE.Color, t: number) => out.copy(a).lerp(b, t);

// ---- the look: the cover's colours across the WHOLE scene, per variant -------------------------------------------
const setRgb = (out: THREE.Color, c: RGB) => out.setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace);
const hexColor = (h: number) => new THREE.Color().setHex(h, THREE.SRGBColorSpace);
const SKY_KEYS = ['top', 'horizon', 'bottom', 'glow'] as const;
type SkyColors = Record<(typeof SKY_KEYS)[number], THREE.Color>;
const skyColors = (): SkyColors => ({ top: new THREE.Color(), horizon: new THREE.Color(), bottom: new THREE.Color(), glow: new THREE.Color() });
const setSky = (out: SkyColors, s: Sky) => SKY_KEYS.forEach((k) => setRgb(out[k], s[k]));

/**
 * A sky dome behind everything: a vertical gradient (top / horizon / bottom), an optional thin horizon ring (Eclipse),
 * an optional band of the cover's tones around the horizon (Swatch Drift), and an optional nebula made of the playing
 * cover itself (Cover Nebula): the cover, lightly blurred, its pixels made stage-safe on the CPU (nebulaPixel: no green,
 * dark enough that paper text keeps 7:1 even with no scrim), tiled four times round the sky (mirrored: no seams). Fades
 * out below the horizon so the lower stage stays dark under the text.
 */
function skyDome(): { mesh: THREE.Mesh; mat: THREE.ShaderMaterial } {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTop: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uBottom: { value: new THREE.Color() },
      uGlow: { value: new THREE.Color() },
      uGlowAmt: { value: 0 },
      uCoverA: { value: null },
      uCoverB: { value: null },
      uCoverMix: { value: 1 },
      uCoverAmt: { value: 0 },
      uSwirl: { value: 0 },
      uBandAmt: { value: 0 },
      uSmokeAmt: { value: 0 },
      uSmokeT: { value: 0 },
      uSmokeViolet: { value: new THREE.Color(0.42, 0.31, 0.82) },
      uSmokeGold: { value: new THREE.Color(0.85, 0.66, 0.24) },
      uOctaves: { value: 5 },
      uMirror: { value: 0 },
      ...toneUniforms(),
    },
    vertexShader: 'varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }',
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      uniform vec3 uTop; uniform vec3 uHorizon; uniform vec3 uBottom; uniform vec3 uGlow; uniform float uGlowAmt;
      uniform sampler2D uCoverA; uniform sampler2D uCoverB; uniform float uCoverMix; uniform float uCoverAmt; uniform float uSwirl;
      uniform float uBandAmt;
      uniform float uSmokeAmt; uniform float uSmokeT; uniform vec3 uSmokeViolet; uniform vec3 uSmokeGold; uniform int uOctaves;
      uniform float uMirror;
      ${TONE_GLSL}
      float h1(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n1(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h1(i), h1(i + vec2(1, 0)), f.x), mix(h1(i + vec2(0, 1)), h1(i + vec2(1, 1)), f.x), f.y); }
      float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 6; i++){ if (i >= uOctaves) break; s += a * n1(p); p *= 2.03; a *= 0.5; } return s; }
      void main(){
        vec3 d = normalize(vDir);
        // R3u2 (uMirror): the sky all round - below the horizon it mirrors the sky above, so a camera looking down sees
        // the same horizon glow and dark crown as Constellation's camera does looking ahead.
        float y = uMirror > 0.5 ? abs(d.y) : d.y;
        float az = atan(d.z, d.x) / 6.28318 + 0.5;
        vec3 col = y > 0.0 ? mix(uHorizon, uTop, smoothstep(0.0, 0.55, y)) : mix(uHorizon, uBottom, smoothstep(0.0, 0.2, -y));
        col += uGlow * uGlowAmt * exp(-abs(y - 0.035) / 0.03);
        // Swatch Drift: the cover's tones as a soft band round the horizon and a wheel of them under the glass floor,
        // sliding slowly (dimmed: luminance <= ~0.06, paper text keeps 7:1 with no scrim).
        if (uBandAmt > 0.001) col += toneOf(az * 6.0) * uBandAmt * 0.1 * min(1.0, exp(-abs(y - 0.08) / 0.14) + 0.55 * smoothstep(0.0, -0.35, y));
        if (uCoverAmt > 0.001) {
          // Four mirrored copies round the sky, each ~90 deg wide and spanning elevation -0.8 .. 0.8, so the cover reads
          // above the horizon AND under the glass floor (the turntable and orrery cameras look down: the floor is most of
          // their frame). Dimmer under the floor so it still reads as a floor.
          float u = az + uSwirl;
          vec2 c = vec2(abs(fract(u * 4.0) * 2.0 - 1.0), clamp(y / 1.6 + 0.5, 0.0, 1.0));
          c += 0.01 * vec2(sin(c.y * 7.0 + uSwirl * 60.0), cos(c.x * 7.0 - uSwirl * 45.0));
          vec3 cov = mix(texture2D(uCoverA, c).rgb, texture2D(uCoverB, c).rgb, uCoverMix);
          float fade = (1.0 - smoothstep(0.7, 0.95, abs(y))) * (y < 0.0 ? 0.7 : 1.0);
          col = mix(col, max(col, cov), uCoverAmt * fade);
        }
        if (uSmokeAmt > 0.001) {
          // B's smoke (the Constellation nebula's shader), as two cloud layers seen in perspective: a ceiling above the
          // horizon and a haze lying on the floor below it. The turntable and orrery cameras look DOWN, so a backdrop
          // behind the scene (Constellation's plane) would sit off the top of their frame: the floor layer is what
          // they see. It thins out straight down (the bottom of the frame, under the Now Playing text).
          float k = 1.0 / (abs(y) + 0.12);
          vec2 p = d.xz * k * 0.55 + vec2(y < 0.0 ? 11.3 : 0.0, 0.0);
          float q = fbm(p + vec2(uSmokeT * 0.008, -uSmokeT * 0.005));
          float m = fbm(p * 1.7 + q * 1.4 - vec2(uSmokeT * 0.004, 0.0));
          vec3 sc = mix(vec3(0.10, 0.08, 0.31), uSmokeViolet, smoothstep(0.45, 0.85, m));
          sc += uSmokeGold * smoothstep(0.78, 0.95, m) * 0.3;
          float fade = smoothstep(0.0, 0.05, abs(y)) * (y < 0.0 ? 0.85 * (1.0 - smoothstep(0.45, 0.8, -y)) : 1.0 - smoothstep(0.6, 0.95, y));
          col = mix(col, sc * 0.85, smoothstep(0.45, 0.95, m) * 0.46 * uSmokeAmt * fade);
        }
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(150, 64, 32), mat);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  return { mesh, mat };
}

/** The playing cover as a sky texture (two cross-fade on a song change): 64 px, lightly blurred, made stage-safe per pixel. */
function coverBackdrop(reduced: boolean) {
  const S = 64;
  const make = () => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = S;
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return { cv, tex, g: cv.getContext('2d', { willReadFrequently: true })! };
  };
  const a = make(), b = make();
  const px: [number, number, number] = [0, 0, 0];
  let key: string | null | undefined;
  let mix = 1;
  let has = false;
  const draw = (img: CanvasImageSource) => {
    // Show what is on screen as A, the new cover as B, then fade A -> B.
    a.g.clearRect(0, 0, S, S);
    a.g.globalAlpha = mix;
    a.g.drawImage(b.cv, 0, 0);
    a.g.globalAlpha = 1;
    b.g.imageSmoothingEnabled = true;
    b.g.imageSmoothingQuality = 'high';
    b.g.filter = 'blur(1.2px)';
    b.g.drawImage(img, -2, -2, S + 4, S + 4);
    b.g.filter = 'none';
    const data = b.g.getImageData(0, 0, S, S);
    const d = data.data;
    for (let i = 0; i < d.length; i += 4) {
      nebulaPixel(d[i], d[i + 1], d[i + 2], px);
      d[i] = px[0];
      d[i + 1] = px[1];
      d[i + 2] = px[2];
      d[i + 3] = 255;
    }
    b.g.putImageData(data, 0, 0);
    a.tex.needsUpdate = b.tex.needsUpdate = true;
    mix = reduced || !has ? 1 : 0;
    has = true;
    onDraw?.();
  };
  let onDraw: (() => void) | null = null;
  return {
    a: a.tex,
    b: b.tex,
    get mix() {
      return mix;
    },
    get has() {
      return has;
    },
    /** Called after a new cover is drawn (a reduced-motion stage redraws its still frame then). */
    set onDraw(f: (() => void) | null) {
      onDraw = f;
    },
    update(dt: number) {
      const id = playerStore.get().track?.coverId ?? null;
      if (id !== key) {
        key = id;
        if (!id) has = false;
        else
          void coverUrl(id).then((url) => {
            if (!url || key !== id) return;
            const img = new Image();
            img.src = url;
            void img
              .decode()
              .then(() => key === id && draw(img))
              .catch(() => undefined);
          });
      }
      mix = Math.min(1, mix + dt / 1.6);
    },
    dispose() {
      a.tex.dispose();
      b.tex.dispose();
      key = '__disposed__';
      onDraw = null;
    },
  };
}

/**
 * The variant's look for one scene: every colour the cover reaches, eased over ~1 s (instant with reduced motion), the
 * sky dome, and the drive -> motion mapping. `defaults` are the scene's own ClearSky colours, used for grey/black-and-
 * white covers (`amount` -> 0), so those keep the classic look in every variant.
 */
export function stageLook(
  variant: StageVariant | undefined,
  reduced: boolean,
  defaults: { accent: number; accent2: number; deep: number },
  opts: { smoke?: boolean; tier?: Tier; /** R3u2 sky all round (default on; Constellation looks ahead: off) */ mirror?: boolean } = {},
) {
  const profile = profileOf(variant);
  const look = profile.look;
  const skyLook = profile.sky ?? look;
  const smokeAmt = opts.smoke === false ? 0 : (profile.smoke ?? 0);
  const violetBase = new THREE.Color(0.42, 0.31, 0.82);
  let smokeT = 0;
  const motion = profile.motion;
  const keys = ['accent', 'accent2', 'deep', 'lightAccent', 'lightAccent2', 'vinyl', 'enamel'] as const;
  type K = (typeof keys)[number];
  const cur = Object.fromEntries(keys.map((k) => [k, new THREE.Color()])) as Record<K, THREE.Color>;
  const tgt = Object.fromEntries(keys.map((k) => [k, new THREE.Color()])) as Record<K, THREE.Color>;
  const tones = [0, 1, 2, 3].map(() => new THREE.Color());
  const toneT = [0, 1, 2, 3].map(() => new THREE.Color());
  const sky = skyColors(), skyT = skyColors();
  const driftSkies = [0, 1, 2, 3].map(() => skyColors());
  const drift = new THREE.Color();
  const night = hexColor(COLORS.night);
  const gold = hexColor(0xc8952f);
  const dome = skyDome();
  dome.mat.uniforms.uOctaves.value = opts.tier === 'low' ? 3 : opts.tier === 'medium' ? 4 : 5;
  dome.mat.uniforms.uMirror.value = profile.smokeSphere && opts.mirror !== false ? 1 : 0;
  const backdrop = (profile.cover ?? look === 'nebula') ? coverBackdrop(reduced) : null;
  if (backdrop) {
    dome.mat.uniforms.uCoverA.value = backdrop.a;
    dome.mat.uniforms.uCoverB.value = backdrop.b;
  }
  let pal: Palette | null = null;
  let mono = true;
  let energy = 0, amount = 0, swirl = 0, driftPhase = 0, coverAmt = 0;
  let first = true;

  const setTargets = (p: Palette) => {
    pal = p;
    mono = p.mono;
    if (p.mono) {
      tgt.accent.setHex(defaults.accent, THREE.SRGBColorSpace);
      tgt.accent2.setHex(defaults.accent2, THREE.SRGBColorSpace);
      tgt.deep.setHex(defaults.deep, THREE.SRGBColorSpace);
      tgt.lightAccent.copy(tgt.accent);
      tgt.lightAccent2.copy(tgt.accent2);
      tgt.vinyl.copy(gold);
      tgt.enamel.copy(gold);
      DEFAULT_PALETTE.tones.forEach((t, i) => setRgb(toneT[i], t));
      skyT.top.copy(night);
      skyT.horizon.copy(night);
      skyT.bottom.copy(night);
      skyT.glow.setRGB(0, 0, 0);
      for (const s of driftSkies) (s.top.copy(night), s.horizon.copy(night), s.bottom.copy(night), s.glow.setRGB(0, 0, 0));
      return;
    }
    const sp = stagePalette(p);
    setRgb(tgt.accent, sp.accent);
    setRgb(tgt.accent2, sp.accent2);
    setRgb(tgt.deep, sp.deep);
    setRgb(tgt.lightAccent, sp.lightAccent);
    setRgb(tgt.lightAccent2, sp.lightAccent2);
    setRgb(tgt.vinyl, sp.vinyl);
    setRgb(tgt.enamel, sp.enamel);
    sp.tones.forEach((t, i) => setRgb(toneT[i], t));
    setSky(skyT, skyFor(skyLook, sp));
    sp.tones.forEach((t, i) => setSky(driftSkies[i], skyFor('drift', sp, t)));
  };

  // R3u2 response (profile.react): the layer hits shaped into lifts that rise in ~40 ms and settle in react.settle s.
  const react = profile.react ?? null;
  const rx = { kick: 0, snare: 0, hats: 0, swell: 0, gather: 0, activity: 0, ringNow: 0, stepNow: 0, breath: 0 };
  // top: the strongest dip of the last minute; noHats: seconds without a hat; recent: how busy the hits were lately;
  // hitLift: the deck's dip from hits alone (rx.kick adds the breath).
  let top = 0.7, noHats = 0, recent = 0, hitLift = 0, breathPhase = 0, breathHz = 0.2;
  const rxT = { kick: 0, snare: 0, hats: 0 };
  // Each lift is held ~70 ms (the 40 ms rise completes), then released, so a quick settle still lifts fully.
  const rxHold = { kick: 0, snare: 0, hats: 0 };
  const reactStep = (dt: number, f: Features) => {
    rx.ringNow = rx.stepNow = 0;
    if (!react || reduced) return;
    const d = f.drive;
    const rel = Math.exp(-dt / (react.settle / 3)), att = 1 - Math.exp(-dt / 0.04);
    const HOLD = 0.07;
    // A song whose strongest dips are all small (a piano, a soft drum) gets them enlarged, at most 1.5 x; the measure
    // fades over a minute, so a quiet passage of a song with strong hits stays smaller.
    top = Math.max(top * Math.exp(-dt / 60), d.hit.low, 0.45);
    // (d.lively: a loud song gets none of these three helps and looks as it always did.)
    const grow = 1 + d.lively * (Math.max(1, Math.min(1.5, 0.7 / top)) - 1);
    // No hats for a while: the strikes and plucks (mid layer) size the stars instead, at 60 %.
    noHats = d.hit.high > 0 ? 0 : noHats + dt;
    const less = 1 - 0.35 * d.quiet; // a quiet passage moves less than the loud ones around it
    const high = less * (noHats > 4 ? 0.6 * d.lively * d.hit.mid : d.hit.high);
    if (d.hit.low > 0) (rxT.kick = Math.max(rxT.kick, d.hit.low * grow * less)), (rxHold.kick = HOLD);
    if (d.hit.mid > 0) (rxT.snare = Math.max(rxT.snare, d.hit.mid * less)), (rxHold.snare = HOLD);
    if (high > 0) (rxT.hats = Math.max(rxT.hats, high)), (rxHold.hats = HOLD);
    if ((rxHold.kick -= dt) < 0) rxT.kick *= rel;
    if ((rxHold.snare -= dt) < 0) rxT.snare *= rel;
    if ((rxHold.hats -= dt) < 0) rxT.hats *= Math.exp(-dt / (react.settle / 5));
    hitLift += (rxT.kick - hitLift) * att;
    // The living floor: with few hits lately the deck and the dust breathe with the phrases of the held instruments and a
    // slow wave of whole bars (4-8 s). It follows the sound: silence = 0. Hits take over (the larger one counts).
    recent = Math.max(recent * Math.exp(-dt / 2), d.hit.low, 0.8 * d.hit.mid);
    const calm = 1 - Math.min(1, recent / 0.5);
    const sounding = Math.max(0, Math.min(1, (f.level - 0.03) / 0.35));
    let bar = d.beat.conf > 0.4 ? (d.beat.period * 4) / 1000 : 2.5;
    for (bar = Math.max(bar, 0.5); bar < 4; ) bar *= 2;
    breathHz += (1 / bar - breathHz) * (1 - Math.exp(-dt / 2));
    breathPhase = (breathPhase + dt * breathHz) % 1;
    const wave = 0.5 - 0.5 * Math.cos(breathPhase * Math.PI * 2);
    const to = d.lively * QUIET_STAGE.breath * calm * sounding * Math.max(0, Math.min(1, 0.6 * wave + 0.4 * (0.5 + 0.5 * d.phrase)));
    rx.breath += (to - rx.breath) * (1 - Math.exp(-dt / 0.5));
    rx.kick = Math.max(hitLift, rx.breath);
    rx.snare += (rxT.snare - rx.snare) * att;
    rx.hats += (rxT.hats - rx.hats) * att;
    rx.swell += (d.surge - rx.swell) * (1 - Math.exp(-dt / (d.surge > rx.swell ? 0.3 : 1.5)));
    const pre = d.beat.conf > 0.5 && d.beat.phase > 0.8 ? d.beat.conf * ((d.beat.phase - 0.8) / 0.2) ** 2 : 0;
    rx.gather += (pre - rx.gather) * (1 - Math.exp(-dt / 0.05));
    rx.activity += ((d.low + d.mid + d.high) / 3 - rx.activity) * (1 - Math.exp(-dt / 1.0)); // a slow light (>= 1 s)
    const ring = Math.max(d.hit.low, d.hit.mid);
    if (ring > 0) rx.ringNow = ring * less;
    if (d.hit.mid > 0) rx.stepNow = d.hit.mid * less * react.step * (Math.PI / 180);
  };
  const RX_KEYS: Record<ReactKey, true> = { kick: true, snare: true, hats: true, swell: true };
  // 'hats' feeds the star-size slots (sky stars grow 0.35 x the value): scaled so a full hat grows them react.sparkle.
  const val = (k: DriveKey | null, f: Features): number =>
    !k ? 0 : k === 'hats' ? rx.hats * (react ? react.sparkle / 0.35 : 1) : k in RX_KEYS ? rx[k as ReactKey] : (f.drive[k as keyof typeof f.drive] as number);
  return {
    profile,
    look,
    /** The sky's look (profile.sky, else the objects' look). */
    skyLook,
    motion,
    /** Eased colours (THREE.Color, linear). Lights that fall on gold use lightAccent / lightAccent2 (never cyan). */
    ...cur,
    tones,
    /** The current Swatch Drift tone (eased, slow). */
    drift,
    sky,
    /** The sky dome: add it to the scene. */
    dome: dome.mesh,
    /** Called when an async cover texture lands (reduced motion: redraw the still frame). */
    onTexture(f: (() => void) | null) {
      if (backdrop) backdrop.onDraw = f;
    },
    /** Drift phase (tones slide by this; 1 = one tone step). */
    get driftPhase() {
      return driftPhase;
    },
    get energy() {
      return energy;
    },
    /** 1 while a colourful cover plays, 0 for none / grey covers (eased): scale every cover mix by it. */
    get amount() {
      return amount;
    },
    /** The drive value a motion slot maps to (0 when the slot is off). */
    val,
    /** R3u2: the profile's response settings (null = the R3t drive mapping). */
    react,
    /** R3u2: how much faster swells make the slow drifts (1 = none; 1 + react.swell at a full surge). */
    get swellBoost() {
      return react ? 1 + react.swell * rx.swell : 1;
    },
    /** R3u2 response state, updated by update(): kick / snare / hats lifts, swell, pre-beat gather, a slow activity
     * (>= 1 s, for lights), and this frame's grid ring / star step (0 = none). */
    rx,
    update(dt: number, f: Features) {
      const p = nowPalette.get();
      if (p !== pal) setTargets(p);
      const k = reduced || first ? 1 : 1 - Math.exp(-dt / 0.9);
      first = false;
      reactStep(dt, f);
      // Swatch Drift: the tone and the drifting sky step through the four tones (>= 9 s a step, smoothstep cross-fade).
      if (!reduced) driftPhase += dt / driftPeriod(val(motion.swirl ?? 'pace', f));
      const di = Math.floor(driftPhase), df = driftPhase - di;
      const x = Math.max(0, Math.min(1, (df - 0.4) / 0.6));
      const s = x * x * (3 - 2 * x);
      const i0 = ((di % 4) + 4) % 4, i1 = (i0 + 1) % 4;
      drift.copy(toneT[i0]).lerp(toneT[i1], s);
      if (look === 'drift') for (const key of SKY_KEYS) skyT[key].copy(driftSkies[i0][key]).lerp(driftSkies[i1][key], s);
      for (const key of keys) cur[key].lerp(tgt[key], k);
      for (let i = 0; i < 4; i++) tones[i].lerp(toneT[i], k);
      for (const key of SKY_KEYS) sky[key].lerp(skyT[key], k);
      energy += ((mono ? 0.3 : (pal?.energy ?? 0)) - energy) * k;
      amount += ((mono ? 0 : 1) - amount) * k;
      if (!reduced) swirl += dt * 0.004 * (0.3 + 1.7 * val(motion.swirl, f));
      // Dome uniforms.
      const u = dome.mat.uniforms;
      (u.uTop.value as THREE.Color).copy(sky.top);
      (u.uHorizon.value as THREE.Color).copy(sky.horizon);
      (u.uBottom.value as THREE.Color).copy(sky.bottom);
      (u.uGlow.value as THREE.Color).copy(sky.glow);
      u.uGlowAmt.value = look === 'eclipse' ? amount : 0;
      u.uSwirl.value = swirl;
      if (backdrop) {
        backdrop.update(reduced ? 1 : dt);
        u.uCoverMix.value = backdrop.mix;
        coverAmt += ((backdrop.has ? amount : 0) - coverAmt) * k;
        u.uCoverAmt.value = coverAmt;
      }
      if (smokeAmt > 0) {
        // The smoke's light parts take the record's enamel colour, as Constellation's nebula does under Pressed Vinyl.
        mixInto(u.uSmokeViolet.value as THREE.Color, violetBase, cur.enamel, 0.6 * amount);
        if (!reduced) smokeT += dt * (1 + 0.6 * val(motion.swirl, f));
        u.uSmokeT.value = smokeT;
        u.uSmokeAmt.value = smokeAmt;
      }
      if (look === 'drift') {
        const arr = u.uTones.value as THREE.Color[];
        for (let i = 0; i < 4; i++) arr[i].copy(tones[i]);
        u.uToneShift.value = driftPhase;
        u.uToneAmt.value = 1;
        u.uBandAmt.value = amount;
      }
    },
    /** Set the per-particle tone uniforms of a starfield / motes material. */
    applyTones(mat: THREE.ShaderMaterial, amt: number) {
      const arr = mat.uniforms.uTones.value as THREE.Color[];
      for (let i = 0; i < 4; i++) arr[i].copy(tones[i]);
      mat.uniforms.uToneShift.value = driftPhase;
      mat.uniforms.uToneAmt.value = amt;
    },
    dispose() {
      backdrop?.dispose();
    },
  };
}
export type StageLook = ReturnType<typeof stageLook>;

/**
 * Grid motion for a variant: continuous waves from one drive, and rings sent out by onsets (three at a time). All
 * motion; call once per frame.
 */
export function gridMotion(grid: THREE.Mesh, look: StageLook) {
  const u = (grid.material as THREE.ShaderMaterial).uniforms;
  const rings = u.uRings.value as THREE.Vector3, amps = u.uRingAmps.value as THREE.Vector3;
  let next = 0, ripAmp = 0, phase = 0;
  return (dt: number, f: Features) => {
    const m = look.motion;
    ripAmp += (look.val(m.ripple, f) * 0.7 - ripAmp) * (1 - Math.exp(-dt / 0.12));
    phase += dt * (1.4 + 2.2 * f.drive.pace);
    u.uRipAmp.value = ripAmp;
    u.uRipPhase.value = phase;
    // R3u2: kicks and snares send the rings, sized by the response and by how loud the hit sounds.
    const R = look.react;
    const fire = !m.rippleOnStep ? 0 : R ? (look.rx.ringNow > 0 ? R.ring * (0.45 + 0.55 * look.rx.ringNow) : 0) : f.drive.step ? 0.45 + 0.55 * f.drive.stepAmt : 0;
    if (fire > 0) {
      rings.setComponent(next, 0);
      amps.setComponent(next, fire);
      next = (next + 1) % 3;
    }
    for (let i = 0; i < 3; i++) {
      rings.setComponent(i, rings.getComponent(i) + dt * 6.5);
      amps.setComponent(i, amps.getComponent(i) * Math.exp(-dt / 1.1));
    }
    u.uGlow.value = f.drive.pace; // slow (seconds): brightness never follows a beat
  };
}


/** Motes rise at a speed set by the music; the rise is accumulated here so a speed change never jumps them. */
export function moteRise() {
  let rise = 0;
  return (mat: THREE.ShaderMaterial, dt: number, lift: number) => {
    rise += dt * (0.03 + lift * 0.05);
    mat.uniforms.uRise.value = rise % 1000;
  };
}

/**
 * Dims a material's pixels in the bottom band of the frame, where the Now Playing text sits (TXT-03: paper >= 7:1 on
 * the whole strip, not just behind the glyphs). Screen-space, so it holds for every camera angle. `height` is a shared
 * uniform: set it to the drawing-buffer height each frame.
 */
export const textBandHeight = { value: 1 };
export function dimUnderText(mat: THREE.Material) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uBufH = textBandHeight;
    sh.fragmentShader = 'uniform float uBufH;\n' + sh.fragmentShader.replace(
      '#include <dithering_fragment>',
      '#include <dithering_fragment>\n  gl_FragColor.rgb *= mix(0.35, 1.0, smoothstep(0.12, 0.3, gl_FragCoord.y / uBufH));',
    );
  };
  mat.customProgramCacheKey = () => 'dimUnderText';
  return mat;
}

/**
 * R3u2 (2026-12-12: "the background i wanted this R3T -> pressed vinyl -> constellation in all of them, all i
 * wanted was the smoke to be in all directions"): Constellation's nebula smoke - the SAME fbm, colours, density and
 * drift as its plane behind the figure - on a sphere round the whole scene, so a camera tilted down still sees it.
 * Coordinates: azimuth / elevation scaled so that toward -z the smoke matches the plane as Constellation's camera sees
 * it (plane 60 x 34 at ~23.5 units). The seam behind (+z) is cross-faded. Pixels in the Now Playing strip are dimmed
 * (screen-space, as dimUnderText) so paper keeps >= 7:1.
 */
export function smokeSphere(tier: Tier) {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: { uTime: { value: 0 }, uBright: { value: 0 }, uOctaves: { value: tier === 'low' ? 3 : 5 }, uViolet: { value: new THREE.Color(0.42, 0.31, 0.82) }, uGold: { value: new THREE.Color(0.85, 0.66, 0.24) }, uBufH: textBandHeight },
    // Just inside the far plane (z = w sits ON it and gets clipped at some angles).
    vertexShader: 'varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = vec4(p.xy, p.w * 0.9999, p.w); }',
    fragmentShader: /* glsl */ `
      varying vec3 vDir; uniform float uTime; uniform float uBright; uniform int uOctaves; uniform vec3 uViolet; uniform vec3 uGold; uniform float uBufH;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
      float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
        return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
      float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 6; i++){ if (i >= uOctaves) break; s += a * n(p); p *= 2.03; a *= 0.5; } return s; }
      // Constellation's plane: p = uv * (3.2, 1.8), uv = world / (60, 34) + 0.5, the plane ~23.5 units from the camera.
      float smoke(float az, float el){
        vec2 p = vec2(az * 23.5 / 60.0 + 0.5, el * 23.5 / 34.0 + 0.5) * vec2(3.2, 1.8);
        float q = fbm(p + vec2(uTime * 0.008, -uTime * 0.005));
        return fbm(p * 1.7 + q * 1.4 - vec2(uTime * 0.004, 0.0));
      }
      void main(){
        vec3 d = normalize(vDir);
        float az = atan(d.x, -d.z), el = asin(clamp(d.y, -1.0, 1.0));
        // Below Constellation's lowest view ray (-14 deg) the smoke is reflected, so it stays as rich as the part
        // Constellation shows (the noise thins out lower down).
        if (el < -0.25) el = -0.5 - el;
        float w = smoothstep(2.4, 3.14159, abs(az)) * 0.5;
        float m = mix(smoke(az, el), smoke(az - sign(az) * 6.28318, el), w);
        vec3 indigo = vec3(0.10, 0.08, 0.31);
        vec3 col = mix(indigo, uViolet, smoothstep(0.45, 0.85, m));
        col += uGold * smoothstep(0.78, 0.95, m) * (0.25 + 0.2 * uBright);
        float band = mix(0.35, 1.0, smoothstep(0.12, 0.3, gl_FragCoord.y / uBufH));
        gl_FragColor = vec4(col * 0.8, smoothstep(0.5, 0.95, m) * 0.22 * band);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(140, 64, 32), mat);
  mesh.renderOrder = -9;
  mesh.frustumCulled = false;
  const violetBase = new THREE.Color(0.42, 0.31, 0.82), goldBase = new THREE.Color(0.85, 0.66, 0.24);
  return {
    mesh,
    /** As Constellation's nebula under Pressed Vinyl: light parts toward the enamel, gold toward the accent. */
    update(dt: number, f: Features, look: StageLook, bufH: number) {
      const u = mat.uniforms;
      textBandHeight.value = bufH || 1;
      mixInto(u.uViolet.value, violetBase, look.look === 'vinyl' ? look.enamel : look.accent2, 0.6 * look.amount);
      mixInto(u.uGold.value, goldBase, look.accent, 0.5 * look.amount);
      u.uTime.value += dt;
      u.uBright.value += (f.bright - u.uBright.value) * (1 - Math.exp(-dt / 1.0));
    },
  };
}
