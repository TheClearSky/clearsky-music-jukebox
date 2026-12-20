import { describe, expect, it } from 'vitest';
import {
  addUpNext, bringBack, emptyQueue, isQueueTap, isSameList, jumpToUpcoming, migrateQueue, next, nextRound, playAgain, playAll, playFrom, previous,
  promoteUpcoming, queueRows, queueView, removeFromNextRound, removeUpcoming, setRepeat, setShuffle, shuffledOrder, skipMissing, spacingK, unskip,
  updateMix, upcoming, type QueueState,
} from '@/player/queue';

/* ---------- libraries from the council's scenario table (council-1.md) ---------- */
const lib = (p: string) => Array.from({ length: 12 }, (_, i) => `${p}${i + 1}`);
const LibM = lib('M'); // All songs A-Z: M1 ... M12
const LibD = lib('D');
const LibA = lib('A');
const PP = ['M2', 'M7', 'M10', 'M11'];
const Gym = ['M9', 'M6', 'M12', 'M5', 'M2'];
const Liked = ['M8', 'M11', 'M6', 'M3'];
const LikedPP = ['M11'];
const FJ = ['D4', 'D6', 'D7', 'D9', 'D10'];
const PPD = ['D2', 'D3', 'D11', 'D12'];
const JX = ['D6', 'D9'];
const Theo = ['D4', 'D7', 'D10'];
const Cook = ['A3', 'A5', 'A7', 'A8', 'A9'];
const CookBE = ['A1', 'A3', 'A5', 'A7', 'A8', 'A9'];
const LikedA = ['A2', 'A3', 'A4', 'A6', 'A7', 'A10'];
const ChillLong = ['A1', 'A3', 'A6', 'A9', 'A10', 'A11'];
const RM = ['A2', 'A12'];
const DeepWork = ['A1', 'A3', 'A5', 'A6', 'A9'];

const sorted = (ids: readonly string[]) => [...ids].sort();
const E = emptyQueue();
/** A tap on `id` in `list` (B3). */
const tap = (q: QueueState, list: string[], id: string, label: string, extra: { origin?: 'search' | 'filters' | 'all'; playing?: boolean } = {}, seed?: number) =>
  playFrom(q, list, list.indexOf(id), seed, { label, ...extra });
/** "(build)": a round with a given play order, song `at` playing, the ones before it heard. */
function build(source: string[], label: string, order: string[], at: number, extra: Partial<QueueState> = {}): QueueState {
  return {
    ...emptyQueue(), source, label, shuffle: true, current: order[at], history: order.slice(0, at), roundPlayed: order.slice(0, at + 1),
    remaining: order.slice(at + 1), ...extra,
  };
}
const nexts = (q: QueueState, n: number, auto = true) => {
  for (let i = 0; i < n; i++) q = next(q, auto);
  return q;
};
/** Play to the end of the current round (or the list's end), returning every song that started on the way. */
function playOut(q: QueueState): { q: QueueState; heard: string[] } {
  const heard: string[] = [];
  const round = q.round;
  for (let guard = 0; guard < 2000; guard++) {
    const n = next(q, true);
    if (n.ended || n.round !== round) return { q: n, heard };
    q = n;
    heard.push(q.current!);
  }
  throw new Error('no end');
}
const rowOf = (q: QueueState, id: string, kind?: 'added' | 'left') => queueRows(q).findIndex((r) => r.id === id && (!kind || r.kind === kind));
const removeId = (q: QueueState, id: string) => removeUpcoming(q, rowOf(q, id, 'left'));
const back = (q: QueueState) => {
  const p = previous(q, 1);
  expect(p.restart).toBe(false);
  return p.state;
};

/* ---------- basics (kept from the first queue tests, updated for the council spec) ---------- */
describe('queue basics', () => {
  it('plays a list in order from the tapped song and ends with the last song still on the bar (RP-6)', () => {
    let q = playFrom(E, ['a', 'b', 'c', 'd', 'e'], 2);
    expect(q.current).toBe('c');
    q = next(q, true);
    expect(q.current).toBe('d');
    q = nexts(q, 2);
    expect(q.ended).toBe(true);
    expect(q.current).toBe('e');
  });

  it('plays "up next" first, then returns to the list', () => {
    let q = playFrom(E, ['a', 'b', 'c', 'd', 'e'], 0);
    q = addUpNext(q, ['x'], false);
    q = addUpNext(q, ['y'], true);
    expect(upcoming(q, 4)).toEqual(['y', 'x', 'b', 'c']);
    expect([next(q, true).current, nexts(q, 2).current, nexts(q, 3).current]).toEqual(['y', 'x', 'b']);
  });

  it('repeat one replays only when the song ends by itself; Next moves on and repeat one stays on (D2-A)', () => {
    const q = setRepeat(playFrom(E, ['a', 'b', 'c', 'd', 'e'], 1), 'one');
    expect(next(q, true).current).toBe('b');
    const n = next(q, false);
    expect(n.current).toBe('c');
    expect(n.repeat).toBe('one');
    expect(setRepeat(playFrom(E, ['a', 'b', 'c', 'd', 'e'], 4), 'all') && next(setRepeat(playFrom(E, ['a', 'b', 'c', 'd', 'e'], 4), 'all'), true).current).toBe('a');
  });

  it('shuffle plays every song once before the list ends, starting with the tapped one', () => {
    let q = playFrom(setShuffle(E, true, 7), ['a', 'b', 'c', 'd', 'e'], 3, 42);
    const seen = [q.current];
    for (let i = 0; i < 4; i++) seen.push((q = next(q, true)).current);
    expect(seen[0]).toBe('d');
    expect(new Set(seen).size).toBe(5);
    expect(next(q, true).ended).toBe(true);
  });

  it('turning shuffle on mid-list mixes only what the card shows (D5-A: 3, not 4)', () => {
    const q = setShuffle(playFrom(E, ['a', 'b', 'c', 'd', 'e'], 1), true, 9);
    expect(q.current).toBe('b');
    expect(upcoming(q, 10)).not.toContain('b');
    expect(upcoming(q, 10)).not.toContain('a');
    expect(upcoming(q, 10)).toHaveLength(3);
  });

  it('shuffles are deterministic for a seed', () => {
    expect(shuffledOrder(10, 123)).toEqual(shuffledOrder(10, 123));
    expect(shuffledOrder(10, 123)).not.toEqual(shuffledOrder(10, 124));
  });

  it('previous: restart after 3 s, the song above within 3 s with nothing heard, restart at the first song', () => {
    const q = playFrom(E, ['a', 'b', 'c', 'd', 'e'], 2);
    expect(previous(q, 10).restart).toBe(true);
    expect(back(q).current).toBe('b');
    expect(previous(playFrom(E, ['a', 'b', 'c', 'd', 'e'], 0), 1).restart).toBe(true);
  });

  it('a List never holds the same song twice (J1)', () => {
    const q = playFrom(E, ['a', 'b', 'a', 'c'], 3);
    expect(q.source).toEqual(['a', 'b', 'c']);
    expect(q.current).toBe('c');
  });
});

/* ---------- the council's 35 scenarios ---------- */
describe('council scenarios: shuffle', () => {
  it('SH-1: shuffle on after two songs mixes only the songs not heard', () => {
    let q = playAll(E, Gym, { shuffle: false, label: 'Gym' });
    expect(q.current).toBe('M9');
    q = nexts(q, 2, false);
    expect(q.current).toBe('M12');
    q = setShuffle(q, true);
    expect(q.current).toBe('M12');
    expect(sorted(q.remaining)).toEqual(sorted(['M5', 'M2']));
    expect(upcoming(q)).not.toContain('M9');
    expect(upcoming(q)).not.toContain('M6');
  });

  it('SH-2: shuffle off puts the same unheard songs back in list order (and the variant)', () => {
    const order = ['M5', 'M9', 'M2', 'M6', 'M12'];
    let q = setShuffle(build(Gym, 'Gym', order, 2), false);
    expect(q.remaining).toEqual(['M6', 'M12']);
    expect(next(q, true).current).toBe('M6');
    q = setShuffle(build(Gym, 'Gym', order, 1), false);
    expect(q.remaining).toEqual(['M6', 'M12', 'M2']);
  });

  it("SH-3: the ask: on mixes what's left, off puts back whatever wasn't played in list order", () => {
    let q = next(playAll(E, FJ, { shuffle: false, label: 'Theo again.. + Jules xx' }), false);
    expect(q.current).toBe('D6');
    q = setShuffle(q, true);
    expect(sorted(q.remaining)).toEqual(sorted(['D7', 'D9', 'D10']));
    q = next(q, false);
    const x1 = q.current!;
    const others = ['D7', 'D9', 'D10'].filter((x) => x !== x1);
    q = setShuffle(q, false);
    expect(q.remaining).toEqual(others);
    q = setShuffle(q, true);
    expect(sorted(q.remaining)).toEqual(sorted(others));
    q = setShuffle(q, false);
    expect(q.remaining).toEqual(others);
  });

  it('SH-4: repeated toggles never change which songs are coming; each On draws a new order (and the variant)', () => {
    let q = nexts(playAll(E, LibA, { shuffle: false, label: 'All songs' }), 2, false);
    expect(q.current).toBe('A3');
    const nine = LibA.slice(3);
    q = setShuffle(q, true);
    const on1 = q.remaining;
    expect(sorted(on1)).toEqual(sorted(nine));
    q = setShuffle(q, false);
    expect(q.remaining).toEqual(nine);
    q = setShuffle(q, true);
    expect(sorted(q.remaining)).toEqual(sorted(nine));
    expect(q.remaining).not.toEqual(on1);
    expect(q.remaining).not.toEqual(nine);
    q = setShuffle(q, false);
    expect(q.remaining).toEqual(nine);
    expect(q.current).toBe('A3');
    const v = setShuffle(build(LibA, 'All songs', ['A1', 'A3', 'A7', 'A12', 'A2', 'A9', 'A4', 'A11', 'A5', 'A8', 'A6', 'A10'], 2), false);
    expect(v.remaining).toEqual(['A2', 'A4', 'A5', 'A6', 'A8', 'A9', 'A10', 'A11', 'A12']);
  });

  // M11 WP5 / D6 C: the queue now holds a song once (queueRules.oneCopy, wp5-queue-once.test.ts). These three council
  // scenarios keep testing the queue with that switch OFF (the behaviour before D6 C), so it stays one switch away.
  it('SH-5: shuffle while an added song plays mixes Left only; the duplicate shows dimmed (one-copy switch off)', () => {
    let q = tap(E, LibD, 'D6', 'All songs');
    q = addUpNext(addUpNext(q, ['D8'], false, false), ['D7'], false, false);
    q = next(q, false);
    expect(q.current).toBe('D8');
    q = setShuffle(q, true);
    expect(q.current).toBe('D8');
    expect(q.upNext).toEqual(['D7']);
    expect(sorted(q.remaining)).toEqual(sorted(['D7', 'D9', 'D10', 'D11', 'D12']));
    expect(queueRows(q, false).find((r) => r.kind === 'left' && r.id === 'D7')?.dup).toBe(true);
    for (const gone of ['D1', 'D2', 'D3', 'D4', 'D5', 'D8']) expect(q.remaining).not.toContain(gone);
  });

  it('SH-6: tapping another song in the shuffling list keeps the shuffled order', () => {
    let q = build(PP, 'Peach Prism', ['M11', 'M7', 'M2', 'M10'], 0);
    q = tap(q, PP, 'M10', 'Peach Prism');
    expect(q.current).toBe('M10');
    expect(q.remaining).toEqual(['M7', 'M2']);
    expect(q.history).toEqual(['M11']);
  });

  it('SH-7: shuffle on after a mid-list tap never pulls in the songs above it (D5-A)', () => {
    let q = tap(E, Theo, 'D7', 'Search “theo”', { origin: 'search' });
    q = setShuffle(q, true);
    expect(q.remaining).toEqual(['D10']);
    const v = queueView(q);
    expect(v.label).toBe('Search “theo”');
    expect(v.end.kind).toBe('stops');
    const { heard } = playOut(q);
    expect(heard).not.toContain('D4');
  });
});

describe('council scenarios: added by you', () => {
  it('UN-1: shuffle never touches Added by you; repeat all never brings them back', () => {
    let q = tap(E, Liked, 'M8', 'Liked');
    q = addUpNext(q, ['M9'], true);
    q = addUpNext(q, ['M10'], false);
    q = setShuffle(q, true);
    expect(q.upNext).toEqual(['M9', 'M10']);
    expect(sorted(q.remaining)).toEqual(sorted(['M11', 'M6', 'M3']));
    q = setShuffle(q, false);
    expect(q.remaining).toEqual(['M11', 'M6', 'M3']);
    q = setRepeat(q, 'all');
    const r1 = playOut(q);
    expect(r1.heard).toEqual(['M9', 'M10', 'M11', 'M6', 'M3']);
    expect(r1.q.round).toBe(2);
    const r2 = playOut(r1.q);
    expect([r1.q.current, ...r2.heard]).toEqual(Liked);
  });

  it('UN-2: starting a new List keeps Added by you; toggles leave it alone', () => {
    let q = tap(E, LibD, 'D6', 'All songs');
    q = addUpNext(q, ['D8'], true);
    q = addUpNext(q, ['D7', 'D5'], false);
    q = playAll(q, PPD, { shuffle: true, label: 'Peach Prism' });
    expect(PPD).toContain(q.current);
    expect(q.upNext).toEqual(['D8', 'D7', 'D5']);
    expect(sorted(q.remaining)).toEqual(sorted(PPD.filter((x) => x !== q.current)));
    q = setShuffle(setShuffle(q, false), true);
    expect(q.upNext).toEqual(['D8', 'D7', 'D5']);
  });
});

describe('council scenarios: removing, promoting, jumping', () => {
  it('RM-1: a removed row never comes back through a shuffle toggle', () => {
    let q = tap(E, Liked, 'M8', 'Liked');
    q = removeUpcoming(q, 2); // row 3 = M3
    expect(q.removed).toEqual(['M3']);
    q = setShuffle(q, true);
    expect(sorted(q.remaining)).toEqual(sorted(['M11', 'M6']));
    q = setShuffle(q, false);
    expect(q.remaining).toEqual(['M11', 'M6']);
    expect(playOut(q).heard).not.toContain('M3');
  });

  it('RM-2: a removal lasts as long as the List plays, in order and shuffled (D3-B)', () => {
    for (const shuffle of [false, true]) {
      let q = setRepeat(tap(E, LibD, 'D1', 'All songs'), 'all');
      q = removeId(removeId(q, 'D4'), 'D9');
      if (shuffle) q = setShuffle(q, true);
      const r1 = playOut(q);
      expect(r1.heard).not.toContain('D4');
      expect(r1.heard).not.toContain('D9');
      expect(r1.q.round).toBe(2);
      const r2 = playOut(r1.q);
      const round2 = [r1.q.current!, ...r2.heard];
      expect(round2).toHaveLength(10);
      expect(round2).not.toContain('D4');
      expect(round2).not.toContain('D9');
      expect(queueView(r1.q).removed).toEqual(['D4', 'D9']);
    }
  });

  it('RM-3: promote is a move: the song plays once, and is back in its place next round', () => {
    let q = tap(E, LibD, 'D6', 'All songs');
    q = promoteUpcoming(q, rowOf(q, 'D12'));
    expect(q.upNext).toEqual(['D12']);
    const s = setShuffle(q, true);
    expect(sorted(s.remaining)).toEqual(sorted(['D7', 'D8', 'D9', 'D10', 'D11']));
    expect(playOut(s).heard.filter((x) => x === 'D12')).toHaveLength(1);
    const r1 = playOut(setRepeat(q, 'all'));
    expect(r1.heard.filter((x) => x === 'D12')).toHaveLength(1);
    const r2 = playOut(r1.q);
    expect([r1.q.current, ...r2.heard]).toEqual(LibD);
  });

  it('RM-4: jumping to an added row keeps the other added rows', () => {
    let q = tap(E, LibD, 'D1', 'All songs');
    q = addUpNext(q, ['D8', 'D12'], false);
    q = jumpToUpcoming(q, 1);
    expect(q.current).toBe('D12');
    expect(q.upNext).toEqual(['D8']);
    expect(q.remaining.slice(0, 2)).toEqual(['D2', 'D3']);
    expect(q.remaining).not.toContain('D12');
  });

  it('RM-5: a jump skips the rows above it (Undo puts them back); Previous and shuffle ignore them', () => {
    let q = tap(E, LibD, 'D1', 'All songs');
    q = jumpToUpcoming(q, rowOf(q, 'D6'));
    expect(q.current).toBe('D6');
    expect(q.skipped).toEqual(['D2', 'D3', 'D4', 'D5']);
    expect(q.remaining).toEqual(['D7', 'D8', 'D9', 'D10', 'D11', 'D12']);
    expect(back(q).current).toBe('D1');
    expect(sorted(setShuffle(q, true).remaining)).toEqual(sorted(['D7', 'D8', 'D9', 'D10', 'D11', 'D12']));
    const undone = unskip(q, ['D2', 'D3', 'D4', 'D5']);
    expect(undone.remaining.slice(0, 4)).toEqual(['D2', 'D3', 'D4', 'D5']);
    expect(undone.skipped).toEqual([]);
  });
});

describe('council scenarios: duplicates', () => {
  it('DP-1: a song both added and in the List plays once this round (a and b) (one-copy switch off)', () => {
    let a = addUpNext(tap(E, LibD, 'D1', 'All songs'), ['D8'], false, false);
    expect(queueRows(a, false).filter((r) => r.id === 'D8').map((r) => [r.kind, r.dup])).toEqual([
      ['added', false],
      ['left', true],
    ]);
    expect(upcoming(a, 99).filter((x) => x === 'D8')).toHaveLength(1);
    expect(playOut(a).heard.filter((x) => x === 'D8')).toHaveLength(1);
    a = removeUpcoming(a, 0); // the Added copy removed before it plays: the Left copy plays normally
    expect(playOut(a).heard.filter((x) => x === 'D8')).toHaveLength(1);

    let b = build(PP, 'Peach Prism + Ivy Frost', ['M7', 'M10', 'M2', 'M11'], 0);
    b = addUpNext(b, ['M10'], true, false);
    expect(queueRows(b, false).map((r) => [r.id, r.dup])).toEqual([
      ['M10', false],
      ['M10', true],
      ['M2', false],
      ['M11', false],
    ]);
    expect(playOut(b).heard).toEqual(['M10', 'M2', 'M11']);
  });

  it('DP-2: a song matching two chips is in the List once and plays once per round', () => {
    let q = setRepeat(playAll(E, ['A2', 'A12', 'A2'], { shuffle: true, label: 'K.R. Mehra + Arjun Sethi' }, 5), 'all');
    expect(q.source).toEqual(RM);
    const seq = [q.current!, ...Array.from({ length: 5 }, () => (q = next(q, true)).current!)];
    for (let r = 0; r < 3; r++) expect(seq.slice(r * 2, r * 2 + 2).filter((x) => x === 'A2')).toHaveLength(1);
  });

  it('J3, J5: a deliberate double add plays twice; re-adding a heard song plays it again (one-copy switch off)', () => {
    let q = addUpNext(tap(E, PP, 'M2', 'Peach Prism'), ['M9', 'M9'], false, false);
    expect(nexts(q, 1).current).toBe('M9');
    expect(nexts(q, 2).current).toBe('M9');
    q = addUpNext(next(q, false), ['M2'], true, false);
    expect(next(q, false).current).toBe('M2');
  });
});

describe('council scenarios: repeat', () => {
  it('RP-1: on the last song the card shows the next round; it plays exactly that; Previous crosses the wrap', () => {
    const q = setRepeat(build(PP, 'Peach Prism', ['M10', 'M11', 'M7', 'M2'], 3), 'all');
    const v = queueView(q);
    expect(v.upNextCount).toBe(0);
    expect(v.end.kind).toBe('round');
    if (v.end.kind !== 'round') return;
    expect(v.end.round).toBe(2);
    expect(v.end.shuffled).toBe(true);
    expect(v.end.ids).toHaveLength(4);
    expect(v.end.ids[0]).not.toBe('M2');
    const n = next(q, true);
    expect(n.current).toBe(v.end.ids[0]);
    expect(n.remaining).toEqual(v.end.ids.slice(1));
    expect(back(n).current).toBe('M2');
  });

  it('RP-2: long shuffled sessions: every round plays all 6 once, spacing at every join (seeds 1-200)', () => {
    expect([spacingK(4), spacingK(6), spacingK(469), spacingK(1), spacingK(2)]).toEqual([1, 2, 10, 1, 1]);
    for (let seed = 1; seed <= 200; seed++) {
      let q = setRepeat(playAll(E, ChillLong, { shuffle: true, label: 'Chill + Over 8 min' }, seed), 'all');
      const seq = [q.current!];
      for (let i = 0; i < 29; i++) seq.push((q = next(q, true)).current!);
      const rounds = Array.from({ length: 5 }, (_, r) => seq.slice(r * 6, r * 6 + 6));
      rounds.forEach((r) => expect(sorted(r)).toEqual(sorted(ChillLong)));
      for (let r = 1; r < 5; r++) {
        const tail = rounds[r - 1].slice(-2);
        expect(rounds[r].slice(0, 2).some((x) => tail.includes(x))).toBe(false);
        expect(rounds[r]).not.toEqual(rounds[r - 1]);
      }
      for (let i = 1; i < seq.length; i++) expect(seq[i]).not.toBe(seq[i - 1]);
    }
  });

  it('RP-3: removed songs stay out of the next round; added songs play before it; Previous crosses the wrap', () => {
    let q = setRepeat(build(PPD, 'Peach Prism', ['D2', 'D12', 'D3', 'D11'], 0), 'all');
    q = removeId(q, 'D12');
    q = next(q, false);
    expect(q.current).toBe('D3');
    q = next(q, false);
    expect(q.current).toBe('D11');
    q = addUpNext(q, ['D8'], false);
    const v = queueView(q);
    expect(v.added.map((r) => r.id)).toEqual(['D8']);
    if (v.end.kind !== 'round') throw new Error('expected a round preview');
    expect(sorted(v.end.ids)).toEqual(sorted(['D2', 'D3', 'D11']));
    expect(v.end.ids[0]).not.toBe('D11');
    q = next(q, false);
    expect(q.current).toBe('D8');
    expect(nextRound(q)).toEqual(v.end.ids); // the preview does not move while added songs play
    q = next(q, true);
    expect(q.current).toBe(v.end.ids[0]);
    expect(back(q).current).toBe('D8');
  });

  it('RP-4: repeat one loops; Next moves on and repeat one stays on, so the new song loops (D2-A)', () => {
    let q = setRepeat(build(Liked, 'Liked', ['M11', 'M8', 'M6', 'M3'], 0, { repeat: 'off' }), 'one');
    q = nexts(q, 3);
    expect(q.current).toBe('M11');
    expect(queueView(q).end.kind).toBe('one');
    q = next(q, false);
    expect(q.current).toBe('M8');
    expect(q.repeat).toBe('one');
    expect(next(q, true).current).toBe('M8');
    expect(back(q).current).toBe('M11');
    expect(back(q).repeat).toBe('one');
  });

  it('RP-5: a 1-song List on repeat all loops, and the card says so', () => {
    let q = setRepeat(playAll(E, LikedPP, { shuffle: true, label: 'Liked + Peach Prism' }), 'all');
    expect(queueView(q).end.kind).toBe('loop1');
    q = next(q, true);
    expect(q.current).toBe('M11');
    q = next(q, true);
    expect(q.current).toBe('M11');
    expect(q.ended).toBe(false);
  });

  it('RP-6: the end of the list keeps the last song, and Play starts the List again (and shuffled)', () => {
    let q = nexts(playAll(E, LikedA, { shuffle: false, label: 'Liked' }), 4, false);
    expect(q.current).toBe('A7');
    q = addUpNext(q, ['A11'], false);
    const v = queueView(q);
    expect(v.added.map((r) => r.id)).toEqual(['A11']);
    expect(v.left.map((r) => r.id)).toEqual(['A10']);
    expect(v.end.kind).toBe('stops');
    q = nexts(q, 3);
    expect(q.ended).toBe(true);
    expect(q.current).toBe('A10');
    expect(upcoming(q)).toEqual([]);
    const again = playAgain(q);
    expect(again.current).toBe('A2');
    expect(again.ended).toBe(false);
    expect(again.round).toBe(1);
    const shuffled = playAgain(setShuffle(q, true));
    expect(shuffled.shuffle).toBe(true);
    expect(sorted([shuffled.current!, ...shuffled.remaining])).toEqual(sorted(LikedA));
  });
});

describe('council scenarios: previous', () => {
  it('PV-1: Previous right after shuffle on goes back to the song heard', () => {
    let q = setShuffle(nexts(playAll(E, Gym, { shuffle: false, label: 'Gym' }), 2, false), true);
    q = back(q);
    expect(q.current).toBe('M6');
    q = next(q, false);
    expect(q.current).toBe('M12');
    q = next(q, false);
    expect(['M5', 'M2']).toContain(q.current);
  });

  it('PV-2: Previous follows what was heard, never the list neighbour (a and b)', () => {
    let a = next(playAll(E, PPD, { shuffle: false, label: 'Peach Prism' }), false);
    a = next(setShuffle(a, true), false);
    a = back(a);
    expect(a.current).toBe('D3');
    expect(back(a).current).toBe('D2');
    const order = ['D3', 'D8', 'D12', 'D1', 'D5', 'D2', 'D4', 'D6', 'D7', 'D9', 'D10', 'D11'];
    const b = setShuffle(build(LibD, 'All songs', order, 2), false);
    expect(back(b).current).toBe('D8');
  });

  it('PV-3: Previous from an added song keeps it; Previous after one goes back to it', () => {
    const q = addUpNext(tap(E, JX, 'D6', 'Jules xx'), ['D8'], false);
    let a = next(q, false);
    expect(a.current).toBe('D8');
    a = back(a);
    expect(a.current).toBe('D6');
    a = next(a, false);
    expect(a.current).toBe('D8');
    a = next(a, false);
    expect(a.current).toBe('D9');
    const b = nexts(q, 2);
    expect(b.current).toBe('D9');
    expect(back(b).current).toBe('D8');
  });

  it('PV-4: with nothing heard and shuffle off, Previous plays the song above (F4)', () => {
    let q = tap(E, FJ, 'D7', 'Theo again.. + Jules xx');
    q = back(q);
    expect(q.current).toBe('D6');
    expect(next(q, false).current).toBe('D7');
    expect(previous(setShuffle(tap(E, FJ, 'D7', 'x'), true), 1).restart).toBe(true);
  });
});

describe('council scenarios: filters and flows', () => {
  it("FL-1: the user flow: a filter changes nothing; shuffle mixes the 8 left; repeat all shows round 2; off restores order", () => {
    let q = nexts(tap(E, LibM, 'M1', 'All songs', { origin: 'all' }), 3, false);
    expect(q.current).toBe('M4');
    expect(isSameList(q, PP, 'Peach Prism')).toBe(false); // the strip shows; the queue is untouched
    q = setShuffle(q, true);
    let v = queueView(q);
    expect(v.label).toBe('All songs');
    expect(v.shuffle).toBe(true);
    expect([v.left.length, v.listSize]).toEqual([8, 12]);
    expect(sorted(q.remaining)).toEqual(sorted(['M5', 'M6', 'M7', 'M8', 'M9', 'M10', 'M11', 'M12']));
    q = setRepeat(q, 'all');
    v = queueView(q);
    if (v.end.kind !== 'round') throw new Error('expected round 2');
    expect(v.end.ids).toHaveLength(12);
    expect(v.end.ids[0]).not.toBe(q.remaining[q.remaining.length - 1]);
    q = setShuffle(q, false);
    expect(q.remaining).toEqual(['M5', 'M6', 'M7', 'M8', 'M9', 'M10', 'M11', 'M12']);
  });

  it('FL-2: the Shuffle pill on a filtered list starts that list now', () => {
    let q = tap(E, Liked, 'M8', 'Liked');
    q = playAll(q, PP, { shuffle: true, label: 'Peach Prism', origin: 'filters' });
    expect(PP).toContain(q.current);
    expect(sorted(q.remaining)).toEqual(sorted(PP.filter((x) => x !== q.current)));
    expect(queueView(q).label).toBe('Peach Prism');
    expect(isSameList(q, PP, 'Peach Prism')).toBe(true); // strip gone
    q = nexts(q, 3);
    expect(q.ended).toBe(false);
    expect(next(q, true).ended).toBe(true);
  });

  it('FL-3: browsing filters to queue songs never changes the List', () => {
    let q = setRepeat(playAll(E, LibD, { shuffle: true, label: 'All songs', origin: 'all' }), 'all');
    q = addUpNext(q, ['D1'], false);
    q = addUpNext(q, ['D5'], false);
    q = addUpNext(q, ['D12'], true);
    expect(q.upNext).toEqual(['D12', 'D1', 'D5']);
    expect(q.label).toBe('All songs');
    expect(q.source).toEqual(LibD);
    expect(isSameList(q, ['D1', 'D5'], 'Kaylen Grace')).toBe(false);
  });

  it('FL-4: Update the mix keeps Now and the heard songs; new songs join, songs that no longer match leave (D1-C)', () => {
    let q = setRepeat(build(Cook, 'Ustad Faiz + Lofi Meera', ['A9', 'A5', 'A8', 'A7', 'A3'], 1, { origin: 'filters' }), 'all');
    q = updateMix(q, CookBE, { label: 'Ustad Faiz + Lofi Meera + Ben Ellis', origin: 'filters' });
    expect(q.current).toBe('A5');
    expect(q.history).toEqual(['A9']);
    expect(sorted(q.remaining)).toEqual(sorted(['A8', 'A7', 'A3', 'A1']));
    expect(q.remaining.filter((x) => x !== 'A1')).toEqual(['A8', 'A7', 'A3']);
    let v = queueView(q);
    expect([v.label, v.left.length, v.listSize]).toEqual(['Ustad Faiz + Lofi Meera + Ben Ellis', 4, 6]);
    while (q.current !== 'A8') q = next(q, true);
    q = updateMix(q, ['A1', 'A5', 'A7'], { label: 'Ustad Faiz + Ben Ellis', origin: 'filters' });
    expect(q.current).toBe('A8');
    expect(q.remaining).not.toContain('A3');
    v = queueView(q);
    if (v.end.kind !== 'round') throw new Error('expected round 2');
    expect(sorted(v.end.ids)).toEqual(sorted(['A1', 'A5', 'A7']));
    // playlist variant, in order
    let p = next(playAll(E, DeepWork, { shuffle: false, label: 'Deep Work', origin: 'playlist' }), false);
    expect(p.current).toBe('A3');
    p = updateMix(p, [...DeepWork, 'A10'], { label: 'Deep Work', origin: 'playlist' });
    expect(p.remaining).toEqual(['A5', 'A6', 'A9', 'A10']);
  });

  it('FL-5: a one-song search tap while music plays goes first in Added by you; the mix continues after it (D4)', () => {
    const order = ['M3', 'M12', 'M1', 'M6', 'M10', 'M8', 'M2', 'M5', 'M9', 'M4', 'M11', 'M7'];
    let q = setRepeat(build(LibM, 'All songs', order, 3, { origin: 'all' }), 'all');
    q = addUpNext(q, ['M9'], false);
    const leftBefore = q.remaining;
    const o = { label: 'Search “chandni”', origin: 'search' as const, playing: true };
    expect(isQueueTap(q, ['M8'], o)).toBe(true);
    q = playFrom(q, ['M8'], 0, undefined, o);
    expect(q.current).toBe('M6'); // the playing song is not cut
    expect(q.upNext).toEqual(['M8', 'M9']); // first in Added by you
    expect(q.label).toBe('All songs');
    expect(jumpToUpcoming(q, 0).current).toBe('M8'); // the user can skip to it
    q = next(q, true);
    expect(q.current).toBe('M8');
    expect(q.remaining).toEqual(leftBefore.filter((x) => x !== 'M8'));
    q = next(q, true);
    expect(q.current).toBe('M9');
    q = next(q, true);
    expect(q.current).toBe(leftBefore.filter((x) => x !== 'M8' && x !== 'M9')[0]);
    // nothing playing: a one-song List
    const idle = playFrom(build(LibM, 'All songs', order, 3), ['M8'], 0, undefined, { ...o, playing: false });
    expect([idle.current, idle.source, idle.remaining]).toEqual(['M8', ['M8'], []]);
  });
});

describe('council scenarios: reload and missing files', () => {
  it('RL-1: a saved queue reloads exactly (nothing reshuffled)', () => {
    let q = setRepeat(build(PP, 'Peach Prism', ['M7', 'M2', 'M11', 'M10'], 2), 'all');
    q = addUpNext(removeId(q, 'M10'), ['M9'], false);
    const loaded = migrateQueue(JSON.parse(JSON.stringify(q)));
    expect(loaded).toEqual(q);
    expect(nextRound(loaded)).toEqual(nextRound(q));
    expect(queueView(loaded)).toEqual(queueView(q));
  });

  it("RL-2: Now's file gone at resume: everything else is kept and the next playable song becomes Now", () => {
    let q = setRepeat(build(PP, 'Peach Prism', ['M7', 'M2', 'M11', 'M10'], 2), 'all');
    q = addUpNext(q, ['M9'], false);
    const r = skipMissing(q, 'M11');
    expect(r.current).toBe('M9');
    expect(r.remaining).toEqual(['M10']);
    expect(r.history).toEqual(['M7', 'M2']); // the missing song was never heard
    expect(r.skipped).toEqual(['M11']);
    expect(r.removed).toEqual([]);
    expect([r.label, r.repeat, r.shuffle]).toEqual(['Peach Prism', 'all', true]);
  });

  it('RL-2: an old saved queue (v1) migrates: Left after the cursor, Played before it', () => {
    const v1 = { source: ['a', 'b', 'c', 'd', 'e'], order: [2, 0, 4, 1, 3], pos: 2, upNext: ['x'], current: 'e', currentFromUpNext: false, shuffle: true, repeat: 'all', seed: 9 };
    const q = migrateQueue(v1);
    expect(q.v).toBe(2);
    expect([q.current, q.remaining, q.history, q.upNext, q.shuffle, q.repeat]).toEqual(['e', ['b', 'd'], ['c', 'a'], ['x'], true, 'all']);
    expect(nexts(q, 2).current).toBe('b'); // Added by you ('x') first, then Left
    const fromUp = migrateQueue({ ...v1, current: 'x', currentFromUpNext: true, upNext: [] });
    expect([fromUp.current, fromUp.remaining, fromUp.history]).toEqual(['x', ['b', 'd'], ['c', 'a', 'e']]);
    expect(migrateQueue(undefined)).toEqual(emptyQueue());
    expect(migrateQueue({ junk: 1 }).current).toBeNull();
  });

  it('RL-3: a missing song during playback is skipped (to Skipped, not Removed) and the next one plays', () => {
    let q = tap(E, LibD, 'D1', 'All songs');
    q = next(q, true);
    expect(q.current).toBe('D2');
    q = skipMissing(q, 'D2');
    expect(q.current).toBe('D3');
    expect(q.skipped).toEqual(['D2']);
    expect(q.removed).toEqual([]);
    expect(q.history).toEqual(['D1']);
    // every remaining song missing: the queue ends with the missing song as Now
    let last = tap(E, ['a', 'b'], 'a', 'x');
    last = skipMissing(next(last, true), 'b');
    expect(last.ended).toBe(true);
  });

  it('RL-4: queue edits are plain state changes, so every edit can be saved at once (player saves on change)', () => {
    let q = tap(E, LibD, 'D1', 'All songs');
    const a = removeUpcoming(q, 0);
    const b = addUpNext(a, ['D9'], false);
    const c = setShuffle(b, true);
    for (const s of [a, b, c]) expect(migrateQueue(JSON.parse(JSON.stringify(s)))).toEqual(s);
    q = c;
    expect(q.removed).toEqual(['D2']);
  });
});

/* ---------- User flows and decisions ---------- */
describe("user flows", () => {
  it('Peach Prism flow: filter, shuffle, repeat all, open the card, shuffle off: everything makes sense', () => {
    // Playing All songs (hundreds in real life); he filters Peach Prism, sets shuffle on and clicks repeat once.
    let q = nexts(playAll(E, LibM, { shuffle: false, label: 'All songs', origin: 'all' }), 2, false);
    expect(q.current).toBe('M3');
    expect(isSameList(q, PP, 'Peach Prism')).toBe(false); // "Still playing All songs · Play these 4 · ..."
    q = setRepeat(setShuffle(q, true), 'all');
    let v = queueView(q);
    expect(v.label).toBe('All songs'); // the card says where the music comes from
    expect(v.left.map((r) => r.id)).not.toContain('M1');
    expect(v.left.map((r) => r.id)).not.toContain('M2');
    expect(sorted(v.left.map((r) => r.id))).toEqual(sorted(LibM.slice(3)));
    expect(v.end.kind).toBe('round');
    q = setShuffle(q, false);
    expect(q.remaining).toEqual(LibM.slice(3)); // whatever wasn't played, in the initial order
    // then "Shuffle these 4": the Peach Prism List
    q = playAll(q, PP, { shuffle: true, label: 'Peach Prism', origin: 'filters' }, 3);
    v = queueView(q);
    expect([v.label, v.left.length, v.listSize, v.repeat]).toEqual(['Peach Prism', 3, 4, 'all']);
    if (v.end.kind !== 'round') throw new Error('expected round 2');
    expect(sorted(v.end.ids)).toEqual(sorted(PP));
  });

  it('shuffle on then off returns the same Left in list order', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const q = nexts(tap(E, LibA, 'A2', 'All songs'), 3, false);
      const offAgain = setShuffle(setShuffle(q, true, seed), false);
      expect(offAgain.remaining).toEqual(q.remaining);
      expect(offAgain.current).toBe(q.current);
      expect(offAgain.history).toEqual(q.history);
    }
  });

  it('D4: only a one-song SEARCH list queues, only while something plays, and never the song already playing', () => {
    const q = playAll(E, LibM, { shuffle: false, label: 'All songs' });
    const o = { label: 'Search “chandni”', origin: 'search' as const, playing: true };
    expect(isQueueTap(q, ['M8'], o)).toBe(true);
    expect(isQueueTap(q, ['M8', 'M9'], o)).toBe(false); // a two-song result is a List
    expect(isQueueTap(q, ['M8'], { ...o, origin: 'filters' })).toBe(false);
    expect(isQueueTap(q, ['M8'], { ...o, playing: false })).toBe(false);
    expect(playFrom(q, ['M1'], 0, undefined, o)).toBe(q); // tapping the playing song changes nothing
    const ended = { ...q, ended: true };
    expect(isQueueTap(ended, ['M8'], o)).toBe(false);
  });

  it('D3: Bring back returns removed songs to Left (list order, or a random spot shuffled); a new List clears removals', () => {
    let q = tap(E, LibD, 'D1', 'All songs');
    q = removeId(removeId(q, 'D4'), 'D9');
    q = bringBack(q, ['D9']);
    expect(q.removed).toEqual(['D4']);
    expect(q.remaining).toEqual(['D2', 'D3', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10', 'D11', 'D12']);
    const s = bringBack(setShuffle(q, true));
    expect(s.removed).toEqual([]);
    expect(sorted(s.remaining)).toEqual(sorted(LibD.slice(1)));
    expect(tap(q, PPD, 'D2', 'Peach Prism').removed).toEqual([]);
    expect(playAll(q, LibD, { shuffle: false, label: 'All songs' }).removed).toEqual([]);
  });

  it('G3: removing a next-round row takes it out of later rounds too', () => {
    let q = setRepeat(build(PP, 'Peach Prism', ['M10', 'M11', 'M7', 'M2'], 3), 'all');
    const preview = nextRound(q);
    q = removeFromNextRound(q, 0);
    expect(q.removed).toEqual([preview[0]]);
    expect(nextRound(q)).not.toContain(preview[0]);
    expect(nextRound(q)).toHaveLength(3);
  });

  it('the next-round preview never moves when walking with Previous / Next (R4)', () => {
    let q = setRepeat(playAll(E, ChillLong, { shuffle: true, label: 'x' }, 11), 'all');
    q = nexts(q, 3);
    const preview = nextRound(q);
    const walked = next(back(back(q)), false);
    expect(nextRound(walked)).toEqual(preview);
    expect(nextRound(next(walked, false))).toEqual(preview);
  });
});
