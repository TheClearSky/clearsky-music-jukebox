import { useEffect, useState } from 'react';
import { formatDuration } from '@/lib/format';
import { CatchyRow, WhichPart } from '@/player/drop/DropRow';
import { prefs } from '@/prefs/prefs';
import { useTogether } from '../../session';
import type { SessionLibrary } from '../../library/attach';
import type { Catchy } from '../../protocol';

/** Catchy mode of the remote mix: one for the whole session, whatever song plays. Whoever may skip songs may change it. */
export function RemoteCatchy({ lib, may, run }: { lib: SessionLibrary; may: boolean; run: (go: () => void) => void }) {
  const real = lib.modes()?.catchy ?? 'off';
  // What was just pressed, until the host says so itself (or, after 4 s, did not).
  const [asked, setAsked] = useState<Catchy | null>(null);
  useEffect(() => {
    if (asked === null) return;
    if (asked === real) return setAsked(null);
    const t = setTimeout(() => setAsked(null), 4000);
    return () => clearTimeout(t);
  }, [asked, real]);
  const now = asked ?? real;
  const [says, setSays] = useState('');
  useEffect(() => {
    if (now === 'off') return;
    const look = () => {
      const l = lib.line(), next = lib.nowNext().next;
      const title = next && lib.list().rows.find((r) => r.src.some((s) => s.sid === next))?.title;
      setSays(!l ? 'On for everyone in the session.' : l.out === undefined || !title ? 'On for everyone. This song plays to its end.' : `On for everyone. “${title}” comes in ${formatDuration((Math.max(0, l.out - l.position) / l.rate) * 1000)}`);
    };
    look();
    const t = setInterval(look, 500);
    return () => clearInterval(t);
  }, [lib, now]);
  const set = (catchy: Catchy) => run(() => (setAsked(catchy), lib.setModes({ catchy })));
  const host = useTogether().role === 'host';
  // (it comes on the way this device likes it)
  const mine = (): Catchy => (prefs.get().dropUntil === 'end' ? 'end' : prefs.get().dropBars);
  return <CatchyRow on={now !== 'off'} leave={now === 'off' ? 'end' : now} turn={(on) => set(on ? mine() : 'off')} set={(l) => set(l as Catchy)} how={host && <WhichPart all />} says={says} hint="Just the best parts, for everyone" dim={!may} />;
}
