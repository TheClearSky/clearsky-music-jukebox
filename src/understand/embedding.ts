/**
 * M5 CLAP embeddings: what is stored per song, and the small vector maths shared by the worker, the index and tests.
 */
export const EMBED_DIM = 512;
/** Bump when the windowing recipe changes (old embeddings are then made again). */
export const EMBED_RECIPE = 1;

export type StoredEmbedding = {
  trackKey: string;
  /** Model id from the registry + its revision, e.g. "clap-audio@e9fd5ac". Embeddings of another model are ignored. */
  model: string;
  recipe: number;
  /** L2-normalised mean of the window embeddings. */
  vec: Float32Array;
  windows: number;
  at: number;
  /** Inference time for all windows (decode excluded), ms. */
  ms: number;
};

/** In place: scale to unit length (a zero vector stays zero). */
export function normalise(v: Float32Array): Float32Array {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  const k = s > 0 ? 1 / Math.sqrt(s) : 0;
  for (let i = 0; i < v.length; i++) v[i] *= k;
  return v;
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

/** Mean of unit vectors, normalised again (the song's embedding from its windows). */
export function meanOfUnit(vs: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(vs[0]?.length ?? EMBED_DIM);
  for (const v of vs) {
    const u = normalise(Float32Array.from(v));
    for (let i = 0; i < out.length; i++) out[i] += u[i];
  }
  return normalise(out);
}

/**
 * Where to take the windows: `n` windows of `winSec` seconds, centred at evenly spread points from 15 % to 80 % of
 * the song (intros and outros say little about a song's sound). Short songs get fewer windows; a song shorter than
 * one window gets one window at the start (the model pads it). Returns start times in seconds.
 */
export function windowStarts(durationSec: number, n = 6, winSec = 10): number[] {
  if (durationSec <= winSec) return [0];
  const k = Math.max(1, Math.min(n, Math.floor(durationSec / winSec)));
  const out: number[] = [];
  for (let i = 0; i < k; i++) {
    const c = durationSec * (k === 1 ? 0.5 : 0.15 + (0.65 * i) / (k - 1));
    out.push(Math.max(0, Math.min(durationSec - winSec, c - winSec / 2)));
  }
  return out;
}
