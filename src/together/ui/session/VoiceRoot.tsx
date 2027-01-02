import { useEffect } from 'react';
import { door } from '@/lib/door';
import { POPOVER_EVENT } from '@/proto/menuSkin';
import { useVoiceHub, voiceHub } from '../../voice/hub';

/** Voice chat: the key in the strip and the door to all the rest (voice/voice.door.tsx). Only a press opens it. */
const room = door(() => import('../../voice/voice.door'));
const open = (v: boolean) => voiceHub.set({ open: v, ...(!v && { join: false }) });

export function VoiceRoot() {
  const h = useVoiceHub(), wants = !!h.s && h.open && !h.View;
  useEffect(() => {
    if (h.open) window.dispatchEvent(new CustomEvent(POPOVER_EVENT, { detail: { id: 'voice' } }));
  }, [h.open]);
  useEffect(() => {
    // (another card opens: this one goes, as they all do; the voice stays)
    const other = (e: Event) => (e as CustomEvent<{ id?: string }>).detail?.id !== 'voice' && open(false);
    window.addEventListener(POPOVER_EVENT, other);
    return () => window.removeEventListener(POPOVER_EVENT, other);
  }, []);
  useEffect(() => {
    if (!wants) return;
    let lost = false, join = false;
    const { s } = voiceHub.get();
    // (only "Try again" opens the card by itself, and joins when that was asked for: who closed it meanwhile has it closed)
    void room.open((m) => voiceHub.set({ View: m.VoiceView, ...(lost && s && voiceHub.get().s === s && { open: true, join }) })).then((ok) => {
      if (ok) return;
      lost = true;
      join = voiceHub.get().join;
      open(false);
    });
  }, [wants]);
  return h.s && h.View ? <h.View /> : null;
}

/** In the strip of the title card, after Chat: how many others are in voice, or (from the door) the mute key. */
export function VoiceStripKey() {
  const h = useVoiceHub();
  if (!h.s) return null;
  if (h.Key) return <h.Key />;
  return (
    <button type="button" className="tk-key vx-strip" aria-label={h.was ? 'Voice. You were in it: join again' : `Voice${h.n ? `, ${h.n} in it` : ''}`} aria-expanded={h.open} onClick={() => open(!h.open)}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
        <path d="M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0zM5.500 11a6.500 6.500 0 0 0 13 0M12 17.500V21" />
      </svg>
      <span>Voice</span>
      {(h.was || h.n > 0) && <i aria-hidden>{h.was ? '!' : h.n}</i>}
    </button>
  );
}
