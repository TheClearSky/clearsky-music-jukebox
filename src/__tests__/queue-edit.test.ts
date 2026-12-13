import { describe, expect, it } from 'vitest';
import { addUpNext, clearUpNext, emptyQueue, jumpToUpcoming, playFrom, promoteUpcoming, removeUpcoming, upcoming } from '@/player/queue';

const base = () => addUpNext(playFrom(emptyQueue(), ['a', 'b', 'c', 'd'], 0), ['x', 'y'], false);

describe('queue editing', () => {
  it('removes from up next and from the source', () => {
    expect(upcoming(base())).toEqual(['x', 'y', 'b', 'c', 'd']);
    expect(upcoming(removeUpcoming(base(), 1))).toEqual(['x', 'b', 'c', 'd']);
    const q = removeUpcoming(base(), 3); // 'c'
    expect(upcoming(q)).toEqual(['x', 'y', 'b', 'd']);
    expect(q.source).toEqual(['a', 'b', 'c', 'd']); // the source list itself is untouched
    expect(q.removed).toEqual(['c']); // a Left row goes to Removed (D3-B)
    expect(removeUpcoming(base(), 99)).toEqual(base());
  });
  it('promotes a track to play next', () => {
    expect(upcoming(promoteUpcoming(base(), 3))).toEqual(['c', 'x', 'y', 'b', 'd']);
    expect(promoteUpcoming(base(), 0)).toEqual(base());
  });
  it('jumps into up next (keeps every other added item: council G5 / RM-4)', () => {
    const q = jumpToUpcoming(base(), 1);
    expect(q.current).toBe('y');
    expect(q.upNext).toEqual(['x']);
    expect(upcoming(q)).toEqual(['x', 'b', 'c', 'd']);
  });
  it('jumps into the source (keeps up next)', () => {
    const q = jumpToUpcoming(base(), 3);
    expect(q.current).toBe('c');
    expect(upcoming(q)).toEqual(['x', 'y', 'd']);
  });
  it('clears up next', () => {
    expect(upcoming(clearUpNext(base()))).toEqual(['b', 'c', 'd']);
  });
});
