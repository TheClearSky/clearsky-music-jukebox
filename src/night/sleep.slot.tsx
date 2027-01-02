import { useState } from 'react';
import { door } from '@/lib/door';
import { defineSlot } from '@/proto/slots/slot';
import { fold } from '@/ui/motion';
import { hub, isKept, useHub } from './hub';

const sleep = door(() => import('./sleep.door'));
// The page was loaded again while the timer ran: it goes on. (In a session the music comes back by itself too.)
if (typeof window !== 'undefined' && isKept()) setTimeout(() => void sleep.open((m) => m.goOn()), 0);

/** The moon key, under Catchy mode on both sides of the Queue card. */
function Row() {
  const { says, Panel } = useHub();
  const [open, setOpen] = useState(false);
  const press = () => (Panel ? setOpen(!open) : void sleep.open((m) => (hub.set({ Panel: m.SleepPanel }), setOpen(true))));
  return (
    <div className="sl-row mt-1.5 border-t border-current/30 text-paper">
      <button type="button" className="flex min-h-9 w-full cursor-pointer items-center gap-2 text-left text-[13px] focus-visible:outline-2 focus-visible:outline-crystal pointer-coarse:min-h-11" aria-expanded={open} onClick={press}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill={says ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden><path d="M20 14.500A8.500 8.500 0 0 1 9.500 4 8.500 8.500 0 1 0 20 14.500z" /></svg>
        <b>{says ? 'Sleep' : 'Sleep timer'}</b>
        <span className="min-w-0 text-[12.5px]">{says ?? 'Fades out and stops by itself'}</span>
      </button>
      {open && Panel && <div ref={fold}><Panel /></div>}
    </div>
  );
}

export default defineSlot({ name: 'sleep', QueueRow: Row });
