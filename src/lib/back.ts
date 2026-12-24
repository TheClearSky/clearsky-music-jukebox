import { useEffect, useRef } from 'react';

/**
 * The Back button (a phone's key or swipe, the browser's arrow) closes what is open instead of leaving the site.
 *
 * Everything that can be closed is a layer while it is open. The browser's history holds one entry per open layer, all
 * on the same address, each with its depth in `history.state`:
 *
 *   opened       one more layer than entries  -> push one
 *   Back         one entry less than layers   -> close the top layer
 *   closed by X  one more entry than layers   -> take it off again (history.go), and that `popstate` is ours
 *
 * One popover replacing another in the same moment leaves the history alone (`sync` runs a moment later). On top is the
 * highest level (GUARD < PAGE < POP), then the newest. Keys kept from the router's own state stay, so to it nothing moved.
 */
export const GUARD = -1;
export const PAGE = 0;
export const POP = 1;

export type BackHistory = {
  /** The depth of the entry the browser is on. */
  depth(): number;
  push(depth: number): void;
  go(n: number): void;
};
type Layer = { level: number; close: () => void };

export function createBack(h: BackHistory, later: (fn: () => void, ms: number) => void) {
  const layers: Layer[] = [];
  let due = false;
  /** Our own `history.go` is on its way: its `popstate` closes nothing. */
  let going = 0;
  const soon = () => {
    if (due) return;
    due = true;
    later(() => ((due = false), sync()), 0);
  };
  function sync() {
    if (going) return;
    const d = h.depth();
    if (d < layers.length) for (let i = d + 1; i <= layers.length; i++) h.push(i);
    else if (d > layers.length) {
      const n = ++goes;
      going = n;
      h.go(layers.length - d);
      later(() => going === n && ((going = 0), sync()), 1000); // (it never came)
    }
  }
  let goes = 0;
  return {
    open(level: number, close: () => void): () => void {
      const l: Layer = { level, close };
      const at = layers.findIndex((x) => x.level > level);
      layers.splice(at < 0 ? layers.length : at, 0, l);
      soon();
      return () => {
        const i = layers.indexOf(l);
        if (i >= 0) (layers.splice(i, 1), soon());
      };
    },
    popped() {
      if (going) return void ((going = 0), soon());
      // (out of the list first: closing may take a moment, and it must not count as open again)
      const out = layers.splice(Math.max(0, Math.min(layers.length, h.depth())));
      for (const l of out.reverse()) l.close();
      soon();
    },
    size: () => layers.length,
  };
}

const KEY = 'jbBack';
const stateNow = () => (typeof history !== 'undefined' && history.state && typeof history.state === 'object' ? (history.state as Record<string, unknown>) : {});
const back = createBack(
  {
    depth: () => (typeof stateNow()[KEY] === 'number' ? (stateNow()[KEY] as number) : 0),
    push: (d) => history.pushState({ ...stateNow(), [KEY]: d }, ''),
    go: (n) => history.go(n),
  },
  (fn, ms) => void setTimeout(fn, ms),
);
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('popstate', () => back.popped());

/** While `active`, Back runs `close` instead of leaving. */
export function useBack(active: boolean, close: () => void, level = POP) {
  const fn = useRef(close);
  fn.current = close;
  useEffect(() => (active ? back.open(level, () => fn.current()) : undefined), [active, level]);
}

/**
 * Nothing is open: the first Back only says so (`tell`), the next one leaves. Touching the page arms it again. For touch
 * screens, and wherever leaving would stop something (`busy`).
 */
export function useLeaveGuard(busy: boolean, tell: () => void) {
  const on = busy || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  const fn = useRef(tell);
  fn.current = tell;
  useEffect(() => {
    if (!on) return;
    let off: (() => void) | null = null;
    const arm = () => void (off ??= back.open(GUARD, () => ((off = null), fn.current())));
    arm();
    window.addEventListener('pointerdown', arm, true);
    return () => (window.removeEventListener('pointerdown', arm, true), off?.());
  }, [on]);
}
