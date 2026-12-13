import { describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import type { Track } from '@/library/model';
import { folderRelation, uniqueTracks } from '@/library/store';

/** 2026-12-12: "if i add a folder twice, now every song is duplicated, also it cant even detect its the same folder". */
const track = (folderId: string, fileKey: string, trackKey: string): Track =>
  ({ folderId, fileKey, trackKey, title: trackKey, artist: 'X', featuring: [], durationMs: 200_000, coverId: null, album: null }) as unknown as Track;

/** A tiny stand-in for FileSystemDirectoryHandle: a path; isSameEntry/resolve behave like Chrome's. */
const dir = (path: string) => {
  const h = {
    path,
    isSameEntry: async (o: { path: string }) => o.path === path,
    resolve: async (o: { path: string }) => (o.path.startsWith(`${path}/`) ? o.path.slice(path.length + 1).split('/') : null),
  };
  return h as unknown as FileSystemDirectoryHandle;
};

describe('folderRelation', () => {
  it('tells the same folder, a folder inside, a folder that holds it, and unrelated ones apart', async () => {
    expect(await folderRelation(dir('C:/Music'), dir('C:/Music'))).toBe('same');
    expect(await folderRelation(dir('C:/Music'), dir('C:/Music/Pop'))).toBe('inside');
    expect(await folderRelation(dir('C:/Music/Pop'), dir('C:/Music'))).toBe('contains');
    expect(await folderRelation(dir('C:/Music'), dir('C:/Musicals'))).toBeNull();
  });
});

describe('uniqueTracks', () => {
  it('shows each song once when a folder was added twice', () => {
    const a = [track('f1', 'a.mp3', 'x|song a|50'), track('f1', 'b.mp3', 'x|song b|50')];
    const b = [track('f2', 'a.mp3', 'x|song a|50'), track('f2', 'b.mp3', 'x|song b|50')];
    const out = uniqueTracks([...a, ...b]);
    expect(out.map((t) => `${t.folderId}/${t.fileKey}`)).toEqual(['f1/a.mp3', 'f1/b.mp3']);
  });
  it('prefers the copy that can play right now', () => {
    const out = uniqueTracks([track('closed', 'a.mp3', 'k'), track('linked', 'a.mp3', 'k')], (id) => id === 'linked');
    expect(out.map((t) => t.folderId)).toEqual(['linked']);
  });
  it('keeps different songs and leaves a clean library untouched', () => {
    const clean = [track('f1', 'a.mp3', 'k1'), track('f1', 'b.mp3', 'k2')];
    expect(uniqueTracks(clean)).toEqual(clean);
  });
});
