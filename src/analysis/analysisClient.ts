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

export function analyseInWorker(pcm: Float32Array, trackKey: string, words: SongWords | null, signal?: AbortSignal): Promise<SongAnalysis> {
  const worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module', name: 'song-analysis' });
  return new Promise<SongAnalysis>((resolve, reject) => {
    const stop = () => {
      worker.terminate();
      reject(new DOMException('Analysis cancelled', 'AbortError'));
    };
    if (signal?.aborted) return stop();
    signal?.addEventListener('abort', stop, { once: true });
    worker.onmessage = (e: MessageEvent<AnalysisReply>) => {
      signal?.removeEventListener('abort', stop);
      worker.terminate();
      if (e.data.type === 'done') resolve(e.data.analysis);
      else reject(new Error(e.data.message));
    };
    worker.onerror = (e) => {
      signal?.removeEventListener('abort', stop);
      worker.terminate();
      reject(new Error(e.message || 'The analyser stopped unexpectedly.'));
    };
    const req: AnalysisRequest = { pcm, sampleRate: WORK_SR, trackKey, words };
    worker.postMessage(req, [pcm.buffer]);
  });
}

export async function analyseFile(file: Blob, trackKey: string, words: SongWords | null, signal?: AbortSignal): Promise<SongAnalysis> {
  const pcm = await decodeToMono(file);
  if (signal?.aborted) throw new DOMException('Analysis cancelled', 'AbortError');
  return analyseInWorker(pcm, trackKey, words, signal);
}
