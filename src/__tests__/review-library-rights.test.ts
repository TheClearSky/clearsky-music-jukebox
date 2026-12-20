import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PeerRoom } from '@theclearsky/easy-peer-room';
import type { SessionBytes } from '@/together/bytes/attach';
import { attachSessionLibrary, type LibraryOptions, type SessionLibrary } from '@/together/library/attach';
import { hostRules } from '@/together/hostRules';

/**
 * M13 WP-G on a fake room (made-up songs): the host's list when a member drops, returns, leaves or is removed; reloads of the
 * host and of a guest; a folder that needs its permission again (F8); a file that changed (F7). Each device has its own
 * storage; the grace period runs on a clock the tests move.
 */
type Folder = { id: string; access: string; handle: unknown };
const lib = vi.hoisted(() => ({ folders: [] as Folder[], subs: new Set<() => void>(), files: new Map<string, Map<string, File>>(), prompts: 0, grant: true, tracks: [] as unknown[], index: null as unknown }));
vi.mock('@/library/store', async (orig) => {
  const real = (await orig()) as typeof import('@/library/store');
  return {
    ...real,
    sessionFiles: lib.files,
    libraryStore: { get: () => ({ ...real.libraryStore.get(), ready: true, folders: lib.folders, tracks: lib.tracks, index: lib.index }), subscribe: (l: () => void) => (lib.subs.add(l), () => void lib.subs.delete(l)) },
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
        for (const t of to === undefined ? [...this.net.rooms.keys()].filter((k) => k !== this.id) : typeof to === 'string' ? [to] : [...to])
          setTimeout(() => {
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


import { buildIndex } from '@/library/search';
const T = (t: string) => ({ folderId: 'folder-1', fileKey: t + '.opus', title: t, artist: 'Kestrel Vane', featuring: [], durationMs: 200000, trackKey: 'kestrel vane|' + t.toLowerCase() + '|50', coverId: null, album: null, albumArtist: null, genre: [], genres: [], tags: [] });
const fill = (...t: string[]) => { lib.tracks = t.map(T); lib.index = buildIndex(lib.tracks as never); };
describe('session library: what a guest may reach', () => {
  it(`"Listen only" also ends a guest's search of the host's whole library`, async () => {
    fill('Private Demo');
    const net = new Net();
    await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    expect(await a.x.wantWhole('host', true)).toBe('on');
    hostRules.setPreset('listen');
    await wait();
    const r = await a.x.find('Private', 'whole', 'host');
    expect(r?.songs ?? []).toEqual([]);
    // a guest that asks only now is refused: the rule itself says no
    const b = await dev(net, 'gb', store());
    expect(await b.x.wantWhole('host', true)).not.toBe('on');
  });
  it(`the ask card shows the song's real title, not what the asker wrote`, async () => {
    fill('Private Demo', 'Tin Harbour');
    fileOf('Private Demo', 3);
    const net = new Net();
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    await a.x.wantWhole('host', true);
    a.x.askToAdd('host', { key: T('Private Demo').trackKey, title: 'Tin Harbour' });
    await wait();
    const card = h.x.addAsks()[0];
    expect(card.title).toBe('Private Demo');
    await h.x.answerAdd(card, true);
    await wait(300);
    expect(list(h.x)).toEqual(['Private Demo host']);
  });
  it('a lost answer does not leave a song in the list that nobody can play', async () => {
    fill();
    const net = new Net();
    const h = await dev(net, 'host', store());
    const a = await dev(net, 'ga', store());
    const raw = h.room.handlers.get('jb.lib.up')!;
    const down = a.room.handlers.get('jb.lib.down')!;
    const kept = [...down];
    down.clear();
    for (const f of kept) down.add(((d: { t: string }, from: never) => (d.t === 'ack' ? undefined : f(d, from))) as never);
    void raw;
    const out = await a.x.share([share('Tin Harbour', 3)]);
    await wait();
    expect(out.refused[0].why).toBe('no-answer');
    expect(a.bytes.offered.size).toBe(1); // still shared here
    expect(list(h.x)).toEqual(['Tin Harbour ga']);
  }, 30000);
});
