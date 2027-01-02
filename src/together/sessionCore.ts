import { useSyncExternalStore } from 'react';
import type { Channel, PeerRoom } from '@theclearsky/easy-peer-room';
import { deriveView, type GuestState, type Role, type TogetherView } from './model';
import { togetherLog } from './debugLog';
import type { LogMsg } from './logShare';
import type { Talk, TalkMsg } from './talk';
import type { TabClaim } from './tabs';
import type { SessionBytes } from './bytes/attach';
import type { SessionLibrary } from './library/attach';
import { createOnce } from './once';
import { roomNow } from './heard';
import { createAnswers, createResend } from './resend';
import { createAsker, createCounter, createSeen } from './newest';
import type { Way } from './relay/linkWay';
import type { VerHeard, Ver, VersionNote } from './wire';
import type { RunningParts } from './parts/run';
import type { Reconnector, ReconnectResult } from './reconnect';
import type { AckMessage, ControlMessage, CoverMessage, LyricsMessage, NowMessage, SharedSection } from './protocol';
import type { AnswerMessage, AskMessage, RulesMessage } from './protocol';

/**
 * The session's state, its store and the one live session of this page (session.ts runs it; sessionHost.ts and
 * sessionGuest.ts are its two halves). Split out 2026-12-22 (bug-prevention P6): a live session is a host's OR a
 * guest's, never both, so the fields of the other half cannot be written (`Live` below).
 */

export const NAME_KEY = 'clearsky-music-jukebox-together-name'; // localStorage: the name you go by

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
  /** Host: this session came back after the page reloaded. */
  resumed: boolean;
  /** Guest: the clock's round trip to the host (ms), when known. */
  rttMs: number | null;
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
  /** Which way the link to each member goes (read from the connection; relay/linkWay.ts): direct or through a relay. */
  ways: Readonly<Record<string, Way>>;
};


export const idleView = deriveView({ role: 'none', status: { kind: 'idle' }, me: '', owner: null, members: [], online: new Set(), requests: [], direct: new Set(), hostId: null, seenHost: false, hostLeft: false, guestsSeen: new Set() });

const readName = () => {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
};

export let state: TogetherState = {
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
  rttMs: null,
  pending: null,
  busy: false,
  error: null,
  refused: null,
  linkStatus: null,
  reconnect: { busy: false, result: null },
  guests: [],
  versions: [],
  ways: {},
};
const listeners = new Set<() => void>();
export function set(patch: Partial<TogetherState>) {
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


/** What every live session has, host or guest. */
type LiveBase = {
  room: PeerRoom;
  /** wire.ts: what each reachable member said about its version. */
  verHeard: Map<string, VerHeard>;
  /** When this page last sent its version to each member (wire.ts: again while unanswered). */
  verSent: Map<string, number>;
  ch: {
    ver: Channel<Ver>;
    /** Everyone's debug log (logShare.ts). */
    log: Channel<LogMsg>;
    /** What the people write to each other (talk.ts). */
    talk: Channel<TalkMsg>;
    now: Channel<NowMessage>;
    cover: Channel<CoverMessage>;
    lyrics: Channel<LyricsMessage>;
    ack: Channel<AckMessage>;
    ctl: Channel<ControlMessage>;
    hello: Channel<{ want: 'all' }>;
    // M12 WP4 + WP5
    rules: Channel<RulesMessage>;
    ask: Channel<AskMessage>;
    answer: Channel<AnswerMessage>;
  };
  talk?: Talk;
  /** What the files in parts/ added to this session. */
  parts?: RunningParts;
  offs: (() => void)[];
  timers: ReturnType<typeof setInterval>[];
  hostId: string | null;
  /** Back after a reload: the page it was on stays. */
  keepPage?: boolean;
  seenHost: boolean;
  hostLeft: boolean;
  guestsSeen: Set<string>;
  /** M12: fresh WebRTC connections on request (button) or once when the page comes back. */
  reconnector: Reconnector;
  /** M12: what the log last said about the view and the link status (log only changes). */
  logged?: string;
  loggedLink?: string;
  /** M13 WP-A/B: the byte transport + session cache, attached lazily. */
  bytes?: Promise<SessionBytes | null>;
  /** Watches the remote queue, for the question at the end (set once the library is there). */
  left?: typeof import('./leftover');
  /** M13 WP-C: the session library index (host) / list, shares, Whole search (every member). */
  library?: Promise<SessionLibrary | null>;
  /** M13 WP-G: this tab is the session's active one (released when it ends). */
  tab?: TabClaim | null;
};
/** The host's half: what it sent and keeps for sending. */
type HostParts = {
  role: 'host';
  /** The guest requests applied lately (once.ts). */
  once: ReturnType<typeof createOnce>;
  /** jb.now's sequence (a reload starts above anything a guest has seen). */
  seq: number;
  lastSent: { id: string | null; playing: boolean; pos: number; at: number; rate: number; queue: unknown; allow: boolean } | null;
  sections: { id: string; list: SharedSection[] } | null;
  coverCache: Map<string, Promise<string | null>>;
  /** The song (trackKey) `state.cover` belongs to. */
  coverOf: string | null;
  /** The playing song's cover as last sent, with its number (newest.ts). */
  cover: { id: string; url: string | null; n: number } | null;
  /** The next number for a cover, lyrics or rules message. */
  nextN: () => number;
  lyricsFor: string | null;
  lyricsSent: string | null;
  /** M12 WP5: each guest's powers as last sent, and when (jb.rules goes when they change, and again: newest.ts); null until attached. */
  rulesSent: Map<string, { json: string; n: number; at: number }> | null;
  /** The jb.ack answers sent lately: a repeat of an applied request gets the same one again (resend.ts). */
  answers: ReturnType<typeof createAnswers<AckMessage>>;
};
/** The guest's half: what came from the host, and its own requests. */
type GuestParts = {
  role: 'guest';
  covers: Map<string, { url: string | null; n: number }>;
  /** The number of the powers it holds (newest.ts). */
  rulesN: number | undefined;
  /** Asks the host for a cover or lyrics that jb.now names and that did not come. */
  asker: ReturnType<typeof createAsker>;
  /** jb.answer copies already said. */
  answerNew: (key: string) => boolean;
  lyricsById: Map<string, LyricsMessage>;
  ctlId: number;
  /** jb.ctl requests sent again until the host answers (resend.ts). */
  resend: ReturnType<typeof createResend>;
  helloFor: string | null;
  hostName: string | null;
  /** The session page opened once (on joining). */
  openedRemote: boolean;
};
export type HostLive = LiveBase & HostParts;
export type GuestLive = LiveBase & GuestParts;
export type Live = HostLive | GuestLive;
export const hostParts = (): HostParts => ({ role: 'host', once: createOnce(), seq: roomNow(), lastSent: null, sections: null, coverCache: new Map(), coverOf: null, cover: null, nextN: createCounter(), lyricsFor: null, lyricsSent: null, rulesSent: null, answers: createAnswers<AckMessage>() });
export const guestParts = (): GuestParts => ({ role: 'guest', covers: new Map(), rulesN: undefined, asker: createAsker(), answerNew: createSeen(), lyricsById: new Map(), ctlId: 0, resend: createResend(), helloFor: null, hostName: null, openedRemote: false });

/** This page's one live session (session.ts sets it). */
export let live: Live | null = null;
export const setLive = (l: Live | null) => void (live = l);
/** `l` is still this page's session (a check, so TypeScript does not narrow the imported `live` for good). */
export const isCurrent = (l: Live) => live === l;

/** M12: the largest message sent per channel (JSON characters), for the e2e's check against the relays' 64 KiB. */
export const sizes = new Map<string, { n: number; max: number }>();
export function sized<T>(c: Channel<T>): Channel<T> {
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
export const slog = (event: string, data?: Record<string, unknown>) => togetherLog.add('app', event, data);
/** Every title / artist / album / up-next name seen in this page's sessions: the copied log replaces them. */
export const seenNames = new Set<string>();
export function rememberNames(n: NowMessage | null) {
  if (!n) return;
  const add = (x: string | undefined) => x && seenNames.size < 1000 && seenNames.add(x);
  add(n.track?.title);
  add(n.track?.artist);
  add(n.track?.album);
  for (const u of n.upNext) (add(u.title), add(u.artist));
}

/** A message that fails its own schema is a bug here, never a reason to break playback: log and carry on. */
export function safeSend(send: () => boolean) {
  try {
    send();
  } catch (e) {
    console.warn('[together] message not sent:', e);
  }
}

