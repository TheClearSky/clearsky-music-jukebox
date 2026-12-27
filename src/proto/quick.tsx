import { pop, useBoth } from '@/ui/motion';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useBack } from '@/lib/back';
import './quick.css';

/** Play now / Play next / Add to end of one song, as three small keys that open and say their name under the pointer. */
const ic = (d: ReactNode) => (
  <svg width={17} height={17} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);
export const NowIcon = () => ic(<path d="M7 4.5v15l12-7.5z" fill="currentColor" />);
/** The song goes in at the top of the list. */
export const NextIcon = () => ic(<><path d="M4 3.5v7l5.5-3.5z" fill="currentColor" /><path d="M13.5 7H21M4 14.5h17M4 20h17" /></>);
/** … or at its foot. */
export const EndIcon = () => ic(<path d="M4 4.5h17M4 10h17M4 15.5h7M17 13.5v8M13 17.5h8" />);

export function QuickKey({ icon, word, title, onClick, on, dim }: { icon: ReactNode; word: string; /** The song. */ title: string; onClick: (el: HTMLElement) => void; on?: boolean; dim?: boolean }) {
  return (
    <button type="button" className={`qk-b${on ? ' is-in' : ''}${dim ? ' is-dim' : ''}`} aria-pressed={on} aria-label={`${word}: ${title}`} onClick={(e) => (e.stopPropagation(), onClick(e.currentTarget))} onKeyDown={(e) => e.stopPropagation()}>
      {icon}
      <span className="qk-w" aria-hidden>
        <span>{word}</span>
      </span>
    </button>
  );
}
export function QuickKeys({ title, now, next, end, dim, children }: { /** Not allowed here (a press says so and offers to ask). */ dim?: { now: boolean; next: boolean; end: boolean }; title: string; now: () => void; next: () => void; end?: () => void; children?: ReactNode }) {
  return (
    <span className="qk" role="group" aria-label={`Queue ${title}`}>
      <QuickKey icon={<NowIcon />} word="Play now" title={title} dim={dim?.now} onClick={now} />
      <QuickKey icon={<NextIcon />} word="Play next" title={title} dim={dim?.next} onClick={next} />
      {end && <QuickKey icon={<EndIcon />} word="Add to end" title={title} dim={dim?.end} onClick={end} />}
      {children}
    </span>
  );
}

/** A song of the queue was tapped, and it is not the next one: now, or next? Opens at the row. */
export type Ask = { id: string; title: string; from: HTMLElement; played: boolean };
export function QueueAsk({ ask, dim, onNow, onNext, onClose }: { ask: Ask; /** Not allowed here: a press says so. */ dim?: { now: boolean; next: boolean }; onNow: () => void; onNext: () => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [root] = useState(() => ask.from.closest<HTMLElement>('.px-root') ?? document.body);
  const [at, setAt] = useState<{ left: number; top: number; caret: number; up: boolean } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const boxRef = useBoth(box, pop);
  useBack(true, () => close.current());
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const rr = root.getBoundingClientRect();
    const r = ask.from.getBoundingClientRect();
    const k = rr.width / root.offsetWidth || 1;
    const below = (r.bottom - rr.top) / k + 12;
    const up = below + el.offsetHeight + 8 >= root.offsetHeight;
    const top = up ? (r.top - rr.top) / k - el.offsetHeight - 12 : below;
    // The arrow points at the song's cover, like the filter menus' at their phrase.
    const c = (ask.from.firstElementChild ?? ask.from).getBoundingClientRect();
    const x = (c.left + c.width / 2 - rr.left) / k;
    const left = Math.max(8, Math.min(root.offsetWidth - el.offsetWidth - 8, x - 30));
    setAt({ left, top: Math.max(8, top), caret: Math.max(12, Math.min(el.offsetWidth - 26, x - left - 7)), up });
    el.querySelector<HTMLElement>('.is-main')?.focus({ preventScroll: true });
  }, [ask, root]);
  useEffect(() => {
    const out = (e: Event) => !box.current?.contains(e.target as Node) && close.current();
    // (the end of a scroll from before the tap may be told only now: it counts when the row really moves away)
    const y = ask.from.getBoundingClientRect().top;
    const roll = () => Math.abs(ask.from.getBoundingClientRect().top - y) > 4 && close.current();
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation(); // (only this closes, not the queue)
      close.current();
      ask.from.focus({ preventScroll: true });
    };
    window.addEventListener('pointerdown', out, true);
    window.addEventListener('scroll', roll, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', out, true);
      window.removeEventListener('scroll', roll, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [ask]);
  const go = (f: () => void) => () => (onClose(), f());
  return createPortal(
    <div ref={boxRef} role="dialog" aria-label={`${ask.title}: now or next?`} className={`px-menu px-qask${at?.up ? ' is-up' : ''}`} style={{ ['--caret' as string]: `${at?.caret ?? 24}px`, right: 'auto', zIndex: 60, left: at?.left ?? 0, top: at?.top ?? 0, visibility: at ? undefined : 'hidden' }} onClick={(e) => e.stopPropagation()}>
      <p>
        <b>“{ask.title}”</b> {ask.played ? 'has played already.' : 'is already in the queue.'} Play it now, or next?
      </p>
      <div className="px-qask-k">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className={dim?.now ? 'is-dim' : undefined} onClick={go(onNow)}>
          Play now
        </button>
        <button type="button" className={`is-main${dim?.next ? ' is-dim' : ''}`} onClick={go(onNext)}>
          Play next
        </button>
      </div>
    </div>,
    root,
  );
}
