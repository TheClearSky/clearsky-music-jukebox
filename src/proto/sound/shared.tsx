import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type KeyboardEvent, type PointerEvent as RPointerEvent, type RefObject } from 'react';
import { createFx } from '@/player/fx';
import { getAnalyser, usePlaying } from '@/player/player';
import { HIGHCUT, LOWCUT, PITCH_MAX, fmtHz, fmtPitch, fromFreq, sound, toFreq, type Sound } from '@/player/sound';

/**
 * Shared bits for the three R3s Sound panel designs (Console, Playground, Night Sky): one description of every
 * continuous control (position 0-1 <-> the stored value, the words it shows, its reset), slider keyboard handling,
 * pointer drags with capture, the real filter response, and one spectrum loop that runs only while mounted + playing.
 */

export type CtlKey = 'lowcut' | 'highcut' | 'reverb' | 'room' | 'echo' | 'echoTime' | 'drive' | 'width' | 'pan' | 'speed' | 'pitch';
export type Ctl = {
  key: CtlKey;
  label: string;
  hint: string;
  /** Position 0-1 of the current value. */
  pos(s: Sound): number;
  /** The patch for a position 0-1. */
  at(pos: number): Partial<Sound>;
  text(s: Sound): string;
  reset: Partial<Sound>;
  /** Discrete steps across the range (pitch: 24 semitones); otherwise continuous. */
  steps?: number;
  /** Where the "nothing changed" value sits (0 for most, 0.5 for width/speed/pitch, 1 for high cut). */
  home: number;
};

/**
 * M13 WP-H: what a Sound panel reads and writes. The app's own `sound` store by default; while a song from another device
 * plays (Listen together's session library), the Sound card hands its panel the OWNER's settings instead
 * (src/together/ui/session/OwnerPanel.tsx), editable or `locked`. A panel inside it never touches the app's store.
 */
export type SoundTarget = { get(): Sound; set(patch: Partial<Sound>): void; preset(id: string): void; subscribe(l: () => void): () => unknown; readonly locked?: boolean };
export const SoundTargetContext = createContext<SoundTarget>(sound);
export const useSoundTarget = () => useContext(SoundTargetContext);
export function useTargetSound(): Sound {
  const t = useSoundTarget();
  return useSyncExternalStore(t.subscribe as (l: () => void) => () => void, t.get);
}
/** Screen readers hear a locked control as unavailable (it keeps its value and its place in the tab order). */
export const lockAria = (t: SoundTarget) => (t.locked ? { 'aria-disabled': true as const } : {});

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const pct = (v: number) => (v === 0 ? 'Off' : `${Math.round(v * 100)}%`);
export const roomText = (room: number) => (room < 0.34 ? 'Small room' : room < 0.67 ? 'Hall' : 'Cathedral');
export const widthText = (w: number) => (w === 0 ? 'Mono' : w === 1 ? 'Normal' : `${Math.round(w * 100)}%`);

export const panText = (p: number) => (p === 0 ? 'Center' : `${Math.round(Math.abs(p) * 100)}% ${p < 0 ? 'left' : 'right'}`);

export const CTL: Record<CtlKey, Ctl> = {
  lowcut: {
    key: 'lowcut', label: 'Low cut', hint: 'removes bass below (high-pass)', home: 0,
    pos: (s) => fromFreq(s.lowcut, LOWCUT.min, LOWCUT.max),
    at: (p) => ({ lowcut: toFreq(p, LOWCUT.min, LOWCUT.max) }),
    text: (s) => (s.lowcut <= LOWCUT.min ? 'Off' : fmtHz(s.lowcut)),
    reset: { lowcut: LOWCUT.min },
  },
  highcut: {
    key: 'highcut', label: 'High cut', hint: 'removes treble above (low-pass)', home: 1,
    pos: (s) => fromFreq(s.highcut, HIGHCUT.min, HIGHCUT.max),
    at: (p) => ({ highcut: toFreq(p, HIGHCUT.min, HIGHCUT.max) }),
    text: (s) => (s.highcut >= HIGHCUT.max ? 'Off' : fmtHz(s.highcut)),
    reset: { highcut: HIGHCUT.max },
  },
  reverb: { key: 'reverb', label: 'Reverb', hint: 'the room around the music', home: 0, pos: (s) => s.reverb, at: (p) => ({ reverb: +p.toFixed(3) }), text: (s) => pct(s.reverb), reset: { reverb: 0 } },
  room: { key: 'room', label: 'Room size', hint: 'small room to cathedral', home: 0.5, pos: (s) => s.room, at: (p) => ({ room: +p.toFixed(3) }), text: (s) => roomText(s.room), reset: { room: 0.5 } },
  echo: { key: 'echo', label: 'Echo', hint: 'repeats that fade away', home: 0, pos: (s) => s.echo, at: (p) => ({ echo: +p.toFixed(3) }), text: (s) => pct(s.echo), reset: { echo: 0 } },
  echoTime: {
    key: 'echoTime', label: 'Echo time', hint: 'gap between repeats', home: (0.35 - 0.05) / 0.95,
    pos: (s) => (s.echoTime - 0.05) / 0.95,
    at: (p) => ({ echoTime: +(0.05 + p * 0.95).toFixed(3) }),
    text: (s) => `${Math.round(s.echoTime * 1000)} ms`,
    reset: { echoTime: 0.35 },
  },
  drive: { key: 'drive', label: 'Drive', hint: 'warm to crunchy distortion', home: 0, pos: (s) => s.drive, at: (p) => ({ drive: +p.toFixed(3) }), text: (s) => pct(s.drive), reset: { drive: 0 } },
  width: { key: 'width', label: 'Stereo width', hint: 'mono to extra wide', home: 0.5, pos: (s) => s.width / 2, at: (p) => ({ width: +(p * 2).toFixed(2) }), text: (s) => widthText(s.width), reset: { width: 1 } },
  pan: {
    key: 'pan', label: 'Pan', hint: 'left ear to right ear', home: 0.5, steps: 40, // (5 % each: the middle is easy to find again)
    pos: (s) => (s.pan + 1) / 2,
    at: (p) => ({ pan: Math.round(p * 40 - 20) / 20 || 0 }),
    text: (s) => panText(s.pan),
    reset: { pan: 0 },
  },
  speed: {
    key: 'speed', label: 'Speed', hint: 'faster or slower', home: 0.5,
    pos: (s) => s.speed - 0.5,
    at: (p) => ({ speed: +(0.5 + p).toFixed(2) }),
    text: (s) => `${s.speed.toFixed(2)}×`,
    reset: { speed: 1 },
  },
  pitch: {
    key: 'pitch', label: 'Pitch', hint: 'higher or lower, same speed', home: 0.5, steps: 2 * PITCH_MAX,
    pos: (s) => (s.pitch + PITCH_MAX) / (2 * PITCH_MAX),
    at: (p) => ({ pitch: Math.round(p * 2 * PITCH_MAX - PITCH_MAX) }),
    text: (s) => fmtPitch(s.pitch),
    reset: { pitch: 0 },
  },
};
export const speedHint = (s: Sound) => (s.keepPitch ? 'faster or slower, same pitch' : 'faster = higher, slower = deeper');

/** Set a control from a position (clamped; pitch snaps to whole semitones inside `at`). */
export const setPos = (c: Ctl, p: number, to: SoundTarget = sound) => to.set(c.at(clamp01(p)));

/** Slider keys on a 0-1 position: arrows = one step (Shift = finer), PageUp/Down = ten, Home/End = ends. */
export function sliderKey(e: KeyboardEvent, c: Ctl, s: Sound, to: SoundTarget = sound) {
  const step = c.steps ? 1 / c.steps : e.shiftKey ? 0.002 : 0.01;
  const p = c.pos(s);
  const next =
    e.key === 'ArrowUp' || e.key === 'ArrowRight' ? p + step
    : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? p - step
    : e.key === 'PageUp' ? p + step * (c.steps ? 2 : 10)
    : e.key === 'PageDown' ? p - step * (c.steps ? 2 : 10)
    : e.key === 'Home' ? 0
    : e.key === 'End' ? 1
    : null;
  if (next === null) return;
  e.preventDefault();
  setPos(c, next, to);
}

/** ARIA slider props for a control (valuenow is the stored value; valuetext the plain words). */
export function sliderAria(c: Ctl, s: Sound, label = c.label) {
  const raw = c.key === 'pitch' ? s.pitch : Math.round(c.pos(s) * 100);
  return {
    role: 'slider' as const,
    tabIndex: 0,
    'aria-label': label,
    'aria-valuemin': c.key === 'pitch' ? -PITCH_MAX : 0,
    'aria-valuemax': c.key === 'pitch' ? PITCH_MAX : 100,
    'aria-valuenow': raw,
    'aria-valuetext': c.text(s),
  };
}

/** EQ band keys: arrows ±0.5 dB (Shift ±0.1... rounded to 0.5), PageUp/Down ±3 dB, Home/End ±12 dB. */
export function bandKey(e: KeyboardEvent, i: number, s: Sound, max: number, to: SoundTarget = sound) {
  const g = s.eq[i];
  const next =
    e.key === 'ArrowUp' || e.key === 'ArrowRight' ? g + 0.5
    : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? g - 0.5
    : e.key === 'PageUp' ? g + 3
    : e.key === 'PageDown' ? g - 3
    : e.key === 'Home' ? -max
    : e.key === 'End' ? max
    : null;
  if (next === null) return;
  e.preventDefault();
  setBand(i, next, s, max, to);
}
export function setBand(i: number, db: number, s: Sound, max: number, to: SoundTarget = sound) {
  const v = Math.round(Math.min(max, Math.max(-max, db)) * 2) / 2;
  if (v === s.eq[i]) return;
  to.set({ eq: s.eq.map((g, k) => (k === i ? v : g)) });
}
export const dbText = (g: number) => (g === 0 ? '0 dB' : `${g > 0 ? '+' : '−'}${Math.abs(g)} dB`);
export const shortHz = (f: number) => (f >= 1000 ? `${f / 1000}k` : `${f}`);

/**
 * M14 item 4 (2026-12-18: "suddenly audio becomes really fast"): on a phone, a finger that only meant to SCROLL the
 * Sound card used to land on the speed comet (a 92 px tall strip with touch-action: none) and set the speed to wherever
 * it touched, 1.4x in the reproduction, without the card even scrolling. Touch now has to mean it:
 *   'x' controls (speed comet, effect rows, curtains): a touch drags only once it moves SIDEWAYS first (more than
 *       TOUCH_SLOP px, more across than up/down); up/down first is a scroll (the element is touch-action: pan-y), and a
 *       plain tap changes nothing.
 *   'y' controls (the pitch moon): a touch drags only when it starts ON the handle; anywhere else in the box scrolls.
 * Mouse and pen keep the old behaviour (a press jumps to the pointer and drags).
 */
export type TouchAxis = 'x' | 'y';
export type DragOpts = { touch?: TouchAxis; handle?: string };
export const TOUCH_SLOP = 8;
/** Inline (wins over the designs' `touch-action: none`): vertical swipes on the control scroll the card. */
export const TOUCH_PAN_Y = { touchAction: 'pan-y' } as const;
/** Pure: what a touch that has moved (dx, dy) since it went down on an 'x' control means. */
export function touchIntent(dx: number, dy: number, slop = TOUCH_SLOP): 'wait' | 'drag' | 'scroll' {
  if (Math.hypot(dx, dy) < slop) return 'wait';
  return Math.abs(dx) > Math.abs(dy) ? 'drag' : 'scroll';
}

/** Pointer drag with capture. `move` gets the event and the drag start (client x/y + whatever `start` returned). */
export function useDrag<T>(
  start: (e: RPointerEvent<Element>) => T | null,
  move: (e: RPointerEvent<Element>, from: { x: number; y: number; data: T }) => void,
  end?: () => void,
  opts: DragOpts = {},
) {
  const st = useRef<{ id: number; x: number; y: number; data: T } | null>(null);
  /** A touch on an 'x' control that has not shown its direction yet. */
  const pending = useRef<{ id: number; x: number; y: number } | null>(null);
  const fns = useRef({ start, move, end, opts });
  fns.current = { start, move, end, opts };
  return useMemo(() => {
    const begin = (e: RPointerEvent<Element>, x: number, y: number) => {
      const data = fns.current.start(e);
      if (data === null) return;
      st.current = { id: e.pointerId, x, y, data };
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      e.preventDefault();
      fns.current.move(e, st.current);
    };
    return {
      onPointerDown(e: RPointerEvent<Element>) {
        if (e.button !== 0) return;
        const o = fns.current.opts;
        if (e.pointerType === 'touch' && o.touch === 'y' && o.handle && !(e.target as Element | null)?.closest?.(o.handle)) return; // a scroll
        if (e.pointerType === 'touch' && o.touch === 'x') {
          pending.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
          return;
        }
        begin(e, e.clientX, e.clientY);
      },
      onPointerMove(e: RPointerEvent<Element>) {
        const p = pending.current;
        if (p && p.id === e.pointerId) {
          const intent = touchIntent(e.clientX - p.x, e.clientY - p.y);
          if (intent === 'wait') return;
          pending.current = null;
          if (intent === 'drag') begin(e, p.x, p.y);
          return;
        }
        if (st.current && st.current.id === e.pointerId) fns.current.move(e, st.current);
      },
      onPointerUp(e: RPointerEvent<Element>) {
        if (pending.current?.id === e.pointerId) pending.current = null; // a tap: changes nothing on touch
        if (st.current?.id === e.pointerId) {
          st.current = null;
          fns.current.end?.();
        }
      },
      onPointerCancel() {
        pending.current = null; // the browser took the touch for a scroll
        if (st.current) fns.current.end?.();
        st.current = null;
      },
    };
  }, []);
}

/* ---------- the real filter + EQ response (same filters as the audio, on a silent offline context) ---------- */
let curveFx: ReturnType<typeof createFx> | null = null;
export const logFreqs = (n: number, lo = 20, hi = 20000) => new Float32Array(Array.from({ length: n }, (_, i) => lo * (hi / lo) ** (i / (n - 1))));
export function useResponse(s: Sound, freqs: Float32Array<ArrayBuffer>): Float32Array | null {
  return useMemo(() => {
    if (typeof OfflineAudioContext === 'undefined') return null;
    curveFx ??= createFx(new OfflineAudioContext(1, 128, 48000), { pitch: false });
    curveFx.apply({ ...(s.on ? s : { ...s, eq: s.eq.map(() => 0), lowcut: LOWCUT.min, highcut: HIGHCUT.max }), speed: 1 }, true);
    return curveFx.response(freqs);
  }, [s, freqs]);
}
/** x position 0-1 of a frequency on a 20 Hz - 20 kHz log axis. */
export const xOfHz = (hz: number) => Math.log(hz / 20) / Math.log(1000);
export const hzOfX = (x: number) => 20 * 1000 ** x;

/* ---------- spectrum ---------- */
export type Frame = { bins: Uint8Array<ArrayBuffer>; wave: Float32Array<ArrayBuffer>; hzPerBin: number; t: number; dt: number };

/** Level 0-1 of the spectrum between two frequencies (max of the bins, which reads better than the mean on a log axis). */
export function levelAt(f: Frame, lo: number, hi: number) {
  const a = Math.max(1, Math.floor(lo / f.hzPerBin)), b = Math.min(f.bins.length - 1, Math.max(a, Math.ceil(hi / f.hzPerBin)));
  let m = 0;
  for (let i = a; i <= b; i++) m = Math.max(m, f.bins[i]);
  return m / 255;
}
/** RMS level of the waveform in dBFS (floor -60). */
export function rmsDb(f: Frame) {
  let sum = 0;
  for (let i = 0; i < f.wave.length; i++) sum += f.wave[i] * f.wave[i];
  return Math.max(-60, 10 * Math.log10(sum / f.wave.length + 1e-12));
}

export function reducedMotion(el: Element | null) {
  if (!el) return true;
  if (el.closest("[data-motion='reduced']")) return true;
  if (el.closest("[data-motion='full']")) return false;
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * One requestAnimationFrame loop for a panel: runs only while mounted, playing and motion is allowed; `draw(frame)`
 * paints canvases directly (no React state per frame). Otherwise `draw(null)` paints a calm idle state once, and again
 * whenever `idleKey` changes or the root resizes.
 */
export function useSpectrumLoop(root: RefObject<Element | null>, draw: (f: Frame | null) => void, idleKey: unknown = 0) {
  const playing = usePlaying();
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const live = useRef(false);
  useEffect(() => {
    const el = root.current;
    let raf = 0, last = 0;
    let bins: Uint8Array<ArrayBuffer> | null = null, wave: Float32Array<ArrayBuffer> | null = null;
    const tick = (t: number) => {
      const an = getAnalyser();
      if (!an || reducedMotion(el)) {
        live.current = false;
        drawRef.current(null);
        return;
      }
      // Draw at most ~60 times a second (a 120/240 Hz screen gains nothing from more).
      if (last && t - last < 15) {
        raf = requestAnimationFrame(tick);
        return;
      }
      if (!bins || bins.length !== an.frequencyBinCount) bins = new Uint8Array(an.frequencyBinCount);
      if (!wave || wave.length !== an.fftSize) wave = new Float32Array(an.fftSize);
      an.getByteFrequencyData(bins);
      an.getFloatTimeDomainData(wave);
      const dt = last ? Math.min(0.1, (t - last) / 1000) : 1 / 60;
      last = t;
      drawRef.current({ bins, wave, hzPerBin: an.context.sampleRate / an.fftSize, t: t / 1000, dt });
      raf = requestAnimationFrame(tick);
    };
    if (playing && getAnalyser() && !reducedMotion(el)) {
      live.current = true;
      raf = requestAnimationFrame(tick);
    } else drawRef.current(null);
    const ro = typeof ResizeObserver !== 'undefined' && el ? new ResizeObserver(() => !live.current && drawRef.current(null)) : null;
    if (ro && el) ro.observe(el);
    return () => {
      live.current = false;
      cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [playing, root]);
  useEffect(() => {
    // A running loop repaints next frame anyway; only an idle panel needs this.
    if (!live.current) drawRef.current(null);
  }, [idleKey]);
}

/** Size a canvas to its CSS box at device pixel ratio; returns the 2D context scaled to CSS pixels, or null. */
export function fitCanvas(c: HTMLCanvasElement | null) {
  if (!c) return null;
  const r = c.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return null;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  const g = c.getContext('2d');
  if (!g) return null;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w: r.width, h: r.height };
}
