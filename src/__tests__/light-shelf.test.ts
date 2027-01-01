import { describe, expect, it, vi } from 'vitest';
import { lightId, Shelf, type ShelfDeps } from '@/together/light/shelf';
import type { LightReply } from '@/together/bytes/protocol';

const rest = () => new Promise((r) => setTimeout(r, 0));
function shelf(o: Partial<ShelfDeps> & { songs?: Record<string, { size: number; sec: number }>; held?: boolean } = {}) {
  const told: string[] = [], offered = new Map<string, Blob>(), made: string[] = [], free: (() => void)[] = [];
  let at = 0, running = 0, most = 0;
  const songs: Record<string, { size: number; sec: number }> = o.songs ?? { song1: { size: 1_600_000, sec: 100 }, song2: { size: 1_600_000, sec: 100 }, song3: { size: 1_600_000, sec: 100 } };
  const d: ShelfDeps = {
    song: (sid) => (songs[sid] ? { blob: { size: songs[sid].size, sid } as unknown as Blob, sec: songs[sid].sec } : null),
    can: async () => true,
    async make(b, kbps, sec, signal) {
      made.push(`${(b as unknown as { sid: string }).sid} ${kbps}`);
      most = Math.max(most, ++running);
      if (o.held) await new Promise<void>((yes, no) => (free.push(yes), signal.addEventListener('abort', () => no(new Error('stopped')))));
      running--;
      return { size: kbps * 125 * sec } as Blob;
    },
    offer: async (id, c) => void offered.set(id, c),
    withdraw: (id) => void offered.delete(id),
    tell: (m, r: LightReply) => void told.push(`${m} ${r.sid} ${r.kbps} ${r.is}${r.why ? ` (${r.why})` : ''}`),
    idle: async () => {},
    longest: 720,
    budget: 64e6,
    log: () => {},
    now: () => at,
    ...o,
  };
  return { s: new Shelf(d), told, offered, made, free, songs, most: () => most, later: (ms: number) => void (at += ms) };
}

describe("the owner's lighter copies (Shelf)", () => {
  it('makes one when asked, tells everybody who asked, and only once', async () => {
    const x = shelf({ held: true });
    x.s.ask('a', 'song1', 64);
    x.s.ask('b', 'song1', 64);
    await rest();
    expect(x.told).toEqual(['a song1 64 wait', 'b song1 64 wait']);
    x.free.shift()!();
    await rest();
    expect(x.told.slice(2)).toEqual(['a song1 64 ready', 'b song1 64 ready']);
    expect([...x.offered.keys()]).toEqual([lightId('song1', 64)]);
    x.s.ask('c', 'song1', 64);
    expect(x.told.at(-1)).toBe('c song1 64 ready');
    expect(x.made).toEqual(['song1 64']);
  });
  it('one at a time', async () => {
    const x = shelf({ held: true });
    for (const s of ['song1', 'song2', 'song3']) x.s.ask('a', s, 48);
    for (let i = 0; i < 3; i++) (await rest(), x.free.shift()!());
    await rest();
    expect([x.made.length, x.most(), x.offered.size]).toEqual([3, 1, 3]);
  });
  it('says no to what makes no sense: small already, too long, no length, not its song', async () => {
    const x = shelf({ songs: { small: { size: 900_000, sec: 100 }, long: { size: 5e7, sec: 721 }, what: { size: 5e6, sec: 0 } } });
    x.s.ask('a', 'small', 64);
    x.s.ask('a', 'small', 48);
    x.s.ask('a', 'long', 64);
    x.s.ask('a', 'what', 64);
    x.s.ask('a', 'other', 64);
    await rest();
    expect(x.told).toEqual(['a small 64 no (small already)', 'a small 48 wait', 'a long 64 no (too long)', 'a what 64 no (length unknown)', 'a other 64 no (later)', 'a small 48 ready']);
  });
  it('never offers a copy that is not clearly smaller, nor when the browser cannot', async () => {
    const big = shelf({ make: async () => ({ size: 1_500_000 }) as Blob });
    big.s.ask('a', 'song1', 64);
    const none = shelf({ can: async () => false });
    none.s.ask('a', 'song1', 64);
    const broken = shelf({ make: () => Promise.reject(new Error('it failed')) });
    broken.s.ask('a', 'song1', 64);
    await rest();
    expect([big, none, broken].map((x) => [x.told.at(-1), x.offered.size])).toEqual([['a song1 64 no (small already)', 0], ['a song1 64 no (this browser makes none)', 0], ['a song1 64 no (it failed)', 0]]);
  });
  it('keeps within its room: the one not used for the longest time goes, one in use stays', async () => {
    const x = shelf({ budget: 1_700_000 }); // (two copies of 800 kB)
    x.s.ask('a', 'song1', 64);
    x.s.ask('a', 'song2', 64);
    await rest();
    x.s.ask('a', 'song3', 64);
    await rest();
    expect(x.told.at(-1)).toBe('a song3 64 no (later)'); // (both may still be on their way to somebody)
    x.later(200_000);
    x.s.used(lightId('song1', 64));
    x.s.ask('a', 'song3', 64);
    await rest();
    expect([...x.offered.keys()].sort()).toEqual([lightId('song1', 64), lightId('song3', 64)]);
  });
  it('a listener that asks for very many gets the last ones', async () => {
    const songs = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`s${i}`, { size: 1_600_000, sec: 100 }]));
    const x = shelf({ held: true, songs });
    for (const s of Object.keys(songs)) x.s.ask('a', s, 64);
    for (let i = 0; i < 30; i++) (await rest(), x.free.shift()?.());
    await rest();
    expect(x.made).toEqual(['s0 64', 's26 64', 's27 64', 's28 64', 's29 64']);
  });
  it('a song taken back takes its copies along, also one being made; the end takes all', async () => {
    const x = shelf({ held: true });
    x.s.ask('a', 'song1', 64);
    await rest();
    x.s.drop('song1');
    await rest();
    expect([x.offered.size, x.told.at(-1)]).toEqual([0, 'a song1 64 no (later)']);
    x.s.ask('a', 'song2', 64);
    await rest();
    x.free.pop()!();
    await rest();
    expect(x.offered.size).toBe(1);
    x.s.ask('a', 'song3', 64);
    await rest();
    x.s.end();
    await rest();
    expect(x.offered.size).toBe(0);
    x.s.ask('a', 'song2', 64);
    expect(x.told.at(-1)).toBe('a song3 64 wait');
  });
  it('an encoder that never answers is stopped after a while; that copy may be asked for again, and the others are made', async () => {
    vi.useFakeTimers();
    try {
      let stuck = true;
      const x = shelf({ make: () => (stuck ? ((stuck = false), new Promise(() => {})) : Promise.resolve({ size: 800_000 } as Blob)) });
      x.s.ask('a', 'song1', 64);
      x.s.ask('a', 'song2', 64);
      await vi.advanceTimersByTimeAsync(50_000);
      expect(x.offered.size).toBe(0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(x.told.slice(2)).toEqual(['a song1 64 no (later)', 'a song2 64 ready']);
      x.s.ask('a', 'song1', 64);
      await vi.advanceTimersByTimeAsync(10);
      expect(x.told.at(-1)).toBe('a song1 64 ready');
    } finally {
      vi.useRealTimers();
    }
  });
});
