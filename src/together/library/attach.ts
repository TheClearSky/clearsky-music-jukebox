import type { PeerRoom } from '@theclearsky/easy-peer-room';
import { lightId } from '../light/shelf';
import { arrivingOf, shareOf, type Here } from './sessionRows';
import { folderPermission } from '@theclearsky/easy-folder-management-ui';
import type { Track } from '@/library/model';
import { searchTracks, trackId } from '@/library/search';
import { localKey, withLocalKeys } from '@/library/localKey';
import { coverUrl, library, libraryDb, libraryStore, sessionFiles } from '@/library/store';
import { rateTarget } from '@/player/rate';
import { prefs } from '@/prefs/prefs';
import { setSessionCovers } from '@/library/sessionCovers';
import { sound, type Sound } from '@/player/sound';
import { getSessionPlayer, type UnplayableWhy } from '@/player/sessionTrack';
import type { SessionBytes } from '../bytes/attach';
import { readKnobs } from '../bytes/flag';
import { manifestFor, type Manifest } from '../bytes/blocks';
import { manifestDigest } from './verify';
import { newSid } from '../bytes/protocol';
import { hostEvents, hostRules } from '../hostRules';
import type { Modes } from '../protocol';
import { roomNow } from '../heard';
import { createCounter, isNewer, RULES_REPEAT_MS } from '../newest';
import { guestNotices } from '../remote';
import { createResend } from '../resend';
import { sessionNotes } from '../sessionNotes';
import { DROP_GRACE_MS, HOST_AWAY_END_MS, Presence, sameFile } from './lifecycle';
import { KeepError, originalFile, type KeptFile } from './keep';
import { createPersist, wipePersisted, type FileRef, type SavedHost, type SavedMine } from './persist';
import { allows, canSearch, DEFAULT_SHARE_RULE, effectivePowers, hasP10, hasP11, SHARE_CAPS_Q2, shareDecision, soundEditDecision, type LibPower, type ShareRule } from '../powers';
import { coverThumb } from '../coverThumb';
import { COVER_MAX, COVER_PX, createCovers } from './covers';
import { createSongInfo } from './songInfo';
import { sharedInfo } from '@/lib/sharedInfo';
import { catchyPart } from '@/analysis/catchy/pick';
import type { SongAnalysis } from '@/analysis/model';
import type { SongMap } from '@/player/drop/plan';
import { HEAD_S, headBytes, planAhead, SEEN_BUDGET, soundStart, stuckAfter, type AheadHave } from './ahead';
import { attachRemotePlay, type RemotePlay } from './remotePlay';
import { attachSessionSync, rowWithSource, type SessionSync, type SourceState, type SyncLife } from './sync';
import type { QueueEdit, QueueMsg } from './timeline';
import type { Spot } from '@/player/line';
import {
  featOf, heldPlays, KEY_MAX, LIB_CHANNELS, LIB_FIND_MAX, LIB_MAX_CHARS, LIB_PAGE, LibDownSchema, LibSndSchema, LibUpSchema, SHARE_BATCH, SND_NOW, sizeOf, UNSHARE_MAX,
  type AckMsg, type FindMode, type FoundMsg, type HeadMsg, type LibDown, type LibRow, type LibSource, type LibSnd, type LibUp, type Refusal, type ShareRow, type SndRef, type SrcState, type WholeRow, type WholeState,
  ONLY_MAX,
} from './protocol';
import { prepareShare, type ShareInput } from './share';
import { applyDelta, applyRows, emptyLibCache, keyOfRow, SessionIndex, type LibCache, type Source } from './sessionIndex';
import { WholeConsent, WholeGrants } from './whole';

/**
 * M13 WP-C wired to a Listen-together room (session-library flag only: session.ts imports this lazily, after the byte
 * transport; with the flag off nothing here is loaded, no channel is opened, no message is sent).
 *
 * Host-authoritative: the HOST keeps the index (sessionIndex.ts), decides every share (P10 + the caps, powers.ts),
 * answers pages and searches, routes Whole requests and searches (whole.ts), and broadcasts deltas. Every member (the
 * host too) can share songs from its device (the bytes are offered on the WP-A transport under the same sid), answer a
 * Whole search over its own library when it allowed the asker, and hand out its sound settings (Q1/Q3: every device
 * plays a song with its OWNER's sound; WP-D applies them).
 *
 * WP-G, the lifecycle (rules in lifecycle.ts, what survives a reload in persist.ts): the host prunes a member that left at
 * once and one that dropped after the grace period; a member that comes back tells the host which songs it still has
 * (`src`), and shares again the ones the host already took out; files that changed, went, or wait for a permission are told too.
 *
 * The host runs its own requests through the same handlers (no network). The screens (src/together/ui/session/, WP-H)
 * use this API through sessionLib.ts; the older e2e scripts and the phone test drive it through `window.__jukeboxLibrary`.
 */

type Log = (event: string, data?: Record<string, unknown>) => void;
type From = { memberId: string; name: string };
export type ShareOutcome = { took: string[]; refused: { sid: string; why: Refusal | 'empty' | 'no-file' | 'no-answer'; as?: string; /** its title (this device's own song) */ title?: string }[]; need?: 'P10'; hashMs: number[] };
/** WP-H: "may I add this one?": a song of this device's library that another member found with a Whole search. */
export type AddAsk = { from: string; name: string; key: string; title: string };
/** WP-H: a member as the screens show it. */
export type LibPerson = { id: string; name: string; me: boolean; host: boolean; online: boolean };
export type LibListView = { rev: number; total: number; rows: readonly LibRow[] };

export type SessionLibrary = {
  readonly isHost: boolean;
  /** Share songs from this device (hashes them, offers the bytes, sends index rows to the host). */
  share(items: readonly ShareInput[], onReady?: () => void): Promise<ShareOutcome>;
  /** Share library songs (their files from a granted folder or this tab's opened files; no permission prompt here). */
  shareTracks(tracks: readonly Track[], onReady?: () => void, by?: string): Promise<ShareOutcome>;
  /* WP-H, for the screens */
  alive(): boolean;
  me(): string;
  people(): LibPerson[];
  nameOf(id: string): string;
  /** The songs this device shares, by their trackKey (-> sid). */
  shared(): ReadonlyMap<string, string>;
  /** May THIS device do it (P10 add songs, P11 change the sound)? The host always may. */
  may(p: LibPower): boolean;
  /** How much of a song's bytes is here (0..1), null when nothing of it was fetched (or it is this device's own). */
  arrived(sid: string): number | null;
  /** What is here of it to play: the same, or its lighter copy (`light`) when more of that is here. Only for the screen: a copy is never given on or kept. */
  arriving(sid: string): Here | null;
  /** "Keep a copy" (Q8 B): the whole original file, checked against the row. Throws KeepError. */
  keepCopy(sid: string, onProgress?: (share: number) => void): Promise<KeptFile>;
  /** Song bytes received / sent by this device in this session. */
  traffic(): { in: number; out: number };
  /** These songs play next / at the end of the session queue. False: nothing went out. */
  enqueue(sids: readonly string[], where: 'next' | 'end'): boolean;
  /** The songs waiting in the remote queue, in three runs (see timeline.ts `Ql`); changes to it (a guest asks the host). */
  queue(): QueueMsg | null;
  editQueue(op: QueueEdit, sids?: readonly string[], spot?: Spot): boolean;
  /** The session song playing (or loading) now, and the next one where it is known (the host). */
  nowNext(): { now: string | null; next: string | null };
  /** The user is about to play these (a pointer rests on one, a question is open): every device fetches their start. */
  soon(sids: readonly string[]): void;
  /** Songs at rest on this device's screen: every device fetches their start, when nothing surer needs the link. */
  see(sids: readonly string[]): void;
  /** Members whose device still waits for bytes of the playing song. */
  loading(): readonly string[];
  /** Take every song out of the mix that nobody can play now. How many went; null: not allowed, or no answer. */
  tidy(): Promise<number | null>;
  /** Shuffle and repeat of what everyone hears; null: not known (an older host). Changing them needs P2. */
  modes(): Modes | null;
  setModes(m: Partial<Modes>): void;
  /** Local (this device's own queue) or Remote (the mix): this device only. `resume`: back on Local, its song goes on if
   *  it played before (the default). */
  mode(): 'local' | 'remote';
  setMode(m: 'local' | 'remote', resume?: boolean): Promise<void>;
  /** What everyone hears now (also when this device is on Local). */
  line(): ReturnType<SessionSync['line']>;
  /** What the line leaves beside the songs (voice chat, M16 3.7): how much of the playing one is here, and does it come slowly. Null: none plays. */
  coming(): { ahead: number; toEnd: boolean; line: boolean; light: boolean } | null;
  /** Play / pause / seek / next / previous for everyone (a guest asks). */
  request(op: 'play' | 'pause' | 'toggle' | 'seek' | 'next' | 'prev', sec?: number): void;
  /** The host removed this member: its songs go with it (those of one that leaves stay). */
  forget(member: string): void;
  /** The mix becomes these songs: the others go, whoever shared them. */
  only(keep: readonly string[]): void;
  /** Host: members whose device plays the mix itself (the others need the audio stream). */
  synced(): ReadonlySet<string>;
  /** Take songs back ('all' = every song this device shared). Resolves with how many went. */
  unshare(sids: readonly string[] | 'all'): Promise<number>;
  /** The session library as this device holds it (host: the whole index; member: the loaded part, kept current). */
  list(): LibListView;
  /** Member: load the next page (false when all is loaded). */
  loadMore(): Promise<boolean>;
  loadAll(): Promise<number>;
  /** Search: 'added' = the session library; 'whole' = `member`'s whole library (Whole must be on for it). */
  find(q: string, mode: FindMode, member?: string): Promise<FoundMsg | null>;
  /** Turn Whole on / off for `member` (on = that member is asked; resolves with the state the host reports). */
  wantWhole(member: string, on: boolean): Promise<WholeState>;
  wholeState(member: string): WholeState;
  /** Requests to search THIS device's whole library, waiting for an answer. */
  wholeRequests(): { from: string; name: string }[];
  answerWhole(from: string, ok: boolean): void;
  /** WP-H: who this device already answered (a "Not now" can be changed, an Allow taken back). */
  wholeAnswers(): { from: string; name: string; ok: boolean }[];
  /** WP-H: ask `member` (whose library was searched) to share this song. */
  askToAdd(member: string, song: { key: string; title: string }): boolean;
  /** WP-H: songs others ask THIS device to share, and the answer (the card's two buttons). */
  addAsks(): AddAsk[];
  answerAdd(ask: AddAsk, ok: boolean): Promise<ShareOutcome | null>;
  /** What the host says about this member (P10, caps, its waiting songs). */
  head(): HeadMsg | null;
  mySound(): SndRef;
  /** The newest version of a member's sound this device has heard of (undefined: none). */
  soundVer(member: string): number | undefined;
  /** The owner's sound settings for a source (`snd.ref`), fetched from the owner (cached per version). */
  soundOf(owner: string, ref: string): Promise<{ ver: number; sound: unknown } | null>;
  /** WP-D (P11): change the sound of `owner`'s songs (its `ref`) on the owner's device; the host decides. */
  editSound(owner: string, ref: string, s: Sound): Promise<{ ok: boolean; need?: 'P11'; reason?: string }>;
  /** WP-D: a file this device shared (it plays its own copy, not the bytes from the session). */
  ownBlob(sid: string, hash?: string): Blob | null;
  /** WP-D (F2): tell the host this device cannot play a source. */
  reportUnplayable(sid: string, why: UnplayableWhy): void;
  /** WP-D: the player side (session songs played on this device). */
  readonly play: RemotePlay;
  /* host only */
  shareRule(): ShareRule;
  setShareRule(patch: Partial<ShareRule>): void;
  setGuestP10(member: string, v: boolean | 'session'): void;
  /** WP-H, the powers panel: one guest's exceptions, whether it may, and what the session rule says. */
  guestRule(member: string): { P10?: boolean; P11?: boolean };
  guestMay(member: string, p: LibPower): boolean;
  sessionMay(p: LibPower): boolean;
  setGuest(member: string, p: LibPower, v: boolean | 'session'): void;
  setSession(p: LibPower, on: boolean): void;
  markPlayed(sid: string): void;
  sourcesFor(hash: string): Source[];
  /** WP-D (P11): the session switch (null = off, the host only) and a per-guest exception (wins). */
  soundRule(): { p11: boolean | null };
  setSoundRule(patch: { p11: boolean | null }): void;
  setGuestP11(member: string, v: boolean | 'session'): void;
  /** WP-D (F2): which members reported a source unplayable, and why (WP-K decides the stream fallback). */
  unplayable(): Record<string, Record<string, UnplayableWhy>>;
  stats(): Record<string, unknown>;
  subscribe(fn: () => void): () => void;
  /** WP-G (F8): ask for the folder permission again. Call it INSIDE a tap: the browser shows its prompt only then. */
  keepSharing(): Promise<void>;
  /** WP-G: shared songs waiting for that tap. */
  waitingForTap(): number;
  /** WP-G: write what a reload needs now (before this tab hands the session to another one). */
  saveNow(): void;
  end(): Promise<void>;
};
export type LibraryOptions = {
  /** The page reloaded in this room: bring back what persist.ts kept for it. Absent: a fresh start (old data goes). */
  resume?: string | null;
  /** Guest: the host has been unreachable for too long (lifecycle.ts HOST_AWAY_END_MS). */
  onHostGone?: () => void;
  /** This device was on Local before the reload. */
  local?: boolean;
  now?: () => number;
};

/** A change of the list that is missing: this long it may still come. */
const GAP_WAIT_MS = 600;
/** Songs that come in one after the other: this many times everybody is told at once, then this often (ms). */
const SHARED_FREE = 15, SHARED_MS = 1000;
const CONSENT_KEY = 'clearsky-music-jukebox-session-library-whole-v1';
const WHOLE_TIMEOUT_MS = 6000;
const ANSWER_TIMEOUT_MS = 10_000;
const ASK_AGAIN_MS = 2500;
/** A page of the list is about 17 000 characters (and comes over every relay when there is no direct link): a slow line needs its time. */
const PAGE_TIMEOUT_MS = 45_000;
/** Songs put out when the mix was replaced that the host remembers at most. */
const OUT_MAX = 2000;
/** With this many seconds here a device goes on without asking for more first. */
const URGENT_S = 10;

/** The host's share rule from the knobs (every choice one switch away; caps off by default). */
export function shareRuleFromKnobs(k: Record<string, unknown>): ShareRule {
  const num = (x: unknown, min: number) => (typeof x === 'number' && Number.isFinite(x) && x >= min ? Math.floor(x) : null);
  const caps = k.shareCaps === true;
  return {
    p10: typeof k.p10 === 'boolean' ? k.p10 : DEFAULT_SHARE_RULE.p10,
    songMaxBytes: num(k.shareSongMaxBytes, 1) ?? (caps ? SHARE_CAPS_Q2.songMaxBytes : null),
    waitingMax: num(k.shareWaitingMax, 1) ?? (caps ? SHARE_CAPS_Q2.waitingMax : null),
  };
}

/** A library file without asking for permission: the file, or why not (`tap`: the folder needs its permission again;
 *  `gone`: no such file any more, or a folder that was open for the last visit only). Never prompts. */
async function readRef(t: FileRef): Promise<File | 'tap' | 'gone'> {
  const s = sessionFiles.get(t.folderId)?.get(t.fileKey);
  if (s) return s;
  const folder = libraryStore.get().folders.find((f) => f.id === t.folderId);
  if (!folder?.handle) return 'gone';
  try {
    if ((await folderPermission(folder.handle, false, 'read')) !== 'granted') return 'tap';
    const parts = t.fileKey.split('/');
    let dir: FileSystemDirectoryHandle = folder.handle;
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
    return await (await dir.getFileHandle(parts[parts.length - 1])).getFile();
  } catch (e) {
    return (e as { name?: string })?.name === 'NotAllowedError' ? 'tap' : 'gone';
  }
}
/** The library has read its folders (after a reload that takes a moment). */
function libraryReady(maxMs = 10_000): Promise<void> {
  if (libraryStore.get().ready) return Promise.resolve();
  return new Promise((res) => {
    const done = () => (clearTimeout(t), off(), res());
    const t = setTimeout(done, maxMs);
    const off = libraryStore.subscribe(() => libraryStore.get().ready && done());
  });
}

/** Whole search over THIS device's library (the member being searched; Q10 B). */
function searchOwnLibrary(q: string, shared: ReadonlySet<string>): { songs: WholeRow[]; more: boolean } {
  const st = libraryStore.get();
  if (!st.index) return { songs: [], more: false };
  const byId = new Map(st.tracks.map((t) => [trackId(t), t]));
  const seen = new Set<string>();
  const songs: WholeRow[] = [];
  let used = 300;
  let more = false;
  for (const r of searchTracks(st.index, q, 90)) {
    const t = byId.get(String(r.id));
    if (!t || seen.has(t.trackKey)) continue;
    seen.add(t.trackKey);
    if (songs.length >= LIB_FIND_MAX) {
      more = true;
      break;
    }
    const row: WholeRow = { key: t.trackKey.slice(0, KEY_MAX), title: t.title.slice(0, 300), artist: t.artist.slice(0, 300), ...featOf(t.featuring), ...(t.album ? { album: t.album.slice(0, 300) } : {}), ms: Math.round(Math.min(t.durationMs, 24 * 3600 * 1000)), ...(shared.has(t.trackKey) ? { shared: true } : {}) };
    const c = sizeOf(row) + 1;
    if (used + c > LIB_MAX_CHARS - 300) {
      more = true;
      break;
    }
    used += c;
    songs.push(row);
  }
  return { songs, more };
}

export async function attachSessionLibrary(room: PeerRoom, role: 'host' | 'guest', bytes: SessionBytes | null, log: Log, opts: LibraryOptions = {}): Promise<SessionLibrary> {
  const isHost = role === 'host';
  const knobs = readKnobs() as Record<string, unknown>;
  const now = opts.now ?? roomNow;
  const ms = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : d);
  // ── WP-G: what a reload of this tab brings back (persist.ts) ──
  if (!opts.resume) wipePersisted();
  const persist = createPersist({ code: () => room.getSnapshot().code ?? opts.resume ?? null, log, ...(knobs.persist === false ? { store: null } : {}) });
  const savedMine = opts.resume ? persist.read('mine') : null;
  const savedHost = opts.resume && isHost ? persist.read('host') : null;
  const savedTl = opts.resume && isHost ? persist.read('tl') : null;
  const up = room.channel(LIB_CHANNELS.up, LibUpSchema);
  const down = room.channel(LIB_CHANNELS.down, LibDownSchema);
  const snd = room.channel(LIB_CHANNELS.snd, LibSndSchema);
  const offs: (() => void)[] = [];
  const timers: ReturnType<typeof setInterval>[] = [];
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of [...listeners]) l();
  };
  let ended = false;
  const me = () => room.getSnapshot().me.memberId;
  const hostId = () => (isHost ? me() : (room.getSnapshot().room?.owner ?? null));
  const members = () => Object.keys(room.getSnapshot().room?.members ?? {});
  /** Names of members that went: their songs may still be in the list. */
  const names = new Map<string, string>();
  let listNow: () => readonly LibRow[] = () => [];
  const nameOf = (id: string) => {
    const n = room.getSnapshot().room?.members[id]?.name;
    if (n) names.set(id, n);
    return n || names.get(id) || listNow().flatMap((r) => r.src).find((s) => s.owner === id && s.was)?.was || '';
  };
  const isMember = (id: string) => id !== me() && !!room.getSnapshot().room?.members[id];

  // ── message sizes (the e2e checks them against the relays' 64 KiB) ──
  const sizes = new Map<string, { n: number; max: number }>();
  let dropped = 0;
  const count = (key: string, m: unknown) => {
    const len = sizeOf(m);
    const s = sizes.get(key) ?? { n: 0, max: 0 };
    sizes.set(key, { n: s.n + 1, max: Math.max(s.max, len) });
  };
  const sendVia = <T extends { t: string }>(ch: { send(d: T, to?: string | readonly string[]): boolean; name: string }, m: T, to?: string): boolean => {
    try {
      const ok = ch.send(m, to);
      if (ok) count(`${ch.name}:${m.t}`, m);
      return ok;
    } catch (e) {
      // The schema refused our own message (too large / malformed): a bug, logged, never thrown into a handler.
      log('library: send refused', { t: m.t, error: e instanceof Error ? e.message.slice(0, 120) : String(e) });
      return false;
    }
  };

  // ════════════════════ member side (every device, the host included) ════════════════════
  /** The songs this device shared (sid -> index row, file, trackKey). */
  type Mine = {
    row: ShareRow;
    key: string;
    manifest: Manifest;
    /** null while the file is being read again (a reload) or waits for a permission. */
    blob: Blob | null;
    ref: FileRef | null;
    mod: number;
    state: 'ready' | 'pending' | 'tap';
    /** The host took it into the list. */
    ok: boolean;
    checkedAt: number;
    /** Its file is being read now (all of it, when its hashes are made again): who asks meanwhile waits for the same read. */
    reading?: Promise<void> | null;
  };
  const mine = new Map<string, Mine>();
  let cache: LibCache = emptyLibCache();
  /** What the screens and the player see. A list that starts again from the top (a change came late, or while a page was on
   *  its way) does not show as an empty mix meanwhile: the one before stays until the new one is as far (2027-01-01: "nothing
   *  in the remote mix" again and again on a phone while the host's queue came in). */
  let shown: LibCache = cache;
  const setCache = (c: LibCache) => {
    cache = c;
    if (c.rev >= 0 && (c.rows.length >= c.total || c.rows.length >= shown.rows.length)) shown = c;
  };
  /** Changes that came before the one they follow (by the revision they start from). */
  const early = new Map<number, Extract<LibDown, { t: 'delta' }>>();
  let pageIn = -1;
  function follow() {
    for (const from of early.keys()) if (from < cache.rev) early.delete(from);
    for (let d = early.get(cache.rev); d; d = early.get(cache.rev)) {
      early.delete(d.from);
      const next = applyDelta(cache, d);
      if (!next) return;
      setCache(next);
    }
  }
  /** Changes are missing: they may only be late. Still missing after a moment, with nothing new: the list from the top. */
  let gap: ReturnType<typeof setTimeout> | null = null;
  function waitForGap() {
    if (gap || ended) return;
    const at = cache.rev;
    gap = setTimeout(() => {
      gap = null;
      if (ended || cache.rev < 0 || (!early.size && (head?.rev ?? 0) <= cache.rev)) return;
      if (cache.rev !== at) waitForGap();
      else void loadFirst();
    }, GAP_WAIT_MS);
  }
  let head: HeadMsg | null = null;
  const consent = new WholeConsent(readConsent());
  const askers = new Map<string, string>(); // asker id -> name (for the request list)
  let adds: AddAsk[] = [];
  const wholeOf = new Map<string, WholeState>();
  const waits = new Map<number, (m: LibDown | null) => void>();
  let reqN = 0;
  const nextId = () => (reqN = (reqN + 1) % 0x7fffffff);
  /** Numbers for what the newest of counts (newest.ts). */
  const nextN = createCounter(now);

  const sndRef = savedMine?.snd.ref ?? `snd-${newSid().slice(0, 16)}`;
  let sndJson = JSON.stringify(sound.get());
  let sndVer = savedMine ? savedMine.sound === sndJson ? savedMine.snd.ver : Math.max(savedMine.snd.ver + 1, nextN()) : nextN();
  let sndTimer: ReturnType<typeof setTimeout> | null = null;
  const sndCache = new Map<string, { ver: number; sound: unknown }>();
  /** Members' sound versions as announced (`sndn`), and whose fetched snapshot is older than that. */
  const memberVer = new Map<string, number>();
  const sndStale = new Set<string>();
  const sndWaits = new Map<string, ((v: { ver: number; sound: unknown } | null) => void)[]>();

  function readConsent() {
    try {
      const raw = sessionStorage.getItem(CONSENT_KEY);
      return raw ? (JSON.parse(raw) as Record<string, 'on' | 'denied'>) : null;
    } catch {
      return null;
    }
  }
  const keepConsent = () => {
    try {
      sessionStorage.setItem(CONSENT_KEY, JSON.stringify(consent.toJSON()));
    } catch {
      // private mode: remembered for this page only
    }
  };

  /** Send to the host (the host's own requests run through the same handler, no network). */
  const toHost = (m: LibUp): boolean => {
    if (isHost) {
      queueMicrotask(() => onUp(m, { memberId: me(), name: nameOf(me()) }));
      return true;
    }
    const h = hostId();
    return !!h && sendVia(up, m, h);
  };
  /** Ask the host and wait for the answer with the same id. The same copy goes again every ASK_AGAIN_MS until then (one
   *  lost on the way did nothing, ANALYSIS.md X8, X13), a page after twice as long each time: its answer is long, and a slow line filled up
   *  with copies of it, none in time. Every request is safe to apply twice. */
  const ask = (m: LibUp & { id: number }, ms = ANSWER_TIMEOUT_MS): Promise<LibDown | null> =>
    new Promise((res) => {
      let again: ReturnType<typeof setTimeout> | undefined;
      const later = (wait: number) => void (again = setTimeout(() => (void toHost(m), later(m.t === 'page' ? wait * 2 : wait)), wait));
      if (!isHost) later(ASK_AGAIN_MS);
      const done = (a: LibDown | null) => (clearTimeout(t), clearTimeout(again), waits.delete(m.id), res(a));
      const t = setTimeout(() => done(null), ms);
      waits.set(m.id, done);
      if (!toHost(m)) done(null);
    });

  /** A member's sound has a new version: what was fetched before is old. */
  function heardSound(member: string, ver: number) {
    if (ver < (memberVer.get(member) ?? 0)) return; // (an older copy, late)
    memberVer.set(member, ver);
    if (sndCache.get(`${member}|${SND_NOW}`)?.ver !== ver) sndStale.add(member);
    notify();
  }
  function onDown(m: LibDown) {
    switch (m.t) {
      case 'out':
        return void (!isHost && dropMine(m.sids));
      case 'sndn':
        return heardSound(m.member, m.ver);
      case 'head': {
        if (m.n !== undefined && head?.n !== undefined && m.n < head.n) return; // (an older one, late: X14)
        head = m;
        if (!isHost) onHeadShared(m.shared);
        // (Not while the first page is on its way: its answer follows this head, with the same list.)
        if (m.rev !== cache.rev && !isHost && !(cache.rev < 0 && loading)) {
          if (cache.rev >= 0 && m.rev > cache.rev) waitForGap();
          else void loadFirst();
        }
        notify();
        return;
      }
      case 'delta': {
        if (isHost) return;
        if (cache.rev >= 0 && m.rev <= cache.rev) return; // (a copy, or one the list has already)
        early.set(m.from, m);
        if (early.size > 500) early.delete(early.keys().next().value!);
        if (cache.rev < 0) void (loading || loadFirst());
        else (follow(), early.size && waitForGap());
        notify();
        return;
      }
      case 'rows': {
        if (!isHost) {
          const next = applyRows(cache, m);
          if (next) (setCache(next), (pageIn = m.id), follow());
        }
        waits.get(m.id)?.(m);
        notify();
        return;
      }
      case 'ack':
      case 'found':
        waits.get(m.id)?.(m);
        return;
      case 'wask': {
        askers.set(m.from, m.name);
        const s = consent.ask(m.from);
        log('library: whole asked', { answer: s });
        if (s !== 'asking') toHost({ t: 'wans', v: 1, from: m.from, ok: s === 'on' });
        notify();
        return;
      }
      case 'wadd': {
        // Only a song of this library, only from a member this device lets search it; at most 20 cards wait.
        if (!consent.allows(m.from) && !(isHost && hostLetsSearch(m.from))) return;
        const own = libraryStore.get().tracks.find((t) => t.trackKey === localKey(m.key) && !t.unplayable);
        if (!own) return;
        const a: AddAsk = { from: m.from, name: m.name, key: m.key, title: own.title.slice(0, 300) }; // (this library's own words: the asker could write anything)
        adds = [...adds.filter((x) => x.from !== a.from || x.key !== a.key), a].slice(-20);
        log('library: asked to add a song');
        notify();
        return;
      }
      case 'wstate':
        wholeOf.set(m.member, m.state);
        notify();
        return;
      case 'wfind': {
        // The host forwards a Whole search; this device answers only for an asker it allowed (checked here too).
        if (!consent.allows(m.from)) return void toHost({ t: 'wfound', v: 1, id: m.id, songs: [], more: false, err: 'denied' });
        const { songs, more } = searchOwnLibrary(m.q, new Set([...mine.values()].map((x) => localKey(x.key))));
        log('library: whole search answered', { results: songs.length, more });
        toHost({ t: 'wfound', v: 1, id: m.id, songs, more });
        return;
      }
    }
  }

  let loading: Promise<boolean> | null = null;
  /** Start the list again from the top (a delta that does not follow, a new revision on a head). */
  let again: Promise<void> | null = null;
  const loadFirst = (): Promise<void> =>
    (again ??= (async () => {
      if (loading) await loading;
      cache = emptyLibCache();
      // (as far as it was: until then the screens show the list before)
      for (let i = 0; i < 100 && !ended && (await loadMore()) && cache.rows.length < shown.rows.length; i++);
    })().finally(() => void (again = null)));
  /** The list that is coming in stopped half way (a page got no answer, or a late one began it anew): on with it. The screens show the one
   *  before until then, which looks complete, so nobody else asks. */
  const goOnLoading = () => {
    if (!ended && shown !== cache && cache.rev >= 0 && !loading && !again && canTell()) void loadMore();
  };
  /** The next page of the list (true while more is left). */
  function loadMore(): Promise<boolean> {
    if (isHost) return Promise.resolve(false);
    if (loading) return loading;
    if (cache.rev >= 0 && cache.rows.length >= cache.total) return Promise.resolve(false);
    const p = (async (): Promise<boolean> => {
      try {
        const a = await ask({ t: 'page', v: 1, id: nextId(), rev: Math.max(0, cache.rev), from: cache.rows.length, count: LIB_PAGE }, PAGE_TIMEOUT_MS);
        if (!a || a.t !== 'rows') return false;
        // A newer revision mid-way (its page was not applied): start again from the top.
        if (pageIn !== a.id) {
          cache = emptyLibCache();
          return true;
        }
        return cache.rows.length < cache.total;
      } finally {
        loading = null;
      }
    })();
    loading = p;
    return p;
  }

  // ── pictures of songs on other devices (covers.ts) ──
  let byKey: { tracks: readonly Track[]; map: Map<string, Track> } | null = null;
  /** This library's copy of a song that has a picture. (Keys are compared as far as jb.now carries them: 200.) */
  const pictured = (key: string): Track | undefined => {
    const tracks = libraryStore.get().tracks;
    if (byKey?.tracks !== tracks) {
      byKey = { tracks, map: new Map() };
      for (const t of tracks) if (t.coverId && !byKey.map.has(t.trackKey.slice(0, 200))) byKey.map.set(t.trackKey.slice(0, 200), t);
    }
    return byKey.map.get(localKey(key).slice(0, 200));
  };
  const smallCovers = new Map<string, Promise<string | null>>();
  const thumbOf = (coverId: string) => {
    let p = smallCovers.get(coverId);
    if (!p) smallCovers.set(coverId, (p = coverThumb(coverId, COVER_PX, COVER_MAX)));
    if (smallCovers.size > 400) smallCovers.delete(smallCovers.keys().next().value!);
    return p;
  };
  const rowsNow = () => (index ? index.rows() : shown.rows);
  const covers = createCovers({
    ownersOf: (sid) => {
      const online = room.getSnapshot().online;
      const srcs = rowsNow().find((r) => r.src.some((s) => s.sid === sid))?.src ?? [];
      // (the same song from another member has the same picture: any owner that is here will do, its own one first)
      return [...srcs].sort((a, b) => Number(b.sid === sid) - Number(a.sid === sid)).filter((s) => s.owner !== me() && online.has(s.owner)).map((s) => s.owner);
    },
    here: (m) => room.getSnapshot().online.has(m),
    own: (what) => {
      const i = what.indexOf('|');
      const key = i >= 0 ? what.slice(i + 1) : (mine.get(what)?.key ?? rowsNow().find((r) => r.src.some((s) => s.sid === what))?.key);
      const t = key ? pictured(key) : undefined;
      return t?.coverId ? coverUrl(t.coverId) : null;
    },
    send: (m, to) => sendVia(snd, m, to),
    pictureOf: (of, asker) => {
      if (!room.getSnapshot().room?.members[asker]) return undefined;
      const byKeyOnly = of.startsWith('|');
      const key = byKeyOnly ? of.slice(1) : rowsNow().find((r) => r.src.some((s) => s.sid === of))?.key;
      if (!key) return undefined;
      const same = localKey(key).slice(0, 200);
      // Only what the asker can see anyway: a song this device shares, one in the host's playlist, or a library it may search.
      const ok = [...mine.values()].some((m) => localKey(m.key).slice(0, 200) === same) || (byKeyOnly && (consent.allows(asker) || (isHost && (hostLetsSearch(asker) || inOwnQueue(same)))));
      if (!ok) return undefined;
      const t = pictured(key);
      return t?.coverId ? thumbOf(t.coverId) : Promise.resolve(null);
    },
    direct: (m) => room.isDirect(m),
  });
  // ── sections and lyrics of the song that plays, from a device that has it (songInfo.ts) ──
  const ownSong = (key: string) => libraryStore.get().tracks.find((t) => t.trackKey === localKey(key) && !t.unplayable);
  const info = createSongInfo({
    ownersOf: (sid) => {
      const online = room.getSnapshot().online;
      const srcs = rowsNow().find((r) => r.src.some((s) => s.sid === sid))?.src ?? [];
      return [...srcs].sort((a, b) => Number(b.sid === sid) - Number(a.sid === sid)).filter((s) => s.owner !== me() && online.has(s.owner)).map((s) => s.owner);
    },
    // (another owner's `sid` of a song this device shares too: the same song)
    mine: (sid) => {
      const key = mine.get(sid)?.key ?? rowsNow().find((r) => r.src.some((s) => s.sid === sid) && r.src.some((s) => mine.has(s.sid)))?.key;
      return key ? ownSong(key) : undefined;
    },
    isMember,
    send: (m, to) => sendVia(snd, m, to),
    analysis: async (t) => (await import('@/analysis/cache')).getAnalysis(await libraryDb(), t.trackKey),
    whenAnalysed(t, cb, must) {
      let off = () => {};
      let gone = false;
      void import('@/analysis/analysisService').then(({ analysisQueue }) => {
        if (gone) return;
        off = analysisQueue().onResult((r) => r.trackKey === t.trackKey && (off(), cb(r)));
        if (must || prefs.get().seekSections) analysisQueue().enqueue([t.trackKey], { front: true });
      });
      return () => ((gone = true), off());
    },
    lyrics: async (t) => (await import('../ownLyrics')).ownLyrics(t),
  });
  /** A song in the playlist this device plays (a guest sees those rows). */
  function inOwnQueue(key: string): boolean {
    const ids = getSessionPlayer()?.ownIds();
    const t = pictured(key);
    return !!ids && !!t && libraryStore.get().tracks.some((x) => x.trackKey === t.trackKey && ids.has(trackId(x)));
  }
  setSessionCovers((what) => covers.get(what));
  offs.push(() => (setSessionCovers(null), covers.end()));

  // ── my sound settings: a reference + a version (Q1/Q3) ──
  offs.push(
    sound.subscribe(() => {
      const json = JSON.stringify(sound.get());
      if (json === sndJson) return;
      sndJson = json;
      sndVer = Math.max(sndVer + 1, nextN());
      if (mine.size) saveMine();
      sndCache.delete(`${me()}|${sndRef}`);
      if (sndTimer) clearTimeout(sndTimer);
      // (Also without shared songs: this device may have added someone else's.) A slider drag sends one message.
      sndTimer = setTimeout(() => (sndTimer = null, toHost({ t: 'sndv', v: 1, ref: sndRef, ver: sndVer })), 400);
    }),
  );
  /** Somebody else changes this device's sound (allowed): all of it, so what the edit leaves out goes. One line per run of
   *  changes says so, and its Undo puts back what was there before the first of them. */
  let editedAt = 0;
  let beforeEdit = sound.get();
  const applyEdit = (s: Sound, by?: string) => {
    const now = Date.now();
    const first = now - editedAt > 30_000;
    editedAt = now;
    if (first) beforeEdit = sound.get();
    const was = beforeEdit;
    sound.set({ graph: undefined, ...s });
    if (first) (isHost ? hostEvents.push : guestNotices.changed)(`${(by && nameOf(by)) || 'Somebody'} changed your effects`, () => sound.set({ graph: undefined, ...was }));
  };
  /** The newest edit of this device's sound that came from the host. */
  let editN: number | undefined;
  /** Host: edits on their way to the owner (sent again until its `sa`), and what to do then. */
  const editWaits = new Map<number, { owner: string; done: () => void }>();
  const editResend = createResend();
  offs.push(() => editResend.end());
  offs.push(
    snd.on((m: LibSnd, from) => {
      if (m.t === 'cg' || m.t === 'cv') return covers.heard(m, from.memberId);
      if (m.t === 'ig' || m.t === 'iv') return void info.heard(m, from.memberId);
      if (m.t === 'sa') {
        const e = editWaits.get(m.n);
        if (!e || e.owner !== from.memberId) return;
        editWaits.delete(m.n);
        editResend.answered(m.n);
        e.done();
        return;
      }
      if (m.t === 'get') {
        if ((m.ref !== sndRef && m.ref !== SND_NOW) || !room.getSnapshot().room?.members[from.memberId]) return;
        sendVia(snd, { t: 'set', v: 1, ref: m.ref, ver: sndVer, sound: sound.get() }, from.memberId);
        return;
      }
      if (m.ref === sndRef || (m.ref === SND_NOW && m.n !== undefined && from.memberId === hostId() && !isHost)) {
        // (SND_NOW with a number is an edit too: a member that only ADDED somebody else's song has shared no ref)
        // WP-D (P11): an edit of THIS device's sound, allowed by the host (only the host may send it). Applied to this
        // device's own settings ("it changes it for that original device"); the version bump reaches everyone (sndv).
        if (from.memberId !== hostId() || isHost) return void dropped++;
        if (m.n !== undefined) sendVia(snd, { t: 'sa', v: 1, n: m.n }, from.memberId);
        if (m.n !== undefined && !isNewer(m.n, editN)) return; // (applied already, or a newer edit is)
        editN = m.n;
        log('library: sound changed by an allowed edit');
        applyEdit(m.sound, m.by);
        return;
      }
      const k = `${from.memberId}|${m.ref}`;
      const held = sndCache.get(k);
      if (held && held.ver > m.ver) return; // (an older answer, late: X18)
      sndCache.set(k, { ver: m.ver, sound: m.sound });
      if (m.ref === SND_NOW) (sndStale.delete(from.memberId), memberVer.set(from.memberId, m.ver));
      for (const r of sndWaits.get(k) ?? []) r({ ver: m.ver, sound: m.sound });
      sndWaits.delete(k);
    }),
  );

  // ════════════════════ WP-G: this device's shared files over a reload, a permission, a change ════════════════════
  const saveMine = () => {
    const saved = (hashes: boolean): SavedMine => ({
      snd: { ref: sndRef, ver: sndVer },
      sound: sndJson,
      items: [...mine.values()].filter((m) => m.ok).map((m) => ({ row: m.row, key: m.key, manifest: hashes ? m.manifest : { ...m.manifest, hashes: [] }, ref: m.ref, mod: m.mod })),
    });
    // (hundreds of songs: their block hashes do not fit; they are made again from the files)
    persist.write('mine', () => saved(true), () => saved(false));
  };
  let restoring = false;
  let announceDue = false;
  let announcing = false;
  /** Asked for while one runs (a second song changed): it runs once more, at once (the timer below would do it a second later). */
  let announceAgain = false;
  let keepBusy = false;
  let rereading = false;
  let lastAnnounce = -1e9;
  /** Songs to take out of the host's list, told as soon as the host is there. */
  const farewell: { sid: string; state: SrcState }[] = [];
  const tapItems = () => [...mine.values()].filter((m) => m.state === 'tap');
  const showKeep = () => {
    const songs = tapItems().length;
    sessionNotes.set({ keep: songs && !ended ? { songs, busy: keepBusy } : null });
  };
  const canTell = () => {
    const s = room.getSnapshot();
    const h = hostId();
    return !ended && s.status.kind === 'in-room' && !!h && (isHost || s.online.has(h));
  };
  /** Songs of this device that are not in the mix any more (taken back, or the mix was replaced). */
  function dropMine(sids: readonly string[]) {
    for (const sid of sids) (bytes?.withdraw(sid), mine.delete(sid));
    saveMine();
    showKeep();
    notify();
  }
  /** A shared song that is no longer what was shared: out of the list, and the host is told why. */
  function takeOut(m: Mine, state: 'gone' | 'changed') {
    const sid = m.row.sid;
    if (!mine.delete(sid)) return;
    bytes?.withdraw(sid);
    farewell.push({ sid, state });
    log('library: own song taken out', { why: state });
    if (!isHost) guestNotices.push(state === 'changed' ? `“${m.row.title}” changed on this device, so it is no longer shared` : `“${m.row.title}” can’t be read on this device any more, so it is no longer shared`);
    saveMine();
    announceDue = true;
    void announce();
  }
  /** Read one shared file (again) and compare it with what was shared. */
  function readMine(m: Mine, why?: 'read' | 'changed'): Promise<void> {
    if (why || m.state === 'ready') return readFile(m, why); // (a quick look)
    return (m.reading ??= readFile(m).finally(() => (m.reading = null)));
  }
  /** `quick`: only whether the file is there; this device can play it then, the others once its hashes are made. */
  async function readFile(m: Mine, why?: 'read' | 'changed', quick = false): Promise<void> {
    m.checkedAt = now();
    if (why === 'changed') return takeOut(m, 'changed'); // a block no longer matches its hash
    if (!m.ref) return m.blob && !why ? undefined : takeOut(m, 'gone');
    const f = await readRef(m.ref);
    if (ended || mine.get(m.row.sid) !== m) return;
    if (f === 'tap') {
      if (m.state === 'tap') return;
      m.state = 'tap';
      m.blob = null;
      bytes?.withdraw(m.row.sid);
      announceDue = true;
      return;
    }
    if (f === 'gone') return takeOut(m, 'gone');
    if (!sameFile({ size: f.size, mod: f.lastModified }, { size: m.row.size, mod: m.mod })) return takeOut(m, 'changed');
    if (m.state === 'ready' && !why) return;
    m.blob = f;
    if (!m.manifest.hashes.length && f.size) {
      if (quick) return;
      const made = await manifestFor(m.row.sid, f, m.manifest.mime, m.manifest.block).catch(() => null);
      if (ended || mine.get(m.row.sid) !== m) return;
      if (!made) return takeOut(m, 'gone');
      if (m.row.mh && (await manifestDigest(made.hashes)) !== m.row.mh) return takeOut(m, 'changed');
      m.manifest = made;
    }
    m.state = 'ready';
    bytes?.offerWith(f, m.manifest, m.row.ms);
    announceDue = true;
  }
  bytes?.onOwn({
    // Someone asks for it: is the file still the one that was shared? (at most every 5 s per song)
    serve(sid) {
      const m = mine.get(sid);
      if (m?.ref && m.state === 'ready' && now() - m.checkedAt > 5000) void readMine(m).then(afterRead);
    },
    bad(sid, why) {
      const m = mine.get(sid);
      if (m && m.state === 'ready') void readMine(m, why).then(afterRead);
    },
  });
  const afterRead = () => (showKeep(), void announce());
  async function restoreMine(saved: SavedMine) {
    restoring = true;
    for (const x of saved.items) mine.set(x.row.sid, { ...x, blob: null, state: 'pending', ok: true, checkedAt: 0 });
    if (saved.items.some((x) => x.ref)) await libraryReady();
    for (const m of [...mine.values()]) {
      if (ended) return;
      if (m.state === 'pending') await readFile(m, undefined, true);
    }
    notify();
    // (files whose hashes are made again, all of each file is read: what plays and what comes next first)
    for (;;) {
      const left = [...mine.values()].filter((m) => m.state === 'pending');
      if (!left.length || ended) break;
      const q = sync.nowNext();
      const soon = new Set([q.now, q.next, ...sync.coming().next]);
      await readMine(left.find((m) => m.row.sid === q.now) ?? left.find((m) => soon.has(m.row.sid)) ?? left[0]);
    }
    if (ended) return;
    restoring = false;
    bytes?.release();
    announceDue = true;
    log('library: own songs back after a reload', { ready: [...mine.values()].filter((m) => m.state === 'ready').length, tap: tapItems().length, gone: farewell.length });
    // The host's own sources in the index that did not come back (nothing on this device stands behind them).
    if (index) {
      const stray = index.dump().entries.flatMap((e) => e.src).filter((s) => s.owner === me() && !mine.has(s.sid)).map((s) => s.sid);
      if (stray.length) (index.unshare(me(), stray), flush());
    }
    saveMine();
    afterRead();
    readBack(); // (a folder that opened meanwhile)
  }
  /** Tell the host which of this device's songs are here, wait for a tap, or are gone; share again what it does not list. */
  async function announce(): Promise<void> {
    if (!announceDue || restoring || !canTell()) return;
    if (announcing) return void (announceAgain = true);
    announcing = true;
    lastAnnounce = now();
    try {
      for (const state of ['gone', 'changed'] as const) {
        for (;;) {
          const part = farewell.filter((x) => x.state === state).slice(0, UNSHARE_MAX);
          if (!part.length) break;
          if ((await ask({ t: 'src', v: 1, id: nextId(), n: nextN(), state, sids: part.map((x) => x.sid) }))?.t !== 'ack') return;
          for (const x of part) farewell.splice(farewell.indexOf(x), 1);
        }
      }
      announceDue = false;
      for (const state of ['here', 'tap'] as const) {
        const sids = [...mine.values()].filter((m) => m.ok && (m.state === 'tap') === (state === 'tap')).map((m) => m.row.sid);
        for (let i = 0; i < sids.length; i += UNSHARE_MAX) {
          const part = sids.slice(i, i + UNSHARE_MAX);
          const a = await ask({ t: 'src', v: 1, id: nextId(), n: nextN(), state, sids: part });
          if (a?.t !== 'ack') return void (announceDue = true);
          const out = a.refused.filter((r) => r.why === 'out').map((r) => r.sid);
          if (out.length) dropMine(out); // (the mix was replaced and that message was lost: X17)
          const lost = a.refused.map((r) => mine.get(r.sid)).filter((m): m is Mine => !!m);
          if (!lost.length) continue;
          log('library: shared again after being away', { n: lost.length });
          await sendRows(lost.map((m) => (m.row = { ...m.row, snd: { ref: sndRef, ver: sndVer } })));
          if (state === 'tap') await ask({ t: 'src', v: 1, id: nextId(), n: nextN(), state, sids: lost.map((m) => m.row.sid) });
        }
      }
      if (mine.size) toHost({ t: 'sndv', v: 1, ref: sndRef, ver: sndVer });
    } finally {
      announcing = false;
      if (announceAgain) ((announceAgain = false), void announce());
    }
  }
  /** The host's count of this device's songs does not match: it took them out while we were away, or an old tab of this
   *  member shared songs this one does not have. */
  let sawHead = false;
  function onHeadShared(shared: number) {
    const first = !sawHead;
    sawHead = true;
    if (first && !mine.size && !farewell.length && shared > 0) return void toHost({ t: 'unshare', v: 1, id: nextId(), sids: [], all: true });
    const ok = [...mine.values()].filter((m) => m.ok).length;
    if (shared < ok && now() - lastAnnounce > 5000) ((announceDue = true), void announce());
  }
  /** The list still names songs of this device that it does not share any more (its "take it back" was lost, X8). */
  let strayAt = -1e9;
  function takeBackStrays() {
    if (isHost || restoring || announcing || !canTell() || !head || head.rev !== cache.rev || head.shared <= mine.size || now() - strayAt < 5000) return;
    const sids = cache.rows.flatMap((r) => r.src).filter((s) => s.owner === me() && s.away !== 'left' && !mine.has(s.sid) && !farewell.some((f) => f.sid === s.sid)).map((s) => s.sid);
    if (!sids.length) return;
    strayAt = now();
    log('library: took back songs the list still had', { n: sids.length });
    toHost({ t: 'unshare', v: 1, id: nextId(), sids: sids.slice(0, UNSHARE_MAX) });
  }
  async function keepSharing(): Promise<void> {
    if (keepBusy || ended) return;
    const folders = [...new Set(tapItems().map((m) => m.ref?.folderId))].filter((x): x is string => !!x);
    if (!folders.length) return;
    keepBusy = true;
    showKeep();
    try {
      // The first request runs inside the tap itself (nothing awaited before it).
      for (const id of folders) log('library: keep sharing', { granted: await library.reconnect(id).catch(() => false) });
      for (const m of tapItems()) await readMine(m);
    } finally {
      keepBusy = false;
      afterRead();
      readBack();
    }
  }
  sessionNotes.onKeep(() => void keepSharing());
  offs.push(() => (sessionNotes.onKeep(null), sessionNotes.set({ keep: null })));
  // The permission came back another way (the library's own "Reconnect", a song played from that folder).
  function readBack() {
    if (keepBusy || restoring || rereading || ended) return;
    // (chosen afresh each time: another folder may open while the first one's songs are read; each is tried once)
    const tried = new Set<Mine>();
    const next = () => {
      const tap = tapItems();
      if (!tap.length) return;
      const ok = new Set(libraryStore.get().folders.filter((f) => f.access === 'granted').map((f) => f.id));
      return tap.find((m) => m.ref && ok.has(m.ref.folderId) && !tried.has(m));
    };
    if (!next()) return;
    rereading = true;
    void (async () => {
      for (let m = next(); m && !ended; m = next()) (tried.add(m), await readMine(m));
    })().finally(() => ((rereading = false), afterRead()));
  }
  offs.push(libraryStore.subscribe(readBack));
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const hide = () => persist.flush();
    window.addEventListener('pagehide', hide);
    offs.push(() => window.removeEventListener('pagehide', hide));
  }

  // ════════════════════ host side ════════════════════
  const index = isHost ? new SessionIndex() : null;
  index?.startAt(now());
  if (index && savedHost) log('library: index back after a reload', { ok: index.restore(savedHost.index), entries: index.total });
  index?.startAt(now()); // (after the dump's: a crash can lose the last changes, and their numbers must not come again)
  /** Songs put out when the mix was replaced: their owner may not have heard (X17), so they are refused if it shares them. */
  const putOut = new Set<string>(savedHost?.out);
  /** The newest `src` word on each song, and the newest sound edit of each (editor, owner). */
  const srcN = new Map<string, number>();
  const edits = new Map<string, { n: number; done: boolean }>();
  const presence = new Presence(ms(knobs.dropGraceMs, DROP_GRACE_MS));
  const grants = new WholeGrants();
  let rule: ShareRule = savedHost?.p10Rule ?? shareRuleFromKnobs(knobs);
  const p10Ex = new Map<string, boolean>(savedHost?.p10);
  let p11Session: boolean | null = savedHost ? savedHost.p11Session : typeof knobs.p11 === 'boolean' ? knobs.p11 : null;
  const p11Ex = new Map<string, boolean>(savedHost?.p11);
  const saveHost = () => index && persist.write('host', (): SavedHost => ({ out: [...putOut], index: index.dump(), p10: [...p10Ex], p11: [...p11Ex], p11Session, p10Rule: rule }));
  const unplayable = new Map<string, Map<string, UnplayableWhy>>();
  const headSent = new Map<string, { json: string; n: number; at: number }>();
  const forwarded = new Map<number, { asker: string; askerId: number; q: string; member: string; timer: ReturnType<typeof setTimeout> }>();
  let fwdN = 0;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let sharedFree = SHARED_FREE, sharedAt = performance.now();

  const p10Of = (member: string) => member === me() || hasP10(hostRules.get().rule, rule, p10Ex.get(member));
  const p11Of = (member: string) => member === me() || hasP11(p11Session, p11Ex.get(member));
  /** M12 D1b: a guest with an add power may search the host's whole library. */
  const hostLetsSearch = (member: string) => canSearch(effectivePowers(hostRules.get().rule, hostRules.get().exceptions[member]));
  /** Send to a member (the host itself: straight to its own member side). */
  const toMember = (m: LibDown, to: string) => {
    if (to === me()) return void queueMicrotask(() => onDown(m));
    sendVia(down, m, to);
  };

  function flush() {
    if (!index) return;
    if (flushTimer) (clearTimeout(flushTimer), (flushTimer = null));
    const msgs = index.takeDelta();
    for (const d of msgs) if (members().some((x) => x !== me())) sendVia(down, d);
    if (msgs.length) (notify(), saveHost(), sync?.reconcile());
    syncHeads();
  }
  /** Host: these copies go out of the mix, whoever shared them, and their owners hear it. */
  function outOfMix(src: readonly LibSource[]) {
    const out = new Map<string, string[]>();
    for (const s of src) out.set(s.owner, [...(out.get(s.owner) ?? []), s.sid]);
    for (const [owner, sids] of out) {
      index!.unshare(owner, sids);
      for (const sid of sids) putOut.add(sid);
      if (owner === me()) dropMine(sids);
      else for (let i = 0; i < sids.length; i += UNSHARE_MAX) sendVia(down, { t: 'out', v: 1, sids: sids.slice(i, i + UNSHARE_MAX) }, owner);
    }
    while (putOut.size > OUT_MAX) putOut.delete(putOut.values().next().value!);
  }
  const soon = (ms = 60) => {
    if (!flushTimer) flushTimer = setTimeout(flush, ms);
  };
  /** Hundreds of songs, a few at a time: everybody hears of them once a second, not once per song (each message goes over every relay too). */
  const flushShared = () => {
    const t = performance.now();
    sharedFree = Math.min(SHARED_FREE, sharedFree + (t - sharedAt) / SHARED_MS);
    sharedAt = t;
    if (sharedFree < 1) return soon(SHARED_MS);
    sharedFree--;
    flush();
  };

  function headFor(m: string): HeadMsg {
    return {
      t: 'head',
      v: 1,
      rev: index!.rev,
      total: index!.total,
      p10: p10Of(m),
      songMax: rule.songMaxBytes,
      waitingMax: rule.waitingMax,
      shared: index!.sharedBy(m),
      waiting: index!.waiting(m),
      p11: p11Of(m),
    };
  }
  /** A member's head: when it changed, the same one again every RULES_REPEAT_MS (a copy can be lost, X14), or `now`. */
  function sendHead(id: string, force: boolean) {
    const h = headFor(id);
    const json = JSON.stringify(h);
    const last = headSent.get(id);
    if (!force && last?.json === json && now() - last.at < RULES_REPEAT_MS) return;
    const n = !force && last?.json === json ? last.n : nextN();
    if (sendVia(down, { ...h, n }, id)) headSent.set(id, { json, n, at: now() });
  }
  function syncHeads() {
    if (!index || ended) return;
    const snap = room.getSnapshot();
    if (snap.status.kind !== 'in-room') return;
    for (const id of Object.keys(snap.room?.members ?? {})) {
      if (id === me() || !snap.online.has(id)) continue;
      sendHead(id, false);
    }
    // The host's own view (its P10 / waiting) without the network.
    head = headFor(me());
  }

  /** The host's handling of every member request (the host's own included). */
  function onUp(m: LibUp, from: From) {
    if (!index || ended) return;
    const who = from.memberId;
    const self = who === me();
    if (!self && !isMember(who)) return void dropped++;
    switch (m.t) {
      case 'share': {
        const d = shareDecision(m.rows.map((r) => r.size), {
          from: who,
          host: me(),
          members: members(),
          p10: p10Of(who),
          songMaxBytes: rule.songMaxBytes,
          waitingMax: rule.waitingMax,
          waiting: index.waiting(who),
        });
        if (!d.ok) {
          log('library: share refused', { n: m.rows.length, need: d.need ?? null });
          return toMember({ t: 'ack', v: 1, id: m.id, ok: false, took: [], refused: m.rows.map((r) => ({ sid: r.sid, why: 'not-allowed' as const })), ...(d.need ? { need: d.need } : {}) }, who);
        }
        const refused: AckMsg['refused'] = [];
        const allowed = m.rows.filter((r, i) => {
          const why = d.refuse[i];
          if (why) refused.push({ sid: r.sid, why });
          return !why;
        });
        const late = allowed.filter((r) => putOut.has(r.sid));
        refused.push(...late.map((r) => ({ sid: r.sid, why: 'out' as const })));
        const res = index.share(who, allowed.filter((r) => !putOut.has(r.sid)));
        // (the same request again, its answer was lost: the song is in the list, so it was taken)
        const again = res.refused.filter((r) => r.why === 'dup' && r.as === r.sid).map((r) => r.sid);
        res.took.push(...again);
        refused.push(...res.refused.filter((r) => !again.includes(r.sid)));
        log('library: shared', { took: res.took.length, refused: refused.length, entries: index.total, sources: index.sources });
        flushShared();
        return toMember({ t: 'ack', v: 1, id: m.id, ok: res.took.length > 0 || refused.every((r) => r.why === 'dup'), took: res.took, refused }, who);
      }
      case 'only': {
        const r = hostRules.get();
        if (!self && !allows(effectivePowers(r.rule, r.exceptions[who]), 'clear')) return toMember({ t: 'ack', v: 1, id: m.id, ok: false, took: [], refused: [] }, who); // (its own songs joined the mix; the others stay)
        const keep = new Set(m.keep);
        // A song shared after the list its sender saw stays (X13).
        const seen = (s: Source) => m.rev === undefined || s.since === undefined || s.since <= m.rev;
        outOfMix(index.rows().filter((row) => !row.src.some((s) => keep.has(s.sid))).flatMap((row) => row.src.filter((s) => seen(index!.source(s.sid)!))));
        log('library: the mix was replaced', { kept: keep.size, entries: index.total });
        flush();
        return toMember({ t: 'ack', v: 1, id: m.id, ok: true, took: [], refused: [] }, who);
      }
      case 'unshare': {
        // `all` with no names: a page that came back and knows nothing of them (a phone closed it). Nobody took them back:
        // they stay in the list, and play as far as the host holds them.
        const gone = m.all && !m.sids.length ? [] : index.unshare(who, m.all ? 'all' : m.sids);
        if (m.all && !m.sids.length) log('library: its owner has them no more', { n: index.setLost(who, nameOf(who)) });
        log('library: unshared', { gone: gone.length, entries: index.total });
        flush();
        return toMember({ t: 'ack', v: 1, id: m.id, ok: true, took: [], refused: [], gone: gone.length }, who);
      }
      case 'page': {
        flush();
        // WP-H: a member asking from the start has just attached; a head sent while its library was still loading was
        // lost (it then knew neither its powers nor "0 songs"), so it gets one again.
        if (m.from === 0 && !self) sendHead(who, true);
        return toMember({ t: 'rows', v: 1, id: m.id, rev: index.rev, from: m.from, total: index.total, rows: index.page(m.from, m.count) }, who);
      }
      case 'find': {
        flush();
        const q = m.q.slice(0, 100);
        if (m.mode === 'added') {
          const { rows, more } = index.find(q);
          return toMember({ t: 'found', v: 1, id: m.id, q, mode: 'added', rows, songs: [], more }, who);
        }
        const target = m.member ?? me();
        const answer = (songs: WholeRow[], more: boolean, err?: FoundMsg['err']) => toMember({ t: 'found', v: 1, id: m.id, q, mode: 'whole', member: target, rows: [], songs, more, ...(err ? { err } : {}) }, who);
        if (target !== me() && !room.getSnapshot().room?.members[target]) return answer([], false, 'gone');
        // (the host's own library: what the rules allow NOW; a grant the host gave by hand counts too)
        const st = target === me() && hostLetsSearch(who) ? 'on' : grants.state(who, target);
        if (st !== 'on' && !(target === me() && self)) return answer([], false, st === 'denied' ? 'denied' : st === 'asking' ? 'asking' : 'off');
        if (target === me()) {
          const keys = new Set([...mine.values()].map((x) => localKey(x.key)));
          const r = searchOwnLibrary(q, keys);
          return answer(r.songs, r.more);
        }
        const fid = (fwdN = (fwdN + 1) % 0x7fffffff);
        const timer = setTimeout(() => (forwarded.delete(fid), answer([], false, 'timeout')), WHOLE_TIMEOUT_MS);
        forwarded.set(fid, { asker: who, askerId: m.id, q, member: target, timer });
        toMember({ t: 'wfind', v: 1, id: fid, q, from: who }, target);
        return;
      }
      case 'wfound': {
        const f = forwarded.get(m.id);
        if (!f || f.member !== who) return void dropped++;
        clearTimeout(f.timer);
        forwarded.delete(m.id);
        // (The member's own device said no: the host's state was out of date, e.g. its "yes" overtook its later "no" on
        // the way here, ANALYSIS.md X9. The asker is told too.)
        if (m.err) toMember({ t: 'wstate', v: 1, member: who, state: grants.answer(f.asker, who, false) }, f.asker);
        toMember({ t: 'found', v: 1, id: f.askerId, q: f.q, mode: 'whole', member: who, rows: [], songs: m.songs, more: m.more, ...(m.err ? { err: m.err } : {}) }, f.asker);
        return;
      }
      case 'wreq': {
        const target = m.member;
        if (target === who) return toMember({ t: 'wstate', v: 1, member: target, state: 'off' }, who);
        if (target !== me() && !room.getSnapshot().room?.members[target]) return toMember({ t: 'wstate', v: 1, member: target, state: 'off' }, who);
        // M12 D1b: a guest with an add power may search the HOST's whole library already: no request needed.
        if (m.on && target === me() && hostLetsSearch(who)) return toMember({ t: 'wstate', v: 1, member: target, state: 'on' }, who); // (never stored: it ends with the power)
        const step = grants.request(who, target, m.on);
        log('library: whole request', { on: m.on, state: step.state, forward: step.forward });
        toMember({ t: 'wstate', v: 1, member: target, state: step.state }, who);
        if (step.forward) toMember({ t: 'wask', v: 1, from: who, name: (from.name || nameOf(who)).slice(0, 40) }, target);
        return;
      }
      case 'wadd': {
        const target = m.member;
        if (target === who || (target !== me() && !room.getSnapshot().room?.members[target])) return;
        if (grants.state(who, target) !== 'on' && !(target === me() && hostLetsSearch(who))) return void log('library: ask to add refused (no search)');
        toMember({ t: 'wadd', v: 1, from: who, name: (from.name || nameOf(who)).slice(0, 40), key: m.key, title: m.title }, target);
        return;
      }
      case 'wans': {
        // `who` is the member being searched, answering for asker `m.from` (asked, or changing its mind).
        if (m.from !== me() && !room.getSnapshot().room?.members[m.from]) return;
        const st = grants.answer(m.from, who, m.ok);
        log('library: whole answer', { state: st });
        toMember({ t: 'wstate', v: 1, member: who, state: st }, m.from);
        return;
      }
      case 'sndv': {
        const n = index.setSound(who, m.ref, m.ver);
        if (n) soon();
        // Every device: it may be playing a song this member added.
        if (self) heardSound(who, m.ver);
        for (const id of Object.keys(room.getSnapshot().room?.members ?? {})) if (id !== me() && id !== who) sendVia(down, { t: 'sndn', v: 1, member: who, ver: m.ver }, id);
        if (!self) heardSound(who, m.ver);
        return;
      }
      case 'sndset': {
        // WP-D (P11): the owner must be in the session and `ref` its sound (one of its shared songs, or the host's own).
        const src = index.rows().flatMap((r) => r.src).find((x) => x.owner === m.owner && x.snd.ref === m.ref);
        const now = m.ref === SND_NOW; // (whoever added the playing song, with or without songs of its own)
        const ownerKnown = (m.owner === me() && (now || m.ref === sndRef)) || ((now || !!src) && (m.owner === me() || !!room.getSnapshot().room?.members[m.owner]));
        const d = soundEditDecision({ from: who, host: me(), members: members(), p11: p11Of(who), ownerKnown });
        const ack = () => toMember({ t: 'ack', v: 1, id: m.id, ok: d.ok, took: [], refused: [], ...(!d.ok && d.need ? { need: d.need } : {}) }, who);
        const k = `${who}|${m.owner}`;
        const was = edits.get(k);
        // The same edit again: answered already (say so again), or still on its way to the owner. An older one: a newer won.
        if (d.ok && was && !isNewer(m.n, was.n)) return void ((m.n < was.n || was.done) && ack());
        log('library: sound edit', { ok: d.ok, ...(d.ok ? {} : { reason: d.reason }) });
        if (!d.ok) return ack();
        const edit = { n: m.n, done: m.owner === me() };
        edits.set(k, edit);
        if (m.owner === me()) return void (applyEdit(m.sound, who), ack()); // the host's own sound
        // The editor hears "ok" once the owner has it (X19); until then the owner gets the same copy again.
        const n = nextN();
        const send = () => void sendVia(snd, { t: 'set', v: 1, ref: m.ref, ver: src?.snd.ver ?? 0, sound: m.sound, n, by: who }, m.owner);
        editWaits.set(n, { owner: m.owner, done: () => ((edit.done = true), ack()) });
        while (editWaits.size > 100) editWaits.delete(editWaits.keys().next().value!);
        editResend.sent(n, send);
        send();
        return;
      }
      case 'src': {
        // WP-G: only this member's own songs; `here` / `tap` answer which of them are (not) in the list.
        const own = m.sids.filter((sid) => index.source(sid)?.owner === who);
        // (a late copy of an older word on a song changes nothing: X12)
        const news = own.filter((sid) => m.n >= (srcN.get(sid) ?? 0));
        for (const sid of news) (srcN.delete(sid), srcN.set(sid, m.n));
        while (srcN.size > 5000) srcN.delete(srcN.keys().next().value!);
        if (m.state === 'here') (index.setAway(who, 'tap', false, news), index.found(who, news));
        else if (m.state === 'tap') index.setAway(who, 'tap', true, news);
        else {
          const titles = own.map((sid) => index.source(sid)?.title ?? '');
          if (m.state === 'gone') index.setLost(who, nameOf(who), own); // (it stays listed, and plays as far as the host holds it)
          else index.unshare(who, own);
          if (titles.length) {
            const what = titles.length === 1 ? `“${titles[0]}”` : `${titles.length} songs`;
            const whose = self ? 'on this device' : `on ${nameOf(who) || 'a guest'}’s device`;
            hostEvents.push(m.state === 'changed' ? `${what} changed ${whose}: taken out of the session` : `${what} can’t be read ${whose} any more`);
          }
        }
        log('library: source state', { state: m.state, n: own.length, unknown: m.sids.length - own.length });
        flush();
        const known = new Set(own);
        return toMember({ t: 'ack', v: 1, id: m.id, ok: true, took: own, refused: m.sids.filter((s) => !known.has(s)).map((sid) => ({ sid, why: putOut.has(sid) ? ('out' as const) : ('bad' as const) })) }, who);
      }
      case 'tidy': {
        const r = hostRules.get();
        if (!self && !allows(effectivePowers(r.rule, r.exceptions[who]), 'clear')) return toMember({ t: 'ack', v: 1, id: m.id, ok: false, took: [], refused: [] }, who);
        const playing = sync?.nowNext().now;
        const out = [...index.sweep((s) => s.sid !== playing && !!(s.drop || s.tap || s.lost) && !heldPlays(s, s.ms) && !index!.sourcesFor(s.hash).some((x) => !x.drop && !x.tap && !x.lost)).values()].flat();
        for (const sid of out) putOut.add(sid);
        while (putOut.size > OUT_MAX) putOut.delete(putOut.values().next().value!);
        log('library: songs nobody can play went out', { n: out.length, entries: index.total });
        flush();
        return toMember({ t: 'ack', v: 1, id: m.id, ok: true, took: [], refused: [], gone: out.length }, who);
      }
      case 'unp': {
        if (!index.source(m.sid)) return;
        const per = unplayable.get(m.sid) ?? new Map<string, UnplayableWhy>();
        per.set(who, m.why);
        unplayable.set(m.sid, per);
        log('library: unplayable reported', { why: m.why });
        notify();
        return;
      }
    }
  }

  if (isHost) {
    offs.push(up.on((m, from) => onUp(m, from)));
    // Members who left or were removed: their songs go from the index, their Whole pairs and exceptions too.
    const prune = () => {
      if (!index || ended) return;
      const snap = room.getSnapshot();
      if (snap.status.kind !== 'in-room' || !snap.room) return;
      const inRoom = new Set(Object.keys(snap.room.members));
      // Left, removed or dropped: its songs stay in the list, marked away, and play as far as the host holds them ("Remove
      // unavailable songs" takes the others out).
      const step = presence.step(now(), [...index.owners()].filter((o) => o !== me()), inRoom, snap.online);
      let changed = false;
      for (const o of step.away) if (index.setAway(o, 'drop', true)) (log('library: owner away', { graceMs: presence.graceMs }), (changed = true));
      for (const o of index.owners()) if (o !== me() && inRoom.has(o) && snap.online.has(o) && index.setAway(o, 'drop', false)) (log('library: owner back'), (changed = true));
      for (const id of inRoom) nameOf(id); // (remembered for when it is gone)
      for (const o of step.left) {
        const n = index.setLost(o, nameOf(o));
        if (n) (log('library: owner left, its songs stay', { n }), (changed = true));
      }
      if (index.setHeld((s) => heldOf(s))) changed = true;
      for (const ids of [p10Ex, p11Ex]) for (const id of [...ids.keys()]) if (!inRoom.has(id)) ids.delete(id);
      for (const per of unplayable.values()) for (const id of [...per.keys()]) if (!inRoom.has(id)) per.delete(id);
      for (const id of [...headSent.keys()]) {
        if (!inRoom.has(id)) (headSent.delete(id), grants.dropMember(id));
        else if (!snap.online.has(id)) headSent.delete(id); // back later (a reload): it gets a fresh head
      }
      if (changed) flush();
      else syncHeads();
      void announce();
    };
    offs.push(room.subscribe(prune));
    offs.push(hostRules.subscribe(() => syncHeads()));
    timers.push(setInterval(prune, 1000));
  } else {
    // A member that (re)attached asks for the list itself once it is in the room (a reload keeps the member id, and
    // the host may have nothing new to say).
    let firstAsk = 0;
    const askFirst = () => {
      if (ended || cache.rev >= 0 || loading || Date.now() - firstAsk < 3000) return;
      if (room.getSnapshot().status.kind !== 'in-room' || !hostId()) return;
      firstAsk = Date.now();
      void loadFirst();
    };
    offs.push(room.subscribe(askFirst));
    timers.push(setInterval(askFirst, 3000));
    offs.push(room.subscribe(() => void announce()));
    // WP-G (Q4): a host that never comes back (its tab closed without Stop): a reload looks the same at first, so wait.
    const awayMax = ms(knobs.hostAwayEndMs, HOST_AWAY_END_MS);
    let hostAwayAt: number | null = null;
    timers.push(
      setInterval(() => {
        void announce();
        goOnLoading();
        takeBackStrays();
        const s = room.getSnapshot();
        const h = hostId();
        if (!h || s.status.kind !== 'in-room' || s.online.has(h)) return void (hostAwayAt = null);
        hostAwayAt ??= now();
        if (!awayMax || now() - hostAwayAt < awayMax) return;
        hostAwayAt = null;
        log('library: the host has been away too long', { ms: awayMax });
        opts.onHostGone?.();
      }, 1000),
    );
    offs.push(
      down.on((m, from) => {
        const h = hostId();
        if (!h || from.memberId !== h) return void dropped++;
        onDown(m);
      }),
    );
  }

  // ════════════════════ the API ════════════════════
  async function share(items: readonly ShareInput[], onReady?: () => void, by?: string): Promise<ShareOutcome> {
    const out: ShareOutcome = { took: [], refused: [], hashMs: [] };
    const rows: ShareRow[] = [];
    for (const x of items) {
      if (ended) break;
      if (!x.blob.size) {
        out.refused.push({ sid: '-', why: 'empty', title: x.title });
        onReady?.();
        continue;
      }
      const p = await prepareShare(x, { ref: sndRef, ver: sndVer }, typeof knobs.blockBytes === 'number' ? knobs.blockBytes : undefined, undefined, typeof knobs.wholeHashMemMax === 'number' ? knobs.wholeHashMemMax : undefined);
      if (by && by !== me()) p.row.by = by;
      bytes?.offerWith(x.blob, p.manifest, p.row.ms);
      mine.set(p.row.sid, { row: p.row, blob: x.blob, key: keyOfRow(p.row), manifest: p.manifest, ref: x.ref ?? null, mod: (x.blob as Partial<File>).lastModified ?? 0, state: 'ready', ok: false, checkedAt: now() });
      out.hashMs.push(p.hashMs);
      rows.push(p.row);
      onReady?.();
    }
    await sendRows(rows, out);
    log('library: share done', { took: out.took.length, refused: out.refused.length });
    notify();
    return out;
  }
  /** Index rows to the host in batches under the message budget (and SHARE_BATCH rows); what it refuses is withdrawn. */
  async function sendRows(rows: readonly ShareRow[], out: ShareOutcome = { took: [], refused: [], hashMs: [] }): Promise<ShareOutcome> {
    const batches: ShareRow[][] = [];
    let cur: ShareRow[] = [];
    let used = 200;
    for (const r of rows) {
      const c = sizeOf(r) + 1;
      if (cur.length && (cur.length >= SHARE_BATCH || used + c > LIB_MAX_CHARS - 300)) (batches.push(cur), (cur = []), (used = 200));
      cur.push(r);
      used += c;
    }
    if (cur.length) batches.push(cur);
    for (const b of batches) {
      const titleOf = new Map(b.map((r) => [r.sid, r.title]));
      const a = await ask({ t: 'share', v: 1, id: nextId(), rows: b });
      const drop = (sid: string) => (bytes?.withdraw(sid), mine.delete(sid));
      if (!a || a.t !== 'ack') {
        // The answer may only be lost: the songs stay shared here and the list is told again (dropping them left songs in
        // everybody's list that nobody could play).
        for (const r of b) out.refused.push({ sid: r.sid, why: 'no-answer', title: r.title });
        announceDue = true;
        continue;
      }
      if (a.need === 'P10') out.need = 'P10';
      out.took.push(...a.took);
      for (const sid of a.took) if (mine.has(sid)) mine.get(sid)!.ok = true;
      for (const r of a.refused) (drop(r.sid), out.refused.push({ ...r, title: titleOf.get(r.sid) }));
    }
    saveMine();
    return out;
  }

  const api: SessionLibrary = {
    isHost,
    share,
    async shareTracks(tracks, onReady, by) {
      const items: ShareInput[] = [];
      const missing: Track[] = [];
      for (const t of tracks) {
        const ref = { folderId: t.folderId, fileKey: t.fileKey };
        const f = await readRef(ref);
        if (typeof f === 'string') (missing.push(t), onReady?.());
        else items.push({ ref, blob: f, title: t.title, artist: t.artist, featuring: t.featuring, album: t.album, ms: t.durationMs, name: f.name, codec: t.codec });
      }
      const out = await share(items, onReady, by);
      for (const t of missing) out.refused.push({ sid: '-', why: 'no-file', title: t.title });
      return out;
    },
    async unshare(sids) {
      // (with songs here they are named, so a late copy can never take back one shared after it)
      if (sids === 'all' && mine.size) sids = [...mine.keys()];
      const list = sids === 'all' ? [...mine.keys()] : sids.filter((s) => mine.has(s));
      let gone = 0;
      for (const sid of list) mine.get(sid)!.ok = false; // (the host's smaller count must not read as "share them again")
      for (let i = 0; i < Math.max(1, Math.ceil(list.length / UNSHARE_MAX)); i++) {
        const part = list.slice(i * UNSHARE_MAX, (i + 1) * UNSHARE_MAX);
        if (!part.length && sids !== 'all') break;
        const a = await ask({ t: 'unshare', v: 1, id: nextId(), sids: sids === 'all' ? [] : part, ...(sids === 'all' ? { all: true } : {}) });
        if (a?.t === 'ack') gone += a.gone ?? 0;
        if (sids === 'all') break;
      }
      dropMine(list);
      return gone;
    },
    list: () => (index ? { rev: index.rev, total: index.total, rows: withLocalKeys(index.rows()) } : { ...shown, rows: withLocalKeys(shown.rows) }),
    loadMore,
    async loadAll() {
      for (let i = 0; i < 10_000 && (await loadMore()); i++);
      return cache.rows.length;
    },
    async find(q, mode, member) {
      const a = await ask({ t: 'find', v: 1, id: nextId(), q: q.slice(0, 100), mode, ...(member ? { member } : {}) }, mode === 'whole' ? WHOLE_TIMEOUT_MS + 2000 : ANSWER_TIMEOUT_MS);
      return a?.t === 'found' ? a : null;
    },
    async wantWhole(member, on) {
      const before = wholeOf.get(member);
      wholeOf.delete(member);
      toHost({ t: 'wreq', v: 1, id: nextId(), member, on });
      const end = Date.now() + ANSWER_TIMEOUT_MS;
      while (!wholeOf.has(member) && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
      if (!wholeOf.has(member) && before) wholeOf.set(member, before);
      return wholeOf.get(member) ?? 'off';
    },
    wholeState: (member) => wholeOf.get(member) ?? 'off',
    wholeRequests: () => consent.pending().map((from) => ({ from, name: askers.get(from) ?? '' })),
    answerWhole(from, ok) {
      consent.answer(from, ok);
      keepConsent();
      toHost({ t: 'wans', v: 1, from, ok });
      if (!ok) adds = adds.filter((x) => x.from !== from);
      notify();
    },
    wholeAnswers: () => Object.entries(consent.toJSON()).filter(([id]) => isMember(id)).map(([id, s]) => ({ from: id, name: nameOf(id) || askers.get(id) || '', ok: s === 'on' })),
    askToAdd: (member, song) => toHost({ t: 'wadd', v: 1, member, key: song.key.slice(0, KEY_MAX), title: song.title.slice(0, 300) }),
    addAsks: () => adds.filter((x) => isMember(x.from)),
    async answerAdd(a, ok) {
      adds = adds.filter((x) => x !== a);
      notify();
      const t = ok ? libraryStore.get().tracks.find((x) => x.trackKey === localKey(a.key) && !x.unplayable) : null;
      return t ? api.shareTracks([t], undefined, a.from) : null; // (the one who asked is the one who added it)
    },
    head: () => head,
    alive: () => !ended,
    me,
    nameOf,
    people() {
      const s = room.getSnapshot();
      const h = hostId();
      return Object.values(s.room?.members ?? {}).map((m) => ({ id: m.id, name: m.name, me: m.id === me(), host: m.id === h, online: m.id === me() || s.online.has(m.id) }));
    },
    shared: () => new Map([...mine.values()].filter((m) => m.ok).map((m) => [localKey(m.key), m.row.sid])),
    may: (p) => isHost || !!(p === 'P10' ? head?.p10 : head?.p11),
    arrived(sid) {
      return mine.has(sid) ? null : shareOf(bytes?.hub.fetcher.stats(sid));
    },
    arriving(sid) {
      const of = (id: string) => bytes?.hub.fetcher.stats(id);
      return mine.has(sid) ? null : arrivingOf(of(sid), [of(lightId(sid, 64)), of(lightId(sid, 48))]);
    },
    async keepCopy(sid, onProgress) {
      const row = rowWithSource(api.list().rows, sid);
      if (!row) throw new KeepError('away');
      const src = row.src[0];
      const own = ownCopy(sid, src.hash)?.blob ?? null;
      const st = bytes?.hub.fetcher.stats(sid);
      if (!own && src.away && src.held?.share !== 1 && !st?.complete) throw new KeepError('away');
      wayTo(src);
      const f = await originalFile(row, src, { own, bytes, onProgress });
      log('library: kept a copy', { own: !!own, bytes: f.blob.size });
      return f;
    },
    traffic: () => ({ in: bytes?.hub.fetcher.bytesIn ?? 0, out: [...(bytes?.hub.server.sentBy.values() ?? [])].reduce((a, b) => a + b, 0) }),
    enqueue: (sids, where) => sync?.enqueue(sids, where) ?? false,
    queue: () => sync?.queue() ?? null,
    editQueue: (op, sids, spot) => sync?.editQueue(op, sids, spot) ?? false,
    nowNext: () => sync?.nowNext() ?? { now: play.current(), next: null },
    coming() {
      const l = sync?.mode() === 'remote' ? sync.line() : null, light = bytes?.light;
      return l?.playing && bytes ? { ...life.held!(l.row.src[0].sid, l.position, l.row.ms / 1000), line: !!light?.held(), light: !!light?.level() } : null;
    },
    soon: (sids) => sync?.soon(sids),
    see: (sids) => sync?.see(sids),
    loading: () => sync?.loading() ?? [],
    async tidy() {
      const a = await ask({ t: 'tidy', v: 1, id: nextId() });
      return a?.t === 'ack' && a.ok ? (a.gone ?? 0) : null;
    },
    mode: () => sync?.mode() ?? 'remote',
    setMode: async (m, resume) => sync?.setMode(m, resume),
    line() {
      const x = sync?.line();
      return x ? { ...x, row: withLocalKeys([x.row])[0] } : null;
    },
    request: (op, sec) => sync?.request(op, sec),
    synced: () => sync?.synced() ?? new Set(),
    forget(member) {
      if (index?.dropOwner(member).length) flush();
    },
    only(keep) {
      // (a list cut short would throw good songs out)
      if (!keep.length || (!isHost && keep.length > ONLY_MAX)) return;
      // (the host's own list is the newest there is)
      const seen = isHost || cache.rev < 0 ? {} : { rev: cache.rev };
      void ask({ t: 'only', v: 1, id: nextId(), ...seen, keep: [...keep] }).then((a) => {
        if (!a && !ended && !isHost) guestNotices.push(`${nameOf(hostId() ?? '') || 'The host'} did not answer: the other songs are still in the remote mix`);
      });
    },
    modes: () => sync?.modes() ?? null,
    setModes: (m) => sync?.setModes(m),
    mySound: () => ({ ref: sndRef, ver: sndVer }),
    soundVer: (m) => (m === me() ? sndVer : memberVer.get(m)),
    async soundOf(owner, ref) {
      if (owner === me() && (ref === sndRef || ref === SND_NOW)) return { ver: sndVer, sound: sound.get() };
      const k = `${owner}|${ref}`;
      const hit = sndCache.get(k);
      const want = index?.rows().flatMap((r) => r.src).find((s) => s.owner === owner && s.snd.ref === ref)?.snd.ver ?? cache.rows.flatMap((r) => r.src).find((s) => s.owner === owner && s.snd.ref === ref)?.snd.ver;
      if (ref === SND_NOW) {
        if (hit && !sndStale.has(owner)) return hit;
      } else if (hit && (want === undefined || hit.ver >= want)) return hit;
      return new Promise((res) => {
        // (No answer: an older snapshot of it still beats none.)
        const t = setTimeout(() => res(hit ?? null), 5000);
        sndWaits.set(k, [...(sndWaits.get(k) ?? []), (v) => (clearTimeout(t), res(v))]);
        if (!sendVia(snd, { t: 'get', v: 1, ref }, owner)) (clearTimeout(t), res(hit ?? null));
      });
    },
    async editSound(owner, ref, s) {
      const a = await ask({ t: 'sndset', v: 1, id: nextId(), n: nextN(), owner, ref, sound: s });
      if (!a || a.t !== 'ack') return { ok: false, reason: 'no-answer' };
      return a.ok ? { ok: true } : { ok: false, ...(a.need === 'P11' ? { need: 'P11' as const } : {}), reason: a.need ? 'not-allowed' : 'not-found' };
    },
    ownBlob: (sid, hash) => ownCopy(sid, hash)?.blob ?? null,
    reportUnplayable(sid, why) {
      toHost({ t: 'unp', v: 1, sid, why });
    },
    get play() {
      return play;
    },
    soundRule: () => ({ p11: p11Session }),
    setSoundRule(patch) {
      p11Session = patch.p11;
      saveHost();
      syncHeads();
      notify();
    },
    setGuestP11(member, v) {
      if (v === 'session') p11Ex.delete(member);
      else p11Ex.set(member, v);
      saveHost();
      syncHeads();
      notify();
    },
    unplayable: () => Object.fromEntries([...unplayable].map(([sid, per]) => [sid, Object.fromEntries(per)])),
    shareRule: () => rule,
    setShareRule(patch) {
      rule = { ...rule, ...patch };
      saveHost();
      syncHeads();
      notify();
    },
    setGuestP10(member, v) {
      if (v === 'session') p10Ex.delete(member);
      else p10Ex.set(member, v);
      saveHost();
      syncHeads();
      notify();
    },
    guestRule: (m) => ({ ...(p10Ex.has(m) ? { P10: p10Ex.get(m)! } : {}), ...(p11Ex.has(m) ? { P11: p11Ex.get(m)! } : {}) }),
    guestMay: (m, p) => (p === 'P10' ? p10Of(m) : p11Of(m)),
    sessionMay: (p) => (p === 'P10' ? hasP10(hostRules.get().rule, rule) : hasP11(p11Session)),
    setGuest: (m, p, v) => (p === 'P10' ? api.setGuestP10(m, v) : api.setGuestP11(m, v)),
    // (a tick that says what the preset says anyway follows the preset again)
    setSession: (p, on) => (p === 'P10' ? api.setShareRule({ p10: on === hasP10(hostRules.get().rule) ? null : on }) : api.setSoundRule({ p11: on || null })),
    markPlayed(sid) {
      if (index?.markPlayed(sid)) (syncHeads(), saveHost());
    },
    sourcesFor: (hash) => index?.sourcesFor(hash) ?? [],
    stats: () => ({
      role,
      sizes: Object.fromEntries(sizes),
      dropped,
      index: index ? { rev: index.rev, entries: index.total, sources: index.sources } : null,
      cache: index ? null : { rev: cache.rev, total: cache.total, loaded: cache.rows.length },
      mine: mine.size,
      tap: tapItems().length,
      whole: Object.fromEntries(wholeOf),
      consent: consent.toJSON(),
      sound: { ref: sndRef, ver: sndVer },
    }),
    subscribe: (fn) => (listeners.add(fn), () => void listeners.delete(fn)),
    keepSharing,
    waitingForTap: () => tapItems().length,
    saveNow: () => persist.flush(),
    async end() {
      if (ended) return;
      ended = true;
      persist.wipe();
      bytes?.onOwn(null);
      if (w.__jukeboxLibrary === api) delete w.__jukeboxLibrary;
      sync?.end(); // WP-E: the timeline stops first (no control reaches the host any more)
      play.end(); // the listener's own queue and sound come back (T6)
      if (flushTimer) clearTimeout(flushTimer);
      if (sndTimer) clearTimeout(sndTimer);
      for (const f of forwarded.values()) clearTimeout(f.timer);
      forwarded.clear();
      for (const t of timers) clearInterval(t);
      for (const off of offs) off();
      up.close();
      down.close();
      snd.close();
      for (const sid of mine.keys()) bytes?.withdraw(sid);
      mine.clear();
      index?.wipe();
      grants.clear();
      consent.clear();
      p11Ex.clear();
      unplayable.clear();
      try {
        sessionStorage.removeItem(CONSENT_KEY);
      } catch {
        // ignore
      }
      cache = shown = emptyLibCache();
      early.clear();
      if (gap) clearTimeout(gap);
      head = null;
      wholeOf.clear();
      adds = [];
      for (const r of [...waits.values()]) r(null);
      waits.clear();
      log('library: ended, index wiped');
      notify();
      listeners.clear();
    },
  };
  // Kicked / ended / rejected: the index, the list and every answer go at once (as the byte cache).
  offs.push(
    room.subscribe(() => {
      const k = room.getSnapshot().status.kind;
      if (k === 'kicked' || k === 'ended' || k === 'rejected') void api.end();
    }),
  );
  // WP-D: this device plays session songs (a listener of others' songs; the owner of its own).
  // WP-E: every device follows the host's timeline.
  // WP-G: what the sync engine needs to know about sources and bytes.
  /** The playing song's bytes come from one of my own files (shared under another sid). */
  const viaMine = new Map<string, string>();
  /** My own readable file for a song: the one I shared, or one with exactly the same bytes (then nothing is fetched). */
  let hashOf = { sid: '', hash: '' };
  function ownCopy(sid: string, hash?: string, want: (m: Mine) => boolean = (m) => !!m.blob): Mine | null {
    const m = mine.get(sid) ?? mine.get(viaMine.get(sid) ?? '');
    if (m && want(m)) return m;
    if (!mine.size || knobs.ownCopy === false) return null;
    if (hashOf.sid !== sid) {
      // (after a reload the song plays before its list row is here again: then the caller knows the hash)
      const h = hash ?? rowWithSource(api.list().rows, sid)?.src[0].hash;
      if (!h) return null;
      hashOf = { sid, hash: h };
    }
    for (const x of mine.values()) if (x.row.hash === hashOf.hash && want(x)) return x;
    return null;
  }
  const chan = new Map<string, number | null>(); // owner -> when its byte channel to this host closed (null = open)
  const reach = (owner: string): boolean => {
    if (owner === me() || !bytes) return true;
    if (bytes.hub.channelOf(owner)) return (chan.set(owner, null), true);
    if (!chan.has(owner)) return true; // never had one: this host cannot judge (another guest may reach it)
    const t = chan.get(owner) ?? now();
    chan.set(owner, t);
    return now() - t < 1000;
  };
  /** Host: songs it received whole, served by it under another id while their owner cannot (id -> the song). */
  const keptAs = new Map<string, string>();
  const keep = (sid: string, part = false): string | null => {
    // Only what is in the list: one that was taken back is not served on.
    if (!isHost || !bytes || !index?.source(sid)) return null;
    const wire = [...keptAs].find(([, s]) => s === sid)?.[0] ?? newSid();
    if (!bytes.hub.keep?.(sid, wire, part)) return null;
    keptAs.set(wire, sid);
    return wire;
  };
  /** What this host holds of a song from its start on (null: not enough to be of use). */
  function heldOf(s: { sid: string; hash: string; size: number; ms: number }): LibSource['held'] | null {
    if (!bytes || !(s.size > 0)) return null;
    const share = Math.min(1, bytes.hub.fetcher.headHere(s.sid) / s.size);
    const h = { sid: '', owner: me(), share: share >= 1 ? 1 : Math.floor(share * 100) / 100 };
    if (!heldPlays({ held: h }, s.ms)) return null;
    const wire = keep(s.sid, true);
    return wire ? { ...h, sid: wire } : null;
  }
  const stateOf = (sid: string): SourceState => {
    const s = index?.source(sid);
    if (!s) return keptAs.has(sid) && keep(keptAs.get(sid)!) ? 'here' : 'gone';
    return s.lost ? 'left' : s.drop || s.tap ? 'away' : reach(s.owner) ? 'here' : 'linking';
  };
  const life: SyncLife = {
    state: stateOf,
    other(src) {
      const all = (index?.sourcesFor(src.hash) ?? []).filter((s) => s.sid !== src.sid && stateOf(s.sid) === 'here');
      const s = all.find((x) => x.mh === src.mh) ?? all[0];
      return s ? rowWithSource(index!.rows(), s.sid) : null;
    },
    kept(src) {
      const wire = keep(src.sid);
      return wire ? { sid: wire, owner: me() } : null;
    },
    part(src) {
      const s = index?.source(src.sid);
      const h = s && heldOf(s);
      return h ? { sid: h.sid, owner: h.owner } : null;
    },
    waiting: (row) => hostEvents.push(`“${row.title}” waits for ${nameOf(row.src[0].owner) || 'the device that has it'} to connect again`),
    skipped: (row, why) => hostEvents.push(why === 'playing' ? `Went on from “${row.title}”: the device that has it is gone` : `Skipped “${row.title}”: the device that has it is not here`),
    save: (make) => persist.write('tl', make),
    removed: (sids) => {
      const out = new Set(sids);
      outOfMix(index!.rows().filter((r) => r.src.some((s) => out.has(s.sid))).flatMap((r) => r.src));
      soon();
    },
    saved: savedTl,
    held: (sid, pos, dur) => (ownCopy(sid) ? { ahead: Math.max(0, dur - pos), toEnd: true } : (bytes?.held(sid, pos, dur) ?? { ahead: 0, toEnd: false })),
    route(sid, owner, wire) {
      if (owner === me() && wire !== sid) viaMine.set(sid, wire);
      else viaMine.delete(sid);
      bytes?.route(sid, owner, wire);
    },
    // (its own file, or its own copy of the song, is still being read again: a moment after a reload)
    waitFor: (sid, hash) => (mine.has(sid) ? !mine.get(sid)!.blob : !ownCopy(sid, hash) && !!ownCopy(sid, hash, (m) => m.state === 'pending' && !m.blob)),
    retry: (sid) => play.retry(sid),
    canFetch: (sid) => !!bytes?.hub.fetcher.reachable(bytes.light?.idOf(sid) ?? sid),
  };
  /** How fast a song goes by its adder's effects: the timeline needs it also while this device is on Local. */
  const speedOf = (row: LibRow): number | null => {
    const by = row.src[0]?.by ?? row.src[0]?.owner;
    if (!by) return null;
    const s = (by === me() ? sound.get() : sndCache.get(`${by}|${SND_NOW}`)?.sound) as Sound | undefined;
    if (by !== me() && (!s || sndStale.has(by))) void api.soundOf(by, SND_NOW);
    return s ? rateTarget({ on: s.on !== false, speed: Number(s.speed) || 1, keepPitch: s.keepPitch }).rate : null;
  };
  /** Host, Catchy mode: where a song's catchy part is: from this device's own file, else from a device that has it. */
  const parts = new Map<string, { a: SongAnalysis | null; next: number }>();
  // (by this host's choice, strongest or first time: another choice counts at once)
  const madeParts = new WeakMap<SongAnalysis, { which: string; m: SongMap }>();
  const partOf = (a: SongAnalysis): SongMap => {
    const which = prefs.get().catchyWhich, had = madeParts.get(a);
    if (had?.which === which) return had.m;
    const m = catchyPart(a, which);
    madeParts.set(a, { which, m });
    return m;
  };
  const catchyOf = (row: LibRow): SongMap | null => {
    const own = ownSong(row.key);
    if (!own) {
      const a = sharedInfo.get(row.key)?.a;
      if (a?.catchy === undefined) return (info.fetch({ sid: row.src[0].sid, key: row.key }), null);
      return partOf(a);
    }
    const have = parts.get(row.key);
    if (!have || Date.now() > have.next) {
      const put = (a: SongAnalysis | null, ms: number) => void parts.set(row.key, { a, next: Date.now() + ms });
      put(have?.a ?? null, 10_000);
      import('@/analysis/analysisService').then((s) => s.analysisOf(own)).then((a) => put(a || null, a ? (a.rough ? 3000 : 600_000) : a === null ? 3000 : 15_000)).catch(() => {});
      if (parts.size > 100) parts.delete(parts.keys().next().value!);
    }
    return have?.a ? partOf(have.a) : null;
  };
  const sync: SessionSync = attachSessionSync({ room, isHost, rows: rowsNow, me, nameOf, knobs, log, life, local: opts.local, speedOf, catchy: catchyOf });
  if (sync) {
    const look = () => {
      const row = sync.mode() === 'remote' ? sync.line()?.row : undefined;
      info.need(row && !ownSong(row.key) ? { sid: row.src[0].sid, key: row.key } : null);
    };
    offs.push(sync.onQueue(() => (look(), notify())), () => info.end());
    // (the playing song leaves the queue once it is over; after a reload both sides may have moved on)
    if (isHost) (offs.push(sync.onQueue(sync.reconcile)), queueMicrotask(sync.reconcile));
  }
  listNow = () => api.list().rows;
  /** Where the bytes of a song that is fetched before its turn come from: its owner, or the host's copy while that is away
   *  (the playing song's way is the timeline's, sync.ts). */
  const wayTo = (src: LibSource) => {
    if (!bytes || src.owner === me() || src.sid === sync?.nowNext().now) return;
    if (src.away && src.held) src.held.owner !== me() && bytes.route(src.sid, src.held.owner, src.held.sid);
    else if (bytes.hub.fetcher.routed(src.sid)) bytes.route(src.sid, src.owner, src.sid);
  };
  const play: RemotePlay = attachRemotePlay({ lib: api, bytes, me, nameOf, log, sync });
  // ── fetching ahead (ahead.ts) ──
  if (sync && bytes) {
    const heads = new Map<string, number | null>(); // where a song's sound begins (null: not known, or being read)
    /** Starts that do not come (an owner that says nothing): the others go on meanwhile. */
    let on: { sid: string; bytes: number; at: number } | null = null;
    const stuck = new Map<string, number>();
    let spent: { at: number; n: number }[] = [];
    const tried = new Map<string, number>();
    let from: { sid: string; sec: number } | null = null;
    /** A slow line: the songs that come now, in the copy they will play in (light/). The others wait. */
    let near: ReadonlySet<string> | null = null;
    const none = { size: 0, here: 0, over: true };
    const cannot = (sid: string, src: LibSource | undefined) => !src || (src.away && src.held?.share !== 1) || src.held?.owner === me() || (stuck.get(sid) ?? 0) > Date.now() || src.owner === me() || !!api.ownBlob(sid, src.hash) || !!play.blocked(src);
    const have = (sid: string): AheadHave => {
      const src = rowWithSource(api.list().rows, sid)?.src[0];
      if (!src || cannot(sid, src)) return none;
      const row = rowWithSource(api.list().rows, sid)!;
      // (a slow line: in the copy it will play in; while that is being made, nothing)
      const id = sid === sync.nowNext().now || !bytes.light ? (bytes.light?.idOf(sid) ?? sid) : near && !near.has(sid) ? null : bytes.light.choose({ sid, owner: src.owner, size: src.size, ms: row.ms });
      if (!id) return none;
      const st = bytes.hub.fetcher.stats(id);
      if (st?.failed && Date.now() - (tried.get(sid) ?? 0) < 15_000) return none;
      const here = bytes.hub.fetcher.headHere(id);
      const lead = from?.sid === sid ? from.sec : 0; // (Catchy mode: it starts further in)
      const known = bytes.headFor?.(sid, lead + HEAD_S * 1.25 * Math.max(1, speedOf(rowWithSource(api.list().rows, sid)!) ?? 1)) ?? null;
      if (here > 0 && known === null && !heads.has(sid)) {
        heads.set(sid, null);
        void bytes.hub.cache.get(id, 0).then((b) => b && heads.set(sid, soundStart(b)), () => {});
      }
      const size = id === sid ? src.size : Math.min(src.size, st?.size ?? src.size);
      return { size, here, head: known ?? headBytes(size, row.ms, heads.get(sid) ?? null, speedOf(row) ?? 1, lead), over: !!st && (st.complete || st.lost || st.full) };
    };
    const look = () => {
      if (ended) return;
      const line = sync.mode() === 'remote' ? sync.line() : null;
      const src = line?.row.src[0];
      if (sync.mode() !== 'remote') return bytes.hub.fetcher.ahead(null, null);
      const { next, soon, seen, from: starts } = sync.coming();
      from = starts;
      near = bytes.light?.level() ? new Set([...next.filter((sid) => !cannot(sid, rowWithSource(api.list().rows, sid)?.src[0])).slice(0, 2), ...soon]) : null;
      near?.forEach(have); // (their copies are asked for now, also while the playing song needs the whole line: making one takes a while)
      const nowId = src && (bytes.light?.idOf(src.sid) ?? src.sid);
      const mine = !!src && !bytes.hub.fetcher.stats(nowId!) && have(src.sid).over;
      const now = src ? { sid: src.sid, ...(mine ? { ahead: 0, toEnd: true } : bytes.held(src.sid, line.position, line.row.ms / 1000)), left: Math.max(0, (line.out ?? line.row.ms / 1000) - line.position), lost: !!src.away } : null;
      bytes.light?.tick(now && !mine ? { sid: now.sid, playing: line!.playing, pos: line!.position, ahead: now.ahead, toEnd: now.toEnd, reach: !now.lost && bytes.hub.fetcher.reachable(nowId!), size: src!.size, ms: line!.row.ms, speed: speedOf(line!.row) ?? 1 } : null);
      spent = spent.filter((x) => Date.now() - x.at < 600_000);
      const item = planAhead({ now, next: line ? next : [], soon, seen, budget: SEEN_BUDGET - spent.reduce((a, x) => a + x.n, 0), have, save: (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true, whole: knobs.nextWhole !== false, few: !!near });
      const src2 = item && rowWithSource(api.list().rows, item.sid)?.src[0];
      const id2 = item && (bytes.light?.idOf(item.sid) ?? item.sid);
      if (item && src2) {
        const n = bytes.hub.fetcher.stats(id2!)?.bytes ?? 0;
        if (on?.sid !== item.sid) {
          on = { sid: item.sid, bytes: n, at: Date.now() };
          if (item.prio === 3 && !next.includes(item.sid)) spent.push({ at: Date.now(), n: item.bytes ?? 0 });
        } else if (n !== on.bytes) on = { ...on, bytes: n, at: Date.now() };
        else if (Date.now() - on.at > stuckAfter(!!bytes.hub.fetcher.manifest(id2!))) stuck.set(item.sid, Date.now() + 15_000);
        wayTo(src2);
      } else on = null;
      if (src2 && !tried.has(src2.sid)) void api.soundOf(src2.by ?? src2.owner, SND_NOW); // (the adder's effects are asked for too)
      if (src2) tried.set(src2.sid, bytes.hub.fetcher.stats(id2!)?.failed ? Date.now() : (tried.get(src2.sid) ?? Date.now()));
      bytes.hub.fetcher.ahead(nowId ?? null, item && src2 ? { ...item, sid: id2!, source: src2.owner, only: id2 !== item.sid } : null);
    };
    // What everybody waits for: the first seconds from the play position on, while this device does not have them.
    if (bytes.hub?.fetcher) bytes.hub.fetcher.urgent = (id) => {
      const sid = bytes.light?.songOf(id) ?? id;
      const line = !ended && sync.mode() === 'remote' ? sync.line() : null;
      if (line?.row.src[0]?.sid !== sid) return null;
      const m = bytes.hub.fetcher.manifest(id);
      const dur = line.row.ms / 1000;
      const speed = Math.max(1, speedOf(line.row) ?? 1);
      const h = bytes.held(sid, line.position, dur);
      return !m || h.toEnd || h.ahead >= URGENT_S * speed ? null : Math.max(bytes.hub.fetcher.index?.(id) ? 64 * 1024 : 256 * 1024, Math.ceil(((URGENT_S * 1.25 * speed) / Math.max(1, dur)) * m.size));
    };
    // (help only: whatever goes wrong in it never reaches the queue or the player)
    let failed = false;
    const safely = () => {
      try {
        look();
      } catch (e) {
        if (!failed) log('ahead: failed', { error: e instanceof Error ? e.message.slice(0, 120) : String(e) });
        failed = true;
      }
    };
    timers.push(setInterval(safely, 500));
    offs.push(sync.onQueue(safely));
  }
  const w = window as unknown as Record<string, unknown>;
  w.__jukeboxLibrary = api;
  log('library: attached', { role });
  if (sync) {
    const look = () => {
      const on = !ended && sync.blocked();
      if (on !== sessionNotes.get().sound) sessionNotes.set({ sound: on });
      const alone = ended ? null : sync.alone();
      if (JSON.stringify(alone) !== JSON.stringify(sessionNotes.get().alone)) sessionNotes.set({ alone });
    };
    timers.push(setInterval(look, 500));
    offs.push(() => sessionNotes.get().sound && sessionNotes.set({ sound: false }), () => sessionNotes.get().alone && sessionNotes.set({ alone: null }));
  }
  if (savedMine) void restoreMine(savedMine);
  else bytes?.release();
  if (isHost) syncHeads();
  return api;
}
