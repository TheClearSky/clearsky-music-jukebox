import type { Track } from '@/library/model';
import type { Sound } from './sound';

/**
 * M13 WP-D: a song the player plays but does not own (Listen together's session library). Pure: no DOM, no network.
 *
 *   Track         a file in one of THIS device's folders: folderId + fileKey -> a File -> a Blob URL
 *   SessionTrack  a song another member shared: sid (random) + its owner + the whole-file hash -> the session byte
 *                 cache's service-worker URL (WP-B), and the OWNER's sound settings (ref + version, WP-C; Q1/Q3)
 *
 * This file is the seam between the player (main chunk) and the session-library code (a lazy chunk that only exists
 * while the `sessionLibrary` flag is on): the player registers its session functions here, the session code registers
 * its source provider here, and neither imports the other. With the flag off nothing ever registers a provider, no
 * session id ever enters a queue, and the player behaves exactly as before.
 *
 * Queue items in a session are ids made from the sid (`sessionTrackId`); they can never collide with a library id
 * (`folderId\0fileKey`, whose folder ids never start with \u0001).
 */
export type SessionTrack = {
  sid: string;
  /** The song's identity (artist | title | duration bucket): likes and play logs hang off it (Q6 A). */
  trackKey: string;
  title: string;
  artist: string;
  featuring?: readonly string[];
  album: string | null;
  durationMs: number;
  /** The member whose device has the file, and its name (for "Playing <name>'s sound"). */
  owner: string;
  ownerName: string;
  /** From the session library row: what the bytes must be. */
  size: number;
  mime: string;
  codec: string | null;
  /** Whole-file SHA-256. */
  hash: string;
  /** SHA-256 of the block-hash list (binds the byte manifest to this row; absent from older rows). */
  mh?: string;
  /** The owner's sound settings: reference + version (a new version = fetch the snapshot again). */
  snd: { ref: string; ver: number };
  /** Who added it (to the mix or to the queue) when that is not the owner: ITS sound plays. */
  by?: string;
  byName?: string;
};

/** How a session song reaches the element. `sw`: the service-worker URL; `blob`: the whole verified file (no worker
 *  in control); `local`: the owner itself plays its own shared file. */
export type SessionSource = { url: string; kind: 'sw' | 'blob' | 'local'; revoke: () => void };
/** Whose sound plays: the settings snapshot, at a version, of whoever added the song (`by`, `name`; the owner when it
 *  added its own). */
export type OwnerSound = { sid: string; owner: string; by?: string; name: string; ver: number; sound: Sound };

/** Why a session song cannot play on this device (reported to the host; WP-K later decides the stream fallback). */
export const UNPLAYABLE_WHY = ['format', 'size', 'manifest', 'hash', 'fetch', 'gone'] as const;
export type UnplayableWhy = (typeof UNPLAYABLE_WHY)[number];
export class SessionUnplayable extends Error {
  constructor(readonly why: UnplayableWhy) {
    super(`This song can't play on this device (${why}).`);
  }
}

/** What the session-library code gives the player. */
export type SessionProvider = {
  /** The URL to play from, after the checks (format, manifest vs the index row). Throws SessionUnplayable. */
  source(t: SessionTrack): Promise<SessionSource>;
  /** The way `source` gave does not play here; true: ask again, there is another one. */
  plain?(sid: string): boolean;
  /** The owner's sound for this song, or null when this device IS the owner (its own sound applies). */
  sound(t: SessionTrack): Promise<OwnerSound | null>;
  /** A session song started (log / host bookkeeping). */
  started?(t: SessionTrack): void;
};

/** What the player gives the session-library code. */
export type SessionPlayer = {
  /** Set the listener's own queue aside (T6) and play these session songs from `index`. */
  playSession(tracks: readonly SessionTrack[], index: number): Promise<void>;
  /** This device goes to Remote: its own queue, song and position are set aside as they are, also with no session song yet. */
  enterSession(): Promise<void>;
  /** Put the listener's own queue back at its position; the own sound comes back. `resume`: it plays again if it played
   *  when it was set aside. */
  leaveSession(resume?: boolean): Promise<void>;
  /** A newer snapshot of the owner's sound for the playing session song (applied only if `sid` still plays). */
  setOwnerSound(o: OwnerSound): void;
  /** A session song turned out unplayable on this device while loaded (e.g. the whole-file hash differs). */
  markUnplayable(sid: string, why: UnplayableWhy): void;
  /** M13 WP-G: forget that (its owner was only away): it may be loaded again. */
  retryUnplayable(sid: string): void;
  /** The session song loaded now, or null. */
  current(): SessionTrack | null;
  /** The owner's sound applied now (null = this device's own). */
  ownerSound(): OwnerSound | null;
  inSession(): boolean;
  /** This device's own song, waiting while the session's song sits in the player (null: none, or no session song). */
  asideTrack(): { track: Track; position: number } | null;
  /** Its own song only sits there from before this session (restored, or paused earlier): nobody in it heard it. */
  ownQuiet(): boolean;
  /** Its own list, also while the session's song plays: the ids in it. */
  ownIds(): ReadonlySet<string>;
  /* ── M13 WP-E: the sync engine drives the element through these (only it, only for session songs) ── */
  /** Enter session mode if needed and load this song PAUSED at `startSec` (the owner's sound applied). False when it
   *  cannot play here (or a newer load took over). */
  syncLoad(t: SessionTrack, startSec: number): Promise<boolean>;
  /** Start the loaded session song now (the play log row opens). */
  syncPlay(): Promise<boolean>;
  syncPause(): void;
  syncSeek(sec: number): void;
  /** The drift controller's factor (1 = none), composed with the owner's speed by rate.ts, the only rate writer. */
  setNudge(factor: number): void;
  /** The session queue ended (or the host plays its own music): pause, and the owner's sound ends (WP-D item 3). */
  syncIdle(): void;
  /** The song that plays gets quiet over the next `sec` seconds; null: as loud as it was. */
  syncFade?(sec: number | null): void;
  /** What the element is doing now. */
  media(): SessionMedia;
};

/** M13 WP-E: the element as the sync engine reads it. */
export type SessionMedia = {
  /** The session song loaded now (null = none, or an own song). */
  sid: string | null;
  t: number;
  paused: boolean;
  ended: boolean;
  seeking: boolean;
  /** readyState >= HAVE_FUTURE_DATA (it can play from here). */
  ready: boolean;
  duration: number;
  /** The speed the settings ask for (the owner's speed), without the nudge; and whether pitch is kept. */
  rate: number;
  keepPitch: boolean;
  nudge: number;
  /** The AudioContext's output delay (s; outputLatency + baseLatency, 0 when unknown). */
  latency: number;
  /** This device's OWN music plays (not a session song): it is not following the session now (P5). */
  ownPlaying: boolean;
};

/**
 * M13 WP-E: while the session queue plays on a device that follows the host's timeline, the player's own controls
 * (play / pause / seek / next / previous, the media keys and the lock screen) are REQUESTS to the session: the host
 * decides (its own, or a guest's by its powers), and every device then does it together. The song's `ended` does not
 * move the queue either (the song change is the host's event, P13). Null = not governed (flag off, or sync off).
 */
export type GovernorOp = 'play' | 'pause' | 'toggle' | 'seek' | 'next' | 'prev';
export type SessionGovernor = { request(op: GovernorOp, sec?: number): void };
let governor: SessionGovernor | null = null;
export const getSessionGovernor = () => governor;
export function setSessionGovernor(g: SessionGovernor | null) {
  governor = g;
}

/**
 * Local and Remote are separate (2026-12-21): while this device is on Remote, playing a list of its own songs is a
 * question for the session (replace the mix, or go to Local?), not something the player does by itself. Null = no session.
 */
export type OwnStart = { ids: readonly string[]; index: number; /** null: a tap on a song of a list. */ shuffle: boolean | null; label?: string; /** Do it on this device after all (it is on Local then). */ here: () => Promise<unknown> };
export type OnRemote = { start(x: OwnStart): void; /** Play next / Add to queue: they go to the remote queue. */ queue(ids: readonly string[], next: boolean): void; /** This song now, for everyone; the queue stays. */ now?(id: string): void };
let onRemote: OnRemote | null = null;
export const getOnRemote = () => onRemote;
export function setOnRemote(f: OnRemote | null) {
  onRemote = f;
}

export const SESSION_FOLDER = '\u0001session';
export const sessionTrackId = (sid: string) => `${SESSION_FOLDER}\u0000${sid}`;
export const isSessionId = (id: string | null | undefined): id is string => !!id && id.startsWith(`${SESSION_FOLDER}\u0000`);
export const sidOfId = (id: string) => (isSessionId(id) ? id.slice(SESSION_FOLDER.length + 1) : null);
export const isSessionTrack = (t: Track | SessionTrack): t is SessionTrack => 'sid' in t && typeof (t as SessionTrack).sid === 'string';

/** The cover id of a remote mix song, by its source (library/sessionCovers.ts finds the picture). */
export const SESSION_COVER = 'session-cover:';
export const sessionCover = (sid: string) => SESSION_COVER + sid;

/**
 * The Track-shaped view of a session song for the existing UI (the bar, the now-playing view, likes by trackKey). It
 * has no file: its folder is the session marker (like the demo songs' 'demo' folder), so every file reader finds no
 * folder and does nothing. trackId(view) === sessionTrackId(sid).
 */
export function viewTrack(t: SessionTrack): Track {
  return {
    fileKey: t.sid,
    folderId: SESSION_FOLDER,
    trackKey: t.trackKey,
    title: t.title,
    artist: t.artist,
    featuring: [...(t.featuring ?? [])],
    album: t.album,
    albumArtist: null,
    trackNo: null,
    discNo: null,
    year: null,
    uploadDate: null,
    genres: [],
    durationMs: t.durationMs,
    codec: t.codec,
    bitrate: null,
    sampleRate: null,
    coverId: sessionCover(t.sid), // (its owner sends the picture; this library's own copy of the song counts first)
    coverSource: null,
    plainLyrics: null,
    sourceUrl: null,
    raw: { title: null, artist: null, genre: null },
    sizeBytes: t.size,
    lastModified: 0,
    scannedAt: 0,
    metadataVersion: 0,
    unplayable: false,
  };
}

/* ---------------- the seam (both sides register here) ---------------- */
let provider: SessionProvider | null = null;
let sessionPlayer: SessionPlayer | null = null;
/** trackKeys of the session songs the player holds now (a like of one is marked "in a session", Q6 A). */
let keys: ReadonlySet<string> = new Set();

export const getSessionProvider = () => provider;
/** The session-library code (flag on, in a session) registers; null when the session ends. */
export function setSessionProvider(p: SessionProvider | null) {
  provider = p;
}
export const getSessionPlayer = () => sessionPlayer;
/** When the session began (ms; 0 = every own song counts as heard, e.g. after a reload in the middle of one). */
let since = 0;
export const setSessionSince = (at: number) => void (since = at);
export const sessionSince = () => since;
/** The player registers itself once (player.ts). */
export function bindSessionPlayer(p: SessionPlayer | null) {
  sessionPlayer = p;
}
export function setSessionKeys(k: Iterable<string>) {
  keys = new Set(k);
}
/** Is this song (by trackKey) one of the session songs the player holds now? */
export const isSessionKey = (trackKey: string) => keys.has(trackKey);
