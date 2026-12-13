import { useSyncExternalStore } from 'react';
import { folderPermission } from '@theclearsky/easy-folder-management-ui';
import type { Track } from '@/library/model';
import { libraryDb, libraryStore, sessionFiles } from '@/library/store';
import { models } from '@/models/manager';
import { prefs } from '@/prefs/prefs';
import { putRecord } from '../cache';
import { lyricsStore } from '../store';
import { WHISPER, WHISPER_REPO } from './model';
import { cleanSegments, segmentsToLrc } from './segments';
import type { WhisperReply, WhisperRequest } from './whisper.worker';

/**
 * "Transcribe this song" (M4 WP3). Runs only when Settings "Make lyrics with an AI model" is on, only on a PC with
 * WebGPU, and only when the user presses the button. The first press downloads the model through M5's manager (the
 * button says the size first). The song is decoded to 16 kHz mono here, transcribed in a worker, cleaned of Whisper's
 * music hallucinations, and cached as source 'whisper' ("auto-transcribed, may be wrong").
 */
export type TranscribePhase = 'idle' | 'downloading' | 'loading-model' | 'decoding' | 'transcribing' | 'done' | 'error';
export type TranscribeState = { phase: TranscribePhase; trackKey: string | null; progress: number; message: string | null };
const IDLE: TranscribeState = { phase: 'idle', trackKey: null, progress: 0, message: null };
let state = IDLE;
const listeners = new Set<() => void>();
const set = (p: Partial<TranscribeState>) => ((state = { ...state, ...p }), listeners.forEach((l) => l()));
export const transcriber = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};
export const useTranscriber = () => useSyncExternalStore(transcriber.subscribe, transcriber.get);

/* ---------------- where it may run ---------------- */

let gpu: boolean | null = null;
function probeGpu() {
  const nav = navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } };
  if (!nav.gpu) return void (gpu = false);
  void nav.gpu
    .requestAdapter()
    .then((a) => (gpu = Boolean(a)))
    .catch(() => (gpu = false))
    .finally(() => listeners.forEach((l) => l()));
}
const isPhone = () => {
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  return nav.userAgentData?.mobile ?? /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
};
/** Can this device transcribe? A reason when not (shown under the button). */
export function whisperSupport(): { ok: boolean; reason: string | null } {
  if (typeof navigator === 'undefined') return { ok: false, reason: 'not in this browser' };
  if (isPhone()) return { ok: false, reason: 'PC only (a phone would take 15 to 20 minutes a song)' };
  if (gpu === null) probeGpu();
  if (gpu === false) return { ok: false, reason: 'this browser does not offer WebGPU (the graphics chip), which Whisper needs' };
  return { ok: true, reason: null };
}

/* ---------------- audio ---------------- */

async function audioFile(t: Track): Promise<File> {
  const session = sessionFiles.get(t.folderId)?.get(t.fileKey);
  if (session) return session;
  const folder = libraryStore.get().folders.find((f) => f.id === t.folderId);
  if (!folder?.handle) throw new Error('open the music folder again first');
  // Inside the button's click, so the browser may ask for the folder permission.
  if ((await folderPermission(folder.handle, false, 'read')) !== 'granted' && (await folderPermission(folder.handle, true, 'read')) !== 'granted') {
    throw new Error('permission to read the music folder was not given');
  }
  let dir: FileSystemDirectoryHandle = folder.handle;
  for (const p of t.fileKey.split('/').slice(0, -1)) dir = await dir.getDirectoryHandle(p);
  return (await dir.getFileHandle(t.fileKey.split('/').pop()!)).getFile();
}

/** Decode to 16 kHz mono (what Whisper hears). decodeAudioData resamples to the context's rate. */
export async function decode16k(bytes: ArrayBuffer): Promise<Float32Array> {
  const ctx = new OfflineAudioContext(1, 1, 16000);
  const buf = await ctx.decodeAudioData(bytes);
  const out = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < ch.length; i++) out[i] += ch[i] / buf.numberOfChannels;
  }
  return out;
}

/* ---------------- worker ---------------- */

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, (r: WhisperReply) => void>();
function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module', name: 'whisper' });
  worker.onmessage = (e: MessageEvent<WhisperReply>) => waiting.get(e.data.id)?.(e.data);
  worker.onerror = (e) => {
    for (const [id, cb] of waiting) cb({ id, type: 'error', message: e.message || 'the model stopped (out of memory?)', blocked: [] });
    waiting.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}
/** Free the GPU memory: the worker goes away after each song (loading again takes seconds from the cache). */
function dropWorker() {
  worker?.terminate();
  worker = null;
}

export type TranscribeResult = { lrc: string; lines: number; loadMs: number; runMs: number; decodeMs: number; text: string };

/** Transcribe 16 kHz audio (also the dev measuring hook). */
export function runWhisper(audio: Float32Array, onProgress?: (phase: TranscribePhase, p: number) => void): Promise<Omit<TranscribeResult, 'decodeMs'>> {
  const id = nextId++;
  const sec = audio.length / 16000;
  return new Promise((resolve, reject) => {
    waiting.set(id, (r) => {
      if (r.type === 'progress') return onProgress?.(r.phase, r.progress);
      waiting.delete(id);
      if (r.type === 'result') {
        const lrc = segmentsToLrc(r.segments, sec);
        resolve({ lrc, lines: cleanSegments(r.segments, sec).length, loadMs: r.loadMs, runMs: r.runMs, text: r.text });
      } else if (r.type === 'error') reject(new Error(r.blocked.length ? `missing model files (${r.blocked.map((u) => (import.meta.env.DEV ? u : u.split('/').pop())).join(', ')})` : r.message));
    });
    getWorker().postMessage({ id, type: 'transcribe', audio } satisfies WhisperRequest, [audio.buffer]);
  });
}

/** The button: download (first time), decode, transcribe, cache, show. */
export async function transcribe(t: Track): Promise<void> {
  if (state.phase !== 'idle' && state.phase !== 'done' && state.phase !== 'error') return;
  if (!prefs.get().lyricsModel || !whisperSupport().ok) return;
  set({ phase: 'downloading', trackKey: t.trackKey, progress: 0, message: null });
  const m = models();
  const unsub = m.subscribe(() => {
    const s = m.status(WHISPER.id);
    if (state.phase === 'downloading' && s.total) set({ progress: s.loaded / s.total });
  });
  try {
    const file = await audioFile(t); // first: it may need the folder permission while the click still counts
    if (!m.isReady(WHISPER.id) && (await m.refresh(WHISPER.id)).state !== 'ready') {
      if (!(await m.download(WHISPER.id))) throw new Error(m.status(WHISPER.id).error ?? 'the download stopped');
    }
    unsub();
    set({ phase: 'decoding', progress: 0 });
    const t0 = performance.now();
    const audio = await decode16k(await file.arrayBuffer());
    const decodeMs = Math.round(performance.now() - t0);
    const r = await runWhisper(audio, (phase, p) => set({ phase, progress: p }));
    dropWorker();
    if (!r.lines) throw new Error('no words were heard in this song');
    await putRecord(await libraryDb(), { trackKey: t.trackKey, source: 'whisper', found: true, synced: r.lrc, plain: null, model: `${WHISPER_REPO}@q4f16` });
    set({ phase: 'done', progress: 1 });
    console.info(`[lyrics] transcribed "${t.title}" in ${Math.round(r.runMs / 100) / 10} s (model load ${r.loadMs} ms, decode ${decodeMs} ms), ${r.lines} lines`);
    await lyricsStore.refresh();
  } catch (e) {
    unsub();
    dropWorker();
    set({ phase: 'error', message: e instanceof Error ? e.message : String(e) });
  }
}

/** Turning the switch off: is there a download to offer deleting? */
export async function whisperDownloaded(): Promise<number> {
  const s = await models().refresh(WHISPER.id);
  return s.state === 'ready' || s.state === 'partial' ? s.loaded : 0;
}
export const deleteWhisper = () => models().remove(WHISPER.id);

// Dev server only: measure Whisper on a song URL (the M4 measuring script uses it).
if (import.meta.env.DEV && typeof window !== 'undefined')
  (window as unknown as { __whisper: unknown }).__whisper = {
    download: () => models().download(WHISPER.id),
    status: () => models().status(WHISPER.id),
    async run(url: string) {
      const t0 = performance.now();
      const audio = await decode16k(await (await fetch(url)).arrayBuffer());
      const decodeMs = Math.round(performance.now() - t0);
      const sec = audio.length / 16000;
      const r = await runWhisper(audio);
      dropWorker();
      return { ...r, decodeMs, sec };
    },
  };
