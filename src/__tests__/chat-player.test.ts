import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@/library/model';

/*
 * M8 chat: the player entry points the chat uses (snapshot/restore for Undo, replaceUpcoming), with the same stubs
 * as queue-player.test.ts (Node has no <audio>, IndexedDB or window; missing files throw NotFoundError).
 */
const h = vi.hoisted(() => {
  type Fn = () => void;
  class FakeAudio {
    static last: FakeAudio | null = null;
    private _src = '';
    private reject: ((e: Error) => void) | null = null;
    /** Like the load algorithm: a new src rejects a pending play() with AbortError. */
    get src() {
      return this._src;
    }
    set src(v: string) {
      this._src = v;
      this.reject?.(new DOMException('The play() request was interrupted by a new load request.', 'AbortError'));
      this.reject = null;
    }
    currentTime = 0;
    paused = true;
    ended = false;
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
      if (!slow.play) {
        this.fire('playing');
        return Promise.resolve();
      }
      return new Promise<void>((res, rej) => {
        this.reject = rej;
        setTimeout(() => {
          if (this.reject !== rej) return;
          this.reject = null;
          this.fire('playing');
          res();
        }, slow.play);
      });
    }
  }
  /** ms a file read (by file name) or play() takes; 0 = at once. */
  const slow = { files: new Map<string, number>(), play: 0, failLog: false };
  const g = globalThis as Record<string, unknown>;
  // Object URLs name their file, so a test can tell which song the <audio> element really holds.
  URL.createObjectURL = (b: Blob) => `blob:${(b as Blob & { fname?: string }).fname ?? ''}`;
  URL.revokeObjectURL = () => {};
  g.Audio = FakeAudio;
  g.window = { setInterval, clearInterval, setTimeout, clearTimeout, addEventListener: () => {} };
  g.document = { addEventListener: () => {}, hidden: false };
  g.localStorage = { getItem: () => null, setItem: () => {} };
  g.matchMedia = () => ({ matches: false });
  g.screen = { width: 1280, height: 800 };
  if (typeof navigator === 'undefined') Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  const meta = new Map<string, unknown>();
  const db = {
    put: async (_s: string, v: unknown, k: string) => void meta.set(k, structuredClone(v)),
    get: async (_s: string, k: string) => meta.get(k),
    delete: async (_s: string, k: string) => void meta.delete(k),
  };
  const files = new Set<string>();
  const handle = {
    getDirectoryHandle: async () => handle,
    getFileHandle: async (name: string) => {
      if (slow.files.get(name)) await new Promise((r) => setTimeout(r, slow.files.get(name)));
      if (!files.has(name)) throw new DOMException('gone', 'NotFoundError');
      return { getFile: async () => Object.assign(new Blob([name]), { fname: name }) };
    },
  };
  const lib = { tracks: [] as unknown[], folders: [{ id: 'f', name: 'Music', handle, access: 'granted' }] };
  return { FakeAudio, meta, db, files, lib, slow };
});

vi.mock('@/library/store', () => ({
  libraryDb: async () => h.db,
  libraryStore: { get: () => h.lib },
  sessionFiles: new Map(),
  coverUrl: async () => null,
}));
vi.mock('@/library/db', () => ({
  logPlay: async () => {
    if (h.slow.failLog) throw new Error('QuotaExceededError');
  },
}));
vi.mock('@/player/fx', () => ({ createFx: () => ({}), probeFx: () => {}, probePitch: () => {} }));
vi.mock('@/player/sound', () => ({ sound: { get: () => ({}), subscribe: () => () => {} } }));
vi.mock('@theclearsky/easy-folder-management-ui', () => ({ folderPermission: async () => 'granted' }));

const track = (n: string): Track => ({ folderId: 'f', fileKey: `${n}.mp3`, title: `Song ${n}`, artist: 'X', featuring: [], durationMs: 200_000, trackKey: n, coverId: null, album: null }) as unknown as Track;
const id = (n: string) => `f\u0000${n}.mp3`;
const flush = async (ms = 0) => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, ms ? ms / 20 : 0));
};

type PlayerMod = typeof import('@/player/player');
let P: PlayerMod;

beforeEach(async () => {
  vi.resetModules();
  h.meta.clear();
  h.files.clear();
  h.slow.files.clear();
  h.slow.play = 0;
  h.slow.failLog = false;
  // S2's file was deleted (in the library, NotFoundError on read); S4 is not in the library at all.
  for (const n of ['S1', 'S3', 'S5']) h.files.add(`${n}.mp3`);
  h.lib.tracks = ['S1', 'S2', 'S3', 'S5'].map(track);
  P = await import('@/player/player');
});

// These run real (short) timers end to end; under a busy machine (full suite + a browser) 5 s was too tight
// (2026-12-12: timed out at 5.2 s in the full run, 6.4 s for the whole file alone). Behaviour is unchanged.
vi.setConfig({ testTimeout: 20_000 });

const q = () => P.playerStore.get().queue;

describe('M8 chat: Undo puts playback back exactly', () => {
  it('a new List started by the chat: Undo brings back the old queue, song and position', async () => {
    await P.player.playList([id('S1'), id('S3'), id('S5')], 0, 'songs', { label: 'All songs' });
    P.player.addUpNext([id('S5')], true);
    h.FakeAudio.last!.currentTime = 42;
    const snap = P.player.snapshot();
    const before = structuredClone(q());
    expect(snap.position).toBe(42);
    await P.player.playAll([id('S3'), id('S5')], false, 'chat', { label: 'Gym', origin: 'playlist' });
    expect(q().label).toBe('Gym');
    expect(P.playerStore.get().source).toBe('chat');
    await P.player.restore(snap);
    await flush();
    expect(q()).toEqual(before);
    expect(P.playerStore.get().track?.title).toBe('Song S1');
    expect(h.FakeAudio.last!.currentTime).toBe(42);
    expect(h.FakeAudio.last!.src).toBe('blob:S1.mp3');
    expect(P.playerStore.get().playing).toBe(true);
    expect(P.playerStore.get().source).toBe('songs');
  });

  it('a seek or a queue edit on the same song: only the queue and the position go back (no reload)', async () => {
    await P.player.playList([id('S1'), id('S3'), id('S5')], 0, 'songs', { label: 'All songs' });
    h.FakeAudio.last!.currentTime = 10;
    const snap = P.player.snapshot();
    const before = structuredClone(q());
    P.player.seek(120);
    P.player.addUpNext([id('S5'), id('S3')], true);
    const el = h.FakeAudio.last!;
    await P.player.restore(snap);
    expect(q()).toEqual(before);
    expect(h.FakeAudio.last).toBe(el);
    expect(el.currentTime).toBe(10);
    expect(P.playerStore.get().position).toBe(10);
  });

  it('a skip while paused: Undo brings the song back, still paused', async () => {
    await P.player.playList([id('S1'), id('S3'), id('S5')], 0, 'songs', { label: 'All songs' });
    await P.player.toggle(); // pause
    h.FakeAudio.last!.currentTime = 30;
    const snap = P.player.snapshot();
    await P.player.next();
    expect(q().current).toBe(id('S3'));
    await P.player.restore(snap);
    await flush();
    expect(q().current).toBe(id('S1'));
    expect(P.playerStore.get().playing).toBe(false);
    expect(h.FakeAudio.last!.currentTime).toBe(30);
  });
});

describe('M8 chat: replace what is coming up', () => {
  it('the playing song keeps playing; the queue after it becomes the new songs', async () => {
    await P.player.playList([id('S1'), id('S3'), id('S5')], 0, 'songs', { label: 'All songs' });
    P.player.addUpNext([id('S5')], true);
    const el = h.FakeAudio.last!;
    expect(P.player.replaceUpcoming([id('S5'), id('S1'), id('S3')], { label: 'Road trip', origin: 'playlist' })).toBe(true);
    expect(q()).toMatchObject({ current: id('S1'), source: [id('S1'), id('S5'), id('S3')], label: 'Road trip', origin: 'playlist' });
    expect(P.player.upcoming(9)).toEqual([id('S5'), id('S3')]);
    expect(h.FakeAudio.last).toBe(el);
    expect(el.src).toBe('blob:S1.mp3');
    h.FakeAudio.last!.fire('ended');
    await flush();
    expect(q().current).toBe(id('S5'));
  });

  it('with nothing playing it does nothing (the chat starts a List instead)', () => {
    expect(P.player.replaceUpcoming([id('S1')], { label: 'X' })).toBe(false);
    expect(q().current).toBeNull();
  });
});

describe('2026-12-13: mute (the chat\'s "mute" / "sound off")', () => {
  it('mute silences and keeps the volume; unmute brings it back; moving the volume unmutes', async () => {
    await P.player.playList([id('S1'), id('S3')], 0, 'songs', { label: 'All songs' });
    await flush();
    const a = h.FakeAudio.last!;
    const v0 = P.playerStore.get().volume;
    expect(a.volume).toBeCloseTo(v0);
    P.player.setMuted(true);
    expect(P.playerStore.get()).toMatchObject({ muted: true, volume: v0 });
    expect(a.volume).toBe(0);
    P.player.setMuted(false);
    expect(a.volume).toBeCloseTo(v0);
    P.player.setMuted(true);
    P.player.setVolume(0.5);
    expect(P.playerStore.get()).toMatchObject({ muted: false, volume: 0.5 });
    expect(a.volume).toBeCloseTo(0.5);
  });
});
