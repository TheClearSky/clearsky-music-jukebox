import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type SyntheticEvent } from 'react';
import { toast } from '@/proto/kit';
import { SoundTargetContext } from '@/proto/sound/shared';
import { usePlayerSel } from '@/player/player';
import { getSessionPlayer, type OwnerSound } from '@/player/sessionTrack';
import { createOwnerTarget } from '../../library/ownerTarget';
import { SND_NOW } from '../../library/protocol';
import { remoteApi } from '../../remote';
import { useSessionLib, sessionLib } from '../../sessionLib';
import './session.css';

/**
 * The app's normal Sound panel, and its effects editor, on somebody else's settings: a song plays on every device with the
 * sound of whoever ADDED it. Read only until the host allows "Change the sound" (P11); then a change goes to that person's
 * own settings. Everything inside reads through SoundTargetContext and never touches this device's own settings.
 */
const hostName = () => sessionLib.get()?.people().find((p) => p.host)?.name || 'The host';

function useOwnerTarget(o: OwnerSound) {
  const lib = useSessionLib();
  const who = o.by ?? o.owner;
  const known = o.ver >= 0; // (-1: the settings have not arrived yet; editing a guess would overwrite them)
  const allowed = !!lib && lib.may('P11');
  const name = useRef(o.name);
  name.current = o.name;
  const target = useMemo(
    () =>
      createOwnerTarget({
        sound: o.sound,
        locked: true,
        send: (s) => sessionLib.get()?.editSound(who, SND_NOW, s) ?? Promise.resolve({ ok: false, reason: 'not-found' }),
        refused: (a) => toast(a.need === 'P11' ? `${hostName()} hasn’t allowed changing the sound` : `That did not reach ${name.current}’s device`),
      }),
    [who], // eslint-disable-line react-hooks/exhaustive-deps -- one target per person; the rest is read live
  );
  useEffect(() => () => target.end(), [target]);
  useEffect(() => void (known && target.fromOwner(o.sound)), [target, o.sound, known]);
  // The context value changes with the lock, so every control re-renders (aria-disabled).
  const [locked, setLocked] = useState(true);
  useEffect(() => void (target.setLocked(!(allowed && known)), setLocked(!(allowed && known))), [target, allowed, known]);
  const value = useMemo(() => Object.create(target, { locked: { value: locked } }) as typeof target, [target, locked]);
  return { value, locked, known, allowed, who };
}

/** What counts as a control (a tap on a heading asks nothing). */
const CONTROL = 'button, [role="slider"], .xb-track, .xs-moonbox, .xs-comet-track, .xs-sky, .xs-planet-wrap, .xb-row';
const MOVES = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', 'Enter', ' ']);

export default function OwnerPanel({ o, children }: { o: OwnerSound; children: ReactNode }) {
  const { value, locked, known } = useOwnerTarget(o);
  const host = hostName();
  const ask = () => void remoteApi().ask('P11', `change the sound of “${getSessionPlayer()?.current()?.title ?? 'the song'}”`);
  const offer = () => (known ? toast(`${host} hasn’t allowed changing the sound`, { label: 'Ask', run: ask }) : toast(`Waiting for ${o.name}’s settings`));
  const control = (e: SyntheticEvent) => !(e.target as Element | null)?.closest?.('.ss-ask') && (e.target as Element | null)?.closest?.(CONTROL);
  const stop = (e: SyntheticEvent) => e.stopPropagation();
  const guard = locked
    ? {
        onPointerDownCapture: (e: PointerEvent) => void (control(e) && stop(e)),
        onDoubleClickCapture: (e: MouseEvent) => void (control(e) && stop(e)),
        onClickCapture: (e: MouseEvent) => void (control(e) && (stop(e), e.preventDefault(), offer())),
        onKeyDownCapture: (e: KeyboardEvent) => void (control(e) && MOVES.has(e.key) && (stop(e), e.preventDefault(), offer())),
      }
    : {};
  return (
    <SoundTargetContext.Provider value={value}>
      <div className={`ss-owner${locked ? ' is-locked' : ''}`} role="group" aria-label={`${o.name}’s effects${locked ? ', read only' : ''}`} aria-describedby="ss-owner-line" {...guard}>
        <div className="xs ss-owner-line">
          <p id="ss-owner-line">
            <b>
              {locked && <Lock />} {o.name}&rsquo;s effects{locked ? ' · read only' : ''}
            </b>{' '}
            {locked
              ? known
                ? `${o.name} added this song, so everyone hears it with ${o.name}’s effects. The volume stays yours.`
                : `Getting ${o.name}’s settings…`
              : `Changes go to ${o.name}’s own settings, and everyone hears them. Your own effects come back with your songs.`}
          </p>
          {locked && known && (
            <button type="button" className="xb-reset ss-ask" onClick={ask}>
              Ask {host} to let you change it
            </button>
          )}
        </div>
        {children}
      </div>
    </SoundTargetContext.Provider>
  );
}

/** The effects editor on that person's effects. It ends when the song is somebody else's, or the host takes it back. */
export function OwnerEffects({ onEnd, children }: { onEnd: () => void; children: (name: string) => ReactNode }) {
  const now = usePlayerSel((s) => s.ownerSound);
  const last = useRef(now);
  if (now) last.current = now;
  useEffect(() => {
    if (!last.current) onEnd();
  }, [onEnd]);
  return last.current && <OwnerEditor o={last.current} here={!!now} onEnd={onEnd}>{children}</OwnerEditor>;
}
function OwnerEditor({ o, here, onEnd, children }: { o: OwnerSound; here: boolean; onEnd: () => void; children: (name: string) => ReactNode }) {
  const { value, known, allowed, who } = useOwnerTarget(o);
  const first = useRef({ who, name: o.name }).current;
  const why = !here || who !== first.who ? `${first.name}’s song is over, so the editor closed` : known && !allowed ? `${hostName()} no longer allows changing the sound` : null;
  useEffect(() => {
    if (!why) return;
    const t = setTimeout(() => (toast(why), onEnd()), 1500); // (between two songs there is none for a moment)
    return () => clearTimeout(t);
  }, [why, onEnd]);
  return <SoundTargetContext.Provider value={value}>{children(o.name)}</SoundTargetContext.Provider>;
}

const Lock = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.5">
    <rect x="2.2" y="5.2" width="7.6" height="5.4" rx="1" />
    <path d="M4 5.2V3.8a2 2 0 0 1 4 0v1.4" />
  </svg>
);
