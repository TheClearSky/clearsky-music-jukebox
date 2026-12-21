import { useSyncExternalStore } from 'react';
import { place } from '@/lib/place';
import { PENDING_KEY, SAVE_KEY } from './keys';
import type { Channel, PeerRoom, StreamSend, StreamStats } from '@theclearsky/easy-peer-room';
import { getAnalysis } from '@/analysis/cache';
import type { Track } from '@/library/model';
import type { ResolvedLyrics } from '@/lyrics/sources';
import { sharedInfo } from '@/lib/sharedInfo';
import { sessionCover } from '@/library/sessionCovers';
import { ownLyrics } from './ownLyrics';
import { lyricsStore } from '@/lyrics/store';
import { analysisQueue } from '@/analysis/analysisService';
import { libraryDb, libraryStore } from '@/library/store';
import { trackId } from '@/library/search';
import { getFx, heardSound, player, playerStore, restoreMediaSession, setOthersListen, silentStream } from '@/player/player';
import { sound } from '@/player/sound';
import { prefs } from '@/prefs/prefs';
import { displaySections, sectionName } from '@/sections/sections';
import { stageSafe } from '@/stage/variants';
import { nowPalette } from '@/theme/nowPalette';
import { codeKind, controlDecision, deriveView, estimateDelay, guestLink, type GuestState, heardPosition, inviteLinkFor, median, relayHosts, resample, shareLyrics, startCode, statsDelay, type EnvFrame, type LevelSample, type Role, type TogetherView } from './model';
import { togetherLog } from './debugLog';
import { hadSessionSw, readKnobs, sessionLibraryOn } from './bytes/flag';
import { sessionLib } from './sessionLib';
import { getSessionGovernor, getSessionPlayer, setSessionSince } from '@/player/sessionTrack';
import { sessionNotes } from './sessionNotes';
import type { Handoff, HandOffFn, TabClaim } from './tabs';
import type { SessionBytes } from './bytes/attach';
import type { SessionLibrary } from './library/attach';
import { clearGuestMediaSession, createAnchor, setGuestPosition, updateGuestMediaSession, type Anchor } from './guestMedia';
import { watchLifecycle } from './lifecycle';
import { createKeepAwake, othersHere } from './keepAwake';
import { createOnce, kindOf, pageId } from './once';
import { BUILD, PROTO, VER_CHANNEL, VerSchema, type VerHeard, type Ver, type VersionNote, versionNotes } from './wire';
import { coverThumb } from './coverThumb';
import { createReconnector, type Reconnector, type ReconnectResult } from './reconnect';
import { AckSchema, CHANNELS, ControlSchema, CoverSchema, EnvSchema, HelloSchema, LyricsSchema, NowSchema, type AckMessage, type ControlAction, type ControlMessage, type CoverMessage, type EnvMessage, type LyricsMessage, type NowMessage, type SharedSection } from './protocol';
import {
  AnswerSchema, AskSchema, EditSchema, FindSchema, FoundSchema, M12_CHANNELS, PAGE_ROWS, PageReqSchema, QueueHeadSchema, REMOTE_MAX_CHARS, RowsSchema, RulesSchema,
  type AnswerMessage, type AskMessage, type EditMessage, type FindMessage, type FoundMessage, type PageReqMessage, type QueueHeadMessage, type RemoteRow, type RowsMessage, type RulesMessage,
} from './protocol';
import { canSearch, editDecision, effectivePowers, hasException, isAnyPower, isLibPower, isPower, leastPower, POWER_INFO, POWERS, powerWords, type EditOp, type LibPower } from './powers';
import { editWords, findRows, mergeEditAcks, movedByAdd, movedByRemove, movedByReorder, newInAdded, pageOf, partCounts, planUndo, remoteRows, rowIndexOfKey, splitEditKeys, waitingOf, type InfoOf, type MovedSong } from './remoteQueue';
import { HOST_SESSION_KEY, hostEvents, hostRules } from './hostRules';
import { heldPress } from './heldPress';
import { guestNotices, remote, remoteName, setRemoteApi } from './remote';
import { playlistsView } from '@/collections/playlistsView';
import { searchTracks } from '@/library/search';
import { emptyQueue, queueRows } from '@/player/queue';
/** This page's id on its requests to a host (a reload is a new page: once.ts). */
const PAGE = pageId();
/** The browser tests' own relay (e2e/relay.mjs), set only when they build or serve the app; else the public ones. */
const E2E_RELAYS: string[] | undefined = ((u) => (u.length ? u : undefined))(String(import.meta.env.VITE_E2E_RELAYS ?? '').split(',').filter((u) => /^wss?:\/\//.test(u)));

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
  /** M12 WP5, host: every guest in the room (admitted), online or not, for the per-guest exceptions (D4). */
  guests: readonly GuestState[];
  /** Members that speak another version of the session's messages (wire.ts): who should reload. */
  versions: readonly VersionNote[];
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
  guests: [],
  versions: [],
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
  /** The session library runs: what everyone hears is the remote mix (heardNow), not this device's player. */
  mix?: boolean;
  firstSeen?: Map<string, number>;
  room: PeerRoom;
  role: 'host' | 'guest';
  /** wire.ts: what each reachable member said about its version, and whom this page has told. */
  verHeard: Map<string, VerHeard>;
  verSent: Set<string>;
  /** Host: the guest requests applied lately (once.ts). */
  once: ReturnType<typeof createOnce>;
  ch: {
    ver: Channel<Ver>;
    now: Channel<NowMessage>;
    cover: Channel<CoverMessage>;
    lyrics: Channel<LyricsMessage>;
    env: Channel<EnvMessage>;
    ack: Channel<AckMessage>;
    ctl: Channel<ControlMessage>;
    hello: Channel<{ want: 'all' }>;
    // M12 WP4 + WP5
    rules: Channel<RulesMessage>;
    q: Channel<QueueHeadMessage>;
    page: Channel<PageReqMessage>;
    rows: Channel<RowsMessage>;
    find: Channel<FindMessage>;
    found: Channel<FoundMessage>;
    edit: Channel<EditMessage>;
    ask: Channel<AskMessage>;
    answer: Channel<AnswerMessage>;
  };
  offs: (() => void)[];
  timers: ReturnType<typeof setInterval>[];
  hostId: string | null;
  /** Back after a reload: the page it was on stays. */
  keepPage?: boolean;
  seenHost: boolean;
  hostLeft: boolean;
  guestsSeen: Set<string>;
  // host
  dest?: MediaStreamAudioDestinationNode;
  /** While this page plays silently after a reload (player.ts `silentStart`): what the guests get instead of `dest`. */
  raw?: MediaStream;
  envAnalyser?: AnalyserNode;
  sendHandle?: StreamSend | null;
  sendTargets?: string;
  seq?: number;
  lastSent?: { id: string | null; playing: boolean; pos: number; at: number; rate: number; queue: unknown; allow: boolean };
  sections?: { id: string; list: SharedSection[] };
  hostSamples?: LevelSample[];
  coverCache?: Map<string, Promise<string | null>>;
  /** The song (trackKey) `state.cover` belongs to. */
  coverOf?: string;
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
  /** M12 WP4 host: the remote playlist's revision and rows (rebuilt when the queue, the tags or the library change). */
  hq?: { rev: number; rows: RemoteRow[] | null; queue: unknown; tags: unknown; tracks: unknown; timer: ReturnType<typeof setTimeout> | null; rulesSent: Map<string, string>; pending: Map<string, { edit: EditMessage; member: string; name: string; id: number }> };
  /** M12 WP4 guest: edits waiting for their answer, page requests in flight, the remote playlist opened once. */
  edits?: Map<number, { op: EditOp; words: string; /** M13 WP-D item 6: one edit sent as several messages */ group?: { left: number; acks: AckMessage[] } }>;
  pagesAsked?: Map<string, number>;
  findId?: number;
  openedRemote?: boolean;
  /** M13 WP-A/B (session-library flag only): the byte transport + session cache, attached lazily. */
  bytes?: Promise<SessionBytes | null>;
  /** M13 WP-C (flag only): the session library index (host) / list, shares, Whole search (every member). */
  library?: Promise<SessionLibrary | null>;
  /** M13 WP-G (flag only): this tab is the session's active one (released when it ends). */
  tab?: TabClaim | null;
};
let live: Live | null = null;

/** M12: the largest message sent per channel (JSON characters), for the e2e's check against the relays' 64 KiB. */
const sizes = new Map<string, { n: number; max: number }>();
function sized<T>(c: Channel<T>): Channel<T> {
  return {
    name: c.name,
    send(d, to) {
      const len = JSON.stringify(d).length;
      const s = sizes.get(c.name) ?? { n: 0, max: 0 };
      sizes.set(c.name, { n: s.n + 1, max: Math.max(s.max, len) });
      return c.send(d, to);
    },
    on: (h) => c.on(h),
    close: () => c.close(),
  };
}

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

function makeRoom(lib: Lib, name: string, role: 'host' | 'guest', resume: string | null = null): Live {
  const room = lib.createPeerRoom({
    name: name.trim().slice(0, 40) || (role === 'host' ? 'Host' : 'Guest'),
    namespace: NAMESPACE,
    inviteLink: (code) => inviteLinkFor(code, page()),
    // M12 WP2: the library's own diagnostics into the debug log (it masks public IPs; the log masks every IP again).
    logger: togetherLog.logger,
    ...(E2E_RELAYS ? { relays: E2E_RELAYS } : {}),
  });
  const ch = {
    now: room.channel(CHANNELS.now, NowSchema),
    cover: room.channel(CHANNELS.cover, CoverSchema),
    lyrics: room.channel(CHANNELS.lyrics, LyricsSchema),
    env: room.channel(CHANNELS.env, EnvSchema),
    ack: room.channel(CHANNELS.ack, AckSchema),
    ctl: room.channel(CHANNELS.ctl, ControlSchema),
    hello: room.channel(CHANNELS.hello, HelloSchema),
    ver: room.channel(VER_CHANNEL, VerSchema),
    rules: sized(room.channel(M12_CHANNELS.rules, RulesSchema)),
    q: sized(room.channel(M12_CHANNELS.q, QueueHeadSchema)),
    page: sized(room.channel(M12_CHANNELS.page, PageReqSchema)),
    rows: sized(room.channel(M12_CHANNELS.rows, RowsSchema)),
    find: sized(room.channel(M12_CHANNELS.find, FindSchema)),
    found: sized(room.channel(M12_CHANNELS.found, FoundSchema)),
    edit: sized(room.channel(M12_CHANNELS.edit, EditSchema)),
    ask: sized(room.channel(M12_CHANNELS.ask, AskSchema)),
    answer: sized(room.channel(M12_CHANNELS.answer, AnswerSchema)),
  };
  const reconnector = createReconnector({
    // easy-peer-room 0.0.3 (ask #14) tells the other members over the bus that this side restarted, and they drop
    // their old connection to it: our own jb.rst ("restart too") from 0.0.2 days is gone.
    restart: () => room.restartTransport(),
    log: slog,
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
  const l: Live = { room, role, ch, offs: [], timers: [], hostId: null, seenHost: false, hostLeft: false, guestsSeen: new Set(), reconnector, verHeard: new Map(), verSent: new Set(), once: createOnce() };
  slog('session made', { role, build: buildName() });
  l.offs.push(room.subscribe(() => refresh()));
  // wire.ts: a member's version; one that has not been told yet gets this page's in return.
  l.offs.push(
    l.ch.ver.on((v, from) => {
      if (live !== l) return;
      const was = l.verHeard.get(from.memberId)?.ver;
      l.verHeard.set(from.memberId, { ver: v, since: Date.now() });
      if (!was || was.proto !== v.proto || was.build !== v.build) slog('member version', { member: from.memberId.slice(0, 6), proto: v.proto, build: v.build, mine: PROTO });
      if (!l.verSent.has(from.memberId)) (l.verSent.add(from.memberId), safeSend(() => l.ch.ver.send({ proto: PROTO, build: BUILD }, from.memberId)));
      refresh();
    }),
  );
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
  // A hidden, silent page of a session is kept awake: the other side's Play must not wait for it (keepAwake.ts). Only
  // while another device is there (Chrome shows its speaker on the tab for it).
  const awake = createKeepAwake({ wanted: () => live === l && othersHere({ role: l.role, guestsOnline: state.guests.filter((g) => g.online).length, view: state.view.kind }), playing: () => playerStore.get().playing || !!state.now?.playing, log: slog });
  l.offs.push(awake.end);
  l.timers.push(setInterval(awake.check, 1000));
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
  // M13 session library (switched off in Settings: nothing here runs, no byte channel, no cache, no service worker).
  if (sessionLibraryOn()) {
    l.mix = (readKnobs() as Record<string, unknown>).sync !== false;
    void import('./bytes/swBridge').then((m) => m.registerSessionSw());
    const onHostGone = () => void hostGone(l);
    l.bytes = import('./bytes/attach').then(
      (m) => m.attachSessionBytes(room, slog, { resumed: !!resume }),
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
      if (x) return sessionLib.set(x, m.sessionUi);
      l.mix = false; // its code did not load: the old way, this device's player as a stream
      refresh();
    });
  }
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
  if (snap.status.kind === 'kicked' && sessionLibraryOn()) forgetRoom(); // M13 WP-G: removed = out, also after a reload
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
  for (const id of reach) {
    if (!l.verHeard.has(id)) l.verHeard.set(id, { ver: null, since: Date.now() });
    // (Marked first and sent after this refresh: a send can make the room report a change at once, and a refresh inside
    // this one sent again and again: joins took 34 s instead of 10, measured 2026-12-21.)
    if (!l.verSent.has(id)) (l.verSent.add(id), queueMicrotask(() => live === l && safeSend(() => l.ch.ver.send({ proto: PROTO, build: BUILD }, id))));
  }
  for (const id of [...l.verHeard.keys()]) if (!reach.has(id)) (l.verHeard.delete(id), l.verSent.delete(id));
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
    updateStreamTargets(l, members.filter((m) => m.id !== me).map((m) => m.id));
    // M12 WP5: the guests (for per-guest exceptions) and each online guest's powers (sent when they change).
    const guests = members.filter((m) => m.id !== me).map((m): GuestState => {
      const online = snap.online.has(m.id);
      return { id: m.id, name: m.name, online, link: guestLink({ online, direct: direct.has(m.id), seen: l.guestsSeen.has(m.id), trying: libSync?.getLinkStatus(m.id)?.state === 'trying' }) };
    });
    if (JSON.stringify(guests) !== JSON.stringify(state.guests)) patch.guests = guests;
    syncRules(l);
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
    // M12 WP4 (D1): on joining, the remote playlist opens in the Playlists tab, once per session (not on reconnects, and
    // not after a reload: that opens the page this tab was on, lib/place.ts).
    if (view.kind === 'live' && !l.openedRemote) {
      l.openedRemote = true;
      remote.setHost(view.peer?.name ?? remote.get().host);
      if (!l.keepPage) playlistsView.open(sessionLibraryOn() ? { kind: 'session', id: 'songs' } : { kind: 'remote', id: 'host' }); // (M13 WP-H: one page; the host's queue is a key on it)
    }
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
  // (a reconnect renews the link to every guest: by itself it does so only when it reaches none of them)
  const notDirect = (view.kind === 'live' && !view.direct && !(patch.guests ?? state.guests).some((g) => g.link === 'direct')) || view.kind === 'reconnecting';
  // (A path that still reads direct right after the page comes back may die a few seconds later: the arm window waits.)
  void l.reconnector.check(notDirect);
  if (patch.guests || patch.versions || patch.reconnect || 'linkStatus' in patch || view.kind !== state.view.kind || view.direct !== state.view.direct || view.requests.length !== state.view.requests.length || view.peer?.id !== state.view.peer?.id || view.peer?.name !== state.view.peer?.name || code !== state.code || patch.delay?.rttMs !== state.delay.rttMs) set(patch);
}
type ViewInputStatus = Parameters<typeof deriveView>[0]['status'];

/* ---------------- host ---------------- */

const hex = (c: readonly number[]) => '#' + c.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('');
const rateNow = () => {
  const s = heardSound(); // M13 WP-D: a session song's speed is its owner's (= sound.get() otherwise)
  return s.on ? s.speed : 1;
};

/**
 * What everyone hears. 2026-12-21: "everything must flow through the remote mix playlist": with the session library that
 * is the mix's timeline, whatever this device's own player does (it may be on Local). Without it (switched off, or its
 * code did not load) it is this device's player, streamed, as before.
 */
type Heard = { key: string; title: string; artist: string; album: string | null; dur: number; playing: boolean; pos: number; rate: number; coverId: string | null; /** This library's copy. */ track: Track | null };
function heardNow(l: Live): Heard | null {
  if (!l.mix) {
    const p = playerStore.get();
    const t = p.track;
    return t && { key: t.trackKey, title: t.title, artist: t.artist, album: t.album, dur: p.duration || t.durationMs / 1000, playing: p.playing, pos: Math.max(0, player.snapshot().position), rate: rateNow(), coverId: t.coverId, track: t };
  }
  const x = sessionLib.get()?.line();
  if (!x) return null;
  const own = maps().byKey.get(x.row.key) ?? null;
  return { key: x.row.key, title: x.row.title, artist: x.row.artist, album: x.row.album ?? null, dur: x.row.ms / 1000, playing: x.playing, pos: x.position, rate: x.rate, coverId: own?.coverId ?? sessionCover(x.row.src[0].sid), track: own };
}

function attachHost(l: Live) {
  setOthersListen(true);
  setSessionSince(state.resumed ? 0 : Date.now());
  l.seq = Date.now(); // a reload starts above anything the guest has seen
  l.hostSamples = [];
  l.coverCache = new Map();
  // Guest requests.
  l.offs.push(
    l.ch.ctl.on((msg, from) => {
      if (!l.once.take(from.memberId, msg.e, msg.id, kindOf(msg.action))) return slog('a repeat or an older press, left out', { action: msg.action });
      const snap = l.room.getSnapshot();
      const members = snap.room ? Object.keys(snap.room.members) : [];
      // M12 WP5: this guest's powers (P1 play / pause / seek, P2 skip / previous) decide, not the old one switch.
      const d = controlDecision(msg, { allowControl: false, powers: guestPowers(from.memberId), from: from.memberId, host: snap.me.memberId, members, hasTrack: heardNow(l) !== null });
      l.ch.ack.send(d.ok ? { id: msg.id, ok: true } : { id: msg.id, ok: false, reason: d.reason, ...(d.need ? { need: d.need } : {}) }, from.memberId);
      if (d.ok) applyControl(msg);
    }),
  );
  l.offs.push(
    l.ch.hello.on((_m, from) => {
      sendNow(l, from.memberId);
      void sendCover(l, from.memberId);
      if (state.lyrics && state.lyrics.id === state.now?.track?.id) safeSend(() => l.ch.lyrics.send(state.lyrics!, from.memberId));
      // M12 WP4 + WP5: its powers and the top of the remote playlist.
      l.hq?.rulesSent.delete(from.memberId);
      syncRules(l);
      sendHead(l, from.memberId);
    }),
  );
  attachHostQueue(l);
  // The host's own lyrics view resolving (a sidecar read, an online answer) can be better than the cache: send that.
  l.offs.push(lyricsStore.subscribe(() => void sendLyrics(l)));
  l.offs.push(playerStore.subscribe(() => onHostPlayer(l)));
  l.offs.push(hostRules.subscribe(() => l.lastSent && l.lastSent.allow !== sessionAllowsControl() && sendNow(l)));
  l.offs.push(sound.subscribe(() => l.lastSent && Math.abs(l.lastSent.rate - rateNow()) > 1e-3 && sendNow(l)));
  l.timers.push(setInterval(() => sendNow(l), 4000));
  // Send-side loudness for the delay measurement (every 20-25 ms, sent every 2 s while someone listens).
  l.timers.push(setInterval(() => sampleHost(l), 25));
  l.timers.push(setInterval(() => sendEnvelope(l), 2000));
  if (l.mix) set({ sending: true }); // (every device plays the mix itself)
  l.offs.push(sessionLib.subscribe(() => l.mix && onHostPlayer(l)));
  tapAudio(l);
  onHostPlayer(l);
}

function applyControl(m: ControlMessage) {
  const p = playerStore.get();
  if (live?.mix) {
    const lib = sessionLib.get();
    if (m.action === 'shuffle') return lib?.setModes({ shuffle: m.on });
    if (m.action === 'repeat') return lib?.setModes({ repeat: m.mode });
    return lib?.request(m.action, m.sec);
  }
  if (m.action === 'shuffle' || m.action === 'repeat') {
    const to = m.action === 'shuffle' ? { shuffle: m.on } : { repeat: m.mode };
    if (to.shuffle !== undefined) player.shuffle(to.shuffle);
    if (to.repeat) player.repeat(to.repeat);
    return;
  }
  if (m.action === 'next') void player.next();
  else if (m.action === 'prev') void player.prev();
  else if (m.action === 'seek' && m.sec !== undefined) player.seek(m.sec);
  else if (m.action === 'play') startForGuest(); // (not toggle: a second Play while the song is still starting paused it)
  else if (m.action === 'pause') player.pause();
  else if (m.action === 'toggle') void (p.playing ? player.toggle() : startForGuest());
}
/** A guest pressed Play. Where this page may not start it alone (a folder or the browser waits for a tap), they are told. */
let tapNeeded = 0;
function startForGuest() {
  const l = live;
  void player.play().then(() => {
    const now = playerStore.get();
    if (live !== l || !l || now.playing || !now.error) return;
    tapNeeded++;
    slog('guest play needs a tap here', {});
    sendNow(l);
  });
}

/** Tap the sound chain once it exists (the first Play builds it): fx.output -> a MediaStream for the guests. */
function tapAudio(l: Live) {
  if (l.dest) return;
  const fx = getFx();
  if (!fx) {
    // A reloaded page nobody touched yet plays silently: the guests get the song straight from the file.
    const raw = silentStream();
    if (!raw || raw === l.raw) return;
    l.raw = raw;
    slog('host sends without its own sound', {});
    return startSending(l);
  }
  l.raw = undefined;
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
  startSending(l);
}
function startSending(l: Live) {
  set({ sending: true });
  l.sendTargets = undefined;
  refresh();
  if (l.lastSent) sendNow(l); // the guests learn at once that the music is coming (`sending`)
}

/** With the mix, only a guest whose device does not play it itself (an old tab, switched off there) gets the sound as a
 *  stream, and only while this device is on Remote: the host's own music is never sent. */
function streamTo(l: Live, guests: string[]): string[] {
  if (!l.mix) return guests;
  const at = (l.firstSeen ??= new Map());
  for (const id of guests) if (!at.has(id)) at.set(id, Date.now());
  const own = sessionLib.get()?.synced();
  return playerStore.get().session && own ? guests.filter((id) => !own.has(id) && Date.now() - at.get(id)! > 8000) : [];
}
function updateStreamTargets(l: Live, all: string[]) {
  const stream = l.dest?.stream ?? l.raw;
  if (!stream) return;
  const guests = streamTo(l, all);
  if (!guests.length && l.sendTargets === undefined) return;
  const key = [...guests].sort().join(',');
  if (key === l.sendTargets) return;
  l.sendTargets = key;
  l.sendHandle?.stop();
  l.sendHandle = guests.length ? l.room.sendStream(stream, { to: guests, metadata: { kind: 'music' } }) : null;
  slog('stream offered', { guests: guests.length });
}

/** Changes when the songs to come do. */
const queueMark = (l: Live): unknown => (l.mix ? sessionLib.get()?.queue()?.rev : playerStore.get().queue);
function onHostPlayer(l: Live) {
  tapAudio(l);
  const h = heardNow(l);
  const id = h?.key.slice(0, 200) ?? null;
  const queue = queueMark(l);
  const last = l.lastSent;
  if (!last) return (sendNow(l), void sendLyrics(l));
  const predicted = last.playing ? last.pos + ((Date.now() - last.at) / 1000) * last.rate : last.pos;
  const pos = h?.pos ?? 0;
  if (id !== last.id) {
    sendNow(l);
    void sendCover(l);
    void sendLyrics(l);
  } else if ((h?.playing ?? false) !== last.playing || queue !== last.queue || Math.abs(pos - predicted) > 1.2) sendNow(l);
  queueChanged(l);
}

function buildNow(l: Live): NowMessage {
  const p = playerStore.get();
  const t = heardNow(l);
  const lib = l.mix ? sessionLib.get() : null;
  const q = lib?.queue();
  const byId = new Map(libraryStore.get().tracks.map((x) => [trackId(x), x]));
  const upNext = l.mix ? (q?.next ?? []).slice(0, 5).map((x) => ({ title: x.ti, artist: x.ar })) : player
    .upcoming(5)
    .map((id) => byId.get(id))
    .filter((x) => !!x)
    .map((x) => ({ title: x!.title.slice(0, 300), artist: x!.artist.slice(0, 300) }));
  const pal = nowPalette.get();
  if (t && l.sections?.id !== t.key) loadSections(l, t.key);
  l.seq = (l.seq ?? Date.now()) + 1;
  return {
    v: 1,
    seq: l.seq,
    track: t
      ? {
          id: t.key.slice(0, 200),
          title: t.title.slice(0, 300),
          artist: t.artist.slice(0, 300),
          ...(t.album ? { album: t.album.slice(0, 300) } : {}),
          durationSec: Math.min(24 * 3600, t.dur),
          // (the colours are those of the song in this device's own player)
          ...(l.mix && p.track?.trackKey !== t.key ? {} : { tint: { accent: hex(stageSafe(pal.accent, false, 0.37)), deep: hex(stageSafe(pal.deep, false, 0.37)) } }),
        }
      : null,
    playing: t?.playing ?? false,
    position: t?.pos ?? 0,
    at: Date.now(),
    rate: t?.rate ?? 1,
    upNext,
    sections: t && l.sections?.id === t.key ? l.sections.list : [],
    allowControl: sessionAllowsControl(),
    host: (l.room.getSnapshot().me.name || 'Host').slice(0, 40),
    sending: !!l.mix || !!(l.dest ?? l.raw),
    ...(!l.mix && !l.dest && !l.raw && state.resumed ? { reloaded: true } : {}),
    modes: lib?.modes() ?? { shuffle: p.queue.shuffle, repeat: p.queue.repeat },
    ...(t && !l.mix && getSessionPlayer()?.ownQuiet() ? { quiet: true } : {}),
    ...(tapNeeded ? { tap: tapNeeded } : {}),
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
  l.lastSent = { id: msg.track?.id ?? null, playing: msg.playing, pos: msg.position, at: msg.at, rate: msg.rate, queue: queueMark(l), allow: msg.allowControl };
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
  // (a guest's song: its own device found them, library/songInfo.ts)
  const shared = () => {
    const a = !l.sections?.list.length && sharedInfo.get(key)?.a;
    if (a) take(a);
  };
  shared();
  l.offs.push(off, sharedInfo.subscribe(shared));
}

/** The playing cover as a small JPEG data URL (about 4-8 kB at 112 px), once per cover. */
function coverData(l: Live, coverId: string): Promise<string | null> {
  let p = l.coverCache!.get(coverId);
  if (!p) {
    p = coverThumb(coverId, 112, 24_000);
    l.coverCache!.set(coverId, p);
    // (no picture yet, e.g. its owner is still connecting: look again next time)
    void p.then((u) => u || l.coverCache?.delete(coverId));
  }
  return p;
}

async function sendCover(l: Live, to?: string) {
  const t = heardNow(l);
  if (!t) return;
  // (the song before this one must not lend it its picture while this one's is on its way)
  if (l.coverOf !== t.key) ((l.coverOf = t.key), state.cover && set({ cover: null }));
  const url = t.coverId ? await coverData(l, t.coverId) : null;
  if (live !== l || heardNow(l)?.key !== t.key) return;
  set({ cover: url });
  if (l.room.getSnapshot().status.kind === 'in-room') safeSend(() => l.ch.cover.send({ id: t.key.slice(0, 200), url }, to));
}

/** Send the playing song's lyrics to every guest, once per song (again only when they change). */
async function sendLyrics(l: Live) {
  const h = heardNow(l);
  const t = h?.track;
  if (!h || !t) return; // (a song only another device has: that device is asked, library/songInfo.ts)
  const store = lyricsStore.get();
  // Skip the store's own ticks for other songs, and repeats once this song's lyrics are known.
  if (l.lyricsFor === t.trackKey && !(store.trackKey === t.trackKey && store.status === 'ready')) return;
  l.lyricsFor = t.trackKey;
  const r = await ownLyrics(t).catch((): ResolvedLyrics => ({ kind: 'none' }));
  if (live !== l || heardNow(l)?.key !== h.key) return;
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
  heldPress.wire({
    away: () => live === l && state.view.kind === 'reconnecting',
    say: (play) => guestNotices.push(play ? `${hostLabel()} is reconnecting. The song starts when they are back` : `${hostLabel()} is reconnecting. The song stops when they are back`),
  });
  l.offs.push(() => heldPress.wire(null));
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
      if (state.now && (msg.tap ?? 0) > (state.now.tap ?? 0)) guestNotices.push(`${hostLabel()} has to press Play on their own device first`);
      set({ now: msg, cover, lyrics });
      syncGuestMedia(l);
      if (heldPress.waiting() && state.view.kind === 'live') setTimeout(() => live === l && heldPress.back(), 400); // (the rest of the host's page comes up too)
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
  l.offs.push(
    l.ch.ack.on((msg, from) => {
      if (l.hostId && from.memberId !== l.hostId) return;
      // M12 WP4: the answer to a queue edit says what happened (or why not, with the least power that would allow it).
      const e = l.edits?.get(msg.id);
      if (e) {
        l.edits!.delete(msg.id);
        if (e.group) {
          // M13 WP-D item 6: a split edit answers once, when every part has its answer.
          e.group.acks.push(msg);
          if (--e.group.left > 0) return;
          return onEditAck(e, { ...mergeEditAcks(e.group.acks), id: msg.id });
        }
        return onEditAck(e, msg);
      }
      if (msg.ok) return;
      if (msg.need && isPower(msg.need)) return void guestNotices.push(`${hostLabel()} hasn’t allowed ${POWER_INFO[msg.need].name.toLowerCase()}`, { power: msg.need, what: POWER_INFO[msg.need].name.toLowerCase() });
      set({ refused: { reason: msg.reason ?? 'not-allowed', n: (state.refused?.n ?? 0) + 1 } });
    }),
  );
  attachGuestQueue(l);
  l.offs.push(
    l.room.onStream((stream, from) => {
      if (l.hostId && from.memberId !== l.hostId) return;
      playStream(l, stream);
    }),
  );
  // The guest's own player: paused on joining (its queue and song stay as they are); its own Play mutes the session.
  // (with the session library it plays on until the session is there; then it is set aside, and comes back with Local)
  if (playerStore.get().playing && !l.mix) void player.toggle();
  l.offs.push(
    playerStore.subscribe(() => {
      const own = playerStore.get().playing || !!getSessionPlayer()?.media().ownPlaying;
      if (own !== state.ownMusic) {
        if (l.audio) l.audio.muted = own;
        set({ ownMusic: own });
        slog('own music', { playing: own });
        remote.setHeard(!own);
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
  const ask = (a: ControlAction) => (guestMay(a) ? () => void sendControl(a) : null);
  updateGuestMediaSession(n, state.cover, {
    // With guest control the phone's play / pause asks the host; without it they pause / play this device only.
    play: () => (guestMay('play') ? void sendControl('play') : unblockAudio()),
    pause: () => (guestMay('pause') ? void sendControl('pause') : (l.audio?.pause(), l.anchor?.pause())),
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
  if (l.mix && !playerStore.get().sessionMode && playerStore.get().playing) void player.toggle(); // (a host without the library)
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
    live = l;
    set({ role: 'host', ready: true, relays: relayHosts(l.room.relaysInUse), short: !opts.long, now: null, cover: null, lyrics: null, resumed: false });
    attachHost(l);
    slog('start pressed', { long: !!opts.long });
    const code = await l.room.create(wanted);
    // Started: everything shows the remote side (2026-12-20), the same as for a guest who joins.
    if (live === l && sessionLibraryOn()) playlistsView.open({ kind: 'session', id: 'songs' });
    save({ role: 'host', name: state.name, code, short: codeKind(code) === 'short', hostId: null });
    const tab = await claimSession(code); // a new room: no other tab can have it
    if (live === l) l.tab = tab || null;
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
    live = l;
    l.tab = tab;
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
/** The right to run this session in this tab; `false` = another tab has it. `null`: no such rule here (flag or knob off). */
async function claimSession(code: string): Promise<TabClaim | null | false> {
  if (!sessionLibraryOn() || readKnobs().oneTab === false) return null;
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
  const who = l.hostName ?? 'The host';
  await endSession();
  guestNotices.push(`${who} didn’t come back, so the session ended here`);
}

/** Host: remove a guest from the session: it is out (and cannot come back in), its songs leave the list, and its device
 *  deletes what it got from the session. */
export async function removeGuest(id: string): Promise<void> {
  const l = live;
  if (l?.role !== 'host') return;
  const name = state.guests.find((g) => g.id === id)?.name ?? 'The guest';
  slog('guest removed', { member: id.slice(0, 6) });
  await (await l.room.ready()).kick(id);
  hostEvents.push(`${name} was removed from the session`);
}

/** Leave (guest) or stop (host). The host's Stop ends the room for everyone (`leave({ end: true })`), so the guest sees
 *  "ended" at once; a guest's leave is a plain leave. */
export const endSession = (): Promise<void> => closeSession('leave');
/** `silent`: another tab of this browser carries the session on: no goodbye to the room, nothing ends for the others. */
async function closeSession(how: 'leave' | 'silent'): Promise<void> {
  const l = live;
  live = null;
  save(null);
  if (l) {
    slog('session end', { role: l.role, view: state.view.kind });
    sessionLib.set(null);
    if (playlistsView.get().open?.kind === 'session') playlistsView.close();
    // M12: the remote playlist goes (guest); exceptions, requests and tags go (host; the rule stays, the last choice).
    if (l.hq?.timer) clearTimeout(l.hq.timer);
    if (l.role === 'guest') {
      remote.end();
      setRemoteApi(null);
      const v = playlistsView.get();
      if (v.open?.kind === 'remote') playlistsView.close();
    } else hostRules.endSession();
    if (l.role === 'guest') (clearGuestMediaSession(), restoreMediaSession());
    for (const off of l.offs) off();
    for (const t of l.timers) clearInterval(t);
    l.sendHandle?.stop();
    try {
      if (l.role === 'host') setOthersListen(false);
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
    // M13: delete every received byte (memory + OPFS) when the session ends or this member leaves.
    const wiped = [l.bytes?.then((b) => b?.end()), l.library?.then((x) => x?.end())].map((p) => p?.catch(() => {}));
    void l.ctx?.close().catch(() => {});
    if (l.hostId) l.room.clock(l.hostId).stop();
    if (how === 'silent') await Promise.resolve(l.room.session?.leave({ silent: true })).catch(() => {});
    else await l.room.leave(l.role === 'host' ? { end: true } : {}).catch(() => {});
    if (how === 'silent') await Promise.race([Promise.all(wiped), new Promise((r) => setTimeout(r, 1500))]); // (the next tab starts with an empty cache folder)
    l.tab?.release();
  }
  set({ role: 'none', view: idleView, code: null, link: null, now: null, cover: null, lyrics: null, resumed: false, sending: false, stream: { live: false, blocked: false }, delay: noDelay, ownMusic: false, refused: null, linkStatus: null, reconnect: { busy: false, result: null }, guests: [] });
}

export const approveGuest = (id: string) => void live?.room.approve(id);
export const rejectGuest = (id: string) => void live?.room.reject(id);
/** The old "Let guests control" switch (boards a / b): on = DJ together, off = Listen only (M12 WP5). */
export const setGuestControl = (on: boolean) => (prefs.set({ togetherGuestControl: on }), hostRules.setPreset(on ? 'dj' : 'listen'));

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
  l.ctlId = (l.ctlId ?? 0) + 1;
  return l.ch.ctl.send({ id: l.ctlId, e: PAGE, action, ...(sec === undefined ? {} : { sec: Math.max(0, sec) }), ...more }, l.hostId);
}

/* ---------------- M12 WP4 + WP5: host side ---------------- */

/** The session rule allows playback control (jb.now's `allowControl`, for guests from before M12). */
const sessionAllowsControl = () => hostRules.get().rule.powers.includes('P1');
/** A guest's powers: the session rule with its exception on top (D4). */
const guestPowers = (member: string) => {
  const r = hostRules.get();
  return effectivePowers(r.rule, r.exceptions[member]);
};

/** trackId / trackKey lookups over the library's shown songs (one copy per song), rebuilt when the list changes. */
let libMaps: { tracks: readonly Track[]; byId: Map<string, Track>; byKey: Map<string, Track> } | null = null;
function maps() {
  const tracks = libraryStore.get().tracks;
  if (libMaps?.tracks !== tracks) {
    const byId = new Map<string, Track>();
    const byKey = new Map<string, Track>();
    for (const t of tracks) {
      byId.set(trackId(t), t);
      if (!t.unplayable && !byKey.has(t.trackKey)) byKey.set(t.trackKey, t);
    }
    libMaps = { tracks, byId, byKey };
  }
  return libMaps;
}
const infoOf: InfoOf = (id) => {
  const t = maps().byId.get(id);
  return t ? { key: t.trackKey, title: t.title, artist: t.artist, dur: t.durationMs / 1000 } : null;
};
const keyOf = (id: string) => maps().byId.get(id)?.trackKey;
const idOfKey = (key: string) => {
  const t = maps().byKey.get(key);
  return t ? trackId(t) : null;
};

function attachHostQueue(l: Live) {
  l.hq = { rev: 1, rows: null, queue: null, tags: null, tracks: null, timer: null, rulesSent: new Map(), pending: new Map() };
  l.offs.push(hostRules.subscribe(() => (queueChanged(l), syncRules(l))));
  l.offs.push(libraryStore.subscribe(() => queueChanged(l)));
  l.offs.push(
    l.ch.page.on((m, from) => {
      if (!isGuest(l, from.memberId)) return;
      const rows = hostRows(l);
      safeSend(() => l.ch.rows.send({ id: m.id, rev: l.hq!.rev, from: m.from, total: rows.length, rows: pageOf(rows, m.from, m.count) }, from.memberId));
    }),
  );
  l.offs.push(
    l.ch.find.on((m, from) => {
      if (!isGuest(l, from.memberId)) return;
      // D1b: only guests with an add power (P3-P6) search the host's library.
      if (l.mix || !canSearch(guestPowers(from.memberId))) return void safeSend(() => l.ch.found.send({ id: m.id, q: m.q.slice(0, 100), songs: [], more: false, refused: true }, from.memberId));
      const index = libraryStore.get().index;
      const ids = index ? searchTracks(index, m.q, 90).map((r) => String(r.id)) : [];
      const queued = new Set(hostRows(l).map((r) => r.key));
      const { songs, more } = findRows(ids, infoOf, queued);
      slog('guest search', { results: songs.length, more });
      safeSend(() => l.ch.found.send({ id: m.id, q: m.q.slice(0, 100), songs, more }, from.memberId));
    }),
  );
  l.offs.push(l.ch.edit.on((m, from) => void (l.once.take(from.memberId, m.e, m.id) && onGuestEdit(l, m, from.memberId, from.name))));
  l.offs.push(
    l.ch.ask.on((m, from) => {
      // M13 WP-H: P10 / P11 only while the session library is open here; the library holds them.
      if (isGuest(l, from.memberId) && isLibPower(m.power)) return askLibPower(l, m.power, m.what, m.id, from);
      if (!isGuest(l, from.memberId) || !isPower(m.power)) return; // a power this host does not know: dropped
      const power = m.power;
      slog('power request', { power, minimised: hostRules.get().book.denied.includes(`${from.memberId}|${power}`) });
      // Already allowed (the rule changed on the way): answer at once and run what needed it.
      if (guestPowers(from.memberId).has(power)) {
        safeSend(() => l.ch.answer.send({ id: m.id, power, ok: true, applied: !!m.edit }, from.memberId));
        if (m.edit) void onGuestEdit(l, m.edit, from.memberId, from.name);
        return;
      }
      const key = `${from.memberId}|${power}`;
      if (m.edit) l.hq!.pending.set(key, { edit: m.edit, member: from.memberId, name: from.name, id: m.id });
      else l.hq!.pending.delete(key);
      hostRules.request({ member: from.memberId, name: from.name, power, what: m.what, at: Date.now(), id: m.id });
    }),
  );
  l.offs.push(
    l.room.onPeer((e) => {
      if (e.type === 'gone' && e.memberId && e.reason === 'left') hostRules.dropMember(e.memberId);
    }),
  );
}

/** M13 WP-H: a guest asks to add its songs (P10) or change the sound (P11): the same card, the library's exception. */
function askLibPower(l: Live, power: LibPower, what: string, id: number, from: { memberId: string; name: string }) {
  const lib = sessionLib.get();
  if (!lib) return;
  slog('power request', { power, minimised: hostRules.get().book.denied.includes(`${from.memberId}|${power}`) });
  if (lib.guestMay(from.memberId, power)) return void safeSend(() => l.ch.answer.send({ id, power, ok: true }, from.memberId));
  hostRules.request({ member: from.memberId, name: from.name, power, what, at: Date.now(), id });
}

const isGuest = (l: Live, member: string) => {
  const snap = l.room.getSnapshot();
  return member !== snap.me.memberId && !!snap.room?.members[member];
};

/** The host's own list as the guests see it. With the mix it is private: they see and change the mix. */
const NO_QUEUE = emptyQueue();
const listNow = () => (live?.mix ? NO_QUEUE : playerStore.get().queue);

/** The queue, the guests' tags or the library changed: a new revision, its head sent to every guest (batched). */
function queueChanged(l: Live) {
  const hq = l.hq;
  if (!hq || live !== l) return;
  const q = listNow();
  const tags = hostRules.get().tags;
  const tracks = libraryStore.get().tracks;
  if (q === hq.queue && tags === hq.tags && tracks === hq.tracks) return;
  hq.queue = q;
  hq.tags = tags;
  hq.tracks = tracks;
  hq.rows = null;
  hq.rev++;
  if (hq.timer) return;
  hq.timer = setTimeout(() => {
    hq.timer = null;
    if (live !== l) return;
    sendHead(l);
    syncRules(l); // a guest's waiting songs may have changed
  }, 80);
}

function hostRows(l: Live): RemoteRow[] {
  const hq = l.hq!;
  if (!hq.rows) {
    const tags = hostRules.get().tags;
    hq.rows = remoteRows(listNow(), infoOf, (id) => tags.get(id)?.name);
  }
  return hq.rows;
}

function sendHead(l: Live, to?: string) {
  if (!l.hq || l.room.getSnapshot().status.kind !== 'in-room') return;
  const rows = hostRows(l);
  const q = listNow();
  const msg: QueueHeadMessage = { rev: l.hq.rev, total: rows.length, label: (q.label || 'This list').slice(0, 120), counts: partCounts(rows), head: pageOf(rows, 0, PAGE_ROWS, REMOTE_MAX_CHARS - 400, 400) };
  safeSend(() => l.ch.q.send(msg, to));
}

/** Each online guest's powers (jb.rules), sent only when they changed for that guest. */
function syncRules(l: Live) {
  if (!l.hq || live !== l || l.room.getSnapshot().status.kind !== 'in-room') return;
  const snap = l.room.getSnapshot();
  const r = hostRules.get();
  const q = player.ownQueue();
  const addedBy = new Map([...r.tags].map(([id, t]) => [id, t.member]));
  for (const id of Object.keys(snap.room?.members ?? {})) {
    if (id === snap.me.memberId || !snap.online.has(id)) continue;
    const powers = effectivePowers(r.rule, r.exceptions[id]);
    const mine = r.book.open.filter((x) => x.member === id);
    const msg: RulesMessage = {
      v: 1,
      powers: POWERS.filter((p) => powers.has(p)),
      preset: r.rule.preset,
      exception: hasException(r.exceptions[id]),
      cap: r.rule.cap,
      waiting: waitingOf(q, addedBy, id),
      asked: mine.map((x) => x.power),
      denied: POWERS.filter((p) => r.book.denied.includes(`${id}|${p}`)),
    };
    const json = JSON.stringify(msg);
    if (l.hq.rulesSent.get(id) === json) continue;
    let ok = false;
    safeSend(() => (ok = l.ch.rules.send(msg, id)));
    if (ok) l.hq.rulesSent.set(id, json);
  }
}

/**
 * A guest's queue edit (jb.edit): decided on the HOST (editDecision: the power, the cap, known songs), applied with the
 * player's own edits (D6 C: a song already waiting moves, never a second copy), answered with jb.ack, told to the host
 * as a toast with Undo (D5), and the songs a guest put into Added get its name tag.
 */
async function onGuestEdit(l: Live, m: EditMessage, member: string, name: string): Promise<void> {
  if (live !== l || !isGuest(l, member)) return;
  if (l.mix) return void safeSend(() => l.ch.ack.send({ id: m.id, ok: false, reason: 'not-found' }, member)); // (an old tab: the host's own list is not shared any more)
  const snap = l.room.getSnapshot();
  const q = player.ownQueue(); // the list the guest sees, also while a song of the remote mix plays
  const ids = m.keys.map(idOfKey);
  const known = ids.every((x) => x !== null);
  const okIds = ids.filter((x): x is string => x !== null);
  const r = hostRules.get();
  const addedBy = new Map([...r.tags].map(([id, t]) => [id, t.member]));
  const d = editDecision(
    { op: m.op, keys: m.keys, by: m.by },
    { from: member, host: snap.me.memberId, members: Object.keys(snap.room?.members ?? {}), powers: guestPowers(member), cap: r.rule.cap, waiting: waitingOf(q, addedBy, member), newInAdded: m.op === 'add' || m.op === 'next' || m.op === 'many' ? newInAdded(q, okIds) : 0, known },
  );
  slog('guest edit', { op: m.op, n: m.keys.length, ok: d.ok, ...(d.ok ? {} : { reason: d.reason }) });
  if (!d.ok) return void safeSend(() => l.ch.ack.send({ id: m.id, ok: false, reason: d.reason, ...(d.need ? { need: d.need } : {}) }, member));
  const before = player.ownSnapshot();
  const songs = okIds.map((id) => maps().byId.get(id)).filter((t): t is Track => !!t);
  let outcome = { added: [] as string[], moved: [] as string[], playing: [] as string[] };
  let fail: 'not-found' | null = null;
  const tagged: string[] = []; // the rows this edit tagged with the guest's name (Undo takes them off again)
  let moves: MovedSong[] = []; // songs this edit MOVED (a reorder, or D6 C's move of a waiting song): Undo puts them back
  let retag = () => {}; // a guest's Remove: the removed song's tag, put back by Undo
  const tagIn = (list: readonly string[]) => list.length && (tagged.push(...list), hostRules.tag(list, { member, name: name.slice(0, 40) }));
  switch (m.op) {
    case 'add':
    case 'next':
    case 'many': {
      const inAdded = new Set(q.upNext);
      outcome = player.addUpNext(okIds, m.op === 'next');
      moves = movedByAdd(q, outcome.moved);
      tagIn(okIds.filter((id) => !inAdded.has(id) && player.ownQueue().upNext.includes(id)));
      break;
    }
    case 'now': {
      const id = okIds[0];
      if (q.current === id && !q.ended) {
        outcome.playing = [id];
        break;
      }
      const inAdded = new Set(q.upNext);
      player.addUpNext([id], true);
      if (!inAdded.has(id)) tagIn([id]);
      const k = queueRows(player.ownQueue()).findIndex((x) => x.kind === 'added' && x.id === id);
      if (k >= 0) await player.jumpTo(k);
      outcome.added = [id];
      break;
    }
    case 'remove': {
      const k = rowIndexOfKey(q, keyOf, m.keys[0]);
      if (k < 0) fail = 'not-found';
      else {
        moves = movedByRemove(q, k); // Undo puts it back even after the queue moved on (putBackRemoves)
        const t = r.tags.get(okIds[0] ?? '');
        if (t) retag = () => hostRules.tag(okIds.slice(0, 1), t); // its "added by" tag comes back with it
        player.removeUpcoming(k);
        hostRules.untag(okIds);
      }
      break;
    }
    case 'move': {
      const k = rowIndexOfKey(q, keyOf, m.keys[0]);
      if (k < 0) fail = 'not-found';
      else {
        moves = movedByReorder(q, k, m.by ?? 0);
        player.moveUpcoming(k, m.by ?? 0);
      }
      break;
    }
    case 'replace':
      if (!player.replaceUpcoming(okIds, { label: `From ${name}`.slice(0, 120), origin: 'other' })) await player.playAll(okIds, false, 'queue', { label: `From ${name}`.slice(0, 120), origin: 'other' });
      break;
    case 'clear':
      player.clearQueue();
      break;
  }
  if (fail) return void safeSend(() => l.ch.ack.send({ id: m.id, ok: false, reason: fail }, member));
  safeSend(() => l.ch.ack.send({ id: m.id, ok: true, added: outcome.added.length, moved: outcome.moved.length, playing: outcome.playing.length }, member));
  if (outcome.playing.length && m.op !== 'many') return; // nothing changed: no toast
  const after = player.ownQueue();
  const undo = () => {
    const plan = planUndo(m.op, after, player.ownQueue(), outcome.added, moves);
    slog('guest edit undo', { op: m.op, plan: plan.kind });
    if (plan.kind === 'restore-play') return void (player.restore(before), hostRules.untag(tagged));
    if (plan.kind === 'restore-queue' && player.undoClear(before.queue)) return void (hostRules.untag(tagged), retag());
    if (plan.kind === 'up-next') return (player.restoreUpNext(plan.upNext), hostRules.untag(tagged));
    // the queue as it is now with the change taken back (undoClear = put a whole queue in, while the same song plays)
    if (plan.kind === 'queue' && player.undoClear(plan.queue)) return void (hostRules.untag(tagged), retag());
    hostEvents.push('Can’t undo that: the queue has changed since');
  };
  const dir = m.op === 'move' ? ((m.by ?? 0) < 0 ? ' up' : ' down') : '';
  hostEvents.push(`${name} ${editWords(m.op, songs, outcome.moved.length)}${dir}`, undo);
}

/** Host UI: "Allow for this guest" on a power request (an exception, D4); runs the edit that needed it. */
export function allowPowerRequest(key: string) {
  const l = live;
  const card = hostRules.allow(key);
  if (!l || l.role !== 'host' || !card) return;
  const p = l.hq?.pending.get(key);
  l.hq?.pending.delete(key);
  slog('power allowed', { power: card.power });
  if (isLibPower(card.power)) sessionLib.get()?.setGuest(card.member, card.power, true);
  safeSend(() => l.ch.answer.send({ id: card.id, power: card.power, ok: true, applied: !!p }, card.member));
  if (p) void onGuestEdit(l, p.edit, p.member, p.name);
}
/** Host UI: "Not now" (later identical requests from this guest arrive minimised, D3 note). */
export function denyPowerRequest(key: string) {
  const l = live;
  const card = hostRules.deny(key);
  if (!l || l.role !== 'host' || !card) return;
  l.hq?.pending.delete(key);
  slog('power not now', { power: card.power });
  safeSend(() => l.ch.answer.send({ id: card.id, power: card.power, ok: false }, card.member));
}

/* ---------------- M12 WP4 + WP5: guest side ---------------- */

const hostLabel = () => state.now?.host ?? remote.get().host ?? 'The host';

function attachGuestQueue(l: Live) {
  l.edits = new Map();
  l.pagesAsked = new Map();
  l.findId = 0;
  remote.start(state.now?.host ?? '', state.name.trim() || 'Guest');
  const fromHost = (memberId: string) => !l.hostId || memberId === l.hostId;
  l.offs.push(l.ch.rules.on((m, from) => fromHost(from.memberId) && (remote.rules(m), syncGuestMedia(l))));
  l.offs.push(l.ch.q.on((m, from) => fromHost(from.memberId) && remote.head(m)));
  l.offs.push(l.ch.rows.on((m, from) => fromHost(from.memberId) && remote.page(m.rev, m.from, m.total, m.rows)));
  l.offs.push(l.ch.found.on((m, from) => fromHost(from.memberId) && remote.found(m.q, m.songs, m.more, !!m.refused)));
  l.offs.push(
    l.ch.answer.on((m, from) => {
      if (!fromHost(from.memberId) || !isAnyPower(m.power)) return;
      const what = powerWords(m.power);
      guestNotices.push(m.ok ? `${hostLabel()} allowed ${what}${m.applied ? ' · done' : ''}` : `${hostLabel()} said not now to ${what}`);
    }),
  );
  l.offs.push(
    together.subscribe(() => {
      if (live === l && state.now?.host) remote.setHost(state.now.host);
    }),
  );
  const nextId = () => (l.ctlId = (l.ctlId ?? 0) + 1);
  setRemoteApi({
    page(from) {
      if (live !== l || !l.hostId) return;
      const rev = remote.get().cache.rev;
      const k = `${rev}:${from}`;
      const at = l.pagesAsked!.get(k);
      if (at && Date.now() - at < 3000) return; // in flight
      l.pagesAsked!.set(k, Date.now());
      if (l.pagesAsked!.size > 200) l.pagesAsked!.clear();
      safeSend(() => l.ch.page.send({ id: nextId(), rev: Math.max(0, rev), from, count: PAGE_ROWS }, l.hostId!));
    },
    find(q) {
      const text = q.trim().slice(0, 100);
      if (live !== l || !l.hostId || !text) return void remote.clearFind();
      remote.findBusy(text);
      safeSend(() => l.ch.find.send({ id: (l.findId = (l.findId ?? 0) + 1), q: text, mode: 'whole' }, l.hostId!));
    },
    edit(op, keys, opts = {}) {
      if (live !== l || !l.hostId) return false;
      // M13 WP-D item 6: a `many` that does not fit one message goes as several (one answer for all of them).
      const parts = op === 'many' ? splitEditKeys(keys.slice(0, 200)) : [keys.slice(0, 200)];
      const group = parts.length > 1 ? { left: parts.length, acks: [] as AckMessage[] } : undefined;
      let any = false;
      for (const part of parts) {
        const id = nextId();
        l.edits!.set(id, { op, words: opts.words ?? '', ...(group ? { group } : {}) });
        let ok = false;
        safeSend(() => (ok = l.ch.edit.send({ id, e: PAGE, op, keys: part, ...(opts.by ? { by: opts.by } : {}) }, l.hostId!)));
        if (ok) any = true;
        else (l.edits!.delete(id), group && group.left--);
      }
      if (parts.length > 1) slog('guest edit split', { op, parts: parts.length, sent: any });
      return any;
    },
    ask(power, what, edit) {
      if (live !== l || !l.hostId) return false;
      let ok = false;
      // (An edit carried by a request must fit inside it: a too-large `many` carries its first part, M13 item 6.)
      const askKeys = edit ? splitEditKeys(edit.keys.slice(0, 200), REMOTE_MAX_CHARS - 600)[0] : [];
      safeSend(() => (ok = l.ch.ask.send({ id: nextId(), power, what: what.slice(0, 200), ...(edit ? { edit: { id: 0, op: edit.op, keys: askKeys, ...(edit.by ? { by: edit.by } : {}) } } : {}) }, l.hostId!)));
      if (ok) guestNotices.push(`Asked ${hostLabel()} for ${powerWords(power)}`);
      return ok;
    },
    control: (a) => sendControl(a),
  });
}

function onEditAck(e: { op: EditOp; words: string }, m: AckMessage) {
  const host = hostLabel();
  if (!m.ok) {
    if (m.reason === 'not-allowed') {
      const need = m.need && isPower(m.need) ? m.need : leastPower(e.op);
      return guestNotices.push(`${host} hasn’t allowed ${POWER_INFO[need].name.toLowerCase()}`, { power: need, what: e.words || POWER_INFO[need].name.toLowerCase() });
    }
    return guestNotices.push(m.reason === 'cap' ? `${host} allows only ${remote.get().rules?.cap ?? 'a few'} of your songs waiting at once` : m.reason === 'not-found' ? 'That song is not in the queue any more' : 'That did not go through');
  }
  const w = e.words ? ` ${e.words}` : '';
  if (m.playing) return guestNotices.push(`Already playing${w}`);
  const done: Record<EditOp, string> = { add: m.moved ? 'Moved to the end of Added' : 'Added to the end', next: m.moved ? 'Moved up: plays next' : 'Plays next', now: 'Playing now', many: `Added ${(m.added ?? 0) + (m.moved ?? 0)} songs`, remove: 'Removed', move: 'Moved', replace: 'Replaced what comes next', clear: 'Cleared what comes next' };
  guestNotices.push(`${done[e.op]}${w}`);
}

/**
 * Picker boards only (round m12r1): show the host's popover as if a guest were listening (no room, nothing goes
 * online; `null` puts the idle state back). The app never calls it.
 */
export function demoTogether(kind: 'host' | null, guest = 'Pocket') {
  if (live) return;
  if (!kind) return void set({ role: 'none', view: idleView, now: null, guests: [], sending: false });
  const t = libraryStore.get().tracks[0];
  const id = 'demo-guest';
  set({
    role: 'host',
    ready: true,
    sending: true,
    guests: [{ id, name: guest, online: true, link: 'direct' }],
    view: { ...idleView, kind: 'live', peer: { id, name: guest }, direct: true },
    now: t ? { v: 1, seq: 1, track: { id: t.trackKey.slice(0, 200), title: t.title, artist: t.artist, durationSec: t.durationMs / 1000 }, playing: false, position: 0, at: Date.now(), rate: 1, upNext: [], sections: [], allowControl: true, host: state.name || 'Host' } : null,
  });
}

/** The remote playlist's name for this session (D1). */
export const remotePlaylistName = () => remoteName(hostLabel());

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
  // M13 WP-G: a session song: the room plays on by its own timeline; only this device's sound waits for the tap
  // (a toggle would pause everyone).
  if (wakeSessionSound()) return;
  if (live.mix) return void (sessionLib.get()?.line()?.playing || sessionLib.get()?.request('play'));
  if (!playerStore.get().playing) void player.toggle();
  else tapAudio(live);
}

/** M13 WP-G: start this device's session song inside a tap (false = no session song here). */
export function wakeSessionSound(): boolean {
  const p = getSessionPlayer();
  if (!getSessionGovernor() || !p?.inSession() || !p.current()) return false;
  void p.syncPlay();
  if (live?.role === 'host') {
    getSessionGovernor()?.request('play'); // (nothing when it plays already)
    tapAudio(live);
  }
  if (state.stream.blocked) unblockAudio();
  if (sessionNotes.get().sound) sessionNotes.set({ sound: false });
  return true;
}

/** Guest: stop my own music and listen to the session again. */
export function backToSession() {
  if (live?.mix && sessionLib.get()) return void sessionLib.get()!.setMode('remote');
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
  // M13 session library: its service worker is registered when a session starts or is joined (makeRoom), so a browser
  // that never listens together never touches the service-worker API; switched off, the next load removes the worker.
  if (!sessionLibraryOn() && hadSessionSw()) void import('./bytes/swBridge').then((m) => m.unregisterSessionSw());
  // Tests and the e2e script read the session through this (state only; no controls).
  (window as unknown as Record<string, unknown>).__jukeboxTogether = { state: () => together.get(), level: receivedLevel, position: sharedPosition, roomStatus: () => live?.room.getSnapshot().status.kind ?? null, debugLog: debugLogText, remote: () => remote.get(), hostRules: () => hostRules.get(), sizes: () => Object.fromEntries(sizes) };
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
    live = l;
    l.tab = tab;
    l.hostId = saved.hostId;
    l.keepPage = !claim && saved.hostId !== null;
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
