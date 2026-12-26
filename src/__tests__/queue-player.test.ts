import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@/library/model';

/*
 * Player-level checks for the council's RP-6, RL-2, RL-3 and RL-4 (src/player/player.ts). Node has no <audio>,
 * IndexedDB or window, so they are stubbed here: a fake audio element, an in-memory `meta` store and a folder handle
 * whose missing files throw NotFoundError like the File System Access API does.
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
  keyOfCopy: () => null,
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
const songs = ['S1', 'S2', 'S3', 'S4', 'S5'];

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

/** A queue as the version before saved it. */
const old = { v: 2, source: [], label: 'This list', origin: 'other', current: null, currentFrom: null, remaining: [], upNext: [], last: [], history: [], forward: [], roundPlayed: [], removed: [], skipped: [], shuffle: false, repeat: 'off', round: 1, seed: 1, ended: false };

describe('player: missing files, the end of the list, saving', () => {
  it('RL-3: a missing song during playback is skipped with a note, and the next song plays', async () => {
    await P.player.playList(songs.map(id), 0, 'songs', { label: 'All songs' });
    expect(P.playerStore.get().queue.current).toBe(id('S1'));
    h.FakeAudio.last!.fire('ended');
    await flush();
    const s = P.playerStore.get();
    expect(s.queue.current).toBe(id('S3'));
    expect(s.track?.title).toBe('Song S3');
    expect(s.queue.missing).toEqual([id('S2')]);
    expect(s.notice?.text).toBe("Song S2 couldn't be found, skipped");
    expect(s.playing).toBe(true);
    // S4 is not in the library: skipped too; S5 plays
    h.FakeAudio.last!.fire('ended');
    await flush();
    expect(P.playerStore.get().queue.current).toBe(id('S5'));
  });

  it('RP-6: the end of the list keeps the bar (track stays, paused) and Play starts the list again', async () => {
    await P.player.playList([id('S3'), id('S5')], 0, 'songs', { label: 'Two' });
    h.FakeAudio.last!.fire('ended');
    await flush();
    h.FakeAudio.last!.fire('ended');
    await flush();
    let s = P.playerStore.get();
    expect(s.queue.ended).toBe(true);
    expect(s.track?.title).toBe('Song S5');
    expect(s.playing).toBe(false);
    await P.player.toggle();
    await flush();
    s = P.playerStore.get();
    expect(s.queue.ended).toBe(false);
    expect(s.queue.current).toBe(id('S3'));
    expect(s.track?.title).toBe('Song S3');
  });

  it('RL-4: edits made while paused are saved at once (no pagehide needed)', async () => {
    await P.player.playList(songs.map(id), 0, 'songs', { label: 'All songs' });
    await P.player.toggle(); // pause
    expect(P.playerStore.get().playing).toBe(false);
    P.player.removeSongs([id('S3')]);
    P.player.addUpNext([id('S5')], false);
    P.player.shuffle(true);
    await flush(300);
    const saved = h.meta.get('resume') as { queue: unknown };
    expect(saved.queue).toEqual(P.playerStore.get().queue);
    expect((saved.queue as { items: { id: string }[] }).items.some((x) => x.id === id('S3'))).toBe(false);
  });

  it("RL-2: Now's song gone at resume: the queue is kept and the next playable song is Now, paused at 0:00", async () => {
    const q = { ...old, source: songs.map(id), label: 'All songs', current: id('S4'), remaining: [id('S5')], upNext: [id('S1')], history: [id('S3')], removed: [id('S2')] };
    h.meta.set('resume', { queue: q, position: 72, source: 'songs' });
    await P.restoreResume();
    const s = P.playerStore.get();
    expect(s.queue.current).toBe(id('S1'));
    expect(P.player.upcoming(9)).toEqual([id('S5')]);
    expect(s.queue.label).toBe('All songs');
    expect(s.position).toBe(0);
    expect(s.playing).toBe(false);
    expect(s.track?.title).toBe('Song S1');
    expect(s.notice?.text).toBe("The last song couldn't be found, skipped");
  });

  it('Play after a resume whose file was not preloaded (folder needs asking) loads it there, at the saved position', async () => {
    // M10 open item 4: the host's one tap after a reload is this Play; it used to call play() on an empty <audio>.
    const q = { ...old, source: songs.map(id), label: 'All songs', current: id('S3'), remaining: [id('S5')] };
    h.meta.set('resume', { queue: q, position: 61, source: 'songs' });
    h.lib.folders[0].access = 'prompt';
    try {
      await P.restoreResume();
      expect(h.FakeAudio.last?.src ?? '').toBe(''); // not loaded without a tap
      await P.player.toggle();
      await flush();
      const s = P.playerStore.get();
      expect(h.FakeAudio.last!.src).toBe('blob:S3.mp3');
      expect(h.FakeAudio.last!.currentTime).toBe(61);
      expect(s.playing).toBe(true);
      expect(s.error).toBeNull();
      expect(s.queue.current).toBe(id('S3'));
    } finally {
      h.lib.folders[0].access = 'granted';
    }
  });

  it('resume loads an old (v1) saved queue', async () => {
    h.meta.set('resume', { queue: { source: songs.map(id), order: [0, 1, 2, 3, 4], pos: 2, upNext: [], current: id('S3'), currentFromUpNext: false, shuffle: false, repeat: 'off', seed: 3 }, position: 40, source: 'songs' });
    await P.restoreResume();
    const s = P.playerStore.get();
    expect(s.queue.v).toBe(3);
    expect(s.queue.current).toBe(id('S3'));
    expect(P.player.upcoming(9)).toEqual([id('S4'), id('S5')]);
    expect(s.position).toBe(40);
  });

  it('D4: a one-song search tap while music plays is queued first, not played', async () => {
    await P.player.playList(songs.map(id), 0, 'songs', { label: 'All songs' });
    const r = await P.player.playList([id('S5')], 0, 'search', { label: 'Search “s5”', origin: 'search' });
    const s = P.playerStore.get();
    expect(r).toBe('queued');
    expect(s.queue.current).toBe(id('S1'));
    expect(s.queue.items.filter((x) => x.next).map((x) => x.id)).toEqual([id('S5')]);
  });
});

/* Review 2026-12-12: song changes close together, and the owner's "next round plays but the queue shows 0". */
describe('player: overlapping song changes', () => {
  const held = () => h.FakeAudio.last!.src.replace('blob:', '');
  const end = () => {
    const a = h.FakeAudio.last!;
    a.paused = true;
    a.fire('pause');
    a.fire('ended');
  };

  it('a slow file read that finishes last never takes the audio from a newer song', async () => {
    await P.player.playList([id('S1'), id('S3'), id('S5')], 0, 'songs', { label: 'Three' });
    h.slow.files.set('S3.mp3', 40);
    end(); // S3 starts loading (slow)
    await flush();
    await P.player.next(); // S5 (fast) while S3 is still being read
    await flush(120);
    const s = P.playerStore.get();
    expect(s.queue.current).toBe(id('S5'));
    expect(s.track?.title).toBe('Song S5');
    expect(held()).toBe('S5.mp3'); // the speakers play what the bar and the card show
    expect(s.playing).toBe(true);
  });

  it('a song ending at the moment Next is pressed moves the queue once, not twice', async () => {
    await P.player.playList([id('S1'), id('S3'), id('S5')], 0, 'songs', { label: 'Three' });
    end();
    void P.player.next();
    await flush(60);
    const s = P.playerStore.get();
    expect(s.queue.current).toBe(id('S3'));
    expect(held()).toBe('S3.mp3');
  });

  it('shuffle + Repeat all: the wrap under slow reads keeps the audio, the bar and the card on the same song', async () => {
    h.slow.play = 3;
    await P.player.playAll([id('S1'), id('S3'), id('S5')], true, 'playlist', { label: 'Mix', origin: 'playlist' });
    P.player.repeat('all');
    for (let i = 0; i < 7; i++) {
      h.slow.files.set('S1.mp3', 1 + ((i * 7) % 11));
      end();
      if (i % 2) void P.player.next(); // a second trigger during the song change
      await flush(80);
      const s = P.playerStore.get();
      expect(s.queue.ended).toBe(false);
      expect(id(s.track!.trackKey)).toBe(s.queue.current);
      expect(held()).toBe(`${s.track!.trackKey}.mp3`);
      expect(s.playing).toBe(true);
    }
    expect(P.playerStore.get().queue.round).toBeGreaterThan(1);
  });

  it('a failing listening-log write does not stop the queue at the end of a song', async () => {
    await P.player.playList([id('S1'), id('S3')], 0, 'songs', { label: 'Two' });
    h.slow.failLog = true;
    end();
    await flush();
    expect(P.playerStore.get().queue.current).toBe(id('S3'));
    expect(held()).toBe('S3.mp3');
  });

  it('a song started before the saved queue is read wins over it (slow library load at startup)', async () => {
    const saved = { ...old, source: [id('S5')], label: 'Old', current: id('S5') };
    h.meta.set('resume', { queue: saved, position: 30, source: 'songs' });
    const restoring = P.restoreResume();
    await P.player.playList([id('S1'), id('S3')], 0, 'songs', { label: 'New' });
    await restoring;
    await flush();
    const s = P.playerStore.get();
    expect(s.queue.label).toBe('New');
    expect(s.track?.title).toBe('Song S1');
    expect(held()).toBe('S1.mp3');
  });

  it('the bar fan shows the next round on the last song under Repeat all', async () => {
    await P.player.playList([id('S1'), id('S3')], 0, 'songs', { label: 'Two' });
    P.player.repeat('all');
    end();
    await flush();
    expect(P.player.upcoming(3)).toEqual([id('S1'), id('S3')]);
  });
});

