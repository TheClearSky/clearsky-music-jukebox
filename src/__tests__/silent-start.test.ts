import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@/library/model';

/*
 * The silent start (src/player/player.ts): a reloaded host page nobody touched plays muted for its guests; the first
 * touch must ALWAYS bring the sound back (review 2026-12-20, M9). Audio, storage and folders are fakes.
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
  return { FakeAudio, meta, db, files, lib, slow, plays };
});

vi.mock('@/library/store', () => ({
  libraryDb: async () => h.db,
  libraryStore: { get: () => h.lib },
  sessionFiles: new Map(),
  coverUrl: async () => null,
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
beforeEach(async () => {
  vi.resetModules();
  h.meta.clear(); h.files.clear(); h.plays.length = 0; h.slow.files.clear(); h.slow.play = 0; h.slow.failLog = false;
  for (const n of ['S1', 'S3', 'S5']) h.files.add(`${n}.mp3`);
  h.lib.tracks = [...['S1', 'S3', 'S5'].map(track), closed('C1')];
  P = await import('@/player/player');
});

describe('silent start', () => {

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
    proto.removeAttribute ??= () => {};
    doc.createElement = () => { video = new (h.FakeAudio as any)(); video.captureStream = () => ({ getAudioTracks: () => tracks, addEventListener: (_e: string, f: () => void) => (onTrack = f) }); return video; };
    P.setOthersListen(true);
    return { act, realPlay, touchPage: () => { act.hasBeenActive = true; for (const f of touch.click ?? []) f(); }, live: () => { tracks.push({ readyState: 'live' }); onTrack(); }, video: () => video,
      undo: () => { proto.play = realPlay; doc.createElement = realCreate; w.addEventListener = realAdd; w.removeEventListener = realRem; vi.unstubAllGlobals(); } };
  };
  it('plays muted, and a touch after the stream exists unmutes', async () => {
    const x = await silentSetup((v) => x.realPlay.call(v));
    await P.player.playList([id('S1')], 0, 'songs', { label: 'a' });
    x.live();
    await flush();
    expect(P.playerStore.get().silent).toBeGreaterThan(0);
    expect(P.playerStore.get().playing).toBe(true);
    expect(x.video().muted).toBe(true);
    x.touchPage();
    await flush();
    const out = [x.video().muted, P.playerStore.get().silent];
    x.undo();
    expect(out).toEqual([false, 0]);
  });
  it('a touch BEFORE the stream exists unmutes too, and the late stream changes nothing', async () => {
    const x = await silentSetup((v) => x.realPlay.call(v));
    await P.player.playList([id('S1')], 0, 'songs', { label: 'a' });
    await flush();
    x.touchPage();
    x.live();
    await flush();
    const out = [x.video().muted, P.playerStore.get().silent];
    x.undo();
    expect(out).toEqual([false, 0]);
  });
  it('a refused muted start does not leave the page muted after a touch', async () => {
    const x = await silentSetup(() => Promise.reject(new DOMException('no', 'NotAllowedError')));
    await P.player.playList([id('S1')], 0, 'songs', { label: 'a' });
    await flush();
    expect(P.playerStore.get().playing).toBe(false);
    x.touchPage();
    await flush();
    await P.player.toggle();
    await flush();
    const out = [x.video().muted, P.playerStore.get().playing];
    x.undo();
    expect(out).toEqual([false, true]);
  });
});
