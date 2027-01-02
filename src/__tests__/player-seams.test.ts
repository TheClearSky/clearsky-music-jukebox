import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@/library/model';
import { createFader, createSum, crosses } from '@/player/joints';
import { createDeck } from '@/player/drop/deck';
import { cross } from '@/player/drop/cross';
import { fadeIn, fadeOut, leaveAt, startOf, type SongMap } from '@/player/drop/plan';
import { addUpNext, emptyQueue, migrateQueue, next, playAll, playFrom, reorderUpcoming, setRepeat, undoEdit, upcoming, waitsInRound } from '@/player/queue';

/*
 * The player's joints (player/joints.ts): what karaoke, voice chat, Auto DJ, lyrics and sleep ask of it. On the REAL player
 * with a fake <audio> and a fake AudioContext that remembers who is connected to whom. Made-up songs only.
 */
const h = vi.hoisted(() => {
  type Fn = () => void;
  class FakeAudio {
    static all: FakeAudio[] = [];
    src = ''; currentTime = 0; paused = true; ended = false; seeking = false; readyState = 4; duration = 200; playbackRate = 1; defaultPlaybackRate = 1; preservesPitch = true; volume = 1; muted = false; preload = '';
    private on = new Map<string, Fn[]>();
    constructor() { FakeAudio.all.push(this); }
    addEventListener(t: string, f: Fn) { this.on.set(t, [...(this.on.get(t) ?? []), f]); }
    removeEventListener(t: string, f: Fn) { this.on.set(t, (this.on.get(t) ?? []).filter((x) => x !== f)); }
    fire(t: string) { for (const f of this.on.get(t) ?? []) f(); }
    removeAttribute() { this.src = ''; }
    load() {}
    pause() { if (!this.paused) ((this.paused = true), this.fire('pause')); }
    async play() { this.paused = false; this.ended = false; this.fire('play'); this.fire('playing'); }
    end() { this.currentTime = this.duration; this.ended = true; this.paused = true; this.fire('pause'); this.fire('ended'); }
  }
  class Param {
    /** Every order given to it, in order. */
    log: (string | number)[][] = [];
    private v = 1;
    get value() { return this.v; }
    set value(v: number) { this.v = v; }
    cancelScheduledValues(t: number) { this.log.push(['cancel', t]); }
    setValueAtTime(v: number, t: number) { this.log.push(['at', v, t]); this.v = v; }
    linearRampToValueAtTime(v: number, t: number) { this.log.push(['line', v, t]); this.v = v; }
    setTargetAtTime(v: number, t: number, tau: number) { this.log.push(['to', v, t, tau]); this.v = v; }
    setValueCurveAtTime(c: Float32Array, t: number, d: number) { this.log.push(['curve', c[0], c[c.length - 1], t, d]); this.v = c[c.length - 1]; }
  }
  class N {
    to: N[] = [];
    gain = new Param(); frequency = new Param(); Q = new Param(); type = ''; fftSize = 0;
    constructor(public kind: string) {}
    connect(n: N) { this.to.push(n); return n; }
    disconnect(n?: N) { this.to = n ? this.to.filter((x) => x !== n) : []; }
    getFloatTimeDomainData(b: Float32Array) { b.fill(0.5); }
  }
  class FakeCtx {
    static last: FakeCtx;
    state = 'running'; sampleRate = 48000; baseLatency = 0.01; outputLatency = 0.03; currentTime = 0;
    destination = new N('speaker'); sinks: string[] = []; refuse = false;
    constructor() { FakeCtx.last = this; }
    addEventListener() {}
    async resume() {}
    async setSinkId(id: string) { if (this.refuse) throw new DOMException('no', 'NotFoundError'); this.sinks.push(id); }
    createMediaElementSource() { return new N('song'); }
    createGain() { return new N('gain'); }
    createAnalyser() { return new N('analyser'); }
    createBiquadFilter() { return new N('filter'); }
    createChannelSplitter() { return new N('split'); }
  }
  const snd = { value: {} as Record<string, unknown> };
  const applied: Record<string, unknown>[] = [];
  const fxIn = { now: null as N | null }, fxOut = { now: null as N | null };
  const g = globalThis as Record<string, unknown>;
  URL.createObjectURL = (b: Blob) => `blob:${(b as Blob & { fname?: string }).fname ?? ''}`;
  URL.revokeObjectURL = () => {};
  g.Audio = FakeAudio;
  g.AudioContext = FakeCtx;
  g.window = { setInterval, clearInterval, setTimeout, clearTimeout, addEventListener: () => {} };
  g.document = { addEventListener: () => {}, hidden: false, visibilityState: 'visible' };
  g.localStorage = { getItem: () => null, setItem: () => {} };
  g.matchMedia = () => ({ matches: false });
  g.screen = { width: 1280, height: 800 };
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });
  const meta = new Map<string, unknown>();
  const db = { put: async (_s: string, v: unknown, k: string) => void meta.set(k, v), get: async (_s: string, k: string) => meta.get(k), delete: async (_s: string, k: string) => void meta.delete(k) };
  const handle = { getDirectoryHandle: async () => handle, getFileHandle: async (name: string) => ({ getFile: async () => Object.assign(new Blob([name]), { fname: name }) }) };
  const lib = { tracks: [] as unknown[], folders: [{ id: 'f', name: 'Music', handle, access: 'granted' }] };
  const maps = new Map<string, unknown>(), prepared: number[] = [];
  return { FakeAudio, FakeCtx, N, snd, applied, fxIn, fxOut, db, lib, maps, prepared };
});
vi.mock('@/library/store', () => ({ libraryDb: async () => h.db, libraryStore: { get: () => h.lib }, keyOfCopy: () => null, sessionFiles: new Map(), coverUrl: async () => null }));
vi.mock('@/library/db', () => ({ logPlay: async () => {} }));
vi.mock('@/analysis/analysisService', () => ({ analysisOf: async (t: Track) => h.maps.get(t.trackKey) ?? false, prepareCatchy: async (_soon: unknown[], rest: unknown[]) => void h.prepared.push(rest.length) }));
vi.mock('@/player/fx', () => ({
  createFx: () => ({ input: (h.fxIn.now = new h.N('fx in')), output: (h.fxOut.now = new h.N('fx out')), apply: (s: Record<string, unknown>) => void h.applied.push(s) }),
  probeFx: () => {},
  probePitch: () => {},
}));
vi.mock('@/player/sound', async (real) => ({ ...(await real<typeof import('@/player/sound')>()), sound: { get: () => h.snd.value, subscribe: () => () => {} } }));
vi.mock('@theclearsky/easy-folder-management-ui', () => ({ folderPermission: async () => 'granted' }));

type Node = InstanceType<typeof h.N>;
const track = (n: string): Track => ({ folderId: 'f', fileKey: `${n}.mp3`, title: `Song ${n}`, artist: 'X', featuring: [], durationMs: 200_000, trackKey: n, coverId: null, album: null }) as unknown as Track;
const id = (n: string) => `f\u0000${n}.mp3`;
const names = ['A', 'B', 'C', 'D'];
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); };
const map = (drop: number, end: number): SongMap => ({ bpm: 120, bpmConf: 0.9, durationSec: 200, downbeats: Array.from({ length: 100 }, (_, i) => i * 2), entry: { time: drop, kind: 'drop', conf: 1, end } }) as SongMap;
vi.setConfig({ testTimeout: 20_000 });

let P: typeof import('@/player/player');
let prefs: typeof import('@/prefs/prefs')['prefs'];
const now = () => P.playerStore.get();
const el = () => h.FakeAudio.all[0];
const play = async (n = 0, list = names) => { await P.player.playList(list.map(id), n, 'songs', { label: 'L' }); await flush(); };
const end = async () => { el().end(); await flush(); };

beforeEach(async () => {
  vi.resetModules();
  h.FakeAudio.all = [];
  h.applied.length = h.prepared.length = 0;
  h.maps.clear();
  h.lib.tracks = names.map(track);
  h.snd.value = { ...(await import('@/player/sound')).FLAT };
  P = await import('@/player/player');
  prefs = (await import('@/prefs/prefs')).prefs;
  prefs.set({ dropMode: false, dropUntil: 'end' });
});

afterEach(() => void vi.useRealTimers());

describe('the parts', () => {
  it('a sum of owners: each has one part, 0 and nonsense take it back', () => {
    const s = createSum();
    s.set('a', 2); s.set('b', 3); s.set('a', 1);
    expect(s.total()).toBe(4);
    s.set('a', 0); s.set('b', NaN);
    expect(s.total()).toBe(0);
    s.set('a', 3);
    const added = vi.spyOn(Map.prototype, 'values'); // (read in every frame: nothing is added up or made then)
    expect([s.total(), added.mock.calls.length]).toEqual([3, 0]);
    added.mockRestore();
  });
  it('a level turns round in the middle of a move from where it is, and never jumps', () => {
    const f = createFader(), p = new h.N('gain').gain, c = { currentTime: 10 };
    f.wire(c as never, p as never);
    expect(p.log).toEqual([]); // (nobody asked: the gain is not touched)
    f.set(0, 4);
    expect(p.log).toEqual([['cancel', 0], ['at', 1, 10], ['line', 0, 14]]);
    c.currentTime = 11;
    expect(f.level()).toBe(0.75);
    f.set(1, 2);
    expect(p.log.slice(3)).toEqual([['cancel', 0], ['at', 0.75, 11], ['line', 1, 13]]);
    c.currentTime = 20;
    f.set(0.5, 0);
    expect(p.log.at(-1)).toEqual(['line', 0.5, 20.01]);
  });
  it('a level asked for before there is sound moves when the sound starts', () => {
    const f = createFader(), p = new h.N('gain').gain;
    f.set(0, 30);
    f.wire({ currentTime: 5 } as never, p as never);
    expect(p.log).toEqual([['cancel', 0], ['at', 1, 5], ['line', 0, 35]]);
  });
  it('who decides: a hold, then a force, then the switch', () => {
    expect([crosses(true, true, true), crosses(false, true, false), crosses(false, false, true), crosses(false, false, false)]).toEqual([false, true, true, false]);
  });
  it('a deck: whole by default; a filter comes in and goes with a short fade, and is let go of', () => {
    vi.useFakeTimers();
    const c = new h.FakeCtx(), src = new h.N('song'), out = new h.N('out'), d = createDeck(c as never, src as never, out as never), a = new h.N('in'), b = new h.N('filtered'), dispose = vi.fn();
    expect([d.vol, d.trim, d.dry, d.mid, d.thin].map((g) => g.gain.value)).toEqual([1, 1, 1, 0, 0]);
    expect(d.power()).toBeCloseTo(0.25, 9);
    const [plain] = src.to, [join] = plain.to;
    expect([src.to.length, plain.gain.value, plain.gain.log, join.to.length]).toEqual([1, 1, [], 4]); // (dry, two cuts, the meter)
    c.currentTime = 3;
    const made: unknown[] = [];
    d.insert((x, e) => (made.push(x, e), { input: a as never, output: b as never, dispose }));
    expect(made).toEqual([c, null]);
    expect(src.to).toEqual([plain, a]);
    const [fade] = b.to;
    expect([fade.to[0], fade.gain.log.at(-1), plain.gain.log.at(-1)]).toEqual([join, ['to', 1, 3, 0.01], ['to', 0, 3, 0.01]]);
    d.insert(null);
    expect([fade.gain.log.at(-1), plain.gain.log.at(-1), dispose.mock.calls.length]).toEqual([['to', 0, 3, 0.01], ['to', 1, 3, 0.01], 0]);
    vi.advanceTimersByTime(250);
    expect([src.to, b.to, dispose.mock.calls.length]).toEqual([[plain], [], 1]);
    d.insert(() => null); // (this song needs none)
    expect(src.to).toEqual([plain]);
  });
  it('the curves of a crossing', () => {
    const c = new h.FakeCtx(), two = [0, 1].map(() => createDeck(c as never, new h.N('s') as never, new h.N('o') as never)), [a, b] = two;
    cross(a, b, 10, 8, 1.5);
    const log = (g: GainNode) => (g.gain as unknown as Node['gain']).log.slice(1);
    expect([log(a.dry), log(a.mid), log(a.thin), log(b.trim)]).toEqual([
      [['at', 1, 10], ['line', 0, 12]],
      [['at', 0, 10], ['line', 1, 12], ['line', 0, 14]],
      [['at', 0, 12], ['line', 1.3, 14]],
      [['at', 1.5, 10], ['line', 1.5, 18], ['line', 1, 26]],
    ]);
    expect(log(a.vol)).toEqual([['curve', fadeOut()[0], fadeOut()[63], 10, 8]]);
    expect(log(b.vol)).toEqual([['curve', fadeIn()[0], fadeIn()[63], 10, 8]]);
  });
  it('a song of a set may play whole: from its start, until a crossing just fits', () => {
    const m = map(60, 84);
    expect([startOf(m, 'end'), leaveAt(m, 'end', 0, 200)]).toEqual([50, 84]);
    expect([startOf(m, 'song'), leaveAt(m, 'song', 0, 200)]).toEqual([0, 190]);
  });
});

describe('the queue', () => {
  const q = addUpNext(next(playAll(emptyQueue(), ['a', 'b', 'c', 'd', 'e'], { shuffle: false }), false), ['x'], true);
  it('another order behind Play next: nothing else changes, and Undo brings the old one back', () => {
    const r = reorderUpcoming(q, ['e', 'x', 'a', 'nobody', 'c', 'e']);
    expect(upcoming(q)).toEqual(['x', 'c', 'd', 'e']);
    expect(upcoming(r)).toEqual(['x', 'e', 'c', 'd']);
    expect({ ...r, items: 0 }).toEqual({ ...q, items: 0 });
    expect(new Set(r.items)).toEqual(new Set(q.items)); // (the same songs, each with its own place)
    expect(undoEdit(r, q).items).toEqual(q.items);
    expect(reorderUpcoming(q, ['c', 'd'])).toBe(q);
    expect(reorderUpcoming(emptyQueue(), ['a']).items).toEqual([]);
  });
  it('something waits in this round: the next round does not count, a missing file neither', () => {
    const last = setRepeat(playFrom(emptyQueue(), ['a', 'b'], 1), 'all');
    expect([waitsInRound(q), waitsInRound(last), waitsInRound({ ...playFrom(emptyQueue(), ['a', 'b'], 0), missing: ['b'] })]).toEqual([true, false, false]);
  });
  it('a planned set stays one after a reload', () => {
    expect(migrateQueue(JSON.parse(JSON.stringify(playFrom(emptyQueue(), ['a'], 0, 1, { origin: 'set' })))).origin).toBe('set');
  });
});

describe('the sound chain', () => {
  const chain = () => {
    const gain = h.fxOut.now!.to[0], duck = gain.to[0], night = duck.to[0];
    return { gain, duck, night };
  };
  it('volume -> duck -> night -> speaker; bars before both; nothing is touched until somebody asks', async () => {
    await play();
    const { gain, duck, night } = chain();
    expect(night.to).toEqual([h.FakeCtx.last.destination]);
    expect(gain.to.map((x) => x.kind)).toEqual(['gain', 'analyser']);
    expect(P.getAnalyser()).toBe(gain.to[1]);
    expect([duck.gain.value, duck.gain.log, night.gain.value, night.gain.log]).toEqual([1, [], 1, []]);
    expect(P.player.singerIn()).toBe(gain);
  });
  it('duck and night move their own gains; the volume stays', async () => {
    await play();
    const { gain, duck, night } = chain(), vol = gain.gain.value;
    P.player.duck(-6, 120);
    expect(duck.gain.log.at(-1)).toEqual(['line', 10 ** (-6 / 20), 0.12]);
    P.player.duck(6, 120); // (never louder)
    expect(duck.gain.log.at(-1)).toEqual(['line', 1, 0.12]);
    P.player.night(0, 120);
    expect(night.gain.log.at(-1)).toEqual(['line', 0, 120]);
    expect([gain.gain.value, now().volume, night.gain.log.length]).toEqual([vol, vol, 3]);
  });
  it('a filter stands in front of every song, also of one that comes later', async () => {
    const made: unknown[] = [];
    await play();
    P.player.setDeckInsert((_c, e) => (made.push(e), { input: new h.N('i') as never, output: new h.N('o') as never }));
    expect(made).toEqual([el()]);
    P.player.setDeckInsert(null);
    vi.resetModules();
    h.FakeAudio.all = [];
    P = await import('@/player/player');
    P.player.setDeckInsert((_c, e) => (made.push(e), null));
    await play();
    expect(made.slice(1)).toEqual([el()]);
  });
  it('a filter that cannot be made leaves the song plain, never silent: before the first sound, for the next song, in place of one that runs', async () => {
    const taken = vi.spyOn(h.FakeCtx.prototype, 'createMediaElementSource');
    const boom = () => { throw new DOMException('not registered', 'InvalidStateError'); };
    P.player.setDeckInsert(boom);
    await play();
    const ctx = h.FakeCtx.last, song = taken.mock.results[0].value as Node;
    expect([now().playing, P.player.clockPoint() !== null, taken.mock.calls.length, song.to.length]).toEqual([true, true, 1, 1]);
    const a = new h.N('i');
    P.player.setDeckInsert(() => ({ input: a as never, output: new h.N('o') as never }));
    expect([song.to.length, song.to[0].gain.value]).toEqual([2, 0]);
    P.player.setDeckInsert(boom);
    expect(song.to[0].gain.value).toBe(1);
    // (one whose nodes do not fit here)
    P.player.setDeckInsert(() => ({ input: a as never, output: { connect: boom } as never }));
    expect([song.to[0].gain.value, song.to.filter((x) => x === a).length]).toEqual([1, 1]); // (the one before is still fading out)
    // The second element of a crossing: it is kept, and taken only once.
    names.forEach((n) => h.maps.set(n, map(60, 84)));
    prefs.set({ dropMode: true });
    await play(1);
    el().currentTime = 75;
    for (let i = 0; i < 4; i++) (P.blend.tick(), await flush());
    expect(h.FakeAudio.all.length).toBe(2);
    expect(taken.mock.calls.length).toBe(2);
    expect((taken.mock.results[1].value as Node).to.length).toBe(1);
    expect(h.FakeCtx.last).toBe(ctx);
    taken.mockRestore();
  });
  it('a feature is called when there is an AudioContext: with the first sound, or at once; its own mistake is its own', async () => {
    const got: unknown[] = [];
    P.player.whenSound(() => { throw new Error('boom'); });
    P.player.whenSound((c) => got.push(c));
    P.player.whenSound(() => got.push('taken back'))();
    expect(got).toEqual([]);
    await play();
    expect([got, now().playing]).toEqual([[h.FakeCtx.last], true]);
    P.player.whenSound((c) => got.push(c));
    await play(1);
    expect(got).toEqual([h.FakeCtx.last, h.FakeCtx.last]);
  });
  it('extra pitch goes on top of the heard sound, also with the effects off, and leaves no trace', async () => {
    h.snd.value = { ...h.snd.value, pitch: 3, reverb: 0.4 };
    await play();
    expect(h.applied).toEqual([h.snd.value]);
    expect(h.applied[0]).toBe(h.snd.value);
    P.player.extraPitch('karaoke', -2);
    expect(h.applied.at(-1)).toEqual({ ...h.snd.value, pitch: 1 });
    P.player.extraPitch('karaoke', 11);
    expect(h.applied.at(-1)!.pitch).toBe(12);
    h.snd.value = { ...h.snd.value, on: false };
    P.player.extraPitch('karaoke', 2);
    expect(h.applied.at(-1)).toMatchObject({ on: true, pitch: 2, reverb: 0 });
    P.player.extraPitch('karaoke', 0);
    expect(h.applied.at(-1)).toBe(h.snd.value);
  });
  it('the chosen speaker: taken at once or with the first sound; a refusal keeps the one before', async () => {
    expect([await P.player.setMusicSink('one'), await P.player.musicSink()]).toEqual(['later', '']);
    await play();
    const c = h.FakeCtx.last;
    expect(c.sinks).toEqual(['one']);
    expect(await P.player.setMusicSink('two')).toBe(true);
    c.refuse = true;
    expect(await P.player.setMusicSink('gone')).toBe(false);
    expect(c.sinks).toEqual(['one', 'two']);
    expect(await P.player.musicSink()).toBe('two');
  });
  it('a speaker refused with the first sound: who asks is told which one plays', async () => {
    await P.player.setMusicSink('gone');
    const set = vi.spyOn(h.FakeCtx.prototype, 'setSinkId').mockRejectedValue(new DOMException('no', 'NotFoundError'));
    await play();
    expect([set.mock.calls.length, await P.player.musicSink()]).toEqual([1, '']);
    set.mockRestore();
  });
  it('without Web Audio the element itself goes to the speaker, asked for before or after the song began', async () => {
    const g = globalThis as Record<string, unknown>, proto = h.FakeAudio.prototype as unknown as { setSinkId?: unknown }, sinks: string[] = [];
    g.AudioContext = class { constructor() { throw new Error('none'); } };
    proto.setSinkId = async (x: string) => { if (x === 'gone') throw new DOMException('no', 'NotFoundError'); sinks.push(x); };
    try {
      expect(await P.player.setMusicSink('one')).toBe('later');
      await play();
      expect([await P.player.musicSink(), await P.player.setMusicSink('two'), await P.player.setMusicSink('gone'), await P.player.musicSink()]).toEqual(['one', true, false, 'two']);
      expect(sinks).toEqual(['one', 'two']);
    } finally {
      g.AudioContext = h.FakeCtx;
      delete proto.setSinkId;
    }
  });
  it('no speaker was chosen: the browser is not asked', async () => {
    await play();
    expect(h.FakeCtx.last.sinks).toEqual([]);
  });
});

describe('the clock', () => {
  it('what is heard is behind the element by the output delay and every filter’s', async () => {
    const { getSessionPlayer } = await import('@/player/sessionTrack');
    await play();
    Object.assign(el(), { currentTime: 50, playbackRate: 1.5 });
    expect(P.player.heardTime()).toBeCloseTo(50 - 0.04 * 1.5, 9);
    P.player.addLatency('karaoke', 0.1);
    expect(P.player.heardTime()).toBeCloseTo(50 - 0.14 * 1.5, 9);
    expect(getSessionPlayer()!.media().latency).toBeCloseTo(0.14, 9);
    P.player.addLatency('karaoke', 0);
    expect(P.player.heardTime()).toBeCloseTo(50 - 0.04 * 1.5, 9);
    el().currentTime = 0.01;
    expect(P.player.heardTime()).toBe(0);
    Object.assign(el(), { currentTime: 7, paused: true });
    expect(P.player.heardTime()).toBe(7);
  });
  it('the song’s place on the audio clock', async () => {
    expect(P.player.clockPoint()).toBeNull();
    await play();
    h.FakeCtx.last.currentTime = 12;
    Object.assign(el(), { currentTime: 9, playbackRate: 1.25 });
    expect(P.player.clockPoint()).toEqual({ ctxTime: 12, songTime: 9, rate: 1.25 });
    el().paused = true;
    expect(P.player.clockPoint()!.rate).toBe(0);
  });
});

describe('stopping by itself', () => {
  it('not asked for: the next song plays', async () => {
    await play();
    await end();
    expect([now().track!.trackKey, now().playing, el().paused]).toEqual(['B', true, false]);
  });
  it('after this song: the next one waits, paused; Play goes on as always', async () => {
    await play();
    P.player.stopAfter('song');
    expect(P.player.stopsAfter()).toBe('song');
    await end();
    expect([now().track!.trackKey, now().playing, el().paused, P.player.stopsAfter()]).toEqual(['B', false, true, null]);
    await P.player.toggle();
    await end();
    expect([now().track!.trackKey, now().playing]).toEqual(['C', true]);
  });
  it('with Catchy mode on, what waits begins where it would have begun by itself (Repeat one too)', async () => {
    names.forEach((n) => h.maps.set(n, map(60, 84)));
    prefs.set({ dropMode: true });
    await play();
    P.player.stopAfter('song');
    await end();
    expect([now().track!.trackKey, now().playing, el().currentTime, now().position]).toEqual(['B', false, 50, 50]);
    await P.player.toggle();
    expect([now().playing, el().currentTime]).toEqual([true, 50]);
    P.player.repeat('one');
    P.player.stopAfter('song');
    await end();
    expect([now().track!.trackKey, now().playing, el().currentTime]).toEqual(['B', false, 50]);
  });
  it('a press on Next is no end: the song after it is the one that stops', async () => {
    await play();
    P.player.stopAfter('song');
    await P.player.next();
    await flush();
    expect([now().track!.trackKey, now().playing, P.player.stopsAfter()]).toEqual(['B', true, 'song']);
  });
  it('a file that breaks at night starts nothing new either', async () => {
    await play();
    P.player.stopAfter('song');
    el().fire('error');
    await flush();
    expect([now().track!.trackKey, now().playing, el().paused]).toEqual(['B', false, true]);
  });
  it('Repeat one: the song stands at its start', async () => {
    await play();
    P.player.repeat('one');
    P.player.stopAfter('song');
    await end();
    expect([now().track!.trackKey, now().playing, el().currentTime, el().paused]).toEqual(['A', false, 0, true]);
  });
  it('after the queue: also with Repeat all, and not before', async () => {
    await play(2);
    P.player.repeat('all');
    P.player.stopAfter('queue');
    await end();
    expect([now().track!.trackKey, now().playing]).toEqual(['D', true]);
    await end();
    expect([now().track!.trackKey, now().playing, now().queue.ended, P.player.stopsAfter()]).toEqual(['D', false, true, null]);
    await P.player.toggle();
    await flush();
    expect([now().track!.trackKey, now().playing]).toEqual(['A', true]);
  });
  it('after the queue, and Repeat one is switched on later: its song is the last', async () => {
    await play();
    P.player.stopAfter('queue');
    P.player.repeat('one');
    await end();
    expect([now().track!.trackKey, now().playing, P.player.stopsAfter()]).toEqual(['A', false, null]);
  });
  it('no order of the waiting songs is lost: the player hands out the queue before', async () => {
    await play();
    const before = P.player.reorderUpcoming([id('D')])!;
    expect(P.player.upcoming()).toEqual(['D', 'B', 'C'].map(id));
    expect(P.player.reorderUpcoming([id('D')])).toBeNull();
    P.player.undoEdit(before);
    expect(P.player.upcoming()).toEqual(['B', 'C', 'D'].map(id));
  });
});

describe('who lets songs cross', () => {
  beforeEach(() => names.forEach((n) => h.maps.set(n, map(60, 84))));
  const waiting = async () => { P.blend.tick(); await flush(); P.blend.tick(); return P.blend.info()?.out ?? null; };
  it('off: whole songs; the switch: from before the catchy part to its end', async () => {
    await play();
    expect([el().currentTime, await waiting()]).toEqual([0, null]);
    prefs.set({ dropMode: true });
    await play(1);
    expect([el().currentTime, await waiting()]).toEqual([50, 84]);
  });
  it('a force crosses without the switch, and does not have the whole library analysed', { retry: 3 }, async () => {
    // (asked for one by one first: two lazy imports of a mocked module at the same moment give the real one)
    for (const n of names) await P.blend.start(track(n));
    P.player.forceBlend('set');
    await play();
    expect([el().currentTime, await waiting()]).toEqual([50, 84]);
    await vi.waitFor(() => expect(h.prepared).toEqual([0]), 5000); // (the clock runs: the next songs are made ready)
    P.player.forceBlend('set', false);
    expect(P.blend.info()).toBeNull();
    prefs.set({ dropMode: true });
    await vi.waitFor(() => expect(h.prepared).toEqual([0, 4]), 5000);
  });
  it('a hold beats both, as long as one owner holds', async () => {
    prefs.set({ dropMode: true });
    P.player.forceBlend('set');
    P.player.holdBlend('karaoke');
    P.player.holdBlend('other');
    P.player.holdBlend('other', false);
    await play();
    expect([el().currentTime, await waiting()]).toEqual([0, null]);
    P.player.holdBlend('karaoke', false);
    expect(await waiting()).toBe(84);
  });
  it('sleep comes first: no crossing out of the last song, or into the next round', async () => {
    prefs.set({ dropMode: true });
    await play(3);
    P.player.repeat('all');
    expect(await waiting()).toBe(84);
    P.player.stopAfter('queue');
    expect(await waiting()).toBeNull();
    await play(0);
    expect(await waiting()).toBe(84);
    P.player.forceBlend('set');
    P.player.stopAfter('song');
    expect(await waiting()).toBeNull();
    P.player.stopAfter(null);
    expect(await waiting()).toBe(84);
  });
  it('a length for each song; null leaves it to the listener’s setting', async () => {
    P.player.barsFor((t) => (t.trackKey === 'A' ? 'song' : t.trackKey === 'B' ? 8 : null));
    prefs.set({ dropMode: true });
    const seen: unknown[] = [];
    for (const n of [0, 1, 2]) {
      await play(n);
      seen.push([el().currentTime, await waiting()]);
    }
    expect(seen).toEqual([[0, 190], [50, 76], [50, 84]]);
  });
});
