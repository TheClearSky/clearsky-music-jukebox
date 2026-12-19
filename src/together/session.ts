import { useSyncExternalStore } from 'react';
import { PENDING_KEY } from './keys';
import type { Channel, PeerRoom, StreamSend, StreamStats } from '@theclearsky/easy-peer-room';
import { getAnalysis } from '@/analysis/cache';
import type { Track } from '@/library/model';
import { getRecords, toCandidate } from '@/lyrics/cache';
import { candidateFromText, chooseLyrics, type ResolvedLyrics } from '@/lyrics/sources';
import { readAudioFile, readEmbedded, readSidecar } from '@/lyrics/files';
import { resolveLyrics } from '@/lyrics/resolve';
import { lyricsStore } from '@/lyrics/store';
import { analysisQueue } from '@/analysis/analysisService';
import { coverUrl, libraryDb, libraryStore } from '@/library/store';
import { trackId } from '@/library/search';
import { getFx, player, playerStore, restoreMediaSession } from '@/player/player';
import { sound } from '@/player/sound';
import { prefs } from '@/prefs/prefs';
import { displaySections, sectionName } from '@/sections/sections';
import { stageSafe } from '@/stage/variants';
import { nowPalette } from '@/theme/nowPalette';
import { codeKind, controlDecision, deriveView, estimateDelay, heardPosition, inviteLinkFor, median, relayHosts, resample, shareLyrics, startCode, statsDelay, type EnvFrame, type LevelSample, type Role, type TogetherView } from './model';
import { togetherLog } from './debugLog';
import { clearGuestMediaSession, createAnchor, setGuestPosition, updateGuestMediaSession, type Anchor } from './guestMedia';
import { watchLifecycle } from './lifecycle';
import { createReconnector, type Reconnector, type ReconnectResult } from './reconnect';
import { AckSchema, CHANNELS, ControlSchema, CoverSchema, EnvSchema, HelloSchema, LyricsSchema, NowSchema, type AckMessage, type ControlAction, type ControlMessage, type CoverMessage, type EnvMessage, type LyricsMessage, type NowMessage, type SharedSection } from './protocol';

/**
 * M10 Listen together: the session engine (one per page, shared by every Together surface; picker boards swap the UI,
 * never the session). Two devices, no backend: the peer-room library finds the other device over public Nostr relays,
 * connects with WebRTC, and carries our typed messages, a synced clock and the audio stream.
 *
 * PRIVACY (binding): nothing here runs at import. The library is fetched (from this site) when a Together surface
 * opens, so it can name its relays; no relay, STUN server or peer is contacted until the user presses Start or Join,
 * or reloads a page that was already in a session (sessionStorage, this tab only).
 *
 * HOST  plays its own files as normal. The audio is tapped AFTER the Sound chain (fx.output, before the volume knob), so
 *       the guest hears the same EQ and effects at its own volume, and sent with `sendStream` to admitted members only.
 *       It broadcasts what is playing (jb.now) on every change and every 4 s, the cover and the lyrics (from the M4 lyrics
 *       cache, or the host's own lyrics view when it has them; never a file read or an online lookup of its own) once
 *       per song, and its send-side
 *       loudness envelope every 2 s (jb.env, the delay measurement's fallback). Guest requests (jb.ctl) run on the
 *       host's player only while "Let guests control" is on (controlDecision). Stop ends the room for everyone
 *       (`leave({ end: true })`: the guest's status becomes 'ended'). After a RELOAD the session comes back by itself, but
 *       the sound chain only exists after a Play inside a tap (browsers start no audio without one), so the host gets a
 *       one-tap "keep listening" button and jb.now says `sending: false, reloaded: true` until then.
 * GUEST hears the stream through its own <audio> element; its own library, queue and song are untouched (its player is
 *       paused on joining, and its own Play mutes the session). The progress line follows the host's clock minus the
 *       measured stream delay: the connection's stats (`streamStats`: jitter buffer + half the round trip) every 2 s,
 *       or, only when those are not available, the host's loudness envelope against what arrives.
 */

type Lib = typeof import('@theclearsky/easy-peer-room');
let libPromise: Promise<Lib> | null = null;
let libSync: Lib | null = null;
/** The library chunk (lazy). Fetching it contacts only this site; importing it has no side effects. */
export const loadTogetherLib = () =>
  (libPromise ??= import('@theclearsky/easy-peer-room').then((m) => {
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
const SAVE_KEY = 'clearsky-music-jukebox-together-v1'; // sessionStorage: this tab's session, for a reload
const NAME_KEY = 'clearsky-music-jukebox-together-name'; // localStorage: the name you go by
const ENV_STEP = 20;

type Saved = { role: 'host' | 'guest'; name: string; code: string; short: boolean; hostId: string | null };

export type TogetherState = {
  role: Role;
  /** The library chunk is loaded (the relay list is known). */
  ready: boolean;
  relays: readonly string[];
  code: string | null;
  link: string | null;
  short: boolean;
  name: string;
  view: TogetherView;
  /** Guest: the newest jb.now. Host: the last one sent. */
  now: NowMessage | null;
  cover: string | null;
  /** The playing song's lyrics (guest: from the host, for the song in `now`; host: what it sent). */
  lyrics: LyricsMessage | null;
  /** Host: this session came back after the page reloaded (the browser waits for a tap before sound can be sent). */
  resumed: boolean;
  /** Host: the audio is tapped and being offered (false until the first Play makes the sound chain). */
  sending: boolean;
  /** Guest: the stream's audio track is live; `blocked` = the browser wants a tap before it plays sound. */
  stream: { live: boolean; blocked: boolean };
  /** Guest: measured stream delay (median of recent estimates), how it was measured, and the clock's round trip.
   *  `stats`: the connection's stats (jitter buffer `jitterMs` + one way `netMs`); `envelope`: the loudness fallback. */
  delay: Delay;
  /** Guest: its own player is playing, so the session audio is muted. */
  ownMusic: boolean;
  volume: number;
  /** A code from an invite link, waiting for the user to press Join. */
  pending: string | null;
  busy: boolean;
  error: string | null;
  /** Guest: the last refused request (a toast). */
  refused: { reason: string; n: number } | null;
  /** M12: the library's direct-link status for the other device (waiting / trying / linked / failed), when it has one. */
  linkStatus: { state: 'waiting' | 'trying' | 'linked' | 'failed'; feasible: boolean | null; reason: string | null; nextTryAt: number | null } | null;
  /** M12 WP1: "Reconnect now" is running (`busy`), or what the last try said when it did not work. */
  reconnect: { busy: boolean; result: Exclude<ReconnectResult, 'ok'> | 'slow' | null };
};

export type Delay = { ms: number | null; rttMs: number | null; estimates: number; source: 'stats' | 'envelope' | null; jitterMs: number | null; netMs: number | null };
const noDelay: Delay = { ms: null, rttMs: null, estimates: 0, source: null, jitterMs: null, netMs: null };

const idleView = deriveView({ role: 'none', status: { kind: 'idle' }, me: '', owner: null, members: [], online: new Set(), requests: [], direct: new Set(), hostId: null, seenHost: false, hostLeft: false, guestsSeen: new Set() });

const readName = () => {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
};

let state: TogetherState = {
  role: 'none',
  ready: false,
  relays: [],
  code: null,
  link: null,
  short: false,
  name: typeof localStorage === 'undefined' ? '' : readName(),
  view: idleView,
  now: null,
  cover: null,
  lyrics: null,
  resumed: false,
  sending: false,
  stream: { live: false, blocked: false },
  delay: noDelay,
  ownMusic: false,
  volume: 1,
  pending: null,
  busy: false,
  error: null,
  refused: null,
  linkStatus: null,
  reconnect: { busy: false, result: null },
};
const listeners = new Set<() => void>();
function set(patch: Partial<TogetherState>) {
  state = { ...state, ...patch };
  for (const l of [...listeners]) l();
}
export const together = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};
export const useTogether = () => useSyncExternalStore(together.subscribe, together.get);

/* ---------------- the live session ---------------- */

type Live = {
  room: PeerRoom;
  role: 'host' | 'guest';
  ch: {
    now: Channel<NowMessage>;
    cover: Channel<CoverMessage>;
    lyrics: Channel<LyricsMessage>;
    env: Channel<EnvMessage>;
    ack: Channel<AckMessage>;
    ctl: Channel<ControlMessage>;
    hello: Channel<{ want: 'all' }>;
  };
  offs: (() => void)[];
  timers: ReturnType<typeof setInterval>[];
  hostId: string | null;
  seenHost: boolean;
  hostLeft: boolean;
  guestsSeen: Set<string>;
  // host
  dest?: MediaStreamAudioDestinationNode;
  envAnalyser?: AnalyserNode;
  sendHandle?: StreamSend | null;
  sendTargets?: string;
  seq?: number;
  lastSent?: { id: string | null; playing: boolean; pos: number; at: number; rate: number; queue: unknown; allow: boolean };
  sections?: { id: string; list: SharedSection[] };
  hostSamples?: LevelSample[];
  coverCache?: Map<string, Promise<string | null>>;
  lyricsFor?: string | null;
  lyricsSent?: string;
  // guest
  audio?: HTMLAudioElement;
  /** M12 WP3: the looping near-silent element with a real src that gets Android's media notification (guestMedia.ts). */
  anchor?: Anchor | null;
  ctx?: AudioContext;
  analyser?: AnalyserNode;
  streamSource?: MediaStreamAudioSourceNode;
  guestSamples?: LevelSample[];
  hostFrames?: EnvFrame[];
  delays?: number[];
  statsPrev?: StreamStats | null;
  statsDelays?: number[];
  covers?: Map<string, string | null>;
  lyricsById?: Map<string, LyricsMessage>;
  ctlId?: number;
  helloFor?: string | null;
  /** The last hello, and how many were sent for the song in `now` while its lyrics answer had not arrived. */
  helloAt?: number;
  helloTries?: { id: string; n: number };
  hostName?: string;
  /** M12: fresh WebRTC connections on request (button) or once when the page comes back. */
  reconnector: Reconnector;
  /** M12: what the log last said about the view and the link status (log only changes). */
  logged?: string;
  loggedLink?: string;
};
let live: Live | null = null;

/** M12 WP2: one line in the debug log from the session (never a song title, a name or an address). */
const slog = (event: string, data?: Record<string, unknown>) => togetherLog.add('app', event, data);
/** Every title / artist / album / up-next name seen in this page's sessions: the copied log replaces them. */
const seenNames = new Set<string>();
function rememberNames(n: NowMessage | null) {
  if (!n) return;
  const add = (x: string | undefined) => x && seenNames.size < 1000 && seenNames.add(x);
  add(n.track?.title);
  add(n.track?.artist);
  add(n.track?.album);
  for (const u of n.upNext) (add(u.title), add(u.artist));
}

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

function makeRoom(lib: Lib, name: string, role: 'host' | 'guest'): Live {
  const room = lib.createPeerRoom({
    name: name.trim().slice(0, 40) || (role === 'host' ? 'Host' : 'Guest'),
    namespace: NAMESPACE,
    inviteLink: (code) => inviteLinkFor(code, page()),
    // M12 WP2: the library's own diagnostics into the debug log (it masks public IPs; the log masks every IP again).
    logger: togetherLog.logger,
  });
  const ch = {
    now: room.channel(CHANNELS.now, NowSchema),
    cover: room.channel(CHANNELS.cover, CoverSchema),
    lyrics: room.channel(CHANNELS.lyrics, LyricsSchema),
    env: room.channel(CHANNELS.env, EnvSchema),
    ack: room.channel(CHANNELS.ack, AckSchema),
    ctl: room.channel(CHANNELS.ctl, ControlSchema),
    hello: room.channel(CHANNELS.hello, HelloSchema),
  };
  const reconnector = createReconnector({
    // easy-peer-room 0.0.3 (ask #14) tells the other members over the bus that this side restarted, and they drop
    // their old connection to it: our own jb.rst ("restart too") from 0.0.2 days is gone.
    restart: () => room.restartTransport(),
    log: slog,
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
  const l: Live = { room, role, ch, offs: [], timers: [], hostId: null, seenHost: false, hostLeft: false, guestsSeen: new Set(), reconnector };
  slog('session made', { role, build: buildName() });
  l.offs.push(room.subscribe(() => refresh()));
  // M12: the library's direct-link status (the rescue that tries a direct path when there is none) into the view + log.
  l.offs.push(lib.subscribeLinkStatus(() => refresh()));
  // M12: the page lifecycle into the log; coming back arms one automatic reconnect (fired from refresh() only if the
  // direct path is gone) and, on the guest, gets a paused stream playing again.
  l.offs.push(
    watchLifecycle(slog, (why, hiddenMs) => {
      if (live !== l) return;
      slog('page back', { why, hiddenMs });
      l.reconnector.arm();
      if (l.role === 'guest') wakeGuestAudio(l, why);
      refresh();
    }),
  );
  l.offs.push(
    room.onPeer((e) => {
      // The host ended the room on purpose (`leave({ end: true })`); a dropped host may still come back.
      if (e.type === 'gone' && e.reason === 'ended' && l.role === 'guest' && (!l.hostId || e.memberId === l.hostId)) l.hostLeft = true;
      slog(`peer ${e.type}`, { member: e.memberId?.slice(0, 6) ?? null, direct: e.direct, ...(e.type === 'gone' ? { reason: e.reason } : {}) });
      // A guest's path came back (a new connection, or the old one revived after the phone thawed): tell it what plays
      // at once, without waiting for the 4 s beat. The stream itself is re-sent by the library to a new connection;
      // a revived one still carries the old tracks (the library never stops them).
      if (l.role === 'host' && e.type === 'active' && e.memberId && l.lastSent && live === l) {
        sendNow(l, e.memberId);
        void sendCover(l, e.memberId);
      }
      refresh();
    }),
  );
  l.timers.push(setInterval(() => refresh(), 1000));
  return l;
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
  if (l.role === 'host') {
    updateStreamTargets(l, members.filter((m) => m.id !== me).map((m) => m.id));
  } else {
    // Live with the host: ask for everything once per arrival (a reload or a reconnect included), start the clock.
    if (view.kind === 'live' && l.hostId && l.helloFor !== l.hostId) {
      l.helloFor = l.hostId;
      l.helloAt = Date.now();
      l.ch.hello.send({ want: 'all' }, l.hostId);
    }
    // The host sends a song's lyrics (and cover) once. A copy can be lost (measured: a resumed tab keeps its member id,
    // and an answer routed down the closed tab's direct path before it times out never arrives), so while the song in
    // `now` has no lyrics answer the guest asks again: every 4 s, at most 4 times per song (a host that has none says
    // so with kind 'none', which ends it).
    const want = state.now?.track?.id;
    if (view.kind === 'live' && l.hostId && want && !l.lyricsById?.has(want) && Date.now() - (l.helloAt ?? 0) > 4000) {
      if (l.helloTries?.id !== want) l.helloTries = { id: want, n: 0 };
      if (l.helloTries.n < 4) {
        l.helloTries.n++;
        l.helloAt = Date.now();
        l.ch.hello.send({ want: 'all' }, l.hostId);
      }
    }
    if (view.kind !== 'live') l.helloFor = null;
    if (l.hostId) {
      const clock = l.room.clock(l.hostId);
      patch.delay = { ...state.delay, rttMs: clock.rtt };
    }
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
  const notDirect = (view.kind === 'live' && !view.direct) || view.kind === 'reconnecting';
  // (A path that still reads direct right after the page comes back may die a few seconds later: the arm window waits.)
  void l.reconnector.check(notDirect);
  if (patch.reconnect || 'linkStatus' in patch || view.kind !== state.view.kind || view.direct !== state.view.direct || view.requests.length !== state.view.requests.length || view.peer?.id !== state.view.peer?.id || view.peer?.name !== state.view.peer?.name || code !== state.code || patch.delay?.rttMs !== state.delay.rttMs) set(patch);
}
type ViewInputStatus = Parameters<typeof deriveView>[0]['status'];

/* ---------------- host ---------------- */

const hex = (c: readonly number[]) => '#' + c.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('');
const rateNow = () => {
  const s = sound.get();
  return s.on ? s.speed : 1;
};

function attachHost(l: Live) {
  l.seq = Date.now(); // a reload starts above anything the guest has seen
  l.hostSamples = [];
  l.coverCache = new Map();
  // Guest requests.
  l.offs.push(
    l.ch.ctl.on((msg, from) => {
      const snap = l.room.getSnapshot();
      const members = snap.room ? Object.keys(snap.room.members) : [];
      const d = controlDecision(msg, { allowControl: prefs.get().togetherGuestControl, from: from.memberId, host: snap.me.memberId, members, hasTrack: playerStore.get().track !== null });
      l.ch.ack.send(d.ok ? { id: msg.id, ok: true } : { id: msg.id, ok: false, reason: d.reason }, from.memberId);
      if (d.ok) applyControl(msg);
    }),
  );
  l.offs.push(
    l.ch.hello.on((_m, from) => {
      sendNow(l, from.memberId);
      void sendCover(l, from.memberId);
      if (state.lyrics && state.lyrics.id === state.now?.track?.id) safeSend(() => l.ch.lyrics.send(state.lyrics!, from.memberId));
    }),
  );
  // The host's own lyrics view resolving (a sidecar read, an online answer) can be better than the cache: send that.
  l.offs.push(lyricsStore.subscribe(() => void sendLyrics(l)));
  l.offs.push(playerStore.subscribe(() => onHostPlayer(l)));
  l.offs.push(prefs.subscribe(() => l.lastSent && l.lastSent.allow !== prefs.get().togetherGuestControl && sendNow(l)));
  l.offs.push(sound.subscribe(() => l.lastSent && Math.abs(l.lastSent.rate - rateNow()) > 1e-3 && sendNow(l)));
  l.timers.push(setInterval(() => sendNow(l), 4000));
  // Send-side loudness for the delay measurement (every 20-25 ms, sent every 2 s while someone listens).
  l.timers.push(setInterval(() => sampleHost(l), 25));
  l.timers.push(setInterval(() => sendEnvelope(l), 2000));
  tapAudio(l);
  onHostPlayer(l);
}

function applyControl(m: ControlMessage) {
  const p = playerStore.get();
  if (m.action === 'next') void player.next();
  else if (m.action === 'prev') void player.prev();
  else if (m.action === 'seek' && m.sec !== undefined) player.seek(m.sec);
  else if (m.action === 'toggle' || (m.action === 'play' && !p.playing) || (m.action === 'pause' && p.playing)) void player.toggle();
}

/** Tap the sound chain once it exists (the first Play builds it): fx.output -> a MediaStream for the guests. */
function tapAudio(l: Live) {
  if (l.dest) return;
  const fx = getFx();
  if (!fx) return;
  const ctx = fx.output.context as AudioContext;
  slog('host audio tapped', { ctx: ctx.state });
  const onCtx = () => slog('host AudioContext state', { state: ctx.state });
  ctx.addEventListener('statechange', onCtx);
  l.offs.push(() => ctx.removeEventListener('statechange', onCtx));
  l.dest = ctx.createMediaStreamDestination();
  fx.output.connect(l.dest);
  l.envAnalyser = ctx.createAnalyser();
  l.envAnalyser.fftSize = 1024;
  fx.output.connect(l.envAnalyser);
  set({ sending: true });
  l.sendTargets = undefined;
  refresh();
  if (l.lastSent) sendNow(l); // the guests learn at once that the music is coming (`sending`)
}

function updateStreamTargets(l: Live, guests: string[]) {
  if (!l.dest) return;
  const key = [...guests].sort().join(',');
  if (key === l.sendTargets) return;
  l.sendTargets = key;
  l.sendHandle?.stop();
  l.sendHandle = guests.length ? l.room.sendStream(l.dest.stream, { to: guests, metadata: { kind: 'music' } }) : null;
  slog('stream offered', { guests: guests.length });
}

function onHostPlayer(l: Live) {
  tapAudio(l);
  const p = playerStore.get();
  const id = p.track?.trackKey ?? null;
  const last = l.lastSent;
  if (!last) return (sendNow(l), void sendLyrics(l));
  const predicted = last.playing ? last.pos + ((Date.now() - last.at) / 1000) * last.rate : last.pos;
  const pos = player.snapshot().position;
  if (id !== last.id) {
    sendNow(l);
    void sendCover(l);
    void sendLyrics(l);
  } else if (p.playing !== last.playing || p.queue !== last.queue || Math.abs(pos - predicted) > 1.2) sendNow(l);
}

function buildNow(l: Live): NowMessage {
  const p = playerStore.get();
  const t = p.track;
  const byId = new Map(libraryStore.get().tracks.map((x) => [trackId(x), x]));
  const upNext = player
    .upcoming(5)
    .map((id) => byId.get(id))
    .filter((x) => !!x)
    .map((x) => ({ title: x!.title.slice(0, 300), artist: x!.artist.slice(0, 300) }));
  const pal = nowPalette.get();
  if (t && l.sections?.id !== t.trackKey) loadSections(l, t.trackKey);
  l.seq = (l.seq ?? Date.now()) + 1;
  return {
    v: 1,
    seq: l.seq,
    track: t
      ? {
          id: t.trackKey.slice(0, 200),
          title: t.title.slice(0, 300),
          artist: t.artist.slice(0, 300),
          ...(t.album ? { album: t.album.slice(0, 300) } : {}),
          durationSec: Math.min(24 * 3600, p.duration || t.durationMs / 1000),
          tint: { accent: hex(stageSafe(pal.accent, false, 0.37)), deep: hex(stageSafe(pal.deep, false, 0.37)) },
        }
      : null,
    playing: p.playing,
    position: Math.max(0, player.snapshot().position),
    at: Date.now(),
    rate: rateNow(),
    upNext,
    sections: t && l.sections?.id === t.trackKey ? l.sections.list : [],
    allowControl: prefs.get().togetherGuestControl,
    host: (l.room.getSnapshot().me.name || 'Host').slice(0, 40),
    sending: !!l.dest,
    ...(!l.dest && state.resumed ? { reloaded: true } : {}),
  };
}

/** A message that fails its own schema is a bug here, never a reason to break playback: log and carry on. */
function safeSend(send: () => boolean) {
  try {
    send();
  } catch (e) {
    console.warn('[together] message not sent:', e);
  }
}

function sendNow(l: Live, to?: string) {
  if (live !== l) return;
  const msg = buildNow(l);
  rememberNames(msg);
  l.lastSent = { id: msg.track?.id ?? null, playing: msg.playing, pos: msg.position, at: msg.at, rate: msg.rate, queue: playerStore.get().queue, allow: msg.allowControl };
  if (l.room.getSnapshot().status.kind === 'in-room') safeSend(() => l.ch.now.send(msg, to));
  set({ now: msg });
}

function loadSections(l: Live, key: string) {
  l.sections = { id: key, list: [] };
  const take = (a: Parameters<typeof displaySections>[0] & { trackKey?: string }) => {
    if (l.sections?.id !== key) return;
    l.sections = { id: key, list: displaySections(a).slice(0, 64).map((s) => ({ label: s.label, name: sectionName(s).slice(0, 24), start: s.start, end: s.end })) };
    sendNow(l);
  };
  void libraryDb()
    .then((db) => getAnalysis(db, key))
    .then((a) => a && take(a))
    .catch(() => {});
  const off = analysisQueue().onResult((r) => {
    if (r.trackKey !== key) return;
    off();
    take(r);
  });
  l.offs.push(off);
}

/** The playing cover as a small JPEG data URL (about 4-8 kB at 112 px), once per cover. */
function coverData(l: Live, coverId: string): Promise<string | null> {
  let p = l.coverCache!.get(coverId);
  if (!p) {
    p = (async () => {
      const url = await coverUrl(coverId);
      if (!url) return null;
      const bmp = await createImageBitmap(await (await fetch(url)).blob(), { resizeWidth: 112, resizeHeight: 112, resizeQuality: 'medium' });
      const cv = document.createElement('canvas');
      cv.width = cv.height = 112;
      cv.getContext('2d')?.drawImage(bmp, 0, 0);
      bmp.close();
      for (const q of [0.72, 0.55, 0.4]) {
        const d = cv.toDataURL('image/jpeg', q);
        if (d.length <= 24_000) return d;
      }
      return null;
    })().catch(() => null);
    l.coverCache!.set(coverId, p);
  }
  return p;
}

async function sendCover(l: Live, to?: string) {
  const t = playerStore.get().track;
  if (!t) return;
  const url = t.coverId ? await coverData(l, t.coverId) : null;
  if (live !== l || playerStore.get().track?.trackKey !== t.trackKey) return;
  set({ cover: url });
  if (l.room.getSnapshot().status.kind === 'in-room') safeSend(() => l.ch.cover.send({ id: t.trackKey.slice(0, 200), url }, to));
}

/**
 * The playing song's lyrics, never looked up online by the session: the host's own lyrics view when it has resolved
 * this song (M4 store); else the M4 resolver with `online: false` (it reads the .lrc sidecar and the timed tags from
 * the local file, once per file version, and writes them to the M4 lyrics cache), then the cache's best: sidecar / tag /
 * auto-transcribed records, plus an LRCLIB record only while "Look up lyrics online" is on (as the lyrics view would).
 */
async function hostLyrics(t: Track): Promise<ResolvedLyrics> {
  const st = lyricsStore.get();
  if (st.trackKey === t.trackKey && st.status === 'ready') return st.lyrics;
  const db = await libraryDb();
  await resolveLyrics(t, { db, online: false, readSidecar, readAudioFile, readEmbedded, lookup: () => Promise.reject(new Error('offline')) }).catch(() => null);
  const recs = await getRecords(db, t.trackKey);
  const embedded = toCandidate(recs.embedded) ?? candidateFromText('embedded', t.plainLyrics);
  return chooseLyrics([toCandidate(recs.sidecar), embedded, prefs.get().lyricsOnline ? toCandidate(recs.lrclib) : null, toCandidate(recs.whisper)]);
}

/** Send the playing song's lyrics to every guest, once per song (again only when they change). */
async function sendLyrics(l: Live) {
  const t = playerStore.get().track;
  if (!t) return;
  const store = lyricsStore.get();
  // Skip the store's own ticks for other songs, and repeats once this song's lyrics are known.
  if (l.lyricsFor === t.trackKey && !(store.trackKey === t.trackKey && store.status === 'ready')) return;
  l.lyricsFor = t.trackKey;
  const r = await hostLyrics(t).catch((): ResolvedLyrics => ({ kind: 'none' }));
  if (live !== l || playerStore.get().track?.trackKey !== t.trackKey) return;
  const msg = shareLyrics(t.trackKey.slice(0, 200), r);
  const json = JSON.stringify(msg);
  if (json === l.lyricsSent) return;
  l.lyricsSent = json;
  set({ lyrics: msg });
  if (l.room.getSnapshot().status.kind === 'in-room') safeSend(() => l.ch.lyrics.send(msg));
}

const levelOf = (a: AnalyserNode, buf: Float32Array<ArrayBuffer>) => {
  a.getFloatTimeDomainData(buf);
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
  const rms = Math.sqrt(s / buf.length);
  const db = 20 * Math.log10(Math.max(1e-6, rms));
  return { rms, v: Math.max(0, Math.min(255, ((db + 60) / 60) * 255)) };
};
let hostBuf: Float32Array<ArrayBuffer> | null = null;
function sampleHost(l: Live) {
  if (!l.envAnalyser || !playerStore.get().playing) return;
  hostBuf ??= new Float32Array(1024);
  const { v } = levelOf(l.envAnalyser, hostBuf);
  const now = Date.now();
  l.hostSamples!.push({ t: now, v });
  while (l.hostSamples!.length && l.hostSamples![0].t < now - 3000) l.hostSamples!.shift();
}
function sendEnvelope(l: Live) {
  const s = l.hostSamples!;
  if (!playerStore.get().playing || s.length < 40 || l.room.getSnapshot().online.size < 2) return;
  const now = Date.now();
  const frame = resample(s.filter((x) => x.t >= now - 2100), ENV_STEP);
  if (!frame || frame.v.length < 8) return;
  safeSend(() => l.ch.env.send({ t0: frame.t0, step: frame.step, v: frame.v.slice(0, 400).map((x) => Math.round(x)) }));
}

/* ---------------- guest ---------------- */

function attachGuest(l: Live) {
  l.guestSamples = [];
  l.hostFrames = [];
  l.delays = [];
  l.statsPrev = null;
  l.statsDelays = [];
  l.covers = new Map();
  l.lyricsById = new Map();
  l.ctlId = 0;
  const audio = new Audio();
  audio.autoplay = true;
  audio.volume = state.volume;
  l.audio = audio;
  l.anchor = createAnchor(slog);
  // M12 WP2: what the audible element does (a phone pausing it in the background shows up here).
  for (const ev of ['play', 'playing', 'pause', 'waiting', 'stalled', 'suspend', 'emptied', 'ended', 'error'] as const) {
    const h = () => slog(`audio ${ev}`, { paused: audio.paused, readyState: audio.readyState, ...(ev === 'error' ? { code: audio.error?.code ?? null } : {}) });
    audio.addEventListener(ev, h);
    l.offs.push(() => audio.removeEventListener(ev, h));
  }
  try {
    const ctx = new AudioContext();
    l.ctx = ctx;
    l.analyser = ctx.createAnalyser();
    l.analyser.fftSize = 1024;
    const onCtx = () => slog('guest AudioContext state', { state: ctx.state });
    ctx.addEventListener('statechange', onCtx);
    l.offs.push(() => ctx.removeEventListener('statechange', onCtx));
  } catch {
    // no Web Audio: the stream still plays; no delay measurement
  }
  l.offs.push(
    l.ch.now.on((msg, from) => {
      if (l.hostId && from.memberId !== l.hostId) return;
      if (state.now && state.now.seq >= msg.seq && state.now.host === msg.host) return;
      const cover = msg.track ? (l.covers!.get(msg.track.id) ?? (state.now?.track?.id === msg.track.id ? state.cover : null)) : null;
      const lyrics = msg.track ? (l.lyricsById!.get(msg.track.id) ?? null) : null;
      rememberNames(msg);
      set({ now: msg, cover, lyrics });
      syncGuestMedia(l);
    }),
  );
  l.offs.push(
    l.ch.cover.on((msg, from) => {
      if (l.hostId && from.memberId !== l.hostId) return;
      l.covers!.set(msg.id, msg.url);
      if (state.now?.track?.id === msg.id) (set({ cover: msg.url }), syncGuestMedia(l));
    }),
  );
  l.offs.push(
    l.ch.lyrics.on((msg, from) => {
      if (l.hostId && from.memberId !== l.hostId) return;
      l.lyricsById!.set(msg.id, msg);
      while (l.lyricsById!.size > 8) l.lyricsById!.delete(l.lyricsById!.keys().next().value!);
      if (state.now?.track?.id === msg.id) set({ lyrics: msg });
    }),
  );
  l.offs.push(l.ch.env.on((msg, from) => (!l.hostId || from.memberId === l.hostId) && onEnvelope(l, msg)));
  l.offs.push(l.ch.ack.on((msg) => !msg.ok && set({ refused: { reason: msg.reason ?? 'not-allowed', n: (state.refused?.n ?? 0) + 1 } })));
  l.offs.push(
    l.room.onStream((stream, from) => {
      if (l.hostId && from.memberId !== l.hostId) return;
      playStream(l, stream);
    }),
  );
  // The guest's own player: paused on joining (its queue and song stay as they are); its own Play mutes the session.
  if (playerStore.get().playing) void player.toggle();
  l.offs.push(
    playerStore.subscribe(() => {
      const own = playerStore.get().playing;
      if (own !== state.ownMusic) {
        if (l.audio) l.audio.muted = own;
        set({ ownMusic: own });
        slog('own music', { playing: own });
        // The phone's media controls follow what is heard: the guest's own player while it plays, else the session.
        if (own) (l.anchor?.pause(), clearGuestMediaSession(), restoreMediaSession());
        else (syncGuestMedia(l), l.audio?.srcObject && void l.anchor?.play());
      }
    }),
  );
  l.timers.push(setInterval(() => sampleGuest(l), 25));
  l.timers.push(setInterval(() => void sampleStats(l), 2000));
  // A tap anywhere lets a blocked stream (autoplay rules after a reload) start.
  const unblock = () => state.stream.blocked && unblockAudio();
  window.addEventListener('pointerdown', unblock);
  l.offs.push(() => window.removeEventListener('pointerdown', unblock));
  syncGuestMedia(l);
}

/** M12 WP3: the guest's Media Session from jb.now (lock screen / notification controls). */
function syncGuestMedia(l: Live) {
  if (live !== l || l.role !== 'guest' || state.ownMusic) return;
  const n = state.now;
  const ask = (a: ControlAction) => (n?.allowControl ? () => void sendControl(a) : null);
  updateGuestMediaSession(n, state.cover, {
    // With guest control the phone's play / pause asks the host; without it they pause / play this device only.
    play: () => (n?.allowControl ? void sendControl('play') : unblockAudio()),
    pause: () => (n?.allowControl ? void sendControl('pause') : (l.audio?.pause(), l.anchor?.pause())),
    next: ask('next'),
    prev: ask('prev'),
  });
  setGuestPosition(n, sharedPosition());
}

/**
 * M12 WP3: the page came back (visible / pageshow / resume). A browser may have paused the element or suspended the
 * AudioContext while the tab was in the background: play again (this is not autoplay: the element already played in
 * this page) and resume the context (it only feeds the meter). Logged either way.
 */
function wakeGuestAudio(l: Live, why: string) {
  const a = l.audio;
  if (!a) return;
  slog('guest audio on return', { why, paused: a.paused, hasStream: !!a.srcObject, ctx: l.ctx?.state ?? null, track: (a.srcObject as MediaStream | null)?.getAudioTracks()[0]?.readyState ?? null });
  if (l.ctx && l.ctx.state !== 'running') void l.ctx.resume().catch(() => {});
  if (a.srcObject && !state.ownMusic) void l.anchor?.play();
  if (a.srcObject && a.paused && !state.ownMusic) void a.play().then(
    () => slog('guest audio playing again'),
    (e: unknown) => (slog('guest audio play refused', { error: e instanceof Error ? e.name : String(e) }), set({ stream: { ...state.stream, blocked: true } })),
  );
}

function playStream(l: Live, stream: MediaStream) {
  const audio = l.audio!;
  audio.srcObject = stream;
  const track = stream.getAudioTracks()[0];
  const mark = () => set({ stream: { live: !!track && track.readyState === 'live', blocked: state.stream.blocked } });
  track?.addEventListener('ended', mark);
  slog('stream arrived', { tracks: stream.getAudioTracks().length, track: track?.readyState ?? null, muted: track?.muted ?? null });
  if (track) {
    for (const ev of ['ended', 'mute', 'unmute'] as const) {
      const h = () => slog(`stream track ${ev}`, { readyState: track.readyState });
      track.addEventListener(ev, h);
      l.offs.push(() => track.removeEventListener(ev, h));
    }
  }
  mark();
  void audio.play().then(
    () => {
      set({ stream: { ...state.stream, blocked: false } });
      slog('stream playing');
      if (!state.ownMusic) void l.anchor?.play();
    },
    (e: unknown) => (set({ stream: { ...state.stream, blocked: true } }), slog('stream blocked', { error: e instanceof Error ? e.name : String(e) })),
  );
  if (l.ctx && l.analyser) {
    try {
      l.streamSource?.disconnect();
      l.streamSource = l.ctx.createMediaStreamSource(stream);
      l.streamSource.connect(l.analyser);
      void l.ctx.resume().catch(() => {});
    } catch {
      // the level meter and delay measurement need Web Audio; the sound does not
    }
  }
}

let guestBuf: Float32Array<ArrayBuffer> | null = null;
let lastLevel = 0;
function sampleGuest(l: Live) {
  if (!l.analyser || !l.streamSource) return;
  guestBuf ??= new Float32Array(1024);
  const { rms, v } = levelOf(l.analyser, guestBuf);
  lastLevel = rms;
  const now = Date.now();
  l.guestSamples!.push({ t: now, v });
  while (l.guestSamples!.length && l.guestSamples![0].t < now - 9000) l.guestSamples!.shift();
}

/** The delay from the connection's stats, every 2 s (median of the last 5 figures). */
async function sampleStats(l: Live) {
  if (live !== l || !l.hostId || state.view.kind !== 'live' || !state.stream.live) return;
  const st = await l.room.streamStats(l.hostId, { since: l.statsPrev ?? null }).catch(() => null);
  if (live !== l) return;
  const d = st ? statsDelay(st, l.statsPrev ?? null) : null;
  if (st) l.statsPrev = st;
  if (!d) return;
  l.statsDelays!.push(d.delayMs);
  while (l.statsDelays!.length > 5) l.statsDelays!.shift();
  const clock = l.room.clock(l.hostId);
  set({ delay: { ms: median(l.statsDelays!), rttMs: clock.rtt, estimates: (state.delay.source === 'stats' ? state.delay.estimates : 0) + 1, source: 'stats', jitterMs: d.jitterMs, netMs: d.netMs } });
}

function onEnvelope(l: Live, msg: EnvMessage) {
  // Fallback only: the connection's stats give the delay without needing loud, varied music.
  if (state.delay.source === 'stats') return;
  l.hostFrames!.push(msg);
  while (l.hostFrames!.length > 3) l.hostFrames!.shift();
  if (!l.hostId) return;
  const clock = l.room.clock(l.hostId);
  if (clock.offset === null) return;
  // Wait until the guest has heard the newest frame plus the longest lag we look for.
  setTimeout(() => {
    if (live !== l || state.delay.source === 'stats') return;
    const est = estimateDelay(l.hostFrames!, l.guestSamples!, (t) => clock.localTimeOf(t) ?? t, { maxLag: 1200, lagStep: 5, minCorr: 0.55 });
    if (!est) return;
    l.delays!.push(est.delayMs);
    while (l.delays!.length > 7) l.delays!.shift();
    set({ delay: { ms: median(l.delays!), rttMs: clock.rtt, estimates: state.delay.estimates + 1, source: 'envelope', jitterMs: null, netMs: null } });
  }, 1300);
}

/* ---------------- what the UI calls ---------------- */

/** Load the library chunk (no network beyond this site): the relay list for the privacy line. */
export async function prepareTogether(): Promise<void> {
  if (state.ready) return;
  const lib = await loadTogetherLib();
  set({ ready: true, relays: relayHosts(lib.DEFAULT_NOSTR_RELAYS) });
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
    const l = makeRoom(lib, state.name, 'host');
    live = l;
    set({ role: 'host', ready: true, relays: relayHosts(l.room.relaysInUse), short: !opts.long, now: null, cover: null, lyrics: null, resumed: false });
    attachHost(l);
    slog('start pressed', { long: !!opts.long });
    const code = await l.room.create(wanted);
    save({ role: 'host', name: state.name, code, short: codeKind(code) === 'short', hostId: null });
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
  try {
    const lib = await loadTogetherLib();
    const l = makeRoom(lib, state.name, 'guest');
    live = l;
    set({ role: 'guest', ready: true, relays: relayHosts(l.room.relaysInUse), short: codeKind(code) === 'short', code, now: null, cover: null, lyrics: null, delay: noDelay, stream: { live: false, blocked: false } });
    attachGuest(l);
    save({ role: 'guest', name: state.name, code, short: codeKind(code) === 'short', hostId: null });
    slog('join pressed', { short: codeKind(code) === 'short' });
    await l.room.join(code);
    refresh();
    return true;
  } catch (e) {
    slog('session failed', { error: e instanceof Error ? e.message : String(e) });
    await endSession();
    set({ error: e instanceof Error ? e.message : String(e) });
    return false;
  } finally {
    set({ busy: false });
  }
}

/** Leave (guest) or stop (host). The host's Stop ends the room for everyone (`leave({ end: true })`), so the guest sees
 *  "ended" at once; a guest's leave is a plain leave. */
export async function endSession(): Promise<void> {
  const l = live;
  live = null;
  save(null);
  if (l) {
    slog('session end', { role: l.role, view: state.view.kind });
    if (l.role === 'guest') (clearGuestMediaSession(), restoreMediaSession());
    for (const off of l.offs) off();
    for (const t of l.timers) clearInterval(t);
    l.sendHandle?.stop();
    try {
      if (l.dest) getFx()?.output.disconnect(l.dest);
      if (l.envAnalyser) getFx()?.output.disconnect(l.envAnalyser);
    } catch {
      // the graph may have changed
    }
    for (const c of Object.values(l.ch)) c.close();
    if (l.audio) {
      l.audio.pause();
      l.audio.srcObject = null;
    }
    l.anchor?.stop();
    void l.ctx?.close().catch(() => {});
    if (l.hostId) l.room.clock(l.hostId).stop();
    await l.room.leave(l.role === 'host' ? { end: true } : {}).catch(() => {});
  }
  set({ role: 'none', view: idleView, code: null, link: null, now: null, cover: null, lyrics: null, resumed: false, sending: false, stream: { live: false, blocked: false }, delay: noDelay, ownMusic: false, refused: null, linkStatus: null, reconnect: { busy: false, result: null } });
}

export const approveGuest = (id: string) => void live?.room.approve(id);
export const rejectGuest = (id: string) => void live?.room.reject(id);
export const setGuestControl = (on: boolean) => prefs.set({ togetherGuestControl: on });

/** Guest: ask the host's player to do something (the host decides; a refusal comes back as `refused`). */
export function sendControl(action: ControlAction, sec?: number): boolean {
  const l = live;
  if (!l || l.role !== 'guest' || !l.hostId || !state.now?.allowControl) return false;
  l.ctlId = (l.ctlId ?? 0) + 1;
  return l.ch.ctl.send({ id: l.ctlId, action, ...(sec === undefined ? {} : { sec: Math.max(0, sec) }) }, l.hostId);
}

export function setSessionVolume(v: number) {
  const vol = Math.max(0, Math.min(1, v));
  if (live?.audio) live.audio.volume = vol;
  set({ volume: vol });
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

/** M12 WP2: the debug log as text, for "Copy debug log": a header, then the lines. No song names, no full IPs. */
export function debugLogText(): string {
  const s = state;
  const nav = typeof navigator === 'undefined' ? null : navigator;
  const conn = (nav as (Navigator & { connection?: { effectiveType?: string; type?: string } }) | null)?.connection;
  rememberNames(s.now);
  return togetherLog.format(
    {
      app: `clearsky-music-jukebox ${buildName() || import.meta.env.MODE}`,
      role: s.role,
      view: `${s.view.kind}${s.view.kind === 'live' ? (s.view.direct ? ' direct' : ' no audio path') : ''}`,
      stream: `live=${s.stream.live} blocked=${s.stream.blocked}`,
      'direct link': s.linkStatus ? `${s.linkStatus.state}${s.linkStatus.feasible === false ? ' (not possible)' : ''}${s.linkStatus.nextTryAt ? ` · next try in ${Math.max(0, Math.round((s.linkStatus.nextTryAt - Date.now()) / 1000))} s` : ''}${s.linkStatus.reason ? ` · ${s.linkStatus.reason}` : ''}` : null,
      reconnect: s.reconnect.busy ? 'running' : (s.reconnect.result ?? 'idle'),
      sending: s.role === 'host' ? s.sending : undefined,
      delayMs: s.delay.ms === null ? null : Math.round(s.delay.ms),
      rttMs: s.delay.rttMs === null ? null : Math.round(s.delay.rttMs),
      visibility: typeof document === 'undefined' ? '' : document.visibilityState,
      online: nav?.onLine ?? null,
      network: conn ? `${conn.type ?? '?'} ${conn.effectiveType ?? ''}`.trim() : null,
      'media session': nav && 'mediaSession' in nav ? nav.mediaSession.playbackState : 'none',
    },
    seenNames,
  );
}

/** Guest: the browser blocked sound (autoplay rules); a tap calls this. */
export function unblockAudio() {
  const l = live;
  if (!l?.audio) return;
  void l.ctx?.resume().catch(() => {});
  void l.audio.play().then(
    () => {
      set({ stream: { ...state.stream, blocked: false } });
      slog('tap: stream playing');
      if (!state.ownMusic) void l.anchor?.play();
    },
    (e: unknown) => slog('tap: play refused', { error: e instanceof Error ? e.name : String(e) }),
  );
}

/**
 * Host: the one tap after a reload (or before the first Play): Play builds the sound chain inside this tap, the audio
 * is tapped at once (`tapAudio` on the player's change) and the guests hear it again. The player's own Play, so a
 * song whose file needs the folder's permission again asks for it here.
 */
export function hostResumeAudio() {
  if (live?.role !== 'host') return;
  if (!playerStore.get().playing) void player.toggle();
  else tapAudio(live);
}

/** Guest: stop my own music and listen to the session again. */
export function backToSession() {
  if (playerStore.get().playing) void player.toggle();
}

/** The host's clock now (guest), or my clock (host / no clock yet). */
export function hostNow(): number {
  const l = live;
  if (l?.role === 'guest' && l.hostId) return l.room.clock(l.hostId).now() ?? Date.now();
  return Date.now();
}

/** Where the progress line stands now: on the guest, what it HEARS (host position minus the stream delay). */
export function sharedPosition(): number {
  const n = state.now;
  if (!n) return 0;
  if (state.role === 'host') return heardPosition(n, Date.now(), 0);
  // The host unreachable: the line stops a little after the last word from it (heartbeats come every 4 s).
  const t = hostNow();
  return heardPosition(n, state.view.kind === 'live' ? t : Math.min(t, n.at + 4000), state.delay.ms ?? 0);
}

/** The level of the audio arriving at the guest (RMS 0-1; tests check it is above 0 while the host plays). */
export const receivedLevel = () => lastLevel;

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
  // Tests and the e2e script read the session through this (state only; no controls).
  (window as unknown as Record<string, unknown>).__jukeboxTogether = { state: () => together.get(), level: receivedLevel, position: sharedPosition, roomStatus: () => live?.room.getSnapshot().status.kind ?? null, debugLog: debugLogText };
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
async function resumeSaved(saved: Saved) {
  set({ busy: true });
  try {
    const lib = await loadTogetherLib();
    if (state.name !== saved.name) set({ name: saved.name });
    const l = makeRoom(lib, saved.name, saved.role);
    live = l;
    l.hostId = saved.hostId;
    set({ role: saved.role, ready: true, relays: relayHosts(l.room.relaysInUse), short: saved.short, code: saved.code, resumed: saved.role === 'host' });
    if (saved.role === 'host') attachHost(l);
    else attachGuest(l);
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
