import { describe, expect, it } from 'vitest';
import {
  decide, expectedPos, GATE_MS, latencySec, LEAD_MIN_MS, leadMs, ReadyGate, SeekLead, CTL_SIDS, SYNC_MAX_CHARS, SyncMsgSchema, TUNING_KEEP_PITCH, TUNING_PITCH_FREE, tuningFor,
  type DriftTuning, type Timeline,
} from '@/together/library/timeline';
import { createFollower, createGovernor, rowWithSource, actionOfOp, type FollowerDeps, type GovernorDeps } from '@/together/library/sync';
import type { LibRow } from '@/together/library/protocol';
import type { SessionMedia, SessionPlayer, SessionTrack } from '@/player/sessionTrack';
import { TRACK_KEY_MAX } from '@/together/protocol';
import { rateTarget } from '@/player/rate';

/**
 * M13 WP-E, the sync engine (made-up songs and devices only):
 *  - the timeline / report / request messages (schema, caps, malformed dropped)
 *  - scheduling maths: lead = max(300 ms, 2 x worst RTT), the virtual timeline, the latency offset
 *  - the ready gate (Q5 A): everyone ready, the 8 s timeout, a device that leaves
 *  - the drift controller (WT's, ported) against a simulated clock error of +-0.5 %: held within +-100 ms, no seeks,
 *    for both pitch modes (Chrome ignores rates within +-0.1 % while pitch is kept: simulated too)
 *  - the governor (host) and the follower (every device) together on a fake clock and fake players
 *  - WP-D open item 6: a `many` edit with long keys is split into messages that each fit
 */
const HASH = 'a'.repeat(64);
const row = (sid: string, owner = 'host-1', p: Partial<LibRow> = {}): LibRow => ({
  key: `kestrel vane|harbour ${sid}|45`,
  title: `Harbour ${sid}`,
  artist: 'Kestrel Vane',
  ms: 180_000,
  src: [{ sid, owner, hash: HASH, size: 4000, mime: 'audio/ogg', codec: 'opus', snd: { ref: 'snd-owner1', ver: 2 } }],
  ...p,
});
const tl = (p: Partial<Timeline> = {}): Timeline => ({ t: 'tl', v: 1, epoch: 'ep01', seq: 1, phase: 'play', row: row('song0001'), pos: 10, at: 1_000_000, rate: 1, i: 0, n: 1, ...p });

/* ───────────────────────── messages ───────────────────────── */
describe('M13 WP-E: the timeline messages', () => {
  it('a timeline, a report, a request and an answer parse; malformed ones are dropped', () => {
    expect(SyncMsgSchema.safeParse(tl()).success).toBe(true);
    expect(SyncMsgSchema.safeParse(tl({ phase: 'idle', row: null, pos: 0 })).success).toBe(true);
    expect(SyncMsgSchema.safeParse({ t: 'st', v: 1, epoch: 'ep01', seq: 3, state: 'ready', rtt: 12.5, drift: -4 }).success).toBe(true);
    expect(SyncMsgSchema.safeParse({ t: 'ctl', v: 1, id: 1, op: 'seek', sec: 42 }).success).toBe(true);
    expect(SyncMsgSchema.safeParse({ t: 'ctl', v: 1, id: 2, op: 'list', sids: ['song0001', 'song0002'], index: 1 }).success).toBe(true);
    expect(SyncMsgSchema.safeParse({ t: 'ack', v: 1, id: 2, ok: false, why: 'not-allowed', need: 'P5' }).success).toBe(true);
    // dropped: unknown phase, negative position, a rate out of range, a bad epoch, an unknown op, an unknown type
    for (const bad of [tl({ phase: 'stop' as never }), tl({ pos: -1 }), tl({ rate: 9 }), tl({ epoch: 'x' }), { t: 'ctl', v: 1, id: 1, op: 'skip' }, { t: 'now', v: 1 }, { ...tl(), v: 2 }]) {
      expect(SyncMsgSchema.safeParse(bad).success).toBe(false);
    }
  });
  it('a timeline with the longest trackKey and long words stays under the cap (and an oversized one is refused)', () => {
    const big = tl({ row: row('song0001', 'host-1', { key: 'k'.repeat(TRACK_KEY_MAX), title: 't'.repeat(300), artist: 'a'.repeat(300), album: 'b'.repeat(300) }) });
    expect(JSON.stringify(big).length).toBeLessThan(SYNC_MAX_CHARS);
    expect(SyncMsgSchema.safeParse(big).success).toBe(true);
    expect(SyncMsgSchema.safeParse({ t: 'ctl', v: 1, id: 1, op: 'list', sids: Array.from({ length: CTL_SIDS + 1 }, (_, i) => `song${1000 + i}`) }).success).toBe(false);
  });
});

/* ───────────────────────── maths ───────────────────────── */
describe('M13 WP-E: scheduling maths', () => {
  it('lead = max(300 ms, 2 x the worst round trip), capped at 3 s; unknown round trips ignored', () => {
    expect(leadMs([])).toBe(LEAD_MIN_MS);
    expect(leadMs([10, 50, null])).toBe(300);
    expect(leadMs([20, 210.4])).toBe(310); // (the message needs half a round trip)
    expect(leadMs([1572])).toBe(1672);
    expect(leadMs([5000])).toBe(3000);
    expect(leadMs([NaN, -3, undefined])).toBe(300);
    expect(leadMs([100], 0)).toBe(200);
  });
  it('the virtual timeline: playing moves at the owner speed; paused / gate / idle stay', () => {
    expect(expectedPos(tl({ pos: 10, at: 1000, rate: 1 }), 3000)).toBe(12);
    expect(expectedPos(tl({ pos: 10, at: 1000, rate: 0.85 }), 3000)).toBeCloseTo(11.7, 9);
    expect(expectedPos(tl({ pos: 10, at: 5000, rate: 1 }), 4800)).toBeCloseTo(9.8, 9); // a scheduled start not reached yet
    for (const phase of ['pause', 'gate', 'idle'] as const) expect(expectedPos(tl({ phase, pos: 10 }), 99_000)).toBe(10);
  });
  it('the output-latency offset: reported + manual, clamped 0-1 s', () => {
    expect(latencySec(0, 0)).toBe(0);
    expect(latencySec(0.012, 150)).toBeCloseTo(0.162, 9);
    expect(latencySec(null, 2000)).toBe(1);
    expect(latencySec(0.02, -100)).toBe(0);
    expect(latencySec(NaN, NaN)).toBe(0);
  });
  it('the seek lead learns how late seeks land here', () => {
    const l = new SeekLead(0.03);
    l.observe(-0.2); // landed 200 ms behind
    expect(l.value).toBeCloseTo(0.15, 9);
    l.observe(0.05); // then a little ahead
    expect(l.value).toBeCloseTo(0.12, 9);
    l.observe(-100);
    expect(l.value).toBe(3);
    l.observe(NaN);
    expect(l.value).toBe(3);
  });
});

/* ───────────────────────── ready gate ───────────────────────── */
describe('M13 WP-E: the ready gate (Q5 A)', () => {
  it('everyone ready: done at once; an answer for an older gate does not count', () => {
    const g = new ReadyGate(7, ['host', 'a', 'b'], 0);
    expect(g.status(10)).toBeNull();
    g.ready('a', 6); // old seq
    expect(g.waiting().sort()).toEqual(['a', 'b', 'host']);
    g.ready('a', 7);
    g.ready('host', 7);
    expect(g.ready('b', 7)).toBe(true);
    expect(g.status(20)).toBe('all');
  });
  it('a device still buffering: the room waits 8 s, then plays; a device that leaves is not waited for', () => {
    expect(GATE_MS).toBe(8000);
    const g = new ReadyGate(1, ['host', 'slow', 'gone'], 1000);
    g.ready('host', 1);
    expect(g.drop('gone')).toBe(false);
    expect(g.status(8999)).toBeNull();
    expect(g.status(9000)).toBe('timeout');
    expect(g.waiting()).toEqual(['slow']);
    expect(new ReadyGate(1, [], 0).status(0)).toBe('all');
  });
});

/* ───────────────────────── the drift controller ───────────────────────── */
describe('M13 WP-E: the drift controller (watch-together R12, ported)', () => {
  const base = { tl: tl({ pos: 0, at: 0, rate: 1 }), playing: true };
  it('dead band, nudge, hysteresis, hard seek with cooldown, catch-up, pause, end of a short copy', () => {
    expect(decide({ ...base, hostNow: 10_000, position: 10.04 })).toMatchObject({ kind: 'none' });
    const behind = decide({ ...base, hostNow: 10_000, position: 9.8 });
    expect(behind).toMatchObject({ kind: 'nudge' });
    expect((behind as { factor: number }).factor).toBeCloseTo(1.05, 9); // -0.2 s / 4 = 5 % faster, the cap
    const ahead = decide({ ...base, hostNow: 10_000, position: 10.12 });
    expect((ahead as { factor: number }).factor).toBeCloseTo(0.97, 9);
    expect(decide({ ...base, hostNow: 10_000, position: 10.06, nudging: true })).toMatchObject({ kind: 'nudge' }); // keeps going to 0.02
    expect(decide({ ...base, hostNow: 10_000, position: 10.015, nudging: true })).toMatchObject({ kind: 'none' });
    expect(decide({ ...base, hostNow: 10_000, position: 8, seekLead: 0.05 })).toMatchObject({ kind: 'seek', to: 10.05 });
    expect(decide({ ...base, hostNow: 10_000, position: 8, lastSeekAt: 500, localNow: 1500 })).toMatchObject({ kind: 'nudge' }); // cooling down
    expect(decide({ ...base, hostNow: 10_000, position: 3, playing: false, seekLead: 0.1 })).toMatchObject({ kind: 'play', to: 10.1 });
    expect(decide({ tl: tl({ phase: 'pause', pos: 42 }), hostNow: 0, position: 41, playing: true })).toMatchObject({ kind: 'pause', to: 42 });
    expect(decide({ tl: tl({ phase: 'pause', pos: 42 }), hostNow: 0, position: 42.01, playing: false })).toMatchObject({ kind: 'none' });
    // P13: this copy is 0.3 s shorter and already ended; the timeline is still before the end
    expect(decide({ ...base, hostNow: 179_900, position: 179.7, playing: false, duration: 179.7 })).toMatchObject({ kind: 'none' });
    // the output latency: a device with a 150 ms late speaker plays 150 ms (x speed) ahead
    expect(decide({ ...base, tl: tl({ pos: 0, at: 0, rate: 0.85 }), hostNow: 10_000, position: 8.5 + 0.1275, offsetSec: 0.15 })).toMatchObject({ kind: 'none' });
  });
  it('the cap depends on the pitch mode (pitch kept 5 %; pitch follows speed 1 %, a knob)', () => {
    expect(tuningFor(true)).toEqual(TUNING_KEEP_PITCH);
    expect(tuningFor(false).maxNudge).toBe(0.01);
    expect(tuningFor(false, { syncNudgeMaxPitchFree: 0.004 }).maxNudge).toBe(0.004);
    expect(tuningFor(false, { syncNudgeMaxPitchFree: 0.5 }).maxNudge).toBe(0.01); // out of range: default
    expect(tuningFor(true, { syncSeekAbove: 2, syncInSync: 0.1 })).toMatchObject({ seekAbove: 2, inSync: 0.1 });
    expect(tuningFor(true, { syncInSync: 0.1 }).settle).toBeCloseTo(0.04, 9);
    const f = decide({ tl: tl({ pos: 0, at: 0 }), hostNow: 10_000, position: 9.8, playing: true, tuning: TUNING_PITCH_FREE });
    expect((f as { factor: number }).factor).toBeCloseTo(1.01, 9);
  });

  /**
   * A device whose audio clock runs `err` fast (or slow) against the host's, unknown to the controller: the element moves
   * at speed x factor x (1 + err). Chrome ignores a playbackRate within +-0.1 % of the speed while pitch is kept
   * (MEASUREMENTS §3.4): simulated. The composed rate is rate.ts's (rounded to 4 decimals). 180 s, a tick every 250 ms.
   */
  function simulate(err: number, speed: number, keepPitch: boolean, tuning: DriftTuning, seconds = 180) {
    const at = 0;
    const timeline = tl({ pos: 0, at, rate: speed });
    let pos = 0;
    let factor = 1;
    let nudging = false;
    let seeks = 0;
    let nudges = 0;
    let maxAbs = 0;
    let lastSeekAt: number | undefined;
    for (let ms = 0; ms <= seconds * 1000; ms += 10) {
      const target = rateTarget({ on: true, speed, keepPitch }, factor);
      const effective = keepPitch && Math.abs(target.rate / speed - 1) < 0.001 ? speed : target.rate; // Chrome's dead zone
      pos += 0.01 * effective * (1 + err);
      if (ms % 250 !== 0 || ms < 1000) continue;
      const c = decide({ tl: timeline, hostNow: ms, position: pos, playing: true, nudging, lastSeekAt, localNow: ms, tuning });
      if ('drift' in c) maxAbs = Math.max(maxAbs, Math.abs(c.drift));
      if (c.kind === 'nudge') {
        if (!nudging) nudges++;
        factor = c.factor;
        nudging = true;
      } else if (c.kind === 'none') (factor = 1), (nudging = false);
      else if (c.kind === 'seek') (seeks++, (pos = c.to), (lastSeekAt = ms), (factor = 1), (nudging = false));
    }
    return { seeks, nudges, maxAbsMs: Math.round(maxAbs * 1000) };
  }
  for (const err of [0.005, -0.005]) {
    it(`a ${err > 0 ? '+' : ''}${err * 100} % clock error is held within +-100 ms with no seeks (pitch kept, 1x; pitch follows speed, 0.85x)`, () => {
      const kept = simulate(err, 1, true, tuningFor(true));
      const free = simulate(err, 0.85, false, tuningFor(false));
      for (const r of [kept, free]) {
        expect(r.seeks).toBe(0);
        expect(r.maxAbsMs).toBeLessThanOrEqual(60); // detected at 50 ms, corrected from the next tick
        expect(r.nudges).toBeGreaterThan(0);
      }
    });
  }
  it('without the controller the same error drifts 0.9 s in 3 minutes (what it is there for)', () => {
    let pos = 0;
    for (let s = 0; s < 180; s += 0.01) pos += 0.01 * 1.005;
    expect(pos - 180).toBeGreaterThan(0.85);
  });
});

/* ───────────────────────── governor + followers on a fake clock ───────────────────────── */
type Fake = { sid: string | null; t: number; paused: boolean; ready: boolean; seeking: boolean; nudge: number; plays: number; loads: string[]; inSession: boolean; idled: number; rate: number; loadOk: boolean; loadMs: number; /** its own music plays */ own: boolean; /** its screen is off */ hidden?: boolean; /** how far off it says it is (s), from look to look */ wobble?: () => number; /** turned down by the session */ silent?: boolean; /** the phone stops its sound this long after every start */ cutAfterMs?: number };
function fakePlayer(clock: { now: number }, timers: Timer[]) {
  const f: Fake = { sid: null, t: 0, paused: true, ready: true, seeking: false, nudge: 1, plays: 0, loads: [], inSession: false, idled: 0, rate: 1, loadOk: true, loadMs: 0, own: false };
  const p = {
    async syncLoad(t: SessionTrack, startSec: number) {
      f.loads.push(t.sid);
      if (f.loadMs) await new Promise<void>((r) => timers.push({ at: clock.now + f.loadMs, fn: r }));
      if (!f.loadOk) return false;
      f.sid = t.sid;
      f.t = startSec;
      f.paused = true;
      f.inSession = true;
      f.own = false;
      return true;
    },
    async syncPlay() {
      f.paused = false;
      f.plays++;
      if (f.cutAfterMs) timers.push({ at: clock.now + f.cutAfterMs, fn: () => void (f.paused = true) });
      return true;
    },
    syncPause: () => void (f.paused = true),
    syncSeek: (s: number) => void (f.t = s),
    setNudge: (n: number) => void (f.nudge = n),
    syncFade: (sec: number | null) => void (f.silent = sec !== null),
    syncIdle: () => void ((f.paused = true), f.idled++),
    async enterSession() {
      f.inSession = true;
      f.paused = true;
      f.own = false;
    },
    media: (): SessionMedia => ({ sid: f.sid, t: f.t + (f.wobble?.() ?? 0), paused: f.paused, ended: false, seeking: f.seeking, ready: f.ready, duration: 180, rate: f.rate, keepPitch: true, nudge: f.nudge, latency: 0, ownPlaying: f.own }),
    inSession: () => f.inSession,
  } as unknown as SessionPlayer;
  return { f, p };
}
type Timer = { at: number; fn: () => void };

function world(guests: string[], opts: { /** as the app is: no change of speed */ steady?: boolean; phone?: boolean; rtt?: number; gateMs?: number; held?: (id: string, pos: number) => { ahead: number; toEnd: boolean } } = {}) {
  const clock = { now: 1_000_000 };
  const timers: Timer[] = [];
  const sent: Timeline[] = [];
  const rows = [row('song0001'), row('song0002'), row('song0003', 'guest-a')];
  const devices = new Map<string, ReturnType<typeof fakePlayer> & { fol: ReturnType<typeof createFollower> }>();
  let gov!: ReturnType<typeof createGovernor>;
  const mk = (id: string) => {
    const fp = fakePlayer(clock, timers);
    const deps: FollowerDeps = {
      player: () => fp.p,
      hostNow: () => clock.now,
      localNow: () => clock.now,
      schedule: (at, cb) => {
        const t = { at, fn: () => cb(Math.max(0, clock.now - at)) };
        timers.push(t);
        return () => void timers.splice(timers.indexOf(t), 1);
      },
      trackOf: (r) => ({ sid: r.src[0].sid }) as SessionTrack,
      report: (st) => gov.onSt(id, st),
      rtt: () => (id === 'host' ? 0 : (opts.rtt ?? 40)),
      latencyMs: () => 0,
      knobs: opts.steady ? {} : { syncStretch: true },
      log: () => {},
      canFollow: () => true,
      hidden: () => !!fp.f.hidden,
      phone: () => !!opts.phone,
      ...(opts.held ? { held: (_sid: string, pos: number) => opts.held!(id, pos) } : {}),
    };
    devices.set(id, { ...fp, fol: createFollower(deps) });
  };
  for (const id of ['host', ...guests]) mk(id);
  const gdeps: GovernorDeps = {
    now: () => clock.now,
    me: () => 'host',
    members: () => guests,
    rowOf: (sid) => rowWithSource(rows, sid),
    publish: (t) => {
      sent.push(t);
      for (const d of devices.values()) d.fol.apply(t);
    },
    beat: (t) => {
      for (const d of devices.values()) d.fol.apply(t);
    },
    media: () => devices.get('host')!.p.media(),
    knobs: opts.gateMs === undefined ? {} : { syncGateMs: opts.gateMs },
    log: () => {},
    epoch: 'ep01',
  };
  gov = createGovernor(gdeps);
  for (const d of devices.values()) d.fol.apply(gov.timeline()); // everyone reports "idle": the gate knows them
  /** Advance the fake clock, running timers, ticks (250 ms) and heartbeats (1 s); media positions move while playing. */
  const run = async (ms: number) => {
    for (let i = 0; i < ms; i += 10) {
      clock.now += 10;
      for (const d of devices.values()) if (!d.f.paused && d.f.ready) d.f.t += 0.01 * d.f.rate * d.f.nudge;
      for (const t of [...timers].sort((a, b) => a.at - b.at)) if (t.at <= clock.now && timers.includes(t)) (timers.splice(timers.indexOf(t), 1), t.fn());
      if (clock.now % 250 === 0) {
        gov.tick();
        for (const d of devices.values()) d.fol.tick();
      }
      if (clock.now % 1000 === 0) gov.heartbeat();
      await Promise.resolve();
      await Promise.resolve();
    }
  };
  return { clock, devices, gov, sent, rows, run };
}

describe('M13 WP-E: governor + followers (fake clock, fake players)', () => {
  it('on Remote a device sets its own queue aside at once, also while nothing plays for everyone', async () => {
    const w = world(['guest-a']);
    await w.run(600);
    expect([...w.devices.values()].map((d) => d.f.inSession)).toEqual([true, true]);
    expect(w.gov.timeline().phase).toBe('idle');
  });

  it('a phone that froze holds nobody for the whole wait; one that still reports does', async () => {
    for (const frozen of [true, false]) {
      const w = world(['guest-a']);
      await w.run(500);
      const g = w.devices.get('guest-a')!;
      g.f.loadMs = 60_000;
      w.gov.setQueue(w.rows, 0);
      if (frozen) g.fol.tick = () => {};
      const t0 = w.clock.now;
      while (w.gov.timeline().phase !== 'play' && w.clock.now - t0 < 12_000) await w.run(250);
      const waited = w.clock.now - t0;
      if (frozen) (expect(waited).toBeGreaterThan(4000), expect(waited).toBeLessThan(5500));
      else expect(waited).toBeGreaterThan(7500);
    }
  });

  it('a seek while a seek is under way: the newest place wins at once, and is asked for once', async () => {
    const w = world(['guest-a']);
    w.gov.setQueue(w.rows, 0);
    await w.run(3000);
    const g = w.devices.get('guest-a')!;
    const seeks: number[] = [];
    const was = g.p.syncSeek;
    g.p.syncSeek = (s: number) => (seeks.push(s), was(s));
    g.f.seeking = true;
    for (const s of [40, 90, 120]) (w.gov.request('seek', s), await w.run(500));
    expect(seeks).toEqual([40, 90, 120]);
    g.f.seeking = false;
    await w.run(2000);
    expect(Math.abs(g.f.t - w.devices.get('host')!.f.t)).toBeLessThan(0.1);
  });

  it('a late phone jumps once, when the place is here; it plays on until then', async () => {
    let end = 1e9;
    const w = world(['guest-a'], { held: (id, pos) => (id === 'host' ? { ahead: 180 - pos, toEnd: true } : { ahead: Math.max(0, end - pos), toEnd: false }) });
    w.gov.setQueue(w.rows, 0);
    await w.run(5000);
    const g = w.devices.get('guest-a')!, h = w.devices.get('host')!;
    g.f.ready = false; // out of bytes for 5 s
    await w.run(5000);
    g.f.ready = true;
    const at = g.f.t;
    end = at + 1;
    const before = g.fol.stats();
    for (let i = 0; i < 40; i++) ((end += 0.5), await w.run(250)); // twice as fast as it plays
    const s = g.fol.stats();
    expect(s.seeks + s.catchUps - before.seeks - before.catchUps).toBeLessThanOrEqual(1);
    expect(Math.abs(g.f.t - h.f.t)).toBeLessThan(0.1);
    // The bytes never catch up: after 15 s it jumps all the same.
    g.f.ready = false;
    await w.run(6000);
    g.f.ready = true;
    end = g.f.t + 1;
    for (let i = 0; i < 48; i++) ((end = g.f.t + 1), await w.run(250));
    expect(h.f.t - g.f.t).toBeGreaterThan(4);
    for (let i = 0; i < 24; i++) ((end = g.f.t + 1), await w.run(250));
    expect(Math.abs(h.f.t - g.f.t)).toBeLessThan(0.3);
  });

  it('the host on Local: the mix goes on for the others, song after song, and back on Remote it joins where they are', async () => {
    const w = world(['guest-a']);
    w.gov.setQueue(w.rows, 0);
    await w.run(3000);
    const h = w.devices.get('host')!;
    const g = w.devices.get('guest-a')!;
    h.fol.leave();
    h.f.inSession = false; // (its own queue is back)
    h.f.sid = null;
    const loads = h.f.loads.length;
    await w.run(4000);
    expect([w.gov.timeline().phase, g.f.paused]).toEqual(['play', false]);
    expect(w.gov.followers()).not.toContain('host');
    w.gov.request('pause');
    await w.run(1500);
    expect(g.f.paused).toBe(true);
    w.gov.request('play');
    await w.run(1500);
    w.gov.request('next'); // the gate does not wait for the host
    await w.run(1500);
    expect([g.f.sid, g.f.paused]).toEqual(['song0002', false]);
    expect(h.f.loads.length).toBe(loads);
    h.fol.rejoin();
    await w.run(4000);
    expect([h.f.sid, h.f.paused, h.f.inSession]).toEqual(['song0002', false, true]);
    expect(Math.abs(h.f.t - g.f.t)).toBeLessThan(0.2);
  });

  it('play: a gate, everyone loads and reports ready, then ONE scheduled start (lead from the round trips) on every device', async () => {
    const w = world(['guest-a', 'guest-b']);
    w.gov.setQueue([rowWithSource(w.rows, 'song0001')!, rowWithSource(w.rows, 'song0002')!], 0);
    expect(w.sent.at(-1)).toMatchObject({ phase: 'gate', pos: 0 });
    await w.run(60);
    const play = w.sent.at(-1)!;
    expect(play.phase).toBe('play');
    expect(w.gov.gates().at(-1)).toMatchObject({ reason: 'all', waitingFor: 0, members: 3, leadMs: 300 });
    expect(play.at - w.clock.now).toBeGreaterThan(200); // scheduled ahead
    for (const d of w.devices.values()) expect([d.f.sid, d.f.paused]).toEqual(['song0001', true]);
    await w.run(400);
    for (const d of w.devices.values()) expect([d.f.paused, d.f.plays]).toEqual([false, 1]);
    // all started together: the same position everywhere
    const ts = [...w.devices.values()].map((d) => d.f.t);
    expect(Math.max(...ts) - Math.min(...ts)).toBeLessThan(0.011);
  });

  it('a device still buffering: the room waits 8 s, then plays; the late device catches up (seek to the timeline, then plays)', async () => {
    const w = world(['guest-a', 'slow']);
    const slow = w.devices.get('slow')!;
    slow.f.ready = false; // its bytes are not here
    w.gov.setQueue([rowWithSource(w.rows, 'song0001')!], 0);
    await w.run(7000);
    expect(w.sent.at(-1)!.phase).toBe('gate');
    await w.run(1500);
    expect(w.gov.gates().at(-1)).toMatchObject({ reason: 'timeout', waitingFor: 1 });
    expect(w.sent.at(-1)!.phase).toBe('play');
    await w.run(3000);
    expect(w.devices.get('guest-a')!.f.paused).toBe(false);
    slow.f.ready = true; // the bytes arrived
    await w.run(3000);
    const host = w.devices.get('host')!.f;
    expect(slow.f.paused).toBe(false);
    expect(Math.abs(slow.f.t - host.t)).toBeLessThan(0.11);
    // nobody waited mid-song: the timeline never paused
    expect(w.sent.filter((t) => t.phase === 'pause')).toHaveLength(0);
  });

  it('pause and resume are scheduled; a seek is a gate; the song change is the host event at the end; the queue end is idle', async () => {
    const w = world(['guest-a']);
    w.gov.setQueue([rowWithSource(w.rows, 'song0001')!, rowWithSource(w.rows, 'song0002')!], 0);
    await w.run(1000);
    w.gov.request('pause');
    const pause = w.sent.at(-1)!;
    expect(pause.phase).toBe('pause');
    expect(pause.at - w.clock.now).toBe(300);
    await w.run(500);
    const g = w.devices.get('guest-a')!.f;
    expect(g.paused).toBe(true);
    expect(g.t).toBeCloseTo(pause.pos, 2);
    w.gov.request('toggle'); // resume = a gate, then a scheduled start
    expect(w.sent.at(-1)!.phase).toBe('gate');
    await w.run(600);
    expect(g.paused).toBe(false);
    w.gov.request('seek', 120);
    expect(w.sent.at(-1)).toMatchObject({ phase: 'gate', pos: 120 });
    await w.run(600);
    expect(g.t).toBeGreaterThan(120);
    w.gov.request('seek', 179);
    await w.run(2500);
    expect(w.sent.at(-1)!.row?.src[0].sid).toBe('song0002'); // the end reached: the next song, for everyone
    expect(g.sid).toBe('song0002');
    w.gov.request('next');
    expect(w.sent.at(-1)).toMatchObject({ phase: 'idle', row: null });
    await w.run(300);
    for (const d of w.devices.values()) expect(d.f.idled).toBe(1); // WP-D item 3: the owner's sound ends
  });

  it('drift on a guest is nudged back through the factor (rate.ts composes it); a big jump is a hard seek', async () => {
    const w = world(['guest-a']);
    w.gov.setQueue([rowWithSource(w.rows, 'song0001')!], 0);
    await w.run(2000);
    const g = w.devices.get('guest-a')!;
    g.f.t -= 0.3;
    await w.run(300);
    expect(g.f.nudge).toBeGreaterThan(1.04);
    await w.run(14_000); // proportional (drift / 4): 0.3 s closes to the 0.02 s settle point in ~11 s
    expect(g.fol.stats()).toMatchObject({ nudges: 1, seeks: 0 });
    expect(g.f.nudge).toBe(1);
    expect(Math.abs(g.f.t - w.devices.get('host')!.f.t)).toBeLessThan(0.05);
    g.f.t -= 5;
    await w.run(1000);
    expect(g.fol.stats().seeks).toBe(1);
    expect(Math.abs(g.f.t - w.devices.get('host')!.f.t)).toBeLessThan(0.1);
  });

  it('a seek that waits for bytes lands behind: re-aimed once when the bytes are here (not a 10 s nudge); the seek lead does not learn the byte wait', async () => {
    const w = world(['guest-a']);
    w.gov.setQueue([rowWithSource(w.rows, 'song0001')!], 0);
    await w.run(2000);
    const g = w.devices.get('guest-a')!;
    const lead0 = g.fol.stats().seekLeadMs;
    g.f.t -= 3; // far behind: a hard seek, into bytes that are not here yet
    g.f.ready = false;
    await w.run(1500); // the bytes arrive 1.5 s later; it plays from where it waited
    g.f.ready = true;
    await w.run(2000);
    const host = w.devices.get('host')!.f;
    expect(g.fol.stats()).toMatchObject({ seeks: 2, reaims: 1 });
    expect(g.fol.stats().seekLeadMs).toBeLessThanOrEqual(lead0); // learned from the re-aim (instant here), not the 1.5 s wait
    expect(Math.abs(g.f.t - host.t)).toBeLessThan(0.05);
  });

  it('a seek that lands 0.3 s behind without a long wait is re-aimed too (once), and does not teach the seek lead', async () => {
    const w = world(['guest-a']);
    w.gov.setQueue([rowWithSource(w.rows, 'song0001')!], 0);
    await w.run(2000);
    const g = w.devices.get('guest-a')!;
    g.f.t -= 3;
    await w.run(250); // the hard seek
    expect(g.fol.stats()).toMatchObject({ seeks: 1, reaims: 0 });
    g.f.t -= 0.3; // where it landed
    await w.run(1250);
    expect(g.fol.stats()).toMatchObject({ seeks: 2, reaims: 1 });
    expect(Math.abs(g.f.t - w.devices.get('host')!.f.t)).toBeLessThan(0.05);
    await w.run(3000);
    expect(g.fol.stats()).toMatchObject({ seeks: 2, reaims: 1 });
    expect(g.fol.stats().seekLeadMs).toBeLessThanOrEqual(30);
  });

  it('a seek that lands 45 ms off (inside the dead band) is nudged down to the settle point, not left there', async () => {
    const w = world(['guest-a']);
    w.gov.setQueue([rowWithSource(w.rows, 'song0001')!], 0);
    await w.run(2000);
    const g = w.devices.get('guest-a')!;
    const off = () => Math.abs(g.f.t - w.devices.get('host')!.f.t);
    g.f.t -= 3;
    await w.run(250);
    g.f.t -= 0.075; // the 30 ms seek lead + this: 45 ms behind
    await w.run(500);
    expect(off()).toBeGreaterThan(0.04);
    await w.run(6000);
    expect(off()).toBeLessThan(0.022);
    expect(g.fol.stats()).toMatchObject({ seeks: 1, reaims: 0, nudging: false });
  });

  it('a guest that cannot play the song: the gate does not wait for it; the room plays', async () => {
    const w = world(['guest-a', 'cannot']);
    w.devices.get('cannot')!.f.loadOk = false;
    w.gov.setQueue([rowWithSource(w.rows, 'song0001')!], 0);
    await w.run(1000);
    expect(w.gov.gates().at(-1)).toMatchObject({ reason: 'all' });
    expect(w.devices.get('cannot')!.fol.stats().unplayable).toEqual(['song0001']);
  });

  it('a guest request needs its power (P1 play/pause/seek, P2 next/previous, P5 play now)', () => {
    expect(['play', 'pause', 'toggle', 'seek', 'next', 'prev', 'list'].map((op) => actionOfOp(op as never))).toEqual(['play', 'pause', 'toggle', 'seek', 'next-song', 'prev', 'now']);
  });
});

/* ───────────────────────── WP-D open item 6 ───────────────────────── */

describe('2027-01-01: one slow device does not hold up the room again and again', () => {
  it('waited for 8 s once; the next starts wait 2 s for it, until it is ready in time again', async () => {
    const w = world(['guest-a', 'guest-b']);
    w.devices.get('guest-a')!.f.ready = false;
    const wait = async (go: () => void) => {
      const from = w.clock.now;
      go();
      while (w.gov.timeline().phase !== 'play' && w.clock.now - from < 20_000) await w.run(50);
      return w.clock.now - from;
    };
    expect(await wait(() => w.gov.setQueue(w.rows, 0))).toBeGreaterThan(7000);
    await w.run(2000);
    expect(await wait(() => w.gov.request('seek', 60))).toBeLessThan(3000);
    w.devices.get('guest-a')!.f.ready = true;
    await w.run(3000);
    await wait(() => w.gov.request('seek', 90));
    await w.run(2000);
    w.devices.get('guest-a')!.f.ready = false;
    expect(await wait(() => w.gov.request('seek', 20))).toBeGreaterThan(7000);
  });
  it('a pause is heard within half a second, however slow a line is', async () => {
    const w = world(['guest-a'], { rtt: 2500 });
    w.gov.setQueue(w.rows, 0);
    await w.run(8000);
    expect(w.gov.timeline().phase).toBe('play');
    w.gov.request('pause');
    expect(w.gov.timeline()).toMatchObject({ phase: 'pause' });
    expect(w.gov.timeline().at - w.clock.now).toBeLessThanOrEqual(500);
  });
});

describe('2027-01-01: "the session sounds too noisy": a phone whose sound runs too fast in the background', () => {
  it('is not pulled about: few jumps, no stretching, never far off; in step again once its sound is right', async () => {
    const w = world(['guest-a']);
    w.gov.setQueue([rowWithSource(w.rows, 'song0001')!], 0);
    await w.run(2000);
    const g = w.devices.get('guest-a')!, h = w.devices.get('host')!;
    g.f.rate = 1.22; // (its log: 15-26 % too fast while the screen was off)
    await w.run(20_000); // (the first jumps show that correcting does not help)
    const before = g.fol.stats().seeks;
    let stretched = 0, off = 0;
    for (let i = 0; i < 240; i++) {
      await w.run(250);
      if (g.f.nudge !== 1) stretched++;
      off = Math.max(off, Math.abs(g.f.t - h.f.t));
    }
    expect(stretched).toBe(0);
    expect(g.fol.stats().seeks - before).toBeLessThanOrEqual(6); // (it was about one every 4 s)
    expect(off).toBeLessThan(4);
    g.f.rate = 1;
    await w.run(75_000);
    expect(Math.abs(g.f.t - h.f.t)).toBeLessThan(0.06);
  });
  const dark = async (rate: number, steady = false) => {
    const w = world(['guest-a'], { steady });
    w.gov.setQueue(w.rows.slice(0, 2), 0);
    await w.run(2000);
    const g = w.devices.get('guest-a')!, h = w.devices.get('host')!, off = () => Math.abs(g.f.t - h.f.t);
    g.f.hidden = true;
    g.f.rate = rate;
    await w.run(33_000);
    return { w, g, h, off, inStep: async (most: number) => { for (let s = 0; s < most; s += 0.25) { if (off() < 0.06) return true; await w.run(250); } return false; } };
  };
  it('the screen is on again and its sound right: in step at once, not after the quiet minute', async () => {
    const { g, inStep } = await dark(1.22);
    g.f.hidden = false;
    g.f.rate = 1;
    expect(await inStep(25)).toBe(true);
  });
  it('a jump or a new song of the host starts afresh: a device that comes late to it catches up as always', async () => {
    for (const what of ['seek', 'next'] as const) {
      const { w, g, inStep } = await dark(1.22);
      g.f.rate = 1;
      w.gov.request(what, what === 'seek' ? 100 : (undefined as never));
      await w.run(3000);
      g.f.t -= 2.5; // (it waited for bytes)
      expect(await inStep(5)).toBe(true);
    }
  });
  it.each([1.05, 1.08])('sound only a little too fast (%s), screen off: slowing it down does not help, so it is left alone too', async (rate) => {
    const { w, g, off } = await dark(rate);
    let slowed = 0, far = 0;
    const before = g.fol.stats().seeks;
    for (let i = 0; i < 400; i++) (await w.run(250), g.f.nudge !== 1 && slowed++, (far = Math.max(far, off())));
    expect(slowed / 400).toBeLessThan(0.25); // (it was nearly all the time)
    expect(g.fol.stats().seeks - before).toBeLessThanOrEqual(5);
    expect(far).toBeLessThan(4);
  });
  it('2027-01-02 "now sound on phone is just noise": a phone in step that says unevenly where it is keeps its speed', async () => {
    const { w, g, h, off } = await dark(1);
    let seed = 7;
    const chance = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    g.f.wobble = () => -0.11 + 0.22 * chance(); // (its log: 10 to 90 % of the looks between -88 and +116 ms)
    let changes = 0, last = g.f.nudge, far = 0;
    for (let i = 0; i < 744; i++) (await w.run(250), g.f.nudge !== last && (changes++, (last = g.f.nudge)), (far = Math.max(far, off())));
    expect(changes).toBeLessThan(12); // (it was 648 in these 186 s)
    expect(far).toBeLessThan(0.2);
    // Really behind, with the same wobble: still brought back, with few changes of speed.
    g.f.t = h.f.t - 0.6;
    changes = 0;
    for (let i = 0; i < 160; i++) (await w.run(250), g.f.nudge !== last && (changes++, (last = g.f.nudge)));
    expect(off()).toBeLessThan(0.15);
    expect(changes).toBeLessThan(16);
  });
  it('2027-01-03 "i hear repeated audio": a phone that runs too fast is not brought back again and again, screen on or off; a press brings it in step', async () => {
    for (const hidden of [true, false]) {
    const w = world(['guest-a'], { steady: true, phone: true });
    w.gov.setQueue(w.rows.slice(0, 2), 0);
    await w.run(8000);
    const g = w.devices.get('guest-a')!, h = w.devices.get('host')!, off = () => Math.abs(g.f.t - h.f.t);
    const before = g.fol.stats().seeks;
    g.f.hidden = hidden;
    g.f.rate = 1.2;
    await w.run(60_000);
    expect(g.fol.stats().seeks - before).toBe(0);
    g.f.rate = 1;
    w.gov.request('seek', 20);
    await w.run(5000);
    expect(off()).toBeLessThan(0.3);
    g.f.t += 0.4; // (a little off right after a start: no jump either)
    const then = g.fol.stats().seeks;
    await w.run(20_000);
    expect(g.fol.stats().seeks - then).toBe(0);
    }
  });
  it('2027-01-03: the screen comes on again a little out of step: brought back with a few steady speeds, not a new one at every look', async () => {
    const { w, g, h, off } = await dark(1);
    g.f.hidden = false;
    await w.run(1000);
    for (const by of [-0.17, 0.17]) {
      g.f.t = h.f.t + by;
      let changes = 0, last = g.f.nudge;
      for (let i = 0; i < 80; i++) (await w.run(250), g.f.nudge !== last && (changes++, (last = g.f.nudge)));
      expect(changes).toBeLessThanOrEqual(6); // (its log: 22 within 6 s)
      expect(off()).toBeLessThan(0.06);
    }
  });
  it('2027-01-03 "very horrifying sounds when reconnecting": a song that runs at several times its speed is not heard, and hardly jumped about', async () => {
    const { w, g, off } = await dark(1);
    g.f.hidden = false;
    await w.run(2000);
    expect(g.f.silent ?? false).toBe(false);
    const before = g.fol.stats().seeks;
    g.f.rate = 4; // (its log: 4 s further in 1.5 s, for 18 s)
    await w.run(1750);
    let heard = 0;
    for (let i = 0; i < 64; i++) (await w.run(250), g.f.silent || heard++);
    expect(heard).toBeLessThanOrEqual(4);
    expect(g.fol.stats().seeks - before).toBeLessThanOrEqual(6); // (it was 13)
    g.f.rate = 1;
    await w.run(3000);
    expect(g.f.silent).toBe(false); // (heard again soon)
    await w.run(75_000);
    expect(off()).toBeLessThan(0.06);
  });
  it('2027-01-03 "phone only plays pieces of it": with the screen off and something that stops the sound after every start, it is not started over and over', async () => {
    const { w, g, h, off } = await dark(1);
    g.f.cutAfterMs = 300;
    g.f.paused = true;
    const before = g.f.plays;
    await w.run(60_000);
    expect(g.f.plays - before).toBeLessThanOrEqual(7); // (it was 2 every 3 s)
    expect(h.f.paused).toBe(false);
    g.f.cutAfterMs = undefined; // the screen comes on: at once
    g.f.hidden = false;
    await w.run(3000);
    expect(g.f.paused).toBe(false);
    expect(off()).toBeLessThan(0.3);
  });
  it('2027-01-03 "fix all the speedup, no matter screen off or on": the speed is never changed; far off is one jump', async () => {
    for (const hidden of [true, false]) {
      const { w, g, h, off } = await dark(1, true);
      g.f.hidden = hidden;
      await w.run(11_000);
      let seed = 7, touched = 0;
      const chance = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
      const go = async (ms: number) => { for (let i = 0; i < ms / 250; i++) (await w.run(250), g.f.nudge !== 1 && touched++); };
      g.f.wobble = () => -0.11 + 0.22 * chance();
      const calmly = g.fol.stats().seeks;
      await go(120_000);
      expect(g.fol.stats().seeks - calmly).toBe(0);
      g.f.wobble = undefined;
      g.f.t = h.f.t - 0.6;
      const before = g.fol.stats().seeks;
      await go(20_000);
      expect(off()).toBeLessThan(0.1);
      expect(g.fol.stats().seeks - before).toBeLessThanOrEqual(2);
      g.f.rate = 4; // wakes up racing
      await go(18_000);
      g.f.rate = 1;
      await go(75_000);
      expect(off()).toBeLessThan(0.16);
      expect(g.f.silent).toBe(false);
      expect(touched).toBe(0);
    }
  });
  it('...a right clock that is merely ahead is brought back as always, also with the screen off', async () => {
    const { g, inStep } = await dark(1);
    g.f.t += 0.9;
    expect(await inStep(28)).toBe(true);
    expect(g.fol.stats().seeks).toBe(0);
  });
});
