import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createCollections } from '@/collections/collections';
import { openLibraryDb } from '@/library/db';

describe('collections (likes + playlists)', () => {
  it('likes, playlists and their events persist across a reload', async () => {
    const name = `test-col-${Math.random()}`;
    let t = 1000;
    const now = () => (t += 10);
    const c = createCollections(() => openLibraryDb(name), now);
    await c.load();
    expect(await c.toggleLike('tove lo|blood in your eyes|40')).toBe(true);
    expect(await c.toggleLike('eve|yoku|45')).toBe(true);
    expect(await c.toggleLike('eve|yoku|45')).toBe(false); // unlike
    const p = await c.createPlaylist('Night drive', ['a|x|1']);
    await c.addToPlaylist(p.id, ['b|y|2', 'c|z|3']);
    await c.removeFromPlaylist(p.id, 0);
    await c.renamePlaylist(p.id, 'Rainy night drive');

    // A fresh instance on the same database = a page reload.
    const again = createCollections(() => openLibraryDb(name), now);
    await again.load();
    expect([...again.get().likes]).toEqual(['tove lo|blood in your eyes|40']);
    expect(again.get().playlists).toHaveLength(1);
    expect(again.get().playlists[0]).toMatchObject({ name: 'Rainy night drive', items: ['b|y|2', 'c|z|3'] });

    const db = await openLibraryDb(name);
    const events = (await db.getAll('events')).map((e) => e.type);
    expect(events).toEqual(['like', 'like', 'unlike', 'playlist-create', 'playlist-add', 'playlist-add', 'playlist-remove', 'playlist-rename']);
  });

  it('the v3 upgrade keeps an existing v2 library', async () => {
    const name = `test-upgrade-${Math.random()}`;
    const { openDB } = await import('idb');
    const v2 = await openDB(name, 2, {
      upgrade(db) {
        db.createObjectStore('tracks', { keyPath: ['folderId', 'fileKey'] }).createIndex('byFolder', 'folderId');
        db.createObjectStore('covers', { keyPath: 'id' });
        db.createObjectStore('folders', { keyPath: 'id' });
        db.createObjectStore('meta');
        db.createObjectStore('plays', { autoIncrement: true }).createIndex('byT0', 't0');
        db.createObjectStore('daily', { keyPath: 'day' });
      },
    });
    await v2.put('folders', { id: 'f1', name: 'Song playlist' });
    v2.close();
    const v3 = await openLibraryDb(name);
    expect(await v3.get('folders', 'f1')).toMatchObject({ name: 'Song playlist' });
    expect([...v3.objectStoreNames]).toEqual(expect.arrayContaining(['likes', 'playlists', 'events', 'plays', 'tracks']));
  });
});
