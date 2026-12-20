import { tooLongToAnalyse } from '@/analysis/heavy';
import { useSyncExternalStore } from 'react';
import { readTrackFile } from '@/analysis/files';
import { createJobQueue, type AnalysisQueue, type QueueState } from '@/analysis/queue';
import { libraryDb, libraryStore } from '@/library/store';
import { models } from '@/models/manager';
import { CLAP_AUDIO, CLAP_TEXT } from '@/models/registry';
import { prefs } from '@/prefs/prefs';
import { clearEmbeddings, putEmbedding } from '../cache';
import { EMBED_RECIPE, meanOfUnit, normalise, windowStarts, type StoredEmbedding } from '../embedding';
import { exclusive, heavyTurn } from '../schedule';
import { readableKeys } from '../signalService';
import { CLAP_MODEL_TAG, understandIndex } from '../soundIndex';
import { embedAudioWindows, embedTexts, terminateClap } from './clapClient';

/**
 * M5 WP2: CLAP audio embeddings in the background (Settings switch `clapAudio`, OFF by default). Runs only while the
 * switch is on AND the model is downloaded. One song at a time, in idle moments, never together with the sound
 * profiler (shared lock). Per song: decode at 48 kHz, six 10 s windows (embedding.ts), mean of the window vectors.
 */
export const CLAP_SR = 48_000;
const WIN_SEC = 10;

const trackByKey = (key: string) => libraryStore.get().tracks.find((t) => t.trackKey === key && !t.unplayable) ?? null;

/** Decode a file to 48 kHz mono and cut the windows (each its own buffer, so they can be transferred). */
export async function clapWindows(file: Blob): Promise<{ windows: Float32Array[]; durationSec: number }> {
  const ctx = new OfflineAudioContext(1, 1, CLAP_SR);
  const buf = await ctx.decodeAudioData(await file.arrayBuffer());
  const chans = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
  const len = WIN_SEC * CLAP_SR;
  const windows = windowStarts(buf.duration, 6, WIN_SEC).map((s) => {
    const a = Math.floor(s * CLAP_SR);
    const w = new Float32Array(Math.min(len, buf.length - a));
    for (const ch of chans) for (let i = 0; i < w.length; i++) w[i] += ch[a + i] / chans.length;
    return w;
  });
  return { windows, durationSec: buf.duration };
}

export type ClapTiming = { decodeMs: number; inferMs: number; loadMs: number; windows: number };
let lastTiming: ClapTiming | null = null;
/** The last song's timings (Settings shows them; the measurement script reads them). */
export const lastClapTiming = () => lastTiming;

/** Embed one file (used by the queue and by the measurement page). */
export async function embedFile(file: Blob, trackKey: string): Promise<StoredEmbedding> {
  const t0 = performance.now();
  const { windows } = await clapWindows(file);
  const decodeMs = Math.round(performance.now() - t0);
  const n = windows.length;
  const r = await embedAudioWindows(windows);
  lastTiming = { decodeMs, inferMs: r.ms, loadMs: r.loadMs, windows: n };
  return { trackKey, model: CLAP_MODEL_TAG, recipe: EMBED_RECIPE, vec: meanOfUnit(r.vecs), windows: n, at: Date.now(), ms: r.ms };
}

let queue: AnalysisQueue<StoredEmbedding> | null = null;
export function clapQueue(): AnalysisQueue<StoredEmbedding> {
  return (queue ??= createJobQueue<StoredEmbedding>({
    isDone: async (key) => understandIndex().snapshot().vecs.has(key),
    analyse: (key, signal) =>
      exclusive(async () => {
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        const t = trackByKey(key);
        if (!t || tooLongToAnalyse(t)) return 'skip' as const;
        const file = await readTrackFile(t, { prompt: false }).catch(() => null);
        if (!file) return 'skip' as const;
        return embedFile(file, key);
      }),
    save: async (e) => {
      await putEmbedding(await libraryDb(), e);
      understandIndex().putEmbedding(e);
    },
    idle: () => heavyTurn(),
  }));
}

const canRun = () => prefs.get().clapAudio && models().isReady(CLAP_AUDIO.id);

/** Queue every readable song without an embedding. */
export async function queueMissingEmbeddings(): Promise<number> {
  if (!canRun()) return 0;
  const snap = await understandIndex().load();
  const keys = (await readableKeys()).filter((k) => !snap.vecs.has(k));
  if (keys.length) clapQueue().enqueue(keys);
  return keys.length;
}

export function requestEmbedding(trackKey: string): void {
  if (canRun()) clapQueue().enqueue([trackKey], { front: true });
}

let started = false;
/** Wire the CLAP queue to its switch, the model's download state and the library (idempotent). */
export function startClap(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  let running = false;
  const sync = () => {
    const ok = canRun();
    if (ok && !running) {
      running = true;
      clapQueue().resume();
      void queueMissingEmbeddings().catch(() => {});
    } else if (!ok && running) {
      running = false;
      clapQueue().pause();
      clapQueue().clear();
      terminateClap();
    }
  };
  prefs.subscribe(sync);
  models().subscribe(sync);
  void models().refresh(CLAP_AUDIO.id).then(sync).catch(() => {});
  void models().refresh(CLAP_TEXT.id).catch(() => {});
  let lastLib = libraryStore.get();
  libraryStore.subscribe(() => {
    const lib = libraryStore.get();
    if (lib.tracks === lastLib.tracks && lib.folders === lastLib.folders) return;
    lastLib = lib;
    if (running && lib.ready && !lib.scan) void queueMissingEmbeddings().catch(() => {});
  });
}

/** The user deleted the sound model: its vectors go too (they cannot be compared with another model's). */
export async function forgetEmbeddings(): Promise<void> {
  clapQueue().pause();
  clapQueue().clear();
  terminateClap();
  await clearEmbeddings(await libraryDb());
  understandIndex().clearEmbeddings();
}

export function useClapQueue(): QueueState {
  const q = clapQueue();
  return useSyncExternalStore(q.subscribe, q.state);
}

/* ---------------- text ---------------- */

const textCache = new Map<string, Float32Array>();
/**
 * A description as a CLAP vector: the mean of the text itself and "<text> music" (a small prompt ensemble), unit
 * length. Needs the `clapText` switch on and the words model downloaded.
 */
export async function embedDescription(text: string): Promise<Float32Array> {
  const q = text.trim().toLowerCase();
  const hit = textCache.get(q);
  if (hit) return hit;
  if (!prefs.get().clapText) throw new Error('Search by description is off (Settings).');
  if (!models().isReady(CLAP_TEXT.id)) throw new Error('The words model is not downloaded yet (Settings).');
  const r = await embedTexts([q, `${q} music`]);
  const v = normalise(meanOfUnit(r.vecs));
  if (textCache.size > 50) textCache.delete(textCache.keys().next().value!);
  textCache.set(q, v);
  return v;
}
