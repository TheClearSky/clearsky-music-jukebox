import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { emptyQueue, extendList, migrateQueue, next, playAll, type QueueState } from '@/player/queue';
import { estimateKey, loudness, onsetRate, PROFILE_VERSION, STEREO_OFFSET, type SoundProfile } from '@/understand/profile';
import { meanOfUnit, normalise, windowStarts } from '@/understand/embedding';
import { autoPlaylists, featureStats, moreLikeThis, radioBatch, rankByText, rng, similarity, tempoDistance, type Item } from '@/understand/similar';
import { createModelManager, type CacheLike } from '@/models/manager';
import { CLAP_AUDIO, CLAP_TEXT, filesOf, ONNX_RUNTIME, registerModel } from '@/models/registry';

/* ---------------- fakes ---------------- */

/** A unit vector pointing mostly along axis `axis`, nudged along `nudge` (for controlled cosine similarities). */
function vec(axis: number, nudge = 0, amount = 0): Float32Array {
  const v = new Float32Array(16);
  v[axis] = 1;
  if (amount) v[nudge] = amount;
  return normalise(v);
}
function profile(key: string, o: Partial<SoundProfile> = {}): SoundProfile {
  return {
    v: PROFILE_VERSION, trackKey: key, at: 0, ms: 0, durationSec: 200, bpm: 120, bpmConf: 0.9, lufs: -10, lra: 6, bright: -20, onsetRate: 3, dense: 0.6, bass: -8,
    timbre: new Array(24).fill(0), chroma: new Array(12).fill(1 / 12), key: null, ...o,
  };
}
const item = (key: string, artist: string, v?: Float32Array, p?: SoundProfile, title = key): Item => ({ key, artist, title, vec: v ?? null, profile: p ?? null });

/* ---------------- queue: radio entry point ---------------- */

describe('extendList (radio top-up) never reorders the user queue', () => {
  const base = (): QueueState => {
    let q = playAll(emptyQueue(), ['a', 'b', 'c', 'd'], { shuffle: false, label: 'Radio · A', origin: 'radio' });
    q = { ...q, upNext: ['x', 'y'] }; // Added by you
    q = next(q, false); // x plays (Added by you first)
    return q;
  };
  it('appends to the end of the List and of Left only', () => {
    const q = base();
    const r = extendList(q, ['e', 'f']);
    expect(r.current).toBe(q.current);
    expect(r.upNext).toEqual(q.upNext);
    expect(r.history).toEqual(q.history);
    expect(r.remaining).toEqual([...q.remaining, 'e', 'f']);
    expect(r.source).toEqual([...q.source, 'e', 'f']);
    expect(r.roundPlayed).toEqual(q.roundPlayed);
  });
  it('keeps the order of Left even when shuffled', () => {
    const q = { ...base(), shuffle: true, remaining: ['d', 'b', 'c'] };
    expect(extendList(q, ['e']).remaining).toEqual(['d', 'b', 'c', 'e']);
  });
  it('never adds a song already in the List, a removed one, or twice', () => {
    const q = { ...base(), removed: ['c'], remaining: ['b', 'd'] };
    const r = extendList(q, ['a', 'c', 'e', 'e', 'b']);
    expect(r.remaining).toEqual(['b', 'd', 'e']);
    expect(r.source.filter((x) => x === 'e')).toHaveLength(1);
    expect(r.removed).toEqual(['c']);
  });
  it('returns the same object when nothing is new, and leaves an ended list ended', () => {
    const q = base();
    expect(extendList(q, ['a', 'b'])).toBe(q);
    const ended = { ...q, ended: true, remaining: [] };
    const r = extendList(ended, ['z']);
    expect(r.ended).toBe(true);
    expect(r.remaining).toEqual([]);
  });
  it('the radio origin survives a reload', () => {
    expect(migrateQueue(JSON.parse(JSON.stringify(base()))).origin).toBe('radio');
  });
});

/* ---------------- similarity ---------------- */

describe('more like this', () => {
  const seed = item('s', 'Seed Artist', vec(0));
  const pool: Item[] = [
    seed,
    item('a1', 'A', vec(0, 1, 0.2)), // very close
    item('a2', 'A', vec(0, 1, 0.3)),
    item('a3', 'A', vec(0, 1, 0.35)), // third by artist A: capped
    item('b1', 'B', vec(0, 2, 0.5)),
    item('c1', 'C', vec(3)), // unrelated
    item('dup', 'Seed Artist', vec(0), undefined, 's (Official Video)'), // another copy of the seed
    item('n', 'N'), // nothing measured
  ];
  const st = featureStats([]);
  it('ranks by the sound-model vectors, caps two per artist, skips the seed and its copies', () => {
    const hits = moreLikeThis(seed, pool, st, { limit: 10 });
    const keys = hits.map((h) => h.key);
    expect(keys.slice(0, 3)).toEqual(['a1', 'a2', 'b1']);
    expect(keys).not.toContain('a3');
    expect(keys).not.toContain('s');
    expect(keys).not.toContain('dup');
    expect(keys).not.toContain('n');
    expect(keys[keys.length - 1]).toBe('c1');
    expect(hits[0].by).toBe('sound-model');
  });
  it('falls back to signal maths when there are no vectors, and says so', () => {
    const fast = profile('f', { bpm: 174, lufs: -6, onsetRate: 7, bright: -12 });
    const near = profile('near', { bpm: 172, lufs: -6.5, onsetRate: 6.5, bright: -13 });
    const half = profile('half', { bpm: 87, lufs: -7, onsetRate: 6, bright: -14 }); // half tempo: close in feel, a bit further in sound
    const calm = profile('calm', { bpm: 70, lufs: -18, onsetRate: 1, bright: -30 });
    const ps = [fast, near, half, calm];
    const st2 = featureStats(ps);
    const hits = moreLikeThis(item('f', 'F', undefined, fast), ps.map((p) => item(p.trackKey, p.trackKey.toUpperCase(), undefined, p)), st2);
    expect(hits.map((h) => h.key)).toEqual(['near', 'half', 'calm']);
    expect(hits.every((h) => h.by === 'signal')).toBe(true);
  });
  it('mixes both when both exist', () => {
    const p = profile('x');
    expect(similarity(item('x', 'X', vec(0), p), item('y', 'Y', vec(0), profile('y')), featureStats([p]))?.by).toBe('both');
  });
  it('tempo distance is octave-aware', () => {
    expect(tempoDistance(120, 60)).toBeCloseTo(0, 6);
    expect(tempoDistance(120, 240)).toBeCloseTo(0, 6);
    expect(tempoDistance(120, 170)).toBeCloseTo(0.5, 1);
  });
});

describe('radio batches', () => {
  const seed = item('s', 'S', vec(0));
  const pool: Item[] = [seed];
  for (let i = 0; i < 30; i++) pool.push(item(`k${i}`, `Artist ${i % 6}`, vec(0, 1 + (i % 5), 0.1 + i * 0.03)));
  const st = featureStats([]);
  it('gives n songs, never a used one, never the same artist twice in a row, at most two per artist', () => {
    const used = new Set(['s', 'k0', 'k1']);
    const b = radioBatch(seed, null, pool, st, { n: 10, used, random: rng(7) });
    expect(b).toHaveLength(10);
    expect(b.some((k) => used.has(k))).toBe(false);
    const artistOf = (k: string) => pool.find((p) => p.key === k)!.artist;
    for (let i = 1; i < b.length; i++) expect(artistOf(b[i])).not.toBe(artistOf(b[i - 1]));
    const per = new Map<string, number>();
    for (const k of b) per.set(artistOf(k), (per.get(artistOf(k)) ?? 0) + 1);
    expect(Math.max(...per.values())).toBeLessThanOrEqual(2);
  });
  it('is repeatable with the same random seed and draws from the closest songs', () => {
    const a = radioBatch(seed, null, pool, st, { n: 5, used: new Set(['s']), random: rng(3) });
    const b = radioBatch(seed, null, pool, st, { n: 5, used: new Set(['s']), random: rng(3) });
    expect(a).toEqual(b);
    // Everything comes from the best 4n = 20 (the far end of the pool never plays first).
    const ranked = moreLikeThis(seed, pool, st, { limit: 100, perArtist: 100 }).map((h) => h.key);
    for (const k of a) expect(ranked.indexOf(k)).toBeLessThan(20);
  });
  it('drifts toward the last song', () => {
    const last = pool.find((p) => p.key === 'k29')!;
    const b = radioBatch(seed, last, pool, st, { n: 3, used: new Set(['s', 'k29']), random: rng(1) });
    expect(b).not.toContain('k29');
    expect(b).toHaveLength(3);
  });
});

describe('search by description and auto playlists', () => {
  it('ranks songs by the text vector, leaving out songs without a vector', () => {
    const t = vec(2);
    const hits = rankByText(t, [item('a', 'A', vec(2, 0, 0.1)), item('b', 'B', vec(0)), item('c', 'C')]);
    expect(hits.map((h) => h.key)).toEqual(['a', 'b']);
  });
  it('makes energy, calm and tempo playlists from profiles', () => {
    const ps: SoundProfile[] = [];
    for (let i = 0; i < 40; i++) ps.push(profile(`p${i}`, { lufs: -20 + i * 0.4, onsetRate: 1 + i * 0.15, bright: -30 + i * 0.4, dense: 0.3 + i * 0.015, bass: -14 + i * 0.2, bpm: 70 + i * 3, bpmConf: i % 10 === 5 ? 0.2 : 0.9 }));
    const lists = autoPlaylists(ps);
    const hi = lists.find((l) => l.id === 'high-energy')!;
    const calm = lists.find((l) => l.id === 'calm')!;
    expect(hi.keys[0]).toBe('p39');
    expect(calm.keys[0]).toBe('p0');
    expect(hi.keys.some((k) => calm.keys.includes(k))).toBe(false);
    const fast = lists.find((l) => l.id === 'tempo-fast')!;
    expect(fast.keys.every((k) => ps.find((p) => p.trackKey === k)!.bpm >= 135)).toBe(true);
    // An untrusted beat (bpmConf 0.2) is in no tempo band.
    for (const l of lists.filter((x) => x.id.startsWith('tempo-'))) expect(l.keys).not.toContain('p35');
  });
});

/* ---------------- signal maths ---------------- */

describe('sound profile maths', () => {
  const sine = (fs: number, hz: number, amp: number, sec: number) => Float32Array.from({ length: fs * sec }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / fs));
  it('a 997 Hz full-scale sine reads -3.01 LUFS (BS.1770 reference) at 48 kHz and 22.05 kHz', () => {
    expect(loudness(sine(48000, 997, 1, 5), 48000, false).lufs).toBeCloseTo(-3.01, 1);
    expect(Math.abs(loudness(sine(22050, 997, 1, 5), 22050, false).lufs + 3.01)).toBeLessThan(0.25);
    // -20 dB quieter reads 20 LU lower; the stereo offset adds STEREO_OFFSET.
    expect(loudness(sine(48000, 997, 0.1, 5), 48000, false).lufs).toBeCloseTo(-23.01, 1);
    expect(loudness(sine(48000, 997, 1, 5), 48000).lufs).toBeCloseTo(-3.01 + STEREO_OFFSET, 1);
  });
  it('loudness range grows when a song has quiet and loud parts', () => {
    const fs = 22050;
    const steady = sine(fs, 440, 0.5, 30);
    const mixed = new Float32Array(fs * 30);
    for (let i = 0; i < mixed.length; i++) mixed[i] = (i < mixed.length / 2 ? 0.05 : 0.5) * Math.sin((2 * Math.PI * 440 * i) / fs);
    expect(loudness(steady, fs).lra).toBeLessThan(1);
    expect(loudness(mixed, fs).lra).toBeGreaterThan(15);
  });
  it('key: a C major chroma reads C major, an A minor one A minor; flat chroma gives no key', () => {
    const c = [5, 0.5, 2, 0.5, 4, 2.5, 0.5, 4.5, 0.5, 2, 0.5, 1.5];
    expect(estimateKey(c)).toMatchObject({ tonic: 0, mode: 'major' });
    const am = [3, 0.5, 2, 1, 2.5, 1.5, 0.5, 2.5, 0.5, 5, 0.5, 2];
    expect(estimateKey(am)).toMatchObject({ tonic: 9, mode: 'minor' });
    expect(estimateKey(new Array(12).fill(0))).toBeNull();
  });
  it('onset rate counts clicks per second', () => {
    const fps = 43;
    const env = new Float32Array(fps * 20);
    for (let i = 0; i < env.length; i += Math.round(fps / 4)) env[i] = 1; // four a second
    expect(onsetRate(env, fps, 20)).toBeCloseTo(4, 0);
  });
  it('CLAP windows: six spread through the song, one for a short song', () => {
    const w = windowStarts(200);
    expect(w).toHaveLength(6);
    expect(w[0]).toBeCloseTo(25, 0);
    expect(w[5]).toBeCloseTo(155, 0);
    for (const s of w) expect(s + 10).toBeLessThanOrEqual(200);
    expect(windowStarts(8)).toEqual([0]);
    expect(windowStarts(25)).toHaveLength(2);
  });
  it('the song vector is the normalised mean of unit window vectors', () => {
    const m = meanOfUnit([Float32Array.from([2, 0]), Float32Array.from([0, 5])]);
    expect(m[0]).toBeCloseTo(Math.SQRT1_2, 5);
    expect(m[1]).toBeCloseTo(Math.SQRT1_2, 5);
  });
});

/* ---------------- model manager ---------------- */

function fakeCache() {
  const store = new Map<string, Response>();
  const cache: CacheLike = {
    match: async (u) => store.get(u)?.clone(),
    put: async (u, r) => {
      // Like Cache.put: the body is read to the end.
      const buf = await r.arrayBuffer();
      store.set(u, new Response(buf, { headers: r.headers }));
    },
    delete: async (u) => store.delete(u),
  };
  return { store, cache };
}
const bodyOf = (n: number) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (let left = n; left > 0; left -= 1000) c.enqueue(new Uint8Array(Math.min(1000, left)));
      c.close();
    },
  });

describe('model manager', () => {
  const small = registerModel({ id: 'test-a', name: 'A', purpose: 'test', licence: 'MIT', host: 'test', files: [{ url: 'https://x/a.bin', bytes: 4000 }, { url: 'https://x/shared.bin', bytes: 2500 }] });
  registerModel({ id: 'test-b', name: 'B', purpose: 'test', licence: 'MIT', host: 'test', files: [{ url: 'https://x/b.bin', bytes: 1000 }, { url: 'https://x/shared.bin', bytes: 2500 }] });

  it('downloads only when asked, reports progress to the total, and is ready after', async () => {
    const { cache, store } = fakeCache();
    const fetched: string[] = [];
    const m = createModelManager({ openCache: async () => cache, fetch: async (u) => (fetched.push(u), new Response(bodyOf(u.endsWith('a.bin') ? 4000 : 2500))) });
    expect((await m.refresh(small.id)).state).toBe('absent');
    expect(fetched).toEqual([]); // looking never downloads
    const seen: number[] = [];
    m.subscribe(() => seen.push(m.status(small.id).loaded));
    expect(await m.download(small.id)).toBe(true);
    expect(m.status(small.id)).toMatchObject({ state: 'ready', loaded: 6500, total: 6500 });
    expect(store.size).toBe(2);
    expect(seen[seen.length - 1]).toBe(6500);
  });
  it('a cut-short download is deleted and reported', async () => {
    const { cache, store } = fakeCache();
    const m = createModelManager({ openCache: async () => cache, fetch: async () => new Response(bodyOf(10)) });
    expect(await m.download(small.id)).toBe(false);
    expect(m.status(small.id).state).toBe('error');
    expect(m.status(small.id).error).toMatch(/incomplete/);
    expect(store.size).toBe(0);
  });
  it('deleting one model keeps the files another ready model shares', async () => {
    const { cache, store } = fakeCache();
    const m = createModelManager({ openCache: async () => cache, fetch: async (u) => new Response(bodyOf(u.endsWith('a.bin') ? 4000 : u.endsWith('b.bin') ? 1000 : 2500)) });
    await m.download('test-a');
    await m.download('test-b');
    const freed = await m.remove('test-a');
    expect(freed).toBe(4000);
    expect([...store.keys()].sort()).toEqual(['https://x/b.bin', 'https://x/shared.bin']);
    expect(m.status('test-a').state).toBe('partial');
    expect(m.status('test-b').state).toBe('ready');
  });
  it('counts a shared file once in progress, and only frees what no kept model uses', async () => {
    const { cache } = fakeCache();
    const m = createModelManager({ openCache: async () => cache, fetch: async (u) => new Response(bodyOf(u.endsWith('a.bin') ? 4000 : u.endsWith('b.bin') ? 1000 : 2500)) });
    await m.refresh('test-a');
    await m.refresh('test-b');
    expect(m.progress(['test-a', 'test-b'])).toEqual({ got: 0, total: 7500, missing: 7500 });
    await m.download('test-a');
    expect(m.progress(['test-b'])).toEqual({ got: 2500, total: 3500, missing: 1000 });
    await m.download('test-b');
    expect(m.freeable(['test-b'])).toBe(1000);
    expect(m.freeable(['test-a', 'test-b'])).toBe(7500);
    await m.remove('test-b');
    await m.remove('test-a');
    expect(m.progress(['test-a', 'test-b']).got).toBe(0);
  });
  it('the registry lists the CLAP files once each with the shared engine, and its engine size matches the package', () => {
    const files = filesOf([CLAP_AUDIO.id, CLAP_TEXT.id]);
    expect(new Set(files.map((f) => f.url)).size).toBe(files.length);
    expect(files.filter((f) => f.url.endsWith('config.json') && !f.url.includes('tokenizer') && !f.url.includes('preprocessor'))).toHaveLength(1);
    const wasm = fileURLToPath(new URL('../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm', import.meta.url));
    expect(ONNX_RUNTIME.files[0].bytes).toBe(statSync(wasm).size);
    expect(CLAP_AUDIO.files.every((f) => f.url.includes(CLAP_AUDIO.revision!))).toBe(true);
  });
});
