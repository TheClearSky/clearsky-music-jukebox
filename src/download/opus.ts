import { muxWebmOpus, opusHead, type OpusPacket } from './webm';

/**
 * Opus in WebM through WebCodecs (the browser's own encoder, no dependency): AudioEncoder 'opus' at 48 kHz, then the
 * hand-written muxer (webm.ts). Fed in 1 s slices, waiting whenever the encoder has a backlog, so memory stays flat and
 * the page responsive (the encoding itself runs on the browser's codec thread).
 */
export const OPUS_BITRATE = 160_000;

export async function opusSupported(channels = 2): Promise<boolean> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return false;
  try {
    const r = await AudioEncoder.isConfigSupported({ codec: 'opus', sampleRate: 48000, numberOfChannels: channels, bitrate: OPUS_BITRATE });
    return r.supported === true;
  } catch {
    return false;
  }
}

export async function encodeOpusWebm(
  channels: readonly Float32Array[],
  frames: number,
  opts: { progress?: (f: number) => void; signal?: AbortSignal; bitrate?: number } = {},
): Promise<Blob> {
  const rate = 48000;
  const ch = channels.length;
  const packets: OpusPacket[] = [];
  let head: Uint8Array | null = null;
  let failure: unknown = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      packets.push({ data, timestamp: chunk.timestamp });
      const desc = meta?.decoderConfig?.description;
      if (!head && desc) head = ArrayBuffer.isView(desc) ? new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength).slice() : new Uint8Array(desc).slice();
    },
    error: (e) => void (failure = e),
  });
  try {
    enc.configure({ codec: 'opus', sampleRate: rate, numberOfChannels: ch, bitrate: opts.bitrate ?? OPUS_BITRATE });
    const step = rate; // 1 s per AudioData
    const plane = new Float32Array(step * ch);
    for (let f = 0; f < frames; f += step) {
      opts.signal?.throwIfAborted();
      if (failure) throw failure;
      const n = Math.min(step, frames - f);
      for (let c = 0; c < ch; c++) plane.set(channels[c].subarray(f, f + n), c * n);
      const data = new AudioData({ format: 'f32-planar', sampleRate: rate, numberOfFrames: n, numberOfChannels: ch, timestamp: Math.round((f / rate) * 1e6), data: plane.subarray(0, n * ch) });
      enc.encode(data);
      data.close();
      opts.progress?.(Math.min(1, (f + n) / frames));
      if (enc.encodeQueueSize > 4) await new Promise<void>((r) => enc.addEventListener('dequeue', () => r(), { once: true }));
    }
    await enc.flush();
    if (failure) throw failure;
  } finally {
    if (enc.state !== 'closed') enc.close();
  }
  // Chrome hands over the OpusHead; without one, libopus' default 6.5 ms look-ahead (312 samples) is the pre-skip.
  return muxWebmOpus(packets, { channels: ch, head: head ?? opusHead(ch, 312, rate), frames });
}
