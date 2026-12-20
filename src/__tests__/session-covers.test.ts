import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCovers, type CoverAnswer, type CoverAsk } from '@/together/library/covers';
import { memberCover, sessionCover, sessionCoverUrl, setSessionCovers } from '@/library/sessionCovers';

/** Pictures of songs on other devices (2026-12-20: "the song album images load almost never"). Made-up ids only. */
const PIC = 'data:image/jpeg;base64,AAAA';
function net(opts: { owners?: string[]; has?: Record<string, string | null>; hidden?: string[]; deaf?: string[] } = {}) {
  const log: { m: CoverAsk | CoverAnswer; from: string; to: string }[] = [];
  const all = new Map<string, ReturnType<typeof createCovers>>();
  const mk = (me: string) => {
    const c = createCovers({
      ownersOf: () => opts.owners ?? ['ann'],
      here: () => true,
      own: (what) => (what === 'mine1' ? Promise.resolve('blob:own') : null),
      send: (m, to) => (log.push({ m, from: me, to }), opts.deaf?.includes(to) || queueMicrotask(() => all.get(to)?.heard(m, me)), true),
      pictureOf: (of) => (opts.hidden?.includes(of) ? undefined : Promise.resolve(opts.has?.[of] ?? null)),
      direct: () => true,
    });
    all.set(me, c);
    return c;
  };
  return { log, bob: mk('bob'), ann: mk('ann'), cleo: mk('cleo'), asks: () => log.filter((x) => x.m.t === 'cg') };
}
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('session covers', () => {
  it('asks the owner once for several pictures, and keeps them', async () => {
    const n = net({ has: { s001: PIC, s002: null } });
    const got = Promise.all([n.bob.get('s001'), n.bob.get('s002'), n.bob.get('s001')]);
    await vi.advanceTimersByTimeAsync(300);
    expect(await got).toEqual([PIC, null, PIC]);
    expect(n.asks().length).toBe(1);
    expect(await n.bob.get('s001')).toBe(PIC);
    expect(await n.bob.get('s002')).toBe(null); // (the owner said "none": not asked again)
    expect(n.asks().length).toBe(1);
  });
  it('this device’s own picture needs no network', async () => {
    const n = net();
    expect(await n.bob.get('mine1')).toBe('blob:own');
    expect(n.log).toEqual([]);
  });
  it('no answer: the next owner is asked, and the picture still comes', async () => {
    const n = net({ owners: ['ann', 'cleo'], deaf: ['ann'], has: { s001: PIC } });
    const got = n.bob.get('s001');
    await vi.advanceTimersByTimeAsync(4500);
    expect(await got).toBe(PIC);
    expect(n.asks().map((x) => x.to)).toEqual(['ann', 'cleo']);
  });
  it('a song the asker may not see gets no answer; giving up is not remembered', async () => {
    const n = net({ hidden: ['s009'], has: { s009: PIC } });
    const got = n.bob.get('s009');
    await vi.advanceTimersByTimeAsync(200_000);
    expect(await got).toBe(null);
    expect(n.log.some((x) => x.m.t === 'cv')).toBe(false);
    const asked = n.asks().length;
    void n.bob.get('s009');
    await vi.advanceTimersByTimeAsync(100);
    expect(n.asks().length).toBe(asked + 1);
  });
  it('a picture nobody asked for, or from somebody else, is not taken', async () => {
    const n = net({ deaf: ['ann'] });
    let got: string | null | undefined;
    void n.bob.get('s001').then((u) => (got = u));
    await vi.advanceTimersByTimeAsync(100);
    n.bob.heard({ t: 'cv', v: 1, of: 's001', url: PIC }, 'cleo');
    await vi.advanceTimersByTimeAsync(10);
    expect(got).toBe(undefined);
    n.bob.heard({ t: 'cv', v: 1, of: 's001', url: PIC }, 'ann');
    await vi.advanceTimersByTimeAsync(10);
    expect(got).toBe(PIC);
  });
  it('a member’s own list is asked by its key; the session’s end lets everybody go', async () => {
    const n = net({ has: { '|key one': PIC } });
    const a = n.bob.get('ann|key one');
    await vi.advanceTimersByTimeAsync(300);
    expect(await a).toBe(PIC);
    const b = net({ deaf: ['ann'] });
    const open = b.bob.get('s001');
    b.bob.end();
    expect(await open).toBe(null);
  });
  it('a cover id leads to the open session, and to nothing without one', async () => {
    const seen: string[] = [];
    setSessionCovers((w) => (seen.push(w), Promise.resolve(PIC)));
    expect(await sessionCoverUrl(sessionCover('s001'))).toBe(PIC);
    expect(await sessionCoverUrl(memberCover('ann', 'a|b'))).toBe(PIC);
    expect(seen).toEqual(['s001', 'ann|a|b']);
    setSessionCovers(null);
    expect(await sessionCoverUrl(sessionCover('s001'))).toBe(null);
  });
});
