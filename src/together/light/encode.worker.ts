import { eachPacket, oggIndex } from '../bytes/oggIndex';
import { oggOpus } from './ogg';

/**
 * A song as a lighter Ogg Opus file, off the main thread. An Ogg Opus song is read and decoded here, a second at a time; any other
 * one comes decoded, in pieces. `careful` (a phone): rests as long as it worked, so the music of that device has the time.
 */
export type EncodeAsk =
  | { t: 'ogg'; file: Blob; kbps: number; careful: boolean; maxSec: number }
  | { t: 'pcm'; channels: number; frames: number; kbps: number; careful: boolean }
  /** (one piece at a time: the next after `more`) */
  | { t: 'piece'; data: Float32Array<ArrayBuffer>; frames: number };
export type EncodeReply = { t: 'more' } | { t: 'done'; parts: Uint8Array<ArrayBuffer>[]; frames: number } | { t: 'no'; why: string };

const RATE = 48_000;
const me = self as unknown as { postMessage(m: EncodeReply, t?: Transferable[]): void; onmessage: ((e: MessageEvent<EncodeAsk>) => void) | null };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
class No extends Error {}

function encoder(channels: number, kbps: number, careful: boolean) {
  const packets: Uint8Array[] = [];
  let skip: number | null = null, failed: unknown = null, fed = 0, began = performance.now();
  const enc = new AudioEncoder({
    output(chunk, meta) {
      const b = new Uint8Array(chunk.byteLength);
      chunk.copyTo(b);
      packets.push(b);
      const d = meta?.decoderConfig?.description;
      if (skip === null && d) {
        const h = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d as ArrayBuffer);
        if (h.length >= 19) skip = h[10] | (h[11] << 8);
      }
    },
    error: (e) => void (failed = e),
  });
  enc.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: channels, bitrate: kbps * 1000, opus: { application: 'audio', frameDuration: 20_000, ...(careful ? { complexity: 5 } : {}) } } as AudioEncoderConfig);
  const feed = (data: Float32Array<ArrayBuffer>, frames: number) => {
    const d = new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfFrames: frames, numberOfChannels: channels, timestamp: Math.round((fed / RATE) * 1e6), data });
    fed += frames;
    enc.encode(d);
    d.close();
  };
  return {
    feed,
    async room() {
      while (enc.encodeQueueSize > 4) {
        if (failed) throw failed;
        await sleep(2);
      }
      if (failed) throw failed;
      const worked = performance.now() - began;
      if (careful && worked > 100) await sleep(Math.min(2000, worked));
      if (worked > 100) began = performance.now();
    },
    async end(): Promise<Uint8Array<ArrayBuffer>[]> {
      const frames = fed;
      feed(new Float32Array(960 * 2 * channels), 960 * 2); // (the encoder is some samples behind: these push the song's last ones out)
      await enc.flush();
      enc.close();
      if (failed) throw failed;
      if (skip === null) throw new No('the encoder does not say how much to skip');
      const out = oggOpus(packets, { channels, skip, frames, serial: 1 + Math.floor(Math.random() * 0x7ffffffe) });
      if (!out) throw new No('not every sample came out');
      return out;
    },
    close: () => enc.state !== 'closed' && enc.close(),
    get frames() {
      return fed;
    },
  };
}

async function ogg(m: EncodeAsk & { t: 'ogg' }) {
  const file = new Uint8Array(await m.file.arrayBuffer()), x = oggIndex(file);
  if (!x) throw new No('an unusual Ogg file');
  const skip = x.head[10] | (x.head[11] << 8), channels = x.head[9], frames = x.total - skip;
  if (x.head[16] || x.head[17]) throw new No('a file with its own gain');
  if (!(frames > 0) || frames / RATE > m.maxSec) throw new No('too long');
  const packets: Uint8Array[] = [], sizes: number[] = [];
  if (!eachPacket(file.subarray(x.at), (parts, len, n) => {
    const p = new Uint8Array(len);
    let at = 0;
    for (const q of parts) p.set(q, at), (at += q.length);
    packets.push(p);
    sizes.push(n);
  })) throw new No('an unusual Ogg file');
  const out = encoder(channels, m.kbps, m.careful);
  let failed: unknown = null;
  /** Samples still to leave out at the start, and to take after that. */
  let drop = (await skipsItself(x.head, channels, packets, sizes, skip)) ? 0 : skip, left = frames;
  const dec = new AudioDecoder({
    output(a) {
      try {
        const from = Math.min(drop, a.numberOfFrames), n = Math.min(left, a.numberOfFrames - from);
        drop -= from;
        if (n > 0) {
          const d = new Float32Array(n * channels);
          for (let c = 0; c < channels; c++) a.copyTo(d.subarray(c * n, (c + 1) * n), { planeIndex: c, format: 'f32-planar', frameOffset: from, frameCount: n });
          out.feed(d, n);
          left -= n;
        }
      } catch (e) {
        failed ??= e;
      } finally {
        a.close();
      }
    },
    error: (e) => void (failed = e),
  });
  try {
    dec.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: channels, description: x.head });
    let t = 0;
    for (let i = 0; i < packets.length; i++) {
      dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round((t / RATE) * 1e6), duration: Math.round((sizes[i] / RATE) * 1e6), data: packets[i] as Uint8Array<ArrayBuffer> }));
      t += sizes[i];
      if (i % 50) continue;
      while (dec.decodeQueueSize > 50 && !failed) await sleep(2);
      if (failed) throw failed;
      await out.room();
    }
    await dec.flush();
    if (failed) throw failed;
    if (left > 0) throw new No('not every sample came out');
    return { parts: await out.end(), frames };
  } finally {
    if (dec.state !== 'closed') dec.close();
    out.close();
  }
}
/** Does the browser leave out the samples the file says to skip by itself? (Asked of it: the first packets, counted.) */
async function skipsItself(head: Uint8Array, channels: number, packets: readonly Uint8Array[], sizes: readonly number[], skip: number): Promise<boolean> {
  if (!skip) return true;
  let came = 0, fed = 0, err: unknown = null;
  const d = new AudioDecoder({ output: (a) => ((came += a.numberOfFrames), a.close()), error: (e) => void (err = e) });
  d.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: channels, description: head as Uint8Array<ArrayBuffer> });
  for (let i = 0; i < packets.length && fed < skip + RATE / 4; i++) {
    d.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round((fed / RATE) * 1e6), data: packets[i] as Uint8Array<ArrayBuffer> }));
    fed += sizes[i];
  }
  await d.flush();
  d.close();
  if (err) throw err;
  if (came === fed) return false;
  if (came === fed - skip) return true;
  throw new No('the decoder counts in another way');
}

let pcm: { out: ReturnType<typeof encoder>; left: number } | null = null;
const reply = (work: Promise<void>) => void work.catch((e: unknown) => me.postMessage({ t: 'no', why: e instanceof No ? e.message : 'the browser could not do it' }));
me.onmessage = (e) => {
  const m = e.data;
  reply(
    (async () => {
      if (m.t === 'ogg') {
        const r = await ogg(m);
        return me.postMessage({ t: 'done', ...r }, r.parts.map((p) => p.buffer));
      }
      if (m.t === 'pcm') pcm = { out: encoder(m.channels, m.kbps, m.careful), left: m.frames };
      else if (pcm) {
        pcm.out.feed(m.data, m.frames);
        pcm.left -= m.frames;
        await pcm.out.room();
      }
      if (!pcm || pcm.left > 0) return me.postMessage({ t: 'more' });
      const frames = pcm.out.frames, parts = await pcm.out.end();
      me.postMessage({ t: 'done', parts, frames }, parts.map((p) => p.buffer));
    })(),
  );
};
