import url from './quick.wasm?url';

/**
 * The heavy loops of the song analysis as a small WebAssembly program, written in Rust (native/, built by scripts/quick.mjs).
 * Where a browser has no SIMD, the program did not arrive, or it fails (no memory left), `ask` answers null and the same work
 * is done in JavaScript: slower, same answers.
 */
type Raw = {
  memory: WebAssembly.Memory;
  room(bytes: number): number;
  done(at: number, bytes: number): void;
  clear(): void;
  frame_features(x: number, len: number): number;
  bands(x: number, len: number): number;
  bands_size(): number;
  open_model(at: number, len: number): void;
  hear(at: number, len: number): number;
  passages(name: number, long: number, x: number, wide: number, like: number, ch: number, start: number, n: number): number;
};
export type Quick = {
  /** onset, low onset, energy, bass, high (n each), then chroma and mfcc (n x 12 each). */
  features(pcm: Float32Array, n: number): Float32Array[];
  bands(pcm: Float32Array): Uint8Array;
  /** The song model's file; it is needed for the two below. */
  model(file: ArrayBuffer): void;
  hear(mel: Uint8Array): Float32Array;
  passages(family: string, x: Float32Array, wide: number, like: Float32Array, ch: number, start: readonly number[], dur: number): { z: Float32Array; bar: Float32Array; pair: Float32Array };
  memory(): number;
};

/** How many numbers `bands` has for so many samples (parts/bands.ts: 320 of 441 samples stay, 80 numbers for every 320). */
const bandsOf = (samples: number) => { const n = Math.floor((samples * 320) / 441); return n < 1024 ? 0 : (Math.floor(n / 320) + 1) * 80; };
/** Takes the program's module or its bytes. */
export function makeQuick(program: BufferSource | WebAssembly.Module): Quick {
  const e = new WebAssembly.Instance(program instanceof WebAssembly.Module ? program : new WebAssembly.Module(program)).exports as unknown as Raw;
  /** Lays the lists into the program's memory, calls, and gives the memory back. */
  const lend = <T>(lists: (Float32Array | Float64Array | Uint8Array)[], call: (at: number[]) => T): T => {
    const at = lists.map((x) => e.room(x.byteLength));
    lists.forEach((x, i) => new Uint8Array(e.memory.buffer).set(new Uint8Array(x.buffer, x.byteOffset, x.byteLength), at[i]));
    const r = call(at);
    lists.forEach((x, i) => e.done(at[i], x.byteLength));
    return r;
  };
  /** Copies of the answer's parts, one after the other. */
  const take = (from: number, sizes: number[]) => {
    const out = sizes.map((n) => {
      const v = new Float32Array(e.memory.buffer, from, n).slice();
      from += n * 4;
      return v;
    });
    e.clear();
    return out;
  };
  return {
    features: (pcm, n) => lend([pcm], ([x]) => take(e.frame_features(x, pcm.length), [n, n, n, n, n, n * 12, n * 12])),
    bands: (pcm) => lend([pcm], ([x]) => {
      const at = e.bands(x, pcm.length), size = e.bands_size();
      // (a program that heard only a part of the song would give a wrong answer without an error)
      if (size !== bandsOf(pcm.length)) throw new Error(`quick: ${size} bands for ${pcm.length} samples`);
      return new Uint8Array(e.memory.buffer, at, size).slice();
    }),
    model: (file) => lend([new Uint8Array(file)], ([x]) => e.open_model(x, file.byteLength)),
    hear: (mel) => lend([mel], ([x]) => take(e.hear(x, mel.length), [Math.floor(mel.length / 800) * 96])[0]),
    passages(family, x, wide, like, ch, start, dur) {
      const n = start.length, name = new TextEncoder().encode(family);
      const [z, bar, pair] = lend([name, x, like, Float64Array.from([...start, dur])], ([a, b, c, d]) => take(e.passages(a, name.length, b, wide, c, ch, d, n), [n * 22, n * 4, n * n]));
      return { z, bar, pair };
    },
    memory: () => e.memory.buffer.byteLength,
  };
}
let here: Quick | null = null;
/** What the program says; null when it is not there. One that failed once is not asked again: its memory can be in any state. */
export function ask<T>(question: (q: Quick) => T): T | null {
  if (!here) return null;
  try {
    return question(here);
  } catch {
    here = null;
    return null;
  }
}
export const setQuick = (q: Quick | null) => void (here = q);

let coming: Promise<boolean> | null = null;
/** Longer than this is not waited for 50 kB: the JavaScript way has done half a song by then. */
const LIMIT_MS = 8000;
/** Nothing is fetched in this worker. */
export const noQuick = () => void (coming = Promise.resolve(false));
/** Fetches the program once; every way this can fail leaves the JavaScript way. True: it is here. */
export const loadQuick = (): Promise<boolean> =>
  (coming ??= (async () => {
    try {
      const r = await fetch(url, { cache: 'force-cache', signal: AbortSignal.timeout(LIMIT_MS) });
      if (r.ok) here = makeQuick(await WebAssembly.compile(await r.arrayBuffer()));
    } catch {
      here = null;
    }
    return !!here;
  })());
