import { useSyncExternalStore } from 'react';
import type MiniSearch from 'minisearch';
import { folderPermission } from '@theclearsky/easy-folder-management-ui';
import { openLibraryDb, type LibraryDb, type StoredFolder } from './db';
import type { Track } from './model';
import type { ScanProgress } from './scan';
import { startScan, type ScanHandle } from './scanClient';
import { buildIndex, loadIndex } from './search';

/**
 * The library as the UI sees it. One module-level store (useSyncExternalStore), loaded from IndexedDB on
 * start, so the library shows without any folder permission. Playing (M2) needs the folder permission,
 * or the session's File objects for a folder opened with the fallback input.
 */
export type FolderAccessState = 'granted' | 'prompt' | 'session' | 'session-lost';
export type LibraryState = {
  ready: boolean;
  folders: (StoredFolder & { access: FolderAccessState })[];
  tracks: Track[];
  index: MiniSearch | null;
  scan: { folderId: string; progress: ScanProgress } | null;
  error: string | null;
};

let state: LibraryState = { ready: false, folders: [], tracks: [], index: null, scan: null, error: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<LibraryState>) => {
  state = { ...state, ...patch };
  for (const l of listeners) l();
};
export const libraryStore = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};
export function useLibrary(): LibraryState {
  return useSyncExternalStore(libraryStore.subscribe, libraryStore.get);
}

/** Files of folders opened with the fallback input; they exist only for this visit. */
export const sessionFiles = new Map<string, Map<string, File>>();
let dbPromise: Promise<LibraryDb> | null = null;
const db = () => (dbPromise ??= openLibraryDb());
/** The shared database connection (the player writes the listening log through it). */
export const libraryDb = db;
let current: ScanHandle | null = null;

async function accessOf(f: StoredFolder): Promise<FolderAccessState> {
  if (!f.handle) return sessionFiles.has(f.id) ? 'session' : 'session-lost';
  try {
    return (await folderPermission(f.handle, false, 'read')) === 'granted' ? 'granted' : 'prompt';
  } catch {
    return 'prompt';
  }
}

async function reload(): Promise<void> {
  const d = await db();
  const [stored, tracks, json] = await Promise.all([d.getAll('folders'), d.getAll('tracks'), d.get('meta', 'searchIndex')]);
  const folders = await Promise.all(stored.map(async (f) => ({ ...f, access: await accessOf(f) })));
  let index: MiniSearch | null = null;
  try {
    index = typeof json === 'string' ? loadIndex(json) : tracks.length ? buildIndex(tracks) : null;
  } catch {
    index = tracks.length ? buildIndex(tracks) : null;
  }
  set({ ready: true, folders, tracks, index });
}

export const library = {
  load: () => reload().catch((e: unknown) => set({ ready: true, error: String(e) })),

  /** Link a folder picked with Chrome's folder picker (handle kept, survives reloads). */
  async linkFolder(handle: FileSystemDirectoryHandle): Promise<void> {
    const d = await db();
    const id = crypto.randomUUID();
    await d.put('folders', { id, name: handle.name, linkedAt: Date.now(), lastScanAt: null, trackCount: 0, handle });
    await reload();
    await library.rescan(id);
  },

  /** Open a folder for this visit only (input webkitdirectory): works in every browser. */
  async openFiles(files: File[]): Promise<void> {
    if (!files.length) return;
    const d = await db();
    const name = files[0].webkitRelativePath.split('/')[0] || 'Opened folder';
    const existing = (await d.getAll('folders')).find((f) => !f.handle && f.name === name);
    const id = existing?.id ?? crypto.randomUUID();
    const map = new Map<string, File>();
    for (const f of files) map.set(f.webkitRelativePath.split('/').slice(1).join('/') || f.name, f);
    sessionFiles.set(id, map);
    if (!existing) await d.put('folders', { id, name, linkedAt: Date.now(), lastScanAt: null, trackCount: 0, handle: null });
    await reload();
    await library.rescan(id, files);
  },

  /** Ask for the folder permission again (must run inside a click: browsers require a user gesture). */
  async reconnect(folderId: string): Promise<boolean> {
    const f = state.folders.find((x) => x.id === folderId);
    if (!f?.handle) return false;
    const granted = (await folderPermission(f.handle, true, 'read')) === 'granted';
    await reload();
    return granted;
  },

  async rescan(folderId: string, files?: File[]): Promise<void> {
    const f = (await (await db()).get('folders', folderId)) ?? null;
    if (!f) return;
    current?.cancel();
    const source = f.handle ? { folderId, handle: f.handle } : { folderId, files: files ?? [...(sessionFiles.get(folderId)?.values() ?? [])] };
    set({ scan: { folderId, progress: { phase: 'listing', found: 0, done: 0, added: 0, updated: 0, unchanged: 0, failed: 0, removed: 0 } }, error: null });
    const handle = startScan(source, (progress) => set({ scan: { folderId, progress } }));
    current = handle;
    try {
      await handle.done;
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      if (current === handle) current = null;
      set({ scan: null });
      await reload();
    }
  },

  cancelScan: () => current?.cancel(),
};

/** Object URLs for covers, cached for the page's lifetime (a cover is shared by many tracks). */
const coverUrls = new Map<string, Promise<string | null>>();
export function coverUrl(coverId: string): Promise<string | null> {
  let p = coverUrls.get(coverId);
  if (!p) {
    p = db()
      .then((d) => d.get('covers', coverId))
      .then((c) => (c ? URL.createObjectURL(c.bytes) : null));
    coverUrls.set(coverId, p);
  }
  return p;
}
