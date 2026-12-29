import { useEffect, useRef, useState, type ReactNode } from 'react';
import { reducedMotion } from '@/prefs/prefs';
import './fold.css';

/** How long a part takes to open or close (fold.css has the same number). */
export const FOLD_MS = 260;

/**
 * Something that comes and goes: it stays on the page until its way out has played.
 *   const { shown, leaving } = useLeaving(open, 220);
 *   {shown && <Card className={leaving ? 'is-leaving' : ''} />}
 */
export function useLeaving(open: boolean, ms: number = FOLD_MS): { shown: boolean; leaving: boolean } {
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  useEffect(() => {
    if (open || !shown) return;
    const id = window.setTimeout(() => setShown(false), reducedMotion() ? 0 : ms);
    return () => window.clearTimeout(id);
  }, [open, shown, ms]);
  return { shown: shown || open, leaving: shown && !open };
}

/**
 * A part of the page that opens and closes: its height grows and shrinks, and what is below moves along, BOTH ways.
 * Use it instead of `{open && <X />}` for anything that takes room.
 *   open      shown or not; the first render never animates
 *   keep      stays mounted while closed (it holds a field, or something that must go on running)
 * While it closes it shows what it held last, so `<Fold open={!!x}>{x && <Row x={x} />}</Fold>` works.
 */
export function Fold({ open, keep = false, className = '', children }: { open: boolean; keep?: boolean; className?: string; children: ReactNode }) {
  // (taken away well after it has closed: on a busy computer, or inside a page transition, its way out starts late, and a
  // part that goes before it was seen closing is a jump)
  const { shown } = useLeaving(open, FOLD_MS + 600);
  const held = useRef(children);
  if (open || keep) held.current = children;
  // `still`: at rest (nothing is cut off at the edges, and a part that is open from the start does not unfold).
  const [was, setWas] = useState(open);
  const [still, setStill] = useState(true);
  if (was !== open) (setWas(open), setStill(false));
  useEffect(() => {
    if (still) return;
    const id = window.setTimeout(() => setStill(true), reducedMotion() ? 0 : FOLD_MS);
    return () => window.clearTimeout(id);
  }, [still, open]);
  if (!shown && !keep) return null;
  return (
    <div className={`fold${open ? ' is-open' : ''}${still ? ' is-still' : ''}${className ? ` ${className}` : ''}`} inert={!open}>
      <div className="fold-in">{held.current}</div>
    </div>
  );
}
