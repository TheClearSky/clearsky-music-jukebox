import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type SyntheticEvent } from 'react';
import { toast } from '@/proto/kit';
import { SoundTargetContext } from '@/proto/sound/shared';
import { FLAT, SoundSchema } from '@/player/sound';
import { getSessionPlayer, type OwnerSound } from '@/player/sessionTrack';
import { createOwnerTarget } from '../../library/ownerTarget';
import { SND_NOW } from '../../library/protocol';
import { REMOTE_SOUND_READ_ONLY } from '../../powers';
import { remoteApi } from '../../remote';
import { useSessionLib, sessionLib } from '../../sessionLib';
import './session.css';

/**
 * The app's normal Sound panel on somebody else's settings, read only (2026-12-20: "The person who added it decides effects
 * etc ... the remote effects are read only"): the song plays on every device with the sound of whoever ADDED it. The panel
 * is handed in (SoundPanel.tsx), reads through SoundTargetContext, and never touches this device's own settings.
 * (REMOTE_SOUND_READ_ONLY = false brings back P11, "Change the sound", as a permission.)
 */
/** What counts as a control (a tap on a heading asks nothing). */
const CONTROL = 'button, [role="slider"], .xb-track, .xs-moonbox, .xs-comet-track, .xs-sky, .xs-planet-wrap, .xb-row';
const MOVES = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', 'Enter', ' ']);

export default function OwnerPanel({ o, children }: { o: OwnerSound; children: ReactNode }) {
  const lib = useSessionLib();
  const known = o.ver >= 0; // (-1: the owner's settings have not arrived yet; editing a guess would overwrite them)
  const may = !REMOTE_SOUND_READ_ONLY && !!lib && lib.may('P11') && known;
  const host = lib?.people().find((p) => p.host)?.name || 'The host';
  const target = useMemo(
    () =>
      createOwnerTarget({
        sound: o.sound,
        locked: true,
        send: (s) => {
          const l = sessionLib.get();
          const row = l?.list().rows.flatMap((r) => r.src).find((x) => x.sid === o.sid);
          const ref = row?.snd.ref ?? getSessionPlayer()?.current()?.snd.ref;
          return l && ref ? l.editSound(o.owner, ref, s) : Promise.resolve({ ok: false, reason: 'not-found' });
        },
        refused: (a) => toast(a.need === 'P11' ? `${sessionLib.get()?.people().find((p) => p.host)?.name || 'The host'} hasn’t allowed changing the sound` : `That did not reach ${o.name}’s device`),
      }),
    [o.sid, o.owner], // eslint-disable-line react-hooks/exhaustive-deps -- one target per song; the rest is read live
  );
  useEffect(() => () => target.end(), [target]);
  useEffect(() => void target.fromOwner(o.sound), [target, o.sound]);
  // The context value changes with the lock, so every control re-renders (aria-disabled).
  const [locked, setLocked] = useState(true);
  useEffect(() => void (target.setLocked(!may), setLocked(!may)), [target, may]);
  const value = useMemo(() => Object.create(target, { locked: { value: locked } }) as typeof target, [target, locked]);

  const ask = () => void remoteApi().ask('P11', `change the sound of “${getSessionPlayer()?.current()?.title ?? 'the song'}”`);
  const offer = () => {
    if (!known) return toast(`Waiting for ${o.name}’s settings`);
    if (REMOTE_SOUND_READ_ONLY) return toast(`${o.name}’s effects are read only: ${o.sid === STREAM ? 'this is the music they send' : 'they added this song'}`);
    toast(`${host} hasn’t allowed changing the sound`, { label: 'Ask', run: ask });
  };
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
                ? `${o.sid === STREAM ? `You hear ${o.name}’s music with ${o.name}’s effects.` : `${o.name} added this song, so everyone hears it with ${o.name}’s effects.`} The volume stays yours.`
                : `Getting ${o.name}’s settings…`
              : `Changes go to ${o.name}’s settings, and everyone hears them, ${o.name} too. Your own sound comes back after this song.`}
          </p>
          {locked && known && !REMOTE_SOUND_READ_ONLY && (
            <button type="button" className="xb-reset ss-ask" onClick={ask}>
              Ask {host} to change it
            </button>
          )}
        </div>
        {children}
      </div>
    </SoundTargetContext.Provider>
  );
}

/** The host's own music, streamed to this device: its effects are in the stream already. They are fetched to be shown. */
const STREAM = 'stream';
export function StreamSound({ children }: { children: ReactNode }) {
  const lib = useSessionLib();
  const host = lib?.people().find((p) => p.host) ?? null;
  const ver = host ? lib?.soundVer(host.id) : undefined;
  const [o, setO] = useState<OwnerSound | null>(null);
  useEffect(() => {
    if (!lib || !host) return;
    let off = false;
    void lib.soundOf(host.id, SND_NOW).then((got) => {
      const p = got && SoundSchema.safeParse(got.sound);
      if (!off) setO({ sid: STREAM, owner: host.id, name: host.name, ver: got && p?.success ? got.ver : -1, sound: p?.success ? p.data : FLAT });
    });
    return () => void (off = true);
  }, [lib, host?.id, host?.name, ver]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!lib || !host) return <p className="xs ss-owner-line">The host’s effects are part of the music you hear. They can’t be changed from here.</p>;
  return <OwnerPanel o={o ?? { sid: STREAM, owner: host.id, name: host.name, ver: -1, sound: FLAT }}>{children}</OwnerPanel>;
}

const Lock = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.5">
    <rect x="2.2" y="5.2" width="7.6" height="5.4" rx="1" />
    <path d="M4 5.2V3.8a2 2 0 0 1 4 0v1.4" />
  </svg>
);
