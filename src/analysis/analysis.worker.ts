// The song-structure analyser off the main thread (M9), and the sound profile of M5 from the same numbers when it is asked
// for. One worker file for both: two were the same code twice in everybody's first download (60 kB). One song per worker:
// the client terminates it after the answer, so the PCM and the feature arrays are freed at once (low-memory phones).
// (No `/// <reference lib="webworker" />`: it clashes with the DOM lib the app compiles with.)
import { profileFromFeatures, type SoundProfile } from '@/understand/profile';
import { analysePcm, type SongWords } from './analyse';
import { frameFeatures, toWorkingRate, WORK_SR } from './features';
import type { SongAnalysis } from './model';
import { loadEars } from './parts/ears';
import { loadQuick, noQuick } from './quick/quick';

type Song = { pcm: Float32Array; sampleRate: number; trackKey: string; words: SongWords | null; /** The quick program did not come a short while ago: not waited for again (analysisClient.ts). */ plain?: boolean };
/** `known`: the analysis this song has already; null = make it too. */
export type AnalysisRequest = Song & { profile?: { known: Pick<SongAnalysis, 'bpm' | 'bpmConf'> | null } };
/** `came`: the quick program is here. */
export type AnalysisReply = { came?: boolean } & ({ type: 'done'; analysis: SongAnalysis | null; profile: SoundProfile | null; featuresMs: number } | { type: 'error'; message: string });

const post = (m: AnalysisReply) => (self as unknown as { postMessage(message: AnalysisReply): void }).postMessage(m);

self.onmessage = async (event: MessageEvent<AnalysisRequest>) => {
  let came: boolean | undefined;
  try {
    const { pcm, sampleRate, trackKey, words, plain, profile } = event.data;
    if (plain) noQuick();
    else came = await loadQuick();
    if (!profile) return post({ type: 'done', came, analysis: analysePcm(pcm, sampleRate, trackKey, { words, ears: await loadEars() }), profile: null, featuresMs: 0 });
    const t0 = performance.now();
    const x = toWorkingRate(pcm, sampleRate);
    const f = frameFeatures(x, WORK_SR);
    const featuresMs = Math.round(performance.now() - t0);
    const made = profile.known ? null : analysePcm(x, WORK_SR, trackKey, { features: f, words, ears: await loadEars() });
    post({ type: 'done', came, analysis: made, profile: profileFromFeatures(f, x, profile.known ?? made!, trackKey), featuresMs });
  } catch (error) {
    post({ type: 'error', came, message: error instanceof Error ? error.message : String(error) });
  }
};
