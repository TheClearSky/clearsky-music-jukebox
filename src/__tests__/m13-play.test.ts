import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@/library/model';
import type { OwnerSound, SessionTrack } from '@/player/sessionTrack';

/**
 * M13 WP-D on the REAL player (a fake <audio> and a fake AudioContext; made-up songs only):
 *  - sourceFor: a library song -> a Blob URL; a session song -> the session provider (none = unplayable 'gone')
 *  - the owner's sound replaces this device's own while a session song plays (fx chain + the speed owner), a newer
 *    owner version is applied live, and this device's own sound comes back afterwards
 *  - session mode sets the own queue aside (T6) and gives it back paused on leave; a reload finds the own queue
 *  - unplayable on this device: skipped with a note, reported by the provider
 *  - play log rows of session songs are marked inSession (Q6 A); own songs are not
 *  - flag off (no provider ever registered): the player is exactly as before
 */
const h = vi.hoisted(() => {
  type Fn = () => void;
  class FakeAudio {
    static last: FakeAudio | null = null;
    src = '';
    currentTime = 0;
    paused = true;
    ended = false;
    seeking = false;
    readyState = 4;
    duration = 200;
    playbackRate = 1;
    defaultPlaybackRate = 1;
    preservesPitch = true;
    volume = 1;
    preload = '';
    error = null;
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
    removeAttribute(a: string) {
      if (a === 'src') this.src = '';
    }
    load() {}
    pause() {
      if (this.paused) return;
      this.paused = true;
      this.fire('pause');
    }
    play() {
      this.paused = false;
      this.fire('play');
      this.fire('playing');
      return Promise.resolve();
    }
  }
  const node = (): Record<string, unknown> => {
    const n: Record<string, unknown> = { gain: { value: 1 }, fftSize: 0, smoothingTimeConstant: 0, channelCount: 2, channelCountMode: '', channelInterpretation: '' };
    n.connect = (x: unknown) => x;
    n.disconnect = () => {};
    return n;
  };
  class FakeCtx {
    state = 'running';
    sampleRate = 48000;
    baseLatency = 0;
    currentTime = 0;
    destination = node();
    addEventListener() {}
    resume() {
      return Promise.resolve();
    }
    createMediaElementSource = node;
    createGain = node;
    createAnalyser = node;
    createChannelSplitter = node;
  }
  const applied: unknown[] = [];
  const snd = { value: { on: true, speed: 1.25, keepPitch: false, preset: 'nightcore', reverb: 0 } as Record<string, unknown>, ls: new Set<() => void>() };
  const g = globalThis as Record<string, unknown>;
  URL.createObjectURL = (b: Blob) => `blob:${(b as Blob & { fname?: string }).fname ?? ''}`;
  URL.revokeObjectURL = () => {};
  g.Audio = FakeAudio;
  g.AudioContext = FakeCtx;
  g.MediaMetadata = class {
    constructor(public init: unknown) {}
  };
  g.window = { setInterval, clearInterval, setTimeout, clearTimeout, addEventListener: () => {} };
  g.document = { addEventListener: () => {}, hidden: false, visibilityState: 'visible' };
  g.localStorage = { getItem: () => null, setItem: () => {} };
  g.matchMedia = () => ({ matches: false });
  g.screen = { width: 1280, height: 800 };
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });
  const meta = new Map<string, unknown>();
  const rows: Record<string, unknown>[] = [];
  const db = { put: async (_s: string, v: unknown, k: string) => void meta.set(k, v), get: async (_s: string, k: string) => meta.get(k), delete: async (_s: string, k: string) => void meta.delete(k) };
  const handle = {
    getDirectoryHandle: async () => handle,
    getFileHandle: async (name: string) => ({ getFile: async () => Object.assign(new Blob([name]), { fname: name }) }),
  };
  const lib = { tracks: [] as unknown[], folders: [{ id: 'f', name: 'Music', handle, access: 'granted' }] };
  return { FakeAudio, snd, meta, db, lib, applied, rows };
});

vi.mock('@/library/store', () => ({ libraryDb: async () => h.db, libraryStore: { get: () => h.lib }, sessionFiles: new Map(), coverUrl: async () => null }));
vi.mock('@/library/db', () => ({ logPlay: async (_d: unknown, row: Record<string, unknown>) => void h.rows.push(row) }));
vi.mock('@/player/fx', () => ({
  createFx: () => ({ input: {}, output: { connect: (x: unknown) => x }, apply: (s: unknown) => void h.applied.push(s), response: () => new Float32Array(0), ready: Promise.resolve(false) }),
  probeFx: () => {},
  probePitch: () => {},
}));
vi.mock('@/player/sound', () => ({
  FLAT: { on: true, speed: 1, keepPitch: true, preset: 'flat', reverb: 0 },
  sound: {
    get: () => h.snd.value,
    subscribe: (l: () => void) => (h.snd.ls.add(l), () => h.snd.ls.delete(l)),
    set: (p: Record<string, unknown>) => {
      h.snd.value = { ...h.snd.value, ...p };
      for (const l of h.snd.ls) l();
    },
  },
}));
vi.mock('@theclearsky/easy-folder-management-ui', () => ({ folderPermission: async () => 'granted' }));

const track = (n: string): Track => ({ folderId: 'f', fileKey: `${n}.mp3`, title: `Tune ${n}`, artist: 'Test Ensemble', featuring: [], durationMs: 200_000, trackKey: `test ensemble|tune ${n.toLowerCase()}|50`, coverId: null, album: null }) as unknown as Track;
const id = (n: string) => `f\u0000${n}.mp3`;
const remote = (sid: string, p: Partial<SessionTrack> = {}): SessionTrack => ({
  sid,
  trackKey: `kestrel vane|harbour ${sid}|45`,
  title: `Harbour ${sid}`,
  artist: 'Kestrel Vane',
  album: null,
  durationMs: 180_000,
  owner: 'host-1',
  ownerName: 'Desk PC',
  size: 4000,
  mime: 'audio/ogg',
  codec: 'opus',
  hash: 'a'.repeat(64),
  snd: { ref: 'snd-owner1', ver: 2 },
  ...p,
});
const SLOWED = { on: true, speed: 0.85, keepPitch: false, preset: 'slowed', reverb: 0.4 };
const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('M13 WP-D: the player plays songs it does not own', () => {
  let P: typeof import('@/player/player');
  let T: typeof import('@/player/sessionTrack');
  const sources: string[] = [];
  let ownerVer = 2;
  let failWith: string | null = null;
  beforeEach(async () => {
    vi.resetModules();
    h.snd.value = { on: true, speed: 1.25, keepPitch: false, preset: 'nightcore', reverb: 0 };
    h.snd.ls.clear();
    h.applied.length = 0;
    h.rows.length = 0;
    h.meta.clear();
    h.lib.tracks = ['A', 'B', 'C'].map(track);
    sources.length = 0;
    ownerVer = 2;
    failWith = null;
    P = await import('@/player/player');
    T = await import('@/player/sessionTrack');
  });
  const el = () => h.FakeAudio.last!;
  const provide = () =>
    T.setSessionProvider({
      async source(t) {
        if (failWith) throw new T.SessionUnplayable(failWith as 'format');
        sources.push(t.sid);
        return { url: `/clearsky-music-jukebox/session/${t.sid}`, kind: 'sw', revoke: () => {} };
      },
      async sound(t): Promise<OwnerSound> {
        return { sid: t.sid, owner: t.owner, name: t.ownerName, ver: ownerVer, sound: SLOWED as never };
      },
    });

  it('sourceFor: a library song -> its Blob URL; a session song -> the provider; no provider -> unplayable (gone)', async () => {
    expect(await P.sourceFor(track('A'))).toMatchObject({ url: 'blob:A.mp3', kind: 'file' });
    await expect(P.sourceFor(remote('s1'))).rejects.toMatchObject({ why: 'gone' });
    provide();
    expect(await P.sourceFor(remote('s1'))).toMatchObject({ url: '/clearsky-music-jukebox/session/s1', kind: 'sw' });
    expect(T.isSessionTrack(remote('x'))).toBe(true);
    expect(T.isSessionTrack(track('A'))).toBe(false);
    expect(T.sidOfId(T.sessionTrackId('abcd'))).toBe('abcd');
    expect(T.isSessionId(id('A'))).toBe(false);
    expect((await import('@/library/search')).trackId(T.viewTrack(remote('q1')))).toBe(T.sessionTrackId('q1'));
  });

  it('2027-01-03 an Android phone in a session: the song goes straight to the phone, with volume and fades; an effect brings Web Audio, as does any other device', async () => {
    const g = globalThis as unknown as { AudioContext: new () => object; navigator: { userAgent?: string } }, Real = g.AudioContext;
    let made = 0;
    g.AudioContext = class extends Real { constructor() { super(); made++; } };
    g.navigator.userAgent = 'Mozilla/5.0 (Linux; Android 10; K) Chrome/159.0.0.0 Mobile Safari/537.36';
    const sound: { value: unknown } = { value: { on: true, speed: 1, keepPitch: true, preset: 'flat', reverb: 0 } };
    try {
      T.setSessionProvider({ async source(t) { return { url: `/s/${t.sid}`, kind: 'sw', revoke: () => {} }; }, async sound(t): Promise<OwnerSound> { return { sid: t.sid, owner: t.owner, name: t.ownerName, ver: 1, sound: sound.value as never }; } });
      T.setSessionGovernor({ request: () => {} });
      expect(await T.getSessionPlayer()!.syncLoad(remote('s1'), 0)).toBe(true);
      expect(await T.getSessionPlayer()!.syncPlay()).toBe(true);
      await flush();
      expect([made, el().paused]).toEqual([0, false]);
      P.player.setVolume(0.5);
      expect(el().volume).toBeCloseTo(0.5);
      T.getSessionPlayer()!.syncFade!(0);
      expect(el().volume).toBe(0);
      T.getSessionPlayer()!.syncFade!(null);
      P.player.night(0.5, 0);
      expect(el().volume).toBeCloseTo(0.25);
      P.player.night(1, 0);
      sound.value = { on: true, speed: 1, keepPitch: true, preset: 'hall', reverb: 0.4 };
      expect(await T.getSessionPlayer()!.syncLoad(remote('s2'), 0)).toBe(true);
      await T.getSessionPlayer()!.syncPlay();
      await flush();
      expect(made).toBeGreaterThan(0); // (this fake has no filters: it is tried again)
    } finally {
      T.setSessionGovernor(null);
      g.AudioContext = Real;
      delete g.navigator.userAgent;
    }
  });
  it("the owner's sound plays instead of this device's own (fx + speed), live updates apply, own sound comes back after", async () => {
    provide();
    await P.player.playList(['A', 'B', 'C'].map(id), 1, 'songs', { label: 'My list' });
    expect(el().playbackRate).toBe(1.25); // this device's own Nightcore
    const ownQueue = P.playerStore.get().queue;
    el().currentTime = 42;

    await P.player.playSession([remote('s1'), remote('s2')], 0);
    const st = P.playerStore.get();
    expect(st.sessionMode).toBe(true);
    expect(st.session?.sid).toBe('s1');
    expect(st.track?.title).toBe('Harbour s1');
    expect(el().src).toBe('/clearsky-music-jukebox/session/s1');
    expect(st.ownerSound).toMatchObject({ name: 'Desk PC', ver: 2 });
    // The owner's speed through the ONE rate owner; the owner's effects on the chain.
    expect([el().playbackRate, el().defaultPlaybackRate, el().preservesPitch]).toEqual([0.85, 0.85, false]);
    expect(h.applied.at(-1)).toMatchObject({ preset: 'slowed', reverb: 0.4 });
    expect(P.heardSound()).toMatchObject({ speed: 0.85 });
    // This device's own settings are untouched, and changing them now does not reach the song.
    expect(h.snd.value).toMatchObject({ speed: 1.25, preset: 'nightcore' });
    (await import('@/player/sound')).sound.set({ speed: 1.4 });
    expect(el().playbackRate).toBe(0.85);
    expect(h.applied.at(-1)).toMatchObject({ preset: 'slowed' });
    // The owner changes its sound (a new version): applied while it plays; a stale sid is ignored.
    T.getSessionPlayer()!.setOwnerSound({ sid: 's1', owner: 'host-1', name: 'Desk PC', ver: 3, sound: { ...SLOWED, speed: 0.9, reverb: 0.6 } as never });
    expect(el().playbackRate).toBe(0.9);
    expect(h.applied.at(-1)).toMatchObject({ reverb: 0.6 });
    T.getSessionPlayer()!.setOwnerSound({ sid: 'other', owner: 'host-1', name: 'Desk PC', ver: 4, sound: SLOWED as never });
    expect(el().playbackRate).toBe(0.9);
    // A reload while the session queue plays finds this device's own queue.
    P.player.toggle();
    await flush();
    await new Promise((r) => setTimeout(r, 150));
    expect((h.meta.get('resume') as { queue: unknown }).queue).toEqual(ownQueue);

    // Leave: the own queue is back, paused where it was, with this device's own sound.
    await P.player.leaveSession();
    const back = P.playerStore.get();
    expect(back.sessionMode).toBe(false);
    expect(back.session).toBeNull();
    expect(back.ownerSound).toBeNull();
    expect(back.queue).toEqual(ownQueue);
    expect(back.track?.title).toBe('Tune B');
    expect(back.playing).toBe(false);
    expect(el().src).toBe('blob:B.mp3');
    expect(el().currentTime).toBe(42);
    expect(el().playbackRate).toBe(1.4);
    expect(h.applied.at(-1)).toMatchObject({ preset: 'nightcore', speed: 1.4 });
    expect(T.getSessionPlayer()!.inSession()).toBe(false);
  });

  it('the session queue: Next moves to the next session song; Repeat and Shuffle start off (P12); own songs leave session mode', async () => {
    provide();
    await P.player.playList(['A', 'B'].map(id), 0, 'songs');
    P.player.repeat('one');
    P.player.shuffle(true);
    await P.player.playSession([remote('s1'), remote('s2')], 0);
    expect(P.playerStore.get().queue).toMatchObject({ repeat: 'off', shuffle: false });
    await P.player.next();
    await flush();
    expect(P.playerStore.get().session?.sid).toBe('s2');
    expect(sources).toEqual(['s1', 's2']);
    // P5: tapping one of this device's own songs leaves the session's queue: the own queue (with its Repeat) is back.
    await P.player.playList(['A', 'B'].map(id), 1, 'songs');
    const st = P.playerStore.get();
    expect(st.sessionMode).toBe(false);
    expect(st.ownerSound).toBeNull();
    expect(st.queue.repeat).toBe('one');
    expect(el().src).toBe('blob:B.mp3');
    expect(el().playbackRate).toBe(1.25);
  });

  it('unplayable on this device: skipped with a note, the next session song plays', async () => {
    provide();
    failWith = 'format';
    await P.player.playSession([remote('bad'), remote('s2')], 0);
    await flush();
    // both fail while failWith is set: the session stops, nothing plays, one note per song
    expect(P.playerStore.get().notice?.text).toMatch(/can't play on this device, skipped/);
    failWith = null;
    await P.player.playSession([remote('s3'), remote('s4')], 0);
    expect(P.playerStore.get().session?.sid).toBe('s3');
    // turns out unplayable while it plays (e.g. the whole-file hash differs): it is skipped
    T.getSessionPlayer()!.markUnplayable('s3', 'hash');
    await flush();
    await new Promise((r) => setTimeout(r, 20));
    await flush();
    expect(P.playerStore.get().session?.sid).toBe('s4');
  });

  it('play log (Q6 A): a session song is logged by its trackKey, marked inSession; an own song is not', async () => {
    provide();
    await P.player.playList(['A'].map(id), 0, 'songs');
    await new Promise((r) => setTimeout(r, 15));
    await P.player.playSession([remote('s1')], 0);
    await new Promise((r) => setTimeout(r, 15));
    expect(T.isSessionKey(remote('s1').trackKey)).toBe(true);
    await P.player.leaveSession();
    expect(T.isSessionKey(remote('s1').trackKey)).toBe(false);
    expect(h.rows.map((r) => [r.trackKey, r.inSession ?? null])).toEqual([
      [track('A').trackKey, null],
      [remote('s1').trackKey, true],
    ]);
  });

  it('flag off: with no provider ever registered, the player is as before (own sound, no session state)', async () => {
    await P.player.playList(['A', 'B'].map(id), 0, 'songs');
    const st = P.playerStore.get();
    expect([st.session, st.ownerSound, st.sessionMode]).toEqual([null, null, false]);
    expect(P.heardSound()).toBe(h.snd.value);
    expect(el().playbackRate).toBe(1.25);
    expect(h.applied.at(-1)).toBe(h.snd.value);
    expect(T.getSessionProvider()).toBeNull();
    await P.player.leaveSession(); // nothing to do outside session mode
    expect(P.playerStore.get().queue).toEqual(st.queue);
    expect(el().src).toBe('blob:A.mp3');
  });

  it('a song that cannot be had: the song before does not play on under its title (2027-01-01)', async () => {
    provide();
    await P.player.playSession([remote('s1')], 0);
    expect(el().src).toContain('/session/s1');
    failWith = 'fetch';
    await P.player.playSession([remote('s2')], 0);
    expect(el().src).not.toContain('/session/s1');
    expect(T.getSessionPlayer()!.media().sid).not.toBe('s2'); // (it is not in the element)
  });
});
