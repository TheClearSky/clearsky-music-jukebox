import { describe, expect, it } from 'vitest';
import { createBack, GUARD, PAGE, POP } from '@/lib/back';

/** A browser's history: entries with a depth, Back / go() answered a moment later, like the real one. */
function world() {
  const entries = [0];
  let at = 0;
  let left = false;
  const jobs: { t: number; fn: () => void }[] = [];
  let now = 0;
  const later = (fn: () => void, ms: number) => void jobs.push({ t: now + ms, fn });
  const go = (n: number) =>
    later(() => {
      if (at + n < 0) return void (left = true);
      at += n;
      b.popped();
    }, 1);
  const b = createBack({ depth: () => entries[at], push: (d) => (entries.splice(++at), entries.push(d)), go }, later);
  const run = (ms = 50) => {
    const end = now + ms;
    for (;;) {
      const j = jobs.filter((x) => x.t <= end).sort((x, y) => x.t - y.t)[0];
      if (!j) break;
      jobs.splice(jobs.indexOf(j), 1);
      now = Math.max(now, j.t);
      j.fn();
    }
    now = end;
  };
  const log: string[] = [];
  const open = (name: string, level = POP) => {
    const off = b.open(level, () => void log.push(name));
    run();
    return () => (off(), run());
  };
  const back = () => (go(-1), run());
  return { b, open, back, run, log, at: () => at, left: () => left, entries };
}

describe('Back closes what is open', () => {
  it('one at a time, the newest first; then it leaves', () => {
    const w = world();
    w.open('page', PAGE);
    w.open('queue');
    w.open('menu');
    w.back();
    expect(w.log).toEqual(['menu']);
    w.back();
    w.back();
    expect(w.log).toEqual(['menu', 'queue', 'page']);
    expect(w.left()).toBe(false);
    w.back();
    expect(w.left()).toBe(true);
  });
  it('closed another way: its entry goes too, and nothing else closes', () => {
    const w = world();
    w.open('page', PAGE);
    const x = w.open('queue');
    x();
    expect(w.at()).toBe(1);
    expect(w.log).toEqual([]);
    w.back();
    expect(w.log).toEqual(['page']);
  });
  it('one popover replaces another in the same moment: the history does not move', () => {
    const w = world();
    const a = w.b.open(POP, () => w.log.push('queue'));
    w.run();
    a();
    w.b.open(POP, () => w.log.push('sound'));
    w.run();
    expect(w.entries).toHaveLength(2);
    w.back();
    expect(w.log).toEqual(['sound']);
  });
  it('a page that opens under a popover is under it', () => {
    const w = world();
    w.open('menu');
    w.open('page', PAGE);
    w.open('guard', GUARD);
    w.back();
    w.back();
    w.back();
    expect(w.log).toEqual(['menu', 'page', 'guard']);
  });
  it('opened while an entry is being taken off, and Back pressed right after a close', () => {
    const w = world();
    const x = w.b.open(POP, () => w.log.push('a'));
    w.run();
    x();
    w.run(0); // (history.go is on its way)
    w.b.open(POP, () => w.log.push('b'));
    w.run();
    expect(w.b.size()).toBe(1);
    expect(w.at()).toBe(1);
    w.back();
    expect(w.log).toEqual(['b']);
    expect(w.left()).toBe(false);
  });
});
