import { useEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';

/**
 * Dragging a row of a VirtualList to another place: the same hand as the queue card's (proto/dragRows.ts), for rows of
 * one height of which only the ones in view exist. Mouse: the grip or the row. Finger: the grip, or the row after a
 * short hold. Keys: Up and Down on the grip. Escape puts it back.
 */
export type ListDrag = { onMove: (from: number, to: number) => void; /** Not now: the reason is said on a press of a grip. */ no?: () => void };
export type Held = { from: number; to: number } | null;
const HOLD_MS = 320;
const SLOP = 6;
const EDGE = 60;

/** Where a row's top edge at `top` puts it among `n` rows. */
export const placeAt = (top: number, rowHeight: number, n: number) => Math.max(0, Math.min(n - 1, Math.round(top / rowHeight)));
/** How far row `i` stands aside while `from` hangs over `to`. */
export const asideBy = (i: number, h: Held, rowHeight: number) => (!h || i === h.from ? 0 : i > h.from && i <= h.to ? -rowHeight : i < h.from && i >= h.to ? rowHeight : 0);

export function useListDrag(scroller: RefObject<HTMLDivElement | null>, body: RefObject<HTMLDivElement | null>, n: number, rowHeight: number, drag: ListDrag | undefined): Held {
  const [held, setHeld] = useState<Held>(null);
  const o = useRef({ n, drag });
  o.current = { n, drag };
  const on = !!drag;
  useEffect(() => {
    const el = body.current;
    const box = scroller.current;
    if (!el || !box || !on) return;
    let stop: (() => void) | null = null;
    let landing = false;
    const still = () => !!document.querySelector('[data-motion="reduced"]') || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const rowAt = (t: EventTarget | null) => (t as HTMLElement).closest<HTMLElement>('[data-i]');

    const down = (e: PointerEvent) => {
      if (e.button !== 0 || stop || landing) return;
      const at = e.target as HTMLElement;
      const row = rowAt(at);
      if (!row) return;
      const grip = !!at.closest('.dr-grip');
      if (!grip && at.closest('button, a, input')) return;
      if (o.current.drag?.no) return void (grip && o.current.drag.no());
      const from = Number(row.dataset.i);
      const { clientX: x0, clientY: y0, pointerId: id } = e;
      const touch = e.pointerType !== 'mouse';
      const scale = el.getBoundingClientRect().width / el.offsetWidth || 1;
      const scroll0 = box.scrollTop;
      let y = y0;
      let to = from;
      let live = false;
      let raf = 0;
      const mine = () => el.querySelector<HTMLElement>(`[data-i="${from}"]`);
      const draw = () => {
        const top = Math.max(-8, Math.min((o.current.n - 1) * rowHeight + 8, from * rowHeight + (y - y0) / scale + box.scrollTop - scroll0));
        const m = mine();
        if (m) m.style.transform = `translate3d(0, ${top - from * rowHeight}px, 0)`;
        const next = placeAt(top, rowHeight, o.current.n);
        if (next !== to) ((to = next), setHeld({ from, to }));
      };
      const roll = () => {
        raf = requestAnimationFrame(roll);
        const r = box.getBoundingClientRect();
        const over = y < r.top + EDGE ? y - r.top - EDGE : y > r.bottom - EDGE ? y - r.bottom + EDGE : 0;
        if (!over) return;
        box.scrollTop += Math.sign(over) * Math.min(22, 2 + Math.abs(over) / 4);
        draw();
      };
      const start = () => {
        clearTimeout(timer);
        if (live) return;
        live = true;
        if (touch) navigator.vibrate?.(10);
        flushSync(() => setHeld({ from, to }));
        raf = requestAnimationFrame(roll);
        draw();
      };
      const timer = touch && !grip ? setTimeout(start, HOLD_MS) : undefined;
      const move = (ev: PointerEvent) => {
        if (ev.pointerId !== id) return;
        y = ev.clientY;
        if (live) return draw();
        const far = Math.hypot(ev.clientX - x0, ev.clientY - y0) > SLOP;
        if (touch && !grip) return void (far && end(false)); // (it scrolls the list)
        if (far || (touch && grip)) start();
      };
      const up = (ev: PointerEvent) => ev.pointerId === id && end(true);
      const lost = (ev: PointerEvent) => ev.pointerId === id && end(false);
      const key = (ev: KeyboardEvent) => ev.key === 'Escape' && live && (ev.preventDefault(), ev.stopImmediatePropagation(), end(false));
      const hush = (ev: Event) => live && ev.preventDefault();
      const blur = () => end(false);
      const clean = () => {
        stop = null;
        clearTimeout(timer);
        cancelAnimationFrame(raf);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', lost);
        window.removeEventListener('keydown', key, true);
        window.removeEventListener('blur', blur);
        for (const t of ['touchmove', 'contextmenu', 'selectstart'] as const) window.removeEventListener(t, hush, true);
      };
      const end = (drop: boolean) => {
        if (stop !== clean) return;
        clean();
        if (!live) return;
        const eat = (ev: Event) => (ev.preventDefault(), ev.stopPropagation()); // (the click of this press must not play the song)
        window.addEventListener('click', eat, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', eat, true), 60);
        const goal = drop ? to : from;
        const m = mine();
        const was = m?.style.transform ?? 'none';
        const last = `translate3d(0, ${(goal - from) * rowHeight}px, 0)`;
        if (!drop) setHeld({ from, to: from });
        if (m) m.style.transform = last;
        landing = true;
        const done = () => {
          landing = false;
          if (m) m.style.transform = '';
          flushSync(() => {
            setHeld(null);
            if (goal !== from) o.current.drag?.onMove(from, goal);
          });
        };
        if (!m || still()) return done();
        void Promise.race([m.animate([{ transform: was }, { transform: last }], { duration: 200, easing: 'cubic-bezier(.2, 1.25, .35, 1)' }).finished.catch(() => {}), new Promise((r) => setTimeout(r, 400))]).then(done);
      };
      stop = clean;
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', lost);
      window.addEventListener('keydown', key, true);
      window.addEventListener('blur', blur);
      for (const t of ['touchmove', 'contextmenu', 'selectstart'] as const) window.addEventListener(t, hush, { capture: true, passive: false });
    };
    const keys = (e: KeyboardEvent) => {
      const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
      const row = (e.target as HTMLElement).closest('.dr-grip') && rowAt(e.target);
      if (!by || !row) return;
      e.preventDefault();
      e.stopPropagation();
      if (o.current.drag?.no) return o.current.drag.no();
      const from = Number(row.dataset.i);
      const to = from + by;
      if (to < 0 || to >= o.current.n) return;
      flushSync(() => o.current.drag?.onMove(from, to));
      el.querySelector<HTMLElement>(`[data-i="${to}"] .dr-grip`)?.focus({ preventScroll: true });
      el.querySelector(`[data-i="${to}"]`)?.scrollIntoView({ block: 'nearest' });
    };
    const noNative = (e: Event) => e.preventDefault();
    el.addEventListener('pointerdown', down);
    el.addEventListener('keydown', keys);
    el.addEventListener('dragstart', noNative);
    return () => {
      stop?.();
      setHeld(null);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('keydown', keys);
      el.removeEventListener('dragstart', noNative);
    };
  }, [on, rowHeight]); // eslint-disable-line react-hooks/exhaustive-deps
  return held;
}
