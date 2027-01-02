import type { SongWords } from './analyse';
import { downmix, WORK_SR } from './features';
import type { SongAnalysis } from './model';
import type { AnalysisReply, AnalysisRequest } from './analysis.worker';

/**
 * Decode on the main thread (Chrome has no OfflineAudioContext in workers), straight to the working rate: an
 * OfflineAudioContext at 22.05 kHz resamples while it decodes. The mono PCM is then transferred (not copied) to a
 * fresh worker that runs the analysis and is terminated after its answer.
 */
export async function decodeToMono(file: Blob): Promise<Float32Array> {
  const ctx = new OfflineAudioContext(1, 1, WORK_SR);
  const buf = await ctx.decodeAudioData(await file.arrayBuffer());
  const channels = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
  const mono = downmix(channels);
  // getChannelData returns views into the AudioBuffer; copy a single channel so the transfer does not detach it.
  return channels.length === 1 ? mono.slice() : mono;
}

/** A program that did not come is left alone for this long: every song has a worker of its own, and each would wait the same
 *  8 seconds for it. (One that failed in the middle of a song is asked again with the next: that costs no wait.) */
const AWAY_MS = 600_000;
let awayUntil = 0;

/** One song, one worker. */
export function askWorker(song: Omit<AnalysisRequest, 'sampleRate' | 'plain'>, name: string, signal?: AbortSignal): Promise<Extract<AnalysisReply, { type: 'done' }>> {
  const worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module', name: 'song-analysis' });
  return new Promise((resolve, reject) => {
    const stop = () => {
      worker.terminate();
      reject(new DOMException(`${name} cancelled`, 'AbortError'));
    };
    if (signal?.aborted) return stop();
    signal?.addEventListener('abort', stop, { once: true });
    const end = () => (signal?.removeEventListener('abort', stop), worker.terminate());
    worker.onmessage = (e: MessageEvent<AnalysisReply>) => {
      end();
      if (e.data.came === false) awayUntil = Date.now() + AWAY_MS;
      if (e.data.type === 'done') resolve(e.data);
      else reject(new Error(e.data.message));
    };
    worker.onerror = (e) => {
      end();
      reject(new Error(e.message || `${name} stopped unexpectedly.`));
    };
    const req: AnalysisRequest = { ...song, sampleRate: WORK_SR, plain: Date.now() < awayUntil };
    worker.postMessage(req, [song.pcm.buffer]);
  });
}
export const analyseInWorker = (pcm: Float32Array, trackKey: string, words: SongWords | null, signal?: AbortSignal): Promise<SongAnalysis> => askWorker({ pcm, trackKey, words }, 'The analyser', signal).then((r) => r.analysis!);

export async function analyseFile(file: Blob, trackKey: string, words: SongWords | null, signal?: AbortSignal): Promise<SongAnalysis> {
  const pcm = await decodeToMono(file);
  if (signal?.aborted) throw new DOMException('Analysis cancelled', 'AbortError');
  return analyseInWorker(pcm, trackKey, words, signal);
}
