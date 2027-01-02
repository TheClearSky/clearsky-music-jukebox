import { defineSlot } from '@/proto/slots/slot';
import { hub, useHub } from './hub';

/** Loaded with the page: one key and one empty place, both only in a session. The rest is behind react.door.tsx. */
export const ReactIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden>
    <path d="M11 20.500C5.500 16.300 3 13.300 3 9.800 3 7 5 5 7.300 5 9 5 10.300 6 11 7.700 11.700 6 13 5 14.700 5 17 5 19 7 19 9.800c0 3.500-2.500 6.500-8 10.700z" />
    <path d="M19.500 2.500v4M17.500 4.500h4" />
  </svg>
);
const Key = () => {
  const h = useHub();
  return h.on ? (
    <button type="button" className="px-pill rx-key bg-black/50 max-[767px]:!size-11 max-[767px]:!justify-center max-[767px]:!p-0" aria-label="React" aria-expanded={h.open} onClick={() => hub.set({ open: !h.open })}>
      <ReactIcon size={16} /> <span className="max-[767px]:hidden">React</span>
    </button>
  ) : null;
};
const setSpot = (el: HTMLElement | null) => (hub.set({ spot: el }), () => hub.set({ spot: null }));
const Spot = () => (useHub().on ? <div ref={setSpot} className="absolute inset-0" /> : null);

export default defineSlot({ name: 'react', SingKey: Key, Reactions: Spot });
