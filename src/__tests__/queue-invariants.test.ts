import { describe, expect, it } from 'vitest';
import * as Q from '@/player/queue';

/*
 * Property tests for the queue model (src/player/queue.ts) plus the scenarios they found (review 2026-12-12).
 * A seeded random walk of every queue action checks, after each step:
 *   - Left has no duplicates, no Removed, no Skipped song, nothing already played this round, nothing outside the List;
 *   - Now is never in Left (except while it is a replay that Previous walked back to);
 *   - the card's rows (`upcoming`, `upNextCount`) are exactly what Next plays, in that order (I4);
 *   - with Repeat all, the card's next-round preview is exactly the round the wrap starts (I4, D2).
 */
type S = Q.QueueState;

/** mulberry32, so every walk is reproducible from its seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const json = (x: unknown) => JSON.stringify(x);

function invariants(q: S): string[] {
  const errs: string[] = [];
  const dup = (a: string[]) => new Set(a).size !== a.length;
  if (dup(q.remaining)) errs.push('a song twice in Left');
  if (dup(q.roundPlayed)) errs.push('a song twice in roundPlayed');
  if (q.current && !q.forward.length && q.roundPlayed.includes(q.current) && q.remaining.includes(q.current)) errs.push('Now in Left');
  for (const x of q.remaining) {
    if (q.roundPlayed.includes(x)) errs.push(`Left song ${x} already played this round`);
    if (q.removed.includes(x)) errs.push(`Removed song ${x} in Left`);
    if (q.skipped.includes(x)) errs.push(`Skipped song ${x} in Left`);
    if (!q.source.includes(x)) errs.push(`Left song ${x} not in the List`);
  }
  if (q.history.length > 300) errs.push('history over its cap');
  if (q.ended || !q.current) return errs;
  // The card equals what plays: walk Next to the end of the rows.
  const card = Q.upcoming(q, Infinity);
  const v = Q.queueView(q);
  if (v.upNextCount !== card.length) errs.push(`upNextCount ${v.upNextCount} != ${card.length} rows`);
  let w: S = { ...q, repeat: q.repeat === 'one' ? 'off' : q.repeat };
  const played: string[] = [];
  for (let i = 0; i < card.length; i++) {
    w = Q.next(w, false);
    if (w.ended) break;
    played.push(w.current!);
  }
  if (json(played) !== json(card)) errs.push(`card ${json(card)} but Next plays ${json(played)}`);
  if (q.repeat === 'all' && v.end.kind === 'round') {
    const n = Q.next(w, false);
    const got = n.ended ? [] : [n.current!, ...n.remaining];
    if (json(got) !== json(v.end.ids)) errs.push(`preview ${json(v.end.ids)} but round ${n.round} plays ${json(got)}`);
  }
  return errs;
}

const LIST = ['s0', 's1', 's2', 's3', 's4', 's5', 's6'];

describe('queue properties (seeded random walks)', () => {
  it('every action keeps the invariants, and the card shows exactly what plays (1,500 walks of 60 steps)', () => {
    const fails: string[] = [];
    for (let seed = 1; seed <= 1500 && fails.length < 5; seed++) {
      const r = rng(seed);
      const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
      let q: S = Q.playAll(Q.emptyQueue(), LIST, { shuffle: r() < 0.5 }, seed);
      const log: string[] = [];
      for (let step = 0; step < 60; step++) {
        const rows = Q.queueRows(q).length;
        const s = seed + step;
        const acts: [string, () => S][] = [
          ['end', () => Q.next(q, true)], ['next', () => Q.next(q, false)], ['end', () => Q.next(q, true)],
          ['prev', () => Q.previous(q, 1).state], ['shuffle', () => Q.setShuffle(q, !q.shuffle, s)],
          ['repeat', () => Q.setRepeat(q, pick(['off', 'all', 'all', 'one'] as const))],
          ['add', () => Q.addUpNext(q, [pick([...LIST, 'x1', 'x2'])], r() < 0.5)],
          ['remove', () => Q.removeUpcoming(q, Math.floor(r() * (rows + 1)))],
          ['removeNextRound', () => Q.removeFromNextRound(q, Math.floor(r() * 7))],
          ['bringBack', () => Q.bringBack(q, undefined, s)],
          ['promote', () => Q.promoteUpcoming(q, Math.floor(r() * (rows + 1)))],
          ['jump', () => Q.jumpToUpcoming(q, Math.floor(r() * (rows + 1)))],
          ['unskip', () => Q.unskip(q, q.skipped)],
          ['missing', () => Q.skipMissing(q, pick(LIST))],
          ['tap', () => Q.playFrom(q, LIST, Math.floor(r() * LIST.length), s)],
          ['mix', () => Q.updateMix(q, LIST.filter(() => r() < 0.8), {}, s)],
          ['playAgain', () => Q.playAgain(q, s)],
          ['reload', () => Q.migrateQueue(JSON.parse(json(q)))],
        ];
        const [name, act] = pick(acts);
        const before = q;
        q = act();
        if (!q.source.length) {
          q = before;
          continue;
        }
        log.push(name);
        const errs = invariants(q);
        if (errs.length) {
          fails.push(`seed ${seed} after ${log.join(',')}: ${errs.join('; ')}\n${json(q)}`);
          break;
        }
      }
    }
    expect(fails).toEqual([]);
  }, 30_000);

  it('Repeat all + shuffle after random edits: every round plays the List once, re-shuffled, never the same song across the wrap', () => {
    const fails: string[] = [];
    for (let seed = 1; seed <= 1500 && fails.length < 5; seed++) {
      const r = rng(seed * 7 + 1);
      const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
      const list = [...LIST, 's7', 's8', 's9'].slice(0, 2 + Math.floor(r() * 9));
      let q: S = Q.playAll(Q.emptyQueue(), list, { shuffle: true }, seed);
      for (let step = 0; step < 15; step++) {
        const rows = Q.queueRows(q).length;
        q = pick<() => S>([
          () => Q.next(q, true), () => Q.previous(q, 1).state, () => Q.addUpNext(q, [pick([...list, 'x1'])], r() < 0.5),
          () => Q.removeUpcoming(q, Math.floor(r() * (rows + 1))), () => Q.promoteUpcoming(q, Math.floor(r() * (rows + 1))),
          () => Q.jumpToUpcoming(q, Math.floor(r() * (rows + 1))), () => Q.bringBack(q), () => Q.playFrom(q, list, Math.floor(r() * list.length), seed + step),
          () => Q.setShuffle(Q.setShuffle(q, false), true, seed + step),
        ])();
      }
      if (q.ended) q = Q.playAgain(q, seed);
      q = Q.setRepeat(Q.setShuffle(q, true, seed), 'all');
      const set = Q.roundSongs(q);
      const rounds: string[][] = [];
      let cur: string[] = [];
      for (let i = 0; i < 400 && rounds.length < 5; i++) {
        const end = Q.queueView(q).end;
        const n = Q.next(q, true);
        if (n.ended) {
          if (set.length) fails.push(`seed ${seed}: the list ended under Repeat all`);
          break;
        }
        if (n.round !== q.round) {
          if (end.kind === 'round' && json([n.current, ...n.remaining]) !== json(end.ids)) fails.push(`seed ${seed}: preview ${json(end.ids)} != round ${json([n.current, ...n.remaining])}`);
          if (set.length >= 2 && n.current === q.current) fails.push(`seed ${seed}: ${q.current} twice in a row across the wrap`);
          rounds.push(cur);
          cur = [];
        }
        q = n;
        cur.push(q.current!);
      }
      const full = rounds.slice(1); // rounds that began at a wrap and ran to the next one
      full.forEach((rd, i) => {
        if (json([...rd].sort()) !== json([...set].sort())) fails.push(`seed ${seed}: round ${json(rd)} is not the List ${json(set)} once`);
        if (set.length >= 3 && i > 0 && json(rd) === json(full[i - 1])) fails.push(`seed ${seed}: a round repeats the previous order`);
      });
    }
    expect(fails).toEqual([]);
  });
});

/* ---------- the bugs the walks found, as plain scenarios ---------- */

describe('queue scenarios from the property walks', () => {
  const six = ['a', 'b', 'c', 'd', 'e', 'f'];
  /** Shuffle + Repeat all, round 1 played in list order up to `at` (a "(build)" state). */
  const built = (at: number, seed: number, extra: Partial<S> = {}): S => ({
    ...Q.emptyQueue(), source: six, label: 'Six', shuffle: true, repeat: 'all', seed, current: six[at],
    history: six.slice(0, at), roundPlayed: six.slice(0, at + 1), remaining: six.slice(at + 1), ...extra,
  });

  it('I4: the next-round preview stays what plays when the last Left song is promoted to Added by you', () => {
    for (let seed = 1; seed <= 200; seed++) {
      // e playing, f left; ↑ on f moves it to Added by you: f is still the round's last song.
      const q = built(4, seed);
      const promoted = Q.promoteUpcoming(Q.addUpNext(q, ['x'], false), 1); // ↑ on f (row 1, under an Added x)
      expect(promoted.upNext).toEqual(['f', 'x']);
      expect(promoted.remaining).toEqual([]);
      const preview = (Q.queueView(promoted).end as { ids: string[] }).ids;
      const afterF = Q.next(promoted, true);
      expect(afterF.current).toBe('f');
      const wrap = Q.next(Q.next(afterF, true), true); // x, then the wrap
      expect([wrap.current, ...wrap.remaining]).toEqual(preview);
    }
  });

  it('no song twice in a row across the wrap when an already-played song is Added by you last (J5)', () => {
    for (let seed = 1; seed <= 200; seed++) {
      // f playing (the round's last List song); b, heard earlier, is added again: it plays last before the wrap.
      let q = Q.addUpNext(built(5, seed), ['b'], false);
      q = Q.next(q, true);
      expect(q.current).toBe('b');
      expect(Q.next(q, true).current).not.toBe('b');
    }
  });

  it('Play after the end (shuffled) never starts with the song that just ended', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const ended: S = { ...built(5, seed), repeat: 'off', ended: true };
      const again = Q.playAgain(ended, seed);
      expect(again.current).not.toBe('f');
      expect([again.current, ...again.remaining].sort()).toEqual(six);
    }
  });

  it('Undo of a jump does not bring back a song removed since (D3-B)', () => {
    let q = Q.playFrom(Q.emptyQueue(), six, 0, 1, { label: 'Six' }); // a playing; Left b..f
    q = Q.jumpToUpcoming(q, 2); // d now; b, c skipped
    q = Q.setRepeat(q, 'all');
    q = Q.removeFromNextRound(q, Q.nextRound(q).indexOf('b')); // b removed for good
    q = Q.unskip(q, ['b', 'c']);
    expect(q.remaining).toEqual(['c', 'e', 'f']);
    expect(q.removed).toEqual(['b']);
  });

  it('Bring back of a song skipped this round returns it next round, not into this one (G6)', () => {
    let q = Q.playFrom(Q.emptyQueue(), six, 0, 1, { label: 'Six' });
    q = Q.jumpToUpcoming(q, 2); // b, c skipped
    q = Q.setRepeat(q, 'all');
    q = Q.removeFromNextRound(q, Q.nextRound(q).indexOf('b'));
    q = Q.bringBack(q, ['b']);
    expect(q.remaining).toEqual(['e', 'f']);
    expect(q.removed).toEqual([]);
    expect(Q.nextRound(q)).toContain('b');
  });

  it('promoting a dimmed Left row moves its Added copy; it never makes a second copy (J4)', () => {
    let q = Q.playFrom(Q.emptyQueue(), ['a', 'b', 'c', 'd'], 0);
    q = Q.addUpNext(q, ['c'], false); // rows: c (added), b, c (dimmed), d
    const k = Q.queueRows(q).findIndex((r) => r.kind === 'left' && r.id === 'c');
    q = Q.promoteUpcoming(q, k);
    expect(q.upNext).toEqual(['c']);
    expect(Q.upcoming(q)).toEqual(['c', 'b', 'd']);
  });

  it('Previous (F4) on a removed Now does not put it back in Left', () => {
    let q = Q.playFrom(Q.emptyQueue(), ['a', 'b', 'c', 'd'], 2); // c playing, in order
    q = Q.setRepeat(q, 'all');
    q = Q.removeFromNextRound(q, Q.nextRound(q).indexOf('c')); // the playing song removed (G3)
    const p = Q.previous(q, 1);
    expect(p.state.current).toBe('b');
    expect(p.state.remaining).toEqual(['d']);
  });

  it('Previous (F4) after walking back over a wrap: no song twice in Left, no replay of the song above', () => {
    let q = Q.setRepeat(Q.playFrom(Q.emptyQueue(), ['a', 'b', 'c'], 1), 'all'); // b, c, then round 2
    q = Q.next(Q.next(q, true), true);
    expect(q.round).toBe(2);
    expect(q.current).toBe('a');
    q = Q.previous(q, 1).state; // c
    q = Q.previous(q, 1).state; // b (history empty now; b is in round 2's Left)
    expect(q.current).toBe('b');
    q = Q.previous(q, 1).state; // F4: a, the song above b
    expect(q.current).toBe('a');
    expect(q.remaining).toEqual(['b', 'c']);
    expect(q.forward).toEqual(['c']); // was [c, a]: a would have played again right after itself
    // c replays round 1's c (F2: a replay, not counted), then round 2's Left: b, c (was b, b, c).
    expect(Q.upcoming(q)).toEqual(['c', 'b', 'c']);
  });

  it('the bar fan (player.upcoming) shows the next round on the last song under Repeat all (I4)', () => {
    const q = built(5, 3);
    expect(Q.upcoming(q)).toEqual([]);
    expect(Q.comingUp(q, 3)).toEqual(Q.nextRound(q).slice(0, 3));
    expect(Q.comingUp({ ...q, repeat: 'off' }, 3)).toEqual([]);
    expect(Q.comingUp(Q.addUpNext(q, ['x'], false), 3)).toEqual(['x', ...Q.nextRound(q).slice(0, 2)]);
  });

  it('roundSeed and the shuffles stay valid for any seed (0, negative, huge, fractional)', () => {
    for (const seed of [0, -1, 2 ** 32, 2 ** 53, 1.5, 4294967295]) {
      const q = Q.setRepeat(Q.playAll(Q.emptyQueue(), six, { shuffle: true }, seed), 'all');
      expect([...Q.nextRound(q)].sort()).toEqual(six);
      expect([...Q.shuffledOrder(6, seed)].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    }
  });

  it('Fisher-Yates is uniform: each of the 24 orders of 4 songs comes up about equally often', () => {
    const counts = new Map<string, number>();
    const N = 48000;
    for (let s = 1; s <= N; s++) {
      const k = Q.shuffledOrder(4, s * 2654435761).join('');
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    expect(counts.size).toBe(24);
    for (const c of counts.values()) expect(Math.abs(c - N / 24) / (N / 24)).toBeLessThan(0.1);
  });
});
