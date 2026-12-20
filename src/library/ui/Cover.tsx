import { useEffect, useRef, useState } from 'react';
import { coverUrl } from '../store';

/** One shared observer: a cover starts loading when it comes within 400 px of the screen (a page that mounts every
 * row, like a long shelf or the gallery wall, then reads only the covers in view, not all of them at once). */
const waiting = new Map<Element, () => void>();
let io: IntersectionObserver | null = null;
function whenNear(el: Element, fn: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    fn();
    return () => {};
  }
  io ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const f = waiting.get(e.target);
        waiting.delete(e.target);
        io!.unobserve(e.target);
        f?.();
      }
    },
    // (`scrollMargin`: the same head start inside a scrolling list; older browsers ignore it and load at the edge)
    { rootMargin: '400px', scrollMargin: '400px' } as IntersectionObserverInit,
  );
  waiting.set(el, fn);
  io.observe(el);
  return () => {
    waiting.delete(el);
    io?.unobserve(el);
  };
}

/** A track or album cover from the content-addressed store; a quiet gradient tile when there is none. */
/** `fill`: take the parent's width as a square (cards, grids); otherwise a fixed `size` px square. */
export function Cover({ coverId, size, label, className, fill, src }: { /** An image address that is not in this library's store (a song heard from another device). */ src?: string | null; coverId: string | null; size: number; label: string; className?: string; fill?: boolean }) {
  const [own, setUrl] = useState<string | null>(null);
  const url = src ?? own;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    setUrl(null);
    if (!coverId || !ref.current) return;
    const stop = whenNear(ref.current, () => void coverUrl(coverId).then((u) => live && setUrl(u)));
    return () => {
      live = false;
      stop();
    };
  }, [coverId]);
  return (
    <div
      ref={ref}
      className={`shrink-0 overflow-hidden bg-gradient-to-br from-indigo-800 to-night-900 ${/\brounded/.test(className ?? '') ? '' : 'rounded-md'} ${className ?? ''}`}
      style={fill ? { width: '100%', aspectRatio: '1 / 1' } : { width: size, height: size }}
      aria-hidden={!url}
    >
      {url && <img src={url} alt={label} width={size} height={size} decoding="async" className="h-full w-full object-cover" />}
    </div>
  );
}
