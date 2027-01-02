import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { playerStore } from '@/player/player';
import { prefs } from '@/prefs/prefs';
import { nowPalette } from '@/theme/nowPalette';
import { analyse, initialAnalyser, silentFeatures, type Features } from './audioBands';
import { runGate, settleWithin } from './lifecycle';
import { QUIET_STAGE, songLevel } from './songLevel';
import type { StageVariant } from './variants';

/**
 * Shared Now Playing stage engine. Post chain and NaN guard adapted from watch-together's cinemaScene.ts
 * (MIT, same author): HalfFloat non-MSAA target -> Render -> NaN guard -> Bloom (subtle, HIGH tier only) ->
 * Output -> SMAA. Quality tiers + a frame-time ladder (design-lessons-stages.md section 5.1); the loop only runs
 * while the host says the stage is visible.
 */
export type Tier = 'low' | 'medium' | 'high';
export type SceneParts = {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** t, dt in seconds; f = audio features (silence when nothing plays). */
  update(t: number, dt: number, f: Features): void;
  resize?(w: number, h: number): void;
  dispose(): void;
};
/** `variant` = the M3-R3t colour-and-motion profile (variants.ts); undefined = the default ('a', closest to the original look). */
/** `invalidate` asks for one redraw (reduced motion draws no loop: call it when an async texture lands). */
export type SceneFactory = (ctx: { tier: Tier; reducedMotion: boolean; canvas: HTMLCanvasElement; renderer: THREE.WebGLRenderer; variant?: StageVariant; invalidate?: () => void }) => SceneParts;


/** `ready` resolves once every shader is compiled (show the canvas only then: a first-frame compile stalled for seconds). */
export type Stage = { resize(w: number, h: number): void; pause(): void; resume(): void; dispose(): void; tier(): Tier; ready: Promise<void> };

const PIXEL_RATIO: Record<Tier, number> = { low: 1, medium: 1.25, high: 1.75 };

export function guessTier(): Tier {
  // ?quality= in the URL wins (tests), then the Settings choice ("auto" = guess from the device).
  const forced = new URLSearchParams(location.search).get('quality') ?? prefs.get().quality;
  if (forced === 'low' || forced === 'medium' || forced === 'high') return forced;
  const coarse = matchMedia('(pointer: coarse)').matches;
  const cores = navigator.hardwareConcurrency ?? 4;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  if (coarse) return mem >= 8 && cores >= 8 ? 'medium' : 'low';
  return cores >= 8 && mem >= 8 ? 'high' : 'medium';
}

const SILENCE: Features = silentFeatures();

export function createStage(
  canvas: HTMLCanvasElement,
  factory: SceneFactory,
  opts: {
    reducedMotion: boolean;
    analyser: () => AnalyserNode | null;
    sideAnalyser?: () => AnalyserNode | null;
    variant?: StageVariant;
    /** The playing song and how loud it is as a whole (LUFS; null = not known), so quiet songs move the stage too. */
    loudness?: () => { key: string; lufs: number | null };
    /** Told at most once a second how many dB the music is lifted for the stage. */
    onLift?: (db: number) => void;
  },
): Stage {
  let tier = guessTier();
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: tier === 'low' ? 'low-power' : 'high-performance' });
  renderer.setClearColor(0x00001c, 1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  const parts = factory({ tier, reducedMotion: opts.reducedMotion, canvas, renderer, variant: opts.variant, invalidate: () => redraw() });

  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(parts.scene, parts.camera));
  composer.addPass(
    new ShaderPass({
      uniforms: { tDiffuse: { value: null } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      // NaN/Inf check on the raw bits: Direct3D's compiler warned it may drop isnan() ("value cannot be NaN"),
      // which would silently remove the guard on Windows. An all-ones exponent = Inf or NaN, and it cannot be optimised away.
      fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
        bool nonFinite(float x){ return (floatBitsToUint(x) & 0x7f800000u) == 0x7f800000u; }
        void main(){ vec4 c = texture2D(tDiffuse, vUv);
          bool bad = nonFinite(c.r) || nonFinite(c.g) || nonFinite(c.b) || nonFinite(c.a) || any(greaterThan(abs(c.rgb), vec3(6.0e4)));
          gl_FragColor = bad ? vec4(0.0,0.0,0.0,1.0) : c; }`,
    }),
  );
  // Subtle bloom: "the bloom is way too strong, makes it look super cheap" (ClearSky 2026-10-14).
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.32, 0.45, 0.82);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  const smaa = new SMAAPass();
  composer.addPass(smaa);

  const applyTier = () => {
    renderer.setPixelRatio(Math.min(devicePixelRatio, PIXEL_RATIO[tier]));
    bloom.enabled = tier === 'high';
    smaa.enabled = tier !== 'low';
  };
  applyTier();

  let w = 1, h = 1;
  const resize = (nw: number, nh: number) => {
    if (Math.abs(nw - w) < 1 && Math.abs(nh - h) < 1) return;
    w = Math.max(1, nw);
    h = Math.max(1, nh);
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    bloom.resolution.set(w, h);
    parts.camera.aspect = w / h;
    parts.camera.updateProjectionMatrix();
    parts.resize?.(w, h);
    if (!gate.running && gate.isCompiled) frame(performance.now()); // a resize clears the canvas: redraw at once
  };

  // Run state (lifecycle.ts): never starts a loop after dispose (the scene-switch zombie-loop bug).
  const gate = runGate();
  let raf = 0;
  let warned = false;
  let last = performance.now();
  let t = 0;
  let st = initialAnalyser();
  const level = songLevel();
  const lively = QUIET_STAGE.allStages || prefs.get().stage === 'turntable';
  let levelKey = '', liftTold = -Infinity;
  let buf: Float32Array<ArrayBuffer> | null = null;
  let sideBuf: Float32Array<ArrayBuffer> | null = null;
  const frameTimes: number[] = [];
  let lastLadder = performance.now();

  const frame = (now: number) => {
    if (gate.disposed) return;
    try {
      draw(now);
    } catch (e) {
      // One bad frame must not stop the loop or keep the canvas hidden; report it once.
      if (!warned) console.warn('[stage] frame failed:', e);
      warned = true;
    }
  };
  const draw = (now: number) => {
    const passed = Math.min(250, Math.max(0, now - last)); // (the lift keeps to real time when frames are slow)
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!opts.reducedMotion) t += dt;
    let f = SILENCE;
    const an = opts.analyser();
    if (an) {
      if (!buf || buf.length !== an.frequencyBinCount) buf = new Float32Array(an.frequencyBinCount);
      an.getFloatFrequencyData(buf);
      // The side (L-R) spectrum lets the analysis hear the instruments without the centred lead vocal.
      const sa = opts.sideAnalyser?.() ?? null;
      let side: Float32Array | null = null;
      if (sa && sa.frequencyBinCount === an.frequencyBinCount) {
        if (!sideBuf || sideBuf.length !== sa.frequencyBinCount) sideBuf = new Float32Array(sa.frequencyBinCount);
        sa.getFloatFrequencyData(sideBuf);
        side = sideBuf;
      }
      // A quiet song is lifted to about a loud one's level before it is analysed (the sound itself is not touched).
      const song = opts.loudness?.() ?? { key: '', lufs: null };
      if (song.key !== levelKey) (levelKey = song.key), level.reset();
      const lift = lively ? level.frame(st.rawDb, passed, song.lufs, st.heard.noise) : { boostDb: 0, quiet: 0, lively: 0 };
      if (now - liftTold >= 1000) (liftTold = now), opts.onLift?.(lift.boostDb);
      const r = analyse(st, buf, an.context.sampleRate, now, dt * 1000, { side, ...lift });
      st = r.state;
      f = r.f;
    }
    parts.update(t, opts.reducedMotion ? 0 : dt, opts.reducedMotion ? SILENCE : f);
    composer.render(dt);
    // Ladder: if the 2 s median frame time is over 18.5 ms, step down a tier (at most every 4 s).
    frameTimes.push(dt * 1000);
    if (frameTimes.length > 120) frameTimes.shift();
    if (now - lastLadder > 4000 && frameTimes.length >= 90) {
      const med = [...frameTimes].sort((a, b) => a - b)[frameTimes.length >> 1];
      if (med > 18.5 && tier !== 'low') {
        tier = tier === 'high' ? 'medium' : 'low';
        applyTier();
        resize(w + 0.5, h); // re-apply sizes at the new pixel ratio
      }
      lastLadder = now;
    }
  };
  const loop = (now: number) => {
    frame(now);
    if (gate.running && !opts.reducedMotion) raf = requestAnimationFrame(loop);
  };

  // Warm-up: compile every program off the critical path (Nodestra hellscape lesson: a synchronous first-frame compile
  // froze for ~12 s). The loop starts only after this; one frame is then rendered so the canvas is never blank.
  // A compile that never reports (a lost context leaves three.js' program status null) must not hide the stage for
  // good: after 6 s it draws anyway (any remaining program compiles on first use).
  const ready = settleWithin(renderer.compileAsync(parts.scene, parts.camera), 6000).then((how) => {
    if (gate.disposed) return;
    if (how === 'timeout') console.warn('[stage] shader compile did not report within 6 s; drawing anyway');
    const start = gate.compiled();
    frame(performance.now());
    if (start) {
      last = performance.now();
      raf = requestAnimationFrame(loop);
    }
  });

  // Reduced motion draws no loop: redraw a still frame when the song, its progress or its colours change
  // (at most one frame per animation frame), so the stage still shows the right cover and colours.
  let redrawQueued = false;
  const redraw = () => {
    if (!opts.reducedMotion || !gate.isCompiled || redrawQueued || !gate.wantRun || gate.disposed) return;
    redrawQueued = true;
    requestAnimationFrame(() => {
      redrawQueued = false;
      frame(performance.now());
    });
  };
  const unsubs = [nowPalette.subscribe(redraw), playerStore.subscribe(redraw)];

  return {
    resize,
    ready,
    tier: () => tier,
    pause() {
      gate.pause();
      cancelAnimationFrame(raf);
    },
    resume() {
      const start = gate.resume();
      redraw();
      if (!start) return;
      last = performance.now();
      raf = requestAnimationFrame(loop);
    },
    dispose() {
      if (gate.disposed) return;
      gate.dispose();
      unsubs.forEach((u) => u());
      cancelAnimationFrame(raf);
      parts.dispose();
      composer.dispose();
      target.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
