import { useEffect, useRef, useState } from 'react';
import { usePlayer } from '@/player/player';
import { clock } from './sections';

/** The time under a pointer at `x`. The plain line is a range input: its ends lie half a thumb inside its box. */
export function timeAt(x: number, line: { left: number; width: number }, dur: number, inset = 0): number {
  const w = line.width - 2 * inset;
  return w > 0 ? Math.min(Math.max((x - line.left - inset) / w, 0), 1) * dur : 0;
}

/**
 * The song's time, riding under the progress line with the playhead; the length stands at the line's end. Over the line
 * it shows the time where the pointer is. It listens on the bar, so it serves both the painted sections and the plain
 * line, and takes no press itself.
 */
export function LineTime() {
  const p = usePlayer();
  const me = useRef<HTMLDivElement>(null);
  const dur = p.duration || (p.track ? p.track.durationMs / 1000 : 0);
  const [aim, setAim] = useState<{ time: number; touch: boolean } | null>(null);
  const length = useRef(dur);
  length.current = dur;
  useEffect(() => {
    const bar = me.current?.parentElement;
    if (!bar) return;
    const over = (e: PointerEvent) => {
      const line = e.target instanceof Element ? e.target.closest('.sx-a, .px-seek') : null;
      if (!line || !bar.contains(line) || !(line.matches('.sx-a') || line.closest('.pb-seek'))) return setAim(null);
      // (a finger that only rests near the line has pressed nothing)
      setAim({ time: timeAt(e.clientX, line.getBoundingClientRect(), length.current, line.matches('.sx-a') ? 0 : e.pointerType === 'touch' ? 8 : 6), touch: e.pointerType === 'touch' });
    };
    const away = () => setAim(null);
    const lift = (e: PointerEvent) => e.pointerType !== 'mouse' && away();
    const on = [['pointermove', over], ['pointerdown', over], ['pointerup', lift], ['pointercancel', away], ['pointerleave', away]] as const;
    on.forEach(([k, f]) => bar.addEventListener(k, f));
    return () => on.forEach(([k, f]) => bar.removeEventListener(k, f));
  }, []);
  const time = Math.min(aim?.time ?? p.position, dur), at = dur ? time / dur : 0;
  const room = (1 - at) * (me.current?.clientWidth ?? 1000);
  return (
    <div ref={me} className="lt" aria-hidden>
      {dur > 0 && (
        <>
          <span className={`lt-now${aim ? ' is-aim' : ''}${aim?.touch ? ' is-touch' : ''}`} style={{ left: `clamp(24px, ${at * 100}%, calc(100% - 24px))` }}>
            {clock(time)}
          </span>
          {room > 76 && <span className="lt-end">{clock(dur)}</span>}
        </>
      )}
    </div>
  );
}
