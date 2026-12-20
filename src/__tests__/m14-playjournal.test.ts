import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@/library/model';
import type { PlayRow } from '@/player/playLog';

/*
 * M14 leftovers: a song heard just before a reload could miss the listening log (the page-close checkpoint was an async
 * IndexedDB write). Now a synchronous localStorage journal is written when the page goes hidden / away and when a play
 * ends, and the next load replays it into the log once. Pure journal rules first, then the player with a stubbed page
 * (as m11-wp1-player.test.ts) where an IndexedDB write that "never lands" is simulated by dropping it.
 */
const h = vi.hoisted(() => {
  type Fn = () => void;
  class FakeAudio {
    static last: FakeAudio | null = null;
    src = '';
    currentTime = 0;
    paused = true;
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
      this.fire('playing');
      return Promise.resolve();
    }
  }
  const winL = new Map<string, Fn[]>();
  const docL = new Map<string, Fn[]>();
  const add = (m: Map<string, Fn[]>) => (t: string, f: Fn) => void m.set(t, [...(m.get(t) ?? []), f]);
  const g = globalThis as Record<string, unknown>;
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
  g.Audio = FakeAudio;
  g.window = { setInterval: () => 0, clearInterval: () => {}, setTimeout, clearTimeout, addEventListener: add(winL) };
  const doc = { addEventListener: add(docL), hidden: false };
  g.document = doc;
  const store = new Map<string, string>();
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  g.matchMedia = () => ({ matches: false });
  g.screen = { width: 1280, height: 800 };
  if (typeof navigator === 'undefined') Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  const meta = new Map<string, unknown>();
  const rows: PlayRow[] = [];
  /** false = IndexedDB writes never land (the page is gone before they finish). */
  const idb = { lands: true };
  const never = new Promise<void>(() => {});
  const db = {
    put: async (_s: string, v: unknown, k: string) => (idb.lands ? void meta.set(k, structuredClone(v)) : never),
    get: async (_s: string, k: string) => meta.get(k),
    delete: async (_s: string, k: string) => (idb.lands ? void meta.delete(k) : never),
    getAllFromIndex: async (_s: string, _i: string, t0: number) => rows.filter((r) => r.t0 === t0),
  };
  const logPlay = async (_d: unknown, row: PlayRow) => (idb.lands ? void rows.push(structuredClone(row)) : never);
  const handle = { getDirectoryHandle: async () => handle, getFileHandle: async (name: string) => ({ getFile: async () => new Blob([name]) }) };
  const lib = { tracks: [] as unknown[], folders: [{ id: 'f', name: 'Music', handle, access: 'granted' }] };
  const fire = (m: Map<string, Fn[]>, t: string) => (m.get(t) ?? []).forEach((f) => f());
  return { FakeAudio, store, meta, db, lib, rows, idb, logPlay, winL, docL, doc, fire };
});

vi.mock('@/library/store', () => ({ libraryDb: async () => h.db, libraryStore: { get: () => h.lib }, sessionFiles: new Map(), coverUrl: async () => null }));
vi.mock('@/library/db', () => ({ logPlay: (d: unknown, row: PlayRow) => h.logPlay(d, row) }));
vi.mock('@/player/fx', () => ({ createFx: () => ({}), probeFx: () => {}, probePitch: () => {} }));
vi.mock('@/player/sound', () => ({ sound: { get: () => ({}), subscribe: () => () => {} } }));
vi.mock('@theclearsky/easy-folder-management-ui', () => ({ folderPermission: async () => 'granted' }));

import { JOURNAL_KEY, journalCheckpoint, journalDone, journalEnded, journalRules, readJournal, rowsToRecover } from '@/player/playJournal';

const track = (n: string): Track => ({ folderId: 'f', fileKey: `${n}.mp3`, title: `Song ${n}`, artist: 'X', featuring: [], durationMs: 200_000, trackKey: n, coverId: null, album: null }) as unknown as Track;
const id = (n: string) => `f\u0000${n}.mp3`;
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};
let now = Date.UTC(2026, 11, 19, 21, 0);
const row = (over: Partial<PlayRow>): PlayRow => ({ v: 1, t0: 1000, tz: 0, trackKey: 'A', d: 200_000, p0: 0, heard: 5000, wall: 5000, maxPos: 5000, end: 'recovered', skip: false, counted: false, seeks: 0, pauses: 0, src: 'songs', shuffle: false, repeat: 'off', vol: 100, rate: 100, device: 'desktop', installed: false, bg: 0, session: 1, ...over });

/** A page load: fresh modules over the same localStorage (listeners of the old page dropped). */
async function load() {
  vi.resetModules();
  h.winL.clear();
  h.docL.clear();
  return import('@/player/player');
}

beforeEach(() => {
  h.store.clear();
  h.meta.clear();
  h.rows.length = 0;
  h.idb.lands = true;
  h.doc.hidden = false;
  journalRules.on = true;
  h.lib.tracks = ['S1', 'S2', 'S3'].map(track);
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => vi.restoreAllMocks());
vi.setConfig({ testTimeout: 20_000 });

describe('play journal: rules', () => {
  it('one checkpoint per play (the newer replaces), an ended row replaces it, done forgets it', () => {
    journalCheckpoint(row({ heard: 1000 }));
    journalCheckpoint(row({ heard: 3000 }));
    journalCheckpoint(row({ t0: 2000, trackKey: 'B', heard: 10 }));
    expect(readJournal().open.map((r) => r.heard)).toEqual([3000, 10]);
    journalEnded(row({ heard: 4000, end: 'next' }));
    expect(readJournal().open.map((r) => r.trackKey)).toEqual(['B']);
    expect(readJournal().ended.map((r) => r.end)).toEqual(['next']);
    journalDone(row({}));
    journalDone(row({ t0: 2000, trackKey: 'B' }));
    expect(readJournal()).toEqual({ open: [], ended: [] });
    expect(h.store.has(JOURNAL_KEY)).toBe(false); // an empty journal leaves no key behind
  });

  it('recovery: a finished row beats checkpoints; between checkpoints the one that heard more; nothing heard = no row', () => {
    const j = { open: [row({ heard: 3000 }), row({ t0: 2000, trackKey: 'B', heard: 0 })], ended: [row({ t0: 3000, trackKey: 'C', end: 'completed', heard: 0 })] };
    expect(rowsToRecover(j, row({ heard: 9000 })).map((r) => [r.trackKey, r.heard])).toEqual([['A', 9000], ['C', 0]]);
    expect(rowsToRecover(j, row({ heard: 100 })).map((r) => r.heard)).toEqual([3000, 0]);
    const ended = { open: [row({ heard: 3000 })], ended: [row({ heard: 3500, end: 'next' })] };
    expect(rowsToRecover(ended, row({ heard: 9000 })).map((r) => r.end)).toEqual(['next']);
  });

  it('a broken journal reads as empty; the switch off writes nothing; at most 50 finished rows', () => {
    h.store.set(JOURNAL_KEY, '{not json');
    expect(readJournal()).toEqual({ open: [], ended: [] });
    journalRules.on = false;
    journalCheckpoint(row({}));
    expect(h.store.get(JOURNAL_KEY)).toBe('{not json');
    journalRules.on = true;
    for (let i = 0; i < 60; i++) journalEnded(row({ t0: i }));
    const e = readJournal().ended;
    expect(e).toHaveLength(50);
    expect(e[0].t0).toBe(10);
  });
});

describe('play journal: at the player', () => {
  it('heard 8 s, page hidden, the IndexedDB write never lands, reload: the play is in the log once', async () => {
    let P = await load();
    await P.player.playList(['S1', 'S2'].map(id), 0, 'songs', { label: 'Mix' });
    await flush();
    now += 8000;
    h.idb.lands = false; // the page is about to go: nothing async lands from here
    h.doc.hidden = true;
    h.fire(h.docL, 'visibilitychange');
    h.fire(h.winL, 'pagehide');
    await flush(); // the page's async IndexedDB writes start now, and never land
    expect(readJournal().open.map((r) => [r.trackKey, r.heard])).toEqual([['S1', 8000]]);
    expect(h.meta.has('currentPlay')).toBe(false);
    // next load
    h.idb.lands = true;
    h.doc.hidden = false;
    now += 60_000;
    P = await load();
    await P.recoverCheckpoint();
    expect(h.rows.map((r) => [r.trackKey, r.heard, r.end])).toEqual([['S1', 8000, 'recovered']]);
    expect(readJournal()).toEqual({ open: [], ended: [] });
    await P.recoverCheckpoint(); // a second start logs nothing more
    expect(h.rows).toHaveLength(1);
  });

  it('the old behaviour (switch off) loses that play', async () => {
    journalRules.on = false;
    let P = await load();
    const J = await import('@/player/playJournal');
    J.journalRules.on = false; // the fresh module's switch
    await P.player.playList(['S1'].map(id), 0, 'songs', { label: 'Mix' });
    await flush();
    now += 8000;
    h.idb.lands = false;
    h.doc.hidden = true;
    h.fire(h.docL, 'visibilitychange');
    h.fire(h.winL, 'pagehide');
    await flush();
    h.idb.lands = true;
    P = await load();
    await P.recoverCheckpoint();
    expect(h.rows).toHaveLength(0);
  });

  it('a song that ended right before the reload (its log write cut off) is logged on the next load, once', async () => {
    let P = await load();
    await P.player.playList(['S1', 'S2'].map(id), 0, 'songs', { label: 'Mix' });
    await flush();
    now += 200_000;
    h.idb.lands = false;
    h.FakeAudio.last!.fire('ended'); // S1 completes; its row's IndexedDB write never lands (the page reloads)
    await flush();
    expect(readJournal().ended.map((r) => [r.trackKey, r.end])).toEqual([['S1', 'completed']]);
    h.idb.lands = true;
    P = await load();
    await P.recoverCheckpoint();
    expect(h.rows.map((r) => [r.trackKey, r.end, r.heard, r.counted])).toEqual([['S1', 'completed', 200_000, true]]);
    expect(readJournal()).toEqual({ open: [], ended: [] });
  });

  it('a journal row whose write DID land is not logged a second time', async () => {
    const P = await load();
    await P.player.playList(['S1', 'S2'].map(id), 0, 'songs', { label: 'Mix' });
    await flush();
    now += 200_000;
    h.FakeAudio.last!.fire('ended');
    await flush();
    expect(h.rows.map((r) => r.trackKey)).toEqual(['S1']);
    expect(readJournal().ended).toEqual([]); // written, then forgotten once the log had it
    // the page closed between the write landing and the journal clearing: put it back by hand
    journalEnded(h.rows[0]);
    const Q = await load();
    await Q.recoverCheckpoint();
    expect(h.rows.map((r) => r.trackKey)).toEqual(['S1']);
    expect(readJournal()).toEqual({ open: [], ended: [] });
  });
});
