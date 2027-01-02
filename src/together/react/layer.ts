import type { Seen } from './limits';
import { createScene, type Change, type Stamp } from './scene';
import { bigPath, MOVE, pathOf, type Box, type Move } from './moves';
import { WORDS } from './protocol';
import { stampSvg } from './stamps';

/** How many at once: in Now Playing on a wide screen, on a narrow one, and in the small place above the player. */
const MAX = { wide: 24, narrow: 12, small: 6 };
/** ...and never more than stand side by side: this much room for each (px x px). */
const ROOM = 11_000;
/** A stage lower than this (a phone with the tray open) is filled like the small place. */
const LOW = 240;
/** Reduced motion: lines that stand still, this long, this many. */
const ROW_MS = 4000, ROWS = 3;

const el = (cls: string, text = '') => {
  const x = document.createElement('div');
  x.className = cls;
  x.textContent = text;
  return x;
};
/** The words under a stamp. */
const people = (s: Stamp) => (s.big ? `${s.big.size} people` : s.name);
const times = (s: Stamp) => (s.n > (s.big?.size ?? 1) ? `×${s.n}` : '');

/**
 * Draws the stamps into one box that can move between places (`into`) without losing what is on its way. Plain elements
 * and the browser's own animations: no work of the page for a frame, and the 3D stage's loop is not touched.
 */
export function createLayer(o: { still: () => boolean; sides: () => boolean; move?: Move; rand?: () => number }) {
  const box = el(`rx rx-${o.move ?? MOVE}`), rand = o.rand ?? Math.random;
  box.setAttribute('aria-hidden', 'true');
  let small = true, n = 0;
  const shown = new Map<number, { root: HTMLElement; count: HTMLElement; name: HTMLElement; anim?: Animation }>();
  const scene = createScene(() => (size(), Math.min(small ? MAX.small : wide[0] < 768 ? MAX.narrow : MAX.wide, Math.max(4, Math.floor((wide[0] * wide[1]) / ROOM)))));
  // (sizes are asked of the page once and kept: asking makes it lay itself out, in the middle of the stage's frame)
  const sizes = new Map<string, readonly [number, number]>();
  let wide = [0, 0];
  const size = () => void (wide[0] || (wide = [box.clientWidth, box.clientHeight]));
  const grown = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => ((wide = [box.clientWidth, box.clientHeight]), sizes.clear()));
  grown?.observe(box);
  const rows = new Map<string, { root: HTMLElement; n: number; till: number; timer?: ReturnType<typeof setTimeout> }>();

  const leave = (id: number, soon = false) => {
    const x = shown.get(id);
    if (!x) return;
    shown.delete(id);
    scene.left(id);
    if (!soon) return x.root.remove();
    x.root.classList.add('is-off');
    const a = x.root.animate([{ opacity: getComputedStyle(x.root).opacity }, { opacity: 0 }], { duration: 180, fill: 'forwards' });
    a.onfinish = () => x.root.remove();
  };
  const write = (s: Stamp) => {
    const x = shown.get(s.id);
    if (!x) return;
    if (x.count.textContent !== times(s)) {
      x.count.textContent = times(s);
      // (a small beat on the number, only when it grows)
      if (x.anim) x.count.animate([{ transform: 'scale(1.35)' }, { transform: 'scale(1)' }], { duration: 180, easing: 'ease-out' });
    }
    x.name.textContent = people(s);
  };
  const put = (s: Stamp) => {
    const root = el(`rx-s${s.big ? ' is-big' : ''}${s.me ? ' is-me' : ''}`), tile = el('rx-t'), count = el('rx-n'), name = el('rx-w');
    tile.innerHTML = stampSvg(s.k); // (our own drawing, by its name)
    root.append(tile, count, name);
    root.dataset.k = s.k;
    shown.set(s.id, { root, count, name });
    write(s);
    box.append(root);
    size();
    const what = s.big ? 'big' : 'one', [sw, sh] = sizes.get(what) ?? [root.offsetWidth, root.offsetHeight];
    sizes.set(what, [sw, sh]);
    const b: Box = { w: wide[0], h: wide[1], sw, sh, sides: o.sides(), small: small || wide[1] < LOW };
    const p = s.big ? bigPath(b) : pathOf(o.move ?? MOVE, b, n++, rand);
    root.style.left = `${p.x}px`;
    root.style.top = `${p.y}px`;
    const anim = root.animate(p.frames, { duration: p.ms, fill: 'both' });
    anim.onfinish = () => leave(s.id);
    shown.get(s.id)!.anim = anim;
  };
  const row = (s: Seen, now: number) => {
    const key = `${s.from} ${s.k}`;
    let x = rows.get(key);
    if (!x) {
      const root = el('rx-row');
      const pic = el('rx-t');
      pic.innerHTML = stampSvg(s.k);
      const text = el('rx-rt');
      text.append(el('rx-rn', s.name), el('rx-rw'));
      root.append(pic, text);
      rows.set(key, (x = { root, n: 0, till: 0 }));
      box.append(root);
      for (const k of rows.keys()) {
        if (rows.size <= ROWS) break;
        gone(k);
      }
    }
    const y = x;
    y.n += s.c;
    y.till = now + ROW_MS;
    y.root.querySelector('.rx-rw')!.textContent = `: ${WORDS[s.k].toLowerCase()}${y.n > 1 ? ` ×${y.n}` : ''}`;
    clearTimeout(y.timer);
    y.root.getAnimations().forEach((a) => a.cancel());
    // (only its opacity changes: nothing moves)
    y.timer = setTimeout(() => (y.root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: 'forwards' }).onfinish = () => rows.get(key) === y && gone(key)), ROW_MS);
  };
  const gone = (key: string) => {
    const x = rows.get(key);
    clearTimeout(x?.timer);
    x?.root.remove();
    rows.delete(key);
  };
  const clear = () => {
    for (const id of [...shown.keys()]) leave(id);
    for (const k of [...rows.keys()]) gone(k);
  };

  return {
    box,
    /** Above the player (`small`), or over the stage of Now Playing. */
    into(place: HTMLElement, isSmall: boolean) {
      if (box.parentElement === place && small === isSmall) return;
      small = isSmall;
      box.classList.toggle('is-small', small);
      // (a place of another size: what is on its way was made for the old one)
      clear();
      place.append(box);
      wide = [0, 0];
      sizes.clear();
    },
    add(s: Seen, now = Date.now()) {
      if (document.hidden) return;
      if (o.still()) return row(s, now);
      const c: Change = scene.add(s, now);
      for (const id of c.gone) leave(id, true);
      if (c.add) put(c.add);
      if (c.grow) write(c.grow);
    },
    clear,
    end: () => (clear(), grown?.disconnect(), box.remove()),
    size: () => shown.size,
  };
}
export type Layer = ReturnType<typeof createLayer>;
