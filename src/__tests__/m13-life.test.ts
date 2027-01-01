import { describe, expect, it } from 'vitest';
import { DROP_GRACE_MS, heldAhead, HOLD_MARGIN_S, HOST_AWAY_END_MS, Presence, runOutAt, sameFile } from '@/together/library/lifecycle';
import { createPersist, PERSIST_KEYS, wipePersisted } from '@/together/library/persist';
import { createFollower, createGovernor, HOLD_MS, rowWithSource, type FollowerDeps, type GovernorDeps } from '@/together/library/sync';
import type { LibRow, LibSource } from '@/together/library/protocol';
import { SyncMsgSchema, type GovernorDump, type Timeline } from '@/together/library/timeline';
import { claimTab, takeTab, type TabDeps } from '@/together/tabs';
import type { SessionMedia, SessionPlayer, SessionTrack } from '@/player/sessionTrack';

/**
 * M13 WP-G, the pure lifecycle rules on fake clocks (made-up songs and devices): dropped vs left, what a device can still
 * play, the governor when the owner of the playing song goes, a host reload, the two-tab lock, what is kept for a reload.
 */
const ids = (...x: string[]) => new Set(x);

describe('M13 WP-G rule 1: dropped vs left', () => {
  it('left = at once; dropped = away for the grace period, then gone; back inside it = back', () => {
    const p = new Presence();
    expect(DROP_GRACE_MS).toBe(30_000);
    expect(p.step(0, ['a', 'b', 'c'], ids('a', 'b'), ids('a'))).toEqual({ left: ['c'], away: ['b'], back: [], expired: [] });
    expect(p.step(29_999, ['a', 'b'], ids('a', 'b'), ids('a'))).toMatchObject({ away: ['b'], expired: [] });
    expect(p.awayMs('b', 20_000)).toBe(20_000);
    expect(p.step(29_999, ['a', 'b'], ids('a', 'b'), ids('a', 'b'))).toMatchObject({ back: ['b'], away: [] });
    // a second drop starts a new period
    expect(p.step(40_000, ['b'], ids('b'), ids())).toMatchObject({ away: ['b'] });
    expect(p.step(69_999, ['b'], ids('b'), ids())).toMatchObject({ away: ['b'], expired: [] });
    expect(p.step(70_000, ['b'], ids('b'), ids())).toEqual({ left: [], away: [], back: [], expired: ['b'] });
  });
  it('a dropped member that then leaves (or is removed) goes at once; the period is a setting', () => {
    const p = new Presence(5000);
    p.step(0, ['b'], ids('b'), ids());
    expect(p.step(100, ['b'], ids(), ids())).toMatchObject({ left: ['b'], away: [] });
    p.step(0, ['b'], ids('b'), ids());
    expect(p.step(5000, ['b'], ids('b'), ids()).expired).toEqual(['b']);
  });
});

describe('M13 WP-G rule 2: what a device can still play', () => {
  const song = { durSec: 100, size: 100_000, block: 10_000 }; // 1 s = 1000 bytes, a block = 10 s
  it('seconds ahead from contiguous blocks, minus the margin; to the end; nothing without the block at the position', () => {
    const has = (...i: number[]) => (x: number) => i.includes(x);
    expect(heldAhead({ ...song, posSec: 12, has: has(1, 2, 3) })).toEqual({ ahead: 28 - HOLD_MARGIN_S, toEnd: false });
    expect(heldAhead({ ...song, posSec: 12, has: has(0, 2, 3) })).toEqual({ ahead: 0, toEnd: false });
    expect(heldAhead({ ...song, posSec: 75, has: has(7, 8, 9) })).toEqual({ ahead: 25, toEnd: true });
    expect(heldAhead({ ...song, posSec: 12, has: has(1, 3) }).ahead).toBe(8 - HOLD_MARGIN_S);
    expect(heldAhead({ ...song, durSec: 0, posSec: 1, has: () => true })).toEqual({ ahead: 0, toEnd: false });
  });
  it('the room runs out with the FIRST device (or the last, a switch); a device that holds nothing does not count', () => {
    const r = [{ at: 1000, ahead: 20, toEnd: false }, { at: 1500, ahead: 8, toEnd: false }, { at: 1000, ahead: 0, toEnd: false }];
    expect(runOutAt(r, 1)).toBe(9500);
    expect(runOutAt(r, 1, 'last')).toBe(21_000);
    expect(runOutAt(r, 2)).toBe(5500); // twice the speed: half the time
    expect(runOutAt([{ at: 0, ahead: 3, toEnd: true }], 1)).toBe(Infinity);
    expect(runOutAt([r[2]], 1)).toBeNull();
  });
  it('F7: another size or time = another file', () => {
    expect(sameFile({ size: 5, mod: 9 }, { size: 5, mod: 9 })).toBe(true);
    expect(sameFile({ size: 5, mod: 9 }, { size: 6, mod: 9 })).toBe(false);
    expect(sameFile({ size: 5, mod: 9 }, { size: 5, mod: 10 })).toBe(false);
  });
});

/* ───────────────────────── governor + followers, with owners that come and go ───────────────────────── */
const HASH = 'a'.repeat(64);
const MH = 'b'.repeat(64);
const src = (sid: string, owner: string, p: Partial<LibSource> = {}): LibSource => ({ sid, owner, hash: HASH, size: 4000, mime: 'audio/ogg', codec: 'opus', mh: MH, snd: { ref: 'snd-owner1', ver: 1 }, ...p }) as LibSource;
const row = (title: string, ...s: LibSource[]): LibRow => ({ key: `kestrel vane|${title}|45`, title, artist: 'Kestrel Vane', ms: 180_000, src: s }) as LibRow;

type Dev = { sid: string | null; t: number; paused: boolean; loads: string[]; routes: string[]; ahead: number; toEnd: boolean; inSession: boolean; ready: boolean };
function world(knobs: Record<string, unknown> = {}, resume?: { dump: GovernorDump; now: number }) {
  const clock = { now: resume?.now ?? 1_000_000 };
  const timers: { at: number; fn: () => void }[] = [];
  const sent: Timeline[] = [];
  const skipped: string[] = [];
  const gone = new Set<string>(); // owners that are away
  const left = new Set<string>(); // owners that left: their songs stay listed
  const part = new Map<string, string>(); // songs the host holds the start of
  const media = { sid: '', duration: 0 };
  const linking = new Set<string>(); // in the room, no direct link yet
  const kept = new Map<string, string>(); // songs the host holds whole: sid -> what it serves them as
  const rows = [row('Tin Harbour', src('song-a-1', 'ga'), src('song-b-1', 'gb')), row('Moth Lantern', src('song-a-2', 'ga', { hash: 'c'.repeat(64) })), row('Salt Wire', src('song-h-3', 'host', { hash: 'd'.repeat(64) }))];
  const devs = new Map<string, { d: Dev; fol: ReturnType<typeof createFollower> }>();
  let saves = 0;
  let up = true;
  const life: NonNullable<GovernorDeps['life']> = {
    state(sid) {
      if ([...kept.values()].includes(sid)) return 'here';
      const s = rows.flatMap((r) => r.src).find((x) => x.sid === sid);
      return !s ? 'gone' : left.has(s.owner) ? 'left' : gone.has(s.owner) ? 'away' : linking.has(s.owner) ? 'linking' : 'here';
    },
    other(s) {
      const a = rows.flatMap((r) => r.src).find((x) => x.hash === s.hash && x.sid !== s.sid && !gone.has(x.owner) && !left.has(x.owner) && !linking.has(x.owner));
      return a ? rowWithSource(rows, a.sid) : null;
    },
    kept: (s) => (kept.has(s.sid) ? { sid: kept.get(s.sid)!, owner: 'host' } : null),
    part: (s) => (part.has(s.sid) ? { sid: part.get(s.sid)!, owner: 'host' } : null),
    skipped: (r, why) => void skipped.push(`${r.title}:${why}`),
    ready: () => up,
    changed: () => void saves++,
  };
  const gov = createGovernor({
    now: () => clock.now,
    me: () => 'host',
    members: () => ['ga', 'gb'],
    rowOf: (sid) => rowWithSource(rows, sid),
    publish(t) {
      expect(SyncMsgSchema.safeParse(t).success).toBe(true);
      sent.push(t);
      for (const x of devs.values()) x.fol.apply(t);
    },
    beat(t) {
      for (const x of devs.values()) x.fol.apply(t);
    },
    media: () => (media.sid ? ({ ...media, t: 0, rate: 1 } as unknown as SessionMedia) : null),
    knobs,
    log: () => {},
    epoch: resume ? 'ep02' : 'ep01',
    life,
  });
  for (const id of ['host', 'ga', 'gb']) {
    const d: Dev = { sid: null, t: 0, paused: true, loads: [], routes: [], ahead: 100, toEnd: true, inSession: false, ready: true };
    const p = {
      async syncLoad(t: SessionTrack, at: number) {
        d.loads.push(t.sid);
        Object.assign(d, { sid: t.sid, t: at, paused: true, inSession: true });
        return true;
      },
      syncPlay: async () => ((d.paused = false), true),
      syncPause: () => void (d.paused = true),
      syncSeek: (s: number) => void (d.t = s),
      setNudge: () => {},
      syncIdle: () => void (d.paused = true),
      enterSession: async () => void (d.inSession = true),
      media: (): SessionMedia => ({ sid: d.sid, t: d.t, paused: d.paused, ended: false, seeking: false, ready: d.ready, duration: 180, rate: 1, keepPitch: true, nudge: 1, latency: 0, ownPlaying: false }),
      inSession: () => d.inSession,
    } as unknown as SessionPlayer;
    const deps: FollowerDeps = {
      player: () => p,
      hostNow: () => clock.now,
      localNow: () => clock.now,
      schedule(at, cb) {
        const t = { at, fn: () => cb(0) };
        timers.push(t);
        return () => void (timers.includes(t) && timers.splice(timers.indexOf(t), 1));
      },
      trackOf: (r) => ({ sid: r.src[0].sid }) as SessionTrack,
      report: (st) => gov.onSt(id, st),
      rtt: () => 20,
      latencyMs: () => 0,
      knobs: {},
      log: () => {},
      canFollow: () => true,
      held: () => ({ ahead: d.ahead, toEnd: d.toEnd }),
      route: (sid, owner, wire) => void d.routes.push(`${sid}<${owner}:${wire}`),
      retry: () => true,
    };
    devs.set(id, { d, fol: createFollower(deps) });
  }
  if (resume) gov.resume(resume.dump);
  for (const x of devs.values()) x.fol.apply(gov.timeline());
  const run = async (ms: number) => {
    for (let i = 0; i < ms; i += 10) {
      clock.now += 10;
      for (const { d } of devs.values()) if (!d.paused) ((d.t += 0.01), !d.toEnd && (d.ahead = Math.max(0, d.ahead - 0.01)));
      for (const t of [...timers].sort((a, b) => a.at - b.at)) if (t.at <= clock.now && timers.includes(t)) (timers.splice(timers.indexOf(t), 1), t.fn());
      if (clock.now % 250 === 0) (gov.tick(), devs.forEach((x) => x.fol.tick()));
      if (clock.now % 1000 === 0) gov.heartbeat();
      for (let k = 0; k < 4; k++) await Promise.resolve();
    }
  };
  const entry = (sid: string) => rowWithSource(rows, sid)!;
  const each = (f: (d: Dev, id: string) => void) => devs.forEach((x, id) => f(x.d, id));
  return { clock, sent, skipped, gone, left, part, media, kept, linking, rows, gov, devs, run, entry, each, saves: () => saves, down: (v: boolean) => (up = !v) };
}
const now = (w: ReturnType<typeof world>) => w.gov.timeline();

describe('M13 WP-G rule 2: the owner goes while its song plays (fake clock)', () => {
  it('another owner of the same bytes takes over: no new gate, no reload, every device fetches there', async () => {
    const w = world();
    w.gov.setQueue([w.entry('song-a-1'), w.entry('song-h-3')], 0);
    await w.run(5000);
    expect(now(w).phase).toBe('play');
    const anchor = { pos: now(w).pos, at: now(w).at };
    w.gone.add('ga');
    await w.run(1500);
    expect(now(w)).toMatchObject({ phase: 'play', via: { sid: 'song-b-1', owner: 'gb' }, ...anchor });
    expect(w.sent.filter((t) => t.phase === 'gate')).toHaveLength(1);
    w.each((d) => (expect(d.loads).toEqual(['song-a-1']), expect(d.routes.at(-1)).toBe('song-a-1<gb:song-b-1')));
    // the first owner comes back: nothing changes while the second one serves; when that one goes, back to the first
    w.gone.delete('ga');
    await w.run(500);
    expect(now(w).via).toBeDefined();
    w.gone.add('gb');
    await w.run(500);
    expect(now(w).via).toBeUndefined();
    w.each((d) => expect(d.routes.at(-1)).toBe('song-a-1<ga:song-a-1'));
    expect(w.skipped).toEqual([]);
  });
  it('the host holds the whole song: it serves it from then on, now, after a pause and when it is played again', async () => {
    const w = world();
    w.gov.setQueue([w.entry('song-a-2'), w.entry('song-h-3')], 0);
    await w.run(3000);
    w.kept.set('song-a-2', 'keep-a-2');
    w.gone.add('ga');
    await w.run(1500);
    const via = { sid: 'keep-a-2', owner: 'host' };
    expect(now(w)).toMatchObject({ phase: 'play', i: 0, via });
    w.each((d) => expect(d.routes.at(-1)).toBe('song-a-2<host:keep-a-2'));
    w.gov.request('pause');
    await w.run(500);
    w.gov.request('play');
    await w.run(1500);
    expect(now(w)).toMatchObject({ phase: 'play', i: 0, via });
    w.gov.request('next');
    await w.run(1500);
    expect(now(w).via).toBeUndefined();
    w.gov.request('prev');
    await w.run(1500);
    expect(now(w)).toMatchObject({ phase: 'play', i: 0, via });
    expect(w.skipped).toEqual([]);
    // the owner is back: nothing changes while this copy serves
    w.gone.delete('ga');
    await w.run(500);
    expect(now(w).via).toEqual(via);
  });
  it('nobody else has it: the room plays on and goes to the next song before the first device runs dry', async () => {
    const w = world();
    w.gov.setQueue([w.entry('song-a-2'), w.entry('song-h-3')], 0);
    await w.run(3000);
    w.each((d, id) => Object.assign(d, { toEnd: false, ahead: id === 'gb' ? 12 : 40 }));
    const t0 = w.clock.now;
    w.left.add('ga');
    await w.run(9000);
    expect(now(w)).toMatchObject({ phase: 'play', i: 0 });
    while (now(w).i === 0 && w.clock.now - t0 < 60_000) await w.run(250);
    const after = (w.clock.now - t0) / 1000;
    expect(after).toBeGreaterThan(9.5);
    expect(after).toBeLessThan(12);
    expect(w.devs.get('gb')!.d.ahead).toBeGreaterThan(0.5); // not dry yet
    expect(w.skipped).toEqual(['Moth Lantern:playing']);
    await w.run(1000);
    expect(now(w)).toMatchObject({ phase: 'play', i: 1, row: { title: 'Salt Wire' } });
  });
  it('the owner is only gone for a moment (a link that blinks): the song waits where it is and goes on, it is not skipped', async () => {
    for (const how of ['linking', 'gone'] as const) {
      const w = world();
      w.gov.setQueue([w.entry('song-a-2'), w.entry('song-h-3')], 0);
      await w.run(3000);
      w.each((d) => Object.assign(d, { toEnd: false, ahead: 6 }));
      w[how].add('ga');
      await w.run(8000);
      expect(now(w)).toMatchObject({ phase: 'pause', i: 0 });
      const at = now(w).pos;
      expect(at).toBeGreaterThan(5);
      await w.run(6000);
      w[how].delete('ga');
      w.each((d) => Object.assign(d, { toEnd: true, ahead: 100 }));
      await w.run(2000);
      expect(now(w)).toMatchObject({ phase: 'play', i: 0 });
      expect(now(w).pos).toBeCloseTo(at, 1);
      expect(w.skipped).toEqual([]);
    }
  });
  it('it waits for the owner that long only; Pause while it waits stays paused; Next goes on', async () => {
    const start = async () => {
      const w = world();
      w.gov.setQueue([w.entry('song-a-2'), w.entry('song-h-3')], 0);
      await w.run(3000);
      w.each((d) => Object.assign(d, { toEnd: false, ahead: 4 }));
      w.gone.add('ga');
      await w.run(5000);
      expect(now(w).phase).toBe('pause');
      return w;
    };
    const a = await start();
    await a.run(HOLD_MS + 2000);
    expect(now(a)).toMatchObject({ phase: 'play', i: 1 });
    expect(a.skipped).toEqual(['Moth Lantern:playing']);
    const b = await start();
    b.gov.request('toggle');
    b.gone.clear();
    await b.run(3000);
    expect(now(b)).toMatchObject({ phase: 'pause', i: 0 });
    const c = await start();
    c.gov.request('next');
    await c.run(1500);
    expect(now(c)).toMatchObject({ phase: 'play', i: 1 });
  });
  it('the owner left: what the host holds of the song plays, for everyone, then the next song', async () => {
    const w = world();
    w.left.add('ga');
    w.gov.setQueue([w.entry('song-h-3'), w.entry('song-a-2'), w.entry('song-b-1')], 0);
    await w.run(1500);
    w.part.set('song-a-2', 'part-a-2');
    w.each((d) => Object.assign(d, { toEnd: false, ahead: 40 }));
    w.gov.request('next');
    await w.run(1500);
    expect(now(w)).toMatchObject({ phase: 'play', i: 1, via: { sid: 'part-a-2', owner: 'host' } });
    await w.run(30_000);
    expect(now(w).i).toBe(1);
    await w.run(12_000);
    expect(now(w).i).toBe(2);
  });
  it('a player that guesses the length of a half downloaded file too short does not end the song', async () => {
    const w = world();
    const len = w.entry('song-a-2').ms / 1000;
    w.gov.setQueue([w.entry('song-a-2'), w.entry('song-h-3')], 0);
    Object.assign(w.media, { sid: 'song-a-2', duration: 5 });
    w.each((d) => Object.assign(d, { toEnd: false, ahead: 100 }));
    await w.run(9000);
    expect(len).toBeGreaterThan(10);
    expect(now(w).i).toBe(0);
    w.each((d) => Object.assign(d, { toEnd: true }));
    await w.run(3000);
    expect(now(w).i).toBe(1); // (the whole song is here: the player knows)
  });
  it('who still waits for bytes is said to everyone, and taken back', async () => {
    const w = world();
    w.gov.setQueue([w.entry('song-a-2')], 0);
    w.devs.get('gb')!.d.ready = false;
    await w.run(3000);
    expect(now(w).wt).toEqual(['gb']);
    w.devs.get('gb')!.d.ready = true;
    await w.run(1500);
    expect(now(w).wt).toBeUndefined();
  });
  it('everyone has the whole song: it plays to its end', async () => {
    const w = world();
    w.gov.setQueue([w.entry('song-a-2'), w.entry('song-h-3')], 0);
    await w.run(3000);
    w.gone.add('ga');
    await w.run(60_000);
    expect(now(w)).toMatchObject({ phase: 'play', i: 0 });
    expect(w.skipped).toEqual([]);
  });
  it('a blink shorter than a second changes nothing; paused: nothing is skipped; "now" skips at once (a switch)', async () => {
    const w = world();
    w.gov.setQueue([w.entry('song-a-2'), w.entry('song-h-3')], 0);
    await w.run(3000);
    w.each((d) => Object.assign(d, { toEnd: false, ahead: 0.5 }));
    w.gone.add('ga');
    await w.run(700);
    w.gone.delete('ga');
    await w.run(1000);
    expect(now(w)).toMatchObject({ phase: 'play', i: 0 });
    w.gov.request('pause');
    await w.run(500);
    w.gone.add('ga');
    await w.run(20_000);
    expect(now(w)).toMatchObject({ phase: 'pause', i: 0 });
    w.gov.request('play'); // nobody has it: on to the next
    await w.run(1500);
    expect(now(w)).toMatchObject({ phase: 'play', i: 1 });
    const v = world({ ownerGone: 'now' });
    v.gov.setQueue([v.entry('song-a-2'), v.entry('song-h-3')], 0);
    await v.run(3000);
    v.gone.add('ga');
    await v.run(2500);
    expect(now(v).i).toBe(1);
  });
  it('the NEXT song: another owner plays it, or it is skipped with a word to the host; a whole dead queue ends quietly', async () => {
    const w = world();
    w.gone.add('ga');
    w.gov.setQueue([w.entry('song-a-2'), w.entry('song-a-1'), w.entry('song-h-3')], 0);
    await w.run(1000);
    expect(w.skipped).toEqual(['Moth Lantern:next']);
    expect(now(w).row!.src[0].sid).toBe('song-b-1');
    const v = world();
    v.gone.add('ga');
    v.gov.setQueue([v.entry('song-a-2')], 0);
    await v.run(500);
    expect(now(v)).toMatchObject({ phase: 'idle', row: null });
  });
  it('the owner goes while the room waits at the gate: no 8 s wait for bytes that cannot come', async () => {
    const w = world();
    w.each((d) => Object.assign(d, { ready: false, ahead: 0, toEnd: false }));
    w.gov.setQueue([w.entry('song-a-2'), w.entry('song-h-3')], 0);
    await w.run(500);
    expect(now(w)).toMatchObject({ phase: 'gate', i: 0 });
    w.gone.add('ga');
    await w.run(3500);
    expect(now(w).i).toBe(1);
    expect(w.skipped).toEqual(['Moth Lantern:playing']);
  });
});

describe('M13 WP-G rule 2: the owner is in the room, its direct link is not up yet (it just reloaded)', () => {
  it('the song is not skipped at once: the gate waits for the link; no link in 8 s = the next song', async () => {
    for (const comes of [true, false]) {
      const w = world();
      w.linking.add('ga');
      w.each((d) => Object.assign(d, { ready: false, ahead: 0, toEnd: false }));
      w.gov.setQueue([w.entry('song-a-2'), w.entry('song-h-3')], 0);
      await w.run(5000);
      expect(now(w)).toMatchObject({ phase: 'gate', i: 0 });
      if (comes) (w.linking.clear(), w.each((d) => Object.assign(d, { ready: true, ahead: 100, toEnd: true })));
      await w.run(comes ? 1500 : 3500);
      expect(now(w).i).toBe(comes ? 0 : 1);
      if (comes) expect(now(w).phase).toBe('play');
    }
  });
});

describe('M13 WP-G rule 3: a host reload (fake clock)', () => {
  it('the same song, anchor and queue under a new epoch: guests keep playing, nothing loads again', async () => {
    const w = world();
    w.gov.setQueue([w.entry('song-a-1'), w.entry('song-h-3')], 0);
    await w.run(5000);
    expect(w.saves()).toBeGreaterThan(0);
    const dump = JSON.parse(JSON.stringify(w.gov.dump())) as GovernorDump;
    const v = world({}, { dump, now: w.clock.now + 4000 });
    expect(now(v)).toMatchObject({ epoch: 'ep02', phase: 'play', pos: dump.tl.pos, at: dump.tl.at, i: 0, n: 2 });
    // a guest that was playing only follows on
    const g = w.devs.get('gb')!;
    const loads = g.d.loads.length;
    g.fol.apply(now(v));
    await w.run(1000);
    expect(g.d.loads.length).toBe(loads);
    expect(g.d.paused).toBe(false);
    // the host itself loads it and joins in; a host that has not loaded yet does not end the session queue
    await v.run(3000);
    expect(now(v)).toMatchObject({ phase: 'play', i: 0 });
    v.gov.request('next');
    await v.run(1000);
    expect(now(v)).toMatchObject({ phase: 'play', i: 1 });
  });
  it('paused stays paused; a gate starts again once the room is there; nonsense is not taken', async () => {
    const w = world();
    w.gov.setQueue([w.entry('song-a-1')], 0);
    await w.run(3000);
    w.gov.request('pause');
    await w.run(500);
    const p = world({}, { dump: w.gov.dump(), now: w.clock.now });
    await p.run(2000);
    expect(now(p)).toMatchObject({ phase: 'pause', pos: now(w).pos });
    const dump = { ...w.gov.dump(), intent: 'play' as const, tl: { ...now(w), phase: 'gate' as const, pos: 7 } };
    const v = world({}, { dump, now: w.clock.now });
    v.down(true);
    await v.run(1000);
    expect(now(v).phase).toBe('gate');
    v.down(false);
    await v.run(1000);
    expect(now(v)).toMatchObject({ phase: 'play', pos: 7 });
    expect(w.gov.resume({ queue: [], index: 0, tl: now(w), intent: 'play' })).toBe(false);
    expect(w.gov.resume(null as never)).toBe(false);
  });
  it('a guest waits 10 minutes for a host that never says goodbye', () => expect(HOST_AWAY_END_MS).toBe(600_000));
});

/* ───────────────────────── what is kept for a reload ───────────────────────── */
const memStore = () => {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
describe('M13 WP-G: kept for a reload', () => {
  const dump = { queue: [], index: 0, tl: {} as Timeline, intent: 'play' as const };
  it('written for one room only, read back for that room only, gone after wipe (and nothing is written later)', async () => {
    const store = memStore();
    let code: string | null = null;
    const p = createPersist({ code: () => code, store, everyMs: 5 });
    p.write('tl', () => dump);
    p.flush();
    expect(store.m.size).toBe(0); // no room yet
    code = 'ABCD';
    await new Promise((r) => setTimeout(r, 20));
    expect(p.read('tl')).toEqual(dump);
    expect(createPersist({ code: () => 'OTHER', store }).read('tl')).toBeNull();
    p.wipe();
    p.write('tl', () => dump);
    p.flush();
    expect(store.m.size).toBe(0);
  });
  it('a full or broken storage is no error; wipePersisted clears every key', () => {
    const p = createPersist({ code: () => 'ABCD', store: { getItem: () => 'nonsense', setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => {} } });
    p.write('tl', () => dump);
    expect(() => p.flush()).not.toThrow();
    expect(p.read('tl')).toBeNull();
    const store = memStore();
    for (const k of Object.values(PERSIST_KEYS)) store.setItem(k, 'x');
    store.setItem('someone-else', 'y');
    wipePersisted(store);
    expect([...store.m.keys()]).toEqual(['someone-else']);
  });
});

/* ───────────────────────── two tabs ───────────────────────── */
function browser() {
  let held: { name: string; free: () => void; steal: () => void } | null = null;
  const chans = new Set<{ name: string; onmessage: ((e: { data: unknown }) => void) | null }>();
  const deps: TabDeps = {
    locks: {
      request(name, opts, cb) {
        return new Promise((res, rej) => {
          if (held?.name === name) {
            if (!opts.steal) return void cb(null).then(res);
            held.steal();
          }
          const me = { name, free: () => {}, steal: () => ((held = null), rej(new DOMException('stolen', 'AbortError'))) };
          held = me;
          void cb({}).then((v) => (held === me && (held = null), res(v)));
        });
      },
    },
    channel(name) {
      const c = { name, onmessage: null as ((e: { data: unknown }) => void) | null, postMessage(d: unknown) { for (const x of chans) if (x !== c && x.name === name) setTimeout(() => x.onmessage?.({ data: d }), 0); }, close: () => void chans.delete(c) };
      chans.add(c);
      return c;
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms / 50)),
  };
  return deps;
}
describe('M13 WP-G rule 6: one active tab per session', () => {
  it('the second tab is refused while the first answers; another room is its own', async () => {
    const d = browser();
    const a = await claimTab('ROOM1', async () => null, () => {}, 2000, d);
    expect(a).not.toBeNull();
    expect(await claimTab('ROOM1', async () => null, () => {}, 2000, d)).toBeNull();
    a!.release();
    await new Promise((r) => setTimeout(r, 5));
    expect(await claimTab('ROOM1', async () => null, () => {}, 2000, d)).not.toBeNull();
  });
  it('"Use this tab": the first hands over and lets go; a tab that does not answer loses the lock', async () => {
    const d = browser();
    let lost = 0;
    await claimTab('ROOM1', async () => ({ data: { saved: 'x' }, closed: new Promise((r) => setTimeout(r, 10)) }), () => void lost++, 2000, d);
    const b = await takeTab('ROOM1', async () => null, () => {}, 3000, d);
    expect(b?.handoff).toEqual({ saved: 'x' });
    expect(lost).toBe(0);
    b!.claim.release();
    const e = browser();
    await claimTab('ROOM1', () => new Promise(() => {}), () => void lost++, 2000, e); // frozen: never answers
    const c = await takeTab('ROOM1', async () => null, () => {}, 100, e);
    expect(c).toMatchObject({ handoff: null });
    await new Promise((r) => setTimeout(r, 5));
    expect(lost).toBe(1);
  });
  it('no Web Locks (an old browser, no secure page): every tab may connect, as before', async () => {
    const d = { ...browser(), locks: null };
    expect(await claimTab('ROOM1', async () => null, () => {}, 0, d)).not.toBeNull();
    expect(await claimTab('ROOM1', async () => null, () => {}, 0, d)).not.toBeNull();
  });
});

describe('2027-01-01: the only owner is away for longer than a song waits', () => {
  const stopped = async () => {
    const w = world();
    w.gov.setQueue([w.entry('song-a-2')], 0);
    await w.run(10_000);
    w.each((d) => Object.assign(d, { toEnd: false, ahead: 4 }));
    w.gone.add('ga');
    await w.run(HOLD_MS + 10_000);
    expect(now(w).phase).toBe('idle');
    return w;
  };
  it('the music stops, and goes on where it was when that device is back', async () => {
    const w = await stopped();
    w.gone.clear();
    w.each((d) => Object.assign(d, { toEnd: true, ahead: 100 }));
    await w.run(3000);
    expect(now(w)).toMatchObject({ phase: 'play', i: 0 });
    expect(now(w).pos).toBeGreaterThan(5);
  });
  it('not after more than five minutes', async () => {
    const w = await stopped();
    w.clock.now += 6 * 60_000;
    w.gone.clear();
    await w.run(3000);
    expect(now(w).phase).toBe('idle');
  });
});
