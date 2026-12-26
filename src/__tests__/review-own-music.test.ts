import { upcoming } from '@/player/queue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@/library/model';
import type { SessionTrack } from '@/player/sessionTrack';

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
const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));
const rowOf = (sid: string) => ({ key: `kestrel vane|harbour ${sid}|45`, title: `Harbour ${sid}`, artist: 'Kestrel Vane', ms: 180_000, src: [{ sid, owner: 'host-1' }] }) as never;
describe('own music in front of a session', () => {
  let P: typeof import('@/player/player');
  let T: typeof import('@/player/sessionTrack');
  const el = () => h.FakeAudio.last!;
  const cur = () => P.playerStore.get();
  const dbWas = h.db.delete;
  const handleWas = h.lib.folders[0].handle.getFileHandle;
  beforeEach(async () => {
    vi.resetModules();
    h.db.delete = dbWas; h.lib.folders[0].handle.getFileHandle = handleWas;
    h.snd.ls.clear(); h.rows.length = 0; h.meta.clear();
    h.lib.tracks = ['A', 'B', 'C'].map(track);
    P = await import('@/player/player');
    T = await import('@/player/sessionTrack');
    T.setSessionProvider({ source: async (t) => ({ url: `/s/${t.sid}`, kind: 'sw', revoke: () => {} }), sound: async () => null });
    T.setSessionGovernor({ request: () => {} });
  });
  async function follower(phase: 'play' | 'pause' | 'gate') {
    const { createFollower } = await import('@/together/library/sync');
    const f = createFollower({ player: T.getSessionPlayer, hostNow: () => Date.now(), localNow: () => performance.now(),
      schedule: (at, cb) => { const t = setTimeout(() => cb(0), Math.max(0, at - Date.now())); return () => clearTimeout(t); },
      trackOf: (r) => remote(r.src[0].sid), report: () => {}, rtt: () => 0, latencyMs: () => 0, knobs: {}, log: () => {}, canFollow: () => true });
    const tl = { t: 'tl', v: 1, epoch: 'ep01', seq: 1, phase, row: rowOf('s1'), pos: 10, at: Date.now(), rate: 1, i: 0, n: 1 } as never;
    return { f, tl };
  }
  const endNaturally = () => { el().ended = true; el().paused = true; el().fire('pause'); el().fire('ended'); };

  it(`on Local a guest's own list goes on to its next song; the session does not step in between`, async () => {
    await P.player.playList(['A', 'B', 'C'].map(id), 0, 'songs', { label: 'My list' });
    await settle();
    const { f, tl } = await follower('play');
    f.leave(); // this device is on Local
    f.apply(tl); f.tick(); await settle();
    expect([cur().sessionMode, cur().track?.title]).toEqual([false, 'Tune A']);
    h.db.delete = async (s: string, k: string) => { await settle(40); return dbWas(s, k); }; // the log row is written
    const iv = setInterval(() => f.tick(), 25); // (the app: every 250 ms)
    endNaturally();
    await settle(1500); clearInterval(iv);
    expect([cur().sessionMode, cur().track?.title, el().paused]).toEqual([false, 'Tune B', false]);
  });
  it('from a paused session to Local: a tap on an own song plays it, and the session stays out', async () => {
    const { f, tl } = await follower('pause');
    f.apply(tl); await settle(); f.tick(); await settle();
    expect(cur().session?.sid).toBe('s1');
    const gfh = h.lib.folders[0].handle.getFileHandle;
    h.lib.folders[0].handle.getFileHandle = async (n: string) => { await settle(80); return gfh(n); };
    const iv = setInterval(() => f.tick(), 25);
    f.leave();
    await T.getSessionPlayer()!.leaveSession(true);
    await P.player.playList(['A', 'B'].map(id), 0, 'songs', { label: 'My list' });
    await settle(200); clearInterval(iv);
    expect([cur().sessionMode, cur().track?.title, el().paused]).toEqual([false, 'Tune A', false]);
  });
  it('two session songs close together keep the own list', async () => {
    await P.player.playList(['A', 'B', 'C'].map(id), 0, 'songs', { label: 'My list' });
    await settle();
    const sp = T.getSessionPlayer()!;
    const a = sp.syncLoad(remote('s1'), 0);
    const b = sp.syncLoad(remote('s2'), 0);
    await Promise.all([a, b]);
    await P.player.leaveSession();
    expect(cur().queue.label).toBe('My list');
  });
  it('the own list can be edited while a song of the remote mix plays', async () => {
    await P.player.playList(['A', 'B', 'C'].map(id), 0, 'songs', { label: 'My list' });
    await settle();
    await T.getSessionPlayer()!.syncLoad(remote('s1'), 0);
    const own = () => upcoming(P.player.ownQueue(), 99);
    const before = own();
    expect(before).toHaveLength(2);
    P.player.moveSongs([before[1]], { after: null, next: false });
    expect(own()).toEqual([...before].reverse());
    const was = P.player.clearQueue()!;
    expect(own()).toEqual([]);
    expect(P.player.undoClear(was)).toBe(true);
    expect(own()).toEqual([...before].reverse());
    expect(P.player.updateMix(['C'].map(id), { label: 'My list' }).label).toBe('My list');
    expect(P.player.ownQueue().source).toEqual(['C'].map(id));
    expect(cur().session?.sid).toBe('s1'); // the remote song plays on
  });
});
