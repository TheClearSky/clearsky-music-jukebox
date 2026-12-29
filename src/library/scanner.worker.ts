// Scans a folder off the main thread: tags, covers, IndexedDB writes, then the search index.
// (No `/// <reference lib="webworker" />`: it clashes with the DOM lib the app compiles with.)
import { openLibraryDb, putBatch, removeMissing, tracksInFolder } from './db';
import { dirFromFiles, dirFromHandle } from './dirSources';
import type { Track } from './model';
import { scanFolder, type ScanProgress } from './scan';
import { buildIndex, serialiseIndex } from './search';

export type ScanRequest = { type: 'scan'; folderId: string; handle?: FileSystemDirectoryHandle; files?: File[] } | { type: 'cancel' };
export type ScanMessage =
  | { type: 'progress'; progress: ScanProgress }
  /** Tracks just saved (new or changed ones only: an unchanged file is never re-saved), so the list can grow while the
   * scan runs. Their covers are already in IndexedDB. */
  | { type: 'batch'; tracks: Track[] }
  | { type: 'done'; progress: ScanProgress & { unreadable: number }; trackCount: number }
  | { type: 'error'; message: string };

let cancelled = false;
const post = (m: ScanMessage) => (self as unknown as { postMessage(message: ScanMessage): void }).postMessage(m);

self.onmessage = async (event: MessageEvent<ScanRequest>) => {
  const req = event.data;
  if (req.type === 'cancel') {
    cancelled = true;
    return;
  }
  cancelled = false;
  try {
    const db = await openLibraryDb();
    const existing = await tracksInFolder(db, req.folderId);
    const root = req.handle ? dirFromHandle(req.handle) : dirFromFiles(req.files ?? []);
    let last = 0;
    const result = await scanFolder(root, req.folderId, {
      existing: new Map(existing.map((t) => [t.fileKey, t])),
      keptKeys: new Map(Object.entries(((await db.get('meta', 'keptKeys')) ?? {}) as Record<string, string>)),
      usedKeys: new Set([...(await db.getAllKeys('likes')), ...(await db.getAllKeys('analysis')), ...(await db.getAll('playlists')).flatMap((p) => p.items)]),
      saveBatch: async (tracks, covers) => {
        await putBatch(db, tracks, covers);
        if (tracks.length) post({ type: 'batch', tracks });
      },
      removeMissing: async (keep) => (await removeMissing(db, req.folderId, keep)).tracks,
      progress: (progress) => {
        const now = performance.now();
        if (progress.phase === 'done' || now - last > 200) {
          last = now;
          post({ type: 'progress', progress });
        }
      },
      cancelled: () => cancelled,
    });
    // The search index covers every folder; rebuilt after each scan (about 50 ms per 5,000 tracks).
    const all = await db.getAll('tracks');
    await db.put('meta', serialiseIndex(buildIndex(all)), 'searchIndex');
    const folder = await db.get('folders', req.folderId);
    const trackCount = all.filter((t) => t.folderId === req.folderId).length;
    if (folder) await db.put('folders', cancelled ? { ...folder, trackCount } : { ...folder, lastScanAt: Date.now(), trackCount, stopped: undefined });
    post({ type: 'done', progress: result, trackCount });
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
