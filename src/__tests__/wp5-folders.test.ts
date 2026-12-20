import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { Track } from '@/library/model';
import { trackKeyOf } from '@/library/identity';
import {
  buildCopies, comparePath, folderCtx, folderOptions, folderPlaylists, folderValuesOfFile, folderValuesOfSong, parseFolderValue, uniqBySong, uniqKeys,
} from '@/library/copies';
import { mergeScanned, uniqueTracks } from '@/library/store';
import { NO_FILTERS, allOptions, applyFilters, facetCounts, filtersOrigin, suggestFilters, toggle, type Ctx } from '@/library/filters';
import { createCollections, once } from '@/collections/collections';
import { openLibraryDb } from '@/library/db';
import { addOutcome, addUpNext, emptyQueue, next, playAll, playFrom, queueRows, queueRules, queueView, removeUpcoming, upcoming } from '@/player/queue';
import { resolveTarget } from '@/chat/resolve';
import type { ChatDeps } from '@/chat/deps';

/*
 * M11 WP5: one song across folders, "at most once" in every list, the Folder filter, folder playlists, and the queue's
 * one-copy rule (ANSWERS-2026-12-19 D6 C). Made-up songs only.
 *
 * The synthetic library: two linked folders holding copies of the same songs, one with a sub-folder.
 *   A "Harbour Lights" (id fA):  01 Paper Comets.opus, 02 Velvet Static.opus, Slow/03 Tin Lanterns.opus,
 *                                Slow/Deeper/04 Moth Choir.opus, 10 Glass Orchard.opus, 2 Quiet Ferry.opus
 *   B "Road Mix" (id fB):        Glass Orchard.mp3, Paper Comets.mp3 (same songs as in A), Salt Engines.mp3
 */
const key = (artist: string, title: string, ms = 200_000) => trackKeyOf(artist, title, ms);
const mk = (folderId: string, fileKey: string, artist: string, title: string, extra: Partial<Track> = {}): Track =>
  ({
    folderId, fileKey, trackKey: key(artist, title), title, artist, featuring: [], durationMs: 200_000, album: null, genres: [], raw: { title: null, artist: null, genre: null },
    coverId: null, unplayable: false, ...extra,
  }) as unknown as Track;

const A = [
  mk('fA', '01 Paper Comets.opus', 'Nova Reed', 'Paper Comets'),
  mk('fA', '02 Velvet Static.opus', 'Nova Reed', 'Velvet Static'),
  mk('fA', 'Slow/03 Tin Lanterns.opus', 'Ivo Marsh', 'Tin Lanterns'),
  mk('fA', 'Slow/Deeper/04 Moth Choir.opus', 'Ivo Marsh', 'Moth Choir'),
  mk('fA', '10 Glass Orchard.opus', 'Lumen Fox', 'Glass Orchard'),
  mk('fA', '2 Quiet Ferry.opus', 'Lumen Fox', 'Quiet Ferry'),
];
const B = [
  mk('fB', 'Glass Orchard.mp3', 'Lumen Fox', 'Glass Orchard'),
  mk('fB', 'Paper Comets.mp3', 'Nova Reed', 'Paper Comets', { durationMs: 201_500 }),
  mk('fB', 'Salt Engines.mp3', 'Ivo Marsh', 'Salt Engines'),
];
const ROWS = [...A, ...B];
const FOLDERS = [
  { id: 'fA', name: 'Harbour Lights' },
  { id: 'fB', name: 'Road Mix' },
];
const NAMES = new Map(FOLDERS.map((f) => [f.id, f.name]));
const SHOWN = uniqueTracks(ROWS);
const COPIES = buildCopies(ROWS);
const ctx = (extra: Partial<Ctx> = {}): Ctx => ({ likes: new Set(), playlists: [], folders: folderCtx(COPIES, NAMES), ...extra });

describe('WP5 identity: one song across folders', () => {
  it('the same song in two linked folders (another format, a slightly different length) is one song', () => {
    expect(A[0].trackKey).toBe(B[1].trackKey); // 200.0 s and 201.5 s fall in the same 4 s bucket
    expect(SHOWN).toHaveLength(7); // 9 files, 7 songs
    expect(new Set(SHOWN.map((t) => t.trackKey)).size).toBe(SHOWN.length);
  });

  it('keeps every copy: by song (folder order, then path order) and by folder (path order, numbers as numbers)', () => {
    expect(COPIES.byKey.get(A[0].trackKey)!.map((c) => `${c.folderId}:${c.fileKey}`)).toEqual(['fA:01 Paper Comets.opus', 'fB:Paper Comets.mp3']);
    expect(COPIES.byFolder.get('fA')!.map((c) => c.fileKey)).toEqual([
      '01 Paper Comets.opus', '2 Quiet Ferry.opus', '02 Velvet Static.opus', '10 Glass Orchard.opus', 'Slow/03 Tin Lanterns.opus', 'Slow/Deeper/04 Moth Choir.opus',
    ]);
    expect(comparePath('2 a', '10 a')).toBeLessThan(0);
  });

  it('a scan batch that brings a second copy keeps one row per song', () => {
    const first = uniqueTracks(A);
    const after = mergeScanned(first, B, new Set(['fA', 'fB']));
    expect(after).toHaveLength(7);
    expect(after.filter((t) => t.trackKey === A[0].trackKey)).toHaveLength(1);
  });

  it('folder values: a file is in its linked folder and every sub-folder on its path; a song in all its copies’ folders', () => {
    expect(folderValuesOfFile('fA', 'Slow/Deeper/04 Moth Choir.opus')).toEqual(['fA', 'fA/Slow', 'fA/Slow/Deeper']);
    expect(folderValuesOfFile('fB', 'Salt Engines.mp3')).toEqual(['fB']);
    expect(folderValuesOfSong(COPIES.byKey.get(A[4].trackKey)!).sort()).toEqual(['fA', 'fB']);
    expect(parseFolderValue('fA/Slow/Deeper')).toEqual({ folderId: 'fA', dir: 'Slow/Deeper' });
    expect(parseFolderValue('fB')).toEqual({ folderId: 'fB', dir: '' });
  });

  it('folder options: each linked folder, then its sub-folders as a tree', () => {
    expect(folderOptions(COPIES, NAMES)).toEqual([
      { value: 'fA', label: 'Harbour Lights', depth: 0 },
      { value: 'fA/Slow', label: 'Harbour Lights › Slow', depth: 1 },
      { value: 'fA/Slow/Deeper', label: 'Harbour Lights › Slow › Deeper', depth: 2 },
      { value: 'fB', label: 'Road Mix', depth: 0 },
    ]);
  });

  it('uniqKeys / uniqBySong keep the first place', () => {
    expect(uniqKeys(['a', 'b', 'a', 'c', 'b'])).toEqual(['a', 'b', 'c']);
    const list = [A[0], B[1], A[1]];
    expect(uniqBySong(list)).toEqual([A[0], A[1]]);
    const clean = [A[0], A[1]];
    expect(uniqBySong(clean)).toBe(clean);
  });
});

describe('WP5 Folder filter', () => {
  it('a song matches a folder if ANY of its copies is there; it is still listed once', () => {
    const inB = applyFilters(SHOWN, { ...NO_FILTERS, folder: ['fB'] }, ctx());
    expect(inB.map((t) => t.title).sort()).toEqual(['Glass Orchard', 'Paper Comets', 'Salt Engines']);
    const inA = applyFilters(SHOWN, { ...NO_FILTERS, folder: ['fA'] }, ctx());
    expect(inA).toHaveLength(6);
    // Two folders = OR, each song once.
    const both = applyFilters(SHOWN, { ...NO_FILTERS, folder: ['fA', 'fB'] }, ctx());
    expect(both).toHaveLength(7);
    expect(new Set(both.map((t) => t.trackKey)).size).toBe(7);
  });

  it('sub-folders are filters too (a sub-folder takes everything under it)', () => {
    expect(applyFilters(SHOWN, { ...NO_FILTERS, folder: ['fA/Slow'] }, ctx()).map((t) => t.title).sort()).toEqual(['Moth Choir', 'Tin Lanterns']);
    expect(applyFilters(SHOWN, { ...NO_FILTERS, folder: ['fA/Slow/Deeper'] }, ctx()).map((t) => t.title)).toEqual(['Moth Choir']);
  });

  it('works with the other kinds (AND across kinds) and counts each song once per folder', () => {
    const f = toggle({ ...NO_FILTERS, folder: ['fB'] }, 'artist', 'nova reed');
    expect(applyFilters(SHOWN, f, ctx()).map((t) => t.title)).toEqual(['Paper Comets']);
    const counts = facetCounts(SHOWN, NO_FILTERS, ctx());
    expect(counts.folder.get('fA')).toBe(6);
    expect(counts.folder.get('fB')).toBe(3);
    expect(counts.folder.get('fA/Slow')).toBe(2);
    expect(filtersOrigin({ ...NO_FILTERS, folder: ['fA'] })).toBe('filters');
  });

  it('options carry the folder names in tree order; "folder:" lists them; a name finds its folder', () => {
    const opts = allOptions(SHOWN, ctx(), new Map());
    expect(opts.filter((o) => o.kind === 'folder').map((o) => [o.label, o.total])).toEqual([
      ['Harbour Lights', 6], ['Harbour Lights › Slow', 2], ['Harbour Lights › Slow › Deeper', 1], ['Road Mix', 3],
    ]);
    expect(suggestFilters('folder:', opts, NO_FILTERS).map((s) => s.label)).toContain('Road Mix');
    expect(suggestFilters('road mix', opts, NO_FILTERS)[0]).toMatchObject({ kind: 'folder', value: 'fB' });
  });

  it('without the copy index, the shown file’s own folder path is used', () => {
    const plain: Ctx = { likes: new Set(), playlists: [] };
    expect(applyFilters(SHOWN, { ...NO_FILTERS, folder: ['fA/Slow'] }, plain)).toHaveLength(2);
  });
});

describe('WP5 folder playlists', () => {
  it('one per linked folder (none per sub-folder), songs in path order, each once', () => {
    const lists = folderPlaylists(FOLDERS, COPIES);
    expect(lists.map((l) => l.name)).toEqual(['Harbour Lights', 'Road Mix']);
    const titles = (keys: string[]) => keys.map((k) => SHOWN.find((t) => t.trackKey === k)!.title);
    expect(titles(lists[0].items)).toEqual(['Paper Comets', 'Quiet Ferry', 'Velvet Static', 'Glass Orchard', 'Tin Lanterns', 'Moth Choir']);
    expect(titles(lists[1].items)).toEqual(['Glass Orchard', 'Paper Comets', 'Salt Engines']);
  });

  it('a second copy inside the same folder keeps the first place; a rescan (new copy index) updates it', () => {
    const extra = mk('fB', 'Again/Paper Comets (copy).mp3', 'Nova Reed', 'Paper Comets');
    const lists = folderPlaylists(FOLDERS, buildCopies([...ROWS, extra]));
    expect(lists[1].items.filter((k) => k === A[0].trackKey)).toHaveLength(1);
    const after = folderPlaylists(FOLDERS, buildCopies(ROWS.filter((t) => t.fileKey !== 'Salt Engines.mp3')));
    expect(after[1].items).toHaveLength(2);
  });

  it('listed A to Z whatever the stored order', () => {
    expect(folderPlaylists([...FOLDERS].reverse(), COPIES).map((l) => l.name)).toEqual(['Harbour Lights', 'Road Mix']);
    expect(folderOptions(COPIES, new Map([...NAMES].reverse())).filter((o) => o.depth === 0).map((o) => o.label)).toEqual(['Harbour Lights', 'Road Mix']);
  });

  it('two linked folders with the same name get told apart; a folder with no songs has an empty playlist', () => {
    const lists = folderPlaylists([...FOLDERS, { id: 'fC', name: 'Road Mix' }], COPIES);
    expect(lists.map((l) => l.name)).toEqual(['Harbour Lights', 'Road Mix', 'Road Mix (2)']);
    expect(lists[2].items).toEqual([]);
  });
});

describe('WP5 saved playlists hold a song once', () => {
  it('a stored playlist with duplicates is de-duplicated on read, and the record is not rewritten', async () => {
    const name = `test-wp5-${Math.random()}`;
    const d = await openLibraryDb(name);
    await d.put('playlists', { id: 'old', name: 'Old mix', createdAt: 1, updatedAt: 1, items: ['k1', 'k2', 'k1', 'k3', 'k2'] });
    const c = createCollections(() => openLibraryDb(name));
    await c.load();
    expect(c.get().playlists[0].items).toEqual(['k1', 'k2', 'k3']);
    expect((await d.get('playlists', 'old'))!.items).toEqual(['k1', 'k2', 'k1', 'k3', 'k2']);
    expect(once({ id: 'x', name: 'x', createdAt: 0, updatedAt: 0, items: ['a'] }).items).toEqual(['a']);
  });

  it('adding a song already there changes nothing; removing a song removes every stored copy of it', async () => {
    const name = `test-wp5b-${Math.random()}`;
    const d = await openLibraryDb(name);
    await d.put('playlists', { id: 'old', name: 'Old mix', createdAt: 1, updatedAt: 1, items: ['k1', 'k2', 'k1'] });
    const c = createCollections(() => openLibraryDb(name));
    await c.load();
    expect(await c.addToPlaylist('old', ['k2', 'k4', 'k4'])).toEqual(['k4']);
    expect(c.get().playlists[0].items).toEqual(['k1', 'k2', 'k4']);
    expect(await c.addToPlaylist('old', ['k1'])).toEqual([]);
    await c.removeFromPlaylist('old', 0); // k1, shown once, stored twice
    expect(c.get().playlists[0].items).toEqual(['k2', 'k4']);
    expect((await d.get('playlists', 'old'))!.items).toEqual(['k2', 'k4']);
    const p = await c.createPlaylist('New', ['k9', 'k8', 'k9']);
    expect(p.items).toEqual(['k9', 'k8']);
  });
});

describe('WP5 queue: one copy (D6 C), a second add moves', () => {
  const L = ['s1', 's2', 's3', 's4', 's5'];
  const start = () => playFrom(emptyQueue(), L, 0, 1, { label: 'All songs' });

  it('the switch is on by default', () => expect(queueRules.oneCopy).toBe(true));

  it('Play next on a song further down the List moves it to the top of Added by you (D6 dry run)', () => {
    let q = addUpNext(start(), ['x1'], false); // Now s1 | Added [x1] | Left [s2 s3 s4 s5]
    expect(addOutcome(q, ['s3'])).toEqual({ added: [], moved: ['s3'], playing: [] });
    q = addUpNext(q, ['s3'], true);
    expect(q.upNext).toEqual(['s3', 'x1']);
    expect(q.remaining).toEqual(['s2', 's4', 's5']);
    expect(queueRows(q).map((r) => r.id)).toEqual(['s3', 'x1', 's2', 's4', 's5']);
    expect(q.removed).toEqual([]); // not Removed: out of Left for this round only (G4)
  });

  it('Add to queue on a song already in Added by you moves it to the end, never a second copy', () => {
    let q = addUpNext(start(), ['x1', 'x2', 'x3'], false);
    q = addUpNext(q, ['x1'], false);
    expect(q.upNext).toEqual(['x2', 'x3', 'x1']);
    q = addUpNext(q, ['x3', 'x3'], true);
    expect(q.upNext).toEqual(['x3', 'x2', 'x1']);
  });

  it('the playing song is already in the queue: adding it changes nothing (after the list ended it may be queued)', () => {
    const q = start();
    expect(addUpNext(q, ['s1'], true)).toBe(q);
    expect(addOutcome(q, ['s1']).playing).toEqual(['s1']);
    const ended = { ...q, ended: true, remaining: [] };
    expect(addUpNext(ended, ['s1'], true).upNext).toEqual(['s1']);
  });

  it('every song plays once: a moved song is heard once and the List carries on', () => {
    let q = addUpNext(start(), ['s4'], true);
    const heard = [q.current];
    for (let i = 0; i < 8 && !q.ended; i++) {
      q = next(q, false);
      if (!q.ended) heard.push(q.current);
    }
    expect(heard).toEqual(['s1', 's4', 's2', 's3', 's5']);
  });

  it('a new List that holds a song waiting in Added by you shows it once (the Added copy) and plays it once', () => {
    let q = addUpNext(start(), ['n2'], false);
    q = playAll(q, ['n1', 'n2', 'n3'], { shuffle: false, label: 'New list' }, 3);
    expect(q.upNext).toEqual(['n2']);
    expect(queueRows(q).map((r) => `${r.kind}:${r.id}`)).toEqual(['added:n2', 'left:n3']);
    expect(queueRows(q, false).map((r) => `${r.kind}:${r.id}`)).toEqual(['added:n2', 'left:n2', 'left:n3']); // switch off: dimmed copy
    expect(upcoming(q, 9)).toEqual(['n2', 'n3']);
    expect(queueView(q).left.map((r) => r.id)).toEqual(['n3']);
    // Removing the Added copy brings its List place back.
    q = removeUpcoming(q, 0);
    expect(queueRows(q).map((r) => r.id)).toEqual(['n2', 'n3']);
  });

  it('switch off: the queue as before D6 C (a second add is a second copy)', () => {
    const q = addUpNext(addUpNext(start(), ['x1'], false, false), ['x1'], false, false);
    expect(q.upNext).toEqual(['x1', 'x1']);
    expect(addOutcome(q, ['x1'], false)).toEqual({ added: ['x1'], moved: [], playing: [] });
  });
});

describe('WP5 chat: folder playlists by name', () => {
  it('“play my road mix folder” finds the folder playlist, each song once', async () => {
    const deps = {
      tracks: () => SHOWN,
      playlists: () => [{ id: 'p1', name: 'Harbour evenings', items: [A[1].trackKey, A[1].trackKey] }],
      folders: () => folderPlaylists(FOLDERS, COPIES),
      player: () => ({ shuffle: false }),
      likes: () => new Set<string>(),
    } as unknown as ChatDeps;
    const r = await resolveTarget({ playlist: 'my road mix folder' }, deps, null);
    expect(r.ok && r.r).toMatchObject({ label: 'Road Mix', playlistId: 'folder:fB', kind: 'playlist' });
    expect(r.ok && r.r.songs.map((t) => t.title)).toEqual(['Glass Orchard', 'Paper Comets', 'Salt Engines']);
    const saved = await resolveTarget({ playlist: 'harbour evenings' }, deps, null);
    expect(saved.ok && saved.r.songs).toHaveLength(1);
  });
});
