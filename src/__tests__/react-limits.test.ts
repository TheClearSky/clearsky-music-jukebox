import { describe, expect, it } from 'vitest';
import { createBucket, createGate, GATHER_MS, MESSAGES_IN_WINDOW, SEND_EVERY_MS, STAMPS_IN_WINDOW, type Seen } from '@/together/react/limits';
import { bigPath, MOVE, pathOf, type Box, type Move } from '@/together/react/moves';
import { KINDS, WORDS, type Kind, type Press } from '@/together/react/protocol';
import { createScene, spoken } from '@/together/react/scene';
import { stampSvg } from '@/together/react/stamps';

/** Reactions (M16, 3.9): how many go out, how many are taken, and what is drawn of them. */
describe('sending', () => {
  it('6 at once, then 3 a second', () => {
    const may = createBucket();
    expect(Array.from({ length: 9 }, () => may(1000)).filter(Boolean)).toHaveLength(6);
    expect([may(1200), may(1340), may(1341)]).toEqual([false, true, false]);
  });
  it('the fastest hand is never cut by the others, whatever the moment their window begins', () => {
    let taps = 0, lost = 0;
    for (let rest = 0; rest < 6000; rest += 170) {
      const may = createBucket(), gate = createGate();
      // (as store.ts sends: what was pressed since the last message, every SEND_EVERY_MS; the hand works 4 s and rests)
      let waiting = 0, sent = -Infinity, first = 0;
      for (let t = 0; t < 30_000; t += 50) {
        if (t % (4000 + rest) < 4000 && may(t)) (taps++, waiting++ || (first = t));
        if (!waiting || t < Math.max(first + GATHER_MS, sent + SEND_EVERY_MS)) continue;
        lost += waiting - gate('a', [{ k: 'heart', c: waiting }], t).reduce((n, x) => n + x.c, 0);
        waiting = 0;
        sent = t;
      }
    }
    expect(taps).toBeGreaterThan(150);
    expect(lost).toBe(0);
  });
});

describe('receiving', () => {
  const sum = (l: Press[]) => l.reduce((n, x) => n + x.c, 0);
  it('200 in 2 s from a changed app: 12 at most, in 4 messages at most', () => {
    const one = createGate();
    const got = Array.from({ length: 200 }, (_, i) => one('bad', [{ k: 'star', c: 1 }], i * 10));
    expect(sum(got.flat())).toBe(MESSAGES_IN_WINDOW);
    const many = createGate();
    expect(sum(Array.from({ length: 10 }, (_, i) => many('bad', KINDS.map((k) => ({ k, c: 20 })), i * 200)).flat())).toBe(STAMPS_IN_WINDOW);
  });
  it('one person’s flood takes nothing from another, and is over when its window is', () => {
    const g = createGate();
    g('bad', [{ k: 'star', c: 20 }], 0);
    expect(g('bad', [{ k: 'star', c: 1 }], 1999)).toEqual([]);
    expect(g('ann', [{ k: 'heart', c: 2 }], 1999)).toEqual([{ k: 'heart', c: 2 }]);
    expect(g('bad', [{ k: 'star', c: 1 }], 2000)).toEqual([{ k: 'star', c: 1 }]);
  });
});

describe('on the screen', () => {
  const s = (from: string, k: Kind = 'heart', c = 1): Seen => ({ from, name: from, me: false, k, c });
  it('many presses of one person are one stamp with a number; another stamp, or a later one, is new', () => {
    const x = createScene(() => 24);
    const a = x.add(s('a'), 0).add!;
    expect(x.add(s('a'), 1100).grow).toBe(a);
    expect(x.add(s('a', 'heart', 3), 2200).grow!.n).toBe(5);
    expect(x.add(s('a', 'flame'), 2200).add).toBeTruthy();
    expect(x.add(s('a'), 3500).add).toBeTruthy();
  });
  it('3 people with the same one within 1.5 s: one large stamp for all, which takes in what follows', () => {
    const x = createScene(() => 24);
    const ids = [x.add(s('a', 'heart', 2), 0).add!.id, x.add(s('b'), 700).add!.id];
    expect(x.add(s('c', 'flame'), 800).add!.big).toBeNull(); // (another stamp)
    const c = x.add(s('c'), 1400);
    expect([c.add!.n, c.add!.big!.size, c.gone]).toEqual([4, 3, ids]);
    expect(x.add(s('d'), 2000).grow).toBe(c.add);
    expect([c.add!.n, c.add!.big!.size, x.size()]).toEqual([5, 4, 2]);
  });
  it('two people, or three too far apart, stay small; a large one comes once in 2 s', () => {
    const x = createScene(() => 24);
    x.add(s('a'), 0), x.add(s('b'), 100);
    expect(x.add(s('c'), 1600).add!.big).toBeNull();
    expect(x.add(s('d'), 1700).add!.big).toBeNull();
    expect(x.add(s('e'), 1800).add!.big).toBeTruthy();
    x.add(s('a', 'star'), 1900), x.add(s('b', 'star'), 1900);
    expect(x.add(s('c', 'star'), 1900).add!.big).toBeNull();
    expect(x.add(s('d', 'star'), 3100).add).toBeTruthy();
  });
  it('never more than the screen takes: the oldest leaves first', () => {
    const x = createScene(() => 3);
    const ids = ['a', 'b', 'c'].map((p, i) => x.add(s(p, KINDS[i]), i).add!.id);
    expect(x.add(s('d', 'star'), 10).gone).toEqual([ids[0]]);
    expect(x.size()).toBe(3);
  });
  it('what is spoken: who, how many more, which', () => {
    const w = (k: Kind) => WORDS[k];
    expect(spoken([s('Maya'), s('Maya')], w)).toBe('Maya: heart');
    expect(spoken([s('Maya'), s('Ben', 'flame'), s('Ann')], w)).toBe('Maya and 2 others: heart, flame');
    expect(spoken([s('Maya'), s('Ben')], w)).toBe('Maya and 1 other: heart');
  });
});

describe('the ways to move', () => {
  const r = () => ((seed = (seed * 16807) % 2147483647), seed / 2147483647);
  let seed = 7;
  const boxes: Box[] = [{ w: 320, h: 300 }, { w: 390, h: 480 }, { w: 1440, h: 640 }, { w: 200, h: 190, small: true }].flatMap((b) => [false, true].map((sides) => ({ small: false, sw: 84, sh: 90, ...b, sides })));
  it('rising like lanterns is the one in use', () => expect(MOVE).toBe('lanterns'));
  it('each stays in its box, moves by transform and opacity only, comes from nothing and goes to nothing', () => {
    for (const b of boxes)
      for (const m of ['lanterns', 'edge', 'record'] as Move[])
        for (let n = 0; n < 40; n++)
          for (const p of [pathOf(m, b, n, r), bigPath(b)]) {
            expect([p.frames[0].opacity, p.frames.at(-1)!.opacity]).toEqual([0, 0]);
            for (const f of p.frames) {
              expect(Object.keys(f).filter((k) => !['transform', 'opacity', 'easing', 'offset'].includes(k))).toEqual([]);
              const [, x, y] = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(String(f.transform))!.map(Number);
              expect(p.x + x, `${m} ${JSON.stringify(b)}`).toBeGreaterThanOrEqual(-0.1);
              expect(p.x + x).toBeLessThanOrEqual(b.w - b.sw + 0.1);
              expect(p.y + y).toBeGreaterThanOrEqual(-15);
              expect(p.y + y).toBeLessThanOrEqual(b.h - b.sh + 6.1);
            }
          }
  });
  it('with lyrics in the middle the lanterns keep to the sides', () => {
    const b: Box = { w: 1440, h: 640, sw: 84, sh: 90, sides: true, small: false };
    for (let n = 0; n < 40; n++) {
      const p = pathOf('lanterns', b, n, r);
      expect(Math.min(p.x, b.w - b.sw - p.x)).toBeLessThan(90);
    }
  });
});

it('eight stamps of our own, without a green or a yellow', () => {
  expect(new Set(KINDS.map(stampSvg)).size).toBe(8);
  const colours = new Set(KINDS.flatMap((k) => stampSvg(k).match(/#[0-9a-f]{3,6}/g) ?? []));
  expect([...colours].sort()).toEqual(['#0b0a08', '#26327a', '#b3122b', '#f4f1e8']);
});
