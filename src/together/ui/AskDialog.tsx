import { pop } from '@/ui/motion';
import { useBack } from '@/lib/back';
import { useEffect, useRef, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

/**
 * A question before something is lost, in the look of the "Add to playlist" dialog (its classes, so every menu skin
 * applies). The safe choices are the gold keys; the one that replaces something is the plain key under them.
 * Esc, the X and a click beside it change nothing.
 */
export type AskAction = { label: string; main?: boolean; run: () => void };
type Ask = { title: string; text: ReactNode; actions: readonly AskAction[]; /** Closed without a choice. */ closed?: () => void; /** A click beside it does nothing (it opened by itself, and closing it loses something). */ firm?: boolean };

let root: Root | null = null;
let host: HTMLElement | null = null;
let back: HTMLElement | null = null;
let onClosed: (() => void) | undefined;
export function closeAsk() {
  const told = onClosed;
  onClosed = undefined;
  const r = root;
  root = null;
  queueMicrotask(() => r?.unmount());
  host?.remove();
  host = null;
  if (back?.isConnected) back.focus({ preventScroll: true });
  back = null;
  told?.();
}
export function askFirst(ask: Ask) {
  closeAsk();
  back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  host = document.createElement('div');
  (document.querySelector('.px-root') ?? document.body).appendChild(host);
  onClosed = ask.closed;
  root = createRoot(host);
  root.render(<AskDialog {...ask} />);
}

function AskDialog({ title, text, actions, firm }: Ask) {
  const box = useRef<HTMLDivElement>(null);
  useBack(true, closeAsk);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('.cv-add-go')?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return (e.preventDefault(), e.stopPropagation(), closeAsk());
      if (e.key !== 'Tab' || !box.current) return;
      const all = [...box.current.querySelectorAll<HTMLElement>('button')];
      const first = all[0], last = all[all.length - 1], at = document.activeElement;
      if (e.shiftKey && at === first) (e.preventDefault(), last.focus());
      else if (!e.shiftKey && at === last) (e.preventDefault(), first.focus());
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  const go = (a: AskAction) => ((onClosed = undefined), closeAsk(), a.run());
  return (
    <div ref={pop} className="cv-add-scrim scrim-in fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={firm ? undefined : closeAsk} role="presentation">
      <div ref={box} role="alertdialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()} className="cv-add pop-in relative flex w-full max-w-md flex-col rounded-xl border border-gold-500/40 bg-night-900 p-5 shadow-2xl outline-none">
        <button type="button" aria-label="Close" title="Close (Esc)" onClick={closeAsk} className="cv-add-x px-ibtn absolute top-[11px] right-[14px]">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
        <p className="cv-add-h pr-10 font-title text-sm tracking-[0.2em] text-gold-100 uppercase">{title}</p>
        <div className="mt-3 text-sm text-paper">{text}</div>
        <div className="mt-4 grid gap-2">
          <div className="flex flex-wrap gap-2">
            {actions.filter((a) => a.main).map((a) => (
              <button key={a.label} type="button" className="ask-key cv-add-go rounded-md bg-gold-500 font-semibold text-black hover:bg-gold-200" onClick={() => go(a)}>
                {a.label}
              </button>
            ))}
          </div>
          {actions.filter((a) => !a.main).map((a) => (
            <button key={a.label} type="button" className="ask-key px-pill w-full justify-center" onClick={() => go(a)}>
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
