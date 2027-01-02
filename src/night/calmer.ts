/**
 * "Get calmer on the way": the songs that wait, from livelier to gentler, until the music stops. Nothing is brought in and
 * nothing leaves. Pure; the energy is what the sound profile measured (understand/similar.ts).
 */
export type Waiting = { id: string; artist: string; /** How long it will play. */ sec: number; /** 0 to 1; null: not measured. */ energy: number | null };
/** With fewer measured songs there is no way down to go. */
export const ENOUGH = 5;

/** The new order of `songs`, or null when too few are measured. `sec`: how long the music still plays after this song. */
export function calmer(songs: readonly Waiting[], now: number | null, sec: number): string[] | null {
  type Song = Waiting & { energy: number };
  const known = songs.filter((s): s is Song => s.energy !== null);
  if (known.length < ENOUGH) return null;
  const up = known.map((s) => s.energy).sort((a, b) => a - b);
  const calm = up[Math.floor((up.length - 1) / 4)], from = Math.max(calm, now ?? up[up.length >> 1]);
  // Which songs: for each moment the one nearest to the wanted energy, until the time is full. The liveliest stay behind.
  const total = Math.min(sec, known.reduce((n, s) => n + s.sec, 0));
  const pool = new Set(known), way: Song[] = [];
  for (let t = 0; t < total && pool.size; ) {
    const want = from + (calm - from) * (t / total);
    let best: Song | null = null;
    for (const s of pool) if (!best || Math.abs(s.energy - want) < Math.abs(best.energy - want)) best = s;
    pool.delete(best!);
    way.push(best!);
    t += Math.max(1, best!.sec);
  }
  way.sort((a, b) => b.energy - a.energy);
  // No artist twice in a row, where a neighbour of nearly the same energy can go between.
  for (let i = 1; i + 1 < way.length; i++) {
    if (way[i].artist !== way[i - 1].artist) continue;
    const k = way.findIndex((s, j) => j > i && s.artist !== way[i].artist && way[i].energy - s.energy < 0.15);
    if (k > 0) way.splice(i, 0, ...way.splice(k, 1));
  }
  const first = new Set(way.map((s) => s.id));
  return [...way.map((s) => s.id), ...songs.filter((s) => !first.has(s.id)).map((s) => s.id)];
}
