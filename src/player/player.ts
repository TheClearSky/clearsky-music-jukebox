import { useSyncExternalStore } from 'react';
import { createFx, probeFx, probePitch, type Fx } from './fx';
import { sound } from './sound';
import { audioLog } from './audioLog';
import { createClockWatch, createRateOwner, type RateOwner } from './rate';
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

/* ---------- speed: one owner, checked (M14 item 4) ---------- */
/** The ONLY writer of the element's playbackRate / defaultPlaybackRate / preservesPitch (rate.ts explains why). */
const rateOwner: RateOwner = createRateOwner({ el: () => audio, sound: () => sound.get(), log: (e, d) => audioLog.add(e, d) });
/** How fast the song really moves vs the wall clock (catches a browser that plays an element fast on its own). */
const clockWatch = createClockWatch();
/** Per file: how often the clock watch already reloaded it in place (at most once; never a loop). */
let clockReloads = 0;
/** Steady = nothing that legitimately breaks the media clock happened since the last sample. */
let clockSteady = false;
let lastInput: { type: string; t: number } = { type: 'none', t: 0 };
let lastSound = sound.get();
let lastCheck = 0;

/** Sound settings changed: the chain (if built) and the speed owner follow; a speed change is logged with its cause. */
sound.subscribe(() => {
  const s = sound.get();
  fx?.apply(s);
  if (s.speed !== lastSound.speed || s.keepPitch !== lastSound.keepPitch || s.on !== lastSound.on) {
    const recent = performance.now() - lastInput.t < 1500 ? lastInput.type : 'no recent input';
    audioLog.add('speed setting changed', { from: lastSound.on ? lastSound.speed : 1, to: s.on ? s.speed : 1, keepPitch: s.keepPitch, on: s.on, preset: s.preset, input: recent });
  }
  lastSound = s;
  rateOwner.apply('settings');
  clockSteady = false;
});

/** The page-wide checks: the rate invariant, the AudioContext, the clock. `why` goes into the log. */
function checkAudio(why: string) {
  if (!audio || demo) return;
  lastCheck = performance.now();
  rateOwner.check(why);
  if (ctx) {
    const c = ctx as AudioContext & { outputLatency?: number };
    if (ctx.sampleRate !== ctxInfo.sampleRate) {
      // The spec says a context's rate never changes; if a browser ever does it, the log must show it.
      audioLog.add('AudioContext sample rate changed', { from: ctxInfo.sampleRate, to: ctx.sampleRate, why });
      ctxInfo.sampleRate = ctx.sampleRate;
    }
    const out = typeof c.outputLatency === 'number' ? c.outputLatency : null;
    // (0 = not known yet: the first real figure arrives once the output runs; that is not a change.)
    if (out !== null && ctxInfo.outputLatency && out > 0 && Math.abs(out - ctxInfo.outputLatency) > 0.02) {
      // A Bluetooth connect / disconnect or a call moves the output latency a lot: a sign the audio route changed.
      audioLog.add('output latency changed (audio route?)', { fromMs: ctxInfo.outputLatency * 1000, toMs: out * 1000, why });
    }
    if (out !== null) ctxInfo.outputLatency = out;
    if (!audio.paused && ctx.state !== 'running' && ctx.state !== 'closed' && document.visibilityState === 'visible') {
      audioLog.add('AudioContext not running while the song plays: resume', { state: ctx.state, why });
      void ctx.resume().catch((e: unknown) => audioLog.add('AudioContext resume refused', { error: e instanceof Error ? e.name : String(e) }));
    }
  }
}
const ctxInfo: { sampleRate: number; outputLatency: number | null } = { sampleRate: 0, outputLatency: null };

/** Feed the clock watch and act on what it finds. */
function watchClock() {
  if (!audio || demo) return;
  const el = audio;
  const steady = clockSteady && !el.paused && !el.seeking && el.readyState >= 3;
  const v = clockWatch.feed({ wall: performance.now(), media: el.currentTime, ctx: ctx ? ctx.currentTime : null, rate: el.playbackRate, steady });
  clockSteady = !el.paused && !el.seeking;
  if (!v) return;
  if (v.kind === 'ok') {
    if (v.run === 1) audioLog.add('clock ok', { media: v.media, ctx: v.ctx, rate: v.rate });
    return;
  }
  audioLog.add(`clock ${v.kind}`, { media: v.media, ctx: v.ctx, rate: v.rate, spanMs: v.spanMs, run: v.run, ctxState: ctx?.state ?? null, ctxRate: ctx?.sampleRate ?? null, hidden: document.hidden });
  if (v.kind === 'fast') {
    // 1st window: make sure the element's own values are right. 2nd in a row: the browser's pipeline plays the file
    // too fast by itself: load the same file again at the same spot (Chrome then redoes its sample-rate handshake).
    rateOwner.check('clock fast');
    if (v.run >= 2 && clockReloads < 1) {
      clockReloads++;
      reloadInPlace('clock fast');
    }
  } else if (v.kind === 'ctx-slow') checkAudio('clock ctx-slow');
}

/** Load the same file again at the same position (and keep playing): a fresh pipeline for the element. */
function reloadInPlace(why: string) {
  const el = audio;
  if (!el || !objectUrl) return;
  const at = el.currentTime, wasPlaying = !el.paused;
  audioLog.add('reload in place', { why, at, wasPlaying });
  clockWatch.reset();
  clockSteady = false;
  el.src = objectUrl;
  el.currentTime = at;
  rateOwner.apply('reload');
  if (wasPlaying) void el.play().catch((e: unknown) => audioLog.add('play after reload refused', { error: e instanceof Error ? e.name : String(e) }));
}

/** A new file went into the element: the clock starts over and the speed is written again. */
function newFile() {
  clockWatch.reset();
  clockSteady = false;
  clockReloads = 0;
  rateOwner.apply('new file');
}

function ensureAudio(): HTMLAudioElement {
  if (audio) return audio;
  audio = new Audio();
  audio.preload = 'auto';
  rateOwner.apply('new element');
  audio.addEventListener('timeupdate', () => {
    if (demo) return;
    set({ position: audio!.currentTime });
    tracker?.position(audio!.currentTime * 1000);
    watchClock();
    if (performance.now() - lastCheck > 1000) checkAudio('playing');
  });
  audio.addEventListener('durationchange', () => {
    if (demo) return;
    set({ duration: Number.isFinite(audio!.duration) ? audio!.duration : 0 });
    updatePositionState();
  });
  audio.addEventListener('loadedmetadata', () => checkAudio('loadedmetadata'));
  audio.addEventListener('play', () => {
    audioLog.add('element play', { ctx: ctx?.state ?? null });
    checkAudio('play');
  });
  audio.addEventListener('playing', () => {
    audioLog.add('element playing');
    if (demo) return;
    tracker?.playing(Date.now());
    set({ playing: true });
    setPlaybackState('playing');
    updatePositionState();
  });
  audio.addEventListener('pause', () => {
    audioLog.add('element pause', { ended: audio!.ended, hidden: document.hidden });
    clockSteady = false;
    tracker?.paused(Date.now(), !audio!.ended);
    if (demo) return;
    set({ playing: false });
    setPlaybackState('paused');
    updatePositionState();
  });
  audio.addEventListener('waiting', () => {
    audioLog.add('element waiting');
    clockSteady = false;
    tracker?.paused(Date.now(), false);
  });
  for (const ev of ['stalled', 'emptied'] as const) audio.addEventListener(ev, () => audioLog.add(`element ${ev}`));
  audio.addEventListener('seeking', () => (clockSteady = false));
  audio.addEventListener('seeked', () => {
    clockSteady = false;
    tracker?.seeked(Date.now(), audio!.currentTime * 1000);
    if (!audio!.paused) tracker?.playing(Date.now());
    updatePositionState();
  });
  audio.addEventListener('ratechange', () => {
    clockSteady = false;
    tracker?.rateChanged(Date.now(), audio!.playbackRate);
    // A rate the settings did not ask for (any other writer, or the browser) is put back here and logged.
    checkAudio('ratechange');
    updatePositionState();
  });
  audio.addEventListener('ended', () => {
    audioLog.add('element ended');
    void advance(true);
  });
  audio.addEventListener('error', () => {
    audioLog.add('element error', { code: audio!.error?.code ?? null });
    set({ error: 'This file could not be played here.' });
    void advance(false, 'error'); // not `auto`: Repeat one must not replay a file that can't play
  });
  document.addEventListener('visibilitychange', () => tracker?.visibility(Date.now(), document.hidden));
  watchPage();
  return audio;
}

/** Page lifecycle + output devices: logged, and each one re-checks the invariant (a phone lock, a Bluetooth switch). */
let pageWatched = false;
function watchPage() {
  if (pageWatched || typeof window === 'undefined' || typeof document === 'undefined') return;
  pageWatched = true;
  const on = (target: EventTarget | undefined, ev: string, fn: () => void, capture = false) => target?.addEventListener?.(ev, fn, capture);
  on(document, 'visibilitychange', () => {
    audioLog.add(`page ${document.visibilityState}`, { playing: !!audio && !audio.paused, ctx: ctx?.state ?? null });
    clockSteady = false;
    checkAudio('visibility');
  });
  on(window, 'pagehide', () => audioLog.add('pagehide'));
  on(window, 'pageshow', () => (audioLog.add('pageshow'), checkAudio('pageshow')));
  on(document, 'freeze', () => audioLog.add('page frozen'));
  on(document, 'resume', () => (audioLog.add('page resumed'), (clockSteady = false), checkAudio('resume')));
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  on(md, 'devicechange', () => (audioLog.add('output devices changed'), (clockSteady = false), checkAudio('devicechange')));
  // Which kind of input came last (a touch right before a speed change says "a finger moved the control").
  for (const ev of ['pointerdown', 'keydown'] as const) on(window, ev, (e?: Event) => void (lastInput = { type: ev === 'keydown' ? 'key' : ((e as PointerEvent | undefined)?.pointerType ?? 'pointer'), t: performance.now() }), true);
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
    const c = ctx as AudioContext & { outputLatency?: number };
    ctxInfo.sampleRate = ctx.sampleRate;
    ctxInfo.outputLatency = typeof c.outputLatency === 'number' ? c.outputLatency : null;
    audioLog.add('AudioContext created', { sampleRate: ctx.sampleRate, baseLatencyMs: (ctx.baseLatency ?? 0) * 1000, state: ctx.state });
    // M12 WP3: the element plays INTO this context, so a context the browser suspended in the background (iOS Safari's
    // "interrupted" on a lock or a call) leaves a "playing" song silent. Coming back while the song plays: resume it.
    const wake = () => {
      if (document.visibilityState === 'visible' && ctx && ctx.state !== 'running' && ctx.state !== 'closed' && audio && !audio.paused) {
        audioLog.add('AudioContext resume on return', { state: ctx.state });
        void ctx.resume().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    ctx.addEventListener('statechange', () => {
      audioLog.add('AudioContext state', { state: ctx?.state ?? null, playing: !!audio && !audio.paused, hidden: document.hidden });
      clockSteady = false;
      wake();
    });
    const src = ctx.createMediaElementSource(audio);
    gain = ctx.createGain();
    gain.gain.value = heard();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    // EQ / filters / effects sit between the song and the volume (fx.ts); flat = transparent. The speed is not fx's:
    // rateOwner writes it (and the sound subscription above re-applies both).
    fx = createFx(ctx);
    fx.apply(sound.get());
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
  } catch (e) {
    // Web Audio unavailable: play straight through the element (no stage reactivity). The speed still applies: the
    // rate owner writes the element whether or not a graph exists.
    audioLog.add('Web Audio unavailable', { error: e instanceof Error ? e.name : String(e) });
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
    newFile();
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
  /**
   * M14 item 2: exactly "play" (a phone's lock-screen / notification Play, a headset button). Already playing: it only
   * makes sure the AudioContext runs (a "playing" song in a suspended context is silent); it never pauses.
   */
  async play() {
    if (demo) return void (!state.playing && demoToggle());
    if (audio && !audio.paused) {
      if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') await ctx.resume().catch(() => {});
      return;
    }
    await player.toggle();
  },
  /** Exactly "pause": already paused does nothing (never starts the song). */
  pause() {
    if (demo) return void (state.playing && demoToggle());
    if (audio && !audio.paused) audio.pause();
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
/**
 * The phone's lock screen / media notification and hardware media keys. M14 item 2 (2026-12-18: "Register phone
 * controls, keep alive even on lock screen"): Play and Pause are EXACT (both used to call toggle(), so a lock-screen
 * Play pressed while the song played paused it). Each action is logged.
 *
 * Background on Android (researched 2026-12-18, Chromium source): an <audio> element routed into Web Audio
 * (createMediaElementSource) is still a normal media player to Chrome. WebMediaPlayerImpl reports it playing with
 * audio (DidPlay with a content type from its duration, so a song is "persistent" and gets the media notification) and
 * ShouldPausePlaybackWhenHidden() keeps an audio-only player whose audio "is being captured" (by Web Audio) playing in
 * the background. So solo playback needs no anchor element (the guest needs one only because a MediaStream player is
 * "one-shot"; see together/guestMedia.ts). The element's own volume stays 1 (volume lives on the GainNode), so Chrome
 * never sees it as "always muted" (which would drop the notification) nor pauses it as muted background audio.
 */
const ms = () => (typeof navigator !== 'undefined' && 'mediaSession' in navigator ? navigator.mediaSession : null);
function mediaAction(action: string, run: () => unknown) {
  return () => {
    audioLog.add('media session action', { action, playing: !!audio && !audio.paused });
    void run();
  };
}
function updateMediaSession(t: Track) {
  const session = ms();
  if (!session) return;
  const setMeta = (art?: string) => {
    session.metadata = new MediaMetadata({ title: t.title, artist: [t.artist, ...t.featuring].join(', '), album: t.album ?? '', artwork: art ? [{ src: art, sizes: '512x512' }] : [] });
  };
  setMeta();
  if (t.coverId) void coverUrl(t.coverId).then((u) => u && state.track === t && setMeta(u));
  const handle = (a: MediaSessionAction, h: MediaSessionActionHandler | null) => {
    try {
      session.setActionHandler(a, h);
    } catch {
      // an action this browser does not know
    }
  };
  handle('play', mediaAction('play', () => player.play()));
  handle('pause', mediaAction('pause', () => player.pause()));
  handle('stop', mediaAction('stop', () => player.pause()));
  handle('nexttrack', mediaAction('next', () => player.next()));
  handle('previoustrack', mediaAction('previous', () => player.prev()));
  handle('seekto', (d) => {
    audioLog.add('media session action', { action: 'seekto', seekTime: d.seekTime ?? null });
    if (d.seekTime !== undefined) player.seek(d.seekTime);
  });
  handle('seekbackward', (d) => {
    audioLog.add('media session action', { action: 'seekbackward' });
    player.seek((audio?.currentTime ?? 0) - (d.seekOffset ?? 10));
  });
  handle('seekforward', (d) => {
    audioLog.add('media session action', { action: 'seekforward' });
    player.seek((audio?.currentTime ?? 0) + (d.seekOffset ?? 10));
  });
  setPlaybackState(audio && !audio.paused ? 'playing' : 'paused');
  updatePositionState();
}
/** M12 WP3: say playing / paused explicitly (the phone's media controls and lock screen read it; with Web Audio in the
 *  chain the browser cannot always tell by itself). */
function setPlaybackState(v: MediaSessionPlaybackState) {
  const session = ms();
  if (!session) return;
  try {
    session.playbackState = v;
  } catch {
    // older browsers
  }
}
/** M12: Listen together borrowed the Media Session (the guest's controls); give it back to this player. */
export function restoreMediaSession() {
  if (!ms()) return;
  if (state.track) updateMediaSession(state.track);
  setPlaybackState(audio && !audio.paused ? 'playing' : state.track ? 'paused' : 'none');
}
/** The lock screen's progress bar: kept in step on play, pause, seek, rate and duration changes. */
function updatePositionState() {
  const session = ms();
  if (!audio || !session || !Number.isFinite(audio.duration) || !(audio.duration > 0)) return;
  try {
    session.setPositionState({ duration: audio.duration, position: Math.max(0, Math.min(audio.currentTime, audio.duration)), playbackRate: audio.playbackRate > 0 ? audio.playbackRate : 1 });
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
      newFile();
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
  // 2026-12-18: "Space for pause and play, next and previous arrows to switch tracks".
  // Space plays / pauses even when a button or row has focus (a clicked row kept focus and Space replayed it instead
  // of pausing); Enter still presses the focused button. preventDefault on keydown stops the button's own Space click.
  // Left / Right switch songs (Shift: seek 5 s), except where arrows already move something: a slider, tabs, radios,
  // a menu or a listbox keep their arrows.
  if (e.code === 'Space') {
    if (el?.closest('[role="slider"], [role="switch"], [role="checkbox"]')) return false;
    void player.toggle();
  } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    if (el?.closest('[role="slider"], [role="tablist"], [role="radiogroup"], [role="menu"], [role="menubar"], [role="listbox"]')) return false;
    const fwd = e.key === 'ArrowRight';
    if (e.shiftKey) player.seek((demo ? state.position : (audio?.currentTime ?? 0)) + (fwd ? 5 : -5));
    else void (fwd ? player.next() : player.prev());
  } else return false;
  e.preventDefault();
  return true;
}

// Measured probe for the Playwright checks (offline render, touches nothing live).
if (typeof window !== 'undefined') {
  const w = window as unknown as { __jukeboxFxProbe?: typeof probeFx; __jukeboxPitchProbe?: typeof probePitch };
  w.__jukeboxFxProbe = probeFx;
  w.__jukeboxPitchProbe = probePitch;
}
