import { place } from '@/lib/place';
import { PENDING_KEY, SAVE_KEY } from './keys';
import { libraryStore } from '@/library/store';
import { playerStore, setOthersListen } from '@/player/player';
import { prefs } from '@/prefs/prefs';
import { codeKind, deriveView, guestLink, type GuestState, heardPosition, inviteLinkFor, relayHosts, startCode } from './model';
import { journal, redact, togetherLog } from './debugLog';
import { createTalk, talk, TALK_CHANNEL, TalkMsgSchema } from './talk';
import { createLogShare, LOG_CHANNEL, LogMsgSchema, SEND_MS, type LogShare } from './logShare';
import { readKnobs } from './bytes/flag';
import { sessionLib } from './sessionLib';
import { getSessionGovernor, getSessionPlayer } from '@/player/sessionTrack';
import type { HeldPower, LibPower } from './powers';
import { startParts } from './parts/run';
import { sessionNotes } from './sessionNotes';
import type { Handoff, HandOffFn, TabClaim } from './tabs';
import { heard, roomNow } from './heard';
import { watchLifecycle } from './lifecycle';
import { createKeepAwake, othersHere } from './keepAwake';
import { createPhoneAlive } from './phoneAlive';
import { BUILD, PROTO, VER_CHANNEL, VerSchema, verAnswer, verDue, type VerHeard, versionNotes } from './wire';
import { createReconnector, type ReconnectResult } from './reconnect';
import { AckSchema, CHANNELS, ControlSchema, CoverSchema, HelloSchema, LyricsSchema, NowSchema } from './protocol';
import { AnswerSchema, AskSchema, M12_CHANNELS, RulesSchema } from './protocol';
import { HOST_SESSION_KEY, hostEvents, hostRules } from './hostRules';
import { guestNotices, remote, setRemoteApi } from './remote';
import { playlistsView } from '@/collections/playlistsView';
import { guestParts, hostParts, idleView, isCurrent, live, NAME_KEY, rememberNames, safeSend, seenNames, set, setLive, sized, sizes, slog, state, together, type GuestLive, type HostLive, type Live, type TogetherState } from './sessionCore';
import { attachHost, sendCover, sendNow, syncRules } from './sessionHost';
import { relayInUse, relaySecrets, relayServersFor } from './relay/relay';
import { speedOf, wayOf, type Way } from './relay/linkWay';
import { attachGuest, refreshGuest } from './sessionGuest';
export { together, useTogether, type TogetherState } from './sessionCore';
export { allowPowerRequest, denyPowerRequest } from './sessionHost';
export { guestMay, sendControl } from './sessionGuest';

/** The browser tests' own relay (e2e/relay.mjs), set only when they build or serve the app; else the public ones. */
const E2E_RELAYS: string[] | undefined = ((u) => (u.length ? u : undefined))(String(import.meta.env.VITE_E2E_RELAYS ?? '').split(',').filter((u) => /^wss?:\/\//.test(u)));

/**
 * M10 Listen together: the session engine (one per page, shared by every Together surface; picker boards swap the UI,
 * never the session). Two devices, no backend: the peer-room library finds the other device over public Nostr relays,
 * connects with WebRTC, and carries our typed messages and a synced clock.
 *
 * PRIVACY (binding): nothing here runs at import. The library is fetched (from this site) when a Together surface
 * opens, so it can name its relays; no relay, STUN server or peer is contacted until the user presses Start or Join,
 * or reloads a page that was already in a session (sessionStorage, this tab only).
 *
 * Every session flows through the remote mix (2026-12-22, option A): the session library (./library, a lazy chunk) lets
 * every device play the shared songs itself, in step. What this file adds around it: the room, the version handshake,
 * what everyone hears said in words (jb.now, the cover, the lyrics: the guest's Together card and the copied log), the
 * guest's requests (jb.ctl, decided by the host's rules), the guest powers (jb.rules / ask / answer), reloads and tabs.
 * (Before that a session could also STREAM the host's player to the guests; that path, its delay measurement and its
 * loudness envelopes are gone.)
 */

type Lib = typeof import('@theclearsky/easy-peer-room');
let libPromise: Promise<Lib> | null = null;
let libSync: Lib | null = null;
/** The parts of a session (parts/list.ts): there once the library is. */
let partList: typeof import('./parts/list') | null = null;
const startAll = (l: Live) => void (l.parts = startParts(l.room, l, partList?.PARTS ?? []));
/** The library chunk and the session's parts (lazy). Fetching them contacts only this site; importing them has no side effects. */
export const loadTogetherLib = () =>
  (libPromise ??= Promise.all([import('@theclearsky/easy-peer-room'), import('./parts/list')]).then(([m, parts]) => {
    partList = parts;
    togetherLog.attach(m.createLogBuffer); // the debug log's store is the library's buffer (0.0.3, ask #13)
    return (libSync = m);
  }));

/** The room code in what someone typed or pasted (a link, a readable code, a long code), or null. The library's own
 *  parser (any `#/<route>/<code>` link, so our `#/listen/<code>` too); null until its chunk has loaded. */
export function parseInvite(input: string): string | null {
  if (!libSync) return null;
  const code = libSync.parseRoomInput(input);
  return code && libSync.isRoomCode(code) ? code : null;
}

const NAMESPACE = 'clearsky-jukebox';

type Saved = { role: 'host' | 'guest'; name: string; code: string; short: boolean; hostId: string | null };

const page = () => `${location.origin}${location.pathname}`;
const save = (s: Saved | null) => {
  try {
    if (s) sessionStorage.setItem(SAVE_KEY, JSON.stringify(s));
    else sessionStorage.removeItem(SAVE_KEY);
  } catch {
    // private mode: no reload resume
  }
};
const readSaved = (): Saved | null => {
  try {
    const raw = sessionStorage.getItem(SAVE_KEY);
    return raw ? (JSON.parse(raw) as Saved) : null;
  } catch {
    return null;
  }
};

/** This tab's way back into the room: our own note and the library's stored copy of it (it keeps that one when a member
 *  is removed). */
const forgetRoom = () => {
  save(null);
  try {
    sessionStorage.removeItem(`${NAMESPACE}.room`);
  } catch {
    // no storage
  }
};

/** A host's or a guest's session (each half's fields filled in from the start: sessionCore.ts `Live`). */
function makeRoom(lib: Lib, name: string, role: 'host', resume?: string | null): HostLive;
function makeRoom(lib: Lib, name: string, role: 'guest', resume?: string | null): GuestLive;
function makeRoom(lib: Lib, name: string, role: 'host' | 'guest', resume?: string | null): Live;
function makeRoom(lib: Lib, name: string, role: 'host' | 'guest', resume: string | null = null): Live {
  const room = lib.createPeerRoom({
    name: name.trim().slice(0, 40) || (role === 'host' ? 'Host' : 'Guest'),
    namespace: NAMESPACE,
    inviteLink: (code) => inviteLinkFor(code, page()),
    // M12 WP2: the library's own diagnostics into the debug log (it masks public IPs; the log masks every IP again).
    logger: togetherLog.logger,
    now: roomNow,
    ...(E2E_RELAYS ? { relays: E2E_RELAYS } : {}),
    // The user's own relay server (TURN), read every time the connections are made (relay/relay.ts).
    turnServers: relayServersFor(lib),
  });
  const ch = {
    now: room.channel(CHANNELS.now, NowSchema),
    cover: room.channel(CHANNELS.cover, CoverSchema),
    lyrics: room.channel(CHANNELS.lyrics, LyricsSchema),
    ack: room.channel(CHANNELS.ack, AckSchema),
    ctl: room.channel(CHANNELS.ctl, ControlSchema),
    hello: room.channel(CHANNELS.hello, HelloSchema),
    ver: room.channel(VER_CHANNEL, VerSchema),
    log: sized(room.channel(LOG_CHANNEL, LogMsgSchema)),
    talk: sized(room.channel(TALK_CHANNEL, TalkMsgSchema)),
    rules: sized(room.channel(M12_CHANNELS.rules, RulesSchema)),
    ask: sized(room.channel(M12_CHANNELS.ask, AskSchema)),
    answer: sized(room.channel(M12_CHANNELS.answer, AnswerSchema)),
  };
  const reconnector = createReconnector({
    // easy-peer-room 0.0.3 (ask #14) tells the other members over the bus that this side restarted, and they drop
    // their old connection to it: our own jb.rst ("restart too") from 0.0.2 days is gone.
    restart: () => room.restartTransport(),
    log: slog,
    silentMs: () => heard.silent(l.role === 'guest' ? (l.hostId ? [l.hostId] : []) : [...l.guestsSeen]),
    awayMs: role === 'guest' ? 3500 : 5000,
    // (2026-12-31: both sides' restarts cut each other's new path, 12 s until there was one. An attempt needs 2-8 s; one that
    // takes longer is not waited for.)
    building: () => {
      const id = state.view.peer?.id ?? (l.role === 'guest' ? l.hostId : null), s = id && libSync ? libSync.getLinkStatus(id) : null;
      return !!s && s.state === 'trying' && Date.now() - s.at < 10_000;
    },
    // The guest first; when its restart did not do it, this side's own try may be the stuck one (measured 2026-12-31: 10 s
    // of nothing, then a path 1 s after the host's restart). The library repairs a path by itself within 4 s, mostly.
    holdAwayMs: role === 'guest' ? 5000 : 8500,
    // A phone suspends a page in the background, so its link is usually dead when it comes back: try soon. A computer does
    // not; there "not direct" is nearly always a page that lags and heals by itself.
    holdMs: typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 3000 : 10_000,
    onBusy: (busy, result) => {
      if (live !== l) return;
      if (busy || result !== 'ok') return void set({ reconnect: { busy, result: busy ? null : (result as Exclude<ReconnectResult, 'ok'>) } });
      // restartTransport resolves as soon as the new connections are being made (~150 ms); the path itself takes some
      // seconds more. "Reconnecting…" stays until `waitForDirect` says the path is back (ask #16), or 15 s pass.
      set({ reconnect: { busy: true, result: null } });
      const peer = state.view.peer?.id ?? (l.role === 'guest' ? l.hostId : null);
      const wait = peer ? room.waitForDirect(peer, 15_000) : Promise.resolve(false);
      const t0 = Date.now();
      void wait.then(
        (ok) => {
          slog('reconnect: waitForDirect', { direct: ok, ms: Date.now() - t0 });
          if (live !== l || !state.reconnect.busy || l.reconnector.busy) return;
          set({ reconnect: { busy: false, result: ok ? null : 'slow' } });
        },
        () => live === l && set({ reconnect: { busy: false, result: 'slow' } }),
      );
    },
  });
  const base = { room, ch, offs: [], timers: [], hostId: null, seenHost: false, hostLeft: false, guestsSeen: new Set<string>(), reconnector, verHeard: new Map<string, VerHeard>(), verSent: new Map<string, number>() };
  const l: Live = role === 'host' ? { ...base, ...hostParts() } : { ...base, ...guestParts() };
  heard.clear();
  slog('session made', { role, build: buildName() });
  l.offs.push(room.subscribe(() => refresh()));
  // Everybody has everybody's debug log (logShare.ts). It stays after the session, for the button.
  const share = createLogShare({
    page: PAGE_ID,
    journal,
    head: () => `page opened: ${new Date(performance.timeOrigin).toISOString()}\nnow: ${new Date().toISOString()}\nua: ${navigator.userAgent}\n${Object.entries(logHead()).map(([k, v]) => `${k}: ${v ?? '-'}`).join('\n')}`,
    clean: (text) => (rememberNames(state.now), redact(text, [...seenNames, ...relaySecrets()])),
    members: () => {
      const snap = room.getSnapshot();
      return live === l && snap.room ? Object.keys(snap.room.members).filter((id) => id !== snap.me.memberId && room.routeTo(id).length > 0) : [];
    },
    send: (m, to) => {
      try {
        return l.ch.log.send(m, to);
      } catch {
        return false;
      }
    },
  });
  others = share;
  // The chat (talk.ts). It starts when the room is there: refresh() calls startTalk.
  l.offs.push(l.ch.log.on((m, from) => void share.heard(m, from.memberId)), share.end);
  l.timers.push(setInterval(() => void share.tick(), SEND_MS));
  l.offs.push(l.ch.talk.on((m, from) => (startTalk(l), l.talk?.heard(m, from.memberId))));
  l.timers.push(setInterval(() => (startTalk(l), l.talk?.tick()), 1000));
  // wire.ts: a member's version; one that has not been told yet gets this page's in return.
  l.offs.push(
    l.ch.ver.on((v, from) => {
      if (live !== l) return;
      const before = l.verHeard.get(from.memberId);
      const was = before?.ver;
      l.verHeard.set(from.memberId, { ver: v, since: before?.since ?? Date.now() });
      if (!was || was.proto !== v.proto || was.build !== v.build) slog('member version', { member: from.memberId.slice(0, 6), proto: v.proto, build: v.build, mine: PROTO });
      // (a member that says it again has not heard ours: wire.ts verAnswer)
      if (verAnswer(l.verSent.get(from.memberId), was)) (l.verSent.set(from.memberId, Date.now()), safeSend(() => l.ch.ver.send({ proto: PROTO, build: BUILD }, from.memberId)));
      refresh();
    }),
  );
  // M12: the library's direct-link status (the rescue that tries a direct path when there is none) into the view + log.
  l.offs.push(lib.subscribeLinkStatus(() => refresh()));
  // M12: the page lifecycle into the log; coming back arms one automatic reconnect (fired from refresh() only if the
  // direct path is gone).
  l.offs.push(
    watchLifecycle(slog, (why, hiddenMs) => {
      if (live !== l) return;
      slog('page back', { why, hiddenMs });
      l.reconnector.arm();
      refresh();
    }),
  );
  // A hidden, silent page of a session is kept awake: the other side's Play must not wait for it (keepAwake.ts). Only
  // while another device is there (Chrome shows its speaker on the tab for it).
  const awake = createKeepAwake({ wanted: () => live === l && othersHere({ role: l.role, guestsOnline: state.guests.filter((g) => g.online).length, view: state.view.kind }), playing: () => playerStore.get().playing || !!state.now?.playing || !!l.parts?.awake(), log: slog });
  l.offs.push(awake.end);
  l.timers.push(setInterval(awake.check, 1000));
  const alive = createPhoneAlive({ playing: () => live === l && playerStore.get().playing, log: slog });
  l.offs.push(alive.end, playerStore.subscribe(alive.check));
  l.timers.push(setInterval(alive.check, 1000));
  l.offs.push(
    room.onPeer((e) => {
      // The host ended the room on purpose (`leave({ end: true })`); a dropped host may still come back.
      if (e.type === 'gone' && e.reason === 'ended' && l.role === 'guest' && (!l.hostId || e.memberId === l.hostId)) l.hostLeft = true;
      slog(`peer ${e.type}`, { member: e.memberId?.slice(0, 6) ?? null, direct: e.direct, ...(e.type === 'gone' ? { reason: e.reason } : {}) });
      // A guest's path came back (a new connection, or the old one revived after the phone thawed): tell it what plays
      // at once, without waiting for the 4 s beat.
      if (l.role === 'host' && e.type === 'active' && e.memberId && l.lastSent && live === l) {
        sendNow(l, e.memberId);
        void sendCover(l, e.memberId);
      }
      refresh();
    }),
  );
  l.timers.push(setInterval(() => refresh(), 1000));
  // Which way each link goes (direct, or through a relay on either side): asked of the connections themselves.
  l.timers.push(setInterval(() => void readWays(l), 5000));
  // M13 session library: every session flows through the shared mix (2026-12-22: the stream-only session is gone).
  {
    void import('./bytes/swBridge').then((m) => m.registerSessionSw());
    const onHostGone = () => void hostGone(l);
    // (an open question of the session before this one is settled first: its bytes lie in the same place)
    l.bytes = Promise.all([import('./bytes/attach'), import('./leftover').then((x) => x.settleMix()).catch(() => {})]).then(
      ([m]) => m.attachSessionBytes(room, slog, { resumed: !!resume }),
      (e) => (slog('bytes: attach failed', { error: e instanceof Error ? e.message : String(e) }), null),
    );
    l.library = l.bytes.then((b) =>
      import('./library/attach').then(
        (m) => m.attachSessionLibrary(room, role, b, slog, { resume, onHostGone, local: !!resume && place.get().side === 'local' }), // endSession's `then` ends it even if it attaches late
        (e) => (slog('library: attach failed', { error: e instanceof Error ? e.message : String(e) }), null),
      ),
    );
    // WP-H: the screens see the library from here on (the session page, the song menus, the Sound card).
    const gone = () => live !== l;
    void Promise.all([l.library, import('./ui/session/menu'), import('./ui/session/onRemote')]).then(([x, m]) => {
      if (gone()) return;
      if (x) {
        sessionLib.set(x, m.sessionUi);
        const c = l.room.getSnapshot().code ?? state.code;
        void Promise.all([l.bytes, import('./leftover')]).then(([b, left]) => !gone() && ((l.left = left), left.watchMix(c ?? 'session', x, b ?? null)));
        return;
      }
      void libraryFailed(l); // its code did not load: there is no other way to take part
    }, () => !gone() && void libraryFailed(l));
  }
  return l;
}

/** The session's own code (the library chunks) did not load or attach: the session cannot run here. */
async function libraryFailed(l: Live) {
  if (live !== l) return;
  slog('library: not loaded, session ended here', {});
  await endSession();
  set({ error: 'Listen together could not load here. Check the connection, reload the page and try again.' });
}

/** Recompute the view from the room (and react to its changes: stream targets, hello, clock). */
function refresh() {
  const l = live;
  if (!l) return;
  const snap = l.room.getSnapshot();
  const members = snap.room ? Object.values(snap.room.members).map((m) => ({ id: m.id, name: m.name })) : [];
  const me = snap.me.memberId;
  if (l.role === 'guest' && snap.status.kind === 'in-room' && !l.hostId && snap.room) {
    l.hostId = snap.room.owner;
    const saved = readSaved();
    if (saved) save({ ...saved, hostId: l.hostId });
  }
  const direct = new Set(members.filter((m) => m.id !== me && l.room.isDirect(m.id)).map((m) => m.id));
  if (l.role === 'guest' && l.hostId && snap.online.has(l.hostId)) l.seenHost = true;
  if (l.role === 'host') for (const m of members) if (m.id !== me && snap.online.has(m.id)) l.guestsSeen.add(m.id);
  if (l.role === 'guest' && l.hostId && snap.departed.get(l.hostId) === 'ended') l.hostLeft = true;
  // Ended for good: a reload must not try to come back (the library has cleared its stored room too).
  if (l.role === 'guest' && (snap.status.kind === 'ended' || l.hostLeft) && readSaved()) save(null);
  if (snap.status.kind === 'kicked') forgetRoom(); // M13 WP-G: removed = out, also after a reload
  // Over for this device: its parts end (parts/part.ts), then its queue can go on here (leftover.ts).
  if (l.role === 'guest' && (snap.status.kind === 'ended' || snap.status.kind === 'kicked' || l.hostLeft)) l.parts?.end(snap.status.kind === 'kicked' ? 'removed' : 'ended'), askLeft(l, snap.status.kind === 'kicked'), l.talk?.end();
  const view = deriveView({
    role: l.role,
    status: snap.status as ViewInputStatus,
    me,
    owner: snap.room?.owner ?? null,
    members,
    online: snap.online,
    requests: snap.requests,
    direct,
    hostId: l.hostId,
    seenHost: l.seenHost,
    hostLeft: l.hostLeft,
    guestsSeen: l.guestsSeen,
  });
  // wire.ts: tell each member that can be reached which version this page speaks (once per arrival: one that drops is
  // forgotten, so a reloaded page is asked again); one that stays silent runs an older build.
  // (Only over a direct path to a member that is in: sent while a guest still knocks, it slowed every join from 8 s to
  // 34 s, measured 2026-12-21.)
  const reach = new Set(members.filter((m) => m.id !== me && snap.online.has(m.id) && direct.has(m.id) && (l.role === 'host' || view.kind === 'live')).map((m) => m.id));
  const verNow = Date.now();
  for (const id of reach) {
    if (!l.verHeard.has(id)) l.verHeard.set(id, { ver: null, since: verNow });
    // (Marked first and sent after this refresh: a send can make the room report a change at once, and a refresh inside
    // this one sent again and again: joins took 34 s instead of 10, measured 2026-12-21. Sent again every 2 s while
    // unanswered, wire.ts verDue: this runs every second.)
    if (verDue(l.verSent.get(id), l.verHeard.get(id)!, verNow)) (l.verSent.set(id, verNow), queueMicrotask(() => live === l && safeSend(() => l.ch.ver.send({ proto: PROTO, build: BUILD }, id))));
  }
  for (const id of [...l.verHeard.keys()]) if (!reach.has(id)) (l.verHeard.delete(id), l.verSent.delete(id));
  const hostVer = l.role === 'guest' && l.hostId ? l.verHeard.get(l.hostId)?.ver : null;
  if (hostVer) remote.setHostProto(hostVer.proto);
  const versions = versionNotes(members.filter((m) => reach.has(m.id)).map((m) => ({ id: m.id, name: m.name })), l.verHeard, Date.now());
  // The host's name outlives the host: once it has left, the room no longer lists it.
  if (l.role === 'guest') {
    if (view.peer && view.kind === 'live') l.hostName = view.peer.name;
    if (view.kind === 'host-left' || view.kind === 'reconnecting') {
      const name = l.hostName ?? state.now?.host;
      if (name && (!view.peer || view.peer.name === 'The host')) view.peer = { id: view.peer?.id ?? l.hostId ?? 'host', name };
    }
  }
  const code = snap.code ?? state.code;
  const patch: Partial<TogetherState> = { view, code, link: code ? inviteLinkFor(code, page()) : null };
  if (JSON.stringify(versions) !== JSON.stringify(state.versions)) patch.versions = versions;
  if (l.role === 'host') {
    // M12 WP5: the guests (for per-guest exceptions) and each online guest's powers (sent when they change).
    const guests = members.filter((m) => m.id !== me).map((m): GuestState => {
      const online = snap.online.has(m.id);
      return { id: m.id, name: m.name, online, link: guestLink({ online, direct: direct.has(m.id), seen: l.guestsSeen.has(m.id), trying: libSync?.getLinkStatus(m.id)?.state === 'trying' }) };
    });
    if (JSON.stringify(guests) !== JSON.stringify(state.guests)) patch.guests = guests;
    syncRules(l);
  } else {
    refreshGuest(l, view, patch);
  }
  // M12: the direct-link status for the other device (the library's rescue), for the copy and the log.
  const ls = view.peer && libSync ? libSync.getLinkStatus(view.peer.id) : null;
  const link = ls ? { state: ls.state, feasible: ls.feasible ?? null, reason: ls.reason ?? null, nextTryAt: ls.state === 'failed' ? (ls.nextTryAt ?? null) : null } : null;
  const linkSig = link ? `${link.state}|${link.feasible}|${link.reason}|${link.nextTryAt}` : 'none';
  if (linkSig !== l.loggedLink) {
    if (link || l.loggedLink) slog('link status', link ? { ...link, nextTryAt: undefined, retryInS: link.nextTryAt ? Math.round((link.nextTryAt - Date.now()) / 1000) : null, plan: ls?.plan ?? null } : { state: 'none' });
    l.loggedLink = linkSig;
    patch.linkStatus = link;
  }
  // M12: view changes into the log; the armed automatic reconnect fires here when the path is not direct.
  const sig = `${view.kind}|${view.direct}`;
  if (sig !== l.logged) {
    slog('view', { kind: view.kind, direct: view.direct, status: snap.status.kind, members: members.length, online: snap.online.size });
    l.logged = sig;
  }
  // Direct again (or the session moved on): "Reconnecting…" and any old result line go away.
  const settled = (view.kind === 'live' && view.direct) || (view.kind !== 'live' && view.kind !== 'reconnecting');
  if (settled && (state.reconnect.result || (state.reconnect.busy && !l.reconnector.busy))) {
    patch.reconnect = { busy: false, result: null };
    if (state.reconnect.busy) slog('reconnect: direct again');
  }
  // (a reconnect renews the link to every guest: by itself it does so only when it reaches none of them)
  const notDirect = (view.kind === 'live' && !view.direct && !(patch.guests ?? state.guests).some((g) => g.link === 'direct')) || view.kind === 'reconnecting';
  // (A path that still reads direct right after the page comes back may die a few seconds later: the arm window waits.)
  void l.reconnector.check(notDirect);
  if (patch.guests || patch.versions || patch.reconnect || 'linkStatus' in patch || view.kind !== state.view.kind || view.direct !== state.view.direct || view.requests.length !== state.view.requests.length || view.peer?.id !== state.view.peer?.id || view.peer?.name !== state.view.peer?.name || code !== state.code || ('rttMs' in patch && patch.rttMs !== state.rttMs)) set(patch);
}
/** The question at a session's end. True: what was received waits for its answer. */
const askLeft = (l: Live, removed = false) => l.left?.endMix({ removed, leave: async () => void (live === l && (await endSession())) }) ?? false;
type ViewInputStatus = Parameters<typeof deriveView>[0]['status'];

/* ---------------- what the UI calls ---------------- */

/** Load the library chunk (no network beyond this site): the relay list for the privacy line. */
export async function prepareTogether(): Promise<void> {
  if (state.ready) return;
  const lib = await loadTogetherLib();
  set({ ready: true, relays: relayHosts(E2E_RELAYS ?? lib.DEFAULT_NOSTR_RELAYS) });
}

export function setTogetherName(name: string) {
  try {
    localStorage.setItem(NAME_KEY, name.slice(0, 40));
  } catch {
    // stays for this page only
  }
  set({ name: name.slice(0, 40) });
}

/** Start a session as the host: a short readable code by default; `long`: a long random one (more private on public
 *  relays). The code is checked before `create()` (which throws on anything that is not a room code). */
export async function startSession(opts: { long?: boolean } = {}): Promise<void> {
  await resuming; // a session this tab was in is coming back: never race it
  if (live || state.busy) return;
  set({ busy: true, error: null, pending: null });
  try {
    const lib = await loadTogetherLib();
    const wanted = startCode(!!opts.long);
    if (wanted !== undefined && !lib.isRoomCode(wanted)) throw new TypeError('Could not make a room code.');
    place.set({ side: undefined, heard: undefined, where: null, mixQ: '' });
    const l = makeRoom(lib, state.name, 'host');
    setLive(l);
    set({ role: 'host', ready: true, relays: relayHosts(l.room.relaysInUse), short: !opts.long, now: null, cover: null, lyrics: null, resumed: false });
    attachHost(l);
    startAll(l);
    slog('start pressed', { long: !!opts.long });
    const code = await l.room.create(wanted);
    // Started: everything shows the remote side (2026-12-20), the same as for a guest who joins.
    if (live === l) playlistsView.open({ kind: 'session', id: 'songs' });
    save({ role: 'host', name: state.name, code, short: codeKind(code) === 'short', hostId: null });
    const tab = await claimSession(code); // a new room: no other tab can have it
    if (isCurrent(l)) l.tab = tab || null;
    else if (tab) tab.release();
    refresh();
  } catch (e) {
    slog('session failed', { error: e instanceof Error ? e.message : String(e) });
    await endSession();
    set({ error: e instanceof Error ? e.message : String(e) });
  } finally {
    set({ busy: false });
  }
}

/** Join a session from a link or a code (the host lets you in). */
export async function joinSession(input: string): Promise<boolean> {
  await resuming;
  if (live || state.busy) return false;
  // `join()` throws on anything that is not a room code: read and check the input first.
  await loadTogetherLib();
  const code = parseInvite(input);
  if (!code) {
    set({ error: 'That is not a Listen together link or code.' });
    return false;
  }
  set({ busy: true, error: null, pending: null });
  let tab: TabClaim | null | false = null;
  try {
    const lib = await loadTogetherLib();
    tab = await claimSession(code);
    if (tab === false) return false; // this session is active in another tab (the note says so)
    place.set({ side: undefined, heard: undefined, where: null, mixQ: '' });
    const l = makeRoom(lib, state.name, 'guest');
    setLive(l);
    l.tab = tab;
    set({ role: 'guest', ready: true, relays: relayHosts(l.room.relaysInUse), short: codeKind(code) === 'short', code, now: null, cover: null, lyrics: null, rttMs: null });
    attachGuest(l);
    startAll(l);
    save({ role: 'guest', name: state.name, code, short: codeKind(code) === 'short', hostId: null });
    slog('join pressed', { short: codeKind(code) === 'short' });
    await l.room.join(code);
    refresh();
    return true;
  } catch (e) {
    slog('session failed', { error: e instanceof Error ? e.message : String(e) });
    await endSession();
    if (tab) tab.release();
    set({ error: e instanceof Error ? e.message : String(e) });
    return false;
  } finally {
    set({ busy: false });
  }
}

/* ---------------- M13 WP-G: one active tab per session (flag only; tabs.ts) ---------------- */

/** What a reload of this tab would find: handed to the tab that takes over. */
const HANDOFF_KEYS = (k: string) => k === SAVE_KEY || k === HOST_SESSION_KEY || k === `${NAMESPACE}.room` || k.startsWith('clearsky-music-jukebox-session-library-');
async function handOver(l: Live, code: string): ReturnType<HandOffFn> {
  if (live !== l) return null;
  (await Promise.race([l.library, new Promise<null>((r) => setTimeout(() => r(null), 500))]))?.saveNow();
  const out: Handoff = {};
  for (let i = 0; i < sessionStorage.length; i++) {
    const k = sessionStorage.key(i);
    if (k && HANDOFF_KEYS(k)) out[k] = sessionStorage.getItem(k) ?? '';
  }
  slog('tab: handed the session to another tab', { role: l.role });
  const closed = closeSession('silent').then(() => sessionNotes.set({ otherTab: { code, busy: false, failed: false } }));
  return { data: out, closed };
}
function lostTab(code: string) {
  slog('tab: another tab took the session');
  void closeSession('silent').then(() => sessionNotes.set({ otherTab: { code, busy: false, failed: false } }));
}
/** The right to run this session in this tab; `false` = another tab has it. `null`: no such rule here (knob off). */
async function claimSession(code: string): Promise<TabClaim | null | false> {
  if (readKnobs().oneTab === false) return null;
  const tabs = await import('./tabs').catch(() => null);
  if (!tabs) return null;
  const c = await tabs.claimTab(code, async () => (live ? handOver(live, code) : null), () => lostTab(code));
  if (!c) slog('tab: this session is active in another tab');
  sessionNotes.set({ otherTab: c ? null : { code, busy: false, failed: false } });
  return c ?? false;
}
/** "Use this tab": the other tab lets go, and this one comes back as after a reload. */
export async function useThisTab(): Promise<void> {
  const n = sessionNotes.get().otherTab;
  if (!n || n.busy || live || state.busy) return;
  sessionNotes.set({ otherTab: { ...n, busy: true, failed: false } });
  const tabs = await import('./tabs').catch(() => null);
  const got = await tabs?.takeTab(n.code, async () => (live ? handOver(live, n.code) : null), () => lostTab(n.code));
  if (!got) return sessionNotes.set({ otherTab: { ...n, busy: false, failed: true } });
  try {
    for (const [k, v] of Object.entries(got.handoff ?? {})) if (HANDOFF_KEYS(k)) sessionStorage.setItem(k, v);
    hostRules.reread();
  } catch {
    // no storage: joining again below
  }
  sessionNotes.set({ otherTab: null });
  const saved = readSaved();
  slog('tab: took the session over', { handoff: !!got.handoff });
  if (saved?.code === n.code) return void (await (resuming = resumeSaved(saved, got.claim)));
  got.claim.release();
  await joinSession(n.code);
}
/** The host has been unreachable for too long (a crash, a closed tab): the session is over for this guest (Q4). */
async function hostGone(l: Live) {
  if (live !== l) return;
  const who = (l.role === 'guest' ? l.hostName : null) ?? 'The host';
  await endSession();
  const text = `${who} didn’t come back, so the session ended here`;
  guestNotices.push(text);
  if (!live) set({ error: text }); // (with "Copy debug log", where a session starts)
}

/** Host: remove a guest from the session: it is out, its songs leave the list, and its device deletes what it got from the
 *  session. A guest who is here cannot come back in; one who is away may ask again. */
export async function removeGuest(id: string): Promise<void> {
  const l = live;
  if (l?.role !== 'host') return;
  const guest = state.guests.find((g) => g.id === id);
  const name = guest?.name ?? 'The guest';
  slog('guest removed', { member: id.slice(0, 6), online: !!guest?.online });
  await (await l.room.ready()).kick(id, { ban: guest?.online ?? true });
  sessionLib.get()?.forget(id);
  hostEvents.push(`${name} was removed from the session`);
}

/** Host: `id` (here, or knocking) is the person who was here as `old` in another browser: one row instead of two, with
 *  the same rules. The songs the old one shared stay in the mix, as after a guest leaves. */
export async function samePerson(old: readonly string[], id: string): Promise<void> {
  const l = live;
  if (l?.role !== 'host') return;
  const room = await l.room.ready();
  const isIn = () => !!l.room.getSnapshot().room?.members[id];
  if (!isIn()) await l.room.approve(id);
  if (live !== l || !isIn()) return; // (it stopped knocking: nothing is taken away)
  const lib = sessionLib.get();
  for (const o of old) {
    if (state.guests.find((g) => g.id === o)?.online) continue; // (back meanwhile: then it is somebody else, or both are open)
    for (const [p, v] of Object.entries(hostRules.get().exceptions[o] ?? {}) as [HeldPower, boolean][]) if (hostRules.get().exceptions[id]?.[p] === undefined) hostRules.setGuestPower(id, p, v);
    for (const [p, v] of Object.entries(lib?.guestRule(o) ?? {}) as [LibPower, boolean][]) if (lib?.guestRule(id)[p] === undefined) lib?.setGuest(id, p, v);
    hostRules.clearGuest(o);
    slog('guest is the same person', { old: o.slice(0, 6), now: id.slice(0, 6) });
    await room.kick(o, { ban: false });
  }
}

/** The chat of a session begins once the room knows this device (a guest: once it was let in). */
function startTalk(l: Live) {
  const snap = l.room.getSnapshot();
  const me = snap.me.memberId;
  if (l.talk || live !== l || !snap.room?.members[me]) return;
  const nameOf = (id: string) => sessionLib.get()?.nameOf(id) || snap.room?.members[id]?.name || 'Someone';
  let store: Storage | null = null;
  try {
    store = sessionStorage;
  } catch {
    // no storage: a reload forgets the chat
  }
  l.talk = createTalk({
    room: state.code ?? '',
    me,
    store,
    clock: hostNow,
    sure: () => l.role === 'host' || (!!l.hostId && l.room.clock(l.hostId).now() !== null),
    members: () => {
      const s = l.room.getSnapshot();
      return live === l && s.room ? Object.keys(s.room.members).filter((id) => id !== me && l.room.routeTo(id).length > 0).map((id) => ({ id, name: s.room?.members[id]?.name || nameOf(id) })) : [];
    },
    send: (m, to) => {
      try {
        return l.ch.talk.send(m, to);
      } catch {
        return false;
      }
    },
    changed: talk.set,
  });
  talk.use(l.talk);
  l.talk.start();
}

/** Leave (guest) or stop (host). The host's Stop ends the room for everyone (`leave({ end: true })`), so the guest sees
 *  "ended" at once; a guest's leave is a plain leave. */
export const endSession = (): Promise<void> => closeSession('leave');
/** `silent`: another tab of this browser carries the session on: no goodbye to the room, nothing ends for the others.
 *  The order is fixed: microphones closed, games ended, the recap's note closed (the parts, parts/part.ts END_ORDER), then
 *  the mix is read for "Keep listening here?" while the library still has it, then the room is left, then the parts hear
 *  `left` (the recap shows itself after that and after the question). Nothing here waits for the person's answer: the
 *  answer waits for this. */
async function closeSession(how: 'leave' | 'silent'): Promise<void> {
  const l = live;
  setLive(null);
  save(null);
  if (l) {
    slog('session end', { role: l.role, view: state.view.kind });
    l.parts?.end(how === 'silent' ? 'silent' : 'left');
    const keep = how === 'leave' && askLeft(l);
    sessionLib.set(null);
    if (playlistsView.get().open?.kind === 'session') playlistsView.close();
    // M12: the guest's powers go (guest); exceptions, requests and tags go (host; the rule stays, the last choice).
    if (l.role === 'guest') {
      remote.end();
      setRemoteApi(null);
    } else hostRules.endSession();
    l.talk?.end(how === 'silent');
    talk.use(null);
    for (const off of l.offs) off();
    for (const t of l.timers) clearInterval(t);
    if (l.role === 'host') setOthersListen(false);
    for (const c of Object.values(l.ch)) c.close();
    // M13: delete every received byte (memory + OPFS) when the session ends or this member leaves (after the question).
    const wiped = [l.bytes?.then((b) => b?.end({ keep })), l.library?.then((x) => x?.end())].map((p) => p?.catch(() => {}));
    if (l.hostId) l.room.clock(l.hostId).stop();
    if (how === 'silent') await Promise.resolve(l.room.session?.leave({ silent: true })).catch(() => {});
    else await l.room.leave(l.role === 'host' ? { end: true } : {}).catch(() => {});
    if (how === 'silent') await Promise.race([Promise.all(wiped), new Promise((r) => setTimeout(r, 1500))]); // (the next tab starts with an empty cache folder)
    l.tab?.release();
  }
  set({ role: 'none', view: idleView, code: null, link: null, now: null, cover: null, lyrics: null, resumed: false, rttMs: null, refused: null, linkStatus: null, reconnect: { busy: false, result: null }, guests: [], ways: {} });
  l?.parts?.left();
}

export const approveGuest = (id: string) => void live?.room.approve(id);
export const rejectGuest = (id: string) => void live?.room.reject(id);
/** The old "Let guests control" switch (boards a / b): on = DJ together, off = Listen only (M12 WP5). */
export const setGuestControl = (on: boolean) => (prefs.set({ togetherGuestControl: on }), hostRules.setPreset(on ? 'dj' : 'listen'));

/**
 * Picker boards only (round m12r1): show the host's popover as if a guest were listening (no room, nothing goes
 * online; `null` puts the idle state back). The app never calls it.
 */
export function demoTogether(kind: 'host' | null, guest = 'Pocket') {
  if (live) return;
  if (!kind) return void set({ role: 'none', view: idleView, now: null, guests: [] });
  const t = libraryStore.get().tracks[0];
  const id = 'demo-guest';
  set({
    role: 'host',
    ready: true,
    guests: [{ id, name: guest, online: true, link: 'direct' }],
    view: { ...idleView, kind: 'live', peer: { id, name: guest }, direct: true },
    now: t ? { v: 1, seq: 1, track: { id: t.trackKey.slice(0, 200), title: t.title, artist: t.artist, durationSec: t.durationMs / 1000 }, playing: false, position: 0, at: Date.now(), rate: 1, upNext: [], sections: [], allowControl: true, host: state.name || 'Host' } : null,
  });
}

/** M12 WP1: "Reconnect now": fresh WebRTC connections without leaving (one at a time; the result lands in `reconnect`). */
export function reconnectNow(): Promise<ReconnectResult | null> {
  const l = live;
  if (!l) return Promise.resolve(null);
  slog('reconnect button', { view: state.view.kind, direct: state.view.direct });
  return l.reconnector.now();
}

/** The entry script's file name (it changes with every build): which version of the app wrote the log. */
function buildName(): string {
  if (typeof document === 'undefined') return '';
  const src = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.src ?? '';
  return src ? (src.split('/').pop()?.split('?')[0] ?? '') : 'dev server';
}

/** This page, among a device's pages (a reload is a new one). */
const PAGE_ID = Math.random().toString(36).slice(2, 10).padEnd(8, '0');
/** The other devices' logs of the last session on this page. */
let others: LogShare | null = null;
/** This device's log and everyone else's, their newest lines too when they answer soon. */
export async function everyonesLog(): Promise<{ text: string; devices: number }> {
  if (live) await others?.fresh(1500);
  return { text: debugLogText() + (others?.text() ?? ''), devices: 1 + (others?.count() ?? 0) };
}

/** M12 WP2: the debug log as text, for "Copy debug log": a header, then the lines. No song names, no full IPs. */
export function debugLogText(): string {
  rememberNames(state.now);
  return togetherLog.format(logHead(), [...seenNames, ...relaySecrets()]);
}
function logHead(): Record<string, string | number | boolean | null | undefined> {
  const s = state;
  const nav = typeof navigator === 'undefined' ? null : navigator;
  const conn = (nav as (Navigator & { connection?: { effectiveType?: string; type?: string } }) | null)?.connection;
  return {
      app: `clearsky-music-jukebox ${buildName() || import.meta.env.MODE}`,
      role: s.role,
      view: `${s.view.kind}${s.view.kind === 'live' ? (s.view.direct ? ' direct' : ' no audio path') : ''}`,
      'direct link': s.linkStatus ? `${s.linkStatus.state}${s.linkStatus.feasible === false ? ' (not possible)' : ''}${s.linkStatus.nextTryAt ? ` · next try in ${Math.max(0, Math.round((s.linkStatus.nextTryAt - Date.now()) / 1000))} s` : ''}${s.linkStatus.reason ? ` · ${s.linkStatus.reason}` : ''}` : null,
      reconnect: s.reconnect.busy ? 'running' : (s.reconnect.result ?? 'idle'),
      rttMs: s.rttMs === null ? null : Math.round(s.rttMs),
      // (the relay server's host only: its username and password are replaced below, relaySecrets)
      'relay server': relayInUse() ? (relayInUse()!.url.match(/^turns?:([^:?/\s,]+)/i)?.[1] ?? 'yes') : 'none',
      ways: Object.values(s.ways).join(' ') || null,
      visibility: typeof document === 'undefined' ? '' : document.visibilityState,
      online: nav?.onLine ?? null,
      network: conn ? `${conn.type ?? '?'} ${conn.effectiveType ?? ''}`.trim() : null,
      'media session': nav && 'mediaSession' in nav ? nav.mediaSession.playbackState : 'none',
      ...live?.parts?.logHead(),
  };
}

/** How fast each link really is, into the log every 30 s while something moves on it. */
const speeds = new WeakMap<RTCPeerConnection, { at: number; out: number; in: number }>();
function noteSpeed(id: string, pc: RTCPeerConnection, s: ReturnType<typeof speedOf>) {
  if (!s) return;
  const was = speeds.get(pc);
  const t = Date.now();
  if (was && t - was.at < 29_000) return;
  speeds.set(pc, { at: t, out: s.out, in: s.in });
  if (!was) return;
  const kBps = (n: number) => Math.round((n / (t - was.at)) * 10) / 10;
  const [out, inn] = [kBps(s.out - was.out), kBps(s.in - was.in)];
  if (out + inn >= 0.5) slog('link speed', { member: id.slice(0, 6), outKBps: out, inKBps: inn, rttMs: s.rttMs, ...(s.relay ? { relay: s.relay } : {}) });
}

/** Each member's link: direct between the two networks, or through a relay (TURN) on one side (relay/linkWay.ts). */
async function readWays(l: Live) {
  const snap = l.room.getSnapshot();
  const me = snap.me.memberId;
  const peers = (l.room.transportRoom?.media as { getPeers?: () => Record<string, RTCPeerConnection> } | null | undefined)?.getPeers?.() ?? {};
  const ways: Record<string, Way> = {};
  for (const id of Object.keys(snap.room?.members ?? {})) {
    if (id === me) continue;
    for (const p of l.room.routeTo(id)) {
      const pc = peers[p];
      if (!pc) continue;
      try {
        const stats = [...((await pc.getStats()).values() as Iterable<{ id: string; type: string }>)];
        const way = wayOf(stats);
        noteSpeed(id, pc, speedOf(stats));
        if (way !== 'linked') ways[id] = way;
        break;
      } catch {
        // closed meanwhile
      }
    }
  }
  if (live !== l || JSON.stringify(ways) === JSON.stringify(state.ways)) return;
  for (const [id, way] of Object.entries(ways)) if (state.ways[id] !== way) slog('link way', { member: id.slice(0, 6), way });
  set({ ways });
}

/** Host: the one tap after a reload: this device's sound starts inside it (the room plays on by its own timeline). */
export function hostResumeAudio() {
  if (live?.role !== 'host') return;
  // M13 WP-G: a session song: the room plays on by its own timeline; only this device's sound waits for the tap
  // (a toggle would pause everyone).
  if (wakeSessionSound()) return;
  void (sessionLib.get()?.line()?.playing || sessionLib.get()?.request('play'));
}

/** M13 WP-G: start this device's session song inside a tap (false = no session song here). */
export function wakeSessionSound(): boolean {
  const p = getSessionPlayer();
  if (!getSessionGovernor() || !p?.inSession() || !p.current()) return false;
  void p.syncPlay();
  if (live?.role === 'host') getSessionGovernor()?.request('play'); // (nothing when it plays already)
  if (sessionNotes.get().sound) sessionNotes.set({ sound: false });
  return true;
}

/** Guest: stop my own music and listen to the session again. */
export function backToSession() {
  void sessionLib.get()?.setMode('remote');
}

/** The host's clock now (guest), or my clock (host / no clock yet). */
export function hostNow(): number {
  const l = live;
  if (l?.role === 'guest' && l.hostId) return l.room.clock(l.hostId).now() ?? roomNow();
  return roomNow();
}

/** Where the progress line of what everyone hears stands now (on the guest by the host's clock). */
export function sharedPosition(): number {
  const n = state.now;
  if (!n) return 0;
  if (state.role === 'host') return heardPosition(n, roomNow(), 0);
  // The host unreachable: the line stops a little after the last word from it (heartbeats come every 4 s).
  const t = hostNow();
  return heardPosition(n, state.view.kind === 'live' ? t : Math.min(t, n.at + 4000), 0);
}

let booted = false;
/**
 * Once per page: pick up a code from an invite link, and resume a session this tab was in before a reload (the user
 * already started or joined it; nothing else connects here).
 */
export function bootTogether(): void {
  if (typeof window === 'undefined') return;
  pickUpInvite(); // every mount: an invite link opened in a tab that already ran the engine
  if (booted) return;
  booted = true;
  const saved = readSaved();
  if (saved) resuming = resumeSaved(saved);
  // (M13 session library: its service worker is registered when a session starts or is joined (makeRoom), so a
  // browser that never listens together never touches the service-worker API.)
  // Tests and the e2e script read the session through this (state only; no controls).
  (window as unknown as Record<string, unknown>).__jukeboxTogether = { state: () => together.get(), position: sharedPosition, roomStatus: () => live?.room.getSnapshot().status.kind ?? null, debugLog: debugLogText, remote: () => remote.get(), hostRules: () => hostRules.get(), sizes: () => Object.fromEntries(sizes) };
}

function pickUpInvite() {
  try {
    const pending = sessionStorage.getItem(PENDING_KEY);
    if (pending) {
      sessionStorage.removeItem(PENDING_KEY);
      set({ pending });
      void prepareTogether();
    }
  } catch {
    // no storage: links still prefill nothing
  }
}

let resuming: Promise<void> = Promise.resolve();
async function resumeSaved(saved: Saved, claim?: TabClaim) {
  set({ busy: true });
  try {
    const lib = await loadTogetherLib();
    const tab = claim ?? (await claimSession(saved.code));
    if (tab === false) return void (playlistsView.get().open?.kind === 'session' && playlistsView.close()); // a second tab (a duplicated one): the note offers "Use this tab"; what it saved stays
    if (state.name !== saved.name) set({ name: saved.name });
    const l = makeRoom(lib, saved.name, saved.role, saved.code);
    setLive(l);
    l.tab = tab;
    l.hostId = saved.hostId;
    l.keepPage = !claim && saved.hostId !== null;
    set({ role: saved.role, ready: true, relays: relayHosts(l.room.relaysInUse), short: saved.short, code: saved.code, resumed: saved.role === 'host' });
    if (l.role === 'host') attachHost(l);
    else attachGuest(l);
    startAll(l);
    slog('resume after reload', { role: saved.role });
    if (!(await l.room.resume())) {
      console.info('[together] nothing to resume (the room was left)');
      await endSession();
      return;
    }
    refresh();
  } catch (e) {
    slog('session failed', { error: e instanceof Error ? e.message : String(e) });
    await endSession();
    set({ error: e instanceof Error ? e.message : String(e) });
  } finally {
    set({ busy: false });
  }
}

/** The `#/listen/<code>` route: keep the code for the Join form (it never joins by itself). */
export function rememberInvite(code: string) {
  try {
    sessionStorage.setItem(PENDING_KEY, code);
  } catch {
    // ignore
  }
  set({ pending: code });
}
export const clearPending = () => set({ pending: null });
export const clearError = () => set({ error: null });
