import { describe, expect, it } from 'vitest';
import * as Q from '@/player/queue';

/*
 * The queue: previous songs, the playing one, future songs (src/player/line.ts + queue.ts).
 * `show` writes it as "a b [c] >x d e": played, playing, Play next (>), the rest.
 */
type S = Q.QueueState;
const A = ['a', 'b', 'c', 'd', 'e', 'f'];
const show = (q: S) => q.items.map((x, i) => (i === q.index ? `[${x.id}]` : x.next ? `>${x.id}` : x.id)).join(' ');
const from = (i = 0, ids = A, q = Q.emptyQueue(), label = 'A') => Q.playFrom(q, ids, i, 1, { label });
const hear = (q: S, n: number) => {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    q = Q.next(q, true);
    if (q.ended) return [...out, 'STOP'].join(' ');
    out.push(q.current!);
  }
  return out.join(' ');
};
const go = (q: S, n: number) => { for (let i = 0; i < n; i++) q = Q.next(q, true); return q; };

describe('previous, current and future songs', () => {
  it('a playlist started from its third song has the two above it as previous songs', () => {
    const q = from(2);
    expect(show(q)).toBe('a b [c] d e f');
    expect(show(Q.previous(q, 1).state)).toBe('a [b] c d e f');
    expect(Q.previous(q, 5).restart).toBe(true);
    expect(Q.previous(from(0), 1).restart).toBe(true);
    expect(hear(q, 9)).toBe('d e f STOP');
  });
  it('the queue ends on its last song; Play starts from the top, or with what was added since', () => {
    const end = go(from(4), 2);
    expect([end.ended, end.current]).toEqual([true, 'f']);
    expect(show(Q.playAgain(end))).toBe('[a] b c d e f');
    expect(show(Q.playAgain(Q.addUpNext(end, ['x'], false)))).toBe('a b c d e f [x]');
  });
  it('Previous, then Play next: the added song comes right after the playing one (was: after the song walked back over)', () => {
    const q = Q.previous(from(2), 0).state;
    expect(show(Q.addUpNext(q, ['x'], true))).toBe('a [b] >x c d e f');
  });
  it('Previous with songs in Play next: Next goes back to where it was first', () => {
    const q = Q.previous(Q.addUpNext(from(2), ['x'], true), 0).state;
    expect(show(q)).toBe('a [b] >c >x d e f');
  });
});

describe('adding', () => {
  it('Play next waits behind the ones there; Add to queue goes to the very end', () => {
    let q = Q.addUpNext(from(), ['x'], true);
    q = Q.addUpNext(q, ['y'], true);
    q = Q.addUpNext(q, ['z'], false);
    expect(show(q)).toBe('[a] >x >y b c d e f z');
  });
  it('a song is in the queue once: a waiting one moves, a heard one moves too, the playing one stays', () => {
    const q = go(from(), 2);
    expect(show(q)).toBe('a b [c] d e f');
    expect(show(Q.addUpNext(q, ['f'], true))).toBe('a b [c] >f d e');
    expect(show(Q.addUpNext(q, ['a'], true))).toBe('b [c] >a d e f');
    expect(show(Q.addUpNext(q, ['a'], false))).toBe('b [c] d e f a');
    expect(Q.addUpNext(q, ['c'], true)).toBe(q);
    expect(Q.addOutcome(q, ['c', 'd', 'a', 'x'])).toEqual({ playing: ['c'], moved: ['d'], added: ['a', 'x'] });
  });
  it('added songs play in every round of the loop', () => {
    const q = Q.setRepeat(Q.addUpNext(from(), ['x', 'y'], false), 'all');
    expect(hear(q, 16)).toBe('b c d e f x y a b c d e f x y a');
    expect(hear(Q.setRepeat(Q.addUpNext(from(), ['x'], true), 'all'), 14)).toBe('x b c d e f a x b c d e f a');
  });
  it('a heard song added again plays once more now, and once per round after that', () => {
    const q = Q.setRepeat(Q.addUpNext(go(from(), 2), ['a'], true), 'all');
    expect(hear(q, 11)).toBe('a d e f a b c d e f a');
    const end = Q.setRepeat(Q.addUpNext(go(from(), 2), ['a'], false), 'all');
    expect(hear(end, 10)).toBe('d e f a b c d e f a');
  });
  it('another list: what was added and not heard yet stays; what was heard goes', () => {
    let q = go(Q.addUpNext(from(), ['x', 'y'], true), 1);
    q = Q.addUpNext(q, ['z'], false);
    expect(show(q)).toBe('a [x] >y b c d e f z');
    expect(show(Q.playFrom(q, ['m', 'n', 'o'], 1, 1, { label: 'M' }))).toBe('m [n] >y o z');
  });
  it('tapping a song that also waits in Play next plays it once', () => {
    const q = Q.addUpNext(from(), ['d', 'x'], true);
    expect(show(from(3, A, q))).toBe('a b c [d] >x e f');
    expect(show(Q.playFrom(q, ['m', 'd'], 1, 1, { label: 'M' }))).toBe('m [d] >x');
  });
  it('a search with one song queues it while another plays', () => {
    const o = { label: 'Search', origin: 'search' as const, playing: true };
    expect(show(Q.playFrom(from(), ['x'], 0, 1, o))).toBe('[a] >x b c d e f');
    expect(show(Q.playFrom(from(), ['x'], 0, 1, { ...o, playing: false }))).toBe('[x]');
  });
});

describe('order', () => {
  it('a dragged order stays when a song of the same list is tapped', () => {
    const q = Q.moveSongs(from(), ['e'], { after: null, next: false });
    expect(show(q)).toBe('[a] e b c d f');
    expect(show(from(2, A, q))).toBe('a e b [c] d f');
    expect(hear(Q.setRepeat(q, 'all'), 7)).toBe('e b c d f a e');
  });
  it('several songs are dragged at once, into the list, into Play next and out of it', () => {
    let q = Q.moveSongs(from(), ['f', 'c'], { after: 'd', next: false });
    expect(show(q)).toBe('[a] b d c f e');
    q = Q.moveSongs(q, ['e', 'b'], { after: null, next: true });
    expect(show(q)).toBe('[a] >b >e d c f');
    q = Q.moveSongs(q, ['b'], { after: 'd', next: false });
    expect(show(q)).toBe('[a] >e d b c f');
    expect(show(Q.moveSongs(q, ['f'], { after: 'e', next: true }))).toBe('[a] >e >f d b c');
    expect(show(Q.moveSongs(q, ['f'], { after: 'e', next: false }))).toBe('[a] >e f d b c');
    expect(Q.moveSongs(q, ['f'], { after: 'zz', next: false })).toBe(q);
    expect(Q.moveSongs(q, ['a'], { after: 'd', next: false })).toBe(q); // (it plays)
  });
  it('Play now keeps every other song, and the next round has the list order again', () => {
    const q = Q.playNow(from(), 'e');
    expect(show(q)).toBe('a [e] b c d f');
    expect(hear(Q.setRepeat(q, 'all'), 10)).toBe('b c d f a b c d e f');
    expect(show(Q.playNow(q, 'x'))).toBe('a e [x] b c d f');
    expect(show(Q.playNow(go(from(), 3), 'b'))).toBe('a c d [b] e f');
  });
  it('the up arrow: into Play next behind the others; one that is there goes to the top', () => {
    const q = Q.promote(Q.promote(from(), 'e'), 'c');
    expect(show(q)).toBe('[a] >e >c b d f');
    expect(show(Q.promote(q, 'c'))).toBe('[a] >c >e b d f');
  });
  it('take out, clear, and Undo (also when the next song started meanwhile)', () => {
    const q = go(from(), 1);
    const r = Q.removeSongs(q, ['a', 'd']);
    expect(show(r)).toBe('[b] c e f');
    expect(show(Q.undoEdit(r, q))).toBe('a [b] c d e f');
    expect(show(Q.undoEdit(Q.next(r, true), q))).toBe('a b [c] d e f');
    expect(Q.removeSongs(q, ['b'])).toBe(q);
    const c = Q.clearQueue(q);
    expect(show(c)).toBe('[b]');
    expect(hear(c, 2)).toBe('STOP');
    expect(Q.clearQueue(c)).toBe(c);
    const n = Q.addUpNext(q, ['x', 'y'], true);
    expect(show(Q.clearUpNext(n))).toBe('a [b] c d e f');
    expect(show(Q.undoEdit(Q.addUpNext(q, ['x', 'e'], false), q))).toBe('a [b] c d e f');
  });
});

describe('shuffle and repeat', () => {
  it('shuffle mixes what waits (added songs too), never Play next; off puts it back in order', () => {
    const q = Q.addUpNext(Q.addUpNext(go(from(), 1), ['x'], true), ['y'], false);
    const on = Q.setShuffle(q, true, 5);
    expect(show(on)).toMatch(/^a \[b\] >x /);
    expect(show(on)).not.toBe(show(q));
    expect([...Q.queueView(on).rest].sort()).toEqual(['c', 'd', 'e', 'f', 'y']);
    expect(show(Q.setShuffle(on, false))).toBe(show(q));
  });
  it('shuffle turned off in the middle: the next round is in order again', () => {
    let q = Q.setRepeat(Q.playAll(Q.emptyQueue(), A, { shuffle: true, label: 'A' }, 3), 'all');
    q = Q.setShuffle(go(q, 2), false);
    expect(hear(q, 9).split(' ').slice(3).join(' ')).toBe('a b c d e f');
  });
  it('every shuffled round has every song once, never the last one first, and is what the card said', () => {
    for (let seed = 1; seed < 300; seed++) {
      let q = Q.setRepeat(Q.playAll(Q.emptyQueue(), A, { shuffle: true }, seed), 'all');
      q = Q.addUpNext(q, ['x'], seed % 2 === 0);
      for (let r = 0; r < 3; r++) {
        const said = Q.nextRound(q);
        while (Q.upcoming(q).length) q = Q.next(q, true);
        expect(Q.nextRound(q)).toEqual(said);
        const last = q.current;
        q = Q.next(q, true);
        expect(q.items.map((x) => x.id)).toEqual(said);
        expect([...said].sort()).toEqual([...A, 'x']);
        expect(q.current).not.toBe(last);
      }
    }
  });
  it('Repeat one: the song repeats, Next moves on, and Play now repeats the new song', () => {
    const q = Q.setRepeat(Q.addUpNext(from(), ['x'], true), 'one');
    expect(hear(q, 3)).toBe('a a a');
    expect(Q.next(q, false).current).toBe('x');
    expect(hear(Q.playNow(q, 'e'), 3)).toBe('e e e');
  });
  it('a queue of one song', () => {
    const q = Q.setRepeat(from(0, ['a']), 'all');
    expect(Q.queueView(q).end).toEqual({ kind: 'loop1' });
    expect(hear(q, 3)).toBe('a a a');
  });
  it('the draw is even: each of the 24 orders of 4 songs comes up about equally often', () => {
    const n = new Map<string, number>();
    for (let s = 1; s <= 48000; s++) {
      const k = Q.shuffledOrder(4, s * 2654435761).join('');
      n.set(k, (n.get(k) ?? 0) + 1);
    }
    expect(n.size).toBe(24);
    for (const c of n.values()) expect(Math.abs(c - 2000) / 2000).toBeLessThan(0.1);
  });
});

describe('the rest', () => {
  it('Update the mix: the playing song goes on, old songs leave, new ones join at their place, added ones stay', () => {
    const q = Q.addUpNext(go(from(), 2), ['x'], false);
    const u = Q.updateMix(q, ['a', 'a1', 'c', 'c1', 'f'], { label: 'B' });
    expect(show(u)).toBe('a1 a [c] c1 f x');
    expect(hear(Q.setRepeat(u, 'all'), 8)).toBe('c1 f x a a1 c c1 f');
    const s = Q.updateMix(Q.setShuffle(q, true, 2), ['c', 'n1', 'n2'], { label: 'B' });
    expect(Q.upcoming(s).sort()).toEqual(['n1', 'n2', 'x']);
  });
  it('a radio grows at the end; songs taken out do not come back', () => {
    const q = Q.removeSongs(from(), ['c']);
    expect(show(Q.extendList(q, ['c', 'n', 'a']))).toBe('[a] b d e f n');
  });
  it('a missing file is jumped over, also in the next round; with nothing left it ends', () => {
    const q = Q.setRepeat(Q.skipMissing(from(), 'b'), 'all');
    expect(hear(q, 6)).toBe('c d e f a c');
    expect(show(Q.skipMissing(from(), 'a'))).toBe('a [b] c d e f');
    let all = Q.setRepeat(from(0, ['a', 'b']), 'all');
    all = Q.skipMissing(all, 'a');
    all = Q.skipMissing(all, 'b');
    expect(all.ended).toBe(true);
  });
  it('a linked-again folder: the ids change, the queue stays', () => {
    const q = Q.mapIds(Q.addUpNext(go(from(), 1), ['x'], true), (x) => x.toUpperCase());
    expect(show(q)).toBe('A [B] >X C D E F');
    expect(q.source).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
  });
  it('queues saved by older versions are read', () => {
    const v2 = { v: 2, source: A, label: 'A', origin: 'playlist', current: 'c', remaining: ['d', 'f'], upNext: ['x'], last: ['y'], history: ['b'], forward: [], roundPlayed: ['b', 'c'], removed: ['e'], skipped: [], round: 2, shuffle: false, repeat: 'all', seed: 4, ended: false };
    const q = Q.migrateQueue(v2);
    expect(show(q)).toBe('a b [c] >x d f y');
    expect([q.label, q.origin, q.repeat, q.round]).toEqual(['A', 'playlist', 'all', 2]);
    expect(hear(q, 8)).toBe('x d f y a b c d');
    expect(show(Q.migrateQueue({ source: A, order: [2, 0, 1, 3, 4, 5], pos: 1, current: 'a', upNext: ['x'] }))).toBe('c [a] >x b d e f');
    expect(Q.migrateQueue('nonsense')).toEqual(Q.emptyQueue());
    expect(Q.migrateQueue({ v: 3, items: [{ id: 'a' }, 7, { id: 'a' }, { id: 'b', next: true }], index: 0, source: [] }).items).toHaveLength(2);
  });
});

/* ---------- random walks: after every step the card is exactly what plays ---------- */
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
function broken(q: S): string[] {
  const errs: string[] = [];
  const ids = q.items.map((x) => x.id);
  if (new Set(ids).size !== ids.length) errs.push('a song twice');
  if (new Set(q.items.map((x) => x.at)).size !== ids.length) errs.push('two songs in one place');
  if ((q.items[q.index]?.id ?? null) !== q.current) errs.push('current is not the song at the pointer');
  const v = Q.queueView(q);
  if (q.items.some((x, i) => !!x.next && (i <= q.index || i > q.index + v.next.length))) errs.push('Play next is not in one piece');
  const card = [...v.next, ...v.rest].filter((x) => !q.missing.includes(x));
  let w: S = { ...q, repeat: q.repeat === 'one' ? ('off' as const) : q.repeat };
  const played: string[] = [];
  for (const _ of card) (w = Q.next(w, false)), played.push(w.current!);
  if (String(played) !== String(card)) errs.push(`card ${card} but plays ${played}`);
  if (v.end.kind === 'round' && !q.ended) {
    const n = Q.next(w, false);
    if (!n.ended && String(n.items.map((x) => x.id)) !== String(v.end.ids)) errs.push('the next round is not what the card said');
    if ([...v.end.ids].sort().join() !== [...ids].sort().join()) errs.push('the next round is not the whole queue');
  }
  const flat = (y: S) => JSON.stringify([y, y.items.map((x) => [x.id, x.at, !!x.next, !!x.own])], (k, x) => (k === 'items' ? 0 : x));
  if (flat(Q.migrateQueue(JSON.parse(JSON.stringify(q)))) !== flat(q)) errs.push('a reload changed it');
  return errs;
}
it('2,000 random walks of 50 steps: one copy of each song, nothing lost by a drag, the card is what plays', () => {
  const fails: string[] = [];
  for (let seed = 1; seed <= 2000 && fails.length < 4; seed++) {
    const r = rng(seed);
    const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
    let q = Q.playAll(Q.emptyQueue(), A, { shuffle: r() < 0.5 }, seed);
    const log: string[] = [];
    for (let i = 0; i < 50; i++) {
      const any = pick([...A, 'x', 'y', 'z']);
      const w = Q.upcoming(q, 99);
      const some = w.filter(() => r() < 0.3);
      const edits: [string, () => S][] = [
        ['move', () => Q.moveSongs(q, some, { after: r() < 0.3 ? null : (pick(w) ?? null), next: r() < 0.5 })],
        ['shuffle', () => Q.setShuffle(q, !q.shuffle, seed + i)],
        ['promote', () => Q.promote(q, any)],
      ];
      const acts: [string, () => S][] = [
        ['end', () => Q.next(q, true)], ['next', () => Q.next(q, false)], ['next', () => Q.next(q, false)], ['prev', () => Q.previous(q, 0).state],
        ['repeat', () => Q.setRepeat(q, pick(['off', 'all', 'all', 'one'] as const))], ['add', () => Q.addUpNext(q, [any, pick(A)], r() < 0.5)],
        ['now', () => Q.playNow(q, any)], ['remove', () => Q.removeSongs(q, some)], ['tap', () => Q.playFrom(q, A, Math.floor(r() * 6), seed + i)],
        ['mix', () => Q.updateMix(q, A.filter(() => r() < 0.8), {}, seed + i)], ['missing', () => Q.skipMissing(q, any)], ['again', () => Q.playAgain(q, seed)],
        ['grow', () => Q.extendList(q, [any])],
      ];
      const edit = r() < 0.3;
      const [name, act] = pick(edit ? edits : acts);
      const was = q;
      q = act();
      log.push(name);
      const errs = broken(q);
      if (name !== 'promote' && edit && [...q.items].map((x) => x.id).sort().join() !== [...was.items].map((x) => x.id).sort().join()) errs.push('a song was lost');
      if (errs.length) {
        fails.push(`seed ${seed} ${log.slice(-6)}: ${errs.join('; ')} | ${show(was)} -> ${show(q)}`);
        break;
      }
    }
  }
  expect(fails).toEqual([]);
}, 60_000);
