import { useRefusal } from '@/together/may';
import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { usePrefs } from '@/prefs/prefs';
import { SECTION_STYLE, clock, jumpLabel, progressIn, sectionAt, sectionName, type SectionKind } from './sections';
import { jump, useSongSections } from './useSongSections';
import './sections.css';

export const pct = (x: number, dur: number) => `${(100 * Math.min(Math.max(x, 0), dur)) / dur}%`;
export const fill = (k: SectionKind) => SECTION_STYLE[k].fill;
export const vars = (k: SectionKind, extra: Record<string, string | number> = {}) => ({ ['--sx-fill' as string]: fill(k), ['--sx-tile' as string]: SECTION_STYLE[k].tile, ...extra }) as CSSProperties;

/** The element's width, following resizes. A callback ref: the element may appear only once the sections are ready. */
export function useWidth<T extends HTMLElement>(): [T | null, (el: T | null) => void, number] {
  const [el, setEl] = useState<T | null>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [el, setEl, w];
}

/**
 * The painted seek ribbon: the progress ribbon itself is painted in the song's sections. Tap a segment to jump to its
 * start, drag to scrub. Keyboard: Tab through the segments (Enter jumps); the normal seek slider stays underneath for
 * the arrow keys.
 */
export function RibbonA({ reveal }: { reveal?: boolean } = {}) {
  const { status, secs, t, dur } = useSongSections();
  const [box, ref, w] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<{ x: number; time: number; drag: boolean } | null>(null);
  const press = useRef<{ x0: number; moved: boolean } | null>(null);
  const { seekSections } = usePrefs();
  const no = useRefusal()('seek');
  // "the setting to turn it off doesnt work" (the picker boards ignored it): the ribbon itself obeys it.
  if (!seekSections || status !== 'ready' || !dur) return null;
  const timeAt = (clientX: number) => {
    // "seek ... shows a bit on the left of where im clicking". The picker draws the app SCALED, so screen
    // pixels (getBoundingClientRect) and layout pixels (left: …px) differ: work in a 0..1 fraction, place in layout px.
    const r = box!.getBoundingClientRect();
    const f = r.width ? Math.min(Math.max((clientX - r.left) / r.width, 0), 1) : 0;
    return { x: f * box!.clientWidth, time: f * dur };
  };
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    press.current = { x0: e.clientX, moved: false };
    setTip({ ...timeAt(e.clientX), drag: false });
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = press.current;
    if (p && Math.abs(e.clientX - p.x0) > 6) p.moved = true;
    if (p || e.pointerType === 'mouse') setTip({ ...timeAt(e.clientX), drag: !!p?.moved });
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = press.current;
    press.current = null;
    if (!p) return;
    const { time } = timeAt(e.clientX);
    if (p.moved) jump(time);
    else jump(sectionAt(secs, time)!.start);
    setTip(e.pointerType === 'mouse' ? { ...timeAt(e.clientX), drag: false } : null);
  };
  const tipSec = tip ? sectionAt(secs, tip.time) : null;
  return (
    <div
      ref={ref}
      className={`sx-a ${reveal ? 'is-reveal' : ''}${no ? ' is-dim' : ''}`}
      title={no}
      role="group"
      aria-label="Song sections: tap one to jump to its start, drag to seek"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => ((press.current = null), setTip(null))}
      onPointerLeave={(e) => e.pointerType === 'mouse' && !press.current && setTip(null)}
    >
      {secs.map((s) => {
        const p = progressIn(s, t);
        return (
          <button
            key={s.i}
            type="button"
            className="sx-a-seg"
            data-on={(tipSec === s && !tip?.drag) || undefined}
            style={{ left: pct(s.start, dur), width: pct(s.end - s.start, dur), ...vars(s.label, { '--p': `${p * 100}%`, '--sx-i': Math.round((s.start / dur) * 700) }) }}
            aria-label={jumpLabel(sectionName(s), s.start)}
            aria-current={p > 0 && p < 1 ? 'true' : undefined}
            onClick={(e) => e.detail === 0 && jump(s.start)}
          >
            <span className="sx-a-paint" />
          </button>
        );
      })}
      {secs.filter((s) => s.label === 'drop').map((s) => (
        <span key={`d${s.i}`} className="sx-a-drop" style={{ left: pct(s.start, dur) }} aria-hidden />
      ))}
      {tip?.drag && w > 0 && (
        <>
          <span className="sx-a-wash" style={{ left: Math.min(tip.x, (t / dur) * w), width: Math.abs(tip.x - (t / dur) * w) }} aria-hidden />
          <span className="sx-a-ghost" style={{ left: tip.x }} aria-hidden />
        </>
      )}
      <span className="sx-a-head" style={{ left: pct(t, dur) }} aria-hidden />
      {tip && tipSec && (
        <span className="sx-a-tip" style={{ left: Math.min(Math.max(tip.x, 70), Math.max(70, w - 70)) }} aria-hidden>
          <i style={{ background: fill(tipSec.label) }} />
          {tip.drag ? `${clock(tip.time)} · ${sectionName(tipSec)}` : `${sectionName(tipSec)} · ${clock(tipSec.start)}`}
        </span>
      )}
    </div>
  );
}
