import { useSyncExternalStore, type ReactNode } from 'react';
import { blend, usePlayerSel } from '../player';
import { prefs, usePrefs } from '@/prefs/prefs';
import { formatDuration } from '@/lib/format';
import { fold } from '@/ui/motion';
import { BARS, type Leave } from './plan';
import './drop.css';

const PICKS = [
  ['old', 'Before', 'The drop, else the first chorus'],
  ['indian', 'New', 'The whole chorus people wait for, until the singing stops'],
] as const;

const WHICH = [
  ['best', 'Strongest', 'The best time of the catchy part, wherever it is in the song'],
  ['first', 'First time', 'The first time the song gets there: the first chorus or drop that is nearly as good'],
] as const;
/** Which time of the catchy part plays. This device's setting; in a session the host's counts for everybody (`all`). */
export function WhichPart({ all }: { all?: boolean }) {
  const { catchyWhich } = usePrefs();
  return (
    <span className="dm-bars dm-how" role="group" aria-label={all ? 'Which part plays, for everyone' : 'Which part plays'}>
      {WHICH.map(([k, name, say]) => <button key={k} type="button" title={say} aria-pressed={catchyWhich === k} onClick={() => prefs.set({ catchyWhich: k })}>{name}</button>)}
    </span>
  );
}

/** The switch, when a song leaves, and what comes when: the same on Local (this device's setting) and on Remote (the
 *  session's). `dim`: not allowed here (a press asks for it). */
export function CatchyRow({ on, leave, turn, set, how, says, hint, dim }: { on: boolean; leave: Leave; turn: (on: boolean) => void; set: (l: Leave) => void; how?: ReactNode; says: ReactNode; hint: string; dim?: boolean }) {
  return (
    <div className={`dm${dim ? ' is-dim' : ''}`}>
      <label className="dm-on" title="Songs start just before their catchiest part, play until it ends, and give way to the next one">
        <input type="checkbox" role="switch" className="px-switch" checked={on} onChange={(e) => turn(e.target.checked)} />
        <b>Catchy mode</b>
      </label>
      {on ? (
        <>
          <span className="dm-bars" role="group" aria-label="When the next song comes in">
            <button type="button" className="dm-end" title="The lines that lead up to the catchy part, and all of it" aria-pressed={leave === 'end'} onClick={() => set('end')}>Whole part</button>
            {BARS.map((n) => <button key={n} type="button" title={`${n} bars after the catchy part starts`} aria-pressed={leave === n} onClick={() => set(n)}>{n}</button>)}
            <span>bars</span>
          </span>
          {how}
          <p ref={fold} className="dm-say" aria-live="off">{says}</p>
        </>
      ) : (
        <span className="dm-hint">{hint}</span>
      )}
    </div>
  );
}

/** The Queue card's Catchy mode (`dropMode` in the settings, as it was first called): the switch, when a song leaves, and what comes when. */
export function DropRow() {
  const { dropMode, dropBars, dropUntil, catchyPick } = usePrefs();
  return (
    <CatchyRow
      on={dropMode}
      leave={dropUntil === 'end' ? 'end' : dropBars}
      turn={(on) => prefs.set({ dropMode: on })}
      set={(l) => prefs.set(l === 'end' ? { dropUntil: 'end' } : { dropUntil: 'bars', dropBars: l as (typeof BARS)[number] })}
      how={
        <>
        {catchyPick !== 'old' && <WhichPart />}
        <span className="dm-bars dm-how" role="group" aria-label="How the catchy part is found">
          {PICKS.map(([k, name, say]) => <button key={k} type="button" title={say} aria-pressed={(catchyPick === 'old') === (k === 'old')} onClick={() => prefs.set({ catchyPick: k })}>{name}</button>)}
        </span>
        </>
      }
      says={<Says />}
      hint="Just the best parts, blended"
    />
  );
}

function Says() {
  const i = useSyncExternalStore(blend.subscribe, blend.info);
  const at = usePlayerSel((s) => Math.floor(s.position)), away = usePlayerSel((s) => s.sessionMode);
  if (away) return <>This one is for your own queue. The remote mix has its own switch.</>;
  if (!i) return <>On for the songs in your queue. The last one plays to its end.</>;
  if (i.phase === 'crossing') return <>{i.beat ? 'Blending on the beat' : 'Blending'}</>;
  if (i.out === null) return null;
  return <>{i.phase === 'finding' ? 'Finding the catchy part. ' : ''}{`“${i.next}” comes in ${formatDuration(Math.max(0, i.out - at) * 1000)}${i.beat ? ', on the beat' : ''}`}</>;
}
