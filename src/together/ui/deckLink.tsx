import { useEffect } from 'react';
import { playerStore } from '@/player/player';
import { sessionCover } from '@/library/sessionCovers';
import { place } from '@/lib/place';
import { decks, type DeckModes, type Side } from '@/proto/deck';
import { sessionLib } from '../sessionLib';
import { guestNotices } from '../remote';
import { POWER_INFO } from '../powers';
import { guestMay, together } from '../session';
import { createWatch, type DeviceFacts } from '../invariants';

/** This device's facts for the rules in ../invariants.ts. */
function facts(): DeviceFacts {
  const s = together.get();
  const lib = sessionLib.get();
  const over = s.role === 'none' || s.view.kind === 'ended' || s.view.kind === 'host-left';
  const d = decks.get();
  return {
    role: over ? 'none' : s.role,
    mix: !over && lib && (lib.isHost || lib.head()) ? { mode: lib.mode() } : null,
    deck: { connected: d.connected, side: d.side },
    player: { sessionMode: playerStore.get().sessionMode },
  };
}

const MODE_ASK = { power: 'P2' as const, what: POWER_INFO.P2.name.toLowerCase() };
/** With the session library: one mode per device, Local (its own queue) or Remote (the mix), and its player really is on
 *  that one. So both sides are the player itself; only shuffle, repeat and the next covers are the session's. */
function mixed() {
  const lib = sessionLib.get();
  const s = together.get();
  if (!lib || s.role === 'none' || s.view.kind === 'ended' || s.view.kind === 'host-left') return null;
  if (!lib.isHost && !lib.head()) return null; // (not in yet, or a host without the library)
  const side = lib.mode();
  const may = lib.isHost || guestMay('shuffle');
  const m = side === 'remote' ? lib.modes() : null;
  const modes: DeckModes | null = m && { ...m, may, set: (x) => (may ? lib.setModes(x) : void guestNotices.push(`${s.now?.host ?? 'The host'} hasn’t allowed “${POWER_INFO.P2.name}”`, MODE_ASK)) };
  const next = (lib.queue()?.next ?? []).slice(0, 3).map((x) => ({ id: x.sid, coverId: sessionCover(x.sid), title: x.ti }));
  return { side, modes, next, sig: JSON.stringify([side, modes, next]) };
}
const choose = (side: Side) => void sessionLib.get()?.setMode(side);

export function DeckLink() {
  useEffect(() => {
    let sig = '';
    const look = () => {
      const mix = mixed();
      if (mix) {
        place.set({ side: mix.side });
        const d = decks.get();
        if (mix.sig === sig && d.via === 'mix' && d.side === mix.side) return;
        sig = mix.sig;
        return decks.put({ connected: true, via: 'mix', side: mix.side, modes: mix.modes, next: mix.next });
      }
      // The library is still opening (a start, a join, a reload): the switch is there, on the side it will be on.
      const t = together.get();
      if (t.role !== 'none' && t.view.kind !== 'ended' && t.view.kind !== 'host-left') {
        if (t.role === 'host' || (t.view.kind === 'live' && sessionLib.get())) {
          const side = place.get().side ?? 'remote';
          const d = decks.get();
          if (d.via !== 'opening' || d.side !== side) ((sig = ''), decks.put({ connected: true, via: 'opening', side, modes: null, next: [] }));
        }
        return;
      }
      sig = '';
      decks.end();
    };
    decks.mixChooser(choose);
    look();
    // The rules (../invariants.ts), looked at after every change and twice a second; the browser tests read what stayed broken.
    const watch = createWatch(facts);
    const w = window as unknown as { __jukeboxRules?: { kept: typeof watch.kept; open: typeof watch.open } };
    w.__jukeboxRules = { kept: watch.kept, open: watch.open };
    const tick = setInterval(watch.look, 500);
    const offs = [together.subscribe(look), playerStore.subscribe(look), sessionLib.subscribe(look), ...[together, playerStore, sessionLib, decks].map((x) => x.subscribe(watch.look))];
    return () => {
      decks.mixChooser(null);
      clearInterval(tick);
      offs.forEach((f) => f());
      decks.end();
    };
  }, []);
  return null;
}
