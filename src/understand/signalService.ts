import { tooLongToAnalyse } from '@/analysis/heavy';
import { useSyncExternalStore } from 'react';
import { decodeToMono } from '@/analysis/analysisClient';
import { analysisQueue } from '@/analysis/analysisService';
import { getAnalysis, putAnalysis } from '@/analysis/cache';
import { WORK_SR } from '@/analysis/features';
import type { SongWords } from '@/analysis/analyse';
import { readTrackFile } from '@/analysis/files';
import type { SongAnalysis } from '@/analysis/model';
import { createJobQueue, type AnalysisQueue, type QueueState } from '@/analysis/queue';
import { wordsOf } from '@/analysis/words';
import { folderPermission } from '@theclearsky/easy-folder-management-ui';
import { libraryDb, libraryStore, sessionFiles } from '@/library/store';
import { playerStore } from '@/player/player';
import { prefs } from '@/prefs/prefs';
import { getProfile, putProfile } from './cache';
import { understandIndex } from './soundIndex';
import type { SoundProfile } from './profile';
import { exclusive, heavyTurn } from './schedule';
import type { SignalReply, SignalRequest } from './signal.worker';

/**
 * M5 "signal maths" (Settings switch `signalMaths`, ON by default, no download): a background queue that gives every
 * song a sound profile. Songs are read only when the folder permission is already granted (the background never
 * prompts). A song without an M9 analysis gets one from the same decode, saved in the M9 store and announced to the
 * M9 hooks, so the analyser never runs twice for it.
 */
export type SignalResult = { trackKey: string; profile: SoundProfile; analysis: SongAnalysis | null; decodeMs: number; featuresMs: number };

const trackByKey = (key: string) => libraryStore.get().tracks.find((t) => t.trackKey === key && !t.unplayable) ?? null;

export function profileInWorker(pcm: Float32Array, trackKey: string, analysis: SignalRequest['analysis'], words: SongWords | null, signal?: AbortSignal): Promise<Extract<SignalReply, { type: 'done' }>> {
  const worker = new Worker(new URL('./signal.worker.ts', import.meta.url), { type: 'module', name: 'sound-profile' });
  return new Promise((resolve, reject) => {
    const stop = () => {
      worker.terminate();
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    if (signal?.aborted) return stop();
    signal?.addEventListener('abort', stop, { once: true });
    const end = () => (signal?.removeEventListener('abort', stop), worker.terminate());
    worker.onmessage = (e: MessageEvent<SignalReply>) => {
      end();
      if (e.data.type === 'done') resolve(e.data);
      else reject(new Error(e.data.message));
    };
    worker.onerror = (e) => {
      end();
      reject(new Error(e.message || 'The sound profiler stopped unexpectedly.'));
    };
    const req: SignalRequest = { pcm, sampleRate: WORK_SR, trackKey, analysis, words };
    worker.postMessage(req, [pcm.buffer]);
  });
}

let queue: AnalysisQueue<SignalResult> | null = null;
export function signalQueue(): AnalysisQueue<SignalResult> {
  return (queue ??= createJobQueue<SignalResult>({
    isDone: async (key) => !!(await getProfile(await libraryDb(), key)),
    analyse: (key, signal) =>
      exclusive(async () => {
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        const t = trackByKey(key);
        if (!t || tooLongToAnalyse(t)) return 'skip' as const;
        const file = await readTrackFile(t, { prompt: false }).catch(() => null);
        if (!file) return 'skip' as const;
        const db = await libraryDb();
        const cached = await getAnalysis(db, key);
        const t0 = performance.now();
        const pcm = await decodeToMono(file);
        const decodeMs = Math.round(performance.now() - t0);
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        const r = await profileInWorker(pcm, key, cached && { bpm: cached.bpm, bpmConf: cached.bpmConf }, cached ? null : await wordsOf(db, t), signal);
        return { trackKey: key, profile: r.profile, analysis: r.analysis, decodeMs, featuresMs: r.featuresMs };
      }),
    save: async (r) => {
      const db = await libraryDb();
      if (r.analysis) {
        await putAnalysis(db, r.analysis);
        analysisQueue().announce(r.analysis);
      }
      await putProfile(db, r.profile);
      understandIndex().putProfile(r.profile);
    },
    idle: () => heavyTurn(),
  }));
}

/**
 * Songs readable right now without a prompt: the folder permission is granted (asked fresh: playing a song may have
 * granted it since the library loaded), or the folder was opened this visit.
 */
export async function readableKeys(): Promise<string[]> {
  const lib = libraryStore.get();
  const ok = new Set<string>();
  for (const f of lib.folders) {
    if (f.handle) {
      const st = await folderPermission(f.handle, false, 'read').catch(() => 'denied');
      if (st === 'granted') ok.add(f.id);
    } else if (sessionFiles.has(f.id)) ok.add(f.id);
  }
  return lib.tracks.filter((t) => !t.unplayable && !tooLongToAnalyse(t) && ok.has(t.folderId)).map((t) => t.trackKey);
}

/** Queue every readable song without a profile (cheap: one key scan, no per-song waits for finished songs). */
export async function queueMissingProfiles(): Promise<number> {
  if (!prefs.get().signalMaths) return 0;
  const db = await libraryDb();
  const have = new Set(await db.getAllKeys('profiles'));
  const keys = (await readableKeys()).filter((k) => !have.has(k));
  if (keys.length) signalQueue().enqueue(keys);
  return keys.length;
}

/** Ask for one song's profile soon (a song the user is looking at). */
export function requestProfile(trackKey: string): void {
  if (prefs.get().signalMaths) signalQueue().enqueue([trackKey], { front: true });
}

let started = false;
/** Wire the queue to the switch and the library (idempotent; the app calls it once at boot). */
export function startSignalMaths(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  let on = prefs.get().signalMaths;
  let lastLib = libraryStore.get();
  const kick = () => void queueMissingProfiles().catch(() => {});
  prefs.subscribe(() => {
    const now = prefs.get().signalMaths;
    if (now === on) return;
    on = now;
    if (on) (signalQueue().resume(), kick());
    else (signalQueue().pause(), signalQueue().clear());
  });
  // New songs, a rescan, or a folder that became readable (the user clicked Reconnect or played a song).
  libraryStore.subscribe(() => {
    const lib = libraryStore.get();
    if (lib.tracks === lastLib.tracks && lib.folders === lastLib.folders) return;
    lastLib = lib;
    if (lib.ready && !lib.scan) kick();
  });
  // Playing a song may have just granted the folder permission: look again (at most once a minute).
  let lastTrack = playerStore.get().track, lastKick = 0;
  playerStore.subscribe(() => {
    const t = playerStore.get().track;
    if (t === lastTrack) return;
    lastTrack = t;
    if (Date.now() - lastKick > 60_000) (lastKick = Date.now()), kick();
  });
  if (libraryStore.get().ready) kick();
}

export function useSignalQueue(): QueueState {
  const q = signalQueue();
  return useSyncExternalStore(q.subscribe, q.state);
}
