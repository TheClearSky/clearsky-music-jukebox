import { createFx } from '@/player/fx';
import type { Sound } from '@/player/sound';
import type { DownloadFormat } from './naming';
import { encodeOpusWebm } from './opus';
import { fadeCutTail, renderFrames, renderPlan, trimEnd, type RenderPlan } from './plan';
import { encodeWav } from './wav';

/**
 * M14 item 1, "download a song with effects". The seam (local now; the remote session-library path calls the same
 * function once M13 brings the bytes over):
 *
 *   renderWithEffects(file or blob, sound settings, { format, includeSpeedPitch }) -> Blob
 *
 *   bytes --decodeAudioData at outRate/speed--> samples --(read as outRate)--> createFx (the SAME graph as live
 *   playback, fx.ts) --OfflineAudioContext--> stereo float --> WAV (wav.ts) or Opus/WebM (opus.ts + webm.ts)
 *
 * Decoding and the offline render run on the browser's audio threads; the main thread only copies samples and
 * encodes WAV in 10 s slices (yielding between them). Cancel through `signal` (stops at the next progress mark).
 */
export type Phase = 'read' | 'decode' | 'render' | 'encode';
export type RenderOpts = {
  format: DownloadFormat;
  /** DL2 "Include speed and pitch" (default true). */
  includeSpeedPitch?: boolean;
  /** Output rate for WAV (default: 48000; the dialog passes the song's own rate). Opus is always 48000. */
  sampleRate?: number;
  signal?: AbortSignal;
  /** `overall` 0-1 across all phases; `phase` says which step runs. */
  onProgress?: (overall: number, phase: Phase) => void;
};
export type Rendered = { channels: Float32Array[]; frames: number; rate: number; plan: RenderPlan; songFrames: number };

const SPAN: Record<Phase, [number, number]> = { read: [0, 0.04], decode: [0.04, 0.2], render: [0.2, 0.8], encode: [0.8, 1] };
const MARKS = 50;

const aborted = (signal?: AbortSignal) => signal?.reason ?? new DOMException('Cancelled', 'AbortError');

function validRate(r: number | undefined): number {
  return r && Number.isFinite(r) && r >= 8000 && r <= 192000 ? Math.round(r) : 48000;
}

/** Decode + run the fx chain offline. Returns the trimmed stereo samples (exported for the measurements). */
export async function renderAudio(source: Blob, settings: Sound, opts: Omit<RenderOpts, 'format'> & { outRate?: number } = {}): Promise<Rendered> {
  const { signal } = opts;
  const report = (phase: Phase, f: number) => opts.onProgress?.(SPAN[phase][0] + (SPAN[phase][1] - SPAN[phase][0]) * Math.min(1, Math.max(0, f)), phase);
  const plan = renderPlan(settings, { includeSpeedPitch: opts.includeSpeedPitch !== false, outRate: validRate(opts.outRate ?? opts.sampleRate) });

  report('read', 0);
  const bytes = await source.arrayBuffer();
  signal?.throwIfAborted();
  report('decode', 0);
  // Decoding at outRate / speed and then reading the samples at outRate is the speed change (see plan.ts).
  let decoded: AudioBuffer | null = await new OfflineAudioContext(1, 1, plan.decodeRate).decodeAudioData(bytes);
  signal?.throwIfAborted();
  report('decode', 1);

  const songFrames = decoded.length;
  const total = renderFrames(songFrames, plan);
  const off = new OfflineAudioContext(2, total, plan.outRate);
  const buf = new AudioBuffer({ length: songFrames, numberOfChannels: decoded.numberOfChannels, sampleRate: plan.outRate });
  for (let c = 0; c < decoded.numberOfChannels; c++) buf.copyToChannel(decoded.getChannelData(c), c);
  decoded = null;

  const fx = createFx(off, { pitch: plan.pitchSemitones !== 0 });
  const pitchOk = await fx.ready;
  if (plan.pitchSemitones !== 0 && !pitchOk) throw new Error('This browser cannot shift pitch offline. Untick "Include speed and pitch", or try Chrome.');
  fx.apply(plan.fx, true);
  await fx.graphReady();
  const src = new AudioBufferSourceNode(off, { buffer: buf });
  src.connect(fx.input);
  fx.output.connect(off.destination);
  src.start(0);

  // Progress (and the only way to stop an offline render): suspend at marks; a cancelled render is never resumed.
  let stop: ((e: unknown) => void) | null = null;
  const cancelled = new Promise<never>((_, reject) => (stop = reject));
  let prev = 0;
  for (let k = 1; k < MARKS; k++) {
    const t = (Math.floor((total * k) / MARKS / 128) * 128) / plan.outRate;
    if (t <= prev) continue;
    prev = t;
    void off.suspend(t).then(() => {
      if (signal?.aborted) return stop?.(aborted(signal));
      report('render', k / MARKS);
      void off.resume();
    });
  }
  const onAbort = () => stop?.(aborted(signal));
  signal?.addEventListener('abort', onAbort, { once: true });
  let out: AudioBuffer;
  try {
    out = await Promise.race([off.startRendering(), cancelled]);
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  report('render', 1);
  const channels = [out.getChannelData(0), out.getChannelData(1)];
  fadeCutTail(channels, songFrames, plan);
  return { channels, frames: trimEnd(channels, songFrames, plan.outRate), rate: plan.outRate, plan, songFrames };
}

/** The seam: one song's bytes + sound settings -> an encoded file. */
export async function renderWithEffects(source: Blob, settings: Sound, opts: RenderOpts): Promise<Blob> {
  const outRate = opts.format === 'opus' ? 48000 : validRate(opts.sampleRate);
  const r = await renderAudio(source, settings, { ...opts, outRate });
  return encodeRendered(r, opts);
}

export async function encodeRendered(r: Rendered, opts: Pick<RenderOpts, 'format' | 'signal' | 'onProgress'>): Promise<Blob> {
  const progress = (f: number) => opts.onProgress?.(SPAN.encode[0] + (SPAN.encode[1] - SPAN.encode[0]) * f, 'encode');
  progress(0);
  const blob =
    opts.format === 'opus'
      ? await encodeOpusWebm(r.channels, r.frames, { progress, signal: opts.signal })
      : await encodeWav(r.channels, r.frames, r.rate, opts.format === 'wav24' ? 24 : 16, { progress, signal: opts.signal });
  progress(1);
  return blob;
}
