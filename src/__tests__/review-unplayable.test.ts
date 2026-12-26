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
    removeAttribute() { this.src = ''; }
    load() {}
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
  const every: ReturnType<typeof setInterval>[] = [];
  // Object URLs name their file, so a test can tell which song the <audio> element really holds.
  URL.createObjectURL = (b: Blob) => `blob:${(b as Blob & { fname?: string }).fname ?? ''}`;
  URL.revokeObjectURL = () => {};
  g.Audio = FakeAudio;
  g.window = { setInterval: (f: () => void, ms: number) => { const t = setInterval(f, ms); every.push(t); return t; }, clearInterval, setTimeout, clearTimeout, addEventListener: () => {} };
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
  const files = new Set<string>(); const plays: any[] = []; const denied = { denied: true };
  const handle = {
    getDirectoryHandle: async () => handle,
    getFileHandle: async (name: string) => {
      if (slow.files.get(name)) await new Promise((r) => setTimeout(r, slow.files.get(name)));
      if (!files.has(name)) throw new DOMException('gone', 'NotFoundError');
      return { getFile: async () => Object.assign(new Blob([name]), { fname: name }) };
    },
  };
  const lib = { tracks: [] as unknown[], folders: [{ id: 'f', name: 'Music', handle, access: 'granted' }, { id: 'p', name: 'Closed', handle: denied, access: 'prompt' }] };
  return { FakeAudio, meta, db, files, lib, slow, plays, every };
});

vi.mock('@/library/store', () => ({
  libraryDb: async () => h.db,
  libraryStore: { get: () => h.lib },
  sessionFiles: new Map(),
  keyOfCopy: () => null, coverUrl: async () => null,
}));
vi.mock('@/library/db', () => ({
  logPlay: async (_d: unknown, row: any) => { h.plays.push(row);
    if (h.slow.failLog) throw new Error('QuotaExceededError');
  },
}));
vi.mock('@/player/fx', () => ({ createFx: () => ({ apply() {}, input: {}, output: { connect() {} } }), probeFx: () => {}, probePitch: () => {} }));
vi.mock('@/player/sound', () => ({ sound: { get: () => ({}), subscribe: () => () => {} } }));
vi.mock('@theclearsky/easy-folder-management-ui', () => ({ folderPermission: async (hd: any) => (hd.denied ? 'prompt' : 'granted') }));

const track = (n: string): Track => ({ folderId: 'f', fileKey: `${n}.mp3`, title: `Song ${n}`, artist: 'X', featuring: [], durationMs: 200_000, trackKey: n, coverId: null, album: null }) as unknown as Track;
const id = (n: string) => `f\u0000${n}.mp3`;
const flush = async (ms = 0) => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, ms ? ms / 20 : 0));
};

type PlayerMod = typeof import('@/player/player');
let P: PlayerMod;
const closed = (n: string): Track => ({ ...track(n), folderId: 'p' }) as Track;
const cid = (n: string) => `p\u0000${n}.mp3`;
const A = () => h.FakeAudio.last!;
const held = () => A().src.replace('blob:', '');
beforeEach(async () => {
  // The player of the test before still saves its queue (every 5 s, and 120 ms after a change): stop it, let it finish.
  for (const t of h.every.splice(0)) clearInterval(t);
  await new Promise((r) => setTimeout(r, 150));
  vi.resetModules();
  h.meta.clear(); h.files.clear(); h.plays.length = 0; h.slow.files.clear(); h.slow.play = 0; h.slow.failLog = false;
  for (const n of ['S1', 'S3', 'S5']) h.files.add(`${n}.mp3`);
  h.lib.tracks = [...['S1', 'S3', 'S5'].map(track), closed('C1')];
  P = await import('@/player/player');
});
const now = () => { const s = P.playerStore.get(); return { title: s.track?.title, playing: s.playing, error: s.error, notice: s.notice?.text ?? null, held: held(), elPaused: A().paused }; };

describe('player: songs that cannot be played', () => {
  it('a song whose folder is closed: the old song stops, and the toast offers to reconnect', async () => {
    await P.player.playList([id('S1')], 0, 'songs', { label: 'a' });
    await P.player.playList([cid('C1')], 0, 'songs', { label: 'b' });
    await flush();
    expect(now()).toMatchObject({ title: 'Song C1', playing: false, held: '', elPaused: true });
    expect(P.playerStore.get().notice).toMatchObject({ text: expect.stringContaining('permission'), folderId: 'p' });
  });
  it('the same while paused: Play does not go on with the old file', async () => {
    await P.player.playList([id('S1')], 0, 'songs', { label: 'a' });
    P.player.pause(); await flush();
    await P.player.playList([cid('C1')], 0, 'songs', { label: 'b' });
    await P.player.toggle(); await flush(60);
    expect(now()).toMatchObject({ title: 'Song C1', playing: false, held: '', elPaused: true });
    await P.player.playList([id('S3')], 0, 'songs', { label: 'c' }); await flush();
    expect(h.plays.map((r: any) => r.trackKey)).not.toContain('C1');
  });
  it('a song whose folder is closed is passed over when the music moves on by itself, and it is said', async () => {
    await P.player.playList([id('S1'), cid('C1'), id('S3')], 0, 'songs', { label: 'a' });
    A().paused = true; A().fire('pause'); A().fire('ended'); await flush();
    expect(P.playerStore.get().queue.current).toBe(id('S3'));
    expect(now()).toMatchObject({ playing: true, notice: expect.stringContaining('skipped') });
  });
  it('two quick taps while the log write is slow: the last one wins', async () => {
    await P.player.playList([id('S1')], 0, 'songs', { label: 'a' }); await flush(60);
    const del = h.db.delete; h.db.delete = async (s: string, k: string) => { await new Promise((r) => setTimeout(r, 60)); return del(s, k); };
    const a = P.player.playList([id('S3')], 0, 'songs', { label: 'tap 1' });
    const b = P.player.playList([id('S5')], 0, 'songs', { label: 'tap 2' });
    await Promise.all([a, b]); await flush(100); h.db.delete = del;
    expect(now().title).toBe('Song S5');
  });
  it('Repeat all with only songs that cannot be played comes to a stop', async () => {
    // (as a browser does it: play() is refused, no 'playing' ever comes)
    const proto = h.FakeAudio.prototype as any; const real = proto.play;
    proto.play = () => Promise.reject(new DOMException('no decoder', 'NotSupportedError'));
    await P.player.playList([id('S1'), id('S3')], 0, 'songs', { label: 'a' });
    P.player.repeat('all');
    A().paused = false;
    const seen: unknown[] = [];
    for (let i = 0; i < 3; i++) { A().paused = false; A().fire('error'); await flush(); seen.push(P.playerStore.get().queue.current); }
    proto.play = real;
    expect(now()).toMatchObject({ playing: false, notice: 'None of these songs can be played here' });
  });
  it('the folder is linked again (new ids): the saved queue finds its songs', async () => {
    await P.player.playList([id('S1'), id('S3'), id('S5')], 0, 'songs', { label: 'a' }); await flush();
    h.meta.set('resume', { queue: structuredClone(P.playerStore.get().queue), position: 10 });
    h.meta.set('resumeKeys', Object.fromEntries(['S1', 'S3', 'S5'].map((n) => [id(n), n]))); // (the app saves them with the list)
    h.lib.tracks = ['S1', 'S3', 'S5'].map((n) => ({ ...track(n), folderId: 'f2' }));
    vi.resetModules(); P = await import('@/player/player');
    await P.restoreResume(); await flush();
    const s = P.playerStore.get();
    expect([s.track?.title, s.position, s.queue.items.map((x) => x.id.split('\u0000')[0])]).toEqual(['Song S1', 10, ['f2', 'f2', 'f2']]);
  });
  const silentSetup = async (videoPlay: (v: any) => Promise<void>) => {
    const node = (): any => new Proxy(function () {}, { get: (_t, k) => (k === 'gain' ? { value: 1 } : k === 'then' ? undefined : typeof k === 'string' && /Size|Constant|Count|Mode|Interp/.test(k) ? 0 : () => {}), set: () => true });
    const act = { hasBeenActive: false };
    class Ctx { state = 'running'; sampleRate = 48000; destination = {}; addEventListener() {} resume() { return Promise.resolve(); }
      createMediaElementSource() { return node(); } createGain() { return node(); } createAnalyser() { return node(); } createChannelSplitter() { return node(); } }
    vi.stubGlobal('AudioContext', Ctx);
    vi.stubGlobal('MediaStream', class { t: any[]; constructor(t: any[]) { this.t = t; } getAudioTracks() { return this.t; } });
    vi.stubGlobal('navigator', { userActivation: act, language: 'en', userAgent: 'x' });
    const doc = (globalThis as any).document; const realCreate = doc.createElement;
    const tracks: any[] = []; let onTrack = () => {}; let video: any;
    const touch: Record<string, (() => void)[]> = {}; const w = (globalThis as any).window; const realAdd = w.addEventListener, realRem = w.removeEventListener;
    w.addEventListener = (ev: string, f: () => void) => (touch[ev] ??= []).push(f); w.removeEventListener = () => {};
    vi.resetModules(); P = await import('@/player/player');
    const proto = h.FakeAudio.prototype as any; const realPlay = proto.play;
    proto.play = function () { return this.muted ? videoPlay(this) : act.hasBeenActive ? realPlay.call(this) : Promise.reject(new DOMException('no gesture', 'NotAllowedError')); };
    
    doc.createElement = () => { video = new (h.FakeAudio as any)(); video.captureStream = () => ({ getAudioTracks: () => tracks, addEventListener: (_e: string, f: () => void) => (onTrack = f) }); return video; };
    P.setOthersListen(true);
    return { act, realPlay, touchPage: () => { act.hasBeenActive = true; for (const f of touch.click ?? []) f(); }, live: () => { tracks.push({ readyState: 'live' }); onTrack(); }, video: () => video,
      undo: () => { proto.play = realPlay; doc.createElement = realCreate; w.addEventListener = realAdd; w.removeEventListener = realRem; vi.unstubAllGlobals(); } };
  };
  it('a touch before the silent start is ready does not leave the page mute', async () => {
    const x = await silentSetup((v) => x.realPlay.call(v));
    await P.player.playList([id('S1')], 0, 'songs', { label: 'a' }); await flush();
    x.touchPage(); x.live(); await flush();
    P.player.pause(); await flush(); await P.player.toggle(); await flush();
    await P.player.playList([id('S3')], 0, 'songs', { label: 'b' }); await flush();
    const m = x.video().muted; x.undo(); expect(m).toBe(false);
  });
  it('a paused song that fails does not start the next one', async () => {
    await P.player.playList([id('S1'), id('S3')], 0, 'songs', { label: 'a' }); await flush();
    P.player.pause(); await flush();
    expect(P.playerStore.get().playing).toBe(false);
    A().fire('error'); await flush();
    expect(now()).toMatchObject({ title: 'Song S1', playing: false, elPaused: true });
  });
  it('the same right after a reload', async () => {
    await P.player.playList([id('S1'), id('S3')], 0, 'songs', { label: 'a' }); await flush();
    h.meta.set('resume', { queue: structuredClone(P.playerStore.get().queue), position: 10 });
    vi.resetModules(); P = await import('@/player/player');
    await P.restoreResume(); await flush();
    expect(now()).toMatchObject({ title: 'Song S1', playing: false, elPaused: true });
    A().fire('error'); await flush();
    expect(now()).toMatchObject({ title: 'Song S1', playing: false });
  });
});
