import { useEffect, useState, useSyncExternalStore } from 'react';
import { usePlayerSel } from '@/player/player';
import { useSessionLib } from '@/together/sessionLib';
import { fold } from '@/ui/motion';
import { dark } from './dark';
import { sleepPrefs } from './prefs';
import { addMinutes, calm, calmBack, calmWhyNot, cancelSleep, sleepAfter, sleepView, stopNow } from './run';
import './sleep.css';

const MIN = [15, 30, 45, 60, 90] as const;
const FADES = [[30, '30 s'], [120, '2 min'], [300, '5 min']] as const;

/** A press on a length starts it at once; what is under it can be changed while it runs. */
export function SleepPanel() {
  const v = useSyncExternalStore(sleepView.subscribe, sleepView.get), p = sleepPrefs.use(), lib = useSessionLib();
  const remote = lib?.mode() === 'remote';
  // (own queue: an endless one has no end to wait for)
  const own = usePlayerSel((s) => (s.sessionMode ? '' : s.queue.repeat === 'one' ? 'Repeat one is on' : s.queue.origin === 'radio' ? 'a song radio goes on without end' : ''));
  const any = usePlayerSel((s) => !!s.track);
  const endless = remote ? (lib?.modes()?.repeat === 'one' ? 'Repeat one is on for everyone' : '') : own;
  const list = usePlayerSel((s) => s.queue);
  const [no, setNo] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    void calmWhyNot().then((w) => here && setNo(w)).catch(() => here && setNo('The songs’ measurements could not be read.'));
    return () => void (here = false);
  }, [list, remote]);
  const [picked, setPicked] = useState<number | null>(null);
  const [text, setText] = useState(String(p.own));
  const min = Math.round(Number(text)), good = min >= 1 && min <= 480;
  const go = (m: number) => (setPicked(m), sleepAfter({ min: m }));
  const by = v?.end.by;
  return (
    <div className="sl">
      {lib && (
        <p className="sl-note">
          <b>Only this device goes quiet.</b> The others keep listening.
          {lib.isHost && ' You started this session: if this device goes to sleep, it ends for the others after about 10 minutes.'}
        </p>
      )}
      <div className="sl-line" role="group" aria-label="Stop after">
        <span>Stop after</span>
        <span className="dm-bars">
          {MIN.map((m) => <button key={m} type="button" aria-label={`${m} minutes`} aria-pressed={by === 'time' && picked === m} onClick={() => go(m)}>{m}</button>)}
          <span>min</span>
        </span>
        <form className="dm-bars" onSubmit={(e) => (e.preventDefault(), good && (sleepPrefs.set({ own: min }), go(min)))}>
          <input type="number" inputMode="numeric" min={1} max={480} value={text} aria-label="Your own minutes, 1 to 480" onChange={(e) => setText(e.target.value)} />
          <button type="submit" disabled={!good}>Set</button>
        </form>
        <span className="dm-bars dm-how">
          <button type="button" disabled={!any} aria-pressed={by === 'song'} onClick={() => sleepAfter('song')}>This song</button>
          <button type="button" disabled={!any || !!endless} aria-pressed={by === 'queue'} onClick={() => sleepAfter('queue')}>The queue</button>
        </span>
      </div>
      {endless && <p ref={fold} className="sl-note">{by === 'queue' && endless.startsWith('Repeat one') ? `${endless}: the music stops after this song.` : `The queue has no end now: ${endless}.`}</p>}
      {v && (
        <div ref={fold} className="sl-line" role="group" aria-label="The running timer">
          <span className="dm-bars dm-how">
            {by !== 'queue' && <button type="button" onClick={() => (setPicked(null), addMinutes(15))}>+15 min</button>}
            <button type="button" onClick={stopNow}>Stop now</button>
            <button type="button" onClick={cancelSleep}>{v.fading ? 'Keep playing' : 'Cancel'}</button>
          </span>
        </div>
      )}
      <div className="sl-line" role="group" aria-label="How long it fades">
        <span>Fade</span>
        <span className="dm-bars dm-how">
          {FADES.map(([s, name]) => <button key={s} type="button" aria-pressed={p.fade === s} onClick={() => sleepPrefs.set({ fade: s })}>{name}</button>)}
        </span>
        {by === 'song' && <span>One song: its last 20 s</span>}
      </div>
      <label className={`sl-switch${no ? ' is-off' : ''}`}>
        <input type="checkbox" role="switch" className="px-switch" disabled={!!no} checked={p.calmer && !no} onChange={(e) => (sleepPrefs.set({ calmer: e.target.checked }), e.target.checked ? void calm() : calmBack())} />
        <span><b>Get calmer on the way</b><small>{no ?? 'The songs that wait, from livelier to gentler'}</small></span>
      </label>
      <label className="sl-switch">
        <input type="checkbox" role="switch" className="px-switch" checked={p.dark} onChange={(e) => (sleepPrefs.set({ dark: e.target.checked }), e.target.checked && v && dark.open())} />
        <span><b>Dark screen</b><small>Only a clock. Turn the brightness down yourself</small></span>
      </label>
    </div>
  );
}
