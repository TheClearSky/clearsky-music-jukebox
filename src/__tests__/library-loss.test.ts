import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PeerRoom } from '@theclearsky/easy-peer-room';
import type { SessionBytes } from '@/together/bytes/attach';
import { attachSessionLibrary, type LibraryOptions, type SessionLibrary } from '@/together/library/attach';
import { hostRules } from '@/together/hostRules';

import { sound } from '@/player/sound';
import { EPOCH_QUIET_MS, newEpoch, oldEpoch } from '@/together/library/sync';
import { z } from 'zod';
import { applyRows, emptyLibCache, SessionIndex } from '@/together/library/sessionIndex';
/**
 * The session library's messages when the network loses, delays or repeats them (ANALYSIS.md X8, X10-X19; the room is the
 * fake one of m13-life-room.test.ts, with a delay). Each case failed before 2026-12-22.
 */
type Folder = { id: string; access: string; handle: unknown };
const lib = vi.hoisted(() => ({ folders: [] as Folder[], subs: new Set<() => void>(), files: new Map<string, Map<string, File>>(), prompts: 0, grant: true }));
vi.mock('@/library/store', async (orig) => {
  const real = (await orig()) as typeof import('@/library/store');
  return {
    ...real,
    sessionFiles: lib.files,
    libraryStore: { get: () => ({ ...real.libraryStore.get(), ready: true, folders: lib.folders }), subscribe: (l: () => void) => (lib.subs.add(l), () => void lib.subs.delete(l)) },
    library: {
      ...real.library,
      async reconnect(id: string) {
        lib.prompts++;
        const f = lib.folders.find((x) => x.id === id);
        if (f && lib.grant) f.access = 'granted';
        return lib.grant;
      },
    },
  };
});

type Handler = (d: unknown, from: { memberId: string; peerId: string; name: string; viaRelay: boolean }) => void;
type Schema = { safeParse(d: unknown): { success: boolean; data?: unknown } };
class Net {
  rooms = new Map<string, Room>();
  members = new Set<string>();
  off = new Set<string>();
  /** Sees every message as it is sent. */
  onSend: ((from: string, d: { t?: string; state?: string }, channel: string, to: string | readonly string[] | undefined) => void) | null = null;
  /** How many copies of a message arrive (default 1; 2 = the relay hands it over twice, ANALYSIS.md D3). */
  copies: ((d: { t?: string }) => number) | null = null;
  /** How long a message takes (default 0): a later one can overtake it. */
  delay: ((d: { t?: string }, to: string) => number) | null = null;
  touch = () => this.rooms.forEach((r) => [...r.subs].forEach((l) => l()));
}
class Room {
  subs = new Set<() => void>();
  handlers = new Map<string, Set<Handler>>();
  status = 'in-room';
  constructor(public net: Net, public id: string) {
    net.rooms.set(id, this);
    net.members.add(id);
  }
  get me() {
    return this.id;
  }
  getSnapshot() {
    const ids = [...this.net.members];
    return { code: 'ROOM1', me: { memberId: this.id }, status: { kind: this.status }, room: { owner: 'host', members: Object.fromEntries(ids.map((id) => [id, { id, name: `Name ${id}` }])) }, online: new Set(ids.filter((x) => !this.net.off.has(x))) };
  }
  /** (No clock sync here: a guest's view of the host's time is unknown.) */
  clock() {
    return null;
  }
  subscribe(l: () => void) {
    this.subs.add(l);
    return () => void this.subs.delete(l);
  }
  channel(name: string, schema: Schema) {
    const hs = this.handlers.get(name) ?? new Set<Handler>();
    this.handlers.set(name, hs);
    return {
      name,
      send: (d: unknown, to?: string | readonly string[]) => {
        if (!schema.safeParse(d).success) throw new Error('schema');
        const raw = JSON.stringify(d);
        this.net.onSend?.(this.id, d as { t?: string }, name, to);
        const n = this.net.copies?.(d as { t?: string }) ?? 1;
        for (const t of to === undefined ? [...this.net.rooms.keys()].filter((k) => k !== this.id) : typeof to === 'string' ? [to] : [...to])
          for (let c = 0; c < n; c++) setTimeout(() => {
            if (this.net.off.has(t) || this.net.off.has(this.id)) return;
            const p = schema.safeParse(JSON.parse(raw));
            if (p.success) for (const h of this.net.rooms.get(t)?.handlers.get(name) ?? []) h(p.data, { memberId: this.id, peerId: this.id, name: this.id, viaRelay: false });
          }, this.net.delay?.(d as { t?: string }, t) ?? 0);
        return true;
      },
      on: (h: Handler) => (hs.add(h), () => void hs.delete(h)),
      close: () => hs.clear(),
    };
  }
}
const store = () => {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
type St = ReturnType<typeof store>;
const g = globalThis as unknown as Record<string, unknown>;
g.window ??= globalThis;
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
/** Until it holds (a busy PC needs longer than `wait`); the `expect` after it says what is wrong when it never does. */
const until = async (ok: () => boolean, ms = 3000) => { for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await wait(15); };

/** The byte side, as far as the library uses it. */
function fakeBytes() {
  const offered = new Map<string, Blob>();
  let own: Parameters<SessionBytes['onOwn']>[0] = null;
  let released = 0;
  const b = {
    offered,
    offerWith: (blob: Blob, m: { sid: string }) => void offered.set(m.sid, blob),
    withdraw: (sid: string) => void offered.delete(sid),
    onOwn: (h: typeof own) => void (own = h),
    release: () => void released++,
    route: () => {},
    held: () => ({ ahead: 0, toEnd: false }),
    hub: { channelOf: () => null, peerList: () => [] },
  };
  return { b: b as unknown as SessionBytes, offered, serve: (sid: string) => own?.serve(sid), bad: (sid: string, why: 'read' | 'changed') => own?.bad(sid, why), released: () => released };
}
let clock = 0;
let open: SessionLibrary[] = [];
async function dev(net: Net, id: string, st: St, o: LibraryOptions = {}) {
  g.sessionStorage = st;
  net.rooms.get(id)?.handlers.clear();
  const room = new Room(net, id);
  const bytes = fakeBytes();
  const x = await attachSessionLibrary(room as unknown as PeerRoom, id === 'host' ? 'host' : 'guest', bytes.b, () => {}, { now: () => clock, ...o });
  open.push(x);
  net.touch();
  await wait(30);
  return { room, x, bytes, st };
}
const fileOf = (title: string, seed: number, mod = 1000, size = 3000) => {
  const f = new File([new Uint8Array(size).map((_, i) => (i * seed) & 255)], `${title}.opus`, { type: 'audio/ogg', lastModified: mod });
  const m = lib.files.get('folder-1') ?? new Map<string, File>();
  m.set(`${title}.opus`, f);
  lib.files.set('folder-1', m);
  return f;
};
const share = (title: string, seed: number, album = 'x') => ({ blob: fileOf(title, seed), title, artist: 'Kestrel Vane', album, ms: 200_000, name: `${title}.opus`, ref: { folderId: 'folder-1', fileKey: `${title}.opus` } });
const list = (x: SessionLibrary) => x.list().rows.map((r) => [r.title, ...r.src.map((s) => `${s.owner}${s.away ? `(${s.away})` : ''}`)].join(' '));

beforeEach(() => {
  clock = 1_000_000;
  open = [];
  lib.files.clear();
  lib.folders = [];
  lib.prompts = 0;
  lib.grant = true;
  hostRules.setPreset('dj');
});
afterEach(async () => {
  for (const x of open) await x.end();
  delete g.sessionStorage;
});

/** What a member does while `t` messages (that match) are lost, `times` of them. */
function lose(net: Net, match: (d: Record<string, unknown>) => boolean, times = 1) {
  let left = times;
  let lost = 0;
  net.copies = (d) => (left > 0 && match(d as Record<string, unknown>) ? (left--, lost++, 0) : 1);
  return () => lost;
}
async function two(net: Net) {
  const h = await dev(net, 'host', store());
  const a = await dev(net, 'ga', store());
  const b = await dev(net, 'gb', store());
  return { h, a, b };
}
const titles = (x: SessionLibrary) => x.list().rows.map((r) => r.title);

describe('session library messages lost or late on the way (ANALYSIS.md, 2026-12-22)', () => {
  it('X8: a song taken back goes for everyone, also when the message is lost', async () => {
    const net = new Net();
    const { h, a, b } = await two(net);
    await a.x.share([share('Tin Harbour', 3), share('Salt Wire', 5)]);
    await until(() => b.x.list().rows.length === 2);
    const lost = lose(net, (d) => d.t === 'unshare');
    await a.x.unshare([a.x.shared().get(a.x.list().rows[0].key)!]);
    await until(() => h.x.list().rows.length === 1 && b.x.list().rows.length === 1, 4000);
    expect(lost()).toBe(1);
    expect([titles(h.x), titles(b.x)]).toEqual([['Salt Wire'], ['Salt Wire']]);
  }, 20_000);
  it('X8: the same when every copy was lost: the list and the member agree again', async () => {
    const net = new Net();
    const { h, a } = await two(net);
    await a.x.share([share('Tin Harbour', 3), share('Salt Wire', 5)]);
    await until(() => a.x.list().rows.length === 2);
    lose(net, (d) => d.t === 'unshare', 4); // (10 s of them)
    await a.x.unshare([a.x.shared().get(a.x.list().rows[0].key)!]);
    clock += 20_000;
    h.x.setShareRule({});
    await until(() => h.x.list().rows.length === 1, 4000);
    expect(titles(h.x)).toEqual(['Salt Wire']);
  }, 25_000);
  it('X12: "waits for a tap" that arrives after "here" does not mark the song', async () => {
    const net = new Net();
    const { h, a } = await two(net);
    lib.folders = [{ id: 'folder-1', access: 'granted', handle: null }];
    await a.x.share([share('Tin Harbour', 3)]);
    const sid = h.x.list().rows[0].src[0].sid;
    const up = a.room.channel('jb.lib.up', { safeParse: (d) => ({ success: true, data: d }) });
    up.send({ t: 'src', v: 1, id: 901, n: 2_000_001, state: 'here', sids: [sid] }, 'host');
    await wait(30);
    up.send({ t: 'src', v: 1, id: 900, n: 2_000_000, state: 'tap', sids: [sid] }, 'host');
    await wait(120);
    expect(list(h.x)).toEqual(['Tin Harbour ga']);
  });
  it('X13: a song shared while "replace the mix" was on its way stays; the message is sent until it arrives', async () => {
    const net = new Net();
    const { h, a, b } = await two(net);
    hostRules.setPower('P9', true);
    h.x.setShareRule({ p10: true });
    await h.x.share([share('Tin Harbour', 3)]);
    await a.x.share([share('Salt Wire', 5)]);
    await until(() => a.x.list().rows.length === 2);
    net.delay = (d) => (d.t === 'only' ? 300 : 0);
    a.x.only([...a.x.shared().values()]);
    await b.x.share([share('Low Orbit', 7)]);
    await until(() => h.x.list().rows.length === 2 && !titles(h.x).includes('Tin Harbour'), 2000);
    expect(titles(h.x)).toEqual(['Salt Wire', 'Low Orbit']);
    net.delay = null;
    await until(() => a.x.list().rows.length === 2);
    const lost = lose(net, (d) => d.t === 'only');
    a.x.only([...a.x.shared().values()]);
    await until(() => h.x.list().rows.length === 1, 4000);
    expect([lost(), titles(h.x)]).toEqual([1, ['Salt Wire']]);
  }, 20_000);
  it('X14: "you may add songs" lost, or overtaken by the older word: the member still learns it', async () => {
    const net = new Net();
    const { h, a } = await two(net);
    h.x.setShareRule({ p10: false });
    await until(() => !a.x.may('P10'));
    lose(net, (d) => d.t === 'head' && d.p10 === true, 2);
    h.x.setShareRule({ p10: true });
    await wait(80);
    expect(a.x.may('P10')).toBe(false); // (lost)
    clock += 13_000;
    await until(() => a.x.may('P10'));
    expect(a.x.may('P10')).toBe(true);
    // off, then on: the first one arrives last
    net.copies = null;
    net.delay = (d) => (d.t === 'head' && (d as { p10?: boolean }).p10 === false ? 200 : 0);
    h.x.setShareRule({ p10: false });
    h.x.setShareRule({ p10: true });
    await wait(300);
    expect(a.x.may('P10')).toBe(true);
  }, 15_000);
  it('X17: a song put out by "replace the mix" does not come back when its owner was not told', async () => {
    const net = new Net();
    const { h, a } = await two(net);
    await h.x.share([share('Tin Harbour', 3)]);
    await a.x.share([share('Low Orbit', 7)]);
    await until(() => a.x.list().rows.length === 2);
    const lost = lose(net, (d) => d.t === 'out', 99);
    clock += 60_000;
    h.x.only([...h.x.shared().values()]);
    await wait(1500);
    clock += 60_000;
    h.x.setShareRule({});
    await until(() => a.bytes.offered.size === 0, 4000);
    expect(lost()).toBe(1);
    expect(titles(h.x)).toEqual(['Tin Harbour']);
    expect(a.bytes.offered.size).toBe(0);
  }, 15_000);
  it('X19: an allowed sound edit whose message to the owner is lost is sent again; the editor hears "ok" only then', async () => {
    const net = new Net();
    const { h, a, b } = await two(net);
    await a.x.share([share('Tin Harbour', 3)]);
    h.x.setSoundRule({ p11: true });
    await until(() => b.x.may('P11'));
    const before = sound.get();
    let applied = 0;
    const off = sound.subscribe(() => void applied++);
    const lost = lose(net, (d) => d.t === 'set' && d.ref === a.x.mySound().ref);
    const r = await b.x.editSound('ga', a.x.mySound().ref, { ...before, speed: 0.8 });
    off();
    expect([lost(), r.ok, sound.get().speed]).toEqual([1, true, 0.8]);
    expect(applied).toBe(1);
    sound.set(before);
  }, 15_000);
  it('X11: two sound edits that arrive the wrong way round: the last one stays', async () => {
    const net = new Net();
    const { h, a, b } = await two(net);
    await a.x.share([share('Tin Harbour', 3)]);
    h.x.setSoundRule({ p11: true });
    await until(() => b.x.may('P11'));
    const before = sound.get();
    let first = true;
    net.delay = (d) => (d.t === 'sndset' && first ? ((first = false), 200) : 0);
    const ref = a.x.mySound().ref;
    const [x, y] = await Promise.all([b.x.editSound('ga', ref, { ...before, speed: 0.7 }), b.x.editSound('ga', ref, { ...before, speed: 0.9 })]);
    expect([x.ok, y.ok, sound.get().speed]).toEqual([true, true, 0.9]);
    sound.set(before);
  }, 15_000);
});

/** (timeline.ts `epochStr`) */
const TimelineMsg = z.string().regex(/^[A-Za-z0-9_-]{4,40}$/);

describe('the host’s earlier page (X21), an older sound answer (X18)', () => {
  it('X21: a late timeline of the earlier page is left out while the new page is heard; else any epoch counts', () => {
    const [e1, e2] = [newEpoch(1_766_000_000_000), newEpoch(1_766_000_004_000)];
    expect(e1 < e2).toBe(true);
    expect(TimelineMsg.safeParse(e2).success).toBe(true);
    expect(oldEpoch(e1, e2, 400)).toBe(true);
    expect(oldEpoch(e2, e1, 400)).toBe(false); // (the new page takes over at once)
    expect(oldEpoch(e1, e2, EPOCH_QUIET_MS)).toBe(false); // (a clock that went back can not stop the music for good)
  });
  it('X18: two answers about a member’s sound the wrong way round: the newer one is kept', async () => {
    const net = new Net();
    const { h, a } = await two(net);
    await a.x.share([share('Tin Harbour', 3)]);
    const raw = a.room.channel('jb.lib.snd', { safeParse: (d) => ({ success: true, data: d }) });
    const say = (ver: number, speed: number) => raw.send({ t: 'set', v: 1, ref: 'snd-now', ver, sound: { ...sound.get(), speed } }, 'host');
    say(5_000_000, 0.9);
    await wait(30);
    say(4_000_000, 0.7);
    await wait(30);
    expect(await h.x.soundOf('ga', 'snd-now')).toMatchObject({ ver: 5_000_000, sound: { speed: 0.9 } });
  });
});

describe('numbers that only rise (X10, X15, X16)', () => {
  const H = 'a'.repeat(64);
  const row = (sid: string, title: string) => ({ sid, title, artist: 'Kestrel Vane', ms: 200_000, size: 10, mime: 'audio/ogg', hash: H, snd: { ref: 'snd-one1', ver: 4 } });
  it('X10: an older sound version that arrives late changes nothing', () => {
    const ix = new SessionIndex();
    ix.share('m1', [row('sid1', 'Tin Harbour')]);
    expect([ix.setSound('m1', 'snd-one1', 6), ix.setSound('m1', 'snd-one1', 5)]).toEqual([1, 0]);
    expect(ix.rows()[0].src[0].snd.ver).toBe(6);
  });
  it('X16: a late answer with an older list does not replace the newer one', () => {
    const c = applyRows(emptyLibCache(), { rev: 4, from: 0, total: 0, rows: [] })!;
    expect(applyRows(c, { rev: 3, from: 0, total: 0, rows: [] })?.rev ?? c.rev).toBe(4);
  });
  it('X15: a host killed before it saved never uses a revision its guests already have', async () => {
    const net = new Net();
    const st = store();
    const h = await dev(net, 'host', st);
    const a = await dev(net, 'ga', store());
    await h.x.share([share('Tin Harbour', 3)]);
    h.x.saveNow();
    const crash = store();
    st.m.forEach((v, k) => crash.m.set(k, v)); // (what the disk had)
    await h.x.share([share('Salt Wire', 5)]);
    await until(() => a.x.list().rows.length === 2);
    h.room.handlers.clear();
    h.room.subs.clear();
    clock += 2000;
    const h2 = await dev(net, 'host', crash, { resume: 'ROOM1' });
    await until(() => a.x.list().rows.length === h2.x.list().rows.length, 4000);
    expect(titles(a.x)).toEqual(titles(h2.x));
  }, 15_000);
});
