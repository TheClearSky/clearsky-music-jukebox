import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PeerRoom } from '@theclearsky/easy-peer-room';
import type { SongMap } from '@/player/drop/plan';
import { sharedInfo } from '@/lib/sharedInfo';
import type { Track } from '@/library/model';
import { ANALYSIS_VERSION, type SongAnalysis } from '@/analysis/model';
import { catchyPart } from '@/analysis/catchy/pick';
import { headBytes } from '@/together/library/ahead';
import { attachSessionLibrary } from '@/together/library/attach';
import { LibSndSchema, type LibDown, type LibRow } from '@/together/library/protocol';
import { createGovernor, type GovernorDeps } from '@/together/library/sync';
import { createSongInfo, type InfoAnswer, type InfoAsk } from '@/together/library/songInfo';
import { SyncMsgSchema, type Timeline } from '@/together/library/timeline';
import { allows } from '@/together/powers';

/** 2027-01-01: Catchy mode for the whole session, and the list that showed as empty while the host imported. Made-up songs. */
const row = (n: number): LibRow => ({ key: `k${n}`, title: `Harbour ${n}`, artist: 'Kestrel Vane', ms: 180_000, src: [{ sid: `song000${n}`, owner: 'host', hash: 'a'.repeat(64), size: 4000, mime: 'audio/ogg', codec: 'opus', snd: { ref: 'snd-owner1', ver: 2 } }] });
const bars = Array.from({ length: 90 }, (_, i) => i * 2);
const map = (time: number, end: number): SongMap => ({ bpm: 120, bpmConf: 1, downbeats: bars, durationSec: 180, entry: { time, end, from: time - 20, kind: 'hook', conf: 1 } });

function host(maps: Record<string, SongMap | null>) {
  let now = 1_000_000;
  const rows = [row(1), row(2), row(3)], sent: Timeline[] = [];
  const deps: GovernorDeps = {
    now: () => now, me: () => 'host', members: () => [], rowOf: (sid) => rows.find((r) => r.src[0].sid === sid) ?? null, publish: (t) => void sent.push(t), beat: () => {}, media: () => null,
    knobs: { syncGateMs: 0, syncLeadMinMs: 0 }, log: () => {}, epoch: 'ep01', repeat: 'all', catchy: (r) => maps[r.key] ?? null,
  };
  const g = createGovernor(deps);
  const run = (sec: number) => { for (let i = 0; i < sec * 4; i++) ((now += 250), g.tick()); };
  const at = () => ({ song: g.timeline().row?.key, pos: Math.round(g.timeline().pos + (now - g.timeline().at) / 1000) });
  return { g, rows, run, at, deps };
}

describe('Catchy mode of a session', () => {
  it('stays on from song to song: each starts before its part and gives way when that is over', () => {
    const w = host({ k1: map(60, 90), k2: map(80, 100), k3: map(40, 70) });
    w.g.setModes({ catchy: 'end' });
    w.g.setQueue(w.rows, 0, undefined, { fresh: true });
    expect(w.at()).toEqual({ song: 'k1', pos: 40 });
    expect(w.g.timeline()).toMatchObject({ ca: 'end', out: 90, ns: 60 });
    expect(SyncMsgSchema.safeParse(w.g.timeline()).success).toBe(true);
    w.run(49);
    expect(w.at().song).toBe('k1');
    w.run(2);
    expect(w.at().song).toBe('k2');
    expect(w.g.timeline().pos).toBe(60);
    w.run(41);
    expect(w.at().song).toBe('k3');
    w.run(51); // (Repeat all: round again, still on)
    expect(w.at().song).toBe('k1');
    expect(w.g.modes().catchy).toBe('end');
  });
  it('bars instead of the whole part; off: whole songs again', () => {
    const w = host({ k1: map(60, 90), k2: map(80, 100) });
    w.g.setModes({ catchy: 8 });
    w.g.setQueue(w.rows, 0, undefined, { fresh: true });
    expect(w.g.timeline().out).toBe(76);
    w.g.setModes({ catchy: 'off' });
    expect(w.g.timeline().out).toBeUndefined();
    w.g.request('next');
    expect(w.g.timeline().pos).toBe(0);
  });
  it('switched on after the part has passed, or its part is found late: the song is not cut off at once', () => {
    const maps: Record<string, SongMap | null> = { k1: map(60, 90) };
    const w = host(maps);
    w.g.setQueue(w.rows, 0, undefined, { fresh: true });
    w.run(100);
    w.g.setModes({ catchy: 'end' });
    w.run(3);
    expect(w.at()).toEqual({ song: 'k1', pos: 103 });
    w.g.setModes({ catchy: 'off' });
    w.g.request('seek', 50);
    w.g.setModes({ catchy: 'end' });
    expect(w.g.timeline().out).toBe(90);
    w.g.request('next'); // k2: nothing known
    expect(w.g.timeline()).toMatchObject({ pos: 0, out: undefined });
    w.run(130);
    maps.k2 = map(60, 90);
    w.run(3);
    expect(w.at().song).toBe('k2');
  });
  it('a jump lands where it was meant to, Repeat one plays the whole song, and a reload keeps the mode', () => {
    const w = host({ k1: map(60, 90), k2: map(80, 100) });
    w.g.setModes({ catchy: 'end' });
    w.g.setQueue(w.rows, 0, undefined, { fresh: true });
    w.g.request('seek', 0);
    expect(w.g.timeline().pos).toBe(0);
    w.g.setModes({ repeat: 'one' });
    expect(w.g.timeline().out).toBeUndefined();
    const again = createGovernor(w.deps);
    again.resume(JSON.parse(JSON.stringify(w.g.dump())));
    expect(again.modes()).toMatchObject({ catchy: 'end', repeat: 'one' });
  });
  it('a guest that may skip may change it, one that only listens may not; the request passes the schema', () => {
    expect(allows(new Set(['P2']), 'catchy')).toBe(true);
    expect(allows(new Set(['P1', 'P3']), 'catchy')).toBe(false);
    for (const leave of ['off', 'end', 8, 16, 32]) expect(SyncMsgSchema.safeParse({ t: 'ctl', v: 1, id: 1, op: 'catchy', leave }).success).toBe(true);
    expect(SyncMsgSchema.safeParse({ t: 'ctl', v: 1, id: 1, op: 'catchy', leave: 9 }).success).toBe(false);
  });
  it('the next song is fetched up to where it starts', () => {
    expect(headBytes(4_000_000, 200_000, 0, 1, 60)).toBeGreaterThan(headBytes(4_000_000, 200_000, 0) + 1_100_000);
  });
  it('a song only a guest has: its catchy part is asked for, also when it is found later', async () => {
    const a = { version: ANALYSIS_VERSION, trackKey: 'k9', durationSec: 180, analysedAt: 0, ms: 0, bpm: 120, bpmConf: 1, beats: [], downbeats: bars, downbeatConf: 1, curveHz: 4, energy: [], bass: [], sections: [], hook: null, drops: [], chorusEntry: null, entry: { time: 5, kind: 'drop', conf: 1 }, catchy: { all: [60], ends: { all: 90 } } } as SongAnalysis;
    const ends: Record<string, ReturnType<typeof createSongInfo>> = {};
    let found: ((x: SongAnalysis) => void) | null = null, forced: boolean | undefined;
    const mk = (me: string, other: string, has: boolean) => createSongInfo({
      ownersOf: () => (has ? [] : [other]), mine: () => (has ? ({ trackKey: 'k9' } as Track) : undefined), isMember: () => true,
      send: (m: InfoAsk | InfoAnswer, to) => (expect(LibSndSchema.safeParse(m).success).toBe(true), void ends[to].heard(m, me), true),
      analysis: async () => ({ ...a, catchy: undefined }), whenAnalysed: (_t, cb, must) => ((found = cb), (forced = must), () => {}), lyrics: async () => null,
    });
    ends.guest = mk('guest', 'host', true);
    ends.host = mk('host', 'guest', false);
    ends.host.fetch({ sid: 'song0009', key: 'k9' });
    await new Promise((r) => setTimeout(r, 5));
    expect(forced).toBe(true);
    found!(a);
    expect(catchyPart(sharedInfo.get('k9')!.a!)).toMatchObject({ downbeats: bars, entry: { time: 60, end: 90, kind: 'hook' } });
    sharedInfo.clear();
  });
});

describe('a guest’s list while the host imports', () => {
  afterEach(() => void vi.useRealTimers());
  const g = globalThis as unknown as { window?: unknown };
  g.window ??= globalThis;
  /** A guest whose host is this test. */
  async function guest() {
    const hs = new Map<string, ((d: unknown, f: unknown) => void)[]>(), asked: { ch: string; m: { t: string; id: number; from: number } }[] = [];
    const snap = { me: { memberId: 'g' }, status: { kind: 'in-room' }, room: { owner: 'host', members: { host: { id: 'host', name: 'Desk' }, g: { id: 'g', name: 'Pocket' } } }, online: new Set(['host', 'g']) };
    const room = { me: 'g', getSnapshot: () => snap, subscribe: () => () => {}, clock: () => null, channel: (name: string) => ({ send: (m: never) => (asked.push({ ch: name, m }), true), on: (h: never) => (hs.set(name, [...(hs.get(name) ?? []), h]), () => {}), close: () => {} }) };
    const lib = await attachSessionLibrary(room as unknown as PeerRoom, 'guest', null, () => {});
    const { LIB_CHANNELS } = await import('@/together/library/protocol');
    const down = (m: LibDown) => hs.get(LIB_CHANNELS.down)!.forEach((h) => h(m, { memberId: 'host', peerId: 'host', name: 'Desk', viaRelay: false }));
    const pages = () => asked.filter((x) => x.m.t === 'page').map((x) => x.m);
    const seen: number[] = [];
    const say = (m: LibDown) => (down(m), seen.push(lib.list().rows.length));
    const head = (rev: number, total: number): LibDown => ({ t: 'head', v: 1, rev, total, p10: true, songMax: null, waitingMax: null, shared: 0, waiting: 0 });
    const delta = (from: number, add: LibRow[], total: number): LibDown => ({ t: 'delta', v: 1, from, rev: from + 1, total, gone: [], upd: [], add });
    return { lib, say, pages, seen, head, delta };
  }
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  it('changes in the wrong order, and a change that is lost: the songs never go away', async () => {
    const w = await guest();
    w.say(w.head(10, 1));
    await wait(5);
    w.say({ t: 'rows', v: 1, id: w.pages()[0].id, rev: 10, from: 0, total: 1, rows: [row(1)] });
    await wait(5);
    w.seen.length = 0;
    w.say(w.head(12, 3)); // before the changes it counts
    w.say(w.delta(11, [row(3)], 3));
    w.say(w.delta(10, [row(2)], 2));
    expect(w.lib.list().rows.map((r) => r.key)).toEqual(['k1', 'k2', 'k3']);
    await wait(800);
    expect(w.pages()).toHaveLength(1); // nothing was missing: no second download
    w.say(w.delta(13, [row(4)], 5)); // 12 -> 13 never comes
    await wait(800);
    expect(w.pages()).toHaveLength(2);
    w.say(w.delta(14, [row(5)], 6)); // while the list is on its way
    expect(w.lib.list().rows).toHaveLength(3);
    w.say({ t: 'rows', v: 1, id: w.pages()[1].id, rev: 14, from: 0, total: 5, rows: [1, 2, 3, 6, 4].map(row) });
    await wait(5);
    expect(w.lib.list().rows.map((r) => r.key)).toEqual(['k1', 'k2', 'k3', 'k6', 'k4', 'k5']);
    expect(Math.min(...w.seen)).toBeGreaterThan(0);
    await w.lib.end();
  });
  it('a mix that really is emptied shows as empty', async () => {
    const w = await guest();
    w.say(w.head(10, 1));
    await wait(5);
    w.say({ t: 'rows', v: 1, id: w.pages()[0].id, rev: 10, from: 0, total: 1, rows: [row(1)] });
    await wait(5);
    w.say({ t: 'delta', v: 1, from: 10, rev: 11, total: 0, gone: ['k1'], upd: [], add: [] });
    expect(w.lib.list()).toMatchObject({ total: 0, rows: [] });
    await w.lib.end();
  });
});
