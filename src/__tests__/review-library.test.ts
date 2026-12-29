import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { openLibraryDb, putBatch, removeMissing, tracksInFolder } from '@/library/db';
import { scanFolder } from '@/library/scan';
import { trackKeyOf } from '@/library/identity';
import { createFilterPresets, parsePresets } from '@/collections/filterPresets';
import { createCollections } from '@/collections/collections';
import { NO_FILTERS } from '@/library/filters';
import { MAX_BACKGROUND_MS, tooLongToAnalyse } from '@/analysis/heavy';

function wav(seconds: number) {
  const rate = 8000, samples = Math.round(rate * seconds), data = samples * 2;
  const b = new DataView(new ArrayBuffer(44 + data));
  const s = (o: number, t: string) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  s(0, 'RIFF'); b.setUint32(4, 36 + data, true); s(8, 'WAVE'); s(12, 'fmt ');
  b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, rate, true);
  b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); s(36, 'data'); b.setUint32(40, data, true);
  return new Uint8Array(b.buffer);
}
const count = { entries: 0 };
function dir(name: string, tree: any): any {
  return { kind: 'directory', name, async *entries() {
    count.entries++;
    if (tree.__broken) throw new DOMException('drive hiccup', 'NotReadableError');
    for (const [n, v] of Object.entries<any>(tree)) {
      if (n === '__broken') continue;
      if (v.bytes) yield [n, { kind: 'file', name: n, getFile: async () => new File([v.bytes], n, { lastModified: v.m }) }];
      else yield [n, dir(n, v)];
    }
  } };
}
const sink = (db: any, existing: any[]) => ({
  existing: new Map(existing.map((t) => [t.fileKey, t])),
  saveBatch: (t: any, c: any) => putBatch(db, t, c),
  removeMissing: async (keep: any) => (await removeMissing(db, 'f', keep)).tracks,
  progress: () => {},
});

describe('library: nothing is lost', () => {
  it('a subfolder that cannot be read keeps its songs', async () => {
    const db = await openLibraryDb('l1');
    const tree: any = { A: { 'X - One.wav': { bytes: wav(2), m: 1 } }, B: { 'Y - Two.wav': { bytes: wav(3), m: 1 } } };
    await scanFolder(dir('M', tree), 'f', sink(db, []) as any);
    const before = await tracksInFolder(db, 'f');
    expect(before.length).toBe(2);
    tree.B.__broken = true;
    const r = await scanFolder(dir('M', tree), 'f', sink(db, before) as any);
    expect(r.unreadable).toBe(1);
    expect(r.removed).toBe(0);
    expect((await tracksInFolder(db, 'f')).length).toBe(2);
  });
  it('a folder that comes back gives its songs the keys their likes hang on', async () => {
    const db = await openLibraryDb('k1');
    const tree = { 'Ida Lune - Paper Crowns.wav': { bytes: wav(2), m: 1 } };
    await scanFolder(dir('M', tree), 'f', sink(db, []) as any);
    const [a] = await tracksInFolder(db, 'f');
    const fresh = trackKeyOf(a.artist, a.title, a.durationMs);
    await scanFolder(dir('M', tree), 'f', { ...sink(db, []), keptKeys: new Map([[fresh, 'the-older-key']]) } as any);
    expect((await tracksInFolder(db, 'f'))[0].trackKey).toBe('the-older-key');
  });
  it('a film song whose folder was linked by an older version keeps the key its likes hang on', async () => {
    const db = await openLibraryDb('k2');
    const name = 'Paper Moon Full Video Song - City Of Rain - Shreya Ghoshal.wav';
    await scanFolder(dir('M', { [name]: { bytes: wav(2), m: 1 } }), 'f', sink(db, []) as any);
    const [now] = await tracksInFolder(db, 'f');
    expect(now).toMatchObject({ title: 'Paper Moon', artist: 'Shreya Ghoshal' });
    const old = trackKeyOf('Paper Moon Full Video Song', 'City Of Rain - Shreya Ghoshal', now.durationMs);
    await scanFolder(dir('M', { [name]: { bytes: wav(2), m: 1 } }), 'f', { ...sink(db, []), usedKeys: new Set([old]) } as any);
    expect((await tracksInFolder(db, 'f'))[0]).toMatchObject({ title: 'Paper Moon', trackKey: old });
    // read again after an update of the player: new names, the same key
    await scanFolder(dir('M', { [name]: { bytes: wav(2), m: 1 } }), 'f', sink(db, [{ ...now, title: 'City Of Rain - Shreya Ghoshal', artist: 'Paper Moon Full Video Song', trackKey: old, metadataVersion: 5 }]) as any);
    expect((await tracksInFolder(db, 'f'))[0]).toMatchObject({ title: 'Paper Moon', trackKey: old });
  });
  it('a song kept from a session keeps the name and key it had there, also without tags', async () => {
    const db = await openLibraryDb('n1');
    const name = 'Paper Crowns - Ida Lune.wav'; // (read as artist - title, this would be the wrong way round)
    await scanFolder(dir('M', { [name]: { bytes: wav(2), m: 1 } }), 'f', { ...sink(db, []), named: new Map([[name, { key: 'the-session-key', title: 'Paper Crowns', artist: 'Ida Lune' }]]) } as any);
    expect((await tracksInFolder(db, 'f'))[0]).toMatchObject({ trackKey: 'the-session-key', title: 'Paper Crowns', artist: 'Ida Lune' });
  });
  it('another song saved over the same file name is a new song; a corrected title is not', async () => {
    const db = await openLibraryDb('l2');
    await scanFolder(dir('M', { 'Track 01.wav': { bytes: wav(2), m: 1 } }), 'f', sink(db, []) as any);
    const [a] = await tracksInFolder(db, 'f');
    const was = { ...a, title: 'Paper Crowns', artist: 'Ida Lune', trackKey: 'old' };
    await scanFolder(dir('M', { 'Track 01.wav': { bytes: wav(2), m: 2 } }), 'f', sink(db, [was]) as any);
    expect((await tracksInFolder(db, 'f'))[0].trackKey).toBe('old'); // same length: the same song with other tags
    await scanFolder(dir('M', { 'Track 01.wav': { bytes: wav(200), m: 3 } }), 'f', sink(db, [was]) as any);
    expect((await tracksInFolder(db, 'f'))[0].trackKey).not.toBe('old');
  });
  it('filters saved in two tabs are both kept', async () => {
    let v: unknown;
    const tab = () => createFilterPresets({ read: async () => structuredClone(v), write: async () => {}, update: async (change) => void (v = structuredClone(change(parsePresets(v)))) });
    const A = tab(), B = tab();
    await A.load(); await B.load();
    await B.save({ name: 'from B', filters: NO_FILTERS, query: 'b' }); await B.flush();
    const a = await A.save({ name: 'from A', filters: NO_FILTERS, query: 'a' });
    A.rename(a.id, 'renamed'); await A.flush();
    expect(parsePresets(v).map((p) => p.name).sort()).toEqual(['from B', 'renamed']);
  });
  it('a song leaves a playlist and comes back to its place; a deleted playlist comes back whole', async () => {
    const db = await openLibraryDb('pl');
    const c = createCollections(async () => db);
    await c.load();
    const p = await c.createPlaylist('Rain', ['a', 'b', 'c']);
    const items = () => c.get().playlists.find((x) => x.id === p.id)?.items;
    const was = await c.removeKey(p.id, 'b');
    expect(items()).toEqual(['a', 'c']);
    await c.putBack(p.id, 'b', was!);
    expect(items()).toEqual(['a', 'b', 'c']);
    const full = c.get().playlists.find((x) => x.id === p.id)!;
    await c.deletePlaylist(p.id);
    expect(items()).toBeUndefined();
    await c.restorePlaylist(full);
    expect(items()).toEqual(['a', 'b', 'c']);
    expect((await db.getAll('playlists')).length).toBe(1);
  });
  it('a two-hour mix is not decoded in the background', () => {
    expect(tooLongToAnalyse({ durationMs: 2 * 3600_000, sizeBytes: 1 })).toBe(true);
    expect(tooLongToAnalyse({ durationMs: MAX_BACKGROUND_MS, sizeBytes: 1e9 })).toBe(false);
    expect(tooLongToAnalyse({ durationMs: 0, sizeBytes: 200 * 1024 * 1024 })).toBe(true);
  });
});
