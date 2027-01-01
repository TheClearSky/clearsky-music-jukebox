// The song-structure analyser off the main thread (M9). One song per worker: the client terminates it after the
// answer, so the PCM and the feature arrays are freed at once (low-memory phones).
// (No `/// <reference lib="webworker" />`: it clashes with the DOM lib the app compiles with.)
import { analysePcm, type SongWords } from './analyse';
import type { SongAnalysis } from './model';
import { loadEars } from './parts/ears';

export type AnalysisRequest = { pcm: Float32Array; sampleRate: number; trackKey: string; words: SongWords | null };
export type AnalysisReply = { type: 'done'; analysis: SongAnalysis } | { type: 'error'; message: string };

const post = (m: AnalysisReply) => (self as unknown as { postMessage(message: AnalysisReply): void }).postMessage(m);

self.onmessage = async (event: MessageEvent<AnalysisRequest>) => {
  try {
    const { pcm, sampleRate, trackKey, words } = event.data;
    post({ type: 'done', analysis: analysePcm(pcm, sampleRate, trackKey, { words, ears: await loadEars() }) });
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
