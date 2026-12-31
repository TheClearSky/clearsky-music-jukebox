import { getSessionPlayer } from '@/player/sessionTrack';
import { playerStore } from '@/player/player';
import { playlistsView } from '@/collections/playlistsView';
import { heldPress } from './heldPress';
import type { TogetherView } from './model';
import { isNewer, missing } from './newest';
import { pageId } from './once';
import { isAnyPower, isPower, POWER_INFO, powerWords } from './powers';
import type { ControlAction, ControlMessage } from './protocol';
import { guestNotices, remote, setRemoteApi } from './remote';
import { live, rememberNames, safeSend, set, slog, state, together, type GuestLive, type TogetherState } from './sessionCore';

/**
 * The guest's half of a session (split from session.ts 2026-12-22, bug-prevention P6): what the host says (jb.now,
 * cover, lyrics, acks, rules, answers), its requests to the host, and its part of refresh().
 */

/** This page's id on its requests to a host (a reload is a new page: once.ts). */
const PAGE = pageId();

/* ---------------- guest ---------------- */

export function attachGuest(l: GuestLive) {
  heldPress.wire({
    away: () => live === l && state.view.kind === 'reconnecting',
    say: (play, here) =>
      guestNotices.push(
        here
          ? play ? `Plays on here. ${hostLabel()} is reconnecting` : `Paused here. ${hostLabel()} is reconnecting; it stops for everyone when they are back`
          : play ? `${hostLabel()} is reconnecting. The song starts when they are back` : `${hostLabel()} is reconnecting. The song stops when they are back`,
      ),
  });
  l.offs.push(() => heldPress.wire(null), () => l.resend.end());
  l.offs.push(
    l.ch.now.on((msg, from) => {
      if (l.hostId && from.memberId !== l.hostId) return;
      if (state.now && state.now.seq >= msg.seq) return; // (time-seeded: a reloaded host goes on higher; X23)
      const cover = msg.track ? (l.covers.get(msg.track.id)?.url ?? (state.now?.track?.id === msg.track.id ? state.cover : null)) : null;
      const lyrics = msg.track ? (l.lyricsById.get(msg.track.id) ?? null) : null;
      rememberNames(msg);
      if (state.now && (msg.tap ?? 0) > (state.now.tap ?? 0)) guestNotices.push(`${hostLabel()} has to press Play on their own device first`);
      set({ now: msg, cover, lyrics });
      if (heldPress.waiting() && state.view.kind === 'live') setTimeout(() => live === l && heldPress.back(), 400); // (the rest of the host's page comes up too)
    }),
  );
  l.offs.push(
    l.ch.cover.on((msg, from) => {
      if (l.hostId && from.memberId !== l.hostId) return;
      if (msg.n !== undefined && !isNewer(msg.n, l.covers.get(msg.id)?.n)) return; // (an older or repeated copy: newest.ts)
      l.covers.set(msg.id, { url: msg.url, n: msg.n ?? 0 });
      while (l.covers.size > 30) l.covers.delete(l.covers.keys().next().value!);
      if (state.now?.track?.id === msg.id) set({ cover: msg.url });
    }),
  );
  l.offs.push(
    l.ch.lyrics.on((msg, from) => {
      if (l.hostId && from.memberId !== l.hostId) return;
      if (msg.n !== undefined && !isNewer(msg.n, l.lyricsById.get(msg.id)?.n)) return;
      l.lyricsById.set(msg.id, msg);
      while (l.lyricsById.size > 8) l.lyricsById.delete(l.lyricsById.keys().next().value!);
      if (state.now?.track?.id === msg.id) set({ lyrics: msg });
    }),
  );
  l.offs.push(
    l.ch.ack.on((msg, from) => {
      if (l.hostId && from.memberId !== l.hostId) return;
      if (!l.resend.answered(msg.id)) return; // (a second copy of an answer: said once already; resend.ts)
      if (msg.ok) return;
      if (msg.need && isPower(msg.need)) return void guestNotices.push(`${hostLabel()} hasn’t allowed ${POWER_INFO[msg.need].name.toLowerCase()}`, { power: msg.need, what: POWER_INFO[msg.need].name.toLowerCase() });
      set({ refused: { reason: msg.reason ?? 'not-allowed', n: (state.refused?.n ?? 0) + 1 } });
    }),
  );
  attachGuestQueue(l);
  // The guest's own player plays on until the session is there; then it is set aside, and comes back with Local.
  let own = false;
  l.offs.push(
    playerStore.subscribe(() => {
      const now = playerStore.get().playing || !!getSessionPlayer()?.media().ownPlaying;
      if (now === own) return;
      own = now;
      slog('own music', { playing: own });
      remote.setHeard(!own);
    }),
  );
}

/* ---------------- M12 WP4 + WP5: guest side ---------------- */

const hostLabel = () => state.now?.host ?? remote.get().host ?? 'The host';

function attachGuestQueue(l: GuestLive) {
  remote.start(state.now?.host ?? '', state.name.trim() || 'Guest');
  const fromHost = (memberId: string) => !l.hostId || memberId === l.hostId;
  l.offs.push(
    l.ch.rules.on((m, from) => {
      if (!fromHost(from.memberId) || (m.n !== undefined && !isNewer(m.n, l.rulesN))) return;
      l.rulesN = m.n;
      remote.rules(m);
    }),
  );
  l.offs.push(
    l.ch.answer.on((m, from) => {
      if (!fromHost(from.memberId) || !isAnyPower(m.power)) return;
      if (!l.answerNew(`${m.id}|${m.power}|${m.ok}`)) return; // (a second copy: said already)
      const what = powerWords(m.power);
      guestNotices.push(m.ok ? `${hostLabel()} allowed ${what}` : `${hostLabel()} said not now to ${what}`);
    }),
  );
  l.offs.push(
    together.subscribe(() => {
      if (live === l && state.now?.host) remote.setHost(state.now.host);
    }),
  );
  const nextId = () => ++l.ctlId;
  setRemoteApi({
    ask(power, what) {
      if (live !== l || !l.hostId) return false;
      let ok = false;
      safeSend(() => (ok = l.ch.ask.send({ id: nextId(), power, what: what.slice(0, 200) }, l.hostId!)));
      if (ok) guestNotices.push(`Asked ${hostLabel()} for ${powerWords(power)}`);
      return ok;
    },
    control: (a) => sendControl(a),
  });
}

/** Guest: may I ask for this playback action? Its powers from the host (M12), or the old switch from an older host. */
export function guestMay(action: ControlAction): boolean {
  const r = remote.get().rules;
  if (r) return r.powers.has(action === 'next' || action === 'prev' || action === 'shuffle' || action === 'repeat' ? 'P2' : 'P1');
  return !!state.now?.allowControl;
}

/** Guest: ask the host's player to do something (the host decides; a refusal comes back as `refused`). */
export function sendControl(action: ControlAction, sec?: number, more: Pick<ControlMessage, 'on' | 'mode'> = {}): boolean {
  const l = live;
  if (!l || l.role !== 'guest' || !l.hostId || !guestMay(action)) return false;
  const a = action === 'toggle' ? (state.now?.playing ? 'pause' : 'play') : action;
  if ((a === 'play' || a === 'pause') && heldPress.hold(a === 'play', () => void sendControl(a))) return true;
  l.ctlId++;
  const msg: ControlMessage = { id: l.ctlId, e: PAGE, action, ...(sec === undefined ? {} : { sec: Math.max(0, sec) }), ...more };
  // (the same copy again until the host answers: resend.ts; the host's once.ts drops a copy it applied)
  l.resend.sent(msg.id, () => live === l && l.hostId && safeSend(() => l.ch.ctl.send(msg, l.hostId!)));
  return l.ch.ctl.send(msg, l.hostId);
}

/** The guest's part of refresh(): ask for everything once per arrival, again while lyrics are missing; open the mix
 *  page on joining; the clock's round trip. */
export function refreshGuest(l: GuestLive, view: TogetherView, patch: Partial<TogetherState>) {
  // Live with the host: ask for everything once per arrival (a reload or a reconnect included), start the clock.
  if (view.kind === 'live' && l.hostId && l.helloFor !== l.hostId) {
    l.helloFor = l.hostId;
    l.ch.hello.send({ want: 'all' }, l.hostId);
  }
  // The host sends a song's cover and lyrics once. A copy can be lost (measured: a resumed tab keeps its member id, and
  // an answer routed down the closed tab's direct path before it times out never arrives), so jb.now names the newest of
  // each and the guest asks again while it holds an older one (newest.ts).
  const t = state.now?.track;
  const miss = view.kind === 'live' && l.hostId && t ? missing({ id: t.id, cn: state.now!.cn, ln: state.now!.ln }, l.covers.get(t.id)?.n, l.lyricsById.get(t.id)?.n) : '';
  if (l.asker.due(miss, Date.now()) && l.hostId) {
    slog('asked again for what did not come', { cover: /\|c/.test(miss), lyrics: /l\d+$/.test(miss) });
    l.ch.hello.send({ want: 'all' }, l.hostId);
  }
  if (view.kind !== 'live') l.helloFor = null;
  // M12 WP4 (D1): on joining, the remote playlist opens in the Playlists tab, once per session (not on reconnects, and
  // not after a reload: that opens the page this tab was on, lib/place.ts).
  if (view.kind === 'live' && !l.openedRemote) {
    l.openedRemote = true;
    remote.setHost(view.peer?.name ?? remote.get().host);
    if (!l.keepPage) playlistsView.open({ kind: 'session', id: 'songs' });
  }
  if (l.hostId) patch.rttMs = l.room.clock(l.hostId).rtt;
}
