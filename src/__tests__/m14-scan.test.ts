import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { METADATA_VERSION, type Track } from '@/library/model';
import type { ScanProgress } from '@/library/scan';

/**
 * M14 item 7 (2026-12-18: "when i link a folder newly, there's no indication that anything is getting scanned, and songs
 * dont appear as they are scanned, all at the end"): the scan's saved batches join the shown list while it runs.
 */

// The scan worker, replaced by a hand-driven fake: each startScan is recorded and finishes when the test says so.
type FakeScan = { folderId: string; onProgress: (p: ScanProgress) => void; onBatch?: (t: Track[]) => void; finish: () => void; cancelled: boolean };
const h = vi.hoisted(() => ({ scans: [] as FakeScan[] }));
vi.mock('@/library/scanClient', () => ({
  startScan: (source: { folderId: string }, onProgress: (p: ScanProgress) => void, onBatch?: (t: Track[]) => void) => {
    let finish!: () => void;
    const done = new Promise<{ progress: ScanProgress & { unreadable: number }; trackCount: number }>((resolve) => {
      finish = () => resolve({ progress: { phase: 'done', found: 0, done: 0, added: 0, updated: 0, unchanged: 0, failed: 0, removed: 0, unreadable: 0 }, trackCount: 0 });
    });
    // A real worker stops at the next file once cancelled, then reports done.
    const s: FakeScan = { folderId: source.folderId, onProgress, onBatch, finish, cancelled: false };
    h.scans.push(s);
    return { cancel: () => ((s.cancelled = true), finish()), done };
  },
}));
vi.mock('@theclearsky/easy-folder-management-ui', () => ({ folderPermission: async () => 'granted' }));

const { library, libraryStore, libraryDb, mergeScanned, scanBatcher, scanProgressStore, scanTuning, sessionFiles } = await import('@/library/store');
const { putBatch } = await import('@/library/db');
const { searchTracks, trackId } = await import('@/library/search');

const track = (folderId: string, fileKey: string, title = fileKey, trackKey = `k|${folderId}|${fileKey}`): Track =>
  ({
    folderId, fileKey, trackKey, title, artist: 'Made Up Act', featuring: [], album: null, albumArtist: null, trackNo: null, discNo: null, year: null, uploadDate: null,
    genres: [], durationMs: 100_000, codec: null, bitrate: null, sampleRate: null, coverId: null, coverSource: null, plainLyrics: null, sourceUrl: null,
    raw: { title: null, artist: null, genre: null }, sizeBytes: 1, lastModified: 1, scannedAt: 1, metadataVersion: 5, unplayable: false,
  }) as Track;
const ids = (ts: readonly Track[]) => ts.map((t) => `${t.folderId}/${t.fileKey}`);
const all = () => () => true;

describe('mergeScanned', () => {
  const known = new Set(['f1', 'f2']);
  it('replaces a song by its folder + file and adds new ones at the end', () => {
    const before = [track('f1', 'a.mp3', 'A'), track('f1', 'b.mp3', 'B')];
    const out = mergeScanned(before, [track('f1', 'b.mp3', 'B (new tags)'), track('f1', 'c.mp3', 'C')], known, all());
    expect(ids(out)).toEqual(['f1/a.mp3', 'f1/b.mp3', 'f1/c.mp3']);
    expect(out[1].title).toBe('B (new tags)');
    expect(out[0]).toBe(before[0]); // untouched songs keep their objects (memos, rows)
  });
  it('returns the same list when nothing joins (a rescan of unchanged files posts nothing)', () => {
    const before = [track('f1', 'a.mp3')];
    expect(mergeScanned(before, [], known, all())).toBe(before);
    expect(mergeScanned(before, [track('gone', 'x.mp3')], known, all())).toBe(before);
  });
  it('drops songs of a folder no longer in the library (removed while it was scanned)', () => {
    expect(ids(mergeScanned([], [track('gone', 'x.mp3'), track('f2', 'y.mp3')], known, all()))).toEqual(['f2/y.mp3']);
  });
  it('shows one copy of a song found in two folders, preferring the one that can play (as reload does)', () => {
    const a = track('f1', 'a.mp3', 'Same', 'same-key');
    const b = track('f2', 'a.mp3', 'Same', 'same-key');
    expect(ids(mergeScanned([a], [b], known, all()))).toEqual(['f1/a.mp3']);
    expect(ids(mergeScanned([a], [b], known, (id) => id === 'f2'))).toEqual(['f2/a.mp3']);
  });
  it('a batch that saves the same file twice keeps the later copy', () => {
    const out = mergeScanned([], [track('f1', 'a.mp3', 'first'), track('f1', 'a.mp3', 'second')], known, all());
    expect(out.map((t) => t.title)).toEqual(['second']);
  });
});

describe('sortByTitle', () => {
  it('gives exactly the order of sort(byTitle)', async () => {
    const { byTitle, sortByTitle } = await import('@/library/ui/groups');
    const titles = ['"Quoted"', 'the Orbit', 'Älva', 'alva', '10 Lanterns', '2 Lanterns', '(Bracket) Song', 'Zed', 'zed', 'Éclat', '', '#Tag'];
    const list = titles.flatMap((t, i) => [track('f1', `${i}a`, t), { ...track('f1', `${i}b`, t), artist: i % 2 ? 'Bren' : 'ash' }]);
    for (let r = 0; r < 5; r++) {
      const shuffled = [...list].sort(() => Math.random() - 0.5);
      expect(sortByTitle(shuffled)).toEqual([...shuffled].sort(byTitle));
    }
  });
});

describe('scanBatcher', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('shows the first batch at once, then joins at most once per interval', () => {
    const flushes: string[][] = [];
    const b = scanBatcher((t) => flushes.push(ids(t)), 1000);
    b.add([track('f1', '1')]);
    expect(flushes).toEqual([['f1/1']]); // leading: the first songs show as soon as they are saved
    b.add([track('f1', '2')]);
    vi.advanceTimersByTime(400);
    b.add([track('f1', '3')]);
    expect(flushes).toHaveLength(1);
    vi.advanceTimersByTime(599);
    expect(flushes).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(flushes).toEqual([['f1/1'], ['f1/2', 'f1/3']]);
    // quiet for longer than the interval: the next batch shows at once again
    vi.advanceTimersByTime(5000);
    b.add([track('f1', '4')]);
    expect(flushes).toHaveLength(3);
  });
  it('takes the interval from a function at each wait (a slow join spaces the next one out)', () => {
    const flushes: Track[][] = [];
    let ms = 1000;
    const b = scanBatcher((t) => flushes.push(t), () => ms);
    b.add([track('f1', '1')]);
    ms = 3000;
    b.add([track('f1', '2')]);
    vi.advanceTimersByTime(2999);
    expect(flushes).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(flushes).toHaveLength(2);
  });
  it('keeps the newest copy of a song saved twice between joins', () => {
    const flushes: Track[][] = [];
    const b = scanBatcher((t) => flushes.push(t), 1000);
    b.add([track('f1', '0')]);
    b.add([track('f1', 'x', 'old')]);
    b.add([track('f1', 'x', 'new')]);
    vi.advanceTimersByTime(1000);
    expect(flushes[1].map((t) => t.title)).toEqual(['new']);
  });
  it('stop() drops what is waiting and never flushes again (the final reload is the source of truth)', () => {
    const flushes: Track[][] = [];
    const b = scanBatcher((t) => flushes.push(t), 1000);
    b.add([track('f1', '1')]);
    b.add([track('f1', '2')]);
    b.stop();
    vi.advanceTimersByTime(5000);
    b.add([track('f1', '3')]);
    vi.advanceTimersByTime(5000);
    expect(flushes).toHaveLength(1);
  });
});

describe('library.rescan: songs join while the scan runs', () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 200 && !ok(); i++) await tick();
    expect(ok()).toBe(true);
  };
  let folder = 0;
  const newFolder = async () => {
    const id = `f${++folder}`;
    const db = await libraryDb();
    await db.put('folders', { id, name: `Made-up folder ${folder}`, linkedAt: folder, lastScanAt: null, trackCount: 0, handle: null });
    sessionFiles.set(id, new Map()); // opened "for this visit": playable
    await library.load();
    return { id, db };
  };
  const startRescan = (id: string) => {
    const before = h.scans.length;
    const p = library.rescan(id);
    return { p, scan: async () => (await until(() => h.scans.length > before), h.scans[h.scans.length - 1]) };
  };
  afterEach(() => void Object.assign(scanTuning, { flushMs: 1000, maxShare: 0.1 }));

  it('shows saved songs (and finds them by search) before the scan ends; the final reload wins', async () => {
    const { id, db } = await newFolder();
    const run = startRescan(id);
    const s = await run.scan();
    expect(libraryStore.get().scan?.folderId).toBe(id);
    // Progress ticks go to their own store: the library state (and every screen reading it) does not change.
    const before = libraryStore.get();
    s.onProgress({ phase: 'reading', found: 4, done: 1, added: 1, updated: 0, unchanged: 0, failed: 0, removed: 0 });
    expect(libraryStore.get()).toBe(before);
    expect(scanProgressStore.get()?.progress.done).toBe(1);

    const first = [track(id, 'a.mp3', 'Velorquen Tide'), track(id, 'b.mp3', 'Orosau Lit')];
    await putBatch(db, first, []);
    s.onBatch!(first);
    expect(ids(libraryStore.get().tracks.filter((t) => t.folderId === id))).toEqual([`${id}/a.mp3`, `${id}/b.mp3`]);
    const hits = searchTracks(libraryStore.get().index!, 'velorquen').map((r) => String(r.id));
    expect(hits).toEqual([trackId(first[0])]);

    // A second batch inside the interval waits (no join yet); a song only the database knows comes with the reload.
    const second = [track(id, 'c.mp3', 'Skel Bren')];
    await putBatch(db, second, []);
    s.onBatch!(second);
    expect(libraryStore.get().tracks.some((t) => t.fileKey === 'c.mp3')).toBe(false);
    await putBatch(db, [track(id, 'd.mp3', 'Mor Ghe'), track(id, 'a.mp3', 'Velorquen Tide (final)')], []);
    s.finish();
    await run.p;

    const st = libraryStore.get();
    expect(st.scan).toBeNull();
    expect(scanProgressStore.get()).toBeNull();
    expect(ids(st.tracks.filter((t) => t.folderId === id)).sort()).toEqual([`${id}/a.mp3`, `${id}/b.mp3`, `${id}/c.mp3`, `${id}/d.mp3`]);
    expect(st.tracks.find((t) => t.folderId === id && t.fileKey === 'a.mp3')?.title).toBe('Velorquen Tide (final)');
  });

  it('songs scanned by an older version of the player are read again by themselves, once', async () => {
    const id = 'old-names';
    const db = await libraryDb();
    const handle = { kind: 'directory', name: 'Older' } as unknown as FileSystemDirectoryHandle;
    await db.put('folders', { id, name: 'Older', linkedAt: 1, lastScanAt: 1, trackCount: 1, handle });
    await putBatch(db, [track(id, 'a.mp3', 'Read long ago')], []);
    const mine = () => h.scans.filter((s) => s.folderId === id);
    await library.load();
    await until(() => mine().length === 1);
    await db.put('folders', { id, name: 'Older', linkedAt: 1, lastScanAt: Date.now(), trackCount: 1, handle }); // (as the worker does; this song could not be read)
    mine()[0].finish();
    for (let i = 0; i < 200 && !(await db.get('meta', 'reread')); i++) await tick();
    expect(await db.get('meta', 'reread')).toMatchObject({ [id]: METADATA_VERSION });
    await library.load();
    for (let i = 0; i < 20; i++) await tick();
    expect(mine()).toHaveLength(1);
  });

  it('replaces a song by key mid-scan and patches the search index (no duplicate hits)', async () => {
    scanTuning.flushMs = 0; // every batch joins at once
    scanTuning.maxShare = Infinity; // however long the last join took
    const { id, db } = await newFolder();
    const run = startRescan(id);
    const s = await run.scan();
    const v1 = track(id, 'x.mp3', 'Quenzar Old');
    await putBatch(db, [v1], []);
    s.onBatch!([v1]);
    const v2 = track(id, 'x.mp3', 'Quenzar New');
    await putBatch(db, [v2], []);
    s.onBatch!([v2]);
    const mine = libraryStore.get().tracks.filter((t) => t.folderId === id);
    expect(mine.map((t) => t.title)).toEqual(['Quenzar New']);
    expect(searchTracks(libraryStore.get().index!, 'quenzar').map((r) => String(r.id))).toEqual([trackId(v2)]);
    expect(searchTracks(libraryStore.get().index!, 'old')).toEqual([]);
    s.finish();
    await run.p;
  });

  it('a song played from the list mid-scan keeps the same id after the final reload (queues hold ids)', async () => {
    const { id, db } = await newFolder();
    const run = startRescan(id);
    const s = await run.scan();
    const t = track(id, 'q.mp3', 'Yu Thar');
    await putBatch(db, [t], []);
    s.onBatch!([t]);
    const queued = trackId(libraryStore.get().tracks.find((x) => x.fileKey === 'q.mp3')!);
    s.finish();
    await run.p;
    expect(libraryStore.get().tracks.map(trackId)).toContain(queued);
  });

  it('cancel mid-scan: what was saved stays, nothing waiting joins later, the scan state clears', async () => {
    scanTuning.flushMs = 30;
    const { id, db } = await newFolder();
    const run = startRescan(id);
    const s = await run.scan();
    const a = track(id, '1.mp3');
    await putBatch(db, [a], []);
    s.onBatch!([a]); // joins at once
    s.onBatch!([track(id, 'never-saved.mp3')]); // waits for the interval
    library.cancelScan();
    expect(s.cancelled).toBe(true);
    await run.p;
    await new Promise((r) => setTimeout(r, 80)); // past the interval: the dropped batch must not appear
    const st = libraryStore.get();
    expect(st.scan).toBeNull();
    expect(ids(st.tracks.filter((t) => t.folderId === id))).toEqual([`${id}/1.mp3`]);
  });

  it('a folder removed mid-scan stays gone, even with a batch still waiting', async () => {
    scanTuning.flushMs = 30;
    const { id, db } = await newFolder();
    const run = startRescan(id);
    const s = await run.scan();
    const a = track(id, '1.mp3');
    await putBatch(db, [a], []);
    s.onBatch!([a]);
    s.onBatch!([track(id, '2.mp3')]);
    await library.removeFolder(id);
    await run.p;
    await new Promise((r) => setTimeout(r, 80));
    expect(libraryStore.get().tracks.filter((t) => t.folderId === id)).toEqual([]);
  });

  it('a scan replaced by a newer one stops updating the screen', async () => {
    scanTuning.flushMs = 0;
    const { id, db } = await newFolder();
    const one = startRescan(id);
    const s1 = await one.scan();
    const two = startRescan(id);
    const s2 = await two.scan();
    expect(s1.cancelled).toBe(true);
    s1.onBatch!([track(id, 'late.mp3')]); // the old worker's last message
    s1.onProgress({ phase: 'reading', found: 9, done: 9, added: 9, updated: 0, unchanged: 0, failed: 0, removed: 0 });
    expect(libraryStore.get().tracks.some((t) => t.fileKey === 'late.mp3')).toBe(false);
    expect(scanProgressStore.get()?.progress.found).toBe(0); // the old scan's last progress never shows
    const b = track(id, 'new.mp3');
    await putBatch(db, [b], []);
    s2.onBatch!([b]);
    expect(libraryStore.get().tracks.some((t) => t.fileKey === 'new.mp3')).toBe(true);
    await one.p;
    expect(libraryStore.get().scan?.folderId).toBe(id); // the newer scan still runs
    s2.finish();
    await two.p;
    expect(libraryStore.get().scan).toBeNull();
  });
});
