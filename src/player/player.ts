import { useSyncExternalStore } from 'react';
import { createFx, probeFx, probePitch, type Fx } from './fx';
import { sound } from './sound';
import { folderPermission } from '@theclearsky/easy-folder-management-ui';
import { logPlay } from '@/library/db';
import type { Track } from '@/library/model';
import { trackId } from '@/library/search';
import { coverUrl, libraryDb, libraryStore, sessionFiles } from '@/library/store';
import { addToRollup, deviceClass, localDay, PlayTracker, type EndReason, type PlayRow, type SourceKind } from './playLog';
import {
  addUpNext, bringBack, clearUpNext, emptyQueue, isQueueTap, jumpToUpcoming, migrateQueue, next, playAgain, playAll, playFrom, previous, promoteUpcoming, removeFromNextRound,
  comingUp, extendList, queueRows, removeUpcoming, replaceUpcoming, setRepeat, setShuffle, skipMissing, unskip, updateMix, type ListOrigin, type QueueState, type RepeatMode,
} from './queue';

/**
 * The player: one <audio> element routed through Web Audio (MediaElementSource -> Gain -> destination, with an
 * AnalyserNode tap for the M3 stage). Volume lives on the GainNode; `element.muted` is never used because it
 * silences the source node (watch-together lesson). Media Session drives the lock screen and media keys.
 */
export type PlayerState = {
  queue: QueueState;
  track: Track | null;
  playing: boolean;
  position: number;
  duration: number;
  volume: number;
  /** Muted (the chat's "mute" / "sound off"): the gain goes to 0 and `volume` is kept, so unmuting brings it back.
   * Not saved (a reload never starts silent); moving the volume slider unmutes. */
  muted: boolean;
  source: SourceKind;
  error: string | null;
  /** A one-line note for the toaster ("Pain couldn't be found, skipped"); `n` changes with every new note. */
  notice: { text: string; n: number } | null;
};

let state: PlayerState = { queue: emptyQueue(), track: null, playing: false, position: 0, duration: 0, volume: 0.8, muted: false, source: 'songs', error: null, notice: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<PlayerState>) => {
  const before = state.queue;
  state = { ...state, ...patch };
  // RL-4 (spec I6): every queue change is saved when it happens, also while paused (not only on pagehide).
  if (patch.queue && patch.queue !== before) scheduleSave();
  for (const l of listeners) l();
};
let noticeN = 0;
const notify = (text: string) => set({ notice: { text, n: ++noticeN } });
export const playerStore = { get: () => state, subscribe: (l: () => void) => (listeners.add(l), () => listeners.delete(l)) };
export const usePlayer = () => useSyncExternalStore(playerStore.subscribe, playerStore.get);
/** Subscribe to ONE value of the player (it changes position ~4x/s; a list row must not re-render for that).
 * The selector must return a primitive or an existing reference. */
export function usePlayerSel<T>(sel: (s: PlayerState) => T): T {
  return useSyncExternalStore(playerStore.subscribe, () => sel(state));
}
export const useTrack = () => usePlayerSel((s) => s.track);
export const usePlaying = () => usePlayerSel((s) => s.playing);
export const useQueue = () => usePlayerSel((s) => s.queue);
/** The playing track's id, or null. */
export const useCurrentId = () => usePlayerSel((s) => (s.track ? trackId(s.track) : null));

const tracksById = () => new Map(libraryStore.get().tracks.map((t) => [trackId(t), t]));

// ---------- audio graph ----------
let audio: HTMLAudioElement | null = null;
let ctx: AudioContext | null = null;
let gain: GainNode | null = null;
let fx: Fx | null = null;
/** The live sound chain (null until the first play): the Sound panel draws its EQ curve from it. */
export const getFx = () => fx;
export let analyser: AnalyserNode | null = null;
/** The live analyser (null until the first play creates the audio graph). */
export const getAnalyser = () => analyser;
/** Side-channel analyser (0.5 * (L - R): the centre-panned lead vocal cancels in it). Stage analysis only: a tap that
 * feeds nothing audible. A mono file is up-mixed to L = R first, so its side is silent. */
let sideAnalyser: AnalyserNode | null = null;
export const getSideAnalyser = () => sideAnalyser;
/** The stage's own mid (L+R) tap (M3-R3u): no time smoothing (the default 0.8 smears every attack over ~4 frames and
 * flattens the onsets the stage moves on) and taken BEFORE the volume, so the volume knob never changes the motion.
 * The bar visualiser keeps the shared `analyser`. */
let stageAnalyser: AnalyserNode | null = null;
export const getStageAnalyser = () => stageAnalyser;
let objectUrl: string | null = null;

function ensureAudio(): HTMLAudioElement {
  if (audio) return audio;
  audio = new Audio();
  audio.preload = 'auto';
  audio.addEventListener('timeupdate', () => {
    if (demo) return;
    set({ position: audio!.currentTime });
    tracker?.position(audio!.currentTime * 1000);
  });
  audio.addEventListener('durationchange', () => !demo && set({ duration: Number.isFinite(audio!.duration) ? audio!.duration : 0 }));
  audio.addEventListener('playing', () => {
    if (demo) return;
    tracker?.playing(Date.now());
    set({ playing: true });
    updatePositionState();
  });
  audio.addEventListener('pause', () => {
    tracker?.paused(Date.now(), !audio!.ended);
    if (demo) return;
    set({ playing: false });
  });
  audio.addEventListener('waiting', () => tracker?.paused(Date.now(), false));
  audio.addEventListener('seeked', () => {
    tracker?.seeked(Date.now(), audio!.currentTime * 1000);
    if (!audio!.paused) tracker?.playing(Date.now());
    updatePositionState();
  });
  audio.addEventListener('ratechange', () => tracker?.rateChanged(Date.now(), audio!.playbackRate));
  audio.addEventListener('ended', () => void advance(true));
  audio.addEventListener('error', () => {
    set({ error: 'This file could not be played here.' });
    void advance(false, 'error'); // not `auto`: Repeat one must not replay a file that can't play
  });
  document.addEventListener('visibilitychange', () => tracker?.visibility(Date.now(), document.hidden));
  return audio;
}

/** What the listener hears: the volume, or 0 while muted. */
const heard = () => (state.muted ? 0 : state.volume);
function applyGain() {
  if (gain) gain.gain.value = heard();
  else if (audio) audio.volume = heard();
}

function ensureGraph() {
  if (ctx || !audio) return;
  try {
    ctx = new AudioContext();
    const src = ctx.createMediaElementSource(audio);
    gain = ctx.createGain();
    gain.gain.value = heard();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    // EQ / filters / effects sit between the song and the volume (fx.ts); flat = transparent.
    fx = createFx(ctx, audio);
    fx.apply(sound.get());
    sound.subscribe(() => fx?.apply(sound.get()));
    src.connect(fx.input);
    fx.output.connect(gain);
    gain.connect(ctx.destination);
    gain.connect(analyser);
    // Stage tap: side = 0.5 L - 0.5 R into its own analyser (not connected to the destination).
    const stereo = ctx.createGain();
    stereo.channelCount = 2;
    stereo.channelCountMode = 'explicit';
    stereo.channelInterpretation = 'speakers'; // mono -> L = R, so a mono file has no side
    const split = ctx.createChannelSplitter(2);
    const l = ctx.createGain(), r = ctx.createGain();
    l.gain.value = 0.5;
    r.gain.value = -0.5;
    sideAnalyser = ctx.createAnalyser();
    sideAnalyser.fftSize = analyser.fftSize;
    sideAnalyser.smoothingTimeConstant = 0;
    stageAnalyser = ctx.createAnalyser();
    stageAnalyser.fftSize = analyser.fftSize;
    stageAnalyser.smoothingTimeConstant = 0;
    fx.output.connect(stageAnalyser);
    fx.output.connect(stereo);
    stereo.connect(split);
    split.connect(l, 0);
    split.connect(r, 1);
    l.connect(sideAnalyser);
    r.connect(sideAnalyser);
  } catch {
    // Web Audio unavailable: play straight through the element (no stage reactivity).
    ctx = null;
    audio.volume = heard();
  }
}

// ---------- files ----------
async function fileFor(t: Track): Promise<File> {
  const session = sessionFiles.get(t.folderId)?.get(t.fileKey);
  if (session) return session;
  const folder = libraryStore.get().folders.find((f) => f.id === t.folderId);
  if (!folder?.handle) throw new Error('Open the folder again to play this song.');
  // Inside the click that started playback, so the browser may show its permission prompt.
  if ((await folderPermission(folder.handle, false, 'read')) !== 'granted' && (await folderPermission(folder.handle, true, 'read')) !== 'granted') {
    throw new Error('Permission to read the music folder was not given.');
  }
  const parts = t.fileKey.split('/');
  let dir: FileSystemDirectoryHandle = folder.handle;
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
  return (await dir.getFileHandle(parts[parts.length - 1])).getFile();
}

// ---------- listening log ----------
let tracker: PlayTracker | null = null;
let session = 1;
let lastEnd = 0;
let checkpointTimer: number | undefined;

async function closePlay(reason: EndReason) {
  if (!tracker) return;
  const row = tracker.end(Date.now(), reason);
  tracker = null;
  lastEnd = Date.now();
  window.clearInterval(checkpointTimer);
  const d = await libraryDb();
  await d.delete('meta', 'currentPlay');
  if (row.heard > 0 || reason === 'completed') await logPlay(d, row, addToRollup, localDay(row.t0, row.tz).day);
}

function openPlay(t: Track, startSec: number) {
  if (Date.now() - lastEnd > 10 * 60_000) session++; // a new listening session after a 10-minute gap
  tracker = new PlayTracker(
    { trackKey: t.trackKey, d: t.durationMs, src: state.source, shuffle: state.queue.shuffle, repeat: state.queue.repeat, vol: Math.round(state.volume * 100), device: deviceClass(), installed: matchMedia('(display-mode: standalone)').matches, session },
    Date.now(),
    startSec * 1000,
    new Date().getTimezoneOffset(),
  );
  // Checkpoint every 15 s: a crash or a closed tab becomes a 'recovered' row on the next start.
  checkpointTimer = window.setInterval(() => {
    if (tracker) void libraryDb().then((d) => d.put('meta', tracker!.checkpoint(Date.now()), 'currentPlay'));
  }, 15_000);
}

/** On start: turn a leftover checkpoint (crash, closed tab) into a log row. */
export async function recoverCheckpoint(): Promise<void> {
  const d = await libraryDb();
  const row = (await d.get('meta', 'currentPlay')) as PlayRow | undefined;
  if (!row) return;
  await d.delete('meta', 'currentPlay');
  if (row.heard > 0) await logPlay(d, row, addToRollup, localDay(row.t0, row.tz).day);
}

// ---------- playback ----------
/** A file that is gone (deleted or moved), as opposed to one that only needs permission (I3). */
const isMissingFile = (e: unknown) => e instanceof DOMException && e.name === 'NotFoundError';

/**
 * Every load takes a number; after each await a load that is no longer the newest stops. Without this, two song
 * changes close together (a song ending while Next/Previous/a jump/a media key is pressed, a slow folder read) let
 * the OLDER file read finish last and take the <audio> element: the speakers play one song while the bar and the
 * queue card show another, and the cut-short play() ("interrupted by a new load") marked the player paused.
 */
let loadSeq = 0;

async function load(id: string | null, autoplay: boolean, startSec = 0, chain?: SkipChain): Promise<void> {
  if (demo) dropDemo(); // a real song takes over from the picker's demo clock
  const el = ensureAudio();
  const my = ++loadSeq;
  if (!id) {
    el.pause();
    set({ track: null, playing: false, position: 0 });
    return;
  }
  const t = tracksById().get(id) ?? null;
  if (!t) return skipOver(id, autoplay, chain);
  set({ track: t, error: null, position: startSec });
  try {
    const file = await fileFor(t);
    if (my !== loadSeq) return;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(file);
    el.src = objectUrl;
    if (startSec) el.currentTime = startSec;
    if (autoplay) openPlay(t, startSec);
    updateMediaSession(t);
    saveResume();
    if (chain) reportMissing(chain);
    if (autoplay) {
      ensureGraph();
      await ctx?.resume();
      if (my !== loadSeq) return;
      await el.play();
    }
  } catch (e) {
    if (my !== loadSeq) return; // a newer load took over: only its outcome counts
    if (isMissingFile(e)) return skipOver(id, autoplay, chain, t.title);
    if (e instanceof DOMException && e.name === 'AbortError') return; // play() cut short by a pause: not an error
    set({ error: e instanceof Error ? e.message : String(e), playing: false });
  }
}

/* RL-3 / I4: a missing song is skipped (it goes to Skipped, never Removed) and playback continues. The note is shown
 * once per song per List; several in one go give one note. */
type SkipChain = { tried: Set<string>; titles: string[] };
const noted = new Set<string>();
let notedList = '';
const listKey = (q: QueueState) => `${q.label}\u0000${q.source.length}\u0000${q.source[0] ?? ''}`;
function reportMissing(chain: SkipChain) {
  if (!chain.titles.length) return;
  notify(chain.titles.length === 1 ? `${chain.titles[0]} couldn't be found, skipped` : `${chain.titles.length} songs couldn't be found, skipped`);
  chain.titles.length = 0;
}
async function skipOver(id: string, autoplay: boolean, chain: SkipChain = { tried: new Set(), titles: [] }, title?: string): Promise<void> {
  const q0 = state.queue;
  if (listKey(q0) !== notedList) (noted.clear(), (notedList = listKey(q0)));
  if (!noted.has(id)) {
    noted.add(id);
    chain.titles.push(title ?? tracksById().get(id)?.title ?? 'A song');
  }
  chain.tried.add(id);
  const q = skipMissing(q0, id);
  set({ queue: q });
  const stuck = !q.current || q.ended || chain.tried.has(q.current);
  if (stuck) {
    audio?.pause();
    set({ playing: false });
    if (q.current && chain.tried.has(q.current) && !q.ended) notify('None of these songs can be found. Link the folder again.');
    else reportMissing(chain);
    return;
  }
  await load(q.current, autoplay, 0, chain);
}

/** Close the listening-log row; a failing database write must never stop the music from moving on. */
async function closeSafely(reason: EndReason) {
  try {
    await closePlay(reason);
  } catch {
    // the row is lost; the queue still advances
  }
}

async function advance(auto: boolean, reason?: EndReason) {
  // An 'ended'/'error' event is about the song that was playing: if the queue moved on while the log row was being
  // written (Next, Previous, a jump at the same moment), it must not move a second time.
  const seq = auto || reason === 'error' ? loadSeq : null;
  await closeSafely(reason ?? (auto ? 'completed' : 'next'));
  if (seq !== null && seq !== loadSeq) return;
  const before = state.queue;
  const q = next(before, auto);
  set({ queue: q });
  if (q.ended) {
    // RP-6: the end of the list keeps the song on the bar, paused at its end; Play starts the List again.
    audio?.pause();
    set({ playing: false });
    return;
  }
  if (q === before) {
    if (auto && q.repeat === 'one' && q.current) {
      audio!.currentTime = 0;
      const t = state.track;
      if (t) openPlay(t, 0);
      await audio!.play().catch(() => {});
    }
    return;
  }
  await load(q.current, true);
}

/**
 * Start whatever the queue says is Now after `make` (a new List, a jump, Play again). `make` runs AFTER the log row
 * is closed, on the queue as it is then: a queue computed before that await could be stale by the time it is written
 * (a song that ended meanwhile already moved the queue), and writing it back would undo that move.
 */
async function startCurrent(make: (q: QueueState) => QueueState, source: SourceKind): Promise<QueueState | null> {
  ensureAudio();
  ensureGraph(); // inside the click: an AudioContext created here is allowed to start
  await closeSafely('picked-other');
  const before = state.queue;
  const q = make(before);
  if (q === before || !q.current) return null;
  set({ queue: q, source });
  await load(q.current, true);
  return q;
}

export type ListOpts = { label?: string; origin?: ListOrigin };
/** Everything Undo needs to put playback back exactly (M8 chat). */
export type PlayerSnapshot = { queue: QueueState; position: number; playing: boolean; source: SourceKind };

export const player = {
  /**
   * A tap on song `index` of a list on screen. Returns 'queued' when D4 applies (the only song of a one-song search
   * result while another song plays: it goes first in Added by you instead of cutting the playing song).
   */
  async playList(ids: string[], index: number, source: SourceKind, opts: ListOpts = {}): Promise<'played' | 'queued'> {
    const o = { ...opts, playing: state.playing };
    if (isQueueTap(state.queue, ids, o)) {
      set({ queue: playFrom(state.queue, ids, index, undefined, o) });
      return 'queued';
    }
    await startCurrent((q) => playFrom(q, ids, index, undefined, o), source);
    return 'played';
  },
  /** The Play pill (`shuffle` false: from the top) or the Shuffle pill (true: a random song first). */
  async playAll(ids: string[], shuffle: boolean, source: SourceKind, opts: ListOpts = {}) {
    if (!ids.length) return;
    const salt = Math.floor(Math.random() * 1e6);
    await startCurrent((q) => playAll(q, ids, { ...opts, shuffle }, (q.seed + 1 + salt) >>> 0), source);
  },
  /** D1-C "Update the mix": the shown songs become the List; Now, Played and the round are kept. Returns the queue
   * before, for Undo. */
  updateMix(ids: string[], opts: ListOpts): QueueState {
    const before = state.queue;
    set({ queue: updateMix(before, ids, opts) });
    return before;
  },
  /**
   * M5 song radio: append songs to the end of the playing List (and of Left), only while the List is still the one
   * named `label` (the user may have started something else since). Never touches Now, Added by you or Left's order.
   * Returns false when the List has changed (the radio should stop).
   */
  extendList(ids: string[], label: string): boolean {
    const q = state.queue;
    if (q.label !== label || q.origin !== 'radio') return false;
    set({ queue: extendList(q, ids) });
    return true;
  },
  /** M8 chat: everything after the playing song becomes `ids` (a new List named `label`); the song keeps playing. */
  replaceUpcoming(ids: string[], opts: ListOpts): boolean {
    const q = state.queue;
    const n = replaceUpcoming(q, ids, opts);
    if (n === q) return false;
    set({ queue: n, source: 'chat' });
    return true;
  },
  /** Undo "Update the mix" (only while the same song is still Now). */
  undoMix(before: QueueState) {
    if (state.queue.current === before.current) set({ queue: { ...before, history: state.queue.history } });
  },
  /** M8 chat Undo: the queue, song, position and play/pause state as they are now (put back with `restore`). */
  snapshot(): PlayerSnapshot {
    return { queue: state.queue, position: audio && state.track ? audio.currentTime || state.position : state.position, playing: state.playing, source: state.source };
  },
  /**
   * M8 chat Undo: put back a `snapshot()` exactly (the queue as it was, every list in it, the song, its position and
   * play/pause). The same song only seeks; another song is loaded again at the saved position.
   */
  async restore(s: PlayerSnapshot): Promise<void> {
    if (demo) return;
    if (state.queue.current === s.queue.current && state.track && audio) {
      set({ queue: s.queue, source: s.source });
      player.seek(s.position);
      set({ position: s.position });
      if (s.playing === audio.paused) await player.toggle();
      return;
    }
    await closeSafely('picked-other');
    // Paused before: a new src does not fire 'pause' on a playing element, so stop it and say so here.
    if (!s.playing) audio?.pause();
    set({ queue: s.queue, source: s.source, ...(s.playing ? {} : { playing: false }) });
    await load(s.queue.current, s.playing, s.position);
  },
  async toggle() {
    if (demo) return demoToggle();
    const el = ensureAudio();
    if (state.queue.ended) {
      // RP-6: Play after the end starts the List again (Added by you first).
      await startCurrent((q) => (q.ended ? playAgain(q) : q), state.source);
      return;
    }
    if (!state.track) return;
    ensureGraph();
    await ctx?.resume();
    // A song restored after a reload whose file was not readable without a prompt has no source yet (restoreResume):
    // load it here, inside the tap (a folder may ask for permission again; a lost one says "Open the folder again").
    if (el.paused && !el.src && state.queue.current) return load(state.queue.current, true, state.position);
    if (el.paused) {
      if (!tracker) openPlay(state.track, el.currentTime);
      await el.play().catch((e: unknown) => set({ error: String(e) }));
    } else el.pause();
  },
  next: () => (demo ? Promise.resolve() : advance(false, 'next')),
  async prev() {
    if (demo) return void set({ position: 0 });
    const pos = audio?.currentTime ?? 0;
    if (previous(state.queue, pos).restart) {
      if (audio) audio.currentTime = 0;
      return;
    }
    await closeSafely('prev');
    // Recomputed after the await, on the queue as it is now (see startCurrent).
    const before = state.queue;
    const { state: q, restart } = previous(before, pos);
    if (restart || q === before) return;
    set({ queue: q });
    await load(q.current, true);
  },
  seek(sec: number) {
    if (demo) return void (Number.isFinite(sec) && set({ position: Math.max(0, Math.min(sec, state.duration)), playing: sec < state.duration && state.playing }));
    if (audio && Number.isFinite(sec)) audio.currentTime = Math.max(0, Math.min(sec, audio.duration || sec));
  },
  setVolume(v: number) {
    const vol = Math.max(0, Math.min(1, v));
    // Moving the volume unmutes (the slider shows 0 while muted).
    set({ volume: vol, muted: false });
    applyGain();
    localStorage.setItem('clearsky-music-jukebox-volume', String(vol));
  },
  /** Mute or unmute; the volume setting is kept. */
  setMuted(m: boolean) {
    if (m === state.muted) return;
    set({ muted: m });
    applyGain();
  },
  shuffle: (on: boolean) => set({ queue: setShuffle(state.queue, on) }),
  repeat: (mode: RepeatMode) => set({ queue: setRepeat(state.queue, mode) }),
  addUpNext: (ids: string[], playNext: boolean) => set({ queue: addUpNext(state.queue, ids, playNext) }),
  /** What plays next (the bar's fan): the card's rows, then the next round under Repeat all (I4). */
  upcoming: (limit?: number) => comingUp(state.queue, limit),
  removeUpcoming: (k: number) => set({ queue: removeUpcoming(state.queue, k) }),
  removeFromNextRound: (i: number) => set({ queue: removeFromNextRound(state.queue, i) }),
  bringBack: (ids?: string[]) => set({ queue: bringBack(state.queue, ids) }),
  promoteUpcoming: (k: number) => set({ queue: promoteUpcoming(state.queue, k) }),
  /** Clear Added by you; returns what was cleared (for Undo: `addUpNext(ids, true)`). */
  clearUpNext: (): string[] => {
    const ids = state.queue.upNext;
    set({ queue: clearUpNext(state.queue) });
    return ids;
  },
  unskip: (ids: string[]) => set({ queue: unskip(state.queue, ids) }),
  /** Undo for Clear / removing an Added row: put Added by you back as it was. */
  restoreUpNext: (ids: string[]) => set({ queue: { ...state.queue, upNext: [...ids] } }),
  /** Play the k-th upcoming row now (a tap in the queue). Returns the Left songs it jumped over (for Undo). */
  async jumpTo(k: number): Promise<string[]> {
    const target = queueRows(state.queue)[k];
    if (!target) return [];
    let skipped: string[] = [];
    // The row is found again by what it is, on the queue as it is after the await (it may have moved by then).
    await startCurrent((before) => {
      const rows = queueRows(before);
      let at = rows.findIndex((r) => r.kind === target.kind && r.id === target.id && r.i === target.i);
      if (at < 0) at = rows.findIndex((r) => r.kind === target.kind && r.id === target.id);
      if (at < 0) return before;
      const q = jumpToUpcoming(before, at);
      skipped = q.skipped.filter((x) => !before.skipped.includes(x));
      return q;
    }, 'queue');
    return skipped;
  },
};

// ---------- demo clock (picker boards only) ----------
/**
 * M9 WP4 boards: a stub song "plays" on a silent timer, so the section designs can be reviewed without audio or a
 * music-folder permission. Never started by the app itself: only the picker's demo tools call it. While it runs the
 * real <audio> is paused and its events are ignored; nothing about it is saved; stop() puts the player back as it was.
 */
let demo: { timer: ReturnType<typeof setInterval>; before: Pick<PlayerState, 'track' | 'position' | 'duration' | 'playing'> } | null = null;
function dropDemo() {
  if (!demo) return;
  clearInterval(demo.timer);
  demo = null;
}
function demoToggle() {
  if (state.position >= state.duration) set({ position: 0, playing: true });
  else set({ playing: !state.playing });
}
export const demoClock = {
  active: () => demo !== null,
  start(t: Track, durationSec: number, at = 0) {
    const before = demo?.before ?? { track: state.track, position: audio?.currentTime ?? state.position, duration: state.duration, playing: false };
    if (demo) clearInterval(demo.timer);
    if (audio && !audio.paused) audio.pause();
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      if (!state.playing) return;
      const p = state.position + dt;
      set(p >= state.duration ? { position: state.duration, playing: false } : { position: p });
    }, 250);
    demo = { timer, before };
    set({ track: t, duration: durationSec, position: at, playing: true });
  },
  stop() {
    if (!demo) return;
    clearInterval(demo.timer);
    const b = demo.before;
    demo = null;
    set(b);
  },
};

// ---------- media session ----------
function updateMediaSession(t: Track) {
  if (!('mediaSession' in navigator)) return;
  const setMeta = (art?: string) => {
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: [t.artist, ...t.featuring].join(', '), album: t.album ?? '', artwork: art ? [{ src: art, sizes: '512x512' }] : [] });
  };
  setMeta();
  if (t.coverId) void coverUrl(t.coverId).then((u) => u && state.track === t && setMeta(u));
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => void player.toggle());
  ms.setActionHandler('pause', () => void player.toggle());
  ms.setActionHandler('nexttrack', () => void player.next());
  ms.setActionHandler('previoustrack', () => void player.prev());
  ms.setActionHandler('seekto', (d) => d.seekTime !== undefined && player.seek(d.seekTime));
  ms.setActionHandler('seekbackward', (d) => player.seek((audio?.currentTime ?? 0) - (d.seekOffset ?? 10)));
  ms.setActionHandler('seekforward', (d) => player.seek((audio?.currentTime ?? 0) + (d.seekOffset ?? 10)));
}
function updatePositionState() {
  if (!audio || !('mediaSession' in navigator) || !Number.isFinite(audio.duration)) return;
  try {
    navigator.mediaSession.setPositionState({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: audio.playbackRate });
  } catch {
    // position briefly beyond duration while seeking
  }
}

// ---------- resume ----------
type Resume = { queue: QueueState; position: number; source: SourceKind };
let saveTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveResume, 120);
}
function saveResume() {
  clearTimeout(saveTimer);
  if (demo) return; // the demo clock's stub song and position are never saved
  // While paused (or before a restored file loads) the element may not know the position yet: use the store's.
  const position = audio && !audio.paused ? audio.currentTime : state.position;
  void libraryDb().then((d) => d.put('meta', { queue: state.queue, position, source: state.source } satisfies Resume, 'resume'));
}
/**
 * Restore the last track, queue and position, PAUSED (no autoplay without a click). An old saved queue is migrated.
 * RL-2 / I3: when Now's song is gone, everything else is restored and Now becomes the next playable song at 0:00.
 */
export async function restoreResume(): Promise<void> {
  const v = Number(localStorage.getItem('clearsky-music-jukebox-volume'));
  if (v >= 0 && v <= 1 && localStorage.getItem('clearsky-music-jukebox-volume') !== null) set({ volume: v });
  // The library loads first (seconds on a big one): a song started meanwhile wins over the saved queue.
  const seq = loadSeq;
  const q0 = state.queue;
  const r = (await (await libraryDb()).get('meta', 'resume')) as { queue?: unknown; position?: unknown } | undefined;
  if (!r || loadSeq !== seq || state.queue !== q0) return;
  let q = migrateQueue(r.queue);
  let position = typeof r.position === 'number' && Number.isFinite(r.position) ? r.position : 0;
  const byId = tracksById();
  if (!q.current) {
    if (q.upNext.length) set({ queue: q });
    return;
  }
  if (!byId.has(q.current)) {
    const tried = new Set<string>();
    let gone = 0;
    while (q.current && !byId.has(q.current) && !tried.has(q.current) && !q.ended) {
      tried.add(q.current);
      gone++;
      q = skipMissing(q, q.current);
    }
    position = 0;
    if (gone) notify(gone === 1 ? `The last song couldn't be found, skipped` : `${gone} songs couldn't be found, skipped`);
  }
  const t = q.current ? byId.get(q.current) : undefined;
  if (!t) {
    set({ queue: q });
    return;
  }
  if (demo) {
    // The picker's demo clock holds the bar: restore under it; stop() brings this song back.
    set({ queue: q, source: 'resume' });
    demo.before = { track: t, position, duration: 0, playing: false };
  } else set({ queue: q, source: 'resume', track: t, position });
  const el = ensureAudio();
  // Load the file only if it is reachable without a prompt (session files or a granted folder).
  const folder = libraryStore.get().folders.find((f) => f.id === t.folderId);
  if (sessionFiles.get(t.folderId)?.has(t.fileKey) || folder?.access === 'granted') {
    try {
      const file = await fileFor(t);
      if (loadSeq !== seq) return; // a song was started while the file was read
      objectUrl = URL.createObjectURL(file);
      el.src = objectUrl;
      el.currentTime = position;
    } catch (e) {
      // A deleted file: skip to the next playable song, still paused. Otherwise the play button tries again (and may ask).
      if (isMissingFile(e)) await skipOver(trackId(t), false, undefined, t.title);
    }
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    saveResume();
    if (tracker) void libraryDb().then((d) => d.put('meta', tracker!.checkpoint(Date.now()), 'currentPlay'));
  });
  window.setInterval(() => state.playing && saveResume(), 5000);
}

// ---------- keyboard ----------
export function handlePlayerKey(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return false;
  // A focused button/link/row handles Space and Enter itself (activating it must not also toggle playback).
  if (e.code === 'Space' && el?.closest('button, a, [role="button"], [role="tab"], [role="option"], [role="menuitem"], [role="radio"], [role="switch"]')) return false;
  if (e.code === 'Space') void player.toggle();
  else if (e.key === 'ArrowRight' && e.shiftKey) void player.next();
  else if (e.key === 'ArrowLeft' && e.shiftKey) void player.prev();
  else if (e.key === 'ArrowRight') player.seek((demo ? state.position : (audio?.currentTime ?? 0)) + 5);
  else if (e.key === 'ArrowLeft') player.seek((demo ? state.position : (audio?.currentTime ?? 0)) - 5);
  else return false;
  e.preventDefault();
  return true;
}

// Measured probe for the Playwright checks (offline render, touches nothing live).
if (typeof window !== 'undefined') {
  const w = window as unknown as { __jukeboxFxProbe?: typeof probeFx; __jukeboxPitchProbe?: typeof probePitch };
  w.__jukeboxFxProbe = probeFx;
  w.__jukeboxPitchProbe = probePitch;
}
