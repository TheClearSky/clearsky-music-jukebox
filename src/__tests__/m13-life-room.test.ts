import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PeerRoom } from '@theclearsky/easy-peer-room';
import type { SessionBytes } from '@/together/bytes/attach';
import { ByteServer } from '@/together/bytes/server';
import { manifestFor } from '@/together/bytes/blocks';
import { attachSessionLibrary, type LibraryOptions, type SessionLibrary } from '@/together/library/attach';
import { KNOBS_KEY } from '@/together/bytes/flag';
import { PERSIST_KEYS } from '@/together/library/persist';
import { sessionNotes } from '@/together/sessionNotes';
import { hostEvents, hostRules } from '@/together/hostRules';

/**
 * M13 WP-G on a fake room (made-up songs): the host's list when a member drops, returns, leaves or is removed; reloads of the
 * host and of a guest; a folder that needs its permission again (F8); a file that changed (F7). Each device has its own
 * storage; the grace period runs on a clock the tests move.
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
  /** No device has a link of its own. */
  relayOnly = false;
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
  /** The ways to a member: a link of its own, or only the relays. */
  routeTo(id: string) {
    return this.net.relayOnly ? [`bus:${id}`] : [`link:${id}`, `bus:${id}`];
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
          }, 0);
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
  /** Songs this device holds whole (sid -> served as). */
  const whole = new Set<string>();
  const b = {
    offered,
    offerWith: (blob: Blob, m: { sid: string }) => void offered.set(m.sid, blob),
    withdraw: (sid: string) => void offered.delete(sid),
    onOwn: (h: typeof own) => void (own = h),
    release: () => void released++,
    route: () => {},
    held: () => ({ ahead: 0, toEnd: false }),
    hub: {
      channelOf: () => null,
      peerList: () => [],
      keep: (sid: string) => whole.has(sid),
      fetcher: { stats: (sid: string) => (whole.has(sid) ? { complete: true, failed: null, lost: false, full: false } : null), headHere: (sid: string) => (whole.has(sid) ? Infinity : 0), ahead: () => {} },
    },
  };
  return { b: b as unknown as SessionBytes, offered, whole, serve: (sid: string) => own?.serve(sid), bad: (sid: string, why: 'read' | 'changed') => own?.bad(sid, why), released: () => released };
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
/** The page goes away without a goodbye: what it had in memory is lost, its storage stays. */
function vanish(d: Awaited<ReturnType<typeof dev>>) {
  d.x.saveNow();
  const copy = new Map(d.st.m);
  d.room.handlers.clear();
  d.room.subs.clear();
  const st = store();
  copy.forEach((v, k) => st.m.set(k, v));
  return st;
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

describe('M13 WP-G rule 1 on the host', () => {
  it('a dropped member: its songs stay, marked away, for 30 s; back inside = available; after it they stay listed; its return brings them back', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    const b = await dev(net, 'gb', store());
    await a.x.share([share('Tin Harbour', 3)]);
    await b.x.share([share('Salt Wire', 5)]);
    await wait();
    const sid = h.x.list().rows[0].src[0].sid;
    net.off.add('ga');
    net.touch();
    await wait();
    expect(list(h.x)).toEqual(['Tin Harbour ga(drop)', 'Salt Wire gb']);
    expect(list(b.x)).toEqual(list(h.x)); // every member sees it
    clock += 29_000;
    net.off.delete('ga');
    net.touch();
    await wait();
    expect(list(h.x)).toEqual(['Tin Harbour ga', 'Salt Wire gb']);
    expect(h.x.list().rows[0].src[0].sid).toBe(sid); // the same source: a queued song still points at it
    net.off.add('ga');
    net.touch();
    clock += 30_000;
    net.touch();
    await wait();
    expect(list(h.x)).toEqual(['Tin Harbour ga(drop)', 'Salt Wire gb']);
    clock += 60_000;
    net.off.delete('ga');
    net.touch();
    h.x.setShareRule({}); // (a head goes out)
    await wait(1500);
    expect(list(h.x).sort()).toEqual(['Salt Wire gb', 'Tin Harbour ga']);
  });
  it('a member that leaves (or is removed): its songs stay, marked, with its name; "Remove unavailable" takes them out', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    await a.x.share([share('Tin Harbour', 3)]);
    await h.x.share([share('Salt Wire', 5)]);
    await wait();
    net.members.delete('ga');
    net.touch();
    await wait();
    expect(list(h.x)).toEqual(['Tin Harbour ga(left)', 'Salt Wire host']);
    expect(await h.x.tidy()).toBe(1);
    expect(list(h.x)).toEqual(['Salt Wire host']);
    // The removed device: everything it has from the session goes.
    expect(a.bytes.offered.size).toBe(1);
    a.x.saveNow();
    expect(a.st.m.has(PERSIST_KEYS.mine)).toBe(true);
    a.room.status = 'kicked';
    net.touch();
    await wait();
    expect(list(a.x)).toEqual([]);
    expect(a.st.m.size).toBe(0);
  });
});

describe('a member leaves: what the host holds of its songs still plays', () => {
  it('for every device; "Remove unavailable" leaves it in; the same file shared by another replaces it', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    const b = await dev(net, 'gb', store());
    const [sid, other] = (await a.x.share([share('Tin Harbour', 3), share('Salt Wire', 5)])).took;
    await wait();
    h.bytes.whole.add(sid);
    net.members.delete('ga');
    net.touch();
    await wait();
    net.touch();
    await wait();
    const src = (x: SessionLibrary, s: string) => x.list().rows.flatMap((r) => r.src).find((q) => q.sid === s);
    for (const x of [h.x, b.x]) {
      expect(src(x, sid)).toMatchObject({ away: 'left', was: 'Name ga', held: { owner: 'host', share: 1 } });
      expect(src(x, other)?.held).toBeUndefined();
      expect(x.nameOf('ga')).toBe('Name ga');
    }
    expect(await h.x.tidy()).toBe(1);
    await wait();
    expect(list(b.x)).toEqual(['Tin Harbour ga(left)']);
    await b.x.share([share('Tin Harbour', 3)]);
    await wait();
    expect(list(h.x)).toEqual(['Tin Harbour gb']);
  });
});

describe('M13 WP-G: a member with the same file plays its own copy', () => {
  it('by the whole-file hash; not for another file', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    const b = await dev(net, 'gb', store());
    const [mineA, other] = (await a.x.share([share('Tin Harbour', 3), share('Salt Wire', 5)])).took;
    await b.x.share([share('Tin Harbour', 3)]);
    await wait();
    await b.x.loadAll();
    expect(b.x.ownBlob(mineA)?.size).toBe(3000);
    expect(b.x.ownBlob(other)).toBeNull();
    expect(h.x.ownBlob(mineA)).toBeNull();
    // right after a reload the list is not here yet: the timeline's hash is enough
    const hash = h.x.list().rows.find((r) => r.title === 'Tin Harbour')!.src[0].hash;
    const b2 = await dev(net, 'gb', vanish(b), { resume: 'ROOM1' });
    await wait();
    expect(b2.x.ownBlob('song-x-unknown', hash)?.size).toBe(3000);
  });
});

describe('M13 WP-G rules 3 and 4: reloads', () => {
  it('the host reloads: the list (and who is away) is back at once, its own files are read again, the guests mirror it; end wipes it', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    await a.x.share([share('Tin Harbour', 3)]);
    await h.x.share([share('Glass Ferry', 7)]);
    await wait();
    const sids = h.x.list().rows.map((r) => r.src[0].sid);
    const st = vanish(h);
    const h2 = await dev(net, 'host', st, { resume: 'ROOM1' });
    expect(h2.x.list().rows.map((r) => r.src[0].sid)).toEqual(sids);
    await wait();
    expect([...h2.bytes.offered.keys()]).toEqual([sids[1]]);
    expect(h2.bytes.released()).toBe(1);
    expect(list(a.x)).toEqual(['Tin Harbour ga', 'Glass Ferry host']);
    await h2.x.end();
    expect(st.m.size).toBe(0);
  });
  it('another room, or a fresh start: nothing comes back and the old data goes', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    await h.x.share([share('Glass Ferry', 7)]);
    const st = vanish(h);
    expect(st.m.size).toBeGreaterThan(0);
    const h2 = await dev(net, 'host', st);
    expect(list(h2.x)).toEqual([]);
    expect(st.m.size).toBe(0);
  });
  it('a guest reloads: the same sids are offered again and the host is told; after the grace period it shares them again', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    const got = await a.x.share([share('Tin Harbour', 3)]);
    const st = vanish(a);
    const a2 = await dev(net, 'ga', st, { resume: 'ROOM1' });
    await wait();
    expect([...a2.bytes.offered.keys()]).toEqual(got.took);
    expect(list(h.x)).toEqual(['Tin Harbour ga']);
    const st2 = vanish(a2);
    net.off.add('ga');
    net.touch();
    clock += 31_000;
    net.touch();
    await wait();
    expect(list(h.x)).toEqual(['Tin Harbour ga(drop)']);
    net.off.delete('ga');
    await dev(net, 'ga', st2, { resume: 'ROOM1' });
    await wait(150);
    expect(list(h.x)).toEqual(['Tin Harbour ga']);
  });
});

describe('a guest comes back without the file it shared (a phone closes the page and its opened files are lost)', () => {
  const play = async (o: { back: (d: Awaited<ReturnType<typeof dev>>) => St }) => {
    const net = new Net();
    let tl: { phase: string; via?: { sid: string; owner: string } } | null = null;
    net.onSend = (from, d) => void (from === 'host' && d.t === 'tl' && (tl = d as unknown as typeof tl));
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    const [sid] = (await a.x.share([share('Tin Harbour', 3)])).took;
    await wait();
    h.x.play.play([sid]);
    await until(() => tl?.phase === 'gate' || tl?.phase === 'play');
    h.bytes.whole.add(sid);
    const st = o.back(a);
    net.off.add('ga');
    net.touch();
    await wait();
    lib.files.clear();
    net.off.delete('ga');
    const a2 = await dev(net, 'ga', st, { resume: 'ROOM1' });
    clock += 2000;
    await wait(700);
    clock += 2000;
    await until(() => !!tl?.via);
    return { net, h, a2, sid, tl: () => tl };
  };
  it('its storage was lost too: the host serves the song it holds, to that guest as well', async () => {
    const r = await play({ back: (d) => (vanish(d), store()) });
    expect(list(r.h.x)).toEqual(['Tin Harbour ga(left)']);
    expect(r.tl()?.via).toMatchObject({ owner: 'host' });
  });
  it('only the file was lost: the same', async () => {
    const r = await play({ back: vanish });
    expect(list(r.h.x)).toEqual(['Tin Harbour ga(left)']);
    expect(r.tl()?.via).toMatchObject({ owner: 'host' });
  });
});

describe('M13 WP-G rule 5 (F8): the folder needs its permission again', () => {
  it('a state and a tap: no prompt without it; after it the songs are shared again', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    const it1 = share('Tin Harbour', 3);
    await a.x.share([it1]);
    const st = vanish(a);
    const files = new Map(lib.files.get('folder-1'));
    lib.files.clear(); // after the reload only the folder's handle is left
    const folder: Folder = {
      id: 'folder-1',
      access: 'prompt',
      handle: { queryPermission: async () => (folder.access === 'granted' ? 'granted' : 'prompt'), requestPermission: async () => { throw new Error('prompted without a tap'); }, getFileHandle: async (n: string) => ({ getFile: async () => files.get(n)! }) },
    };
    lib.folders = [folder];
    const a2 = await dev(net, 'ga', st, { resume: 'ROOM1' });
    await wait();
    expect(a2.x.waitingForTap()).toBe(1);
    expect(sessionNotes.get().keep).toEqual({ songs: 1, busy: false });
    expect(lib.prompts).toBe(0);
    expect(list(h.x)).toEqual(['Tin Harbour ga(tap)']);
    clock += 120_000; // it is here, only waiting: it is not pruned
    net.touch();
    await wait();
    expect(list(h.x)).toEqual(['Tin Harbour ga(tap)']);
    lib.grant = false;
    await a2.x.keepSharing(); // the user says no
    expect(a2.x.waitingForTap()).toBe(1);
    lib.grant = true;
    const p = a2.x.keepSharing();
    expect(lib.prompts).toBe(2); // asked inside the tap itself, nothing awaited before
    await p;
    await wait();
    expect(sessionNotes.get().keep).toBeNull();
    expect(a2.bytes.offered.size).toBe(1);
    expect(list(h.x)).toEqual(['Tin Harbour ga']);
  });
});

describe('M13 WP-G rule 8 (F7): the file changed since it was shared', () => {
  it('another time or size: found when someone asks for it; out of the list, the host is told; an unchanged one stays', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    const got = await a.x.share([share('Tin Harbour', 3), share('Salt Wire', 5)]);
    clock += 6000;
    for (const sid of got.took) a.bytes.serve(sid);
    await until(() => list(h.x).length === 2);
    expect(list(h.x)).toHaveLength(2);
    fileOf('Tin Harbour', 3, 2000);
    clock += 6000;
    for (const sid of got.took) a.bytes.serve(sid);
    await until(() => list(h.x).length === 1);
    expect(list(h.x)).toEqual(['Salt Wire ga']);
    expect([...a.bytes.offered.keys()]).toEqual([got.took[1]]);
    expect(hostEvents.get()?.text).toBe('“Tin Harbour” changed on Name ga’s device: taken out of the session');
    a.bytes.bad(got.took[1], 'changed'); // same size and time, other bytes: the block hash found it
    await until(() => !list(h.x).length);
    expect(list(h.x)).toEqual([]);
  });
  it('a second song changes while the first is being told: the host hears of it too, with no other event in the room', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    const got = await a.x.share([share('Tin Harbour', 3), share('Salt Wire', 5), share('Dry Lantern', 7)]);
    await until(() => list(h.x).length === 3);
    net.onSend = (from, d) => {
      if (from !== 'ga' || d.t !== 'src' || d.state !== 'here') return;
      net.onSend = null;
      a.bytes.bad(got.took[1], 'changed');
    };
    a.bytes.bad(got.took[0], 'changed');
    await until(() => list(h.x).length === 1, 400); // (a timer would tell it too, a second later)
    expect(net.onSend).toBeNull();
    expect(list(h.x)).toEqual(['Dry Lantern ga']);
  });
  it('a block that does not match its hash is never sent, and is reported', async () => {
    const before = new Uint8Array(300_000).map((_, i) => i & 255);
    const m = await manifestFor('song-chg', new Blob([before]), 'audio/ogg');
    const bad: string[] = [];
    const s = new ByteServer({ verifyOwn: true, onBad: (sid, why) => void bad.push(`${sid} ${why}`) });
    const after = before.slice();
    after[10] ^= 255;
    s.offerWith(new Blob([after]), m);
    const text: string[] = [];
    let bin = 0;
    const ch = { label: 'x', readyState: 'open', bufferedAmount: 0, bufferedAmountLowThreshold: 0, binaryType: 'arraybuffer', send: (d: unknown) => void (typeof d === 'string' ? text.push(d) : bin++), addEventListener() {}, removeEventListener() {}, close() {} };
    s.attach('p1', ch as never);
    s.handle('p1', { t: 'get', v: 1, req: 1, sid: 'song-chg', start: 0, end: 300_000, prio: 0 });
    await wait();
    expect(bad).toEqual(['song-chg changed']);
    expect(bin).toBe(0);
    expect(text.some((t) => t.includes('read-failed'))).toBe(true);
  });
  it('a reloaded owner: requests wait for its files instead of failing', async () => {
    const data = new Blob([new Uint8Array(5000)]);
    const m = await manifestFor('song-hld', data, 'audio/ogg');
    const s = new ByteServer({});
    const text: string[] = [];
    const ch = { label: 'x', readyState: 'open', bufferedAmount: 0, bufferedAmountLowThreshold: 0, binaryType: 'arraybuffer', send: (d: unknown) => void (typeof d === 'string' && text.push(d)), addEventListener() {}, removeEventListener() {}, close() {} };
    s.attach('p1', ch as never);
    s.hold();
    s.handle('p1', { t: 'meta', v: 1, sid: 'song-hld' });
    s.handle('p1', { t: 'meta', v: 1, sid: 'song-none' });
    await wait(10);
    expect(text).toEqual([]);
    s.offerWith(data, m);
    s.release();
    await wait(10);
    expect(text.map((t) => (JSON.parse(t) as { t: string }).t).sort()).toEqual(['err', 'manifest']);
  });
});

describe('M13 WP-G (Q4): a host that never comes back', () => {
  it('the guest keeps waiting through a reload, then ends for itself', async () => {
    const net = new Net();
    await dev(net, 'host', store());
    let gone = 0;
    await dev(net, 'ga', store(), { onHostGone: () => void gone++ });
    net.off.add('host');
    await wait(1100);
    clock += 599_000;
    await wait(1100);
    expect(gone).toBe(0);
    clock += 2000;
    await wait(1100);
    expect(gone).toBe(1);
  }, 10_000);
});

describe('"Replace the remote mix" (2026-12-21)', () => {
  it('the host: only the new list is left, whoever shared the rest, and nobody shares it again by itself', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    await h.x.share([share('Tin Harbour', 3), share('Salt Wire', 5)]);
    await a.x.share([share('Low Orbit', 7), share('Salt Wire', 5)]);
    await until(() => a.x.list().rows.length === 3);
    h.x.only([h.x.shared().get(h.x.list().rows.find((r) => r.title === 'Salt Wire')!.key)!]);
    await until(() => a.x.list().rows.length === 1);
    expect(list(h.x)).toEqual(['Salt Wire host ga']);
    expect(list(a.x)).toEqual(['Salt Wire host ga']);
    expect([h.bytes.offered.size, a.bytes.offered.size]).toEqual([1, 1]);
    clock += 60_000;
    h.x.setShareRule({}); // (a head goes out: the guest must not read it as "share them again")
    await wait(1500);
    expect(list(h.x)).toEqual(['Salt Wire host ga']);
  });
  it('a guest without the "Clear" power: the others’ songs stay; with it they go', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    await h.x.share([share('Tin Harbour', 3)]);
    await a.x.share([share('Low Orbit', 7)]);
    await until(() => a.x.list().rows.length === 2);
    const keep = [...a.x.shared().values()];
    for (const p of ['P9'] as const) hostRules.setPower(p, false);
    a.x.only(keep);
    await wait(150);
    expect(h.x.list().rows).toHaveLength(2);
    hostRules.setPower('P9', true);
    a.x.only(keep);
    await until(() => h.x.list().rows.length === 1);
    expect(list(h.x)).toEqual(['Low Orbit ga']);
    expect(h.bytes.offered.size).toBe(0);
  });
});

describe('a guest press reaches the host once (ANALYSIS.md X1 / X22, 2026-12-21)', () => {
  async function playing(net: Net) {
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    await h.x.share([share('Tin Harbour', 3), share('Salt Wire', 5), share('Low Orbit', 7), share('Glass Ferry', 9)]);
    await until(() => a.x.list().rows.length === 4);
    const sids = h.x.list().rows.map((r) => r.src[0].sid);
    await h.x.play.play(sids, 0);
    await until(() => h.x.nowNext().now === sids[0]);
    expect(h.x.nowNext().now).toBe(sids[0]);
    return { h, a, sids };
  }
  it('the relay hands one "next" over twice: one skip, not two', async () => {
    const net = new Net();
    const { h, a, sids } = await playing(net);
    net.copies = (d) => (d.t === 'ctl' ? 2 : 1);
    a.x.request('next');
    await until(() => h.x.nowNext().now !== sids[0]);
    await wait(150);
    expect(h.x.nowNext().now).toBe(sids[1]);
  });
  it('the host reloads and the relay replays the "next" it already applied (the last 10 s): still one skip', async () => {
    const net = new Net();
    const { h, a, sids } = await playing(net);
    let press: { d: unknown; channel: string } | null = null;
    net.onSend = (_from, d, channel) => void (d.t === 'ctl' && (press = { d, channel }));
    a.x.request('next');
    await until(() => h.x.nowNext().now === sids[1]);
    const st = vanish(h);
    const h2 = await dev(net, 'host', st, { resume: 'ROOM1' });
    await until(() => h2.x.nowNext().now === sids[1]);
    expect(h2.x.nowNext().now).toBe(sids[1]);
    expect(press).not.toBeNull();
    const { d, channel } = press!;
    a.room.channel(channel, { safeParse: (x: unknown) => ({ success: true, data: x }) }).send(d, 'host');
    await wait(200);
    expect(h2.x.nowNext().now).toBe(sids[1]);
  });
  it('pause, then play, handed over the other way round: it plays (the newer press wins)', async () => {
    const net = new Net();
    const { h, a } = await playing(net);
    expect(h.x.line()?.playing).toBe(true); // (control: it plays before the presses)
    const held: { d: unknown; channel: string }[] = [];
    net.onSend = (_from, d, channel) => void (d.t === 'ctl' && held.push({ d, channel }));
    net.copies = (d) => (d.t === 'ctl' ? 0 : 1); // (held back, then handed over swapped)
    a.x.request('pause');
    a.x.request('play');
    await wait(50);
    net.copies = null;
    expect(held.map((x) => (x.d as { op: string }).op)).toEqual(['pause', 'play']);
    for (const x of [...held].reverse()) a.room.channel(x.channel, { safeParse: (v: unknown) => ({ success: true, data: v }) }).send(x.d, 'host');
    await wait(200);
    expect(h.x.line()?.playing).toBe(true);
  });
});

describe('"search my library": a no stays a no, whatever order the answers arrive in (ANALYSIS.md X9, 2026-12-21)', () => {
  it('yes, then no, handed over the other way round: the searched device still refuses, and the host learns it', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    const m = await dev(net, 'gm', store());
    const asked = a.x.wantWhole('gm', true);
    await until(() => m.x.wholeRequests().length === 1);
    const held: { d: unknown; channel: string }[] = [];
    net.onSend = (_from, d, channel) => void ((d as { t?: string }).t === 'wans' && held.push({ d, channel }));
    net.copies = (d) => (d.t === 'wans' ? 0 : 1);
    m.x.answerWhole('ga', true);
    m.x.answerWhole('ga', false); // (the member changed its mind)
    net.copies = null;
    expect(held.map((x) => (x.d as { ok: boolean }).ok)).toEqual([true, false]);
    for (const x of [...held].reverse()) m.room.channel(x.channel, { safeParse: (v: unknown) => ({ success: true, data: v }) }).send(x.d, 'host');
    await asked;
    await wait(100);
    const found = await a.x.find('harbour', 'whole', 'gm');
    expect(found?.err).toBe('denied');
    expect(found?.songs ?? []).toEqual([]);
    await until(() => a.x.wholeState('gm') === 'denied');
    expect(a.x.wholeState('gm')).toBe('denied');
    void h;
  });
});

/**
 * The smallest set of situations that shows every fault these behaviours can have (2026-12-21: "prove it using lean or
 * something then add to tests"): proofs/Proofs/Scenarios.lean proves that these 54 are enough and that fewer are not.
 * Each digit: R the device it happens to (host, guest) · S its side afterwards (local, remote) · W who has the song (host,
 * guest, both) · P idle, playing, paused · E nothing, reload, reconnect, leave, switch side · A everything, listen only, DJ.
 */
const SCENARIOS = '010000 011022 012041 010012 001012 002010 010030 001032 002032 000122 011142 012101 000110 011112 002112 010132 011132 012132 010241 001201 002220 010212 011211 002211 000231 001232 002231 110001 101021 102040 110011 101010 102010 110030 101032 112031 110120 101141 112102 100110 111112 102112 110132 101131 102130 110240 111200 112222 100212 111210 102211 110231 101231 102232'.split(' ').map((r) => [...r].map(Number));
describe('every situation of two devices (the proven set)', () => {
  // (no device has a real player here, so nobody would ever be ready: the song starts without waiting)
  beforeEach(() => void (g.localStorage = { ...store(), getItem: (k: string) => (k === KNOBS_KEY ? '{"syncGateMs":0}' : null) }));
  afterEach(() => void delete g.localStorage);
  it('is the proven set: 54, and every combination that a behaviour depends on is in it', () => {
    const lost = (e: number) => (e === 1 ? 1 : e === 3 ? 2 : 0);
    const views: ((r: number[]) => string)[] = [
      ([R, S, , P]) => `${R}${S}${P}`, ([R, S, , , , A]) => `${R}${S}${A}`, ([R, S, W]) => `${R}${S}${W}`, ([R, , W, P]) => `${R}${W}${P}`, ([R, , , P, E]) => `${E}${R}${P}`,
      ([R, , W, P, E]) => `${lost(E)}${W}${R}${P}`, ([, , , , E, A]) => `${E}${A}`,
    ];
    expect(SCENARIOS).toHaveLength(54);
    expect(views.map((v) => new Set(SCENARIOS.map(v)).size)).toEqual([12, 12, 12, 18, 30, 54, 15]);
  });
  const words = ([R, S, W, P, E, A]: number[]) =>
    `${['host', 'guest'][R]} ${['stays', 'reloads', 'reconnects', 'leaves', 'switches'][E]}, then ${['Local', 'Remote'][S]}; the song is the ${['host’s', 'guest’s', 'song of both'][W]}, ${['idle', 'playing', 'paused'][P]}; ${['everything', 'listen only', 'DJ'][A]}`;
  it.each(SCENARIOS.map((r) => [words(r), r] as const))('%s', async (_, [R, S, W, P, E, A]) => {
    hostRules.setPreset((['all', 'listen', 'dj'] as const)[A]);
    const net = new Net();
    const side = (['local', 'remote'] as const)[S];
    let h = await dev(net, 'host', store());
    let a = await dev(net, 'ga', store());
    const w = await dev(net, 'gb', store()); // (somebody else, who only listens)
    // (whoever may share: a host adds what a guest may not)
    const x = share('Tin Harbour', 3);
    if (W !== 1) await h.x.share([x]);
    hostRules.setPreset('all');
    if (W !== 0) await a.x.share([x]);
    await h.x.share([share('Salt Wire', 5)]);
    hostRules.setPreset((['all', 'listen', 'dj'] as const)[A]);
    await until(() => w.x.list().rows.length === 2);
    const rows = h.x.list().rows;
    expect(rows.map((r) => r.src.length)).toEqual([W === 2 ? 2 : 1, 1]);
    const sids = rows.map((r) => r.src[0].sid);
    if (P) {
      await h.x.play.play(sids, 0);
      await until(() => !!h.x.line()?.playing && !!w.x.line()?.playing);
      if (P === 2) (h.x.request('pause'), await until(() => !h.x.line()?.playing && !w.x.line()?.playing));
    }

    // What happens to R.
    const me = () => (R ? a : h);
    await me().x.setMode(E === 4 ? (S ? 'local' : 'remote') : side);
    if (E === 1) {
      const st = vanish(me());
      const again = await dev(net, R ? 'ga' : 'host', st, { resume: 'ROOM1', local: !S } as LibraryOptions);
      if (R) a = again;
      else h = again;
      await wait(120);
    } else if (E === 2) {
      const id = R ? 'ga' : 'host';
      net.off.add(id);
      net.touch();
      await wait();
      net.off.delete(id);
      net.touch();
      await wait(100);
    } else if (E === 3) {
      await me().x.end();
      net.members.delete(R ? 'ga' : 'host');
      net.touch();
      await wait(100);
      if (!R) {
        // The host is gone: nobody can press anything through it, and what the others had stays as it was.
        expect(w.x.line()?.playing ?? false).toBe(P === 1);
        return;
      }
    } else if (E === 4) (await me().x.setMode(side), await wait());

    // Everybody still there has the same list and the same song at the same state.
    const there = [h, w, ...(E === 3 ? [] : [a])];
    const alone = W === 1 && E === 3; // (nobody has the song any more: the other one plays)
    // (it waits for a report of what the others hold first; nobody here sends one)
    if (alone && P === 1) (await until(() => h.x.line()?.row.title === 'Salt Wire', 15_000), expect(h.x.line()?.row.title).toBe('Salt Wire'));
    for (const d of there) {
      await until(() => JSON.stringify(list(d.x)) === JSON.stringify(list(h.x)));
      expect(list(d.x)).toEqual(list(h.x));
      const line = d.x.line();
      if (!P) expect(line?.playing ?? false).toBe(false);
      else if (!alone) (await until(() => d.x.line()?.playing === (P === 1)), expect([d.x.line()?.row.title, d.x.line()?.playing]).toEqual(['Tin Harbour', P === 1]));
      else {
        const at = () => (d.x.line()?.playing ? d.x.line()!.row.title : 'Salt Wire');
        await until(() => at() === 'Salt Wire');
        expect(at()).toBe('Salt Wire');
      }
    }
    if (E !== 3) expect(me().x.mode()).toBe(side);
    expect(w.x.mode()).toBe('remote');
    if (E === 3 || !P) return;
    // Its press: allowed or refused as before, on either side (the mix goes on without the devices on Local).
    const may = !R || A !== 1;
    const was = h.x.line()!.playing;
    me().x.request(was ? 'pause' : 'play');
    if (may) await until(() => h.x.line()?.playing === !was);
    else await wait(120);
    expect(h.x.line()?.playing).toBe(may ? !was : was);
  }, 20_000);
});

describe('hundreds of large songs were shared: a reload comes back without their hashes (2026-12-27)', () => {
  it('the host can play every one at once, the hashes are made again, and each file is read whole only once', async () => {
    const net = new Net();
    const st = store();
    const h = await dev(net, 'host', st);
    const { took } = await h.x.share([share('Tin Harbour', 3), share('Salt Wire', 5), share('Low Orbit', 7)]);
    const st2 = vanish(h);
    const raw = JSON.parse(st2.m.get(PERSIST_KEYS.mine)!);
    for (const x of raw.data.items) x.manifest.hashes = [];
    st2.m.set(PERSIST_KEYS.mine, JSON.stringify(raw));
    const h2 = await dev(net, 'host', st2, { resume: 'ROOM1' });
    expect(took.map((sid) => !!h2.x.ownBlob(sid))).toEqual([true, true, true]);
    await until(() => h2.bytes.offered.size === 3);
    expect([...h2.bytes.offered.keys()].sort()).toEqual([...took].sort());
    expect(list(h2.x)).toHaveLength(3);
  });
  it('the folder asks again: many changes of the library start one read, not one each', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    lib.folders = [{ id: 'folder-1', access: 'granted', handle: {} }];
    const { took } = await h.x.share([share('Tin Harbour', 3), share('Salt Wire', 5)]);
    const st = vanish(h);
    const raw = JSON.parse(st.m.get(PERSIST_KEYS.mine)!);
    for (const x of raw.data.items) x.manifest.hashes = [];
    st.m.set(PERSIST_KEYS.mine, JSON.stringify(raw));
    const h2 = await dev(net, 'host', st, { resume: 'ROOM1' });
    for (let i = 0; i < 20; i++) lib.subs.forEach((l) => l());
    await until(() => h2.bytes.offered.size === 2);
    expect([...h2.bytes.offered.keys()].sort()).toEqual([...took].sort());
  });
  it('a second folder opened while the first one is read: its songs come back too', async () => {
    const net = new Net();
    const h = await dev(net, 'host', store());
    const two = share('Low Orbit', 7);
    lib.files.set('folder-2', new Map([['Low Orbit.opus', lib.files.get('folder-1')!.get('Low Orbit.opus')!]]));
    const { took } = await h.x.share([share('Tin Harbour', 3), { ...two, ref: { folderId: 'folder-2', fileKey: 'Low Orbit.opus' } }]);
    const files = new Map([...lib.files].map(([k, m]) => [k, new Map(m)]));
    const st = vanish(h);
    lib.files.clear();
    let slow = () => {};
    const gate = new Promise<void>((r) => (slow = r));
    const folder = (id: string): Folder => {
      const f: Folder = { id, access: 'prompt', handle: { queryPermission: async () => f.access, requestPermission: async () => f.access, getFileHandle: async (n: string) => ({ getFile: async () => (id === 'folder-1' && (await gate), files.get(id)!.get(n)!) }) } } as Folder;
      return f;
    };
    const [a, b] = (lib.folders = [folder('folder-1'), folder('folder-2')]);
    const h2 = await dev(net, 'host', st, { resume: 'ROOM1' });
    await until(() => h2.x.waitingForTap() === 2);
    a.access = 'granted';
    lib.subs.forEach((l) => l());
    b.access = 'granted';
    lib.subs.forEach((l) => l());
    slow();
    await until(() => h2.bytes.offered.size === 2);
    expect([...h2.bytes.offered.keys()].sort()).toEqual([...took].sort());
  });
});

describe('2027-01-01: what the host says does not fill a slow line', () => {
  beforeEach(() => void (g.localStorage = { ...store(), getItem: (k: string) => (k === KNOBS_KEY ? '{"syncGateMs":0}' : null) }));
  afterEach(() => void delete g.localStorage);
  type Said = { t: string; size: number; all: boolean; m: Record<string, unknown> };
  async function room(songs: number) {
    const net = new Net(), h = await dev(net, 'host', store()), a = await dev(net, 'ga', store());
    const sids = (await h.x.share(Array.from({ length: songs }, (_, i) => share(`Harbour ${i}`, i + 2)))).took;
    await wait();
    const said: Said[] = [];
    net.onSend = (from, d, _ch, to) => void (from === 'host' && said.push({ t: d.t ?? '', size: JSON.stringify(d).length, all: to === undefined, m: d as Record<string, unknown> }));
    return { net, h, a, sids, said, of: (t: string) => said.filter((x) => x.t === t) };
  }
  it('hundreds of queue changes in a row: the queue goes out in steps, and the last one arrives', async () => {
    const w = await room(40);
    w.h.x.enqueue(w.sids, 'end');
    for (let i = 0; i < 300; i++) {
      w.h.x.enqueue([w.sids[i % 40]], 'end');
      if (i % 25 === 0) await wait(1);
    }
    await wait(100);
    const sum = w.of('ql').reduce((n, x) => n + x.size, 0);
    expect(sum).toBeGreaterThan(0);
    expect(sum).toBeLessThan(90_000);
    const last = w.h.x.queue()!;
    await until(() => w.a.x.queue()?.rev === last.rev, 9000);
    expect(w.a.x.queue()).toMatchObject({ rev: last.rev, more: last.more });
  }, 20_000);
  it('a member adds many songs one by one: everybody hears of them in steps, and has all of them in the end', async () => {
    const w = await room(1);
    for (let i = 0; i < 45; i++) await w.a.x.share([share(`Lantern ${i}`, i + 60)]);
    await wait(1500);
    expect(w.of('delta').length).toBeLessThanOrEqual(30);
    expect(w.a.x.list().total).toBe(46);
    expect(w.h.x.list().total).toBe(46);
  }, 20_000);
  it('the heartbeat goes over the relays only now and then while everybody has a link of its own, and always when not', async () => {
    const w = await room(3);
    w.h.x.enqueue(w.sids, 'end');
    w.h.x.request('play');
    // (a device reports every 2 s; the one here has no player that would)
    const report = setInterval(() => {
      const tl = w.of('tl').at(-1)?.m;
      if (tl && !w.net.off.has('ga')) w.net.rooms.get('host')!.handlers.get('jb.lib.t')!.forEach((f) => f({ t: 'st', v: 1, epoch: tl.epoch, seq: tl.seq, state: 'playing', rtt: 20, drift: 0 }, { memberId: 'ga', peerId: 'ga', name: 'ga', viaRelay: false }));
    }, 500);
    await wait(1200);
    await wait(600);
    w.said.length = 0;
    await wait(6100);
    const direct = w.of('tl');
    expect(direct.length).toBeGreaterThanOrEqual(5); // (a word every second, as before)
    expect(direct.filter((x) => x.all).length).toBeLessThanOrEqual(3);
    w.net.off.add('ga'); // (its line is dead, and the link still looks fine)
    await wait(3200);
    w.said.length = 0;
    await wait(3100);
    expect(w.of('tl').length).toBeGreaterThanOrEqual(2);
    expect(w.of('tl').every((x) => x.all)).toBe(true);
    w.net.off.delete('ga');
    w.net.relayOnly = true;
    w.said.length = 0;
    await wait(3100);
    clearInterval(report);
    expect(w.of('tl').length).toBeGreaterThanOrEqual(2);
    expect(w.of('tl').every((x) => x.all)).toBe(true);
  }, 20_000);
  it('Next, then Pause; the Pause comes first: the music stays paused, on the next song', async () => {
    const w = await room(3);
    w.h.x.enqueue(w.sids, 'end');
    w.h.x.request('play');
    await wait(900);
    const press = (m: object) => w.net.rooms.get('host')!.handlers.get('jb.lib.t')!.forEach((f) => f({ t: 'ctl', v: 1, e: 'pagea1', ...m }, { memberId: 'ga', peerId: 'ga', name: 'ga', viaRelay: false }));
    const line = () => w.of('tl').at(-1)!.m as { phase: string; i: number };
    const at = line().i;
    press({ id: 9, op: 'pause' });
    await wait(700);
    expect(line().phase).toBe('pause');
    press({ id: 8, op: 'next' });
    await wait(900);
    expect(line()).toMatchObject({ phase: 'pause' });
    expect(line().i).not.toBe(at);
  }, 20_000);
});
