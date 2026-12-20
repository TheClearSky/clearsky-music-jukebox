import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@/library/model';
import type { OwnerSound, SessionTrack } from '@/player/sessionTrack';
import { rateTarget } from '@/player/rate';

/**
 * M13 WP-E on the REAL player (the WP-D harness: a fake <audio>, a fake AudioContext; made-up songs only):
 *  - the sync engine's hands (syncLoad / syncPlay / syncSeek / syncPause / media): a session song loads PAUSED at a
 *    position with the owner's sound; the play log row opens only when it starts
 *  - the drift nudge is composed with the OWNER's speed by rate.ts (the one writer), and reset with a new file
 *  - governed: in a synced session the player's controls are requests (the element is not touched) and `ended` does
 *    not move the queue (P13); own songs are never governed
 *  - WP-D open item 3: the owner's sound ends when the session queue ends (ungoverned) / on idle (governed)
 *  - flag off: no governor, nothing routed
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
vi.mock('@/player/sound', async (original) => ({
  SoundSchema: (await original<typeof import('@/player/sound')>()).SoundSchema, // (the sync protocol needs it)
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


describe('M13 WP-E: the player under the sync engine', () => {
  let P: typeof import('@/player/player');
  let T: typeof import('@/player/sessionTrack');
  beforeEach(async () => {
    vi.resetModules();
    h.snd.value = { on: true, speed: 1.25, keepPitch: false, preset: 'nightcore', reverb: 0 };
    h.snd.ls.clear();
    h.applied.length = 0;
    h.rows.length = 0;
    h.meta.clear();
    h.lib.tracks = ['A', 'B', 'C'].map(track);
    P = await import('@/player/player');
    T = await import('@/player/sessionTrack');
    T.setSessionProvider({
      async source(t) {
        return { url: `/clearsky-music-jukebox/session/${t.sid}`, kind: 'sw', revoke: () => {} };
      },
      async sound(t): Promise<OwnerSound> {
        return { sid: t.sid, owner: t.owner, name: t.ownerName, ver: 2, sound: SLOWED as never };
      },
    });
  });
  const el = () => h.FakeAudio.last!;
  const sp = () => T.getSessionPlayer()!;

  it('syncLoad: session mode, the song PAUSED at the position with the owner sound; the log row opens on syncPlay', async () => {
    await P.player.playList(['A', 'B'].map(id), 1, 'songs', { label: 'My list' });
    await new Promise((r) => setTimeout(r, 15));
    el().currentTime = 33;
    const own = P.playerStore.get().queue;
    expect(await sp().syncLoad(remote('s1'), 42.5)).toBe(true);
    const st = P.playerStore.get();
    expect([st.sessionMode, st.session?.sid, st.playing, el().paused, el().currentTime, el().src]).toEqual([true, 's1', false, true, 42.5, '/clearsky-music-jukebox/session/s1']);
    expect(st.queue.label).toBe('the remote mix');
    expect(sp().media()).toMatchObject({ sid: 's1', t: 42.5, paused: true, ready: true, rate: 0.85, keepPitch: false, nudge: 1, ownPlaying: false });
    expect(h.rows).toHaveLength(1); // only the own song's row (closed when the session took over)
    expect(await sp().syncPlay()).toBe(true);
    expect(el().paused).toBe(false);
    await new Promise((r) => setTimeout(r, 15));
    sp().syncSeek(50);
    expect(el().currentTime).toBe(50);
    sp().syncPause();
    expect(el().paused).toBe(true);
    // a second song: the first one's row closes, the own queue is still the one set aside
    expect(await sp().syncLoad(remote('s2'), 0)).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(h.rows.map((r) => [r.trackKey, r.inSession ?? null])).toEqual([
      [track('B').trackKey, null],
      [remote('s1').trackKey, true],
    ]);
    await P.player.leaveSession();
    expect(P.playerStore.get().queue).toEqual(own);
  });

  it("the nudge is composed with the owner's speed by rate.ts (one writer), and a new file resets it", async () => {
    await sp().syncLoad(remote('s1'), 0);
    expect([el().playbackRate, el().preservesPitch]).toEqual([0.85, false]);
    sp().setNudge(1.01);
    const want = rateTarget({ on: true, speed: 0.85, keepPitch: false }, 1.01);
    expect([el().playbackRate, el().defaultPlaybackRate, el().preservesPitch]).toEqual([want.rate, want.rate, false]);
    expect(sp().media()).toMatchObject({ rate: 0.85, nudge: 1.01 });
    sp().setNudge(1.2); // beyond NUDGE_MAX: bounded by rate.ts
    expect(el().playbackRate).toBe(rateTarget({ on: true, speed: 0.85, keepPitch: false }, 1.05).rate);
    sp().setNudge(0.97);
    await sp().syncLoad(remote('s2'), 0); // a new file: the nudge belonged to the old one
    expect([el().playbackRate, sp().media().nudge]).toEqual([0.85, 1]);
    sp().setNudge(1.02);
    await P.player.leaveSession(); // own sound back, no nudge left behind
    expect(el().playbackRate).toBe(1.25);
  });

  it('governed: the controls are requests, the element is untouched; ended does not move the queue; own songs are not governed', async () => {
    const asked: [string, number | undefined][] = [];
    T.setSessionGovernor({ request: (op, sec) => void asked.push([op, sec]) });
    // own songs: not governed
    await P.player.playList(['A', 'B'].map(id), 0, 'songs');
    await P.player.toggle();
    expect(asked).toEqual([]);
    expect(el().paused).toBe(true);
    // session song: governed
    await sp().syncLoad(remote('s1'), 10);
    await sp().syncPlay();
    await P.player.toggle();
    P.player.pause();
    await P.player.play();
    P.player.seek(77);
    await P.player.next();
    await P.player.prev();
    expect(asked).toEqual([['toggle', undefined], ['pause', undefined], ['play', undefined], ['seek', 77], ['next', undefined], ['prev', undefined]]);
    expect([el().paused, el().currentTime, P.playerStore.get().session?.sid]).toEqual([false, 10, 's1']);
    // the element ends early (a shorter decode): it waits, the queue does not move (P13)
    el().ended = true;
    el().fire('ended');
    await new Promise((r) => setTimeout(r, 10));
    expect(P.playerStore.get().session?.sid).toBe('s1');
    expect(P.playerStore.get().queue.ended).toBe(false);
    // an element error: this device can't play it; the queue does not move, a reload of it is refused
    el().fire('error');
    await new Promise((r) => setTimeout(r, 10));
    expect(await sp().syncLoad(remote('s1'), 0)).toBe(false);
    T.setSessionGovernor(null);
  });

  it("WP-D item 3: the owner's sound ends when the session queue ends (ungoverned), and on idle (governed)", async () => {
    await P.player.playSession([remote('s1')], 0);
    expect(el().playbackRate).toBe(0.85);
    el().fire('ended');
    await new Promise((r) => setTimeout(r, 20));
    const st = P.playerStore.get();
    expect(st.queue.ended).toBe(true);
    expect(st.ownerSound).toBeNull();
    expect(st.sessionMode).toBe(true); // still in the session, paused at the end
    expect(el().playbackRate).toBe(1.25); // own sound back
    // Play again: the owner's sound comes back with the song
    await P.player.toggle();
    await new Promise((r) => setTimeout(r, 10));
    expect(P.playerStore.get().ownerSound).toMatchObject({ name: 'Desk PC' });
    // governed: the timeline's idle does the same
    T.setSessionGovernor({ request: () => {} });
    await sp().syncLoad(remote('s2'), 0);
    await sp().syncPlay();
    sp().setNudge(1.03);
    sp().syncIdle();
    expect([el().paused, P.playerStore.get().ownerSound, el().playbackRate, sp().media().nudge]).toEqual([true, null, 1.25, 1]);
    T.setSessionGovernor(null);
  });

  it('flag off: no governor ever registered; the controls act on the element as before', async () => {
    expect(T.getSessionGovernor()).toBeNull();
    T.setSessionProvider(null);
    await P.player.playList(['A', 'B'].map(id), 0, 'songs');
    expect(el().paused).toBe(false);
    await P.player.toggle();
    expect(el().paused).toBe(true);
    P.player.seek(12);
    expect(el().currentTime).toBe(12);
    await P.player.next();
    expect(P.playerStore.get().track?.title).toBe('Tune B');
    expect(el().playbackRate).toBe(1.25);
    expect(sp().media()).toMatchObject({ sid: null, ownPlaying: true, nudge: 1 });
  });
});

/* 2026-12-19: "i queued a song from search of guest, it replaced the playlist" / "play next, or add to the end". */
describe('session songs queued behind the own list (real player + real queue engine)', () => {
  let P: typeof import('@/player/player');
  let T: typeof import('@/player/sessionTrack');
  const el = () => h.FakeAudio.last!;
  const settle = () => new Promise((r) => setTimeout(r, 25));
  const cur = () => P.playerStore.get();
  const rowOf = (sid: string) => ({ key: `kestrel vane|harbour ${sid}|45`, title: `Harbour ${sid}`, artist: 'Kestrel Vane', ms: 180_000, src: [{ sid, owner: 'host-1' }] }) as never;
  async function setup(list = ['A', 'B', 'C']) {
    const { createGovernor } = await import('@/together/library/sync');
    const sp = T.getSessionPlayer()!;
    let now = 1000;
    const asked: string[] = [];
    const g = createGovernor({
      now: () => now,
      me: () => 'host',
      members: () => [],
      rowOf: rowOf as never,
      publish: (tl) => {
        const sid = tl.row?.src[0].sid;
        if (tl.phase === 'gate' && sid) (asked.push(sid), void sp.syncLoad(remote(sid), tl.pos).then(() => sp.syncPlay()));
        if (tl.phase === 'idle' && sp.inSession()) sp.syncIdle();
      },
      beat: () => {},
      media: () => sp.media(),
      inSession: () => sp.inSession(),
      ownBusy: () => sp.ownBusy(),
      resumeOwn: () => void sp.resumeOwn(),
      knobs: {},
      log: () => {},
      epoch: 'ep01',
    });
    T.setSessionGovernor({ request: (op, sec) => g.request(op, sec) });
    T.setAfterOwn({ has: g.hasWaiting, start: (at, more) => g.startWaiting(at, more) });
    await P.player.playList(list.map(id), 0, 'songs', { label: 'My list' });
    await settle();
    return { g, asked, sp, tick: (ms: number) => ((now += ms), g.tick()) };
  }
  beforeEach(async () => {
    vi.resetModules();
    h.snd.ls.clear();
    h.rows.length = 0;
    h.meta.clear();
    h.lib.tracks = ['A', 'B', 'C'].map(track);
    P = await import('@/player/player');
    T = await import('@/player/sessionTrack');
    T.setSessionProvider({ source: async (t) => ({ url: `/s/${t.sid}`, kind: 'sw', revoke: () => {} }), sound: async () => null });
  });

  it('Play next: nothing changes now; after the playing song it plays, then the own list goes on with its next song', async () => {
    const { g, asked } = await setup();
    const before = cur().queue;
    g.enqueue([rowOf('s1')], 'next');
    await settle();
    expect(asked).toEqual([]);
    expect(cur().queue).toBe(before); // the playlist is untouched
    expect([cur().track?.title, cur().playing]).toEqual(['Tune A', true]);
    expect(g.timeline()).toMatchObject({ phase: 'idle', nx: 's1' });
    el().fire('ended');
    await settle();
    expect([cur().session?.sid, cur().sessionMode, el().paused]).toEqual(['s1', true, false]);
    expect(g.timeline().back).toBe(true);
    g.request('next'); // the session song is over
    await settle();
    expect([cur().sessionMode, cur().track?.title, cur().playing, el().paused]).toEqual([false, 'Tune B', true, false]);
    expect(cur().queue.remaining).toEqual([id('C')]);
    expect(cur().queue.label).toBe('My list');
  });

  it('Next reaches a waiting song too; two songs keep their order', async () => {
    const { g, asked } = await setup();
    g.enqueue([rowOf('s2')], 'next');
    g.enqueue([rowOf('s1')], 'next');
    await P.player.next();
    await settle();
    expect(cur().session?.sid).toBe('s1');
    g.request('next');
    await settle();
    expect(asked).toEqual(['s1', 's2']);
    g.request('next');
    await settle();
    expect(cur().track?.title).toBe('Tune B');
  });

  it('Add to end: plays when the own list is over; nothing is cut off', async () => {
    const { g, asked } = await setup(['A', 'B']);
    g.enqueue([rowOf('s1')], 'end');
    await P.player.next();
    await settle();
    expect([asked, cur().track?.title]).toEqual([[], 'Tune B']);
    el().fire('ended');
    await settle();
    expect(asked).toEqual(['s1']);
    expect(g.timeline().back).toBeUndefined(); // nothing of the own list is left
  });

  it('Add to end while a queued song plays still means after the own list', async () => {
    const { g } = await setup(['A', 'B']);
    g.enqueue([rowOf('s1')], 'next');
    await P.player.next();
    await settle();
    g.enqueue([rowOf('s2')], 'end');
    g.request('next');
    await settle();
    expect(cur().track?.title).toBe('Tune B');
    await P.player.next();
    await settle();
    expect(cur().session?.sid).toBe('s2');
  });

  it('the host picks its own song while a queued one plays: that is what plays', async () => {
    const { g, tick } = await setup();
    g.enqueue([rowOf('s1')], 'next');
    await P.player.next();
    await settle();
    g.onSt('host', { epoch: 'ep01', seq: g.timeline().seq, state: 'ready', rtt: 0, drift: null });
    await settle();
    await P.player.playList(['C'].map(id), 0, 'songs', { label: 'Other' });
    await settle();
    tick(250);
    await settle();
    expect([g.timeline().phase, cur().track?.title, cur().queue.label]).toEqual(['idle', 'Tune C', 'Other']);
  });
});

/* 2026-12-19, the phone test of release 3. */
describe('phone: Play from the notification, and the song length on Next', () => {
  let P: typeof import('@/player/player');
  const Ctx = (globalThis as unknown as { AudioContext: { prototype: { resume: () => Promise<void> } } }).AudioContext;
  const real = Ctx.prototype.resume;
  beforeEach(async () => {
    vi.resetModules();
    h.snd.ls.clear();
    h.lib.tracks = ['A', 'B'].map(track);
    P = await import('@/player/player');
    Ctx.prototype.resume = real;
  });
  it.each([
    ['never answers', () => new Promise<void>(() => {})],
    ['is refused', () => Promise.reject(new Error('interrupted'))],
  ])('the song starts although the sound system %s', async (_n, resume) => {
    await P.player.playList(['A', 'B'].map(id), 0, 'songs');
    await new Promise((r) => setTimeout(r, 15));
    P.player.pause();
    const c = (h.FakeAudio.last as unknown as object) && Ctx.prototype;
    Object.defineProperty(c, 'state', { get: () => 'interrupted', set: () => {}, configurable: true });
    Ctx.prototype.resume = resume;
    void P.player.play();
    await new Promise((r) => setTimeout(r, 15));
    expect(h.FakeAudio.last!.paused).toBe(false);
    delete (c as { state?: unknown }).state;
    Ctx.prototype.resume = real;
  });
  it('a new song has its own length at once, and late news of the old file is ignored', async () => {
    h.lib.tracks = [track('A'), { ...track('B'), durationMs: 90_000 }];
    await P.player.playList(['A', 'B'].map(id), 0, 'songs');
    await new Promise((r) => setTimeout(r, 15));
    const seen: [string | undefined, number][] = [];
    const off = P.playerStore.subscribe(() => void seen.push([P.playerStore.get().track?.title, P.playerStore.get().duration]));
    const going = P.player.next();
    await Promise.resolve();
    h.FakeAudio.last!.fire('durationchange'); // still the old file (200 s)
    h.FakeAudio.last!.fire('timeupdate');
    await going;
    off();
    const b = seen.filter(([t]) => t === 'Tune B').map(([, d]) => d);
    expect(b.length).toBeGreaterThan(0);
    expect(b[0]).toBe(90);
  });
});
