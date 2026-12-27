import { pop, useBoth } from '@/ui/motion';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import '@/together/together.css';

/**
 * The app's one hover popover (the paper slip; first built for the ⓘ in Listen together, 2026-12-13). Opens on hover
 * (mouse), on keyboard focus, and on click / tap (pinned until clicked again, a tap outside, or Esc). Esc closes the tip
 * first and leaves a popover under it open (that one's own Esc skips a key already handled). It is drawn at the shell's
 * root (a portal), so no scrolling body clips it; it drops below its key, or rises above it near the bottom.
 * `actions`: it holds keys, so a click or Enter moves the focus into it; `children` gets a `close`.
 */
export function HoverTip({ label, trigger, className = '', align = 'start', actions = false, children }: { label: string; trigger: ReactNode; className?: string; align?: 'start' | 'end'; actions?: boolean; children: ReactNode | ((close: () => void) => ReactNode) }) {
  const [open, setOpen] = useState<null | 'hover' | 'focus' | 'pinned'>(null);
  const [at, setAt] = useState<{ root: HTMLElement; top: number; left: number; arrow: number; up: boolean } | null>(null);
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const leaveT = useRef<number | undefined>(undefined);
  const inside = (n: Node | null) => !!n && (!!btn.current?.contains(n) || !!tip.current?.contains(n));
  /** The focus goes back to the key when it was in here; that must not open it again. */
  const back = useRef(false);
  const close = () => {
    if (inside(document.activeElement)) {
      back.current = true;
      btn.current?.focus({ preventScroll: true });
      back.current = false;
    }
    setOpen(null);
  };
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => !inside(e.target as Node) && setOpen(null);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      close();
    };
    document.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true); // capture: before the popover's own Esc
    return () => (document.removeEventListener('pointerdown', down, true), window.removeEventListener('keydown', key, true));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  // Place it in the shell's own pixels (the picker shows boards scaled), below its key or above when there is no room.
  useLayoutEffect(() => {
    if (!open) return void setAt(null);
    const place = () => {
      const b = btn.current;
      const root = b?.closest<HTMLElement>('.px-root');
      if (!b || !root) return;
      const r = root.getBoundingClientRect();
      const k = root.offsetWidth ? r.width / root.offsetWidth : 1;
      const br = b.getBoundingClientRect();
      const h = tip.current?.offsetHeight ?? 0;
      const w = tip.current?.offsetWidth ?? 0;
      const below = (br.bottom - r.top) / k + 8;
      const up = h > 0 && below + h > root.offsetHeight - 8 && (br.top - r.top) / k - 8 - h >= 8;
      const want = align === 'end' ? (br.right - r.left) / k + 4 - w : (br.left - r.left) / k - 4;
      const left = Math.max(8, Math.min(want, root.offsetWidth - w - 8));
      const mid = align === 'end' ? (br.right - r.left) / k - 16 : (br.left - r.left) / k + Math.min(br.width / k / 2, 22);
      setAt({ root, top: up ? (br.top - r.top) / k - 8 - h : below, left, arrow: Math.max(8, Math.min(mid - left - 5, w - 18)), up });
    };
    place();
    const raf = requestAnimationFrame(place); // again once the tip has its size
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => (cancelAnimationFrame(raf), window.removeEventListener('resize', place), window.removeEventListener('scroll', place, true));
  }, [open, align]);
  useEffect(() => {
    if (actions && open === 'pinned') requestAnimationFrame(() => tip.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true }));
  }, [actions, open]);
  useEffect(() => () => window.clearTimeout(leaveT.current), []);
  const tipRef = useBoth(tip, pop);
  const hover = (on: boolean) => {
    window.clearTimeout(leaveT.current);
    if (on) setOpen((o) => o ?? 'hover');
    else leaveT.current = window.setTimeout(() => setOpen((o) => (o === 'hover' ? null : o)), 160);
  };
  const mouse = (on: boolean) => (e: React.PointerEvent) => e.pointerType === 'mouse' && hover(on);
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={className}
        aria-label={label}
        aria-expanded={!!open}
        aria-describedby={open && !actions ? id : undefined}
        aria-controls={open && actions ? id : undefined}
        onPointerEnter={mouse(true)}
        onPointerLeave={mouse(false)}
        onClick={() => setOpen((o) => (o === 'pinned' ? null : 'pinned'))}
        onFocus={(e) => !back.current && e.currentTarget.matches(':focus-visible') && setOpen((o) => o ?? 'focus')}
        onBlur={() => setOpen((o) => (o === 'focus' ? null : o))}
      >
        {trigger}
      </button>
      {open &&
        createPortal(
          <span
            ref={tipRef}
            id={id}
            role={actions ? 'dialog' : 'tooltip'}
            aria-label={actions ? label : undefined}
            className={`tg-tip${at?.up ? ' is-up' : ''}`}
            style={at ? { top: at.top, left: at.left, ['--tip-x' as string]: `${at.arrow}px` } : { visibility: 'hidden', left: 0, top: 0 }}
            onPointerEnter={mouse(true)}
            onPointerLeave={mouse(false)}
          >
            {typeof children === 'function' ? children(close) : children}
          </span>,
          at?.root ?? btn.current?.closest('.px-root') ?? document.body,
        )}
    </>
  );
}
