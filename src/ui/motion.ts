import { useCallback, type Ref, type RefCallback } from 'react';
import { reducedMotion } from '@/prefs/prefs';
import './motion.css';

/**
 * Things that come and go, animated BOTH ways. Put one of these on the element that is shown conditionally:
 *   {error && <p ref={fold}>{error}</p>}          takes room: opens and closes, what is below moves along
 *   {menu && <div role="menu" ref={pop}>...</div>} floats over the page: fades and sinks away
 *   {on && <span ref={fade}>...</span>}           small things in a fixed place
 * No state is needed for the way out: when React removes the element, the same element goes back in its place for a moment
 * (`.is-ghost`: inert, hidden from screen readers) and leaves by itself. An element that comes or goes together with the
 * page around it does not move. Parts that must stay mounted while closed use <Fold> (Fold.tsx).
 * src/__tests__/motion-guard.test.ts fails when a menu, dialog or fold is written without them.
 */
type Kind = 'fold' | 'pop' | 'fade';
const MS = { fold: 260, pop: 170, fade: 160 } as const;
const EASE = 'cubic-bezier(.4, 0, .2, 1)';

/** The elements this commit put into the page by themselves (not inside something else that is new). */
const added = new Set<Node>();
let seen: MutationObserver | null = null;
const note = (records: MutationRecord[]) => records.forEach((r) => r.addedNodes.forEach((n) => added.add(n)));
function watch() {
  if (seen || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
  seen = new MutationObserver(() => added.clear());
  seen.observe(document, { childList: true, subtree: true });
}
watch();
function cameAlone(el: Node): boolean {
  if (seen) note(seen.takeRecords());
  if (added.size) queueMicrotask(() => added.clear());
  return added.has(el);
}

/** A change inside this runs without these animations (a page transition animates it already). */
let quiet = 0;
export function quietly(run: () => void) {
  quiet++;
  try {
    run();
  } finally {
    quiet--;
  }
}

/** While the page starts, its parts take their places at once. */
const starting = () => performance.now() < 2500;

/** The way between nothing and the element's own size: [closed, open]. */
function sizes(el: HTMLElement): [Keyframe, Keyframe] {
  const s = getComputedStyle(el);
  const p = el.parentElement && getComputedStyle(el.parentElement);
  // (in a column with gaps the gap goes too, or the end would jump by it)
  const column = p && ((p.display.includes('flex') && p.flexDirection.startsWith('column')) || p.display.includes('grid'));
  const gap = column ? parseFloat(p.rowGap) || 0 : 0;
  const open = { height: `${el.offsetHeight}px`, minHeight: '0px', paddingTop: s.paddingTop, paddingBottom: s.paddingBottom, marginTop: s.marginTop, marginBottom: s.marginBottom, borderTopWidth: s.borderTopWidth, borderBottomWidth: s.borderBottomWidth, boxSizing: 'border-box', overflow: 'hidden', opacity: s.opacity };
  return [{ ...open, height: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: `${-gap}px`, borderTopWidth: '0px', borderBottomWidth: '0px', opacity: '0' }, open];
}
/** (`translate`, not `transform`: many of these are placed with a transform) */
const away = (kind: Kind, el: HTMLElement): Keyframe[] => (kind === 'pop' && !/scrim/.test(el.className) ? [{ opacity: getComputedStyle(el).opacity, translate: '0 0' }, { opacity: 0, translate: '0 6px' }] : [{ opacity: getComputedStyle(el).opacity }, { opacity: 0 }]);

/** What runs on an element now (it is stopped before the element is measured again). */
const running = new WeakMap<HTMLElement, Animation>();
function enter(el: HTMLElement, kind: Kind) {
  if (quiet || starting() || kind === 'pop' || !el.animate || reducedMotion() || !cameAlone(el)) return; // (a pop's way in is its own style)
  running.get(el)?.cancel();
  running.set(el, kind === 'fold' ? el.animate(sizes(el), { duration: MS.fold, easing: EASE }) : el.animate([{ opacity: 0 }, { opacity: getComputedStyle(el).opacity }], MS.fade));
}
function leave(el: HTMLElement, kind: Kind) {
  const parent = el.parentElement;
  // (all that follow: neighbours that leave together are gone too, and each goes back before the first one that stays)
  const after: ChildNode[] = [];
  for (let n = el.nextSibling; n; n = n.nextSibling) after.push(n);
  if (quiet || !parent || !el.animate || reducedMotion()) return;
  if (kind !== 'fold' && el.isConnected && getComputedStyle(el).opacity === '0') return; // (it has faded by itself)
  // (the change is not done yet: right after it, see what became of the element)
  queueMicrotask(() => {
    if (el.isConnected || el.parentNode) return; // still here, or gone with the page around it
    const home = parent.isConnected ? parent : kind === 'pop' ? (document.querySelector('.px-root') ?? document.body) : null;
    if (!home) return;
    el.classList.add('is-ghost', 'is-leaving');
    el.setAttribute('aria-hidden', 'true');
    el.inert = true;
    for (const n of [el, ...el.querySelectorAll('[id]')]) n.removeAttribute('id');
    running.get(el)?.cancel();
    home.insertBefore(el, home === parent ? (after.find((n) => n.parentNode === parent && !(n instanceof HTMLElement && n.classList.contains('is-ghost'))) ?? null) : null);
    if (kind === 'fade' && !/absolute|fixed/.test(getComputedStyle(el).position)) {
      const at = { left: `${el.offsetLeft}px`, top: `${el.offsetTop}px`, width: `${el.offsetWidth}px`, height: `${el.offsetHeight}px` };
      Object.assign(el.style, at, { position: 'absolute', margin: '0' });
    }
    const [closed, open] = kind === 'fold' ? sizes(el) : [{}, {}];
    const a = el.animate(kind === 'fold' ? [open, closed] : away(kind, el), { duration: MS[kind], easing: EASE, fill: 'forwards' });
    const end = () => el.remove();
    a.finished.then(end, end);
    window.setTimeout(end, MS[kind] + 400); // (a page in the background does not play animations)
  });
}
const both = (kind: Kind) => (el: HTMLElement | SVGElement | null) => {
  if (!(el instanceof HTMLElement)) return;
  enter(el, kind);
  return () => leave(el, kind);
};
export const fold = both('fold');
export const pop = both('pop');
export const fade = both('fade');

/** One of the above on an element that has a ref of its own. */
export function useBoth<T extends HTMLElement>(own: Ref<T> | undefined, motion: typeof fold): RefCallback<T> {
  return useCallback(
    (el: T | null) => {
      const put = (x: T | null) => (typeof own === 'function' ? void own(x) : own && void (own.current = x));
      put(el);
      const out = motion(el);
      return () => (put(null), out?.());
    },
    [own, motion],
  );
}
