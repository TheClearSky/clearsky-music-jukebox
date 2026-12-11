import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { openLibraryDb, putBatch, removeMissing, tracksInFolder } from '@/library/db';
import type { Track } from '@/library/model';
import { scanFolder, type DirLike, type FileLike, type ScanProgress } from '@/library/scan';
import { buildIndex, facets, loadIndex, searchTracks, serialiseIndex, trackId } from '@/library/search';

/** A real, tiny PCM WAV (mono 8 kHz 16-bit) of `seconds` length. */
function wav(seconds: number): Uint8Array {
  const rate = 8000, samples = Math.round(rate * seconds), data = samples * 2;
  const b = new DataView(new ArrayBuffer(44 + data));
  const s = (o: number, t: string) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  s(0, 'RIFF'); b.setUint32(4, 36 + data, true); s(8, 'WAVE'); s(12, 'fmt ');
  b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, rate, true);
  b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); s(36, 'data'); b.setUint32(40, data, true);
  return new Uint8Array(b.buffer);
}

type MemFile = { bytes: Uint8Array; lastModified: number; type?: string };
function memDir(name: string, tree: Record<string, MemFile | Record<string, unknown>>): DirLike {
  return {
    kind: 'directory',
    name,
    async *entries() {
      for (const [n, v] of Object.entries(tree)) {
        if (v && typeof v === 'object' && 'bytes' in v) {
          const f = v as MemFile;
          const handle: FileLike = { kind: 'file', name: n, getFile: async () => new File([f.bytes as Uint8Array<ArrayBuffer>], n, { lastModified: f.lastModified, type: f.type ?? '' }) };
          yield [n, handle] as [string, FileLike];
        } else yield [n, memDir(n, v as Record<string, MemFile>)] as [string, DirLike];
      }
    },
  };
}

function sinkFor(db: Awaited<ReturnType<typeof openLibraryDb>>, folderId: string, existing: Track[]) {
  const progress: ScanProgress[] = [];
  return {
    progress,
    sink: {
      existing: new Map(existing.map((t) => [t.fileKey, t])),
      saveBatch: (t: Track[], c: Parameters<typeof putBatch>[2]) => putBatch(db, t, c),
      removeMissing: async (keep: ReadonlySet<string>) => (await removeMissing(db, folderId, keep)).tracks,
      progress: (p: ScanProgress) => progress.push(p),
    },
  };
}

describe('scanFolder + IndexedDB', () => {
  it('scans, keeps unchanged files, re-reads changed ones and drops deleted ones', async () => {
    const db = await openLibraryDb(`test-${Math.random()}`);
    const jpg = { bytes: new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]), lastModified: 1, type: 'image/jpeg' };
    const tree: Record<string, any> = {
      'Song playlist': {
        '001 - Tove Lo - Blood In Your Eyes [UqdOZmMQfSk].wav': { bytes: wav(2), lastModified: 1000 },
        '001 - Tove Lo - Blood In Your Eyes [UqdOZmMQfSk].jpg': jpg,
        '002 - Who Wanted [IHeegWng7so].wav': { bytes: wav(1), lastModified: 1000 },
        'notes.txt': { bytes: new Uint8Array([1]), lastModified: 1 },
      },
      '.hidden': { 'x.wav': { bytes: wav(1), lastModified: 1 } },
    };

    // First scan.
    let { sink } = sinkFor(db, 'f1', []);
    let r = await scanFolder(memDir('Music', tree), 'f1', sink, () => 5000);
    expect(r).toMatchObject({ found: 2, added: 2, unchanged: 0, failed: 0, removed: 0 });
    let tracks = await tracksInFolder(db, 'f1');
    const tove = tracks.find((t) => t.fileKey.startsWith('Song playlist/001'))!;
    expect(tove).toMatchObject({ title: 'Blood In Your Eyes', artist: 'Tove Lo', coverSource: 'sidecar' });
    expect(tove.durationMs).toBeGreaterThan(1900);
    expect(tove.coverId).toMatch(/^[0-9a-f]{64}$/);

    // Rescan, nothing changed: nothing re-read.
    ({ sink } = sinkFor(db, 'f1', tracks));
    r = await scanFolder(memDir('Music', tree), 'f1', sink);
    expect(r).toMatchObject({ found: 2, added: 0, updated: 0, unchanged: 2 });

    // A metadata upgrade re-reads a known file but keeps its trackKey (likes, playlists and stats are keyed on it).
    const stale = tracks.map((t) => (t === tove ? { ...t, metadataVersion: 1, trackKey: 'old-key', artist: 'Tove Lo x Someone' } : t));
    ({ sink } = sinkFor(db, 'f1', stale));
    r = await scanFolder(memDir('Music', tree), 'f1', sink);
    expect(r).toMatchObject({ found: 2, updated: 1, unchanged: 1 });
    const reread = (await tracksInFolder(db, 'f1')).find((t) => t.fileKey === tove.fileKey)!;
    expect(reread).toMatchObject({ trackKey: 'old-key', artist: 'Tove Lo' });
    tracks = await tracksInFolder(db, 'f1');

    // A listing with no audio at all (folder unreachable) never wipes the library.
    ({ sink } = sinkFor(db, 'f1', tracks));
    r = await scanFolder(memDir('Music', {}), 'f1', sink);
    expect(r).toMatchObject({ found: 0, removed: 0 });
    expect((await tracksInFolder(db, 'f1')).length).toBe(2);

    // One file changed, one deleted.
    tree['Song playlist']['002 - Who Wanted [IHeegWng7so].wav'] = { bytes: wav(3), lastModified: 2000 };
    delete tree['Song playlist']['001 - Tove Lo - Blood In Your Eyes [UqdOZmMQfSk].wav'];
    ({ sink } = sinkFor(db, 'f1', tracks));
    r = await scanFolder(memDir('Music', tree), 'f1', sink);
    expect(r).toMatchObject({ found: 1, updated: 1, removed: 1 });
    tracks = await tracksInFolder(db, 'f1');
    expect(tracks.map((t) => t.title)).toEqual(['Who Wanted']);
    expect(tracks[0].durationMs).toBeGreaterThan(2900);
    expect(await db.count('covers')).toBe(0); // the only cover's track was deleted, so the cover went too
  });
});

describe('search', () => {
  const t = (over: Partial<Track>): Track => ({
    fileKey: 'a.opus', folderId: 'f1', trackKey: 'k', title: '', artist: '', featuring: [], album: null, albumArtist: null,
    trackNo: null, discNo: null, year: null, uploadDate: null, genres: [], durationMs: 1, codec: null, bitrate: null, sampleRate: null,
    coverId: null, coverSource: null, plainLyrics: null, sourceUrl: null, raw: { title: null, artist: null, genre: null },
    sizeBytes: 1, lastModified: 1, scannedAt: 1, metadataVersion: 1, unplayable: false, ...over,
  });
  const lib = [
    t({ fileKey: 'p/1.opus', title: 'Blood In Your Eyes', artist: 'Tove Lo', album: 'Grand Theft Auto VI: The Album' }),
    t({ fileKey: 'p/2.opus', title: 'Formation', artist: 'Beyoncé', genres: ['R&B'], year: 2016 }),
    t({ fileKey: 'p/3.opus', title: 'Bring Me To Life', artist: 'Evanescence', featuring: ['Paul McCoy'], genres: ['Rock'], year: 2003 }),
  ];

  it('finds by prefix, accent-free, typo-tolerant, and across fields', () => {
    const idx = buildIndex(lib);
    expect(searchTracks(idx, 'tove')[0].id).toBe(trackId(lib[0]));
    expect(searchTracks(idx, 'beyonce')[0].id).toBe(trackId(lib[1]));
    expect(searchTracks(idx, 'evanesence')[0].id).toBe(trackId(lib[2])); // typo
    expect(searchTracks(idx, 'mccoy')[0].id).toBe(trackId(lib[2])); // featured artist
    expect(searchTracks(idx, 'grand theft')[0].id).toBe(trackId(lib[0])); // album
  });

  it('survives a save and load round trip', () => {
    const idx = loadIndex(serialiseIndex(buildIndex(lib)));
    expect(searchTracks(idx, 'formation')[0].id).toBe(trackId(lib[1]));
  });

  it('counts facets', () => {
    const f = facets(lib);
    expect(f.genres.get('Rock')).toBe(1);
    expect(f.decades.get('2010s')).toBe(1);
    expect(f.formats.get('opus')).toBe(3);
  });

  it('is fast at 5,000 tracks', () => {
    const big = Array.from({ length: 5000 }, (_, i) => t({ fileKey: `p/${i}.opus`, title: `Song ${i} moon river ${i % 97}`, artist: `Artist ${i % 400}` }));
    const idx = buildIndex(big);
    // Warm up (JIT), then the median of 21 runs: one slow run from GC or a busy machine (or a CI runner) can't fail it.
    for (let i = 0; i < 5; i++) searchTracks(idx, 'moon rive');
    const runs = Array.from({ length: 21 }, () => {
      const t0 = performance.now();
      searchTracks(idx, 'moon rive');
      return performance.now() - t0;
    }).sort((a, b) => a - b);
    // About 6 ms alone and 26 ms with the whole suite running in parallel on one machine; 60 ms still catches a 10x slowdown.
    expect(runs[10]).toBeLessThan(60);
  });
});
