import { describe, expect, it } from 'vitest';
import { ASK_MAX_MS, createAsker, createCounter, createSeen, isNewer, missing } from '@/together/newest';

/** Every order of a few messages, each delivered once or twice. */
function* orders<T>(xs: readonly T[]): Generator<T[]> {
  if (!xs.length) return void (yield []);
  for (let i = 0; i < xs.length; i++) for (const rest of orders([...xs.slice(0, i), ...xs.slice(i + 1)])) yield [xs[i], ...rest];
}
const keep = <T extends { n: number }>(ms: readonly T[]) => ms.reduce<T | undefined>((held, m) => (isNewer(m.n, held?.n) ? m : held), undefined);

describe('the newest state wins in every order (X2 cover, X3 lyrics, X4 rules, X14 head)', () => {
  it.each([
    ['cover: none, then the picture', [{ n: 5, v: null }, { n: 6, v: 'url' }]],
    ['lyrics: plain, then synced', [{ n: 5, v: 'plain' }, { n: 6, v: 'synced' }]],
    ['rules: listen, dj, listen, everything', [{ n: 5, v: 'listen' }, { n: 6, v: 'dj' }, { n: 7, v: 'listen' }, { n: 8, v: 'all' }]],
  ])('%s', (_name, sent) => {
    const last = sent[sent.length - 1];
    for (const o of orders<{ n: number; v: string | null }>(sent)) {
      expect(keep(o)).toEqual(last);
      expect(keep([...o, ...o])).toEqual(last); // (each copy twice)
    }
  });
  it('a reloaded host goes on higher, also when its clock stood still or several go in one ms', () => {
    let t = 1000;
    const a = createCounter(() => t);
    const first = [a(), a(), a()];
    expect(first).toEqual([1000, 1001, 1002]);
    t = 5000;
    expect(createCounter(() => t)()).toBeGreaterThan(first[2]);
  });
});

describe('a lost copy is noticed and asked for until it is there', () => {
  it('jb.now names what belongs to its song', () => {
    expect(missing(null, undefined, undefined)).toBe('');
    expect(missing({ id: 'k1' }, undefined, undefined)).toBe(''); // (the host has nothing for it: nothing to ask)
    expect(missing({ id: 'k1', cn: 5, ln: 6 }, 5, 6)).toBe('');
    expect(missing({ id: 'k1', cn: 5, ln: 6 }, 5, undefined)).toBe('k1|l6');
    expect(missing({ id: 'k1', cn: 7, ln: 6 }, 5, 6)).toBe('k1|c7');
  });
  it.each([20, 120, 600])('an outage of %i s: the lyrics come within 30 s of its end', (outage) => {
    const asker = createAsker();
    let held: number | undefined;
    let got = 0;
    let asks = 0;
    for (let s = 0; s < outage + 60 && !got; s++) {
      if (!asker.due(missing({ id: 'k1', ln: 6 }, undefined, held), s * 1000)) continue;
      asks++;
      if (s >= outage) ((held = 6), (got = s));
    }
    expect(got).toBeGreaterThan(0);
    expect(got - outage).toBeLessThanOrEqual(ASK_MAX_MS / 1000);
    expect(asks).toBeLessThan(outage / 20 + 6); // (no flood)
  });
  it('a new song, or nothing missing, starts the wait again', () => {
    const a = createAsker();
    expect(a.due('k1|l6', 0)).toBe(false);
    expect(a.due('k1|l6', 4000)).toBe(true);
    expect(a.due('k1|l6', 8000)).toBe(false); // (8 s after an ask)
    expect(a.due('k2|l7', 8000)).toBe(false);
    expect(a.due('k2|l7', 12_000)).toBe(true);
    expect(a.due('', 60_000)).toBe(false);
  });
});

it('an answer said twice makes one notice; a later different answer makes its own (X23)', () => {
  const seen = createSeen();
  expect([seen('3|P2|no'), seen('3|P2|no'), seen('3|P2|yes')]).toEqual([true, false, true]);
});
