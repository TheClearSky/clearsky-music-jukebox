import { looksOggOpus } from '../bytes/oggIndex';
import type { EncodeAsk, EncodeReply } from './encode.worker';
import type { Kbps } from './level';

/** The owner's side: a lighter copy of one of its songs (encode.worker.ts does the work). Throws when there is none to be had. */
export const LIGHT_MIME = 'audio/ogg';
export const LONGEST_S = 12 * 60;
/** A song that is not Ogg Opus is decoded whole first: that much memory a phone has for shorter ones only. */
const PHONE_LONGEST_S = 6 * 60;
const PIECE_S = 10;

export class NoCopy extends Error {}
export const isPhone = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

let can: Promise<boolean> | null = null;
export const canEncode = (): Promise<boolean> =>
  (can ??= (async () => {
    if (typeof AudioEncoder === 'undefined' || typeof AudioDecoder === 'undefined' || typeof AudioData === 'undefined' || typeof Worker === 'undefined') return false;
    const r = await AudioEncoder.isConfigSupported({ codec: 'opus', sampleRate: 48_000, numberOfChannels: 2, bitrate: 64_000 });
    return r.supported === true;
  })().catch(() => false));

export async function encodeLight(blob: Blob, kbps: Kbps, sec: number, o: { careful: boolean; signal: AbortSignal }): Promise<Blob> {
  const isOgg = looksOggOpus(new Uint8Array(await blob.slice(0, 512).arrayBuffer()));
  let pcm: AudioBuffer | null = null;
  if (!isOgg) {
    if (/ogg/i.test(blob.type) || (await blob.slice(0, 4).text()) === 'OggS') throw new NoCopy('an unusual Ogg file');
    if (o.careful && sec > PHONE_LONGEST_S) throw new NoCopy('too long for a phone');
    // (the browser decodes on its own thread, at the encoder's rate)
    pcm = await new OfflineAudioContext(2, 1, 48_000).decodeAudioData(await blob.arrayBuffer());
    if (pcm.numberOfChannels > 2) throw new NoCopy('more than two channels');
    if (pcm.duration > LONGEST_S) throw new NoCopy('too long');
  }
  o.signal.throwIfAborted();
  const worker = new Worker(new URL('./encode.worker.ts', import.meta.url), { type: 'module', name: 'lighter-sound' });
  try {
    return await new Promise<Blob>((yes, no) => {
      let at = 0;
      const ask = (m: EncodeAsk, t: Transferable[] = []) => worker.postMessage(m, t);
      o.signal.addEventListener('abort', () => no(new NoCopy('not wanted any more')), { once: true });
      worker.onerror = () => no(new NoCopy('the worker did not start'));
      worker.onmessage = (e: MessageEvent<EncodeReply>) => {
        const m = e.data;
        if (m.t === 'no') return no(new NoCopy(m.why));
        if (m.t === 'done') return yes(new Blob(m.parts, { type: LIGHT_MIME }));
        const b = pcm!, n = Math.min(PIECE_S * 48_000, b.length - at), data = new Float32Array(n * b.numberOfChannels);
        for (let c = 0; c < b.numberOfChannels; c++) b.copyFromChannel(data.subarray(c * n, (c + 1) * n), c, at);
        at += n;
        ask({ t: 'piece', data, frames: n }, [data.buffer]);
      };
      if (pcm) ask({ t: 'pcm', channels: pcm.numberOfChannels, frames: pcm.length, kbps, careful: o.careful });
      else ask({ t: 'ogg', file: blob, kbps, careful: o.careful, maxSec: LONGEST_S });
    });
  } finally {
    worker.terminate();
  }
}
