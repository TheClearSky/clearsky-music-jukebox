import { afterEach, describe, expect, it } from 'vitest';
import { addUpNext, emptyQueue, moveUpcoming, next, queueRows, removeUpcoming, setRepeat, type QueueState } from '@/player/queue';
import { guestUndoRules, movedByRemove, planUndo, undoMoves } from '@/together/remoteQueue';

/**
 * M12 follow-ups (2026-12-19): the host's Undo of a guest's REMOVE after the queue moved on (mirrors
 * guestUndoRules.putBackMoves in m14-smallfix.test.ts). Made-up song ids only.
 */

// Now 'a'; Left b c d e; Added by you x y; a replay r.
const q0 = (patch: Partial<QueueState> = {}): QueueState => ({
  ...emptyQueue(), source: ['a', 'b', 'c', 'd', 'e'], current: 'a', roundPlayed: ['a'], remaining: ['b', 'c', 'd', 'e'], upNext: ['x', 'y'], forward: ['r'], ...patch,
});
const rowOf = (q: QueueState, id: string) => queueRows(q).findIndex((r) => r.id === id);
/** A guest's Remove as session.ts runs it: the move recorded on the queue before. */
function guestRemove(before: QueueState, id: string) {
  const k = rowOf(before, id);
  return { after: removeUpcoming(before, k), moves: movedByRemove(before, k) };
}
const parts = (q: QueueState) => ({ forward: q.forward, upNext: q.upNext, remaining: q.remaining });
/** No song twice anywhere in the queue (Now included). */
const oneCopy = (q: QueueState) => {
  const all = [...(q.current && !q.ended ? [q.current] : []), ...q.forward, ...q.upNext, ...q.remaining];
  return new Set(all).size === all.length;
};

afterEach(() => {
  guestUndoRules.putBackRemoves = true;
  guestUndoRules.putBackMoves = true;
});

describe('M12 follow-ups: Undo of a guest Remove after the queue moved on', () => {
  it('a List song removed, then the host added a song: Undo puts it back in Left at its place and out of Removed', () => {
    const before = q0();
    const { after, moves } = guestRemove(before, 'c');
    expect(after.remaining).toEqual(['b', 'd', 'e']);
    expect(after.removed).toEqual(['c']);
    expect(moves).toEqual([{ id: 'c', from: 'remaining', to: 'gone', prev: ['b'], heard: 0 }]);
    const cur = addUpNext(after, ['w'], false); // the queue moved on: the old rule said "Can't undo that"
    const plan = planUndo('remove', after, cur, [], moves);
    expect(plan.kind).toBe('queue');
    if (plan.kind !== 'queue') return;
    expect(parts(plan.queue)).toEqual({ forward: ['r'], upNext: ['x', 'y', 'w'], remaining: ['b', 'c', 'd', 'e'] });
    expect(plan.queue.removed).toEqual([]);
    expect(plan.undone).toEqual(['c']);
    expect(oneCopy(plan.queue)).toBe(true);
  });

  it('the song before it has played since: it goes back after the nearest earlier song still there (or first)', () => {
    const before = q0({ upNext: [], forward: [] });
    const { after, moves } = guestRemove(before, 'd');
    expect(moves[0].prev).toEqual(['c', 'b']);
    let cur = next(after, false); // b plays
    let plan = planUndo('remove', after, cur, [], moves);
    expect(plan.kind === 'queue' && plan.queue.remaining).toEqual(['c', 'd', 'e']);
    cur = next(cur, false); // c plays too: d goes first
    plan = planUndo('remove', after, cur, [], moves);
    expect(plan.kind === 'queue' && plan.queue.remaining).toEqual(['d', 'e']);
    expect(plan.kind === 'queue' && plan.queue.current).toBe('c'); // the playing song is not touched
  });

  it('an Added by you song removed: back into Added by you after its earlier neighbour', () => {
    const before = q0({ upNext: ['x', 'y', 'z'] });
    const { after, moves } = guestRemove(before, 'y');
    expect(after.upNext).toEqual(['x', 'z']);
    const cur = moveUpcoming(addUpNext(after, ['w'], true), rowOf(addUpNext(after, ['w'], true), 'z'), -1); // w x z -> w z x
    expect(cur.upNext).toEqual(['w', 'z', 'x']);
    const plan = planUndo('remove', after, cur, [], moves);
    expect(plan.kind === 'queue' && plan.queue.upNext).toEqual(['w', 'z', 'x', 'y']);
  });

  it('a replay row (after Previous) removed: back into the replays', () => {
    const before = q0({ forward: ['r', 's'] });
    const { after, moves } = guestRemove(before, 's');
    const cur = addUpNext(after, ['w'], false);
    const plan = planUndo('remove', after, cur, [], moves);
    expect(plan.kind === 'queue' && plan.queue.forward).toEqual(['r', 's']);
  });

  it('one copy: a removed song that is waiting again (someone added it) is left alone; nothing else = "cannot"', () => {
    const before = q0();
    const { after, moves } = guestRemove(before, 'c');
    const cur = addUpNext(after, ['c'], true); // added back by hand: it waits in Added by you
    expect(planUndo('remove', after, cur, [], moves)).toEqual({ kind: 'cannot' });
    const playing = { ...after, current: 'x', upNext: ['y'], history: ['a'] }; // ... or it is playing now
    expect(undoMoves({ ...playing, current: 'c' }, moves)).toBeNull();
  });

  it('a removed Added song that has played since (added again and heard) does not come back', () => {
    const before = q0({ forward: [] });
    const { after, moves } = guestRemove(before, 'y');
    let cur = addUpNext(after, ['y'], true); // y added again, then played
    cur = next(cur, false);
    expect(cur.current).toBe('y');
    cur = next(cur, false); // y is in Played now, x plays
    expect(cur.upNext.includes('y')).toBe(false);
    expect(planUndo('remove', after, cur, [], moves)).toEqual({ kind: 'cannot' });
  });

  it('a List song played or skipped this round: Undo takes it out of Removed only (back from the next round)', () => {
    const before = q0({ upNext: [], forward: [] });
    const { after, moves } = guestRemove(before, 'c');
    const cur = { ...after, skipped: ['c'] };
    const plan = planUndo('remove', after, { ...cur, remaining: ['d', 'e'], current: 'b', history: ['a'] }, [], moves);
    expect(plan.kind).toBe('queue');
    if (plan.kind !== 'queue') return;
    expect(plan.queue.removed).toEqual([]);
    expect(plan.queue.remaining).toEqual(['d', 'e']);
  });

  it('after a wrap (Repeat all) the removed song is still out (D3-B): Undo brings it into the new round at its place', () => {
    const before = setRepeat(q0({ upNext: [], forward: [] }), 'all');
    const { after, moves } = guestRemove(before, 'c');
    let cur = after;
    for (let i = 0; i < 5; i++) cur = next(cur, false); // b d e, the wrap (a), then b of round 2
    expect(cur.round).toBe(2);
    expect(cur.current).toBe('b');
    expect([cur.current, ...cur.remaining].includes('c')).toBe(false);
    const plan = planUndo('remove', after, cur, [], moves);
    expect(plan.kind).toBe('queue');
    if (plan.kind !== 'queue') return;
    expect(plan.queue.removed).toEqual([]);
    expect(plan.queue.remaining).toEqual(['c', 'd', 'e']); // after b (playing): first in Left
    expect(oneCopy(plan.queue)).toBe(true);
  });

  it('a new List started since (the song is not in it): left alone', () => {
    const before = q0();
    const { after, moves } = guestRemove(before, 'c');
    const cur: QueueState = { ...after, source: ['k', 'l'], remaining: ['l'], current: 'k', roundPlayed: ['k'], removed: [] };
    expect(planUndo('remove', after, cur, [], moves)).toEqual({ kind: 'cannot' });
  });

  it('nothing changed since: the exact queue before, as before (restore-queue)', () => {
    const before = q0();
    const { after, moves } = guestRemove(before, 'c');
    expect(planUndo('remove', after, after, [], moves)).toEqual({ kind: 'restore-queue' });
  });

  it('the switch off: the old rule (a remove cannot be undone once the queue moved on)', () => {
    guestUndoRules.putBackRemoves = false;
    const before = q0();
    const { after, moves } = guestRemove(before, 'c');
    expect(planUndo('remove', after, addUpNext(after, ['w'], false), [], moves)).toEqual({ kind: 'cannot' });
    expect(planUndo('remove', after, after, [], moves)).toEqual({ kind: 'restore-queue' });
  });

  it('putBackMoves off does not turn off removes (separate switches)', () => {
    guestUndoRules.putBackMoves = false;
    const before = q0();
    const { after, moves } = guestRemove(before, 'b');
    const plan = planUndo('remove', after, addUpNext(after, ['w'], false), [], moves);
    expect(plan.kind === 'queue' && plan.queue.remaining).toEqual(['b', 'c', 'd', 'e']);
  });

  it('an unknown row records nothing', () => {
    expect(movedByRemove(q0(), 99)).toEqual([]);
  });
});
