import { describe, expect, it, vi } from 'vitest';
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
  g.window = { setInterval, clearInterval, setTimeout, clearTimeout, addEventListener: () => {}, removeEventListener: () => {} };
  g.document = { addEventListener: () => {}, removeEventListener: () => {}, querySelector: () => null, hidden: false, visibilityState: 'visible' };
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

vi.mock('@/library/store', async (orig) => ({ ...((await orig()) as object), libraryDb: async () => h.db, libraryStore: { get: () => h.lib, subscribe: () => () => {} }, sessionFiles: new Map(), coverUrl: async () => null }));
vi.mock('@/library/db', () => ({ logPlay: async (_d: unknown, row: Record<string, unknown>) => void h.rows.push(row) }));
vi.mock('@/player/fx', () => ({
  createFx: () => ({ input: {}, output: { context: { state: 'running', addEventListener() {}, removeEventListener() {}, createMediaStreamDestination: () => ({ stream: { getAudioTracks: () => [], getTracks: () => [] } }), createAnalyser: () => ({ fftSize: 0, getFloatTimeDomainData() {}, connect() {}, disconnect() {} }) }, connect: (x: unknown) => x, disconnect() {} }, apply: (s: unknown) => void h.applied.push(s), response: () => new Float32Array(0), ready: Promise.resolve(false) }),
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
const peer = vi.hoisted(() => ({ handlers: new Map<string, Set<(d: unknown, f: unknown) => void>>(), sent: [] as { ch: string; d: any; to: unknown }[] }));
vi.mock('@/together/bytes/flag', async (orig) => ({ ...((await orig()) as object), sessionLibraryOn: () => true, readKnobs: () => ({ oneTab: false }) }));
(globalThis as any).WebSocket = class { constructor() { throw new Error('no network in this test'); } };
(globalThis as any).location = { href: 'http://localhost/', origin: 'http://localhost', pathname: '/', hash: '' };
vi.mock('@theclearsky/easy-peer-room', () => {
  const snap = { code: 'ROOM1', me: { memberId: 'host' }, status: { kind: 'in-room' }, room: { owner: 'host', members: { host: { id: 'host', name: 'Maya' }, ga: { id: 'ga', name: 'Ravi' } } }, online: new Set(['host', 'ga']), requests: [], departed: new Map() };
  const room = {
    getSnapshot: () => snap, subscribe: () => () => {}, onPeer: () => () => {}, onStream: () => () => {}, isDirect: () => true, relaysInUse: [], clock: () => ({ rtt: 1, stop() {} }),
    create: async () => 'ROOM1', leave: async () => {}, sendStream: () => ({ stop() {}, peers: [] }),
    channel: (name: string, schema: { safeParse(d: unknown): { success: boolean } }) => {
      const hs = new Set<(d: unknown, f: unknown) => void>(); peer.handlers.set(name, hs);
      return { name, send: (d: unknown, to: unknown) => { if (!schema.safeParse(d).success) throw new Error('schema'); peer.sent.push({ ch: name, d, to }); return true; }, on: (f: never) => (hs.add(f), () => void hs.delete(f)), close() {} };
    },
  };
  return { createPeerRoom: () => room, createLogBuffer: () => ({ log() {}, text: () => '', size: () => 0, clear() {} }), subscribeLinkStatus: () => () => {}, getLinkStatus: () => null, DEFAULT_NOSTR_RELAYS: [], isRoomCode: () => true, parseRoomInput: (x: string) => x };
});

/** The session library as the session sees it: one song of the mix plays, another one waits. */
vi.mock('@/together/library/attach', () => ({ attachSessionLibrary: async () => ({ isHost: true, alive: () => true, end: async () => {}, subscribe: () => () => {}, line: () => ({ row: { key: 'kestrel vane|harbour s1|45', title: 'Harbour s1', artist: 'Kestrel Vane', ms: 180_000, src: [{ sid: 's1', owner: 'host' }] }, playing: true, position: 12, rate: 1.25 }), queue: () => ({ rev: 1, next: [{ sid: 's2', ti: 'Harbour s2', ar: 'Kestrel Vane', ms: 1, ow: 'host' }], song: [], end: [], more: 0 }), synced: () => new Set(['host', 'ga']), modes: () => null, shared: () => new Map() }) }));
vi.mock('@/together/bytes/attach', () => ({ attachSessionBytes: async () => null }));
vi.mock('@/together/bytes/swBridge', () => ({ registerSessionSw: () => {} }));
vi.mock('@/together/ui/session/menu', () => ({ sessionUi: null }));
vi.mock('@/together/ui/session/onRemote', () => ({}));

describe(`the host's own playlist is private once everything flows through the remote mix (2026-12-21)`, () => {
  it('guests neither see nor change it; what they hear is described from the mix', async () => {
    h.lib.tracks = ['A', 'B', 'C', 'D'].map(track);
    const P = await import('@/player/player');
    const T = await import('@/player/sessionTrack');
    const S = await import('@/together/session'); expect(String(((await S.loadTogetherLib()) as any).createPeerRoom)).toBe('() => room');
    const R = await import('@/together/hostRules');
    const L = await import('@/together/sessionLib');
    T.setSessionProvider({ source: async (t) => ({ url: `/s/${t.sid}`, kind: 'sw', revoke: () => {} }), sound: async () => null });
    T.setSessionGovernor({ request: () => {} });
    await P.player.playList(['A', 'B', 'C', 'D'].map(id), 0, 'songs', { label: 'My list' });
    await settle();
    await S.startSession();
    R.hostRules.setPreset('all');
    for (const p of ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9'] as const) R.hostRules.setPower(p, true);
    for (let i = 0; i < 80 && !L.sessionLib.get(); i++) await settle(25);
    expect(L.sessionLib.get()).toBeTruthy();
    await T.getSessionPlayer()!.syncLoad(remote('s1'), 0);
    await settle(200);
 const head = peer.sent.filter((x) => x.ch === 'jb.q').at(-1)!.d;
    const edit = async (op: string, keys: string[], by?: number) => {
      const eid = peer.sent.length + 1000;
      for (const f of peer.handlers.get('jb.edit')!) f({ id: eid, op, keys, ...(by ? { by } : {}) }, { memberId: 'ga', name: 'Ravi' });
      await settle(40);
      const q = P.player.ownQueue();
      const short = (x: string) => x.split('\u0000').at(-1)!.replace('.mp3', '');
      const r = { ack: peer.sent.filter((x) => x.ch === 'jb.ack').at(-1)!.d, toast: R.hostEvents.get()?.text, list: [...q.upNext, '/', ...q.remaining].map(short).join(' '), plays: P.playerStore.get().track?.title };
      return r;
    };
    const key = (n: string) => track(n).trackKey;
    expect(head).toMatchObject({ total: 0, head: [] });
    const own = P.player.ownQueue();
    for (const op of ['remove', 'add', 'now', 'next']) expect((await edit(op, [key('B')])).ack).toMatchObject({ ok: false, reason: 'not-found' });
    expect(P.player.ownQueue()).toBe(own);
    const now = peer.sent.filter((x) => x.ch === 'jb.now').at(-1)!.d;
    expect(now).toMatchObject({ playing: true, rate: 1.25, sending: true, track: { title: 'Harbour s1' }, upNext: [{ title: 'Harbour s2' }] });
    expect(peer.sent.filter((x) => x.ch === 'jb.now').some((x) => /^Tune/.test(x.d.track?.title ?? ''))).toBe(false); // the own music is never told
    await S.endSession();
  });
});
