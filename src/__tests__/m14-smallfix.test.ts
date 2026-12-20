import { afterEach, describe, expect, it } from 'vitest';
import { addOutcome, addUpNext, emptyQueue, moveUpcoming, next, queueRows, removeUpcoming, setRepeat, type QueueState } from '@/player/queue';
import { guestUndoRules, movedByAdd, movedByReorder, planUndo, undoMoves } from '@/together/remoteQueue';
import { keyColumns, remoteFit } from '@/together/ui/m12Look';

/**
 * M14 leftovers item 10 (2026-12-19): the host's Undo of a guest's MOVE after the queue moved on (List rows too), and
 * look b's key columns. Made-up song ids only.
 */

// Now 'a'; Left b c d e; Added by you x y; a replay r.
const q0 = (patch: Partial<QueueState> = {}): QueueState => ({
  ...emptyQueue(), source: ['a', 'b', 'c', 'd', 'e'], current: 'a', roundPlayed: ['a'], remaining: ['b', 'c', 'd', 'e'], upNext: ['x', 'y'], forward: ['r'], ...patch,
});
const rowOf = (q: QueueState, id: string) => queueRows(q).findIndex((r) => r.id === id);

/** A guest's Play next / Add (D6 C) as session.ts runs it: the outcome, the moves recorded on the queue before. */
function guestAdd(before: QueueState, ids: string[], playNext: boolean) {
  const outcome = addOutcome(before, ids);
  const after = addUpNext(before, ids, playNext);
  return { after, added: outcome.added, moves: movedByAdd(before, outcome.moved) };
}
/** A guest's Move up / down as session.ts runs it. */
function guestMove(before: QueueState, id: string, by: number) {
  const k = rowOf(before, id);
  return { after: moveUpcoming(before, k, by), moves: movedByReorder(before, k, by) };
}
const parts = (q: QueueState) => ({ forward: q.forward, upNext: q.upNext, remaining: q.remaining });

afterEach(() => {
  guestUndoRules.putBackMoves = true;
  remoteFit.keyColumns = true;
});

describe('M14 item 10: Undo of a guest move after the queue moved on', () => {
  it('Play next on a List song (it MOVED to Added by you), then the host added a song: Undo puts it back in Left at its place', () => {
    const before = q0();
    const { after, added, moves } = guestAdd(before, ['d'], true);
    expect(after.upNext).toEqual(['d', 'x', 'y']);
    expect(after.remaining).toEqual(['b', 'c', 'e']); // out of Left for this round only (not Removed)
    expect(moves).toEqual([{ id: 'd', from: 'remaining', to: 'upNext', prev: ['c', 'b'] }]);
    const cur = addUpNext(after, ['w'], false); // the queue moved on: the old rule said "Can't undo that"
    const plan = planUndo('next', after, cur, added, moves);
    expect(plan.kind).toBe('queue');
    if (plan.kind !== 'queue') return;
    expect(parts(plan.queue)).toEqual({ forward: ['r'], upNext: ['x', 'y', 'w'], remaining: ['b', 'c', 'd', 'e'] });
    expect(plan.undone).toEqual(['d']);
    expect(plan.queue.removed).toEqual([]);
    expect(queueRows(plan.queue).filter((r) => r.id === 'd')).toHaveLength(1); // one copy (queueRules.oneCopy)
  });

  it('the songs before it have played since: it goes back to the head of Left', () => {
    const before = q0({ forward: [], upNext: [] });
    const { after, added, moves } = guestAdd(before, ['d'], false);
    let cur = next(after, true); // 'd' waits first in Added by you: it plays next
    expect(cur.current).toBe('d');
    expect(planUndo('add', after, cur, added, moves)).toEqual({ kind: 'cannot' }); // it has played: nothing to put back
    // instead the host played b and c from Left first ('d' still waits in Added by you)
    cur = { ...after, current: 'c', roundPlayed: ['a', 'b', 'c'], remaining: ['e'], history: ['a', 'b'] };
    const plan = planUndo('add', after, cur, added, moves);
    expect(plan.kind === 'queue' && parts(plan.queue)).toEqual({ forward: [], upNext: [], remaining: ['d', 'e'] });
  });

  it('a replay (after Previous) and an Added song moved by one Play next of several: both go back; a new song leaves', () => {
    const before = q0();
    const { after, added, moves } = guestAdd(before, ['r', 'y', 'z'], true);
    expect(added).toEqual(['z']);
    expect(after.upNext).toEqual(['r', 'y', 'z', 'x']);
    const cur = addUpNext(after, ['w'], false);
    const plan = planUndo('many', after, cur, added, moves);
    expect(plan.kind === 'queue' && parts(plan.queue)).toEqual({ forward: ['r'], upNext: ['x', 'y', 'w'], remaining: ['b', 'c', 'd', 'e'] });
  });

  it('Move up / Move down in the List (and in Added by you), then the queue moved on: the old order comes back', () => {
    const before = q0();
    const m1 = guestMove(before, 'c', 1);
    expect(m1.after.remaining).toEqual(['b', 'd', 'c', 'e']);
    const cur1 = addUpNext(m1.after, ['w'], true);
    const p1 = planUndo('move', m1.after, cur1, [], m1.moves);
    expect(p1.kind === 'queue' && parts(p1.queue)).toEqual({ forward: ['r'], upNext: ['w', 'x', 'y'], remaining: ['b', 'c', 'd', 'e'] });
    const m2 = guestMove(before, 'y', -1);
    expect(m2.after.upNext).toEqual(['y', 'x']);
    const cur2 = removeUpcoming(m2.after, rowOf(m2.after, 'd'));
    const p2 = planUndo('move', m2.after, cur2, [], m2.moves);
    expect(p2.kind === 'queue' && parts(p2.queue)).toEqual({ forward: ['r'], upNext: ['x', 'y'], remaining: ['b', 'c', 'e'] });
    expect(p2.kind === 'queue' && p2.queue.removed).toEqual(['d']); // the host's own removal stays
  });

  it('"out for this round only": after a wrap the song is back in Left already; Undo only takes it out of Added by you', () => {
    const before = setRepeat(q0({ forward: [], upNext: [], remaining: ['b', 'c'], source: ['a', 'b', 'c'] }), 'all');
    const { after, added, moves } = guestAdd(before, ['c'], false);
    // the round wrapped while 'c' still waited in Added by you (the host played on from Left):
    const cur: QueueState = { ...after, round: 2, current: 'a', roundPlayed: ['a'], remaining: ['b', 'c'], history: ['a', 'b'] };
    expect(queueRows(cur).map((r) => r.id)).toEqual(['c', 'b']); // one copy: Left's 'c' hidden while it waits in Added
    const plan = planUndo('add', after, cur, added, moves);
    expect(plan.kind === 'queue' && parts(plan.queue)).toEqual({ forward: [], upNext: [], remaining: ['b', 'c'] });
  });

  it('a new List started since (the song is not in it): Undo takes it out of Added by you, as if it never moved', () => {
    const before = q0();
    const { after, added, moves } = guestAdd(before, ['d'], true);
    const cur: QueueState = { ...after, source: ['m', 'n'], remaining: ['n'], roundPlayed: ['m'], current: 'm', forward: [] };
    const plan = planUndo('next', after, cur, added, moves);
    expect(plan.kind === 'queue' && parts(plan.queue)).toEqual({ forward: [], upNext: ['x', 'y'], remaining: ['n'] });
  });

  it('a song played, skipped or removed this round does not come back to Left', () => {
    const before = q0();
    const { after, moves } = guestAdd(before, ['d'], true);
    for (const patch of [{ skipped: ['d'] }, { removed: ['d'] }, { roundPlayed: ['a', 'd'] }] as Partial<QueueState>[]) {
      const cur = { ...addUpNext(after, ['w'], false), ...patch };
      const r = undoMoves(cur, moves);
      expect(r?.queue.remaining).toEqual(['b', 'c', 'e']);
      expect(r?.queue.upNext).toEqual(['x', 'y', 'w']);
    }
  });

  it('nothing changed since: the exact queue before, as before (restore-queue)', () => {
    const before = q0();
    const { after, added, moves } = guestAdd(before, ['d'], true);
    expect(planUndo('next', after, { ...after }, added, moves)).toEqual({ kind: 'restore-queue' });
  });

  it('the switch off: the old rule (a move cannot be undone once the queue moved on; an add takes out its new songs)', () => {
    guestUndoRules.putBackMoves = false;
    const before = q0();
    const m = guestMove(before, 'c', 1);
    expect(planUndo('move', m.after, addUpNext(m.after, ['w'], true), [], m.moves)).toEqual({ kind: 'cannot' });
    const a = guestAdd(before, ['d', 'z'], true);
    expect(planUndo('next', a.after, addUpNext(a.after, ['w'], false), a.added, a.moves)).toEqual({ kind: 'up-next', upNext: ['d', 'x', 'y', 'w'] });
  });

  it('a reorder that did not move (the top row up) records nothing to put back', () => {
    const before = q0();
    expect(movedByReorder(before, rowOf(before, 'r'), 0)).toEqual([]);
    expect(movedByReorder(before, 99, 1)).toEqual([]);
  });
});

describe('M14 item 10: look b keeps its key columns', () => {
  type A = { label: string; op: string };
  const k = (label: string, op: string): A => ({ label, op });
  const full = [k('Play now', 'now'), k('Play next', 'next'), k('Move up', 'move'), k('Move down', 'move'), k('Remove', 'remove')];
  it('the first row of a part (no Move up) and the last (no Move down) get an empty cell in that column', () => {
    const first = full.filter((a) => a.label !== 'Move up');
    const last = full.filter((a) => a.label !== 'Move down');
    const only = full.filter((a) => a.op !== 'move');
    expect(keyColumns(first).map((a) => a?.label ?? null)).toEqual(['Play now', 'Play next', null, 'Move down', 'Remove']);
    expect(keyColumns(last).map((a) => a?.label ?? null)).toEqual(['Play now', 'Play next', 'Move up', null, 'Remove']);
    expect(keyColumns(only).map((a) => a?.label ?? null)).toEqual(['Play now', 'Play next', null, null, 'Remove']);
    expect(keyColumns(full)).toEqual(full);
  });
  it('a search result (three keys, no Remove) is unchanged; the switch off gives the old rows', () => {
    const lib = [k('Play next', 'next'), k('Add to the end', 'add'), k('Play now', 'now')];
    expect(keyColumns(lib)).toEqual(lib);
    remoteFit.keyColumns = false;
    const first = full.slice(0, 2).concat(full.slice(3));
    expect(keyColumns(first)).toEqual(first);
  });
});
