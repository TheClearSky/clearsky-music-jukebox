// M5 signal maths off the main thread: one decoded song in, its sound profile (and the M9 analysis when it has none
// yet) out, from ONE shared STFT. One song per worker; the client terminates it after the answer (frees the arrays).
import { analysePcm, type SongWords } from '@/analysis/analyse';
import { frameFeatures, toWorkingRate, WORK_SR } from '@/analysis/features';
import type { SongAnalysis } from '@/analysis/model';
import { loadEars } from '@/analysis/parts/ears';
import { profileFromFeatures, type SoundProfile } from './profile';

export type SignalRequest = { pcm: Float32Array; sampleRate: number; trackKey: string; analysis: Pick<SongAnalysis, 'bpm' | 'bpmConf'> | null; words: SongWords | null };
export type SignalReply = { type: 'done'; analysis: SongAnalysis | null; profile: SoundProfile; featuresMs: number } | { type: 'error'; message: string };

const post = (m: SignalReply) => (self as unknown as { postMessage(message: SignalReply): void }).postMessage(m);

self.onmessage = async (event: MessageEvent<SignalRequest>) => {
  try {
    const { pcm, sampleRate, trackKey, analysis, words } = event.data;
    const t0 = performance.now();
    const x = toWorkingRate(pcm, sampleRate);
    const f = frameFeatures(x, WORK_SR);
    const featuresMs = Math.round(performance.now() - t0);
    const made = analysis ? null : analysePcm(x, WORK_SR, trackKey, { features: f, words, ears: await loadEars() });
    post({ type: 'done', analysis: made, profile: profileFromFeatures(f, x, analysis ?? made!, trackKey), featuresMs });
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
