import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { useBack } from '@/lib/back';
import { useCoverStage } from '@/proto/slots/cover';
import { fade, useBoth } from '@/ui/motion';
import { hub } from './hub';
import { cancelSleep } from './run';

/** The dark screen: a clock and what comes, hardly any light. It does not keep the screen on: a phone may turn it off. */
let on = false, root: ReturnType<typeof createRoot> | null = null;
const listeners = new Set<() => void>();
const set = (v: boolean) => ((on = v), listeners.forEach((l) => l()));
export const dark = {
  open() {
    if (!root) {
      const home = document.body.appendChild(document.createElement('div'));
      root = createRoot(home);
      root.render(<Home />);
    }
    set(true);
  },
};
const Home = () => (useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => on) ? <Dark /> : null);
const close = () => set(false);

function Dark() {
  const says = useSyncExternalStore(hub.subscribe, () => hub.get().says);
  const [now, setNow] = useState(() => new Date());
  const box = useRef<HTMLDivElement>(null), darkRef = useBoth(box, fade);
  useCoverStage();
  useBack(true, close);
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null, t = setInterval(() => setNow(new Date()), 1000);
    box.current?.querySelector('button')?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      // (the player behind it must not hear Space and the arrows; the button in focus still does)
      e.stopImmediatePropagation();
      if (e.key === 'Escape') (e.preventDefault(), close());
      if (e.key === 'Tab') {
        const all = [...(box.current?.querySelectorAll('button') ?? [])], i = all.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        all[(i + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => (clearInterval(t), window.removeEventListener('keydown', key, true), from?.isConnected ? from.focus({ preventScroll: true }) : undefined);
  }, []);
  // (another place every minute: a still picture burns in)
  const m = now.getMinutes();
  return (
    <div ref={darkRef} className="sl-dark" role="dialog" aria-modal="true" aria-label="Dark screen">
      <div style={{ translate: `${((m * 7) % 21) - 10}px ${((m * 11) % 41) - 20}px` }}>
        <time>{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
        <p role="status">{says ? `The music stops ${says}` : 'The music has stopped'}</p>
        <p>
          <button type="button" onClick={close}>Light on</button>
          {says && <button type="button" onClick={cancelSleep}>Keep playing</button>}
        </p>
      </div>
    </div>
  );
}
