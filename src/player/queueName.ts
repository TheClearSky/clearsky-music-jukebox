/**
 * What a queue is called. It is its own thing, apart from the playlists: only while it holds exactly the songs of one
 * (in any order) it goes by that name. Else "Custom mix of X, Y" when up to three playlists together hold every song of
 * it, or just "Custom mix".
 */
export type NamedList<R = unknown> = { name: string; keys: readonly string[]; ref?: R };
export type QueueName<R = unknown> = { kind: 'list'; name: string; ref?: R } | { kind: 'mix'; of: string[] };
export const MIX_OF = 3;

/** `lists`: the likeliest first (the list it was started from, then the saved ones, folders last). */
export function nameQueue<R>(songs: readonly string[], lists: readonly NamedList<R>[]): QueueName<R> {
  const want = new Set(songs);
  if (!want.size) return { kind: 'mix', of: [] };
  const sets = lists.map((l) => ({ l, in: new Set(l.keys.filter((k) => want.has(k))), size: new Set(l.keys).size }));
  const whole = sets.find((s) => s.size === want.size && s.in.size === want.size);
  if (whole) return { kind: 'list', name: whole.l.name, ...(whole.l.ref === undefined ? {} : { ref: whole.l.ref }) };
  const left = new Set(want);
  const of: string[] = [];
  while (left.size && of.length < MIX_OF) {
    let best: { name: string; hits: string[] } | null = null;
    for (const s of sets) {
      if (of.includes(s.l.name)) continue;
      const hits = [...s.in].filter((k) => left.has(k));
      if (hits.length > (best?.hits.length ?? 0)) best = { name: s.l.name, hits };
    }
    if (!best) break;
    of.push(best.name);
    best.hits.forEach((k) => left.delete(k));
  }
  return { kind: 'mix', of: left.size ? [] : of };
}
export const queueNameText = (n: QueueName) => (n.kind === 'list' ? n.name : n.of.length ? `Custom mix of ${n.of.join(', ')}` : 'Custom mix');
