import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useBack } from '@/lib/back';
import { reducedMotion } from '@/prefs/prefs';
import { I } from '@/proto/kit';
import { pop, useBoth } from '@/ui/motion';
import './recap.css';

/** The frame of "Your year" and of a session's recap: one tall card over everything, its steps, time, keys and focus. */
let root: Root | null = null, host: HTMLElement | null = null, back: HTMLElement | null = null;
export function closeDeck() {
  root?.unmount();
  host?.remove();
  root = host = null;
  back?.focus?.({ preventScroll: true });
  back = null;
}
/** One at a time. `near`: where the focus goes back to. */
export function openDeck(node: ReactNode, near: HTMLElement | null) {
  closeDeck();
  back = near;
  host = document.createElement('div');
  (document.querySelector('.px-root') ?? document.body).appendChild(host);
  root = createRoot(host);
  root.render(node);
}

/** `ground`: its paper (recap.css). `wait`: it stays until it is answered. */
export type DeckCard = { id: string; ground: 'night' | 'paper' | 'velvet' | 'gold' | 'wax'; wait?: boolean; body: (p: { next: () => void; again: () => void }) => ReactNode };
/** How long a card stays by itself. */
const STAY = 9000;

export function Deck({ label, look, set, cards, keys, empty, onClose }: { label: string; /** A feature's own ink (its css). */ look?: string; /** What the cards are about: another one starts at its first card. */ set: string | number; cards: readonly DeckCard[]; /** Before the hold and close keys. */ keys?: ReactNode; /** Instead of cards. */ empty?: ReactNode; onClose: () => void }) {
  const [place, setPlace] = useState({ set, at: 0 });
  if (place.set !== set) setPlace({ set, at: 0 });
  const at = Math.min(place.set === set ? place.at : 0, Math.max(0, cards.length - 1));
  const [paused, setPaused] = useState(reducedMotion);
  const box = useRef<HTMLDivElement>(null);
  const boxRef = useBoth(box, pop);
  useBack(true, onClose);
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  const card = cards[at];
  const to = (i: number) => setPlace({ set, at: Math.max(0, Math.min(cards.length - 1, i)) });
  const go = (by: number) => to(at + by);
  const run = !!card && !card.wait && !paused;
  // The card's time is a timer (the bar on top only shows it: with reduced motion that one jumps to its end at once).
  const left = useRef(STAY);
  useEffect(() => void (left.current = STAY), [set, at]);
  useEffect(() => {
    if (!run) return;
    const t0 = performance.now();
    // (out of sight nothing moves on)
    const on = () => (document.hidden ? document.addEventListener('visibilitychange', on, { once: true }) : go(1));
    const t = setTimeout(on, left.current);
    return () => {
      clearTimeout(t);
      document.removeEventListener('visibilitychange', on);
      left.current = Math.max(500, left.current - (performance.now() - t0));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, set, at]);

  useEffect(() => {
    const el = box.current!;
    const key = (e: KeyboardEvent) => {
      // (the page under it has keys of its own: none of them while this is open)
      e.stopPropagation();
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Tab') {
        const all = [...el.querySelectorAll<HTMLElement>('button:not(:disabled)')].filter((b) => b.getClientRects().length), i = all.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        all[(i + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
      } else if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') (el.querySelector('.rc-scroll') ?? el.querySelector('.rc-body'))?.scrollBy({ top: e.key === 'ArrowDown' ? 120 : -120, behavior: reducedMotion() ? 'auto' : 'smooth' });
      else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) (e.preventDefault(), setPaused((p) => !p));
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });

  return (
    <div ref={boxRef} className="rc" data-look={look} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} data-ground={card?.ground ?? 'velvet'}>
      {card && at > 0 && <button type="button" className="rc-side is-back" aria-label="Card before" onClick={() => go(-1)}>‹</button>}
      <div className="rc-card" data-ground={card?.ground ?? 'velvet'} data-paused={!run || undefined} onClick={(e) => !(e.target as HTMLElement).closest('button') && card && go(e.clientX < e.currentTarget.getBoundingClientRect().left + e.currentTarget.clientWidth * 0.3 ? -1 : 1)}>
        <div className="rc-top">
          <div className="rc-steps" aria-hidden>
            {cards.map((c, i) => <i key={c.id} data-is={i < at ? 'done' : i === at ? 'now' : undefined}>{i === at && <b key={c.id} style={{ animationDuration: `${STAY}ms` }}/>}</i>)}
          </div>
          <div className="rc-keys">
            {keys}
            <span className="rc-gap" />
            {card && !card.wait && <button type="button" aria-label={paused ? 'Go on by itself' : 'Hold this card'} title={paused ? 'Go on by itself' : 'Hold this card'} onClick={() => setPaused(!paused)}>{paused ? '▶' : '❚❚'}</button>}
            <button type="button" aria-label="Close" onClick={onClose}><I.close size={18} /></button>
          </div>
        </div>
        {card ? (
          <section key={`${set}-${card.id}`} className="rc-body" data-card={card.id} aria-live="polite">{card.body({ next: () => go(1), again: () => to(0) })}</section>
        ) : (
          <section className="rc-body"><div className="rc-mid">{empty}</div></section>
        )}
      </div>
      {card && at < cards.length - 1 && <button type="button" className="rc-side is-next" aria-label="Next card" onClick={() => go(1)}>›</button>}
    </div>
  );
}
