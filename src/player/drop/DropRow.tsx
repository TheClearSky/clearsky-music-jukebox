import { useSyncExternalStore } from 'react';
import { blend, usePlayerSel } from '../player';
import { prefs, usePrefs } from '@/prefs/prefs';
import { formatDuration } from '@/lib/format';
import { fold } from '@/ui/motion';
import { BARS } from './plan';
import './drop.css';

const PICKS = [
  ['old', 'Before', 'The drop, else the first chorus'],
  ['all', 'New', 'The part that sounds most like the one people wait for'],
  ['indian', 'New + Indian', 'The same, and Indian songs by what was learned from Indian songs'],
] as const;

/** The Queue card's Catchy mode (`dropMode` in the settings, as it was first called): the switch, how many bars, and what comes when. */
export function DropRow() {
  const { dropMode, dropBars, catchyPick } = usePrefs();
  return (
    <div className="dm">
      <label className="dm-on" title="Songs start just before their catchiest part, play on for some bars, and blend into the next one">
        <input type="checkbox" role="switch" className="px-switch" checked={dropMode} onChange={(e) => prefs.set({ dropMode: e.target.checked })} />
        <b>Catchy mode</b>
      </label>
      {dropMode ? (
        <>
          <span className="dm-bars" role="group" aria-label="Bars after the catchy part starts">
            {BARS.map((n) => <button key={n} type="button" aria-pressed={dropBars === n} onClick={() => prefs.set({ dropBars: n })}>{n}</button>)}
            <span>bars</span>
          </span>
          <span className="dm-bars dm-how" role="group" aria-label="How the catchy part is found">
            {PICKS.map(([k, name, say]) => <button key={k} type="button" title={say} aria-pressed={catchyPick === k} onClick={() => prefs.set({ catchyPick: k })}>{name}</button>)}
          </span>
          <p ref={fold} className="dm-say" aria-live="off"><Says /></p>
        </>
      ) : (
        <span className="dm-hint">Just the best parts, blended</span>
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
  return <>{i.phase === 'finding' ? 'Finding the catchy part. ' : ''}{`“${i.next}” comes in ${formatDuration(Math.max(0, i.out - at) * 1000)}${i.beat ? ', on the beat' : ''}`}</>;
}
