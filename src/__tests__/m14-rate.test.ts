import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@/library/model';
import { CLOCK, createClockWatch, createRateOwner, rateTarget, type ClockSample, type RateElement } from '@/player/rate';
import { createAudioLog } from '@/player/audioLog';

/*
 * M14 item 4 (2026-12-18: "suddenly audio becomes really fast ... tell me how the solution wont let it happen ever
 * again") and item 2 (exact lock-screen play / pause), plus the keys from item 6.
 *  1. rateTarget / the rate owner: one function decides the element's speed; check() is the invariant.
 *  2. the clock watch: a song that moves faster than its playbackRate is caught (made-up clocks).
 *  3. the structural guard: no file in src/ but rate.ts writes playbackRate / defaultPlaybackRate / preservesPitch.
 *  4. the real player module on a fake <audio>: the speed applies without Web Audio, a foreign write is put back and
 *     logged, Media Session play / pause are exact, the keys do what the plan says.
 */

describe('M14 rate owner', () => {
  const FLAT = { on: true, speed: 1, keepPitch: true };
  it('rateTarget: session speed (bounded), 1 when effects are off, a bounded nudge on top', () => {
    expect(rateTarget(FLAT)).toEqual({ rate: 1, preservesPitch: true });
    expect(rateTarget({ on: true, speed: 1.25, keepPitch: false })).toEqual({ rate: 1.25, preservesPitch: false });
    expect(rateTarget({ on: false, speed: 1.4, keepPitch: false })).toEqual({ rate: 1, preservesPitch: true });
    expect(rateTarget({ on: true, speed: 9, keepPitch: true }).rate).toBe(1.5);
    expect(rateTarget({ on: true, speed: Number.NaN, keepPitch: true }).rate).toBe(1);
    expect(rateTarget({ on: true, speed: 1.25, keepPitch: true }, 1.02).rate).toBe(1.275);
    expect(rateTarget(FLAT, 3).rate).toBe(1.05); // a nudge can never become a speed change
    expect(rateTarget(FLAT, Number.POSITIVE_INFINITY).rate).toBe(1);
  });

  const setup = (s = { ...FLAT }) => {
    const el: RateElement = { playbackRate: 1, defaultPlaybackRate: 1, preservesPitch: true };
    const log: [string, unknown][] = [];
    const owner = createRateOwner({ el: () => el, sound: () => s, log: (e, d) => void log.push([e, d]) });
    return { el, log, owner, s };
  };

  it('apply writes all three properties; check() is null while they match', () => {
    const { el, owner, s } = setup();
    s.speed = 0.85;
    s.keepPitch = false;
    owner.apply('settings');
    expect(el).toEqual({ playbackRate: 0.85, defaultPlaybackRate: 0.85, preservesPitch: false });
    expect(owner.check('play')).toBeNull();
  });

  it('the invariant: a foreign write (rate, default rate or pitch mode) is put back and logged', () => {
    const { el, owner, log } = setup();
    owner.apply('settings');
    el.playbackRate = 2; // e.g. a second writer, or a browser resetting it
    const m = owner.check('ratechange');
    expect(m?.found.rate).toBe(2);
    expect(el.playbackRate).toBe(1);
    el.defaultPlaybackRate = 1.5; // the next file would start at 1.5x
    expect(owner.check('loadedmetadata')).not.toBeNull();
    expect(el.defaultPlaybackRate).toBe(1);
    el.preservesPitch = false;
    expect(owner.check('visibility')).not.toBeNull();
    expect(el.preservesPitch).toBe(true);
    expect(log.filter(([e]) => e === 'rate mismatch fixed').map(([, d]) => (d as { why: string }).why)).toEqual(['ratechange', 'loadedmetadata', 'visibility']);
  });

  it('a sync nudge composes with the session speed and is bounded', () => {
    const { el, owner, s } = setup();
    s.speed = 1.25;
    owner.apply('settings');
    owner.setNudge(1.02, 'drift');
    expect(el.playbackRate).toBe(1.275);
    owner.setNudge(1.5, 'drift');
    expect(el.playbackRate).toBe(1.3125);
    expect(owner.check('timeupdate')).toBeNull();
  });
});

describe('M14 clock watch', () => {
  /** Samples every 250 ms of wall time; the media clock advances `speed` x the rate per wall second. */
  const feed = (w: ReturnType<typeof createClockWatch>, n: number, o: { rate?: number; speed?: number; ctxSpeed?: number; steady?: boolean; t0?: number; m0?: number } = {}) => {
    const rate = o.rate ?? 1, speed = o.speed ?? 1, ctxSpeed = o.ctxSpeed ?? 1;
    const out = [];
    for (let i = 0; i < n; i++) {
      const t = (o.t0 ?? 0) + i * 250;
      const s: ClockSample = { wall: t, media: (o.m0 ?? 0) + (t / 1000) * rate * speed, ctx: (t / 1000) * ctxSpeed, rate, steady: o.steady ?? true };
      const v = w.feed(s);
      if (v) out.push(v);
    }
    return out;
  };
  it('steady playback at the set rate is ok (also at 1.25x: the rate is divided out)', () => {
    expect(feed(createClockWatch(), 30).map((v) => v.kind)).toEqual(['ok', 'ok']);
    expect(feed(createClockWatch(), 30, { rate: 1.25 }).every((v) => v.kind === 'ok' && v.media === 1)).toBe(true);
  });
  it('a song moving 1.5x faster than its rate is "fast", and the run counts consecutive windows', () => {
    const v = feed(createClockWatch(), 40, { speed: 1.5 });
    expect(v.map((x) => [x.kind, x.run])).toEqual([['fast', 1], ['fast', 2], ['fast', 3]]);
    expect(v[0].media).toBe(1.5);
  });
  it('small jitter is not a fault; slow (a stall) and a frozen AudioContext are told apart', () => {
    expect(feed(createClockWatch(), 30, { speed: 1 + CLOCK.fast - 1 - 0.02 }).every((x) => x.kind === 'ok')).toBe(true);
    expect(feed(createClockWatch(), 30, { speed: 0.5, ctxSpeed: 1 })[0].kind).toBe('slow');
    expect(feed(createClockWatch(), 30, { speed: 0, ctxSpeed: 0 })[0].kind).toBe('ctx-slow');
    expect(feed(createClockWatch(), 30, { ctxSpeed: 1.5 })[0].kind).toBe('ctx-fast');
  });
  it('unsteady samples (pause, seek, waiting, new file) never produce a verdict; a rate change starts over', () => {
    const w = createClockWatch();
    expect(feed(w, 40, { speed: 3, steady: false })).toEqual([]);
    const v = feed(w, 13, { rate: 1 });
    expect(v.length).toBe(1);
    // the rate changes mid-window: the window restarts instead of reading the change as "fast"
    expect(feed(w, 12, { rate: 1.5, t0: 3250, m0: 3.25 })).toEqual([]);
  });
});

describe('M14 structural guard: one writer of the element speed', () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? (n === '__tests__' ? [] : walk(p)) : /\.(ts|tsx)$/.test(n) ? [p] : [];
    });
  it('no file in src/ except player/rate.ts assigns playbackRate, defaultPlaybackRate or preservesPitch', () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const writes = /\.(playbackRate|defaultPlaybackRate|preservesPitch)\s*(=(?!=)|\+=|-=|\*=)/;
    const offenders = walk(root)
      .filter((f) => !f.replace(/\\/g, '/').endsWith('src/player/rate.ts'))
      .flatMap((f) => readFileSync(f, 'utf8').split('\n').map((line, i) => ({ f, i, line })))
      .filter(({ line }) => writes.test(line) && !/^\s*(\/\/|\*)/.test(line))
      .map(({ f, i }) => `${f}:${i + 1}`);
    expect(offenders).toEqual([]);
  });
});

describe('M14 audio log', () => {
  it('keeps the last N lines, numbers rounded, URLs and long strings cut', () => {
    const log = createAudioLog(3);
    for (let i = 0; i < 5; i++) log.add(`e${i}`, { x: 1 / 3, src: 'blob:http://x/abc', long: 'y'.repeat(200) });
    expect(log.lines().map((l) => l.event)).toEqual(['e2', 'e3', 'e4']);
    const text = log.text();
    expect(text).toContain('"x":0.333');
    expect(text).toContain('[url]');
    expect(text).not.toContain('y'.repeat(61));
  });
});

/* ---------------- the real player on a fake <audio> ---------------- */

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
  const snd = { value: { on: true, speed: 1, keepPitch: true, preset: 'flat' } as Record<string, unknown>, ls: new Set<() => void>() };
  const ms = { handlers: new Map<string, (d?: unknown) => void>(), positions: [] as { position: number; playbackRate: number }[], playbackState: 'none', metadata: null as unknown };
  const g = globalThis as Record<string, unknown>;
  URL.createObjectURL = (b: Blob) => `blob:${(b as Blob & { fname?: string }).fname ?? ''}`;
  URL.revokeObjectURL = () => {};
  g.Audio = FakeAudio;
  g.MediaMetadata = class {
    constructor(public init: unknown) {}
  };
  g.window = { setInterval, clearInterval, setTimeout, clearTimeout, addEventListener: () => {} };
  g.document = { addEventListener: () => {}, hidden: false, visibilityState: 'visible' };
  g.localStorage = { getItem: () => null, setItem: () => {} };
  g.matchMedia = () => ({ matches: false });
  g.screen = { width: 1280, height: 800 };
  const mediaSession = {
    get playbackState() {
      return ms.playbackState;
    },
    set playbackState(v: string) {
      ms.playbackState = v;
    },
    set metadata(v: unknown) {
      ms.metadata = v;
    },
    setActionHandler: (a: string, f: ((d?: unknown) => void) | null) => (f ? ms.handlers.set(a, f) : ms.handlers.delete(a)),
    setPositionState: (p: { position: number; playbackRate: number }) => ms.positions.push(p),
  };
  Object.defineProperty(globalThis, 'navigator', { value: { mediaSession }, configurable: true, writable: true });
  const meta = new Map<string, unknown>();
  const db = { put: async (_s: string, v: unknown, k: string) => void meta.set(k, v), get: async (_s: string, k: string) => meta.get(k), delete: async (_s: string, k: string) => void meta.delete(k) };
  const handle = {
    getDirectoryHandle: async () => handle,
    getFileHandle: async (name: string) => ({ getFile: async () => Object.assign(new Blob([name]), { fname: name }) }),
  };
  const lib = { tracks: [] as unknown[], folders: [{ id: 'f', name: 'Music', handle, access: 'granted' }] };
  return { FakeAudio, snd, ms, meta, db, lib };
});

vi.mock('@/library/store', () => ({ libraryDb: async () => h.db, libraryStore: { get: () => h.lib }, sessionFiles: new Map(), coverUrl: async () => null }));
vi.mock('@/library/db', () => ({ logPlay: async () => {} }));
vi.mock('@/player/fx', () => ({ createFx: () => ({}), probeFx: () => {}, probePitch: () => {} }));
vi.mock('@/player/sound', () => ({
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

const track = (n: string): Track => ({ folderId: 'f', fileKey: `${n}.mp3`, title: `Tune ${n}`, artist: 'Test Ensemble', featuring: [], durationMs: 200_000, trackKey: n, coverId: null, album: null }) as unknown as Track;
const id = (n: string) => `f\u0000${n}.mp3`;
const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('M14 player: speed owner, invariant, Media Session, keys', () => {
  let P: typeof import('@/player/player');
  let L: typeof import('@/player/audioLog');
  let S: typeof import('@/player/sound');
  beforeEach(async () => {
    vi.resetModules();
    h.snd.value = { on: true, speed: 1, keepPitch: true, preset: 'flat' };
    h.snd.ls.clear();
    h.ms.handlers.clear();
    h.ms.positions.length = 0;
    h.lib.tracks = ['A', 'B', 'C'].map(track);
    P = await import('@/player/player');
    L = await import('@/player/audioLog');
    S = await import('@/player/sound');
    L.audioLog.clear();
  });
  const el = () => h.FakeAudio.last!;

  it('the speed setting reaches the element even without Web Audio, and survives a song change', async () => {
    await P.player.playList(['A', 'B', 'C'].map(id), 0, 'songs');
    S.sound.set({ speed: 1.25, keepPitch: false });
    expect([el().playbackRate, el().defaultPlaybackRate, el().preservesPitch]).toEqual([1.25, 1.25, false]);
    await P.player.next();
    await flush();
    expect(el().src).toBe('blob:B.mp3');
    expect(el().playbackRate).toBe(1.25);
    expect(L.audioLog.text()).toMatch(/speed setting changed .*"from":1,"to":1.25/);
  });

  it('a foreign write to playbackRate is put back on ratechange and logged', async () => {
    await P.player.playList(['A', 'B'].map(id), 0, 'songs');
    el().playbackRate = 2;
    el().fire('ratechange');
    expect(el().playbackRate).toBe(1);
    expect(L.audioLog.text()).toMatch(/rate mismatch fixed .*"why":"ratechange".*"rate":2/);
  });

  it('Media Session: Play while playing never pauses; Pause while paused never plays; each is logged', async () => {
    await P.player.playList(['A', 'B'].map(id), 0, 'songs');
    expect(el().paused).toBe(false);
    h.ms.handlers.get('play')!();
    await flush();
    expect(el().paused).toBe(false); // the old toggle() paused here
    h.ms.handlers.get('pause')!();
    await flush();
    expect(el().paused).toBe(true);
    h.ms.handlers.get('pause')!();
    await flush();
    expect(el().paused).toBe(true);
    h.ms.handlers.get('play')!();
    await flush();
    expect(el().paused).toBe(false);
    expect(h.ms.playbackState).toBe('playing');
    expect((L.audioLog.text().match(/media session action/g) ?? []).length).toBe(4);
  });

  it('position state follows seeks and rate changes', async () => {
    await P.player.playList(['A', 'B'].map(id), 0, 'songs');
    el().currentTime = 42;
    el().fire('seeked');
    expect(h.ms.positions.at(-1)).toMatchObject({ position: 42, playbackRate: 1 });
    S.sound.set({ speed: 0.85 });
    el().fire('ratechange');
    expect(h.ms.positions.at(-1)).toMatchObject({ playbackRate: 0.85 });
  });

  it('keys: Space pauses even with a song row focused; arrows switch songs; Shift+arrow seeks; sliders keep arrows', async () => {
    await P.player.playList(['A', 'B', 'C'].map(id), 0, 'songs');
    const target = (role: string | null, tag = 'BUTTON') => ({ tagName: tag, isContentEditable: false, closest: (sel: string) => (role && sel.includes(`[role="${role}"]`) ? {} : null) });
    const key = (code: string, k: string, t: unknown, shift = false) => {
      let prevented = false;
      const handled = P.handlePlayerKey({ code, key: k, target: t, shiftKey: shift, ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false, preventDefault: () => (prevented = true) } as unknown as KeyboardEvent);
      return { handled, prevented };
    };
    expect(key('Space', ' ', target(null))).toEqual({ handled: true, prevented: true });
    await flush();
    expect(el().paused).toBe(true); // a focused row no longer replays the song
    expect(key('Space', ' ', target('slider')).handled).toBe(false);
    expect(key('Space', ' ', target(null, 'INPUT')).handled).toBe(false);
    expect(key('ArrowRight', 'ArrowRight', target(null)).handled).toBe(true);
    await flush();
    expect(P.playerStore.get().queue.current).toBe(id('B'));
    el().currentTime = 20;
    key('ArrowLeft', 'ArrowLeft', target(null), true);
    expect(el().currentTime).toBe(15);
    for (const role of ['slider', 'tablist', 'radiogroup', 'menu', 'listbox']) expect(key('ArrowRight', 'ArrowRight', target(role)).handled).toBe(false);
    expect(P.playerStore.get().queue.current).toBe(id('B'));
  });
});
