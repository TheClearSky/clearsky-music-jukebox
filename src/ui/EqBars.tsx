import { useLayoutEffect, useRef } from 'react';
import { getStageAnalyser } from '@/player/player';
import { reducedMotion } from '@/prefs/prefs';

/**
 * The three little bars of the playing song: bass, middle and treble of what is heard right now, each against its own last
 * seconds, all lower while the music is quiet. Taken before the volume, so a low volume still moves them. Where this
 * device makes no sound (the music plays on another one) they keep the plain animation of the style sheet.
 */
const BANDS = [[40, 160], [300, 2500], [4000, 12000]] as const;
/** Least height, as a share of the full one. */
const LEAST = 0.22;
/** Under this (dB) there is nothing to hear. */
const SILENT = -85;
export type EqState = { lo: number[]; hi: number[]; h: number[]; top: number };
export const eqStart = (): EqState => ({ lo: [], hi: [], h: [LEAST, LEAST, LEAST], top: -200 });

/** One step: `db` = how loud each band is now, `dt` = seconds since the last one. The three heights, 0..1. */
export function eqStep(s: EqState, db: readonly number[], dt: number): number[] {
  const all = Math.max(...db);
  s.top = Math.max(all, s.top - dt); // (the song's loud level: forgotten at 1 dB a second)
  const loud = Math.max(0.45, Math.min(1, 1 - (s.top - all - 3) / 25));
  db.forEach((v, i) => {
    s.hi[i] = Math.max(v, (s.hi[i] ?? v) - 3 * dt);
    s.lo[i] = Math.min(v, (s.lo[i] ?? v - 10) + 5 * dt);
    const want = v <= SILENT ? LEAST : LEAST + (1 - LEAST) * loud * Math.max(0, Math.min(1, (v - s.lo[i]) / Math.max(8, s.hi[i] - s.lo[i])));
    // Up at once, down in about a fifth of a second: a hit is seen as a hit.
    s.h[i] = want > s.h[i] ? want + (s.h[i] - want) * Math.exp(-dt / 0.02) : want + (s.h[i] - want) * Math.exp(-dt / 0.14);
  });
  return s.h;
}

// One loop for all bars on the screen; it runs only while there are any.
const shown = new Set<HTMLElement>();
let raf = 0, last = 0, state = eqStart(), buf = new Float32Array(0);
function rest(el: HTMLElement) {
  el.classList.remove('is-live');
  for (const b of el.children) (b as HTMLElement).style.transform = '';
}
function step(now: number) {
  raf = shown.size ? requestAnimationFrame(step) : 0;
  if (now - last < 30) return;
  const dt = Math.min(0.2, (now - last) / 1000), an = getStageAnalyser();
  last = now;
  if (!an) return;
  if (buf.length !== an.frequencyBinCount) buf = new Float32Array(an.frequencyBinCount);
  an.getFloatFrequencyData(buf);
  const hz = an.context.sampleRate / an.fftSize;
  const db = BANDS.map(([a, b]) => {
    let p = 0;
    for (let k = Math.max(1, Math.round(a / hz)); k <= Math.min(buf.length - 1, Math.round(b / hz)); k++) p += 10 ** (buf[k] / 10);
    return Math.max(-120, 10 * Math.log10(p + 1e-12));
  });
  const heard = db.some((v) => v > SILENT), h = eqStep(state, db, dt);
  for (const el of shown) {
    if (heard) el.classList.add('is-live');
    if (el.classList.contains('is-live')) h.forEach((v, i) => ((el.children[i] as HTMLElement).style.transform = `scaleY(${v.toFixed(3)})`));
  }
}

export function EqBars({ playing, label }: { playing: boolean; label?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !playing || reducedMotion()) return;
    if (!shown.size) state = eqStart();
    shown.add(el);
    if (!raf) (last = performance.now()), (raf = requestAnimationFrame(step));
    return () => {
      shown.delete(el);
      rest(el);
    };
  }, [playing]);
  return (
    <span ref={ref} className={`px-eq${playing ? '' : ' is-still'}`} {...(label ? { 'aria-label': label } : { 'aria-hidden': true })}>
      <i />
      <i />
      <i />
    </span>
  );
}
