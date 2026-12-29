import { useSyncExternalStore } from 'react';
import { blend, usePlayerSel } from '../player';
import { prefs, usePrefs } from '@/prefs/prefs';
import { formatDuration } from '@/lib/format';
import { fold } from '@/ui/motion';
import { BARS } from './plan';
import './drop.css';

/** The Queue card's drop mode: the switch, how many bars, and what comes when. */
export function DropRow() {
  const { dropMode, dropBars } = usePrefs();
  return (
    <div className="dm">
      <label className="dm-on" title="Songs start 10 seconds before their drop, play on for some bars, and blend into the next one">
        <input type="checkbox" role="switch" className="px-switch" checked={dropMode} onChange={(e) => prefs.set({ dropMode: e.target.checked })} />
        <b>Drop mode</b>
      </label>
      {dropMode ? (
        <>
          <span className="dm-bars" role="group" aria-label="Bars after the drop">
            {BARS.map((n) => <button key={n} type="button" aria-pressed={dropBars === n} onClick={() => prefs.set({ dropBars: n })}>{n}</button>)}
            <span>bars</span>
          </span>
          <p ref={fold} className="dm-say" aria-live="off"><Says /></p>
        </>
      ) : (
        <span className="dm-hint">Just the drops, blended</span>
      )}
    </div>
  );
}

function Says() {
  const i = useSyncExternalStore(blend.subscribe, blend.info);
  const at = usePlayerSel((s) => Math.floor(s.position)), away = usePlayerSel((s) => s.sessionMode);
  if (away) return <>It works on your own queue. The remote mix plays as it is.</>;
  if (!i) return <>On for the songs in your queue. The last one plays to its end.</>;
  if (i.phase === 'crossing') return <>{i.beat ? 'Blending on the beat' : 'Blending'}</>;
  if (i.out === null) return null;
  return <>{i.phase === 'finding' ? 'Finding the drop. ' : ''}{`“${i.next}” comes in ${formatDuration(Math.max(0, i.out - at) * 1000)}${i.beat ? ', on the beat' : ''}`}</>;
}
