import { useCallback, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import './dragRows.css';

/**
 * Songs that are dragged into another order (the Queue card). The picked-up row follows the pointer, the others make room
 * with a small spring, and a ghost of the row
 * lies where it would land.
 *
 *   <ol ref={drag.ref}>                         everything in one list, so a song can be dragged from part to part
 *     <li data-fixed data-key="...">heading     stays where it is in the order (nothing goes above the first one)
 *     <li data-drag="key"> <Grip/> ...          a row
 *
 * Mouse: the grip or the row itself. Finger: the grip at once, the row after a short hold (so the list still scrolls).
 * Keys: Up and Down on the grip. Escape, or a cancelled touch, puts the row back.
 */
const HOLD_MS = 320;
const SLOP = 6;
const EDGE = 52;
const SETTLE = { duration: 210, easing: 'cubic-bezier(.2, 1.25, .35, 1)' };

export type Box = { top: number; h: number };
/** Where the picked-up box `i` goes when its top is at `y`: its place among the others (at least `min`), the shift of each
 *  box and the top of the gap. */
export function layout(boxes: readonly Box[], i: number, y: number, min = 0): { to: number; shift: number[]; gap: number } {
  const me = boxes[i];
  const rest = boxes.map((b, k) => ({ k, h: b.h, top: b.top - (k > i ? me.h : 0) })).filter((b) => b.k !== i);
  const to = Math.max(min, rest.filter((b) => b.top + b.h / 2 < y).length);
  const shift = boxes.map(() => 0);
  rest.forEach((b, at) => (shift[b.k] = b.top + (at >= to ? me.h : 0) - boxes[b.k].top));
  const next = rest[to];
  const last = rest[to - 1];
  return { to, shift, gap: next ? next.top : last ? last.top + last.h : me.top };
}
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const out = list.filter((_, k) => k !== from);
  out.splice(to, 0, list[from]);
  return out;
}

const still = () => document.documentElement.dataset.motion === 'reduced' || !!document.querySelector('[data-motion="reduced"]') || matchMedia('(prefers-reduced-motion: reduce)').matches;
const keyOf = (el: Element) => (el as HTMLElement).dataset.drag ?? (el as HTMLElement).dataset.key ?? '';
const kidsOf = (ol: HTMLElement) => ([...ol.children] as HTMLElement[]).filter((el) => !el.classList.contains('dr-ghost') && !el.classList.contains('is-ghost'));
function fadeAway(el: HTMLElement, ol: HTMLElement, top: number) {
  el.classList.add('is-ghost');
  el.setAttribute('aria-hidden', 'true');
  el.inert = true;
  for (const k of ['drag', 'key']) delete el.dataset[k];
  Object.assign(el.style, { position: 'absolute', top: `${top}px`, left: '0', right: '0' });
  ol.appendChild(el);
  const end = () => el.remove();
  el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 170, fill: 'forwards' }).finished.then(end, end);
}
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  return null;
}

/** What was just let go: its row, and whether every row already stands in its new place. */
type Drop = { key: string; all: boolean } | null;
type Opts = {
  /** The new order (all keys, headings too) after `key` was moved. Runs inside flushSync: the rows are drawn at once. */
  onMove: (order: string[], key: string) => void;
  /** False: nothing moves, and a press on a grip says why (`denied`). */
  can?: () => boolean;
  denied?: (key: string) => void;
  /** The rows that go along with this one (itself included): several chosen songs. */
  group?: (key: string) => readonly string[];
};

export function useDragRows(opts: Opts) {
  const o = useRef(opts);
  o.current = opts;
  const list = useRef<HTMLOListElement | null>(null);
  const undo = useRef<(() => void) | null>(null);
  const live = useRef(false);
  const held = useRef<unknown>(null);
  const focus = useRef<string | null>(null);
  const quiet = useRef<Drop>(null);
  const was = useRef<{ keys: string; tops: Map<string, number>; els: Map<string, HTMLElement>; h: number }>({ keys: '', tops: new Map(), els: new Map(), h: 0 });

  // (the same function on every drawing: a new one would let go of the list, and of a row in the hand)
  const ref = useCallback((el: HTMLOListElement | null) => {
    undo.current?.();
    list.current = el;
    undo.current = el ? attach(el, o, live, focus, quiet) : null;
  }, []);

  // Another order than before (a key, another device, the song changed): the rows glide to their new places.
  useLayoutEffect(() => {
    const ol = list.current;
    if (!ol || live.current) return;
    const kids = kidsOf(ol);
    const keys = kids.map(keyOf).join('\n');
    const tops = new Map(kids.map((el) => [keyOf(el), el.offsetTop]));
    const old = was.current;
    was.current = { keys, tops, els: new Map(kids.map((el) => [keyOf(el), el])), h: ol.offsetHeight };
    if (focus.current !== null) {
      const row = kids.find((el) => keyOf(el) === focus.current);
      focus.current = null;
      row?.querySelector<HTMLElement>('.dr-grip')?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'nearest' });
    }
    const drop = quiet.current;
    quiet.current = null;
    if (!old.keys || old.keys === keys) return;
    ol.classList.add('is-settled'); // (a row put elsewhere in the page would play its entrance again)
    if (drop?.all || still()) return;
    for (const el of kids) {
      if (keyOf(el) === drop?.key) continue; // (it lies where it was let go)
      const from = old.tops.get(keyOf(el));
      if (from === undefined) el.animate([{ opacity: 0 }, { opacity: 1 }], 220);
      else if (from !== el.offsetTop) el.animate([{ transform: `translateY(${from - el.offsetTop}px)` }, { transform: 'none' }], SETTLE);
    }
    // A row that went fades where it was, and what stands under the list moves along with the rows.
    for (const [key, el] of old.els) if (!tops.has(key) && !el.isConnected) fadeAway(el, ol, old.tops.get(key) ?? 0);
    const d = old.h - ol.offsetHeight;
    if (d && Math.abs(d) < 400) ol.animate([{ marginBottom: `${d}px` }, { marginBottom: '0px' }], { duration: SETTLE.duration, easing: 'ease-out' });
  });

  return {
    ref,
    /** What to draw: `now`, or what was drawn when the drag began, as long as it lasts. */
    hold<T>(now: T): T {
      if (!live.current) held.current = now;
      return held.current as T;
    },
  };
}

function attach(ol: HTMLOListElement, o: { current: Opts }, live: { current: boolean }, focus: { current: string | null }, quiet: { current: Drop }): () => void {
  let stop: (() => void) | null = null; // the press or drag that is going on

  const down = (e: PointerEvent) => {
    if (e.button !== 0 || stop || live.current) return;
    const at = e.target as HTMLElement;
    const row = at.closest<HTMLElement>('[data-drag]');
    if (!row || row.parentElement !== ol) return;
    const grip = !!at.closest('.dr-grip');
    if (!grip && at.closest('.px-ibtn')) return;
    if (o.current.can && !o.current.can()) return void (grip && o.current.denied?.(keyOf(row)));
    const { clientX: x0, clientY: y0, pointerId: id } = e;
    const touch = e.pointerType !== 'mouse';
    let y = y0;
    let drag: ReturnType<typeof begin> | null = null;
    const start = () => (clearTimeout(timer), (drag ??= begin(ol, row, y0, () => y, touch, new Set(o.current.group?.(keyOf(row)) ?? []))), (live.current = true));
    const timer = touch && !grip ? setTimeout(start, HOLD_MS) : undefined;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      y = ev.clientY;
      if (drag) return drag.update();
      const far = Math.hypot(ev.clientX - x0, ev.clientY - y0) > SLOP;
      if (touch && !grip) return void (far && end(false)); // (it scrolls the list)
      if (far || (touch && grip)) start();
    };
    const up = (ev: PointerEvent) => ev.pointerId === id && end(true);
    const lost = (ev: PointerEvent) => ev.pointerId === id && end(false);
    const key = (ev: KeyboardEvent) => ev.key === 'Escape' && drag && (ev.preventDefault(), ev.stopImmediatePropagation(), end(false));
    const hush = (ev: Event) => drag && ev.preventDefault(); // no scrolling, no menu, no selection while a row is held
    const blur = () => end(false);
    const end = (drop: boolean) => {
      if (stop !== clean) return;
      clean();
      const d = drag;
      if (!d) return;
      // The click this press would still make must not play the song.
      const eat = (ev: Event) => (ev.preventDefault(), ev.stopPropagation());
      window.addEventListener('click', eat, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', eat, true), 60);
      void d.finish(drop).then((order) => {
        live.current = false;
        if (order && ol.isConnected) {
          quiet.current = { key: keyOf(row), all: !d.mates };
          flushSync(() => o.current.onMove(order, keyOf(row)));
        }
        d.clear();
      });
    };
    const clean = () => {
      stop = null;
      clearTimeout(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', lost);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', blur);
      for (const t of ['touchmove', 'contextmenu', 'selectstart'] as const) window.removeEventListener(t, hush, true);
    };
    stop = clean;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', lost);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', blur);
    for (const t of ['touchmove', 'contextmenu', 'selectstart'] as const) window.addEventListener(t, hush, { capture: true, passive: false });
  };
  const noNative = (e: Event) => e.preventDefault(); // (the browser's own picture dragging)
  const keys = (e: KeyboardEvent) => {
    const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    const row = (e.target as HTMLElement).closest('.dr-grip')?.closest<HTMLElement>('[data-drag]');
    if (!by || !row || live.current) return;
    e.preventDefault();
    e.stopPropagation();
    if (o.current.can && !o.current.can()) return o.current.denied?.(keyOf(row));
    const kids = kidsOf(ol);
    const from = kids.indexOf(row);
    const to = from + by;
    if (to < firstPlace(kids) || to >= kids.length) return;
    focus.current = keyOf(row);
    o.current.onMove(moved(kids.map(keyOf), from, to), keyOf(row));
  };
  ol.addEventListener('pointerdown', down);
  ol.addEventListener('dragstart', noNative);
  ol.addEventListener('keydown', keys);
  return () => {
    stop?.();
    live.current = false;
    ol.removeEventListener('pointerdown', down);
    ol.removeEventListener('dragstart', noNative);
    ol.removeEventListener('keydown', keys);
  };
}
/** Nothing goes above a heading that opens the list. */
const firstPlace = (kids: readonly HTMLElement[]) => (kids[0]?.dataset.fixed !== undefined ? 1 : 0);

function begin(ol: HTMLElement, row: HTMLElement, y0: number, y: () => number, touch: boolean, group: ReadonlySet<string>) {
  const kids = kidsOf(ol);
  const mates = kids.filter((el) => el !== row && group.has(keyOf(el)));
  const i = kids.indexOf(row);
  const boxes = kids.map((el) => ({ top: el.offsetTop, h: el.offsetHeight }));
  const min = firstPlace(kids);
  const lo = min ? boxes[0].top + boxes[0].h : 0;
  const hi = Math.max(lo, boxes[boxes.length - 1].top + boxes[boxes.length - 1].h - boxes[i].h);
  const box = scrollerOf(ol);
  const scroll0 = box?.scrollTop ?? 0;
  // (the picker draws the app scaled: pointer pixels are not always the list's own)
  const scale = ol.getBoundingClientRect().width / ol.offsetWidth || 1;
  const ghost = row.cloneNode(true) as HTMLElement;
  ghost.className += ' dr-ghost';
  ghost.removeAttribute('data-drag');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  ghost.style.transform = `translateY(${boxes[i].top}px)`;
  ol.appendChild(ghost);
  void ghost.offsetWidth; // (it starts here, not at the top of the list)
  ol.classList.add('is-dragging', 'is-settled');
  row.classList.add('is-held');
  for (const el of mates) el.classList.add('is-mate');
  if (mates.length) row.dataset.n = `${mates.length + 1} songs`;
  if (touch) navigator.vibrate?.(10);

  let to = i;
  let gap = boxes[i].top;
  let on = true;
  const update = () => {
    if (!on) return;
    const top = Math.max(lo - 8, Math.min(hi + 8, boxes[i].top + (y() - y0) / scale + ((box?.scrollTop ?? 0) - scroll0)));
    row.style.transform = `translate3d(0, ${top - boxes[i].top}px, 0)`;
    const l = layout(boxes, i, top, min);
    if (l.to === to) return;
    ({ to, gap } = l);
    kids.forEach((el, k) => k !== i && (el.style.transform = l.shift[k] ? `translateY(${l.shift[k]}px)` : ''));
    ghost.style.transform = `translateY(${gap}px)`;
  };
  // Near the edge the list moves along, the faster the nearer.
  let raf = 0;
  const roll = () => {
    raf = requestAnimationFrame(roll);
    if (!box) return;
    const r = box.getBoundingClientRect();
    const over = Math.max(0, r.top + EDGE - y()) * -1 || Math.max(0, y() - (r.bottom - EDGE));
    if (!over) return;
    const was = box.scrollTop;
    box.scrollTop += Math.sign(over) * Math.min(16, 2 + Math.abs(over) / 5);
    if (box.scrollTop !== was) update();
  };
  raf = requestAnimationFrame(roll);
  update();

  return {
    update,
    mates: mates.length,
    /** The row settles into the gap (or back where it was); the new order, null when nothing changed. */
    async finish(drop: boolean): Promise<string[] | null> {
      on = false;
      cancelAnimationFrame(raf);
      if (!drop) {
        [to, gap] = [i, boxes[i].top];
        kids.forEach((el, k) => k !== i && (el.style.transform = ''));
        ghost.style.transform = `translateY(${gap}px)`;
      }
      const from = row.style.transform || 'none';
      row.style.transform = `translate3d(0, ${gap - boxes[i].top}px, 0)`;
      row.classList.add('is-landing');
      if (!still()) await Promise.race([row.animate([{ transform: from }, { transform: row.style.transform }], SETTLE).finished.catch(() => {}), new Promise((r) => setTimeout(r, 400))]);
      return to === i && !(drop && mates.length) ? null : moved(kids.map(keyOf), i, to);
    },
    /** In the same frame as the new order: no transitions, everything stands where it was seen last. */
    clear() {
      ghost.remove();
      ol.classList.add('is-cut');
      ol.classList.remove('is-dragging');
      row.classList.remove('is-held', 'is-landing');
      delete row.dataset.n;
      for (const el of mates) el.classList.remove('is-mate');
      for (const el of kids) el.style.transform = '';
      void ol.offsetWidth;
      ol.classList.remove('is-cut');
    },
  };
}
