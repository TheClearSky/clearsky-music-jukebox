import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { openLibraryDb } from '@/library/db';
import type { Track } from '@/library/model';
import { getRecords, NOT_FOUND_RETRY_MS } from '@/lyrics/cache';
import { LRCLIB_CLIENT, lookupLrclib, scoreRecord, type LrclibQuery, type LrclibResult } from '@/lyrics/lrclib';
import { parseLrc } from '@/lyrics/lrc';
import { resolveLyrics, type ResolveDeps } from '@/lyrics/resolve';
import { chooseLyrics, sidecarKeys, type Candidate } from '@/lyrics/sources';
import { GET_WORD_SYNCED, NOT_FOUND, SEARCH_HINDI } from './fixtures/lrclib';

type Call = { url: string; headers: Record<string, string> };
function fakeFetch(routes: ((url: URL) => { status: number; body: unknown; headers?: Record<string, string> } | null)[]) {
  const calls: Call[] = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const u = new URL(url);
    for (const r of routes) {
      const hit = r(u);
      if (hit) return new Response(JSON.stringify(hit.body), { status: hit.status, headers: hit.headers });
    }
    return new Response('{}', { status: 500 });
  };
  return { f, calls };
}
const noSleep = async () => {};

describe('LRCLIB client', () => {
  const q: LrclibQuery = { artist: 'The Demo Choir', title: 'Paper Boats (Official Video)', album: 'Night Market', durationSec: 200.04 };

  it('/api/get with the signature; word-synced lyricsfile becomes enhanced LRC; identifies the app, sends nothing else', async () => {
    const { f, calls } = fakeFetch([(u) => (u.pathname === '/api/get' ? { status: 200, body: GET_WORD_SYNCED } : null)]);
    const r = await lookupLrclib(q, { fetch: f, sleep: noSleep });
    expect(calls).toHaveLength(1);
    const u = new URL(calls[0].url);
    expect(Object.fromEntries(u.searchParams)).toEqual({ artist_name: 'The Demo Choir', track_name: 'Paper Boats', album_name: 'Night Market', duration: '200' });
    expect(calls[0].headers).toEqual({ 'Lrclib-Client': LRCLIB_CLIENT });
    expect(r).toMatchObject({ found: true, id: 390, words: true, instrumental: false });
    const lines = parseLrc((r as Extract<LrclibResult, { found: true }>).synced!).lines;
    expect(lines.map((l) => l.text)).toEqual(['Fold it once', 'Send it down the river']);
    expect(lines[1].words!.map((w) => w.text.trim())).toEqual(['Send', 'it', 'down', 'the river']);
  });

  it('404 on get falls back to search and picks the best record (title, artist, duration, synced)', async () => {
    const { f, calls } = fakeFetch([
      (u) => (u.pathname === '/api/get' ? { status: 404, body: NOT_FOUND } : null),
      (u) => (u.pathname === '/api/search' ? { status: 200, body: SEARCH_HINDI } : null),
    ]);
    const r = await lookupLrclib({ artist: 'Arjun Sen', title: 'Saffronia', album: null, durationSec: 268.4 }, { fetch: f, sleep: noSleep });
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/api/get', '/api/search']);
    expect(new URL(calls[0].url).searchParams.has('album_name')).toBe(false);
    // 11950167 / 12380769 / 25260022 all fit; exact title + 268 s + synced wins; the 240 s lofi flip never does.
    expect(r.found && [11950167, 12380769, 25260022, 3500134].includes(r.id)).toBe(true);
    expect(scoreRecord(SEARCH_HINDI[4], { artist: 'Arjun Sen', title: 'Saffronia', album: null, durationSec: 268 })).toBe(-1);
  });

  it('search with no match is "not found"; unknown artist skips /api/get', async () => {
    const { f, calls } = fakeFetch([(u) => (u.pathname === '/api/search' ? { status: 200, body: SEARCH_HINDI } : null)]);
    const r = await lookupLrclib({ artist: 'Unknown artist', title: 'Some Other Song', album: null, durationSec: 180 }, { fetch: f, sleep: noSleep });
    expect(r).toEqual({ found: false });
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/api/search']);
  });

  it('honours Retry-After on 429 once, then succeeds', async () => {
    let n = 0;
    const waits: number[] = [];
    const { f } = fakeFetch([(u) => (u.pathname === '/api/get' ? (n++ === 0 ? { status: 429, body: { scope: 'ip' }, headers: { 'Retry-After': '3' } } : { status: 200, body: GET_WORD_SYNCED }) : null)]);
    const r = await lookupLrclib(q, { fetch: f, sleep: async (ms) => void waits.push(ms) });
    expect(r.found).toBe(true);
    expect(waits.some((w) => w >= 3000 && w <= 3900)).toBe(true);
  });

  it('a server error throws (so nothing is cached)', async () => {
    const { f } = fakeFetch([(u) => (u.pathname === '/api/get' ? { status: 500, body: {} } : null)]);
    await expect(lookupLrclib(q, { fetch: f, sleep: noSleep })).rejects.toThrow('500');
  });
});

describe('best source', () => {
  const synced = (source: Candidate['source']): Candidate => ({ source, synced: `[00:01.00]${source}`, plain: null });
  const plain = (source: Candidate['source']): Candidate => ({ source, synced: null, plain: `${source} words` });
  it('synced beats plain at any rank; local beats online beats auto', () => {
    expect(chooseLyrics([plain('embedded'), synced('lrclib')])).toMatchObject({ kind: 'synced', source: 'lrclib' });
    expect(chooseLyrics([synced('whisper'), synced('lrclib'), synced('embedded')])).toMatchObject({ kind: 'synced', source: 'embedded' });
    expect(chooseLyrics([synced('embedded'), synced('sidecar')])).toMatchObject({ source: 'sidecar' });
    expect(chooseLyrics([plain('lrclib'), plain('sidecar')])).toMatchObject({ kind: 'plain', source: 'sidecar' });
    expect(chooseLyrics([synced('whisper')])).toMatchObject({ kind: 'synced', auto: true });
    expect(chooseLyrics([{ source: 'lrclib', synced: null, plain: null, instrumental: true }])).toEqual({ kind: 'instrumental', source: 'lrclib' });
    expect(chooseLyrics([null, undefined])).toEqual({ kind: 'none' });
    // LRC with only empty lines is not usable lyrics
    expect(chooseLyrics([{ source: 'sidecar', synced: '[00:01.00]\n[00:02.00]', plain: null }, plain('embedded')])).toMatchObject({ kind: 'plain' });
  });
  it('sidecar names keep the folder and base name', () => {
    expect(sidecarKeys('My songs/001 - A - B [id].opus')[0]).toBe('My songs/001 - A - B [id].lrc');
    expect(sidecarKeys('x.y.mp3')[0]).toBe('x.y.lrc');
  });
});

const track = (over: Partial<Track> = {}): Track => ({
  fileKey: 'Music/Paper Boats.mp3', folderId: 'f1', trackKey: 'demo choir|paper boats|50', title: 'Paper Boats', artist: 'The Demo Choir', featuring: [], album: 'Night Market', albumArtist: null,
  trackNo: null, discNo: null, year: null, uploadDate: null, genres: [], durationMs: 200_000, codec: null, bitrate: null, sampleRate: null, coverId: null, coverSource: null,
  plainLyrics: null, sourceUrl: null, raw: { title: null, artist: null, genre: null }, sizeBytes: 123, lastModified: 456, scannedAt: 0, metadataVersion: 5, unplayable: false, ...over,
});

describe('resolveLyrics (fake folder, fake LRCLIB, real IndexedDB shape)', () => {
  async function setup(over: Partial<ResolveDeps> = {}) {
    const db = await openLibraryDb(`test-lyrics-${Math.random()}`);
    const counts = { lookup: 0, file: 0, embedded: 0 };
    const deps: ResolveDeps = {
      db,
      online: false,
      readSidecar: async () => '',
      readAudioFile: async () => (counts.file++, new Blob(['x'])),
      readEmbedded: async () => (counts.embedded++, { synced: null, plain: null }),
      lookup: async () => (counts.lookup++, { found: false }),
      ...over,
    };
    return { db, deps, counts };
  }

  it('online off: never asks LRCLIB; nothing found = none, and the tag read is cached per file version', async () => {
    const { deps, counts } = await setup();
    expect((await resolveLyrics(track(), deps)).lyrics).toEqual({ kind: 'none' });
    await resolveLyrics(track(), deps);
    expect(counts).toEqual({ lookup: 0, file: 1, embedded: 1 });
    await resolveLyrics(track({ lastModified: 999 }), deps); // the file changed: read again
    expect(counts.embedded).toBe(2);
  });

  it('sidecar .lrc wins over the scan plain lyrics; LRCLIB not asked when local is synced', async () => {
    const { deps, counts } = await setup({ online: true, readSidecar: async () => '[00:01.00]From the sidecar' });
    const r = await resolveLyrics(track({ plainLyrics: 'tag words' }), deps);
    expect(r.lyrics).toMatchObject({ kind: 'synced', source: 'sidecar' });
    expect(counts.lookup).toBe(0);
    expect(counts.file).toBe(0); // synced locally: the file's tags are not even read
  });

  it('plain local + online on: LRCLIB synced wins, is cached, and a not-found is cached for 14 days', async () => {
    let t = 1_000_000;
    const { db, deps, counts } = await setup({ online: true, now: () => t, lookup: async () => (counts.lookup++, { found: true, id: 1, synced: '[00:02.00]online', plain: 'online', instrumental: false, words: false }) });
    const r = await resolveLyrics(track({ plainLyrics: 'tag words' }), deps);
    expect(r.lyrics).toMatchObject({ kind: 'synced', source: 'lrclib' });
    expect(r.info.onlineChecked).toBe(true);
    await resolveLyrics(track({ plainLyrics: 'tag words' }), deps);
    expect(counts.lookup).toBe(1); // from the cache

    const other = track({ trackKey: 'x|y|1' });
    deps.lookup = async () => (counts.lookup++, { found: false });
    expect((await resolveLyrics(other, deps)).lyrics.kind).toBe('none');
    await resolveLyrics(other, deps);
    expect(counts.lookup).toBe(2);
    await resolveLyrics({ ...other, title: 'A better reading' }, deps); // the names were read better since: asked again, once
    await resolveLyrics({ ...other, title: 'A better reading' }, deps);
    expect(counts.lookup).toBe(3);
    counts.lookup = 2;
    t += NOT_FOUND_RETRY_MS + 1;
    await resolveLyrics(other, deps);
    expect(counts.lookup).toBe(3);
    expect((await getRecords(db, 'x|y|1')).lrclib).toMatchObject({ found: false });
  });

  it('a failed lookup caches nothing and says so', async () => {
    const { db, deps } = await setup({ online: true, lookup: async () => Promise.reject(new Error('offline')) });
    const r = await resolveLyrics(track(), deps);
    expect(r.info.onlineError).toBe('offline');
    expect((await getRecords(db, track().trackKey)).lrclib).toBeUndefined();
  });

  it('an unreadable folder still shows what was cached; embedded SYLT is used', async () => {
    const { deps } = await setup({ readEmbedded: async () => ({ synced: '[00:03.00]from SYLT', plain: null }) });
    expect((await resolveLyrics(track(), deps)).lyrics).toMatchObject({ kind: 'synced', source: 'embedded' });
    deps.readSidecar = async () => null;
    deps.readAudioFile = async () => null;
    const r = await resolveLyrics(track(), deps);
    expect(r.lyrics).toMatchObject({ kind: 'synced', source: 'embedded' });
    expect(r.info.localReadable).toBe(false);
  });
});
