import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@/library/model';
import type { PlayRow } from '@/player/playLog';

/*
 * M11a at the player: every log row carries the STORED listening session, so it survives a reload and any gap (a
 * simulated reload = fresh modules over the same localStorage); the old gap rule is one switch away; Clear queue keeps
 * the playing song and Undo puts the queue back. Node has no <audio>, IndexedDB or window: stubbed as in
 * queue-player.test.ts, with a localStorage that outlives the module reset and a log that records each row.
 */
const h = vi.hoisted(() => {
  type Fn = () => void;
  class FakeAudio {
    static last: FakeAudio | null = null;
    src = '';
    currentTime = 0;
    paused = true;
    duration = 200;
    playbackRate = 1;
    volume = 1;
    preload = '';
    private on = new Map<string, Fn[]>();
    constructor() {
      FakeAudio.last = this;
    }
    addEventListener(t: string, f: Fn) {
      this.on.set(t, [...(this.on.get(t) ?? []), f]);
    }
    fire(t: string) {
      for (const f of this.on.get(t) ?? []) f();
    }
    pause() {
      if (this.paused) return;
      this.paused = true;
      this.fire('pause');
    }
    play() {
      this.paused = false;
      this.fire('playing');
      return Promise.resolve();
    }
  }
  const g = globalThis as Record<string, unknown>;
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
  g.Audio = FakeAudio;
  g.window = { setInterval: () => 0, clearInterval: () => {}, setTimeout, clearTimeout, addEventListener: () => {} };
  g.document = { addEventListener: () => {}, hidden: false };
  const store = new Map<string, string>();
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  g.matchMedia = () => ({ matches: false });
  g.screen = { width: 1280, height: 800 };
  if (typeof navigator === 'undefined') Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  const meta = new Map<string, unknown>();
  const db = {
    put: async (_s: string, v: unknown, k: string) => void meta.set(k, structuredClone(v)),
    get: async (_s: string, k: string) => meta.get(k),
    delete: async (_s: string, k: string) => void meta.delete(k),
  };
  const handle = { getDirectoryHandle: async () => handle, getFileHandle: async (name: string) => ({ getFile: async () => new Blob([name]) }) };
  const lib = { tracks: [] as unknown[], folders: [{ id: 'f', name: 'Music', handle, access: 'granted' }] };
  const rows: unknown[] = [];
  return { FakeAudio, store, meta, db, lib, rows };
});

vi.mock('@/library/store', () => ({ libraryDb: async () => h.db, libraryStore: { get: () => h.lib }, sessionFiles: new Map(), coverUrl: async () => null }));
vi.mock('@/library/db', () => ({ logPlay: async (_d: unknown, row: unknown) => void h.rows.push(row) }));
vi.mock('@/player/fx', () => ({ createFx: () => ({}), probeFx: () => {}, probePitch: () => {} }));
vi.mock('@/player/sound', () => ({ sound: { get: () => ({}), subscribe: () => () => {} } }));
vi.mock('@theclearsky/easy-folder-management-ui', () => ({ folderPermission: async () => 'granted' }));

const track = (n: string): Track => ({ folderId: 'f', fileKey: `${n}.mp3`, title: `Song ${n}`, artist: 'X', featuring: [], durationMs: 200_000, trackKey: n, coverId: null, album: null }) as unknown as Track;
const id = (n: string) => `f\u0000${n}.mp3`;
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};
const MIN = 60_000;
let now = Date.UTC(2026, 11, 19, 20, 0);

type Mods = { P: typeof import('@/player/player'); S: typeof import('@/player/session') };
/** A page load: fresh modules over the same localStorage. */
async function load(mode: 'persistent' | 'gap' = 'persistent'): Promise<Mods> {
  vi.resetModules();
  const S = await import('@/player/session');
  S.sessionRules.mode = mode;
  const P = await import('@/player/player');
  return { P, S };
}
/** Play `n` songs to their end (each logs a 'completed' row), `gap` ms apart. */
async function playThrough(m: Mods, list: string[], gap = 0) {
  await m.P.player.playList(list.map(id), 0, 'songs', { label: 'Mix' });
  await flush();
  for (let i = 0; i < list.length - 1; i++) {
    now += 3 * MIN;
    h.FakeAudio.last!.fire('ended');
    await flush();
    now += gap;
  }
}
const sessions = () => (h.rows as PlayRow[]).map((r) => `${r.trackKey}:${r.session}`);

beforeEach(() => {
  h.store.clear();
  h.meta.clear();
  h.rows.length = 0;
  h.lib.tracks = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'].map(track);
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => vi.restoreAllMocks());
// Module reloads + real zero-delay timers: roomy under a busy full run (as queue-player.test.ts).
vi.setConfig({ testTimeout: 20_000 });

describe('M11a: the session in the play log', () => {
  it('persistent (default): one session across a reload and a 3-hour gap', async () => {
    let m = await load();
    await playThrough(m, ['S1', 'S2', 'S3']);
    const first = m.S.listeningSession.get()!.id;
    now += 3 * 60 * MIN; // a long gap, then a reload
    m = await load();
    expect(m.S.listeningSession.get()?.id).toBe(first);
    await playThrough(m, ['S4', 'S5']);
    expect(sessions()).toEqual([`S1:${first}`, `S2:${first}`, `S4:${first}`]);
    // Start new session: the next rows carry a new id.
    m.S.listeningSession.startNew();
    const second = m.S.listeningSession.get()!.id;
    expect(second).not.toBe(first);
    now += MIN;
    h.FakeAudio.last!.fire('ended'); // S5 ends; it began in the first session, its row keeps that id
    await flush();
    await playThrough(m, ['S6', 'S1']);
    expect(sessions().slice(-2)).toEqual([`S5:${first}`, `S6:${second}`]);
  });

  it('gap (the old rule, one switch): a reload and a 10-minute gap each start a new one', async () => {
    let m = await load('gap');
    await playThrough(m, ['S1', 'S2'], 11 * MIN);
    m = await load('gap');
    await playThrough(m, ['S3', 'S4']);
    const ids = (h.rows as PlayRow[]).map((r) => r.session);
    expect(ids).toHaveLength(2);
    expect(ids[1]).not.toBe(ids[0]);
  });
});

describe('M11a: Clear queue at the player', () => {
  it('the playing song keeps playing, everything after it goes; Undo puts it back', async () => {
    const m = await load();
    await m.P.player.playList(['S1', 'S2', 'S3', 'S4'].map(id), 0, 'songs', { label: 'Mix' });
    await flush();
    m.P.player.addUpNext([id('S6')], false);
    const before = m.P.player.clearQueue()!;
    const q = m.P.playerStore.get().queue;
    expect(q.current).toBe(id('S1'));
    expect(m.P.playerStore.get().playing).toBe(true);
    expect([...q.upNext, ...q.remaining, ...q.source]).toEqual([]);
    expect(m.P.player.clearQueue()).toBeNull(); // nothing left to clear
    expect(m.P.player.undoClear(before)).toBe(true);
    expect(m.P.playerStore.get().queue.upNext).toEqual([id('S6')]);
    expect(m.P.playerStore.get().queue.remaining).toEqual(['S2', 'S3', 'S4'].map(id));
  });

  it('after a clear the song ends and the queue stops; Play plays it again; Undo after another song is refused', async () => {
    const m = await load();
    await m.P.player.playList(['S1', 'S2'].map(id), 0, 'songs', { label: 'Mix' });
    await flush();
    const before = m.P.player.clearQueue()!;
    now += 3 * MIN;
    h.FakeAudio.last!.fire('ended');
    await flush();
    expect(m.P.playerStore.get().queue.ended).toBe(true);
    expect(m.P.playerStore.get().playing).toBe(false);
    await m.P.player.toggle();
    await flush();
    expect(m.P.playerStore.get().queue.current).toBe(id('S1'));
    expect(m.P.playerStore.get().queue.ended).toBe(false);
    expect(m.P.playerStore.get().playing).toBe(true);
    await m.P.player.playList(['S3', 'S4'].map(id), 0, 'songs', { label: 'Other' });
    await flush();
    expect(m.P.player.undoClear(before)).toBe(false);
  });
});
