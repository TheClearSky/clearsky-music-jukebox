import { useEffect, useRef, useState } from 'react';
import { playerStore } from '@/player/player';
import { lineAt, type LyricLine } from './lrc';

/**
 * A smooth song time for lyrics. The player's position arrives ~4x a second (audio `timeupdate`, the demo clock's
 * 250 ms tick); lyrics need better than that, so between updates the time runs on from the last one at the observed
 * rate (follows Sound-panel speed changes), never more than 0.5 s past it. Seeking jumps at once.
 */
let base = { pos: 0, at: 0, playing: false, rate: 1, track: null as unknown };
playerStore.subscribe(() => {
  const s = playerStore.get();
  const now = performance.now();
  if (s.position === base.pos && s.playing === base.playing && s.track === base.track) return;
  const dt = (now - base.at) / 1000;
  const dp = s.position - base.pos;
  // A normal step forward refines the rate estimate; a seek or a pause does not.
  const rate = base.playing && s.playing && s.track === base.track && dt > 0.1 && dt < 2 && dp > 0 ? Math.min(1.6, Math.max(0.5, dp / dt)) : base.rate;
  base = { pos: s.position, at: now, playing: s.playing, rate: base.rate * 0.7 + rate * 0.3, track: s.track };
});

export function songTime(): number {
  if (!base.playing) return base.pos;
  return base.pos + Math.min(0.5, ((performance.now() - base.at) / 1000) * base.rate);
}

/** Runs `fn(time)` every animation frame while mounted (paused in hidden tabs by the browser). */
export function useFrame(fn: (t: number) => void, active = true) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!active) return;
    let id = 0;
    const tick = () => {
      ref.current(songTime());
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [active]);
}

/** The index of the playing line; re-renders only when it changes. */
export function useActiveLine(lines: readonly LyricLine[] | null): number {
  const [i, setI] = useState(() => (lines ? lineAt(lines, songTime()) : -1));
  useFrame(
    (t) => {
      if (!lines) return;
      const n = lineAt(lines, t + 0.05); // a hair early reads as on time
      setI((cur) => (cur === n ? cur : n));
    },
    Boolean(lines),
  );
  return i;
}
