import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import type { ArtistGroup } from '../kit';
import { Cover } from '../kit';

/**
 * The artist bar as a multi-select (2026-12-11: "i want the artists to scroll horizontally if i hover on it and
 * scroll, also i want to be able to drag scroll it too, clicks should still work ofc. Also i imagine the artists bars
 * as multiselect for the songs list, clicking one shouldnt go to artists page, i should be able to select and unselect").
 *  - mouse wheel over the bar scrolls it sideways (eased); at either end the wheel scrolls the page as usual
 *  - mouse drag scrolls it; a drag of 6 px or more swallows the click that follows, so a drag never toggles a chip
 *  - touch and pen keep the native sideways scroll (with momentum)
 *  - each chip is a toggle (aria-pressed); the order never changes under the mouse; the first chip reads
 *    "All artists" and turns into "Clear 2 artists" once any are chosen
 */
export function ArtistBar({ artists, selected, onToggle, onClear, lead }: { artists: readonly ArtistGroup[]; selected: readonly string[]; onToggle: (key: string) => void; onClear: () => void; lead?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const edges = useDragScroll(ref);
  return (
    <div className="fx-abar-wrap" data-at-start={edges.start || undefined} data-at-end={edges.end || undefined}>
      <div ref={ref} className="fx-abar" role="group" aria-label="Filter by artist (choose any number)">
        {lead}
        <button type="button" className="fx-achip fx-achip-all" aria-pressed={selected.length === 0} onClick={onClear} aria-label={selected.length ? `Clear the artist filter (${selected.length} chosen)` : 'All artists'}>
          {selected.length ? `Clear ${selected.length === 1 ? '1 artist' : `${selected.length} artists`} ×` : 'All artists'}
        </button>
        {artists.map((a) => {
          const on = selected.includes(a.key);
          return (
            <button key={a.key} type="button" className="fx-achip" aria-pressed={on} onClick={() => onToggle(a.key)} title={on ? `Remove ${a.artist}` : `Show ${a.artist}`}>
              <span className="fx-achip-cover">
                <Cover coverId={a.coverId} size={26} label={a.artist} className="rounded-full" />
                <span className="fx-achip-tick" aria-hidden>
                  ✓
                </span>
              </span>
              <span className="fx-achip-name">{a.artist}</span>
              <span className="fx-achip-n">{a.tracks.length}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Wheel-to-sideways (eased) + mouse drag scrolling for a horizontal strip, keeping clicks. Returns which ends are reached. */
export function useDragScroll(ref: RefObject<HTMLElement | null>) {
  const [edges, setEdges] = useState({ start: true, end: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduced = () => document.querySelector('[data-motion="reduced"]') !== null || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const measure = () => {
      const start = el.scrollLeft <= 1, end = el.scrollLeft >= el.scrollWidth - el.clientWidth - 1;
      setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
    };
    let target = el.scrollLeft, raf = 0;
    const ease = () => {
      const d = target - el.scrollLeft;
      if (Math.abs(d) < 0.5) return void (raf = 0);
      el.scrollLeft += d * 0.22;
      raf = requestAnimationFrame(ease);
    };
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return; // pinch-zoom
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      const px = e.deltaMode === 1 ? delta * 32 : e.deltaMode === 2 ? delta * el.clientWidth : delta;
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 0) return;
      const from = raf ? target : el.scrollLeft;
      // At an end, let the page have the wheel (no trapped scrolling).
      if ((px < 0 && from <= 0) || (px > 0 && from >= max)) return;
      e.preventDefault();
      target = Math.max(0, Math.min(max, from + px));
      if (reduced()) el.scrollLeft = target;
      else if (!raf) raf = requestAnimationFrame(ease);
    };
    let down: { x: number; left: number; id: number } | null = null;
    let dragged = false;
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      down = { x: e.clientX, left: el.scrollLeft, id: e.pointerId };
      dragged = false;
    };
    const onMove = (e: PointerEvent) => {
      if (!down || e.pointerId !== down.id) return;
      const dx = e.clientX - down.x;
      if (!dragged && Math.abs(dx) >= 6) {
        dragged = true;
        el.setPointerCapture(e.pointerId);
        el.dataset.dragging = '';
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (dragged) el.scrollLeft = target = down.left - dx;
    };
    const onUp = (e: PointerEvent) => {
      if (!down || e.pointerId !== down.id) return;
      down = null;
      delete el.dataset.dragging;
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    };
    // A drag ends with a click on whatever chip is under the mouse: swallow exactly that one.
    const onClick = (e: MouseEvent) => {
      if (!dragged) return;
      dragged = false;
      e.preventDefault();
      e.stopPropagation();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('click', onClick, true);
    el.addEventListener('scroll', measure, { passive: true });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('click', onClick, true);
      el.removeEventListener('scroll', measure);
    };
  }, [ref]);
  return edges;
}

/**
 * M14 filter leftovers (2026-12-19): on short phone screens the artist bar (and the strips under it) scroll away with
 * the song list (ProtoA3 hands them to SongList's `head`). The switch is `phoneFit.artistBarScrolls` (src/app/phoneFit.ts),
 * which sets `abar-away` on <html>; the screen test is a media query so turning the phone or resizing follows it.
 */
export const BAR_AWAY_QUERY = '(max-height: 699.98px) and (max-width: 767.98px)';
export function barScrollsAway(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): boolean {
  if (!doc || !doc.documentElement.classList.contains('abar-away')) return false;
  const mm = doc.defaultView?.matchMedia;
  return typeof mm === 'function' && mm.call(doc.defaultView, BAR_AWAY_QUERY).matches;
}
const subscribeAway = (cb: () => void) => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const mq = window.matchMedia(BAR_AWAY_QUERY);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
};
export function useBarScrollsAway(): boolean {
  return useSyncExternalStore(subscribeAway, () => barScrollsAway(), () => false);
}
