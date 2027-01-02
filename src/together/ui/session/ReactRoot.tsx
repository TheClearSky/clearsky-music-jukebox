import { useEffect, useState } from 'react';
import { door } from '@/lib/door';
import { POPOVER_EVENT } from '@/proto/menuSkin';
import { hub, useHub } from '../../react/hub';
import { ReactIcon } from '../../react/react.slot';
import './reactKey.css';

/** Reactions: the key in the strip, and the door to what draws them (react/react.door.tsx), opened when it is needed. */
const drawing = door(() => import('../../react/react.door'));
let there: typeof import('../../react/react.door') | null = null;
/** After it did not come and nobody pressed: when it may be tried again. */
const REST_MS = 30_000;

export function ReactRoot() {
  const h = useHub();
  const [, ready] = useState(0);
  const [resting, setResting] = useState(false);
  useEffect(() => {
    if (h.open) window.dispatchEvent(new CustomEvent(POPOVER_EVENT, { detail: { id: 'react' } }));
  }, [h.open]);
  useEffect(() => {
    // (another card opens: this one goes, as they all do)
    const other = (e: Event) => (e as CustomEvent<{ id?: string }>).detail?.id !== 'react' && hub.set({ open: false });
    window.addEventListener(POPOVER_EVENT, other);
    return () => window.removeEventListener(POPOVER_EVENT, other);
  }, []);
  useEffect(() => {
    if (!resting) return;
    const go = () => setResting(false), t = setTimeout(go, REST_MS);
    window.addEventListener('online', go);
    return () => (clearTimeout(t), window.removeEventListener('online', go));
  }, [resting]);
  const use = (m: typeof there) => ((there = m), ready((n) => n + 1));
  // A press: when it cannot open, it says so, with "Try again".
  const pressed = h.on && h.open && !there;
  useEffect(() => {
    if (!pressed) return;
    let lost = false;
    // (only "Try again" opens the tray by itself: who closed it meanwhile has it closed)
    void drawing.open((m) => (use(m), lost && hub.get().on && hub.set({ open: true }))).then((ok) => ok || ((lost = true), hub.set({ open: false })));
  }, [pressed]);
  // The first one has come, and nobody asked: nothing is said when it cannot be drawn, and it is tried again later.
  const came = h.on && h.came && !there && !resting && navigator.onLine;
  useEffect(() => {
    if (came) drawing.get().then(use, () => setResting(true));
  }, [came]);
  return h.on && there ? <there.Reactions /> : null;
}

/** In the strip of the title card, beside Chat. */
export function ReactStripKey() {
  const h = useHub();
  return h.on ? (
    <button type="button" className="rx-strip rx-key" aria-label="React" aria-expanded={h.open} onClick={() => hub.set({ open: !h.open })}>
      <ReactIcon />
      <span>React</span>
    </button>
  ) : null;
}
