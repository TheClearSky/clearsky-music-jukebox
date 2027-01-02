import { saveLocal } from '@/lib/keepStorage';
import { useSyncExternalStore } from 'react';
import { createFx, probeFx, probePitch, type Fx } from './fx';
import { createBlend, type Source } from './drop/blend';
import { createDeck, type Insert, type OpenDeck } from './drop/deck';
import type { SongLeave } from './drop/plan';
import { createFader, createSum, crosses, type StopAfter } from './joints';
import { prefs } from '@/prefs/prefs';
import { FLAT, PITCH_MAX, sound, type Sound } from './sound';
import { watchPlaying } from '@/analysis/heavy';
import { audioLog } from './audioLog';
import { createClockWatch, createRateOwner, rateTarget, type RateOwner } from './rate';
import { folderPermission } from '@theclearsky/easy-folder-management-ui';
import { logPlay } from '@/library/db';
import type { Track } from '@/library/model';
import { trackId } from '@/library/search';
import { coverUrl, keyOfCopy, libraryDb, libraryStore, sessionFiles } from '@/library/store';
import { addToRollup, deviceClass, localDay, PlayTracker, type EndReason, type PlayRow, type SourceKind } from './playLog';
import { listeningSession } from './session';
import { JOURNAL_KEY, journalCheckpoint, journalDone, journalEnded, journalKeys, playId, readJournal, rowsToRecover } from './playJournal';
import { oneTabAtATime, otherTabs, tabId, tabKey } from '@/lib/tab';
import {
  bindSessionPlayer, getOnRemote, getSessionGovernor, getSessionProvider, isSessionId, isSessionTrack, sessionSince, SessionUnplayable, sessionTrackId, setSessionKeys, viewTrack,
  type GovernorOp, type OwnerSound, type SessionMedia, type SessionTrack, type UnplayableWhy,
} from './sessionTrack';
import {
  addOutcome, addUpNext, clearQueue, clearUpNext, comingUp, emptyQueue, extendList, isQueueTap, mapIds, migrateQueue, moveSongs, next, playAgain, playAll, playFrom, playNow, previous, promote, removeSongs,
  reorderUpcoming, replaceUpcoming, setRepeat, setShuffle, skipMissing, undoEdit, updateMix, type ListOrigin, type QueueState, type RepeatMode, type Spot,
  upcoming, waitsInRound,
} from './queue';

/**
 * The player: one <audio> element routed through Web Audio (MediaElementSource -> Gain -> destination, with an
 * AnalyserNode tap for the M3 stage). Volume lives on the GainNode; `element.muted` is never used because it
 * silences the source node (watch-together lesson); the one exception is a silent start (below), which has no source
 * node yet. Media Session drives the lock screen and media keys.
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
  notice: { text: string; n: number; folderId?: string } | null;
  /** M13 WP-D: the loaded song is another device's (Listen together's session library), else null. */
  session: SessionTrack | null;
  /** M13 WP-D (Q1/Q3): the song owner's sound that plays now instead of this device's own (null = its own). */
  ownerSound: OwnerSound | null;
  /** M13 WP-D (T6): the session queue plays; this device's own queue is set aside until the session ends. */
  sessionMode: boolean;
  /** Not 0: this page plays without its own sound until somebody touches it (see `silentStart`); a new number = a new stream. */
  silent: number;
};

let state: PlayerState = { queue: emptyQueue(), track: null, playing: false, position: 0, duration: 0, volume: 0.8, muted: false, source: 'songs', error: null, notice: null, session: null, ownerSound: null, sessionMode: false, silent: 0 };
const listeners = new Set<() => void>();
/** When this device's own music was last playing (ms). */
let ownHeardAt = 0;
const set = (patch: Partial<PlayerState>) => {
  const before = state.queue;
  const was = state.playing && !state.sessionMode;
  state = { ...state, ...patch };
  if (was || (state.playing && !state.sessionMode)) ownHeardAt = Date.now();
  // RL-4 (spec I6): every queue change is saved when it happens, also while paused (not only on pagehide).
  if (patch.queue && patch.queue !== before) scheduleSave();
  for (const l of listeners) l();
};
let noticeN = 0;
/** A line for the listener (the app's toast). `folderId`: its folder needs a click to be readable (the toast offers it). */
const notify = (text: string, folderId?: string) => set({ notice: { text, n: ++noticeN, ...(folderId ? { folderId } : {}) } });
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
/** How to let go of `objectUrl` (a Blob URL is revoked; a session song's service-worker URL needs nothing). */
let revokeSrc: (() => void) | null = null;

/**
 * M13 WP-D (Q1/Q3, binding): the sound this device plays with NOW. A song from another device plays with its OWNER's
 * settings (EQ, filters, effects, pitch, speed), the same on every device; this device's own settings are left as they
 * are and come back when a song of its own plays again (or the session ends). Volume is never part of it.
 */
export const heardSound = (): Sound => state.ownerSound?.sound ?? sound.get();

/* ---------- joints: what other features ask of the player (joints.ts; the `player` functions of the same names) ---------- */
/** Delay that a filter adds after the element's clock, seconds. */
const addedDelay = createSum();
/** Half tones on top of the song's own pitch. */
const addedPitch = createSum();
/** The music's own two levels behind the volume: lower while somebody talks, and sleep's fade. */
const ducking = createFader(), nightly = createFader();
let deckInsert: Insert | null = null;
let songLeave: ((t: Track) => SongLeave | null) | null = null;
let keepApart: ((a: Track, b: Track) => boolean) | null = null;
/** Where each element was last sent: nothing from before that place is heard any more. `jumps`: how often the playing one was. */
const sentTo = new WeakMap<HTMLAudioElement, number>();
let jumps = 0;
const holders = new Set<string>(), forcers = new Set<string>();
let stopAt: StopAfter | null = null;
/** The chosen speaker ('' = the system's), the one that took the music, and the last try to change it. */
let sink = '', sinkNow = '', sinking: Promise<unknown> = Promise.resolve();
/** Web Audio did not work at the last try: the element plays by itself. */
let bare = false;
/** Who waits for the AudioContext (`whenSound`). */
const soundWaiters = new Set<(c: AudioContext) => void>();
function tellSound(c: AudioContext, cb: (c: AudioContext) => void) {
  try {
    cb(c);
  } catch (e) {
    audioLog.add('a feature failed at the first sound', { error: e instanceof Error ? e.name : String(e) });
  }
}
/** What the chain gets: the heard sound, with the extra pitch (also over effects that are switched off). */
function chainSound(): Sound {
  const s = heardSound(), add = addedPitch.total();
  if (!add) return s;
  const own = s.on ? s : FLAT;
  return { ...own, on: true, pitch: Math.max(-PITCH_MAX, Math.min(PITCH_MAX, own.pitch + add)) };
}
/** From the element's clock to the ear, seconds. */
function outputDelay(): number {
  const c = ctx as (AudioContext & { outputLatency?: number }) | null;
  return (c ? (Number(c.outputLatency) || 0) + (Number(c.baseLatency) || 0) : 0) + addedDelay.total();
}
type Speaker = { setSinkId?(id: string): Promise<void> };
/** The music goes to the chosen speaker; false when the browser or the device does not take it (the one before stays). */
function useSink(to: Speaker): Promise<boolean> {
  const id = sink;
  const tried = (async () => {
    try {
      if (to.setSinkId) await to.setSinkId(id);
      else if (id) throw new DOMException('no setSinkId', 'NotSupportedError');
      sinkNow = id;
      return true;
    } catch (e) {
      if (sink === id) sink = sinkNow; // (not asked for again with the next sound)
      audioLog.add('speaker refused', { error: e instanceof Error ? e.name : String(e) });
      return false;
    }
  })();
  sinking = tried;
  return tried;
}

/* ---------- speed: one owner, checked (M14 item 4) ---------- */
/** The ONLY writer of the element's playbackRate / defaultPlaybackRate / preservesPitch (rate.ts explains why). The
 *  owner's speed of a session song is composed through it too (rateTarget(heardSound())). */
const rateOwner: RateOwner = createRateOwner({ el: () => audio, sound: () => heardSound(), log: (e, d) => audioLog.add(e, d) });
/** The same for drop mode's second element (null while there is none in use). */
let spare: HTMLAudioElement | null = null;
const spareOwner: RateOwner = createRateOwner({ el: () => spare, sound: () => heardSound(), log: () => {} });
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
  fx?.apply(chainSound()); // while a session song plays, the owner's sound stays (the own change waits)
  leavePlain();
  if (s.speed !== lastSound.speed || s.keepPitch !== lastSound.keepPitch || s.on !== lastSound.on) {
    const recent = performance.now() - lastInput.t < 1500 ? lastInput.type : 'no recent input';
    audioLog.add('speed setting changed', { from: lastSound.on ? lastSound.speed : 1, to: s.on ? s.speed : 1, keepPitch: s.keepPitch, on: s.on, preset: s.preset, input: recent });
  }
  lastSound = s;
  rateOwner.apply('settings');
  spareOwner.apply('settings');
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

watchPlaying(() => state.playing);

/** The browser's own count of moments the sound was not ready in time (Chrome): a click or a gap. Into the log. */
let drops = 0;
function watchDrops() {
  const c = ctx as (AudioContext & { playbackStats?: { underrunEvents: number }; playoutStats?: { fallbackFramesEvents: number } }) | null;
  const n = c?.playbackStats?.underrunEvents ?? c?.playoutStats?.fallbackFramesEvents;
  if (typeof n !== 'number') return;
  if (n > drops) audioLog.add('sound dropped out', { times: n - drops, hidden: document.hidden, paused: audio?.paused ?? true });
  drops = n;
}

/** Feed the clock watch and act on what it finds. */
function watchClock() {
  if (!audio || demo) return;
  watchDrops();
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
  rateOwner.setMatch(1, 'new file');
  clockWatch.reset();
  clockSteady = false;
  clockReloads = 0;
  rateOwner.setNudge(1, 'new file'); // M13 WP-E: a sync nudge belongs to the song it corrected
  rateOwner.apply('new file');
}

/**
 * Silent start (2026-12-20: "when host page reloads, the guest clicking play doesnt start the song"). A page nobody has
 * touched since it loaded may not make sound, so a host that just reloaded could not start its song for its guests.
 * Browsers do let a MUTED <video> play (a song file is fine in one) and its captured stream still carries the song. So
 * while others listen to this page: a refused start moves to such an element, the guests get its stream, and the first
 * tap or key here brings the sound and the effects of this device back (the normal graph takes the element over).
 * The speed is kept; EQ and effects are missing until then.
 */
let othersListen = false;
let silentOut: MediaStream | null = null;
/** The session host: others hear this page. */
export function setOthersListen(on: boolean) {
  othersListen = on;
}
/** The song's sound while `state.silent` (a new one for every file). */
export const silentStream = () => silentOut;
const touched = () => typeof navigator === 'undefined' || navigator.userActivation?.hasBeenActive !== false;
/** No AudioContext may be made now: it would be stuck, and the element would belong to it for good. */
const untouchedHost = () => othersListen && !ctx && !touched();
const refused = (e: unknown) => e instanceof DOMException && e.name === 'NotAllowedError';

/** Start the element, with this page's sound if the browser lets it. */
async function begin(el: HTMLAudioElement, why: string) {
  if (!untouchedHost()) {
    ensureGraph();
    wakeContext(why);
    return el.play();
  }
  if (state.silent || el.muted) return el.play(); // (a silent start runs, or was just tried: never half of both)
  try {
    await el.play();
  } catch (e) {
    if (!refused(e) || el !== audio || !(await silentStart(el))) throw e;
    return;
  }
  // Allowed without a touch (the visitor often plays music here): then the graph may start too.
  ensureGraph(true);
  wakeContext(why);
}

async function silentStart(old: HTMLAudioElement): Promise<boolean> {
  if (typeof document === 'undefined' || !objectUrl) return false;
  const v = document.createElement('video') as HTMLVideoElement & { captureStream?: () => MediaStream };
  if (!v.captureStream) return false;
  const at = old.currentTime;
  audio = null;
  const el = ensureAudio(v);
  old.removeAttribute('src');
  el.muted = true;
  el.src = objectUrl;
  if (at) el.currentTime = at;
  rateOwner.apply('silent start');
  const cap = v.captureStream();
  const take = () => {
    const t = cap.getAudioTracks().filter((x) => x.readyState === 'live').at(-1);
    if (!t || el !== audio || !el.muted || silentOut?.getAudioTracks()[0] === t) return;
    silentOut = new MediaStream([t]);
    set({ silent: state.silent + 1 });
  };
  cap.addEventListener('addtrack', take);
  const heardHere = () => {
    if (!touched()) return;
    for (const ev of ['click', 'keydown', 'pointerup'] as const) window.removeEventListener(ev, heardHere, true);
    audioLog.add('silent start over: the page was touched');
    ensureGraph();
    wakeContext('first touch');
  };
  for (const ev of ['click', 'keydown', 'pointerup'] as const) window.addEventListener(ev, heardHere, true);
  audioLog.add('silent start', { at });
  await el.play();
  take();
  return true;
}

function ensureAudio(make?: HTMLVideoElement): HTMLAudioElement {
  if (audio) return audio;
  audio = newElement(make);
  rateOwner.apply('new element');
  watchPage();
  return audio;
}
/** An element with the player's listeners. They hear it only while it is the player's own (drop mode has a second one, a
 *  silent start changes it). */
function newElement(make?: HTMLVideoElement): HTMLAudioElement {
  const el = make ?? new Audio();
  el.preload = 'auto';
  const on = (ev: string, fn: () => void) => el.addEventListener(ev, () => el === audio && fn());
  on('timeupdate', () => {
    if (demo || switching()) return;
    set({ position: audio!.currentTime });
    tracker?.position(audio!.currentTime * 1000);
    watchClock();
    if (performance.now() - lastCheck > 1000) checkAudio('playing');
  });
  on('durationchange', () => {
    if (demo || switching()) return;
    // A new src first reports NaN: keep the length from the tags (set in load) until the file's own is known.
    set({ duration: Number.isFinite(audio!.duration) ? audio!.duration : tagDuration(state.track) });
    updatePositionState();
  });
  on('loadedmetadata', () => checkAudio('loadedmetadata'));
  on('play', () => {
    audioLog.add('element play', { ctx: ctx?.state ?? null });
    checkAudio('play');
  });
  on('playing', () => {
    audioLog.add('element playing');
    if (demo) return;
    failed.clear();
    tracker?.playing(Date.now());
    set({ playing: true });
    setPlaybackState('playing');
    updatePositionState();
  });
  on('pause', () => {
    audioLog.add('element pause', { ended: audio!.ended, hidden: document.hidden });
    clockSteady = false;
    if (blend.busy()) blend.cancel('paused');
    tracker?.paused(Date.now(), !audio!.ended);
    if (demo) return;
    // The end of an own song is no pause: the next one follows (`advance` says so when none does). Saying "paused" for
    // that moment let a session's music in between two own songs.
    if (audio!.ended && !governed()) return;
    set({ playing: false });
    // (between two songs of a session: a phone told "paused" takes the page's internet away, phoneAlive.ts)
    if (audio!.ended) songGap();
    setPlaybackState(playbackNow());
    updatePositionState();
  });
  on('waiting', () => {
    audioLog.add('element waiting');
    clockSteady = false;
    tracker?.paused(Date.now(), false);
  });
  for (const ev of ['stalled', 'emptied'] as const) on(ev, () => audioLog.add(`element ${ev}`));
  // (also while it is not the player's: the next song of a crossing is sent to its start)
  el.addEventListener('seeking', () => void sentTo.set(el, el.currentTime));
  el.addEventListener('emptied', () => void sentTo.delete(el));
  on('seeking', () => (jumps++, (clockSteady = false), blend.moved()));
  on('seeked', () => {
    clockSteady = false;
    tracker?.seeked(Date.now(), audio!.currentTime * 1000);
    if (!audio!.paused) tracker?.playing(Date.now());
    updatePositionState();
  });
  on('ratechange', () => {
    clockSteady = false;
    tracker?.rateChanged(Date.now(), audio!.playbackRate);
    // A rate the settings did not ask for (any other writer, or the browser) is put back here and logged.
    checkAudio('ratechange');
    updatePositionState();
  });
  on('ended', () => {
    audioLog.add('element ended');
    // M13 WP-E (P13): in a synced session the song change is the host's event; an element that ends early waits.
    if (governed()) return void closeSafely('completed');
    void advance(true);
  });
  on('error', () => {
    audioLog.add('element error', { code: audio!.error?.code ?? null });
    if (playPlain()) return;
    if (governed() && state.queue.current) {
      // M13 WP-E: this device can't play it; the session goes on without it (the sync engine stops asking for it).
      unplayableHere.add(state.queue.current);
      return void closeSafely('error');
    }
    songFailed(!audio!.paused);
  });
  return el;
}

/** A session song's view with the table of places did not play here: the file as it is, from the same place. */
function playPlain(): boolean {
  const t = state.session, el = audio;
  if (!t || !el || !getSessionProvider()?.plain?.(t.sid)) return false;
  const at = el.currentTime, on = !el.paused || state.playing, seq = loadSeq;
  void sourceFor(t).then(
    (src) => {
      if (seq !== loadSeq) return src.revoke();
      takeSource(el, src);
      el.currentTime = at;
      if (on) void el.play().catch(() => {});
    },
    () => seq === loadSeq && songFailed(on),
  );
  return true;
}

/** Songs in a row whose file could not be played (any sound clears it): a list of only such songs must come to a stop. */
const failed = new Set<string>();
/** The playing (or, `wanted` false, only waiting) song's file cannot be played here. */
function songFailed(wanted: boolean) {
  const id = state.queue.current;
  const title = state.track?.title ?? 'This song';
  set({ error: 'This file could not be played here.' });
  // Nobody pressed Play (a song restored after a reload, or paused): the next one must not start by itself.
  if (!wanted) return notify(`${title} can’t be played here`);
  if (id && failed.has(id)) {
    audio?.pause();
    set({ playing: false });
    return notify('None of these songs can be played here');
  }
  if (id) failed.add(id);
  notify(`${title} can’t be played here, skipped`);
  void advance(false, 'error'); // not `auto`: Repeat one must not replay a file that can't play
}

/** Page lifecycle + output devices: logged, and each one re-checks the invariant (a phone lock, a Bluetooth switch). */
let pageWatched = false;
function watchPage() {
  if (pageWatched || typeof window === 'undefined' || typeof document === 'undefined') return;
  pageWatched = true;
  const on = (target: EventTarget | undefined, ev: string, fn: () => void, capture = false) => target?.addEventListener?.(ev, fn, capture);
  on(document, 'visibilitychange', () => {
    tracker?.visibility(Date.now(), document.hidden);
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
  else if (audio) audio.volume = heard() * plain.night * plain.duck * plain.end;
}

/**
 * 2027-01-03 "how does youtube keep working with the screen off": its sound goes straight to the browser's player. A song
 * that goes through Web Audio ran 12 to 27 % too fast on an Android phone with its screen off, and had to jump back again
 * and again. So a session's song on such a phone goes straight too, while nothing needs Web Audio (no effect, no other
 * pitch, no filter). Bars and stage have no sound to look at then. The levels below stand in for the gains of the graph.
 */
const plain = { on: false, night: 1, duck: 1, end: 1 };
const gliding: Partial<Record<'night' | 'duck' | 'end', ReturnType<typeof setInterval>>> = {};
function glide(key: 'night' | 'duck' | 'end', to: number, sec: number) {
  clearInterval(gliding[key]);
  const from = plain[key], t0 = performance.now();
  if (ctx || !Number.isFinite(to) || from === to) return void (ctx || !Number.isFinite(to) || (plain[key] = to));
  const step = () => {
    const x = sec > 0 ? Math.min(1, (performance.now() - t0) / 1000 / sec) : 1;
    plain[key] = Math.max(0, Math.min(1, from + (to - from) * x));
    applyGain();
    if (x >= 1 || ctx) clearInterval(gliding[key]);
  };
  gliding[key] = setInterval(step, 50);
  step();
}
const isAndroid = () => typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent ?? '');
/** Nothing in these settings is for Web Audio (the element itself does the speed). */
function flatSound(s: Sound): boolean {
  const bare = (x: Sound) => JSON.stringify({ ...FLAT, ...x, on: true, preset: '', speed: 1, keepPitch: true, room: 0, echoTime: 0 });
  return !s.on || bare(s) === bare(FLAT);
}
const straight = () => !ctx && isAndroid() && governed() && !deckInsert && !soundWaiters.size && flatSound(chainSound());
/** Something came that needs Web Audio after all. */
function leavePlain() {
  if (!plain.on || straight()) return;
  ensureGraph();
  wakeContext('an effect');
}

/**
 * Ask the AudioContext to run, WITHOUT making the song wait for it (2026-12-19 phone test: "clicking play doesnt work"
 * from Android's notification). Chrome on Android interrupts the context of a page that is paused in the background;
 * resume() is then refused, or never settles, until the page plays again. Awaiting it before element.play() meant the
 * song never started. The element starts first; that ends the interruption, and the retries bring the context back
 * (also while the page is hidden: the listener just pressed Play).
 */
let wakeSeq = 0;
function wakeContext(why: string, tries = 4) {
  const my = ++wakeSeq;
  const ask = (n: number) => {
    const c = ctx;
    if (!c || my !== wakeSeq || (c.state as string) === 'running' || c.state === 'closed') return;
    audioLog.add('AudioContext resume asked', { why, state: c.state, n, hidden: typeof document !== 'undefined' && document.hidden });
    c.resume().catch((e: unknown) => audioLog.add('AudioContext resume refused', { error: e instanceof Error ? e.name : String(e) }));
    if (n < tries) setTimeout(() => audio && !audio.paused && ask(n + 1), 250 * 2 ** (n - 1)); // 0.25, 0.5, 1 s
  };
  ask(1);
}

/** Each element's way into the sound chain (drop/deck.ts). There are two at most: the song, and drop mode's next one. */
const decks = new Map<HTMLAudioElement, OpenDeck>();
function deckOf(el: HTMLAudioElement): OpenDeck | null {
  if (!ctx || !fx) return null;
  let d = decks.get(el);
  if (!d) {
    // (kept before a feature's filter comes in: an element gives its sound away only once)
    d = createDeck(ctx, ctx.createMediaElementSource(el), fx.input, el, (e) => audioLog.add('filter failed, the song plays without it', { error: e instanceof Error ? e.name : String(e) }));
    decks.set(el, d);
    if (deckInsert) d.insert(deckInsert, true);
  }
  return d;
}

function ensureGraph(allowed = false) {
  if (ctx || !audio || (!allowed && untouchedHost())) return;
  if (straight() && !audio.muted) {
    if (!plain.on) audioLog.add('the song goes straight to the phone (no Web Audio)');
    plain.on = true;
    return applyGain();
  }
  plain.on = false;
  try {
    // 2027-01-01 "sounds too noisy" on a phone: with the smallest buffer (3 ms there) the sound broke up, and ran too
    // fast, once the screen was off. So the large one (20 ms instead of 10 on a PC); its delay is part of the sync's own offset.
    ctx = new AudioContext({ latencyHint: 'playback' });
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
    audio.volume = 1; // the volume is the gain node's from here on (a slider moved before the first Play counted twice)
    gain = ctx.createGain();
    gain.gain.value = heard();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    // EQ / filters / effects sit between the song and the volume (fx.ts); flat = transparent. The speed is not fx's:
    // rateOwner writes it (and the sound subscription above re-applies both).
    fx = createFx(ctx);
    fx.apply(chainSound());
    deckOf(audio);
    fx.output.connect(gain);
    // (both behind the taps for the bars and the stage, which do not dip with them)
    const duck = ctx.createGain(), night = ctx.createGain();
    gain.connect(duck).connect(night).connect(ctx.destination);
    ducking.wire(ctx, duck.gain);
    nightly.wire(ctx, night.gain);
    gain.connect(analyser);
    if (sink) void useSink(ctx as Speaker);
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
    bare = true;
    audio.volume = heard();
    if (sink !== sinkNow) void useSink(audio as Speaker);
  }
  if (audio.muted) {
    // The end of a silent start, also when the touch came before its stream did.
    audio.muted = false;
    silentOut = null;
    if (state.silent) set({ silent: 0 }); // (the session now takes the graph's sound, with the effects)
  }
  if (!ctx) return;
  const c = ctx, waiting = [...soundWaiters];
  soundWaiters.clear();
  for (const cb of waiting) tellSound(c, cb);
}

// ---------- files ----------
/** The song's folder cannot be read now. `again`: one click on Reconnect helps (else it has to be opened again). */
class FolderClosed extends Error {
  constructor(readonly folderId: string, readonly folder: string, readonly again: boolean) {
    super(again ? `“${folder}” needs your permission to be read.` : `Open “${folder}” again to play its songs.`);
  }
}
async function fileFor(t: Track, ask = true): Promise<File> {
  const session = sessionFiles.get(t.folderId)?.get(t.fileKey);
  if (session) return session;
  const folder = libraryStore.get().folders.find((f) => f.id === t.folderId);
  if (!folder?.handle) throw new FolderClosed(t.folderId, folder?.name ?? 'The folder', false);
  // Inside the click that started playback, so the browser may show its permission prompt.
  // (`ask` false: the music moved on by itself, nobody clicked, so nobody is asked)
  if ((await folderPermission(folder.handle, false, 'read')) !== 'granted' && (!ask || (await folderPermission(folder.handle, true, 'read')) !== 'granted')) {
    throw new FolderClosed(t.folderId, folder.name, true);
  }
  const parts = t.fileKey.split('/');
  let dir: FileSystemDirectoryHandle = folder.handle;
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
  return (await dir.getFileHandle(parts[parts.length - 1])).getFile();
}

/**
 * M13 WP-D: `fileFor` generalised. Where the element's bytes come from: a song of this device's library -> its File ->
 * a Blob URL (as before); a session song -> the session code's source (the service-worker URL of the session byte
 * cache, or the whole verified file as a Blob URL when no worker controls the page), after its checks.
 */
export async function sourceFor(t: Track | SessionTrack, ask = true): Promise<{ url: string; kind: 'file' | 'sw' | 'blob' | 'local'; revoke: () => void }> {
  if (isSessionTrack(t)) {
    const p = getSessionProvider();
    if (!p) throw new SessionUnplayable('gone');
    return p.source(t);
  }
  const url = URL.createObjectURL(await fileFor(t, ask));
  return { url, kind: 'file', revoke: () => URL.revokeObjectURL(url) };
}
function takeSource(el: HTMLAudioElement, src: { url: string; revoke: () => void }) {
  revokeSrc?.();
  objectUrl = src.url;
  revokeSrc = src.revoke;
  el.src = src.url;
  // A place asked for while the element had no data yet is kept by the browser and taken by whatever loads next: a song
  // picked right after another one was put back at its place started in the middle.
  el.currentTime = 0;
}

/* ---------- M13 WP-D: session songs (flag on only; nothing here runs otherwise) ---------- */
/** Session songs the player holds, by queue id (sessionTrackId). */
const sessionTracks = new Map<string, SessionTrack>();
/**
 * T6: which list this player holds (2026-12-22, bug-prevention P6: one value, so the store's `sessionMode` cannot say
 * otherwise). `own`: this device's own list. `session`: the remote mix plays; the own list is set `aside` as it was, and
 * `played` says whether it was playing then (going back to Local goes on with it).
 */
type OwnSide = { kind: 'own' } | { kind: 'session'; aside: PlayerSnapshot; played: boolean };
let side: OwnSide = { kind: 'own' };
/** The one writer of `side`; `sessionMode` in the store follows it in the same change. */
function setSide(next: OwnSide, patch: Partial<PlayerState> = {}) {
  side = next;
  set({ ...patch, sessionMode: next.kind === 'session' });
}
/** The own list set aside (in the session), or null. */
const aside = (): PlayerSnapshot | null => (side.kind === 'session' ? side.aside : null);
let entering: Promise<void> | null = null;
/** Set this device's own queue aside, as it is. Nothing of the session is loaded yet. */
function setAside(how: string): Promise<void> {
  if (aside()) return Promise.resolve();
  return (entering ??= (async () => {
    try {
      const played = state.playing || ownStarts > 0;
      await closeSafely('picked-other');
      audio?.pause();
      if (aside()) return;
      setSide({ kind: 'session', aside: { ...player.snapshot(), playing: false }, played }, { queue: emptyQueue(), playing: false });
      audioLog.add('session mode on', { how });
    } finally {
      entering = null;
    }
  })());
}
/** Session songs that cannot play on this device (F2, a failed check): skipped when their turn comes. */
const unplayableHere = new Set<string>();
/** M13 WP-E: the session queue plays and the sync engine governs it (its controls are requests to the host). */
const governed = () => aside() !== null && getSessionGovernor() !== null;
/** M13: this device's own list while the session plays (it is set aside), or null. Its changes land in the aside. */
const asideQueue = () => (governed() ? (aside()?.queue ?? null) : null);
const ownQueue = (): QueueState => asideQueue() ?? state.queue;
function setOwnQueue(queue: QueueState) {
  if (!asideQueue() || side.kind !== 'session') return set({ queue });
  setSide({ ...side, aside: { ...side.aside, queue } });
}
/** The list that is this device's own, also while a session song plays (the Queue card's Local side). */
export const useOwnQueue = () => usePlayerSel(ownQueue);
/** Hand a control to the sync engine instead of doing it here; true when it did. */
function toGovernor(op: GovernorOp, sec?: number): boolean {
  const g = governed() ? getSessionGovernor() : null;
  if (!g) return false;
  audioLog.add('control to the session', { op });
  g.request(op, sec);
  return true;
}

/** Apply whose sound plays (the owner's, or null = this device's own) to the chain and the speed owner. */
function setOwnerSound(o: OwnerSound | null) {
  const before = heardSound();
  set({ ownerSound: o });
  const now = heardSound();
  if (now === before) return;
  fx?.apply(chainSound());
  leavePlain();
  rateOwner.apply(o ? 'owner sound' : 'own sound');
  clockSteady = false;
  audioLog.add(o ? "playing the owner's sound" : 'own sound back', o ? { ver: o.ver, speed: o.sound.on ? o.sound.speed : 1, preset: o.sound.preset } : undefined);
}

/** Leave session mode without loading anything: the own queue is back (used before an own list starts). */
function dropSessionMode(): PlayerSnapshot | null {
  const s = aside();
  if (!s) return null;
  sessionTracks.clear();
  setSessionKeys([]);
  setSide({ kind: 'own' }, { session: null, queue: s.queue, source: s.source });
  setOwnerSound(null);
  rateOwner.setNudge(1, 'session off');
  return s;
}

/** A session song can't play here: say so once, skip it (the queue jumps over it), keep the music going. */
async function skipUnplayable(id: string, autoplay: boolean, title: string, why: UnplayableWhy): Promise<void> {
  unplayableHere.add(id);
  audioLog.add('session song unplayable here', { why });
  notify(`${title} can't play on this device, skipped`);
  const q = skipMissing(state.queue, id);
  set({ queue: q });
  if (!q.current || q.ended || unplayableHere.has(q.current)) {
    audio?.pause();
    set({ playing: false });
    return;
  }
  await load(q.current, autoplay);
}

// ---------- listening log ----------
let tracker: PlayTracker | null = null;
let checkpointTimer: number | undefined;

async function closePlay(reason: EndReason) {
  // (at once: a crossing must not move the queue while the row is being written)
  if (reason !== 'blended') blend.cancel(reason);
  if (!tracker) return;
  const row = tracker.end(Date.now(), reason);
  tracker = null;
  listeningSession.ended();
  window.clearInterval(checkpointTimer);
  const keep = row.heard > 0 || reason === 'completed';
  // M14 leftovers: the finished row goes into the synchronous journal first, so a reload during the IndexedDB write
  // below cannot lose it (the next load replays it, once).
  if (keep) journalEnded(row);
  else journalDone(row);
  const d = await libraryDb();
  await d.delete('meta', tabKey('currentPlay'));
  if (keep) {
    await logPlay(d, row, addToRollup, localDay(row.t0, row.tz).day);
    journalDone(row);
  }
}

function openPlay(t: Track, startSec: number) {
  // M11a: the stored listening session (it survives reloads and gaps; session.ts `sessionRules` keeps the old gap rule).
  const session = listeningSession.forPlay();
  tracker = new PlayTracker(
    { trackKey: t.trackKey, d: t.durationMs, src: state.source, shuffle: state.queue.shuffle, repeat: state.queue.repeat, vol: Math.round(state.volume * 100), device: deviceClass(), installed: matchMedia('(display-mode: standalone)').matches, session, ...(state.session && state.session.trackKey === t.trackKey ? { inSession: true as const } : {}) },
    Date.now(),
    startSec * 1000,
    new Date().getTimezoneOffset(),
  );
  tracker.visibility(Date.now(), document.hidden);
  // Checkpoint every 15 s: a crash or a closed tab becomes a 'recovered' row on the next start.
  checkpointTimer = window.setInterval(() => {
    if (tracker) void libraryDb().then((d) => d.put('meta', tracker!.checkpoint(Date.now()), tabKey('currentPlay')));
  }, 15_000);
}

/**
 * On start: turn a leftover checkpoint (crash, closed tab) into a log row. M14 leftovers: also the play journal
 * (playJournal.ts: the synchronous checkpoint from the page going hidden / away, and finished rows whose IndexedDB
 * write had not landed), one row per play, never a second row for a play the log already has.
 * Each tab keeps its own checkpoint and journal. A song another open tab is still playing is that tab's to log: only
 * this tab's own leftovers (a reload) and those of tabs that are gone are turned into rows.
 */
export async function recoverCheckpoint(): Promise<void> {
  await oneTabAtATime('recover', async () => {
    const d = await libraryDb();
    const open = await otherTabs();
    const left = new Map<string, { journal: string; play: string }>();
    for (const [journal, tab] of journalKeys()) left.set(tab, { journal, play: tabKey('currentPlay', tab) });
    if (tabId()) for (const k of await d.getAllKeys('meta')) if (String(k) === 'currentPlay' || String(k).startsWith('currentPlay:')) left.set(String(k).slice('currentPlay:'.length), { journal: tabKey(JOURNAL_KEY, String(k).slice('currentPlay:'.length)), play: String(k) });
    for (const [tab, keys] of left) if (!open.has(tab)) await recoverTab(d, keys.journal, keys.play);
  });
}
async function recoverTab(d: Awaited<ReturnType<typeof libraryDb>>, journalKey: string, playKey: string): Promise<void> {
  const row = (await d.get('meta', playKey)) as PlayRow | undefined;
  const journal = readJournal(undefined, journalKey);
  const rows = rowsToRecover(journal, row);
  if (row) await d.delete('meta', playKey);
  for (const r of rows) {
    if (!(await alreadyLogged(d, r))) await logPlay(d, r, addToRollup, localDay(r.t0, r.tz).day);
    journalDone(r, undefined, journalKey);
  }
  // checkpoints that needed no row (nothing heard) leave the journal too
  for (const r of [...journal.open, ...journal.ended]) if (!rows.some((x) => playId(x) === playId(r))) journalDone(r, undefined, journalKey);
}

/** The log already holds this play (same start + song): a journal row whose IndexedDB write did land. */
async function alreadyLogged(d: Awaited<ReturnType<typeof libraryDb>>, r: PlayRow): Promise<boolean> {
  try {
    return (await d.getAllFromIndex('plays', 'byT0', r.t0)).some((x) => x.trackKey === r.trackKey);
  } catch {
    return false;
  }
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
/**
 * 2026-12-19 phone test ("the positions of the sections are off then they snap into place ... every time i click next"):
 * between naming the new song and putting its file into the element, the element still holds the OLD song. Its length
 * and position must not be shown under the new title. `fileSeq` = the load whose file is in the element.
 */
let fileSeq = 0;
let naming = false;
const switching = () => naming && fileSeq !== loadSeq;
const tagDuration = (t: Track | null) => (t && t.durationMs > 0 ? t.durationMs / 1000 : 0);

async function load(id: string | null, autoplay: boolean, startSec = 0, chain?: SkipChain, byItself = false): Promise<void> {
  if (demo) dropDemo(); // a real song takes over from the picker's demo clock
  let el = ensureAudio();
  blend.cancel('another song');
  const my = ++loadSeq;
  if (!id) {
    el.pause();
    set({ track: null, playing: false, position: 0 });
    return;
  }
  // M13 WP-D: a session song (another device's file) or a song of this library.
  const st = isSessionId(id) ? (sessionTracks.get(id) ?? null) : null;
  const t = st ? viewTrack(st) : (tracksById().get(id) ?? null);
  if (!t) return skipOver(id, autoplay, chain);
  if (st && unplayableHere.has(id)) return skipUnplayable(id, autoplay, t.title, 'format');
  // (`byItself` and not to play: `stopAfter` ended the music, and Play begins this song where it would have begun)
  if ((autoplay || byItself) && !startSec && !st && dropOn()) {
    startSec = await blend.start(t);
    if (my !== loadSeq) return;
  }
  naming = true;
  set({ track: t, session: st, error: null, position: startSec, duration: tagDuration(t) });
  try {
    const src = await sourceFor(st ?? t, !byItself);
    if (my !== loadSeq) return void src.revoke();
    // Q1/Q3: the owner's sound is in place before the first sample of its song (own songs: this device's sound).
    const os = st ? await getSessionProvider()?.sound(st).catch(() => null) : null;
    if (my !== loadSeq) return void src.revoke();
    setOwnerSound(os ?? null);
    el = ensureAudio(); // (a silent start may have changed the element while the file was opened)
    fileSeq = my;
    takeSource(el, src);
    newFile();
    if (st) getSessionProvider()?.started?.(st);
    if (startSec) el.currentTime = startSec;
    if (autoplay) openPlay(t, startSec);
    updateMediaSession(t);
    saveResume();
    if (chain) reportMissing(chain);
    if (autoplay) {
      await begin(el, 'load');
    }
  } catch (e) {
    if (my !== loadSeq) return; // a newer load took over: only its outcome counts
    naming = false; // no new file came: the element's own clock counts again
    if (isMissingFile(e)) return skipOver(id, autoplay, chain, t.title);
    if (e instanceof SessionUnplayable) {
      if (fileSeq !== my) dropSource(ensureAudio()); // (the song before must not play on under this title)
      return skipUnplayable(id, autoplay, t.title, e.why);
    }
    if (e instanceof DOMException && e.name === 'AbortError') return; // play() cut short by a pause: not an error
    if (e instanceof DOMException && e.name === 'NotSupportedError') return; // the element's own `error` event handles it
    if (e instanceof FolderClosed && byItself && !st) return skipFolder(e, t, autoplay);
    // The song before must not stay in the player under this title (Play would go on with it).
    if (fileSeq !== my) dropSource(ensureAudio());
    const why = refused(e) ? NEEDS_TAP : e instanceof Error ? e.message : String(e);
    set({ error: why, playing: false });
    notify(e instanceof FolderClosed || refused(e) ? why : `${t.title} couldn’t be played: ${why}`, e instanceof FolderClosed && e.again ? e.folderId : undefined);
  }
}
const NEEDS_TAP = 'The browser needs one tap here before it plays sound.';

/** The element holds nothing: Play then loads the song that is Now. */
function dropSource(el: HTMLAudioElement) {
  el.pause();
  revokeSrc?.();
  revokeSrc = null;
  objectUrl = null;
  el.removeAttribute?.('src');
  el.load?.();
}

/** The music moved on by itself to a song whose folder is closed: all its songs are passed over in one go. */
async function skipFolder(e: FolderClosed, t: Track, autoplay: boolean): Promise<void> {
  const byId = tracksById();
  let q = state.queue;
  let n = 0;
  const seen = new Set<string>();
  while (q.current && !q.ended && !seen.has(q.current) && (byId.get(q.current)?.folderId ?? t.folderId) === e.folderId) {
    seen.add(q.current);
    n++;
    q = skipMissing(q, q.current);
  }
  set({ queue: q });
  notify(`${n === 1 ? t.title : `${n} songs`} skipped. ${e.message}`, e.again ? e.folderId : undefined);
  if (!q.current || q.ended || seen.has(q.current)) {
    dropSource(ensureAudio());
    set({ playing: false });
    return;
  }
  await load(q.current, autoplay, 0, undefined, true);
}

/* ---------- drop mode (drop/) ---------- */
/** Songs are to cross (the listener's switch, or a feature that holds or forces it). */
const crossing = () => crosses(holders.size > 0, forcers.size > 0, prefs.get().dropMode);
/** On, and this device plays its own queue (the remote mix is everybody's: it keeps its own times). */
const dropOn = () => crossing() && side.kind === 'own' && !demo && !state.silent;
export const blend = createBlend({
  audio: () => audio,
  ctx: () => (ctx?.state === 'running' ? ctx : null),
  anyCtx: () => (ctx?.state === 'closed' ? null : ctx),
  deck: deckOf,
  element: newElement,
  on: () => dropOn() && stopAt !== 'song' && !switching() && !state.session && fileSeq === loadSeq && !!tracker, // (no log row = the song is being changed)
  bars: (t) => songLeave?.(t) ?? (prefs.get().dropUntil === 'end' ? 'end' : prefs.get().dropBars),
  apart: (a, b) => !!keepApart?.(a, b),
  current: () => state.track,
  duration: () => state.duration,
  upcoming() {
    if (stopAt === 'queue' && !waitsInRound(state.queue)) return null;
    const q = next(state.queue, true);
    return q === state.queue || q.ended || !q.current ? null : (tracksById().get(q.current) ?? null);
  },
  async map(t) {
    const m = await import('@/analysis/analysisService');
    return m.analysisOf(t);
  },
  open: (t) => sourceFor(t, false),
  swap(el, t, src) {
    const old: Source | null = objectUrl && revokeSrc ? { url: objectUrl, revoke: revokeSrc } : null;
    void closeSafely('blended'); // (its row is closed at once; only the writing takes time)
    fileSeq = ++loadSeq;
    naming = false;
    audio = el;
    spare = null;
    objectUrl = src.url;
    revokeSrc = src.revoke;
    clockWatch.reset();
    clockSteady = false;
    clockReloads = 0;
    rateOwner.setNudge(1, 'drop: next song');
    rateOwner.setMatch(spareOwner.match, 'drop: next song');
    rateOwner.apply('drop: next song');
    set({ queue: next(state.queue, true), track: t, session: null, error: null, position: el.currentTime, duration: Number.isFinite(el.duration) ? el.duration : tagDuration(t) });
    openPlay(t, el.currentTime);
    tracker?.playing(Date.now());
    updateMediaSession(t);
    updatePositionState();
    saveResume();
    return old;
  },
  using: (el) => void (spare = el),
  main: rateOwner,
  spare: spareOwner,
  log: (e, d) => audioLog.add(e, d),
  now: () => performance.now(),
});
let dropTimer: ReturnType<typeof setInterval> | undefined;
/** The clock of drop mode runs only while it is switched on. */
function dropClock() {
  const on = crossing();
  if (on === !!dropTimer) return;
  if (on) return void (dropTimer = setInterval(() => (blend.tick(), readyNext()), 100));
  clearInterval(dropTimer);
  dropTimer = undefined;
  blend.tick(); // (it sees that it is off, and puts everything back)
}
prefs.subscribe(dropClock);
/** The next songs' catchy parts are found before they are needed; the rest of the library after them, once per visit (not
 *  for a set that only crosses by itself). */
let readied = '', restAsked = false;
function readyNext() {
  if (!dropOn() || !state.track) return;
  const key = `${state.track.trackKey} ${prefs.get().catchyPick} ${prefs.get().dropMode}`;
  if (key === readied) return;
  readied = key;
  const all = tracksById(), rest = restAsked || !prefs.get().dropMode || prefs.get().catchyPick === 'old' ? [] : [...all.values()];
  if (rest.length) restAsked = true;
  const soon = [state.track, ...upcoming(state.queue, 20).map((id) => all.get(id))].filter((t): t is Track => !!t);
  void import('@/analysis/analysisService').then((m) => m.prepareCatchy(soon, rest)).catch(() => {});
}
const picks = () => `${prefs.get().catchyPick} ${prefs.get().catchyWhich}`;
let pickedBy = picks();
prefs.subscribe(() => picks() !== pickedBy && ((pickedBy = picks()), blend.forget()));
dropClock();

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

/** The song is over without a hand on it: whether `stopAfter` ends the music here (it is used up then). With Repeat one
 *  nothing else will ever come: its song is the end of the queue. */
function stopsNow(q: QueueState): StopAfter | null {
  const now = stopAt === 'song' || (stopAt === 'queue' && (q.repeat === 'one' || !waitsInRound(q))) ? stopAt : null;
  if (now) ((stopAt = null), audioLog.add('stopped by itself', { after: now }));
  return now;
}

async function advance(auto: boolean, reason?: EndReason) {
  // An 'ended'/'error' event is about the song that was playing: if the queue moved on while the log row was being
  // written (Next, Previous, a jump at the same moment), it must not move a second time.
  const seq = auto || reason === 'error' ? loadSeq : null;
  await closeSafely(reason ?? (auto ? 'completed' : 'next'));
  if (seq !== null && seq !== loadSeq) return;
  const before = state.queue;
  const stop = auto || reason === 'error' ? stopsNow(before) : null;
  const q = stop === 'queue' ? { ...before, ended: true } : next(before, auto);
  set({ queue: q });
  if (q.ended) {
    // RP-6: the end of the list keeps the song on the bar, paused at its end; Play starts the List again.
    audio?.pause();
    set({ playing: false });
    // M13 WP-D open item 3: the session queue ended, so the owner's sound ends too (Play again brings it back).
    if (aside()) setOwnerSound(null);
    return;
  }
  if (stop) {
    // The next song is there, paused where it begins (Repeat one: the same one).
    audio?.pause();
    set({ playing: false });
    if (q !== before) return load(q.current, false, 0, undefined, true);
    if (audio) audio.currentTime = state.track && dropOn() ? blend.startNow(state.track) : 0;
    return setPlaybackState('paused');
  }
  if (q === before) {
    if (auto && q.repeat === 'one' && q.current) {
      const t = state.track, at = t && dropOn() ? blend.startNow(t) : 0;
      audio!.currentTime = at;
      if (t) openPlay(t, at);
      await audio!.play().catch(() => set({ playing: false }));
    } else if (audio?.paused) set({ playing: false });
    return;
  }
  await load(q.current, true, 0, undefined, auto || reason === 'error');
}

/**
 * Start whatever the queue says is Now after `make` (a new List, a jump, Play again). `make` runs AFTER the log row
 * is closed, on the queue as it is then: a queue computed before that await could be stale by the time it is written
 * (a song that ended meanwhile already moved the queue), and writing it back would undo that move.
 */
let startSeq = 0;
/** A song of this device was chosen and its file is being opened: it already counts as "own music plays" (a session
 * song must not take its place meanwhile). */
let ownStarts = 0;
const startCurrent = (make: (q: QueueState) => QueueState, source: SourceKind) => asOwnStart(() => startNow(make, source));
async function asOwnStart<T>(fn: () => Promise<T>): Promise<T> {
  ownStarts++;
  set({}); // (told at once: a session's stream goes quiet with the tap, not when the file is open)
  try {
    return await fn();
  } finally {
    ownStarts--;
    set({});
  }
}
async function startNow(make: (q: QueueState) => QueueState, source: SourceKind): Promise<QueueState | null> {
  ensureAudio();
  ensureGraph(); // inside the click: an AudioContext created here is allowed to start
  const my = ++startSeq;
  await closeSafely('picked-other');
  if (my !== startSeq) return null; // a newer tap wins, whichever log row was slower
  const before = state.queue;
  const q = make(before);
  if (q === before || !q.current) return null;
  set({ queue: q, source });
  await load(q.current, true);
  return q;
}

export type ListOpts = { label?: string; origin?: ListOrigin };
/** This device is on Remote and wants to play its own songs: the session asks what that should do (true: it does). Without
 *  a synced session the own queue simply comes back first. */
function askRemote(ids: readonly string[], index: number, shuffle: boolean | null, opts: ListOpts, here: () => Promise<unknown>): boolean {
  if (!aside() || ids.some(isSessionId)) return false;
  const ask = governed() ? getOnRemote() : null;
  if (ask) ask.start({ ids, index, shuffle, label: opts.label, here });
  else dropSessionMode();
  return !!ask;
}
/** Everything Undo needs to put playback back exactly (M8 chat). */
export type PlayerSnapshot = { queue: QueueState; position: number; playing: boolean; source: SourceKind };

export const player = {
  /**
   * A tap on song `index` of a list on screen. Returns 'queued' when D4 applies (the only song of a one-song search
   * result while another song plays: it goes into Play next instead of cutting the playing song).
   */
  async playList(ids: string[], index: number, source: SourceKind, opts: ListOpts = {}): Promise<'played' | 'queued'> {
    if (askRemote(ids, index, null, opts, () => player.playList(ids, index, source, opts))) return 'played';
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
    if (askRemote(ids, 0, shuffle, opts, () => player.playAll(ids, shuffle, source, opts))) return;
    const salt = Math.floor(Math.random() * 1e6);
    await startCurrent((q) => playAll(q, ids, { ...opts, shuffle }, (q.seed + 1 + salt) >>> 0), source);
  },
  /** D1-C "Update the mix": the shown songs become the List; Now, Played and the round are kept. Returns the queue
   * before, for Undo. */
  updateMix(ids: string[], opts: ListOpts): QueueState {
    const before = ownQueue();
    setOwnQueue(updateMix(before, ids, opts));
    return before;
  },
  /**
   * M5 song radio: append songs to the end of the playing List (and of Left), only while the List is still the one
   * named `label` (the user may have started something else since). Never touches Now, the songs queued by hand or Left's order.
   * Returns false when the List has changed (the radio should stop).
   */
  extendList(ids: string[], label: string): boolean {
    const q = ownQueue();
    if (q.label !== label || q.origin !== 'radio') return false;
    setOwnQueue(extendList(q, ids));
    return true;
  },
  /** M8 chat: everything after the playing song becomes `ids` (a new List named `label`); the song keeps playing. */
  replaceUpcoming(ids: string[], opts: ListOpts): boolean {
    const q = ownQueue();
    const n = replaceUpcoming(q, ids, opts);
    if (n === q) return false;
    setOwnQueue(n);
    if (!aside()) set({ source: 'chat' });
    return true;
  },
  /** Undo "Update the mix" (only while the same song is still Now). */
  undoMix(before: QueueState) {
    if (ownQueue().current === before.current) setOwnQueue(before);
  },
  /** M8 chat Undo: the queue, song, position and play/pause state as they are now (put back with `restore`). */
  snapshot(): PlayerSnapshot {
    return { queue: state.queue, position: audio && state.track ? audio.currentTime || state.position : state.position, playing: state.playing, source: state.source };
  },
  /** The same of this device's own list, also while a session song sits in front of it. */
  ownSnapshot: (): PlayerSnapshot => {
    const a = aside();
    return a ? { queue: a.queue, position: a.position, playing: false, source: a.source } : player.snapshot();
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
    if (toGovernor('toggle')) return;
    const el = ensureAudio();
    if (state.queue.ended) {
      // RP-6: Play after the end starts the List again (the songs queued by hand first).
      await startCurrent((q) => (q.ended ? playAgain(q) : q), state.source);
      return;
    }
    if (!state.track) return;
    // A song restored after a reload whose file was not readable without a prompt has no source yet (restoreResume):
    // load it here, inside the tap (a folder may ask for permission again; a lost one says "Open the folder again").
    if (el.paused && !el.src && state.queue.current) return load(state.queue.current, true, state.position);
    if (el.paused) {
      if (!tracker) openPlay(state.track, el.currentTime);
      await begin(el, 'play').catch((e: unknown) => {
        audioLog.add('play refused', { error: e instanceof Error ? e.name : String(e), hidden: document.hidden, ctx: ctx?.state ?? null });
        // A pause right after a play cuts it short: not an error.
        if (!(e instanceof DOMException && e.name === 'AbortError')) {
          if (e instanceof DOMException && e.name === 'NotSupportedError') return void songFailed(true);
          const why = refused(e) ? NEEDS_TAP : String(e);
          set({ error: why });
          notify(why);
        }
      });
    } else el.pause();
  },
  /**
   * M14 item 2: exactly "play" (a phone's lock-screen / notification Play, a headset button). Already playing: it only
   * makes sure the AudioContext runs (a "playing" song in a suspended context is silent); it never pauses.
   */
  async play() {
    if (demo) return void (!state.playing && demoToggle());
    if (toGovernor('play')) return;
    if (audio && !audio.paused) return wakeContext('play while playing');
    await player.toggle();
  },
  /** Exactly "pause": already paused does nothing (never starts the song). */
  pause() {
    if (demo) return void (state.playing && demoToggle());
    if (toGovernor('pause')) return;
    if (audio && !audio.paused) audio.pause();
  },
  next: () => (demo ? Promise.resolve() : toGovernor('next') ? Promise.resolve() : advance(false, 'next')),
  async prev() {
    if (demo) return void set({ position: 0 });
    if (toGovernor('prev')) return;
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
    if (Number.isFinite(sec) && toGovernor('seek', Math.max(0, sec))) return;
    if (audio && Number.isFinite(sec)) audio.currentTime = Math.max(0, Math.min(sec, audio.duration || sec));
  },
  setVolume(v: number) {
    const vol = Math.max(0, Math.min(1, v));
    // Moving the volume unmutes (the slider shows 0 while muted).
    set({ volume: vol, muted: false });
    applyGain();
    saveLocal('clearsky-music-jukebox-volume', String(vol));
  },
  /** Mute or unmute; the volume setting is kept. */
  setMuted(m: boolean) {
    if (m === state.muted) return;
    set({ muted: m });
    applyGain();
  },
  shuffle: (on: boolean) => setOwnQueue(setShuffle(ownQueue(), on)),
  repeat: (mode: RepeatMode) => setOwnQueue(setRepeat(ownQueue(), mode)),
  /** Play next / Add to queue. One copy (queue.ts queueRules, D6 C): a song already waiting moves. Returns what happened
   * (added / moved / already playing), for the toast. */
  addUpNext(ids: string[], playNext: boolean): { added: string[]; moved: string[]; playing: string[]; /** It went to the remote queue (this device is on Remote), which says so itself. */ remote?: boolean } {
    const far = governed() && !ids.some(isSessionId) ? getOnRemote() : null;
    if (far) return (far.queue(ids, playNext), { added: [], moved: [], playing: [], remote: true });
    const outcome = addOutcome(ownQueue(), ids);
    setOwnQueue(addUpNext(ownQueue(), ids, playNext));
    return outcome;
  },
  /** What plays next (the bar's fan): the card's rows, then the next round under Repeat all (I4). */
  upcoming: (limit?: number) => comingUp(ownQueue(), limit),
  /** Edits in the queue card, by song. */
  removeSongs: (ids: readonly string[]) => setOwnQueue(removeSongs(ownQueue(), ids)),
  promote: (id: string) => setOwnQueue(promote(ownQueue(), id)),
  moveSongs: (ids: readonly string[], spot: Spot) => setOwnQueue(moveSongs(ownQueue(), ids, spot)),
  /** This device's own list, also while a session song plays. */
  ownQueue,
  /** Songs to the queue, and the queue before (for `undoEdit`). */
  addMany(ids: string[]): { before: QueueState; remote?: boolean; n: number } {
    const before = ownQueue();
    const o = player.addUpNext(ids, false);
    return { before, remote: o.remote, n: o.added.length + o.moved.length };
  },
  /** Undo of an edit of what waits (queue.ts undoEdit). */
  undoEdit: (before: QueueState) => setOwnQueue(undoEdit(ownQueue(), before)),
  /** This song plays now and everything else in the queue stays (a key on a row, the chat). On Remote: for everyone. */
  async playNow(id: string): Promise<void> {
    const far = governed() && !isSessionId(id) ? getOnRemote() : null;
    if (far?.now) return far.now(id);
    if (asideQueue()) return asOwnStart(async () => (await player.leaveSession(), player.playNow(id))); // (its own queue is back first)
    if (state.queue.current === id && !state.queue.ended) return void (state.playing || (await player.toggle()));
    await startCurrent((q) => playNow(q, id), 'queue');
  },
  /** The own queue's rows on the Local side of the card: never asks about the remote queue. */
  async playNowHere(id: string): Promise<void> {
    if (asideQueue()) await asOwnStart(() => player.leaveSession());
    if (ownQueue().current !== id || ownQueue().ended) await startCurrent((q) => playNow(q, id), 'queue');
  },
  /** Clear Play next; the queue before, for Undo (`undoEdit`). */
  clearUpNext(): QueueState {
    const before = ownQueue();
    setOwnQueue(clearUpNext(before));
    return before;
  },
  /** M11a "Clear queue" (queue.ts clearQueue): the playing song keeps playing, everything after it goes. Returns the
   * queue before (for Undo: `undoClear`), or null when there was nothing to clear. */
  clearQueue(): QueueState | null {
    const before = ownQueue();
    const q = clearQueue(before);
    if (q === before) return null;
    setOwnQueue(q);
    return before;
  },
  /** Undo "Clear queue": the queue before comes back (Played and the playing song as they are now). Only while the same
   * song is Now; returns whether it did. */
  undoClear(before: QueueState): boolean {
    const now = ownQueue();
    if (now.current !== before.current) return false;
    setOwnQueue({ ...before, ended: now.ended });
    return true;
  },
  /**
   * M13 WP-D (T6): play session songs (another device's files) from `index`. The first call sets this device's own
   * queue aside (it comes back with `leaveSession`); the session queue starts with Repeat and Shuffle off (P12: the
   * host's queue governs).
   */
  async playSession(tracks: readonly SessionTrack[], index: number): Promise<void> {
    if (!tracks[index]) return;
    await setAside('play');
    for (const t of tracks) sessionTracks.set(sessionTrackId(t.sid), t);
    setSessionKeys([...sessionTracks.values()].map((t) => t.trackKey));
    const ids = tracks.map((t) => sessionTrackId(t.sid));
    await startCurrent((q) => playFrom(q, ids, index, undefined, { label: 'the remote mix', origin: 'other' }), 'queue');
  },
  /** M13 WP-D (T6): the session is over for this device: its own queue comes back, paused where it was, and its own
   *  sound with it. Nothing to do outside session mode. */
  async leaveSession(resume = false): Promise<void> {
    if (entering) await entering;
    if (side.kind !== 'session') return;
    const again = resume && side.played;
    const my = ++loadSeq;
    audio?.pause(); // silent at once (the session's bytes are being wiped); then the log row closes
    await closeSafely('stopped');
    const s = dropSessionMode();
    unplayableHere.clear();
    if (!s) return;
    const t = s.queue.current ? (tracksById().get(s.queue.current) ?? null) : null;
    set({ track: t, position: s.position, duration: tagDuration(t), playing: false, error: null });
    audioLog.add('session mode off', { own: !!t });
    revokeSrc?.();
    revokeSrc = null;
    objectUrl = null;
    const el = audio;
    if (!el) return;
    // No src (and a fresh pipeline): Play then loads the own song inside the tap (toggle's `!el.src` path).
    el.removeAttribute?.('src');
    el.load?.();
    if (!t) return;
    if (again) return asOwnStart(() => player.toggle()); // (it loads the song at its place, inside the tap)
    // Like restoreResume: the file loads now only if it needs no permission prompt; else Play loads it (inside a tap).
    const folder = libraryStore.get().folders.find((f) => f.id === t.folderId);
    if (!sessionFiles.get(t.folderId)?.has(t.fileKey) && folder?.access !== 'granted') return;
    try {
      const src = await sourceFor(t);
      if (my !== loadSeq) return void src.revoke();
      fileSeq = my;
      takeSource(el, src);
      newFile();
      el.currentTime = s.position;
      updateMediaSession(t);
    } catch {
      // Play tries again (and may ask)
    }
  },

  /* ---- joints (joints.ts): for features that stand around the player. Each does nothing until it is used. ---- */
  /** Calls back once with the AudioContext: now, or with the first sound (never without Web Audio). What a filter needs
   *  first is made there, then the filter is set: `whenSound(async (c) => { await c.audioWorklet.addModule(url);
   *  player.setDeckInsert(make); })`. Gives the way to take it back. */
  whenSound(cb: (c: AudioContext) => void): () => void {
    if (ctx) tellSound(ctx, cb);
    else (soundWaiters.add(cb), leavePlain());
    return () => void soundWaiters.delete(cb);
  },
  /** A filter between every song and the rest of the chain (karaoke), or null. Its delay is told with `addLatency`. One
   *  that throws leaves the song plain. */
  setDeckInsert(make: Insert | null) {
    deckInsert = make;
    leavePlain();
    for (const d of decks.values()) d.insert(make);
  },
  /** Seconds of delay `owner` adds behind the element's clock (0: none): the session's sync and the lyrics count them in. */
  addLatency: (owner: string, sec: number) => addedDelay.set(owner, sec),
  /** Half tones on top of every song's own pitch (0: none); the sound settings are not touched. */
  extraPitch(owner: string, halfTones: number) {
    addedPitch.set(owner, halfTones);
    fx?.apply(chainSound());
    leavePlain();
  },
  /** The music by so many dB lower, reached in `ms` (0 dB: back). Needs Web Audio, as `night` does. */
  duck: (db: number, ms: number) => (ducking.set(10 ** (Math.min(0, db) / 20), ms / 1000), glide('duck', 10 ** (Math.min(0, db) / 20), ms / 1000)),
  /** Sleep's own level, 0 to 1, reached in `sec` on the audio clock. Volume, bars and stage know nothing of it. */
  night: (level: number, sec: number) => (nightly.set(level, sec), glide('night', level, sec)),
  /** Where a voice joins the music, before the volume (null until the first play). */
  singerIn: (): AudioNode | null => gain,
  /** The speaker for the music ('' = the system's). false: refused, the one before stays. 'later': tried with the first
   *  sound; `musicSink` tells then what came of it. */
  async setMusicSink(id: string): Promise<boolean | 'later'> {
    sink = id;
    const to = ctx ?? (bare ? audio : null);
    if (!to) return 'later';
    clockSteady = false;
    return useSink(to as Speaker);
  },
  /** The speaker that really has the music ('' = the system's). */
  musicSink: async (): Promise<string> => (await sinking, sinkNow),
  /** The second of the song that is heard now (each frame: nothing is made here). */
  heardTime(): number {
    const el = audio;
    if (demo || !el || !el.src || switching()) return state.position;
    const at = el.currentTime, from = el.seeking ? at : (sentTo.get(el) ?? 0);
    return el.paused ? at : Math.max(from <= at ? from : 0, at - outputDelay() * el.playbackRate);
  },
  /** Changes with every seek of the playing song, also a short one. */
  jumps: () => jumps,
  /** The song's place on the audio clock (rate 0: it stands), or null without sound. */
  clockPoint(el: HTMLAudioElement | null = audio): { ctxTime: number; songTime: number; rate: number } | null {
    return ctx && el ? { ctxTime: ctx.currentTime, songTime: el.currentTime, rate: el.paused ? 0 : el.playbackRate } : null;
  },
  /** The music stops by itself after this song, or when nothing waits (once; null: not). On Remote the session decides. */
  stopAfter: (what: StopAfter | null) => void (stopAt = what),
  /** What `stopAfter` still waits for (null again once it stopped). */
  stopsAfter: () => stopAt,
  /** When each song leaves in a crossing (null from `leave`: as the listener's setting says), or null. */
  barsFor: (leave: ((t: Track) => SongLeave | null) | null) => void (songLeave = leave),
  /** Of these two, each keeps its own tempo when they cross (they only change hands), or null. */
  apartBy: (f: ((a: Track, b: Track) => boolean) | null) => void (keepApart = f),
  /** Songs play whole, whatever the switch and `forceBlend` say. */
  holdBlend: (owner: string, on = true) => blendBy(holders, owner, on),
  /** Songs cross although the listener's switch is off. */
  forceBlend: (owner: string, on = true) => blendBy(forcers, owner, on),
  /** What waits behind Play next in this order, for this round. The queue before, for `undoEdit`; null: nothing changed. */
  reorderUpcoming(ids: readonly string[]): QueueState | null {
    const before = ownQueue(), q = reorderUpcoming(before, ids);
    return q === before ? null : (setOwnQueue(q), before);
  },
};
function blendBy(who: Set<string>, owner: string, on: boolean) {
  if (on) who.add(owner);
  else who.delete(owner);
  dropClock();
}

/* M13 WP-D: the player's side of the session seam (sessionTrack.ts). */
const ownQuiet = () => side.kind === 'own' && !state.playing && ownHeardAt < sessionSince();
bindSessionPlayer({
  playSession: (tracks, index) => player.playSession(tracks, index),
  async enterSession() {
    if (aside()) return;
    await setAside('remote');
    loadSeq++; // (an own song still being opened must not start now)
    revokeSrc?.();
    revokeSrc = null;
    objectUrl = null;
    audio?.removeAttribute?.('src');
    audio?.load?.();
    if (!state.session) set({ track: null, position: 0, duration: 0, error: null });
  },
  leaveSession: (resume) => player.leaveSession(resume),
  setOwnerSound(o) {
    if (state.session?.sid === o.sid && state.session.owner === o.owner) setOwnerSound(o);
  },
  markUnplayable(sid, why) {
    const id = sessionTrackId(sid);
    if (state.queue.current === id && state.session?.sid === sid) {
      // It plays now: stop it and go on (the error path, never Repeat one).
      const t = state.track;
      void closeSafely('error').then(() => skipUnplayable(id, !audio?.paused, t?.title ?? 'A song', why));
    } else unplayableHere.add(id);
  },
  retryUnplayable: (sid) => void unplayableHere.delete(sessionTrackId(sid)),
  current: () => state.session,
  ownerSound: () => state.ownerSound,
  inSession: () => side.kind === 'session',
  asideTrack() {
    const a = aside();
    const t = a?.queue.current ? tracksById().get(a.queue.current) : undefined;
    return a && t ? { track: t, position: a.position } : null;
  },
  ownQuiet,
  ownIds() {
    const q = ownQueue();
    return new Set([...q.items.map((x) => x.id), ...q.source]);
  },
  /* M13 WP-E: the sync engine's hands on the element (session songs only). */
  async syncLoad(t, startSec) {
    const id = sessionTrackId(t.sid);
    if (unplayableHere.has(id)) return false;
    const my = loadSeq + 1;
    if (aside()) await closeSafely('next');
    else await setAside('synced');
    sessionTracks.set(id, t);
    setSessionKeys([...sessionTracks.values()].map((x) => x.trackKey));
    if (audio && !audio.paused) songGap();
    audio?.pause();
    set({ queue: playFrom(emptyQueue(), [id], 0, undefined, { label: 'the remote mix', origin: 'other' }), source: 'queue', playing: false });
    // The graph exists and its context runs BEFORE the scheduled start (a resume at that moment would delay it).
    ensureAudio();
    ensureGraph();
    if (ctx && ctx.state !== 'running') void ctx.resume().catch(() => {});
    await load(id, false, Math.max(0, startSec));
    return loadSeq === my && state.session?.sid === t.sid && !unplayableHere.has(id);
  },
  async syncPlay() {
    const el = audio;
    if (!el || !state.session || !el.src) return false;
    ensureGraph();
    if (ctx && ctx.state !== 'running') void ctx.resume().catch(() => {});
    if (!tracker && state.track) openPlay(state.track, el.currentTime);
    try {
      await el.play();
      if (!ctx && !el.muted) ensureGraph(true);
      return true;
    } catch (e) {
      audioLog.add('synced play refused', { error: e instanceof Error ? e.name : String(e) });
      return false;
    }
  },
  syncPause() {
    gapOver();
    if (audio && !audio.paused) audio.pause();
    else setPlaybackState(playbackNow());
  },
  syncSeek(sec) {
    if (audio && Number.isFinite(sec)) audio.currentTime = Math.max(0, Math.min(sec, Number.isFinite(audio.duration) ? audio.duration : sec));
  },
  setNudge(factor) {
    rateOwner.setNudge(factor, 'sync');
  },
  syncFade(sec) {
    if (!ctx) return glide('end', sec === null ? 1 : 0, sec ?? 0);
    const p = audio && deckOf(audio)?.vol.gain, t = ctx?.currentTime ?? 0;
    if (!p) return;
    p.cancelScheduledValues(0);
    p.setTargetAtTime(sec === null ? 1 : 0, t, sec === null ? 0.05 : Math.max(0.05, sec / 3));
  },
  syncIdle() {
    gapOver();
    if (audio && !audio.paused) audio.pause();
    else setPlaybackState(playbackNow());
    rateOwner.setNudge(1, 'sync idle');
    setOwnerSound(null);
  },
  media(): SessionMedia {
    const el = audio;
    const want = rateTarget(heardSound());
    return {
      // (a song whose file never came is not in the element)
      sid: fileSeq === loadSeq ? (state.session?.sid ?? null) : null,
      t: el ? el.currentTime : 0,
      paused: el ? el.paused : true,
      ended: el ? el.ended : false,
      seeking: el ? el.seeking : false,
      ready: el ? el.readyState >= 3 : false,
      duration: el && Number.isFinite(el.duration) ? el.duration : 0,
      rate: want.rate,
      keepPitch: want.preservesPitch,
      nudge: rateOwner.nudge,
      latency: outputDelay(),
      ownPlaying: side.kind === 'own' && (state.playing || ownStarts > 0),
    };
  },
});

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
  setPlaybackState(playbackNow());
  updatePositionState();
}
/** In a session the next song follows by itself: until then, or for GAP_MAX_MS, the phone is told that it plays. */
const GAP_MAX_MS = 15_000;
let gapUntil = 0;
let gapTimer: ReturnType<typeof setTimeout> | undefined;
function songGap() {
  if (!governed()) return;
  gapUntil = Date.now() + GAP_MAX_MS;
  clearTimeout(gapTimer);
  gapTimer = setTimeout(() => setPlaybackState(playbackNow()), GAP_MAX_MS + 50);
}
function gapOver() {
  clearTimeout(gapTimer);
  gapUntil = 0;
}
const playbackNow = (): MediaSessionPlaybackState => ((audio && !audio.paused) || Date.now() < gapUntil ? 'playing' : 'paused');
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
/**
 * Each tab saves its own queue (`resume:<tab>`), so reloading one of two tabs brings back that tab's queue. A new tab
 * starts from the one that saved last (`lastTab`), as a closed and reopened app always did.
 */
type Resume = { queue: QueueState; position: number; source: SourceKind; at?: number };
export const LAST_TAB_KEY = 'lastTab';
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
  // M13 WP-D: session songs are never saved; in session mode the own queue (set aside) is what a reload finds.
  const a = aside();
  const r: Resume = a ? { queue: a.queue, position: a.position, source: a.source } : { queue: state.queue, position, source: state.source };
  void libraryDb().then((d) => {
    if (tabId()) ((r.at = Date.now()), void d.put('meta', tabId(), LAST_TAB_KEY));
    return d.put('meta', r satisfies Resume, tabKey('resume'));
  });
  saveKeys(r.queue);
}
/** The songs (trackKey) behind the saved queue's file ids, saved when the list changes: a folder that was linked again
 * gives every file a new id, and the queue must still find its songs. */
let keysOf: QueueState['items'] | null = null;
function saveKeys(q: QueueState) {
  if (keysOf === q.items) return;
  keysOf = q.items;
  const byId = tracksById();
  const keys: Record<string, string> = {};
  for (const id of [...q.items.map((x) => x.id), ...q.source]) {
    const t = byId.get(id);
    if (t) keys[id] = t.trackKey;
  }
  if (Object.keys(keys).length) void libraryDb().then((d) => d.put('meta', keys, tabKey('resumeKeys'))).catch(() => {});
}
/** This tab's own record, else the one of the tab that saved last, else the one from before tabs had ids. */
async function saved(name: 'resume' | 'resumeKeys'): Promise<unknown> {
  const d = await libraryDb();
  if (!tabId()) return d.get('meta', name);
  const last = (await d.get('meta', LAST_TAB_KEY)) as string | undefined;
  return (await d.get('meta', tabKey(name))) ?? (last ? await d.get('meta', tabKey(name, last)) : undefined) ?? d.get('meta', name);
}
/** Queues of tabs that were closed for good: a closed tab can be opened again, so they stay a week. */
const KEEP_MS = 7 * 86_400_000;
export async function forgetClosedTabs(now = Date.now()): Promise<void> {
  if (!tabId()) return;
  const d = await libraryDb();
  const keep = (await otherTabs()).add(tabId()).add(String(await d.get('meta', LAST_TAB_KEY)));
  for (const k of (await d.getAllKeys('meta')).map(String)) {
    const tab = k.startsWith('resume:') ? k.slice('resume:'.length) : null;
    if (!tab || keep.has(tab)) continue;
    const r = (await d.get('meta', k)) as Resume | undefined;
    if (now - (r?.at ?? 0) > KEEP_MS) for (const name of ['resume', 'resumeKeys']) await d.delete('meta', tabKey(name, tab));
  }
}
async function findAgain(q: QueueState): Promise<QueueState> {
  const shown = tracksById();
  const ids = [...new Set([...q.items.map((x) => x.id), ...q.source])];
  if (ids.every((id) => shown.has(id))) return q;
  const keys = ((await saved('resumeKeys').catch(() => null)) ?? {}) as Record<string, string>;
  const byKey = new Map([...shown.values()].map((t) => [t.trackKey, trackId(t)]));
  const to = new Map<string, string>();
  for (const id of ids) {
    const key = shown.has(id) ? null : (keyOfCopy(id) ?? keys[id]);
    const now = key ? byKey.get(key) : undefined;
    if (now) to.set(id, now);
  }
  if (!to.size) return q;
  return mapIds(q, (id) => to.get(id) ?? id);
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
  const r = (await saved('resume')) as { queue?: unknown; position?: unknown } | undefined;
  if (!r || loadSeq !== seq || state.queue !== q0) return;
  let q = await findAgain(migrateQueue(r.queue));
  if (loadSeq !== seq || state.queue !== q0) return;
  let position = typeof r.position === 'number' && Number.isFinite(r.position) ? r.position : 0;
  const byId = tracksById();
  if (!q.current) {
    if (q.items.length) set({ queue: q });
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
      const src = await sourceFor(t);
      if (loadSeq !== seq) return void src.revoke(); // a song was started while the file was read
      fileSeq = seq;
      takeSource(el, src);
      newFile();
      el.currentTime = position;
    } catch (e) {
      // A deleted file: skip to the next playable song, still paused. Otherwise the play button tries again (and may ask).
      if (isMissingFile(e)) await skipOver(trackId(t), false, undefined, t.title);
    }
  }
}
if (typeof window !== 'undefined') {
  // M14 leftovers: the IndexedDB write below is async and may not land before the page is gone; the journal write is
  // synchronous (localStorage). visibilitychange to hidden is the last event a phone reliably fires (pagehide often
  // does not come when a backgrounded tab is killed).
  const journalNow = () => {
    if (tracker) journalCheckpoint(tracker.checkpoint(Date.now()));
  };
  window.addEventListener('pagehide', () => {
    saveResume();
    journalNow();
    if (tracker) void libraryDb().then((d) => d.put('meta', tracker!.checkpoint(Date.now()), tabKey('currentPlay')));
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) journalNow();
  });
  window.setInterval(() => state.playing && saveResume(), 5000);
}

// ---------- keyboard ----------
export function handlePlayerKey(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return false;
  // (a slider keeps its arrows, but Space does nothing on it: after moving the volume, Space still plays and pauses)
  const slider = el?.tagName === 'INPUT' && (el as HTMLInputElement).type === 'range';
  if (el && !(slider && e.code === 'Space') && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return false;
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
