/**
 * WAV (RIFF, PCM) writer, hand-written: 16-bit or 24-bit little-endian integer samples, interleaved. Float input is
 * clamped to [-1, 1] and rounded (no dither: the render is already limited at -1 dBFS). Files over 4 GB are refused
 * (RIFF sizes are 32-bit; a stereo 48 kHz 24-bit song would need ~4 hours to get there).
 *
 *   "RIFF" <size> "WAVE"  "fmt " 16  fmt=1 ch rate byteRate blockAlign bits   "data" <size> samples...
 */
export type PcmBits = 16 | 24;

export function wavHeader(frames: number, channels: number, rate: number, bits: PcmBits): Uint8Array {
  const bytes = bits / 8;
  const data = frames * channels * bytes;
  if (data + 36 > 0xffffffff) throw new Error('This song is too long for a WAV file. Choose Opus instead.');
  const h = new DataView(new ArrayBuffer(44));
  const tag = (at: number, s: string) => [...s].forEach((c, i) => h.setUint8(at + i, c.charCodeAt(0)));
  tag(0, 'RIFF');
  h.setUint32(4, 36 + data, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  h.setUint32(16, 16, true);
  h.setUint16(20, 1, true); // PCM
  h.setUint16(22, channels, true);
  h.setUint32(24, rate, true);
  h.setUint32(28, rate * channels * bytes, true);
  h.setUint16(32, channels * bytes, true);
  h.setUint16(34, bits, true);
  tag(36, 'data');
  h.setUint32(40, data, true);
  return new Uint8Array(h.buffer);
}

/** Interleave and convert frames [from, to) of the channels into PCM bytes. */
export function pcmBytes(channels: readonly Float32Array[], from: number, to: number, bits: PcmBits): Uint8Array<ArrayBuffer> {
  const ch = channels.length, bytes = bits / 8;
  const out = new Uint8Array((to - from) * ch * bytes);
  const max = bits === 16 ? 32767 : 8388607;
  let o = 0;
  for (let i = from; i < to; i++) {
    for (let c = 0; c < ch; c++) {
      const x = channels[c][i];
      const v = x >= 1 ? max : x <= -1 ? -max - 1 : Math.round(x * max) | 0;
      out[o++] = v & 0xff;
      out[o++] = (v >> 8) & 0xff;
      if (bytes === 3) out[o++] = (v >> 16) & 0xff;
    }
  }
  return out;
}

/**
 * The whole file as a Blob, built in slices so a long song never needs one giant array, yielding between slices so the
 * page stays responsive. `progress` gets 0-1; `signal` stops it.
 */
export async function encodeWav(
  channels: readonly Float32Array[],
  frames: number,
  rate: number,
  bits: PcmBits,
  opts: { progress?: (f: number) => void; signal?: AbortSignal } = {},
): Promise<Blob> {
  const parts: BlobPart[] = [wavHeader(frames, channels.length, rate, bits) as Uint8Array<ArrayBuffer>];
  const step = rate * 10;
  for (let f = 0; f < frames; f += step) {
    opts.signal?.throwIfAborted();
    parts.push(pcmBytes(channels, f, Math.min(frames, f + step), bits));
    opts.progress?.(Math.min(1, (f + step) / frames));
    await new Promise((r) => setTimeout(r, 0));
  }
  return new Blob(parts, { type: 'audio/wav' });
}
