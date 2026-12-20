import { useEffect } from 'react';
import { player, playerStore } from '@/player/player';
import { getSessionPlayer } from '@/player/sessionTrack';
import { memberCover, sessionCover } from '@/library/sessionCovers';
import { place } from '@/lib/place';
import { decks, type Deck, type DeckAct, type DeckModes, type Side } from '@/proto/deck';
import { sessionLibraryOn } from '../bytes/flag';
import { sessionLib } from '../sessionLib';
import { guestNotices, remote } from '../remote';
import { POWER_INFO } from '../powers';
import { loadedRun } from '../remoteQueue';
import { guestMay, sendControl, setSessionVolume, sharedPosition, together, unblockAudio } from '../session';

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

/** Fills the bar's decks (proto/deck.tsx) while a session runs: see there for what each side is. */
function build() {
  const s = together.get();
  const p = playerStore.get();
  const over = s.role === 'none' || s.view.kind === 'ended' || s.view.kind === 'host-left';
  if (over) return null;
  const n = s.now;
  const own = s.ownMusic || (!p.sessionMode && p.playing);
  // What is heard now decides the side until the switch is used (a session opens on the remote side: DeckLink).
  const heard: Side = p.sessionMode ? 'remote' : s.role === 'host' ? 'local' : own ? 'local' : 'remote';
  let remoteDeck: Deck | null = null;
  const lib = sessionLib.get();
  const hostId = lib?.people().find((x) => x.host)?.id;
  const offerSkip = () => guestNotices.push(`${n?.host ?? 'The host'} hasn’t allowed “${POWER_INFO.P2.name}”`, { power: 'P2', what: POWER_INFO.P2.name.toLowerCase() });
  const mayModes = s.role === 'host' || guestMay('shuffle');
  if (s.role === 'guest' && !p.sessionMode && n?.track && !n.quiet) {
    const t = n.track;
    const offer = (a: DeckAct) => {
      const w = a === 'next' || a === 'prev' ? 'P2' : 'P1';
      guestNotices.push(`${n.host} hasn’t allowed “${POWER_INFO[w].name}”`, { power: w, what: POWER_INFO[w].name.toLowerCase() });
    };
    remoteDeck = {
      kind: 'remote',
      from: n.host,
      title: t.title,
      artist: t.artist,
      cover: s.cover,
      coverId: hostId ? memberCover(hostId, t.id) : null, // (until the host's own message with the picture is here)
      durationSec: t.durationSec,
      // (own music over it, or the browser waiting for a tap: for this device it is not playing)
      playing: n.playing && !own && !s.stream.blocked,
      position: sharedPosition,
      may: (a) => guestMay(a),
      act(a, sec) {
        if (a === 'play') {
          if (playerStore.get().playing) player.pause();
          if (together.get().stream.blocked) void unblockAudio();
          if (together.get().now?.playing) return;
        }
        if (!guestMay(a)) return offer(a);
        sendControl(a, sec);
      },
      volume: s.volume,
      setVolume: setSessionVolume,
      tint: t.tint ?? null,
      modes: n.modes
        ? {
            ...n.modes,
            may: mayModes,
            set(m) {
              if (!mayModes) return offerSkip();
              if (m.shuffle !== undefined) sendControl('shuffle', undefined, { on: m.shuffle });
              if (m.repeat) sendControl('repeat', undefined, { mode: m.repeat });
            },
          }
        : null,
    };
  }
  let localDeck: Deck | null = null;
  const aside = p.sessionMode ? (getSessionPlayer()?.asideTrack() ?? null) : null;
  if (p.sessionMode && aside) {
    const t = aside.track;
    const back = async () => {
      await sessionLib.get()?.play.leave();
      await getSessionPlayer()?.leaveSession();
    };
    localDeck = {
      kind: 'local',
      from: '',
      title: t.title,
      artist: t.artist,
      cover: null,
      coverId: t.coverId,
      durationSec: t.durationMs / 1000,
      playing: false,
      back,
      position: () => aside.position,
      may: () => true,
      act(a, sec) {
        void back().then(() => {
          if (a === 'next') return player.next();
          if (a === 'prev') return player.prev();
          if (a === 'seek') return player.seek(sec ?? 0);
          return player.play();
        });
      },
    };
  }
  const got = p.sessionMode ? (lib?.modes() ?? null) : null;
  const modes: DeckModes | null = got && { ...got, may: mayModes, set: (m) => (mayModes ? lib!.setModes(m) : offerSkip()) };
  // The Queue button's fan: what everyone hears next (the own player knows the host's own list itself).
  const q = lib?.queue();
  const mix = q ? [...q.next, ...q.song].map((x) => ({ id: x.sid, coverId: sessionCover(x.sid), title: x.ti })) : [];
  const hosts = s.role === 'guest' && hostId && !p.sessionMode && !n?.quiet ? loadedRun(remote.get().cache).filter((x) => p.sessionMode || x.part !== 'now').map((x) => ({ id: x.key, coverId: memberCover(hostId, x.key), title: x.title })) : [];
  const next = lib && (s.role === 'guest' || p.sessionMode || mix.length) ? [...mix, ...hosts].slice(0, 3) : null;
  const sig = JSON.stringify([remoteDeck && { ...remoteDeck, may: [guestMay('play'), guestMay('next')] }, localDeck, modes, next]);
  return { heard, remote: remoteDeck, local: localDeck, modes, next, sig };
}

export function DeckLink() {
  useEffect(() => {
    let sig = '';
    let heard: Side | null = null;
    /** After a reload the player and the session come back one after the other: those changes are not a choice, so the
     *  side this tab was on stays until what was heard then is heard again (or half a minute has passed). */
    let back: { heard?: Side; until: number } | null = null;
    let leaving = false;
    const look = () => {
      const mix = mixed();
      if (mix) {
        place.set({ side: mix.side });
        const d = decks.get();
        if (mix.sig === sig && d.choose === choose && d.side === mix.side) return;
        sig = mix.sig;
        heard = null;
        return decks.set({ connected: true, side: mix.side, choose, remote: null, local: null, modes: mix.modes, next: mix.next });
      }
      // The library is still opening (a start, a join, a reload): the switch is there, on the side it will be on.
      const t = together.get();
      if (sessionLibraryOn() && t.role !== 'none' && !t.stream.live && t.view.kind !== 'ended' && t.view.kind !== 'host-left') {
        if (t.role === 'host' || (t.view.kind === 'live' && sessionLib.get())) decks.set({ connected: true, side: place.get().side ?? 'remote', choose: null, next: [] });
        return;
      }
      // The session's songs are over and the host's own list goes on (streamed): this guest's player lets go of the last
      // session song, so the bar, the queue and the own list are right again.
      const s = together.get();
      if (!leaving && s.role === 'guest' && s.now?.playing && playerStore.get().sessionMode && sessionLib.get() && !sessionLib.get()!.nowNext().now) {
        leaving = true;
        void getSessionPlayer()?.leaveSession().finally(() => ((leaving = false), look()));
      }
      const b = build();
      if (!b) return void ((sig = ''), (heard = null), (back = null), decks.end());
      const first = heard === null;
      if (first && place.get().side) back = { heard: place.get().heard, until: Date.now() + 30_000 };
      const side = first || (b.heard !== heard && !back);
      if (back && (b.heard === back.heard || Date.now() > back.until)) back = null;
      if (!side && b.sig === sig && decks.get().connected) return;
      heard = b.heard;
      sig = b.sig;
      decks.set({ connected: true, choose: null, remote: b.remote, local: b.local, modes: b.modes, next: b.next, ...(side ? { side: first ? (place.get().side ?? 'remote') : b.heard } : {}) });
    };
    const keep = () => decks.get().connected && heard !== null && place.set({ side: decks.get().side, heard: back?.heard ?? heard ?? undefined });
    look();
    const offs = [together.subscribe(look), playerStore.subscribe(look), remote.subscribe(look), sessionLib.subscribe(look), decks.subscribe(keep)];
    return () => {
      offs.forEach((f) => f());
      decks.end();
    };
  }, []);
  return null;
}
