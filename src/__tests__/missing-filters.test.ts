import { describe, expect, it } from 'vitest';
import { createFilterPresets, learnPreset, runPreset, savedAs, type FilterPreset } from '@/collections/filterPresets';
import { NO_FILTERS, splitMissing, type Ctx } from '@/library/filters';
import type { Track } from '@/library/model';

/* A filter whose artist, playlist or folder is gone: red, skipped, kept or removed (2026-12-20). */

const song = (artist: string, folderId = 'f1', genres: string[] = []): Track => ({ folderId, fileKey: `${artist}.mp3`, trackKey: `${artist}|${folderId}`, title: `${artist} song`, artist, featuring: [], durationMs: 200_000, genres, raw: {}, album: null }) as unknown as Track;
const lib = [song('Rinoa'), song('Siv', 'f1', ['Folk'])];
const ctx = (over: Partial<Ctx> = {}): Ctx => ({ likes: new Set(), playlists: [{ id: 'p1', name: 'Rain', items: ['Siv|f1'], createdAt: 0, updatedAt: 0 }], folders: { of: (t) => [t.folderId], options: [{ value: 'f1', label: 'Road Mix', depth: 0 }] }, ...over });
const preset = (filters: FilterPreset['filters'], over: Partial<FilterPreset> = {}): FilterPreset => ({ id: 'a', name: 'A', query: '', filters, show: true, createdAt: 1, updatedAt: 1, ...over });
const opt = (kind: 'folder' | 'playlist', value: string, label: string) => ({ kind, value, label });

describe('filters that are gone', () => {
  it('artist, genre, playlist, folder and unknown words are found missing; the rest still filter', () => {
    const f = { ...NO_FILTERS, artist: ['rinoa', 'gone'], genre: ['jazz'], playlist: ['p9', 'liked'], folder: ['f1', 'f9/Sub'], tempo: ['warp'] };
    const r = splitMissing(f, ctx(), [lib]);
    expect(r.missing).toEqual([{ kind: 'artist', value: 'gone' }, { kind: 'genre', value: 'jazz' }, { kind: 'playlist', value: 'p9' }, { kind: 'folder', value: 'f9/Sub' }, { kind: 'tempo', value: 'warp' }]);
    expect(r.live).toMatchObject({ artist: ['rinoa'], genre: [], playlist: ['liked'], folder: ['f1'], tempo: [] });
  });
  it('a length or vibe no song has is not missing: it shows no songs, as before', () => {
    const f = { ...NO_FILTERS, duration: ['epic'], vibe: ['sad'], tempo: ['slow'] };
    expect(splitMissing(f, ctx(), [lib])).toEqual({ live: f, missing: [] });
  });
  it('an artist only in the open list (a friend’s songs) is not missing', () => {
    expect(splitMissing({ ...NO_FILTERS, artist: ['guest'] }, ctx(), [lib, [song('Guest', 'session')]]).missing).toEqual([]);
  });
  it('a saved filter skips what is gone; before the library has loaded nothing is skipped', () => {
    const o = { songs: lib, search: () => [], ctx: ctx() };
    const p = preset({ artist: ['siv'], playlist: ['p9'] });
    expect(runPreset(p, { ...o, library: lib }).map((t) => t.artist)).toEqual(['Siv']);
    expect(runPreset(p, o)).toEqual([]);
  });
});

describe('saved filters keep up with the library', () => {
  it('names are stored and follow a rename; a folder linked again is found by its name', () => {
    const p = preset({ folder: ['f1'], playlist: ['p1'] });
    const a = learnPreset(p, [opt('folder', 'f1', 'Road Mix'), opt('playlist', 'p1', 'Rain')]);
    expect(a.labels).toEqual({ 'folder:f1': 'Road Mix', 'playlist:p1': 'Rain' });
    expect(learnPreset(a, [opt('folder', 'f1', 'Road Mix'), opt('playlist', 'p1', 'Rain')])).toBe(a);
    const b = learnPreset(a, [opt('folder', 'f2', 'Road Mix'), opt('playlist', 'p1', 'Monsoon')]);
    expect(b.filters.folder).toEqual(['f2']);
    expect(b.labels).toEqual({ 'folder:f2': 'Road Mix', 'playlist:p1': 'Monsoon' });
  });
  it('two folders with that name, or none: left as it is (red)', () => {
    const p = preset({ folder: ['f1'] }, { labels: { 'folder:f1': 'Road Mix' } });
    expect(learnPreset(p, [opt('folder', 'f2', 'Road Mix'), opt('folder', 'f3', 'Road Mix')])).toBe(p);
    expect(learnPreset(p, [])).toBe(p);
  });
  it('Remove takes the value out of the saved filters; Undo brings it back; names are saved with them', async () => {
    let stored: unknown;
    const s = createFilterPresets({ read: async () => stored, write: async (v) => void (stored = structuredClone(v)) });
    const p = await s.save({ name: 'Mix', filters: { ...NO_FILTERS, artist: ['rinoa'], folder: ['f1'] }, query: '', label: (_k, v) => (v === 'f1' ? 'Road Mix' : v) });
    expect(p.labels).toEqual({ 'folder:f1': 'Road Mix' });
    const before = s.removeValue(p.id, 'folder', 'f1')!;
    await s.flush();
    expect((stored as { presets: FilterPreset[] }).presets[0].filters).toEqual({ artist: ['rinoa'] });
    s.putBack(before);
    expect(s.get().presets[0].filters).toEqual({ artist: ['rinoa'], folder: ['f1'] });
  });
});

describe('the same filters are not saved twice', () => {
  it('found whatever the order of the choices; another filter or search word is something else', () => {
    const ps = [preset({ artist: ['rinoa', 'siv'] }, { id: 'a', query: 'Rain' })];
    expect(savedAs(ps, { ...NO_FILTERS, artist: ['siv', 'rinoa'] }, ' rain ')?.id).toBe('a');
    expect(savedAs(ps, { ...NO_FILTERS, artist: ['siv', 'rinoa'] }, '')).toBeUndefined();
    expect(savedAs(ps, { ...NO_FILTERS, artist: ['siv'] }, 'rain')).toBeUndefined();
  });
});
