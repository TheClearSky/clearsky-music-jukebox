/** The host is not heard and the song ends: this device plays the next one, which is here already (library/shadow.ts). */
import { describe, expect, it } from 'vitest';
import type { SessionMedia, SessionPlayer, SessionTrack } from '@/player/sessionTrack';
import type { LibRow } from '@/together/library/protocol';
import { ALONE_MAX_MS, comingSids, QUIET_MS } from '@/together/library/shadow';
import { createFollower, type FollowerDeps } from '@/together/library/sync';
import type { QueueMsg, StMsg, Timeline } from '@/together/library/timeline';

const DUR = 60;
const row = (sid: string): LibRow => ({ key: `k-${sid}`, title: sid, artist: 'Somebody', ms: DUR * 1000, src: [{ sid, owner: 'host', size: 1000, mime: 'audio/ogg', hash: sid, snd: { ref: 'now', ver: 1 } }] }) as unknown as LibRow;
const SIDS = ['song0001', 'song0002', 'song0003'];
const queue = (i: number, more: Partial<QueueMsg> = {}): QueueMsg => ({ t: 'ql', v: 1, epoch: 'ep01', rev: 4, ord: SIDS, i, next: SIDS.slice(i + 1).map((sid) => ({ sid, ti: sid, ar: '', ms: DUR * 1000, ow: 'host' })), more: 0, ...more });

function phone(o: { here?: string[]; speed?: (sid: string) => number | null; q?: QueueMsg; knobs?: Record<string, unknown>; more?: Partial<FollowerDeps> } = {}) {
  const c = { now: 1_000_000, heard: 1_000_000 };
  const f = { fail: false, fade: null as number | null, sid: null as string | null, t: 0, paused: true, loads: [] as string[], seeks: 0 };
  const timers: { at: number; fn: () => void }[] = [];
  const said: Omit<StMsg, 't' | 'v'>[] = [];
  const p = {
    syncLoad: async (t: SessionTrack, s: number) => f.fail ? (f.loads.push(t.sid), false) : ((f.sid = t.sid), (f.t = s), (f.paused = true), f.loads.push(t.sid), true),
    syncPlay: async () => ((f.paused = false), true),
    syncPause: () => void (f.paused = true),
    syncSeek: (s: number) => void ((f.t = s), f.seeks++),
    setNudge: () => {},
    syncFade: (sec: number | null) => void (f.fade = sec),
    syncIdle: () => void (f.paused = true),
    enterSession: async () => {},
    inSession: () => true,
    media: (): SessionMedia => ({ sid: f.sid, t: f.t, paused: f.paused, ended: f.t >= DUR, seeking: false, ready: true, duration: DUR, rate: 1, keepPitch: true, nudge: 1, latency: 0, ownPlaying: false }),
  } as unknown as SessionPlayer;
  const q = o.q ?? queue(0);
  const here = o.here ?? SIDS;
  const deps: FollowerDeps = {
    player: () => p, hostNow: () => c.now, localNow: () => c.now,
    schedule: (at, cb) => { const t = { at, fn: () => cb(Math.max(0, c.now - at)) }; timers.push(t); return () => void (timers.includes(t) && timers.splice(timers.indexOf(t), 1)); },
    trackOf: (r) => ({ sid: r.src[0].sid }) as SessionTrack,
    report: (s) => void said.push(s), rtt: () => 40, latencyMs: () => 0, knobs: o.knobs ?? {}, log: () => {}, canFollow: () => true,
    held: (sid, pos) => ({ ahead: here.includes(sid) ? DUR - pos : 10, toEnd: here.includes(sid) }),
    shadow: { quietMs: () => c.now - c.heard, coming: (tl) => comingSids(tl, q), rowOf: (sid) => row(sid), speedOf: (r) => (o.speed ? o.speed(r.src[0].sid) : 1), changed: () => {} },
    ...o.more,
  };
  const fol = createFollower(deps);
  const hear = (tl: Timeline) => ((c.heard = c.now), fol.apply(tl));
  const run = async (ms: number, beat?: Timeline) => {
    for (let i = 0; i < ms; i += 50) {
      c.now += 50;
      if (!f.paused) f.t = Math.min(DUR, f.t + 0.05);
      for (const t of [...timers]) if (t.at <= c.now && timers.includes(t)) (timers.splice(timers.indexOf(t), 1), t.fn());
      if (beat && c.now % 1000 === 0) hear(beat);
      if (c.now % 250 === 0) fol.tick();
      await Promise.resolve(); await Promise.resolve();
    }
  };
  const tl = (sid: string, x: Partial<Timeline> = {}): Timeline => ({ t: 'tl', v: 1, epoch: 'ep01', seq: 7, phase: 'play', row: row(sid), pos: 0, at: c.now, rate: 1, i: 0, n: 3, nx: 'song0002', rp: 'off', qr: 4, ...x });
  return { c, f, fol, hear, run, tl, said };
}

describe('the phone plays on alone', () => {
  it('the host is away at the end of the song: the next one starts about a second later, and the one after it too', async () => {
    const w = phone();
    w.hear(w.tl('song0001', { pos: 50 }));
    await w.run(10_000);
    expect(w.f.sid).toBe('song0001');
    await w.run(1500);
    expect(w.f).toMatchObject({ sid: 'song0002', paused: false });
    expect(w.fol.alone()).toBe(true);
    expect(w.fol.current()!.nx).toBe('song0003');
    await w.run(DUR * 1000 + 1000);
    expect(w.f).toMatchObject({ sid: 'song0003', paused: false });
    await w.run(DUR * 1000 + 3000);
    expect(w.f.loads).toEqual(SIDS); // (nothing after the last one)
  });
  it('does nothing while the host is heard, however late its next word is within three seconds', async () => {
    const w = phone(), t = w.tl('song0001', { pos: 57 });
    w.hear(t);
    await w.run(8000, t);
    expect(w.f.loads).toEqual(['song0001']);
    expect(QUIET_MS).toBe(3000);
  });
  it('not a song that is not here to its end, nor one whose sound is not known, nor when it is switched off', async () => {
    for (const o of [{ here: ['song0001'] }, { speed: () => null }, { knobs: { syncShadow: false } }]) {
      const w = phone(o);
      w.hear(w.tl('song0001', { pos: 55 }));
      await w.run(12_000);
      expect(w.f.loads).toEqual(['song0001']);
      expect(w.fol.alone()).toBe(false);
    }
  });
  it('paused before the drop: stays paused', async () => {
    const w = phone();
    w.hear(w.tl('song0001', { phase: 'pause', pos: 59.9 }));
    await w.run(12_000);
    expect(w.f).toMatchObject({ paused: true, loads: ['song0001'] });
  });
  it('repeat one plays it again; repeat all goes on into the next round', async () => {
    const one = phone();
    one.hear(one.tl('song0001', { pos: 55, rp: 'one' }));
    await one.run(9000);
    expect(one.f).toMatchObject({ sid: 'song0001', paused: false });
    expect(one.f.t).toBeLessThan(5);
    const all = phone({ q: queue(2, { rd: ['song0002', 'song0001'] }) });
    all.hear(all.tl('song0003', { pos: 55, rp: 'all', nx: 'song0002' }));
    await all.run(9000);
    expect(all.f.sid).toBe('song0002');
  });
  it('the host is back: whatever it says counts, also with the number it had before', async () => {
    const back = async (x: (w: ReturnType<typeof phone>) => Timeline) => {
      const w = phone();
      w.hear(w.tl('song0001', { pos: 50 }));
      await w.run(20_000);
      expect(w.f.sid).toBe('song0002');
      w.hear(x(w));
      await w.run(4000);
      expect(w.fol.alone()).toBe(false);
      return w;
    };
    const same = await back((w) => w.tl('song0002', { seq: 9, pos: w.f.t + 0.1 }));
    expect(same.f).toMatchObject({ loads: ['song0001', 'song0002'], paused: false }); // (not loaded again)
    expect((await back((w) => w.tl('song0003', { seq: 11, pos: 3 }))).f.sid).toBe('song0003');
    expect((await back((w) => w.tl('song0001', { seq: 7, pos: 30 }))).f.sid).toBe('song0001');
    expect((await back((w) => w.tl('song0002', { seq: 9, phase: 'pause', pos: 5 }))).f).toMatchObject({ sid: 'song0002', paused: true });
  });
  it('tells the host nothing about a song it only guessed', async () => {
    const w = phone();
    w.hear(w.tl('song0001', { pos: 55 }));
    await w.run(7000);
    const n = w.said.length;
    await w.run(10_000);
    expect(w.f.sid).toBe('song0002');
    expect(w.said.length).toBe(n);
  });
  it('stops after ten minutes without a word', async () => {
    const w = phone({ knobs: {} });
    w.hear(w.tl('song0001', { pos: 0, rp: 'one' }));
    await w.run(ALONE_MAX_MS + 3 * DUR * 1000);
    expect(w.f.t).toBe(DUR); // (silent at the end of the song)
  });
  it('Pause stops the sound at once, also in a song the host started; Play goes on from there', async () => {
    const w = phone();
    w.hear(w.tl('song0001', { pos: 10 }));
    await w.run(2000);
    expect(w.fol.press(false)).toBe(false); // (the host is there: it decides)
    await w.run(3000);
    expect(w.fol.press(false)).toBe(true);
    await w.run(60_000);
    expect(w.f).toMatchObject({ sid: 'song0001', paused: true });
    expect(w.f.t).toBeCloseTo(15, 0);
    expect(w.fol.press(true)).toBe(true);
    await w.run(3000);
    expect(w.f.paused).toBe(false);
    expect(w.f.t).toBeCloseTo(18, 0);
  });
  it('paused alone: the host’s return does not start the sound before the press has reached it', async () => {
    const w = phone();
    w.hear(w.tl('song0001', { pos: 10 }));
    await w.run(5000);
    w.fol.press(false);
    await w.run(2000);
    const t = w.tl('song0001', { pos: 17, at: w.c.now });
    w.hear(t);
    await w.run(1000, t);
    expect(w.f.paused).toBe(true);
    w.hear(w.tl('song0001', { seq: 8, phase: 'pause', pos: 18 }));
    await w.run(1000);
    expect(w.f).toMatchObject({ paused: true, t: 18 });
    // … and when the host does not pause (it is not allowed), the room's song goes on.
    const x = phone();
    x.hear(x.tl('song0001', { pos: 10 }));
    await x.run(5000);
    x.fol.press(false);
    const u = x.tl('song0001', { pos: 15, at: x.c.now });
    x.hear(u);
    await x.run(7000, u);
    expect(x.f.paused).toBe(false);
  });
});

describe('what comes next, as the host last said', () => {
  const tl = { epoch: 'ep01', seq: 1, row: row('song0001'), nx: 'song0002', rp: 'off', qr: 4 } as unknown as Timeline;
  it('the queue when it is the one the timeline speaks of; else only the next song', () => {
    expect(comingSids(tl, queue(0))).toEqual(['song0002', 'song0003']);
    expect(comingSids(tl, queue(0, { rev: 3 }))).toEqual(['song0002']);
    expect(comingSids({ ...tl, nx: 'song0003' }, queue(0))).toEqual(['song0003']);
    expect(comingSids({ ...tl, nx: undefined }, queue(2))).toEqual([]);
  });
});

describe('2027-01-01, found by simulating thousands of sessions', () => {
  it('Catchy mode, the host is away at the end of the part: on with the next song at its own place, not silence', async () => {
    const w = phone();
    w.hear(w.tl('song0001', { pos: 40, out: 50, ns: 20 }));
    await w.run(12_500);
    expect(w.f).toMatchObject({ sid: 'song0002', paused: false });
    expect(w.f.t).toBeGreaterThan(19);
  });
  it('the same with a next song that is not here: the sound comes back after the fade', async () => {
    const w = phone({ here: ['song0001'] });
    w.hear(w.tl('song0001', { pos: 40, out: 50, ns: 20 }));
    await w.run(10_000);
    expect(w.f.fade).not.toBeNull();
    await w.run(4000);
    expect(w.f).toMatchObject({ sid: 'song0001', paused: false, fade: null });
  });
  it('a song that could not be had while nobody could be asked is asked for again once somebody can, and plays at its place', async () => {
    let reach = false;
    const w = phone({ more: { retry: () => true, canFetch: () => reach, held: () => ({ ahead: 0, toEnd: false }) } }), t = w.tl('song0001', { pos: 0 });
    w.f.fail = true;
    w.hear(t);
    await w.run(12_000, t);
    const tries = w.f.loads.length;
    expect(w.said.at(-1)?.state).toBe('unplayable');
    await w.run(6000, t);
    expect(w.f.loads).toHaveLength(tries); // (nobody to ask: no tries)
    reach = true;
    w.f.fail = false;
    await w.run(7000, t);
    expect(w.f).toMatchObject({ sid: 'song0001', paused: false });
    expect(w.f.t).toBeGreaterThan(20);
  });
});
