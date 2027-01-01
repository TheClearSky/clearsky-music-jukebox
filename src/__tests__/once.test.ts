import { describe, expect, it } from 'vitest';
import { createOnce, kindOf } from '@/together/once';

/**
 * once.ts, the host's guard on guest requests (ANALYSIS.md X1 / X6 / X22, 2026-12-21). The laws are checked on every
 * sequence of up to 5 deliveries of 3 presses (each lost, repeated or overtaken), so no order is left out.
 */
type Press = { id: number; v: 'play' | 'pause' };
const presses: Press[] = [{ id: 1, v: 'pause' }, { id: 2, v: 'play' }, { id: 3, v: 'pause' }];
function* sequences(n: number): Generator<Press[]> {
  if (n === 0) return void (yield []);
  for (const s of sequences(n - 1)) {
    yield s;
    if (s.length === n - 1) for (const p of presses) yield [...s, p];
  }
}
const all = [...sequences(5)];

describe('once.ts: each request counts once, the newest press of a kind wins', () => {
  it(`every delivery order (${all.length} of them): the state is the newest press that arrived, each applied at most once`, () => {
    expect(all.length).toBe(1 + 3 + 9 + 27 + 81 + 243);
    for (const seq of all) {
      const o = createOnce();
      let state: string | null = null;
      const applied: number[] = [];
      for (const p of seq) if (o.take('ga', 'pagea1', p.id, kindOf(p.v))) (state = p.v, applied.push(p.id));
      const newest = seq.reduce<Press | null>((a, p) => (!a || p.id > a.id ? p : a), null);
      expect(state).toBe(newest?.v ?? null);
      expect(new Set(applied).size).toBe(applied.length);
    }
  });
  it('requests without a kind (next, queue edits): each distinct one once, in the order they come', () => {
    for (const seq of all) {
      const o = createOnce();
      const applied = seq.filter((p) => o.take('ga', 'pagea1', p.id, kindOf('next')));
      expect(applied.map((p) => p.id)).toEqual([...new Set(seq.map((p) => p.id))]);
    }
  });
  it('another page (a reload) or another member starts afresh; an older app (no page id) is as before', () => {
    const o = createOnce();
    expect(o.take('ga', 'pagea1', 5, 'play')).toBe(true);
    expect(o.take('ga', 'pagea1', 5, 'play')).toBe(false);
    expect(o.take('ga', 'pageb2', 5, 'play')).toBe(true);
    expect(o.take('gb', 'pagea1', 5, 'play')).toBe(true);
    expect(o.take('ga', 'pagea1', 4, 'play')).toBe(false); // (older than 5 of its kind)
    expect(o.take('ga', 'pagea1', 3, 'seek')).toBe(true); // (another kind)
    expect([o.take('ga', undefined, 1), o.take('ga', undefined, 1)]).toEqual([true, true]);
  });
  it('a reload of the host brings it back; broken saved data is left out', () => {
    const o = createOnce();
    o.take('ga', 'pagea1', 7, kindOf('next'));
    o.take('ga', 'pagea1', 8, 'play');
    const back = createOnce(JSON.parse(JSON.stringify(o.dump())));
    expect([back.take('ga', 'pagea1', 7), back.take('ga', 'pagea1', 6, 'play'), back.take('ga', 'pagea1', 9, 'play')]).toEqual([false, false, true]);
    for (const bad of [null, 5, 'x', [1], [['k', 'no', {}]], [['k', [1, 'two'], { play: 'x' }]]]) expect(() => createOnce(bad).take('ga', 'pagea1', 1)).not.toThrow();
  });
  it('kinds: play/pause/toggle are one kind; seek, shuffle, repeat each their own; next, prev and edits none', () => {
    expect(['play', 'pause', 'toggle', 'seek', 'shuffle', 'repeat', 'next', 'prev', 'add', 'qout'].map(kindOf)).toEqual(['play', 'play', 'play', 'seek', 'shuffle', 'repeat', undefined, undefined, undefined, undefined]);
  });
});

describe('a Next and a Pause of one page that overtake each other', () => {
  it('the host can ask which one was pressed last; a Next counts as a Play for an older Pause', () => {
    const o = createOnce();
    expect(o.newest('ga', 'pagea1', 'play')).toBe(-1);
    o.take('ga', 'pagea1', 5, 'play'); // the Pause, pressed after Next 4, came first
    expect(o.newest('ga', 'pagea1', 'play')).toBe(5);
    o.note('ga', 'pagea1', 7, 'play'); // Next 7
    expect(o.take('ga', 'pagea1', 6, 'play')).toBe(false); // the Pause from before it, late
    expect(o.take('ga', 'pagea1', 8, 'play')).toBe(true);
    expect(o.newest('ga', undefined, 'play')).toBe(-1);
  });
});
